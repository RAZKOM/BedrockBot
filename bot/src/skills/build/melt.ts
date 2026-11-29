// Track B17 (decision 0146, docs/build.md "Layered blocks"): snow layers melt. The game melts a snow layer on a random
// tick where the block light is over MELT_LIGHT; a builder cannot stop that without changing the world's rules, which
// the bot never does. So a build places its snow layers in its last stretch, reads them once more before `done` and
// tops up what melted (job.ts addMelted, at most MELT_ROUNDS rounds: a cell by a strong light melts again, and the
// build must end), and says how many of its snow cells stand in such light (they will melt again).
//
// The server sends no light, so the block light at a cell is estimated from the blocks round it: every light source
// (the block data's emitLight: a froglight 15, an end rod 14, a campfire 15, a torch 14) within reach, its light
// falling by at least 1 a block and by the filter of each block it passes (filterLight: 15 for an opaque block, which
// stops it). Sky light is never counted (it does not melt snow), nor a source's state (an unlit campfire counts as lit:
// the estimate errs towards `it melts`).
import { blockData } from '../../data/blockData.ts';
import type { BlockLike } from './sim.ts';
import { blockId, key, type Cell } from './types.ts';

/** A snow layer melts where the block light is over this (the game's rule: 12 or more). */
export const MELT_LIGHT = 11;
/** Rounds of topping up melted snow cells a build makes before `done`, at most. */
export const MELT_ROUNDS = 2;
/** The strongest block light (a source of 15). */
const MAX_EMIT = 15;

/** The block kinds a light melts: snow layers (not snow blocks or ice: docs/build.md "Layered blocks"). */
export function melts(b: string | { name: string }): boolean {
  return blockId(typeof b === 'string' ? b : b.name) === 'snow_layer';
}

let table: Map<string, { emit: number; filter: number }> | undefined;

/** A block's light (emitLight) and how much light it takes (filterLight, 15 = opaque), from the block data. */
export function lightOf(name: string): { emit: number; filter: number } | undefined {
  if (!table) {
    table = new Map();
    for (const b of blockData<{ blocksArray: { name: string; emitLight?: number; filterLight?: number }[] }>().blocksArray) table.set(b.name, { emit: b.emitLight ?? 0, filter: b.filterLight ?? 0 });
  }
  return table.get(blockId(name));
}

const SIDES: readonly Cell[] = [
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 1, z: 0 },
  { x: 0, y: -1, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];

const fullCube = (b: BlockLike): boolean => b.boxes.some((x) => (x[0] ?? 1) <= 0.001 && (x[1] ?? 1) <= 0.001 && (x[2] ?? 1) <= 0.001 && (x[3] ?? 0) >= 0.999 && (x[4] ?? 0) >= 0.999 && (x[5] ?? 0) >= 0.999);

/** What a block takes off the light passing into it: its filter, at least 1 (15: none passes; unloaded: none). */
function cost(b: BlockLike | undefined): number {
  if (!b) return MAX_EMIT;
  const l = lightOf(b.name);
  if (l) return Math.max(1, l.filter);
  return fullCube(b) ? MAX_EMIT : 1; // (a block the data does not know: opaque when it is a full cube)
}

/**
 * The block light at `c` as estimated from the light sources round it (see the header), 0 to 15: the brightest source
 * by the cheapest way from it to the cell, over the filters of the cells between (the cell's own included).
 */
export function blockLight(blockAt: (p: Cell) => BlockLike | undefined, c: Cell, floor = 0): number {
  const start = cost(blockAt(c));
  if (start >= MAX_EMIT) return 0;
  // the cheapest loss from each cell to `c` (Dijkstra with a bucket a cost: the costs are whole numbers under 16), cut
  // where no source could give more light than found (or than `floor`: a caller that asks `over floor?` only)
  const best = new Map<string, number>([[key(c), start]]);
  const buckets: Cell[][] = Array.from({ length: MAX_EMIT + 1 }, () => []);
  buckets[start]!.push(c);
  let light = 0;
  for (let d = start; d < MAX_EMIT; d++) {
    if (MAX_EMIT - d <= Math.max(light, floor)) break;
    for (const p of buckets[d]!) {
      if ((best.get(key(p)) ?? Infinity) < d) continue;
      for (const s of SIDES) {
        const q = { x: p.x + s.x, y: p.y + s.y, z: p.z + s.z };
        const b = blockAt(q);
        const l = b ? lightOf(b.name) : undefined;
        if (l && l.emit > 0) light = Math.max(light, l.emit - d);
        const nd = d + cost(b);
        if (nd >= MAX_EMIT || nd >= (best.get(key(q)) ?? Infinity)) continue;
        best.set(key(q), nd);
        buckets[nd]!.push(q);
      }
    }
  }
  return Math.max(0, light);
}

/** A snow layer at `c` melts there (the block light estimated over MELT_LIGHT). */
export function meltsAt(blockAt: (p: Cell) => BlockLike | undefined, c: Cell): boolean {
  return blockLight(blockAt, c, MELT_LIGHT) > MELT_LIGHT;
}
