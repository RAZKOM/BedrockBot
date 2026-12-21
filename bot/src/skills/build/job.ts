// Track B3 (decision 0128, docs/build.md "Size"): a build larger than one plan. The cells are cut into sections of at
// most SECTION_CELLS (4096): place kinds in bands of whole layers from the bottom up (a layer larger than a section in
// even strips across its longer side, the farthest from the bot first), the blocks that go last in any build (power sources,
// doors, beds, tall plants: decision 0124) in sections of their own at the end; clear and replace in slabs of whole
// layers from the top down. Each section is planned when the one before it is done (on the world as it is then, so a
// section stands on what the last one built), in the planner worker when there is one (worker.ts), and run by a
// BuildRunner of its own; only the running section's plan is kept. A cell a section skipped gets one more try in a
// sweep at the end, and states that depend on the neighbours (a fence beside the next section) are read again then.
//
// The job runs as the build process's work (tasks/process/build.ts). Out of a block on the ground, or at a section's
// start short of a block it needs, it ends `restock` with the runner kept: the controller (chat/commands-build.ts) runs
// a fetch round for the next stretch (what fits in the inventory) and starts the job again, which walks back and goes
// on at the same step. Progress (progress.ts) is marked as cells are done.
import { silentLogger, type Logger } from '../../log.ts';
import { THROWAWAY_BLOCKS } from '../survival/keeper.ts';
import { cellFill, planDrain, PlanError, type Plan, type PlanOptions, type Skip } from './plan.ts';
import { cleanerWork, TIME_KINDS, type BuildRunner, type BuildWork, type NoWayWalks, type RunnerEnd, type RunnerHooks, type RunnerStats } from './runner.ts';
import { isLiquid, keptStair, type Area, type BlockLike, type BlockReader, type KeptStair } from './sim.ts';
import { hung } from './hang.ts';
import { itemsLeft, itemsUsed, layerFill, layerText, ownBlock, placementOf, resolveBlocks, sameBlock, slabShort, statesMatch, stateDiff, type Placement } from './states.ts';
import { melts, meltsAt, MELT_LIGHT, MELT_ROUNDS } from './melt.ts';
import { bucketsFor } from './water.ts';
import { drainCells, DRAIN_MAX } from './drain.ts';
import type { BuildProgress } from './progress.ts';
import { add, blockId, isAirName, key, SECTION_CELLS, type BuildBlock, type BuildSpec, type Cell } from './types.ts';
import { plural } from '../../core/style.ts';
import { columnsOf, Keeper, keepRuleOf, STEP_DROP, type DownWay } from './descent.ts'; // Track B22
import { walkwayKind } from './walkway.ts'; // Track B28
import type { BuildFoodStep } from './food.ts'; // decision 0154 addendum
import { pixelRight, stableNote } from './mapart.ts'; // Track B31


/** A section's area around its cells, sideways (the stands' room). */
export const SECTION_SIDE = 6;
/** A section's area below the build's lowest cell and above its own highest. */
export const SECTION_BELOW = 4;
export const SECTION_ABOVE = 4;
/** After a fetch round the bot walks back near the next stand when it is farther than this. */
export const BACK_FAR = 16;
/** Track B13: farther than this from the build's box (sideways) nothing is planned or run: the bot comes back first, or the job stops. */
export const AWAY_MAX = 48;
/** Track B13: plans made again from different cells with no work done between, at most (BuildJob.mayPlanAgain). */
export const AGAIN_CELLS = 3;
/** Track B20 (decision 0149): walks to the stands of cells a section's plan could not reach, at most, before it runs. */
export const WALK_IN_TRIES = 3;
/** Track B22 (decision 0160): a map art's pixel check rounds at most (find and fix, then the count), and how far over the art it looks. */
export const PIXEL_ROUNDS = 2;
export const PIXEL_ABOVE = 64;
/**
 * Track B30 (decision 0160 addendum): the end check's rounds at most (every round but the last places what it found
 * gone; the last one's counts are the end line's). The pixel check is part of it: the same rounds.
 */
export const END_ROUNDS = PIXEL_ROUNDS;
/** Track B30: how near the end check walks to a part of the build not loaded (its chunks load well inside this). */
export const END_NEAR = 16;

/** Track B30: one part of the build the end check reads (BuildJob.endCheck): its cells, and a map art's column tops. */
interface EndPart {
  cells: { block: BuildBlock; placement: Placement }[];
  tops: BuildBlock[];
}

/**
 * Track B30: what the end check read of one part, or of the whole build (kept across the job's pauses and the check's
 * rounds: a round reads again only the parts the sections since changed, or could not read).
 */
interface EndRound {
  read: number;
  other: number;
  unread: number;
  checked: number;
  pxUnread: number;
  gone: Map<string, BuildBlock>;
  wrong: Map<string, BuildBlock>;
  above: Cell[];
  /** Track B33: the cells read holding another block (counted done or not), with the block. */
  others: Map<string, HeldCell>;
}
const endRead0 = (): EndRound => ({ read: 0, other: 0, unread: 0, checked: 0, pxUnread: 0, gone: new Map(), wrong: new Map(), above: [], others: new Map() });

/** Track B33: a cell of the build holding another block (left as it is), with that block's name. */
export interface HeldCell {
  pos: Cell;
  name: string;
}

/** Track B33: how many cells a held list's line names before `+N more`. */
export const HELD_SHOWN = 3;

/**
 * Track B33 (decision 0160 addendum 4): `3 cells hold another block (left as they are): 1 64 2 stone, ...` (the first
 * HELD_SHOWN, then `+N more`); `all`: every one (`!build more`); `n`: how many there are when `held` lists only some.
 * Empty for none.
 */
export function heldLine(held: readonly HeldCell[], o: { all?: boolean; n?: number } = {}): string {
  const n = Math.max(o.n ?? 0, held.length);
  if (!n) return '';
  const shown = o.all ? held : held.slice(0, HELD_SHOWN);
  const more = n > shown.length ? `, +${n - shown.length} more` : '';
  return `${n} cell${n === 1 ? ' holds' : 's hold'} another block (left as ${n === 1 ? 'it is' : 'they are'}): ${shown.map((h) => `${h.pos.x} ${h.pos.y} ${h.pos.z} ${h.name}`).join(', ')}${more}`;
}

/**
 * Track B33: of `cells` (the build's cells a plan found holding another block), those that still do in `world`: not
 * air, not a liquid, not their own block (a layered cell with more layers than the file is another block).
 */
export function heldNow(world: BlockReader, places: readonly BuildBlock[], cells: readonly Cell[]): HeldCell[] {
  if (!cells.length) return [];
  const want = new Set(cells.map(key));
  const out: HeldCell[] = [];
  for (const { block, placement: pl } of resolveBlocks(places.filter((p) => want.has(key(p.pos)))).cells) {
    const w = world.blockAt(block.pos);
    if (!w || w.name === 'unknown' || isAirName(w.name) || w.boxes.length === 0) continue;
    const lf = layerFill(pl, w);
    if (lf ? lf.fill !== 'high' : sameBlock(pl.name, w.name) || sameBlock(pl.placed, w.name)) continue;
    out.push({ pos: block.pos, name: blockId(w.name) });
  }
  return out;
}
/** Track B30: the part (TILE_SIDE x TILE_SIDE columns) a cell is in. */
const partOf = (c: { x: number; z: number }): string => `${Math.floor(c.x / TILE_SIDE)},${Math.floor(c.z / TILE_SIDE)}`;

/** Track B32: the end check's parts a box's columns lie in. */
function partsOver(b: { min: Cell; max: Cell }): Set<string> {
  const out = new Set<string>();
  for (let x = Math.floor(b.min.x / TILE_SIDE); x <= Math.floor(b.max.x / TILE_SIDE); x++) for (let z = Math.floor(b.min.z / TILE_SIDE); z <= Math.floor(b.max.z / TILE_SIDE); z++) out.add(`${x},${z}`);
  return out;
}
/**
 * Track B22: a job's eta only after this many cells (or a tenth of the build, less) and this much active time since it
 * started or resumed.
 */
export const ETA_MIN_CELLS = 200;
export const ETA_MIN_MS = 60_000;
/** Track B10: [again] sections a job makes for cells dug to get out (one after each section that dug some), at most. */
export const UNDONE_ROUNDS = 4;
/**
 * Track B11 (decision 0136): an [again] (or sweep) section that placed something plans its own skips once more, this many
 * deep at most: a floor cell placed in one lets the cells that stand on it go in the next (bottom up).
 */
export const AGAIN_ROUNDS = 3;
/**
 * Track B27: a fetch round's scaffold blocks cover the blocks this many sections after the running one leave standing
 * (decision 0160's kept columns: used up, never dug back), at this job's mean so far, up to KEPT_AHEAD_MAX.
 */
export const KEPT_AHEAD_SECTIONS = 2;
export const KEPT_AHEAD_MAX = 128;

/**
 * Track B29: the room a fetch round leaves beside its asks (BuildJob.roundNeed's `room`). After the take the free slots
 * are at least `margin`, and at least one for each kind the next sections need that is not carried enough to finish
 * them, plus `keepFree` (the slot a take keeps): when such a kind runs out, its round has a slot to bring it into.
 */
export interface RoundRoom {
  /** Free slots a round leaves at least (the controller's SLOT_MARGIN: the pickups, a tool, food). */
  margin: number;
  /** Slots a take keeps free (bill.ts HOME_TAKE_FREE). */
  keepFree: number;
}

/**
 * Track B29: a fetch round's asks (BuildJob.roundNeed): the blocks and the scaffold, the kind the scaffold is asked under
 * and the throwaway kinds whose carried blocks are no scaffold (only when not cobblestone and none), what the room rule
 * left out.
 */
export type RoundAsk = Pick<Plan, 'materials' | 'scaffoldPeak'> & { left?: RoundLeft; scaffoldKind?: string; scaffoldOff?: string[] };

/** Track B29: what the rule of RoundRoom kept out of a round (BuildJob.roundNeed with `room`). */
export interface RoundLeft {
  /** The free slots the asks leave (the scaffold's stacks taken off): the margin, or one a kind of `open` and the take's. */
  free: number;
  /** The kinds the next sections need that the round leaves not carried enough (each has a slot for when it runs out). */
  open: string[];
  /** What the asks would hold more with the inventory filled to the margin, by item, the scaffold blocks under `scaffold`. */
  out: Record<string, number>;
  scaffold: number;
}

/** Track B29: the largest x in [lo, hi] with `ok(x)` for `ok` true up to some x and false after it; lo - 1 when none. */
function largest(lo: number, hi: number, ok: (x: number) => boolean): number {
  if (hi < lo || !ok(lo)) return lo - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ok(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface JobSection {
  spec: BuildSpec;
  area: Area;
  /** Target cells. */
  cells: number;
  /** Items its blocks are placed with (a double slab two). */
  items: Map<string, number>;
  /** The last sections: power sources, doors, beds, tall plants (decision 0124), or the sweep. */
  late?: boolean;
  sweep?: boolean;
  /** Track B9: the cells the section before skipped as it ran, tried once more before the next section is planned. */
  again?: boolean;
  /** Track B11: [again] sections before this one in a chain (an [again] that placed something tries its skips again). */
  depth?: number;
  /** Track B11: what runners of this section did before it was planned again from where the bot stood (cut off). */
  before?: number;
  /** Scaffold blocks a stopped run left (a restart): dug first, not the build's work. */
  cleanup?: boolean;
  /** Track B14: a section of the build's own water (poured last; the drain goes before it). */
  water?: boolean;
  /** Track B19 (decision 0148): the liquid cells the file leaves empty, drained (drain.ts): no work of the build's. */
  drain?: Cell[];
  /** Track B19: snow that melted, topped up: not counted as placed twice (nor in the total). */
  redo?: boolean;
  /**
   * Track B19: cells placed before and found gone since (a blast, a player): taken off the placed count when found,
   * placed again by this section (counted again as they go in; not in the total twice).
   */
  undone?: boolean;
  /**
   * Track B30: an [again] section of the cells a section in no total skipped (the sweep's, a cleanup's): their cells are
   * counted where they first were (a section's plan skips are in its work), so it is in no total either.
   */
  uncounted?: boolean;
  /** Track B22: its cells holding their block when the job began, unmarked (out of `cells`: not the build's work). */
  there?: number;
  /** Once planned: its work steps; run: its runner's end. */
  work?: number;
  ran?: boolean;
}

export interface JobDeps {
  world: BlockReader;
  position(): Cell | undefined;
  /** Plan one section (the worker, or planBuildAsync). */
  plan(spec: BuildSpec, o: PlanOptions): Promise<Plan>;
  /** A runner for a section's plan with the job's hooks. */
  runner(plan: Plan, hooks: RunnerHooks): BuildRunner;
  /** The options every section is planned with (scaffold, maxColumn, shapeOf, safeEdge). */
  options: Omit<PlanOptions, 'start' | 'area' | 'skip'>;
  /** A fetch round may bring these (the controller: `fetch` was given and the bill can get them). */
  canFetch?(items: readonly string[]): boolean;
  /** Of an item, how many the build may use now (loose beyond the reserve, and in the carried boxes). */
  have?(item: string): number;
  /** Track B21: the loose items in the home chests by kind (a round takes the sections ahead's kinds of these). */
  homeLoose?(): ReadonlyMap<string, number>;
  /**
   * Track B32: of `n` of an item, how many a round can have without a gather: carried, boxed, loose in the home chests
   * and made from those (a round tops the kinds it brings up with the rest of the build's need of them: roundSame).
   */
  stocked?: ((item: string, n: number) => number) | undefined;
  /** Throwaway blocks that can go into scaffolds now (beyond the reserve). */
  scaffoldHave?(): number;
  /** Walk near a cell (after a fetch round; Track B20: `r` how near, default the host's). */
  approach?(c: Cell, o?: { r?: number; why?: string }): Promise<boolean>;
  /**
   * Track B4 (decision 0129): the shulker boxes a stop, a death or a restart left in the world (the progress file's),
   * walked to and picked up before anything is built; `cancelled` is the job's pause.
   */
  boxesFirst?(cancelled: () => boolean): Promise<void>;
  /** Track B4: cancel the running skill (a pause while no runner runs: the walk to a box). */
  cancel?(): void;
  progress?: BuildProgress;
  /** Track RF32: a kept stair's step held from other walks and digs, or let go (RunnerDeps.stairAt). */
  stairAt?(c: Cell, held: boolean): void;
  /**
   * Track B22 (decision 0160): `buildScaffoldKeep` (map: a map art's hidden scaffold stays; on: any build's; off), and
   * whether the bot can make a water drop now (a water bucket carried: a kept column may stand higher than a step).
   */
  keepMode?(): 'map' | 'on' | 'off';
  waterReady?(): boolean;
  /** Track B28 (decision 0169): the `buildWalkways` setting: the build's own blocks at height are stands (walkway.ts). */
  walkways?(): boolean;
  /**
   * Track B22: before a walk the build starts, the bot up on the build with no walk down gets down (descent.ts comeDown:
   * a water drop, else digging under its feet when that is sure or `force`d after a walk found no way).
   */
  comeDown?(o: { onBuild: (c: Cell) => boolean; force?: boolean; digFirst?: boolean; cancelled: () => boolean }): Promise<{ way: DownWay; why?: string }>;
  /** decision 0154 addendum: the build's food step between two steps (the controller: food.ts buildFoodStep). */
  food?(): BuildFoodStep | undefined;
  log?: Logger;
}

/** What a resume found: the cells done before, and the ones changed since. */
export interface Survey {
  done: number;
  /** Done but air now (placed again; for a clear: dug and something is there now: left). */
  air: number;
  /**
   * Done but another block now (left as it is, reported). Track B33 (decision 0160 addendum 4): a place build's are
   * unmarked (in the total, never counted placed: the job's plan finds them occupied and its end check reads them).
   */
  other: number;
  /**
   * Track B33: cells not marked done holding another block (a run before found them occupied, left as they are): not
   * done, said by the resume line. A map art's pixel the plan builds as another block that holds the file's is none.
   */
  held?: number;
  /**
   * A few cells of each kind of change, with what is there now. Track B19 (decision 0148): with the kind they are an
   * example of (`air`, `low`, `other`): the line gives each count its own (`1 another block (left): x y z air` named an
   * air cell placed again as the other block).
   */
  examples: { pos: Cell; name: string; kind?: 'air' | 'low' | 'other' | 'held' }[];
  /** Scaffold blocks the run before left out (still there): dug first. */
  leftovers: number;
  /** Track B9: cells not marked done that hold their block already (a placement a stop interrupted): marked, in `done`. */
  found: number;
  /**
   * Track B17 (decision 0146): layered cells marked done that hold their block with fewer than the file now (snow that
   * melted part way): topped up (unmarked), never `another block`. A higher count stays `other` (its example says so).
   */
  low?: number;
  /**
   * Track B15 (decision 0144): cells marked done whose block is not known (their chunk or section not received yet):
   * kept done, in `done`, never read as air (a resume right after a restart placed 256 cells of one chunk again). Track
   * B30: the end check reads them before the build says done (BuildJob.endCheck).
   */
  unknown?: number;
  /**
   * Track B30: the build's cells as the progress counts them (a place build: every cell of its spec), the resume's `of
   * N`; and the marked cells that are no cell of the build now (unmarked, never counted done: `118934 of 118730 done`).
   */
  cells?: number;
  stale?: number;
  /**
   * Track B31 (decision 0160 addendum 2): a map art's pixels marked done that hold the file's block (or what the game
   * made of it: grass for dirt) where the plan builds another of the same map colour (coarse_dirt): kept done, in `done`,
   * dug and placed again by the end check's pixel rounds. By the file's block.
   */
  remade?: number;
  remadeBy?: Record<string, number>;
}

/** Track B30: a plan's steps as a string (two plans of the same steps compare equal). */
export function planSig(p: Plan): string {
  return p.steps.map((st) => `${st.op}:${'pos' in st ? key(st.pos) : ''}:${'base' in st ? `${key(st.base)}+${st.height}` : ''}:${'stand' in st && st.stand ? key(st.stand) : ''}`).join('|');
}

const emptyStats = (): RunnerStats => ({ placed: 0, dug: 0, replaced: 0, scaffoldsPlaced: 0, scaffoldsRemoved: 0, skipped: [], processed: 0, activeMs: 0, retries: 0, walks: 0, time: Object.fromEntries(TIME_KINDS.map((k) => [k, 0])) as RunnerStats['time'] });

function addStats(a: RunnerStats, b: RunnerStats, skipped = true): void {
  a.placed += b.placed;
  a.dug += b.dug;
  a.replaced += b.replaced;
  a.scaffoldsPlaced += b.scaffoldsPlaced;
  a.scaffoldsRemoved += b.scaffoldsRemoved;
  if (skipped) a.skipped.push(...b.skipped);
  a.processed += b.processed;
  a.activeMs += b.activeMs;
  a.retries += b.retries;
  a.walks += b.walks;
  for (const k of TIME_KINDS) a.time[k] += b.time[k];
  for (const k of ['refilled', 'refills', 'stowed', 'verified', 'redone', 'escapes', 'undone', 'waited', 'climbs', 'proved', 'poured', 'bucketFills', 'waterTrips', 'toppedUp', 'scaffoldsKept', 'waterDrops', 'centred', 'asides', 'pitOuts', 'pitColumns', 'pitRetries', 'stairDug', 'stairFilled', 'dropsLeft', 'stairLost', 'shaftPillars', 'shaftLadders', 'shaftLeft', 'fallenWalks', 'idleColumns', 'boundedFails', 'shutStands', 'detourClimbs', 'stuckStops', 'columns', 'walkways', 'walkwaySteps', 'walkwayDowns', 'walkwayOffs', 'walkwayOffWater', 'walkwayFails', 'walkwayMs'] as const) if (b[k]) a[k] = (a[k] ?? 0) + b[k];
  if (b.wrong?.length) (a.wrong ??= []).push(...b.wrong);
  // (Track RF56: the last section's: one that climbed out of a pit an earlier one was shut in clears it)
  if (b.shutIn) a.shutIn = b.shutIn;
  else delete a.shutIn;
}

/**
 * What a section's runner did that is the build's work: a left scaffold's digs are not (Track B3), nor a drain's blocks
 * (Track B19: they are scaffold steps, placed and dug), nor the second placing of a cell placed before (a redo: undone
 * since placed, or melted): it counted once already.
 */
function workOf(sec: JobSection | undefined, st: RunnerStats): RunnerStats {
  if (sec?.cleanup) return { ...st, dug: 0, processed: 0, skipped: [] };
  if (sec?.drain) return { ...st, placed: 0, processed: 0, skipped: [] };
  if (sec?.redo) return { ...st, placed: 0 };
  return st;
}

/** Track B22: a skip of a scaffold column's own step (its pillar or its descend), not of a cell of the build. */
const columnStep = (reason: string): boolean => reason.startsWith('descend') || reason.startsWith('pillar');

/** Track B19 (decision 0148): at the build's end the done cells are read again for ones gone, this many rounds at most. */
export const UNDONE_END_ROUNDS = 2;

const boxOf = (cells: Iterable<Cell>): { min: Cell; max: Cell } | undefined => {
  let min: Cell | undefined;
  let max: Cell | undefined;
  for (const c of cells) {
    if (!min || !max) {
      min = { ...c };
      max = { ...c };
      continue;
    }
    min = { x: Math.min(min.x, c.x), y: Math.min(min.y, c.y), z: Math.min(min.z, c.z) };
    max = { x: Math.max(max.x, c.x), y: Math.max(max.y, c.y), z: Math.max(max.z, c.z) };
  }
  return min && max ? { min, max } : undefined;
};

const hd = (a: Cell, b: Cell) => Math.hypot(a.x - b.x, a.z - b.z);

/** Track B11: an item no carried box takes (a shulker box does not go into a shulker box). */
const unboxable = (item: string): boolean => item.endsWith('shulker_box');

/** The area a section's stands are looked for in: its columns and SECTION_SIDE round them, from the build's floor up. */
function sectionArea(box: { min: Cell; max: Cell }, floorY: number): Area {
  return { min: { x: box.min.x - SECTION_SIDE, y: Math.min(floorY, box.min.y) - SECTION_BELOW, z: box.min.z - SECTION_SIDE }, max: { x: box.max.x + SECTION_SIDE, y: box.max.y + SECTION_ABOVE, z: box.max.z + SECTION_SIDE } };
}

/**
 * Track B11 (decision 0136): the area of a section whose cells lie inside the build (the cells a section skipped, the
 * sweep, the last blocks, a scaffold block left): the whole build's, when that is not too many cells. The planner takes
 * every stand on its area's side faces as reachable from outside (docs/build.md "Order rules"); with an area cut close
 * round a few cells on a roof those faces were on the roof itself, the plan stood there, and every walk was
 * `unreachable` (71 cells of a house's roof, half a minute each).
 */
export const WHOLE_AREA_MAX = 2_000_000;

function insideArea(cells: { min: Cell; max: Cell }, whole: { min: Cell; max: Cell } | undefined, floorY: number): Area {
  const own = sectionArea(cells, floorY);
  if (!whole) return own;
  const a = sectionArea(whole, Math.min(floorY, whole.min.y));
  const vol = (a.max.x - a.min.x + 1) * (a.max.y - a.min.y + 1) * (a.max.z - a.min.z + 1);
  if (vol > WHOLE_AREA_MAX) return own;
  return { min: { x: Math.min(a.min.x, own.min.x), y: Math.min(a.min.y, own.min.y), z: Math.min(a.min.z, own.min.z) }, max: { x: Math.max(a.max.x, own.max.x), y: Math.max(a.max.y, own.max.y), z: Math.max(a.max.z, own.max.z) } };
}

/**
 * The items cells use up (Track B14, decision 0140: states.ts itemsUsed: a cake and its candle), and for their water
 * the buckets it asks for (water.ts bucketsFor: kept, so not one a cell).
 */
function itemsOf(cells: readonly { block?: BuildBlock; placement: Placement }[]): Map<string, number> {
  const m = new Map<string, number>();
  const water: Cell[] = [];
  for (const c of cells) {
    for (const [item, n] of itemsUsed(c.placement)) m.set(item, (m.get(item) ?? 0) + n);
    if (c.placement.water && c.block) water.push(c.block.pos);
  }
  if (water.length) m.set('bucket', (m.get('bucket') ?? 0) + bucketsFor(water));
  return m;
}

/**
 * A layer larger than a section in strips across its longer side, as few as hold `max` cells each and of even width,
 * the farthest strip from `from` first (a strip still over `max`, a layer with gaps, is cut in parts).
 */
function strips<T extends { pos: Cell }>(cells: readonly T[], from: Cell, max: number): T[][] {
  const b = boxOf(cells.map((c) => c.pos));
  if (!b) return [];
  const alongX = b.max.x - b.min.x >= b.max.z - b.min.z;
  const len = alongX ? b.max.x - b.min.x + 1 : b.max.z - b.min.z + 1;
  const n = Math.min(len, Math.ceil(cells.length / max));
  const width = Math.ceil(len / n);
  const by = new Map<number, T[]>();
  for (const c of cells) {
    const k = Math.floor((alongX ? c.pos.x - b.min.x : c.pos.z - b.min.z) / width);
    let l = by.get(k);
    if (!l) by.set(k, (l = []));
    l.push(c);
  }
  const centre = (l: T[]) => ({ x: l.reduce((a, c) => a + c.pos.x, 0) / l.length, y: 0, z: l.reduce((a, c) => a + c.pos.z, 0) / l.length });
  const out: T[][] = [];
  for (const l of [...by.values()].sort((p, q) => hd(centre(q), from) - hd(centre(p), from))) for (let i = 0; i < l.length; i += max) out.push(l.slice(i, i + max));
  return out;
}

/** Track B7 (decision 0132): a sparse build's sections are tiles of this many columns a side, every height. */
export const TILE_SIDE = 32;

/**
 * Track B7: a build is sparse when its footprint is wider than a section and it has at most 2 cells a column on average
 * (a map art: one block a column over 256 x 257, at 145 heights). Bands of whole layers would spread every section over
 * the whole footprint: each planned over all of it (minutes a section) and walked end to end layer after layer. A build
 * of at most SPARSE_LOW layers (a floor) keeps its strips.
 */
export function sparseBuild(cells: number, box: { min: Cell; max: Cell }): boolean {
  const cols = (box.max.x - box.min.x + 1) * (box.max.z - box.min.z + 1);
  return cols > SECTION_CELLS && box.max.y - box.min.y + 1 > SPARSE_LOW && cells <= 2 * cols;
}

/** Track B7: a build this low is not sparse (a floor's strips are planned from the ground as before). */
export const SPARSE_LOW = 3;

/**
 * Track B7: cells in tiles of TILE_SIDE x TILE_SIDE columns, every height, the tiles in rows back and forth from the
 * corner of the box nearest `from` (the next tile is beside the last); a tile over `max` cells in bands of layers.
 */
export function tiles<T extends { pos: Cell }>(cells: readonly T[], box: { min: Cell; max: Cell }, from: Cell, max: number, side = TILE_SIDE): T[][] {
  const nx = Math.ceil((box.max.x - box.min.x + 1) / side);
  const nz = Math.ceil((box.max.z - box.min.z + 1) / side);
  const by = new Map<number, T[]>();
  for (const c of cells) {
    const k = Math.floor((c.pos.z - box.min.z) / side) * nx + Math.floor((c.pos.x - box.min.x) / side);
    let l = by.get(k);
    if (!l) by.set(k, (l = []));
    l.push(c);
  }
  const revX = Math.abs(from.x - box.max.x) < Math.abs(from.x - box.min.x);
  const revZ = Math.abs(from.z - box.max.z) < Math.abs(from.z - box.min.z);
  const out: T[][] = [];
  for (let r = 0; r < nz; r++) {
    const tz = revZ ? nz - 1 - r : r;
    for (let q = 0; q < nx; q++) {
      const tx = (r % 2 === 0) !== revX ? q : nx - 1 - q;
      const l = by.get(tz * nx + tx);
      if (!l?.length) continue;
      l.sort((a, b) => a.pos.y - b.pos.y);
      for (let i = 0; i < l.length; i += max) out.push(l.slice(i, i + max));
    }
  }
  return out;
}

export interface Sectioned {
  sections: JobSection[];
  /** Refused blocks (a file build lists them and builds the rest). */
  refused: { pos: Cell; name: string; reason: string }[];
  /** The targets' box. */
  box: { min: Cell; max: Cell };
  /** Target cells (the refused ones not counted). */
  cells: number;
  /** Items in all. */
  materials: Record<string, number>;
  /** Track B14: the cells of water sources (the buckets they ask for depend on which are left: bucketsFor). */
  water?: Cell[];
}

/**
 * A place build in sections (the file comment). Throws PlanError as planBuild does: a typed build with a refused block.
 * `max` = cells a section (tests use small ones).
 */
export function placeSections(spec: BuildSpec, start: Cell, max = SECTION_CELLS): Sectioned {
  const seen = new Set<string>();
  const unique: BuildBlock[] = [];
  for (const b of spec.places) {
    const k = key(b.pos);
    if (seen.has(k)) continue;
    seen.add(k);
    unique.push(b);
  }
  seen.clear();
  const byKey = new Map(unique.map((b) => [key(b.pos), b] as const));
  const resolved = resolveBlocks(unique);
  if (resolved.refused.length && spec.kind !== 'file') {
    const r = resolved.refused[0]!;
    throw new PlanError(`${blockId(r.block.name)}: ${r.reason}`);
  }
  const refused = [...resolved.refused.map((r) => ({ pos: r.block.pos, name: blockId(r.block.name), reason: r.reason })), ...(spec.refused ?? [])]; // Track B6: `skip missing`
  const box = boxOf(unique.map((b) => b.pos)) ?? { min: { ...start }, max: { ...start } };
  const floorY = box.min.y;
  const sections: JobSection[] = [];
  const materials: Record<string, number> = {};
  for (const [k, v] of itemsOf(resolved.cells)) materials[k] = v;
  type R = (typeof resolved.cells)[number];
  const late: R[] = [];
  const normal: R[] = [];
  // Track B14 (decision 0140): the water in sections of its own after every other one (it is poured last), and the
  // vines that hang under a vine with the cells that wait for them among the late blocks (hang.ts hung)
  const water: R[] = [];
  const hg = hung(unique, resolved);
  // (and the coral fans: a rug of them covers a floor like a carpet but has no box, so no scaffold column stands on one:
  // a platform on a roof over such a room had no base under it. Placed after the walls and the roof, the floor is free.)
  const hangs = (c: R): boolean => hg.temp.has(key(c.block.pos)) || hg.after.has(key(c.block.pos)) || c.placement.family === 'coral fan';
  // (Track B17, decision 0146: and snow layers, which melt by a light: placed in the last stretch, checked before `done`)
  for (const c of resolved.cells) (c.placement.water ? water : c.placement.source || c.placement.extra.length > 0 || c.placement.hinge !== undefined || hangs(c) || melts(c.placement) ? late : normal).push(c);
  const waterCells = water.map((c) => c.block.pos);
  const pushWater = (): void => {
    for (let i = 0; i < water.length; i += max) push(water.slice(i, i + max), true, true);
  };
  // a section's blocks: its main cells and their second cells (resolved again in its plan)
  const blocksOf = (cs: readonly R[]): BuildBlock[] => {
    const out: BuildBlock[] = [];
    for (const c of cs) {
      out.push(c.block);
      for (const e of c.placement.extra) {
        const b = byKey.get(key({ x: c.block.pos.x + e.offset.x, y: c.block.pos.y + e.offset.y, z: c.block.pos.z + e.offset.z }));
        if (b) out.push(b);
      }
    }
    return out;
  };
  const push = (cs: R[], isLate: boolean, isWater = false) => {
    if (!cs.length) return;
    const n = sections.length + 1;
    const b = boxOf(cs.map((c) => c.block.pos))!;
    sections.push({ spec: { kind: spec.kind, label: `${spec.label} [${n}]`, places: blocksOf(cs) }, area: isLate ? insideArea(b, box, floorY) : sectionArea(b, floorY), cells: cs.length, items: itemsOf(cs), ...(isLate ? { late: true } : {}), ...(isWater ? { water: true } : {}) });
  };
  // Track B7: a sparse build in tiles of whole columns (sparseBuild)
  if (sparseBuild(resolved.cells.length, box)) {
    for (const t of tiles(
      normal.map((c) => ({ pos: c.block.pos, c })),
      box,
      start,
      max,
    ))
      push(
        t.map((x) => x.c),
        false,
      );
    const lateSorted = [...late].sort((a, b) => a.block.pos.y - b.block.pos.y);
    for (let i = 0; i < lateSorted.length; i += max) push(lateSorted.slice(i, i + max), true);
    pushWater();
    return { sections, refused, box, cells: resolved.cells.length, materials, water: waterCells };
  }
  // bands of whole layers, bottom up
  const layers = new Map<number, R[]>();
  for (const c of normal) {
    let l = layers.get(c.block.pos.y);
    if (!l) layers.set(c.block.pos.y, (l = []));
    l.push(c);
  }
  let band: R[] = [];
  for (const y of [...layers.keys()].sort((a, b) => a - b)) {
    const layer = layers.get(y)!;
    if (band.length && band.length + layer.length > max) {
      push(band, false);
      band = [];
    }
    if (layer.length > max) {
      for (const t of strips(
        layer.map((c) => ({ pos: c.block.pos, c })),
        start,
        max,
      ))
        push(
          t.map((x) => x.c),
          false,
        );
      continue;
    }
    band.push(...layer);
  }
  push(band, false);
  // the last blocks, bottom up in sections of their own (a door and its upper half stay together)
  const lateSorted = [...late].sort((a, b) => a.block.pos.y - b.block.pos.y);
  for (let i = 0; i < lateSorted.length; i += max) push(lateSorted.slice(i, i + max), true);
  pushWater();
  return { sections, refused, box, cells: resolved.cells.length, materials, water: waterCells };
}

/** A clear or replace box in slabs of whole layers from the top (a layer larger than a section in tiles). */
export function boxSections(spec: BuildSpec, max = SECTION_CELLS): Sectioned {
  const b = spec.box;
  if (!b) throw new PlanError(`${spec.kind} needs a box`);
  const sx = b.max.x - b.min.x + 1;
  const sz = b.max.z - b.min.z + 1;
  const sy = b.max.y - b.min.y + 1;
  const sections: JobSection[] = [];
  // decision 0170: a clear of listed cells (a design's dig-out) counts those in each section, and a section with none is none
  const inBox = (c: Cell, min: Cell, max2: Cell): boolean => c.x >= min.x && c.x <= max2.x && c.y >= min.y && c.y <= max2.y && c.z >= min.z && c.z <= max2.z;
  const add = (min: Cell, max2: Cell) => {
    const n = sections.length + 1;
    const cells = spec.digs ? spec.digs.filter((c) => inBox(c, min, max2)).length : (max2.x - min.x + 1) * (max2.y - min.y + 1) * (max2.z - min.z + 1);
    if (spec.digs && cells === 0) return;
    const items = new Map<string, number>();
    if (spec.replace) items.set(spec.replace.to, cells);
    sections.push({ spec: { ...spec, label: `${spec.label} [${n}]`, places: [], box: { min, max: max2 } }, area: sectionArea({ min, max: max2 }, b.min.y), cells, items });
  };
  const layer = sx * sz;
  if (layer <= max) {
    const h = Math.max(1, Math.floor(max / layer));
    for (let top = b.max.y; top >= b.min.y; top -= h) add({ x: b.min.x, y: Math.max(b.min.y, top - h + 1), z: b.min.z }, { x: b.max.x, y: top, z: b.max.z });
  } else {
    // strips across the longer side, as few as hold `max` cells each (a strip one wide still over it: in parts)
    const alongX = sx >= sz;
    const len = alongX ? sx : sz;
    const across = alongX ? sz : sx;
    let n = Math.ceil(layer / max);
    while (n < len && Math.ceil(len / n) * across > max) n++;
    const w = Math.ceil(len / n);
    const part = Math.max(1, Math.floor(max / w));
    for (let y = b.max.y; y >= b.min.y; y--) {
      for (let a = 0; a < len; a += w) {
        for (let c = 0; c < across; c += part) {
          const a2 = Math.min(len, a + w) - 1;
          const c2 = Math.min(across, c + part) - 1;
          if (alongX) add({ x: b.min.x + a, y, z: b.min.z + c }, { x: b.min.x + a2, y, z: b.min.z + c2 });
          else add({ x: b.min.x + c, y, z: b.min.z + a }, { x: b.min.x + c2, y, z: b.min.z + a2 });
        }
      }
    }
  }
  const materials: Record<string, number> = spec.replace ? { [spec.replace.to]: sx * sy * sz } : {};
  return { sections, refused: [], box: { min: { ...b.min }, max: { ...b.max } }, cells: spec.digs ? spec.digs.length : sx * sy * sz, materials };
}

/** Sections for any build kind. */
export function sectionsOf(spec: BuildSpec, start: Cell, max = SECTION_CELLS): Sectioned {
  return spec.kind === 'clear' || spec.kind === 'replace' ? boxSections(spec, max) : placeSections(spec, start, max);
}

/** How many cells a build has (to choose one plan or a job). */
export function buildCells(spec: BuildSpec): number {
  if (spec.kind === 'clear' || spec.kind === 'replace') {
    if (spec.digs) return spec.digs.length; // (decision 0170: a clear of listed cells)
    const b = spec.box;
    return b ? (b.max.x - b.min.x + 1) * (b.max.y - b.min.y + 1) * (b.max.z - b.min.z + 1) : 0;
  }
  return spec.places.length;
}

/** Scaffold blocks out in the world as sections that dig them: a clear of each run of them in a column. */
function cleanupSections(cells: readonly Cell[], label: string, floorY: number, whole?: { min: Cell; max: Cell }): JobSection[] {
  const cols = new Map<string, Cell[]>();
  for (const c of cells) {
    const k = `${c.x},${c.z}`;
    let l = cols.get(k);
    if (!l) cols.set(k, (l = []));
    l.push(c);
  }
  const out: JobSection[] = [];
  for (const l of cols.values()) {
    l.sort((a, b) => a.y - b.y);
    for (let i = 0; i < l.length; ) {
      let j = i;
      while (j + 1 < l.length && l[j + 1]!.y === l[j]!.y + 1) j++;
      const box = { min: { ...l[i]! }, max: { ...l[j]! } };
      out.push({ spec: { kind: 'clear', label: `${label} [scaffold left]`, places: [], box }, area: insideArea(box, whole, Math.min(box.min.y, floorY)), cells: j - i + 1, items: new Map(), cleanup: true });
      i = j + 1;
    }
  }
  return out;
}

/**
 * Track B17 (decision 0146): the end line's note on layered cells: those with more than the file (left), those topped
 * up, and the snow that melted: topped up again, left melted when the rounds ran out, and the cells by a block light
 * over 11 (`; 2 with more layers than the file (left); 3 topped up; snow: 4 melted and topped up, 2 by a light over 11
 * (they melt again)`). Empty when there is nothing to say.
 */
export function layersNote(r: BuildWork): string {
  const parts: string[] = [];
  if (r.plan.higher) parts.push(`${r.plan.higher} with more layers than the file (left)`);
  if (r.stats.toppedUp) parts.push(`${r.stats.toppedUp} topped up`);
  const m = r instanceof BuildJob ? r.melted : undefined;
  if (m && (m.again || m.left || m.lit)) {
    const snow: string[] = [];
    if (m.again) snow.push(`${m.again} melted and topped up`);
    if (m.left) snow.push(`${m.left} melted again (left after ${MELT_ROUNDS} rounds)`);
    if (m.lit) snow.push(`${m.lit} by a block light over ${MELT_LIGHT} (they melt again)`);
    parts.push(`snow: ${snow.join(', ')}`);
  }
  return parts.map((p) => `; ${p}`).join('');
}

/**
 * Track B19 (decision 0148): the end line's note on what changed under the build: the cells undone since placed and
 * placed again (`; 10 cells undone since placed, 10 placed again`), the liquid in the cells the file leaves empty (`;
 * liquid in 6 cells the file leaves empty: 6 drained`, and what was left and why). Empty when there is nothing to say.
 */
export function changedNote(r: BuildWork): string {
  if (!(r instanceof BuildJob)) return '';
  const parts: string[] = [];
  // Track B22 (decision 0160): a map art's end check of its pixels (each column's top block against the file)
  // Track B30 (decision 0160 addendum): what the end check read of the cells counted done: said on a map art (with its
  // pixels), and on any build whose check walked, found another block or could not read a cell (else the log says it)
  const e = r.endRead;
  // (Track B33: the cells holding another block are a part of the end line of their own, with where: commands-build.ts)
  if (e && (r.pixels || e.walks || e.other || e.unread)) parts.push(`end check: ${e.read} cell${e.read === 1 ? '' : 's'} read${e.walks ? ` (${e.walks} walk${e.walks === 1 ? '' : 's'} to parts not loaded)` : ''}${e.unread ? `, ${e.unread} could not be read (not loaded)` : ''}`);
  const px = r.pixels;
  // (Track B31: with the pixels of a block the game changes built again as the stable one: `(16 dirt pixels made coarse_dirt)`)
  const made = px?.made?.length ? ` (${px.made.map((m) => `${m.n} ${m.from} pixel${m.n === 1 ? '' : 's'} made ${m.to}`).join(', ')})` : '';
  if (px) parts.push(`map pixels: ${px.checked} checked, ${px.fixed} fixed${made}${px.wrong ? `, ${px.wrong} still wrong` : ''}${px.unread ? `, ${px.unread} could not be read (not loaded)` : ''}`);
  const u = r.undoneCount;
  if (u) parts.push(`${u} cell${u === 1 ? '' : 's'} undone since placed, ${r.placedAgain} placed again${r.goneAgain ? `, ${r.goneAgain} gone again (left after ${UNDONE_END_ROUNDS} rounds)` : ''}`);
  const d = r.drained;
  const all = d.found.length + d.fed + d.big;
  if (all) {
    const left: string[] = [];
    if (d.fed) left.push(`${d.fed} left (it flows in from outside the build)`);
    if (d.big) left.push(`${d.big} left (more than ${DRAIN_MAX} in one body)`);
    if (d.wet) left.push(`${d.wet} left (out of reach, or it came back)`);
    parts.push(`liquid in ${all} cell${all === 1 ? '' : 's'} the file leaves empty: ${d.found.length - d.wet} drained${left.length ? `, ${left.join(', ')}` : ''}`);
  }
  return parts.map((p) => `; ${p}`).join('');
}

export class BuildJob implements BuildWork {
  /** The whole build: its spec, materials, refusals (no steps: each section's plan has them). */
  readonly plan: Plan;
  readonly sections: JobSection[];
  readonly box: { min: Cell; max: Cell };
  private readonly d: JobDeps;
  private readonly log: Logger;
  private index = 0;
  private runner: BuildRunner | undefined;
  /** The sections done: their stats. */
  private readonly agg = emptyStats();
  /** Track B27: the blocks the sections run so far planned to leave standing, and how many sections (keptAhead). */
  private readonly keptSeen = { blocks: 0, sections: 0 };
  /** Done before this job started (a resume). */
  readonly base: number;
  /**
   * Track B22: cells a section's plan found holding their block already (no mark: a placement a stop cut short, a
   * build begun over blocks standing): done for the status, so its total stays the cells of the build.
   */
  found = 0;
  /** Track B19: cells of `base` found gone since (undone since placed): not placed now. */
  private baseGone = 0;
  /**
   * Track B32, Track B33 (decision 0160 addendum 4): cells of the build holding another block, left as they are (a
   * section's plan found them occupied, or the end check found a cell counted done holding one): in the total, never
   * counted placed; the end check reads them, and the end line says those still holding one.
   */
  private readonly held = new Map<string, Cell>();
  private running = false;
  private epoch = 0;
  /** Sections whose start asked for a restock already. */
  private prechecked = -1;
  /** Track B10: cells of the build dug to get out and not placed again yet, and the [again] sections made for them. */
  private readonly undone = new Map<string, Cell>();
  private undoneRounds = 0;
  /** A fetch round ran: walk back first. */
  private back = false;
  /** Cells someone changed since a resumed build did them: left (clear, replace). */
  private readonly left = new Set<string>();
  /** The wrong states with what they should be (read again at the end). */
  private readonly wants = new Map<string, Record<string, unknown>>();
  /** Sections of scaffold blocks a stopped run left (the first sections). */
  private readonly leftovers: JobSection[];
  /** Track B8: the end's scaffold cleanup added (once). */
  private cleaned = false;
  /** The column under the feet at the start came down (run()). */
  private down = false;
  /** The runner of that descend while it runs (paused with the job). */
  private side: BuildRunner | undefined;
  rounds = 0;
  /** decision 0154 addendum: the food rounds run (foodDone). */
  foodRounds = 0;
  planMs = 0;
  /** Steps of the plans in all (stats). */
  steps = 0;

  constructor(spec: BuildSpec, start: Cell, d: JobDeps, o: { max?: number; survey?: Survey; left?: Iterable<Cell>; leftovers?: readonly Cell[] } = {}) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    const s = sectionsOf(spec, start, o.max);
    this.sections = s.sections;
    // Track B43: a clear of a box (not listed cells) in several sections keeps one stair for the whole of it
    if (spec.kind === 'clear' && !spec.digs && s.sections.length > 1) this.clearParts = new Set(s.sections);
    this.allItems = Object.keys(s.materials); // Track B11: every item of the build, the ones placed before a resume too
    // scaffold blocks a stopped run left: their columns dug first (each a clear of its own), the one under the feet by run()
    // (Track B22, decision 0160: not those the build hides, when its keep rule holds: left and forgotten)
    let leftovers = o.leftovers ?? [];
    const mode = d.keepMode?.() ?? 'off';
    if (leftovers.length && mode !== 'off' && (mode !== 'map' || spec.map) && spec.kind !== 'clear' && spec.kind !== 'replace') {
      this.columns = columnsOf(spec);
      const k = (this.keeper = new Keeper({ map: spec.map === true, cols: [...this.columns].map(([c, ys]) => [...c.split(',').map(Number), ...ys]), water: false }));
      const hidden = leftovers.filter((c) => k.may(c));
      if (hidden.length) {
        for (const c of hidden) {
          d.progress?.scaffold(c, false);
          this.keptRun(c, 1);
        }
        leftovers = leftovers.filter((c) => !k.may(c));
        this.keptBefore = hidden.length;
        this.agg.scaffoldsKept = (this.agg.scaffoldsKept ?? 0) + hidden.length;
        this.log.info(`build: ${hidden.length} scaffold block${hidden.length === 1 ? '' : 's'} left by the run before hidden under the build: left`);
      }
    }
    const cleanup = cleanupSections(leftovers, spec.label, s.box.min.y, sparseBuild(s.cells, s.box) ? undefined : s.box);
    this.leftovers = cleanup;
    this.sections.unshift(...cleanup);
    this.box = s.box;
    this.base = o.survey?.done ?? 0;
    for (const r of d.progress?.keptRunsOf() ?? []) this.keptRun({ x: r[0]!, y: r[1]!, z: r[2]! }, r[3]!, false); // Track B22
    for (const c of o.left ?? []) this.left.add(key(c));
    const done = (c: Cell) => d.progress?.has(c) === true;
    if (spec.kind === 'clear' || spec.kind === 'replace') {
      // what there is to dig or replace: read from the world (a section's estimate until it is planned)
      let all = 0;
      for (const sec of this.sections) {
        if (sec.cleanup) continue;
        const b = sec.spec.box!;
        let n = 0;
        for (let y = b.min.y; y <= b.max.y; y++) {
          for (let x = b.min.x; x <= b.max.x; x++) {
            for (let z = b.min.z; z <= b.max.z; z++) {
              const c = { x, y, z };
              const w = d.world.blockAt(c);
              if (!w || done(c)) continue;
              if (spec.kind === 'clear' ? !isAirName(w.name) && w.boxes.length > 0 : blockId(w.name) === spec.replace?.from) n++;
            }
          }
        }
        sec.cells = n;
        if (spec.replace) sec.items = new Map(n ? [[spec.replace.to, n]] : []);
        all += n;
      }
      s.cells = all + this.base;
      if (spec.replace) s.materials = all ? { [spec.replace.to]: all } : {};
    } else {
      const placed: BuildBlock[] = [];
      for (const sec of d.progress ? this.sections : []) {
        if (sec.cleanup) continue;
        const mine = sec.spec.places.filter((p) => done(p.pos));
        sec.cells -= mine.length;
        placed.push(...mine);
      }
      // Track B13 (decision 0138): nor what stands in its cell already with nothing marking it (a build begun again over
      // a house mostly built: its sections count those cells `already`, but the bill before them asked for the whole
      // file and refused: `cannot get 2040 smooth_quartz`)
      const there = BuildJob.inPlace(spec.places.filter((p) => !done(p.pos)), d.world);
      placed.push(...there);
      // Track B22: and not in the sections' cells (the total): a section's plan counts them `already`, and the total fell
      // by them as each section was planned
      if (there.length) {
        const at = new Set(there.map((b) => key(b.pos)));
        for (const sec of this.sections) {
          if (sec.cleanup) continue;
          const n = sec.spec.places.filter((p) => at.has(key(p.pos))).length;
          if (!n) continue;
          sec.cells -= n;
          sec.there = n;
        }
      }
      // Track B34 (decision 0160 addendum 5): nor in the bill or the sections' items, the cells holding another block that
      // the plan leaves as they are (plan.ts cellFill, the plan's own rule; they stay in the sections' cells: the total).
      // A resume of a box with 6 such cells billed `8 cobblestone, 3 oak_planks` for 5 cells that needed 3 and 2, and
      // refused with 4 and 2 carried. (Not a map art's: its pixel rounds dig a wrong top and place it.)
      if (!spec.map) {
        const thereAt = new Set(there.map((b) => key(b.pos)));
        const ours = new Set([...(d.progress?.scaffoldCells() ?? []), ...(o.leftovers ?? [])].map(key));
        placed.push(...BuildJob.leftHeld(spec.places.filter((p) => !done(p.pos) && !thereAt.has(key(p.pos))), d.world, ours));
      }
      // Track B17 (decision 0146): nor in the sections' items (a round before a section is planned asks its items: on a
      // resume it asked again for the cells done before)
      if (placed.length) {
        const there = new Set(placed.map((b) => key(b.pos)));
        for (const sec of this.sections) {
          if (sec.cleanup) continue;
          const mine = sec.spec.places.filter((p) => there.has(key(p.pos)));
          if (!mine.length) continue;
          for (const [k, v] of itemsOf(resolveBlocks(mine).cells)) {
            if (k === 'bucket') continue;
            const n = (sec.items.get(k) ?? 0) - v;
            if (n > 0) sec.items.set(k, n);
            else sec.items.delete(k);
          }
        }
      }
      // Track B7 (decision 0132): what was placed before is not in the bill again (a resume of a map art fed with its
      // exact bill was refused: `cannot get 47 black_wool`, the 56 blocks placed counted as still needed)
      if (placed.length) {
        const m = { ...s.materials };
        for (const [k, v] of itemsOf(resolveBlocks(placed).cells)) {
          if (k === 'bucket') continue; // (Track B14: by the water left, below)
          m[k] = (m[k] ?? 0) - v;
          if (m[k] <= 0) delete m[k];
        }
        // Track B14: the buckets for the water still to pour (two as long as a source of it comes back, none without any)
        if (s.water?.length) {
          const gone = new Set(placed.map((b) => key(b.pos)));
          const left = s.water.filter((c) => !gone.has(key(c)));
          if (left.length) m.bucket = bucketsFor(left);
          else delete m.bucket;
        }
        s.materials = m;
      }
      // Track B17 (decision 0146): nor what a layered cell not done holds already (a snow cell of 4 layers melted to 2
      // lacks 2: the Realm's round asked 4 for each such cell)
      const gone = new Set(placed.map((b) => key(b.pos)));
      const part = BuildJob.partial(spec.places.filter((p) => !done(p.pos) && !gone.has(key(p.pos))), d.world);
      if (part.size) {
        const m = { ...s.materials };
        const less = (into: Record<string, number> | Map<string, number>, items: readonly [string, number][]): void => {
          for (const [k, v] of items) {
            if (into instanceof Map) {
              const n = (into.get(k) ?? 0) - v;
              if (n > 0) into.set(k, n);
              else into.delete(k);
            } else {
              into[k] = (into[k] ?? 0) - v;
              if (into[k] <= 0) delete into[k];
            }
          }
        };
        for (const items of part.values()) less(m, items);
        s.materials = m;
        for (const sec of this.sections) {
          if (sec.cleanup) continue;
          for (const p of sec.spec.places) {
            const items = part.get(key(p.pos));
            if (items) less(sec.items, items);
          }
        }
      }
    }
    this.plan = { spec, steps: [], work: s.cells, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials: s.materials, ms: 0, ...(s.refused.length ? { refused: s.refused } : {}), ...(d.options.safeEdge !== undefined ? { safeEdge: d.options.safeEdge } : {}) };
  }

  get busy(): boolean {
    return this.running;
  }

  /** The section running (1-based) and how many. */
  get at(): { section: number; of: number } {
    return { section: Math.min(this.index + 1, this.sections.length), of: this.sections.length };
  }

  get stats(): RunnerStats {
    const out = emptyStats();
    addStats(out, this.agg);
    if (this.runner) addStats(out, workOf(this.sections[this.index], this.runner.stats));
    const k = this.plan.spec.kind;
    if (k === 'clear') out.dug += this.base;
    else if (k === 'replace') out.replaced += this.base;
    else out.placed += this.base - this.baseGone;
    return out;
  }

  /** Work in all: what is done before, the planned sections' work, the cells of the sections not planned yet. */
  get total(): number {
    let n = this.base + this.found;
    for (const s of this.sections) if (!s.sweep && !s.cleanup && !s.drain && !s.redo && !s.undone && !s.uncounted) n += s.work ?? s.cells;
    return n;
  }

  private remainingCells(): number {
    let n = 0;
    for (let i = this.index; i < this.sections.length; i++) {
      const s = this.sections[i]!;
      if (s.sweep || s.cleanup || s.drain) continue;
      if (i === this.index && this.runner) n += Math.max(0, this.runner.total - this.runner.stats.processed);
      else n += s.work ?? s.cells;
    }
    return n;
  }

  /**
   * Track K9 (skills/items/upkeep.ts, the upkeep decision at a fetch round, after its take): what the job still expects
   * from here, from its own counts. The fetch rounds left: what the cells still to place need beyond what is carried
   * now, over what is carried for them (a round brings about as much again); with nothing carried for them, the rounds
   * so far over the cells done, times the cells left. The scaffold blocks left to dig: the scaffold blocks dug so far over
   * the cells done, times the cells left. 0 for what it cannot tell yet (nothing carried, no cell done). `need`: the
   * blocks still needed beyond what is carried; `carried`: what is carried for them.
   */
  expectedUse(): { rounds: number; scaffoldDigs: number; cellsLeft: number; need: number; carried: number } {
    const s = this.stats;
    const left = this.remainingCells();
    const per = (n: number): number => (s.processed > 0 ? Math.ceil((n * left) / s.processed) : 0);
    let need = 0;
    let held = 0;
    for (const [k, n] of this.needAhead()) {
      need += n;
      held += Math.min(n, Math.max(0, this.d.have?.(k) ?? 0));
    }
    const rounds = held > 0 ? Math.ceil((need - held) / held) : per(this.rounds);
    return { rounds, scaffoldDigs: per(s.scaffoldsRemoved), cellsLeft: left, need: Math.max(0, need - held), carried: held };
  }

  etaS(): number | undefined {
    const s = this.stats;
    // Track B22: from a long enough stretch only (a resume's first tiny rounds said `eta 50434 min`)
    if (s.processed < Math.min(ETA_MIN_CELLS, Math.ceil(this.total / 10)) || s.activeMs < ETA_MIN_MS) return undefined;
    return (this.remainingCells() * s.activeMs) / s.processed / 1000;
  }

  rate(): number | undefined {
    const s = this.stats;
    // (Track RF35: the cells done, not the ones skipped)
    // Track RF59 (Realm check 55): over this run's time, the cells this run did: a resume's cells done before it (`base`)
    // are not in its time (a resumed shed said `144 / 144 placed ... in 7 s (1154 blocks/min)` for 26 placed in 7 s)
    const before = this.plan.spec.kind === 'clear' || this.plan.spec.kind === 'replace' ? this.base : this.base - this.baseGone;
    const done = s.placed + s.dug + s.replaced - Math.max(0, before);
    return s.activeMs > 0 && done > 0 ? (done * 60_000) / s.activeMs : undefined;
  }

  detail(): string {
    const a = this.at;
    // (Track B31: a map art whose plan builds some pixels as another block says it once)
    const st = stableNote(this.plan.spec.stable);
    return `section ${a.section} of ${a.of}${this.rounds ? `, ${this.rounds} fetch round${this.rounds === 1 ? '' : 's'}` : ''}${st ? `; ${st}` : ''}`;
  }

  pause(): void {
    this.epoch++;
    this.runner?.pause();
    this.side?.pause();
    if (!this.runner && !this.side) this.d.cancel?.(); // Track B4
  }

  perched(): boolean {
    return this.runner?.perched() ?? false;
  }

  /**
   * What the next fetch round should bring: what the running section has left to place, as long as it fits in `slots`
   * stacks (`stack` = an item's stack size; Track B9: what is had of an item, carried or boxed, costs no slot: it is
   * there already), and the scaffold blocks the section needs at once; first the scaffold tool when none carried digs
   * the scaffold blocks (BuildRunner.remainingNeed). The bill counts what is carried and boxed against it.
   * Track B9 (decision 0134): only the running section: the sections after it come in rounds of their own (a round that
   * gathered them too crafted their planks, slabs and stairs ahead, four slots of planks for each slot of logs, and the
   * inventory and the boxes were full before the first block of the house went down).
   * Track B10 (decision 0135): the section's cells in build order until `slots` runs out (the free slots and the carried
   * boxes' room, with the slots of build items carried counted as taken), one slot more for each kind not had; a round
   * with no room at all still asks one stack of the next kind.
   */
  roundNeed(slots: number, stack: (item: string) => number, room?: RoundRoom): RoundAsk {
    const out: Record<string, number> = {};
    let used = 0;
    const heldOf = (it: string): number => Math.max(0, this.d.have?.(it) ?? 0);
    // Track B29 (decision 0167 addendum 4): with `room`, what the next sections need, by kind (the reserve's open kinds)
    const horizon = room ? this.nextCounts() : undefined;
    const scaffoldStack = Math.max(1, stack(THROWAWAY_BLOCKS[0]!));
    // Track B29: the kind the scaffold is asked under and the kinds that are no scaffold (the build's own, short)
    const kinds = this.d.have ? this.scaffoldKinds() : undefined;
    const off = new Set(kinds?.off ?? []);
    const offHeld = [...off].reduce((n, k) => n + heldOf(k), 0);
    // Track B29: the stacks the round's scaffold adds: the scaffold blocks less the throwaway blocks had beyond what the
    // build's own asks of those kinds use (as the bill counts its scaffold short: materials.ts materialsOf)
    const scaffoldStacks = (o: (k: string) => number, sc: number): number => {
      if (sc <= 0) return 0;
      const own = THROWAWAY_BLOCKS.reduce((n, k) => n + (off.has(k) ? 0 : Math.min(o(k), heldOf(k))), 0);
      const spare = Math.max(0, (this.d.scaffoldHave?.() ?? 0) - offHeld - own);
      return Math.ceil(Math.max(0, sc - spare) / scaffoldStack);
    };
    // Track B29: the slots the round leaves free beside its asks: the margin, or a slot for each kind the next sections
    // need that the asks leave short of them and the take's, at most half the round's slots (with more kinds open than
    // that no reserve gives each its slot: the asks, the kinds that run out soonest, keep the other half); and the
    // scaffold's stacks (`it` at `v`: an ask being tried)
    const half = Math.floor(slots / 2);
    const reserve = (sc: number, it?: string, v = 0): number => {
      if (!room || !horizon) return 0;
      const o = (k: string): number => (k === it ? v : (out[k] ?? 0));
      let open = 0;
      for (const [k, n] of horizon) if (Math.max(heldOf(k), o(k)) < n) open++;
      return Math.max(room.margin, Math.min(open + room.keepFree, half)) + scaffoldStacks(o, sc);
    };
    const now = this.runner?.remainingNeed();
    // Track B18 (decision 0147): a running section whose steps left place no scaffold asks none (16 at least while it
    // places some). On the Realm a round for 2 campfires in a section of peak 0 asked 16 and ran `!get cobblestone 20`
    // near home before its craft (the scaffold short and the throwaway reserve's)
    let scaffolds = now && now.scaffolds <= 0 ? 0 : Math.max(now?.scaffolds ?? 0, 16);
    if (!this.runner && this.sections[this.index]) scaffolds = Math.max(scaffolds, 24);
    // Track B10 (decision 0135): a kind not had kept one slot more (the stack a craft or a take passes through).
    // Track B13 (decision 0138): one such slot a round, not one a kind: the kinds pass through the same free slots one
    // take after the other and end in the boxes, a slot each. A slot a kind halved the kinds a furnished stretch's round
    // could name (a dozen kinds of 1 to 20 blocks filled 24 slots), and the build asked the next round 30 to 70 blocks on.
    // What is had of a kind tops up: a kind costs the stacks it has more than before (20 held and 30 asked: none).
    let transit = false;
    const add = (it: string, n: number, force = false): number => {
      const st = Math.max(1, stack(it));
      const held = heldOf(it);
      const cost = (m: number) => Math.max(0, Math.ceil(m / st) - Math.ceil(held / st));
      const cur = out[it] ?? 0;
      const keep = !transit && cur + n > held ? 1 : 0;
      // (the most of it the slots left hold: the stacks it has, the ones it may add, less what is asked already)
      const most = force ? st + held - cur : (Math.ceil(Math.max(held, cur) / st) + Math.max(0, slots - used - keep)) * st - cur;
      let a = Math.min(n, Math.max(0, most));
      if (a > 0 && room && !force) {
        // Track B29: no more than leaves the reserve free (an ask that takes no slot more, what is had of a kind, always
        // fits); the amount that finishes the kind for the next sections closes one of its slots, so the two sides of it
        // are searched apart (on each side the slots taken only grow)
        const r0 = reserve(scaffolds);
        const fits = (x: number): boolean => {
          const more = cost(cur + x) - cost(cur) + (cur + x > held ? keep : 0);
          const r = reserve(scaffolds, it, cur + x);
          return (more <= 0 && r <= r0) || used + more + r <= slots;
        };
        const close = (horizon?.get(it) ?? Infinity) - cur;
        let best = largest(1, Math.min(a, close - 1), fits);
        // (`largest` answers lo - 1 when none from lo fits: here a value of the side below, not checked)
        const done = close >= 1 && close <= a ? largest(close, a, fits) : 0;
        if (done >= close) best = Math.max(best, done);
        a = Math.max(0, best);
      }
      if (a <= 0) return 0;
      used += cost(cur + a) - cost(cur) + (cur + a > held ? keep : 0);
      if (cur + a > held) transit = true;
      out[it] = cur + a;
      return a;
    };
    // the scaffold tool first (it broke; one slot each), when the round can get it
    const tool = now?.tool;
    if (tool && (this.d.canFetch?.([tool.item]) ?? false)) {
      out[tool.item] = tool.n;
      used += tool.n;
    }
    // Track B10 (decision 0135): the cells in build order until the room runs out (on the Realm a round sized to the
    // whole section asked about 25 kinds, thousands of blocks, of a kit leaving about 15 slots, and stuck on a bring)
    const seq = now?.seq ?? [...(this.sections[this.index]?.items ?? new Map<string, number>())].map(([item, n]) => ({ item, n }));
    let got = false;
    let short: string | undefined;
    // Track B11 (decision 0136): a block no box takes (a shulker box the build places) holds an inventory slot from the
    // round that brings it until it is placed: it comes with the round the runner asks when its cell is next (then all
    // the section places of that kind: one trip), not with the section's first round (6 boxes a house places near its
    // section's end held 6 of 15 free slots through it)
    let first = true;
    const lead = new Set<string>();
    for (const e of seq) {
      if (!unboxable(e.item)) first = false;
      else if (first) lead.add(e.item);
      else if (!lead.has(e.item)) continue;
      const a = add(e.item, e.n);
      if (a > 0 && (out[e.item] ?? 0) > Math.max(0, this.d.have?.(e.item) ?? 0)) got = true;
      if (a < e.n) {
        short = e.item;
        break;
      }
    }
    // a short round is fine, a stuck one is not: with no room at all it still asks one stack of the next kind (the
    // fetch makes room for it, or says why it cannot)
    // (no stack is filled up from later cells: what a round brings is the prefix the runner places before it runs out
    // again, so nothing of it is left over to fill the boxes; filled up, a test kit of 17 slots stuck in round 8)
    if (short !== undefined && !got && !tool) add(short, (now?.items ?? this.sections[this.index]?.items)?.get(short) ?? 1, true);
    // Track B32: the kinds the round brings, topped up with what the rest of the build places of them
    const same = short === undefined ? this.roundSame(add, out, heldOf) : new Set<string>();
    // (Track B29: with `room` a kind carried in plenty for the next sections is not topped up for the ones after them)
    // (Track B32: nor a kind roundSame topped up already)
    const plenty = room ? (it: string) => heldOf(it) > 0 && heldOf(it) >= (horizon?.get(it) ?? 0) : undefined;
    if (short === undefined) this.roundAhead(add, same.size ? (it) => same.has(it) || (plenty?.(it) ?? false) : plenty);
    if (scaffolds > 0) {
      const ahead = this.keptAhead(now?.kept ?? 0, slots, stack);
      // (Track B29: with `room`, as far as the reserve leaves stacks for it)
      scaffolds += room ? Math.max(0, largest(0, ahead, (x) => used + reserve(scaffolds + x) <= slots)) : ahead;
    }
    // (Track B29: the scaffold's kind and the kinds that are no scaffold, when not cobblestone and none: the bill's)
    const sk = kinds && (kinds.off.length > 0 || (scaffolds > 0 && kinds.ask !== THROWAWAY_BLOCKS[0])) ? { scaffoldKind: kinds.ask, scaffoldOff: kinds.off } : {};
    if (!room || !horizon) return { materials: out, scaffoldPeak: scaffolds, ...sk };
    return { materials: out, scaffoldPeak: scaffolds, ...sk, left: this.roundLeft(slots, stack, room, out, scaffolds, used + scaffoldStacks((k) => out[k] ?? 0, scaffolds), horizon) };
  }

  /**
   * Track B29: what the rule of RoundRoom kept out of a round: against the asks with the inventory filled to the margin
   * (roundNeed without `room`), what it leaves for a later round, the kinds of the next sections it leaves short and the
   * slots its asks leave free.
   */
  private roundLeft(slots: number, stack: (item: string) => number, room: RoundRoom, out: Readonly<Record<string, number>>, scaffolds: number, taken: number, horizon: ReadonlyMap<string, number>): RoundLeft {
    const heldOf = (it: string): number => Math.max(0, this.d.have?.(it) ?? 0);
    const full = this.roundNeed(Math.max(0, slots - room.margin), stack);
    const left: Record<string, number> = {};
    for (const [k, n] of Object.entries(full.materials)) if (n > (out[k] ?? 0)) left[k] = n - (out[k] ?? 0);
    const open = [...horizon].filter(([k, n]) => Math.max(heldOf(k), out[k] ?? 0) < n).map(([k]) => k);
    return { free: Math.max(0, slots - taken), open, out: left, scaffold: Math.max(0, full.scaffoldPeak - scaffolds) };
  }

  /** Track B29: the throwaway kinds' surplus, a second at most old (scaffoldSurplus). */
  private surplusCache: { at: number; runner: object | undefined; of: Map<string, number | undefined> } | undefined;

  /**
   * Track B29 (decision 0167 addendum 4): of a throwaway kind the rest of the build places (the running section's steps
   * left and every section after it), what is had of it (carried beyond the reserve, boxed) and loose at home beyond that
   * need and the scaffold's use (the running section's at once and the kept columns of the next sections, as a round
   * asks). Undefined for a kind the rest of the build does not place, and without the home chests' counts (a build with
   * no fetch, or no take from home: nothing tells what can still be had). On the live map art the pillars took the dirt
   * the art needs (222 on its bill, 9 carried, 244 at home) while 5 454 cobblestone at home lay beyond its bill: every
   * pillar left the next round `out of dirt`.
   */
  scaffoldSurplus(kind: string): number | undefined {
    if (!this.d.have || !this.d.homeLoose) return undefined;
    const t = Date.now();
    if (!this.surplusCache || this.surplusCache.runner !== this.runner || t - this.surplusCache.at > 1000) {
      const need = this.needAhead();
      const home = this.d.homeLoose();
      const now = this.runner?.remainingNeed();
      const per = this.keptSeen.sections > 0 ? this.keptSeen.blocks / this.keptSeen.sections : (now?.kept ?? 0);
      const use = (now ? Math.max(0, now.scaffolds) : 0) + Math.min(KEPT_AHEAD_MAX, Math.ceil(per * KEPT_AHEAD_SECTIONS));
      const of = new Map<string, number | undefined>();
      for (const k of THROWAWAY_BLOCKS) {
        const n = need.get(k) ?? 0;
        of.set(k, n > 0 ? Math.max(0, this.d.have(k)) + (home.get(k) ?? 0) - n - use : undefined);
      }
      this.surplusCache = { at: t, runner: this.runner, of };
    }
    return this.surplusCache.of.get(kind);
  }

  /**
   * Track B29: the kind a round asks its scaffold blocks under and the throwaway kinds that are no scaffold (`off`: a
   * surplus under 0, the build's own). Cobblestone, as before, unless the build is short of it; then the kind the home
   * chests hold the most of beyond the build's need. When no kind the build is not short of can be had, the rule is
   * off (`on` false, no kind off): cobblestone, as before.
   */
  scaffoldKinds(): { ask: string; off: string[]; on: boolean } {
    const cob = THROWAWAY_BLOCKS[0]!;
    const s = THROWAWAY_BLOCKS.map((k) => ({ k, v: this.scaffoldSurplus(k) }));
    const off = s.filter((x) => x.v !== undefined && x.v < 0).map((x) => x.k);
    if (!off.includes(cob)) return { ask: cob, off, on: true };
    // (beyond the build's need at home: all of a kind the build does not place)
    const home = this.d.homeLoose?.();
    const best = s
      .filter((x) => !off.includes(x.k))
      .map((x) => ({ k: x.k, n: x.v ?? home?.get(x.k) ?? 0 }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n)[0];
    return best ? { ask: best.k, off, on: true } : { ask: cob, off: [], on: false };
  }

  /** Track B29: the surplus the runner ranks its scaffold kinds by (RunnerDeps.scaffoldSurplus), while the rule is on. */
  private scaffoldRank(kind: string): number | undefined {
    return this.scaffoldKinds().on ? this.scaffoldSurplus(kind) : undefined;
  }

  /**
   * Track B27: the scaffold blocks the sections after the running one will leave standing (decision 0160): the blocks
   * the sections run so far planned to keep, on average (else the running section's: `kept`), for KEPT_AHEAD_SECTIONS
   * sections, at most KEPT_AHEAD_MAX and the stacks of `slots` but 2. A kept column uses its blocks up; before, a round got
   * the running section's peak only and on the Realm the next kept column of 28 to 40 blocks used it up at once: 13
   * rounds in 50 minutes, 4 of them for cobblestone a column had just used up.
   */
  private keptAhead(kept: number, slots: number, stack: (item: string) => number): number {
    const per = this.keptSeen.sections > 0 ? this.keptSeen.blocks / this.keptSeen.sections : kept;
    if (per <= 0) return 0;
    const room = Math.max(0, slots - 2) * Math.max(1, stack(THROWAWAY_BLOCKS[0]!));
    return Math.min(KEPT_AHEAD_MAX, room, Math.ceil(per * KEPT_AHEAD_SECTIONS));
  }

  /**
   * Track B32: a round whose running section fits tops each kind it brings (asked beyond what is had) up with what the
   * sections after it place of that kind, the repair, pixel and end check sections included, as far as the room holds
   * (`add`, with the reserve of RoundRoom) and as far as it can be had without a gather (`stocked`: carried, boxed, loose
   * at home, made from those: a derived kind is crafted in bulk). Only the kinds the round fetches anyway: no other kind
   * is crafted ahead (Track B9). On the Realm a pixel round needing 1 806 coarse dirt took the running part's 18 to 60 a
   * round with 26 to 28 slots free: 14 rounds, 8 638 s.
   */
  private roundSame(add: (item: string, n: number) => number, out: Readonly<Record<string, number>>, heldOf: (item: string) => number): ReadonlySet<string> {
    const stocked = this.d.stocked;
    if (!stocked) return new Set();
    // (the kinds the round brings: asked beyond what is had; never a block no box takes, which comes when its cell is next)
    const kinds = new Set(Object.keys(out).filter((k) => (out[k] ?? 0) > heldOf(k) && !unboxable(k)));
    if (!kinds.size) return kinds;
    const rest = new Map<string, number>();
    for (let i = this.index + 1; i < this.sections.length; i++) {
      const sec = this.sections[i]!;
      if (sec.cleanup) continue;
      for (const [k, n] of sec.items) if (kinds.has(k) && n > 0) rest.set(k, (rest.get(k) ?? 0) + n);
    }
    for (const [k, n] of rest) {
      const cur = out[k] ?? 0;
      const can = Math.min(n, Math.max(0, stocked(k, cur + n) - cur));
      if (can > 0) add(k, can);
    }
    return new Set(rest.keys());
  }

  /**
   * Track B21 (decision 0154): a round whose running section fits goes on with the sections after it, in their order, as
   * far as the room left holds, for the kinds the home chests hold loose (`homeLoose`: taken as they are, never crafted
   * ahead, which is what Track B9 kept a round to its section for). On the Realm a map art's leftover sections (25 cells
   * of 1 039 to do) each sent the bot home 230 blocks for one or a few blocks (`fetch round 2 ... : 1
   * light_gray_terracotta`) while the barrels held thousands of each: 26 cells placed in 37 minutes.
   */
  private roundAhead(add: (item: string, n: number) => number, plenty?: (item: string) => boolean): void {
    const loose = this.d.homeLoose?.();
    if (!loose?.size) return;
    const taken = new Map<string, number>();
    for (let i = this.index + 1; i < this.sections.length; i++) {
      const sec = this.sections[i]!;
      if (sec.cleanup) continue;
      for (const [item, n] of sec.items) {
        if (unboxable(item) || plenty?.(item)) continue;
        const want = Math.min(n, (loose.get(item) ?? 0) - (taken.get(item) ?? 0));
        if (want <= 0) continue;
        const a = add(item, want);
        taken.set(item, (taken.get(item) ?? 0) + a);
        if (a < want) return; // the room is out
      }
    }
  }

  /**
   * Track B13 (decision 0138): the stacks the cells still to place (the running section's steps left and the sections
   * after it) would add to what is had, by kind (`stack` = an item's stack size; a block no box takes left out): the
   * room the carried boxes should keep for the rounds to come.
   */
  stacksAhead(stack: (item: string) => number): number {
    const need = this.needAhead();
    let stacks = 0;
    for (const [k, n] of need) {
      if (unboxable(k)) continue;
      const st = Math.max(1, stack(k));
      const held = Math.max(0, this.d.have?.(k) ?? 0);
      stacks += Math.max(0, Math.ceil((held + Math.max(0, n - held)) / st) - Math.ceil(held / st));
    }
    return stacks;
  }

  /**
   * Track B13: what the cells still to place (the running section's steps left and the sections after it) use, by item.
   * Track B15 (decision 0144): also what a craft leaves alone when a recipe takes any planks (skills/craft/recipes.ts
   * PlanOptions.needed).
   */
  needAhead(): Map<string, number> {
    const need = new Map<string, number>();
    const add = (m: ReadonlyMap<string, number> | undefined): void => {
      for (const [k, n] of m ?? []) need.set(k, (need.get(k) ?? 0) + n);
    };
    add(this.runner?.remainingNeed().items);
    for (let i = this.runner ? this.index + 1 : this.index; i < this.sections.length; i++) if (!this.sections[i]!.cleanup) add(this.sections[i]!.items);
    return need;
  }

  /**
   * decision 0167: the kinds the next sections place (the running section's steps left and the section after it): what a
   * round that makes room at home never puts away out of a carried box.
   */
  needNext(): Set<string> {
    return new Set(this.nextCounts().keys());
  }

  /**
   * Track B29 (decision 0167 addendum 4): what the next sections place (as needNext: the running section's steps left and
   * the section after it, the next two before a section runs), by item: the horizon a fetch round leaves room for.
   */
  nextCounts(): Map<string, number> {
    const out = new Map<string, number>(this.runner?.remainingNeed().items ?? []);
    let n = 0;
    for (let i = this.runner ? this.index + 1 : this.index; i < this.sections.length && n < 2; i++) {
      const s = this.sections[i]!;
      if (s.cleanup) continue;
      for (const [k, c] of s.items) out.set(k, (out.get(k) ?? 0) + c);
      if (++n >= (this.runner ? 1 : 2)) break;
    }
    return out;
  }

  /**
   * Track B29 (decision 0167 addendum 4): where each kind the build still places is placed next, in cells from now (the
   * running section's steps in order; a later section's kinds at its start): a round with no slot for what it is out of
   * parks the kinds placed latest first.
   */
  nextUse(): Map<string, number> {
    const out = new Map<string, number>();
    let at = 0;
    for (const e of this.runner?.remainingNeed().seq ?? []) {
      if (!out.has(e.item)) out.set(e.item, at);
      at += e.n;
    }
    for (let i = this.runner ? this.index + 1 : this.index; i < this.sections.length; i++) {
      const s = this.sections[i]!;
      if (s.cleanup) continue;
      for (const k of s.items.keys()) if (!out.has(k)) out.set(k, at);
      for (const c of s.items.values()) at += c;
    }
    return out;
  }

  /** Track B29: the scaffold blocks the running section's steps left need at once (0 between sections). */
  scaffoldsLeft(): number {
    return Math.max(0, this.runner?.remainingNeed().scaffolds ?? 0);
  }

  /** Track B13: the kind the running section's next cell places (undefined between sections). */
  nextItem(): string | undefined {
    return this.runner?.remainingNeed().seq[0]?.item;
  }

  /** Items of the running section not had now (a fetch round before it starts). */
  private shortAtStart(plan: Plan): string[] {
    if (!this.d.have) return [];
    // (Track B11: not the blocks no box takes: they come when their cell is next, roundNeed)
    const short = Object.entries(plan.materials)
      .filter(([it]) => this.d.have!(it) <= 0 && !unboxable(it))
      .map(([it]) => it);
    // (Track B29: the carried blocks of a kind the build is short of are no scaffold, and the scaffold is asked as its kind)
    const sk = this.scaffoldKinds();
    const have = (this.d.scaffoldHave?.() ?? Infinity) - sk.off.reduce((n, k) => n + Math.max(0, this.d.have!(k)), 0);
    if (plan.scaffoldPeak > 0 && have < plan.scaffoldPeak) short.push(sk.ask);
    return short;
  }

  async run(): Promise<RunnerEnd> {
    if (this.running) return { state: 'stopped', reason: 'already running' };
    const epoch = ++this.epoch;
    this.running = true;
    try {
      if (!this.down && this.leftovers.length) {
        const end = await this.offColumn();
        if (epoch !== this.epoch) return { state: 'paused' };
        if (end.state !== 'done') return end;
        this.down = true;
      }
      // Track B22: up on the build with no walk down (a resume on a strip top): down first (Track B28, decision 0169: not
      // from a walkway cell with walkways on and the bucket carried: the plan goes on from it)
      if (!this.onWalkwayNow()) await this.downFirst('the build goes on');
      if (epoch !== this.epoch) return { state: 'paused' };
      // Track B4: the boxes left in the world first (off the column: no box is picked up from up there)
      if (this.d.boxesFirst) {
        await this.d.boxesFirst(() => epoch !== this.epoch);
        if (epoch !== this.epoch) return { state: 'paused' };
      }
      // Track B13 (decision 0138): the bot comes back first when something took it away from the build while a section
      // ran (a flee, a fall, a death): from 200 blocks away every cell had `no stand in reach` (the chunks are not
      // loaded there) and was skipped in seconds
      if (this.runner && !this.back && this.awayBy() > BACK_FAR) {
        this.log.info(`build: ${Math.round(this.awayBy())} blocks from the build: back to it first`);
        this.back = true;
        this.leftAt ??= this.pausedAt; // (back to where it stood when it was taken away, climbing when no walk gets there)
      }
      this.pausedAt = undefined;
      for (;;) {
        if (epoch !== this.epoch) return { state: 'paused' };
        if (!this.runner) {
          // Track B19 (decision 0148): before the build's own water (or the end), the liquid in the cells the file leaves
          // empty is drained, once; at the end the cells placed before are read again for ones gone (undone since placed)
          if (this.index >= this.sections.length || this.sections[this.index]!.water) this.addDrain();
          if (this.index >= this.sections.length && !this.addLeftOut() && !this.addUndone(true) && !this.addSweep() && !this.addCleanup() && !this.addMelted()) {
            this.dropCleanedDescends(); // Track B22
            // Track B30 (decision 0160 addendum): every cell counted done read last, part by part, and a map art's pixels
            // (decision 0160): a walk to a part not loaded pauses the job, which goes on with the check (never `done` with
            // the check dropped: the run before read a `false` after its walk as nothing to fix)
            const check = await this.endCheck();
            if (check === 'paused' || epoch !== this.epoch) return { state: 'paused' };
            if (check === 'none' || this.index >= this.sections.length) break;
            // Track B32: what the end check's sections leave out (a climb's blocks in a pixel round) is dug after them, before
            // its next read: the dig of what is left ran once, before the first check, and a done art kept 32 such blocks
            this.leftOut = false;
            this.cleaned = false;
          }
          const s = this.sections[this.index]!;
          // Track B22: a section with nothing left to place is passed without the walk to it (a resume walked about 6 s
          // to each of 5 sections only to plan `0 to do`)
          if (this.nothingLeft(s)) {
            this.log.info(`build: section ${this.index + 1} of ${this.sections.length}: nothing left to place (passed)`);
            s.ran = true;
            s.work = 0;
            this.index++;
            continue;
          }
          await this.nearSection(s);
          if (epoch !== this.epoch) return { state: 'paused' };
          if (this.stuck) return this.stuckEnd(); // Track B22
          // (a section is never planned from far away: its plan would skip every cell and the job end `done`)
          const far = await this.comeBack();
          if (epoch !== this.epoch) return { state: 'paused' };
          if (far > AWAY_MAX) return this.away(far);
          const plan = await this.planSection(s);
          if (plan === 'paused') return { state: 'paused' }; // (Track B20: paused on a walk to cells the plan did not reach)
          if (this.stuck) return this.stuckEnd(); // Track B22 (the walk in to cells the plan did not reach)
          if (!plan) {
            this.index++;
            continue;
          }
          if (plan.steps.length === 0) {
            s.ran = true;
            this.index++;
            continue;
          }
          const p = this.d.progress;
          this.runner = this.d.runner(plan, {
            ...(this.d.canFetch ? { fetchMore: (items: readonly string[]) => this.d.canFetch!(items) } : {}),
            // a left scaffold block dug is no longer out; a target cell done is marked
            cellDone: s.cleanup
              ? (c) => p?.scaffold(c, false)
              : (c) => {
                  p?.mark(c);
                  this.undone.delete(key(c));
                },
            // Track B10 (decision 0135): a cell dug to get out is not done any more (placed again after the section)
            cellUndone: (c) => {
              p?.unmark(c);
              this.undone.set(key(c), c);
            },
            scaffoldAt: (c, up) => p?.scaffold(c, up),
            keptAt: (base, n) => this.keptRun(base, n), // Track B22
            ...(this.d.stairAt ? { stairAt: (c: Cell, held: boolean) => this.d.stairAt!(c, held) } : {}), // Track RF32
            avoid: (c) => this.isBuildCell(c), // Track B4: no box on any cell of the build
            buildItems: () => this.itemsAll(), // Track B11: what of them is loose and not this section's makes room
            scaffoldSurplus: (k) => this.scaffoldRank(k), // Track B29: no scaffold of a kind the build is short of
            planAgain: () => this.mayPlanAgain(), // Track B11: cut off from the plan's stands
            leftDug: true, // Track B27: what a climb leaves is dug at the end (addLeftOut): a stand may be climbed to
            noWay: this.noWay, // Track B27: walks that found no way from one spot, over every runner of the job
            buildBox: () => this.wholeBox(), // Track B11: the reach proof looks over the whole build
            down: async () => (await this.downFirst('box work', true)).came, // decision 0167: no box work up on the build
            onBuild: (c) => this.isBuildCell(c) || this.keptCells.has(key(c)), // Track B28: a walkway's floor
            ...(this.d.food ? { food: () => this.d.food!() } : {}), // decision 0154 addendum: food between two steps
          });
          // Track B13: planned again on the way back from a trip: its first walk that finds no way asks at once too
          if (this.tripNext) this.runner.afterTrip();
          this.tripNext = false;
          // Track B30: the plan made again from where the bot was cut off is the one that was cut off (the planner reaches
          // its stands, the walks did not): its first stand is climbed to at once, not walked to again. On a live art the
          // same 5 cells were planned twice and the walk to the same stand failed again for 45 s before the climb.
          if (this.cutPlan !== undefined && this.cutPlan === planSig(plan)) {
            const f = this.feetCell();
            this.log.info(`build: section ${this.index + 1} of ${this.sections.length} planned again from ${f ? `${f.x} ${f.y} ${f.z}` : 'here'} is the plan that was cut off: climbing to its stands at once`);
            this.runner.climbFirst();
            this.climbsFirst++;
          }
          this.cutPlan = undefined;
          if (epoch !== this.epoch) return { state: 'paused' };
        }
        if (this.prechecked !== this.index) {
          this.prechecked = this.index;
          const short = this.shortAtStart(this.runner.plan);
          if (short.length && this.d.canFetch?.(short)) {
            this.leftAt = this.feetCell(); // Track B11: the plan holds from here
            await this.downFirst('a fetch round'); // Track B22
            if (epoch !== this.epoch) return { state: 'paused' };
            return { state: 'restock', items: short };
          }
        }
        if (this.back) {
          this.back = false;
          await this.walkBack();
          if (epoch !== this.epoch) return { state: 'paused' };
          if (this.stuck) return this.stuckEnd(); // Track B22
          // Track B13: no way back: stopped where it stands (a resume goes on), never run from there
          const far = await this.comeBack();
          if (epoch !== this.epoch) return { state: 'paused' };
          if (far > AWAY_MAX) return this.away(far);
          // Track B11 (decision 0136): back on the stand the bot left for the round; when no walk gets there (it came
          // down off a raised floor on its way out) the plan does not hold from here: the section is planned again
          const left = this.leftAt;
          this.leftAt = undefined;
          if (left && !(await this.runner.backTo(left))) {
            if (epoch !== this.epoch) return { state: 'paused' };
            if (this.mayPlanAgain()) {
              this.log.info(`build: no walk back to ${left.x} ${left.y} ${left.z}, where the bot stood before the round: planned again from here`);
              this.tripNext = true;
              this.planAgain();
              continue;
            }
          }
          if (epoch !== this.epoch) return { state: 'paused' };
          // Track B13 (decision 0138): back, but the stands ahead are proved out of reach from here (the round began
          // where the bot had already left the plan's stands: on the ground, for a box): planned again at once, not
          // after two walks that find no way
          if (this.runner.cutNow() && this.mayPlanAgain()) {
            const at = this.feetCell();
            this.log.info(`build: back from the round at ${at ? `${at.x} ${at.y} ${at.z}` : '?'}, no walk from here gets to the stands ahead: planned again from here`);
            this.tripNext = true;
            this.planAgain();
            continue;
          }
          this.runner.afterTrip(); // (and the first walk that finds no way asks for a plan: CUT_WALKS_BACK)
          this.runner.reload(); // Track B4: what the round made or left in the boxes comes out for the stretch ahead
        }
        const end = await this.runner.run();
        if (end.state === 'paused') {
          this.pausedAt = this.feetCell(); // Track B13
          return end;
        }
        if (end.state === 'restock') {
          this.leftAt = this.feetCell();
          // Track B22: the round's walk home starts on the ground (never from a top of the build with only drops down)
          // (Track B28: off a walkway by the runner's own ways first)
          if (this.runner.onWalkway()) await this.runner.leaveWalkway('a fetch round');
          if (!this.runner.perched()) await this.downFirst('a fetch round');
          if (epoch !== this.epoch) return { state: 'paused' };
          return end;
        }
        if (end.state === 'again') {
          this.planAgain();
          continue;
        }
        const ran = this.sections[this.index];
        // Track B11 (decision 0136): an [again] or sweep section that placed something tries its own skips once more too
        // (a floor cell placed in it lets the cells over it go in the next), at most AGAIN_ROUNDS deep
        const retried = ran?.sweep === true || ran?.again === true;
        const again = !!ran && !ran.cleanup && (!retried || ((ran.depth ?? 0) < AGAIN_ROUNDS && this.runner.stats.placed > 0));
        // (and the cells such a section's plan gave up on: a cell placed in it is the support or the stand they lacked;
        // a first section's own plan skips wait for the sweep as before)
        const skippedNow = again ? [...this.runner.stats.skipped, ...(retried ? this.runner.plan.skipped : [])] : [];
        // Track B22: in its work (Track B30: so are its plan's skips, which an [again] or sweep section tries again here)
        const ranSkips = new Set([...this.runner.stats.skipped, ...(again && retried ? this.runner.plan.skipped : [])].map((k) => key(k.pos)));
        const depth = retried ? (ran.depth ?? 0) + 1 : 0;
        this.close();
        if (end.state === 'stopped') {
          this.d.progress?.flush();
          return end;
        }
        this.index++;
        // Track B10: with the cells dug to get out that no runner placed again (another section's), at most UNDONE_ROUNDS
        const undone = this.undoneRounds < UNDONE_ROUNDS ? [...this.undone.values()].filter((c) => !this.d.progress?.has(c) && !skippedNow.some((k) => key(k.pos) === key(c))) : [];
        this.undone.clear();
        if (undone.length) this.undoneRounds++;
        const retry = [...skippedNow, ...undone.map((pos) => ({ pos, reason: 'dug to get out' }))];
        if (retry.length) this.tryAgain(retry, depth, ran && { sec: ran, skips: ranSkips });
        // Track B19: the section check: cells placed before and gone since, placed again next (not after a section that
        // placed such cells again: a cell broken again each time is checked by the end's bounded rounds, never in a loop)
        if (!ran?.redo && !ran?.undone) this.addUndone(false);
        this.d.progress?.flush();
      }
      this.recheck();
      this.drainEnd(); // Track B19
      // Track B32: the scaffold blocks the progress has out and the world still holds at the end (out of reach of every
      // dig): said on the end line, never left without a word
      const still = (this.d.progress?.scaffoldCells() ?? []).filter((c) => {
        const b = this.d.world.blockAt(c);
        return b !== undefined && THROWAWAY_BLOCKS.includes(blockId(b.name)) && !this.keptCells.has(key(c));
      });
      this.scaffoldLeft = still.length;
      if (still.length) this.log.info(`build: ${still.length} scaffold block${still.length === 1 ? '' : 's'} still out at the end (no dig got to ${still.length === 1 ? 'it' : 'them'}; first at ${still.slice(0, 3).map((c) => `${c.x} ${c.y} ${c.z}`).join(', ')})`);
      // (Track B19: the end's rounds spent and cells still gone: said, never placed in a loop)
      if (this.undoneEndRounds >= UNDONE_END_ROUNDS) this.goneAgain = Math.max(this.goneAgain, this.findUndone().length);
      // Track B30: cells counted done the end check could not read (their part did not load where the bot walked) are no
      // done build: it stops with them (a resume reads them), never `done` over cells nobody read
      const unread = this.endRead?.unread ?? 0;
      if (unread > 0) {
        this.d.progress?.flush();
        return { state: 'stopped', reason: `the end check could not read ${unread} cell${unread === 1 ? '' : 's'} of the build (${unread === 1 ? 'its part' : 'their parts'} did not load where I walked): !build resume reads ${unread === 1 ? 'it' : 'them'}` };
      }
      return { state: 'done' };
    } finally {
      this.running = false;
    }
  }

  /**
   * Track B4 (decision 0129): a cell of the whole build (every section's, done or not; a clear or replace: its box), where
   * no shulker box is set down.
   */
  isBuildCell(c: Cell): boolean {
    const b = this.plan.spec.box;
    if (this.plan.spec.kind === 'clear' || this.plan.spec.kind === 'replace') return !!b && c.x >= b.min.x && c.x <= b.max.x && c.y >= b.min.y && c.y <= b.max.y && c.z >= b.min.z && c.z <= b.max.z;
    this.cellKeys ??= new Set(this.plan.spec.places.map((p) => key(p.pos)));
    return this.cellKeys.has(key(c));
  }

  private cellKeys: Set<string> | undefined;

  /** Track B13: how far the bot is from the build's box, sideways (0 inside it or with no position). */
  private awayBy(): number {
    const p = this.d.position();
    if (!p) return 0;
    const b = this.box;
    return Math.hypot(Math.max(0, b.min.x - p.x, p.x - b.max.x), Math.max(0, b.min.z - p.z, p.z - b.max.z));
  }

  /**
   * Track B13: still farther than AWAY_MAX from the build's box after the walk there: one more walk, to the box's
   * nearest point on its floor. How far the bot is then (0 without a way to walk: a host with no `approach`).
   */
  private async comeBack(): Promise<number> {
    if (!this.d.approach || this.awayBy() <= AWAY_MAX) return 0;
    const p = this.d.position()!;
    const b = this.box;
    await this.go({ x: Math.max(b.min.x, Math.min(b.max.x, Math.floor(p.x))), y: b.min.y, z: Math.max(b.min.z, Math.min(b.max.z, Math.floor(p.z))) }, 'back to the build');
    return this.awayBy() > AWAY_MAX ? this.awayBy() : 0;
  }

  /** Track B22: a walk that fails at once from where the bot stands and no way down: stopped with why (a resume goes on). */
  private stuckEnd(): RunnerEnd {
    const why = this.stuck ?? 'stuck';
    this.stuck = undefined;
    this.instantFails.clear();
    this.d.progress?.flush();
    return { state: 'stopped', reason: `${why}: get me down (a water bucket in my inventory lets me drop) and !build resume` };
  }

  /** Track B13: the walk back did not get near the build: the job stops (its cells are not skipped), a resume goes on. */
  private away(far: number): RunnerEnd {
    this.d.progress?.flush();
    return { state: 'stopped', reason: `I am ${Math.round(far)} blocks from the build and the walk back did not get there (!build resume goes on)` };
  }

  /** Track B11: where the bot stood when a fetch round began (the walk back ends there), and the work done at the last plan-again. */
  private leftAt: Cell | undefined;
  private againAt = -1;
  /** Track B13: the feet cells a plan was made again from since the last work done. */
  private readonly againCells = new Set<string>();
  /** Track B13: the feet cell the running section's plan was made from, and the work done then. */
  private planFrom: { cell: string; done: number } | undefined;
  /** Track B13: the next runner is made on the way back from a trip (BuildRunner.afterTrip). */
  private tripNext = false;
  /** Track B13: where the bot stood when the running section was last paused (pre-empted: a flee, a fight). */
  private pausedAt: Cell | undefined;

  /** Track B28 (decision 0169): the bot stands on a walkway cell (a full block of the build beside a deep drop), walkways on, the bucket carried. */
  private onWalkwayNow(): boolean {
    if (!this.d.walkways?.() || !this.d.waterReady?.()) return false;
    const f = this.feetCell();
    const floor = (c: Cell): boolean => this.isBuildCell(c) || this.keptCells.has(key(c));
    return !!f && walkwayKind(this.d.world, f, { floor, safeEdge: this.d.options.safeEdge ?? STEP_DROP, water: true }) === 'walkway';
  }

  private feetCell(): Cell | undefined {
    const p = this.d.position();
    return p ? { x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) } : undefined;
  }

  private doneOf(s: RunnerStats): number {
    const k = this.plan.spec.kind;
    return k === 'clear' ? s.dug : k === 'replace' ? s.replaced : s.placed;
  }

  /**
   * Track B11 (decision 0136): the running section may be planned again from where the bot stands: once, and again
   * only after something was done since (a plan that did not help is not made twice).
   */
  private mayPlanAgain(): boolean {
    const done = this.doneOf(this.agg) + (this.runner ? this.doneOf(this.runner.stats) : 0);
    if (this.againAt !== done) this.againCells.clear();
    this.againAt = done;
    // Track B13 (decision 0138): with nothing done since, once more from another cell (at most AGAIN_CELLS in all): a
    // plan holds from the cell it was made at, and the bot cut off a second time stands somewhere else (back from a
    // round, pushed, fallen). Refused, every cell that needs a walk waited and was skipped (116 cells in a few minutes)
    const f = this.feetCell();
    const k = f ? key(f) : '';
    if ((this.planFrom?.cell === k && this.planFrom.done === done) || this.againCells.has(k) || this.againCells.size >= AGAIN_CELLS) return false;
    this.againCells.add(k);
    return true;
  }

  /**
   * Track B11 (decision 0136): the bot is cut off from the running section's stands (back from a round on the ground
   * outside a house whose floor lies 2 over it; after a fall or a death): its runner ends here, what it did is kept,
   * the scaffold blocks it left out are dug first by sections of their own (as after a restart), and the section is
   * planned again from where the bot stands. The planner then joins its stands to that place (a scaffold step or a
   * column where a walk needs one).
   */
  private planAgain(): void {
    const r = this.runner;
    const s = this.sections[this.index];
    if (!r || !s) return;
    const out = r.scaffoldCells().filter((c) => {
      const b = this.d.world.blockAt(c);
      return b !== undefined && THROWAWAY_BLOCKS.includes(blockId(b.name));
    });
    // Track B30: the plan cut off, when it did nothing (the next plan from here may be the same one)
    this.cutPlan = this.doneOf(workOf(s, r.stats)) === 0 && r.stats.processed === 0 ? planSig(r.plan) : undefined;
    // what the runner did counts; its skips and its plan's are the next plan's to try
    addStats(this.agg, { ...workOf(s, r.stats), skipped: [] });
    if (s.undone) this.placedAgain += r.stats.placed; // Track B19
    if (!s.cleanup && !s.drain) {
      const gone = new Set(r.plan.skipped.map((k) => key(k.pos)));
      if (gone.size) this.agg.skipped = this.agg.skipped.filter((k) => !gone.has(key(k.pos)));
      s.before = (s.before ?? 0) + this.doneOf(workOf(s, r.stats));
    }
    this.steps += r.stats.processed;
    this.runner = undefined;
    this.agains++;
    // planned over the whole build's area from here on: the planner takes every stand on its area's side faces as
    // reachable from outside, and a section's own area (its cells and 6 round them) can end over the floor below (an
    // upper floor narrower than the house: planned again from a nook on the ground, its first stands were on the floor
    // 2 up, `reachable` through such a face, and no walk got there)
    const b = s.cleanup ? undefined : s.drain ? boxOf(s.drain) : (s.spec.box ?? boxOf(s.spec.places.map((p) => p.pos)));
    if (b) s.area = insideArea(b, this.wholeBox(), this.box.min.y);
    if (out.length) {
      this.log.info(`build: ${out.length} scaffold block${out.length === 1 ? '' : 's'} of the plan before left out: dug first`);
      this.sections.splice(this.index, 0, ...cleanupSections(out, this.plan.spec.label, this.box.min.y, this.wholeBox()));
    }
  }

  /** Track B11: times a section was planned again from where the bot stood (cut off). */
  agains = 0;
  /** Track B30: the plan cut off (planSig) when it had done nothing; plans made again the same that climbed at once. */
  private cutPlan: string | undefined;
  climbsFirst = 0;

  /** Track B11: the whole build's box for a retried section's area (insideArea); not a sparse build's (a map art: tiles). */
  private wholeBox(): { min: Cell; max: Cell } | undefined {
    return sparseBuild(this.plan.work, this.box) ? undefined : this.box;
  }

  /** Track B11: the items the whole build places. */
  private readonly allItems: string[];

  /**
   * Track B43: the sections of a clear in several (its own, in their order: the last is the lowest) and the stair it keeps
   * for the whole box (sim.ts keptStair, found when the first is planned; null for none). Each section leaves the steps in
   * its layers and holds them; the last digs the whole stair from the bottom up.
   */
  private readonly clearParts?: Set<JobSection>;
  private jobStair?: KeptStair | null;

  private itemsAll(): readonly string[] {
    return this.allItems;
  }

  /** Track B4: no box here: a cell of the build, or a scaffold or a planned stand of the running section. */
  noBox(c: Cell): boolean {
    return this.isBuildCell(c) || (this.runner?.boxBanned(c) ?? false);
  }

  /** A fetch round ran: walk back before going on. */
  roundDone(): void {
    this.rounds++;
    this.back = true;
  }

  /** decision 0154 addendum: a food round ran (no fetch round: it counts towards no round limit); the bot goes back as after a round. */
  foodDone(): void {
    this.foodRounds++;
    this.back = true;
  }

  /**
   * Track B15 (decision 0144): a round went on without these kinds (it brought others the coming cells place): the
   * running section's cells of them wait (BuildRunner.shortOf) instead of stopping the build; a later round brings them.
   */
  roundShort(items: readonly string[]): void {
    this.runner?.shortOf(items);
  }

  /** The round failed: the running section's scaffold blocks down, as a stop would (paused when pre-empted). */
  async cleanup(reason: string): Promise<RunnerEnd> {
    const r = this.runner;
    if (!r) return { state: 'stopped', reason };
    const end = await r.cleanup(reason);
    if (end.state !== 'paused') this.close();
    return end;
  }

  /** A work that only runs cleanup (a process of its own: the body moves). */
  cleaner(reason: string): BuildWork {
    return cleanerWork(this, () => this.cleanup(reason));
  }

  scaffoldsOut(): number {
    return this.runner?.scaffoldsOut() ?? 0;
  }

  /**
   * A restart left the bot on a scaffold column of the run before: it digs that column down under its feet first (a
   * plan of one descend step), before any section is planned from up there.
   */
  private async offColumn(): Promise<RunnerEnd> {
    const p = this.d.position();
    if (!p) return { state: 'done' };
    const f = { x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) };
    const i = this.leftovers.findIndex((s) => s.spec.box!.min.x === f.x && s.spec.box!.min.z === f.z && s.spec.box!.max.y === f.y - 1);
    if (i < 0) return { state: 'done' };
    const sec = this.leftovers[i]!;
    const box = sec.spec.box!;
    const height = box.max.y - box.min.y + 1;
    this.log.info(`build: on a scaffold column left by the run before (${height} high): digging down first`);
    const plan: Plan = { spec: sec.spec, steps: [{ op: 'descend', base: { ...box.min }, height }], work: 0, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials: {}, ms: 0 };
    const r = this.d.runner(plan, {});
    this.side = r;
    let end: RunnerEnd;
    try {
      end = await r.run();
    } finally {
      this.side = undefined;
    }
    if (end.state === 'done') {
      for (let y = box.min.y; y <= box.max.y; y++) {
        const c = { x: box.min.x, y, z: box.min.z };
        const b = this.d.world.blockAt(c);
        if (!b || b.boxes.length === 0) this.d.progress?.scaffold(c, false);
      }
      sec.ran = true;
      sec.work = 0;
      // its section has nothing left to dig
      sec.cells = 0;
      this.sections.splice(this.sections.indexOf(sec), 1);
      this.leftovers.splice(i, 1);
    }
    return end;
  }

  private close(): void {
    const r = this.runner;
    if (!r) return;
    const sec0 = this.sections[this.index];
    // Track B19 (decision 0148): an entry this runner's cells settle is dropped from the ones before (a snow cell found
    // melted with other states, then topped up: the end line listed it still)
    const redone = new Set<string>();
    const kept = new Set([...r.stats.skipped, ...(r.stats.wrong ?? [])].map((x) => key(x.pos)));
    for (const st of r.plan.steps) if (st.op === 'place' && !kept.has(key(st.pos))) redone.add(key(st.pos));
    if (redone.size && this.agg.wrong?.length) this.agg.wrong = this.agg.wrong.filter((w) => !redone.has(key(w.pos)));
    this.noteServed(r); // Track B22
    for (const k of r.noBases) this.noBases.add(k); // Track B26
    if (sec0 && !sec0.cleanup) {
      this.keptSeen.blocks += r.remainingNeed().kept; // Track B27
      this.keptSeen.sections++;
    }
    // a left scaffold dug is not the build's work: its time counts, its digs do not (nor a drain's, nor a redo's places)
    addStats(this.agg, workOf(sec0, r.stats));
    if (sec0?.undone) this.placedAgain += r.stats.placed; // Track B19
    for (const w of r.stats.wrong ?? []) {
      const s = r.plan.steps.find((x) => x.op === 'place' && key(x.pos) === key(w.pos));
      if (s?.op === 'place' && s.pl) this.wants.set(key(w.pos), { ...s.pl.final, ...s.pl.derived });
    }
    this.steps += r.plan.steps.length;
    this.plan.scaffolds += r.plan.scaffolds;
    this.plan.scaffoldPeak = Math.max(this.plan.scaffoldPeak, r.plan.scaffoldPeak);
    const sec = this.sections[this.index];
    if (sec) sec.ran = true;
    this.runner = undefined;
  }

  /** Track B22: a place section whose every cell is marked done or holds its block already (read now; unknown: not). */
  private nothingLeft(s: JobSection): boolean {
    const k = this.plan.spec.kind;
    if (k === 'clear' || k === 'replace' || s.cleanup || s.drain || s.water || !s.spec.places.length) return false;
    const pr = this.d.progress;
    const open = s.spec.places.filter((p) => !pr?.has(p.pos));
    if (open.length && BuildJob.inPlace(open, this.d.world).length !== open.length) return false;
    // (in place with no mark: done, marked, and counted as found so the total stays; those in place when the job began
    // are out of the total already)
    for (const p of open) pr?.mark(p.pos);
    if (!s.sweep && !s.again && !s.undone && !s.redo) this.found += Math.max(0, open.length - (s.there ?? 0));
    return true;
  }

  /**
   * Track B22: a column's own step skipped (the bot pushed off it: `descend: waited: no stand in reach`, `pillar: column:
   * wait:no stand in reach`) is no cell of the build: the cells it served are skipped on their own. One whose scaffold a
   * cleanup section dug since, or that the build hides, misses no block: it leaves the skipped list (the end line said
   * `2 skipped; missing: 2 block` for an art placed whole, blocksdiff 0).
   */
  private dropCleanedDescends(): void {
    this.agg.skipped = this.agg.skipped.filter((k) => {
      if (!columnStep(k.reason)) return true;
      // every cell the column was put up for placed (or no cell of the build): else it stays a skip
      if ((this.served.get(key(k.pos)) ?? []).some((c) => !this.placedNow(c))) return true;
      if (this.keptCells.has(key(k.pos))) return false;
      const b = this.d.world.blockAt(k.pos);
      return b === undefined || THROWAWAY_BLOCKS.includes(blockId(b.name));
    });
  }

  /** Track B22: the build cells each skipped column step was for (its plan's places from that column's top). */
  private readonly served = new Map<string, Cell[]>();
  /** Track B26: column bases a run gave up for their head room (runner.ts noBases): no later plan puts a column there. */
  private readonly noBases = new Set<string>();
  private wantedOf: Map<string, string> | undefined;

  private noteServed(r: BuildRunner): void {
    for (const k of r.stats.skipped) {
      if (!columnStep(k.reason)) continue;
      const cells = this.served.get(key(k.pos)) ?? [];
      for (const st of r.plan.steps) if (st.op === 'place' && st.top?.x === k.pos.x && st.top.z === k.pos.z) cells.push(st.pos);
      this.served.set(key(k.pos), cells);
    }
  }

  /** Track B22: a build cell holds its block now (the progress saw it placed, or the world has the file's block there). */
  private placedNow(c: Cell): boolean {
    if (this.d.progress?.has(c)) return true;
    this.wantedOf ??= new Map(this.plan.spec.places.map((p) => [key(p.pos), blockId(p.name)]));
    const want = this.wantedOf.get(key(c));
    if (want === undefined) return true; // (no cell of the build now)
    const b = this.d.world.blockAt(c);
    return b !== undefined && blockId(b.name) === want;
  }

  /** Track B22 (decision 0160): a map art's end check: columns checked, fixed, still wrong, not read. */
  pixels: { checked: number; fixed: number; wrong: number; unread: number; made?: { from: string; to: string; n: number }[] } | undefined;
  private pixelFix = new Set<string>();
  /** Track B31: the columns fixed whose pixel the plan builds as another block (BuildBlock.was), with the file's block. */
  private readonly stableFix = new Map<string, { from: string; to: string }>();

  /**
   * Track B30 (decision 0160 addendum): what the end check read in its last round: the cells counted done read, the
   * walks to the parts not loaded, the done cells holding another block (left), the ones it could not read.
   */
  endRead: { read: number; walks: number; other: number; unread: number } | undefined;
  /** Track B30: end check rounds that placed or dug something (at most END_ROUNDS - 1; the last one counts). */
  private endRounds = 0;
  /** Track B30: the end check's walks to parts not loaded, over all its rounds (the end line says them). */
  private endWalks = 0;
  /**
   * Track B30: what each part read gave, kept across the pauses the walks make (each part is read once a round) and
   * across rounds: a round reads again only the parts the sections since then changed and those it could not read.
   */
  private readonly endReads = new Map<string, EndRound>();
  /** Track B30: the parts the running round walked to (read then as they are); undefined between rounds. */
  private endWalked: Set<string> | undefined;
  /** Track B30: the sections run before the last round read the build (those from here on changed it since). */
  private endFrom = 0;
  /** Track B30: the build's cells by part (TILE_SIDE x TILE_SIDE columns), with the column tops of a map art. */
  private endParts: Map<string, EndPart> | undefined;

  private partsOf(): Map<string, EndPart> {
    if (this.endParts) return this.endParts;
    const parts = new Map<string, EndPart>();
    const part = (c: Cell): EndPart => {
      const k = partOf(c);
      let p = parts.get(k);
      if (!p) parts.set(k, (p = { cells: [], tops: [] }));
      return p;
    };
    for (const r of this.resolved().values()) part(r.block.pos).cells.push(r);
    if (this.plan.spec.map) {
      const tops = new Map<string, BuildBlock>();
      for (const b of this.plan.spec.places) {
        const k = `${b.pos.x},${b.pos.z}`;
        const t = tops.get(k);
        if (!t || b.pos.y > t.pos.y) tops.set(k, b);
      }
      for (const t of tops.values()) part(t.pos).tops.push(t);
    }
    this.endParts = parts;
    return parts;
  }

  /** Track B30: every cell a part reads is known (its chunk loaded). */
  private partKnown(p: EndPart): boolean {
    const pr = this.d.progress;
    const known = (c: Cell): boolean => {
      const w = this.d.world.blockAt(c);
      return w !== undefined && w.name !== 'unknown';
    };
    return p.cells.every((r) => !pr?.has(r.block.pos) || known(r.block.pos)) && p.tops.every((t) => known(t.pos));
  }

  /**
   * Track B30 (decision 0160 addendum): one part read. Each cell the progress marks done: gone (air or a liquid where its
   * block was, a layered cell with fewer than the file) is placed again, another block is left and counted, a cell not
   * known is counted as not read. A map art's column tops too (decision 0160): a block over a top is dug, a top missing
   * or wrong is placed again.
   */
  private readPart(p: EndPart, st: EndRound): void {
    const pr = this.d.progress;
    // a map art's column tops first (decision 0160): a top fixed by the pixel check is no cell left below
    const highest = this.box.max.y + PIXEL_ABOVE;
    const res = this.resolved();
    // (Track B31: a top right by its map colour, another block than the file's: no cell holding another block)
    const right = new Set<string>();
    for (const t of p.tops) {
      const b = this.d.world.blockAt(t.pos);
      if (!b || b.name === 'unknown') {
        st.pxUnread++;
        continue;
      }
      st.checked++;
      for (let y = t.pos.y + 1; y <= highest; y++) {
        const c = { x: t.pos.x, y, z: t.pos.z };
        const a = this.d.world.blockAt(c);
        if (a && a.boxes.length > 0 && !isLiquid(a)) st.above.push(c);
      }
      const want = res.get(key(t.pos))?.placement;
      // Track B31 (decision 0160 addendum 2): by its map colour (mapart.ts pixelRight): grass on a dirt pixel is wrong (green
      // on the map, dirt is brown; sameBlock takes it for the dirt placed, a house's rule), a block of the same colour right
      if (!want || !(pixelRight(want.name, b.name) || pixelRight(want.placed, b.name))) {
        st.wrong.set(key(t.pos), t);
        if (!isAirName(b.name) && b.boxes.length > 0) st.above.push(t.pos); // dug first, then placed
      } else right.add(key(t.pos));
    }
    for (const { block, placement: pl } of p.cells) {
      const k = key(block.pos);
      // (Track B33: the cells held, holding another block, are read too: one that holds its block now is done)
      const held = this.held.has(k);
      if (!held && !pr?.has(block.pos)) continue;
      const w = this.d.world.blockAt(block.pos);
      if (!w || w.name === 'unknown') {
        st.unread++;
        continue;
      }
      st.read++;
      // (the build's water and its snow have checks of their own: drainEnd, addMelted; a wrong top is the pixel check's)
      if (pl.water || melts(pl) || st.wrong.has(k)) continue;
      if (right.has(k)) {
        if (held) this.heldDone(block.pos);
        continue;
      }
      const lf = layerFill(pl, w);
      const other = (): void => {
        st.other++;
        st.others.set(k, { pos: block.pos, name: blockId(w.name) });
      };
      if (lf) {
        if (lf.fill === 'low') st.gone.set(k, block);
        else if (lf.fill === 'high') other(); // (Track B33: more layers than the file: another block, as the plan has it)
        else if (held) this.heldDone(block.pos);
        continue;
      }
      // (Track B42: a double slab's cell with one slab, a slab on the wrong half: placed again, not done by the name)
      if (slabShort(pl, w)) {
        st.gone.set(k, block);
        continue;
      }
      if (sameBlock(pl.name, w.name) || sameBlock(pl.placed, w.name)) {
        if (held) this.heldDone(block.pos);
        continue;
      }
      if (isAirName(w.name) || w.boxes.length === 0) st.gone.set(k, block);
      else other();
    }
  }

  /** `n` cells counted placed are not (gone, or another block in them): off the placed count, this run's first. */
  private offPlaced(n: number): void {
    const fromRun = Math.min(this.agg.placed, n);
    this.agg.placed -= fromRun;
    this.agg.processed = Math.max(0, this.agg.processed - fromRun);
    this.baseGone = Math.min(this.base, this.baseGone + n - fromRun);
  }

  /** Track B33: a held cell (another block in it) read holding its block: done (marked, counted with the cells found). */
  private heldDone(c: Cell): void {
    if (!this.held.delete(key(c))) return;
    this.d.progress?.mark(c);
    this.found++;
  }

  /**
   * Track B33 (decision 0160 addendum 4): the cells of the build holding another block at the end, left as they are:
   * what the end check's last round read (the world now where it read none: a job with no progress).
   */
  heldCells(): HeldCell[] {
    if (this.endOthers) return this.endOthers;
    return heldNow(this.d.world, this.plan.spec.places, [...this.held.values()]);
  }

  /** Track B33: the end check's last round: the cells holding another block it read. */
  private endOthers: HeldCell[] | undefined;

  /**
   * Track B30 (decision 0160 addendum): the end check of every place build, before it says done. Every cell the progress
   * marks done is read, and a map art's column tops (decision 0160's pixel check), part by part (TILE_SIDE x TILE_SIDE
   * columns): the parts loaded first, then each part not loaded is walked near (the nearest first) and read right after
   * its walk, with every other part that has loaded by then. What a part gave is kept in the job across the pauses the
   * walks make (a walk is a trip of the build's that pauses its process: the check before this gave up at the first
   * one and the build ended `done` with no `map pixels:` line). The cells gone are placed again, a block over a top is
   * dug, by sections of their own; the check then reads again, at most END_ROUNDS rounds; the last round's counts are
   * the end line's (changedNote). `paused` (the job goes on with the check when it runs again), `added` (sections to
   * run), `none` (read: nothing to do, or the rounds are spent).
   */
  private async endCheck(): Promise<'paused' | 'added' | 'none'> {
    const spec = this.plan.spec;
    if (spec.kind === 'clear' || spec.kind === 'replace' || (!this.d.progress && !spec.map)) return 'none';
    const parts = this.partsOf();
    const reads = this.endReads;
    if (!this.endWalked) {
      // a new round: the parts the sections run since the last read changed are read again (the first round: all)
      for (const sec of this.sections.slice(this.endFrom)) {
        for (const b of sec.spec.places) reads.delete(partOf(b.pos));
        for (const c of sec.drain ?? []) reads.delete(partOf(c));
        // Track B32: and the parts a section dug in (a pixel round's digs, a scaffold column's, a clear's box): kept from
        // the round before, a part whose blocks over its tops were all dug still said them `still wrong` (51 on the
        // Realm's line, 10 the next time while /testforblock read every one of them air)
        for (const c of sec.spec.digs ?? []) reads.delete(partOf(c));
        if (sec.spec.box && !sec.spec.digs) for (const k of partsOver(sec.spec.box)) reads.delete(k);
      }
      // Track B32: every part loaded now is read again (no walk: what a climb, a fall or a player left there since is seen)
      for (const [k, p] of parts) if (reads.has(k) && this.partKnown(p)) reads.delete(k);
      this.endFrom = this.sections.length;
      this.endWalked = new Set();
    }
    const walked = this.endWalked;
    const epoch = this.epoch;
    for (;;) {
      // the parts loaded now (and those walked to already, as they are: what is still not known is not read)
      let n = 0;
      for (const [k, p] of parts) {
        if (reads.has(k) || (!walked.has(k) && !this.partKnown(p))) continue;
        const r = endRead0();
        this.readPart(p, r);
        reads.set(k, r);
        n += p.cells.length + p.tops.length;
        if (n >= 4096) {
          n = 0;
          await new Promise<void>((r) => setImmediate(r)); // (a 2 x 2 art is 119 000 cells: the event loop gets its turn)
          if (epoch !== this.epoch) return 'paused';
        }
      }
      // the nearest part not loaded: walked near (its middle, within the build's box), then read
      const me = this.d.position() ?? this.box.min;
      let next: { k: string; at: Cell; d: number } | undefined;
      for (const k of parts.keys()) {
        if (reads.has(k)) continue;
        const [px, pz] = k.split(',').map(Number) as [number, number];
        const at = { x: Math.min(this.box.max.x, Math.max(this.box.min.x, px * TILE_SIDE + TILE_SIDE / 2)), y: this.box.min.y, z: Math.min(this.box.max.z, Math.max(this.box.min.z, pz * TILE_SIDE + TILE_SIDE / 2)) };
        const d = Math.hypot(at.x + 0.5 - me.x, at.z + 0.5 - me.z);
        if (!next || d < next.d) next = { k, at, d };
      }
      if (!next) break;
      walked.add(next.k);
      this.endWalks++;
      this.log.info(`build: end check: the part at ${next.at.x} ${next.at.z} is not loaded (${Math.round(next.d)} blocks away): walking near it to read it`);
      await this.go(next.at, 'to read the build for its end check', { r: END_NEAR });
      if (epoch !== this.epoch) return 'paused';
    }
    const walks = walked.size;
    this.endWalked = undefined;
    // the round's counts: every part's last read
    const st = endRead0();
    for (const [k, r] of reads) {
      st.read += r.read;
      st.other += r.other;
      st.unread += r.unread;
      st.checked += r.checked;
      st.pxUnread += r.pxUnread;
      for (const [c, b] of r.gone) st.gone.set(c, b);
      for (const [c, b] of r.wrong) st.wrong.set(c, b);
      for (const [c, h] of r.others) st.others.set(c, { ...h }); // (Track B33)
      st.above.push(...r.above);
      if (r.unread || r.pxUnread) reads.delete(k); // (read again by a round after this one)
    }
    // (a cell read gone before a pause may have been placed since: a section check's, a resume's; read again)
    const stillGone = (b: BuildBlock): boolean => {
      const w = this.d.world.blockAt(b.pos);
      const pl = this.resolved().get(key(b.pos))?.placement;
      if (!w || w.name === 'unknown' || !pl) return true;
      const lf = layerFill(pl, w);
      return lf ? lf.fill === 'low' : slabShort(pl, w) || !(sameBlock(pl.name, w.name) || sameBlock(pl.placed, w.name));
    };
    for (const [k, b] of st.gone) if (!stillGone(b)) st.gone.delete(k);
    // Track B33 (decision 0160 addendum 4): the cells read holding another block, read again (a read kept from before a
    // pause is old): one holding its block now is done, an empty one is placed; a cell counted done that holds another
    // block comes off the placed count and is held (in the total, never placed: `placed` counts only what is right;
    // before, the line said `264 / 264 placed` over 3 cells of stone)
    let unmarked = 0;
    for (const [k, h] of st.others) {
      const w = this.d.world.blockAt(h.pos);
      if (!w || w.name === 'unknown') continue;
      const r = this.resolved().get(k);
      const lf = r ? layerFill(r.placement, w) : undefined;
      if (r && !slabShort(r.placement, w) && (lf ? lf.fill === 'done' : sameBlock(r.placement.name, w.name) || sameBlock(r.placement.placed, w.name))) {
        st.others.delete(k);
        this.heldDone(h.pos);
        continue;
      }
      if (r && (isAirName(w.name) || w.boxes.length === 0 || lf?.fill === 'low' || slabShort(r.placement, w))) {
        st.others.delete(k);
        st.gone.set(k, r.block);
        continue;
      }
      h.name = blockId(w.name);
      if (this.d.progress?.has(h.pos)) {
        this.d.progress.unmark(h.pos);
        unmarked++;
      }
      this.held.set(k, h.pos);
    }
    st.other = st.others.size;
    this.endOthers = [...st.others.values()];
    if (unmarked) this.offPlaced(unmarked);
    // Track B32: a block over a top and a wrong top a part's read found are read again too (a read kept from a round
    // before, of a part not loaded now, is what it last read): the counts, `still wrong` with them, are of the world now
    const known = (c: Cell): BlockLike | undefined => {
      const w = this.d.world.blockAt(c);
      return w && w.name !== 'unknown' ? w : undefined;
    };
    const tops = new Set(st.wrong.keys());
    for (const [k, t] of st.wrong) {
      const w = known(t.pos);
      const want = this.resolved().get(k)?.placement;
      if (w && want && (pixelRight(want.name, w.name) || pixelRight(want.placed, w.name))) st.wrong.delete(k);
    }
    st.above = st.above.filter((c) => {
      const w = known(c);
      if (!w) return true;
      // (a wrong top is in both lists: dug first while it is still wrong)
      if (tops.has(key(c))) return st.wrong.has(key(c)) && !isAirName(w.name) && w.boxes.length > 0;
      return w.boxes.length > 0 && !isLiquid(w);
    });
    const gone = [...st.gone.values()];
    const wrong = [...st.wrong.values()];
    const above = st.above;
    const last = this.endRounds >= END_ROUNDS - 1;
    const one = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;
    this.endRead = { read: st.read, walks: this.endWalks, other: st.other, unread: st.unread };
    this.log.info(`build: end check: ${one(st.read, 'cell')} read${walks ? ` (${one(walks, 'walk')} to parts not loaded)` : ''}: ${gone.length} gone, ${st.other} another block (left as it is), ${st.unread} not read (not loaded)`);
    if (spec.map) {
      const badCols = new Set([...above.map((c) => `${c.x},${c.z}`), ...wrong.map((b) => `${b.pos.x},${b.pos.z}`)]);
      const bad = badCols.size;
      // (Track B32: a column a round set out to fix and read wrong again after it is not counted fixed)
      const fixedBefore = [...this.pixelFix].filter((c) => !badCols.has(c)).length;
      const made = this.madeOf();
      this.pixels = { checked: st.checked, fixed: fixedBefore, wrong: last ? bad : 0, unread: st.pxUnread, ...(made.length ? { made } : {}) };
      if (!above.length && !wrong.length) this.log.info(`build: map pixels: ${st.checked} checked, ${fixedBefore} fixed, ${st.pxUnread} not read (not loaded)`);
      else if (last) this.log.info(`build: map pixels: ${st.checked} checked, ${fixedBefore} fixed, ${bad} still wrong after ${END_ROUNDS} rounds, ${st.pxUnread} not read`);
    }
    if (!gone.length && !above.length && !wrong.length) return 'none';
    // (gone cells share the section check's end rounds, UNDONE_END_ROUNDS: a cell broken again after each is left and
    // said, never placed in a loop; a map art's tops have the pixel rounds, END_ROUNDS)
    const undoneAll = gone.filter((b) => !st.wrong.has(key(b.pos)));
    const undoneSpent = this.undoneEndRounds >= UNDONE_END_ROUNDS;
    const undone = undoneSpent ? [] : undoneAll;
    if (undoneSpent) this.goneAgain = Math.max(this.goneAgain, undoneAll.length);
    const pixelsNow = !last && (above.length > 0 || wrong.length > 0);
    if (!pixelsNow && !undone.length) return 'none';
    if (pixelsNow) this.endRounds++;
    if (undone.length) this.undoneEndRounds++;
    if (pixelsNow) {
      for (const c of above) this.pixelFix.add(`${c.x},${c.z}`);
      for (const b of wrong) {
        this.pixelFix.add(`${b.pos.x},${b.pos.z}`);
        // (Track B31: a pixel the plan builds as another block, fixed: it is that block now)
        if (b.was) this.stableFix.set(`${b.pos.x},${b.pos.z}`, { from: blockId(b.was), to: blockId(b.name) });
      }
      this.log.info(`build: map pixels: ${st.checked} checked: ${one(above.length, 'block')} over or in an art top to dig, ${one(wrong.length, 'top')} to place again (first at ${[...above, ...wrong.map((b) => b.pos)].slice(0, 3).map((c) => `${c.x} ${c.y} ${c.z}`).join(', ')})`);
    }
    const added: JobSection[] = [];
    // the cells to place again: the gone ones (undone since placed: counted by kind, as the section check does) and a
    // map art's wrong tops; the marked ones come off the placed count, which they go back on as they are placed
    const again = new Map<string, BuildBlock>();
    for (const b of undone) again.set(key(b.pos), b);
    if (pixelsNow) for (const b of wrong) again.set(key(b.pos), b);
    // (Track B33: a held cell found empty is placed, never counted undone since placed: it was never placed)
    const placedBefore = undone.filter((b) => !this.held.has(key(b.pos)));
    if (placedBefore.length) {
      const kinds = new Map<string, number>();
      for (const b of placedBefore) {
        const item = this.resolved().get(key(b.pos))!.placement.item;
        kinds.set(item, (kinds.get(item) ?? 0) + 1);
      }
      for (const [k, n] of kinds) this.undoneSince.set(k, (this.undoneSince.get(k) ?? 0) + n);
      this.log.info(`build: end check: ${one(placedBefore.length, 'cell')} counted done ${placedBefore.length === 1 ? 'is' : 'are'} gone (${[...kinds].map(([k, n]) => `${n} ${k}`).join(', ')}; first at ${placedBefore.slice(0, 3).map((b) => `${b.pos.x} ${b.pos.y} ${b.pos.z}`).join(', ')}): placed again`);
    }
    const blocks = [...again.values()];
    if (blocks.length) {
      // (the ones counted placed come off the count: marked in the progress, or all of them in a job without one)
      let marked = 0;
      for (const b of blocks) {
        // Track B32, Track B33: a held cell (its plan found another block there: the dirt top of an art built before, left
        // unmarked by a stop in the pixel round) is in the total already and was never counted placed: nothing comes off
        if (this.held.delete(key(b.pos))) continue;
        if (!this.d.progress) marked++;
        else if (this.d.progress.has(b.pos)) {
          this.d.progress.unmark(b.pos);
          marked++;
        }
      }
      this.offPlaced(marked);
    }
    const placeSection = (part: BuildBlock[]): JobSection => {
      const items = new Map<string, number>();
      for (const b of part) {
        const r = this.resolved().get(key(b.pos));
        // (a wrong top is dug first: all its items; a gone cell: what it lacks)
        if (r) for (const [k, v] of st.wrong.has(key(b.pos)) ? itemsUsed(r.placement) : itemsLeft(r.placement, this.d.world.blockAt(b.pos))) items.set(k, (items.get(k) ?? 0) + v);
      }
      return { spec: { kind: spec.kind, label: `${spec.label} [${undone.length ? 'end check' : 'pixels'}]`, places: part }, area: insideArea(boxOf(part.map((b) => b.pos))!, this.wholeBox(), this.box.min.y), cells: part.length, items, undone: true };
    };
    if (pixelsNow) {
      // Track B31: part by part (TILE_SIDE x TILE_SIDE columns, the nearest first, each beside the last): one section digs
      // the part's blocks over its tops and its wrong tops (highest first), the next places its tops again. A section a
      // column for the digs (cleanupSections) was a plan and a walk for each: on a resumed art every dirt pixel is one
      const all: ({ pos: Cell; dig: true } | { pos: Cell; block: BuildBlock })[] = [...above.map((c) => ({ pos: c, dig: true as const })), ...blocks.map((b) => ({ pos: b.pos, block: b }))];
      for (const part of tiles(all, this.box, this.d.position() ?? this.box.min, Infinity)) {
        const digs = part.filter((c) => 'dig' in c).map((c) => c.pos);
        const puts = part.flatMap((c) => ('block' in c ? [c.block] : []));
        for (let i = 0; i < digs.length; i += SECTION_CELLS) {
          const d = digs.slice(i, i + SECTION_CELLS);
          const box = boxOf(d)!;
          added.push({ spec: { kind: 'clear', label: `${spec.label} [pixels]`, places: [], box, digs: d }, area: insideArea(box, this.wholeBox(), Math.min(box.min.y, this.box.min.y)), cells: d.length, items: new Map(), cleanup: true });
        }
        for (let i = 0; i < puts.length; i += SECTION_CELLS) added.push(placeSection(puts.slice(i, i + SECTION_CELLS)));
      }
    } else if (blocks.length) {
      const box = boxOf(blocks.map((b) => b.pos))!;
      const groups = sparseBuild(this.plan.work, this.box) ? tiles(blocks, this.box, this.d.position() ?? box.min, SECTION_CELLS) : [blocks];
      for (const part of groups) added.push(placeSection(part));
    }
    this.sections.push(...added);
    return added.length ? 'added' : 'none';
  }

  /** Track B31: the pixels fixed that the plan builds as another block, by the file's block. */
  private madeOf(): { from: string; to: string; n: number }[] {
    const by = new Map<string, { from: string; to: string; n: number }>();
    for (const m of this.stableFix.values()) {
      const k = `${m.from}>${m.to}`;
      const e = by.get(k);
      if (e) e.n++;
      else by.set(k, { ...m, n: 1 });
    }
    return [...by.values()];
  }

  /** Track B22: the whole build's cells by column (the keep rule and the way down read them). */
  private columns: Map<string, number[]> | undefined;
  private keeper: Keeper | undefined;
  /** Track B22: scaffold blocks a run before left hidden under the build (left at the resume). */
  keptBefore = 0;
  /** Track B32: scaffold blocks still out in the world when the job ended (no dig got to them): the end line says them. */
  scaffoldLeft = 0;

  /** Track B22 (decision 0160): the keep rule for a section's area (undefined: off, a clear, a cleanup). */
  private keepRule(area: Area): PlanOptions['keep'] {
    const mode = this.d.keepMode?.() ?? 'off';
    const spec = this.plan.spec;
    if (mode === 'off' || (mode === 'map' && !spec.map)) return undefined;
    this.columns ??= columnsOf(spec);
    return keepRuleOf(spec, area, this.d.waterReady?.() ?? false, this.columns, this.keptList);
  }

  /** Track B22: a block of the build, or a scaffold cell it may leave (hidden), under a stand: the bot is up on the build. */
  private onBuildOf(): (c: Cell) => boolean {
    const spec = this.plan.spec;
    const sc = new Set((this.d.progress?.scaffoldCells() ?? []).map(key));
    return (c: Cell): boolean => {
      if (this.isBuildCell(c)) return true;
      if (spec.kind === 'clear' || spec.kind === 'replace') return false;
      return this.keptCells.has(key(c)) || sc.has(key(c));
    };
  }

  /** Track B22: scaffold cells left hidden under the build (the progress's runs and this run's). */
  private readonly keptCells = new Set<string>();
  private readonly keptList: number[][] = [];

  /** Track B22: `n` scaffold blocks from `base` up left hidden: remembered (and in the progress). */
  private keptRun(base: Cell, n: number, save = true): void {
    if (n <= 0) return;
    if (save) this.d.progress?.keep(base, n);
    this.keptList.push([base.x, base.y, base.z, n]);
    for (let k = 0; k < n; k++) this.keptCells.add(key(add(base, 0, k, 0)));
  }

  /** Track B22: the whole build's keep rule (any build: what it hides), for the way down and the leftovers. */
  private hiddenKeeper(): Keeper {
    const spec = this.plan.spec;
    this.columns ??= columnsOf(spec);
    this.keeper ??= new Keeper({ map: spec.map === true, cols: [...this.columns].map(([k, ys]) => [...k.split(',').map(Number), ...ys]), water: false });
    return this.keeper;
  }

  /** Track B22: scaffold cells left from before that the build hides, when its keep rule holds: left, forgotten. */
  private keptLeftovers(cells: readonly Cell[]): Cell[] {
    const mode = this.d.keepMode?.() ?? 'off';
    const spec = this.plan.spec;
    if (mode === 'off' || (mode === 'map' && !spec.map) || spec.kind === 'clear' || spec.kind === 'replace') return [];
    return cells.filter((c) => this.hiddenKeeper().may(c));
  }

  /**
   * Track B22: before a walk the job starts (to a section, back from a round, a fetch round's way home), the bot up on
   * the build with no walk down comes down first (the Realm: a round began on a strip 57 over the ground, the walk home
   * failed in 0 s and the build sat for hours). `force`: a walk from here already found no way (the dig is allowed then
   * even when the flood was cut). The reason when it could not, for the stop line.
   */
  private async downFirst(why: string, force = false): Promise<{ came: boolean; stuck?: string }> {
    if (!this.d.comeDown) return { came: false };
    const epoch = this.epoch;
    const r = await this.d.comeDown({ onBuild: this.onBuildOf(), force, digFirst: this.plan.spec.map === true, cancelled: () => epoch !== this.epoch });
    if (r.way !== 'none') {
      this.log.info(`build: down before ${why} (${r.way})`);
      return { came: true };
    }
    if (r.why && force) this.log.info(`build: not down before ${why}: ${r.why}`);
    return r.why && force ? { came: false, stuck: r.why } : { came: false };
  }

  /** Track B22: walks to the same goal that failed at once from the same cell (a stand in the air over the art). */
  private readonly instantFails = new Map<string, number>();
  /** Track B22: why the job stops (a walk that keeps failing at once from where the bot stands, no way down). */
  private stuck: string | undefined;
  /** Track B27 (runner.ts STUCK_WALKS): the runners' walks that found no way from one spot, kept over planning again. */
  private readonly noWay: NoWayWalks = { walks: 0, cut: false };

  /**
   * Track B22: the job's walks (approach): down first when up on the build; a walk that fails within a second without
   * moving the bot, twice from the same cell, comes down by force (dig) once more, then stops the job with the reason
   * instead of trying again in a loop (the Realm: `walking to section ... unreachable after 2 ticks` for every section).
   */
  private async go(to: Cell, why: string, o?: { r?: number }): Promise<boolean> {
    if (!this.d.approach) return false;
    await this.downFirst(why);
    const before = this.feetCell();
    const t0 = Date.now();
    const ok = await this.d.approach(to, { ...o, why }).catch(() => false); // (Track B27: `why` for the status)
    if (ok) return true;
    const after = this.feetCell();
    if (!before || !after || key(before) !== key(after) || Date.now() - t0 > 1500) return false;
    const k = `${key(before)}>${key(to)}`;
    const n = (this.instantFails.get(k) ?? 0) + 1;
    this.instantFails.set(k, n);
    if (n < 2) return false;
    const down = await this.downFirst(why, true);
    if (down.came) {
      this.instantFails.delete(k);
      return this.d.approach(to, { ...o, why }).catch(() => false);
    }
    if (down.stuck) this.stuck = `the walk ${why} fails at once from ${before.x} ${before.y} ${before.z} (${down.stuck})`;
    return false;
  }

  private async planSection(s: JobSection): Promise<Plan | 'paused' | undefined> {
    const start = this.d.position() ?? s.area.min;
    const t0 = performance.now();
    if (s.drain) {
      // Track B19 (decision 0148): the file's empty cells that hold liquid: a block into each and dug again (planDrain)
      const plan = planDrain(this.d.world, s.spec, s.drain, { ...this.d.options, start: { x: Math.floor(start.x), y: Math.floor(start.y), z: Math.floor(start.z) }, area: s.area });
      this.planMs += performance.now() - t0;
      s.work = 0;
      this.drained.left.push(...(plan.drain?.left ?? []));
      this.log.info(`build: drain of ${s.drain.length} liquid cell${s.drain.length === 1 ? '' : 's'} the file leaves empty: ${plan.drain?.filled ?? 0} to fill and dig again, ${plan.drain?.left.length ?? 0} out of reach`);
      return plan;
    }
    // (Track B31: not a map art's pixel digs: a wrong top a resume found another block, and left, is dug and placed again)
    const skip = this.left.size && (s.spec.kind === 'clear' || s.spec.kind === 'replace') && !s.spec.digs ? (c: Cell) => this.left.has(key(c)) : undefined;
    try {
      // Track B8 (decision 0133): a valley map art is planned free (a stand places every ready cell it reaches)
      const free = this.plan.spec.free ? { free: true } : {};
      // and its columns as high as the art needs (over buildColumnMax when that is lower)
      const col = this.plan.spec.column;
      const column = col && col > (this.d.options.maxColumn ?? 6) ? { maxColumn: col } : {};
      // Track B11: after a plan made again (cut off), the scaffold blocks of the plans before still out
      // (Track B13: or a climb's: any scaffold block the progress still has out)
      const left = !s.cleanup ? (this.d.progress?.scaffoldCells() ?? []) : [];
      // Track B13: a plan is made from this cell: cut off at it, the same plan is not made again (mayPlanAgain)
      if (!s.cleanup) this.planFrom = { cell: key({ x: Math.floor(start.x), y: Math.floor(start.y + 1e-3), z: Math.floor(start.z) }), done: this.doneOf(this.agg) };
      const ours = left.length ? { ours: new Set(left.map(key)) } : {};
      // Track B22 (decision 0160): the scaffold cells the finished build hides may stay
      const keep = this.keepRule(s.area);
      // Track B26: the column bases a run gave up for their head room are no column's again
      const noBases = this.noBases.size ? { noBases: new Set(this.noBases) } : {};
      // Track B28 (decision 0169): walkways (the setting), with the bucket carried or not
      const walkways = this.d.walkways?.() ? { walkways: { water: this.d.waterReady?.() ?? false } } : {};
      // Track B35 (decision 0171): the rising column (buildRise) only with a water bucket carried now
      const rise = this.d.options.rise !== undefined && !(this.d.waterReady?.() ?? false) ? { rise: undefined } : {};
      // Track B42: a section of a job keeps no stair of its own (its box is a slab of the clear's layers); Track B43: a
      // clear in several sections keeps one for the whole box, each section leaving and holding the steps in its layers,
      // the last (the lowest) digging it from the bottom up; another section (a sweep, a cleanup, a redo) keeps none
      let stair: Pick<PlanOptions, 'stair' | 'stairOf' | 'stairDig'> = this.sections.length > 1 ? { stair: false } : {};
      let area = s.area;
      if (this.clearParts?.has(s) && !skip && !this.left.size) {
        if (this.jobStair === undefined) this.jobStair = keptStair(this.d.world, this.box, { x: Math.floor(start.x), y: Math.floor(start.y + 1e-3), z: Math.floor(start.z) }) ?? null;
        const parts = [...this.clearParts];
        const last = parts[parts.length - 1] === s;
        if (this.jobStair) {
          stair = { stairOf: this.jobStair, stairDig: last };
          // (the last section's plan reads every step and the stand outside: its area the whole clear's)
          if (last) area = sectionArea(this.box, this.box.min.y);
        }
      }
      const planAt = (from: Cell): Promise<Plan> => this.d.plan(s.spec, { ...this.d.options, ...free, ...column, start: { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) }, area, ...(skip ? { skip } : {}), ...ours, ...(keep ? { keep } : {}), ...noBases, ...walkways, ...rise, ...stair });
      // Track B20 (decision 0149): cells no walk of the plan reaches from here: walked to by the navigator, planned again
      const epoch = this.epoch;
      const plan = s.cleanup ? await planAt(start) : await this.walkIn(await planAt(start), planAt);
      this.planMs += performance.now() - t0;
      if (epoch !== this.epoch) return 'paused'; // (nothing of it counted: planned again when the job goes on)
      // (Track B11: a section planned again: what its runner before did is its work too, not `already`)
      const before = s.before ?? 0;
      // Track B30: with the cells its plan skipped (out of reach, not loaded): they are this section's, and the sweep that
      // places them later is in no total (K9's strip ended `384 / 336 placed`: 48 cells past the loaded chunks)
      // Track B33 (decision 0160 addendum 4): and the cells its plan found holding another block: they stay in the total
      // (never counted placed; the end line says them). Before, a file build of 264 over 3 such cells ended `261 / 261`.
      // (a section in no total, the sweep's and the end check's: its cells are counted where they first were)
      const counted = !s.cleanup && !s.sweep && !s.redo && !s.undone && !s.uncounted;
      s.work = plan.work + this.cellSkips(s, plan) + before + (counted ? (plan.occupiedAt?.length ?? 0) : 0);
      if (s.cleanup) {
        const b = s.spec.box!;
        // (Track B31: a map art's pixel round digs a part's blocks over its tops and its wrong tops in one section)
        if (s.spec.digs) this.log.info(`build: map pixels: ${s.cells} block${s.cells === 1 ? '' : 's'} over or in the tops of the part at ${b.min.x} ${b.min.z} .. ${b.max.x} ${b.max.z}: ${plan.work} to dig, ${plan.skipped.length} out of reach`);
        else this.log.info(`build: scaffold left by the run before at ${b.min.x} ${b.min.y} ${b.min.z} (${s.cells} high): ${plan.work} to dig, ${plan.skipped.length} out of reach`);
        return plan;
      }
      // Track B32, Track B33: the cells its plan found holding another block are held (in the total, never placed) until
      // a plan places one (a map art's wrong top: the pixel round) or the end check reads it holding its block
      for (const c of plan.occupiedAt ?? []) this.held.set(key(c), c);
      for (const st of plan.steps) if (st.op === 'place') this.held.delete(key(st.pos));
      for (const x of plan.skipped) this.held.delete(key(x.pos));
      this.plan.already += before ? 0 : plan.already;
      // Track B22: cells a section's plan finds in place already (not marked: a placement a stop cut, a chunk not loaded
      // at the resume) are done: counted with the cells done before, so the total stays (it fell by them as each section
      // was planned)
      // (the cells the progress marks are in `base` already: only the unmarked ones)
      if (!before && !s.sweep && !s.again && !s.undone && !s.redo && plan.already) {
        const pr = this.d.progress;
        const marked = pr ? s.spec.places.filter((p) => pr.has(p.pos)).length : 0;
        this.found += Math.max(0, plan.already - marked - (s.there ?? 0));
      }
      this.plan.occupied += before ? 0 : plan.occupied;
      if (plan.higher && !before) this.plan.higher = (this.plan.higher ?? 0) + plan.higher; // Track B17
      this.plan.left = (this.plan.left ?? 0) + (plan.left ?? 0);
      if (plan.spared?.length) (this.plan.spared ??= []).push(...plan.spared); // Track RF35: the ender chests a clear leaves
      if (plan.skipped.length) this.agg.skipped.push(...plan.skipped);
      if (plan.unmade?.length) (this.plan.unmade ??= []).push(...plan.unmade);
      this.plan.stateful = (this.plan.stateful ?? 0) + (plan.stateful ?? 0);
      this.plan.turned = (this.plan.turned ?? 0) + (plan.turned ?? 0);
      this.plan.ms += plan.ms;
      this.log.info(`build: section ${this.index + 1} of ${this.sections.length} (${s.cells} cells${s.sweep ? ', the sweep' : s.late ? ', the last blocks' : ''}): ${plan.work} to do, ${plan.already} already, ${plan.skipped.length} skipped, ${plan.scaffolds} scaffolds (peak ${plan.scaffoldPeak}), ${plural(plan.steps.length, 'step')} in ${(performance.now() - t0).toFixed(0)} ms${plan.notes?.length ? `; ${plan.notes.join('; ')}` : ''}`);
      return plan;
    } catch (e) {
      // a section that cannot be planned is skipped whole (the rest goes on)
      this.log.warn(`build: section ${this.index + 1} of ${this.sections.length} not planned: ${e instanceof Error ? e.message : String(e)}`);
      s.work = 0;
      this.agg.skipped.push({ pos: s.area.min, reason: `section ${this.index + 1} not planned` });
      return undefined;
    }
  }

  /**
   * Track B9 (decision 0134): the cells a section skipped as it ran (its plan's own skips wait for the sweep), planned
   * once more right after it, before the next section: a later section stands on them. Four ceiling cells a run skipped
   * (`no stand in reach`, the scaffold for them unreachable) left a hole beside the stairs' top, and the section over
   * that ceiling planned 413 of its 3 222 cells skipped instead of 122.
   */
  private tryAgain(skipped: readonly { pos: Cell; reason: string }[], depth = 0, owner?: { sec: JobSection; skips: ReadonlySet<string> }): void {
    const spec = this.plan.spec;
    if (spec.kind === 'clear' || spec.kind === 'replace') return;
    const keys = new Set(skipped.map((s) => key(s.pos)));
    const blocks = spec.places.filter((p) => keys.has(key(p.pos)) && !this.d.progress?.has(p.pos));
    const b = boxOf(blocks.map((p) => p.pos));
    if (!b) return;
    const done = new Set(blocks.map((p) => key(p.pos)));
    this.agg.skipped = this.agg.skipped.filter((s) => !done.has(key(s.pos)));
    // Track B22: the cells its runner skipped leave the section's work for the new one's (the total counted them twice:
    // `4484 / 4485 placed` for an art of 4 484 cells placed whole)
    if (owner) {
      const n = blocks.filter((p) => owner.skips.has(key(p.pos))).length;
      if (n) owner.sec.work = Math.max(0, (owner.sec.work ?? owner.sec.cells) - n);
    }
    this.log.info(`build: one more try for the ${blocks.length} cell${blocks.length === 1 ? '' : 's'} section ${this.index} skipped, before the next`);
    // (Track B30: the skips of a section in no total, the sweep's: counted where they first were, not again here)
    const o = owner?.sec;
    const uncounted = !!o && (o.sweep === true || o.cleanup === true || o.drain !== undefined || o.redo === true || o.undone === true || o.uncounted === true);
    this.sections.splice(this.index, 0, { spec: { kind: spec.kind, label: `${spec.label} [again]`, places: blocks }, area: insideArea(b, this.wholeBox(), this.box.min.y), cells: blocks.length, items: new Map(), again: true, ...(depth ? { depth } : {}), ...(uncounted ? { uncounted } : {}) });
  }

  /**
   * Track B30: the cells of the section its plan skipped (a column's own step is no cell): in its work, so the total
   * holds every cell once (the sweep, which places them later, is in no total; nor are a cleanup's or a drain's).
   */
  private cellSkips(s: JobSection, plan: Plan): number {
    if (s.cleanup || s.drain || s.sweep) return 0;
    const k = this.plan.spec.kind;
    const mine = k === 'clear' || k === 'replace' ? undefined : new Set(s.spec.places.map((p) => key(p.pos)));
    const seen = new Set<string>();
    for (const x of plan.skipped) {
      if (columnStep(x.reason)) continue;
      const kk = key(x.pos);
      if (!mine || mine.has(kk)) seen.add(kk);
    }
    return seen.size;
  }

  /** One more try for the cells the sections skipped (once): sections of their own. False when there is nothing to try. */
  private addSweep(): boolean {
    if (this.sections.some((s) => s.sweep)) return false;
    const retry = this.agg.skipped.filter((s) => !s.reason.endsWith('not planned'));
    if (retry.length === 0) return false;
    const spec = this.plan.spec;
    const keys = new Set(retry.map((s) => key(s.pos)));
    const added: JobSection[] = [];
    if (spec.kind === 'clear' || spec.kind === 'replace') {
      const b = boxOf(retry.map((s) => s.pos))!;
      for (let y = b.max.y; y >= b.min.y; y--) {
        const layer = { min: { ...b.min, y }, max: { ...b.max, y } };
        const n = retry.filter((s) => s.pos.y === y).length;
        if (n) added.push({ spec: { ...spec, label: `${spec.label} [sweep]`, places: [], box: layer }, area: sectionArea(layer, spec.box?.min.y ?? b.min.y), cells: n, items: new Map(), sweep: true });
      }
    } else {
      const blocks = spec.places.filter((p) => keys.has(key(p.pos)));
      const b = boxOf(blocks.map((p) => p.pos));
      if (!b) return false;
      // Track B7: a sparse build's sweep in tiles too (one section over the whole footprint plans for minutes)
      const parts = sparseBuild(this.plan.work, this.box) ? tiles(blocks, this.box, this.d.position() ?? b.min, SECTION_CELLS) : Array.from({ length: Math.ceil(blocks.length / SECTION_CELLS) }, (_, i) => blocks.slice(i * SECTION_CELLS, (i + 1) * SECTION_CELLS));
      for (const part of parts) {
        added.push({ spec: { kind: spec.kind, label: `${spec.label} [sweep]`, places: part }, area: insideArea(boxOf(part.map((p) => p.pos))!, this.wholeBox(), this.box.min.y), cells: part.length, items: new Map(), sweep: true });
      }
    }
    if (!added.length) return false;
    // what the sweep does not do again stays skipped (its runner lists it)
    this.agg.skipped = this.agg.skipped.filter((s) => !keys.has(key(s.pos)) || s.reason.endsWith('not planned'));
    this.log.info(`build: one more try for ${retry.length} skipped cell${retry.length === 1 ? '' : 's'}`);
    this.sections.push(...added);
    return true;
  }

  /**
   * Track B8 (decision 0133): at the end of a free (map art) build, the scaffold blocks the progress still has out in the
   * world (a section left them out of reach) are dug by sections of their own, once: none stays to show on the map.
   */
  /**
   * Track B11 (decision 0136): after a section was planned again (cut off), the scaffold blocks of the plans before
   * that the sections dug `first` did not reach are dug before the sweep, once: by then the bot is back in the build,
   * and the sweep places the target cells they stood in (the plan skipped those: PlanOptions.ours).
   */
  private addLeftOut(): boolean {
    // Track B13: after any run (not only one planned again): a scaffold block a section left out of reach is tried
    // once more at the end, from where the bot stands then
    if (this.leftOut || !this.d.progress) return false;
    this.leftOut = true;
    const out = this.d.progress.scaffoldCells().filter((c) => {
      const b = this.d.world.blockAt(c);
      return b !== undefined && THROWAWAY_BLOCKS.includes(blockId(b.name)) && !this.d.progress!.has(c);
    });
    if (!out.length) return false;
    this.log.info(`build: ${out.length} scaffold block${out.length === 1 ? '' : 's'} of a plan made again still out: dug before the last tries`);
    this.sections.push(...cleanupSections(out, this.plan.spec.label, this.box.min.y, this.wholeBox()));
    return true;
  }

  private leftOut = false;

  private addCleanup(): boolean {
    if (!this.plan.spec.free || this.cleaned || !this.d.progress) return false;
    this.cleaned = true;
    let out = this.d.progress.scaffoldCells().filter((c) => {
      const b = this.d.world.blockAt(c);
      return b !== undefined && THROWAWAY_BLOCKS.includes(blockId(b.name));
    });
    // Track B22 (decision 0160): those the build hides stay
    const kept = new Set(this.keptLeftovers(out).map(key));
    if (kept.size) {
      for (const c of out)
        if (kept.has(key(c))) {
          this.d.progress.scaffold(c, false);
          this.keptRun(c, 1);
        }
      out = out.filter((c) => !kept.has(key(c)));
      this.agg.scaffoldsKept = (this.agg.scaffoldsKept ?? 0) + kept.size;
      this.log.info(`build: ${kept.size} scaffold block${kept.size === 1 ? '' : 's'} left in the world hidden under the build: left`);
    }
    if (!out.length) return false;
    this.log.info(`build: ${out.length} scaffold block${out.length === 1 ? '' : 's'} left in the world: dug at the end`);
    this.sections.push(...cleanupSections(out, this.plan.spec.label, this.box.min.y));
    return true;
  }

  /** States that follow the neighbours read again at the end: a fence beside a later section is right by now. */
  private recheck(): void {
    if (!this.agg.wrong?.length) return;
    this.agg.wrong = this.agg.wrong.filter((w) => {
      const want = this.wants.get(key(w.pos));
      const now = this.d.world.blockAt(w.pos);
      // Track B19 (decision 0148): a snow cell with fewer layers than the file is the snow note's (melted), not a state
      // left wrong: found melted, topped up by a melt round and melted again, it was listed `with other states` too
      if (now && melts(w.name) && sameBlock(w.name, now.name)) {
        const pl = this.placementAt(w.pos);
        const lf = pl ? layerFill(pl, now) : undefined;
        if (lf?.fill === 'done' || lf?.fill === 'low') return false; // (a low one is counted as melted again: addMelted)
      }
      if (!want || !now || !sameBlock(w.name, now.name)) return true;
      const diff = stateDiff(want, now.states);
      if (diff.length === 0) return false;
      w.diff = diff;
      return true;
    });
  }

  /**
   * Track B20 (decision 0149): a section's plan holds from where the bot stood, and its walks stay inside the section's
   * area and climb no more than a block: cells whose stands no such walk reaches are skipped (`no stand in reach`),
   * where the navigator would get there (round the area, up a stair the plan does not climb, through a gap). On the
   * Realm a house's last section, its pond of 98 water cells, was planned while the bot stood outside the finished house
   * after a round at home, and every cell was skipped; the cells of one wall's log floor too. Here the bot walks to the
   * nearest stand that would place one of them (Plan.unreached) and the section is planned again from there, while each
   * walk moves the bot and each plan reaches more (at most WALK_IN_TRIES walks). The plan from where the bot stands last
   * is the section's (a plan holds from where it was made).
   */
  private async walkIn(plan: Plan, again: (from: Cell) => Promise<Plan>): Promise<Plan> {
    if (!this.d.approach) return plan;
    let cur = plan;
    const tried = new Set<string>();
    const epoch = this.epoch;
    for (let i = 0; i < WALK_IN_TRIES && cur.unreached?.length && epoch === this.epoch; i++) {
      const me = this.feetCell();
      if (!me) break;
      const to = cur.unreached
        .map((u) => u.stand)
        .filter((c) => !tried.has(key(c)))
        .sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z) - Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z))[0];
      if (!to) break;
      tried.add(key(to));
      const n = cur.unreached.length;
      const first = cur.unreached[0]!.pos;
      this.log.info(`build: section ${this.index + 1} of ${this.sections.length}: ${n} cell${n === 1 ? '' : 's'} no walk from ${me.x} ${me.y} ${me.z} gets to (first at ${first.x} ${first.y} ${first.z}): walking to ${to.x} ${to.y} ${to.z} and planning again`);
      await this.go(to, `to the stand at ${to.x} ${to.y} ${to.z}`, { r: 1 });
      if (epoch !== this.epoch) break; // (paused on the way: the caller says so)
      const at = this.feetCell();
      if (!at || key(at) === key(me)) {
        this.log.info(`build: the walk to ${to.x} ${to.y} ${to.z} did not move me: the section's plan from ${me.x} ${me.y} ${me.z} stays`);
        break;
      }
      const next = await again(at);
      this.planFrom = { cell: key(at), done: this.doneOf(this.agg) };
      this.log.info(`build: section ${this.index + 1} planned again from ${at.x} ${at.y} ${at.z}: ${plural(next.unreached?.length ?? 0, 'cell')} no walk gets to (${n} before), ${next.skipped.length} skipped (${cur.skipped.length} before)`);
      const better = (next.unreached?.length ?? 0) < n;
      cur = next;
      if (!better) break;
    }
    return cur;
  }

  /** Far from a section before planning it (a resume after a restart elsewhere): walk near it first. */
  private async nearSection(s: JobSection): Promise<void> {
    const me = this.d.position();
    if (!this.d.approach || !me) return;
    const b = s.spec.box ?? boxOf(s.spec.places.map((p) => p.pos));
    if (!b) return;
    const to = { x: Math.max(b.min.x, Math.min(b.max.x, Math.floor(me.x))), y: b.min.y, z: Math.max(b.min.z, Math.min(b.max.z, Math.floor(me.z))) };
    if (Math.hypot(me.x - to.x, me.z - to.z) <= BACK_FAR) return;
    this.log.info(`build: walking to section ${this.index + 1} of ${this.sections.length} (${Math.round(Math.hypot(me.x - to.x, me.z - to.z))} blocks away)`);
    await this.go(to, `to section ${this.index + 1} of ${this.sections.length}`); // (Track B27: the status says it)
  }

  private async walkBack(): Promise<void> {
    if (!this.d.approach || !this.runner) return;
    const me = this.d.position();
    const to = this.runner.nextPlace() ?? this.sections[this.index]?.area.min;
    if (!me || !to || Math.hypot(me.x - to.x, me.z - to.z) <= BACK_FAR) return;
    this.log.info(`build: back to the build (section ${this.index + 1} of ${this.sections.length})`);
    await this.go(to, 'back to the build');
  }

  /**
   * A resume: each cell the saved progress marks done is checked against the world. A place cell still holding its
   * block stays done; one that is air now is placed again (unmarked); another block is left and reported. A dug cell
   * (clear) not air now is left and reported, as is a replaced cell that holds something else.
   */
  static survey(spec: BuildSpec, world: BlockReader, progress: BuildProgress): { survey: Survey; left: Cell[]; leftovers: Cell[] } {
    const out: Survey = { done: 0, air: 0, other: 0, examples: [], leftovers: 0, found: 0 };
    const left: Cell[] = [];
    // the scaffold blocks the run before left out: those still a throwaway block are dug first, the rest forgotten
    const leftovers: Cell[] = [];
    for (const c of progress.scaffoldCells()) {
      const b = world.blockAt(c);
      if (b && THROWAWAY_BLOCKS.includes(blockId(b.name))) leftovers.push(c);
      else if (b) progress.scaffold(c, false);
    }
    out.leftovers = leftovers.length;
    const note = (pos: Cell, name: string, kind: 'air' | 'low' | 'other' | 'held' = 'other') => {
      if (out.examples.filter((e) => (e.kind ?? 'other') === kind).length < 3) out.examples.push({ pos, name, kind });
    };
    const cells = [...progress.cells()];
    if (spec.kind === 'clear' || spec.kind === 'replace') {
      for (const c of cells) {
        const b = world.blockAt(c);
        if (!b) {
          out.done++;
          continue;
        }
        const ok = spec.kind === 'clear' ? isAirName(b.name) || b.boxes.length === 0 : blockId(b.name) === spec.replace?.to;
        if (ok) out.done++;
        else {
          out.other++;
          left.push(c);
          note(c, blockId(b.name));
        }
      }
      return { survey: out, left, leftovers };
    }
    const done = new Set(cells.map(key));
    // (Track B30: every cell of the spec, so the line's `of N` is the build's own count and a marked cell no longer in it
    // is known as such)
    const resolved = resolveBlocks(spec.places);
    const want = new Map<string, Placement>();
    for (const r of resolved.cells) {
      want.set(key(r.block.pos), r.placement);
      for (const e of r.placement.extra) want.set(key({ x: r.block.pos.x + e.offset.x, y: r.block.pos.y + e.offset.y, z: r.block.pos.z + e.offset.z }), { ...r.placement, name: e.name, final: e.check });
    }
    out.cells = want.size;
    // Track B31: a map art's pixels the plan builds as another block (BuildBlock.was), by cell
    const was = new Map(spec.places.flatMap((p) => (p.was ? [[key(p.pos), p.was] as const] : [])));
    for (const c of cells) {
      const b = world.blockAt(c);
      const pl = want.get(key(c));
      // Track B30: a cell the progress marks that is no cell of the build now (a valley art's supports were chosen again
      // at each resume before decision 0160's addendum): unmarked, not done (it was counted done: `118934 of 118730`)
      if (!pl) {
        progress.unmark(c);
        out.stale = (out.stale ?? 0) + 1;
        continue;
      }
      if (!b) {
        out.done++;
        out.unknown = (out.unknown ?? 0) + 1; // Track B15: not known, not air
        continue;
      }
      // Track B17 (decision 0146): a layered cell by its count: fewer than the file is topped up, more is another block
      const lf = layerFill(pl, b);
      if (lf?.fill === 'low') {
        out.low = (out.low ?? 0) + 1;
        progress.unmark(c);
        note(c, `${blockId(b.name)} ${layerText(lf)} (topped up)`, 'low');
      } else if (lf?.fill === 'high') {
        out.other++;
        left.push(c);
        progress.unmark(c); // (Track B33)
        note(c, `${blockId(b.name)} ${layerText(lf)} (more than the file)`);
      } else if (lf?.fill === 'done' || ownBlock(pl, b)) out.done++; // (Track B39: its door left open is the build's own)
      else if (was.has(key(c)) && sameBlock(was.get(key(c))!, b.name)) {
        // Track B31 (decision 0160 addendum 2): the file's block (or grass, which the game made of dirt) on a pixel built
        // as another block now: done, made the other block by the end check's pixel rounds (an art built before)
        out.done++;
        const k = blockId(was.get(key(c))!);
        out.remade = (out.remade ?? 0) + 1;
        (out.remadeBy ??= {})[k] = (out.remadeBy[k] ?? 0) + 1;
      } else if (isAirName(b.name) || b.boxes.length === 0) {
        out.air++;
        progress.unmark(c);
        note(c, isAirName(b.name) ? 'air' : blockId(b.name), 'air'); // (Track B19: water or lava named as it is)
      } else {
        out.other++;
        left.push(c);
        // Track B33 (decision 0160 addendum 4): not counted done (`placed` counts only what is right): the plan finds it
        // occupied, the total keeps it, the end line says it. Before, it stayed marked and the total dropped it.
        progress.unmark(c);
        note(c, blockId(b.name));
      }
    }
    // Track B9 (decision 0134): a cell not marked that already holds its block is done: a stop interrupts a placement
    // the server still makes (the item is gone, the cell never marked), and the bill then counted the block again
    // (`cannot get 1 cactus`: the dye for 1 green_wool, on the resume of a house the boxes held exactly)
    for (const b of BuildJob.inPlace(spec.places.filter((p) => !done.has(key(p.pos))), world)) {
      progress.mark(b.pos);
      out.done++;
      out.found++;
    }
    // Track B33 (decision 0160 addendum 4): the cells not marked that hold another block (a run before found them
    // occupied and left them): counted and said, so a resume of a build done but for them says them
    for (const p of spec.places) {
      const k = key(p.pos);
      if (done.has(k) || progress.has(p.pos)) continue;
      const pl = want.get(k);
      const b = world.blockAt(p.pos);
      if (!pl || !b || b.name === 'unknown' || isAirName(b.name) || b.boxes.length === 0) continue;
      if (was.has(k) && sameBlock(was.get(k)!, b.name)) continue; // (Track B31: the pixel round makes it the stable block)
      const lf = layerFill(pl, b);
      if (lf ? lf.fill !== 'high' : ownBlock(pl, b)) continue;
      out.held = (out.held ?? 0) + 1;
      note(p.pos, blockId(b.name), 'held');
    }
    return { survey: out, left, leftovers };
  }

  /**
   * Track B17 (decision 0146): the layered cells of `blocks` holding their block with fewer than the file: by cell key,
   * the items they hold already (what the bill and the sections' items do not ask again).
   */
  static partial(blocks: readonly BuildBlock[], world: BlockReader): Map<string, [string, number][]> {
    const out = new Map<string, [string, number][]>();
    for (const r of resolveBlocks(blocks).cells) {
      const b = world.blockAt(r.block.pos);
      if (layerFill(r.placement, b)?.fill !== 'low') continue;
      const left = new Map(itemsLeft(r.placement, b));
      const held: [string, number][] = itemsUsed(r.placement).map(([k, n]) => [k, n - (left.get(k) ?? 0)] as [string, number]).filter(([, n]) => n > 0);
      if (held.length) out.set(key(r.block.pos), held);
    }
    return out;
  }

  /** Track B17: melt rounds made (addMelted) and what the last check found. */
  private meltRounds = 0;
  private meltDone = false;
  /** Track B17: snow cells topped up or placed again after melting, and the ones left melted when the rounds ran out. */
  melted = { again: 0, left: 0, lit: 0 };

  /**
   * Track B17 (decision 0146): the build's snow layer cells read once more before `done`: one that melted (fewer layers
   * than the file, or air) is topped up or placed again by a section of its own, at most MELT_ROUNDS times (a cell by a
   * strong light melts again within minutes: the build never loops on it). The cells by a block light over MELT_LIGHT
   * are counted for the end (they will melt again). False when nothing is to do.
   */
  private addMelted(): boolean {
    const spec = this.plan.spec;
    if (this.meltDone || spec.kind === 'clear' || spec.kind === 'replace') return false;
    const snow = spec.places.filter((p) => melts(p.name));
    if (!snow.length) return false;
    const low: BuildBlock[] = [];
    for (const b of snow) {
      const pl = placementOf(b);
      if (!('family' in pl)) continue;
      const w = this.d.world.blockAt(b.pos);
      if (!w) continue;
      const lf = layerFill(pl, w);
      if (lf?.fill === 'low' || (!lf && (isAirName(w.name) || w.boxes.length === 0) && this.d.progress?.has(b.pos) !== false)) low.push(b);
    }
    if (!low.length || this.meltRounds >= MELT_ROUNDS) {
      this.meltDone = true;
      this.melted.left = low.length;
      this.melted.lit = snow.filter((b) => meltsAt((c) => this.d.world.blockAt(c), b.pos)).length;
      if (low.length) this.log.info(`build: ${low.length} snow cell${low.length === 1 ? '' : 's'} melted again after ${this.meltRounds} round${this.meltRounds === 1 ? '' : 's'}: left (the bound)`);
      return false;
    }
    this.meltRounds++;
    this.melted.again += low.length;
    for (const b of low) this.d.progress?.unmark(b.pos);
    const box = boxOf(low.map((b) => b.pos))!;
    this.log.info(`build: ${low.length} snow cell${low.length === 1 ? '' : 's'} melted since placed: topped up (round ${this.meltRounds} of ${MELT_ROUNDS})`);
    // (its items: what each cell lacks now, states.ts itemsLeft)
    const items = new Map<string, number>();
    for (const r of resolveBlocks(low).cells) for (const [k, n] of itemsLeft(r.placement, this.d.world.blockAt(r.block.pos))) items.set(k, (items.get(k) ?? 0) + n);
    this.sections.push({ spec: { kind: spec.kind, label: `${spec.label} [snow again]`, places: low }, area: insideArea(box, this.wholeBox(), this.box.min.y), cells: low.length, items, late: true, redo: true });
    return true;
  }

  // ---- Track B19 (decision 0148): cells undone since placed, the liquid in the file's empty cells

  /** Cells placed before that a check found gone, by the item that places them (in all, over the job). */
  readonly undoneSince = new Map<string, number>();
  /** Of the cells undone since placed, how many were placed again. */
  placedAgain = 0;
  /** Cells found gone again after the end's UNDONE_END_ROUNDS rounds (left, said). */
  goneAgain = 0;
  private undoneEndRounds = 0;
  private resolvedAll: Map<string, { block: BuildBlock; placement: Placement }> | undefined;

  /** The placement of the build's cell at `c` (resolved once for the whole build). */
  private placementAt(c: Cell): Placement | undefined {
    return this.resolved().get(key(c))?.placement;
  }

  private resolved(): Map<string, { block: BuildBlock; placement: Placement }> {
    this.resolvedAll ??= new Map(resolveBlocks(this.plan.spec.places).cells.map((r) => [key(r.block.pos), r] as const));
    return this.resolvedAll;
  }

  /**
   * The cells the progress marks done whose block is gone: air or a liquid where the build's block was (a blast, a
   * player, a block the game broke), or a layered cell with fewer than the file (not snow: it melts, the melt rounds read
   * it). Another block in the cell is left (a resume says it). One read of each done cell, no read per placed block.
   */
  findUndone(): BuildBlock[] {
    const spec = this.plan.spec;
    const pr = this.d.progress;
    if (!pr || spec.kind === 'clear' || spec.kind === 'replace') return [];
    const out: BuildBlock[] = [];
    for (const { block, placement: pl } of this.resolved().values()) {
      if (pl.water || melts(pl) || !pr.has(block.pos)) continue;
      const w = this.d.world.blockAt(block.pos);
      if (!w || w.name === 'unknown') continue;
      const lf = layerFill(pl, w);
      if (lf) {
        if (lf.fill === 'low') out.push(block);
        continue;
      }
      if (sameBlock(pl.name, w.name) || sameBlock(pl.placed, w.name)) continue;
      if (isAirName(w.name) || w.boxes.length === 0) out.push(block);
    }
    return out;
  }

  /**
   * The section check (after each section, and before `done` at most UNDONE_END_ROUNDS times): the cells placed before
   * and gone since are unmarked and placed again by a section of their own, next; they are counted by kind for the stop
   * that cannot get their items. False when none is gone (or the end's rounds are spent).
   */
  private addUndone(atEnd: boolean): boolean {
    if (atEnd && this.undoneEndRounds >= UNDONE_END_ROUNDS) return false;
    const gone = this.findUndone();
    if (!gone.length) return false;
    if (atEnd) this.undoneEndRounds++;
    const spec = this.plan.spec;
    const items = new Map<string, number>();
    const kinds = new Map<string, number>();
    for (const b of gone) {
      this.d.progress?.unmark(b.pos);
      const r = this.resolved().get(key(b.pos))!;
      kinds.set(r.placement.item, (kinds.get(r.placement.item) ?? 0) + 1);
      for (const [k, n] of itemsLeft(r.placement, this.d.world.blockAt(b.pos))) items.set(k, (items.get(k) ?? 0) + n);
    }
    for (const [k, n] of kinds) this.undoneSince.set(k, (this.undoneSince.get(k) ?? 0) + n);
    // (they are not placed now: off the count, which they go back on as the section places them; at a resume they are
    // the survey's `air again`)
    const fromRun = Math.min(this.agg.placed, gone.length);
    this.agg.placed -= fromRun;
    this.agg.processed = Math.max(0, this.agg.processed - fromRun);
    this.baseGone = Math.min(this.base, this.baseGone + gone.length - fromRun); // (cells done before a resume)
    const one = gone.length === 1;
    this.log.info(`build: ${gone.length} cell${one ? '' : 's'} placed before ${one ? 'is' : 'are'} gone since (${[...kinds].map(([k, n]) => `${n} ${k}`).join(', ')}; first at ${gone.slice(0, 3).map((b) => `${b.pos.x} ${b.pos.y} ${b.pos.z}`).join(', ')}): placed again next`);
    const box = boxOf(gone.map((b) => b.pos))!;
    this.sections.splice(this.index, 0, { spec: { kind: spec.kind, label: `${spec.label} [undone]`, places: gone }, area: insideArea(box, this.wholeBox(), this.box.min.y), cells: gone.length, items, undone: true });
    return true;
  }

  /**
   * `12 quartz_block cells undone since placed (a blast or a player?)`: the cells of the kinds `items` names (all, with
   * none given) a check found gone since placed; empty when none.
   */
  undoneNote(items?: readonly string[]): string {
    const want = items?.length ? new Set(items) : undefined;
    const parts = [...this.undoneSince].filter(([k]) => !want || want.has(k)).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    if (!parts.length) return '';
    const n = parts.reduce((a, [, v]) => a + v, 0);
    return `${parts.map(([k, v]) => `${v} ${k}`).join(', ')} cell${n === 1 ? '' : 's'} undone since placed (a blast or a player?)`;
  }

  /** The cells undone since placed in all. */
  get undoneCount(): number {
    let n = 0;
    for (const v of this.undoneSince.values()) n += v;
    return n;
  }

  private drainChecked = false;
  /** Track B19: the liquid in the cells the file leaves empty: found, left (planDrain's), still there at the end. */
  readonly drained = { found: [] as Cell[], fed: 0, big: 0, left: [] as Skip[], wet: 0 };

  /** Once, before the build's own water or the end: a drain section for the liquid in the file's empty cells (drain.ts). */
  private addDrain(): boolean {
    if (this.drainChecked) return false;
    this.drainChecked = true;
    const spec = this.plan.spec;
    if (spec.kind !== 'file') return false;
    const f = drainCells(this.d.world, this.box, (c) => this.isBuildCell(c));
    this.drained.fed = f.fed;
    this.drained.big = f.big;
    this.drained.found = f.cells;
    if (f.fed || f.big) this.log.info(`build: liquid left in cells the file leaves empty: ${f.fed ? `${f.fed} it flows into from outside the build` : ''}${f.fed && f.big ? ', ' : ''}${f.big ? `${f.big} in bodies of more than ${DRAIN_MAX}` : ''}`);
    if (!f.cells.length) return false;
    const box = boxOf(f.cells)!;
    this.sections.splice(this.index, 0, { spec: { kind: 'file', label: `${spec.label} [drain]`, places: [] }, area: insideArea(box, this.wholeBox(), this.box.min.y), cells: f.cells.length, items: new Map(), drain: f.cells, late: true });
    return true;
  }

  /** The drained cells still holding liquid at the end (out of reach, or it came back). */
  private drainEnd(): void {
    this.drained.wet = this.drained.found.filter((c) => isLiquid(this.d.world.blockAt(c))).length;
  }

  /** The blocks of `blocks` whose cell holds them already, with the states a placement gives and every cell they fill. */
  /**
   * Track B34 (decision 0160 addendum 5): of `blocks`, those whose cell holds another block the plan leaves as it is
   * (plan.ts cellFill `high` or `other`): never billed. Not a cell not loaded or not known (billed: nothing says it is
   * held), nor one holding a scaffold block of the build (`ours`: dug, then placed).
   */
  static leftHeld(blocks: readonly BuildBlock[], world: BlockReader, ours: ReadonlySet<string>): BuildBlock[] {
    const out: BuildBlock[] = [];
    for (const r of resolveBlocks(blocks).cells) {
      if (ours.has(key(r.block.pos))) continue;
      const w = world.blockAt(r.block.pos);
      if (!w || w.name === 'unknown') continue;
      const f = cellFill(r.placement, w);
      if (f === 'high' || f === 'other') out.push(r.block);
    }
    return out;
  }

  static inPlace(blocks: readonly BuildBlock[], world: BlockReader): BuildBlock[] {
    const out: BuildBlock[] = [];
    for (const r of resolveBlocks(blocks).cells) {
      const b = world.blockAt(r.block.pos);
      if (!b || !ownBlock(r.placement, b)) continue;
      if (r.placement.extra.some((e) => {
        const eb = world.blockAt({ x: r.block.pos.x + e.offset.x, y: r.block.pos.y + e.offset.y, z: r.block.pos.z + e.offset.z });
        return !eb || !sameBlock(e.name, eb.name) || !statesMatch(e.check, eb.states);
      })) continue;
      out.push(r.block);
    }
    return out;
  }
}
