// Track B42 (docs/build.md "Deep pits and slab floors", decision 0171 addendum 6): a pit deeper than 16 is climbed out
// of (the column against its wall goes as deep as the bot carries blocks for), a clear that digs a pit keeps a stair of
// its own cells as it goes down and digs it on the way up, so the bot ends on the ground beside it; a floor of bottom
// slabs is a floor the bot stands on (its eye half a block up), a slab is never clicked on its own kind's half face (it
// would make a double slab), and the end check reads a slab's half and a double slab's second slab.
import { describe, expect, it } from 'vitest';
import { BuildJob, type JobDeps } from '../../../src/skills/build/job.ts';
import { planBuild, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import { canStand, eyeOf, halfFloor, inBody, keptStair, PIT_CLIMB, pitColumn, STAIR_KEEP, walkReach, type BlockLike } from '../../../src/skills/build/sim.ts';
import { key, type BuildBlock, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { b35Line, GROUND, measureB35, shapeOf, ShapeWorld } from './build-b35-measure.ts';
import { pitIn, pitRun } from './build-b41-measure.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld, type FakeClick } from './build-fakes.ts';

const DEEP_BOX = { min: { x: -30, y: FLOOR_Y - 60, z: -30 }, max: { x: 40, y: FLOOR_Y + 20, z: 40 } };
const OPTS = { scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf } as const;

describe('Track B42: a pit deeper than 16 is climbed out of', () => {
  it('pitColumn: a column of 39 blocks out of a pit 40 deep (B41: none past 16); PIT_CLIMB still bounds it when asked', () => {
    const w = new FlatWorld();
    pitIn(w, 6, 6, 40);
    const f = { x: 3, y: FLOOR_Y - 39, z: 3 };
    const col = pitColumn(w, f)!;
    expect(col.blocks.length).toBe(39);
    expect(col.rim.y).toBe(FLOOR_Y + 1);
    expect(pitColumn(w, f, undefined, PIT_CLIMB)).toBeUndefined();
  });

  for (const [name, wx, dz] of [
    ['pit 6 x 6', 6, 6],
    ['shaft 2 x 2', 2, 2],
  ] as const) {
    it(`the builder on the floor of a ${name}, 40 deep: out on a column of 39, the wall built, no scaffold left`, async () => {
      const w = new FlatWorld();
      pitIn(w, wx, dz, 40);
      const m = await pitRun(w, { x: Math.floor(wx / 2), y: FLOOR_Y - 39, z: Math.floor(dz / 2) }, 64, DEEP_BOX);
      // (B41: 0 of 4 placed, `walk: unreachable`: no column past 16 deep, no stair past 10)
      expect(m).toMatchObject({ state: 'done', placed: 4, skipped: 0, scaffoldLeft: 0, pitColumns: 1 });
      expect(m.feetEnd).not.toMatch(new RegExp(` ${FLOOR_Y - 39} `));
    }, 120_000);
  }

  it('40 deep with 20 blocks carried: the column is not started and the log says why', async () => {
    const w = new FlatWorld();
    pitIn(w, 6, 6, 40);
    const m = await pitRun(w, { x: 3, y: FLOOR_Y - 39, z: 3 }, 20, DEEP_BOX);
    expect(m.pitColumns).toBe(0);
    expect(m.log.join(' ')).toMatch(/the 39 scaffold blocks up its wall are more than the 20 carried/);
  }, 120_000);
});

/** A clear of the box `sx` x `sz`, `deep` deep under the ground (its top the grass layer), from the bot at `start`. */
function shaft(sx: number, sz: number, deep: number): BuildSpec {
  return { kind: 'clear', label: 'shaft', places: [], box: { min: { x: 0, y: FLOOR_Y - deep + 1, z: 0 }, max: { x: sx - 1, y: FLOOR_Y, z: sz - 1 } } };
}

/** The clear planned and run on FakeBot (walks by the reach proof), then the wall of 4 beside it built from where it left the bot. */
async function clearRun(w: FlatWorld, spec: BuildSpec, start: Cell): Promise<{ steps: Step[]; feet: Cell; air: number; cells: number; stairs: number; wall: number; dug: number; skipped: number }> {
  const plan = planBuild(w, spec, { start, ...OPTS });
  const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], DEEP_BOX) === true;
  const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 4 }), { x: start.x + 0.5, y: start.y, z: start.z + 0.5 }, { walks });
  const log = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };
  const r = new BuildRunner(plan, { ...bot.deps(), log });
  await r.run();
  const b = spec.box!;
  let air = 0;
  let cells = 0;
  for (let x = b.min.x; x <= b.max.x; x++) for (let y = b.min.y; y <= b.max.y; y++) for (let z = b.min.z; z <= b.max.z; z++) {
    cells++;
    if (w.name({ x, y, z }) === 'air') air++;
  }
  const feet = { x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) };
  // the wall on the ground 8 off the box (as pitRun's): a walk from where the clear left the bot
  const wall: BuildSpec = { kind: 'file', label: 'wall', places: [0, 1, 2, 3].map((x) => ({ pos: { x, y: FLOOR_Y + 1, z: b.max.z + 8 }, name: 'stone_bricks' })) };
  const wp = planBuild(w, wall, { start: feet, ...OPTS });
  const r2 = new BuildRunner(wp, { ...bot.deps(), log });
  await r2.run();
  return { steps: plan.steps, feet, air, cells, stairs: plan.steps.filter((s) => s.op === 'dig' && s.stair).length, wall: r2.stats.placed, dug: r.stats.dug ?? 0, skipped: r.stats.skipped.length };
}

describe('Track B42: a clear that digs a pit keeps a stair of its own cells and leaves by it', () => {
  for (const [name, sx, sz] of [
    ['3 x 3', 3, 3],
    ['2 x 2', 2, 2],
  ] as const) {
    it(`a shaft ${name}, 40 deep: dug whole, the bot ends on the ground beside it (B41: on its floor, the wall unreachable)`, async () => {
      const w = new FlatWorld();
      const m = await clearRun(w, shaft(sx, sz, 40), { x: -2, y: FLOOR_Y + 1, z: 1 });
      expect(m.air).toBe(m.cells);
      expect(m.skipped).toBe(0);
      expect(m.stairs).toBe(40);
      expect(m.feet.y).toBe(FLOOR_Y + 1);
      expect(m.wall).toBe(4);
    }, 120_000);
  }

  it('keptStair: one cell a level round the box, each a step up from the one under it, the top beside a stand outside', () => {
    const w = new FlatWorld();
    const box = shaft(3, 3, 12).box!;
    const s = keptStair(w, box, { x: -2, y: FLOOR_Y + 1, z: 1 })!;
    expect(s.steps.length).toBe(12);
    expect(s.steps.map((c) => c.y)).toEqual(Array.from({ length: 12 }, (_, i) => box.min.y + i));
    for (let i = 1; i < s.steps.length; i++) expect(Math.abs(s.steps[i]!.x - s.steps[i - 1]!.x) + Math.abs(s.steps[i]!.z - s.steps[i - 1]!.z)).toBe(1);
    const top = s.steps.at(-1)!;
    expect(Math.abs(s.out.x - top.x) + Math.abs(s.out.z - top.z)).toBe(1);
    expect(s.out.y).toBe(FLOOR_Y + 1);
    expect(canStand(w, s.out)).toBe(true);
  });

  it('no stair where none is needed or none fits: a box above the ground, a pit shallower than STAIR_KEEP, a shaft 2 x 1', () => {
    const w = new FlatWorld();
    for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) for (let y = FLOOR_Y + 1; y <= FLOOR_Y + 3; y++) w.set({ x, y, z }, 'cobblestone');
    expect(keptStair(w, { min: { x: 0, y: FLOOR_Y + 1, z: 0 }, max: { x: 4, y: FLOOR_Y + 3, z: 4 } }, { x: -2, y: FLOOR_Y + 1, z: 1 })).toBeUndefined();
    expect(keptStair(new FlatWorld(), shaft(3, 3, STAIR_KEEP - 1).box!, { x: -2, y: FLOOR_Y + 1, z: 1 })).toBeUndefined();
    expect(keptStair(new FlatWorld(), shaft(2, 1, 20).box!, { x: -2, y: FLOOR_Y + 1, z: 1 })).toBeUndefined();
  });

  it('a stair never stands on sand, gravel or by water: another turn of the ring; none when every turn meets one', () => {
    const w = new FlatWorld();
    w.set({ x: 0, y: FLOOR_Y - 5, z: 0 }, 'sand');
    w.set({ x: 2, y: FLOOR_Y - 3, z: 1 }, 'gravel');
    w.set({ x: 3, y: FLOOR_Y - 7, z: 2 }, 'water'); // (beside the ring's cell 2 -7 2, outside the box)
    const s = keptStair(w, shaft(3, 3, 10).box!, { x: -2, y: FLOOR_Y + 1, z: 1 })!;
    expect(s.steps.length).toBe(10);
    for (const c of s.steps) expect(key(c)).not.toMatch(new RegExp(`^(0,${FLOOR_Y - 5},0|2,${FLOOR_Y - 3},1|2,${FLOOR_Y - 7},2)$`));
    // a band of sand down one side of the ring, the whole of its depth: every turn meets it
    for (let y = FLOOR_Y - 9; y <= FLOOR_Y; y++) for (let x = 0; x < 3; x++) w.set({ x, y, z: 0 }, 'sand');
    expect(keptStair(w, shaft(3, 3, 10).box!, { x: -2, y: FLOOR_Y + 1, z: 1 })).toBeUndefined();
  });
});

/** A ShapeWorld the FakeBot can run on (its blocks with the game's shapes). */
class ShapeFlat extends ShapeWorld {
  name(p: Cell): string {
    return this.blockAt(p)!.name;
  }
}

/**
 * Track B42's slab house: 9 x 9, a floor of bottom slabs inside walls 4 high (a doorway), an upper floor of top slabs
 * with a hole over a stair of 4, walls 4 high again, a roof of double slabs. `floor` the ground floor's block (the
 * control: planks).
 */
function slabHouse(F: number, floor?: string): BuildSpec {
  const places: BuildBlock[] = [];
  for (let x = 0; x < 9; x++)
    for (let z = 0; z < 9; z++) {
      const edge = x === 0 || x === 8 || z === 0 || z === 8;
      for (let y = 0; y <= 8; y++) {
        const p = { x, y: F + y, z };
        if (y === 8) places.push({ pos: p, name: 'stone_brick_double_slab' });
        else if (edge) {
          if (!(z === 0 && x === 4 && y <= 1)) places.push({ pos: p, name: 'stone_bricks' });
        } else if (x === 1 && z === 3 + y && y <= 3) places.push({ pos: p, name: 'oak_stairs', states: { weirdo_direction: 2, upside_down_bit: false } });
        else if (y === 0) places.push({ pos: p, name: floor ?? 'oak_slab', ...(floor ? {} : { states: { 'minecraft:vertical_half': 'bottom' } }) });
        else if (y === 4 && !(x === 1 && z >= 3 && z <= 6)) places.push({ pos: p, name: 'oak_slab', states: { 'minecraft:vertical_half': 'top' } });
      }
    }
  return { kind: 'file', label: 'slab house', places };
}

describe('Track B42: a floor of bottom slabs is a floor the bot stands on', () => {
  it('halfFloor and the stand rules: feet half a block up on a bottom slab in their own cell, the eye with them, the head in the cell two up', () => {
    const w = new ShapeWorld();
    const F = GROUND + 1;
    w.set({ x: 0, y: F, z: 0 }, 'oak_slab', { 'minecraft:vertical_half': 'bottom' });
    const f = { x: 0, y: F, z: 0 };
    expect(halfFloor(w, f)).toBe(true);
    expect(canStand(w, f)).toBe(false); // (B9's rule for everything but the stands of a step)
    expect(canStand(w, f, { half: true })).toBe(true);
    expect(eyeOf(f, w).y - eyeOf(f).y).toBeCloseTo(0.5);
    expect(inBody(f, { x: 0, y: F + 2, z: 0 }, w)).toBe(true);
    expect(inBody(f, { x: 0, y: F + 2, z: 0 })).toBe(false);
    // (a top slab two up: the head passes under it; a full block there: no stand)
    w.set({ x: 0, y: F + 2, z: 0 }, 'oak_slab', { 'minecraft:vertical_half': 'top' });
    expect(canStand(w, f, { half: true })).toBe(true);
    w.set({ x: 0, y: F + 2, z: 0 }, 'stone');
    expect(canStand(w, f, { half: true })).toBe(false);
  });

  it('the slab house is built from stands on its slab floor as the same house on planks is: every walk of the plan exists (B41: the inside from the stair\'s steps alone, a walk to one no walk gets)', () => {
    const F = GROUND + 1;
    const at = { x: 4, y: F, z: -3 };
    const planks = measureB35(new ShapeWorld(), slabHouse(F, 'oak_planks'), at);
    const m = measureB35(new ShapeWorld(), slabHouse(F), at);
    console.log(`[B42] ${b35Line('slab house (unit)', m)}`);
    console.log(`[B42] ${b35Line('planks house (unit)', planks)}`);
    expect(planks).toMatchObject({ skipped: 0, columns: 0 });
    expect(m).toMatchObject({ placed: m.cells, skipped: 0, columns: 0, scaffoldLeft: 0, unreachable: 0 });
  }, 120_000);
});

describe('Track B42: a slab is never clicked on the half face of a slab of its kind', () => {
  // the server's rule: a slab clicked on the top of a bottom slab (or the bottom of a top slab) of its own kind makes it a
  // double slab, the cell beside stays empty
  const server: FakeClick = (p, o, _eye, item, here) => {
    if (o.merge) return here.name === item ? { name: item.replace(/_slab$/, '_double_slab') } : undefined;
    const high = o.face === 'down' || (o.face !== 'up' && (o.click?.y ?? 0.5) > 0.5);
    return item.endsWith('_slab') ? { name: item, states: { 'minecraft:vertical_half': high ? 'top' : 'bottom' } } : { name: item };
  };
  const mergeOf = (w: ShapeFlat, p: Cell, face: string | undefined, item: string): BlockLike | undefined => {
    const d: Record<string, [number, number, number]> = { up: [0, -1, 0], down: [0, 1, 0] };
    const v = face ? d[face] : undefined;
    if (!v) return undefined;
    const s = w.blockAt({ x: p.x + v[0], y: p.y + v[1], z: p.z + v[2] })!;
    const half = s.states?.['minecraft:vertical_half'];
    return s.name === item && ((face === 'up' && half === 'bottom') || (face === 'down' && half === 'top')) ? s : undefined;
  };

  it('a bottom slab over a bottom slab of its kind (a step of two): clicked on a side, never on the slab under it', async () => {
    const F = GROUND + 1;
    const w = new ShapeFlat();
    // a wall to click on beside the upper slab's cell, the lower slab already placed
    w.set({ x: 0, y: F, z: 0 }, 'oak_slab', { 'minecraft:vertical_half': 'bottom' });
    for (let y = F; y <= F + 2; y++) w.set({ x: 1, y, z: 0 }, 'stone');
    const spec: BuildSpec = { kind: 'file', label: 'step', places: [{ pos: { x: 0, y: F + 1, z: 0 }, name: 'oak_slab', states: { 'minecraft:vertical_half': 'bottom' } }] };
    const plan = planBuild(w, spec, { start: { x: -2, y: F, z: 0 }, ...OPTS });
    let merged = 0;
    const click: FakeClick = (p, o, eye, item, here) => {
      if (mergeOf(w, p, o.face, item)) {
        merged++;
        return undefined;
      }
      return server(p, o, eye, item, here);
    };
    const bot = new FakeBot(w, new FakeInventory({ oak_slab: 4 }), { x: -1.5, y: F, z: 0.5 }, { click });
    const r = new BuildRunner(plan, { ...bot.deps(), log: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } });
    await r.run();
    expect(merged).toBe(0);
    expect(w.blockAt({ x: 0, y: F + 1, z: 0 })).toMatchObject({ name: 'oak_slab', states: { 'minecraft:vertical_half': 'bottom' } });
    expect(w.blockAt({ x: 0, y: F, z: 0 })!.name).toBe('oak_slab');
  });
});

describe('Track B42: the end check reads a slab\'s half and a double slab\'s second slab', () => {
  const F = FLOOR_Y + 1;
  /** A job over `spec` marked done whole with the world as `w` holds it; the bot beside it with slabs to place. */
  function doneJob(w: FlatWorld, spec: BuildSpec) {
    const server: FakeClick = (_p, o, _eye, item, here) => {
      if (o.merge) return here.name === item ? { name: item.replace(/_slab$/, '_double_slab') } : undefined;
      const high = o.face === 'down' || (o.face !== 'up' && (o.click?.y ?? 0.5) > 0.5);
      return item.endsWith('_slab') ? { name: item, states: { 'minecraft:vertical_half': high ? 'top' : 'bottom' } } : { name: item };
    };
    const bot = new FakeBot(w, new FakeInventory({ oak_slab: 16, dirt: 64 }), { x: -1.5, y: F, z: 0.5 }, { click: server });
    const xs = spec.places.map((p) => p.pos.x);
    const box = { min: { x: Math.min(...xs), y: F, z: 0 }, max: { x: Math.max(...xs), y: F + 2, z: 0 } };
    const progress = new BuildProgress(undefined, { args: [], feet: { x: -2, y: F, z: 0 }, label: spec.label, kind: spec.kind, box, total: spec.places.length, fetch: false });
    for (const p of spec.places) progress.mark(p.pos);
    const lines: string[] = [];
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      progress,
      approach: () => Promise.resolve(true),
      log: { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: () => {}, debug: () => {} },
    };
    const { survey, left, leftovers } = BuildJob.survey(spec, w, progress);
    return { job: new BuildJob(spec, { x: -2, y: F, z: 0 }, deps, { max: 4096, survey, left, leftovers }), lines };
  }

  it('a double slab cell holding one slab (its second click cut off) and a top slab cell holding a bottom slab: placed again, not counted done', async () => {
    const w = new FlatWorld();
    const spec: BuildSpec = {
      kind: 'file',
      label: 'slabs',
      places: [
        { pos: { x: 0, y: F, z: 0 }, name: 'oak_double_slab' },
        { pos: { x: 1, y: F, z: 0 }, name: 'oak_double_slab' },
        { pos: { x: 2, y: F + 1, z: 0 }, name: 'oak_slab', states: { 'minecraft:vertical_half': 'top' } },
        { pos: { x: 3, y: F + 1, z: 0 }, name: 'oak_slab', states: { 'minecraft:vertical_half': 'top' } },
      ],
    };
    w.set({ x: 0, y: F, z: 0 }, 'oak_double_slab', { 'minecraft:vertical_half': 'bottom' });
    w.set({ x: 1, y: F, z: 0 }, 'oak_slab', { 'minecraft:vertical_half': 'bottom' }); // (one slab of two)
    w.set({ x: 2, y: F + 1, z: 0 }, 'oak_slab', { 'minecraft:vertical_half': 'top' });
    w.set({ x: 3, y: F + 1, z: 0 }, 'oak_slab', { 'minecraft:vertical_half': 'bottom' }); // (the wrong half)
    for (const x of [2, 3]) w.set({ x, y: F + 2, z: 0 }, 'stone'); // (a ceiling for the top slabs' click)
    const { job } = doneJob(w, spec);
    let end = await job.run();
    for (let i = 0; i < 6 && end.state === 'paused'; i++) end = await job.run();
    expect(end).toEqual({ state: 'done' });
    // (B41: both read done by their name: the single slab and the bottom slab left as they were)
    expect(w.blockAt({ x: 1, y: F, z: 0 })!.name).toBe('oak_double_slab');
    expect(w.blockAt({ x: 3, y: F + 1, z: 0 })).toMatchObject({ name: 'oak_slab', states: { 'minecraft:vertical_half': 'top' } });
    // (the cells around them as they were)
    expect(w.blockAt({ x: 0, y: F, z: 0 })!.name).toBe('oak_double_slab');
    expect(w.blockAt({ x: 2, y: F + 1, z: 0 })).toMatchObject({ name: 'oak_slab', states: { 'minecraft:vertical_half': 'top' } });
  }, 60_000);
});
