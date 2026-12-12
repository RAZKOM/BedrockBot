// Track B40 (docs/build.md "Nothing left out of reach", decision 0171 addendum 2): the builder's last reach gaps. A ring
// with no way into its inside (walls and no door) gets a doorway of its own while it is built with buildRise: two cells
// of its wall at the inside's floor are left open, the bot rises on one column inside, and the doorway is placed last
// from outside; a cell the body stands in is placed after a step aside, not skipped; a pit the bot cannot walk out of is
// climbed out of by steps cut into its side. Planned on a world with the game's own block shapes (build-b35-measure.ts).
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DOORWAY_LEFT, planBuild } from '../../../src/skills/build/plan.ts';
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import { pitCells, pitWayOut, walkReach } from '../../../src/skills/build/sim.ts';
import { key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';
import { castleAnswer } from '../../e2e/instant-castle.ts';
import { b35Line, fileSpec, GROUND, measureB35, shapeOf, ShapeWorld } from './build-b35-measure.ts';
import { columnStats } from './build-b39-measure.ts';

const RUN = process.env.B40_MEASURE === '1';
const ONLY = process.env.B40_ONLY ? new RegExp(process.env.B40_ONLY) : undefined;
const want = (n: string): boolean => !ONLY || ONLY.test(n);
const F = GROUND + 1;
const print = (line: string): void => {
  console.log(`[B40] ${line}`);
  if (process.env.B40_PRINT) appendFileSync(process.env.B40_PRINT, `${line}\n`);
};

/** A ring of stone bricks `side` x `side`, `h` high, with no way in (a roof over it with `roof`). */
export function ring(side: number, h: number, roof = false): BuildSpec {
  const places = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) if (x === 0 || x === side - 1 || z === 0 || z === side - 1 || (roof && y === h - 1)) places.push({ pos: { x, y: F + y, z }, name: 'stone_bricks' });
  return { kind: 'file', label: `ring ${side}x${side}x${h}${roof ? ' roofed' : ''}`, places };
}

/** A hollow room of cobblestone `side` x `side`, `h` high, a doorway 1 x 2 in the middle of its north wall (Track B35's). */
function roomSpec(side: number, h: number): BuildSpec {
  const places = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < side; x++)
      for (let z = 0; z < side; z++) {
        if (x !== 0 && x !== side - 1 && z !== 0 && z !== side - 1) continue;
        if (z === 0 && x === Math.floor(side / 2) && y < 2) continue;
        places.push({ pos: { x, y: F + y, z }, name: 'cobblestone' });
      }
  return { kind: 'file', label: `room ${side}x${side}x${h}`, places };
}

describe.skipIf(!RUN)('Track B40: the measure (B40_MEASURE=1)', () => {
  for (const [name, spec, rise] of [
    ['ring 6x6x18 rise 64', ring(6, 18), 64],
    ['ring 6x6x18', ring(6, 18), 0],
    ['ring 10x10x18 rise 64', ring(10, 18), 64],
    ['ring 6x6x18 roofed rise 64', ring(6, 18, true), 64],
    ['room 6x6x50 rise 64', roomSpec(6, 50), 64],
  ] as const) {
    it.skipIf(!want(name))(name, () => {
      const start = name.startsWith('room') ? { x: 2, y: F, z: -4 } : { x: -3, y: F, z: -3 };
      print(b35Line(name, measureB35(new ShapeWorld(), spec, start, rise ? { rise } : {})));
    }, 600_000);
  }
  for (const rise of [0, 16, 64]) {
    it.skipIf(!want(`castle ${rise}`))(`castle rise ${rise}`, () => {
      const w = new ShapeWorld();
      const a = castleAnswer() as { structure: { layers: string[][]; legend: Record<string, unknown> } };
      const text = JSON.stringify({ name: 'stone_castle', layers: a.structure.layers, legend: a.structure.legend });
      const at = { x: 0, y: F, z: 0 };
      const inBox = (c: Cell, x0: number, x1: number, z0: number, z1: number): boolean => c.x >= x0 && c.x <= x1 && c.z >= z0 && c.z <= z1;
      const part = (c: Cell): string => (inBox(c, 13, 30, 13, 30) ? 'keep' : [[2, 2], [41, 2], [2, 41], [41, 41]].some(([x, z]) => inBox(c, x! - 5, x! + 5, z! - 5, z! + 5)) ? 'towers' : 'walls');
      const cs = columnStats(part);
      print(b35Line(`castle rise ${rise}`, measureB35(w, fileSpec(text, at, 'stone_castle'), { x: 21, y: F, z: 48 }, { ...(rise ? { rise } : {}), onPlan: cs.onPlan })));
      print(`castle rise ${rise} columns: ${cs.line()}`);
    }, 3_600_000);
  }
  it.skipIf(!want('plan'))('the ring plan\'s first steps', () => {
    const plan = planBuild(new ShapeWorld(), ring(6, 18), { start: { x: -3, y: F, z: -3 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf, rise: 64 });
    print(`ring plan: ${plan.steps.length} steps, ${plan.skipped.length} skipped; pillars ${plan.steps.filter((s) => s.op === 'pillar').map((s) => (s.op === 'pillar' ? `${key(s.base)}+${s.height}` : '')).join(' ')}`);
  }, 120_000);
});

describe('Track B40: a ring with no way in rises on a column inside', () => {
  it('the 6 x 6 x 18 ring with buildRise 64: one or two columns, its doorway placed last from outside, nothing left', () => {
    // (B39: 9 columns of 85 blocks outside its walls; the Realm's 13 columns of 126 blocks before B39)
    const m = measureB35(new ShapeWorld(), ring(6, 18), { x: -3, y: F, z: -3 }, { rise: 64 });
    print(b35Line('ring 6x6x18 rise 64', m));
    expect(m).toMatchObject({ placed: 360, skipped: 0, unreachable: 0, scaffoldLeft: 0, wrongAtEnd: 0 });
    expect(m.columns).toBeLessThanOrEqual(2);
    expect(m.columnBlocks).toBeLessThanOrEqual(30);
    const plan = planBuild(new ShapeWorld(), ring(6, 18), { start: { x: -3, y: F, z: -3 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf, rise: 64 });
    const places = plan.steps.filter((s) => s.op === 'place');
    const last = places.slice(-2);
    // (the doorway: two cells of one wall at the inside's floor, the lower first, each from a stand outside the ring)
    expect(last.map((s) => s.pos.y)).toEqual([F, F + 1]);
    expect(key({ ...last[0]!.pos, y: 0 })).toBe(key({ ...last[1]!.pos, y: 0 }));
    const inside = (c: Cell): boolean => c.x >= 1 && c.x <= 4 && c.z >= 1 && c.z <= 4;
    for (const s of last) expect(s.op === 'place' && s.stand && !s.top && !inside(s.stand)).toBe(true);
    expect(plan.steps.filter((s) => s.op === 'pillar').every((s) => s.op === 'pillar' && inside(s.base))).toBe(true);
  }, 120_000);

  it('without buildRise (or with a roof that a column inside cannot leave) the ring is planned as before: no doorway', () => {
    const plan = planBuild(new ShapeWorld(), ring(6, 8), { start: { x: -3, y: F, z: -3 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    const places = plan.steps.filter((s) => s.op === 'place');
    expect(plan.skipped).toEqual([]);
    // (the last cells placed are the top layer's, as before)
    expect(places.slice(-2).every((s) => s.pos.y === F + 7)).toBe(true);
    expect(plan.skipped.filter((s) => s.reason === DOORWAY_LEFT)).toEqual([]);
  }, 120_000);

  it('a low ring (3 high) gets no doorway: ground stands reach its walls', () => {
    const plan = planBuild(new ShapeWorld(), ring(6, 3), { start: { x: -3, y: F, z: -3 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf, rise: 64 });
    expect(plan.skipped).toEqual([]);
    expect(plan.steps.filter((s) => s.op === 'pillar')).toEqual([]);
  });
});

describe('Track B40: a cell the body reaches into is placed after a step aside, never skipped', () => {
  it('a walk that ends off its cell\'s middle towards the wall: every cell of the wall placed, none `in_body`', async () => {
    // (B39's e2e: a cell skipped `in_body` after three clicks from the same stand, the body 0.3 off its cell's middle)
    const w = new FlatWorld();
    const y = FLOOR_Y + 1;
    const spec: BuildSpec = { kind: 'file', label: 'wall', places: [0, 1, 2, 3, 4].map((x) => ({ pos: { x, y, z: 0 }, name: 'stone_bricks' })) };
    // (planned from a stand beside the wall; the bot comes from farther off and its walk ends 0.35 towards the wall)
    const plan = planBuild(w, spec, { start: { x: 2, y, z: 1 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    expect(plan.skipped).toEqual([]);
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 64, dirt: 64 }), { x: 2.5, y, z: 10.5 }, { offCentre: { x: 0, z: -0.35 } });
    const r = new BuildRunner(plan, bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.skipped).toEqual([]);
    expect(r.stats.placed).toBe(5);
    for (const b of spec.places) expect(w.name(b.pos)).toBe('stone_bricks');
    expect(r.stats.asides).toBeGreaterThan(0);
    expect(bot.centred).toBeGreaterThan(0);
  });
});

/** A pit `side` x `side`, `deep` deep, dug into the flat world at x and z 0 (its floor's feet cell y FLOOR_Y - deep + 1). */
function pit(w: FlatWorld, side: number, deep: number): void {
  for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) for (let y = FLOOR_Y - deep + 1; y <= FLOOR_Y; y++) w.set({ x, y, z }, 'air');
}
const BOX = { min: { x: -30, y: FLOOR_Y - 12, z: -30 }, max: { x: 40, y: FLOOR_Y + 20, z: 40 } };

describe('Track B40: a pit the bot stands in is climbed out of by steps cut up its side', () => {
  it('pitWayOut: the steps out of pits 3 and 6 deep; none from flat ground or a pocket too large to be a pit', () => {
    for (const deep of [3, 6]) {
      const w = new FlatWorld();
      pit(w, 6, deep);
      const f = { x: 2, y: FLOOR_Y - deep + 1, z: 2 };
      expect(pitCells(w, f)?.size).toBe(36);
      const way = pitWayOut(w, f, () => 1)!;
      expect(way.digs.length).toBeGreaterThan(0);
      expect(way.digs.length).toBeLessThanOrEqual(2 * deep + 1);
      expect(way.path.at(-1)!.y).toBe(FLOOR_Y + 1);
      // (the digs made, a walk leaves the pit)
      for (const d of way.digs) w.set(d, 'air');
      expect(walkReach(w, f, [{ x: 2, y: FLOOR_Y + 1, z: 12 }], BOX)).toBe(true);
    }
    const flat = new FlatWorld();
    expect(pitWayOut(flat, { x: 0, y: FLOOR_Y + 1, z: 0 }, () => 1)).toBeUndefined();
    // (goals no higher than the pit: no steps)
    const w = new FlatWorld();
    pit(w, 6, 3);
    expect(pitWayOut(w, { x: 2, y: FLOOR_Y - 2, z: 2 }, () => 1, [{ x: 4, y: FLOOR_Y - 2, z: 4 }])).toBeUndefined();
  });

  it('the builder in a dry pit 3 deep with its wall on the ground above: steps cut, the wall built, no cell waits', async () => {
    // (DG3's bridge on the test server: pillars built from the floor of a dry gap 3 deep, the bot `stuck` down there)
    const w = new FlatWorld();
    pit(w, 6, 3);
    const y = FLOOR_Y + 1;
    const spec: BuildSpec = { kind: 'file', label: 'wall', places: [0, 1, 2, 3].map((x) => ({ pos: { x, y, z: 10 }, name: 'stone_bricks' })) };
    const plan = planBuild(w, spec, { start: { x: 2, y, z: 13 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    expect(plan.skipped).toEqual([]);
    const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], BOX) === true;
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 64, dirt: 64 }), { x: 2.5, y: FLOOR_Y - 2, z: 2.5 }, { walks });
    const r = new BuildRunner(plan, bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.skipped).toEqual([]);
    expect(r.stats.placed).toBe(4);
    for (const b of spec.places) expect(w.name(b.pos)).toBe('stone_bricks');
    expect(r.stats.pitOuts).toBe(1);
    expect(bot.digs).toBeGreaterThan(0);
  });
});
