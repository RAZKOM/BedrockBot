// Elytra flight as processes (docs/dev/flight.md "Processes"):
//
//   FlyProcess (user, `fly`)   one trip: on the ground it readies the kit (refill from the fireworks
//                              box when the hotbar is low, rockets into the hotbar, the elytra on in
//                              place of the chestplate), starts the FlightController, and after the
//                              landing puts the chestplate back, refills again and tells the owner
//                              when the supply is low. `!fly ...`, `!come` / `!goto` over `flyMin`.
//   FlightProcess (auto, `flight`)  wants control while a flight is in the air, above flee (FLIGHT_PRIORITY):
//                              flee, defend and the night retreat wait for the landing, which the
//                              controller forces itself when the health drops under `fleeHealth` or
//                              the elytra wears down. Registered once by chat/commands-fly.ts.
//
// `!stop` stops the FlyProcess; in the air the controller still lands (the FlightProcess keeps
// control until the body stands), but the chestplate stays off then. `!fly stop` and `!land` land and
// let the trip finish its ground work.
import type { Vec3 } from '../../connection/types.ts';
import type { RuntimeSettings } from '../../config/settings.ts';
import { silentLogger, type Logger } from '../../log.ts';
import type { FlightController, FlightReport } from '../../skills/fly/controller.ts';
import { elytraWornLimit, kitLine, kitReady, readKit, ROCKET, SupplyWatch, type FlightKitMemory, type KitInventory } from '../../skills/fly/kit.ts';
import { boxLeftLine, refillEndLine, type FlightKitOps } from '../../skills/fly/kitops.ts';
import { columnsAlong, cruiseHeight, flightSeconds, hdist, takeoffSky, type CellQuery, type LandingTarget } from '../../skills/fly/plan.ts';
import type { LandingCell, LandingPlan } from '../../skills/fly/landing.ts';
import { holdWorth, walkSeconds } from '../../skills/fly/landprice.ts';
import { burnSaid, type BurnRange } from '../../skills/fly/burn.ts';
import { glideOptions, routeTakeoffOptions, type Ledge } from '../../skills/fly/glide.ts';
import type { BrainOptions } from '../../skills/fly/brain.ts';
import type { TakeoffRoute } from '../../skills/fly/route/takeoff.ts';
import { entrySaid, guideSaid } from '../../skills/fly/learn/guide.ts';
import { cellPrice, LAND_MOBS, type LandMob } from '../../skills/fly/landmobs.ts';
import { FLOOR_STOP, HIGH_CRUISE_Y, highCruiseWanted, UNKNOWN_SLACK } from '../../skills/fly/terrain.ts'; // FLOOR_STOP, UNKNOWN_SLACK
import { ARRIVE_NEAR, arrivalOver, groundRound, isTripCoverLine, stopShape, tripCover, tripCoverLine, WEAR } from '../../skills/fly/wear.ts'; // arrivalOver
import type { SkillResult } from '../../skills/types.ts';
import { BaseProcess, PRIORITY, type Process, type ProcessKind, type ProcessStatus, type StopReason } from './manager.ts';
import { at as atLevel } from '../../core/levels.ts'; // a line's level (decision 0151)
import { failed, skillResult, type JobResult } from './result.ts';
import { plural } from '../../core/style.ts';
import { takeoffHealthWhy } from '../../skills/fly/health.ts'; // decision 0168

/** The flight in the air outranks flee (100): nothing pre-empts a glide. */
export const FLIGHT_PRIORITY = PRIORITY.flee + 1;

export interface FlyTarget extends LandingTarget {
  /** For the lines: `120 45 -30`, `home`, `Steve`, the waypoint name. */
  label: string;
  /** fly-then-walk: the walk after the landing (`then walking 23 blocks`), for the status line. */
  then?: string;
  /**
   * the real goal of a flight that ends in a walk. while the target `hold`s
   * (the goal's ground is not live yet) the landing is looked for every LOOK_EVERY ticks from
   * RETARGET_WITHIN blocks out and the flight retargeted once it is confirmed (`deps.landing`).
   */
  goal?: Vec3;
  /** the landing cell (re-checked in the descent: dry, sound, live). */
  cell?: LandingCell;
  /** the landing is the nearest dry ground, no walking path was confirmed (why). */
  fallback?: string;
  /** the half width of an exact landing on the goal (`!fly <x y z>`), when it is landable. */
  exact?: number;
  /**
   * take off by stepping off this edge of the start's platform (walk there, sneak to the edge,
   * step off, glide as the fall begins) instead of the jump (glide.ts findLedges / ledgeTakeoff).
   */
  ledge?: Ledge;
  /** the jump takeoff's heading whose simulated climb is clear (commands-fly takeoffFor; else the sky check's). */
  takeoffYaw?: number;
  /** The vertical takeoff: straight up this many blocks over the feet, then the climb along `takeoffYaw` (commands-fly takeoffFor, glide.ts verticalTakeoff). */
  vertical?: number;
  /** the route takeoff (route/takeoff.ts): the tracker flies the body out to the exit, then the climb along `takeoffYaw`. */
  routeTakeoff?: TakeoffRoute;
  /**
   * Track FR7: the flight is one step of a trip that goes on after its landing (the part of a trip the elytra covers,
   * FR5): its landing ends no job (`fly: done` was said with 1 265 blocks still to go), the trip's own end does.
   */
  onward?: boolean;
  /** the glide down: no climb (the cruise height is the target's), rockets optional, no refill from the box. */
  glide?: boolean;
}

/**
 * The cruise a flight from `from` to `target` plans (plan.ts cruiseHeight with the flight settings, and whether the high
 * cruise is wanted: terrain.ts highCruiseWanted): the flight's preparation and the walk's and the in-air
 * takeoff's question ask the same, so a trip the re-check allows is one the preparation allows.
 */
export function plannedCruise(from: Vec3, target: LandingTarget, skyTop: (x: number, z: number) => number | undefined, s: Pick<RuntimeSettings, 'get'>, distance = hdist(from, target)): { cz: ReturnType<typeof cruiseHeight>; high: boolean; cruiseY: number } {
  const cz = cruiseHeight(from, target, skyTop, { clearance: s.get('flyClearance'), margin: s.get('flyMargin'), maxClimb: s.get('flyMaxClimb') });
  const high = highCruiseWanted(String(s.get('flyHighCruise')), { distance, needed: cz.needed, unknown: cz.unknown });
  return { cz, high, cruiseY: high ? Math.max(cz.y, HIGH_CRUISE_Y) : cz.y };
}

/**
 * the calibration: TripShape.arrive for a flight from `from` to `target` at the cruise `cruiseY`: wear.ts
 * arrivalOver with the highest column of the straight line's last ARRIVE_NEAR blocks before the goal (the last
 * FLOOR_STOP are the landing's), from the live model or the world cache (`skyTop`); an unknown column there counts as
 * the highest known one there plus UNKNOWN_SLACK (terrain.ts: unknown is not air), with nothing known there as the
 * climb's top (about the most the flight can arrive at). Only that stretch is read (a walk's re-check asks often).
 */
export function plannedArrival(from: Vec3, target: LandingTarget, cruiseY: number, skyTop: (x: number, z: number) => number | undefined, s: Pick<RuntimeSettings, 'get'>, distance = hdist(from, target)): number {
  let near: number | undefined;
  let unknown = false;
  const k = distance > ARRIVE_NEAR ? 1 - ARRIVE_NEAR / distance : 0;
  const start = { x: from.x + (target.x - from.x) * k, z: from.z + (target.z - from.z) * k };
  for (const c of columnsAlong(start, target)) {
    const r = hdist({ x: c.x + 0.5, z: c.z + 0.5 }, target);
    if (r < FLOOR_STOP || r > ARRIVE_NEAR) continue;
    const t = skyTop(c.x, c.z);
    if (t === undefined) unknown = true;
    else near = near === undefined ? t : Math.max(near, t);
  }
  const nearTop = unknown && near !== undefined ? near + UNKNOWN_SLACK : near;
  if (unknown && near === undefined) return Math.max(0, cruiseY + WEAR.arriveOver - target.top);
  return arrivalOver({ distance, fromY: from.y, cruiseY, goalTop: target.top, nearTop, clearance: s.get('flyClearance'), margin: s.get('flyMargin') });
}

/** the flight re-checks the goal's ground from this far out (the server loads chunks about 160 blocks around the body). */
export const RETARGET_WITHIN = 160;
/** the landing search runs at most every this many ticks while the target holds. */
export const LOOK_EVERY = 40;
/** a landing cell refused for a creeper is searched again at most every this many ticks (the cell itself is asked every 10). */
export const MOB_LOOK_EVERY = 20;

/**
 * the flight target for a landing plan (landing.ts `findLanding`): the goal itself held high
 * while nothing is known or confirmed, else the plan's target with the lines the owner sees.
 */
/**
 * what a caller knows of an exact goal that the landing search cannot see (commands-fly's corridor cruise): the
 * feet height of the rim the body must come down inside (the opening in a cave's roof over the cell). It rides on the
 * held target too, so the hold circles over the rim and the landing looked for from the air is asked with it.
 */
export interface LandingHint {
  rim?: number;
  /**
   * docs/dev/flight-landing.md "Landing by time": the hold's look: a confirmed landing on the loaded part of a partly loaded
   * window counts (landing.ts `partial`), taken when no unloaded column could save more walk than the next look's wait.
   */
  partial?: boolean;
}

export function targetFromPlan(plan: LandingPlan, base: { label: string; goal: Vec3; half: number; exact?: number } & LandingHint): FlyTarget {
  const goal = base.goal;
  const common = { label: base.label, goal, ...(base.exact !== undefined ? { exact: base.exact } : {}) };
  switch (plan.kind) {
    case 'unknown':
    case 'none':
      return { x: goal.x + 0.5, z: goal.z + 0.5, top: goal.y, half: base.half, hold: true, ...(base.rim !== undefined && base.rim > goal.y ? { rim: base.rim } : {}), ...common };
    case 'goal':
      return { ...plan.target, ...common, cell: plan.cell };
    case 'cell':
      return { ...plan.target, ...common, cell: plan.cell, then: `then walking ${plural(Math.round(plan.walk), 'block')}` };
    case 'fallback':
      return { ...plan.target, ...common, cell: plan.cell, fallback: plan.why, then: `then trying to walk ${plural(Math.round(plan.walk), 'block')}` };
  }
}

/** the owner's line for a landing that is not on the goal (undefined for the goal itself or a hold). */
/**
 * Track FR3 (W3): `moved`, why a landing already said was moved in the air (a hostile by it, its cell no longer landable):
 * the line says the landing moved, so two landing lines of one flight read as one change. A landing within half a block
 * of walk says it lands by the goal (it said `landing 0 blocks from`).
 */
export function landingLine(t: FlyTarget, walk: number, moved?: string): string | undefined {
  if (t.hold || !t.cell || t.cell.kind === 'goal') return undefined;
  const at = `${t.cell.x} ${t.cell.feet} ${t.cell.z}`;
  const head = moved ? `fly: the landing moved (${moved}): ` : 'fly: ';
  if (t.fallback) return `${head}no landing spot near ${t.label} with a walking path (${t.fallback}); landing on dry ground at ${at}, then trying to walk`;
  const w = Math.round(walk);
  return `${head}landing ${w < 1 ? `by ${t.label}` : `${plural(w, 'block')} from ${t.label}`}${t.bearing !== undefined ? ' (under the overhang)' : ''}, then walking`;
}

export interface FlyDeps {
  controller: FlightController;
  kitOps: FlightKitOps;
  inventory: KitInventory;
  memory(): FlightKitMemory;
  settings: Pick<RuntimeSettings, 'get'>;
  position(): Vec3 | undefined;
  /** A cave window that was stopped is still being steered down: this flight begins once it is down. */
  landingStill?: () => boolean;
  /** The highest solid block of a column (the world model, then the cache), undefined = unknown. */
  skyTop(x: number, z: number): number | undefined;
  /** a cell of the world model (true = solid, false = air, undefined = not loaded) for the sky check over the takeoff. */
  cell: CellQuery;
  /** fly then walk: the landing for a goal (landing.ts `findLanding`, commands-fly.ts), for the look in flight. */
  landing?: (goal: Vec3, label: string, exact: number | undefined, hint?: LandingHint) => Promise<LandingPlan>;
  /** the landing cell is still dry, sound and live (re-checked in the descent). */
  cellOk?: (cell: LandingCell) => boolean;
  /** walk to a block (the ledge's edge cell) without a process of its own (the navigator; BotSkills.goto). */
  walkTo?: (p: Vec3) => Promise<SkillResult>;
  /** the body is held prone (InputLoopState.prone) and the way out (BotSkills.unprone: break what keeps it from standing). */
  prone?: () => boolean;
  unprone?: () => Promise<{ ok: boolean; dug: string[]; why?: string }>;
  /** Rockets out of any other carried shulker box (Supply.ensure) when the fireworks box has none; true when some came out. */
  restock?(item: string, n: number): Promise<boolean>;
  /**
   * a better elytra put on when this one does not cover the trip (tasks/process/elytra.ts forTrip); what a
   * refusal adds when none does. `climb`, `over`: the climb over the start and the cruise's height over the ground, known at the second check;
   * `arrive` (the calibration): the height over the goal the flight reaches it at (plannedArrival).
   */
  elytra?(distance: number, hold: boolean, climb?: number, over?: number, arrive?: number): Promise<string>;
  /** the route planner in flight (the grid over the live model, the worker's search): the route landings and takeoffs; absent (flyRoute off): none. */
  route?: BrainOptions['route'];
  /**
   * docs/dev/flight-cave-learning.md "Flying in along a learned line": the learned entry for a goal under a roof (commands-fly.ts
   * entryFor: the recorded ways in matched, the best proven), asked once the flight is in the air; undefined: none (no
   * recording, the setting off, every proof refused: the landing as before).
   */
  entry?: (goal: Vec3, label: string) => Promise<EntryOffer | undefined>;
  /**
   * docs/dev/flight.md "The open-air flight on the burn of the rockets at hand": the burn the flight in the open
   * plans with: the kit's where it is not the plain rocket's and `flyKitBurn` is on (commands-fly.ts openBurn), else
   * undefined (9 to 21, as before). Read when the flight takes off.
   */
  burn?: () => BurnRange | undefined;
  /**
   * docs/dev/flight-landing.md "Hostile mobs at the landing": the hostiles known round a place (landmobs.ts
   * landMobsNear over the world's entities). With `flyLandMobs` on (and in every elytra flee) the chosen landing cell is
   * asked against them every 10 ticks of the flight and searched again when a creeper stands inside its refusal range,
   * and the brain looks at them in the approach and the elevator. Absent, or the setting off: no look.
   */
  mobs?: (near: { x: number; z: number }) => readonly LandMob[];
  /** The owner's lines (the supply whispers, the kept-kit notes). */
  say(msg: string): void;
  /** decision 0168: the health now (undefined: not known), for the takeoff's floor (skills/fly/health.ts). */
  health?(): number | undefined;
  /** Track FR4 (F5): a bite is under way (the survival kit's EatController.busy): the takeoff waits for it, EAT_WAIT_TICKS at most. */
  eating?(): boolean;
  /**
   * Track FR6 (F5): an urgent automatic bite is due (food at or under the urgent level, food at hand: the survival kit's
   * urgentBite): the takeoff waits URGENT_START_TICKS at most for it to start, then for it to end (`eating`).
   */
  hungry?(): boolean;
  /**
   * Track FR6 (F2): another flight is being readied or flies (commands-fly.ts: a newer trip's FlyProcess): a stopped
   * flight's chestplate is not put back over the elytra that one wears.
   */
  kitBusy?(): boolean;
  waitTicks(n: number): Promise<void>;
  supply?: SupplyWatch;
  log?: Logger;
}

/** a proven learned entry for a flight's goal. */
export interface EntryOffer {
  /** The flight's target for it: where the cruise comes onto the entry's lead-in, and the hand-over (`LandingTarget.entry`, its fallback left to the flight). */
  target: LandingTarget;
  /**
   * The proof against the live world, for a proof that read the world cache: `same` (every cell the proof asked is the
   * same live: it stands), `changed` (one differs: the entry is given up), `unknown` (some are not loaded yet: ask again).
   */
  confirm(): { same: 'same' | 'changed' | 'unknown'; line: string };
}

/** a learned entry is taken for a flight only while the body is still this far from where it comes onto the line (blocks): nearer, the cruise could not line up on it any more. */
export const ENTRY_TAKE_MIN = 60;
/** the live world is asked about an entry's proof every this many ticks. */
export const ENTRY_CONFIRM_EVERY = 5;
/** Track FR4 (F5): the longest a takeoff waits for a bite already under way (an eat is 32 ticks; with the slot move, 60). */
export const EAT_WAIT_TICKS = 60;
/** Track FR6 (F5): the longest a takeoff waits for an urgent bite to start (the survival pass looks every 10 ticks). */
export const URGENT_START_TICKS = 30;
/** Track FR6 (F2): the longest a stopped flight's chestplate waits for the landing (ticks; a landing from the cruise is 10 to 30 s). */
export const CHEST_BACK_TICKS = 1200;

export type FlyPhase = 'prepare' | 'flying' | 'after' | 'done';

/**
 * A flight's end after which its trip walks the rest (commands-fly.ts afterFlight): it came down off its landing, under
 * a roof, on the nearest dry ground, with no glide, under a closed sky, or its takeoff was refused for the health.
 */
export function walksOnAfter(reason: string | undefined): boolean {
  return reason === 'landed_off' || reason === 'roof' || reason === 'no_landing' || reason === 'no_glide' || reason?.startsWith('fly: no open sky') === true || reason?.startsWith('fly: health ') === true;
}

/**
 * docs/processes.md "How a job ended", decision 0150 addendum: a trip's flight (`leg`) that ends where the trip walks on
 * is one step of the trip, not its end: failed all the same, with `onward` (its event makes no note; the trip's own end does).
 */
// (Track FR2: and one that came down out of rockets: every trip goes on from there, crafting what it carries or walking
// (commands-fly.ts afterFlight's outOfRockets, `!fly`'s own end); it left `job fly failed` while the trip went on)
// (Track FR8, Realm round 12 F3: and one that came down on the worn landing, or whose elytra's ask with the elytra on the
// back refused it (commands-fly.ts afterFlight: `landed (the elytra is worn) ...; walking the rest`): a part landed for
// wear left `away: note job fly failed` while the trip walked on, and `goto: failed: elytra worn` after a `!stop` in that walk)
export function flyResult(r: { ok: boolean; reason?: string }, leg: boolean, onward = false): JobResult {
  const j = skillResult(r);
  // (Track FR7: a part of a trip landed where it was going: a step its trip goes on after, no job's end)
  if (onward && r.ok) return { ...j, step: true, onward: true };
  return leg && !r.ok && (walksOnAfter(r.reason) || r.reason === 'no_rockets' || worn(r.reason)) ? failed(`${j.why ?? 'failed'}; the trip ${r.reason === 'no_rockets' ? 'went' : 'walked'} on`, { step: true, onward: true }) : j;
}

/** Track FR8 (F3): a flight's end for the elytra's wear the trip walks on after (afterFlight). */
function worn(reason: string | undefined): boolean {
  return reason === 'elytra_worn' || isTripCoverLine(reason);
}

export interface FlyOutcome {
  ok: boolean;
  reason?: string;
  target: FlyTarget;
  distance: number;
  report?: FlightReport;
  /** Seconds from the start of the trip to the end. */
  seconds: number;
  /** Ground-work notes (refill, the chestplate), for the log. */
  notes: string[];
}

export class FlyProcess extends BaseProcess {
  readonly name: string;
  readonly kind: ProcessKind;
  private readonly prio: number;
  readonly target: FlyTarget;
  readonly result: Promise<FlyOutcome>;
  readonly outcome: Promise<JobResult>;
  phase: FlyPhase = 'prepare';
  /** Track FR4 (W3): the trip said the rockets at hand already (the warning of a flight on fewer than its need): the landing says them no more. */
  rocketsSaid = false;
  private resolve!: (r: FlyOutcome) => void;
  private readonly d: FlyDeps;
  private readonly log: Logger;
  private report: FlightReport | undefined;
  private readonly notes: string[] = [];
  private readonly t0 = Date.now();
  private readonly distance: number;
  private flight: Promise<FlightReport> | undefined;
  /** A new trip took this flight over in the air (`handOver`): stopping this process does not land it. */
  private handedOver = false;
  /** `adopt`: the flight in the air flies to this trip's target now (false: it lands where it was going first). */
  retargeted = false;
  /**
   * docs/dev/pve.md "The elytra flee": this trip is the elytra flee. It never lands for low health (the health is
   * why it flies), looks at the hostiles round its landing whatever `flyLandMobs` says, and places no fireworks box.
   */
  readonly flee: boolean;

  /**
   * `as`: the trip home (pve.returnHome through commands-fly) flies as the low-priority home return: named `home`,
   * kind `auto`, PRIORITY.home, so !stop, a death and a new command drop it as they drop the walk home.
   */
  /** `leg`: a trip walks the rest after this flight when it ends short (flyResult: one step of the trip). */
  constructor(target: FlyTarget, deps: FlyDeps, as: { name?: string; kind?: ProcessKind; priority?: number; flee?: boolean; leg?: boolean } = {}) {
    super();
    this.name = as.name ?? 'fly';
    this.kind = as.kind ?? 'user';
    this.prio = as.priority ?? PRIORITY.user;
    this.flee = as.flee === true;
    const leg = as.leg === true || target.onward === true; // (Track FR7: a part of a trip walks on after it too)
    this.target = target;
    this.d = deps;
    this.log = deps.log ?? silentLogger;
    const p = deps.position();
    this.distance = p ? hdist(p, target) : 0;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => flyResult(r, leg, target.onward === true));
  }

  get priority(): number {
    return this.prio;
  }

  /** Land now (`!fly stop`, `!land`): the trip then finishes its ground work. */
  land(reason: 'stopped' | 'health' | 'elytra_worn' = 'stopped'): boolean {
    if (this.phase !== 'flying') return false;
    this.d.controller.landNow(reason);
    return true;
  }

  status(): ProcessStatus {
    const c = this.d.controller.status();
    if (this.phase === 'flying' && c.active) {
      const left = c.distance ?? this.distance;
      return { line: `flying to ${this.target.label}: ${c.phase ?? '?'}${c.descending ? ` (${c.descending})` : ''}, ${plural(Math.round(left), 'block')} left, ${c.rockets} rocket${c.rockets === 1 ? '' : 's'}${this.target.then ? `, ${this.target.then}` : ''}`, etaS: flightSeconds(left) - 8 };
    }
    if (this.phase === 'prepare') return { line: `readying the flight kit for ${this.target.label}` };
    if (this.phase === 'after') return { line: `landed near ${this.target.label}: the chestplate and the rockets` };
    return { line: `flight to ${this.target.label} over` };
  }

  behaviour(): string {
    return this.phase === 'flying' ? `flying to ${this.target.label}` : `flight to ${this.target.label} (${this.phase})`;
  }

  protected run(t: number, _resumed: boolean): void {
    void this.advance(t);
  }

  protected halt(): void {
    // the ground steps check the token between their moves; the flight itself is not ours to stop here
  }

  /**
   * A new trip takes over this flight in the air (the next FlyProcess `adopt`s it): when this process is
   * replaced it ends `replaced` without landing, and its trip's walk does not run.
   */
  handOver(): void {
    this.handedOver = true;
  }

  /**
   * Take over the flight in the air for this trip instead of preparing a new one (a `!goto`, `!come` or
   * `!fly` while flying; the trip before it `handOver`s): the flight is retargeted to this trip's target,
   * its cruise raised when the new trip needs more; once it lands this process does the ground work
   * (chestplate, refill) as after its own flight. A retarget the brain refuses (the approach has begun,
   * the touchdown is near) leaves the flight going to where it was: `retargeted` is false then and the
   * caller starts the trip again from the ground. False when there is no flight to take over.
   */
  adopt(cruiseY?: number): boolean {
    const f = this.d.controller.flight;
    if (!f || this.phase !== 'prepare') return false;
    this.phase = 'flying';
    this.flight = f;
    this.retargeted = this.d.controller.retarget(this.target, cruiseY !== undefined ? { cruiseY } : {});
    this.log.info(`fly: the flight in the air ${this.retargeted ? 'flies on' : 'lands where it was going first (too close to its touchdown to move it), then the trip starts again'} to ${this.target.label}`);
    void f.then((r) => {
      this.report = r;
      if (this.done) return;
      this.phase = 'after';
      if (this.controlled) void this.advance(this.token);
    });
    if (this.retargeted && this.target.goal && this.d.landing) void this.watchLanding(this.target.goal, this.d.landing);
    return true;
  }

  protected override onStopped(reason: StopReason): void {
    if (this.phase === 'flying' && this.d.controller.active && !this.handedOver) {
      this.log.info(`fly: stopped (${reason}) in the air: landing`);
      this.d.controller.landNow('stopped');
    }
    if (!this.handedOver) void this.chestBack(reason);
    this.resolve(this.flyEnd({ ok: false, reason: reason === 'replaced' ? 'replaced' : 'interrupted' }));
  }

  /**
   * Track FR6 (F2): a flight stopped once the elytra was on (in the air, readying the takeoff, on the landing before its
   * ground work) puts the chestplate back once the body stands: the landing it was given is waited for (CHEST_BACK_TICKS at
   * most), then the swap, unless a newer flight flies or is readied (`kitBusy`: it wears the elytra). The Realm, round 10:
   * `!stop` in the air, the elytra worn 3 minutes on the ground, the walk after it in water held by the server.
   */
  private async chestBack(reason: StopReason): Promise<void> {
    try {
      if (this.flight) await this.flight.then(() => undefined, () => undefined);
      for (let i = 0; i < CHEST_BACK_TICKS && this.d.controller.active; i++) await this.d.waitTicks(1);
      await this.d.waitTicks(5); // (the landing's last corrections, as after())
      if (!this.kit().elytraWorn || this.d.controller.active || this.d.kitBusy?.() === true) return;
      const c = await this.d.kitOps.wearChestplate();
      this.log.info(`fly: stopped (${reason}): ${c.ok ? 'the chestplate is back on' : `the chestplate not put back (${c.reason ?? '?'})`}`);
    } catch (e) {
      this.log.warn(`fly: the chestplate after a stop: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private flyEnd(r: SkillResult): FlyOutcome {
    return { ok: r.ok, ...(r.ok ? {} : { reason: r.reason ?? 'failed' }), target: this.target, distance: this.distance, ...(this.report ? { report: this.report } : {}), seconds: Math.round((Date.now() - this.t0) / 1000), notes: this.notes };
  }

  private end(r: SkillResult): void {
    this.phase = 'done';
    this.finish();
    this.resolve(this.flyEnd(r));
  }

  private kit() {
    return readKit(this.d.inventory, this.d.memory());
  }

  /** this flight looks at the hostiles round its landing (the setting, or an elytra flee). */
  private mobsOn(): boolean {
    return this.d.mobs !== undefined && (this.flee || this.d.settings.get('flyLandMobs') === true);
  }

  private async advance(t: number): Promise<void> {
    try {
      if (this.phase === 'prepare') await this.prepare(t);
      if (t !== this.token) return;
      if (this.phase === 'after') await this.after(t);
    } catch (e) {
      if (t === this.token) this.end({ ok: false, reason: e instanceof Error ? e.message : String(e) });
    }
  }

  private async prepare(t: number): Promise<void> {
    while (this.d.landingStill?.()) {
      await this.d.waitTicks(1);
      if (t !== this.token) return;
    }
    const s = this.d.settings;
    // decision 0168: no takeoff a knock kills, before anything is moved (the elytra flee keeps its own rule)
    const hurt = this.flee ? undefined : takeoffHealthWhy(this.d.health?.(), s.get('fleeHealth'));
    if (hurt) {
      this.log.info(`fly: ${hurt} (${this.target.label})`);
      this.end({ ok: false, reason: `fly: ${hurt}` });
      return;
    }
    const wear = s.get('toolWearLimit');
    let kit = this.kit();
    const glide = this.target.glide === true;
    const min0 = s.get('fireworksMin');
    // no rockets loose and no fireworks box: the ones in another carried box come out first
    if (!glide && !this.flee && kit.rockets < min0 && kit.boxRockets === 0 && this.d.restock) {
      const ok = await this.d.restock(ROCKET, 64);
      if (t !== this.token) return;
      this.notes.push(`rockets out of a carried box: ${ok ? 'yes' : 'none'}`);
      kit = this.kit();
    }
    // docs/dev/flight-kit.md "An elytra on hand": a better elytra to hand first when this one does not cover the trip
    let spare = '';
    if (!this.flee && this.d.elytra) {
      spare = await this.d.elytra(this.distance, this.target.hold === true);
      if (t !== this.token) return;
      kit = this.kit();
    }
    const ready = kitReady(kit, wear);
    // a glide down needs no rocket (the elytra's uses are checked the same)
    if (!ready.ok && !(glide && ready.reason === 'no_rockets')) {
      this.end({ ok: false, reason: `${ready.line}${ready.reason === 'no_rockets' ? '' : spare}` });
      return;
    }
    // docs/dev/flight-kit.md "A flight never outlasts its elytra": the takeoff asks whether the elytra covers
    // the trip, before anything is moved (the count the model has; asked again below once the elytra is on the back)
    const early = tripCover(kit.elytraLeft, elytraWornLimit(wear, kit), this.distance, { hold: this.target.hold === true }, kit.elytraUnbreaking ?? 0);
    if (!early.ok) {
      const line = `fly: ${tripCoverLine(early, this.distance)}${spare}`;
      this.log.info(`${line} (${this.target.label})`);
      this.end({ ok: false, reason: line });
      return;
    }
    const min = s.get('fireworksMin');
    if (glide) {
      // rockets optional: into the hotbar when there are some, no refill (no box placed on a ledge)
      if (kit.rocketsHotbar === 0 && kit.rockets > 0) await this.d.kitOps.rocketsToHotbar();
      if (t !== this.token) return;
      kit = this.kit();
    } else if ((kit.rocketsHotbar < min || kit.rockets === 0) && kit.boxRockets > 0 && !this.flee) {
      // (and whenever nothing is loose, whatever fireworksMin says: the flight was decided on the box's rockets)
      const r = await this.d.kitOps.refillFromBox(() => t === this.token);
      if (t !== this.token) return;
      this.notes.push(`refill before: ${r.ok ? `${plural(r.taken, 'rocket')}` : (r.reason ?? 'failed')}`);
      kit = this.kit();
      const line = refillEndLine(r, kit.rockets);
      if (line) {
        this.log.info(`fly: ${this.target.label}: ${line}`);
        this.end({ ok: false, reason: line });
        return;
      }
    }
    if (!glide && kit.rocketsHotbar > 0 && kit.rocketsHotbar < min && kit.rockets > kit.rocketsHotbar) {
      // a stack more from the inventory when the hotbar is low (a failed move is no reason not to fly)
      const r = await this.d.kitOps.rocketsToHotbar(min);
      if (t !== this.token) return;
      this.notes.push(`rockets to the hotbar: ${r.ok ? 'ok' : (r.reason ?? 'failed')}`);
      kit = this.kit();
    }
    if (kit.rocketsHotbar === 0 && !glide) {
      const r = await this.d.kitOps.rocketsToHotbar();
      if (t !== this.token) return;
      if (!r.ok) {
        this.end({ ok: false, reason: `fly: ${r.reason ?? 'no rockets in the hotbar'}` });
        return;
      }
      kit = this.kit();
    }
    if (kit.rocketsHotbar === 0 && kit.rockets === 0 && !glide) {
      this.end({ ok: false, reason: 'fly: no firework rockets at hand' });
      return;
    }
    if (!kit.elytraWorn) {
      const w = await this.d.kitOps.wearElytra();
      if (t !== this.token) return;
      if (!w.ok) {
        this.end({ ok: false, reason: `fly: ${w.reason ?? 'the elytra could not be put on'}` });
        return;
      }
      // the server confirms the armour slot with inventory_slot: give it a moment
      for (let i = 0; i < 20 && !this.kit().elytraWorn; i++) await this.d.waitTicks(1);
      if (t !== this.token) return;
      if (!this.kit().elytraWorn) {
        this.end({ ok: false, reason: 'fly: the elytra is not on my back (the server did not confirm it)' });
        return;
      }
    }
    // a ledge takeoff walks to the edge cell first (the navigator, no digging needed: the ledge is on the start's platform)
    const ledge = this.target.ledge;
    if (ledge) {
      const at = { x: ledge.x, y: ledge.feet, z: ledge.z };
      const here = this.d.position();
      const there = here && Math.floor(here.x) === ledge.x && Math.floor(here.z) === ledge.z && Math.abs(here.y - ledge.feet) < 0.5;
      if (!there) {
        const w = this.d.walkTo ? await this.d.walkTo(at) : { ok: false, reason: 'no walking' };
        if (t !== this.token) return;
        if (!w.ok) {
          this.end({ ok: false, reason: `fly: could not walk to the edge at ${ledge.x} ${ledge.feet} ${ledge.z} (${w.reason ?? 'failed'})` });
          return;
        }
      }
      await this.d.waitTicks(4);
      if (t !== this.token) return;
    }
    const from = this.d.position();
    if (!from) {
      this.end({ ok: false, reason: 'fly: position unknown' });
      return;
    }
    if (ledge && (Math.floor(from.x) !== ledge.x || Math.floor(from.z) !== ledge.z || Math.abs(from.y - ledge.feet) > 0.5)) {
      this.end({ ok: false, reason: `fly: not on the edge cell ${ledge.x} ${ledge.feet} ${ledge.z} after the walk (at ${Math.floor(from.x)} ${Math.floor(from.y)} ${Math.floor(from.z)})` });
      return;
    }
    const { cz, high: highWanted } = plannedCruise(from, this.target, (x, z) => this.d.skyTop(x, z), s, this.distance);
    // open sky over the start and the takeoff run (the owner's indoor takeoff flew into the roof); a
    // ledge takeoff was simulated from the edge instead (its corridor, the glide out from under an overhang)
    // (the vertical takeoff was checked from its hand-over height: the column, then the sky check there, then simulated)
    const vertical = ledge ? undefined : this.target.vertical;
    // (a route takeoff was planned out of a place the sky check refuses: no check here)
    const routeTakeoff = ledge || vertical !== undefined || !this.d.route ? undefined : this.target.routeTakeoff;
    const sky = ledge || vertical !== undefined || routeTakeoff ? undefined : takeoffSky(from, this.target, cz.y, s.get('flyTakeoffRun'), this.d.cell);
    // the burn of the rockets at hand, where the flight in the open plans with it
    const burn = this.d.burn?.();
    if (sky && !sky.ok) {
      this.log.info(`fly: ${this.target.label}: ${sky.line}`);
      this.end({ ok: false, reason: sky.line });
      return;
    }
    // the high cruise (flyHighCruise) over the build limit: `always`, or `auto` for a long trip over unseen terrain that needs nearly that height anyway
    const high = !glide && highWanted;
    const cruiseY = glide && ledge ? this.target.top : high ? Math.max(cz.y, HIGH_CRUISE_Y) : cz.y;
    // asked again with the elytra on the back (the server has just sent the slot: its count is the server's) and
    // the climb known: a trip the elytra does not cover is not started; the chestplate goes back on
    // (and the cruise's height over the ground: the flight's own worn limit there and the spiral from it)
    // (the calibration: and the height the flight reaches the goal at, which a hold spirals down from)
    const shape = { climb: cruiseY - from.y, hold: this.target.hold === true, ...stopShape(cruiseY, from.y, this.target.top, groundRound((x, z) => this.d.skyTop(x, z), this.target.x, this.target.z, this.target.top)), arrive: plannedArrival(from, this.target, cruiseY, (x, z) => this.d.skyTop(x, z), s, this.distance) };
    const coverNow = () => {
      const worn = this.kit();
      return tripCover(worn.elytraLeft, elytraWornLimit(wear, worn), hdist(from, this.target), shape, worn.elytraUnbreaking ?? 0);
    };
    let cover = coverNow();
    // refused here (the server's count lower than the model's, the climb counted, the start moved by a ledge
    // walk), a better elytra to hand is put on as at the first ask (K4's rule, the climb in the need; with this one on the
    // back the swap is one armour swap and the new one is on the back); only then is the trip refused
    let spare2 = '';
    let asked = false;
    if (!cover.ok && !this.flee && this.d.elytra) {
      asked = true;
      spare2 = await this.d.elytra(hdist(from, this.target), shape.hold, shape.climb, shape.over, shape.arrive);
      if (t !== this.token) return;
      cover = coverNow();
      if (cover.ok) this.notes.push('a better elytra put on at the second check');
    }
    if (asked && cover.ok && !this.kit().elytraWorn) {
      // (a spare out of a box comes loose first: put it on)
      const w = await this.d.kitOps.wearElytra();
      if (t !== this.token) return;
      for (let i = 0; i < 20 && !this.kit().elytraWorn; i++) await this.d.waitTicks(1);
      if (t !== this.token) return;
      if (!w.ok || !this.kit().elytraWorn) {
        this.end({ ok: false, reason: `fly: ${w.reason ?? 'the elytra is not on my back (the server did not confirm it)'}` });
        return;
      }
      cover = coverNow();
    }
    if (!cover.ok) {
      const line = `fly: ${tripCoverLine(cover, hdist(from, this.target))}${spare2}`;
      this.log.info(`${line} (${this.target.label}; the count with the elytra on the back, cruise y ${cruiseY.toFixed(0)})`);
      const c = await this.d.kitOps.wearChestplate();
      if (t !== this.token) return;
      if (!c.ok) this.notes.push(c.reason ?? 'chestplate not put back');
      this.end({ ok: false, reason: line });
      return;
    }
    this.log.info(
      `fly: to ${this.target.label} (${plural(Math.round(this.distance), 'block')}): ${glide ? `a glide down (no climb, ${plural(this.kit().rocketsHotbar, 'rocket')} at hand)` : `cruise y ${cruiseY.toFixed(1)}${high ? ' (the high cruise)' : ''} (highest column ${cz.highest ?? '?'}, ${cz.unknown} unknown, the glide needs ${cz.needed.toFixed(0)})`}${ledge ? `, a ledge takeoff from ${ledge.x} ${ledge.feet} ${ledge.z} heading ${Math.round(ledge.yaw)}` : ''}${vertical !== undefined ? `, a vertical takeoff ${vertical} up, then heading ${Math.round(this.target.takeoffYaw ?? 0)}` : ''}${routeTakeoff?.hop && routeTakeoff.guide ? `, a hop along ${guideSaid(routeTakeoff.guide.line)} under the roof to a touchdown at ${routeTakeoff.exit.x} ${routeTakeoff.exit.y} ${routeTakeoff.exit.z} (about ${routeTakeoff.ticks} ticks; no climb, no cruise)` : routeTakeoff ? `, a route takeoff ${routeTakeoff.guide ? `along ${guideSaid(routeTakeoff.guide.line)} ` : ''}out to ${routeTakeoff.exit.x} ${routeTakeoff.exit.y} ${routeTakeoff.exit.z} (${routeTakeoff.ticks} ticks, ${plural(routeTakeoff.rockets, 'rocket')} ${routeTakeoff.drawn ? 'rolled' : routeTakeoff.guide ? 'recorded' : 'planned'}${routeTakeoff.goals.length > 1 ? `, ${plural(routeTakeoff.goals.length, 'goal')} under the roof` : ''}), then ${routeTakeoff.proven ? 'the proven climb curving to ' : ''}heading ${Math.round(this.target.takeoffYaw ?? routeTakeoff.yaw)}` : ''}${this.target.route ? `, a route landing in from ${Math.round(this.target.route.bearing)}` : ''}; ${kitLine(this.kit())}${burn ? `; planned for rockets that burn ${burnSaid(burn)} ticks` : ''}`,
    );
    // Track FR4 (F5): a bite already under way finishes before the takeoff (the eat holds the hand: a rocket's slot
    // change cuts it and the first glide ticks went to the eat; rc9: a takeoff spoiled, flown again). The eat gate
    // starts none once the flight is asked for (FlyDeps.eating; skills/survival/index.ts flightNow)
    // Track FR6 (F5): an urgent bite (food at or under the urgent level) is taken before the takeoff: its start is waited
    // for (the survival pass looks every 10 ticks, and the kit's moves above held the inventory), then its end below
    // (the Realm, round 10: bread given at food 6, the takeoff 120 ms later, 25 s in the air at food 6). A bite that is not
    // urgent is not waited for (FR4)
    for (let i = 0; i < URGENT_START_TICKS && this.d.hungry?.() === true && this.d.eating?.() !== true; i++) await this.d.waitTicks(1);
    if (t !== this.token) return;
    for (let i = 0; i < EAT_WAIT_TICKS && this.d.eating?.() === true; i++) await this.d.waitTicks(1);
    if (t !== this.token) return;
    this.phase = 'flying';
    // the terrain floor, the clearance, the high cruise and the descent mode (a glide down keeps its simulated plan: no floor)
    // the route planner (the route landing's tracker, the route takeoff)
    const bl = { clearance: s.get('flyClearance'), descent: String(s.get('flyDescent')) as 'auto' | 'dive' | 'spiral', landStyle: String(s.get('flyLandStyle')) as 'auto' | 'flare' | 'brake', ...(high ? { highCruise: true } : {}), ...(s.get('flyLandOver') === false ? { landOver: false } : {}), ...(s.get('flyWayDown') === true ? { wayDown: true } : {}), ...(this.d.route ? { route: this.d.route } : {}), ...(this.d.entry && s.get('flySneakLand') === true ? { entrySneak: true } : {}), ...(routeTakeoff ? { routeTakeoff: routeTakeoffOptions(routeTakeoff, routeTakeoff.proven === true) } : {}) }; // flyLandStyle; the proven takeoff's own options
    const opts = glide && ledge ? { ...glideOptions(this.target, ledge, { margin: s.get('flyMargin'), goArounds: s.get('flyGoArounds'), ...(burn ? { burn } : {}) }), terrainFloor: false, descent: bl.descent, landStyle: bl.landStyle, ...(bl.landOver === false ? { landOver: false } : {}), ...(bl.wayDown ? { wayDown: true } : {}), ...(this.d.route ? { route: this.d.route } : {}) } : { cruiseY, margin: s.get('flyMargin'), goArounds: s.get('flyGoArounds'), ...(ledge ? { ledge: { yaw: ledge.yaw } } : {}), ...(vertical !== undefined ? { vertical: { top: vertical } } : {}), ...bl, ...(burn ? { burn } : {}) };

    const mobs = this.mobsOn() ? this.d.mobs : undefined;
    this.flight = this.d.controller.flyTo(this.target, {
      ...opts,
      // (an elytra flee is flown at low health: it lands where it is safe, not where the health says)
      fleeHealth: this.flee ? 0 : s.get('fleeHealth'),
      // (and it is asked for in the middle of whatever the body was doing: the jump from the ground, from rest)
      ...(this.flee ? { fromGround: true } : {}),
      ...(mobs ? { landMobs: mobs } : {}),
      elytraWornAt: elytraWornLimit(wear, this.kit()),
      // (the flight's way down and its own count at the elytra's Unbreaking share, as the takeoff counted the trip)
      ...((this.kit().elytraUnbreaking ?? 0) > 0 ? { elytraUnbreaking: this.kit().elytraUnbreaking } : {}),
      ...(sky?.ok ? { takeoffYaw: this.target.takeoffYaw ?? sky.yaw } : (vertical !== undefined || routeTakeoff) && this.target.takeoffYaw !== undefined ? { takeoffYaw: this.target.takeoffYaw } : routeTakeoff ? { takeoffYaw: routeTakeoff.yaw } : {}),
    });
    void this.flight.then((r) => {
      this.report = r;
      if (this.done) return;
      this.phase = 'after';
      // the FlightProcess held control in the air; when it lets go the manager resumes us (run -> advance)
      if (this.controlled) void this.advance(this.token);
    });
    if (this.target.goal && this.d.landing) void this.watchLanding(this.target.goal, this.d.landing);
    // (a hop carries its own line to the touchdown: no other entry is looked for)
    if (this.target.goal && this.d.entry && this.d.route && !glide && !this.target.entry) void this.watchEntry(this.target.goal, this.d.entry);
  }

  /**
   * docs/dev/flight-cave-learning.md "Flying in along a learned line": the flight's end along a recorded way in. Asked once the
   * flight is in the air (matching and proving take a second or two, and the takeoff does not wait for them): a proven
   * entry becomes the flight's target while the body is still ENTRY_TAKE_MIN from where it comes onto the line, with the
   * landing the flight had as the entry's fallback. A proof that read the world cache is then held against the live
   * world every ENTRY_CONFIRM_EVERY ticks until the cells it asked have all come (`confirm`): the same, and the brain may
   * commit to the line; one changed, and the entry is given up for its fallback. Not gated on the token, as `watchLanding`.
   */
  private async watchEntry(goal: Vec3, find: NonNullable<FlyDeps['entry']>): Promise<void> {
    const label = this.target.label;
    const offer = await find(goal, label).catch((e: unknown) => {
      this.log.warn(`fly: the learned entry for ${label} failed: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    });
    if (!offer?.target.entry || this.done || this.phase !== 'flying' || !this.d.controller.active) return;
    // (a drawn entry is called one in these lines too)
    const said = entrySaid(offer.target.entry.line.guide);
    const c = this.d.controller.status();
    const p = this.d.position();
    const out = p ? hdist(p, offer.target) : 0;
    if (c.phase === 'land' || c.phase === 'done' || c.phase === 'approach' || c.phase === 'route' || out < ENTRY_TAKE_MIN) {
      this.log.info(`fly: the ${said} for ${label} comes too late for this flight (${c.phase ?? '?'}, ${plural(Math.round(out), 'block')} from its line): the landing as without it`);
      return;
    }
    const fallback = this.target;
    const next: FlyTarget = { ...offer.target, entry: { ...offer.target.entry, fallback }, label, goal };
    if (!this.d.controller.retarget(next)) {
      this.log.info(`fly: the ${said} for ${label} could not be taken now (${c.phase ?? '?'}): the landing as without it`);
      return;
    }
    (this as { target: FlyTarget }).target = next;
    if (!next.entry?.unconfirmed) return;
    for (let asked = 0; ; asked++) {
      await this.d.waitTicks(ENTRY_CONFIRM_EVERY);
      if (this.done || this.phase !== 'flying' || !this.d.controller.active || this.d.controller.status().target !== next) return;
      const r = offer.confirm();
      if (r.same === 'unknown') {
        if (asked % 20 === 0) this.log.info(`fly: the ${said}'s proof for ${label} waits for the live world: ${r.line}`);
        continue;
      }
      this.d.controller.confirmEntry(r.same === 'same', r.line);
      return;
    }
  }

  /**
   * docs/dev/flight-landing.md "Choosing a landing near a goal": the landing of a flight that ends in a walk is only ever a
   * cell of the live world model with a confirmed walking path to the goal. While the target holds
   * (the goal's ground is not loaded, or nothing near it is known) the landing is looked for every
   * LOOK_EVERY ticks from RETARGET_WITHIN blocks out, and the flight retargeted once there is one (a
   * confirmed cell, or the nearest dry ground with a line saying so). A chosen cell is re-checked in
   * the descent (dry, sound, live) and searched again when it fails. Holding longer than `flyHoldS`
   * ends the flight on the nearest dry ground (`no_landing`; the walk still runs).
   */
  private async watchLanding(goal: Vec3, find: NonNullable<FlyDeps['landing']>): Promise<void> {
    // not gated on the token: the `flight` process holds control in the air and this process is paused
    // (its token moves on) until the landing, like the flight's own `.then` above
    let ticks = 0;
    let lastLook = -Infinity;
    let lastMobLook = -Infinity;
    let mobMoves = 0;
    let holdSince: number | undefined;
    let unknown = 0;
    /** Track FR3 (W3): why the landing said is being looked for again (its next line says it moved). */
    let moved: string | undefined;
    const holdTicks = this.d.settings.get('flyHoldS') * 20;
    for (;;) {
      await this.d.waitTicks(10);
      ticks += 10;
      if (this.done || this.phase !== 'flying' || !this.d.controller.active) return;
      const c = this.d.controller.status();
      if (c.phase === 'land' || c.phase === 'done') return;
      let t = this.target;
      // the brain gave a learned entry up for its fallback (the landing this flight had before the entry): that is
      // the flight's target again, and the look for a landing goes on as it did
      if (t.entry?.fallback !== undefined && c.target === t.entry.fallback) {
        (this as { target: FlyTarget }).target = t.entry.fallback as FlyTarget;
        t = this.target;
        this.log.info(`fly: the learned entry for ${t.label} was given up: the landing as without it${t.hold ? ' (looking for one)' : ''}`);
      }
      // the brain took one of the target's alternatives instead of a go-around: that landing is the flight's now
      // (not when it is the same landing with its rim given, brain.ts lookRim: that cell is re-checked as before)
      if (!t.hold && c.target !== undefined && c.target !== t && !(this.d.settings.get('flyWayDown') === true && c.target.x === t.x && c.target.z === t.z && c.target.top === t.top)) return;
      if (!t.hold) {
        // (a learned entry's target is no cell: nothing to re-check, and the body passes its aim in the air)
        if (t.entry) continue;
        // a chosen cell: re-checked every LOOK_EVERY ticks until the touchdown is near
        if (c.distance !== undefined && c.distance < 6) return;
        if (!t.cell) continue;
        // the hostiles at the chosen cell, at every look (they move, and they are known only near the body)
        // (a creeper inside its refusal range: always; other hostiles that cost LAND_MOBS.relookS or more: LAND_MOBS.relooks times)
        const price = this.mobsOn() && ticks - lastMobLook >= MOB_LOOK_EVERY ? cellPrice(t.cell, this.d.mobs!(t)) : undefined;
        const mobWhy = price?.refuse ?? (price && price.priceS >= LAND_MOBS.relookS && mobMoves < LAND_MOBS.relooks ? `hostiles that cost ${price.priceS.toFixed(0)} s (${price.note ?? ''})` : undefined);
        if (mobWhy) {
          moved = 'a hostile by the first spot';
          if (!price?.refuse) mobMoves++;
          lastMobLook = ticks;
          lastLook = ticks;
          this.log.info(`fly: the landing cell ${t.cell.x} ${t.cell.feet} ${t.cell.z} has ${mobWhy} (${Math.round(c.distance ?? 0)} blocks out, ${c.phase ?? '?'}): looking again`);
        } else {
          if (!this.d.cellOk || ticks - lastLook < LOOK_EVERY) continue;
          lastLook = ticks;
          if (this.d.cellOk(t.cell)) continue;
          moved = 'the first spot is no longer landable';
          this.log.info(`fly: the landing cell ${t.cell.x} ${t.cell.feet} ${t.cell.z} is no longer landable (${Math.round(c.distance ?? 0)} blocks out): looking again`);
        }
      } else {
        if (c.distance === undefined || c.distance > RETARGET_WITHIN) continue;
        if (c.descending === 'holding') holdSince ??= ticks;
        if (holdSince !== undefined && ticks - holdSince > holdTicks) {
          this.log.info(`fly: held ${Math.round((ticks - holdSince) / 20)} s over ${t.label} without a landing: the nearest dry ground`);
          this.d.say(`fly: no landing near ${t.label} after ${Math.round((ticks - holdSince) / 20)} s (its ground did not load or nothing walks there); landing on the nearest dry ground, then trying to walk`);
          this.d.controller.landNow('no_landing');
          return;
        }
        if (ticks - lastLook < LOOK_EVERY) continue;
        lastLook = ticks;
      }
      // (a held target's rim, the caller's hint, goes with every look)
      // (and the hold's look answers from the loaded part: `partial`)
      const hint: LandingHint | undefined = t.hold ? { ...(t.rim !== undefined ? { rim: t.rim } : {}), partial: true } : undefined;
      const plan = await find(goal, t.label, t.exact, hint);
      if (this.done || this.phase !== 'flying' || !this.d.controller.active) return;
      // (a learned entry became the flight's target while the landing was looked for: that look is void)
      if (this.target !== t) continue;
      if (plan.kind === 'unknown' || plan.kind === 'none') {
        if (++unknown % 5 === 1) this.log.info(`fly: ${plan.line} (${Math.round(c.distance ?? 0)} blocks out, ${c.phase}${c.descending ? `, ${c.descending}` : ''})`);
        if (!t.hold) {
          const held = targetFromPlan(plan, { label: t.label, goal, half: t.half, ...(t.exact !== undefined ? { exact: t.exact } : {}), ...(hint ?? {}) });
          if (this.d.controller.retarget(held)) (this as { target: FlyTarget }).target = held;
        }
        continue;
      }
      // a landing on the loaded part of the window waits for the next look only while an unloaded column could still save more walk than the wait
      if (plan.kind === 'cell' && plan.unloaded) {
        const w = holdWorth(plan.target.walkS ?? walkSeconds({ blocks: plan.walk, known: true }), walkSeconds({ blocks: plan.unloaded.bound, known: true }), LOOK_EVERY / 20);
        this.log.info(`fly: ${plan.line}; ${w.line}`);
        if (w.wait) continue;
      } else this.log.info(`fly: ${plan.line}`);
      const next = targetFromPlan(plan, { label: t.label, goal, half: t.half, ...(t.exact !== undefined ? { exact: t.exact } : {}), ...(hint ?? {}) });
      if (!t.hold && t.cell && next.cell?.x === t.cell.x && next.cell.z === t.cell.z && next.cell.feet === t.cell.feet) {
        moved = undefined;
        continue; // the same cell
      }
      if (!this.d.controller.retarget(next)) {
        this.log.info(`fly: the landing could not be moved now (${c.phase}, ${Math.round(c.distance ?? 0)} blocks out)`);
        continue;
      }
      (this as { target: FlyTarget }).target = next;
      const line = landingLine(next, plan.kind === 'goal' ? 0 : plan.walk, !t.hold ? moved : undefined);
      moved = undefined;
      if (line) this.d.say(line);
    }
  }

  private async after(t: number): Promise<void> {
    const r = this.report;
    if (!r) return;
    const s = this.d.settings;
    // stand still a moment: the landing's last corrections
    await this.d.waitTicks(5);
    if (t !== this.token) return;
    // a glide that ended under less than 1.8 of headroom (a canopy, a slab roof) leaves the body prone: dig it free
    if (this.d.prone?.() && this.d.unprone) {
      const u = await this.d.unprone();
      if (t !== this.token) return;
      this.log.info(`fly: prone after the landing: ${u.ok ? `standing again${u.dug.length ? ` after breaking ${u.dug.join(', ')}` : ''}` : `still prone (${u.why ?? '?'})`}`);
      if (!u.ok) atLevel({ level: 'quiet', priority: 'alert' }, () => this.d.say(`fly: I landed somewhere I cannot stand up (${u.why ?? '?'}); help me out`)); // an alert: stuck
    }
    const c = await this.d.kitOps.wearChestplate();
    if (t !== this.token) return;
    if (!c.ok) this.notes.push(c.reason ?? 'chestplate not put back');
    let kit = this.kit();
    const min = s.get('fireworksMin');
    if (kit.rocketsHotbar < min && kit.boxRockets > 0 && r.ok && !this.flee) {
      const f = await this.d.kitOps.refillFromBox(() => t === this.token);
      if (t !== this.token) return;
      this.notes.push(`refill after: ${f.ok ? `${plural(f.taken, 'rocket')}` : (f.reason ?? 'failed')}`);
      kit = this.kit();
      // (a box the refill could not pick up again is said, with where it stands)
      if (f.where && !f.pickedUp) this.d.say(boxLeftLine(f));
    }
    // (Track FR3, W4: an out-of-rockets landing's rockets are said by the trip's walk line after it)
    // (Track FR4, W3: nor after a flight whose warning said the rockets at hand under its need: a trip says them once)
    for (const line of (this.d.supply ?? new SupplyWatch()).check(kit, min, s.get('toolWearLimit'), { rocketsSaid: r.reason === 'no_rockets' || this.rocketsSaid })) this.d.say(line);
    if (r.ok) this.end({ ok: true });
    else this.end({ ok: false, reason: r.reason ?? 'landed_off' });
  }
}

/** The in-air holder of control: above everything while the controller flies; it never moves the body itself. */
export class FlightProcess extends BaseProcess {
  readonly name = 'flight';
  readonly kind = 'auto' as const;
  private readonly controller: FlightController;
  /** Track FR4 (W2): the trip this flight is a step of (commands-fly.ts: the FlyProcess flying now). */
  private readonly trip: (() => Process | undefined) | undefined;

  constructor(controller: FlightController, trip?: () => Process | undefined) {
    super();
    this.controller = controller;
    this.persistent = true;
    this.trip = trip;
  }

  /** Track FR4 (W2): `!status` names the trip (`!goto`'s, `!fly`'s, the trip home) the flight in the air is for. */
  holdsFor(): Process | undefined {
    return this.controller.active ? this.trip?.() : undefined;
  }

  get priority(): number {
    return FLIGHT_PRIORITY;
  }

  override wants(): boolean {
    return this.controller.active;
  }

  protected run(): void {}

  protected halt(): void {}

  status(): ProcessStatus {
    const c = this.controller.status();
    return { line: c.active ? `in the air: ${c.phase ?? '?'}${c.distance !== undefined ? `, ${plural(Math.round(c.distance), 'block')} to go` : ''}, ${plural(c.rockets, 'rocket')}` : 'on the ground' };
  }
}
