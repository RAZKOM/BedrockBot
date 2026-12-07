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

/** How the walk the whole way was priced: the probe's path, an unconfirmed estimate, the straight line's lower bound, or no walk found. */
export type WalkAllPrice = WalkPrice | 'line' | 'none';

export interface FlyThenWalkQuestion {
  /** Seconds of walking the whole way (Infinity: the probe found no walk). */
  walkAllS: number;
  walkAllBy: WalkAllPrice;
  /** Seconds of the flight to the landing, the takeoff and the touchdown included (plan.ts flightSeconds). */
  flyS: number;
  /** Seconds of the walk from the landing to the goal (the landing's walkS). */
  landWalkS: number;
}

export interface FlyThenWalkAnswer {
  fly: boolean;
  /** Seconds the flight saves (negative: it costs time). */
  saveS: number;
  /** One line for the log: the prices on both sides. */
  line: string;
  /** Why not, in plain words (`no time`, `only 4 s`, `most of the walk`); undefined when it flies. */
  why?: string;
}

const priceWord = (by: WalkAllPrice): string => (by === 'path' ? 'by its path' : by === 'pace' ? `at ${WALK_S_PER_BLOCK} s a block` : by === 'line' ? 'at least, by the straight line' : by === 'none' ? 'no walk found' : 'unconfirmed');

/**
 * Fly, then walk? Only when the flight saves FLY_SAVE_MIN_S or more against walking the whole way, and the walk after
 * its landing is at most FLY_LAND_SHARE_MAX of that walk. Both rules only get easier as the whole walk gets longer, so a
 * lower bound of it that passes them proves the flight (the caller probes the walk only when the bound does not).
 */
export function flyThenWalkWorth(q: FlyThenWalkQuestion): FlyThenWalkAnswer {
  const saveS = q.walkAllS - q.flyS - q.landWalkS;
  const share = q.walkAllS > 0 ? q.landWalkS / q.walkAllS : Infinity; // (no walk found, walkAllS Infinity: 0)
  const saves = saveS >= FLY_SAVE_MIN_S;
  const shareOk = share <= FLY_LAND_SHARE_MAX;
  const fly = saves && shareOk;
  const why = fly ? undefined : !saves ? (saveS < 1 ? 'no time' : `only ${Math.round(saveS)} s`) : 'most of the walk';
  const all = Number.isFinite(q.walkAllS) ? `${s1(q.walkAllS)} s ${priceWord(q.walkAllBy)}` : priceWord(q.walkAllBy);
  const line = `walking the whole way ${all}; flying ${s1(q.flyS)} s, then walking ${s1(q.landWalkS)} s: saves ${s1(saveS)} s (at least ${FLY_SAVE_MIN_S} s), the walk after the landing ${Number.isFinite(share) ? `${Math.round(share * 100)} %` : 'all'} of the whole walk (at most ${Math.round(FLY_LAND_SHARE_MAX * 100)} %): ${fly ? 'flying' : 'walking'}`;
  return { fly, saveS, line, ...(why ? { why } : {}) };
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
