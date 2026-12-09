// Flight planning (docs/dev/flight.md "The flare landing profile"): pure geometry over the glide
// model of skills/input/physics.ts (GLIDE, glideVelocity). The cruise height from the columns under
// the straight line, the approach entry, and the landing: a model-predictive choice of a three-segment
// approach profile, re-optimised every tick from the body's real state and flown with the same pitch
// law, because the server's glide ends on ground contact and only the speeds at that contact decide
// the damage (vertical) and the slide (horizontal):
//
//   A  approach   one pitch (a dive, level, or a little up) until the flare point `flareAt` blocks
//                 before the target centre: the body comes in low and fast, below the platform top
//   B  flare      a hard pull-up (`pitchB`, -30 to -75): the pull term of the glide formula trades
//                 the speed for height (1.3 blocks/tick zoom-climbs 3 to 5 blocks); the flare ends at
//                 the top of the climb (vy back to 0), or when the speed is under SETTLE_SPEED
//   C  settle     a shallow pitch held until contact: with little speed left the glide sinks 0.1 to
//                 0.25 blocks/tick onto the platform near its centre
//
// Every tick the planner simulates the current profile and its neighbours (a hill climb over the
// four parameters; a coarse grid when it has no plan that lands) and flies the first tick of the best.
// No teleports, nothing a vanilla client could not do: yaw, pitch and the rocket are the only controls.
//
// docs/dev/flight.md "Manoeuvres", decisions/0057: `glideRollout` is the one formula-level
// rollout every planner here runs on (the path ahead, the flare profiles, the dive, the brake / elevator
// landings of brake.ts and the manoeuvre library of maneuvers.ts), and `ProfilePlanner` the one profile
// search (the flare family below, the brake family of brake.ts).
import type { Vec3 } from '../../connection/types.ts';
import { GLIDE, glideVelocity } from '../input/physics.ts';
import type { RouteHandoff } from './route/landing.ts'; // a type only
import type { EntryHandoff } from './learn/entry.ts'; // a type only

/** A landing target: the block top to stand on (feet y = `top`), its centre and half width in blocks (1 = 3 x 3). */
export interface LandingTarget {
  x: number;
  z: number;
  /** Feet height of a body standing on the platform (the block y + 1). */
  top: number;
  /** Half width of the platform in blocks (0.5 = one block, 1 = 3 x 3, 2 = 5 x 5); the ground: a large value. */
  half: number;
  /** Feet height of the ground around the platform (a glide ending there is short); default top - 24. */
  ground?: number;
  /**
   * a landing for a walk (fly then walk, docs/dev/flight-landing.md "Choosing a landing near a goal"): the cells (`columnKey`)
   * a touchdown may end in, every one of them with a confirmed walking path to the goal (the landing
   * cell's flat, dry neighbourhood); the planner scores by safety and slide room, not by the distance
   * from the centre (an off-centre touchdown in the set is as good as the centre: no go-around for it).
   */
  cells?: ReadonlySet<number>;
  /** the touchdown is only a stop on the way (with `cells`): the off-centre cost is small. */
  walk?: boolean;
  /**
   * under an overhang: the bearing (Bedrock yaw, from the target outwards) of the open
   * corridor the approach must come in along (a ceiling over the cell: no approach from elsewhere).
   */
  bearing?: number;
  /** the lowest solid above the landing cells (a ceiling under an overhang), for the log. */
  ceiling?: number;
  /**
   * not landable yet (the goal's ground is not in the live world model, or no cell is
   * confirmed): the brain holds high near it (a circle) and never lands; the trip retargets it.
   */
  hold?: boolean;
  /**
   * the feet height of the rim around a cell that lies below its surroundings (the floor of a
   * shaft): the approach entry, the glide line and the go-around are flown over the rim, not over the
   * floor (`entryTop`); only the brake / elevator landing comes down inside it.
   */
  rim?: number;
  /**
   * with `rim`, a landing flown in over what stands round it (brain.ts leftOver: roofs, fence lines and trees
   * under the descent circle): the body is under the rim (plus RIM_OVER) only within this many blocks of the centre, over
   * the landing's own cells. A plan that sinks under it farther out counts as a wall (`touchdownCheck`), whatever the cell
   * model says of the way: a fence and a wall stand half a block over their cell, and a plan that grazes one ends the
   * glide on its top. Absent: the cell model alone decides (a shaft's bore, a pit's).
   */
  rimWithin?: number;
  /**
   * a precision cell (a pillar top, a shaft floor, a cell before a wall or under a low roof:
   * landing.ts findLanding's exact goal that is not a plain flat floor): flown by the landing family
   * the cost picks, which for such a cell is the brake / elevator landing (brake.ts).
   */
  precise?: boolean;
  /**
   * docs/dev/flight-routes.md "Route landings and takeoffs": a cell the flare and the brake refuse (a cell under
   * a roof 2 above, a hole, a 1 x 1 shaft) that the route planner found a plan onto from an entry along
   * `bearing`: the brain flies the cruise to that corridor's entry and hands the last ROUTE_HANDOVER blocks to
   * the RouteTracker (brain.ts `route`), which lands it from the real state with the planner's edges.
   */
  route?: RouteHandoff;
  /**
   * docs/dev/flight-cave-learning.md "Flying in along a learned line": the flight ends along a recorded way in to a goal under a
   * roof (learn/entry.ts). `x`, `z`, `top` and `bearing` are then where the cruise is brought onto the line's lead-in in
   * the open air, not a place to land: the brain gives the body to the entry's flier there (brain.ts `entry`), which
   * flies the line under the roof and stands on `entry.goal`.
   */
  entry?: EntryHandoff;
  /**
   * docs/dev/flight-landing.md "Landing by time": the price of this landing, the walk from it to the goal in seconds
   * (landprice.ts walkSeconds: the probe's path where known, else the estimate with its risk; 0 = the goal itself),
   * and whether a probe confirmed that walk. Absent: an exact landing the caller asked for (nothing else is priced).
   */
  walkS?: number;
  walkKnown?: boolean;
  /** how `walkS` was made: by the probe's path (`path`), the path's blocks at the pace (`pace`), or unconfirmed (`unknown`). */
  walkBy?: 'path' | 'pace' | 'unknown';
  /**
   * other landings near the goal the landing search confirmed and simulated (each with its own `walkS`), the
   * cheapest first: a missed approach lands on one of them instead of a go-around when the go-around is not worth its
   * time (brain.ts, landprice.ts decideGoAround).
   */
  alternatives?: readonly LandingTarget[];
  /** the cell as the log names it (`12 64 -30`). */
  name?: string;
}

/** the height the approach is measured from: the target's top, or the rim around a shaft floor. */
export function entryTop(t: LandingTarget): number {
  return t.rim !== undefined && t.rim > t.top ? t.rim : t.top;
}

/** the key of column (x, z) in `LandingTarget.cells`. */
export function columnKey(x: number, z: number): number {
  return (x & 0xffff) * 65536 + (z & 0xffff);
}

/** the unit vector (x, z) of a Bedrock yaw (0 = +z, 90 = -x). */
export function yawDir(yaw: number): { x: number; z: number } {
  const r = (yaw * Math.PI) / 180;
  return { x: -Math.sin(r), z: Math.cos(r) };
}

/** The body as the planner sees it (feet position, blocks per tick). */
export interface FlightBody {
  pos: Vec3;
  vel: Vec3;
  onGround: boolean;
  gliding: boolean;
  boostTicks: number;
}

export const DEFAULT_CLEARANCE = 12;
/** an unknown column under the line counts this much higher than the highest known one (terrain.ts UNKNOWN_SLACK). */
export const UNKNOWN_SLACK_CRUISE = 24;
export const DEFAULT_GO_AROUNDS = 4;
/** The approach starts within this horizontal distance of the target (blocks). */
export const APPROACH_DISTANCE = 56;
/** The approach entry: this many blocks above the platform top at the approach distance. */
export const APPROACH_HEIGHT = 10;
/** Touchdown speeds the landing aims under (blocks per tick): the owner asked for landings with little to no damage. */
export const TOUCHDOWN_VY = 0.3;
export const TOUCHDOWN_H = 0.3;
/** Level flight sinks about this many blocks per block flown (measured 0.15 per tick at 1.3 blocks per tick). */
export const SINK_RATIO = 0.12;
/**
 * the glide ratio the energy model plans with: blocks of level flight per block of height.
 * The formula's steady level glide is 10.06 (1.51 blocks a tick, sinking 0.15), and the server's
 * glide matches the formula within 0.002 a tick (docs/dev/flight.md "Physics"; the 8.5 of the first
 * notes came from unsettled samples). Arriving a little high is absorbed by the approach planner and
 * the descent geometry; arriving low costs a rocket, which the margin (`glideMargin`) guards against.
 */
export const GLIDE_RATIO = 10;
/** Blocks of height one rocket buys in a back-to-back climb at the climb pitch (-38): 15.7 while it burns, the last one's momentum on top (docs/dev/flight-kit.md "Rocket economy"). */
export const ROCKET_CLIMB = 18;
/** Blocks of height one rocket fired from a level glide buys at the climb pitch, its momentum included (measured 31 on the formula; 24 at -30, 14 at -20, 6 at -10). */
export const ROCKET_CRUISE_CLIMB = 31;
/** The default spare height above the approach entry the cruise keeps (`flyMargin`). */
export const DEFAULT_MARGIN = 15;
/** The default height cap of the climb above the start (`flyMaxClimb`): a longer glide is topped up on the way. */
export const DEFAULT_MAX_CLIMB = 120;
/**
 * Track FR7 (W9): the cruise is planned at this feet height at most (the build limit, 320, less CRUISE_TOP_ROOM): the
 * climb tops out over its cruise by its momentum (crafted rockets on the Realm, round 11: 6 to 17.7 over; FR5's flat
 * trips 3 to 26.9 on the plain rocket's plan) and a cruise planned at 302.8 climbed to 319.8. Over this the glide's need
 * is topped up on the way (a rocket from the level glide), as for a climb capped by flyMaxClimb. The high cruise
 * (terrain.ts HIGH_CRUISE_Y) is a mode of its own and is not capped.
 */
export const CRUISE_TOP_ROOM = 20;
export const CRUISE_CEILING = 320 - CRUISE_TOP_ROOM;
/** Blocks of ground a rocket climb covers per block of height gained (measured 1.3 blocks/tick forward at 1.06 up). */
export const CLIMB_RUN = 1.25;
/** Below this horizontal speed the glide stalls (the dive term no longer feeds it): pitch down. */
export const STALL_SPEED = 0.55;
/** The flare ends once the speed is under this (the settle segment takes over). */
export const SETTLE_SPEED = 0.35;
/** The flare never lasts longer than this many ticks. */
export const FLARE_MAX = 40;
/** The yaw law stops turning towards the target this close to it (the bearing flips when passing it). */
export const YAW_FREEZE = 1.5;

export const hdist = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.hypot(a.x - b.x, a.z - b.z);

/** Bedrock yaw (0 = +z, 90 = -x) that looks from `from` towards `to`. */
export function yawTo(from: { x: number; z: number }, to: { x: number; z: number }): number {
  return (Math.atan2(-(to.x - from.x), to.z - from.z) * 180) / Math.PI;
}

/** Signed smallest difference b - a in degrees, in (-180, 180]. */
export function yawDiff(a: number, b: number): number {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Turn `yaw` towards `want` by at most `maxStep` degrees (a smooth turn the server follows without corrections). */
export function turnTowards(yaw: number, want: number, maxStep = 15): number {
  const d = yawDiff(yaw, want);
  return Math.abs(d) <= maxStep ? want : yaw + Math.sign(d) * maxStep;
}

/** The approach yaw law (the brain and the simulation share it): turn towards the target, frozen within YAW_FREEZE blocks. */
export function approachYaw(yaw: number, pos: { x: number; z: number }, target: { x: number; z: number }): number {
  return hdist(pos, target) > YAW_FREEZE ? turnTowards(yaw, yawTo(pos, target)) : yaw;
}

/** Integer columns under the straight line from `a` to `b` (both ends included). */
export function columnsAlong(a: { x: number; z: number }, b: { x: number; z: number }): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  const n = Math.max(1, Math.ceil(hdist(a, b)));
  const seen = new Set<string>();
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const x = Math.floor(a.x + (b.x - a.x) * t);
    const z = Math.floor(a.z + (b.z - a.z) * t);
    const k = `${x},${z}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ x, z });
  }
  return out;
}

/**
 * The cruise height (the energy model of docs/dev/flight-kit.md "Rocket economy"): what a glide at
 * GLIDE_RATIO from the top of the climb down to the approach entry needs, with the glide margin to
 * spare (`glideMargin`) and the distance the climb itself covers taken off (about CLIMB_RUN blocks per
 * block climbed; two rounds settle the circular estimate), capped at `maxClimb` above the start (a
 * longer glide is topped up on the way: one rocket from a level glide buys about ROCKET_CRUISE_CLIMB
 * blocks, cheaper than a level boost) and at CRUISE_CEILING (Track FR7); never under `clearance` above every known column top under the
 * straight line (with any unknown column, 24 more: unknown is not air) nor under the approach entry. (Track

 * AU's `flyCruise` cap above the higher end is gone: it made every long flight cruise 25 blocks up and
 * boost level every 100 blocks.) `skyTop(x, z)` = the highest solid block of the column (undefined =
 * unknown).
 */
export function cruiseHeight(
  from: Vec3,
  target: LandingTarget,
  skyTop: (x: number, z: number) => number | undefined,
  o: { clearance?: number; margin?: number; maxClimb?: number } = {},
): { y: number; highest: number | undefined; unknown: number; needed: number } {
  const clearance = o.clearance ?? DEFAULT_CLEARANCE;
  const margin = o.margin ?? DEFAULT_MARGIN;
  const maxClimb = o.maxClimb ?? DEFAULT_MAX_CLIMB;
  let highest: number | undefined;
  let startTop: number | undefined;
  let unknown = 0;
  for (const c of columnsAlong(from, target)) {
    const t = skyTop(c.x, c.z);
    // the start's own platform (under the feet, within 6 blocks) gets the clearance but not the unknown slack (e2e: from a
    // 3x3 platform 200 up its top + clearance + 24 climbed the flight 50 blocks before the glide down)
    if (t !== undefined && t < from.y && hdist(c, from) <= 6) {
      startTop = Math.max(startTop ?? t, t);
      continue;
    }
    if (t === undefined) unknown++;
    else if (highest === undefined || t > highest) highest = t;
  }
  // unknown columns are not air: they count as the highest known column plus UNKNOWN_SLACK (24; terrain.ts)
  const along = highest === undefined ? Math.max(from.y, entryTop(target)) : highest + 1 + clearance + (unknown > 0 ? UNKNOWN_SLACK_CRUISE : 0);
  const terrain = Math.max(along, startTop === undefined ? -Infinity : startTop + 1 + clearance);
  if (startTop !== undefined && (highest === undefined || startTop > highest)) highest = startTop;
  const distance = hdist(from, target);
  const entry = entryTop(target) + APPROACH_HEIGHT;
  // the glide slope from the approach entry: the cruise is flown after the climb, which itself covers
  // about CLIMB_RUN blocks per block climbed (two rounds settle the circular estimate)
  const spare = glideMargin(margin, distance);
  let needed = entry + spare + 2;
  for (let i = 0; i < 2; i++) {
    const climbRun = Math.max(0, needed - from.y) * CLIMB_RUN;
    needed = entry + Math.max(0, distance - APPROACH_DISTANCE - climbRun) / GLIDE_RATIO + spare + 2;
  }
  // (Track FR7, W9: never planned within CRUISE_TOP_ROOM of the build limit for the glide alone; the terrain and the
  // approach entry still win, and a start already over the ceiling is not climbed down from)
  const y = Math.max(terrain, Math.min(needed, from.y + maxClimb, Math.max(CRUISE_CEILING, from.y)), entry + 2);
  return { y, highest, unknown, needed };
}

/**
 * The spare height the cruise keeps above the glide line towards a target `distance` blocks away:
 * the full `margin` (flyMargin, 15) from 600 blocks on, less for a short glide (the glide ratio's
 * error grows with the distance flown: about 3 blocks per 100), none under 150 blocks (a short
 * flight's climb overshoots by its momentum anyway, and the approach planner wants the body low:
 * the offline trips go around when it arrives 15 above the entry at 300 blocks).
 */
export function glideMargin(margin: number, distance: number): number {
  return Math.min(margin, Math.max(0, distance / 30 - 5));
}

/** The feet height from which a glide at GLIDE_RATIO reaches the approach entry of `target` from `distance` blocks out (the glide line). */
export function glideLine(target: LandingTarget, distance: number): number {
  return entryTop(target) + APPROACH_HEIGHT + Math.max(0, distance - APPROACH_DISTANCE) / GLIDE_RATIO;
}

/**
 * The climb pitch of one rocket fired from a level glide that should buy about `gain` blocks (its
 * momentum included), from the formula's table: -10 buys 6, -20 14, -30 24, -38 31 (the efficient
 * climb pitch; steeper buys more but leaves the speed near the stall). Rounded to 5 degrees, never
 * steeper than the climb pitch.
 */
export function rocketPitchFor(gain: number): number {
  const table: readonly (readonly [number, number])[] = [
    [6, -10],
    [14, -20],
    [24, -30],
    [31, -38],
  ];
  const climb = table[table.length - 1]![1];
  if (gain <= table[0]![0]) return table[0]![1];
  for (let i = 1; i < table.length; i++) {
    const [g0, p0] = table[i - 1]!;
    const [g1, p1] = table[i]!;
    if (gain <= g1) return Math.max(climb, Math.round((p0 + ((gain - g0) / (g1 - g0)) * (p1 - p0)) / 5) * 5);
  }
  return climb;
}

// ---- the sky over the takeoff, the path ahead, the descent geometry ----------------------

/** A cell query over the world model: true = solid, false = air, undefined = not loaded. */
export type CellQuery = (x: number, y: number, z: number) => boolean | undefined;

export type SkyCheck = { ok: true; yaw: number } | { ok: false; roofY: number; above: number; ahead: number; line: string };

/**
 * Open sky over the takeoff (docs/dev/flight.md "Takeoff and roofs"): the start's column must be
 * free from the head up to `cruiseY`, its eight neighbours from two above the head (a trunk beside the
 * bot is no roof), and the columns of the first `run` blocks along the heading above the climb cone
 * (TAKEOFF_CONE: the feet's height less 2 for the first 3 blocks, then rising 0.6 per block, the
 * measured climb's slope with a berth: a bump on the ground 10 out is under the cone, a tree is not);
 * an unknown cell counts as blocked here (unlike the cruise's skyQuery: a roof the model has not
 * loaded is still a roof). A roof over the start refuses; a blocked run along the target's bearing
 * tries other headings (30 degrees apart, the nearest first) and returns the first free one as the
 * takeoff heading: the climb holds it until it is above the obstacle.
 */
export const TAKEOFF_CONE = Object.freeze({ flat: 3, slope: 0.6, berth: 2 });
export function takeoffSky(from: Vec3, target: { x: number; z: number }, cruiseY: number, run: number, cell: CellQuery): SkyCheck {
  const fx = Math.floor(from.x);
  const fz = Math.floor(from.z);
  const feet = Math.floor(from.y);
  const y1 = Math.min(319, Math.ceil(cruiseY));
  const roof = (x: number, z: number, y0: number): number | undefined => {
    for (let y = Math.max(y0, feet + 1); y <= y1; y++) if (cell(x, y, z) !== false) return y;
    return undefined;
  };
  const refuse = (y: number, ahead: number): SkyCheck => {
    const above = y - feet;
    return { ok: false, roofY: y, above, ahead, line: `fly: no open sky here (roof at y ${y}, ${above} block${above === 1 ? '' : 's'} up${ahead > 0 ? `, ${ahead} ahead` : ''}); walk outside first` };
  };
  let lowest: { y: number; ahead: number } | undefined;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const y = roof(fx + dx, fz + dz, dx === 0 && dz === 0 ? feet + 1 : feet + 3);
      if (y !== undefined && (!lowest || y < lowest.y)) lowest = { y, ahead: 0 };
    }
  }
  if (lowest) return refuse(lowest.y, 0);
  const bearing = yawTo(from, target);
  const runClear = (yaw: number): { y: number; ahead: number } | undefined => {
    const r = (yaw * Math.PI) / 180;
    const dir = { x: -Math.sin(r), z: Math.cos(r) };
    for (let i = 1; i <= run; i++) {
      const cone = feet - TAKEOFF_CONE.berth + Math.max(0, i - TAKEOFF_CONE.flat) * TAKEOFF_CONE.slope;
      const y = roof(Math.floor(from.x + dir.x * i), Math.floor(from.z + dir.z * i), Math.ceil(cone));
      if (y !== undefined) return { y, ahead: i };
    }
    return undefined;
  };
  let first: { y: number; ahead: number } | undefined;
  for (const off of [0, 30, -30, 60, -60, 90, -90, 120, -120, 150, -150, 180]) {
    const yaw = bearing + off;
    const hit = runClear(yaw);
    if (!hit) return { ok: true, yaw };
    first ??= hit;
  }
  return refuse(first!.y, first!.ahead);
}

/**
 * The path ahead: the glide of `ticks` ticks from `body` with `yaw` and `pitch` held, on
 * the formula, against the world model's solid cells (unknown = free). The tick of the first hit, or
 * undefined when the path is clear. Checked at every tick's end and midpoint like the landing's
 * simulation (a one-block wall is thinner than a tick of flight).
 */
export function pathAhead(body: FlightBody, yaw: number, pitch: number, ticks: number, obstacle: Obstacle): number | undefined {
  const look = { yaw, pitch };
  return glideRollout(body, yaw, pitch, ticks, () => look, (k) => (hitsObstacle(obstacle, k.next) || hitsObstacle(obstacle, midpoint(k.pos, k.next)) ? k.t : undefined)).result;
}

// ---- the shared rollout -----------------------------------------------------------------

/** The body a rollout law sees at the start of a tick (feet, blocks a tick) with the look it holds. */
export interface RolloutState {
  pos: Vec3;
  vel: Vec3;
  boostTicks: number;
  yaw: number;
  pitch: number;
}

/** A rollout law's controls for one tick: the look, a rocket (only when none burns), or `done` (the law ends before this tick). */
export interface RolloutLook {
  yaw: number;
  pitch: number;
  fire?: boolean;
  done?: boolean;
}

/** One tick of a rollout for the checker: from `pos` to `next` with the tick's velocity and look. */
export interface RolloutTick {
  t: number;
  pos: Vec3;
  next: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  boosting: boolean;
}

export interface RolloutEnd<R> {
  /** What the checker returned (it ended the rollout), else undefined. */
  result: R | undefined;
  /** Ticks flown (the law's `done` tick is not flown). */
  ticks: number;
  /** The law said it was done. */
  done: boolean;
  /** The state after the last flown tick (the tick the checker stopped included). */
  pos: Vec3;
  vel: Vec3;
  boostTicks: number;
  yaw: number;
  pitch: number;
  /** Rockets the law fired. */
  rockets: number;
}

/** The midpoint of a tick's move (a one-block wall is thinner than a tick of flight: checked at the end and the midpoint). */
export const midpoint = (a: Vec3, b: Vec3): Vec3 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });

/**
 * the one formula-level rollout of the flight planners (the path ahead, the flare profiles, the
 * dive, the brake / elevator landings, the manoeuvre library): from `body` with the look (`yaw`, `pitch`)
 * the law sees first, each tick `law` gives the look (and a rocket: `GLIDE.boostTicks` of boost from this
 * tick on, as stepBody's `boostStart`), glideVelocity moves the body (no collisions: the checker sees the
 * world), and `check` sees the tick's move; a value from it ends the rollout. Pure.
 */
export function glideRollout<R>(
  body: { pos: Vec3; vel: Vec3; boostTicks: number },
  yaw: number,
  pitch: number,
  ticks: number,
  law: (s: RolloutState, t: number) => RolloutLook,
  check?: (k: RolloutTick) => R | undefined,
): RolloutEnd<R> {
  let pos = { ...body.pos };
  let vel = { ...body.vel };
  let boost = body.boostTicks;
  let y = yaw;
  let p = pitch;
  let rockets = 0;
  for (let t = 1; t <= ticks; t++) {
    const look = law({ pos, vel, boostTicks: boost, yaw: y, pitch: p }, t);
    if (look.done) return { result: undefined, ticks: t - 1, done: true, pos, vel, boostTicks: boost, yaw: y, pitch: p, rockets };
    if (look.fire && boost <= 0) {
      boost = GLIDE.boostTicks;
      rockets++;
    }
    y = look.yaw;
    p = look.pitch;
    const boosting = boost > 0;
    vel = glideVelocity(vel, y, p, boosting);
    if (boost > 0) boost--;
    const nx = { x: pos.x + vel.x, y: pos.y + vel.y, z: pos.z + vel.z };
    const r = check?.({ t, pos, next: nx, vel, yaw: y, pitch: p, boosting });
    if (r !== undefined) return { result: r, ticks: t, done: false, pos: nx, vel, boostTicks: boost, yaw: y, pitch: p, rockets };
    pos = nx;
  }
  return { result: undefined, ticks, done: false, pos, vel, boostTicks: boost, yaw: y, pitch: p, rockets };
}

/** for the probes only (scripts/land-site-probe.ts `--old`): `clear` false flies the descent as it was before the track, to measure what it changed. Nothing in the bot sets it. */
export const LAND_SWITCH = { clear: true };

/** Radii the descent spiral may use (blocks); the circle's columns must be free this much farther out (the body strays from the circle). */
export const SPIRAL_RADII = Object.freeze({ min: 6, max: 24, berth: 4 });

export interface SpiralFit {
  centre: { x: number; z: number };
  radius: number;
}

/**
 * docs/dev/flight-landing.md "Coming down on the chosen landing": how low a descent circle is flown. `spiralFit`
 * asks only that the columns under the circle are lower than the height the circle BEGINS at (the exit height less 3),
 * and the circle was flown on to 10 under its exit height, which for a circle round the target is 6 over the target's
 * floor: roofs, fence lines and trees 3 to 11 over the floor under the circle were flown into (the Realm, 2026-11-13: 10
 * flights of 10 came down on the roofs round the landing they had chosen, 8 to 12 blocks from its centre).
 *
 *   over   the circle is never flown lower than this over the highest column under it (the body is 0.6 high and sinks
 *          0.15 to 0.2 a tick; a fence or a wall stands half a block over its cell, which the column tops do not say)
 *   turn   a circle round the target is left this much higher still, plus `slope` for every block of its radius: the
 *   slope  height the way in from the circle to the centre takes (a quarter turn at 0.65 a tick sinks about 2.5, the
 *          glide in 0.17 a tick at 0.65: 0.26 a block), so that the body comes over the centre still over that column
 *   rim    columns no higher than this over the target's floor under a circle round it change nothing (open ground, a
 *          fence on it): the circle is flown down to 6 over the floor and the landing is flown from there as before
 */
export const SPIRAL_CLEAR = Object.freeze({ over: 3, turn: 2.5, slope: 0.26, rim: 2 });

/** what stands under a descent circle (`ring`: within the berth of it) and under or inside it (`top`), as feet heights; undefined where no column is known. */
export interface SpiralTops {
  ring: number | undefined;
  top: number | undefined;
}

/** the tops under and inside the circle `fit` (plan.ts discTop over the ring the body flies in, and over the whole disc). */
export function spiralTops(fit: SpiralFit, skyTop: (x: number, z: number) => number | undefined): SpiralTops {
  return { ring: discTop(fit.centre, fit.radius + SPIRAL_RADII.berth, skyTop, Math.max(0, fit.radius - SPIRAL_RADII.berth)), top: discTop(fit.centre, fit.radius + SPIRAL_RADII.berth, skyTop) };
}

/** a landing flown in over what stands round it keeps the feet this far over the highest of it until it is over its own cells (LandingTarget.rimWithin). */
export const RIM_OVER = 1.5;
/** the least reach of `rimWithin` (the elevator keeps station within 0.15 of the centre; the body is 0.6 wide). */
export const RIM_WITHIN_MIN = 0.8;

/**
 * how far from a landing's centre the body may come down under its rim (`LandingTarget.rimWithin`): the
 * distance to the nearest column that is not one of its cells, less the body's half width; without cells its half width.
 */
export function rimReach(target: Pick<LandingTarget, 'x' | 'z' | 'half' | 'cells'>): number {
  if (!target.cells) return Math.max(RIM_WITHIN_MIN, target.half - 0.3);
  const cx = Math.floor(target.x);
  const cz = Math.floor(target.z);
  const r = Math.ceil(target.half) + 1;
  let near = target.half + 0.5;
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      if (target.cells.has(columnKey(cx + dx, cz + dz))) continue;
      // the nearest point of that column to the centre
      const px = Math.max(cx + dx, Math.min(target.x, cx + dx + 1));
      const pz = Math.max(cz + dz, Math.min(target.z, cz + dz + 1));
      near = Math.min(near, Math.hypot(px - target.x, pz - target.z));
    }
  }
  return Math.max(RIM_WITHIN_MIN, near - 0.3);
}

/**
 * docs/dev/flight-landing.md "The way down to the landing"; decisions/0085; the setting `flyWayDown`: a landing with
 * something standing round it is flown in over that and straight down from the start, as the bot flies one whose
 * descent circle was left over roofs: the highest column within `reach` blocks of its centre is its rim.
 *
 *   reach  the columns that count: a circle of radius 10 round the landing and its berth (SPIRAL_RADII), the circle the
 *          descent then fits round it (spiralFit needs every column within 10 lower than the rim + 13)
 *   min    a rim no higher than this over the floor is none (open ground, a fence on it: SPIRAL_CLEAR.rim), and the
 *          landing is flown as it was
 *   max    a rim higher than this is no way down (the elevator sinks 0.15 to 0.3 a tick: 48 blocks are 8 to 16 s; the
 *          deepest flown is 46, the pit test)
 *   far    after a missed approach whose best plan met a wall farther out than `reach`, the columns out to that wall
 *          (and 4) count, at most this far
 *   circle the descent circle round such a landing is no wider than this (the landing search simulates the way in from a
 *          circle of this radius: landing.ts overLands), and it is left no lower than the way in from it needs: `wayIn`
 */
export const OVER = Object.freeze({ reach: 14, min: SPIRAL_CLEAR.rim, max: 48, far: 44, circle: 10 });

/**
 * the height a descent circle of `radius` round a landing with a rim is left at the latest: over the rim (and
 * over `top`, the highest column under or inside the circle, where that is higher) by what was measured for the
 * way in from a circle to its centre (SPIRAL_CLEAR: 3, the quarter turn's 2.5 and 0.26 a block of the radius). The
 * circle's own low end (10 under its exit: 6 over the rim) is under that from a radius of 2 on: a body that left a
 * circle of 24 there met the rim's plane 14 blocks before the centre (the brake's plan `wall`, a go-around).
 */
export function wayIn(rim: number, top: number | undefined, radius: number): number {
  return Math.max(rim, top ?? -Infinity) + SPIRAL_CLEAR.over + SPIRAL_CLEAR.turn + SPIRAL_CLEAR.slope * radius;
}

/** the rim of a landing (see OVER), or why it has none: `unknown` (a column within reach is not known), `roof` (something stands over its own centre), `low` (nothing stands round it), `high` (too high to sink down from); `over`: how high over the floor that is. */
export type LandingRim = { rim: number; why?: undefined } | { rim?: undefined; why: 'unknown' | 'roof' | 'low' | 'high'; over: number };

export function landingRim(target: Pick<LandingTarget, 'x' | 'z' | 'top'>, skyTop: (x: number, z: number) => number | undefined, reach: number = OVER.reach): LandingRim {
  const cx = Math.floor(target.x);
  const cz = Math.floor(target.z);
  const own = skyTop(cx, cz);
  if (own === undefined) return { why: 'unknown', over: 0 };
  // (the landing's own column ends at its floor: a higher top is a roof over it, and nothing comes straight down through that)
  if (own + 1 > target.top + 0.5) return { why: 'roof', over: own + 1 - target.top };
  let rim = target.top;
  const r = Math.ceil(reach);
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      if (Math.hypot(dx, dz) > reach) continue;
      const t = skyTop(cx + dx, cz + dz);
      if (t === undefined) return { why: 'unknown', over: 0 };
      if (t + 1 > rim) rim = t + 1;
    }
  }
  const over = rim - target.top;
  if (over <= OVER.min) return { why: 'low', over };
  if (over > OVER.max) return { why: 'high', over };
  return { rim };
}

/** the feet height (the block's y + 1) of the highest known column from `inner` to `radius` blocks from `centre`; undefined when none is known. */
export function discTop(centre: { x: number; z: number }, radius: number, skyTop: (x: number, z: number) => number | undefined, inner = 0): number | undefined {
  const cx = Math.floor(centre.x);
  const cz = Math.floor(centre.z);
  const r = Math.ceil(radius);
  let top: number | undefined;
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      const d = Math.hypot(dx, dz);
      if (d > radius || d < inner) continue;
      const t = skyTop(cx + dx, cz + dz);
      if (t !== undefined && (top === undefined || t + 1 > top)) top = t + 1;
    }
  }
  return top;
}

/**
 * the height a descent circle of `radius` is left at the latest, whatever the heading. A circle beside the
 * approach line (`inward` false): `over` over the highest column under it. A circle round the target itself (`inward`:
 * the body still has to come in from the circle to the centre): when something under it stands more than `rim` over
 * `floor` (the target's floor, or its rim), `over` over the highest column under or inside it, and the way in higher.
 * Undefined: nothing known under the circle, or nothing that high (the circle's own rule alone: 10 under its exit).
 */
export function spiralFloor(tops: SpiralTops, radius: number, inward: boolean, floor: number): number | undefined {
  if (tops.ring === undefined) return undefined;
  if (!inward) return tops.ring + SPIRAL_CLEAR.over;
  if (tops.ring <= floor + SPIRAL_CLEAR.rim) return undefined;
  return Math.max(tops.ring, tops.top ?? -Infinity) + SPIRAL_CLEAR.over + SPIRAL_CLEAR.turn + SPIRAL_CLEAR.slope * radius;
}

/**
 * The descent geometry (docs/dev/flight.md "Descent geometry"): the largest circle of radius
 * SPIRAL_RADII.min to .max around `centre` whose columns (out to the radius plus the berth) are all
 * lower than `below` (the height the body will come down to in the circle, minus a margin), from the
 * world model's column tops (`skyTop`: the highest solid block, undefined = unknown, which blocks).
 * Undefined when none fits.
 */
export function spiralFit(centre: { x: number; z: number }, below: number, skyTop: (x: number, z: number) => number | undefined): SpiralFit | undefined {
  const cx = Math.floor(centre.x);
  const cz = Math.floor(centre.z);
  // the farthest free ring: every column within r + berth lower than `below`
  const rMax = SPIRAL_RADII.max + SPIRAL_RADII.berth;
  let free = Infinity;
  for (let dx = -rMax; dx <= rMax; dx++) {
    for (let dz = -rMax; dz <= rMax; dz++) {
      const d = Math.hypot(dx, dz);
      if (d > rMax || d >= free) continue;
      const t = skyTop(cx + dx, cz + dz);
      if (t === undefined || t + 1 >= below) free = d;
    }
  }
  // the circle's radius must stay strictly inside the free ring by the berth (a wall 10 out blocks a radius of 6)
  const radius = Math.min(SPIRAL_RADII.max, Math.ceil(free - SPIRAL_RADII.berth) - 1);
  if (radius < SPIRAL_RADII.min) return undefined;
  return { centre: { x: cx + 0.5, z: cz + 0.5 }, radius };
}

/**
 * The yaw that follows a circle of `radius` around `centre` (pure pursuit on the circle: aim about
 * 10 blocks ahead along it, `dir` +1 = clockwise seen from above in Bedrock's yaw sense), turning
 * from `yaw` by at most 15 degrees a tick.
 */
export function circleYaw(yaw: number, pos: { x: number; z: number }, centre: { x: number; z: number }, radius: number, dir: 1 | -1): number {
  const ang = Math.atan2(pos.z - centre.z, pos.x - centre.x);
  const d = Math.max(1e-6, hdist(pos, centre));
  // far outside the circle: head for the nearest point of it; on it: a point 10 blocks ahead along it
  const ahead = d > radius + 10 ? 0.15 : 10 / radius;
  const a = ang + dir * ahead;
  const aim = { x: centre.x + Math.cos(a) * radius, z: centre.z + Math.sin(a) * radius };
  return turnTowards(yaw, yawTo(pos, aim), 15);
}

export type TouchdownKind = 'landed' | 'short' | 'over' | 'wall' | 'none';

/** A solid cell at integer (x, y, z) the body must not fly through (the world model; unknown = false). */
export type Obstacle = (x: number, y: number, z: number) => boolean;

export interface Touchdown {
  kind: TouchdownKind;
  /** Feet position at the end of the simulated glide. */
  pos: Vec3;
  /** The velocity of the last airborne tick: what hits the ground. */
  vel: Vec3;
  ticks: number;
  /** Horizontal distance from the platform centre at touchdown. */
  off: number;
}

// ---- the approach profile -------------------------------------------------------------------------

/**
 * The approach profile (see the file comment): two approach segments (the first bleeds speed or
 * loses height, the second brings the body to the flare point), the flare and the settle. Measured
 * on the glide formula (docs/dev/flight-landing.md "Choosing a landing near a goal"): the zoom climb of the flare grows with the square
 * of the speed (from 0.9 blocks/tick a -60 flare climbs 0.4 blocks, from 1.2 about 7, from 1.6 about
 * 20), so a landing bleeds the speed to about 0.9 before the flare and settles from under a block up.
 */
export interface ApproachProfile {
  /** A1: the pitch held for `ticksA1` ticks. */
  pitchA1: number;
  ticksA1: number;
  /** A2: the pitch held until the flare point. */
  pitchA2: number;
  /** The flare starts this many blocks (horizontal) before the target centre. */
  flareAt: number;
  /** B: the flare pitch (negative = looking up). */
  pitchB: number;
  /** C: the settling pitch until contact. */
  pitchC: number;
}

export type ProfilePhase = 'A1' | 'A2' | 'B' | 'C';

/** Where the flown profile is (the planner keeps it; the simulation starts from it). */
export interface ProfileState {
  phase: ProfilePhase;
  /** Ticks spent in A1. */
  ticksA: number;
  /** B: the body rose (vy > 0) since the flare began. */
  rose: boolean;
  /** Ticks spent in B. */
  flareTicks: number;
}

export const PROFILE_START: Readonly<ProfileState> = Object.freeze({ phase: 'A1', ticksA: 0, rose: false, flareTicks: 0 });

/** The pitch law of a profile: the pitch for this tick and the state after it (pure). */
export function profilePitch(prof: ApproachProfile, st: ProfileState, pos: Vec3, vel: Vec3, target: LandingTarget): { pitch: number; next: ProfileState } {
  let { phase, ticksA, rose, flareTicks } = st;
  if (phase === 'A1') {
    if (ticksA >= prof.ticksA1) phase = 'A2';
    else ticksA++;
  }
  if ((phase === 'A1' || phase === 'A2') && hdist(pos, target) <= prof.flareAt) phase = 'B';
  if (phase === 'B') {
    const h = Math.hypot(vel.x, vel.z);
    if (vel.y > 0) rose = true;
    if ((rose && vel.y <= 0) || h < SETTLE_SPEED || flareTicks >= FLARE_MAX) phase = 'C';
    else flareTicks++;
  }
  const pitch = phase === 'A1' ? prof.pitchA1 : phase === 'A2' ? prof.pitchA2 : phase === 'B' ? prof.pitchB : prof.pitchC;
  return { pitch, next: { phase, ticksA, rose, flareTicks } };
}

/**
 * Simulate the glide along `prof` from `body` (in profile state `st`), the yaw turning towards the
 * target each tick as the brain flies it, until the feet touch the platform top, pass the target,
 * hit its side, reach the ground, or `maxTicks`.
 */
export function simulateProfile(body: FlightBody, yaw: number, target: LandingTarget, prof: ApproachProfile, st: ProfileState = PROFILE_START, maxTicks = 240, obstacle?: Obstacle): Touchdown {
  let ps = st;
  const r = glideRollout(
    body,
    yaw,
    0,
    maxTicks,
    (s) => {
      const y = approachYaw(s.yaw, s.pos, target);
      const { pitch, next } = profilePitch(prof, ps, s.pos, s.vel, target);
      ps = next;
      return { yaw: y, pitch };
    },
    touchdownCheck(target, obstacle, true),
  );
  return r.result ?? { kind: 'none', pos: r.pos, vel: r.vel, ticks: maxTicks, off: hdist(r.pos, target) };
}

/**
 * The touchdown checker of a landing rollout (the flare's and, the brake's): the feet crossing
 * the target's top inside its footprint (`landed`), just beside it or on the ground (`short`), into its
 * side from below or into a solid cell of the world model in the body's box (`wall`; near the target only
 * the cells from its top up count, with a thin berth: a wall on a platform, a ceiling over an overhang,
 * a shaft's walls), and with `over` the target passed above its top (the flare's overshoot; the brake
 * comes back to the cell, so it has none).
 */
export function touchdownCheck(target: LandingTarget, obstacle: Obstacle | undefined, over: boolean, nearBerth = NEAR_BERTH): (k: RolloutTick) => Touchdown | undefined {
  const inside = (p: Vec3): boolean => onTarget(target, p);
  const ground = target.ground ?? target.top - 24;
  // near the target only its floor (and below) is no obstacle, with a thin berth: a wall on a
  // platform, a ceiling over an overhang landing still count (before, the whole check stopped there)
  const nearObstacle: Obstacle | undefined = obstacle ? (x, y, z) => y >= target.top && obstacle(x, y, z) : undefined;
  const nearZone = target.half + 0.6 + OBSTACLE_BERTH;
  // a landing flown in over what stands round it: under the rim only over its own cells (LandingTarget.rimWithin)
  const rimLow = target.rim !== undefined && target.rimWithin !== undefined ? target.rim + RIM_OVER : undefined;
  return ({ t, pos, next: nx, vel }) => {
    if (rimLow !== undefined && nx.y < rimLow && nx.y > target.top && hdist(nx, target) > target.rimWithin!) return { kind: 'wall', pos: nx, vel, ticks: t, off: hdist(nx, target) };
    // crossing the platform's top plane inside the footprint: touchdown (far from the platform the body
    // just flies on below its top: the approach comes in low on purpose)
    if (pos.y >= target.top && nx.y <= target.top) {
      const f = (pos.y - target.top) / Math.max(1e-9, pos.y - nx.y);
      const at = { x: pos.x + (nx.x - pos.x) * f, y: target.top, z: pos.z + (nx.z - pos.z) * f };
      if (inside(at)) return { kind: 'landed', pos: at, vel, ticks: t, off: hdist(at, target) };
      if (hdist(at, target) <= target.half + 1.2) return { kind: 'short', pos: at, vel, ticks: t, off: hdist(at, target) }; // just beside it: a miss
    }
    // into the side of the platform while below its top (the approach from below pulled up too late)
    if (nx.y < target.top && inside(nx) && !inside(pos)) return { kind: 'wall', pos: nx, vel, ticks: t, off: hdist(nx, target) };
    // the ground around the platform
    if (nx.y <= ground) return { kind: 'short', pos: nx, vel, ticks: t, off: hdist(nx, target) };
    // a block in the way of the body's box (0.6 wide, 0.6 high while gliding; the platform's own top row is the landing)
    // (checked at the step's end and its midpoint: a one-block wall is thinner than a tick of flight)
    if (obstacle) {
      const mid = midpoint(pos, nx);
      const near = hdist(nx, target) <= nearZone;
      const o = near ? nearObstacle! : obstacle;
      const berth = near ? nearBerth : OBSTACLE_BERTH;
      if (hitsObstacle(o, nx, berth) || hitsObstacle(o, mid, berth)) return { kind: 'wall', pos: nx, vel, ticks: t, off: hdist(nx, target) };
    }
    // past the target above its top: overshoot
    if (over) {
      const toT = { x: target.x - nx.x, z: target.z - nx.z };
      if (nx.y > target.top && hdist(nx, target) > target.half + 0.5 && toT.x * vel.x + toT.z * vel.z < 0 && hdist(pos, target) < target.half + 3) {
        return { kind: 'over', pos: nx, vel, ticks: t, off: hdist(nx, target) };
      }
    }
    return undefined;
  };
}

/**
 * The cost of a simulated touchdown (lower is better; `landed` with a near stall at the centre is
 * about 0). The misses carry a gradient (how high it passed, how far it fell short) for the search.
 */
export function touchdownCost(td: Touchdown, target: LandingTarget): number {
  const h = Math.hypot(td.vel.x, td.vel.z);
  if (td.kind === 'landed' && target.walk && target.cells) {
    // a landing for a walk: anywhere in the confirmed cells is fine; what counts is the damage
    // (vy), the slide staying inside the cells (the server slides up to 0.8 further than the model) and time
    const vy = Math.max(0, -td.vel.y - TOUCHDOWN_VY);
    const hs = Math.max(0, h - WALK_TOUCHDOWN_H);
    const out = slideOut(target, td.pos, td.vel, h * 1.2 + SERVER_SLIDE);
    return td.off * WALK_OFF_COST + vy * 40 + hs * 25 + out * 30 + Math.max(0, td.ticks - 60) * TICK_COST;
  }
  if (td.kind === 'landed') {
    const vy = Math.max(0, -td.vel.y - TOUCHDOWN_VY);
    const hs = Math.max(0, h - TOUCHDOWN_H);
    // the slide after touchdown must stay on the platform: speed counts against the room left
    const room = Math.max(0.05, target.half + 0.5 - td.off);
    // the time term keeps a plan from parachuting down at stall speed for hundreds of ticks (an emergency landing from high up)
    const time = Math.max(0, td.ticks - 60) * TICK_COST;
    if (target.precise || target.half < 1) {
      // a precision cell (a pillar top, a shaft floor; any target a block wide): the server's own slide
      // (0.6 to 0.8 more than the model's after a flared touchdown at 0.33) counts too, in proportion to the speed;
      // a brake touchdown nearly stopped slides nothing. With cells the room is the cells' (a 2x2 shaft floor)
      const slide = h * 1.2 + SERVER_SLIDE * Math.min(1, h / FLARE_TOUCHDOWN_H);
      const out = target.cells ? slideOut(target, td.pos, td.vel, slide) * slide : Math.max(0, slide - room);
      return td.off * 2 + vy * 40 + hs * 40 + out * 30 + time;
    }
    return td.off * 2 + vy * 40 + hs * 40 + Math.max(0, h * 1.2 - room) * 30 + time;
  }
  if (td.kind === 'wall') return 200 + h * 30 + Math.max(0, target.top - td.pos.y) * 2;
  if (td.kind === 'over') return 120 + Math.max(0, td.pos.y - target.top) * 3 + td.off;
  if (td.kind === 'short') return 80 + td.off * 2;
  return 60 + td.off;
}

/**
 * the touchdown point `at` is on the target: inside the confirmed cells of a walk landing,
 * else inside the platform's footprint (half + 0.2).
 */
export function onTarget(target: LandingTarget, at: { x: number; z: number }): boolean {
  if (target.cells) return target.cells.has(columnKey(Math.floor(at.x), Math.floor(at.z)));
  return Math.abs(at.x - target.x) <= target.half + 0.2 && Math.abs(at.z - target.z) <= target.half + 0.2;
}

/** the server's body slides this much further after the glide ends than the model's (measured 0.6 to 0.8). */
export const SERVER_SLIDE = 0.8;
/** the touchdown speed of the flared landings SERVER_SLIDE was measured after (0.27 to 0.35, docs/decisions/0042-elytra-flight.md "Measured"). */
export const FLARE_TOUCHDOWN_H = 0.33;
/** a walk landing's touchdown speed above which the slide counts (the cells give room). */
export const WALK_TOUCHDOWN_H = 0.5;
/** a walk landing's cost per block from the centre (a block of walk; the exact landing's is 2). */
export const WALK_OFF_COST = 0.3;
/** the berth around the body near the target (its own walls and ceiling; farther out OBSTACLE_BERTH). */
export const NEAR_BERTH = 0.1;

/**
 * how much of a slide of `dist` blocks from `at` along the horizontal velocity leaves the
 * target's cells: 0 = it stays inside, towards 1 = it leaves at once (quarter-block steps).
 */
export function slideOut(target: LandingTarget, at: { x: number; z: number }, vel: { x: number; z: number }, dist: number): number {
  const h = Math.hypot(vel.x, vel.z);
  if (h < 1e-6 || dist <= 0) return onTarget(target, at) ? 0 : 1;
  const ux = vel.x / h;
  const uz = vel.z / h;
  const steps = Math.max(1, Math.ceil(dist / 0.25));
  for (let i = 0; i <= steps; i++) {
    const s = (dist * i) / steps;
    if (!onTarget(target, { x: at.x + ux * s, z: at.z + uz * s })) return 1 - i / (steps + 1);
  }
  return 0;
}

/** The gliding body's box (half width 0.3, height 0.6) with a berth of OBSTACLE_BERTH around it and under the feet (the real body strays a few tenths from the plan between corrections; grazing a block's edge counts) overlaps a solid cell. */
export const OBSTACLE_BERTH = 0.4;
export function hitsObstacle(obstacle: Obstacle, p: Vec3, berth = OBSTACLE_BERTH): boolean {
  const r = 0.3 + berth;
  const x0 = Math.floor(p.x - r);
  const x1 = Math.floor(p.x + r);
  const z0 = Math.floor(p.z - r);
  const z1 = Math.floor(p.z + r);
  const y0 = Math.floor(p.y - berth);
  const y1 = Math.floor(p.y + 0.6 + berth);
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) if (obstacle(x, y, z)) return true;
  return false;
}

/** The ranges the planner samples profiles from. */
export const RANGES = Object.freeze({
  pitchA1: [-30, 45],
  ticksA1: [0, 40],
  pitchA2: [-30, 45],
  flareAt: [2, 30],
  pitchB: [-85, -20],
  pitchC: [-30, 30],
} as const);
/** Cost per tick of a landing plan beyond 60 ticks (about 1 point per 25 ticks). */
export const TICK_COST = 0.04;
/** A landing plan under this cost is soft enough that the planner only refines it. */
export const GOOD_COST = 8;
const STEPS: Record<keyof ApproachProfile, number> = { pitchA1: 5, ticksA1: 4, pitchA2: 5, flareAt: 1, pitchB: 5, pitchC: 5 };
const PARAMS = Object.keys(RANGES) as (keyof ApproachProfile)[];

/** the landing families the approach chooses from (`flyLandStyle`: auto picks by cost). */
export type LandStyle = 'flare' | 'brake';
/** the phase of a landing plan: the flare's segments, or the brake family's K (brake, station keeping, elevator). */
export type LandingPhase = ProfilePhase | 'K';

export interface ApproachChoice<P = ApproachProfile> {
  pitch: number;
  /** the yaw the plan commands this tick (the brake family's law); undefined: the approach yaw law. */
  yaw?: number;
  cost: number;
  touchdown: Touchdown;
  profile: P;
  phase: LandingPhase;
  /** the family the plan belongs to. */
  style: LandStyle;
  /** Simulations this tick. */
  sims: number;
}

/**
 * a family of landing profiles for the profile search (`ProfilePlanner`): its numeric
 * parameters with their ranges and hill-climb steps (`params` in sampling order), the phase state, which
 * parameters are still ahead of the flown phase, the simulation of a profile from the body (a Touchdown
 * for touchdownCost) and its control law for the tick flown now. The flare family is below; the brake /
 * elevator family is brake.ts.
 */
export interface ProfileFamily<P extends object, S> {
  readonly style: LandStyle;
  readonly params: readonly (keyof P)[];
  readonly ranges: { readonly [K in keyof P]: readonly [number, number] };
  readonly steps: { readonly [K in keyof P]: number };
  /** The profile a first wide sample starts from (its fixed parameters). */
  readonly base: P;
  readonly start: S;
  /** The parameters still free in phase state `st` (the hill climb walks them in this order). */
  free(st: S): Set<keyof P>;
  /** Samples this tick: across the ranges (`wide`), around the plan (`near`), and the hill climb's rounds. */
  samples(st: S, good: boolean): { wide: number; near: number; rounds: number };
  simulate(body: FlightBody, yaw: number, target: LandingTarget, p: P, st: S, obstacle: Obstacle | undefined): Touchdown;
  /** The controls of the tick flown now and the phase state after it. */
  control(p: P, st: S, body: FlightBody, yaw: number, target: LandingTarget): { pitch: number; yaw?: number; next: S };
  phase(st: S): LandingPhase;
}

/** The flare family: A1, A2, the flare B, the settle C (see the file comment). */
export const FLARE_FAMILY: ProfileFamily<ApproachProfile, ProfileState> = {
  style: 'flare',
  params: PARAMS,
  ranges: RANGES,
  steps: STEPS,
  base: { pitchA1: 0, ticksA1: 0, pitchA2: 0, flareAt: 12, pitchB: -60, pitchC: -10 },
  start: PROFILE_START,
  free(st) {
    const s = new Set<keyof ApproachProfile>(['pitchC']);
    if (st.phase !== 'C') s.add('pitchB');
    if (st.phase === 'A1' || st.phase === 'A2') {
      s.add('pitchA2');
      s.add('flareAt');
    }
    if (st.phase === 'A1') {
      s.add('pitchA1');
      s.add('ticksA1');
    }
    return s;
  },
  samples: (_st, good) => ({ wide: good ? 30 : 120, near: 40, rounds: 3 }),
  simulate: (body, yaw, target, p, st, obstacle) => simulateProfile(body, yaw, target, p, st, 240, obstacle),
  control: (p, st, body, _yaw, target) => profilePitch(p, st, body.pos, body.vel, target),
  phase: (st) => st.phase,
};

/**
 * The profile search of one landing (one search for every family; the flare's ApproachPlanner
 * below, the brake family's BrakePlanner of brake.ts): keeps the profile being flown and its phase,
 * re-optimises the free parameters every tick (random samples around and across the ranges, then a hill
 * climb; more samples while no plan lands) and returns the controls to fly now. `reset()` for a new
 * approach (a go-around). Deterministic: a seeded generator, so a flight replays the same.
 */
export class ProfilePlanner<P extends object, S> {
  private prof: P | undefined;
  private st: S;
  private last: ApproachChoice<P> | undefined;
  private seed: number;
  private readonly obstacle: Obstacle | undefined;
  readonly family: ProfileFamily<P, S>;
  /** Consecutive ticks whose best plan does not land. */
  missing = 0;

  constructor(family: ProfileFamily<P, S>, seed = 12345, obstacle?: Obstacle) {
    this.family = family;
    this.st = { ...family.start };
    this.seed = seed >>> 0 || 1;
    this.obstacle = obstacle;
  }

  get state(): Readonly<S> {
    return this.st;
  }

  get current(): ApproachChoice<P> | undefined {
    return this.last;
  }

  reset(): void {
    this.prof = undefined;
    this.st = { ...this.family.start };
    this.last = undefined;
    this.missing = 0;
  }

  private rnd(): number {
    // xorshift32
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  private sample(base: P | undefined, free: ReadonlySet<keyof P>, local: boolean): P {
    const f = this.family;
    const out = (base ? { ...base } : { ...f.base }) as Record<keyof P, number>;
    for (const k of f.params) {
      if (!free.has(k)) continue;
      const [lo, hi] = f.ranges[k];
      const v = local && base ? (base as Record<keyof P, number>)[k] + (this.rnd() * 2 - 1) * f.steps[k] * 3 : lo + this.rnd() * (hi - lo);
      out[k] = Math.round(clamp(v, lo, hi));
    }
    return out as P;
  }

  /** Plan from the body now (yaw = the yaw the brain commands this tick, or the current look for a family with its own yaw law) and advance the profile's phase. */
  step(body: FlightBody, yaw: number, target: LandingTarget): ApproachChoice<P> {
    const f = this.family;
    let sims = 0;
    const evalP = (p: P): { p: P; cost: number; td: Touchdown } => {
      sims++;
      const td = f.simulate(body, yaw, target, p, this.st, this.obstacle);
      return { p, cost: touchdownCost(td, target), td };
    };
    const free = f.free(this.st);
    let best = this.prof ? evalP(this.prof) : undefined;
    // samples: many across the ranges until a soft landing is planned (GOOD_COST), fewer around the plan afterwards
    const good = best?.td.kind === 'landed' && best.cost <= GOOD_COST;
    const n0 = f.samples(this.st, good);
    for (let n = 0; n < n0.wide + n0.near; n++) {
      const r = evalP(this.sample(best?.p, free, n >= n0.wide));
      if (!best || r.cost < best.cost) best = r;
    }
    // the hill climb: each free parameter one step either way, until no step helps (at most `rounds` rounds)
    for (let round = 0; round < n0.rounds && best; round++) {
      let improved = false;
      for (const k of free) {
        for (const dir of [-1, 1]) {
          const [lo, hi] = f.ranges[k];
          const cur = (best.p as Record<keyof P, number>)[k];
          const v = clamp(cur + dir * f.steps[k], lo, hi);
          if (v === cur) continue;
          const r = evalP({ ...best.p, [k]: v });
          if (r.cost < best.cost - 1e-9) {
            best = r;
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
    const b = best!;
    this.prof = b.p;
    const c = f.control(b.p, this.st, body, yaw, target);
    this.st = c.next;
    this.missing = b.td.kind === 'landed' ? 0 : this.missing + 1;
    this.last = { pitch: c.pitch, ...(c.yaw !== undefined ? { yaw: c.yaw } : {}), cost: b.cost, touchdown: b.td, profile: b.p, phase: f.phase(this.st), style: f.style, sims };
    return this.last;
  }
}

/** The flare family's planner (the ApproachPlanner, on the shared search). */
export class ApproachPlanner extends ProfilePlanner<ApproachProfile, ProfileState> {
  constructor(seed = 12345, obstacle?: Obstacle) {
    super(FLARE_FAMILY, seed, obstacle);
  }
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * The approach cannot end on the platform from here: no plan landed for `patience` ticks within
 * `within` blocks of the target, or the touchdown ahead is hard (cost over `hard`) and near: go around.
 */
export function approachHopeless(c: Pick<ApproachChoice<unknown>, 'touchdown' | 'cost'>, missing: number, distance: number, o: { patience?: number; within?: number; hard?: number } = {}): boolean {
  const patience = o.patience ?? 6;
  const within = o.within ?? 45;
  const hard = o.hard ?? 35;
  if (c.touchdown.kind !== 'landed') return missing >= patience && distance <= within;
  // a hard landing ahead: go around while there is room to turn (a very hard one from farther out)
  return (c.cost > hard && distance <= 14) || (c.cost > hard * 2 && distance <= 30);
}

/**
 * Rockets a flight of `distance` blocks with a climb of `climb` blocks needs (the energy
 * model): one per ROCKET_CLIMB blocks of climb (at least one: the takeoff), plus a top-up per
 * ROCKET_CRUISE_CLIMB x GLIDE_RATIO blocks of glide beyond what the climb's height covers. `per`: what a rocket buys in
 * the climb and from the glide (default the plain rocket's; LONG_BURN_PER for rockets that burn longer).
 */
export function estimateRockets(distance: number, climb: number, per: { climb: number; cruise: number } = { climb: ROCKET_CLIMB, cruise: ROCKET_CRUISE_CLIMB }): number {
  const up = Math.max(per.climb, climb); // the takeoff's rocket climbs at least one rocket's worth
  const climbRockets = Math.ceil(up / per.climb);
  const glide = Math.max(0, up - APPROACH_HEIGHT) * GLIDE_RATIO + up * CLIMB_RUN + APPROACH_DISTANCE;
  return climbRockets + Math.ceil(Math.max(0, distance - glide) / (per.cruise * GLIDE_RATIO));
}

/**
 * Track FR1, docs/dev/flight-kit.md "Long trips with no box": the height a rocket of flight duration 1 or more (the
 * crafted one, which burns about ten ticks longer: burn.ts) buys in the climb and from a level glide. One climbs as far
 * as two plain ones (decision 0097, flat400); fired from a level glide it rises 42 (burn.ts: the whole rise at the climb
 * pitch). The flights it prices were flown with `flyKitBurn` off, as on the live bot (bds-fly2, 2026-12-09, flat ground,
 * no box): 500 blocks 2 rockets (2 climb), 1 000 blocks 3 (3 climb), 3 000 blocks 9 (4 climb, 5 cruise); this prices
 * 2, 4 and 9, where the plain model says 4, 7 and 13.
 */
export const LONG_BURN_PER = Object.freeze({ climb: 2 * ROCKET_CLIMB, cruise: 42 });

/** Seconds a flight of `distance` blocks takes at the cruise speed (measured 1.3 to 1.5 blocks per tick) plus takeoff and landing. */
export function flightSeconds(distance: number): number {
  return Math.round(distance / 1.35 / 20 + 8);
}

/** Minutes the walk would take (the steady sprint speed, 1 block per 3.564 ticks). */
export function walkMinutes(distance: number): number {
  return (distance * 3.564) / 20 / 60;
}

/**
 * Track FR4 (W1): the walk's time as a line says it: seconds under a minute (to 5 s, at least 5), whole minutes from
 * one up (`walking would be ~0 min` was said of a 65-block walk).
 */
export function walkTimeSaid(distance: number): string {
  const s = walkMinutes(distance) * 60;
  if (s < 60) return `~${Math.max(5, Math.round(s / 5) * 5)} s`;
  return `~${Math.round(s / 60)} min`;
}
