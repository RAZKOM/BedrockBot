// Track PF2: the next time sinks of a week of Realm logs. 1, a walk whose plan comes back the same with no progress (a
// search that touched unloaded world, no chunk come since) is not waited for again; the bow's walk to a place with a
// line has a near walk's bound, and a place no short way reaches is followed by the next place. 2, a jump up a terrace
// onto farmland is no fall onto it: the farm's pickups and stands one terrace up are walked within their near bound. 4,
// obsidian from lava: a pour whose obsidian lies only beside lava is no reason to stop pouring.
import { afterAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../../src/log.ts';
import { BotSkills, type BotSkillsOptions } from '../../src/skills/index.ts';
import type { NavGoal, NavGotoOptions } from '../../src/skills/nav/index.ts';
import type { SkillResult } from '../../src/skills/types.ts';
import { BOW_GIVE_UP_MS, BowProcess, STAND_REFUSED_MS, type BowStand } from '../../src/tasks/bow-guard.ts';
import { farmlandDrop } from '../../src/skills/farm/farmer.ts';
import { LavaObsidianJob, type LavaJobDeps } from '../../src/skills/portal/lava.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { findPath, locateNode, NavGrid, TICKS, type PathNode } from '../../src/skills/nav/index.ts';
import { jumpLandingFall } from '../../src/skills/nav/astar.ts';
import { nearWay } from '../../src/skills/nav/nearway.ts';
import type { BlockInfo, EntityInfo, Vec3 } from '../../src/world/types.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const note: string[] = [];
afterAll(() => {
  if (note.length) console.log(`[pf2]\n  ${note.join('\n  ')}`);
});

function lines(): { log: typeof silentLogger; seen: string[] } {
  const seen: string[] = [];
  const keep = (m: string): void => void seen.push(m);
  return { seen, log: { ...silentLogger, info: keep, warn: keep } };
}

async function goto(gen: GenWorld, start: Vec3, goal: NavGoal, opts: NavGotoOptions, nav: Partial<BotSkillsOptions> = {}, maxTicks = 3000): Promise<{ result: SkillResult | undefined; ticks: number; plans: number; seen: string[] }> {
  const h = harness(start);
  const l = lines();
  const skills = new BotSkills({ loop: h.loop, world: fakeWorld(gen), logger: l.log, ...nav });
  h.conn.tick(3);
  let result: SkillResult | undefined;
  const p = skills.goto(goal, opts).then((r) => (result = r));
  let t = 0;
  while (skills.nav.busy && t < maxTicks) {
    h.conn.tick();
    await flush();
    t++;
  }
  skills.cancel();
  await p;
  return { result, ticks: t, plans: skills.status().lastGoto?.plans.length ?? 0, seen: l.seen };
}

describe('PF2 1: a search that touched unloaded world, again with no chunk since, is not waited for again', () => {
  it('a place walled in glass 6 blocks off, the loaded world 40 x 40 round it: unreachable after two searches a level, not 20', async () => {
    // (Realm 2026-12-16: a bow's walk to 178 76 -158, 6 blocks off: 9 identical 1.1 s searches touching the loaded
    // world's edge, 1.7 s apart, then the walk's 15 s timeout)
    const gen = flatGen({ x: -20, y: -64, z: -20 }, { x: 40, y: 24, z: 40 });
    const goal = { x: 6, y: -60, z: 0 };
    gen.fill({ x: 5, y: -61, z: -1 }, { x: 7, y: -57, z: 1 }, 'glass');
    gen.put(goal.x, goal.y, goal.z, 'air');
    gen.put(goal.x, goal.y + 1, goal.z, 'air');
    const r = await goto(gen, { x: 0.5, y: -60, z: 0.5 }, { type: 'block', p: goal }, { timeoutTicks: 1200, digWay: false });
    expect(r.result).toMatchObject({ ok: false, reason: 'unreachable' });
    note.push(`walled place 6 off: ${r.plans} plans, ${r.ticks} ticks`);
    expect(r.seen.some((s) => s.includes('no chunk come since it touched unloaded world'))).toBe(true);
    // (before: a search every 10 ticks until the 200 ticks of waiting were spent: 20 searches a level)
    expect(r.plans).toBeLessThanOrEqual(6);
    expect(r.ticks).toBeLessThan(120);
  }, 60_000);
});

describe('PF2 1: the bow walks to the next place with a line when one has no short way', () => {
  const zombie: EntityInfo = { runtimeId: 7n, uniqueId: 7n, type: 'minecraft:zombie', pos: { x: 10, y: 3, z: 0 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 };
  const places = [
    { x: 6.5, y: 0, z: 0.5 },
    { x: 3.5, y: 0, z: 4.5 },
    { x: 2.5, y: 0, z: -4.5 },
  ];

  function bow(ends: { ok: boolean; reason?: string }[]) {
    const refused: Vec3[] = [];
    const gaveUp: [bigint, number][] = [];
    const walked: Vec3[] = [];
    const l = lines();
    const p = new BowProcess({
      enabled: () => true,
      pick: () => undefined,
      // the nearest place not refused yet
      stand: (): BowStand => ({ e: zombie, why: 'out_of_reach', dist: 10, at: places.find((q) => !refused.includes(q)), from: { x: 0.5, y: 0, z: 0.5 } }),
      walk: (to) => {
        walked.push(to);
        return Promise.resolve(ends.shift() ?? { ok: true });
      },
      standRefused: (to) => void refused.push(to),
      stopWhy: () => undefined,
      shooter: { busy: false, cancel: () => undefined } as never,
      weapon: () => undefined,
      cancel: () => undefined,
      giveUp: (id, ms) => void gaveUp.push([id, ms]),
      arrows: () => 5,
      log: l.log,
    });
    return { p, refused, gaveUp, walked, seen: l.seen };
  }

  async function step(p: BowProcess): Promise<boolean> {
    if (!p.wants()) return false;
    p.start();
    await flush();
    await flush();
    return true;
  }

  it('the first place unreachable: the second walked, the mob not given up (before: given up 10 s at once)', async () => {
    const b = bow([{ ok: false, reason: 'unreachable' }, { ok: true }]);
    expect(await step(b.p)).toBe(true);
    expect(b.refused).toEqual([places[0]]);
    expect(b.gaveUp).toEqual([]);
    expect(b.seen.some((s) => s.includes('no short way to 6 0 0 (unreachable); another place next'))).toBe(true);
    expect(await step(b.p)).toBe(true);
    expect(b.walked).toEqual([places[0], places[1]]);
    expect(b.gaveUp).toEqual([]);
  });

  it('two places unreachable: the mob given up after its STAND_MOVES walks', async () => {
    const b = bow([
      { ok: false, reason: 'unreachable' },
      { ok: false, reason: 'unreachable' },
    ]);
    await step(b.p);
    await step(b.p);
    expect(b.walked).toEqual([places[0], places[1]]);
    expect(b.refused).toEqual([places[0], places[1]]);
    expect(b.gaveUp).toEqual([[7n, BOW_GIVE_UP_MS]]);
    expect(STAND_REFUSED_MS).toBe(120_000);
  });

  it('a walk that ran out of time gives the mob up at once, as before', async () => {
    const b = bow([{ ok: false, reason: 'timeout' }]);
    await step(b.p);
    expect(b.refused).toEqual([places[0]]);
    expect(b.gaveUp).toEqual([[7n, BOW_GIVE_UP_MS]]);
  });
});

describe('PF2 2: a jump up a terrace onto farmland is not priced as a fall onto it', () => {
  // the Realm's field: terraces of farmland one block apart along x (T1 at the ground, T2 one up, T3 two up), 7 wide
  function terraces(): GenWorld {
    const gen = flatGen({ x: -20, y: -64, z: -20 }, { x: 60, y: 24, z: 40 });
    gen.fill({ x: 0, y: -61, z: -6 }, { x: 6, y: -61, z: 6 }, 'farmland', { moisturized_amount: 7 });
    gen.fill({ x: 7, y: -60, z: -6 }, { x: 13, y: -60, z: 6 }, 'farmland', { moisturized_amount: 7 });
    gen.fill({ x: 14, y: -60, z: -6 }, { x: 20, y: -60, z: 6 }, 'dirt');
    gen.fill({ x: 14, y: -59, z: -6 }, { x: 19, y: -59, z: 6 }, 'farmland', { moisturized_amount: 7 });
    for (let x = 0; x <= 19; x++) for (let z = -6; z <= 6; z++) gen.put(x, x < 7 ? -60 : x < 14 ? -59 : -58, z, 'carrots', { growth: 0 });
    return gen;
  }
  const plan = (gen: GenWorld, from: Vec3, goal: NavGoal, maxWay: number) => {
    const node = locateNode(new NavGrid(gen), from)!;
    return findPath(new NavGrid(gen), node, goal, { costs: { walk: TICKS.sprint }, farmlandDropCost: 200, maxCost: maxWay * TICKS.sprint });
  };

  it('the landing fall of a jump up: 0.25 for a terrace, over the safe 0.75 only under half a block', () => {
    expect(jumpLandingFall(1)).toBeCloseTo(0.2522, 4);
    expect(jumpLandingFall(0.5)).toBeCloseTo(0.7522, 4);
    expect(jumpLandingFall(1.25)).toBeCloseTo(0.0022, 4);
  });

  it("the pickup's walk to a drop one terrace up, within the near bound: found with a jump (before: none, the drop left)", () => {
    // (Realm 2026-12-12 03:57: carrots at 360 69 -41 from feet 354 67.94 -42, `unreachable: left where it lies`)
    const gen = terraces();
    const from = { x: 3.5, y: -60.0625, z: 0.5 };
    const drop = { x: 9.5, y: -58.9, z: 0.5 };
    const r = plan(gen, from, { type: 'near', p: { x: drop.x, y: -59, z: drop.z }, r: 0.8 }, nearWay(from, drop));
    expect(r.status).toBe('found');
    expect(r.path.some((n) => n.move === 'jump')).toBe(true);
    // two terraces up: two jumps
    const r2 = plan(gen, from, { type: 'block', p: { x: 16, y: -59, z: 0 } }, nearWay(from, { x: 16.5, y: -58.0625, z: 0.5 }));
    expect(r2.status).toBe('found');
    expect(r2.path.filter((n) => n.move === 'jump')).toHaveLength(2);
    // the farmer's own check: no fall onto farmland on these ways
    const at = (p: Vec3) => gen.blockAt(p.x, p.y, p.z);
    expect(farmlandDrop(r.path, at)).toBe(0);
    expect(farmlandDrop(r2.path, at)).toBe(0);
  });

  it('down a terrace onto farmland is still priced: the way down goes off the field, onto the grass beside it', () => {
    const gen = terraces();
    const from = { x: 10.5, y: -59.0625, z: 0.5 };
    const r = plan(gen, from, { type: 'block', p: { x: 3, y: -61, z: 0 } }, 200);
    expect(r.status).toBe('found');
    expect(r.path.some((n) => n.move === 'drop')).toBe(true);
    expect(farmlandDrop(r.path, (p: Vec3) => gen.blockAt(p.x, p.y, p.z))).toBe(0);
    const at = (p: Vec3) => gen.blockAt(p.x, p.y, p.z);
    const down: PathNode[] = [
      { x: 8, y: -60, z: 0, feet: -59.0625, move: 'start' } as PathNode,
      { x: 6, y: -61, z: 0, feet: -60.0625, move: 'drop' } as PathNode,
    ];
    expect(farmlandDrop(down, at)).toBeCloseTo(1, 6);
    // a jump in place's height (no rise): counted as before
    const flat: PathNode[] = [
      { x: 2, y: -61, z: 0, feet: -60.0625, move: 'start' } as PathNode,
      { x: 3, y: -61, z: 0, feet: -60.0625, move: 'jump' } as PathNode,
    ];
    expect(farmlandDrop(flat, at)).toBe(1);
  });
});

describe('PF2 4: obsidian from lava, a pour whose obsidian lies beside lava goes on to the next site', () => {
  const k = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
  it('the first pool leaves its one obsidian `next_to_liquid`, the second pool 20 off is poured: 2 of 2 (before: `no more pours`, 0 of 2)', async () => {
    // (Realm 2026-12-18 12:10: `no more pours (none of the 1 obsidian made could be dug)`; the same command 22 s later
    // poured at the next site and got 2 of 2)
    const cells = new Map<string, BlockInfo>();
    const read = (p: Vec3): BlockInfo => cells.get(k(p)) ?? blockInfoOf(p.y < 63 ? 'stone' : p.y === 63 ? 'grass_block' : 'air');
    const LAVA = { liquid_depth: 0 };
    const first = { x: 0, y: 63, z: 0 };
    const pool = [{ x: 20, y: 63, z: 0 }, { x: 21, y: 63, z: 0 }];
    for (const c of [first, ...pool]) cells.set(k(c), blockInfoOf('lava', LAVA));
    const inv = new Map<string, number>([['water_bucket', 1]]);
    let pos: Vec3 = { x: 0.5, y: 64, z: -2.5 };
    const log: string[] = [];
    const d: LavaJobDeps = {
      blockAt: read,
      lavaNear: () => [first, ...pool],
      position: () => pos,
      goto: (g) => {
        if (g.type === 'block') pos = { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 };
        return Promise.resolve({ ok: true });
      },
      pour: (p) => {
        log.push(`pour ${k(p)}`);
        inv.set('water_bucket', 0);
        for (const c of [first, ...pool]) if (read(c).name === 'lava' && Math.abs(c.x - p.x) <= 4 && Math.abs(c.z - p.z) <= 4) cells.set(k(c), blockInfoOf('obsidian'));
        return Promise.resolve({ ok: true });
      },
      fill: () => {
        inv.set('water_bucket', 1);
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        log.push(`dig ${k(p)}`);
        cells.set(k(p), blockInfoOf('air'));
        inv.set('obsidian', (inv.get('obsidian') ?? 0) + 1);
        return Promise.resolve({ ok: true });
      },
      // the first pool's obsidian has flowing lava beside it (the rule the dig keeps), the second's none
      digRule: (p) => (p.x < 10 ? 'next_to_liquid' : undefined),
      collect: () => Promise.resolve(),
      count: (name) => inv.get(name) ?? 0,
      waitTicks: () => Promise.resolve(),
    };
    const end = await new LavaObsidianJob(d, 2).run(() => false);
    expect(log.filter((l) => l.startsWith('pour'))).toHaveLength(2);
    expect(end).toMatchObject({ got: 2, dug: 2 });
  });
});
