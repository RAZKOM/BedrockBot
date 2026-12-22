// Track RF28: the faults of Realm check 28 (docs/light.md, docs/food.md "Fishing", docs/farming.md "Other crops").
//   - 1: `!light` out-of-reach spots: the probe is the walk's own (its bound, no fall that hurts), so a tower top is
//     `none` at once (the Realm's probe searched the castle's hill to its node budget and said `partial` for every
//     tower top; 3 walks then went 99 to 193 blocks in 19 to 38 s); a walk is capped in blocks walked (GotoOptions.maxWalk)
//   - 2: `!light` crafts the torches the preview counted before its first walk, and the preview says what it can craft
//   - 3: an instant `!light`'s end line names the area
//   - 4: `!fish status` idle: `last: done: ...` (not `last: fish: done:`), the cook promise gone once no raw fish is
//     carried; the end line at most about 180 characters (the lake's was 204)
//   - 5: `!farm` says each count once; a drop in a hole a block under the bank is picked up from the hole's floor
// (the new exports are read off the modules, so on the base source each case fails for its own rule, not an import)
import { describe, expect, it } from 'vitest';
import * as lightCmd from '../../src/chat/commands-light.ts';
import * as collectMod from '../../src/skills/collect/collect.ts';
import { extraDone } from '../../src/skills/farm/extra.ts';
import { FarmTask } from '../../src/skills/farm/farmer.ts';
import { FishJob } from '../../src/skills/fish/job.ts';
import { probePath, type ProbeNav } from '../../src/skills/home/reach.ts';
import * as lightJob from '../../src/skills/light/job.ts';
import type { LightJobDeps, ProbeVerdict } from '../../src/skills/light/job.ts';
import type { LightPlan } from '../../src/skills/light/plan.ts';
import * as torchMod from '../../src/skills/light/torches.ts';
import { BotSkills, type SkillResult } from '../../src/skills/index.ts';
import { goalTest, type NavGoal } from '../../src/skills/nav/goals.ts';
import { NavGrid } from '../../src/skills/nav/grid.ts';
import type { GotoReport, NavGotoOptions } from '../../src/skills/nav/navigator.ts';
import * as operator from '../../src/skills/operator/operator.ts';
import * as food from '../../src/tasks/process/food.ts';
import type { GotoOptions } from '../../src/skills/types.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';

const FEET = -60;
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const jx = lightJob as unknown as typeof lightJob & { spotBound?: (from: Vec3 | undefined, p: Vec3) => number; SPOT_WALK_FACTOR?: number };
const lx = lightCmd as unknown as typeof lightCmd & { lightProbe?: (nav: ProbeNav) => NonNullable<LightJobDeps['probe']> };
const tx = torchMod as unknown as typeof torchMod & { craftableTorches?: (p: torchMod.TorchPorts, n: number) => number; craftCarried?: (p: torchMod.TorchPorts, n: number, c: () => boolean) => Promise<string | undefined> };
const ox = operator as unknown as { lightDoneLine?: (area: string, placed: number, secs: string, skipped: number, lost?: string) => string };
const fx = food as unknown as { fishStatusLast?: (line: string, rawNow: number) => string };
const cx = collectMod as unknown as { pickupAbove?: (itemY: number, cellY: number) => number };

// ---- 1: out of reach, found at once -------------------------------------------------------------------------------

/** A stone tower 9 x 9 on flat ground: a sealed room on its top (no way in on foot); its foot at x0 z0. */
function tower(gen: GenWorld, x0: number, z0: number, top: number): { inside: Vec3 } {
  gen.fill({ x: x0, y: FEET, z: z0 }, { x: x0 + 8, y: top + 4, z: z0 + 8 }, 'stone');
  gen.fill({ x: x0 + 1, y: top + 1, z: z0 + 1 }, { x: x0 + 7, y: top + 3, z: z0 + 7 }, 'air');
  return { inside: { x: x0 + 4, y: top + 1, z: z0 + 4 } };
}

const navOf = (grid: NavGrid): ProbeNav => ({ grid, planOptions: () => ({}) });

describe('RF28 1: a torch spot out of reach on foot is skipped in about a second, and no walk wanders', () => {
  it('the probe is bounded by the walk\'s own bound: a sealed tower top is `none` at once (unbounded, the search reaches the edge of the world loaded and says nothing)', async () => {
    expect(lx.lightProbe).toBeTypeOf('function');
    expect(jx.spotBound).toBeTypeOf('function');
    // (the world loaded reaches past the walk's bound, as round the Realm's castle)
    const gen = flatGen({ x: -128, y: -64, z: -128 }, { x: 256, y: 48, z: 256 });
    const { inside } = tower(gen, -4, 6, FEET + 12);
    const from = { x: 0.5, y: FEET, z: 3.5 }; // 3 blocks from the tower's wall
    const goal: NavGoal = { type: 'getToBlock', p: inside, reach: lightJob.TORCH_REACH };
    // (the Realm's probe: no bound, the node budget; here the loaded world's edge is met first: `partial`, not `none`)
    const loose = await probePath(navOf(new NavGrid(gen)), goal, from, { nodes: lightCmd.LIGHT_PROBE_NODES, ms: lightCmd.LIGHT_PROBE_MS, body: true });
    expect(loose?.status).not.toBe('none');
    expect(loose!.unknown || loose!.limited).toBe(true);
    const bound = jx.spotBound(from, inside);
    expect(bound).toBe(Math.ceil(Math.hypot(inside.x + 0.5 - from.x, inside.y - from.y, inside.z + 0.5 - from.z) * lightJob.SPOT_WAY_FACTOR + lightJob.SPOT_WAY_SLACK));
    const t0 = performance.now();
    const v = await lx.lightProbe(navOf(new NavGrid(gen)))(goal, from, bound);
    expect(v).toEqual({ status: 'none' });
    expect(performance.now() - t0).toBeLessThan(1000);
    // and a spot the walk reaches is still found, with its length
    const ground = await lx.lightProbe(navOf(new NavGrid(gen)))({ type: 'getToBlock', p: { x: 10, y: FEET, z: 10 }, reach: lightJob.TORCH_REACH }, from, 60);
    expect(ground.status).toBe('found');
  });

  it('the job asks the probe within the walk\'s bound and skips a `none` without a walk; every walk takes no fall that hurts and is capped in blocks walked', async () => {
    expect(jx.spotBound).toBeTypeOf('function');
    expect(lightJob.LIGHT_WALK.hurtFalls).toBe(false);
    // a dark room in the open (a torch the walk reaches) and a sealed dark room high up (none does): the probe is
    // `none` only when asked within a bound, as the Realm's unbounded probe said `partial` for the tower tops
    const cells = new Map<string, BlockInfo>();
    const k = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
    const fill = (a: Vec3, b: Vec3, n: string): void => {
      for (let y = a.y; y <= b.y; y++) for (let z = a.z; z <= b.z; z++) for (let x = a.x; x <= b.x; x++) cells.set(k({ x, y, z }), blockInfoOf(n));
    };
    const TOP = FEET + 12;
    fill({ x: -1, y: TOP, z: -1 }, { x: 5, y: TOP + 4, z: 5 }, 'stone');
    fill({ x: 0, y: TOP + 1, z: 0 }, { x: 4, y: TOP + 3, z: 4 }, 'air');
    const blockAt = (p: Vec3): BlockInfo => cells.get(k(p)) ?? blockInfoOf(p.y < FEET ? 'stone' : 'air');
    const probes: { p: Vec3; maxWay: number | undefined }[] = [];
    const walks: { p: Vec3; opts: GotoOptions }[] = [];
    const at: Vec3 = { x: 2.5, y: FEET, z: -6.5 };
    const torches = 8;
    const deps: LightJobDeps = {
      blockAt,
      columnTop: () => TOP + 8,
      position: () => at,
      probe: (g, _from, maxWay?: number) => {
        const p = (g as { p: Vec3 }).p;
        probes.push({ p, maxWay });
        // (the tower top: no way within any bound; unbounded the search is cut: `partial`)
        return Promise.resolve<ProbeVerdict>(p.y > TOP ? (maxWay === undefined ? { status: 'partial' } : { status: 'none' }) : { status: 'found', blocks: 4 });
      },
      goto: (g, opts) => {
        walks.push({ p: (g as { p: Vec3 }).p, opts });
        return Promise.resolve({ ok: false, reason: 'unreachable' });
      },
      place: () => Promise.resolve({ ok: true }),
      carried: () => torches,
      getTorches: () => Promise.resolve(undefined),
    };
    const job = new lightJob.LightJob(deps, { min: { x: 0, y: TOP + 1, z: 0 }, max: { x: 4, y: TOP + 3, z: 4 } });
    const end = await job.run(() => false);
    expect(probes.length).toBeGreaterThan(0);
    for (const p of probes) expect(p.maxWay).toBe(jx.spotBound(at, p.p));
    expect(walks).toEqual([]); // every tower-top spot skipped on the probe's word
    expect(end.outOfReach).toBeGreaterThan(0);
    // the caps of a walk: no fall that hurts, a bound per plan, and blocks walked
    const unprobed = lightJob.spotWalk(at, { x: 30, y: FEET, z: 0 }, undefined);
    expect(unprobed).toMatchObject({ hurtFalls: false, allowBreak: false, allowPlace: false, digWay: false });
    expect(unprobed.maxWalk).toBe(Math.ceil(unprobed.maxWay! * jx.SPOT_WALK_FACTOR));
    const probed = lightJob.spotWalk(at, { x: 30, y: FEET, z: 0 }, { status: 'found', blocks: 40 });
    expect(probed.maxWalk).toBe(Math.ceil(probed.maxWay! * jx.SPOT_WALK_FACTOR));
  });
});

/** A goto in `gen` from `start`, ticked until it ends (nav-way.test.ts `drive`). */
async function drive(gen: GenWorld, start: Vec3, goal: NavGoal, opts: NavGotoOptions, max = 3000): Promise<{ result: SkillResult | undefined; rep: GotoReport; pos: Vec3 }> {
  const h = harness(start);
  const skills = new BotSkills({ loop: h.loop, world: fakeWorld(gen) });
  h.conn.tick(3);
  let result: SkillResult | undefined;
  void skills.goto(goal, opts).then((r) => {
    result = r;
  });
  for (let t = 0; (skills.nav.busy || result === undefined) && t < max; t++) {
    h.conn.tick();
    await flush();
  }
  skills.cancel();
  return { result, rep: skills.status().lastGoto!, pos: { ...h.loop.state.pos } };
}

describe('RF28 1: GotoOptions.maxWalk caps the blocks a walk walks', () => {
  it('a walk to a goal 50 blocks off with maxWalk 12 ends `timeout` after about 12 blocks, saying so; without it, it arrives', async () => {
    const gen = flatGen();
    const goal: NavGoal = { type: 'block', p: { x: 0, y: FEET, z: 50 } };
    const capped = await drive(gen, { x: 0.5, y: FEET, z: 0.5 }, goal, { maxWalk: 12 });
    expect(capped.result).toMatchObject({ ok: false, reason: 'timeout' });
    expect(capped.rep.distance).toBeGreaterThan(12);
    expect(capped.rep.distance).toBeLessThan(13);
    expect((capped.result as { note?: string }).note).toMatch(/^walked 1[23] blocks, the walk's cap 12$/);
    const free = await drive(flatGen(), { x: 0.5, y: FEET, z: 0.5 }, goal, {});
    expect(free.result).toMatchObject({ ok: true });
  });
});

// ---- 2: crafted before the first walk; the preview says it ------------------------------------------------------

describe('RF28 2: the torches are crafted from what is carried before the first walk, and the preview says how many', () => {
  /** Torches, coal and sticks carried (a torch: 1 coal + 1 stick, 4 a craft). */
  function ports(t: number, coal: number, sticks: number, calls: string[]) {
    const inv = { torch: t, coal, stick: sticks };
    const p: torchMod.TorchPorts = {
      carried: () => inv.torch,
      chain: (n: number) => {
        const crafts = Math.ceil(Math.max(0, n - inv.torch) / 4);
        const missing = [...(crafts > inv.coal ? [{ item: 'coal', n: crafts - inv.coal }] : []), ...(crafts > inv.stick ? [{ item: 'stick', n: crafts - inv.stick }] : [])];
        return { missing, steps: crafts ? [{ item: 'torch', n: crafts * 4 }] : [] };
      },
      craft: (_item: string, n: number) => {
        calls.push(`craft ${n}`);
        inv.coal -= n / 4;
        inv.stick -= n / 4;
        inv.torch += n;
        return Promise.resolve({ ok: true });
      },
      ensure: (item: string, n: number) => {
        calls.push(`fetch ${item} ${n}`);
        return Promise.resolve({ loose: 0 });
      },
      loose: () => 0,
    };
    return { inv, p };
  }

  it('RC28: 14 wanted, none carried, 4 coal and 4 sticks: `0 carried, 16 can be crafted from what I carry`', () => {
    expect(tx.craftableTorches).toBeTypeOf('function');
    const { p } = ports(0, 4, 4, []);
    expect(tx.craftableTorches(p, 14)).toBe(16);
    expect(tx.craftableTorches(ports(0, 0, 4, []).p, 14)).toBe(0);
    expect(tx.craftableTorches(ports(20, 4, 4, []).p, 14)).toBe(0);
    expect(tx.craftableTorches(ports(2, 1, 9, []).p, 14)).toBe(4); // only 1 coal: one craft
    const plan = { dark: [{ x: 0, y: 0, z: 0 }], spots: 8036, darkDay: 0, torches: Array.from({ length: 14 }, () => ({ kind: 'wall' })), skipped: {}, unlit: [] } as unknown as LightPlan;
    const [line] = lightCmd.lightPreview('19909 118 -403 to 19990 167 -327', plan, 0, false, 16);
    expect(line).toMatch(/: 14 torches \(14 on walls\); 0 carried, 16 can be crafted from what I carry$/);
    expect(lightCmd.lightPreview('x', plan, 20, false, 0)[0]).toMatch(/; 20 carried$/);
  });

  it('the job crafts the preview\'s count before its walk to load the area (RC28: crafted at the castle after a 487-block walk)', async () => {
    expect(tx.craftCarried).toBeTypeOf('function');
    const calls: string[] = [];
    const { p } = ports(0, 4, 4, calls);
    let loaded = false;
    const deps: LightJobDeps = {
      blockAt: (q) => (loaded ? blockInfoOf(q.y < FEET ? 'stone' : 'air') : undefined),
      columnTop: () => (loaded ? FEET + 4 : undefined),
      position: () => ({ x: 0.5, y: FEET, z: 0.5 }),
      unloaded: () => (loaded ? undefined : { columns: 100, at: { x: 300, z: 0 } }),
      goto: (g) => {
        calls.push(`walk ${(g as { p: Vec3 }).p.x}`);
        loaded = true;
        return Promise.resolve({ ok: true });
      },
      place: () => Promise.resolve({ ok: true }),
      carried: () => p.carried(),
      getTorches: (n, c) => torchMod.getTorches(p, n, c),
      craftCarried: (n: number, c: () => boolean) => tx.craftCarried(p, n, c),
    };
    const job = new (lightJob.LightJob as unknown as new (d: LightJobDeps, a: lightJob.LightArea, now: () => number, expect: number) => lightJob.LightJob)(deps, { min: { x: 290, y: FEET, z: -5 }, max: { x: 310, y: FEET + 3, z: 5 } }, Date.now, 14);
    await job.run(() => false);
    expect(calls[0]).toBe('craft 16');
    expect(calls[1]).toBe('walk 300.5');
    expect(calls.filter((c) => c.startsWith('fetch'))).toEqual([]);
  });
});

// ---- 3: the instant end line names the area ---------------------------------------------------------------------

describe('RF28 3: an instant `!light` names its area at the end', () => {
  it('`light: done: <area>: 12 torches in 1.7 s; !undo takes them away` (RC28: no area)', () => {
    expect(ox.lightDoneLine).toBeTypeOf('function');
    expect(ox.lightDoneLine!('19909 118 -403 to 19990 167 -327', 12, '1.7', 0)).toBe('light: done: 19909 118 -403 to 19990 167 -327: 12 torches in 1.7 s; !undo takes them away');
    expect(ox.lightDoneLine!('a', 1, '0.2', 2)).toBe('light: done: a: 1 torch in 0.2 s (2 left out: the cell was taken); !undo takes them away');
  });
});

// ---- 4: fish status and the end line's length -------------------------------------------------------------------

describe('RF28 4: !fish words', () => {
  const lake = 'fish: done: 3 catches in 35 s (2 cod, 1 tripwire_hook); of them 1 junk; a catch every 12 s; the rod got 3 uses back by Mending; 2 raw fish kept (no furnace or smoker within 32 blocks); I cook them at home';

  it('idle status: `last: done: ...` (RC28: `last: fish: done:`); the cook promise gone once no raw fish is carried', () => {
    expect(fx.fishStatusLast).toBeTypeOf('function');
    expect(fx.fishStatusLast!(lake, 2)).toBe(lake.slice('fish: '.length));
    const after = fx.fishStatusLast!(lake, 0);
    expect(after).toMatch(/^done: 3 catches/);
    expect(after).not.toContain('I cook them at home');
    expect(after).toMatch(/; none left raw$/);
  });

  it('the end line stays under about 180 characters: the rate, then the Mending part, then the kinds go; the catches and the raw fish stay (RC28: 204)', () => {
    const job = new FishJob({ n: 3 });
    Object.assign(job, { fishedMs: 35_000, why: 'done', cooked: '2 raw fish kept (no furnace or smoker within 32 blocks); I cook them at home' });
    Object.assign(job.stats, { caught: { cod: 2, tripwire_hook: 1 }, kinds: { fish: 2, treasure: 0, junk: 1 }, catchMs: [12_000, 12_000, 12_000], mended: 3 });
    const line = job.endLine();
    expect(line.length).toBeLessThanOrEqual(180);
    expect(line).toMatch(/^fish: done: 3 catches in 35 s \(2 cod, 1 tripwire_hook\); /);
    expect(line).toMatch(/2 raw fish kept \(no furnace or smoker within 32 blocks\); I cook them at home$/);
    expect(line).not.toContain('a catch every');
    // a short line keeps every part
    const short = new FishJob({ n: 3 });
    Object.assign(short, { fishedMs: 90_000, why: 'done', cooked: 'cooked 3 cooked_cod' });
    Object.assign(short.stats, { caught: { cod: 3 }, kinds: { fish: 3, treasure: 0, junk: 0 }, catchMs: [29_000, 29_000, 29_000], mended: 3 });
    expect(short.endLine()).toBe('fish: done: 3 catches in 1.5 min (3 cod); a catch every 29 s; the rod got 3 uses back by Mending; cooked 3 cooked_cod');
  });
});

// ---- 5: the farm's end line; the drop in a hole ------------------------------------------------------------------

describe('RF28 5: !farm', () => {
  const stats = (o: Partial<FarmTask['stats']>): FarmTask['stats'] => ({ harvested: 0, planted: 0, boneMealUsed: 0, trips: 0, taken: {}, takeTrips: 0, ...o }) as FarmTask['stats'];
  const endOf = (f: object): string => FarmTask.prototype.endLine.call(f as FarmTask);
  const cocoa = { harvested: { cocoa: 3 }, replanted: 3, replant: { cocoa: { tried: 3, done: 3 } }, notPlanted: {}, failed: 0, items: { cocoa_beans: 8 } };

  it('`!farm 12 cocoa`: each count once (RC28: `3 cocoa harvested (3 growing); 3 harvested, 3 planted, 0 bone meal, 0 deposit trips; other crops: 3 cocoa; ...`)', () => {
    const line = endOf({ stats: stats({ harvested: 3, planted: 3 }), extra: { stats: cocoa }, state: 'done', outcome: 'done, 3 cocoa harvested (3 growing)', onlyRun: true });
    expect(line).toBe('farm: done, 3 cocoa harvested (3 growing); planted again 3 of 3 cocoa; 8 cocoa_beans picked up');
    expect(line.length).toBeLessThan(180);
    // stopped: no outcome, so the harvest is in the tail
    expect(endOf({ stats: stats({ harvested: 3, planted: 3 }), extra: { stats: cocoa }, state: 'stopped', onlyRun: true })).toBe('farm: stopped; other crops: 3 cocoa; planted again 3 of 3 cocoa; 8 cocoa_beans picked up');
  });

  it('a field and other crops: the farmland\'s counts without the other crops\' (said by crop after them)', () => {
    const ex = { harvested: { melon: 2, cocoa: 1 }, replanted: 1, replant: { cocoa: { tried: 1, done: 1 } }, notPlanted: {}, failed: 0, items: { melon_slice: 10, cocoa_beans: 3 } };
    const line = endOf({ stats: stats({ harvested: 12, planted: 10, trips: 1 }), extra: { stats: ex }, state: 'done', outcome: 'done, nothing left to harvest or plant: 9 farmland, none empty', onlyRun: false });
    expect(line).toBe('farm: done, nothing left to harvest or plant: 9 farmland, none empty; 9 harvested, 9 planted, 0 bone meal, 1 deposit trip; other crops: 2 melon, 1 cocoa; planted again 1 of 1 cocoa; 13 items picked up (10 melon_slice, 3 cocoa_beans)');
    // nothing on farmland: its zeros are left out
    expect(endOf({ stats: stats({ harvested: 3, planted: 3 }), extra: { stats: cocoa }, state: 'done', outcome: 'done', onlyRun: false })).toBe('farm: done; other crops: 3 cocoa; planted again 3 of 3 cocoa; 8 cocoa_beans picked up');
    // no other crop: as before
    expect(endOf({ stats: stats({ harvested: 81, planted: 81, trips: 2 }), extra: { stats: { harvested: {}, replanted: 0, replant: {}, notPlanted: {}, failed: 0, items: {} } }, state: 'done', outcome: 'done', onlyRun: false })).toBe('farm: done; 81 harvested, 81 planted, 0 bone meal, 2 deposit trips');
    expect(extraDone(cocoa)).toBe('other crops: 3 cocoa; planted again 3 of 3 cocoa; 8 cocoa_beans picked up');
  });

  it('a pickup walk stands on the drop\'s own floor: never on the bank a block over it (RC28: a cocoa bean in a hole, walked to 3 times from its edge, left)', async () => {
    expect(cx.pickupAbove).toBeTypeOf('function');
    // the garden's sunken strip: x 1..3, z 1..2 a block lower than the bank; the bean lies at its floor
    const gen = flatGen();
    gen.fill({ x: 1, y: FEET - 1, z: 1 }, { x: 3, y: FEET - 1, z: 2 }, 'air');
    const item = { x: 2.25, y: FEET - 1 + 0.1, z: 1.45 };
    const cell = { x: 2, y: FEET - 1, z: 1 };
    const above = cx.pickupAbove!(item.y, cell.y);
    const goal: NavGoal = { type: 'near', p: { x: item.x, y: cell.y, z: item.z }, r: 1.5, above };
    // the bank cell at x 2 z 0 is within 1.5 of the drop, a block over it: no goal now
    const t = goalTest(goal, new NavGrid(gen));
    expect(t.done(2, FEET, 0, FEET)).toBe(false);
    expect(t.done(2, FEET - 1, 1, FEET - 1)).toBe(true);
    // the walk from the bank ends in the hole, where the server's pickup box (0.5 under the feet) touches the drop
    const r = await drive(gen, { x: 2.5, y: FEET, z: -2.5 }, goal, {});
    expect(r.result).toMatchObject({ ok: true });
    expect(r.pos.y - 0.5).toBeLessThanOrEqual(item.y + 0.25);

    // collect's own goals carry it
    const goals: NavGoal[] = [];
    const ents = new Map<bigint, EntityInfo>([[5n, { runtimeId: 5n, type: 'minecraft:item', pos: item, item: { name: 'cocoa_beans', count: 1, networkId: 1, metadata: 0 } as ItemStack, updatedAt: -1e9 } as unknown as EntityInfo]]);
    let tick = 0n;
    await collectMod.collectItems(6, 40, {
      entities: () => ents,
      state: () => ({ pos: { x: 2.5, y: FEET, z: 0.5 }, corrections: 0, tick: (tick += 1n) }),
      goto: (g) => {
        goals.push(g);
        return Promise.resolve({ ok: true });
      },
      waitTicks: () => Promise.resolve(),
      inventory: { slots: [], room: () => 64, count: () => 0 },
      cancelled: () => false,
      now: () => 0,
    }, { near: 1.5 });
    expect(goals.length).toBeGreaterThan(0);
    for (const g of goals) {
      const test = goalTest(g, new NavGrid(gen));
      expect(test.done(2, FEET, 0, FEET), JSON.stringify(g)).toBe(false);
    }
  });
});
