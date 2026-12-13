// Track RF15: Realm check round 15's faults, each as a rule for any world:
//   - F1: an instant build's preview counts its walks to the parts along the way: to the places the walk goes to, planned
//     by the navigator over the known world, else round the build's ring (the castle's preview said 30 s of walking by
//     the straight lines, the bot walked 79 s round it)
//   - F2: the builder's short walk to a stand across its own build (the ladder foot inside a house from outside its wall)
//     has the way round the build in its bound (its first plan ended `none` and the walk of any length found the way
//     through the door 0.1 s later)
//   - F3: pve's damage line names a mob only when the server's cause of the hurt is a mob's (a fall beside a skeleton was
//     `probably skeleton, ranged`, a suffocation in a floor `probably drowned, ranged`)
// (the new exports are read off the modules, so on the base source each case fails for its own rule, not an import)
import { describe, expect, it } from 'vitest';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import { BuildRunner } from '../../src/skills/build/runner.ts';
import { planBuild } from '../../src/skills/build/plan.ts';
import type { BuildBlock, BuildSpec, Cell } from '../../src/skills/build/types.ts';
import type { ProbeNav } from '../../src/skills/home/reach.ts';
import { DEFAULT_COSTS, findPath, NavGrid } from '../../src/skills/nav/index.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import * as nearway from '../../src/skills/nav/nearway.ts';
import { cutParts, stageOrder } from '../../src/skills/operator/instant.ts';
import * as op from '../../src/skills/operator/operator.ts';
import type { Box } from '../../src/skills/mine/quarry.ts';
import type { GotoOptions } from '../../src/skills/types.ts';
import type { EntityInfo } from '../../src/world/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './skills/build-fakes.ts';
import { flatGen } from './skills/genworld.ts';
import { FakeSource, mob } from './skills/pve-fakes.ts';

type Leg = (at: { x: number; z: number; y?: number }, stands: readonly { x: number; z: number }[], inside: boolean) => Promise<{ to: { x: number; z: number; y?: number }; blocks: number } | undefined>;
const opx = op as unknown as {
  detourBlocks?: (whole: Box, a: { x: number; z: number }, b: { x: number; z: number }) => number;
  probeLeg?: (nav: ProbeNav, whole: Box) => Leg;
  UNPLANNED_DETOUR?: number;
  walkBlocks: (boxes: readonly Box[], whole: Box, from: { x: number; z: number; y?: number }, leg?: Leg) => number | Promise<number>;
};
const nwx = nearway as unknown as { nearWayRound?: (from: { x: number; y: number; z: number }, to: { x: number; y: number; z: number }, foot: { minX: number; maxX: number; minZ: number; maxZ: number } | undefined) => number };
const boxOf = (x0: number, z0: number, x1: number, z1: number, y0 = 64, y1 = 114): Box => ({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } });

describe('F1: the preview counts the walks to the parts along the way, round the build', () => {
  it('the way round the build: the straight line when it passes the ring by or starts on it, else round its corners', () => {
    expect(opx.detourBlocks).toBeTypeOf('function');
    const whole = boxOf(0, 0, 9, 9);
    // the ring: x -1 .. 11, z -1 .. 11 (a block out of the footprint's columns)
    expect(opx.detourBlocks!(whole, { x: -3.5, z: -3.5 }, { x: 13.5, z: -3.5 })).toBeCloseTo(17, 6); // passes it by
    expect(opx.detourBlocks!(whole, { x: -3.5, z: 5 }, { x: 13.5, z: 5 })).toBeCloseTo(6.5 + 12 + 6.5, 6); // across: round two corners
    expect(opx.detourBlocks!(whole, { x: 5, z: 5 }, { x: 13.5, z: 5 })).toBeCloseTo(8.5, 6); // from the site: as it lies
  });

  it("RC15's castle: within a quarter of the 79 s walked (the straight lines said 30 s)", async () => {
    // the castle file at 2300 64 3033 (60 x 51 x 78, 20 parts), each part's planned box as the run saved it, the bot at
    // 2327 3030 when it previewed; the run walked 311 blocks in about 79 s (legs 82.9, 62.8 and 54.9 between fights)
    const whole = boxOf(2300, 3033, 2359, 3110);
    const saved: Record<number, [number, number, number, number]> = {
      4: [2300, 3083, 2314, 3087],
      6: [2323, 3096, 2329, 3110],
      7: [2315, 3081, 2329, 3095],
      8: [2320, 3065, 2329, 3080],
      9: [2328, 3049, 2329, 3064],
      10: [2323, 3033, 2329, 3048],
      11: [2330, 3033, 2344, 3048],
      12: [2330, 3049, 2344, 3064],
      13: [2330, 3065, 2344, 3080],
      14: [2330, 3081, 2344, 3095],
      15: [2330, 3096, 2344, 3110],
      16: [2345, 3096, 2359, 3109],
      17: [2345, 3081, 2358, 3095],
      18: [2345, 3065, 2359, 3080],
      19: [2345, 3049, 2359, 3064],
      20: [2345, 3034, 2359, 3048],
    };
    const order = stageOrder(cutParts(whole)).flatMap(([i, k]) => (k === 0 && saved[i + 1] ? [boxOf(...saved[i + 1]!)] : []));
    expect(order).toHaveLength(16);
    const from = { x: 2327.5, z: 3030.5 };
    // RF14's rule (the straight line to the nearest place beside the part) as a leg: about 30 s, as the preview said
    const straight: Leg = (at, stands) => {
      const s = [...stands].sort((a, b) => Math.hypot(a.x - at.x, a.z - at.z) - Math.hypot(b.x - at.x, b.z - at.z))[0]!;
      return Promise.resolve({ to: s, blocks: Math.hypot(s.x - at.x, s.z - at.z) });
    };
    expect((await opx.walkBlocks(order, whole, from, straight)) / op.WALK_BLOCKS_PER_S).toBeLessThan(31);
    // (Track RF18, F2: the job then walked to the nearest place beside each part; it now walks to where the most parts
    // after it are in reach (walkGoals), so RC15's run is the walk with no parts after it known: `ahead` false)
    const wb = opx.walkBlocks as unknown as (b: readonly Box[], w: Box, f: { x: number; z: number }, leg: undefined, reach: undefined, legs: undefined, ahead: boolean) => Promise<number>;
    const s = (await wb(order, whole, from, undefined, undefined, undefined, false)) / op.WALK_BLOCKS_PER_S;
    expect(s).toBeGreaterThan(79 * 0.75);
    expect(s).toBeLessThan(79 * 1.25);
  });

  describe('a walk planned by the navigator over the known world', () => {
    const F = -60;
    // a build 16 x 136 (x 0..15, z 0..135) on flat ground; the bot north of it, its last part at the south end
    const whole = boxOf(0, 0, 15, 135, F, F + 5);
    const part = boxOf(0, 120, 15, 135, F, F + 5);
    const navOf = (grid: NavGrid): ProbeNav => ({ grid, planOptions: () => ({}) });
    const world = (wall: boolean) => {
      const w = flatGen({ x: -64, y: -64, z: -32 }, { x: 160, y: 24, z: 208 });
      // a stone wall across the site and round it at z 60 (x -55 .. 75): the way goes round its end
      if (wall) w.fill({ x: -55, y: F, z: 60 }, { x: 75, y: F + 2, z: 60 }, 'stone');
      return w;
    };

    it('goes round the build to a place beside it (never across the site), as far as the ground makes it', async () => {
      expect(opx.probeLeg).toBeTypeOf('function');
      const from = { x: 8.5, y: F, z: -3.5 };
      const flat = opx.probeLeg!(navOf(new NavGrid(world(false))), whole);
      const stands = op.nearStands(part, whole, from).map((c) => ({ x: c.x + 0.5, z: c.z + 0.5 }));
      const a = await flat(from, stands, false);
      expect(a).toBeDefined();
      // ended on one of the places, off the build's ring, after about the way round the ring
      expect(stands.some((s) => s.x === a!.to.x && s.z === a!.to.z)).toBe(true);
      const t = a!.to;
      expect(t.x > -1 && t.x < 17 && t.z > -1 && t.z < 137).toBe(false);
      const round = opx.detourBlocks!(whole, from, a!.to);
      expect(a!.blocks).toBeGreaterThan(round * 0.95);
      expect(a!.blocks).toBeLessThan(round * 1.15);
      // a wall across the way: the walk goes round its end, and the estimate with it
      const walled = await opx.probeLeg!(navOf(new NavGrid(world(true))), whole)(from, stands, false);
      expect(walled!.blocks).toBeGreaterThan(a!.blocks + 30);
      // (Track RF17, F2: walkBlocks prices only what is built before the walk: nothing before the first part)
      const first = await (opx.probeLeg!(navOf(new NavGrid(world(true))), whole) as unknown as (...a: unknown[]) => Promise<{ blocks: number }>)(from, stands, false, []);
      expect(await opx.walkBlocks([part], whole, from, opx.probeLeg!(navOf(new NavGrid(world(true))), whole))).toBeCloseTo(first.blocks, 6);
    });
  });
});

describe("F2: the builder's short walk to a stand across its own build has the way round it in its bound", () => {
  // RC15's storeys house in small: floor at the ground's level (x 0..10, z 0..10), walls 3 high, its door in the north
  // wall at x 5; the bot just outside the south wall, the stand (the ladder foot) inside by that wall
  const F = FLOOR_Y + 1; // (the feet on the ground of both fake worlds: -60)
  const house = (put: (p: Cell, name: string) => void): void => {
    for (let x = 0; x <= 10; x++)
      for (let z = 0; z <= 10; z++) {
        put({ x, y: F, z }, 'stone_bricks');
        const wall = x === 0 || x === 10 || z === 0 || z === 10;
        if (!wall) continue;
        for (let y = F + 1; y <= F + 3; y++) if (!(x === 5 && z === 0 && y <= F + 2)) put({ x, y, z }, 'stone_bricks');
      }
  };
  const foot = { minX: 0, maxX: 10, minZ: 0, maxZ: 10 };

  it('the first plan finds the way in by the door on the far side (before: none within the bound, 0.1 s before the long walk found it)', () => {
    expect(nwx.nearWayRound).toBeTypeOf('function');
    const w = flatGen();
    house((p, n) => w.put(p.x, p.y, p.z, n));
    const grid = new NavGrid(w);
    const from = { x: 1.67, y: F, z: 11.5 };
    const stand = { x: 1, y: F + 1, z: 9 };
    const centre = { x: 1.5, y: F + 1, z: 9.5 };
    const goal: NavGoal = { type: 'block', p: stand };
    const W = DEFAULT_COSTS.walk;
    const start = { x: 1, y: F, z: 11 };
    // the near bound alone: 24 blocks, and the way in is longer
    expect(nearway.nearWay(from, centre)).toBe(24);
    expect(findPath(grid, start, goal, { maxCost: nearway.nearWay(from, centre) * W }).status).toBe('none');
    const any = findPath(grid, start, goal);
    expect(any.status).toBe('found');
    // with the way round the house in the bound: found, the same way
    const bound = nwx.nearWayRound!(from, centre, foot);
    expect(bound).toBe(24 + 11 + 11);
    const r = findPath(grid, start, goal, { maxCost: bound * W });
    expect(r.status).toBe('found');
    expect(r.path.length).toBe(any.path.length);
    // a walk that passes the build by keeps the near bound
    expect(nwx.nearWayRound!({ x: 14.5, y: F, z: 11.5 }, { x: 14.5, y: F, z: 14.5 }, foot)).toBe(nearway.nearWay({ x: 14.5, y: F, z: 11.5 }, { x: 14.5, y: F, z: 14.5 }));
    expect(nwx.nearWayRound!(from, centre, undefined)).toBe(24);
  });

  it('the runner: the walk to the stand inside from outside is bounded round the house, and its first walk gets there', async () => {
    const w = new FlatWorld();
    const places: BuildBlock[] = [];
    house((p, n) => {
      places.push({ pos: p, name: n });
      w.set(p, n);
    });
    // the one cell left to place: in the middle of the house (only a stand inside reaches it)
    const target = { x: 5, y: F + 1, z: 5 };
    places.push({ pos: target, name: 'stone_bricks' });
    const spec: BuildSpec = { kind: 'file', label: 'house', places };
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 4 }), { x: 2.5, y: F, z: 11.5 });
    const d = bot.deps();
    const inside = (c: Cell): boolean => c.x >= 1 && c.x <= 9 && c.z >= 1 && c.z <= 9;
    const bounds: (number | undefined)[] = [];
    const r = new BuildRunner(planBuild(w, spec, { start: { x: 2, y: F, z: 11 }, scaffold: false, maxColumn: 6 }), {
      ...d,
      goto: (g: NavGoal, o?: GotoOptions) => {
        const goals = (g.type === 'any' ? g.goals : [g]).flatMap((x) => (x.type === 'block' ? [x.p] : []));
        const out = !inside({ x: Math.floor(bot.feet.x), y: 0, z: Math.floor(bot.feet.z) });
        // the navigator: from outside, the way in by the north door is 31 to 34 blocks (RC15)
        if (out && goals.some(inside)) bounds.push(o?.maxWay);
        if (out && o?.maxWay !== undefined && o.maxWay < 34) return Promise.resolve({ ok: false, reason: 'unreachable' });
        const use = goals.some(inside) ? goals.filter(inside) : goals;
        return d.goto({ type: 'any', goals: use.map((p) => ({ type: 'block' as const, p })) }, o);
      },
    });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(w.name(target)).toBe('stone_bricks');
    expect(bounds.length).toBeGreaterThan(0);
    expect(bounds[0]).toBeGreaterThanOrEqual(34);
    expect(r.stats.boundedFails ?? 0).toBe(0);
  });
});

describe("F3: pve's damage line names a mob only when the server's cause of the hurt is a mob's", () => {
  it('a fall and a suffocation are no mob\'s, an arrow is the skeleton\'s; with no cause from the server the guess as before', () => {
    const src = new FakeSource();
    let t = 1000;
    let body: string | undefined;
    // a skeleton 12 blocks off (the `ranged` rule) and a drowned 18 off
    const ents = new Map<bigint, EntityInfo>([
      [75902n, mob(75902n, 'minecraft:skeleton', { x: 12, y: -60, z: 0 })],
      [30342n, mob(30342n, 'minecraft:drowned', { x: 0, y: -60, z: 18 })],
    ]);
    const tr = new MobTracker(src, { entities: () => ents, selfRuntimeId: () => 1n, selfPos: () => ({ x: 0, y: -60, z: 0 }), bodyCause: () => body, now: () => t });
    const seen: { type?: string | undefined; note?: string | undefined; server?: string | undefined }[] = [];
    // (the fifth argument, the server's cause, is new: on the base source it is undefined)
    tr.onHit((g: { type: string } | undefined, _d: number, _c: unknown, note?: string, server?: string) => seen.push({ type: g?.type, note, server }));
    src.emit('start_game', { entity_id: -100n });
    src.emit('set_health', { health: 20 });
    // a fall (data 5): the hurt event comes before the health in the same batch; no mob, the fall's height from the body
    body = 'a fall of 6.9 blocks';
    src.emit('entity_event', { runtime_entity_id: 1n, event_id: 'hurt_animation', data: 5 });
    src.emit('set_health', { health: 18.9 });
    // suffocation (data 4) in a floor: no mob, the server's word
    t += 2000;
    body = 'no mob in reach, the cause not seen';
    src.emit('entity_event', { runtime_entity_id: 1n, event_id: 'hurt_animation', data: 4 });
    src.emit('set_health', { health: 18.2 });
    // an arrow (data 3): the skeleton is named, with the cause
    t += 2000;
    src.emit('entity_event', { runtime_entity_id: 1n, event_id: 'hurt_animation', data: 3 });
    src.emit('set_health', { health: 17.9 });
    // no event from the server (or one too old): the guess as before
    t += 2000;
    src.emit('set_health', { health: 17.5 });
    expect(seen).toEqual([
      { type: undefined, note: 'a fall of 6.9 blocks', server: 'fall' },
      { type: undefined, note: 'suffocation', server: 'suffocation' },
      { type: 'minecraft:skeleton', note: undefined, server: 'projectile' },
      { type: 'minecraft:skeleton', note: undefined, server: undefined },
    ]);
    // the fall and the suffocation never made the skeleton one that hit the bot (guard: `a skeleton ... hit me in the last 10 s`)
    expect(tr.hitAt.get(75902n)).toBe(7000);
    // the cause is only looked at: the movement log's health line still takes it
    src.emit('entity_event', { runtime_entity_id: 1n, event_id: 'hurt_animation', data: 4 });
    src.emit('set_health', { health: 17 });
    expect(tr.takeSelfHurt()).toBe('suffocation');
  });
});
