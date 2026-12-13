// Track XP1 (decision 0110 addendum points 19 to 24, docs/dev/survival.md "Choosing a source of experience"): when the
// bot's Mending gear needs points, which source it uses, by time. Nobody types `!mend`: the idle chore and the trip
// readiness ask this. Pure: what the bot knows in (the pieces, every source it knows of with its walk), the choice out;
// the I/O is the mend job's (tasks/process/mend.ts) and its wiring (chat/commands-mend.ts).
//
//   upkeepNeed   the idle need: a Mending piece at or under MEND_CHORE_SHARE of its uses (then every damaged Mending
//                piece to full); none under it: nothing runs (an elytra at 431/432 never sends the bot anywhere).
//                Critical: a piece set aside (at mendAt it is not used: a set-aside elytra does not fly)
//   tripNeed     the trip readiness's need: the points the elytra lacks for a trip (fly/wear.ts tripCover) and a margin
//   XP_RATE      what each source pays, measured on BDS (the rows' comments say where), in points a minute that reach
//                the piece while it runs, and the setup before it pays
//   priceOffer   an offer's seconds to pay the points wanted (or all it holds) with its walk, and its rate over that time
//   chooseOffer  the fastest offer worth its time: idle upkeep takes nothing under XP_WORTH_PPM (a smelt of cobblestone
//                is not worth the walk); a source that can cost the bot (a dig away from home: `mendTrips`) only with the
//                setting on; one that burns what the owner keeps (logs as fuel) only when the need is critical
//   tripPlan     a trip the elytra does not cover (Track XP2): the fastest of walking it, flying the part the elytra
//                covers and walking the rest (Track FR5's flight to a stop on the way), and mending the shortfall at the
//                best source near the start and flying it whole (taken only when it saves XP_TRIP_SAVE_S on the other two)
//   tripMendLine the one line a trip says when it mends first
import { plural } from '../chat/style.ts';
import type { MendPiece } from '../skills/survival/mend.ts';
import { mendQueue, pointsToMend, USES_PER_XP } from '../skills/survival/mend.ts';

/**
 * The measured rates. Points a minute are points that reach a Mending piece (each point mends USES_PER_XP uses), with the
 * bot's own skills, while the source runs.
 */
export const XP_RATE = Object.freeze({
  /**
   * A furnace smelts an item in 10 s (tasks/process/mend.ts MEND_SMELT_ITEM_MS): six items a minute, each its SMELT_XP
   * (raw iron 0.7: 4.2 points a minute; raw gold 6; raw food 2.1; cobblestone 0.6). Every point of a take reached the
   * piece in 57 of 57 (decision 0110 "Measured: every point accounted").
   */
  smeltItemsPerMin: 6,
  /** The walk to the furnace, the open, the fuel and the last take (MEND_SMELT_SLACK_MS). */
  smeltSetupS: 15,
  /** A withdrawal out of the chests at home (UPKEEP.fetchHomeS, a live 8.7 s). */
  fetchHomeS: 9,
  /** An ore mined from a few blocks off: about 10 s an ore (decision 0110 "What each source pays"). */
  oreS: 10,
  /** The share of an ore's points that reaches the piece held at the break (decision 0110 point 7: 318 of 371). */
  oreShare: 0.86,
  /**
   * The night at home, the watcher (no command): about 270 uses an hour of night with the live kit (decision 0110
   * "Measured: the post", 3 nights), 135 points: 2.25 points a minute. It needs no step: the bot idles at home by night.
   */
  nightPpm: 2.25,
  /** Fishing with a rod: see XP_FISH (measured by test/e2e/xp-sources.test.ts XP_PROBE=fish). */
  fishSetupS: 12,
  /** Track FR8 (W10): the take of a furnace's output once it is smelted (the open and the take; the walk is smeltSetupS). */
  collectS: 5,
});

/**
 * Fishing with a rod (test/e2e/xp-sources.test.ts XP_PROBE=fish, bds-farm, 18 catches): a catch paid 1 to 5 points, 3.3
 * on average, as orbs at the body; with the piece brought into the hand the tick after the reel 15 of 18 reached it
 * (worn: 18 of 18), so 2.8 a catch. The seconds from one cast to the next by the rod's Lure level (0 to 3): the bite
 * came after 24 s on average with a plain rod (n3), 8 to 11 s with Lure III (n15), and the cast, the reel and the hold
 * add about 2 s. Track FR8 (Realm round 12, W11): Lure III was priced at a catch every 12 s (14 points a minute, 28
 * uses) and paid faster everywhere it was measured: the chore by itself on bds-farm a catch every 10 s (n48, 16 points a
 * minute to the elytra), the Realm's chore 27 catches in 4 min 25 s with its walk and setup (18 a minute, round 11), a
 * trip's mend 50 uses in 70 s (21 a minute, round 12): a catch every 9 s now (19 points a minute, 37 uses). Lure I
 * and II between the plain rod's measured 27 and that, a level apiece.
 */
export const XP_FISH = Object.freeze({ points: 2.8, castS: Object.freeze<number[]>([27, 21, 15, 9]) });
/** Points a minute fishing with a rod of Lure `lure`. */
export function fishPpm(lure: number): number {
  const s = XP_FISH.castS[Math.max(0, Math.min(3, Math.floor(lure)))]!;
  return (XP_FISH.points * 60) / s;
}

/** Idle upkeep takes no source that pays less than this a minute with its walk (cobblestone on a furnace: 0.6). */
export const XP_WORTH_PPM = 1;
/** The idle chore's need: a Mending piece at or under this share of its uses (decision 0110 point 10). */
export const XP_UPKEEP_SHARE = 0.75;
/** A trip's need gets this many points over the shortfall (the flight's wear is a prediction: wear.ts slack aside). */
export const XP_TRIP_MARGIN = 5;
/** The least a mend before a trip must save on walking it (seconds), as the upkeep's other choices (UPKEEP.minSaveS). */
export const XP_TRIP_SAVE_S = 30;
/**
 * Track XP2: a trip mends first only at a source near its start: where the source pays is at most this many blocks from
 * the body (the bank to fish from, the ore, the home's chests and furnace). Far from home the bot does not walk home to
 * mend and then fly from there.
 */
export const XP_TRIP_NEAR = 64;

export type XpKind = 'furnace' | 'smelt' | 'cook' | 'mine' | 'fish' | 'night' | 'post' | 'nether'; // nether: Track NQ1 (tasks/nether-trip.ts)

/** A source the bot knows of, as the planner prices it. `S`: the step the mend job runs for it. */
export interface XpOffer<S = unknown> {
  kind: XpKind;
  /** Points a minute that reach the piece while it runs. */
  ppm: number;
  /** Seconds before it pays: the walk there, a withdrawal, the setup (night: the time until night). */
  setupS: number;
  /** The most points it holds now (Infinity: no bound while the need lasts). */
  cap: number;
  /** It can cost the bot (a dig away from home, a walk out of the home's reach): only with `mendTrips` on. */
  risky?: boolean;
  /** It burns what the owner keeps (the home's logs as fuel): only when the need is critical. */
  last?: boolean;
  /** No step: the bot only has to be where it idles (the night's fights). */
  passive?: boolean;
  /** Why it cannot run now (an offer the bot knows of but cannot use: said in the reason when nothing runs). */
  refused?: string;
  /** In words: `fishing at the water 6 blocks off`, `smelting 24 raw_iron from the chests at home`. */
  what: string;
  step?: S;
  /** Track XP2: blocks from the body to where it pays (the bank, the ore, home); undefined: where the body is. */
  walk?: number;
}

/** Track XP2: the offers a trip may mend at: those that pay within `r` blocks of the body (XP_TRIP_NEAR). */
export function nearOffers<S>(offers: readonly XpOffer<S>[], r: number): XpOffer<S>[] {
  return offers.filter((o) => (o.walk ?? 0) <= r);
}

export interface XpPriced<S = unknown> extends XpOffer<S> {
  /** Points it pays toward the need (the need, or all it holds). */
  points: number;
  /** Seconds to pay them, the setup included. */
  seconds: number;
  /** Points a minute over that time. */
  rate: number;
}

/** An offer's seconds for `points` (all it holds when it holds fewer), and its rate over that time. */
export function priceOffer<S>(o: XpOffer<S>, points: number): XpPriced<S> {
  const p = Math.max(0, Math.min(points, o.cap));
  const seconds = o.ppm > 0 && p > 0 ? Math.max(0, o.setupS) + (p / o.ppm) * 60 : Infinity;
  const rate = Number.isFinite(seconds) && seconds > 0 ? (p / seconds) * 60 : 0;
  return { ...o, points: p, seconds, rate };
}

export interface XpNeed {
  /** Points wanted. */
  points: number;
  /** The piece the need is for (the worst share), by name. */
  piece: string;
  left: number;
  max: number;
  /** A piece set aside (not used until mended) or a trip waiting on it: last resorts allowed, any rate worth it. */
  critical: boolean;
  /** `upkeep`: idle; `trip`: a trip waits on it. */
  why: 'upkeep' | 'trip';
}

/**
 * The idle need: a Mending piece at or under `share` of its uses (worst share first), then the points to mend every
 * damaged Mending piece (the job's own end). Undefined: no piece that low (a piece nearly full is never a reason).
 */
export function upkeepNeed(pieces: readonly MendPiece[], share = XP_UPKEEP_SHARE): XpNeed | undefined {
  const q = mendQueue(pieces);
  const low = q.find((p) => p.left / p.max <= share);
  if (!low) return undefined;
  return { points: q.reduce((a, p) => a + pointsToMend(p), 0), piece: low.name, left: low.left, max: low.max, critical: q.some((p) => p.aside), why: 'upkeep' };
}

/**
 * The trip readiness's need: the elytra (`left` of `max`, `limit` kept for the landing) lacks `need - (left - limit)`
 * uses for the trip; the points for them and XP_TRIP_MARGIN, never past full. Undefined: it covers the trip, or no
 * mended elytra could (a trip longer than a new one flies).
 */
export function tripNeed(e: { left: number; max: number; limit: number; mending: boolean; need: number; never: boolean }): XpNeed | undefined {
  if (!e.mending || e.never) return undefined;
  const short = e.need - (e.left - e.limit);
  if (short <= 0) return undefined;
  const room = Math.ceil((e.max - e.left) / USES_PER_XP);
  const points = Math.min(room, Math.ceil(short / USES_PER_XP) + XP_TRIP_MARGIN);
  if (Math.ceil(short / USES_PER_XP) > room) return undefined;
  return { points, piece: 'elytra', left: e.left, max: e.max, critical: true, why: 'trip' };
}

export interface XpChoice<S = unknown> {
  /** The offer to run (a passive one: nothing to run, the bot idles where it pays). */
  best?: XpPriced<S>;
  /** Every offer priced, the fastest first (refused ones last, with why). */
  ranked: (XpPriced<S> & { no?: string })[];
  /** Nothing to run: why, in words (`fishing pays 0.8 points a minute: not worth it`, `no source near`). */
  why?: string;
}

/**
 * The fastest offer worth its time for `need`. `trips`: the `mendTrips` setting (the risky offers). An idle need takes
 * nothing under XP_WORTH_PPM; a critical one any rate, and the last-resort offers too.
 */
export function chooseOffer<S>(need: Pick<XpNeed, 'points' | 'critical'>, offers: readonly XpOffer<S>[], o: { trips: boolean; minPpm?: number }): XpChoice<S> {
  const min = need.critical ? 0 : (o.minPpm ?? XP_WORTH_PPM);
  const ranked = offers.map((x): XpPriced<S> & { no?: string } => {
    const p = priceOffer(x, need.points);
    const no = x.refused ?? (x.risky && !o.trips ? 'mendTrips is off' : x.last && !need.critical ? 'only when the need is critical' : p.points <= 0 ? 'nothing to give' : p.rate < min || p.rate <= 0 ? `${ppmWords(p.rate)}: not worth the time` : undefined);
    return no ? { ...p, no } : p;
  });
  ranked.sort((a, b) => Number(a.no !== undefined) - Number(b.no !== undefined) || b.rate - a.rate || a.seconds - b.seconds);
  const best = ranked.find((x) => x.no === undefined);
  if (best) return { best, ranked };
  const named = ranked.filter((x) => x.no !== undefined).slice(0, 3).map((x) => `${x.what} (${x.no})`);
  return { ranked, why: named.length ? `no source worth it now: ${named.join(', ')}` : 'no source of experience known near' };
}

/** `2.3 points a minute`. */
export function ppmWords(ppm: number): string {
  return `${ppm >= 10 ? Math.round(ppm) : ppm.toFixed(1)} points a minute`;
}

/** `about 40 s`, `about 3 min`. */
export function secondsWords(s: number): string {
  if (!Number.isFinite(s)) return 'never';
  return s >= 90 ? `about ${Math.round(s / 60)} min` : `about ${Math.max(1, Math.round(s))} s`;
}

/** `14 min`, `40 s` (secondsWords without its `about`). */
function timeWords(s: number): string {
  return secondsWords(s).replace(/^about /, '');
}

export interface TripPlan<S = unknown> {
  /** `walk` it all; `part`: fly the part the elytra covers and walk the rest (Track FR5); `mend` first, then fly it whole. */
  take: 'walk' | 'mend' | 'part';
  walkS: number;
  flyS: number;
  /** mend then fly: the mend's seconds (the best offer for the shortfall) and the flight's. */
  mendS?: number;
  /** fly the part the elytra covers, walk the rest: its seconds and the blocks flown. */
  partS?: number;
  partBlocks?: number;
  offer?: XpPriced<S>;
  line: string;
}

/**
 * Track XP2 (decision 0110 points 19 to 22, its addendum): a trip of `distance` blocks the elytra does not cover, the
 * fastest of (a) flying the part it covers and walking the rest, (b) mending the shortfall at the best offer and flying
 * it whole, (c) walking it all. (a)'s price is `part` when the part was decided (the flight to the stop and the walk
 * after it), else an estimate from `cover`, the blocks the elytra flies now (0: no part worth a flight). The offer must
 * pay the whole need (a source that holds fewer points is no mend), and the mend is taken only when it saves
 * XP_TRIP_SAVE_S or more on the faster of the other two. Before Track XP2 the mend was weighed against the walk alone.
 */
export function tripPlan<S>(i: { distance: number; cover: number; need: XpNeed; best?: XpPriced<S> | undefined; walkS: (blocks: number) => number; flyS: (blocks: number) => number; part?: { blocks: number; seconds: number } | undefined }): TripPlan<S> {
  const walkS = i.walkS(i.distance);
  const flyS = i.flyS(i.distance);
  const partBlocks = i.part ? i.part.blocks : i.cover > 0 ? Math.min(i.distance, i.cover) : undefined;
  const partS = i.part ? i.part.seconds : partBlocks !== undefined ? i.flyS(partBlocks) + i.walkS(Math.max(0, i.distance - partBlocks)) : undefined;
  const parted = partS !== undefined && partBlocks !== undefined && partS < walkS;
  const otherS = parted ? partS : walkS;
  const other = parted ? `flying ${plural(Math.round(partBlocks), 'block')} and walking the rest (${secondsWords(partS)})` : `walking (${secondsWords(walkS)})`;
  const whole = i.best && i.best.points >= i.need.points ? i.best : undefined;
  const mendS = whole ? whole.seconds : undefined;
  const priced = { walkS, flyS, ...(mendS !== undefined ? { mendS } : {}), ...(partS !== undefined ? { partS } : {}), ...(partBlocks !== undefined ? { partBlocks } : {}) };
  if (whole && mendS !== undefined && mendS + flyS + XP_TRIP_SAVE_S <= otherS) {
    return { take: 'mend', ...priced, offer: whole, line: `mending the elytra first (${whole.points} points, ${whole.what}: ${secondsWords(mendS)}) and flying (${secondsWords(flyS)}) beats ${other}${parted ? ` and walking (${secondsWords(walkS)})` : ''}` };
  }
  const why = !i.best ? 'no source of experience near' : !whole ? `${i.best.what} holds ${i.best.points} of the ${i.need.points} points` : `mending (${secondsWords(mendS!)}) and flying (${secondsWords(flyS)}) is no quicker than ${other}`;
  if (parted) return { take: 'part', ...priced, ...(whole ? { offer: whole } : {}), line: `${other} beats walking (${secondsWords(walkS)}); not mending first: ${why}` };
  return { take: 'walk', ...priced, ...(whole ? { offer: whole } : {}), line: `walking: ${why}` };
}

/** What an offer does, in one word for the trip's line (`fishing`, `smelting`). */
function doing(o: Pick<XpOffer, 'kind' | 'what'>): string {
  return o.kind === 'fish' ? 'fishing' : o.kind === 'smelt' ? 'smelting' : o.kind === 'cook' ? 'cooking' : o.kind === 'mine' ? 'mining' : o.kind === 'furnace' ? "my furnace's output" : o.what;
}

/**
 * Track XP2: the one line of a trip that mends first, with the time said up front (a `mend` plan):
 * `mending the elytra first (about 6 min of fishing for 160 uses), then flying the 3000 blocks: about 8 min against
 * 14 min flying 733 and walking the rest` (or `against 20 min walking`).
 */
export function tripMendLine(p: TripPlan, distance: number): string {
  const o = p.offer;
  const mendS = p.mendS ?? 0;
  const uses = o ? Math.round(o.points * USES_PER_XP) : 0;
  const parted = p.partS !== undefined && p.partBlocks !== undefined && p.partS < p.walkS;
  const against = parted ? `${timeWords(p.partS!)} flying ${Math.round(p.partBlocks!)} and walking the rest` : `${timeWords(p.walkS)} walking`;
  return `mending the elytra first (${secondsWords(mendS)} of ${o ? doing(o) : 'mending'} for ${plural(uses, 'use')}), then flying the ${plural(Math.round(distance), 'block')}: ${secondsWords(mendS + p.flyS)} against ${against}`;
}
