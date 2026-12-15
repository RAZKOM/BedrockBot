// Instant builds (decision 0157 addendum "instant builds", docs/build.md "Instant builds", docs/dev/operator.md
// "Instant builds"): the final grid of a build (a design with its site work and its digs, a preset, a structure file) as a
// short ordered list of the game's `/fill`, `/setblock` and `/clone`, sent by an op'd bot. Everything here is pure.
//
//   the grid     every cell of the build's box: a target (its block with the states the command gives; air for a cell
//                dug or an empty cell of the box) or fixed (a block the build leaves: the ground under it, a block someone
//                built, water; no command ever covers a fixed cell). Each target has its class: plain blocks (0), blocks
//                that fall (1: sand, gravel, concrete powder, anvils), blocks that hang on another (2: torches, doors,
//                ladders, buttons, carpets, rails, plants, beds) and liquids (3)
//   the phases   the plain blocks first, then what falls, then what hangs, then the liquids: each later phase starts from
//                the state the earlier ones left, so a torch goes in after its wall is final and sand after its support
//   the peel     a phase is planned backwards, its last command first (the top coat): a box of one block whose cells are
//                either that block or set by a command after it (overpainting: a box of planks over a whole house, the
//                inside air after it, the windows and the door after that). A box is at most 32 768 cells (the game's
//                limit). Settled cells are the wildcards of every box chosen after (planned before) them
//   clones       a box whose cells equal the cells one offset away (a bridge's or a repeated preset's copies) is one
//                `/clone` of the cells already built there; the offsets come from the build's rarer blocks repeating
//   strategies   the peel runs a few ways (the largest box each time; air first, then the rarest blocks; the rarest
//                first; and one box per block kind without overpainting) and the plan with the fewest commands wins.
//                Each is checked by simulating it on the grid: the result equals the targets, fixed cells untouched;
//                a plan that fails it is never used (the naive plan, one command per cell, always passes)
//
//   resume       (Track B38) a build stopped halfway leaves overpainting not yet taken back (a cell to stay air under
//                the box of cobblestone over it, a crafted block in a cell meant for another): the cells its own
//                commands changed (`Touched`) are never the ground when it is planned again: a site block there is
//                still the build's, a block there is not a player's, and one no target holds is emptied (no command
//                covers a fixed cell, so it was air)
//
// Optimal box covers are NP-hard; this is a greedy with overpainting, measured in docs/dev/operator.md.
import type { Vec3 } from '../../world/types.ts';
import type { BlockSchema } from '../build/formats/java.ts';
import type { BlockLike } from '../build/sim.ts';
import { placementOf, resolveBlocks, sameBlock, statesMatch, type Placement } from '../build/states.ts';
import { blockId, isAirName, type BuildBlock, type Cell } from '../build/types.ts';
import type { Box } from '../mine/quarry.ts';

/** The most cells one `/fill` or `/clone` takes (the game's limit). */
export const FILL_MAX = 32_768;

export type StateValue = string | number | boolean;

/** A block as a command sets it: the name and the states given (sorted), and its key (`name` + the states' text). */
export interface Kind {
  name: string;
  states: Readonly<Record<string, StateValue>>;
  key: string;
}

/** The phases, in the order they are sent. */
export const PHASE = { plain: 0, falls: 1, hangs: 2, liquid: 3 } as const;
export type Phase = (typeof PHASE)[keyof typeof PHASE];
export const PHASES: readonly Phase[] = [0, 1, 2, 3];

/** `["facing_direction"=3,"upside_down_bit"=true]` (Bedrock's block states in a command), or '' without states. */
export function statesText(st: Readonly<Record<string, StateValue>>): string {
  const e = Object.entries(st);
  if (e.length === 0) return '';
  return `[${e.map(([k, v]) => `${JSON.stringify(k)}=${typeof v === 'string' ? JSON.stringify(v) : String(v)}`).join(',')}]`;
}

/** A kind from a block name and its states (`minecraft:` dropped, the states sorted; values other than strings, numbers and booleans left out). */
export function kindOf(name: string, states?: Readonly<Record<string, unknown>>): Kind {
  const n = name.trim().toLowerCase().replace(/^minecraft:/, '');
  const st: Record<string, StateValue> = {};
  for (const k of Object.keys(states ?? {}).sort()) {
    const v = states![k];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') st[k] = v;
  }
  return { name: n, states: st, key: `${n}${statesText(st)}` };
}

export const AIR: Kind = kindOf('air');

// ---- the grid -------------------------------------------------------------------------------------------------------

/** A cell the build decides: its block, its phase, whether the world holds it already (`done`). */
export interface Target {
  pos: Vec3;
  kind: Kind;
  phase: Phase;
  done: boolean;
}

export interface GridInput {
  targets: readonly Target[];
  /** Cells inside the build's box that the build leaves as they are (a block someone built, water in a dug cell). */
  held?: readonly Vec3[];
  /** The block there now (undefined: the world model does not have it). */
  now: (p: Vec3) => Kind | undefined;
  /** Track B38: a cell the build's own commands changed before (a stopped run's): air before them, so no target there is air. */
  touched?: (p: Vec3) => boolean;
}

export interface Grid {
  /** The box's lowest corner (world). */
  min: Vec3;
  sx: number;
  sy: number;
  sz: number;
  n: number;
  kinds: Kind[];
  /** The kind id of air. */
  air: number;
  /** Per cell: the target's kind id; -1 for a fixed cell. */
  target: Int32Array;
  /** Per cell: the kind there now (a done target: its target). */
  start: Int32Array;
  /** Per cell: its phase (fixed cells: 0). */
  phase: Uint8Array;
  /** Per cell: 1 when no command may change it. */
  fixed: Uint8Array;
  /** Per cell: 1 when the cell is one of the build's own (not an empty cell of the box taken as air). */
  own: Uint8Array;
}

export interface GridError {
  error: 'unloaded' | 'empty' | 'too_big';
  at?: Vec3;
}

/**
 * The grid of `input`: its box round every target and held cell; an empty cell of the box (air now, or one the build's
 * own commands changed: Track B38) is a target of air, any other is fixed.
 */
export function gridOf(input: GridInput, maxCells = Infinity): Grid | GridError {
  const all = [...input.targets.map((t) => t.pos), ...(input.held ?? [])];
  if (all.length === 0) return { error: 'empty' };
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const p of all) {
    min.x = Math.min(min.x, p.x);
    min.y = Math.min(min.y, p.y);
    min.z = Math.min(min.z, p.z);
    max.x = Math.max(max.x, p.x);
    max.y = Math.max(max.y, p.y);
    max.z = Math.max(max.z, p.z);
  }
  const sx = max.x - min.x + 1;
  const sy = max.y - min.y + 1;
  const sz = max.z - min.z + 1;
  const n = sx * sy * sz;
  if (n > maxCells) return { error: 'too_big' };
  const kinds: Kind[] = [];
  const ids = new Map<string, number>();
  const id = (k: Kind): number => {
    let i = ids.get(k.key);
    if (i === undefined) {
      i = kinds.push(k) - 1;
      ids.set(k.key, i);
    }
    return i;
  };
  const air = id(AIR);
  const target = new Int32Array(n).fill(-2); // -2: not decided yet
  const start = new Int32Array(n).fill(-1);
  const phase = new Uint8Array(n);
  const fixed = new Uint8Array(n);
  const own = new Uint8Array(n);
  const at = (p: Vec3): number => ((p.y - min.y) * sz + (p.z - min.z)) * sx + (p.x - min.x);
  for (const t of input.targets) {
    const i = at(t.pos);
    target[i] = id(t.kind);
    phase[i] = t.phase;
    own[i] = 1;
    if (t.done) start[i] = target[i]!;
  }
  for (const p of input.held ?? []) {
    const i = at(p);
    if (own[i]) continue; // a target wins
    target[i] = -1;
    fixed[i] = 1;
  }
  for (let y = 0; y < sy; y++)
    for (let z = 0; z < sz; z++)
      for (let x = 0; x < sx; x++) {
        const i = (y * sz + z) * sx + x;
        if (start[i]! >= 0) continue;
        const p = { x: min.x + x, y: min.y + y, z: min.z + z };
        const k = input.now(p);
        if (!k) return { error: 'unloaded', at: p };
        start[i] = id(k);
        if (target[i] === -2) {
          // (Track B38: a cell a stopped run of the build covered was empty: a block left there is its own, taken back)
          if (k.name === 'air' || input.touched?.(p)) {
            target[i] = air; // an empty cell of the box: stays air (a box may cover it if a later command empties it again)
          } else {
            target[i] = -1;
            fixed[i] = 1;
          }
        }
      }
  return { min, sx, sy, sz, n, kinds, air, target, start, phase, fixed, own };
}

// ---- commands -------------------------------------------------------------------------------------------------------

/** One command of a plan, in the grid's own frame (a box's corners as local cells). */
export type Op =
  | { op: 'fill'; box: Box; kind: number; hollow?: true; phase: Phase }
  | { op: 'clone'; src: Box; to: Vec3; phase: Phase };

const vol = (b: Box): number => (b.max.x - b.min.x + 1) * (b.max.y - b.min.y + 1) * (b.max.z - b.min.z + 1);
const inside = (b: Box, x: number, y: number, z: number): boolean => x >= b.min.x && x <= b.max.x && y >= b.min.y && y <= b.max.y && z >= b.min.z && z <= b.max.z;
const meets = (a: Box, b: Box): boolean => a.min.x <= b.max.x && b.min.x <= a.max.x && a.min.y <= b.max.y && b.min.y <= a.max.y && a.min.z <= b.max.z && b.min.z <= a.max.z;
const shift = (b: Box, d: Vec3): Box => ({ min: { x: b.min.x + d.x, y: b.min.y + d.y, z: b.min.z + d.z }, max: { x: b.max.x + d.x, y: b.max.y + d.y, z: b.max.z + d.z } });
const cloneDest = (o: Extract<Op, { op: 'clone' }>): Box => ({ min: o.to, max: { x: o.to.x + o.src.max.x - o.src.min.x, y: o.to.y + o.src.max.y - o.src.min.y, z: o.to.z + o.src.max.z - o.src.min.z } });
/** The cells an op writes. */
export const opBox = (o: Op): Box => (o.op === 'fill' ? o.box : cloneDest(o));

/** The inside of a box (undefined when a side is under 3). */
function innerOf(b: Box): Box | undefined {
  if (b.max.x - b.min.x < 2 || b.max.y - b.min.y < 2 || b.max.z - b.min.z < 2) return undefined;
  return { min: { x: b.min.x + 1, y: b.min.y + 1, z: b.min.z + 1 }, max: { x: b.max.x - 1, y: b.max.y - 1, z: b.max.z - 1 } };
}

/** The world box of a local one. */
export function worldBox(g: Pick<Grid, 'min'>, b: Box): Box {
  return shift(b, g.min);
}

const xyz = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

/** The command text of an op (world coordinates): `/setblock` for one cell, `/fill` (with `hollow`) for a box, `/clone`. */
export function commandOf(g: Pick<Grid, 'min' | 'kinds'>, o: Op): string {
  if (o.op === 'clone') {
    const s = worldBox(g, o.src);
    const to = { x: o.to.x + g.min.x, y: o.to.y + g.min.y, z: o.to.z + g.min.z };
    return `/clone ${xyz(s.min)} ${xyz(s.max)} ${xyz(to)} replace normal`;
  }
  const k = g.kinds[o.kind]!;
  const b = worldBox(g, o.box);
  const block = `${k.name}${Object.keys(k.states).length ? ` ${statesText(k.states)}` : ''}`;
  if (vol(o.box) === 1 && !o.hollow) return `/setblock ${xyz(b.min)} ${block}`;
  return `/fill ${xyz(b.min)} ${xyz(b.max)} ${block}${o.hollow ? ' hollow' : ''}`;
}

// ---- simulation -----------------------------------------------------------------------------------------------------

/** Apply `ops` to a copy of `from` (default: the grid's start). */
export function simulate(g: Grid, ops: readonly Op[], from: Int32Array = g.start): Int32Array {
  const s = Int32Array.from(from);
  for (const o of ops) applyOp(g, s, o);
  return s;
}

function applyOp(g: Pick<Grid, 'sx' | 'sz' | 'air'>, s: Int32Array, o: Op, changed?: Uint8Array): void {
  const { sx, sz } = g;
  if (o.op === 'fill') {
    const b = o.box;
    const inner = o.hollow ? innerOf(b) : undefined;
    let k = 0;
    for (let y = b.min.y; y <= b.max.y; y++)
      for (let z = b.min.z; z <= b.max.z; z++)
        for (let x = b.min.x; x <= b.max.x; x++, k++) {
          const i = (y * sz + z) * sx + x;
          const v = inner && inside(inner, x, y, z) ? g.air : o.kind;
          if (changed) changed[k] = s[i] !== v ? 1 : 0;
          s[i] = v;
        }
    return;
  }
  const src = o.src;
  const buf: number[] = [];
  for (let y = src.min.y; y <= src.max.y; y++) for (let z = src.min.z; z <= src.max.z; z++) for (let x = src.min.x; x <= src.max.x; x++) buf.push(s[(y * sz + z) * sx + x]!);
  const d = cloneDest(o);
  let k = 0;
  for (let y = d.min.y; y <= d.max.y; y++)
    for (let z = d.min.z; z <= d.max.z; z++)
      for (let x = d.min.x; x <= d.max.x; x++, k++) {
        const i = (y * sz + z) * sx + x;
        const v = buf[k]!;
        if (changed) changed[k] = s[i] !== v ? 1 : 0;
        s[i] = v;
      }
}

/** Cells the plan leaves wrong: a target not its block, a fixed cell changed (local indices). */
export function wrongCells(g: Grid, ops: readonly Op[]): number[] {
  const s = simulate(g, ops);
  const out: number[] = [];
  for (let i = 0; i < g.n; i++) {
    if (g.fixed[i] ? s[i] !== g.start[i] : s[i] !== g.target[i]) out.push(i);
  }
  return out;
}

/** Does every op fit the game's limits (a box of at most FILL_MAX cells inside the grid, a clone onto cells apart from its source)? */
export function opsFit(g: Grid, ops: readonly Op[]): boolean {
  const ok = (b: Box): boolean => b.min.x >= 0 && b.min.y >= 0 && b.min.z >= 0 && b.max.x < g.sx && b.max.y < g.sy && b.max.z < g.sz && b.min.x <= b.max.x && b.min.y <= b.max.y && b.min.z <= b.max.z && vol(b) <= FILL_MAX;
  return ops.every((o) => (o.op === 'fill' ? ok(o.box) : ok(o.src) && ok(cloneDest(o)) && !meets(o.src, cloneDest(o))));
}

// ---- prefix sums ----------------------------------------------------------------------------------------------------

/** A 3D prefix sum over the grid of a 0/1 mask, rebuilt from a corner when cells change. */
class Prefix {
  readonly p: Int32Array;
  private readonly X: number;
  private readonly XZ: number;
  private readonly sx: number;
  private readonly sy: number;
  private readonly sz: number;
  private readonly m: (i: number) => number;
  constructor(sx: number, sy: number, sz: number, m: (i: number) => number) {
    this.sx = sx;
    this.sy = sy;
    this.sz = sz;
    this.m = m;
    this.X = sx + 1;
    this.XZ = (sx + 1) * (sz + 1);
    this.p = new Int32Array((sx + 1) * (sy + 1) * (sz + 1));
    this.rebuild(0, 0, 0);
  }

  /** Recompute every sum at or beyond the local cell (x0, y0, z0). */
  rebuild(x0: number, y0: number, z0: number): void {
    const { sx, sy, sz, X, XZ, p, m } = this;
    const ax = Math.max(0, x0);
    const ay = Math.max(0, y0);
    const az = Math.max(0, z0);
    for (let y = ay + 1; y <= sy; y++)
      for (let z = az + 1; z <= sz; z++) {
        let o = y * XZ + z * X + ax + 1;
        let i = ((y - 1) * sz + (z - 1)) * sx + ax;
        for (let x = ax + 1; x <= sx; x++, o++, i++) {
          p[o] = m(i) + p[o - 1]! + p[o - X]! + p[o - XZ]! - p[o - 1 - X]! - p[o - 1 - XZ]! - p[o - X - XZ]! + p[o - 1 - X - XZ]!;
        }
      }
  }

  /** The mask's count in the local box (inclusive corners). */
  sum(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number {
    const { X, XZ, p } = this;
    const a = (x: number, y: number, z: number): number => p[y * XZ + z * X + x]!;
    return a(x1 + 1, y1 + 1, z1 + 1) - a(x0, y1 + 1, z1 + 1) - a(x1 + 1, y0, z1 + 1) - a(x1 + 1, y1 + 1, z0) + a(x0, y0, z1 + 1) + a(x0, y1 + 1, z0) + a(x1 + 1, y0, z0) - a(x0, y0, z0);
  }

  box(b: Box): number {
    return this.sum(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z);
  }
}

// ---- the peel: one phase planned backwards ---------------------------------------------------------------------------

export type Strategy = 'largest' | 'air-first' | 'rarest' | 'per-kind';
export const STRATEGIES: readonly Strategy[] = ['largest', 'air-first', 'rarest', 'per-kind'];

interface PhaseIn {
  g: Grid;
  /** The state when the phase starts. */
  cur: Int32Array;
  phase: Phase;
  strategy: Strategy;
  /** Clone offsets (local), phase 0 only. */
  offsets: readonly Vec3[];
  /** Random numbers in [0, 1) (seeds and ties); none: the first seeds, no ties broken at random. */
  rand?: () => number;
  /** Seeds a box grows from per kind and step. */
  seeds: number;
  /** Grids up to this many cells look for every kind's box again after each step. */
  freshMax?: number;
}

/** Grids up to this many cells look for every kind's best box again after each step (larger ones keep the boxes found away from the step's box). */
export const FRESH_MAX = 20_000;

/** A random run takes a box at least this share of the best one's gain at times. */
const NEAR_BEST = 0.7;
/** A clone is taken only when it sets this many cells at least (a small one costs a later box more often than not). */
export const CLONE_MIN = 8;

/** Axis orders a box grows in (each axis to both sides, as far as it may). */
const ORDERS: readonly (readonly (0 | 1 | 2)[])[] = [
  [0, 2, 1],
  [2, 0, 1],
  [1, 0, 2],
  [1, 2, 0],
  [0, 1, 2],
  [2, 1, 0],
];

interface Cand {
  box: Box;
  gain: number;
  kind?: number;
  off?: number;
}

/**
 * Plan one phase backwards (its last command first) and return its ops in the order they are sent. The cells of this
 * phase are targets to settle; in phase 0 the cells of later phases are settled from the start (a later phase sets
 * them, so a box may cover them); fixed cells and the cells of other phases are never covered. With `per-kind`
 * a settled cell is no wildcard (no overpainting) and there are no clones.
 */
function* planPhase(pi: PhaseIn): Generator<void, Op[], void> {
  const { g, cur, phase, strategy } = pi;
  const { sx, sy, sz, n } = g;
  const overpaint = strategy !== 'per-kind' && phase === PHASE.plain;
  const offsets = overpaint ? pi.offsets : [];
  /** The target kind of an unsettled cell of this phase; -1 otherwise. */
  const tk = new Int32Array(n).fill(-1);
  /** 1: the cell may be inside a box (a cell of this phase, or a wildcard). */
  const allow = new Uint8Array(n);
  const uns = new Uint8Array(n);
  const need = new Uint8Array(n);
  /** 1: the cell keeps its value through the phase (a fixed cell, a cell of another phase in phases after 0). */
  const frozen = new Uint8Array(n);
  let needLeft = 0;
  const left = new Int32Array(g.kinds.length);
  const lists: number[][] = g.kinds.map(() => []);
  for (let i = 0; i < n; i++) {
    if (g.fixed[i]) {
      frozen[i] = 1;
      continue;
    }
    const p = g.phase[i]!;
    if (p === phase) {
      tk[i] = g.target[i]!;
      allow[i] = 1;
      uns[i] = 1;
      left[tk[i]!]!++;
      lists[tk[i]!]!.push(i);
      if (cur[i] !== g.target[i]) {
        need[i] = 1;
        needLeft++;
      }
    } else if (phase === PHASE.plain && p > phase && overpaint && cur[i] !== g.target[i]) {
      allow[i] = 1; // a later phase sets it: a wildcard from the start (one it holds already stays as it is)
    } else frozen[i] = 1;
  }
  if (needLeft === 0) return [];
  const blocked = new Prefix(sx, sy, sz, (i) => 1 - allow[i]!);
  const pu = new Prefix(sx, sy, sz, (i) => uns[i]!);
  const pk = new Map<number, Prefix>();
  const pkOf = (k: number): Prefix => {
    let p = pk.get(k);
    if (!p) {
      p = new Prefix(sx, sy, sz, (i) => (uns[i] && tk[i] === k ? 1 : 0));
      pk.set(k, p);
    }
    return p;
  };
  // a clone's source value: an unsettled cell of the phase holds its target then, a frozen one its value now
  const valueAt = (j: number): number => (uns[j] ? tk[j]! : frozen[j] ? cur[j]! : -1);
  const idx = (x: number, y: number, z: number): number => (y * sz + z) * sx + x;
  // (Track B36: a container is never a clone's to set: on BDS a /clone over a row of chests left the cells as they
  // were, three of 27 288 in the gothic castle; a /fill or /setblock sets them)
  const noClone = g.kinds.map((k) => keepsContents(k.name));
  const bad = offsets.map((d) => {
    const m = (i: number): number => {
      if (!uns[i]) return 0;
      if (noClone[tk[i]!]) return 1;
      const x = i % sx;
      const z = Math.floor(i / sx) % sz;
      const y = Math.floor(i / (sx * sz));
      const jx = x - d.x;
      const jy = y - d.y;
      const jz = z - d.z;
      if (jx < 0 || jy < 0 || jz < 0 || jx >= sx || jy >= sy || jz >= sz) return 1;
      const v = valueAt(idx(jx, jy, jz));
      return v >= 0 && v === tk[i] ? 0 : 1;
    };
    return new Prefix(sx, sy, sz, m);
  });

  const fillOk = (b: Box, k: number): boolean => {
    if (vol(b) > FILL_MAX || blocked.box(b) > 0) return false;
    return pu.box(b) === pkOf(k).box(b);
  };
  const cloneOk = (b: Box, o: number): boolean => {
    if (vol(b) > FILL_MAX || blocked.box(b) > 0) return false;
    const d = offsets[o]!;
    const s = shift(b, { x: -d.x, y: -d.y, z: -d.z });
    if (s.min.x < 0 || s.min.y < 0 || s.min.z < 0 || s.max.x >= sx || s.max.y >= sy || s.max.z >= sz || meets(s, b)) return false;
    return bad[o]!.box(b) === 0;
  };

  /**
   * Grow a box from a cell along the axis order, as far as it stays valid; then trim the faces that gain nothing.
   * (Track B36: validity only falls as a box grows, and a slab gains nothing only when each of its layers gains
   * nothing, so each side's reach is found by doubling and halving instead of a cell at a time: the same box in
   * O(log) checks; the castle's planning 2.6 times as fast.)
   */
  const grow = (i: number, ok: (b: Box) => boolean, gain: (b: Box) => number, order: readonly (0 | 1 | 2)[], pre?: { box?: Box }): Box => {
    const x = i % sx;
    const z = Math.floor(i / sx) % sz;
    const y = Math.floor(i / (sx * sz));
    const lo = [x, y, z];
    const hi = [x, y, z];
    const lim = [sx, sy, sz];
    const mk = (): Box => ({ min: { x: lo[0]!, y: lo[1]!, z: lo[2]! }, max: { x: hi[0]!, y: hi[1]!, z: hi[2]! } });
    /** The largest k in [0, max] for which `holds(k)` (true at 0, and once false for k, false for every larger k). */
    const reach = (max: number, holds: (k: number) => boolean): number => {
      if (max <= 0 || !holds(1)) return 0;
      let good = 1;
      let bad = max + 1;
      for (let k = 2; k <= max; k *= 2) {
        if (!holds(k)) {
          bad = k;
          break;
        }
        good = k;
      }
      if (bad === max + 1 && good < max) {
        if (holds(max)) return max;
        bad = max;
      }
      while (bad - good > 1) {
        const m = (good + bad) >> 1;
        if (holds(m)) good = m;
        else bad = m;
      }
      return good;
    };
    for (const a of order) {
      const l0 = lo[a]!;
      lo[a] = l0 - reach(l0, (k) => {
        lo[a] = l0 - k;
        return ok(mk());
      });
      const h0 = hi[a]!;
      hi[a] = h0 + reach(lim[a]! - 1 - h0, (k) => {
        hi[a] = h0 + k;
        return ok(mk());
      });
    }
    if (pre) pre.box = mk();
    // trim faces with no gain (cells that are only wildcards)
    for (let changed = true; changed; ) {
      changed = false;
      for (const a of [0, 1, 2] as const) {
        const key = (['x', 'y', 'z'] as const)[a];
        const h0 = hi[a]!;
        const top = reach(h0 - lo[a]!, (k) => {
          const f = mk();
          f.max[key] = h0;
          f.min[key] = h0 - k + 1;
          return gain(f) === 0;
        });
        if (top > 0) {
          hi[a] = h0 - top;
          changed = true;
        }
        const l0 = lo[a]!;
        const bottom = reach(hi[a]! - l0, (k) => {
          const f = mk();
          f.min[key] = l0;
          f.max[key] = l0 + k - 1;
          return gain(f) === 0;
        });
        if (bottom > 0) {
          lo[a] = l0 + bottom;
          changed = true;
        }
      }
    }
    return mk();
  };

  /** Seeds of an unsettled list: every cell of a short one; else the first in scan order and the rest spread through it (at random with `rand`). */
  const ptr = new Int32Array(g.kinds.length);
  const rand = pi.rand;
  const seedsOf = (list: number[], k: number | undefined): number[] => {
    if (k !== undefined) {
      while (ptr[k]! < list.length && !uns[list[ptr[k]!]!]) ptr[k]!++;
    }
    const from = k !== undefined ? ptr[k]! : 0;
    const live: number[] = [];
    if (list.length - from <= pi.seeds * 4) {
      for (let j = from; j < list.length; j++) if (uns[list[j]!]) live.push(list[j]!);
      if (live.length <= pi.seeds) return live;
    }
    const out: number[] = [];
    const pool = live.length ? live : list;
    const first = live.length ? 0 : from;
    if (first < pool.length) out.push(pool[first]!);
    for (let t = 1; t < pi.seeds; t++) {
      let j = rand ? first + Math.floor(rand() * (pool.length - first)) : first + Math.floor(((pool.length - first) * t) / pi.seeds);
      for (let u = 0; u < 64 && j < pool.length && !uns[pool[j]!]; u++) j++;
      if (j < pool.length && uns[pool[j]!] && !out.includes(pool[j]!)) out.push(pool[j]!);
    }
    return out;
  };
  /** Is `a` the better candidate (more cells gained, then the smaller box, then at random)? */
  const better = (a: Cand, b: Cand | undefined): boolean => !b || a.gain > b.gain || (a.gain === b.gain && (vol(a.box) < vol(b.box) || (vol(a.box) === vol(b.box) && !!rand && rand() < 0.5)));

  /**
   * Track B36: each kind's grows of the step before, kept while its seeds are the same (no random runs): a grow is done
   * again only when the box a step settled meets the cells it read (its box before the trim, one cell round), the only
   * cells whose change could change it, so the best box is the one a fresh search finds, found in a fraction of the time.
   */
  const grows = new Map<number, { seeds: number[]; boxes: (Cand & { reads: Box })[]; stale: Uint8Array }>();
  const bestFill = (k: number): Cand | undefined => {
    let best: Cand | undefined;
    const ok = (b: Box): boolean => fillOk(b, k);
    const gain = (b: Box): number => pkOf(k).box(b);
    const seeds = seedsOf(lists[k]!, k);
    const orders = overpaint ? ORDERS : ORDERS.slice(0, 3);
    const was = rand ? undefined : grows.get(k);
    const same = !!was && was.seeds.length === seeds.length && was.seeds.every((s, j) => s === seeds[j]);
    const memo = same && was ? was : { seeds, boxes: [] as (Cand & { reads: Box })[], stale: new Uint8Array(seeds.length * orders.length).fill(1) };
    let j = 0;
    for (const s of seeds)
      for (const order of orders) {
        if (memo.stale[j]) {
          const pre: { box?: Box } = {};
          const b = grow(s, ok, gain, order, pre);
          const p = pre.box!;
          memo.boxes[j] = { box: b, gain: gain(b), kind: k, reads: { min: { x: p.min.x - 1, y: p.min.y - 1, z: p.min.z - 1 }, max: { x: p.max.x + 1, y: p.max.y + 1, z: p.max.z + 1 } } };
          memo.stale[j] = 0;
        }
        const c = memo.boxes[j]!;
        if (better(c, best)) best = { box: c.box, gain: c.gain, kind: k };
        j++;
      }
    if (!rand) grows.set(k, memo);
    return best;
  };
  /** The unsettled cells a clone offset may copy (kept per offset, refreshed lazily). */
  const cloneLists = offsets.map(() => [] as number[]);
  /** The unsettled cells that are not air (the cells a clone is for). */
  let solid: number[] = [];
  for (let i = 0; i < n; i++) if (uns[i] && tk[i] !== g.air) solid.push(i);
  const refreshCloneList = (o: number): void => {
    const d = offsets[o]!;
    const list: number[] = [];
    if (o === 0) solid = solid.filter((i) => uns[i]);
    for (const i of solid) {
      if (!uns[i]) continue;
      const x = i % sx;
      const z = Math.floor(i / sx) % sz;
      const y = Math.floor(i / (sx * sz));
      const jx = x - d.x;
      const jy = y - d.y;
      const jz = z - d.z;
      if (jx < 0 || jy < 0 || jz < 0 || jx >= sx || jy >= sy || jz >= sz) continue;
      const v = valueAt(idx(jx, jy, jz));
      if (v >= 0 && v === tk[i]) list.push(i);
    }
    cloneLists[o] = list;
  };
  /**
   * Track B36: a clone's grows kept by seed cell and order (no random runs), done again only when a settled box meets the
   * cells it read: its box before the trim, one cell round, and the same cells one offset back (its source).
   */
  const cgrows = new Map<number, { c: Cand | undefined; reads: Box; from: Box }>();
  const bestClone = (o: number): Cand | undefined => {
    refreshCloneList(o);
    let best: Cand | undefined;
    const ok = (b: Box): boolean => cloneOk(b, o);
    const gain = (b: Box): number => pu.box(b);
    const d = offsets[o]!;
    for (const s of seedsOf(cloneLists[o]!, undefined))
      for (let r = 0; r < ORDERS.length; r++) {
        const key = (o * n + s) * ORDERS.length + r;
        let m = rand ? undefined : cgrows.get(key);
        if (!m) {
          const pre: { box?: Box } = {};
          const b = grow(s, ok, gain, ORDERS[r]!, pre);
          const p = pre.box!;
          const reads = { min: { x: p.min.x - 1, y: p.min.y - 1, z: p.min.z - 1 }, max: { x: p.max.x + 1, y: p.max.y + 1, z: p.max.z + 1 } };
          m = { c: ok(b) ? { box: b, gain: gain(b), off: o } : undefined, reads, from: shift(reads, { x: -d.x, y: -d.y, z: -d.z }) };
          if (!rand) cgrows.set(key, m);
        }
        if (m.c && better(m.c, best)) best = m.c;
      }
    return best;
  };

  // the kinds' order for the tiered strategies
  const kindsLeft = (): number[] => [...left.keys()].filter((k) => left[k]! > 0);
  const rank = (k: number): number => (strategy === 'air-first' && k === g.air ? -1 : left[k]!);
  const tierOrder = strategy === 'air-first' || strategy === 'rarest' ? kindsLeft().sort((a, b) => rank(a) - rank(b) || a - b) : [];

  const ops: Op[] = []; // backwards: the last command first
  const cache = new Map<string, Cand | undefined>();
  // (a small grid looks for every kind's best box again after each step: a settled box opens wildcards anywhere near it)
  const fresh = n <= (pi.freshMax ?? FRESH_MAX);
  const settle = (b: Box): void => {
    const touched = new Set<number>();
    for (let y = b.min.y; y <= b.max.y; y++)
      for (let z = b.min.z; z <= b.max.z; z++)
        for (let x = b.min.x; x <= b.max.x; x++) {
          const i = idx(x, y, z);
          if (!uns[i]) continue;
          uns[i] = 0;
          left[tk[i]!]!--;
          touched.add(tk[i]!);
          if (need[i]) needLeft--;
          if (!overpaint) allow[i] = 0;
        }
    for (const m of grows.values()) m.boxes.forEach((c, j) => {
      if (meets(c.reads, b)) m.stale[j] = 1;
    });
    for (const [key, m] of cgrows) if (!uns[Math.floor(key / ORDERS.length) % n] || meets(m.reads, b) || meets(m.from, b)) cgrows.delete(key);
    pu.rebuild(b.min.x, b.min.y, b.min.z);
    if (!overpaint) blocked.rebuild(b.min.x, b.min.y, b.min.z);
    for (const k of touched) pk.get(k)?.rebuild(b.min.x, b.min.y, b.min.z);
    offsets.forEach((d, o) => bad[o]!.rebuild(Math.min(b.min.x, b.min.x + d.x), Math.min(b.min.y, b.min.y + d.y), Math.min(b.min.z, b.min.z + d.z)));
    // candidates near the settled box may change: drop them from the cache
    const near: Box = { min: { x: b.min.x - 1, y: b.min.y - 1, z: b.min.z - 1 }, max: { x: b.max.x + 1, y: b.max.y + 1, z: b.max.z + 1 } };
    for (const [key, c] of cache) {
      if (!c) {
        cache.delete(key);
        continue;
      }
      // (a clone's sources move with every settled cell: always looked for again)
      if (fresh || c.off !== undefined || meets(c.box, near) || (c.kind !== undefined && touched.has(c.kind))) cache.delete(key);
    }
  };

  for (let guard = 0; needLeft > 0 && guard < n + 16; guard++) {
    const cands: Cand[] = [];
    let kinds: number[];
    if (strategy === 'air-first' || strategy === 'rarest') {
      while (tierOrder.length && (left[tierOrder[0]!] ?? 0) === 0) tierOrder.shift();
      kinds = tierOrder.length ? [tierOrder[0]!] : [];
    } else kinds = kindsLeft();
    for (const k of kinds) {
      const key = `k${k}`;
      if (!cache.has(key)) {
        cache.set(key, bestFill(k));
        yield;
      }
      const c = cache.get(key);
      if (c && c.gain > 0) cands.push(c);
    }
    for (let o = 0; o < offsets.length; o++) {
      const key = `o${o}`;
      if (!cache.has(key)) {
        cache.set(key, bestClone(o));
        yield;
      }
      const c = cache.get(key);
      if (c && c.gain >= CLONE_MIN) cands.push(c);
    }
    let pick: Cand | undefined;
    for (const c of cands) if (better(c, pick)) pick = c;
    if (pick && rand && cands.length > 1) {
      // (a run with random seeds also takes a near-best box now and then: other first moves, other plans)
      const near = cands.filter((c) => c.gain >= pick!.gain * NEAR_BEST);
      if (near.length > 1 && rand() < 0.35) pick = near[Math.floor(rand() * near.length)]!;
    }
    if (!pick) {
      // nothing grows (cannot happen for an unsettled cell: its own cell is a valid box): one cell of the first need
      let i = 0;
      while (i < n && !(uns[i] && need[i])) i++;
      if (i >= n) break;
      const x = i % sx;
      const z = Math.floor(i / sx) % sz;
      const y = Math.floor(i / (sx * sz));
      pick = { box: { min: { x, y, z }, max: { x, y, z } }, gain: 1, kind: tk[i]! };
    }
    if (pick.off !== undefined) {
      const d = offsets[pick.off]!;
      const src = shift(pick.box, { x: -d.x, y: -d.y, z: -d.z });
      ops.push({ op: 'clone', src, to: { ...pick.box.min }, phase });
    } else ops.push({ op: 'fill', box: pick.box, kind: pick.kind!, phase });
    settle(pick.box);
    yield;
  }
  return ops.reverse();
}

// ---- after the peel: drop what changes nothing, merge a box and its emptied inside -----------------------------------

/**
 * Remove the ops whose removal leaves the result as it is: an op none of whose changed cells is read later (by the
 * end, or by a clone before the next op that writes it). One backward pass of liveness; repeated while it removes.
 */
export function prune(g: Grid, ops: readonly Op[], from: Int32Array, dead?: (i: number) => boolean): Op[] {
  let list = [...ops];
  for (let round = 0; round < 6; round++) {
    // forward: which cells each op changes
    const s = Int32Array.from(from);
    const changed: Uint8Array[] = list.map((o) => {
      const c = new Uint8Array(vol(opBox(o)));
      applyOp(g, s, o, c);
      return c;
    });
    const live = new Uint8Array(g.n).fill(1);
    if (dead) for (let i = 0; i < g.n; i++) if (dead(i)) live[i] = 0;
    const keep: boolean[] = new Array<boolean>(list.length).fill(true);
    for (let k = list.length - 1; k >= 0; k--) {
      const o = list[k]!;
      const b = opBox(o);
      let needed = false;
      let j = 0;
      for (let y = b.min.y; y <= b.max.y && !needed; y++)
        for (let z = b.min.z; z <= b.max.z && !needed; z++)
          for (let x = b.min.x; x <= b.max.x; x++, j++) {
            if (changed[k]![j] && live[(y * g.sz + z) * g.sx + x]) {
              needed = true;
              break;
            }
          }
      if (!needed) {
        keep[k] = false;
        continue;
      }
      for (let y = b.min.y; y <= b.max.y; y++) for (let z = b.min.z; z <= b.max.z; z++) for (let x = b.min.x; x <= b.max.x; x++) live[(y * g.sz + z) * g.sx + x] = 0;
      if (o.op === 'clone') {
        const r = o.src;
        for (let y = r.min.y; y <= r.max.y; y++) for (let z = r.min.z; z <= r.max.z; z++) for (let x = r.min.x; x <= r.max.x; x++) live[(y * g.sz + z) * g.sx + x] = 1;
      }
    }
    const next = list.filter((_, k) => keep[k]);
    if (next.length === list.length) return next;
    list = next;
  }
  return list;
}

/** A fill of a block followed by a fill of air on exactly its inside, nothing between them touching that inside: one `hollow` fill. */
export function mergeHollow(g: Grid, ops: readonly Op[]): Op[] {
  const list = [...ops];
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    if (a.op !== 'fill' || a.hollow || a.kind === g.air) continue;
    const inner = innerOf(a.box);
    if (!inner) continue;
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j]!;
      if (b.op === 'fill' && b.kind === g.air && !b.hollow && b.box.min.x === inner.min.x && b.box.min.y === inner.min.y && b.box.min.z === inner.min.z && b.box.max.x === inner.max.x && b.box.max.y === inner.max.y && b.box.max.z === inner.max.z) {
        list[i] = { ...a, hollow: true };
        list.splice(j, 1);
        break;
      }
      // anything between them that writes or reads the inside: no merge
      if (meets(opBox(b), inner) || (b.op === 'clone' && meets(b.src, inner))) break;
    }
  }
  return list;
}

// ---- clone offsets --------------------------------------------------------------------------------------------------

/**
 * The offsets worth trying as clones (local): the differences between cells of the build's rarer blocks (a post's torch
 * every 4 blocks, a house's door in each copy), kept when many cells match one that far away; the best `max`.
 */
export function cloneOffsets(g: Grid, max = 6): Vec3[] {
  const { sx, sz, n } = g;
  const cells = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    if (!g.own[i] || g.fixed[i] || g.target[i] === g.air) continue;
    const k = g.target[i]!;
    let l = cells.get(k);
    if (!l) cells.set(k, (l = []));
    l.push(i);
  }
  const at = (i: number): Vec3 => ({ x: i % sx, y: Math.floor(i / (sx * sz)), z: Math.floor(i / sx) % sz });
  const tally = new Map<string, number>();
  let pairs = 0;
  for (const l of [...cells.values()].filter((v) => v.length >= 2 && v.length <= 256).sort((a, b) => a.length - b.length)) {
    for (let a = 0; a < l.length && pairs < 40_000; a++)
      for (let b = a + 1; b < l.length && pairs < 40_000; b++, pairs++) {
        const p = at(l[a]!);
        const q = at(l[b]!);
        let d = { x: q.x - p.x, y: q.y - p.y, z: q.z - p.z };
        // one sign: x first, then z, then y positive
        if (d.x < 0 || (d.x === 0 && (d.z < 0 || (d.z === 0 && d.y < 0)))) d = { x: -d.x, y: -d.y, z: -d.z };
        if (Math.max(Math.abs(d.x), Math.abs(d.z)) < 2 && Math.abs(d.y) < 2) continue;
        const key = `${d.x},${d.y},${d.z}`;
        tally.set(key, (tally.get(key) ?? 0) + 1);
      }
  }
  const top = [...tally].sort((a, b) => b[1] - a[1]).slice(0, 24);
  const own = [...cells.values()].reduce((s, l) => s + l.length, 0);
  const scored: { d: Vec3; m: number }[] = [];
  for (const [key] of top) {
    const [x, y, z] = key.split(',').map(Number) as [number, number, number];
    for (const d of [{ x, y, z }, { x: -x, y: -y, z: -z }]) {
      let m = 0;
      for (const l of cells.values())
        for (const i of l) {
          const p = at(i);
          const jx = p.x - d.x;
          const jy = p.y - d.y;
          const jz = p.z - d.z;
          if (jx < 0 || jy < 0 || jz < 0 || jx >= g.sx || jy >= g.sy || jz >= g.sz) continue;
          if (g.target[(jy * sz + jz) * sx + jx] === g.target[i]) m++;
        }
      scored.push({ d, m });
    }
  }
  return scored
    .filter((s) => s.m >= 16 && s.m >= own * 0.05)
    .sort((a, b) => b.m - a.m)
    .slice(0, max)
    .map((s) => s.d);
}

// ---- the plan -------------------------------------------------------------------------------------------------------

export interface PlanResult {
  ops: Op[];
  strategy: Strategy | 'naive';
  /** Commands per strategy tried (after pruning), for the measurements. */
  tried: Partial<Record<Strategy, number>>;
  /** Cells the build sets (targets the world does not hold yet). */
  cells: number;
  /** The naive plan's commands: one per cell to set. */
  naive: number;
  clones: number;
  ms: number;
}

/** Cells to set now (targets the world does not hold). */
export function cellsToSet(g: Grid): number {
  let c = 0;
  for (let i = 0; i < g.n; i++) if (!g.fixed[i] && g.start[i] !== g.target[i]) c++;
  return c;
}

/** One command per cell to set, phase by phase, lowest first: always right. */
export function naivePlan(g: Grid): Op[] {
  const out: Op[] = [];
  for (const phase of PHASES)
    for (let i = 0; i < g.n; i++) {
      if (g.fixed[i] || g.phase[i] !== phase || g.start[i] === g.target[i]) continue;
      const x = i % g.sx;
      const z = Math.floor(i / g.sx) % g.sz;
      const y = Math.floor(i / (g.sx * g.sz));
      out.push({ op: 'fill', box: { min: { x, y, z }, max: { x, y, z } }, kind: g.target[i]!, phase });
    }
  return out;
}

/** Seeds a box grows from per kind and step (every cell of a kind with fewer unsettled cells). */
export const SEEDS = 24;

/** A small seeded random source (mulberry32). */
export function randomOf(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One strategy's plan over every phase (pruned, hollows merged), or undefined when its simulation is wrong. */
function* planWithSteps(g: Grid, strategy: Strategy, offsets: readonly Vec3[] = [], o: { rand?: () => number; seeds?: number } = {}): Generator<void, Op[] | undefined, void> {
  let cur = g.start;
  const all: Op[] = [];
  for (const phase of PHASES) {
    let ops = yield* planPhase({ g, cur, phase, strategy, offsets: phase === PHASE.plain ? offsets : [], seeds: o.seeds ?? SEEDS, ...(o.rand ? { rand: o.rand } : {}) });
    // (a cell of a later phase is set there whatever this one leaves in it)
    ops = prune(g, ops, cur, (i) => !g.fixed[i] && g.phase[i]! > phase);
    if (phase !== PHASE.plain || strategy === 'per-kind') ops.sort((a, b) => opBox(a).min.y - opBox(b).min.y);
    else ops = mergeHollow(g, ops);
    const next = simulate(g, ops, cur);
    all.push(...ops);
    cur = next;
    yield;
  }
  if (wrongCells(g, all).length > 0 || !opsFit(g, all)) return undefined;
  return all;
}

/** Run a generator to its end. */
function drive<T>(gen: Generator<void, T, void>): T {
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

/** One strategy's plan (planWithSteps run through). */
export function planWith(g: Grid, strategy: Strategy, offsets: readonly Vec3[] = [], o: { rand?: () => number; seeds?: number } = {}): Op[] | undefined {
  return drive(planWithSteps(g, strategy, offsets, o));
}

/** How long the planner tries again with other seeds after the first pass of each strategy. */
export const PLAN_BUDGET_MS = 1500;
/**
 * After this long no further strategy starts (the best plan so far is taken): a 2 x 2 map art laid flat (65 792 cells
 * of 27 kinds) took 199 s for the four first passes on the PC, a castle of 3 617 blocks 1.9 s.
 */
export const PLAN_MAX_MS = 20_000;

export interface PlanOptions {
  strategies?: readonly Strategy[];
  clones?: boolean;
  /** How long the random runs may go on (after the first pass of each strategy). */
  budgetMs?: number;
  /** After this long no further first pass starts (PLAN_MAX_MS). */
  maxMs?: number;
  seed?: number;
  seeds?: number;
  /** The time a plan takes is read from this clock (tests). */
  now?: () => number;
}

/** The best plan of a grid. */
function* planOne(g: Grid, o: PlanOptions, budget: number): Generator<void, { ops: Op[]; strategy: Strategy | 'naive'; tried: PlanResult['tried'] }, void> {
  const now = o.now ?? (() => performance.now());
  const t0 = now();
  const offsets = o.clones === false ? [] : cloneOffsets(g);
  const tried: PlanResult['tried'] = {};
  let best: { ops: Op[]; strategy: Strategy | 'naive' } = { ops: naivePlan(g), strategy: 'naive' };
  const take = (s: Strategy, ops: Op[] | undefined): void => {
    if (!ops) return;
    tried[s] = Math.min(tried[s] ?? Infinity, ops.length);
    if (ops.length < best.ops.length || (ops.length === best.ops.length && best.strategy === 'naive')) best = { ops, strategy: s };
  };
  const strategies = o.strategies ?? STRATEGIES;
  const seeds = o.seeds ? { seeds: o.seeds } : {};
  for (const s of strategies) {
    if (best.strategy !== 'naive' && now() - t0 > (o.maxMs ?? PLAN_MAX_MS)) break;
    take(s, yield* planWithSteps(g, s, s === 'per-kind' ? [] : offsets, seeds));
  }
  const again = strategies.filter((s) => s !== 'per-kind');
  const rand = randomOf(o.seed ?? 1);
  for (let round = 0; again.length && now() - t0 < budget; round++) {
    const s = again[round % again.length]!;
    take(s, yield* planWithSteps(g, s, round % 2 === 1 ? [] : offsets, { rand, ...seeds }));
  }
  return { ...best, tried };
}

/**
 * The plan with the fewest commands: each strategy once, then the overpainting ones again with seeds and ties drawn at
 * random (`seed`) while `budgetMs` lasts; the naive plan when none checks out. A build larger than one part is planned a
 * part at a time (Track B36, `cutParts`): a grid holds at most ONE_PART_CELLS cells.
 */
export function* planSteps(g: Grid, o: PlanOptions = {}): Generator<void, PlanResult, void> {
  const now = o.now ?? (() => performance.now());
  const t0 = now();
  const res = yield* planOne(g, o, o.budgetMs ?? PLAN_BUDGET_MS);
  const cells = cellsToSet(g);
  return { ...res, cells, naive: cells, clones: res.ops.filter((x) => x.op === 'clone').length, ms: Math.round(now() - t0) };
}

/** planSteps run through (tests, measurements). */
export function planInstant(g: Grid, o: PlanOptions = {}): PlanResult {
  return drive(planSteps(g, o));
}

/** The time the planner runs before it lets the bot's other work go on. */
export const PLAN_SLICE_MS = 8;

/** planSteps on the main thread, giving way every PLAN_SLICE_MS (the bot keeps its ticks while a large build is planned). */
export async function planInstantAsync(g: Grid, o: PlanOptions = {}): Promise<PlanResult> {
  const gen = planSteps(g, o);
  let t = performance.now();
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
    if (performance.now() - t >= PLAN_SLICE_MS) {
      await new Promise<void>((res) => setImmediate(res));
      t = performance.now();
    }
  }
}

// ---- the build's cells ----------------------------------------------------------------------------------------------

/** A cell of the world as the targets read it. */
export interface NowCell {
  block: BlockLike;
  /** Air or a plant (a block goes into it). */
  free: boolean;
  liquid: boolean;
  /** A block a player built (never dug, never built over, unless `mayReplace`). */
  built: boolean;
}

export interface BuildCells {
  /** The blocks to stand when the build is done (a later one over an earlier one in the same cell). */
  blocks: readonly BuildBlock[];
  /** Cells to empty (a block of `blocks` in one wins). */
  digs: readonly Cell[];
  /** A player's block the build may replace all the same (a block an older version of the design put there). */
  mayReplace?: (p: Cell, now: NowCell) => boolean;
}

export interface InstantTargets {
  input: GridInput;
  /** The cells to set (targets the world does not hold yet). */
  toSet: number;
  /** Blocks of the build no command sets (their reason, as the builder gives it). */
  refused: { pos: Cell; name: string; reason: string }[];
  /** Build cells holding a block a player built that the build leaves (another block than the build's). */
  left: { pos: Cell; name: string; want: string }[];
  /** Blocks with contents (a chest, a sign) that are the build's block already: left, their contents stay. */
  kept: number;
  /** A cell of the build the world model does not have. */
  unloaded?: Cell;
  /**
   * Cells a holder's command sets with it (a door's upper half: `/setblock` of the lower half places both, and a
   * command for the upper half is then refused): no command of their own, read back after (a block there first is
   * emptied before the holder is set).
   */
  also: CheckCell[];
}

/** An extra cell the game sets with its holder's /setblock (a door's upper half, measured on BDS 1.26.65). */
export function setWithHolder(check: Readonly<Record<string, unknown>>): boolean {
  return check.upper_block_bit === true || check.upper_block_bit === 1;
}

/**
 * A bed's head (its extra cell): `/setblock` of a bed sets the cell it names as the head and the foot behind it
 * (measured on BDS 1.26.65), so the command names the head and the foot is set with it.
 */
export function setAsHead(check: Readonly<Record<string, unknown>>): boolean {
  return check.head_piece_bit === true || check.head_piece_bit === 1;
}

/**
 * Blocks that hang on another (set after the rest: a torch set before its wall drops at once). Track BD2: every plant
 * and what lies on the ground by name too (petals, wildflowers, litter, bushes, dry grass, roots, crops): a castle's 16
 * bare `wildflowers` went in with the plain blocks before the dirt under them and were air after it.
 */
const HANGS_RE =
  /(door|button|lever|_sign$|banner|torch|lantern|carpet|rail$|pressure_plate|sapling|bed$|cactus|sugar_cane|^reeds$|bamboo|vine|kelp|seagrass|coral_fan|candle|redstone_wire|repeater|comparator|tripwire|_head$|_skull$|^bell$|^chain$|flower_pot|ladder|_flower$|^poppy$|^dandelion$|tulip|orchid|allium|bluet|daisy|cornflower|lily|^short_grass$|^fern$|tall_grass|large_fern|sunflower|lilac|rose_bush|peony|mushroom$|frame|painting|snow_layer|scaffolding|dripstone|petals$|^wildflowers$|^leaf_litter$|eyeblossom|torchflower|pitcher_plant|wither_rose|bush$|dry_grass$|sprouts?$|^(crimson|warped)_(roots|fungus)$|^hanging_roots$|propagule|dripleaf|azalea$|sea_pickle|nether_wart|_crop$|^(melon|pumpkin)_stem$|^(wheat|carrots|potatoes|beetroot|cocoa)$|hanging_moss|spore_blossom|glow_lichen|sculk_vein|resin_clump|frog_?spawn)/;
/** Blocks that fall where nothing holds them. */
const FALLS_RE = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|anvil|chipped_anvil|damaged_anvil|dragon_egg|.*concrete_powder)$/;
/** Blocks whose contents a command over them would lose (items, a sign's words, a banner's pattern, a bed's colour). */
const KEEP_RE = /(chest|barrel|shulker_box|furnace|smoker|hopper|dropper|dispenser|brewing_stand|lectern|chiseled_bookshelf|decorated_pot|crafter|jukebox|campfire|_sign|banner|bed|flower_pot|_head|_skull|frame|beehive|bee_nest|spawner)$/;

/** Does a block of this name keep something a command over it would lose? */
export function keepsContents(name: string): boolean {
  return KEEP_RE.test(blockId(name));
}

/** The phase of a placed block. */
export function phaseOf(name: string, pl?: Placement): Phase {
  const id = blockId(name);
  if (pl?.water || /^(flowing_)?(water|lava)$/.test(id)) return PHASE.liquid;
  if (FALLS_RE.test(id)) return PHASE.falls;
  if (pl && (pl.need.realSupport || pl.need.soil || pl.need.full || pl.extra.length > 0 || (pl.need.faces.length === 1 && pl.family !== 'pillar'))) return PHASE.hangs;
  if (HANGS_RE.test(id)) return PHASE.hangs;
  return PHASE.plain;
}

/**
 * The states a command gives a block: those of the game's palette for it (booleans for its bits), values the palette
 * lists; any other state left out (the game's default). Without a palette, the states as they are.
 */
export function commandStates(name: string, states: Readonly<Record<string, unknown>> | undefined, schema?: BlockSchema): Record<string, StateValue> {
  const out: Record<string, StateValue> = {};
  const defs = schema?.get(blockId(name));
  for (const [k, v] of Object.entries(states ?? {})) {
    if (!schema) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
      continue;
    }
    const d = defs?.get(k);
    if (!d) continue;
    if (d.type === 'byte') {
      const b = v === true || v === 1 || v === '1' || v === 'true';
      if (d.values.includes(b ? 1 : 0)) out[k] = b;
    } else if (d.type === 'int') {
      const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : typeof v === 'boolean' ? Number(v) : NaN;
      if (d.values.includes(n)) out[k] = n;
    } else if (typeof v === 'string' && d.values.includes(v)) out[k] = v;
  }
  return out;
}

/** Track B37: leaves of every wood, azalea's flowered ones, and the old `leaves` / `leaves2`. */
const LEAVES_RE = /(^|_)leaves(2|_flowered)?$/;

/**
 * Track B37: the states a build's command gives a block: commandStates, and leaves always `persistent_bit` (the builder
 * leaves that state out as one it never chooses; a command's default is false, and leaves set by a bare command far
 * from a log decay: on the Realm 25 of a castle's spruce leaves were air the next minute). A hand placed leaves block is
 * persistent in the game already.
 */
export function targetStates(name: string, states: Readonly<Record<string, unknown>> | undefined, schema?: BlockSchema): Record<string, StateValue> {
  const out = commandStates(name, states, schema);
  const id = blockId(name);
  if (LEAVES_RE.test(id) && (!schema || schema.get(id)?.has('persistent_bit'))) out.persistent_bit = true;
  return out;
}

const cellKey = (p: Cell): string => `${p.x},${p.y},${p.z}`;

/**
 * Track B36: one step of turning a build into targets, with no world in it yet: a cell of flowing water left (`flow`),
 * a cell dug (`dig`), a block set (`want`) or a cell its holder's command sets (`also`). Applied in order, each to its
 * own cell (instantTargets), so a part of the build takes the steps of its own cells and gets the same targets there.
 */
export type BuildAction =
  | { t: 'flow'; pos: Cell }
  | { t: 'dig'; pos: Cell }
  | { t: 'want'; pos: Cell; name: string; states: Readonly<Record<string, unknown>>; phase: Phase }
  | { t: 'also'; pos: Cell; name: string; states: Readonly<Record<string, unknown>> };

/** A build resolved by the builder's placement rules (no world read): its steps in order, and the blocks no command sets. */
export interface ResolvedBuild {
  actions: BuildAction[];
  refused: InstantTargets['refused'];
  mayReplace?: BuildCells['mayReplace'];
}

/** The steps of a build: flowing water held, the digs, then each block (a bed by its head, a door's upper half with its lower). */
export function instantActions(b: BuildCells): ResolvedBuild {
  const actions: BuildAction[] = [];
  const res = resolveBlocks(b.blocks);
  const refused = res.refused.map((r) => ({ pos: r.block.pos, name: blockId(r.block.name), reason: r.reason }));
  // (flowing water: the sources make it; no command sets it, no box covers it)
  for (const bl of b.blocks) {
    const p = placementOf(bl);
    if ('flow' in p && p.flow) actions.push({ t: 'flow', pos: bl.pos });
  }
  for (const d of b.digs) actions.push({ t: 'dig', pos: d });
  for (const c of res.cells) {
    const pl = c.placement;
    const at = (e: { offset: Cell }): Cell => ({ x: c.block.pos.x + e.offset.x, y: c.block.pos.y + e.offset.y, z: c.block.pos.z + e.offset.z });
    // a bed: `/setblock` sets the cell it names as the head and the foot behind it (measured on BDS 1.26.65), so its
    // command names the head cell and the foot is set with it
    const head = pl.extra.find((e) => setAsHead(e.check));
    if (head) {
      actions.push({ t: 'want', pos: at(head), name: head.name, states: pl.final, phase: phaseOf(head.name, pl) });
      actions.push({ t: 'also', pos: c.block.pos, name: pl.name, states: { ...pl.final, ...pl.check } });
      continue;
    }
    actions.push({ t: 'want', pos: c.block.pos, name: pl.name, states: pl.final, phase: phaseOf(pl.name, pl) });
    for (const e of pl.extra) {
      const states = { ...pl.final, ...e.check };
      if (setWithHolder(e.check)) actions.push({ t: 'also', pos: at(e), name: e.name, states });
      else actions.push({ t: 'want', pos: at(e), name: e.name, states, phase: phaseOf(e.name, pl) });
    }
  }
  return { actions, refused, ...(b.mayReplace ? { mayReplace: b.mayReplace } : {}) };
}

/** The grid input of a build: its blocks as the commands set them, its digs as air, what it leaves. */
export function instantTargets(b: BuildCells, now: (p: Cell) => NowCell | undefined, schema?: BlockSchema): InstantTargets {
  return targetsOf(instantActions(b), now, schema);
}

/**
 * Track B36: the targets of a resolved build's steps (all of them, or a part's: `only`), read against the world now.
 * A step's cell not loaded is skipped and the first one named (`unloaded`). Track B38: `touched`, the cells the build's
 * own commands changed before (a stopped run's): a block there is the build's, never a player's left as it is, and a
 * cell of the box no step names is emptied (gridOf).
 */
export function targetsOf(r: ResolvedBuild, now: (p: Cell) => NowCell | undefined, schema?: BlockSchema, only?: readonly BuildAction[], touched?: (p: Cell) => boolean): InstantTargets {
  /** A player's block the build leaves (not one the build's own commands put there, nor one an older version of it did). */
  const players = (pos: Cell, w: NowCell): boolean => w.built && !(touched?.(pos) ?? false) && !(r.mayReplace?.(pos, w) ?? false);
  const out: InstantTargets = { input: { targets: [], held: [], now: () => undefined }, toSet: 0, refused: only ? [] : [...r.refused], left: [], kept: 0, also: [] };
  const targets = new Map<string, Target>();
  const held = new Map<string, Cell>();
  const want = (pos: Cell, name: string, states: Readonly<Record<string, unknown>>, phase: Phase): void => {
    const k = cellKey(pos);
    const w = now(pos);
    if (!w) {
      out.unloaded ??= pos;
      return;
    }
    held.delete(k);
    const kind = kindOf(name, targetStates(name, states, schema));
    // (Track B37: leaves that would decay are no leaves as planned)
    const done = sameBlock(name, w.block.name) && statesMatch(states, w.block.states) && (kind.states.persistent_bit !== true || statesMatch({ persistent_bit: true }, w.block.states));
    if (!done && players(pos, w)) {
      out.left.push({ pos, name: blockId(w.block.name), want: kind.name });
      targets.delete(k);
      held.set(k, pos);
      return;
    }
    if (done && keepsContents(name)) {
      out.kept++;
      targets.delete(k);
      held.set(k, pos);
      return;
    }
    targets.set(k, { pos, kind, phase, done });
  };
  /** A cell a holder's command sets with it: air until then (left when it is so already), read back after. */
  const companion = (pos: Cell, name: string, states: Readonly<Record<string, unknown>>): void => {
    const w = now(pos);
    if (!w) {
      out.unloaded ??= pos;
      return;
    }
    const k = cellKey(pos);
    const kind = kindOf(name, targetStates(name, states, schema));
    out.also.push({ pos, name: kind.name, states: kind.states });
    held.delete(k);
    if (sameBlock(name, w.block.name) && statesMatch(states, w.block.states)) {
      targets.delete(k);
      held.set(k, pos);
    } else targets.set(k, { pos, kind: AIR, phase: PHASE.plain, done: isAirName(w.block.name) });
  };
  for (const a of only ?? r.actions) {
    if (a.t === 'flow') held.set(cellKey(a.pos), a.pos);
    else if (a.t === 'dig') {
      const k = cellKey(a.pos);
      const w = now(a.pos);
      if (!w) {
        out.unloaded ??= a.pos;
        continue;
      }
      if (w.liquid || players(a.pos, w)) {
        held.set(k, a.pos);
        continue;
      }
      targets.set(k, { pos: a.pos, kind: AIR, phase: PHASE.plain, done: isAirName(w.block.name) });
    } else if (a.t === 'want') want(a.pos, a.name, a.states, a.phase);
    else companion(a.pos, a.name, a.states);
  }
  out.input = {
    targets: [...targets.values()],
    held: [...held.values()],
    now: (p) => {
      const w = now(p);
      if (!w) return undefined;
      return isAirName(w.block.name) ? AIR : kindOf(w.block.name, commandStates(w.block.name, w.block.states, schema));
    },
    ...(touched ? { touched } : {}),
  };
  out.toSet = out.input.targets.filter((t) => !t.done).length;
  return out;
}

// ---- the cells a build changed (Track B38) --------------------------------------------------------------------------
//
// On the Realm a castle stopped after 968 of 5 926 commands (its owner walked into it), its first commands a box of
// 2 835 cobblestone over a tower's foot whose inside air and stone came later. `!build resume` planned it again from
// the world: the cobblestone left in cells no target names was ground there (fixed), so 1 437 cells of leftover blocks
// stayed, the tops seen as cobblestone and cobbled deepslate where air belonged. The boxes the build's commands changed
// are kept with its resume (the book), and a plan of it again reads them as the build's own.

/** A box the build's command changed, world cells: `[x1, y1, z1, x2, y2, z2]` (min, max). */
export type TouchedBox = [number, number, number, number, number, number];

const TOUCH_COL = 16;

/** Track B38: the cells a build's commands changed: their boxes (one inside another kept once) and the test of a cell. */
export class Touched {
  private readonly list: TouchedBox[] = [];
  /** The boxes by the 16 x 16 columns they meet. */
  private readonly cols = new Map<string, TouchedBox[]>();

  constructor(boxes: readonly (readonly number[])[] = []) {
    for (const b of boxes) if (b.length === 6 && b.every((v) => Number.isInteger(v))) this.add({ min: { x: b[0]!, y: b[1]!, z: b[2]! }, max: { x: b[3]!, y: b[4]!, z: b[5]! } });
  }

  get size(): number {
    return this.list.length;
  }

  /** The boxes as the book keeps them. */
  boxes(): TouchedBox[] {
    return this.list.map((b) => [...b]);
  }

  /** Add the box a command changed (none when a box kept holds it all). */
  add(box: Box): void {
    const b: TouchedBox = [Math.min(box.min.x, box.max.x), Math.min(box.min.y, box.max.y), Math.min(box.min.z, box.max.z), Math.max(box.min.x, box.max.x), Math.max(box.min.y, box.max.y), Math.max(box.min.z, box.max.z)];
    for (const o of this.cols.get(this.col(b[0], b[2])) ?? []) if (o[0] <= b[0] && o[1] <= b[1] && o[2] <= b[2] && o[3] >= b[3] && o[4] >= b[4] && o[5] >= b[5]) return;
    this.list.push(b);
    for (let cx = Math.floor(b[0] / TOUCH_COL); cx <= Math.floor(b[3] / TOUCH_COL); cx++)
      for (let cz = Math.floor(b[2] / TOUCH_COL); cz <= Math.floor(b[5] / TOUCH_COL); cz++) {
        const k = `${cx},${cz}`;
        const l = this.cols.get(k);
        if (l) l.push(b);
        else this.cols.set(k, [b]);
      }
  }

  /** Did a command of the build change this cell? */
  has(p: Cell): boolean {
    for (const b of this.cols.get(this.col(p.x, p.z)) ?? []) if (p.x >= b[0] && p.x <= b[3] && p.y >= b[1] && p.y <= b[4] && p.z >= b[2] && p.z <= b[5]) return true;
    return false;
  }

  private col(x: number, z: number): string {
    return `${Math.floor(x / TOUCH_COL)},${Math.floor(z / TOUCH_COL)}`;
  }
}

// ---- parts (Track B36) ----------------------------------------------------------------------------------------------
//
// A build larger than one part goes in parts of whole columns (tiles of x and z, every height of the build), so what
// falls lands in its own part and what hangs under a ceiling hangs in its own part too. Each part is a grid of its own
// (its memory, its plan's slices and its save for !undo stay small) and its own change saved for `!undo` just before it
// is sent. What hangs on a side (a torch on a wall, a bed's foot) may lean on the next part: a part's hanging blocks and
// liquids go once every part round it has its plain blocks (`stageOrder`).

/**
 * A part's cells at most (FRESH_MAX: a grid this small looks for every kind's box again after each step, the planner's
 * best). The gothic castle (70 x 53 x 78, 27 165 blocks with its site work) in tiles of 18 x 16: 20 parts, 5 821
 * commands, each part's plan a second or two, the bot's longest wait under 50 ms (one grid of 289 380 cells: 122 ms a
 * step, over 380 MB).
 */
export const PART_CELLS = FRESH_MAX;
/** A part's tile side at least and at most: from beside a tile of 32 the bot reaches its far side (COMMAND_REACH_CHUNKS). */
export const PART_SIDE_MIN = 8;
export const PART_SIDE_MAX = 32;
/** A build of at most this many cells in a box at most ONE_PART_SIDE across is one part (as Track B33 planned it). */
export const ONE_PART_CELLS = 65_536;
export const ONE_PART_SIDE = 64;
/**
 * The largest instant build: the world's whole height, 512 across. Its cells are read part by part as the bot gets to
 * them, each part planned and saved by itself; what grows with the box is the job's time, its walks and the saves the
 * world keeps for `!undo` (docs/dev/operator.md "Parts of a build").
 */
export const INSTANT_MAX: Readonly<Vec3> = { x: 512, y: 384, z: 512 };

/** One part of a build: its columns (the build's whole height) and where it sits among the tiles. */
export interface PartCut {
  box: Box;
  ix: number;
  iz: number;
}

/** The box round the cells of `actions` (undefined: none). */
export function actionsBox(actions: readonly BuildAction[]): Box | undefined {
  if (actions.length === 0) return undefined;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const { pos: p } of actions) {
    if (p.x < min.x) min.x = p.x;
    if (p.y < min.y) min.y = p.y;
    if (p.z < min.z) min.z = p.z;
    if (p.x > max.x) max.x = p.x;
    if (p.y > max.y) max.y = p.y;
    if (p.z > max.z) max.z = p.z;
  }
  return { min, max };
}

/** The side of a part's tile for a build `height` high: the most whose columns hold at most PART_CELLS cells. */
export function partSide(height: number): number {
  return Math.max(PART_SIDE_MIN, Math.min(PART_SIDE_MAX, Math.floor(Math.sqrt(PART_CELLS / Math.max(1, height)))));
}

/** `n` cells from `lo` in the fewest even runs of at most `side`: [first, last] each. */
function evenRuns(lo: number, n: number, side: number): [number, number][] {
  const k = Math.max(1, Math.ceil(n / side));
  const out: [number, number][] = [];
  for (let i = 0, at = lo; i < k; i++) {
    const w = Math.floor(n / k) + (i < n % k ? 1 : 0);
    out.push([at, at + w - 1]);
    at += w;
  }
  return out;
}

/**
 * The parts of a build's box: one part when it is small (ONE_PART_CELLS, ONE_PART_SIDE); else tiles of whole columns
 * of at most `side` a side, in even runs, row by row with every other row turned back (each part next to the one
 * before it: short walks between them).
 */
export function cutParts(box: Box, side = partSide(box.max.y - box.min.y + 1)): PartCut[] {
  const sx = box.max.x - box.min.x + 1;
  const sy = box.max.y - box.min.y + 1;
  const sz = box.max.z - box.min.z + 1;
  if (sx * sy * sz <= ONE_PART_CELLS && sx <= ONE_PART_SIDE && sz <= ONE_PART_SIDE) return [{ box, ix: 0, iz: 0 }];
  const xs = evenRuns(box.min.x, sx, side);
  const zs = evenRuns(box.min.z, sz, side);
  const out: PartCut[] = [];
  xs.forEach(([x0, x1], ix) => {
    const row = zs.map(([z0, z1], iz) => ({ box: { min: { x: x0, y: box.min.y, z: z0 }, max: { x: x1, y: box.max.y, z: z1 } }, ix, iz }));
    out.push(...(ix % 2 ? row.reverse() : row));
  });
  return out;
}

/** For each part, the parts that touch it (a side or a corner). */
export function partNeighbours(cut: readonly PartCut[]): number[][] {
  return cut.map((a, i) => cut.flatMap((b, j) => (j !== i && Math.abs(a.ix - b.ix) <= 1 && Math.abs(a.iz - b.iz) <= 1 ? [j] : [])));
}

/** The part a column is in (its index in `cut`), or -1. */
export function partAt(cut: readonly PartCut[], x: number, z: number): number {
  return cut.findIndex((c) => x >= c.box.min.x && x <= c.box.max.x && z >= c.box.min.z && z <= c.box.max.z);
}

/**
 * A resolved build's steps by part, in order; and the parts that hold a cell another part's command sets with its
 * holder (a bed's foot across the cut): saved for `!undo` before that command, whether they have commands of their own
 * or not (`holds`).
 */
export function splitActions(actions: readonly BuildAction[], cut: readonly PartCut[]): { parts: BuildAction[][]; holds: boolean[] } {
  const parts: BuildAction[][] = cut.map(() => []);
  const holds = cut.map(() => false);
  // (the lookup by column: the cut's runs)
  const xi = new Map<number, number>();
  const zi = new Map<number, number>();
  for (const c of cut) {
    for (let x = c.box.min.x; x <= c.box.max.x; x++) xi.set(x, c.ix);
    for (let z = c.box.min.z; z <= c.box.max.z; z++) zi.set(z, c.iz);
  }
  const index = new Map<string, number>(cut.map((c, i) => [`${c.ix},${c.iz}`, i]));
  const at = (p: Cell): number => index.get(`${xi.get(p.x)},${zi.get(p.z)}`) ?? -1;
  let holder = -1;
  for (const a of actions) {
    const i = at(a.pos);
    if (i < 0) continue;
    parts[i]!.push(a);
    // (an `also` follows its holder's `want`: a door's upper half, a bed's foot)
    if (a.t === 'also' && holder >= 0 && holder !== i) holds[i] = true;
    if (a.t === 'want') holder = i;
  }
  return { parts, holds };
}

/** The pass a command goes in: the plain blocks and what falls (0), what hangs (1), the liquids (2). */
export function passOf(phase: Phase): 0 | 1 | 2 {
  return phase <= PHASE.falls ? 0 : phase === PHASE.hangs ? 1 : 2;
}

/**
 * The order of a job's stages (`[part, pass]`): each part's plain blocks in the cut's order, and a part's hanging
 * blocks and liquids (passes 1 and 2) as soon as it and every part touching it have their plain blocks.
 */
export function stageOrder(cut: readonly PartCut[]): [number, 0 | 1 | 2][] {
  const nb = partNeighbours(cut);
  const plain = new Set<number>();
  const finished = new Set<number>();
  const out: [number, 0 | 1 | 2][] = [];
  for (let i = 0; i < cut.length; i++) {
    out.push([i, 0]);
    plain.add(i);
    for (let j = 0; j <= i; j++) {
      if (finished.has(j) || !plain.has(j) || !nb[j]!.every((k) => plain.has(k))) continue;
      out.push([j, 1], [j, 2]);
      finished.add(j);
    }
  }
  return out;
}

/** The box the bot may stand next to a part from: a column at least 2 out from its tile, with the tile's corners all within `reach`. */
export function standsFor(box: Box, reach: (corner: { x: number; z: number }, from: { x: number; z: number }) => boolean): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  const { min, max } = box;
  const mx = Math.floor((min.x + max.x) / 2);
  const mz = Math.floor((min.z + max.z) / 2);
  for (const d of [2, 4]) {
    const xs = [min.x - d, mx, max.x + d];
    const zs = [min.z - d, mz, max.z + d];
    for (const x of xs)
      for (const z of zs) {
        if (x === mx && z === mz) continue;
        const corners = [min.x, max.x].flatMap((cx) => [min.z, max.z].map((cz) => ({ x: cx, z: cz })));
        if (corners.every((c) => reach(c, { x: x + 0.5, z: z + 0.5 }))) out.push({ x, z });
      }
  }
  return out;
}

// ---- the operator plan ----------------------------------------------------------------------------------------------

/** A cell read back after the build: the block wanted there (air for one emptied) and the states the command gave. */
export interface CheckCell {
  pos: Cell;
  name: string;
  states: Readonly<Record<string, StateValue>>;
}

/** What an instant build's OpPlan carries (operator.ts `build`). */
export interface InstantInfo {
  /** `preset large_house at 10 -60 4`, `design cabin`, `file hut at 1 2 3`. */
  what: string;
  /** The builder's own build of the same thing (it fixes the cells left wrong): `!build design cabin`. */
  again: string;
  /** This instant build's command: `!build design cabin instant`. */
  instant: string;
  /** Cells it sets (the build's cells the world does not hold yet). */
  cells: number;
  /** The build's cells already as planned. */
  same: number;
  /** What the cells it sets hold now, by kind. */
  replaced: Map<string, number>;
  /** `/clone`s among the commands. */
  copies: number;
  commands: number;
  /** One command a cell. */
  naive: number;
  strategy: string;
  planMs: number;
  left: InstantTargets['left'];
  refused: InstantTargets['refused'];
  /** Containers (and other blocks with something in them) that were the build's block already: left. */
  kept: number;
  /** The build's cells, read back when its commands are sent. */
  check: CheckCell[];
  /** Commands a minute it is sent at. */
  perMinute: number;
  /** Track CB1: commands sent before the first is answered (absent: one at a time). */
  inFlight?: number;
  /** Track B36: the box round the whole build. */
  box: Box;
  /** Track B36: its parts (one for a small build), in the order they are sent. */
  parts: InstantPart[];
  /** Track B36: parts with blocks not planned yet (not loaded when it was shown: planned when the bot gets there). */
  unplanned: number;
  /** Track B36: the commands those parts are guessed to take (their blocks at the planned parts' blocks a command). */
  estimate: number;
  /** Track B36: the build's own words (`design cabin`): `!build resume` plans it again from them. */
  args: readonly string[];
  /** Track B38: the cells the build's runs before changed (a resumed build's): its job adds its own to them. */
  touched?: Touched;
  /** Track RF14 (W2): about how long the walks to its parts take from where the bot stood when it was planned, s. */
  walkS?: number;
  /** Track BD2: what the build chose for the place (a map art's square and level), a line of the preview. */
  note?: string;
}

export interface InstantMeta {
  what: string;
  again: string;
  instant: string;
  perMinute: number;
  /** Track CB1: commands sent before the first is answered (absent or 1: one at a time). */
  inFlight?: number;
  /** Track B36: the build's own words (`design cabin`). */
  args?: readonly string[];
  /** Track BD2: what the build chose for the place, said under the preview (a map art's square and level). */
  note?: string;
}

/** The world box of a grid. */
export function gridBox(g: Pick<Grid, 'min' | 'sx' | 'sy' | 'sz'>): Box {
  return { min: { ...g.min }, max: { x: g.min.x + g.sx - 1, y: g.min.y + g.sy - 1, z: g.min.z + g.sz - 1 } };
}

/** The instant build's facts for its OpPlan: the commands' texts and boxes, what the cells hold now, what is read back. */
export function instantInfo(g: Grid, r: PlanResult, t: InstantTargets, m: InstantMeta): { info: InstantInfo; steps: PartStep[] } {
  const replaced = new Map<string, number>();
  let same = 0;
  // (a cell set with its holder, a door's upper half, is air until then: neither as planned already nor replaced)
  const along = new Set(t.also.map((c) => ((c.pos.y - g.min.y) * g.sz + (c.pos.z - g.min.z)) * g.sx + (c.pos.x - g.min.x)));
  for (let i = 0; i < g.n; i++) {
    if (g.fixed[i] || along.has(i)) continue;
    if (g.start[i] === g.target[i]) {
      if (g.own[i]) same++;
      continue;
    }
    const from = g.kinds[g.start[i]!]!.name;
    replaced.set(from, (replaced.get(from) ?? 0) + 1);
  }
  const alsoAt = new Set(t.also.map((c) => cellKey(c.pos)));
  const check: CheckCell[] = [...t.input.targets.filter((c) => !alsoAt.has(cellKey(c.pos))).map((c) => ({ pos: c.pos, name: c.kind.name, states: c.kind.states })), ...t.also];
  const box = gridBox(g);
  // (Track B37: a step's phase and a copy's source: what a step put aside for a player holds back, operator.ts nextStep)
  const steps: PartStep[] = r.ops.map((o) => ({ cmd: commandOf(g, o), box: worldBox(g, opBox(o)), phase: o.phase, ...(o.op === 'clone' ? { reads: worldBox(g, o.src) } : {}) }));
  const passes: [PartStep[], PartStep[], PartStep[]] = [[], [], []];
  r.ops.forEach((o, i) => passes[passOf(o.phase)].push(steps[i]!));
  const part: PartPlan = { box, passes, cells: r.cells, same, replaced, copies: r.clones, commands: r.ops.length, naive: r.naive, strategy: r.strategy, planMs: r.ms, left: t.left, kept: t.kept, check };
  const info: InstantInfo = { ...m, cells: r.cells, same, replaced, copies: r.clones, commands: r.ops.length, naive: r.naive, strategy: r.strategy, planMs: r.ms, left: t.left, refused: t.refused, kept: t.kept, check, box, parts: [{ cut: { box, ix: 0, iz: 0 }, actions: [], holds: false, plan: part }], unplanned: 0, estimate: 0, args: m.args ?? [] };
  return { info, steps };
}

/** Track B36: a command of a part (its text and the box it changes). */
export interface PartStep {
  cmd: string;
  box: Box;
  /** Track B37: its phase (a falling block's after every plain one of its pass). */
  phase?: Phase;
  /** Track B37: the cells a `/clone` copies from. */
  reads?: Box;
}

/** Track B36: a part's plan: its grid's box (saved for `!undo`), its commands by pass, and its facts. */
export interface PartPlan {
  box: Box;
  passes: [PartStep[], PartStep[], PartStep[]];
  cells: number;
  same: number;
  replaced: Map<string, number>;
  copies: number;
  commands: number;
  naive: number;
  strategy: string;
  planMs: number;
  left: InstantTargets['left'];
  kept: number;
  check: CheckCell[];
}

/** Track B36: one part of an instant build: its columns, its steps, whether it holds a cell another part's command sets, its plan once made. */
export interface InstantPart {
  cut: PartCut;
  actions: BuildAction[];
  holds: boolean;
  plan?: PartPlan;
}

/** Track B36: a part's targets planned (in slices: the bot keeps its ticks); undefined when they set nothing. */
export async function planPart(t: InstantTargets, o: PlanOptions = {}): Promise<PartPlan | undefined> {
  if (t.input.targets.length === 0) return undefined;
  const g = gridOf(t.input);
  if ('error' in g) return undefined;
  const r = await planInstantAsync(g, o);
  return instantInfo(g, r, t, { what: '', again: '', instant: '', perMinute: 0 }).info.parts[0]!.plan;
}

/** Track B36: the commands a part's plan sends, and the saves it makes for `!undo` (each within one structure's and one command's limit). */
export function partSaves(box: Box): Box[] {
  const sx = box.max.x - box.min.x + 1;
  const sy = box.max.y - box.min.y + 1;
  const sz = box.max.z - box.min.z + 1;
  const h = Math.max(1, Math.min(sy, Math.floor(FILL_MAX / (sx * sz))));
  const out: Box[] = [];
  for (let y = box.min.y; y <= box.max.y; y += h) out.push({ min: { ...box.min, y }, max: { ...box.max, y: Math.min(box.max.y, y + h - 1) } });
  return out;
}

/**
 * Track B36: the whole build's facts from its parts (the planned ones summed; the rest counted by `estimate`: their
 * blocks at the planned parts' blocks a command).
 */
export function partsInfo(parts: readonly InstantPart[], m: InstantMeta, box: Box, refused: InstantTargets['refused']): InstantInfo {
  const replaced = new Map<string, number>();
  let cells = 0;
  let same = 0;
  let copies = 0;
  let commands = 0;
  let planMs = 0;
  let kept = 0;
  let plannedSteps = 0;
  let unplannedSteps = 0;
  let unplanned = 0;
  const left: InstantTargets['left'] = [];
  const check: CheckCell[] = [];
  const strategies = new Map<string, number>();
  for (const p of parts) {
    const q = p.plan;
    const n = p.actions.filter((a) => a.t !== 'flow').length;
    if (!q) {
      if (n) unplanned++;
      unplannedSteps += n;
      continue;
    }
    plannedSteps += n;
    cells += q.cells;
    same += q.same;
    copies += q.copies;
    commands += q.commands;
    planMs += q.planMs;
    kept += q.kept;
    left.push(...q.left);
    check.push(...q.check);
    for (const [k, v] of q.replaced) replaced.set(k, (replaced.get(k) ?? 0) + v);
    if (q.commands) strategies.set(q.strategy, (strategies.get(q.strategy) ?? 0) + 1);
  }
  const estimate = unplannedSteps ? Math.ceil((unplannedSteps * Math.max(1, commands)) / Math.max(1, plannedSteps)) : 0;
  const strategy = [...strategies].sort((a, b) => b[1] - a[1]).map(([k, v]) => (parts.length > 1 ? `${k} ${v}` : k)).join(', ') || 'none';
  return { ...m, cells, same, replaced, copies, commands, naive: cells, strategy, planMs, left, refused, kept, check, box, parts: [...parts], unplanned, estimate, args: m.args ?? [] };
}

/**
 * Track BD2: the most cells read back wrong that an instant build sets again by itself, one `/setblock` each (more is a
 * build gone wrong in a way a second command does not fix: its end line names the commands that do).
 */
export const SET_AGAIN_MAX = 512;

/** Track BD2: the `/setblock` that sets a cell read back wrong again (as commandOf writes one cell). */
export function setblockCommand(c: CheckCell): string {
  return `/setblock ${c.pos.x} ${c.pos.y} ${c.pos.z} ${c.name}${Object.keys(c.states).length ? ` ${statesText(c.states)}` : ''}`;
}

/**
 * Track BD2: a cell of a block of two cells (a door, a bed, a tall plant): its holder's command sets both, so neither is
 * set again by itself (the end line names the commands that set them).
 */
export function twoCell(c: CheckCell): boolean {
  return /(_door|^wooden_door|^iron_door|bed)$/.test(c.name) || 'upper_block_bit' in c.states || 'head_piece_bit' in c.states;
}

/** The cells read back that are not as planned (`blockAt`: the world model; a cell not loaded is not counted). */
export function wrongAfter(check: readonly CheckCell[], blockAt: (p: Cell) => { name: string; states?: Readonly<Record<string, unknown>> } | undefined): { pos: Cell; want: string; have: string }[] {
  const out: { pos: Cell; want: string; have: string }[] = [];
  for (const c of check) {
    const w = blockAt(c.pos);
    if (!w) continue;
    const ok = c.name === 'air' ? isAirName(w.name) : sameBlock(c.name, w.name) && statesMatch(c.states, w.states);
    if (!ok) out.push({ pos: c.pos, want: c.name, have: blockId(w.name) });
  }
  return out;
}
