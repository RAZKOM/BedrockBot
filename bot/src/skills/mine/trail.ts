// The way back from a mine (docs/dev/mining.md "The way back walks the mine's own way", decision 0127 addendum): a
// mining job records every cell its feet stood in (Trail, fed each tick while the job runs: skills/mine/wire.ts), and
// the walk back to where it began (the branch run's return to the surface, the miner's climb back up) goes along those
// cells in legs of LEG_CELLS (walkTrail): each leg a walk that digs nothing to a cell the body stood in a few blocks on
// and can stand in now, a small search. A climb the body only dropped down (a hole it fell into, a shaft dug down) is
// the caller's climb to that leg's end (a short staircase, a pillar). A goal near the body, a trail with no way to it or a way that winds far longer
// than the straight line, or a leg that fails, ends the trail walk: the caller then walks or climbs as before.
//
// Why: a single goto to the start of a long mine plans the whole way at once. After a branch run the way up the
// staircase, through caves and the miner's own tunnels, with drops the body cannot climb back, was not found within the
// planner's budget, and the long dig search dug a new way through rock (338 and 251 blocks, about 4 minutes of
// `!mine diamond_ore 4`'s 485 and 500 s on the benchmark).
import type { Goal } from '../nav/goals.ts';
import { cellKey } from '../nav/grid.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import type { Vec3 } from '../../world/types.ts';
import { climbWay } from './tunnel.ts';

import { plural } from '../../chat/style.ts';
/** Cells a trail keeps at most (a run of hours); past it nothing more is noted (the walk back falls back as before). */
export const TRAIL_MAX_CELLS = 50_000;
/** Trail cells a leg of the walk back covers. */
export const LEG_CELLS = 16;
/** A feet cell this far (blocks) from the trail still enters it: the nearest trail cell is the first waypoint. */
export const TRAIL_ENTRY_R = 4;
/** A body that moved farther than this (blocks) since its last cell was put there (a teleport, a respawn): no link. */
export const TRAIL_LINK_MAX = 6;
/** Ticks a leg may take. */
export const LEG_TICKS = 1200;
/**
 * A goal nearer than this (blocks, straight) is the climb's or the plain walk's alone: a near way is found within their
 * bounds, and a mine dug round the body (a vein, a few shafts) is no way back worth walking cell by cell.
 */
export const TRAIL_MIN_DIST = 24;
/** The trail's way is taken only up to this many times the straight distance: a way that winds back and forth is not. */
export const TRAIL_DETOUR = 2;
/**
 * The way's price of a trail cell no body can stand in now (blocks): a cell the body stood in at a step's edge, over
 * the step below, is no waypoint; the way goes through the steps themselves where both are there.
 */
export const NO_STAND_PRICE = 4;

const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

/** The feet cell of a body at `pos`. */
export function feetCell(pos: Vec3): Vec3 {
  return { x: Math.floor(pos.x), y: Math.floor(pos.y + 1e-6), z: Math.floor(pos.z) };
}

/**
 * The cost of a step from cell a to its neighbour b along the trail (a walk's blocks): the horizontal step, a step up
 * 2 more, each block of a climb over 1 (dug or pillared) 8 more, a drop half a block a block.
 */
function stepCost(a: Vec3, b: Vec3): number {
  const h = Math.hypot(b.x - a.x, b.z - a.z);
  const dy = b.y - a.y;
  if (dy > 0) return h + 2 * dy + 8 * Math.max(0, dy - 1);
  return h - 0.5 * dy + 0.01;
}

/** The body's state each tick (the input loop's): its feet cell joins the trail only while it stands (ground or water). */
export function noteStanding(trail: Trail, s: { ready: boolean; onGround: boolean; inWater?: boolean; pos: Vec3 }): void {
  if (s.ready && (s.onGround || s.inWater === true)) trail.note(s.pos);
}

/** The feet cells a mining job stood in, linked in the order they were stood in. */
export class Trail {
  private readonly cells: Vec3[] = [];
  private readonly index = new Map<number, number>();
  /** Observed steps (both ways): cell index -> the indices stood in just before or after it. */
  private readonly links: Set<number>[] = [];
  private last = -1;

  get size(): number {
    return this.cells.length;
  }

  clear(): void {
    this.cells.length = 0;
    this.links.length = 0;
    this.index.clear();
    this.last = -1;
  }

  /** The body's feet are at `pos`, standing (on the ground or in water): its cell joins the trail, linked to the last one. */
  note(pos: Vec3): void {
    const c = feetCell(pos);
    const k = cellKey(c.x, c.y, c.z);
    let i = this.index.get(k);
    if (i === this.last && i !== undefined) return;
    if (i === undefined) {
      if (this.cells.length >= TRAIL_MAX_CELLS) return;
      i = this.cells.length;
      this.cells.push(c);
      this.links.push(new Set());
      this.index.set(k, i);
    }
    const prev = this.last >= 0 ? this.cells[this.last] : undefined;
    if (prev && Math.max(Math.abs(prev.x - c.x), Math.abs(prev.y - c.y), Math.abs(prev.z - c.z)) <= TRAIL_LINK_MAX) {
      this.links[this.last]!.add(i);
      this.links[i]!.add(this.last);
    }
    this.last = i;
  }

  has(p: Vec3): boolean {
    return this.index.has(cellKey(p.x, p.y, p.z));
  }

  /** The trail cell at p, or the nearest within TRAIL_ENTRY_R (undefined: none). */
  private nearest(p: Vec3): number | undefined {
    const at = this.index.get(cellKey(p.x, p.y, p.z));
    if (at !== undefined) return at;
    let best: number | undefined;
    let bestD = Infinity;
    const r = TRAIL_ENTRY_R;
    for (let dy = -r; dy <= r; dy++)
      for (let dz = -r; dz <= r; dz++)
        for (let dx = -r; dx <= r; dx++) {
          const i = this.index.get(cellKey(p.x + dx, p.y + dy, p.z + dz));
          if (i === undefined) continue;
          const d = Math.hypot(dx, dy, dz);
          if (d <= r && d < bestD) {
            bestD = d;
            best = i;
          }
        }
    return best;
  }

  /** Why way(from, to) found none: an end off the trail, or the cells reached from the body's end (the farthest out). */
  why(from: Vec3, to: Vec3): string {
    const s = this.nearest(from);
    const g = this.nearest(to);
    if (s === undefined) return `the body at ${fmt(from)} is not within ${TRAIL_ENTRY_R} of it`;
    if (g === undefined) return `the goal ${fmt(to)} is not within ${TRAIL_ENTRY_R} of it`;
    // the cells joined to the body's end
    const seen = new Set<number>([s]);
    const todo = [s];
    let best = s;
    let bestD = Infinity;
    while (todo.length > 0) {
      const u = todo.pop()!;
      const a = this.cells[u]!;
      const d = Math.hypot(a.x - to.x, a.y - to.y, a.z - to.z);
      if (d < bestD) {
        bestD = d;
        best = u;
      }
      const next = [...this.links[u]!];
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++) {
            const v = this.index.get(cellKey(a.x + dx, a.y + dy, a.z + dz));
            if (v !== undefined) next.push(v);
          }
      for (const v of next)
        if (!seen.has(v)) {
          seen.add(v);
          todo.push(v);
        }
    }
    return `no way joins them: ${plural(seen.size, 'cell')} joined to the body's end, the nearest the goal at ${fmt(this.cells[best]!)}`;
  }

  /**
   * The cells from the one nearest `from` to the one nearest `to` along the trail (the cheapest by stepCost over the
   * steps stood in and the trail cells touching each other), or undefined when either end is off the trail or no way
   * joins them. With `stand`, a cell no body can stand in now costs NO_STAND_PRICE more: the body also stood at each
   * step's edge, over the step below (a cell with no floor), and a way along those edges is as short as the one down the
   * steps.
   */
  way(from: Vec3, to: Vec3, stand?: (p: Vec3) => boolean): Vec3[] | undefined {
    const s = this.nearest(from);
    const g = this.nearest(to);
    if (s === undefined || g === undefined) return undefined;
    const n = this.cells.length;
    const dist = new Float64Array(n).fill(Infinity);
    const prev = new Int32Array(n).fill(-1);
    const stands = new Uint8Array(n); // stand(cell) asked once: 0 not yet, 1 a body stands there, 2 none
    const heap = new MinHeap();
    dist[s] = 0;
    heap.push(0, s);
    while (heap.size > 0) {
      const [d, u] = heap.pop();
      if (d > dist[u]!) continue;
      if (u === g) break;
      const a = this.cells[u]!;
      const relax = (v: number): void => {
        const c = this.cells[v]!;
        if (stand && !stands[v]) stands[v] = stand(c) ? 1 : 2;
        const nd = d + stepCost(a, c) + (stands[v] === 2 ? NO_STAND_PRICE : 0);
        if (nd < dist[v]!) {
          dist[v] = nd;
          prev[v] = u;
          heap.push(nd, v);
        }
      };
      for (const v of this.links[u]!) relax(v);
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy && !dz) continue;
            const v = this.index.get(cellKey(a.x + dx, a.y + dy, a.z + dz));
            if (v !== undefined) relax(v);
          }
    }
    if (!Number.isFinite(dist[g]!)) return undefined;
    const out: Vec3[] = [];
    for (let v = g; v !== -1; v = prev[v]!) out.push({ ...this.cells[v]! });
    return out.reverse();
  }
}

/** A binary min-heap of (key, value) pairs. */
class MinHeap {
  private readonly k: number[] = [];
  private readonly v: number[] = [];

  get size(): number {
    return this.k.length;
  }

  push(key: number, value: number): void {
    const k = this.k;
    const v = this.v;
    let i = k.length;
    k.push(key);
    v.push(value);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p]! <= key) break;
      k[i] = k[p]!;
      v[i] = v[p]!;
      i = p;
    }
    k[i] = key;
    v[i] = value;
  }

  pop(): [number, number] {
    const k = this.k;
    const v = this.v;
    const top: [number, number] = [k[0]!, v[0]!];
    const lk = k.pop()!;
    const lv = v.pop()!;
    if (k.length > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= k.length) break;
        const c = l + 1 < k.length && k[l + 1]! < k[l]! ? l + 1 : l;
        if (k[c]! >= lk) break;
        k[i] = k[c]!;
        v[i] = v[c]!;
        i = c;
      }
      k[i] = lk;
      v[i] = lv;
    }
    return top;
  }
}

/**
 * The waypoints of a way: every `n`-th cell and its last one. With `stand`, a waypoint a body cannot stand in now goes on
 * along the way to the first cell after it one can: a cell the body stood in whose floor was dug since (a shaft dug
 * straight down: each cell of it lost its floor to the next dig), a block put there since, gravel fallen in. The leg to
 * it then takes in the cells no walk stands in (the climb of the shaft).
 */
export function legs(way: readonly Vec3[], n = LEG_CELLS, stand?: (p: Vec3) => boolean): Vec3[] {
  const out: Vec3[] = [];
  const last = way.length - 1;
  let from = 0;
  while (from < last) {
    let j = Math.min(from + n, last);
    if (stand) while (j < last && !stand(way[j]!)) j++;
    out.push(way[j]!);
    from = j;
  }
  return out;
}

export interface TrailIO {
  goto(goal: Goal, opts?: GotoOptions): Promise<SkillResult>;
  position(): Vec3 | undefined;
  /** A body can stand at feet cell p now (its two cells open, a floor under them): a waypoint may be there; default every cell. */
  stand?: (p: Vec3) => boolean;
  /**
   * A leg no plain walk does (a drop the body took on the way down): the caller's climb to feet cell `p` (the miner's
   * climbTo: a short staircase, a pillar); default a goto with the walk's own options (digging when they allow it; a
   * pillar too with `climbPlace`).
   */
  climb?: (p: Vec3) => Promise<SkillResult & { dug?: number }>;
  /** The default climb may pillar (allowPlace on that leg only): a shaft dug straight down is climbed back up its own column. */
  climbPlace?: boolean;
  /** Blocks the last goto dug (the navigator's report), summed into the result. */
  lastDug?(): number;
  log?(m: string): void;
}

export interface TrailWalk {
  ok: boolean;
  reason?: string;
  /** A goto came back interrupted (a pause, a pre-emption): nothing more was tried. */
  interrupted?: boolean;
  /** Trail cells of the way, legs planned, legs walked, legs that needed the climb, blocks the legs dug. */
  cells: number;
  legs: number;
  walked: number;
  climbs: number;
  dug: number;
}

/**
 * Walk to feet cell `goal` along the trail, a leg at a time; the last leg is the goal itself. Each leg is first a walk
 * that digs and places nothing, bounded as a climb's (tunnel.ts climbWay); when none gets there, the caller's climb
 * (`io.climb`, default a goto with `opts`, allowPlace too with `io.climbPlace`), its timeout LEG_TICKS at most. Undefined (the caller walks as before) when
 * the goal is nearer than TRAIL_MIN_DIST, the trail has no way from the body to the goal, or its way is longer than
 * TRAIL_DETOUR times the straight distance; a leg that fails both ways ends the walk with its reason (the caller walks
 * on from there as before).
 */
export async function walkTrail(io: TrailIO, trail: Trail, goal: Vec3, opts: GotoOptions = {}): Promise<TrailWalk | undefined> {
  const not = (why: string): undefined => {
    io.log?.(`the way back: not along the mine's own way (${plural(trail.size, 'cell')}): ${why}`);
    return undefined;
  };
  const pos = io.position();
  if (!pos) return not('no position');
  if (trail.size < 2) return not('too few cells');
  const feet = feetCell(pos);
  const dist = Math.hypot(goal.x - feet.x, goal.y - feet.y, goal.z - feet.z);
  if (dist < TRAIL_MIN_DIST) return not(`the goal is ${dist.toFixed(0)} blocks off`);
  const way = trail.way(feet, goal, io.stand);
  if (!way || way.length < 2) return not(trail.why(feet, goal));
  let len = 0;
  for (let i = 1; i < way.length; i++) len += Math.hypot(way[i]!.x - way[i - 1]!.x, way[i]!.y - way[i - 1]!.y, way[i]!.z - way[i - 1]!.z);
  if (len > TRAIL_DETOUR * dist) return not(`its way is ${len.toFixed(0)} blocks for ${dist.toFixed(0)} straight`);
  const wps = legs(way, LEG_CELLS, io.stand);
  const last = wps.at(-1)!;
  if (last.x !== goal.x || last.y !== goal.y || last.z !== goal.z) wps.push({ ...goal });
  const res: TrailWalk = { ok: false, cells: way.length, legs: wps.length, walked: 0, climbs: 0, dug: 0 };
  // the stretches no body stands in now (passed over: no waypoint there), for the log
  const passed: string[] = [];
  let n0 = -1;
  let passedN = 0;
  for (let i = 0; i <= way.length; i++) {
    const no = i < way.length && io.stand !== undefined && !io.stand(way[i]!);
    if (no && n0 < 0) n0 = i;
    if (!no && n0 >= 0) {
      passedN += i - n0;
      if (passed.length < 4) passed.push(`${fmt(way[n0]!)} to ${fmt(way[i - 1]!)} (${i - n0})`);
      n0 = -1;
    }
  }
  const tail = passedN ? `; ${plural(passedN, 'cell')} no body stands in now: ${passed.join(', ')}` : '';
  io.log?.(`the way back along the mine's own way: ${plural(way.length, 'cell')} from ${fmt(way[0]!)}, ${plural(wps.length, 'leg')}${tail}`);
  const { resume: _resume, way: _way, maxWay: _maxWay, ...legOpts } = opts;
  const timeout = Math.min(opts.timeoutTicks ?? LEG_TICKS, LEG_TICKS);
  const cut = (r: SkillResult): boolean => !r.ok && r.reason === 'interrupted';
  for (const [i, wp] of wps.entries()) {
    const goalOf: Goal = { type: 'block', p: wp };
    const from = io.position() ?? pos;
    let r = await io.goto(goalOf, { ...legOpts, allowBreak: false, allowPlace: false, digWay: false, maxWay: climbWay(from, wp), timeoutTicks: timeout, retried: true }); // (a climb or a placing walk follows: Track RF4)
    res.dug += io.lastDug?.() ?? 0;
    if (!r.ok && !cut(r)) {
      res.climbs++;
      if (io.climb) {
        const c = await io.climb(wp);
        res.dug += c.dug ?? 0;
        r = c;
      } else {
        r = await io.goto(goalOf, { ...legOpts, ...(io.climbPlace ? { allowPlace: true } : {}), timeoutTicks: timeout });
        res.dug += io.lastDug?.() ?? 0;
      }
    }
    if (!r.ok) {
      res.reason = r.reason;
      if (cut(r)) res.interrupted = true;
      else io.log?.(`the way back: leg ${i + 1} of ${wps.length} to ${fmt(wp)} failed (${r.reason}): walking on as before`);
      return res;
    }
    res.walked++;
  }
  res.ok = true;
  return res;
}
/**
 * A goto (`goto`: the walk as before) that walks a block goal along the trail first: as before when the trail has no
 * way there or a leg failed, from where the body then stands. A pause comes back `interrupted`, as a goto's does.
 */
export function trailGoto(goto: TrailIO['goto'], trail: Trail, io: Omit<TrailIO, 'goto'>): TrailIO['goto'] {
  return async (goal, opts = {}) => {
    if (goal.type !== 'block') return goto(goal, opts);
    const t = await walkTrail({ ...io, goto }, trail, goal.p, opts);
    if (t?.ok) {
      io.log?.(`the way back: ${plural(t.walked, 'leg')} (${t.climbs} climbed), ${plural(t.cells, 'cell')}, ${plural(t.dug, 'block')} dug`);
      return { ok: true };
    }
    if (t?.interrupted) return { ok: false, reason: 'interrupted' };
    return goto(goal, opts);
  };
}
