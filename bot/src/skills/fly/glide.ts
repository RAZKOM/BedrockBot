// docs/dev/flight.md "Glide down" and "Ledge takeoff"; decisions/0054-glide-down-and-ledge-takeoff.md: 
//
//   - the ledge takeoff: an edge of the start's platform whose fall corridor is clear (no wall or overhang
//     along the heading for LEDGE_CORRIDOR blocks, nothing under the edge closer than the glide needs to
//     get going), reached by a walk; the brain sneaks to the edge, steps off and glides as the fall begins
//     (brain.ts `ledge`). Used by the glide down and by any flight whose jump takeoff is blocked or that
//     starts on a small platform.
//   - the glide down: a walk that ended `unreachable` with the goal lower and some way off (a peak, a
//     cliff, a tower, a floating platform) glides down to the landing findLanding confirmed, without a
//     rocket, when the whole flight simulated on stepBody from the ledge (the same brain, rockets 0) lands
//     on the landing's cells: never a guess, never into water.
//
// Pure functions over the world model (a BlockQuery / CellQuery): commands-fly.ts wires them.
import type { Vec3 } from '../../connection/types.ts';
import { glideFallStep, liquidContact, stepBody } from '../input/physics.ts';
import { damageForCounted } from '../fall/damage.ts';
import { IDLE_COMMAND, initialBody, type BlockQuery, type BodyState, type MoveCommand } from '../input/types.ts';
import { FlightBrain, type BrainOptions, type FlightEnd, type FlightStats } from './brain.ts';
import { elytraWornLimit, elytraWornLine, type FlightKit } from './kit.ts';
import { GLIDE } from '../input/physics.ts';
import { hdist, onTarget, takeoffSky, yawDiff, yawTo, type CellQuery, type LandingTarget } from './plan.ts';
import { assumedTop, type TerrainQuery } from './terrain.ts';
import type { TakeoffRoute } from './route/takeoff.ts';
import { routeClock } from './route/types.ts';
import { BURN_PLAIN, proofBurns, proofDuds, proofMixes, searchProofBurns } from './burn.ts';
import { plural } from '../../chat/style.ts';

/** The ledge's fall corridor: no solid at the body's height (feet .. head + 1) this many blocks out along the heading, a block either side. */
export const LEDGE_CORRIDOR = 10;
/** The least drop under the edge (and under the corridor's first blocks): the glide flies (LEDGE_SPEED) after about 9 blocks of fall at LEDGE_DIVE (the formula: the same 12.5 to 0.9 at any pitch up to 20, pitch 20 the shortest way out). */
export const LEDGE_MIN_DROP = 12;
/** Edges are looked for within this many blocks of walk on the start's platform (the same floor height). */
export const LEDGE_RADIUS = 10;
/** A start platform with at most this many cells within SMALL_PLATFORM_R blocks is a small platform (a pillar, a ledge): the ledge takeoff. */
export const SMALL_PLATFORM = 12;
export const SMALL_PLATFORM_R = 3;
/** the ticks a rocket that fired nothing is still believed (rocket.ts ROCKET_ADD_WITHIN: no rocket entity by then, the use is written off and its boost taken back). */
export const DUD_SEEN_TICKS = 5;
/** a contact in the air that takes more than this off the body's speed (blocks a tick) is a hard hit (learn/entry.ts ENTRY_BUMP: flying into a wall costs health from a loss of 0.3). */
export const HARD_HIT = 0.15;
/** The whole-flight simulation's tick cap (100 s of flight) and how often it yields to the event loop. */
export const SIM_MAX_TICKS = 2000;
const SIM_YIELD = 10;

/** One edge of the start's platform to step off. */
export interface Ledge {
  /** The edge cell (the body stands on it: feet height) and the heading off it (Bedrock yaw). */
  x: number;
  z: number;
  feet: number;
  yaw: number;
  /** Blocks of walk from the start (the platform's cells). */
  walk: number;
  /** The drop under the cell off the edge (blocks from the feet to the ground). */
  drop: number;
}

/** the kit for a glide without rockets: an elytra (worn or carried) with uses left. */
export function glideKitReady(kit: FlightKit, toolWearLimit: number): { ok: true } | { ok: false; line: string } {
  if (!kit.elytraWorn && kit.elytraSlot < 0) return { ok: false, line: 'no elytra' };
  if (kit.elytraLeft !== undefined && kit.elytraLeft <= elytraWornLimit(toolWearLimit, kit)) return { ok: false, line: elytraWornLine(kit.elytraLeft, kit.elytraMending) };
  return { ok: true };
}

const key = (x: number, z: number): number => (x & 0xffff) * 65536 + (z & 0xffff);

/** A body can stand at (x, feet, z): solid under, two free cells (true / false / undefined = unknown). */
export function standable(q: CellQuery, x: number, feet: number, z: number): boolean | undefined {
  const under = q(x, feet - 1, z);
  const a = q(x, feet, z);
  const b = q(x, feet + 1, z);
  if (under === undefined || a === undefined || b === undefined) return undefined;
  return under && !a && !b;
}

/** The start's platform: the standable cells at the start's feet height connected to it (4-neighbours), with their walk in cells. */
export function platformOf(q: CellQuery, from: Vec3, radius = LEDGE_RADIUS, max = 600): Map<number, { x: number; z: number; steps: number }> {
  const feet = Math.floor(from.y + 1e-3);
  const sx = Math.floor(from.x);
  const sz = Math.floor(from.z);
  const out = new Map<number, { x: number; z: number; steps: number }>();
  if (standable(q, sx, feet, sz) !== true) return out;
  const queue = [{ x: sx, z: sz, steps: 0 }];
  out.set(key(sx, sz), queue[0]!);
  for (let i = 0; i < queue.length && out.size < max; i++) {
    const c = queue[i]!;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const x = c.x + dx;
      const z = c.z + dz;
      if (Math.abs(x - sx) > radius || Math.abs(z - sz) > radius || out.has(key(x, z))) continue;
      if (standable(q, x, feet, z) !== true) continue;
      const n = { x, z, steps: c.steps + 1 };
      out.set(key(x, z), n);
      queue.push(n);
    }
  }
  return out;
}

/** the start is a small platform (a pillar top, a ledge): few standable cells around it at its height. */
export function smallPlatform(q: CellQuery, from: Vec3): boolean {
  const p = platformOf(q, from, SMALL_PLATFORM_R, SMALL_PLATFORM + 1);
  return p.size > 0 && p.size <= SMALL_PLATFORM;
}

/** The yaw of a step (dx, dz) (Bedrock: 0 = +z, 90 = -x). */
const yawOf = (dx: number, dz: number): number => (Math.atan2(-dx, dz) * 180) / Math.PI;

/** Free of solids and known (a cell the model has not loaded counts as blocked: an unseen wall is still a wall). */
const air = (q: CellQuery, x: number, y: number, z: number): boolean => q(x, y, z) === false;

/** The drop under (x, z) from the feet height: blocks down to the first solid (undefined: unknown before one, or none within `max`). */
export function dropAt(q: CellQuery, x: number, feet: number, z: number, max = 96): number | undefined {
  for (let y = feet - 1; y >= feet - max; y--) {
    const c = q(x, y, z);
    if (c === undefined) return undefined;
    if (c) return feet - (y + 1);
  }
  return undefined;
}

/**
 * The edges of the start's platform to step off (docs/dev/flight.md "Ledge takeoff"), the best first: for
 * every cell of the platform and each of the 8 headings, the cell beside it must be a drop of at least
 * `minDrop` (a diagonal also needs both side cells open, the body's box passes their corner), and the
 * corridor along the heading must be clear: LEDGE_CORRIDOR blocks out, a block either side, from the
 * feet to the head + 1 (walls, an overhang), and the ground under its first 4 blocks at least
 * `minDrop` down (nothing under the edge closer than the glide needs). Ranked by the angle off
 * `bearing` (15 degrees count as a block of walk) plus the walk.
 */
export function findLedges(q: CellQuery, from: Vec3, bearing: number, o: { minDrop?: number; radius?: number; corridor?: number } = {}): { ledges: Ledge[]; cells: number; why: string | undefined } {
  const minDrop = o.minDrop ?? LEDGE_MIN_DROP;
  const corridor = o.corridor ?? LEDGE_CORRIDOR;
  const feet = Math.floor(from.y + 1e-3);
  const plat = platformOf(q, from, o.radius ?? LEDGE_RADIUS);
  if (!plat.size) return { ledges: [], cells: 0, why: 'not standing on a known floor' };
  const out: (Ledge & { score: number })[] = [];
  let edges = 0;
  let shallow = 0;
  let blocked = 0;
  const open = (x: number, z: number): boolean => air(q, x, feet, z) && air(q, x, feet + 1, z) && air(q, x, feet - 1, z);
  for (const c of plat.values()) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        if (dx === 0 && dz === 0) continue;
        if (!open(c.x + dx, c.z + dz)) continue;
        if (dx !== 0 && dz !== 0 && (!open(c.x + dx, c.z) || !open(c.x, c.z + dz))) continue;
        edges++;
        const drop = dropAt(q, c.x + dx, feet, c.z + dz);
        if (drop === undefined || drop < minDrop) {
          shallow++;
          continue;
        }
        const len = Math.hypot(dx, dz);
        const ux = dx / len;
        const uz = dz / len;
        // from the edge (the cell's border) outwards
        const ox = c.x + 0.5 + ux * 0.5;
        const oz = c.z + 0.5 + uz * 0.5;
        let clear = true;
        for (let i = 0.5; i <= corridor && clear; i += 0.5) {
          for (const lat of [-1, 0, 1]) {
            const x = Math.floor(ox + ux * i - uz * lat);
            const z = Math.floor(oz + uz * i + ux * lat);
            if (plat.has(key(x, z)) && lat !== 0) continue; // the platform itself beside the line (a wide cliff top)
            for (let y = feet; y <= feet + 2; y++) {
              if (!air(q, x, y, z)) {
                clear = false;
                break;
              }
            }
            if (!clear) break;
            if (i <= 4 && lat === 0) {
              const d = dropAt(q, x, feet, z);
              if (d === undefined || d < minDrop) clear = false;
            }
          }
        }
        if (!clear) {
          blocked++;
          continue;
        }
        const yaw = yawOf(dx, dz);
        out.push({ x: c.x, z: c.z, feet, yaw, walk: c.steps, drop, score: Math.abs(yawDiff(yaw, bearing)) / 15 + c.steps });
      }
    }
  }
  out.sort((a, b) => a.score - b.score);
  const why = out.length ? undefined : !edges ? `no edge on the ${plat.size}-cell platform` : `${plural(edges, 'edge')}: ${shallow} with less than ${plural(minDrop, 'block')} of drop, ${blocked} with a wall or overhang in the fall corridor`;
  return { ledges: out.map(({ score: _s, ...l }) => l), cells: plat.size, why };
}

/** The ground under (x, z) looking down from `fromY` (feet height), for the simulated brain's emergency landing. */
export type GroundAt = (x: number, z: number, fromY?: number) => number | undefined;

export interface SimDeps {
  /** The world for stepBody (unknown cells: the caller decides, the flight's skyQuery makes them air). */
  world: BlockQuery;
  groundAt?: GroundAt;
  skyTop?: (x: number, z: number) => number | undefined;
  yieldNow?: () => Promise<void>;
  /**
   * docs/dev/flight.md "Takeoff sites": the terrain columns for the takeoff's climbing turn. The
   * simulated brain gets the terrain floor (as the real flight does), and the body inside a cache-only
   * column's terrain or under an unknown column's assumed top (terrain.ts assumedTop over the highest live
   * top passed) counts as a hit: unknown is not air for the corridor check.
   */
  terrain?: TerrainQuery;
}

export interface SimResult {
  end: FlightEnd | undefined;
  ticks: number;
  /** Collisions in the air (a wall or a ceiling met while gliding). */
  hits: number;
  /** The body ended in water or lava. */
  wet: boolean;
  /** of the hits, those inside terrain the live model does not know (cache-only or the unknown columns' assumed top). */
  unknownHits?: number;
  /** of the hits, the head bumps of the takeoff phase (a ceiling touched while rising, no wall met: it costs the rise, not health). */
  bumps?: number;
  /** where the first of the hits that is no head bump was: the tick, the phase, the height over the start and the blocks from it (for the proof's line). */
  firstHit?: { tick: number; phase: string; up: number; out: number };
  /** of the hits, those that took more than HARD_HIT off the body's speed (a wall flown into; the rest are touches: a touchdown's creep brushing the block beside its cell). */
  hard?: number;
  /** and where the body first touched water or lava. */
  firstWet?: { tick: number; phase: string; up: number; out: number };
  /**
   * the longest fall the server would have counted at one of the flight's landings (blocks; physics.ts
   * glideFallStep: a gliding tick that begins with a sink under 0.5 a tick sets the count to 1, every tick adds its
   * drop; fall/damage.ts damageForCounted gives the damage). A glide that sinks faster than 0.5 a tick all the way
   * down a long fall of its line and touches down before a slower tick lands with the whole fall counted.
   */
  fall?: number;
  body: BodyState;
  stats: FlightStats;
  /** The phase the simulation stopped in (`until`). */
  phase: string;
  /** with `elytra`: the uses left at the end, and where the glide was lost in the air (the elytra at one use): the tick, the height, the phase, and the vertical speed the fall ended with. */
  usesLeft?: number;
  glideLost?: { tick: number; y: number; phase: string; fallVy?: number };
}

/**
 * A whole flight of the FlightBrain on stepBody (the offline simulator of the unit tests, over the live
 * world model): the body starts standing at `start`, `rockets` at hand, the brain flies `target` with
 * `opts` (the same options the real flight gets, so the same seed flies the same plan). Stops when the
 * flight ends, after `maxTicks`, or when `until` says so.
 */
export async function simulateFlight(
  deps: SimDeps,
  start: Vec3,
  target: LandingTarget,
  opts: Omit<BrainOptions, 'groundAt' | 'obstacle' | 'skyTop'>,
  s: {
    rockets?: number;
    maxTicks?: number;
    yaw?: number;
    until?: (brain: FlightBrain, body: BodyState) => boolean;
    /**
     * the ticks every rocket burns (default the nominal: GLIDE.boostTicks, or the nominal of the kit's burn the brain is told, `opts.burn`; a takeoff is proven at the burn's extremes too).
     * or the burn of each rocket by its number (0 first): a long first rocket and short ones after it is a flight
     * no single burn flies.
     */
    burn?: number | ((rocket: number) => number);
    /** asked before every tick: a promise while something the brain waits for is still out (a route plan in the worker), awaited so the simulation's tick is the answer's. */
    wait?: () => Promise<unknown> | undefined;
    /**
     * the ticks the brain goes on seeing a burn after it has ended (default 0). The input loop boosts until the
     * rocket's remove_entity, which reaches it GLIDE.boostEndLag inputs after the first tick without the boost, so the
     * real brain asks for its next rocket that much later than one that knows the burn's end at once: a climb on rockets
     * back to back has a gap after every one of them, and gains less than a simulation without the gap says.
     */
    endLag?: number;
    /**
     * the rockets that fire nothing, by their number (0 first): the server ignored the use (a rocket
     * before it has taken the glide; the Realm has them at takeoffs after that too). The input loop predicts the boost all
     * the same and takes it back DUD_SEEN_TICKS later (rocket.ts: no rocket entity came), re-simulating the inputs since
     * without it. Here: the body flies on unboosted, while for those ticks the brain is shown the body the loop predicted
     * (the same inputs with the boost) and a burn; then the real one again, behind where the prediction was.
     */
    dud?: (rocket: number) => boolean;
    /**
     * the body starts in the air at `start`, gliding with this velocity (a flight taken up on its way in, for
     * the landing probes: scripts/land-site-probe.ts). Absent: standing at `start`, as every flight before.
     */
    airborne?: Vec3;
    /**
     * the elytra's uses as the server counts them: `left` at the start, one fewer for every `useTicks` (20)
     * gliding ticks; at one use left the glide ends in the air and no request starts another (BDS 1.26.60.6 and the
     * Realm, 2026-11-18). `said`: what the brain is told of it each tick (default: the true count; the bot's inventory
     * model before the track was up to 53 uses behind). Absent: 400 uses for ever, as every simulation before.
     */
    elytra?: { left: number; useTicks?: number; said?: (left: number, tick: number) => number | undefined };
    /**
     * the ticks the input loop goes on boosting its own body after the server's rocket has ended, by the
     * rocket's number (0 first): the removal reaches the loop a round trip after the server's body flew its first input
     * without the boost (GLIDE.boostEndLag on a local server; more on a far one). For those ticks the brain is shown the
     * body the loop predicted (the same inputs, with the boost) and a burn; then the real one again (the removal and the
     * server's correction). Under a burn the velocity follows the look and without one it turns slowly: looks chosen for
     * the boosted body are flown by one that is not. Instead of `endLag` (which shows the real body with a burn).
     */
    endLate?: (rocket: number) => number;
  } = {},
): Promise<SimResult> {
  const world = deps.world;
  const brain = new FlightBrain(target, { ...opts, ...(deps.groundAt ? { groundAt: deps.groundAt } : {}), ...(deps.skyTop ? { skyTop: deps.skyTop } : {}), ...(deps.terrain ? { terrain: deps.terrain } : {}), obstacle: (x, y, z) => world.solidAt(x, y, z) === true });
  // the corridor check against the terrain the live model does not know; the highest known top is taken from the live columns passed beyond
  // LEDGE_RADIUS + 2 of the start (a start on a platform in the air, the farm 135 over home, is no terrain: the ground around it is)
  let knownMax = -64;
  let unknownHits = 0;
  // the tick the takeoff phase ended, and the head bumps up to it
  let outAt: number | undefined;
  let bumps = 0;
  let firstHit: SimResult['firstHit'];
  let firstWet: SimResult['firstHit'];
  let hard = 0;
  let body: BodyState = s.airborne ? { ...initialBody(start, false), vel: { ...s.airborne }, gliding: true } : initialBody(start, true);
  let cmd: MoveCommand = { ...IDLE_COMMAND, yaw: s.yaw ?? opts.ledge?.yaw ?? 0, ...(s.airborne ? { glide: true } : {}) };
  let rockets = s.rockets ?? 0;
  let lastFire = -100;
  let fired = 0;
  let lag = 0;
  // the fall the server counts (glideFallStep), and the longest one a landing had
  let fall = 0;
  let landFall = 0;
  let ghost: BodyState | undefined;
  let ghostLeft = 0;
  // the ghost is the loop's body flying on with a boost the server's rocket no longer gives (`endLate`)
  let lateGhost = false;
  let wasBurning = false;
  let hits = 0;
  let wet = false;
  // the elytra's uses (`s.elytra`), the glide lost in the air and the speed of the fall's end
  let usesLeft = s.elytra?.left ?? 400;
  let wearTicks = 0;
  let broken = false;
  let lostAt: { tick: number; y: number; phase: string } | undefined;
  let fallVy: number | undefined;
  const wearOut = (): Pick<SimResult, 'usesLeft' | 'glideLost'> => (s.elytra ? { usesLeft, ...(lostAt ? { glideLost: { ...lostAt, ...(fallVy !== undefined ? { fallVy } : {}) } } : {}) } : {});
  const max = s.maxTicks ?? SIM_MAX_TICKS;
  let t = 1;
  for (; t <= max; t++) {
    if (t % SIM_YIELD === 0 && deps.yieldNow) await deps.yieldNow();
    for (let w = s.wait?.(); w; w = s.wait?.()) await w;
    // (a burn that has ended is still seen for `endLag` ticks)
    const burning = body.boostTicks ?? 0;
    if (burning > 0) lag = s.endLate ? 0 : (s.endLag ?? 0);
    const seen = burning > 0 ? burning : lag > 0 && body.gliding ? 1 : 0;
    if (burning === 0 && lag > 0) lag--;
    // (the server's burn has just ended and the loop does not know yet: its own body flies on with the boost)
    if (s.endLate && wasBurning && burning === 0 && body.gliding && !ghost) {
      const n = Math.max(0, Math.round(s.endLate(fired - 1)));
      if (n > 0) {
        ghost = { ...body, boostTicks: n };
        ghostLeft = n;
        lateGhost = true;
      }
    }
    wasBurning = burning > 0;
    // (while a rocket that fired nothing is still believed, the brain is shown the body the loop predicted)
    const shown = ghost ?? body;
    const fb = { pos: shown.pos, vel: shown.vel, onGround: shown.onGround, gliding: shown.gliding ?? false, boostTicks: ghost ? (lateGhost ? Math.max(1, ghost.boostTicks ?? 0) : (ghost.boostTicks ?? 0)) : seen };
    const out = brain.step({ tick: t, body: fb, yaw: cmd.yaw, pitch: cmd.pitch, rockets, canFire: t - lastFire >= 4, health: 20, elytraLeft: s.elytra ? (s.elytra.said ? s.elytra.said(usesLeft, t) : usesLeft) : 400 });
    if (out.end) return { end: out.end, ticks: t, hits, wet, body, stats: brain.stats, phase: brain.phase, unknownHits, bumps, hard, fall: landFall, ...(firstHit ? { firstHit } : {}), ...(firstWet ? { firstWet } : {}), ...wearOut() };
    if (outAt === undefined && brain.phase !== 'takeoff') outAt = t;
    const c = out.control;
    cmd = { ...cmd, yaw: c.yaw, pitch: c.pitch, jump: c.jump, glide: c.glide, forward: c.forward ?? 0, sneak: c.sneak === true, sprint: false };
    const firing = c.fire && rockets > 0;
    const dud = firing && s.dud?.(fired) === true;
    const step: MoveCommand = { ...cmd, ...(firing && !dud ? { boostStart: typeof s.burn === 'function' ? s.burn(fired) : (s.burn ?? opts.burn?.nominal ?? GLIDE.boostTicks) } : {}), ...(broken ? { glide: false } : {}) };
    if (firing) {
      rockets--;
      fired++;
      lastFire = t;
    }
    // a rocket that fires nothing: the loop's prediction flies on with the boost for DUD_SEEN_TICKS, the body without
    if (dud) {
      ghost = body;
      ghostLeft = DUD_SEEN_TICKS;
      lateGhost = false;
    } else if (firing && lateGhost) {
      // (a rocket used while the loop still believed the last one: both bodies burn from here, the real one is shown)
      ghost = undefined;
      lateGhost = false;
    }
    if (ghost) {
      const g = stepBody(ghost, dud ? { ...cmd, boostStart: GLIDE.boostMaxTicks } : cmd, world);
      ghost = g.simulated && --ghostLeft >= (lateGhost ? 1 : 0) ? g.state : undefined;
      if (!ghost) lateGhost = false;
    }
    const before = body;
    const r = stepBody(body, step, world);
    if (!r.simulated) break; // the world is unknown here (the caller's world answers undefined)
    body = r.state;
    // the counted fall: a landing takes what was counted up to the tick before it
    if (before.onGround) fall = 0;
    else if (body.onGround) {
      landFall = Math.max(landFall, fall);
      fall = 0;
    } else fall = before.gliding || body.gliding ? glideFallStep(fall, before.vel.y, body.pos.y - before.pos.y) : fall + Math.max(0, before.pos.y - body.pos.y);
    // the elytra's wear, and the glide's end at one use left; the fall after it
    if (s.elytra && !broken && body.gliding) {
      if (++wearTicks % (s.elytra.useTicks ?? 20) === 0) usesLeft--;
      if (usesLeft <= 1) {
        broken = true;
        lostAt = { tick: t, y: body.pos.y, phase: brain.phase };
      }
    }
    if (broken && !before.onGround && body.onGround && fallVy === undefined) fallVy = before.vel.y;
    // a collision in the air: the glide met a wall (its speed cut) or a ceiling (the rise stopped by a solid)
    if (before.gliding && body.pos.y > Math.floor(body.pos.y) + 0.05 && (body.collidedHorizontally || (body.collidedVertically && !body.onGround))) {
      hits++;
      if (Math.hypot(before.vel.x, before.vel.y, before.vel.z) - Math.hypot(body.vel.x, body.vel.y, body.vel.z) > HARD_HIT) hard++;
      if (!body.collidedHorizontally && (outAt === undefined || t <= outAt + 1)) bumps++;
      else firstHit ??= { tick: t, phase: brain.phase, up: body.pos.y - start.y, out: hdist(body.pos, start) };
    }
    if (deps.terrain && before.gliding) {
      const c = deps.terrain(Math.floor(body.pos.x), Math.floor(body.pos.z));
      if (c.src === 'live') {
        if (c.top !== undefined && hdist(body.pos, start) > LEDGE_RADIUS + 2) knownMax = Math.max(knownMax, c.top);
      } else if (c.src === 'cache' ? c.top !== undefined && body.pos.y < c.top + 1 : body.pos.y < assumedTop(knownMax, 0) + 1) {
        hits++;
        unknownHits++;
      }
    }
    if (body.inWater || body.inLava || liquidContact(world, body.pos).water || liquidContact(world, body.pos).lava) {
      wet = true;
      firstWet ??= { tick: t, phase: brain.phase, up: body.pos.y - start.y, out: hdist(body.pos, start) };
    }
    if (s.until?.(brain, body)) return { end: undefined, ticks: t, hits, wet, body, stats: brain.stats, phase: brain.phase, unknownHits, bumps, hard, fall: landFall, ...(firstHit ? { firstHit } : {}), ...(firstWet ? { firstWet } : {}), ...wearOut() };
  }
  return { end: undefined, ticks: t, hits, wet, body, stats: brain.stats, phase: brain.phase, unknownHits, bumps, hard, fall: landFall, ...(firstHit ? { firstHit } : {}), ...(firstWet ? { firstWet } : {}), ...wearOut() };
}

/** The simulated landing is on the target: inside a walk landing's cells (else the platform), at its height, dry, no hit, no early end. */
export function landedOn(target: LandingTarget, r: SimResult): boolean {
  const e = r.end;
  if (!e || r.hits > 0 || r.wet) return false;
  if (!e.ok && e.reason !== 'landed_off') return false; // an emergency (no rockets for a go-around, ...) is not the plan
  return onTarget(target, e.landedAt) && Math.abs(e.landedAt.y - target.top) < 1.2;
}

/** Why a simulated flight is not a landing on the target (for the log and the owner). */
export function simWhy(target: LandingTarget, r: SimResult): string {
  const e = r.end;
  if (r.hits > 0) return `hits a wall or ceiling ${plural(r.hits, 'time')}`;
  if (r.wet) return 'ends in water';
  if (!e) return r.ticks >= SIM_MAX_TICKS ? `still flying after ${plural(r.ticks, 'tick')}` : `stopped in ${r.phase} (unknown world)`;
  const off = hdist(e.landedAt, target);
  if (!e.ok && e.reason !== 'landed_off') return `${e.reason === 'no_rockets' ? 'short of the landing (it needs a rocket)' : e.reason}: down at ${Math.floor(e.landedAt.x)} ${Math.floor(e.landedAt.y)} ${Math.floor(e.landedAt.z)}, ${off.toFixed(0)} blocks from it`;
  return `down ${off.toFixed(0)} blocks from the landing at y ${e.landedAt.y.toFixed(0)}`;
}

/** the fall off a ledge until the glide flies (LEDGE_SPEED): clear (no hit, still in the air, dry) and the height it took. */
export async function ledgeFall(deps: SimDeps, ledge: Ledge): Promise<{ ok: boolean; drop: number | undefined; why: string | undefined }> {
  const d = { x: -Math.sin((ledge.yaw * Math.PI) / 180), z: Math.cos((ledge.yaw * Math.PI) / 180) };
  const start = { x: ledge.x + 0.5, y: ledge.feet, z: ledge.z + 0.5 };
  const far: LandingTarget = { x: start.x + d.x * 500, z: start.z + d.z * 500, top: ledge.feet - 200, half: 1 };
  const r = await simulateFlight(deps, start, far, { cruiseY: ledge.feet - 200, ledge: { yaw: ledge.yaw } }, { maxTicks: 160, until: (b) => b.phase !== 'takeoff' });
  if (r.hits > 0) return { ok: false, drop: undefined, why: 'the fall meets a solid' };
  if (r.wet) return { ok: false, drop: undefined, why: 'the fall ends in water' };
  if (r.end) return { ok: false, drop: undefined, why: 'the fall lands before the glide flies' };
  if (r.phase === 'takeoff') return { ok: false, drop: undefined, why: r.stats.ledgeWalkTicks === undefined ? 'no step off' : 'the glide did not get going' };
  return { ok: true, drop: r.stats.ledgeDrop, why: undefined };
}

/** The takeoff simulation of a flight from a ledge: this many ticks (15 s) from the start, the walk to the edge included. */
export const TAKEOFF_SIM_TICKS = 300;

/**
 * the ledge takeoff of a flight (docs/dev/flight.md "Ledge takeoff"): the edges of the start's
 * platform (findLedges, towards the target first), each tried by simulating the flight's first
 * TAKEOFF_SIM_TICKS ticks from it with the real options and rockets (the walk to the edge, the step off,
 * the glide out from under an overhang, the climb): the first whose takeoff meets no solid, stays dry and
 * is still flying (or has landed on the target) wins. `undefined` ledge: none (the line says why).
 */
export async function ledgeTakeoff(
  deps: SimDeps & { cell: CellQuery },
  from: Vec3,
  target: LandingTarget,
  opts: Omit<BrainOptions, 'groundAt' | 'obstacle' | 'skyTop' | 'ledge'>,
  rockets: number,
  o: { tries?: number } = {},
): Promise<{ ledge: Ledge | undefined; line: string }> {
  const found = findLedges(deps.cell, from, yawTo(from, target));
  if (!found.ledges.length) return { ledge: undefined, line: `no ledge to step off (${found.why ?? '?'})` };
  const tried: string[] = [];
  for (const ledge of found.ledges.slice(0, o.tries ?? 4)) {
    const start = { x: ledge.x + 0.5, y: ledge.feet, z: ledge.z + 0.5 };
    const sim = await simulateFlight(deps, start, target, { ...opts, ledge: { yaw: ledge.yaw } }, { rockets, maxTicks: TAKEOFF_SIM_TICKS, until: (b) => b.phase === 'approach' });
    const at = `${ledge.x} ${ledge.feet} ${ledge.z} heading ${Math.round(ledge.yaw)}`;
    const ok = sim.hits === 0 && !sim.wet && (sim.end ? landedOn(target, sim) : sim.phase !== 'land' && sim.phase !== 'takeoff');
    if (ok) {
      tried.push(`${at}: clear${sim.stats.ledgeDrop !== undefined ? ` (gliding ${sim.stats.ledgeDrop.toFixed(1)} under the edge)` : ''}`);
      return { ledge, line: `${plural(found.ledges.length, 'ledge')} on ${plural(found.cells, 'cell')}: ${tried.join('; ')}` };
    }
    tried.push(`${at}: ${sim.end ? simWhy(target, sim) : sim.hits ? `hits a solid ${plural(sim.hits, 'time')}` : sim.wet ? 'ends in water' : `${sim.phase} after ${plural(sim.ticks, 'tick')}`}`);
  }
  return { ledge: undefined, line: `${plural(found.ledges.length, 'ledge')} on ${plural(found.cells, 'cell')}, none clear: ${tried.join('; ')}` };
}

/**
 * the Realm, 2026-10-31 04:46Z: a takeoff straight into a tree canopy, `steerClear` saw it 3 ticks
 * before the impact: the jump takeoff's first TAKEOFF_SIM_TICKS ticks simulated with the real options and
 * rockets along `yaws` (the sky check's heading first); the first heading whose climb meets no solid (leaves
 * count) is returned with the line; undefined when none clears.
 */
export async function jumpTakeoff(
  deps: SimDeps,
  from: Vec3,
  target: LandingTarget,
  opts: Omit<BrainOptions, 'groundAt' | 'obstacle' | 'skyTop' | 'ledge' | 'takeoffYaw'>,
  rockets: number,
  yaws: readonly number[],
): Promise<{ yaw: number | undefined; line: string; tally: ClimbTally }> {
  const tried: string[] = [];
  const tally: ClimbTally = { headings: 0, unloaded: 0, rockets: 0, solid: 0, other: 0 };
  // a climb the path-ahead check had to steer (it saw the solid only 20 ticks ahead: the Realm's steered 3 ticks, then
  // hit) is kept only as the last resort: a heading whose climb needs no steering at all comes first
  let steered: number | undefined;
  for (const yaw of yaws) {
    const sim = await simulateFlight(deps, from, target, { ...opts, takeoffYaw: yaw }, { rockets, yaw, maxTicks: TAKEOFF_SIM_TICKS, until: (b) => b.phase === 'approach' });
    const ok = sim.hits === 0 && !sim.wet && (sim.end ? landedOn(target, sim) : sim.phase !== 'land' && sim.phase !== 'takeoff');
    tally.headings++;
    if (ok && sim.stats.steered === 0) {
      tried.push(`heading ${Math.round(yaw)}: clear`);
      return { yaw, line: tried.join('; '), tally };
    }
    if (ok) steered ??= yaw;
    else tally[climbCause(sim)]++;
    tried.push(`heading ${Math.round(yaw)}: ${ok ? `clear only by steering ${plural(sim.stats.steered, 'tick')}` : sim.unknownHits ? `the climbing turn enters terrain not loaded (${plural(sim.unknownHits, 'tick')})` : sim.hits ? `hits a solid ${plural(sim.hits, 'time')}` : sim.end ? simWhy(target, sim) : `${sim.phase} after ${plural(sim.ticks, 'tick')}`}`);

  }
  return { yaw: steered, line: tried.join('; '), tally };
}

/** Track FR6 (F3): why takeoff climbs were refused, by heading: how many were simulated and how many failed for each cause. */
export interface ClimbTally {
  headings: number;
  /** the climb went into terrain the live model has not loaded (cache-only or unknown columns): no wall was met. */
  unloaded: number;
  /** the climb came down short for want of a rocket. */
  rockets: number;
  /** a wall, a ceiling or water met in the loaded world. */
  solid: number;
  other: number;
}

/** The cause a takeoff climb's simulation was refused for (`jumpTakeoff`): a hit in the loaded world first. */
export function climbCause(sim: Pick<SimResult, 'hits' | 'unknownHits' | 'wet' | 'end'>): 'unloaded' | 'rockets' | 'solid' | 'other' {
  const unknown = sim.unknownHits ?? 0;
  if (sim.wet || sim.hits > unknown) return 'solid';
  if (unknown > 0) return 'unloaded';
  if (sim.end && !sim.end.ok && sim.end.reason === 'no_rockets') return 'rockets';
  return 'other';
}

/** Track FR6 (F3): the cause a takeoff is refused for, when no heading's climb was clear: the most common cause that is no solid. */
export type TakeoffCause = 'unloaded' | 'rockets' | 'solid';

/**
 * The refusal's cause from the headings' tally (undefined when nothing was simulated): the climb into terrain not loaded
 * yet, or too few rockets for the climb, when that is the commoner of the two and at least as common as a solid met;
 * else `solid` (the old line: a solid on every heading).
 */
export function takeoffCause(t: ClimbTally | undefined): TakeoffCause | undefined {
  if (!t || t.headings === 0) return undefined;
  const lead = t.unloaded >= t.rockets ? 'unloaded' : 'rockets';
  const n = Math.max(t.unloaded, t.rockets);
  return n > 0 && n >= t.solid ? lead : 'solid';
}

/** The refusal line of a cause other than `solid` (`fly: ...`; no `walk outside first`: walking out would not change it). */
export function takeoffCauseLine(cause: 'unloaded' | 'rockets', t: ClimbTally, rockets: number): string {
  const solid = t.solid > 0 ? `; ${t.solid} meet${t.solid === 1 ? 's' : ''} a solid` : '';
  return cause === 'unloaded'
    ? `fly: no takeoff from here: the climb would go into terrain not loaded yet (${t.unloaded} of ${plural(t.headings, 'heading')}${solid})`
    : `fly: no takeoff from here: too few rockets for the climb (${rockets} at hand: it comes down short on ${t.rockets} of ${plural(t.headings, 'heading')}${solid})`;
}

/** the burns a route takeoff is proven at besides the nominal: the shortest and the longest a rocket burns (9 to 21 ticks) first, then the two between (route/types.ts MID_BURNS). */
export const PROOF_BURNS: readonly number[] = Object.freeze([9, 21, 12, 18]);
/**
 * a takeoff along a learned line is proven at every burn a rocket can have (9 to 21 ticks; PROOF_BURNS first, so a
 * refusal comes as soon as it did). Its simulations need no search and cost about a twentieth of a second each, and the burns
 * between the five do differ: a line drawn from the flood and flown by the same follower cleared the five and met a wall at
 * a burn of 11 (docs/dev/flight-cave-learning.md "Flying out along a learned line").
 */
export const LEARNED_PROOF_BURNS: readonly number[] = Object.freeze([...PROOF_BURNS, 10, 11, 13, 14, 16, 17, 19, 20]);
/**
 * and with the burns mixed, which no single burn flies: a first rocket of `first` ticks and `rest` for every later
 * one. The longest first with the shortest after it is the flight with the least energy (the follower fires no second rocket
 * under the roof after a long burn, and the climb's own are then short); the other way round is the one with the most.
 */
export const LEARNED_PROOF_MIXES: readonly (readonly [first: number, rest: number])[] = Object.freeze([Object.freeze([21, 9] as const), Object.freeze([9, 21] as const)]);
/** a learned line is flown as well with a first rocket that fires nothing, the rocket after it burning each of these (the nominal, the shortest, the longest). */
export const LEARNED_PROOF_DUDS: readonly number[] = Object.freeze([GLIDE.boostTicks, 9, 21]);
/** searches one proof remembers (the way out is the same at every burn until its first rocket ends). */
const PROOF_MEMO = 200;
/** a proven climb's time to the goal is its simulated ticks plus the way left at this speed (blocks a tick: the cruise's). */
export const PROOF_CRUISE_SPEED = 1.4;

/**
 * a cell question remembered for one proof, within 2048 blocks of `from` (beyond that, and for anything that is not
 * a whole cell, the question is asked again). A learned line's simulations ask the same cells over and over (the follower's
 * looks, the climb's path checks: three million questions for one proof on the owner's cave) and the live model's answer is
 * not free.
 */
function remembered<T>(from: Vec3, cell: (x: number, y: number, z: number) => T): (x: number, y: number, z: number) => T {
  const ox = Math.floor(from.x) - 2048;
  const oz = Math.floor(from.z) - 2048;
  const seen = new Map<number, T>();
  return (x, y, z) => {
    const dx = x - ox;
    const dy = y + 64;
    const dz = z - oz;
    if (!Number.isInteger(dx) || !Number.isInteger(dy) || !Number.isInteger(dz) || dx < 0 || dx > 4095 || dz < 0 || dz > 4095 || dy < 0 || dy > 511) return cell(x, y, z);
    const k = (dx * 4096 + dz) * 512 + dy;
    if (seen.has(k)) return seen.get(k) as T;
    const v = cell(x, y, z);
    seen.set(k, v);
    return v;
  };
}

/** What a route takeoff's proof flies: the brain's own options for it (`BrainOptions.route` / `.routeTakeoff`). */
export interface RouteTakeoffFlight {
  route: NonNullable<BrainOptions['route']>;
  takeoff: NonNullable<BrainOptions['routeTakeoff']>;
}

/**
 * the brain's options for a planned route takeoff, the same for its proof and for the flight (one place, so
 * the flight is what was proven): the goals, the margin and the weight; `curve` (the proof's, and the flight's when the
 * takeoff was proven): after the exit the climb keeps the line the body leaves the exit on and turns to the target only
 * as the path ahead stays clear (brain.ts climbYaw); a way out through several goals is searched in its pieces and lands
 * when it loses its plan under the roof (`underRoof`).
 */
export function routeTakeoffOptions(route: Pick<TakeoffRoute, 'goals' | 'margin' | 'weight' | 'pieces' | 'riskCost' | 'guide' | 'hop'>, curve: boolean): NonNullable<BrainOptions['routeTakeoff']> {
  return {
    goals: route.goals,
    margin: route.margin,
    weight: route.weight,
    ...(curve ? { curve: true } : {}),
    ...(route.pieces !== undefined ? { pieces: route.pieces, underRoof: true } : {}),
    ...(route.riskCost !== undefined ? { riskCost: route.riskCost } : {}),
    // a learned way out is flown along its recorded line by the guide follower (and lands when it loses the line)
    ...(route.guide ? { guide: { line: route.guide.line, open: route.guide.open }, underRoof: true } : {}),
    // a hop ends standing under the same roof (the entry's flier from `hand` on)
    ...(route.hop ? { hop: { hand: route.hop.hand } } : {}),
  };
}

/**
 * docs/dev/flight-caves.md "Cave exit"; decisions/0077-cave-exit.md: a route takeoff proven as the jump and the
 * vertical takeoff are: the whole takeoff simulated from standing with the real options and rockets, the route's
 * tracker flying its plan out to the exit, then the climb as the brain will fly it (the exit's line kept until the sky is
 * open over the body, then the heading turned to the target as the path ahead clears), for TAKEOFF_SIM_TICKS after the plan's ticks. It clears when the
 * tracker came out through the exit, the flight met no solid, stayed dry and is still flying (or landed on the
 * target), at the nominal burn and at PROOF_BURNS (every rocket of the way out and of the climb that short, that
 * long). `ok` with the tick the body had open sky over it (`out`: the takeoff's own measure, a quick way OUT) and the
 * time to the goal (the nominal flight's simulated ticks plus the way left at the cruise's speed), or the line saying
 * what it met and at which burn. The route's planner may answer later (the worker): the
 * simulation waits for it. a takeoff along a learned line (`flight.takeoff.guide`: the guide follower in the
 * tracker's place, no planner at all) is proven the same way and with more of it: every burn from 9 to 21
 * (LEARNED_PROOF_BURNS), two mixes of them (LEARNED_PROOF_MIXES), each burn's end seen GLIDE.boostEndLag ticks late; its
 * refusal for a hit or for water says where.
 */
export async function routeTakeoff(
  deps: SimDeps,
  from: Vec3,
  target: LandingTarget,
  opts: Omit<BrainOptions, 'groundAt' | 'obstacle' | 'skyTop' | 'ledge' | 'takeoffYaw' | 'vertical' | 'route' | 'routeTakeoff'>,
  rockets: number,
  flight: RouteTakeoffFlight,
  o: { planTicks?: number; burns?: readonly number[]; endLag?: number } = {},
): Promise<{ ok: boolean; ticks?: number; out?: number; line: string; sims: number; dud?: boolean }> {
  let pending: Promise<unknown> | undefined;
  // the same search is asked once (the burns fly the same way out until their first rocket ends)
  const memo = new Map<string, ReturnType<RouteTakeoffFlight['route']['plan']>>();
  const plan: RouteTakeoffFlight['route']['plan'] = (req) => {
    const key = JSON.stringify(req);
    let r = memo.get(key);
    if (r === undefined) {
      r = flight.route.plan(req);
      if (memo.size < PROOF_MEMO) memo.set(key, r);
    }
    if (r instanceof Promise) pending = r.catch(() => undefined);
    return r;
  };
  const wait = (): Promise<unknown> | undefined => {
    const p = pending;
    pending = undefined;
    return p;
  };
  const yaw = yawTo(from, target);
  const maxTicks = TAKEOFF_SIM_TICKS + (o.planTicks ?? 0);
  // a learned line's simulations see every burn's end as late as the input loop does (GLIDE.boostEndLag), so a climb
  // on rockets back to back has its gaps
  const learned = flight.takeoff.guide !== undefined;
  const endLag = o.endLag ?? (learned ? GLIDE.boostEndLag : undefined);
  // (and its fifteen simulations ask the same cells of a world that does not change while they run: remembered for the proof)
  const world = learned ? { ...deps, world: { ...deps.world, solidAt: remembered(from, (x, y, z) => deps.world.solidAt(x, y, z)) } } : deps;
  const grid = learned ? { ...flight.route.grid, solid: remembered(from, (x, y, z) => flight.route.grid.solid(x, y, z)) } : flight.route.grid;
  const fly = (burn?: number | ((rocket: number) => number), dud = false): Promise<SimResult> =>
    simulateFlight(world, from, target, { ...opts, takeoffYaw: yaw, route: { ...flight.route, grid, plan }, routeTakeoff: flight.takeoff }, { rockets, yaw, maxTicks, until: (b) => b.phase === 'approach', wait, ...(burn !== undefined ? { burn } : {}), ...(endLag !== undefined ? { endLag } : {}), ...(dud ? { dud: (rocket: number) => rocket === 0 } : {}) });
  const verdict = (sim: SimResult): string | undefined => {
    if (sim.stats.routeTakeoffEnd !== 'out') return sim.stats.routeTakeoffEnd ? `the way out ended ${sim.stats.routeTakeoffEnd}` : sim.end ? `down before the exit (${sim.end.ok ? 'landed' : sim.end.reason})` : `still on the way out after ${plural(sim.ticks, 'tick')}`;
    if (sim.unknownHits) return `enters terrain not loaded (${plural(sim.unknownHits, 'tick')})`;
    // (a head bump on the way out, a ceiling touched while rising and no wall met, is the route plan's business as it was before
    // the cave work: the room, the hole and the stack take off under their roofs so; every other contact refuses)
    const hits = sim.hits - (sim.bumps ?? 0);
    // (a learned line's refusal says where: the Realm's log is all there is to see of it)
    const where = learned && sim.firstHit ? ` (the first at tick ${sim.firstHit.tick} in the ${sim.firstHit.phase}, ${sim.firstHit.up.toFixed(0)} over the start and ${sim.firstHit.out.toFixed(0)} blocks from it)` : '';
    if (hits) return `hits a solid ${hits} time${hits === 1 ? '' : 's'}${where}`;
    if (sim.wet) return `ends in water${learned && sim.firstWet ? ` (at tick ${sim.firstWet.tick} in the ${sim.firstWet.phase}, ${sim.firstWet.up.toFixed(0)} over the start and ${sim.firstWet.out.toFixed(0)} blocks from it)` : ''}`;
    if (sim.end) return landedOn(target, { ...sim, hits }) ? undefined : simWhy(target, { ...sim, hits });
    return sim.phase === 'land' || sim.phase === 'takeoff' ? `${sim.phase} after ${plural(sim.ticks, 'tick')}` : undefined;
  };
  // (a line that carries its rockets' burn (burn.ts: a crafted rocket's is ten ticks longer) is proven with it)
  // (a searched way out is proven with the burn the open-air flight is told, `opts.burn`: its nominal, the two ends
  // and three ticks in from each, as PROOF_BURNS is for the plain rocket)
  const kit = flight.takeoff.guide?.line.burn ?? (learned ? undefined : opts.burn);
  const duds = kit ? proofDuds(kit) : LEARNED_PROOF_DUDS;
  const sim = await fly(kit?.nominal);
  let sims = 1;
  const why = verdict(sim);
  if (why !== undefined) return { ok: false, line: why, sims };
  const burns = o.burns ?? (kit ? (learned ? proofBurns(kit) : searchProofBurns(kit)) : learned ? LEARNED_PROOF_BURNS : PROOF_BURNS);
  for (const burn of burns) {
    const x = verdict(await fly(burn));
    sims++;
    if (x !== undefined) return { ok: false, line: `clear at the nominal burn; ${x} at a burn of ${plural(burn, 'tick')}`, sims };
  }
  const mixes = learned && !o.burns ? (kit ? proofMixes(kit) : LEARNED_PROOF_MIXES) : [];
  for (const [first, rest] of mixes) {
    const x = verdict(await fly((rocket) => (rocket === 0 ? first : rest)));
    sims++;
    if (x !== undefined) return { ok: false, line: `clear at every single burn; ${x} with a first rocket of ${plural(first, 'tick')} and ${rest} for the later ones`, sims };
  }
  // and with a first rocket that fires nothing (the Realm's one failed learned exit): the rocket after it at the
  // nominal burn and at the extremes. A line that clears everything else and not this is still proven, and says so: the
  // caller flies it only when no other take survives a dud first rocket (route/takeoff.ts planTakeoffRoute)
  let dud: { ok: boolean; line: string } | undefined;
  if (learned && !o.burns) {
    for (const burn of duds) {
      const x = verdict(await fly(burn, true));
      sims++;
      if (x !== undefined) {
        dud = { ok: false, line: `with a first rocket that fires nothing: ${x} at a burn of ${plural(burn, 'tick')} for the one after it` };
        break;
      }
    }
    dud ??= { ok: true, line: `and with a first rocket that fires nothing (the next at ${duds.join(', ')})` };
  }
  const s = sim.stats;
  const turned = s.routeHeadingAt !== undefined ? `the heading from ${Math.round(s.routeExitYaw ?? yaw)} at the exit to the target's by tick ${s.routeHeadingAt}` : `the heading ${Math.round(s.routeExitYaw ?? yaw)} from the exit on`;
  return { ok: true, ticks: sim.ticks + hdist(sim.body.pos, target) / PROOF_CRUISE_SPEED, ...(s.routeSkyAt !== undefined ? { out: s.routeSkyAt } : {}), ...(dud ? { dud: dud.ok } : {}), line: `clear at burns of ${[kit?.nominal ?? GLIDE.boostTicks, ...burns].join(', ')} ticks${mixes.length ? ` and of ${mixes.map(([a, b]) => `${a} then ${b}`).join(', ')}` : ''}${dud?.ok ? ` ${dud.line}` : ''}${dud && !dud.ok ? `; ${dud.line}` : ''} (through the exit at tick ${s.routeTakeoffTicks ?? '?'}, ${s.routeSkyAt !== undefined ? `open sky at tick ${s.routeSkyAt}` : 'no open sky in the simulation'}, ${turned}${s.steered ? `, steered ${plural(s.steered, 'tick')}` : ''})`, sims };
}

/** a hop's simulation gives up this many ticks after its line's own (the touchdown's brake and sink). */
export const HOP_SIM_TICKS = 200;
/** for the probes and the e2e only: `fall` false proves a hop as before the track (the fall the server counts at the touchdown not looked at), to measure what the rule changed. Nothing in the bot writes it. */
export const PROOF_SWITCH = { fall: true };
/**
 * the proof's flights with a burn's end seen late (`routeHop`'s `late`): this many, every rocket of each with
 * a burn of its own from the kit's range (a seeded generator: the same flights for the same line every time).
 */
export const HOP_LATE_SIMS = 8;
export const HOP_LATE_SEED = 0x9e3779b9;
/**
 * up to this many ticks late a burn's end changes no flight that was looked at (the owner's cave, four lines
 * of 91 to 548 blocks: 0 of 240 flights lost with it seen 3 late, 1 of 240 at 4, 24 of 240 at 5): the proof flies the
 * late ends from one tick more on. A local server shows 3.
 */
export const HOP_LATE_FREE = 3;

/**
 * docs/dev/flight-lines.md "Where drawn lines are tried"; decisions/0082: a HOP proven: the whole
 * flight simulated from standing to standing (the follower along the line, the entry's flier from its hand-over place,
 * the touchdown), at the nominal burn, at every burn from 9 to 21 (LEARNED_PROOF_BURNS), the two mixes
 * (LEARNED_PROOF_MIXES) and with a first rocket that fires nothing (LEARNED_PROOF_DUDS), each burn's end seen
 * GLIDE.boostEndLag late. It clears when every one of them ends standing within `near` of the goal (blocks beside it,
 * and over or under it), with no hard hit (HARD_HIT) and dry. `target` carries the hop's line as its entry and
 * `flight.takeoff` its hand-over place. `ok` with the nominal flight's ticks and the farthest any flight stood from the
 * goal, or the line saying what it met and at which burn.
 *
 * a flight that lands with a fall counted (`SimResult.fall`: more than the free 3 blocks) is a refusal too;
 * and with `late` over HOP_LATE_FREE (how late this connection's rockets are seen: rocket.ts RocketLag) HOP_LATE_SIMS
 * more flights are flown, every rocket with a burn of its own and every burn's end seen that late (`endLate`).
 */
export async function routeHop(
  deps: SimDeps,
  from: Vec3,
  target: LandingTarget,
  opts: Omit<BrainOptions, 'groundAt' | 'obstacle' | 'skyTop' | 'ledge' | 'takeoffYaw' | 'vertical' | 'route' | 'routeTakeoff'>,
  rockets: number,
  flight: RouteTakeoffFlight,
  o: { planTicks?: number; near?: number; yaw?: number; late?: number } = {},
): Promise<{ ok: boolean; ticks?: number; far?: number; line: string; sims: number; dud?: boolean }> {
  const goal = target.entry?.goal ?? target;
  const near = o.near ?? 2;
  const yaw = o.yaw ?? yawTo(from, target);
  const maxTicks = HOP_SIM_TICKS + Math.ceil(1.5 * (o.planTicks ?? 0));
  const world = { ...deps, world: { ...deps.world, solidAt: remembered(from, (x, y, z) => deps.world.solidAt(x, y, z)) } };
  const grid = { ...flight.route.grid, solid: remembered(from, (x, y, z) => flight.route.grid.solid(x, y, z)) };
  const fly = (burn?: number | ((rocket: number) => number), dud = false): Promise<SimResult> =>
    simulateFlight(world, from, target, { ...opts, takeoffYaw: yaw, route: { ...flight.route, grid }, routeTakeoff: flight.takeoff }, { rockets, yaw, maxTicks, endLag: GLIDE.boostEndLag, ...(burn !== undefined ? { burn } : {}), ...(dud ? { dud: (rocket: number) => rocket === 0 } : {}) });
  let far = 0;
  const verdict = (sim: SimResult): string | undefined => {
    const where = sim.firstHit ? ` (the first contact at tick ${sim.firstHit.tick} in the ${sim.firstHit.phase}, ${sim.firstHit.up.toFixed(0)} over the start and ${sim.firstHit.out.toFixed(0)} blocks from it)` : '';
    if (sim.hard) return `hits a solid ${sim.hard} time${sim.hard === 1 ? '' : 's'}${where}`;
    // (a touchdown the server would hurt: the glide's fall as the server counts it, physics.ts glideFallStep)
    const hurt = damageForCounted(sim.fall ?? 0);
    if (hurt > 0 && PROOF_SWITCH.fall) return `comes down with a fall of ${(sim.fall ?? 0).toFixed(0)} blocks counted (its sink was over 0.5 a tick all the way down to the touchdown: ${hurt} damage)`;
    if (sim.wet) return `ends in water${sim.firstWet ? ` (at tick ${sim.firstWet.tick} in the ${sim.firstWet.phase}, ${sim.firstWet.up.toFixed(0)} over the start and ${sim.firstWet.out.toFixed(0)} blocks from it)` : ''}`;
    if (!sim.end) return `still in the ${sim.phase} after ${plural(sim.ticks, 'tick')}`;
    const at = sim.end.landedAt;
    const off = Math.hypot(at.x - goal.x, at.z - goal.z);
    const dy = at.y - goal.top;
    if (off > near || Math.abs(dy) > near) return `${sim.end.ok ? 'stands' : `ended ${sim.end.reason}`} ${off.toFixed(1)} from the goal${Math.abs(dy) > near ? ` and ${Math.abs(dy).toFixed(1)} ${dy > 0 ? 'over' : 'under'} it` : ''} (the line left ${sim.stats.routeTakeoffEnd ?? 'never'}, after ${sim.stats.routeTakeoffTicks ?? '?'} ticks)`;
    far = Math.max(far, off);
    return undefined;
  };
  // (with the burn of the rockets the line carries)
  const kit = flight.takeoff.guide?.line.burn ?? BURN_PLAIN;
  const sim = await fly(kit.nominal);
  let sims = 1;
  const why = verdict(sim);
  if (why !== undefined) return { ok: false, line: why, sims };
  for (const burn of proofBurns(kit)) {
    const x = verdict(await fly(burn));
    sims++;
    if (x !== undefined) return { ok: false, line: `clear at the nominal burn; ${x} at a burn of ${plural(burn, 'tick')}`, sims };
  }
  for (const [first, rest] of proofMixes(kit)) {
    const x = verdict(await fly((rocket) => (rocket === 0 ? first : rest)));
    sims++;
    if (x !== undefined) return { ok: false, line: `clear at every single burn; ${x} with a first rocket of ${plural(first, 'tick')} and ${rest} for the later ones`, sims };
  }
  // docs/dev/flight-lines.md "A flight under a roof is decided standing": the burn's end seen LATE. The loop learns of a
  // burn's end from the rocket's removal, a round trip after the server's body flew its first input without the boost;
  // until then the follower's looks are chosen for a body that follows its look, and flown by one that turns slowly. No
  // flight above flies that (each sees the end GLIDE.boostEndLag late, on the true body). `o.late`: the ticks this
  // connection's rockets show (rocket.ts RocketLag). HOP_LATE_SIMS flights, every rocket with a burn of its own; a line
  // lost in one of them is a hop that would end on a roof short of its touchdown
  if (o.late !== undefined && o.late > HOP_LATE_FREE) {
    let seed = HOP_LATE_SEED;
    const rnd = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const late = o.late;
    for (let k = 0; k < HOP_LATE_SIMS; k++) {
      const of: number[] = [];
      const x = verdict(await simulateFlight(world, from, target, { ...opts, takeoffYaw: yaw, route: { ...flight.route, grid }, routeTakeoff: flight.takeoff }, { rockets, yaw, maxTicks, burn: (rocket) => (of[rocket] ??= kit.min + Math.floor(rnd() * (kit.max - kit.min + 1))), endLate: () => late }));
      sims++;
      if (x !== undefined) return { ok: false, line: `clear at every burn and mix with a burn's end seen ${plural(GLIDE.boostEndLag, 'tick')} late; with it seen ${plural(late, 'tick')} late, as this connection's rockets are, and burns of ${of.join(', ')} ticks: ${x}`, sims };
    }
  }
  // (a first rocket that fires nothing: a flight that does not come to the goal then, and comes down with no hard hit and
  // dry, is no refusal: the body stands again short of the goal and the trip goes on from there. It is said: `dud` false)
  let dud: string | undefined;
  for (const burn of proofDuds(kit)) {
    const d = await fly(burn, true);
    const x = verdict(d);
    sims++;
    if (x === undefined) continue;
    // (nor one that comes down with a fall counted)
    if (d.hard || d.wet || !d.end || (PROOF_SWITCH.fall && damageForCounted(d.fall ?? 0) > 0)) return { ok: false, line: `clear at every burn and mix; with a first rocket that fires nothing: ${x} at a burn of ${plural(burn, 'tick')} for the one after it`, sims };
    dud = `with a first rocket that fires nothing it comes down short of the goal with no hit (${x} at a burn of ${plural(burn, 'tick')} for the one after it)`;
    break;
  }
  return { ok: true, ticks: sim.ticks, far, sims, ...(dud !== undefined ? { dud: false } : {}), line: `standing within ${far.toFixed(1)} of the goal at burns of ${[kit.nominal, ...proofBurns(kit)].join(', ')} ticks and of ${proofMixes(kit).map(([a, b]) => `${a} then ${b}`).join(', ')}${dud !== undefined ? `; ${dud}` : ` and with a first rocket that fires nothing (the next at ${proofDuds(kit).join(', ')})`}; ${plural(sim.ticks, 'tick')} at the nominal burn on ${sim.stats.rockets} rocket${sim.stats.rockets === 1 ? '' : 's'}` };
}

/** The vertical takeoff's straight climb: the lowest and highest hand-over over the start, and the step between the heights tried. */
export const VERTICAL_MIN = 6;
export const VERTICAL_MAX = 48;
const VERTICAL_STEP = 2;
/** Open cells the column must have over the hand-over height (the head, and the pitch-over's first ticks). */
export const VERTICAL_SPARE = 3;
/** Simulations at most for one vertical takeoff (each a whole climb). */
const VERTICAL_SIMS = 3;

/**
 * The vertical takeoff (docs/dev/flight.md "Vertical takeoff"): when the jump takeoff is refused (trees, walls, a
 * courtyard, a shaft; any heading), go straight up the start's column and take off from above it. The column
 * over the head must be open (an unknown cell counts as blocked) up to the hand-over height plus
 * VERTICAL_SPARE; the hand-over height is the lowest from VERTICAL_MIN up whose sky check (plan.ts
 * `takeoffSky` from that height: its 3 x 3 and its run along a heading) passes; the whole climb is then
 * simulated (as `jumpTakeoff`: no hit, dry, it gets to the approach). `top` (blocks over the feet) and the
 * heading, or undefined with the why.
 */
export async function verticalTakeoff(
  deps: SimDeps & { cell: CellQuery },
  from: Vec3,
  target: LandingTarget,
  opts: Omit<BrainOptions, 'groundAt' | 'obstacle' | 'skyTop' | 'ledge' | 'takeoffYaw' | 'vertical'>,
  rockets: number,
  run: number,
): Promise<{ top?: number; yaw?: number; line: string }> {
  if (rockets <= 0) return { line: 'no rockets for a straight climb' };
  const fx = Math.floor(from.x);
  const fz = Math.floor(from.z);
  const feet = Math.floor(from.y);
  const highest = Math.min(VERTICAL_MAX, Math.floor(opts.cruiseY) - feet);
  let open = 0;
  for (let y = feet + 1; y <= feet + highest + VERTICAL_SPARE; y++) {
    if (deps.cell(fx, y, fz) !== false) break;
    open = y - feet;
  }
  if (open < VERTICAL_MIN + VERTICAL_SPARE) return { line: `the column over the start is open only ${open} up` };
  const tried: string[] = [];
  let sims = 0;
  for (let top = VERTICAL_MIN; top + VERTICAL_SPARE <= open && top <= highest; top += VERTICAL_STEP) {
    const sky = takeoffSky({ x: from.x, y: feet + top, z: from.z }, target, opts.cruiseY, run, deps.cell);
    if (!sky.ok) continue;
    const sim = await simulateFlight(deps, from, target, { ...opts, vertical: { top }, takeoffYaw: sky.yaw }, { rockets, yaw: sky.yaw, maxTicks: TAKEOFF_SIM_TICKS, until: (b) => b.phase === 'approach' });
    sims++;
    const ok = sim.hits === 0 && !sim.wet && (sim.end ? landedOn(target, sim) : sim.phase !== 'land' && sim.phase !== 'takeoff');
    if (ok) {
      tried.push(`${top} up, heading ${Math.round(sky.yaw)}: clear`);
      return { top, yaw: sky.yaw, line: tried.join('; ') };
    }
    tried.push(`${top} up: ${sim.hits ? `hits a solid ${plural(sim.hits, 'time')}` : sim.end ? simWhy(target, sim) : `${sim.phase} after ${plural(sim.ticks, 'tick')}`}`);
    if (sims >= VERTICAL_SIMS) break;
  }
  return { line: tried.length ? tried.join('; ') : `no height up to ${Math.min(open - VERTICAL_SPARE, highest)} with open sky around it` };
}

export interface GlideDownOptions {
  /** The goal must be at least this far below the feet (glideDownMinDrop). */
  minDrop: number;
  /** ... and this far away horizontally (glideDownMinDistance). */
  minDistance: number;
  /** Ledges simulated at most (the best first). */
  tries?: number;
  /** Wall time for all the simulations, ms. */
  budgetMs?: number;
  /** Rockets at hand (optional: 0 = a pure glide); the real flight gets the same. */
  rockets?: number;
  /** The flight's other options (flyMargin, flyGoArounds; the burn the open-air flight plans with), the same as the real flight's. */
  flight?: Pick<BrainOptions, 'margin' | 'goArounds' | 'burn'>;
  /** The budget's clock (default routeClock: performance.now() in the bot). */
  now?: () => number;
}

/** the brain options of a glide down from `ledge` to `target` (the simulation and the real flight use the same). */
export function glideOptions(target: LandingTarget, ledge: Ledge, extra: Pick<BrainOptions, 'margin' | 'goArounds' | 'burn'> = {}): Omit<BrainOptions, 'groundAt' | 'obstacle' | 'skyTop'> {
  return { cruiseY: target.top, ledge: { yaw: ledge.yaw }, ...extra };
}

export type GlideDownPlan = { ok: true; ledge: Ledge; sim: SimResult; line: string } | { ok: false; why: string; line: string };

/**
 * the glide down (docs/dev/flight.md "Glide down"): from `from` to the landing `target` (findLanding's,
 * confirmed walk to the goal), without a rocket: the goal at least `minDrop` below and `minDistance` away,
 * an edge of the platform with a clear fall corridor (findLedges), and the whole flight simulated from it
 * (rockets 0) landing on the target's cells. The first ledge whose flight lands wins; the why of each
 * failure goes into the line.
 */
export async function planGlideDown(deps: SimDeps & { cell: CellQuery }, from: Vec3, target: LandingTarget, o: GlideDownOptions): Promise<GlideDownPlan> {
  const now = o.now ?? (() => routeClock.now());
  const t0 = now();
  const drop = from.y - target.top;
  const dist = hdist(from, target);
  const head = `glide down to ${Math.floor(target.x)} ${target.top} ${Math.floor(target.z)} (${drop.toFixed(0)} below, ${dist.toFixed(0)} away)`;
  if (drop < o.minDrop) return { ok: false, why: `the landing is only ${drop.toFixed(0)} blocks below`, line: `${head}: too little drop` };
  if (dist < o.minDistance) return { ok: false, why: `the landing is only ${dist.toFixed(0)} blocks away`, line: `${head}: too near` };
  const found = findLedges(deps.cell, from, yawTo(from, target));
  if (!found.ledges.length) return { ok: false, why: `no edge to step off (${found.why ?? '?'})`, line: `${head}: no ledge (${found.why ?? '?'})` };
  const tried: string[] = [];
  const tries = o.tries ?? 4;
  for (const ledge of found.ledges.slice(0, tries)) {
    if (tried.length && now() - t0 > (o.budgetMs ?? 8000)) break;
    const start = { x: ledge.x + 0.5, y: ledge.feet, z: ledge.z + 0.5 };
    const sim = await simulateFlight(deps, start, target, glideOptions(target, ledge, o.flight), { rockets: o.rockets ?? 0 });
    const at = `${ledge.x} ${ledge.feet} ${ledge.z} heading ${Math.round(ledge.yaw)}`;
    if (landedOn(target, sim)) {
      const e = sim.end!;
      tried.push(`${at}: lands ${hdist(e.landedAt, target).toFixed(1)} from the centre in ${plural(sim.ticks, 'tick')}`);
      return { ok: true, ledge, sim, line: `${head}: ${plural(found.ledges.length, 'ledge')} on ${plural(found.cells, 'cell')}, ${Math.round(now() - t0)} ms: ${tried.join('; ')}` };
    }
    tried.push(`${at}: ${simWhy(target, sim)}`);
  }
  const why = `no simulated glide lands there (${tried.join('; ')})`;
  return { ok: false, why, line: `${head}: ${plural(found.ledges.length, 'ledge')} on ${plural(found.cells, 'cell')}, ${Math.round(now() - t0)} ms: ${tried.join('; ')}` };
}
