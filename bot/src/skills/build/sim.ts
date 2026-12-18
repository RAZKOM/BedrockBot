// The builder's view of the world (wave 9, Track AL; docs/build.md "Order rules"): the world model
// with the build's own changes laid over it (placed and dug cells), and the rules for where the bot
// may stand to work on a cell. Shared by the planner (plan.ts, on a simulated copy) and the runner
// (runner.ts, on the live world model).
//
//   stand f     feet cell f and head cell f+1 free (no collision box, no liquid), not cells the build
//               fills later (`blocked`), a full block top under the feet (f-1), no lava / fire / cactus
//               ... next to the body; Track B42: for a step's stand (`half`), a bottom half (a bottom slab) in the
//               feet cell itself is a floor too: the feet half a block up, the eye with them, the head in f+2
//   reach       eye (f + 0.5, f.y + 1.62, f + 0.5) to the target's centre <= 4.5, the target not in
//               the body (f or f+1) and, for digging, not the block under the feet; for placing, a
//               clickable neighbour of the target within the click reach (5, eye to its closest point)
//   reachable   stands joined by 4-neighbour steps of at most one block up or down (both ways walkable,
//               so the bot never ends in a hole it cannot leave), seeded from the bot and from every
//               stand on the edge of the work area (assumed reachable from outside)
import { closestDistance, cornerDistance, DEFAULT_CLICK_REACH, REPLACEABLE, SERVER_CLICK_REACH, sneakClickable } from '../place/place.ts';
import { EYE_HEIGHT } from '../dig/look.ts';
import type { Vec3 } from '../../world/types.ts';
import { chooseClick, type ClickChoice, type Placement } from './states.ts';
import { add, key, type Cell } from './types.ts';

/** A block as the builder reads it (world/types BlockInfo satisfies it). */
export interface BlockLike {
  name: string;
  boxes: readonly (readonly number[])[];
  hardness?: number;
  /** Track B1: the block's states (the runner verifies them). */
  states?: Readonly<Record<string, unknown>>;
}

export interface BlockReader {
  blockAt(p: Cell): BlockLike | undefined;
}

/** Eye-to-centre reach for choosing where to stand (docs/build.md). */
export const BUILD_REACH = 4.5;

const AIR: BlockLike = { name: 'air', boxes: [] };
const SOLID: BlockLike = { name: 'scaffold', boxes: [[0, 0, 0, 1, 1, 1]] };

const LIQUID = /(^|_)(water|lava)$/;
/** Blocks that hurt or trap a body standing next to / in them. */
const HAZARD = /^(lava|flowing_lava|fire|soul_fire|magma|campfire|soul_campfire|cactus|sweet_berry_bush|wither_rose|web|powder_snow|pointed_dripstone)$/;

export function isLiquid(b: BlockLike | undefined): boolean {
  return !!b && LIQUID.test(b.name);
}

/** Air-like: no collision box and not a liquid. */
export function passable(b: BlockLike | undefined): boolean {
  return !!b && b.name !== 'unknown' && b.boxes.length === 0 && !isLiquid(b);
}

/**
 * The top a body stands on: the highest box top, when a box at that top covers the cell's centre (the goto's floor rule,
 * terrain/classify.ts `floorShape`); undefined otherwise. Track B9 (decision 0134): an open trapdoor's panel is 1 high at
 * one side of its cell: taken as a floor, it gave a room a way out the goto did not have (the bot was shut in).
 */
function floorTop(b: BlockLike | undefined): number | undefined {
  if (!b || b.boxes.length === 0 || b.name === 'unknown' || HAZARD.test(b.name)) return undefined;
  let top = 0;
  for (const bx of b.boxes) top = Math.max(top, bx[4] ?? 0);
  const covers = b.boxes.some((bx) => (bx[4] ?? 0) === top && (bx[0] ?? 0) <= 0.5 && (bx[3] ?? 1) >= 0.5 && (bx[2] ?? 0) <= 0.5 && (bx[5] ?? 1) >= 0.5);
  return covers ? top : undefined;
}

/** A full-height top to stand on (slabs at the bottom half, fences and walls are not used). */
export function standTop(b: BlockLike | undefined): boolean {
  const top = floorTop(b);
  return top !== undefined && top > 0.9 && top <= 1.0001;
}

/**
 * Track B9 (decision 0134): a bottom half's top (a slab, a stair's low half): no stand of the plan (its eye would be half
 * a block lower than the plan's), but a walk crosses it (half a step up and down). A line of slabs on a floor walled the
 * floor's middle off from every walk the plan knew (a house's second layer, 307 cells out of reach).
 */
export function halfTop(b: BlockLike | undefined): boolean {
  const top = floorTop(b);
  return top !== undefined && top > 0.4 && top < 0.6;
}

/**
 * Track B42: a bottom half (a bottom slab) in feet cell `f` itself is the floor the body stands on, the feet half a block
 * up (the navigator's own node for it: its feet cell is the slab's): the cell over it free, and the one over that free
 * where the head (1.8 high from the feet) reaches into it, its lower 0.3 (a top slab there leaves it). B9 took no such
 * stand (`its eye would be half a block lower than the plan's`): a house whose floor was bottom slabs was built from
 * 8 columns of 44 blocks and its roof's middle was skipped, the same house on planks from stands alone.
 */
export function halfFloor(w: BlockReader, f: Cell): boolean {
  if (!halfTop(w.blockAt(f)) || !passable(w.blockAt(add(f, 0, 1, 0)))) return false;
  const h = w.blockAt(add(f, 0, 2, 0));
  return passable(h) || (!!h && h.name !== 'unknown' && !isLiquid(h) && h.boxes.every((bx) => (bx[1] ?? 0) >= HEAD_IN_HALF));
}

/** Track B42: how far the head of a body on a bottom slab reaches into the cell two over its feet cell (2.3 - 2). */
export const HEAD_IN_HALF = 0.3;

/** Track B9: a feet cell a walk passes through: as canStand, on a half top (halfTop) as well as a full one. */
export function canCross(w: BlockReader, f: Cell, r: StandRules = {}): boolean {
  if (canStand(w, f, r)) return true;
  const head = add(f, 0, 1, 0);
  if (r.isBlocked?.(f) || r.isBlocked?.(head)) return false;
  if (!passable(w.blockAt(f)) || !passable(w.blockAt(head)) || !halfTop(w.blockAt(add(f, 0, -1, 0)))) return false;
  for (const s of SIDES) {
    for (const dy of [0, 1]) {
      const b = w.blockAt(add(f, s.x, dy, s.z));
      if (b && HAZARD.test(b.name)) return false;
    }
  }
  return true;
}

/** Track B11: the highest top of a block a body stands on inside its own feet cell (a carpet 1/16, a snow layer 1/8). */
export const LOW_TOP = 0.13;

/**
 * Track B11 (decision 0136): a feet cell is free for a body: air-like, or a low block lying on the floor (a carpet, a
 * layer of snow: every box of it at most LOW_TOP high, nothing that hurts). A body walks and stands on a carpet; taken
 * as a block in the way, a carpeted room had no stand at all once its carpet was down, and what goes over the carpet
 * (lamps on posts, shelves on the walls) was out of reach for good.
 */
export function feetFree(b: BlockLike | undefined): boolean {
  if (passable(b)) return true;
  return !!b && b.name !== 'unknown' && b.boxes.length > 0 && !HAZARD.test(b.name) && !isLiquid(b) && b.boxes.every((bx) => (bx[4] ?? 1) <= LOW_TOP);
}

/**
 * Track B35 (decision 0171): the blocks a body climbs, the navigator's climbers (terrain/query.ts CLIMBERS): a ladder (a
 * thin box at one side of its cell), a vine. To the stand rules a ladder is a block in the way (it has a box, and no top
 * to stand on); to a walk it is a way up and down.
 */
const CLIMBERS = /^(ladder|vine|twisting_vines|weeping_vines|cave_vines|cave_vines_body_with_berries|cave_vines_head_with_berries)$/;

export function climber(b: BlockLike | undefined): boolean {
  return !!b && CLIMBERS.test(b.name.startsWith('minecraft:') ? b.name.slice(10) : b.name);
}

/**
 * Track B35 (decision 0171): a body holds a climber with its feet in cell `f`: a climber there, the head cell free or a
 * climber too, neither a cell the build fills later. The navigator climbs such a column up and down, gets onto it from a
 * stand beside it (at its level, or over its top one up) and off it onto a floor beside (at its level or one up: off the
 * top rung onto the floor round a ladder's hole). The pagoda's storeys were joined by their own ladder only, and the plan
 * knew no walk up it: every cell of the upper floors was placed from scaffold columns outside or skipped `no stand in
 * reach (no walk from where I stood gets to one)`.
 */
export function climbBody(w: BlockReader, f: Cell, r: StandRules = {}): boolean {
  const head = add(f, 0, 1, 0);
  if (r.isBlocked?.(f) || r.isBlocked?.(head)) return false;
  if (!climber(w.blockAt(f))) return false;
  const h = w.blockAt(head);
  return passable(h) || climber(h);
}

/** Track B35: a block the navigator opens by hand and walks through (a door that is not iron, a fence gate). */
export function handOpens(b: BlockLike | undefined): boolean {
  if (!b) return false;
  const n = b.name.startsWith('minecraft:') ? b.name.slice(10) : b.name;
  return (/(^|_)door$/.test(n) && n !== 'iron_door') || n.endsWith('fence_gate');
}

/**
 * Track B35 (decision 0171): a doorway of the build a walk passes at its level: a door the navigator opens (or a fence
 * gate) in feet cell `f`, the head cell free or the door's upper half, a floor under it, neither cell one the build
 * fills later. The castle's keep was shut by its own door at its first floor: no walk of the plan got into it again, and
 * its upper floors' middles were skipped `no stand in reach (no walk from where I stood gets to one)`.
 */
export function doorWay(w: BlockReader, f: Cell, r: StandRules = {}): boolean {
  const head = add(f, 0, 1, 0);
  if (r.isBlocked?.(f) || r.isBlocked?.(head)) return false;
  if (!handOpens(w.blockAt(f))) return false;
  const h = w.blockAt(head);
  if (!passable(h) && !handOpens(h)) return false;
  const under = w.blockAt(add(f, 0, -1, 0));
  return standTop(under) || halfTop(under);
}

/** Track B9: the height the feet are at in feet cell `f` (on a full top f.y, on a half top half a block lower). */
function feetHeight(w: BlockReader, f: Cell): number | undefined {
  if (halfFloor(w, f)) return f.y + 0.5; // (Track B42: on a bottom slab in its own cell)
  if (!feetFree(w.blockAt(f)) || !passable(w.blockAt(add(f, 0, 1, 0)))) return undefined;
  const under = w.blockAt(add(f, 0, -1, 0));
  return standTop(under) ? f.y : halfTop(under) ? f.y - 0.5 : undefined;
}

/** Track B9: the highest rise a walk climbs (a jump; the goto's own limit). */
export const STEP_RISE = 1.25;
/** Track B9: how far sideways a walk from a stand must get for the stand to have a way out (wayOut). */
export const WAY_OUT = 3;
/** Track B9: the cells wayOut looks through; a pocket that big is open enough. */
export const WAY_NODES = 64;
/** Track B9: with the build's footprint, the cells wayOut looks through before it takes the stand as open. */
export const WAY_NODES_FOOT = 4096;

/** Track B9: the build's footprint (x and z): a walk that leaves it is out. */
export interface Footprint {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Track B9 (decision 0134): feet cell `f` still has a way out once a block is at `t` (taken as a full block): a walk
 * from it gets WAY_OUT blocks sideways (steps of at most STEP_RISE up, drops of up to 3), or finds more than WAY_NODES
 * cells. The cells the build fills later are still air here (the bot walks through them now). On the house the runner
 * stood in a cell the build left open (a refused one) among blocks topped with bottom slabs (a rise of 1.5), placed
 * the last block beside it from there and could not walk out again: 20 minutes of `walk: unreachable`, a shulker box
 * set down beside it never picked up again, the build stopped `cannot get` at 5 778 of 9 384.
 * With the build's footprint `foot` the walk has to leave it, grown by WAY_OUT, instead (or find more than WAY_NODES_FOOT cells): 3 blocks
 * sideways were found inside a room of 13 cells whose last pane the runner placed from inside it.
 */
export function wayOut(w: BlockReader, f: Cell, t?: Cell, foot?: Footprint): boolean {
  // (with the footprint a block farther off may still shut the room's doorway: only one off the walk's heights is passed)
  if (t && ((!foot && Math.max(Math.abs(t.x - f.x), Math.abs(t.z - f.z)) > WAY_OUT) || t.y < f.y - 1 || t.y > f.y + 2)) return true;
  // the footprint grown by WAY_OUT (a pocket just outside a wall is shut in too)
  const m = WAY_OUT;
  const out = (n: Cell): boolean => (foot ? n.x < foot.minX - m || n.x > foot.maxX + m || n.z < foot.minZ - m || n.z > foot.maxZ + m : Math.max(Math.abs(n.x - f.x), Math.abs(n.z - f.z)) >= WAY_OUT);
  const cap = foot ? WAY_NODES_FOOT : WAY_NODES;
  if (foot && out(f)) return true;
  const tk = t ? key(t) : undefined;
  const view: BlockReader = { blockAt: (p) => (tk !== undefined && key(p) === tk ? SOLID : w.blockAt(p)) };
  const seen = new Set([key(f)]);
  const queue: { c: Cell; y: number }[] = [{ c: f, y: feetHeight(view, f) ?? f.y }];
  // the queue grows while it is walked (an array's iterator sees what is pushed)
  for (const { c, y } of queue) {
    if (queue.length > cap) return true;
    // Track B35 (decision 0171): up and down a climber (the upper floors a ladder joins have their way out down it)
    if (climbBody(view, c)) {
      for (const dy of [1, -1]) {
        const n = add(c, 0, dy, 0);
        if (seen.has(key(n)) || !climbBody(view, n)) continue;
        if (out(n)) return true;
        seen.add(key(n));
        queue.push({ c: n, y: n.y });
      }
    }
    for (const s of SIDES) {
      for (const dy of [0, 1, -1, -2, -3]) {
        const n = add(c, s.x, dy, s.z);
        const k = key(n);
        if (seen.has(k)) continue;
        // (Track B35: onto a climber beside, at its level or from over its top; through a doorway at its level)
        const onto = climbBody(view, n);
        if (onto && (dy > 0 || dy < -1)) continue;
        const ny = onto || (dy === 0 && doorWay(view, n)) ? n.y : feetHeight(view, n);
        if (ny === undefined || ny - y > STEP_RISE) continue;
        if (dy > 0 && !passable(view.blockAt(add(c, 0, 2, 0)))) continue;
        let clear = true;
        for (let yy = n.y + 2; yy <= c.y + 1; yy++) if (!passable(view.blockAt({ x: n.x, y: yy, z: n.z }))) clear = false;
        if (!clear) continue;
        if (out(n)) return true;
        seen.add(k);
        queue.push({ c: n, y: ny });
      }
    }
  }
  return false;
}

/** Track B10: the cells a dig-out search (digWayOut) looks through at most. */
export const DIG_NODES = 20_000;
/** Track B10: the most cells a way out digs (a wall two thick, the head room of a step up). */
export const DIG_MAX = 8;

/** Track B10: a way out of a pocket: the cells to dig (in the order the walk meets them) and the feet cells walked. */
export interface DigWay {
  digs: Cell[];
  path: Cell[];
  /** The walk's steps from the start: the feet cell each ends in and the cells dug before it (beside the cell before). */
  steps: { to: Cell; digs: Cell[] }[];
  cost: number;
}

/**
 * Track B10 (decision 0135): the cheapest way out of a pocket, digging. The walk is wayOut's (steps of at most STEP_RISE
 * up, drops of up to 3, out of `foot` grown by WAY_OUT, or WAY_OUT sideways without it), but a cell in the way may be dug:
 * `cost(p, b)` says what digging the block `b` at `p` costs (undefined: never). A step costs 1 and each cell dug its cost;
 * at most `max` cells are dug. `strict` walks on full tops only and climbs 1 (a pocket the goto finds shut while the
 * plan's walk does not). `{ digs: [] }` when the walk gets out without digging, undefined when nothing gets out.
 */
export function digWayOut(w: BlockReader, f: Cell, foot: Footprint | undefined, cost: (p: Cell, b: BlockLike) => number | undefined, o: { max?: number; nodes?: number; strict?: boolean; out?: (n: Cell, natural: boolean) => boolean; open?: number; rise?: boolean } = {}): DigWay | undefined {
  const max = o.max ?? DIG_MAX;
  const cap = o.nodes ?? DIG_NODES;
  const m = WAY_OUT;
  const out = (n: Cell): boolean => (foot ? n.x < foot.minX - m || n.x > foot.maxX + m || n.z < foot.minZ - m || n.z > foot.maxZ + m : Math.max(Math.abs(n.x - f.x), Math.abs(n.z - f.z)) >= WAY_OUT);
  if (foot && out(f)) return { digs: [], path: [f], steps: [], cost: 0 };
  const floorOf = (n: Cell, from?: Node): number | undefined => {
    // (Track B40: a block this way dug is no floor: a stair that turned back stood on its own dug head room)
    if (from && dugOn(from, add(n, 0, -1, 0))) return undefined;
    const under = w.blockAt(add(n, 0, -1, 0));
    if (standTop(under)) return n.y;
    return !o.strict && halfTop(under) ? n.y - 0.5 : undefined;
  };
  const hazard = (n: Cell): boolean => {
    for (const s of [...SIDES, { x: 0, y: 0, z: 0 }]) {
      for (const dy of [0, 1]) {
        const b = w.blockAt(add(n, s.x, dy, s.z));
        if (b && (HAZARD.test(b.name) || (dy >= 0 && s.x === 0 && s.z === 0 && isLiquid(b)))) return true;
      }
    }
    return false;
  };
  interface Node {
    c: Cell;
    y: number;
    g: number;
    dug: number;
    prev: Node | undefined;
    digs: Cell[];
  }
  /** Track B40: whether the way to `n` dug `p` already (the search reads the world as it was). */
  const dugOn = (n: Node, p: Cell): boolean => {
    for (let k: Node | undefined = n; k; k = k.prev) for (const d of k.digs) if (d.x === p.x && d.y === p.y && d.z === p.z) return true;
    return false;
  };
  const rise = o.strict ? 1 : STEP_RISE;
  const best = new Map<string, number>();
  const start: Node = { c: f, y: (o.strict ? floorOf(f) : feetHeight(w, f)) ?? f.y, g: 0, dug: 0, prev: undefined, digs: [] };
  // a small binary heap on g
  const heap: Node[] = [start];
  const push = (n: Node): void => {
    heap.push(n);
    for (let i = heap.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (heap[p]!.g <= heap[i]!.g) break;
      [heap[p], heap[i]] = [heap[i]!, heap[p]!];
      i = p;
    }
  };
  const pop = (): Node | undefined => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length && last) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let s = i;
        if (l < heap.length && heap[l]!.g < heap[s]!.g) s = l;
        if (r < heap.length && heap[r]!.g < heap[s]!.g) s = r;
        if (s === i) break;
        [heap[s], heap[i]] = [heap[i]!, heap[s]!];
        i = s;
      }
    }
    return top;
  };
  best.set(key(f), 0);
  let expanded = 0;
  // the cells a walk reaches without digging: past wayOut's cap the pocket is open enough
  let open = 0;
  const openCap = o.open ?? (foot ? WAY_NODES_FOOT : WAY_NODES);
  const done = (n: Node): DigWay => {
    const path: Cell[] = [];
    const digs: Cell[] = [];
    const seen = new Set<string>();
    const chain: Node[] = [];
    for (let k: Node | undefined = n; k; k = k.prev) chain.push(k);
    chain.reverse();
    const steps: { to: Cell; digs: Cell[] }[] = [];
    for (const k of chain) {
      path.push(k.c);
      const own: Cell[] = [];
      for (const d of k.digs) {
        if (seen.has(key(d))) continue;
        seen.add(key(d));
        digs.push(d);
        own.push(d);
      }
      if (k.prev) steps.push({ to: k.c, digs: own });
    }
    return { digs, path, steps, cost: n.g };
  };
  for (let cur = pop(); cur; cur = pop()) {
    if ((best.get(key(cur.c)) ?? Infinity) < cur.g) continue;
    // (Track B40 `o.out`: the caller's end, told whether the step into the cell dug nothing)
    if (o.out ? cur.prev !== undefined && o.out(cur.c, cur.digs.length === 0) : out(cur.c)) return done(cur);
    if (cur.dug === 0 && ++open > openCap) return { digs: [], path: [f], steps: [], cost: 0 };
    if (++expanded > cap) return undefined;
    // Track B35 (decision 0171): up and down a climber, nothing dug
    if (climbBody(w, cur.c)) {
      for (const dy of [1, -1]) {
        const n = add(cur.c, 0, dy, 0);
        if (!climbBody(w, n) || hazard(n)) continue;
        const k = key(n);
        if ((best.get(k) ?? Infinity) <= cur.g + 1) continue;
        best.set(k, cur.g + 1);
        push({ c: n, y: n.y, g: cur.g + 1, dug: cur.dug, prev: cur, digs: [] });
      }
    }
    for (const s of SIDES) {
      for (const dy of [0, 1, -1, -2, -3]) {
        const n = add(cur.c, s.x, dy, s.z);
        // (Track B35: onto a climber beside, at its level or from over its top; a doorway's door is opened, never dug)
        const onto = climbBody(w, n);
        if (onto && dy !== 0 && dy !== -1) continue;
        const ny = onto || (dy === 0 && doorWay(w, n)) ? n.y : floorOf(n, cur);
        if (ny === undefined || ny - cur.y > rise || hazard(n)) continue;
        // what must be free: the body at n, the head room over the start of a jump, the column the body drops through
        const clear: Cell[] = [add(n, 0, 1, 0), n];
        if (dy > 0) clear.unshift(add(cur.c, 0, 2, 0));
        for (let yy = n.y + 2; yy <= cur.c.y + 1; yy++) clear.unshift({ x: n.x, y: yy, z: n.z });
        let g = cur.g + 1;
        let dug = cur.dug;
        const digs: Cell[] = [];
        let ok = true;
        for (const p of clear) {
          const b = w.blockAt(p);
          // (Track B11: a carpet in the feet cell is no block in the way: 3 carpets of a house were dug `to get out`)
          // (Track B35: nor a ladder: the body passes and holds it; nor a door a hand opens)
          if (passable(b) || climber(b) || handOpens(b) || (p === n && feetFree(b)) || dugOn(cur, p)) continue;
          if (!b || isLiquid(b)) {
            ok = false;
            break;
          }
          const c = cost(p, b);
          if (c === undefined) {
            ok = false;
            break;
          }
          g += c;
          dug++;
          digs.push(p);
        }
        // (Track RF34 `o.rise`: a step that digs goes up: a level or downward one dug is a tunnel, no way out of a pit)
        if (!ok || dug > max || (o.rise && digs.length > 0 && dy <= 0)) continue;
        const k = key(n);
        if ((best.get(k) ?? Infinity) <= g) continue;
        best.set(k, g);
        push({ c: n, y: ny, g, dug, prev: cur, digs });
      }
    }
  }
  return undefined;
}

/** Track B40: the cells a pit's walk (pitCells) looks through at most: a pocket any larger is no pit. */
export const PIT_NODES = 4096;
/**
 * Track B40: the deepest pit (blocks from its floor to the ground beside it) the steps cut out of it climb (pitWayOut):
 * a straight side 6 high takes 12 digs (2 for the first step, 3 for each step on, 1 at the top). Track B41: 10 (a side
 * 10 high takes 22 digs in an open pit, a shaft 2 x 2 a stair that turns of about 30).
 */
export const PIT_RISE = 10;
/** Track B40: the most cells the steps cut out of a pit dig (Track B41: 32, B40's 16 climbed a side of 6 at most). */
export const PIT_DIGS = 32;
/**
 * Track B41: the deepest pit the column out of it climbs (pitColumn), as high as the last resort's column of the planner
 * (plan.ts COLUMN_LAST): a block a level, each dug from the next one up. The bridge planner builds pillars in pits up to
 * this deep (design/bridge.ts): one the bot can cut no steps out of it leaves by the column.
 */
export const PIT_CLIMB = 16;
/**
 * Track B42: the deepest pit the runner's column out of it climbs (pitColumn's default): the build height of the world
 * (the bottom of the overworld to its top), so any pit to bedrock. B41 stopped at PIT_CLIMB, and a pit 40 deep held the
 * bot on its floor for good (`walk: unreachable`). There are no rest landings: the column is a block a level, each dug
 * from the next one up, the fall guard's bucket held from STEP_DROP up, and it is not started with fewer blocks carried
 * than its levels.
 */
export const PIT_DEEP = 384;

/**
 * Track B40: the pocket a walk from `f` gets around (steps of 1 up on full tops, drops of up to 3, climbers and
 * doorways: digWayOut's strict walk), or undefined when it holds more than `nodes` cells (no pit).
 */
export function pitCells(w: BlockReader, f: Cell, nodes = PIT_NODES): Set<string> | undefined {
  const floorOf = (n: Cell): boolean => feetFree(w.blockAt(n)) && passable(w.blockAt(add(n, 0, 1, 0))) && standTop(w.blockAt(add(n, 0, -1, 0)));
  const seen = new Set([key(f)]);
  const queue: Cell[] = [f];
  for (const c of queue) {
    if (seen.size > nodes) return undefined;
    if (climbBody(w, c)) {
      for (const dy of [1, -1]) {
        const n = add(c, 0, dy, 0);
        if (!seen.has(key(n)) && climbBody(w, n)) {
          seen.add(key(n));
          queue.push(n);
        }
      }
    }
    for (const s of SIDES) {
      for (const dy of [0, 1, -1, -2, -3]) {
        const n = add(c, s.x, dy, s.z);
        if (seen.has(key(n))) continue;
        const onto = climbBody(w, n);
        if (onto ? dy !== 0 && dy !== -1 : !(dy === 0 && doorWay(w, n)) && !floorOf(n)) continue;
        if (dy > 0 && !passable(w.blockAt(add(c, 0, 2, 0)))) continue;
        let clear = true;
        for (let yy = n.y + 2; yy <= c.y + 1; yy++) if (!passable(w.blockAt({ x: n.x, y: yy, z: n.z }))) clear = false;
        if (!clear) continue;
        seen.add(key(n));
        queue.push(n);
      }
    }
  }
  return seen;
}

/**
 * Track B40 (decision 0171 addendum 2): the way out of a pit no walk leaves, by steps cut into its side: digWayOut's
 * strict walk from `f` (steps of 1 up, the goto's own limit) that may dig what `cost` allows, at most PIT_DIGS cells,
 * to a cell higher than every cell of the pit that it walks into without digging (the ground beside the pit). On the
 * test server a bridge's pillars were built from the floor of a dry gap 3 deep, and the bot stood there for good: no
 * walk climbs 3 (`I seem to be stuck`). Undefined when `f` is in no pit (pitCells), when `goals` (the feet cells the
 * walk went for) are given and none lies higher than the pit, or when no such way is found.
 */
export function pitWayOut(w: BlockReader, f: Cell, cost: (p: Cell, b: BlockLike) => number | undefined, goals?: readonly Cell[]): DigWay | undefined {
  const pit = pitCells(w, f);
  if (!pit) return undefined;
  let top = -Infinity;
  for (const k of pit) top = Math.max(top, parseKey(k).y);
  if (goals && !goals.some((g) => g.y > top && !pit.has(key(g)))) return undefined;
  // Track RF34: the way rises to the pit's rim (pitRim), each step that digs a level up: on the Realm a shaft 1 x 1, 30
  // deep, had a cave 6 off at its floor's level, and the steps were a tunnel of 26 digs at the floor's level into the
  // cave (any cell over the floor counted as out), then 5 more rounds of steps in the cave and a climb on 7 blocks
  const rim = Math.max(top + 1, pitRim(w, pit) ?? -Infinity);
  const way = digWayOut(w, f, undefined, cost, { strict: true, max: PIT_DIGS, open: Infinity, rise: true, out: (n, natural) => natural && !pit.has(key(n)) && n.y >= rim });
  return way && way.digs.length > 0 ? way : undefined;
}

/**
 * Track RF34: the lowest rim of the pit `pit` (pitCells): the feet's level of the lowest stand outside it beside one of
 * its cells, over the cell, with the column over the cell open up to it (the body rises in it); undefined when every
 * column over the pit is shut before such a stand (a pocket under a roof: its rim is no level).
 */
export function pitRim(w: BlockReader, pit: ReadonlySet<string>, max = PIT_DEEP): number | undefined {
  let rim: number | undefined;
  for (const k of pit) {
    const c = parseKey(k);
    for (let y = c.y + 1; y - c.y <= max && (rim === undefined || y < rim); y++) {
      if (y >= c.y + 2 && !passable(w.blockAt({ x: c.x, y, z: c.z }))) break;
      if (SIDES.some((s) => {
        const o = { x: c.x + s.x, y, z: c.z + s.z };
        return !pit.has(key(o)) && canStand(w, o);
      })) {
        rim = y;
        break;
      }
    }
  }
  return rim;
}

/** Track RF34: the pit `f` is in (pitCells) is a narrow shaft: its cells within 2 x 2 sideways. */
export function narrowPit(w: BlockReader, f: Cell): boolean {
  const pit = pitCells(w, f);
  if (!pit) return false;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const k of pit) {
    const c = parseKey(k);
    x0 = Math.min(x0, c.x);
    x1 = Math.max(x1, c.x);
    z0 = Math.min(z0, c.z);
    z1 = Math.max(z1, c.z);
  }
  return x1 - x0 <= 1 && z1 - z0 <= 1;
}

/** Track B41: a column out of a pit (pitColumn): two cells of its floor beside its wall, the blocks, the stand on the rim. */
export interface PitColumn {
  /** The floor cell the bot starts from and the one beside it (both against the wall). */
  a: Cell;
  b: Cell;
  /** Block i, in b, a, b, ... by turns, each a level higher than the one before (from the floor's level up). */
  blocks: Cell[];
  /** The stand on the rim the bot steps up onto from the last block. */
  rim: Cell;
}

/**
 * Track B41 (decision 0171 addendum 4): the way out of a pit whose sides the bot may not dig (sand over them, a player's
 * blocks) or that is deeper than the steps cut out of it climb (pitWayOut): a column of scaffold in two cells of its
 * floor side by side against its wall, built a block at a time by turns (the block beside the feet at their level, the
 * bot steps up onto it, the block it came from dug from there: never more than two out, nothing left), until the rim
 * of the wall is a step up beside it. Each block goes on the wall's face; the cells over the two are open to a block
 * over the rim. Undefined when `f` is in no pit, when `goals` are given and none lies higher than the pit, or when no
 * two such cells are found (the pit up to `max` deep: Track B42, PIT_DEEP; B41's PIT_CLIMB): the nearest pair to `f`
 * first, the shallowest rim first.
 */
export function pitColumn(w: BlockReader, f: Cell, goals?: readonly Cell[], max = PIT_DEEP): PitColumn | undefined {
  const pit = pitCells(w, f);
  if (!pit) return undefined;
  let top = -Infinity;
  for (const k of pit) top = Math.max(top, parseKey(k).y);
  if (goals && !goals.some((g) => g.y > top && !pit.has(key(g)))) return undefined;
  const open = (c: Cell): boolean => passable(w.blockAt(c));
  let best: { col: PitColumn; score: number } | undefined;
  for (const k of pit) {
    const a = parseKey(k);
    if (!canStand(w, a)) continue;
    for (const s of SIDES) {
      const b = add(a, s.x, 0, s.z);
      if (!pit.has(key(b)) || !canStand(w, b)) continue;
      // the wall: the side across the pair (either way), a face beside both cells at every level up to the rim
      for (const side of [{ x: s.z, z: s.x }, { x: -s.z, z: -s.x }]) {
        let rim: number | undefined;
        for (let y = a.y; y - a.y <= max; y++) {
          const wa = { x: a.x + side.x, y, z: a.z + side.z };
          const wb = { x: b.x + side.x, y, z: b.z + side.z };
          if (y > a.y + 1 && canStand(w, wa) && canStand(w, wb) && !pit.has(key(wa)) && !pit.has(key(wb))) {
            rim = y;
            break;
          }
          if (!clickable(w.blockAt(wa)) || !clickable(w.blockAt(wb))) break;
          if (y > a.y && (!open({ x: a.x, y, z: a.z }) || !open({ x: b.x, y, z: b.z }))) break;
        }
        if (rim === undefined || rim <= top) continue;
        // the head room over the last block's stand and over the step up onto the rim
        if (![rim, rim + 1].every((y) => open({ x: a.x, y, z: a.z }) && open({ x: b.x, y, z: b.z }))) continue;
        const blocks: Cell[] = [];
        for (let i = 0; i <= rim - a.y - 2; i++) blocks.push({ x: i % 2 === 0 ? b.x : a.x, y: a.y + i, z: i % 2 === 0 ? b.z : a.z });
        const last = blocks.at(-1)!;
        const score = (rim - a.y) * 4 + Math.abs(a.x - f.x) + Math.abs(a.z - f.z);
        if (!best || score < best.score) best = { col: { a, b, blocks, rim: { x: last.x + side.x, y: rim, z: last.z + side.z } }, score };
      }
    }
  }
  return best?.col;
}

/** Track B42: the fewest levels a clear digs under the ground beside it before it keeps a stair (keptStair). */
export const STAIR_KEEP = 6;
/** Track B42: blocks a stair of a clear never stands on: they fall once the cell under them is dug (plan.ts GRAVITY_RE). */
const FALLS = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|[a-z_]+_concrete_powder|anvil|chipped_anvil|damaged_anvil|dragon_egg)$/;

/** Track B42: the stair a clear keeps (keptStair): a step a level from the box's bottom up, and the stand beside the top one. */
export interface KeptStair {
  /** Step i at the box's bottom level + i, each beside the one under it. */
  steps: Cell[];
  /** The stand outside the box, a step up from the top step (feet over it level with the ground). */
  out: Cell;
}

/**
 * Track B42 (decision 0171 addendum 6): the way out a clear that digs a pit keeps as it goes down: one cell of the box's
 * edge at each level, round its edge a cell a level (a spiral stair of its own blocks), each step up from the one under
 * it, the top one beside a stand outside the box on the ground. The main dig leaves those cells; once the rest is dug
 * the bot climbs them and digs them from the bottom up, each from the step over it and the top one from the ground. B41
 * dug a shaft 40 deep whole and ended on its floor: no walk climbs out, the steps cut out of it stop at PIT_RISE and
 * the column needs blocks carried. Undefined for a box less than STAIR_KEEP levels under the ground beside it, one with
 * a side of 1 (no stair turns in it: the pit's column gets the bot out), or when no turn of the ring has a step at
 * every level that holds (a full block that does not fall, no liquid beside it): the nearest out stand to `start` wins.
 */
export function keptStair(w: BlockReader, box: Area, start: Cell): KeptStair | undefined {
  const sx = box.max.x - box.min.x + 1;
  const sz = box.max.z - box.min.z + 1;
  if (sx < 2 || sz < 2) return undefined;
  // the ring of the box's edge, cell by cell round it (each beside the one before, the last beside the first)
  const ring: [number, number][] = [];
  for (let x = box.min.x; x < box.max.x; x++) ring.push([x, box.min.z]);
  for (let z = box.min.z; z < box.max.z; z++) ring.push([box.max.x, z]);
  for (let x = box.max.x; x > box.min.x; x--) ring.push([x, box.max.z]);
  for (let z = box.max.z; z > box.min.z; z--) ring.push([box.min.x, z]);
  const n = ring.length;
  const holds = (c: Cell): boolean => {
    const b = w.blockAt(c);
    if (!b || !standTop(b) || (b.hardness ?? 0) < 0 || FALLS.test(b.name.replace(/^minecraft:/, ''))) return false;
    return !NEIGHBOURS6.some((d) => isLiquid(w.blockAt(add(c, d.x, d.y, d.z))));
  };
  const inBox = (c: Cell): boolean => c.x >= box.min.x && c.x <= box.max.x && c.z >= box.min.z && c.z <= box.max.z;
  let best: { s: KeptStair; d: number } | undefined;
  for (let top = box.max.y; top - box.min.y + 1 >= STAIR_KEEP; top--) {
    for (const dir of [1, -1]) {
      for (let off = 0; off < n; off++) {
        const at = (y: number): Cell => {
          const [x, z] = ring[(((off + dir * (top - y)) % n) + n) % n]!;
          return { x, y, z };
        };
        const last = at(top);
        let out: Cell | undefined;
        let d = Infinity;
        for (const s of SIDES) {
          const o = add(last, s.x, 1, s.z);
          if (inBox(o) || !canStand(w, o)) continue;
          const dd = Math.abs(o.x - start.x) + Math.abs(o.y - start.y) + Math.abs(o.z - start.z);
          if (dd < d) {
            d = dd;
            out = o;
          }
        }
        if (!out || (best && d >= best.d)) continue;
        const steps: Cell[] = [];
        let ok = true;
        for (let y = box.min.y; y <= top && ok; y++) {
          const c = at(y);
          ok = holds(c);
          steps.push(c);
        }
        if (ok) best = { s: { steps, out }, d };
      }
    }
    if (best) return best.s;
  }
  return undefined;
}

/** Track B43: a wall face a ladder hangs on: a full cube that a click places against (plan.ts wallFace). */
export function ladderWall(b: BlockLike | undefined): boolean {
  return clickable(b) && b!.boxes.length === 1 && b!.boxes[0]!.every((v, i) => v === (i < 3 ? 0 : 1));
}

/** Track B43: the way out of a shaft 1 wide (shaftOut). */
export interface ShaftOut {
  /** The shaft's floor cell (the feet). */
  floor: Cell;
  /** The stand on the ground beside the shaft, a step up from the feet's last cell in it (rim.y - 1). */
  rim: Cell;
  /** Blocks a pillar puts under the feet, from the floor to a step under the rim: rim.y - 1 - floor.y. */
  levels: number;
  /** The shaft is open over the pillar's jumps: every cell of it up to two over the last one's feet (rim.y + 1). */
  open: boolean;
  /**
   * The wall ladders hang on, the rim on its top: `side` from the shaft to the wall, `cells` the shaft's cells from the
   * floor up to the one under the rim (rim.y - 1), each with a full block beside it on that side.
   */
  ladder?: { side: Cell; cells: Cell[] };
}

/**
 * Track B43 (decision 0171 addendum 7): the way out of a shaft one cell wide that no walk leaves, no steps cut up its
 * side reach (pitWayOut: deeper than PIT_RISE) and no column of two cells fits (pitColumn): the bot's feet `f` on its
 * floor, every cell of the pocket a walk from it gets around in the column over `f`, the column open up to a level where
 * a cell beside it is a stand outside the pocket (the rim, two or more over the feet). Undefined when `f` is in no such
 * shaft, when the column is shut under a rim, or when `goals` are given and none lies higher than the pocket. The rim
 * whose wall carries ladders the whole way first, then the one nearest the first goal.
 */
export function shaftOut(w: BlockReader, f: Cell, goals?: readonly Cell[], max = PIT_DEEP): ShaftOut | undefined {
  if (!canStand(w, f)) return undefined;
  const pit = pitCells(w, f);
  if (!pit) return undefined;
  let top = -Infinity;
  for (const k of pit) {
    const c = parseKey(k);
    if (c.x !== f.x || c.z !== f.z) return undefined;
    top = Math.max(top, c.y);
  }
  if (goals && !goals.some((g) => g.y > top && !pit.has(key(g)))) return undefined;
  const col = (y: number): Cell => ({ x: f.x, y, z: f.z });
  for (let y = f.y + 2; y - f.y <= max; y++) {
    if (!passable(w.blockAt(col(y)))) return undefined;
    const rims = SIDES.map((s) => ({ s, o: add(col(y), s.x, 0, s.z) })).filter(({ o }) => canStand(w, o) && !pit.has(key(o)));
    if (!rims.length) continue;
    const cellsOn = (s: Cell): Cell[] | undefined => {
      const cells: Cell[] = [];
      for (let yy = f.y; yy < y; yy++) {
        if (!ladderWall(w.blockAt({ x: f.x + s.x, y: yy, z: f.z + s.z }))) return undefined;
        cells.push(col(yy));
      }
      return cells;
    };
    const g = goals?.[0];
    const far = (o: Cell): number => (g ? Math.abs(o.x - g.x) + Math.abs(o.z - g.z) : 0);
    const scored = rims.map((r) => ({ ...r, cells: cellsOn(r.s) })).sort((a, b) => Number(!a.cells) - Number(!b.cells) || far(a.o) - far(b.o));
    const best = scored[0]!;
    return {
      floor: f,
      rim: best.o,
      levels: y - 1 - f.y,
      open: passable(w.blockAt(col(y + 1))),
      ...(best.cells ? { ladder: { side: best.s, cells: best.cells } } : {}),
    };
  }
  return undefined;
}

/** Track B11: the cells the reach proof (walkReach) looks at most; past that a goal counts as reachable. */
export const REACH_NODES = 80_000;
/** Track B11: the natural blocks a goto digs on its way at most (its own escalation: navigator `dig up to 12`). */
export const REACH_DIGS = 12;
/** Track B11: the longest jump over a gap the proof allows (cells from take-off to landing). */
export const REACH_JUMP = 4;
/** Track B11: how far over the reach box's top the proof looks for ground a walk could come down from. */
export const HIGH_SCAN = 64;
/** Blocks a body climbs or swims up through. */
const CLIMB = /ladder|vine|scaffolding|(^|_)water$|bubble_column|kelp|seagrass|cave_vines|weeping|twisting/;
/** Blocks a walk opens or passes (doors, trapdoors, gates). */
const OPENS = /door|fence_gate/;

/**
 * Track B11 (decision 0136): a walk from feet cell `f` may get to one of `goals` (feet cells): an over-estimate of what
 * the goto can do, so a set back (the cells the flood reached, none of them a goal) proves that no walk gets there, and
 * the runner plans none (on the house a walk to the upper floor's stands, cut off by skipped floor cells, searched
 * 125 000 nodes for 28 s before `unreachable`, three times a cell). Inside `box` every move the goto has is allowed and
 * more: steps of up to STEP_RISE (plus a little) with head room, drops of any depth, jumps over gaps of up to REACH_JUMP, ladders, vines, scaffolding and water climbed,
 * doors, trapdoors and gates passed, carpets, slabs and other low blocks stood in, and up to REACH_DIGS natural blocks
 * (`natural`) dug. Outside the box anything may happen: once the flood leaves it, every cell of the box's faces and the
 * top of every column is reached too (a walk out may come back in anywhere). `true` when a goal is reached or the flood
 * passes REACH_NODES cells. Reachability is transitive: a cell in the set reaches nothing outside it.
 */
export function walkReach(w: BlockReader, f: Cell, goals: readonly Cell[], box: Area, o: { natural?: (name: string) => boolean; nodes?: number; all?: boolean } = {}): true | Set<string> {
  // (Track B34 `all`: the flood goes on past a goal reached and gives the cells it reached: the goals among them are the
  // ones a walk may get to, the others none gets to; `true` only when it passes its cap)
  const want = new Set(o.all ? [] : goals.map(key));
  if (want.has(key(f))) return true;
  const cap = o.nodes ?? REACH_NODES;
  const nat = o.natural;
  const inBox = (p: Cell) => inArea(box, p);
  // (a cell not loaded is taken as open: the proof says no only from what it knows)
  const kind = (p: Cell): 'open' | 'dig' | 'low' | 'shut' => {
    const b = w.blockAt(p);
    if (!b || b.name === 'unknown') return 'open';
    if (b.boxes.length === 0 || CLIMB.test(b.name) || OPENS.test(b.name)) return 'open';
    if (nat?.(b.name)) return 'dig';
    const top = Math.max(...b.boxes.map((x) => x[4] ?? 0));
    return top <= 0.6 ? 'low' : 'shut';
  };
  const fullCube = (b: BlockLike | undefined): boolean => !!b && b.boxes.length === 1 && (b.boxes[0]![0] ?? 0) <= 0 && (b.boxes[0]![1] ?? 0) <= 0 && (b.boxes[0]![2] ?? 0) <= 0 && (b.boxes[0]![3] ?? 1) >= 1 && (b.boxes[0]![4] ?? 1) >= 1 && (b.boxes[0]![5] ?? 1) >= 1;
  // the cost of the body in feet cell p (its feet cell may hold a low block, its head cell must be open), or undefined
  const body = (p: Cell): number | undefined => {
    const a = kind(p);
    const h = kind(add(p, 0, 1, 0));
    if (a === 'shut' || h === 'shut' || h === 'low') return undefined;
    return (a === 'dig' ? 1 : 0) + (h === 'dig' ? 1 : 0);
  };
  // the body stands (or climbs, or swims) at p: something under the feet or in the feet cell
  const held = (p: Cell): boolean => {
    const at = w.blockAt(p);
    if (at && at.boxes.length > 0) return true;
    if (at && CLIMB.test(at.name)) return true;
    const under = w.blockAt(add(p, 0, -1, 0));
    return !under || under.boxes.length > 0 || CLIMB.test(under.name) || isLiquid(under);
  };
  // the feet's height in cell p (a low block in it: on its top; a natural block in it: dug, on the one under)
  const level = (p: Cell): number => {
    const at = w.blockAt(p);
    if (at && at.boxes.length > 0 && kind(p) === 'low') return p.y + Math.max(...at.boxes.map((x) => x[4] ?? 0));
    const under = w.blockAt(add(p, 0, -1, 0));
    if (under && under.boxes.length > 0) return p.y - 1 + Math.max(...under.boxes.map((x) => x[4] ?? 0));
    return p.y;
  };
  const dist = new Map<string, number>();
  const deque: Cell[] = [];
  let head = 0;
  let found = false;
  let escaped = false;
  let count = 0;
  const reach = (p: Cell, d: number): void => {
    if (d > REACH_DIGS) return;
    const k = key(p);
    if ((dist.get(k) ?? Infinity) <= d) return;
    dist.set(k, d);
    if (want.has(k)) found = true;
    deque.push(p);
  };
  // a body moved into column (x, z) at height y falls to the first cell it is held in
  const fall = (p: Cell, d: number): void => {
    for (let c = p, n = 0; n < 512; n++, c = add(c, 0, -1, 0)) {
      if (!inBox(c)) {
        escaped = true;
        return;
      }
      const b = body(c);
      if (b === undefined) return;
      if (held(c)) return reach(c, d + b);
    }
  };
  // a walk comes down onto the box's top only from something outside it as high (a cliff, a tree) within a jump of its
  // sides: anything at or over the top's height there (or not loaded) lets it in from above
  const high = (): boolean => {
    const r = REACH_JUMP + 2;
    for (let x = box.min.x - r; x <= box.max.x + r; x++) {
      for (let z = box.min.z - r; z <= box.max.z + r; z++) {
        if (x >= box.min.x && x <= box.max.x && z >= box.min.z && z <= box.max.z) continue;
        for (let y = box.max.y - 1; y <= box.max.y + HIGH_SCAN; y++) {
          const b = w.blockAt({ x, y, z });
          if (!b || b.name === 'unknown' || b.boxes.length > 0 || CLIMB.test(b.name)) return true;
        }
      }
    }
    return false;
  };
  const seedFaces = (): void => {
    const top = high();
    for (let x = box.min.x; x <= box.max.x; x++) {
      for (let z = box.min.z; z <= box.max.z; z++) {
        const edge = x === box.min.x || x === box.max.x || z === box.min.z || z === box.max.z;
        if (edge) for (let y = box.min.y; y <= box.max.y; y++) fall({ x, y, z }, 0);
        else if (top) fall({ x, y: box.max.y, z }, 0);
      }
    }
  };
  reach(f, 0);
  for (;;) {
    while (head < deque.length && !found) {
      const c = deque[head++]!;
      const d = dist.get(key(c)) ?? 0;
      if (++count > cap) return true;
      const lv = level(c);
      const climb = CLIMB.test(w.blockAt(c)?.name ?? '');
      // up a ladder, a vine, water
      if (climb) {
        const up = add(c, 0, 1, 0);
        const b = body(up);
        if (b !== undefined) reach(up, d + b);
      }
      const roof = kind(add(c, 0, 2, 0));
      for (const s of SIDES) {
        // a step up (a jump needs the cell over the head free; stairs and slabs are climbed in half steps, no jump)
        const upN = add(c, s.x, 1, s.z);
        const bu = body(upN);
        const riser = w.blockAt(add(c, s.x, 0, s.z));
        const jump = fullCube(riser) || (riser?.boxes.length ?? 0) === 0;
        const headOk = !jump || roof === 'open' || roof === 'dig';
        if (bu !== undefined && headOk && level(upN) - lv <= STEP_RISE + 0.1 && (held(upN) || climb)) reach(upN, d + bu + (jump && roof === 'dig' ? 1 : 0));
        // a step on the level or off an edge: the body moves into the column at its feet's height, then falls
        const n = add(c, s.x, 0, s.z);
        if (!inBox(n)) {
          escaped = true;
          continue;
        }
        const bn = body(n);
        if (bn !== undefined) {
          if (held(n)) {
            if (level(n) - lv <= STEP_RISE + 0.1) reach(n, d + bn);
          } else fall(n, d + bn);
        }
        // a jump over a gap: the cells on the way free to the head and over it, landing up to REACH_JUMP away
        if (bn === 0 && roof === 'open' && kind(add(n, 0, 2, 0)) === 'open') {
          for (let j = 2; j <= REACH_JUMP; j++) {
            const l = add(c, s.x * j, 0, s.z * j);
            if (!inBox(l)) {
              escaped = true;
              break;
            }
            const bl = body(l);
            if (bl === undefined) {
              const upL = add(l, 0, 1, 0);
              if (j === 2 && body(upL) === 0 && held(upL)) reach(upL, d);
              break;
            }
            if (held(l)) {
              reach(l, d + bl);
              break;
            }
            fall(l, d + bl);
            if (kind(add(l, 0, 2, 0)) !== 'open') break;
          }
        }
      }
      // down a ladder or into water: the cell under the feet
      const down = add(c, 0, -1, 0);
      const bd = body(down);
      if (bd !== undefined && (climb || CLIMB.test(w.blockAt(down)?.name ?? ''))) reach(down, d + bd);
      // digging down through a natural block under the feet
      if (kind(down) === 'dig') fall(down, d + 1);
    }
    if (found) return true;
    if (!escaped) return new Set(dist.keys());
    // out of the box: back in anywhere on its faces or on a column's top
    escaped = false;
    const before = deque.length;
    seedFaces();
    if (found) return true;
    if (deque.length === before) return new Set(dist.keys());
  }
}

/** A block a placement may click (solid, not interactive). */
export function clickable(b: BlockLike | undefined): boolean {
  // Track B14 (decision 0140): the blocks a plain click opens or uses too: the runner clicks them with the sneak key held
  // (place.ts sneakClickable, measured); and a tripwire hook or string, which have no box
  return sneakClickable(b);
}

/** A cell a block can be placed into. */
export function replaceable(b: BlockLike | undefined): boolean {
  return !!b && REPLACEABLE.has(b.name) && !(b.name.includes('lava') || b.name.includes('water'));
}

/**
 * Track B19 (decision 0148): a cell a build's block goes into: a replaceable one, or one of water or lava, a source or
 * flowing (the block takes the liquid's place, as a player's click does). Left as `occupied`, a build cell a river or a
 * lake had reached was never placed.
 */
export function placeInto(b: BlockLike | undefined): boolean {
  return replaceable(b) || isLiquid(b);
}

const SIDES: readonly Cell[] = [
  { x: 1, y: 0, z: 0 },
  { x: -1, y: 0, z: 0 },
  { x: 0, y: 0, z: 1 },
  { x: 0, y: 0, z: -1 },
];
const SIX: readonly Cell[] = [...SIDES, { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }];
export const NEIGHBOURS6 = SIX;

/**
 * The world model plus the build's own changes. `blocked` = cells the build will fill later (never
 * stood in, never used for scaffolding).
 */
export class SimWorld implements BlockReader {
  private readonly base: BlockReader;
  private readonly over = new Map<string, BlockLike>();
  readonly blocked = new Set<string>();
  /** Bumped by every change (the reachability cache compares it). */
  version = 0;

  constructor(base: BlockReader) {
    this.base = base;
  }

  blockAt(p: Cell): BlockLike | undefined {
    return this.over.get(key(p)) ?? this.base.blockAt(p);
  }

  /** A block appears (a target or a scaffold) / a cell is dug. Track B1: its shape and states when known (default a full block). */
  setSolid(p: Cell, name = 'scaffold', boxes?: readonly (readonly number[])[], states?: Readonly<Record<string, unknown>>): void {
    this.over.set(key(p), name === 'scaffold' ? SOLID : { name, boxes: boxes ?? SOLID.boxes, ...(states ? { states } : {}) });
    this.version++;
  }

  /** The cell holds a scaffold block the planner added. */
  isScaffold(p: Cell): boolean {
    return this.over.get(key(p)) === SOLID;
  }

  setAir(p: Cell): void {
    this.over.set(key(p), AIR);
    this.version++;
  }

  block(p: Cell): void {
    this.blocked.add(key(p));
    this.version++;
  }

  unblock(p: Cell): void {
    if (this.blocked.delete(key(p))) this.version++;
  }

  isBlocked(p: Cell): boolean {
    return this.blocked.has(key(p)) && !(this.overY !== undefined && p.y > this.overY);
  }

  /** Track B11: while set, the cells the build fills later in the layers over this y are not blocked (stoodOver). */
  private overY: number | undefined;

  /**
   * Track B11 (decision 0136): `y` set: a cell the build fills later counts as free when it lies over layer `y` (the
   * layer being placed): those cells are air until their own layers come, and a body in them is gone by then (each cell
   * is placed from a stand outside it). Undefined: every cell filled later is blocked again.
   */
  standOver(y: number | undefined): void {
    if (this.overY === y) return;
    this.overY = y;
    this.version++;
  }
}

export interface StandRules {
  /** Cells never stood in (future targets). */
  isBlocked?(p: Cell): boolean;
  /**
   * Track B21 (decision 0154): reachableStands takes only the lowest stand of each column of the area's side faces as
   * reached from outside (the ground), not every stand up the face: a face that cuts through a tall build already
   * standing (a map art's neighbour tile) gave its tops 40 blocks up as reached, and the plan sent the bot to them.
   */
  lowSeeds?: boolean;
  /**
   * Track B42: a bottom half in the feet cell itself is a floor (halfFloor): the stands of a step (the planner's and the
   * runner's choice of where to place or dig from), never a column's base (no jump climbs onto a block from half a
   * block down) nor a walk's model (B9's: canCross).
   */
  half?: boolean;
}

/** Feet cell `f` is a place the bot may stand (see the header). */
export function canStand(w: BlockReader, f: Cell, r: StandRules = {}): boolean {
  const head = add(f, 0, 1, 0);
  if (r.isBlocked?.(f) || r.isBlocked?.(head)) return false;
  const half = r.half === true && halfFloor(w, f);
  if (half && r.isBlocked?.(add(f, 0, 2, 0))) return false;
  if (!half && (!feetFree(w.blockAt(f)) || !passable(w.blockAt(head)))) return false; // Track B11: on a carpet too
  if (!half && !standTop(w.blockAt(add(f, 0, -1, 0)))) return false;
  for (const s of SIDES) {
    for (const dy of [0, 1]) {
      const b = w.blockAt(add(f, s.x, dy, s.z));
      if (b && HAZARD.test(b.name)) return false;
    }
  }
  return true;
}

/**
 * Track B3 (decision 0128): the deepest fall one step off stand `f` leads to: for each open side (feet and head free)
 * the free cells under it, at most `cap`. A fall of more than 3 blocks costs health; the planner keeps its stands off
 * such edges (PlanOptions.safeEdge), so a slip or a push off a stand never hurts (a column top is no stand of the plan:
 * the bot pillars onto it and comes down it, it never walks there).
 */
export function edgeDrop(w: BlockReader, f: Cell, cap = 8): number {
  let worst = 0;
  for (const s of SIDES) {
    const n = add(f, s.x, 0, s.z);
    if (!passable(w.blockAt(n)) || !passable(w.blockAt(add(n, 0, 1, 0)))) continue;
    let k = 0;
    while (k < cap && passable(w.blockAt(add(n, 0, -(k + 1), 0)))) k++;
    if (k > worst) worst = k;
    if (worst >= cap) break;
  }
  return worst;
}

/** The eye of a body standing at f (Track B42: with the world, half a block higher on a bottom slab in f: halfFloor). */
export function eyeOf(f: Cell, w?: BlockReader): Cell {
  return { x: f.x + 0.5, y: f.y + EYE_HEIGHT + (w && halfTop(w.blockAt(f)) ? 0.5 : 0), z: f.z + 0.5 };
}

export function centreDistance(f: Cell, t: Cell, w?: BlockReader): number {
  const e = eyeOf(f, w);
  return Math.hypot(t.x + 0.5 - e.x, t.y + 0.5 - e.y, t.z + 0.5 - e.z);
}

const same = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y && a.z === b.z;

/** The cell overlaps the body standing at f (Track B42: with the world, on a bottom slab in f the head reaches into f+2). */
export function inBody(f: Cell, t: Cell, w?: BlockReader): boolean {
  return t.x === f.x && t.z === f.z && (t.y === f.y || t.y === f.y + 1 || (t.y === f.y + 2 && !!w && halfTop(w.blockAt(f))));
}

/** Clickable neighbours of `t` (the supports a placement into `t` may click). */
export function supportsOf(w: BlockReader, t: Cell): Cell[] {
  return SIX.map((d) => add(t, d.x, d.y, d.z)).filter((s) => clickable(w.blockAt(s)));
}

/** From stand f the bot can place into t: in reach, not in the body, a support it can click. */
export function canPlaceFrom(w: BlockReader, f: Cell, t: Cell, reach = BUILD_REACH): boolean {
  if (inBody(f, t, w) || centreDistance(f, t, w) > reach) return false;
  const eye = eyeOf(f, w);
  return supportsOf(w, t).some((s) => closestDistance(eye, s) <= DEFAULT_CLICK_REACH && cornerDistance(eye, s) <= SERVER_CLICK_REACH);
}

/**
 * Track B14 (decision 0140): the reach of a cell's last try. BUILD_REACH (4.5 from the eye to the cell's centre) is the
 * builder's own margin, not a rule of the game: the server measures the block clicked, not the cell the new block goes
 * into. A cell nothing else reaches is placed from up to LAST_REACH away when the block it is clicked on is within the
 * click reach less FAR_MARGIN (the body stands a little off its cell's centre).
 */
export const LAST_REACH = 5.5;
export const FAR_MARGIN = 0.4;

/** Track B14: canPlaceFrom for a last try (LAST_REACH to the cell, the clicked block FAR_MARGIN inside the click reach). */
export function canPlaceFar(w: BlockReader, f: Cell, t: Cell): boolean {
  if (inBody(f, t, w) || centreDistance(f, t, w) > LAST_REACH) return false;
  const eye = eyeOf(f, w);
  return supportsOf(w, t).some((s) => closestDistance(eye, s) <= DEFAULT_CLICK_REACH - FAR_MARGIN && cornerDistance(eye, s) <= SERVER_CLICK_REACH - FAR_MARGIN);
}

/**
 * Track B1 (decision 0124): the click that places `pl` into `t` with its states from eye `eye`, or undefined (in
 * reach as canPlaceFrom, a support of an allowed face, the eye where a six-way block needs it).
 */
export function clickFor(w: BlockReader, eye: Vec3, t: Cell, pl: Placement, o: { isScaffold?: (p: Cell) => boolean; margin?: number } = {}): ClickChoice | undefined {
  return chooseClick(w, eye, t, pl.need, { clickable: (s) => clickable(w.blockAt(s)), item: pl.item, ...(o.isScaffold ? { isScaffold: o.isScaffold } : {}), ...(o.margin !== undefined ? { margin: o.margin } : {}) });
}

/** Track B1: from stand f the bot can place `pl` into t with its states (the extra cells out of the body too). */
export function canPlaceWith(w: BlockReader, f: Cell, t: Cell, pl: Placement, reach = BUILD_REACH, isScaffold?: (p: Cell) => boolean): ClickChoice | undefined {
  if (inBody(f, t, w) || centreDistance(f, t, w) > reach) return undefined;
  for (const e of pl.extra) if (inBody(f, add(t, e.offset.x, e.offset.y, e.offset.z), w)) return undefined;
  return clickFor(w, eyeOf(f, w), t, pl, isScaffold ? { isScaffold } : {});
}

/** From stand f the bot can dig t: in reach, not in the body, not the block under the feet. */
export function canDigFrom(f: Cell, t: Cell, reach = BUILD_REACH): boolean {
  return !inBody(f, t) && !same(t, add(f, 0, -1, 0)) && centreDistance(f, t) <= reach;
}

export interface Area {
  min: Cell;
  max: Cell;
}

/** The work area around a set of cells: `h` blocks sideways, `v` up and down. */
export function areaAround(cells: readonly Cell[], h = 6, v = 4, extra?: Cell): Area {
  const all = extra ? [...cells, extra] : cells;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const c of all) {
    min.x = Math.min(min.x, c.x);
    min.y = Math.min(min.y, c.y);
    min.z = Math.min(min.z, c.z);
    max.x = Math.max(max.x, c.x);
    max.y = Math.max(max.y, c.y);
    max.z = Math.max(max.z, c.z);
  }
  return { min: { x: min.x - h, y: min.y - v, z: min.z - h }, max: { x: max.x + h, y: max.y + v, z: max.z + h } };
}

const inArea = (a: Area, p: Cell) => p.x >= a.min.x && p.x <= a.max.x && p.y >= a.min.y && p.y <= a.max.y && p.z >= a.min.z && p.z <= a.max.z;

/** Track B21: how far above the lowest stand of the face ring a face column's lowest stand still counts as the ground (lowSeeds). */
export const LOW_SEED_RISE = 4;

/**
 * Stands reachable inside `area` (see the header): from `start` (the bot's feet cell, taken as is)
 * and from every stand on the area's side faces (Track B21, `lowSeeds`: the ground of them only).
 */
export function reachableStands(w: BlockReader, area: Area, start: Cell | undefined, r: StandRules = {}): Set<string> {
  const seen = new Set<string>();
  const queue: Cell[] = [];
  const push = (c: Cell) => {
    const k = key(c);
    if (seen.has(k)) return;
    seen.add(k);
    queue.push(c);
  };
  if (start && inArea(area, start)) push(start);
  if (r.lowSeeds) {
    // Track B21: the lowest stand of each face column, and only near the lowest of the whole ring (a column whose lowest
    // stand is a tower's top, a build standing on the face down to the ground, is no way in)
    const lows: Cell[] = [];
    const low = (x: number, z: number): void => {
      for (let y = area.min.y; y <= area.max.y; y++) {
        if (canStand(w, { x, y, z }, r)) {
          lows.push({ x, y, z });
          return;
        }
      }
    };
    for (let x = area.min.x; x <= area.max.x; x++) for (const z of [area.min.z, area.max.z]) low(x, z);
    for (let z = area.min.z + 1; z < area.max.z; z++) for (const x of [area.min.x, area.max.x]) low(x, z);
    const ground = Math.min(...lows.map((c) => c.y));
    for (const c of lows) if (c.y <= ground + LOW_SEED_RISE) push(c);
  } else {
    for (let y = area.min.y; y <= area.max.y; y++) {
      for (let x = area.min.x; x <= area.max.x; x++) {
        for (const z of [area.min.z, area.max.z]) if (canStand(w, { x, y, z }, r)) push({ x, y, z });
      }
      for (let z = area.min.z + 1; z < area.max.z; z++) {
        for (const x of [area.min.x, area.max.x]) if (canStand(w, { x, y, z }, r)) push({ x, y, z });
      }
    }
  }
  for (const c of queue) {
    // Track B35 (decision 0171): up and down a climber (a ladder), its cells in the set (never a stand)
    const onClimb = climbBody(w, c, r);
    if (onClimb) {
      for (const dy of [1, -1]) {
        const n = add(c, 0, dy, 0);
        if (inArea(area, n) && !seen.has(key(n)) && climbBody(w, n, r)) push(n);
      }
    }
    for (const s of SIDES) {
      for (const dy of [0, 1, -1]) {
        const n = { x: c.x + s.x, y: c.y + dy, z: c.z + s.z };
        if (!inArea(area, n) || seen.has(key(n))) continue;
        // Track B35: onto a climber beside, at its level or from over its top (the body passes the cell over the head)
        if (climbBody(w, n, r)) {
          if (dy === 1 || (dy === -1 && !passable(w.blockAt(add(n, 0, 2, 0))))) continue;
          push(n);
          continue;
        }
        // Track B35: through a doorway of the build at its level (in the set, never a stand)
        if (doorWay(w, n, r)) {
          if (dy === 0) push(n);
          continue;
        }
        // Track B9: across a half top too (in the set, never a stand: canStand is checked where a stand is chosen)
        if (!canCross(w, n, r)) continue;
        // from a half top a step up onto a full top is a rise of 1.5: no step
        if (dy === 1 && standTop(w.blockAt(add(n, 0, -1, 0))) && !standTop(w.blockAt(add(c, 0, -1, 0))) && halfTop(w.blockAt(add(c, 0, -1, 0)))) continue;
        // a step up needs the cell over the head free where the jump starts; a step down the cell
        // over the head at the arrival (the body passes through it)
        if (dy === 1 && !passable(w.blockAt(add(c, 0, 2, 0)))) continue;
        if (dy === -1 && !passable(w.blockAt(add(n, 0, 2, 0)))) continue;
        push(n);
      }
    }
  }
  return seen;
}

export function parseKey(k: string): Cell {
  const [x, y, z] = k.split(',').map(Number);
  return { x: x!, y: y!, z: z! };
}
