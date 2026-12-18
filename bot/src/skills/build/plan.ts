// The build planner (wave 9, Track AL; docs/build.md "Order rules", "Scaffolding"). Turns a BuildSpec
// into ordered steps on a simulated copy of the world (sim.ts):
//
//   place kinds   bottom layer first; inside a layer from the cell farthest from the bot towards the
//                 bot, so the bot never walls itself in. Every cell gets a stand that is reachable,
//                 within reach and not a cell filled later. A cell with no clickable neighbour gets a
//                 chain of up to 3 support scaffold blocks (removed at the end of its layer); a cell
//                 out of reach from every reachable stand gets a scaffold column next to it: the bot
//                 pillars up on it, places from the top what it can reach from there, then digs the
//                 column away under its feet on the way down (`buildScaffold` off: such cells are
//                 skipped). Track B9: with no column either, a step: one scaffold block on the ground
//                 from whose top a floor no walk climbs is one step up (dug with the layer's supports).
//   clear         a dig list, top layer first, in lanes back and forth inside a layer (topDown); never the block
//                 under the feet, nothing next to water or lava, nothing unbreakable.
//   replace       like clear over the cells holding `from`; each is dug and `to` placed at once.
//
// Cells already holding the wanted block count as done; cells holding another solid block are left
// (`occupied`) by fill-type builds. The planner is synchronous; `planBuildAsync` yields to the event
// loop between chunks so a big plan does not stall the bot's ticks.
import { centreDistance, BUILD_REACH, canCross, canDigFrom, canPlaceFar, canPlaceFrom, canPlaceWith, LAST_REACH, canStand, clickable, edgeDrop, halfFloor, inBody, keptStair, isLiquid, type KeptStair, NEIGHBOURS6, parseKey, passable, placeInto, reachableStands, replaceable, SimWorld, standTop, supportsOf, areaAround, type Area, type BlockLike, type BlockReader, type StandRules } from './sim.ts';
import { hung } from './hang.ts';
import { doorHinge, FACING, hingeCells, hingeSolid, itemFor, itemsLeft, layerFill, ownBlock, placementOf, resolveBlocks, sameBlock, slabShort, supportFits, unsupportedBlock, DIR_VEC, type Cardinal, type Placement } from './states.ts';
import { minedItem } from '../items/catalog.ts';
import { add, blockId, isAirName, key, MAX_BUILD_CELLS, type BuildBlock, type BuildSpec, type Cell } from './types.ts';
import { bucketsFor, fillsBySelf, isSource, isWaterBlock } from './water.ts';
import { chooseLanding, heightOver, Keeper, landings, landingOpen, STEP_DROP, WATER_DROP_MAX, type KeepRule } from './descent.ts';
import { walkwayFlood, walkwayKind, WALKWAY_S, type WalkwayNode, type WalkwayRule } from './walkway.ts';
import { plural } from '../../chat/style.ts';

/** Track B3 (decision 0128): a scaffold column is kept for the next cells while it reaches them, grown by at most this much. */
export const COLUMN_GROW = 3;
/** Track B3: a new column may be this much taller than the least that reaches its cell, when its top reaches more. */
export const COLUMN_EXTRA = 4;
/**
 * Track B7 (decision 0132): a layer's cells out of reach are tried again at most this many rounds. Each round that
 * placed one more cell used to start another over all of them: hundreds of unreachable cells beside a placed map art
 * tile planned for more than 25 minutes.
 */
export const LATER_ROUNDS = 8;
/** Track B7: blocks that fall when nothing is under them (placed only on a block that stays). */
export const GRAVITY_RE = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|[a-z_]+_concrete_powder|anvil|chipped_anvil|damaged_anvil|dragon_egg)$/;
/** Track B11: a column's base is looked for this far from its cell sideways first, then up to COLUMN_FAR. */
export const COLUMN_NEAR = 2;
export const COLUMN_FAR = 4;
/**
 * Track B14 (decision 0140): a cell that would be skipped as out of reach gets a column of up to this height when
 * `buildColumnMax` is lower: the limit keeps the columns the plan chooses freely low, and a hole in the build is worse
 * than one tall column (16: what the house e2e has built with since Track B9). The edge of a roof 15 over the ground and
 * 7 over the floor under it: no column of 6 reached its 35 outer cells, from inside or from outside.
 */
export const COLUMN_LAST = 16;
/** Track B3: a column's block costs this many cells of cover (a pillar jump and a dig for nothing reached). */
export const COLUMN_BLOCK_COST = 0.75;
/**
 * Track B39: with `rise` (buildRise), a block of a column over `buildColumnMax` costs this many cells of cover more
 * (Planner.column): a taller column is taken only when its top reaches far more. B33's castle at the limit of 6 put up
 * 516 columns of 4 156 blocks for 3 617 cells, 350 of the keep's placing 3 cells or fewer each (a 6-high top reaches one
 * cell of the keep's 12th layer, the one beside it), 311 of them over 6 high anyway as last tries; a ring 6 x 6 x 18
 * with buildRise 64 a column a side and more (12 of 115 blocks; the Realm's 13 of 126).
 */
export const COLUMN_OVER_COST = 1.5;
/**
 * Track B3: from a ground stand the cells of the layers above the current one (up to this many) that it reaches and
 * that stand on a block (placed or there) are placed too, before the bot moves on (a wall goes up several layers a
 * stand); never the cells beside or over its body.
 */
export const GROUND_UP = 4;
/**
 * Track B3: a stand's walk is worth this many blocks less for each cell of the layer it reaches (Planner.standFor
 * `cover`). With the next cell the one nearest the bot, 0.3 made many short hops (the e2e castle's plan: 760 stand
 * moves, 2 274 blocks walked), 1 long ones (408, 2 655); 0.6 is between (514, 2 458).
 */
export const COVER_WEIGHT = 0.6;
/** Track B3: stands scored by the cells they reach: the nearest this many. */
const COVER_STANDS = 16;
/** Track B3: a support chain's search looks at this many cells at most. */
const SUPPORT_NODES = 4000;

export type Step =
  /**
   * Place a target block; `top`: from the scaffold column top the bot stands on (no walking). Track B1: `pl` = how
   * (the click its states need, the states to verify, merges, taps, the cells it fills besides its own). Track B11:
   * `over`: its stand is in cells the build fills in a later layer (the runner stands there too for this step).
   */
  | { op: 'place'; pos: Cell; name: string; item: string; stand?: Cell; top?: Cell; pl?: Placement; over?: boolean; /** Track B14: a water cell that fills by itself once the steps before it are done: the runner waits for it. */ self?: boolean; /** Track B14: a last try from farther off (sim.ts LAST_REACH): the runner looks for its stand with that reach. */ far?: boolean; /** Track B28 (decision 0169): the stand is a walkway cell (a block of the build at height): the runner walks there along the build, sneaking (walkway.ts). */ walkway?: boolean; /** Track B39: a block of the way the plan makes into a storey no walk reaches (a ladder), no cell of the build: dug again by a `way` dig before the plan ends. */ temp?: boolean; /** Track B39: a cell of the build the way was dug through (its hatch), placed again: counted once, as before. */ again?: boolean }
  /** Place a support scaffold (a throwaway block). */
  | { op: 'scaffold'; pos: Cell; stand?: Cell; top?: Cell }
  /**
   * Walk to `base` (feet) and pillar up `height` blocks (scaffold cells base.y .. base.y + height - 1). Track B3: a
   * second pillar step on the same base grows the column the bot stands on (it pillars on from its top).
   */
  | { op: 'pillar'; base: Cell; height: number }
  /**
   * Standing on the column top: dig the column cells top-down under the feet, landing on each. Track B22 (decision
   * 0160): the lowest `keep` cells stay (the finished build hides them, PlanOptions.keep) and the bot comes down off the
   * kept part to `land` by `way` (a harmless step, or a drop onto the water it pours: descent.ts).
   */
  | { op: 'descend'; base: Cell; height: number; keep?: number; land?: Cell; way?: 'step' | 'water'; /** Track B28 (decision 0169): the bot stays on the kept top, up on the build (a walkway goes on from it). */ stay?: boolean }
  /** Dig a support scaffold; Track B7: `top` = from the scaffold column top the bot stands on. */
  | { op: 'unscaffold'; pos: Cell; stand?: Cell; top?: Cell }
  /**
   * Dig a target (clear); Track B3: `top` = from the scaffold column top the bot stands on. Track B39: `way`: a dig of the
   * way into a storey no walk reaches (a cell of the build for its hatch, a ladder of it when it is taken down): from that
   * stand only, no cell of the build's count.
   */
  | { op: 'dig'; pos: Cell; name: string; stand?: Cell; top?: Cell; way?: boolean; stair?: boolean }
  /** Dig `from`, place `to` (replace); Track B3: `top` as for dig. */
  | { op: 'replace'; pos: Cell; from: string; to: string; item: string; stand?: Cell; top?: Cell };

export interface Skip {
  pos: Cell;
  reason: string;
}

export interface Plan {
  spec: BuildSpec;
  steps: Step[];
  /** Target cells with work to do (place, dig or replace steps). */
  work: number;
  /** Cells that already hold the wanted block (place kinds) / are already air (clear). */
  already: number;
  /** Cells holding another block (place kinds: left as they are). */
  occupied: number;
  /** Track B17: of `occupied`, layered cells holding more of their block than the file (more snow layers). */
  higher?: number;
  /**
   * Track B32: the cells counted `occupied` (in no step, not in `work`): a job keeps them out of its total until its end
   * check places one again (a map art's wrong top), which then counts it.
   */
  occupiedAt?: Cell[];
  /** Cells the planner gave up on, with the reason (they are not in `steps`). */
  skipped: Skip[];
  /** Scaffold blocks placed in all (support blocks + column blocks) and the most at one time. */
  scaffolds: number;
  scaffoldPeak: number;
  /** Items the build places (scaffolds not included): item -> count. */
  materials: Record<string, number>;
  /** Planning time, ms. */
  ms: number;
  /** Track B1: blocks the builder refuses, each with the reason (a file build places the rest). */
  refused?: { pos: Cell; name: string; reason: string }[];
  /** Track B1: places whose states are verified, and of them how many need a turned view (no stand looks that way). */
  stateful?: number;
  turned?: number;
  /** Track B1: states the plan cannot arrange (a door's hinge its neighbours decide): verified at the end, reported. */
  unmade?: Skip[];
  /** Track B3: the plan's stands keep off drops deeper than this (PlanOptions.safeEdge): the runner's stands too. */
  safeEdge?: number;
  /** Track B28 (decision 0169): planned with walkways (PlanOptions.walkways): the runner walks its walkway steps. */
  walkways?: boolean;
  /** Track B3: cells left as they are (PlanOptions.skip: changed by someone since a resumed build did them). */
  left?: number;
  /** Track RF35: a clear's or replace's cells holding an ender chest: never dug, out of the plan (planLine says them). */
  spared?: Cell[];
  /** Track B42: the steps of the stair a clear kept (sim.ts keptStair), dug last from the bottom up. */
  stair?: number;
  /** Track B43: the steps of a job's stair this plan leaves standing for a later section (held while it runs). */
  stairHold?: Cell[];
  /**
   * Track B19 (decision 0148): a drain plan (planDrain): the empty cells of the file holding liquid it fills with a
   * throwaway block and digs again, and the ones it cannot reach (left, never in `skipped`: they are no build cells).
   */
  drain?: { filled: number; left: Skip[] };
  /**
   * Track B20 (decision 0149): of `skipped`, the cells no walk of the plan reached a stand for (NO_STAND_REACHED, or a
   * plain cell out of reach with no stand reached near it), each with a stand that would place it if the bot stood there
   * (any free stand in reach, walked to or not). A job walks there by the navigator and plans again (BuildJob).
   */
  unreached?: { pos: Cell; stand: Cell }[];
  /** Track B22 (decision 0160): scaffold blocks the plan leaves standing (the finished build hides them). */
  kept?: number;
  /** Track B41: what the plan chose that a log line says (a ring with no doorway of its own, and why). */
  notes?: string[];
}

/** A turned view costs this much more than walking a block further (Planner.standFor `penalty`). */
export const TURN_PENALTY = 2.5;

/** Track B1: a placement the old path handles (any face, no state to give, nothing to verify after). */
export function plainPlacement(pl: Placement | undefined): boolean {
  if (!pl) return true;
  const n = pl.need;
  return (
    n.faces.length === 6 &&
    !n.cardinal &&
    !n.axis &&
    n.yaw === undefined &&
    !n.eye &&
    !n.half &&
    !n.soil &&
    !n.realSupport &&
    pl.merges === 0 &&
    pl.taps === 0 &&
    pl.extra.length === 0 &&
    Object.keys(pl.check).length === 0 &&
    Object.keys(pl.final).length === 0 &&
    pl.placed === pl.name &&
    // Track B14: string has no box (the plain path checks for one), water is poured
    !pl.boxless &&
    !pl.water
  );
}

export interface PlanOptions {
  /** The bot's feet (the order runs from the far side towards it). */
  start: Cell;
  /**
   * Track B42: a clear that digs a pit keeps a stair of its own cells and digs it last, from the bottom up (sim.ts
   * keptStair). Default true; a job of several sections of one clear (each its own layers) keeps none: the pit's column
   * gets the bot out of the lower ones.
   */
  stair?: boolean;
  /**
   * Track B43: the stair a job keeps for a clear in several sections (sim.ts keptStair over the whole box): this
   * section's plan leaves the steps in its box and holds every step (Plan.stairHold); with `stairDig` (the last
   * section, the lowest) it digs the whole stair from the bottom up after its own cells.
   */
  stairOf?: KeptStair;
  stairDig?: boolean;
  /** Add scaffold cells (the `buildScaffold` setting). Default true. */
  scaffold?: boolean;
  /** Eye-to-centre reach for stands. Default 4.5. */
  reach?: number;
  /** Highest scaffold column. Default 6 (the `buildColumnMax` setting). */
  maxColumn?: number;
  /** Longest support chain. Default 5 (Track B3; 3 before). */
  maxSupport?: number;
  /** Track B1: a block's collision boxes by name and states (world registry), so stands on slabs and stairs are planned right. */
  shapeOf?: ((name: string, states: Readonly<Record<string, unknown>> | undefined) => readonly (readonly number[])[] | undefined) | undefined;
  /** Track B3: the area whose stands count (a section of a large build: from the build's floor up); default around the cells. */
  area?: Area | undefined;
  /** Track B3: place what the stand reaches before walking on; a new stand chosen by the cells it reaches. Default true. */
  cluster?: boolean;
  /** Track B3: no stand beside a drop deeper than this (a fall that costs health); column tops excepted. Default none. */
  safeEdge?: number | undefined;
  /** Track B3: clear / replace: cells to leave as they are (a resumed build's cells someone changed since). */
  skip?: ((c: Cell) => boolean) | undefined;
  /**
   * Track B11 (decision 0136): cells (keys) where a scaffold block of an earlier plan still stands (a job that planned a
   * section again while cut off from them). A target cell among them is skipped with that reason, not counted as
   * `occupied` and left for good: the job digs the block and its sweep places the cell.
   */
  ours?: ReadonlySet<string> | undefined;
  /**
   * Track B8 (decision 0133): a map art (one block a column and its supports): from a stand on the ground or on the art
   * the bot places every ready cell it reaches at any height, not only the layers just above (a staircase's blocks hang
   * beside each other), and a new stand is chosen by all the ready cells it reaches.
   */
  free?: boolean | undefined;
  /**
   * Track B22 (decision 0160): the scaffold cells the finished build hides may stay (`buildScaffoldKeep`): a column's
   * lowest such cells are not dug when the bot can come down off them without digging (descent.ts).
   */
  keep?: KeepRule | undefined;
  /**
   * Track B26: column bases (keys) a run gave up for their head room (runner.ts headRoom: a block over the body's jump
   * it could not get out from under): no column is planned on them again.
   */
  noBases?: ReadonlySet<string> | undefined;
  /**
   * Track B28 (decision 0169, the `buildWalkways` setting): the build's own blocks at height are stands and steps
   * (walkway.ts) where they reach a cell in less time than a column does (WALKWAY_S); `water`: a bucket is carried (a
   * walkway beside a drop a fall off costs health needs it). Plain data (it crosses to the plan worker). Unset: none.
   */
  walkways?: { water: boolean } | undefined;
  /**
   * Track B35 (decision 0171, the `buildRise` setting): the column the bot stands on rises with the build up to this
   * height (over maxColumn): it grows a few blocks at a time as each layer needs, and the last resort's column for a cell
   * nothing else reaches may be this high too. Unset: maxColumn (and COLUMN_LAST for the last resort).
   */
  rise?: number | undefined;
}

export class PlanError extends Error {
  override name = 'PlanError';
}

const dist = (a: Cell, b: Cell) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const hdist = (a: Cell, b: Cell) => Math.hypot(a.x - b.x, a.z - b.z);

/** A clear's stand higher than one block over its target costs this much more per block (Planner.standFor `low`). */
export const CLEAR_HIGH_STAND = 3;
/** Cells across one lane of the clear order (`topDown`): about what a stand in the dug lane reaches to either side. */
export const CLEAR_LANE = 4;

/**
 * The cells a clear / replace box holds, top layer first. Inside a layer the cells go in lanes, back and
 * forth (a boustrophedon): the sweep runs along the layer's longer side, the lanes are CLEAR_LANE cells
 * across, the first lane starts at the corner nearest `ref` (the next layer at the corner nearest where
 * the last one ended), and each lane's cells go row by row across, so consecutive digs are neighbours and
 * a stand digs everything around it before the bot moves on. The old order (nearest to `ref` first, rings)
 * took each ring end to end: on a 32 x 32 layer 863 stand moves and about 10 000 blocks walked between
 * stands for 1024 digs.
 */
export function topDown(box: { min: Cell; max: Cell }, ref: Cell, lane = CLEAR_LANE): Cell[] {
  const out: Cell[] = [];
  const sx = box.max.x - box.min.x + 1;
  const sz = box.max.z - box.min.z + 1;
  // sweep along the longer side (fewer lane turns); `u` runs along the sweep, `v` across it
  const alongX = sx >= sz;
  const nu = alongX ? sx : sz;
  const nv = alongX ? sz : sx;
  const cell = (u: number, v: number, y: number): Cell => (alongX ? { x: box.min.x + u, y, z: box.min.z + v } : { x: box.min.x + v, y, z: box.min.z + u });
  let from = ref;
  for (let y = box.max.y; y >= box.min.y; y--) {
    // the corner nearest `from`: which end of the sweep and which side of the lanes the layer starts at
    const corners = [
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ] as const;
    let best: (typeof corners)[number] = corners[0];
    let bestD = Infinity;
    for (const c of corners) {
      const p = cell(c[0] ? nu - 1 : 0, c[1] ? nv - 1 : 0, y);
      const d = hdist(p, from);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    const [uRev, vRev] = best;
    let forward = !uRev;
    for (let v0 = 0; v0 < nv; v0 += lane) {
      const vs: number[] = [];
      for (let v = v0; v < Math.min(nv, v0 + lane); v++) vs.push(vRev ? nv - 1 - v : v);
      for (let i = 0; i < nu; i++) {
        const u = forward ? i : nu - 1 - i;
        // across the lane from the end nearer the last cell (the first row from the start corner): rows go
        // back and forth, so the row's last cell is next to the next row's first; a lane change steps at most
        // a lane's width across
        const last = out.length > 0 && out[out.length - 1]!.y === y ? out[out.length - 1]! : cell(uRev ? nu - 1 : 0, vRev ? nv - 1 : 0, y);
        const a = cell(u, vs[0]!, y);
        const z = cell(u, vs[vs.length - 1]!, y);
        const row = hdist(a, last) <= hdist(z, last) ? vs : [...vs].reverse();
        for (const v of row) out.push(cell(u, v, y));
      }
      forward = !forward;
    }
    from = out[out.length - 1] ?? from;
  }
  return out;
}

/** Placement order: bottom layer first, farthest from `ref` first inside a layer. */
export function bottomUp(blocks: readonly BuildBlock[], ref: Cell): BuildBlock[] {
  return [...blocks].sort((a, b) => a.pos.y - b.pos.y || hdist(b.pos, ref) - hdist(a.pos, ref) || a.pos.x - b.pos.x || a.pos.z - b.pos.z);
}

/** A block to place with its placement (Track B1). */
interface Item {
  b: BuildBlock;
  pl: Placement;
  /** Track B17: the items a layered cell still lacks (states.ts itemsLeft); undefined: all of the placement's. */
  left?: [string, number][];
}

function bottomUpItems(items: readonly Item[], ref: Cell): Item[] {
  const at = new Map(items.map((it) => [it.b, it] as const));
  return bottomUp(
    items.map((it) => it.b),
    ref,
  ).map((b) => at.get(b)!);
}

/** A scaffold column the bot stands on (base = the first scaffold cell, top = the feet on it). */
export interface Column {
  base: Cell;
  height: number;
  top: Cell;
}

class Planner {
  readonly sim: SimWorld;
  readonly o: Required<Omit<PlanOptions, 'shapeOf' | 'area' | 'safeEdge' | 'skip' | 'free' | 'ours' | 'keep' | 'noBases' | 'walkways' | 'rise' | 'stair' | 'stairOf' | 'stairDig'>> & Pick<PlanOptions, 'shapeOf' | 'safeEdge' | 'skip' | 'free' | 'ours' | 'keep' | 'noBases' | 'walkways' | 'rise' | 'stair' | 'stairOf' | 'stairDig'>;
  readonly steps: Step[] = [];
  readonly skipped: Skip[] = [];
  /** Where the simulated bot stands. */
  cur: Cell;
  private area: Area;
  private cache: { version: number; set: Set<string> } | undefined;
  scaffolds = 0;
  private live = 0;
  peak = 0;

  constructor(world: BlockReader, area: Area, o: PlanOptions) {
    this.sim = new SimWorld(world);
    const { area: _a, ...rest } = o;
    this.o = { scaffold: true, reach: BUILD_REACH, maxColumn: 6, maxSupport: 5, cluster: true, ...rest };
    this.cur = o.start;
    this.area = o.area ?? area;
  }

  /**
   * Track B42: the rules of a step's stand: the cells the build fills later never stood in, and a bottom slab in the feet
   * cell is a floor (sim.ts halfFloor; a column's base keeps the full top: no jump climbs onto a block from half up).
   */
  stepRules(): StandRules {
    return { isBlocked: (p: Cell) => this.sim.isBlocked(p), half: true };
  }

  /**
   * Track B42: stand `f` is among the cells the plan's walks reach (`set`): a stand on a bottom slab in its own cell is
   * reached as the walks cross it (B9's canCross: the cell over the slab, the feet half a block down in it).
   */
  reachedIn(set: ReadonlySet<string>, f: Cell): boolean {
    return set.has(key(f)) || (halfFloor(this.sim, f) && set.has(key(add(f, 0, 1, 0))));
  }

  /** Track B3: a stand off every drop deeper than safeEdge (no fall that costs health one step off it). */
  safe(f: Cell): boolean {
    const lim = this.o.safeEdge;
    return lim === undefined || edgeDrop(this.sim, f, lim + 1) <= lim;
  }

  private reachable(fresh: boolean): Set<string> {
    if (!this.cache || (fresh && this.cache.version !== this.sim.version)) {
      this.cache = { version: this.sim.version, set: reachableStands(this.sim, this.area, this.cur, { isBlocked: (p) => this.sim.isBlocked(p), ...(this.o.free ? { lowSeeds: true } : {}) }) };
    }
    return this.cache.set;
  }

  /**
   * A reachable stand from which `ok(f)` holds: the current one if it does, else the nearest to it.
   * `low` (a clear's digs): a stand higher than one over the target costs CLEAR_HIGH_STAND per block
   * more, so the bot follows the dig down into the pit instead of walking the rim (the planner's walks
   * only step one block up or down: from the rim a pit two deep is out of reach).
   */
  standFor(t: Cell, ok: (f: Cell) => boolean, low = false, penalty?: (f: Cell) => number, cover?: (f: Cell) => number): Cell | undefined {
    const rules = this.stepRules();
    const high = (f: Cell): number => (low ? Math.max(0, f.y - t.y - 1) : 0);
    // Track B1: a stand's extra cost (a turned view); the current stand counts it too
    const extra = (f: Cell): number => CLEAR_HIGH_STAND * high(f) + (penalty?.(f) ?? 0);
    let found: Cell | undefined;
    for (const fresh of [false, true]) {
      const set = this.reachable(fresh);
      const curOk = this.reachedIn(set, this.cur) && canStand(this.sim, this.cur, rules) && this.safe(this.cur) && ok(this.cur);
      if (curOk && extra(this.cur) === 0) return this.cur;
      let best: Cell | undefined = curOk ? this.cur : undefined;
      let bestD = curOk ? extra(this.cur) : Infinity;
      const scored: { f: Cell; d: number }[] = [];
      const r = Math.ceil(this.o.reach);
      for (let dy = -r - 1; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          for (let dz = -r; dz <= r; dz++) {
            const f = { x: t.x + dx, y: t.y + dy, z: t.z + dz };
            if (!this.reachedIn(set, f) || !canStand(this.sim, f, rules) || !this.safe(f) || !ok(f)) continue;
            const d = dist(f, this.cur) + 0.001 * centreDistance(f, t) + extra(f);
            if (cover) scored.push({ f, d });
            else if (d < bestD) {
              bestD = d;
              best = f;
            }
          }
        }
      }
      if (cover && scored.length) {
        // Track B3: of the nearest stands, the one whose walk the cells it reaches pay for best
        scored.sort((a, b) => a.d - b.d);
        for (const s of scored.slice(0, COVER_STANDS)) {
          const d = s.d - COVER_WEIGHT * cover(s.f);
          if (d < bestD) {
            bestD = d;
            best = s.f;
          }
        }
      }
      // a clear's best stand over the dig level in the cached set: look again in the fresh one (a pit floor dug since)
      if (best && extra(best) === 0) return best;
      found ??= best;
      if (best && fresh) return best;
    }
    return found;
  }

  /**
   * Track B20 (decision 0149): a stand from which `ok(f)` holds, reached by a walk of the plan or not (the plan's walks
   * stay in its area and climb no step higher than one: a navigator's walk may still get there): the one nearest `t`.
   */
  anyStand(t: Cell, ok: (f: Cell) => boolean): Cell | undefined {
    const rules = this.stepRules();
    const r = Math.ceil(LAST_REACH);
    let best: Cell | undefined;
    let bestD = Infinity;
    for (let dy = -r - 1; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          const f = { x: t.x + dx, y: t.y + dy, z: t.z + dz };
          const d = centreDistance(f, t);
          if (d >= bestD || !canStand(this.sim, f, rules) || !this.safe(f) || !ok(f)) continue;
          bestD = d;
          best = f;
        }
      }
    }
    return best;
  }

  /** Track B39: the cell lies in the area whose stands count. */
  inArea(c: Cell): boolean {
    const a = this.area;
    return c.x >= a.min.x && c.x <= a.max.x && c.y >= a.min.y && c.y <= a.max.y && c.z >= a.min.z && c.z <= a.max.z;
  }

  /** Track B39: the stands the plan's walks reach now (fresh). */
  reachedNow(): Set<string> {
    return this.reachable(true);
  }

  /** Track B39: the walks are searched again from where the bot is (the way into a storey made or taken down). */
  forget(): void {
    this.cache = undefined;
  }

  /** Track B39: of the stands in `set`, the one nearest the bot from which `ok(f)` holds (the reach box round `t`). */
  standIn(set: ReadonlySet<string>, t: Cell, ok: (f: Cell) => boolean): Cell | undefined {
    const rules = this.stepRules();
    const r = Math.ceil(this.o.reach);
    let best: Cell | undefined;
    let bestD = Infinity;
    for (let dy = -r - 1; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          const f = { x: t.x + dx, y: t.y + dy, z: t.z + dz };
          if (!this.reachedIn(set, f)) continue;
          const d = dist(f, this.cur) + 0.001 * centreDistance(f, t);
          if (d >= bestD || !canStand(this.sim, f, rules) || !this.safe(f) || !ok(f)) continue;
          bestD = d;
          best = f;
        }
      }
    }
    return best;
  }

  placeStand(t: Cell, cover?: (f: Cell) => number): Cell | undefined {
    return this.standFor(t, (f) => canPlaceFrom(this.sim, f, t, this.o.reach), false, undefined, cover);
  }

  digStand(t: Cell, low = false): Cell | undefined {
    return this.standFor(t, (f) => canDigFrom(f, t, this.o.reach), low);
  }

  // ---- Track B28 (decision 0169): walkways, the build's own blocks at height as stands (walkway.ts)

  /** The cells of this plan's build (planBuild fills it when walkways are on). */
  readonly buildKeys = new Set<string>();
  readonly buildCells: Cell[] = [];

  /** A block of the build under a stand: a cell of this plan or of the whole build (the keep rule's), a scaffold cell left hidden; never a scaffold block still out. */
  onBuildCell(c: Cell): boolean {
    if (this.sim.isScaffold(c)) return false;
    if (this.buildKeys.has(key(c))) return true;
    if (!this.o.keep) return false;
    this.keeper ??= new Keeper(this.o.keep);
    return this.keeper.onBuild(c);
  }

  walkwayRule(): WalkwayRule {
    return { floor: (c) => this.onBuildCell(c), safeEdge: this.o.safeEdge ?? STEP_DROP, water: this.o.walkways?.water === true, rules: { isBlocked: (p) => this.sim.isBlocked(p) }, area: this.area };
  }

  private wcache: { version: number; from: string; map: Map<string, WalkwayNode> } | undefined;

  /** The walks along the build from where the bot stands (kept while the world and the stand stay). */
  walkways(): Map<string, WalkwayNode> {
    const from = key(this.cur);
    if (this.wcache?.version !== this.sim.version || this.wcache.from !== from) this.wcache = { version: this.sim.version, from, map: walkwayFlood(this.sim, this.cur, this.walkwayRule()) };
    return this.wcache.map;
  }

  /** The bot stands on a walkway cell now (up on the build, beside a deep drop: sneaking). */
  onWalkway(): boolean {
    return this.o.walkways !== undefined && walkwayKind(this.sim, this.cur, this.walkwayRule()) === 'walkway';
  }

  /** The stand up on the build that a walk along it gets to soonest where `ok` holds, with that walk's time (s). */
  walkwayFor(t: Cell, ok: (f: Cell) => boolean): { f: Cell; s: number } | undefined {
    if (!this.o.walkways) return undefined;
    let best: { f: Cell; s: number; d: number } | undefined;
    for (const n of this.walkways().values()) {
      // (up on the build only: a stand on the ground is the plain search's; `start`: where the bot is is no stand)
      if (n.kind !== 'walkway' && n.kind !== 'build') continue;
      if (best && n.s > best.s + 1e-9) continue;
      if (!ok(n.f)) continue;
      const d = centreDistance(n.f, t);
      if (!best || n.s < best.s - 1e-9 || d < best.d) best = { f: n.f, s: n.s, d };
    }
    return best ? { f: best.f, s: best.s } : undefined;
  }

  /** The walk along the build that reaches `t` within a place step's budget (WALKWAY_S.waterDrop + walkStart): where the bot stands first. */
  walkwayServes(t: Cell): { f: Cell; s: number } | undefined {
    const reach = (f: Cell): boolean => canPlaceFrom(this.sim, f, t, this.o.reach);
    const w = reach(this.cur) ? { f: this.cur, s: 0 } : this.walkwayFor(t, reach);
    return w && w.s <= WALKWAY_S.waterDrop + WALKWAY_S.walkStart ? w : undefined;
  }

  /**
   * Off a walkway onto the ground, as the runner comes off before a walk or a column (runner.ts offWalkway): a landing
   * a step or the water drop reaches (descent.ts chooseLanding) whose stand is on no block of the build, toward `t`.
   * False with none (the bot stays where it is; the plain search goes on from there).
   */
  offWalkway(t: Cell): boolean {
    const low = (land: Cell): boolean => (heightOver(this.sim, land, (c) => this.onBuildCell(c)) ?? Infinity) <= STEP_DROP;
    const l = chooseLanding(
      landings(this.sim, this.cur, WATER_DROP_MAX, (c) => this.sim.isBlocked(c), low),
      this.o.walkways?.water === true,
      t,
    );
    if (!l) return false;
    this.cur = l.land;
    // (the stands a walk reaches were the walkway's: from the ground they are found again, or no column has a base; a
    // plan started up on the build has its area round the cells only, so the ground it lands on is put in it)
    const a = this.area;
    const m = 4;
    this.setArea({
      min: { x: Math.min(a.min.x, l.land.x - m), y: Math.min(a.min.y, l.land.y - m), z: Math.min(a.min.z, l.land.z - m) },
      max: { x: Math.max(a.max.x, l.land.x + m), y: Math.max(a.max.y, l.land.y + m), z: Math.max(a.max.z, l.land.z + m) },
    });
    this.offs++;
    return true;
  }

  /** The ways off a walkway the plan took (offWalkway). */
  offs = 0;

  /** A column's time by WALKWAY_S: the walk to its base (off a walkway first), up, and dug down or kept and dropped off. */
  columnSeconds(col: Column): number {
    let kept = 0;
    if (this.o.keep) {
      this.keeper ??= new Keeper(this.o.keep);
      while (kept < col.height && this.keeper.may(add(col.base, 0, kept, 0))) kept++;
    }
    return (this.onWalkway() ? WALKWAY_S.waterDrop : 0) + WALKWAY_S.walkStart + col.height * WALKWAY_S.pillarUp + (col.height - kept) * WALKWAY_S.digDown + (kept > 0 ? WALKWAY_S.waterDrop : 0);
  }

  /**
   * With the column dug down to its `k` kept cells, a walk along the build goes on from their top to another stand on it
   * that reaches a cell still to place their top does not (within the walk a place step takes: WALKWAY_S.waterDrop +
   * walkStart). A stay with no such stand gains nothing: the bot comes down as before.
   */
  private stayOn(col: Column, k: number): boolean {
    const dug: Cell[] = [];
    for (let j = col.height - 1; j >= k; j--) {
      const c = add(col.base, 0, j, 0);
      if (this.sim.isScaffold(c)) {
        this.sim.setAir(c);
        dug.push(c);
      }
    }
    const kept = (c: Cell): boolean => c.x === col.base.x && c.z === col.base.z && c.y >= col.base.y && c.y < col.base.y + k;
    const rule: WalkwayRule = { ...this.walkwayRule(), floor: (c) => kept(c) || this.onBuildCell(c), maxNodes: 64 };
    const top = add(col.base, 0, k, 0);
    let ok = false;
    if (walkwayKind(this.sim, top, rule)) {
      const budget = WALKWAY_S.waterDrop + WALKWAY_S.walkStart;
      const stands = [...walkwayFlood(this.sim, top, rule).values()].filter((n) => (n.kind === 'walkway' || n.kind === 'build') && key(n.f) !== key(top) && n.s <= budget);
      if (stands.length) {
        const far = this.o.reach + 12;
        for (const u of this.buildCells) {
          if (Math.abs(u.x - top.x) > far || Math.abs(u.z - top.z) > far || Math.abs(u.y - top.y) > far) continue;
          if (!passable(this.sim.blockAt(u)) || canPlaceFrom(this.sim, top, u, this.o.reach)) continue;
          if (stands.some((n) => canPlaceFrom(this.sim, n.f, u, this.o.reach))) {
            ok = true;
            break;
          }
        }
      }
    }
    for (const c of dug) this.sim.setSolid(c);
    return ok;
  }

  addScaffold(p: Cell): void {
    this.sim.setSolid(p);
    this.scaffolds++;
    this.live++;
    this.peak = Math.max(this.peak, this.live);
  }

  removeScaffold(p: Cell): void {
    this.sim.setAir(p);
    this.live--;
  }

  /** Track B22: scaffold blocks left standing (hidden by the build): a block of the world from now on, used up. */
  kept = 0;
  private keeper: Keeper | undefined;

  /**
   * Track B22 (decision 0160): how a column comes down. Its lowest cells the finished build hides (PlanOptions.keep)
   * stay, as many as leave a way down off their top without digging (a harmless step, or a drop onto water with a
   * bucket, WATER_DROP_MAX deep at most); the cells over them are dug as before. `toward`: the next work (a tie of
   * landings). The kept cells become blocks of the world (no longer scaffold to dig); the bot is at the landing.
   */
  endColumn(col: Column, toward?: Cell): { keep: number; land?: Cell; way?: 'step' | 'water'; stay?: boolean } {
    const rule = this.o.keep;
    let n = 0;
    if (rule) {
      this.keeper ??= new Keeper(rule);
      while (n < col.height && this.keeper.may(add(col.base, 0, n, 0))) n++;
    }
    // Track B28 (decision 0169): with walkways (and the bucket) the bot stays up on the kept top when a walk along the
    // build goes on from it: the next cells may be reached from there; the way down comes when a walk leaves the build
    if (this.o.walkways?.water && n > 0) {
      for (let k = n; k > 0; k--) {
        if (!this.stayOn(col, k)) continue;
        for (let j = col.height - 1; j >= k; j--) this.removeScaffold(add(col.base, 0, j, 0));
        for (let j = 0; j < k; j++) {
          this.sim.setSolid(add(col.base, 0, j, 0), 'cobblestone');
          this.kept++;
        }
        this.keeper!.keptRun(col.base, k);
        this.cur = add(col.base, 0, k, 0);
        return { keep: k, stay: true };
      }
    }
    const blocked = (c: Cell) => this.sim.isBlocked(c);
    // a landing no higher over the ground than the column's base (where the bot was left before): never up on a strip
    // where no walk goes on (the offline measure of a valley art: 97 walks to a column's base out of reach without it)
    const kp = this.keeper;
    const onB = (c: Cell) => kp?.onBuild(c) === true;
    const baseH = n > 0 ? Math.max(STEP_DROP, heightOver(this.sim, col.base, onB) ?? 0) : 0;
    const low = (land: Cell) => (heightOver(this.sim, land, onB) ?? Infinity) <= baseH;
    for (let k = n; k > 0; k--) {
      const l = chooseLanding(landings(this.sim, add(col.base, 0, k, 0), WATER_DROP_MAX, blocked, low), rule?.water === true, toward);
      if (!l || !this.safe(l.land)) continue;
      // (a landing a walk leaves for the base again: never one the build walls in)
      if (!this.landingOpenAfter(col, k, l.land)) continue;
      for (let j = col.height - 1; j >= k; j--) this.removeScaffold(add(col.base, 0, j, 0));
      for (let j = 0; j < k; j++) {
        const c = add(col.base, 0, j, 0);
        this.sim.setSolid(c, 'cobblestone');
        this.kept++;
      }
      this.keeper!.keptRun(col.base, k);
      this.cur = l.land;
      return { keep: k, land: l.land, way: l.way };
    }
    for (let j = col.height - 1; j >= 0; j--) this.removeScaffold(add(col.base, 0, j, 0));
    this.cur = col.base;
    return { keep: 0 };
  }

  /** Track B22: with the column's cells from `k` up dug and those under it kept, `land` is open (landingOpen). */
  private landingOpenAfter(col: Column, k: number, land: Cell): boolean {
    const dug: Cell[] = [];
    for (let j = col.height - 1; j >= k; j--) {
      const c = add(col.base, 0, j, 0);
      if (this.sim.isBlocked(c)) {
        this.sim.setAir(c);
        dug.push(c);
      }
    }
    const ok = landingOpen(this.sim, land);
    for (const c of dug) this.sim.setSolid(c);
    return ok;
  }

  /**
   * The shortest chain of support scaffolds that gives `t` a clickable neighbour: cells that are
   * free, not filled later and not in the way, from one with a clickable neighbour to one next to `t`.
   * Each must itself have a reachable stand. Returns the cells in placement order, or undefined.
   */
  supportChain(t: Cell, ends?: readonly Cell[]): { cells: Cell[]; stands: Cell[] } | undefined {
    // Track B1: `ends` = the only cells next to t the chain may end in (the supports a placement's states allow)
    const start = (ends ?? NEIGHBOURS6.map((d) => add(t, d.x, d.y, d.z))).filter((c) => this.freeForScaffold(c));
    const prev = new Map<string, Cell | null>();
    let frontier: Cell[] = [];
    for (const c of start) {
      prev.set(key(c), null);
      frontier.push(c);
    }
    for (let depth = 1; depth <= this.o.maxSupport && frontier.length && prev.size <= SUPPORT_NODES; depth++) {
      // anchored cells of this depth, nearest to the bot first
      const anchored = frontier.filter((c) => supportsOf(this.sim, c).length > 0).sort((a, b) => dist(a, this.cur) - dist(b, this.cur));
      for (const a of anchored) {
        const chain: Cell[] = [];
        for (let c: Cell | null | undefined = a; c; c = prev.get(key(c))) chain.push(c);
        // placement order: the anchored end first, the cell next to t last
        const stands: Cell[] = [];
        const placed: Cell[] = [];
        let ok = true;
        for (const c of chain) {
          const s = this.placeStand(c);
          if (!s) {
            ok = false;
            break;
          }
          stands.push(s);
          this.sim.setSolid(c);
          placed.push(c);
        }
        for (const c of placed) this.sim.setAir(c);
        if (ok) return { cells: chain, stands };
      }
      const next: Cell[] = [];
      for (const c of frontier) {
        for (const d of NEIGHBOURS6) {
          const n = add(c, d.x, d.y, d.z);
          if (prev.has(key(n)) || (n.x === t.x && n.y === t.y && n.z === t.z) || !this.freeForScaffold(n)) continue;
          prev.set(key(n), c);
          next.push(n);
        }
      }
      frontier = next;
    }
    return undefined;
  }

  freeForScaffold(c: Cell): boolean {
    return !this.sim.isBlocked(c) && replaceable(this.sim.blockAt(c)) && !isLiquid(this.sim.blockAt(c)) && !this.keepFree.has(key(c));
  }

  /** Track B40: cells no scaffold block or column goes into (a doorway the plan leaves open until its end). */
  readonly keepFree = new Set<string>();

  /** Track B40: the area whose stands count now. */
  areaNow(): Area {
    return this.area;
  }

  /**
   * A scaffold column next to `t`: a reachable stand `base`, `height` free cells above it to pillar
   * into (plus the head room for the last jump), from whose top `t` can be placed.
   */
  column(t: Cell, can: (top: Cell) => boolean = (top) => canPlaceFrom(this.sim, top, t, this.o.reach), cover?: (top: Cell) => number, maxH = this.o.maxColumn): Column | undefined {
    // Track B11 (decision 0136): with no base within COLUMN_NEAR of the cell (furniture on every free cell under a high
    // wall of a room two floors high), the bases farther off, as far as a top still reaches it
    const near = this.columnWithin(t, can, cover, 0, COLUMN_NEAR, maxH) ?? this.columnWithin(t, can, cover, COLUMN_NEAR, COLUMN_FAR, maxH);
    // Track B39: with `rise` (buildRise: the owner lets a column go that high), a column over the limit, as high as the
    // rise, when its top reaches so many more cells that it pays for its blocks and COLUMN_OVER_COST a block over the
    // limit (scored as the cover search scores a column); without it, buildColumnMax holds as before
    const rise = this.o.rise ?? 0;
    if (!cover || !this.o.scaffold || maxH !== this.o.maxColumn || rise <= maxH) return near && { base: near.base, height: near.height, top: near.top };
    const tall = this.columnWithin(t, can, cover, 0, COLUMN_NEAR, rise);
    const pick = tall && tall.height > maxH && (!near || tall.score - COLUMN_OVER_COST * (tall.height - maxH) > near.score) ? tall : near;
    return pick && { base: pick.base, height: pick.height, top: pick.top };
  }

  /** Track B14 / B35: the last resort's height (COLUMN_LAST, or the rise's). */
  lastHeight(): number {
    return Math.max(COLUMN_LAST, this.o.rise ?? 0);
  }

  /**
   * Track B14 (decision 0140): the column of last resort for a cell nothing else reaches, up to COLUMN_LAST high
   * (undefined when `buildColumnMax` allows that height already: the usual search has looked).
   */
  lastColumn(t: Cell, can?: (top: Cell) => boolean): Column | undefined {
    // (Track B35: with `rise`, as high as the rising column may grow)
    const last = this.lastHeight();
    return this.o.scaffold && this.o.maxColumn < last ? this.column(t, can, undefined, last) : undefined;
  }

  private columnWithin(t: Cell, can: (top: Cell) => boolean, cover: ((top: Cell) => number) | undefined, over: number, within: number, maxH: number): (Column & { score: number }) | undefined {
    const rules = { isBlocked: (p: Cell) => this.sim.isBlocked(p) };
    const set = this.reachable(true);
    const offsets: [number, number][] = [];
    for (let dx = -within; dx <= within; dx++) for (let dz = -within; dz <= within; dz++) if ((dx !== 0 || dz !== 0) && Math.max(Math.abs(dx), Math.abs(dz)) > over) offsets.push([dx, dz]);
    offsets.sort((a, b) => Math.abs(a[0]) + Math.abs(a[1]) - (Math.abs(b[0]) + Math.abs(b[1])));
    // Track B3 (decision 0128): the bases first (a reachable stand in each offset's column, from 1 over the target down
    // to the tallest column's reach), then only the heights whose top can reach the target: a 32-high column is
    // searched in about the time a 6-high one took. The lowest height wins, then the top closest to the target; with
    // `cover` (the planner's cluster option) the heights up to COLUMN_EXTRA over the least are tried too and the top
    // that reaches the most cells still to place wins, less COLUMN_BLOCK_COST a block of height.
    let best: (Column & { d: number; score: number }) | undefined;
    for (const [dx, dz] of offsets) {
      // the top from 6 under the target to 1 over it (as before)
      for (let by = t.y; by >= t.y - maxH - 6; by--) {
        const base = { x: t.x + dx, y: by, z: t.z + dz };
        if (!set.has(key(base)) || !canStand(this.sim, base, rules) || !this.safe(base)) continue;
        if (this.o.noBases?.has(key(base))) continue; // Track B26: given up by a run for its head room
        if (this.keepFree.has(key(base)) || this.keepFree.has(key(add(base, 0, 1, 0)))) continue; // Track B40: no column in a doorway
        const lo = Math.max(1, t.y - 6 - by);
        const hi = Math.min(maxH, t.y + 1 - by);
        if (lo > hi || (!cover && best && lo > best.height)) continue;
        // the free run above the base (the column's cells, the feet and the head on the top, and the jump's room)
        let run = 0;
        // Track B11: and the cells its blocks go into hold nothing a block cannot replace: a button, a torch, a plate or a
        // rail has no collision box (a body stands in its cell) but a pillar block does not go there (`pillar:
        // occupied`: a column planned on a floor button, its 31 cells skipped)
        let fill = 0;
        while (run < hi + 3) {
          const c = add(base, 0, run, 0);
          if (this.sim.isBlocked(c) || !passable(this.sim.blockAt(c))) break;
          if (fill === run && replaceable(this.sim.blockAt(c))) fill++;
          run++;
        }
        let first: number | undefined;
        for (let h = lo; h <= Math.min(hi, run - 3, fill); h++) {
          if (!cover && best && h > best.height) break;
          if (first !== undefined && h > first + COLUMN_EXTRA) break;
          const top = add(base, 0, h, 0);
          for (let k = 0; k < h; k++) this.sim.setSolid(add(base, 0, k, 0));
          const ok = can(top);
          for (let k = 0; k < h; k++) this.sim.setAir(add(base, 0, k, 0));
          if (!ok) continue;
          first ??= h;
          // closest top to the target first (margin on a real server), then the shortest walk
          const d = centreDistance(top, t) + 0.25 * dist(base, this.cur);
          if (cover) {
            // Track B3: the top that reaches the most cells still to place, less what its height costs
            const score = cover(top) - COLUMN_BLOCK_COST * h;
            if (!best || score > best.score || (score === best.score && (h < best.height || (h === best.height && d < best.d)))) best = { base, height: h, top, d, score };
            continue;
          }
          if (!best || h < best.height || (h === best.height && d < best.d)) best = { base, height: h, top, d, score: 0 };
          break;
        }
      }
    }
    return best && { base: best.base, height: best.height, top: best.top, score: best.score };
  }

  /**
   * Track B3: the column `c` grown (at most COLUMN_GROW blocks, never over maxColumn) so that `can` holds from its new
   * top, or undefined. The cells it grows into are free and no cell the build fills later. Track B35 (decision 0171):
   * with `rise`, up to that height (the column rises with the build: one block of scaffold a layer).
   */
  grow(c: Column, can: (top: Cell) => boolean): Column | undefined {
    const cap = Math.max(this.o.maxColumn, this.o.rise ?? 0);
    for (let h = c.height + 1; h <= Math.min(cap, c.height + COLUMN_GROW); h++) {
      let free = true;
      for (let k = c.height; k < h + 3 && free; k++) {
        const cell = add(c.base, 0, k, 0);
        free = !this.sim.isBlocked(cell) && passable(this.sim.blockAt(cell)) && (k >= h || replaceable(this.sim.blockAt(cell))); // Track B11
      }
      if (!free) return undefined;
      const top = add(c.base, 0, h, 0);
      for (let k = c.height; k < h; k++) this.sim.setSolid(add(c.base, 0, k, 0));
      const ok = can(top);
      for (let k = c.height; k < h; k++) this.sim.setAir(add(c.base, 0, k, 0));
      if (ok) return { base: c.base, height: h, top };
    }
    return undefined;
  }

  setArea(a: Area): void {
    this.area = a;
    this.cache = undefined;
  }

  /** Track B9: the sim version a step search found nothing at (not searched again until the world changes). */
  private stepFailed = -1;

  /**
   * Track B9 (decision 0134): a step up: one scaffold block on the ground beside a reachable stand, from whose top a
   * stand one block higher that no walk reaches is one step up. A floor laid one block over the ground with every cell
   * of the next layer a cell of the build has its top two blocks over the ground: no walk climbs it, and its middle was
   * out of reach (a house's second layer: 1 292 of 2 128 cells skipped). The search walks back from the stands that
   * would give `t` its place (`can`) over the stands no walk reaches, nearest first, to one that a step beside a
   * reached stand leads up to; at most STEP_TRIES such steps are checked with a fresh walk search. The step is solid
   * in the sim when found.
   */
  step(t: Cell, can: (f: Cell) => boolean): { pos: Cell; stand: Cell } | undefined {
    if (this.stepFailed === this.sim.version) return undefined;
    const rules = { isBlocked: (p: Cell) => this.sim.isBlocked(p) };
    const set = this.reachable(true);
    const a = this.area;
    const inA = (p: Cell) => p.x >= a.min.x && p.x <= a.max.x && p.y >= a.min.y && p.y <= a.max.y && p.z >= a.min.z && p.z <= a.max.z;
    const stand = (u: Cell) => inA(u) && !set.has(key(u)) && canStand(this.sim, u, rules) && this.safe(u);
    const cross = (u: Cell) => inA(u) && !set.has(key(u)) && canCross(this.sim, u, rules);
    // the unreached stands t is placed from, then every unreached stand a walk from them gets to (one up or down)
    const seen = new Set<string>();
    const queue: Cell[] = [];
    const r = Math.ceil(this.o.reach);
    for (let dy = -r - 1; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          const f = { x: t.x + dx, y: t.y + dy, z: t.z + dz };
          if (stand(f) && can(f)) {
            seen.add(key(f));
            queue.push(f);
          }
        }
      }
    }
    queue.sort((p, q) => dist(p, t) - dist(q, t));
    const steps: { pos: Cell; stand: Cell }[] = [];
    const tried = new Set<string>();
    for (let i = 0; i < queue.length && i < STEP_NODES && steps.length < STEP_TRIES; i++) {
      const u = queue[i]!;
      // a step: its top (the feet on it) one under u and beside it, the step on a block, beside a reached stand
      for (const [ex, ez] of STEP_SIDES) {
        const on = { x: u.x - ex, y: u.y - 1, z: u.z - ez };
        const s = add(on, 0, -1, 0);
        if (tried.has(key(s))) continue;
        tried.add(key(s));
        if (!this.freeForScaffold(s) || supportsOf(this.sim, s).length === 0) continue;
        if (this.sim.isBlocked(on) || this.sim.isBlocked(add(on, 0, 1, 0)) || !passable(this.sim.blockAt(on)) || !passable(this.sim.blockAt(add(on, 0, 1, 0))) || !passable(this.sim.blockAt(add(on, 0, 2, 0)))) continue;
        const from = STEP_SIDES.map(([dx, dz]) => ({ x: s.x + dx, y: s.y, z: s.z + dz })).find((f) => set.has(key(f)) && passable(this.sim.blockAt(add(f, 0, 2, 0))));
        if (!from) continue;
        const st = this.placeStand(s);
        if (st) steps.push({ pos: s, stand: st });
        if (steps.length >= STEP_TRIES) break;
      }
      for (const [dx, dz] of STEP_SIDES) {
        for (const dy of [0, 1, -1]) {
          const n = { x: u.x + dx, y: u.y + dy, z: u.z + dz };
          if (seen.has(key(n)) || !cross(n)) continue;
          // the walk the other way: n to u (a step up from n needs the cell over n's head, down the one over u's)
          if (dy === -1 && !passable(this.sim.blockAt(add(n, 0, 2, 0)))) continue;
          if (dy === 1 && !passable(this.sim.blockAt(add(u, 0, 2, 0)))) continue;
          seen.add(key(n));
          queue.push(n);
        }
      }
    }
    for (const f of steps) {
      this.sim.setSolid(f.pos);
      if (this.standFor(t, can)) return f;
      this.sim.setAir(f.pos);
    }
    this.stepFailed = this.sim.version;
    return undefined;
  }
}

/** Track B9: the four sides a step is looked for on. */
const STEP_SIDES: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
/** Track B9: a step search tries this many steps (each a walk search over the area). */
const STEP_TRIES = 4;
/** Track B9: a step search walks back over this many unreached stands at most. */
const STEP_NODES = 20_000;
/** Track B39: the ways up into storeys no walk reaches one plan makes at most (climbWay). */
const WAY_MAX = 4;
/** Track B39: the stands of such a storey looked through for a hatch. */
const WAY_REGION = 2000;
/** Track B39: the most ladders under a hatch (each placed from the floor under it: a storey up to 6 high). */
const WAY_LADDER = 6;
/** Track B39: the hatches tried (each its stands searched), the fewest ladders first. */
const WAY_TRIES = 6;
/**
 * Track B39: a way up into a storey (climbWay): its hatch (a cell of the build in the storey's floor), the wall side its
 * ladders hang on, the ladders bottom up (the last in the hatch). Track B41: `hangs`, scaffold blocks of its own the
 * ladders hang on where the wall does not run down (bottom up); `lost`, a hatch whose dig drops nothing of it (one more
 * of its item placed again).
 */
interface WayPlan {
  hatch: Cell;
  pl: Placement;
  block: BuildBlock;
  side: readonly [number, number];
  ladders: Cell[];
  hangs: Cell[];
  lost: boolean;
}
/** Track B39: a ladder's box (the registry's, when the caller knows none). */
const LADDER_BOXES: readonly (readonly number[])[] = [[0, 0, 0, 1, 1, 0.1875]];
/** Track B39: blocks that drop nothing (or another item) when dug without silk touch: no hatch. */
const NO_HATCH = /glass|ice$|leaves|glowstone|sea_lantern|bookshelf|ore$|^stone$|infested|budding|sculk|spawner|bedrock|barrier|beacon|shulker|chest|barrel|furnace|tnt/;
/** Track B39: the full cube a ladder hangs on and a hatch is. */
const fullCube = (b: BlockLike | undefined): boolean => !!b && b.boxes.length === 1 && b.boxes[0]!.every((v, i) => v === (i < 3 ? 0 : 1));
/** Track B39: a wall face a ladder hangs on (a full block, not a hazard). */
const wallFace = (b: BlockLike | undefined): boolean => clickable(b) && fullCube(b);
/**
 * Track B41: blocks a hatch is dug through though the dig drops nothing of them (glass) or another item (stone drops
 * cobblestone): one more of the item is placed again. Never ice (it leaves water), a container, a spawner, nor what may
 * not be broken.
 */
const LOST_HATCH = /(^|_)glass$|^stone$|^deepslate$|glowstone$|^sea_lantern$|^bookshelf$|^packed_ice$|^blue_ice$/;
/**
 * Track B39: a cell of the build fit to be dug as a hatch and placed again: a plain full block holding its block, that
 * drops itself (`drops`). Track B41: or one of LOST_HATCH (`lost`: its item is used up, one more is placed again).
 */
function hatchKind(pl: Placement, b: BlockLike | undefined): 'drops' | 'lost' | undefined {
  if (!b || !plainPlacement(pl) || !fullCube(b) || !sameBlock(pl.name, b.name)) return undefined;
  const name = blockId(pl.name);
  if (!NO_HATCH.test(name) && minedItem(name) === pl.item) return 'drops';
  return LOST_HATCH.test(name) ? 'lost' : undefined;
}
/** Track B39: a ladder's facing_direction on a wall at `side` of its cell (it faces away from the wall). */
const FACING_OF_SIDE = (side: readonly [number, number]): number => (side[0] === 1 ? FACING.west : side[0] === -1 ? FACING.east : side[1] === 1 ? FACING.north : FACING.south);

/**
 * Track B34: what a cell of the build holds for its placement, the plan's rule: `already` (its block, its states; a
 * layered cell with as many layers as the file), `high` (a layered cell with more layers than the file: another block),
 * `other` (another block the placement does not go into: occupied, left as it is) or `open` (placed, or topped up). A
 * cell the plan leaves (`already`, `high`, `other`) is never billed (BuildJob's bill reads it the same way).
 */
export function cellFill(pl: Placement, w: BlockLike): 'already' | 'high' | 'other' | 'open' {
  const lf = layerFill(pl, w);
  if (lf?.fill === 'done' || (!lf && ownBlock(pl, w))) return 'already'; // (Track B39: a door the bot's walk opened is its own)
  if (lf?.fill === 'high') return 'high';
  if (slabShort(pl, w)) return 'open'; // (Track B42: a double slab's one slab topped up, a slab on the wrong half placed again)
  // (Track B14: a source goes into a cell of flowing water too; a bubble column that is still plain water waits for the game)
  // (Track B19, decision 0148: any other block goes into water or lava, a source or flowing: sim.ts placeInto)
  if (lf?.fill !== 'low' && !(pl.water ? replaceable(w) || isWaterBlock(w) : placeInto(w))) return 'other';
  return 'open';
}

/** Plan a build. Throws PlanError for a bad spec (too big, unsupported block). */
export function planBuild(world: BlockReader, spec: BuildSpec, o: PlanOptions): Plan {
  const gen = planSteps(world, spec, o);
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

/**
 * Track B19 (decision 0148, drain.ts): the plan that drains `cells` (liquid in cells a structure file leaves empty): a
 * throwaway block into each, the lowest first (each one the next one's support), then each dug again, the highest first.
 * Scaffold steps: the runner places them from the throwaway blocks carried and digs them like any support. A cell no
 * stand reaches is left (said by the job), and so is one with nothing to click yet when no other cell gives it one.
 */
export function planDrain(world: BlockReader, spec: BuildSpec, cells: readonly Cell[], o: PlanOptions): Plan {
  const t0 = performance.now();
  const start = { x: Math.floor(o.start.x), y: Math.floor(o.start.y), z: Math.floor(o.start.z) };
  const plan: Plan = { spec, steps: [], work: 0, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials: {}, ms: 0, drain: { filled: 0, left: [] } };
  const p = new Planner(world, o.area ?? areaAround(cells, 6, 4, start), { ...o, start });
  const filled: Cell[] = [];
  let todo = [...cells].sort((a, b) => a.y - b.y || hdist(b, start) - hdist(a, start));
  // passes while one places something: a cell beside one filled in this pass has its support then
  for (let progress = true; progress && todo.length; ) {
    progress = false;
    const next: Cell[] = [];
    for (const c of todo) {
      const stand = supportsOf(p.sim, c).length > 0 ? p.placeStand(c) : undefined;
      if (!stand) {
        next.push(c);
        continue;
      }
      p.steps.push({ op: 'scaffold', pos: c, stand });
      p.addScaffold(c);
      p.cur = stand;
      filled.push(c);
      progress = true;
    }
    todo = next;
  }
  for (const c of todo) plan.drain!.left.push({ pos: c, reason: 'drain: out of reach' });
  // dug again, the highest first (from a stand that reaches it; one that none reaches stays and is said)
  for (const c of [...filled].sort((a, b) => b.y - a.y || dist(a, p.cur) - dist(b, p.cur))) {
    const stand = p.digStand(c);
    if (!stand) {
      plan.drain!.left.push({ pos: c, reason: 'drain: its block cannot be dug again (out of reach)' });
      continue;
    }
    p.steps.push({ op: 'unscaffold', pos: c, stand });
    p.removeScaffold(c);
    p.cur = stand;
  }
  plan.steps = p.steps;
  plan.drain!.filled = filled.length;
  plan.scaffolds = p.scaffolds;
  plan.scaffoldPeak = p.peak;
  plan.ms = performance.now() - t0;
  return plan;
}

/** Track B22: planBuild without its kept-scaffold check (planSteps): what a plan with o.keep alone would do (tests). */
export function planBuildOnce(world: BlockReader, spec: BuildSpec, o: PlanOptions): Plan {
  const gen = planOnce(world, spec, o);
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
  }
}

/** planBuild, yielding to the event loop every `chunk` cells. */
export async function planBuildAsync(world: BlockReader, spec: BuildSpec, o: PlanOptions, chunk = 64): Promise<Plan> {
  const gen = planSteps(world, spec, o, chunk);
  for (;;) {
    const r = gen.next();
    if (r.done) return r.value;
    await new Promise<void>((res) => setImmediate(res));
  }
}

/**
 * Track B22 (decision 0160): kept scaffold never costs a cell. A plan with o.keep that leaves cells the plan without it
 * places is planned again with the columns those cells stood on in the plan without (their bases' x, z) dug as before
 * (KeepRule.noKeep); when that still leaves one of them, the plan without kept scaffold is taken. Only a plan that
 * leaves a cell pays the second plan.
 */
function* planSteps(world: BlockReader, spec: BuildSpec, o: PlanOptions, chunk = 64): Generator<void, Plan, void> {
  const plan = yield* planOnce(world, spec, o, chunk);
  if (!o.keep || !plan.skipped.length) return plan;
  const { keep, ...bare } = o;
  const without = yield* planOnce(world, spec, bare, chunk);
  const placed = new Map<string, string>(); // cell -> the column (base x, z) it stood on, or '' (no column)
  let col = '';
  for (const s of without.steps) {
    if (s.op === 'pillar') col = `${s.base.x},${s.base.z}`;
    else if (s.op === 'descend') col = '';
    else if (s.op === 'place') placed.set(key(s.pos), s.top ? col : '');
  }
  const lost = plan.skipped.filter((k) => placed.has(key(k.pos)));
  if (!lost.length) return plan;
  const cols = new Set<string>();
  for (const k of lost) {
    const c = placed.get(key(k.pos));
    if (c) cols.add(c);
  }
  const spent = plan.ms + without.ms;
  const noKeep = [...cols, ...(keep.noKeep ?? []).map((c) => `${c[0]},${c[1]}`)].map((c) => c.split(',').map(Number));
  const again = cols.size ? yield* planOnce(world, spec, { ...o, keep: { ...keep, noKeep } }, chunk) : undefined;
  const pick = again && !again.skipped.some((k) => placed.has(key(k.pos))) ? again : without;
  pick.ms += spent;
  return pick;
}

function* planOnce(world: BlockReader, spec: BuildSpec, o: PlanOptions, chunk = 64): Generator<void, Plan, void> {
  const t0 = performance.now();
  const start = { x: Math.floor(o.start.x), y: Math.floor(o.start.y), z: Math.floor(o.start.z) };
  const plan: Plan = { spec, steps: [], work: 0, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials: {}, ms: 0 };
  const count = (item: string) => {
    plan.materials[item] = (plan.materials[item] ?? 0) + 1;
  };

  if (spec.kind === 'clear' || spec.kind === 'replace') {
    const box = spec.box;
    if (!box) throw new PlanError(`${spec.kind} needs a box`);
    // Track B31: a clear of listed cells (a map art's pixel round: one part's blocks over its tops and its wrong tops)
    // digs those only, in the box's order (highest first)
    const listed = spec.digs ? new Set(spec.digs.map(key)) : undefined;
    const cells = listed ? topDown(box, start).filter((c) => listed.has(key(c))) : topDown(box, start);
    if (cells.length > MAX_BUILD_CELLS) throw new PlanError(`${plural(cells.length, 'cell')} is too big (at most ${MAX_BUILD_CELLS})`);
    const rep = spec.replace;
    if (rep) {
      const why = unsupportedBlock(rep.to);
      if (why) throw new PlanError(`${rep.to}: ${why}`);
    }
    const p = new Planner(world, areaAround([box.min, box.max], 6, 4, start), { ...o, start });
    if (o.safeEdge !== undefined) plan.safeEdge = o.safeEdge;
    // Track B42 (decision 0171 addendum 6): a clear that digs a pit keeps a stair of its own cells (one a level round its
    // edge) and digs it last, from the bottom up: each step from the one over it, the top one from the ground beside
    // (Track B43: a job's stair for the whole clear when it is in several sections)
    const kept = o.stairOf ?? (!rep && !listed && !o.skip && o.stair !== false ? keptStair(p.sim, box, start) : undefined);
    const stairAt = new Set(kept?.steps.map(key) ?? []);
    // Track B3: a target out of reach from every stand gets a scaffold column (buildScaffold on): the bot digs from
    // its top while it reaches, then comes down it (the column stands in cells that are air)
    let column: Column | undefined;
    const descend = () => {
      if (!column) return;
      p.steps.push({ op: 'descend', base: column.base, height: column.height });
      for (let k = column.height - 1; k >= 0; k--) p.removeScaffold(add(column.base, 0, k, 0));
      p.cur = column.base;
      column = undefined;
    };
    const fromColumn = (can: (top: Cell) => boolean): Cell | undefined => {
      if (!column) return undefined;
      if (can(column.top)) return column.top;
      descend();
      return undefined;
    };
    const newColumn = (t: Cell, can: (top: Cell) => boolean): Cell | undefined => {
      if (!p.o.scaffold) return undefined;
      const col = p.column(t, can);
      if (!col) return undefined;
      p.steps.push({ op: 'pillar', base: col.base, height: col.height });
      for (let k = 0; k < col.height; k++) p.addScaffold(add(col.base, 0, k, 0));
      column = col;
      p.cur = col.top;
      return col.top;
    };
    /** One cell: false when no stand or column reaches it now (it waits: Track B39). */
    const digOne = (t: Cell, last: boolean): boolean => {
      const b = p.sim.blockAt(t);
      if (!b) {
        plan.skipped.push({ pos: t, reason: 'unloaded' });
        return true;
      }
      if (p.sim.isScaffold(t)) {
        // a column of this plan stands in it (an air cell): nothing to dig
        if (!rep) plan.already++;
        return true;
      }
      const name = blockId(b.name);
      if (rep ? name !== rep.from : isAirName(name)) {
        if (!rep) plan.already++;
        return true;
      }
      if (rep?.to === name) return true;
      if (o.skip?.(t)) {
        plan.left = (plan.left ?? 0) + 1;
        return true;
      }
      // Track RF35: an ender chest is never dug (the Digger refuses it: a plain pickaxe breaks it into obsidian; the bot
      // picks its own up with Silk Touch only through EnderOps): out of the plan, said once in its line. On the Realm the
      // clear planned it, failed it 3 times and ended `missing: 1 block ... (dig: dig: ender_chest_kept)`
      if (name === 'ender_chest') {
        (plan.spared ??= []).push(t);
        return true;
      }
      if (isLiquid(b)) {
        if (!rep) plan.skipped.push({ pos: t, reason: 'liquid' });
        return true;
      }
      if ((b.hardness ?? 0) < 0) {
        plan.skipped.push({ pos: t, reason: 'unbreakable' });
        return true;
      }
      if (NEIGHBOURS6.some((d) => isLiquid(p.sim.blockAt(add(t, d.x, d.y, d.z))))) {
        plan.skipped.push({ pos: t, reason: 'next to water or lava' });
        return true;
      }
      if (rep) {
        const canRep = (f: Cell): boolean => {
          if (!canDigFrom(f, t, p.o.reach)) return false;
          p.sim.setAir(t);
          const ok = canPlaceFrom(p.sim, f, t, p.o.reach);
          p.sim.setSolid(t, name);
          return ok;
        };
        const top = fromColumn(canRep);
        const stand = top ? undefined : p.standFor(t, canRep);
        const top2 = top ?? (stand ? undefined : newColumn(t, canRep));
        if (!stand && !top2) {
          if (!last) return false;
          plan.skipped.push({ pos: t, reason: 'out of reach' });
          return true;
        }
        p.steps.push({ op: 'replace', pos: t, from: rep.from, to: rep.to, item: itemFor(rep.to), ...(top2 ? { top: top2 } : { stand: stand! }) });
        p.sim.setSolid(t, rep.to);
        p.cur = top2 ?? stand!;
        count(itemFor(rep.to));
      } else {
        const canDig = (f: Cell): boolean => canDigFrom(f, t, p.o.reach);
        const top = fromColumn(canDig);
        const stand = top ? undefined : p.digStand(t, true);
        const top2 = top ?? (stand ? undefined : newColumn(t, canDig));
        if (!stand && !top2) {
          if (!last) return false;
          plan.skipped.push({ pos: t, reason: 'out of reach' });
          return true;
        }
        p.steps.push({ op: 'dig', pos: t, name, ...(top2 ? { top: top2 } : { stand: stand! }) });
        p.sim.setAir(t);
        p.cur = top2 ?? stand!;
      }
      plan.work++;
      return true;
    };
    // Track B39: a cell out of reach when its turn came waits for the rest: the cells under it dug make the stands that
    // reach it (a cellar dug into a hill: its top layer, one block high under the rock, has no stand of its own, and
    // the stairway alone reached a few of its cells; 192 of 371 were skipped and dug by a second plan). Tried again in
    // the dig's order while a round digs one, at most LATER_ROUNDS rounds; then skipped `out of reach`.
    let later: Cell[] = [];
    let n = 0;
    for (const t of cells) {
      if (++n % chunk === 0) yield;
      if (stairAt.has(key(t))) continue;
      if (!digOne(t, false)) later.push(t);
    }
    for (let round = 0; later.length && round < LATER_ROUNDS; round++) {
      const before = plan.work;
      const again: Cell[] = [];
      for (const t of later) {
        if (++n % chunk === 0) yield;
        if (!digOne(t, false)) again.push(t);
      }
      later = again;
      if (plan.work === before) break;
    }
    for (const t of later) digOne(t, true);
    descend();
    if (kept && o.stairOf && !o.stairDig) plan.stairHold = kept.steps.filter((c) => !isAirName(p.sim.blockAt(c)?.name ?? 'air'));
    if (kept && (!o.stairOf || o.stairDig)) {
      // the stair from the bottom up: step i dug from the feet over step i + 1, the top one from the stand outside
      for (let i = 0; i < kept.steps.length; i++) {
        const t = kept.steps[i]!;
        const stand = i + 1 < kept.steps.length ? add(kept.steps[i + 1]!, 0, 1, 0) : kept.out;
        const b = p.sim.blockAt(t);
        if (!b || isAirName(b.name)) continue;
        p.steps.push({ op: 'dig', pos: t, name: blockId(b.name), stand, stair: true });
        p.sim.setAir(t);
        p.cur = stand;
        plan.work++;
      }
      plan.stair = kept.steps.length;
    }
    plan.steps = p.steps;
    plan.scaffolds = p.scaffolds;
    plan.scaffoldPeak = p.peak;
    plan.ms = performance.now() - t0;
    return plan;
  }

  // ---- place kinds
  if (spec.places.length > MAX_BUILD_CELLS) throw new PlanError(`${plural(spec.places.length, 'block')} is too big (at most ${MAX_BUILD_CELLS})`);
  // Track B1 (decision 0124): every block's placement (the click its states need, what is verified) or refusal; a
  // file build lists its refusals and builds the rest, a typed one stops at the first
  const seen = new Set<string>();
  const unique: BuildBlock[] = [];
  for (const b of spec.places) {
    if (seen.has(key(b.pos))) continue;
    seen.add(key(b.pos));
    unique.push(b);
  }
  const byKey = new Map(unique.map((b) => [key(b.pos), b] as const));
  const resolved = resolveBlocks(unique);
  if (resolved.refused.length) {
    if (spec.kind !== 'file') {
      const r = resolved.refused[0]!;
      throw new PlanError(`${blockId(r.block.name)}: ${r.reason}`);
    }
    plan.refused = resolved.refused.map((r) => ({ pos: r.block.pos, name: blockId(r.block.name), reason: r.reason }));
  }
  if (spec.refused?.length) plan.refused = [...(plan.refused ?? []), ...spec.refused]; // Track B6: `skip missing`
  const p = new Planner(
    world,
    areaAround(
      unique.map((b) => b.pos),
      6,
      4,
      start,
    ),
    { ...o, start },
  );
  if (o.safeEdge !== undefined) plan.safeEdge = o.safeEdge;
  // Track B28 (decision 0169): the build's cells are walkway floors once placed (with the keep rule's whole build)
  if (o.walkways) {
    plan.walkways = true;
    for (const b of unique) {
      p.buildKeys.add(key(b.pos));
      p.buildCells.push(b.pos);
    }
  }
  const cellsOf = (t: Cell, pl: Placement): Cell[] => pl.extra.map((e) => add(t, e.offset.x, e.offset.y, e.offset.z));
  const todo: Item[] = [];
  for (const { block: b, placement: pl } of resolved.cells) {
    const w = world.blockAt(b.pos);
    if (!w) {
      plan.skipped.push({ pos: b.pos, reason: 'unloaded' });
      continue;
    }
    // Track B17 (decision 0146): a layered cell (snow layers, sea pickles, candles) of its own block counts by layer: as
    // many as the file is there already, more is another block (left, said), fewer is placed onto (topped up)
    // (Track B34: the rule is cellFill, which a job's bill reads too)
    const fill = cellFill(pl, w);
    if (fill === 'already') {
      plan.already++;
      continue;
    }
    if (fill === 'high') {
      plan.occupied++;
      (plan.occupiedAt ??= []).push(b.pos); // Track B32
      plan.higher = (plan.higher ?? 0) + 1;
      continue;
    }
    const lf = layerFill(pl, w);
    if (fill === 'other') {
      if (o.ours?.has(key(b.pos))) plan.skipped.push({ pos: b.pos, reason: OURS_IN_IT });
      else {
        plan.occupied++;
        (plan.occupiedAt ??= []).push(b.pos); // Track B32
      }
      continue;
    }
    if (!cellsOf(b.pos, pl).every((c) => placeInto(world.blockAt(c)))) {
      plan.skipped.push({ pos: b.pos, reason: `${pl.family}: its second cell is taken` });
      continue;
    }
    todo.push({ b, pl, ...(lf ? { left: itemsLeft(pl, w) } : {}) });
    p.sim.block(b.pos);
    for (const c of cellsOf(b.pos, pl)) p.sim.block(c);
  }
  // Track B40: a ring no walk gets into, built with buildRise, has a doorway of its own: two cells of its wall at the
  // inside's floor wait until the plan's end (closeDoorways), so the bot walks in and rises on a column inside
  // (Track B41: or three, a step of scaffold outside under its stand, and the sand or gravel over it held back with it)
  const found = (p.o.rise ?? 0) > p.o.maxColumn && p.o.scaffold && !p.o.free ? doorways(p, todo, (c) => world.blockAt(c), start) : { doors: [], notes: [] };
  if (found.notes.length) (plan.notes ??= []).push(...found.notes);
  // Track B41: a doorway's step of scaffold outside is placed first (dug when the doorway is placed); none that no stand
  // places: that ring is built as one with no doorway
  const doors = found.doors.filter((d) => {
    const s = d.step;
    if (!s) return true;
    const st = p.standFor(s, (f) => canPlaceFrom(p.sim, f, s, p.o.reach));
    if (!st) {
      (plan.notes ??= []).push(`no doorway into the ring at ${cellText(d.cells[0]!.b.pos)}: no stand places the step up to it`);
      return false;
    }
    p.steps.push({ op: 'scaffold', pos: s, stand: st });
    p.addScaffold(s);
    p.cur = st;
    return true;
  });
  if (doors.length) {
    const later = new Set<Item>(doors.flatMap((d) => [...d.cells, ...d.above]));
    for (const d of doors) {
      for (const it of d.cells) {
        p.sim.unblock(it.b.pos);
        p.keepFree.add(key(it.b.pos));
      }
    }
    todo.splice(0, todo.length, ...todo.filter((it) => !later.has(it)));
  }
  // Track B39: the ways up into storeys no walk reaches (climbWay), and the build's cells by key (a hatch is one)
  const ways: (WayPlan & { foot: Cell; was: BlockLike })[] = [];
  const cellAt = new Map(resolved.cells.map((c) => [key(c.block.pos), c] as const));
  // Track B1: the supports a placement's states allow; ready = one of them is there (a bed: and a floor under its head)
  const allowedSupports = (it: Item): Cell[] => it.pl.need.faces.map((f) => add(it.b.pos, -DIR_VEC[f].x, -DIR_VEC[f].y, -DIR_VEC[f].z));
  const headFloor = (it: Item): Cell | undefined => (it.pl.family === 'bed' && it.pl.extra[0] ? add(cellsOf(it.b.pos, it.pl)[0]!, 0, -1, 0) : undefined);
  // (Track B14: a support that fits the block: a full cube for a vine or a coral fan, one that takes no water for a bucket)
  const fits = (it: Item, s: Cell): boolean => (it.pl.need.full === undefined && it.pl.need.dry === undefined) || supportFits(p.sim.blockAt(s), it.pl.need);
  const hasSupport = (it: Item): boolean =>
    plainPlacement(it.pl) ? supportsOf(p.sim, it.b.pos).length > 0 : allowedSupports(it).some((s) => clickable(p.sim.blockAt(s)) && !(it.pl.need.realSupport && p.sim.isScaffold(s)) && fits(it, s));
  // Track B14 (decision 0140): the vines that hang under a vine (hang.ts hung): placed after the vine over them, on a
  // block set into their holder's cell for the click; a cell of the build that is such a holder's cell after them
  const hg = hung(unique, resolved, (c) => world.blockAt(c));
  const pending = (c: Cell): boolean => p.sim.isBlocked(c);
  /** A hanging vine's turn: the vine over it is in, its holder's cell is free and has a face to click. */
  const hangReady = (it: Item): boolean => {
    const k = key(it.b.pos);
    const up = hg.under.get(k)!;
    const h = hg.temp.get(k)!;
    const over = p.sim.blockAt(up);
    return !pending(up) && !!over && blockId(over.name) === 'vine' && replaceable(p.sim.blockAt(h)) && supportsOf(p.sim, h).length > 0;
  };
  const heldBack = (it: Item): boolean => (hg.after.get(key(it.b.pos)) ?? []).some(pending);
  const ready = (it: Item): boolean => {
    if (heldBack(it)) return false;
    if (hg.temp.has(key(it.b.pos))) return hangReady(it);
    if (!hasSupport(it)) return false;
    const hf = headFloor(it);
    return !hf || standTop(p.sim.blockAt(hf));
  };
  /** Not ready, but a support (or a bed's floor) is a cell the build fills later: wait for it. */
  const mayWait = (it: Item): boolean => {
    if (heldBack(it)) return true;
    if (hg.temp.has(key(it.b.pos))) return pending(hg.under.get(key(it.b.pos))!) || !replaceable(p.sim.blockAt(hg.temp.get(key(it.b.pos))!));
    if (plainPlacement(it.pl)) return false;
    const hf = headFloor(it);
    return allowedSupports(it).some((s) => p.sim.isBlocked(s)) || (!!hf && p.sim.isBlocked(hf));
  };
  /**
   * Inside a layer: the farthest ready cell. Track B3: with `cluster`, once the layer has begun, the ready cell nearest
   * the bot (the farthest on a tie): the layer's order by distance from the start puts cells of opposite sides of a
   * ring (a curtain wall round the start) next to each other, and the cells a stand left were walked to across it.
   */
  const pickIndex = (layer: Item[]): number => {
    // (Track B28: up on a walkway the nearest cell first, as the walk along it goes: a far cell first came off it)
    const nearest = (p.o.cluster && clusterFrom !== undefined) || (p.o.walkways !== undefined && p.onWalkway());
    if (!nearest) return layer.findIndex(ready);
    let bi = -1;
    let bd = Infinity;
    for (let i = 0; i < layer.length; i++) {
      const it = layer[i]!;
      const d = hdist(it.b.pos, p.cur);
      if (d < bd && ready(it)) {
        bd = d;
        bi = i;
      }
    }
    return bi;
  };
  let column: Column | undefined;
  let supports: Cell[] = [];
  const descend = () => {
    if (!column) return;
    // Track B22 (decision 0160): the cells the finished build hides stay when the bot can come down off them
    const end = p.endColumn(column, start);
    p.steps.push({ op: 'descend', base: column.base, height: column.height, ...(end.keep ? { keep: end.keep, ...(end.stay ? { stay: true } : { land: end.land!, way: end.way! }) } : {}) });
    column = undefined;
  };
  /** Track B3: the bot on the column grows it (it pillars on from the top). */
  const growColumn = (g: Column): void => {
    p.steps.push({ op: 'pillar', base: g.base, height: g.height });
    for (let k = column!.height; k < g.height; k++) p.addScaffold(add(g.base, 0, k, 0));
    column = g;
    p.cur = g.top;
  };
  // Track B3 (decision 0128): the cells still to place by position (what a stand or a column top reaches), the
  // current layer's by column (how many a new stand reaches); the stand the last placement was made from
  const remaining = new Map<string, Item>();
  let layerY: number | undefined;
  const layerCols = new Map<string, Item>();
  let clusterFrom: Cell | undefined;
  const taken = (it: Item): void => {
    remaining.delete(key(it.b.pos));
    if (it.b.pos.y === layerY) layerCols.delete(`${it.b.pos.x},${it.b.pos.z}`);
  };
  const reachR = Math.ceil(p.o.reach);
  /** Track B8 (free): the cells still to place a stand reaches at any height (none beside the body at the feet or higher). */
  const coverFree = (f: Cell): number => {
    let c = 0;
    for (let y = f.y - reachR - 1; y <= f.y + reachR; y++) {
      for (let dx = -reachR; dx <= reachR; dx++) {
        for (let dz = -reachR; dz <= reachR; dz++) {
          if (y >= f.y && Math.abs(dx) <= 1 && Math.abs(dz) <= 1) continue;
          const q = { x: f.x + dx, y, z: f.z + dz };
          if (remaining.has(key(q)) && centreDistance(f, q) <= p.o.reach) c++;
        }
      }
    }
    return c;
  };
  const cover = (f: Cell): number => {
    if (layerY === undefined) return 0;
    if (p.o.free) return coverFree(f);
    let c = 0;
    for (let dx = -reachR; dx <= reachR; dx++) {
      for (let dz = -reachR; dz <= reachR; dz++) {
        const it = layerCols.get(`${f.x + dx},${f.z + dz}`);
        if (it && !inBody(f, it.b.pos, p.sim) && centreDistance(f, it.b.pos, p.sim) <= p.o.reach) c++;
      }
    }
    return c;
  };
  const isScaffoldCell = (c: Cell) => p.sim.isScaffold(c);
  /** Track B3: the look from stand f at the cell's centre has the cardinal (or axis) its states need (no support checked). */
  const viewFits = (it: Item, f: Cell): boolean => {
    const n = it.pl.need;
    if (n.yaw !== undefined || n.eye !== undefined || (!n.cardinal && !n.axis)) return false;
    const dx = it.b.pos.x - f.x;
    const dz = it.b.pos.z - f.z;
    const look: Cardinal = Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : dz > 0 ? 'south' : 'north';
    if (dx === dz || dx === -dz) return false; // on the diagonal: either quadrant
    if (n.cardinal) return look === n.cardinal;
    return (look === 'east' || look === 'west') === (n.axis === 'x');
  };
  const fromHere = (it: Item, f: Cell): boolean => (plainPlacement(it.pl) ? canPlaceFrom(p.sim, f, it.b.pos, p.o.reach) : canPlaceWith(p.sim, f, it.b.pos, it.pl, p.o.reach, isScaffoldCell)?.natural === true);
  /**
   * Track B3: cells still to place that a column top reaches (any layer: the column is kept and grown for them); a
   * block whose states the click chooses only when the top gives them with a natural view (now, or for one whose
   * support comes later: a view of its cardinal from the eye to the cell); the column top is left for the next one
   * otherwise, as nearPick does.
   */
  const coverTop = (top: Cell): number => {
    let c = 0;
    for (let y = top.y - reachR - 1; y <= top.y + reachR; y++) {
      for (let dx = -reachR; dx <= reachR; dx++) {
        for (let dz = -reachR; dz <= reachR; dz++) {
          const q = { x: top.x + dx, y, z: top.z + dz };
          const it = remaining.get(key(q));
          if (!it || inBody(top, q) || centreDistance(top, q) > p.o.reach) continue;
          if (plainPlacement(it.pl) || (it.pl.hinge === undefined && it.pl.extra.length === 0 && (ready(it) ? fromHere(it, top) : viewFits(it, top)))) c++;
        }
      }
    }
    return c;
  };
  /**
   * Track B3: the next cell from where the bot is: on a column top any ready cell it reaches (the layers above too,
   * the column is kept and grown for them); on the ground, once it walked to a stand for this layer, the ready cells
   * that stand reaches in this layer and up to GROUND_UP above it (those not beside or over its body), the lowest
   * first, the farthest first in a layer, the cells beside its body last. Doors and two-cell blocks keep the old order.
   */
  const nearPick = (layers: Item[][], li: number): { layer: Item[]; index: number } | undefined => {
    if (!p.o.cluster || layerY === undefined) return undefined;
    const f = column ? column.top : clusterFrom && key(clusterFrom) === key(p.cur) ? p.cur : undefined;
    if (!f) return undefined;
    let best: Item | undefined;
    let bestD = -Infinity;
    let bestNear = true;
    let bestY = Infinity;
    // Track B8: a map art from a stand: every height it reaches (free)
    const free = p.o.free === true && !column;
    const y0 = column || free ? f.y - reachR - 1 : layerY;
    const y1 = column || free ? f.y + reachR : Math.min(layerY + GROUND_UP, f.y + reachR);
    for (let y = y0; y <= y1; y++) {
      for (let dx = -reachR; dx <= reachR; dx++) {
        for (let dz = -reachR; dz <= reachR; dz++) {
          // above the layer from the ground: not beside or over the body (free: nothing beside the body at the feet or higher)
          if (!column && (free ? y >= f.y : y > layerY) && Math.abs(dx) <= 1 && Math.abs(dz) <= 1) continue;
          const it = remaining.get(key({ x: f.x + dx, y, z: f.z + dz }));
          if (!it || waiting.has(it) || it.pl.hinge !== undefined || it.pl.extra.length > 0 || !ready(it) || !fromHere(it, f)) continue;
          // above the layer from the ground: only on a block (a wall goes up; no cell hangs over one left for later)
          if (!column && !free && y > layerY && replaceable(p.sim.blockAt(add(it.b.pos, 0, -1, 0)))) continue;
          const near = !column && Math.abs(it.b.pos.x - f.x) <= 1 && Math.abs(it.b.pos.z - f.z) <= 1 && it.b.pos.y <= f.y + 1;
          const d = hdist(it.b.pos, start);
          // on a column: the farthest first (as before); on the ground: the lowest first, then the farthest
          const lower = !column && y < bestY;
          const same = column !== undefined || y === bestY;
          if ((bestNear && !near) || (near === bestNear && (lower || (same && d > bestD)))) {
            best = it;
            bestD = d;
            bestNear = near;
            bestY = y;
          }
        }
      }
    }
    // Track B40: on a rising column with nothing left in reach, the column rises first while a top a few blocks higher
    // reaches a cell (a ring's inside column served each layer's far side from a column of its own before)
    best ??= column ? riseFirst(column) : undefined;
    if (!best) return undefined;
    for (const list of [...layers.slice(li), carry, later ?? []]) {
      const idx = list.indexOf(best);
      if (idx >= 0) return { layer: list, index: idx };
    }
    remaining.delete(key(best.b.pos)); // not in any list any more (never: guard)
    return undefined;
  };
  /**
   * Track B40 (with `rise`, buildRise): the plain ready cell a top of column `col` grown by up to COLUMN_GROW (Planner.grow)
   * reaches, the farthest from the start first, with a support of its own (not the grown blocks): placeOne grows the
   * column to it. Undefined without the rise, or when no grown top reaches one.
   */
  const riseFirst = (col: Column): Item | undefined => {
    if ((p.o.rise ?? 0) <= p.o.maxColumn) return undefined;
    const below = (s: Cell): boolean => s.x === col.base.x && s.z === col.base.z && s.y >= col.base.y + col.height;
    let pick: Item | undefined;
    p.grow(col, (top) => {
      let bestD = -Infinity;
      pick = undefined;
      for (let y = top.y - reachR - 1; y <= top.y + reachR; y++) {
        for (let dx = -reachR; dx <= reachR; dx++) {
          for (let dz = -reachR; dz <= reachR; dz++) {
            const q = { x: top.x + dx, y, z: top.z + dz };
            const it = remaining.get(key(q));
            if (!it || waiting.has(it) || !plainPlacement(it.pl) || heldBack(it) || hg.temp.has(key(q)) || inBody(top, q)) continue;
            if (!supportsOf(p.sim, q).some((s) => !below(s)) || !canPlaceFrom(p.sim, top, q, p.o.reach)) continue;
            const d = hdist(q, start);
            if (d > bestD) {
              bestD = d;
              pick = it;
            }
          }
        }
      }
      return pick !== undefined;
    });
    return pick;
  };
  /**
   * Track B8 (free): when the stand has nothing left, the ready cell nearest the bot of any layer (the layer's own
   * nearest cell sent the bot across the tile for every layer of a staircase).
   */
  const freeNext = (layers: Item[][], li: number): { layer: Item[]; index: number } | undefined => {
    if (!p.o.free || column) return undefined;
    let best: { layer: Item[]; index: number } | undefined;
    let bd = Infinity;
    for (const list of [...layers.slice(li), carry]) {
      for (let i = 0; i < list.length; i++) {
        const it = list[i]!;
        if (waiting.has(it) || it.pl.hinge !== undefined || it.pl.extra.length > 0) continue;
        const d = dist(it.b.pos, p.cur);
        if (d < bd && ready(it)) {
          bd = d;
          best = { layer: list, index: i };
        }
      }
    }
    return best;
  };
  const endLayer = (last = false) => {
    // Track B3: the column stays for the next layer unless support scaffolds wait to be dug (from the ground)
    if (last || supports.length) descend();
    // support scaffolds: highest first
    for (const s of supports.sort((a, b) => b.y - a.y)) {
      const stand = p.digStand(s);
      if (!stand) {
        plan.skipped.push({ pos: s, reason: 'scaffold left (out of reach)' });
        continue;
      }
      p.steps.push({ op: 'unscaffold', pos: s, stand });
      p.removeScaffold(s);
      p.cur = stand;
    }
    supports = [];
  };
  // Track B1: power sources after everything else (decision 0124 "ordered redstone"); a cell whose support comes in
  // a later layer (a lantern under a ceiling, a torch on a wall built later) waits for it
  let n = 0;
  let carry: Item[] = [];
  /** Track B3: the layer's plain cells out of reach when their turn came (tried again at the layer's end). */
  let later: Item[] | undefined;
  /**
   * Track B7 (decision 0132): the cells in `later`, which nearPick leaves alone until the layer's end: one it picked
   * from there could fail again at once, for ever (the stand it was reached from not safe), and the plan never ended.
   */
  const waiting = new Set<Item>();
  // doors after the rest (their hinge follows the neighbours at the click, which are all there then), power sources last
  const isDoor = (it: Item) => it.pl.hinge !== undefined;
  // Track B14 (decision 0140): water after every other block (planWater): it never flows into a cell not built yet
  const dry = todo.filter((it) => !it.pl.water);
  for (const phase of [dry.filter((it) => !it.pl.source && !isDoor(it)), dry.filter((it) => !it.pl.source && isDoor(it)), dry.filter((it) => it.pl.source)]) {
    const order = bottomUpItems(phase, start);
    const layers: Item[][] = [];
    for (const it of order) {
      const last = layers.at(-1);
      if (last?.[0]?.b.pos.y === it.b.pos.y) last.push(it);
      else layers.push([it]);
    }
    remaining.clear();
    for (const it of phase) remaining.set(key(it.b.pos), it);
    if (carry.length) {
      for (const it of carry) remaining.set(key(it.b.pos), it);
      if (layers.length) layers[0] = [...carry, ...layers[0]!];
      else layers.push(carry);
      carry = [];
    }
    for (let li = 0; li < layers.length; li++) {
      const layer = layers[li]!;
      // the layer's own height (carried cells come first and may lie lower)
      layerY = layer[layer.length - 1]?.b.pos.y;
      layerCols.clear();
      for (const it of layer) if (it.b.pos.y === layerY) layerCols.set(`${it.b.pos.x},${it.b.pos.z}`, it);
      clusterFrom = undefined;
      // Track B3: a plain cell out of reach now waits for the rest of its layer (the stands it needs may be blocks of
      // the layer still to place), then is tried again while each round places something; skipped after that
      later = p.o.cluster ? [] : undefined;
      let retried = -1;
      let rounds = 0;
      for (;;) {
        while (layer.length) {
          if (++n % chunk === 0) yield;
          const near = nearPick(layers, li);
          if (near) {
            placeOne(near.layer.splice(near.index, 1)[0]!);
            clusterFrom = p.cur;
            continue;
          }
          const far = freeNext(layers, li);
          if (far) {
            placeOne(far.layer.splice(far.index, 1)[0]!);
            clusterFrom = p.cur;
            continue;
          }
          const i = pickIndex(layer);
          if (i >= 0) {
            placeOne(layer.splice(i, 1)[0]!);
            clusterFrom = p.cur;
            continue;
          }
          for (let j = layer.length - 1; j >= 0; j--) if (mayWait(layer[j]!)) carry.unshift(...layer.splice(j, 1));
          if (!layer.length) break;
          placeOne(layer.splice(0, 1)[0]!);
          clusterFrom = p.cur;
        }
        if (!later?.length) break;
        if (plan.work === retried || ++rounds > LATER_ROUNDS) {
          // (Track B11: each once more without waiting: placeOne's last try, else skipped `out of reach`)
          // (Track B14: the cells with a support first, so one placed here holds the next: an outer ring after its inner one)
          const rest = later;
          later = undefined;
          while (rest.length) {
            const i = rest.findIndex(ready);
            placeOne(rest.splice(i >= 0 ? i : 0, 1)[0]!);
          }
          break;
        }
        retried = plan.work;
        waiting.clear();
        layer.push(...later.splice(0));
      }
      later = undefined;
      waiting.clear();
      endLayer(li === layers.length - 1);
      if (carry.length && li + 1 < layers.length) {
        layers[li + 1] = [...carry, ...layers[li + 1]!];
        carry = [];
      }
    }
  }
  // what still waits: once more, in order (a support that never came: a scaffold or a skip)
  layerY = undefined;
  if (carry.length) {
    const rest = carry;
    while (rest.length) {
      if (++n % chunk === 0) yield;
      const i = pickIndex(rest);
      placeOne(rest.splice(i >= 0 ? i : 0, 1)[0]!);
    }
  }
  endLayer(true);
  planWater(todo.filter((it) => it.pl.water));
  endLayer(true);
  closeWays();
  closeDoorways();

  /**
   * Track B14 (decision 0140): the build's water, last. A source is poured from a stand outside the water (its own
   * cells are never stood in), on a face of a full block that takes no water itself. Not every cell is poured: a cell
   * with two sources beside it over a floor becomes one by itself (water.ts fillsBySelf, measured), so each pour is
   * the cell in reach that makes the most cells fill, the nearest on a tie, and the cells that fill come after it as
   * steps of their own that only wait (`self`): a pool of 12 by 8 takes 11 pours for its 96 cells, and its middle, out
   * of reach from the rim, is never clicked. What no stand reaches and nothing fills is skipped.
   */
  function planWater(items: Item[]): void {
    if (!items.length) return;
    const want = new Map(items.map((it) => [key(it.b.pos), it] as const));
    const cells = new Map(items.map((it) => [key(it.b.pos), it.b.pos] as const));
    const src = new Set<string>();
    const floor = (c: Cell): boolean => {
      const under = add(c, 0, -1, 0);
      const b = p.sim.blockAt(under);
      return src.has(key(under)) || isSource(b) || (!!b && b.boxes.length > 0);
    };
    // the sources the world has beside the build's cells count from the start
    for (const it of items) {
      for (const d of NEIGHBOURS6) {
        if (d.y !== 0) continue;
        const n = add(it.b.pos, d.x, 0, d.z);
        if (!want.has(key(n)) && isSource(p.sim.blockAt(n))) src.add(key(n));
      }
    }
    const left = new Map(want);
    const failed = new Set<string>();
    const poured = (it: Item): void => {
      const k = key(it.b.pos);
      src.add(k);
      left.delete(k);
    };
    const selfSteps = (): void => {
      for (const c of fillsBySelf(cells, src, floor)) {
        const it = want.get(key(c))!;
        if (!left.has(key(c))) continue;
        p.steps.push({ op: 'place', pos: c, name: it.pl.name, item: it.pl.item, pl: it.pl, self: true });
        p.sim.unblock(c);
        p.sim.setSolid(c, it.pl.name, []);
        plan.work++;
        poured(it);
      }
    };
    selfSteps();
    const canPour = (it: Item, f: Cell): boolean => !!canPlaceWith(p.sim, f, it.b.pos, it.pl, p.o.reach);
    let n2 = 0;
    while (left.size > 0) {
      // the cells by what they make fill, then by the walk
      const scored = [...left.values()]
        .filter((it) => !failed.has(key(it.b.pos)))
        .map((it) => {
          const k = key(it.b.pos);
          src.add(k);
          const gain = floor(it.b.pos) ? fillsBySelf(cells, src, floor).filter((c) => left.has(key(c))).length : 0;
          src.delete(k);
          // (on a tie the cells of a pool first, a cell with two of the build's water cells beside it: its first two
          // pours make a source that comes back, and a single cell elsewhere is poured from that, not from a trip)
          const beside = NEIGHBOURS6.filter((d) => d.y === 0 && want.has(key(add(it.b.pos, d.x, 0, d.z)))).length;
          return { it, gain, pool: beside >= 2 ? 1 : 0, d: dist(it.b.pos, p.cur) };
        })
        .sort((a, b) => b.gain - a.gain || b.pool - a.pool || a.d - b.d);
      if (scored.length === 0) break;
      const pick = scored.find((s) => p.standFor(s.it.b.pos, (f) => canPour(s.it, f)) !== undefined) ?? scored[0]!;
      const before = plan.skipped.length;
      placeStateful(pick.it);
      if (plan.skipped.length > before) {
        failed.add(key(pick.it.b.pos));
        left.delete(key(pick.it.b.pos));
        continue;
      }
      poured(pick.it);
      selfSteps();
      if (++n2 > 4 * items.length) break;
    }
    // the buckets: the bot keeps them, so the cells are not counted (water.ts bucketsFor)
    if (p.steps.some((s) => s.op === 'place' && s.pl?.water)) {
      plan.materials.bucket = Math.max(
        plan.materials.bucket ?? 0,
        bucketsFor(items.map((it) => it.b.pos)),
      );
    }
  }

  function placeOne(it: Item): void {
    const { b, pl } = it;
    taken(it);
    // Track B28 (decision 0169): up on a walkway, the way off first unless a walk along it reaches this cell (below)
    if (p.o.walkways && p.onWalkway() && (!plainPlacement(pl) || !p.walkwayServes(b.pos))) p.offWalkway(b.pos);
    if (!plainPlacement(pl)) return placeStateful(it);
    const t = b.pos;
    const item = pl.item;
    const name = pl.name;
    // Track B7 (decision 0132): a block that falls (sand, gravel, concrete powder) needs a block under it that stays
    // there: on air or on a scaffold block dug later it would fall (a staircased map art's sand)
    if (GRAVITY_RE.test(name)) {
      const under = add(t, 0, -1, 0);
      if (replaceable(p.sim.blockAt(under)) || p.sim.isScaffold(under)) {
        plan.skipped.push({ pos: t, reason: 'it falls (nothing under it)' });
        return;
      }
    }
    // a fence, a wall, a pane: placed the old way, its connections verified at the end
    const stepPl = Object.keys(pl.derived).length > 0 ? { pl } : {};
    const done = () => {
      p.sim.unblock(t);
      p.sim.setSolid(t, name, p.o.shapeOf?.(name, b.states), b.states);
      count(item);
      plan.work++;
    };
    // from the column top while it reaches (Track B3: grown by a few blocks when that reaches it)
    if (column) {
      const supported = supportsOf(p.sim, t).length > 0;
      if (supported && canPlaceFrom(p.sim, column.top, t, p.o.reach)) {
        p.steps.push({ op: 'place', pos: t, name, item, top: column.top, ...stepPl });
        done();
        return;
      }
      const g = supported ? p.grow(column, (top) => canPlaceFrom(p.sim, top, t, p.o.reach)) : undefined;
      if (g) {
        growColumn(g);
        p.steps.push({ op: 'place', pos: t, name, item, top: g.top, ...stepPl });
        done();
        return;
      }
      // Track B7: no support yet: one support block from the top, the block on it, the support dug again
      const s = !supported && p.o.scaffold ? topSupport(t, column.top) : undefined;
      if (s) {
        placeOnSupport(t, s, column.top, () => p.steps.push({ op: 'place', pos: t, name, item, top: column!.top, ...stepPl }), done);
        return;
      }
      descend();
    }
    // support
    if (supportsOf(p.sim, t).length === 0) {
      if (!p.o.scaffold) {
        plan.skipped.push({ pos: t, reason: 'no support (buildScaffold off)' });
        return;
      }
      const chain = p.supportChain(t);
      if (!chain) {
        // Track B7 (decision 0132): no chain from a stand (a block high over the ground: a map art's staircase): a
        // scaffold column whose top places one support block beside it, then the block, then digs the support
        const col = p.column(t, (top) => topSupport(t, top) !== undefined, p.o.cluster ? coverTop : undefined);
        const s2 = col && topSupport(t, col.top, col);
        if (col && s2) {
          p.steps.push({ op: 'pillar', base: col.base, height: col.height });
          for (let k = 0; k < col.height; k++) p.addScaffold(add(col.base, 0, k, 0));
          column = col;
          p.cur = col.top;
          placeOnSupport(t, s2, col.top, () => p.steps.push({ op: 'place', pos: t, name, item, top: col.top, ...stepPl }), done);
          return;
        }
        // Track B14 (decision 0140): a cell beside one still to place waits for it (tried again at the layer's end, as
        // a cell out of reach is). The outer ring of a roof whose inner ring was out of reach when its turn came was
        // skipped at once as `no support`, and stayed skipped when the inner ring went in a round later.
        if (later && waitsBeside(t)) {
          later.push(it);
          waiting.add(it);
          remaining.set(key(t), it);
          if (t.y === layerY) layerCols.set(`${t.x},${t.z}`, it);
          return;
        }
        // (Track B39: its stands, and the chain's, in a storey no walk reaches: a way up into it first)
        if (climbWay(t, (f) => centreDistance(f, t) <= p.o.reach)) return placeOne(it);
        plan.skipped.push({ pos: t, reason: 'no support' });
        return;
      }
      chain.cells.forEach((c, i) => {
        p.steps.push({ op: 'scaffold', pos: c, stand: chain.stands[i]! });
        p.addScaffold(c);
        p.cur = chain.stands[i]!;
        supports.push(c);
      });
    }
    // Track B28 (decision 0169): up on a walkway, a stand along it while that walk is shorter than the way down and a walk
    const reachT = (f: Cell): boolean => canPlaceFrom(p.sim, f, t, p.o.reach);
    if (p.o.walkways && p.onWalkway()) {
      const w = p.walkwayServes(t);
      if (w) {
        p.steps.push({ op: 'place', pos: t, name, item, stand: w.f, walkway: true, ...stepPl });
        p.cur = w.f;
        done();
        return;
      }
    }
    const stand = p.placeStand(t, p.o.cluster ? cover : undefined);
    if (stand) {
      p.steps.push({ op: 'place', pos: t, name, item, stand, ...stepPl });
      p.cur = stand;
      done();
      return;
    }
    // Track B28: a stand along the build against a column, by time (WALKWAY_S)
    const way = p.o.scaffold ? p.walkwayFor(t, reachT) : undefined;
    if (way) {
      const c0 = p.column(t, undefined, p.o.cluster ? coverTop : undefined);
      if (!c0 || way.s < p.columnSeconds(c0)) {
        p.steps.push({ op: 'place', pos: t, name, item, stand: way.f, walkway: true, ...stepPl });
        p.cur = way.f;
        done();
        return;
      }
    }
    if (!p.o.scaffold) {
      // (Track B14: without scaffolding the last try's longer reach is all that is left: sim.ts LAST_REACH)
      const sf = p.standFor(t, (f) => canPlaceFar(p.sim, f, t));
      if (sf) {
        p.steps.push({ op: 'place', pos: t, name, item, stand: sf, far: true, ...stepPl });
        p.cur = sf;
        done();
        return;
      }
      plan.skipped.push({ pos: t, reason: 'out of reach (buildScaffold off)' });
      return;
    }
    const col = p.column(t, undefined, p.o.cluster ? coverTop : undefined);
    if (!col) {
      // Track B9 (decision 0134): a step up onto a floor no walk climbs (dug with the layer's supports)
      const st = p.step(t, (f) => canPlaceFrom(p.sim, f, t, p.o.reach));
      if (st) {
        p.steps.push({ op: 'scaffold', pos: st.pos, stand: st.stand });
        p.sim.setAir(st.pos);
        p.addScaffold(st.pos);
        supports.push(st.pos);
        p.cur = st.stand;
        const s2 = p.placeStand(t, p.o.cluster ? cover : undefined);
        if (s2) {
          p.steps.push({ op: 'place', pos: t, name, item, stand: s2, ...stepPl });
          p.cur = s2;
          done();
          return;
        }
      }
      if (later) {
        // Track B3: tried again at the layer's end (its stand may be a block of the layer still to place)
        later.push(it);
        waiting.add(it);
        remaining.set(key(t), it);
        if (t.y === layerY) layerCols.set(`${t.x},${t.z}`, it);
        return;
      }
      // Track B11 (decision 0136): the last try: from a stand in cells the build fills in a later layer (they are air
      // until then). A floor's second layer under a furnished room: every stand over it within reach was a cell of the
      // furniture, and the cell stayed open under it for good (5 cells of a house's ground floor).
      p.sim.standOver(t.y);
      const so = p.placeStand(t);
      p.sim.standOver(undefined);
      if (so) {
        p.steps.push({ op: 'place', pos: t, name, item, stand: so, over: true, ...stepPl });
        p.cur = so;
        done();
        return;
      }
      // Track B14 (decision 0140): then what the plan keeps for a cell nothing else reaches, the least risky first: a
      // stand a little farther off (sim.ts LAST_REACH: the clicked block is still in reach), a column from whose top
      // that holds, a column higher than `buildColumnMax` (COLUMN_LAST), and such a column with the longer reach. A
      // platform on a roof over a room whose floor is all carpets and coral fans had no cell for a column under it,
      // and the columns outside were 4 blocks off.
      const far = (f: Cell): boolean => canPlaceFar(p.sim, f, t);
      const sf = p.standFor(t, far);
      if (sf) {
        p.steps.push({ op: 'place', pos: t, name, item, stand: sf, far: true, ...stepPl });
        p.cur = sf;
        done();
        return;
      }
      const tall = p.column(t, far) ?? p.lastColumn(t) ?? p.lastColumn(t, far);
      if (tall) {
        p.steps.push({ op: 'pillar', base: tall.base, height: tall.height });
        for (let k = 0; k < tall.height; k++) p.addScaffold(add(tall.base, 0, k, 0));
        column = tall;
        p.cur = tall.top;
        p.steps.push({ op: 'place', pos: t, name, item, top: tall.top, ...(canPlaceFrom(p.sim, tall.top, t, p.o.reach) ? {} : { far: true as const }), ...stepPl });
        done();
        return;
      }
      // Track B39: a stand of a storey no walk reaches would place it: a way up into that storey, then placed from there
      if (climbWay(t, reachT)) return placeOne(it);
      // Track B20 (decision 0149): no walk of the plan went near it, and a stand there would place it: the job walks there
      if (cutOff(t, (f) => canPlaceFrom(p.sim, f, t, p.o.reach)) || cutOff(t, far)) {
        plan.skipped.push({ pos: t, reason: NO_STAND_REACHED });
        return;
      }
      plan.skipped.push({ pos: t, reason: 'out of reach' });
      return;
    }
    p.steps.push({ op: 'pillar', base: col.base, height: col.height });
    for (let k = 0; k < col.height; k++) p.addScaffold(add(col.base, 0, k, 0));
    column = col;
    p.cur = col.top;
    p.steps.push({ op: 'place', pos: t, name, item, top: col.top, ...stepPl });
    done();
  }

  /** Track B14: a cell next to `t` (its own layer or under it) is still to place: `t` may get its support from it. */
  function waitsBeside(t: Cell): boolean {
    for (const d of NEIGHBOURS6) {
      if (d.y > 0) continue;
      if (remaining.has(key(add(t, d.x, d.y, d.z)))) return true;
    }
    return false;
  }

  /**
   * Track B7 (decision 0132): a support cell beside `t` (free, no cell the build fills later, with a clickable neighbour
   * of its own) that the bot on column top `top` places, and from which it then places `t`; `col`: a column not in the
   * simulation yet (its cells counted as blocks for the look).
   */
  function topSupport(t: Cell, top: Cell, col?: Column): Cell | undefined {
    const colCells = col ? Array.from({ length: col.height }, (_, k) => add(col.base, 0, k, 0)) : [];
    for (const c of colCells) p.sim.setSolid(c);
    try {
      const under = add(top, 0, -1, 0);
      for (const d of NEIGHBOURS6) {
        const s = add(t, d.x, d.y, d.z);
        if (key(s) === key(under) || inBody(top, s) || !p.freeForScaffold(s) || supportsOf(p.sim, s).length === 0) continue;
        if (!canPlaceFrom(p.sim, top, s, p.o.reach)) continue;
        p.sim.setSolid(s);
        const ok = canPlaceFrom(p.sim, top, t, p.o.reach) && canDigFrom(top, s, p.o.reach);
        p.sim.setAir(s);
        if (ok) return s;
      }
      return undefined;
    } finally {
      for (const c of colCells) p.sim.setAir(c);
    }
  }

  /** Track B7: from column top `top`: the support block `s`, the block (`place` pushes its step), the support dug. */
  function placeOnSupport(t: Cell, s: Cell, top: Cell, place: () => void, done: () => void): void {
    p.steps.push({ op: 'scaffold', pos: s, top });
    p.addScaffold(s);
    place();
    done();
    p.steps.push({ op: 'unscaffold', pos: s, top });
    p.removeScaffold(s);
  }

  /**
   * Track B1: a block whose states the click chooses: a stand from which an allowed face is in reach with the eye
   * where it must be, a natural view first (a turned one costs TURN_PENALTY); a door's hinge arranged with scaffold
   * blocks beside it for the click; its second cells filled with it.
   */
  /**
   * Track B39: a way up into a storey no walk of the plan reaches (no stair, ladder or door of the build joins it): a
   * cell of its floor dug as a hatch, from below, and a ladder put up the wall under it, from the floor below to the
   * hatch, so the plan's walks climb it (sim.ts climbBody) and step off its top onto the floor round the hatch. Made for
   * cell `t` that no stand reached, when a stand of that storey places it (`can`). The hatch is a plain full block of the
   * build that drops itself, beside a wall that runs down to a reached stand at most WAY_LADDER blocks under it; the
   * ladders are placed bottom up from reached stands. All of it is taken down when the plan ends (closeWays): the ladders
   * dug top down and the hatch placed again, from stands under the storey. B33's castle's keep has three floors and no
   * way between its first and its second: the middle of its top floor (36 cells) was out of every column's reach.
   */
  function climbWay(t: Cell, can: (f: Cell) => boolean): boolean {
    if (!p.o.scaffold || ways.length >= WAY_MAX) return false;
    const rules = { isBlocked: (c: Cell) => p.sim.isBlocked(c) };
    const set = p.reachedNow();
    const r = Math.ceil(p.o.reach);
    // the unreached stands t is placed from, and the storey they stand in (level walks, a step up or down)
    const region: Cell[] = [];
    const seen = new Set<string>();
    for (let dy = -r - 1; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++)
        for (let dz = -r; dz <= r; dz++) {
          const u = { x: t.x + dx, y: t.y + dy, z: t.z + dz };
          if (set.has(key(u)) || !p.inArea(u) || !canStand(p.sim, u, rules) || !p.safe(u) || !can(u)) continue;
          seen.add(key(u));
          region.push(u);
        }
    if (!region.length) return false;
    for (let i = 0; i < region.length && region.length < WAY_REGION; i++) {
      const u = region[i]!;
      for (const [dx, dz] of STEP_SIDES)
        for (const dy of [0, 1, -1]) {
          const n = { x: u.x + dx, y: u.y + dy, z: u.z + dz };
          if (seen.has(key(n)) || set.has(key(n)) || !p.inArea(n) || !canCross(p.sim, n, rules)) continue;
          if (dy === 1 && !passable(p.sim.blockAt(add(u, 0, 2, 0)))) continue;
          if (dy === -1 && !passable(p.sim.blockAt(add(n, 0, 2, 0)))) continue;
          seen.add(key(n));
          region.push(n);
        }
    }
    // the hatches: a floor cell under a stand of the storey, a wall beside it down to a reached stand
    const found: WayPlan[] = [];
    for (const u of region) {
      if (!canStand(p.sim, u, rules)) continue;
      const h = add(u, 0, -1, 0);
      const own = cellAt.get(key(h));
      const kind = own && !p.sim.isBlocked(h) ? hatchKind(own.placement, p.sim.blockAt(h)) : undefined;
      if (!own || !kind) continue;
      for (const side of STEP_SIDES) {
        const ladders: Cell[] = [];
        const hangs: Cell[] = [];
        let ok = false;
        for (let y = h.y; h.y - y <= WAY_LADDER; y--) {
          const c = { x: h.x, y, z: h.z };
          if (y < h.y && (p.sim.isBlocked(c) || !passable(p.sim.blockAt(c)))) break;
          // Track B41: where no wall runs down beside the ladder (a room hung under a roof), a scaffold block of its own
          const s = { x: c.x + side[0], y, z: c.z + side[1] };
          if (!wallFace(p.sim.blockAt(s))) {
            if (!p.freeForScaffold(s)) break;
            hangs.unshift(s);
          }
          ladders.unshift(c);
          if (y < h.y && set.has(key(c)) && canStand(p.sim, c, rules)) {
            ok = true;
            break;
          }
        }
        if (ok) found.push({ hatch: h, pl: own.placement, block: own.block, side, ladders, hangs, lost: kind === 'lost' });
      }
    }
    // (B39's ways first: a hatch that drops itself, a wall all the way down; then the fewest ladders, the fewest hangs)
    found.sort((a, b) => Number(a.lost) - Number(b.lost) || Number(a.hangs.length > 0) - Number(b.hangs.length > 0) || a.ladders.length - b.ladders.length || a.hangs.length - b.hangs.length || dist(a.hatch, t) - dist(b.hatch, t));
    for (const w of found.slice(0, WAY_TRIES)) if (makeWay(w, t, can)) return true;
    return false;
  }

  /** Track B39: the way `w` made (its steps pushed) when every part of it has a stand and `t` then has one; else nothing changes. */
  function makeWay(w: WayPlan, t: Cell, can: (f: Cell) => boolean): boolean {
    const mark = p.steps.length;
    const cur = p.cur;
    const was = p.sim.blockAt(w.hatch)!;
    const facing = FACING_OF_SIDE(w.side);
    const states = { facing_direction: facing };
    const lpl = placementOf({ name: 'ladder', states });
    if ('refuse' in lpl || 'companion' in lpl) return false;
    const hung: Cell[] = [];
    const undo = (): void => {
      p.steps.length = mark;
      p.cur = cur;
      for (const c of w.ladders) {
        p.sim.unblock(c);
        p.sim.setAir(c);
      }
      for (const s of hung) {
        p.removeScaffold(s);
        p.scaffolds--;
      }
      p.sim.setSolid(w.hatch, was.name, was.boxes, was.states);
      p.forget();
    };
    // Track DR2: the way's parts from the ladder's side of its wall (the room it climbs from) when a stand there does them:
    // from behind the wall the ladders went up through it (a face the body cannot see) and the bot was left outside, its
    // walk in to the ladder too long for the near walk (on the Realm, two storeys and no stair: 1078 nodes, no way)
    const inside = (f: Cell, c: Cell): boolean => (f.x - c.x) * w.side[0] + (f.z - c.z) * w.side[1] <= 0;
    const ds = p.standFor(w.hatch, (f) => f.y < w.hatch.y && inside(f, w.hatch) && canDigFrom(f, w.hatch, p.o.reach)) ?? p.digStand(w.hatch);
    if (!ds) return false;
    p.steps.push({ op: 'dig', pos: w.hatch, name: blockId(was.name), stand: ds, way: true });
    p.sim.setAir(w.hatch);
    p.cur = ds;
    for (const c of w.ladders) p.sim.block(c);
    // Track B41: the scaffold blocks the ladders hang on where no wall runs down, bottom up from stands under the storey
    for (const s of w.hangs) {
      const st = p.standFor(s, (f) => f.y < w.hatch.y && canPlaceFrom(p.sim, f, s, p.o.reach));
      if (!st) {
        undo();
        return false;
      }
      p.steps.push({ op: 'scaffold', pos: s, stand: st });
      p.addScaffold(s);
      hung.push(s);
      p.cur = st;
    }
    // (a ladder needs a real support, no scaffold: but this way's hangs are dug only after its ladders)
    const own = new Set(w.hangs.map(key));
    const holds = (c: Cell): boolean => isScaffoldCell(c) && !own.has(key(c));
    for (const c of w.ladders) {
      const can = (f: Cell): boolean => !!canPlaceWith(p.sim, f, c, lpl, p.o.reach, holds);
      const st = p.standFor(c, (f) => inside(f, c) && can(f)) ?? p.standFor(c, can);
      if (!st) {
        undo();
        return false;
      }
      p.steps.push({ op: 'place', pos: c, name: 'ladder', item: 'ladder', stand: st, pl: lpl, temp: true });
      p.sim.unblock(c);
      p.sim.setSolid(c, 'ladder', p.o.shapeOf?.('ladder', states) ?? LADDER_BOXES, states);
      p.cur = st;
    }
    p.forget();
    if (!p.standFor(t, can)) {
      undo();
      return false;
    }
    ways.push({ ...w, foot: w.ladders[0]!, was });
    plan.materials.ladder = (plan.materials.ladder ?? 0) + w.ladders.length;
    // (Track B41: a hatch whose dig drops nothing of it: one more of its item to place it again)
    if (w.lost) plan.materials[w.pl.item] = (plan.materials[w.pl.item] ?? 0) + 1;
    return true;
  }

  /**
   * Track B40: the doorways left open (doorways), placed at the plan's end, the lower cell first, from stands outside the
   * ring (none of the inside's): the bot walks out through the doorway first. A cell no such stand reaches is skipped and
   * said (`its doorway left open`), as a way up left open is.
   */
  function closeDoorways(): void {
    for (const d of doors) {
      for (const it of [...d.cells].sort((a, b) => a.b.pos.y - b.b.pos.y)) {
        const t = it.b.pos;
        p.keepFree.delete(key(t));
        const stand = supportsOf(p.sim, t).length > 0 ? p.standFor(t, (f) => !d.inside.has(key(f)) && canPlaceFrom(p.sim, f, t, p.o.reach)) : undefined;
        if (!stand) {
          plan.skipped.push({ pos: t, reason: DOORWAY_LEFT });
          continue;
        }
        p.steps.push({ op: 'place', pos: t, name: it.pl.name, item: it.pl.item, stand, ...(Object.keys(it.pl.derived).length > 0 ? { pl: it.pl } : {}) });
        p.sim.setSolid(t, it.pl.name, p.o.shapeOf?.(it.pl.name, it.b.states), it.b.states);
        p.cur = stand;
        count(it.pl.item);
        plan.work++;
      }
      // Track B41: the sand or gravel over it (it would have fallen into the doorway) now, bottom up, as any cell: from
      // stands outside or a column outside (the inside is shut)
      for (const it of d.above) placeOne(it);
    }
    if (doors.some((d) => d.above.length)) endLayer(true);
    // Track B41: the steps of scaffold up to the doorways, dug from outside last
    for (const d of doors) {
      const s = d.step;
      if (!s) continue;
      const st = p.digStand(s);
      if (!st) {
        plan.skipped.push({ pos: s, reason: 'scaffold left (out of reach)' });
        continue;
      }
      p.steps.push({ op: 'unscaffold', pos: s, stand: st });
      p.removeScaffold(s);
      p.cur = st;
    }
    p.forget();
  }

  /** Track B39: the ways made, taken down when the plan ends (the last made first): their ladders dug, their hatches placed again. */
  function closeWays(): void {
    for (const w of [...ways].reverse()) {
      const lk = new Set(w.ladders.map(key));
      // (the stands under the storey, its floor over their feet: the walks with this way's ladders as no way; the bot is
      // never left over the hatch with no way down)
      const below = reachableStands(p.sim, areaAround([w.foot, w.hatch], 6, 4), w.foot, { isBlocked: (c) => p.sim.isBlocked(c) || lk.has(key(c)) });
      let left = false;
      for (const c of [...w.ladders].reverse()) {
        const st = left ? undefined : p.standIn(below, c, (f) => f.y < w.hatch.y && canDigFrom(f, c, p.o.reach));
        if (!st) {
          left = true;
          plan.skipped.push({ pos: c, reason: 'scaffold left (out of reach)' });
          continue;
        }
        p.steps.push({ op: 'dig', pos: c, name: 'ladder', stand: st, way: true });
        p.sim.setAir(c);
        p.cur = st;
      }
      const st = left ? undefined : p.standIn(below, w.hatch, (f) => f.y < w.hatch.y && canPlaceFrom(p.sim, f, w.hatch, p.o.reach));
      if (!st) plan.skipped.push({ pos: w.hatch, reason: 'its way up left open (out of reach)' });
      else {
        p.steps.push({ op: 'place', pos: w.hatch, name: w.pl.name, item: w.pl.item, stand: st, again: true, ...(Object.keys(w.pl.derived).length > 0 ? { pl: w.pl } : {}) });
        p.sim.setSolid(w.hatch, w.was.name, w.was.boxes, w.was.states);
        p.cur = st;
      }
      // Track B41: the scaffold blocks the ladders hung on, top down from under the storey (none while a ladder is left on them)
      for (const s of [...w.hangs].reverse()) {
        const hs = left ? undefined : (p.standIn(below, s, (f) => f.y < w.hatch.y && canDigFrom(f, s, p.o.reach)) ?? p.digStand(s));
        if (!hs) {
          plan.skipped.push({ pos: s, reason: 'scaffold left (out of reach)' });
          continue;
        }
        p.steps.push({ op: 'unscaffold', pos: s, stand: hs });
        p.removeScaffold(s);
        p.cur = hs;
      }
    }
    ways.length = 0;
    p.forget();
  }

  /**
   * Track B20 (decision 0149): a cell no walk of the plan comes near (no reached stand within LAST_REACH of it) that a
   * stand there would serve (`ok`): noted in Plan.unreached with that stand (the job walks there and plans again); true.
   */
  function cutOff(t: Cell, ok: (f: Cell) => boolean): boolean {
    if (p.standFor(t, (f) => centreDistance(f, t) <= LAST_REACH)) return false;
    const stand = p.anyStand(t, ok);
    if (stand) (plan.unreached ??= []).push({ pos: t, stand });
    return !!stand;
  }

  function placeStateful(it: Item): void {
    const { b, pl } = it;
    const t = b.pos;
    const skip = (reason: string) => plan.skipped.push({ pos: t, reason: `${pl.family}: ${reason}` });
    const extras = cellsOf(t, pl);
    const isScaffold = (c: Cell) => p.sim.isScaffold(c);
    const can = (f: Cell, q: Placement) => canPlaceWith(p.sim, f, t, q, p.o.reach, isScaffold);
    let use = pl;
    let chained = false;
    const done = (how: { stand?: Cell; top?: Cell; over?: boolean; far?: boolean }) => {
      const c = can(how.stand ?? how.top!, use);
      if (c && !c.natural) plan.turned = (plan.turned ?? 0) + 1;
      plan.stateful = (plan.stateful ?? 0) + 1;
      p.steps.push({ op: 'place', pos: t, name: pl.name, item: pl.item, ...how, pl: use });
      p.sim.unblock(t);
      // (Track B14: water and string have no box, whatever shapes the caller knows)
      p.sim.setSolid(t, pl.name, pl.water || pl.boxless ? [] : p.o.shapeOf?.(pl.name, b.states), b.states);
      extras.forEach((c2, i) => {
        const e = byKey.get(key(c2));
        p.sim.unblock(c2);
        p.sim.setSolid(c2, pl.extra[i]!.name, p.o.shapeOf?.(pl.extra[i]!.name, e?.states), e?.states);
      });
      // Track B14: a second item for the merges (a candle on a cake)
      // (Track B17: a layered cell what it still lacks)
      for (const [item, n] of it.left ?? itemsLeft(pl, undefined)) for (let k = 0; k < n; k++) count(item);
      plan.work++;
    };
    if (!extras.every((c) => placeInto(p.sim.blockAt(c)))) return void skip('its second cell is taken');
    const hf = headFloor(it);
    if (hf && !standTop(p.sim.blockAt(hf))) return void skip('no floor under its head');
    // from the column top while it reaches (Track B3: or grown a little, not for a door)
    if (column) {
      if (can(column.top, use)) return done({ top: column.top });
      const g = pl.hinge === undefined && hasSupport(it) ? p.grow(column, (top) => !!can(top, use)) : undefined;
      if (g) {
        growColumn(g);
        return done({ top: g.top });
      }
      descend();
    }
    // support: one of the allowed faces' blocks (a scaffold chain ending there, never for a block that hangs on it)
    let temps: { cells: Cell[]; stands: Cell[] } | undefined;
    const hangAt = hg.temp.get(key(t));
    if (hangAt) {
      // Track B14 (decision 0140): a vine under a vine: a block into its holder's cell for the click, dug right after
      // (the vine over it holds it)
      if (!hangReady(it)) return void skip('nothing to hang it on');
      const s = p.o.scaffold ? p.placeStand(hangAt) : undefined;
      if (!s) return void skip(p.o.scaffold ? 'no stand for the block it is clicked on' : 'nothing to hang it on (buildScaffold off)');
      p.sim.setSolid(hangAt);
      temps = { cells: [hangAt], stands: [s] };
      use = { ...pl, need: { ...pl.need, realSupport: false } };
    } else if (!hasSupport(it)) {
      if (pl.need.realSupport) return void skip('nothing to hang it on');
      if (!p.o.scaffold) return void skip('no support (buildScaffold off)');
      const chain = p.supportChain(t, allowedSupports(it));
      if (chain) {
        chained = true;
        chain.cells.forEach((c, i) => {
          p.steps.push({ op: 'scaffold', pos: c, stand: chain.stands[i]! });
          p.addScaffold(c);
          p.cur = chain.stands[i]!;
          supports.push(c);
        });
      } else {
        // Track B14 (decision 0140): its face is a cell the build fills later, which waits for this one in turn (two
        // end rods that point at each other): a block there for the click, dug right after, then the other one
        temps = clickTemp(it);
        if (!temps) {
          // (Track B20: from where no walk of the plan went; a stand near it may hold the chain)
          cutOff(t, (f) => centreDistance(f, t) <= p.o.reach);
          return void skip('no support');
        }
      }
    }
    const mine = temps !== undefined;
    // a door's hinge: the neighbours at the click decide (measured); scaffold blocks beside it when they give the other side
    if (pl.hinge !== undefined && pl.need.cardinal && doorHinge(p.sim, t, pl.need.cardinal) !== pl.hinge) {
      temps = hingeFix(t, pl.need.cardinal, pl.hinge);
      if (!temps) use = withoutHinge(pl);
    }
    let stand = p.standFor(t, (f) => !!can(f, use), false, (f) => (can(f, use)?.natural === false ? TURN_PENALTY : 0), p.o.cluster && pl.hinge === undefined ? cover : undefined);
    if (!stand && temps && !mine) {
      for (const c of temps.cells) p.sim.setAir(c);
      temps = undefined;
      use = withoutHinge(pl);
      stand = p.standFor(t, (f) => !!can(f, use), false, (f) => (can(f, use)?.natural === false ? TURN_PENALTY : 0));
    }
    if (pl.hinge !== undefined && use !== pl) (plan.unmade ??= []).push({ pos: t, reason: 'door hinge: its neighbours give the other side' });
    if (temps) {
      // the scaffold blocks are in the sim already (hingeFix); placed first, dug right after the door
      const stands = temps.stands;
      temps.cells.forEach((c, i) => {
        p.sim.setAir(c);
        p.steps.push({ op: 'scaffold', pos: c, stand: stands[i]! });
        p.addScaffold(c);
      });
    }
    if (stand) {
      p.cur = stand;
      done({ stand });
    } else if (!p.o.scaffold) skip('no stand that gives its states (buildScaffold off)');
    else {
      const col = p.column(t, (top) => !!can(top, use), p.o.cluster && pl.hinge === undefined ? coverTop : undefined);
      if (!col) {
        // Track B11 (decision 0136): as a plain cell does, it waits for the rest of its layer first (its stand may be a
        // block of the layer still to place) and is tried again while a round places something. Skipped at once, it was
        // left to the sweep at the build's end, shut in by then: which cells that hit depended on where the bot stood
        // when the section was planned (4 double slabs of a house's floor from one start, 4 stairs from another)
        if (later && !chained && !temps) {
          later.push(it);
          waiting.add(it);
          remaining.set(key(t), it);
          if (t.y === layerY) layerCols.set(`${t.x},${t.z}`, it);
          return;
        }
        // the last try, as for a plain block: from a stand in cells the build fills in a later layer
        p.sim.standOver(t.y);
        const so = p.standFor(t, (f) => !!can(f, use), false, (f) => (can(f, use)?.natural === false ? TURN_PENALTY : 0));
        p.sim.standOver(undefined);
        // Track B14 (decision 0140): then, as for a plain cell, a stand a little farther off (LAST_REACH), and a column
        // higher than `buildColumnMax`, up to COLUMN_LAST
        const canFar = (f: Cell): boolean => !!canPlaceWith(p.sim, f, t, use, LAST_REACH, isScaffold);
        const sf = so ? undefined : p.standFor(t, canFar, false, (f) => (canPlaceWith(p.sim, f, t, use, LAST_REACH, isScaffold)?.natural === false ? TURN_PENALTY : 0));
        const tall = so || sf ? undefined : (p.lastColumn(t, (top) => !!can(top, use)) ?? p.lastColumn(t, canFar));
        if (so) {
          p.cur = so;
          done({ stand: so, over: true });
        } else if (sf) {
          p.cur = sf;
          done({ stand: sf, far: true });
        } else if (tall) {
          p.steps.push({ op: 'pillar', base: tall.base, height: tall.height });
          for (let k = 0; k < tall.height; k++) p.addScaffold(add(tall.base, 0, k, 0));
          column = tall;
          p.cur = tall.top;
          done({ top: tall.top, ...(can(tall.top, use) ? {} : { far: true }) });
        } else {
          // Track B19 (decision 0148): said apart from no stand at all: the house's cells of this kind were planned from a
          // place no walk joins to their stands (150 of 150 last blocks of a finished house from a start outside it)
          const any = p.standFor(t, (f) => centreDistance(f, t) <= LAST_REACH);
          // Track B20 (decision 0149): no walk of the plan went near it, and a stand there gives the states: the job walks
          // there and plans again (on the Realm a house's pond, 98 cells, and the logs of one wall's floor were skipped
          // `no stand that gives its states` from a plan made while the bot stood outside the house)
          // (Track B39: a stand of a storey no walk reaches gives them: a way up into it first)
          if (!any && !temps && !chained && climbWay(t, (f) => !!can(f, use))) return placeStateful(it);
          if (!any && !cutOff(t, (f) => !!can(f, use))) cutOff(t, canFar);
          skip(any ? 'no stand that gives its states' : NO_STAND_REACHED);
        }
      } else {
        p.steps.push({ op: 'pillar', base: col.base, height: col.height });
        for (let k = 0; k < col.height; k++) p.addScaffold(add(col.base, 0, k, 0));
        column = col;
        p.cur = col.top;
        done({ top: col.top });
      }
    }
    for (const c of [...(temps?.cells ?? [])].reverse()) {
      const s = column ? undefined : p.digStand(c);
      if (!s) {
        supports.push(c); // dug at the end of the layer
        continue;
      }
      p.steps.push({ op: 'unscaffold', pos: c, stand: s });
      p.removeScaffold(c);
      p.cur = s;
    }
  }

  /**
   * Track B14: a block for the click in a support cell of `it` that the build fills later (free now, with a face of its
   * own to click and a stand): left solid in the sim, as hingeFix leaves its cells.
   */
  function clickTemp(it: Item): { cells: Cell[]; stands: Cell[] } | undefined {
    for (const s of allowedSupports(it)) {
      if (!p.sim.isBlocked(s) || !replaceable(p.sim.blockAt(s))) continue;
      // with nothing beside that cell either (two rods in the air): a chain of support blocks up to it first, dug with
      // the layer's
      const chain = supportsOf(p.sim, s).length === 0 ? p.supportChain(s) : { cells: [], stands: [] };
      if (!chain) continue;
      chain.cells.forEach((c) => p.sim.setSolid(c));
      const st = p.placeStand(s);
      chain.cells.forEach((c) => p.sim.setAir(c));
      if (!st) continue;
      chain.cells.forEach((c, i) => {
        p.steps.push({ op: 'scaffold', pos: c, stand: chain.stands[i]! });
        p.addScaffold(c);
        p.cur = chain.stands[i]!;
        supports.push(c);
      });
      p.sim.setSolid(s);
      return { cells: [s], stands: [st] };
    }
    return undefined;
  }

  /** Scaffold cells beside a door at `t` that make its neighbours give hinge `want` (left in the sim), or undefined. */
  function hingeFix(t: Cell, view: Parameters<typeof doorHinge>[2], want: boolean): { cells: Cell[]; stands: Cell[] } | undefined {
    const { next, next2 } = hingeCells(t, view);
    const side = want ? next2 : next;
    const out = { cells: [] as Cell[], stands: [] as Cell[] };
    for (const c of [side, add(side, 0, 1, 0)]) {
      const blk = p.sim.blockAt(c);
      if (hingeSolid(blk)) continue;
      if (!replaceable(blk) || isLiquid(blk) || p.sim.isBlocked(c) || supportsOf(p.sim, c).length === 0) break;
      const s = p.placeStand(c);
      if (!s) break;
      p.sim.setSolid(c);
      out.cells.push(c);
      out.stands.push(s);
      if (doorHinge(p.sim, t, view) === want) return out;
    }
    for (const c of out.cells) p.sim.setAir(c);
    return undefined;
  }
  plan.steps = p.steps;
  plan.scaffolds = p.scaffolds;
  plan.scaffoldPeak = p.peak;
  if (p.kept) plan.kept = p.kept; // Track B22
  plan.ms = performance.now() - t0;
  return plan;
}

/** Track B1: a door's placement that takes the hinge its neighbours give (verified at the end, reported). */
function withoutHinge(pl: Placement): Placement {
  const { hinge: _h, ...rest } = pl;
  return { ...rest, extra: pl.extra.map((e) => ({ ...e, check: Object.fromEntries(Object.entries(e.check).filter(([k]) => k !== 'door_hinge_bit')) })) };
}

/**
 * Track B1: refusals grouped by reason, `3 refused (standing_banner: a banner's colour ...; water: no liquids)`: at most
 * `max` reasons with `names` blocks each; Track B5: the rest as `+N more` (`!build materials more` lists them all).
 */
export function refusedLine(refused: readonly { name: string; reason: string }[], max = 3, names = 3): string {
  const by = new Map<string, Set<string>>();
  for (const r of refused) {
    const s = by.get(r.reason) ?? new Set<string>();
    s.add(r.name);
    by.set(r.reason, s);
  }
  const parts = [...by].slice(0, max).map(([why, ns]) => `${[...ns].slice(0, names).join(' ')}${ns.size > names ? ` +${ns.size - names} more` : ''}: ${why}`);
  const rest = by.size - max;
  return `${refused.length} refused (${parts.join('; ')}${rest > 0 ? `; +${rest} more reason${rest === 1 ? '' : 's'}` : ''})`;
}

/**
 * Track B19 (decision 0148): the skip reason of a block with states when no stand the walks from the plan's start join
 * reaches its cell at all (not one that fails its states): the plan was made from a place cut off from that part.
 */
export const NO_STAND_REACHED = 'no stand in reach (no walk from where I stood gets to one)';

/** Track B40: the skip reason of a doorway cell no stand outside its ring reaches at the plan's end. */
export const DOORWAY_LEFT = 'its doorway left open (no stand outside reaches it)';

/** Track B40: a doorway the plan leaves open in a ring's wall (its cells, the lower first) and the ring's inside (stands). */
interface Doorway {
  cells: Item[];
  inside: Set<string>;
  /** Track B41: the cells of the build over the doorway that fall (sand, gravel), the lowest first: placed after it. */
  above: Item[];
  /** Track B41: a scaffold block outside under the stand beside the doorway (a step up to it from the ground). */
  step?: Cell;
}

/** Track B40: doorways one plan opens at most (one a ring). */
export const DOOR_MAX = 4;
/** Track B40: a ring gets a doorway only when the build rises this much over its inside's floor (lower, ground stands reach it). */
export const DOOR_HIGH = 4;
/** Track B40: the cells of the build's box the search for an inside looks through at most. */
const DOOR_CELLS = 400_000;
const FULL_BOX: readonly (readonly number[])[] = [[0, 0, 0, 1, 1, 1]];
/** Track B41: a cell in a note (`x y z`). */
const cellText = (c: Cell): string => `${c.x} ${c.y} ${c.z}`;
/** Track B41: why a ring has no doorway, by how far the search for one got (doorways' note). */
const NO_DOOR_WHY = [
  'no cell of its wall can wait open: its blocks have states or two cells',
  'no cell of its wall that can wait open has a floor under it',
  'no stand outside a step from its wall, nor ground for a step of scaffold up to it',
];

/**
 * Track B40 (decision 0171 addendum 2): the doorways of the rings no walk gets into. A ring (walls and no door: the
 * Realm's 6 x 6 x 18 test ring) was built from columns outside, a column for a side at least (13 columns, 126 blocks,
 * 139 of 226 s pillaring), as a column outside reaches the walls of one side. With the build as it will be (every cell
 * still to place a full block), the stands no walk from the area's edge gets to are its insides; for each inside
 * (largest first) over which the build rises DOOR_HIGH or more, a doorway. One whose wall is built over it already
 * first (a plan made again keeps the opening it left), then the fewest cells, then the one nearest the start. The plan
 * leaves the doorway open (no block of the plan's, nor scaffold, goes into it), walks in and rises on a column inside as
 * in a room with a door (Track B35), and places the doorway last from outside.
 *
 * Track B41 (addendum 4): the doorway is any opening a walk of the plan takes in and out, not only a wall cell at the
 * inside's floor with level ground on both sides (a ring on a slope, a tower with a floor, a ring on a plinth had none
 * and took 2 or 3 columns outside): a cell `c` of the wall beside a stand of the inside, level with it or a step up or
 * down, with a floor under it; the cell over it, and the one over that when a step down into it or up out of it needs
 * the head room; a stand outside beside `c` level or a step up or down, or one made by a step of scaffold on the ground
 * outside (placed first, dug last). Each cell of the opening is a plain block of the build still to place (sand, gravel
 * and glass too) or open. Sand or gravel over the opening would fall into it: those cells wait with the doorway and are
 * placed after it, bottom up, from outside. A ring with none says why (`notes`) and is built from columns outside.
 */
function doorways(p: Planner, todo: readonly Item[], world: (c: Cell) => BlockLike | undefined, start: Cell): { doors: Doorway[]; notes: string[] } {
  const none = { doors: [], notes: [] };
  if (!todo.length) return none;
  const byKey = new Map<string, Item>();
  const solid = new Set<string>();
  let min = { ...todo[0]!.b.pos };
  let max = { ...todo[0]!.b.pos };
  for (const it of todo) {
    byKey.set(key(it.b.pos), it);
    solid.add(key(it.b.pos));
    for (const e of it.pl.extra) solid.add(key(add(it.b.pos, e.offset.x, e.offset.y, e.offset.z)));
    const c = it.b.pos;
    min = { x: Math.min(min.x, c.x), y: Math.min(min.y, c.y), z: Math.min(min.z, c.z) };
    max = { x: Math.max(max.x, c.x), y: Math.max(max.y, c.y), z: Math.max(max.z, c.z) };
  }
  if ((max.x - min.x + 1) * (max.y - min.y + 2) * (max.z - min.z + 1) > DOOR_CELLS) return none;
  // the build as it will be: what is still to place a full block, the rest as the world is now
  const view: BlockReader = { blockAt: (c) => (solid.has(key(c)) ? { name: 'stone', boxes: FULL_BOX } : p.sim.blockAt(c)) };
  const outside = reachableStands(view, p.areaNow(), undefined, {});
  const inside = new Set<string>();
  for (let y = min.y; y <= max.y + 1; y++)
    for (let x = min.x; x <= max.x; x++)
      for (let z = min.z; z <= max.z; z++) {
        const c = { x, y, z };
        if (!outside.has(key(c)) && canStand(view, c)) inside.add(key(c));
      }
  if (!inside.size) return none;
  // the insides: joined by walks (level, a step up or down)
  const parts: Cell[][] = [];
  const seen = new Set<string>();
  for (const k of inside) {
    if (seen.has(k)) continue;
    seen.add(k);
    const part: Cell[] = [parseKey(k)];
    // (the loop goes on over the cells pushed while it runs)
    for (const u of part) {
      for (const [dx, dz] of STEP_SIDES)
        for (const dy of [0, 1, -1]) {
          const n = { x: u.x + dx, y: u.y + dy, z: u.z + dz };
          if (!inside.has(key(n)) || seen.has(key(n))) continue;
          seen.add(key(n));
          part.push(n);
        }
    }
    parts.push(part);
  }
  parts.sort((a, b) => b.length - a.length);
  // (Track B41: a cell of an opening: a plain cell of the build still to place, or open now and in the build as it will be)
  const openable = (c: Cell): boolean => {
    const it = byKey.get(key(c));
    return it ? plainPlacement(it.pl) : !solid.has(key(c)) && passable(p.sim.blockAt(c));
  };
  const clear = (c: Cell): boolean => passable(view.blockAt(c));
  const stands = (c: Cell): boolean => outside.has(key(c)) && canStand(view, c);
  const out: Doorway[] = [];
  const notes: string[] = [];
  for (const part of parts) {
    if (out.length >= DOOR_MAX) break;
    const floor = Math.min(...part.map((c) => c.y));
    const lo = { x: Math.min(...part.map((c) => c.x)) - 1, z: Math.min(...part.map((c) => c.z)) - 1 };
    const hi = { x: Math.max(...part.map((c) => c.x)) + 1, z: Math.max(...part.map((c) => c.z)) + 1 };
    let top = -Infinity;
    for (const it of todo) {
      const c = it.b.pos;
      if (c.x >= lo.x && c.x <= hi.x && c.z >= lo.z && c.z <= hi.z) top = Math.max(top, c.y);
    }
    if (top - floor < DOOR_HIGH) continue;
    const keys = new Set(part.map(key));
    let best: { cells: Item[]; above: Item[]; step: Cell | undefined; built: boolean; cost: number; d: number } | undefined;
    // (how far the search got, for the note of a ring with none: a wall cell that can wait open, a floor under it, a stand outside)
    let stage = 0;
    for (const u of part) {
      for (const [dx, dz] of STEP_SIDES) {
        for (const dc of [0, 1, -1]) {
          // the wall cell beside u, level with it or a step up or down (a step up from u: the head room over u)
          const c = { x: u.x + dx, y: u.y + dc, z: u.z + dz };
          if (!byKey.has(key(c)) || !openable(c) || !openable(add(c, 0, 1, 0))) continue;
          if (dc === 1 && !clear(add(u, 0, 2, 0))) continue;
          stage = Math.max(stage, 1);
          const under = add(c, 0, -1, 0);
          if (!standTop(view.blockAt(under)) || p.sim.isScaffold(under)) continue;
          stage = Math.max(stage, 2);
          for (const [ex, ez] of STEP_SIDES) {
            if (ex === -dx && ez === -dz) continue;
            for (const dyo of [0, -1, 1]) {
              const o = { x: c.x + ex, y: c.y + dyo, z: c.z + ez };
              if (keys.has(key(o))) continue;
              // a stand outside beside c; else a step of scaffold on the ground under o, a block below c
              let step: Cell | undefined;
              if (!stands(o)) {
                const s = add(o, 0, -1, 0);
                if (dyo !== -1 || !stands(s) || byKey.has(key(s)) || !p.freeForScaffold(s) || !clear(o) || !clear(add(o, 0, 1, 0))) continue;
                step = s;
              }
              // the head room of the steps: down onto o over o's head, up out of c (or down into it from u) over c's
              if (dyo === -1 && !clear(add(o, 0, 2, 0))) continue;
              const cells = [c, add(c, 0, 1, 0), ...(dc === -1 || dyo === 1 ? [add(c, 0, 2, 0)] : [])];
              if (!cells.every(openable)) continue;
              const items = cells.map((x) => byKey.get(key(x))).filter((x): x is Item => x !== undefined);
              if (!items.length) continue;
              stage = 3;
              // sand or gravel over the opening would fall into it: it waits with the doorway
              const above: Item[] = [];
              for (let y = cells.at(-1)!.y + 1; ; y++) {
                const it = byKey.get(key({ x: c.x, y, z: c.z }));
                if (!it || !GRAVITY_RE.test(it.pl.name)) break;
                above.push(it);
              }
              // (a doorway whose wall is built over it already: a plan made again keeps the opening it left)
              const over = add(c, 0, cells.length + above.length, 0);
              const was = world(over);
              const built = !solid.has(key(over)) && !!was && was.boxes.length > 0;
              const cost = cells.length + (step ? 2 : 0) + above.length;
              const d = hdist(c, start) + 0.01 * c.y;
              if (!best || (built && !best.built) || (built === best.built && (cost < best.cost || (cost === best.cost && d < best.d)))) best = { cells: items, above, step, built, cost, d };
            }
          }
        }
      }
    }
    // (Track RF16: a storey, its floor a block of the build over a room under it, has its way up (climbWay): no note. The
    // house's upper storey was logged `no doorway into the ring round ...: built from columns outside`, and went in by its hatch)
    const storey = part.some((u) => byKey.has(key(add(u, 0, -1, 0))) && passable(view.blockAt(add(u, 0, -2, 0))));
    if (best) out.push({ cells: best.cells, inside: keys, above: best.above, ...(best.step ? { step: best.step } : {}) });
    else if (!storey) notes.push(`no doorway into the ring round ${cellText(part[0]!)} (${NO_DOOR_WHY[stage]}): built from columns outside`);
  }
  return { doors: out, notes };
}

/** Track B11: the skip reason of a target cell a scaffold block of an earlier plan stands in (PlanOptions.ours). */
export const OURS_IN_IT = 'a scaffold block left out stands in it';

/** Track RF35: `1 ender chest left standing at 1 2 3 (never dug)`, `3 ender chests left standing (never dug)`. */
export function sparedText(spared: readonly Cell[]): string {
  return spared.length === 1 ? `1 ender chest left standing at ${cellText(spared[0]!)} (never dug)` : `${spared.length} ender chests left standing (never dug)`;
}

/** One line: `fill 5x3x5 cobblestone: 75 to place, 0 there already, 0 occupied, 0 skipped, 1 scaffold`. */
export function planLine(plan: Plan): string {
  const verb = plan.spec.kind === 'clear' ? 'to dig' : plan.spec.kind === 'replace' ? 'to replace' : 'to place';
  const parts = [`${plan.work} ${verb}`];
  if (plan.already) parts.push(`${plan.already} ${plan.spec.kind === 'clear' ? 'empty' : 'there'} already`);
  if (plan.occupied) parts.push(`${plan.occupied} occupied (left${plan.higher ? `; ${plan.higher} with more layers than the file` : ''})`);
  if (plan.skipped.length) parts.push(`${plan.skipped.length} skipped (${[...new Set(plan.skipped.map((s) => s.reason))].join(', ')})`);
  if (plan.spared?.length) parts.push(sparedText(plan.spared)); // Track RF35
  if (plan.refused?.length) parts.push(refusedLine(plan.refused));
  if (plan.scaffolds) parts.push(`${plan.scaffolds} scaffold${plan.scaffolds === 1 ? '' : 's'}`);
  return `${plan.spec.label}: ${parts.join(', ')}`;
}
