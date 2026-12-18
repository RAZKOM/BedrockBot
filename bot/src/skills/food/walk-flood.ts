// Track RF37: the walk flood the bot's cookers are placed by (skills/food/split.ts smelterSpot; docs/build.md "A split
// smelt"). On the Realm the split's stand was the nearest cell within 10 blocks of home on a box (x and z, the height
// 2 up or down) whose ring cells passed the cell rules: the owner's hall failed them all (a built floor, chests 2 off its
// lanes), so the stand was a 1-wide tunnel 81 blocks' walk away, and its two furnaces at both ends of the tunnel shut the
// bot in a 3-cell pocket. Now:
// - the stands are taken in the order of their walk from home (steps over cells, the navigator's stand rules: a door or
//   gate passes, a step up of a jump at most with head room, a step down of 3 at most with the cells over the landing
//   free), within a bound;
// - a cooker cell is taken only when, with it and the cells taken before set down, the stand still walks home and to
//   every other cooker of the run (`WalkFlood.set` puts the cooker in the flood's world).
// Pure: a NavGrid over the caller's blockAt with the cookers laid over it.
import type { BlockInfo, Vec3 } from '../../world/types.ts';
import { NavGrid } from '../nav/grid.ts';
import { blockInfoOf } from '../terrain/shapes.ts';

/** A cell a flood stands in: the feet's cell and height, the steps from the start. */
export interface FloodNode {
  x: number;
  y: number;
  z: number;
  feet: number;
  d: number;
}

/** A step up of at most a jump (the planner's MAX_JUMP_RISE). */
export const FLOOD_RISE = 1.25;
/** A step down of at most this many blocks (no fall damage). */
export const FLOOD_DROP = 3;
/** A flood stops after this many cells (a bound on the work of one look). */
export const FLOOD_NODES = 6000;

const SIDES: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const DYS: readonly number[] = [0, 1, -1, -2, -3];
const key = (x: number, y: number, z: number): string => `${x},${y},${z}`;
const ok = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);

let cookerInfo: BlockInfo | undefined;
/** The block a cooker is in the flood's world (a full box). */
export function cookerBlock(): BlockInfo {
  if (!cookerInfo) {
    try {
      cookerInfo = blockInfoOf('furnace');
    } catch {
      cookerInfo = { name: 'furnace', stateId: -1, states: {}, hardness: 3.5, solid: true, boxes: [[0, 0, 0, 1, 1, 1]] as unknown as BlockInfo['boxes'] };
    }
  }
  return cookerInfo;
}

export class WalkFlood {
  private readonly grid: NavGrid;
  private readonly over = new Map<string, BlockInfo>();

  constructor(blockAt: (p: Vec3) => BlockInfo | undefined) {
    this.grid = new NavGrid({ blockAt: (x, y, z) => this.over.get(key(x, y, z)) ?? blockAt({ x, y, z }) });
  }

  /** A block laid over the world at `p` for the next floods (undefined: the world's own block again). */
  set(p: Vec3, b: BlockInfo | undefined): void {
    if (b) this.over.set(key(p.x, p.y, p.z), b);
    else this.over.delete(key(p.x, p.y, p.z));
    this.grid.invalidate(p.x, p.y, p.z);
  }

  /** The feet's height of a body in cell (x, y, z) (a doorway too), or undefined. */
  feetAt(x: number, y: number, z: number): number | undefined {
    const f = this.grid.stand(x, y, z);
    if (ok(f)) return f;
    const t = this.grid.standThrough(x, y, z);
    return ok(t) ? t : undefined;
  }

  /** The cell a body at `p` stands in: its own, one up or down, or one of the cells beside it. */
  startOf(p: Vec3): FloodNode | undefined {
    const c = { x: Math.floor(p.x), y: Math.floor(p.y + 1e-6), z: Math.floor(p.z) };
    for (const [dx, dz] of [[0, 0], ...SIDES] as const)
      for (const dy of [0, 1, -1]) {
        const f = this.feetAt(c.x + dx, c.y + dy, c.z + dz);
        if (f !== undefined) return { x: c.x + dx, y: c.y + dy, z: c.z + dz, feet: f, d: 0 };
      }
    return undefined;
  }

  /** The cells walked from `from` breadth first (nearest first by steps), up to `max` steps and FLOOD_NODES cells. */
  *walk(from: FloodNode, max: number): Generator<FloodNode> {
    const seen = new Set<string>([key(from.x, from.y, from.z)]);
    const q: FloodNode[] = [from];
    for (let i = 0; i < q.length && i < FLOOD_NODES; i++) {
      const n = q[i]!;
      yield n;
      if (n.d >= max) continue;
      for (const [dx, dz] of SIDES)
        for (const dy of DYS) {
          const x = n.x + dx;
          const y = n.y + dy;
          const z = n.z + dz;
          const k = key(x, y, z);
          if (seen.has(k)) continue;
          const f = this.feetAt(x, y, z);
          if (f === undefined || f - n.feet > FLOOD_RISE + 1e-6 || n.feet - f > FLOOD_DROP + 0.5) continue;
          // up a jump: head room over the start; down: the cells over the landing free up to the start's head
          if (dy > 0 && this.grid.free(n.x, n.y + 2, n.z) !== true) continue;
          if (dy < 0) {
            let clear = true;
            for (let yy = y + 2; yy <= n.y + 1 && clear; yy++) clear = this.grid.free(x, yy, z) === true;
            if (!clear) continue;
          }
          seen.add(k);
          q.push({ x, y, z, feet: f, d: n.d + 1 });
        }
    }
  }

  /** The first cell of a walk from `from` within `max` steps for which `goal` holds, or undefined. */
  find(from: FloodNode, max: number, goal: (n: FloodNode) => boolean): FloodNode | undefined {
    for (const n of this.walk(from, max)) if (goal(n)) return n;
    return undefined;
  }
}

/** A body standing at `n` reaches the block at `p` (the eye within `r` of the block's centre). */
export function reaches(n: FloodNode, p: Vec3, r: number): boolean {
  return Math.hypot(p.x + 0.5 - (n.x + 0.5), p.y + 0.5 - (n.feet + 1.62), p.z + 0.5 - (n.z + 0.5)) <= r;
}
