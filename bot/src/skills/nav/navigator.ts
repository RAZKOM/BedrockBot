// goto: plans with A* in segments, drives the InputLoop with a
// PathFollower, and runs the world-changing moves (dig-through, pillar-up, doors) through injected
// actions. See docs/pathfinding.md.
//
//   segments    A search stops at a node / time budget and returns the best partial path; while the
//               body walks it, the next segment is planned from its end (plan-ahead) and spliced on.
//               Searches run in slices of `sliceMs` per tick, so a tick never waits long for the planner.
//               A segment that ends at unloaded world waits for the chunks (not a failure).
//   legs        The path is walked in legs that end before a node with an action: the body stops,
//               the action runs (dig the cells, toggle the door, jump and place), then the next leg.
//   re-plans    on corrections, knockback, teleports, block updates near the remaining path, the end
//               of a partial path, a per-move timeout (2 x the move's estimate + 10 ticks), no progress
//               for `stuckTicks`, a failed action. After `maxFailures` stuck / failed plans:
//               'unreachable'. A failure while not standing safely first retreats to the last safe node.
import { shutOver, shutVerdict } from './shut.ts';
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, Vec3 } from '../../world/types.ts';
import { breakTicksWith } from './baritone/helper.ts'; // the shared break-time lookup
import { sneakFits } from './baritone/moves.ts'; // a goal cell the body fits sneaking
import type { InputLoop, InputLoopState } from '../input/inputLoop.ts';
import { restsOn } from '../input/physics.ts'; // a body the teleport's answer calls grounded that rests on nothing
import { classify, type TerrainClass } from '../terrain/classify.ts';
import type { TerrainSource } from '../terrain/query.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { DEFAULT_THROWAWAY, DIG_REPEATS, DIG_SETTLE_TICKS, breakBlocker, type BreakRules, type NavActions } from './actions.ts'; // DIG_REPEATS, DIG_SETTLE_TICKS
import { MAX_JUMP_RISE, PathSearch, explainStart, findPath, goalUnloaded, handBreakTicks, locateNode, locateStart, perchGoal, type LocatedNode, type PathNode, type PathOptions, type PathResult } from './astar.ts';
import { DEFAULT_COSTS, TICKS, type PathCosts } from './costs.ts'; // DEFAULT_COSTS, PathCosts (dropCheck)
import { PathFollower, PressGuard, yawTowards } from './follower.ts';
import { goalTest, type NavGoal } from './goals.ts'; // NavGoal (every goal type)
import { CROSS_CLEAR, NavGrid, cellKey } from './grid.ts';
import { IRON_DOORS_DEFAULT, OPENER_REACH, OPENER_SERVER_REACH, openerIdle, openerOf, openerText, pulsed, type Opener } from './redstone.ts'; // Track DR1: iron doors
import { closestDistance, cornerDistance } from '../place/place.ts';
import { NavBlacklist, actionKey, goalKey } from './blacklist.ts';
import type { AvoidanceCostFn } from './avoidance.ts';
import { DEFAULT_PLANNER_BUDGETS, PlannerClient, WorkerSearch, plainGoal, type PlannerBudgets, type PlannerWorker, type PlannerWorld, type WorkerPlanOptions } from './worker.ts';
import { MOVEMENT_TIMEOUT_TICKS, OFF_PATH_GRACE_TICKS, PATH_WINDOW_AHEAD, PATH_WINDOW_BACK, distanceFromPath, nodeAt, nodeOverrun, offPathState, skipAhead } from './baritone/executor.ts';
import { corridorState, fineTarget, touches, waypointGoal, type CorridorState } from './corridor.ts'; // following a coarse corridor
import type { CoarseLayer, CoarseMode, CorridorStatus } from '../coarse/types.ts';
import { AirClock, bodyInWater, headUnderWater } from './water.ts';
import { trappedWhy, waterDigConditions } from './digout.ts';
import { RESUME_KEEP_MS, REJOIN_MAX, REJOIN_MS, REJOIN_NODES, WAY_AHEAD, WAY_BACK, clearlyShorter, nearestOnWay, nodeOnWay, wayActions, wayBlocks, wayBroken, wayFrom } from './way.ts';
import { DIG_OUT_MAX_BLOCKS, DIG_WAY_MAX_BLOCKS, DIG_WAY_PRICE, LONG_DIG_PRICE, LONG_DIG_WEIGHT, SHORT_DIG_GOAL, SHORT_DIG_SCALE, SHORT_DIG_WEIGHT, fallsHurt, harmlessFalls, lastResortFalls, longDigOptions, shortDigOptions, type DigWayLevel } from './digway.ts'; // the long and the short dig searches
import { isNaturalTerrain } from '../place/scaffold.ts';
import { fallDetourLine } from '../fall/explain.ts'; // F23: why no fall shortened a way round
import { noHurtFalls } from '../fall/policy.ts'; // Track M12: a goto that takes no fall that hurts
import { nearWay } from './nearway.ts';
import { plural } from '../../core/style.ts';
import { HeldRun, HeldSpots, spotWords } from './held.ts'; // a walk the server holds in place
import { REACH_RULES, causeTag, causeWords, doorWords, fallOnPath, fallWords, goalNeedsPlace, goalSealed, ironDoorPocket, relaxOptions, rulesOnPath, sealedPocket, startDoorBar, type ReachCause, type ReachRule, type RefusedFall } from './reach.ts'; // fallOnPath; fallWords

/** goto options of the navigator. `blacklist`: consult and feed the failure blacklist (default: `any` and `getToBlock` goals). */
export type NavGotoOptions = GotoOptions & { blacklist?: boolean };

/**
 * A walk that ended beside a goal cell nobody stands in arrived (decision 0150 addendum: done, `nextTo`) when the feet
 * stopped within this of the cell's floor centre: next to a block (about 1), beside a fence top (a corner 2.06 off).
 * Farther (under a cell high in the air) it only got near: partly done.
 */
export const NEXT_TO_REACH = 2.5;
/** where a walk beside its goal ended: the reply's note, why the cell cannot be stood on, the feet's distance. */
interface Beside {
  note: string;
  why: string;
  dist: number;
}

/**
 * why a `block` goal's cell cannot be stood on, when the walk ends next to it (GotoOptions.beside).
 * `no entry`, a cell no move ever enters (a portal, fire, a cobweb, a berry bush, powder snow: a hazard with no box).
 */
export type BesideKind = 'solid' | 'no head room' | 'in the air' | 'no entry';
/** an open goal cell is ended under (its own column's node) when that node is at most this many cells below it (the eye 3.9 from the cell's centre at 5: in reach). */
export const BESIDE_AIR_MAX = 5;
/**
 * a `beside` goto whose search from where the body stands goes nowhere with the feet within this of the goal
 * cell's floor centre ends there soon (Navigator.nearNoWay), with a truthful answer (finishShort), not after the ladder.
 */
export const NEAR_END = 8;
/** an end short of the goal's cell with the eye within this of the cell's centre is in reach of it: `ok` with a note (R7's air rule: 5 over a floor). */
export const NEAR_REACH = 3.9;
/** a near end's single-rule "why" searches run with this share of the main budget (they only name the rule). */
const NEAR_SINGLE = 0.25;
/** Track DR2: a plan with no whole way to a goal within this of its start asks about an iron door at once (doorEnd). */
const DOOR_NEAR = 32;
/** an open goal cell whose own column's node has its feet less than this under the cell's floor is that node's cell (a path block's top 0.94). */
const BESIDE_LOW_TOP = 0.5;
/**
 * Track RF53: a plain `block` goal (no `beside`: the walk home, a chore's) whose open cell is over a floor this much or less
 * under the cell's floor (a path block's 0.94, farmland, soul sand, a bottom slab's 0.5) is that floor's node: the body on it
 * stands where it was asked. Before, such a goal was unreachable (Realm check 49: the walk home to a home point over a grass
 * path searched 146 ticks and ended one block off, `0 cells it could be reached from`, while `!goto` to it arrived).
 */
export const LOW_FLOOR_TOP = 0.5;

/** a cell no move enters: a hazard with no box (portal, end portal, end gateway, fire, cobweb, berry bush, powder snow, wither rose); liquids are not. */
function noEntry(c: TerrainClass): boolean {
  return c.boxes.length === 0 && !c.liquid && c.danger;
}

/** the rule a near end's way on would break, as what it needs (`a block placed`; no brackets: the reply wraps the note). */
const NEED_WORDS: Readonly<Record<ReachRule, string>> = {
  protected_area: 'digging in the base, within protectRadius',
  built: 'a built block broken',
  liquid: 'digging beside water or lava',
  gravity: 'digging under sand or gravel',
  falls: 'a fall below fallMargin',
  dig_budget: `more than ${DIG_WAY_MAX_BLOCKS} dug blocks or a slow one`,
  place: 'a block placed',
};
/** why a goto does not do what the rest needs, said after the needs (`, and a goto places none`). */
const NEVER_WORDS: Partial<Readonly<Record<ReachRule, string>>> = {
  built: 'a goto breaks no built block',
  place: 'a goto places none',
};

/** `1 block`, `4.56 blocks`: the distance in a note. */
export function blocksText(n: number): string {
  return `${n} block${n === 1 ? '' : 's'}`;
}

/** why a near end stopped, in words: what the rest of the way needs, or that nothing gets nearer. */
export function shortWhy(c: ReachCause | undefined, fallback?: string): string {
  if (!c) return fallback ?? 'no way nearer';
  switch (c.cls) {
    case 'rule': {
      const never = c.rules.flatMap((r) => NEVER_WORDS[r] ?? []);
      return `the rest needs ${c.rules.map((r) => (r === 'falls' && c.fall ? fallWords(c.fall) : NEED_WORDS[r])).join(' and ')}${never.length ? `, and ${never.join(' and ')}` : ''}`;
    }
    case 'world':
      return 'no walk, swim or dig gets nearer';
    case 'unloaded':
      return 'the world past here is not loaded';
    case 'budget':
      return 'no way nearer found within the searches\' budget';
    case 'door':
      return doorWords(c.door);
  }
}

/** What the navigator needs from the world model. `World` + `worldSource()` provide it. */
export interface NavWorld {
  source: TerrainSource;
  onBlockUpdate(fn: (p: Vec3, before: BlockInfo | undefined, after: BlockInfo) => void): () => void;
  /**
   * a section was (re)placed by a chunk packet (`ChunkStore.onSection`); `reloaded` is true when
   * its column was already loaded, and also once when a column is dropped (`ChunkStore.onColumnUnloaded`:
   * a chunk re-sent after a teleport replaces its column with a fresh unloaded one, and a server-side fill
   * carries changes that never came as block updates). The navigator then drops its grid caches once, on
   * its next tick. A first load has nothing cached. Optional (fakes).
   */
  onSection?(fn: (reloaded: boolean) => void): () => void;
  /**
   * asks the server for the blocks round `p` again (world/repair.ts: a body with no standable node where the server
   * holds it); false when not asked. Optional (fakes).
   */
  repair?(p: Vec3, why: string): boolean;
  /** told when such an answer came (or a run of corrections asked one): `changed` blocks were not what the model had. */
  onRepaired?(fn: (changed: number) => void): () => void;
}

/** The inventory as the navigator reads it (break times with the best tool, throwaway blocks). */
export interface NavInventory {
  readonly slots: readonly ({ name: string; count: number } | null | undefined)[];
  readonly selected: number;
}

export interface NavigatorOptions {
  logger?: Logger;
  /** Ticks without progress before a re-plan (the fallback behind per-move timeouts). Default 40. */
  stuckTicks?: number;
  /** Stuck events / failed plans / failed actions before giving up. Default 3. */
  maxFailures?: number;
  /** Planner options (costs, limits); per-goto flags come from GotoOptions. */
  path?: PathOptions;
  /** Max yaw change per tick while walking. Default 30. */
  maxTurnDeg?: number;
  /** World-changing actions for dig-through, pillar-up and door moves (all optional). */
  actions?: NavActions;
  /** The inventory, for break times with the best hotbar tool and for throwaway blocks. */
  inventory?: () => NavInventory | undefined;
  /** Search time per tick, ms. Default 8. */
  sliceMs?: number;
  /** Node budget of one segment (unless `path.maxNodes`). Default 20 000. */
  segmentNodes?: number;
  /** Search-time budget of one segment in ms (unless `path.maxMs`). Default 100. */
  segmentMs?: number;
  /** Search-time budget of a main plan in ms (the body waits for it; the plan-ahead extends it). Default 40. */
  mainMs?: number;
  /** Plan the next segment once fewer than this many nodes of the current one are left. Default 64. */
  aheadNodes?: number;
  /** Ticks to wait for unloaded chunks at the end of a segment before it counts as a failure. Default 200. */
  unloadedWaitTicks?: number;
  /** Per-move timeout: `factor` x the move's estimated ticks + `margin`. Default 2 and 10. */
  moveTimeout?: { factor: number; margin: number };
  /** extra cost per feet cell, built afresh for every plan (mob / spawner avoidance, nav/avoidance.ts). */
  cellCost?: () => PathOptions['cellCost'];
  /** The base around home: nothing is broken inside (read live each plan; setProtect replaces it). */
  protect?: () => BreakRules['protectedArea'] | undefined;
  /** Ticks added per dug block on top of the break time (read live each plan; setDigPenalty replaces it). */
  digPenalty?: () => number | undefined;
  /** the failure blacklist (default: a new one on this navigator's tick clock, 3 failures, 6000 ticks). */
  blacklist?: NavBlacklist;
  blacklistFailures?: number;
  blacklistTicks?: number;
  /** search budgets in the planner worker (default 500 000 nodes / 2 s main, 60 000 / 300 ms segment). */
  workerBudgets?: Partial<PlannerBudgets>;
  /** the follower sneaks near deep edges (docs/dev/pathfinding.md "Edge sneaking"). Default true. */
  edgeSneak?: boolean;
  // the executor's off-path checks (nav/baritone/executor.ts, docs/dev/pathfinding.md "Off the path")
  /**
   * off-path re-plans, skip-ahead, the snap to the path after a correction / knock / teleport,
   * action overruns. Default true; false is main's behaviour (every such event re-plans).
   */
  offPath?: boolean;
  /** ticks a body 2 to 3 blocks off the path gets to come back before a re-plan. Default 20 (Baritone: 200). */
  offPathGraceTicks?: number;
  /** an action fails once it runs longer than `factor` x its node's cost + `margin` ticks. Default 1 and 100 (Baritone's movementTimeoutTicks). */
  overrun?: { factor: number; margin: number };
  /** abort a running dig (the Digger's cancel) when the navigator gives up on it (dig timeout). */
  cancelDig?: () => void;
  /** the tool filter the Digger uses (worn tools count as an empty hand), so the planned break times match the dig. */
  toolOk?: () => ((item: { name: string; count: number }) => boolean) | undefined;
  /**
   * nav/digout.ts: a body in a pool with no swim exit (or a far longer one) digs a step into the lip
   * and cuts a staircase up a taller bank, under the break rules, on every goto (PathOptions.digOut; needs the
   * dig action). Default true.
   */
  digOut?: boolean;
  /**
   * nav/digway.ts: a goto whose plain search finds no way digs one through natural blocks (at most
   * DIG_WAY_MAX_BLOCKS a goto) before it takes a fall that hurts. Needs the dig action. Default false (the session
   * reads the `digWay` setting, default on). Whatever this says, no planned fall hurts while a harmless way exists.
   */
  digWay?: boolean;
}

export type ReplanReason = 'start' | 'correction' | 'block' | 'partial' | 'stuck' | 'timeout' | 'action' | 'retry' | 'ahead' | 'upgrade' | 'off_path' | 'overrun' | 'corridor'; // off_path, overrun; corridor

/**
 * docs/benchmarks.md: what a goto's tick went to. `walk`: a leg (or a retreat) is followed; `plan`: the body
 * waits for a plan (a main search with nothing to walk, the corridor at the start, the "why" search); `act`: a dig /
 * place / use / close of the path; `wait`: the rest (a hold for a fall, a re-plan's wait, no leg).
 */
export type NavPhase = 'walk' | 'plan' | 'act' | 'wait';

/** every goto of this navigator added up (the benchmark reads it; nothing in the bot does). */
export interface NavTotals {
  gotos: number;
  /** Gotos that ended not ok, by reason. */
  failed: Record<string, number>;
  /** Ticks by phase. */
  ticks: Record<NavPhase, number>;
  distance: number;
  plans: number;
  planMs: number;
  stuck: number;
  moveTimeouts: number;
  corrections: number;
  failures: number;
  retreats: number;
  unloadedWait: number;
  /** Ticks on the ground with sprint held. */
  sprintTicks: number;
}

/** what the coarse layer did for a goto (docs/coarse.md). */
export interface CorridorReport {
  /** Corridor requests made (the start, a change near the corridor, a failed waypoint, the end of a partial one). */
  requests: number;
  /** Waypoints the fine planner could not reach (their portals marked failed). */
  failed: number;
  /** The last corridor: status, legs, blocks, waypoints, search time (ms). */
  status?: CorridorStatus;
  legs?: number;
  blocks?: number;
  waypoints?: number;
  ms?: number;
  /** Waypoints reached. */
  passed: number;
}

export interface PlanRecord {
  reason: ReplanReason;
  tick: number;
  status: PathResult['status'];
  nodes: number;
  expanded: number;
  /** Search time, ms. */
  ms: number;
  /** Ticks the search was sliced over. */
  slices: number;
  /** planned in the worker or in-thread. */
  via?: 'worker' | 'thread';
  /** The search stopped at its node / time budget. */
  limited?: boolean;
  /** the worker's interim answer of a main plan (the body walks it while the search goes on). */
  interim?: boolean;
  /** the final answer of a main plan whose interim answer was walked (spliced in where the two meet). */
  upgrade?: boolean;
  /** a `no_progress` answer (no partial end 5+ blocks from the start). */
  noProgress?: boolean;
  /** The search touched unloaded world. */
  unknown?: boolean;
  /** Track RF60: the search left nodes past its cost or range bound unexpanded (PathResult.bounded). */
  bounded?: boolean;
  /**
   * no search, the kept way walked on from the node the body stands on (`on`), or a rejoin search's way
   * back onto it (`rejoin`). `kept` on a fresh plan searched beside a kept way: `way` the way stayed, `fresh` it replaced it.
   */
  way?: 'on' | 'rejoin';
  kept?: 'way' | 'fresh';
  /** blocks of the path this plan left the goto walking (the plan line's number). */
  blocks?: number;
}

/** What happened during one goto (for tests, metrics and logs). */
export interface GotoReport {
  goal: NavGoal;
  result: SkillResult | undefined;
  /** `any` goal: the member reached (index into `goal.goals`). */
  reached?: { index: number; goal: NavGoal };
  /** blacklist keys skipped when planning (the goal or `any` members). */
  skipped?: string[];
  /** keys this goto's failure put on the blacklist. */
  blacklisted?: string[];
  ticks: number;
  /** Distance the body moved (sum of per-tick displacements), blocks. */
  distance: number;
  corrections: number;
  motions: number;
  plans: PlanRecord[];
  /** Segments walked (main plans + spliced plan-aheads). */
  segments: number;
  stuck: number;
  /** Per-move timeouts (part of `stuck`). */
  moveTimeouts: number;
  failures: number;
  /** ticks the follower sneaked (edge sneaking, holding on a ladder). */
  sneakTicks?: number;
  /** Ticks spent sprinting. */
  sprintTicks: number;
  /** Longest time one tick spent in the navigator (planning slices included), ms. */
  maxTickMs: number;
  /** Total search time, ms. */
  planMs: number;
  /** Actions run (and failed). */
  actions: { dig: number; use: number; place: number; close: number; failed: number };
  /** Retreats to the last safe node. */
  retreats: number;
  /** Ticks spent waiting for unloaded chunks. */
  unloadedWait: number;
  /** ticks the goto held for a block on its only fall to pass (startHold). */
  held?: number;
  /** main plans started from a perch (a fence's top: astar `locatePerch`). */
  perchStarts?: number;
  /** ticks waited with no start node while the body was still in the air (SETTLE_TICKS at most). */
  settleTicks?: number;
  /** of `perchStarts`, those from a low perch (NavGrid.lowPerch: the body held crouched under an eave). */
  lowStarts?: number;
  /**
   * the goal's cell is a perch (a fence's top): `on` the walk ended on it, `beside` next to it (`perchRing`: no
   * way onto it), with the distance from the body's feet to the top's centre at the end.
   */
  perchGoal?: { end: 'on' | 'beside'; on: string; dist?: number };
  /**
   * a `block` goal nobody stands in, walked to next to it (GotoOptions.beside): the kind (`solid`, `no head
   * room`, `in the air`), what is in the cell, and the distance from the body's feet to the cell's floor centre at the end.
   */
  beside?: { kind: BesideKind; what: string; dist?: number };
  /**
   * a `beside` goto that ended short of the goal's cell (finishShort): the feet's distance from the cell's floor
   * centre, the eye's from its centre, `within` (the eye within NEAR_REACH: an `ok` with a note), and why it stopped.
   */
  short?: { dist: number; eye: number; within: boolean; why: string };
  /** the ticks from the first near end (nearNoWay: the body stood where no search got it nearer) to the answer. */
  nearTicks?: number;
  /** worker answers spliced into the path being walked, and answers dropped as stale (blocks changed near them). */
  upgrades?: number;
  stale?: number;
  /** off-path re-plans, legs restarted at the node the body stands in (skip-ahead; after a correction / knock / teleport), action overruns. */
  offPath?: number;
  skips?: number;
  snaps?: number;
  overruns?: number;
  /** ways the long dig search found and the goto walked (a partial one only towards a corridor waypoint). */
  longDigPlans?: number;
  /** ways the short dig search found and the goto walked (digway.ts SHORT_DIG_GOAL). */
  shortDigPlans?: number;
  /** the goto found its body shut in and planned with the dig way's DIG_OUT_MAX_BLOCKS (digOutShutIn). */
  shutIn?: boolean;
  /** the goal's cells lay in a pocket no goto digs into (reach.ts goalSealed): the cells flooded; the goto ended there (sealedEnd). */
  sealed?: number;
  /** the goal's cells only a placed block reaches and the goto may not place (reach.ts goalNeedsPlace): the nodes flooded; the goto ended there (placeEnd). */
  placeOnly?: number;
  /** why a failed goto failed (the planner's own words: `no path (exhaustive search, 1708 nodes expanded)`), for the glide-down line. */
  why?: string;
  /** doors / hatches that stayed open behind the body (two close clicks failed; not a goto failure). */
  closeFailed?: number;
  /** the coarse corridor followed, when the goal was far enough to ask for one. */
  corridor?: CorridorReport;
  /** the goto ended at once: the last gotos from where the body stands all ended held (nav/held.ts). */
  heldRefused?: boolean;
}

interface Search {
  s: PathSearch | WorkerSearch;
  /** the goal searched: a corridor waypoint (`wp` its index) or the goto's plan goal. */
  goal: NavGoal;
  wp?: number;
  /** 'upgrade' = a worker main plan whose interim answer is being walked. */
  kind: 'main' | 'ahead' | 'upgrade';
  via: 'worker' | 'thread';
  reason: ReplanReason;
  tick: number;
  slices: number;
  /** the long dig search (digway.ts LONG_DIG_WEIGHT). */
  long?: boolean;
  /** a short walk that digs (digway.ts SHORT_DIG_GOAL): the walk within the near bound, or the short dig search. */
  short?: 'walk' | 'dig';
  /** the body waits for the final answer (no interim walked: the last two finals did not meet their interim paths, or the long dig search). */
  noInterim?: boolean;
  /** a near end's search (PathOptions.nearEnd). */
  near?: boolean;
  /** a rejoin search back onto a kept way (any of its nodes `lo` to `hi`); its way and the kept way's rest are walked. */
  rejoin?: { way: KeptWay; lo: number; hi: number };
  /** a fresh plan searched while a kept way is walked: it replaces the way only when clearly shorter (way.ts clearlyShorter). */
  keep?: true;
}

/** where the kept way came from. */
type WaySource = 'handed' | 'resumed' | 'own';

/** a whole way kept (the path, whether it ends at the goal, where it came from, the node to look from). */
interface KeptWay {
  path: PathNode[];
  whole: boolean;
  source: WaySource;
  from: number;
}

/** the "why unreachable" searches of a goto about to give up (nav/reach.ts). */
interface ExplainRun {
  /** The options the goto planned with at its last level (the owner's rules). */
  owner: PathOptions;
  start: LocatedNode;
  /** 'all': every rule lifted; 'single': the rules in `queue` lifted one at a time. */
  stage: 'all' | 'single';
  /** The rules the running search lifts. */
  cur: readonly ReachRule[];
  queue: ReachRule[];
  /** The rules the path found with every rule lifted breaks (`rulesOnPath`). */
  used: ReachRule[];
  /** the worst fall the owner's policy refuses on a path found with `falls` lifted (`fallOnPath`), for the reply. */
  fall?: RefusedFall;
  search: Search;
  searches: number;
  /** The searches run with BIG_SEARCH x the main budget (the one with every rule lifted was cut by its budget). */
  big: boolean;
  /** The goal is in unloaded world and the owner's rules closed the loaded world round the body: a way to the frontier is the way. */
  frontier: boolean;
  /** a near end's single-rule search: NEAR_SINGLE x the main budget. */
  small?: boolean;
  /** Track RF55: single rules with no search: the goal stays closed off with each lifted alone (sealedWith). */
  skipped?: number;
}

/** What one "why" search asks (ExplainRun's fields it reads). */
type ExplainAsk = Pick<ExplainRun, 'owner' | 'start' | 'cur' | 'big' | 'frontier' | 'small'>;

interface ActionRun {
  kind: 'dig' | 'use' | 'place' | 'close';
  /** Path index of the node the action is for (close: the node the body stopped on). */
  node: number;
  queue: Vec3[];
  axis: 0 | 2;
  /** The running action call, if any. */
  pending: boolean;
  result: SkillResult | undefined;
  /** Waiting for the door state after a use. */
  waitClear: { p: Vec3; want: boolean; since: number } | undefined;
  placed: boolean;
  started: number;
  timeout: number;
  // a dig action keeps its whole break list in `queue` (a falling stack refills a dug cell)
  /** The cell being dug. */
  current: Vec3 | undefined;
  /** No dig before this tick (a gravity block above the last dug cell is landing). */
  settleUntil: number;
  /** The final settle wait (allowGravityAbove: a stack already in the air lands after the last dig) has run. */
  settled: boolean;
  /** Dig calls made. */
  digs: number;
  /** a failed close was clicked again once. */
  retried?: boolean;
  /** Track DR1: the lever is being flipped back: its door stayed shut (the action then fails). */
  undo?: boolean;
  /** a dig from water waits for the head to come out of the water since this tick. */
  headSince?: number;
  /** Track RF29: the wait at a pen gate (GateGuard) began at this tick; `gateOk`: it may open; `gateWho`: what stood at it. */
  gateSince?: number;
  gateOk?: boolean;
  gateWho?: string;
  /** Track RF29: a guarded gate's close: the tick the walk saw it open. */
  openedAt?: number;
}

/** Track DR1: a lever this goto flipped on to open an iron door / trapdoor: flipped back once the body is through. */
interface LeverFlip {
  lever: Opener;
  /** the door's lower half / the hatch cell (the move's `use` entry, its opener `by` with it). */
  door: Vec3;
  axis: 0 | 2;
  hatch: boolean;
  /** flipped back (or the door shut again). */
  back: boolean;
  /** a line said it stays on. */
  told: boolean;
}

interface DoorToClose {
  p: Vec3;
  axis: 0 | 2;
  /** Path index of the first node out of the door cell. */
  closeAt: number;
  /** Track RF29: a fence gate a GateGuard watches: the tick the walk saw it open. */
  openedAt?: number;
}

interface Active {
  goal: NavGoal;
  /** the goal the searches use (an `any` without its blacklisted members) and its members' indices in `goal.goals`. */
  planGoal: NavGoal;
  members: number[] | undefined;
  useBlacklist: boolean;
  lastMain: PathResult['status'] | undefined;
  /** the goto's partial plans led back and forth (no way on in the loaded world, as an exhaustive `none`). */
  looped: boolean;
  /**
   * a level's search ended an exhaustive `none` that touched no unloaded world: the loaded world round the body is closed
   * and the goal is not in it. The falls that hurt (level 2) then plan within a near walk's bound (closedBound).
   */
  closed?: boolean;
  opts: Required<Omit<GotoOptions, 'way' | 'resume' | 'maxWay' | 'digWay' | 'maxWalk' | 'gateForce' | 'partialUnder' | 'urgent' | 'gateWait'>> & Pick<GotoOptions, 'maxWay' | 'digWay' | 'maxWalk' | 'gateForce' | 'partialUnder' | 'urgent' | 'gateWait'>;
  pathOpts: PathOptions;
  path: PathNode[];
  status: PathResult['status'] | undefined;
  legFrom: number;
  legTo: number;
  follower: PathFollower | undefined;
  guard: PressGuard;
  replan: ReplanReason | undefined;
  waitUntil: number;
  t: number;
  /** Progress timeout (2026-10-30): the best straight-line distance to the goal point so far and the tick it was set. */
  bestGoalDist: number;
  goalProgressTick: number;
  search: Search | undefined;
  /** No plan-ahead until the next main plan (the last one made no progress). */
  aheadBlocked: boolean;
  action: ActionRun | undefined;
  passedAbs: number;
  passTick: number;
  /** Path index of the node the follower aims at (pure pursuit), for the per-move timeout. */
  aimAbs: number;
  lastSafe: LocatedNode | undefined;
  retreat: { until: number } | undefined;
  /** ticks waited with no start node while the body was in the air (SETTLE_TICKS at most a goto). */
  settled: number;
  /** the body's feet at the goto's first tick (nav/held.ts). */
  start: Vec3 | undefined;
  /** the corrections in a row at about one spot (nav/held.ts). */
  heldRun: HeldRun;
  /** the blocks round a body with no standable node were asked again (once a goto), and the failures counted there. */
  repairAsked: boolean;
  startFails: number;
  /**
   * the `block` goal's cell is a perch (a fence's top: astar `perchGoal`), looked at once at the first plan
   * (null: it is not). `ring`: the walk ends next to it (`perchRing`), no step or jump onto it being there or found.
   */
  perchGoal?: { x: number; y: number; z: number; feet: number; on: string; enter: boolean; ring: boolean; block: Vec3; low?: true } | null;
  /**
   * the `block` goal's cell cannot be stood on and the walk ends next to it (GotoOptions.beside), looked at once
   * before the first plan (null: not such a goal, or the goto has no `beside`; undefined: not looked at yet).
   */
  beside?: { x: number; y: number; z: number; kind: BesideKind; what: string; why: string; ring?: true } | null;
  /**
   * nearNoWay: the tick a search from where the body stands first went nowhere near the goal's cell; from then
   * on no bigger search, one search with the last level's options, then the answer.
   */
  near?: number;
  /** the next main plan is the near end's search (PathOptions.nearEnd at the last level). */
  nearSearch?: boolean;
  /** the main budget's share of the next worker search (a near end's single-rule "why" searches). */
  scale?: number;
  noBreak: Set<number>;
  /** Pillar / door cells (cellKey) whose action failed during this goto: not planned again. */
  noAction: Set<number>;
  /** Failed pillar places during this goto (2: no more pillaring in this goto). */
  placeFailures: number;
  /** Cells our own actions change: their block updates do not trigger re-plans. */
  ownCells: Set<number>;
  doors: DoorToClose[];
  /** hatches (trapdoors in floors / ceilings) this goto opened, to close behind (closeTrapdoors). */
  hatches: Vec3[];
  /** Track DR1: levers this goto flipped on (flipped back behind the body, also after a re-plan). */
  levers: LeverFlip[];
  /** Path index up to which the nodes' actions have run (their moves are plain walks now). */
  actedUpTo: number;
  unloadedTicks: number;
  bestProgress: number;
  lastProgressTick: number;
  lastPos: Vec3 | undefined;
  /** Why the last plan / failure went wrong (for the "unreachable without a segment" WARN line). */
  why: string | undefined;
  /**
   * The start node (cellKey), world generation and planner (worker / in-thread) of the last plan that went
   * nowhere (no_progress, all loaded, its full budget): not searched again unchanged by the same planner.
   */
  noProgress: { key: number; gen: number; via: Search['via']; wp: number | undefined; level: DigWayLevel; load?: number } | undefined;
  /**
   * Track PF2: the last no-progress search that touched unloaded world and waited for chunks (start node, level,
   * waypoint, sections seen): the same search again with no section come since is not waited for again.
   */
  unloadedSame: { key: number; gen: number; load: number; wp: number | undefined; level: DigWayLevel } | undefined;
  /**
   * nav/digway.ts: 0 the plain walk with no fall that hurts; 1 the dig way (natural blocks dug, still no
   * fall that hurts); 2 the falls that hurt (and the dig way when it is on). A level is planned only after the one
   * before it found no way.
   */
  level: DigWayLevel;
  /** blocks the dig way has dug in this goto. */
  dug: number;
  /** blocks the body was inside that this goto dug out (INSIDE_DIG_MAX); `insideDig` while one is being dug. */
  insideDigs?: number;
  insideDig?: boolean;
  /**
   * digway.ts DIG_OUT_MAX_BLOCKS: the body is shut in: every level's search ended in an exhaustive `none`
   * over loaded world, so the dig way's budget is DIG_OUT_MAX_BLOCKS for the rest of this goto.
   */
  shutIn: boolean;
  /**
   * nav/reach.ts: the next main plan runs with BIG_SEARCH x the worker's budgets (a search cut by its budget
   * with no progress is no answer: it is asked again, bigger, before it counts); the (node, level, waypoint) keys
   * that had their bigger search.
   */
  big: boolean;
  bigTried: Set<string>;
  /**
   * digway.ts LONG_DIG_WEIGHT: the next main plan is the long dig search (weighted, digs at their time); the
   * (node, level, waypoint) keys that had theirs.
   */
  long: boolean;
  longTried: Set<string>;
  /**
   * digway.ts SHORT_DIG_GOAL: the start nodes (cellKey) whose short steps found no way (the walk within the near
   * bound, then the short dig search); `shortDig` the node whose short dig search is the next main plan, and its bound in blocks.
   */
  shortTried: Set<number>;
  shortDig?: { key: number; r: number };
  /** reach.ts goalSealed: the start nodes (cellKey) whose no-way answer had the goal's pocket flooded (sealedEnd). */
  sealedTried: Set<number>;
  /** Track DR2: reach.ts ironDoorPocket: the start nodes (cellKey) it was asked from (doorEnd). */
  doorTried: Set<number>;
  /** reach.ts goalNeedsPlace: the start nodes (cellKey) it was asked from; `placeOnly` its nodes once it said yes (placeEnd). */
  placeTried: Set<number>;
  placeOnly?: number;
  /** placeEnd: the start nodes (cellKey) a walk as near as it gets was asked from (once each). */
  placeNear: Set<number>;
  /** the next main plan walks no interim answer (two final answers in a row did not meet their interim paths). */
  noInterim: boolean;
  /** found final answers in a row that did not meet their interim path (from 2: `noInterim`). */
  unmetFinals: number;
  /** chunk columns (cx * 65536 + cz, low 16 bits) with a block change the goto's own actions made, by tick. */
  ownChunks: Map<number, number>;
  /** the "why unreachable" searches under way (GotoOptions.explain, nav/reach.ts); `explained` once they ran; `cause` their answer. */
  explain: ExplainRun | undefined;
  explained: boolean;
  /** ways the "why" search found that break no rule, walked instead of answering `budget` (OPEN_WALKS a goto). */
  openWalks: number;
  /** the last open way, walked when the weighted search after it goes nowhere (adoptOpenWay). */
  openPath?: PathNode[];
  cause: ReachCause | undefined;
  /** the goto holds for a block on its only fall to pass (startHold); `heldTicks` the ticks held so far. */
  hold: FallHold | undefined;
  heldTicks: number;
  /** partial plans this goto walked to a frontier end (PathOptions.frontier). */
  frontierLegs: number;
  /** the start cells of the partial main plans this goto walked (cell:level): a partial plan that ends on one is a loop. */
  partialFrom: Set<string>;
  /** ticks this goto waited for chunks on such a loop at unloaded world (never reset: at most `unloadedWaitTicks` a goto). */
  loopWaited: number;
  /** partial off-path re-plans this goto made from each start cell (cell:level): `OFF_PATH_LOOP` from one cell is a loop. */
  offPathFrom: Map<string, number>;
  /** ticks in a row the body was 2 to 3 blocks off the path; the tick of a correction / knock / teleport whose path check is pending. */
  ticksAway: number;
  recheck: number | undefined;
  /** the coarse corridor being followed (undefined: none asked for, none found, or dropped: the raw goal as before). */
  corridor: CorridorState | undefined;
  /** a corridor request is in flight (asked at tick `corridorAt`); chunks near the corridor changed since. */
  corridorPending: boolean;
  corridorAt: number;
  corridorDirty: boolean;
  /** waypoints the fine planner failed to reach; past CORRIDOR_MAX_FAILURES no corridor is asked for again. */
  corridorFailures: number;
  /**
   * way.ts: `a.path` is a whole way kept (it ends at the goal, or is a handed way that ends near it): a
   * re-plan after a correction or off the path walks on along it or rejoins it. Undefined: the path is a partial plan.
   */
  way: { whole: boolean; source: WaySource } | undefined;
  /** a handed way (GotoOptions.way, or a resume's kept way) the first plan looks at. */
  handed: KeptWay | undefined;
  report: GotoReport;
  finish: (r: SkillResult) => void;
}

const DIG_TIMEOUT = 600;
/** ticks a dig from water waits for the head to come out of the water before the step is given up. */
const DIG_HEAD_WAIT = 40;
const ACTION_TIMEOUT = 100;
const DOOR_WAIT = 40;

/**
 * Track RF29 (skills/food/gate.ts, docs/dev/food.md "Pens"): what a walk asks at a fence gate before it opens it (a walk
 * with closeDoors at every gate, any walk at a pen's), and tells when it saw it open and shut again.
 */
export interface GateGuard {
  /** what keeps the gate at p shut now (`a sheep 1.2 from it`: a pen's animal at it), or undefined: it may open. */
  crowd(p: Vec3): string | undefined;
  /** the gate at p is a pen's: a walk without closeDoors closes it behind too, and waits as one with it. */
  pen?(p: Vec3): boolean;
  /** the walk stands at the gate at p, about to open it (once a gate a walk): a food that tempts animals out of the hand. */
  arrive?(p: Vec3): void;
  /** the walk gave up on the gate at p, still crowded after GATE_WAIT. */
  gaveUp?(p: Vec3, who: string): void;
  /** the walk saw the gate at p open. */
  opened?(p: Vec3): void;
  /** the walk saw the gate at p shut again after `ticks` open. */
  closed?(p: Vec3, ticks: number): void;
  /** a hostile near the gate at p, in words: a clear gate is gone through with the hand as it is (no arrive). */
  threat?(p: Vec3): string | undefined;
  /**
   * Track RF64: the bot's own real danger in words (low health, a creeper's fuse lit in reach): only this opens a crowded
   * gate at once. An urgent walk or a hostile near (`threat`) waits at a crowded gate like any walk.
   */
  danger?(): string | undefined;
}
/** Track RF29: ticks a walk waits at a crowded pen gate (GateGuard.crowd) before it ends `gate_crowded` (or opens it: gateForce). */
export const GATE_WAIT = 100;
/**
 * Track RF29: a gate is closed behind as soon as the body's centre is this far past the gate cell's middle along the
 * crossing (the shut gate's box is 0.25 thick round it, the body 0.6 wide: 0.43 clears it, and the server reads the
 * body a tick behind, up to 0.28 at a sprint), not after the walk stopped on the next cell's centre (1.0).
 */
export const GATE_THROUGH = 0.75;
/** a hatch is closed behind only from a node whose eye (feet + 1.62) is within this of its centre (UseSkill reach: 5 to its closest point). */
const HATCH_CLOSE_REACH = 4.5;
const EYE = 1.62;
const BODY_HEIGHT = 1.8;
/** the first main plan waits this long for the corridor asked at the start (the search runs in slices; 500 ms is its default budget). */
const CORRIDOR_WAIT_TICKS = 12;
/** a corridor is re-planned after a change near it at most this often (ticks). */
const CORRIDOR_REPLAN_TICKS = 60;
/** a plan waits this long for the blocks asked again round a body with no standable node (the answer takes 1 to 3 ticks). */
const REPAIR_WAIT_TICKS = 10;
/**
 * ticks a drop into a node beside lava adds to its move's estimate for the move timeout: the follower creeps
 * off that edge at 0.05 a tick with one forward press every 8 ticks (follower.ts creepsInto), up to 1.2 blocks, about 60
 * ticks, and the timeout (2 x the estimate + 10) gave the 1-block drop 34: it timed out while the body was going over
 * the edge, and the retreat took it back up (the cave fixture, the landing probe's way down a stair of drops by lava).
 */
export const DROP_CREEP_TICKS = 30;
/** the bigger search's budget, x the worker's main budget (2 s, 500 000 nodes: 8 s, 2 000 000). */
export const BIG_SEARCH = 4;
/** "why unreachable" searches a goto runs at most (every rule lifted, then single rules). */
export const EXPLAIN_MAX_SEARCHES = 5;
/** ways a goto walks that its "why" search found breaking no rule (walkOpenWay). */
export const OPEN_WALKS = 2;
/**
 * ticks a goto holds at most (all its holds together) for a block on its only fall to pass (a hostile near,
 * burning, the health not sent yet, a landing refused lately) before it reports unreachable: 30 s.
 */
/**
 * Track RF38, docs/dev/pathfinding.md "Farmland": the price (ticks, out of the bound) of a landing on farmland that may
 * trample it (PathOptions.farmlandDropCost), on every walk but the farmer's (avoidFarmlandDrops: none at all). 200
 * ticks is about 56 blocks of sprint: a way round a field that long is taken first. With none the walk lands, and the
 * farmland watch (skills/farm/trample.ts) tills and plants a trampled cell again.
 */
export const FARMLAND_DROP_COST = 200;
export const FALL_HOLD_TICKS = 600;
/** ticks the block must stay away before the hold ends and the goto plans again (a hostile on the 16-block line). */
export const FALL_HOLD_CLEAR = 20;
/**
 * ticks a goto waits at most (in all) with no start node while the body is in the air, before a failure counts:
 * 2 s, the time the three failures took before. A free fall from rest lands from 1.5 blocks in 7 ticks, from 3 in 10, from
 * 16 in 23 and from 48 in 40 (physics.ts: gravity 0.08, drag 0.98); a body that is in the air longer than that is in a
 * fall the FallGuard handles, not settling. The look is repeated every SETTLE_STEP ticks.
 */
export const SETTLE_TICKS = 40;
/** ticks between two looks for the start node while the body settles. */
const SETTLE_STEP = 2;
/** digInside: blocks the body is inside that one goto digs out at most (its feet and its head cell). */
export const INSIDE_DIG_MAX = 2;
/** ticks a goto waits for that dig before it looks for its start again (the dig's answer cuts it short). */
const INSIDE_DIG_WAIT = 60;
/** the hold reads the live fall policy every this many ticks. */
const FALL_HOLD_EVERY = 5;

/** a goto holding for a block on its only fall to pass (Navigator.startHold). */
interface FallHold {
  /** Tick the hold began and the last tick it may last. */
  since: number;
  until: number;
  /** The cause it would have ended with (rule falls and its fall). */
  cause: ReachCause;
  fall: RefusedFall;
  /** Ticks the block has been away in a row. */
  clear: number;
  /** The block it waits for, in words (the first one seen). */
  why: string;
}
/** the heuristic's weight of a goto's searches after an open way (walkOpenWay). */
export const OPEN_WEIGHT = 3;
/**
 * the goal a walk to a perch goal ends at when no move goes onto it: next to it, as a dig or a chest is
 * walked to (getToBlock: one of the 8 columns round it with the block at the feet or the head, in
 * reach, a face of it turned to the eye). Not a radius: a cauldron's inside is 0.31 over the floor, and a radius that
 * takes a fence's corner (2.06 from its top) took a column two blocks from the cauldron.
 */
function perchRing(pg: { x: number; y: number; z: number; block: Vec3 }): NavGoal {
  // a top in the goal's own cell (a cauldron's inside): next to that block. A top over the block below (a fence's):
  // next to the goal's cell, the air over the fence, with no face asked (it has none). That takes a side cell at the
  // fence's level (the ground beside a post) and one at the goal's level (a deck the post stands in: on the block's
  // own goal, a side cell over the block is never done, and a walk switched there by a failure had no end at all)
  if (pg.block.y === pg.y) return { type: 'getToBlock', p: { ...pg.block }, high: 0 };
  return { type: 'getToBlock', p: { x: pg.x, y: pg.y, z: pg.z }, face: false, high: 0 };
}

/** The coarse modes a goto's corridors plan in (the modes a failed waypoint's portal is marked for). */
function corridorModes(o: GotoOptions): CoarseMode[] {
  return o.allowBreak ? ['walk', 'mine'] : ['walk'];
}
/** the body is between the pillar moves of its path (the next node is one, or the one it stands on is and more follow). */
function midPillar(a: Active): boolean {
  const next = a.path[a.passedAbs + 1];
  return next?.move === 'pillar' || (a.path[a.passedAbs]?.move === 'pillar' && next !== undefined && next.y > a.path[a.passedAbs]!.y);
}

/** the path ahead of the body still has blocks to dig (a dug way under way). */
function midDig(a: Active): boolean {
  for (let i = Math.max(0, a.passedAbs + 1); i < a.path.length; i++) if (a.path[i]!.act?.dig?.length) return true;
  return false;
}

/** a chunk column's key for Active.ownChunks. */
function chunkColumnKey(cx: number, cz: number): number {
  return cx * 65536 + (cz & 0xffff);
}

/** a coarse change in a chunk whose own block change is at most this many ticks old is the goto's own. */
const OWN_CHANGE_TICKS = 2;

/** frontier legs a goto walks at most (PathOptions.frontier). */
export const FRONTIER_MAX_LEGS = 6;
/** partial off-path re-plans from one start cell (one level) after which the goto counts it as no progress. */
export const OFF_PATH_LOOP = 6;
/** failed waypoints before the goto stops asking for corridors (the raw goal as before). */
const CORRIDOR_MAX_FAILURES = 3;

export class Navigator {
  readonly grid: NavGrid;
  /** The world-changing actions this navigator can run (tests check e.g. `nav.actions.place`). */
  readonly actions: NavActions;
  private readonly loop: InputLoop;
  private readonly log: Logger;
  private readonly stuckTicks: number;
  private readonly maxFailures: number;
  private readonly pathOpts: PathOptions;
  private readonly maxTurn: number;
  private readonly inventory: (() => NavInventory | undefined) | undefined;
  private readonly sliceMs: number;
  private readonly segmentNodes: number;
  private readonly segmentMs: number;
  private readonly mainMs: number;
  private readonly aheadNodes: number;
  private readonly unloadedWaitTicks: number;
  private readonly moveTimeout: { factor: number; margin: number };
  /** the executor's off-path checks (NavigatorOptions.offPath), settable for measurements. */
  offPath: boolean;
  private readonly offPathGrace: number;
  private readonly overrun: { factor: number; margin: number };
  private readonly cancelDig: (() => void) | undefined;
  private readonly toolOk: NavigatorOptions['toolOk'];
  private active: Active | undefined;
  private readonly unsubs: (() => void)[] = [];
  /** NavWorld.repair: the blocks round the body asked again. */
  private repairAsk: ((p: Vec3, why: string) => boolean) | undefined;
  /** the coarse layer (attachCoarse) and the distance from which a goto asks it for a corridor. */
  private coarse: { layer: CoarseLayer; minBlocks: () => number; off: () => void } | undefined;
  /** Report of the last goto (also while it runs). */
  lastReport: GotoReport | undefined;
  /** every goto added up (benchmarks). */
  readonly totals: NavTotals = { gotos: 0, failed: {}, ticks: { walk: 0, plan: 0, act: 0, wait: 0 }, distance: 0, plans: 0, planMs: 0, stuck: 0, moveTimeouts: 0, corrections: 0, failures: 0, retreats: 0, unloadedWait: 0, sprintTicks: 0 };
  /** the way the last interrupted goto was walking (its goal as JSON), for its resume (GotoOptions.resume). */
  private lastWay: { goal: string; path: PathNode[]; whole: boolean; at: number } | undefined;
  /** the `cellCost` option, settable after construction (the survival kit installs avoidance). */
  cellCost: NavigatorOptions['cellCost'];
  /** planner cost overrides read live each plan (the End: `maxDrop` 1, no irreversible drops; world/dimension.ts). */
  costsOverride: (() => Partial<NonNullable<PathOptions['costs']>> | undefined) | undefined;
  /** the long-fall policy read live each plan (skills/fall: health, armour, the water bucket, settings); undefined = no drops deeper than maxDrop. */
  fallPolicy: (() => PathOptions['falls']) | undefined;
  /** health + absorption now (the "why unreachable" search with the fall rule lifted lets a fall cost all but 1 HP); undefined: 20. */
  health: (() => number) | undefined;
  /** re-plans wait while this is true (a clutch's water and its flow around the landing are not gone yet). */
  holdPlans: (() => boolean) | undefined;
  /**
   * the server's air supply (0..300 ticks; MobTracker.selfAir), read at each plan; undefined (or a getter
   * returning undefined) = the navigator's own clock (`airClock`: down 1 a tick with the head under water).
   */
  air: (() => number | undefined) | undefined;
  /** the local air estimate, stepped every tick (nav/water.ts). */
  readonly airClock = new AirClock();
  /** the follower holds still while this is true (a clutch's water is being picked up). */
  pauseFollow: (() => boolean) | undefined;
  /** a planned drop deeper than 3 still holds (the live fall policy); false stops the body and re-plans. */
  dropCheck: ((from: PathNode, to: PathNode, costs: PathCosts) => boolean) | undefined;
  /** ticks a goto may hold for a block on its only fall to pass (0: never, the behaviour before). */
  fallHoldTicks = FALL_HOLD_TICKS;
  /** ticks a goto waits for an airborne body to settle before "no standable node" counts (0: the behaviour before). */
  settleTicks = SETTLE_TICKS;
  /** a body on a perch (a fence's top) plans from it (false: the behaviour before, for the tests' before and after). */
  perch = true;
  /** a goal on a perch (a fence's top) is walked onto or next to (false: the behaviour before, for the tests). */
  perchGoals = true;
  /**
   * a body held crouched on a top under less than 1.8 of head room (a fence under an eave) plans from it, and
   * such a top as a goal ends next to it (false: the behaviour before, for the tests).
   */
  lowPerch = true;
  /**
   * a `beside` goto ends near its goal soon with a truthful answer (nearNoWay, finishShort), a cell no move enters
   * ends next to it, R7's node under an air cell falls back to next to it, a cell over a top just under its floor is that
   * top's node (false: the behaviour before, for the tests).
   */
  nearEnds = true;
  /** nav/way.ts: a handed way is walked, a kept way rejoined, a resume walks on along its way (false: the behaviour before, for the bench). */
  keepWays = true;
  /** digway.ts SHORT_DIG_GOAL: a short walk that digs plans the walk within the near bound, then the short dig search (false: the behaviour before, for the tests). */
  shortDigs = true;
  /** reach.ts goalSealed: a goto that digs anyway ends at its first no-way answer when its goal is sealed off (false: the behaviour before, for the tests). */
  sealedEnds = true;
  /** reach.ts goalNeedsPlace: a goto that may not place ends at its first no-way answer when only a placed block reaches its goal (false: the behaviour before, for the tests). */
  placeEnds = true;
  /** docs/coarse.md "The ground corridor": a long walk's corridor follows the ground (false: the volume graph's alone, the behaviour before, for the tests). */
  groundCorridors = true;
  private protect: NavigatorOptions['protect'];
  /** cells (cellKey) no goto may dig while a job holds them (a quarry's stair treads); every goto's noBreak starts with them. */
  readonly keptCells = new Set<number>();
  private digPenalty: NavigatorOptions['digPenalty'];
  /** failed goals / `any` members / action cells, skipped for a while (nav/blacklist.ts). */
  readonly blacklist: NavBlacklist;
  /** ticks seen by this navigator (the blacklist's clock). */
  private clock = 0;
  /** gotos that ended held from one spot (nav/held.ts): the next from there ends at once for a while. */
  readonly heldSpots = new HeldSpots();
  /**
   * Track RF60 (Realm check 56): the cell the last goto judged shut in (nav/shut.ts), the places it holds and the tick it
   * was judged (Date.now() ms): the bow takes no walk to a place with a line from there (shut in a pocket it chose one 5 times in 25 s,
   * each walk failing at once). Callers compare it with the body's cell and its age.
   */
  shutCell: { x: number; y: number; z: number; places: number; at: number; door?: string } | undefined;
  /** nav/held.ts: a goto the server holds in place ends, and so do gotos from a spot the last ones were held at (false: the behaviour before, for the tests). */
  heldEnds = true;
  /** the planner worker (attachPlanner), its thread count setting and budgets. */
  planner: PlannerClient | undefined;
  plannerThreads: () => number = () => 0;
  readonly workerBudgets: PlannerBudgets;
  /** edge sneaking (NavigatorOptions.edgeSneak), settable for measurements. */
  edgeSneak: boolean;
  /** Baritone's way with a gravity block over a dug cell (PathOptions.allowGravityAbove; also `path.allowGravityAbove`). Default off: the owner's rule. */
  allowGravityAbove = false;
  /** dig out of water when no swim exit is worth it (NavigatorOptions.digOut), settable. */
  digOut: boolean;
  /** the dig way when no plain way exists (NavigatorOptions.digWay), read at every plan; settable (the session: setting `digWay`). */
  digWay: () => boolean;
  /** Track DR1: iron doors and trapdoors are passed with their own openers (PathOptions.ironDoors), read at every plan; settable (the session: setting `ironDoors`). */
  ironDoors: () => boolean = () => IRON_DOORS_DEFAULT;
  /**
   * Track RF53: a door or gate a walk opens is closed behind it when the walk's options say nothing (GotoOptions.closeDoors), read
   * at every goto; the session sets it from the setting `closeDoors`, so every walk follows it whoever asks for the walk (the
   * crafter's walk to its table left a door open on the Realm though the setting was on). A caller's own value wins.
   */
  closeDoors: () => boolean = () => false;
  /** Track RF53: the same for a trapdoor in a floor or ceiling (GotoOptions.closeTrapdoors; the setting `closeTrapdoors`). */
  closeTrapdoors: () => boolean = () => true;
  /** Track RF29: asked at every fence gate a walk with closeDoors opens and at a pen's by any walk (skills/food/gate.ts PenGateGuard); none: no wait. */
  gateGuard: GateGuard | undefined;
  /** a loaded column's section was re-sent since the last tick: the grid caches are dropped at the top of the next tick. */
  private gridDirty = false;
  /** block changes the planner reads (movement signature changed), numbered; worker answers older than a change near their path are dropped. */
  private worldGen = 0;
  /** Track PF2: chunk sections received (new columns and re-sent ones): a wait for unloaded world can end only after one. */
  private sectionGen = 0;
  private readonly changes: { gen: number; x: number; y: number; z: number }[] = [];

  constructor(loop: InputLoop, world: NavWorld, opts: NavigatorOptions = {}) {
    this.cellCost = opts.cellCost;
    this.protect = opts.protect;
    this.digPenalty = opts.digPenalty;
    this.loop = loop;
    this.blacklist = opts.blacklist ?? new NavBlacklist({ failures: opts.blacklistFailures, ticks: opts.blacklistTicks, now: () => this.clock });
    this.grid = new NavGrid(world.source);
    this.log = opts.logger ?? silentLogger;
    this.stuckTicks = opts.stuckTicks ?? 40;
    this.maxFailures = opts.maxFailures ?? 3;
    this.pathOpts = opts.path ?? {};
    this.maxTurn = opts.maxTurnDeg ?? 30;
    this.actions = opts.actions ?? {};
    this.inventory = opts.inventory;
    this.sliceMs = opts.sliceMs ?? 8;
    this.segmentNodes = opts.segmentNodes ?? 20_000;
    this.segmentMs = opts.segmentMs ?? 100;
    this.mainMs = opts.mainMs ?? 40;
    this.aheadNodes = opts.aheadNodes ?? 64;
    this.unloadedWaitTicks = opts.unloadedWaitTicks ?? 200;
    this.moveTimeout = opts.moveTimeout ?? { factor: 2, margin: 10 };
    this.workerBudgets = { ...DEFAULT_PLANNER_BUDGETS, ...opts.workerBudgets };
    this.edgeSneak = opts.edgeSneak ?? true;
    this.offPath = opts.offPath ?? true;
    this.offPathGrace = opts.offPathGraceTicks ?? OFF_PATH_GRACE_TICKS;
    this.overrun = opts.overrun ?? { factor: 1, margin: MOVEMENT_TIMEOUT_TICKS };
    this.cancelDig = opts.cancelDig;
    this.toolOk = opts.toolOk;
    this.digOut = opts.digOut ?? true;
    const digWay = opts.digWay ?? false;
    this.digWay = () => digWay;
    // a re-sent section of a loaded column may carry changes the grid cached the old way (a chunk re-sent
    // after a teleport, a server-side fill): the caches are dropped once, at the top of the next tick (a section
    // event fires per subchunk of every new column too: those have nothing cached)
    if (world.onSection)
      this.unsubs.push(
        world.onSection((reloaded) => {
          this.sectionGen++;
          if (!reloaded) return;
          this.gridDirty = true;
          this.worldGen++; // a re-sent section can carry changes that never came as block updates (the no-progress retry skip)
        }),
      );
    // the blocks round the body asked again and changed: the spot may be walked from again, a goto plans on them
    if (world.onRepaired)
      this.unsubs.push(
        world.onRepaired((changed) => {
          if (changed === 0) return;
          this.heldSpots.clear();
          const a = this.active;
          if (!a) return;
          a.heldRun.reset();
          a.noProgress = undefined;
          a.replan ??= 'correction';
        }),
      );
    this.repairAsk = world.repair ? (p, why) => world.repair!(p, why) : undefined;
    this.unsubs.push(
      world.onBlockUpdate((p, before, after) => {
        this.onBlock(p, before, after);
      }),
      loop.onEvent((e) => {
        const a = this.active;
        if (!a) return;
        // while a leg is walked, a correction / knock / teleport first checks whether the body still stands on the path
        if (e.kind === 'correction') {
          a.report.corrections++;
          if (!a.action) a.heldRun.note(e.server, a.t); // (a dig or a placement is progress where the body stands)
          if (a.opts.replanOnCorrection && !this.deferToPathCheck(a)) a.replan ??= 'correction';
        } else if (e.kind === 'motion') {
          a.report.motions++;
          if (!this.deferToPathCheck(a, e.velocity)) a.replan ??= 'correction';
        } else if (e.kind === 'teleport') {
          if (!this.deferToPathCheck(a)) a.replan = 'correction';
        }
      }),
      loop.onBeforeStep((_tick, state) => {
        this.clock++;
        if (state.ready) this.airClock.step(headUnderWater(this.cellOf, state.pos));
        if (this.planner) this.plannerFor(); // start / stop the worker as plannerThreads changes
        const rep = this.active?.report;
        const t0 = performance.now();
        this.onTick(state);
        const ms = performance.now() - t0;
        if (rep && ms > rep.maxTickMs) rep.maxTickMs = +ms.toFixed(2);
        const ph = this.phase;
        if (ph && state.ready) this.totals.ticks[ph]++;
      }),
    );
  }

  get busy(): boolean {
    return this.active !== undefined || this.queued !== undefined; // decision 0051: a goto waiting for the dig-down off a scaffold
  }

  /** what the running goto's ticks go to now (NavPhase); undefined with no goto. */
  get phase(): NavPhase | undefined {
    const a = this.active;
    if (!a) return undefined;
    if (a.explain || (a.replan === 'start' && a.corridorPending)) return 'plan';
    if (a.hold) return 'wait';
    if (a.retreat) return 'walk';
    if (a.action) return 'act';
    if (a.follower && !this.pauseFollow?.()) return 'walk';
    return a.search || a.replan ? 'plan' : 'wait';
  }

  /**
   * a worker search of the goto is under way with nothing new to hand over yet (no result, no interim
   * answer waiting): the reachability bench (nav/bench) paces its ticks at the server's rate while this holds.
   */
  get awaitingWorker(): boolean {
    const search = this.active?.explain?.search ?? this.active?.search; // the "why" searches too
    const s = search?.s;
    // (an interim answer the navigator will not walk is nothing new either)
    return s instanceof WorkerSearch && (s.state === 'waiting' || s.state === 'sent') && (!s.interimReady || search!.noInterim === true);
  }

  /** the grid's cell classes (water.ts reads them). */
  private readonly cellOf = (x: number, y: number, z: number): TerrainClass | undefined => this.grid.cls(x, y, z);

  /** the air supply now: the server's value when wired and known, else the local clock. */
  airNow(): number {
    return this.air?.() ?? this.airClock.air;
  }

  /** Decision 0051: a goto waiting to start (BotSkills: behind the dig-down off a scaffold); `cancel()` drops it. */
  private queued: (() => void) | undefined;

  /**
   * Decision 0051: count a goto that waits to start as busy (callers `if (nav.busy) cancel()` take it back). `cancel()`
   * (or the next `queue`) calls `drop`; the returned function releases the slot when the goto starts. Not used by the
   * navigator itself.
   */
  queue(drop: () => void): () => void {
    const prev = this.queued;
    this.queued = undefined;
    prev?.();
    this.queued = drop;
    return () => {
      if (this.queued === drop) this.queued = undefined;
    };
  }

  dispose(): void {
    this.cancel();
    this.coarse?.off();
    this.coarse = undefined;
    for (const u of this.unsubs.splice(0)) u();
    this.planner?.dispose();
    this.planner = undefined;
  }

  /**
   * plan in a worker thread (docs/dev/pathfinding.md "Compute"). The worker mirrors `world`
   * (World: chunk store, registry, cache) and starts at once when `threads()` > 0; `threads()` is read
   * before every plan (the `plannerThreads` setting: 0 = in-thread). Returns a function that detaches it.
   */
  attachPlanner(world: PlannerWorld, opts: { threads?: () => number; spawn?: () => PlannerWorker } = {}): () => void {
    this.planner?.dispose();
    // `spawn`: the unit tests' planner on a MessageChannel in their own thread (test/unit/skills/reach-sim.ts)
    const client = new PlannerClient(world, { logger: this.log, ...(opts.spawn ? { spawn: opts.spawn } : {}) });
    this.planner = client;
    this.plannerThreads = opts.threads ?? (() => 1);
    if (this.plannerThreads() > 0) client.start();
    return () => {
      client.dispose();
      if (this.planner === client) this.planner = undefined;
    };
  }

  /** Planner options for a goto with these options (defaults: sprint on, no break / place). */
  planOptions(options: GotoOptions = {}, noBreak?: ReadonlySet<number>): PathOptions {
    const sprint = options.sprint ?? true;
    const inv = this.inventory;
    const throwaway = this.actions.throwawayItems ?? DEFAULT_THROWAWAY;
    // the count too (the dig-down move's depth budget: depth + 4 blocks for the pillar back up)
    const throwawayCount = (): number => {
      const slots = inv?.()?.slots;
      if (!slots) return 0;
      let n = 0;
      for (const s of slots) if (s && s.count > 0 && throwaway.includes(s.name)) n += s.count;
      return n;
    };
    const haveThrowaway = (): boolean => throwawayCount() > 0;
    let viewOf: NavInventory | undefined;
    let filtered: NavInventory | undefined;
    return {
      ...this.pathOpts,
      costs: { walk: sprint ? TICKS.sprint : TICKS.walk, ...(this.digPenalty?.() !== undefined ? { dig: this.digPenalty()! } : {}), ...this.pathOpts.costs, ...this.costsOverride?.() }, // costsOverride
      ...(this.protect?.() ? { protectedArea: this.protect()! } : {}),
      allowBreak: (options.allowBreak ?? false) && this.actions.dig !== undefined,
      allowPlace: (options.allowPlace ?? false) && this.actions.place !== undefined && haveThrowaway(),
      allowOpen: this.actions.useBlock !== undefined,
      ironDoors: this.actions.useBlock !== undefined && this.ironDoors(), // Track DR1
      allowGravityAbove: this.allowGravityAbove || (this.pathOpts.allowGravityAbove ?? false),
      throwaway: throwawayCount(),
      breakTicks:
        this.pathOpts.breakTicks ??
        (inv
          ? (c) => {
              // the Digger's tool filter, built once per plan (per inventory object)
              const raw = inv();
              if (raw !== viewOf) {
                viewOf = raw;
                filtered = this.toolView(raw);
              }
              const v = filtered;
              return v ? breakTicksWith(c, v) : handBreakTicks(c);
            }
          : handBreakTicks),
      ...(noBreak ? { noBreak } : {}),
      cellCost: this.cellCost?.() ?? this.pathOpts.cellCost, // avoidance, read live each plan
      ...(this.fallPolicy ? { falls: options.hurtFalls === false ? noHurtFalls(this.fallPolicy()) : this.fallPolicy() } : {}), // long falls, read live each plan (none that hurts: Track M12)
      // Track RF37: no fall onto farmland at all (the farmer); Track RF38: every other walk prices one (FARMLAND_DROP_COST)
      ...(options.avoidFarmlandDrops ? { farmlandNoDrops: true } : { farmlandDropCost: FARMLAND_DROP_COST }),
      air: this.airNow(), // read live each plan (a start under water plans its way up within it)
      digOut: this.digOut && this.actions.dig !== undefined,
      ...(options.maxWay !== undefined ? { maxCost: options.maxWay * (sprint ? TICKS.sprint : TICKS.walk) } : {}), // a near walk's bound
    };
  }

  /** the inventory as the Digger sees it: tools `toolOk` rejects (worn) are an empty hand. */
  private toolView(v: NavInventory | undefined): NavInventory | undefined {
    const ok = this.toolOk?.();
    if (!v || !ok) return v;
    return { slots: v.slots.map((s) => (s && !ok(s) ? null : s)), selected: v.selected };
  }

  /** decision 0144: the cells (cellKey) a build that exists has placed: no goto and no direct dig breaks them. */
  private buildKept: (() => ReadonlySet<number> | undefined) | undefined;

  /** set (or clear) the build's placed cells getter (chat/commands-build.ts). */
  setBuildKept(fn: (() => ReadonlySet<number> | undefined) | undefined): void {
    this.buildKept = fn;
  }

  /** Replace the protected-area getter (the base around home; registry wiring). */
  setProtect(fn: NavigatorOptions['protect']): void {
    this.protect = fn;
  }

  /** Replace the dig-penalty getter (ticks per dug block; registry wiring). */
  setDigPenalty(fn: NavigatorOptions['digPenalty']): void {
    this.digPenalty = fn;
  }

  /**
   * docs/coarse.md: plan long walks over the coarse layer. A goto whose goal is farther than
   * `minBlocks()` (straight line; 0 = off) asks `layer` for a corridor and feeds the fine planner its
   * waypoints a window at a time; a corridor is re-planned when chunks near it change or a waypoint cannot
   * be reached (its portal marked failed), and dropped (the raw goal, as before) when none is found.
   * Returns the function that detaches the layer.
   */
  attachCoarse(layer: CoarseLayer, opts: { minBlocks: () => number }): () => void {
    this.coarse?.off();
    const off = layer.onChange((chunks) => {
      const a = this.active;
      if (!a?.corridor || a.corridorPending) return;
      // not for the goto's own digs (a long dug way changes its chunks at every block: each new corridor
      // re-planned the walk away from the dug way it was on)
      const others = chunks.filter((c) => !(a.t - (a.ownChunks.get(chunkColumnKey(c.cx, c.cz)) ?? -Infinity) <= OWN_CHANGE_TICKS));
      if (touches(a.corridor, others, a.corridor.corridor.dim)) a.corridorDirty = true;
    });
    const c = { layer, minBlocks: opts.minBlocks, off };
    this.coarse = c;
    return () => {
      if (this.coarse === c) {
        off();
        this.coarse = undefined;
      }
    };
  }

  /** the coarse layer attached, if any (flight registers its cost on it). */
  get coarseLayer(): CoarseLayer | undefined {
    return this.coarse?.layer;
  }

  /** The break rules every direct dig must respect too (the miner's sight line, the farmer): the protected area. */
  breakRules(): BreakRules {
    const area = this.protect?.();
    // (and a build's placed cells)
    const kept = this.buildKept?.();
    return { ...(area ? { protectedArea: area } : {}), ...(kept?.size ? { kept: (x: number, y: number, z: number) => kept.has(cellKey(x, y, z)) } : {}) };
  }

  /** Plan only (no movement, one search to the end): from the body's current node to the goal. */
  plan(goal: NavGoal, from?: Vec3, options?: GotoOptions): PathResult | undefined {
    const s = this.loop.state;
    // from the body, a perch too (a fence's top). an explicit `from` is a cell the caller
    // names, not where a body stands: locateNode only (no caller in the bot passes one: the farm and the mine plan from the body)
    const start = from ? locateNode(this.grid, from) : this.startOf(s.pos, this.preferNode(s));
    return start && findPath(this.grid, start, goal, start.perch ? { ...this.planOptions(options), startFeet: start.feet } : this.planOptions(options));
  }

  goto(goal: NavGoal, options: NavGotoOptions = {}): Promise<SkillResult> {
    this.cancel();
    // the blacklist drops failed goals / `any` members before planning
    const useBlacklist = options.blacklist ?? (goal.type === 'any' || goal.type === 'getToBlock');
    const skipped: string[] = [];
    let planGoal: NavGoal = goal;
    let members: number[] | undefined;
    if (goal.type === 'any') {
      members = [];
      const kept: NavGoal[] = [];
      goal.goals.forEach((g, i) => {
        const k = useBlacklist ? goalKey(g) : undefined;
        if (k !== undefined && this.blacklist.has(k)) skipped.push(k);
        else {
          kept.push(g);
          members!.push(i);
        }
      });
      planGoal = { type: 'any', goals: kept };
    } else if (useBlacklist) {
      const k = goalKey(goal);
      if (k !== undefined && this.blacklist.has(k)) skipped.push(k);
    }
    const nothingLeft = members ? members.length === 0 : skipped.length > 0;
    const opts: Required<Omit<GotoOptions, 'way' | 'resume' | 'maxWay' | 'digWay' | 'maxWalk' | 'gateForce' | 'partialUnder' | 'urgent' | 'gateWait'>> & Pick<GotoOptions, 'maxWay' | 'digWay' | 'maxWalk' | 'gateForce' | 'partialUnder' | 'urgent' | 'gateWait'> = {
      timeoutTicks: options.timeoutTicks ?? 6000,
      replanOnCorrection: options.replanOnCorrection ?? true,
      sprint: options.sprint ?? true,
      sprintJump: options.sprintJump ?? false,
      allowBreak: options.allowBreak ?? false,
      allowPlace: options.allowPlace ?? false,
      closeDoors: options.closeDoors ?? this.closeDoors(), // Track RF53: the live setting when the caller says nothing
      closeTrapdoors: options.closeTrapdoors ?? this.closeTrapdoors(),
      avoidFarmlandDrops: options.avoidFarmlandDrops ?? false, // the farmer: no fall onto farmland (Track RF37)
      creepDrops: options.creepDrops ?? false, // Track RF40: the farm's step down lands in the cell planned
      explain: options.explain ?? false,
      retried: options.retried ?? false, // Track RF4: its no-segment line at info
      beside: options.beside ?? false,
      besideDig: options.besideDig ?? true,
      hurtFalls: options.hurtFalls ?? true, // Track M12: false, no fall that costs health
      ...(options.maxWay !== undefined ? { maxWay: options.maxWay } : {}),
      ...(options.maxWalk !== undefined ? { maxWalk: options.maxWalk } : {}), // Track RF28: the walk's own cap
      ...(options.digWay === false ? { digWay: false } : {}), // this goto never digs a way
      ...(options.gateForce ? { gateForce: true } : {}), // Track RF29: a crowded pen gate opened after the wait
      ...(options.urgent ? { urgent: true } : {}), // a clear pen gate opened with no wait (a crowded one waits: gateWait)
      ...(options.gateWait !== undefined ? { gateWait: options.gateWait } : {}), // Track RF32: a pen job that can step: no wait
      ...(options.partialUnder !== undefined ? { partialUnder: options.partialUnder } : {}), // Track RF29: a spot up high
    };
    return new Promise((resolve) => {
      const report: GotoReport = {
        goal,
        result: undefined,
        ticks: 0,
        distance: 0,
        corrections: 0,
        motions: 0,
        plans: [],
        segments: 0,
        stuck: 0,
        moveTimeouts: 0,
        failures: 0,
        sprintTicks: 0,
        sneakTicks: 0,
        maxTickMs: 0,
        planMs: 0,
        actions: { dig: 0, use: 0, place: 0, close: 0, failed: 0 },
        retreats: 0,
        unloadedWait: 0,
        upgrades: 0,
        stale: 0,
        offPath: 0,
        skips: 0,
        snaps: 0,
        overruns: 0,
        skipped,
        blacklisted: [],
      };
      this.lastReport = report;
      const noBreak = new Set<number>(this.keptCells); // the kept cells
      for (const k of this.buildKept?.() ?? []) noBreak.add(k); // a build's placed cells
      // never the goal's own floor (a stair dug up a tower took the block the goal stands on: the goal was gone)
      if (goal.type === 'block') noBreak.add(cellKey(Math.floor(goal.p.x), Math.floor(goal.p.y) - 1, Math.floor(goal.p.z)));
      const a: Active = {
        goal,
        planGoal,
        members,
        useBlacklist,
        lastMain: undefined,
        looped: false,
        opts,
        pathOpts: this.planOptions(opts, noBreak),
        path: [],
        status: undefined,
        legFrom: 0,
        legTo: 0,
        follower: undefined,
        guard: new PressGuard(),
        replan: 'start',
        waitUntil: 0,
        t: 0,
        bestGoalDist: Infinity,
        goalProgressTick: 0,
        search: undefined,
        aheadBlocked: false,
        action: undefined,
        passedAbs: 0,
        passTick: 0,
        aimAbs: 0,
        lastSafe: undefined,
        retreat: undefined,
        settled: 0,
        start: undefined,
        heldRun: new HeldRun(),
        repairAsked: false,
        startFails: 0,
        noBreak,
        noAction: new Set(),
        placeFailures: 0,
        ownCells: new Set(),
        doors: [],
        hatches: [],
        levers: [],
        actedUpTo: -1,
        unloadedTicks: 0,
        bestProgress: -Infinity,
        lastProgressTick: 0,
        lastPos: undefined,
        why: undefined,
        noProgress: undefined,
        unloadedSame: undefined,
        level: 0,
        dug: 0,
        shutIn: false,
        big: false,
        bigTried: new Set(),
        long: false,
        longTried: new Set(),
        shortTried: new Set(),
      sealedTried: new Set(),
        doorTried: new Set(),
        placeTried: new Set(),
        placeNear: new Set(),
        noInterim: false,
        unmetFinals: 0,
        ownChunks: new Map(),
        explain: undefined,
        explained: false,
        openWalks: 0,
        cause: undefined,
        hold: undefined,
        heldTicks: 0,
        frontierLegs: 0,
        partialFrom: new Set(),
        loopWaited: 0,
        offPathFrom: new Map(),
        ticksAway: 0,
        recheck: undefined,
        corridor: undefined,
        corridorPending: false,
        corridorAt: 0,
        corridorDirty: false,
        corridorFailures: 0,
        way: undefined,
        handed: this.keepWays ? this.handedWay(goal, options) : undefined,
        report,
        finish: (r0) => {
          if (this.active !== a) return;
          this.active = undefined;
          // Track RF58: a start shut in, said with the failure (the callers end soon instead of trying again)
          // (Track RF60: by its region, whatever its size; an exhaustive region past SHUT_NODES is said, not judged; a walk
          // refused for a named cause, a drop that would hurt or a door that opens only from the far side, keeps its own why)
          const named = !r0.ok && ('note' in r0 || 'cause' in r0) && ((r0 as { note?: string }).note !== undefined || (r0 as { cause?: string }).cause !== undefined);
          // Track RF61 (Realm check 57): a door cause is shut in after all when the door shuts the body's own pocket (not
          // the goal's): the start's no-dig flood (reach.ts startDoorBar) meets only walls and that door. Then, as for any
          // start judged shut, the door's words go with it (`shutDoor`): every job from there says the door and stops
          const doorCause = !r0.ok && (r0 as { cause?: string }).cause === 'door';
          const sv0 = !r0.ok && r0.reason === 'unreachable' && !report.heldRefused && (!named || doorCause) ? shutVerdict(report.plans, report.segments) : undefined;
          const bar = sv0 && 'shut' in sv0 && a.start ? startDoorBar(this.grid, a.start) : undefined;
          const sv = doorCause && !bar ? undefined : sv0;
          const shut = sv && 'shut' in sv ? sv.shut : undefined;
          if (sv && 'over' in sv) this.log.info(`goto: ${shutOver(sv.over)}`);
          const shutDoor = shut !== undefined && bar ? doorWords(bar) : undefined;
          if (shut !== undefined && a.start) this.shutCell = { x: Math.floor(a.start.x), y: Math.floor(a.start.y), z: Math.floor(a.start.z), places: shut, at: Date.now(), ...(shutDoor ? { door: shutDoor } : {}) };
          const r: SkillResult = shut !== undefined && !r0.ok ? { ...r0, shut, ...(shutDoor ? { shutDoor } : {}) } : r0;
          dropSearch(a);
          for (const f of a.levers) if (!f.back && !this.leverIdle(f.lever)) this.tellLever(a, f.lever, 'the walk ended before it was flipped back'); // Track DR1
          report.result = r;
          if (!r.ok && a.why) report.why = a.why;
          a.explain = undefined;
          this.loop.release();
          if (!r.ok && r.reason === 'unreachable' && report.segments === 0 && !report.heldRefused) this.log[a.opts.retried ? 'info' : 'warn'](this.noSegmentLine(a)); // Track RF4: a step when a retry follows
          if (!report.heldRefused) this.settleBlacklist(a, r); // (a goto that never tried blames no goal)
          this.rememberWay(a, r);
          // a goto that ended held where it started counts towards that spot's (nav/held.ts): how far the body ends from
          // there (the prediction runs ahead between two corrections, so not the farthest it got)
          const end = this.loop.state.pos;
          if (a.start) this.heldSpots.ended(a.start, Math.hypot(end.x - a.start.x, end.y - a.start.y, end.z - a.start.z), r, !r.ok && (r.reason === 'corrected' || (a.startFails > 0 && r.reason === 'unreachable')), a.why ?? (r.ok ? '' : r.reason), this.clock);
          this.addTotals(report, r);
          // (a refused goto after the first from its spot: the caller's loop may send many, one line said why)
          const quiet = !!report.heldRefused && (this.heldSpots.current?.refusals ?? 0) > 1;
          const line =
            `goto ${JSON.stringify(goal)}: ${r.ok ? 'ok' : r.reason} after ${plural(report.ticks, 'tick')}, ${report.distance.toFixed(1)} blocks, ` +
              `${report.plans.length} plan(s)${report.plans.some((p) => p.via === 'worker') ? ' (worker)' : ''}, ${report.segments} segment(s), ${report.corrections} correction(s), ${report.stuck} stuck, max tick ${report.maxTickMs} ms` +
              `${report.held ? `, held ${plural(report.held, 'tick')} for a fall` : ''}` +
              `${report.perchStarts ? `, ${report.perchStarts} plan(s) from a perch` : ''}${report.settleTicks ? `, ${plural(report.settleTicks, 'tick')} settling` : ''}` +
              `${report.reached ? `, reached member ${report.reached.index}` : ''}${skipped.length ? `, skipped ${skipped.join(' ')}` : ''}${report.blacklisted?.length ? `, blacklisted ${report.blacklisted.join(' ')}` : ''}` +
              `${report.corridor ? `, corridor ${report.corridor.status ?? 'pending'} (${report.corridor.requests} request(s), ${report.corridor.passed} waypoint(s) passed, ${report.corridor.failed} failed)` : ''}`;
          if (quiet) this.log.debug(line);
          else this.log.info(line);
          resolve(r);
        },
      };
      this.active = a;
      if (nothingLeft) a.finish({ ok: false, reason: members && skipped.length === 0 ? 'unreachable' : 'blacklisted' });
      else if (!a.handed) this.requestCorridor(a, 'start'); // not while a handed way may be walked
    });
  }

  /** a finished goto into the totals. */
  private addTotals(rep: GotoReport, r: SkillResult): void {
    const t = this.totals;
    t.gotos++;
    if (!r.ok) t.failed[r.reason ?? 'failed'] = (t.failed[r.reason ?? 'failed'] ?? 0) + 1;
    t.distance += rep.distance;
    t.plans += rep.plans.length;
    t.planMs += rep.planMs;
    t.stuck += rep.stuck;
    t.moveTimeouts += rep.moveTimeouts;
    t.corrections += rep.corrections;
    t.failures += rep.failures;
    t.retreats += rep.retreats;
    t.unloadedWait += rep.unloadedWait;
    t.sprintTicks += rep.sprintTicks;
  }

  /** blacklist bookkeeping when a goto ends: the reached `any` member, success clears, unreachable / timeout counts. */
  private settleBlacklist(a: Active, r: SkillResult): void {
    const rep = a.report;
    const node = a.path.at(-1);
    if (r.ok && a.planGoal.type === 'any' && node) {
      const i = goalTest(a.planGoal, this.grid).member?.(node.x, node.y, node.z, node.feet) ?? -1;
      const index = i >= 0 ? (a.members?.[i] ?? i) : -1;
      const g = a.goal.type === 'any' ? a.goal.goals[index] : undefined;
      if (g) rep.reached = { index, goal: g };
    }
    if (!a.useBlacklist || (rep.skipped?.length && !r.ok && r.reason === 'blacklisted')) return;
    if (r.ok) {
      const k = goalKey(rep.reached?.goal ?? a.goal);
      if (k !== undefined) this.blacklist.succeed(k);
      return;
    }
    if (r.reason !== 'unreachable' && r.reason !== 'timeout') return;
    let blame: NavGoal[];
    if (a.planGoal.type !== 'any') blame = [a.planGoal];
    else if (a.lastMain === 'none') blame = [...a.planGoal.goals]; // exhaustive: none of them is reachable
    else {
      // the member the body was heading for (lowest estimate from where it stands)
      const p = this.loop.state.pos;
      const [x, y, z] = [Math.floor(p.x), Math.floor(p.y + 1e-3), Math.floor(p.z)];
      let best: NavGoal | undefined;
      let bestH = Infinity;
      for (const g of a.planGoal.goals) {
        const h = goalTest(g, this.grid).h(x, y, z);
        if (h < bestH) {
          bestH = h;
          best = g;
        }
      }
      blame = best ? [best] : [];
    }
    for (const g of blame) {
      const k = goalKey(g);
      if (k !== undefined && this.blacklist.fail(k, r.reason)) rep.blacklisted?.push(k);
    }
  }

  cancel(): void {
    this.active?.finish({ ok: false, reason: 'interrupted' });
    const q = this.queued; // decision 0051: a goto waiting to start is dropped too
    this.queued = undefined;
    q?.();
  }

  // ---- internals ---------------------------------------------------------------------------------

  private onBlock(p: Vec3, before: BlockInfo | undefined, after: BlockInfo): void {
    this.grid.invalidate(p.x, p.y, p.z);
    // dirt -> grass, leaves decaying states, crops growing ...: nothing the planner sees changed
    if (before && movementSignature(classify(before)) === movementSignature(classify(after))) return;
    if (this.heldSpots.current) this.heldSpots.blockChanged(p);
    const a = this.active;
    if (!a) return;
    this.noteChange(p);
    if (a.search?.kind === 'ahead') dropSearch(a); // restarted on the next tick, on the new blocks
    if (a.ownCells.has(cellKey(p.x, p.y, p.z))) {
      a.ownChunks.set(chunkColumnKey(p.x >> 4, p.z >> 4), a.t); // no corridor re-plan for it
      return;
    }
    if (!a.path.length || a.status === undefined) return;
    for (let i = Math.max(0, a.passedAbs); i < a.path.length; i++) {
      const n = a.path[i]!;
      if (Math.abs(p.x - n.x) <= 1 && Math.abs(p.z - n.z) <= 1 && p.y >= n.y - 1 && p.y <= n.y + 2) {
        a.replan ??= 'block';
        return;
      }
    }
  }

  /**
   * One line for a goto that ended `unreachable` before walking a single segment: where the body
   * stands (feet, the block it is in and the one under it), the node the planner starts from, the
   * goal, the last reason and the plans.
   */
  private noSegmentLine(a: Active): string {
    const s = this.loop.state;
    const p = s.pos;
    const [x, y, z] = [Math.floor(p.x), Math.floor(p.y + 1e-3), Math.floor(p.z)];
    const block = (by: number): string => {
      const b = this.grid.source.blockAt(x, by, z);
      if (!b) return 'unloaded';
      const st = Object.entries(b.states)
        .map(([k, v]) => `${k.replace('minecraft:', '')}=${String(v)}`)
        .join(',');
      return st ? `${b.name}[${st}]` : b.name;
    };
    // feet on the top of a partial block in their own cell (farmland 0.9375, a slab): that block is the floor (Track FM1:
    // the line said `in farmland, on torch` for a body on farmland, naming the block under the farmland)
    const floorY = s.onGround && p.y - y > 0.01 ? y : y - 1;
    const start = this.startOf(p, this.preferNode(s)); // the swim / dive node in water; a perch
    const plans = a.report.plans.map((r) => `${r.reason}:${r.status}/${r.nodes}n/${r.expanded}e/${r.ms}ms`).join(' ');
    return (
      `goto unreachable without a segment: feet ${fmt(p)}${s.onGround ? '' : ' airborne'}, in ${block(floorY + 1)}, on ${block(floorY)}, ` +
      `start node ${start ? `${start.x},${start.y},${start.z} feet ${start.feet}` : 'none'}, goal ${JSON.stringify(a.planGoal)}, ` +
      `why ${a.why ?? '?'}, plans ${plans || 'none'}`
    );
  }

  /**
   * the reason of an exhaustive `none`; a search that expanded only its start node also
   * says what each cardinal move out of it found (`explainStart`: the refused rise, the missing head room).
   */
  private noPathWhy(res: PathResult): string {
    if (res.digOut) return trappedWhy(res.digOut, res.expanded); // in water, no swim exit, no step to dig
    const why = `no path (exhaustive search, ${plural(res.expanded, 'node')} expanded)`;
    const s = res.path[0];
    return res.expanded <= 1 && s ? `${why}: no move from the ${explainStart(this.grid, s)}` : why;
  }

  /** the reason of a search whose path ends where it starts (no progress, or trapped in water). */
  private stuckWhy(res: PathResult): string {
    const lim = `${res.limited ? ', search limit hit' : ''}${res.unknown ? ', touched unloaded world' : ''}`;
    const what = res.reason === 'no_progress' ? 'no partial end 5+ blocks from the start' : 'no node closer to the goal than the start';
    return res.digOut && !res.unknown && !res.limited ? trappedWhy(res.digOut, res.expanded) : `no progress possible (${what}; ${res.expanded} expanded${lim})`; // not "trapped" on a search cut short
  }

  private fail(a: Active, why: string): boolean {
    a.why = why;
    // the way onto the goal's perch failed (the step or the jump did not take, no plan reaches it): beside it
    // instead, no failure counted (the caller plans again)
    if (this.perchBeside(a, why)) return false;
    a.report.failures++;
    this.log.info(`goto: failure ${a.report.failures}/${this.maxFailures} (${why})`);
    if (a.report.failures >= this.maxFailures) {
      this.giveUp(a);
      return true;
    }
    return false;
  }

  // ---- why a goto is unreachable (nav/reach.ts) ------------------------------------------------------

  /**
   * The goto found no way and gives up: with `explain` (the `!goto` command), the "why" searches first (the goto ends
   * when they answered, `stepExplain`), else now; `unreachable` with the cause class and its words when there is one.
   */
  private giveUp(a: Active): void {
    if (a.opts.explain && !a.explained && this.startExplain(a)) return;
    this.finishUnreachable(a);
  }

  private finishUnreachable(a: Active): void {
    const c = a.cause;
    // a `falls` cause names the fall (its height, its damage, the budget or why no fall that hurts is taken)
    if (c?.cls === 'rule' && c.rules.includes('falls') && !c.fall && a.explain?.fall) c.fall = a.explain.fall;
    if (c && this.startHold(a, c)) return; // the only fall is closed for a moment: hold, then ask again
    if (c?.cls !== 'door' && this.finishShort(a, c)) return; // a `beside` goto near its goal: where it stopped and why
    a.finish(c ? { ok: false, reason: 'unreachable', cause: causeTag(c), note: causeWords(c) + this.heldWords(a) } : { ok: false, reason: 'unreachable' });
  }

  // ---- a fall closed for a moment (decisions/0072-reachability.md "R4") ------------------------------

  /**
   * The cause names one rule, `falls`, and its fall is closed only by something that passes by itself within seconds
   * (FallPolicy.afterBlock: a hostile near, burning, the health not sent yet; or the step-off check refused its landing
   * lately, `RefusedFall.lately`), and the fall fits the budget once it has passed: the goto holds where it stands (the
   * reflex strikes what comes within reach) for at most FALL_HOLD_TICKS a goto, and plans again when the block has
   * been away FALL_HOLD_CLEAR ticks. True when it holds.
   */
  private startHold(a: Active, c: ReachCause): boolean {
    if (c.cls !== 'rule' || c.rules.length !== 1 || c.rules[0] !== 'falls' || !c.fall) return false;
    if (!a.opts.hurtFalls) return false; // Track M12: no fall that hurts is waited for either
    const left = this.fallHoldTicks - a.heldTicks;
    if (left <= 0) return false;
    const why = this.holdBlock(c.fall);
    if (why === undefined) return false;
    a.explain = undefined;
    a.follower = undefined;
    a.action = undefined;
    a.replan = undefined;
    this.loop.release();
    a.hold = { since: a.t, until: a.t + left, cause: c, fall: c.fall, clear: 0, why };
    this.log.info(`goto: the only way is ${fallWords(c.fall)}; holding up to ${(left / 20).toFixed(0)} s for it to pass (${why})`);
    return true;
  }

  /**
   * What the hold for `f` waits for now, in words; undefined when nothing that passes by itself closes it any more (the
   * health fell under what the fall needs, the margin closed it, long falls were turned off) or it is open ('').
   */
  private holdBlock(f: RefusedFall): string | undefined {
    const p = this.fallPolicy?.();
    if (!p) return undefined;
    if (f.lately && f.cell !== undefined && p.refused?.includes(f.cell)) return 'its landing refused at the step-off lately';
    return this.passing(p, f);
  }

  /** The policy's block on fall `f` when it passes by itself and `f` fits the budget then; '' when `f` is open now. */
  private passing(p: NonNullable<PathOptions['falls']>, f: RefusedFall): string | undefined {
    if (!p.blocked && f.damage <= Math.max(0, p.hpBudget) + 1e-9) return '';
    if (p.afterBlock === undefined || f.damage > p.afterBlock + 1e-9) return undefined;
    return p.blocked ?? `a hostile near (the fall is over its cap of ${+(p.hostileCap ?? 0).toFixed(1)} HP)`;
  }

  /** One tick of a hold: the body stands; the block gone FALL_HOLD_CLEAR ticks: plan again; past its end: unreachable. */
  private stepHold(a: Active, s: InputLoopState): void {
    const h = a.hold!;
    this.idleBody(s);
    a.guard.idle();
    a.lastProgressTick = a.t;
    a.passTick = a.t;
    if ((a.t - h.since) % FALL_HOLD_EVERY !== 0 && a.t < h.until) return;
    const why = this.holdBlock(h.fall);
    if (why === '') h.clear += FALL_HOLD_EVERY;
    else h.clear = 0;
    if (why === '' && h.clear >= FALL_HOLD_CLEAR) {
      a.heldTicks += a.t - h.since;
      a.report.held = a.heldTicks;
      a.hold = undefined;
      a.explained = false;
      a.cause = undefined;
      a.report.failures = 0;
      a.noProgress = undefined;
      a.replan = 'retry';
      a.waitUntil = a.t + 1;
      // the "why" search showed the fall is the only rule in the way: the level that takes it at once
      if (a.level < 2 && fallsHurt(this.fallPolicy?.())) a.level = 2;
      this.log.info(`goto: ${h.why} has passed after ${((a.t - h.since) / 20).toFixed(1)} s; planning again`);
      return;
    }
    if (why === undefined || a.t >= h.until) {
      a.heldTicks += a.t - h.since;
      a.report.held = a.heldTicks;
      a.hold = undefined;
      this.log.info(`goto: held ${((a.t - h.since) / 20).toFixed(1)} s for ${h.why}; ${why === undefined ? 'it no longer passes by itself' : 'it did not pass'}`);
      a.finish({ ok: false, reason: 'unreachable', cause: causeTag(h.cause), note: causeWords(h.cause) + this.heldWords(a, h.why) });
    }
  }

  /** The hold in the reply (`; held 30 s for a hostile 9 blocks away`), '' when the goto never held. */
  private heldWords(a: Active, why?: string): string {
    return a.heldTicks > 0 ? `; held ${Math.round(a.heldTicks / 20)} s${why ? ` for ${why}` : ''}` : '';
  }

  // ---- a goal on a top the stand rule has no node for (decisions/0072-reachability.md "R6") ------------

  /**
   * Looks once (when the goal's cell and the one under it are loaded) whether the `block` goal's cell is a perch
   * (astar `perchGoal`: a fence's, a wall's or a closed gate's top; the inside of a cauldron). When it is and a step or
   * a jump onto it may start beside it (a cardinal neighbour node no higher than its top and at most MAX_JUMP_RISE
   * under it), the search may end on it (PathOptions.perchGoal); else the walk ends beside it (`perchRing`).
   */
  private lookPerchGoal(a: Active, gx: number, gy: number, gz: number, column = false): void {
    if (this.grid.cls(gx, gy, gz) === undefined || this.grid.cls(gx, gy - 1, gz) === undefined) return; // asked again once loaded
    const pg = this.perchGoals ? perchGoal(this.grid, gx, gy, gz, this.lowPerch) : undefined; // a low top too
    if (!pg) {
      a.perchGoal = null;
      return;
    }
    let from = false;
    if (pg.enter) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        for (const y of [gy, gy - 1]) {
          let f = this.grid.stand(gx + dx, y, gz + dz);
          if (f !== undefined && Number.isNaN(f)) f = this.grid.standThrough(gx + dx, y, gz + dz);
          if (f !== undefined && !Number.isNaN(f) && pg.feet - f >= -1e-6 && pg.feet - f <= MAX_JUMP_RISE + 1e-6) from = true;
        }
      }
    }
    a.perchGoal = { x: gx, y: gy, z: gz, feet: pg.feet, on: pg.on, enter: pg.enter, ring: !from, block: pg.block, ...(pg.low ? { low: true as const } : {}) };
    if (from && column) a.planGoal = { type: 'block', p: { x: gx, y: gy, z: gz } }; // (the column's top: PathOptions.perchGoal takes a block goal)
    if (from) this.log.info(`goto: the goal ${gx},${gy},${gz} is on ${pg.on} (feet ${+pg.feet.toFixed(4)}), no node: planned onto it by a step or a jump from beside it`);
    else {
      a.planGoal = perchRing(a.perchGoal);
      this.log.info(`goto: the goal ${gx},${gy},${gz} is on ${pg.on} (feet ${+pg.feet.toFixed(4)}), no node${pg.low ? ' and under 1.8 of head room (a body is held crouched there)' : pg.enter ? ' and no block beside it to step or jump onto it from' : ' and no move goes onto it'}: the walk ends next to it`);
    }
  }

  /**
   * the highest cell of column (x, z) holding a box (not a liquid); null when the column has none or its top is
   * a liquid, undefined while some of it is not loaded.
   */
  private columnTopCell(x: number, z: number): number | null | undefined {
    const src = this.grid.source;
    const start = src.columnTop ? src.columnTop(x, z) : (src.maxY ?? 319);
    if (start === undefined) return undefined;
    const minY = src.minY ?? -64;
    for (let y = start; y >= minY; y--) {
      const c = this.grid.cls(x, y, z);
      if (!c) return undefined;
      if (c.liquid) return null;
      if (c.boxes.length > 0) return y;
    }
    return null;
  }

  /**
   * whether some cell of column (x, z) is a node (stand or a doorway), from the cell over its top down to the
   * world's floor: one pass, once a goto. Undefined while a cell of it is not loaded (not decided yet).
   */
  private columnHasNode(x: number, z: number): boolean | undefined {
    const src = this.grid.source;
    const top = src.columnTop ? src.columnTop(x, z) : (src.maxY ?? 319);
    if (top === undefined) return undefined;
    const minY = src.minY ?? -64;
    for (let y = top + 1; y >= minY; y--) {
      const f = this.grid.stand(x, y, z);
      if (f === undefined) return undefined;
      if (!Number.isNaN(f)) return true;
      const t = this.grid.standThrough(x, y, z);
      if (t === undefined) return undefined;
      if (!Number.isNaN(t)) return true;
    }
    return false;
  }

  /** no way onto the goal's perch: the walk ends beside it from now on, no failure counted. True when it switched. */
  private perchBeside(a: Active, why: string): boolean {
    const pg = a.perchGoal;
    if (!pg || pg.ring) return false;
    pg.ring = true;
    a.planGoal = perchRing(pg);
    a.noProgress = undefined;
    a.partialFrom.clear();
    a.offPathFrom.clear();
    this.log.info(`goto: no way onto ${pg.on} at ${pg.x},${pg.y},${pg.z} (${why}): the walk ends next to it`);
    return true;
  }

  /** the end of a walk to a perch goal: the report's `perchGoal` and, beside it, the reply's note. */
  private perchArrival(a: Active): Beside | undefined {
    const pg = a.perchGoal;
    if (!pg) return undefined;
    const p = this.loop.state.pos;
    const dist = +Math.hypot(p.x - (pg.x + 0.5), p.y - pg.feet, p.z - (pg.z + 0.5)).toFixed(2);
    a.report.perchGoal = { end: pg.ring ? 'beside' : 'on', on: pg.on, dist };
    if (!pg.ring) {
      this.log.info(`goto: on ${pg.on} at ${pg.x},${pg.y},${pg.z}, ${dist} from its centre`);
      return undefined;
    }
    const why = pg.low ? 'under 1.8 of head room: a body gets onto it only crouching' : pg.enter ? 'no step or jump leads onto it' : 'no move goes onto it';
    const note = `the goal's cell ${pg.x},${pg.y},${pg.z} (on ${pg.on}) cannot be stood on: ${why}; stopped ${blocksText(dist)} from it`;
    this.log.info(`goto: ${note}`);
    return { note, why, dist };
  }

  /**
   * a `block` goal whose cell cannot be stood on, for a goto with `beside` (the `!goto` command): looked at once
   * before the first plan, when the cell and its neighbours above and below are loaded. A player walks up to it, so the
   * walk ends next to it with a note, at once, where before it ended `unreachable` (in 1 tick with no plan, or after
   * about 330 ticks and 28 plans with allowBreak on):
   * - a solid that is not natural terrain, or natural with no dig to open it (allowBreak off and the dig way off): next to
   *   it (getToBlock: the 8 columns round it with the cell at the feet or the head, in reach, a face turned to the eye
   *   when it is a full cube; a fence, a wall or a pane has no face to ask for). A natural block the goto may dig is dug
   *   into as before (the body then stands in the cell itself, which is what was asked);
   * - an open cell on a floor with a block where the head goes (no head room): next to it, unless that block is natural
   *   and allowBreak is on (dug out as before);
   * - an open cell with its own column's node at most BESIDE_AIR_MAX under it and nothing between: under it (the eye 3.9
   *   at most from the cell's centre, in reach). With allowPlace on the pillar's search as before;
   * - nothing else changes: a cell the body fits sneaking and water were goals already; lava stays
   *   unreachable (a body is never walked up to a lava cell to end there: the survival layer's hazard rules decide how near
   *   lava a walk goes, not the goal); a perch keeps its own rule; open air with no floor within 5 under it stays unreachable.
   */
  private lookBeside(a: Active, gx: number, gy: number, gz: number): void {
    const c = this.grid.cls(gx, gy, gz);
    const head = this.grid.cls(gx, gy + 1, gz);
    const under = this.grid.cls(gx, gy - 1, gz);
    if (!c || !head || !under) return; // asked again once loaded
    if (c.liquid || sneakFits(this.grid, gx, gy, gz) === true || waterGoalCell(this.grid, gx, gy, gz)) {
      a.beside = null;
      return;
    }
    const p = { x: gx, y: gy, z: gz };
    let kind: BesideKind;
    let why: string;
    let what = c.name;
    let goal: NavGoal;
    // a cell no move enters (NavGrid's stand and crossing refuse every hazard with no box: avoidWalkingInto),
    // at the feet or where the head goes: next to it, as a block is walked to (before: the walk stood a block from a
    // portal's cell and searched for a minute)
    const shut = !this.nearEnds ? undefined : noEntry(c) ? c : c.boxes.length === 0 && noEntry(head) ? head : undefined;
    if (shut) {
      kind = 'no entry';
      what = shut.name;
      why = `${shut.name}: a cell the walk never enters`;
      goal = { type: 'getToBlock', p, face: false, high: 0 };
    } else if (c.boxes.length > 0) {
      if (a.opts.besideDig && isNaturalTerrain(c.name) && (a.opts.allowBreak || this.digWayOn(a))) {
        a.beside = null; // dug into, as before (not for `!goto`: GotoOptions.besideDig)
        return;
      }
      kind = 'solid';
      why = c.fullCube ? `inside ${c.name}` : `inside ${c.name}, no room for a body in it`;
      goal = c.fullCube ? { type: 'getToBlock', p, high: 0 } : { type: 'getToBlock', p, face: false, high: 0 };
    } else if (head.boxes.length > 0 && !head.liquid && under.boxes.length > 0) {
      if (a.opts.besideDig && a.opts.allowBreak && isNaturalTerrain(head.name)) {
        a.beside = null; // its head block dug out, as before
        return;
      }
      kind = 'no head room';
      why = `no head room: ${head.name} over it`;
      goal = { type: 'getToBlock', p, face: false, high: 0 };
    } else {
      if (a.opts.allowPlace) {
        a.beside = null; // the pillar's search, as before
        return;
      }
      let node: number | undefined;
      let feet = 0;
      for (let y = gy - 1; y >= gy - BESIDE_AIR_MAX; y--) {
        const f = this.grid.stand(gx, y, gz);
        if (f === undefined) return; // asked again once loaded
        if (!Number.isNaN(f)) {
          node = y;
          feet = f;
          what = `air, ${+(gy - f).toFixed(2)} over the floor`;
          break;
        }
        if ((this.grid.cls(gx, y, gz)?.boxes.length ?? 1) > 0) break; // a block under it that is no floor to stand on
      }
      if (node === undefined) {
        a.beside = null;
        return;
      }
      if (this.nearEnds && gy - feet < BESIDE_LOW_TOP) {
        // a top just under the cell's floor (a path block's 0.94, farmland, soul sand, a chest): the body on it
        // stands where it was asked, its feet under half a block below the cell (the stairs rule's other side): that node,
        // no note (before: `in the air: the walk ends under it: stopped 0.07 blocks from it`)
        a.beside = null;
        a.planGoal = { type: 'block', p: { x: gx, y: node, z: gz } };
        this.log.info(`goto: the goal's cell ${gx},${gy},${gz} is over ${this.grid.cls(gx, node, gz)?.name ?? '?'} (feet ${+feet.toFixed(4)}): its node`);
        return;
      }
      kind = 'in the air';
      why = 'in the air: the walk ends under it';
      goal = { type: 'block', p: { x: gx, y: node, z: gz } };
    }
    a.beside = { x: gx, y: gy, z: gz, kind, what, why };
    a.planGoal = goal;
    this.log.info(`goto: the goal's cell ${gx},${gy},${gz} (${what}) cannot be stood on: ${why}; the walk ends ${kind === 'in the air' ? 'under' : 'next to'} it`);
  }

  /**
   * Track RF53: a plain `block` goal (no `beside`) whose cell is open and whose column's node just under it has its feet
   * LOW_FLOOR_TOP or less under the cell's floor (a path block, farmland, soul sand, a bottom slab): that node is the goal
   * (the same node `!goto`'s rule above walks to). Nothing while the cells are not loaded (asked again at the next plan).
   */
  private lookLowFloor(a: Active, gx: number, gy: number, gz: number): void {
    const c = this.grid.cls(gx, gy, gz);
    if (!c || c.boxes.length > 0 || c.liquid) return;
    const f = this.grid.stand(gx, gy - 1, gz);
    if (f === undefined || Number.isNaN(f) || gy - f > LOW_FLOOR_TOP) return;
    a.planGoal = { type: 'block', p: { x: gx, y: gy - 1, z: gz } };
    this.log.info(`goto: the goal's cell ${gx},${gy},${gz} is over ${this.grid.cls(gx, gy - 1, gz)?.name ?? '?'} (feet ${+f.toFixed(4)}): its node`);
  }

  /** the end of a walk next to a goal nobody stands in: the report's `beside` and the reply's note. */
  private besideArrival(a: Active): Beside | undefined {
    const b = a.beside;
    if (!b) return undefined;
    const p = this.loop.state.pos;
    const dist = +Math.hypot(p.x - (b.x + 0.5), p.y - b.y, p.z - (b.z + 0.5)).toFixed(2);
    a.report.beside = { kind: b.kind, what: b.what, dist };
    const note = `the goal's cell ${b.x},${b.y},${b.z} (${b.what}) cannot be stood on: ${b.why}; stopped ${blocksText(dist)} from it`;
    this.log.info(`goto: ${note}`);
    return { note, why: b.why, dist };
  }

  // ---- a `!goto` that stands as near as it gets (decisions/0072-reachability.md "R8") -------------------

  /**
   * The goal cell of a `beside` block goto, with the feet's distance from its floor centre and the eye's from its
   * centre, when the feet are within NEAR_END of it and the body stands safely (safeHere: on the ground on a node, out
   * of liquids); undefined otherwise. Not for a lava cell (R7: a walk is never sent up to lava to end there).
   */
  private nearGoal(a: Active): { x: number; y: number; z: number; dist: number; eye: number } | undefined {
    if (!this.nearEnds || !a.opts.beside || a.goal.type !== 'block') return undefined;
    const x = Math.floor(a.goal.p.x);
    const y = Math.floor(a.goal.p.y);
    const z = Math.floor(a.goal.p.z);
    const c = this.grid.cls(x, y, z);
    if (!c || c.liquid === 'lava') return undefined;
    const s = this.loop.state;
    const p = s.pos;
    const dist = Math.hypot(p.x - (x + 0.5), p.y - y, p.z - (z + 0.5));
    if (dist > NEAR_END || !this.safeHere(s)) return undefined;
    return { x, y, z, dist, eye: Math.hypot(p.x - (x + 0.5), p.y + EYE - (y + 0.5), p.z - (z + 0.5)) };
  }

  /** The chunk columns round a block goal's cell (its own and the 8 beside it, at the cell's height) are loaded. */
  private loadedRound(a: Active): boolean {
    if (a.goal.type !== 'block') return false;
    const { x, y, z } = a.goal.p;
    for (const dx of [-16, 0, 16]) for (const dz of [-16, 0, 16]) if (this.grid.cls(Math.floor(x) + dx, Math.floor(y), Math.floor(z) + dz) === undefined) return false;
    return true;
  }

  /** The goto's last level (Active.level): the one after which nextLevel has none. */
  private lastLevel(a: Active): DigWayLevel {
    const saved = a.level;
    for (let n = this.nextLevel(a); n !== undefined; n = this.nextLevel(a)) a.level = n;
    const last = a.level;
    a.level = saved;
    return last;
  }

  /**
   * R7's `in the air` end (the node under the cell) was no way: next to the cell instead (getToBlock, no face: one of the 8
   * columns round it with the cell at the feet or the head, in reach) when one of those columns has a node at all; once
   * a goto, no failure counted. True when it switched.
   */
  private besideRing(a: Active, why: string): boolean {
    const b = a.beside;
    if (!this.nearEnds || b?.kind !== 'in the air' || b.ring) return false;
    let any = false;
    for (let dx = -1; dx <= 1 && !any; dx++)
      for (let dz = -1; dz <= 1 && !any; dz++) {
        if (dx === 0 && dz === 0) continue;
        for (const y of [b.y, b.y - 1]) {
          const f = this.grid.stand(b.x + dx, y, b.z + dz);
          if (f !== undefined && !Number.isNaN(f)) any = true;
        }
      }
    b.ring = true;
    if (!any) return false;
    b.why = 'in the air: the walk ends next to it';
    a.planGoal = { type: 'getToBlock', p: { x: b.x, y: b.y, z: b.z }, face: false, high: 0 };
    a.noProgress = undefined;
    a.partialFrom.clear();
    a.offPathFrom.clear();
    this.log.info(`goto: no way onto the node under ${b.x},${b.y},${b.z} (${why}): the walk ends next to the cell`);
    return true;
  }

  /**
   * A full main search from where the body stands went nowhere (no partial end 5+ blocks off) with the feet within
   * NEAR_END of a `beside` goal's cell (nearGoal). The walk is as near as its searches get it. R6's way onto a perch and
   * R7's node under an air cell switch to next to it first. Then what can still say something new from this node:
   * - the search was exhaustive (not cut by its budget): a bigger budget or the long dig search finds nothing it did not,
   *   only the levels can; one search at the last level (the dig way, the falls that hurt), then the answer;
   * - it was cut by its budget: no proof either way; each level above this one with its own search (as the ladder, the
   *   level's search at the main budget: a 2 x 2 tower's stair is found at the dig way's level and missed at the falls'
   *   within the same budget), then at the last level the ladder's bigger and long dig searches once, then the answer.
   * Skipped either way: the bigger and long dig searches at every level but the last, the failures' rounds and the
   * "why" searches' bigger retries. The answer is giveUp (the "why" searches, then finishShort). True when it handled the
   * result; false when the ladder's own retry below (`retry`: the bigger or the long dig search) is to run.
   */
  private nearNoWay(a: Active, why: string, limited = false, retry?: () => boolean, s0?: { x: number; y: number; z: number }): boolean {
    const n = this.nearGoal(a);
    if (!n) return false;
    this.loop.release();
    a.why = why;
    if (this.perchBeside(a, why) || this.besideRing(a, why)) {
      a.replan = 'retry';
      a.waitUntil = a.t + 1;
      return true;
    }
    if (this.placeEnd(a, undefined, s0, why)) return true; // only a placed block gets nearer: no level does
    a.near ??= a.t;
    const last = this.lastLevel(a);
    const next = limited ? this.nextLevel(a) : a.level !== last ? last : undefined;
    if (next !== undefined) {
      a.level = next;
      a.long = false;
      a.nearSearch = true;
      a.noProgress = undefined;
      a.replan = 'retry';
      a.waitUntil = a.t + 1;
      this.log.info(`goto: no way nearer from here (${why}), ${n.dist.toFixed(1)} blocks from the goal's cell: ${limited ? 'the next' : 'the last'} level's search (level ${next}) to the goal or the node nearest it${limited ? '' : ', then the answer'}`);
      return true;
    }
    if (limited && retry?.()) {
      a.nearSearch = true; // the ladder's bigger or long dig search at the last level, towards the node nearest the goal too
      return false;
    }
    this.log.info(`goto: no way nearer from here (${why}), ${n.dist.toFixed(1)} blocks from the goal's cell: the answer now`);
    this.giveUp(a);
    return true;
  }

  /**
   * A `beside` goto that ends without a way to its goal while the body stands near it (nearGoal): within reach of the
   * cell (the eye within NEAR_REACH of its centre) `ok` with a note, farther a failure `stopped short`; both say how far
   * the body stopped and why (the "why" searches' cause). True when it finished the goto.
   */
  private finishShort(a: Active, c: ReachCause | undefined): boolean {
    const n = this.nearGoal(a);
    if (!n) return false;
    const dist = +n.dist.toFixed(2);
    const eye = +n.eye.toFixed(2);
    const within = n.eye <= NEAR_REACH + 1e-9;
    const why = shortWhy(c, a.why);
    const what = a.beside?.what ?? (a.perchGoal ? `on ${a.perchGoal.on}` : (this.grid.cls(n.x, n.y, n.z)?.name ?? '?'));
    a.report.short = { dist, eye, within, why };
    if (a.near !== undefined) a.report.nearTicks = a.t - a.near;
    const cell = `the goal's cell ${n.x},${n.y},${n.z} (${what})`;
    if (within) {
      const note = `${cell} cannot be reached: ${why}; stopped ${blocksText(dist)} from it`;
      this.log.info(`goto: ${note}`);
      a.finish({ ok: true, note });
      return true;
    }
    const note = `${dist.toFixed(1)} blocks from ${cell}: ${why}`;
    this.log.info(`goto: stopped short, ${note}`);
    a.finish({ ok: false, reason: 'stopped short', ...(c ? { cause: causeTag(c) } : {}), note: note + this.heldWords(a) });
    return true;
  }

  /**
   * Why a block goal nobody stands in is unreachable: unloaded; an open cell over nothing to stand on (mid-air) is a
   * block placed under it away (`place`) unless the cell is sealed; anything else (a wall, lava) the world.
   */
  private unstandableCause(x: number, y: number, z: number, start: LocatedNode): ReachCause {
    const c = this.grid.cls(x, y, z);
    if (!c) return { cls: 'unloaded', rules: [] };
    if (c.boxes.length === 0 && !c.liquid && !sealedPocket(this.grid, { x, y, z }, start)) return { cls: 'rule', rules: ['place'] };
    return { cls: 'world', rules: [] };
  }

  /** cell (x, y, z) is a dive node whose water column ends in anything but air (astar `riseTicks` Infinity). */
  private diveGoalUnderRoof(x: number, y: number, z: number): boolean {
    if (this.grid.dive(x, y, z) !== y) return false;
    for (let k = 1; k <= 48; k++) {
      const w = this.grid.water(x, y + k, z);
      if (w === undefined) return false;
      if (w) continue;
      return !(this.grid.free(x, y + k, z) === true && this.grid.cls(x, y + k, z)?.liquid === undefined);
    }
    return false;
  }

  /** The options the goto's last level plans with: the owner's rules the "why" searches lift. */
  private ownerOptions(a: Active): PathOptions {
    const o = this.planOptions(a.opts, a.noBreak);
    const dig = this.digWayOn(a);
    if (dig && !a.opts.allowBreak) {
      o.allowBreak = true;
      o.digWay = { left: this.digBudget(a) - a.dug };
    }
    if (o.falls) o.falls = lastResortFalls(o.falls, dig);
    return o;
  }

  /**
   * Starts the "why" searches; false when the cause needs none (an unloaded goal the body can still head for, a
   * sealed goal) or none can run (no start node).
   */
  private startExplain(a: Active): boolean {
    a.explained = true;
    const gp = goalPoint(a.goal);
    if (gp?.y === undefined) return false;
    const st = this.loop.state;
    const start = this.startOf(st.pos, this.preferNode(st)); // a perch too
    let frontier = false;
    if (this.grid.cls(Math.floor(gp.x), Math.floor(gp.y), Math.floor(gp.z)) === undefined) {
      a.cause = { cls: 'unloaded', rules: [] };
      // the owner's rules closed the loaded world round the body (an exhaustive search touching no unloaded cell):
      // not (c), whatever opens the way to the unloaded world is the answer
      if (!start || (a.lastMain !== 'none' && !a.looped) || a.frontierLegs >= FRONTIER_MAX_LEGS) return false;
      frontier = true;
    }
    if (!start) return false;
    // a goal under water with no air straight over it (a flooded cave's roof): no plan ends there (a dive goal needs
    // its way up), whatever rule is lifted
    if (!frontier && this.diveGoalUnderRoof(Math.floor(gp.x), Math.floor(gp.y), Math.floor(gp.z))) {
      a.cause = { cls: 'world', rules: [] };
      return false;
    }
    if (!frontier && sealedPocket(this.grid, { x: Math.floor(gp.x), y: Math.floor(gp.y), z: Math.floor(gp.z) }, start)) {
      a.cause = { cls: 'world', rules: [] }; // the goal is sealed in bedrock (or lava): no search needed
      return false;
    }
    dropSearch(a);
    a.follower = undefined;
    a.action = undefined;
    a.replan = undefined;
    this.loop.release();
    const owner = this.ownerOptions(a);
    const ask = { owner, start, cur: REACH_RULES, big: false, frontier };
    a.explain = { ...ask, stage: 'all', queue: [], used: [], search: this.explainSearch(a, ask), searches: 1 };
    this.log.info(`goto: no way under the rules (${a.why ?? 'no path'}); asking why, with every rule lifted${frontier ? ' (towards the unloaded world)' : ''}`);
    return true;
  }

  /** The options of a "why" search: `run.cur` lifted, the frontier end when the way to the unloaded world is asked. */
  private explainOptions(a: Active, run: ExplainAsk): PathOptions {
    const o = relaxOptions(run.owner, run.cur, { hp: this.health?.(), dug: a.dug });
    if (run.frontier) o.frontier = true;
    else delete o.frontier;
    if (run.start.perch) o.startFeet = run.start.feet; // from the perch the body is on
    else delete o.startFeet;
    return o;
  }

  /**
   * A "why" search from the run's start to the goto's goal with `run.cur` lifted: in the worker with the main budget
   * (BIG_SEARCH x when `run.big`) when it can, else in-thread in slices.
   */
  private explainSearch(a: Active, run: ExplainAsk): Search {
    const o = this.explainOptions(a, run);
    const client = this.plannerFor();
    const goal = plainGoal(a.planGoal);
    if (client && goal) {
      const saved = a.pathOpts;
      const big = a.big;
      a.pathOpts = o;
      a.big = run.big;
      if (run.small) a.scale = NEAR_SINGLE;
      const spec = this.workerSpec(a, true);
      a.pathOpts = saved;
      a.big = big;
      a.scale = undefined;
      if (spec) return { s: client.search('main', run.start, goal, spec, this.worldGen), kind: 'main', via: 'worker', reason: 'retry', tick: a.t, slices: 0, goal: a.planGoal };
    }
    const b = this.workerBudgets;
    const k = (run.big ? BIG_SEARCH : 1) * (run.small ? NEAR_SINGLE : 1);
    return { s: new PathSearch(this.grid, run.start, a.planGoal, { ...o, maxNodes: this.pathOpts.maxNodes ?? b.mainNodes * k, maxMs: this.pathOpts.maxMs ?? b.mainMs * k }), kind: 'main', via: 'thread', reason: 'retry', tick: a.t, slices: 0, goal: a.planGoal };
  }

  /**
   * Track RF55 (Realm check 51): the cells of the goal's pocket when the goal stays closed off with `rule` alone lifted
   * (reach.ts goalSealed under the break rules a "why" search with it lifted digs by: protectedArea, the built, liquid
   * and gravity relaxes, the build's kept cells), undefined when it does not or cannot tell. A sealed goal is a proof
   * (goalSealed): no search under those rules reaches it, so the rule alone is no answer. Not towards the unloaded world.
   */
  private sealedWith(a: Active, run: ExplainRun, rule: ReachRule): number | undefined {
    if (run.frontier) return undefined;
    const o = this.explainOptions(a, { ...run, cur: [rule] });
    const kept = this.breakRules().kept;
    const rules: BreakRules = { protectedBlocks: o.protectedBlocks, protectedArea: o.protectedArea, allowGravityAbove: o.allowGravityAbove ?? false, ...(o.relax ? { relax: o.relax } : {}), ...(kept ? { kept } : {}) };
    const n = goalSealed(this.grid, a.planGoal, run.start, rules);
    if (n !== undefined) this.log.info(`goto: why search (${rule} lifted): not needed, the goal stays closed off with it lifted (${plural(n, 'cell')} inside)`);
    return n;
  }

  /** One tick of the "why" searches: the body holds still; an answer ends the goto with its cause. */
  private stepExplain(a: Active, s: InputLoopState): void {
    const run = a.explain!;
    this.idleBody(s);
    a.guard.idle();
    let res = run.search.s.step(this.sliceMs);
    if (!res && run.search.s instanceof WorkerSearch && run.search.s.failed) {
      // the worker went away: the same search in-thread
      const o = this.explainOptions(a, run);
      const k = (run.big ? BIG_SEARCH : 1) * (run.small ? NEAR_SINGLE : 1);
      run.search = { ...run.search, s: new PathSearch(this.grid, run.start, a.planGoal, { ...o, maxNodes: this.workerBudgets.mainNodes * k, maxMs: this.workerBudgets.mainMs * k }), via: 'thread' };
      res = run.search.s.step(this.sliceMs);
    }
    if (!res) return;
    this.record(a, res, run.search);
    a.report.planMs += res.ms;
    // towards an unloaded goal from a closed loaded world: a way to the frontier is a way
    const found = res.status === 'found' || (run.frontier && res.frontier === true);
    const cut = !found && res.limited;
    this.log.info(`goto: why search (${run.cur.length === REACH_RULES.length ? 'every rule lifted' : `${run.cur.join(' + ')} lifted`}${run.big ? `, ${BIG_SEARCH} x the budget` : ''}): ${found && res.status !== 'found' ? 'a way to the unloaded world' : res.status}${cut ? ' (cut by its budget)' : ''}, ${res.expanded} expanded`);
    if (run.stage === 'all') {
      // (not at a near end: the answer comes now, a cut search is the budget's answer)
      if (cut && !run.big && run.searches < EXPLAIN_MAX_SEARCHES && a.near === undefined) {
        // a search cut by its budget is no answer: once more with BIG_SEARCH x the budget (the rest of the run too)
        run.big = true;
        run.searches++;
        run.search = this.explainSearch(a, run);
        return;
      }
      if (!found) {
        a.cause = { cls: cut ? 'budget' : 'world', rules: [] };
        this.finishUnreachable(a);
        return;
      }
      run.used = rulesOnPath(this.grid, res.path, run.owner);
      run.fall = fallOnPath(this.grid, res.path, run.owner);
      if (run.used.length === 0) {
        // the way breaks no rule: walk it (the goto's own searches price each dug block at the owner's
        // digPenalty, which puts a dug way of a few blocks past their budget; the "why" search, weighted and without
        // the dig price, found it in a few hundred nodes). Once or twice a goto; then, or for a way to the unloaded
        // world, the answer: the owner's way is open and the goto did not make it (cut searches, a walk that stuck): (d)
        if (res.status === 'found' && res.path.length > 1 && a.openWalks < OPEN_WALKS) {
          this.walkOpenWay(a, res.path);
          return;
        }
        a.cause = { cls: 'budget', rules: [] };
        this.finishUnreachable(a);
        return;
      }
      // a goto that digs anyway, whose searches were cut, plans on weighted once before a rule is the answer:
      // the way the rule opens may have a dug twin its searches did not reach (allowPlace off: a stair dug up a ravine's
      // wall or a tower, where the "why" way pillars). and one whose walk stuck (move timeouts): its plans
      // were ways under the owner's rules, so the rule is no answer yet (lava:1:10: three drops timed out on a dug way,
      // the "why" way digs beside lava, the owner's way existed)
      // (at a near end too: from a node where every search was cut, the weighted open way is what found the
      // stair up the bench's pits:3:9 tower)
      const stuck = /^(move timeout|stuck)$/.test(a.why ?? '');
      // (not when only a placed block reaches the goal: no dug twin exists, reach.ts goalNeedsPlace)
      if (a.opts.allowBreak && a.openWalks === 0 && (stuck || /search limit hit|cut by its budget/.test(a.why ?? '')) && !(run.used.includes('place') && this.needsPlace(a, run.start) !== undefined)) {
        this.walkOpenWay(a, undefined, stuck);
        return;
      }
      // falls closed for a moment (a hostile near ...): a way over a fall may stand beside the one this search
      // took (its digs cost nothing, a fall its HP: a tower of planks is dug through, not dropped from); the fall rule
      // alone is asked first, so a goto that can hold for it does
      const passing = run.owner.falls?.afterBlock !== undefined && !run.used.includes('falls');
      if (run.used.length === 1 && !passing) {
        a.cause = { cls: 'rule', rules: run.used };
        this.finishUnreachable(a);
        return;
      }
      // several rules on that path: each alone, the ones it broke first
      run.stage = 'single';
      run.queue = run.used.length === 1 ? ['falls'] : [...(passing ? (['falls'] as ReachRule[]) : []), ...run.used, ...REACH_RULES.filter((r) => !run.used.includes(r) && !(passing && r === 'falls'))];
      // at a near end only the rules the open way broke, each with NEAR_SINGLE x the budget (they only name it)
      if (a.near !== undefined) {
        run.queue = run.queue.filter((r) => run.used.includes(r) || (passing && r === 'falls'));
        run.small = true;
      }
    } else if (found) {
      if (run.cur.includes('falls')) run.fall = fallOnPath(this.grid, res.path, run.owner) ?? run.fall;
      a.cause = { cls: 'rule', rules: [...run.cur] };
      this.finishUnreachable(a);
      return;
    }
    // Track RF55 (Realm check 51): a rule that, lifted alone, leaves the goal closed off (goalSealed under the break rules
    // with it lifted) opens no way: no search for it. On the Realm a goal in a glass pocket inside the base took four
    // single-rule searches of 2 s each, every one cut by its budget (8 of the refusal's 8.6 s)
    let next = run.queue.shift();
    while (next !== undefined && run.searches < EXPLAIN_MAX_SEARCHES && this.sealedWith(a, run, next) !== undefined) {
      run.skipped = (run.skipped ?? 0) + 1;
      next = run.queue.shift();
    }
    if (next === undefined || run.searches >= EXPLAIN_MAX_SEARCHES) {
      // no rule alone opens the way: the ones the open path broke, together
      a.cause = { cls: 'rule', rules: run.used };
      this.finishUnreachable(a);
      return;
    }
    run.cur = [next];
    run.searches++;
    run.search = this.explainSearch(a, run);
  }

  /**
   * a way the "why" search found breaks none of the owner's rules (stepExplain): the goto plans on, its
   * searches weighted (OPEN_WEIGHT x the heuristic) and, when it digs anyway, each dug block at DIG_WAY_PRICE, so they
   * reach a dug way their plain budget did not; the found way itself is walked when that search goes nowhere (it digs
   * freely: its digs cost it nothing). The failures start one short of the limit again; the "why" searches may run
   * once more when the goto fails after all.
   */
  private walkOpenWay(a: Active, path?: PathNode[], stuck = false): void {
    a.openWalks++;
    a.openPath = path;
    a.explain = undefined;
    a.explained = false;
    a.cause = undefined;
    a.report.failures = Math.max(0, this.maxFailures - 2);
    a.noProgress = undefined;
    a.replan = 'retry';
    a.waitUntil = a.t + 1;
    this.loop.release();
    this.log.info(path ? `goto: the way the "why" search found breaks no rule (${plural(path.length, 'node')}): planning on with the searches weighted (open walk ${a.openWalks}/${OPEN_WALKS})` : `goto: ${stuck ? 'the walk stuck' : 'the searches were cut'}: planning on with them weighted before the answer (open walk ${a.openWalks}/${OPEN_WALKS})`);
  }

  /** the open way (walkOpenWay) adopted as the goto's path when the weighted search went nowhere. */
  private adoptOpenWay(a: Active): boolean {
    const p = a.openPath;
    a.openPath = undefined;
    if (!p || p.length < 2) return false;
    // (only from where the body is: the weighted plans moved it since the "why" search, and a way from where it was
    // is "off the path" at once, caves:2:6; from the node nearest the body when it stands within a step of one)
    const pos = this.loop.state.pos;
    let from = -1;
    let best = 1.5;
    for (let i = 0; i < p.length - 1; i++) {
      const n = p[i]!;
      const d = Math.hypot(n.x + 0.5 - pos.x, n.z + 0.5 - pos.z);
      if (d < best && Math.abs(n.feet - pos.y) < 1.1) {
        best = d;
        from = i;
      }
    }
    if (from < 0) {
      this.log.info(`goto: the way the "why" search found starts away from the body; not walked`);
      return false;
    }
    this.log.info(`goto: walking the way the "why" search found (${plural(p.length - from, 'node')})`);
    a.path = from === 0 ? p : [{ ...p[from]!, move: 'start' }, ...p.slice(from + 1)];
    a.status = 'found';
    a.way = undefined;
    a.aheadBlocked = false;
    a.doors = [];
    a.actedUpTo = -1;
    a.report.segments++;
    this.startLeg(a, 0);
    return true;
  }

  // ---- a walk keeps to its way (nav/way.ts; docs/dev/pathfinding.md "A walk keeps to its way") ------------

  /** A walk to a place (a `block` or an `xz` goal): its plans are logged at INFO. */
  private walkGoal(a: Active): boolean {
    return a.goal.type === 'block' || a.goal.type === 'xz';
  }

  /** The way the first plan looks at: a resume's kept way to the same goal (RESUME_KEEP_MS at most), else GotoOptions.way. */
  private handedWay(goal: NavGoal, o: NavGotoOptions): KeptWay | undefined {
    const last = this.lastWay;
    if (o.resume && last?.goal === JSON.stringify(goal) && Date.now() - last.at <= RESUME_KEEP_MS) {
      this.lastWay = undefined;
      return { path: last.path, whole: last.whole, source: 'resumed', from: 0 };
    }
    const w = o.way;
    if (!w || w.length < 2) return undefined;
    const end = w[w.length - 1]!;
    return { path: [...w], whole: goalTest(goal, this.grid).done(end.x, end.y, end.z, end.feet), source: 'handed', from: 0 };
  }

  /** A goto interrupted while it walked a kept way leaves it for its resume; an arrival forgets it. */
  private rememberWay(a: Active, r: SkillResult): void {
    const goal = JSON.stringify(a.goal);
    if (r.ok) {
      if (this.lastWay?.goal === goal) this.lastWay = undefined;
      return;
    }
    if (r.reason !== 'interrupted' || !a.way || a.path.length - 1 - Math.max(0, a.passedAbs) < 1) return;
    this.lastWay = { goal, path: wayFrom(a.path, Math.max(0, a.passedAbs)), whole: a.way.whole, at: Date.now() };
  }

  /**
   * The first plan with a handed way, or a re-plan after a correction or a step off the path while a kept way is walked:
   * the way is walked on from the node the body stands on (no search), or rejoined a few nodes on (a small search to any
   * of them); the body far off it (REJOIN_MAX), a node of it no longer standable, any other re-plan (a block changed on
   * it, a move timed out, an action failed, the body stuck): the way is dropped and the goto plans afresh. Returns true
   * when the way was taken (walked or its rejoin search started).
   */
  private keepWay(a: Active, s: InputLoopState, start: LocatedNode, reason: ReplanReason): boolean {
    let k: KeptWay | undefined;
    if (!this.keepWays) {
      a.way = undefined;
      return false;
    }
    if (a.handed) {
      k = a.handed;
      a.handed = undefined;
    } else if (a.way && (reason === 'correction' || reason === 'off_path')) {
      k = { path: a.path, whole: a.way.whole, source: a.way.source, from: Math.max(0, a.passedAbs) };
    }
    if (a.way && !k && reason !== 'start') this.log.debug(`goto: the way kept is dropped (a ${reason} re-plan)`);
    a.way = undefined;
    if (!k || a.big || a.long || a.nearSearch || a.corridor) return this.wayDropped(a, k);
    // a handed way is looked at whole (a resume finds the body anywhere along it); the goto's own from the node last passed
    const all = k.source !== 'own';
    const lo = all ? 0 : Math.max(0, k.from - WAY_BACK);
    const hi = Math.min(k.path.length - 2, all ? k.path.length - 2 : k.from + WAY_AHEAD);
    if (hi < lo) return this.wayDropped(a, k);
    // the node the body stands on: the start node itself when the way has it, else the nearest within WAY_ON_H / WAY_ON_V
    let on = -1;
    for (let i = lo; i <= hi; i++) {
      const n = k.path[i]!;
      if (n.x === start.x && n.y === start.y && n.z === start.z) on = i;
    }
    if (on < 0) on = nodeOnWay(k.path, s.pos, lo, hi);
    // (the goto's own way is rejoined only from a node of it: a body off it plans afresh, as before. In the open a fresh plan
    // from where the body is takes the straight line on, and a rejoin's kink made the pure pursuit cut across it and go off
    // the path a second time; the turn back this guards against comes from handed ways left by the guard)
    if (on < 0 && k.source === 'own') return this.wayDropped(a, k);
    const near = on >= 0 ? undefined : nearestOnWay(k.path, s.pos, all ? lo : k.from, hi);
    const from = on >= 0 ? on : near?.i;
    if (from === undefined) {
      this.log.info(`goto: off its way by more than ${REJOIN_MAX} blocks at ${fmt(s.pos)}: planning afresh`);
      return this.wayDropped(a, k);
    }
    const broken = wayBroken(this.grid, k.path, from);
    if (broken >= 0) {
      const n = k.path[broken]!;
      this.log.info(`goto: node ${broken} of its way (${n.move} ${n.x} ${n.feet.toFixed(1)} ${n.z}) can no longer be stood on: planning afresh`);
      return this.wayDropped(a, k);
    }
    if (on >= 0) {
      const path = wayFrom(k.path, on);
      a.report.plans.push({ reason, tick: a.t, status: k.whole ? 'found' : 'partial', nodes: path.length, expanded: 0, ms: 0, slices: 0, way: 'on', blocks: +wayBlocks(path).toFixed(1) });
      this.log.info(`goto: walking ${k.source === 'own' ? 'on along its way' : `the ${k.source} way`} from node ${on} of ${k.path.length - 1} (${reason}): ${plural(path.length, 'node')}, ${wayBlocks(path).toFixed(1)} blocks${k.whole ? '' : ', to its end near the goal'}`);
      this.walkPath(a, path, k.whole ? 'found' : 'partial');
      a.way = { whole: k.whole, source: k.source };
      if (k.source !== 'own' && reason === 'start') this.startKeep(a, path[0]!, reason);
      return true;
    }
    // off it by up to REJOIN_MAX: a small search back onto it, to any of its nodes from the nearest on
    // (joined from as many nodes on as the body is off it: from the nearest node itself the way back is square to the way, and
    // the pure pursuit cut the corner across it; a member farther on is still reached through the nearer ones when that is cheaper)
    const rlo = Math.min(k.path.length - 1, near!.i + Math.ceil(near!.d));
    const rhi = Math.min(k.path.length - 1, rlo + WAY_AHEAD);
    const goal: NavGoal = { type: 'any', goals: k.path.slice(rlo, rhi + 1).map((n) => ({ type: 'block' as const, p: { x: n.x, y: n.y, z: n.z } })) };
    const o: PathOptions = { ...a.pathOpts, maxNodes: REJOIN_NODES, maxMs: REJOIN_MS };
    delete o.frontier;
    delete o.nearEnd;
    delete o.perchGoal;
    if (start.perch && start.feet !== undefined) o.startFeet = start.feet;
    else delete o.startFeet;
    delete o.startCut;
    this.log.info(`goto: ${near!.d.toFixed(1)} blocks off its way at ${fmt(s.pos)} (${reason}): rejoining it (nodes ${rlo} to ${rhi} of ${k.path.length - 1})`);
    a.search = { s: new PathSearch(this.grid, start, goal, o), kind: 'main', via: 'thread', reason, tick: a.t, slices: 0, goal, rejoin: { way: k, lo: rlo, hi: rhi } };
    this.idleBody(s);
    return true;
  }

  /** No way kept: the goto plans afresh (and asks for the corridor a handed way had made it skip). Returns false. */
  private wayDropped(a: Active, k: KeptWay | undefined): false {
    if (k && k.source !== 'own' && !a.report.corridor) this.requestCorridor(a, 'start');
    return false;
  }

  /** The rejoin search's answer: its way and the kept way's rest after the node it reached; none: the goto plans afresh. */
  private onRejoinResult(a: Active, res: PathResult, search: Search): boolean {
    this.record(a, res, search, { way: 'rejoin' });
    const r = search.rejoin!;
    const end = res.path.at(-1);
    let j = -1;
    if (res.status === 'found' && end) {
      for (let i = r.lo; i <= r.hi && i < r.way.path.length; i++) {
        const n = r.way.path[i]!;
        if (n.x === end.x && n.y === end.y && n.z === end.z) j = i;
      }
    }
    if (j < 0) {
      this.log.info(`goto: no way back onto its way (${res.status}, ${res.expanded} expanded): planning afresh`);
      this.wayDropped(a, r.way);
      a.replan = search.reason;
      a.waitUntil = a.t;
      this.loop.release();
      return false;
    }
    const path = res.path.concat(r.way.path.slice(j + 1));
    this.log.info(`goto: back onto its way at node ${j} by ${plural(res.path.length, 'node')} (${wayBlocks(res.path).toFixed(1)} blocks): ${plural(path.length, 'node')}, ${wayBlocks(path).toFixed(1)} blocks`);
    this.walkPath(a, path, r.way.whole ? 'found' : 'partial');
    a.way = { whole: r.way.whole, source: r.way.source };
    if (r.way.source !== 'own' && search.reason === 'start') this.startKeep(a, path[0]!, search.reason);
    return true;
  }

  /** A fresh plan from where the body took a handed way, searched while it walks the way (onKeepResult compares them). */
  private startKeep(a: Active, start: PathNode, reason: ReplanReason): void {
    const search = this.newSearch(a, start, 'main', reason);
    search.kind = 'upgrade';
    search.keep = true;
    search.noInterim = true;
    a.search = search;
  }

  /**
   * The fresh plan searched beside a handed way: it replaces the way only when it reaches the goal and is clearly shorter
   * (way.ts clearlyShorter) with no more digs, places or doors; from where the two meet (spliced there), or, when they do
   * not meet, counting the walk back to where the fresh plan starts (a re-plan from where the body is). Else the way is
   * walked on; a way that ends near the goal takes the fresh plan's last steps from its end when the fresh plan passes it.
   */
  private onKeepResult(a: Active, res: PathResult, search: Search): void {
    this.record(a, res, search, { upgrade: true });
    const rec = a.report.plans[a.report.plans.length - 1]!;
    if (!a.way) return; // the way was dropped meanwhile: the walk planned afresh
    rec.kept = 'way';
    if (res.status !== 'found' || res.path.length < 2) {
      this.log.info(`goto: the fresh plan beside the way is ${res.status} (${res.expanded} expanded): walking on along the way`);
      return;
    }
    const gp = goalPoint(a.goal);
    const last = a.path[a.path.length - 1]!;
    const toGoal = a.way.whole || !gp ? 0 : Math.hypot(gp.x - (last.x + 0.5), gp.y === undefined ? 0 : gp.y - last.feet, gp.z - (last.z + 0.5));
    const at = new Map<number, number>();
    res.path.forEach((n, j) => at.set(cellKey(n.x, n.y, n.z), j));
    const from = a.action ? a.action.node : Math.max(0, a.passedAbs);
    let k = -1;
    let j = -1;
    for (let i = from; i < a.path.length; i++) {
      const n = a.path[i]!;
      const m = at.get(cellKey(n.x, n.y, n.z));
      if (m !== undefined) {
        k = i;
        j = m;
        break;
      }
    }
    // they meet: the rests from there; they do not: the fresh plan from where it starts plus the walk back to it
    const keptRest = (k >= 0 ? wayBlocks(a.path, k) : wayBlocks(a.path, from)) + toGoal;
    const fresh = k >= 0 ? wayBlocks(res.path, j) : wayBlocks(a.path, 0, from) + wayBlocks(res.path);
    const fewer = k >= 0 ? wayActions(res.path, j) <= wayActions(a.path, k) : wayActions(res.path) <= wayActions(a.path, from);
    const verdict = `the fresh plan ${fresh.toFixed(1)} blocks against the way's ${keptRest.toFixed(1)}${k >= 0 ? ` from node ${k}, where they meet` : ', which it does not meet'}`;
    if (clearlyShorter(fresh, keptRest) && fewer) {
      rec.kept = 'fresh';
      if (k >= 0) {
        a.path = a.path.slice(0, k + 1).concat(res.path.slice(j + 1));
        a.status = 'found';
        a.aheadBlocked = false;
        a.doors = a.doors.filter((d) => d.closeAt <= k);
        a.actedUpTo = Math.min(a.actedUpTo, k);
        a.report.upgrades = (a.report.upgrades ?? 0) + 1;
        a.way = { whole: true, source: 'own' };
        if (!a.action) this.startLeg(a, a.follower ? a.legFrom + a.follower.passedIndex : a.passedAbs);
        this.log.info(`goto: ${verdict}: the fresh plan is clearly shorter, taken from there`);
      } else {
        a.way = undefined;
        if (!a.action && a.replan === undefined) a.replan = 'upgrade';
        this.log.info(`goto: ${verdict}: the fresh plan is clearly shorter, re-planning from here`);
      }
      return;
    }
    this.log.info(`goto: ${verdict}: walking on along the way`);
    // a way that ends near the goal: the fresh plan's last steps from the way's end, when it passes there
    if (!a.way.whole) {
      const e = at.get(cellKey(last.x, last.y, last.z));
      if (e !== undefined && e < res.path.length - 1) {
        const oldLast = a.path.length - 1;
        a.path = a.path.concat(res.path.slice(e + 1));
        a.status = 'found';
        a.way = { whole: true, source: a.way.source };
        if (a.legTo === oldLast && !a.action) this.startLeg(a, a.follower ? a.legFrom + a.follower.passedIndex : oldLast);
      }
    }
  }

  /**
   * no keys while the body waits for a plan or a corridor; in water it holds its depth instead (jump
   * while it sinks: about level, the head stays where it was), so a body under water does not sink to the
   * bottom between plans (the Realm, 2026-11-06: following through a cave pool).
   */
  private idleBody(s: InputLoopState): void {
    if (bodyInWater(this.cellOf, s)) this.loop.setCommand({ forward: 0, strafe: 0, sprint: false, sneak: false, jump: s.vel.y < 0 });
    else this.loop.release();
  }

  /**
   * the node a plan from feet `pos` starts at: `locateNode`'s, else the perch the body rests on (astar
   * `locateStart`: a fence's top, which the stand rule has no node for). Not a safe node: `lastSafe` stays locateNode's.
   */
  private startOf(pos: Vec3, prefer: 'swim' | 'climb' | undefined): LocatedNode | undefined {
    return this.perch ? locateStart(this.grid, pos, prefer, this.lowPerch) : locateNode(this.grid, pos, prefer);
  }

  /**
   * Standing on a standable node, on the ground, out of liquids. locateNode only, never the perch: the safe
   * node is where a retreat walks back to, and no move goes into a perch (decision 39).
   */
  private safeHere(s: InputLoopState): LocatedNode | undefined {
    if (!s.onGround || s.inWater || s.inLava) return undefined;
    return locateNode(this.grid, s.pos);
  }

  /**
   * the node kind a plan starts from: a swim node in water, a climb node off the ground on a climber.
   * "in water" as water.ts `bodyInWater` says (a body bobbing at the surface leaves the physics test for
   * a tick); locateNode then finds the surface node or, under water, the dive node.
   */
  private preferNode(s: Pick<InputLoopState, 'pos' | 'onGround' | 'inWater'>): 'swim' | 'climb' | undefined {
    if (bodyInWater(this.cellOf, s)) return 'swim';
    if (!s.onGround && this.grid.climbable(Math.floor(s.pos.x), Math.floor(s.pos.y + 1e-3), Math.floor(s.pos.z))) return 'climb';
    return undefined;
  }

  // ---- the levels and the dig way (nav/digway.ts) -------------------------------------------------------

  /**
   * The dig way is open: on, the dig action is wired, and the goto does not dig anyway with its budget not spent, or
   * it digs anyway at a price above DIG_WAY_PRICE (digway.ts).
   */
  private digWayOn(a: Active): boolean {
    if (a.opts.digWay === false) return false; // this goto never digs (a builder's walk)
    if (!this.digWay() || this.actions.dig === undefined) return false;
    if (a.opts.allowBreak) return (this.digPenalty?.() ?? 0) > DIG_WAY_PRICE;
    return a.dug < this.digBudget(a);
  }

  /** The blocks the dig way may dig in this goto: DIG_WAY_MAX_BLOCKS, or DIG_OUT_MAX_BLOCKS once the body is shut in. */
  private digBudget(a: Active): number {
    return a.shutIn ? DIG_OUT_MAX_BLOCKS : DIG_WAY_MAX_BLOCKS;
  }

  /**
   * docs/dev/pathfinding.md "Shut in": the goto's last level ended in an exhaustive `none` that touched no
   * unloaded world: the cells the body can walk, swim, drop or dig DIG_WAY_MAX_BLOCKS to are a closed pocket and the
   * goal is not in it (the foot of a shaft a mining walk dug down and pillared out of, a pit). Nothing but more
   * digging leaves it, so the dig way plans once more with DIG_OUT_MAX_BLOCKS (the same rules: natural terrain, no
   * slow block, nothing in the base, no fall that hurts before the last level). Once a goto; not for a goto that digs
   * anyway, nor towards a corridor waypoint, nor for a body trapped in water (the water dig-out is the only dig from
   * water, with its own steps: `res.digOut`). Returns true when it plans again.
   */
  private digOutShutIn(a: Active, res: PathResult, search: Search): boolean {
    // a search cut at a cost bound (a near walk's maxWay, a short walk's step) is exhaustive only within the bound: a
    // body on open grass beside a closed room reads `none` there too, so it proves no shut-in
    if (a.shutIn || a.opts.allowBreak || a.opts.digWay === false || search.wp !== undefined || a.pathOpts.maxCost !== undefined) return false;
    if (!this.digWay() || this.actions.dig === undefined || res.status !== 'none' || res.unknown || res.limited || res.digOut) return false;
    if (a.dug >= DIG_OUT_MAX_BLOCKS) return false;
    a.shutIn = true;
    a.report.shutIn = true;
    if (a.level === 0) a.level = 1;
    a.noProgress = undefined;
    a.replan = 'retry';
    a.waitUntil = a.t + 1;
    this.log.info(`goto: shut in (${a.why ?? 'no path'}): no way out on foot or with ${DIG_WAY_MAX_BLOCKS} dug blocks; digging out, up to ${DIG_OUT_MAX_BLOCKS - a.dug} natural blocks`);
    return true;
  }

  /**
   * docs/dev/pathfinding.md "The body inside a block"; decisions/0126-fire-escape-and-held-witch.md: no node to
   * start from because a block's box is where the body is (its feet or head cell: a /fill, a block placed into the
   * body, a falling block landed on it). Nothing moves until the server pushes the body out (the Realm, 2026-11-22:
   * about 12 s, every walk and the fight's approach `unreachable` meanwhile; a flat test server: never, 5 of 5 deaths
   * to a witch 8 off). With the dig way on (or the goto digging anyway) the block is dug, under the dig way's rules:
   * natural terrain unless the goto digs anyway, nothing the break rules refuse (a liquid beside, a gravity block
   * above, the protected area). At most INSIDE_DIG_MAX a goto; no failure is counted while it digs. True when it acts.
   */
  private digInside(a: Active, s: InputLoopState): boolean {
    const dig = this.actions.dig;
    if (!dig || s.inWater || s.inLava || (!a.opts.allowBreak && !this.digWay())) return false;
    if (a.insideDig) {
      a.replan = 'retry';
      a.waitUntil = a.t + 5;
      return true;
    }
    if ((a.insideDigs ?? 0) >= INSIDE_DIG_MAX) return false;
    const x = Math.floor(s.pos.x);
    const z = Math.floor(s.pos.z);
    const fy = Math.floor(s.pos.y + 1e-3);
    for (const y of [fy, fy + 1]) {
      const c = this.grid.cls(x, y, z);
      if (!c || c.boxes.length === 0 || c.liquid) continue;
      if (y === fy && fy + c.top <= s.pos.y + 1e-3) continue; // a box under the feet (a slab stood on) is the floor
      if (!a.opts.allowBreak && !isNaturalTerrain(c.name)) return false;
      const why = breakBlocker(this.grid, x, y, z, this.breakRules());
      if (why !== undefined) {
        this.log.info(`goto: the body is inside ${c.name} at ${x},${y},${z}; not dug (${why})`);
        return false;
      }
      a.insideDigs = (a.insideDigs ?? 0) + 1;
      a.insideDig = true;
      a.dug++;
      this.log.info(`goto: the body is inside ${c.name} at ${x},${y},${z} (no node to start from): digging it out`);
      a.replan = 'retry';
      a.waitUntil = a.t + INSIDE_DIG_WAIT;
      void dig({ x, y, z }).then(
        (r) => {
          if (this.active !== a) return;
          a.insideDig = false;
          a.waitUntil = Math.min(a.waitUntil, a.t + 1);
          if (!r.ok) this.log.info(`goto: digging out of ${c.name} at ${x},${y},${z} failed (${r.reason ?? 'failed'})`);
        },
        () => {
          if (this.active === a) a.insideDig = false;
        },
      );
      return true;
    }
    return false;
  }

  /**
   * digway.ts SHORT_DIG_GOAL: the short step the next main plan from `start` is, with the near walk's bound in blocks
   * (nearway.ts, from the goal's nearest member): the dig step once the walk step from this node found no way, else
   * the walk step for a goto that digs anyway at a dig price above DIG_WAY_PRICE (the owner's digPenalty) towards a
   * loaded goal within SHORT_DIG_GOAL of the node, until both steps found no way from it.
   * Not with a bound of the goto's own (maxWay, the falls' range after a closed level), towards a corridor waypoint, or
   * after an open way.
   */
  private shortStep(a: Active, start: { x: number; y: number; z: number }): { step: 'walk' | 'dig'; r: number } | undefined {
    const key = cellKey(start.x, start.y, start.z);
    if (a.shortDig) {
      if (a.shortDig.key === key) return { step: 'dig', r: a.shortDig.r };
      a.shortDig = undefined; // the body moved: from the new node the walk step first
    }
    // only above the dig way's price: at or under it the plain search digs a short way within its budget, and the
    // weighted dig search would only give a worse way (more pillars: 10 % slower on the mine e2e at the default 60)
    if ((a.pathOpts.costs?.dig ?? 0) <= DIG_WAY_PRICE) return undefined;
    if (!this.shortDigs || a.shortTried.has(key) || !this.longDigOn(a) || a.openWalks > 0 || a.opts.maxWay !== undefined || a.corridor || a.pathOpts.maxCost !== undefined || a.pathOpts.maxRange) return undefined;
    const d = goalDistance(a.planGoal, start);
    if (d === undefined || d > SHORT_DIG_GOAL || goalUnloaded(a.planGoal, this.grid)) return undefined;
    return { step: 'walk', r: nearWay(start, { x: start.x + d, y: start.y, z: start.z }) };
  }

  /**
   * Track DR2, decisions/0072-reachability.md "Addendum: an iron door that opens from the other side": a main plan
   * found no way from `s0` and the goal (or the body) is shut in a pocket whose only ways are closed iron doors none of
   * which opens from the outside (reach.ts ironDoorPocket, under the goto's break rules: the dig way's natural terrain
   * only for a goto that does not dig): no bigger search, level or "why" search gets through (on the Realm 29 to 54 s of
   * them, plans up to 8 s), so the goto ends now with the door's words. Once a start node; only with iron doors
   * planned; not towards a corridor waypoint or a goal that moves. True when the goto ended.
   */
  private doorEnd(a: Active, search: Search | undefined, s0: { x: number; y: number; z: number } | undefined, why: string): boolean {
    const o = a.pathOpts;
    if (!o.ironDoors || !o.allowOpen || search?.wp !== undefined || !s0 || movingGoal(a.planGoal)) return false;
    const key = cellKey(s0.x, s0.y, s0.z);
    if (a.doorTried.has(key)) return false;
    a.doorTried.add(key);
    const rules = { protectedBlocks: o.protectedBlocks, protectedArea: o.protectedArea, allowGravityAbove: o.allowGravityAbove ?? false, ...this.breakRules() };
    const door = ironDoorPocket(this.grid, a.planGoal, s0, rules, this.longDigOn(a));
    if (!door) return false;
    this.loop.release();
    a.why = why;
    a.explained = true;
    a.cause = { cls: 'door', rules: [], door };
    this.log.info(`goto: no way (${why}): ${doorWords(door)}; no bigger search`);
    this.finishUnreachable(a);
    return true;
  }

  /**
   * decisions/0072-reachability.md "Addendum: a goal with no way at all": a main plan of a goto that digs anyway found no
   * way to its goal from `s0` (`why`, the words the ladder would give for it): when the goal's cells lie in a pocket no
   * goto digs into (reach.ts goalSealed: walled by lava and by full blocks the break rules never dig, all loaded), no
   * bigger search, long dig search or level finds one either, so the goto gives up now with those words (giveUp: the
   * "why" searches of a `!goto`, a `beside` goto's end near its goal). Once a start node; not towards a corridor
   * waypoint or a goal that moves. True when the goto gave up.
   */
  private sealedEnd(a: Active, search: Search, s0: PathNode | undefined, why: string): boolean {
    if (!this.sealedEnds || !this.longDigOn(a) || search.wp !== undefined || !s0 || movingGoal(a.planGoal)) return false;
    const key = cellKey(s0.x, s0.y, s0.z);
    if (a.sealedTried.has(key)) return false;
    a.sealedTried.add(key);
    const o = a.pathOpts;
    const rules = { protectedBlocks: o.protectedBlocks, protectedArea: o.protectedArea, allowGravityAbove: o.allowGravityAbove ?? false, ...this.breakRules() };
    const n = goalSealed(this.grid, a.planGoal, s0, rules);
    if (n === undefined) return false;
    this.loop.release();
    a.why = why;
    a.report.sealed = n;
    this.log.info(`goto: no way at all (${why}): the goal is closed off by blocks no goto digs (bedrock, lava, blocks beside water or lava, under sand or gravel, built or in the base; ${plural(n, 'cell')} inside): no bigger search`);
    this.giveUp(a);
    return true;
  }

  /**
   * decisions/0072-reachability.md "Addendum: a goal only a placed block reaches": reach.ts goalNeedsPlace from `s0`
   * for a goto that may not place, once a start node; its nodes when only a placed block reaches the goal (kept in
   * `a.placeOnly`), else undefined.
   */
  private needsPlace(a: Active, s0: { x: number; y: number; z: number }): number | undefined {
    if (a.placeOnly !== undefined) return a.placeOnly;
    if (!this.placeEnds || a.pathOpts.allowPlace || movingGoal(a.planGoal)) return undefined;
    const key = cellKey(s0.x, s0.y, s0.z);
    if (a.placeTried.has(key)) return undefined;
    a.placeTried.add(key);
    const n = goalNeedsPlace(this.grid, a.planGoal, s0);
    if (n !== undefined) a.placeOnly = n;
    return n;
  }

  /**
   * A main plan found no way to the goal from `s0` (`why`, the ladder's words for it) and only a placed block reaches
   * the goal (needsPlace): no bigger search, long dig search, level or open way finds one, so the goto gives up now
   * (giveUp: the "why" searches of a `!goto`, then its answer; a `beside` goto's end near its goal). A goto that stands
   * as near as it gets (nearEndGoal) first walks as near as a near walk gets (its plans after the proof look for the
   * node nearest the goal within the near walk's bound), once from each start node, and answers where that leaves it.
   * Not towards a corridor waypoint. True when it acted.
   */
  private placeEnd(a: Active, search: Search | undefined, s0: { x: number; y: number; z: number } | undefined, why: string): boolean {
    if (search?.wp !== undefined || !s0) return false;
    const n = this.needsPlace(a, s0);
    if (n === undefined) return false;
    this.loop.release();
    a.why = why;
    a.report.placeOnly = n;
    const key = cellKey(s0.x, s0.y, s0.z);
    if (this.nearEndGoal(a) && !a.placeNear.has(key)) {
      a.placeNear.add(key);
      a.noProgress = undefined;
      a.replan = 'retry';
      a.waitUntil = a.t + 1;
      this.log.info(`goto: no way without a placed block (${why}): no walk, jump, drop or dig from here gets to the goal (${plural(n, 'cell')} it could be reached from), and this goto places none: as near as a near walk gets, then the answer`);
      return true;
    }
    this.log.info(`goto: no way without a placed block (${why}): no walk, jump, drop or dig from here gets to the goal (${plural(n, 'cell')} it could be reached from), and this goto places none: no bigger search`);
    this.giveUp(a);
    return true;
  }

  /** a goto that stands as near as it gets (R8: nearEnds, `beside`, a block goal). */
  private nearEndGoal(a: Active): boolean {
    return this.nearEnds && a.opts.beside === true && a.goal.type === 'block';
  }

  /** the long dig search can run: the goto digs anyway and the dig action is wired. */
  private longDigOn(a: Active): boolean {
    return a.opts.allowBreak && this.actions.dig !== undefined;
  }

  /** The plan options of the goto's level (Active.level). */
  private applyLevel(a: Active): void {
    const o = a.pathOpts;
    const dig = a.level > 0 && this.digWayOn(a);
    if (a.openWalks > 0) {
      // after an open way (walkOpenWay): weighted, and a goto that digs anyway digs at the dig way's price
      o.relax = { ...o.relax, weight: OPEN_WEIGHT };
      if (a.opts.allowBreak) o.costs = { ...o.costs, dig: Math.min(o.costs?.dig ?? DIG_WAY_PRICE, DIG_WAY_PRICE) };
    }
    if (dig && a.opts.allowBreak) {
      // the goto's own moves at the dig way's price, no block budget (the owner allows breaking)
      o.costs = { ...o.costs, dig: Math.min(o.costs?.dig ?? DIG_WAY_PRICE, DIG_WAY_PRICE) };
    } else if (dig) {
      o.allowBreak = true;
      o.digWay = { left: this.digBudget(a) - a.dug };
      // the dig way's blocks at the dig way's price at most (with `digPenalty` 500 and allowPlace on, allowBreak
      // off, a dug way of 8 blocks at 600 a block went past every search's budget: `dig_budget` on 22 of 553 pairs)
      o.costs = { ...o.costs, dig: Math.min(o.costs?.dig ?? DIG_WAY_PRICE, DIG_WAY_PRICE) };
    }
    if (o.falls) o.falls = lastResortFalls(a.level < 2 ? harmlessFalls(o.falls) : o.falls, dig); // (a detourFallHp fall on the dig way: priced as at level 2)
    if (a.level === 2) this.closedBound(a, o);
    // at the last level, a goal in unloaded world with no partial end worth walking is headed for by the
    // frontier end (a few legs a goto: the loaded world moves with the body and the next one may lead back)
    if (this.nextLevel(a) === undefined && a.frontierLegs < FRONTIER_MAX_LEGS) o.frontier = true;
    else delete o.frontier;
  }

  /**
   * docs/dev/pathfinding.md "A near walk has a bound": a goto whose lower levels found the loaded world round the body
   * closed (Active.closed) plans the falls that hurt within a near walk's range of the body (nearWay to the goal, as a
   * radius: PathOptions.maxRange), unless the goto has a bound of its own. Off a closed perch (a floor in the air, a
   * tower top) a fall that hurts opens the whole world below: a goal 5 blocks off with no cell to stand in searched
   * 1.2 M nodes into unloaded world, about 15 s (decision 0163, "Addendum: water a level down"). A range, not a cost:
   * a fall's HP is priced at hundreds of ticks while the dig way is open, so a cost bound would be no bound.
   */
  private closedBound(a: Active, o: PathOptions): void {
    if (!a.closed || o.maxCost !== undefined) return;
    const gp = goalPoint(a.planGoal);
    if (!gp) return;
    const p = this.loop.state.pos;
    o.maxRange = { x: p.x, z: p.z, r: nearWay(p, { x: gp.x, y: gp.y ?? p.y, z: gp.z }) };
  }

  /** the level after the goto's own, undefined at the last one. */
  private nextLevel(a: Active): DigWayLevel | undefined {
    return a.level === 0 && this.digWayOn(a) ? 1 : a.level < 2 && a.opts.hurtFalls && fallsHurt(this.fallPolicy?.()) ? 2 : undefined;
  }

  /**
   * The goto's level found no way (`why`): plan the next level that can do more (no failure counted): the dig way
   * when it is open, then the falls that hurt when the long-fall policy has damage to give. Returns true when it will.
   */
  private escalate(a: Active, why: string): boolean {
    const next = this.nextLevel(a);
    if (next === undefined) return false;
    a.level = next;
    a.noProgress = undefined;
    a.replan = 'retry';
    a.waitUntil = a.t + 1;
    const what = next === 1 ? (a.opts.allowBreak ? `digging at the dig way's price (${DIG_WAY_PRICE} a block)` : `digging up to ${this.digBudget(a) - a.dug} natural blocks`) : 'a fall that hurts';
    this.log.info(`goto: no way without ${what} (${why}); planning with it`);
    return true;
  }

  /** A failure that re-plans; retreats to the last safe node first when the body is not safe. Returns true when the goto finished. */
  private failAndReplan(a: Active, s: InputLoopState, reason: ReplanReason, why: string): boolean {
    if (this.fail(a, why)) return true;
    a.replan = reason;
    a.action = undefined;
    if (!this.safeHere(s) && a.lastSafe) {
      a.retreat = { until: a.t + 60 };
      a.report.retreats++;
      a.follower = undefined;
      this.log.info(`goto: retreating to the last safe node ${fmt(a.lastSafe)}`);
    }
    return false;
  }

  private onTick(s: InputLoopState): void {
    if (this.gridDirty) {
      // re-sent sections (hundreds per chunk crossing arrive per subchunk): one clear per tick
      this.gridDirty = false;
      this.grid.clear();
    }
    const a = this.active;
    if (!a || !s.ready) return;
    a.t++;
    a.report.ticks = a.t;
    if (!a.start) {
      a.start = { ...s.pos };
      // the last gotos from this spot all ended held: this one ends at once, saying so (nav/held.ts)
      // (not for a goal where the body stands: nothing to walk)
      const gp0 = goalPoint(a.goal);
      const here = !!gp0 && Math.hypot(s.pos.x - gp0.x, gp0.y === undefined ? 0 : s.pos.y - gp0.y, s.pos.z - gp0.z) <= 1.5;
      const refused = this.heldEnds && !here ? this.heldSpots.refuse(s.pos, this.clock) : undefined;
      if (refused) {
        const line = `goto: not walking: ${refused.ok ? '' : refused.note}`;
        if ((this.heldSpots.current?.refusals ?? 0) > 1) this.log.debug(line);
        else this.log.info(line);
        a.start = undefined; // not a try of its own
        a.report.heldRefused = true;
        a.finish(refused);
        return;
      }
    }
    if (a.lastPos) a.report.distance += Math.hypot(s.pos.x - a.lastPos.x, s.pos.y - a.lastPos.y, s.pos.z - a.lastPos.z);
    a.lastPos = { ...s.pos };
    if (this.loop.command.sprint && s.onGround) a.report.sprintTicks++;
    if (this.loop.command.sneak && a.follower) a.report.sneakTicks = (a.report.sneakTicks ?? 0) + 1;
    // timeoutTicks is a budget without progress, not a wall clock: a 1400-block walk timed out on the Realm after
    // 1120 blocks. Progress = the straight-line distance to the goal point improves by a block; the budget
    // restarts then. Goals without a point (surface, runAway, yLevel) keep the plain limit. Hard cap: 20 budgets.
    const gp = goalPoint(a.goal);
    if (gp) {
      const d = Math.hypot(s.pos.x - gp.x, gp.y === undefined ? 0 : s.pos.y - gp.y, s.pos.z - gp.z);
      if (d < a.bestGoalDist - 1) {
        a.bestGoalDist = d;
        a.goalProgressTick = a.t;
      }
    }
    // the "why unreachable" searches run to their answer (a few seconds at most: the timeout waits)
    if (a.explain) {
      this.stepExplain(a, s);
      return;
    }
    // holding for a block on the only fall to pass (its own bound, FALL_HOLD_TICKS)
    if (a.hold) {
      this.stepHold(a, s);
      return;
    }
    if ((gp ? a.t - a.goalProgressTick : a.t) > a.opts.timeoutTicks || a.t > a.opts.timeoutTicks * 20) {
      a.finish({ ok: false, reason: 'timeout' });
      return;
    }
    if (a.opts.maxWalk !== undefined && a.report.distance > a.opts.maxWalk) {
      // Track RF28: the walk's cap (GotoOptions.maxWalk), whatever its plans said
      a.why = `walked ${a.report.distance.toFixed(0)} blocks, the walk's cap ${a.opts.maxWalk}`;
      this.log.info(`goto: ${a.why}: giving up this walk`);
      a.finish({ ok: false, reason: 'timeout', note: a.why });
      return;
    }
    // the server put the body back at one spot again and again with no step towards the goal (nav/held.ts)
    if (this.heldEnds && a.heldRun.held()) {
      a.why = a.heldRun.words(a.t);
      this.log.info(`goto: ${a.why}; giving up this walk`);
      a.finish({ ok: false, reason: 'corrected', note: a.why });
      return;
    }
    if (s.onGround && !s.inWater && !s.inLava && !a.action) {
      const here = locateNode(this.grid, s.pos); // (the retreat's target: a node, never a perch, as safeHere)
      if (here) a.lastSafe = here;
    }

    if (a.retreat) {
      this.stepRetreat(a, s);
      return;
    }

    this.resolveRecheck(a, s); // the path check after a correction / knock / teleport (before the re-plan below)

    // chunks near the corridor changed: ask for a fresh one (throttled); the first plan waits briefly for the corridor
    // never in the middle of a pillar (its own blocks are the change; a new corridor's re-plan from the
    // air aimed elsewhere and left the pillar's top a dead end: Realm 2026-11-08)
    if (a.corridorDirty && !a.corridorPending && a.t - a.corridorAt >= CORRIDOR_REPLAN_TICKS && !midPillar(a)) {
      a.corridorDirty = false;
      this.requestCorridor(a, 'change');
    }
    if (a.replan === 'start' && a.corridorPending && a.t < a.corridorAt + CORRIDOR_WAIT_TICKS) {
      this.idleBody(s); // in water, held at its depth
      a.guard.idle();
      return;
    }

    // a re-plan replaces the current plan and any search
    if (a.replan && a.t >= a.waitUntil && !a.action && !this.holdPlans?.()) { // holdPlans (a clutch's water is still there)
      // plan from solid ground (an airborne body has no node yet), but do not wait forever
      if (s.onGround || s.inWater || this.preferNode(s) === 'climb' || a.t - a.lastProgressTick > 20 || !a.follower) { // in water, on a ladder
        if (!this.startMain(a, s)) {
          a.guard.idle();
          return;
        }
      }
    }

    if (a.search && !this.stepSearch(a)) {
      if (!a.follower) this.idleBody(s); // waiting for the plan in water: held at its depth, not sinking
      a.guard.idle();
      return;
    }

    if (a.action) {
      this.stepAction(a, s);
      return;
    }

    let f = a.follower; // let (a skip / snap restarts the leg)
    if (!f) {
      this.idleBody(s);
      a.guard.idle();
      return;
    }

    // a dug cell of the node ahead is a block again (a falling stack landed, something was placed):
    // back to digging it before the body walks in (Baritone re-checks its positionsToBreak every tick); an action
    // pre-empts the off-path check below
    if (a.actedUpTo > a.passedAbs && a.actedUpTo <= a.legTo + 1) {
      const node = a.path[a.actedUpTo];
      const cells = node?.act?.dig;
      if (cells?.some((c) => this.grid.free(c.x, c.y, c.z) === false)) {
        this.log.debug(`goto: a dug cell of node ${a.actedUpTo} is filled again; digging it`);
        a.actedUpTo--;
        this.beginAction(a, { kind: 'dig', node: a.actedUpTo + 1, queue: [...cells], axis: node!.x !== a.path[a.actedUpTo]!.x ? 0 : 2 });
        return;
      }
    }

    if (this.pathChecks(a, s, f)) return; // off the path, skip-ahead, the snap after a knock
    f = a.follower ?? f; // the leg a skip / snap restarted

    // the follower holds still while a clutch's water is picked up; a long drop ahead is checked against
    // the live fall policy every tick the body still stands before it (health, hostiles, the bucket, the landing)
    if (this.pauseFollow?.()) {
      this.loop.release();
      a.guard.idle();
      a.lastProgressTick = a.t;
      a.passTick = a.t;
      return;
    }
    if (this.dropCheck && s.onGround) {
      const ni = a.legFrom + f.passedIndex + 1;
      const to = a.path[ni];
      const from = a.path[ni - 1];
      if (to?.move === 'drop' && from && from.feet - to.feet > 3 + 1e-6 && !this.dropCheck(from, to, { ...DEFAULT_COSTS, ...a.pathOpts.costs })) {
        this.log.info(`goto: the ${(from.feet - to.feet).toFixed(1)}-block drop ahead is no longer safe; re-planning`);
        this.loop.release();
        a.guard.idle();
        a.replan ??= 'block';
        return;
      }
    }
    // Track RF29: through a guarded gate: shut it now
    if (this.gateThrough(a, s)) {
      this.onLegDone(a);
      return;
    }
    const step = f.step(s, this.loop.command.yaw);
    this.loop.setCommand(step.cmd);
    if (step.done) {
      this.onLegDone(a);
      return;
    }

    // per-move timeout: the move under way is the straight line from the last node passed to the
    // node the follower aims at (pure pursuit may skip cells); its estimate is the sum of their costs
    const passed = a.legFrom + f.passedIndex;
    const aim = Math.min(Math.max(a.legFrom + f.index, passed + 1), a.legTo);
    if (passed !== a.passedAbs || aim !== a.aimAbs) {
      a.passedAbs = passed;
      a.aimAbs = aim;
      a.passTick = a.t;
    }
    if (passed + 1 <= a.legTo) {
      let est = 0;
      for (let i = passed + 1; i <= aim; i++) est += a.path[i]!.cost + (f.creepsInto(a.path[i]!) ? DROP_CREEP_TICKS : 0); // the creep off a drop beside lava
      if (a.t - a.passTick > this.moveTimeout.factor * est + this.moveTimeout.margin) {
        a.report.stuck++;
        a.report.moveTimeouts++;
        const n = a.path[passed + 1]!;
        this.log.info(`goto: move to ${fmt(n)} (${n.move}, est ${est.toFixed(1)} ticks) timed out after ${plural(a.t - a.passTick, 'tick')} at ${fmt(s.pos)}`);
        a.passTick = a.t;
        a.lastProgressTick = a.t;
        this.failAndReplan(a, s, 'timeout', 'move timeout');
        return;
      }
    }

    const prog = f.progress(s.pos);
    if (prog > a.bestProgress + 0.05) {
      a.bestProgress = prog;
      a.lastProgressTick = a.t;
    } else if (a.t - a.lastProgressTick >= this.stuckTicks) {
      a.report.stuck++;
      this.log.info(`goto: no progress for ${plural(this.stuckTicks, 'tick')} at ${fmt(s.pos)} (node ${f.index}/${f.path.length - 1})`);
      a.lastProgressTick = a.t;
      if (this.failAndReplan(a, s, 'stuck', 'stuck')) return;
    }

    // plan-ahead: the next segment, from the end of this one
    if (!a.search && a.status === 'partial' && !a.aheadBlocked && !a.replan && a.path.length - 1 - a.passedAbs < this.aheadNodes) {
      const end = a.path.at(-1)!;
      a.search = this.newSearch(a, end, 'ahead', 'ahead');
    }
  }

  // ---- the executor's off-path checks (nav/baritone/executor.ts) ------------------------------

  /**
   * A correction / knock / teleport while a leg is walked on the ground: check the body against the
   * path on the next standing tick instead of re-planning. Not while the follower's move is one main
   * re-plans from at once (in water, a swim / climb / parkour / pillar target, a parkour run-up): those
   * re-plan as before.
   */
  private deferToPathCheck(a: Active, knock?: Vec3): boolean {
    if (!this.offPath || !a.follower || a.action || a.retreat || a.replan || a.search?.kind === 'main') return false;
    const s = this.loop.state;
    // a correction while swimming or diving (the server's flow push, a waterfall's lift): the water
    // controllers steer from wherever the body is; the check after it re-plans only once it is off the path
    if (!knock && s.inWater && !s.gliding && waterMove(a.follower.path[a.follower.index]?.move)) {
      a.recheck ??= a.t;
      return true;
    }
    if (s.gliding || a.follower.checksPaused({ onGround: true, inWater: s.inWater })) return false;
    if (knock) {
      // a knock: where it will land is not known yet; only one expected to land on the leg waits for the landing
      const land = knockLanding(s.pos, knock);
      const f = a.follower;
      if (distanceFromPath(land, f.path, 0, f.path.length - 1) > KNOCK_ON_PATH) return false;
      if (this.grid.cls(Math.floor(land.x), Math.floor(land.y + 0.01), Math.floor(land.z))?.liquid) return false;
    }
    a.recheck ??= a.t;
    return true;
  }

  /**
   * The pending path check after a correction / knock / teleport, before the tick's re-plan: once the
   * body stands (or is in water, or after 20 ticks in the air: main's re-plan condition), restart the
   * leg at the node of the leg the body stands in when it is behind the last node passed or past the
   * aim (one between them walks on), else re-plan (`correction`) this very tick.
   */
  private resolveRecheck(a: Active, s: InputLoopState): void {
    if (a.recheck === undefined) return;
    const f = a.follower;
    if (!f || a.action || a.retreat) {
      a.recheck = undefined;
      return;
    }
    if (a.t <= a.recheck) return; // the event's own tick: the body has not moved yet (a knock moves it from this tick on)
    if (!s.onGround && !s.inWater && a.t - a.recheck <= 20) return; // in the air: wait for the landing
    a.recheck = undefined;
    // in water on a swim / dive move: walk on while the body is within WATER_ON_PATH of the leg around it
    if (s.inWater && !s.gliding && waterMove(f.path[f.index]?.move)) {
      if (distanceFromPath(s.pos, f.path, f.passedIndex - 1, f.index + 1) > WATER_ON_PATH) a.replan ??= 'correction';
      return;
    }
    if (s.inWater || !s.onGround || s.gliding) {
      a.replan ??= 'correction';
      return;
    }
    const k = nodeAt(s.pos, f.path, 0, f.path.length - 1);
    if (k < 0) {
      a.replan ??= 'correction';
      return;
    }
    if (k < f.passedIndex || k > f.index) {
      a.report.snaps = (a.report.snaps ?? 0) + 1;
      this.log.debug(`goto: back on the path at node ${a.legFrom + k} after a correction / knock (was ${a.legFrom + f.passedIndex})`);
      this.startLeg(a, a.legFrom + k);
    }
  }

  /**
   * Per tick, before the follower steers (Baritone PathExecutor.onTick): skip ahead when the body
   * stands in a node past the aim; re-plan (`off_path`) when the body is more than 3 blocks from the
   * path, or more than 2 for longer than the grace. Not while the follower's move is paused (airborne,
   * in water, a swim, a climb, a parkour, a pillar) or the body glides. Returns true when the tick ends here.
   */
  private pathChecks(a: Active, s: InputLoopState, f: PathFollower): boolean {
    if (!this.offPath || s.gliding || f.checksPaused(s)) return false;
    const nodes = f.path;
    const passed = f.passedIndex;
    const k = skipAhead(s.pos, nodes, f.index);
    if (k >= 0) {
      a.report.skips = (a.report.skips ?? 0) + 1;
      this.log.debug(`goto: skipping ahead from node ${a.legFrom + f.index} to ${a.legFrom + k}`);
      this.startLeg(a, a.legFrom + k);
      a.ticksAway = 0;
      return false;
    }
    // the window: from PATH_WINDOW_BACK behind the last node passed to PATH_WINDOW_AHEAD past the aim
    const d = distanceFromPath(s.pos, a.path, a.legFrom + passed - PATH_WINDOW_BACK, a.legFrom + f.index + PATH_WINDOW_AHEAD);
    const st = offPathState(d, a.ticksAway + 1, this.offPathGrace);
    if (st === 'fine') {
      a.ticksAway = 0;
      return false;
    }
    a.ticksAway++;
    if (st === 'possibly_off') return false;
    a.ticksAway = 0;
    a.report.offPath = (a.report.offPath ?? 0) + 1;
    this.log.info(`goto: off the path (${d.toFixed(2)} blocks) at ${fmt(s.pos)}: re-planning`);
    this.log.debug(`goto: the path there: ${a.path.slice(Math.max(0, a.legFrom + passed - 3), a.legFrom + f.index + 4).map((n) => `${n.move} ${n.x} ${n.feet.toFixed(1)} ${n.z}`).join(', ')} (passed ${a.legFrom + passed}, aim ${a.legFrom + f.index})`);
    a.replan ??= 'off_path';
    this.loop.release();
    a.guard.idle();
    return true;
  }

  // ---- searches in the worker or in-thread ------------------------------------------------

  /**
   * One tick of the running search. Returns false when the tick ends here (the goto finished, or the
   * body waits for a main plan).
   */
  private stepSearch(a: Active): boolean {
    let search = a.search!;
    let res = search.s.step(this.sliceMs);
    if (!res && search.s instanceof WorkerSearch && search.s.failed) {
      if (search.kind === 'upgrade') {
        // the interim path stays; its end plans ahead as usual
        a.search = undefined;
        return true;
      }
      // the worker crashed or went silent: the same search in-thread, with the in-thread budgets
      search = a.search = { ...search, s: new PathSearch(this.grid, search.s.start, search.goal, this.segmentOptions(a, search.kind === 'main')), via: 'thread' };
      res = search.s.step(this.sliceMs);
    }
    search.slices++;
    if (res) {
      a.search = undefined;
      if (search.via === 'worker') {
        if (this.stale(search, res)) {
          a.report.stale = (a.report.stale ?? 0) + 1;
          this.log.debug(`goto: worker plan (${search.reason}) dropped: blocks changed near its path while it was searched`);
          if (search.kind === 'main') {
            a.replan ??= 'block';
            this.loop.release();
            return false;
          }
          return true;
        }
        this.planner?.touchCached(res.path);
      }
      a.report.planMs += res.ms;
      if (search.rejoin) {
        if (!this.onRejoinResult(a, res, search)) return false;
      } else if (search.kind === 'main') {
        if (!this.onMainResult(a, res, search)) return false;
      } else if (search.keep) {
        this.onKeepResult(a, res, search);
      } else if (search.kind === 'upgrade') {
        if (!this.onUpgradeResult(a, res, search)) return false;
      } else {
        this.onAheadResult(a, res, search);
      }
      return true;
    }
    if (search.kind !== 'main' || search.rejoin) return true;
    // a main plan in the worker: walk its interim answer (the best partial path after mainMs) while it goes on
    const early = search.s instanceof WorkerSearch ? search.s.takeInterim() : undefined;
    if (early && early.path.length > 1 && !search.noInterim && !this.stale(search, early)) {
      this.planner?.touchCached(early.path);
      if (!this.onMainResult(a, early, search, { interim: true })) {
        dropSearch(a);
        return false;
      }
      search.kind = 'upgrade';
      a.search = search;
      return true;
    }
    this.loop.release();
    return false;
  }

  /** A main plan (or a plan-ahead from `start`) in the worker when it is ready and the options cross threads, else in-thread. */
  private newSearch(a: Active, start: { x: number; y: number; z: number; feet?: number; perch?: true }, kind: 'main' | 'ahead', reason: ReplanReason): Search {
    const client = this.plannerFor();
    const main = kind === 'main';
    // a main plan from a perch starts at the body's feet on it (a plan-ahead starts at a path's end: a node)
    if (start.perch && start.feet !== undefined) a.pathOpts.startFeet = start.feet;
    else delete a.pathOpts.startFeet;
    // towards the corridor's next window when one is followed, else the goto's goal
    const target = this.corridorTarget(a, start);
    const navGoal = target ? waypointGoal(target.p) : a.planGoal;
    const wp = target?.index;
    // a search from a node of a dig-out staircase on the path so far goes on up the stair
    const cut = a.pathOpts.digOut ? a.path.find((n) => n.cut && n.x === start.x && n.y === start.y && n.z === start.z)?.cut : undefined;
    if (cut) a.pathOpts.startCut = cut;
    else delete a.pathOpts.startCut;
    // a plan-ahead from the path's end digs what the dig way's budget leaves after the digs still ahead on the
    // path (the body has not dug them yet: a.dug does not count them; the owner's cave bench dug 14 of 12 that way)
    const dw = a.pathOpts.digWay;
    if (dw) dw.left = Math.max(0, this.digBudget(a) - a.dug - (kind === 'ahead' ? this.digsAhead(a) : 0)); // (DIG_OUT_MAX_BLOCKS once shut in)
    if (client) {
      const goal = plainGoal(navGoal);
      const spec = goal && this.workerSpec(a, main);
      if (goal && spec) return { s: client.search(kind, start, goal, spec, this.worldGen, main ? this.mainMs : undefined), kind, via: 'worker', reason, tick: a.t, slices: 0, goal: navGoal, wp };
    }
    return { s: new PathSearch(this.grid, start, navGoal, this.segmentOptions(a, main)), kind, via: 'thread', reason, tick: a.t, slices: 0, goal: navGoal, wp };
  }

  // ---- the coarse corridor (docs/coarse.md "Following a corridor on foot") ------------------------

  /** The corridor waypoint the next search from `from` should aim at, or undefined for the goto's own goal. */
  private corridorTarget(a: Active, from: { x: number; y: number; z: number }): { index: number; p: Vec3 } | undefined {
    const st = a.corridor;
    if (!st) return undefined;
    const before = st.next;
    const t = fineTarget(st, { x: from.x + 0.5, y: from.y, z: from.z + 0.5 });
    if (st.next > before && a.report.corridor) a.report.corridor.passed += st.next - before;
    // a partial corridor walked to its end: ask for the next stretch from here, the raw goal meanwhile
    if (!t && !st.toGoal && st.next >= st.wps.length) {
      a.corridor = undefined;
      this.requestCorridor(a, 'extend');
    }
    return t;
  }

  /** Ask the coarse layer for a corridor from the body to the goal (when one is attached, the goal has a point and is far enough). */
  private requestCorridor(a: Active, why: 'start' | 'change' | 'failed' | 'extend'): void {
    const co = this.coarse;
    if (!co || a.corridorPending || a.corridorFailures >= CORRIDOR_MAX_FAILURES) return;
    const min = co.minBlocks();
    const gp = goalPoint(a.goal);
    if (!(min > 0) || !gp) return;
    const pos = this.loop.state.pos;
    if (why === 'start' && Math.hypot(gp.x - pos.x, gp.z - pos.z) < min) return;
    const gy = gp.y ?? (this.grid.source.columnTop?.(Math.floor(gp.x), Math.floor(gp.z)) ?? Math.floor(pos.y)) + 1;
    const modes = corridorModes(a.opts);
    const rep = (a.report.corridor ??= { requests: 0, failed: 0, passed: 0 });
    rep.requests++;
    a.corridorPending = true;
    a.corridorAt = a.t;
    a.corridorDirty = false;
    const req = { start: { x: pos.x, y: Math.floor(pos.y + 1e-3), z: pos.z }, goal: { x: gp.x, y: gy, z: gp.z }, modes, goalStanding: true };
    // docs/coarse.md "The ground corridor": along the ground when that search reaches the goal; else the volume graph's
    // corridor as before (no way on the ground inside its bounds, or its limits hit: a goal only a dug way or a ladder
    // reaches, a goal with no way at all)
    const ground = this.groundCorridors ? co.layer.planGround?.bind(co.layer) : undefined;
    const ask = ground ? ground(req).then((c) => (c.status === 'found' ? c : co.layer.plan(req))) : co.layer.plan(req);
    ask.then(
      (c) => {
        if (this.active !== a) return;
        a.corridorPending = false;
        rep.status = c.status;
        rep.legs = c.legs.length;
        rep.blocks = Math.round(c.blocks);
        rep.ms = +c.ms.toFixed(1);
        const st = corridorState(c);
        rep.waypoints = st?.wps.length ?? 0;
        this.log.info(`goto: corridor (${why}) ${c.status}: ${c.legs.length} leg(s), ${plural(Math.round(c.blocks), 'block')}, ${st?.wps.length ?? 0} waypoint(s), ${c.expanded} expanded, ${c.ms.toFixed(0)} ms${c.reason ? ` (${c.reason})` : ''}`);
        a.corridor = st;
        if (!st) return;
        // the plan under way aims at the raw goal (or an old corridor): re-plan towards the corridor
        // (not while the path ahead still digs: the dug way is walked out first, the next plan follows it)
        if (!a.action && a.replan === undefined && !midPillar(a) && !midDig(a)) a.replan = 'corridor';
      },
      (e: unknown) => {
        if (this.active !== a) return;
        a.corridorPending = false;
        this.log.warn(`goto: corridor request failed: ${e instanceof Error ? e.message : String(e)}`);
      },
    );
  }

  /** The fine planner could not reach corridor waypoint `wp`: its portal is marked failed and a fresh corridor asked for; the raw goal meanwhile. */
  private corridorFailed(a: Active, wp: number, why: string): void {
    const st = a.corridor;
    if (!st) return;
    const portal = st.portals[wp];
    const mode = st.modes[wp] ?? 'walk';
    // failed for every mode the goto's corridors plan in, not the leg's alone: the fine planner walks it under
    // the goto's own rules whatever the mode, and a portal marked for `walk` was crossed in `mine` by the next corridor
    // (the Realm, 2026-11-09: the same waypoint unreachable three times over)
    if (portal) for (const m of new Set<CoarseMode>([mode, ...corridorModes(a.opts)])) this.coarse?.layer.markPortal(portal.id, m, 'failed');
    a.corridorFailures++;
    if (a.report.corridor) a.report.corridor.failed++;
    this.log.info(`goto: corridor waypoint ${wp} ${fmt(st.wps[wp]!)} unreachable (${why})${portal ? `; portal ${portal.id} marked failed for ${mode}` : ''}`);
    a.corridor = undefined;
    a.noProgress = undefined;
    this.requestCorridor(a, 'failed');
  }

  /** The planner worker when `plannerThreads` > 0 and it is ready (started / stopped here as the setting changes). */
  private plannerFor(): PlannerClient | undefined {
    const p = this.planner;
    if (!p) return undefined;
    if (this.plannerThreads() <= 0) {
      if (p.started) p.stop();
      return undefined;
    }
    if (!p.started) p.start();
    return p.ready ? p : undefined;
  }

  /** The goto's planner options without functions, or undefined when the worker cannot rebuild them (custom breakTicks / cellCost). */
  private workerSpec(a: Active, main: boolean): WorkerPlanOptions | undefined {
    const o = a.pathOpts;
    if (this.pathOpts.breakTicks) return undefined;
    const cc: AvoidanceCostFn | undefined = o.cellCost;
    if (cc && !cc.avoidance) return undefined;
    const b = this.workerBudgets;
    const inv = this.toolView(this.inventory?.()); // the Digger's tool filter (worker break times match too)
    const prot = o.protectedBlocks;
    return {
      ...(o.costs ? { costs: { ...o.costs } } : {}),
      maxNodes: this.pathOpts.maxNodes ?? (main ? Math.round(b.mainNodes * (a.big ? BIG_SEARCH : 1) * (a.scale ?? 1)) : b.segmentNodes),
      maxMs: this.pathOpts.maxMs ?? (main ? Math.round(b.mainMs * (a.big ? BIG_SEARCH : 1) * (a.scale ?? 1)) : b.segmentMs),
      ...(o.maxCost !== undefined ? { maxCost: o.maxCost } : {}),
      ...(o.maxRange ? { maxRange: { ...o.maxRange } } : {}),
      allowBreak: o.allowBreak ?? false,
      allowPlace: o.allowPlace ?? false,
      allowOpen: o.allowOpen ?? false,
      ...(o.ironDoors ? { ironDoors: true } : {}), // Track DR1
      ...(o.moves ? { moves: { ...o.moves } } : {}),
      allowGravityAbove: o.allowGravityAbove ?? false,
      throwaway: o.throwaway ?? 0,
      ...(prot ? { protectedBlocks: [...prot] } : {}),
      ...(o.protectedArea ? { protectedArea: { ...o.protectedArea } } : {}),
      ...(o.noBreak?.size ? { noBreak: [...o.noBreak] } : {}),
      ...(o.noAction?.size ? { noAction: [...o.noAction] } : {}),
      ...(inv ? { inventory: { slots: inv.slots.map((s) => (s ? { name: s.name, count: s.count } : null)), selected: inv.selected } } : {}),
      ...(cc?.avoidance ? { avoidance: cc.avoidance } : {}),
      ...(o.falls ? { falls: { ...o.falls } } : {}),
      ...(o.farmlandNoDrops ? { farmlandNoDrops: true } : {}),
      ...(o.farmlandDropCost ? { farmlandDropCost: o.farmlandDropCost } : {}),
      ...(o.air !== undefined ? { air: o.air } : {}),
      ...(o.digOut ? { digOut: true } : {}),
      ...(o.startCut ? { startCut: o.startCut } : {}),
      ...(o.digWay ? { digWay: { left: o.digWay.left } } : {}),
      ...(o.relax ? { relax: { ...o.relax } } : {}),
      ...(o.frontier ? { frontier: true } : {}),
      ...(o.nearEnd ? { nearEnd: { x: o.nearEnd.x, y: o.nearEnd.y, z: o.nearEnd.z } } : {}), // a near end's search
      ...(o.startFeet !== undefined ? { startFeet: o.startFeet } : {}), // a perch start
      ...(o.perchGoal ? { perchGoal: true } : {}), // onto the goal's perch
    };
  }

  /** Records a block change the planner reads (for the stale check of worker answers). */
  private noteChange(p: Vec3): void {
    this.worldGen++;
    this.changes.push({ gen: this.worldGen, x: p.x, y: p.y, z: p.z });
    if (this.changes.length > 4096) this.changes.splice(0, this.changes.length - 2048);
  }

  /** A worker answer asked for before a block changed next to its path (the same rule as a re-plan on a block update). */
  private stale(search: Search, res: PathResult): boolean {
    if (!(search.s instanceof WorkerSearch)) return false;
    const since = search.s.generation;
    if (this.worldGen === since) return false;
    for (let i = this.changes.length - 1; i >= 0; i--) {
      const c = this.changes[i]!;
      if (c.gen <= since) break;
      for (const n of res.path) if (Math.abs(c.x - n.x) <= 1 && Math.abs(c.z - n.z) <= 1 && c.y >= n.y - 1 && c.y <= n.y + 2) return true;
    }
    return false;
  }

  /**
   * The final answer of a main plan whose interim path is being walked: spliced in at the first node
   * of the remaining interim path (from the last node passed, or the action's node) that the final path
   * also visits. Without a common node, a final path that reaches the goal makes the body re-plan from
   * where it is (reason 'upgrade'); a partial one leaves the interim path (its end plans ahead).
   * Returns false when the goto finished.
   */
  private onUpgradeResult(a: Active, res: PathResult, search: Search): boolean {
    this.record(a, res, search, { upgrade: true });
    a.lastMain = res.status;
    if (res.status === 'none') {
      a.why = this.noPathWhy(res);
      if (search.wp === undefined && this.escalate(a, a.why)) return true; // the interim path is walked until the re-plan
      if (this.digOutShutIn(a, res, search)) return true; // shut in: the way out is planned next
      this.giveUp(a);
      return false;
    }
    const at = new Map<number, number>();
    res.path.forEach((n, j) => at.set(cellKey(n.x, n.y, n.z), j));
    const from = a.action ? a.action.node : a.passedAbs;
    for (let k = from; k < a.path.length; k++) {
      const n = a.path[k]!;
      const j = at.get(cellKey(n.x, n.y, n.z));
      if (j === undefined) continue;
      a.path = a.path.slice(0, k + 1).concat(res.path.slice(j + 1));
      a.status = search.wp !== undefined && res.status === 'found' ? 'partial' : res.status;
      a.aheadBlocked = false;
      a.doors = a.doors.filter((d) => d.closeAt <= k);
      a.actedUpTo = Math.min(a.actedUpTo, k);
      a.report.upgrades = (a.report.upgrades ?? 0) + 1;
      a.unmetFinals = 0;
      a.way = res.status === 'found' && search.wp === undefined ? { whole: true, source: 'own' } : undefined;
      if (!a.action) this.startLeg(a, a.follower ? a.legFrom + a.follower.passedIndex : a.passedAbs);
      return true;
    }
    this.log.debug(`goto: the worker's ${res.status} plan does not meet the rest of the interim path; ${res.status === 'found' ? 're-planning from here' : 'walking on'}`);
    // (from the second in a row the re-plan waits for its final answer: its interim, the best partial path
    // after 40 ms, led the body the other way round again, the final went round the other side, and the two took turns
    // until the cap, lava:20:5)
    if (res.status === 'found' && !a.action && a.replan === undefined) {
      a.replan = 'upgrade';
      if (++a.unmetFinals >= 2) a.noInterim = true;
    }
    return true;
  }

  /** Budgets of an in-thread segment search: a main plan (the body waits for it) gets `mainMs`, a plan-ahead `segmentMs`. */
  private segmentOptions(a: Active, main: boolean): PathOptions {
    return { ...a.pathOpts, maxNodes: this.pathOpts.maxNodes ?? this.segmentNodes, maxMs: this.pathOpts.maxMs ?? (main ? this.mainMs : this.segmentMs) };
  }

  /** dig way cells still to be dug on the path ahead of the body (its cells not free yet). */
  private digsAhead(a: Active): number {
    let n = 0;
    for (let i = a.passedAbs + 1; i < a.path.length; i++) {
      const node = a.path[i]!;
      if (!node.act?.dig || node.move === 'swimOut' || node.cut !== undefined) continue;
      for (const c of node.act.dig) if (this.grid.free(c.x, c.y, c.z) === false) n++;
    }
    return n;
  }

  /** Starts a main search from the body's node. Returns false when the goto finished or must wait. */
  private startMain(a: Active, s: InputLoopState): boolean {
    const reason = a.replan ?? 'retry';
    a.replan = undefined;
    dropSearch(a);
    a.follower = undefined;
    // swimming / on a ladder; under water; on a fence's top (a perch)
    const start = this.startOf(s.pos, this.preferNode(s));
    if (!start) {
      this.idleBody(s);
      // a body still in the air (just off a glide, falling onto something) has its node within ticks: wait for
      // it with no failure, SETTLE_TICKS at most a goto (the Realm, 2026-11-13: three failures 20 ticks apart ended a walk
      // 0.6 s after a landing)
      // also a body the state calls grounded with nothing under its feet (the server's teleport answer says
      // "on the ground" for a body set 0.5 over a fence's top; the Realm, 2026-11-14: a failure counted there)
      const airborne = !s.onGround || (this.lowPerch && restsOn(this.loop.world, s.pos) === false);
      if (airborne && !s.inWater && !s.inLava && a.settled < this.settleTicks) {
        if (a.settled === 0) this.log.info(`goto: no start node at ${fmt(s.pos)} while the body is in the air: waiting for it to settle (up to ${plural(this.settleTicks, 'tick')})`);
        a.settled += SETTLE_STEP;
        a.report.settleTicks = a.settled;
        a.replan = reason;
        a.waitUntil = a.t + SETTLE_STEP;
        return false;
      }
      // no node where the server holds the body (on a floor the model does not have, in a block the server has moved
      // out of its cell): the blocks round it are asked again first, once a goto, and the plan waits for the answer
      // (world/repair.ts); no failure counted
      if (!a.repairAsked && !s.inWater && !s.inLava && this.repairAsk?.(s.pos, `a walk found no place to stand at ${spotWords(s.pos)}`)) {
        a.repairAsked = true;
        this.log.info(`goto: no standable node at ${fmt(s.pos)}: asked the server for the blocks round me again`);
        a.replan = reason;
        a.waitUntil = a.t + REPAIR_WAIT_TICKS;
        return false;
      }
      // the body inside a block (one filled or placed into its cell): dig it out, no failure counted
      if (this.digInside(a, s)) return false;
      a.startFails++;
      if (this.fail(a, `no standable node at ${fmt(s.pos)}`)) return false;
      a.replan = 'retry';
      a.waitUntil = a.t + 20;
      if (a.lastSafe && (s.inWater || s.inLava || !s.onGround)) {
        a.retreat = { until: a.t + 60 };
        a.report.retreats++;
      }
      return false;
    }
    // the search that went nowhere from this node, nothing the planner reads changed since: it would go nowhere
    // again (Realm 2026-10-31: three identical 2-second searches per goto, every 8 s for 15 minutes)
    // (never for a goal that moves: a runAway threat read again at every plan)
    const np = a.noProgress;
    const wp = this.corridorTarget(a, start)?.index; // the same search means the same goal (a corridor waypoint or the raw goal)
    if (reason === 'retry' && np?.key === cellKey(start.x, start.y, start.z) && np.gen === this.worldGen && (np.load === undefined || np.load === this.sectionGen) && np.via === (this.plannerFor() ? 'worker' : 'thread') && np.wp === wp && np.level === a.level && !movingGoal(a.planGoal)) {
      this.loop.release();
      this.log.info('goto: no retry: the same search from the same node, nothing changed since it went nowhere');
      this.giveUp(a);
      return false;
    }
    // a column goal (a waypoint with no height, a flight's walk-out leg) with no node in any cell of the column and a
    // perch (a fence's top) as its top: the top as a block goal, onto it or next to it as below (before: unreachable
    // after 27 plans). A column with a node anywhere (a room under a roof with a fence on it, a path under a bridge's
    // rail) keeps the plain column goal: it arrived before at the column's cheapest node and must arrive there still.
    if (a.goal.type === 'xz' && a.perchGoal === undefined) {
      const gx = Math.floor(a.goal.x);
      const gz = Math.floor(a.goal.z);
      const top = this.columnTopCell(gx, gz);
      const node = top === undefined ? undefined : this.columnHasNode(gx, gz);
      if (top === null || node === true) a.perchGoal = null;
      else if (top !== undefined && node === false) {
        // the cell over the top block (a fence's 1.5), else the top block's own cell (a cauldron's inside)
        this.lookPerchGoal(a, gx, top + 1, gz, true);
        if (a.perchGoal === null) {
          a.perchGoal = undefined;
          this.lookPerchGoal(a, gx, top, gz, true);
        }
      }
      // (still undefined: part of the column is not loaded yet; asked again at the next plan, the goal left as it is)
    }
    if (a.goal.type === 'block') {
      // a block goal nobody can stand in (water, a wall, mid-air) is unreachable, whatever the search says
      // (not a natural block the dig way may open: the dig way's level digs it out, flyC's walk down)
      const g = a.goal.p;
      const gx = Math.floor(g.x);
      const gy = Math.floor(g.y);
      const gz = Math.floor(g.z);
      // a goal on a top the stand rule has no node for (a fence's): onto it by a step or a jump, else beside it
      if (a.perchGoal === undefined) this.lookPerchGoal(a, gx, gy, gz);
      if (!a.perchGoal && Number.isNaN(this.grid.stand(gx, gy, gz)) && Number.isNaN(this.grid.standThrough(gx, gy, gz))) {
        // feet on a stairs block's low half (y + 0.5) floor to the stairs cell: the node is the one above
        const c = this.grid.cls(gx, gy, gz);
        const stairs = c?.floor && c.top === 1 && !c.fullCube && this.grid.stand(gx, gy + 1, gz) === gy + 1;
        // next to it (planGoal set) when a player could walk up to it: decided before the first plan, no failure counted
        if (!stairs && a.opts.beside && a.beside === undefined) this.lookBeside(a, gx, gy, gz);
        else if (!stairs && !a.opts.beside && a.planGoal === a.goal) this.lookLowFloor(a, gx, gy, gz); // Track RF53
        if (stairs) {
          a.planGoal = { type: 'block', p: { x: gx, y: gy + 1, z: gz } };
        } else if (a.beside || a.planGoal !== a.goal) {
          // (the walk ends next to it; or on the node just under the cell, a path block's top)
        } else if (!(a.pathOpts.allowBreak || a.pathOpts.allowPlace) && !(c && c.boxes.length > 0 && isNaturalTerrain(c.name) && this.digWayOn(a)) && sneakFits(this.grid, gx, gy, gz) !== true && !waterGoalCell(this.grid, gx, gy, gz)) { // a cell the body fits sneaking is a goal; a water cell is reached swimming or diving there
          a.why = `goal cell ${gx},${gy},${gz} (${c?.name ?? 'unloaded'}) is not standable`;
          if (a.opts.explain) a.cause = this.unstandableCause(gx, gy, gz, start); // no search can stand there
          this.finishUnreachable(a);
          return false;
        }
      }
    }
    for (const k of this.blacklist.cells('dig')) a.noBreak.add(k); // blacklisted action cells
    a.pathOpts = this.planOptions(a.opts, a.noBreak);
    if (a.perchGoal && !a.perchGoal.ring) a.pathOpts.perchGoal = true; // the last move onto the goal's top
    this.applyLevel(a); // no fall that hurts before level 2; the dig way from level 1
    // two failed pillar places in one goto: something systematic (reach, the server refusing); plan without pillaring
    if (a.placeFailures >= 2) a.pathOpts.allowPlace = false;
    const noAction = new Set([...this.blacklist.cells('place'), ...this.blacklist.cells('use'), ...a.noAction]);
    if (noAction.size) a.pathOpts.noAction = noAction;
    // a handed way, or the kept way after a correction or a step off it: walked on, or rejoined, with no fresh plan
    if (this.keepWay(a, s, start, reason)) return true;
    // the long dig search plans this one search with its options; the plan-aheads from its end plan as the
    // level does (they walk on where the dug way comes out, and dig no more than the level would)
    const levelOpts = a.pathOpts;
    if (a.long) a.pathOpts = longDigOptions(levelOpts);
    // only a placed block reaches the goal (placeEnd) of a goto that stands as near as it gets: the node nearest it
    // within the near walk's bound (nearway.ts), an exhaustive search that small; never the ladder's bigger ones
    const placeNear = a.placeOnly !== undefined && this.nearEndGoal(a) && a.goal.type === 'block';
    const nearSearch = a.nearSearch === true || placeNear; // a partial end at any distance (the node nearest the goal)
    a.nearSearch = false;
    if (nearSearch && a.goal.type === 'block') a.pathOpts = { ...a.pathOpts, nearEnd: { x: Math.floor(a.goal.p.x) + 0.5, y: Math.floor(a.goal.p.y) + 0.5, z: Math.floor(a.goal.p.z) + 0.5 } };
    if (placeNear && a.goal.type === 'block') a.pathOpts = { ...a.pathOpts, maxCost: nearWay(start, a.goal.p) * (a.pathOpts.costs?.walk ?? TICKS.sprint) };
    // a short walk that digs (digway.ts SHORT_DIG_GOAL): the walk within the near bound first, then the short dig search
    const short = a.long || nearSearch ? undefined : this.shortStep(a, start);
    if (short?.step === 'walk') a.pathOpts = { ...a.pathOpts, maxCost: short.r * (a.pathOpts.costs?.walk ?? TICKS.sprint) };
    else if (short?.step === 'dig') {
      a.pathOpts = shortDigOptions(a.pathOpts, start, short.r);
      a.scale = SHORT_DIG_SCALE;
    }
    if (start.perch) {
      a.report.perchStarts = (a.report.perchStarts ?? 0) + 1;
      const own = this.grid.cls(start.x, start.y, start.z);
      const on = own?.boxes.length ? own : this.grid.cls(start.x, start.y - 1, start.z);
      if (start.low) a.report.lowStarts = (a.report.lowStarts ?? 0) + 1;
      this.log.info(`goto: starting from a perch at ${start.x},${start.y},${start.z} feet ${+start.feet.toFixed(4)} (on ${on?.name ?? '?'}: no standable node there${start.low ? '; under 1.8 of head room, the body held crouched' : ''})`);
    }
    a.search = this.newSearch(a, start, 'main', reason); // in the worker when it is ready
    // (the long dig search's interim, its best partial path after 40 ms, is not walked: weighted and digging cheaply,
    // it led the body into a tower's foot, where the level's plans found nothing more, pits:12:10)
    if (a.long) a.search.long = true;
    if (nearSearch) a.search.near = true;
    if (short) {
      // (their interim answers are not walked: the walk step's bound answers within a few ms, the dig step's partial
      // end would dig cheaply into the way)
      a.search.short = short.step;
      a.scale = undefined;
    }
    if (a.noInterim || a.long || short) a.search.noInterim = true;
    a.noInterim = false;
    a.pathOpts = levelOpts;
    a.big = false; // one bigger search per ask
    a.long = false; // one long dig search per ask
    this.idleBody(s); // in water, held at its depth while the plan is searched
    return true;
  }

  private record(a: Active, res: PathResult, search: Search, flags: { interim?: boolean; upgrade?: boolean; way?: 'rejoin' } = {}): void {
    a.report.plans.push({
      reason: search.reason,
      tick: search.tick,
      status: res.status,
      nodes: res.path.length,
      expanded: res.expanded,
      ms: +res.ms.toFixed(2),
      slices: search.slices,
      via: search.via,
      limited: res.limited,
      ...(res.reason === 'no_progress' ? { noProgress: true } : {}),
      ...(res.unknown ? { unknown: true } : {}),
      ...(res.bounded ? { bounded: true } : {}),
      ...flags,
      blocks: +wayBlocks(res.path).toFixed(1),
    });
    const tag = flags.interim ? ' interim' : flags.upgrade ? (search.keep ? ' beside the way' : ' final') : search.rejoin ? ' rejoin' : search.kind === 'ahead' ? ' ahead' : '';
    // one line a plan at INFO for a walk to a place (a `block` or `xz` goal: the walks a Realm series asks
    // about), with the blocks of its path; the other goals' plans (a follow, a pickup, a flee) stay at debug
    const line = this.walkGoal(a) ? this.log.info.bind(this.log) : this.log.debug.bind(this.log);
    line(`goto: plan (${search.reason}${tag}, ${search.via}) ${res.status}, ${plural(res.path.length, 'node')}, ${wayBlocks(res.path).toFixed(1)} blocks, ${res.expanded} expanded, ${res.ms.toFixed(1)} ms over ${search.slices} tick(s)${res.frontier ? ', to the frontier' : ''}${res.unknown ? ', unknown touched' : ''}${res.path.length > 1 ? `, ends ${res.path.slice(-3).map((n) => `${n.move} ${n.x} ${n.feet.toFixed(1)} ${n.z}`).join(', ')}` : ''}`); // where it ends
  }

  /** fall/explain.ts fallDetourLine, once a goto (docs/dev/pathfinding.md "Why a walk took no fall"). */
  private readonly fallNoted = new WeakSet<Active>();
  private noteFallDetour(a: Active, res: PathResult, search: Search): void {
    if (this.fallNoted.has(a) || !this.walkGoal(a) || res.path.length < 2 || !a.opts.hurtFalls) return;
    const line = fallDetourLine(this.fallPolicy?.(), a.level, res.path, goalDistance(search.goal, res.path[0]!) ?? 0);
    if (!line) return;
    this.fallNoted.add(a);
    this.log.info(`goto: ${line}`);
  }

  /** Returns false when the goto finished or must wait. */
  private onMainResult(a: Active, res: PathResult, search: Search, flags: { interim?: boolean } = {}): boolean {
    this.record(a, res, search, flags);
    a.lastMain = res.status;
    if (res.status === 'found' && !flags.interim) this.noteFallDetour(a, res, search); // F23: why no fall shortened a way round
    // a short walk that digs (digway.ts SHORT_DIG_GOAL): no walk within the near bound, the short dig search from the
    // same node next; no way from that either (or only a partial one: it digs cheaply), the plain search and its ladder
    // as before, which give the answer when there is no way at all
    // Track DR2: no whole way to a goal near the start: an iron door no walk from here opens is said now (a partial way
    // walked first took seconds to end the same)
    if (res.status !== 'found' && !flags.interim && res.path.length > 0 && (goalDistance(a.planGoal, res.path[0]!) ?? Infinity) <= DOOR_NEAR) {
      const why = res.status === 'none' ? this.noPathWhy(res) : this.stuckWhy(res);
      if (this.doorEnd(a, search, res.path[0], why)) return false;
    }
    if (search.short && !flags.interim && res.path.length > 0) {
      const s0 = res.path[0]!;
      const key = cellKey(s0.x, s0.y, s0.z);
      const d = goalDistance(search.goal, s0) ?? 0;
      if (res.status !== 'found') {
        this.loop.release();
        // a goal sealed off: no dig search, no ladder (the walk step's own words: it was exhaustive within its bound)
        if (search.short === 'walk') {
          const why = res.status === 'none' ? this.noPathWhy(res) : this.stuckWhy(res);
          if (this.doorEnd(a, search, s0, why) || this.sealedEnd(a, search, s0, why) || this.placeEnd(a, search, s0, why)) return false; // (or only a placed block reaches it, or an iron door bars it)
        }
        if (search.short === 'walk') {
          a.shortDig = { key, r: nearWay(s0, { x: s0.x + d, y: s0.y, z: s0.z }) };
          this.log.info(`goto: no walk to the goal ${d.toFixed(1)} blocks off within ${plural(a.shortDig.r, 'block')} (${res.expanded} expanded): the short dig search (digs at ${DIG_WAY_PRICE} a block at most, the heuristic x ${SHORT_DIG_WEIGHT}, within ${plural(a.shortDig.r, 'block')})`);
        } else {
          a.shortDig = undefined;
          a.shortTried.add(key);
          this.log.info(`goto: the short dig search found no whole way (${res.status}, ${res.expanded} expanded${res.limited ? ', search limit hit' : ''}): the plain search`);
        }
        a.replan = 'retry';
        a.waitUntil = a.t + 1;
        return false;
      }
      if (search.short === 'dig') {
        // (the node is not marked tried: a way that fails as it is walked is planned again from where the body stands,
        // the short steps first; the goto's failure count bounds it)
        a.shortDig = undefined;
        a.report.shortDigPlans = (a.report.shortDigPlans ?? 0) + 1;
        let digs = 0;
        for (const n of res.path) digs += n.act?.dig?.length ?? 0;
        this.log.info(`goto: the short dig search found a way (${plural(res.path.length, 'node')}, ${digs} block(s) to dig, ${res.expanded} expanded)`);
      }
    }
    // the long dig search's partial answer is walked only towards a corridor waypoint (the corridor's next
    // window re-aims it; on a loaded machine the long trips' crossings came as partial ways of 30 to 50 nodes, and
    // the waypoints failed without them). Towards the goal itself only a whole way: weighted and digging cheaply,
    // its partial ends dig into the way, and pits:12:10's dug into the 2 x 2 tower the stair up had to be cut from;
    // from inside the holes no stair was left (the next plans and the "why" answer: `rule place`)
    // (a near end's partial way that digs nothing is walked: it is the walk to the node nearest the goal)
    if (search.long && !flags.interim && res.status !== 'found' && res.path.length > 1 && search.wp === undefined && !(search.near && !res.path.some((p) => p.act?.dig?.length))) {
      this.log.info(`goto: the long dig search found no whole way (a partial way of ${plural(res.path.length, 'node')}, ${res.expanded} expanded): not walked`);
      res = { ...res, path: res.path.slice(0, 1), reason: 'no_progress' };
    }
    // after an open way (walkOpenWay) the weighted search found nothing to walk: the open way itself
    if (a.openPath && !flags.interim) {
      if ((res.status === 'none' || res.path.length <= 1) && this.adoptOpenWay(a)) return true;
      a.openPath = undefined;
    }
    if (res.status === 'none' && res.path.length === 0) {
      // the search found no start where the navigator found one (the worker's copy of the world a tick behind
      // the body's chunks, a perch the search's grid reads otherwise): a failure that plans again, never the answer (it
      // ended the goto at once, or failed a corridor waypoint the body never left for)
      this.loop.release();
      if (this.fail(a, 'the start node is not standable in the planner')) return false;
      a.replan = 'retry';
      a.waitUntil = a.t + 10;
      return false;
    }
    if (res.status === 'none') {
      // a corridor waypoint with no path is the corridor's failure, not the goto's: re-plan towards the raw goal
      if (search.wp !== undefined && a.corridor) {
        this.loop.release();
        this.corridorFailed(a, search.wp, this.noPathWhy(res));
        a.replan = 'retry';
        a.waitUntil = a.t + 1;
        return false;
      }
      a.why = this.noPathWhy(res);
      if (!res.unknown && !res.limited) a.closed = true; // the loaded world round the body is closed (closedBound)
      if (this.perchBeside(a, a.why) || this.besideRing(a, a.why)) {
        // no way onto the goal's top: beside it, at the same level (or next to an air cell)
        this.loop.release();
        a.replan = 'retry';
        a.waitUntil = a.t + 1;
        return false;
      }
      if (this.doorEnd(a, search, res.path[0], a.why) || this.sealedEnd(a, search, res.path[0], a.why) || this.placeEnd(a, search, res.path[0], a.why)) return false; // no level opens a goal sealed off, or one only a placed block reaches
      if (this.escalate(a, a.why)) {
        // the next level before giving up
        this.loop.release();
        return false;
      }
      if (this.digOutShutIn(a, res, search)) {
        // shut in: the dig way with the budget of a way out, before giving up
        this.loop.release();
        return false;
      }
      this.giveUp(a);
      return false;
    }
    if (res.path.length === 1 && res.status !== 'found') {
      this.loop.release();
      // the closest reachable node is where we stand: nothing to do but wait for the world to change
      const why = this.stuckWhy(res);
      // a worker search, or in-thread with no worker at all (not the 40 ms in-thread stand-in while the worker starts:
      // its retry runs in the worker with 50 x the budget)
      const full = search.via === 'worker' || !this.planner || this.plannerThreads() <= 0;
      // a worker search the budget cut short is no answer: once per node, level and waypoint it is asked
      // again with BIG_SEARCH x the budget before it may escalate the level, count as a failure or be skipped
      const s0 = res.path[0];
      const bigKey = s0 ? `${cellKey(s0.x, s0.y, s0.z)}:${a.level}:${search.wp ?? '-'}` : undefined;
      // a `beside` goto standing near its goal's cell: no ladder of bigger searches from here (nearNoWay). Not
      // towards a corridor waypoint, not on the stand-in's cut search, not while the chunks round the goal may still come
      // (unloaded world farther off is no reason to wait: a way through it is a detour of the view distance for a goal 8 off)
      // A search the budget cut is no proof: at the last level its bigger search and the long dig search still run, once
      // for the node (the bench's 2 x 2 towers: the stair up is found by one of them), then the answer
      const retry = (): boolean => res.limited && search.via === 'worker' && bigKey !== undefined && (!a.bigTried.has(bigKey) || (!search.long && this.longDigOn(a) && !a.longTried.has(bigKey) && !goalUnloaded(search.goal, this.grid)));
      if (full && this.doorEnd(a, search, s0, why)) return false; // Track DR2: an iron door no walk from here opens
      if (search.wp === undefined && full && !(res.unknown && !res.limited && a.unloadedTicks < this.unloadedWaitTicks && !this.loadedRound(a)) && this.nearNoWay(a, why, res.limited, retry, s0)) return false;
      // a goal sealed off, or one only a placed block reaches: no bigger search, long dig search or level finds a way in
      if (full && (this.sealedEnd(a, search, s0, why) || this.placeEnd(a, search, s0, why))) return false;
      if (res.limited && search.via === 'worker' && bigKey !== undefined && !a.bigTried.has(bigKey)) {
        a.bigTried.add(bigKey);
        a.big = true;
        a.replan = 'retry';
        a.waitUntil = a.t + 1;
        this.log.info(`goto: the plan was cut by its budget with no progress (${res.expanded} expanded): planning again with ${BIG_SEARCH} x the budget`);
        return false;
      }
      // a goto that digs anyway, whose search and its bigger one were cut with no progress: once per node, level
      // and waypoint the long dig search (digs priced at their time, the heuristic weighted: a dug way of tens of blocks,
      // a ravine's walls, is past any search at the level's price) before the corridor fails, the level goes up or a
      // failure counts. Not towards a goal in unloaded world: that search went nowhere for the unknown, not for a dug
      // way (R1's frontier legs walk towards it), and the long dig search tunnelled there where a walk existed
      if (res.limited && search.via === 'worker' && bigKey !== undefined && !search.long && this.longDigOn(a) && !a.longTried.has(bigKey) && !goalUnloaded(search.goal, this.grid)) {
        a.longTried.add(bigKey);
        a.long = true;
        a.replan = 'retry';
        a.waitUntil = a.t + 1;
        this.log.info(`goto: the bigger plan was cut with no progress too (${res.expanded} expanded): the long dig search (digs at ${LONG_DIG_PRICE} a block, the heuristic x ${LONG_DIG_WEIGHT})`);
        return false;
      }
      // no progress towards a corridor waypoint is the corridor's failure. whatever the search
      // touched (unloaded world lies past the server's view at the edge of every big search: waiting for it never
      // ended a no-progress search towards a waypoint on a cliff's edge, and the levels never came), unless the
      // waypoint's own cell is not loaded yet; and no failure counted: the raw goal is planned next, with its levels
      if (search.wp !== undefined && a.corridor) {
        const wpCell = a.corridor.wps[search.wp];
        const wpUnloaded = wpCell !== undefined && this.grid.cls(Math.floor(wpCell.x), Math.floor(wpCell.y), Math.floor(wpCell.z)) === undefined;
        if (!(wpUnloaded && a.unloadedTicks < this.unloadedWaitTicks)) {
          this.corridorFailed(a, search.wp, res.reason === 'no_progress' ? 'no progress towards it' : 'no node closer to it');
          a.replan = 'retry';
          a.waitUntil = a.t + 1;
          return false;
        }
      }
      // Track PF2: the same search from the same node, nothing changed and no chunk section come since the last one that
      // touched unloaded world: it goes nowhere again, so it is not waited for again (Realm: a bow's walk to a place 6
      // blocks off, 9 identical searches of 234 000 nodes touching the loaded world's edge, 1.7 s apart, until its 15 s
      // timeout). The levels, the failure and the retry skip follow as for a closed search.
      const uKey = s0 && full && !movingGoal(a.planGoal) ? cellKey(s0.x, s0.y, s0.z) : undefined;
      const u = a.unloadedSame;
      const unloadedRepeat = res.unknown && !res.limited && uKey !== undefined && u?.key === uKey && u.gen === this.worldGen && u.load === this.sectionGen && u.wp === search.wp && u.level === a.level;
      if (res.unknown && !res.limited && a.unloadedTicks < this.unloadedWaitTicks && !unloadedRepeat) {
        // the segment ends at unloaded world: wait for the chunks
        a.unloadedSame = uKey !== undefined ? { key: uKey, gen: this.worldGen, load: this.sectionGen, wp: search.wp, level: a.level } : undefined;
        a.unloadedTicks += 10;
        a.report.unloadedWait += 10;
        a.replan = 'retry';
        a.waitUntil = a.t + 10;
        return false;
      }
      if (unloadedRepeat) this.log.info(`goto: the same search again from the same node (${res.expanded} expanded), no chunk come since it touched unloaded world: no more waiting for it`);
      // the next level before a failure counts (after the wait for unloaded world; never on the stand-in's
      // cut-off search: the worker's retry may find the way at this level)
      if (search.wp === undefined && (full || !res.limited) && this.perchBeside(a, why)) {
        a.replan = 'retry'; // no way onto the goal's top: beside it, at the same level
        a.waitUntil = a.t + 1;
        return false;
      }
      if (search.wp === undefined && (full || !res.limited) && this.escalate(a, why)) return false;
      if (this.fail(a, why)) return false;
      // recorded for the retry skip (a full search only; a worker search cut by its budget only once it was
      // asked with BIG_SEARCH x the budget: before that its retry is no repeat)
      const repeat = !res.limited || search.via !== 'worker' || (bigKey !== undefined && a.bigTried.has(bigKey));
      // (Track PF2: one that touched unloaded world too once it came again with no chunk since: skipped while none comes)
      a.noProgress = s0 && res.reason === 'no_progress' && (!res.unknown || unloadedRepeat) && repeat && full ? { key: cellKey(s0.x, s0.y, s0.z), gen: this.worldGen, via: search.via, wp: search.wp, level: a.level, ...(res.unknown ? { load: this.sectionGen } : {}) } : undefined;
      a.replan = 'retry';
      a.waitUntil = a.t + 20;
      return false;
    }
    // a partial plan that ends where an earlier partial plan of this goto began (the same level) goes
    // nowhere: from either end the other was the best end of a closed search, and the body walked
    // between them until the goto's cap (lava:14:10, 1247 blocks). No progress: the corridor's failure, the next
    // level, or a failure counted
    if (res.status !== 'found' && res.path.length > 1) {
      // Track RF29 (GotoOptions.partialUnder): the nearest a plan gets is a floor under a goal up high: no walk to it
      const end = res.path.at(-1)!;
      const gy = 'p' in a.goal ? a.goal.p.y : undefined;
      if (a.opts.partialUnder !== undefined && gy !== undefined && search.wp === undefined && end.y < gy - a.opts.partialUnder) {
        this.loop.release();
        a.why = `the nearest a plan gets is ${gy - end.y} blocks under the goal (${end.x}, ${end.y}, ${end.z})`;
        this.log.info(`goto: ${a.why}: giving up this walk`);
        a.finish({ ok: false, reason: 'unreachable', note: a.why });
        return false;
      }
      const at = (n: PathNode): string => `${cellKey(n.x, n.y, n.z)}:${a.level}`; // (towards a corridor waypoint or the raw goal alike: they took turns, lava:14:10)
      // (and the body sent back off the path to the same cell again and again: a dead end whose plan-ahead led back
      // along the path, the skip-ahead onto the copy coming back, the off-path check, the same plans: hills:20:13
      // timed out after 240 plans from one cell)
      const from = at(res.path[0]!);
      const offs = search.reason === 'off_path' ? (a.offPathFrom.get(from) ?? 0) + 1 : 0;
      if (offs) a.offPathFrom.set(from, offs);
      const loop = a.partialFrom.has(at(res.path.at(-1)!)) || offs >= OFF_PATH_LOOP;
      if (loop && res.unknown && a.loopWaited < this.unloadedWaitTicks) {
        // the plans end at unloaded world: the chunks may come (nav-v2's strip). Once a goto, never reset by the plans
        // in between (a goal far in unloaded world kept waiting until the goto's cap, unknown:16:0)
        this.loop.release();
        a.loopWaited += 10;
        a.report.unloadedWait += 10;
        a.replan = 'retry';
        a.waitUntil = a.t + 10;
        return false;
      }
      if (loop) {
        this.loop.release();
        const why = 'no progress possible (the partial plans lead back and forth between two ends)';
        a.looped = true;
        this.log.info(`goto: ${why}`);
        if (search.wp !== undefined && a.corridor) {
          this.corridorFailed(a, search.wp, 'no progress towards it (the partial plans loop)');
          a.replan = 'retry';
          a.waitUntil = a.t + 1;
          return false;
        }
        if (this.nearNoWay(a, why, false, undefined, res.path[0])) return false;
        if (this.perchBeside(a, why)) {
          a.replan = 'retry';
          a.waitUntil = a.t + 1;
          return false;
        }
        if (this.escalate(a, why)) return false;
        if (this.fail(a, why)) return false;
        a.replan = 'retry';
        a.waitUntil = a.t + 20;
        return false;
      }
      a.partialFrom.add(at(res.path[0]!));
    }
    if (res.path.length > 1) {
      a.unloadedTicks = 0;
      a.noProgress = undefined; // a plan went somewhere: a later failure from the same node is searched again
      if (search.long && !flags.interim) {
        a.report.longDigPlans = (a.report.longDigPlans ?? 0) + 1;
        let digs = 0;
        for (const n of res.path) digs += n.act?.dig?.length ?? 0;
        this.log.info(`goto: the long dig search found ${res.status === 'found' ? 'a way' : 'a partial way'} (${plural(res.path.length, 'node')}, ${digs} block(s) to dig, ${res.expanded} expanded)${search.wp !== undefined ? ` towards corridor waypoint ${search.wp}` : ''}`);
      }
      if (res.frontier && !flags.interim) {
        a.frontierLegs++;
        this.log.info(`goto: no way in the loaded world: heading into the unloaded world towards the goal (frontier leg ${a.frontierLegs}/${FRONTIER_MAX_LEGS}, ${plural(res.path.length, 'node')})`);
      }
    }
    this.walkPath(a, res.path, search.wp !== undefined && res.status === 'found' ? 'partial' : res.status); // a reached waypoint is not the goal: the leg's end plans on
    // a plan that reaches the goal is the way kept (a correction or a step off it walks on along it)
    a.way = res.status === 'found' && search.wp === undefined && !flags.interim ? { whole: true, source: 'own' } : undefined;
    return true;
  }

  /** The goto walks the path from its start (a plan's answer, a kept way): the doors and hatches it closes behind, the first leg. */
  private walkPath(a: Active, path: PathNode[], status: PathResult['status']): void {
    a.path = path;
    a.status = status;
    a.aheadBlocked = false;
    a.doors = [];
    // a hatch this goto opened is closed behind on the new path as well. after the LAST node
    // whose body is in the hatch cell (a re-plan while the body climbs through it, e.g. after a small correction,
    // used to drop the close: the new path starts in the hatch cell)
    for (const h of a.hatches) {
      if (!this.grid.cls(h.x, h.y, h.z)?.open) continue;
      let last = 0;
      for (let i = 0; i < path.length; i++) {
        const n = path[i]!;
        if (n.x === h.x && n.z === h.z && n.feet < h.y + 1 && n.feet + BODY_HEIGHT > h.y) last = i;
      }
      this.scheduleHatchClose(a, h, last);
    }
    // a lever this goto flipped on goes back after the last node whose body is in its door's cells (Track DR1)
    for (const f of a.levers) {
      if (f.back || f.told) continue;
      if (this.leverIdle(f.lever)) {
        f.back = true; // off again (a flip that never went out, someone else's hand)
        continue;
      }
      const d = f.door;
      let last = 0;
      for (let i = 0; i < path.length; i++) {
        const n = path[i]!;
        if (n.x === d.x && n.z === d.z && (!f.hatch || (n.feet < d.y + 1 && n.feet + BODY_HEIGHT > d.y))) last = i;
      }
      this.scheduleLeverBack(a, f, last);
    }
    a.actedUpTo = -1;
    a.report.segments++;
    this.startLeg(a, 0);
  }

  private onAheadResult(a: Active, res: PathResult, search: Search): void {
    this.record(a, res, search);
    const end = a.path.at(-1);
    const first = res.path[0];
    const sameStart = !!end && first?.x === end.x && first.y === end.y && first.z === end.z;
    if (res.status === 'none' || res.path.length <= 1 || !sameStart) {
      a.aheadBlocked = true;
      return;
    }
    // a partial segment that ends on a cell the path already went through adds no ground: the plan-ahead
    // from there led back again (segments ping-ponging between two partial ends, the body held where it stood by the
    // skip-ahead into each new copy of its node, lava:14:10). The body walks to the end first; the re-plan from there
    // runs as a main search
    const tail = res.path.at(-1)!;
    if (res.status !== 'found' && a.path.some((n) => n.x === tail.x && n.y === tail.y && n.z === tail.z)) {
      a.aheadBlocked = true;
      return;
    }
    const oldLast = a.path.length - 1;
    a.path = a.path.concat(res.path.slice(1));
    a.status = search.wp !== undefined && res.status === 'found' ? 'partial' : res.status;
    a.way = a.status === 'found' ? { whole: true, source: 'own' } : undefined;
    a.report.segments++;
    // the leg that ran to the old end now runs on into the new segment
    if (a.legTo === oldLast && !a.action) {
      const from = a.follower ? a.legFrom + a.follower.passedIndex : oldLast;
      this.startLeg(a, from);
    }
  }

  /** The leg from `from`: up to the node before the next action, a door to close, or the end. */
  private startLeg(a: Active, from: number): void {
    const last = a.path.length - 1;
    let to = last;
    // a close due at the leg's first node (a re-plan from a node already out of the hatch cell) runs first
    if (a.doors.some((d) => d.closeAt === from)) to = from;
    else for (let i = from + 1; i <= last; i++) {
      if (i > a.actedUpTo && a.path[i]!.act) {
        to = i - 1;
        break;
      }
      if (a.doors.some((d) => d.closeAt === i)) {
        to = i;
        break;
      }
    }
    if (to < from) to = from;
    a.legFrom = from;
    a.legTo = to;
    const stopAtEnd = to < last || a.status === 'found';
    a.follower = new PathFollower(a.path.slice(from, to + 1), this.grid, { sprint: a.opts.sprint, sprintJump: a.opts.sprintJump, stopAtEnd, maxTurnDeg: this.maxTurn, guard: a.guard, cellCost: a.pathOpts.cellCost, edgeSneak: this.edgeSneak, creepDrops: a.opts.creepDrops }); // cellCost, edgeSneak, sprintJump, creepDrops
    a.passedAbs = from;
    a.aimAbs = from;
    a.passTick = a.t;
    a.bestProgress = -Infinity;
    a.lastProgressTick = a.t;
  }

  private onLegDone(a: Active): void {
    const last = a.path.length - 1;
    a.passedAbs = a.legTo;
    if (a.legTo < last || a.doors.some((d) => d.closeAt === a.legTo)) {
      const door = a.doors.find((d) => d.closeAt === a.legTo);
      if (door) {
        a.doors = a.doors.filter((d) => d !== door);
        this.beginAction(a, { kind: 'close', node: a.legTo, queue: [door.p], axis: door.axis, ...(door.openedAt !== undefined ? { openedAt: door.openedAt } : {}) });
        return;
      }
      const k = a.legTo + 1;
      const act = k > a.actedUpTo ? a.path[k]?.act : undefined;
      if (!act) {
        this.startLeg(a, a.legTo);
        return;
      }
      const prev = a.path[k - 1]!;
      const node = a.path[k]!;
      const axis: 0 | 2 = node.x !== prev.x ? 0 : 2;
      if (act.dig) this.beginAction(a, { kind: 'dig', node: k, queue: [...act.dig], axis });
      else if (act.use) this.beginAction(a, { kind: 'use', node: k, queue: [...act.use], axis });
      else if (act.place) this.beginAction(a, { kind: 'place', node: k, queue: [act.place.p], axis });
      else this.startLeg(a, k - 1);
      return;
    }
    if (a.status === 'found') {
      // a runAway from a moving threat (a function) is checked again where the threat is now
      const g = a.planGoal;
      const end = a.path.at(-1);
      if (g.type === 'runAway' && typeof g.from === 'function' && end && !goalTest(g, this.grid).done(end.x, end.y, end.z, end.feet)) {
        a.replan ??= 'partial';
        return;
      }
      // beside a goal on a top no move goes onto; a cell nobody stands in: within NEXT_TO_REACH it arrived next to it
      // (nextTo: why it stood beside), farther (under a cell high in the air) it only got near
      const by = this.perchArrival(a) ?? this.besideArrival(a);
      a.finish(by ? { ok: true, note: by.note, ...(by.dist <= NEXT_TO_REACH ? { nextTo: by.why } : {}) } : { ok: true });
      return;
    }
    // the end of a partial segment: wait for the plan-ahead (or the worker's final answer), else re-plan from here
    if (a.search?.kind === 'ahead' || a.search?.kind === 'upgrade') {
      this.loop.release();
      return;
    }
    a.replan ??= 'partial';
  }

  private beginAction(a: Active, run: Pick<ActionRun, 'kind' | 'node' | 'queue' | 'axis'> & Pick<Partial<ActionRun>, 'openedAt'>): void {
    a.follower = undefined;
    if (a.search?.kind === 'main') dropSearch(a); // plan-aheads and worker upgrades go on
    this.loop.release();
    a.action = {
      ...run,
      pending: false,
      result: undefined,
      waitClear: undefined,
      placed: false,
      started: a.t,
      timeout: run.kind === 'dig' ? DIG_TIMEOUT * Math.max(1, run.queue.length) : ACTION_TIMEOUT,
      current: undefined,
      settleUntil: 0,
      settled: false,
      digs: 0,
    };
    for (const p of run.queue) {
      a.ownCells.add(cellKey(p.x, p.y, p.z));
      if (run.kind === 'dig') this.grid.invalidate(p.x, p.y, p.z); // the "already free" check reads the live block, never a cached class
      if (run.kind === 'use' || run.kind === 'close') a.ownCells.add(cellKey(p.x, p.y + 1, p.z));
      const by = openerOf(p); // Track DR1: the button / lever / plate the action presses changes too
      if (by) a.ownCells.add(cellKey(by.x, by.y, by.z));
      // with Baritone's gravity rule the stack over a dug cell falls into it: our own doing, no re-plan
      if (run.kind === 'dig' && a.pathOpts.allowGravityAbove) for (let dy = 1; dy <= 3; dy++) a.ownCells.add(cellKey(p.x, p.y + dy, p.z));
    }
    this.log.debug(`goto: ${run.kind} ${run.queue.map(fmt).join(' ')} before node ${run.node}`);
  }

  /** Runs `fn` as the action's pending call; its result lands in `run.result`. */
  private call(run: ActionRun, fn: (() => Promise<SkillResult>) | undefined): void {
    run.pending = true;
    run.result = undefined;
    if (!fn) {
      run.pending = false;
      run.result = { ok: false, reason: 'no_action' };
      return;
    }
    fn().then(
      (r) => {
        run.pending = false;
        run.result = r;
      },
      (e: unknown) => {
        run.pending = false;
        run.result = { ok: false, reason: e instanceof Error ? e.message : String(e) };
      },
    );
  }

  private actionFailed(a: Active, s: InputLoopState, run: ActionRun, why: string, reason: ReplanReason = 'action'): void { // reason
    if (run.kind === 'close') {
      // a door / hatch left open behind the body is no reason to stop the goto: no failure count, no
      // retreat, no re-plan (on the Realm a rejected close from the ladder made the bot climb back out of the shaft)
      a.report.closeFailed = (a.report.closeFailed ?? 0) + 1;
      this.log.info(`goto: close failed (${why}), left open`);
      const by = run.queue[0] && openerOf(run.queue[0]);
      if (by) this.tellLever(a, by, `the flip back failed: ${why}`);
      a.action = undefined;
      this.loop.setCommand({ jump: false, pitch: 0 });
      a.lastProgressTick = a.t;
      this.startLeg(a, run.node);
      return;
    }
    a.report.actions.failed++;
    this.log.info(`goto: ${run.kind} failed (${why})`);
    const cellP = run.kind === 'dig' ? (run.current ?? run.queue[0]) : run.queue[0]; // count the failure against the action cell (the cell being dug)
    if (cellP && this.blacklist.fail(actionKey(run.kind, cellP), why)) a.report.blacklisted?.push(actionKey(run.kind, cellP));
    // a pillar / door cell that failed is not planned again during this goto (like a failed dig cell):
    // the re-plan looks for another way instead of spending the whole failure budget on one cell
    if (cellP && (run.kind === 'place' || run.kind === 'use')) a.noAction.add(cellKey(cellP.x, cellP.y, cellP.z));
    if (run.kind === 'place') a.placeFailures++;
    a.action = undefined;
    this.loop.setCommand({ jump: false, pitch: 0 });
    a.lastProgressTick = a.t;
    this.failAndReplan(a, s, reason, `${run.kind} failed: ${why}`); // reason
  }

  private actionDone(a: Active, run: ActionRun): void {
    a.action = undefined;
    this.loop.setCommand({ jump: false, pitch: 0 });
    if (run.kind !== 'close') a.actedUpTo = Math.max(a.actedUpTo, run.node);
    // a pillar-up under a low ceiling digs the cell above the head first, then places (not again when the
    // block is already there: a re-dig of the head room after the pillar)
    const place = run.kind === 'dig' ? a.path[run.node]?.act?.place : undefined;
    if (place && this.grid.free(place.p.x, place.p.y, place.p.z) === true) {
      this.beginAction(a, { kind: 'place', node: run.node, queue: [place.p], axis: run.axis });
      return;
    }
    // the leg that contains the move into the action's node (pillar: the leg from the new node)
    this.startLeg(a, run.kind === 'place' || run.kind === 'close' ? run.node : run.node - 1);
  }

  private stepAction(a: Active, s: InputLoopState): void {
    const run = a.action!;
    a.guard.idle();
    // a running place action (the PlaceSkill) drives the jump itself
    // on a ladder (a hatch opened from below, closed behind) sneak holds the body where it is
    const onLadder = !s.onGround && this.grid.climbable(Math.floor(s.pos.x), Math.floor(s.pos.y + 1e-3), Math.floor(s.pos.z)) === true;
    // a running use / close owns sneak (UseSkill releases it for the click: sneaking with an item in the
    // hand uses the item, not the trapdoor)
    const useOwnsSneak = run.pending && (run.kind === 'use' || run.kind === 'close');
    // a dig from water (a step into a lip) treads water: jump while sinking keeps the head out of it
    const wet = run.kind === 'dig' && bodyInWater(this.cellOf, s);
    if (!(run.kind === 'place' && run.pending)) this.loop.setCommand(useOwnsSneak ? { forward: 0, strafe: 0, sprint: false, jump: false } : { forward: 0, strafe: 0, sprint: false, sneak: onLadder, jump: wet && s.vel.y < 0 });
    // Baritone PathExecutor's movement timeout: the action ran longer than its node's cost + 100 ticks
    // (not while a call is pending: the Digger times out on its own estimate; not when the last dig just succeeded)
    const node = a.path[run.node];
    const justDone = run.kind === 'dig' && run.result?.ok === true;
    // a dig action keeps its whole list in `queue`; the cell not dug yet is the first one that is not free
    const undug = run.kind === 'dig' ? run.queue.find((c) => this.grid.free(c.x, c.y, c.z) !== true) : run.queue[0];
    if (this.offPath && node && run.kind !== 'close' && !run.pending && !(justDone && !undug) && nodeOverrun(a.t - run.started, node.cost, this.overrun.factor, this.overrun.margin)) {
      a.report.overruns = (a.report.overruns ?? 0) + 1;
      const p = undug; // the cell not dug yet
      if (run.kind === 'dig' && p) a.noBreak.add(cellKey(p.x, p.y, p.z)); // like a failed dig: not planned again this goto
      this.actionFailed(a, s, run, `overrun (${plural(a.t - run.started, 'tick')}, cost ${node.cost.toFixed(1)})`, 'overrun');
      return;
    }
    if (a.t - run.started > run.timeout) {
      if (run.kind === 'dig' && run.pending) this.cancelDig?.(); // abort the Digger's job (the next dig would get 'busy')
      this.actionFailed(a, s, run, 'timeout');
      return;
    }
    if (run.pending) return;
    let res = run.result;
    if (res && !res.ok && run.kind === 'close' && !run.retried) {
      // a failed close is clicked once more (then actionFailed lets the walk go on with it open)
      this.log.info(`goto: close failed (${String(res.reason)}), clicking once more`);
      run.retried = true;
      run.result = undefined;
      res = undefined;
    }
    // Track DR1: a button already pressed (by someone else, a moment ago) opens the door as a press would
    const q0 = run.queue[0];
    if (res && !res.ok && run.kind === 'use' && res.reason === 'already_pressed' && q0 && openerOf(q0)?.kind === 'button') res = { ok: true };
    if (res && !res.ok) {
      if (run.kind === 'dig') {
        const p = run.current ?? run.queue[0];
        if (p) a.noBreak.add(cellKey(p.x, p.y, p.z));
      }
      this.actionFailed(a, s, run, String(res.reason));
      return;
    }
    switch (run.kind) {
      case 'dig': {
        // the break order (nav/actions.ts): the whole list stays; the first cell that is not free
        // is dug next, so a cell a falling stack refilled (allowGravityAbove) is dug again after it settles
        if (res) {
          run.result = undefined;
          if (a.pathOpts.digWay && node?.move !== 'swimOut' && node?.cut === undefined) {
            a.dug++; // the dig way budget
            // a block dug on the way out of a pit is progress for the timeout (a stair gains a block towards
            // the goal every two or three digs, and may lead away from it first: a walk home of 75 blocks with a
            // budget of 1500 ticks dug 36 blocks of its stair and ended `timeout`). At most DIG_OUT_MAX_BLOCKS times.
            if (a.shutIn) a.goalProgressTick = a.t;
          }
          const p = run.current;
          if (p && this.grid.cls(p.x, p.y + 1, p.z)?.gravity) run.settleUntil = a.t + DIG_SETTLE_TICKS;
          run.current = undefined;
          // a step dug out of the water: plan again after every break (water may have flowed into the cut)
          if (node?.move === 'swimOut') {
            this.log.debug(`goto: dug ${p ? fmt(p) : '?'} out of the water; re-planning`);
            a.action = undefined;
            this.loop.setCommand({ jump: false, pitch: 0 });
            a.lastProgressTick = a.t;
            a.replan = 'block';
            return;
          }
        }
        if (a.t < run.settleUntil) return;
        const p = run.queue.find((c) => this.grid.free(c.x, c.y, c.z) !== true);
        if (!p) {
          if (run.digs === 0) this.log.debug(`goto: dig cells ${run.queue.map((c) => `${fmt(c)} ${this.grid.cls(c.x, c.y, c.z)?.name ?? '?'}`).join(' ')} already free`);
          if (a.pathOpts.allowGravityAbove && run.digs > 0 && !run.settled) {
            // a stack already in the air reads as free cells: wait once more before the body walks in
            run.settled = true;
            run.settleUntil = a.t + DIG_SETTLE_TICKS;
            return;
          }
          this.actionDone(a, run);
          return;
        }
        run.settled = false;
        if (++run.digs > run.queue.length + DIG_REPEATS) {
          run.current = p;
          this.actionFailed(a, s, run, 'cell refilled too often');
          return;
        }
        // never start a dig from water with the head under it (the air runs down and the server breaks 5 x
        // slower again): tread water until it is out, else give up on the step
        const under = wet && headUnderWater(this.cellOf, s.pos);
        if (under) {
          run.headSince ??= a.t;
          if (a.t - run.headSince > DIG_HEAD_WAIT) this.actionFailed(a, s, run, 'head under water');
          return;
        }
        run.headSince = undefined;
        run.current = p;
        a.report.actions.dig++;
        const opts = wet ? { conditions: waterDigConditions(s, false) } : undefined; // the server's in-water break time
        this.call(run, this.actions.dig && (() => this.actions.dig!(p, opts)));
        return;
      }
      case 'use':
      case 'close': {
        const p = run.queue[0];
        if (!p) {
          this.actionDone(a, run);
          return;
        }
        // use: wait until the door / gate lets the body pass; close: until it is in the way again
        const want = run.kind === 'use';
        const clear = this.passageOpen(p, run.axis); // a trapdoor by its state
        const by = openerOf(p); // Track DR1: an iron door / trapdoor opened by its button, lever or plate
        // Track RF29: a fence gate a walk that closes it opens, or a pen's gate (closed behind by every walk), is the guard's
        const g = this.gateGuard;
        const gate = !by && g !== undefined && this.grid.cls(p.x, p.y, p.z)?.openable === 'gate' && (a.opts.closeDoors || (g.pen?.(p) ?? false));
        if (run.waitClear) {
          if (clear === want) this.doorReached(a, run, p, want, by, gate);
          else if (a.t - run.waitClear.since > DOOR_WAIT) {
            if (by && want) {
              this.log.info(`goto: ${this.grid.cls(p.x, p.y, p.z)?.name ?? 'door'} (${p.x}, ${p.y}, ${p.z}) stayed shut after the ${openerText(by)}: a wall for the rest of this walk`);
              // the lever drives something else: it goes back as it was before the walk goes round
              if (by.kind === 'lever' && !run.undo && !this.leverIdle(by)) {
                run.undo = true;
                run.waitClear = undefined;
                this.call(run, this.actions.useBlock && (() => this.actions.useBlock!(by, { look: false })));
                return;
              }
            }
            this.actionFailed(a, s, run, 'door state did not change');
          }
          return;
        }
        if (run.undo) {
          // the lever flipped back after its door stayed shut (a failed flip back: actionFailed above, the lever told)
          this.leverBack(a, p);
          this.actionFailed(a, s, run, 'door state did not change');
          return;
        }
        if (res) {
          run.result = undefined;
          run.waitClear = { p, want, since: a.t };
          // Track RF29: a guarded gate the use saw change: the walk goes on this tick, not two later
          if (gate && clear === want) this.doorReached(a, run, p, want, by, gate);
          return;
        }
        if (clear === want) {
          run.queue.shift();
          if (by && !want) this.leverBack(a, p);
          return;
        }
        if (by) {
          if (want) a.report.actions.use++;
          else a.report.actions.close++;
          if (by.kind === 'plate') {
            // the body stands on the plate: stepping on it is the opening
            run.waitClear = { p, want, since: a.t };
            return;
          }
          if (want && by.kind === 'lever') this.leverFlipped(a, p, by, run.axis, run.node);
          this.call(run, this.actions.useBlock && (() => this.actions.useBlock!(by, { look: false })));
          return;
        }
        // Track RF29: no pen gate opens with an animal of the pen at it
        if (want && gate && !run.gateOk && this.gateWait(a, run, p)) return;
        if (want && this.grid.cls(p.x, p.y, p.z)?.openable === 'trapdoor') {
          if (a.opts.closeTrapdoors) {
            a.hatches.push(p); // closed behind, also after a re-plan
            this.scheduleHatchClose(a, p, run.node);
          }
        } else if (want && (a.opts.closeDoors || gate)) this.scheduleClose(a, p, run.axis, run.node);
        if (want) a.report.actions.use++;
        else a.report.actions.close++;
        // a guarded gate's close goes out with the view as it is (the body faces away from it): no 2-tick look
        this.call(run, this.actions.useBlock && (() => (gate && !want ? this.actions.useBlock!(p, { look: false }) : this.actions.useBlock!(p))));
        return;
      }
      case 'place': {
        const p = run.queue[0]!;
        if (!run.placed) {
          // the place action jumps and clicks the top of the block below once the feet are above the
          // cell (the PlaceSkill: jump tick 4, feet +1.17), so it starts from standing
          if (!s.onGround) return;
          run.placed = true;
          a.report.actions.place++;
          const face = a.path[run.node]?.act?.place?.face ?? 'down';
          this.call(run, this.actions.place && (() => this.actions.place!(p, face)));
          return;
        }
        if (!res) return;
        if (s.onGround && s.pos.y >= p.y + 1 - 0.01) {
          this.actionDone(a, run);
          return;
        }
        if (s.onGround && s.pos.y < p.y + 0.5) {
          // landed back where we started: the block is not there
          this.actionFailed(a, s, run, 'landed without the block');
        }
        return;
      }
    }
  }

  /**
   * the door / gate at `p` lets the body pass along `axis` (CROSS_CLEAR); a trapdoor (a hatch in a
   * floor or ceiling, passed vertically) by its state: open.
   */
  private passageOpen(p: Vec3, axis: 0 | 2): boolean {
    const c = this.grid.cls(p.x, p.y, p.z);
    if (c?.openable === 'trapdoor') return c.open;
    return this.grid.crossing(p.x, p.y, p.z, axis) === CROSS_CLEAR;
  }

  /**
   * close the hatch at `p` (opened for node `node`) once the body is clear of its cell: the first
   * later node in another column, or whose body (feet + 1.8) is below it. Not when that node is a swim node (the
   * leg could not stop there) or out of reach (the eye more than HATCH_CLOSE_REACH from the hatch's centre).
   */
  private scheduleHatchClose(a: Active, p: Vec3, node: number): void {
    let j = node;
    for (; j < a.path.length; j++) {
      const n = a.path[j]!;
      if (n.x !== p.x || n.z !== p.z || n.feet + BODY_HEIGHT <= p.y + 1e-6) break;
    }
    const n = a.path[j];
    if (!n || n.move === 'swim' || n.move === 'swimOut') return;
    if (Math.hypot(n.x + 0.5 - (p.x + 0.5), n.feet + EYE - (p.y + 0.5), n.z + 0.5 - (p.z + 0.5)) > HATCH_CLOSE_REACH) return;
    a.doors.push({ p, axis: 0, closeAt: j });
  }

  // ---- Track DR1: levers flipped on to open an iron door / trapdoor go back once the body is through ------------

  /** the lever is off (per the world model); true when its cell is not loaded or holds no lever any more. */
  private leverIdle(o: Opener): boolean {
    const c = this.grid.cls(o.x, o.y, o.z);
    return c?.name !== 'lever' || openerIdle(c);
  }

  /** the walk flipped lever `by` on for the door / hatch `p` (the move into node `node`): flipped back behind the body. */
  private leverFlipped(a: Active, p: Vec3, by: Opener, axis: 0 | 2, node: number): void {
    a.levers = a.levers.filter((f) => !(f.lever.x === by.x && f.lever.y === by.y && f.lever.z === by.z));
    const f: LeverFlip = { lever: by, door: p, axis, hatch: this.grid.cls(p.x, p.y, p.z)?.openable === 'trapdoor', back: false, told: false };
    a.levers.push(f);
    this.scheduleLeverBack(a, f, node);
  }

  /**
   * the flip back of `f`'s lever as a close of its door: on the first node out of the door's cells after `node` (a hatch:
   * as `scheduleHatchClose`), when the lever is in reach from there; else a line says it stays on.
   */
  private scheduleLeverBack(a: Active, f: LeverFlip, node: number): void {
    const d = f.door;
    let j = node;
    if (f.hatch) {
      for (; j < a.path.length; j++) {
        const n = a.path[j]!;
        if (n.x !== d.x || n.z !== d.z || n.feet + BODY_HEIGHT <= d.y + 1e-6) break;
      }
    } else while (j < a.path.length && a.path[j]!.x === d.x && a.path[j]!.z === d.z) j++;
    const n = a.path[j];
    if (!n) return; // the walk ends in the doorway: said when it ends
    if (n.move === 'swim' || n.move === 'swimOut') return this.tellLever(a, f.lever, 'the body swims where it would be flipped back');
    const eye = { x: n.x + 0.5, y: n.feet + EYE, z: n.z + 0.5 };
    if (closestDistance(eye, f.lever) > OPENER_REACH || cornerDistance(eye, f.lever) > OPENER_SERVER_REACH) return this.tellLever(a, f.lever, 'out of reach from the far side');
    a.doors.push({ p: d, axis: f.axis, closeAt: j });
  }

  /** the door / hatch `p` is shut again (its lever flipped back). */
  private leverBack(a: Active, p: Vec3): void {
    for (const f of a.levers) if (f.door.x === p.x && f.door.y === p.y && f.door.z === p.z) f.back = true;
  }

  /** one line for a lever this walk flipped on and leaves on. */
  private tellLever(a: Active, o: Opener, why: string): void {
    const f = a.levers.find((l) => l.lever.x === o.x && l.lever.y === o.y && l.lever.z === o.z);
    if (!f || f.told || f.back) return;
    f.told = true;
    this.log.info(`goto: ${openerText(o)} left on (${why})`);
  }

  /** the door at `p` is as the action wanted it (open for a use, shut for a close): the action's next cell, or done. */
  private doorReached(a: Active, run: ActionRun, p: Vec3, want: boolean, by: Opener | undefined, gate: boolean): void {
    run.waitClear = undefined;
    run.queue.shift();
    if (by && !want) this.leverBack(a, p);
    if (gate) {
      // Track RF29: the guard told; the close behind knows when it opened
      if (want) {
        for (const d of a.doors) if (d.p.x === p.x && d.p.y === p.y && d.p.z === p.z) d.openedAt = a.t;
        this.gateGuard?.opened?.(p);
      } else if (run.openedAt !== undefined) this.gateGuard?.closed?.(p, a.t - run.openedAt);
    }
    // a button's or a plate's opening ends by itself, a guarded gate is walked through at once: the walk goes on now
    if (((want && pulsed(by)) || gate) && run.queue.length === 0) this.actionDone(a, run);
  }

  /**
   * Track RF29 (skills/food/gate.ts): the wait at a pen's gate before the walk opens it. The guard's `arrive` once, then
   * `crowd` every tick; clear, the gate may open (false). Crowded, the body stands (true) up to GATE_WAIT ticks; then the
   * walk ends `gate_crowded` with what stood there, or with gateForce the gate opens all the same. Track RF64 (Realm
   * check 60: a chicken and a sheep out by gates opened at once for a zombie 6.3 off and a phantom 6.1 off): only the
   * bot's own real danger (`danger`) opens a crowded gate at once, seen at any tick of the wait; an urgent walk or a
   * hostile near goes through a clear gate with no wait and the hand as it is, and waits at a crowded one.
   */
  private gateWait(a: Active, run: ActionRun, p: Vec3): boolean {
    const g = this.gateGuard!;
    const at = `(${p.x}, ${p.y}, ${p.z})`;
    // an urgent walk (the flee, a shelter run) or a hostile near: no hand swapped; closed behind all the same
    // (scheduleClose) and an animal out still said (opened / closed)
    const hurry = a.opts.urgent ? 'an urgent walk' : g.threat?.(p);
    const who = g.crowd(p);
    if (!who && hurry) {
      run.gateOk = true;
      return false;
    }
    const danger = who ? g.danger?.() : undefined;
    if (who && danger) {
      run.gateOk = true;
      this.log.info(`goto: the gate ${at} opened at once (${danger}), ${who}`);
      return false;
    }
    if (run.gateSince === undefined) {
      run.gateSince = a.t;
      g.arrive?.(p); // (a hurried walk at a crowded gate waits too: a food that tempts the animals leaves the hand)
    }
    const waited = a.t - run.gateSince;
    if (!who) {
      run.gateOk = true;
      if (run.gateWho !== undefined) this.log.info(`goto: the gate ${at} is clear after ${plural(waited, 'tick')}`);
      return false;
    }
    if (run.gateWho === undefined) this.log.info(`goto: waiting at the gate ${at}: ${who}${hurry ? ` (${hurry}: no danger to me, the gate stays shut)` : ''}`);
    run.gateWho = who;
    run.started = a.t; // the wait is no overrun of the use, nor its timeout
    if (waited < (a.opts.gateWait ?? GATE_WAIT)) return true;
    if (a.opts.gateForce) {
      this.log.info(`goto: the gate ${at} stayed crowded (${who}); opened all the same`);
      run.gateOk = true;
      return false;
    }
    this.log.info(`goto: the gate ${at} stayed crowded for ${plural(waited, 'tick')} (${who}); not opened`);
    g.gaveUp?.(p, who);
    a.finish({ ok: false, reason: 'gate_crowded', note: `the gate at ${p.x} ${p.y} ${p.z} stayed crowded: ${who}` });
    return true;
  }

  /**
   * Track RF29: the body is through the guarded gate the leg ends at to close it (GATE_THROUGH past its middle, on the
   * side of the leg's end): the close starts now, not once the walk has stopped on the next cell's centre.
   */
  private gateThrough(a: Active, s: InputLoopState): boolean {
    if (!this.gateGuard) return false;
    const door = a.doors.find((d) => d.closeAt === a.legTo);
    if (door?.openedAt === undefined) return false;
    const n = a.path[a.legTo];
    if (!n) return false;
    const k = door.axis === 0 ? 'x' : 'z';
    const mid = door.p[k] + 0.5;
    const side = Math.sign(n[k] + 0.5 - mid);
    return side !== 0 && (s.pos[k] - mid) * side >= GATE_THROUGH;
  }

  /** Close the door at `p` once the body has left its cells (the first node after `node` outside them). */
  private scheduleClose(a: Active, p: Vec3, axis: 0 | 2, node: number): void {
    let j = node;
    while (j < a.path.length && a.path[j]!.x === p.x && a.path[j]!.z === p.z) j++;
    if (j >= a.path.length) return;
    a.doors.push({ p, axis, closeAt: j });
  }

  private stepRetreat(a: Active, s: InputLoopState): void {
    const r = a.retreat!;
    const target = a.lastSafe;
    const here = this.safeHere(s);
    if (!target || here || a.t > r.until) {
      a.retreat = undefined;
      this.loop.release();
      a.guard.idle();
      a.replan ??= 'retry';
      return;
    }
    const dx = target.x + 0.5 - s.pos.x;
    const dz = target.z + 0.5 - s.pos.z;
    const yaw = Math.hypot(dx, dz) > 0.05 ? yawTowards(dx, dz) : this.loop.command.yaw;
    const cmd = a.guard.apply({ forward: 1, strafe: 0, yaw, jump: s.inWater || s.inLava || s.collidedHorizontally, sprint: false, sneak: false });
    this.loop.setCommand(cmd);
  }
}

/** a knock expected to land farther than this (blocks) from the leg re-plans at once, as main did. */
const KNOCK_ON_PATH = 1;
/** a correction in water re-plans only when it leaves the body farther than this (blocks) from the leg. */
const WATER_ON_PATH = 1.5;

/** the swimming and diving moves (their controllers steer from wherever the body is). */
function waterMove(m: PathNode['move'] | undefined): boolean {
  return m === 'swim' || m === 'dive' || m === 'swimOut';
}

/**
 * where a knock (`set_entity_motion` velocity v) will roughly leave the body: the air
 * flight (horizontal x 0.91 per tick, vertical - 0.08 then x 0.98, until back at the start height,
 * at most 40 ticks), then the ground slide (x 0.546 per tick). Flat ground assumed: an estimate.
 */
function knockLanding(p: Vec3, v: Vec3): Vec3 {
  let x = p.x;
  let y = 0;
  let z = p.z;
  let vx = v.x;
  let vy = v.y;
  let vz = v.z;
  for (let i = 0; i < 40; i++) {
    x += vx;
    z += vz;
    y += vy;
    vx *= 0.91;
    vz *= 0.91;
    vy = (vy - 0.08) * 0.98;
    if (y <= 0) break;
  }
  const slide = 0.546 / (1 - 0.546);
  return { x: x + vx * slide, y: p.y, z: z + vz * slide };
}

/** a `block` goal in a water cell is reached swimming at its surface or diving in it (a waypoint on a water floor). */
function waterGoalCell(grid: NavGrid, x: number, y: number, z: number): boolean {
  const w = grid.swim(x, y, z);
  if (w !== undefined && Number.isFinite(w)) return true;
  const d = grid.dive(x, y, z);
  return d !== undefined && Number.isFinite(d);
}

/** ends the goto's search (a worker search is cancelled there). */
/** A goal read again at every plan (a runAway from a moving threat, also as an `any` member): no retry is the same search. */
function movingGoal(g: NavGoal): boolean {
  if (g.type === 'runAway') return typeof g.from === 'function';
  return g.type === 'any' && g.goals.some(movingGoal);
}

function dropSearch(a: Active): void {
  if (a.search?.s instanceof WorkerSearch) a.search.s.cancel();
  a.search = undefined;
}

const signatures = new WeakMap<TerrainClass, string>();

/** What the planner and the physics read from a block class (two blocks with the same one are interchangeable). */
function movementSignature(c: TerrainClass): string {
  let s = signatures.get(c);
  if (s === undefined) {
    s = JSON.stringify([c.boxes, c.floor, c.liquid, c.liquidHeight, c.danger, c.costFactor, c.friction, c.roof, c.openable, c.open, c.connect, c.fullCube, c.gravity, c.protect, c.climbable]);
    signatures.set(c, s);
  }
  return s;
}

function fmt(v: { x: number; y: number; z: number }): string {
  return `(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`;
}

/** The point a goal is about (block centres), for the progress timeout; undefined for goals without one. */
export function goalPoint(g: NavGoal): { x: number; y: number | undefined; z: number } | undefined {
  switch (g.type) {
    case 'block':
    case 'getToBlock':
    case 'twoBlocks':
    case 'threeBlocks':
      return { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 };
    case 'near':
      return { x: g.p.x, y: g.p.y, z: g.p.z };
    case 'xz':
      return { x: g.x + 0.5, y: undefined, z: g.z + 0.5 };
    case 'any': {
      const pts = g.goals.map(goalPoint).filter((p): p is { x: number; y: number | undefined; z: number } => p !== undefined);
      return pts[0];
    }
    default:
      return undefined;
  }
}

/**
 * Straight-line distance (blocks) from a node's cell to the goal's nearest member's cell; undefined for a goal with no
 * place (a column, a height, the surface, a flight from something).
 */
export function goalDistance(g: NavGoal, from: { x: number; y: number; z: number }): number | undefined {
  switch (g.type) {
    case 'block':
    case 'near':
    case 'getToBlock':
    case 'twoBlocks':
    case 'threeBlocks':
      return Math.hypot(Math.floor(g.p.x) - from.x, Math.floor(g.p.y) - from.y, Math.floor(g.p.z) - from.z);
    case 'any': {
      let m: number | undefined;
      for (const member of g.goals) {
        const d = goalDistance(member, from);
        if (d !== undefined && (m === undefined || d < m)) m = d;
      }
      return m;
    }
    default:
      return undefined;
  }
}
