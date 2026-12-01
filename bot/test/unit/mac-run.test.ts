// docs/dev/runbook.md "Tests on the Mac": the test-host runner's guards, without ssh. The bench worker
// cap (bot/scripts/workers.ts), the runner's refusals and its --dry-run, the live bot's `!test` series read from its
// log (scripts/mac/live.mjs), the prune of old checkouts (scripts/mac/prune.mjs), and that the committed files name no
// machine or home folder.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { capWorkers } from '../../scripts/workers.ts';

const RUNNER = fileURLToPath(new URL('../../../scripts/mac-run.mjs', import.meta.url));
const LIVE = new URL('../../../scripts/mac/live.mjs', import.meta.url);
const PRUNE = new URL('../../../scripts/mac/prune.mjs', import.meta.url);
const COMMITTED = ['../../../scripts/mac-run.mjs', '../../../scripts/mac/remote.sh', '../../../scripts/mac/live.mjs', '../../../scripts/mac/bds.mjs', '../../../scripts/mac/prune.mjs', '../../../docker/compose.mac.yml'];

function run(args: string[], env: Record<string, string | undefined>): { status: number | null; out: string; err: string } {
  const merged: NodeJS.ProcessEnv = { ...process.env, BEDROCKBOT_TEST_HOST: undefined, BEDROCKBOT_DEPLOY_HOST: undefined, BEDROCKBOT_TEST_DIR: undefined, BEDROCKBOT_TEST_NODE: undefined, ...env };
  const r = spawnSync(process.execPath, [RUNNER, ...args], { env: merged, encoding: 'utf8' });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

describe('bench worker cap (BEDROCKBOT_MAX_WORKERS)', () => {
  it('caps what was asked for, by default or by flag', () => {
    expect(capWorkers(8, '4')).toBe(4);
    expect(capWorkers(3, '4')).toBe(3);
    expect(capWorkers(10, '1')).toBe(1);
  });
  it('reads BEDROCKBOT_MAX_WORKERS by default', () => {
    vi.stubEnv('BEDROCKBOT_MAX_WORKERS', '2');
    expect(capWorkers(8)).toBe(2);
    vi.stubEnv('BEDROCKBOT_MAX_WORKERS', '');
    expect(capWorkers(8)).toBe(8);
    vi.unstubAllEnvs();
  });
  it('no cap when empty or not a positive number; never below 1', () => {
    expect(capWorkers(8, '')).toBe(8);
    expect(capWorkers(8, 'many')).toBe(8);
    expect(capWorkers(8, '0')).toBe(8);
    expect(capWorkers(0, '4')).toBe(1);
    expect(capWorkers(Number.NaN, '')).toBe(1);
  });
});

describe('mac-run: refusals and the dry run (no ssh)', () => {
  it('no host: exit 2 and says which variable to set', () => {
    const r = run(['--dry-run', '--', 'true'], {});
    expect(r.status).toBe(2);
    expect(r.err).toContain('BEDROCKBOT_TEST_HOST');
  });
  it('falls back to BEDROCKBOT_DEPLOY_HOST; the dry run names the copy and the command', () => {
    const r = run(['--dry-run', '--name', 'wt1', '--', 'BDS_E2E=1', 'pnpm', '--filter', 'bot', 'test:e2e', 'fly cave'], { BEDROCKBOT_DEPLOY_HOST: 'testbox' });
    expect(r.status).toBe(0);
    expect(r.out).toContain('with testbox:~/bbtest.noindex/checkouts/wt1');
    // an assignment stays an assignment, a word with a space is quoted
    expect(r.out).toContain("would run on testbox: BDS_E2E=1 pnpm --filter bot test:e2e 'fly cave'");
  });
  it('refuses unsafe names and paths', () => {
    expect(run(['--dry-run', '--name', '../x', '--', 'true'], { BEDROCKBOT_TEST_HOST: 'h' }).status).toBe(2);
    expect(run(['--dry-run', '--', 'true'], { BEDROCKBOT_TEST_HOST: 'h', BEDROCKBOT_TEST_DIR: '/abs' }).status).toBe(2);
    expect(run(['--dry-run', '--', 'true'], { BEDROCKBOT_TEST_HOST: 'h', BEDROCKBOT_TEST_DIR: 'a/../b' }).status).toBe(2);
    expect(run(['--dry-run', '--', 'true'], { BEDROCKBOT_TEST_HOST: 'h;rm' }).status).toBe(2);
    expect(run(['--bogus', '--', 'true'], { BEDROCKBOT_TEST_HOST: 'h' }).status).toBe(2);
  });
  it('nothing to run: exit 2', () => {
    expect(run([], { BEDROCKBOT_TEST_HOST: 'h' }).status).toBe(2);
  });
});

describe('the live bot\'s !test series from its log (the wait rule)', async () => {
  const { seriesState } = (await import(LIVE.href)) as { seriesState: (lines: string[], now?: number) => { running: boolean; series?: string; run?: string; stale?: boolean } };
  const at = (min: number, rest: string) => `${new Date(Date.UTC(2026, 10, 9, 2, min)).toISOString()} INFO  [test] ${rest}`;
  const now = Date.UTC(2026, 10, 9, 2, 16);

  it('a series from its kit line to its summary line', () => {
    const lines = [at(10, 'test cave: kit elytra; records x.jsonl'), at(11, 'test cave 1/3: !fly cave_end from 1 2 3')];
    expect(seriesState(lines, now)).toMatchObject({ running: true, series: 'cave', run: '1/3' });
    lines.push(at(12, 'command /tp @s 1 2 3: ok commands.tp.success.coordinates (60 ms)'), at(13, 'test cave 1/3: arrived in 41 s; damage 0'));
    expect(seriesState(lines, now).running).toBe(true);
    lines.push(at(14, 'test cave: 1/3 arrived (1 of 3 runs, stopped), 41 s a run, damage 0, 0 deaths, flown 80%, 0 bail-outs; ends arrived 1'));
    expect(seriesState(lines, now).running).toBe(false);
  });
  it('a series that stopped logging (the bot restarted mid-run) is not waited for', () => {
    expect(seriesState([at(1, 'test cave 2/5: !fly cave_end from 1 2 3')], now)).toMatchObject({ running: false, stale: true });
  });
  it('other lines do not start one', () => {
    expect(seriesState([at(14, 'command /testfor @s: ok commands.testfor.success (62 ms)'), at(15, 'ops: probe ok: op')], now).running).toBe(false);
  });
});

interface PruneRow { name: string; lastUsed: number; remove: boolean; why: string }
interface PruneMod {
  choosePrune: (entries: { name: string; lastUsed: number; changed?: number }[], opts?: { keep?: number; days?: number; now?: number; self?: string; kept?: Set<string>; busy?: Map<string, string> }) => PruneRow[];
  parsePruneArgs: (args: string[], opts?: { user?: boolean }) => { keep: number; days: number; dry: boolean; list: boolean; auto: boolean; self?: string };
  parseKeepFile: (text: string) => Set<string>;
  busyFromCwds: (cwds: string[], roots: string[]) => Map<string, string>;
  busyNames: (root: string, cwds: string[] | undefined, now?: number) => Map<string, string>;
  prune: (root: string, opts: { keep?: number; days?: number; dry?: boolean; self?: string; cwds?: string[] | (() => string[] | undefined); now?: number; log?: (s: string) => void }) => { rows: PruneRow[]; removed: string[]; note?: string };
  removeName: (root: string, name: string, stillDoomed: () => string | undefined) => string | undefined;
  autoPruneOn: (root: string) => boolean;
}

describe('mac-run prune: which old checkouts go (scripts/mac/prune.mjs)', async () => {
  const P = (await import(PRUNE.href)) as PruneMod;
  const now = Date.UTC(2026, 11, 1, 12);
  const daysAgo = (d: number) => now - d * 86_400_000;
  const removed = (rows: PruneRow[]) => rows.filter((r) => r.remove).map((r) => r.name).sort();

  it('removes the names not used for D days (default 3), keeps the newer ones', () => {
    const rows = P.choosePrune([{ name: 'a', lastUsed: daysAgo(0.5) }, { name: 'b', lastUsed: daysAgo(2.9) }, { name: 'c', lastUsed: daysAgo(3.1) }, { name: 'd', lastUsed: daysAgo(40) }], { now });
    expect(removed(rows)).toEqual(['c', 'd']);
    expect(rows.find((r) => r.name === 'c')?.why).toBe('not used for 3.1 days');
    expect(removed(P.choosePrune([{ name: 'b', lastUsed: daysAgo(2.9) }], { now, days: 2 }))).toEqual(['b']);
  });
  it('keeps at most N of the rest, newest first', () => {
    const entries = Array.from({ length: 15 }, (_, i) => ({ name: `n${i}`, lastUsed: daysAgo(0.1 + i / 10) }));
    const rows = P.choosePrune(entries, { now });
    expect(removed(rows)).toEqual(['n12', 'n13', 'n14']);
    expect(rows.find((r) => r.name === 'n14')?.why).toBe('beyond the newest 12');
    expect(removed(P.choosePrune(entries, { now, keep: 2 }))).toHaveLength(13);
    expect(removed(P.choosePrune(entries, { now, keep: 0 }))).toHaveLength(15);
  });
  it('never removes main, coord, the run doing the prune, a name in the keep file or one in use; they do not count in N', () => {
    const old = (name: string) => ({ name, lastUsed: daysAgo(30) });
    const entries = [old('main'), old('coord'), old('self1'), old('kept1'), old('busy1'), old('gone1'), { name: 'new1', lastUsed: daysAgo(0.1) }, { name: 'new2', lastUsed: daysAgo(0.2) }];
    const rows = P.choosePrune(entries, { now, keep: 1, self: 'self1', kept: new Set(['kept1']), busy: new Map([['busy1', 'holds slot1']]) });
    expect(removed(rows)).toEqual(['gone1', 'new2']);
    const why = Object.fromEntries(rows.map((r) => [r.name, r.why]));
    expect(why).toMatchObject({ main: 'always kept', coord: 'always kept', self1: 'this run', kept1: 'in the keep file', busy1: 'in use (holds slot1)', new1: 'recent' });
    expect(rows.map((r) => r.name).slice(0, 2)).toEqual(['new1', 'new2']); // newest first
  });
  it('never removes a name whose checkout changed in the last 30 minutes, whatever its last-use mark says', () => {
    const rows = P.choosePrune([{ name: 'synced', lastUsed: daysAgo(9), changed: now - 29 * 60_000 }, { name: 'idle', lastUsed: daysAgo(9), changed: now - 31 * 60_000 }, { name: 'marked', lastUsed: now - 60_000 }], { now, keep: 0 });
    expect(removed(rows)).toEqual(['idle']);
    expect(rows.find((r) => r.name === 'synced')?.why).toBe('changed in the last 30 minutes');
    expect(rows.find((r) => r.name === 'marked')?.why).toBe('changed in the last 30 minutes');
  });
  it('the keep file: one name a line, blanks and # comments ignored, odd names dropped', () => {
    expect([...P.parseKeepFile('b12\n\n  coordx  # the builder\r\n# all\n../etc\nmr1a\n')].sort()).toEqual(['b12', 'coordx', 'mr1a']);
  });
  it('a name is in use when a process works in its checkout or home', () => {
    const busy = P.busyFromCwds(['/h/t/checkouts/b16/node_modules/x', '/h/t/homes/rf1', '/h/t', '/h/t/checkouts', '/elsewhere/checkouts/zz', '/h/t/data/fly'], ['/h/t']);
    expect([...busy.keys()].sort()).toEqual(['b16', 'rf1']);
  });

  it('the arguments: --keep, --days, --dry-run from mac-run; --list, --auto and --self only on the host', () => {
    expect(P.parsePruneArgs([])).toMatchObject({ keep: 12, days: 3, dry: false, list: false, auto: false });
    expect(P.parsePruneArgs(['--keep', '4', '--days', '1.5', '--dry-run'], { user: true })).toMatchObject({ keep: 4, days: 1.5, dry: true });
    expect(P.parsePruneArgs(['--auto', '--self', 'mr1a'])).toMatchObject({ auto: true, self: 'mr1a' });
    for (const bad of [['--keep'], ['--keep', '-1'], ['--keep', 'x'], ['--days', '0'], ['--days', 'abc'], ['--self', '../x'], ['--force']]) {
      expect(() => P.parsePruneArgs(bad)).toThrow();
    }
    for (const hostOnly of [['--list'], ['--auto'], ['--self', 'a']]) expect(() => P.parsePruneArgs(hostOnly, { user: true })).toThrow();
  });
  it('mac-run prune: bad arguments exit 2 before any ssh; --dry-run before it is the runner\'s dry run', () => {
    expect(run(['prune', '--keep', 'many'], { BEDROCKBOT_TEST_HOST: 'h' })).toMatchObject({ status: 2 });
    expect(run(['prune', '--self', 'x'], { BEDROCKBOT_TEST_HOST: 'h' }).err).toContain('unknown prune option --self');
    const r = run(['--dry-run', '--name', 'mr1t', 'prune', '--keep', '3', '--dry-run'], { BEDROCKBOT_TEST_HOST: 'testbox' });
    expect(r.status).toBe(0);
    expect(r.out).toContain('would run on testbox: prune');
  });

  it('on a test root: removes the old pairs (checkout and home), keeps the rest, nothing without the process list', () => {
    const root = mkdtempSync(join(tmpdir(), 'mr-prune-'));
    const tnow = Date.now(); // the clock the sync lock and the slot holder are judged by
    const ago = (d: number) => new Date(tnow - d * 86_400_000);
    try {
      const make = (name: string, ageDays: number, { home = true, marker = true } = {}) => {
        const co = join(root, 'checkouts', name);
        mkdirSync(join(co, '.mac-run'), { recursive: true });
        const t = ago(ageDays);
        writeFileSync(join(co, '.mac-run', 'manifest.json'), '[]');
        utimesSync(join(co, '.mac-run', 'manifest.json'), t, t);
        if (marker) {
          writeFileSync(join(co, '.mac-run', 'last-used'), '');
          utimesSync(join(co, '.mac-run', 'last-used'), t, t);
        }
        mkdirSync(join(co, 'node_modules', 'x'), { recursive: true });
        writeFileSync(join(co, 'node_modules', 'x', 'index.js'), '');
        writeFileSync(join(co, 'package.json'), '{}');
        for (const d of [join(co, 'node_modules'), join(co, '.mac-run'), co]) utimesSync(d, t, t);
        if (home) {
          mkdirSync(join(root, 'homes', name, 'Library'), { recursive: true });
          utimesSync(join(root, 'homes', name), t, t);
        }
      };
      make('main', 50);
      make('fresh', 0.2);
      make('oldmarker', 1, { marker: false }); // last use from the manifest of its last sync
      make('stale', 9);
      make('kept', 9);
      make('busy', 9);
      make('locked', 9);
      make('syncing', 9);
      mkdirSync(join(root, 'homes', 'orphan'), { recursive: true });
      utimesSync(join(root, 'homes', 'orphan'), ago(5), ago(5));
      writeFileSync(join(root, 'keep'), 'kept\n');
      mkdirSync(join(root, 'locks', 'slot1'), { recursive: true });
      writeFileSync(join(root, 'locks', 'slot1', 'owner'), `${process.pid} locked 2026-12-01T00:00:00Z\n`);
      mkdirSync(join(root, 'checkouts', 'syncing', '.mac-run', 'sync.lock'));
      utimesSync(join(root, 'checkouts', 'syncing', '.mac-run'), ago(9), ago(9));
      make('touched', 9);
      utimesSync(join(root, 'checkouts', 'touched', 'node_modules'), ago(0.01), ago(0.01)); // an install 15 minutes ago
      const cwds = [join(root, 'checkouts', 'busy', 'bot')];
      const lines: string[] = [];

      expect(P.prune(root, { now: tnow, log: (s) => lines.push(s) }).removed).toEqual([]); // no process list: nothing
      expect(lines.join('\n')).toContain('nothing removed');

      const dry = P.prune(root, { now: tnow, cwds, dry: true, log: () => {} });
      expect(dry.removed).toEqual([]);
      expect(removed(dry.rows)).toEqual(['orphan', 'stale']);
      expect(existsSync(join(root, 'checkouts', 'stale'))).toBe(true);

      // a process that starts working in a doomed name between the choice and its removal keeps it
      let asked = 0;
      const late = () => (asked++ === 0 ? cwds : [...cwds, join(root, 'homes', 'orphan')]);
      const r = P.prune(root, { now: tnow, cwds: late, self: 'fresh', log: (s) => lines.push(s) });
      expect(r.removed).toEqual(['stale']);
      expect(lines.join('\n')).toContain('prune: left orphan (in use (a process works in it))');
      expect(existsSync(join(root, 'checkouts', 'stale'))).toBe(false);
      expect(existsSync(join(root, 'homes', 'stale'))).toBe(false);
      expect(existsSync(join(root, 'homes', 'orphan'))).toBe(true);
      expect(existsSync(join(root, 'trash'))).toBe(false); // deleted in place, nothing moved
      for (const n of ['main', 'fresh', 'oldmarker', 'kept', 'busy', 'locked', 'syncing', 'touched']) expect(existsSync(join(root, 'checkouts', n))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a name is removed under its own sync lock: a sync holding it keeps the name, a sync after finds no copy', () => {
    const root = mkdtempSync(join(tmpdir(), 'mr-prune-'));
    try {
      const co = join(root, 'checkouts', 'n1');
      mkdirSync(join(co, '.mac-run', 'sync.lock'), { recursive: true });
      mkdirSync(join(root, 'homes', 'n1'), { recursive: true });
      expect(P.removeName(root, 'n1', () => undefined)).toBe('a sync of it holds its lock');
      expect(existsSync(join(root, 'homes', 'n1'))).toBe(true);
      rmSync(join(co, '.mac-run', 'sync.lock'), { recursive: true });
      let lockSeen = false;
      expect(P.removeName(root, 'n1', () => ((lockSeen = existsSync(join(co, '.mac-run', 'sync.lock'))), undefined))).toBeUndefined();
      expect(lockSeen).toBe(true); // the checks run again with the lock held
      expect(existsSync(co)).toBe(false);
      expect(existsSync(join(root, 'homes', 'n1'))).toBe(false);
      mkdirSync(join(co, 'bot'), { recursive: true });
      expect(P.removeName(root, 'n1', () => 'used meanwhile')).toBe('used meanwhile');
      expect(existsSync(join(co, 'bot'))).toBe(true);
      expect(existsSync(join(co, '.mac-run', 'sync.lock'))).toBe(false); // the lock is let go
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('the automatic prune is off unless prune.on exists, and prune.off wins', () => {
    const root = mkdtempSync(join(tmpdir(), 'mr-prune-'));
    try {
      expect(P.autoPruneOn(root)).toBe(false);
      writeFileSync(join(root, 'prune.on'), '');
      expect(P.autoPruneOn(root)).toBe(true);
      writeFileSync(join(root, 'prune.off'), '');
      expect(P.autoPruneOn(root)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('committed runner files name no machine, account or home folder', () => {
  it.each(COMMITTED)('%s', (rel) => {
    const text = readFileSync(new URL(rel, import.meta.url), 'utf8');
    expect(text).not.toMatch(/\/Users\/[a-z]|\/home\/[a-z]|[A-Z]:[\\/]Users|\b(?:192\.168|10\.\d+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d+\.\d+\b/); // home paths, LAN / Tailscale addresses
  });
});
