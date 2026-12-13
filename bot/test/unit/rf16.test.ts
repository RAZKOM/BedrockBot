// Track RF16: Realm check round 16's small faults, each as a rule for any world:
//   - F6: under poison, a hurt the server gives another cause (a fall) is no poison tick: pve's damage line says the fall
//   - F7: a builder shut in at the floor of a pit under its own footprint takes the pit's way out first (the shut-in rule
//     dug a niche of 2 into the pit's wall before the pit's column took over)
//   - F8: the instant build's preview takes the reach the server shows (its answers to /testforblock), not the minimum
//     every server has (a castle previewed 77 s of walking, walked 13 s)
//   - the flee's goal: a home or shelter farther than FLEE_DEST_MAX is no goal (a flee ran for a home 3 800 blocks off for
//     60 s, once into a lake), and a leg away ends on land while there is land
//   - `!mend` never smelts the throwaway blocks below throwawayMin (it smelted the bot's 11 cobblestone)
//   - the plan notes `no doorway into the ring` only for a ring with no way in, not for a storey with its way up
// (the new exports are read off the modules, so on the base source each case fails for its own rule, not an import)
import { describe, expect, it } from 'vitest';
import { MobTracker, POISON_EFFECT } from '../../src/skills/combat/hostiles.ts';
import { BuildRunner } from '../../src/skills/build/runner.ts';
import { planBuild } from '../../src/skills/build/plan.ts';
import { walkReach } from '../../src/skills/build/sim.ts';
import type { BuildSpec, Cell } from '../../src/skills/build/types.ts';
import { goalTest, type GoalGrid } from '../../src/skills/nav/goals.ts';
import * as op from '../../src/skills/operator/operator.ts';
import type { Box } from '../../src/skills/mine/quarry.ts';
import * as keeper from '../../src/skills/survival/keeper.ts';
import * as pveMod from '../../src/tasks/pve.ts';
import { PveController } from '../../src/tasks/pve.ts';
import { chooseMendSource, mendOffers, type MendSourceState } from '../../src/tasks/process/mend.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { EntityInfo, Vec3 } from '../../src/world/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './skills/build-fakes.ts';
import { GROUND, shapeOf, ShapeWorld } from './skills/build-b35-measure.ts';
import { pitIn, PIT_BOX, storeysOf } from './skills/build-b41-measure.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './skills/pve-fakes.ts';

describe('F6: under poison, the server\'s cause first', () => {
  it('a fall under poison is the fall; a poison tick (magic) and a drop with no cause from the server are the poison', () => {
    const src = new FakeSource();
    let t = 1000;
    const ents = new Map<bigint, EntityInfo>([[7n, mob(7n, 'minecraft:witch', { x: 5, y: -60, z: 0 })]]);
    const tr = new MobTracker(src, { entities: () => ents, selfRuntimeId: () => 1n, selfPos: () => ({ x: 0, y: -60, z: 0 }), bodyCause: () => 'a fall of 3.4 blocks', poisonCause: () => true, now: () => t });
    const seen: { type?: string | undefined; cause?: string | undefined; note?: string | undefined }[] = [];
    tr.onHit((g: { type: string } | undefined, _d: number, cause: string | undefined, note?: string) => seen.push({ type: g?.type, cause, note }));
    src.emit('start_game', { entity_id: -100n });
    src.emit('set_health', { health: 20 });
    src.emit('mob_effect', { runtime_entity_id: 1n, event_id: 'add', effect_id: POISON_EFFECT, amplifier: 0, duration: 900 });
    // RC16: `took 0.2 damage (poison, 31 s left)` while the movement line had `(fall)`
    t += 1000;
    src.emit('entity_event', { runtime_entity_id: 1n, event_id: 'hurt_animation', data: 5 });
    src.emit('set_health', { health: 19.8 });
    // a tick of the poison: the server's `magic`
    t += 1000;
    src.emit('entity_event', { runtime_entity_id: 1n, event_id: 'hurt_animation', data: 14 });
    src.emit('set_health', { health: 19.4 });
    // no cause from the server: the poison as before
    t += 2000;
    src.emit('set_health', { health: 19 });
    expect(seen).toEqual([
      { type: undefined, cause: undefined, note: 'a fall of 3.4 blocks' },
      { type: undefined, cause: 'poison', note: undefined },
      { type: undefined, cause: 'poison', note: undefined },
    ]);
  });
});

describe('F7: shut in at the floor of a pit under the footprint, the pit\'s way first', () => {
  it('a pit 3 x 3, 10 deep, beside the wall it builds: out by the column, no niche dug into its wall', async () => {
    const w = new FlatWorld();
    pitIn(w, 3, 3, 10);
    const y = FLOOR_Y + 1;
    // a wall of 4 on the ground along the pit's north side: the pit lies in its footprint grown by 3 (the shut-in rule's)
    const spec: BuildSpec = { kind: 'file', label: 'wall', places: [0, 1, 2, 3].map((x) => ({ pos: { x, y, z: -1 }, name: 'stone_bricks' })) };
    const plan = planBuild(w, spec, { start: { x: 5, y, z: -3 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], PIT_BOX) === true;
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 64, dirt: 64 }), { x: 1.5, y: FLOOR_Y - 9, z: 1.5 }, { walks });
    const logged: string[] = [];
    const log = { info: (m: string) => void logged.push(m), warn: (m: string) => void logged.push(`WARN ${m}`), debug: () => {}, error: (m: string) => void logged.push(`ERR ${m}`) };
    const r = new BuildRunner(plan, { ...bot.deps(), log });
    expect((await r.run()).state).toBe('done');
    expect(r.stats.placed).toBe(4);
    // (before: `shut in at 1 -59 1 (unreachable): digging 4 blocks to get out (...)`, then the column)
    expect(logged.filter((l) => /shut in at .*digging/.test(l))).toEqual([]);
    expect(r.stats.pitColumns).toBe(1);
    expect(r.scaffoldsOut()).toBe(0);
    // the pit's walls whole: nothing of the world dug but the column's own blocks
    for (let yy = FLOOR_Y - 9; yy <= FLOOR_Y; yy++) for (const [x, z] of [[-1, 0], [-1, 1], [-1, 2], [3, 0], [3, 1], [3, 2], [0, 3], [1, 3], [2, 3], [0, -1], [1, -1], [2, -1]] as const) expect(w.name({ x, y: yy, z })).not.toBe('air');
  }, 120_000);
});

describe('F8: the preview takes the reach the server shows', () => {
  const opx = op as unknown as {
    serverReach?: (a: readonly { d2: number; ok: boolean }[]) => number;
    reachProbes?: (boxes: readonly Box[], self: Vec3, known: readonly { d2: number; ok: boolean }[], most?: number) => Vec3[];
    chunkD2?: (p: { x: number; z: number }, self: { x: number; z: number }) => number;
  };
  const box = (x0: number, z0: number, x1: number, z1: number): Box => ({ min: { x: x0, y: 64, z: z0 }, max: { x: x1, y: 80, z: z1 } });

  it('serverReach: the farthest taken nearer than every refusal, never under the minimum (the Realm: 17 taken, 18 refused)', () => {
    expect(opx.serverReach!([])).toBe(op.COMMAND_REACH_CHUNKS);
    expect(opx.serverReach!([{ d2: 17, ok: true }, { d2: 18, ok: false }, { d2: 20, ok: false }])).toBeCloseTo(Math.sqrt(17), 9);
    // a taken corner past a refused one (another player's chunks) is not the bot's reach
    expect(opx.serverReach!([{ d2: 25, ok: true }, { d2: 18, ok: false }, { d2: 17, ok: true }])).toBeCloseTo(Math.sqrt(17), 9);
    expect(opx.serverReach!([{ d2: 25, ok: false }])).toBe(op.COMMAND_REACH_CHUNKS);
  });

  it('reachProbes: one corner a chunk distance past what is known, the nearest first, at most 3', () => {
    const self = { x: 8, y: 64, z: 8 }; // chunk 0 0
    const boxes = [box(0, 64, 15, 79), box(0, 80, 15, 95), box(64, 64, 79, 79)]; // chunk z 4 and 5; chunk 4 4
    const asked = opx.reachProbes!(boxes, self, []);
    expect(asked.map((p) => opx.chunkD2!(p, self))).toEqual([25, 32]);
    expect(opx.reachProbes!(boxes, self, [{ d2: 25, ok: false }])).toEqual([]);
    expect(opx.reachProbes!(boxes, self, [{ d2: 25, ok: true }]).map((p) => opx.chunkD2!(p, self))).toEqual([32]);
  });

  it('a part 4.1 chunks off the place the walk ends: with the server\'s 17, no walk back to it (before: 23 s more of walking)', async () => {
    // the castle's case: the bot east of the site, a strip on its west side at a chunk distance of sqrt(17)
    const whole = box(0, 0, 63, 79);
    const at = { x: 65.5, z: 40.5 }; // chunk 4 2
    const west = box(0, 48, 14, 52); // chunks x 0, z 3: (4^2 + 1^2) = 17
    expect(op.boxInReach(west, at)).toBe(false);
    expect(await op.walkBlocks([west], whole, at)).toBeGreaterThan(0);
    const walkReachOf = op.walkBlocks as unknown as (b: readonly Box[], w: Box, f: { x: number; z: number }, leg: undefined, reach: number) => Promise<number>;
    expect(await walkReachOf([west], whole, at, undefined, Math.sqrt(17))).toBe(0);
    expect(await walkReachOf([west], whole, at, undefined, op.COMMAND_REACH_CHUNKS)).toBeGreaterThan(0);
  });
});

describe("the flee's goal: near, and on land", () => {
  const setup = (home: Vec3 | undefined, shelter?: Vec3) => {
    const src = new FakeSource();
    const loop = new FakeLoop();
    const inventory = new Inventory(() => null, () => 1n);
    const pve = new PveController({ source: src, world: { entities: new Map(), inventory, self: { runtimeId: 1n, health: 20 } }, loop, skills: Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) }), home: () => home, shelter: () => shelter, inactive: () => false, options: { guard: { on: true, radius: 16 } } });
    return { pve, me: loop.pos };
  };

  it('a home 3 800 blocks off is no flight\'s goal; one 150 off is; a shelter near before a home far', () => {
    const max = (pveMod as unknown as { FLEE_DEST_MAX?: number }).FLEE_DEST_MAX;
    expect(max).toBeGreaterThanOrEqual(150);
    expect(max).toBeLessThan(400);
    const far = setup({ x: 3800, y: 64, z: 0 });
    expect(far.pve.fleeTarget(far.me)).toBeUndefined();
    far.pve.dispose();
    const near = setup({ x: Math.floor(near0().x) + 150, y: 64, z: 0 });
    expect(near.pve.fleeTarget(near.me)?.kind).toBe('home');
    near.pve.dispose();
    const both = setup({ x: 3800, y: 64, z: 0 }, { x: Math.floor(near0().x) + 40, y: 64, z: Math.floor(near0().z) });
    expect(both.pve.fleeTarget(both.me)?.kind).toBe('shelter');
    both.pve.dispose();
  });
  const near0 = (): Vec3 => new FakeLoop().pos;

  it('a runAway leg with `dry` ends on no cell of water; without it, water as before', () => {
    // water at x >= 10, land below
    const grid: GoalGrid = { cls: (x) => ({ liquid: x >= 10 ? 'water' : undefined }) as never, skyTop: () => 0 };
    const goal = { type: 'runAway' as const, from: { x: 0, y: 0, z: 0 }, r: 8 };
    expect(goalTest(goal, grid).done(12, 0, 0, 0)).toBe(true);
    expect(goalTest({ ...goal, dry: true }, grid).done(12, 0, 0, 0)).toBe(false);
    expect(goalTest({ ...goal, dry: true }, grid).done(0, 0, 9, 0)).toBe(true);
  });
});

describe('`!mend` keeps the throwaway blocks', () => {
  const base = (o: Partial<MendSourceState> = {}): MendSourceState => ({ points: 200, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 64, home: new Map(), tried: new Set(), ...o });

  it('RC16: 11 cobblestone and 16 dirt carried, throwawayMin 16: no smelt of the cobblestone (before: `smelt cobblestone 11`)', () => {
    const s = base({ carried: new Map([['cobblestone', 11], ['dirt', 16]]) });
    expect(chooseMendSource(s)).not.toMatchObject({ kind: 'smelt', item: 'cobblestone' });
    expect(mendOffers(s).filter((x) => x.kind === 'smelt')).toEqual([]);
  });

  it('only what of a kind is over the minimum: 40 cobblestone, 24 to the furnace at most; raw iron as before', () => {
    const s = base({ carried: new Map([['cobblestone', 40], ['raw_iron', 5]]), throwawayMin: 16 });
    const offers = mendOffers(s).filter((x) => x.kind === 'smelt');
    expect(offers.map((x) => (x.step as { item: string; n: number }).item).sort()).toEqual(['cobblestone', 'raw_iron']);
    expect(offers.find((x) => (x.step as { item: string }).item === 'cobblestone')!.step).toMatchObject({ n: 24 });
    const spare = (keeper as unknown as { throwawaySpare?: (c: ReadonlyMap<string, number>, min: number) => Map<string, number> }).throwawaySpare!;
    expect([...spare(new Map([['cobblestone', 20], ['dirt', 5], ['raw_iron', 3]]), 16)]).toEqual([['cobblestone', 4], ['raw_iron', 3]]);
  });
});

describe('the plan\'s doorway note: a true ring only', () => {
  it('two storeys with buildRise: the upper storey has its way up, no `no doorway` note (before: logged for it)', () => {
    const plan = planBuild(new ShapeWorld(), storeysOf(11, 'stone_bricks'), { start: { x: 5, y: GROUND + 1, z: 14 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf, rise: 64 });
    expect((plan.notes ?? []).filter((n) => n.includes('no doorway into the ring'))).toEqual([]);
  }, 120_000);
});
