// Track B19 (decision 0148, docs/build.md "What changes under a build"): water or lava in the cells a structure file leaves empty
// inside its box (a site by a river, the sea or a cave lake). A build cell that holds a liquid takes its block like any
// cell (sim.ts placeInto); an empty cell is drained: a throwaway block into each of its cells, then dug, as the last
// stretch before the build's own water. Only a body of liquid the build closes in is drained: one that touches liquid
// outside it (a river through the site, the sea under a pier) comes back the moment its block is dug, and is left and
// said. A body of more than DRAIN_MAX cells is left too (a lake under a floor is not the build's to empty).
import { isLiquid, NEIGHBOURS6, type BlockReader } from './sim.ts';
import { key, type Cell } from './types.ts';

/** The most cells of one body of liquid a build drains. */
export const DRAIN_MAX = 256;
/** A build box larger than this many cells is not looked through for liquid (a map art's box). */
export const DRAIN_BOX_MAX = 2_000_000;

export interface DrainFind {
  /** The cells to drain (every body closed in and small enough), lowest first. */
  cells: Cell[];
  /** Cells of bodies that touch liquid outside them (left: it would flow back in). */
  fed: number;
  /** Cells of bodies over DRAIN_MAX (left). */
  big: number;
}

const volume = (b: { min: Cell; max: Cell }): number => (b.max.x - b.min.x + 1) * (b.max.y - b.min.y + 1) * (b.max.z - b.min.z + 1);

/**
 * The liquid cells inside `box` that are no cell of the build (`isBuildCell`), in bodies (6-connected). A body is
 * drained when none of its cells has a liquid neighbour outside the body (inside the box or out of it) and it has at
 * most `max` cells.
 */
export function drainCells(world: BlockReader, box: { min: Cell; max: Cell }, isBuildCell: (c: Cell) => boolean, max = DRAIN_MAX): DrainFind {
  const out: DrainFind = { cells: [], fed: 0, big: 0 };
  if (volume(box) > DRAIN_BOX_MAX) return out;
  const inBox = (c: Cell): boolean => c.x >= box.min.x && c.x <= box.max.x && c.y >= box.min.y && c.y <= box.max.y && c.z >= box.min.z && c.z <= box.max.z;
  const wet = (c: Cell): boolean => inBox(c) && !isBuildCell(c) && isLiquid(world.blockAt(c));
  const seen = new Set<string>();
  for (let y = box.min.y; y <= box.max.y; y++) {
    for (let x = box.min.x; x <= box.max.x; x++) {
      for (let z = box.min.z; z <= box.max.z; z++) {
        const c0 = { x, y, z };
        if (seen.has(key(c0)) || !wet(c0)) continue;
        // one body
        const body: Cell[] = [c0];
        seen.add(key(c0));
        let fed = false;
        // (the body grows as it is walked: a for-of over an array visits the cells pushed during the walk too)
        for (const c of body) {
          for (const d of NEIGHBOURS6) {
            const n = { x: c.x + d.x, y: c.y + d.y, z: c.z + d.z };
            if (seen.has(key(n))) continue;
            if (wet(n)) {
              seen.add(key(n));
              body.push(n);
            } else if (isLiquid(world.blockAt(n))) fed = true;
          }
        }
        if (fed) out.fed += body.length;
        else if (body.length > max) out.big += body.length;
        else out.cells.push(...body);
      }
    }
  }
  out.cells.sort((a, b) => a.y - b.y);
  return out;
}

/** Track B19: a structure file's build has liquid to drain in its box (it runs as a job, which drains it). */
export function hasDrain(world: BlockReader, places: readonly { pos: Cell }[]): boolean {
  if (places.length === 0) return false;
  const min = { ...places[0]!.pos };
  const max = { ...places[0]!.pos };
  for (const p of places) {
    min.x = Math.min(min.x, p.pos.x);
    min.y = Math.min(min.y, p.pos.y);
    min.z = Math.min(min.z, p.pos.z);
    max.x = Math.max(max.x, p.pos.x);
    max.y = Math.max(max.y, p.pos.y);
    max.z = Math.max(max.z, p.pos.z);
  }
  const box = { min, max };
  if (volume(box) > DRAIN_BOX_MAX) return false;
  const cells = new Set(places.map((p) => key(p.pos)));
  for (let y = min.y; y <= max.y; y++) for (let x = min.x; x <= max.x; x++) for (let z = min.z; z <= max.z; z++) if (!cells.has(`${x},${y},${z}`) && isLiquid(world.blockAt({ x, y, z }))) return true;
  return false;
}
