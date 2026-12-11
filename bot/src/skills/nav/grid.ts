// Navigation grid: where can the body stand, is a column of cells free for
// it, can it cross a door or gate cell, and is a cell under the open sky? A node is the integer cell
// (x, y, z) that contains the feet: feet height in [y, y + 1). The floor is either a partial block
// inside that cell (slab, carpet, snow layer, soul sand ...) or a block with a top of exactly 1 in the
// cell below. See docs/pathfinding.md.
import { classify, type TerrainClass } from '../terrain/classify.ts';
import { boxesAtCell, type TerrainSource } from '../terrain/query.ts';
import { blockInfoOf, doorBoxes, partialBoxes } from '../terrain/shapes.ts';
import { PHYSICS } from '../input/physics.ts';
import type { Box } from '../../world/types.ts';
import { YES, avoidWalkingInto, canWalkOn, canWalkThroughClass, fullFloor, isClimbable, isStillWater } from './baritone/helper.ts'; // the shared rule set
import { handUsable } from '../interact/use.ts'; // iron doors / trapdoors are redstone only (UseSkill refuses them at run time)
import { EYE, diveWater } from './water.ts'; // under water

/** Packs integer block coordinates into one exact double (x, z within +-2^20, y within +-512). */
export function cellKey(x: number, y: number, z: number): number {
  return ((x + 1048576) * 2097152 + (z + 1048576)) * 1024 + (y + 512);
}

/** Result of `stand()`: a feet height, `BLOCKED`, or `UNKNOWN` (some block is not loaded). */
export const BLOCKED = Number.NaN;
export const UNKNOWN = undefined;

/** `crossing()`: the body passes, passes after toggling the door / gate, or not at all. */
export const CROSS_CLEAR = 0;
export const CROSS_TOGGLE = 1;
export const CROSS_BLOCKED = 2;
export type Crossing = typeof CROSS_CLEAR | typeof CROSS_TOGGLE | typeof CROSS_BLOCKED;

/** The body's half width plus nothing: the corridor a body walking along a cell's centre line sweeps. */
const CORRIDOR_LO = 0.5 - PHYSICS.width / 2;
const CORRIDOR_HI = 0.5 + PHYSICS.width / 2;
const EPS = 1e-6;
/** Column top sentinels of the sky cache. */
const SKY_UNSET = -2147483648;
const SKY_NONE = -1000000;

const chunkKey = (x: number, z: number): number => ((x >> 4) + 65536) * 131072 + ((z >> 4) + 65536);

/** Some box blocks a body walking through the cell's centre line along `axis` (0 = x, 2 = z). */
function blocksCorridor(boxes: readonly Box[], axis: 0 | 2): boolean {
  for (const b of boxes) {
    if (b[1] >= 1 - EPS || b[4] <= EPS) continue;
    const lo = axis === 0 ? b[2] : b[0];
    const hi = axis === 0 ? b[5] : b[3];
    if (lo < CORRIDOR_HI - EPS && hi > CORRIDOR_LO + EPS) return true;
  }
  return false;
}

/** A door or fence gate: a cell the body may stand in once it is open. */
const isPassage = (c: TerrainClass): boolean => c.openable === 'door' || c.openable === 'gate';

/** NavGrid.variety bits: water, a climber, a climber with a collision box (ladder) was classified. */
export const VARIETY_WATER = 1;
export const VARIETY_CLIMBER = 2;
export const VARIETY_LADDER = 4;
/** a trapdoor (open or closed) was classified (the planner's hatch moves run from then on). */
export const VARIETY_TRAPDOOR = 8;

/**
 * an open trapdoor whose panel stands at one side of its cell (one box, full height, at most 0.25
 * thick): the body passes it like a ladder's thin box (decision 0048). Measured on BDS 1.26.60: it is not
 * climbed (not even right above a ladder), and minecraft-data's per-direction boxes match the server.
 */
export function isPanel(c: TerrainClass): boolean {
  if (c.openable !== 'trapdoor' || !c.open || c.boxes.length !== 1) return false;
  return thinPanel(c.boxes[0]!);
}

/** a full-height box at most 0.25 thick along x or z (an open trapdoor's panel). */
function thinPanel(b: Box): boolean {
  if (b[1] > EPS || b[4] < 1 - EPS) return false;
  return b[3] - b[0] <= 0.25 + EPS || b[5] - b[2] <= 0.25 + EPS;
}

/**
 * thin boxes let a cardinal walk along (dx, dz) enter (`enter`) or leave their cell through the
 * cell's centre (the `climberLets` rule: a box on the far side when entering is fine, the body
 * stops in front of it; leaving towards it is not).
 */
function thinLets(boxes: readonly Box[], dx: number, dz: number, enter: boolean): boolean {
  const axis = dx !== 0 ? 0 : 2;
  const dir = dx + dz;
  for (const b of boxes) {
    const lo = axis === 0 ? b[0] : b[2];
    const hi = axis === 0 ? b[3] : b[5];
    const plo = axis === 0 ? b[2] : b[0];
    const phi = axis === 0 ? b[5] : b[3];
    if (!(plo < CORRIDOR_HI - EPS && phi > CORRIDOR_LO + EPS)) continue; // beside the corridor
    // the body sweeps [-inf, 0.8] entering along +axis, [0.2, +inf] leaving along +axis
    const sweptLo = enter === dir > 0 ? -Infinity : CORRIDOR_LO;
    const sweptHi = enter === dir > 0 ? CORRIDOR_HI : Infinity;
    if (lo < sweptHi - EPS && hi > sweptLo + EPS) return false;
  }
  return true;
}

const toggledTrapdoors = new Map<string, readonly Box[]>();

/** boxes of a trapdoor with `open_bit` flipped (minecraft-data's shape, else the donor's by name suffix). */
export function toggledTrapdoorBoxes(c: TerrainClass): readonly Box[] {
  const key = `${c.name}|${JSON.stringify(c.states)}`;
  let hit = toggledTrapdoors.get(key);
  if (!hit) {
    const states = { ...c.states, open_bit: c.open ? 0 : 1 };
    try {
      hit = blockInfoOf(c.name, states).boxes;
    } catch {
      hit = partialBoxes(c.name, states) ?? [[0, 0, 0, 1, 1, 1]];
    }
    toggledTrapdoors.set(key, hit);
  }
  return hit;
}

/** a block the body climbs on BDS 1.26.60 (terrain/query.ts CLIMBERS). the helper's `isClimbable`. */
export const isClimber = (c: TerrainClass): boolean => isClimbable(c);
/** scaffolding (stood on unless sneaking, climbed by jump / sneak: not modelled; an obstacle). */
const isScaffold = (c: TerrainClass): boolean => c.name === 'scaffolding';
/**
 * the body may occupy the cell: no collision box (a climber's thin box aside), no liquid, no
 * hazard, no scaffolding. Baritone's `canWalkThrough` class rule (nav/baritone/helper.ts); a
 * still water source answers MAYBE there and is entered by the swim moves only (`swim`). an
 * open trapdoor's panel is a thin box like a ladder's (`isPanel`; the helper's rule is unchanged).
 */
const passable = (c: TerrainClass): boolean => canWalkThroughClass(c) === YES || isPanel(c);
/** water the body swims on: a source (or a waterlogged plant without depth), not a bubble column. helper `isStillWater`. */
const stillWater = (c: TerrainClass): boolean => isStillWater(c);
const SIDES: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const closedGateBoxes = new Map<string, readonly Box[]>();

/** Boxes of a gate with `open_bit` flipped. */
function toggledGateBoxes(c: TerrainClass): readonly Box[] {
  if (!c.open) return [];
  const key = `${c.name}|${JSON.stringify(c.states)}`;
  let hit = closedGateBoxes.get(key);
  if (!hit) {
    try {
      hit = blockInfoOf(c.name, { ...c.states, open_bit: 0 }).boxes;
    } catch {
      hit = [[0, 0, 0, 1, 1.5, 1]];
    }
    closedGateBoxes.set(key, hit);
  }
  return hit;
}

export class NavGrid {
  readonly source: TerrainSource;
  private readonly cells = new Map<number, TerrainClass>();
  /** stand() results (feet or NaN); unknown results are not cached. */
  private readonly stands = new Map<number, number>();
  /** swim() results (feet or NaN), like `stands`. */
  private readonly swims = new Map<number, number>();
  /** dive() results (feet or NaN), like `swims` (dive reads swim's cells and the head cell). */
  private readonly dives = new Map<number, number>();
  /** Highest roof block per column, 16 x 16 per chunk (SKY_UNSET = not computed). */
  private readonly sky = new Map<number, Int32Array>();
  private readonly minYOpt: number | undefined;
  /** Lookups served (for perf reports). */
  lookups = 0;
  /** Sky columns scanned (for perf reports). */
  skyScans = 0;
  /** VARIETY_* bits of the cells classified so far (sticky). */
  variety = 0;

  constructor(source: TerrainSource, opts: { minY?: number } = {}) {
    this.source = source;
    this.minYOpt = opts.minY;
  }

  /** Classification of a cell, cached; undefined = not loaded. */
  cls(x: number, y: number, z: number): TerrainClass | undefined {
    this.lookups++;
    const k = cellKey(x, y, z);
    const hit = this.cells.get(k);
    if (hit) return hit;
    const b = this.source.blockAt(x, y, z);
    if (!b) return undefined; // not cached: chunks arrive later
    const c = classify(b);
    this.cells.set(k, c);
    // what kinds of movement-variety cells this grid has seen (the planner skips the checks until then)
    if (c.liquid === 'water') this.variety |= VARIETY_WATER;
    if (c.climbable && isClimber(c)) this.variety |= c.boxes.length ? VARIETY_CLIMBER | VARIETY_LADDER : VARIETY_CLIMBER;
    // trapdoors; an open one's panel is a thin box the ladder checks (climberLets) look at
    if (c.openable === 'trapdoor') this.variety |= isPanel(c) ? VARIETY_TRAPDOOR | VARIETY_LADDER : VARIETY_TRAPDOOR;
    return c;
  }

  /** Forget a cell (block update). */
  invalidate(x: number, y: number, z: number): void {
    this.cells.delete(cellKey(x, y, z));
    // stand(x, y', z) reads cells y' - 1 .. y' + 2 of its column
    for (let dy = -2; dy <= 1; dy++) this.stands.delete(cellKey(x, y + dy, z));
    const col = this.sky.get(chunkKey(x, z));
    if (col) col[(x & 15) * 16 + (z & 15)] = SKY_UNSET;
    // swim(x, y', z) reads cells y' .. y' + 2 of its column and the 4 cells beside y'
    if (this.swims.size) {
      for (let dy = -2; dy <= 0; dy++) this.swims.delete(cellKey(x, y + dy, z));
      for (const [dx, dz] of SIDES) this.swims.delete(cellKey(x + dx, y, z + dz));
    }
    // dive(x, y', z) reads swim(x, y', z) and cell y' + 1
    if (this.dives.size) {
      for (let dy = -2; dy <= 0; dy++) this.dives.delete(cellKey(x, y + dy, z));
      for (const [dx, dz] of SIDES) this.dives.delete(cellKey(x + dx, y, z + dz));
    }
  }

  clear(): void {
    this.cells.clear();
    this.stands.clear();
    this.swims.clear();
    this.dives.clear();
    this.sky.clear();
  }

  /** The body may occupy this cell: no collision (a ladder's thin box aside), no liquid, no hazard. undefined = unknown. */
  free(x: number, y: number, z: number): boolean | undefined {
    const c = this.cls(x, y, z);
    if (!c) return undefined;
    return passable(c);
  }

  // ---- movement variety (docs/dev/pathfinding.md "Movement variety") ----------------------

  /** the cell holds a block the body climbs (ladder, vines; not scaffolding). undefined = unknown. */
  climbable(x: number, y: number, z: number): boolean | undefined {
    const c = this.cls(x, y, z);
    return c && isClimber(c);
  }

  /**
   * feet height (y) of a body climbing in cell (x, y, z): the cell holds a climber and the
   * body's cells (y, y + 1) are passable. BLOCKED / UNKNOWN as for `stand`.
   */
  climb(x: number, y: number, z: number): number | undefined {
    const c = this.cls(x, y, z);
    if (!c) return UNKNOWN;
    if (!isClimber(c) || c.liquid || c.danger) return BLOCKED;
    const h = this.cls(x, y + 1, z);
    if (!h) return UNKNOWN;
    return passable(h) ? y : BLOCKED;
  }

  /**
   * feet height (y) of a body swimming on the surface of cell (x, y, z): a still water cell
   * (a source: no flow push, which the physics does not model, and no bubble column) with free air
   * in the two cells above (the body bobs up to 0.6 out of the water), and no flowing water or lava
   * next to it. Depth-1 water over a floor (wading) counts too. BLOCKED / UNKNOWN as for `stand`.
   */
  swim(x: number, y: number, z: number): number | undefined {
    const k = cellKey(x, y, z);
    const hit = this.swims.get(k);
    if (hit !== undefined) return hit;
    const f = this.computeSwim(x, y, z);
    if (f !== undefined) this.swims.set(k, f);
    return f;
  }

  private computeSwim(x: number, y: number, z: number): number | undefined {
    const c = this.cls(x, y, z);
    if (!c) return UNKNOWN;
    if (!stillWater(c) || c.boxes.length) return BLOCKED;
    for (let dy = 1; dy <= 2; dy++) {
      const a = this.cls(x, y + dy, z);
      if (!a) return UNKNOWN;
      if (a.boxes.length || avoidWalkingInto(a)) return BLOCKED; // helper avoidWalkingInto (liquids, hazards)
    }
    for (const [dx, dz] of SIDES) {
      const n = this.cls(x + dx, y, z + dz);
      if (!n) return UNKNOWN;
      // a still water neighbour is fine (the lane); lava, flowing water (a push the physics does not model) and hazards are not
      if (n.liquid === 'lava' || (n.liquid === 'water' && !stillWater(n)) || n.danger) return BLOCKED;
    }
    return y;
  }

  /**
   * feet height (y) of a body under water in cell (x, y, z) (a dive node): the feet cell holds
   * water the body moves through (water.ts `diveWater`: a source, flowing or falling water, kelp, seagrass;
   * no bubble column, no box) and the head cell (y + 1) holds such water or is passable; a cell that is a
   * surface swim node (`swim`) is not a dive node. The body floats there on the jump and sneak keys (the
   * follower holds its depth). BLOCKED / UNKNOWN as for `stand`.
   */
  dive(x: number, y: number, z: number): number | undefined {
    const k = cellKey(x, y, z);
    const hit = this.dives.get(k);
    if (hit !== undefined) return hit;
    const f = this.computeDive(x, y, z);
    if (f !== undefined) this.dives.set(k, f);
    return f;
  }

  private computeDive(x: number, y: number, z: number): number | undefined {
    const c = this.cls(x, y, z);
    if (!c) return UNKNOWN;
    if (!diveWater(c)) return BLOCKED;
    const h = this.cls(x, y + 1, z);
    if (!h) return UNKNOWN;
    if (!diveWater(h) && !passable(h)) return BLOCKED;
    const s = this.swim(x, y, z);
    if (s === undefined) return UNKNOWN;
    return Number.isNaN(s) ? y : BLOCKED;
  }

  /** cell (x, y, z) is water a body moves through (water.ts `diveWater`). undefined = not loaded. */
  water(x: number, y: number, z: number): boolean | undefined {
    const c = this.cls(x, y, z);
    return c && diveWater(c);
  }

  /** the eye of a body with its feet at the bottom of cell (x, y, z) is under water (the air runs down there). */
  submerged(x: number, y: number, z: number): boolean {
    const c = this.cls(x, y + 1, z);
    if (c?.liquid === 'water') return EYE - 1 < c.liquidHeight;
    // a passable cell without liquid under water is a waterlogged block (the world model does not read
    // the water layer, docs/world-model.md "Known gaps"; water over a free cell would flow into it): the head is wet
    // (Realm 2026-11-08: a partial plan ended on a lake's floor with the head "dry" in such a cell, the body drowned)
    return c !== undefined && c.liquid === undefined && c.boxes.length === 0 && this.cls(x, y + 2, z)?.liquid === 'water';
  }

  /**
   * a cardinal walk along (dx, dz) that enters (`enter`) or leaves cell (x, y, z) through
   * its centre is not stopped by a climber's thin box there (a ladder on the far side when entering is
   * fine: the body stops in front of it; leaving towards it is not).
   */
  climberLets(x: number, y: number, z: number, dx: number, dz: number, enter: boolean): boolean {
    const c = this.cls(x, y, z);
    if (!c || !(isClimber(c) || isPanel(c)) || !c.boxes.length) return true; // an open trapdoor's panel too
    return thinLets(c.boxes, dx, dz, enter);
  }

  /** the cell holds a climber with a collision box (a ladder). or an open trapdoor's panel. */
  thinClimber(x: number, y: number, z: number): boolean {
    const c = this.cls(x, y, z);
    return !!c && ((isClimber(c) && c.boxes.length > 0) || isPanel(c));
  }

  // ---- trapdoors in floors and ceilings (hatches; decision 0048) -----------------------------

  /**
   * how the body passes vertically through trapdoor cell (x, y, z): CROSS_CLEAR (open: its panel
   * stands at one side and the 0.6-wide body fits beside it and beside a ladder's box above or below),
   * CROSS_TOGGLE (closed, opened by hand, and open it would be CROSS_CLEAR), CROSS_BLOCKED (not a trapdoor,
   * a closed iron one, no room). undefined = not loaded.
   */
  hatch(x: number, y: number, z: number): Crossing | undefined {
    const c = this.cls(x, y, z);
    if (!c) return undefined;
    if (c.openable !== 'trapdoor' || c.liquid || c.danger) return CROSS_BLOCKED;
    const open = c.open ? c.boxes : toggledTrapdoorBoxes(c);
    if (open.length !== 1 || !thinPanel(open[0]!) || !this.hatchRoom(x, y, z, open[0]!)) return CROSS_BLOCKED;
    if (c.open) return CROSS_CLEAR;
    return handUsable(c.name) ? CROSS_TOGGLE : CROSS_BLOCKED; // an iron trapdoor is redstone only
  }

  /** the free width beside panel `b` and beside a ladder's box in the cells above / below fits the body (+0.02). */
  private hatchRoom(x: number, y: number, z: number, b: Box): boolean {
    for (const axis of [0, 2] as const) {
      let lo = 0;
      let hi = 1;
      const cut = (box: Box): void => {
        const a0 = axis === 0 ? box[0] : box[2];
        const a1 = axis === 0 ? box[3] : box[5];
        if (a1 - a0 > 0.5) return; // spans this axis: not a strip at one of its sides
        if (a0 < EPS) lo = Math.max(lo, a1);
        else if (a1 > 1 - EPS) hi = Math.min(hi, a0);
      };
      cut(b);
      for (const dy of [-1, 1]) {
        const n = this.cls(x, y + dy, z);
        if (n && isClimber(n)) for (const box of n.boxes) cut(box);
      }
      if (hi - lo < PHYSICS.width + 0.02) return false;
    }
    return true;
  }

  /**
   * a cardinal walk along (dx, dz) entering (`enter`) or leaving trapdoor cell (x, y, z) is not
   * stopped by its panel once the trapdoor is open (its boxes now, or toggled when it is closed). True for
   * other cells.
   */
  hatchLets(x: number, y: number, z: number, dx: number, dz: number, enter: boolean): boolean {
    const c = this.cls(x, y, z);
    if (c?.openable !== 'trapdoor') return true;
    return thinLets(c.open ? c.boxes : toggledTrapdoorBoxes(c), dx, dz, enter);
  }

  /** Cells y0..y1 (inclusive) of a column are all free. undefined = some unknown. */
  freeColumn(x: number, y0: number, y1: number, z: number): boolean | undefined {
    for (let y = y0; y <= y1; y++) {
      const f = this.free(x, y, z);
      if (f !== true) return f;
    }
    return true;
  }

  /**
   * Feet height of a body standing in node (x, y, z), or BLOCKED (NaN), or UNKNOWN (undefined).
   * Checks the floor, the cell itself and the head room for a 1.8 high body. Door and gate cells are
   * BLOCKED here (see `standThrough`).
   */
  stand(x: number, y: number, z: number): number | undefined {
    const k = cellKey(x, y, z);
    const hit = this.stands.get(k);
    if (hit !== undefined) return hit;
    const f = this.computeStand(x, y, z, false);
    if (f !== undefined) this.stands.set(k, f);
    return f;
  }

  /**
   * Like `stand`, but door and fence gate cells (open or closed) count as free: the feet height of a
   * body standing in a doorway. Only cardinal walks use such nodes (with `crossing`).
   */
  standThrough(x: number, y: number, z: number): number | undefined {
    return this.computeStand(x, y, z, true);
  }

  /**
   * feet height of a body resting in cell (x, y, z) on a top the stand rule takes for no floor: a box top of
   * 1 to 1.5 in the cell below (a fence's, a wall's or a closed gate's 1.5; a cauldron's or a composter's rim, whose top
   * does not cover the centre; magma, a cactus) or a top under 1 in the cell itself that is no floor (it does not cover
   * the centre, or a hazard: pointed dripstone), or the inside of a bowl in the cell itself (a hopper's funnel). The
   * cells from the feet to the head are free (as for `stand`); no liquid, climber or
   * scaffolding in the floor or the feet cell. BLOCKED / UNKNOWN as for `stand`. Never a node the planner walks into:
   * only a start (PathOptions.startFeet).
   * `height` the body's height the head room is asked for: 1.8 standing (the default), `PHYSICS.sneakHeight`
   * 1.49 for a body the server holds crouched there (`lowPerch`).
   */
  perch(x: number, y: number, z: number, height: number = PHYSICS.height): number | undefined {
    const c = this.cls(x, y, z);
    if (!c) return UNKNOWN;
    if (isScaffold(c) || c.liquid || isClimber(c)) return BLOCKED;
    let feet: number;
    if (c.boxes.length && !isPanel(c)) {
      if (isPassage(c)) return BLOCKED;
      if (c.top < 1 - EPS) feet = y + c.top;
      else {
        // inside a bowl (a hopper's, a cauldron's, a composter's): the highest box top under 1 over the centre, every
        // higher box clear of a centred body's footprint (the rim the body steps over on its way out)
        let f = -1;
        for (const b of c.boxes) if (b[4] < 1 - EPS && b[0] <= 0.5 && b[3] >= 0.5 && b[2] <= 0.5 && b[5] >= 0.5) f = Math.max(f, b[4]);
        if (f < 0) return BLOCKED;
        for (const b of c.boxes) if (b[4] > f + EPS && b[0] < CORRIDOR_HI - EPS && b[3] > CORRIDOR_LO + EPS && b[2] < CORRIDOR_HI - EPS && b[5] > CORRIDOR_LO + EPS) return BLOCKED;
        feet = y + f;
      }
    } else {
      if (avoidWalkingInto(c)) return BLOCKED;
      const b = this.cls(x, y - 1, z);
      if (!b) return UNKNOWN;
      if (!b.boxes.length || b.liquid || isScaffold(b) || isClimber(b) || isPanel(b)) return BLOCKED;
      if (b.top < 1 - EPS || b.top > 1.5 + EPS) return BLOCKED;
      feet = y - 1 + b.top;
    }
    const headTop = Math.floor(feet + height - 1e-6);
    for (let cy = y + 1; cy <= headTop; cy++) {
      const h = this.cls(x, cy, z);
      if (!h) return UNKNOWN;
      if (!passable(h)) return BLOCKED;
    }
    return feet;
  }

  /**
   * feet height of a body resting on a perch (`perch`) where the head room is under 1.8 and at least the
   * crouched box's 1.49 (a fence's top under a roof's eave 1.5 over it): BDS holds a body there crouched, its box 1.49
   * high, with no sneak key (physics.ts `heldLow`). BLOCKED where `perch` gives a feet height (the head room is free:
   * no low perch) or none fits; UNKNOWN as for `stand`. Only a start (PathOptions.startFeet), as a perch is.
   */
  lowPerch(x: number, y: number, z: number): number | undefined {
    const full = this.perch(x, y, z);
    if (full === undefined) return UNKNOWN;
    if (!Number.isNaN(full)) return BLOCKED;
    return this.perch(x, y, z, PHYSICS.sneakHeight);
  }

  /** The body cells of a node standing at `feet` hold a door or gate. */
  hasPassage(x: number, y: number, feet: number, z: number): boolean {
    const top = Math.floor(feet + PHYSICS.height - 1e-6);
    for (let cy = y; cy <= top; cy++) {
      const c = this.cls(x, cy, z);
      if (c && isPassage(c)) return true;
    }
    return false;
  }

  private computeStand(x: number, y: number, z: number, through: boolean): number | undefined {
    const c = this.cls(x, y, z);
    if (!c) return UNKNOWN;
    let feet: number;
    if (isScaffold(c)) return BLOCKED; // scaffolding's own rules are not modelled
    if (c.boxes.length && !(through && isPassage(c)) && !isClimber(c) && !isPanel(c)) { // a panel is a thin box
      // a partial block in the cell itself is the floor (slab, carpet, snow layers, soul sand ...): the helper's canWalkOn
      if (!canWalkOn(c) || c.top >= 1) return BLOCKED;
      feet = y + c.top;
    } else {
      if (avoidWalkingInto(c)) return BLOCKED; // liquids and hazards (magma, berry bushes, powder snow, fire ...)
      const below = this.cls(x, y - 1, z);
      if (!below) return UNKNOWN;
      if (!fullFloor(below)) return BLOCKED; // a floor whose top is exactly 1 (helper fullFloor)
      feet = y;
    }
    const headTop = Math.floor(feet + PHYSICS.height - 1e-6);
    for (let cy = y + 1; cy <= headTop; cy++) {
      const h = this.cls(x, cy, z);
      if (!h) return UNKNOWN;
      if (through && isPassage(h)) continue;
      if (!passable(h)) return BLOCKED; // a ladder's thin box is no obstacle
    }
    return feet;
  }

  /**
   * How a body walking along `axis` (0 = x, 2 = z) through the centre of cell (x, y, z) gets past
   * it: CROSS_CLEAR (nothing in the way: air, an open gate, a door panel along the edge),
   * CROSS_TOGGLE (a door or gate that is in the way now and out of the way once toggled), or
   * CROSS_BLOCKED. undefined = not loaded.
   */
  crossing(x: number, y: number, z: number, axis: 0 | 2): Crossing | undefined {
    const c = this.cls(x, y, z);
    if (!c) return undefined;
    if (c.boxes.length === 0) return avoidWalkingInto(c) ? CROSS_BLOCKED : CROSS_CLEAR;
    if (!isPassage(c)) return CROSS_BLOCKED;
    const now = boxesAtCell(this.source, x, y, z, c) ?? c.boxes;
    if (!blocksCorridor(now, axis)) return CROSS_CLEAR;
    if (!handUsable(c.name)) return CROSS_BLOCKED; // an iron door in the way cannot be opened by hand (`redstoneCrossing`)
    return this.toggledClear(c, x, y, z, axis) ? CROSS_TOGGLE : CROSS_BLOCKED;
  }

  /**
   * Track DR1: a closed iron door in the way of a body walking along `axis` through cell (x, y, z) that is out of
   * the way once open. `crossing` says CROSS_BLOCKED for it (no hand opens it); the planner passes it with an
   * opener of its own (nav/redstone.ts). False for every other cell, loaded or not.
   */
  redstoneCrossing(x: number, y: number, z: number, axis: 0 | 2): boolean {
    const c = this.cls(x, y, z);
    if (c?.openable !== 'door' || handUsable(c.name) || c.liquid || c.danger) return false;
    const now = boxesAtCell(this.source, x, y, z, c) ?? c.boxes;
    return blocksCorridor(now, axis) && this.toggledClear(c, x, y, z, axis);
  }

  /**
   * Track DR1: a closed iron trapdoor (hatch) that `hatch` would pass once open (CROSS_BLOCKED there: no hand
   * opens it); the planner passes it with a lever of its own (nav/redstone.ts).
   */
  redstoneHatch(x: number, y: number, z: number): boolean {
    const c = this.cls(x, y, z);
    if (c?.openable !== 'trapdoor' || c.open || handUsable(c.name) || c.liquid || c.danger) return false;
    const open = toggledTrapdoorBoxes(c);
    return open.length === 1 && thinPanel(open[0]!) && this.hatchRoom(x, y, z, open[0]!);
  }

  /** a door / gate cell's toggled state leaves the corridor along `axis` free. */
  private toggledClear(c: TerrainClass, x: number, y: number, z: number, axis: 0 | 2): boolean {
    let toggled: readonly Box[];
    if (c.openable === 'gate') {
      toggled = toggledGateBoxes(c);
    } else {
      const lower = c.doorUpper ? this.cls(x, y - 1, z) : c;
      if (lower?.openable !== 'door') return false;
      toggled = doorBoxes(c.states, { ...lower.states, open_bit: lower.open ? 0 : 1 });
    }
    return !blocksCorridor(toggled, axis);
  }

  /** The cell a door / gate at (x, y, z) is used through (a door's lower half). */
  passageBase(x: number, y: number, z: number): { x: number; y: number; z: number } {
    const c = this.cls(x, y, z);
    return c?.doorUpper ? { x, y: y - 1, z } : { x, y, z };
  }

  /**
   * Highest block of the column that blocks the sky (TerrainClass.roof), SKY_NONE-like -1e6 when
   * there is none, undefined when some of the column is not loaded. Cached per chunk; a block update
   * in the column resets it.
   */
  skyTop(x: number, z: number): number | undefined {
    const ck = chunkKey(x, z);
    let col = this.sky.get(ck);
    const i = (x & 15) * 16 + (z & 15);
    if (col) {
      const v = col[i]!;
      if (v !== SKY_UNSET) return v;
    }
    const src = this.source;
    const start = src.columnTop ? src.columnTop(x, z) : (src.maxY ?? 319);
    if (start === undefined) return undefined;
    this.skyScans++;
    let top = SKY_NONE;
    const minY = this.minYOpt ?? src.minY ?? -64;
    for (let y = start; y >= minY; y--) {
      const b = src.blockAt(x, y, z);
      if (!b) return undefined;
      if (classify(b).roof) {
        top = y;
        break;
      }
    }
    if (!col) {
      col = new Int32Array(256).fill(SKY_UNSET);
      this.sky.set(ck, col);
    }
    col[i] = top;
    return top;
  }

  /** A node standing at `feet` in (x, y, z) has a roof somewhere above its head (false when unknown). */
  underground(x: number, z: number, feet: number): boolean {
    const top = this.skyTop(x, z);
    return top !== undefined && top > Math.floor(feet + PHYSICS.height - 1e-6);
  }

  /** Multiplier on the cost of a move that ends standing in node (x, y, z) (leaves, soul sand, ice ...). */
  factor(x: number, y: number, z: number, feet: number): number {
    const floorY = feet > y + 1e-9 ? y : y - 1;
    return this.cls(x, floorY, z)?.costFactor ?? 1;
  }

  /** Extra cost (blocks of walking) of standing in node (x, y, z); kept for callers of the v1 grid. */
  penalty(x: number, y: number, z: number, feet: number): number {
    const floorY = feet > y + 1e-9 ? y : y - 1;
    return this.cls(x, floorY, z)?.penalty ?? 0;
  }
}
