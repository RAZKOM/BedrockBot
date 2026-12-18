// Track B41: the offline measure's builds and pits (build-b41.test.ts, B41_MEASURE=1). Rings whose wall has no plain
// block with a stand on both sides at the inside's floor (glass, sand, a floor inside, a slope, a plinth), storeys
// whose floor has no fit hatch (a glass floor, a room hung in the air), and pits the bot stands in (deeper than 6, a
// narrow shaft, sides of sand that may not be dug).
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import { planBuild } from '../../../src/skills/build/plan.ts';
import { walkReach } from '../../../src/skills/build/sim.ts';
import { key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { GROUND, shapeOf, ShapeWorld } from './build-b35-measure.ts';
import { FakeBot, FakeInventory, FLOOR_Y, type FlatWorld } from './build-fakes.ts';

const F = GROUND + 1;

/**
 * A ring `side` x `side` of `name` up to `top` (F + top - 1), with no way in. `floor`: the inside floored that many
 * blocks high (the walls stand on the floor's edge: a tower with a floor, a ring on a plinth). `ground`: the ground's
 * top under each column (a slope), the walls rising from it.
 */
export function ringOf(name: string, side: number, top: number, o: { floor?: number; ground?: (x: number, z: number) => number } = {}): BuildSpec {
  const places = [];
  const fl = o.floor ?? 0;
  for (let x = 0; x < side; x++)
    for (let z = 0; z < side; z++) {
      const wall = x === 0 || x === side - 1 || z === 0 || z === side - 1;
      const g = o.ground ? o.ground(x, z) : GROUND;
      for (let y = g + 1; y < F + top; y++) {
        if (wall || y < F + fl) places.push({ pos: { x, y, z }, name });
      }
    }
  return { kind: 'file', label: `${name} ring ${side}x${side}x${top}`, places };
}

/** The ground of a slope: a block higher for each block along x and along z, from (lo, lo) up to `max` higher. */
export const slopeGround = (lo: number, max: number) => (x: number, z: number): number => GROUND + Math.max(0, Math.min(max, x + z - 2 * lo));

/** A ShapeWorld whose ground follows `ground` over the box -r..r+side (dirt under, grass on top). */
export function slopeWorld(ground: (x: number, z: number) => number, lo: number, hi: number): ShapeWorld {
  const w = new ShapeWorld();
  for (let x = lo; x <= hi; x++)
    for (let z = lo; z <= hi; z++) {
      const g = ground(x, z);
      for (let y = GROUND + 1; y <= g; y++) w.set({ x, y, z }, y === g ? 'grass_block' : 'dirt');
    }
  return w;
}

/**
 * Two storeys `side` x `side` (Track B39's): a floor, walls 4 high, a floor, walls 4 high, a roof, a doorway into the
 * ground storey, no way between the storeys; the middle floor of `mid` (glass: no hatch that drops itself).
 */
export function storeysOf(side: number, mid: string): BuildSpec {
  const places = [];
  for (let y = 0; y <= 10; y++)
    for (let x = 0; x < side; x++)
      for (let z = 0; z < side; z++) {
        const floor = y === 0 || y === 5 || y === 10;
        if (!floor && x !== 0 && x !== side - 1 && z !== 0 && z !== side - 1) continue;
        if (z === side - 1 && x === Math.floor(side / 2) && (y === 1 || y === 2)) continue;
        places.push({ pos: { x, y: F + y, z }, name: y === 5 ? mid : 'stone_bricks' });
      }
  return { kind: 'file', label: `two storeys ${side}x${side} (${mid} floor)`, places };
}

/**
 * A room `side` x `side` hung under a roof: four corner pillars from the ground to the roof, the room's floor `high` over
 * the ground between them, its walls 4 high, the roof; nothing under the floor but the pillars (no wall runs down to the
 * ground beside any cell of the floor that a stand of the room is over).
 */
export function hungRoom(side: number, high: number): BuildSpec {
  const places = [];
  const corner = (x: number, z: number): boolean => (x === 0 || x === side - 1) && (z === 0 || z === side - 1);
  for (let y = 0; y <= high + 5; y++)
    for (let x = 0; x < side; x++)
      for (let z = 0; z < side; z++) {
        const edge = x === 0 || x === side - 1 || z === 0 || z === side - 1;
        const room = y === high || y === high + 5 || (y > high && edge);
        if (room || (y < high && corner(x, z))) places.push({ pos: { x, y: F + y, z }, name: 'stone_bricks' });
      }
  return { kind: 'file', label: `room ${side}x${side} hung ${high} up under a roof`, places };
}

/** A pit `side` x `side` (`w` cells along x, `d` along z), `deep` deep at x and z 0; its sides of `sides` (a band 4 wide round it) when given. */
export function pitIn(w: FlatWorld, wx: number, dz: number, deep: number, sides?: string): void {
  if (sides) for (let x = -4; x < wx + 4; x++) for (let z = -4; z < dz + 4; z++) for (let y = FLOOR_Y - deep + 1; y <= FLOOR_Y; y++) w.set({ x, y, z }, sides);
  for (let x = 0; x < wx; x++) for (let z = 0; z < dz; z++) for (let y = FLOOR_Y - deep + 1; y <= FLOOR_Y; y++) w.set({ x, y, z }, 'air');
}

export const PIT_BOX = { min: { x: -30, y: FLOOR_Y - 30, z: -30 }, max: { x: 40, y: FLOOR_Y + 20, z: 40 } };

export interface PitRun {
  state: string;
  placed: number;
  skipped: number;
  reasons: string[];
  pitOuts: number;
  pitColumns: number;
  escapes: number;
  digs: number;
  places: number;
  scaffoldLeft: number;
  /** blocks of the world (not the build's, not scaffold) that differ at the end, outside the pit's own cells */
  feetEnd: string;
  log: string[];
}

/**
 * The builder in the pit (feet on its floor at `f`), a wall of 4 stone bricks on the ground 10 off its side to build: a
 * run of BuildRunner on FakeBot, walks by the reach proof (sim.ts walkReach) within `box`, as Track B40's case.
 */
export async function pitRun(w: FlatWorld, f: Cell, scaffold = 64, box = PIT_BOX): Promise<PitRun> {
  const y = FLOOR_Y + 1;
  const spec: BuildSpec = { kind: 'file', label: 'wall', places: [0, 1, 2, 3].map((x) => ({ pos: { x, y, z: 14 }, name: 'stone_bricks' })) };
  const plan = planBuild(w, spec, { start: { x: 1, y, z: 17 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
  const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], box) === true;
  const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 64, dirt: scaffold }), { x: f.x + 0.5, y: f.y, z: f.z + 0.5 }, { walks });
  const logged: string[] = [];
  const log = { info: (m: string) => void logged.push(m), warn: (m: string) => void logged.push(`WARN ${m}`), debug: () => {}, error: (m: string) => void logged.push(`ERR ${m}`) };
  const r = new BuildRunner(plan, { ...bot.deps(), log });
  const end = await r.run();
  return {
    state: end.state,
    placed: r.stats.placed,
    skipped: r.stats.skipped.length,
    reasons: r.stats.skipped.slice(0, 3).map((s) => `${key(s.pos)} ${s.reason}`),
    pitOuts: r.stats.pitOuts ?? 0,
    pitColumns: r.stats.pitColumns ?? 0,
    escapes: r.stats.escapes ?? 0,
    digs: bot.digs,
    places: bot.places,
    scaffoldLeft: r.scaffoldsOut(),
    feetEnd: `${Math.floor(bot.feet.x)} ${Math.floor(bot.feet.y + 1e-3)} ${Math.floor(bot.feet.z)}`,
    log: logged.filter((l) => /pit|shut in|climb|cut off|column/.test(l)).slice(0, 8),
  };
}

export function pitLine(name: string, m: PitRun): string {
  return `${name}: ${m.state}, ${m.placed} placed, ${m.skipped} skipped${m.reasons.length ? ` [${m.reasons.join('; ')}]` : ''}; ${m.pitOuts} pit way-outs, ${m.pitColumns} pit columns, ${m.escapes} dig-outs, ${m.digs} digs, ${m.places} places, ${m.scaffoldLeft} scaffold left; feet at the end ${m.feetEnd}${m.log.length ? ` | ${m.log.join(' | ')}` : ''}`;
}
