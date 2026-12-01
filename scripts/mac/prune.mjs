#!/usr/bin/env node
// Old test checkouts and their sandbox homes on the test host (docs/dev/runbook.md "Disk: old checkouts"). Runs ON
// the test host, started by scripts/mac/remote.sh: `node scripts/mac-run.mjs prune|status` from the dev machine, and
// in the background at the start of a run (at most once an hour) while the file <root>/prune.on exists.
//
//   node scripts/mac/prune.mjs [--keep N] [--days D] [--dry-run] [--self NAME]   remove the unused names
//   node scripts/mac/prune.mjs --list [--keep N] [--days D] [--self NAME]        each name: last use, size, its fate
//   node scripts/mac/prune.mjs --auto --self NAME                                a run's prune (prune.on, once an hour)
//
// A name is the pair checkouts/<name> and homes/<name> under BEDROCKBOT_TEST_ROOT. A prune removes the names not used
// for D days (default 3) and keeps at most N (default 12) of the rest, newest first. It never removes main or coord,
// the name of the run doing the prune (--self), a name in the keep file (<root>/keep, one per line, # comments), a
// name whose checkout or home changed in the last 30 minutes, or a name in use: a live slot holder, a sync in
// progress, or a process whose working folder is in its checkout or home. When it cannot see the processes' working
// folders it removes nothing. A name is deleted in place, one at a time, holding the name's own sync lock (a sync of
// that name waits, then starts a fresh copy), after its checks are made again under that lock. The automatic prune is
// off unless <root>/prune.on exists, and off whenever <root>/prune.off exists. Exit 0 done, 1 not done (another
// prune, no process list), 2 usage.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statfsSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PROTECTED = ['main', 'coord'];
export const DEFAULT_KEEP = 12;
export const DEFAULT_DAYS = 3;
/** A name whose checkout or home changed this recently is never removed, whatever its last-use mark says. */
export const FRESH_MS = 30 * 60_000;
/** The run's prune starts at most this often (the stamp <root>/locks/prune.last). */
export const AUTO_EVERY_MS = 60 * 60_000;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DAY_MS = 86_400_000;
/** A sync lock older than this is stale (mac-run.mjs's REMOTE_DIFF uses the same); the prune renews its own. */
const SYNC_STALE_MS = 120_000;
/** A prune lock whose holder lives on is taken over after this. */
const LOCK_STALE_MS = 2 * 60 * 60_000;

/**
 * The arguments. `user` limits them to what `node scripts/mac-run.mjs prune` takes (--keep, --days, --dry-run).
 * Throws an Error whose message says what is wrong.
 */
export function parsePruneArgs(args, { user = false } = {}) {
  const o = { keep: DEFAULT_KEEP, days: DEFAULT_DAYS, dry: false, list: false, auto: false, self: undefined };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const value = () => {
      if (i + 1 >= args.length) throw new Error(`${a} needs a value`);
      return args[++i];
    };
    if (a === '--keep') {
      const v = value();
      if (!/^\d{1,4}$/.test(v)) throw new Error(`--keep takes a whole number of names (got ${JSON.stringify(v)})`);
      o.keep = Number(v);
    } else if (a === '--days') {
      const v = value();
      if (!/^\d{1,4}(\.\d+)?$/.test(v) || Number(v) <= 0) throw new Error(`--days takes a number of days above 0 (got ${JSON.stringify(v)})`);
      o.days = Number(v);
    } else if (a === '--dry-run') o.dry = true;
    else if (!user && a === '--list') o.list = true;
    else if (!user && a === '--auto') o.auto = true;
    else if (!user && a === '--self') {
      const v = value();
      if (!SAFE_NAME.test(v)) throw new Error(`--self takes a checkout name (got ${JSON.stringify(v)})`);
      o.self = v;
    } else throw new Error(`unknown prune option ${a} (--keep N, --days D, --dry-run)`);
  }
  return o;
}

/** The keep file's names: one per line, blanks and `#` comments ignored, anything not a checkout name dropped. */
export function parseKeepFile(text) {
  const names = new Set();
  for (const line of text.split(/\r?\n/)) {
    const n = line.replace(/#.*/, '').trim();
    if (SAFE_NAME.test(n)) names.add(n);
  }
  return names;
}

/** The names whose checkout or home holds one of these working folders (absolute paths), under any of the roots. */
export function busyFromCwds(cwds, roots) {
  const busy = new Map();
  for (const p of cwds) {
    for (const root of roots) {
      const rel = relative(root, p);
      if (rel.startsWith('..') || rel === '' || /^[A-Za-z]:/.test(rel)) continue;
      const [kind, name] = rel.split(sep);
      if ((kind === 'checkouts' || kind === 'homes') && name && SAFE_NAME.test(name)) busy.set(name, 'a process works in it');
    }
  }
  return busy;
}

/**
 * Which names a prune removes. `entries`: [{ name, lastUsed (ms), changed? (ms, the newest change seen in its
 * folders) }]; `busy`: name -> why it is in use. Returns every entry with `remove` and `why`, the newest first.
 */
export function choosePrune(entries, { keep = DEFAULT_KEEP, days = DEFAULT_DAYS, now = Date.now(), self, kept = new Set(), busy = new Map() } = {}) {
  const out = [];
  const rest = [];
  for (const e of entries) {
    let why;
    if (PROTECTED.includes(e.name)) why = 'always kept';
    else if (e.name === self) why = 'this run';
    else if (kept.has(e.name)) why = 'in the keep file';
    else if (busy.has(e.name)) why = `in use (${busy.get(e.name)})`;
    else if (now - Math.max(e.lastUsed, e.changed ?? 0) < FRESH_MS) why = `changed in the last ${FRESH_MS / 60_000} minutes`;
    if (why) out.push({ ...e, remove: false, why });
    else rest.push(e);
  }
  rest.sort((a, b) => b.lastUsed - a.lastUsed || a.name.localeCompare(b.name));
  let recent = 0;
  for (const e of rest) {
    const age = (now - e.lastUsed) / DAY_MS;
    if (age > days) out.push({ ...e, remove: true, why: `not used for ${age.toFixed(1)} days` });
    else if (recent < keep) {
      recent++;
      out.push({ ...e, remove: false, why: 'recent' });
    } else out.push({ ...e, remove: true, why: `beyond the newest ${keep}` });
  }
  return out.sort((a, b) => b.lastUsed - a.lastUsed || a.name.localeCompare(b.name));
}

// ---- the test root ---------------------------------------------------------------------------------------------

const mtime = (p) => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return undefined;
  }
};

const list = (d) => {
  try {
    return readdirSync(d);
  } catch {
    return [];
  }
};

/**
 * One name's last use (the newest of the run's mark, the last sync's manifest and the home folder) and its newest
 * change seen (those, the checkout's own folder, its .mac-run and node_modules folders).
 */
export function readEntry(root, name) {
  const co = join(root, 'checkouts', name);
  const home = join(root, 'homes', name);
  const marks = [mtime(join(co, '.mac-run', 'last-used')), mtime(join(co, '.mac-run', 'manifest.json')), mtime(home)].filter((t) => t !== undefined);
  const lastUsed = marks.length ? Math.max(...marks) : (mtime(co) ?? 0);
  const changes = [lastUsed, mtime(co), mtime(join(co, '.mac-run')), mtime(join(co, 'node_modules'))].filter((t) => t !== undefined);
  return { name, lastUsed, changed: Math.max(...changes) };
}

export function readEntries(root) {
  const names = new Set([...list(join(root, 'checkouts')), ...list(join(root, 'homes'))].filter((n) => SAFE_NAME.test(n)));
  return [...names].map((name) => readEntry(root, name));
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/** The working folders of every process we can see, or undefined when we cannot tell (no /proc, no lsof). */
function processCwds() {
  if (existsSync('/proc/self/cwd')) {
    const out = [];
    for (const pid of list('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      try {
        out.push(realpathSync(`/proc/${pid}/cwd`));
      } catch {}
    }
    return out;
  }
  const r = spawnSync('lsof', ['-d', 'cwd', '-Fn'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error || !r.stdout) return undefined;
  return r.stdout.split('\n').filter((l) => l.startsWith('n/')).map((l) => l.slice(1));
}

/** The names in use: live slot holders, syncs in progress and (when given) processes working inside. */
export function busyNames(root, cwds, now = Date.now()) {
  const roots = [root];
  try {
    const real = realpathSync(root);
    if (real !== root) roots.push(real);
  } catch {}
  const busy = cwds ? busyFromCwds(cwds, roots) : new Map();
  for (const slot of list(join(root, 'locks')).filter((s) => /^slot\d+$/.test(s))) {
    let owner = '';
    try {
      owner = readFileSync(join(root, 'locks', slot, 'owner'), 'utf8');
    } catch {}
    const [pid, name] = owner.trim().split(/\s+/);
    if (name && pidAlive(Number(pid))) busy.set(name, `holds ${slot}`);
  }
  for (const name of list(join(root, 'checkouts'))) {
    const t = mtime(join(root, 'checkouts', name, '.mac-run', 'sync.lock'));
    if (t !== undefined && now - t < SYNC_STALE_MS) busy.set(name, 'a sync');
  }
  return busy;
}

function readKeep(root) {
  try {
    return parseKeepFile(readFileSync(join(root, 'keep'), 'utf8'));
  } catch {
    return new Set();
  }
}

/** Bytes on disk under a folder (allocated blocks; a node_modules folder skipped when asked). */
function diskBytes(dir, skipNodeModules) {
  let total = 0;
  const walk = (d) => {
    for (const e of list(d)) {
      const p = join(d, e);
      let st;
      try {
        st = lstatSync(p);
      } catch {
        continue;
      }
      total += st.blocks !== undefined ? st.blocks * 512 : st.size;
      if (st.isDirectory() && !(skipNodeModules && e === 'node_modules')) walk(p);
    }
  };
  walk(dir);
  return total;
}

const freeBytes = (root) => {
  try {
    const s = statfsSync(root);
    return s.bavail * s.bsize;
  } catch {
    return undefined;
  }
};

const mb = (b) => `${Math.round(b / 1e6)} MB`;
const iso = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

/** The prune lock (<root>/locks/prune): one prune at a time; a dead holder's or a 2-hour-old lock is taken over. */
function lock(root) {
  const dir = join(root, 'locks', 'prune');
  mkdirSync(join(root, 'locks'), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, 'pid'), String(process.pid));
      return () => rmSync(dir, { recursive: true, force: true });
    } catch {
      let pid = 0;
      try {
        pid = Number(readFileSync(join(dir, 'pid'), 'utf8'));
      } catch {}
      const t = mtime(dir) ?? 0;
      if (pidAlive(pid) && Date.now() - t < LOCK_STALE_MS) return undefined;
      if (!pid && Date.now() - t < 10_000) return undefined; // being taken right now
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return undefined;
}

/** Deletes a tree file by file, calling `tick` after each (it renews the name's lock). */
function removeTree(p, tick) {
  let st;
  try {
    st = lstatSync(p);
  } catch {
    return;
  }
  if (st.isDirectory()) {
    for (const e of list(p)) removeTree(join(p, e), tick);
    rmdirSync(p);
  } else unlinkSync(p);
  tick();
}

/**
 * Deletes one name in place. Takes the name's sync lock first (checkouts/<name>/.mac-run/sync.lock, the lock a sync
 * of that name takes), asks `stillDoomed` again under it, then deletes the home and the checkout and lets the lock go
 * last. A sync that waits meanwhile starts a fresh copy. Returns undefined when done, else why not.
 */
export function removeName(root, name, stillDoomed) {
  const co = join(root, 'checkouts', name);
  const home = join(root, 'homes', name);
  const lockDir = join(co, '.mac-run', 'sync.lock');
  let held = false;
  if (existsSync(co)) {
    try {
      mkdirSync(join(co, '.mac-run'), { recursive: true });
      mkdirSync(lockDir);
      held = true;
    } catch {
      return 'a sync of it holds its lock';
    }
  }
  let last = Date.now();
  const tick = () => {
    if (!held || Date.now() - last < 5000) return;
    last = Date.now();
    try {
      utimesSync(lockDir, new Date(), new Date());
    } catch {}
  };
  try {
    const why = stillDoomed();
    if (why) return why;
    removeTree(home, tick);
    for (const e of list(co)) if (e !== '.mac-run') removeTree(join(co, e), tick);
    for (const e of list(join(co, '.mac-run'))) if (e !== 'sync.lock') removeTree(join(co, '.mac-run', e), tick);
    return undefined;
  } catch (e) {
    return `stopped: ${e.message}`;
  } finally {
    if (held) {
      try {
        rmdirSync(lockDir);
        rmdirSync(join(co, '.mac-run'));
        rmdirSync(co);
      } catch {} // a sync that took the name meanwhile keeps its new copy
    }
  }
}

/**
 * One prune of the test root. `cwds` are the processes' working folders (undefined: unknown, so nothing is removed
 * unless `dry`; a function is asked again before each name). Returns { rows, removed, freed, note } and prints what
 * it does.
 */
export function prune(root, { keep = DEFAULT_KEEP, days = DEFAULT_DAYS, dry = false, self, cwds, now = Date.now(), log = console.log } = {}) {
  const getCwds = typeof cwds === 'function' ? cwds : () => cwds;
  const first = getCwds();
  const kept = readKeep(root);
  const rows = choosePrune(readEntries(root), { keep, days, now, self, kept, busy: busyNames(root, first, now) });
  const doomed = rows.filter((r) => r.remove);
  if (dry) {
    for (const r of rows.filter((x) => !x.remove && x.why !== 'recent')) log(`prune: keeps ${r.name} (${r.why})`);
    for (const r of doomed) log(`prune: would remove ${r.name} (${r.why}; last used ${iso(r.lastUsed)})`);
    log(`prune: would remove ${doomed.length} of ${rows.length} names (--keep ${keep}, --days ${days})${first === undefined ? '; the processes could not be seen, so a real prune would remove nothing' : ''}`);
    return { rows, removed: [] };
  }
  if (first === undefined) {
    log('prune: cannot see which folders processes work in (no lsof or /proc): nothing removed');
    return { rows, removed: [], note: 'no process list' };
  }
  const t0 = Date.now();
  const free0 = freeBytes(root);
  const removed = [];
  for (const r of doomed) {
    // the checks again, for this name only: its folders read just before its lock is taken (the lock itself changes
    // .mac-run), the processes and slots under the lock (its sync lock is now ours)
    const e = readEntry(root, r.name);
    const why = removeName(root, r.name, () => {
      if (Date.now() - Math.max(e.lastUsed, e.changed) < FRESH_MS) return 'changed meanwhile';
      if (e.lastUsed > r.lastUsed) return 'used meanwhile';
      const cw = getCwds();
      if (cw === undefined) return 'the processes could not be seen';
      const inUse = busyNames(root, cw).get(r.name);
      if (inUse && inUse !== 'a sync') return `in use (${inUse})`;
      return undefined;
    });
    if (why) log(`prune: left ${r.name} (${why})`);
    else {
      removed.push(r.name);
      log(`prune: removed ${r.name} (${r.why}; last used ${iso(r.lastUsed)})`);
    }
  }
  const free1 = freeBytes(root);
  const freed = free0 !== undefined && free1 !== undefined ? free1 - free0 : undefined;
  log(`prune: removed ${removed.length} of ${rows.length} names in ${((Date.now() - t0) / 1000).toFixed(1)} s${freed !== undefined ? `, the disk has ${mb(freed)} more free (${mb(free1)} free)` : ''}`);
  return { rows, removed, freed };
}

/** `--list`: every name with its last use, its own files (the checkout without node_modules) and home, and its fate. */
function printList(root, o, cwds) {
  const rows = choosePrune(readEntries(root), { keep: o.keep, days: o.days, self: o.self, kept: readKeep(root), busy: busyNames(root, cwds) });
  const w = Math.max(4, ...rows.map((r) => r.name.length));
  console.log(`checkouts (${rows.length}; last use UTC, own files without node_modules, home; node_modules are clones or links of the store):`);
  for (const r of rows) {
    const co = diskBytes(join(root, 'checkouts', r.name), true);
    const home = diskBytes(join(root, 'homes', r.name), false);
    console.log(`  ${r.name.padEnd(w)}  ${iso(r.lastUsed)}  ${mb(co).padStart(7)}  ${mb(home).padStart(7)}  ${r.remove ? `a prune removes it: ${r.why}` : `kept: ${r.why}`}`);
  }
  const doomed = rows.filter((r) => r.remove);
  const free = freeBytes(root);
  console.log(`a prune (--keep ${o.keep}, --days ${o.days}) would remove ${doomed.length} of ${rows.length}${doomed.length ? `: ${doomed.map((r) => r.name).join(' ')}` : ''}${free !== undefined ? `; ${mb(free)} free` : ''}`);
  if (cwds === undefined) console.log('the processes\' working folders could not be seen (no lsof or /proc): a prune would remove nothing');
}

/** Whether the run's prune may start: only while <root>/prune.on exists and <root>/prune.off does not. */
export function autoPruneOn(root) {
  return existsSync(join(root, 'prune.on')) && !existsSync(join(root, 'prune.off'));
}

function main(argv) {
  let o;
  try {
    o = parsePruneArgs(argv);
  } catch (e) {
    console.error(`prune: ${e.message}`);
    return 2;
  }
  const root = process.env.BEDROCKBOT_TEST_ROOT;
  if (!root || !existsSync(join(root, 'checkouts'))) {
    console.error('prune: BEDROCKBOT_TEST_ROOT must name the test root (it holds checkouts/)');
    return 2;
  }
  if (o.list) {
    printList(root, o, processCwds());
    return 0;
  }
  if (o.auto && !autoPruneOn(root)) return 0;
  const unlock = o.dry ? () => {} : lock(root);
  if (!unlock) {
    if (!o.auto) console.log('prune: another prune is running');
    return o.auto ? 0 : 1;
  }
  try {
    const stampFile = join(root, 'locks', 'prune.last');
    if (o.auto) {
      const t = mtime(stampFile);
      if (t !== undefined && Date.now() - t < AUTO_EVERY_MS) return 0;
    }
    if (!o.dry) writeFileSync(stampFile, `${new Date().toISOString()} ${o.self ?? '-'}\n`);
    const r = prune(root, { keep: o.keep, days: o.days, dry: o.dry, self: o.self, cwds: processCwds, log: (s) => console.log(o.auto ? `${new Date().toISOString()} ${s}` : s) });
    return r.note ? 1 : 0;
  } finally {
    unlock();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
