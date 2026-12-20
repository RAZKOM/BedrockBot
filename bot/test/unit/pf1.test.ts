// Track PF1: where the bot's time went on the Realm in a week of logs, and the three contained fixes of its top sinks:
//   - F1: the Nether quartz trip went back to a portal whose quartz a trip had mined out every 30 minutes and after
//     every restart (2026-12-18: 7 trips of about 112 s in 4 hours, each `+0 uses ... no more quartz within 24 blocks of
//     the portal`). The trips' memory is kept across a restart, and each mined-out end that mined nothing doubles the
//     wait (30 minutes, 1 hour, 2 hours ... a day).
//   - F2: the home chore's first scan after a spawn read every container in reach not read in the last 10 minutes: every
//     deploy and every reconnect (58 spawns in the week) read the 89 containers in reach again, 48 times, about 70 s each.
//     A restart is no absence: the session's scan now counts what was read in the last hour as fresh (no scan reads a
//     container again within a session); `!chests scan` still reads them all.
//   - F3: `!farm` with no chest named stores the harvest in the nearest chest; when that one has no way to it (or does not
//     open, or takes nothing) the next deposit goes to the nearest other one. On the Realm (2026-12-12) the nearest chest
//     to the owner's field was in a house with no way to it within the walk's bound: the job tried it three times and
//     stopped `farm: failed ... deposit failed 3 times in a row` after 909 carrots (1 of the owner's 3 farm runs that
//     week).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cropForSeed } from '../../src/skills/farm/crops.ts';
import { FarmTask, type FarmDeps, type FarmPlan, type FarmPlanOptions } from '../../src/skills/farm/farmer.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import { findPath, locateNode, NavGrid, TICKS } from '../../src/skills/nav/index.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { READ_FRESH_MS, SESSION_FRESH_MS } from '../../src/skills/home/logistics.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { HomeChore, type HomeRunner } from '../../src/tasks/process/unload.ts';
import { fakeHome } from './skills/home-fakes.ts';
import { NETHER_AGAIN_MS, NETHER_MINED_OUT_MAX_MS, NETHER_MINED_OUT_MS, netherMinedOutWait, PortalMemory, sourceRefusal, sourceRefusalShort, type TripEnd } from '../../src/tasks/nether-trip.ts';
import { loadTripsFile, saveTripsFile, tripsFileOf } from '../../src/tasks/process/nether-owed.ts';

const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const MIN = 60_000;

// ---- F1 -------------------------------------------------------------------------------------------------------------

describe('F1: a portal mined out is left longer each time a trip finds it so, and the memory outlives a restart', () => {
  const ok = { gold: true, pickaxe: true, health: 20, food: 20 };
  const PORTAL = { x: 329, y: 63, z: 63 };
  const mined = (quartz: number, o: Partial<TripEnd> = {}): TripEnd => ({ why: 'no more quartz within 24 blocks of the portal', quartz, minedOut: true, stayMs: quartz > 0 ? 110_000 : 10_000, picked: quartz * 2, piece: quartz, ...o });
  const refusal = (mem: PortalMemory, now: number) => sourceRefusal({ ...ok, last: mem.last({ ...PORTAL, z: 64 }, now) });

  it('the waits: 30 minutes after the trip that mined the last ores, then doubled for each empty one, at most a day', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((r) => netherMinedOutWait(r) / MIN)).toEqual([30, 60, 120, 240, 480, 960, 1440, 1440]);
    expect(netherMinedOutWait(0)).toBe(NETHER_MINED_OUT_MS);
    expect(NETHER_MINED_OUT_MAX_MS).toBe(24 * 60 * MIN);
  });

  it('Realm 2026-12-18: 16 quartz then mined out, then empty trips: each one waits twice as long (before: 30 minutes every time)', () => {
    const mem = new PortalMemory();
    mem.end(PORTAL, 0, mined(16));
    expect(refusal(mem, 29 * MIN)).toBe('the last trip, 29 minutes ago, found no more quartz near the portal (it mined 16 quartz); offered again in 1 minute');
    expect(refusal(mem, 30 * MIN)).toBeUndefined();
    // the next trip finds the portal mined out again and mines nothing
    mem.end(PORTAL, 32 * MIN, mined(0));
    expect(refusal(mem, 33 * MIN)).toBe('the last trip, 1 minute ago, found no more quartz near the portal (it mined 0 quartz); offered again in 59 minutes');
    expect(refusal(mem, 92 * MIN - 1)).toMatch(/offered again in 1 minute$/);
    expect(refusal(mem, 92 * MIN)).toBeUndefined();
    mem.end(PORTAL, 100 * MIN, mined(0));
    expect(refusal(mem, 101 * MIN)).toMatch(/offered again in 119 minutes$/);
    mem.end(PORTAL, 400 * MIN, mined(0));
    expect(refusal(mem, 401 * MIN)).toMatch(/offered again in 4 hours$/);
    expect(sourceRefusalShort({ ...ok, last: mem.last(PORTAL, 401 * MIN) })).toBe('mined out, offered again in 4 h');
    expect(sourceRefusal({ ...ok, last: mem.last(PORTAL, 640 * MIN) })).toBeUndefined();
  });

  it('a trip that mines quartz starts the count again; one that ends with ores out of reach waits as before', () => {
    const mem = new PortalMemory();
    mem.end(PORTAL, 0, mined(16));
    mem.end(PORTAL, 40 * MIN, mined(0));
    mem.end(PORTAL, 110 * MIN, mined(0)); // the third in a row: 2 hours
    expect(mem.last(PORTAL, 110 * MIN)?.waitMs).toBe(120 * MIN);
    // the owner dug a new tunnel: a trip finds quartz again and mines it out
    mem.end(PORTAL, 300 * MIN, mined(9));
    expect(mem.last(PORTAL, 300 * MIN)).toEqual({ agoMs: 0, mended: false, quartz: 9, minedOut: true });
    expect(refusal(mem, 331 * MIN)).toBeUndefined();
    // RF22's end with ores left from where the body stood is no mined-out end: NETHER_AGAIN_MS
    mem.end(PORTAL, 400 * MIN, mined(3, { minedOut: false, unreached: true, why: 'no more quartz I could reach from where I stood' }));
    expect(refusal(mem, 401 * MIN)).toMatch(/reached no more quartz from where it stood .* offered again in 9 minutes$/);
    expect(refusal(mem, 400 * MIN + NETHER_AGAIN_MS)).toBeUndefined();
  });

  it('a trip stopped on its way (it never reached the Nether, mined nothing) leaves the mined-out wait as it was (before: 10 minutes)', () => {
    const mem = new PortalMemory();
    mem.end(PORTAL, 0, mined(16));
    mem.end(PORTAL, 5 * MIN, { why: 'stopped', quartz: 0, minedOut: false, stayMs: 0, picked: 0, piece: 0 });
    expect(refusal(mem, 20 * MIN)).toMatch(/^the last trip, 20 minutes ago, found no more quartz near the portal .* offered again in 10 minutes$/);
    // after the wait it counts as any end did
    mem.end(PORTAL, 40 * MIN, { why: 'stopped', quartz: 0, minedOut: false, stayMs: 0, picked: 0, piece: 0 });
    expect(refusal(mem, 41 * MIN)).toBe('the last trip ended 1 minute ago');
  });

  it('the memory is kept in `<server>.trips.json` beside the queue file and read again after a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pf1-'));
    try {
      const file = tripsFileOf(join(dir, 'realm.json'))!;
      expect(file).toBe(join(dir, 'realm.trips.json'));
      const a = new PortalMemory({ save: (d) => saveTripsFile(file, d) });
      a.end(PORTAL, 1_000, mined(16));
      a.end(PORTAL, 1_000 + 40 * MIN, mined(0));
      // a restart: a new memory from the file
      const b = new PortalMemory({ data: loadTripsFile(file) });
      expect(b.last(PORTAL, 1_000 + 41 * MIN)).toEqual({ agoMs: MIN, mended: false, quartz: 0, minedOut: true, waitMs: 60 * MIN });
      expect(b.history(PORTAL)).toEqual({ trips: 2, stayMs: 120_000, picked: 32, piece: 16 });
      // its next empty trip goes on counting from the file
      b.end(PORTAL, 1_000 + 120 * MIN, mined(0));
      expect(b.last(PORTAL, 1_000 + 120 * MIN)?.waitMs).toBe(120 * MIN);
      // a file that is no trips file, or broken: no past trips, said
      const warns: string[] = [];
      writeFileSync(file, '{"v":2}');
      expect(loadTripsFile(file, (m) => warns.push(m))).toBeUndefined();
      writeFileSync(file, '{');
      expect(loadTripsFile(file, (m) => warns.push(m))).toBeUndefined();
      expect(warns).toHaveLength(2);
      expect(loadTripsFile(join(dir, 'none.trips.json'))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the wiring keeps the memory in its file on the wall clock', () => {
    const w = src('chat/commands-nether-trip.ts');
    expect(w).toMatch(/new PortalMemory\(\{\s*data: loadTripsFile\(tripsFile/);
    expect(w).toMatch(/saveTripsFile\(tripsFile, data\)/);
    expect(src('chat/commands-mend.ts')).toMatch(/tripsFile: extra\.tripsFile \?\? \(extra\.owedFile \? undefined : tripsFileOf\(queueFileOf\(extra\.values\)\)\)/);
  });

  /**
   * The Realm's afternoon of 2026-12-18 replayed (UTC minutes after 12:00): the trip that mined the last 16 quartz ended
   * at 12:22; the bot restarted at 12:40, 13:26, 14:28, 15:09 and 16:51; the mend chore asks a minute after a spawn or a
   * trip's end and every 10 minutes while it waits (always idle at home here; on the Realm the checks held the body at
   * times); an empty trip takes 112 s (the log's 109.5 to 113.2). Before: the memory went with each restart and a
   * mined-out portal waited 30 minutes: 11 empty trips (the log: 10 started to 17:00, 7 of them run to the end, 3 cut
   * short by the checks). Now: 3.
   */
  it('replay of the Realm afternoon: 11 empty trips before, 3 now', () => {
    const restarts = [40, 86, 148, 189, 291];
    const endAt = 300;
    const trip = 112 / 60;
    const replay = (keep: boolean, escalate: boolean): number[] => {
      let mem = new PortalMemory();
      mem.end(PORTAL, 22 * MIN, mined(16));
      const trips: number[] = [];
      let ask = 23;
      let r = 0;
      while (ask < endAt) {
        if (r < restarts.length && ask >= restarts[r]!) {
          if (!keep) mem = new PortalMemory();
          ask = restarts[r]! + 1;
          r++;
          continue;
        }
        const last = mem.last(PORTAL, ask * MIN);
        // the old rule: a mined-out wait of NETHER_MINED_OUT_MS every time
        const refused = sourceRefusal({ ...ok, last: escalate || !last ? last : { ...last, waitMs: undefined } });
        if (refused) {
          ask += 10;
          continue;
        }
        trips.push(ask);
        mem.end(PORTAL, (ask + trip) * MIN, mined(0));
        ask += trip + 1;
      }
      return trips;
    };
    const before = replay(false, false);
    const now = replay(true, true);
    const at = (m: number) => `${12 + Math.floor(m / 60)}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
    console.log(`PF1 F1 replay: before ${before.length} empty trips (${before.map(at).join(', ')}), ${Math.round(before.length * 112)} s; now ${now.length} (${now.map(at).join(', ')}), ${Math.round(now.length * 112)} s`);
    expect(before).toHaveLength(11);
    expect(now).toHaveLength(3);
  });
});

// ---- F2 -------------------------------------------------------------------------------------------------------------

describe("F2: the session's scan after a restart reads only what was not read in the last hour", () => {
  const never = () => false;
  const home = (now: () => number) =>
    fakeHome({
      containers: { '3,0,0': { kind: 'chest' }, '-3,0,0': { kind: 'barrel' }, '0,0,-4': { kind: 'chest' }, '0,0,5': { kind: 'chest' } },
      inv: [],
      now,
    });

  it('a restart 25 minutes after a read: the session scan reads nothing again (before: all 4), one read 70 minutes before is read', async () => {
    expect(SESSION_FRESH_MS).toBe(60 * MIN);
    let t = 1_000_000;
    const h = home(() => t);
    const first = await h.logistics.scan(never);
    expect(first.read).toHaveLength(4);
    // the same chest memory 25 minutes later, after a restart: the chore's session scan
    t += 25 * MIN;
    const session = await h.logistics.scan(never, { session: true });
    expect(session).toMatchObject({ ok: true, found: 4, fresh: 4 });
    expect(session.read).toHaveLength(0);
    // a scan that is not the session's still reads what is older than READ_FRESH_MS (the 10 minutes)
    expect(READ_FRESH_MS).toBe(10 * MIN);
    const other = await h.logistics.scan(never, { only: [{ x: 3, y: 0, z: 0 }] });
    expect(other.read.map((r) => `${r.x},${r.y},${r.z}`)).toEqual(['3,0,0']);
    // 70 minutes after the first read: the three not read since are read again, the one read 45 minutes ago is fresh
    t += 45 * MIN;
    const later = await h.logistics.scan(never, { session: true });
    expect(later.fresh).toBe(1);
    expect(later.read.map((r) => `${r.x},${r.y},${r.z}`).sort()).toEqual(['-3,0,0', '0,0,-4', '0,0,5']);
    // `!chests scan` (force) reads them all
    const forced = await h.logistics.scan(never, { force: true });
    expect(forced.read).toHaveLength(4);
  });

  it("the chore's first scan of a session is the session's (session: true); a container that appeared is read at once", async () => {
    const asked: { session?: boolean; only?: unknown[] }[] = [];
    const rep = { ok: true, found: 1, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 1, pending: [] };
    const runner = { scan: (_c: () => boolean, o?: { session?: boolean; only?: unknown[] }) => (asked.push({ ...o }), Promise.resolve(rep)), unload: () => Promise.reject(new Error('no')), cancel: () => undefined } as unknown as HomeRunner;
    let t = 0;
    const c = new HomeChore({ runner, atHome: () => true, homeSeen: () => ({ seen: true }), idle: () => true, autoUnload: () => true, load: () => ({ stacks: 0, fullBoxes: 0 }), known: () => 2, getEnded: () => false, now: () => t });
    const pm = new ProcessManager();
    pm.add(c);
    t += 2000;
    pm.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(asked).toEqual([{ session: true }]);
    c.appeared({ x: 1, y: 2, z: 3 });
    t += 2000;
    pm.tick();
    await new Promise((r) => setTimeout(r, 0));
    expect(asked[1]).toEqual({ force: true, only: [{ x: 1, y: 2, z: 3 }] });
  });
});

// ---- F3 -------------------------------------------------------------------------------------------------------------

/** A field of ripe carrots x 0..15, z 0..7 (farmland -61); chest A in a walled room north (no way in), chest B south. */
const A = { x: 8, y: -60, z: -9 };
const B = { x: 8, y: -60, z: 22 };
function field(): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: -61, z: 0 }, { x: 15, y: -61, z: 7 }, 'farmland', { moisturized_amount: 7 });
  w.fill({ x: 0, y: -60, z: 0 }, { x: 15, y: -60, z: 7 }, 'carrots', { growth: 7 });
  // the room round A: walls 5 high, 11 x 11, no door (as the house on the Realm, whose door the bound did not reach)
  w.fill({ x: A.x - 5, y: -60, z: A.z - 5 }, { x: A.x + 5, y: -56, z: A.z + 5 }, 'stone');
  w.fill({ x: A.x - 4, y: -60, z: A.z - 4 }, { x: A.x + 4, y: -56, z: A.z + 4 }, 'air');
  w.put(A.x, A.y, A.z, 'chest');
  w.put(B.x, B.y, B.z, 'chest');
  return w;
}

interface FarmSim {
  inv: (ItemStack | null)[];
  stored: Map<string, Map<string, number>>;
  log: string[];
  deps: FarmDeps;
}

/** The real FarmTask on a GenWorld with the real planner (as Track FM1's case): the walks move the body along the plan. */
function farmSim(w: GenWorld, start: Vec3): FarmSim {
  const inv: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
  const add = (name: string, n: number): void => {
    for (let left = n; left > 0; ) {
      let i = inv.findIndex((x) => x?.name === name && x.count < 64);
      if (i < 0) i = inv.findIndex((x) => !x);
      if (i < 0) return;
      const have = inv[i]?.count ?? 0;
      const put = Math.min(64 - have, left);
      inv[i] = { name, networkId: 1, count: have + put, metadata: 0 };
      left -= put;
    }
  };
  for (let i = 0; i < 35; i++) add('carrot', 64); // full but one slot: the first step is a deposit
  const s: FarmSim = { inv, stored: new Map(), log: [], deps: undefined as never };
  let pos = { ...start };
  let opened: string | undefined;
  const at = (p: Vec3) => w.blockAt(p.x, p.y, p.z);
  const plan = (goal: NavGoal, o: FarmPlanOptions & { from?: Vec3 | undefined }): FarmPlan | undefined => {
    const node = locateNode(new NavGrid(w), o.from ?? pos);
    if (!node) return undefined;
    const r = findPath(new NavGrid(w), node, goal, { costs: { walk: TICKS.sprint }, ...(o.drops ? {} : { farmlandNoDrops: true }), ...(o.maxWay !== undefined ? { maxCost: o.maxWay * TICKS.sprint } : {}), ...(node.perch ? { startFeet: node.feet } : {}) });
    return { status: r.status, path: r.path, blocks: r.cost / TICKS.sprint };
  };
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  s.deps = {
    skills: {
      goto: (goal, o) => {
        const r = plan(goal, { maxWay: o?.maxWay, drops: o?.avoidFarmlandDrops === false });
        if (r?.status !== 'found') return Promise.resolve({ ok: false, reason: 'unreachable' });
        const end = r.path[r.path.length - 1];
        if (end) pos = { x: end.x + 0.5, y: end.feet, z: end.z + 0.5 };
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        const b = at(p);
        w.set(p.x, p.y, p.z, 'air');
        if (b?.name === 'carrots' && Number(b.states.growth) >= 7) add('carrot', 3);
        return Promise.resolve({ ok: true, block: b?.name, ticks: 1 });
      },
      place: (p, o) => {
        const item = String(o?.item);
        if (at({ ...p, y: p.y - 1 })?.name !== 'farmland' || at(p)?.name !== 'air') return Promise.resolve({ ok: false, reason: 'rejected' });
        const i = inv.findIndex((x) => x?.name === item);
        if (i < 0) return Promise.resolve({ ok: false, reason: 'no_item' });
        inv[i] = inv[i]!.count > 1 ? { ...inv[i]!, count: inv[i]!.count - 1 } : null;
        w.set(p.x, p.y, p.z, cropForSeed(item)!.block, { growth: 0 });
        return Promise.resolve({ ok: true, ticks: 3 });
      },
      collect: () => Promise.resolve({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 0, corrections: 0 }),
      open: (p) => {
        opened = key(p);
        return Promise.resolve({ ok: true, view: { id: 2, slots: [] }, open: { id: 2, type: 'container', pos: p } as never });
      },
      deposit: (_v, filter) => {
        const moved: Record<string, number> = {};
        let total = 0;
        const into = s.stored.get(opened!) ?? new Map<string, number>();
        s.stored.set(opened!, into);
        inv.forEach((i, j) => {
          if (!i || !filter(i)) return;
          moved[i.name] = (moved[i.name] ?? 0) + i.count;
          into.set(i.name, (into.get(i.name) ?? 0) + i.count);
          total += i.count;
          inv[j] = null;
        });
        return Promise.resolve({ ok: true, moved, total, requests: 1, errors: 0 });
      },
      closeContainer: () => Promise.resolve(true),
      cancel: () => undefined,
    },
    plan: (goal, o?: FarmPlanOptions) => plan(goal, o ?? {}),
    stand: (x, y, z) => new NavGrid(w).stand(x, y, z),
    world: {
      blockAt: at,
      find: (pred, o) => {
        const out: { p: Vec3; d: number }[] = [];
        const r = Math.ceil(o.radius);
        const [cx, cy, cz] = [Math.floor(o.origin.x), Math.floor(o.origin.y), Math.floor(o.origin.z)];
        for (let y = Math.max(cy - r, w.minY); y <= Math.min(cy + r, w.maxY); y++)
          for (let z = cz - r; z <= cz + r; z++)
            for (let x = cx - r; x <= cx + r; x++) {
              const d = Math.hypot(x + 0.5 - o.origin.x, y + 0.5 - o.origin.y, z + 0.5 - o.origin.z);
              const b = d <= o.radius ? w.blockAt(x, y, z) : undefined;
              if (b && b.name !== 'air' && pred(b, { x, y, z })) out.push({ p: { x, y, z }, d });
            }
        return out.sort((a, b) => a.d - b.d).slice(0, o.max).map((e) => e.p);
      },
      inventory: { slots: inv, freeSlots: () => inv.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0), count: (n: string) => inv.reduce((a, x) => a + (x?.name === n ? x.count : 0), 0) },
    },
    click: () => Promise.resolve({ ok: false, reason: 'no_effect' }),
    position: () => pos,
    ready: () => true,
    waitTicks: () => new Promise((r) => setTimeout(r, 0)),
    useBoneMeal: () => false,
    log: { debug: () => undefined, info: (m) => s.log.push(m), warn: (m) => s.log.push(m), error: (m) => s.log.push(m) },
  };
  return s;
}

describe('F3: a farm job whose nearest chest has no way to it stores the harvest in the next one', () => {
  const START = { x: 8.5, y: -60, z: 9.5 };

  it('Realm 2026-12-12: the nearest chest walled in, another 18 off: every deposit goes to the other one and the job ends done (before: failed after three tries)', async () => {
    const s = farmSim(field(), START);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 8, y: -60, z: 4 }, radius: 8, follow: true, route: true, say: () => undefined });
    console.log(`PF1 F3: ${f.endLine()}; ${s.log.filter((l) => l.includes('chest')).join(' | ')}`);
    expect(end).toBe('done');
    expect(f.endLine()).toMatch(/^farm: done/);
    // (Track RF55: the choice weighs the walk, so the walled-in chest, with no way to it, is never walked to at all)
    expect(s.log.filter((l) => l.startsWith('farm: goto chest'))).toEqual([]);
    expect(s.log).toContain('farm: using the chest at 8 -60 22');
    expect(s.stored.get('8,-60,22')?.get('carrot') ?? 0).toBeGreaterThan(2000);
    expect(s.stored.has('8,-60,-9')).toBe(false);
  });

  it('a chest the owner named is kept: no way to it stops the job as before, in the owner\'s words', async () => {
    const s = farmSim(field(), START);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 8, y: -60, z: 4 }, radius: 8, follow: true, route: true, chest: A, say: () => undefined });
    expect(end).toBe('failed');
    expect(f.endLine()).toMatch(/^farm: stopped: I can't .*the chest at 8 -60 -9/);
    expect(f.lastError).toMatch(/^deposit failed 3 times in a row: /);
    expect(s.log.some((l) => l.startsWith('farm: not the chest'))).toBe(false);
  });

  it('no other chest near and no trip home: the job stops at once with why (no wait for a chest that is not there)', async () => {
    const w = field();
    w.set(B.x, B.y, B.z, 'air');
    const s = farmSim(w, START);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 8, y: -60, z: 4 }, radius: 8, follow: true, route: true, say: () => undefined });
    expect(end).toBe('failed');
    expect(f.endLine()).toMatch(/^farm: stopped: I can't .*the chest at 8 -60 -9/);
    expect(f.lastError).toMatch(/^no chest near took the harvest \(1 chest tried\): /);
    expect(s.log.filter((l) => l.startsWith('farm: goto chest'))).toHaveLength(1);
  });
});
