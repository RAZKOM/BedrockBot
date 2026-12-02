// decision 0066 "Addendum: a walk's corridor on the ground", docs/coarse.md "The ground corridor": a corridor for a
// walk that follows the ground. The volume graph (graph.ts) prices travel inside an air volume by the straight line, so
// across a mountain its corridor runs down cliff faces no walk can take (a waypoint 23 blocks below the body, 11 across)
// and the fine planner fails at its waypoints. This search walks the cache's 2-bit cells column by column instead: a
// node is a feet cell (solid under it, two passable cells over it, or the surface of water), a move goes to one of the 8
// columns round it one block up (the head room over the start free), level, or 1 to 3 down (the cells the body falls
// through free), the diagonals level only and with both corners free. Unknown chunks are crossed at their price at the
// height the walk entered them, inside the ellipse the volume search uses. The answer is a `Corridor` (types.ts) of one
// walk leg whose waypoints lie on the ground every WAYPOINT_SPACING blocks of the way, each with a synthetic portal
// (`dim:g:x:y:z`, a 2 x 1 opening with its floor at the cell) so the walk's feedback (markPortal 'failed') reaches the
// next search: the cells round a failed waypoint are left out for the marks' decay.
import type { Vec3 } from '../../world/types.ts';
import { CLS_AIR, CLS_AVOID, CLS_SOLID, CLS_WATER } from '../../world/cache/types.ts';
import { coarseClock, SLICE_MS, UNKNOWN_REACH_FACTOR, UNKNOWN_REACH_MARGIN } from './search.ts';
import { DEFAULT_COSTS, dropCost } from '../nav/costs.ts';
import { UNKNOWN_TICKS, WALK_TICKS } from './costs.ts';
import type { ChunkCells, CoarseSource } from './source.ts';
import type { Corridor, Portal } from './types.ts';

/** Blocks of way between two waypoints of a ground corridor (the navigator aims at the farthest within 32 of corridor). */
export const WAYPOINT_SPACING = 12;
// The prices are the fine planner's own (nav/costs.ts DEFAULT_COSTS, in level blocks at its walking rate), so the
// corridor goes where the windows' plans would: round a hill when the fine planner would rather walk round it.
const UNIT = DEFAULT_COSTS.walk;
/** A step up costs this many level blocks (the fine planner's jump). */
export const STEP_UP_COST = DEFAULT_COSTS.jump / UNIT;
/** A drop of 1 to 3 blocks costs this many level blocks (walk off, fall, land; a drop no jump climbs back pays the irreversible price too). */
export const DROP_COSTS: readonly number[] = [0, 1, 2, 3].map((n) => (n === 0 ? 0 : (dropCost(DEFAULT_COSTS, n) + (n > 1 ? DEFAULT_COSTS.irreversibleDrop : 0)) / UNIT));
/** A feet cell beside lava, fire or a cactus (the avoid class) costs this many level blocks more. */
export const AVOID_NEAR_COST = 3;
/** Swimming a block costs this many level blocks (the fine planner's swim; SWIM_TICKS / WALK_TICKS on the volume graph). */
export const SWIM_FACTOR = DEFAULT_COSTS.swim / UNIT;
/** A block through a chunk never seen costs this many level blocks (the volume search's prices). */
export const UNKNOWN_FACTOR = UNKNOWN_TICKS / WALK_TICKS;
/** Weighted A*: the way is at most this factor dearer than the cheapest, for far fewer nodes. */
export const GROUND_WEIGHT = 1.25;
/**
 * Known ground is searched inside an ellipse round the start and the goal: a cell whose distances to both sum to at
 * most GROUND_REACH_FACTOR x the straight line + GROUND_REACH_MARGIN (a way round a mountain or a ravine's end can be
 * twice the straight line; beyond this the search would be the whole cache, and a goal with no way on the ground would
 * cost the search its whole budget: the navigator then takes the volume graph's corridor, as before).
 */
export const GROUND_REACH_FACTOR = 2;
export const GROUND_REACH_MARGIN = 96;
/** A `none` that met the ellipse is searched again inside one this many times as wide (planGround). */
export const GROUND_WIDE_SCALE = 2;
/**
 * The clock is read once every this many cells expanded: a cell is about 3 to 5 microseconds of search on the
 * test machines (200 to 400 a millisecond over the bench's ground), so a reading costs little and the unit run's work
 * clock (0.05 ms a reading) gives about the same work a millisecond as a real one.
 */
const CLOCK_EVERY = 16;
/** Default limits (a corridor request's maxNodes / maxMs override them). */
export const GROUND_MAX_NODES = 400_000;
export const GROUND_MAX_MS = 400;
/** The heuristic samples the straight line to the goal this often (blocks) for its share through never-seen chunks. */
const UNKNOWN_STEP = 4;
/** A unknown column is entered from known ground at the feet height; known ground is entered from unknown at the standable cell nearest the height, within this. */
const ENTER_RANGE = 24;
/** The goal is reached within this (horizontal) and this (vertical) of it. */
const GOAL_RADIUS = 1.5;
const GOAL_DY = 2;
/** The cells round a failed waypoint (horizontal radius, inclusive) the next searches leave out. */
export const FAILED_RADIUS = 2;

export interface GroundRequest {
  start: Vec3;
  goal: Vec3;
  dim: number;
  revision: number;
  maxNodes?: number;
  maxMs?: number;
  /** Feet cells the search may not use (round a failed waypoint). */
  refused?: (x: number, y: number, z: number) => boolean;
}

const DIRS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/** The cells of the source with the last chunk looked up kept (the search reads neighbouring cells over and over). */
class Cells {
  private readonly src: CoarseSource;
  private readonly dim: number;
  private lastKey = Number.NaN;
  private last: ChunkCells | undefined;
  private readonly chunks = new Map<number, ChunkCells | null>();

  constructor(src: CoarseSource, dim: number) {
    this.src = src;
    this.dim = dim;
  }

  chunk(x: number, z: number): ChunkCells | undefined {
    const cx = x >> 4;
    const cz = z >> 4;
    const k = cx * 65536 + cz;
    if (k === this.lastKey) return this.last;
    let c = this.chunks.get(k);
    if (c === undefined) {
      c = this.src.chunk(cx, cz, this.dim) ?? null;
      this.chunks.set(k, c);
    }
    this.lastKey = k;
    this.last = c ?? undefined;
    return this.last;
  }

  known(x: number, z: number): boolean {
    return this.chunk(x, z) !== undefined;
  }

  /** The class at a cell; outside the dimension solid, an unknown chunk air. */
  cls(x: number, y: number, z: number): number {
    if (y < this.src.minY || y > this.src.maxY) return CLS_SOLID;
    const c = this.chunk(x, z);
    if (!c) return CLS_AIR;
    return c.cls(x & 15, y, z & 15);
  }

  passable(x: number, y: number, z: number): boolean {
    const c = this.cls(x, y, z);
    return c === CLS_AIR || c === CLS_WATER;
  }

  /** 0: no feet cell; 1: on ground; 2: swimming at the surface. */
  stand(x: number, y: number, z: number): 0 | 1 | 2 {
    const feet = this.cls(x, y, z);
    const head = this.cls(x, y + 1, z);
    if (head !== CLS_AIR) return 0;
    if (feet === CLS_WATER) return 2;
    if (feet !== CLS_AIR) return 0;
    return this.cls(x, y - 1, z) === CLS_SOLID ? 1 : 0;
  }

  avoidNear(x: number, y: number, z: number): boolean {
    return this.cls(x + 1, y, z) === CLS_AVOID || this.cls(x - 1, y, z) === CLS_AVOID || this.cls(x, y, z + 1) === CLS_AVOID || this.cls(x, y, z - 1) === CLS_AVOID || this.cls(x, y - 1, z) === CLS_AVOID;
  }
}

/** Growable node store: index -> x, z, y, g, parent, unknown. */
class Nodes {
  x = new Int32Array(1024);
  z = new Int32Array(1024);
  y = new Int16Array(1024);
  g = new Float64Array(1024);
  h = new Float64Array(1024);
  parent = new Int32Array(1024);
  flags = new Uint8Array(1024); // 1 closed, 2 unknown, 4 swim
  n = 0;

  add(x: number, y: number, z: number, g: number, h: number, parent: number, flags: number): number {
    if (this.n === this.x.length) this.grow();
    const i = this.n++;
    this.x[i] = x;
    this.y[i] = y;
    this.z[i] = z;
    this.g[i] = g;
    this.h[i] = h;
    this.parent[i] = parent;
    this.flags[i] = flags;
    return i;
  }

  private grow(): void {
    const len = this.x.length * 2;
    const g = <T extends Int32Array | Int16Array | Float64Array | Uint8Array>(a: T, C: new (n: number) => T): T => {
      const b = new C(len);
      b.set(a);
      return b;
    };
    this.x = g(this.x, Int32Array);
    this.z = g(this.z, Int32Array);
    this.y = g(this.y, Int16Array);
    this.g = g(this.g, Float64Array);
    this.h = g(this.h, Float64Array);
    this.parent = g(this.parent, Int32Array);
    this.flags = g(this.flags, Uint8Array);
  }
}

/** A binary min-heap of node indices on f. */
class Heap {
  private a = new Int32Array(1024);
  private f = new Float64Array(1024);
  size = 0;

  push(i: number, f: number): void {
    if (this.size === this.a.length) {
      const a = new Int32Array(this.a.length * 2);
      a.set(this.a);
      this.a = a;
      const b = new Float64Array(this.f.length * 2);
      b.set(this.f);
      this.f = b;
    }
    let k = this.size++;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (this.f[p]! <= f) break;
      this.a[k] = this.a[p]!;
      this.f[k] = this.f[p]!;
      k = p;
    }
    this.a[k] = i;
    this.f[k] = f;
  }

  pop(): number {
    const top = this.a[0]!;
    const n = --this.size;
    if (n > 0) {
      const li = this.a[n]!;
      const lf = this.f[n]!;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        if (l >= n) break;
        const r = l + 1;
        const m = r < n && this.f[r]! < this.f[l]! ? r : l;
        if (this.f[m]! >= lf) break;
        this.a[k] = this.a[m]!;
        this.f[k] = this.f[m]!;
        k = m;
      }
      this.a[k] = li;
      this.f[k] = lf;
    }
    return top;
  }
}

const octile = (dx: number, dz: number): number => {
  const a = Math.abs(dx);
  const b = Math.abs(dz);
  return a > b ? a + (Math.SQRT2 - 1) * b : b + (Math.SQRT2 - 1) * a;
};

const yieldLoop = (): Promise<void> => new Promise((r) => setImmediate(r));

/** The feet cell of a point: its own cell when it stands there, else the nearest standable cell within 2 above or below. */
function feetCell(cells: Cells, p: Vec3): Vec3 | undefined {
  const x = Math.floor(p.x);
  const z = Math.floor(p.z);
  const y = Math.floor(p.y + 1e-3);
  if (!cells.known(x, z)) return { x, y, z };
  for (const d of [0, 1, -1, 2, -2]) if (cells.stand(x, y + d, z)) return { x, y: y + d, z };
  return undefined;
}

/**
 * A walk's corridor along the ground from `start` to `goal`. Never throws: `none` when no way on the known ground and
 * the unknown chunks inside the ellipses reaches the goal, `partial` (to the node nearest the goal) at the limits.
 * A `none` that met the known ground's ellipse is searched once more inside an ellipse GROUND_WIDE_SCALE times as
 * wide, with what is left of the limits: close to the goal the ellipse is narrow (2 x 30 + 96 round a goal 30 blocks
 * off), and the way round a mountain from there is often longer.
 */
export async function planGround(source: CoarseSource, req: GroundRequest): Promise<Corridor> {
  const seen = { pruned: false };
  const first = await searchGround(source, req, 1, seen);
  if (first.status !== 'none' || !seen.pruned) return first;
  const maxMs = (req.maxMs ?? GROUND_MAX_MS) - first.ms;
  const maxNodes = (req.maxNodes ?? GROUND_MAX_NODES) - first.expanded;
  if (maxMs <= 0 || maxNodes <= 0) return first;
  const c = await searchGround(source, { ...req, maxMs, maxNodes }, GROUND_WIDE_SCALE, { pruned: false });
  return { ...c, expanded: c.expanded + first.expanded, ms: c.ms + first.ms };
}

/** One ground search inside the ellipse `scale` times the default; `seen.pruned` is set when a known cell was left out by it. */
async function searchGround(source: CoarseSource, req: GroundRequest, scale: number, seen: { pruned: boolean }): Promise<Corridor> {
  const t0 = coarseClock.now();
  const start = { ...req.start };
  const goal = { ...req.goal };
  const base = (status: Corridor['status'], reason: string, expanded = 0): Corridor => ({ status, start, goal, dim: req.dim, legs: [], blocks: 0, cost: 0, unknownFraction: 0, reason, expanded, ms: coarseClock.now() - t0, revision: req.revision });
  const cells = new Cells(source, req.dim);
  const s = feetCell(cells, start);
  if (!s) return base('none', `no feet cell at the start ${fmt(start)}`);
  const gx = Math.floor(goal.x);
  const gz = Math.floor(goal.z);
  const gy = Math.floor(goal.y + 1e-3);
  const straight = Math.hypot(gx - s.x, gz - s.z);
  const reachKnown = scale * (GROUND_REACH_FACTOR * straight + GROUND_REACH_MARGIN);
  const reachUnknown = UNKNOWN_REACH_FACTOR * straight + UNKNOWN_REACH_MARGIN;
  const sumDist = (x: number, z: number): number => Math.hypot(x - s.x, z - s.z) + Math.hypot(x - gx, z - gz);
  const maxNodes = req.maxNodes ?? GROUND_MAX_NODES;
  const maxMs = req.maxMs ?? GROUND_MAX_MS;
  const refused = req.refused;
  const nodes = new Nodes();
  const index = new Map<number, number>();
  // keys relative to the start: x and z within +-2^20, y within +-512
  const key = (x: number, y: number, z: number): number => ((x - s.x + 1048576) * 2097152 + (z - s.z + 1048576)) * 1024 + (y + 512);
  // the heuristic prices the straight line's stretch through never-seen chunks at their price (measured once a chunk,
  // from its centre): with the level price alone every known cell would be cheaper than a step into the unknown, and the
  // search would flood all the known ground before it crossed any
  const unknownAlong = new Map<number, number>();
  const unknownFrom = (cx: number, cz: number): number => {
    const k = cx * 65536 + cz;
    let u = unknownAlong.get(k);
    if (u === undefined) {
      const x0 = cx * 16 + 8;
      const z0 = cz * 16 + 8;
      const len = Math.hypot(gx - x0, gz - z0);
      const n = Math.ceil(len / UNKNOWN_STEP);
      let unk = 0;
      for (let i = 1; i <= n; i++) if (!cells.known(Math.floor(x0 + ((gx - x0) * i) / n), Math.floor(z0 + ((gz - z0) * i) / n))) unk++;
      u = n > 0 ? (unk / n) * len : 0;
      unknownAlong.set(k, u);
    }
    return u;
  };
  const hOf = (x: number, y: number, z: number): number => octile(gx - x, gz - z) + (UNKNOWN_FACTOR - 1) * unknownFrom(x >> 4, z >> 4) + Math.max(0, Math.abs(gy - y) - GOAL_DY) * 0.25;
  const isGoal = (x: number, y: number, z: number, unknown: boolean): boolean => Math.hypot(x + 0.5 - goal.x, z + 0.5 - goal.z) <= GOAL_RADIUS + (unknown ? 1 : 0) && (unknown || Math.abs(y - gy) <= GOAL_DY);
  const open = new Heap();
  const startUnknown = !cells.known(s.x, s.z);
  const root = nodes.add(s.x, s.y, s.z, 0, hOf(s.x, s.y, s.z), -1, (startUnknown ? 2 : 0) | (cells.stand(s.x, s.y, s.z) === 2 ? 4 : 0));
  index.set(key(s.x, s.y, s.z), root);
  open.push(root, GROUND_WEIGHT * nodes.h[root]!);
  let best = root;
  let expanded = 0;
  let done = -1;
  let limit: string | undefined;
  let searchMs = 0;
  let sliceStart = coarseClock.now();

  const relax = (from: number, x: number, y: number, z: number, step: number, flags: number): void => {
    const k = key(x, y, z);
    const g = nodes.g[from]! + step;
    const at = index.get(k);
    if (at !== undefined) {
      if (nodes.flags[at]! & 1 || nodes.g[at]! <= g) return;
      nodes.g[at] = g;
      nodes.parent[at] = from;
      open.push(at, g + GROUND_WEIGHT * nodes.h[at]!);
      return;
    }
    const h = hOf(x, y, z);
    const i = nodes.add(x, y, z, g, h, from, flags);
    index.set(k, i);
    open.push(i, g + GROUND_WEIGHT * h);
  };

  /** the cost of entering feet cell (x, y, z) of known ground: the stride, the water, the hazard beside it. */
  const enter = (x: number, y: number, z: number, len: number, kind: 1 | 2): number => len * (kind === 2 ? SWIM_FACTOR : 1) + (cells.avoidNear(x, y, z) ? AVOID_NEAR_COST : 0);

  try {
    while (open.size > 0) {
      const i = open.pop();
      if (nodes.flags[i]! & 1) continue;
      nodes.flags[i] = nodes.flags[i]! | 1;
      const x = nodes.x[i]!;
      const y = nodes.y[i]!;
      const z = nodes.z[i]!;
      const unknown = (nodes.flags[i] & 2) !== 0;
      if (isGoal(x, y, z, unknown)) {
        done = i;
        break;
      }
      expanded++;
      if (nodes.h[i]! < nodes.h[best]!) best = i;
      for (const [dx, dz] of DIRS) {
        const nx = x + dx;
        const nz = z + dz;
        const diag = dx !== 0 && dz !== 0;
        const len = diag ? Math.SQRT2 : 1;
        if (!cells.known(nx, nz)) {
          if (sumDist(nx, nz) > reachUnknown) continue;
          // a known start column's corners must let the body through on a diagonal into the unknown
          if (diag && !unknown && (!cells.passable(nx, y, z) || !cells.passable(nx, y + 1, z) || !cells.passable(x, y, nz) || !cells.passable(x, y + 1, nz))) continue;
          relax(i, nx, y, nz, len * UNKNOWN_FACTOR, 2);
          continue;
        }
        if (sumDist(nx, nz) > reachKnown) {
          seen.pruned = true;
          continue;
        }
        if (unknown) {
          // out of the unknown: onto the standable cell nearest the height it was crossed at
          let ny: number | undefined;
          for (let d = 0; d <= ENTER_RANGE && ny === undefined; d++) {
            if (cells.stand(nx, y + d, nz)) ny = y + d;
            else if (d > 0 && cells.stand(nx, y - d, nz)) ny = y - d;
          }
          if (ny === undefined || refused?.(nx, ny, nz)) continue;
          relax(i, nx, ny, nz, len * UNKNOWN_FACTOR + Math.abs(ny - y), cells.stand(nx, ny, nz) === 2 ? 4 : 0);
          continue;
        }
        if (diag) {
          // level only, both corners open at the feet and the head
          if (!cells.passable(nx, y, z) || !cells.passable(nx, y + 1, z) || !cells.passable(x, y, nz) || !cells.passable(x, y + 1, nz)) continue;
          const k = cells.stand(nx, y, nz);
          if (k && !refused?.(nx, y, nz)) relax(i, nx, y, nz, enter(nx, y, nz, len, k), k === 2 ? 4 : 0);
          continue;
        }
        // level
        const lv = cells.stand(nx, y, nz);
        if (lv) {
          if (!refused?.(nx, y, nz)) relax(i, nx, y, nz, enter(nx, y, nz, len, lv), lv === 2 ? 4 : 0);
          continue;
        }
        // one up: the head room over the start for the jump
        const up = cells.stand(nx, y + 1, nz);
        if (up) {
          if (cells.passable(x, y + 2, z) && !refused?.(nx, y + 1, nz)) relax(i, nx, y + 1, nz, enter(nx, y + 1, nz, len, up) - len + STEP_UP_COST, up === 2 ? 4 : 0);
          continue;
        }
        // down 1 to 3: the cells the body falls through free
        if (!cells.passable(nx, y, nz) || !cells.passable(nx, y + 1, nz)) continue;
        for (let d = 1; d <= 3; d++) {
          if (!cells.passable(nx, y - d, nz)) break;
          const dn = cells.stand(nx, y - d, nz);
          if (dn) {
            if (!refused?.(nx, y - d, nz)) relax(i, nx, y - d, nz, enter(nx, y - d, nz, len, dn) - len + DROP_COSTS[d]!, dn === 2 ? 4 : 0);
            break;
          }
        }
      }
      if (expanded >= maxNodes) {
        limit = `${maxNodes} nodes`;
        break;
      }
      if (expanded % CLOCK_EVERY !== 0) continue;
      const now = coarseClock.now();
      if (now - sliceStart >= SLICE_MS) {
        searchMs += now - sliceStart;
        if (searchMs >= maxMs) {
          limit = `${maxMs} ms`;
          break;
        }
        await yieldLoop();
        sliceStart = coarseClock.now();
      }
    }
  } catch (e) {
    return base('none', `ground search failed: ${e instanceof Error ? e.message : String(e)}`, expanded);
  }
  searchMs += coarseClock.now() - sliceStart;
  const ms = searchMs;
  if (done >= 0) return assemble(nodes, done, req, start, goal, 'found', undefined, expanded, ms);
  if (!limit) return { ...base('none', `no way on the ground to ${fmt(goal)} (${expanded} cells expanded)`, expanded), ms };
  if (best === root) return { ...base('partial', `search limit hit (${limit}) with no progress from the start`, expanded), ms };
  const d = Math.round(Math.hypot(nodes.x[best]! + 0.5 - goal.x, nodes.z[best]! + 0.5 - goal.z));
  return assemble(nodes, best, req, start, goal, 'partial', `search limit hit (${limit}): corridor ends ${d} blocks from the goal`, expanded, ms);
}

/** A ground waypoint's synthetic portal: the cell it stands on, so the walk's feedback finds it again. */
export function groundPortal(dim: number, x: number, y: number, z: number, known: boolean): Portal {
  const c = { x, y, z };
  return { id: `${dim}:g:${x}:${y}:${z}`, a: '', b: '', axis: 'y', min: c, max: { ...c }, center: { x: x + 0.5, y, z: z + 0.5 }, clearance: { height: 2, width: 1 }, floorY: y, known: known ? 'known' : 'unknown' };
}

/** The cell of a ground portal's id (`dim:g:x:y:z`), or undefined for any other portal. */
export function groundCell(id: string): Vec3 | undefined {
  const m = /^-?\d+:g:(-?\d+):(-?\d+):(-?\d+)$/.exec(id);
  return m ? { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) } : undefined;
}

function assemble(nodes: Nodes, end: number, req: GroundRequest, start: Vec3, goal: Vec3, status: 'found' | 'partial', reason: string | undefined, expanded: number, ms: number): Corridor {
  const chain: number[] = [];
  for (let i = end; i >= 0; i = nodes.parent[i]!) chain.push(i);
  chain.reverse();
  const waypoints: Vec3[] = [{ ...start }];
  const portals: Portal[] = [];
  let blocks = 0;
  let unknown = 0;
  let since = 0;
  for (let k = 1; k < chain.length; k++) {
    const a = chain[k - 1]!;
    const b = chain[k]!;
    const d = Math.hypot(nodes.x[b]! - nodes.x[a]!, nodes.y[b]! - nodes.y[a]!, nodes.z[b]! - nodes.z[a]!);
    blocks += d;
    since += d;
    const unk = (nodes.flags[b]! & 2) !== 0;
    if (unk) unknown += d;
    const last = k === chain.length - 1;
    if (since >= WAYPOINT_SPACING || last) {
      since = 0;
      const x = nodes.x[b]!;
      const y = nodes.y[b]!;
      const z = nodes.z[b]!;
      if (last && status === 'found') waypoints.push({ ...goal });
      else waypoints.push({ x: x + 0.5, y, z: z + 0.5 });
      portals.push(groundPortal(req.dim, x, y, z, !unk));
    }
  }
  if (waypoints.length === 1) waypoints.push(status === 'found' ? { ...goal } : { ...start });
  const to = waypoints[waypoints.length - 1]!;
  const cost = nodes.g[end]! * WALK_TICKS;
  return {
    status,
    start,
    goal,
    dim: req.dim,
    legs: [
      {
        mode: 'walk',
        from: { ...start },
        to: { ...to },
        portals,
        volumes: [],
        waypoints,
        blocks,
        cost,
        unknownFraction: blocks > 0 ? unknown / blocks : 0,
        minClearance: { height: 2, width: 1 },
      },
    ],
    blocks,
    cost,
    unknownFraction: blocks > 0 ? unknown / blocks : 0,
    ...(reason ? { reason } : {}),
    expanded,
    ms,
    revision: req.revision,
  };
}

const fmt = (p: Vec3): string => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
