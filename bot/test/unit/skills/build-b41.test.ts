// Track B41 (docs/build.md "The last ring and pit gaps", decision 0171 addendum 4): a ring whose wall has no plain
// block with a stand on both sides at the inside's floor still gets a doorway (a cell of the wall one up the slope, a
// step of scaffold outside, a sand or glass cell placed last from outside); a storey whose floor has no fit hatch still
// gets a way up (a block that drops nothing dug and one more of it placed, a ladder hung on scaffold of its own); a pit
// deeper than 6 or with sides the bot may not dig is still climbed out of (a longer stair cut up its side, a column of
// scaffold in two cells, each block dug from the next one up). Planned on a world with the game's own block shapes.
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { planBuild } from '../../../src/skills/build/plan.ts';
import { PIT_CLIMB, PIT_DIGS, pitColumn, pitWayOut } from '../../../src/skills/build/sim.ts';
import { key } from '../../../src/skills/build/types.ts';
import { b35Line, GROUND, measureB35, shapeOf, ShapeWorld } from './build-b35-measure.ts';
import { hungRoom, pitIn, pitLine, pitRun, ringOf, slopeGround, slopeWorld, storeysOf } from './build-b41-measure.ts';
import { FLOOR_Y, FlatWorld } from './build-fakes.ts';

const RUN = process.env.B41_MEASURE === '1';
const ONLY = process.env.B41_ONLY ? new RegExp(process.env.B41_ONLY) : undefined;
const want = (n: string): boolean => !ONLY || ONLY.test(n);
const F = GROUND + 1;
const print = (line: string): void => {
  console.log(`[B41] ${line}`);
  if (process.env.B41_PRINT) appendFileSync(process.env.B41_PRINT, `${line}\n`);
};

describe.skipIf(!RUN)('Track B41: the measure (B41_MEASURE=1)', () => {
  const start = { x: -3, y: F, z: -3 };
  for (const [name, mk, rise] of [
    ['stone ring 6x6x18 rise 64', () => ({ w: new ShapeWorld(), spec: ringOf('stone_bricks', 6, 18) }), 64],
    ['glass ring 6x6x18 rise 64', () => ({ w: new ShapeWorld(), spec: ringOf('glass', 6, 18) }), 64],
    ['sand ring 6x6x18 rise 64', () => ({ w: new ShapeWorld(), spec: ringOf('sand', 6, 18) }), 64],
    ['floored ring 6x6x18 rise 64', () => ({ w: new ShapeWorld(), spec: ringOf('stone_bricks', 6, 18, { floor: 1 }) }), 64],
    ['plinth ring 6x6x18 rise 64', () => ({ w: new ShapeWorld(), spec: ringOf('stone_bricks', 6, 18, { floor: 2 }) }), 64],
    ['slope ring 6x6x18 rise 64', () => ({ w: slopeWorld(slopeGround(0, 10), -12, 18), spec: ringOf('stone_bricks', 6, 18, { ground: slopeGround(0, 10) }) }), 64],
    ['glass ring 6x6x18 no rise', () => ({ w: new ShapeWorld(), spec: ringOf('glass', 6, 18) }), 0],
  ] as const) {
    it.skipIf(!want(name))(name, () => {
      const { w, spec } = mk();
      print(b35Line(name, measureB35(w, spec, start, rise ? { rise } : {})));
    }, 600_000);
  }
  for (const [name, spec, at] of [
    ['two storeys 11x11 stone floor', storeysOf(11, 'stone_bricks'), { x: 5, y: F, z: 14 }],
    ['two storeys 11x11 glass floor', storeysOf(11, 'glass'), { x: 5, y: F, z: 14 }],
    ['room 11x11 hung 5 up', hungRoom(11, 5), { x: 5, y: F, z: 14 }],
  ] as const) {
    it.skipIf(!want(name))(name, () => {
      print(b35Line(name, measureB35(new ShapeWorld(), spec, at)));
    }, 600_000);
  }
  for (const [name, wx, dz, deep, sides] of [
    ['pit 6x6 3 deep', 6, 6, 3, undefined],
    ['pit 6x6 6 deep', 6, 6, 6, undefined],
    ['pit 6x6 10 deep', 6, 6, 10, undefined],
    ['shaft 2x2 10 deep', 2, 2, 10, undefined],
    ['pit 6x6 4 deep in sand', 6, 6, 4, 'sand'],
    ['pit 6x6 8 deep in sand', 6, 6, 8, 'sand'],
  ] as const) {
    it.skipIf(!want(name))(name, async () => {
      const w = new FlatWorld();
      pitIn(w, wx, dz, deep, sides);
      print(pitLine(name, await pitRun(w, { x: Math.floor(wx / 2), y: FLOOR_Y - deep + 1, z: Math.floor(dz / 2) })));
    }, 120_000);
  }
});

const RISE = { scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf, rise: 64 } as const;
const AT = { x: -3, y: F, z: -3 };

describe('Track B41: a ring whose wall has no doorway at its inside\'s floor still gets one', () => {
  for (const [name, mk, cols] of [
    // (B40: 3 columns of 43 blocks outside each; the doorway's cells were sand, or no stand outside was level with the floor)
    ['sand', () => ({ w: new ShapeWorld(), spec: ringOf('sand', 6, 18) }), 2],
    ['floored', () => ({ w: new ShapeWorld(), spec: ringOf('stone_bricks', 6, 18, { floor: 1 }) }), 1],
    ['plinth', () => ({ w: new ShapeWorld(), spec: ringOf('stone_bricks', 6, 18, { floor: 2 }) }), 1],
    // (B40: 2 columns of 22 blocks: the slope's ground beside the wall is a block lower or higher than the inside's floor)
    ['slope', () => ({ w: slopeWorld(slopeGround(0, 10), -12, 18), spec: ringOf('stone_bricks', 6, 18, { ground: slopeGround(0, 10) }) }), 1],
  ] as const) {
    it(`the ${name} ring 6 x 6 x 18 with buildRise 64: a doorway, every cell placed, nothing left, at most ${cols} column${cols === 1 ? '' : 's'}`, () => {
      const { w, spec } = mk();
      const m = measureB35(w, spec, AT, { rise: 64 });
      print(b35Line(`${name} ring (unit)`, m));
      expect(m).toMatchObject({ placed: spec.places.length, skipped: 0, unreachable: 0, scaffoldLeft: 0, wrongAtEnd: 0 });
      expect(m.columns).toBeLessThanOrEqual(cols);
      const { w: w2, spec: s2 } = mk();
      const plan = planBuild(w2, s2, { start: AT, ...RISE });
      expect(plan.notes ?? []).toEqual([]);
    }, 120_000);
  }

  it('a ring whose lower wall is of stairs set facing (no cell of it can wait open) is built from columns outside, and the plan says why', () => {
    const spec = ringOf('stone_bricks', 6, 18);
    for (const p of spec.places) if (p.pos.y < F + 4) Object.assign(p, { name: 'stone_brick_stairs', states: { weirdo_direction: 0, upside_down_bit: false } });
    const plan = planBuild(new ShapeWorld(), spec, { start: AT, ...RISE });
    expect(plan.skipped).toEqual([]);
    expect(plan.notes?.join(' ')).toMatch(/^no doorway into the ring round -?\d+ -?\d+ -?\d+ \(no cell of its wall can wait open: its blocks have states or two cells\): built from columns outside$/);
  }, 120_000);

  it('the stone ring keeps B40\'s doorway: two cells at the inside\'s floor, no step, no note', () => {
    const plan = planBuild(new ShapeWorld(), ringOf('stone_bricks', 6, 18), { start: AT, ...RISE });
    expect(plan.notes).toBeUndefined();
    expect(plan.steps.filter((s) => s.op === 'scaffold')).toEqual([]);
    expect(plan.steps.filter((s) => s.op === 'place').slice(-2).map((s) => s.pos.y)).toEqual([F, F + 1]);
  }, 120_000);
});

describe('Track B41: a storey with no plain floor block beside a wall still gets a way up', () => {
  it('two storeys with a glass floor between them: a glass hatch dug and placed again (one more glass), every cell placed', () => {
    // (B39/B40: 672 of 681, 9 skipped `no stand in reach` and `no support`: glass drops nothing, so no hatch)
    const spec = storeysOf(11, 'glass');
    const m = measureB35(new ShapeWorld(), spec, { x: 5, y: F, z: 14 });
    print(b35Line('two storeys glass floor (unit)', m));
    expect(m).toMatchObject({ placed: 681, skipped: 0, scaffoldLeft: 0, wrongAtEnd: 0, ways: 1 });
    const plan = planBuild(new ShapeWorld(), spec, { start: { x: 5, y: F, z: 14 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    const glass = spec.places.filter((p) => p.name === 'glass').length;
    expect(plan.materials.glass).toBe(glass + 1);
  }, 120_000);

  it('a stone floor still takes B39\'s way (a hatch that drops itself, nothing more of it)', () => {
    const plan = planBuild(new ShapeWorld(), storeysOf(11, 'stone_bricks'), { start: { x: 5, y: F, z: 14 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    expect(plan.materials.stone_bricks).toBe(681);
    expect(plan.steps.filter((s) => s.op === 'dig' && s.way).length).toBeGreaterThan(0);
  }, 120_000);

  it('a room hung on corner pillars 5 over the ground: its ladders hang on scaffold of their own, dug at the end', () => {
    const spec = hungRoom(11, 5);
    const m = measureB35(new ShapeWorld(), spec, { x: 5, y: F, z: 14 });
    print(b35Line('room hung 5 up (unit)', m));
    expect(m).toMatchObject({ placed: spec.places.length, skipped: 0, scaffoldLeft: 0, wrongAtEnd: 0 });
    expect(m.ways).toBeGreaterThan(0);
  }, 120_000);
});

describe('Track B41: a pit deeper than 6, or whose sides may not be dug, is climbed out of', () => {
  it('pitColumn: two cells against the wall, a block a level by turns up to a step under the rim', () => {
    const w = new FlatWorld();
    pitIn(w, 6, 6, 8, 'sand');
    const f = { x: 3, y: FLOOR_Y - 7, z: 3 };
    const col = pitColumn(w, f)!;
    expect(col.blocks.length).toBe(7);
    expect(col.blocks.map((b) => b.y)).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => f.y + i));
    // (by turns in the two cells)
    for (let i = 0; i < 7; i++) expect(key({ ...col.blocks[i]!, y: 0 })).toBe(key({ ...(i % 2 === 0 ? col.b : col.a), y: 0 }));
    expect(col.rim.y).toBe(FLOOR_Y + 1);
    expect(Math.abs(col.rim.x - col.blocks[6]!.x) + Math.abs(col.rim.z - col.blocks[6]!.z)).toBe(1);
    // (none on flat ground, none past the `max` asked: PIT_CLIMB; Track B42: by default any depth, build-b42.test.ts)
    expect(pitColumn(new FlatWorld(), { x: 0, y: FLOOR_Y + 1, z: 0 })).toBeUndefined();
    const deep = new FlatWorld();
    pitIn(deep, 6, 6, 20);
    expect(pitColumn(deep, { x: 3, y: FLOOR_Y - 19, z: 3 }, undefined, PIT_CLIMB)).toBeUndefined();
  });

  it('pitWayOut: the steps up a side 10 high (24 digs; B40 stopped at 16)', () => {
    const w = new FlatWorld();
    pitIn(w, 6, 6, 10);
    const way = pitWayOut(w, { x: 3, y: FLOOR_Y - 9, z: 3 }, () => 1)!;
    expect(way.digs.length).toBeGreaterThan(16);
    expect(way.digs.length).toBeLessThanOrEqual(PIT_DIGS);
    expect(way.path.at(-1)!.y).toBe(FLOOR_Y + 1);
  });

  for (const [name, wx, dz, deep, sides, n, cols] of [
    // (B40: 0 of 4 placed, `walk: unreachable`: the steps up a side over 6 high were more than 16 digs)
    // (now the column: 9 blocks placed and dug against 24 digs of steps)
    ['pit 6 x 6, 10 deep', 6, 6, 10, undefined, 64, 1],
    ['shaft 2 x 2, 10 deep', 2, 2, 10, undefined, 64, 1],
    // (with too few scaffold blocks for the column: the steps, 24 digs, B40's 16 at most)
    ['pit 6 x 6, 10 deep, 4 scaffold blocks', 6, 6, 10, undefined, 4, 0],
    // (B40: 0 of 4 placed: a dig under sand is refused, so no steps)
    ['pit 6 x 6, 4 deep in sand', 6, 6, 4, 'sand', 64, 1],
    ['pit 6 x 6, 8 deep in sand', 6, 6, 8, 'sand', 64, 1],
  ] as const) {
    it(`the builder on the floor of a ${name}: out, the wall built, no scaffold left`, async () => {
      const w = new FlatWorld();
      pitIn(w, wx, dz, deep, sides);
      const m = await pitRun(w, { x: Math.floor(wx / 2), y: FLOOR_Y - deep + 1, z: Math.floor(dz / 2) }, n);
      print(pitLine(`${name} (unit)`, m));
      expect(m).toMatchObject({ state: 'done', placed: 4, skipped: 0, scaffoldLeft: 0, pitColumns: cols, pitOuts: 1 - cols });
      // (a side of sand is never dug)
      if (sides) for (let y = FLOOR_Y - deep + 1; y <= FLOOR_Y; y++) expect(w.name({ x: -1, y, z: 2 })).toBe('sand');
    }, 120_000);
  }

  it('too few scaffold blocks for the column: it says so and is not started', async () => {
    const w = new FlatWorld();
    pitIn(w, 6, 6, 8, 'sand');
    const m = await pitRun(w, { x: 3, y: FLOOR_Y - 7, z: 3 }, 3);
    expect(m.pitColumns).toBe(0);
    expect(m.log.join(' ')).toMatch(/the 7 scaffold blocks up its wall are more than the 3 carried/);
  }, 120_000);
});
