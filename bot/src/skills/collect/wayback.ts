// Track RF34: a pickup never drops into a place it has no walk out of (docs/dev/wood.md "Collect": no fall into a pit).
//
// A walk to a drop may take a fall the walk cannot climb back (the navigator plans falls of a few blocks down). On the
// Realm, right after a clear of 10 x 43 x 10 ended (its kept stair dug, the pit 7 deep), the guard's pickup after a
// fight (`collect r=8`) walked into the new pit for 2 of the stair's fallen blocks (`a fall of 6.9 blocks`) and the
// bot sat on its floor with no way out. So before the walk to a drop that lies lower than a step down, the walk back is
// proved (build/sim.ts walkReach: an over-estimate of what the goto can do, so a set back proves no walk gets back): a
// drop from whose cell no walk gets back to the feet is left where it lies. Places a job knows to be out of every walk
// (a clear's pit once its stair is gone) are marked (OffWalks) and skipped without the proof.
import type { Vec3 } from '../../world/types.ts';
import { walkReach, type Area, type BlockReader } from '../build/sim.ts';
import type { Cell } from '../build/types.ts';

/** A drop this many blocks or more under the feet (its cell's floor) is walked to only with a walk back proved. */
export const WAY_BACK_DROP = 2;
/** How far round the feet and the drop the proof looks (a walk out of that box is taken as a way back). */
export const WAY_BACK_BOX = 16;
/** The places marked out of every walk kept at most (the oldest go first). */
export const OFF_WALKS_KEEP = 16;
/** How long a place stays marked (ms): the pit may be filled or a way built into it later. */
export const OFF_WALKS_MS = 60 * 60_000;

const cellOf = (p: Vec3): Cell => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.01), z: Math.floor(p.z) });
const inBox = (b: Area, c: Cell): boolean => c.x >= b.min.x && c.x <= b.max.x && c.y >= b.min.y && c.y <= b.max.y && c.z >= b.min.z && c.z <= b.max.z;

/** Places out of every walk (a clear's pit once its stair is gone), with why, for a while (OFF_WALKS_MS). */
export class OffWalks {
  private readonly marks: { box: Area; why: string; at: number }[] = [];
  private readonly now: () => number;
  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  mark(box: Area, why: string): void {
    this.marks.push({ box: { min: { ...box.min }, max: { ...box.max } }, why, at: this.now() });
    while (this.marks.length > OFF_WALKS_KEEP) this.marks.shift();
  }

  /** Why `to` is out of every walk from `from` (the drop in a marked place, the feet out of it), or undefined. */
  why(from: Vec3, to: Vec3): string | undefined {
    const t = this.now();
    for (let i = this.marks.length - 1; i >= 0; i--) if (t - this.marks[i]!.at >= OFF_WALKS_MS) this.marks.splice(i, 1);
    const a = cellOf(from);
    const c = cellOf(to);
    // (the body inside the place already: its walks there are its own)
    return this.marks.find((m) => inBox(m.box, c) && !inBox(m.box, a))?.why;
  }

  get size(): number {
    return this.marks.length;
  }
}

/**
 * Why a walk from the feet at `from` to a drop at `to` would leave the body where no walk gets back (a fall into a
 * pit), or undefined: a drop no lower than WAY_BACK_DROP under the feet, one whose cell a walk leaves for the feet or
 * for the outside of the box round both (WAY_BACK_BOX), and one whose cell is not loaded are walked to as before.
 */
export function noWayBack(w: BlockReader, from: Vec3, to: Vec3, off?: OffWalks): string | undefined {
  const marked = off?.why(from, to);
  if (marked) return marked;
  const f = cellOf(from);
  const c = cellOf(to);
  if (f.y - c.y < WAY_BACK_DROP) return undefined;
  if (!w.blockAt(c)) return undefined;
  const r = WAY_BACK_BOX;
  const box: Area = {
    min: { x: Math.min(f.x, c.x) - r, y: c.y - 4, z: Math.min(f.z, c.z) - r },
    max: { x: Math.max(f.x, c.x) + r, y: f.y + 4, z: Math.max(f.z, c.z) + r },
  };
  // (the feet's cell and the cells beside it: a walk back next to where the body stood is back)
  const goals: Cell[] = [f, { x: f.x + 1, y: f.y, z: f.z }, { x: f.x - 1, y: f.y, z: f.z }, { x: f.x, y: f.y, z: f.z + 1 }, { x: f.x, y: f.y, z: f.z - 1 }];
  if (walkReach(w, c, goals, box) === true) return undefined;
  return `a fall of ${f.y - c.y} into a place no walk climbs out of`;
}
