// Elytra flight commands (docs/flight.md), owner-only like every command:
//   !fly <x y z> | <waypoint> | <player> | home    fly there and land on it (a user process, tasks/process/fly.ts)
//   !fly stop | !land                              land now on the nearest safe ground
//   !fly status                                    the kit (elytra uses, rockets, the box) and the flight in progress
//   !fly box [<slot>|none]                         name the fireworks box (any shulker box in that inventory slot)
// and the automatic flight: `!come` and `!goto` fly instead of walking when the target is more than
// `flyMin` blocks away, the kit is ready and `autoFly` is on (the PveController's `walk` and `come`
// are wrapped here, as the Nether wiring wraps them); in the Nether only under a clear ceiling along the line.
// Registered once from tasks/registry.ts; the FlightProcess (control in the air, above flee) is
// added to the manager here.
import type { Vec3 } from '../connection/types.ts';
import { FlightController, skyQuery } from '../skills/fly/controller.ts';
import { glideKitReady, jumpTakeoff, ledgeTakeoff, planGlideDown, routeTakeoff, routeTakeoffOptions, smallPlatform, takeoffCause, takeoffCauseLine, verticalTakeoff, type Ledge, type SimDeps, type TakeoffCause } from '../skills/fly/glide.ts';
import { elytraWornLimit, flightKitMemoryOf, isRocket, kitLine, kitReady, readKit, ROCKET, rocketNeed, rocketsAtHand, rocketsForFlight, rocketsForWindow, rocketsShortLine, rocketsStatusLine, rocketsUnderNeedLine, spareOnLine, SupplyWatch, PRICE_SAID_FROM, tripPriceLine } from '../skills/fly/kit.ts';
import { BURN_PLAIN, burnSaid, kitBurnOf, openBurnOf, wholeGain, type BurnRange } from '../skills/fly/burn.ts';
import { restockFromBoxes, supplyOf } from '../skills/supply/supply.ts';
import { vaultControlOf } from '../tasks/process/vault.ts'; // Track EV1: the rocket refill out of the vault
import { FlightKitOps, refillEndLine } from '../skills/fly/kitops.ts';
import { APPROACH_HEIGHT, columnKey, columnsAlong, cruiseHeight, estimateRockets, hdist, landingRim, LONG_BURN_PER, takeoffSky, walkTimeSaid, yawTo, type CellQuery, type LandingTarget, type SkyCheck } from '../skills/fly/plan.ts';
import { cruiseKeep, groundRound, isTripCoverLine, partLeast, priceSeconds, priceUses, stopShape, tripCover, tripCoverLine, tripPart, tripPartLine, useShare } from '../skills/fly/wear.ts';
import { perched, standsOn } from '../skills/fly/ground.ts';
import { pathBlocks, probeOpenSky, probePath } from '../skills/home/reach.ts'; // the walk from a landing cell to the goal
import { probeNavOf } from '../skills/combat/pathReach.ts';
import { findLanding, isHazardName, isLiquidName, stillLandable, WET_ABOVE, type BlockLookup, type LandingPlan } from '../skills/fly/landing.ts';
import { landingProbe } from '../skills/fly/landprobe.ts'; // the walk priced by the probe's path
import { liveColumn, TerrainMemo, type TerrainColumn } from '../skills/fly/terrain.ts';
import type { RouteGrid } from '../skills/fly/route/grid.ts';
import { planTakeoffRoute, type TakeoffRoute } from '../skills/fly/route/takeoff.ts';
import { RoutePlannerClient } from '../skills/fly/route/worker.ts';
import { matchEntries, matchExits, MATCH_NEAR } from '../skills/fly/learn/match.ts';
import { chooseTouchdown, ENTRY_AIR, ENTRY_LAVA, ENTRY_SOLID, ENTRY_UNKNOWN, ENTRY_WATER, entryAim, entryTouchdowns, entryWorld, entryWorldSame, guideSpeed, type EntryAsked, type EntryLine, type EntryProof } from '../skills/fly/learn/entry.ts';
import { guideLength, guidePoint, guideSaid } from '../skills/fly/learn/guide.ts';
import { classify } from '../skills/terrain/classify.ts'; // a block's class as the world cache keeps it
import { cellClassOf } from '../world/cache/classes.ts';
import { CLS_AIR, CLS_AVOID, CLS_WATER } from '../world/cache/types.ts';
import { chooseDrawnEntry } from '../skills/fly/learn/drawin.ts';
import { EXIT_FLOOD_MAX, EXIT_RADIUS, pickExitPiece, pickHop, hopTarget, scoutHop, type UnderPick, type UnderWorld } from '../skills/fly/learn/under.ts';
import { decideStanding, type StandingDeps } from '../skills/fly/learn/standing.ts';
import { addedSince, StandProcess } from '../tasks/process/stand.ts';
import { PathStore } from '../skills/fly/learn/store.ts';
import { pathsDirOf } from './commands-learn.ts'; // where `!learn` keeps its paths
import { legScan, legSpacingSaid, preferSite, RECHECK_EVERY_MS, RecheckState, SITE_BUDGET_MS, SITE_PROBES, SITE_SIMS, siteCandidates } from '../skills/fly/sites.ts';
import { searchFloors } from '../skills/fly/floors.ts';
import { wayFromHere, type FoundWay } from '../skills/nav/way.ts'; // the landing probe's way handed to the walk
import type { Goal, GotoOptions, SkillResult } from '../skills/types.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { FlightProcess, FlyProcess, landingLine, plannedArrival, plannedCruise, targetFromPlan, walksOnAfter, type EntryOffer, type FlyOutcome, type FlyTarget, type LandingHint } from '../tasks/process/fly.ts';
import { PRIORITY } from '../tasks/process/manager.ts';
import { JOB_HOME_MAX } from '../tasks/pve.ts'; // Track RF62: the bound of a trip home the bot makes by itself
import { waypointStoreOf, waypointGoal } from './commands-nav.ts';
import { survivalKitOf } from './commands-survival.ts';
import { elytraControlOf } from './commands-elytra.ts';
import { repairHintFor } from './commands-repair.ts';
import { NETHER, OVERWORLD } from '../world/dimension.ts';
import type { Containers } from '../world/containers.ts';
import type { Logger } from '../log.ts';
import { inventorySlot, type StackRequests } from '../skills/survival/screen.ts';
import type { BlockInfo, EntityInfo, ItemStack } from '../world/types.ts';
import { CORRIDOR_MIN, corridorAirborne, corridorProviderOf, corridorWanted } from '../skills/fly/corridor/registry.ts';
import type { CorridorReport, SkyHint, StepOutcome } from '../skills/fly/corridor/executor.ts';
import { CORRIDOR_HEALTH_MIN, corridorEndLine, flyWayWindow, REFILL_MOB_REACH, runCorridorTrip, stopCorridorTrip, type CorridorWiring, type TripStyle } from './commands-corridor.ts';
import { TripStops, tripOwn } from '../core/trip-stop.ts';
import { flySeconds as tripFlyS, walkSeconds as tripWalkS } from '../skills/items/upkeep.ts'; // (Track XP2: a trip's options priced as the mend planner prices them)
import { tripMendLine, tripPlan, type TripPlan } from '../tasks/xp-plan.ts';
import type { TripMend } from '../tasks/process/readiness.ts';
import { nodeFeet, wayAt, wayGate, wayMobs, wayPrice, wayProven, WayScout, wayStretchOptions, WAY_ARM_NEAR, WAY_NEAR, WAY_OVER_S, WAY_PROVE_MS, WAY_PROVE_NODES, WAY_START_OFF, WAY_TICK_MS, type WayWindow } from '../skills/fly/cave/waywin.ts';
import { windowRequest } from '../skills/fly/corridor/drive.ts';
import { flightPrice, flyThenWalkDecide, flyThenWalkWhy, PATH_PACE, takeoffTurn, walkSeconds, type FlyThenWalkAnswer } from '../skills/fly/landprice.ts';
import { EFFECT } from '../skills/input/effects.ts';
import { currentScope } from '../core/scope.ts';
import type { RoutePlan } from '../skills/fly/route/types.ts';
import type { PathNode } from '../skills/nav/astar.ts';
import { DEFAULT_COSTS } from '../skills/nav/costs.ts';
import { orderedRoute, shortcutRoute, WaypointProvider, type RoutePoint } from '../skills/fly/cave/route.ts';
import { proveShortcutInWorker } from '../skills/fly/cave/proof.ts';
import { CAVE_STYLE, caveExecutorOptions, caveStretchOptions } from '../skills/fly/cave/style.ts';
import { takeoffWet } from '../skills/fly/takeoff-water.ts';
import { cellPrice, LAND_MOBS, landMobsNear, landMobsSaid, type LandMob } from '../skills/fly/landmobs.ts';
import { plural } from '../core/style.ts';
import { FLEE_FLY, fleeAway, fleeBearings, fleeHeadings, fleeHomeClear, fleeToward, type FleeFlight } from '../skills/fly/flee.ts'; // fleeToward
import type { TagLike } from '../core/levels.ts'; // a line's level (decision 0151)
import { takeoffHealthWhy } from '../skills/fly/health.ts'; // decision 0168
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

export const FLY_COMMANDS = ['fly', 'land'] as const;

/** one probe plan of the landing search (nodes, ms) and the whole search's time budget (ms). */
export const LAND_PROBE_NODES = 6000;
export const LAND_PROBE_MS = 400;
export const LAND_BUDGET_MS = 6000;
/**
 * Track F24: the probe of the walk the whole way for fly-then-walk (commands-fly.ts flyThenWalk). The landings' budget
 * (6 000 nodes) was cut on the Realm's 52- to 70-block trips home (the navigator's own plans of those walks: 9 674 to
 * 16 629 nodes, 47 to 177 ms in the worker); this one fits a trip the straight line's bound does not settle. Sliced on the
 * main thread as every probe; a cut one leaves the walk at its lower bound (landprice.ts walkAllOf).
 */
export const WALK_ALL_PROBE_NODES = 30_000;
export const WALK_ALL_PROBE_MS = 1000;
/**
 * the landing probe plans without the surface preference (landprobe.ts): on the owner's cave its first cells
 * took 41 000 nodes with it and 17 600 without, the same walk within 1 % of its ticks (docs/dev/flight-landing.md "The walk priced by its path").
 */
export const LAND_PROBE_SURFACE = false;
/** the landing probes' whole ways kept for the walk after the landing (a search probes up to six cells, its flood a few more). */
export const FOUND_WAYS_KEPT = 32;
/** open-sky cells probed per leg of a walk out (each LAND_PROBE_NODES / LAND_PROBE_MS) before the plain `xz` leg. */
export const LEG_PROBES = 6;
/**
 * the walk out's first leg is the nearest open sky by walking (`probeOpenSky`), not a cell on
 * the straight line: from the foot of a mineshaft the line's cell is over the bot's head and the only way
 * to it is up the shaft and back out (the owner, 2026-11-06). An exit nearer than this (path blocks) is
 * where the bot already stands: the straight-line legs instead.
 */
export const EXIT_MIN_BLOCKS = 4;
/**
 * Track FR6 (F3): a leg of a walk out is worth at most this many times the step (flyRetryBlocks) of flat walking, and at
 * least WALK_OUT_WAY_MIN (GotoOptions.maxWay): a leg the walk does not reach within it is given up (the Realm, round 10: a
 * leg to a column 23 blocks on walked 307 blocks down into a cave at y 14). Not the way out of a cave (`probeOpenSky`).
 */
export const WALK_OUT_WAY = 3;
export const WALK_OUT_WAY_MIN = 24;
/** Track FR6: a walk out's leg with no open-sky cell known ahead, from under open sky, ends within this of the body's height. */
export const WALK_OUT_NEAR_R = 6;
/** Track FR6: a step of a trip (a walk out's leg, a walk to a takeoff site): its failure notifies nobody, the trip goes on after it. */
const LEG_ONWARD: Promise<boolean> = Promise.resolve(true);
/** the walk of a leg (a walk out's, a walk to a takeoff site): its goal and the walk's options (a leg's bound). */
type LegWalk = (leg: Goal, o?: GotoOptions) => Promise<SkillResult>;
/** a glide down is simulated to the end within this many blocks (a farther goal: the flight with rockets, its takeoff simulated). */
export const GLIDE_SIM_RANGE = 500;
/**
 * a learned entry's recordings are kept this far before their last open sky (blocks: the whole of their open
 * part, which holds the hand-over window), open sky is this many free cells over a cell, at most this many takes are
 * proven for one flight (the nearest touchdowns first; each proof is some forty simulations of about a hundred ticks), and
 * no new take is begun once this long has gone. (Round 2: a take may be proven to up to three touchdown cells, so a take
 * costs up to 5 s and the takes of the owner's cave 8 to 9 s in all; a take begun before the limit is finished, so the
 * decision can come up to 5 s after it. It is made in the air, in slices, on a cruise of 30 s and more; a flight too
 * short for it flies without the entry: `comes too late`.)
 */
export const ENTRY_BEFORE = 200;
export const ENTRY_SKY = 64;
export const ENTRY_TAKES = 3;
export const ENTRY_BUDGET_MS = 10_000;
/** a decision under a roof waits for the live model this many chunks each way round the body, at most this long (ms): a body that has just arrived has none. */
export const LIVE_WAIT_CHUNKS = 5;
export const LIVE_WAIT_MS = 3000;
/** a drawn line is flown only by a body within this many blocks of where it was proven from (`runAuto`). */
export const DRAWN_START_OFF = 1;
/** the pieces of a way flown at most for one trip. */
export const PIECES_MAX = 12;
/** Track FR5: a stop on the way the elytra's ask refused (its landing and cruise known) is asked this many times at most, each this much nearer. */
export const PART_TRIES = 4;
export const PART_SHORTER = 0.8;
/**
 * Track FR8 (Realm round 12, W1): the first line of a trip flown in part from a takeoff site: the part is not named
 * (the takeoff decides it again at the site, and its own line names it once): `walking 46 blocks to take off from 176 66
 * -87, then flying part of the 1329 blocks to 1462 73 -390 and walking the rest`. It named the estimate's 796, then the
 * site's line the 636 flown.
 */
export function partSiteLine(site: { x: number; feet: number; z: number; walk: number }, distance: number, label: string): string {
  return `walking ${Math.round(site.walk)} blocks to take off from ${site.x} ${site.feet} ${site.z}, then flying part of the ${plural(Math.round(distance), 'block')} to ${label} and walking the rest`;
}
/**
 * Track FR8 (Realm round 12, W9): no trip mends the elytra first in danger: a fight on, a hostile within this many
 * blocks, or the health under half (MEND_FIRST_HEALTH); it flies the part it covers or walks instead.
 */
export const MEND_FIRST_MOBS = 16;
export const MEND_FIRST_HEALTH = 10;
/**
 * docs/dev/flight-lines.md "A flight under a roof is decided standing"; decisions/0082 addendum 2: a hop that lost its line
 * (the flight ended `roof`: braked, down under the roof short of its touchdown) is asked again at once from where the
 * body stands, this many times a trip at most, when the flight cost no health and got HOP_LOST_FAR blocks or more from
 * where it began (a line lost at its start is lost there again).
 */
export const HOP_LOST_AGAIN = 2;
export const HOP_LOST_FAR = 16;
/** the head room a walk is stopped under for a hop (a jump needs it to take a glide: learn/draw.ts DRAW_HEADROOM). */
export const HOP_STOP_HEADROOM = 3;
/**
 * for the e2e only (test/e2e/fly-cave.test.ts FLY_CAVE_ONLY=hopwalk with FLY_HOP_BEFORE=1; FLY_HOP_LATE=0 for `late`
 * alone): each switch off flies the
 * trip as it was before the track, to measure what the rule changed (with glide.ts PROOF_SWITCH and learn/entry.ts
 * ENTRY_SWITCH for the touchdown). Nothing in the bot writes them.
 *   stand  a flight under a roof is decided with the body held and at rest (learn/standing.ts)
 *   scout  a walk's re-check asks whether a hop may be there (learn/under.ts scoutHop) and the hop is decided once, standing
 *   late   a hop's proof flies its line with a burn's end seen as late as this connection's rockets are (rocket.ts RocketLag)
 *   again  a hop that lost its line is asked again at once from where the body stands
 *   watch  a watched walk follows its own process (it followed whatever had the body when the walk was asked for)
 */
export const HOP_WALK = { stand: true, scout: true, late: true, again: true, watch: true };
/** a hop is asked for a goal farther than this (blocks, straight: a hop's least line, learn/hop.ts HOP_MIN): nearer, the walk is there before a proof is. */
export const HOP_ASK_MIN = 48;
/** a trip's `walking to ..., not flying: why` line is not said again for the same goal and reason within this many ms (one trip's calls in a row). */
export const WALK_SAY_MS = 60_000;

/**
 * Track FR2, docs/dev/flight.md "The goal's cell": the cell a body stands in, from its feet: the cell its feet are in,
 * on any floor. A body on a partial block (a slab 0.5, a bed 0.5625, an enchanting table 0.75, soul sand 0.875, a
 * snow layer, a carpet) stands in that block's own cell; rounding the feet put the goal a cell over it (home on a 0.75
 * block, feet 57.75: the goal 58, no walk reaches it and the trip home failed). The small lift takes a position a hair
 * under a whole block (a float's error) as standing on it.
 */
export function feetCellOf(p: { x: number; y: number; z: number }): Vec3 {
  return { x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) };
}

/**
 * W3 (Track FR2): a goal's name with a note in one bracket: `home (343 57 -53)` and `70 blocks` give `home (343 57 -53, 70
 * blocks)`, `Steve` gives `Steve (70 blocks)` (the walk's line bracketed twice: `home (343 57 -53) (70 blocks)`).
 */
export function labelWith(label: string, note: string): string {
  return label.endsWith(')') ? `${label.slice(0, -1)}, ${note})` : `${label} (${note})`;
}

export interface FlyExtra {
  containers?: Containers | undefined;
  logger?: Logger;
}

/** What the fly commands built for a task (tests, the panel, status). */
export interface FlyControl {
  controller: FlightController;
  kitOps: FlightKitOps;
  supply: SupplyWatch;
  /** The running trip, if any. */
  current(): FlyProcess | undefined;
  /** Start a trip to a target (a user process). */
  start(target: FlyTarget): FlyProcess;
  /** `gliding, 23 rockets` for the panel / status; undefined on the ground without a flight. */
  state(): { gliding: boolean; rockets: number; phase: string | undefined };
  /** The latest `!fly` chain says nothing more and starts no further step; its corridor trip stops (the test harness, between runs). */
  supersede(): void;
  /**
   * Track FR6: the one stop of every trip (`!stop`, `!fly stop`, the test harness; Discord and the panel send `!stop`):
   * every trip running (core/trip-stop.ts) starts no further step and its walks end, the `!fly` chains say nothing more,
   * a corridor trip stops. A flight in the air is not landed here (`!stop` stops its process, `!fly stop` lands it).
   * The lines of what was stopped; `corridor`: a corridor trip outside every trip was stopped (the cave e2e's legs).
   */
  stop(): { lines: string[]; corridor: boolean };
  /** a corridor trip to a feet cell whatever its distance (the cave e2e's legs); undefined without a provider. */
  corridor(goal: Vec3, label: string): Promise<CorridorReport> | undefined;
  /**
   * docs/dev/pve.md "The elytra flee": the elytra flee as a flight mode. `fleeReady`: undefined when a flee can
   * take off where the body stands now, else why not (cheap: asked by the guard every look). `flee`: take off and land on
   * safe ground far from the hostiles; resolves when the body stands again, or at once when no takeoff was made.
   * `cancelFlee`: a flee on the ground is dropped, one in the air lands on the nearest safe ground; true when there was one.
   */
  fleeReady(): string | undefined;
  /**
   * decision 0144: why the last trip whose automatic flight was refused walked (sayWalk's reason, or the
   * closed sky of a walk out), when that was at or after `since` (ms, Date.now()); undefined when none was.
   */
  walkWhy?(since: number): string | undefined;
  flee(why: string): Promise<FleeFlight>;
  cancelFlee(): boolean;
  fleeing(): boolean;
}

const controls = new WeakMap<object, FlyControl>();
/** the liquids the route planner's grid treats as solid (a glide ends in water; lava is lava). */
const ROUTE_LIQUIDS: ReadonlySet<string> = new Set(['water', 'flowing_water', 'lava', 'flowing_lava']);
export function flyControlOf(task: object): FlyControl | undefined {
  return controls.get(task);
}

const fmt = (p: { x: number; z: number; top?: number; y?: number }): string => `${Math.floor(p.x)} ${p.top ?? p.y ?? '?'} ${Math.floor(p.z)}`;

/** The reply line for a finished trip. */
export function flyEndLine(r: FlyOutcome): string {
  const rep = r.report;
  const at = rep?.landedAt ? `${rep.landedAt.x.toFixed(1)} ${rep.landedAt.y.toFixed(0)} ${rep.landedAt.z.toFixed(1)}` : '?';
  const stats = rep ? `${rep.rockets} rocket${rep.rockets === 1 ? '' : 's'}, ${rep.goArounds} go-around${rep.goArounds === 1 ? '' : 's'}, ${r.seconds} s` : `${r.seconds} s`;
  if (r.ok) return `landed at ${at}, ${rep?.off?.toFixed(1) ?? '?'} from the aim (${r.target.label}); ${stats}`;
  switch (r.reason) {
    case 'landed_off':
      return `fly: missed ${r.target.label} after ${rep?.goArounds ?? '?'} go-arounds; landed at ${at}, ${rep?.off?.toFixed(0) ?? '?'} blocks from it; ${stats}`;
    case 'stopped':
      return `landed (stopped) at ${at}; ${stats}`;
    case 'health':
      return `landed (health low) at ${at}; ${stats}`;
    case 'elytra_worn':
      return `landed (the elytra is worn) at ${at}; ${stats}`;
    case 'no_rockets':
      return `landed (out of rockets) at ${at}, ${rep?.off?.toFixed(0) ?? '?'} blocks short of ${r.target.label} in a straight line; ${stats}`;
    case 'no_glide':
      return 'fly: the server did not let me glide (is the elytra on my back?)';
    case 'in_water':
      return 'fly: I am in water: swim up and stand on dry ground first';
    case 'glide_lost':
      return `fly: the glide was lost (the elytra is at its last use: it is broken) in the air near ${at}; I fell; ${stats}`;
    case 'lost':
      return `landed (lost) at ${at}; ${stats}`;
    case 'roof':
      return `landed (no open sky ahead: a roof) at ${at}; walk outside first; ${stats}`;
    case 'no_landing':
      return `landed on the nearest dry ground at ${at} (no landing near ${r.target.label}); ${stats}`;
    default:
      return r.reason?.startsWith('fly: ') ? r.reason : `fly: ${r.reason ?? 'failed'}`;
  }
}

/**
 * docs/dev/flight.md "A landing where the body stands is not flown": a landing within LAND_HERE_H blocks of the
 * body by the plane and less than LAND_HERE_DY levels above or below it is where the body stands: a flight there cannot
 * bring it nearer the goal than the walk does. The walk to such a cell is a few seconds (8 blocks at the sprint's 0.18 s
 * a block: 1.4 s, plus the stairs of up to 11 levels); a takeoff, a climb and a landing back onto it cost 15 to 22 s and 2
 * rockets on the Realm (2026-11-15, 2 trips of 12) and a go-around for want of a plan at 1 block out. 12 levels is what
 * makes a glide down a cliff a real flight: the least drop the ledge takeoff and the glide down take (LEDGE_MIN_DROP),
 * a fall no walk takes without hurt; a landing that far above or below stays a flight.
 */
/** a floor search that led to a floor is not asked again within this many blocks, for this long (the refused takeoffs' memory). */
export const FLOOR_ONCE_R = 16;
export const FLOOR_ONCE_MS = 5 * 60_000;
export const LAND_HERE_H = 8;
export const LAND_HERE_DY = 12;
export function landingHere(from: Vec3, landing: { x: number; z: number; top: number }): boolean {
  return hdist(from, landing) <= LAND_HERE_H && Math.abs(landing.top - from.y) < LAND_HERE_DY;
}

/**
 * docs/dev/flight.md "Takeoff from a floor the walk reaches": the end of a trip that could take off neither where
 * it stood (`roof`, the takeoff's refusal) nor from a floor the walk reaches (`floors`, floors.ts searchFloors' words) and
 * whose walk found no way (`unreachable`, no progress, no path): the reply's note says the three, the takeoffs first. Any
 * other end (arrived, a flight, a timeout, interrupted) is returned as it is.
 */
export function noTakeoffNote(r: SkillResult, roof: string, floors: string): SkillResult {
  if (r.ok) return r;
  const reason = r.reason;
  if (reason !== 'unreachable' && !/no progress|no path/.test(reason)) return r;
  // (a reply is 256 characters: the roof in two words, the walk's own words last)
  const plain = roof.replace(/^fly: /, '').replace(/; walk outside first$/, '');
  const m = /^no open sky here \(roof at y -?\d+, (\d+) blocks? up\)$/.exec(plain);
  const here = m ? `a roof ${m[1]} up` : plain;
  return { ...r, note: `no takeoff here (${here}) or from any floor the walk reaches (${floors}); the walk: ${r.note ?? reason}` };
}

export function registerFlyCommands(d: CommandDeps, extra: FlyExtra = {}): FlyControl | undefined {
  const { world, mobility: mob, processes, skills, pve, task } = d;
  if (!world || !mob || !processes || !skills || !pve) {
    for (const name of FLY_COMMANDS) d.chat.register({ name, help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking(name)) });
    return undefined;
  }
  const log = extra.logger ?? d.log;
  const loop = mob.loop;
  const inv = world.inventory;
  const memory = () => flightKitMemoryOf(task);
  const position = (): Vec3 | undefined => (loop.state.ready ? loop.state.pos : undefined);

  /** The highest solid block of a column: the world model (loaded), else the cache; `fromY` looks down from there (under a roof the roof is not the ground). */
  const skyTop = (x: number, z: number, fromY?: number): number | undefined => {
    const p0 = position();
    const from = Math.min(319, Math.floor(fromY ?? (p0?.y ?? 64) + 80));
    if (fromY === undefined && world.blockAt({ x, y: from, z })?.solid) {
      // the cell at `from` already solid (a mountain more than 80 above, the bot deep underground): that is the
      // inside of the mass, not its top: the highest known solid up to the world's top, the
      // cells the model has not received skipped; `from` itself when everything above is known air
      let unknownAbove = false;
      for (let y = 319; y > from; y--) {
        const b = world.blockAt({ x, y, z });
        if (b === undefined) unknownAbove = true;
        else if (b.solid) return y;
      }
      return unknownAbove ? world.cache?.columnTop(x, z) : from;
    }
    let known = false;
    for (let y = from; y >= -64; y--) {
      const b = world.blockAt({ x, y, z });
      if (b === undefined) {
        if (known) return undefined;
        break;
      }
      known = true;
      if (b.solid) return y;
    }
    return fromY === undefined ? world.cache?.columnTop(x, z) : undefined;
  };
  /** a liquid in the body's cells over a column top (the live model, else the cache's stand-ins): the sea floor is no ground. */
  const wetAbove = (x: number, z: number, top: number): boolean => {
    for (let y = top + 1; y <= top + WET_ABOVE; y++) {
      const b = world.blockAt({ x, y, z }) ?? world.cache?.blockAt(x, y, z);
      if (b && isLiquidName(b.name)) return true;
    }
    return false;
  };
  /**
   * Safe ground for a landing: a known column whose top is a plain solid block with level neighbours (within a block: neither
   * a 1-wide column nor the bottom of a hole); and dry (no liquid in the body's cells: the Realm's flight "landed" on
   * the sea floor under 15 blocks of water, the highest solid of its column). `perch` false (the takeoff sites' ground: a
   * ledge is a good place to fly from): without the two rules for a place to come down on.
   */
  const groundAt = (x: number, z: number, fromY?: number, perch = d.settings.get('flyLandOver') === true): number | undefined => {
    const top = skyTop(x, z, fromY);
    if (top === undefined) return undefined;
    const b = world.blockAt({ x, y: top, z });
    if (b && isHazardName(b.name)) return undefined;
    // never a canopy (the Realm, 2026-10-31: a `roof` end on oak leaves left the body prone in the tree): the open ground beyond or under it
    if (b && /leaves|azalea|vine/.test(b.name)) return undefined;
    // skills/fly/ground.ts: never a block a body does not stand on as on a floor: a fence, a wall, a gate (their
    // boxes reach half a block over the cell), a pane, bars, a post (the Realm, 2026-11-13: flights that ended on fence tops)
    if (perch && b && b.boxes.length > 0 && standsOn(b.boxes) !== 'floor') return undefined;
    if (wetAbove(x, z, top)) return undefined;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const t = skyTop(x + dx, z + dz, fromY);
      if (t !== undefined && Math.abs(t - top) > 1) return undefined; // a 1-wide column, or a hole (a goal 3 under the floor is not landed in)
    }
    // nor a perch: a roof, a wall's top, a pillar: a top with a floor in reach under it that no walk leads down to
    // without a fall that hurts (a stepped roof has level neighbours too)
    if (!perch) return top + 1;
    const seen = new Map<number, number | undefined>();
    const feetAt = (cx: number, cz: number): number | undefined => {
      const k = columnKey(cx, cz);
      if (!seen.has(k)) {
        const t = skyTop(cx, cz, fromY);
        seen.set(k, t === undefined ? undefined : t + 1);
      }
      return seen.get(k);
    };
    if (perched(feetAt, x, z, top + 1, (cx, cz) => !wetAbove(cx, cz, feetAt(cx, cz)! - 1))) return undefined;
    return top + 1;
  };
  /** a cell of the world model for the sky check (true = solid, false = air, undefined = not loaded). */
  const cell: CellQuery = (x, y, z) => {
    const b = world.blockAt({ x, y, z });
    return b === undefined ? undefined : b.solid;
  };
  /** open sky over a landing cell: no loaded solid within 20 blocks above the feet. */
  const openAbove = (x: number, z: number, feet: number): boolean => {
    for (let y = feet; y <= feet + 20; y++) if (cell(x, y, z) === true) return false;
    return true;
  };
  /** a landable cell: safe ground whose top is the block under `feet` (within a block) with open sky above. (`perch`: as a place to come down on, groundAt's two rules more; the takeoff sites ask without.) */
  const landable = (x: number, z: number, feet?: number, perch = false): number | undefined => {
    const top = groundAt(x, z, undefined, perch);
    if (top === undefined) return undefined;
    if (feet !== undefined && Math.abs(top - feet) > 1.5) return undefined;
    return openAbove(x, z, top) ? top : undefined;
  };
  /** the live world model for the landing search (undefined = not loaded; the cache never counts). */
  const look: BlockLookup = (x, y, z) => world.blockAt({ x, y, z });
  // docs/dev/flight-landing.md "Hostile mobs at the landing": the hostiles the server has sent, as the landing reads
  // them (landmobs.ts): for the search, for the chosen cell's re-check and for the brain's look in the approach. On with
  // `flyLandMobs`, and in every elytra flee
  const landMobs = (near: { x: number; z: number }): readonly LandMob[] => landMobsNear(world.entities.values(), pve.mobs, near);
  const mobsOn = (): boolean => d.settings.get('flyLandMobs') === true || fleeTrip !== undefined;
  /** the elytra flee in progress (from the ask until its flight has ended), if any. */
  let fleeTrip: { p?: FlyProcess; cancelled: boolean } | undefined;
  // docs/dev/flight-routes.md "Route landings and takeoffs": the route planner: the grid over the live model (unknown =
  // solid, the sky check's rule), the search in the worker (RoutePlannerClient, the 0023 pattern: an in-thread search of
  // 300 ms stalled the loop 6 ticks on bds-fly3), off with `flyRoute off`
  // (water and lava are obstacles to the planner too: a glide ends in water, so no plan flies through a pool)
  const routeGrid: RouteGrid = {
    solid: (x, y, z) => {
      const b = world.blockAt({ x, y, z });
      return b ? b.solid || ROUTE_LIQUIDS.has(b.name) : true;
    },
  };
  const routeClient = new RoutePlannerClient({ log });
  const routePlanner = routeClient.plannerOver(routeGrid);
  // the paths recorded with `!learn` (<config dir>/paths, read when a takeoff asks and a file has changed)
  const learnedPaths = new PathStore(() => pathsDirOf(d.settings.file));
  const routeOn = (): boolean => String(d.settings.get('flyRoute')) !== 'off';
  /**
   * the burn of the rockets in the hotbar (skills/fly/burn.ts): a crafted rocket burns ten ticks longer
   * than the one the script API gives, and a line under a roof is proven and flown with the burn of the rockets at hand.
   * Undefined: the plain rocket's (9 to 21), as everything was before.
   */
  const kitBurn = (): BurnRange | undefined => kitBurnOf(inv.slots, isRocket);
  /**
   * docs/dev/flight.md "The open-air flight on the burn of the rockets at hand"; decisions/0083: the burn the
   * flight in the open plans with: the kit's with `flyKitBurn` on (default off), else undefined, and then the climb, the
   * cruise, the route planner's plans and every takeoff's proof think in 9 to 21 as before. The lines under a roof take
   * the kit's burn whatever this says (`kitBurn`).
   */
  const openBurn = (): BurnRange | undefined => openBurnOf(d.settings.get('flyKitBurn') === true, inv.slots, isRocket);
  /** The brain's options of a takeoff's simulation (the flight's own: tasks/process/fly.ts), for a cruise height. */
  const simOptions = (cruiseY: number): { cruiseY: number; margin: number; goArounds: number; burn?: BurnRange } => {
    const burn = openBurn();
    return { cruiseY, margin: d.settings.get('flyMargin'), goArounds: d.settings.get('flyGoArounds'), ...(burn ? { burn } : {}) };
  };
  /** docs/dev/flight.md "The walk after a landing takes the probe's way": the whole ways the landing probes found, the newest last. */
  const foundWays: FoundWay[] = [];
  /**
   * docs/dev/flight-landing.md "Choosing a landing near a goal": the landing for a walk to `goal` (landing.ts findLanding): only
   * live cells, only dry ground, only a cell with a confirmed walking path (a bounded probe plan from its
   * feet, no digging or pillars), overhang cells with a simulated corridor approach; `exact` (the half
   * width) lands on the goal itself when it is landable (`!fly <x y z>`). The compact line goes to the log.
   */
  const landingFor = async (goal: Vec3, label: string, exact: number | undefined, hint?: LandingHint): Promise<LandingPlan> => {
    const nav = probeNavOf(pve.mover);
    // the hostiles known round the goal, read once a search (none known: the search as it was)
    const hostiles = mobsOn() ? landMobsNear(world.entities.values(), pve.mobs, { x: goal.x + 0.5, z: goal.z + 0.5 }, d.settings.get('flyLandSearch') + LAND_MOBS.scan) : [];
    // the probe answers with the walk's planned ticks (the walk priced by its path), and takes the longer budget
    // findLanding asks for the walk flood's first cells
    const onPath = (path: FoundWay['path']): void => {
      foundWays.push({ path, goal: { ...goal }, at: Date.now() });
      if (foundWays.length > FOUND_WAYS_KEPT) foundWays.splice(0, foundWays.length - FOUND_WAYS_KEPT);
    };
    const probe = nav ? landingProbe(nav, goal, { budget: { nodes: LAND_PROBE_NODES, ms: LAND_PROBE_MS }, surface: LAND_PROBE_SURFACE, onPath }) : undefined;
    const plan = await findLanding(
      goal,
      label,
      {
        look,
        obstacle: (x, y, z) => world.blockAt({ x, y, z })?.solid === true,
        ...(probe ? { probe } : {}),
        dryGround: (x, z) => landable(x, z, undefined, d.settings.get('flyLandOver') === true),
        ...(hostiles.length ? { mobs: (c: { x: number; z: number; feet: number }) => cellPrice(c, hostiles) } : {}),
        yieldNow: () => new Promise((r) => setImmediate(r)),
        // the flight's own column tops, for the rim of a cell with something standing round it
        ...(d.settings.get('flyWayDown') === true ? { skyTop: (x: number, z: number) => skyTop(x, z), maxY: (x: number, z: number) => (world.chunks as Partial<typeof world.chunks> | undefined)?.topY?.(x, z) } : {}),
        // the route planner for a precision goal the brake cannot land (a slot 2 high, a hole, a 1 x 1 shaft)
        ...(routeOn() ? { route: { grid: routeGrid, plan: routePlanner, rockets: Math.min(4, Math.max(2, readKit(inv, memory()).rocketsHotbar)), ...(openBurn() ? { kit: openBurn()! } : {}) } } : {}),
      },
      {
        radius: d.settings.get('flyLandSearch'),
        headroom: d.settings.get('flyHeadroom'),
        maxUnder: d.settings.get('flyOverhangDepth'),
        probes: d.settings.get('flyLandProbes'),
        budgetMs: LAND_BUDGET_MS,
        style: String(d.settings.get('flyLandStyle')) as 'auto' | 'flare' | 'brake', // the precision goal, the brake's corridors
        ...(exact !== undefined ? { exact } : {}),
        ...(position() ? { from: position()! } : {}), // a route landing comes in from the body's side
        ...(hint?.rim !== undefined ? { rim: hint.rim } : {}), // the opening's rim over a corridor's landing cell
        ...(hint?.partial ? { partial: true } : {}), // the hold's look answers from the loaded part
        ...(d.settings.get('flyWayDown') === true ? { sky: true } : {}), // open sky is the sky, a way down to every cell, a cave's mouth however far
      },
    );
    log.info(`fly: ${plan.line}${hostiles.length ? `; hostiles known round it: ${landMobsSaid(hostiles, { x: goal.x + 0.5, y: goal.y, z: goal.z + 0.5 })}` : ''}`);
    return plan;
  };
  const cellOk = (c: { x: number; z: number; feet: number }): boolean => stillLandable(look, c, d.settings.get('flyHeadroom'));

  // ---- docs/dev/flight-cave-learning.md "Flying in along a learned line"; decisions/0080: the learned entry ----------------
  /**
   * A block as an entry's proof sees it (learn/entry.ts): the world cache's own four classes (world/cache/classes.ts
   * cellClassOf: air, anything with a collision box, water, and what is never entered: lava, fire, cactus ...), so that
   * a live block and the cache's stand-in for it are the same cell and a proof made on the cache can be held against the
   * live world cell by cell.
   */
  const entryClasses = new Map<number, number>();
  const entryClass = (b: BlockInfo): number => {
    let c = b.stateId >= 0 ? entryClasses.get(b.stateId) : ENTRY_SOLID;
    if (c === undefined) {
      const cls = cellClassOf(classify(b));
      c = cls === CLS_AIR ? ENTRY_AIR : cls === CLS_WATER ? ENTRY_WATER : cls === CLS_AVOID ? ENTRY_LAVA : ENTRY_SOLID;
      entryClasses.set(b.stateId, c);
    }
    return c;
  };
  /** The live model's cell for an entry's proof, ENTRY_UNKNOWN where it has none. */
  const entryLive = (x: number, y: number, z: number): number => {
    const b = world.blockAt({ x, y, z });
    return b ? entryClass(b) : ENTRY_UNKNOWN;
  };
  /** Powered and unpowered flight under a roof along a recording: with `flyCave` on and its own switch (default off), and the route planner's grid at hand. */
  const learnedEntryOn = (): boolean => String(d.settings.get('flyCave')) === 'on' && d.settings.get('flyLearnedEntry') === true && routeOn();
  /** and along a line drawn from the world where no recording gives one: with `flyCave` on and its own switch (default off). */
  const drawnEntryOn = (): boolean => String(d.settings.get('flyCave')) === 'on' && d.settings.get('flyCaveEntry') === true && routeOn();
  const entryOn = (): boolean => learnedEntryOn() || drawnEntryOn();
  /** Nothing solid, liquid or unknown over the cell up to ENTRY_SKY blocks over it (the live model, else the world cache). */
  const entrySky = (x: number, y: number, z: number): boolean => {
    for (let k = y + 1; k <= Math.min(319, y + ENTRY_SKY); k++) {
      const b = world.blockAt({ x, y: k, z }) ?? world.cache?.blockAt(x, k, z);
      if (!b || entryClass(b) !== ENTRY_AIR) return false;
    }
    return true;
  };
  /** The recorded ways in to a goal (matched by where they stand again and the roof over it, never by their names). */
  const entryMatches = (goal: Vec3): ReturnType<typeof matchEntries> => matchEntries(learnedPaths.all(), { x: goal.x + 0.5, y: goal.y, z: goal.z + 0.5 }, entrySky, { before: ENTRY_BEFORE });
  /**
   * The learned entry for a flight to `goal` (a feet cell): the recorded flights that came from under open sky and stood
   * again by it, each as its line with a lead-in (learn/entry.ts entryLine) and proven from every state the hand-over
   * allows (proveEntry) on the live model with the world cache where the live model has nothing yet; of those that
   * clear, the one whose flights kept the most room. One line for the decision. Undefined: none (the setting off, no
   * recording that ends there, every proof refused): nothing changes for the flight.
   */
  const entryFor = async (goal: Vec3, label: string): Promise<EntryOffer | undefined> => {
    if (!entryOn()) return undefined;
    // (a recording that matches first; then, with its own switch, the line drawn from the world)
    return (learnedEntryOn() ? await learnedEntryFor(goal, label) : undefined) ?? (drawnEntryOn() ? await drawnEntryFor(goal, label) : undefined);
  };
  /** The proof's world of an entry: the live model, the world cache where it has nothing (counted), an unknown cell a solid. */
  const entryProofWorld = (centre: Vec3): { w: ReturnType<typeof entryWorld>; cached: () => number } => {
    let cached = 0;
    const w = entryWorld((x, y, z) => {
      const b = world.blockAt({ x, y, z });
      if (b) return entryClass(b);
      const c = world.cache?.blockAt(x, y, z);
      cached++;
      return c ? entryClass(c) : ENTRY_SOLID;
    }, centre);
    return { w, cached: () => cached };
  };
  /** An entry's offer for a flight: where the cruise comes onto its line, and the test of its proof against the live world. */
  const entryOffer = (line: EntryLine, goal: Vec3, asked: EntryAsked, cached: number): EntryOffer => {
    const centre = { x: goal.x + 0.5, y: goal.y, z: goal.z + 0.5 };
    const aim = entryAim(line, { top: (x, z) => skyTop(x, z), clearance: d.settings.get('flyClearance') });
    return {
      target: { x: aim.x, z: aim.z, top: Math.round(aim.y) - APPROACH_HEIGHT, half: 2, bearing: aim.bearing, entry: { line, goal: { x: centre.x, z: centre.z, top: goal.y, half: 2 }, ...(cached ? { unconfirmed: true } : {}) } },
      confirm: () => {
        const r = entryWorldSame(asked, entryLive);
        return { same: r.same, line: r.same === 'same' ? `${plural(asked.cells.size, 'cell')} the same` : r.same === 'changed' ? `the cell ${r.cell?.x} ${r.cell?.y} ${r.cell?.z} is not what the proof flew` : `${r.unknown} of ${plural(asked.cells.size, 'cell')} not loaded yet` };
      },
    };
  };
  /**
   * docs/dev/flight-lines.md "Where drawn lines are tried"; decisions/0082: the DRAWN entry for
   * a flight to `goal` (a feet cell under a roof) that no recording leads into: the flood from a standable cell by the goal
   * out to the open sky, the line reversed, coming down all the way, with the hand-over window and the lead-in of a
   * recorded entry, proven from every state the hand-over allows and flown by the same flier (learn/drawin.ts). One line
   * for the decision. Undefined: none (no flood to the sky, the opening lies under the goal, every proof refused): the
   * landing as without it.
   */
  const drawnEntryFor = async (goal: Vec3, label: string): Promise<EntryOffer | undefined> => {
    const t0 = Date.now();
    const centre = { x: goal.x + 0.5, y: goal.y, z: goal.z + 0.5 };
    // (a goal under open sky needs no way in)
    if (entrySky(goal.x, goal.y, goal.z)) return undefined;
    const { w, cached } = entryProofWorld(centre);
    // the line is drawn on the same view of the world (the live model, else the cache; an unknown cell a solid), through
    // another memory than the proof's: the cells a proof made on the cache is confirmed by are the proof's own
    const draw: RouteGrid = {
      solid: (x, y, z) => {
        const b = world.blockAt({ x, y, z }) ?? world.cache?.blockAt(x, y, z);
        return !b || entryClass(b) !== ENTRY_AIR;
      },
    };
    const yieldNow = (): Promise<void> => new Promise((r) => setImmediate(r));
    const cells = entryTouchdowns((x, y, z) => (w.world.solidAt(x, y, z) ? ENTRY_SOLID : w.grid.solid(x, y, z) ? ENTRY_WATER : ENTRY_AIR), goal);
    const pick = await chooseDrawnEntry(w, draw, goal, cells, Math.min(319, goal.y + ENTRY_SKY), { yieldNow, spent: () => Date.now() - t0 > ENTRY_BUDGET_MS, ground: (x, z) => skyTop(x, z), clearance: d.settings.get('flyClearance') });
    const head = `fly: drawn entry: no recorded way in to ${label}: a flood of ${pick.cells} cells under the roof from the goal, ${pick.ways} to the open sky, ${pick.lines} line${pick.lines === 1 ? '' : 's'} drawn; ${pick.tried.join('; ')}`;
    if (!pick.line || !pick.proof || !pick.cell || !pick.entry) {
      log.info(`${head} -> no drawn entry: the landing as without it (${pick.sims} simulated, ${Date.now() - t0} ms)`);
      return undefined;
    }
    const { line } = pick;
    const gate = guidePoint(line.guide, line.from).pos;
    const n = cached();
    log.info(`${head} -> in along the drawn line ${line.guide.path}: onto its line ${Math.round(Math.hypot(gate.x - centre.x, gate.z - centre.z))} blocks from the goal and ${Math.round(gate.y - centre.y)} over it at about ${guideSpeed(line.guide, line.from).toFixed(1)} a tick, ${Math.round(line.open - line.from)} blocks of open air to its roof, ${Math.round(guideLength(line.guide) - line.open)} under it to the touchdown on ${pick.cell.x === goal.x && pick.cell.y === goal.y && pick.cell.z === goal.z ? "the goal's cell" : `the cell ${pick.cell.x - goal.x} ${pick.cell.y - goal.y} ${pick.cell.z - goal.z} from the goal's (every flight of the proof stood within ${pick.proof.far.toFixed(1)} of the goal)`} (${pick.sims} simulated, ${Date.now() - t0} ms${n ? `; ${plural(n, 'cell')} from the world cache: to be confirmed on the live world before the line is committed to` : ''})`);
    return entryOffer(line, goal, w.asked, n);
  };
  const learnedEntryFor = async (goal: Vec3, label: string): Promise<EntryOffer | undefined> => {
    const t0 = Date.now();
    const found = entryMatches(goal);
    if (!found.matches.length) {
      if (found.near) log.info(`fly: learned entry: no recorded way in to ${label} (${found.flights} recorded flight${found.flights === 1 ? '' : 's'}, ${found.near} standing again within ${MATCH_NEAR} of it, none of them under a roof after open sky)`);
      return undefined;
    }
    const centre = { x: goal.x + 0.5, y: goal.y, z: goal.z + 0.5 };
    const tried: string[] = [];
    let sims = 0;
    let best: { line: EntryLine; proof: EntryProof; cell: Vec3; asked: EntryAsked; cached: number } | undefined;
    let proven = 0;
    for (const m of found.matches) {
      if (proven >= ENTRY_TAKES) break;
      if (tried.length && Date.now() - t0 > ENTRY_BUDGET_MS) {
        tried.push(`${m.guide.path}: not tried (${Date.now() - t0} ms gone)`);
        break;
      }
      // the proof's world: the live model, the world cache where it has nothing (counted: such a proof is confirmed on the
      // live world before the body commits to the line), an unknown cell a solid
      const { w, cached } = entryProofWorld(centre);
      const at = `${m.guide.path} (it stood again ${m.off.toFixed(1)} from the goal)`;
      // Round 2: the touchdown is the goal's own cell or, where the take does not fly to that, the nearest standable cell
      // within 2 blocks of it that it does fly to (learn/entry.ts chooseTouchdown: each cell the recording's own three states
      // first, then the whole proof; the cells asked through the proof's world, so the live confirmation covers them).
      // (ENTRY_TAKES is counted in takes that got a whole proof: one refused at its own states costs a few simulations.)
      const yieldNow = (): Promise<void> => new Promise((r) => setImmediate(r));
      const pick = await chooseTouchdown(w, m, goal, entryTouchdowns((x, y, z) => (w.world.solidAt(x, y, z) ? ENTRY_SOLID : w.grid.solid(x, y, z) ? ENTRY_WATER : ENTRY_AIR), goal), { yieldNow });
      sims += pick.sims;
      if (pick.proofs) proven++;
      tried.push(`${at}: ${pick.said}${pick.proof ? '' : ': refused'}`);
      if (pick.line && pick.proof && pick.cell && (!best || pick.proof.room > best.proof.room)) best = { line: pick.line, proof: pick.proof, cell: pick.cell, asked: w.asked, cached: cached() };
    }
    const head = `fly: learned entry: ${found.matches.length} recorded way${found.matches.length === 1 ? '' : 's'} in to ${label} (${found.flights} recorded flight${found.flights === 1 ? '' : 's'}, ${found.near} standing again within ${MATCH_NEAR} of it); ${tried.join('; ')}`;
    if (!best) {
      log.info(`${head} -> no learned entry: the landing as without a recording (${sims} simulated, ${Date.now() - t0} ms)`);
      return undefined;
    }
    const { line, asked, cached } = best;
    const gate = guidePoint(line.guide, line.from).pos;
    const under = guideLength(line.guide) - line.open;
    log.info(`${head} -> in along ${line.guide.path} (the most room: ${best.proof.room >= 1 ? '1 or more' : best.proof.room.toFixed(2)}): onto its line ${Math.round(Math.hypot(gate.x - centre.x, gate.z - centre.z))} blocks from the goal and ${Math.round(gate.y - centre.y)} over it at about ${guideSpeed(line.guide, line.from).toFixed(1)} a tick, ${Math.round(line.open - line.from)} blocks of open air to its roof, ${Math.round(under)} under it to the touchdown on ${best.cell.x === goal.x && best.cell.y === goal.y && best.cell.z === goal.z ? "the goal's cell" : `the cell ${best.cell.x - goal.x} ${best.cell.y - goal.y} ${best.cell.z - goal.z} from the goal's (${Math.hypot(best.cell.x - goal.x, best.cell.z - goal.z).toFixed(1)} beside it; every flight of the proof stood within ${best.proof.far.toFixed(1)} of the goal)`} (${sims} simulated, ${Date.now() - t0} ms${cached ? `; ${cached} cells from the world cache: to be confirmed on the live world before the line is committed to` : ''})`);
    return entryOffer(line, goal, asked, cached);
  };

  /**
   * docs/dev/flight.md "Terrain-safe cruise": a column's highest solid block and where it came from:
   * the live model when the chunk is loaded (subchunks not received above a solid count as unknown: the
   * cache's top, when higher, is taken; with no cache top the column is unknown: Track FR8, terrain.ts liveColumn),
   * else the world cache, else unknown. Overworld only (the Nether's bedrock roof is no terrain to fly over: its flights
   * keep the ceiling check).
   */
  const terrainColumn = (x: number, z: number): TerrainColumn => {
    if (dim() !== OVERWORLD) return { top: undefined, src: 'unknown' };
    if (typeof world.isLoaded === 'function' && !world.isLoaded(x >> 4, z >> 4)) {
      const t = world.cache?.columnTop(x, z);
      return t === undefined ? { top: undefined, src: 'unknown' } : { top: t, src: 'cache' };
    }
    return liveColumn((y) => world.blockAt({ x, y, z })?.solid, () => world.cache?.columnTop(x, z));
  };
  const terrain = new TerrainMemo(terrainColumn);
  // the memo forgets a chunk's columns when the chunk (or one of its subchunks) arrives
  (world.chunks as Partial<typeof world.chunks> | undefined)?.onColumnLoaded?.((cx, cz) => terrain.invalidateChunk(cx, cz));
  (world.chunks as Partial<typeof world.chunks> | undefined)?.onSection?.((col) => terrain.invalidateChunk(col.cx, col.cz));
  /** the crash notes: what the model believes about a cell (live, else unknown with the cache's view). */
  const describeCell = (x: number, y: number, z: number): string => {
    const b = world.blockAt({ x, y, z });
    if (b) return `live ${b.name.replace(/^minecraft:/, '')}`;
    const loaded = typeof world.isLoaded === 'function' && world.isLoaded(x >> 4, z >> 4);

    const c = world.cache?.blockAt(x, y, z);
    const top = world.cache?.columnTop(x, z);
    return `unknown (${loaded ? 'its subchunk not received' : `chunk ${x >> 4} ${z >> 4} not loaded`}; cache: ${c ? `${c.name.replace(/^minecraft:/, '')}, column top ${top ?? '?'}` : 'nothing'})`;
  };
  const controller = new FlightController({
    loop,
    queue: (n, p) => d.conn.queue(n as never, p as never),
    inventory: inv,
    hotbar: pve.hotbar,
    entities: world.entityTracker,
    health: () => world.self.health,
    elytraLeft: () => readKit(inv, memory()).elytraLeft,
    groundAt,
    skyTop,
    sneakLanding: () => d.settings.get('flySneakLand') === true,
    terrain: { query: terrain.query, tick: () => terrain.tick() },
    cachedSolid: (x, y, z) => world.cache?.blockAt(x, y, z)?.solid === true,
    describeCell,
    log,
  });
  // the ledge takeoff's step-off is a fall the flight means: the clutch never arms while a flight runs
  const falls = (mob.skills as { falls?: { intended: () => boolean } } | undefined)?.falls;
  if (falls) falls.intended = () => controller.active || corridorAirborne(task); // a corridor window in the air
  const kit = survivalKitOf(task);
  // Track FR4 (F5): no automatic eat during a takeoff or a glide (an urgent one before the takeoff, which waits for it)
  if (kit) kit.flightNow = () => (controller.active || corridorAirborne(task) || current?.phase === 'flying' ? 'air' : current?.phase === 'prepare' ? 'prepare' : undefined);
  const containers = extra.containers;
  const kitOps = new FlightKitOps({
    inventory: inv,
    armour: kit?.armour ?? { wear: () => Promise.resolve(false), worn: () => [null, null, null, null] },
    requests: kit?.requests ?? { withScreen: (fn) => fn() },
    move: (src, dst, n) => containers?.move(src, dst, n) ?? Promise.resolve({ ok: false, reason: 'no containers' }),
    ...(kit ? { swap: (a: number, c: number) => swapSlots(kit.requests, inv, a, c) } : {}),
    skills: {
      open: (p) => skills.open(p),
      closeContainer: (v) => skills.closeContainer(v),
      place: (p, o) => skills.place(p, o),
      dig: (p) => skills.dig(p),
      collect: (r, t, o) => skills.collect(r, t, o),
      take: (v, s, n, prefer) => skills.chest?.take(v, s, n, prefer) ?? Promise.resolve({ ok: false, reason: 'no containers', moved: 0 }),
    },
    blockAt: (p) => world.blockAt(p),
    position,
    waitTicks: (n) => loop.waitTicks(n),
    // Track RF49: the refill's box step waits for a bite under way and holds the automatic bite off
    bite: { busy: () => survivalKitOf(task)?.biting ?? false, hold: () => survivalKitOf(task)?.holdEat() ?? (() => undefined), waitTicks: (n) => loop.waitTicks(n) },
    memory,
    log,
  });
  const supply = new SupplyWatch();
  /** the rockets a takeoff, a hop or a route is simulated with: the loose ones, else what the refill before the takeoff gives (kit.ts rocketsForFlight). */
  const flightRockets = (k: ReturnType<typeof readKit>): number => rocketsForFlight(k, supplyOf(d.task)?.carried(ROCKET) ?? 0);
  /** nothing loose and the box needed: why its refill cannot be made where the body stands (the line), else undefined. */
  const refillRefusal = (k: ReturnType<typeof readKit>): string | undefined => {
    if (k.rockets > 0 || k.boxRockets <= 0) return undefined;
    const why = kitOps.refillCheck();
    return why ? refillEndLine({ ok: false, taken: 0, pickedUp: false, reason: why }, 0) : undefined;
  };
  /**
   * docs/dev/flight-kit.md "Rockets by need": the rockets an automatic flight of `distance` blocks wants at
   * hand: kit.ts rocketNeed of the energy model's estimate, with the climb the trip readiness counts (commands-rockets.ts).
   */
  const flightEstimate = (distance: number): number => estimateRockets(distance, Math.min(d.settings.get('flyMaxClimb'), distance / 10 + 12));
  const flightNeed = (distance: number): number => rocketNeed(flightEstimate(distance));
  /**
   * Track FR1, docs/dev/flight-kit.md "Long trips with no box": the rockets a flight of `distance` blocks is likely to
   * burn with the rockets at hand: crafted ones (a longer burn) climb further (plan.ts LONG_BURN_PER). What the first line
   * of a long flight says; the need a flight goes on (flightNeed) stays the plain rocket's, twice over.
   */
  const priceRockets = (distance: number): number => estimateRockets(distance, Math.min(d.settings.get('flyMaxClimb'), distance / 10 + 12), kitBurn() ? LONG_BURN_PER : undefined);
  /** a flight's first line with its price (`about 9 rockets of the 45 at hand and 119 of the elytra's uses`) from PRICE_SAID_FROM blocks on. */
  const priced = (line: string, distance: number, crafted = 0): string => {
    if (distance < PRICE_SAID_FROM) return line;
    const have = rocketsAtHand(readKit(inv, memory()), supplyOf(d.task)?.carried(ROCKET) ?? 0);
    // (W6: fewer at hand than the need: the rockets at hand are said by the warning's own line, underNeed)
    // (Track FR7, W14: the uses as long as the trips take, by the elytra's Unbreaking: wear.ts priceUses)
    const part = tripPriceLine(priceRockets(distance), have, priceUses(distance, readKit(inv, memory()).elytraUnbreaking ?? 0), crafted, have < flightNeed(distance));
    return line.endsWith(')') ? `${line.slice(0, -1)}; ${part})` : `${line}; ${part}`;
  };
  /** W6, Track FR2: a flight on fewer rockets at hand than its need says so in a line of its own (kit.ts rocketsUnderNeedLine); undefined when they cover it. */
  const underNeed = (distance: number): string | undefined => {
    const have = rocketsAtHand(readKit(inv, memory()), supplyOf(d.task)?.carried(ROCKET) ?? 0);
    const need = flightNeed(distance);
    return have < need ? rocketsUnderNeedLine(have, need) : undefined;
  };
  /**
   * Track FR1: rockets crafted where the bot stands from the paper and gunpowder it carries, for a flight of `distance`
   * blocks whose rockets at hand are under its need (the rockets' trip stock: RocketsController.craftFor, up to the need
   * or fireworksKeep); the rockets crafted (0: enough already, nothing to craft from, no crafter).
   */
  const craftHere = async (distance: number, alive: () => boolean): Promise<number> => {
    vaultGave = 0;
    const stock = pve.tripStocks?.find((s) => s.name === 'rockets'); // (a test's fake controller may have none)
    const need = flightNeed(distance);
    const atHand = (): number => rocketsAtHand(readKit(inv, memory()), supplyOf(d.task)?.carried(ROCKET) ?? 0);
    if (atHand() >= need) return 0;
    let made = 0;
    try {
      if (stock?.craftFor) made = await stock.craftFor(need, alive);
    } catch (e) {
      log.warn(`fly: crafting rockets for the flight: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Track EV1 (decision 0176): still short: the vault's rocket box (an ender chest standing near, or the carried one
    // with a Silk Touch pickaxe), before the walk or the turn home
    const vault = vaultControlOf(d.task);
    if (vault && alive() && atHand() < need) {
      try {
        vaultGave = await vault.rockets(need - atHand(), alive);
      } catch (e) {
        log.warn(`fly: rockets out of my ender vault: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return made + vaultGave;
  };
  /** Track EV1: of craftHere's last count, the rockets that came out of the vault (outOfRocketsLine says them apart). */
  let vaultGave = 0;
  /**
   * Track FR1: what a trip says after its flight came down out of rockets, in a line after flyEndLine's `landed (out of
   * rockets) at ...` (one line would pass the chat's limit with a long goal name): rockets `crafted` from what it carries
   * and it goes on (a flight again where they cover the rest), the rest walked when it is short, or walked saying what
   * would help.
   */
  const outOfRocketsLine = (crafted: number, rest: number): string => {
    // Track EV1: the rockets out of the vault said apart (craftHere's vaultGave)
    const v = Math.min(vaultGave, crafted);
    if (v > 0) return `fly: ${crafted > v ? `crafted ${plural(crafted - v, 'rocket')} from the paper and gunpowder I carry and ` : ''}took ${plural(v, 'rocket')} out of my ender vault; going on`;
    if (crafted > 0) return `fly: crafted ${crafted} rockets from the paper and gunpowder I carry; going on`;
    if (rest <= d.settings.get('flyMin')) return 'fly: walking the rest';
    return 'fly: walking the rest (no rockets left and nothing to craft them from: give me rockets, or paper and gunpowder)';
  };
  /** kitWhy's first half: kit.ts kitReady (an elytra that may fly, a rocket at all). */
  const elytraWhy = (k: ReturnType<typeof readKit>, boxed: number): string | undefined => {
    const ready = kitReady(k, d.settings.get('toolWearLimit'), boxed);
    return ready.ok ? undefined : ready.line.replace(/^fly: /, '');
  };
  /** kitWhy's second half: the rockets at hand against flightNeed (asked after the elytra's cover: what it says first). */
  const rocketsWhy = (k: ReturnType<typeof readKit>, boxed: number, distance: number): string | undefined => {
    const have = rocketsAtHand(k, boxed);
    const need = flightNeed(distance);
    return have < need ? rocketsShortLine(have, need, distance) : undefined;
  };
  /**
   * may the kit fly an automatic flight of `distance` blocks? Undefined when it may (an elytra that may fly, and
   * rockets at hand, loose, in the fireworks box and in the other carried boxes, that cover flightNeed), else why not.
   * `fireworksMin` is no part of it (its help: the hotbar's refill threshold, and when the owner is asked for more).
   */
  const kitWhy = (k: ReturnType<typeof readKit>, boxed: number, distance: number): string | undefined => elytraWhy(k, boxed) ?? rocketsWhy(k, boxed, distance);
  /**
   * Track FR2 (F4): a trip short of rockets whose readiness crafts them from what is carried (the rockets' trip stock
   * needs to, before the walk) says so as its reason instead of asking for rockets; the walk's re-check flies once they
   * cover the way. Undefined when the readiness has nothing to craft.
   */
  const craftsFirst = (goalBlock: Vec3): string | undefined => {
    const stock = pve.tripStocks?.find((s) => s.name === 'rockets');
    // (with nothing else holding the body they were crafted before the decision already: rocketsFirst)
    if (!processes.active || !stock?.needed(goalBlock)) return undefined;
    const have = rocketsAtHand(readKit(inv, memory()), supplyOf(d.task)?.carried(ROCKET) ?? 0);
    return `I craft rockets from the paper and gunpowder I carry first (${have > 0 ? `${have} at hand` : 'none at hand'}), then fly if they cover the way`;
  };
  /**
   * docs/dev/flight-kit.md "No silent walk": why the last automatic flight farther than flyMin was not
   * flown (autoFlyFrom's refusal), for the trip's one line (sayWalk). Logged here unless `quiet` (a walk's re-checks).
   */
  let declined: string | undefined;
  const decline = (label: string, why: string, quiet = false): undefined => {
    declined = why;
    if (!quiet) log.info(`fly: no automatic flight to ${label}: ${why}`);
    return undefined;
  };
  let walkSaid: { key: string; at: number } | undefined;
  /** the trip to `label` said why it walks on already (the out-of-rockets line): its walk's line is logged, not said (W7). */
  let restSaid: { label: string; at: number } | undefined;
  const walkLineSaid = (label: string): void => {
    restSaid = { label, at: Date.now() };
  };
  /** the last refusal a trip walked for (sayWalk, walkOut), for FlyControl.walkWhy. */
  let lastWalk: { why: string; at: number } | undefined;
  /**
   * a trip (`!goto`, `!come`, the trip home, a build's trip) whose automatic flight was refused says why, in the
   * log and once in chat: `walking to home (612 blocks), not flying: no elytra (...)`. The same line for the same goal is
   * not said again within WALK_SAY_MS (the calls one trip makes in a row); nothing when no refusal was recorded.
   */
  const sayWalk = (label: string, goal: Vec3): void => {
    const why = declined;
    declined = undefined;
    if (why) lastWalk = { why, at: Date.now() }; // a build's trip line says it
    const from = position();
    if (!why || !from) return;
    const line = `walking to ${labelWith(label, plural(Math.round(hdist(from, { x: goal.x + 0.5, z: goal.z + 0.5 })), 'block'))}, not flying: ${why}`;
    log.info(`fly: ${line}`);
    // (W7: a trip that has just said why it walks, the flight's out-of-rockets line, does not say it again)
    if (restSaid?.label === label && Date.now() - restSaid.at < WALK_SAY_MS) return;
    const key = `${label}|${why}`;
    if (walkSaid?.key === key && Date.now() - walkSaid.at < WALK_SAY_MS) return;
    walkSaid = { key, at: Date.now() };
    d.chat.say(line);
  };
  /** a trip's automatic flight: the refusal recorded afresh, and said (sayWalk) when the trip walks. */
  const tripFly = async (goalBlock: Vec3, label: string, half: number, o: AutoAsk = {}): Promise<AutoFly | undefined> => {
    declined = undefined;
    const f = await autoFly(goalBlock, label, half, o);
    if (!f) sayWalk(label, goalBlock);
    return f;
  };
  /**
   * docs/dev/flight-kit.md "A flight never outlasts its elytra": does the elytra cover a flight of `distance`
   * blocks (wear.ts tripCover: the trip's uses against what is left over the worn limit)? `hold`: the goal's ground is not
   * loaded yet. The count is the inventory model's; the trip itself asks again once the elytra is on the back (FlyProcess.prepare).
   */
  // (an Unbreaking elytra's trip is counted at its share of the uses: wear.ts useShare)
  // (`cruise`: the climb and the cruise's height over the ground, where the cruise is known (the walk's re-check,
  // a new trip in the air): the same question as the flight's preparation asks; wear.ts tripUses)
  // (the calibration: `cruise.arrive`, the height over the goal the flight reaches it at: plannedArrival)
  const coverOf = (k: ReturnType<typeof readKit>, distance: number, hold = false, cruise: { climb?: number; over?: number; arrive?: number; relief?: number } = {}) => tripCover(k.elytraLeft, elytraWornLimit(d.settings.get('toolWearLimit'), k), distance, { hold, ...cruise }, k.elytraUnbreaking ?? 0);
  /**
   * Track FR8 (Realm round 12, F2): the cruise's height over the ground round a stop or a goal and that ground's relief
   * (wear.ts stopShape over groundRound, on the terrain query the brain reads in the air): the flight's worn limit as it
   * comes in there is asked with the trip, counted as the brain counts it.
   */
  const shapeAt = (cruiseY: number, fromY: number, t: { x: number; z: number; top: number }): { over: number; relief: number } => {
    const top = (x: number, z: number): number | undefined => {
      const c = terrain.query(x, z);
      return c.src === 'unknown' ? undefined : c.top;
    };
    return stopShape(cruiseY, fromY, t.top, groundRound(top, t.x, t.z, t.top));
  };
  /** the line of a trip the elytra does not cover: logged, and said unless `quiet`, once for a goal and a count (a walk's re-checks ask every few blocks). */
  let coverSaid = '';
  let coverLogged = '';
  const noCover = (c: ReturnType<typeof coverOf>, distance: number, label: string, tail: string, quiet = false): string => {
    const line = `fly: ${tripCoverLine(c, distance)}${tail}`;
    const key = `${label}:${c.left}`;
    if (coverLogged !== key) log.info(`${line} (${label})`);
    coverLogged = key;
    if (!quiet && coverSaid !== key) {
      coverSaid = key;
      d.chat.say(line);
    }
    return line;
  };
  /** noCover's line as a trip's reason (sayWalk): without `fly: ` and its own `: not flying` (the trip's line says it). */
  const coverWhy = (line: string): string => line.replace(/^fly: /, '').replace(/: not flying(?=;|$)/, '');
  /**
   * docs/dev/flight-kit.md "An elytra on hand": before a trip is refused for its elytra, a better one to hand is put on
   * (tasks/process/elytra.ts forTrip); what the refusal adds when none covers it. `walking`: a walk runs, only looked at.
   */
  const spareFor = async (distance: number, walking: boolean, hold = false, climb?: number, over?: number, arrive?: number): Promise<string> => {
    const ec = elytraControlOf(d.task);
    // decision 0121: the refusal offers `!repair` when the renewal it would pay at an anvil covers the trip
    const shape = { ...(hold ? { hold } : {}), ...(climb !== undefined ? { climb } : {}), ...(over !== undefined ? { over } : {}), ...(arrive !== undefined ? { arrive } : {}) };
    const repair = (): string => repairHintFor(d.task, { distance, ...(Object.keys(shape).length ? { shape } : {}) });
    if (!ec) return repair();
    try {
      const r = await ec.forTrip(distance, { act: !walking, hold, ...(climb !== undefined ? { climb } : {}), ...(over !== undefined ? { over } : {}), ...(arrive !== undefined ? { arrive } : {}) });
      // (Track FR4 W4: a swap after the flight's line named the elytra worn is said, at that line's level)
      if (r.changed && !walking) d.chat.say(spareOnLine(r.before, r.after), flightLevel());
      return (r.line ?? '') + repair();
    } catch (err) {
      log.warn(`fly: the spare elytra: ${err instanceof Error ? err.message : String(err)}`);
      return '';
    }
  };
  processes.add(new FlightProcess(controller, () => current)); // (Track FR4 W2: `!status` names the trip in the air)
  let current: FlyProcess | undefined;
  /** Track FR6: the trips of this task (`!fly`, `!goto`, `!come`), each a chain of steps a stop ends between any two. */
  const tripRuns = new TripStops();
  /** a trip's step not started: the trip was stopped. */
  const STOPPED: SkillResult = { ok: false, reason: 'interrupted' };
  /** Track FR4 (W3): the target whose flight's warning said the rockets at hand (sayFlight): its FlyProcess says them no more. */
  let warnedFor: FlyTarget | undefined;
  /**
   * `adopt`: take over the flight in the air for this target (FlyProcess.adopt) instead of a takeoff; the trip before it hands over.
   * `home`: the trip home (the returnHome wrapper below): the FlyProcess runs as the home return (`home`, auto, PRIORITY.home).
   */
  // (`leg` false: no walk follows a flight that ends short (the corridor's own steps); the elytra flee has none either)
  const start = (target: FlyTarget, o: { adopt?: { cruiseY?: number }; home?: boolean; flee?: boolean; leg?: boolean } = {}): FlyProcess => {
    const leg = o.leg ?? !o.flee; // a trip walks the rest after a flight that ends short (tasks/process/fly.ts flyResult)
    if (!o.adopt) terrain.clear(); // a flight reads the columns afresh (a taken-over flight keeps what it read)

    const p = new FlyProcess(target, {
      controller,
      kitOps,
      inventory: inv,
      memory,
      settings: d.settings,
      position,
      skyTop,
      cell,
      landing: landingFor,
      cellOk,
      walkTo: (p) => skills.goto({ type: 'block', p }, {}), // to the ledge's edge cell
      prone: () => loop.state.prone === true,
      unprone: () => (skills as { unprone?: () => Promise<{ ok: boolean; dug: string[]; why?: string }> }).unprone?.() ?? Promise.resolve({ ok: false, dug: [], why: 'no digging' }),
      say: (m) => d.chat.say(m),
      health: () => (world.self.healthKnown === false ? undefined : world.self.health), // decision 0168: the takeoff's floor
      eating: () => kit?.eater.busy === true, // Track FR4 (F5): a bite under way finishes before the takeoff
      hungry: () => kit?.urgentBite() === true, // Track FR6 (F5): an urgent bite is taken before the takeoff
      landingStill: () => corridorAirborne(task),
      kitBusy: (): boolean => current !== undefined && current !== p && !current.done, // Track FR6 (F2): a newer flight wears the elytra
      restock: (item, n) => restockFromBoxes(d.task, item, n),
      elytra: (distance, hold, climb, over, arrive) => spareFor(distance, false, hold, climb, over, arrive), // the climb, the cruise's height and the arrival of the second check
      ...(routeOn() ? { route: { grid: routeGrid, plan: routePlanner } } : {}),
      ...(entryOn() ? { entry: entryFor } : {}),
      burn: openBurn,
      mobs: landMobs,
      waitTicks: (n) => loop.waitTicks(n),
      supply,
      log,
      // (an elytra flee holds the body from the ask on: over the flight on foot and the guard, under the flight in the air)
    }, { ...(o.home ? { name: 'home', kind: 'auto' as const, priority: PRIORITY.home } : o.flee ? { name: 'fleefly', kind: 'auto' as const, priority: PRIORITY.flee + 0.5, flee: true } : {}), ...(leg ? { leg } : {}) });
    if (o.adopt) {
      current?.handOver(); // replaced below without landing: the flight is this trip's now
      p.adopt(o.adopt.cruiseY);
    }
    if (warnedFor !== undefined && warnedFor === target) p.rocketsSaid = true; // (Track FR4 W3)
    warnedFor = undefined;
    current = p;
    processes.add(p);
    void p.result.finally(() => {
      if (current === p) current = undefined;
    });
    return p;
  };
  // the chain of the latest `!fly` (its flight, the corridor, the rest of the trip); a new `!fly`, `!fly stop` or the test
  // harness supersedes it: an older chain says nothing more and starts no further step (the Realm, 2026-11-09: a run's
  // leftover walk ran on into the next runs and its end lines were read as theirs)
  let flyGen = 0;
  const supersede = (): void => {
    flyGen++;
    stopCorridorTrip(task);
  };
  // (`flying`, `!fly stop`: only the trips that may fly; `!stop` and the harness: every trip)
  const stopTrips = (o: { flying?: boolean } = {}): { lines: string[]; corridor: boolean } => {
    const lines = tripRuns.stop(o);
    flyGen++;
    const corridor = stopCorridorTrip(task);
    return { lines, corridor: corridor && lines.length === 0 };
  };
  pve.tripStop = () => stopTrips().lines;
  /** Track FR6: a trip's flight; none when the trip was stopped (it ends `interrupted`, as a stopped flight does). */
  const fly = (target: FlyTarget): Promise<FlyOutcome> => {
    if (tripRuns.stopped()) return Promise.resolve({ ok: false, reason: 'interrupted', target, distance: 0, seconds: 0, notes: [] });
    tripRuns.mayFly();
    tripRuns.stage('flying');
    return start(target).result;
  };
  const control: FlyControl = {
    controller,
    kitOps,
    supply,
    current: () => current,
    start,
    supersede,
    stop: () => stopTrips(),
    state: () => ({ gliding: loop.state.gliding, rockets: readKit(inv, memory()).rocketsHotbar, phase: controller.status().phase }),
    corridor: (goal, label) => {
      const provider = corridorProviderOf(task, skills.nav.coarseLayer);
      return provider ? runCorridorTrip(corridorWiring(), provider, goal, label, tripStyle()) : undefined; // the cave style with flyCave on
    },
    fleeReady: () => fleeReady(),
    walkWhy: (since) => (lastWalk && lastWalk.at >= since ? lastWalk.why : undefined),
    flee: (why) => flee(why),
    cancelFlee: () => cancelFlee(),
    fleeing: () => fleeTrip !== undefined,
  };
  controls.set(task, control);
  // the reflex strikes under a flight while the body comes down onto its landing and through the settle
  // (with a blade in the hotbar it is in the hand for those seconds when a hostile is within reach of them: a rocket, if the
  // flight needs one after all, takes the hand back by itself: rocket.ts fire)
  let bladeOut = false;
  pve.flightStrike = () => {
    const on = mobsOn() && controller.touchingDown();
    if (!on) bladeOut = false;
    else if (!bladeOut && pve.hasBlade() && landMobsNear(world.entities.values(), pve.mobs, loop.state.pos, 8).length > 0) {
      bladeOut = true;
      pve.combat.selectWeapon();
    }
    return on;
  };

  // ---- the automatic flight: !come and !goto over flyMin ----------------------------------------
  const dim = (): number => world.self.dimension;
  /** The Nether: every known column along the line must leave the cruise height clear (unknown columns: walk). */
  const ceilingClear = (from: Vec3, target: LandingTarget): boolean => {
    const cz = cruiseHeight(from, target, skyTop, { clearance: d.settings.get('flyClearance'), margin: d.settings.get('flyMargin'), maxClimb: d.settings.get('flyMaxClimb') });
    let unknown = 0;
    const cols = columnsAlong(from, target);
    for (let i = 0; i < cols.length; i += 4) {
      const c = cols[i]!;
      let known = false;
      for (let y = Math.floor(cz.y); y <= Math.floor(cz.y) + 3; y++) {
        const b = world.blockAt({ x: c.x, y, z: c.z });
        if (b === undefined) continue;
        known = true;
        if (b.solid) return false;
      }
      if (!known) unknown++;
    }
    return unknown <= cols.length / 8;
  };
  /** the sky over the takeoff towards `target` from here (the FlyProcess checks again before it jumps). */
  const skyHere = (from: Vec3, target: LandingTarget) => {
    const cz = cruiseHeight(from, target, skyTop, { clearance: d.settings.get('flyClearance'), margin: d.settings.get('flyMargin'), maxClimb: d.settings.get('flyMaxClimb') });
    return takeoffSky(from, target, cz.y, d.settings.get('flyTakeoffRun'), cell);
  };
  /**
   * the world for the flight simulations (unknown cells are air, as in the flight's own skyQuery).
   * `strict` (a takeoff of a flight with rockets) adds the terrain columns: the simulated climb
   * keeps the terrain floor, and its climbing turn into terrain the live model does not know is a hit.
   */
  const simDeps = (strict = false): SimDeps & { cell: CellQuery } => ({
    world: loop.world ? skyQuery(loop.world) : { solidAt: (x, y, z) => cell(x, y, z) ?? false },
    groundAt,
    skyTop,
    cell,
    yieldNow: () => new Promise((r) => setImmediate(r)),
    ...(strict && dim() === OVERWORLD ? { terrain: terrain.query } : {}),
  });
  /**
   * docs/dev/flight.md "Ledge takeoff": a ledge of the start's platform to step off instead of the
   * jump, when the jump takeoff is refused (a roof over the start: an overhang, a blocked run) or the start
   * is a small platform; its takeoff simulated with the flight's options and rockets. Undefined: none (or
   * not wanted: the jump takeoff is fine).
   */
  const ledgeFor = async (from: Vec3, target: LandingTarget, sky: SkyCheck, rockets: number, quiet = false, said?: string[]): Promise<Ledge | undefined> => {
    if (!d.settings.get('flyLedgeTakeoff')) return undefined;
    const small = smallPlatform(cell, from);
    if (sky.ok && !small) return undefined;
    const cz = cruiseHeight(from, target, skyTop, { clearance: d.settings.get('flyClearance'), margin: d.settings.get('flyMargin'), maxClimb: d.settings.get('flyMaxClimb') });
    const why = sky.ok ? 'a small platform' : sky.ahead === 0 ? `a roof ${sky.above} up` : `the run blocked ${sky.ahead} ahead`;
    const r = await ledgeTakeoff(simDeps(true), from, target, simOptions(cz.y), rockets);
    if (!quiet) log.info(`fly: ledge takeoff (${why}): ${r.line}`);
    if (!r.ledge) said?.push(r.line); // why a floor's ledge takeoff failed, for the floor search's line
    return r.ledge;
  };
  /**
   * The vertical takeoff (glide.ts verticalTakeoff): straight up the open column over the bot, then the climb
   * from above the trees or walls around it. Tried when the jump takeoff is refused on every heading, and when
   * the sky check refused for the 3 x 3 or the run (not for a roof right over the head).
   */
  const verticalFor = async (from: Vec3, target: LandingTarget, rockets: number, quiet = false): Promise<{ vertical: number; takeoffYaw: number } | undefined> => {
    if (!d.settings.get('flyVerticalTakeoff')) return undefined;
    const cz = cruiseHeight(from, target, skyTop, { clearance: d.settings.get('flyClearance'), margin: d.settings.get('flyMargin'), maxClimb: d.settings.get('flyMaxClimb') });
    const r = await verticalTakeoff(simDeps(true), from, target, simOptions(cz.y), rockets, d.settings.get('flyTakeoffRun'));
    if (!quiet) log.info(`fly: vertical takeoff: ${r.line}`);
    return r.top !== undefined && r.yaw !== undefined ? { vertical: r.top, takeoffYaw: r.yaw } : undefined;
  };
  /**
   * docs/dev/flight-routes.md "Route landings and takeoffs": the route takeoff (route/takeoff.ts): the air around
   * the start flooded for the nearest cells under open sky, a plan from standing to one of them searched in the
   * worker; the last step of the chain before the walk-out legs (out of a hole, a low room, a stack's inner
   * platform when no ledge is clear). Undefined: no exit, or no plan (the line says).
   * docs/dev/flight-caves.md "Cave exit": a plan is taken only with its proof: the whole takeoff simulated as the jump
   * and the vertical takeoff are (glide.ts routeTakeoff: the tracker out to the exit, then the climb that keeps the exit's
   * line and turns to the goal as the path clears, at the nominal burn and its extremes), the proven one with the least time to the goal; with `flyCave`
   * and `flyCaveExit` on and no exit's climb clearing, the ways out under the roof to the real sky (route/takeoff.ts waysOut).
   * docs/dev/flight-cave-learning.md "Flying out along a learned line": with `flyCave` and `flyLearned` on, a recorded flight that left the ground
   * where the bot stands is tried before all of that, flown along its own line and proven the same way.
   */
  const routeTakeoffFor = async (from: Vec3, target: LandingTarget, rockets: number, quiet = false): Promise<{ routeTakeoff: TakeoffRoute; takeoffYaw: number } | undefined> => {
    if (!routeOn()) return undefined;
    const cz = cruiseHeight(from, target, skyTop, { clearance: d.settings.get('flyClearance'), margin: d.settings.get('flyMargin'), maxClimb: d.settings.get('flyMaxClimb') });
    // the proof's world is the flight's own view: the live model, and the world cache's solids where the live model has nothing
    // (the flight's obstacle check sees those too: controller.ts cachedSolid). With the live model alone the simulated climb
    // flew into a hill only the cache knew, 100 blocks past the cave's mouth, and the proof refused it as terrain not loaded
    const base = simDeps(true);
    const raw: { solidAt(x: number, y: number, z: number): boolean | undefined } | undefined = loop.world;
    const deps = raw ? { ...base, world: { ...base.world, solidAt: (x: number, y: number, z: number) => raw.solidAt(x, y, z) ?? world.cache?.blockAt(x, y, z)?.solid === true } } : base;
    const goalYaw = yawTo(from, target);
    let sims = 0;
    const t0 = Date.now();
    const prove = async (route: TakeoffRoute) => {
      const r = await routeTakeoff(deps, from, target, simOptions(cz.y), rockets, { route: { grid: routeGrid, plan: routePlanner }, takeoff: routeTakeoffOptions(route, true) }, { planTicks: route.ticks });
      sims += r.sims;
      return r;
    };
    // docs/dev/flight-lines.md "The drawn way out": with no recording that proves clear, a way out DRAWN from the flood under the
    // roof to the open sky, proven and flown as a recorded line is (learn/draw.ts). Powered flight underground with no
    // recording at all: only with flyCave on, and with its own switch, flyCaveExit, default off. It takes the place of the
    // searched ways out that switch asked for before (waypoints for the route tracker, which their own proof
    // refused in the owner's cave every time); route/takeoff.ts still has them (`far`), nothing in the bot asks
    const top = Math.min(319, Math.ceil(cz.y));
    // (as far as EXIT_RADIUS: the deep cave's way out is 413 blocks of line and the flood stopped at 128.
    // The grid is the live model's, so the flood's reach is what the server has sent)
    const drawn = String(d.settings.get('flyCave')) === 'on' && d.settings.get('flyCaveExit') ? { top, radius: EXIT_RADIUS, max: EXIT_FLOOD_MAX } : undefined;
    // docs/dev/flight-cave-learning.md "Flying out along a learned line": the recorded flights that left the ground where the bot stands and came out
    // under open sky (the paths of `!learn`, matched by where they begin, never by their names) are tried first, each with
    // the same proof. Powered flight under a roof as well: only with flyCave on, and with its own switch (default off)
    let learned: ReturnType<typeof matchExits> | undefined;
    if (String(d.settings.get('flyCave')) === 'on' && d.settings.get('flyLearned')) {
      const sky = (x: number, y: number, z: number): boolean => {
        for (let k = y + 1; k <= top; k++) if (routeGrid.solid(x, k, z)) return false;
        return true;
      };
      learned = matchExits(learnedPaths.all(), from, sky);
    }
    const burn = kitBurn();
    const r = await planTakeoffRoute(routeGrid, from, target, { rockets: Math.min(4, Math.max(1, rockets)), prove, ...(drawn ? { drawn } : {}), ...(learned?.matches.length ? { learned: { matches: learned.matches } } : {}), ...(burn ? { burn } : {}), ...(openBurn() ? { kit: openBurn()! } : {}) }, routePlanner);
    const g = r.route?.guide;
    if (!quiet) log.info(`fly: route takeoff: ${burn ? `rockets that burn ${burnSaid(burn)} ticks; ` : ''}${learned ? `${learned.matches.length} learned way${learned.matches.length === 1 ? '' : 's'} out from here (${learned.flights} recorded flight${learned.flights === 1 ? '' : 's'}, ${learned.near} leaving the ground within ${MATCH_NEAR}), ` : ''}${r.drawn ? `${r.drawn.lines} drawn way${r.drawn.lines === 1 ? '' : 's'} out (a flood of ${r.drawn.cells} cells under the roof, ${r.drawn.ways} to the open sky, drawn in ${Math.round(r.drawn.ms)} ms), ` : ''}${r.exits} exit${r.exits === 1 ? '' : 's'} under open sky${r.ways !== undefined ? `, ${r.ways} way${r.ways === 1 ? '' : 's'} out under the roof` : ''}; ${r.tried.length ? r.tried.join('; ') : 'none tried'}${r.route ? ` -> out ${g ? `along ${guideSaid(g.line)} ` : ''}to ${r.route.exit.x} ${r.route.exit.y} ${r.route.exit.z}, then the climb curving to heading ${Math.round(goalYaw)}` : ' -> no route takeoff'} (${sims} simulated, ${Date.now() - t0} ms)`);
    return r.route ? { routeTakeoff: r.route, takeoffYaw: r.route.yaw } : undefined;
  };
  /** powered flight between two places under one roof along a drawn line: with `flyCave` on and its own switch (default off), and the route planner's grid at hand. */
  const hopOn = (): boolean => String(d.settings.get('flyCave')) === 'on' && d.settings.get('flyCaveHop') === true && routeOn();
  /**
   * docs/dev/flight-lines.md "Where drawn lines are tried"; decisions/0082: the HOP for a trip
   * from under a roof to a goal under a roof: the flood by cost from the body's cell to a standable cell by the goal, the
   * line drawn on it (learn/hop.ts), and the whole flight proven from standing to standing at every burn, the mixes and a
   * first rocket that fires nothing (glide.ts routeHop). The flight's target carries the line as its entry and the hop as
   * its route takeoff: the follower flies it, the entry's flier lands it, and there is no climb and no cruise. One line
   * for the decision. Undefined: the start or the goal under open sky, no way, too short a line, nothing proven.
   */
  /** the two layers of the bot's world for a flight under a roof (learn/under.ts): the live model, and the world cache behind it. */
  const underWorld: UnderWorld = {
    live: (x, y, z) => {
      const b = world.blockAt({ x, y, z });
      return b ? entryClass(b) : undefined;
    },
    cached: (x, y, z) => {
      const b = world.cache?.blockAt(x, y, z);
      return b ? entryClass(b) : undefined;
    },
  };
  /** The simulation's world for a line under a roof: the live model alone, an unknown cell a solid (nothing is proven into cells never seen live). */
  const liveSim = (): SimDeps => {
    const base = simDeps(true);
    const raw: { solidAt(x: number, y: number, z: number): boolean | undefined } | undefined = loop.world;
    return raw ? { ...base, world: { ...base.world, solidAt: (x: number, y: number, z: number) => raw.solidAt(x, y, z) ?? true } } : base;
  };
  /** A hop's flight target: its line as the entry, the hop as the route takeoff; a piece is labelled as one and its goal is its own cell. */
  const hopOffer = (pick: UnderPick, goal: Vec3, label: string, half: number): { target: FlyTarget; line: string; piece?: boolean } | undefined => {
    const h = pick.hop;
    if (!h) return undefined;
    const t = hopTarget(h.drawn, h.cell);
    const target: FlyTarget = { ...t, half: h.piece ? 2 : half, label: h.piece ? `${label} (a piece of the way)` : label, goal: h.piece ? { x: h.cell.x, y: h.cell.y, z: h.cell.z } : goal, routeTakeoff: h.route, takeoffYaw: h.drawn.guide.yaw };
    return { target, line: `flying ${plural(h.length, 'block')} under the roof ${h.piece ? `towards ${label}, a piece of the way` : `to ${label}`} along a drawn line (walking would be ${walkTimeSaid(h.length)})`, ...(h.piece ? { piece: true } : {}) };
  };
  const underOptions = (from: Vec3, goalY: number, rockets: number) => {
    const burn = kitBurn();
    // (and how late this connection's rockets are seen: the proof flies the line with a burn's end that late)
    return { rockets, ...(burn ? { burn } : {}), margin: d.settings.get('flyMargin'), top: Math.min(319, Math.max(Math.floor(from.y), goalY) + ENTRY_SKY), plan: routePlanner, ...(HOP_WALK.late ? { late: controller.lag.late } : {}) };
  };
  const hopFor = async (from: Vec3, goal: Vec3, label: string, half: number, rockets: number, quiet = false): Promise<{ target: FlyTarget; line: string; piece?: boolean } | undefined> => {
    const fc = { x: Math.floor(from.x), y: Math.floor(from.y + 1e-6), z: Math.floor(from.z) };
    if (entrySky(fc.x, fc.y, fc.z) || entrySky(goal.x, goal.y, goal.z)) return undefined;
    // (the decision is learn/under.ts pickHop, the probes' too: the whole way when it lies in the live
    // model, else a piece of the way the cache knows, ending standing short of where the live model ends)
    const burn = kitBurn();
    const pick = await pickHop(underWorld, liveSim(), from, goal, label, underOptions(from, goal.y, rockets));
    if (!quiet) log.info(burn ? pick.said.replace('under the roof:', `under the roof (rockets that burn ${burnSaid(burn)} ticks):`) : pick.said);
    return hopOffer(pick, goal, label, half);
  };
  /**
   * a piece of the way OUT from under a roof, when the route takeoff found none in the live model: a
   * hop along the way the cache knows to the open sky, as far as the live model goes (learn/under.ts pickExitPiece). The
   * trip asks again where it stands. With `flyCave` and `flyCaveExit` on, as the drawn way out itself.
   */
  const exitPieceFor = async (from: Vec3, label: string, half: number, rockets: number, quiet = false): Promise<{ target: FlyTarget; line: string; piece?: boolean } | undefined> => {
    if (String(d.settings.get('flyCave')) !== 'on' || !d.settings.get('flyCaveExit') || !routeOn()) return undefined;
    const fc = { x: Math.floor(from.x), y: Math.floor(from.y + 1e-6), z: Math.floor(from.z) };
    if (entrySky(fc.x, fc.y, fc.z)) return undefined;
    const pick = await pickExitPiece(underWorld, liveSim(), from, underOptions(from, fc.y, rockets));
    if (!quiet) log.info(pick.said);
    return hopOffer(pick, { x: fc.x, y: fc.y, z: fc.z }, label, half);
  };
  /** a body that has just arrived (a teleport, a respawn, a reconnect) has no chunks round it: a decision under a roof waits for them, this many chunks each way, at most this long. */
  // (the chunks missing when it was asked: 0, nothing waited for)
  const liveRound = async (from: Vec3): Promise<number> => {
    if (typeof world.isLoaded !== 'function') return 0;
    const cx = Math.floor(from.x) >> 4;
    const cz = Math.floor(from.z) >> 4;
    const missing = (): number => {
      let n = 0;
      for (let dx = -LIVE_WAIT_CHUNKS; dx <= LIVE_WAIT_CHUNKS; dx++) for (let dz = -LIVE_WAIT_CHUNKS; dz <= LIVE_WAIT_CHUNKS; dz++) if (!world.isLoaded(cx + dx, cz + dz)) n++;
      return n;
    };
    const m0 = missing();
    if (!m0) return 0;
    const t0 = Date.now();
    while (missing() > 0 && Date.now() - t0 < LIVE_WAIT_MS) await loop.waitTicks(5);
    log.info(`fly: the live model round the body was not loaded (${m0} of ${(2 * LIVE_WAIT_CHUNKS + 1) ** 2} chunks missing): waited ${Date.now() - t0} ms for it (${missing()} still missing)`);
    return m0;
  };
  /**
   * how this flight takes off: a ledge (ledgeFor), else the jump along the first heading whose
   * simulated climb meets no solid (the sky check's first, then 30 degrees apart: the Realm's takeoff into a
   * tree canopy, 2026-10-31), else straight up the open column over the bot (verticalFor), else a
   * route out through the planner (routeTakeoffFor), else refused with the line (walk out, or a takeoff site).
   */
  // (Track FR6, F3: `cause`, why every climb was refused: terrain not loaded yet and too few rockets are said as they are)
  const takeoffFor = async (from: Vec3, target: LandingTarget, sky: SkyCheck, rockets: number, quiet = false, o: { route?: boolean; said?: string[] } = {}): Promise<{ ledge?: Ledge; takeoffYaw?: number; vertical?: number; routeTakeoff?: TakeoffRoute } | { refuse: string; cause?: TakeoffCause }> => {
    // (`route` false: no route takeoff (the floor search's takeoffs, kept within its budget; the takeoff on arrival
    // there is the whole chain again); `said`: why the ledge takeoff failed, for the floor search's words)
    const routeFor = (): ReturnType<typeof routeTakeoffFor> => (o.route === false ? Promise.resolve(undefined) : routeTakeoffFor(from, target, rockets, quiet));
    // no takeoff of any family from water (the loop's flags count for the body's own cell)
    const here = loop.state.pos;
    const self = Math.abs(here.x - from.x) < 0.5 && Math.abs(here.y - from.y) < 0.5 && Math.abs(here.z - from.z) < 0.5;
    // (a loop without a world, the unit tests' fakes: the flags alone)
    const lw: Parameters<typeof takeoffWet>[0] | undefined = loop.world;
    const wq = lw ?? { solidAt: () => false };
    const wet = takeoffWet(wq, self ? { pos: from, inWater: loop.state.inWater, inLava: loop.state.inLava } : { pos: from });
    if (wet) {
      if (!quiet) log.info(`fly: no takeoff at ${from.x.toFixed(1)} ${from.y.toFixed(1)} ${from.z.toFixed(1)}: ${wet.replace(/^fly: /, '')}`);
      return { refuse: wet };
    }
    const ledge = await ledgeFor(from, target, sky, rockets, quiet, o.said);
    if (ledge) return { ledge };
    if (!sky.ok) {
      // the 3 x 3 or the run blocked leaves the column over the head (a roof right over it: verticalFor says so at once)
      return (await verticalFor(from, target, rockets, quiet)) ?? (await routeFor()) ?? { refuse: sky.line };
    }
    const cz = cruiseHeight(from, target, skyTop, { clearance: d.settings.get('flyClearance'), margin: d.settings.get('flyMargin'), maxClimb: d.settings.get('flyMaxClimb') });
    const yaws = [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180].map((o) => sky.yaw + o);
    // any heading (the climbing turn back towards the goal is part of the simulation, its corridor checked with unknown-is-not-air)
    let r = await jumpTakeoff(simDeps(true), from, target, simOptions(cz.y), rockets, yaws);
    if (r.yaw !== undefined && r.yaw === sky.yaw) return { takeoffYaw: r.yaw };
    if (!quiet) log.info(`fly: the simulated climb: ${r.line}`);
    // Track FR6 (F3): unloaded terrain is no wall: the climb into it is asked again once the chunks round the body came
    // (a body that has just arrived has none; at most LIVE_WAIT_MS)
    if (r.yaw === undefined && takeoffCause(r.tally) === 'unloaded' && (await liveRound(from)) > 0) {
      r = await jumpTakeoff(simDeps(true), from, target, simOptions(cz.y), rockets, yaws);
      if (!quiet) log.info(`fly: the simulated climb again, with the chunks round the body: ${r.line}`);
    }
    if (r.yaw !== undefined) return { takeoffYaw: r.yaw };
    const v = await verticalFor(from, target, rockets, quiet);
    if (v) return v;
    const rt = await routeFor();
    if (rt) return rt;
    // (the cause said as it is: walking out a few blocks changes neither, walkOut walks watched instead)
    const cause = takeoffCause(r.tally);
    if (cause === 'unloaded' || cause === 'rockets') return { refuse: takeoffCauseLine(cause, r.tally, rockets), cause };
    return { refuse: 'fly: no clear climb from here (the simulated climb meets a solid on every heading: trees, a wall, none straight up and no route out); walk outside first', cause: 'solid' };
  };
  /** a takeoff site to walk to (sites.ts): the cell, the walk there (blocks of the probed path), the flight from there and its takeoff. */
  interface TakeoffSite {
    x: number;
    feet: number;
    z: number;
    walk: number;
    flyDist: number;
    takeoff: { ledge?: Ledge; takeoffYaw?: number };
    /** a floor the walk reaches (floors.ts), not an open-sky cell: its cells and edge cells. */
    floor?: { cells: number; edges: number };
  }
  // (`hop_ask`: a walk's re-check under a roof: a hop may be flown from about here; the walk stops and the hop is decided standing)
  // (`own`, Track FR2: the answer of a decision asked with `!fly`'s own rocket rule, AutoAsk.own: the trip's later questions ask with it too)
  // (`part`, Track FR5: a flight to a stop on the way, the blocks of the trip the elytra covers: the rest is walked)
  // (`cause`, Track FR6: why the takeoff here was refused, takeoffFor; undefined: a closed sky)
  // (`mend`, Track XP2: mending the elytra first at a source near the start, then the flight asked again: its one line, the mend priced, the plan)
  type AutoFly = ({ kind: 'fly'; target: FlyTarget; line: string; said?: string | undefined; piece?: boolean; warn?: string; part?: number } | { kind: 'site'; site: TakeoffSite; line: string } | { kind: 'walk_out'; roof: string; cause?: TakeoffCause } | { kind: 'hop_ask'; why: string } | { kind: 'mend'; line: string; mend: TripMend; plan: TripPlan }) & { own?: boolean };
  /**
   * what an automatic flight is asked with. `own` (Track FR2): `!fly`'s own rocket rule, a flight on any rocket at hand (it
   * warns when they are under the need, rocketsUnderNeedLine) instead of the automatic rule's need (rocketsWhy): a `!fly`
   * from under a roof handed over to the automatic flight, which refused on the need and walked the whole way unsaid.
   */
  interface AutoAsk {
    site?: boolean;
    quiet?: boolean;
    walking?: boolean;
    auto?: boolean;
    own?: boolean;
    /** Track FR5: the decision for a stop on the way of a trip the elytra does not cover whole (coverShort): no part of a part, no hop. */
    part?: boolean;
    /**
     * Track XP2: the trip may mend the elytra first (coverShort weighs it): a trip's first question (`!fly`, `!goto` and any
     * pve.walk), not a walk's re-check, a step after the mend or the trip home (it may be in danger after a respawn).
     */
    mend?: boolean;
  }
  /** the options of a trip's later question after an answer `f` (its `own` rule carried on). */
  const askOf = (f: { own?: boolean } | undefined, o: AutoAsk = {}): AutoAsk => (f?.own ? { ...o, own: true } : o);
  /**
   * learn/standing.ts: a decision made with the body held and at rest: the hold is a process of the trip's own
   * rank that stands (tasks/process/stand.ts), the decision is asked from where the body stands then, an answer whose
   * line begins more than DRAWN_START_OFF from the body when it comes is asked for once more, and a second stale answer
   * is given up with a line. `auto`: a trip the bot makes by itself (the home return). Without a process manager that
   * can hold (the unit tests' fakes), or with the switch off: asked from where the body is, as before.
   */
  const standing = async <T>(what: string, auto: boolean, decide: (from: Vec3) => Promise<T | undefined>, startOf: (answer: T) => Vec3 | undefined): Promise<T | undefined> => {
    const from = position();
    if (!from) return undefined;
    if (!HOP_WALK.stand || typeof (processes as { add?: unknown }).add !== 'function') return decide(from);
    // (who took the body from the stand, for the lines: the process control went to)
    let took: string | undefined;
    const off = typeof (processes as { onControl?: unknown }).onControl === 'function' ? processes.onControl((e) => {
      if (e.to && e.to !== 'stand') took = e.to;
    }) : undefined;
    const deps: StandingDeps = {
      hold: () => processes.add(new StandProcess({ label: `deciding ${what}`, still: () => loop.setCommand({ forward: 0, strafe: 0, jump: false, sneak: false, sprint: false }), auto })),
      position,
      still: () => loop.state.onGround && Math.hypot(loop.state.vel.x, loop.state.vel.z) < 0.003 && Math.abs(loop.state.vel.y) < 0.1,
      waitTicks: (n) => loop.waitTicks(n),
      log: (m) => log.info(m),
      holder: () => (processes.active && processes.active.name !== 'stand' ? processes.active.name : took),
    };
    try {
      return (await decideStanding(deps, what, DRAWN_START_OFF, decide, startOf)).answer;
    } finally {
      off?.();
    }
  };
  /** where an automatic flight's answer was proven from: the first point of its drawn line (a hop, a piece, a drawn way out); any other answer holds from anywhere near. */
  const provenFrom = (f: AutoFly): Vec3 | undefined => {
    const line = f.kind === 'fly' ? f.target.routeTakeoff?.guide?.line : undefined;
    return line?.drawn ? line.points[0] : undefined;
  };
  /** the refused takeoffs of this task (sites.ts RecheckState: no new try near one for a while). */
  const refusedTakeoffs: { x: number; z: number; at: number }[] = [];
  /**
   * docs/dev/flight.md "Takeoff sites": the takeoff from here is refused: the open-sky cells within
   * flySiteSearch blocks in any direction (sites.ts siteCandidates, cheapest walk + flight first), the takeoff
   * simulated from each (any heading, the climbing turn's corridor with unknown-is-not-air), the walk probed
   * to those that clear; the first whose walk + flight beats walking the whole way by flyPreferRatio wins.
   * Bounded: SITE_SIMS simulations, SITE_PROBES probes, SITE_BUDGET_MS. Undefined site: none (the line says why).
   */
  const takeoffSite = async (from: Vec3, goalTarget: FlyTarget, rockets: number): Promise<{ site?: TakeoffSite; line: string }> => {
    const radius = d.settings.get('flySiteSearch');
    const nav = probeNavOf(pve.mover);
    if (radius <= 0) return { line: 'the site search is off (flySiteSearch 0)' };
    if (!nav) return { line: 'no probe planner' };
    const t0 = Date.now();
    const memo = new RecheckState(refusedTakeoffs);
    // a cell standing on a thin roof or a canopy (air two and three under its top block) is no ground to walk to
    const ground = (x: number, z: number): number | undefined => {
      const f = landable(x, z);
      if (f === undefined || (cell(x, f - 2, z) === false && cell(x, f - 3, z) === false)) return undefined;
      return f;
    };
    const cands = siteCandidates(from, goalTarget, radius, ground, (x, z) => memo.nearRefused({ x: x + 0.5, z: z + 0.5 }, t0) && hdist(from, { x: x + 0.5, z: z + 0.5 }) < 8);
    // a cell beside one whose walk was not found is not probed again (the same pocket)
    const noPath: { x: number; z: number }[] = [];
    const total = hdist(from, goalTarget);
    const ratio = d.settings.get('flyPreferRatio');
    const notes: string[] = [];
    let sims = 0;
    let probes = 0;
    for (const c of cands) {
      if (sims >= SITE_SIMS || probes >= SITE_PROBES || Date.now() - t0 > SITE_BUDGET_MS) break;
      if (!preferSite(total, c.dist, c.flyDist, ratio)) continue;
      if (noPath.some((p) => Math.abs(p.x - c.x) <= 6 && Math.abs(p.z - c.z) <= 6)) continue;
      const at = { x: c.x + 0.5, y: c.feet, z: c.z + 0.5 };
      const name = `${c.x} ${c.feet} ${c.z}`;
      sims++;
      const tk = await takeoffFor(at, goalTarget, skyHere(at, goalTarget), rockets, true);
      if ('refuse' in tk) {
        notes.push(`${name}: no takeoff`);
        continue;
      }
      probes++;
      const r = await probePath(nav, { type: 'near', p: { x: at.x, y: c.feet, z: at.z }, r: 0.5 }, from, { nodes: LAND_PROBE_NODES, ms: LAND_PROBE_MS, noLongFalls: true });
      if (r?.status !== 'found') {
        noPath.push({ x: c.x, z: c.z });
        notes.push(`${name}: no path (${r ? r.status : 'nostart'})`);

        continue;
      }
      const walk = pathBlocks(r.path);
      if (!preferSite(total, walk, c.flyDist, ratio)) {
        notes.push(`${name}: a ${Math.round(walk)}-block walk, not worth it`);
        continue;
      }
      const site: TakeoffSite = { x: c.x, feet: c.feet, z: c.z, walk, flyDist: c.flyDist, takeoff: tk };
      return { site, line: `${plural(cands.length, 'open-sky cell')} within ${radius}, ${plural(sims, 'takeoff')} simulated, ${plural(probes, 'walk')} probed in ${Date.now() - t0} ms: ${name} (${Math.round(walk)} blocks walk, ${tk.ledge ? `a ledge heading ${Math.round(tk.ledge.yaw)}` : `heading ${Math.round(tk.takeoffYaw ?? 0)}`})${notes.length ? `; ${notes.join(', ')}` : ''}` };
    }
    return { line: `${plural(cands.length, 'open-sky cell')} within ${radius}, ${plural(sims, 'takeoff')} simulated, ${plural(probes, 'walk')} probed in ${Date.now() - t0} ms: none worth it${notes.length ? ` (${notes.join(', ')})` : ''}` };
  };
  /**
   * docs/dev/flight.md "Takeoff from a floor the walk reaches": the trip's last try, once the walk out has found no
   * way and no glide down was found either: a floor the walk reaches (up a ladder, through a hatch, a door, a stair) with a
   * ledge whose takeoff clears (floors.ts searchFloors, its own bounds). None: `said` says why, for the owner.
   */
  const floorSite = async (from: Vec3, goalTarget: FlyTarget, rockets: number): Promise<{ site?: TakeoffSite; line: string; said?: string }> => {
    const nav = probeNavOf(pve.mover);
    if (!nav) return { line: 'no probe planner', said: 'no probe planner' };
    const total = hdist(from, goalTarget);
    const ratio = d.settings.get('flyPreferRatio');
    const fl = await searchFloors<TakeoffSite['takeoff']>(
      {
        q: cell,
        probe: (goal, at, b) => probePath(nav, goal, at, { ...b, noLongFalls: true, body: true }),
        takeoff: async (at) => {
          const said: string[] = [];
          const tk = await takeoffFor(at, goalTarget, skyHere(at, goalTarget), rockets, true, { route: false, said });
          if ('refuse' in tk) return { ok: false, why: `${tk.refuse.replace(/^fly: /, '').replace(/; walk outside first$/, '')}${said.length ? `; ${said.join('; ')}` : ''}` };
          return { ok: true, takeoff: tk, how: tk.ledge ? `a ledge heading ${Math.round(tk.ledge.yaw)}` : tk.vertical !== undefined ? `straight up ${tk.vertical}, then heading ${Math.round(tk.takeoffYaw ?? 0)}` : `the jump heading ${Math.round(tk.takeoffYaw ?? 0)}` };
        },
        worth: (walk, at) => preferSite(total, walk, hdist(at, goalTarget), ratio),
        now: () => Date.now(),
        yieldNow: () => new Promise((r) => setImmediate(r)),
      },
      from,
    );
    if (fl.site) {
      const f = fl.site;
      const tk = f.takeoff;
      const site: TakeoffSite = { x: f.x, feet: f.feet, z: f.z, walk: f.walk, flyDist: hdist({ x: f.x + 0.5, z: f.z + 0.5 }, goalTarget), takeoff: tk, floor: { cells: f.cells, edges: f.edges } };
      return { site, line: fl.line };
    }
    return { line: fl.line, said: fl.said ?? fl.line };
  };
  /**
   * the flight's target for a goal (the landing plan: the goal itself, a confirmed cell, the
   * nearest dry ground, or the goal held high while its ground is not loaded) and the reply line.
   */
  const planFlight = async (from: Vec3, goalBlock: Vec3, label: string, half: number, exact: boolean, hint?: LandingHint): Promise<{ target: FlyTarget; line: string; said: string | undefined; walk: number }> => {
    const plan = await landingFor(goalBlock, label, exact ? half : undefined, hint);
    const target = targetFromPlan(plan, { label, goal: goalBlock, half, ...(exact ? { exact: half } : {}), ...(hint ?? {}) });
    const distance = hdist(from, { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 });
    const walk = plan.kind === 'cell' || plan.kind === 'fallback' ? plan.walk : 0;
    const line = walk > 0 ? `flying ${Math.round(hdist(from, target))} blocks to ${Math.round(walk)} blocks from ${label}, then walking` : `flying (${Math.round(distance)} blocks; walking would be ${walkTimeSaid(distance)})`;
    return { target, line, said: plan.kind === 'fallback' ? landingLine(target, walk) : undefined, walk };
  };
  /**
   * docs/dev/flight.md "Fly, then walk: only for the walk it saves" (decision 0076, addenda 2 and 3): a flight whose
   * landing is `walk` blocks from the goal against the walk the whole way from `from` (landprice.ts flyThenWalkDecide).
   * The flight is priced with the way down from its climb's top where it is flown in over the landing's rim (flightPrice:
   * the cruise, or the first rocket's whole rise with the rockets at hand) and refused when its takeoff heads away from the landing (`tk`: the jump's heading);
   * the walk is the straight line's lower bound first (a far trip is proven without a probe), else probed with a budget
   * for a whole short trip (WALK_ALL_PROBE_*), priced by its path; a probe that confirmed nothing (cut by its budget, or
   * no walk within its own rules: Track FR3) leaves the walk at its lower bound.
   */
  /** Track FR3: seconds the body's Slow Falling still lasts (0: none; Infinity: no end known): a flight's way down under it is slow. */
  const slowFallS = (): number => {
    const fx = (loop as { effects?: { ticksLeft(id: number, tick: bigint): number } }).effects;
    const tick = loop.state.tick;
    return fx && typeof tick === 'bigint' ? fx.ticksLeft(EFFECT.slowFalling, tick + 1n) / 20 : 0;
  };
  const flyThenWalk = async (from: Vec3, goalBlock: Vec3, target: FlyTarget, walk: number, tk: { ledge?: Ledge; takeoffYaw?: number; vertical?: number; routeTakeoff?: TakeoffRoute }): Promise<FlyThenWalkAnswer> => {
    const landWalkS = walk < 0.5 ? 0 : (target.walkS ?? walkSeconds({ blocks: walk, known: false })); // (a landing on the goal: none)
    const straight = hdist(from, { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 });
    const pc = plannedCruise(from, target, skyTop, d.settings);
    // (with flyWayDown on, a landing with something standing round it is flown in over that and straight down: the brain's rule, plan.ts landingRim)
    const rim = d.settings.get('flyWayDown') === true ? landingRim(target, (x, z) => skyTop(x, z)).rim : undefined;
    const slowS = slowFallS();
    const flight = { distance: hdist(from, target), fromY: from.y, floorY: target.top, cruiseY: pc.cruiseY, gain: wholeGain(kitBurn() ?? BURN_PLAIN), ...(tk.vertical !== undefined ? { vertical: tk.vertical } : {}), ...(rim !== undefined ? { rim } : {}), ...(slowS > 0 ? { slowS } : {}) };
    // (a jump's heading only: a ledge steps off where it stands, a vertical takeoff and a route turn at height or out of the way)
    const jump = tk.ledge === undefined && tk.vertical === undefined && tk.routeTakeoff === undefined && tk.takeoffYaw !== undefined;
    const nav = probeNavOf(pve.mover);
    return flyThenWalkDecide({
      straight,
      flight,
      landWalkS,
      ...(jump ? { turn: takeoffTurn(tk.takeoffYaw!, from, target) } : {}),
      probe: async () => (nav ? landingProbe(nav, goalBlock, { budget: { nodes: WALK_ALL_PROBE_NODES, ms: WALK_ALL_PROBE_MS }, surface: LAND_PROBE_SURFACE })(from) : undefined),
    });
  };
  /**
   * Fly instead of walking? `fly`: the landing target (the goal when it is landable, else the nearest
   * landable cell within flyLandSearch: fly-then-walk) and the reply line; `walk_out`: the
   * flight would be worth it but the sky over the start is closed: walk towards the goal and try the
   * takeoff again every flyRetryBlocks; undefined: walk.
   */
  const autoFly = async (goalBlock: Vec3, label: string, half: number, o: AutoAsk = {}): Promise<AutoFly | undefined> => {
    const r = await autoFly0(goalBlock, label, half, o);
    if (!r || !o.own) return r;
    // (a flight on `!fly`'s own rule on fewer rockets than its need says so with its line: sayFlight)
    const at = position();
    // (Track FR5: a flight to a stop on the way needs the rockets of its part)
    const warn = r.kind === 'fly' && at ? underNeed(r.part ?? hdist(at, { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 })) : undefined;
    return { ...r, own: true, ...(warn ? { warn } : {}) };
  };
  const autoFly0 = async (goalBlock: Vec3, label: string, half: number, o: AutoAsk): Promise<AutoFly | undefined> => {
    // (`!fly`'s own ask flies whatever autoFly says: the owner asked for this flight)
    if (!d.settings.get('autoFly') && !o.own) return undefined;
    const from = position();
    if (!from || controller.active) return undefined;
    // under a roof the flight is decided with the body held and at rest, from where it stands then (a line
    // under a roof is proven from the body's place, and another process walked the body on while the decision ran: the
    // Realm, 3 to 21 blocks). Not for a walk's own re-check (`walking`: that one asks only whether a hop may be there)
    // (the cheap questions first: a trip too near to fly, or with no elytra or no rocket at hand, is not stood for; the
    // decision itself asks them again, with the spare elytra and the boxes)
    const fc = { x: Math.floor(from.x), y: Math.floor(from.y + 1e-6), z: Math.floor(from.z) };
    const roofed = !o.walking && dim() === OVERWORLD && String(d.settings.get('flyCave')) === 'on' && !entrySky(fc.x, fc.y, fc.z);
    const far = (): boolean => {
      const dist = hdist(from, { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 });
      return dist > d.settings.get('flyMin') || (hopOn() && dist > HOP_ASK_MIN);
    };
    // (the rockets by the flight's need, not by fireworksMin)
    // (`own`: any rocket at hand, `!fly`'s rule)
    const kitted = (): boolean => (o.own ? elytraWhy(readKit(inv, memory()), supplyOf(d.task)?.carried(ROCKET) ?? 0) : kitWhy(readKit(inv, memory()), supplyOf(d.task)?.carried(ROCKET) ?? 0, hdist(from, { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 }))) === undefined;
    if (roofed && far() && kitted()) return standing(`the flight to ${label}`, o.auto === true, (at) => autoFlyFrom(at, goalBlock, label, half, o), provenFrom);
    return autoFlyFrom(from, goalBlock, label, half, o);
  };
  /** The automatic flight decided from `from` (the body's place; `autoFly` holds the body there first under a roof). */
  const autoFlyFrom = async (from: Vec3, goalBlock: Vec3, label: string, half: number, o: AutoAsk): Promise<AutoFly | undefined> => {
    if (controller.active) return undefined;
    const goalTarget: FlyTarget = { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5, top: goalBlock.y, half, label };
    const distance = hdist(from, goalTarget);
    // (a hop is measured by its line, not by the straight distance: two places 100 blocks apart under a roof
    // may be 500 blocks of passage from each other. It is asked from HOP_ASK_MIN blocks on; every other flight from flyMin)
    const hopping = hopOn() && distance > HOP_ASK_MIN && dim() === OVERWORLD && !o.part;
    if (distance <= d.settings.get('flyMin') && !hopping) return undefined;
    // a refusal of a trip farther than flyMin is recorded with why (decline: the trip says it once, sayWalk)
    const over = distance > d.settings.get('flyMin');
    const refuse = (why: string): undefined => (over ? decline(label, why, o.quiet) : undefined);
    // decision 0168: no takeoff a knock kills (the trip walks; its re-checks fly once the health is back over the floor)
    const hurt = takeoffHealthWhy(world.self.healthKnown === false ? undefined : world.self.health, d.settings.get('fleeHealth'));
    if (hurt) return refuse(hurt);
    const spare = await spareFor(distance, o.walking === true); // a better elytra to hand first (nothing moves while a walk runs)
    let k = readKit(inv, memory());
    const boxed = supplyOf(d.task)?.carried(ROCKET) ?? 0; // rockets in the other carried boxes come out before the takeoff
    // (the rockets at hand against the flight's need; fireworksMin only refills the hotbar and asks the owner)
    // (the elytra first: a trip it does not cover says so before the rockets are counted)
    const noKit = elytraWhy(k, boxed);
    // (F4: no rocket yet, and the trip's readiness crafts them from what is carried: said so, not `give me some`)
    if (noKit) {
      const ready = kitReady(k, d.settings.get('toolWearLimit'), boxed);
      return refuse(!ready.ok && ready.reason === 'no_rockets' && !o.walking ? (craftsFirst(goalBlock) ?? noKit) : noKit);
    }
    if (dim() !== OVERWORLD && !(dim() === NETHER && ceilingClear(from, goalTarget))) return refuse(dim() === NETHER ? 'the Nether ceiling is too low along the way' : 'no flight in this dimension');
    // a trip the elytra does not cover is walked, and the owner is told why (a far goal: no elytra covers it)
    // (logged here, said once by the trip: sayWalk)
    // (Track FR5: the part of it the elytra covers is flown to a stop on the way and the rest walked: coverShort)
    const cover = coverOf(k, distance);
    if (!cover.ok) return (o.part ? undefined : await coverShort(from, goalBlock, label, half, k, cover, distance, o)) ?? refuse(coverWhy(noCover(cover, distance, label, spare, true)));
    const fewRockets = o.own ? undefined : rocketsWhy(k, boxed, distance); // (`!fly`'s own rule: any rocket at hand)
    if (fewRockets) return refuse((!o.walking ? craftsFirst(goalBlock) : undefined) ?? fewRockets);
    // from under a roof to a goal under a roof, the hop first: a line drawn through the cave and proven from
    // standing to standing (the owner: underground to underground is tried before getting out). None proven: as before
    // (under a roof the live model round the body is waited for first: a body that has just arrived has none)
    const fc0 = { x: Math.floor(from.x), y: Math.floor(from.y + 1e-6), z: Math.floor(from.z) };
    const roofed = dim() === OVERWORLD && String(d.settings.get('flyCave')) === 'on' && !entrySky(fc0.x, fc0.y, fc0.z);
    if (roofed) await liveRound(from);
    // a walking body does not ask for a hop's proof (its answer would be for a place the body has left): it
    // asks whether a hop may be flown from about here (the way and a line, nothing simulated); the walk stops there and
    // the hop is decided once, standing (watchWalk)
    if (hopping && roofed && o.walking && HOP_WALK.scout) {
      if (!entrySky(goalBlock.x, goalBlock.y, goalBlock.z)) {
        const burn = kitBurn();
        const sc = scoutHop(underWorld, from, goalBlock, { ...(burn ? { burn } : {}), top: underOptions(from, goalBlock.y, 0).top });
        if (sc.may) return { kind: 'hop_ask', why: sc.why };
      }
    } else {
      const hop = hopping ? await hopFor(from, goalBlock, label, half, flightRockets(k), o.quiet) : undefined;
      if (hop) return { kind: 'fly', ...hop };
    }
    if (distance <= d.settings.get('flyMin')) return undefined;
    // the sky first (cheap); the landing cell (up to six probe plans) only when a takeoff is possible at all
    const sky = skyHere(from, goalTarget);
    // a ledge takeoff where the jump takeoff is refused (an overhang, a blocked run) or the start is a small platform
    const tk = await takeoffFor(from, goalTarget, sky, flightRockets(k), o.quiet);
    if ('refuse' in tk) {
      // under a roof with no way out in the live model: a piece of the way the cache knows, flown as far
      // as the live model goes; the trip asks again where it stands
      const piece = roofed ? await exitPieceFor(from, label, half, flightRockets(k), o.quiet) : undefined;
      if (piece) return { kind: 'fly', ...piece };
      refusedTakeoffs.push({ x: from.x, z: from.z, at: Date.now() });
      // a takeoff site within walking distance (any direction) before the walk out towards the goal
      if (o.site !== false) {
        const s = await takeoffSite(from, goalTarget, flightRockets(k));
        log.info(`fly: the takeoff here is refused (${tk.refuse.replace(/^fly: /, '').replace(/; walk outside first$/, '')}); the takeoff-site search: ${s.line}`);
        if (s.site) return { kind: 'site', site: s.site, line: `walking ${Math.round(s.site.walk)} blocks to take off from ${s.site.x} ${s.site.feet} ${s.site.z}, then flying (${Math.round(distance)} blocks; walking would be ${walkTimeSaid(distance)})` };
      }
      return { kind: 'walk_out', roof: tk.refuse, ...(tk.cause ? { cause: tk.cause } : {}) };
    }
    // nothing loose and the box's refill cannot be made here: no flight (the walk, as for a kit that is not ready)
    const noRefill = refillRefusal(k);
    if (noRefill) return refuse(noRefill.replace(/^fly: /, ''));
    // the landing (a cell of the live model with a confirmed walk, or the goal held high until its ground loads)
    const f = await planFlight(from, goalBlock, label, half, false);
    // docs/dev/flight.md "A landing where the body stands is not flown": the landing found is where the body already
    // stands (the Realm, 2026-11-15: the walk's re-check out from under a roof 1 block from the cell it had just landed on, a
    // flight "(1 blocks)" round on 2 rockets back onto it): no flight; the spot counts as a refused takeoff, so the re-check
    // does not ask again there
    if (landingHere(from, f.target)) {
      refusedTakeoffs.push({ x: from.x, z: from.z, at: Date.now() });
      log.info(`fly: no flight to ${label}: its landing ${fmt(f.target)} is ${hdist(from, f.target).toFixed(1)} blocks from the body by the plane and ${(f.target.top - from.y).toFixed(0)} by height (within ${LAND_HERE_H} and ${LAND_HERE_DY}): walking`);
      return refuse(`the landing found is where I stand (${fmt(f.target)})`);
    }
    // docs/dev/flight.md "Fly, then walk: only for the walk it saves": a landing away from the goal is flown to only when
    // the flight saves time against the walk the whole way (the Realm, 2026-12-07: a 57-block `!goto home` flew 47 blocks
    // to land 55 blocks of walk from home, and the walk after it was most of the trip); the spot counts as a refused takeoff
    // (Track FR3: under Slow Falling a landing on the goal is priced against the walk too: the effect makes the way down
    // from the climb's top take most of a minute (the Realm, round 8: 50 to 62 s for trips home a walk does in 30 to 40)
    const slow = slowFallS() > 0;
    if (f.walk > 0 || slow) {
      const worth = await flyThenWalk(from, goalBlock, f.target, f.walk, tk);
      if (!worth.fly) {
        refusedTakeoffs.push({ x: from.x, z: from.z, at: Date.now() });
        log.info(`fly: no flight to ${label}: its landing ${fmt(f.target)} is ${Math.round(f.walk)} blocks of walk from it; ${worth.line}`);
        // (W14: the goal is named once, by the trip's own line; the landing's distance is the walk it leaves)
        return refuse(flyThenWalkWhy(worth.why, f.walk, slow));
      }
      if (!o.quiet) log.info(`fly: the flight to ${label} lands ${Math.round(f.walk)} blocks of walk from it; ${worth.line}`);
    }
    // asked again with the landing known (a goal whose ground is not loaded yet is held over: counted)
    // and with the cruise the flight will plan (FlyProcess plannedCruise): the same question as its preparation, so a
    // walk's re-check does not start a flight the preparation refuses or one that lands as worn after its takeoff
    const pc = plannedCruise(from, f.target, skyTop, d.settings);
    const cruise = { climb: Math.max(0, pc.cruiseY - from.y), ...shapeAt(pc.cruiseY, from.y, f.target), arrive: plannedArrival(from, f.target, pc.cruiseY, skyTop, d.settings) };
    let held = coverOf(k, hdist(from, f.target), f.target.hold === true, cruise);
    let heldSpare = '';
    if (!held.ok) {
      // the hold over the goal and the cruise are counted now: a better elytra for them
      heldSpare = await spareFor(hdist(from, f.target), o.walking === true, f.target.hold === true, cruise.climb, cruise.over, cruise.arrive);
      k = readKit(inv, memory());
      held = coverOf(k, hdist(from, f.target), f.target.hold === true, cruise);
    }
    if (!held.ok) {
      // (Track FR5: a stop asked with its landing and cruise known: the caller shortens the part; the whole trip: its part)
      if (o.part) partShort = true;
      return (o.part ? undefined : await coverShort(from, goalBlock, label, half, k, held, distance, o)) ?? refuse(coverWhy(noCover(held, hdist(from, f.target), label, heldSpare, true)));
    }
    // under fireworksMin with no box to refill from, the flight still goes (its rockets cover it); the owner is
    // asked for more once (SupplyWatch: once a count)
    // (Track FR3, W4: a `!fly` on fewer rockets than its need says them in its warning, sayFlight: not here as well)
    const warned = o.own === true && underNeed(hdist(from, { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 })) !== undefined;
    if (!o.quiet && k.boxRockets === 0 && k.rockets < d.settings.get('fireworksMin')) for (const line of supply.check(k, d.settings.get('fireworksMin'), d.settings.get('toolWearLimit'), { rocketsSaid: warned })) d.chat.say(line);
    Object.assign(f.target, tk);
    // Track FR1: a long flight says what it will cost (the rockets and the elytra's uses)
    return { kind: 'fly', ...f, line: priced(f.line, distance) };
  };
  /** Track FR5: the decision for a stop was refused by the elytra's ask with its landing and cruise known (coverShort shortens the part). */
  let partShort = false;
  /**
   * Track FR5, docs/dev/flight-kit.md "Part of a trip the elytra does not cover": a trip the elytra does not cover whole
   * (`cover`: the ask that refused it) is flown as far as the elytra safely covers, to a stop on the straight way to the
   * goal (wear.ts tripPart: the uses over the worn limit, a hold over the stop counted), landed there on ground the
   * landing search confirms, and the rest is walked (the trip's own walk, re-checked on the way as every walk is). The
   * stop is decided as any flight is (the takeoff, the landing, the elytra asked again with the landing and the cruise:
   * refused there, the part is shortened, PART_TRIES times); nothing is flown when the part is under flyMin. Before this
   * (decision 0107) such a trip was walked whole.
   *
   * This is the one place a trip the elytra does not cover decides what to do instead. Track XP2 (decision 0110,
   * its Track XP2 addendum): with `o.mend`, mending the elytra first at a source near the start and flying the whole
   * trip is weighed against the part and against the walk (tasks/xp-plan.ts tripPlan, mendFirst): the part's estimate
   * first (a mend that beats it beats any part the decision could find, which is never longer), then the part decided
   * (its flight and the walk after it), or the walk when no part flies.
   */
  const coverShort = async (from: Vec3, goalBlock: Vec3, label: string, half: number, k: ReturnType<typeof readKit>, cover: ReturnType<typeof coverOf>, distance: number, o: AutoAsk): Promise<AutoFly | undefined> => {
    if (k.elytraLeft === undefined || dim() !== OVERWORLD) return undefined;
    // Track FR8 (F4): a part worth a flight: PART_LEAST blocks or more and PART_SAVE_S saved on walking it (wear.ts partLeast)
    const least = Math.max(d.settings.get('flyMin') + 1, partLeast(tripWalkS, tripFlyS));
    const spend = k.elytraLeft - cover.limit;
    const unbreaking = k.elytraUnbreaking ?? 0;
    const gx = goalBlock.x + 0.5;
    const gz = goalBlock.z + 0.5;
    /** the stop `part` blocks along the straight way (its ground where it is known, else the start's height: a stop whose ground is not loaded is held over). */
    const stopAt = (part: number): Vec3 => {
      const sx = Math.floor(from.x + ((gx - from.x) * part) / distance);
      const sz = Math.floor(from.z + ((gz - from.z) * part) / distance);
      const top = skyTop(sx, sz);
      return { x: sx, y: top !== undefined ? top + 1 : Math.floor(from.y + 1e-6), z: sz };
    };
    // Track FR8 (F2): what the flight's worn limit asks over the fixed one as it comes in to the stop (the cruise it will
    // plan over the ground round the stop, its relief: shapeAt), kept out of the part's first ask; the most of those met
    // as the part shortens, so the estimate only shortens (a few rounds: the keep changes little between them)
    const keepAt = (part: number): number => {
      const s = stopAt(part);
      const t: LandingTarget = { x: s.x + 0.5, z: s.z + 0.5, top: s.y, half: 1, hold: skyTop(s.x, s.z) === undefined };
      const sh = shapeAt(plannedCruise(from, t, skyTop, d.settings).cruiseY, from.y, t);
      return cruiseKeep(sh.over, useShare(unbreaking), sh.relief);
    };
    let keep = 0;
    let est = tripPart(k.elytraLeft, cover.limit, distance, unbreaking, least);
    for (let i = 0; i < 3 && est !== undefined; i++) {
      const more = Math.max(keep, keepAt(est));
      if (more === keep) break;
      keep = more;
      est = tripPart(k.elytraLeft, cover.limit, distance, unbreaking, least, keep);
    }
    // (the second ask refused a trip the first one covered: its share of the need)
    let part = est ?? (cover.need > spend && spend > 0 ? Math.floor((distance * spend) / cover.need) : undefined);
    // Track XP2: what mending first takes (undefined: no mend for this trip), and the choice with the part's estimate
    // (wear.ts tripPart, as the trip readiness and `!fly` price it)
    // (and only when the rockets at hand fly the whole trip after it: `!fly`'s own rule, any rocket at hand)
    // (Track FR8, W9: and never in danger: a fight on, a hostile near or the health low: the trip goes as Track FR5 made it)
    const danger = o.mend === true ? mendDanger() : undefined;
    if (danger) log.info(`fly: the trip to ${label} does not mend the elytra first: ${danger}`);
    const mendable = o.mend === true && !danger && !o.walking && !o.part && (o.own === true || rocketsWhy(k, supplyOf(d.task)?.carried(ROCKET) ?? 0, distance) === undefined);
    const m = mendable ? mendStock()?.tripMend?.(distance, wholeAsk(from, goalBlock, k, distance, cover.need)) : undefined;
    const first = m ? mendFirst(m, distance, label, est ?? 0, o) : undefined;
    if (first) return first;
    for (let i = 0; i < PART_TRIES && part !== undefined && part >= least && part < distance; i++) {
      const stop = stopAt(part);
      partShort = false;
      const r = await autoFlyFrom(from, stop, `a stop on the way to ${label}`, half, { ...o, part: true, mend: false });
      // (Track XP2: the part decided, priced as flown: the flight to the stop, a walk to its takeoff site, the walk after)
      const partPrice = (walk = 0): { blocks: number; seconds: number } => ({ blocks: part!, seconds: tripWalkS(walk) + tripFlyS(hdist(from, stop)) + tripWalkS(Math.max(0, distance - part!)) });
      if (r?.kind === 'fly') {
        const mend = m ? mendFirst(m, distance, label, partPrice(), o) : undefined;
        if (mend) return mend;
        log.info(`fly: the elytra does not cover the trip to ${label} (${Math.round(distance)} blocks, needs about ${cover.need}, ${spend} over the limit): flying ${part} to the stop ${stop.x} ${stop.y} ${stop.z}, then walking`);
        // (Track FR7: the flight to the stop is one step of the trip: its landing ends no job, the trip's end does)
        r.target.onward = true;
        return { ...r, part, line: priced(tripPartLine(part, distance, label, k.elytraLeft, cover.limit, k.elytraUnbreaking ?? 0), part) };
      }
      // (Track FR8, W1: the part is named once, by the takeoff's own line at the site: it decides the part again there)
      if (r?.kind === 'site') return (m ? mendFirst(m, distance, label, partPrice(r.site.walk), o) : undefined) ?? { ...r, line: partSiteLine(r.site, distance, label) };
      if (r) return r;
      if (!partShort) break;
      part = Math.floor(part * PART_SHORTER);
    }
    // (Track XP2: no part flies: mending first against the walk alone)
    return m ? mendFirst(m, distance, label, 0, o) : undefined;
  };
  /**
   * Track XP2: the uses the whole trip's flight will ask for once its landing and cruise are known (the goal held over
   * where its ground is not loaded, the cruise FlyProcess plans): a mend to the first ask only stopped short of it
   * (bds-farm: 176 asked first, 203 at the takeoff after the mend; the trip flew a part). At least `first`.
   */
  const wholeAsk = (from: Vec3, goalBlock: Vec3, k: ReturnType<typeof readKit>, distance: number, first: number): number => {
    const top = skyTop(goalBlock.x, goalBlock.z);
    const target: LandingTarget = { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5, top: top !== undefined ? top + 1 : goalBlock.y, half: 1, hold: top === undefined };
    const pc = plannedCruise(from, target, skyTop, d.settings);
    const cruise = { climb: Math.max(0, pc.cruiseY - from.y), ...shapeAt(pc.cruiseY, from.y, target), arrive: plannedArrival(from, target, pc.cruiseY, skyTop, d.settings) };
    return Math.max(first, coverOf(k, distance, true, cruise).need);
  };
  /** Track XP2: the trip readiness's mend step (chat/commands-mend.ts): what mending the elytra first takes, and its run. */
  const mendStock = () => pve.tripStocks?.find((s) => s.name === 'mend'); // (a test's fake controller may have none)
  /**
   * Track FR8 (W9): why the trip may not mend the elytra first now (a fight on, a hostile within MEND_FIRST_MOBS, the
   * health under MEND_FIRST_HEALTH), or undefined. The trips home the bot makes by itself never ask; a typed trip
   * (`!goto`, `!fly`, `!fly home` too: the owner typed it) asks this.
   */
  const mendDanger = (): string | undefined => {
    if (pve.combat?.target) return 'a fight is on';
    const at = position();
    const ents = (world as { entities?: ReadonlyMap<bigint, EntityInfo> }).entities;
    const mob = at && ents ? landMobsNear(ents.values(), pve.mobs, at, MEND_FIRST_MOBS)[0] : undefined;
    if (mob) return `a ${mob.type} ${Math.round(Math.hypot(mob.x - at!.x, mob.z - at!.z))} blocks off`;
    const h = world.self.healthKnown === false ? undefined : world.self.health;
    return h !== undefined && h < MEND_FIRST_HEALTH ? `health ${h.toFixed(1)} (under ${MEND_FIRST_HEALTH})` : undefined;
  };
  /** Track XP2: the plan logged once a goal and a plan line (a trip asks a few times: the estimate, the part decided). */
  let mendLogged = '';
  /**
   * Track XP2: the trip's choice with mending first priced (tasks/xp-plan.ts tripPlan): `part` the blocks of the part's
   * estimate (0: none flies), or the part decided with its price. The mend's answer (its one line), or undefined.
   */
  const mendFirst = (m: TripMend, distance: number, label: string, part: number | { blocks: number; seconds: number }, o: AutoAsk): AutoFly | undefined => {
    const plan = tripPlan({ distance, cover: typeof part === 'number' ? part : 0, need: m.need, best: m.best, walkS: tripWalkS, flyS: tripFlyS, ...(typeof part === 'number' ? {} : { part }) });
    const key = `${label}|${plan.line}`;
    if (mendLogged !== key) log.info(`fly: the elytra does not cover the trip to ${label} (${Math.round(distance)} blocks; short by ${m.need.points} points): ${plan.line}`);
    mendLogged = key;
    if (plan.take !== 'mend') return undefined;
    return { kind: 'mend', line: tripMendLine(plan, distance), mend: m, plan, ...(o.own ? { own: true } : {}) };
  };
  /** Track XP2: `!fly`'s first look: mending first beats the part's estimate and the walk of a trip of `distance` blocks from here. */
  const mendWins = (distance: number, asked: number): boolean => {
    const m = mendStock()?.tripMend?.(distance, asked);
    return m !== undefined && tripPlan({ distance, cover: m.part, need: m.need, best: m.best, walkS: tripWalkS, flyS: tripFlyS }).take === 'mend';
  };
  /**
   * Track FR3 (W2): a command's trip that flies says so at the level of its first line (`walking to ...`, said while the
   * command ran: normal); it was verbose (a line said after the command's handler), so a `!goto` read as a walk. A trip
   * nobody typed (the walk home) keeps the default.
   */
  const flightLevel = (): 'normal' | undefined => (currentScope() ? 'normal' : undefined);
  /** the reply line of a flight and, for a landing on unconfirmed dry ground, the line saying so. */
  const sayFlight = (f: { line: string; said?: string | undefined; warn?: string; target?: FlyTarget }): void => {
    d.chat.say(f.line, flightLevel()); // (Track FR3, W2)
    // (W6: the rockets at hand under the need, said once in a line of its own; Track FR4 W3: at the flight line's level,
    // as the open `!fly`'s, and the landing after it does not say the rockets again: FlyProcess.rocketsSaid)
    if (f.warn) {
      d.chat.say(f.warn, flightLevel());
      warnedFor = f.target;
    }
    if (f.said) d.chat.say(f.said);
  };
  /** After the flight: the walk for the rest (also after a miss or a roof landing), or the flight's failure. */
  const afterFlight = (r: FlyOutcome, walk: () => Promise<SkillResult>): Promise<SkillResult> => {
    // (Track FR6: a trip stopped in the air walks no more after its landing)
    if (tripRuns.stopped()) return Promise.resolve(STOPPED);
    tripRuns.stage('walking the rest');
    // no_glide too: the server let no glide start (rockets that fired nothing at the takeoff; the Realm, 2026-11-09, the trip
    // home ended there 520 blocks short): the walk goes on and looks for another takeoff on the way
    // (decision 0168: and a takeoff the health refused: the trip walks)
    // (tasks/process/fly.ts walksOnAfter: the same ends make the flight one step of the trip, which notifies nobody)
    if (r.ok || walksOnAfter(r.reason)) return walk();
    if (r.reason === 'interrupted' || r.reason === 'replaced') return Promise.resolve({ ok: false, reason: 'interrupted' });
    // Track FR1: out of rockets in the air, down on safe ground short of the goal: the trip used to end there, far from
    // anything. Rockets are crafted here from what is carried and the walk goes on, flying again where they cover the
    // rest (the walk's re-check); with nothing to craft from it walks the rest, saying so
    if (r.reason === 'no_rockets') return outOfRockets(r, walk);
    // the elytra did not cover the trip after all (the count with the elytra on the back), or the flight came down
    // on the worn landing short of its goal: the body stands on safe ground and the trip goes on on foot, said once
    if (isTripCoverLine(r.reason) || r.reason === 'elytra_worn') {
      d.chat.say(`${isTripCoverLine(r.reason) ? r.reason! : flyEndLine(r)}; walking the rest`);
      return walk();
    }
    return Promise.resolve({ ok: false, reason: flyEndLine(r) });
  };
  /** Track FR1: afterFlight's `no_rockets`: rockets crafted here when the rest is a flight's way, the line, the walk. */
  const outOfRockets = async (r: FlyOutcome, walk: () => Promise<SkillResult>): Promise<SkillResult> => {
    if (tripRuns.stopped()) return STOPPED;
    const here = position();
    const g = r.target.goal;
    const rest = here ? hdist(here, g ? { x: g.x + 0.5, z: g.z + 0.5 } : r.target) : r.distance;
    const crafted = rest > d.settings.get('flyMin') ? await craftHere(rest, () => true) : 0;
    const end = flyEndLine(r);
    const line = outOfRocketsLine(crafted, rest);
    log.info(`fly: ${end}; ${line.slice('fly: '.length)}`);
    d.chat.say(end);
    d.chat.say(line);
    if (crafted <= 0) walkLineSaid(r.target.label);
    return walk();
  };
  /**
   * A new trip (`!goto`, `!come`, `!fly`) while a flight is in the air: the flight takes the new goal there
   * (the landing found as for any flight, the cruise raised when the new trip needs more) instead of landing
   * first; the trip that started it ends `replaced` and its walk never runs (it used to run after the
   * landing and replace the new walk, so the bot went where it was first sent). Undefined when nothing is
   * in the air (or the flight landed while the landing was looked for): the trip starts from the ground.
   */
  const takeOver = async (goalBlock: Vec3, label: string, half: number, exact: boolean): Promise<FlyProcess | undefined> => {
    const old = current;
    if (!controller.active || old?.phase !== 'flying') return undefined;
    const plan = await landingFor(goalBlock, label, exact ? half : undefined);
    if (!controller.active || current !== old || old.phase !== 'flying') return undefined;
    const target = targetFromPlan(plan, { label, goal: goalBlock, half, ...(exact ? { exact: half } : {}) });
    const from = position();
    // a new trip the elytra does not cover from where the flight is: the flight is not sent on; it lands here and
    // the new trip starts from the ground (where the takeoff's question sends it on foot)
    const cruiseY = from ? cruiseHeight(from, target, skyTop, { clearance: d.settings.get('flyClearance'), margin: d.settings.get('flyMargin'), maxClimb: d.settings.get('flyMaxClimb') }).y : undefined;
    // (from the height the flight will fly at over the goal: the flight's worn limit there and the spiral after a
    // hold, from the height it reaches the goal at: the calibration)
    const flyY = from ? Math.max(cruiseY ?? from.y, from.y) : 0;
    const cover = from ? coverOf(readKit(inv, memory()), hdist(from, target), target.hold === true, { ...shapeAt(flyY, target.top, target), arrive: plannedArrival({ ...from, y: flyY }, target, flyY, skyTop, d.settings) }) : undefined;
    if (from && cover && !cover.ok) {
      noCover(cover, hdist(from, target), label, '; landing here first');
      old.land('stopped');
      return undefined;
    }
    const p = start(target, { adopt: cruiseY !== undefined ? { cruiseY } : {} });
    const walk = plan.kind === 'cell' || plan.kind === 'fallback' ? plan.walk : 0;
    const dist = from ? Math.round(hdist(from, target)) : undefined;
    if (p.retargeted) d.chat.say(`flying on to ${label}${dist !== undefined ? ` (${dist} blocks)` : ''}${walk > 0 ? `, then walking ${Math.round(walk)} blocks` : ''}`);
    else d.chat.say(`fly: too close to the landing to turn now; landing first, then going to ${label}`);
    if (p.retargeted && plan.kind === 'fallback') {
      const line = landingLine(target, walk);
      if (line) d.chat.say(line);
    }
    return p;
  };
  /**
   * The rest of a trip that took over a flight: the walk after the landing as after any flight; a flight
   * that could not be turned (`retargeted` false) landed where it was going, so the trip starts again from
   * the ground (`again`: it may fly again).
   */
  const afterTakeOver = async (p: FlyProcess, again: () => Promise<SkillResult>, walk: () => Promise<SkillResult>): Promise<SkillResult> => {
    const r = await p.result;
    const landed = r.ok || r.reason === 'landed_off' || r.reason === 'roof' || r.reason === 'no_landing';
    if (!p.retargeted && landed) return again();
    return afterFlight(r, walk);
  };
  /**
   * the leg of a walk to open sky: the nearest cell on the way to the goal (within `step`
   * blocks ahead, up to 4 beside the line, nearer first) that stands on its column's top under open sky
   * (`landable`): from a tunnel or a house that is the surface, so the walk comes up, not along. None
   * known: a plain `xz` leg `step` blocks along the line (the surface is not loaded or not landable).
   */
  const openSkyLeg = async (from: Vec3, goalBlock: Vec3, step: number, open = false): Promise<{ goal: Goal; tried: string[]; exit?: number }> => {
    const total = hdist(from, { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 });
    const ux = (goalBlock.x + 0.5 - from.x) / total;
    const uz = (goalBlock.z + 0.5 - from.z) / total;
    // every candidate is probed from here first (the Realm, 2026-10-31: the "open-sky cell" was the top of the
    // farm's spawning box, 45 blocks over the platform, and the leg failed at once); at most LEG_PROBES, the nearest first
    const nav = probeNavOf(pve.mover);
    const tried: string[] = [];
    // no open-sky cell known ahead: `step` blocks along the line, any height from under a roof (the way out may lead up);
    // from under open sky at about this height (Track FR6: an `xz` leg from a hilltop walked 307 blocks down into a cave)
    const ahead = (): Goal => {
      const x = Math.floor(from.x + ux * step);
      const z = Math.floor(from.z + uz * step);
      return open ? { type: 'near', p: { x: x + 0.5, y: Math.floor(from.y + 1e-6), z: z + 0.5 }, r: WALK_OUT_NEAR_R } : { type: 'xz', x, z };
    };
    // the nearest open sky the bot can walk to (a mineshaft: its top, wherever that is), when it is not right here
    if (nav && !open) {
      const exit = await probeOpenSky(nav, from);
      if ('at' in exit && exit.blocks >= EXIT_MIN_BLOCKS) return { goal: { type: 'block', p: exit.at }, tried, exit: Math.round(exit.blocks) };
      if ('why' in exit) tried.push(`surface:${exit.why}`);
    }
    const seen = new Set<number>();
    for (const i of legScan(step, open)) {
      // (Track FR4 W10: under open sky already, from half the step on first: legScan)
      for (const side of [0, 1, -1, 2, -2, 3, -3, 4, -4]) {
        const x = Math.floor(from.x + ux * i - uz * side);
        const z = Math.floor(from.z + uz * i + ux * side);
        const top = landable(x, z);
        if (top === undefined || top < from.y - 1) continue;
        const goal: Goal = { type: 'block', p: { x, y: top, z } };
        if (!nav) return { goal, tried };
        const k = x * 65536 + z;
        if (seen.has(k)) continue;
        seen.add(k);
        const r = await probePath(nav, { type: 'near', p: { x: x + 0.5, y: top, z: z + 0.5 }, r: 0.5 }, from, { nodes: LAND_PROBE_NODES, ms: LAND_PROBE_MS, noLongFalls: true });
        if (r?.status === 'found') return { goal, tried };
        tried.push(`${x} ${top} ${z}:${r ? r.status : 'nostart'}`);
        if (tried.length >= LEG_PROBES) return { goal: ahead(), tried };
      }
    }
    return { goal: ahead(), tried };
  };
  /**
   * the sky over the start is closed (indoors, underground, under trees): walk towards the
   * goal in legs of flyRetryBlocks (each to an open-sky cell on the way, `openSkyLeg`) and try the
   * takeoff again after each; `walk` walks the whole way (the goal's own goto / come) when the legs
   * cannot be planned or the flight is never worth it.
   * Track FR6: a refusal a few blocks on would not change (the climb into terrain not loaded yet, too few rockets for
   * the climb: `cause`) is decided once: the walk, watched for a takeoff on the way (watchWalk), not legs of seconds of
   * simulations each. A leg is a bounded walk (WALK_OUT_WAY a block of the step): a leg the walk does not reach within
   * it (a way down a cave) is given up and the rest walked; the legs' ends notify nobody (the trip goes on after them).
   */
  const walkOut = async (goalBlock: Vec3, label: string, half: number, first: { roof: string; own?: boolean; cause?: TakeoffCause }, walk: () => Promise<SkillResult>, legWalk: LegWalk): Promise<SkillResult> => {
    if (tripRuns.stopped()) return STOPPED;
    const why = first.roof.replace(/^fly: /, '').replace(/; walk outside first$/, '');
    lastWalk = { why, at: Date.now() };
    if (first.cause === 'unloaded' || first.cause === 'rockets') return walkOnce(goalBlock, label, half, first, walk, legWalk);
    d.chat.say(`${first.roof.replace(/; walk outside first$/, '')}; walking towards ${label} and taking off outside`);
    const step0 = d.settings.get('flyRetryBlocks');
    log.info(`fly: ${first.roof} -> walking out towards ${label}, ${legSpacingSaid(step0)}`);
    tripRuns.mayFly();
    tripRuns.stage('walking out to open sky to take off');
    // Track FR4 (W10): the first leg that ends under open sky with the takeoff there refused asks the takeoff-site search
    // once (one walk to one chosen site, runAuto); the legs after it are half a step or more (legScan)
    let sited = false;
    for (let leg = 0; leg < 64; leg++) {
      if (tripRuns.stopped()) return STOPPED;
      const from = position();
      if (!from) return walk();
      const step = d.settings.get('flyRetryBlocks');
      const total = hdist(from, { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 });
      if (total <= Math.max(step, d.settings.get('flyMin'))) return walk();
      const open = leg > 0 && landable(Math.floor(from.x), Math.floor(from.z), from.y) !== undefined;
      const { goal: legGoal, tried, exit } = await openSkyLeg(from, goalBlock, step, open);
      if (tripRuns.stopped()) return STOPPED;
      log.info(`fly: leg ${leg + 1} to ${exit !== undefined && legGoal.type === 'block' ? `the nearest open sky by walking ${legGoal.p.x} ${legGoal.p.y} ${legGoal.p.z} (${exit} blocks)` : legGoal.type === 'block' ? `the open-sky cell ${legGoal.p.x} ${legGoal.p.y} ${legGoal.p.z} (${Math.round(hdist(from, { x: legGoal.p.x + 0.5, z: legGoal.p.z + 0.5 }))} blocks on)` : legGoal.type === 'xz' ? `${legGoal.x} ${legGoal.z} (no ${tried.length ? 'reachable ' : ''}open-sky cell known ahead)` : `${Math.floor(legGoal.p.x)} ${Math.floor(legGoal.p.y)} ${Math.floor(legGoal.p.z)}, at about this height (no ${tried.length ? 'reachable ' : ''}open-sky cell known ahead)`}${tried.length ? ` (no path to ${tried.join(', ')})` : ''}`);
      // (the way out of a cave, `exit`, is as long as it is; any other leg is bounded)
      const r = await legWalk(legGoal, exit === undefined ? { maxWay: Math.max(WALK_OUT_WAY_MIN, WALK_OUT_WAY * step) } : {});
      if (!r.ok) {
        if (r.reason === 'interrupted') return r;
        log.info(`fly: leg ${leg + 1} of the walk out to ${label} ended ${r.reason ?? 'failed'}: given up, walking the rest`);
        return walk();
      }
      // (a refusal out here says why, once: tripFly)
      const here = position();
      const site = !sited && here !== undefined && landable(Math.floor(here.x), Math.floor(here.z), here.y) !== undefined;
      if (site) sited = true;
      const again = await tripFly(goalBlock, label, half, askOf(first, { site }));
      if (tripRuns.stopped()) return STOPPED;
      if (again?.kind === 'walk_out' && (again.cause === 'unloaded' || again.cause === 'rockets')) return walkOnce(goalBlock, label, half, { ...first, roof: again.roof, cause: again.cause }, walk, legWalk);
      if (again?.kind === 'fly') {
        sayFlight(again);
        return afterFlight(await fly(again.target), walk);
      }
      if (again?.kind === 'site') return runAuto(again, () => goalBlock, label, half, walk, legWalk);
      if (!again) return walk();
    }
    return walk();
  };
  /**
   * Track FR6 (F3): a takeoff refused for a cause a few blocks on does not change (the climb into terrain not loaded yet,
   * too few rockets for the climb): said once with its cause, and the walk, watched for a takeoff on the way (watchWalk:
   * every flyRecheckBlocks, not near a refused takeoff), instead of a walk out of legs with seconds of simulations each.
   */
  const walkOnce = (goalBlock: Vec3, label: string, half: number, first: { roof: string; own?: boolean; cause?: TakeoffCause }, walk: () => Promise<SkillResult>, legWalk: LegWalk): Promise<SkillResult> => {
    const why = first.roof.replace(/^fly: /, '');
    d.chat.say(`fly: ${why}; walking towards ${label}, looking for a takeoff on the way`);
    log.info(`fly: ${why} -> walking towards ${label}, the takeoff asked again on the way (no walk out in legs: a few blocks on change nothing)`);
    const here = position();
    if (here) refusedTakeoffs.push({ x: here.x, z: here.z, at: Date.now() });
    tripRuns.mayFly();
    tripRuns.stage('walking, looking for a takeoff on the way');
    return watchWalk(() => goalBlock, label, half, walk, walk, legWalk, first.own === true);
  };
  /** the walk ended where the planner has no way on (`unreachable`, `no progress possible`): a glide down may help. */
  const noWay = (r: SkillResult): boolean => !r.ok && ((r as { reason?: string }).reason === 'unreachable' || /no progress|no path/.test((r as { reason?: string }).reason ?? ''));
  /**
   * docs/dev/flight.md "Glide down": a walk to `goalBlock` failed with no way on and the goal is
   * glideDownMinDrop or more below and glideDownMinDistance or more away (a peak, a cliff, a tower, a
   * floating platform): glide down with the elytra to the landing findLanding confirms (dry, a walking
   * path to the goal), stepping off an edge of the platform, when the whole flight simulated from that
   * edge (rockets as carried, none needed) lands on it; then `walk` for the rest. A goal farther than
   * GLIDE_SIM_RANGE (or not loaded) is flown to with rockets from a simulated ledge (or jump) takeoff.
   * Never while fleeing or fighting, never for a goal above; otherwise the walk's failure stands and the
   * owner is told why no glide. The planner's own reason goes into the log line.
   */
  const glideFallback = async (r: SkillResult, goalBlock: Vec3, label: string, half: number, walk: () => Promise<SkillResult>): Promise<SkillResult> => {
    if (!noWay(r) || !d.settings.get('glideDown')) return r;
    const from = position();
    if (!from || controller.active || dim() !== OVERWORLD) return r;
    const busy = processes.active?.name;
    if (busy === 'flee' || busy === 'guard' || busy === 'fire' || busy === 'surface' || pve.combat.target) return r;
    const drop = from.y - goalBlock.y;
    const goalAt = { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 };
    const dist = hdist(from, goalAt);
    if (drop < d.settings.get('glideDownMinDrop') || dist < d.settings.get('glideDownMinDistance')) return r;
    const k = readKit(inv, memory());
    const wear = d.settings.get('toolWearLimit');
    const kitOk = glideKitReady(k, wear);
    if (!kitOk.ok) {
      if (kitOk.line !== 'no elytra') d.chat.say(`fly: no glide down to ${label}: ${kitOk.line}`);
      return r;
    }
    const navWhy = (pve.mover as { nav?: { lastReport?: { why?: string } } }).nav?.lastReport?.why;
    log.info(`fly: the walk to ${label} ended ${r.ok ? "ok" : r.reason}${navWhy ? ` (${navWhy})` : ''}; the goal is ${drop.toFixed(0)} below and ${dist.toFixed(0)} away: looking for a glide down (${kitLine(k)})`);
    const rockets = k.rocketsHotbar || k.rockets; // a glide down refills nothing (FlyProcess.prepare)
    const plan = await landingFor(goalBlock, label, undefined);
    const base = { label, goal: goalBlock, half };
    let target: FlyTarget | undefined;
    let why: string | undefined;
    if ((plan.kind === 'goal' || plan.kind === 'cell') && dist <= GLIDE_SIM_RANGE) {
      const g = await planGlideDown(simDeps(), from, plan.target, { minDrop: d.settings.get('glideDownMinDrop'), minDistance: d.settings.get('glideDownMinDistance'), rockets, flight: { margin: d.settings.get('flyMargin'), goArounds: d.settings.get('flyGoArounds'), ...(openBurn() ? { burn: openBurn()! } : {}) } });
      log.info(`fly: ${g.line}`);
      if (g.ok) target = { ...targetFromPlan(plan, base), ledge: g.ledge, glide: true };
      else why = g.why;
    } else if (plan.kind === 'fallback' || plan.kind === 'none') {
      why = `no landing near it with a walking path (${plan.kind === 'fallback' ? plan.why : 'no dry ground known'})`;
    } else if (kitReady(k, wear).ok && flightRockets(k) > 0) {
      // far (or its ground not loaded): a flight with rockets, the landing held until its ground loads, the takeoff simulated
      const t0 = targetFromPlan(plan, base);
      const sky = skyHere(from, t0);
      const tk = await takeoffFor(from, t0, sky, flightRockets(k)); // (a powered flight refills first)
      if (!('refuse' in tk)) target = { ...t0, ...tk };
      else why = `no takeoff from here (${tk.refuse.replace(/^fly: /, '').replace(/; walk outside first$/, '')}; no ledge with a clear fall)`;
    } else {
      why = `the goal is ${Math.round(dist)} blocks away, beyond a glide without rockets`;
    }
    if (!target) {
      d.chat.say(`fly: no glide down to ${label}: ${why ?? '?'}`);
      return r;
    }
    const lg = target.ledge;
    d.chat.say(`${target.glide ? 'gliding down' : 'flying'} to ${label} (${Math.round(dist)} blocks, ${Math.round(drop)} down; the walk found no way${lg ? `; stepping off at ${lg.x} ${lg.feet} ${lg.z}` : ''}${target.then ? `; ${target.then}` : ''})`);
    return afterFlight(await fly(target), walk);
  };
  /**
   * carry out an automatic flight's decision: fly from here; walk to the takeoff site and fly
   * from there (the takeoff checked again on arrival: refused, the walk goes on, watched); walk out
   * towards the goal in legs (the fallback when no site is worth it).
   */
  /**
   * A takeoff that came straight down (the Realm, 2026-11-09: a rocket that fired nothing at tick 8 and the flight over 15
   * ticks later where it began; the whole trip then went on foot): flown once more from where the body stands.
   */
  // (Track FR8, Realm round 12 F4: not a part of a trip: a 60-block part came down 1 block from its start, was flown again
  // from there and came down there again; the walk after it, re-checked, does not ask near a takeoff that came down: watched)
  const retryShort = async (r: FlyOutcome, at: Vec3 | undefined, g: Vec3, label: string, half: number, own = false): Promise<FlyOutcome> => {
    const here = position();
    if (r.reason !== 'landed_off' || !at || !here || r.target.onward === true) return r;
    const came = hdist(at, here);
    if (came > SHORT_FLIGHT || hdist(here, { x: g.x + 0.5, z: g.z + 0.5 }) <= 2 * SHORT_FLIGHT) return r;
    const again = await autoFly(g, label, half, { site: false, quiet: true, ...(own ? { own } : {}) });
    if (again?.kind !== 'fly') return r;
    log.info(`fly: the flight came down ${Math.round(came)} blocks from its start; flying again`);
    d.chat.say(`the flight came down ${Math.round(came)} blocks from its start; flying again`);
    return fly(again.target);
  };
  /**
   * The walk after a flight that came down short (a roof in the climb out of a cave, a takeoff that fell back): re-checked
   * for a takeoff on the way like any long walk (the Realm, 2026-11-09: the climb out of the cave hit its roof and the
   * bot walked all 1072 blocks home); the takeoff it came down from counts as refused.
   */
  const watched = (at: Vec3 | undefined, goal: () => Vec3 | undefined, label: string, half: number, walk: () => Promise<SkillResult>, legWalk: LegWalk, own = false) => (): Promise<SkillResult> => {
    const here = position();
    if (at && here && hdist(at, here) <= SHORT_FLIGHT) refusedTakeoffs.push({ x: at.x, z: at.z, at: Date.now() });
    return watchWalk(goal, label, half, walk, walk, legWalk, own);
  };
  /**
   * Track XP2 (decision 0110 addendum, docs/dev/flight-kit.md "Mending first"): the trip mends the elytra first, then
   * flies. One line says the choice and its time up front; the mend is a step of the trip (TripMendProcess: the trip owns
   * the body throughout, a stop of the trip ends the mend and the trip); then the flight is asked again from where the body
   * stands (a mend that fell short flies the part the elytra covers, or walks, as any trip: no second mend).
   */
  const mendThenFly = async (f: Extract<AutoFly, { kind: 'mend' }>, goal: () => Vec3 | undefined, label: string, half: number, walk: () => Promise<SkillResult>, legWalk: LegWalk): Promise<SkillResult> => {
    const stock = mendStock();
    if (!stock?.mendFor) return watchWalk(goal, label, half, walk, walk, legWalk, f.own);
    d.chat.say(f.line, flightLevel());
    log.info(`fly: the trip to ${label}: ${f.line} (${f.plan.line})`);
    tripRuns.mayFly(); // (`!fly stop` ends it too)
    tripRuns.stage('mending the elytra first');
    const end = await stock.mendFor(f.mend, () => !tripRuns.stopped(), `mending the elytra first, then flying to ${label}`);
    if (tripRuns.stopped() || (!end.ok && /^(stopped|death|dispose)$/.test(end.reason ?? ''))) return STOPPED;
    const g = goal();
    if (!g) return walk();
    const again = await tripFly(g, label, half, askOf(f));
    if (tripRuns.stopped()) return STOPPED;
    if (!again) return watchWalk(goal, label, half, walk, walk, legWalk, f.own);
    return runAuto(again, goal, label, half, walk, legWalk);
  };
  const runAuto = async (f: AutoFly, goal: () => Vec3 | undefined, label: string, half: number, walk: () => Promise<SkillResult>, legWalk: LegWalk, pieces = 0, lost = 0): Promise<SkillResult> => {
    if (tripRuns.stopped()) return STOPPED; // (Track FR6: a stopped trip decides nothing more)
    const g0 = goal();
    if (!g0) return walk();
    if (f.kind === 'walk_out') return walkOut(g0, label, half, f, walk, legWalk);
    if (f.kind === 'mend') return mendThenFly(f, goal, label, half, walk, legWalk);
    // (a walk's own answer, never a trip's first: the walk, watched, stops for it)
    if (f.kind === 'hop_ask') return watchWalk(goal, label, half, walk, walk, legWalk, f.own);
    if (f.kind === 'fly') {
      // the Realm: a drawn line is proven from where the body stood when the decision began. Another
      // process may walk the body on while the decision runs (a chore's walk, for the seconds of the live model's wait and
      // the proofs: 6 blocks on the Realm, and the takeoff found no glide): such a line is not flown from anywhere else. The
      // walk, watched, asks again from where it gets to
      const line0 = f.target.routeTakeoff?.guide?.line;
      const p0 = line0?.drawn ? line0.points[0] : undefined;
      const here0 = position();
      const moved = p0 && here0 ? Math.hypot(here0.x - p0.x, here0.y - p0.y, here0.z - p0.z) : 0;
      if (moved > DRAWN_START_OFF) {
        log.info(`fly: the body is ${moved.toFixed(1)} blocks from where ${guideSaid(line0!)} was proven (it was walked on while the decision ran): not flown; the walk to ${label} asks again`);
        return watchWalk(goal, label, half, walk, walk, legWalk, f.own);
      }
      sayFlight(f);
      const at = position();
      const health0 = world.self.health;
      const r = await retryShort(await fly(f.target), at, g0, label, half, f.own);
      // a piece of a way stood where it was to: the trip asks again at once from there (the next piece, the
      // rest of the way as one hop, the way out), PIECES_MAX times at most; else the walk, watched, as after any flight
      if (f.piece && r.ok && pieces < PIECES_MAX) {
        const again = await autoFly(goal() ?? g0, label, half, askOf(f));
        if (again) return runAuto(again, goal, label, half, walk, legWalk, pieces + 1, lost);
      }
      // a hop that lost its line braked and came down under the roof short of its touchdown (`roof`). The trip
      // used to walk on from there and ask again a re-check later (the Realm: 71 and 46 blocks of walk, a witch on one of
      // them): now it asks at once from where the body stands, as after a piece: when the flight cost no health and got
      // somewhere (a line lost at its start is lost there again), HOP_LOST_AGAIN times a trip at most
      const here = position();
      const hurt = health0 !== undefined && world.self.health !== undefined && world.self.health < health0 - 0.5;
      if (HOP_WALK.again && f.target.routeTakeoff?.hop && !r.ok && r.reason === 'roof' && lost < HOP_LOST_AGAIN && pieces < PIECES_MAX && at && here && !hurt && Math.hypot(here.x - at.x, here.y - at.y, here.z - at.z) >= HOP_LOST_FAR) {
        log.info(`fly: the hop to ${label} lost its line ${Math.round(hdist(at, here))} blocks from its start and came down with no damage: asked again from where the body stands (${lost + 1} of ${HOP_LOST_AGAIN} a trip)`);
        const again = await autoFly(goal() ?? g0, label, half, askOf(f));
        if (again) return runAuto(again, goal, label, half, walk, legWalk, pieces + 1, lost + 1);
      }
      return afterFlight(r, watched(at, goal, label, half, walk, legWalk, f.own));
    }
    d.chat.say(f.line, flightLevel()); // (Track FR3, W2)
    const s = f.site;
    log.info(`fly: walking ${Math.round(s.walk)} blocks to the takeoff site ${s.x} ${s.feet} ${s.z}${s.floor ? ` (a floor the walk reaches: ${s.floor.cells} cells, ${s.floor.edges} on an edge)` : ''}, then flying ${Math.round(s.flyDist)} blocks to ${label}`);
    tripRuns.mayFly();
    tripRuns.stage(`walking to the takeoff site ${s.x} ${s.feet} ${s.z}`);
    const r = await legWalk({ type: 'block', p: { x: s.x, y: s.feet, z: s.z } });
    if ((!r.ok && r.reason === 'interrupted') || tripRuns.stopped()) return STOPPED;
    const g = goal() ?? g0;
    const again = r.ok ? await autoFly(g, label, half, askOf(f, { site: false })) : undefined;
    if (again?.kind === 'fly') {
      sayFlight(again);
      const at = position();
      return afterFlight(await retryShort(await fly(again.target), at, g, label, half, f.own), watched(at, goal, label, half, walk, legWalk, f.own));
    }
    const here = position();
    if (here) refusedTakeoffs.push({ x: here.x, z: here.z, at: Date.now() });
    const why = !r.ok ? `the walk there failed (${r.reason ?? '?'})` : again?.kind === 'walk_out' ? again.roof.replace(/^fly: /, '').replace(/; walk outside first$/, '') : 'no flight from there';
    log.info(`fly: no takeoff from the site ${s.x} ${s.feet} ${s.z}: ${why}; walking to ${label}`);
    d.chat.say(`fly: no takeoff from ${s.x} ${s.feet} ${s.z} after all (${why}); walking to ${label}`);
    return watchWalk(goal, label, half, walk, walk, legWalk, f.own);
  };
  /** `n` cells of air from the body's feet cell up (a jump's room to take a glide), by the live model. */
  const headRoom = (n: number): boolean => {
    const p = loop.state.pos;
    const x = Math.floor(p.x);
    const y = Math.floor(p.y + 1e-6);
    const z = Math.floor(p.z);
    for (let k = 1; k < n; k++) if (cell(x, y + k, z) === true) return false;
    return true;
  };
  /** a safe place to stop a walk for a takeoff: standing, dry, not on a ladder, a vine or scaffolding. */
  const safeStop = (): boolean => {
    const s = loop.state;
    if (!s.onGround || s.inWater || s.inLava || Math.abs(s.vel.y) > 0.1) return false;
    const at = world.blockAt({ x: Math.floor(s.pos.x), y: Math.floor(s.pos.y), z: Math.floor(s.pos.z) });
    return !at || !/ladder|vine|scaffolding|water|lava/.test(at.name);
  };
  /**
   * docs/dev/flight.md "Flight re-check on long walks": a walk that did not fly (the kit or the rockets
   * missing, the sky closed, no site worth it) looks for a takeoff again while it walks (sites.ts
   * RecheckState: every flyRecheckBlocks blocks walked, when the kit becomes ready, when the walk comes out
   * from under a roof; the cheap gates first, the takeoff and the landing search at most every
   * RECHECK_SEARCH_MS, never near a refused takeoff). A chance found: the walk is stopped at a safe spot
   * (standing, dry, no ladder), the takeoff is checked again from there and the flight (or the walk to its
   * site) goes; else the walk resumes. Never while another process (flee, guard, a fight) has control.
   */
  const watchWalk = async (goal: () => Vec3 | undefined, label: string, half: number, walking: () => Promise<SkillResult>, rest: () => Promise<SkillResult>, legWalk: LegWalk, ownRule = false): Promise<SkillResult> => {
    if (tripRuns.stopped()) return STOPPED;
    const every = d.settings.get('flyRecheckBlocks');
    const from = position();
    const g0 = goal();
    const goalAt = (g: Vec3) => ({ x: g.x + 0.5, z: g.z + 0.5 });
    // (with the hop on, a walk under a roof is watched from a hop's least distance on, not from flyMin: a hop
    // that is not proven from the start is asked again as the walk gets on, and flown from where one is proven)
    const least = (): number => (hopOn() ? Math.min(HOP_ASK_MIN, d.settings.get('flyMin')) : d.settings.get('flyMin'));
    if ((!d.settings.get('autoFly') && !ownRule) || every <= 0 || !from || !g0 || hdist(from, goalAt(g0)) <= least() + every) return walking();
    // the walk's OWN process is watched: the newest user process the walk added. It was whatever had the body
    // when the walk was asked for: with a fight on at that moment (the Realm: a witch) that was the guard, the walk's
    // process was never the one looked for, and the walk went 631 blocks without asking again
    const users0 = HOP_WALK.watch && typeof (processes as { userProcesses?: unknown }).userProcesses === 'function' ? new Set(processes.userProcesses()) : undefined;
    const res = walking();
    const own = users0 ? addedSince(users0, processes.userProcesses()) : undefined;
    const proc = own ?? (processes as { active?: unknown }).active;
    if (!proc || typeof (processes as { stop?: unknown }).stop !== 'function') return res;
    const state = new RecheckState(refusedTakeoffs);
    let found: Exclude<AutoFly, { kind: 'walk_out' }> | undefined;
    let why = '';
    let busy = false;
    let done = false;
    const timer = setInterval(() => {
      if (busy || done || found) return;
      const p = position();
      const g = goal();
      if (!p || !g || processes.active !== proc || controller.active || pve.combat.target) return;
      if (hdist(p, goalAt(g)) <= least()) return;
      const k = readKit(inv, memory());
      // (the rockets at hand against the rest of the way's need, not fireworksMin)
      const kit = (ownRule ? elytraWhy(k, supplyOf(d.task)?.carried(ROCKET) ?? 0) : kitWhy(k, supplyOf(d.task)?.carried(ROCKET) ?? 0, hdist(p, goalAt(g)))) === undefined;
      const due = state.due(p, kit, openAbove(Math.floor(p.x), Math.floor(p.z), Math.floor(p.y)), every, Date.now());
      if (!due) return;
      busy = true;
      void (async () => {
        try {
          const f = await autoFly(g, label, half, { quiet: true, walking: true, ...(ownRule ? { own: true } : {}) });
          if (done || !f) return;
          if (f.kind === 'walk_out') {
            state.refused(p, Date.now());
            return;
          }
          // a safe spot to stop (not mid-jump, on a ladder or in water): up to 3 s more of the walk
          // (for a hop, with a jump's head room over it: a stop under a low roof is a stop for nothing)
          const stopHere = (): boolean => safeStop() && (f.kind !== 'hop_ask' || headRoom(HOP_STOP_HEADROOM));
          for (let i = 0; i < 12 && !stopHere() && !done; i++) await loop.waitTicks(5);
          if (done || !stopHere() || processes.active !== proc) return;
          found = f;
          why = due === 'kit' ? 'the flight kit is ready' : due === 'sky' ? 'out from under the roof' : `${every} blocks on`;
          processes.stop(proc as Parameters<typeof processes.stop>[0], 'replaced');
        } finally {
          busy = false;
        }
      })();
    }, RECHECK_EVERY_MS);
    (timer as { unref?: () => void }).unref?.();
    const r = await res;
    done = true;
    clearInterval(timer);
    if (!found || r.ok) return r;
    if (tripRuns.stopped()) return STOPPED;
    const g = goal();
    const here = position();
    if (!g || !here) return rest();
    log.info(`fly: the walk to ${label} stopped at ${fmt(here)} for a flight (${why})`);
    if (found.kind === 'hop_ask' || (found.kind === 'fly' && found.target.routeTakeoff?.hop)) {
      // a hop begins where the body stands: drawn and proven from where the walk stopped
      // (once, with the body held and at rest there: learn/standing.ts)
      const k = readKit(inv, memory());
      const again = hopOn() ? await standing(`the hop to ${label}`, false, (at) => hopFor(at, g, label, half, flightRockets(k)), (a) => provenFrom({ kind: 'fly', ...a })) : undefined;
      if (!again) {
        state.refused(position() ?? here, Date.now());
        log.info('fly: no hop from where the walk stopped; walking on');
        return watchWalk(goal, label, half, rest, rest, legWalk, ownRule);
      }
      return runAuto({ kind: 'fly', ...again, ...(ownRule ? { own: true } : {}) }, goal, label, half, rest, legWalk);
    }
    if (found.kind === 'fly') {
      // the takeoff again from where the walk stopped (it walked on while the landing was searched)
      const k = readKit(inv, memory());
      const tk = await takeoffFor(here, found.target, skyHere(here, found.target), flightRockets(k));
      if ('refuse' in tk) {
        state.refused(here, Date.now());
        log.info(`fly: no takeoff where the walk stopped (${tk.refuse}); walking on`);
        return watchWalk(goal, label, half, rest, rest, legWalk, ownRule);
      }
      delete found.target.ledge;
      delete found.target.takeoffYaw;
      delete found.target.vertical;
      delete found.target.routeTakeoff;
      Object.assign(found.target, tk);
    }
    return runAuto(found, goal, label, half, rest, legWalk);
  };
  /** where a floor search led to a floor and the trip did not arrive (FLOOR_ONCE_R blocks, FLOOR_ONCE_MS): not asked again there. */
  const floorTried: { x: number; z: number; at: number }[] = [];
  /**
   * docs/dev/flight.md "Takeoff from a floor the walk reaches": the trip had no takeoff where it stood, the walk out
   * found no way (`unreachable`, no progress, no path) and no glide down was found: the floors the walk reaches from where
   * the body stands now are searched (floorSite). A floor found: walked to and taken off from by the `site` path, as any
   * takeoff site. None: the reply's note says all three, the takeoffs first (noTakeoffNote). Once a place: a floor search
   * that led to a floor from which the trip did not arrive is not asked again within FLOOR_ONCE_R blocks for FLOOR_ONCE_MS,
   * so a trip cannot go round between a floor and a failing walk (a trip that arrived leaves no mark). Any other end of the walk is returned as it is: every trip that flies or walks today is untouched.
   */
  const floorFallback = async (r: SkillResult, roof: string, goalBlock: Vec3, label: string, half: number, walk: () => Promise<SkillResult>, legWalk: LegWalk): Promise<SkillResult> => {
    if (!noWay(r) || !d.settings.get('autoFly')) return r;
    const from = position();
    if (!from || controller.active || dim() !== OVERWORLD) return r;
    const busy = processes.active?.name;
    if (busy === 'flee' || busy === 'guard' || busy === 'fire' || busy === 'surface' || pve.combat.target) return r;
    const k = readKit(inv, memory());
    const boxed = supplyOf(d.task)?.carried(ROCKET) ?? 0;
    // (the rockets at hand against the flight's need, not fireworksMin)
    const noKit = kitWhy(k, boxed, hdist(from, { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5 }));
    if (noKit) {
      log.info(`fly: the walk to ${label} found no way; no floor search for a takeoff: ${noKit}`);
      return r;
    }
    const now = Date.now();
    const tried = floorTried.find((p) => now - p.at < FLOOR_ONCE_MS && hdist(from, p) <= FLOOR_ONCE_R);
    if (tried) {
      log.info(`fly: the walk to ${label} found no way; a floor the walk reaches was tried from here ${Math.round((now - tried.at) / 1000)} s ago: not again`);
      return noTakeoffNote(r, roof, `one was tried from here ${Math.round((now - tried.at) / 1000)} s ago`);
    }
    const goalTarget: FlyTarget = { x: goalBlock.x + 0.5, z: goalBlock.z + 0.5, top: goalBlock.y, half, label };
    const s = await floorSite(from, goalTarget, flightRockets(k));
    log.info(`fly: the walk to ${label} ended ${r.ok ? 'ok' : r.reason} and no glide down was found; the floors the walk reaches from ${fmt(from)}: ${s.line}`);
    if (!s.site) return noTakeoffNote(r, roof, s.said ?? s.line);
    const mark = { x: from.x, z: from.z, at: now };
    floorTried.push(mark);
    const distance = hdist(from, goalTarget);
    const site = s.site;
    const end = await runAuto({ kind: 'site', site, line: `walking ${Math.round(site.walk)} blocks to take off from ${site.x} ${site.feet} ${site.z}, then flying (${Math.round(distance)} blocks; walking would be ${walkTimeSaid(distance)})` }, () => goalBlock, label, half, walk, legWalk);
    // arrived: the floor did its work and a later trip from here may take it again; any other end is remembered
    if (end.ok) floorTried.splice(floorTried.indexOf(mark), 1);
    return end;
  };
  const walk00 = pve.walk.bind(pve);
  // (Track FR6: a stopped trip walks no more: its next walk is not started)
  const walk0: typeof walk00 = (...a) => (tripRuns.stopped() ? Promise.resolve(STOPPED) : walk00(...a));
  /**
   * Track RF11: a trip owns the body from its start to its end (ProcessManager.own): its steps (a walk to a takeoff site,
   * the flight, the walk in) hand over directly and no chore takes the body between them, while the trip decides its next
   * step (the mend chore took it in the 64 ms between a walk to a takeoff site and the flight, then lost it to the flight).
   * The hold ends with the trip: nothing waits after it. Danger and survival interrupt as ever.
   */
  const owned = async <T>(why: string, run: () => Promise<T>): Promise<T> => {
    const release = (processes as { own?: (why: string) => () => void }).own?.(why);
    // (Track FR6: a stop of the trip this runs in releases the hold at once, core/trip-stop.ts)
    let ended!: () => void;
    if (release) tripOwn(release, new Promise<void>((r) => (ended = r)));
    try {
      return await run();
    } finally {
      ended?.();
      release?.();
    }
  };
  // ---- windows beside the walk (docs/dev/flight-routes.md "Windows beside the walk"; decisions/0091) ----------
  /** `flyCaveWindows` (with `flyCave on` and the route planner): a walk along a handed way flies the stretches a proven window is faster on. */
  const wayWindowsOn = (): boolean => caveOn() && d.settings.get('flyCaveWindows') === true && routeOn();
  /** the proof of a way's window from `from` in the route worker, on the rockets at hand and their burn (as the hop plans). */
  const proveWayWindow = async (w: WayWindow, from: Vec3): Promise<{ plan: RoutePlan; loose: number; stretch: ReturnType<typeof wayStretchOptions> }> => {
    // (a window beside the walk refills nothing: it is proven on the rockets at hand, kit.ts rocketsForWindow)
    const loose = rocketsForWindow(readKit(inv, memory()), false);
    const kit = kitBurn();
    const stretch = wayStretchOptions(w.win, kit);
    const req = windowRequest(w.win, from, loose, { margin: stretch.margin ?? w.win.margin, maxMs: WAY_PROVE_MS, maxNodes: WAY_PROVE_NODES, ...(stretch.riskCost !== undefined ? { riskCost: stretch.riskCost } : {}), ...(stretch.pieces !== undefined ? { pieces: stretch.pieces } : {}), ...(kit ? { kit } : {}) });
    return { plan: await routePlanner(req), loose, stretch };
  };
  const cellLine = (p: { x: number; y: number; z: number }): string => `${Math.floor(p.x)} ${Math.floor(p.y + 1e-6)} ${Math.floor(p.z)}`;
  /**
   * the walk along a handed way (W2) with a scout beside it (skills/fly/cave/waywin.ts WayScout): a window a few
   * seconds ahead of the body is proven in the route worker while the body walks; a proof that keeps the window's margin
   * (wayProven) and whose flight with its overhead and the landing's hostiles beats the walk's price (wayGate) arms it; the
   * body on its start, standing, the walk is stopped, the window proven again from where the body stands when it stopped
   * more than WAY_START_OFF off, and flown (commands-corridor.ts flyWayWindow); the walk then goes on along the same way
   * from the node the body stands on. Nothing is done while another process (the guard, a flee, a fight) has the body or a
   * flight is in the air, with a hostile within WAY_MOB_REACH, without a ready kit, after WAY_BAILS_MAX bail-outs, or once
   * the health is under CORRIDOR_HEALTH_MIN. A proof that fails or does not pay costs the worker's time, never the walk's.
   */
  const wayWalk = async (goal: Goal, opts: GotoOptions, label: string | undefined, way: readonly PathNode[]): Promise<SkillResult> => {
    const name = label?.replace(/^walking (to )?/, '') ?? 'the goal';
    // (the walk priced as the landing search priced it: the probe's ticks at PATH_PACE)
    const drop = probeNavOf(pve.mover)?.planOptions({ allowBreak: false, allowPlace: false, sprint: false }).costs?.irreversibleDrop ?? DEFAULT_COSTS.irreversibleDrop;
    const price = wayPrice(way, drop, PATH_PACE);
    const wiring = corridorWiring();
    const scout = new WayScout(way, { solid: wiring.solid, ...(wiring.floor ? { floor: wiring.floor } : {}), loaded: (x, z) => wiring.loaded(x >> 4, z >> 4), price });
    let windows = 0;
    let landed = 0;
    let unsafe = false;
    for (;;) {
      const res = walk0(goal, { ...opts, way }, label);
      const proc = processes.active;
      if (!proc || unsafe) return res;
      let node = (() => {
        const p = position();
        return p ? (wayAt(way, p, 0, 8) ?? 0) : 0;
      })();
      let proving = false;
      let done = false;
      let armed: { w: WayWindow; plan: RoutePlan; stretch: ReturnType<typeof wayStretchOptions>; line: string } | undefined;
      let stopFor: typeof armed;
      const mobsAt = (p: Vec3): readonly LandMob[] => landMobsNear(world.entities.values(), pve.mobs, p, LAND_MOBS.scan);
      const timer = setInterval(() => {
        if (done || stopFor) return;
        const p = position();
        if (!p || processes.active !== proc || controller.active || pve.combat.target) return;
        const at = wayAt(way, p, Math.max(0, node - 4));
        if (at !== undefined && at > node) node = at;
        if (armed) {
          const s = nodeFeet(way[armed.w.start]!);
          if (hdist(p, s) <= WAY_ARM_NEAR && Math.abs(p.y - s.y) < 0.6 && safeStop()) {
            stopFor = armed;
            armed = undefined;
            processes.stop(proc, 'replaced');
          } else if (node > armed.w.start + 1 && hdist(p, s) > WAY_NEAR) {
            log.info(`fly: the window from ${cellLine(s)} was passed by (the walk is ${(scout.along[node]! - scout.along[armed.w.start]!).toFixed(0)} blocks past its start); walking on`);
            armed = undefined;
          }
          return;
        }
        if (proving) return;
        const k = readKit(inv, memory());
        if (!kitReady(k, d.settings.get('toolWearLimit')).ok || rocketsForWindow(k, false) === 0) return;
        const w = scout.next(node);
        if (!w) return;
        proving = true;
        const from = w.from;
        void proveWayWindow(w, from)
          .then(({ plan, loose, stretch }) => {
            if (done) return;
            const along = `${scout.along[w.start]!.toFixed(0)} blocks along the way, ${w.win.blocks.toFixed(0)} blocks to ${cellLine(w.win.end)}`;
            const pr = wayProven(plan, w.win);
            if (!pr.ok) return log.info(`fly: the window from ${cellLine(from)} (${along}): ${pr.why}${!plan.complete && plan.why ? ` (${plan.why})` : ''} (${plan.expanded} expanded in ${plan.ms.toFixed(0)} ms); walked`);
            if (node >= w.start) return log.info(`fly: the window from ${cellLine(from)} (${along}) was proven after the walk passed its start (${plan.ms.toFixed(0)} ms); walked`);
            const here = position() ?? from;
            const m = wayMobs(here, { x: w.win.end.x, z: w.win.end.z, feet: w.win.end.y }, mobsAt(here), mobsOn());
            if (m.refuse) return log.info(`fly: the window from ${cellLine(from)} (${along}): ${m.refuse}; walked`);
            const g = wayGate({ walkS: price(w.start, w.land), flyS: plan.ticks / 20, rockets: plan.rockets, loose, overS: WAY_OVER_S + m.priceS });
            log.info(`fly: the window from ${cellLine(from)} (${along}, ${plan.ticks} ticks, ${plan.rockets} rockets, ${pr.why}${m.note ? `, the landing: ${m.note}` : ''}): ${g.line}`);
            if (g.take) armed = { w, plan, stretch, line: g.line };
          })
          .catch((e: unknown) => log.warn(`fly: the window's proof failed: ${e instanceof Error ? e.message : String(e)}`))
          .finally(() => {
            proving = false;
          });
      }, WAY_TICK_MS);
      (timer as { unref?: () => void }).unref?.();
      const r = await res;
      done = true;
      clearInterval(timer);
      const go = stopFor;
      if (!go || r.ok) return r;
      // stopped for the window: standing still first
      const settle = async (): Promise<void> => {
        for (let i = 0; i < 20 && Math.hypot(loop.state.vel.x, loop.state.vel.z) > 0.003; i++) await loop.waitTicks(1);
      };
      await settle();
      const start = go.w.from;
      // (the takeoff is the passage's middle by the node, wayMiddle: a step across to it first)
      const at0 = position();
      if (at0 && hdist(at0, start) > WAY_START_OFF) {
        const step = await walk0({ type: 'block', p: { x: Math.floor(start.x), y: Math.floor(start.y + 1e-6), z: Math.floor(start.z) } }, {}, `walking to the window's takeoff`);
        if (!step.ok && /^(stopped|interrupted|replaced)$/.test(step.reason ?? '')) return { ok: false, reason: 'interrupted' };
        await settle();
      }
      const here = position();
      if (!here) return r;
      let plan = go.plan;
      let stretch = go.stretch;
      let from = start;
      const off = Math.hypot(here.x - start.x, here.y - start.y, here.z - start.z);
      if (off > WAY_START_OFF) {
        // (the plan was proven from the takeoff cell's middle: from here it is proven again, its seconds counted against the window)
        const again = await proveWayWindow(go.w, { ...here });
        const pr = wayProven(again.plan, go.w.win);
        const m = wayMobs(here, { x: go.w.win.end.x, z: go.w.win.end.z, feet: go.w.win.end.y }, mobsAt(here), mobsOn());
        const g = wayGate({ walkS: price(go.w.start, go.w.land), flyS: again.plan.ticks / 20, proofS: again.plan.ms / 1000, rockets: again.plan.rockets, loose: again.loose, overS: WAY_OVER_S + m.priceS });
        if (!pr.ok || m.refuse || !g.take) {
          log.info(`fly: the walk to ${name} stopped ${off.toFixed(1)} off the window's start; proven again from there: ${!pr.ok ? pr.why : m.refuse ?? g.line}; walking on`);
          continue;
        }
        plan = again.plan;
        stretch = again.stretch;
        from = { ...here };
      }
      const m = wayMobs(here, { x: go.w.win.end.x, z: go.w.win.end.z, feet: go.w.win.end.y }, mobsAt(here), mobsOn());
      if (m.refuse) {
        log.info(`fly: the walk to ${name} stopped for a window: ${m.refuse}; walking on`);
        continue;
      }
      log.info(`fly: the walk to ${name} stopped at ${cellLine(here)} for a window under the roof to ${cellLine(go.w.win.end)} (${go.w.win.blocks.toFixed(0)} blocks, ${plural(go.w.win.goals.length, 'goal')}, ${go.w.win.width} x ${go.w.win.height}, margin ${go.w.win.margin}; ${go.line})`);
      const out = await flyWayWindow(wiring, go.w.win, `to ${cellLine(go.w.win.end)}`, plan, from, stretch);
      windows++;
      if (out.ok) landed++;
      else scout.bailed();
      log.info(`fly: window ${windows} of the walk to ${name} ${out.ok ? 'landed' : `ended (${out.reason ?? '?'}${out.bailed ? ', bailed out' : ''})`} at ${cellLine(out.at ?? loop.state.pos)}, ${out.rockets ?? 0} rockets; ${landed} of ${windows} landed`);
      const h = world.self.health;
      if (h !== undefined && (h <= 0 || h < CORRIDOR_HEALTH_MIN)) unsafe = true;
      if (h !== undefined && h <= 0) return { ok: false, reason: 'died' };
      // (the owner's !stop, a death's drop: the trip ends; the guard's pause does not end a window, it waits)
      if (!out.ok && /^(stopped|interrupted|replaced)$/.test(out.reason ?? '')) return { ok: false, reason: 'interrupted' };
    }
  };
  /**
   * Track FR2 (F4): the trip readiness's rockets before the flight is decided: when the trip to `to` would craft them from
   * what is carried (the rockets' trip stock, RocketsController.tripRun), they are crafted first, so the decision sees them.
   * A `!goto` said `walking ..., not flying: no firework rockets` and crafted 66 half a second later in its readiness.
   * The readiness in the walk's own process finds nothing left to do. Not while another process has the body (a chore
   * with a chest window open): the readiness crafts them as before, and the walk's line says so (craftsFirst).
   */
  let readyGen = 0;
  const rocketsFirst = async (to: Vec3): Promise<void> => {
    const stock = pve.tripStocks?.find((s) => s.name === 'rockets');
    if (!stock || controller.active || processes.active || (pve as { combat?: { target?: unknown } }).combat?.target || !stock.needed(to)) return;
    const mine = ++readyGen;
    try {
      await stock.run(() => mine === readyGen, to);
    } catch (e) {
      log.warn(`fly: the rockets before the trip: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  // (Track FR6: each a trip a stop ends between any two of its steps, core/trip-stop.ts)
  pve.walk = (goal: Goal, opts: GotoOptions = {}, label?: string): Promise<SkillResult> => {
    if (goal.type !== 'block') return walk0(goal, opts, label);
    // (Track XP2: a trip's own start may mend the elytra first; a walk that is a step of a trip, not)
    const start = !tripRuns.inside();
    return tripRuns.run(label?.replace(/^walking (to )?/, '') ?? fmt(goal.p), () => owned(label ?? 'a walk', () => tripWalk(goal, opts, label, start))); // (Track RF11: the trip owns the body throughout)
  };
  /** pve.walk to a block (a trip: it may fly; above). `start`: the trip's own start (Track XP2: it may mend first). */
  const tripWalk = async (goal: Extract<Goal, { type: 'block' }>, opts: GotoOptions, label: string | undefined, start = false): Promise<SkillResult> => {
    const name = label?.replace(/^walking (to )?/, '') ?? fmt(goal.p);
    // a walk that starts where a landing probe of this trip's goal started (the cell the flight landed on)
    // walks the probe's whole way (GotoOptions.way), read when the walk starts
    const plain = () => {
      const at = position();
      const way = at && !opts.way ? wayFromHere(foundWays, at, goal.p, Date.now()) : undefined;
      if (way) log.info(`walk: from the landing cell along the landing probe's way (${plural(way.length, 'node')}, ${pathBlocks(way).toFixed(1)} blocks)`);
      // with `flyCaveWindows` the stretches of the way a proven window is faster on are flown
      if (way && wayWindowsOn()) return wayWalk(goal, opts, label, way);
      return walk0(goal, way ? { ...opts, way } : opts, label);
    };
    // the walk, and a glide down when it finds no way to a goal far below
    const walkOrGlide = async (): Promise<SkillResult> => glideFallback(await plain(), goal.p, name, 1, plain);
    const legWalk: LegWalk = (leg, o) => walk0(leg, { ...opts, ...o }, `walking to ${name} (to open sky)`, LEG_ONWARD);
    const air = await takeOver(goal.p, name, 1, false);
    if (air) {
      tripRuns.mayFly(); // (Track FR6: `!fly stop` ends it)
      return afterTakeOver(air, () => pve.walk(goal, opts, label), plain);
    }
    await rocketsFirst(goal.p); // (F4: the readiness's rockets first, then the decision)
    const f = await tripFly(goal.p, name, 1, start ? { mend: true } : {}); // a refusal says why (sayWalk)
    // a walk that does not fly looks for a takeoff again on the way
    if (!f) return watchWalk(() => goal.p, name, 1, plain, plain, legWalk).then((r) => glideFallback(r, goal.p, name, 1, plain));
    tripRuns.mayFly(); // (Track FR6: a walk that decided a flight, a takeoff site or a walk out: `!fly stop` ends it)
    const r = await runAuto(f, () => goal.p, name, 1, f.kind === 'walk_out' ? walkOrGlide : plain, legWalk);
    // the walk out found no way and no glide down was found: a floor the walk reaches, last
    return f.kind === 'walk_out' ? floorFallback(r, f.roof, goal.p, name, 1, plain, legWalk) : r;
  };
  // ---- the elytra flee (docs/dev/pve.md "The elytra flee"; decisions/0086) ----------------------------------
  /** The head room over the body: no loaded solid from the head up to FLEE_FLY.headroom over the feet (the cheap look; the takeoff's simulation decides). */
  const fleeRoof = (from: Vec3): number | undefined => {
    const x = Math.floor(from.x);
    const z = Math.floor(from.z);
    const y0 = Math.floor(from.y + 1e-6);
    for (let y = y0 + 2; y <= y0 + FLEE_FLY.headroom; y++) if (cell(x, y, z) === true) return y - y0;
    return undefined;
  };
  /**
   * Why a flee cannot take off where the body stands (undefined: it can): a flight already in the air, another dimension,
   * the kit (the elytra, FLEE_FLY.rockets loose rockets: the fireworks box is not opened in a flee), water, a roof.
   */
  const fleeReady = (): string | undefined => {
    if (fleeTrip) return 'a flee is on its way';
    if (controller.active) return 'a flight is in the air';
    if (dim() !== OVERWORLD) return 'not in the overworld';
    const from = position();
    if (!from) return 'position unknown';
    const k = readKit(inv, memory());
    const ready = kitReady(k, d.settings.get('toolWearLimit'));
    if (!ready.ok) return ready.line.replace(/^fly: /, '');
    if (k.rockets < FLEE_FLY.rockets) return `${k.rockets} rockets at hand (a flee needs ${FLEE_FLY.rockets})`;
    if (loop.state.inWater || loop.state.inLava) return 'in water';
    const roof = fleeRoof(from);
    if (roof !== undefined) return `a roof ${roof} over the feet (a takeoff needs ${FLEE_FLY.headroom} open)`;
    return undefined;
  };
  /**
   * The flee's destination: home when it lies FLEE_FLY.homeMin to homeMax away, no hostile round the body stands on the
   * way to it (flee.ts fleeHomeClear) and none is known within FLEE_FLY.safe of it; else a point FLEE_FLY.far away, on the bearing away from the hostiles first and then round from
   * it (flee.ts fleeBearings), the first whose column is not known to be water or lava. Its ground is found in flight (the
   * landing search with the look at hostiles), so the takeoff waits for nothing.
   */
  const fleeGoal = (from: Vec3, mobs: readonly LandMob[]): { goal: Vec3; label: string; yaw: number } => {
    const away = fleeAway(from, mobs, loop.command.yaw);
    const h = task.home?.get();
    if (h) {
      const dHome = hdist(from, h);
      if (dHome >= FLEE_FLY.homeMin && dHome <= FLEE_FLY.homeMax && fleeHomeClear(from, h, mobs) && landMobsNear(world.entities.values(), pve.mobs, h, FLEE_FLY.safe).length === 0) return { goal: feetCellOf(h), label: 'home', yaw: away };
    }
    // `healHome`: with a home, the landing keeps the chain of flees near it (flee.ts fleeToward)
    const landOk = (x: number, z: number): boolean => {
      const top = skyTop(x, z);
      return !(top !== undefined && (wetAbove(x, z, top) || isHazardName(world.blockAt({ x, y: top, z })?.name ?? '')));
    };
    const toward = h && ((pve as { rules?: { healHome?: boolean } }).rules?.healHome ?? true) ? fleeToward(from, away, h, landOk) : undefined;
    if (toward) {
      const top = skyTop(toward.x, toward.z);
      log.info(`fly: elytra flee lands ${toward.far} blocks off at heading ${Math.round(toward.yaw)}: ${toward.why}`);
      return { goal: { x: toward.x, y: top !== undefined ? top + 1 : Math.floor(from.y), z: toward.z }, label: 'safe ground', yaw: away };
    }
    for (const yaw of fleeBearings(away)) {
      const x = Math.floor(from.x - Math.sin((yaw * Math.PI) / 180) * FLEE_FLY.far);
      const z = Math.floor(from.z + Math.cos((yaw * Math.PI) / 180) * FLEE_FLY.far);
      const top = skyTop(x, z);
      if (top !== undefined && (wetAbove(x, z, top) || isHazardName(world.blockAt({ x, y: top, z })?.name ?? ''))) continue;
      return { goal: { x, y: top !== undefined ? top + 1 : Math.floor(from.y), z }, label: 'safe ground', yaw: away };
    }
    return { goal: { x: Math.floor(from.x - Math.sin((away * Math.PI) / 180) * FLEE_FLY.far), y: Math.floor(from.y), z: Math.floor(from.z + Math.cos((away * Math.PI) / 180) * FLEE_FLY.far) }, label: 'safe ground', yaw: away };
  };
  /**
   * The elytra flee: a real flight, asked for by the guard (tasks/pve.ts). What a player does: jump, open the wings, a
   * rocket. The takeoff is the jump along the first heading away from the hostiles whose simulated climb is clear (flee.ts
   * fleeHeadings), else straight up the column over the body, else along any heading; none: no flee (a roof, a canopy), and
   * the other floors stay in charge. The flight never lands for low health, its landing is searched with the look at
   * hostiles, and it places no block. Resolves with what happened.
   */
  const flee = async (why: string): Promise<FleeFlight> => {
    const t0 = Date.now();
    const no = (reason: string): FleeFlight => ({ ok: false, flew: false, reason, line: `no elytra flee: ${reason}`, seconds: (Date.now() - t0) / 1000 });
    const not = fleeReady();
    if (not) return no(not);
    const from = position()!;
    const trip: NonNullable<typeof fleeTrip> = { cancelled: false };
    fleeTrip = trip;
    try {
      const mobs = landMobsNear(world.entities.values(), pve.mobs, from, FLEE_FLY.scan);
      const g = fleeGoal(from, mobs);
      const goalTarget: FlyTarget = { x: g.goal.x + 0.5, z: g.goal.z + 0.5, top: g.goal.y, half: 2, label: g.label };
      const k = readKit(inv, memory());
      const cz = cruiseHeight(from, goalTarget, skyTop, { clearance: d.settings.get('flyClearance'), margin: d.settings.get('flyMargin'), maxClimb: d.settings.get('flyMaxClimb') });
      const sky = skyHere(from, goalTarget);
      let tk: { takeoffYaw?: number; vertical?: number } | undefined;
      if (sky.ok) {
        const r = await jumpTakeoff(simDeps(true), from, goalTarget, simOptions(cz.y), k.rockets, fleeHeadings(g.yaw, 90));
        if (r.yaw !== undefined) tk = { takeoffYaw: r.yaw };
      }
      tk ??= await verticalFor(from, goalTarget, k.rockets, true);
      if (!tk && sky.ok) {
        const r = await jumpTakeoff(simDeps(true), from, goalTarget, simOptions(cz.y), k.rockets, fleeHeadings(g.yaw + 180, 60));
        if (r.yaw !== undefined) tk = { takeoffYaw: r.yaw };
      }
      if (!tk) return no(sky.ok ? 'no clear climb from here on any heading, none straight up' : sky.line.replace(/^fly: /, ''));
      if (trip.cancelled) return no('cancelled before the takeoff');
      if (controller.active) return no('a flight is in the air');
      // the goal held high: its landing is looked for from the air (tasks/process/fly.ts watchLanding), so the takeoff waits for no search
      const target: FlyTarget = { ...goalTarget, hold: true, goal: g.goal, ...tk };
      supersede();
      const p = start(target, { flee: true });
      trip.p = p;
      log.warn(`fly: elytra flee (${why}): ${tk.vertical !== undefined ? `straight up ${tk.vertical}, then heading ${Math.round(tk.takeoffYaw ?? 0)}` : `a jump heading ${Math.round(tk.takeoffYaw ?? 0)}`} to ${g.label} ${g.goal.x} ${g.goal.y} ${g.goal.z} (${Math.round(hdist(from, goalTarget))} blocks; ${landMobsSaid(mobs, from) ?? 'no hostile known'}; ${Date.now() - t0} ms to the takeoff's start)`);
      const r = await p.result;
      const at = r.report?.landedAt ?? position();
      const flew = r.report !== undefined && r.report.ticks > 0 && r.report.reason !== 'no_glide' && r.report.reason !== 'no_elytra' && r.report.reason !== 'in_water';
      const landed = flew && (r.ok || r.reason === 'landed_off' || r.reason === 'roof' || r.reason === 'no_landing' || r.reason === 'stopped' || r.reason === 'no_rockets');
      const near = at ? landMobsNear(world.entities.values(), pve.mobs, at, FLEE_FLY.scan) : [];
      const nearest = at ? near.reduce((m, h) => Math.min(m, Math.hypot(h.x - at.x, h.z - at.z)), Infinity) : Infinity;
      const line = flew
        ? `elytra flee: ${landed ? 'landed' : `ended (${r.reason ?? '?'})`}${at ? ` at ${Math.floor(at.x)} ${Math.floor(at.y)} ${Math.floor(at.z)}, ${Math.round(hdist(from, at))} blocks from where it began` : ''} after ${r.seconds} s, ${r.report?.rockets ?? 0} rockets; ${Number.isFinite(nearest) ? `the nearest hostile ${nearest.toFixed(0)} off` : 'no hostile known near'}`
        : `no elytra flee: ${r.reason ?? 'the takeoff failed'}`;
      log.warn(`fly: ${line}`);
      return { ok: landed, flew, ...(landed ? {} : { reason: r.reason ?? 'failed' }), line, seconds: (Date.now() - t0) / 1000, ...(at ? { landedAt: { ...at } } : {}), ...(flew ? { moved: at ? hdist(from, at) : 0, rockets: r.report?.rockets ?? 0, nearest } : {}) };
    } catch (e) {
      return no(e instanceof Error ? e.message : String(e));
    } finally {
      if (fleeTrip === trip) fleeTrip = undefined;
    }
  };
  /** Cancel the elytra flee: before the takeoff it is dropped; in the air it lands on the nearest safe ground (clear of creepers). */
  const cancelFlee = (): boolean => {
    const trip = fleeTrip;
    if (!trip) return false;
    trip.cancelled = true;
    const p = trip.p;
    if (p && !p.land('stopped') && !p.done) processes.stop(p, 'stopped');
    return true;
  };

  // the trips home the bot makes by itself (dawn, respawn, after a guard fight, after a food or branch mining job): they
  // fly too, over flyMin, as the low-priority home return (the owner: far from home it walked the whole way back)
  const returnHome0 = pve.returnHome.bind(pve);
  // (Track FR6: a trip a stop ends between its steps, as `!goto`'s)
  pve.returnHome = (why: string, opts: { timeoutTicks?: number; ifIdle?: boolean; walkMax?: number } = {}): Promise<SkillResult> => tripRuns.run('home', () => homeTrip(why, opts), { flies: true });
  const homeTrip = async (why: string, opts: { timeoutTicks?: number; ifIdle?: boolean; walkMax?: number }): Promise<SkillResult> => {
    const h = task.home?.get();
    if (!h || controller.active) return returnHome0(why, opts);
    const busy = (): boolean => !!opts.ifIdle && processes.userProcesses().length > 0;
    if (busy()) return { ok: false, reason: 'busy' };
    const goal = feetCellOf(h);
    // Track RF11: a trip home that flies owns the body from its decision to its end (the flight, then the walk in); one
    // that walks is the walk home alone, as before (a chore may still take the body from it)
    const release = (processes as { own?: (why: string) => () => void }).own?.(`the trip home (${why})`);
    let ended!: () => void;
    if (release) tripOwn(release, new Promise<void>((r) => (ended = r))); // (Track FR6: a stop releases the hold at once)
    try {
      // decision 0168: a trip home farther than `walkMax` (after a respawn) is flown or not made: nothing says it walks,
      // and the reason it cannot fly is the answer (the caller says it)
      const from = position();
      // Track RF62: every trip home the bot makes by itself walks at most JOB_HOME_MAX unless the caller bounds it itself
      const walkMax = opts.walkMax ?? JOB_HOME_MAX;
      const homeFar = from ? hdist(from, { x: goal.x + 0.5, z: goal.z + 0.5 }) : 0;
      if (from && homeFar > walkMax) {
        declined = undefined;
        const far = await autoFly(goal, 'home', 1, { site: false, quiet: true, auto: true });
        // (Track FR5: a flight to a stop on the way that leaves more than walkMax to walk is no flight home)
        const left = far?.kind === 'fly' && far.part !== undefined ? homeFar - far.part : 0;
        if (left > walkMax) declined = `the elytra covers about ${far?.kind === 'fly' ? far.part : 0} blocks of the way, and the rest is ${plural(Math.round(left), 'block')} of walk`;
        if (far?.kind !== 'fly' || controller.active || left > walkMax) {
          const no = far?.kind === 'walk_out' ? far.roof.replace(/^fly: /, '').replace(/; walk outside first$/, '') : (declined ?? (d.settings.get('autoFly') ? 'no flight was found' : 'autoFly is off'));
          declined = undefined;
          // (the respawn's caller says its own line; a job's trip home says once why the bot stays)
          if (opts.walkMax === undefined) pve.homeTooFar(why, homeFar, walkMax, no);
          return { ok: false, reason: `cannot fly: ${no}` };
        }
        if (busy()) return { ok: false, reason: 'busy' };
        if (tripRuns.stopped()) return STOPPED;
        tripRuns.mayFly();
        tripRuns.stage('flying');
        for (const p of processes.find('home')) processes.stop(p, 'replaced');
        log.info(`${why}: flying home to ${goal.x} ${goal.y} ${goal.z} (${far.line})`);
        const r = await start(far.target, { home: true }).result;
        return await afterFlight(r, () => returnHome0(why, { ...opts, ifIdle: false }));
      }
      const f = await tripFly(goal, 'home', 1, { site: false, quiet: true, auto: true }); // a refusal says why (sayWalk)
      // (and a closed sky, which the trip home does not walk out of: said too)
      if (f?.kind === 'walk_out') {
        declined = f.roof.replace(/^fly: /, '').replace(/; walk outside first$/, '');
        sayWalk('home', goal);
      }
      if (f?.kind !== 'fly' || controller.active) {
        release?.();
        return await returnHome0(why, opts);
      }
      if (busy()) return { ok: false, reason: 'busy' }; // a command came while the landing was looked for
      if (tripRuns.stopped()) return STOPPED;
      tripRuns.mayFly();
      tripRuns.stage('flying');
      for (const p of processes.find('home')) processes.stop(p, 'replaced');
      log.info(`${why}: flying home to ${goal.x} ${goal.y} ${goal.z} (${f.line})`);
      const r = await start(f.target, { home: true }).result;
      return await afterFlight(r, () => returnHome0(why, { ...opts, ifIdle: false }));
    } finally {
      ended?.();
      release?.();
    }
  };
  const come0 = pve.come.bind(pve);
  pve.come = (name: string, o: { urgent?: boolean } = {}): Promise<SkillResult> => tripRuns.run(name, () => comeTrip(name, o));
  const comeTrip = async (name: string, o: { urgent?: boolean }): Promise<SkillResult> => {
    const playerBlock = (): Vec3 | undefined => {
      const feet = pve.playerFeet(name);
      return feet ? feetCellOf(feet) : undefined;
    };
    const block = playerBlock();
    const plain = (): Promise<SkillResult> => (tripRuns.stopped() ? Promise.resolve(STOPPED) : come0(name, o));
    if (!block) return plain();
    // (Track RF11: the trip owns the body throughout)
    return owned(`coming to ${name}`, async () => {
      const air = await takeOver(block, name, 2, false);
      if (air) {
        tripRuns.mayFly();
        return afterTakeOver(air, () => pve.come(name, o), plain);
      }
      await rocketsFirst(block); // (F4)
      const f = await tripFly(block, name, 2); // a refusal says why (sayWalk)
      const legWalk: LegWalk = (leg, lo) => walk0(leg, lo ?? {}, `walking to ${name} (to open sky)`, LEG_ONWARD);
      if (!f) return watchWalk(playerBlock, name, 2, plain, plain, legWalk).then((r) => glideFallback(r, block, name, 2, plain));
      tripRuns.mayFly();
      return runAuto(f, playerBlock, name, 2, plain, legWalk);
    });
  };


  // ---- status ----------------------------------------------------------------------------------
  const baseLine = task.statusLine?.bind(task);
  task.statusLine = () => {
    const s = control.state();
    return { ...(baseLine?.() ?? { task: task.name }), ...(s.phase ? { flying: s.phase } : {}), ...(s.gliding ? { gliding: 'yes' } : {}) };
  };
  const stop = task.stop.bind(task);
  task.stop = () => {
    controller.dispose();
    void routeClient.stop(); // the route worker
    stop();
  };

  // ---- commands ----------------------------------------------------------------------------------
  /** The goal of `!fly`: a block (x y z, a waypoint, home) or a player, the half width of an exact landing on it, the label. */
  interface FlyGoal {
    goal: Vec3;
    half: number;
    label: string;
    player?: string;
  }
  const targetOf = (args: readonly string[], senderName: string | undefined): FlyGoal | { error: string } => {
    if (args.length === 3) {
      const p = d.parseBlock(args);
      if (!p) return { error: 'usage: !fly <x y z> | <waypoint> | <player> | home' };
      return { goal: { x: p.x, y: p.y, z: p.z }, half: 1, label: `${p.x} ${p.y} ${p.z}` };
    }
    if (args.length !== 1) return { error: 'usage: !fly <x y z> | <waypoint> | <player> | home | stop | status | box [<slot>]' };
    const what = args[0]!;
    if (what.toLowerCase() === 'home') {
      const h = task.home?.get();
      if (!h) return { error: 'fly: no home set (!home set)' };
      return { goal: feetCellOf(h), half: 2, label: 'home' };
    }
    const w = waypointStoreOf(task)?.get(what);
    if (w) {
      const g = waypointGoal(w);
      if (g.type !== 'block') return { error: `fly: waypoint ${w.name} has no height; set it again where you stand` };
      return { goal: { x: g.p.x, y: g.p.y, z: g.p.z }, half: 1, label: w.name };
    }
    const name = what.toLowerCase() === 'me' ? senderName : what;
    const feet = name ? pve.playerFeet(name) : undefined;
    if (feet && name) return { goal: feetCellOf(feet), half: 2, label: name, player: name };
    return { error: `fly: no waypoint or player "${what}" (!wp list; a player must be in sight or on the locator bar)` };
  };

  // the corridor trip's ports (chat/commands-corridor.ts): the cruise as `!fly` builds it (an exact cell), the
  // navigator's own walk, the live model, the route grid and the worker's planner
  const corridorSky = async (cell: Vec3, label: string, hint?: SkyHint): Promise<StepOutcome> => {
    const from = position();
    if (!from) return { ok: false, reason: 'position unknown' };
    const k = readKit(inv, memory());
    // (the sky check and the cruise height are measured from the rim over a cell under an opening)
    const aim: LandingTarget = { x: cell.x + 0.5, z: cell.z + 0.5, top: cell.y, half: 1, ...(hint?.rim !== undefined ? { rim: hint.rim } : {}) };
    // Track FR7: a cruise the elytra does not cover is not started (a FlyProcess its preparation refuses, `job fly
    // failed`): the corridor walks the stretch instead (executor.ts skyStretch, `refused`)
    const cover = coverOf(k, hdist(from, aim), skyTop(cell.x, cell.z) === undefined);
    if (!cover.ok) return { ok: false, reason: `fly: ${tripCoverLine(cover, hdist(from, aim))}`, at: from, refused: 'elytra' };
    const tk = await takeoffFor(from, aim, skyHere(from, aim), flightRockets(k));
    if ('refuse' in tk) return { ok: false, reason: tk.refuse, at: from };
    const f = await planFlight(from, cell, label, 1, true, hint);
    Object.assign(f.target, tk);
    if (controller.active) return { ok: false, reason: 'already flying', at: from };
    const r = await start(f.target, { leg: false }).result;
    for (let i = 0; i < 40 && Math.hypot(loop.state.vel.x, loop.state.vel.z) > 0.003; i++) await loop.waitTicks(1);
    const rep = r.report;
    // (Track FR7: the preparation's ask, with the landing and the cruise known, refused it on the ground: walked too)
    const refused = !r.ok && isTripCoverLine(r.reason);
    return { ok: r.ok, ...(r.ok ? {} : { reason: r.reason ?? 'failed' }), at: { ...loop.state.pos }, rockets: rep?.rockets ?? 0, corrections: rep?.corrections ?? 0, held: rep?.held ?? 0, ...(refused ? { refused: 'elytra' as const } : {}) };
  };
  const corridorWiring = (): CorridorWiring => ({
    task,
    loop,
    queue: (n, p) => d.conn.queue(n as never, p as never),
    inventory: inv,
    hotbar: pve.hotbar,
    entities: world.entityTracker,
    memory,
    kitOps,
    processes,
    // no refill under a roof with a hostile this near (feet to feet), and the refill's lines to the owner
    hostile: () => {
      const at = loop.state.pos;
      const m = landMobsNear(world.entities.values(), pve.mobs, at, REFILL_MOB_REACH).map((x) => ({ x, d: Math.hypot(x.x - at.x, x.y - at.y, x.z - at.z) })).filter((x) => x.d <= REFILL_MOB_REACH).sort((a, b) => a.d - b.d)[0];
      return m ? `a ${m.x.type} ${m.d.toFixed(1)} blocks away` : undefined;
    },
    say: (m) => d.chat.say(m),
    // the live model, else what the world cache saw (a mouth at the edge of the loaded chunks); the windows are cut by `loaded`.
    // water is an obstacle to the flight (`solid`: no window through or into a pool), the real solids are its floors
    solid: (x, y, z) => {
      const b = world.blockAt({ x, y, z });
      if (b) return b.solid || ROUTE_LIQUIDS.has(b.name);
      const c = world.cache?.blockAt(x, y, z);
      return c ? c.solid || ROUTE_LIQUIDS.has(c.name) : undefined;
    },
    floor: (x, y, z) => world.blockAt({ x, y, z })?.solid ?? world.cache?.blockAt(x, y, z)?.solid,
    // (Track FR3: the walk's own rule, so a leg's end on a slab, a carpet or an enchanting table stays that cell)
    stand: (x, y, z) => {
      const f = skills.nav.grid.stand(x, y, z);
      return f === undefined ? undefined : !Number.isNaN(f);
    },
    loaded: (cx, cz) => typeof world.isLoaded !== 'function' || world.isLoaded(cx, cz),
    dim,
    health: () => world.self.health, // hotfix 2026-11-06: a death or low health ends the trip
    ...((world.chunks as Partial<typeof world.chunks> | undefined)?.onColumnLoaded ? { columnLoaded: (fn: (cx: number, cz: number) => void) => world.chunks.onColumnLoaded(fn) } : {}),
    grid: routeGrid,
    plan: routePlanner,
    flySky: corridorSky,
    // (each walk a step of the trip: a failed one notifies only when the trip gives up after it; one note a trip, told
    // as the `!fly` typed: Track FR3, W1)
    walk: async (cell, label, onward) => {
      const r = await walk0({ type: 'block', p: cell }, {}, label, onward, 'fly');
      return { ok: r.ok, ...(r.ok ? {} : { reason: r.reason ?? 'failed' }), at: { ...loop.state.pos } };
    },
    log,
  });
  // the cave style on a corridor trip when `flyCave on` (powered flight underground, the style's windows and
  // rules); off: today's trip (the underground stretches walked)
  const caveOn = (): boolean => String(d.settings.get('flyCave')) === 'on';
  const tripStyle = (): TripStyle => {
    // (with `flyKitBurn` the windows' trackers and their proofs plan on the burn of the rockets at hand)
    const kit = openBurn();
    if (caveOn()) return { executor: caveExecutorOptions(true), stretch: (w) => (kit ? { ...caveStretchOptions(w), kit } : caveStretchOptions(w)), prove: { maxMs: CAVE_STYLE.proveMs, maxNodes: CAVE_STYLE.proveNodes } };
    return { executor: caveExecutorOptions(false), ...(kit ? { stretch: () => ({ kit }) } : {}) };
  };
  /** A cell is covered (no open sky over it): the column's top is at or over it; unknown counts as covered. */
  const coveredCell = (cell: Vec3): boolean => {
    const top = skyTop(cell.x, cell.z);
    return top === undefined || top >= cell.y;
  };
  /** `!fly via <wp> ...` / `!fly route <prefix> [noshortcut]`: the waypoints as a corridor (skills/fly/cave/route.ts). */
  const flyRoute = async (args: readonly string[], reply: (s: string, tag?: TagLike) => void): Promise<void> => {
    const store = waypointStoreOf(task);
    if (!store) {
      reply('fly: no waypoints here');
      return;
    }
    const pointOf = (w: { name: string; x: number; y: number | null; z: number }): RoutePoint | undefined => (w.y === null ? undefined : { name: w.name, cell: { x: w.x, y: w.y, z: w.z } });
    let points: RoutePoint[];
    let label: string;
    let shortcut: RoutePoint | undefined;
    if (args[0] === 'via') {
      const names = args.slice(1);
      if (names.length < 1) {
        reply('usage: !fly via <waypoint> <waypoint> ... (fly them in order; the corridor between them is the plan)');
        return;
      }
      const pts: RoutePoint[] = [];
      for (const n of names) {
        const w = store.get(n);
        const p = w ? pointOf(w) : undefined;
        if (!p) {
          reply(w ? `fly: waypoint ${w.name} has no height; set it again where you stand` : `fly: no waypoint "${n}" (!wp list)`);
          return;
        }
        pts.push(p);
      }
      points = pts;
      label = `via ${pts.map((p) => p.name).join(' ')}`;
    } else {
      const prefix = args[1];
      if (!prefix) {
        reply('usage: !fly route <prefix> [noshortcut] (flies <prefix>_start, <prefix>_1 .. <prefix>_N, <prefix>_end; a <prefix>_shortcut is taken when the planner proves it clean)');
        return;
      }
      const named = store.list().map(pointOf).filter((p): p is RoutePoint => p !== undefined);
      const route = orderedRoute(prefix, named);
      if (!route) {
        reply(`fly: no route ${prefix} (needs ${prefix}_start and ${prefix}_end; !wp list)`);
        return;
      }
      points = route;
      label = `route ${prefix} (${plural(route.length, 'waypoint')})`;
      if (!args.slice(2).some((a) => a.toLowerCase() === 'noshortcut')) shortcut = named.find((p) => p.name.toLowerCase() === `${prefix}_shortcut`.toLowerCase());
    }
    const k = readKit(inv, memory());
    const ready = kitReady(k, d.settings.get('toolWearLimit'), supplyOf(d.task)?.carried(ROCKET) ?? 0);
    if (!ready.ok) {
      reply(ready.line);
      return;
    }
    if (controller.active) {
      reply('fly: already flying');
      return;
    }
    const on = caveOn();
    const w = corridorWiring();
    if (shortcut) {
      // the optional waypoint: taken only when the planner proves the stretch through it clean with margin (the worker's search, a generous budget)
      if (!on) reply(`fly: ${shortcut.name} is skipped (flyCave is off: nothing is flown underground)`);
      else {
        const { points: short, branch } = shortcutRoute(points, shortcut);
        reply(`fly: proving the shortcut ${shortcut.name} from ${branch.name} on the model (a few seconds)`);
        const proof = await proveShortcutInWorker(w.grid, [branch.cell, shortcut.cell, short[short.length - 1]!.cell], { style: CAVE_STYLE, ...(openBurn() ? { kit: openBurn()! } : {}) }).catch((e: unknown) => ({ proven: false, windows: 0, lines: [], reason: e instanceof Error ? e.message : String(e) }));
        for (const line of proof.lines) log.info(`fly: shortcut ${shortcut.name}: ${line}`);
        if (proof.proven) {
          points = short;
          reply(`fly: the shortcut ${shortcut.name} from ${branch.name} is proven clean (${proof.windows} window${proof.windows === 1 ? '' : 's'}): taking it`);
        } else reply(`fly: the shortcut ${shortcut.name} is not proven (${proof.reason ?? '?'}): flying the full route`);
      }
    }
    const provider = new WaypointProvider(points, { covered: coveredCell, dim: dim() });
    const last = points[points.length - 1]!;
    reply(`flying ${label}${on ? ' (cave style)' : ' (flyCave off: walking underground)'}; ${kitLine(k)}`, 'normal');
    const r = await runCorridorTrip(w, provider, last.cell, last.name, tripStyle());
    reply(corridorEndLine(r, last.name), END_LINE);
  };
  /** the `!fly` runs whose spare elytra pass was made, and what their refusal adds (the run after the pass). */
  const spareAsked = new WeakSet<object>();
  const spareTails = new WeakMap<object, string>();
  /** Track FR1: the `!fly` commands that crafted rockets before their takeoff (once a command), and how many. */
  const rocketsCrafted = new WeakMap<object, number>();
  const flyDef: Parameters<typeof d.chat.register>[0] = {
    name: 'fly',
    help: '<x y z> | <waypoint> | <player> | home | via <wp> ... | route <prefix> [noshortcut] | stop | status | box [<slot>] (fly there with the elytra and land on it; via / route: fly the waypoints in order, the cave stretches flown with flyCave on; stop: land now)',
    tier: 'more', // come and goto fly on their own; the front door keeps !come
    group: 'go',
    example: '!fly home',
    auto: 'come and goto fly by themselves over flyMin blocks (autoFly), landing on the nearest landable cell and walking the rest; the flight kit (elytra, rockets, the fireworks box) is never dropped, stashed or unloaded',
    run: (ctx) => {
      const { args, sender } = ctx;
      const sub = args[0]?.toLowerCase();
      let gen = flyGen;
      // (Track FR6: and the trip this chain runs in was not stopped: a `!stop` supersedes it as `!fly stop` does)
      const live = (): boolean => gen === flyGen && !tripRuns.stopped();
      const reply = (m: string, tag?: TagLike): void => {
        if (live()) ctx.reply(m, tag);
        else log.info(`fly: a superseded trip's line not said: ${m}`);
      };
      if (sub === 'stop') {
        const p = current;
        // Track FR6: the one stop of every trip (its next step starts nothing, its walk ends, a corridor trip stops after
        // its step in progress); a flight in the air lands and does its ground work (the chestplate)
        const stopped = stopTrips({ flying: true });
        gen = flyGen;
        if (p?.land('stopped')) {
          reply('landing');
          // the trip this stops says nothing more (no late line in a next trip, no walk on), so its landing is told
          // here, unless a newer trip supersedes this command too
          void p.result.then(
            (r) => {
              if (r.reason !== 'interrupted' && r.reason !== 'replaced') reply(flyEndLine(r), END_LINE);
            },
            () => undefined,
          );
        } else if (controller.active) {
          controller.landNow('stopped');
          reply('landing');
        } else if (stopped.lines.length) reply(`fly: stopped ${stopped.lines.join('; ')}`);
        else reply(stopped.corridor ? 'fly: the corridor trip stops after this step' : 'fly: not flying');
        return;
      }
      if (sub === 'status') {
        const k = readKit(inv, memory());
        const c = controller.status();
        const flight = c.active ? `; flying to ${current?.target.label ?? '?'}: ${c.phase}, ${c.distance !== undefined ? `${Math.round(c.distance)} blocks to go, ` : ''}${c.rockets} rockets used, ${c.goArounds} go-arounds` : current ? `; ${current.status().line}` : '';
        const worn = k.elytraLeft !== undefined && k.elytraLeft <= elytraWornLimit(d.settings.get('toolWearLimit'), k) ? (k.elytraMending ? ' (set aside to be mended: no flights)' : ' (worn: no flights)') : '';
        reply(`fly: ${kitLine(k, { renewals: true })}${worn}${memory().namedBoxSlot !== undefined ? `, box named: slot ${memory().namedBoxSlot}` : ''}${flight}`);
        // no fireworks box is said, and what the next flights would take against the rockets at hand
        reply(rocketsStatusLine(k, supplyOf(d.task)?.carried(ROCKET) ?? 0, d.settings.get('flyMin'), d.settings.get('fireworksMin'), flightEstimate));
        return;
      }
      if (sub === 'box') {
        const m = memory();
        const a = args[1];
        if (a === undefined) {
          const held = inv.selected;
          m.namedBoxSlot = held;
          reply(`fly: the fireworks box is the shulker box in slot ${held} (${inv.slots[held]?.name ?? 'empty now'})`);
          return;
        }
        if (a.toLowerCase() === 'none') {
          m.namedBoxSlot = undefined;
          reply('fly: no named box (any shulker box holding only fireworks counts)');
          return;
        }
        const slot = Number(a);
        if (!Number.isInteger(slot) || slot < 0 || slot > 35) {
          reply('usage: !fly box [<slot 0..35>|none]');
          return;
        }
        m.namedBoxSlot = slot;
        reply(`fly: the fireworks box is the shulker box in slot ${slot} (${inv.slots[slot]?.name ?? 'empty now'})`);
        return;
      }
      if (sub === 'via' || sub === 'route') {
        void owned(`flying ${args.join(' ')}`, () => flyRoute(args, reply)); // (Track RF11: the trip owns the body throughout)
        return;
      }
      const t = targetOf(args, sender.kind === 'player' ? sender.name : undefined);
      if ('error' in t) {
        reply(t.error);
        return;
      }
      // this trip supersedes the one before (its chain says nothing more; its corridor trip stops)
      gen = ++flyGen;
      stopCorridorTrip(task);
      // already in the air: the flight takes the new goal there (no landing first); after a landing it could not avoid, `!fly` again from the ground
      // (Track RF11: a trip owns the body from its start to its end, its steps and the moments between them)
      const trip = `flying to ${t.label}`;
      if (controller.active && current?.phase === 'flying') {
        void tripRuns.run(t.label, () => owned(trip, async () => {
          const p = await takeOver(t.goal, t.label, t.half, true);
          if (!p) {
            reply('fly: the flight is landing; try again once it stands', 'quiet');
            return;
          }
          const r = await p.result;
          if (!live()) return; // (Track FR6: stopped in the air: nothing after the landing)
          // (Track FR1: down out of rockets is a landing too: it was said as `roof` before, and walked)
          const landed = r.ok || r.reason === 'landed_off' || r.reason === 'roof' || r.reason === 'no_landing' || r.reason === 'no_rockets';
          if (!p.retargeted && landed) {
            void flyDef.run(ctx);
            return;
          }
          if (r.reason === 'interrupted' || r.reason === 'replaced') return;
          reply(flyEndLine(r), END_LINE);
          if (!landed || (r.ok && r.target.cell?.kind === 'goal' && r.report?.onTarget === true)) return;
          tripRuns.stage('walking the rest'); // (Track FR7, W8)
          const w = t.player ? await come0(t.player) : await walk0({ type: 'block', p: t.goal }, {}, `walking to ${t.label}`);
          if (w.ok) reply(`walked to ${t.label}`, 'normal');
          else if (w.reason !== 'interrupted') reply(`fly: landed, but the walk to ${t.label} failed (${w.reason ?? 'failed'})`, END_LINE);
        }), { flies: true });
        return;
      }
      // docs/dev/flight-kit.md "An elytra on hand": an elytra that does not cover the trip: a better one to hand is put
      // on first, then the command runs again (once); `spareTail` is what a refusal adds when none covers it
      const ec = elytraControlOf(task);
      const at = position();
      const ask = ec && at ? ec.ask(hdist(at, { x: t.goal.x + 0.5, z: t.goal.z + 0.5 })) : { act: false };
      if (ec && at && ask.act && !spareAsked.has(ctx)) {
        spareAsked.add(ctx);
        const mine = flyGen;
        void owned(trip, () =>
          ec.forTrip(hdist(at, { x: t.goal.x + 0.5, z: t.goal.z + 0.5 })).then(
            (r) => {
              spareTails.set(ctx, r.line ?? '');
              if (flyGen === mine) void flyDef.run(ctx);
            },
            () => {
              if (flyGen === mine) void flyDef.run(ctx);
            },
          ),
        );
        return;
      }
      const spareTail = spareTails.get(ctx) ?? ask.line ?? '';
      // Track FR1: rockets at hand under the flight's need (flightNeed) and the paper and gunpowder for more carried: they
      // are crafted here first, then the command runs again (once). Before, `!fly` took off on what it had and came down
      // out of rockets far from anything (bds-fly2: 4 rockets and 22 of each carried, 3 000 blocks, down 1 400 short)
      const at0 = position();
      if (at0 && !rocketsCrafted.has(ctx) && kitReady(readKit(inv, memory()), d.settings.get('toolWearLimit'), Infinity).ok) {
        const dist0 = hdist(at0, { x: t.goal.x + 0.5, z: t.goal.z + 0.5 });
        if (rocketsAtHand(readKit(inv, memory()), supplyOf(d.task)?.carried(ROCKET) ?? 0) < flightNeed(dist0) && (pve.tripStocks?.some((s) => s.name === 'rockets' && s.craftFor !== undefined) === true || vaultControlOf(d.task) !== undefined)) {
          rocketsCrafted.set(ctx, 0);
          const mine = flyGen;
          void owned(trip, () =>
            craftHere(dist0, () => flyGen === mine).then(
              (n) => {
                rocketsCrafted.set(ctx, n);
                if (flyGen === mine) void flyDef.run(ctx);
              },
              () => {
                if (flyGen === mine) void flyDef.run(ctx);
              },
            ),
          );
          return;
        }
      }
      const crafted = rocketsCrafted.get(ctx) ?? 0;
      const k = readKit(inv, memory());
      const ready = kitReady(k, d.settings.get('toolWearLimit'), supplyOf(d.task)?.carried(ROCKET) ?? 0);
      if (!ready.ok) {
        if (ready.reason === 'no_elytra' || ready.reason === 'elytra_worn') {
          reply(`${ready.line}${spareTail}`);
          return;
        }
        reply(ready.line);
        for (const line of supply.check(k, d.settings.get('fireworksMin'), d.settings.get('toolWearLimit'))) if (line !== ready.line) reply(line);
        return;
      }
      const from = position();
      if (!from) {
        reply('fly: position unknown');
        return;
      }
      const goalTarget: LandingTarget = { x: t.goal.x + 0.5, z: t.goal.z + 0.5, top: t.goal.y, half: t.half };
      const distance = hdist(from, goalTarget);
      if (dim() === NETHER && !ceilingClear(from, goalTarget)) {
        reply(`fly: the Nether ceiling is too low along the way to ${t.label} (walk: !goto)`);
        return;
      }
      // a trip the elytra does not cover is not started (a far goal: no elytra covers it, and the reply says so)
      // (Track FR5: unless a part of it worth a flight is covered: flown to a stop on the way, the rest walked, by the
      // automatic flight's way with `!fly`'s own rule below: coverShort)
      const cover = coverOf(k, distance);
      const partly = !cover.ok && !t.player && dim() === OVERWORLD && tripPart(k.elytraLeft, cover.limit, distance, k.elytraUnbreaking ?? 0, Math.max(d.settings.get('flyMin') + 1, partLeast(tripWalkS, tripFlyS))) !== undefined; // (Track FR8: a part worth a flight)
      // (Track XP2: or mending the elytra first at a source near here beats walking it: the same way, coverShort mends first)
      const mendable = !cover.ok && !partly && !t.player && dim() === OVERWORLD && mendWins(distance, wholeAsk(from, t.goal, k, distance, cover.need));
      if (!cover.ok && !partly && !mendable) {
        reply(`fly: ${tripCoverLine(cover, distance)}${spareTail} (walk: !goto)`);
        return;
      }
      // the plain flight (a takeoff, the cruise, the landing, the walk for the rest); also the corridor's fallback below
      // the rest of the trip after a plain flight's landing: with flyCave on and a covered goal (a cave), the corridor from
      // the landing (its windows fly underground; the Realm's trips from home flew the plain way, then walked the cave in);
      // else the walk. `said`: the corridor's own end line was given
      let said = false;
      // (`stood`: the flight ended standing along a learned entry, on the goal's cell or a step from it: the walk
      // for what is left, no corridor from here)
      const rest = async (stood = false): Promise<SkillResult> => {
        if (!live()) return { ok: false, reason: 'interrupted' };
        const prov = corridorProviderOf(task, skills.nav.coarseLayer);
        const top = skyTop(t.goal.x, t.goal.z);
        // Track FR7: the rest the elytra does not cover from here (after a part flight: FR5) is walked as `!goto`'s is
        // (the walk, re-checked for a later part on the way), never a corridor: its cruise legs are what the elytra
        // refuses (the Realm, round 11: one 1 265-block cruise refused five times, the trip gave up where it landed)
        const here = position();
        const covers = !here || coverOf(readKit(inv, memory()), hdist(here, goalTarget), top === undefined).ok;
        // Track FR8 (Realm round 12, W12): and only for a rest farther than CORRIDOR_MIN, the corridor trip's own floor
        // (corridorWanted): a `!fly home` landed 12 blocks from home under its roof and planned a 69-block corridor for 4 s
        // (`partial: search limit hit (4000 ms)`, then 2.5 s more from its end: the cache's cells count every block with a
        // box as solid, a closed door too (world/cache/classes.ts cellClassOf), so the ground search finds no way in through
        // one and sweeps its whole ellipse) before the navigator walked it (52 blocks); a rest that near is
        // the navigator's walk
        const far = !here || hdist(here, goalTarget) > CORRIDOR_MIN;
        if (!stood && covers && far && caveOn() && prov && (top === undefined || top >= t.goal.y)) {
          tripRuns.stage('following a corridor');
          const r = await runCorridorTrip(corridorWiring(), prov, t.goal, t.label, tripStyle());
          if (!noCorridorAtAll(r)) {
            said = true;
            reply(corridorEndLine(r, t.label), END_LINE);
            return r.ok ? { ok: true } : { ok: false, reason: r.reason ?? 'failed' };
          }
        }
        tripRuns.stage('walking the rest');
        return walk0({ type: 'block', p: t.goal }, {}, `walking to ${t.label}`, undefined, 'fly'); // (W1: its failure is the `!fly`'s)
      };
      // the trip by the automatic flight's way, asked with `!fly`'s own rocket rule: a takeoff site, the flight (Track
      // FR5: to a stop on the way when the elytra covers only a part), the rest walked and re-checked on the way
      const viaAuto = async (): Promise<void> => {
        const auto = await tripFly(t.goal, t.label, t.half, { own: true, mend: true }); // (Track XP2: a `!fly` may mend first)
        const w = auto ? await runAuto(auto, () => t.goal, t.label, t.half, rest, (leg, o) => walk0(leg, o ?? {}, `walking to ${t.label} (to open sky)`, LEG_ONWARD)) : await rest();
        if (said) return;
        if (w.ok) reply(`walked to ${t.label}`, END_LINE);
        else if (w.reason !== 'interrupted') reply(`fly: the trip to ${t.label} failed (${w.reason ?? 'failed'})`, END_LINE);
      };
      const plain = async (): Promise<void> => {
      const from = position();
      if (!from) {
        reply('fly: position unknown');
        return;
      }
      // no takeoff under a roof (the owner's indoor flight hit the ceiling three times)
      const sky = skyHere(from, goalTarget);
      // the same landing as goto / come (exact on the goal when it is landable, else a confirmed cell
      // near it, held high while its ground is not loaded), then the walk for the rest
      await (async () => {
        // a ledge takeoff where the jump is refused (an overhang, a blocked run) or the start is a small platform
        // (and the jump along a heading whose simulated climb is clear: trees, walls)
        const tk = await takeoffFor(from, goalTarget, sky, flightRockets(k));
        if ('refuse' in tk) {
          if (t.player) {
            reply(tk.refuse, 'quiet');
            return;
          }
          // under a roof (indoors at home): the goto's way, a walk to a takeoff site and the flight from there (pve.walk
          // is the flying walk: autoFly, the site, the re-check on the way), the walk for the rest when none is found
          // (Track FR3, W5: the rockets crafted for it above are said here, the flight's own line comes after the walk)
          reply(`${tk.refuse.replace(/^fly: /, '').replace(/; walk outside first$/, '')}: walking to a takeoff site for ${t.label}${crafted > 0 ? ` (crafted ${plural(crafted, 'rocket')} from the paper and gunpowder I carry)` : ''}`, 'normal');
          // Track FR2 (F2): asked with `!fly`'s own rocket rule (any rocket at hand; the rockets were crafted above when
          // short), the warning said with the flight's line when they are under the need (autoFly `warn`), and a refusal
          // said (tripFly): it was asked with the automatic rule, refused on the need unsaid and walked the whole way
          await viaAuto();
          return;
        }
        // nothing loose and the box's refill cannot be made here: the reason, not `flying to` and then the refusal
        const noRefill = refillRefusal(k);
        if (noRefill) {
          reply(noRefill, 'quiet');
          return;
        }
        // decision 0168: the health under the takeoff's floor: the reason alone (the FlyProcess would refuse it after `flying to`)
        const hurt = takeoffHealthWhy(world.self.healthKnown === false ? undefined : world.self.health, d.settings.get('fleeHealth'));
        if (hurt) {
          reply(`fly: ${hurt}`, 'quiet');
          return;
        }
        const f = await planFlight(from, t.goal, t.label, t.half, true);
        Object.assign(f.target, tk);
        if (controller.active) {
          reply('fly: already flying', 'quiet');
          return;
        }
        if (!live()) return; // (Track FR6: stopped while the flight was decided)
        tripRuns.stage('flying');
        const p = start(f.target);
        const walking = f.target.cell && f.target.cell.kind !== 'goal' ? `, then walking ${Math.round(hdist(f.target, goalTarget))} blocks` : '';
        // Track FR1: a long flight says what it will cost; one on fewer rockets than its need (nothing to craft them from)
        // says, in a line of its own (one line would pass the chat's limit), that it may come down short and walk the rest
        const k1 = readKit(inv, memory());
        // (Track FR3: under Slow Falling the way down is slow: the time said is its price)
        const slowS = slowFallS();
        // (Track FR7, W14: the seconds as the price's uses count them: wear.ts priceSeconds)
        const plainS = Math.round(priceSeconds(distance));
        const about = slowS > 0 ? Math.max(plainS, Math.round(flightPrice({ distance: hdist(from, f.target), fromY: from.y, floorY: f.target.top, cruiseY: plannedCruise(from, f.target, skyTop, d.settings).cruiseY, gain: wholeGain(kitBurn() ?? BURN_PLAIN), slowS }).s)) : plainS;
        reply(priced(`flying to ${t.label} (${Math.round(distance)} blocks, about ${about} s${slowS > 0 && about > plainS ? ' under Slow Falling' : ''}${walking}; ${kitLine(k1)}${crafted > 0 && distance < PRICE_SAID_FROM ? `; crafted ${plural(crafted, 'rocket')} from the paper and gunpowder I carry` : ''})`, distance, crafted), 'normal');
        const under = underNeed(distance);
        if (under) reply(under, 'normal');
        if (under) p.rocketsSaid = true; // (Track FR4 W3: the landing says the rockets no more)
        if (f.said) reply(f.said);
        const r = await retryShort(await p.result, from, t.goal, t.label, t.half, true); // (`!fly`'s own rocket rule)
        if (r.reason === 'interrupted' || r.reason === 'replaced') return;
        // Track FR5: the preparation's ask (its landing and cruise known, the elytra on the back) found the elytra short of
        // the whole trip: the part it covers is flown and the rest walked, as a trip whose first ask fell short
        if (isTripCoverLine(r.reason) && !t.player && live()) {
          await viaAuto();
          return;
        }
        reply(flyEndLine(r), END_LINE);
        // on the goal itself (an exact landing that stood on it): nothing to walk. The server's slide goes on after the
        // settle (bds-fly: 0.6 to 1.0 blocks more, once to a 3x3 platform's edge, held there by the sneak): wait for
        // the body to stop, and walk back onto the goal block when it ended more than 0.8 from its centre
        for (let i = 0; i < 40 && Math.hypot(loop.state.vel.x, loop.state.vel.z) > 0.003; i++) await loop.waitTicks(1);
        const onGoal = r.ok && r.target.cell?.kind === 'goal' && r.report?.onTarget === true && hdist(loop.state.pos, goalTarget) <= 0.8;
        if (onGoal) return;
        // (and after a learned entry that stood, however the flight was then called: the body is beside the goal)
        // (and after the worn landing short of the goal: the body stands on safe ground)
        const walkable = r.ok || r.reason === 'landed_off' || r.reason === 'roof' || r.reason === 'no_landing' || r.reason === 'elytra_worn' || r.report?.entry?.end === 'landed';
        // Track FR1: out of rockets, down short of the goal: rockets crafted here from what is carried and the rest is the
        // flying walk (it flies again when they cover the rest), else walked; the command used to end there
        // (Track FR2: a player's too: the flight's end is a step of the trip, tasks/process/fly.ts flyResult)
        if (r.reason === 'no_rockets' && live()) {
          const here = position();
          const left = here ? hdist(here, goalTarget) : distance;
          const made = left > d.settings.get('flyMin') ? await craftHere(left, live) : 0;
          reply(outOfRocketsLine(made, left), END_LINE);
          if (made <= 0) walkLineSaid(t.label); // (W7: the line above says why it walks; the walk does not say it again)
          tripRuns.stage('walking the rest'); // (Track FR7, W8: a stop in this walk said `(flying)`)
          const w = t.player ? await pve.come(t.player) : left > d.settings.get('flyMin') ? await pve.walk({ type: 'block', p: t.goal }, {}, `walking to ${t.label}`) : await rest();
          if (w.ok) reply(`walked to ${t.label}`, 'normal');
          else if (w.reason !== 'interrupted') reply(`fly: the trip to ${t.label} failed (${w.reason ?? 'failed'})`, END_LINE);
          return;
        }
        if (!walkable || !live()) return;
        tripRuns.stage('walking the rest'); // (Track FR7, W8)
        const w = t.player ? await come0(t.player) : await rest(r.report?.entry?.end === 'landed');
        if (said) return;
        if (w.ok) reply(`walked to ${t.label}`, 'normal');
        else if (w.reason !== 'interrupted') reply(`fly: landed, but the walk to ${t.label} failed (${w.reason ?? 'failed'})`, END_LINE);
      })();
      };
      // Track FR5: the elytra covers a part of the trip: its flight to a stop on the way says the split, the rest is walked;
      // Track XP2: or the elytra is mended first (coverShort weighs the three): one trip that owns the body, a stop ends it
      if (partly || mendable) {
        void tripRuns.run(t.label, () => owned(trip, viaAuto), { flies: true });
        return;
      }
      // a long trip to a covered goal (a cave, a chamber) follows the coarse layer's corridor when the task has one
      const provider = corridorProviderOf(task, skills.nav.coarseLayer);
      const top = skyTop(t.goal.x, t.goal.z);
      // a goal with a recorded way in is flown the plain way (the flight carries the learned entry, proven in the
      // air; refused, it lands as the plain flight does and the rest goes on from there)
      const learnedIn = !t.player && learnedEntryOn() && entryMatches(t.goal).matches.length > 0;
      if (learnedIn) log.info(`fly: ${t.label} has a recorded way in: the plain flight, its end along the learned entry when that proves clear`);
      // and so is a goal under a roof while the drawn way in is on (the line is drawn and proven in the air)
      const drawnIn = !t.player && !learnedIn && drawnEntryOn() && !entrySky(t.goal.x, t.goal.y, t.goal.z);
      if (drawnIn) log.info(`fly: ${t.label} lies under a roof and no recording leads into it: the plain flight, its end along a drawn entry when one proves clear`);
      if (!t.player && !learnedIn && !drawnIn && provider && corridorWanted(String(d.settings.get('flyCorridor')), provider, distance, top === undefined || top >= t.goal.y)) {
        reply(`flying to ${t.label} along a corridor (${Math.round(distance)} blocks; ${kitLine(k)})`);
        // (Track FR6: the trip a stop ends, core/trip-stop.ts)
        void tripRuns.run(t.label, () => owned(trip, async () => {
          tripRuns.stage('following a corridor');
          const r = await runCorridorTrip(corridorWiring(), provider, t.goal, t.label, tripStyle());
          // a layer with no corridor at all from here (a start it cannot leave, such as a walled base) is no
          // answer for a flight: the plain flight walks to a takeoff site, flies and lands near the goal, then walks
          if (!live()) return;
          if (noCorridorAtAll(r)) {
            reply(`no corridor from here (${r.reason ?? 'none'}); flying the plain way`, 'normal');
            await plain();
          } else reply(corridorEndLine(r, t.label), END_LINE);
        }), { flies: true });
        return;
      }
      void tripRuns.run(t.label, () => owned(trip, plain), { flies: true }); // (Track FR6: the trip a stop ends, core/trip-stop.ts)
    },
  };
  d.chat.register(flyDef);
  d.chat.register({
    name: 'land',
    help: '(land now on the nearest safe ground)',
    group: 'go',
    example: '!land',
    run: ({ reply }) => {
      if (current?.land('stopped') || controller.active) {
        if (controller.active && !current) controller.landNow('stopped');
        reply('landing');
      } else reply('land: not flying');
    },
  });
  return control;
}

/**
 * A corridor trip that ended on its first plan with no corridor at all (the layer's search found none from the start:
 * nothing flown or walked): the fly command flies the plain way instead.
 */
/** A flight that ended within this many blocks of its start (along the way) came straight down: it is flown again once. */
export const SHORT_FLIGHT = 50;

export function noCorridorAtAll(r: Pick<CorridorReport, 'ok' | 'reason' | 'legs' | 'cruises' | 'walks' | 'windows'>): boolean {
  return !r.ok && r.legs.length === 0 && r.cruises === 0 && r.walks === 0 && r.windows === 0 && (r.reason ?? '').startsWith('no corridor');
}

/**
 * Two player inventory slots exchanged by one swap item_stack_request (predicted, rolled back when refused); the caller
 * holds the inventory screen (kitops rocketsToHotbar runs under withScreen, which would wait on itself if nested).
 */
export async function swapSlots(
  requests: Pick<StackRequests, 'send'>,
  inv: { readonly slots: readonly (ItemStack | null | undefined)[]; setItem(w: number, s: number, it: ItemStack | null): void },
  a: number,
  b: number,
): Promise<{ ok: boolean; reason?: string }> {
  const A = inv.slots[a];
  const B = inv.slots[b];
  if (!A || !B) return { ok: false, reason: 'an empty slot' };
  inv.setItem(0, a, { ...B });
  inv.setItem(0, b, { ...A });
  const res = await requests.send([{ type_id: 'swap', legacy_type_id: 2, source: inventorySlot(a, A.stackId), destination: inventorySlot(b, B.stackId) }]);
  if (res.status === 'ok' || res.status === 0) return { ok: true };
  inv.setItem(0, a, A);
  inv.setItem(0, b, B);
  return { ok: false, reason: `the swap was refused (${String(res.status)})` };
}
