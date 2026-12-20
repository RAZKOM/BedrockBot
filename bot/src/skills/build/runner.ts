// The build runner (wave 9, Track AL; docs/build.md "Order rules"): executes a plan's steps on the bot,
// one at a time, against the live world model.
//
//   place / scaffold   stand where the cell is in reach and the stand is not a cell filled later (the
//                      current spot if it qualifies, else a goto to any of the nearest such stands,
//                      the planner's own first), place with the PlaceSkill, verify the block in the
//                      world model; from a column top no walking at all
//   pillar             walk to the column base and pillar up (the PlaceSkill's jump-and-place)
//   descend            dig the column under the feet, landing on each block, then pick up the drops
//   dig / unscaffold   the same stand rules with the dig reach, the Digger, verify air
//   replace            dig, then place
//
// A failed step is retried twice (walking again), then skipped and reported. The build's own blocks
// come from the inventory; the keeper's throwaway reserve is never used for a build block (out of a
// block: the build stops). Scaffold blocks are throwaway blocks and are picked up again.
// pause() cancels the running skill; run() again continues at the same step (a column the bot is no
// longer standing on is dug away from the ground and pillared again).
//
// Track BJ (decision 0052): with the task's Supply (skills/supply/supply.ts) the carried shulker boxes are part
// of the inventory: out of a block on the ground, the box holding it is placed next to the bot (never on a cell of
// the build: `footprint`), what the rest of the build needs is taken out and the box picked up again; before a
// pillar (still on the ground) the column's places and its scaffold blocks are topped up the same way (no box
// can be placed from a column top); at the start the scaffold peak is. What a refill took out and the build did
// not use goes back into a box at the end (`stow`).
// Track B4 (decision 0129): at the start, after a fetch round and when out of a block on the ground, the stretch of steps
// ahead that fits in the inventory comes out of the boxes in one go (`load`: every kind it places, a box visited once),
// with the loose build items it does not use put into a box first when it needs their room. No box is set down on a
// cell of the build (the whole job's, `avoid`), a scaffold or a planned stand; with no such cell beside the bot it walks
// to a stand nearby that has one.
import { silentLogger, type Logger } from '../../log.ts';
import type { Vec3 } from '../../world/types.ts';
import type { DigResult } from '../dig/digger.ts';
import type { NavGoal } from '../nav/goals.ts';
import { nearWay, nearWayRound } from '../nav/nearway.ts'; // Track B27: a near stand's walk is bounded (RF15: round the build)
import type { ManyOptions, ManyResult, PlaceOptions, PlaceResult } from '../place/place.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { THROWAWAY_BLOCKS } from '../survival/keeper.ts';
import { DEFAULT_THROWAWAY } from '../nav/actions.ts'; // Track B25: what a walk's pillar may place
import { blockMining, toolOf } from '../../data/mining.ts';
import { canHarvest } from '../dig/breakTime.ts';
import { maxDurability } from '../survival/tools.ts';
import { EYE_HEIGHT } from '../dig/look.ts';
import { maxStackOf } from '../container/chest.ts';
import { usable, type InventoryCounts, type ReserveOptions } from './materials.ts';
import { plainPlacement, type Plan, type Step } from './plan.ts';
import { canDigFrom, canPlaceFar, canPlaceFrom, canPlaceWith, canStand, climber, inBody, LAST_REACH, clickable, clickFor, digWayOut, passable, edgeDrop, narrowPit, parseKey, pitCells, pitColumn, pitWayOut, placeInto, shaftOut, type PitColumn, type ShaftOut, replaceable, walkReach, wayOut, BUILD_REACH, DIG_MAX, NEIGHBOURS6 as SIDES6, type Area, type BlockLike, type BlockReader, type Footprint, type StandRules } from './sim.ts';
import { cellInBody, isInteractive as isInteractiveBlock } from '../place/place.ts';

/** Track B9: the widest footprint (x or z) whose way out a placement checks (runner.footprint). */
export const FOOT_MAX = 64;
import { cardinalYaw, itemFor, itemsLeft, itemsUsed, layerFill, layeredOf, layerText, OPPOSITE, remaining, sameBlock, stateDiff, statesMatch, stateText, type Cardinal, type Placement } from './states.ts';
import { comesBack, isSource, isWaterBlock } from './water.ts';
import { MISSING_REASON } from './skip.ts'; // Track B6
import { chooseLanding, DOWN_CELLS, DOWN_RADIUS, heightOver, landings, standsFrom, STEP_DROP, WATER_DROP_MAX, type DropResult } from './descent.ts'; // Track B22
import { boxDropSafe } from '../supply/boxes.ts'; // decision 0167
import type { BuildFoodStep } from './food.ts'; // decision 0154 addendum
import { deepEdge, holdEdge, stepDown, walkPath, walkwayFlood, walkwayPath, WALKWAY_S, type WalkDeps, type WalkwayNode, type WalkwayRule } from './walkway.ts'; // Track B28

const stateTextEq = (a: unknown, b: unknown): boolean => stateText(a) === stateText(b);
import { add, blockId, cellOf, fmtCell, isAirName, key, type Cell } from './types.ts';
import { plural } from '../../chat/style.ts';

export interface RunnerDeps {
  blockAt(p: Cell): BlockLike | undefined;
  /**
   * Track RF33: the dimension the body is in. The runner keeps the one it began in and digs no scaffold block of its
   * own (the take-down, a stop's clean-up, a column's descent) in another: the same coordinates there are someone's.
   */
  dimension?(): number | undefined;
  /** Feet position. */
  position(): Vec3 | undefined;
  onGround(): boolean;
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  place(p: Cell, opts: PlaceOptions): Promise<PlaceResult>;
  /**
   * Track B21: `tool` a hotbar slot to dig with (a tool kept back only for mending: keptTool). Track DR2: `offGround`
   * the body digs off the ground (held on a ladder): the server breaks at a fifth of the speed.
   */
  dig(p: Cell, o?: { tool?: number; offGround?: boolean }): Promise<DigResult>;
  /**
   * Track B43: craft `n` of `item` from what is carried (a shaft's ladders from sticks; a table carried or standing near),
   * the count made.
   */
  craft?: ((item: string, n: number, cancelled: () => boolean) => Promise<number>) | undefined;
  /** Track DR2: a bite is under way (the eater holds the food in the hand). */
  eating?: (() => boolean) | undefined;
  /**
   * Track RF32: the pickup walks never dig a way (`digWay: false`); `skipped` the drops given up on in this call (no such
   * walk reaches them: left where they lie, not walked to again while they lie there, CollectOptions.missed).
   */
  collect(radius: number, timeoutTicks: number): Promise<SkillResult & { skipped?: number }>;
  /**
   * Track B26: the drops lying within `radius` of `origin` walked to and picked up (the collect round another point), and
   * the item entities (drops) lying within `r` of the middle of `c` now. Without both, fallen drops are not walked to.
   */
  collectAt?: ((origin: Vec3, radius: number, timeoutTicks: number) => Promise<SkillResult & { gained?: Record<string, number>; skipped?: number }>) | undefined;
  dropsNear?: ((c: Cell, r: number) => number) | undefined;
  waitTicks(n: number): Promise<void>;
  inventory: InventoryCounts;
  /** The keeper's reserve, read live (`throwawayMin`). */
  reserve(): ReserveOptions;
  /** Cancel the running skill (pause / stop). */
  cancel(): void;
  /** Track BJ: the carried shulker boxes (the task's Supply); without it the build sees loose blocks only. */
  supply?: RunnerSupply | undefined;
  /** Track B1: one click on a placed block (a repeater's delay, open), with an optional view (skills tapBlock). */
  tap?: ((p: Cell, view?: { yaw: number; pitch: number }) => Promise<SkillResult>) | undefined;
  /**
   * Track B3 (decision 0128): plain blocks placed from where the bot stands several a tick, each click without waiting
   * for the one before (PlaceSkill.placeMany); `burst` = the clicks a tick (0: one block at a time, as before).
   */
  placeMany?: ((cells: readonly Cell[], opts: ManyOptions) => Promise<ManyResult>) | undefined;
  burst?: (() => number) | undefined;
  /**
   * Track B3: a large build's restock (job.ts): true when a fetch round may bring `items`; the run then ends `restock`
   * where it stands (on the ground) and runs on at the same step after the round. Without it, out of a block stops.
   */
  fetchMore?: ((items: readonly string[]) => boolean) | undefined;
  /** Track B3: a target cell placed, dug or replaced and verified (the job's progress). */
  cellDone?: ((c: Cell) => void) | undefined;
  /**
   * Track B10 (decision 0135): a cell of the build that held its block dug to get the bot out of a pocket (the job's
   * progress forgets it and the cell is placed again: by this runner when it is one of its plan's, else by the job).
   */
  cellUndone?: ((c: Cell) => void) | undefined;
  /** Track B3: a scaffold block of the build placed (`up`) or dug (the job's progress: a restart digs what was left). */
  scaffoldAt?: ((c: Cell, up: boolean) => void) | undefined;
  /** Track B22 (decision 0160): `n` scaffold blocks from `base` up left hidden under the build (the job's progress). */
  keptAt?: ((base: Cell, n: number) => void) | undefined;
  /**
   * Track RF32: a step of the stair a clear keeps (sim.ts keptStair) held (`held`) as a cell no other walk or dig breaks
   * while the job lives (the controller adds it to the navigator's kept cells), or let go: dug by its own step, or the
   * run over. On the Realm a pickup walk dug a step to stand under it and the climb out ended at the gap, 2 of 2.
   */
  stairAt?: ((c: Cell, held: boolean) => void) | undefined;
  /**
   * Track B4 (decision 0129): cells a shulker box is never set down on besides this plan's own (a job: every cell of the
   * whole build, the sections not planned yet too).
   */
  avoid?: ((c: Cell) => boolean) | undefined;
  /**
   * Track B3: the hand or a carried tool the wear rule lets the digger use (the survival kit's toolOk: a tool with
   * few uses left is kept, not used) harvests `block`. Without it: any carried pickaxe or shovel that harvests it.
   */
  harvests?: ((block: string) => boolean) | undefined;
  /**
   * Track B21 (decision 0154): a hotbar tool that harvests `block` and that only its Mending reserve keeps back (`mendAt`;
   * still above the hard `toolWearLimit`): the build digs its scaffold blocks with it when no other tool can be got,
   * never by hand (199 ticks a cobblestone against 6 to 10). Undefined: none.
   */
  keptTool?: ((block: string) => { slot: number; name: string; left: number; limit: number } | undefined) | undefined;
  /**
   * Track B11 (decision 0136): the items the whole build places (a job: every section's). Loose ones the running plan
   * does not place go into a carried box when the plan's own blocks need their slots (BuildRunner.evict).
   */
  buildItems?: (() => readonly string[]) | undefined;
  /**
   * Track B29 (decision 0167 addendum 4): of a throwaway kind the rest of the build places, what is had and at home
   * beyond the build's need and the scaffold's use (a job: BuildJob.scaffoldSurplus); under 0 the kind is no scaffold.
   * Undefined (or no hook): a kind the build does not place, or nothing known.
   */
  scaffoldSurplus?: ((kind: string) => number | undefined) | undefined;
  /**
   * Track B11 (decision 0136): the bot is cut off from the plan's stands at `at` (CUT_WALKS walks in a row found no
   * way). True when the caller plans the rest again from where the bot stands (a job: the section, with the scaffold
   * blocks it needs to get in); the run then ends `again`. Without it, or on false, the cells wait.
   */
  planAgain?: ((at: Cell) => boolean) | undefined;
  /**
   * Track B27: the caller digs the scaffold blocks a run leaves out once its sections are done (a job: addLeftOut,
   * decision 0138), so a walk to a stand may climb with scaffold blocks (standWalk). A plain run digs only the blocks
   * of its plan's own steps: there a stand is walked to as before.
   */
  leftDug?: boolean | undefined;
  /**
   * Track RF34: forget the walks' failures (the navigator's blacklist: stands and pillar cells) within `box`: the bot is
   * out of a pit the walks failed from.
   */
  forgetWalks?(box: Area): void;
  /**
   * Track RF34: `box` is out of every walk now (a clear's pit once its kept stair is gone): the pickups and the walks to
   * orbs leave it alone (BotSkills.offWalks).
   */
  outOfWalks?(box: Area, why: string): void;
  /**
   * Track B32: the world's block updates (World.onBlockUpdate): a climb keeps every throwaway block that appears round
   * the body while it walks, wherever the walk went (the scan of a box round its start and goals missed a pillar
   * staircase the walk made above that box). Without it, the scan alone.
   */
  blockUpdates?: ((fn: (p: Cell, before: BlockLike | undefined, after: BlockLike) => void) => () => void) | undefined;
  /** Track B27 (STUCK_WALKS): the walks that found no way from one spot, kept over a job's runners. */
  noWay?: NoWayWalks | undefined;
  /**
   * Track B11 (decision 0136): the whole build's box (a job: every section's cells). The reach proof looks over it, not
   * over the running plan's cells alone: with a box cut round an upper floor's cells its side faces lay over the floor
   * below, where the proof takes anything as reached from outside, and a bot on the ground beside a raised house was
   * never proved cut off.
   */
  buildBox?: (() => { min: Cell; max: Cell } | undefined) | undefined;
  /**
   * Track B14 (decision 0140): use `item` on the block at `p` (the empty bucket on a water source: skills/farm/click.ts
   * ItemClicker.useOn). Without it a build's water is poured from the full buckets carried only.
   */
  useOn?: ((p: Cell, item: string) => Promise<SkillResult>) | undefined;
  /**
   * Track B14: the empty buckets filled at the nearest still water of the world, and the bot back where it stood: true,
   * or why not (no water seen, not reached). Asked when no source of the build comes back yet (water.ts comesBack).
   */
  fetchWater?: ((cancelled: () => boolean, skip: (p: Cell) => boolean) => Promise<true | string>) | undefined;
  /**
   * Track B22 (decision 0160): step off the top the bot stands on towards `land` and let the fall guard clutch the fall
   * with the water bucket (descent.ts waterDrop); `canWaterDrop`: undefined when one can be made now, else why not (no
   * water bucket, low health, a hostile near, inside the base). Without them a kept column is dug as before.
   */
  waterDrop?: ((land: Cell, cancelled: () => boolean) => Promise<DropResult>) | undefined;
  canWaterDrop?: (() => string | undefined) | undefined;
  /**
   * Track B22: a water bucket carried goes into the hotbar before a climb over STEP_DROP, so the fall guard can clutch
   * a fall off the column (a hit, a push: 13 HP lost on a fall of 16 with the bucket in the main inventory).
   */
  bucketUp?: (() => Promise<void>) | undefined;
  /**
   * Track B28 (decision 0169 addendum 3): the fall guard's clutch wanted for any fall (on) or by its own rule again (off):
   * on while the body stands on a walkway (a knock off one).
   */
  clutchWanted?: ((on: boolean) => void) | undefined;
  /**
   * decision 0167: the bot up on the build with no walk down gets down (a job: descent.ts comeDown, forced): true when
   * it came down. Box work with no cell beside the bot where a box's drop stays in reach asks it when no walk gets to one.
   */
  down?: (() => Promise<boolean>) | undefined;
  /**
   * decision 0154 addendum (food.ts buildFoodStep): asked between two steps. `round`: off a column and standing, the run
   * ends `restock` with `food` (the job's food round brings food from home, then the run goes on at the same step);
   * `stop`: the run stops with its reason, the scaffold taken down; `alert` and undefined: it goes on.
   */
  food?: (() => BuildFoodStep | undefined) | undefined;
  /**
   * Track B26: the body moved onto the middle of `cell` (the column it stands on), sneaking where it stands on a column
   * (no step off its edge): true when it is within CENTRE_OK of the middle on both axes. A pillar under a block beside
   * its column centres before the jump that would hit it (a body 0.6 wide off the middle stands under the neighbour's
   * cells too). Without it such a jump is not tried.
   */
  centre?: ((cell: Cell) => Promise<boolean>) | undefined;
  /**
   * Track B28 (decision 0169): a block of the build under a stand (a job: any cell of the whole build, and the scaffold
   * it left hidden); a scaffold block this runner still has out never is. Without it, this plan's cells.
   */
  onBuild?: ((c: Cell) => boolean) | undefined;
  /** Track B28: the body's keys on a walkway (walkway.ts, the input loop). Without it no walkway step is walked. */
  walkMove?: WalkDeps | undefined;
  log?: Logger;
}

/** Track B26: half the body's width (the player's box is 0.6 wide). */
export const BODY_HALF = 0.3;
/** Track B26: a body centred within this of the middle (both axes) stands under its own column only. */
export const CENTRE_OK = 0.15;
/** Track B26: a pillar step that failed this way is not tried again the same way (STEP_ATTEMPTS): the job plans another column. */
export const ONCE = 'once:';
/** Track B26: the reason of a column whose rise has no head room (a block over the body's jump). */
export const NO_HEAD_ROOM = 'no head room';

/**
 * Track B26: the cell over the body's next jump on a pillar that stops it (`g` the feet cell, `pos` the feet): a block
 * with a collision box in a cell the body's box rises into (2 and 3 over the feet) in any column its 0.6 wide box
 * overlaps, its own first. Undefined when the jump has room.
 */
export function jumpBlocked(blockAt: (p: Cell) => BlockLike | undefined, g: Cell, pos: Vec3, half = BODY_HALF): Cell | undefined {
  const xs = [g.x];
  const zs = [g.z];
  const e = 1e-3;
  if (pos.x - half < g.x - e) xs.push(g.x - 1);
  if (pos.x + half > g.x + 1 + e) xs.push(g.x + 1);
  if (pos.z - half < g.z - e) zs.push(g.z - 1);
  if (pos.z + half > g.z + 1 + e) zs.push(g.z + 1);
  for (const x of xs) {
    for (const z of zs) {
      for (const dy of [2, 3]) {
        const c = { x, y: g.y + dy, z };
        const b = blockAt(c);
        if (b && b.boxes.length > 0) return c;
      }
    }
  }
  return undefined;
}

/** Track B3: plain placements clicked at once at most (one burst). */
export const BURST_MAX = 16;

/** Track BJ: what the runner uses of the Supply (skills/supply/supply.ts). */
export interface RunnerSupply {
  carried(names: string | readonly string[]): number;
  ensure(names: string | readonly string[], n: number, opts: { cancelled?: () => boolean; avoid?: (p: Cell) => boolean }): Promise<{ ok: boolean; loose: number; fromBoxes: number; reason?: string }>;
  stow(names: string | readonly string[], keep: number, opts: { cancelled?: () => boolean; avoid?: (p: Cell) => boolean }): Promise<{ stowed: number; reason?: string }>;
  /** How many more of it fit loose (a margin of slots kept free): a refill takes no more. */
  room?(names: string | readonly string[]): number;
  /** A box an interrupted refill left standing or on the ground: picked up again (at the start of a run). */
  recover?(cancelled: () => boolean): Promise<void>;
  /** Track B4: what the carried boxes hold, by item. */
  contents?(): Map<string, number>;
  /** Track B4: free inventory slots (0..35). */
  freeSlots?(): number;
  /** Track B4: several kinds out of the carried boxes in one go (a box at a time, each visited once). */
  takeMany?(want: Record<string, number>, opts: { cancelled?: () => boolean; avoid?: (p: Cell) => boolean }): Promise<{ taken: Record<string, number>; boxes: number; reason?: string }>;
  /** Track B4: the loose items of these kinds beyond the count given into the carried boxes. */
  stowMany?(keep: Record<string, number>, opts: { cancelled?: () => boolean; avoid?: (p: Cell) => boolean; notInto?: (name: string) => boolean }): Promise<{ stowed: Record<string, number>; boxes: number; reason?: string }>;
  /** decision 0167: the boxes out in the world now (standing, left on the ground). */
  outstanding?(): { standing: Cell[]; left: Cell[] };
}

export interface RunnerStats {
  placed: number;
  dug: number;
  replaced: number;
  scaffoldsPlaced: number;
  scaffoldsRemoved: number;
  skipped: { pos: Cell; reason: string }[];
  /** Work steps done or skipped. */
  processed: number;
  /** Track B10: pockets the bot dug itself out of, and the cells of the build it dug for that (placed again). */
  escapes?: number;
  /** Track RF56: where the run ended in a pit it dug with no way out (outOfOwnPit), and at what; the job keeps its last section's. */
  shutIn?: { at: Cell; why: string };
  undone?: number;
  /**
   * Track B11 (decision 0136): steps that waited (for an item on a column top, for a cell under or beside them, for a
   * walk proved impossible) instead of being tried three times, columns climbed again for their waiting cells, and walks
   * the reach proof (sim.ts walkReach) found impossible without planning them.
   */
  waited?: number;
  climbs?: number;
  /** Track B35: scaffold columns climbed from the ground (a column grown on from its top is the same climb). */
  columns?: number;
  /** Track B27: columns not climbed because every cell on them waited (columnIdle). */
  idleColumns?: number;
  /** Track B27: walks to a place stand that only a long way reached, climbed to with scaffold blocks instead (standWalk). */
  detourClimbs?: number;
  /** Track B27: bounded walks to a near stand (a box stand, a place stand from the build's cells) that found no short way. */
  boundedFails?: number;
  /** Track B27: runs stopped because walks in a row found no way from one spot (STUCK_WALKS). */
  stuckStops?: number;
  proved?: number;
  /** Track B34: stands left out of a walk's goals, shut in by the build where no walk gets (reachableOf). */
  shutStands?: number;
  /** Active (not paused) ms so far. */
  activeMs: number;
  retries: number;
  walks: number;
  /** Track BJ: items taken out of carried boxes, and how often. */
  refilled?: number;
  refills?: number;
  /** Track BJ: items put back into a box at the end. */
  stowed?: number;
  /** Track B1: blocks placed with states the runner verified, blocks dug and placed again for a wrong state. */
  verified?: number;
  redone?: number;
  /** Track B17 (decision 0146): layered cells found with fewer than the file and topped up (no first click). */
  toppedUp?: number;
  /** Track B14: water sources poured, buckets filled from a source of the build, trips to the world's water. */
  poured?: number;
  bucketFills?: number;
  waterTrips?: number;
  /** Track B1: blocks left with states other than the build's (after the retries, or at the end): what differs. */
  wrong?: { pos: Cell; name: string; diff: string[] }[];
  /** Track B3: where the time went, ms (TIME_KINDS). */
  time: Record<TimeKind, number>;
  /** Track B22 (decision 0160): scaffold blocks left standing (the finished build hides them), and the water drops. */
  scaffoldsKept?: number;
  waterDrops?: number;
  /** Track B26: pillar jumps centred first (a block beside the column over the body). */
  centred?: number;
  /** Track B26: walks to drops that fell out of the pickup's reach (collectFallen). */
  fallenWalks?: number;
  /** Track B40: places whose cell the body reached into from its stand (off its middle): a step aside first (bodyAside). */
  asides?: number;
  /** Track B40: pits no walk left, climbed out of by steps cut into their side (getOut, sim.ts pitWayOut). */
  pitOuts?: number;
  /** Track B41: pits climbed out of on a column of scaffold against their wall (getOut, sim.ts pitColumn): no steps to cut. */
  pitColumns?: number;
  /** Track B42: steps of a clear's kept stair dug (sim.ts keptStair: the way out it kept as it went down). */
  stairDug?: number;
  /** Track RF32: steps of that stair found gone on the way up and filled with a block to climb on. */
  stairFilled?: number;
  /** Track RF32: drops given up on: no walk that digs nothing reaches them (the pickups never dig). */
  dropsLeft?: number;
  /**
   * Track B43: blocks of a clear's kept stair whose drops fell to the pit's floor (each step is dug from the one over it:
   * its drop falls past the body, and the floor is out of every walk once the stair is gone).
   */
  stairLost?: number;
  /** Track RF34: scaffold blocks a climb left that no walk got to at a plain run's end (digClimbLeft): they stay. */
  climbLeft?: number;
  /** Track RF34: cells given up on for a walk from inside a pit and tried again once out of it (pitRetry). */
  pitRetries?: number;
  /** Track B43: pickups of the pit's floor before the climb of a kept stair. */
  floorPicks?: number;
  /** Track B43: shafts 1 wide climbed out of on a pillar of throwaway blocks (shaftPillars) or on ladders (shaftLadders). */
  shaftPillars?: number;
  shaftLadders?: number;
  /** Track B43: what those climbs left in their shafts (the pillar's blocks, the ladders): none can be taken back. */
  shaftLeft?: number;
  /** Track B28 (decision 0169): walks along the build to a walkway stand, their steps (of them down), the ways off a walkway (of them by water), the walks along it that failed, and its time (ms, also in `walk`). */
  walkways?: number;
  walkwaySteps?: number;
  walkwayDowns?: number;
  walkwayOffs?: number;
  walkwayOffWater?: number;
  walkwayFails?: number;
  walkwayMs?: number;
}

/**
 * Track B3 (decision 0128): the runner's time by kind: walking to stands and column bases, the clicks of a placement
 * with their answers, digs, the pillar jumps and the descend, the drop pickups, the waits after a step (the
 * verification ticks), the shulker box refills, the fetch rounds of a large build.
 */
export const TIME_KINDS = ['walk', 'place', 'dig', 'pillar', 'collect', 'wait', 'refill', 'fetch'] as const;
export type TimeKind = (typeof TIME_KINDS)[number];

/** `walk 40 s, place 20 s, ...` (the kinds that took a second or more, the largest first). */
export function timeLine(t: Readonly<Record<string, number>>): string {
  return Object.entries(t)
    .filter(([, ms]) => ms >= 1000)
    .sort((a, b) => b[1] - a[1])
    .map(([k, ms]) => `${k} ${Math.round(ms / 1000)} s`)
    .join(', ');
}

/** Track B28 (decision 0169): the walkways' part of the time line (`` when the build walked none). */
export function walkwayLine(s: Pick<RunnerStats, 'walkways' | 'walkwaySteps' | 'walkwayDowns' | 'walkwayOffs' | 'walkwayOffWater' | 'walkwayFails' | 'walkwayMs'>): string {
  if (!s.walkways && !s.walkwayOffs) return '';
  return `; walkways: ${s.walkways ?? 0} walks of ${s.walkwaySteps ?? 0} steps (${s.walkwayDowns ?? 0} down, ${s.walkwayFails ?? 0} failed), ${s.walkwayOffs ?? 0} ways off (${s.walkwayOffWater ?? 0} by water), ${Math.round((s.walkwayMs ?? 0) / 1000)} s`;
}

/** Track B3: what a large build (job.ts) and a build's progress hook into a runner (Track B4: and the cells no box goes on). */
export type RunnerHooks = Pick<RunnerDeps, 'fetchMore' | 'cellDone' | 'cellUndone' | 'scaffoldAt' | 'keptAt' | 'stairAt' | 'avoid' | 'buildItems' | 'scaffoldSurplus' | 'planAgain' | 'leftDug' | 'noWay' | 'buildBox' | 'down' | 'food' | 'onBuild'>;

/** Track B3: `restock` only with RunnerDeps.fetchMore (the job fetches, then runs the runner again). */
// (Track B15, decision 0144: `room`: the round is asked for room, not for items: the next block is in a carried box,
// no inventory slot takes it out and no carried box takes anything in; the round parks at home what the stretch does
// not place; decision 0154 addendum: `food`, a food round, for food alone)
export type RunnerEnd = { state: 'done' } | { state: 'stopped'; reason: string; alert?: boolean } | { state: 'paused' } | { state: 'restock'; items: string[]; room?: boolean; food?: boolean } | { state: 'again' };

/**
 * Track B3: what a build process drives: one runner, or a large build's job (job.ts) of one runner a section.
 * `stop()` (optional) ends what the work does besides its runner (a job's fetch round).
 */
export interface BuildWork {
  readonly plan: Plan;
  readonly stats: RunnerStats;
  readonly total: number;
  readonly busy: boolean;
  run(): Promise<RunnerEnd>;
  pause(): void;
  stop?(): void;
  etaS(): number | undefined;
  rate(): number | undefined;
  /** More for the status line (`section 3 of 12`). */
  detail?(): string | undefined;
  /** The bot stands on a scaffold column of the build (combat strikes from there without a step: Skills.perch). */
  perched?(): boolean;
  /** Scaffold blocks of the build out in the world now. */
  scaffoldsOut?(): number;
  /** Track B22: cells found holding their block already when planned (done: counted in `total`). */
  readonly found?: number | undefined;
  /** Track B34: the build's cells for the line when `total` (the work) leaves some out (a plain run: BuildRunner.cells). */
  readonly cells?: number | undefined;
  /** A work that only takes those down (after `!build stop`: a process of its own). */
  cleaner?(reason: string): BuildWork;
}

/** Track B3: a work whose run() is `clean` (taking a build's scaffold blocks down), reporting `of`'s numbers. */
export function cleanerWork(of: BuildWork, clean: () => Promise<RunnerEnd>): BuildWork {
  let busy = false;
  return {
    plan: of.plan,
    get stats() {
      return of.stats;
    },
    get total() {
      return of.total;
    },
    // (Track B34: and its counts of the cells done before and of the build's cells: the line after a stop says them too)
    get found() {
      return of.found;
    },
    get cells() {
      return of.cells;
    },
    get busy() {
      return busy || of.busy;
    },
    async run() {
      busy = true;
      try {
        return await clean();
      } finally {
        busy = false;
      }
    },
    pause: () => of.pause(),
    etaS: () => undefined,
    rate: () => of.rate(),
    detail: () => 'taking the scaffold down',
  };
}

/** Attempts per step (the first + 2 retries). */
export const STEP_ATTEMPTS = 3;
/**
 * Track B21: a descend dig that timed out waits this long, then digs once more (past the hotbar's 10 s pause after a
 * refused pull, PULL_RETRY_MS, so the tool is pulled again).
 */
export const DESCEND_AGAIN_TICKS = 220;
/** Track B43: the pickup of a pit's floor before the kept stair's climb looks this far round the feet: the box's floor, 8 to 16. */
export const FLOOR_PICK_MIN = 8;
export const FLOOR_PICK_MAX = 16;
/** Track B43: ticks that pickup may take. */
export const FLOOR_PICK_TICKS = 400;
/** Track B43: the item a shaft 1 wide is climbed on when no pillar goes up it (climbShaft). */
const LADDER = 'ladder';
/** Track B43: a ladder's plate, how thick (the registry's box: 3/16 of a block). */
export const LADDER_PLATE = 0.1875;
/** Track B43: ladders put up this many cells over the feet at most (the click's reach from a rung). */
export const LADDER_AHEAD = 4;
/** Track B43: ticks the body is pushed against the shaft's far side before its first ladders (a walk ends in the middle). */
export const LADDER_PUSH_TICKS = 8;
/** Track RF34: how far into the rim's cell the body is pushed off the top of a shaft's ladders (then it stops). */
export const RIM_IN = 0.4;
/** Track B43: ticks one climb of a shaft's ladders may take (0.2 a block a tick: 5 cells in 25). */
export const LADDER_CLIMB_TICKS = 60;
/** Track DR2: ticks the body holds the way's top rung after digging the ladder over it (the drop's pop and pickup delay). */
export const TOP_RUNG_TICKS = 20;
/** Track DR2: ticks the climb from the way's foot to its top rung may take (0.2 a tick: 6 ladders in 30). */
export const TOP_RUNG_CLIMB_TICKS = 60;
/** Track DR2: a descend dig that timed out while a bite is under way waits at most this long for it (a bite: 32 ticks). */
export const DESCEND_BITE_TICKS = 60;
/** Stands offered to one goto. */
const MAX_STANDS = 12;
/** Track B3: the tools a scaffold kind is harvested with (scaffoldItems: the kinds these take down first). */
const SCAFFOLD_TOOLS = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'].flatMap((m) => [`${m}_pickaxe`, `${m}_shovel`]);
/**
 * Track B3: the tool a fetch round brings when no carried tool harvests the scaffold kind any more (the pickaxe broke:
 * a castle's 900 scaffold blocks wear out more than three iron pickaxes; by hand cobblestone takes 10 s and drops
 * nothing). Made of the scaffold blocks themselves and two sticks.
 */
export const SCAFFOLD_PICK = 'stone_pickaxe';
/** Track B3: at most this many of SCAFFOLD_PICK a round (each takes a slot from the build's blocks). */
const SCAFFOLD_PICKS = 2;
/** Track B3: out of throwaway blocks on the ground: the pickup of the drops lying round first (radius, ticks). */
const DROPS_RADIUS = 6;
/** Track B11: the pickup after a dig-out reaches the farthest block dug (2 more for a drop's bounce), 4 to 16. */
export function outRadius(f: Cell | undefined, digs: readonly Cell[]): number {
  let far = 0;
  if (f) for (const p of digs) far = Math.max(far, Math.hypot(p.x + 0.5 - (f.x + 0.5), p.y - f.y, p.z + 0.5 - (f.z + 0.5)));
  return Math.min(16, Math.max(4, Math.ceil(far) + 2));
}
const DROPS_TICKS = 60;
/** A goto to a stand gives up after (ticks). */
const GOTO_TICKS = 1200;
/** Collect drops after this many digs. */
const COLLECT_EVERY = 16;
/** Track B4: inventory slots a load from the boxes leaves free (Supply's ROOM_MARGIN: the box, its pickup, drops). */
export const LOAD_MARGIN = 4;
/**
 * Track B15 (decision 0144): with fewer than LOAD_MARGIN + 1 free slots but this many (Supply.takeMany's least: the box
 * set down keeps two free), a load still takes one stack, of the next cells' kind first. On the Realm `nothing out of my
 * shulker boxes for the next 76 blocks (no room in my inventory: 3 free slots)` stopped the build.
 */
export const UNBOX_MIN = 3;
/** Track B4: no box cell next to the bot: stands this far off are looked at for one. */
const BOX_STAND_RADIUS = 6;
/** Track B9: with no stand within BOX_STAND_RADIUS, the nearest within this many blocks sideways (and BOX_STAND_FAR_DOWN below the feet). */
export const BOX_STAND_FAR = 32;
const BOX_STAND_FAR_DOWN = 12;
/** decision 0167: a box left on the ground within this many blocks sideways is walked to right after the box work. */
export const FALLEN_NEAR = 32;
/**
 * Track B26: a dig not under the feet (from a column top, a stand beside it, a column the bot is no longer on) whose
 * drop falls this far or more below the dug cell is noted where it lands (dropLanding); its drops are walked to once
 * the bot is on the ground, when the plain pickup round the bot left them (collectFallen).
 */
export const FALL_NOTE = 2;
/** Track B26: walks to fallen drops a pickup makes at most (the rest wait for the next). */
export const FALLEN_WALKS = 3;
/** Track B26: a walk to fallen drops: the pickup's radius round where they landed and its ticks. */
const FALLEN_RADIUS = 3;
const FALLEN_TICKS = 200;

/**
 * Track B26: the cell a drop of the block dug at `c` comes to rest in: the first cell under it above a block with a
 * collision box or a liquid (an item floats), within 64; undefined when a cell on the way is not loaded.
 */
export function dropLanding(blockAt: (p: Cell) => BlockLike | undefined, c: Cell): Cell | undefined {
  for (let y = c.y - 1; y >= c.y - 64; y--) {
    const b = blockAt({ x: c.x, y, z: c.z });
    if (!b) return undefined;
    if (b.boxes.length > 0 || /water|lava/.test(b.name)) return { x: c.x, y: y + 1, z: c.z };
  }
  return undefined;
}
/** Track B10: the box stands nearest the bot whose way out is checked (wayOut, a walk search each). */
const BOX_STAND_CHECKS = 12;
/** Track B10 (decision 0135): pockets a runner digs itself out of at most (each digging at most sim.ts DIG_MAX cells). */
export const OUT_TRIES = 6;
/** Track B10: what digging a cell costs a way out (sim.ts digWayOut): a scaffold block, the world's own, the build's. */
// (world 4: on the test server a world cost of 2 dug a trench of 3 under a ring of the build, left in the ground, over
// 2 of the ring that are placed again)
export const DIG_COST = { scaffold: 1, world: 4, build: 6, lost: 30 } as const;
/**
 * Track B11 (decision 0136): how often a column is climbed again for the cells of its top that waited for their item (the
 * load that fits the inventory is placed first, the rest after a refill on the ground), at most.
 */
export const COLUMN_CLIMBS = 4;
/** Track B21: a wait for the cell's item on a column top (`out of <item> on the column`): a climb again can place it. */
export const ITEM_WAIT = /^out of .+ on the column$/;

/** Track B28 (decision 0169 addendum): after a fill of the gear bucket found no water, the next try waits this long (ms). */
export const GEAR_RETRY_MS = 10 * 60_000;
/** Track B28 (decision 0169 addendum 3): ticks the clutch stays wanted for a body still in the air off a walkway (a fall of 48 takes about 60). */
export const CLUTCH_SETTLE = 100;
/** Track B28: when a fill of the gear bucket last found no water, by inventory (the runners of a job share it). */
const gearFailed = new WeakMap<object, number>();
/**
 * Track B27: the rank a scaffold kind gets on a column whose own cells still place it (scaffoldItems): after the other
 * kinds a carried tool harvests, before the kinds none harvests (UNHARVESTED_RANK: dug again by hand, they are lost).
 */
const HELD_RANK = 2;
const UNHARVESTED_RANK = 4;
/** Track B33: the rank a scaffold kind the build places anywhere, but not from here on, gets over one it never places. */
const OWN_RANK = 0.5;
/** Track B27: a column whose cells all wait for a cell left open under or beside them is not climbed (columnIdle). */
const IDLE = 'idle:';
/** Track B11: how far round the plan's cells the reach proof looks (sideways, and up and down). */
const REACH_MARGIN = 3;
/**
 * Track B34: the cells the whole flood of a walk's stands (BuildRunner.reachableOf) reads at most; past it no stand is
 * dropped (a large build's open ground, where the flood proves nothing anyway).
 */
export const STAND_FLOOD_NODES = 20_000;
/**
 * Track B11 (decision 0136): cut off. A plan holds from where the bot stood when it was made: its stands are joined to
 * that place, not to wherever a trip, a fall or a death leaves the bot (back from a fetch round on the ground outside
 * a house whose floor lies 2 over it, every walk to a stand was `unreachable` after a search of 120 000 nodes and
 * 28 s: 8 cells in 4 minutes, 3 218 to go). After CUT_WALKS walks in a row that found no way, with nothing done
 * between, the caller is asked to plan again from here (RunnerDeps.planAgain). When it does not, after CUT_PROBE such
 * walks the runner walks to up to CUT_PROBES stands of later steps at least PROBE_FAR from every stand it failed for:
 * one reached means a pocket (the cells behind it wait, the rest goes on); none means the bot itself is cut off, and
 * every step that needs a walk waits at once while the bot stands there.
 */
export const CUT_WALKS = 2;
/**
 * Track B13 (decision 0138): just back from a trip (a fetch round) the first walk that finds no way asks the caller to
 * plan again: the bot left the plan's stands and came back somewhere else, so one failed walk says what two said while
 * building. Each such walk searched up to half a minute.
 */
export const CUT_WALKS_BACK = 1;
/** Track B13: the stands of so many steps ahead the reach proof looks at after a trip (cutNow). */
export const CUT_AHEAD = 12;
/**
 * Track B13 (decision 0138): cut off with no plan to be had from where the bot stands, it climbs: one walk to the
 * nearest stands that may pillar up with scaffold blocks (the navigator's pillar moves; nothing is dug). The blocks
 * it leaves are the build's scaffold (dug at the end). CLIMB_TICKS: the walk's limit; CLIMB_SCAN_MAX: the cells looked
 * through for what it placed (the box of the start and the stands, 3 round it).
 */
export const CLIMB_TICKS = 2400;
export const CLIMB_SCAN_MAX = 400_000;
/**
 * Track B32: a throwaway block that appears this near the body while a climb walks (sideways and down; 2 over the feet)
 * is the climb's (RunnerDeps.blockUpdates): the navigator places its pillar and bridge blocks within reach.
 */
export const CLIMB_NEAR = 5;
export const CUT_PROBE = 4;
export const CUT_PROBES = 2;
export const PROBE_FAR = 8;
// (Track B27: `corrected`, a goto the server kept moving back to where it began: no way from here either)
const NO_WAY = /unreachable|no progress possible|no path|\bcorrected\b/;
/** Track B40: the walk failures a pit's way out (pitWayOut) answers at once: the navigator's words for no way. */
const NO_WAY_PIT = /unreachable|no progress possible|no path|stuck|trapped/;
/** Track RF34: a step given up on for its walk (skipped, or waiting): the walk's words, the blacklist's among them. */
const PIT_WALK = /\bwalk: (blacklisted|unreachable|no progress possible|no path|stuck|trapped)|no walk gets to|cut off/;
/**
 * Track B27: walks that found no way from one spot (the body within STUCK_NEAR of where the first of them started),
 * with no walk that got anywhere and no step done between them. Once the runner has found itself cut off there (no
 * plan from here, no stand farther on: CUT_PROBE) with STUCK_WALKS of them counted, the next one stops the build, and
 * STUCK_MAX stop it in any case: the bot seems stuck, and its cells stay to do (a resume goes on). On the Realm a body
 * the world model put in the air in a cave (the server had a block the model lacked) failed 765 walks from where it
 * stood in 33 minutes, every one `unreachable` in a few ticks; the runners skipped 206 columns and 1 816 cells, each
 * section planned again from there. A job keeps one record over all its runners (RunnerDeps.noWay); a runner planned
 * again starts from it. A walk that finds no way for a while and then does (the world round the bot still loading)
 * recovers within a few: Track B9's unit case fails 6 and is done.
 */
export const STUCK_WALKS = 8;
export const STUCK_MAX = 16;
export const STUCK_NEAR = 1.5;
export interface NoWayWalks {
  /** where the body stood at the first of them. */
  at?: Vec3 | undefined;
  walks: number;
  /** the runner found itself cut off there (cutOff: every cell that needs a walk waits). */
  cut: boolean;
}
/** Track B10: blocks that drop nothing (or something else) when dug by hand or a pickaxe: dug last to get out. */
const NO_DROP = /glass|pane|leaves|^ice$|packed_ice|blue_ice|glowstone|sea_lantern|bookshelf|^beehive$|bee_nest|^budding|_coral(_block|_fan)?$|^(.*_)?froglight$|^turtle_egg$|^cake$|_ore$|^stone$|^deepslate$|grass_block|mycelium|podzol|dirt_path|grass_path|^clay$|^snow$|^bush$|_bush$|azalea$/;
/** Track B10: blocks never dug to get out (unbreakable, or what they hold would spill). */
const NEVER_DIG = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal_frame|end_portal|nether_portal|light_block(_\d+)?|reinforced_deepslate|spawner|trial_spawner|vault)$|shulker_box$|chest$|barrel$|hopper$|furnace$|smoker$|dispenser$|dropper$|crafter$/;
/** Track B10: a block that falls when the one under it goes. */
const FALLS = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|[a-z_]+_concrete_powder|anvil|chipped_anvil|damaged_anvil|dragon_egg|pointed_dripstone)$/;

const WORK = new Set<Step['op']>(['place', 'dig', 'replace']);
/**
 * Track B39: a step of the build's work (counted, its cell marked done): not one of the way the plan makes into a storey
 * no walk reaches (its ladders, the digs of its hatch and of its ladders) nor the hatch placed again.
 */
const isWork = (s: Step): boolean => WORK.has(s.op) && !(s.op === 'dig' && s.way) && !(s.op === 'place' && (s.temp === true || s.again === true));

/**
 * Track B14 (decision 0140): the items a place or replace step uses up (states.ts itemsUsed: a cake and the candle that
 * goes on it; nothing for water, whose bucket stays).
 */
function usedBy(s: Step, blockAt?: (p: Cell) => BlockLike | undefined): [string, number][] {
  if (s.op === 'replace') return [[s.item, 1]];
  if (s.op !== 'place') return [];
  // Track B17 (decision 0146): a layered cell (snow layers, pickles, candles) what it still lacks on the block there now
  if (s.pl && blockAt && layeredOf(s.pl)) return itemsLeft(s.pl, blockAt(s.pos));
  return s.pl ? itemsUsed(s.pl) : [[s.item, 1]];
}

/** Track B14: ticks a water cell that fills by itself is waited for, and a pour's source or a bubble column for. */
export const WATER_SELF_TICKS = 200;
export const WATER_POUR_TICKS = 60;
/** Track B14: ticks a source over soul sand or magma is given to become a bubble column (measured: under 60). */
export const WATER_BUBBLE_TICKS = 160;
/** Track B14: ticks for a source the bucket took to come back before the next take. */
export const WATER_BACK_TICKS = 80;

export class BuildRunner implements BuildWork {
  readonly plan: Plan;
  private readonly d: RunnerDeps;
  private readonly log: Logger;
  /** Next step. */
  index = 0;
  readonly stats: RunnerStats = { placed: 0, dug: 0, replaced: 0, scaffoldsPlaced: 0, scaffoldsRemoved: 0, skipped: [], processed: 0, activeMs: 0, retries: 0, walks: 0, time: Object.fromEntries(TIME_KINDS.map((k) => [k, 0])) as Record<TimeKind, number> };
  /** Work steps in the plan. */
  readonly total: number;
  /**
   * Track B34 (decision 0160 addendum 5): a plain run's line counts the cells holding another block (left as they are)
   * in its total, as a job's does (their section's work). Before, `!build status` said `/ 215` for a build of 218 with 3
   * such cells, its resume and end `of 218`. (Its cells in place already are no work, as a new job's.)
   */
  get cells(): number | undefined {
    return placeKind(this.plan) && this.plan.occupied ? this.total + this.plan.occupied : undefined;
  }

  /** Track B17: the world's block at a cell (a layered step's items left are read on it). */
  private readonly at = (p: Cell): BlockLike | undefined => this.d.blockAt(p);
  private epoch = 0;
  private running = false;
  private since: number | undefined;
  /** Target cells not placed yet (never stood in). */
  private readonly pending = new Set<string>();
  private digsSinceCollect = 0;
  /**
   * Track B26: the bases of the columns given up for their head room (a block over the jump the body cannot get out
   * from under): the job plans its later sections without a column there (PlanOptions.noBases).
   */
  readonly noBases = new Set<string>();
  /** Track B26: where the drops of digs not under the feet landed (noteFall), by key: walked to by collectFallen. */
  private readonly fallen = new Map<string, Cell>();
  /** Track RF32: the kept stair's steps held from other walks and digs (RunnerDeps.stairAt), by key. */
  private readonly stairHeld = new Map<string, Cell>();
  /** Track B43: the pit's floor picked up before the kept stair's climb (once a run). */
  private floorPicked = false;
  /** Track RF32: every step of the plan's kept stair (dig steps with `stair`), by key. */
  private stairKeys: Set<string> | undefined;
  /** Step indices already counted. */
  private readonly finished = new Set<number>();
  /** Scaffold blocks out in the world now (lent from the throwaway reserve until they are dug). */
  private lent = 0;
  /** Cells of the scaffold blocks this runner placed and has not dug yet. */
  private readonly outstanding = new Set<string>();
  /** Set when the bot left a column it was building from (resume): dig it away and pillar again. */
  private rebuild: { base: Cell; height: number } | undefined;
  /** Track BJ: every cell the build places, digs or scaffolds (a refill's box never stands there). */
  private readonly footprint = new Set<string>();
  /** Track BJ: items taken out of carried boxes by name (stowed again at the end, what is left of them). */
  private readonly refilled = new Map<string, number>();
  /** Track B1: the attempt of the running step (0 = the first): a wrong state is kept on the last. */
  private attempt = 0;
  /** Track B1: the final check (states that follow the neighbours) is done. */
  private checked = false;
  /** Track B1: wrong blocks dug since the last wide pickup (their drops may lie about). */
  private wrongDug = 0;

  /** Track B3: what the place and dig calls count as now (`pillar` while pillaring up or coming down a column). */
  private clickKind: TimeKind = 'place';
  /** Track B3: steps that asked for a restock once (a second shortage there stops as before). */
  private readonly restocked = new Set<number>();
  /**
   * Track B15 (decision 0144): the kinds each such step asked for: a step of two items (a candle cake: the cake, then the
   * candle) asks once for each (on the Realm kit the house stopped `out of candle` at home right after the cake's round).
   */
  private readonly restockedFor = new Map<number, Set<string>>();
  /** Track B15 (decision 0144): steps that asked for a room round once (a second time there stops as before). */
  private readonly roomAsked = new Set<number>();
  /** Track B15: kinds a round went on without (job.ts roundShort): their cells wait rather than stop the build. */
  private readonly short = new Set<string>();

  /** Track B15: a round went on without these kinds: their cells wait (skipped at the end, tried again by the job). */
  shortOf(items: readonly string[]): void {
    for (const it of items) this.short.add(it);
  }
  /** Track B3: a round was asked for SCAFFOLD_PICK and none harvests the scaffold kind yet (asked once until one does). */
  private toolAsked = false;
  /** Track B25: the scaffold kind the tool was asked for (a tool the wear rule lets dig it ends the ask). */
  private toolKind: string | undefined;
  /** Track B21: the scaffold blocks are dug with the tool kept back for mending (none other could be got: keptTool). */
  private keptDig = false;

  /** Track B21: the dig's tool: the kept tool's slot for a scaffold kind while keptDig, else the digger's own choice. */
  private keptOpts(p: Cell): { tool?: number } | undefined {
    if (!this.keptDig || !this.d.keptTool) return undefined;
    const b = this.d.blockAt(p);
    if (!b) return undefined;
    const k = blockId(b.name);
    if (!(this.d.reserve().throwaway ?? THROWAWAY_BLOCKS).includes(k)) return undefined;
    if (this.d.harvests?.(k)) return undefined; // a tool came that the wear rule lets the digger use
    const t = this.d.keptTool(k);
    return t ? { tool: t.slot } : undefined;
  }

  constructor(plan: Plan, deps: RunnerDeps) {
    this.plan = plan;
    this.d = this.timed(deps);
    this.dim0 = deps.dimension?.();
    this.log = deps.log ?? silentLogger;
    this.noWay = deps.noWay ?? { walks: 0, cut: false };
    this.total = plan.steps.filter(isWork).length;
    // (Track B39: not a way up's hatch placed again: its ladder is climbed through that cell until the storey is done)
    for (const s of plan.steps) if (s.op === 'place' && !s.again) for (const c of cellsOf(s)) this.pending.add(key(c));
    // Track B10: the build's cells already holding their block are the build's too (a dig-out digs them last)
    for (const b of plan.spec.places) this.targets.add(key(b.pos));
    for (const [j, s] of plan.steps.entries()) {
      if (s.op === 'place') {
        for (const c of cellsOf(s)) {
          this.footprint.add(key(c));
          if (!s.temp) this.targets.add(key(c)); // (Track B39: a ladder of a way up is no cell of the build)
        }
        if (!s.temp && !s.again) this.stepAt.set(key(s.pos), j);
      } else if ('pos' in s) {
        this.footprint.add(key(s.pos));
        if (s.op === 'scaffold') this.loose.add(key(s.pos));
        else this.targets.add(key(s.pos));
      } else {
        for (let k = 0; k <= s.height; k++) {
          this.footprint.add(key(add(s.base, 0, k, 0)));
          this.loose.add(key(add(s.base, 0, k, 0)));
        }
      }
      // Track B4 (decision 0129): nor on a planned stand (the feet and the head cell)
      if ('stand' in s && s.stand) {
        for (const c of [s.stand, add(s.stand, 0, 1, 0)]) {
          this.footprint.add(key(c));
          this.loose.add(key(c));
        }
      }
    }
  }

  /** Track B10: the plan's target cells (placed, dug or replaced). */
  private readonly targets = new Set<string>();
  /** Track B10: the plan's stands, scaffold cells and columns: never a box's cell, even when the build's cells are let go. */
  private readonly loose = new Set<string>();
  /** Track B10: the place step of each target cell. */
  private readonly stepAt = new Map<string, number>();
  /** Track B10: place steps whose block went in (`finished` has the skipped ones too). */
  private readonly placedOk = new Set<number>();
  /**
   * Track B10: cells of this plan dug to get out, placed again before the run ends (cell key -> its place step, `j` when
   * it is one of the plan's; a plain block the plan found there already gets a step of its own when no job places it).
   */
  private readonly undone = new Map<string, { step: Extract<Step, { op: 'place' }>; j?: number }>();
  /** Track B10: the build's blocks by cell (what a cell dug was). */
  private specAt: Map<string, { name: string; states?: Readonly<Record<string, unknown>> }> | undefined;
  /** Track B10: pockets dug out of so far, and the feet cell of the last walk that failed (two there: the strict search). */
  private outTries = 0;
  private failedAt: string | undefined;
  /** Track RF34: steps given up on for a walk from inside a pit (notePitFail), the round that runs them again (pitRetry). */
  private readonly pitFailed = new Set<number>();
  private readonly pitAt = new Map<string, boolean>();
  private pitRetried = false;
  private retryOnly: Set<number> | undefined;
  /** Track B10: why the last box job failed (a refill's reason: the stop says it instead of `out of`). */
  private lastBoxWhy: string | undefined;
  /**
   * Track B11 (decision 0136): cells this run should have filled and left open (skipped or waiting, still air): a later
   * cell that stands on one or has only it to click waits with it.
   */
  private readonly missing = new Set<string>();
  /** Track B11: steps waiting (never tried three times): step index -> why. Skipped at the end, the job tries them again. */
  private readonly waiting = new Map<number, string>();
  /** Track B11: times each column (its first pillar's base) was climbed again for its waiting cells. */
  private readonly climbs = new Map<string, number>();
  /** Track B11: bumped by every step done (the reach proof's set holds while it is unchanged). */
  private version = 0;
  /** Track B11: the last reach proof: the cells a walk from the feet could get to, at `version`. */
  private reached: { v: number; seen: Set<string> } | undefined;
  /** Track B34: the feet cell (and world version) a short walk from the ground last found no way from (standWalk). */
  private noShortWay: string | undefined;
  /** Track B11: the box the reach proof looks in (the plan's cells and stands, grown by REACH_MARGIN). */
  private reachArea: Area | undefined;
  /** Track B11: walks in a row that found no way (nothing done between), and the stands they were for. */
  private cutWalks = 0;
  private readonly cutGoals: Cell[] = [];
  /** Track B22: stands a walk to touched unloaded world (given up after one try). */
  private readonly unloadedStands = new Set<string>();
  /** Track B11: the feet cell the bot is cut off at (every walk from it waits), and whether the caller was asked. */
  private cut: string | undefined;
  private cutAsked = false;
  /** Track B13: back from a trip, until a step is done or a walk made (CUT_WALKS_BACK). */
  private tripBack = false;
  /** Track B13: the feet cells a climb was tried from (once a cell). */
  private readonly climbedFrom = new Set<string>();
  /** Track B27 (STUCK_WALKS): the walks that found no way from one spot (the job's record, else this runner's). */
  private readonly noWay: NoWayWalks;
  /** Track B27: why the run stops: the bot seems stuck (set by a walk, acted on after the step). */
  private stuckLine: string | undefined;

  /** Track B4: a cell no shulker box is set down on (the plan's cells, scaffolds and stands; the job's whole build). */
  private noBox = (p: Cell): boolean => this.footprint.has(key(p)) || (this.d.avoid?.(p) ?? false);

  /** Track B4: noBox for a fetch round's box steps (the job's). */
  boxBanned(p: Cell): boolean {
    return this.noBox(p);
  }

  /** Track B4: a fetch round ran: the next run() loads the stretch ahead out of the boxes first. */
  private reloadAsked = false;

  reload(): void {
    this.reloadAsked = true;
  }

  /** Track B3: the deps with their time counted by kind (stats.time). */
  private timed(d: RunnerDeps): RunnerDeps {
    const t = this.stats.time;
    const count = async <T>(k: () => TimeKind, p: () => Promise<T>): Promise<T> => {
      const kind = k();
      const t0 = performance.now();
      try {
        return await p();
      } finally {
        t[kind] += performance.now() - t0;
      }
    };
    const supply = (s: RunnerSupply | undefined): RunnerSupply | undefined =>
      s && {
        carried: (n) => s.carried(n),
        ensure: (n, k, o) => count(() => 'refill', () => s.ensure(n, k, o)),
        stow: (n, k, o) => count(() => 'refill', () => s.stow(n, k, o)),
        ...(s.room ? { room: (n: string | readonly string[]) => s.room!(n) } : {}),
        ...(s.recover ? { recover: (c: () => boolean) => count(() => 'refill', () => s.recover!(c)) } : {}),
        // Track B4
        ...(s.contents ? { contents: () => s.contents!() } : {}),
        ...(s.freeSlots ? { freeSlots: () => s.freeSlots!() } : {}),
        ...(s.takeMany ? { takeMany: (w: Record<string, number>, o: { cancelled?: () => boolean; avoid?: (p: Cell) => boolean }) => count(() => 'refill', () => s.takeMany!(w, o)) } : {}),
        ...(s.stowMany ? { stowMany: (k: Record<string, number>, o: { cancelled?: () => boolean; avoid?: (p: Cell) => boolean; notInto?: (name: string) => boolean }) => count(() => 'refill', () => s.stowMany!(k, o)) } : {}),
        ...(s.outstanding ? { outstanding: () => s.outstanding!() } : {}),
      };
    // Track B28 (decision 0169): the navigator never walks a walkway (no sneak, a sprint, a jump): off it first; a click
    // there holds the sneak again after it (the place skill lets the key go after a sneak click)
    const off = async (): Promise<void> => {
      if (this.plan.walkways && this.onWalkway()) await this.offWalkway(this.epoch, 'a walk');
    };
    const hold = <T>(r: T): T => {
      if (this.plan.walkways && d.walkMove && this.onWalkway()) holdEdge(d.walkMove);
      return r;
    };
    return {
      ...d,
      goto: async (g, o) => {
        await off();
        return count(() => 'walk', () => d.goto(g, o));
      },
      place: (p, o) => count(() => this.clickKind, () => d.place(p, o)).then(hold),
      dig: (p, o) => count(() => (this.clickKind === 'pillar' ? 'pillar' : 'dig'), () => d.dig(p, o?.offGround ? { ...this.keptOpts(p), offGround: true } : this.keptOpts(p))).then(hold),
      // (Track B28: the pickup walks to the drops: never up on a walkway)
      collect: (r, n) => (this.plan.walkways && this.onWalkway() ? Promise.resolve({ ok: false, reason: 'up on a walkway' }) : count(() => 'collect', () => d.collect(r, n))),
      waitTicks: (n) => count(() => (this.clickKind === 'pillar' ? 'pillar' : 'wait'), () => d.waitTicks(n)),
      ...(d.tap ? { tap: (p: Cell, v?: { yaw: number; pitch: number }) => count(() => 'place', () => d.tap!(p, v)) } : {}),
      ...(d.placeMany ? { placeMany: (c: readonly Cell[], o: ManyOptions) => count(() => this.clickKind, () => d.placeMany!(c, o)).then(hold) } : {}),
      ...(d.walkMove ? { walkMove: this.walkMover(d.walkMove, (n) => count(() => 'walk', () => d.walkMove!.waitTicks(n))) } : {}),
      get supply() {
        return supply(d.supply);
      },
    };
  }

  get busy(): boolean {
    return this.running;
  }

  get done(): boolean {
    return this.index >= this.plan.steps.length;
  }

  /** Stop the running step (it ends `paused`); run() continues later at the same step. */
  pause(): void {
    this.epoch++;
    this.d.cancel();
    this.tickClock();
  }

  private tickClock(): void {
    if (this.since !== undefined) this.stats.activeMs += performance.now() - this.since;
    this.since = undefined;
  }

  /** Seconds left at the rate so far (work steps), undefined before the first one. */
  etaS(): number | undefined {
    const ms = this.stats.activeMs + (this.since !== undefined ? performance.now() - this.since : 0);
    if (this.stats.processed === 0 || ms <= 0) return undefined;
    return ((this.total - this.stats.processed) * ms) / this.stats.processed / 1000;
  }

  /** Work steps per minute so far. */
  rate(): number | undefined {
    const ms = this.stats.activeMs + (this.since !== undefined ? performance.now() - this.since : 0);
    // (Track RF35: the cells done, not the ones skipped: a clear of 1 skipped cell said `133 blocks/min` for 0 dug)
    const done = this.stats.placed + this.stats.dug + this.stats.replaced;
    return ms > 0 && done > 0 ? (done * 60_000) / ms : undefined;
  }

  async run(): Promise<RunnerEnd> {
    if (this.running) return { state: 'stopped', reason: 'already running' };
    const away = this.awayFrom();
    if (away) return { state: 'stopped', reason: away }; // (Track RF33: the build is in the dimension it began in)
    this.holdStair();
    const end = await this.runSteps();
    // (Track RF32: a pause or a round keeps the stair held: the job runs on with it)
    if (end.state !== 'paused' && end.state !== 'restock') this.letStairGo();
    return end;
  }

  /**
   * Track RF32: the kept stair's steps still standing from the next step on, held from every other walk and dig while
   * the run lives (RunnerDeps.stairAt: the navigator's kept cells, the direct digs' rules).
   */
  private holdStair(): void {
    // (Track B43: and the steps of a job's stair a later section digs, standing in this one's layers or over them)
    for (const c of this.plan.stairHold ?? []) {
      const b = this.d.blockAt(c);
      if (b && !isAirName(b.name)) this.holdStep(c);
    }
    if (!this.plan.stair) return;
    for (let j = this.index; j < this.plan.steps.length; j++) {
      const s = this.plan.steps[j]!;
      if (s.op !== 'dig' || !s.stair) continue;
      const b = this.d.blockAt(s.pos);
      if (b && !isAirName(b.name)) this.holdStep(s.pos);
    }
  }

  private holdStep(c: Cell): void {
    const k = key(c);
    if (this.stairHeld.has(k)) return;
    this.stairHeld.set(k, c);
    this.d.stairAt?.(c, true);
  }

  private letStep(c: Cell): void {
    if (!this.stairHeld.delete(key(c))) return;
    this.d.stairAt?.(c, false);
  }

  private letStairGo(): void {
    for (const c of [...this.stairHeld.values()]) this.letStep(c);
  }

  /** Track RF32: the kept stair's steps held now (the tests). */
  stairHeldNow(): Cell[] {
    return [...this.stairHeld.values()];
  }

  /** Track RF32: `c` is a step of the plan's kept stair. */
  private isStairStep(c: Cell): boolean {
    if (!this.stairKeys) {
      this.stairKeys = new Set();
      for (const s of this.plan.steps) if (s.op === 'dig' && s.stair) this.stairKeys.add(key(s.pos));
    }
    return this.stairKeys.has(key(c));
  }

  private async runSteps(): Promise<RunnerEnd> {
    const epoch = ++this.epoch;
    this.running = true;
    this.since = performance.now();
    try {
      // Track BJ: a paused refill's box first, never in a column phase (the walk would leave the column top)
      if (this.d.supply?.recover && !this.inColumnPhase() && this.d.onGround()) await this.d.supply.recover(() => epoch !== this.epoch);
      if (epoch !== this.epoch) return { state: 'paused' };
      this.checkColumn();
      // Track B4: the stretch ahead out of the boxes in one go (at the start, after a fetch round), on the ground only
      if ((this.index === 0 || this.reloadAsked) && !this.inColumnPhase() && this.d.onGround()) {
        this.reloadAsked = false;
        await this.restock(epoch);
        if (epoch !== this.epoch) return { state: 'paused' };
      }
      if (this.index === 0 && this.plan.scaffoldPeak > 0) await this.topUpScaffold(this.plan.scaffoldPeak, epoch); // Track BJ
      // Track B28 (decision 0169 addendum): the water bucket is build gear: an empty one filled before the columns
      if (!this.inColumnPhase() && this.d.onGround() && !this.onWalkway()) {
        await this.fillGear(epoch);
        if (epoch !== this.epoch) return { state: 'paused' };
      }
      for (;;) {
        while (this.index < this.plan.steps.length) {
          if (epoch !== this.epoch) return { state: 'paused' };
          // Track RF34: a round for the cells a walk failed for in a pit passes every other step
          if (this.retryOnly && !this.retryOnly.has(this.index)) {
            this.index++;
            continue;
          }
          // decision 0154 addendum: food before the next step (a food round off a column, or a stop before starving to death)
          const food = this.d.food?.();
          if (food?.kind === 'stop') return await this.stopCleaning(food.why, epoch);
          if (food?.kind === 'round' && !this.inColumnPhase() && this.d.onGround() && !this.onWalkway()) return await this.restockOut({ state: 'restock', items: [], food: true }, epoch);
          if (this.plan.walkways) await this.walkwayClutch(this.onWalkway()); // Track B28
          const step = this.plan.steps[this.index]!;
          // Track B11: a column climbed again for its waiting cells passes what it did the first time
          if (this.finished.has(this.index) && this.doneBefore(step)) {
            this.index++;
            continue;
          }
          let last = 'failed';
          let ok = false;
          let idle: string | undefined;
          let wait = this.waitsFor(step) ?? this.cutWait(step);
          for (let attempt = 0; attempt < STEP_ATTEMPTS && !wait; attempt++) {
            if (attempt > 0) {
              this.stats.retries++;
              await this.d.waitTicks(5);
            }
            if (epoch !== this.epoch) return { state: 'paused' };
            this.attempt = attempt;
            const r = await this.exec(step, epoch);
            if (epoch !== this.epoch) {
              this.lateScaffold(step); // Track RF56
              this.lateCell(step); // Track RF58 (the cell did not hold it when the step began)
              return { state: 'paused' };
            }
            if (r === true) {
              ok = true;
              this.version++;
              this.joined();
              this.unstuck();
              break;
            }
            // Track B27: walks in a row found no way from where the bot stands: stopped, the cells not skipped
            if (this.stuckLine !== undefined) return await this.stopStuck(epoch);
            if (r.startsWith('fatal:')) return await this.stopCleaning(r.slice(6), epoch);
            // Track B3: out of a block on the ground with a restock: the job fetches, then runs this step again
            // (Track B15: `restock:room:<item>`: a round for room, the item in a carried box)
            if (r.startsWith('restock:room:')) return await this.restockOut({ state: 'restock', items: r.slice(13).split(','), room: true }, epoch);
            if (r.startsWith('restock:')) return await this.restockOut({ state: 'restock', items: r.slice(8).split(',') }, epoch);
            // Track B11: cut off from the plan's stands: the caller plans again from where the bot stands
            if (r === 'again:') return { state: 'again' };
            // Track B27: a column none of whose cells can be clicked: not climbed, its cells wait
            if (r.startsWith(IDLE)) {
              idle = r.slice(IDLE.length);
              break;
            }
            // Track B11: a cell that cannot be done now waits (no second try): its item on a column top, a walk proved impossible
            if (r.startsWith('wait:')) {
              wait = r.slice(5);
              break;
            }
            // Track B26: a failure the same way again cannot mend (a column with no head room): no second try
            if (r.startsWith(ONCE)) {
              last = r.slice(ONCE.length);
              break;
            }
            last = r;
            if ((step.op === 'place' || step.op === 'dig' || step.op === 'replace') && step.top && !this.atTop(step.top)) break; // no walking back up: skip
          }
          if (idle !== undefined) {
            this.idleColumn(idle);
            continue;
          }
          if (wait) {
            this.notePitFail(step, wait); // (where the walk failed: before anything else is done)
            this.wait(step, wait);
            this.index++;
            continue;
          }
          if (!ok) this.notePitFail(step, last);
          this.finishStep(step, ok, last);
          if (step.op === 'descend' && ok) {
            // Track B11 (decision 0136): the column's waiting cells: refilled on the ground and climbed again
            const again = this.columnAgain();
            if (Array.isArray(again)) return await this.restockOut({ state: 'restock', items: again }, epoch);
            if (again) continue;
          }
          this.index++;
        }
        // Track RF34: out of the pit now, the cells a walk failed for from inside it once more
        if (!this.pitRetry()) break;
      }
      this.retryOnly = undefined;
      // Track B11: what still waits is skipped (a job plans it once more right after the section, bottom up)
      this.endWaiting();
      // Track RF34: what a climb left, dug (a job digs it by sections of its own: leftDug)
      await this.digClimbLeft(epoch);
      if (epoch !== this.epoch) return { state: 'paused' };
      // Track B10: the cells dug to get out, placed again
      if (this.undone.size) {
        await this.placeUndone(epoch);
        if (epoch !== this.epoch) return { state: 'paused' };
      }
      if (!this.checked) {
        await this.finalCheck(epoch); // Track B1
        if (epoch !== this.epoch) return { state: 'paused' };
        this.checked = true;
      }
      // Track RF56: the section never ends shut in a pit it dug (outOfOwnPit)
      await this.outOfOwnPit(epoch, "the section's end");
      if (epoch !== this.epoch) return { state: 'paused' };
      // Track B28 (decision 0169): the section ends on the ground (the job's walks start there)
      await this.offWalkway(epoch, "the section's end");
      if (epoch !== this.epoch) return { state: 'paused' };
      await this.collectNow(6, 200);
      await this.stowRest(epoch); // Track BJ
      return { state: 'done' };
    } finally {
      this.running = false;
      if (this.clutchOn) await this.walkwayClutch(false); // (Track B28: the guard's own rule again)
      if (epoch === this.epoch) this.tickClock();
    }
  }

  /**
   * Track B28 (decision 0169 addendum 3): while the body stands on a walkway any fall is the fall guard's to clutch. Its own
   * rule lets a fall go by that leaves fallMargin (the probe's husk knocked the bot off a strip 13 up: 10 HP, no clutch;
   * the sneak's edge rule does not hold against a knock). The water bucket goes into the hotbar first.
   */
  private async walkwayClutch(on: boolean): Promise<void> {
    if (!this.d.clutchWanted) return;
    if (on && !this.clutchOn) await this.d.bucketUp?.();
    // (a fall under way stays the clutch's until the body is down: the wish is let go on the ground only)
    if (!on && this.clutchOn) for (let i = 0; i < CLUTCH_SETTLE && !this.d.onGround(); i++) await this.d.waitTicks(1);
    this.clutchOn = on;
    this.d.clutchWanted(on);
  }

  private clutchOn = false;

  /** Track B3: the job's restock round failed: the scaffold blocks down as for a stop (stopCleaning). */
  async cleanup(reason: string): Promise<RunnerEnd> {
    if (this.running) return { state: 'stopped', reason };
    const away = this.awayFrom();
    if (away) {
      this.log.warn(`build: the scaffold blocks are not taken down: ${away}`);
      return { state: 'stopped', reason: `${reason}; the scaffold stays (${away})` };
    }
    const epoch = ++this.epoch;
    this.running = true;
    try {
      return await this.stopCleaning(reason, epoch);
    } finally {
      this.running = false;
      this.letStairGo(); // (Track RF32)
    }
  }

  /**
   * The build cannot go on (out of a block): take the scaffold blocks it placed down again first (the
   * descend and unscaffold steps ahead whose blocks are out), so the bot is not left on a column.
   */
  private async stopCleaning(reason: string, epoch: number): Promise<RunnerEnd> {
    for (let j = this.index; j < this.plan.steps.length && this.outstanding.size > 0; j++) {
      if (epoch !== this.epoch) return { state: 'paused' };
      const s = this.plan.steps[j]!;
      const mine = s.op === 'descend' ? Array.from({ length: s.height }, (_, k) => add(s.base, 0, k, 0)).some((c) => this.outstanding.has(key(c))) : s.op === 'unscaffold' && this.outstanding.has(key(s.pos));
      if (!mine) continue;
      const r = await this.exec(s, epoch);
      if (r === true && s.op === 'unscaffold') {
        this.stats.scaffoldsRemoved++;
        this.lent = Math.max(0, this.lent - 1);
        this.out(s.pos, false);
      }
    }
    await this.outOfOwnPit(epoch, 'the stop'); // Track RF56
    await this.offWalkway(epoch, 'the stop'); // Track B28
    await this.collectNow(6, 200);
    await this.stowRest(epoch); // Track BJ
    return { state: 'stopped', reason };
  }

  /** Track B3: where the next step works from (its stand, a column's base, its cell): the walk back after a fetch round. */
  nextPlace(): Cell | undefined {
    for (let j = this.index; j < this.plan.steps.length; j++) {
      const s = this.plan.steps[j]!;
      if (this.finished.has(j)) continue;
      if (s.op === 'pillar' || s.op === 'descend') return s.base;
      if (s.stand) return s.stand;
      return s.pos;
    }
    return undefined;
  }

  /**
   * Track B3: the items the steps left place (a large build's next fetch round), the scaffold blocks at most out at
   * once, and the scaffold tool while the runner wants one (it asked: none carried harvests the scaffold kind) and
   * scaffold blocks are left to dig (`tool`: SCAFFOLD_PICK, enough for those digs, at most SCAFFOLD_PICKS).
   */
  remainingNeed(): { items: Map<string, number>; scaffolds: number; tool?: { item: string; n: number }; seq: { item: string; n: number }[]; kept: number } {
    const items = new Map<string, number>();
    // Track B10: the items in build order (a round takes them in this order until its room runs out)
    const seq: { item: string; n: number }[] = [];
    let out = this.outstanding.size;
    let peak = out;
    let digs = out;
    for (let j = this.index; j < this.plan.steps.length; j++) {
      const s = this.plan.steps[j]!;
      if (this.finished.has(j)) continue;
      if (s.op === 'place' || s.op === 'replace') {
        for (const [item, n] of usedBy(s, this.at)) {
          items.set(item, (items.get(item) ?? 0) + n);
          seq.push({ item, n });
        }
        // Track B14: the buckets the water left to pour asks for, once (they are kept, not used up)
        if (s.op === 'place' && s.pl?.water && !items.has('bucket')) {
          const n = this.needOf('bucket', j);
          items.set('bucket', n);
          seq.push({ item: 'bucket', n });
        }
      } else if (s.op === 'scaffold') {
        out++;
        digs++;
      } else if (s.op === 'pillar') {
        digs += Math.max(0, s.height - out);
        out = Math.max(out, s.height);
      } else if (s.op === 'unscaffold') out = Math.max(0, out - 1);
      else if (s.op === 'descend') {
        // Track B22: the blocks a column leaves standing are used up (still held: the round brings them)
        out = Math.max(0, out - s.height + (s.keep ?? 0));
        digs = Math.max(0, digs - (s.keep ?? 0));
      }
      peak = Math.max(peak, out);
    }
    // Track B27: the blocks this section's columns leave standing in all (the job's guess for the sections after it)
    const kept = this.plan.steps.reduce((a, s) => a + (s.op === 'descend' ? (s.keep ?? 0) : 0), 0);
    // (Track B25: nor once a tool the wear rule lets dig the kind is carried: the round brought one, a later toolRestock
    // ends the ask; before, every round until then asked SCAFFOLD_PICKS more on top of the fresh ones carried)
    if (digs === 0 || !this.toolAsked || (this.toolKind !== undefined && this.d.harvests?.(this.toolKind))) return { items, scaffolds: peak, seq, kept };
    // the ones carried are worn (none harvests the kind) and the bill would count them as had: that many more
    const n = Math.min(SCAFFOLD_PICKS, Math.ceil(digs / (maxDurability(SCAFFOLD_PICK) ?? 131))) + this.d.inventory.count(SCAFFOLD_PICK);
    return { items, scaffolds: peak, tool: { item: SCAFFOLD_PICK, n }, seq, kept };
  }

  /**
   * Track B3: the scaffold kind a column of `height` will use that nothing carried harvests (the kinds that are
   * harvested, dirt by hand, are fewer than its blocks: the column goes on with the next kind), else its first kind.
   */
  private columnKind(height: number): string | undefined {
    const kinds = this.scaffoldItems();
    let ok = 0;
    for (const k of kinds) {
      if (this.harvested(k)) ok += this.d.inventory.count(k);
      else if (ok < height) return k;
    }
    return kinds[0];
  }

  // ---- Track BJ: the carried shulker boxes

  /** Items of `item` the steps from `from` on place (until `until`, exclusive). */
  private needOf(item: string, from = this.index, until = this.plan.steps.length): number {
    let n = 0;
    let water = 0;
    for (let j = from; j < until; j++) {
      const s = this.plan.steps[j]!;
      if ((s.op !== 'place' && s.op !== 'replace') || this.finished.has(j)) continue;
      for (const [it, k] of usedBy(s, this.at)) if (it === item) n += k;
      if (s.op === 'place' && s.pl?.water && !s.self) water++;
    }
    // Track B14: the buckets the pours left ask for (the plan's count, never more than the pours)
    if (item === 'bucket') return n + Math.min(water, this.plan.materials.bucket ?? 1);
    return n;
  }

  /** Loose items of `item` the throwaway reserve holds back (what the other throwaway kinds leave of it; 0 for other kinds). */
  private reserveFor(item: string): number {
    const r = this.reserve();
    const kinds = r.throwaway ?? THROWAWAY_BLOCKS;
    if (!kinds.includes(item)) return 0;
    return Math.max(0, r.throwawayMin - kinds.filter((k) => k !== item).reduce((n, k) => n + this.d.inventory.count(k), 0));
  }

  /**
   * Track B11 (decision 0136): the stretch ahead: the place steps from `from` on, in order, as far as their items (and
   * the throwaway reserve's share of a throwaway kind) fit in `cap` stacks (the first step's item always). `need`: what
   * the stretch places by item, in the order of first use; `rest`: what the steps from `from` to the plan's end place;
   * `next`: each item's first step.
   */
  private stretch(from: number, cap: number): { need: Map<string, number>; rest: Map<string, number>; next: Map<string, number> } {
    const need = new Map<string, number>();
    const rest = new Map<string, number>();
    const next = new Map<string, number>();
    const stack = (k: string) => Math.max(1, maxStackOf(k));
    const reserve = new Map<string, number>();
    const res = (k: string): number => {
      let v = reserve.get(k);
      if (v === undefined) reserve.set(k, (v = this.reserveFor(k)));
      return v;
    };
    let stacks = 0;
    let open = true;
    for (let j = from; j < this.plan.steps.length; j++) {
      const st = this.plan.steps[j]!;
      if ((st.op !== 'place' && st.op !== 'replace') || this.finished.has(j)) continue;
      // (Track B14: by the items the step uses up: a cake and a candle; water uses none)
      for (const [item, n] of usedBy(st, this.at)) {
        rest.set(item, (rest.get(item) ?? 0) + n);
        if (!next.has(item)) next.set(item, j);
        if (!open) continue;
        const cur = need.get(item);
        const more = Math.ceil(((cur ?? 0) + n + res(item)) / stack(item)) - (cur === undefined ? 0 : Math.ceil((cur + res(item)) / stack(item)));
        if (stacks + more > cap && need.size > 0) open = false;
        else {
          need.set(item, (cur ?? 0) + n);
          stacks += more;
        }
      }
    }
    return { need, rest, next };
  }

  /**
   * Track B11: the loose kinds a carried box takes when the build needs their slots: the build's own items (this plan's,
   * and a job's whole build: RunnerDeps.buildItems), never a throwaway kind (the scaffold) or a shulker box.
   */
  private stowable(): string[] {
    const throwaway = this.d.reserve().throwaway ?? THROWAWAY_BLOCKS;
    const kinds = new Set<string>([...Object.keys(this.plan.materials), ...(this.d.buildItems?.() ?? [])]);
    for (const st of this.plan.steps) if (st.op === 'replace' || st.op === 'place') for (const [item] of usedBy(st)) kinds.add(item);
    // (Track B14: never a bucket: a full one is another item, which no box counts)
    // (Track B16: a throwaway kind the build places, past the reserve's share of it: stowKeep keeps that share loose)
    return [...kinds].filter((k) => (!throwaway.includes(k) || this.d.inventory.count(k) > this.stowKeep(k)) && !k.endsWith('shulker_box') && k !== 'bucket' && !k.includes('/') && this.d.inventory.count(k) > 0);
  }

  /**
   * Track B16 (decision 0145): what a stow of a stowable kind keeps loose: the throwaway reserve's share of a throwaway
   * kind (the scaffold blocks), none of any other. On the Realm kit a round took 355 dirt for a house that places dirt,
   * all of it loose in 6 slots (a throwaway kind was never stowed), and the runner was left 2 free slots.
   */
  private stowKeep(k: string): number {
    if (!(this.d.reserve().throwaway ?? THROWAWAY_BLOCKS).includes(k)) return 0;
    // the reserve is kept across the kinds, the scaffold kind first: each kind's own share (reserveFor) counts the
    // others as the reserve, so with 29 cobblestone and 39 dirt on the Realm both shares were 0 and a stow for room put
    // every scaffold block into a box (the build then stopped `out of throwaway blocks for scaffolding`)
    let left = this.reserve().throwawayMin;
    for (const x of this.scaffoldItems()) {
      const n = Math.min(this.d.inventory.count(x), left);
      if (x === k) return n;
      left -= n;
    }
    return 0;
  }

  /** Track B16: the slots a stowable kind would free in a box (its loose stacks past stowKeep). */
  private stowSlots(k: string): number {
    const stack = Math.max(1, maxStackOf(k));
    const n = this.d.inventory.count(k);
    return Math.ceil(n / stack) - Math.ceil(Math.min(n, this.stowKeep(k)) / stack);
  }

  /**
   * Track B4 (decision 0129), Track B11 (decision 0136): what the next stretch of steps places, out of the carried boxes
   * in one go (Supply.takeMany: each box holding any of it set down once, off the build's cells). The inventory is the
   * boxes' cache and this is its one rule:
   *   - the stretch is the steps from here on as far as their kinds fit in the slots the build may fill: the free slots
   *     less LOAD_MARGIN and the stacks of loose build items a box would take (stretch);
   *   - each kind of it comes as the stretch places it, no more: at the stretch's end the build's slots are free again
   *     and the next load needs no room made. (Whole stacks, a stack taking its slot whatever it holds, were measured
   *     on a house of 9 388 blocks built offline with 15 free slots: 89 takes and 63 stows against 94 takes and none;
   *     with 9 free slots 376 and 277 against 387 and 3: the kinds a stack brought too much of had to be put away.)
   *   - when that needs more free slots than there are, loose build items the stretch does not place go into a box
   *     first: the kinds placed last first, whole kinds, only as many as it takes (evict). A kind the stretch places is
   *     never put away, so no load undoes the one before it;
   *   - what still does not fit is left for the next load, the kinds used first first.
   * Before, a refill took everything left of one kind (300 planks) and the next load put all but its stretch's share
   * back (297), a take stopped part-way at a full inventory (5 green wool of a stretch's 30), and each such shortage
   * was a fetch round of one stow: 57 of a house's 60 rounds.
   */
  private async restock(epoch: number): Promise<void> {
    const s = this.d.supply;
    if (!s?.takeMany || !s.contents || !s.freeSlots) return;
    const boxed = s.contents();
    if (boxed.size === 0) return;
    const count = (k: string) => this.d.inventory.count(k);
    const stack = (k: string) => Math.max(1, maxStackOf(k));
    const held = this.stowable().reduce((a, k) => a + this.stowSlots(k), 0); // (Track B16: past the reserve's share)
    // (Track B15: a stack's worth at least while UNBOX_MIN slots are free)
    const cap = Math.max(s.freeSlots() - LOAD_MARGIN + held, s.freeSlots() >= UNBOX_MIN ? 1 : 0);
    const { need, next } = this.stretch(this.index, cap);
    const want = new Map<string, number>();
    for (const [k, n] of need) {
      const w = Math.min(boxed.get(k) ?? 0, n + this.reserveFor(k) - count(k));
      if (w > 0) want.set(k, w);
    }
    if (want.size === 0) return;
    const cancelled = () => epoch !== this.epoch;
    const newStacks = [...want].reduce((a, [k, w]) => a + Math.ceil((count(k) + w) / stack(k)) - Math.ceil(count(k) / stack(k)), 0);
    if (newStacks > s.freeSlots() - LOAD_MARGIN) {
      await this.evict(newStacks - (s.freeSlots() - LOAD_MARGIN), new Set(need.keys()), next, epoch, '', need);
      if (cancelled()) return;
    }
    let left = Math.max(0, s.freeSlots() - LOAD_MARGIN);
    if (left <= 0 && s.freeSlots() >= UNBOX_MIN) left = 1; // Track B15: one stack, the next cells' kind first (want's order)
    const take: Record<string, number> = {};
    for (const [k, w] of want) {
      const part = count(k) % stack(k) === 0 ? 0 : stack(k) - (count(k) % stack(k));
      const n = Math.min(w, part + left * stack(k));
      if (n <= 0) continue;
      take[k] = n;
      left -= Math.ceil(Math.max(0, n - part) / stack(k));
    }
    const blocks = [...need.values()].reduce((a, b) => a + b, 0);
    if (Object.keys(take).length === 0) {
      this.log.info(`build: nothing out of my shulker boxes for the next ${blocks} blocks (no room in my inventory: ${s.freeSlots()} free slots)`);
      return;
    }
    const r = await this.boxWork((avoid) => s.takeMany!(take, { cancelled, avoid }), epoch);
    const got = Object.values(r.taken).reduce((a, b) => a + b, 0);
    if (got > 0) {
      this.stats.refills = (this.stats.refills ?? 0) + 1;
      this.stats.refilled = (this.stats.refilled ?? 0) + got;
      for (const [k, v] of Object.entries(r.taken)) this.refilled.set(k, (this.refilled.get(k) ?? 0) + v);
    }
    this.log.info(`build: ${Object.entries(r.taken).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing'} out of ${r.boxes} shulker box${r.boxes === 1 ? '' : 'es'} for the next ${blocks} blocks (${plural(need.size, 'kind')} in ${Math.max(0, cap)} slots)${r.reason ? ` (${r.reason})` : ''}`);
  }

  /**
   * Track B11 (decision 0136): `short` stacks of room made: loose build items (stowable) other than `keep` into the
   * carried boxes, the kinds the plan places last first (those it places no more before any), whole kinds, only as many
   * as it takes. The items put away.
   */
  private async evict(short: number, keep: ReadonlySet<string>, next: ReadonlyMap<string, number>, epoch: number, why = '', needOf?: ReadonlyMap<string, number>): Promise<number> {
    const s = this.d.supply;
    if (!s?.stowMany || short <= 0) return 0;
    const far = (k: string) => next.get(k) ?? Number.MAX_SAFE_INTEGER;
    // Track B16 (decision 0145): a throwaway kind the stretch places too gives its surplus past what the stretch places
    // and the reserve (`needOf`: the stretch's need): the Realm house's dirt cells came every few blocks
    const throwaway = this.d.reserve().throwaway ?? THROWAWAY_BLOCKS;
    const keepOf = (k: string): number => this.stowKeep(k) + (keep.has(k) ? (needOf?.get(k) ?? 0) : 0);
    const slotsOf = (k: string): number => {
      const stack = Math.max(1, maxStackOf(k));
      const n = this.d.inventory.count(k);
      return Math.ceil(n / stack) - Math.ceil(Math.min(n, keepOf(k)) / stack);
    };
    const out: Record<string, number> = {};
    let freed = 0;
    for (const k of this.stowable().filter((x) => !keep.has(x) || (needOf !== undefined && throwaway.includes(x) && slotsOf(x) > 0)).sort((a, b) => far(b) - far(a) || a.localeCompare(b))) {
      if (freed >= short) break;
      out[k] = keepOf(k); // (Track B16: a throwaway kind keeps the reserve's share loose)
      freed += slotsOf(k);
    }
    if (Object.keys(out).length === 0) return 0;
    const own = new Set<string>([...Object.keys(this.plan.materials), ...(this.d.buildItems?.() ?? [])]);
    const r = await this.boxWork((avoid) => s.stowMany!(out, { cancelled: () => epoch !== this.epoch, avoid, notInto: (n) => own.has(n) }), epoch);
    const n = Object.values(r.stowed).reduce((a, b) => a + b, 0);
    this.stats.stowed = (this.stats.stowed ?? 0) + n;
    for (const [k, v] of Object.entries(r.stowed)) this.refilled.set(k, Math.max(0, (this.refilled.get(k) ?? 0) - v));
    this.log.info(`build: ${Object.entries(r.stowed).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing'} into my shulker boxes to make room${why}${r.reason ? ` (${r.reason})` : ''}`);
    return n;
  }

  /**
   * Track B4: a box job on a cell `noBox` allows; with no such cell next to the bot (beside a wall, among planned
   * stands) the bot walks to a stand within BOX_STAND_RADIUS that has one and the job runs once more.
   */
  private async boxWork<T extends { reason?: string }>(job: (avoid: (p: Cell) => boolean) => Promise<T>, epoch: number): Promise<T> {
    const r = await this.boxWorkAt(job, epoch);
    if (epoch === this.epoch) await this.fallenBoxes(epoch);
    return r;
  }

  /**
   * decision 0167: a box dug and not picked up (its drop fell off the stand: down a column, off a strip) is walked to and
   * picked up before anything else: down first when the bot stands where no walk picks it up (up on the build), then the
   * Supply's recovery (boxes.ts fetchLeft: where the item lies). On the Realm a box of 26 stacks fell 81 blocks off an
   * art strip, the pickups round its cell gained nothing and it despawned.
   */
  private async fallenBoxes(epoch: number): Promise<void> {
    const s = this.d.supply;
    const f = this.feet();
    // (a box left far away before, a session's adopted one: the recovery at the next start, not every box step)
    const left = (s?.outstanding?.().left ?? []).filter((c) => !f || Math.hypot(c.x - f.x, c.z - f.z) <= FALLEN_NEAR);
    if (!s?.recover || left.length === 0) return;
    this.log.info(`build: ${left.length} shulker box${left.length === 1 ? '' : 'es'} not picked up after the box work (${left.map(fmtCell).join(', ')}): walking to ${left.length === 1 ? 'it' : 'them'} first`);
    if (f && (heightOver(this.d, f, this.highBuild) ?? 0) > STEP_DROP) {
      const g = this.groundStand(false);
      if (g) await this.walk({ type: 'block', p: g }, epoch);
      else if (this.d.down) await this.d.down();
      if (epoch !== this.epoch) return;
    }
    await s.recover(() => epoch !== this.epoch);
    const still = s.outstanding?.().left ?? [];
    if (still.length) this.log.warn(`build: ${still.length} shulker box${still.length === 1 ? '' : 'es'} still on the ground after the walk (${still.map(fmtCell).join(', ')}): tried again by the next box work`);
  }

  /** decision 0167: a block the build stands on that is no ground (a cell of the build, a scaffold block still out). */
  private highBuild = (c: Cell): boolean => this.isBuildCell(c) || this.outstanding.has(key(c));

  /**
   * decision 0167: the nearest stand a walk gets to (steps up of 1, drops of 3, DOWN_RADIUS sideways) that has a cell
   * beside it where a box may go and its drop stays in reach (`ground`: and that stands within STEP_DROP of the
   * ground): off a column top or a strip at height, down the build's own steps.
   */
  private groundStand(needSpot = true, ground = true): Cell | undefined {
    const me = this.feet();
    if (!me) return undefined;
    const flood = standsFrom(this.d, me, DOWN_RADIUS, DOWN_CELLS);
    for (const f of flood.cells) {
      if (key(f) === key(me)) continue;
      if (ground && (heightOver(this.d, f, this.highBuild) ?? Infinity) > STEP_DROP) continue;
      if (!needSpot || this.ring(f).some((p) => this.boxSpot(p))) return f;
    }
    return undefined;
  }

  /** The 8 cells round a stand. */
  private ring(f: Cell): Cell[] {
    return [add(f, 1, 0, 0), add(f, -1, 0, 0), add(f, 0, 0, 1), add(f, 0, 0, -1), add(f, 1, 0, 1), add(f, -1, 0, 1), add(f, 1, 0, -1), add(f, -1, 0, -1)];
  }

  /** Track B4: a cell a box may go on (empty, lid free, a full floor, off the build); decision 0167: its drop stays in reach. */
  private boxSpot(p: Cell): boolean {
    const empty = (q: Cell) => {
      const b = this.d.blockAt(q);
      return !!b && b.boxes.length === 0 && !/water|lava|fire/.test(b.name);
    };
    const full = (q: Cell) => {
      const b = this.d.blockAt(q);
      return !!b && b.boxes.some((x) => x[0] === 0 && x[1] === 0 && x[2] === 0 && x[3] === 1 && x[4] === 1 && x[5] === 1);
    };
    return !this.noBox(p) && !this.noBox(add(p, 0, 1, 0)) && empty(p) && empty(add(p, 0, 1, 0)) && full(add(p, 0, -1, 0)) && boxDropSafe((q) => this.d.blockAt(q), p);
  }

  private async boxWorkAt<T extends { reason?: string }>(job: (avoid: (p: Cell) => boolean) => Promise<T>, epoch: number): Promise<T> {
    const first = await job(this.noBox);
    if (epoch !== this.epoch || !first.reason?.includes('no free cell for the box')) return first;
    // Track B9 (decision 0134): deep inside a wide build (a house's ground floor of 46 x 51, every cell round the bot a
    // cell of a later layer) no stand within BOX_STAND_RADIUS has one: the nearest within BOX_STAND_FAR, up or down
    let last = first;
    for (const [radius, down, up] of [[BOX_STAND_RADIUS, 2, 2], [BOX_STAND_FAR, BOX_STAND_FAR_DOWN, 2]] as const) {
      const to = this.boxStand(radius, down, up);
      if (!to) continue;
      const r = await this.walk({ type: 'block', p: to }, epoch, to); // (Track B27: bounded, a near stand)
      if (epoch !== this.epoch) return last;
      if (!r.ok) continue;
      last = await job(this.noBox);
      if (epoch !== this.epoch || !last.reason?.includes('no free cell for the box')) return last;
    }
    // decision 0167: none in reach of those and the bot up over a drop (a column top, a strip at height: every cell
    // beside the stands round it over a drop): a stand any walk down gets to, on the ground; with none, the way down (the
    // job's comeDown) and once more. Where the bot stands every side has a floor in reach (the ground, a wide floor of
    // the build) the relaxed rule below as before.
    const up = this.feet();
    if (up && !boxDropSafe((q) => this.d.blockAt(q), up)) {
      const g = this.groundStand();
      const why = g ? `walking down to ${fmtCell(g)}` : this.d.down ? 'coming down first' : undefined;
      if (why) {
        const f = this.feet();
        this.log.info(`build: no cell near ${f ? fmtCell(f) : 'me'} for a shulker box where its drop stays in reach: ${why}`);
        const ok = g ? (await this.walk({ type: 'block', p: g }, epoch)).ok : await this.d.down!();
        if (epoch !== this.epoch) return last;
        if (ok) {
          last = await job(this.noBox);
          if (epoch !== this.epoch || !last.reason?.includes('no free cell for the box')) return last;
          const to = this.boxStand(BOX_STAND_RADIUS, 2, 2);
          if (to && (await this.walk({ type: 'block', p: to }, epoch, to)).ok && epoch === this.epoch) {
            last = await job(this.noBox);
            if (epoch !== this.epoch || !last.reason?.includes('no free cell for the box')) return last;
          }
        }
      }
    }
    // Track B10 (decision 0135): no cell off the build within reach of a walk: a cell of the build not placed yet, on top
    // of a block (placed or there), does (the box is picked up again at once; a stop finds it in the progress file).
    // Never a planned stand, a scaffold or a column of this plan, nor a cell already holding its block.
    const relaxed = (p: Cell): boolean => this.loose.has(key(p)) || (this.isBuildCell(p) && !replaceable(this.d.blockAt(p)));
    last = await job(relaxed);
    if (epoch === this.epoch && !last.reason?.includes('no free cell for the box')) this.log.info('build: no cell off the build for a shulker box: one on a cell of the build not placed yet (picked up again)');
    return last;
  }

  /**
   * Track B4: the nearest stand within `radius` (sideways; `down` below and `up` above the feet) with a cell beside it a
   * box may go on (empty, lid free, a full floor).
   */
  private boxStand(radius = BOX_STAND_RADIUS, down = 2, up = 2): Cell | undefined {
    const me = this.feet();
    if (!me) return undefined;
    const spot = (p: Cell) => this.boxSpot(p); // (decision 0167: and its drop stays in reach)
    const rules = this.rules();
    const found: { f: Cell; d: number }[] = [];
    for (let dy = -down; dy <= up; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dz = -radius; dz <= radius; dz++) {
          const f = add(me, dx, dy, dz);
          const d = Math.hypot(dx, dy, dz);
          // (not the cell the bot stands on: the box job just found no cell beside it)
          if (d < 1 || !canStand(this.d, f, rules)) continue;
          if (this.plan.safeEdge !== undefined && edgeDrop(this.d, f, this.plan.safeEdge + 1) > this.plan.safeEdge) continue;
          if (this.ring(f).some(spot)) found.push({ f, d });
        }
      }
    }
    // Track B10: a stand the walk could reach but not leave (a pit 4 under the feet) is no box stand: the nearest with a way out
    found.sort((a, b) => a.d - b.d);
    const foot = this.wayFoot();
    for (const c of found.slice(0, BOX_STAND_CHECKS)) if (wayOut(this.d, c.f, undefined, foot)) return c.f;
    return undefined;
  }

  /** At least `target` of `items` loose, out of the carried boxes (the box beside the bot, off the footprint): true when some came out. */
  private async refill(items: readonly string[], target: number, epoch: number): Promise<boolean> {
    const s = this.d.supply;
    if (!s || s.carried(items) <= 0) return false;
    // no more than fits loose with a margin (a 2000-block wall must not fill the inventory)
    const loose = items.reduce((a, k) => a + this.d.inventory.count(k), 0);
    if (s.room) target = Math.min(target, loose + s.room(items));
    if (target <= loose) return false;
    const r = await this.boxWork((avoid) => s.ensure(items, target, { cancelled: () => epoch !== this.epoch, avoid }), epoch);
    this.lastBoxWhy = r.fromBoxes > 0 ? undefined : r.reason; // Track B10
    if (r.fromBoxes > 0) {
      this.stats.refills = (this.stats.refills ?? 0) + 1;
      this.stats.refilled = (this.stats.refilled ?? 0) + r.fromBoxes;
      const k = items.length === 1 ? items[0]! : 'throwaway';
      this.refilled.set(k, (this.refilled.get(k) ?? 0) + r.fromBoxes);
    }
    this.log.info(`build: ${r.fromBoxes} ${items.join('/')} out of my shulker boxes (${r.loose} loose, wanted ${target})${r.reason ? `: ${r.reason}` : ''}`);
    return r.fromBoxes > 0;
  }

  /** Track B9: the steps whose item a room-making stow ran for (once a step). */
  private readonly roomMade = new Set<number>();

  /** Scaffold blocks for `n` scaffolds, the reserve on top, out of the carried boxes when short. */
  private async topUpScaffold(n: number, epoch: number): Promise<void> {
    const kinds = this.scaffoldItems(true); // a kind the build does not need first
    const loose = kinds.reduce((a, k) => a + this.d.inventory.count(k), 0);
    const target = n + this.reserve().throwawayMin;
    if (loose >= target) return;
    // the scaffold blocks are in a box and the inventory has no room past the box margin: room made first, by the kinds
    // placed last, once a step (on the Realm the refill took nothing with 4 free slots and the column stopped the build)
    const sup = this.d.supply;
    if (loose === 0 && sup?.stowMany && sup.carried(kinds) > 0 && (sup.room?.(kinds) ?? 1) <= 0 && !this.scaffoldRoomMade.has(this.index)) {
      this.scaffoldRoomMade.add(this.index);
      await this.evict(Math.max(1, 1 + LOAD_MARGIN - (sup.freeSlots?.() ?? 0)), new Set(kinds), this.stretch(this.index, 0).next, epoch, ' for scaffold blocks');
      if (epoch !== this.epoch) return;
    }
    await this.refill(kinds, target, epoch);
  }

  /** The steps a room-making stow for scaffold blocks ran for (once a step). */
  private readonly scaffoldRoomMade = new Set<number>();

  /** Before a pillar, on the ground: the column's places and its scaffold blocks (no box can stand on a column top). */
  private async prepareColumn(height: number, epoch: number): Promise<void> {
    let end = this.index + 1;
    while (end < this.plan.steps.length && this.plan.steps[end]!.op !== 'descend') end++;
    const items = new Set<string>();
    for (let j = this.index + 1; j < end; j++) {
      const s = this.plan.steps[j]!;
      if (s.op === 'place' && !this.finished.has(j)) for (const [item] of usedBy(s)) items.add(item);
    }
    if ([...items].some((it) => usable(this.d.inventory, it, this.reserve()) < this.needOf(it, this.index + 1, end))) {
      if (this.d.supply?.takeMany) {
        // Track B11 (decision 0136): the stretch ahead starts with the column's own places: out of the boxes as far as
        // it fits (restock: room made by the kinds placed last). A column never starts with a load it cannot carry: what
        // does not fit waits on the top for the next climb, after a refill on the ground (columnAgain). On the house a
        // column that needed more kinds than the free slots went up with none of some: 64 cells `out of ... on the
        // column`, then 862 over the floor they left open.
        await this.restock(epoch);
      } else {
        for (const it of items) {
          const need = this.needOf(it, this.index + 1, end);
          if (usable(this.d.inventory, it, this.reserve()) < need) await this.refill([it], this.reserveFor(it) + need, epoch);
        }
      }
    }
    // the scaffold blocks on top of the column's own places of a throwaway kind (the pillar may take that kind)
    const kinds = this.d.reserve().throwaway ?? THROWAWAY_BLOCKS;
    const scaffolds = this.plan.steps.slice(this.index + 1, end).filter((s) => s.op === 'scaffold').length;
    await this.topUpScaffold(height + scaffolds + [...items].filter((it) => kinds.includes(it)).reduce((n, it) => n + this.needOf(it, this.index + 1, end), 0), epoch);
  }

  /** Track B3: the items a column (from this pillar step to its descend) places or pillars with that are not carried. */
  private columnShort(height: number): string[] {
    let end = this.index + 1;
    while (end < this.plan.steps.length && this.plan.steps[end]!.op !== 'descend') end++;
    const need = new Map<string, number>();
    let scaffolds = height;
    for (let j = this.index + 1; j < end; j++) {
      const s = this.plan.steps[j]!;
      if ((s.op === 'place' || s.op === 'replace') && !this.finished.has(j)) for (const [item, n] of usedBy(s, this.at)) need.set(item, (need.get(item) ?? 0) + n);
      else if (s.op === 'scaffold') scaffolds++;
      else if (s.op === 'pillar') scaffolds = Math.max(scaffolds, s.height);
    }
    // (Track B11: what the boxes hold is no restock: what did not fit waits on the top for the next climb)
    const out = [...need].filter(([it, n]) => usable(this.d.inventory, it, this.reserve()) + (this.d.supply?.carried(it) ?? 0) < n).map(([it]) => it);
    const kinds = this.d.reserve().throwaway ?? THROWAWAY_BLOCKS;
    if (kinds.reduce((a, k) => a + this.d.inventory.count(k), 0) < scaffolds) out.push(kinds[0]!);
    return out;
  }

  /** What the refills took out and the build did not use: back into a box (the reserve and what is left to place stay). */
  private async stowRest(epoch: number): Promise<void> {
    const s = this.d.supply;
    if (!s || this.refilled.size === 0) return;
    for (const [k, took] of this.refilled) {
      const names = k === 'throwaway' ? [...(this.d.reserve().throwaway ?? THROWAWAY_BLOCKS)] : [k];
      const loose = names.reduce((a, n) => a + this.d.inventory.count(n), 0);
      const keep = Math.max(loose - took, k === 'throwaway' ? this.reserve().throwawayMin : this.reserveFor(k) + this.needOf(k));
      if (loose <= keep) continue;
      const r = await this.boxWork((avoid) => s.stow(names, keep, { cancelled: () => epoch !== this.epoch, avoid }), epoch);
      this.stats.stowed = (this.stats.stowed ?? 0) + r.stowed;
      this.log.info(`build: ${r.stowed} ${k} back into my shulker box${r.reason ? ` (${r.reason})` : ''}`);
    }
    this.refilled.clear();
  }

  private finishStep(step: Step, ok: boolean, why: string, at = this.index, waited = false): void {
    if (step.op === 'place') for (const c of cellsOf(step)) this.pending.delete(key(c));
    if (this.finished.has(at)) {
      // a step run again after a column rebuild counts once; Track B11: a scaffold put up again is out again
      if (ok && step.op === 'scaffold' && !this.outstanding.has(key(step.pos)) && (this.d.blockAt(step.pos)?.boxes.length ?? 0) > 0) {
        this.stats.scaffoldsPlaced++;
        this.lent++;
        this.out(step.pos, true);
      } else if (ok && step.op === 'unscaffold' && this.out(step.pos, false)) {
        this.stats.scaffoldsRemoved++;
        this.lent = Math.max(0, this.lent - 1);
      }
      return;
    }
    this.finished.add(at);
    if (isWork(step)) this.stats.processed++;
    if (ok && WORK.has(step.op) && !isWork(step)) {
      // Track B39: a step of a way up (a ladder, a hatch dug or placed again): no count, no cell marked (the hatch's is)
      if ('pos' in step) this.missing.delete(key(step.pos));
      if (step.op === 'place' && step.again) for (const c of cellsOf(step)) this.d.cellDone?.(c);
      return;
    }
    if (ok) {
      if ('pos' in step) this.missing.delete(key(step.pos));
      if (step.op === 'place') {
        this.stats.placed++;
        this.placedOk.add(at);
      }
      else if (step.op === 'dig') this.stats.dug++;
      else if (step.op === 'replace') this.stats.replaced++;
      // (Track RF56: once: a pause that came as its block landed booked it already, lateScaffold)
      else if (step.op === 'scaffold') this.bookScaffold(step.pos);
      else if (step.op === 'unscaffold') {
        // Track B3: counted once (a stop's clean-up may have dug it already)
        if (this.out(step.pos, false)) {
          this.stats.scaffoldsRemoved++;
          this.lent = Math.max(0, this.lent - 1);
        }
      }
      if (step.op === 'place') for (const c of cellsOf(step)) this.d.cellDone?.(c);
      else if (step.op === 'dig' || step.op === 'replace') this.d.cellDone?.(step.pos);
      return;
    }
    if (WORK.has(step.op) && !isWork(step) && !(step.op === 'place' && step.again) && 'pos' in step) {
      // Track B39: a way up's ladder or dig failed: no cell of the build (the cells it served are skipped as theirs fail)
      this.log.warn(`build: the way up's ${step.op === 'dig' ? `dig of ${step.name}` : 'ladder'} at ${fmtCell(step.pos)} failed: ${why}`);
      return;
    }
    const pos = 'pos' in step ? step.pos : step.base;
    this.stats.skipped.push({ pos, reason: why.startsWith(`${step.op}: `) ? why : `${step.op}: ${why}` }); // (Track RF35: not `dig: dig: ...`)
    // (Track B26: a step given up at once says so: one attempt)
    const tries = at === this.index ? this.attempt + 1 : STEP_ATTEMPTS;
    this.log.warn(`build: ${step.op} ${fmtCell(pos)} skipped${waited ? '' : ` after ${tries} attempt${tries === 1 ? '' : 's'}`}: ${why}`);
    // Track B11: a cell left open that later cells may stand on or click
    if ((step.op === 'place' || step.op === 'scaffold') && placeInto(this.d.blockAt(step.pos))) this.missing.add(key(step.pos));
    if (step.op === 'pillar') {
      // without the column the places from its top cannot be reached: skip them, the descend digs what was built
      let j = this.index + 1;
      while (j < this.plan.steps.length && this.plan.steps[j]!.op !== 'descend') {
        const s = this.plan.steps[j]!;
        if ((s.op === 'place' || s.op === 'dig' || s.op === 'replace') && !this.finished.has(j)) {
          this.finished.add(j);
          if (s.op === 'place') for (const c of cellsOf(s)) this.pending.delete(key(c));
          this.stats.processed++;
          this.stats.skipped.push({ pos: s.pos, reason: `${s.op}: the scaffold column failed` });
          if (s.op === 'place' && placeInto(this.d.blockAt(s.pos))) this.missing.add(key(s.pos)); // Track B11
          this.waiting.delete(j);
        }
        j++;
      }
      this.index = j - 1;
    }
  }

  // ---- Track B11 (decision 0136): cells that wait

  /** A finished step a column climbed again passes (a place, dig or replace done or skipped, a scaffold dug already). */
  private doneBefore(step: Step): boolean {
    if (step.op === 'place' || step.op === 'dig' || step.op === 'replace') return true;
    return step.op === 'unscaffold' && !this.outstanding.has(key(step.pos));
  }

  /**
   * A place step waits, untried, for a cell this run left open: the floor of its planned stand (none other reaches it now),
   * or its only possible support (no clickable neighbour now). Undefined: try it.
   */
  private waitsFor(step: Step): string | undefined {
    if (step.op !== 'place' || this.missing.size === 0) return undefined;
    const t = step.pos;
    if (!SIDES6.some((d) => clickable(this.d.blockAt(add(t, d.x, d.y, d.z))))) {
      const m = SIDES6.map((d) => add(t, d.x, d.y, d.z)).find((c) => this.missing.has(key(c)));
      if (m) return `waits for ${fmtCell(m)} (nothing else to click)`;
    }
    if (step.stand && !step.top) {
      const floor = add(step.stand, 0, -1, 0);
      if (this.missing.has(key(floor)) && this.stands(t, (f) => canPlaceFrom(this.d, f, t)).length === 0) return `waits for ${fmtCell(floor)} (the floor of its stand)`;
    }
    return undefined;
  }

  /**
   * Track B27: before a column is climbed, its cells as waitsFor would see them on its top: one with a side that can be
   * clicked now (or that a scaffold step of the column fills), or with no side left open, goes: the column is climbed
   * (undefined). When every cell waits (no side to click, a side this run left open or a cell of the column before it that
   * waits), why the first does: the column is not climbed. On the Realm's valley art 77 columns were climbed, about 12 s
   * each, only for every cell on them to wait (`waits for <cell> (nothing else to click)`) and be dug down again.
   */
  private columnIdle(base: Cell, height: number): string | undefined {
    if (this.missing.size === 0) return undefined;
    const fill = new Set<string>();
    for (let k = 0; k < height; k++) fill.add(key(add(base, 0, k, 0))); // (the column's own blocks are clicked too)
    const open = new Set<string>();
    let first: string | undefined;
    for (let j = this.index + 1; j < this.plan.steps.length; j++) {
      const s = this.plan.steps[j]!;
      if (s.op === 'descend') break;
      if (s.op === 'scaffold') fill.add(key(s.pos));
      // (the column digs or replaces too, or takes down a scaffold block put up before it: climbed as before)
      if (s.op === 'dig' || s.op === 'replace' || (s.op === 'unscaffold' && this.outstanding.has(key(s.pos)))) return undefined;
      if (s.op !== 'place' || this.finished.has(j)) continue;
      const sides = SIDES6.map((d) => add(s.pos, d.x, d.y, d.z));
      const gap = sides.find((c) => this.missing.has(key(c)) || open.has(key(c)));
      if (!gap || sides.some((c) => fill.has(key(c)) || clickable(this.d.blockAt(c)))) return undefined;
      for (const c of cellsOf(s)) open.add(key(c));
      first ??= `waits for ${fmtCell(gap)} (nothing else to click)`;
    }
    return first;
  }

  /** Track B27: the column whose pillar step is at `index` is not climbed (columnIdle): its cells wait, its steps pass. */
  private idleColumn(why: string): void {
    const step = this.plan.steps[this.index]!;
    let j = this.index + 1;
    let n = 0;
    for (; j < this.plan.steps.length; j++) {
      const s = this.plan.steps[j]!;
      if (s.op === 'descend') break;
      if (this.finished.has(j) || this.waiting.has(j)) continue;
      if (s.op === 'place' || s.op === 'dig' || s.op === 'replace') {
        this.wait(s, (s.op === 'place' ? this.waitsFor(s) : undefined) ?? why, j);
        n++;
      } else this.finished.add(j);
    }
    this.finished.add(this.index);
    if (j < this.plan.steps.length) this.finished.add(j);
    this.stats.idleColumns = (this.stats.idleColumns ?? 0) + 1;
    this.log.info(`build: the column at ${fmtCell('base' in step ? step.base : step.pos)} not climbed: its ${n} cell${n === 1 ? '' : 's'} wait (${why})`);
    this.index = j + 1;
  }

  /** The step at `index` waits (`why`): counted, its cell left open for the later ones. */
  private wait(step: Step, why: string, at = this.index): void {
    this.waiting.set(at, why);
    this.stats.waited = (this.stats.waited ?? 0) + 1;
    // (its cells stay pending: the build fills them later, no stand is planned in them)
    if (step.op === 'place' && placeInto(this.d.blockAt(step.pos))) this.missing.add(key(step.pos));
    this.log.info(`build: ${step.op} ${fmtCell('pos' in step ? step.pos : step.base)} waits: ${why}`);
  }

  /**
   * Track RF34: a cell skipped or waiting for a walk that failed while the bot stood in a pit (pitCells: a pocket a walk
   * goes round, no way out of it on foot) is kept to be tried once more when the bot is out (pitRetry). On the Realm
   * 3 cells of a wall of 4 were given up (`walk: blacklisted`, `walk: unreachable`) while the bot was in a cave beside
   * a shaft, and never tried again once it stood on the ground 1 to 4 blocks from them.
   */
  private notePitFail(step: Step, why: string): void {
    if (this.pitRetried || !PIT_WALK.test(why)) return;
    if (step.op !== 'place' && step.op !== 'dig' && step.op !== 'replace') return;
    if (step.top) return; // (a column top's cell: its column is climbed again, not this)
    const f = this.feet();
    if (!f) return;
    const k = key(f);
    let pit = this.pitAt.get(k);
    if (pit === undefined) {
      pit = pitCells(this.d, f) !== undefined;
      this.pitAt.set(k, pit);
    }
    if (pit) this.pitFailed.add(this.index);
  }

  /**
   * Track RF34: once, at the end of the steps, the bot out of the pit (no pocket round its feet now): the walks' blacklist
   * round the build cleared (RunnerDeps.forgetWalks: what failed from inside the pit) and the cells notePitFail kept run
   * again, every other step passed. False when there is nothing to try again (or the bot is still in a pit).
   */
  private pitRetry(): boolean {
    if (this.pitRetried || this.pitFailed.size === 0) return false;
    const f = this.feet();
    if (!f || !this.d.onGround() || pitCells(this.d, f) !== undefined) return false;
    this.pitRetried = true;
    const steps = [...this.pitFailed].sort((a, b) => a - b);
    this.pitFailed.clear();
    for (const j of steps) this.reopen(j);
    this.d.forgetWalks?.(this.reachBox(f));
    this.retryOnly = new Set(steps);
    this.index = steps[0]!;
    this.reached = undefined; // (the reach proof's set was of the pit)
    this.cut = undefined;
    this.cutWalks = 0;
    this.stats.pitRetries = (this.stats.pitRetries ?? 0) + steps.length;
    this.log.info(`build: out of the pit at ${fmtCell(f)}: ${plural(steps.length, 'cell')} given up on for a walk from inside it tried again (the walks' blacklist round the build cleared)`);
    return true;
  }

  /** Track RF34: a step skipped or waiting made a step to run again (pitRetry): its skip and count undone. */
  private reopen(j: number): void {
    const s = this.plan.steps[j]!;
    if (this.waiting.delete(j)) {
      if (s.op === 'place') for (const c of cellsOf(s)) this.missing.delete(key(c));
      return;
    }
    if (!this.finished.delete(j)) return;
    if (isWork(s)) this.stats.processed = Math.max(0, this.stats.processed - 1);
    const pos = 'pos' in s ? s.pos : s.base;
    const i = this.stats.skipped.findIndex((x) => key(x.pos) === key(pos));
    if (i >= 0) this.stats.skipped.splice(i, 1);
    if (s.op === 'place') {
      for (const c of cellsOf(s)) {
        this.missing.delete(key(c));
        this.pending.add(key(c));
      }
    }
  }

  /** The end of the run: each step still waiting is skipped with why it waited (the job plans it once more). */
  private endWaiting(): void {
    for (const [j, why] of [...this.waiting].sort((a, b) => a[0] - b[0])) {
      const s = this.plan.steps[j];
      this.waiting.delete(j);
      if (s && !this.finished.has(j)) this.finishStep(s, false, `waited: ${why}`, j, true);
    }
  }

  /**
   * After a column's descend: the cells of its top that waited for their item. With some of it carried or boxed now, a
   * refill on the ground and the column climbed again (true: `index` set to its first pillar); with none, a fetch round
   * for it first (its items: the job runs the column again after the round); after COLUMN_CLIMBS climbs, or with nothing
   * to fetch, they are skipped as before. Undefined: nothing waited.
   */
  private columnAgain(): true | string[] | undefined {
    let p0 = -1;
    for (let j = this.index - 1; j >= 0; j--) {
      const s = this.plan.steps[j]!;
      if (s.op === 'descend') break;
      if (s.op === 'pillar') p0 = j;
    }
    if (p0 < 0) return undefined;
    const waits = [...this.waiting.keys()].filter((j) => j > p0 && j < this.index && this.plan.steps[j]!.op === 'place');
    // Track B21 (decision 0154): only a cell that waited for its item brings the bot up again; cells that waited for a
    // cell under them that was skipped (`nothing else to click`) find it missing again. On the Realm each such column was
    // climbed 4 more times for nothing (about 24 s a climb), its cells' items being carried all along.
    if (!waits.some((j) => ITEM_WAIT.test(this.waiting.get(j) ?? ''))) return undefined;
    if (!waits.length) return undefined;
    const pillar = this.plan.steps[p0]! as Extract<Step, { op: 'pillar' }>;
    const kb = key(pillar.base);
    const n = this.climbs.get(kb) ?? 0;
    const items = [...new Set(waits.map((j) => (this.plan.steps[j] as Extract<Step, { op: 'place' }>).item))];
    const have = items.filter((it) => usable(this.d.inventory, it, this.reserve()) + (this.d.supply?.carried(it) ?? 0) > 0);
    const fetch = !have.length && n < COLUMN_CLIMBS && (this.d.fetchMore?.(items) ?? false);
    if (n >= COLUMN_CLIMBS || (!have.length && !fetch)) {
      for (const j of waits) {
        const why = this.waiting.get(j)!;
        this.waiting.delete(j);
        this.finishStep(this.plan.steps[j]!, false, `waited: ${why}`, j, true);
      }
      return undefined;
    }
    this.climbs.set(kb, n + 1);
    this.stats.climbs = (this.stats.climbs ?? 0) + 1;
    for (const j of waits) {
      this.waiting.delete(j);
      for (const c of cellsOf(this.plan.steps[j] as Extract<Step, { op: 'place' }>)) this.missing.delete(key(c));
    }
    this.restocked.delete(p0);
    this.restockedFor.delete(p0); // Track B15
    this.roomAsked.delete(p0); // Track B15
    this.index = p0;
    this.log.info(`build: the column at ${fmtCell(pillar.base)} again (climb ${n + 2}) for ${waits.length} cell${waits.length === 1 ? '' : 's'} that waited for ${items.join(', ')}${fetch ? ': a fetch round first' : ''}`);
    return fetch ? items : true;
  }

  /** The box the reach proof looks in: the plan's cells, stands and columns, grown by REACH_MARGIN, and the feet. */
  private reachBox(f: Cell): Area {
    if (!this.reachArea) {
      const min = { x: Infinity, y: Infinity, z: Infinity };
      const max = { x: -Infinity, y: -Infinity, z: -Infinity };
      const grow = (c: Cell, up = 0) => {
        min.x = Math.min(min.x, c.x);
        min.y = Math.min(min.y, c.y);
        min.z = Math.min(min.z, c.z);
        max.x = Math.max(max.x, c.x);
        max.y = Math.max(max.y, c.y + up);
        max.z = Math.max(max.z, c.z);
      };
      for (const s of this.plan.steps) {
        if ('pos' in s) grow(s.pos);
        else grow(s.base, s.height + 1);
        if ('stand' in s && s.stand) grow(s.stand, 1);
      }
      for (const b of this.plan.spec.places) grow(b.pos);
      const whole = this.d.buildBox?.();
      if (whole) {
        grow(whole.min);
        grow(whole.max);
      }
      const m = REACH_MARGIN;
      this.reachArea = { min: { x: min.x - m, y: min.y - m, z: min.z - m }, max: { x: max.x + m, y: max.y + m, z: max.z + m } };
    }
    const a = this.reachArea;
    return { min: { x: Math.min(a.min.x, f.x - 1), y: Math.min(a.min.y, f.y - 1), z: Math.min(a.min.z, f.z - 1) }, max: { x: Math.max(a.max.x, f.x + 1), y: Math.max(a.max.y, f.y + 2), z: Math.max(a.max.z, f.z + 1) } };
  }

  /**
   * Track B34 (decision 0160 addendum 5): of `list`, the stands a walk from `f` may get to (sim.ts walkReach's whole
   * flood, at most STAND_FLOOD_NODES cells): the others are proved out of reach, shut in by the build's own blocks (the
   * inside of a box whose walls and roof are up), and are no goal of the walk. Offered with the one stand outside, they
   * held the goto's search at the wall nearest them: on the Realm a 5-cell repair's walk to 12 stands, 11 inside the
   * closed box, planned 8 times (113 000 to 651 000 nodes each) over 31 s. Undefined when the flood proves nothing (it
   * passed its cap).
   */
  private reachableOf(f: Cell, list: readonly Cell[]): Cell[] | undefined {
    const r = this.reached;
    let seen = r?.v === this.version && r.seen.has(key(f)) ? r.seen : undefined;
    if (!seen) {
      const s = walkReach(this.d, f, list, this.reachBox(f), { all: true, nodes: STAND_FLOOD_NODES });
      if (s === true) return undefined;
      seen = s;
      this.reached = { v: this.version, seen };
    }
    const keep = seen;
    return list.filter((c) => keep.has(key(c)));
  }

  /**
   * True when no walk from the feet gets to any of `goals` (sim.ts walkReach, an over-estimate of the goto: its `no` is a
   * proof); the cells it reached are kept while no step changes the world (a cell among them reaches no more).
   */
  private unreachable(f: Cell, goals: readonly Cell[]): boolean {
    const r = this.reached;
    if (r?.v === this.version && r.seen.has(key(f))) return !goals.some((g) => r.seen.has(key(g)));
    const seen = walkReach(this.d, f, goals, this.reachBox(f)); // (no block dug: the runner's walks never dig, `digWay: false`)
    if (seen === true) return false;
    this.reached = { v: this.version, seen };
    return true;
  }

  // ---- the bot's place

  private feet(): Cell | undefined {
    const p = this.d.position();
    return p ? { x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) } : undefined;
  }

  /** Track RF33: the dimension the runner began in (undefined: not known). */
  private readonly dim0: number | undefined;

  /** Track RF33: why the body is not where this build is (another dimension), or undefined. */
  private awayFrom(): string | undefined {
    const now = this.d.dimension?.();
    return this.dim0 !== undefined && now !== undefined && now !== this.dim0 ? 'I am in another dimension than the build' : undefined;
  }

  /**
   * Track RF33: why a scaffold cell of this runner's is not dug now, or undefined: the body is in another dimension, or
   * the cell holds a block of no throwaway kind (not one the runner put up: placed dirt grown over is still its own).
   * Nothing else is dug as scaffold (RC33: a shell's opening dug the owner's barrel after a teleport).
   */
  private scaffoldRefusal(c: Cell): string | undefined {
    const away = this.awayFrom();
    if (away) return away;
    const b = this.d.blockAt(c);
    if (!b || b.boxes.length === 0) return undefined;
    const kinds = this.d.reserve().throwaway ?? THROWAWAY_BLOCKS;
    const n = b.name.replace(/^minecraft:/, '');
    if (kinds.includes(n) || (kinds.includes('dirt') && (n === 'grass_block' || n === 'mycelium' || n === 'podzol'))) return undefined;
    return `the ${n} there is not a scaffold block`;
  }

  /** Track B3: a scaffold block out (`up`) or dug; the progress keeps them (a restart digs what was left). True if it was out. */
  private out(c: Cell, up: boolean): boolean {
    const k = key(c);
    const had = this.outstanding.has(k);
    if (up) this.outstanding.add(k);
    else this.outstanding.delete(k);
    if (had !== up) this.d.scaffoldAt?.(c, up);
    return had;
  }

  /**
   * Track DR2: the column's height to dig from `h` blocks the book has: a block of a throwaway kind on top that no
   * step booked (a place that landed after its step was cut: on the Realm a guard's pre-emption, the block over the
   * dug column's gap then refused the next climb's jump `no_headroom`), up to the column's `height`, booked now.
   */
  private strayOnColumn(base: Cell, h: number, height: number): number {
    const kinds = this.d.reserve().throwaway ?? THROWAWAY_BLOCKS;
    for (let k = h; k < height; k++) {
      const c = add(base, 0, k, 0);
      const b = this.d.blockAt(c);
      if (!b || b.boxes.length === 0 || this.isBuildCell(c) || this.outstanding.has(key(c)) || !kinds.includes(b.name)) return k;
      this.log.info(`build: a ${b.name} on the column at ${fmtCell(c)} that no step booked: dug with it`);
      this.out(c, true);
      this.stats.scaffoldsPlaced++;
      this.lent++;
    }
    return Math.max(h, height);
  }

  /**
   * Track RF56: a scaffold block that went in, booked as out (counted, lent, in the progress file). Before a stop is
   * heeded: on the Realm a pillar's place under way when `!build stop` came landed 0.1 s after it, the runner returned
   * `interrupted` before booking it, the stop saw no scaffold out, and the cobblestone stayed in the world.
   */
  private bookScaffold(c: Cell): void {
    if (this.outstanding.has(key(c))) return;
    this.stats.scaffoldsPlaced++;
    this.lent++;
    this.out(c, true);
  }

  /**
   * Track RF56: a scaffold step whose place landed while a stop or pause came (the step loop leaves before finishStep
   * books it): booked when its block stands there now, so the stop's cleanup takes it down.
   */
  /**
   * Track RF58 (Realm check 54): a design cell whose place, dig or replace landed after a pause (`!build stop`) is counted
   * as done (finishStep: the stats, the progress file) once its cell reads as the step wanted: on the Realm a torch landed
   * 25 ms after the stop, outside the count (`stopped at 125 / 192 placed`, the resume found 126 placed).
   */
  private lateCell(step: Step): void {
    if (step.op !== 'place' && step.op !== 'dig' && step.op !== 'replace') return;
    if (this.finished.has(this.index) || !lateLanded(step, (p) => this.d.blockAt(p)?.name)) return;
    this.finishStep(step, true, 'landed after the pause');
    this.index++;
    this.log.info(`build: the ${step.op === 'dig' ? `dig of ${step.name}` : step.op === 'replace' ? step.to : step.name} at ${fmtCell(step.pos)} landed after the pause: counted`);
  }

  private lateScaffold(step: Step): void {
    if (step.op !== 'scaffold') return;
    const b = this.d.blockAt(step.pos);
    const kinds = this.d.reserve().throwaway ?? THROWAWAY_BLOCKS;
    // (not isBuildCell: a scaffold cell is in `targets` by its own unscaffold step; a place of the plan or a cell the
    // caller keeps is never scaffold)
    if (b && b.boxes.length > 0 && kinds.includes(b.name) && !this.stepAt.has(key(step.pos)) && !(this.d.avoid?.(step.pos) ?? false)) this.bookScaffold(step.pos);
  }

  /** Track B3: scaffold blocks this runner put up and has not dug yet. */
  scaffoldsOut(): number {
    return this.outstanding.size;
  }

  cleaner(reason: string): BuildWork {
    return cleanerWork(this, () => this.cleanup(reason));
  }

  /** Track B3: the bot stands on a scaffold block this runner put up (a column top, or a block of it on the way down). */
  perched(): boolean {
    const f = this.feet();
    return !!f && (this.outstanding.has(key(add(f, 0, -1, 0))) || this.onWalkway()); // Track B28: a walkway as a column
  }

  // ---- Track B28 (decision 0169, walkway.ts): walkways, the build's own blocks at height as stands

  /** A block of the build under a stand; never a scaffold block this runner still has out (a column is no walkway). */
  private buildFloor(c: Cell): boolean {
    if (this.outstanding.has(key(c))) return false;
    return this.d.onBuild ? this.d.onBuild(c) : this.targets.has(key(c));
  }

  private walkRule(o: Partial<WalkwayRule> = {}): WalkwayRule {
    // (beside a deep drop only with a water descent possible now: the bucket, the health, no hostile near)
    const water = !!this.d.waterDrop && !!this.d.canWaterDrop && this.d.canWaterDrop() === undefined;
    return { floor: (c) => this.buildFloor(c), safeEdge: this.plan.safeEdge ?? STEP_DROP, water, rules: this.rules(), ...o };
  }

  /** The bot stands on a walkway cell: up on the build, beside a drop deeper than the safe edge (the sneak held). */
  onWalkway(): boolean {
    if (!this.plan.walkways) return false;
    const f = this.feet();
    return !!f && this.buildFloor(add(f, 0, -1, 0)) && deepEdge(this.d, f, this.plan.safeEdge ?? STEP_DROP);
  }

  /**
   * Track B28 (decision 0169 addendum): the water bucket is build gear. A plan with columns a fall off hurts (the water
   * descent, the fall guard's clutch) and no water bucket carried fills a carried empty one at the world's water first
   * (bucket.ts fillAtWorldWater); not for a build that pours water (its own steps fill), once a runner, and after a fill
   * that found none only after GEAR_RETRY_MS.
   */
  private gearTried = false;

  private async fillGear(epoch: number): Promise<void> {
    if (this.gearTried || !this.d.fetchWater || this.d.inventory.count('water_bucket') > 0 || this.d.inventory.count('bucket') <= 0) return;
    if (!this.plan.steps.some((s) => s.op === 'pillar' && s.height > STEP_DROP) || this.plan.steps.some((s) => s.op === 'place' && s.pl?.water)) return;
    this.gearTried = true;
    const failed = gearFailed.get(this.d.inventory);
    if (failed !== undefined && Date.now() - failed < GEAR_RETRY_MS) return;
    const r = await this.d.fetchWater(() => epoch !== this.epoch, (p) => this.targets.has(key(p)));
    if (epoch !== this.epoch) return;
    if (r === true) {
      gearFailed.delete(this.d.inventory);
      this.stats.bucketFills = (this.stats.bucketFills ?? 0) + 1;
      this.log.info("build: filled an empty bucket for the water descent off the columns (the build's gear)");
    } else {
      gearFailed.set(this.d.inventory, Date.now());
      this.log.info(`build: no water bucket for the water descent off the columns: the empty one not filled (${r}); the columns are dug down`);
    }
  }

  /** The walkway mover with its waits timed (its methods called on it: a class instance keeps them on its prototype). */
  private walkMover(m: WalkDeps, waitTicks: (n: number) => Promise<void>): WalkDeps {
    return { position: () => m.position(), onGround: () => m.onGround(), waitTicks, move: (c) => m.move(c), ...(m.log ? { log: m.log } : {}) };
  }

  /** Off the walkway before a walk of the job's (a fetch round): true when down or not on one. */
  async leaveWalkway(why: string): Promise<boolean> {
    return (await this.offWalkway(this.epoch, why)) === true;
  }

  /** The time of a walkway mover's call (ms, also counted as `walk` by its waits). */
  private async walkwayTimed<T>(p: () => Promise<T>): Promise<T> {
    const t0 = performance.now();
    try {
      return await p();
    } finally {
      this.stats.walkwayMs = (this.stats.walkwayMs ?? 0) + performance.now() - t0;
    }
  }

  /**
   * Be on a stand up on the build where `ok` holds: stay (the sneak held), or walk along the build to the one its walk
   * gets to soonest (walkway.ts walkwayFlood, walkPath). `none` when no walk along the build gets to one.
   */
  private async walkwayTo(ok: (f: Cell) => boolean, epoch: number): Promise<true | string> {
    for (let i = 0; i < 20 && !this.d.onGround(); i++) await this.d.waitTicks(1);
    const f = this.feet();
    if (!f) return 'none';
    const mv = this.d.walkMove;
    if (this.d.onGround() && canStand(this.d, f, this.rules()) && ok(f)) {
      if (mv && this.onWalkway()) holdEdge(mv);
      return true;
    }
    if (!mv) return 'none';
    const rule = this.walkRule();
    const fl = walkwayFlood(this.d, f, rule);
    let best: WalkwayNode | undefined;
    for (const n of fl.values()) {
      if ((n.kind !== 'walkway' && n.kind !== 'build') || (best && n.s >= best.s) || !ok(n.f)) continue;
      best = n;
    }
    if (!best) return 'none';
    const path = walkwayPath(fl, best.f);
    if (!path) return 'none';
    await this.walkwayClutch(true);
    const r = await this.walkwayTimed(() => walkPath(mv, path, () => epoch !== this.epoch));
    if (epoch !== this.epoch) return 'interrupted';
    this.stats.walkways = (this.stats.walkways ?? 0) + 1;
    this.stats.walkwaySteps = (this.stats.walkwaySteps ?? 0) + r.steps;
    this.stats.walkwayDowns = (this.stats.walkwayDowns ?? 0) + r.down;
    if (!r.ok) {
      this.stats.walkwayFails = (this.stats.walkwayFails ?? 0) + 1;
      return `walkway: ${r.why ?? '?'}`;
    }
    const g = this.feet();
    return g && ok(g) ? true : 'walkway: ended out of reach';
  }

  /**
   * Off the walkway the bot stands on by the build's own ways: a walk along the build to the ground, a step down onto a
   * landing no fall hurts, or the water drop (descent.ts waterDrop), from here or a walkway cell near; the cheapest by
   * WALKWAY_S. True when down (or not on a walkway), else why not.
   */
  async offWalkway(epoch: number, why: string): Promise<true | string> {
    if (!this.onWalkway()) return true;
    const mv = this.d.walkMove;
    const f = this.feet()!;
    const waterWhy = this.d.waterDrop ? this.d.canWaterDrop?.() : 'no water descent';
    const rule = this.walkRule({ radius: 12, maxNodes: 600 });
    const fl = mv ? walkwayFlood(this.d, f, rule) : new Map<string, WalkwayNode>([[key(f), { f, s: 0, kind: 'walkway', dy: 0 }]]);
    const low = (land: Cell): boolean => (heightOver(this.d, land, (c) => this.buildFloor(c)) ?? Infinity) <= STEP_DROP;
    let best: { n: WalkwayNode; land?: Cell; way: 'ground' | 'step' | 'water'; cost: number; drop: number } | undefined;
    for (const n of fl.values()) {
      if (n.kind === 'ground') {
        if (mv && (!best || n.s < best.cost)) best = { n, way: 'ground', cost: n.s, drop: 0 };
        continue;
      }
      if (n.kind !== 'walkway' && n.kind !== 'build' && key(n.f) !== key(f)) continue;
      if (best && n.s >= best.cost) continue;
      const l = chooseLanding(landings(this.d, n.f, WATER_DROP_MAX, undefined, low), !waterWhy, undefined);
      if (!l || (!mv && l.way !== 'water')) continue;
      const cost = n.s + (l.way === 'water' ? WALKWAY_S.waterDrop : WALKWAY_S.stepDown) + 0.01 * l.drop;
      if (!best || cost < best.cost) best = { n, land: l.land, way: l.way, cost, drop: l.drop };
    }
    if (!best) {
      this.log.info(`build: no way off the walkway at ${fmtCell(f)} before ${why}${waterWhy ? ` (no water drop: ${waterWhy})` : ''}`);
      return `no way off the walkway at ${fmtCell(f)}`;
    }
    const b = best;
    const path = walkwayPath(fl, b.n.f) ?? [f];
    const r = await this.walkwayTimed(async () => {
      if (path.length > 1) {
        const w = await walkPath(mv!, path, () => epoch !== this.epoch);
        if (!w.ok) return { ok: false, why: w.why };
      }
      if (b.way === 'ground') return { ok: true };
      if (b.way === 'step') return stepDown(mv!, b.n.f, b.land!, () => epoch !== this.epoch);
      const d = await this.d.waterDrop!(b.land!, () => epoch !== this.epoch);
      this.stats.waterDrops = (this.stats.waterDrops ?? 0) + 1;
      return d;
    });
    if (epoch !== this.epoch) return 'interrupted';
    this.stats.walkwayOffs = (this.stats.walkwayOffs ?? 0) + 1;
    if (b.way === 'water') this.stats.walkwayOffWater = (this.stats.walkwayOffWater ?? 0) + 1;
    const g = this.feet();
    const down = !!g && this.d.onGround() && !this.onWalkway();
    this.log.info(`build: off the walkway at ${fmtCell(f)} before ${why}: ${b.way === 'ground' ? `a walk of ${path.length - 1} along the build` : `${path.length > 1 ? `${path.length - 1} steps along it, then ` : ''}${b.way === 'water' ? 'the water drop' : 'a step down'} of ${b.drop} onto ${fmtCell(b.land!)}`}: ${r.ok ? 'down' : `failed (${r.why ?? '?'})`}${g ? ` at ${fmtCell(g)}` : ''}`);
    return down ? true : `off the walkway: ${r.why ?? 'still on it'}`;
  }


  private atTop(top: Cell): boolean {
    const f = this.feet();
    return !!f && f.x === top.x && f.y === top.y && f.z === top.z;
  }

  /** On resume: a column step without the bot on the column top -> dig the column and pillar again. */
  /** The current step is a column top's place / scaffold or the descend: the bot stands on (or comes down) a column. */
  private inColumnPhase(): boolean {
    const s = this.plan.steps[this.index];
    // Track B3: a pillar step that grows a column already begun counts too (the bot is on it)
    return !!s && (((s.op === 'place' || s.op === 'scaffold' || s.op === 'dig' || s.op === 'replace' || s.op === 'unscaffold') && s.top !== undefined) || s.op === 'descend' || (s.op === 'pillar' && this.outstanding.has(key(s.base))));
  }

  private checkColumn(): void {
    const s = this.plan.steps[this.index];
    if (!s) return;
    if (!this.inColumnPhase() || s.op === 'pillar') return; // Track B3: a growing column goes on from where the bot is
    let j = this.index;
    while (j >= 0 && this.plan.steps[j]!.op !== 'pillar') j--;
    const pillar = this.plan.steps[j];
    if (pillar?.op !== 'pillar' || this.atTop(add(pillar.base, 0, pillar.height, 0))) return;
    if (s.op === 'descend') return; // the descend digs what is left of the column from wherever it can
    this.log.info(`build: not on the column at ${fmtCell(pillar.base)} any more: digging it away and pillaring again`);
    this.rebuild = { base: pillar.base, height: pillar.height };
    this.index = j;
  }

  private foot: Footprint | null | undefined;

  /**
   * Track B9: the build's footprint for wayOut (a walk out of it), or undefined: a map art (`free`) or a build wider than
   * FOOT_MAX either way keeps the local rule (3 blocks sideways), the walk search of a footprint that big being too long.
   */
  private wayFoot(): Footprint | undefined {
    if (this.foot !== undefined) return this.foot ?? undefined;
    const ps = this.plan.spec.places;
    let f: Footprint | null = null;
    if (!this.plan.spec.free && ps.length) {
      const xs = ps.map((b) => b.pos.x);
      const zs = ps.map((b) => b.pos.z);
      const g = { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
      if (g.maxX - g.minX < FOOT_MAX && g.maxZ - g.minZ < FOOT_MAX) f = g;
    }
    this.foot = f;
    return f ?? undefined;
  }

  /** The stand rules of a step: the cells still to place never stood in; Track B42: a bottom slab in the feet cell is a floor. */
  private rules(): StandRules {
    return { isBlocked: (p: Cell) => this.pending.has(key(p)), half: true };
  }

  /** Track B11: the stand rules of a step: `over` (plan.ts): the cells filled in the layers over `t` are free to stand in. */
  private rulesFor(t: Cell, over: boolean): StandRules {
    return over ? { isBlocked: (p: Cell) => p.y <= t.y && this.pending.has(key(p)), half: true } : this.rules();
  }

  /** Stands within reach of `t` where `ok` holds, nearest to the bot first. */
  stands(t: Cell, ok: (f: Cell) => boolean, prefer?: Cell, rules: StandRules = this.rules()): Cell[] {
    const out: { f: Cell; d: number }[] = [];
    const me = this.d.position();
    const r = Math.ceil(BUILD_REACH);
    const lim = this.plan.safeEdge; // Track B3: no stand beside a drop that costs health
    for (let dy = -r - 1; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          const f = { x: t.x + dx, y: t.y + dy, z: t.z + dz };
          if (!canStand(this.d, f, rules) || !ok(f)) continue;
          if (this.unloadedStands.has(key(f))) continue; // Track B22: a walk to it touched unloaded world once
          if (lim !== undefined && edgeDrop(this.d, f, lim + 1) > lim) continue;
          const d = me ? Math.hypot(f.x + 0.5 - me.x, f.y - me.y, f.z + 0.5 - me.z) : 0;
          out.push({ f, d: prefer && key(prefer) === key(f) ? -1 : d });
        }
      }
    }
    return out.sort((a, b) => a.d - b.d).map((o) => o.f);
  }

  /** Be on a stand where `ok` holds: stay, or walk to the nearest. Returns an error or true. */
  private async standFor(t: Cell, ok: (f: Cell) => boolean, prefer: Cell | undefined, epoch: number, out?: (f: Cell) => boolean, rules: StandRules = this.rules()): Promise<true | string> {
    const f = this.feet();
    if (f && this.d.onGround() && canStand(this.d, f, rules) && ok(f) && (!out || out(f))) return true;
    // Track B9: `out` (a way out once the block is in: a walk search each) only for the nearest, until MAX_STANDS pass
    let list: Cell[] = [];
    for (const s of this.stands(t, ok, prefer, rules)) {
      if (list.length >= MAX_STANDS) break;
      if (!out || out(s)) list.push(s);
    }
    // Track B11 (decision 0136): no stand now waits (a try more finds none either); so does a walk the reach proof
    // finds impossible (never planned: on the house each such walk searched for 28 s, three times a cell)
    if (list.length === 0) return this.missing.size ? 'wait:no stand in reach' : 'no stand in reach';
    if (this.cut !== undefined) {
      if (f && key(f) === this.cut) return `wait:cut off: no walk from ${f.x} ${f.y} ${f.z} gets to the build's stands`;
      this.joined(); // (moved by something: the walks are tried again)
    }
    if (f && this.d.onGround() && this.unreachable(f, list)) {
      this.stats.proved = (this.stats.proved ?? 0) + 1;
      // a body shut in where it stands gets itself out first, as after a walk that failed (Track B10's unstick): the
      // proof must not keep it there (every cell after it would wait)
      const out = await this.unstick('unreachable', epoch, list);
      if (epoch !== this.epoch) return 'interrupted';
      const g = this.feet();
      if (!out || !g || this.unreachable(g, list)) {
        // (cut off, as after a walk that found no way: CUT_WALKS)
        const c = await this.cutOff(g ?? f, list, epoch);
        if (epoch !== this.epoch) return 'interrupted';
        if (c === 'climbed') return this.feet() && ok(this.feet()!) ? true : 'walk: climbed to the build, not in reach yet';
        return c === 'again' ? 'again:' : 'wait:no walk gets to a stand in reach';
      }
    } else if (f && this.d.onGround() && list.length > 1) {
      // Track B34: the stands no walk gets to (shut in by the build) are no goal of the walk
      const can = this.reachableOf(f, list);
      if (can?.length && can.length < list.length) {
        this.log.info(`build: ${plural(list.length - can.length, 'stand')} for ${fmtCell(t)} shut in where no walk from ${fmtCell(f)} gets: walking to the ${plural(can.length, 'other')}`);
        this.stats.shutStands = (this.stats.shutStands ?? 0) + list.length - can.length;
        list = can;
      }
    }
    // Track B30: a plan made again that is the one cut off (BuildJob): its first stand is climbed to at once (the walk
    // to it found no way from here a moment ago, and the plan from here holds the same stands)
    if (this.climbNow && f && this.d.onGround() && !this.inColumnPhase()) {
      this.climbNow = false;
      if (await this.climb(f, list, epoch)) {
        this.joined();
        const g = this.feet();
        return g && ok(g) ? true : 'walk: climbed to the build, not in reach yet';
      }
      if (epoch !== this.epoch) return 'interrupted';
    }
    this.stats.walks++;
    const r = await this.standWalk(list, epoch);
    if (epoch !== this.epoch) return 'interrupted';
    // (a walk the goto found no way for is not tried twice more from the same cell)
    if (!r.ok) {
      // Track B22: a walk that touched unloaded world gives its stands up after one try (at the art's edge a stand past
      // the loaded chunks cost 24 plans a walk, then a cut off and the same walk again)
      if ((r.reason ?? '').includes('unloaded')) {
        for (const c of list) this.unloadedStands.add(key(c));
        this.log.info(`build: the walk to ${list.length === 1 ? `the stand at ${list[0]!.x} ${list[0]!.y} ${list[0]!.z}` : `${plural(list.length, 'stand')}`} touched unloaded world: not tried again`);
      }
      if (!(NO_WAY.test(r.reason ?? '') && this.feet() && f && key(this.feet()!) === key(f))) return `walk: ${r.reason}`;
      const c = await this.cutOff(f, list, epoch);
      if (epoch !== this.epoch) return 'interrupted';
      if (c === 'climbed') return this.feet() && ok(this.feet()!) ? true : 'walk: climbed to the build, not in reach yet';
      return c === 'again' ? 'again:' : `wait:walk: ${r.reason}`;
    }
    this.joined();
    const g = this.feet();
    if (!g || !ok(g)) return 'walk ended out of reach';
    return true;
  }

  /**
   * Track B11: cut off where the bot stands (CUT_PROBE): a step whose cell is out of reach from here waits at once,
   * before anything is taken out of a box for it (the box work walked the bot a cell on, and the walks began again).
   */
  private cutWait(step: Step): string | undefined {
    if (this.cut === undefined) return undefined;
    const f = this.feet();
    if (!f || key(f) !== this.cut) return undefined;
    if (!(step.op === 'place' || step.op === 'dig' || step.op === 'replace') || step.top) return undefined;
    const t = step.pos;
    if (Math.hypot(t.x - f.x, t.y - f.y - 1, t.z - f.z) <= BUILD_REACH + 1) return undefined;
    return `cut off: no walk from ${f.x} ${f.y} ${f.z} gets to the build's stands`;
  }

  /** Track B11: a step done or a walk made: the bot is not cut off. */
  private joined(): void {
    this.cutWalks = 0;
    this.cutGoals.length = 0;
    this.cut = undefined;
    this.cutAsked = false;
    this.tripBack = false;
  }

  /** Track B27 (STUCK_WALKS): a walk that got somewhere, or a step done: the walks that found no way start again. */
  private unstuck(): void {
    this.noWay.at = undefined;
    this.noWay.walks = 0;
    this.noWay.cut = false;
  }

  /**
   * Track B27 (STUCK_WALKS): a walk of the runner from `from` ended: one that got there clears the record; one that
   * found no way and left the body where it was counts (from where the body stands: a body the server pushes about by
   * a block is still on the same spot); any other end (moved on the way, interrupted, a timeout) leaves it as it was.
   * `refused`: no walk tried, the runner knows it is cut off where it stands (a column's base: Track B11's cut).
   */
  private noteWalk(from: Vec3 | undefined, r: SkillResult, refused = false): void {
    if (r.ok) {
      this.unstuck();
      return;
    }
    const now = this.d.position();
    if (!now || !(refused || NO_WAY.test(r.reason ?? ''))) return;
    if (from && Math.hypot(now.x - from.x, now.y - from.y, now.z - from.z) > STUCK_NEAR) return;
    const s = this.noWay;
    if (!s.at || Math.hypot(now.x - s.at.x, now.y - s.at.y, now.z - s.at.z) > STUCK_NEAR) {
      s.at = { x: now.x, y: now.y, z: now.z };
      s.walks = 0;
      s.cut = false;
    }
    s.walks++;
    if ((s.cut && s.walks >= STUCK_WALKS) || s.walks >= STUCK_MAX) {
      const c = cellOf(s.at);
      this.stuckLine ??= `I seem to be stuck at ${c.x} ${c.y} ${c.z}: ${s.walks} walks in a row from there found no way${s.cut ? ' (no plan from here and no stand farther on)' : ''}; the cells stay to do: move me (or reconnect me) and !build resume`;
    }
  }

  /** Track B27: the run stops because the bot seems stuck (said as an alert); its cells are left to do, not skipped. */
  private async stopStuck(epoch: number): Promise<RunnerEnd> {
    const why = this.stuckLine!;
    this.stats.stuckStops = (this.stats.stuckStops ?? 0) + 1;
    this.log.warn(`build: ${why}`);
    const end = await this.stopCleaning(why, epoch);
    // (a resume counts afresh: the clean-up's own walks are not held against it)
    this.stuckLine = undefined;
    this.unstuck();
    return end.state === 'stopped' ? { ...end, alert: true } : end;
  }

  /** Track B13 (decision 0138): the bot is back from a trip: the next walk that finds no way asks for a plan at once. */
  afterTrip(): void {
    this.tripBack = true;
  }

  /** Track B30: the first stand a walk is needed for is climbed to at once (BuildJob: the plan cut off, made again the same). */
  climbFirst(): void {
    this.climbNow = true;
  }

  private climbNow = false;

  /**
   * Track B13 (decision 0138): the reach proof says no walk from the feet gets to the stand of any of the next
   * CUT_AHEAD steps that have one (a column's base, a planned stand), and the next step's cell is out of reach from
   * here. Then the plan does not hold from where the bot stands, and the caller plans again before any walk is tried.
   * False when nothing is proved (the proof over-estimates the goto), on a column, or with no such step.
   */
  cutNow(): boolean {
    const f = this.feet();
    if (!f || !this.d.onGround() || this.inColumnPhase()) return false;
    // (the next cell within reach of the feet: nothing to walk)
    const next = this.plan.steps.find((s, j) => j >= this.index && !this.finished.has(j) && s.op !== 'descend');
    if (next && next.op !== 'pillar' && next.op !== 'descend' && Math.hypot(next.pos.x - f.x, next.pos.y - f.y - 1, next.pos.z - f.z) <= BUILD_REACH - 1) return false;
    const goals = this.standsAhead();
    if (goals.length === 0) return false;
    return this.unreachable(f, goals);
  }

  /** Track B13: the planned stands and column bases of the next CUT_AHEAD steps that have one. */
  private standsAhead(): Cell[] {
    const goals: Cell[] = [];
    for (let j = this.index; j < this.plan.steps.length && goals.length < CUT_AHEAD; j++) {
      const s = this.plan.steps[j]!;
      if (this.finished.has(j) || s.op === 'descend') continue;
      const c = s.op === 'pillar' ? s.base : s.top ? undefined : s.stand;
      if (c) goals.push(c);
    }
    return goals;
  }

  /**
   * Track B11 (decision 0136, CUT_WALKS): a walk from `f` to `goals` found no way. `again` when the caller plans the
   * rest again from here; else the cell waits, and after CUT_PROBE such walks in a row the probes say whether it is a
   * pocket or the bot that is cut off.
   */
  private async cutOff(f: Cell, goals: readonly Cell[], epoch: number): Promise<'again' | 'climbed' | undefined> {
    this.cutWalks++;
    this.cutGoals.push(...goals);
    if (this.cutWalks >= (this.tripBack ? CUT_WALKS_BACK : CUT_WALKS) && !this.cutAsked && !this.inColumnPhase()) {
      this.cutAsked = true;
      if (this.d.planAgain?.(f)) {
        this.log.info(`build: cut off at ${f.x} ${f.y} ${f.z} (${this.cutWalks} walk${this.cutWalks === 1 ? '' : 's'} in a row found no way to a stand): planned again from here`);
        return 'again';
      }
    }
    // Track B13 (decision 0138): no plan to be had from here (refused: one was made from this cell, or nobody plans):
    // the bot gets itself up, once a cell, before any cell waits. Back in a ground-floor room after every trip, with the
    // roof left to place, a build placed nothing in 20 minutes over 6 rounds: every cell `waits: cut off`
    if (this.cutWalks >= (this.tripBack ? CUT_WALKS_BACK : CUT_WALKS) && !this.inColumnPhase() && !this.climbedFrom.has(key(f))) {
      if (await this.climb(f, goals, epoch)) return 'climbed';
      if (epoch !== this.epoch) return undefined;
    }
    if (this.cutWalks < CUT_PROBE) return undefined;
    const apart = (a: Cell, b: Cell) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) >= PROBE_FAR;
    const probes: Cell[] = [];
    for (let j = this.index + 1; j < this.plan.steps.length && probes.length < CUT_PROBES; j++) {
      const s = this.plan.steps[j]!;
      if (this.finished.has(j)) continue;
      const c = s.op === 'pillar' || s.op === 'descend' ? (s.op === 'pillar' ? s.base : undefined) : s.top ? undefined : s.stand;
      if (!c || !this.cutGoals.every((g) => apart(g, c)) || !probes.every((p) => apart(p, c)) || !canStand(this.d, c, this.rules())) continue;
      probes.push(c);
    }
    for (const p of probes) {
      const at = this.feet();
      if (at && this.d.onGround() && this.unreachable(at, [p])) continue; // proved: no walk
      this.stats.walks++;
      const from = this.d.position();
      const r = await this.d.goto({ type: 'block', p }, { timeoutTicks: GOTO_TICKS, allowBreak: false, allowPlace: false, digWay: false });
      if (epoch !== this.epoch) return undefined;
      this.noteWalk(from, r); // Track B27
      if (r.ok) {
        this.log.info(`build: ${this.cutWalks} walks in a row found no way to a stand, a stand farther on (${p.x} ${p.y} ${p.z}) is reached: the cells behind wait`);
        this.joined();
        return undefined;
      }
    }
    const g = this.feet() ?? f;
    // Track B13 (decision 0138): before every cell waits the caller is asked once more: it plans again from a cell it has
    // not planned from (the first ask came where a plan had just been made; the probes or a push moved the bot since),
    // and the planner joins its stands to the feet by a scaffold step or column where no walk does
    if (!this.inColumnPhase() && this.d.planAgain?.(g)) {
      this.log.info(`build: cut off at ${g.x} ${g.y} ${g.z} (${this.cutWalks} walks in a row found no way to a stand${probes.length ? `, nor to ${probes.length} farther on` : ''}): planned again from here`);
      return 'again';
    }
    this.cut = key(g);
    // Track B27 (STUCK_WALKS): cut off on the spot the walks that found no way started from
    const at = this.noWay.at;
    const now = this.d.position();
    if (at && now && Math.hypot(now.x - at.x, now.y - at.y, now.z - at.z) <= STUCK_NEAR) this.noWay.cut = true;
    this.log.info(`build: cut off at ${g.x} ${g.y} ${g.z}: ${this.cutWalks} walks in a row found no way to a stand${probes.length ? `, nor to ${probes.length} farther on` : ''}; every cell that needs a walk waits`);
    return undefined;
  }

  /**
   * Track B27: the walk to a place stand (the nearest of `list` first) from a cell of the build (a cell the build places,
   * or a scaffold block out), in a run whose caller digs what a climb leaves (RunnerDeps.leftDug: a job). Bounded first
   * by the nearest (nav/nearway.ts nearWay); a stand no short walk reaches is
   * climbed to with scaffold blocks within the same bound (climb: a walk that may pillar up and bridge, what it places
   * dug at the end); only when that fails too the walk of any length, as before. On the Realm the art's terraces differ
   * by 2 blocks or more: a stand 1.4 blocks off was a walk of 129 blocks down to the valley floor and back up (35 s), and
   * such detours were 9.2 of an excerpt's 53 minutes. From the ground beside the build (Track B34) the short way first
   * too, then the walk of any length, with no climb between: getting into a build no walk enters is decisions 0136 and
   * 0138's (a plan from here, then the climb of a cut off).
   */
  private async standWalk(list: readonly Cell[], epoch: number): Promise<SkillResult> {
    const goal: NavGoal = list.length === 1 ? { type: 'block', p: list[0]! } : { type: 'any', goals: list.map((p) => ({ type: 'block' as const, p })) };
    const f = this.feet();
    const at = this.d.position();
    const bounded0 = this.stats.boundedFails ?? 0;
    if (!this.d.leftDug || !f || !this.highBuild(add(f, 0, -1, 0))) {
      // Track B34 (decision 0160 addendum 5): from the ground too, the short way first (bounded by the nearest stand,
      // nav/nearway.ts nearWay), then the walk of any length: a stand beside the bot is answered in a few ticks, and a
      // search over the whole loaded world is made only when no short way gets there
      // (not again from a cell where the short way found none while nothing changed: the bot stuck in one spot)
      if (!f || !at) return this.walk(goal, epoch);
      const here = `${key(f)}@${this.version}`;
      if (this.noShortWay === here) return this.walk(goal, epoch);
      const r = await this.walk(goal, epoch, list[0]);
      if (r.ok || epoch !== this.epoch || (this.stats.boundedFails ?? 0) === bounded0 || (r.reason ?? '').includes('unloaded')) return r;
      this.noShortWay = here;
      return this.walk(goal, epoch);
    }
    const r = await this.walk(goal, epoch, list[0]);
    // (a walk that touched unloaded world: its stands are given up by the caller, decision 0160's rule)
    if (r.ok || epoch !== this.epoch || (this.stats.boundedFails ?? 0) === bounded0 || (r.reason ?? '').includes('unloaded')) return r;
    if (at && this.d.onGround() && !this.inColumnPhase()) {
      const near = list[0]!;
      const maxWay = nearWay(at, { x: near.x + 0.5, y: near.y, z: near.z + 0.5 });
      if (await this.climb(f, list, epoch, { maxWay, why: `no walk of ${maxWay} blocks or less from ${fmtCell(f)} gets to a stand for the next cell` })) {
        this.stats.detourClimbs = (this.stats.detourClimbs ?? 0) + 1;
        return { ok: true };
      }
      if (epoch !== this.epoch) return { ok: false, reason: 'interrupted' };
    }
    return this.walk(goal, epoch);
  }

  /**
   * Track B13 (decision 0138): from `f`, where no walk gets to `goals`, one walk to the nearest of them that may
   * pillar up with scaffold blocks (never dig). What it placed on the way is found by looking through the box of the
   * start and the stands before and after, and kept as scaffold blocks out (the progress has them; dug at the end).
   * True when the bot got to a stand.
   * Track B27 (`o.maxWay`: standWalk): to `goals` only (no stand ahead), bounded, said with `o.why`, and no mark on `f`
   * (the climb of a cut off from there is still to come).
   */
  private async climb(f: Cell, goals: readonly Cell[], epoch: number, o?: { maxWay: number; why: string }): Promise<boolean> {
    if (!o) this.climbedFrom.add(key(f));
    const carried = this.scaffoldItems().reduce((a, k) => a + this.d.inventory.count(k), 0);
    if (goals.length === 0 || carried <= 0) return false;
    const d2 = (c: Cell) => (c.x - f.x) ** 2 + (c.y - f.y) ** 2 + (c.z - f.z) ** 2;
    // (the stands asked for, and those of the steps ahead: a column's base on the floor below a roof is a way in too)
    const seen = new Set<string>();
    const near = [...goals, ...(o ? [] : this.standsAhead())].filter((c) => !seen.has(key(c)) && !!seen.add(key(c))).sort((a, b) => d2(a) - d2(b)).slice(0, 2 * MAX_STANDS);
    const all = [f, ...near];
    const lo = { x: Math.min(...all.map((c) => c.x)) - 3, y: Math.min(...all.map((c) => c.y)) - 1, z: Math.min(...all.map((c) => c.z)) - 3 };
    const hi = { x: Math.max(...all.map((c) => c.x)) + 3, y: Math.max(...all.map((c) => c.y)) + 2, z: Math.max(...all.map((c) => c.z)) + 3 };
    const scan = (hi.x - lo.x + 1) * (hi.y - lo.y + 1) * (hi.z - lo.z + 1) <= CLIMB_SCAN_MAX;
    // (Track B25: every kind a walk's pillar may place, not only the build's scaffold kinds: a pillar of the navigator's
    // own throwaway kinds was left standing; the build's own blocks it no longer places, BotSkills.noPillar)
    const kinds = new Set<string>([...THROWAWAY_BLOCKS, ...DEFAULT_THROWAWAY]);
    const throwaway = (): Cell[] => {
      const out: Cell[] = [];
      if (!scan) return out;
      for (let y = lo.y; y <= hi.y; y++) {
        for (let x = lo.x; x <= hi.x; x++) {
          for (let z = lo.z; z <= hi.z; z++) {
            const b = this.d.blockAt({ x, y, z });
            if (b && kinds.has(blockId(b.name))) out.push({ x, y, z });
          }
        }
      }
      return out;
    };
    const before = new Set(throwaway().map(key));
    // Track B32: and every throwaway block that appears round the body while it walks (a cell that held no block before),
    // wherever the walk goes: the box above misses a walk that pillars up over it (a pillar staircase over a live
    // art's tops, 169 blocks, was found by the end check a day later)
    const appeared = new Map<string, Cell>();
    const off = this.d.blockUpdates?.((p, was, now) => {
      if (!kinds.has(blockId(now.name)) || (was && was.boxes.length > 0 && !isWaterBlock(was))) return;
      const me = this.d.position();
      if (!me || Math.abs(p.x + 0.5 - me.x) > CLIMB_NEAR || Math.abs(p.z + 0.5 - me.z) > CLIMB_NEAR || p.y > me.y + 2 || p.y < me.y - CLIMB_NEAR) return;
      appeared.set(key(p), { x: p.x, y: p.y, z: p.z });
    });
    this.log.info(`build: ${o?.why ?? `no walk from ${fmtCell(f)} gets to the build's stands and no plan from here`}: climbing to one with scaffold blocks (${carried} carried)`);
    this.stats.walks++;
    const from = this.d.position();
    let r: SkillResult;
    try {
      r = await this.d.goto(near.length === 1 ? { type: 'block', p: near[0]! } : { type: 'any', goals: near.map((p) => ({ type: 'block' as const, p })) }, { timeoutTicks: CLIMB_TICKS, allowBreak: false, allowPlace: true, digWay: false, ...(o ? { maxWay: o.maxWay } : {}) });
    } finally {
      off?.();
    }
    if (!o) this.noteWalk(from, r); // Track B27 (a bounded one proves no short way only)
    let left = 0;
    const found = new Map(throwaway().map((c) => [key(c), c] as const));
    for (const [k, c] of appeared) {
      const b = this.d.blockAt(c);
      if (b && kinds.has(blockId(b.name))) found.set(k, c);
    }
    for (const [k, c] of found) {
      if (before.has(k) || this.outstanding.has(k)) continue;
      this.out(c, true);
      this.climbLeft.set(k, c); // (Track RF34: a plain run digs them at its end: digClimbLeft)
      left++;
    }
    this.version++;
    const at = this.feet();
    this.log.info(`build: climb ${r.ok ? `done, at ${at ? fmtCell(at) : '?'}` : `ended: ${r.reason ?? 'failed'}`}; ${left} scaffold block${left === 1 ? '' : 's'} left on the way (dug at the end)`);
    if (epoch !== this.epoch || !r.ok) return false;
    this.joined();
    return true;
  }

  /**
   * Track RF34: at the end of a plain run (no job digs what a climb leaves: RunnerDeps.leftDug), the blocks its climbs
   * left on the way dug, each from a stand a walk gets to (one that digs and places nothing), the highest first; those no
   * walk gets to stay, counted (stats.climbLeft) and said on the end line. On the Realm a climb out of a cave left 7
   * cobblestone `dug at the end` and the plain run ended without a word of them.
   */
  private async digClimbLeft(epoch: number): Promise<void> {
    if (this.d.leftDug || this.climbLeft.size === 0) return;
    const cells = [...this.climbLeft.values()].filter((c) => this.outstanding.has(key(c))).sort((a, b) => b.y - a.y);
    let dug = 0;
    const refused = new Map<string, string>();
    for (const c of cells) {
      if (epoch !== this.epoch) return;
      this.climbLeft.delete(key(c));
      const no = this.scaffoldRefusal(c);
      if (no) {
        refused.set(key(c), no); // (Track RF33's rule: never dug; it stays booked out and is said)
        continue;
      }
      const f = this.feet();
      if (!f || !this.d.onGround() || !canDigFrom(f, c)) {
        const list = this.stands(c, (s) => canDigFrom(s, c)).slice(0, 2 * MAX_STANDS);
        if (!list.length) continue;
        this.stats.walks++;
        const r = await this.d.goto(list.length === 1 ? { type: 'block', p: list[0]! } : { type: 'any', goals: list.map((p) => ({ type: 'block' as const, p })) }, { timeoutTicks: GOTO_TICKS / 2, allowBreak: false, allowPlace: false, digWay: false });
        if (epoch !== this.epoch) return;
        const g = this.feet();
        if (!r.ok || !g || !canDigFrom(g, c)) continue;
      }
      if (await this.digOwn(c, epoch)) dug++;
    }
    if (epoch !== this.epoch) return;
    if (dug) await this.collectNow(8, 200);
    const left = cells.filter((c) => this.outstanding.has(key(c)));
    if (left.length) {
      this.stats.climbLeft = (this.stats.climbLeft ?? 0) + left.length;
      const far = left.filter((c) => !refused.has(key(c)));
      const why = [
        ...(far.length ? [`no walk gets to ${far.length === 1 ? 'it' : 'them'}; ${far.slice(0, 3).map(fmtCell).join(', ')}`] : []),
        ...[...new Set(refused.values())].map((w) => `${w}; ${left.filter((c) => refused.get(key(c)) === w).slice(0, 3).map(fmtCell).join(', ')}`),
      ];
      this.log.info(`build: ${plural(left.length, 'scaffold block')} a climb left ${left.length === 1 ? 'stays' : 'stay'} (${why.join('; ')})${dug ? `; ${dug} dug` : ''}`);
    } else if (dug) this.log.info(`build: the ${plural(dug, 'scaffold block')} a climb left dug`);
  }

  /** Track RF34: scaffold blocks a climb left (climb), a plain run's to dig at its end (digClimbLeft). */
  private readonly climbLeft = new Map<string, Cell>();

  /** Track B11: scaffold blocks of this runner still out in the world (a job that plans again digs them first). */
  scaffoldCells(): Cell[] {
    return [...this.outstanding].map(parseKey);
  }

  /**
   * Track B11 (decision 0136): after a trip (a fetch round), back to the stand the bot left. False when no walk gets
   * there: the plan does not hold from where the bot is now (the caller plans again).
   */
  async backTo(c: Cell): Promise<boolean> {
    const f = this.feet();
    if (!f || key(f) === key(c) || this.inColumnPhase()) return true;
    // (a cell away from the build: the bot came to the build from there, the plan never stood on it; and the reach proof
    // says nothing of a cell outside its box: taken for a proof, a build begun 60 blocks from its site was planned twice)
    const box = this.reachBox(f);
    if (c.x < box.min.x || c.x > box.max.x || c.y < box.min.y || c.y > box.max.y || c.z < box.min.z || c.z > box.max.z) return true;
    // Track B13 (decision 0138): no walk back (the way out was a drop, which no walk climbs): the bot climbs back with
    // scaffold blocks before the caller plans from outside. A plan made outside a house whose walls are closed reaches
    // none of the cells inside: the last 3 blocks of a house were planned `0 to do, 3 skipped` after their round, and
    // the roof of another waited `cut off` after every trip
    const epoch = this.epoch;
    if (this.d.onGround() && this.unreachable(f, [c])) return this.climb(f, [c], epoch); // proved: no walk searched
    const from = this.d.position();
    const r = await this.d.goto({ type: 'block', p: c }, { timeoutTicks: GOTO_TICKS, allowBreak: false, allowPlace: false, digWay: false });
    this.noteWalk(from, r); // Track B27
    if (r.ok) this.joined();
    if (!r.ok && NO_WAY.test(r.reason ?? '') && epoch === this.epoch) return this.climb(this.feet() ?? f, [c], epoch);
    // Track B13: a walk that ended for another reason (a timeout, stuck on the way) left the bot somewhere between: back
    // only when it is within reach of the cell it left (before, anything but `no way` counted as back, and the runner's
    // next two walks found no way)
    const g = this.feet();
    return r.ok || (!NO_WAY.test(r.reason ?? '') && !!g && Math.abs(g.x - c.x) + Math.abs(g.y - c.y) + Math.abs(g.z - c.z) <= 2);
  }

  // ---- Track B10 (decision 0135): never stranded

  /**
   * A walk of the build (never digging or pillaring); when it fails and the bot is shut in where it stands (its own
   * blocks round it, or a pocket it was pushed or fell into), it digs itself out (getOut) and walks once more.
   */
  private async walk(goal: NavGoal, epoch: number, near?: Cell): Promise<SkillResult> {
    // Track B11 (decision 0136): nor by the navigator's dig way: it digs `natural` blocks when it finds no way on foot,
    // and a build's own stone, dirt, ore and leaves are that to it (a walk of a house's restart dug a block of its stone
    // floor's second layer; the fetch round after it smelted a stone to put it back). Shut in, the runner digs out by
    // its own rule, which knows the build's cells (getOut).
    // Track B27 (`near`: a box stand the runner found close by, a place stand from the build's cells: standWalk): the
    // walk is worth a short way only (decision 0127's bound, nav/nearway.ts nearWay): one no such way reaches is
    // answered in a few ticks and the caller tries its next choice. On the Realm such walks to a box stand a block up
    // beside the feet on the art searched 24 plans, about 50 s each and 10 in the run, into unloaded world, before
    // `unreachable`.
    // Track RF15 (F2): a stand across the build's own footprint (the ladder foot inside a house from outside its wall)
    // has the way round the build in its bound: its door may be on the far side (nav/nearway.ts nearWayRound)
    const f0 = near ? this.d.position() : undefined;
    const opts = { timeoutTicks: GOTO_TICKS, allowBreak: false, allowPlace: false, digWay: false, ...(near && f0 ? { maxWay: nearWayRound(f0, { x: near.x + 0.5, y: near.y, z: near.z + 0.5 }, this.wayFoot()) } : {}) };
    const from = this.d.position();
    const r = await this.d.goto(goal, opts);
    if (r.ok) {
      this.failedAt = undefined;
      this.noteWalk(from, r); // Track B27
      return r;
    }
    // (a bounded walk's none proves no short way only: no dig-out from it, and not counted as stuck)
    if (opts.maxWay !== undefined) {
      this.stats.boundedFails = (this.stats.boundedFails ?? 0) + 1;
      return r;
    }
    // (Track B40: the walk's goal cells, for a pit's way out: steps up to them)
    const goals = goal.type === 'block' ? [goal.p] : goal.type === 'any' ? goal.goals.flatMap((g) => (g.type === 'block' ? [g.p] : [])) : undefined;
    if (epoch !== this.epoch || !(await this.unstick(r.reason, epoch, goals)) || epoch !== this.epoch) {
      this.noteWalk(from, r); // Track B27
      return r;
    }
    const again = await this.d.goto(goal, opts);
    if (again.ok) this.failedAt = undefined;
    this.noteWalk(this.d.position(), again); // (from where the dig-out left the body)
    return again;
  }

  /**
   * After a failed walk: the bot is shut in (wayOut: no walk from its feet leaves the build's footprint), or two walks
   * from the same cell failed the way a shut-in one does (`strict`: a walk on full tops climbing 1, the goto's own
   * limits); then it digs out. True when it dug something.
   */
  private async unstick(why: string | undefined, epoch: number, goals?: readonly Cell[]): Promise<boolean> {
    const f = this.feet();
    if (!f || !this.d.onGround()) return false;
    const shut = !wayOut(this.d, f, undefined, this.wayFoot());
    const again = this.failedAt === key(f);
    this.failedAt = key(f);
    const strict = !shut && again && /no progress possible|unreachable|trapped|no path|stuck/.test(why ?? '');
    // Track B40: the reach proof says no walk gets to `goals` (stands higher than the pocket the bot is in): a pit, climbed
    // out of at once by steps cut up its side (the walks that wait for it before a second try came from it too)
    const pitWay = goals?.length && NO_WAY_PIT.test(why ?? '');
    if (!shut && !strict) return pitWay ? this.getOut(f, true, why ?? 'unreachable', epoch, goals) : false;
    // Track RF16 (F7): shut in where a pit's way applies (the walk's stands higher than the pocket: pitWayOut, pitColumn),
    // the pit's way first: in a pit 10 deep under the build's footprint the shut-in rule dug a niche of 2 into its wall
    // (out of the footprint, still in the pit) before the pit's column took over
    if (shut && pitWay && (await this.getOut(f, true, why ?? 'unreachable', epoch, goals))) return true;
    if (epoch !== this.epoch) return false;
    return this.getOut(f, strict, why ?? 'walk failed', epoch);
  }

  /**
   * Track RF56: a section never ends shut in by its own digging. On the Realm a moved house's dig-out ended with the bot
   * on the floor of the pit it had dug (5 deep, in the base's protected area, where the goto neither digs nor pillars):
   * the site work's fetch, `!home go` and the rounds after all ended `unreachable` from there, with 17 cobblestone
   * carried. In a pit (sim.ts pitCells) that holds a cell this plan dug, the bot climbs out by the pit's own ways
   * (getOut `own`): a column of scaffold against its wall when the blocks are carried (nothing of the ground dug, nothing
   * left), else steps cut up its side or a shaft's pillar. True when it is out (or stood in no pit of its own).
   */
  private async outOfOwnPit(epoch: number, why: string): Promise<boolean> {
    const f = this.feet();
    if (!f || !this.d.onGround()) return true;
    const pit = pitCells(this.d, f);
    if (!pit) return true;
    const dug = new Set<string>();
    for (const s of this.plan.steps) if (s.op === 'dig' || s.op === 'replace') dug.add(key(s.pos));
    if (![...pit].some((k) => dug.has(k) || dug.has(key(add(parseKey(k), 0, 1, 0))))) return true;
    this.log.info(`build: ${why}: in a pit I dug at ${fmtCell(f)} (${plural(pit.size, 'cell')} a walk gets round): climbing out`);
    const out = await this.getOut(f, true, `${why}, in my own pit`, epoch, undefined, true);
    if (epoch === this.epoch) {
      if (out) delete this.stats.shutIn;
      else this.stats.shutIn = { at: f, why };
    }
    return out;
  }

  /** Track RF56: a fetch round never starts from inside the plan's own pit (its walks home would find no way out). */
  private async restockOut(end: RunnerEnd, epoch: number): Promise<RunnerEnd> {
    await this.outOfOwnPit(epoch, 'a fetch round');
    return epoch === this.epoch ? end : { state: 'paused' };
  }

  /** What digging the block `b` at `p` costs a way out (sim.ts digWayOut), or undefined when it is never dug. */
  private digCost(p: Cell, b: BlockLike, strict = false): number | undefined {
    if (b.name === 'unknown' || NEVER_DIG.test(blockId(b.name)) || (b.hardness !== undefined && b.hardness < 0)) return undefined;
    if (isInteractiveBlock(blockId(b.name))) return undefined;
    if (this.stairHeld.has(key(p))) return undefined; // Track RF32: the kept stair is the way out, never dug through
    // nothing falls into the hole, no liquid runs into it
    const above = this.d.blockAt(add(p, 0, 1, 0));
    if (above && FALLS.test(blockId(above.name))) return undefined;
    for (const d of SIDES6) {
      const n = this.d.blockAt(add(p, d.x, d.y, d.z));
      if (n && /(^|_)(water|lava)$/.test(blockId(n.name))) return undefined;
    }
    const slow = b.hardness !== undefined && b.hardness > 3 ? Math.min(20, b.hardness / 3) : 0;
    if (this.outstanding.has(key(p))) return DIG_COST.scaffold + slow;
    if (!this.isBuildCell(p)) return DIG_COST.world + slow;
    // Track B11 (decision 0136): a block of the build that drops nothing is dug only by a bot that is shut in. After two
    // failed walks from one cell (`strict`: the bot is not shut in, it was stuck beside furniture) the way out went
    // through a hedge of the build: 1 azalea leaves gone, and with none left to place it again the build stopped 3 200
    // blocks before its end (`cannot get 1 azalea_leaves`)
    if (NO_DROP.test(blockId(b.name))) return strict ? undefined : DIG_COST.lost + slow;
    return DIG_COST.build + slow;
  }

  /**
   * Track B10 (decision 0135): a block placed at `t` from the column top `top` leaves the column's foot a way out once
   * the column is dug (the bot comes down onto its foot). B9's wayOut was checked for stands on the ground only: from a
   * top the bot could close the cells round its own column's foot, and land in the pocket.
   */
  private baseOut(t: Cell, top: Cell, view: BlockReader = this.d): boolean {
    let base: Cell | undefined;
    for (let j = Math.min(this.index, this.plan.steps.length - 1); j >= 0; j--) {
      const s = this.plan.steps[j]!;
      if (s.op === 'pillar' && s.base.x === top.x && s.base.z === top.z) {
        base = s.base;
        break;
      }
    }
    if (!base) return true;
    const b = base;
    const air: BlockLike = { name: 'air', boxes: [] };
    const v: BlockReader = { blockAt: (p) => (p.x === b.x && p.z === b.z && p.y >= b.y && p.y < top.y ? air : view.blockAt(p)) };
    return wayOut(v, b, t, this.wayFoot());
  }

  /** Track B10: a cell of the build: this plan's targets, or (a job) any section's. */
  private isBuildCell(p: Cell): boolean {
    return this.targets.has(key(p)) || (this.d.avoid?.(p) ?? false);
  }

  /**
   * Track B10 (decision 0135): dig a way out of the pocket at `f` (sim.ts digWayOut: the cheapest walk out of the build's
   * footprint through cells it may dig, the scaffold first, then the world's blocks, the build's own last), walking along
   * it as the digs need. A cell of the build dug is placed again: this plan's before the run ends (`undone`), another
   * section's by the job (`cellUndone`). True when it dug its way.
   */
  private async getOut(f: Cell, strict: boolean, why: string, epoch: number, goals?: readonly Cell[], own = false): Promise<boolean> {
    if (this.outTries >= OUT_TRIES) {
      this.log.warn(`build: shut in at ${fmtCell(f)} (${why}): dug out ${OUT_TRIES} times already, not again`);
      return false;
    }
    // (Track B40 `goals`: the pit's way only, up to where those stands are; Track RF56 `own`: the pit's way only, out of
    // a pit the plan dug at its end: outOfOwnPit)
    let way = goals || own ? undefined : digWayOut(this.d, f, this.wayFoot(), (p, b) => this.digCost(p, b, strict), { strict });
    // Track B40 (decision 0171 addendum 2): a walk gets out of the build's footprint but no walk got where it went: in a
    // pit (a bridge's pillar built from the floor of a dry gap 3 deep; the floor of a pit it dug) the bot cuts steps
    // up its side (sim.ts pitWayOut) and walks once more
    let pit = false;
    if (strict && (!way || way.digs.length === 0)) {
      // (on a first walk that failed, `goals`: no block of the build's is dug for it, only the world's and scaffold)
      const up = pitWayOut(this.d, f, (p, b) => ((goals || own) && this.isBuildCell(p) ? undefined : this.digCost(p, b, strict)), goals);
      // Track B41: a column of scaffold up its wall when no steps can be cut (its sides may not be dug, or it is too
      // deep), or when the steps dig more than twice the column's blocks (each placed and dug: a stair that tunnels
      // round under a side it may not dig, 29 digs out of a pit 4 deep in sand)
      const col = pitColumn(this.d, f, goals);
      // Track RF34: in a narrow shaft (a floor 2 x 2 at most) the column first, as the pillar or the ladders in one 1
      // wide: steps cut up the side of a shaft dig far more than its own blocks, and may find a cave before the rim
      const narrow = !!col && narrowPit(this.d, f);
      // (Track RF56 `own`: the column first, when its blocks are carried: it digs nothing of the ground round the pit and
      // leaves nothing, where steps would cut into it; the build's site may lie in the owner's base)
      if (col && (narrow || own || !up || up.digs.length > 2 * col.blocks.length)) {
        if (this.scaffoldItems().reduce((a, k) => a + this.d.inventory.count(k), 0) >= col.blocks.length || !up) return this.climbPit(col, f, why, epoch, up?.digs.length);
      }
      // Track B43: a shaft 1 wide, where no column of two cells fits: a pillar up it, or ladders up its wall (Track
      // RF34: before any steps when what is carried climbs it; B43 tried it only when no steps were found)
      if (!col) {
        const sh = shaftOut(this.d, f, goals);
        if (sh && (!up || this.shaftReady(sh))) return this.climbShaft(sh, f, why, epoch);
      }
      if (up) {
        way = up;
        pit = true;
        this.stats.pitOuts = (this.stats.pitOuts ?? 0) + 1;
      }
    }
    if (!way) {
      if (!goals) this.log.warn(`build: shut in at ${fmtCell(f)} (${why}): no way out digging at most ${DIG_MAX} blocks`);
      return false;
    }
    if (way.digs.length === 0) return false; // a walk gets out: not the blocks round it
    this.outTries++;
    this.reached = undefined; // (Track B11: the reach proof's set is of the world before these digs)
    const mine = way.digs.filter((p) => this.isBuildCell(p)).length;
    this.log.info(`build: ${pit ? 'in a pit' : 'shut in'} at ${fmtCell(f)} (${why}): digging ${way.digs.length} block${way.digs.length === 1 ? '' : 's'} ${pit ? 'to cut steps up its side' : 'to get out'} (${way.digs.map((p) => `${fmtCell(p)} ${this.d.blockAt(p)?.name ?? '?'}`).join(', ')})${mine ? `, ${mine} of the build's (placed again later)` : ''}`);
    let dug = 0;
    let from = f;
    for (const st of way.steps) {
      for (const p of st.digs) {
        if (epoch !== this.epoch) return dug > 0;
        const b = this.d.blockAt(p);
        if (!b || b.boxes.length === 0) continue;
        const me = this.feet();
        if (!me || !canDigFrom(me, p)) {
          // the dig is from the cell before it on the way
          const r = await this.d.goto({ type: 'block', p: from }, { timeoutTicks: GOTO_TICKS / 4, allowBreak: false, allowPlace: false, digWay: false });
          if (epoch !== this.epoch || !r.ok) return dug > 0;
        }
        const build = this.isBuildCell(p);
        const r = await this.d.dig(p);
        if (epoch !== this.epoch) return dug > 0;
        await this.d.waitTicks(1);
        const now = this.d.blockAt(p);
        if (!r.ok && r.reason !== 'no_block') {
          this.log.warn(`build: digging out at ${fmtCell(p)}: ${r.reason}`);
          return dug > 0;
        }
        if (now && now.boxes.length > 0) return dug > 0;
        dug++;
        this.digsSinceCollect++;
        if (this.outstanding.has(key(p))) {
          this.stats.scaffoldsRemoved++;
          this.lent = Math.max(0, this.lent - 1);
          this.out(p, false);
        } else if (build) this.undo(p);
      }
      from = st.to;
    }
    this.stats.escapes = (this.stats.escapes ?? 0) + 1;
    // Track B11: the drops along the whole way (a pickup of 4 round the end left the first digs' blocks lying, and a
    // build block dug that is not picked up is gone: the house's smooth_quartz short at the end)
    await this.collectNow(outRadius(this.feet(), way.digs), 160);
    return dug > 0;
  }

  /**
   * Track B41 (decision 0171 addendum 4): out of a pit no steps can be cut out of (its sides may not be dug: sand over
   * them, a player's blocks; or deeper than PIT_RISE), or whose steps dig more than twice the column's blocks (`stair`:
   * their digs), by a column of scaffold in two cells against its wall (sim.ts
   * pitColumn): a block beside the feet at their level, a step up onto it, the block the bot came from dug from there,
   * and on until the rim is a step up beside it; the last block is dug from the rim. Never more than two blocks out and
   * none left (their drops fall into the pit: a block a level is used up). True when the bot stands on the rim.
   */
  private async climbPit(col: PitColumn, f: Cell, why: string, epoch: number, stair?: number): Promise<boolean> {
    const n = col.blocks.length;
    const carried = this.scaffoldItems().reduce((a, k) => a + this.d.inventory.count(k), 0);
    if (carried < n) {
      this.log.warn(`build: in a pit at ${fmtCell(f)} (${why}): no steps can be cut up its side, and the ${n} scaffold block${n === 1 ? '' : 's'} up its wall are more than the ${carried} carried`);
      return false;
    }
    this.outTries++;
    this.reached = undefined; // (Track B11: the reach proof's set is of the world before)
    this.stats.pitColumns = (this.stats.pitColumns ?? 0) + 1;
    this.log.info(`build: in a pit at ${fmtCell(f)} (${why}): ${stair ? `steps up its side would dig ${stair} blocks` : 'no steps can be cut up its side'}: climbing out on ${n} scaffold block${n === 1 ? '' : 's'} against its wall from ${fmtCell(col.a)}, each dug from the next one up`);
    const opts = { timeoutTicks: GOTO_TICKS / 4, allowBreak: false, allowPlace: false, digWay: false };
    const failed = (what: string): false => {
      this.log.warn(`build: climbing out of the pit at ${fmtCell(f)}: ${what}`);
      return false;
    };
    const g = this.feet();
    if (!g || key(g) !== key(col.a)) {
      const r = await this.d.goto({ type: 'block', p: col.a }, opts);
      if (epoch !== this.epoch) return false;
      if (!r.ok) return failed(`the walk to ${fmtCell(col.a)} failed (${r.reason ?? '?'})`);
    }
    if (n >= STEP_DROP) await this.d.bucketUp?.(); // (Track B22: the fall guard's clutch for a fall off the column)
    let prev: Cell | undefined;
    for (const b of col.blocks) {
      if (epoch !== this.epoch) return false;
      const items = this.scaffoldItems().filter((k) => this.d.inventory.count(k) > 0);
      if (!items.length) return failed('out of scaffold blocks');
      const r = await this.d.place(b, { item: items.slice(0, 1), sneak: true });
      if (r.ok) this.bookScaffold(b); // (Track RF56: before a stop is heeded)
      if (epoch !== this.epoch) return false;
      if (!r.ok) return failed(`the block at ${fmtCell(b)}: ${r.reason ?? '?'}`);
      const up = await this.d.goto({ type: 'block', p: add(b, 0, 1, 0) }, opts);
      if (epoch !== this.epoch) return false;
      if (!up.ok) return failed(`the step onto ${fmtCell(b)}: ${up.reason ?? '?'}`);
      if (prev) await this.digOwn(prev, epoch);
      prev = b;
    }
    const r = await this.d.goto({ type: 'block', p: col.rim }, opts);
    if (epoch !== this.epoch) return false;
    if (!r.ok) return failed(`the step onto the rim at ${fmtCell(col.rim)}: ${r.reason ?? '?'}`);
    if (prev) await this.digOwn(prev, epoch);
    this.stats.escapes = (this.stats.escapes ?? 0) + 1;
    return true;
  }

  /**
   * Track B43 (decision 0171 addendum 7): out of a shaft 1 wide (sim.ts shaftOut), where neither steps (deeper than
   * PIT_RISE) nor a column of two cells (pitColumn) get the bot out. A pillar of throwaway blocks when the shaft is open
   * over its jumps and enough are carried; else ladders up a wall that carries them the whole way, carried or crafted
   * (RunnerDeps.craft: from sticks). Neither is taken back: a body in a cell 1 wide stands only on the block under it,
   * and what is dug under the body falls to the shaft's floor, out of reach; they are left in the shaft and said
   * (stats.shaftLeft). True when the bot stands on the rim.
   */
  /** Track RF34: what is carried climbs the shaft (climbShaft): the pillar's blocks, or its ladders (carried, or sticks for them). */
  private shaftReady(sh: ShaftOut): boolean {
    const blocks = this.scaffoldItems().reduce((a, k) => a + this.d.inventory.count(k), 0);
    if (sh.open && blocks >= sh.levels) return true;
    const lad = sh.ladder;
    if (!lad || !this.d.walkMove) return false;
    const short = lad.cells.length - this.d.inventory.count(LADDER);
    // (a craft of 3 ladders takes 7 sticks)
    return short <= 0 || (!!this.d.craft && this.d.inventory.count('stick') >= 7 * Math.ceil(short / 3));
  }

  private async climbShaft(sh: ShaftOut, f: Cell, why: string, epoch: number): Promise<boolean> {
    const blocks = this.scaffoldItems().reduce((a, k) => a + this.d.inventory.count(k), 0);
    if (sh.open && blocks >= sh.levels) return this.pillarShaft(sh, f, why, epoch);
    const lad = sh.ladder;
    let ladders = this.d.inventory.count(LADDER);
    if (lad && this.d.walkMove && ladders < lad.cells.length && this.d.craft) {
      const want = lad.cells.length - ladders;
      const made = await this.d.craft(LADDER, want, () => epoch !== this.epoch);
      if (epoch !== this.epoch) return false;
      ladders = this.d.inventory.count(LADDER);
      this.log.info(`build: in a shaft 1 wide at ${fmtCell(f)}: crafting ${want} ladder${want === 1 ? '' : 's'} to climb it: ${made} made`);
    }
    if (lad && this.d.walkMove && ladders >= lad.cells.length) return this.ladderShaft(sh, lad, f, why, epoch);
    const parts = [sh.open ? `the ${plural(sh.levels, 'throwaway block')} a pillar up it needs are more than the ${blocks} carried` : 'it is shut over the pillar\'s jumps'];
    if (lad) parts.push(`the ${plural(lad.cells.length, 'ladder')} up its wall are more than the ${ladders} carried`);
    else parts.push('no wall of it carries ladders up to the rim');
    this.log.warn(`build: in a shaft 1 wide at ${fmtCell(f)} (${why}): ${parts.join(', and ')}`);
    return false;
  }

  /** Track B43: a pillar up a shaft 1 wide (climbShaft): a block under the feet a level, then the step onto the rim. */
  private async pillarShaft(sh: ShaftOut, f: Cell, why: string, epoch: number): Promise<boolean> {
    this.outTries++;
    this.reached = undefined;
    this.stats.shaftPillars = (this.stats.shaftPillars ?? 0) + 1;
    this.log.info(`build: in a shaft 1 wide at ${fmtCell(f)} (${why}): pillaring up ${plural(sh.levels, 'throwaway block')} to the rim at ${fmtCell(sh.rim)}; they stay in the shaft (none can be taken back from a cell 1 wide)`);
    const failed = (what: string): false => {
      this.log.warn(`build: climbing out of the shaft at ${fmtCell(f)}: ${what}`);
      return false;
    };
    if (sh.levels >= STEP_DROP) await this.d.bucketUp?.(); // (Track B22: the fall guard's clutch)
    if (epoch !== this.epoch) return false;
    const top = sh.rim.y - 1;
    for (let guard = 0; guard < sh.levels + 4; guard++) {
      const g = this.feet();
      if (!g) return failed('no position');
      if (g.y >= top) break;
      if (g.x !== f.x || g.z !== f.z) return failed(`off the shaft at ${fmtCell(g)}`);
      const items = this.scaffoldItems().filter((k) => this.d.inventory.count(k) > 0).slice(0, 1);
      if (!items.length) return failed('out of throwaway blocks');
      let r = await this.d.place(g, { item: items });
      if (epoch !== this.epoch) return false;
      if (!r.ok && (r.reason === 'in_body' || r.reason === 'no_headroom') && this.d.centre) {
        await this.d.centre(g);
        if (epoch !== this.epoch) return false;
        r = await this.d.place(g, { item: items });
        if (epoch !== this.epoch) return false;
      }
      if (!r.ok) return failed(`the block at ${fmtCell(g)}: ${r.reason ?? '?'}`);
      this.stats.shaftLeft = (this.stats.shaftLeft ?? 0) + 1;
      for (let i = 0; i < 20 && !this.d.onGround(); i++) await this.d.waitTicks(1);
    }
    return this.ontoRim(sh, f, epoch, failed);
  }

  /**
   * Track B43: ladders up a shaft 1 wide (climbShaft), on the wall under the rim: the body against the far side first
   * (a ladder's plate and a body in the middle of its cell meet: the server refuses the click), the feet's and the
   * head's own cells, then the cells over the head within reach; it climbs (the jump held) to a rung under the last one,
   * holds it sneaking, puts up the next, and on to the top, then steps onto the rim.
   */
  private async ladderShaft(sh: ShaftOut, lad: NonNullable<ShaftOut['ladder']>, f: Cell, why: string, epoch: number): Promise<boolean> {
    const mv = this.d.walkMove!;
    this.outTries++;
    this.reached = undefined;
    this.stats.shaftLadders = (this.stats.shaftLadders ?? 0) + 1;
    this.log.info(`build: in a shaft 1 wide at ${fmtCell(f)} (${why}): ${plural(lad.cells.length, 'ladder')} up its wall to the rim at ${fmtCell(sh.rim)}; they stay in the shaft`);
    const failed = (what: string): false => {
      this.log.warn(`build: climbing out of the shaft at ${fmtCell(f)}: ${what}`);
      return false;
    };
    const s = lad.side;
    const face = s.x === 1 ? 'west' : s.x === -1 ? 'east' : s.z === 1 ? 'north' : 'south';
    // the plate on the wall's side of the cell (the registry's ladder box, LADDER_PLATE thick)
    const box = [s.x === 1 ? [1 - LADDER_PLATE, 0, 0, 1, 1, 1] : s.x === -1 ? [0, 0, 0, LADDER_PLATE, 1, 1] : s.z === 1 ? [0, 0, 1 - LADDER_PLATE, 1, 1, 1] : [0, 0, 0, 1, 1, LADDER_PLATE]];
    const yawOf = (dx: number, dz: number): number => (Math.atan2(-dx, dz) * 180) / Math.PI;
    const feetY = (): number | undefined => {
      const p = this.d.position();
      return p && Math.floor(p.x) === f.x && Math.floor(p.z) === f.z ? p.y : undefined;
    };
    if (lad.cells.length >= STEP_DROP) await this.d.bucketUp?.();
    if (epoch !== this.epoch) return false;
    let next = 0; // the next ladder of `lad.cells` (bottom up)
    const putUp = async (): Promise<true | string> => {
      const y = feetY();
      if (y === undefined) return 'off the shaft';
      while (next < lad.cells.length && lad.cells[next]!.y <= Math.floor(y + 1e-3) + LADDER_AHEAD) {
        const c = lad.cells[next]!;
        if (!climber(this.d.blockAt(c))) {
          const r = await this.d.place(c, { item: [LADDER], face, box });
          if (epoch !== this.epoch) return 'interrupted';
          if (!r.ok) return `the ladder at ${fmtCell(c)}: ${r.reason ?? '?'}`;
          this.stats.shaftLeft = (this.stats.shaftLeft ?? 0) + 1;
        }
        next++;
      }
      return true;
    };
    try {
      // off the ladder's wall: the body against the far side of the cell
      mv.move({ yaw: yawOf(-s.x, -s.z), pitch: 0, forward: 1, strafe: 0, sneak: true, sprint: false, jump: false });
      await mv.waitTicks(LADDER_PUSH_TICKS);
      holdEdge(mv);
      if (epoch !== this.epoch) return false;
      for (let round = 0; round < lad.cells.length + 4; round++) {
        const put = await putUp();
        if (put !== true) return put === 'interrupted' ? false : failed(put);
        if (next >= lad.cells.length) break;
        // up to the rung under the last one put up, held there sneaking
        const want = lad.cells[next - 1]!.y - 1;
        for (let i = 0; i < LADDER_CLIMB_TICKS && (feetY() ?? -Infinity) < want; i++) {
          mv.move({ forward: 0, strafe: 0, sneak: false, sprint: false, jump: true });
          await mv.waitTicks(1);
          if (epoch !== this.epoch) return false;
        }
        holdEdge(mv);
        await mv.waitTicks(2);
        if (epoch !== this.epoch) return false;
        if ((feetY() ?? -Infinity) < want - 1) return failed(`the climb stopped at y ${(feetY() ?? NaN).toFixed(1)} under ${want}`);
      }
      // the top: the jump held and the body pushed onto the rim over the wall. Track RF34: the jump only until the feet
      // are over the rim's floor, then sneaking (no walk off an edge) and no push once the body is RIM_IN into the rim's
      // cell: on the Realm the jump and the push held until the body stood on the rim carried it 7.5 blocks past it in
      // the air (jump after jump), and it walked 11 back
      for (let i = 0; i < LADDER_CLIMB_TICKS; i++) {
        const p = this.d.position();
        const inRim = !!p && Math.floor(p.x) === sh.rim.x && Math.floor(p.z) === sh.rim.z;
        if (p && inRim && Math.floor(p.y + 1e-3) >= sh.rim.y && this.d.onGround()) break;
        const over = !!p && p.y >= sh.rim.y - 1e-3;
        const into = p ? (s.x === 1 ? p.x - sh.rim.x : s.x === -1 ? sh.rim.x + 1 - p.x : s.z === 1 ? p.z - sh.rim.z : sh.rim.z + 1 - p.z) : 0;
        const push = !(over && inRim && into >= RIM_IN);
        mv.move({ yaw: yawOf(s.x, s.z), pitch: 0, forward: push ? 1 : 0, strafe: 0, sneak: over, sprint: false, jump: !over });
        await mv.waitTicks(1);
        if (epoch !== this.epoch) return false;
      }
    } finally {
      mv.move({ forward: 0, strafe: 0, sneak: false, sprint: false, jump: false });
    }
    return this.ontoRim(sh, f, epoch, failed);
  }

  /** Track B43: from the top of a shaft's climb onto its rim (a walk, unless the body stands there). */
  private async ontoRim(sh: ShaftOut, f: Cell, epoch: number, failed: (what: string) => false): Promise<boolean> {
    const g = this.feet();
    if (!g || key(g) !== key(sh.rim) || !this.d.onGround()) {
      const r = await this.d.goto({ type: 'block', p: sh.rim }, { timeoutTicks: GOTO_TICKS / 4, allowBreak: false, allowPlace: false, digWay: false });
      if (epoch !== this.epoch) return false;
      if (!r.ok) return failed(`the step onto the rim at ${fmtCell(sh.rim)}: ${r.reason ?? '?'}`);
    }
    this.stats.escapes = (this.stats.escapes ?? 0) + 1;
    this.log.info(`build: out of the shaft at ${fmtCell(f)} on the rim at ${fmtCell(sh.rim)}`);
    return true;
  }

  /** Track B41: a scaffold block of this runner's dug from where the body stands (booked dug); a dig that fails leaves it booked out. */
  private async digOwn(p: Cell, epoch: number): Promise<boolean> {
    const no = this.scaffoldRefusal(p); // (Track RF33)
    if (no) {
      this.log.warn(`build: the scaffold block at ${fmtCell(p)} not dug: ${no}`);
      return false;
    }
    const r = await this.d.dig(p);
    if (epoch !== this.epoch) return false;
    await this.d.waitTicks(1);
    const now = this.d.blockAt(p);
    if ((!r.ok && r.reason !== 'no_block') || (now && now.boxes.length > 0)) {
      this.log.warn(`build: the scaffold block at ${fmtCell(p)} not dug (${r.ok ? `still ${now?.name ?? '?'}` : r.reason}): left for the end`);
      return false;
    }
    this.stats.scaffoldsRemoved++;
    this.lent = Math.max(0, this.lent - 1);
    this.out(p, false);
    this.digsSinceCollect++;
    return true;
  }

  /** Track B10: a cell of the build dug to get out: placed again (this plan's before the run ends; the job's later). */
  private undo(p: Cell): void {
    const k = key(p);
    this.stats.undone = (this.stats.undone ?? 0) + 1;
    const j = this.stepAt.get(k);
    const s = j !== undefined ? this.plan.steps[j] : undefined;
    if (j !== undefined && s?.op === 'place' && this.placedOk.has(j)) {
      this.placedOk.delete(j);
      this.undone.set(k, { step: s, j });
      this.pending.add(k);
      this.stats.placed--;
    } else if (j === undefined && !this.d.cellUndone) {
      // a block the plan found there already: placed again here when it is a plain one (a job places any in [again])
      const b = this.blockOfSpec(p);
      if (b && !Object.keys(b.states ?? {}).length) {
        this.undone.set(k, { step: { op: 'place', pos: p, name: b.name, item: itemFor(b.name) } });
        this.pending.add(k);
      } else this.stats.skipped.push({ pos: p, reason: 'place: dug to get out, not placed again: its states are not planned here' });
    }
    this.d.cellUndone?.(p);
  }

  /** Track B10: the build's block at `p` (its spec), if any. */
  private blockOfSpec(p: Cell): { name: string; states?: Readonly<Record<string, unknown>> } | undefined {
    if (!this.specAt) {
      this.specAt = new Map();
      for (const b of this.plan.spec.places) this.specAt.set(key(b.pos), { name: b.name, ...(b.states ? { states: b.states } : {}) });
    }
    return this.specAt.get(key(p));
  }

  /** Track B10: the cells of this plan dug to get out, placed again (any stand, the way-out rule as ever). */
  private async placeUndone(epoch: number): Promise<void> {
    for (const [k, { step: s, j }] of [...this.undone]) {
      if (epoch !== this.epoch) return;
      let r: true | string = 'not tried';
      // (a block that dropped nothing, or something else, is not carried any more: the job's sweep fetches it)
      if (usable(this.d.inventory, s.item, this.reserve()) < 1 && (this.d.supply?.carried(s.item) ?? 0) <= 0) r = `no ${s.item} left`;
      else for (let attempt = 0; attempt < STEP_ATTEMPTS && r !== true; attempt++) {
        this.attempt = attempt;
        r = await this.exec({ ...s, stand: undefined, top: undefined }, epoch);
        if (epoch !== this.epoch) return;
        if (r !== true && (r.startsWith('restock:') || r.startsWith('fatal:'))) break;
      }
      this.undone.delete(k);
      for (const c of cellsOf(s)) this.pending.delete(key(c));
      if (r === true) {
        if (j !== undefined) {
          this.stats.placed++;
          this.placedOk.add(j);
        }
        for (const c of cellsOf(s)) this.d.cellDone?.(c);
        this.log.info(`build: ${fmtCell(s.pos)} dug to get out: placed again`);
      } else {
        this.stats.skipped.push({ pos: s.pos, reason: `place: dug to get out, not placed again: ${r}` });
        this.log.warn(`build: ${fmtCell(s.pos)} dug to get out, not placed again: ${r}`);
      }
    }
  }

  // ---- steps

  private async exec(step: Step, epoch: number): Promise<true | string> {
    if (this.rebuild) {
      const r = await this.digColumn(this.rebuild, epoch);
      if (r !== true) return r;
      this.rebuild = undefined;
    }
    // Track B28 (decision 0169): a step that is no walkway step starts off the walkway (on the ground, as before)
    if (this.plan.walkways && !(step.op === 'place' && step.walkway) && this.onWalkway()) {
      const off = await this.offWalkway(epoch, `the next step (${step.op})`);
      if (epoch !== this.epoch) return 'interrupted';
      if (off !== true) return `wait:${off}`;
    }
    switch (step.op) {
      case 'place':
        if (step.pl?.water) return this.waterStep(step.pos, step.pl, step.stand, step.top, epoch, step.self === true); // Track B14
        if (step.pl && !plainPlacement(step.pl)) return this.placeStateful(step.pos, step.pl, step.stand, step.top, epoch, step.over, step.far === true);
        return this.placeStep(step.pos, step.name, step.item, step.stand, step.top, epoch, false, step.over, step.far === true, step.walkway === true);
      case 'scaffold':
        return this.placeStep(step.pos, undefined, undefined, step.stand, step.top, epoch, true);
      case 'pillar':
      case 'descend':
        this.clickKind = 'pillar';
        try {
          return step.op === 'pillar' ? await this.pillar(step.base, step.height, epoch) : await this.descend(step.base, step.height, epoch, step.keep ?? 0, step.land, step.stay === true);
        } finally {
          this.clickKind = 'place';
        }
      case 'unscaffold': {
        // (Track RF33: only its own scaffold block; anything else there is left and the cell no longer booked)
        const no = this.scaffoldRefusal(step.pos);
        if (no) {
          this.log.warn(`build: the scaffold cell ${fmtCell(step.pos)} not dug: ${no}`);
          if (!this.awayFrom()) this.out(step.pos, false);
          return this.awayFrom() ? no : true;
        }
        return this.digStep(step.pos, step.stand, epoch, step.top); // Track B7: from a column top too
      }
      case 'dig':
        if (step.stair && step.stand) return this.stairDig(step.pos, step.stand, epoch);
        return this.digStep(step.pos, step.stand, epoch, step.top, step.way === true);
      case 'replace': {
        const b = this.d.blockAt(step.pos);
        if (b && blockId(b.name) === step.from) {
          const r = await this.digStep(step.pos, step.stand, epoch, step.top);
          if (r !== true) return r;
        }
        return this.placeStep(step.pos, step.to, step.item, step.stand, step.top, epoch, false);
      }
    }
  }

  /** The keeper's reserve less the scaffold blocks out in the world (they come back). */
  private reserve(): ReserveOptions {
    const r = this.d.reserve();
    return { ...r, throwawayMin: Math.max(0, r.throwawayMin - this.lent) };
  }

  /**
   * Throwaway kinds for scaffolding: those a carried tool (or the hand) harvests first (Track B3: cobblestone dug by
   * hand takes 10 s a block and drops nothing, dirt 0.75 s), then those the rest of the build does not use (`all`:
   * carried or not).
   */
  private scaffoldItems(all = false): string[] {
    const used = new Set<string>();
    for (let j = this.index; j < this.plan.steps.length; j++) {
      const s = this.plan.steps[j]!;
      if (s.op === 'place' || s.op === 'replace') for (const [item] of usedBy(s)) used.add(item);
    }
    const kinds = this.d.reserve().throwaway ?? THROWAWAY_BLOCKS;
    // Track B27: a kind the running column's own cells still place comes after the other harvested kinds: on the
    // Realm's valley art the pillar took the cobblestone (the first kind of a tie: both kinds were the art's) and the
    // column's cobblestone cell on its top waited `out of cobblestone on the column`, was climbed again 4 times with the
    // dirt still carried, and skipped (with every cell over it)
    const hold = this.columnHold();
    // Track B29 (decision 0167 addendum 4): a kind the rest of the build places counts as used, and of the kinds tied
    // the one with the largest surplus comes first; a kind whose carried and home blocks do not cover the build's need
    // and the scaffold's use (a surplus under 0) is no scaffold at all. A kind with a surplus that the running column's
    // cells place ranks after the others only while what is carried of it is fewer than those cells and the column's
    // blocks (B27's top cell). On the live map art a pillar went up as 15 dirt (dirt 222 on the art's bill, 9 carried,
    // 244 at home; cobblestone, the column's own kind, 5 454 at home beyond its bill) and every round after it was `out
    // of dirt`
    const sur = (k: string): number | undefined => this.d.scaffoldSurplus?.(k);
    let height = 0; // (the running column's: its pillar step)
    if (hold)
      for (let j = Math.min(this.index, this.plan.steps.length - 1); j >= 0; j--) {
        const s = this.plan.steps[j]!;
        if (s.op === 'pillar') {
          height = s.height;
          break;
        }
      }
    const tight = (k: string): boolean => sur(k) === undefined || this.d.inventory.count(k) < (hold?.get(k) ?? 0) + height;
    const held = (k: string): number => ((hold?.get(k) ?? 0) > 0 && tight(k) ? HELD_RANK : 0);
    const carried = (k: string): boolean => this.d.inventory.count(k) > 0;
    // Track B33 (decision 0167 addendum 5): a kind the build places anywhere (this plan's cells done before too, the
    // job's other sections, its repairs) comes after a kind it never places, when neither is used from here on. On the
    // Realm a resumed box of cobblestone and oak planks pillared on cobblestone with 62 dirt carried: its last cobblestone
    // cell was placed, so both kinds tied and the first listed won
    const own = (k: string): number => (this.ownKinds().has(k) ? OWN_RANK : 0);
    const rank = (k: string): number => (this.harvested(k) ? 0 : UNHARVESTED_RANK) + (used.has(k) || (carried(k) && sur(k) !== undefined) ? 1 : own(k)) + held(k);
    // (of the kinds tied the larger surplus first: carried, one the build does not place; not carried (`all`: the kind a
    // round is asked for), one with a surplus known before one that may be nowhere)
    const more = (k: string): number => sur(k) ?? (carried(k) ? Infinity : -1);
    return [...kinds]
      .filter((k) => (all || this.d.inventory.count(k) > 0) && !((sur(k) ?? 0) < 0))
      .sort((a, b) => rank(a) - rank(b) || (more(a) === more(b) ? 0 : more(b) > more(a) ? 1 : -1));
  }

  /** Track B33: the throwaway kinds the build places anywhere (scaffoldItems: after the ones it never places). */
  private owned: Set<string> | undefined;

  private ownKinds(): Set<string> {
    if (this.owned) return this.owned;
    const throwaway = new Set(this.d.reserve().throwaway ?? THROWAWAY_BLOCKS);
    const out = new Set<string>();
    for (const k of [...Object.keys(this.plan.materials), ...(this.d.buildItems?.() ?? [])]) if (throwaway.has(k)) out.add(k);
    for (const b of this.plan.spec.places) {
      const k = blockId(b.name);
      if (throwaway.has(k)) out.add(k);
    }
    this.owned = out;
    return out;
  }

  /**
   * Track B27: of each throwaway kind, what the running column's own place steps still use (from the step at `index` to
   * its descend), while the bot climbs or stands on a column; undefined outside one.
   */
  private columnHold(): Map<string, number> | undefined {
    let p0 = -1;
    for (let j = Math.min(this.index, this.plan.steps.length - 1); j >= 0; j--) {
      const op = this.plan.steps[j]!.op;
      if (op === 'descend') return undefined;
      if (op === 'pillar') {
        p0 = j;
        break;
      }
    }
    if (p0 < 0) return undefined;
    let end = p0 + 1;
    while (end < this.plan.steps.length && this.plan.steps[end]!.op !== 'descend') end++;
    const from = Math.max(this.index, p0 + 1);
    const out = new Map<string, number>();
    for (const k of this.d.reserve().throwaway ?? THROWAWAY_BLOCKS) {
      const n = this.needOf(k, from, end);
      if (n > 0) out.set(k, n);
    }
    return out.size ? out : undefined;
  }

  /** Track B3: the hand or a carried tool harvests block `k` (it drops when dug). */
  private harvested(k: string): boolean {
    if (this.keptDig && this.d.keptTool?.(k)) return true; // Track B21: the tool kept for mending digs them
    if (this.d.harvests) return this.d.harvests(k);
    const m = blockMining(k);
    return !m || canHarvest(m, null) || SCAFFOLD_TOOLS.some((t) => this.d.inventory.count(t) > 0 && canHarvest(m, toolOf(t)));
  }

  private async placeStep(t: Cell, name: string | undefined, item: string | undefined, prefer: Cell | undefined, top: Cell | undefined, epoch: number, scaffold: boolean, over = false, far = false, walkway = false): Promise<true | string> {
    const here = this.d.blockAt(t);
    if (!here) return 'unloaded';
    if (name && blockId(here.name) === name) return true;
    // (Track B19, decision 0148: into water or lava too, a source or flowing: sim.ts placeInto)
    if (!placeInto(here)) return scaffold && here.boxes.length > 0 ? true : `occupied (${here.name})`;
    let items: string[];
    if (scaffold) {
      items = this.scaffoldItems().slice(0, 1); // one kind: the PlaceSkill would keep the held block of any listed kind
      if (items.length === 0 && !top) {
        await this.topUpScaffold(this.plan.steps.slice(this.index).filter((s) => s.op === 'scaffold').length, epoch); // Track BJ
        if (epoch !== this.epoch) return 'interrupted';
        items = this.scaffoldItems().slice(0, 1);
      }
      if (items.length === 0 && !top) {
        items = await this.dropsIn(epoch); // Track B3
        if (epoch !== this.epoch) return 'interrupted';
      }
      if (items.length === 0 && !top) {
        const r = this.askRestock(this.scaffoldItems(true).slice(0, 1)); // Track B3
        if (r) return r;
      }
      // Track B3: on a column top the bot never walks off to fetch: the cell waits for the sweep, as a missing block does
      if (items.length === 0) return top ? 'no throwaway block left on the column top' : 'fatal:out of throwaway blocks for scaffolding';
      const rt = top ? undefined : this.toolRestock(items[0]!);
      if (rt) return rt;
    } else {
      const it = item ?? name!;
      // (Track B28: up on a walkway the bot never walks off to fetch: the cell waits, as on a column top)
      const has = await this.haveItem(it, top ?? (walkway && this.onWalkway() ? this.feet() : undefined), epoch);
      if (has !== true) return has;
      items = [it];
    }
    if (top) {
      if (!this.atTop(top)) return 'not on the scaffold column';
      // Track B10: nor from a column top whose foot the block shuts in (the bot comes down there)
      if (!this.baseOut(t, top)) return 'it would shut in the foot of the column';
    } else {
      // Track B28 (decision 0169): a walkway step: on a stand up on the build, walked to along it (no walk along the build
      // gets to one: the plain stand search, off the walkway first)
      const w = walkway && this.plan.walkways ? await this.walkwayTo((f) => canPlaceFrom(this.d, f, t), epoch) : 'none';
      if (epoch !== this.epoch) return 'interrupted';
      if (w !== true && w !== 'none') return w;
      if (w !== true) {
        // Track B9: never from a stand the block shuts in (sim.ts wayOut)
        // Track B11 (decision 0136): a step planned from a stand in cells the build fills in a later layer (plan.ts `over`:
        // they are air until then) stands there too
        const ok = (f: Cell): boolean => (far ? canPlaceFar(this.d, f, t) : canPlaceFrom(this.d, f, t));
        const out = (f: Cell): boolean => wayOut(this.d, f, t, this.wayFoot());
        const s = await this.standFor(t, ok, prefer, epoch, out, this.rulesFor(t, over));
        if (s !== true) return s;
        // Track B40: the body off its cell's middle reaches into t: a step aside first (never three clicks into the body)
        const a = await this.bodyAside(t, ok, prefer, epoch, out, this.rulesFor(t, over));
        if (a !== true) return a;
      }
    }
    if (!scaffold && name && this.attempt === 0 && !far) {
      // Track B3: this block and the next ones the stand reaches, clicked without waiting between them
      const placed = await this.burstFrom(t, name, items[0]!, top, epoch);
      if (epoch !== this.epoch) return 'interrupted';
      if (placed) return true;
    }
    // (Track B14: a block a plain click would open or use is clicked with the sneak key held, when no other face is there)
    const r = await this.d.place(t, { item: items, sneak: true });
    if (epoch !== this.epoch) return 'interrupted';
    if (!r.ok) return `place: ${r.reason}`;
    await this.d.waitTicks(1);
    const now = this.d.blockAt(t);
    if (!now || now.boxes.length === 0 || (name && blockId(now.name) !== name)) return `placed ${now?.name ?? '?'}, not ${name ?? 'a block'}`;
    return true;
  }

  /**
   * Track B40: the body stands off its cell's middle (a walk ends up to 0.3 off it) and reaches into `t` (or one of
   * `also`, a block's second cells), which the server refuses (`in_body`): on bds-build a ground-floor cell beside the
   * stand was clicked three times from there and skipped. The bot first centres on its own cell when that stand still
   * serves (`ok`), else walks to another stand that does (never the one it is on). True when the body is clear of the cell.
   */
  private async bodyAside(t: Cell, ok: (f: Cell) => boolean, prefer: Cell | undefined, epoch: number, out: (f: Cell) => boolean, rules: StandRules, also: readonly Cell[] = []): Promise<true | string> {
    const cells = [t, ...also];
    const hit = (): boolean => {
      const p = this.d.position();
      return !!p && cells.some((c) => cellInBody(c, p));
    };
    if (!hit()) return true;
    this.stats.asides = (this.stats.asides ?? 0) + 1;
    const f = this.feet();
    if (f && this.d.centre && this.d.onGround() && !cells.some((c) => inBody(f, c, this.d)) && ok(f)) {
      this.log.info(`build: the body reaches into ${fmtCell(t)} from ${fmtCell(f)}: centring first`);
      await this.d.centre(f);
      if (epoch !== this.epoch) return 'interrupted';
      if (!hit()) return true;
    }
    const g = this.feet();
    this.log.info(`build: the body reaches into ${fmtCell(t)}${g ? ` from ${fmtCell(g)}` : ''}: to another stand`);
    const s = await this.standFor(t, (c) => ok(c) && (!g || key(c) !== key(g)), prefer && g && key(prefer) === key(g) ? undefined : prefer, epoch, out, rules);
    if (s !== true) return s;
    return hit() ? 'place: in_body (the body still reaches into the cell)' : true;
  }

  /**
   * Track B3 (decision 0128): the place step at `t` and the plain place steps right after it that the bot reaches from
   * where it stands (the same item, the same column top), clicked several a tick by placeMany: the server takes them
   * (measured: 48 blocks from one stand in 7 ticks at 16 a tick, every one accepted; a block clicked on one placed a
   * tick earlier too when the click names the new block). The steps come next in the plan's order: each then finds
   * its block there (verified like any other); a click the server refused is placed again the usual way. True when
   * the block at t is in.
   */
  private async burstFrom(t: Cell, name: string, item: string, top: Cell | undefined, epoch: number): Promise<boolean> {
    const n = this.d.burst?.() ?? 0;
    if (!this.d.placeMany || n <= 0) return false;
    const feet = this.feet();
    if (!feet) return false;
    const pos = this.d.position();
    // the blocks placed earlier in the burst count as supports
    const coming = new Map<string, BlockLike>();
    const view: BlockReader = { blockAt: (p) => coming.get(key(p)) ?? this.d.blockAt(p) };
    const solid = (nm: string): BlockLike => ({ name: nm, boxes: [[0, 0, 0, 1, 1, 1]] });
    const cells: Cell[] = [];
    let left = Math.min(BURST_MAX, usable(this.d.inventory, item, this.reserve()));
    for (let j = this.index; j < this.plan.steps.length && left > 0; j++) {
      const s = this.plan.steps[j]!;
      if (s.op !== 'place' || s.item !== item || (s.pl && !plainPlacement(s.pl)) || this.finished.has(j)) break;
      if ((s.top ? key(s.top) : '') !== (top ? key(top) : '')) break;
      const here = this.d.blockAt(s.pos);
      if (!here || !placeInto(here) || !canPlaceFrom(view, feet, s.pos) || (top ? !this.baseOut(s.pos, top, view) : !wayOut(view, feet, s.pos, this.wayFoot()))) break;
      // (Track B40: nor a cell the body reaches into, off its cell's middle: its own step steps aside first)
      if (!top && pos && cellInBody(s.pos, pos)) break;
      cells.push(s.pos);
      coming.set(key(s.pos), solid(s.name));
      left--;
    }
    if (cells.length < 2) return false;
    const r = await this.d.placeMany(cells, { item, perTick: n });
    if (epoch !== this.epoch) return false;
    if (r.failed.length) this.log.debug(`build: burst of ${cells.length}: ${r.placed.length} in, ${r.failed.map((f) => `${fmtCell(f.pos)} ${f.reason}`).join(', ')}`);
    await this.d.waitTicks(1);
    const now = this.d.blockAt(t);
    return !!now && now.boxes.length > 0 && blockId(now.name) === name;
  }

  /**
   * Track B3: no throwaway block carried on the ground: the drops of a column just dug may still lie round the bot
   * (they come in a moment after the dig: e2e castle, 20 dug, 1 in after the pickup, 20 a few seconds later), so a
   * pickup, up to DROPS_TICKS for one to come in, and a second pickup first; then the scaffold kinds carried.
   */
  private async dropsIn(epoch: number): Promise<string[]> {
    await this.d.collect(DROPS_RADIUS, DROPS_TICKS).catch(() => undefined);
    for (let i = 0; i < DROPS_TICKS && this.scaffoldItems().length === 0; i++) {
      if (epoch !== this.epoch) return [];
      await this.d.waitTicks(1);
    }
    if (epoch !== this.epoch) return [];
    if (this.scaffoldItems().length === 0) await this.d.collect(DROPS_RADIUS, DROPS_TICKS).catch(() => undefined);
    if (epoch !== this.epoch) return [];
    const items = this.scaffoldItems().slice(0, 1);
    this.log.info(`build: out of scaffold blocks on the ground: ${items.length ? `${items[0]} picked up` : 'none lying round'}`);
    return items;
  }

  /**
   * Track B3: on the ground about to place scaffold blocks of `kind` that no carried tool harvests (the pickaxe broke):
   * `restock:` for SCAFFOLD_PICK, once until a tool harvests the kind again (a round that brought none goes on by hand).
   */
  private toolRestock(kind: string): string | undefined {
    // Track B25: a tool the wear rule lets the digger use harvests it: no more ask, and the kept tool rests (before, once
    // the kept tool had dug, the ask stayed on for the whole section and every round brought SCAFFOLD_PICKS more: a live
    // map art carried 9 stone pickaxes)
    if (this.d.harvests?.(kind)) {
      this.toolAsked = false;
      this.keptDig = false;
      return undefined;
    }
    if (this.harvested(kind)) {
      if (!this.keptDig) this.toolAsked = false;
      return undefined;
    }
    if (!this.toolAsked) {
      const r = this.askRestock([SCAFFOLD_PICK]);
      if (r) {
        this.toolAsked = true;
        this.toolKind = kind; // Track B25
        this.log.info(`build: no tool I carry digs ${kind} (the scaffold blocks): a fetch round for ${SCAFFOLD_PICK}`);
        return r;
      }
    }
    // Track B21 (decision 0154): none could be got (no round, or the round brought none): a tool only its Mending reserve
    // keeps back digs them, never the hand. On the Realm a valley map art dug its columns by hand at 199 ticks a block with
    // a netherite pickaxe at 198 of 2 031 uses in the hotbar (its reserve at mendAt 10 %: 204).
    const kept = this.d.keptTool?.(kind);
    if (kept) {
      this.keptDig = true;
      this.log.info(`build: no other tool digs ${kind} (the scaffold blocks) and none could be got: digging them with the ${kept.name} kept for mending (${kept.left} uses left, used down to ${kept.limit})`);
    }
    return undefined;
  }

  /** Track B3: `restock:<items>` once a step when the job can fetch them (else undefined: the caller stops as before). */
  private askRestock(items: readonly string[]): string | undefined {
    const asked = this.restockedFor.get(this.index);
    const again = this.restocked.has(this.index) && (!asked || items.every((it) => asked.has(it)));
    if (!this.d.fetchMore || items.length === 0 || again || !this.d.fetchMore(items)) return undefined;
    this.restocked.add(this.index);
    const set = asked ?? new Set<string>();
    for (const it of items) set.add(it);
    this.restockedFor.set(this.index, set);
    return `restock:${items.join(',')}`;
  }

  /** One of `it` usable (out of a carried box on the ground when short), or why not (`fatal:` stops the build). */
  private async haveItem(it: string, top: Cell | undefined, epoch: number): Promise<true | string> {
    const r = this.reserve();
    // Track BJ: out of it on the ground: out of a carried box. Track B4, B11: the stretch ahead of every kind in one go
    // first (restock), room made for it
    const sup = this.d.supply;
    if (usable(this.d.inventory, it, r) < 1 && !top && sup?.takeMany) {
      await this.restock(epoch);
      if (epoch !== this.epoch) return 'interrupted';
    }
    if (usable(this.d.inventory, it, r) < 1 && !top) {
      // Track B11 (decision 0136): with the box layer the load brought none of it (its box came after a full inventory):
      // this kind alone, a stack of it (not all that is left to place: the next load put that back)
      const target = this.reserveFor(it) + (sup?.takeMany ? Math.min(this.needOf(it), Math.max(1, maxStackOf(it))) : this.needOf(it));
      // Track B9 (decision 0134), B11: no room for it and the boxes hold it: room made first, by the kinds placed last
      if (sup?.stowMany && sup.carried(it) > 0 && (sup.room?.([it]) ?? 1) <= 0 && !this.roomMade.has(this.index)) {
        this.roomMade.add(this.index);
        await this.evict(Math.max(1, 1 + LOAD_MARGIN - (sup.freeSlots?.() ?? 0)), new Set([it]), this.stretch(this.index, 0).next, epoch, ` for ${it}`);
        if (epoch !== this.epoch) return 'interrupted';
      }
      await this.refill([it], target, epoch);
      if (epoch !== this.epoch) return 'interrupted';
    }
    if (usable(this.d.inventory, it, r) < 1 && !top && this.wrongDug > 0) {
      // Track B1: a wrong block dug for another try left its drop about; a wider pickup before giving up
      this.wrongDug = 0;
      await this.d.collect(8, 200).catch(() => undefined);
      if (epoch !== this.epoch) return 'interrupted';
    }
    if (usable(this.d.inventory, it, r) < 1) {
      const boxed = this.d.supply?.carried(it) ?? 0;
      // Track B11 (decision 0136): on a column top the cell waits for the column's next climb (a refill on the ground
      // first), never skipped for want of room; without a box holding it or a fetch, as before
      if (top && (boxed > 0 || (this.d.fetchMore?.([it]) ?? false))) return `wait:out of ${it} on the column`;
      // Track B3: a large build fetches more and comes back
      // Track B15 (decision 0144): a kind a round went on without waits for the rest of this section (the job's next
      // section for its skips asks a round for it first), never a stop and no round a cell
      if (!top && boxed <= 0 && this.short.has(it)) return `wait:out of ${it} (a later round brings it)`;
      if (!top) {
        // Track B15 (decision 0144): the boxes hold it and the inventory has no room for it (no slot, no box with room to
        // put anything into): a round for room, once a step (it parks at home what the stretch ahead does not place).
        // On the Realm the build stopped here with the home chests 12 blocks away and room in them.
        if (boxed > 0 && this.d.supply?.room && this.d.supply.room([it]) <= 0 && this.d.fetchMore && !this.roomAsked.has(this.index) && this.d.fetchMore([it])) {
          this.roomAsked.add(this.index);
          this.log.info(`build: no room in my inventory to take ${it} out of my shulker boxes (${this.d.supply.freeSlots?.() ?? '?'} free slots, no carried box with room): a fetch round for room`);
          return `restock:room:${it}`;
        }
        const rs = this.askRestock([it]);
        if (rs) return rs;
      } else if (this.d.fetchMore) return `out of ${it} on the column (placed later)`;
      const kept = (r.throwaway ?? THROWAWAY_BLOCKS).includes(it) && this.d.inventory.count(it) > 0 ? ` (${this.d.inventory.count(it)} kept as the throwaway reserve)` : '';
      if (boxed > 0 && this.d.supply?.room && this.d.supply.room([it]) <= 0) return `fatal:my inventory is full (my shulker boxes still hold ${boxed} ${it})`;
      // Track B10 (decision 0135): the boxes hold it and only a cell for the box was missing: not `out of`
      if (boxed > 0 && this.lastBoxWhy?.includes('no free cell for the box')) {
        const f = this.feet();
        return `fatal:no cell to set a shulker box down near ${f ? fmtCell(f) : 'me'} (my shulker boxes hold ${boxed} ${it})`;
      }
      return `fatal:out of ${it}${kept}`;
    }
    return true;
  }

  // ---- Track B14 (decision 0140): water (water.ts)

  /** The cell holds what the water step wants: a source, or the bubble column the game makes of one. */
  private waterDone(t: Cell, pl: Placement): boolean {
    const b = this.d.blockAt(t);
    return pl.name === 'bubble_column' ? b?.name === 'bubble_column' : isSource(b);
  }

  /** Wait up to `ticks` for `ok`, looking every 5 ticks; false when the run was interrupted or it never held. */
  private async waitFor(ok: () => boolean, ticks: number, epoch: number): Promise<boolean> {
    for (let i = 0; i < ticks && !ok(); i += 5) {
      await this.d.waitTicks(5);
      if (epoch !== this.epoch) return false;
    }
    return ok();
  }

  /**
   * A water source into `t`. `self`: the cell fills by itself once the steps before it are done (two sources beside
   * it): waited for, and poured after all when it does not come. Else a full bucket (the empty one filled first:
   * fillBucket), a stand outside the water with a face of a full, dry block in reach, the click, and the source
   * looked for in the world (a pour into flowing water is the same block name to the click's answer: the farm's pour
   * read `rejected` over water that had gone in). A bubble column is waited for after its source; when the game makes
   * none (nothing under it that bubbles) the water is kept and said with the other states.
   */
  private async waterStep(t: Cell, pl: Placement, prefer: Cell | undefined, top: Cell | undefined, epoch: number, self: boolean): Promise<true | string> {
    if (!this.d.blockAt(t)) return 'unloaded';
    if (this.waterDone(t, pl)) return true;
    if (self) {
      if (await this.waitFor(() => this.waterDone(t, pl), WATER_SELF_TICKS, epoch)) return true;
      if (epoch !== this.epoch) return 'interrupted';
      this.log.info(`build: water at ${fmtCell(t)} did not come by itself: poured`);
    }
    const here = this.d.blockAt(t);
    if (!here) return 'unloaded';
    if (!isSource(here)) {
      if (!replaceable(here) && !isWaterBlock(here)) return `occupied (${here.name})`;
      const has = await this.haveItem('bucket', top, epoch);
      if (has !== true) return has;
      if (this.d.inventory.count('water_bucket') === 0) {
        const f = await this.fillBucket(epoch);
        if (f !== true) return f;
      }
      if (top) {
        if (!this.atTop(top)) return 'not on the scaffold column';
      } else {
        const s = await this.standFor(t, (f) => !!canPlaceWith(this.d, f, t, pl, BUILD_REACH, this.isScaffold), prefer, epoch, undefined, this.rules());
        if (s !== true) return s;
      }
      const eye = this.eye();
      if (!eye) return 'no position';
      const c = clickFor(this.d, eye, t, pl, { isScaffold: this.isScaffold });
      if (!c) return 'no face of a full dry block in reach to pour on';
      const r = await this.d.place(t, { item: ['water_bucket'], face: c.face, jump: false });
      if (epoch !== this.epoch) return 'interrupted';
      if (!(await this.waitFor(() => isSource(this.d.blockAt(t)), WATER_POUR_TICKS, epoch))) {
        if (epoch !== this.epoch) return 'interrupted';
        return `water not poured (${r.ok ? (this.d.blockAt(t)?.name ?? '?') : r.reason})`;
      }
      this.stats.poured = (this.stats.poured ?? 0) + 1;
    }
    // (measured: a source over soul sand, poured or filled by itself, is a bubble column within 3 s; with the world's
    // random ticks off, `randomtickspeed 0`, it never is)
    if (pl.name === 'bubble_column' && !(await this.waitFor(() => this.waterDone(t, pl), WATER_BUBBLE_TICKS, epoch))) {
      if (epoch !== this.epoch) return 'interrupted';
      return this.keepWrong(t, pl, ['water, no bubble column (nothing under it that makes one, or random ticks are off)']);
    }
    return true;
  }

  /**
   * An empty bucket filled: from a source of the build that comes back (two sources beside it, water.ts comesBack),
   * the nearest one a stand reaches, waited for until it is a source again; else at the nearest water of the world
   * (RunnerDeps.fetchWater: there and back). Why not otherwise (`fatal:` when nothing can fill it).
   */
  private async fillBucket(epoch: number): Promise<true | string> {
    const use = this.d.useOn;
    if (!use) return 'fatal:no full water bucket (and nothing to fill one with)';
    const feet = this.feet();
    const at = (c: Cell) => this.d.blockAt(c);
    const mine: Cell[] = [];
    for (const s of this.plan.steps) if (s.op === 'place' && s.pl?.water && comesBack(at, s.pos)) mine.push(s.pos);
    if (feet) mine.sort((a, b) => Math.hypot(a.x - feet.x, a.y - feet.y, a.z - feet.z) - Math.hypot(b.x - feet.x, b.y - feet.y, b.z - feet.z));
    for (const c of mine.slice(0, 4)) {
      const s = await this.standFor(c, (f) => canDigFrom(f, c), undefined, epoch, undefined, this.rules());
      if (epoch !== this.epoch) return 'interrupted';
      if (s !== true) continue;
      await use(c, 'bucket');
      if (epoch !== this.epoch) return 'interrupted';
      await this.waitFor(() => this.d.inventory.count('water_bucket') > 0, 20, epoch);
      if (epoch !== this.epoch) return 'interrupted';
      if (this.d.inventory.count('water_bucket') === 0) continue;
      // the source comes back before the next take (and before a pour beside it counts on it)
      await this.waitFor(() => isSource(this.d.blockAt(c)), WATER_BACK_TICKS, epoch);
      if (epoch !== this.epoch) return 'interrupted';
      this.stats.bucketFills = (this.stats.bucketFills ?? 0) + 1;
      return true;
    }
    if (!this.d.fetchWater) return 'fatal:no water to fill the bucket with (no source of the build comes back yet)';
    this.log.info('build: no source of the build comes back yet: to the nearest water with the bucket');
    const r = await this.d.fetchWater(
      () => epoch !== this.epoch,
      (c) => this.targets.has(key(c)) || (this.d.avoid?.(c) ?? false),
    );
    if (epoch !== this.epoch) return 'interrupted';
    if (r !== true) return `fatal:no water for the bucket (${r})`;
    this.stats.waterTrips = (this.stats.waterTrips ?? 0) + 1;
    return this.d.inventory.count('water_bucket') > 0 ? true : 'fatal:no water for the bucket (the bucket came back empty)';
  }

  // ---- Track B1 (decision 0124): blocks whose states the click gives

  private eye(): Vec3 | undefined {
    const p = this.d.position();
    return p ? { x: p.x, y: p.y + EYE_HEIGHT, z: p.z } : undefined;
  }

  private isScaffold = (p: Cell): boolean => this.outstanding.has(key(p));

  /**
   * The block at t and its extra cells as `pl` wants them right after the click: the differences (empty: right).
   * `fixed`: only the states no later click changes (an earlier attempt may have tapped or added already).
   */
  private placedDiff(t: Cell, pl: Placement, fixed = false): string[] {
    const now = this.d.blockAt(t);
    if (!now || !(sameBlock(pl.placed, now.name) || (fixed && sameBlock(pl.name, now.name)))) return [`${now?.name ?? '?'} not ${pl.placed}`];
    const check = fixed ? Object.fromEntries(Object.entries(pl.check).filter(([k, v]) => pl.final[k] === undefined || stateTextEq(pl.final[k], v))) : pl.check;
    const out = stateDiff(check, now.states);
    for (const e of pl.extra) {
      const c = add(t, e.offset.x, e.offset.y, e.offset.z);
      const b = this.d.blockAt(c);
      if (!b || !sameBlock(e.name, b.name)) out.push(`${fmtCell(c)}: ${b?.name ?? '?'} not ${e.name}`);
      else out.push(...stateDiff(e.check, b.states).map((d) => `${fmtCell(c)}: ${d}`));
    }
    return out;
  }

  /** The block at t is the step's end (name and final states). */
  private finished_(t: Cell, pl: Placement): boolean {
    const now = this.d.blockAt(t);
    return !!now && sameBlock(pl.name, now.name) && statesMatch(pl.final, now.states);
  }

  /**
   * Place a block whose states the click gives: a stand from which an allowed face is in reach with the eye where it
   * must be, the click chosen at the real eye (the face, the point, the view), the states checked at once (a wrong
   * one dug and placed again, kept on the last attempt), then the merges and taps, the end states checked.
   */
  private async placeStateful(t: Cell, pl: Placement, prefer: Cell | undefined, top: Cell | undefined, epoch: number, over = false, far = false): Promise<true | string> {
    const last = this.attempt >= STEP_ATTEMPTS - 1;
    let here = this.d.blockAt(t);
    if (!here) return 'unloaded';
    if (this.finished_(t, pl)) return true;
    // Track B17 (decision 0146): a layered cell with more than the file is another block (left, said); with fewer it is
    // topped up below (the merges left), from a stand that reaches the cell
    const lf = layerFill(pl, here);
    if (lf?.fill === 'high') return `another block: ${here.name} ${layerText(lf)}`;
    const ours = sameBlock(pl.placed, here.name) || sameBlock(pl.name, here.name);
    if (ours && this.placedDiff(t, pl, true).length > 0) {
      // an earlier attempt's block with a wrong state: dig it and place again (what the last attempt places is kept)
      const r = await this.digStep(t, undefined, epoch);
      if (r !== true) return `dig the wrong one: ${r}`;
      this.stats.redone = (this.stats.redone ?? 0) + 1;
      this.wrongDug++;
      this.digsSinceCollect++;
      await this.collectNow(4, 60);
      here = this.d.blockAt(t);
      if (!here) return 'unloaded';
    } else if (!ours && !placeInto(here)) return `occupied (${here.name})`; // (Track B19: water or lava taken in)
    if (lf?.fill === 'low' && remaining(pl, here).merges > 0) {
      // Track B17: no first click (the block is there): the clicks go on the block itself, from where it is in reach
      if (top) {
        if (!this.atTop(top)) return 'not on the scaffold column';
      } else {
        const me = this.d.position();
        const at = me ? { x: Math.floor(me.x), y: Math.floor(me.y + 1e-3), z: Math.floor(me.z) } : undefined;
        if (!at || !canDigFrom(at, t)) {
          const s = await this.standFor(t, (f) => canDigFrom(f, t), prefer, epoch, (f) => wayOut(this.d, f, t, this.wayFoot()), this.rulesFor(t, over));
          if (s !== true) return s;
        }
      }
      this.stats.toppedUp = (this.stats.toppedUp ?? 0) + 1;
    } else if (!sameBlock(pl.placed, here.name) && !sameBlock(pl.name, here.name)) {
      const has = await this.haveItem(pl.item, top, epoch);
      if (has !== true) return has;
      for (const e of pl.extra) {
        const c = add(t, e.offset.x, e.offset.y, e.offset.z);
        if (!placeInto(this.d.blockAt(c))) return `its second cell ${fmtCell(c)} is taken`;
      }
      if (top) {
        if (!this.atTop(top)) return 'not on the scaffold column';
        if (!this.baseOut(t, top)) return 'it would shut in the foot of the column'; // Track B10
      } else {
        const ok = (f: Cell): boolean => !!canPlaceWith(this.d, f, t, pl, far ? LAST_REACH : BUILD_REACH, this.isScaffold);
        const out = (f: Cell): boolean => wayOut(this.d, f, t, this.wayFoot());
        const s = await this.standFor(t, ok, prefer, epoch, out, this.rulesFor(t, over));
        if (s !== true) return s;
        // Track B40: a step aside when the body reaches into the cell (or its second cell)
        const a = await this.bodyAside(t, ok, prefer, epoch, out, this.rulesFor(t, over), pl.extra.map((e) => add(t, e.offset.x, e.offset.y, e.offset.z)));
        if (a !== true) return a;
      }
      const eye = this.eye();
      if (!eye) return 'no position';
      const c = clickFor(this.d, eye, t, pl, { isScaffold: this.isScaffold, margin: 0.05 }) ?? clickFor(this.d, eye, t, pl, { isScaffold: this.isScaffold, margin: 0 });
      if (!c) return 'no click from here gives its states';
      const r = await this.d.place(t, { item: [pl.item], face: c.face, jump: false, sneak: true, ...(c.click ? { click: c.click } : {}), ...(c.view ? { view: c.view } : {}) });
      if (epoch !== this.epoch) return 'interrupted';
      if (!r.ok) return `place: ${r.reason}`;
      await this.d.waitTicks(1);
      const diff = this.placedDiff(t, pl);
      if (diff.length > 0) {
        this.log.info(`build: ${pl.family} ${fmtCell(t)} placed with ${diff.join(', ')} (${c.face} of ${fmtCell(c.support)}, view ${c.view ? `${c.view.yaw.toFixed(0)}/${c.view.pitch.toFixed(0)}` : '-'})`);
        if (last) return this.keepWrong(t, pl, diff);
        return `wrong state: ${diff.join(', ')}`; // the next attempt digs it
      }
    }
    // more of the same in the cell, then the taps
    here = this.d.blockAt(t);
    if (!here) return 'unloaded';
    const left = remaining(pl, here);
    // (Track B14: a candle on a cake is another item; clicked without the sneak key, as every merge)
    const more = pl.mergeItem ?? pl.item;
    for (let k = 0; k < left.merges; k++) {
      const has2 = await this.haveItem(more, top, epoch);
      if (has2 !== true) return has2;
      const r = await this.d.place(t, { item: [more], merge: true, face: 'up', jump: false, ...(pl.family === 'double slab' ? { click: { x: 0.5, y: 0.5, z: 0.5 } } : {}) });
      if (epoch !== this.epoch) return 'interrupted';
      if (!r.ok) return `add to it: ${r.reason}`;
      await this.d.waitTicks(1);
    }
    for (let k = 0; k < left.taps; k++) {
      if (!this.d.tap) return 'no tap';
      const view = pl.tapAvoid ? { yaw: cardinalYaw(OPPOSITE[pl.tapAvoid] as Cardinal), pitch: 30 } : undefined;
      const r = await this.d.tap(t, view);
      if (epoch !== this.epoch) return 'interrupted';
      if (!r.ok) return `tap: ${r.reason}`;
      await this.d.waitTicks(2);
    }
    if (!this.finished_(t, pl)) {
      const now = this.d.blockAt(t);
      const diff = now && sameBlock(pl.name, now.name) ? stateDiff(pl.final, now.states) : [`${now?.name ?? '?'} not ${pl.name}`];
      if (last) return this.keepWrong(t, pl, diff);
      return `not as wanted after the clicks: ${diff.join(', ')}`;
    }
    this.stats.verified = (this.stats.verified ?? 0) + 1;
    return true;
  }

  /** The last attempt placed it with a wrong state: kept and reported. */
  private keepWrong(t: Cell, pl: Placement, diff: string[]): true {
    (this.stats.wrong ??= []).push({ pos: t, name: pl.name, diff });
    this.log.warn(`build: ${pl.family} ${fmtCell(t)} kept with ${diff.join(', ')}`);
    return true;
  }

  /**
   * After the last step: the states that follow the neighbours (fences, walls, panes, rails, dust, a stair's
   * corner) and every verified block's end states again (a later neighbour may change them). A rail with the wrong
   * shape is dug and placed once more (its neighbours are all there now); the rest is reported.
   */
  private async finalCheck(epoch: number): Promise<void> {
    const wrongAt = new Set((this.stats.wrong ?? []).map((w) => key(w.pos)));
    for (const s of this.plan.steps) {
      if (s.op !== 'place' || !s.pl || wrongAt.has(key(s.pos))) continue;
      if (this.stats.skipped.some((k) => key(k.pos) === key(s.pos))) continue;
      const pl = s.pl;
      let now = this.d.blockAt(s.pos);
      if (!now || !sameBlock(pl.name, now.name)) continue; // taken away since, or never placed: skipped already
      const want = { ...pl.final, ...pl.derived };
      let diff = stateDiff(want, now.states);
      if (diff.length > 0 && pl.family === 'rail' && Object.keys(pl.derived).length > 0) {
        this.log.info(`build: rail ${fmtCell(s.pos)} has ${diff.join(', ')}: placing it again`);
        const d = await this.digStep(s.pos, undefined, epoch);
        if (epoch !== this.epoch) return;
        if (d === true) {
          this.digsSinceCollect++;
          await this.collectNow(4, 60);
          this.stats.redone = (this.stats.redone ?? 0) + 1;
          const r = await this.placeStep(s.pos, pl.name, pl.item, s.stand, undefined, epoch, false);
          if (epoch !== this.epoch) return;
          if (r !== true) this.log.info(`build: rail ${fmtCell(s.pos)} again: ${r}`);
          now = this.d.blockAt(s.pos);
          diff = now ? stateDiff(want, now.states) : ['gone'];
        }
      }
      if (diff.length > 0) {
        (this.stats.wrong ??= []).push({ pos: s.pos, name: pl.name, diff });
        this.log.warn(`build: ${pl.family} ${fmtCell(s.pos)} ends with ${diff.join(', ')}`);
      }
    }
  }

  private async digStep(t: Cell, prefer: Cell | undefined, epoch: number, top?: Cell, exact = false): Promise<true | string> {
    const b = this.d.blockAt(t);
    if (!b) return 'unloaded';
    if (isAirName(b.name)) return true;
    if (exact && !top && climber(b) && climber(this.d.blockAt(add(t, 0, -1, 0))) && passable(this.d.blockAt(add(t, 0, 1, 0))) && this.inFloor(t)) {
      const r = await this.topRung(t, epoch);
      if (r !== false) return r;
    }
    if (top) {
      // Track B3: from the scaffold column top (no walking)
      if (!this.atTop(top)) return 'not on the scaffold column';
    } else {
      // (Track B39: a way up's hatch or ladder from its planned stand only: from over it the bot would be shut in the storey)
      const only = exact && prefer ? (f: Cell): boolean => f.x === prefer.x && f.y === prefer.y && f.z === prefer.z : undefined;
      const s = await this.standFor(t, (f) => canDigFrom(f, t), prefer, epoch, only);
      if (s !== true) return s;
    }
    const r = await this.d.dig(t);
    if (epoch !== this.epoch) return 'interrupted';
    if (!r.ok && r.reason !== 'no_block') return `dig: ${r.reason}`;
    await this.d.waitTicks(1);
    const now = this.d.blockAt(t);
    if (now && now.boxes.length > 0) return `still ${now.name}`;
    this.noteFall(t); // Track B26
    if (++this.digsSinceCollect >= COLLECT_EVERY) await this.collectNow(6, 160);
    return true;
  }

  /**
   * Track B42 (decision 0171 addendum 6): a step of the stair a clear kept (sim.ts keptStair), dug from its planned stand
   * only: the feet over the next step up (a step up from where the bot stands), the top one from the ground beside. Not
   * the stand search of other digs: each of these stands is beside the pit's drop (safeEdge would take none). Its drop
   * falls into the pit the bot is climbing out of and is never walked to (noteFall, the pickups every COLLECT_EVERY digs).
   */
  private async stairDig(t: Cell, stand: Cell, epoch: number): Promise<true | string> {
    const b = this.d.blockAt(t);
    if (!b) return 'unloaded';
    if (!this.floorPicked) {
      this.floorPicked = true;
      await this.pickFloor(epoch);
      if (epoch !== this.epoch) return 'interrupted';
    }
    // Track RF32: the stand is over the next step up (not the ground beside the top one): the climb needs that step
    const floor = add(stand, 0, -1, 0);
    const climb = this.isStairStep(floor);
    if (isAirName(b.name)) {
      // a step gone before its turn (dug by something else): filled when the bot is still under it and climbs on
      const f = this.feet();
      if (!climb || !f || f.y > t.y) {
        this.letStep(t);
        return true;
      }
      const r = await this.fillStep(t, epoch);
      if (r !== true) return r;
    }
    if (climb && (this.d.blockAt(floor)?.boxes.length ?? 1) === 0) {
      // the next step up gone: filled from this one (the bot stands on it) rather than the climb ending at the gap
      const on = add(t, 0, 1, 0);
      const g = this.feet();
      if (!g || key(g) !== key(on) || !this.d.onGround()) {
        this.stats.walks++;
        const w = await this.d.goto({ type: 'block', p: on }, { timeoutTicks: GOTO_TICKS / 4, allowBreak: false, allowPlace: false, digWay: false });
        if (epoch !== this.epoch) return 'interrupted';
        if (!w.ok) return `walk: the stair's step at ${fmtCell(on)}: ${w.reason ?? '?'}`;
      }
      const r = await this.fillStep(floor, epoch);
      if (r !== true) return r;
    }
    const f = this.feet();
    if (!f || key(f) !== key(stand) || !this.d.onGround()) {
      this.stats.walks++;
      const r = await this.d.goto({ type: 'block', p: stand }, { timeoutTicks: GOTO_TICKS / 4, allowBreak: false, allowPlace: false, digWay: false });
      if (epoch !== this.epoch) return 'interrupted';
      if (!r.ok) return `walk: the stair's step at ${fmtCell(stand)}: ${r.reason ?? '?'}`;
    }
    const r = await this.d.dig(t);
    if (epoch !== this.epoch) return 'interrupted';
    if (!r.ok && r.reason !== 'no_block') return `dig: ${r.reason}`;
    await this.d.waitTicks(1);
    const now = this.d.blockAt(t);
    if (now && now.boxes.length > 0) return `still ${now.name}`;
    this.stats.stairDug = (this.stats.stairDug ?? 0) + 1;
    this.letStep(t);
    // Track RF34: the top step gone, the pit's floor is out of every walk: said to the pickups after the build (on the
    // Realm the guard's pickup after a fight walked into the pit 0.1 s after the clear's end line)
    const box = this.plan.spec.box;
    if (box && !this.isStairStep(add(stand, 0, -1, 0))) this.d.outOfWalks?.(box, `the pit of the clear at ${fmtCell(box.min)} (its stair dug)`);
    // Track B43: its drop falls past the body to the pit's floor (or the step under it), out of the pickup's reach
    const land = dropLanding((p) => this.d.blockAt(p), t);
    if (!land || stand.y - land.y > 1) {
      this.stats.stairLost = (this.stats.stairLost ?? 0) + 1;
      if (!this.isStairStep(add(stand, 0, -1, 0))) this.log.info(`build: the stair's ${plural(this.stats.stairLost, 'block')} fell to the pit's floor as it was dug (the floor is out of every walk once the stair is gone)`);
    }
    return true;
  }

  /**
   * Track B43: before the climb, the drops on the pit's floor picked up (the last digs' since the last pickup, COLLECT_EVERY
   * at most): once the stair is gone nothing walks down to them. A walk that digs nothing (the pickups' rule), every step
   * held; drops none reaches are counted (dropsLeft).
   */
  private async pickFloor(epoch: number): Promise<void> {
    const f = this.feet();
    const box = this.plan.spec.box;
    if (!f || !box || !this.d.onGround()) return;
    let r = 0;
    for (const x of [box.min.x, box.max.x]) for (const z of [box.min.z, box.max.z]) r = Math.max(r, Math.hypot(x + 0.5 - (f.x + 0.5), z + 0.5 - (f.z + 0.5)));
    const radius = Math.min(FLOOR_PICK_MAX, Math.max(FLOOR_PICK_MIN, Math.ceil(r) + 2));
    this.digsSinceCollect = 0;
    const got: SkillResult & { skipped?: number } = await this.d.collect(radius, FLOOR_PICK_TICKS).catch(() => ({ ok: false as const, reason: 'error' }));
    if (epoch !== this.epoch) return;
    this.stats.floorPicks = (this.stats.floorPicks ?? 0) + 1;
    if (!got.ok && got.reason !== 'nothing' && got.reason !== 'none') this.log.debug(`build: the pit's floor before the climb: ${got.reason}`);
    this.countLeft(got.skipped);
  }

  /**
   * Track RF32: a step of the kept stair found gone on the way up, filled with a throwaway block from where the bot
   * stands (beside it at the feet's height: the step under, or the pit's floor), held again and dug as its own step
   * later. On the Realm the climb ended at such a gap and left the bot 18 down with the steps above it standing.
   */
  private async fillStep(c: Cell, epoch: number): Promise<true | string> {
    const items = this.scaffoldItems().filter((k) => this.d.inventory.count(k) > 0);
    if (!items.length) return `the stair's step at ${fmtCell(c)} is gone and no block is carried to fill it`;
    const r = await this.d.place(c, { item: items.slice(0, 1), sneak: true });
    if (epoch !== this.epoch) return 'interrupted';
    if (!r.ok) return `the stair's step at ${fmtCell(c)} is gone and was not filled (${r.reason ?? '?'})`;
    this.stats.stairFilled = (this.stats.stairFilled ?? 0) + 1;
    this.holdStep(c);
    this.log.info(`build: the stair's step at ${fmtCell(c)} was gone: filled with ${items[0]} to climb on`);
    return true;
  }

  /** Track DR2: cell `t` is a hole in a floor (three of its sides or more are blocks): a way's hatch. */
  private inFloor(t: Cell): boolean {
    let n = 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if ((this.d.blockAt(add(t, dx, 0, dz))?.boxes.length ?? 0) > 0) n++;
    return n >= 3;
  }

  /**
   * Track DR2: the top ladder of a way up (in its hatch, the storey's floor round it) dug from the rung under it, the
   * body held there sneaking until its drop is picked up: dug from the floor below, the drop popped up onto the storey's
   * floor and was left lying there once the hatch was closed (`collect: ladder ... unreachable: left where it lies`).
   * A goto ends on no ladder cell (a climb node is never a goal), so the walk goes to the ladder's foot and the body
   * climbs as the follower does: jump held (0.2 a tick), sneak to hold. True when dug; false when the rung was not
   * reached (the planned stand below digs it).
   */
  private async topRung(t: Cell, epoch: number): Promise<true | string | false> {
    const mv = this.d.walkMove;
    if (!mv) return false;
    const rung = add(t, 0, -1, 0);
    let foot = rung;
    for (let i = 0; i < 8 && climber(this.d.blockAt(add(foot, 0, -1, 0))); i++) foot = add(foot, 0, -1, 0);
    const w = await this.walk({ type: 'block', p: foot }, epoch, foot); // (bounded: no dig-out from a failed one)
    if (epoch !== this.epoch) return 'interrupted';
    // the feet's height in the ladder's column, undefined out of it
    const up = (): number | undefined => {
      const f = this.feet();
      return f?.x === rung.x && f.z === rung.z ? f.y : undefined;
    };
    if (!w.ok || up() === undefined) return false;
    const held = (): boolean => (up() ?? -Infinity) >= rung.y;
    try {
      for (let i = 0; i < TOP_RUNG_CLIMB_TICKS && !held(); i++) {
        mv.move({ forward: 0, strafe: 0, sneak: false, sprint: false, jump: true });
        await mv.waitTicks(1);
        if (epoch !== this.epoch) return 'interrupted';
      }
      holdEdge(mv);
      await mv.waitTicks(2);
      if (epoch !== this.epoch) return 'interrupted';
      if (up() !== rung.y) return false;
      const r = await this.d.dig(t, { offGround: true }); // (on the ladder: 5 times the time, else the dig times out)
      if (epoch !== this.epoch) return 'interrupted';
      if (!r.ok && r.reason !== 'no_block') {
        this.log.info(`build: the way's top ladder at ${fmtCell(t)} not dug from the rung (${r.reason}): from its stand below`);
        return false;
      }
      // (the drop's pop and the pickup's delay)
      await this.d.waitTicks(TOP_RUNG_TICKS);
      if (epoch !== this.epoch) return 'interrupted';
    } finally {
      mv.move({ forward: 0, strafe: 0, sneak: false, sprint: false, jump: false });
    }
    // (down the ladder to its foot again: the stands below dig the rest)
    for (let i = 0; i < TOP_RUNG_CLIMB_TICKS && !mv.onGround(); i++) await mv.waitTicks(1);
    if (epoch !== this.epoch) return 'interrupted';
    const now = this.d.blockAt(t);
    if (now && now.boxes.length > 0) return `still ${now.name}`;
    this.log.info(`build: the way's top ladder at ${fmtCell(t)} dug from the rung under it (its drop picked up there)`);
    return true;
  }

  /**
   * Track B26: a dug cell the bot did not stand on: where its drop lands when that is FALL_NOTE or more below it (the
   * drops of a column dug from its side, of a block dug from a column top, fall to the ground under them).
   */
  private noteFall(t: Cell): void {
    if (!this.d.dropsNear || !this.d.collectAt) return; // (nothing walks to them: none noted)
    const f = this.feet();
    if (f?.x === t.x && f.z === t.z && f.y === t.y + 1) return; // under the feet: the body comes down with it
    const land = dropLanding((p) => this.d.blockAt(p), t);
    if (!land || t.y - land.y < FALL_NOTE) return;
    this.fallen.set(key(land), land);
  }

  /** Track RF32: drops a pickup gave up on (stats.dropsLeft: each once, the pickups' `missed` keeps them given up), said. */
  private countLeft(n: number | undefined): void {
    if (!n) return;
    this.stats.dropsLeft = (this.stats.dropsLeft ?? 0) + n;
    this.log.info(`build: ${plural(n, 'drop')} left lying: no walk that digs nothing reaches ${n === 1 ? 'it' : 'them'} (${this.stats.dropsLeft} in all)`);
  }

  private async collectNow(radius: number, ticks: number): Promise<void> {
    if (this.digsSinceCollect > 0) {
      this.digsSinceCollect = 0;
      const r: SkillResult & { skipped?: number } = await this.d.collect(radius, ticks).catch(() => ({ ok: false as const, reason: 'error' }));
      if (!r.ok && r.reason !== 'nothing' && r.reason !== 'none') this.log.debug(`build: collect ${r.reason}`);
      this.countLeft(r.skipped);
    }
    await this.collectFallen();
  }

  /**
   * Track B26: the drops that fell where the pickup round the bot does not reach (noteFall), walked to and picked up
   * once the bot stands on the ground (never from a column top), like a box that fell (decision 0167): at most
   * FALLEN_WALKS walks a time, only to drops that lie there now and within FALLEN_NEAR. The B24 and B25 tall runs lost
   * the cobblestone of columns dug from beside them this way, and home ran out of it.
   */
  private async collectFallen(): Promise<void> {
    if (!this.fallen.size || !this.d.dropsNear || !this.d.collectAt || !this.d.onGround() || this.perched()) return;
    const epoch = this.epoch;
    let walks = 0;
    for (const [k, land] of [...this.fallen]) {
      if (epoch !== this.epoch) return;
      const f = this.feet();
      if (!f) return;
      const n = this.d.dropsNear(land, FALLEN_RADIUS);
      if (n <= 0) {
        this.fallen.delete(k);
        continue;
      }
      // (in the pickup's reach where the bot stands: the plain collect takes them)
      if (Math.abs(land.y - f.y) <= 1 && Math.hypot(land.x - f.x, land.z - f.z) <= 1) continue;
      if (Math.hypot(land.x - f.x, land.z - f.z) > FALLEN_NEAR) {
        this.fallen.delete(k);
        this.log.info(`build: ${n} drop${n === 1 ? '' : 's'} fell to ${fmtCell(land)}, more than ${FALLEN_NEAR} blocks off: left`);
        continue;
      }
      if (walks >= FALLEN_WALKS) return;
      walks++;
      this.fallen.delete(k);
      const r: SkillResult & { gained?: Record<string, number>; skipped?: number } = await this.d.collectAt({ x: land.x + 0.5, y: land.y, z: land.z + 0.5 }, FALLEN_RADIUS, FALLEN_TICKS).catch(() => ({ ok: false as const, reason: 'error' }));
      this.countLeft(r.skipped);
      if (epoch !== this.epoch) return;
      const got = Object.entries(r.gained ?? {}).map(([it, c]) => `${c} ${it}`).join(', ');
      this.stats.fallenWalks = (this.stats.fallenWalks ?? 0) + 1;
      this.log.info(`build: ${n} drop${n === 1 ? '' : 's'} fell to ${fmtCell(land)}: walked to ${n === 1 ? 'it' : 'them'}: ${r.ok ? `picked up ${got || 'nothing'}` : `${r.reason ?? 'not picked up'}${got ? ` (picked up ${got})` : ''}`}`);
    }
  }

  /**
   * Track B26: the next jump of a pillar (feet `g`) has room over the whole body: true, or the column is given up (ONCE).
   * A block beside the column over a body off the middle (a walk ends up to 0.3 off it; the B24 and B25 tall runs: the
   * neighbour strip's support 2 over the feet, `in_body` three times, the column dug three times) is first left by
   * centring on the column (`centre`). A block over the column itself, or one the body cannot get out from under, gives
   * the column up: its base is noted (noBases) and the job plans the cells from another column.
   */
  private async headRoom(base: Cell, g: Cell, epoch: number): Promise<true | string> {
    const pos = this.d.position();
    if (!pos) return 'no position';
    const at = (p: Cell) => this.d.blockAt(p);
    let hit = jumpBlocked(at, g, pos);
    // (the column's own cells: the plan keeps them free and the place skill checks them, `no_headroom`; without a way to
    // centre the jump is tried as before)
    if (!hit || (hit.x === g.x && hit.z === g.z) || !this.d.centre) return true;
    this.log.info(`build: pillar at ${fmtCell(base)}: ${at(hit)?.name ?? 'a block'} at ${fmtCell(hit)} over the body's jump at y ${g.y} (feet ${pos.x.toFixed(2)} ${pos.z.toFixed(2)}): centring first`);
    await this.d.centre(g);
    if (epoch !== this.epoch) return 'interrupted';
    const p2 = this.d.position();
    hit = p2 ? jumpBlocked(at, g, p2) : hit;
    if (!hit) {
      this.stats.centred = (this.stats.centred ?? 0) + 1;
      return true;
    }
    // (a block 3 over the feet only clips the top of the jump, which still rises over the block placed: tried)
    if ((hit.x === g.x && hit.z === g.z) || hit.y > g.y + 2) return true;
    this.noBase(base);
    return `${ONCE}pillar: ${NO_HEAD_ROOM} at y ${g.y} (${at(hit)?.name ?? 'a block'} at ${fmtCell(hit)} over the jump)`;
  }

  /** Track B26: a column base given up for its head room (the job plans no column there again). */
  private noBase(base: Cell): void {
    this.noBases.add(key(base));
  }

  /** Walk to the base (unless there) and pillar up `height` blocks. */
  private async pillar(base: Cell, height: number, epoch: number): Promise<true | string> {
    const top = add(base, 0, height, 0);
    if (this.atTop(top)) return true;
    // Track B21 (decision 0154): over its own column and in the air (the last jump of the column, a hit): landed first
    for (let i = 0; i < 20 && !this.d.onGround(); i++) {
      const g = this.feet();
      if (g?.x !== base.x || g.z !== base.z || g.y <= base.y) break;
      await this.d.waitTicks(1);
      if (epoch !== this.epoch) return 'interrupted';
    }
    let f = this.feet();
    // (Track B11: on its base cell the bot stands on the ground: a column climbed again is loaded there first)
    const onColumn = f?.x === base.x && f.z === base.z && f.y > base.y && f.y < top.y && this.d.onGround();
    // Track B21: a column begun here that the bot is no longer on (pushed or fallen off, a pillar that failed part way):
    // its blocks are dug first and it is put up again from its base. The walk to the base, which its own block fills,
    // was `unreachable` three times, and every cell of the column was skipped.
    // Track B27: a column none of whose cells can be clicked now (each waits for a cell left open under or beside it, or
    // for one of the column's own that waits) is not climbed: its cells wait at once
    if (!onColumn && !this.outstanding.has(key(base))) {
      const idle = this.columnIdle(base, height);
      if (idle) return `${IDLE}${idle}`;
    }
    if (!onColumn && this.outstanding.has(key(base))) {
      let h = 0;
      while (this.outstanding.has(key(add(base, 0, h, 0)))) h++;
      h = this.strayOnColumn(base, h, height);
      this.log.info(`build: not on the column at ${fmtCell(base)} (${h} of it up): digging it away and pillaring again`);
      const r = await this.digColumn({ base, height: h }, epoch);
      if (epoch !== this.epoch) return 'interrupted';
      if (r !== true) return r;
      f = this.feet();
    }
    if (!onColumn) {
      if (!f || key(f) !== key(base) || !this.d.onGround()) {
        this.stats.walks++;
        if (this.cut !== undefined && f && key(f) === this.cut) {
          this.noteWalk(this.d.position(), { ok: false, reason: 'cut off' }, true); // Track B27: a column skipped skips its cells
          return 'walk to the column: cut off';
        }
        const r = await this.walk({ type: 'block', p: base }, epoch); // Track B10
        if (epoch !== this.epoch) return 'interrupted';
        if (!r.ok) {
          // Track B11: cut off from the column's base too (CUT_WALKS)
          const c = NO_WAY.test(r.reason ?? '') && f && this.feet() && key(this.feet()!) === key(f) ? await this.cutOff(f, [base], epoch) : undefined;
          if (c === 'again') return 'again:';
          if (epoch !== this.epoch) return 'interrupted';
          if (c === 'climbed') return 'walk to the column: climbed to the build'; // (tried again from up there)
          return `walk to the column: ${r.reason}`;
        }
        this.joined();
      }
      await this.prepareColumn(height, epoch); // Track BJ: on the ground at the base
      if (epoch !== this.epoch) return 'interrupted';
      if (height > STEP_DROP) await this.d.bucketUp?.(); // Track B22
      if (epoch !== this.epoch) return 'interrupted';
      const short = this.columnShort(height); // Track B3: what the column needs that is not carried: a restock first
      if (short.length) {
        const rs = this.askRestock(short);
        if (rs) return rs;
      }
      const kind = this.columnKind(height);
      const rt = kind === undefined ? undefined : this.toolRestock(kind);
      if (rt) return rt;
      this.stats.columns = (this.stats.columns ?? 0) + 1; // Track B35: a climb from the ground
    } else if (height > STEP_DROP) {
      // Track B35 (decision 0171): a column that grows on (the rising column) keeps the water bucket in the hotbar too
      await this.d.bucketUp?.();
      if (epoch !== this.epoch) return 'interrupted';
    }
    for (let guard = 0; guard < height + 4; guard++) {
      const g = this.feet();
      if (!g) return 'no position';
      if (g.y >= top.y) break;
      if (g.x !== base.x || g.z !== base.z) return 'left the column';
      let items = this.scaffoldItems().slice(0, 1);
      if (items.length === 0 && g.y === base.y) {
        items = await this.dropsIn(epoch); // Track B3
        if (epoch !== this.epoch) return 'interrupted';
      }
      if (items.length === 0 && g.y === base.y) {
        const rs = this.askRestock(this.scaffoldItems(true).slice(0, 1)); // Track B3
        if (rs) return rs;
      }
      // Track B3: part-way up a column that grows: the column fails (its places are skipped for the sweep, the descend
      // digs it), the build goes on
      if (items.length === 0) return g.y > base.y ? 'out of throwaway blocks on the column' : 'fatal:out of throwaway blocks for scaffolding';
      // Track B26: the jump's head room over the whole body, centred first when a block beside the column is over it
      const room = await this.headRoom(base, g, epoch);
      if (room !== true) return room;
      let r = await this.d.place(g, { item: items });
      // Track RF56: a block that went in is booked before a stop is heeded (bookScaffold)
      if (r.ok) this.bookScaffold(g);
      if (epoch !== this.epoch) return 'interrupted';
      // Track B26: a jump that did not rise (`in_body`: the body hit something over it) or a head room refused: centred
      // and tried once more, then given up for this column (never three tries the same way; the job plans another)
      if (!r.ok && (r.reason === 'in_body' || r.reason === 'no_headroom') && this.d.centre) {
        const p0 = this.d.position();
        this.log.info(`build: pillar at ${fmtCell(base)}: the jump at y ${g.y} did not rise (${r.reason}${p0 ? `, feet ${p0.x.toFixed(2)} ${p0.z.toFixed(2)}` : ''}): centring and once more`);
        await this.d.centre(g);
        if (epoch !== this.epoch) return 'interrupted';
        r = await this.d.place(g, { item: items });
        if (r.ok) this.bookScaffold(g);
        if (epoch !== this.epoch) return 'interrupted';
        if (!r.ok && (r.reason === 'in_body' || r.reason === 'no_headroom')) {
          this.noBase(base);
          return `${ONCE}pillar: ${r.reason} at y ${g.y} after centring`;
        }
      }
      if (!r.ok) return `pillar: ${r.reason}`;
      for (let i = 0; i < 20 && !this.d.onGround(); i++) await this.d.waitTicks(1);
    }
    return this.atTop(top) ? true : 'pillar ended below the top';
  }

  /**
   * Standing on the column: dig it under the feet, top first, landing on each block. Track B22 (decision 0160): the
   * lowest `keep` blocks stay (the finished build hides them) and the bot comes off their top without digging
   * (`comeOff`); when it cannot (no water bucket now, the landing changed, a column climbed again for its waiting
   * cells), they are dug as before.
   */
  private async descend(base: Cell, height: number, epoch: number, keep = 0, land?: Cell, stay = false): Promise<true | string> {
    // (a column climbed again for cells that wait for their item needs its base free: dug whole)
    const k0 = keep > 0 && this.itemWaitsOnColumn() ? 0 : Math.min(keep, height);
    const upper = await this.digDown(base, height, k0, epoch);
    if (upper !== true) return upper;
    if (k0 > 0) {
      // (Track B28 (decision 0169): `stay`: up on the kept top, a block of the build now: the sneak held, no way down yet)
      const off = stay && this.plan.walkways && this.onTop(base, k0) ? this.stayUp() : await this.comeOff(base, k0, land, epoch);
      if (epoch !== this.epoch) return 'interrupted';
      if (off === true) {
        for (let k = 0; k < k0; k++) this.out(add(base, 0, k, 0), false);
        this.lent = Math.max(0, this.lent - k0);
        this.stats.scaffoldsKept = (this.stats.scaffoldsKept ?? 0) + k0;
        this.d.keptAt?.(base, k0);
      } else {
        this.log.info(`build: the column at ${fmtCell(base)} dug down after all (${off})`);
        const rest = await this.digDown(base, k0, 0, epoch);
        if (rest !== true) return rest;
      }
    }
    this.digsSinceCollect++;
    await this.collectNow(4, 120);
    return true;
  }

  /** Track B22: a cell of the column the bot stands on waits for its item (it is climbed again: columnAgain). */
  private itemWaitsOnColumn(): boolean {
    let p0 = -1;
    for (let j = this.index - 1; j >= 0; j--) {
      const s = this.plan.steps[j]!;
      if (s.op === 'descend') break;
      if (s.op === 'pillar') p0 = j;
    }
    if (p0 < 0) return false;
    for (const [j, why] of this.waiting) if (j > p0 && j < this.index && ITEM_WAIT.test(why)) return true;
    return false;
  }

  /** Track B28: the bot stands on the top of the column's `keep` kept cells. */
  private onTop(base: Cell, keep: number): boolean {
    const f = this.feet();
    return !!f && this.d.onGround() && f.x === base.x && f.z === base.z && f.y === base.y + keep;
  }

  /** Track B28 (decision 0169): up on the kept top the plan stays on (`stay`): the sneak held, the walkway goes on from it. */
  private stayUp(): true {
    if (this.d.walkMove) holdEdge(this.d.walkMove);
    this.log.debug('build: up on the kept top (a walkway goes on from it)');
    return true;
  }

  /**
   * Track B22 (decision 0160): off the top of the column's kept part (feet at base + keep) without digging: a harmless
   * step to a side cell's landing, or the water drop onto one (descent.ts). The landing is looked for again now (the
   * plan's `land` when it still is one). True, or why not (the caller digs the rest).
   */
  private async comeOff(base: Cell, keep: number, land: Cell | undefined, epoch: number): Promise<true | string> {
    const top = add(base, 0, keep, 0);
    for (let i = 0; i < 20 && !this.d.onGround(); i++) await this.d.waitTicks(1);
    const f = this.feet();
    // (pushed off the column, below its top: the kept blocks stay, the walks go on from where the bot is)
    if (f && (f.x !== base.x || f.z !== base.z) && f.y < top.y) return true;
    if (f?.x !== base.x || f.z !== base.z || f.y !== top.y) return 'not on the column top';
    const why = this.d.waterDrop ? this.d.canWaterDrop?.() : 'no water descent';
    const cands = landings(this.d, top, WATER_DROP_MAX);
    const planned = land ? cands.find((c) => key(c.land) === key(land)) : undefined;
    // (the plan's landing, or a harmless step: another water landing may be up on the build, where no walk goes on)
    const l = chooseLanding(planned && (planned.drop <= STEP_DROP || (!why && planned.water)) ? [planned] : cands.filter((c) => c.drop <= STEP_DROP), !why, land);
    if (!l) return `no way down off ${keep} kept block${keep === 1 ? '' : 's'}${why ? ` (no water drop: ${why})` : ''}`;
    if (l.way === 'step') {
      const r = await this.d.goto({ type: 'block', p: l.land }, { timeoutTicks: 200, allowBreak: false, allowPlace: false, digWay: false });
      if (epoch !== this.epoch) return 'interrupted';
      const g = this.feet();
      if (!r.ok && !(g && g.y < top.y)) return `the step down failed (${r.reason ?? '?'})`;
      this.log.info(`build: down by a step of ${l.drop} off the column at ${fmtCell(base)} (${keep} block${keep === 1 ? '' : 's'} left under the build)`);
      return true;
    }
    const r = await this.d.waterDrop!(l.land, () => epoch !== this.epoch);
    if (epoch !== this.epoch) return 'interrupted';
    this.stats.waterDrops = (this.stats.waterDrops ?? 0) + 1;
    this.log.info(`build: water drop of ${l.drop} off the column at ${fmtCell(base)} onto ${fmtCell(l.land)}: ${r.ok ? 'down' : `failed (${r.why ?? '?'})`}, ${r.hpLost} HP lost, ${r.ticks} ticks${r.off !== undefined ? `, ${r.off} from its middle` : ''} (${keep} block${keep === 1 ? '' : 's'} left under the build)`);
    if (r.ok) return true;
    // (down somewhere below the top all the same: the kept blocks stay, the walks go on from where the bot is)
    const g = this.feet();
    return g && g.y < top.y && this.d.onGround() ? true : `water drop: ${r.why ?? '?'}`;
  }

  /** Dig the column's cells from `height - 1` down to `from`, under the feet (landing on each) or from where they are reached. */
  private async digDown(base: Cell, height: number, from: number, epoch: number): Promise<true | string> {
    for (let k = height - 1; k >= from; k--) {
      const c = add(base, 0, k, 0);
      const b = this.d.blockAt(c);
      if (!b || b.boxes.length === 0) continue;
      const no = this.scaffoldRefusal(c); // (Track RF33: the column's own blocks only)
      if (no) return `descend at ${fmtCell(c)}: ${no}`;
      const f = this.feet();
      if (f?.x !== base.x || f.z !== base.z || f.y !== c.y + 1) {
        // not standing on it (pushed off): dig it from wherever it can be reached
        const r = await this.digStep(c, undefined, epoch);
        if (r !== true) return r;
        this.stats.scaffoldsRemoved++;
        this.lent = Math.max(0, this.lent - 1);
        this.out(c, false);
        continue;
      }
      let r = await this.d.dig(c);
      if (epoch !== this.epoch) return 'interrupted';
      if (!r.ok && r.reason === 'timeout') {
        // Track DR2: a server slow for a tick or a bite under way (the hand holds the food) times a dig out as well: dug
        // again at once (once the bite is done) before the hotbar's wait (11 s stood still twice on the Realm for that)
        for (let i = 0; i < DESCEND_BITE_TICKS && this.d.eating?.() === true; i++) await this.d.waitTicks(1);
        if (epoch !== this.epoch) return 'interrupted';
        this.log.info(`build: descend at ${fmtCell(c)} timed out: digging again at once`);
        r = await this.d.dig(c);
        if (epoch !== this.epoch) return 'interrupted';
      }
      if (!r.ok && r.reason === 'timeout') {
        // Track B21 (decision 0154): the server did not break it in the time the held tool gives: the tool is not the one
        // the dig counted on (a worn pickaxe's replacement pulled while the keeper stacked: the move refused, and no pull
        // for PULL_RETRY_MS). The step's 3 tries fell within 1.5 s, the column was left and the bot fell 12 blocks off it.
        this.log.info(`build: descend at ${fmtCell(c)} timed out again: waiting ${DESCEND_AGAIN_TICKS / 20} s for the hotbar, then digging again`);
        await this.d.waitTicks(DESCEND_AGAIN_TICKS);
        if (epoch !== this.epoch) return 'interrupted';
        r = await this.d.dig(c);
        if (epoch !== this.epoch) return 'interrupted';
      }
      if (!r.ok) return `descend: ${r.reason}`;
      this.stats.scaffoldsRemoved++;
      this.lent = Math.max(0, this.lent - 1);
      this.out(c, false);
      await this.d.waitTicks(2);
      for (let i = 0; i < 30 && !this.d.onGround(); i++) await this.d.waitTicks(1);
    }
    return true;
  }

  /** A column the bot is not standing on: dig its blocks from the ground, top first. */
  private async digColumn(c: { base: Cell; height: number }, epoch: number): Promise<true | string> {
    for (let k = c.height - 1; k >= 0; k--) {
      const p = add(c.base, 0, k, 0);
      const b = this.d.blockAt(p);
      if (!b || b.boxes.length === 0) continue;
      const r = await this.digStep(p, undefined, epoch);
      if (r !== true) return `column: ${r}`;
      this.stats.scaffoldsRemoved++;
      this.lent = Math.max(0, this.lent - 1);
      this.out(p, false);
    }
    return true;
  }
}

/** A place step's cells: its own and the ones its block fills besides (a door's upper half, a bed's head). */
function cellsOf(s: Extract<Step, { op: 'place' }>): Cell[] {
  return [s.pos, ...(s.pl?.extra ?? []).map((e) => add(s.pos, e.offset.x, e.offset.y, e.offset.z))];
}

/** `212 / 640 placed, 3 skipped` */
export function progressLine(r: BuildWork): string {
  const s = r.stats;
  const kind = r.plan.spec.kind;
  const verb = kind === 'clear' ? 'dug' : kind === 'replace' ? 'replaced' : 'placed';
  // Track B22: with the cells a job's sections found in place already (its total counts them: it stays)
  const done = (kind === 'clear' ? s.dug : kind === 'replace' ? s.replaced : s.placed) + (r.found ?? 0);
  // Track B6: the cells `skip missing` left out count as skipped
  const missing = r.plan.refused?.filter((x) => x.reason === MISSING_REASON).length ?? 0;
  return `${done} / ${r.cells ?? r.total} ${verb}, ${s.skipped.length + missing} skipped`;
}

/** Track B34: a build that places blocks (not a clear, not a replace). */
const placeKind = (plan: Plan): boolean => plan.spec.kind !== 'clear' && plan.spec.kind !== 'replace';

/** `4 min`, `40 s` */
export function etaText(s: number | undefined): string | undefined {
  if (s === undefined || !Number.isFinite(s)) return undefined;
  return s < 60 ? `${Math.max(0, Math.round(s))} s` : `${Math.round(s / 60)} min`;
}

export { cellOf };

/**
 * Track RF58: a step that came back done after a pause did what it wanted in the world (runner.ts lateCell): a place's
 * cell holds its block, a dig's cell no block (air, a liquid), a replace's cell its new block.
 */
export function lateLanded(step: Step, nameAt: (p: Cell) => string | undefined): boolean {
  if (step.op !== 'place' && step.op !== 'dig' && step.op !== 'replace') return false;
  const n = nameAt(step.pos)?.replace(/^minecraft:/, '');
  if (n === undefined || n === 'unknown') return false;
  if (step.op === 'dig') return /^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava)$/.test(n);
  return n === (step.op === 'place' ? step.name : step.to).replace(/^minecraft:/, '');
}
