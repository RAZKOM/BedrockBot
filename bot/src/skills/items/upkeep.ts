// Track K9 (decision 0121 addendum, docs/flight.md "Upkeep by time"): a worn or set-aside piece the running job
// relies on (the elytra for its trips, a pickaxe for its digs), kept up by whatever costs the job the least time. Pure:
// the piece, what the job still expects of it and the means at hand in, every option priced in seconds and the one to
// act on out. The I/O (the anvil, the material fetched, the line said) is the repair controller's (tasks/process/repair.ts
// RepairController.upkeep).
//
//   without   the job's own substitute: the trips the pieces to hand do not cover are walked, the digs the usable tools
//             do not cover are made with the tool the job makes (a stone pickaxe, crafted in its rounds)
//   spare     another piece to hand covers the use: the stock rule (decision 0108) or the digger's tool rule takes it
//             anyway, so it is priced inside `without`
//   renew     at an anvil within reach (never placed): the item's repair material (phantom membranes for an elytra,
//             netherite ingots, diamonds ... for a tool; a tool's only as many units as the job needs), carried, boxed
//             or at home in reach; the walk there and back, the fetch, the operation, and the renewal itself as a cost:
//             RENEWAL_S over the renewals the item has left after it (the last is never taken: anvil.ts checkOp; Track
//             K11: said once a job when it would have saved UPKEEP.askS). Track K11: an elytra is renewed only when a
//             trip before the next decision needs it (the penalty a renewal adds lasts: spent early it gains less)
//   combine   two pieces of one kind neither usable now (both set aside or worn: a tool only; an elytra combine spends an
//             elytra, the owner's call of decision 0121), the result keeping every enchantment of both
//   mend      by experience (decision 0110): the points needed over the points a minute of the sources at hand; at a
//             site with none, never
//   park      (a fetch round at home) what is carried for nothing into the home chests: the set-aside Mending pieces
//             nothing chose when nothing mends them where the job runs, and with no fireworks box the rockets beyond what
//             the trips need: a slot each for the job's blocks, so fewer fetch rounds; the mend chore takes the pieces
//             back at home (tasks/process/mend.ts)
//
// Levels are not time: an operation the levels do not cover, or the anvil refuses as too expensive, is refused, as `!repair`
// refuses it. The choice is the cheapest option that saves at least MIN_SAVE_S on `without`.
import { estimateRockets, flightSeconds } from '../fly/plan.ts';
import { tripCover, tripUses } from '../fly/wear.ts';
import { elytraWornLimit, rocketNeed } from '../fly/kit.ts';
import { breakTicks, canHarvest } from '../dig/breakTime.ts';
import { blockMining, toolOf } from '../../data/mining.ts';
import { maxDurability, mendReserve } from '../survival/tools.ts';
import { USES_PER_XP } from '../survival/mend.ts';
import { checkOp, chooseBase, materialOp, renewalsLeft, unitsNeeded, UNIT_SHARE, type AnvilOp, type AnvilPiece, type Ench } from './anvil.ts';
import { plural } from '../../core/style.ts';

/**
 * The one time model of the upkeep decision. Each value with where it was measured.
 */
export const UPKEEP = Object.freeze({
  /**
   * A build's trip walked, blocks a second over the straight line between its ends. A live map art (2026-12-04): five
   * trips of 215 to 221 blocks walked in 41 to 72 s (mean 56 s: 3.84 a second); decision 0167 addendum 3 measured trips of
   * 210 to 280 blocks at about 75 s. The faster figure, so a flight's gain is never overstated.
   */
  walkBps: 3.8,
  /**
   * A trip flown takes fly/plan.ts flightSeconds (1.35 blocks a tick and 8 s) and this much on top (the kit put on, the
   * takeoff, the walk off the landing). Live (2026-12-04): 272 blocks in 26 to 27 s, flightSeconds 18; bds-fly
   * (decision 0108): 400 blocks in 24 to 34 s, flightSeconds 23.
   */
  flyExtraS: 8,
  /** The anvil operation with the elytra taken off and put on again. Live (2026-12-04): 3.6 s after the fetch; e2e repair on bds-craft: 3 to 5 s. */
  anvilOpS: 4,
  /** The repair material made loose: out of a carried box (a box set down, opened, broken, picked up: decision 0108's box swap, about 5 s more than a loose one) and out of the home chests (live 2026-12-04: 4 membranes out of a box in a barrel, 8.7 s). */
  fetchBoxS: 6,
  fetchHomeS: 9,
  /**
   * Experience points a minute (a point mends USES_PER_XP uses). A build's site: none (it smelts nothing for it). The
   * mend chore (decision 0110 point 10): at most 32 items an hour, about 45 uses an hour: 0.375 points a minute. `!mend`
   * smelting raw iron on one furnace: about 500 uses an hour, 4.2 points a minute.
   */
  mendChorePpm: 0.375,
  mendFurnacePpm: 4.2,
  /** A stone pickaxe made in a fetch round: 13 to 21 s for 2 (docs/build.md, the castle's rounds): 8.5 s each, spread over its 131 uses. */
  craftPickS: 8.5,
  /**
   * A renewal's price: this over the renewals the item has left after it (the prior-work penalty grows: an elytra
   * without Mending has about five). 5 left after it: 60 s; 1 left: 300 s; the last: never. The margin that keeps a few.
   */
  renewalS: 300,
  /** The least an option must save on going without before the bot acts on it (a tie or a near one changes nothing). */
  minSaveS: 30,
  /** No anvil in reach: the owner is told once a job when a renewal there would save this much or more. */
  askS: 180,
  /**
   * Track K10: an upkeep stop (the walk to the anvil and back, the fetch, the operation) held the job longer than priced is
   * given up past twice its price and this: a slow walk or a fetch that wanders never holds a build for minutes.
   */
  overrunS: 30,
  /**
   * Pieces put into the home chests in a fetch round, at home (one chest visit for all of them: the walk to the chest the
   * park opens first and the move). Decision 0167's park of worn tools in a round; the build e2e: see docs/flight.md
   * "Upkeep by time".
   */
  parkS: 9,
  /** The blocks a slot carries: a stack of most build blocks. */
  slotBlocks: 64,
});

export const walkSeconds = (blocks: number): number => Math.max(0, blocks) / UPKEEP.walkBps;
export const flySeconds = (blocks: number): number => flightSeconds(Math.max(0, blocks)) + UPKEEP.flyExtraS;
/** Seconds the digger takes to break `block` with `tool` (null: the hand): the break table, tier only (the digger applies no Efficiency: skills/dig/breakTime.ts MODIFIERS). */
export const digSeconds = (block: string, tool: string | null): number => (breakTicks(block, tool) ?? Infinity) / 20;
/** The share of a tool's digs that cost it a use (the game's Unbreaking rule for tools, 1 / (level + 1); unmeasured here). */
export const toolShare = (unbreaking: number): number => 1 / (Math.max(0, Math.floor(unbreaking)) + 1);

export type UpkeepKind = 'without' | 'renew' | 'combine' | 'mend';

export interface UpkeepOption {
  kind: UpkeepKind;
  /** Seconds the job takes with it (the piece's part of it), Infinity: never. */
  seconds: number;
  /** renew / combine: the anvil operation (the target as planned). */
  op?: AnvilOp;
  /** combine: the slots of the two pieces; renew: the target's slot. */
  slot?: number;
  with?: number;
  /** renew: where the material comes from. */
  fetch?: 'loose' | 'box' | 'home';
  /** Track K10 (renew / combine): the seconds of the stop itself (the walk to the anvil and back, the fetch, the operation). */
  stopS?: number;
  /** Why it is not taken (no anvil, the levels, too expensive, the last renewal, no material, no experience source). */
  refused?: string;
  /** In words (`4 phantom membranes (4 levels)`). */
  what: string;
  /** renew the elytra: the renewals expected after this one on the job (renewSeries), and why they stop short. */
  later?: Later;
}

/** The renewals a job's trips need after the one now: their membranes and levels, and why the trips after them walk. */
export interface Later {
  renewals: number;
  units: number;
  levels: number[];
  /** The trips no renewal covers, and why (no membranes left, the levels, the last renewal kept, too expensive). */
  walked: number;
  short?: string | undefined;
}

export interface UpkeepDecision {
  /** The option acted on (`without`: nothing changes). */
  best: UpkeepOption;
  without: UpkeepOption;
  options: UpkeepOption[];
  /** Seconds the best saves on going without. */
  save: number;
  /** No anvil in reach and a renewal there would save at least UPKEEP.askS: the option it would be (said once a job). */
  ask?: UpkeepOption & { save: number };
  /**
   * Track K11: the renewal now would be the piece's last (kept: never spent by the upkeep) and would save at least
   * UPKEEP.askS, priced with UPKEEP.renewalS for it: said once a job (keepLine), so the owner can spend it.
   */
  keep?: UpkeepOption & { save: number };
}

const minutes = (s: number): string => (!Number.isFinite(s) ? 'never' : s >= 90 ? `about ${Math.round(s / 60)} min` : `about ${Math.max(1, Math.round(s))} s`);
const word = (n: string): string => n.replace(/^minecraft:/, '').replace(/_/g, ' ');

function choose(without: UpkeepOption, options: UpkeepOption[], noAnvil?: UpkeepOption): UpkeepDecision {
  let best = without;
  // the quickest; within a second of it, the one that spends the fewest units of material (a netherite ingot is dear)
  for (const o of options) if (!o.refused && (o.seconds < best.seconds - 1 || (o.seconds < best.seconds + 1 && best !== without && (o.op?.units ?? 0) < (best.op?.units ?? 0)))) best = o;
  if (best !== without && without.seconds - best.seconds < UPKEEP.minSaveS) best = without;
  const out: UpkeepDecision = { best, without, options, save: Math.max(0, without.seconds - best.seconds) };
  if (noAnvil && !noAnvil.refused && without.seconds - noAnvil.seconds >= UPKEEP.askS) out.ask = { ...noAnvil, save: without.seconds - noAnvil.seconds };
  return out;
}

/** The time a renewal costs beyond its walk and operation: RENEWAL_S over the renewals left after it (Infinity: the last). */
export function renewalPrice(op: AnvilOp): number {
  const left = renewalsLeft(op.result.repairCost);
  return left > 0 ? UPKEEP.renewalS / left : Infinity;
}

/** Material to hand, in units: loose, in the carried boxes, in the chests at home (only those in reach count). */
export interface Means {
  loose: number;
  boxes: number;
  home: number;
}
const meansTotal = (m: Means): number => m.loose + m.boxes + m.home;
/** Seconds to make `units` loose: the loose first, then a box, then the home chests. */
function fetchOf(m: Means, units: number): { seconds: number; from: 'loose' | 'box' | 'home' } {
  if (units <= m.loose) return { seconds: 0, from: 'loose' };
  if (units <= m.loose + m.boxes) return { seconds: UPKEEP.fetchBoxS, from: 'box' };
  return { seconds: (m.boxes > 0 ? UPKEEP.fetchBoxS : 0) + UPKEEP.fetchHomeS, from: 'home' };
}
/** The walk to the anvil and back and the operation. */
const visitS = (distance: number): number => (2 * Math.max(0, distance)) / UPKEEP.walkBps + UPKEEP.anvilOpS;

/**
 * The chore's question for a Mending piece with no job to price (decision 0121 point 5 widened): is the anvil (the walk,
 * the fetch, the operation and the renewal's price) quicker than mending the same uses by experience at `ppm` points a
 * minute, by at least MIN_SAVE_S? `why` in words for the chore's reason.
 */
export function mendOrRenew(op: AnvilOp, distance: number, means: Means, ppm: number): { renew: boolean; renewS: number; mendS: number; why: string } {
  const renewS = visitS(distance) + fetchOf(means, op.units ?? 0).seconds + renewalPrice(op);
  const points = Math.ceil(Math.max(0, op.gain) / USES_PER_XP);
  const mendS = ppm > 0 ? (points / ppm) * 60 : Infinity;
  return { renew: renewS + UPKEEP.minSaveS <= mendS, renewS, mendS, why: `the anvil ${minutes(renewS)} with the renewal's price, mending ${points} points ${Number.isFinite(mendS) ? minutes(mendS) : 'never here'}` };
}

// ---- the elytra ------------------------------------------------------------------------------------------------------

/** An elytra as the decision sees it. */
export interface ElytraHand {
  left: number;
  mending: boolean;
  unbreaking: number;
}

export interface ElytraUpkeepInput {
  /** The elytra at hand, as the anvil sees it (its prior-work tag and enchantments). */
  piece: AnvilPiece;
  /** The other elytras the stock rule could put on for a trip (loose, in a carried box). */
  spares: readonly ElytraHand[];
  /** The trips the job still expects of it, `blocks` each (a fetch round: home and back). */
  trips: number;
  blocks: number;
  toolWearLimit: number;
  /** The anvil within reach (blocks from the bot), undefined: none. */
  anvil?: { distance: number } | undefined;
  levels: number | undefined;
  membranes: Means;
  /** Experience points a minute the sources at hand pay (0: none). */
  mendPpm: number;
  /**
   * Decision 0121 addendum 6: why the elytra goes to no anvil whatever the time it saves (a Mending elytra kept up by
   * Mending, or not yet worn: tasks/process/repair.ts mendingLastResort): the renewal is refused and nothing asks for an
   * anvil or for its last renewal.
   */
  noRenew?: string | undefined;
}

const handOf = (p: AnvilPiece): ElytraHand => ({ left: p.left, mending: p.enchants.some((e) => e.id === 26), unbreaking: p.enchants.find((e) => e.id === 17)?.lvl ?? 0 });

/**
 * Uses a trip of `blocks` flown spends: the takeoff's own need for it (wear.ts tripUses: the flight's seconds with its
 * slack and a go-around, WEAR.perSecond at the level's share, and its margin). A live build's trips of 210 to 270 blocks
 * spent 12 to 13 uses each with Unbreaking III (a renewed elytra worn again after about 30 of them); tripUses gives 12
 * for 240. The flight's seconds alone gave 8, which counted half as many renewals as a long build needs.
 */
export const tripWear = (blocks: number, unbreaking: number): number => tripUses(blocks, {}, unbreaking);

/**
 * The trips flown and walked with these elytras: each trip the first that covers it (the takeoff's question: wear.ts
 * tripCover against its worn limit), the one at hand first, then the spare that flies furthest (the stock rule).
 */
export function tripsWith(pieces: readonly ElytraHand[], trips: number, blocks: number, toolWearLimit: number): { flown: number; walked: number; seconds: number } {
  const left = pieces.map((p) => ({ ...p }));
  let flown = 0;
  for (let t = 0; t < trips; t++) {
    const p = left.find((x) => tripCover(x.left, elytraWornLimit(toolWearLimit, { elytraMending: x.mending }), blocks, {}, x.unbreaking).ok);
    if (!p) break;
    p.left -= tripWear(blocks, p.unbreaking);
    flown++;
  }
  const walked = Math.max(0, trips - flown);
  return { flown, walked, seconds: flown * flySeconds(blocks) + walked * walkSeconds(blocks) };
}

/** `means` less `units` taken: the loose first, then the carried boxes, then the home chests. */
function takeUnits(m: Means, units: number): Means {
  const loose = Math.min(m.loose, units);
  const boxes = Math.min(m.boxes, units - loose);
  return { loose: m.loose - loose, boxes: m.boxes - boxes, home: Math.max(0, m.home - (units - loose - boxes)) };
}

/**
 * The trips after a renewal of the elytra now, and the renewals after it (a live build's renewed elytra was worn again
 * after about 30 trips of 210 to 270 blocks, so a long build renews more than once). The trips are the one back now,
 * then home and out again each round; before a trip out from home, when the elytras to hand no longer cover the way out
 * and home, the elytra is renewed again while the membranes to hand last (loose, boxed, the home chests in reach), the
 * levels left pay it (no experience counted on the way) and it is not the last renewal; each priced as the first (the
 * walk to the anvil, the membranes made loose, the operation, the renewal by the renewals left after it), the prior-work
 * penalty rising each time (4 membranes: 4, 5, 7, 11, 19 levels). The trips nothing covers are walked.
 */
export function renewSeries(i: ElytraUpkeepInput, first: AnvilOp, distance: number): { seconds: number; flown: number; walked: number; later: Later } {
  const cur = { ...handOf(i.piece), left: first.result.left };
  const pieces = [cur, ...[...i.spares].sort((a, b) => b.left - a.left).map((p) => ({ ...p }))];
  let tag = first.result.repairCost;
  let means = takeUnits(i.membranes, first.units ?? 0);
  let levels = i.levels === undefined ? undefined : i.levels - first.cost;
  const later: Later = { renewals: 0, units: 0, levels: [], walked: 0 };
  let extra = 0;
  let flown = 0;
  const covers = (p: ElytraHand): boolean => tripCover(p.left, elytraWornLimit(i.toolWearLimit, { elytraMending: p.mending }), i.blocks, {}, p.unbreaking).ok;
  for (let t = 0; t < i.trips; t++) {
    const pair = Math.min(2, i.trips - t);
    if (t % 2 === 0 && tripsWith(pieces, pair, i.blocks, i.toolWearLimit).flown < pair) {
      const op = meansTotal(means) > 0 ? materialOp({ ...i.piece, left: cur.left, repairCost: tag }, 'phantom_membrane', meansTotal(means)) : undefined;
      const no = op ? checkOp(op, levels) : undefined;
      if (op && !no) {
        extra += visitS(distance) + fetchOf(means, op.units ?? 0).seconds + renewalPrice(op);
        cur.left = op.result.left;
        tag = op.result.repairCost;
        means = takeUnits(means, op.units ?? 0);
        if (levels !== undefined) levels -= op.cost;
        later.renewals++;
        later.units += op.units ?? 0;
        later.levels.push(op.cost);
      } else later.short ??= !op ? 'no phantom membranes left' : no?.kind === 'last' ? 'the last renewal kept' : no?.kind === 'expensive' ? 'too expensive' : no?.kind === 'nothing' ? 'nothing to gain' : 'not enough levels';
    }
    const p = pieces.find(covers);
    if (p) {
      p.left -= tripWear(i.blocks, p.unbreaking);
      flown++;
    }
  }
  later.walked = i.trips - flown;
  if (!later.walked) delete later.short;
  return { seconds: extra + flown * flySeconds(i.blocks) + later.walked * walkSeconds(i.blocks), flown, walked: later.walked, later };
}

/**
 * `2 more renewals expected (8 membranes; 5, 7 levels), then 12 trips walked (no phantom membranes left: get more)`: short,
 * so the done line stays within a chat reply (256 characters). Track K10: the membranes running short says what to do.
 */
export function laterWords(l: Later | undefined): string {
  if (!l) return '';
  const more = l.renewals > 0 ? `${plural(l.renewals, 'more renewal')} expected (${plural(l.units, 'membrane')}; ${l.levels.join(', ')} levels)` : '';
  const walk = l.walked > 0 && l.short ? `then ${plural(l.walked, 'trip')} walked (${l.short}${l.short === 'no phantom membranes left' ? ': get more' : ''})` : '';
  return [more, walk].filter((x) => x).join(', ');
}

/** The upkeep of the elytra over the trips the job still expects (see the file comment). */
export function decideElytra(i: ElytraUpkeepInput): UpkeepDecision {
  const at = handOf(i.piece);
  const spares = [...i.spares].sort((a, b) => b.left - a.left);
  const base = tripsWith([at, ...spares], i.trips, i.blocks, i.toolWearLimit);
  const without: UpkeepOption = { kind: 'without', seconds: base.seconds, what: base.walked > 0 ? `${plural(base.walked, 'trip')} walked` : 'every trip flown' };
  const options: UpkeepOption[] = [];
  let noAnvil: UpkeepOption | undefined;
  // renew with membranes: as many as the damage needs (a renewal costs its tag whatever it gains)
  const have = meansTotal(i.membranes);
  const op = have > 0 ? materialOp(i.piece, 'phantom_membrane', have) : undefined;
  let keep: UpkeepDecision['keep'];
  if (op) {
    const f = fetchOf(i.membranes, op.units ?? 0);
    const after = renewSeries(i, op, i.anvil?.distance ?? 0);
    const what = `${plural(op.units ?? 0, 'phantom membrane')} (${plural(op.cost, 'level')})`;
    const refusal = checkOp(op, i.levels);
    // Track K11: a renewal is spent when a trip before the next decision needs it, not before: the elytras to hand
    // covering the trip back now and the next one home, the next round decides again (a live Mending elytra renewed at
    // 235/432 gained 197 uses for a renewal that, spent at 51, gains 381; the penalty went 15 -> 31, one renewal left)
    const soon = Math.min(2, i.trips);
    const notYet = soon > 0 && tripsWith([at, ...spares], soon, i.blocks, i.toolWearLimit).flown >= soon ? `the elytra covers the next ${plural(soon, 'trip')}: renewed when a trip needs it` : undefined;
    const rest = f.seconds + renewalPrice(op) + after.seconds;
    const opt: UpkeepOption = { kind: 'renew', seconds: (i.anvil ? visitS(i.anvil.distance) : 0) + rest, op, fetch: f.from, stopS: visitS(i.anvil?.distance ?? 0) + f.seconds, what, later: after.later, ...(i.noRenew ? { refused: i.noRenew } : refusal ? { refused: refusal.why } : notYet ? { refused: notYet } : {}) };
    if (!i.anvil) {
      if (!i.noRenew) noAnvil = { ...opt, seconds: visitS(0) + rest };
      opt.refused ??= 'no anvil within reach (I never place one)';
    }
    // Track K11: the last renewal is never spent by the upkeep, and when it would have saved the job UPKEEP.askS or more
    // that is said (once a job): the owner decides (`!repair <piece> last`), not the upkeep
    if (refusal?.kind === 'last' && !notYet && i.anvil && !i.noRenew) {
      const s = without.seconds - (visitS(i.anvil.distance) + f.seconds + UPKEEP.renewalS + after.seconds);
      if (s >= UPKEEP.askS) keep = { ...opt, save: s };
    }
    options.push(opt);
  } else options.push({ kind: 'renew', seconds: Infinity, what: 'phantom membranes', refused: 'no phantom membranes to hand' });
  // mend by experience: to full, at the points a minute the sources at hand pay
  if (at.mending && at.left < i.piece.max) {
    const points = Math.ceil((i.piece.max - at.left) / USES_PER_XP);
    const after = tripsWith([{ ...at, left: i.piece.max }, ...spares], i.trips, i.blocks, i.toolWearLimit);
    options.push(i.mendPpm > 0 ? { kind: 'mend', seconds: (points / i.mendPpm) * 60 + after.seconds, what: `${points} experience points` } : { kind: 'mend', seconds: Infinity, what: `${points} experience points`, refused: 'no source of experience here' });
  }
  const out = choose(without, options, noAnvil);
  if (keep && out.best === without) out.keep = keep;
  return out;
}

// ---- a tool for digs --------------------------------------------------------------------------------------------------

/** A carried tool as the decision sees it. */
export interface ToolHand extends AnvilPiece {
  slot: number;
}

export interface DigUpkeepInput {
  /** The block the job digs (the scaffold kind), and how many it still expects to dig. */
  block: string;
  digs: number;
  /** Every carried tool with durability that harvests `block` (any tier, usable or not). */
  tools: readonly ToolHand[];
  toolWearLimit: number;
  mendAt: number;
  /** The tool the job makes when it has none left (the build's stone pickaxe), undefined: the hand. */
  fallback?: string | undefined;
  anvil?: { distance: number } | undefined;
  levels: number | undefined;
  /** The repair material of a tool name to hand (undefined: none known). */
  material(name: string): { name: string; means: Means } | undefined;
  mendPpm: number;
}

/** The uses a piece may still spend for the job (down to its hard limit, a Mending one to its mending reserve), over its share. */
export function digsLeft(p: Pick<AnvilPiece, 'name' | 'left' | 'enchants'>, toolWearLimit: number, mendAt: number): number {
  const mending = p.enchants.some((e) => e.id === 26);
  const limit = mending ? Math.max(toolWearLimit, mendReserve(p.name, mendAt)) : toolWearLimit;
  return Math.max(0, p.left - limit) / toolShare(p.enchants.find((e) => e.id === 17)?.lvl ?? 0);
}

/** A tool the digger may use now (the worn-tool rule: over the hard limit, a Mending one over its reserve). */
export const usableTool = (p: Pick<AnvilPiece, 'name' | 'left' | 'enchants'>, toolWearLimit: number, mendAt: number): boolean => digsLeft(p, toolWearLimit, mendAt) > 0;

/** Seconds the digs take: the fastest usable tool first, each until its uses run out, the rest with the fallback (made as it goes) or the hand. */
export function digsWith(block: string, digs: number, tools: readonly Pick<AnvilPiece, 'name' | 'left' | 'enchants'>[], toolWearLimit: number, mendAt: number, fallback?: string): number {
  const usable = tools
    .map((t) => ({ s: digSeconds(block, t.name), n: digsLeft(t, toolWearLimit, mendAt) }))
    .filter((t) => t.n > 0 && Number.isFinite(t.s))
    .sort((a, b) => a.s - b.s);
  let left = Math.max(0, digs);
  let secs = 0;
  for (const t of usable) {
    const n = Math.min(left, Math.floor(t.n));
    secs += n * t.s;
    left -= n;
    if (left <= 0) return secs;
  }
  if (fallback) {
    const s = digSeconds(block, fallback);
    const max = maxDurability(fallback) ?? 1;
    const hand = digSeconds(block, null);
    if (s < hand) return secs + left * (s + UPKEEP.craftPickS / Math.max(1, max - toolWearLimit));
  }
  return secs + left * digSeconds(block, null);
}

/** Enchantments that cannot sit together on one item (the game drops one of a pair: a combine would lose it). */
const EXCLUSIVE: readonly (readonly number[])[] = [
  [0, 1, 3, 4], // the protections
  [9, 10, 11], // sharpness, smite, bane of arthropods
  [16, 18], // silk touch, fortune
  [7, 25], // depth strider, frost walker
  [22, 26], // infinity, mending
  [30, 31], // riptide, loyalty
  [30, 32], // riptide, channeling
  [33, 34], // multishot, piercing
];
/** The combine's result keeps every enchantment of both pieces (none of a pair that cannot sit together). */
export function keepsAll(a: readonly Ench[], b: readonly Ench[], result: readonly Ench[]): boolean {
  const ids = new Set([...a, ...b].map((e) => e.id));
  for (const g of EXCLUSIVE) if (g.filter((id) => ids.has(id)).length > 1) return false;
  return [...a, ...b].every((e) => result.some((r) => r.id === e.id && r.lvl >= e.lvl));
}

/** The upkeep of the digging tools over the digs the job still expects (see the file comment). */
export function decideDigs(i: DigUpkeepInput): UpkeepDecision {
  const m = blockMining(i.block);
  const tools = i.tools.filter((t) => !m || canHarvest(m, toolOf(t.name)));
  const twl = i.toolWearLimit;
  const usable = tools.filter((t) => usableTool(t, twl, i.mendAt));
  const aside = tools.filter((t) => !usableTool(t, twl, i.mendAt));
  const fallbackOf = i.fallback;
  const base = digsWith(i.block, i.digs, usable, twl, i.mendAt, fallbackOf);
  const without: UpkeepOption = { kind: 'without', seconds: base, what: `the digs with ${usable.length ? [...new Set(usable.map((t) => word(t.name)))].join(', ') : fallbackOf ? `a ${word(fallbackOf)}` : 'the hand'}` };
  const options: UpkeepOption[] = [];
  let noAnvil: UpkeepOption | undefined;
  const visit = (distance: number | undefined): number => (distance === undefined ? 0 : visitS(distance));
  const note = (o: UpkeepOption, rest: number): void => {
    if (i.anvil) return;
    const alt = { ...o, seconds: visitS(0) + rest };
    if (!o.refused && (!noAnvil || alt.seconds < noAnvil.seconds)) noAnvil = alt;
    o.refused ??= 'no anvil within reach (I never place one)';
  };
  // renew a set-aside or worn piece with its material: only the units the job's digs need (a netherite ingot is dear)
  for (const t of aside) {
    const mat = i.material(t.name);
    if (!mat || meansTotal(mat.means) <= 0) continue;
    const share = toolShare(t.enchants.find((e) => e.id === 17)?.lvl ?? 0);
    const mending = t.enchants.some((e) => e.id === 26);
    const limit = mending ? Math.max(twl, mendReserve(t.name, i.mendAt)) : twl;
    const unit = Math.floor(t.max * UNIT_SHARE);
    const wanted = Math.ceil((limit + i.digs * share - t.left) / Math.max(1, unit));
    const units = Math.max(1, Math.min(meansTotal(mat.means), unitsNeeded(t), wanted));
    const op = materialOp(t, mat.name, units);
    if (!op) continue;
    const f = fetchOf(mat.means, units);
    const refusal = checkOp(op, i.levels);
    const rest = f.seconds + renewalPrice(op) + digsWith(i.block, i.digs, [...usable, { ...t, left: op.result.left }], twl, i.mendAt, fallbackOf);
    const o: UpkeepOption = { kind: 'renew', seconds: visit(i.anvil?.distance) + rest, op, slot: t.slot, fetch: f.from, stopS: visitS(i.anvil?.distance ?? 0) + f.seconds, what: `the ${word(t.name)} at ${t.left}/${t.max} with ${plural(units, word(mat.name))} (${plural(op.cost, 'level')})`, ...(refusal ? { refused: refusal.why } : {}) };
    note(o, rest);
    options.push(o);
  }
  // combine two set-aside or worn pieces of one kind whose result keeps every enchantment
  for (let a = 0; a < aside.length; a++) {
    for (let b = a + 1; b < aside.length; b++) {
      const x = aside[a]!;
      const y = aside[b]!;
      if (x.name !== y.name) continue;
      const c = chooseBase(x, y);
      if (!keepsAll(x.enchants, y.enchants, c.op.result.enchants)) continue;
      const base = c.base === 'a' ? x : y;
      const other = c.base === 'a' ? y : x;
      const refusal = checkOp(c.op, i.levels);
      const rest = renewalPrice(c.op) + digsWith(i.block, i.digs, [...usable, { ...base, left: c.op.result.left, enchants: c.op.result.enchants }], twl, i.mendAt, fallbackOf);
      const o: UpkeepOption = { kind: 'combine', seconds: visit(i.anvil?.distance) + rest, op: c.op, slot: base.slot, with: other.slot, stopS: visitS(i.anvil?.distance ?? 0), what: `two ${word(x.name)}s set aside (${x.left} + ${y.left} -> ${c.op.result.left}/${x.max}, ${plural(c.op.cost, 'level')})`, ...(refusal ? { refused: refusal.why } : {}) };
      note(o, rest);
      options.push(o);
    }
  }
  // mend the set-aside Mending piece that gives the most digs, at the points a minute the sources pay
  const mendable = aside.filter((t) => t.enchants.some((e) => e.id === 26) && t.left < t.max).sort((p, q) => q.left - p.left)[0];
  if (mendable) {
    const points = Math.ceil((mendable.max - mendable.left) / USES_PER_XP);
    const rest = digsWith(i.block, i.digs, [...usable, { ...mendable, left: mendable.max }], twl, i.mendAt, fallbackOf);
    options.push(i.mendPpm > 0 ? { kind: 'mend', seconds: (points / i.mendPpm) * 60 + rest, slot: mendable.slot, what: `${points} experience points` } : { kind: 'mend', seconds: Infinity, slot: mendable.slot, what: `${points} experience points`, refused: 'no source of experience here' });
  }
  return choose(without, options, noAnvil);
}

// ---- carry or park ----------------------------------------------------------------------------------------------------

/** A slot a round could put into the home chests: a set-aside Mending piece, or a stack of rockets beyond the keep. */
export interface ParkItem {
  slot: number;
  name: string;
  count: number;
  why: 'mending' | 'rockets';
}

export interface ParkInput {
  /** The slots that could go: set-aside pieces (not usable now, with Mending, not the elytra) and surplus rocket stacks. */
  items: readonly ParkItem[];
  /** The blocks the job still needs beyond what it carries, and what it carries for them now (about what a round brings). */
  need: number;
  carried: number;
  /** Seconds a round's trips take (home and back, as they go now: flown or walked). */
  roundS: number;
  /** Experience points a minute where the job runs (more than 0: the set-aside pieces are mended there and carried). */
  mendPpm: number;
}

export interface ParkDecision {
  /** The slots to put into the home chests (empty: carried). */
  park: ParkItem[];
  /** The fetch rounds the slots save, and the seconds net of the park itself. */
  rounds: number;
  save: number;
  why: string;
}

/**
 * Carry or park (a fetch round at home): every slot carried for nothing (a set-aside piece where nothing mends it, rockets
 * beyond what the trips need) is a slot a round could fill with the job's blocks. The rounds the slots save (the blocks
 * still needed over what a round brings, with and without the slots, each round its trips) against one park; parked when
 * that saves at least MIN_SAVE_S. All or none: the park is one chest visit.
 */
export function decidePark(i: ParkInput): ParkDecision {
  const items = i.mendPpm > 0 ? i.items.filter((x) => x.why !== 'mending') : [...i.items];
  const n = items.length;
  if (!n) return { park: [], rounds: 0, save: 0, why: i.items.length ? 'mended where the job runs' : 'nothing carried for nothing' };
  if (i.need <= 0 || i.carried <= 0) return { park: [], rounds: 0, save: 0, why: 'no fetch round left' };
  const rounds = i.need / i.carried - i.need / (i.carried + n * UPKEEP.slotBlocks);
  const save = rounds * i.roundS - UPKEEP.parkS;
  const why = `${plural(n, 'slot')}: ${rounds.toFixed(1)} fewer rounds of ${Math.round(i.roundS)} s for ${i.need} blocks (${i.carried} a round), the park ${UPKEEP.parkS} s: saves ${Math.round(save)} s`;
  return save >= UPKEEP.minSaveS ? { park: items, rounds, save, why } : { park: [], rounds, save, why };
}

/**
 * The rockets a job keeps carried with no fireworks box: `fireworksKeep`, or the trips it still expects times what one
 * burns (the energy model, plan.ts estimateRockets, the climb as commands-fly counts it) and what one flight wants at hand
 * on top (kit.ts rocketNeed), whichever is more. 0 (`fireworksKeep` 0, the stock rule off): every rocket is kept.
 */
export function rocketsKeep(fireworksKeep: number, trips: number, blocks: number, maxClimb: number): number {
  if (fireworksKeep <= 0) return Infinity;
  const one = trips > 0 && blocks > 0 ? estimateRockets(blocks, Math.min(maxClimb, blocks / 10 + 12)) : 0;
  return Math.max(fireworksKeep, trips * one + (one > 0 ? rocketNeed(one) : 0));
}

/**
 * Of the loose rocket stacks, how many each keeps for `keep`: the hotbar's first (a flight fires from there), then by slot;
 * the rest of a stack is surplus, and a stack that keeps none can go whole.
 */
export function rocketHold(stacks: readonly { slot: number; count: number }[], keep: number): Map<number, number> {
  const out = new Map<number, number>();
  let left = keep;
  for (const s of [...stacks].sort((a, b) => Number(a.slot >= 9) - Number(b.slot >= 9) || a.slot - b.slot)) {
    const k = Math.max(0, Math.min(s.count, left));
    out.set(s.slot, k);
    left -= k;
  }
  return out;
}

/** `2 netherite pickaxes and a diamond sword`. */
export function piecesWords(names: readonly string[]): string {
  const by = new Map<string, number>();
  for (const x of names) by.set(x, (by.get(x) ?? 0) + 1);
  const parts = [...by].map(([k, c]) => (c === 1 ? `a ${word(k)}` : `${c} ${word(k)}${k.endsWith('s') ? '' : 's'}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}` : (parts[0] ?? 'nothing');
}

/**
 * `upkeep: put 3 netherite pickaxes set aside for mending (nothing mends them here; the mend chore takes them back) and
 * 384 rockets over the 64 kept (no fireworks box) into the home chests: 9 more slots, about 2.5 fewer fetch rounds,
 * about 4 min less`. `names`: the set-aside pieces parked (over 40 characters of names: `5 items`); `rockets`: the
 * rockets parked and those kept. Within a chat reply (256 characters).
 */
export function parkLine(names: readonly string[], rockets: { n: number; keep: number } | undefined, d: ParkDecision): string {
  const them = names.length === 1 ? 'it' : 'them';
  const w = piecesWords(names);
  const parts = [
    ...(names.length ? [`${w.length > 40 ? plural(names.length, 'item') : w} set aside for mending (nothing mends ${them} here; the mend chore takes ${them} back)`] : []),
    ...(rockets && rockets.n > 0 ? [`${plural(rockets.n, 'rocket')} over the ${rockets.keep} kept (no fireworks box)`] : []),
  ];
  return `upkeep: put ${parts.join(' and ')} into the home chests: ${plural(d.park.length, 'more slot')}, about ${d.rounds.toFixed(1)} fewer fetch rounds, ${minutes(d.save)} less`;
}

// ---- the lines ---------------------------------------------------------------------------------------------------------

/**
 * The line said after the anvil did what the decision chose: `upkeep: renewed the elytra with 4 phantom membranes (4
 * levels): the 25 trips left on this build fly in about 20 min less than walking`.
 */
export function doneLine(kind: 'elytra' | 'digs', d: UpkeepDecision, o: { trips?: number; digs?: number; block?: string; job: string; paid?: number }): string {
  const b = d.best;
  // the levels the server took in place of the planned ones
  const what = o.paid !== undefined ? b.what.replace(/(?<=[(, ])\d+ levels?\)$/, `${plural(o.paid, 'level')})`) : b.what;
  const after = laterWords(b.later);
  if (kind === 'elytra') return `upkeep: renewed the elytra with ${what}: the ${plural(o.trips ?? 0, 'trip')} left on ${o.job} fly in ${minutes(d.save)} less than walking${after ? `; ${after}` : ''}`;
  const how = b.kind === 'combine' ? `combined ${what}` : `renewed ${what}`;
  return `upkeep: ${how}: the ${o.digs ?? 0} ${word(o.block ?? 'blocks')} left to dig on ${o.job} go in ${minutes(d.save)} less than ${d.without.what}`;
}

/** No anvil in reach: `an anvil within 24 blocks of home would let me renew the elytra (4 phantom membranes, 4 levels) and save about 20 min on this build`. */
export function askLine(kind: 'elytra' | 'digs', a: UpkeepOption & { save: number }, o: { radius: number; job: string }): string {
  const what = kind === 'elytra' ? `renew the elytra (${a.what.replace(/ \((\d+ levels?)\)$/, ', $1')})` : a.kind === 'combine' ? `combine ${a.what}` : `renew ${a.what}`;
  return `an anvil within ${o.radius} blocks of home would let me ${what} and save ${minutes(a.save)} on ${o.job}`;
}

/**
 * Track K11: the last renewal kept, said once a job: `the elytra has 1 renewal left (prior-work penalty 31) and I keep it:
 * spent now it would save about 6 min on this build; !repair elytra last spends it, or !mend elytra mends it`. Within a
 * chat reply (256 characters).
 */
export function keepLine(k: UpkeepOption & { save: number }, o: { job: string }): string {
  const op = k.op!;
  const item = op.target.name.replace(/^minecraft:/, '');
  const mending = op.target.enchants.some((e) => e.id === 26);
  return `the ${word(item)} has 1 renewal left (prior-work penalty ${op.target.repairCost}) and I keep it: spent now it would save ${minutes(k.save)} on ${o.job}; !repair ${item} last spends it${mending ? `, or !mend ${item} mends it` : ''}`;
}

/** The decision in one log line: every option and its seconds. */
export function decisionLog(d: UpkeepDecision): string {
  const s = (x: number): string => (Number.isFinite(x) ? `${Math.round(x)} s` : 'never');
  const later = (o: UpkeepOption): string => (o.later && laterWords(o.later) ? ` (${laterWords(o.later)})` : '');
  return `${d.best.kind}${d.best === d.without ? '' : ` ${d.best.what}`} (saves ${s(d.save)}): ${d.options.map((o) => `${o.kind} ${o.what}${later(o)} ${s(o.seconds)}${o.refused ? ` [${o.refused}]` : ''}`).join('; ')}; without ${s(d.without.seconds)} (${d.without.what})`;
}

/** The anvil piece of an elytra the elytra state gives (a boxed or loose spare's prior-work tag is not known: 0). */
export { handOf as elytraHand };
