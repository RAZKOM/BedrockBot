// Track B14 (decision 0140, docs/build.md "Water"): the water of a structure file, pure over cells so the unit tests
// need no server. Measured on BDS 1.26 (e2e build-measure-b14):
//
//   pour     a water bucket clicked on a face of a full block puts a source (`water`, liquid_depth 0) into the cell at
//            that face, into a cell of flowing water too; the bucket is empty afterwards;
//   take     the empty bucket clicked on a source takes it: the bucket is full, the cell flows or is empty;
//   infinite a cell with two sources beside it (the same level, any two of its four sides) over a block or a source
//            becomes a source by itself within 2 s, and comes back when its water is taken; a source with one source
//            beside it does not come back;
//   bubbles  a source over soul sand or magma is a `bubble_column` within 4 ticks (drag_down false / true); the empty
//            bucket takes it like a source.
//
// So a pool is not poured cell by cell: the planner pours the cells that make the most others fill by themselves
// (pourOrder), and the bot fills its bucket again from a source of the build that comes back (comesBack). In a file,
// a source is `water` with liquid_depth 0 (Java: `water[level=0]`); any other depth, and Bedrock's `flowing_water`, is
// water on its way and no cell of the build (states.ts placementOf `flow`).
import { key, type Cell } from './types.ts';

/** A block as the water rules read it. */
export interface WaterBlock {
  name: string;
  states?: Readonly<Record<string, unknown>> | undefined;
  boxes?: readonly unknown[];
}

/** A water source or what the game makes of one (a bubble column). */
export function isSource(b: WaterBlock | undefined): boolean {
  if (!b) return false;
  if (b.name === 'bubble_column') return true;
  return (b.name === 'water' || b.name === 'flowing_water') && Number(b.states?.liquid_depth ?? 0) === 0;
}

/** Any water (a source or flowing). */
export function isWaterBlock(b: WaterBlock | undefined): boolean {
  return !!b && (b.name === 'water' || b.name === 'flowing_water' || b.name === 'bubble_column');
}

export const SIDES4: readonly Cell[] = [
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];
const side = (c: Cell, d: Cell): Cell => ({ x: c.x + d.x, y: c.y, z: c.z + d.z });

/** The most buckets a build's water asks for when no source of it comes back (each is filled at the world's water). */
export const WATER_BUCKETS_MAX = 4;

/**
 * The buckets the water cells `cells` (the sources a build wants) ask for: two when a source of them comes back (a
 * cell with two of them beside it: the bot pours those two, the cell fills, and from then on it takes from there), else
 * one a cell up to WATER_BUCKETS_MAX (every one is filled at the nearest water of the world).
 */
export function bucketsFor(cells: readonly Cell[]): number {
  if (cells.length === 0) return 0;
  const set = new Set(cells.map(key));
  const infinite = cells.some((c) => SIDES4.filter((d) => set.has(key(side(c, d)))).length >= 2);
  return Math.min(cells.length, infinite ? 2 : WATER_BUCKETS_MAX);
}

/**
 * The cells of `want` (keys) that become sources by themselves once the cells of `src` (keys) are: a wanted cell with
 * two sources beside it over a floor (`floor(c)`: the cell under `c` is a block, or a source), then the cells those
 * fill in turn. `src` is not changed; the cells come in the order they fill.
 */
export function fillsBySelf(want: ReadonlyMap<string, Cell>, src: ReadonlySet<string>, floor: (c: Cell) => boolean): Cell[] {
  const got = new Set(src);
  const out: Cell[] = [];
  // from the cells beside a source outwards (a pool of thousands of cells is not scanned again for each one)
  const queue: Cell[] = [];
  const queued = new Set<string>();
  const push = (c: Cell): void => {
    const k = key(c);
    if (!want.has(k) || got.has(k) || queued.has(k)) return;
    queued.add(k);
    queue.push(c);
  };
  for (const k of src) {
    const [x, y, z] = k.split(',').map(Number) as [number, number, number];
    for (const d of SIDES4) push(side({ x, y, z }, d));
  }
  // (the queue grows as cells fill: the loop sees the cells pushed while it runs)
  for (const c of queue) {
    const k = key(c);
    queued.delete(k);
    if (got.has(k)) continue;
    if (SIDES4.filter((d) => got.has(key(side(c, d)))).length < 2 || !floor(c)) continue;
    got.add(k);
    out.push(c);
    for (const d of SIDES4) push(side(c, d));
  }
  return out;
}

/**
 * A source of the world the bot can take with the bucket and have again: one with two sources beside it over a block or
 * a source (the game fills it again).
 */
export function comesBack(blockAt: (c: Cell) => WaterBlock | undefined, c: Cell): boolean {
  if (!isSource(blockAt(c))) return false;
  if (SIDES4.filter((d) => isSource(blockAt(side(c, d)))).length < 2) return false;
  const under = blockAt({ x: c.x, y: c.y - 1, z: c.z });
  return isSource(under) || (!!under && (under.boxes?.length ?? 0) > 0);
}
