#!/usr/bin/env node
// The docs index (docs/README.md) and the pointers into the docs.
//
// The index has two top parts: "Using the bot" (the user guides, docs/<topic>.md) and "Inside" (the developer
// guides, docs/dev/<topic>.md, the guides that are developer-facing as a whole, and the decisions). Its list of
// decisions is made from the ADR files' own titles, so it cannot drift; the guides are grouped by hand (one line
// each, written for a reader), and this script checks none is missing and each developer guide is under "Inside".
// It also checks that every pointer into a guide or a decision, anywhere in the repository, names a heading that
// exists (see "Pointers into the docs" below).
//
//   node scripts/docs-index.mjs            print what --check would say
//   node scripts/docs-index.mjs --write    rewrite the decisions list between the markers in docs/README.md
//   node scripts/docs-index.mjs --check    exit 1 when the list is stale, a guide or decision is not linked, a
//                                          developer guide or the decisions are outside "Inside", a link in the
//                                          index points at no file, or a pointer names no heading
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync.native(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const docs = join(root, 'docs');
const indexFile = join(docs, 'README.md');
export const START = '<!-- decisions:start (made by scripts/docs-index.mjs --write) -->';
export const END = '<!-- decisions:end -->';

/** `- [0007](decisions/0007-config.md): config file outside the repository`, one per ADR, by number. */
export function decisionsList(dir = join(docs, 'decisions')) {
  const files = readdirSync(dir).filter((f) => /^\d{4}-.*\.md$/.test(f)).sort();
  return files.map((f) => {
    const first = readFileSync(join(dir, f), 'utf8').split(/\r?\n/, 1)[0] ?? '';
    const m = /^#\s*(\d{4})\s*:\s*(.*)$/.exec(first);
    const num = f.slice(0, 4);
    const title = m ? m[2].trim() : first.replace(/^#+\s*/, '').trim() || f;
    return `- [${num}](decisions/${f}): ${title}`;
  });
}

export function withDecisions(index, list) {
  const a = index.indexOf(START);
  const b = index.indexOf(END);
  if (a < 0 || b < a) throw new Error(`docs/README.md has no decisions markers (${START} ... ${END})`);
  return `${index.slice(0, a + START.length)}\n${list.join('\n')}\n${index.slice(b)}`;
}

/** The guides, relative to docs/: the user guides at the top, the developer guides under dev/. */
export function guideFiles() {
  const top = readdirSync(docs).filter((f) => f.endsWith('.md') && f !== 'README.md');
  const dev = existsSync(join(docs, 'dev')) ? readdirSync(join(docs, 'dev')).filter((f) => f.endsWith('.md')).map((f) => `dev/${f}`) : [];
  return [...top, ...dev].sort();
}

export const USING = '## Using the bot';
export const INSIDE = '## Inside';

/**
 * Problems with the index: a stale decisions list, a guide or decision not linked, a developer guide or the decisions
 * outside "Inside", a link to a missing file.
 */
export function problems(index = readFileSync(indexFile, 'utf8')) {
  const out = [];
  const using = index.indexOf(`
${USING}
`);
  const inside = index.indexOf(`
${INSIDE}
`);
  if (using < 0 || inside < using) out.push(`docs/README.md needs "${USING}" and then "${INSIDE}" as its top parts`);
  else {
    const insidePart = index.slice(inside);
    for (const f of guideFiles().filter((g) => g.startsWith('dev/'))) {
      if (!insidePart.includes(`](${f})`)) out.push(`developer guide not under "${INSIDE}": docs/${f}`);
    }
    if (index.indexOf(START) >= 0 && index.indexOf(START) < inside) out.push(`the decisions list is not under "${INSIDE}"`);
  }
  if (index.includes(START) && index.includes(END)) {
    if (withDecisions(index, decisionsList()) !== index) out.push('the decisions list is stale: run node scripts/docs-index.mjs --write');
  } else out.push('no decisions markers in docs/README.md');
  const links = new Set([...index.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)].map((m) => m[1]));
  for (const f of guideFiles()) {
    if (!links.has(f)) out.push(`guide not in the index: docs/${f}`);
  }
  for (const f of readdirSync(join(docs, 'decisions')).filter((f) => f.endsWith('.md')).sort()) {
    if (!links.has(`decisions/${f}`)) out.push(`decision not in the index: docs/decisions/${f}`);
  }
  for (const l of links) {
    if (/^[a-z]+:/i.test(l)) continue; // an outside link: not checked (never fetched)
    if (!existsSync(join(docs, l))) out.push(`link to a missing file: ${l}`);
  }
  return out;
}

// Pointers into the docs. Code, tests, guides and decisions point at a part of a guide in two forms:
//   <guide>.md "<heading>"     a heading quoted after the file (several: `<guide>.md "A", "B"`)
//   <guide>.md#<anchor>        a link anchor (GitHub's heading slug)
// A quoted pointer resolves when the quote is a heading of that file, backticks aside, or the start of one up to a
// word boundary ("Water" names "Water and lava"). The file is looked up from the pointing file's folder and its
// parents, then from docs/ and the repository root. A pointer to a file outside the repository is listed in OUTSIDE.
const SKIP_DIRS = new Set(['node_modules', '.git', '.work', '.claude', 'dist', 'coverage', 'recordings', 'fixtures-private']);
const SKIP_PATHS = new Set(['docker/data', 'bot/logs']); // the servers' worlds, the bot's logs
const SCAN_EXT = /\.(ts|tsx|mjs|cjs|js|md|yml|yaml|sh)$/;
/** Files named in a pointer that are not in this repository (another project's docs). */
export const OUTSIDE = new Set(['docs/api.md']); // Ollama's API documentation (bot/src/nl/ollama.ts)
/**
 * Files whose broken pointers are listed but do not fail the check yet: other work edits them now (the builder's
 * code and guide, the panel, commands, queue and getting-started guides, since 2026-11-30). Drop a row once that
 * work has landed and its pointers are fixed.
 */
export const WAITING = [
  /^bot\/src\/skills\/build\//, /^bot\/src\/chat\/commands-build\.ts$/, /^bot\/src\/skills\/craft\/(chain|recipes)\.ts$/,
  /^bot\/src\/skills\/items\/(obtain|catalog)\.ts$/, /^bot\/src\/skills\/home\/logistics\.ts$/,
  /^docs\/(build|crafting|panel|commands|queue|getting-started)\.md$/,
];
export const waiting = (problem) => WAITING.some((r) => r.test(problem.split(':')[0]));

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !SKIP_PATHS.has(posixRel(join(dir, e.name)))) walk(join(dir, e.name), out);
    } else if (SCAN_EXT.test(e.name)) out.push(join(dir, e.name));
  }
  return out;
}

const posixRel = (p) => relative(root, p).split(sep).join('/');
const plain = (s) => s.replace(/`/g, '').replace(/\s+/g, ' ').trim();

/** The headings of a markdown file, fenced code skipped; null when the file does not exist. */
const headingCache = new Map();
export function headings(file) {
  if (headingCache.has(file)) return headingCache.get(file);
  let out = null;
  if (existsSync(file) && statSync(file).isFile()) {
    out = [];
    let fence = false;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      if (fence) continue;
      const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
      if (m) out.push(m[1]);
    }
  }
  headingCache.set(file, out);
  return out;
}

/** GitHub's anchor for a heading: lower case, punctuation dropped, spaces to dashes; repeats get -1, -2. */
export function slugs(heads) {
  const seen = new Map();
  return heads.map((h) => {
    const base = h.toLowerCase().replace(/<[^>]*>/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/ /g, '-');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  });
}

/**
 * Whether `quote` names one of `heads`: equal, or a prefix that ends at a word boundary; case aside, and a heading's
 * own number ("1. ") aside.
 */
export function quoteMatches(quote, heads) {
  const q = plain(quote).toLowerCase();
  if (!q) return false;
  return heads.some((h) => {
    const p = plain(h).toLowerCase().replace(/^\d+(\.\d+)*\.?\s+(?=\D)/, (n) => (q.startsWith(n) ? n : ''));
    return p === q || (p.startsWith(q) && !/[\p{L}\p{N}_]/u.test(p[q.length] ?? ' '));
  });
}

/** `file`'s path under the root is written as on disk: `Docs/x.md` opens on Windows and macOS and is missing on Linux (CI). */
const sameCase = (file) => posixRel(realpathSync.native(file)) === posixRel(file);

/** The file a pointer names, seen from `from` (a file); null when not in the repository. */
export function locate(from, path) {
  const tries = [];
  for (let d = dirname(from); d.startsWith(root); d = dirname(d)) {
    tries.push(join(d, path));
    if (d === root) break;
  }
  tries.push(join(docs, path), join(root, path));
  return tries.find((t) => existsSync(t) && statSync(t).isFile() && sameCase(t)) ?? null;
}

/** Every pointer into a markdown file, from every scanned file: { file, line, path, quote? , anchor? }. */
export function pointers(files = walk(root)) {
  const out = [];
  const anchorRe = /(?<![\w/.:-])([\w./-]*\.md)#([\w-]+)/g;
  const quoteRe = /(?<![\w/.-])([\w./-]+\.md)((?:,? "[^"\n]+")+)/g;
  for (const f of files) {
    const lines = readFileSync(f, 'utf8').split(/\r?\n/);
    lines.forEach((text, i) => {
      for (const m of text.matchAll(anchorRe)) {
        if (/https?:\/\/\S*$/.test(text.slice(0, m.index))) continue; // a web link
        out.push({ file: f, line: i + 1, path: m[1], anchor: m[2] });
      }
      for (const m of text.matchAll(quoteRe)) {
        if (/https?:\/\/\S*$/.test(text.slice(0, m.index))) continue;
        for (const q of m[2].matchAll(/"([^"\n]+)"/g)) out.push({ file: f, line: i + 1, path: m[1], quote: q[1] });
      }
    });
  }
  return out;
}

/** Pointers that resolve to no heading: `bot/src/x.ts:12: docs/dev/flight-caves.md "Cave exit" (no such heading)`. */
export function pointerProblems(list = pointers()) {
  const out = [];
  for (const p of list) {
    const where = `${posixRel(p.file)}:${p.line}: ${p.path}${p.anchor !== undefined ? `#${p.anchor}` : ` "${p.quote}"`}`;
    const target = locate(p.file, p.path);
    if (!target) {
      if (!OUTSIDE.has(p.path)) out.push(`${where} (no such file)`);
      continue;
    }
    const heads = headings(target);
    if (!heads) continue;
    if (p.anchor !== undefined ? !slugs(heads).includes(p.anchor) : !quoteMatches(p.quote, heads)) out.push(`${where} (no such heading)`);
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2] ?? '';
  if (mode === '--write') {
    const index = readFileSync(indexFile, 'utf8');
    const next = withDecisions(index, decisionsList());
    if (next !== index) writeFileSync(indexFile, next);
    console.log(next === index ? 'docs/README.md: decisions list up to date' : `docs/README.md: decisions list written (${decisionsList().length})`);
  }
  const list = pointers();
  const broken = pointerProblems(list);
  const p = [...problems(), ...broken.filter((b) => !waiting(b))];
  for (const line of broken.filter(waiting)) console.log(`waiting: ${line}`);
  for (const line of p) console.log(line);
  if (!p.length) console.log(`docs index ok: ${guideFiles().length} guides, ${decisionsList().length} decisions, ${list.length} pointers`);
  else console.log(`${p.length} problems (${list.length} pointers checked)`);
  if (mode === '--check' && p.length) process.exit(1);
}
