// Track SC1, `!scan` (docs/operator.md "Scanning an area", docs/dev/operator.md "The scan"): the stop planner (every
// unseen chunk covered, the order, the gaps only), the words, the choice of a way and its refusals, the commands a scan
// may send, the save on disk, and the run on a fake server: a teleport scan back where it started in its game mode, and
// the way back after a stop, a pause, a death and a lost connection or a restart; a walk's gaps with their reasons.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { flyFacts, idleLine, ScanProcess } from '../../../src/chat/commands-scan.ts';
import {
  areaChunks,
  chooseMethod,
  chunkKey,
  coverOf,
  flyLegs,
  isSpectator,
  keyChunk,
  MAX_CHUNKS,
  modeWord,
  parseScanArgs,
  planSeconds,
  planStops,
  restoreCommands,
  scanSendable,
  stepOf,
  timeWords as timeWordsOf,
  TP_STOP_S,
  wayBlocks,
  type ChunkXZ,
  type ChoiceFacts,
  type ScanArea,
  type ScanMethod,
  type ScanSave,
} from '../../../src/skills/scan/plan.ts';
import { ModeKeeper, Scanner, type ScanDeps } from '../../../src/skills/scan/scanner.ts';
import { parseScanSave, ScanStore } from '../../../src/skills/scan/state.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import type { Vec3 } from '../../../src/world/types.ts';

const disc = (r: number, x = 0, z = 0): ScanArea => ({ kind: 'disc', x, z, r });
const within = (a: ChunkXZ, b: ChunkXZ, r: number): boolean => (a.cx - b.cx) ** 2 + (a.cz - b.cz) ** 2 <= r * r;

describe('Track SC1: the stop planner', () => {
  it('every unseen chunk of a teleport plan is within the cover of its stop, and the stops are few', () => {
    for (const cover of [3, 8, 9]) {
      const chunks = areaChunks(disc(400));
      const p = planStops(chunks, cover, 'tp', { x: 0, z: 0 });
      const keys = new Set(chunks.map((c) => chunkKey(c.cx, c.cz)));
      const owned = new Set<number>();
      for (const s of p.stops)
        for (const k of s.chunks) {
          expect(within(keyChunk(k), s, cover)).toBe(true);
          owned.add(k);
        }
      // every chunk belongs to a stop, once
      expect(owned).toEqual(keys);
      expect(p.stops.reduce((n, s) => n + s.chunks.length, 0)).toBe(keys.size);
      // a square of step a side for every stop at most: the stops are about area / step^2
      const step = stepOf(cover, 'tp');
      expect(p.step).toBe(step);
      expect(p.stops.length).toBeLessThanOrEqual(Math.ceil(chunks.length / (step * step)) * 2 + 8);
    }
  });

  it('the order is the shortest of the sweeps, the spiral and the nearest first, from where the bot stands', () => {
    const chunks = areaChunks({ kind: 'box', x1: 0, z1: 0, x2: 1023, z2: 511 });
    const p = planStops(chunks, 8, 'tp', { x: -50, z: -50 });
    // a 64 x 32 box at step 11: 6 x 3 stops; along the long side is shortest
    expect(p.stops.length).toBe(18);
    expect(['rows', 'nearest']).toContain(p.order);
    expect(p.blocks).toBeCloseTo(wayBlocks(p.stops, { x: -50, z: -50 }), 6);
    // the first stop is the one nearest the start corner
    const d0 = (q: { x: number; z: number }) => Math.hypot(q.x + 50, q.z + 50);
    expect(Math.min(...p.stops.map(d0))).toBe(d0(p.stops[0]!));
    // no two consecutive stops more than two steps apart (a sweep, not a zig-zag over the box)
    for (let i = 1; i < p.stops.length; i++) expect(Math.hypot(p.stops[i]!.x - p.stops[i - 1]!.x, p.stops[i]!.z - p.stops[i - 1]!.z)).toBeLessThanOrEqual(2 * 11 * 16 + 1);
  });

  it('gaps only: a disc whose middle is seen plans stops in the ring left, none in the middle', () => {
    const all = areaChunks(disc(384));
    const seen = new Set(areaChunks(disc(256)).map((c) => chunkKey(c.cx, c.cz)));
    const unseen = all.filter((c) => !seen.has(chunkKey(c.cx, c.cz)));
    const full = planStops(all, 9, 'tp', { x: 0, z: 0 });
    const gaps = planStops(unseen, 9, 'tp', { x: 0, z: 0 });
    expect(gaps.stops.length).toBeGreaterThan(0);
    expect(gaps.stops.length).toBeLessThan(full.stops.length);
    for (const s of gaps.stops) for (const k of s.chunks) expect(seen.has(k)).toBe(false);
    // each stop sits near the ring it is for (no stop at the middle)
    for (const s of gaps.stops) expect(Math.hypot(s.x, s.z)).toBeGreaterThan(256 - 9 * 16);
    expect(planStops([], 9, 'tp', { x: 0, z: 0 }).stops).toEqual([]);
  });

  it('a walk and a flight plan lanes twice as far apart; the estimate counts the way', () => {
    expect(stepOf(9, 'tp')).toBe(12);
    expect(stepOf(9, 'walk')).toBe(17);
    expect(stepOf(9, 'fly')).toBe(17);
    const chunks = areaChunks(disc(512));
    const tp = planStops(chunks, 9, 'tp', { x: 0, z: 0 });
    const walk = planStops(chunks, 9, 'walk', { x: 0, z: 0 });
    expect(walk.stops.length).toBeLessThan(tp.stops.length);
    expect(planSeconds(tp, 'tp', { x: 0, z: 0 })).toBe(tp.stops.length * 2.5 + 4);
    expect(planSeconds(walk, 'walk', { x: 0, z: 0 })).toBeGreaterThan(walk.blocks / 4.3);
    expect(flyLegs(walk, { x: 0, z: 0 })).toHaveLength(walk.stops.length + 1);
  });

  it('the cover is the server radius less one, and a default before it is known', () => {
    expect(coverOf(10)).toBe(9);
    expect(coverOf(undefined)).toBe(8);
    expect(coverOf(64)).toBe(12);
    expect(coverOf(1)).toBe(1);
  });
});

describe('Track SC1: the words', () => {
  const here = { x: 10.5, z: -3.5 };
  it('reads a disc, a point, home, a box and a way word', () => {
    expect(parseScanArgs(['256'], here, undefined)).toEqual({ op: 'scan', area: { kind: 'disc', x: 10.5, z: -3.5, r: 256 }, method: undefined });
    expect(parseScanArgs(['256', '100', '-40', 'tp'], here, undefined)).toEqual({ op: 'scan', area: { kind: 'disc', x: 100.5, z: -39.5, r: 256 }, method: 'tp' });
    expect(parseScanArgs(['64', 'home', 'walk'], here, { x: 5.5, z: 5.5 })).toEqual({ op: 'scan', area: { kind: 'disc', x: 5.5, z: 5.5, r: 64 }, method: 'walk' });
    expect(parseScanArgs(['100', '50', '-20', '-80', 'fly'], here, undefined)).toEqual({ op: 'scan', area: { kind: 'box', x1: -20, z1: -80, x2: 100, z2: 50 }, method: 'fly' });
    expect(parseScanArgs(['status'], here, undefined)).toEqual({ op: 'status' });
    expect(parseScanArgs(['stop'], here, undefined)).toEqual({ op: 'stop' });
  });
  it('refuses what it cannot take, with why', () => {
    expect(parseScanArgs(['8'], here, undefined)).toEqual({ error: expect.stringMatching(/radius is 16 to 2048/) as unknown });
    expect(parseScanArgs(['64', 'home'], here, undefined)).toEqual({ error: expect.stringMatching(/no home point/) as unknown });
    expect(parseScanArgs(['0', '0', '5000', '10'], here, undefined)).toEqual({ error: expect.stringMatching(/5001 x 11: a side is at most 4096/) as unknown });
    expect(parseScanArgs(['nowhere'], here, undefined)).toEqual({ error: expect.stringMatching(/^usage: !scan/) as unknown });
    expect(parseScanArgs(['64'], undefined, undefined)).toEqual({ error: expect.stringMatching(/not ready/) as unknown });
  });
});

describe('Track SC1: the way and its refusals', () => {
  const plan = (m: ScanMethod) => planStops(areaChunks(disc(256)), 9, m, { x: 0, z: 0 });
  const facts = (o: Partial<ChoiceFacts> = {}): ChoiceFacts => ({
    op: { state: 'op' },
    fly: { covers: () => ({ ok: true }) },
    unseen: 800,
    plan,
    from: { x: 0, z: 0 },
    ...o,
  });
  it('teleport when op, else a flight the kit covers, else a walk', () => {
    expect(chooseMethod(undefined, facts())).toMatchObject({ method: 'tp' });
    expect(chooseMethod(undefined, facts({ op: { state: 'not_op', why: 'the server gives me member rights' } }))).toMatchObject({ method: 'fly' });
    expect(chooseMethod(undefined, facts({ op: { state: 'not_op' }, fly: { refuse: 'no elytra', covers: () => ({ ok: true }) } }))).toMatchObject({ method: 'walk' });
    expect(chooseMethod(undefined, facts({ op: { state: 'unknown' }, fly: { covers: () => ({ ok: false, why: 'too few rockets' }) } }))).toMatchObject({ method: 'walk' });
  });
  it('a way asked for that cannot go says why; an area over every cap is refused', () => {
    expect(chooseMethod('tp', facts({ op: { state: 'not_op', why: 'the server gives me member rights' } }))).toEqual({ refuse: "scan: cannot teleport: a teleport needs me op'd and cheats on (the server gives me member rights)" });
    expect(chooseMethod('fly', facts({ fly: { refuse: 'no elytra (I need one in the inventory or on my back)', covers: () => ({ ok: true }) } }))).toEqual({ refuse: 'scan: cannot fly: no elytra (I need one in the inventory or on my back)' });
    expect(chooseMethod('fly', facts({ fly: { covers: () => ({ ok: false, why: 'the 9 flights need about 20 rockets and I have 4' }) } }))).toEqual({ refuse: 'scan: cannot fly: the 9 flights need about 20 rockets and I have 4' });
    expect(chooseMethod('walk', facts({ unseen: MAX_CHUNKS.walk + 1 }))).toEqual({ refuse: `scan: cannot walk: ${MAX_CHUNKS.walk + 1} chunks to see, more than a walk scan takes (4096)` });
    const r = chooseMethod(undefined, facts({ unseen: MAX_CHUNKS.tp + 1 }));
    expect('refuse' in r && r.refuse).toMatch(/^scan: no way to scan it \(teleport: 65537 chunks to see, more than a teleport scan takes \(65536\); fly: .*; walk: .*\): scan a smaller area$/);
    // not op'd and over the walk's cap: a flight
    expect(chooseMethod(undefined, facts({ op: { state: 'not_op' }, unseen: 5000 }))).toMatchObject({ method: 'fly' });
  });
  it('the kit: an elytra, its uses and the rockets for every leg', () => {
    const kit = (o: Record<string, unknown>) => ({ elytraWorn: true, elytraSlot: -1, elytraLeft: 400, elytraMending: false, rockets: 64, rocketsHotbar: 64, boxRockets: 0, boxSlot: -1, ...o }) as unknown as Parameters<typeof flyFacts>[0];
    expect(flyFacts(kit({ elytraWorn: false }), 30, 0).refuse).toMatch(/^no elytra/);
    expect(flyFacts(kit({ rockets: 0, rocketsHotbar: 0 }), 30, 0).refuse).toMatch(/^no firework rockets/);
    const f = flyFacts(kit({}), 30, 0);
    expect(f.refuse).toBeUndefined();
    expect(f.covers([300, 300, 300])).toEqual({ ok: true });
    expect(f.covers(Array(40).fill(300))).toMatchObject({ ok: false, why: expect.stringMatching(/^the elytra has 400 uses left \(30 kept for the landing\) and the 40 flights need about \d+$/) as unknown });
    expect(flyFacts(kit({ rockets: 4, rocketsHotbar: 4 }), 30, 0).covers([600, 600])).toEqual({ ok: false, why: 'the 2 flights need about 8 rockets and I have 4' });
  });
});

describe('Track SC1: the commands and the save', () => {
  it('only the bot itself is teleported or changed', () => {
    for (const ok of ['/tp @s 10.5 200 -3.5', '/tp @s -7 64 2', '/gamemode spectator @s', '/gamemode survival @s', '/gamemode creative @s', '/effect @s slow_falling 0', '/effect @s slow_falling 60 0 true']) expect(scanSendable(ok)).toBe(true);
    for (const no of ['/tp Steve 0 64 0', '/tp @a 0 64 0', '/tp @p 0 64 0', '/gamemode spectator Steve', '/gamemode survival @a', '/gamemode spectator @s extra', '/clear @s', '/kill @s', '/op @s', '/deop Steve', '/tp @s 0 64 0\n/clear', '/effect @a slow_falling 0']) expect(scanSendable(no)).toBe(false);
    expect(restoreCommands({ start: { x: 10.5, y: 64, z: -3.25 }, mode: 'survival' })).toEqual(['/tp @s 10.5 64 -3.25', '/gamemode survival @s']);
  });
  it('the game mode words', () => {
    expect(isSpectator('spectator')).toBe(true);
    expect(isSpectator('6')).toBe(true);
    expect(isSpectator('creative_spectator')).toBe(true);
    expect(isSpectator('survival')).toBe(false);
    expect(modeWord('creative')).toBe('creative');
    expect(modeWord('1')).toBe('creative');
    expect(modeWord('2')).toBe('adventure');
    expect(modeWord('spectator')).toBe('survival');
    expect(modeWord('unknown')).toBe('survival');
  });
  it('the save is kept on disk across a restart and read back strictly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-scan-'));
    try {
      const file = join(dir, 'scan', 'srv.json');
      const a = new ScanStore(file);
      expect(a.read()).toBeUndefined();
      const s: ScanSave = { v: 1, start: { x: 1.5, y: 64, z: -2.5 }, mode: 'survival', at: 5, what: 'scan r=64' };
      a.write(s);
      expect(new ScanStore(file).read()).toEqual(s);
      a.clear();
      expect(new ScanStore(file).read()).toBeUndefined();
      expect(parseScanSave({ v: 1, start: { x: 1, y: 2 }, mode: 'survival' })).toBeUndefined();
      expect(parseScanSave({ v: 1, start: { x: 1, y: 2, z: 3 }, mode: 'spectator' })).toBeUndefined();
      expect(parseScanSave({ v: 2, start: { x: 1, y: 2, z: 3 }, mode: 'survival' })).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * A fake server: the bot's position and game mode, a cache that learns the chunks within `view` of where the bot is
 * after a teleport or a walk, a command log, and switches for the connection and a death.
 */
class FakeServer {
  pos: Vec3 = { x: 8.5, y: 64, z: 8.5 };
  mode = 'survival';
  readonly known = new Set<number>();
  readonly sent: string[] = [];
  readonly store = new ScanStore(undefined);
  online = true;
  alive = true;
  clock = 0;
  /** Commands refused (by their start). */
  refuse: string[] = [];
  /** Called after each command (a test stops or pauses the scan there). */
  after: ((cmd: string) => void) | undefined;
  /** Called at every wait of the scan (a test brings the bot back after so many). */
  onSleep: (() => void) | undefined;
  /** Walk goals refused (by their chunk). */
  unreachable = new Set<number>();
  readonly view: number;
  /** The chunks loaded round the bot now, and who hears of a chunk loaded. */
  loadedNow = new Set<number>();
  readonly loadFns = new Set<(cx: number, cz: number) => void>();
  /** Seconds each stop's chunks take to come (the clock moves on by it at a teleport). */
  stopMs = 0;

  constructor(view = 9) {
    this.view = view;
    this.see();
  }

  see(): void {
    const c = { cx: Math.floor(this.pos.x) >> 4, cz: Math.floor(this.pos.z) >> 4 };
    const now = new Set<number>();
    for (let dx = -this.view; dx <= this.view; dx++) for (let dz = -this.view; dz <= this.view; dz++) if (dx * dx + dz * dz <= this.view * this.view) now.add(chunkKey(c.cx + dx, c.cz + dz));
    const before = this.loadedNow;
    this.loadedNow = now;
    for (const k of now) {
      this.known.add(k);
      if (!before.has(k)) {
        const ch = keyChunk(k);
        for (const fn of this.loadFns) fn(ch.cx, ch.cz);
      }
    }
  }

  deps(): ScanDeps {
    return {
      known: (cx, cz) => this.known.has(chunkKey(cx, cz)),
      loaded: (cx, cz) => this.loadedNow.has(chunkKey(cx, cz)),
      onLoaded: (fn) => {
        this.loadFns.add(fn);
        return () => this.loadFns.delete(fn);
      },
      position: () => (this.online ? this.pos : undefined),
      ready: () => this.online && this.alive,
      gameMode: () => this.mode,
      send: async (cmd) => {
        await Promise.resolve();
        this.sent.push(cmd);
        if (!this.online) return { ok: false, error: 'timeout' };
        if (this.refuse.some((r) => cmd.startsWith(r))) return { ok: false, messageId: 'commands.generic.unknown' };
        const tp = /^\/tp @s (\S+) (\S+) (\S+)$/.exec(cmd);
        if (tp) {
          this.pos = { x: Number(tp[1]), y: Number(tp[2]), z: Number(tp[3]) };
          this.clock += this.stopMs;
          this.see();
        }
        const gm = /^\/gamemode (\S+) @s$/.exec(cmd);
        if (gm) this.mode = gm[1]!;
        this.after?.(cmd);
        return { ok: true, messageId: 'ok' };
      },
      goto: async (g) => {
        await Promise.resolve();
        const to = g.type === 'xz' ? { x: g.x, z: g.z } : g.type === 'near' ? g.p : { x: 0, z: 0 };
        const c = chunkKey(Math.floor(to.x) >> 4, Math.floor(to.z) >> 4);
        if (this.unreachable.has(c)) return { ok: false, reason: 'unreachable' };
        this.pos = { x: to.x, y: 64, z: to.z };
        this.see();
        return { ok: true };
      },
      cancel: () => undefined,
      fly: async (to) => {
        await Promise.resolve();
        this.pos = { x: to.x + 0.5, y: to.y, z: to.z + 0.5 };
        this.see();
        return { ok: true };
      },
      ground: () => undefined,
      store: this.store,
      sleep: async (ms) => {
        this.clock += ms;
        this.onSleep?.();
        await Promise.resolve();
      },
      waitTicks: async (n) => {
        this.clock += n * 50;
        await Promise.resolve();
      },
      now: () => this.clock,
    };
  }
}

const job = (area: ScanArea, method: ScanMethod, start: Vec3) => ({ area, method, cover: 8, start: { ...start } });

describe('Track SC1: a teleport scan on a fake server', () => {
  it('sees every chunk, then is back where it started, in its game mode, with the save gone', async () => {
    const f = new FakeServer();
    const start = { ...f.pos };
    const s = new Scanner(f.deps(), job(disc(512, 2000, 0), 'tp', start));
    const end = await s.start();
    expect(end.state).toBe('done');
    expect(end.gaps).toBe(0);
    expect(end.seen).toBe(end.chunks);
    expect(end.line).toMatch(/^scan: done: \d+ of \d+ chunks seen \(\d+ new\), no gaps; teleport, \d+ stops, /);
    expect(f.sent[0]).toBe('/gamemode spectator @s');
    expect(f.sent.slice(-2)).toEqual(['/tp @s 8.5 64 8.5', '/gamemode survival @s']);
    expect(f.sent.filter((c) => c.startsWith('/tp @s') && c.includes(' 200 ')).length).toBe(s.stats.visited);
    expect(f.pos).toEqual(start);
    expect(f.mode).toBe('survival');
    expect(f.store.read()).toBeUndefined();
  });

  it('a creative bot goes back to creative', async () => {
    const f = new FakeServer();
    f.mode = 'creative';
    const end = await new Scanner(f.deps(), job(disc(200, 1000, 0), 'tp', f.pos)).start();
    expect(end.state).toBe('done');
    expect(f.mode).toBe('creative');
    expect(f.sent.at(-1)).toBe('/gamemode creative @s');
  });

  it('a stop in the middle: back to the start and survival, the gaps said', async () => {
    const f = new FakeServer();
    const start = { ...f.pos };
    const s = new Scanner(f.deps(), job(disc(512, 2000, 0), 'tp', start));
    let n = 0;
    f.after = (cmd) => {
      if (cmd.includes(' 200 ') && ++n === 2) s.stop();
    };
    const end = await s.start();
    expect(end.state).toBe('stopped');
    expect(end.gaps).toBeGreaterThan(0);
    expect(end.line).toMatch(/^scan stopped: .* gaps left \(\d+ not reached before the stop\)/);
    // Track RF25: the stop under way counts (RC26: `3 stops` after 4 teleports)
    expect(end.line).toMatch(/; teleport, 2 stops, /);
    expect(end.stops).toBe(2);
    expect(f.pos).toEqual(start);
    expect(f.mode).toBe('survival');
    expect(f.store.read()).toBeUndefined();
  });

  it('a pause goes back at once; the resume goes spectator again and finishes', async () => {
    const f = new FakeServer();
    const start = { ...f.pos };
    const s = new Scanner(f.deps(), job(disc(400, 2000, 0), 'tp', start));
    let n = 0;
    let modeWhilePaused: string | undefined;
    let posWhilePaused: Vec3 | undefined;
    f.after = (cmd) => {
      if (cmd.includes(' 200 ') && ++n === 2) {
        s.pause();
        // the way back runs; the resume comes later
        void s.keeper.idle().then(() => {
          modeWhilePaused = f.mode;
          posWhilePaused = { ...f.pos };
          s.resume();
        });
      }
    };
    const end = await s.start();
    expect(modeWhilePaused).toBe('survival');
    expect(posWhilePaused).toEqual(start);
    expect(end.state).toBe('done');
    expect(f.sent.filter((c) => c === '/gamemode spectator @s')).toHaveLength(2);
    expect(f.mode).toBe('survival');
    expect(f.pos).toEqual(start);
  });

  it('a death in the middle (the process stopped by the manager): back after the respawn, survival', async () => {
    const f = new FakeServer();
    const start = { ...f.pos };
    const m = new ProcessManager();
    const s = new Scanner(f.deps(), job(disc(512, 2000, 0), 'tp', start));
    const p = m.add(new ScanProcess(s));
    m.tick();
    let n = 0;
    f.after = (cmd) => {
      if (cmd.includes(' 200 ') && ++n === 2) {
        f.alive = false;
        m.onDeath();
        // the respawn 3 s later
        let waits = 0;
        f.onSleep = () => {
          if (++waits === 30) {
            f.alive = true;
            f.pos = { x: 0.5, y: 70, z: 0.5 };
          }
        };
      }
    };
    const r = await p.result;
    expect(f.mode).toBe('survival');
    expect(f.pos).toEqual(start);
    expect(f.store.read()).toBeUndefined();
    expect(r.state).toBe('cancelled');
    expect(p.end?.line).toMatch(/^scan stopped/);
  });

  it('a lost connection, then a restart: the save on disk puts the bot back at the next join', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bb-scan-'));
    try {
      const file = join(dir, 'srv.json');
      const f = new FakeServer();
      const start = { ...f.pos };
      const d = { ...f.deps(), store: new ScanStore(file) };
      const s = new Scanner(d, job(disc(512, 2000, 0), 'tp', start));
      let n = 0;
      f.after = (cmd) => {
        if (cmd.includes(' 200 ') && ++n === 2) {
          f.online = false; // the bot's process ends here (a crash): nothing more of this scanner runs
          s.stop();
        }
      };
      await s.start().catch(() => undefined);
      // the server kept it a spectator at the stop; the save is on disk
      expect(f.mode).toBe('spectator');
      expect(new ScanStore(file).read()).toMatchObject({ v: 1, start, mode: 'survival' });
      // a new bot process: a keeper on the same file, at the join
      f.online = true;
      f.sent.length = 0;
      f.after = undefined;
      const k = new ModeKeeper({ ...f.deps(), store: new ScanStore(file) });
      expect(k.active()).toBe(true);
      expect(await k.restore('a scan was cut short')).toBe(true);
      expect(f.sent).toEqual(['/tp @s 8.5 64 8.5', '/gamemode survival @s']);
      expect(f.mode).toBe('survival');
      expect(f.pos).toEqual(start);
      expect(new ScanStore(file).read()).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the way back waits for the bot to be in the game, and a refused game mode keeps the save and says it', async () => {
    const f = new FakeServer();
    const alerts: string[] = [];
    f.store.write({ v: 1, start: { x: 8.5, y: 64, z: 8.5 }, mode: 'survival', at: 0, what: 'scan' });
    f.mode = 'spectator';
    f.online = false;
    const k = new ModeKeeper({ ...f.deps(), alert: (m) => alerts.push(m) });
    let waits = 0;
    f.onSleep = () => {
      if (++waits === 50) f.online = true;
    };
    const sent0 = f.sent.length;
    expect(await k.restore('reconnect')).toBe(true);
    // nothing was sent before the bot was back in the game
    expect(waits).toBeGreaterThanOrEqual(50);
    expect(f.sent.slice(sent0)).toEqual(['/tp @s 8.5 64 8.5', '/gamemode survival @s']);
    f.onSleep = undefined;
    expect(f.mode).toBe('survival');
    // refused: the save stays for the next join
    f.store.write({ v: 1, start: { x: 8.5, y: 64, z: 8.5 }, mode: 'survival', at: 0, what: 'scan' });
    f.mode = 'spectator';
    f.refuse = ['/gamemode'];
    expect(await k.restore('the end')).toBe(false);
    expect(f.store.read()).toBeDefined();
    expect(alerts[0]).toMatch(/^scan: I could not leave spectator mode \(commands\.generic\.unknown\): op me again/);
  });

  it('a refused spectator ends the scan at once with nothing left on disk', async () => {
    const f = new FakeServer();
    f.refuse = ['/gamemode spectator'];
    const end = await new Scanner(f.deps(), job(disc(300, 2000, 0), 'tp', f.pos)).start();
    expect(end.state).toBe('failed');
    expect(end.line).toMatch(/^scan failed \(the server refused spectator mode \(commands\.generic\.unknown\)\)/);
    expect(f.store.read()).toBeUndefined();
    expect(f.sent.filter((c) => c.startsWith('/tp'))).toHaveLength(0);
  });
});

describe('Track SC1: a walk scan on a fake server', () => {
  it('walks the stops, the way showing what it passes; an unreachable stop is a gap with its reason', async () => {
    const f = new FakeServer(6);
    const area: ScanArea = { kind: 'box', x1: 200, z1: -100, x2: 700, z2: 100 };
    // the far end's stops cannot be walked to
    for (let cx = 36; cx <= 44; cx++) for (let cz = -7; cz <= 7; cz++) f.unreachable.add(chunkKey(cx, cz));
    const s = new Scanner(f.deps(), { ...job(area, 'walk', f.pos), cover: 5 });
    const end = await s.start();
    expect(end.state).toBe('partial');
    expect(end.seen).toBeGreaterThan(0);
    expect(end.line).toMatch(/^scan: partly done: \d+ of \d+ chunks seen \(\d+ new\), \d+ gaps? left \(\d+ unreachable on foot\); walk, /);
    expect(f.sent).toEqual([]);
  });
});

describe('Track RF25: a fresh scan, the stop count, the pace and the idle line', () => {
  it('reads `fresh` after the area, before or after the way word', () => {
    const here = { x: 10.5, z: -3.5 };
    expect(parseScanArgs(['1024', 'home', 'fresh'], here, { x: 5.5, z: 5.5 })).toEqual({ op: 'scan', area: { kind: 'disc', x: 5.5, z: 5.5, r: 1024 }, method: undefined, fresh: true });
    expect(parseScanArgs(['256', 'tp', 'fresh'], here, undefined)).toEqual({ op: 'scan', area: { kind: 'disc', x: 10.5, z: -3.5, r: 256 }, method: 'tp', fresh: true });
    expect(parseScanArgs(['0', '0', '99', '99', 'fresh', 'walk'], here, undefined)).toEqual({ op: 'scan', area: { kind: 'box', x1: 0, z1: 0, x2: 99, z2: 99 }, method: 'walk', fresh: true });
    expect(parseScanArgs(['256', 'fresh', 'fresh'], here, undefined)).toEqual({ error: expect.stringMatching(/^usage: !scan .*\[fresh\]/) as unknown });
  });

  it('a fresh scan visits an area the cache holds whole, counts what it refreshed, and is back where it started', async () => {
    const f = new FakeServer();
    const start = { ...f.pos };
    const area = disc(512, 2000, 0);
    // the whole area seen long ago: a plain scan has nothing to do
    for (const c of areaChunks(area)) f.known.add(chunkKey(c.cx, c.cz));
    const plain = await new Scanner(f.deps(), job(area, 'tp', start)).start();
    expect(plain.line).toMatch(/^scan: done: (\d+) of \1 chunks seen \(0 new\), no gaps; teleport, 0 stops, /);
    expect(f.sent).toEqual([]);
    // fresh: every chunk again, with the same cover as an area never seen
    const s = new Scanner(f.deps(), { ...job(area, 'tp', start), fresh: true });
    const end = await s.start();
    const full = planStops(areaChunks(area), 8, 'tp', start);
    expect(end.state).toBe('done');
    expect(end.fresh).toBe(true);
    expect(end.seen).toBe(end.chunks);
    expect(end.line).toMatch(/^scan: done: (\d+) of \1 chunks refreshed \(0 new\), no gaps; teleport, \d+ stops, /);
    expect(s.stats.visited).toBeGreaterThanOrEqual(full.stops.length - 2);
    expect(f.sent.filter((c) => c.includes(' 200 ')).length).toBe(s.stats.visited);
    expect(f.pos).toEqual(start);
    expect(f.mode).toBe('survival');
    expect(f.loadFns.size).toBe(0); // it stopped listening
  });

  it('a fresh scan counts the chunks loaded at its start and the new ones', async () => {
    const f = new FakeServer();
    const area = disc(300, 600, 0);
    const half = areaChunks(area).filter((c) => c.cx < 37);
    for (const c of half) f.known.add(chunkKey(c.cx, c.cz));
    const end = await new Scanner(f.deps(), { ...job(area, 'tp', f.pos), fresh: true }).start();
    expect(end.seenBefore).toBe(half.length);
    expect(end.line).toContain(`(${end.chunks - half.length} new)`);
  });

  it('`!scan status` says the time left at the pace measured; the end gives the pace', async () => {
    const f = new FakeServer();
    f.stopMs = 3000; // each teleport's chunks take 3 s
    const s = new Scanner(f.deps(), { ...job(disc(512, 2000, 0), 'tp', f.pos), stopS: 2.5 });
    const lines: string[] = [];
    f.after = (cmd) => {
      if (cmd.includes(' 200 ')) lines.push(s.progress());
    };
    const end = await s.start();
    // before a stop was timed: the start estimate's pace; then the measured one (3 s a stop and a little)
    const n = s.stats.planned;
    expect(lines[0]).toMatch(new RegExp(`^\\d+ of ${s.chunkCount} chunks seen, stop 1 of ${n}, about ${timeWordsOf(n * 2.5 + 2)} left$`));
    expect(lines[2]).toMatch(new RegExp(`^\\d+ of ${s.chunkCount} chunks seen, stop 3 of ${n}, about ${timeWordsOf((n - 2) * 3 + 2)} left$`));
    expect(end.stopS).toBe(3);
  });

  it('the start estimate takes a measured pace; the default fits the Realm', () => {
    const plan = planStops(areaChunks(disc(1024)), 9, 'tp', { x: 0, z: 0 });
    const f: ChoiceFacts = { op: { state: 'op' }, fly: { covers: () => ({ ok: true }) }, unseen: 4085, plan: () => plan, from: { x: 0, z: 0 } };
    const c0 = chooseMethod('tp', f);
    expect('seconds' in c0 && c0.seconds).toBe(plan.stops.length * TP_STOP_S + 4);
    const c1 = chooseMethod('tp', { ...f, tpStopS: 2.7 });
    expect('seconds' in c1 && c1.seconds).toBeCloseTo(plan.stops.length * 2.7 + 4, 6);
    // RC26: the Realm's 1024 disc, 44 stops planned, 1 min 58 s; the old figure said 1 min 32 s
    expect(44 * TP_STOP_S + 4).toBeGreaterThanOrEqual(118 * 0.9);
    expect(44 * 2 + 4).toBeLessThan(118 * 0.8);
  });

  it('the idle line names the last end once', () => {
    expect(idleLine(undefined)).toBe('scan: idle');
    const end = { state: 'done' as const, line: 'scan: done: 12864 of 12864 chunks seen (4085 new), no gaps; teleport, 42 stops, 1 min 58 s', seen: 1, seenBefore: 0, chunks: 1, gaps: 0, stops: 42, stopS: 2.7 };
    expect(idleLine(end)).toBe('scan: idle; last: done: 12864 of 12864 chunks seen (4085 new), no gaps; teleport, 42 stops, 1 min 58 s');
    expect(idleLine({ ...end, state: 'stopped', line: 'scan stopped: 7503 of 9948 chunks seen' })).toBe('scan: idle; last: stopped: 7503 of 9948 chunks seen');
  });
});
