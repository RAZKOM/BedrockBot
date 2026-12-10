// Track B35 (decision 0171, docs/build.md "Tall builds"): the build is the ground. The planner's walks climb the
// build's own ladders (and vines) up and down and pass its doors (not iron) and fence gates at their level, so the
// storeys a ladder or a door joins are stands a walk gets to as soon as they are placed; and with `rise` (the
// `buildRise` setting) the column the bot stands on rises with a tall build, a block a layer, instead of a column of
// its own for each stand. Planned on a world with the game's own block shapes (build-b35-measure.ts).
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SETTING_DEFS } from '../../../src/config/settings.ts';
import { climbBody, digWayOut, doorWay, handOpens, reachableStands, wayOut } from '../../../src/skills/build/sim.ts';
import { key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { b35Line, fileSpec, GROUND, loadFixture, measureB35, setSite, ShapeWorld } from './build-b35-measure.ts';

const F = GROUND + 1;
const print = (line: string): void => {
  console.log(`[B35] ${line}`);
  if (process.env.B35_PRINT) appendFileSync(process.env.B35_PRINT, `${line}\n`);
};
const area = (min: Cell, max: Cell) => ({ min, max });

/** A stone pillar `h` high at (0, 0) with a ladder up its east side (x 1), from the ground to its top. */
function ladderPillar(h: number): ShapeWorld {
  const w = new ShapeWorld();
  for (let y = 0; y < h; y++) {
    w.set({ x: 0, y: F + y, z: 0 }, 'stone');
    w.set({ x: 1, y: F + y, z: 0 }, 'ladder', { facing_direction: 5 });
  }
  return w;
}

/** A room `side` x `side` with walls `h` high (stone bricks) and its door (an oak door unless `door` says) in the south wall. */
function doorRoom(side: number, h: number, door = 'wooden_door'): ShapeWorld {
  const w = new ShapeWorld();
  for (let x = 0; x < side; x++)
    for (let z = 0; z < side; z++) {
      if (x !== 0 && x !== side - 1 && z !== 0 && z !== side - 1) continue;
      for (let y = 0; y < h; y++) w.set({ x, y: F + y, z }, 'stone_bricks');
    }
  const d = Math.floor(side / 2);
  w.set({ x: d, y: F, z: side - 1 }, door, { upper_block_bit: false });
  w.set({ x: d, y: F + 1, z: side - 1 }, door, { upper_block_bit: true });
  return w;
}

/** A hollow room of cobblestone `side` x `side`, `h` high, a doorway 1 x 2 in the middle of its north wall. */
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

describe('Track B35: the planner walks the build\'s ladders and doors (decision 0171)', () => {
  it('a ladder: its cells are climbed (never stands), the step off its top joins the pillar\'s top', () => {
    const w = ladderPillar(6);
    const top = { x: 0, y: F + 6, z: 0 };
    expect(climbBody(w, { x: 1, y: F, z: 0 })).toBe(true);
    expect(climbBody(w, { x: 1, y: F + 5, z: 0 })).toBe(true);
    expect(climbBody(w, { x: 1, y: F + 6, z: 0 })).toBe(false); // over the top rung: air
    // up: from the ground beside it
    const up = reachableStands(w, area({ x: -4, y: F - 1, z: -4 }, { x: 5, y: F + 10, z: 4 }), { x: 3, y: F, z: 0 });
    expect(up.has(key(top))).toBe(true);
    expect(up.has(key({ x: 1, y: F + 3, z: 0 }))).toBe(true);
    // down: from the top (no stand on the area's faces: the bot's own feet only)
    const down = reachableStands(w, area({ x: -1, y: F - 1, z: -1 }, { x: 3, y: F + 10, z: 1 }), top);
    expect(down.has(key({ x: 2, y: F, z: 0 }))).toBe(true);
  });

  it('a ladder whose cell the build fills later is no way (the planner\'s blocked cells)', () => {
    const w = ladderPillar(6);
    const blocked = new Set([key({ x: 1, y: F + 3, z: 0 })]);
    const up = reachableStands(w, area({ x: -4, y: F - 1, z: -4 }, { x: 5, y: F + 10, z: 4 }), { x: 3, y: F, z: 0 }, { isBlocked: (p) => blocked.has(key(p)) });
    expect(up.has(key({ x: 0, y: F + 6, z: 0 }))).toBe(false);
  });

  it('the way out of a storey a ladder joins goes down the ladder (wayOut, digWayOut: nothing dug)', () => {
    const w = ladderPillar(8);
    const top = { x: 0, y: F + 8, z: 0 };
    const foot = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
    expect(wayOut(w, top, undefined, foot)).toBe(true);
    const dig = digWayOut(w, top, foot, () => 5);
    expect(dig?.digs).toEqual([]);
  });

  it('a door a hand opens is a way in and out at its level; an iron door is not', () => {
    expect(handOpens({ name: 'wooden_door', boxes: [] })).toBe(true);
    expect(handOpens({ name: 'spruce_door', boxes: [] })).toBe(true);
    expect(handOpens({ name: 'fence_gate', boxes: [] })).toBe(true);
    expect(handOpens({ name: 'iron_door', boxes: [] })).toBe(false);
    expect(handOpens({ name: 'oak_trapdoor', boxes: [] })).toBe(false);
    const box = area({ x: -4, y: F - 1, z: -4 }, { x: 11, y: F + 6, z: 12 });
    const inside = { x: 3, y: F, z: 3 };
    const oak = doorRoom(7, 4);
    expect(doorWay(oak, { x: 3, y: F, z: 6 })).toBe(true);
    expect(reachableStands(oak, box, { x: 3, y: F, z: 10 }).has(key(inside))).toBe(true);
    expect(wayOut(oak, inside, undefined, { minX: 0, maxX: 6, minZ: 0, maxZ: 6 })).toBe(true);
    const iron = doorRoom(7, 4, 'iron_door');
    expect(reachableStands(iron, box, { x: 3, y: F, z: 10 }).has(key(inside))).toBe(false);
  });

  it('the pagoda (a design with ladders between its storeys): every cell placed, no column outside', () => {
    const f = loadFixture('pagoda');
    const at = { x: 0, y: F, z: 0 };
    const w = new ShapeWorld();
    setSite(w, f, at);
    const m = measureB35(w, fileSpec(f.text, at, 'pagoda'), { x: -2, y: F, z: 9 });
    print(b35Line('pagoda', m));
    // before: 1 289 of 1 448, 159 skipped (`no stand in reach (no walk from where I stood gets to one)` and the cells on
    // them), 228 columns of 2 124 blocks, about 68 min at the Realm's rates; after: 1 448 of 1 448, 1 column of 1 block,
    // about 10 min
    expect(m.skipped).toBe(0);
    expect(m.columnBlocks).toBeLessThanOrEqual(6);
    expect(m.scaffoldLeft).toBe(0);
    expect(m.unreachable).toBe(0);
  }, 120_000);

  it('a keep shut by its own door: its upper floor\'s middle placed from inside', () => {
    // the keep of B33's e2e castle: its walls and its door up, the bot outside; its cobblestone floor (in the ground's
    // top layer) and its plank floor 6 up still to place
    const side = 14;
    const w = doorRoom(side, 10);
    const places = [];
    for (let x = 1; x < side - 1; x++)
      for (let z = 1; z < side - 1; z++) {
        w.set({ x, y: GROUND, z }, 'air');
        places.push({ pos: { x, y: GROUND, z }, name: 'cobblestone' }, { pos: { x, y: F + 6, z }, name: 'oak_planks' });
      }
    const m = measureB35(w, { kind: 'file', label: 'keep floors', places }, { x: 7, y: F, z: side + 3 });
    print(b35Line('keep floors', m));
    // before: 236 placed of 288, the ground floor's middle skipped, 36 `no stand in reach (no walk from where I stood gets
    // to one)` and 16 `no support`: the door shut the keep to the plan's walks
    expect(m.reasons['no stand in reach (no walk from where I stood gets to one)'] ?? 0).toBe(0);
    expect(m.skipped).toBe(0);
  }, 120_000);
});

describe('Track B35: the rising column (rise, the buildRise setting; decision 0171)', () => {
  it('buildRise ships off', () => {
    expect(SETTING_DEFS.buildRise.default).toBe(0);
  });

  it('a room 6 x 6 x 24: one column rises with it (with rise), a column a stand and the top skipped without', () => {
    const start = { x: 2, y: F, z: -4 };
    const on = measureB35(new ShapeWorld(), roomSpec(6, 24), start, { rise: 32 });
    print(b35Line('room 6x6x24 rise 32', on));
    expect(on.skipped).toBe(0);
    expect(on.columns).toBe(1);
    expect(on.columnBlocks).toBeLessThanOrEqual(24);
    expect(on.scaffoldLeft).toBe(0);
    const off = measureB35(new ShapeWorld(), roomSpec(6, 24), start);
    print(b35Line('room 6x6x24', off));
    expect(off.skipped).toBeGreaterThan(0);
    expect(off.columns).toBeGreaterThan(10);
  }, 120_000);

  it('a low build plans the same with rise (no column grows past what a layer needs)', () => {
    const start = { x: 2, y: F, z: -4 };
    const a = measureB35(new ShapeWorld(), roomSpec(6, 5), start);
    const b = measureB35(new ShapeWorld(), roomSpec(6, 5), start, { rise: 32 });
    expect(b.placed).toBe(a.placed);
    expect(b.columnBlocks).toBe(a.columnBlocks);
  }, 60_000);
});
