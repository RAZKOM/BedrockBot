// Landing by time (flight v2, docs/dev/flight-landing.md "Landing by time", decisions/0076-land-by-time.md).
// The owner, 2026-11-09: "It should try to land as close as it can but it shouldn't waste a whole 10 s of go-around to
// save 2 s of walking." Every landing decision is priced in seconds:
//
//   a landing         the walk from its cell to the goal (the probe's path where it is known, else the distance
//                     estimate times UNKNOWN_DETOUR plus UNKNOWN_RISK_S) plus, for a landing switched to in the air,
//                     the height it still has to lose (SINK_S_PER_BLOCK)
//   a go-around       GOAROUND_S and GOAROUND_ROCKETS x ROCKET_S, and with the chance P that the next approach lands
//                     (goAroundChance: the failure's kind, and whether the go-around before failed the same way) the
//                     walk from the target; with 1 - P the same landing as now afterwards
//
// So a go-around is flown only when P x (the best landing now - the target's walk) > its own cost: the chance of
// landing closer, times the walk it would save, must pay for the circuit. Safety is never priced: only sound, dry,
// hazard-free cells whose approach the planner's simulation lands softly are offered (landing.ts, brain.ts).
//
// The constants come from the live bot's log (the Realm, 2026-10-30 to 2026-11-09: 131 flights, 36 with a go-around)
// and from the replica of the owner's cave (bds-fly2); each says where.
//
// a walk a probe confirmed is priced by the probe's own plan (its path cost in ticks, the surface preference
// taken out: `probeTicks`), not by its length at one pace; WALK_S_PER_BLOCK prices only walks no probe planned.
import { TICKS } from '../nav/costs.ts'; // the probe's walking pace
import { APPROACH_DISTANCE, APPROACH_HEIGHT, CLIMB_RUN, flightSeconds, GLIDE_RATIO, yawDiff, yawTo } from './plan.ts'; // the short flight's price (F24)
import type { ProbeOutcome } from './landing.ts'; // a type only
import { plural } from '../../chat/style.ts';

/**
 * Seconds a go-around costs: the median time between two go-around decisions on the Realm (91 pairs, 2026-10-30 to
 * 2026-11-09; mean 6.9, 2.8 to 13.5), and from the last go-around to the forced landing (31 flights, median 6.0).
 */
export const GOAROUND_S = 6.2;
/** Rockets a go-around fires (the go-around phase's rockets over the go-arounds of the same flights: 152 / 135). */
export const GOAROUND_ROCKETS = 1.13;
/** Seconds a rocket is worth (a judgement: the owner's rockets are plenty, the time is what he asked about). */
export const ROCKET_S = 1;
/** The whole price of one go-around in seconds. */
export const GOAROUND_COST_S = GOAROUND_S + GOAROUND_ROCKETS * ROCKET_S;

/**
 * Seconds a block of a walk takes where no probe planned it (the flood's steps, a straight distance; and a confirmed walk
 * whose probe gave no ticks): measured on the replica of the owner's cave, the walks after the landings of trip C
 * (docs/dev/flight-landing.md "Landing by time"); the steady sprint is 0.178.
 */
export const WALK_S_PER_BLOCK = 0.3;
/** An unconfirmed walk (a probe that ran out, nothing probed) is estimated as its ranking estimate times this ... */
export const UNKNOWN_DETOUR = 1.5;
/** ... plus this many seconds for the risk that it does not walk at all (the Realm's hill-top landings over the cave). */
export const UNKNOWN_RISK_S = 15;

/** game ticks a second. */
export const TICKS_PER_S = 20;
/**
 * docs/dev/flight-landing.md "Landing by time", "The walk priced by its path": the walker's real ticks over the probe's planned ticks (the probe's
 * path cost without the surface preference, `probeTicks`). Measured on the owner's cave (the private fixture,
 * `scripts/land-probe-bench.ts`): the navigator in a closed loop over 8 walks between the cave's waypoints (11 to 129
 * blocks, one partly swimming): real / planned 1.00 to 1.21, median 1.07; the price's error 3 to 12 % (6 % on average)
 * against 0 to 32 % (14 %) at WALK_S_PER_BLOCK.
 */
export const PATH_PACE = 1.07;
/**
 * the probe plans at the walking pace (reach.ts probePath: sprint off, 4.63 ticks a block on the flat, the
 * cheapest move per block of straight distance), so no probed walk is shorter in seconds than its straight distance
 * times this: the landing search's stop rule compares the candidates' lower bounds in seconds by it.
 */
export const PATH_MIN_S_PER_BLOCK = Math.min(WALK_S_PER_BLOCK, (PATH_PACE * TICKS.walk) / TICKS_PER_S);
/**
 * Seconds a block of height costs a landing switched to in the air (the descent circle sinks 0.15 to 0.2 a tick:
 * docs/dev/flight.md "Descent geometry"): beyond SPIRAL_ABOVE over the approach entry the height is lost circling.
 */
export const SINK_S_PER_BLOCK = 1 / (0.17 * 20);

/** The kind of failure that sends a flight round: the best plan's touchdown (or a hard one ahead). */
export type MissKind = 'landed' | 'short' | 'over' | 'wall' | 'none' | 'route';

/**
 * The chance that the approach after a go-around lands. From the Realm's log (2026-10-30 to 2026-11-09): first go-arounds
 * whose best plan was `wall` landed after 3 of 16, `none` after 0 of 19 (5 % as a floor), `over` 1 of 1; a go-around after
 * one that failed the same way landed after 1 of 91, after one that failed another way 0 of 19. An energy miss (`over`,
 * `short`, a hard touchdown) is what a go-around fixes (it comes back at the approach height and speed): 0.8, the e2e's
 * go-arounds on bds-fly2 (fly-maneuver, fly-route-land: each landed on the next approach).
 */
export const GOAROUND_P: Readonly<Record<MissKind, number>> = Object.freeze({ landed: 0.8, short: 0.8, over: 0.8, wall: 0.19, none: 0.05, route: 0.19 });
/** After a go-around that failed the same way (1 of 91 landed) ... */
export const GOAROUND_P_REPEAT = 0.02;
/** ... after one that failed another way: half the first chance (0 of 19 landed). */
export const GOAROUND_P_OTHER = 0.5;

/**
 * docs/dev/flight-landing.md "The way down to the landing": the chance that the approach after a go-around lands when the
 * landing has a rim that was given to it (brain.ts lookRim: the go-around is flown over what stands round the landing and
 * the body comes back in over it, the brake over the centre and the elevator down). GOAROUND_P was measured on go-arounds
 * that came back along the ground into what the first approach had met. Offline on a real place (the brain on stepBody
 * over the world cache's extract, `scripts/land-flank-probe.ts`, 2026-11-14), on an earlier state of the track whose
 * circle was left too low for the way in: 14 flights missed over a given rim and went round, 14 landed on the landing
 * they went round for. With the circle left where the way in begins no first approach missed (240 flights), nor did
 * one on the test server: the final tree has no count of its own.
 */
export const GOAROUND_P_OVER = 0.9;

/** The chance the next approach lands after a go-around for a miss of `kind`, the go-around before (if any) having failed as `previous`; `first`: the chance of a first go-around where it is not GOAROUND_P's. */
export function goAroundChance(kind: MissKind, previous?: MissKind, first?: number): number {
  const p = first ?? GOAROUND_P[kind];
  if (previous === undefined) return p;
  return previous === kind ? GOAROUND_P_REPEAT : p * GOAROUND_P_OTHER;
}

/** A walk to the goal as the price sees it: blocks, and whether a probe confirmed them. */
export interface WalkEstimate {
  blocks: number;
  known: boolean;
  /** the probe's planned ticks of a confirmed walk (`probeTicks`); absent: priced by its blocks at WALK_S_PER_BLOCK. */
  ticks?: number;
}

/** how a walk was priced, for the log: the probe's path, its blocks at the pace, or an unconfirmed estimate. */
export type WalkPrice = 'path' | 'pace' | 'unknown';

/** which price `walkSeconds` gives a walk. */
export function walkPriceOf(w: WalkEstimate): WalkPrice {
  return !w.known ? 'unknown' : w.ticks !== undefined && Number.isFinite(w.ticks) ? 'path' : 'pace';
}

/**
 * Seconds of a walk: a confirmed one by its probe's planned ticks at TICKS_PER_S times PATH_PACE (without ticks
 * its blocks at WALK_S_PER_BLOCK), an unconfirmed one as the estimate times UNKNOWN_DETOUR at WALK_S_PER_BLOCK plus
 * UNKNOWN_RISK_S.
 */
export function walkSeconds(w: WalkEstimate): number {
  if (w.blocks <= 0 && w.known) return 0;
  const by = walkPriceOf(w);
  if (by === 'path') return (Math.max(0, w.ticks!) / TICKS_PER_S) * PATH_PACE;
  return by === 'pace' ? w.blocks * WALK_S_PER_BLOCK : w.blocks * UNKNOWN_DETOUR * WALK_S_PER_BLOCK + UNKNOWN_RISK_S;
}

/** a node of a probe's path as `probeTicks` reads it (nav/astar.ts PathNode). */
export interface ProbeNode {
  x: number;
  z: number;
  feet: number;
  move: string;
  /** The move's cost in ticks (the planner's, the preferences included). */
  cost: number;
}

/** the planner's preference terms in a path's cost that are no time (nav/costs.ts). */
export interface ProbePreferences {
  /** Ticks a node with a roof over its head pays (`underground`; 0 when the probe planned without it) ... */
  underground: number;
  /** ... where this says the node is under a roof (nav/grid.ts NavGrid.underground). */
  isUnderground?: (x: number, z: number, feet: number) => boolean;
  /** Ticks a drop deeper than a jump pays (`irreversibleDrop`) ... */
  irreversibleDrop: number;
  /** ... over this many blocks (nav/astar.ts MAX_JUMP_RISE). */
  jumpRise: number;
}

/**
 * the probe's planned ticks of a walk: the path's move costs without the preference terms that are no time (the
 * surface preference per node under a roof, the extra for a drop that cannot be climbed back). What remains is the walk,
 * the jumps, the drops, the swims and any door at the planner's tick costs.
 */
export function probeTicks(path: readonly ProbeNode[], p: ProbePreferences): number {
  let ticks = 0;
  for (let i = 1; i < path.length; i++) {
    const n = path[i]!;
    let t = n.cost;
    if (p.underground > 0 && p.isUnderground?.(n.x, n.z, n.feet)) t -= p.underground;
    if (n.move === 'drop' && path[i - 1]!.feet - n.feet > p.jumpRise + 1e-6) t -= p.irreversibleDrop;
    ticks += Math.max(0, t);
  }
  return ticks;
}

/** A landing that can be taken now instead of a go-around: what it is (for the line) and its price in seconds. */
export interface LandingOffer {
  what: string;
  /** The walk from it to the goal (walkSeconds). */
  walkS: number;
  /** Seconds before its touchdown beyond what the approach would take anyway (the height to lose). */
  extraS: number;
}

export interface GoAroundQuestion {
  /** The failure of this approach. */
  kind: MissKind;
  /** How the go-around before this one (this flight, this target) failed. */
  previous?: MissKind;
  /** The walk from the target's cell to the goal (0: the goal itself). */
  targetWalkS: number;
  /** Landings now, any order (the decision takes the cheapest). */
  offers: readonly LandingOffer[];
  /** A go-around is possible at all (one left, a rocket at hand). */
  canGoAround: boolean;
  /** the chance a first go-around lands where it is not GOAROUND_P's (a landing flown back in over its rim: GOAROUND_P_OVER). */
  chance?: number;
}

export interface GoAroundAnswer {
  goAround: boolean;
  /** The landing taken instead (an index into `offers`), when not going round. */
  offer?: number;
  /** One line for the log: the prices on both sides. */
  line: string;
}

const s1 = (v: number): string => (Number.isFinite(v) ? v.toFixed(1) : 'inf');

/**
 * The decision at a missed approach: go round when the chance of landing on the target, times the walk that saves
 * against the cheapest landing now, is worth more than the go-around costs (GOAROUND_COST_S); else that landing.
 * With nothing to land on now a go-around is flown while one is left (the old rule).
 */
export function decideGoAround(q: GoAroundQuestion): GoAroundAnswer {
  const p = goAroundChance(q.kind, q.previous, q.chance);
  let best = -1;
  let bestS = Infinity;
  q.offers.forEach((o, i) => {
    const s = o.walkS + o.extraS;
    if (s < bestS) {
      best = i;
      bestS = s;
    }
  });
  const saving = p * (bestS - q.targetWalkS);
  const ga = `a go-around (${s1(GOAROUND_COST_S)} s with ${GOAROUND_ROCKETS} rockets, P ${p.toFixed(2)} to land ${s1(q.targetWalkS)} s of walk from the goal)`;
  if (best < 0) return { goAround: q.canGoAround, line: `nothing to land on now; ${ga}: ${q.canGoAround ? 'going round' : 'none left'}` };
  const o = q.offers[best]!;
  const now = `land now on ${o.what} (${s1(o.walkS)} s of walk${o.extraS > 0.05 ? ` + ${s1(o.extraS)} s down` : ''})`;
  const goAround = q.canGoAround && saving > GOAROUND_COST_S;
  return { goAround, ...(goAround ? {} : { offer: best }), line: `${now} against ${ga}: saves ${s1(saving)} s ${goAround ? '>' : '<='} ${s1(GOAROUND_COST_S)} s: ${goAround ? 'going round' : q.canGoAround ? 'landing now' : 'landing now (no go-around left)'}` };
}

/**
 * docs/dev/flight.md "Fly, then walk: only for the walk it saves" (decision 0076, addendum 2): a flight that lands away
 * from its goal is flown only when it saves at least this many seconds against walking the whole way ...
 */
export const FLY_SAVE_MIN_S = 10;
/** ... and the walk after its landing is at most this share of the walk the whole way (else most of the trip is walked anyway). */
export const FLY_LAND_SHARE_MAX = 0.5;

/**
 * How the walk the whole way was priced: the probe's path, an unconfirmed estimate, the straight line's lower bound
 * (`line`; `cut`: the same bound after a probe that confirmed no walk in its budget; `nowalk` (Track FR3): the same bound
 * after a probe that found no walk within its own rules), or no walk at all (`none`: only a proof of no way, which no
 * probe gives: walkAllOf never answers it).
 */
export type WalkAllPrice = WalkPrice | 'line' | 'cut' | 'nowalk' | 'none';

export interface FlyThenWalkQuestion {
  /** Seconds of walking the whole way (Infinity: the probe found no walk). */
  walkAllS: number;
  walkAllBy: WalkAllPrice;
  /** Seconds of the flight to the landing, the takeoff and the touchdown included (plan.ts flightSeconds). */
  flyS: number;
  /** Seconds of the walk from the landing to the goal (the landing's walkS). */
  landWalkS: number;
  /**
   * docs/dev/flight.md "Fly, then walk: the flight's own price" (Track F24): degrees the takeoff's first heading is off
   * the landing's bearing (a jump takeoff whose run towards the landing is blocked turns round to the first clear
   * heading). Over TAKEOFF_TURN_MAX the flight is not taken. Absent: a takeoff that heads for the landing.
   */
  turn?: number;
  /** the flight's way down (seconds of `flyS`, flightPrice), said in the log line. */
  downS?: number;
  /** Track FR3: the way down is priced under Slow Falling (flightPrice `slow`), said in the log line. */
  slow?: boolean;
}

export interface FlyThenWalkAnswer {
  fly: boolean;
  /** Seconds the flight saves (negative: it costs time). */
  saveS: number;
  /** One line for the log: the prices on both sides. */
  line: string;
  /** Why not, in plain words (`no time`, `only 4 s`, `most of the walk`, `heads away`); undefined when it flies. */
  why?: string;
}

const priceWord = (by: WalkAllPrice): string =>
  by === 'path'
    ? 'by its path'
    : by === 'pace'
      ? `at ${WALK_S_PER_BLOCK} s a block`
      : by === 'line'
        ? 'at least, by the straight line'
        : by === 'cut'
          ? 'at least, by the straight line (the probe confirmed no walk in its budget)'
          : by === 'nowalk'
            ? 'at least, by the straight line (the probe found no walk within its own rules)'
            : by === 'none'
              ? 'no walk found'
              : 'unconfirmed';

/**
 * Track F24: a takeoff whose first heading is more than this many degrees off the landing's bearing is not taken for a
 * flight that lands away from its goal (the Realm, 2026-12-09: the run towards home was blocked, the jump took off
 * 150 degrees away, met a solid ahead in its climb after 20 ticks and came down 15 blocks farther from home).
 */
export const TAKEOFF_TURN_MAX = 90;

/**
 * Fly, then walk? Only when the flight saves FLY_SAVE_MIN_S or more against walking the whole way, and the walk after
 * its landing is at most FLY_LAND_SHARE_MAX of that walk. Both rules only get easier as the whole walk gets longer, so a
 * lower bound of it that passes them proves the flight (the caller probes the walk only when the bound does not).
 * A takeoff heading more than TAKEOFF_TURN_MAX away from the landing is never taken for it.
 */
export function flyThenWalkWorth(q: FlyThenWalkQuestion): FlyThenWalkAnswer {
  const saveS = q.walkAllS - q.flyS - q.landWalkS;
  const share = q.walkAllS > 0 ? q.landWalkS / q.walkAllS : Infinity; // (no walk found, walkAllS Infinity: 0)
  const saves = saveS >= FLY_SAVE_MIN_S;
  const shareOk = share <= FLY_LAND_SHARE_MAX;
  const away = q.turn !== undefined && Math.abs(q.turn) > TAKEOFF_TURN_MAX;
  const fly = saves && shareOk && !away;
  const why = fly ? undefined : away ? 'heads away' : !saves ? (saveS < 1 ? 'no time' : `only ${Math.round(saveS)} s`) : 'most of the walk';
  const all = Number.isFinite(q.walkAllS) ? `${s1(q.walkAllS)} s ${priceWord(q.walkAllBy)}` : priceWord(q.walkAllBy);
  const down = q.downS !== undefined && q.downS > 0.05 ? ` (${s1(q.downS)} s of it the way down from the climb's top${q.slow ? ' under Slow Falling' : ''})` : '';
  const turn = q.turn !== undefined && Math.abs(q.turn) > 1 ? `; the takeoff heads ${Math.round(Math.abs(q.turn))} degrees off the landing (at most ${TAKEOFF_TURN_MAX})` : '';
  const line = `walking the whole way ${all}; flying ${s1(q.flyS)} s${down}, then walking ${s1(q.landWalkS)} s: saves ${s1(saveS)} s (at least ${FLY_SAVE_MIN_S} s), the walk after the landing ${Number.isFinite(share) ? `${Math.round(share * 100)} %` : 'all'} of the whole walk (at most ${Math.round(FLY_LAND_SHARE_MAX * 100)} %)${turn}: ${fly ? 'flying' : 'walking'}`;
  return { fly, saveS, line, ...(why ? { why } : {}) };
}

/**
 * docs/dev/flight.md "Fly, then walk: the flight's own price" (Track F24): the sink of a short flight's way down from the
 * top of its climb (blocks a tick). The Realm, 2026-12-09: two 71- and 81-block trips home climbed on their first
 * crafted rocket to y 118 (a cruise of 82 and 89) and came down over the landing's rim onto a floor at 64: 54 blocks in
 * 287 and 451 braking ticks (0.19 and 0.12); the spiral's 0.15 (wear.ts WEAR.spiralSink) sits between them.
 */
export const WAY_DOWN_SINK = 0.15;
/**
 * The blocks of a way down over APPROACH_HEIGHT that flightSeconds already holds (its 8 s for the takeoff and the
 * touchdown): on a flat test server, 70 blocks to a landing with a rim 11 over its floor came in at 25 to 35 over the
 * floor (15 to 25 over the approach's height) and landed in 152 to 208 ticks (91 to 144 of them braking), under
 * flightSeconds' 11 s (test/e2e/fly-gain.test.ts `realm`).
 */
export const WAY_DOWN_FREE = 20;
/** brain.ts climb: a flight to a landing at most this far hands its climb to the approach at once (no whole climb). */
export const CLIMB_HANDOVER = APPROACH_DISTANCE + 6;

/** What prices a flight to a landing: plan.ts flightSeconds and the height its climb leaves to lose. */
export interface FlightShape {
  /** blocks to the landing (the plane). */
  distance: number;
  /** the takeoff's feet y and the landing's floor (feet) y. */
  fromY: number;
  floorY: number;
  /** the cruise's feet y (tasks/process/fly.ts plannedCruise). */
  cruiseY: number;
  /** the rise of the first rocket at the climb pitch (burn.ts wholeGain of the rockets at hand: 31 plain, 42 crafted). */
  gain: number;
  /** a vertical takeoff's height before the climb (glide.ts verticalTakeoff). */
  vertical?: number;
  /**
   * the landing's rim (plan.ts landingRim, with `flyWayDown` on): the flight comes in over what stands round the landing
   * and down by the brake over its centre. Absent: an approach along the ground, which flightSeconds counts.
   */
  rim?: number;
  /** Track FR3: seconds the body's Slow Falling still lasts (Infinity: no end known; 0 or absent: none). */
  slowS?: number;
}

/**
 * Track FR3, docs/dev/flight.md "Fly, then walk: the flight's own price": under Slow Falling a flight loses its height
 * this fast from the top of its climb to the touchdown (blocks a tick), wherever it goes: the glide's gravity is 0.01
 * instead of 0.08 (physics.ts EFFECTS.slowFallGravity) and no pitch the descent and the brake fly makes up for it.
 * Offline (the brain on stepBody, 70 to 250 blocks, the climb's top 22 to 55 over the floor): 0.029 to 0.033, against
 * 0.16 to 0.27 without it. The Realm, round 8: every short trip home was flown under a Slow Falling of 60 s (the check's
 * own, for its drops after a teleport) and took 50 to 62 s against a price of 14 to 18 s; the model held the server's
 * height to the end (no correction on the way down), so the slow way down was the effect's, not a fault of the descent.
 */
export const SLOW_FALL_SINK = 0.03;
/** ... the seconds from the takeoff to the climb's top, before the way down begins (offline: 45 to 58 ticks). */
export const SLOW_FALL_TOP_S = 2.5;

/**
 * Track FR3: the seconds of a flight that loses `height` blocks from its climb's top while a Slow Falling lasts `slowS`
 * more seconds: SLOW_FALL_TOP_S to the top, then SLOW_FALL_SINK while the effect lasts and WAY_DOWN_SINK after it (0 for
 * no effect: the caller's own price stands).
 */
export function slowFallSeconds(height: number, slowS: number): number {
  if (!(slowS > 0) || height <= 0) return 0;
  const slowFor = Math.max(0, slowS - SLOW_FALL_TOP_S);
  const slowAll = height / SLOW_FALL_SINK / TICKS_PER_S;
  if (slowFor >= slowAll) return SLOW_FALL_TOP_S + slowAll;
  const rest = height - slowFor * TICKS_PER_S * SLOW_FALL_SINK;
  return SLOW_FALL_TOP_S + slowFor + rest / WAY_DOWN_SINK / TICKS_PER_S;
}

/**
 * The seconds of a flight to a landing: flightSeconds (the cruise at 1.35 a tick, 8 s for the takeoff and an approach
 * from APPROACH_HEIGHT along the ground) and, for a landing flown in over its rim (`rim`), the way down flightSeconds does
 * not count: the top of the climb (the cruise, or the first rocket's whole rise over the takeoff for a landing past
 * CLIMB_HANDOVER, where the climb runs) less what the glide loses after the climb (GLIDE_RATIO), down to the approach's
 * height over the landing and the WAY_DOWN_FREE blocks flightSeconds holds, at WAY_DOWN_SINK. A long trip glides it
 * away (about nothing added); a short one past CLIMB_HANDOVER loses most of the rocket's rise over its landing. The
 * Realm's two trips (rims 10 and 12 over the floor): 17.7 and 16.4 s against 26.4 and 17.0 s flown (flightSeconds alone:
 * 11 and 11). Without a rim the approach glides down on its way in: on a flat test server 67 blocks with no rim flew in
 * 154 to 181 ticks (flightSeconds 11 s).
 */
export function flightPrice(s: FlightShape): { s: number; downS: number; slow?: boolean } {
  const start = s.fromY + Math.max(0, s.vertical ?? 0);
  const climbs = s.distance > CLIMB_HANDOVER;
  const top = climbs ? Math.max(s.cruiseY, start + Math.max(0, s.gain)) : start;
  let price: { s: number; downS: number };
  if (s.rim === undefined) price = { s: flightSeconds(Math.max(0, s.distance)), downS: 0 };
  else {
    const run = climbs ? Math.max(0, top - start) * CLIMB_RUN : 0;
    const glideLoss = Math.max(0, s.distance - run) / GLIDE_RATIO;
    const excess = Math.max(0, top - (s.floorY + APPROACH_HEIGHT) - glideLoss - WAY_DOWN_FREE);
    const downS = excess / WAY_DOWN_SINK / TICKS_PER_S;
    price = { s: flightSeconds(Math.max(0, s.distance)) + downS, downS };
  }
  // Track FR3: under Slow Falling the whole height from the climb's top down is lost slowly, rim or not (the price
  // without it said 14 s for the Realm's 60 s trips home)
  const slow = slowFallSeconds(Math.max(0, top - s.floorY), s.slowS ?? 0);
  if (slow <= price.s) return price;
  return { s: slow, downS: slow - SLOW_FALL_TOP_S, slow: true };
}

/**
 * The walk the whole way for fly-then-walk, with the uncertainty on the walk's side: a probe's path where it found one,
 * else (a probe cut by its budget, one that found no walk, no standable start, no probe) the straight line at the path's
 * fastest pace, a lower bound: a walk nothing confirmed is never taken for longer than it can be (the Realm,
 * 2026-12-09: three 70-block walks cut at 6 000 nodes were priced 46.5 s and flown; walked, they took 29 to 31 s).
 * Track FR3: a probe that found no walk proves none either. It plans by narrower rules than the walk (no digging, no
 * placing, no fall past the safe drop, the walking pace with no sprint jump, a budget), so its `none` is only that no
 * walk of its kind was found; it was priced as no walk at all and any flight saved `inf s` (the Realm, round 8: a
 * 67-block `!goto home` flew for 63 s where the walk took 37 s, 157 blocks round).
 */
export function walkAllOf(straight: number, probe: ProbeOutcome | undefined): { s: number; by: WalkAllPrice } {
  if (probe?.status === 'found') {
    const w: WalkEstimate = { blocks: probe.blocks, known: true, ...(probe.ticks !== undefined ? { ticks: probe.ticks } : {}) };
    return { s: walkSeconds(w), by: walkPriceOf(w) };
  }
  return { s: Math.max(0, straight) * PATH_MIN_S_PER_BLOCK, by: probe?.status === 'none' ? 'nowalk' : probe ? 'cut' : 'line' };
}

/** degrees a takeoff heading `yaw` is off the bearing from `from` to `to` (0: straight at it). */
export function takeoffTurn(yaw: number, from: { x: number; z: number }, to: { x: number; z: number }): number {
  return yawDiff(yawTo(from, to), yaw);
}

export interface FlyThenWalkCase {
  /** blocks in a straight line from the body to the goal. */
  straight: number;
  flight: FlightShape;
  landWalkS: number;
  turn?: number;
  /** the walk the whole way probed (only when the straight line's bound does not settle it); undefined: no probe at hand. */
  probe: () => Promise<ProbeOutcome | undefined>;
}

/**
 * The refusal's words after `walking to <goal> (N blocks), not flying: ` (commands-fly.ts sayWalk names the goal and
 * its straight distance): `a flight would save no time (the landing would leave 50 blocks to walk)`; a takeoff that
 * heads away: `the only clear takeoff here heads away from it`. `walk`: the blocks of walk from the landing to the goal.
 */
export function flyThenWalkWhy(why: string | undefined, walk: number, slow = false): string {
  if (why === 'heads away') return 'the only clear takeoff here heads away from it';
  const save = why === 'most of the walk' ? 'little: most of the way would still be walked' : (why ?? 'no time');
  // (Track FR3: a landing on the goal is priced against the walk only under Slow Falling: its way down is the reason)
  if (Math.round(walk) < 1) return `a flight would save ${save}${slow ? ' (under Slow Falling its way down is slow)' : ''}`;
  return `a flight would save ${save} (the landing would leave ${plural(Math.round(walk), 'block')} to walk${slow ? '; under Slow Falling its way down is slow' : ''})`;
}

/**
 * commands-fly.ts flyThenWalk's decision: the straight line's bound first (a far trip is proven without a probe; a
 * takeoff that heads away is refused at once), else the probe of the walk the whole way, priced by walkAllOf.
 */
export async function flyThenWalkDecide(c: FlyThenWalkCase): Promise<FlyThenWalkAnswer> {
  const fp = flightPrice(c.flight);
  const ask = (walkAllS: number, walkAllBy: WalkAllPrice): FlyThenWalkAnswer => flyThenWalkWorth({ walkAllS, walkAllBy, flyS: fp.s, landWalkS: c.landWalkS, downS: fp.downS, ...(fp.slow ? { slow: true } : {}), ...(c.turn !== undefined ? { turn: c.turn } : {}) });
  const bound = ask(Math.max(0, c.straight) * PATH_MIN_S_PER_BLOCK, 'line');
  if (bound.fly || bound.why === 'heads away') return bound;
  const all = walkAllOf(c.straight, await c.probe());
  return ask(all.s, all.by);
}

/**
 * the hold over a goal whose ground is not all loaded: the best confirmed landing on the loaded part
 * (`partialWalkS`) is taken when no landing on the unloaded part could save more than waiting for the next look costs:
 * `boundWalkS` is the least walk any unloaded column could have (its straight distance from the goal, walked at
 * WALK_S_PER_BLOCK), `waitS` the time until the next look (LOOK_EVERY ticks).
 */
export function holdWorth(partialWalkS: number, boundWalkS: number, waitS: number): { wait: boolean; line: string } {
  const most = Math.max(0, partialWalkS - boundWalkS);
  const wait = most > waitS;
  return { wait, line: `the loaded part's landing walks ${s1(partialWalkS)} s; an unloaded column could save at most ${s1(most)} s against ${s1(waitS)} s of waiting: ${wait ? 'holding' : 'landing now'}` };
}
