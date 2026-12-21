#!/usr/bin/env node
// Keeps private things out of a public repository: places of the owner's world and words (names, machines).
// The list is private itself, so it lives in the git folder (<git dir>/private.json), where nothing can commit it:
//
//   { "places": [{ "name": "home", "x": [90, 110], "y": [60, 70], "z": [-60, -40] }],
//     "words": ["a regular expression, case aside"],
//     "allow": ["text of a line that only looks like a place"] }
//
// Without that file there is nothing to check (CI, a clone): exit 0.
//
//   node scripts/check-private.mjs                 HEAD's files, and every commit no remote branch has
//   node scripts/check-private.mjs --all           HEAD's files and the whole history
//   node scripts/check-private.mjs --commit FILE   what is staged and the message in FILE (the commit-msg hook)
//   node scripts/check-private.mjs --push          what a push sends, from the hook's standard input (the pre-push hook)
//   node scripts/check-private.mjs --install       writes both hooks into this repository's git folder
//
// A place is three numbers of one line inside a box, in any notation (`1 2 3`, `1,2,3`, `{ x: 1, y: 2, z: 3 }`, JSON).
// It cannot see a place told one axis at a time, nor one in a picture: new pictures are listed, to be looked at.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const NUMBER = /(?<![\w.-])-?\d{1,5}(?:\.\d+)?(?![\w.]*[A-Za-z])/g;
/** What may stand between the numbers of one place: punctuation, quotes and the axis names. */
const BETWEEN = /^[\s,;:/|"'`xyzXYZ{}()[\]=]{1,12}$/;
const PICTURE = /\.(png|jpe?g|webp|gif|mp4|webm|avif)$/i;

/** Every private place or word in `text`, as [what, the piece of the line]. */
export function findPrivate(text, list) {
  const out = [];
  const words = (list.words ?? []).map((w) => new RegExp(w, 'i'));
  for (const line of text.split('\n')) {
    if ((list.allow ?? []).some((a) => line.includes(a))) continue;
    for (const w of words) {
      const m = w.exec(line);
      if (m) out.push(['word', line.slice(Math.max(0, m.index - 20), m.index + m[0].length + 20).trim()]);
    }
    const n = [...line.matchAll(NUMBER)];
    for (let i = 0; i + 2 < n.length; i++) {
      const [a, b, c] = [n[i], n[i + 1], n[i + 2]];
      if (!BETWEEN.test(line.slice(a.index + a[0].length, b.index)) || !BETWEEN.test(line.slice(b.index + b[0].length, c.index))) continue;
      const inside = (m, r) => Number(m[0]) >= r[0] && Number(m[0]) <= r[1];
      const place = (list.places ?? []).find((p) => inside(a, p.x) && inside(b, p.y) && inside(c, p.z));
      if (place) out.push([place.name, line.slice(Math.max(0, a.index - 12), c.index + c[0].length + 6).trim()]);
    }
  }
  return out;
}

function git(args, input) {
  const r = spawnSync('git', args, { input, maxBuffer: 2 ** 30 });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
  return r.stdout;
}

/** A file's text (a .gz unpacked), or undefined for other binary data. */
function textOf(name, data) {
  const d = name.endsWith('.gz') ? gunzipSync(data) : data;
  return d.subarray(0, 8000).includes(0) ? undefined : d.toString('utf8');
}

/** The blobs of `specs` ([name, object]), read in one git call. */
function readBlobs(specs) {
  if (specs.length === 0) return [];
  const buf = git(['cat-file', '--batch'], specs.map((s) => s[1]).join('\n') + '\n');
  let at = 0;
  return specs.map(([name]) => {
    const nl = buf.indexOf(10, at);
    const size = Number(buf.toString('latin1', at, nl).split(' ')[2]);
    at = nl + 1 + size + 1;
    return [name, buf.subarray(nl + 1, nl + 1 + size)];
  });
}

/** [name, blob] of every file version the commits of `range` bring (`git rev-list` arguments). */
function blobsOf(range) {
  const lines = git(['rev-list', '--objects', ...range]).toString('utf8').split('\n').filter((l) => l.includes(' '));
  const kinds = git(['cat-file', '--batch-check=%(objecttype)'], lines.map((l) => l.slice(0, l.indexOf(' '))).join('\n') + '\n').toString('latin1').split('\n');
  return lines.flatMap((l, i) => (kinds[i] === 'blob' ? [[l.slice(l.indexOf(' ') + 1), l.slice(0, l.indexOf(' '))]] : []));
}

function main(args) {
  const common = resolve(git(['rev-parse', '--git-common-dir']).toString('utf8').trim());
  if (args[0] === '--install') {
    const run = (mode) => `#!/bin/sh\n# written by scripts/check-private.mjs --install\ns="$(git rev-parse --show-toplevel)/scripts/check-private.mjs"\n[ -f "$s" ] || exit 0\nexec node "$s" ${mode}\n`;
    for (const [hook, mode] of [['commit-msg', '--commit "$1"'], ['pre-push', '--push']]) {
      const file = join(common, 'hooks', hook);
      if (existsSync(file) && !readFileSync(file, 'utf8').includes('check-private')) throw new Error(`${file} exists already: add the check to it by hand`);
      writeFileSync(file, run(mode), { mode: 0o755 });
    }
    return console.log('check-private: hooks commit-msg and pre-push written');
  }
  const file = join(common, 'private.json');
  if (!existsSync(file)) return console.log('check-private: no private list here, nothing checked');
  const list = JSON.parse(readFileSync(file, 'utf8'));
  let blobs;
  let messages = '';
  const history = (range) => {
    messages += git(['log', '--format=commit %h %an%n%B', ...range]).toString('utf8');
    return blobsOf(range);
  };
  if (args[0] === '--commit') {
    messages = readFileSync(args[1], 'utf8').split('\n').filter((l) => !l.startsWith('#')).join('\n');
    blobs = git(['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--diff-filter=AM', '-z']).toString('utf8').split('\0:').flatMap((r) => {
      const [meta, name] = r.replace(/^:/, '').replace(/\0$/, '').split('\0');
      return name ? [[name, meta.split(' ')[3]]] : [];
    });
  } else if (args[0] === '--push') {
    blobs = readFileSync(0, 'utf8').split('\n').flatMap((l) => {
      const [, local, , remote] = l.split(' ');
      if (!local || /^0+$/.test(local)) return [];
      const known = remote && !/^0+$/.test(remote) && spawnSync('git', ['cat-file', '-e', remote]).status === 0;
      return history(known ? [local, `^${remote}`] : [local]);
    });
  } else blobs = [...blobsOf(['HEAD^{tree}']), ...history(args[0] === '--all' ? ['HEAD'] : ['HEAD', '--not', '--remotes'])];
  const seen = new Set();
  blobs = blobs.filter(([n, h]) => !seen.has(n + h) && seen.add(n + h));
  const found = findPrivate(messages, list).map((f) => ['a commit message', ...f]);
  for (const [name, data] of readBlobs(blobs)) {
    const text = PICTURE.test(name) ? undefined : textOf(name, data);
    if (text) found.push(...findPrivate(text, list).map((f) => [name, ...f]));
  }
  const pictures = args.length && args[0] !== '--all' ? [...new Set(blobs.map((b) => b[0]).filter((n) => PICTURE.test(n)))] : [];
  if (pictures.length) console.log(`check-private: look at these pictures yourself (coordinates, names): ${pictures.join(', ')}`);
  if (found.length === 0) return console.log(`check-private: ok, ${blobs.length} file versions`);
  for (const l of new Set(found.map(([where, what, piece]) => `  ${where}: ${what}: ${piece}`))) console.error(l);
  console.error(`check-private: ${found.length} private places or words; nothing was committed or pushed by this step`);
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
