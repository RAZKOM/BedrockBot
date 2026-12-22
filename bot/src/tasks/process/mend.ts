// decision 0110, docs/dev/survival.md "Mending": `!mend` gathers experience on purpose until the damaged
// Mending pieces are mended (or one piece: `!mend elytra`), a time bound is reached, or no source is left; the
// background chore (`autoMend`, default off) does the same at home by day. The job dispatches the bot's own commands
// as steps (the obtain job's way, chat/commands-kit.ts) and the hand (tasks/mend-hand.ts) holds the piece that is only
// carried at each furnace take and after each ore:
//
//   chooseMendSource  the cheapest source at hand: the bot's own furnace output (the furnace its last smelt left its
//                     input in: what lies in the output pays the experience stored with it), then a smelt of what is
//                     carried (the most experience an item first, fuel carried), then the same out of the chests at home
//                     in reach (the chest memory says what is there), then an ore the ore memory knows near (a pickaxe
//                     that harvests it), then the post. The other furnaces where the cooker looks hold the owner's
//                     output (Track RF8: a `!mend` took 64 copper ingots it never smelted): opened, each once a job, only
//                     when no other source is left, and the end line says so.
//   MendJob           the steps one after the other, the reply at the end
//
// decision 0110 addendum, docs/dev/survival.md "Mending": the post (`mendPost`, default off: by night,
// the last source, the bot standing at home or where it idles while the fight rules kill what comes; postCheck) and the
// chore (`autoMend`, default off: by day at home, the furnace outputs and the home stock of raw metal only, a bound of
// MEND_CHORE_ITEMS_HOUR items an hour; MendChore).
import type { Vec3 } from '../../connection/types.ts';
import { mendQueue, pieceIs, pointsToMend, USES_PER_XP, type MendPiece } from '../../skills/survival/mend.ts';
import { isOreInput, smeltedOf } from '../../skills/food/smelt.ts';
import { walkSeconds } from '../../skills/items/upkeep.ts';
import { plural } from '../../core/style.ts';
import { chooseOffer, fishPpm, nearOffers, ppmWords, secondsWords, XP_FISH, XP_RATE, type XpOffer, type XpPriced } from '../xp-plan.ts';
import { BaseProcess, PRIORITY, type ProcessManager, type ProcessStatus, type StopReason } from './manager.ts';
import { done, errorResult, failed, partial, type JobResult } from './result.ts';
import { netherOffer, type NetherSource, type NetherStep } from '../nether-trip.ts'; // Track NQ1: the quartz trip
import { DEFAULT_THROWAWAY_MIN, throwawaySpare } from '../../skills/survival/keeper.ts'; // Track RF16
import { cutsPass, type ChoreThreatLine } from '../mend-threat.ts';
import { choreArea, choreHere } from '../home-area.ts';
import type { HomeAreaLook } from '../../skills/home/reach.ts';
import type { CastAim } from '../../skills/fish/fisher.ts'; // Track RF27: the cast's planned look

/**
 * Decision 0150: how a mend job ended: mended = done; stopped = cancelled by who stopped it; some uses gained but not
 * mended = partly done; nothing gained = failed, with the report's why (what would let it mend).
 */
export function mendResult(r: MendReport, aborted: string | undefined): JobResult {
  if (aborted) return { state: 'cancelled', by: /^!(stop|mend stop|queue)/.test(aborted) ? 'owner' : 'newer command', why: `stopped (${aborted})` };
  if (/(is mended|every Mending piece is mended|^mended$|has the uses it needs)/.test(r.why)) return done(r.uses > 0 ? `${r.uses} uses mended` : r.why, { got: r.uses });
  // the time bound the owner gave (or the 15-minute default) is a limit, not a fault: the job's note gives way (notes.ts)
  const bound = /^the \d+-minute bound$/.test(r.why) ? { by: 'time limit' as const } : {};
  if (r.uses > 0) return partial(`${r.uses} uses mended, not all: ${r.why}`, { got: r.uses, ...bound });
  return failed(r.why);
}

/**
 * Experience a furnace pays an item it smelts (BDS 1.26.60.6: the game's table, the cases measured in
 * test/e2e/mend.test.ts MEND_PROBE=furnace). Only what a smelt does not waste: raw metal and ore, raw food, cobblestone
 * (logs and sand are kept: charcoal and glass are worth less to the owner than what goes in).
 */
export const SMELT_XP: Readonly<Record<string, number>> = {
  raw_gold: 1,
  gold_ore: 1,
  deepslate_gold_ore: 1,
  nether_gold_ore: 1,
  raw_iron: 0.7,
  iron_ore: 0.7,
  deepslate_iron_ore: 0.7,
  raw_copper: 0.7,
  copper_ore: 0.7,
  deepslate_copper_ore: 0.7,
  cobblestone: 0.1,
  cobbled_deepslate: 0.1,
};
/** Raw food cooked (`!cook`): 0.35 an item. */
export const FOOD_XP = 0.35;
/** The mean experience an ore pays when mined with a plain pickaxe (the game's ranges; the cases measured). */
export const ORE_XP: Readonly<Record<string, number>> = {
  coal_ore: 1,
  deepslate_coal_ore: 1,
  lapis_ore: 3.5,
  deepslate_lapis_ore: 3.5,
  redstone_ore: 3,
  deepslate_redstone_ore: 3,
  lit_redstone_ore: 3,
  diamond_ore: 5,
  deepslate_diamond_ore: 5,
  emerald_ore: 5,
  deepslate_emerald_ore: 5,
  quartz_ore: 3.5,
  nether_gold_ore: 0.5,
};
/** Most items one smelt step takes (a furnace's input stack). */
export const MEND_SMELT_MAX = 64;
/** Most ores one mine step asks for. */
export const MEND_MINE_MAX = 16;
/** The job's default time bound (minutes). */
export const MEND_DEFAULT_MIN = 15;
/** Wood kinds whose logs and planks burn (the nether stems do not). */
const BURNING_WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak'];
/**
 * Track RF9 (W10): the fuel a typed `!mend` takes out of the chests at home in reach when it carries none, best first:
 * coal or charcoal (8 items each), then logs, then planks (1.5 each). Each group counts alike (any log kind).
 */
export const MEND_HOME_FUEL: readonly (readonly string[])[] = [['coal', 'charcoal'], BURNING_WOODS.map((w) => `${w}_log`), BURNING_WOODS.map((w) => `${w}_planks`)];

/** Track RF9 (W9): a furnace smelts an item in 200 ticks (10 s; the smoker and the blast furnace in half). */
export const MEND_SMELT_ITEM_MS = 10_000;
/** ... and a smelt step's walk to the furnace, the open, the fuel and the last take take about this long (ms). */
export const MEND_SMELT_SLACK_MS = 15_000;

/**
 * Track RF9 (W9): what a smelt or cook step puts in so that it is done within the time left (ms): a `!mend` with a
 * 1-minute bound put 16 raw iron in, was cut after 6 smelted and took none out. 0: no time for one.
 */
export function smeltFit(n: number, leftMs: number, itemMs = MEND_SMELT_ITEM_MS): number {
  return Math.max(0, Math.min(n, Math.floor((leftMs - MEND_SMELT_SLACK_MS) / itemMs)));
}

/**
 * Track SB1: ms an item of a smelt (`item`) or a cook (no item) takes in the cooker the step will use: a blast furnace
 * standing where the cooker looks smelts raw metal and ore, a smoker cooks food, in half a furnace's time.
 */
export function mendItemMs(fast: MendSourceState['fast'], item?: string): number {
  const quick = item === undefined ? fast?.food === true : fast?.ores === true && isOreInput(item);
  return quick ? MEND_SMELT_ITEM_MS / 2 : MEND_SMELT_ITEM_MS;
}

export type MendStep =
  /** `theirs`: a furnace the bot did not fill (the owner's output, taken only with no other source: Track RF8) */
  | { kind: 'collect'; at: Vec3; theirs?: true }
  /** `fuelHome`: items' worth of fuel to take out of the chests at home first (Track RF9: none carried) */
  | { kind: 'smelt'; item: string; n: number; from: 'carried' | 'home'; xp: number; fuelHome?: number }
  | { kind: 'cook'; n: number; xp: number; fuelHome?: number }
  | { kind: 'mine'; block: string; n: number; xp: number }
  | { kind: 'post'; at: string }
  /** Track XP1: `n` catches at the open water `water`, cast from `stand` (the rod carried, or `rodHome`: out of the chests at home first) */
  | { kind: 'fish'; stand: Vec3; water: Vec3; aim?: CastAim; n: number; xp: number; rodHome?: true }
  /** Track NQ1: a trip to the Nether for quartz (`mendNether`; tasks/nether-trip.ts) */
  | NetherStep;

// ---- the post (`mendPost`, default off) --------------------------------------------------------------------------
// Kills pay best (a zombie or a skeleton 5 points, 10 uses) and come to the bot at night where it idles. The post is that
// spot: home when one is set (the bot within POST_HOME_NEAR of it; guard centres on home while no command runs), else where
// the bot stands. The job stands there and lets the fight rules (guard, the reflex, the flight rules: none changed) kill what
// comes; the piece is held between kills by the hold rule and each kill's orbs walked to when the walk rule allows. It
// never looks for mobs (no `!kill`), never stays where the night rules would take the bot (a shelter, a bed), and stops at
// dawn, at the trip readiness's bounds (health or food under 14) and at the first flight on foot.

/** With a home set the post is home: the bot within this many blocks of it. */
export const POST_HOME_NEAR = 8;
/** The post's health and food bounds (the trip readiness's PREP_BELOW: under these the bot prepares before a trip). */
export const POST_BELOW = 14;
/**
 * Once the post stands, the bot may be this much farther from home than the guard's radius without the post ending:
 * a guard fight is the post's work (on the idle night fights took the bot 13 to 20 blocks off home, and the 8-block
 * bound with 30 s of grace ended the post in 7 of 10 nights while the guard went on killing).
 */
export const POST_GUARD_SPAN = 8;

/** the standing post's home bound: within the guard's ground round home (no home: the post is where it stands). */
export function postWithinGround(home: number | undefined, guardRadius: number): boolean {
  return home === undefined || home <= guardRadius + POST_GUARD_SPAN;
}

/** What the post's rule reads (chat/commands-mend.ts wires the bot). */
export interface PostInput {
  /** Overworld, nether, the_end. */
  dimension: string;
  /** Night by the night process's clock (12 000 to 23 000); undefined: the time is not known. */
  night: boolean | undefined;
  guard: boolean;
  /** A sword or an axe carried (PveController.carriesBlade). */
  blade: boolean;
  /** A chestplate worn (the night rule of `!come`, `!follow` and `!kill` asks for one). */
  chestplate: boolean;
  health: number;
  food: number;
  /** The night rules that would take the bot tonight (`the night shelter`, `the bed`), if any. */
  nightRules?: string | undefined;
  /** Blocks to home when one is set. */
  home?: number | undefined;
}

/** May the post run now (and where it is), or why not. Asked before the step and every half second during it. */
export function postCheck(s: PostInput): { ok: true; at: string } | { ok: false; why: string } {
  if (s.dimension !== 'overworld') return { ok: false, why: `in the ${s.dimension}` };
  if (s.night === undefined) return { ok: false, why: 'the time of day is not known' };
  if (!s.night) return { ok: false, why: 'it is not night' };
  if (!s.guard) return { ok: false, why: 'guard is off (the post is the fight rules killing what comes)' };
  if (!s.blade) return { ok: false, why: 'no sword or axe carried' };
  if (!s.chestplate) return { ok: false, why: 'no chestplate worn' };
  if (s.health < POST_BELOW) return { ok: false, why: `health ${s.health.toFixed(0)} under ${POST_BELOW}` };
  if (s.food < POST_BELOW) return { ok: false, why: `food ${s.food.toFixed(0)} under ${POST_BELOW}` };
  if (s.nightRules) return { ok: false, why: `${s.nightRules} takes me in tonight` };
  if (s.home !== undefined && s.home > POST_HOME_NEAR) return { ok: false, why: `home is ${s.home.toFixed(0)} blocks off (the post is home)` };
  return { ok: true, at: s.home !== undefined ? 'home' : 'here (no home set)' };
}

/** What the post step did: the kills while it stood, why it ended. */
export interface PostResult {
  kills: number;
  why: string;
  ms: number;
}

// ---- the chore (`autoMend`, default off) -------------------------------------------------------------------------
/** The chore starts with a Mending piece at or under this share of its uses. */
export const MEND_CHORE_SHARE = 0.75;
/**
 * Items the chore smelts out of the chests at home in an hour at most. 32 raw iron pay about 22 points (45 uses) in 320 s of
 * one furnace and burn 4 coal; a day of 24 such hours stops at 12 stacks, so a stock of ore the owner keeps is not turned
 * into ingots and the carried fuel is not burnt by a chore nobody asked for.
 */
export const MEND_CHORE_ITEMS_HOUR = 32;
/** The chore smelts only what pays this much an item (raw iron, copper, gold): not cobblestone, not food. */
export const MEND_CHORE_MIN_XP = 0.7;
/** No hostile this near that can reach the bot or shoot it when the chore starts (tasks/mend-threat.ts choreThreat; blocks). */
export const MEND_CHORE_HOME = 16;
/** One chore pass's time bound (minutes): a smelt of 32 is 320 s, with the walks and the withdrawal. */
export const MEND_CHORE_MINUTES = 10;
/** After a pass that mended nothing (ms). */
export const MEND_CHORE_BACKOFF_MS = 10 * 60_000;
/**
 * Track RF12 (Realm round 11, W3): the chore's smelt fills the furnace and goes (CookOptions.leave); it takes the output
 * when it is ready, waiting at the furnace only for an output ready within this long (ms). The chore stood 53 s by a
 * 320 s smelt and was pre-empted with nothing taken out: the time paid nothing.
 */
export const MEND_FURNACE_WAIT_MS = 20_000;

/** The chore's sources only: the furnace outputs, and the home stock that pays MEND_CHORE_MIN_XP, `cap` items at most. */
export function choreState(s: MendSourceState, cap: number): MendSourceState {
  const home = new Map([...s.home].filter(([n]) => (SMELT_XP[n] ?? 0) >= MEND_CHORE_MIN_XP));
  return { ...s, theirs: undefined, carried: new Map(), rawFood: 0, home, ore: undefined, oreBlocked: undefined, post: undefined, maxItems: Math.max(0, cap) };
}

/**
 * Track XP1: the planner's state for the chore and the trip readiness: the chore's smelts (the home stock that pays
 * MEND_CHORE_MIN_XP, `cap` items at most), never what is carried, food, the owner's furnaces or the post; the ore near,
 * fishing and the night stay (the planner prices them; the ore near only with `mendTrips`).
 */
export function planState(s: MendSourceState, cap: number): MendSourceState {
  const c = choreState(s, cap);
  return { ...c, ore: s.ore, oreBlocked: s.oreBlocked, oreWalk: s.oreWalk, fish: s.fish, nightInS: s.nightInS, homeFuel: s.homeFuel };
}

/** The chore's (and the trip readiness's) job: its smelt bound, its planner, the uses it stops at. */
export interface MendChoreJob {
  /** Items it may still smelt this hour. */
  cap(): number;
  /** Items smelted (the hour's ledger). */
  spent(n: number): void;
  /** Track XP1: choose by time (tasks/xp-plan.ts): the chore's and the trip's jobs. */
  plan?: MendPlan;
  /** Track XP1: the uses of the piece named that end the job (a trip's need), else every damaged piece to full. */
  until?: number;
}

/** The items smelted in the last hour (the chore's bound): a ledger of (time, items). */
export class HourLedger {
  private readonly rows: { t: number; n: number }[] = [];
  add(t: number, n: number): void {
    if (n > 0) this.rows.push({ t, n });
  }
  used(now: number): number {
    while (this.rows.length && now - this.rows[0]!.t >= 3_600_000) this.rows.shift();
    return this.rows.reduce((a, r) => a + r.n, 0);
  }
  left(now: number, cap = MEND_CHORE_ITEMS_HOUR): number {
    return Math.max(0, cap - this.used(now));
  }
}

export interface MendSourceState {
  /** Points still wanted. */
  points: number;
  /** The bot's own furnace output (the furnace its last smelt left its input in) that this job has not opened yet. */
  furnaces: readonly Vec3[];
  /**
   * Track RF8 (W8): the other furnaces where the cooker looks, not opened yet. What lies in them is the owner's (64 copper
   * ingots a `!mend` took on the Realm): taken for its points only when no other source is left, and said so.
   */
  theirs?: readonly Vec3[] | undefined;
  /** What is carried, name -> count (slots 0..35). */
  carried: ReadonlyMap<string, number>;
  /** Track RF16: the throwaway blocks kept (throwawayMin; DEFAULT_THROWAWAY_MIN when not said): never smelted below it. */
  throwawayMin?: number;
  /** Raw food carried (the cooker's rawFoodCounts). */
  rawFood: number;
  /** Items the carried fuel smelts (smelt.ts fuelItems). */
  fuelItems: number;
  /**
   * Track RF9 (W10): items the fuel in the chests at home in reach smelts (coal, charcoal, logs, planks; a typed job
   * only: the chore never burns the home's stock). A `!mend` said `needs fuel` with 1 652 oak logs at home.
   */
  homeFuel?: number;
  /** What the chests at home hold of the smeltables while they are in reach (the chest memory), name -> count. */
  home: ReadonlyMap<string, number>;
  /** An ore the ore memory knows near with a pickaxe that harvests it, and how many. */
  ore?: { block: string; count: number } | undefined;
  /** Sources that gave nothing in this job (`smelt:raw_iron`, `home:raw_iron`, `cook`, `mine:coal_ore`). */
  tried: ReadonlySet<string>;
  /** Why the ores near are not a source now (the strict rule: a hostile within 16 while the bot would walk and dig). */
  oreBlocked?: string | undefined;
  /** the post (`mendPost`): may it run, where, or why not; undefined: not a source to name (off, by day). */
  post?: { ok: true; at: string } | { ok: false; why: string } | undefined;
  /** a smelt takes at most this many items (the chore's hour bound). */
  maxItems?: number | undefined;
  /**
   * Track XP1: the planner's sources (the chore and the trip readiness price them; a typed `!mend` takes them after the
   * ore near). A place to fish (open water by dry ground) with a rod at hand: carried (`rod` its uses left) or in the
   * chests at home in reach; `walk`: blocks from the bot to the standing cell; `far`: out of the home's reach.
   */
  fish?: { stand: Vec3; water: Vec3; aim?: CastAim; walk: number; rod: 'carried' | 'home'; uses: number; lure: number; far?: boolean } | undefined;
  /** Track XP1: the ore near: blocks to it (its price); undefined: about half of MEND_ORE_NEAR. */
  oreWalk?: number | undefined;
  /** Track XP1: seconds until the night (0: night now; undefined: not known or not at home): the night's fights at home. */
  nightInS?: number | undefined;
  /** Track XP2: blocks from the bot to home (the home's chests and furnace; undefined: no home): the near rule of a trip's mend. */
  homeWalk?: number | undefined;
  /**
   * Track FR8 (Realm round 12, W10): a trip's mend: the bot's own furnace outputs it knows the experience of (`points`),
   * ready or due within the trip's mend (`readyS`: seconds until all is smelted): offers of their own, priced with the wait.
   */
  output?: readonly { at: Vec3; points: number; readyS: number }[] | undefined;
  /** Track NQ1: the trip to the Nether for quartz (`mendNether` on, the overworld's portal known; never a trip's mend). */
  nether?: NetherSource | undefined;
  /**
   * Track SB1: the fast cookers where the cooker looks: a blast furnace (`ores`: raw metal and ore) and a smoker (`food`)
   * smelt in half a furnace's time, so those offers pay their points twice as fast a minute (mendItemMs).
   */
  fast?: { ores: boolean; food: boolean } | undefined;
  /**
   * Track RF19: a typed `!mend` (`named`: the player named the piece). Its order takes no source its own offers mark
   * `not worth the time` (under XP_WORTH_PPM), unless nothing else is left and the piece was named (RC19: a typed `!mend`
   * smelted 64 cobblestone at 0.6 points a minute).
   */
  typed?: { named: boolean } | undefined;
}

/**
 * Track RF19: the offers of a typed job that its own pricing marks `not worth the time` (tasks/xp-plan.ts chooseOffer, an
 * idle need's XP_WORTH_PPM), by step key, with the offer's words (`smelting 64 cobblestone from the chests at home (0.6
 * points a minute)`).
 */
export function slowOffers(s: MendSourceState): Map<string, string> {
  const out = new Map<string, string>();
  for (const x of chooseOffer({ points: s.points, critical: false }, mendOffers(s), { trips: true }).ranked) {
    if (x.step && x.no?.endsWith('not worth the time')) out.set(stepKey(x.step), `${x.what} (${ppmWords(x.rate)})`);
  }
  return out;
}

/**
 * The step for the next points (see the file comment); `none` says what is missing. Track RF19: a typed job's step is one
 * worth its time; a source that is not (slowOffers) only when nothing else is left and the player named the piece, and
 * the `none` names those it passed over.
 */
export function chooseMendSource(s: MendSourceState): MendStep | { kind: 'none'; why: string } {
  if (!s.typed) return orderedSource(s);
  const slow = slowOffers(s);
  if (slow.size === 0) return orderedSource(s);
  const c = orderedSource(s, slow);
  if (c.kind !== 'none') return c;
  if (s.typed.named) {
    const last = orderedSource(s);
    if (last.kind !== 'none') return last;
  }
  return { kind: 'none', why: `${c.why}; passed over as not worth the time: ${[...slow.values()].join(', ')}${s.typed.named ? '' : ' (!mend <piece> takes it when nothing else is left)'}` };
}

/** chooseMendSource's order over what is at hand, the steps in `skip` (by key) left out. */
function orderedSource(s: MendSourceState, skip: ReadonlyMap<string, string> = new Map()): MendStep | { kind: 'none'; why: string } {
  if (skip.size > 0) s = { ...s, tried: new Set([...s.tried, ...skip.keys()]) };
  if (s.furnaces.length > 0) return { kind: 'collect', at: s.furnaces[0]! };
  // Track NQ1: the Nether trip only when the planner prices it the fastest of every source at hand
  if (s.nether && chooseOffer({ points: s.points, critical: false }, mendOffers(s), { trips: true }).best?.kind === 'nether') return netherOffer(s.nether, s.points).step!;
  const cap = s.maxItems ?? MEND_SMELT_MAX;
  const want = (xp: number, have: number): number => Math.max(1, Math.min(have, MEND_SMELT_MAX, cap, Math.ceil(s.points / xp)));
  // carried stock, the most experience an item first (none past the chore's hour bound)
  // (Track RF16: the throwaway blocks only over throwawayMin: the typed `!mend` took `!smelt cobblestone 11`, the bot's own stock)
  const carried = [...throwawaySpare(s.carried, s.throwawayMin ?? DEFAULT_THROWAWAY_MIN)].filter(([n, c]) => c > 0 && SMELT_XP[n] !== undefined && !s.tried.has(`smelt:${n}`)).sort((a, b) => SMELT_XP[b[0]]! - SMELT_XP[a[0]]! || b[1] - a[1]);
  const food = s.rawFood > 0 && !s.tried.has('cook') && cap > 0;
  const best = cap > 0 ? carried[0] : undefined;
  // the fuel carried, then (Track RF9) the fuel at home: a step that burns more than is carried takes the rest first
  const fuelAll = s.fuelItems + Math.max(0, s.homeFuel ?? 0);
  const fuel = fuelAll > 0;
  const withFuel = (step: Extract<MendStep, { kind: 'smelt' | 'cook' }>): MendStep => (step.n > s.fuelItems ? { ...step, fuelHome: step.n - Math.max(0, s.fuelItems) } : step);
  if (fuel && best && (!food || SMELT_XP[best[0]]! >= FOOD_XP)) return withFuel({ kind: 'smelt', item: best[0], n: Math.min(want(SMELT_XP[best[0]]!, best[1]), fuelAll), from: 'carried', xp: SMELT_XP[best[0]]! });
  if (fuel && food) return withFuel({ kind: 'cook', n: Math.min(s.rawFood, fuelAll), xp: FOOD_XP });
  // the chests at home in reach
  const home = [...s.home].filter(([n, c]) => c > 0 && SMELT_XP[n] !== undefined && !s.tried.has(`home:${n}`)).sort((a, b) => SMELT_XP[b[0]]! - SMELT_XP[a[0]]! || b[1] - a[1]);
  const h = cap > 0 ? home[0] : undefined;
  if (fuel && h) return withFuel({ kind: 'smelt', item: h[0], n: Math.min(want(SMELT_XP[h[0]]!, h[1]), fuelAll), from: 'home', xp: SMELT_XP[h[0]]! });
  if (s.ore && ORE_XP[s.ore.block] !== undefined && !s.tried.has(`mine:${s.ore.block}`) && !s.oreBlocked) {
    const xp = ORE_XP[s.ore.block]!;
    return { kind: 'mine', block: s.ore.block, n: Math.max(1, Math.min(s.ore.count, MEND_MINE_MAX, Math.ceil(s.points / xp))), xp };
  }
  // Track XP1: fishing, after the ore near
  const more = mendOffers({ ...s, nightInS: undefined }).find((o) => o.kind === 'fish')?.step;
  if (more) return more;
  // the post, last (it puts the body where the mobs come, and only by night)
  if (s.post?.ok && !s.tried.has('post')) return { kind: 'post', at: s.post.at };
  // (Track RF11: a furnace that is not the bot's is never taken from: `theirs` is no source; Track RF8 took it last)
  const missing: string[] = [];
  if (cap <= 0) missing.push(`no more smelting this hour (the chore's bound: ${MEND_CHORE_ITEMS_HOUR} items an hour)`);
  else if (!fuel && (best || food || h)) missing.push('fuel (coal, charcoal, planks or logs, carried or in the chests at home in reach) for the smelt');
  // (Track RF20, W1: a smelt passed over as not worth the time is said once, as passed over: the needs name only what pays)
  else if ([...skip.keys()].some((k) => k.startsWith('smelt:') || k.startsWith('home:'))) missing.push('something worth smelting (raw iron, gold or copper or raw food: carried or in the chests at home in reach)');
  else missing.push('something to smelt (raw iron, gold or copper, raw food, cobblestone: carried or in the chests at home in reach)');
  if (s.ore && s.oreBlocked && !s.tried.has(`mine:${s.ore.block}`)) missing.push(`or the ${s.ore.block} near mined (not now: ${s.oreBlocked})`);
  else missing.push('or a coal, lapis, redstone, diamond or quartz ore the bot has seen near with a pickaxe');
  if (s.post && !s.post.ok) missing.push(`or a night at the post (not now: ${s.post.why})`);
  return { kind: 'none', why: `no source of experience: needs ${missing.join(', ')}` };
}

// ---- Track XP1: the planner's offers (tasks/xp-plan.ts) -----------------------------------------------------------------

/** A fish step takes at most this many catches (the job chooses again after it). */
export const MEND_FISH_MAX = 24;

/** Points a minute of a smelt of `xp` an item on one cooker taking `itemMs` an item (a furnace's 10 s by default). */
const smeltPpm = (xp: number, itemMs = MEND_SMELT_ITEM_MS): number => xp * XP_RATE.smeltItemsPerMin * (MEND_SMELT_ITEM_MS / itemMs);

/**
 * Every source in `s` as the planner prices it (tasks/xp-plan.ts XpOffer), each with the step it runs: the smelts and the
 * cook (the fuel carried, then the fuel at home), the ore near (`oreRisky`: the chore's and the trip's dig away from where
 * the bot stands), fishing, the night's fights at home (passive). The bot's own furnace output and the owner's
 * are not offers (the first is always taken first, the second last: chooseMendSource and planMendSource).
 */
export function mendOffers(s: MendSourceState, o: { oreRisky?: boolean } = {}): XpOffer<MendStep>[] {
  const out: XpOffer<MendStep>[] = [];
  const cap = s.maxItems ?? MEND_SMELT_MAX;
  const fuelAll = s.fuelItems + Math.max(0, s.homeFuel ?? 0);
  const withFuel = <T extends Extract<MendStep, { kind: 'smelt' | 'cook' }>>(step: T): T => (step.n > s.fuelItems ? { ...step, fuelHome: step.n - Math.max(0, s.fuelItems) } : step);
  const sized = (xp: number, have: number): number => Math.max(0, Math.min(have, MEND_SMELT_MAX, cap, fuelAll, Math.ceil(s.points / xp)));
  const fuelHome = (n: number): boolean => n > s.fuelItems;
  // (Track XP2: where each pays, for a trip's near rule: the home's chests and its furnace, the ore, the bank)
  const atHome = s.homeWalk !== undefined ? { walk: s.homeWalk } : {};
  // (Track RF16: the carried throwaway blocks only over throwawayMin: a typed `!mend` smelted the bot's own 11 cobblestone)
  const carried = throwawaySpare(s.carried, s.throwawayMin ?? DEFAULT_THROWAWAY_MIN);
  for (const [from, stock] of [['carried', carried], ['home', s.home]] as const) {
    for (const [item, c] of stock) {
      const xp = SMELT_XP[item];
      if (xp === undefined || c <= 0 || s.tried.has(`${from === 'home' ? 'home' : 'smelt'}:${item}`)) continue;
      const n = sized(xp, c);
      if (n <= 0) continue;
      const step = withFuel({ kind: 'smelt' as const, item, n, from, xp });
      out.push({ kind: 'smelt', ppm: smeltPpm(xp, mendItemMs(s.fast, item)), setupS: XP_RATE.smeltSetupS + (from === 'home' ? XP_RATE.fetchHomeS : 0) + (fuelHome(n) ? XP_RATE.fetchHomeS : 0), cap: n * xp, what: `smelting ${n} ${item}${from === 'home' ? ' from the chests at home' : ''}`, step, ...(from === 'home' || fuelHome(n) ? atHome : {}) });
    }
  }
  if (s.rawFood > 0 && !s.tried.has('cook') && cap > 0) {
    const n = Math.min(s.rawFood, fuelAll, cap);
    if (n > 0) out.push({ kind: 'cook', ppm: smeltPpm(FOOD_XP, mendItemMs(s.fast)), setupS: XP_RATE.smeltSetupS + (fuelHome(n) ? XP_RATE.fetchHomeS : 0), cap: n * FOOD_XP, what: `cooking ${n} raw food`, step: withFuel({ kind: 'cook', n, xp: FOOD_XP }), ...(fuelHome(n) ? atHome : {}) });
  }
  const ore = s.ore;
  if (ore && ORE_XP[ore.block] !== undefined && !s.tried.has(`mine:${ore.block}`)) {
    const xp = ORE_XP[ore.block]!;
    const n = Math.max(1, Math.min(ore.count, MEND_MINE_MAX, Math.ceil(s.points / xp)));
    out.push({ kind: 'mine', ppm: (xp * XP_RATE.oreShare * 60) / XP_RATE.oreS, setupS: walkSeconds(s.oreWalk ?? MEND_ORE_WALK), cap: ore.count * xp * XP_RATE.oreShare, ...(o.oreRisky ? { risky: true } : {}), ...(s.oreBlocked ? { refused: s.oreBlocked } : {}), what: `mining the ${ore.block} near`, step: { kind: 'mine', block: ore.block, n, xp }, walk: s.oreWalk ?? MEND_ORE_WALK });
  }
  const f = s.fish;
  if (f && f.uses > 0 && !s.tried.has('fish')) {
    const n = Math.max(1, Math.min(MEND_FISH_MAX, f.uses, Math.ceil(s.points / XP_FISH.points)));
    out.push({ kind: 'fish', ppm: fishPpm(f.lure), setupS: walkSeconds(f.walk) + XP_RATE.fishSetupS + (f.rod === 'home' ? XP_RATE.fetchHomeS : 0), cap: f.uses * XP_FISH.points, ...(f.far ? { risky: true } : {}), what: `fishing at the water ${plural(Math.round(f.walk), 'block')} off`, step: { kind: 'fish', stand: f.stand, water: f.water, ...(f.aim ? { aim: f.aim } : {}), n, xp: XP_FISH.points, ...(f.rod === 'home' ? { rodHome: true as const } : {}) }, walk: f.rod === 'home' && s.homeWalk !== undefined ? Math.max(f.walk, s.homeWalk) : f.walk });
  }
  // Track FR8 (W10): the bot's own furnace output (a trip's mend): its points at once on the take, after its wait
  for (const f of s.output ?? []) {
    if (!(f.points > 0) || s.tried.has(`collect:${f.at.x},${f.at.y},${f.at.z}`)) continue;
    out.push({ kind: 'furnace', ppm: (f.points * 60) / XP_RATE.collectS, setupS: XP_RATE.smeltSetupS + Math.max(0, f.readyS), cap: f.points, what: `the output of my furnace at ${f.at.x} ${f.at.y} ${f.at.z}${f.readyS > 1 ? ` (ready in ${Math.ceil(f.readyS)} s)` : ''}`, step: { kind: 'collect', at: f.at } });
  }
  if (s.nether && !s.tried.has('nether')) out.push(netherOffer(s.nether, s.points)); // Track NQ1
  if (s.nightInS !== undefined) out.push({ kind: 'night', ppm: XP_RATE.nightPpm, setupS: Math.max(0, s.nightInS), cap: Infinity, passive: true, what: s.nightInS > 0 ? `the night's fights at home (night in ${Math.round(s.nightInS / 60)} min)` : "the night's fights at home", ...atHome });
  return out;
}

/** The ore near is priced at this walk when its distance is not known (blocks: half of MEND_ORE_NEAR). */
export const MEND_ORE_WALK = 12;

/**
 * Track XP1: the step for the next points by time (the chore's and the trip readiness's choice): the bot's own furnace
 * output first (it is free and waiting), then the fastest offer worth its time (tasks/xp-plan.ts chooseOffer); `none`
 * with why. `trips`: the `mendTrips` setting (the ore near and the places out of the home's reach); `critical`: a piece
 * set aside or a trip waiting (any rate is worth it, the logs at home may burn). A passive best (the night's fights)
 * is no step: `none` says so, `wait` set.
 */
export function planMendSource(s: MendSourceState, o: { trips: boolean; critical: boolean; near?: number | undefined }): MendStep | { kind: 'none'; why: string; wait?: true } {
  if (s.furnaces.length > 0) return { kind: 'collect', at: s.furnaces[0]! };
  // (Track XP2: a trip's mend only at a source near its start: nearOffers)
  const offers = mendOffers(s, { oreRisky: true });
  const c = chooseOffer({ points: s.points, critical: o.critical }, o.near !== undefined ? nearOffers(offers, o.near) : offers, { trips: o.trips });
  const best = c.best;
  // Track RF23 (RC23 F3): a portal passed over as refused is said in a few words (`the portal: mined out, offered again in
  // 24 min`): the chore's `not now` and `!mend status` said only what paid the most
  const n = s.nether && !s.tried.has('nether') ? s.nether : undefined;
  const portal = n?.refused ? `the portal: ${n.refusedShort ?? n.refused}` : undefined;
  if (best?.passive) return { kind: 'none', why: `${best.what} pay the most now (${ppmWords(best.rate)})${portal ? `; ${portal}` : ''}`, wait: true };
  if (best?.step) return best.step;
  const why = c.why ?? 'none near';
  return { kind: 'none', why: `no source of experience: ${why}${portal && !why.includes('the Nether') ? `; ${portal}` : ''}` };
}

/** Track RF17 (F3): the offers a choice line names at most (the chosen one apart). */
export const CHOICE_OFFERS = 6;

/**
 * Track RF17 (F3): a job's choice of its next step in one line for the log, with every offer the planner priced (its
 * rate, or why it cannot run) and why this one: `chose a trip to the Nether for quartz (the portal 60 blocks off) for 57
 * points: the fastest offer, 22 points a minute; offers: smelting 64 raw_copper from the chests at home (4.0 points a
 * minute)`. A typed `!mend` chose the
 * trip with no reason anywhere (RC17). `plan`: the chore's planner (by time), else a typed job's order (its own furnace
 * output first, the trip when it is the fastest offer, then what is carried, the chests at home, the ore near, fishing,
 * the post).
 */
export function choiceLine(s: MendSourceState, step: MendStep, plan?: { trips: boolean; critical: boolean; near?: number | undefined }): string {
  const offers = mendOffers(s, plan ? { oreRisky: true } : {});
  const c = chooseOffer({ points: s.points, critical: plan?.critical ?? false }, plan?.near !== undefined ? nearOffers(offers, plan.near) : offers, { trips: plan?.trips ?? true });
  const key = stepKey(step);
  const mine = c.ranked.find((x) => x.step !== undefined && stepKey(x.step) === key);
  const what = mine?.what ?? stepWhat(step);
  const why =
    step.kind === 'collect'
      ? 'my own furnace output comes first'
      : plan || step.kind === 'nether'
        ? mine && c.best === mine
          ? `the fastest offer, ${ppmWords(mine.rate)}`
          : "the planner's choice"
        : mine?.no?.endsWith('not worth the time')
          ? `not worth the time (${ppmWords(mine.rate)}), the last source left for the ${s.typed?.named ? 'piece named' : 'job'}`
          : `the first source at hand in the order of a typed !mend${mine ? `, ${ppmWords(mine.rate)}` : ''}`;
  const rest = c.ranked.filter((x) => x !== mine).slice(0, CHOICE_OFFERS).map((x) => `${x.what} (${x.no ?? ppmWords(x.rate)})`);
  return `chose ${what} for ${s.points} points: ${why}; ${rest.length ? `offers: ${rest.join(', ')}` : 'no other offer'}`;
}

/** Track RF17 (F3): a step in words when no offer priced it (the furnace output, the post). */
function stepWhat(s: MendStep): string {
  if (s.kind === 'collect') return `the output of the furnace at ${s.at.x} ${s.at.y} ${s.at.z}`;
  if (s.kind === 'post') return `the post (${s.at})`;
  if (s.kind === 'nether') return 'the trip to the Nether for quartz';
  if (s.kind === 'fish') return `fishing at the water by ${s.stand.x} ${s.stand.y} ${s.stand.z}`;
  if (s.kind === 'smelt') return `smelting ${s.n} ${s.item}${s.from === 'home' ? ' from the chests at home' : ''}`;
  if (s.kind === 'cook') return `cooking ${s.n} raw food`;
  return `mining the ${s.block} near`;
}

/** The tried key of a step (a step that gave nothing is not chosen again in the job). */
export function stepKey(s: MendStep): string {
  if (s.kind === 'nether') return 'nether'; // Track NQ1
  if (s.kind === 'post') return 'post';
  if (s.kind === 'fish') return 'fish';
  return s.kind === 'collect' ? `collect:${s.at.x},${s.at.y},${s.at.z}` : s.kind === 'smelt' ? `${s.from === 'home' ? 'home' : 'smelt'}:${s.item}` : s.kind === 'cook' ? 'cook' : `mine:${s.block}`;
}

/** The command a step dispatches (the furnace collect and the home withdrawal are calls, not commands). */
export function stepCommand(s: MendStep): string | undefined {
  if (s.kind === 'smelt') return `smelt ${s.item} ${s.n}`;
  if (s.kind === 'cook') return 'cook';
  if (s.kind === 'mine') return `mine ${s.block} ${s.n}`;
  return undefined;
}

/**
 * What a step did, for the end line: `smelted 64 raw_iron`, `took 8 iron_ingot out of the furnace at x y z`; a furnace the
 * bot did not fill: `took 64 copper_ingot out of the furnace at x y z (not mine: no other source; they are with me now)`.
 * `what`: the items taken, when the collect said them.
 */
export function stepDone(s: MendStep, n: number, what?: string, taken?: number): string {
  if (s.kind === 'collect') return `took ${what?.length ? what : n} out of the furnace at ${s.at.x} ${s.at.y} ${s.at.z}${s.theirs ? ' (not mine: no other source of experience; they are with me now)' : ''}`;
  // Track RF9 (W9): a smelt cut short says what came out and that the rest is still in the furnace (its own furnace: the
  // next `!mend` takes it first), not `smelted 16 raw_iron` with none smelted out
  if (s.kind === 'smelt' && taken !== undefined && taken < n) return `put ${n} ${s.item}${s.from === 'home' ? ' from the chests at home' : ''} in the furnace, took ${taken} ${smeltedOf(s.item) ?? 'smelted'} out: the rest is still in it (the next !mend takes it)`;
  if (s.kind === 'smelt') return `smelted ${n} ${s.item}${s.from === 'home' ? ' from the chests at home' : ''}`;
  if (s.kind === 'cook') return `cooked ${n} raw food`;
  if (s.kind === 'post') return `stood at the post (${s.at}) for ${n} kill${n === 1 ? '' : 's'}`;
  if (s.kind === 'fish') return `fished ${plural(n, 'catch', 'catches')} at the water by ${s.stand.x} ${s.stand.y} ${s.stand.z}`;
  if (s.kind === 'nether') return `went to the Nether for quartz (${n} mined)`; // Track NQ1
  return `mined ${n} ${s.block}`;
}

/** Track RF8 (W8): a job's time as said: `4 s` under a minute (a 4.3 s job said `in 1 min`), else whole minutes. */
export function jobTime(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
}

/** The pieces the job mends (`want`: one kind) and the points they still need. */
export function mendNeed(pieces: readonly MendPiece[], want?: string): { queue: MendPiece[]; points: number } {
  const queue = mendQueue(pieces, want);
  return { queue, points: queue.reduce((a, p) => a + pointsToMend(p), 0) };
}

/**
 * Track RF18 (F3): each Mending piece of `before` paired with the same piece in `after`: of its name, never one whose
 * identity (MendPiece.ident: enchantments, prior work, given name) differs, the nearest in uses first, then the one in
 * the same place. RC18: two netherite pickaxes, one at 1531 of 2031 and one full; the end line paired the damaged one
 * with the first of its name in the inventory, the full one (`netherite_pickaxe 1531 -> 2031/2031`).
 */
export function pairPieces(before: readonly MendPiece[], after: readonly MendPiece[]): Map<MendPiece, MendPiece> {
  const pairs: { b: MendPiece; a: MendPiece; d: number; moved: number }[] = [];
  for (const b of before) {
    if (!b.mending) continue;
    for (const a of after) if (a.mending && a.name === b.name && (a.ident ?? '') === (b.ident ?? '')) pairs.push({ b, a, d: Math.abs(a.left - b.left), moved: a.where === b.where && a.slot === b.slot ? 0 : 1 });
  }
  pairs.sort((x, y) => x.d - y.d || x.moved - y.moved);
  const out = new Map<MendPiece, MendPiece>();
  const used = new Set<MendPiece>();
  for (const p of pairs) {
    if (out.has(p.b) || used.has(p.a)) continue;
    out.set(p.b, p.a);
    used.add(p.a);
  }
  return out;
}

/**
 * `elytra 131 -> 302/432, diamond_pickaxe 1200 -> 1250/1561`: the pieces of `before` that changed, each paired with
 * itself in `after` (pairPieces over `all`, every piece before: the job's queue is the damaged ones only).
 */
export function gainLine(before: readonly MendPiece[], after: readonly MendPiece[], all: readonly MendPiece[] = before): string {
  const pair = pairPieces([...all, ...before.filter((b) => !all.includes(b))], after);
  const parts: string[] = [];
  for (const b of before) {
    const a = pair.get(b);
    if (!a || a.left === b.left) continue;
    parts.push(`${b.name} ${b.left} -> ${a.left}/${a.max}`);
  }
  return parts.join(', ');
}

/** `!mend` arguments: `[piece] [minutes]`, `status`, `stop`. */
export function parseMendArgs(args: readonly string[]): { kind: 'status' } | { kind: 'stop' } | { kind: 'run'; want?: string; minutes: number } | { kind: 'error'; why: string } {
  const words = args.map((w) => w.toLowerCase().replace(/^minecraft:/, '')).filter((w) => w !== '');
  if (words.length === 1 && words[0] === 'status') return { kind: 'status' };
  if (words.length === 1 && words[0] === 'stop') return { kind: 'stop' };
  let minutes = MEND_DEFAULT_MIN;
  const last = words[words.length - 1];
  if (last !== undefined && /^\d+$/.test(last)) {
    minutes = Number(words.pop());
    if (minutes < 1 || minutes > 120) return { kind: 'error', why: 'minutes are 1..120' };
  }
  if (words.length > 1) return { kind: 'error', why: 'one piece at most' };
  return words[0] ? { kind: 'run', want: words[0], minutes } : { kind: 'run', minutes };
}

// ---- the job ------------------------------------------------------------------------------------------------------------

/** What the job reads and runs (chat/commands-mend.ts wires the bot; unit tests pass fakes). */
export interface MendJobDeps {
  pieces(): MendPiece[];
  /** The hand's job switches (tasks/mend-hand.ts): the piece to give the turn, the holds forced on, the ore hold. */
  hand: { want: string | undefined; job: boolean; stage?(): Promise<void>; unstage?(): Promise<void>; refusal?: string | undefined };
  /** The strict rule for the mine source (a hostile within 16: its line), or undefined. */
  oreBlocked?(): string | undefined;
  /** The bot's own furnace output: the furnace its last smelt left its input in (SmeltControl.held). */
  furnaces(): Vec3[];
  /** Track RF8: the other furnaces where the cooker looks (the owner's output: the last source). */
  theirs?(): Vec3[];
  /** Wait out what is in the furnace at `at` and take its output (SmeltControl.collect); items taken (and what they were). */
  collect(at: Vec3): Promise<number | { n: number; what: string }>;
  /** Track RF12 (W3): ms until the furnace at `at` (one the chore filled and went from) has smelted it all; undefined: not known. */
  furnaceReadyIn?(at: Vec3): number | undefined;
  /** Track FR8 (W10): the experience the output of the bot's own furnace at `at` pays once smelted; undefined: not known. */
  furnaceXp?(at: Vec3): number | undefined;
  carried(): ReadonlyMap<string, number>;
  /** Track RF16: the throwawayMin setting. */
  throwawayMin?(): number;
  rawFood(): number;
  fuelItems(): number;
  /** The smeltables in the chests at home while they are in reach (the chest memory). */
  home(): ReadonlyMap<string, number>;
  /** Take `n` of `item` out of the chests at home (the home withdrawal); items taken. */
  withdraw(item: string, n: number): Promise<number>;
  /** Track RF9 (W10): items the fuel in the chests at home in reach smelts (a typed job; undefined: none counted). */
  homeFuel?(): number;
  /** Track RF9 (W10): take fuel for `items` items out of the chests at home; the items the carried fuel smelts after. */
  withdrawFuel?(items: number): Promise<number>;
  /** An ore the ore memory knows near with a pickaxe that harvests it. */
  ore(): { block: string; count: number } | undefined;
  /** Dispatch a command and wait for its process (`name`) to end or `ms` to pass; the last reply meanwhile. */
  run(command: string, name: string, ms: number, aborted: () => boolean): Promise<string | undefined>;
  /** may the post run now (postCheck with `mendPost`); undefined: not named (the setting off by day). */
  post?(): { ok: true; at: string } | { ok: false; why: string } | undefined;
  /** stand at the post until `stop` says why or the post's rule ends it; the kills meanwhile. */
  stand?(stop: () => string | undefined): Promise<PostResult>;
  now(): number;
  /** Track K12: where the points picked up since `from` (ms) went, in plain words (tasks/mend-ledger.ts ledgerLine). */
  went?(from: number): string | undefined;
  /** Track XP1: a place to fish with a rod at hand (MendSourceState.fish), or undefined. */
  fishing?(): MendSourceState['fish'];
  /** Track XP1: fish `step.n` catches (or until `stop` says why); catches made, and why it ended. */
  fish?(step: Extract<MendStep, { kind: 'fish' }>, stop: () => boolean): Promise<{ n: number; why: string }>;
  /** Track XP1: blocks to the ore near (its price). */
  oreWalk?(): number | undefined;
  /** Track XP1: seconds until the night at home (0: night; undefined: not known or not at home). */
  nightIn?(): number | undefined;
  /** Track XP2: blocks from the bot to home (undefined: no home). */
  homeWalk?(): number | undefined;
  /** Track NQ1: the trip to the Nether for quartz as a source (undefined: `mendNether` off or no portal known). */
  netherSource?(): NetherSource | undefined;
  /** Track SB1: the fast cookers where the cooker looks (MendSourceState.fast). */
  fastCookers?(): { ores: boolean; food: boolean } | undefined;
  /**
   * Track NQ1: run the trip (`stop`: the job's end asks it back); quartz mined, why it ended; `own`: it runs as its own job.
   * `uses` / `usesLine` (Track RF18, F4): the uses the trip says every Mending piece gained, the step line's count (the
   * trip's own words, one count with its line). `left` (Track RF21): what the trip left in the chests at home, in words
   * (the job's end line says it).
   */
  nether?(step: NetherStep, stop: () => boolean): Promise<{ n: number; why: string; own?: boolean; uses?: number; usesLine?: string; left?: string }>;
  /**
   * Track RF19: a trip to the Nether runs now (the chore's, or `!mend nether`'s): a typed job adopts it as its first step
   * (`nether` with the step's `adopt`: it waits for the trip and counts it) and takes the body for nothing else meanwhile.
   */
  netherRunning?(): boolean;
  log?: { info(m: string): void };
}

/**
 * Track XP1: a job that chooses by time (tasks/xp-plan.ts): the chore's and the trip readiness's. `trips`: the
 * `mendTrips` setting; `critical`: a piece set aside or a trip waiting.
 */
export interface MendPlan {
  trips(): boolean;
  critical(): boolean;
  /** Track XP2: a trip's mend: only sources that pay within this many blocks of the body (XP_TRIP_NEAR). */
  near?: number;
}

/** A step's time bound (ms): a smelt of 64 is 640 s. */
export const MEND_STEP_MS = 12 * 60_000;

export interface MendReport {
  line: string;
  /** Uses mended over every piece. */
  uses: number;
  steps: string[];
  why: string;
  /** Track K12: where the points picked up during the job went (`elytra +12 uses; 2 points to the experience bar ...`). */
  went?: string;
  /** Track RF12 (W3): ms until a furnace the job filled and went from is ready (the chore comes back then). */
  backIn?: number;
}

const refusalOf = (h: { refusal?: string | undefined }): string | undefined => h.refusal;

/** Uses over the Mending pieces (for the gain). */
const usesOf = (ps: readonly MendPiece[]): number => ps.filter((p) => p.mending).reduce((a, p) => a + p.left, 0);

/** One `!mend` (or chore) job: steps until mended, the time bound, no source, or stopped (see the file comment). */
export class MendJob {
  readonly want: string | undefined;
  readonly minutes: number;
  phase = 'starting';
  aborted: string | undefined;
  readonly startedAt: number;
  private readonly d: MendJobDeps;
  /** Decision 0150: how it ended (the queue's `!mend` job reads it). */
  readonly ended: Promise<JobResult>;
  private endWith!: (r: JobResult) => void;
  /** the chore's job: its sources only (choreState), `cap()` items still allowed this hour, `spent` told each smelt. */
  readonly chore: MendChoreJob | undefined;

  constructor(d: MendJobDeps, want: string | undefined, minutes: number, chore?: MendChoreJob) {
    this.d = d;
    this.want = want;
    this.minutes = minutes;
    this.startedAt = d.now();
    this.chore = chore;
    this.ended = new Promise((r) => {
      this.endWith = r;
    });
  }

  /** Track RF17 (F3): the state and the planner of the last choice (choose), for its log line. */
  private chosenFrom: { s: MendSourceState; plan?: { trips: boolean; critical: boolean; near?: number | undefined } } | undefined;

  /** The step for the next points now (chooseMendSource over what is at hand; the chore's sources only for a chore). */
  private choose(points: number, tried: ReadonlySet<string>, opened: ReadonlySet<string>): MendStep | { kind: 'none'; why: string } {
    const state = this.state(points, tried, opened);
    const plan = this.chore?.plan;
    // Track RF12 (W3): while a furnace it filled works, the chore fills no other (it comes back for that one)
    const working = this.working();
    const cap = this.chore ? (working ? 0 : this.chore.cap()) : 0;
    const planned = this.chore && plan ? { trips: plan.trips(), critical: plan.critical(), near: plan.near } : undefined;
    const from = planned ? planState(state, cap) : this.chore ? choreState(state, cap) : state;
    this.chosenFrom = { s: from, ...(planned ? { plan: planned } : {}) };
    const c = planned ? planMendSource(from, planned) : chooseMendSource(from);
    if (c.kind === 'none' && working) return { kind: 'none', why: `the furnace at ${working.at.x} ${working.at.y} ${working.at.z} smelts what I put in (ready in ${Math.ceil(working.ms / 1000)} s): I come back for its output` };
    return c;
  }

  /** Track RF12 (W3): a furnace the chore filled and went from that is not ready yet (the soonest), or undefined. */
  private working(): { at: Vec3; ms: number } | undefined {
    if (!this.chore || !this.d.furnaceReadyIn) return undefined;
    let best: { at: Vec3; ms: number } | undefined;
    for (const at of this.d.furnaces()) {
      const ms = this.d.furnaceReadyIn(at);
      if (ms !== undefined && ms > MEND_FURNACE_WAIT_MS && (!best || ms < best.ms)) best = { at, ms };
    }
    return best;
  }

  /** Track RF12 (W3): ms until a furnace the chore filled is worth coming back to (its output ready), or undefined. */
  backIn(): number | undefined {
    const w = this.working();
    return w ? Math.max(1000, w.ms - MEND_FURNACE_WAIT_MS) : undefined;
  }

  /** What is at hand now for the next points (MendSourceState). */
  private state(points: number, tried: ReadonlySet<string>, opened: ReadonlySet<string>): MendSourceState {
    const d = this.d;
    // Track RF12 (W3): a furnace the chore filled and went from is a source once its output is (nearly) ready
    const furnaces = d.furnaces().filter((p) => !opened.has(`${p.x},${p.y},${p.z}`) && !(this.chore && (d.furnaceReadyIn?.(p) ?? 0) > MEND_FURNACE_WAIT_MS));
    const own = new Set(furnaces.map((p) => `${p.x},${p.y},${p.z}`));
    const theirs = (d.theirs?.() ?? []).filter((p) => !opened.has(`${p.x},${p.y},${p.z}`) && !own.has(`${p.x},${p.y},${p.z}`));
    const plan = this.chore?.plan;
    // Track XP1: the planner's sources (a typed job takes them after the ore near, the chore and the trip by time)
    // (the night's fights only for the idle chore: a trip does not wait for the night)
    const more = this.chore && !plan ? {} : { fish: d.fishing?.(), oreWalk: d.oreWalk?.(), homeWalk: d.homeWalk?.(), ...(plan && this.chore?.until === undefined ? { nightInS: d.nightIn?.() } : {}) };
    // Track FR8 (W10): a trip's mend prices the bot's own furnace output, ready or due (the idle chore comes back for it: RF12)
    const output = plan && this.chore?.until !== undefined && d.furnaceXp ? this.outputs(opened) : undefined;
    // Track NQ1: the Nether trip for a typed job and the chore's planner, never a trip's mend
    const nether = (!this.chore || plan) && this.chore?.until === undefined ? d.netherSource?.() : undefined;
    return { points, furnaces, theirs, carried: d.carried(), ...(d.throwawayMin ? { throwawayMin: d.throwawayMin() } : {}), rawFood: d.rawFood(), fuelItems: d.fuelItems(), ...(this.chore && !plan ? {} : { homeFuel: d.homeFuel?.() ?? 0 }), home: d.home(), ore: this.chore && !plan ? undefined : d.ore(), tried, oreBlocked: this.chore && !plan ? undefined : d.oreBlocked?.(), post: this.chore ? undefined : d.post?.(), ...more, ...(output?.length ? { output } : {}), ...(nether ? { nether } : {}), ...(this.chore ? {} : { typed: { named: this.want !== undefined } }), ...this.fastPart() };
  }

  /** Track SB1: the fast cookers as a state part (none when neither stands where the cooker looks). */
  private fastPart(): { fast?: { ores: boolean; food: boolean } } {
    const f = this.d.fastCookers?.();
    return f && (f.ores || f.food) ? { fast: f } : {};
  }

  /** Track FR8 (W10): the bot's own furnace outputs not opened yet whose experience is known, with their wait (s). */
  private outputs(opened: ReadonlySet<string>): { at: Vec3; points: number; readyS: number }[] {
    const out: { at: Vec3; points: number; readyS: number }[] = [];
    for (const at of this.d.furnaces()) {
      if (opened.has(`${at.x},${at.y},${at.z}`)) continue;
      const points = this.d.furnaceXp?.(at);
      if (points !== undefined && points > 0) out.push({ at, points, readyS: (this.d.furnaceReadyIn?.(at) ?? 0) / 1000 });
    }
    return out;
  }

  /** The points the job still wants: every damaged Mending piece (or the one named) to full, or to `until` uses (a trip's). */
  private need(): { queue: MendPiece[]; points: number } {
    const n = mendNeed(this.d.pieces(), this.want);
    const until = this.chore?.until;
    if (until === undefined) return n;
    const p = n.queue[0];
    return { queue: n.queue, points: p ? Math.max(0, Math.ceil((Math.min(until, p.max) - p.left) / USES_PER_XP)) : 0 };
  }

  /**
   * Track RF10 (W7): why no step could start now (chooseMendSource's `none`), or undefined (a source is at hand, or
   * nothing to mend: the run says so). The chore asks this before it takes the body: on a live world it took the body from
   * the home chore's chest reading twice and ended in 0 s with `no source of experience`.
   */
  noSource(): string | undefined {
    const need = this.need();
    if (need.queue.length === 0 || need.points <= 0) return undefined;
    const chosen = this.choose(need.points, new Set(), new Set());
    return chosen.kind === 'none' ? chosen.why : undefined;
  }

  /** Track XP1: the fastest offer worth its time for `points` now (the trip readiness's price of a mend), or undefined. */
  bestOffer(points: number): XpPriced<MendStep> | undefined {
    const plan = this.chore?.plan;
    if (!plan || points <= 0) return undefined;
    const s = this.state(points, new Set(), new Set());
    const offers = mendOffers(planState(s, this.chore.cap()), { oreRisky: true });
    return chooseOffer({ points, critical: plan.critical() }, plan.near !== undefined ? nearOffers(offers, plan.near) : offers, { trips: plan.trips() }).best;
  }

  /**
   * Track XP1: the planner's choice now, in words, with the offers it passed over (the chore logs it as it starts):
   * `fishing at the water 6 blocks off (14 points a minute; about 9 min for 116 of 116 points); passed over: ...`.
   */
  planLine(): string | undefined {
    const plan = this.chore?.plan;
    if (!plan) return undefined;
    const need = this.need();
    if (need.points <= 0) return undefined;
    const s = this.state(need.points, new Set(), new Set());
    if (s.furnaces.length > 0) return `the output of my furnace first (${need.points} points wanted)`;
    const c = chooseOffer({ points: need.points, critical: plan.critical() }, mendOffers(planState(s, this.chore.cap()), { oreRisky: true }), { trips: plan.trips() });
    const b = c.best;
    if (!b) return undefined;
    const other = c.ranked.filter((x) => x !== b).slice(0, 3).map((x) => `${x.what} (${x.no ?? ppmWords(x.rate)})`);
    return `${b.what} (${ppmWords(b.rate)}; ${secondsWords(b.seconds)} for ${Math.round(b.points)} of ${need.points} points)${other.length ? `; passed over: ${other.join(', ')}` : ''}`;
  }

  async run(): Promise<MendReport> {
    try {
      const r = await this.work();
      this.endWith(mendResult(r, this.aborted));
      return r;
    } catch (e) {
      this.endWith(errorResult(e));
      throw e;
    }
  }

  private async work(): Promise<MendReport> {
    const d = this.d;
    const before = d.pieces();
    const first = mendNeed(before, this.want);
    if (first.queue.length === 0) {
      const has = before.filter((p) => p.mending && (!this.want || pieceIs(p.name, this.want)));
      const why = this.want ? (has.length ? `the ${this.want} is mended (${has.map((p) => `${p.left}/${p.max}`).join(', ')})` : `no ${this.want} with Mending carried, worn or held`) : has.length ? 'every Mending piece is mended' : 'nothing with Mending carried, worn or held';
      return { line: `mend: ${why}`, uses: 0, steps: [], why };
    }
    const tried = new Set<string>();
    const opened = new Set<string>();
    const steps: string[] = [];
    let why: string;
    /** The last refusal of the hand in a step that mended nothing. */
    let cause: string | undefined;
    /** why the post ended (dawn, a bound, a flight): the job's end. */
    let postEnd: string | undefined;
    /** Track RF21: what the job's trip to the Nether left in the chests at home (its words), for the end line. */
    let left: string | undefined;
    // Track RF19: a typed job that adopts a trip under way leaves the hand to the trip until it is over (the trip's stay
    // holds its own piece), then takes it
    let handTaken = false;
    const takeHand = async (): Promise<void> => {
      handTaken = true;
      d.hand.want = this.want;
      d.hand.job = true;
      await d.hand.stage?.();
    };
    try {
      if (!(!this.chore && d.netherRunning?.())) await takeHand();
      for (;;) {
        if (this.aborted) {
          why = `stopped (${this.aborted})`;
          break;
        }
        if (d.now() - this.startedAt > this.minutes * 60_000) {
          why = `the ${this.minutes}-minute bound`;
          break;
        }
        const need = this.need();
        if (need.points <= 0) {
          why = this.chore?.until !== undefined ? `the ${this.want ?? 'piece'} has the uses it needs` : this.want ? `the ${this.want} is mended` : 'every Mending piece is mended';
          break;
        }
        // Track RF19: a trip to the Nether under way (RC19: the chore's, started 11 s before a typed `!mend`, which took the
        // body for a smelt, cut the trip's walk and counted it +0) is the typed job's step: waited for and counted
        const adopt = !this.chore && !tried.has('nether') && d.nether !== undefined && d.netherRunning?.() === true;
        if (adopt) this.chosenFrom = undefined;
        const chosen: MendStep | { kind: 'none'; why: string } = adopt ? { kind: 'nether', portal: { x: 0, y: 0, z: 0 }, minutes: 0, xp: 0, adopt: true } : this.choose(need.points, tried, opened);
        if (chosen.kind === 'none') {
          why = chosen.why;
          break;
        }
        let step: MendStep = chosen;
        // Track RF17 (F3): what was chosen and over which offers, in one line (the chat stays terse)
        if (this.chosenFrom) d.log?.info(`mend: ${choiceLine(this.chosenFrom.s, step, this.chosenFrom.plan)}`);
        if (step.kind === 'smelt' || step.kind === 'cook') {
          // Track RF9 (W9): no more in than the time left smelts
          // (Track SB1: at the rate of the cooker it will use: a blast furnace or a smoker smelts twice as many)
          const fit = smeltFit(step.n, this.minutes * 60_000 - (d.now() - this.startedAt), mendItemMs(this.fastPart().fast, step.kind === 'smelt' ? step.item : undefined));
          if (fit < 1) {
            d.log?.info(`mend: too little of the ${this.minutes}-minute bound left to smelt`);
            why = `the ${this.minutes}-minute bound`;
            break;
          }
          if (fit < step.n) {
            d.log?.info(`mend: ${fit} of ${step.n} ${step.kind === 'smelt' ? step.item : 'raw food'} smelt in the time left`);
            const { fuelHome, ...rest } = step;
            const more = fuelHome === undefined ? 0 : Math.max(0, fit - (step.n - fuelHome));
            step = { ...rest, n: fit, ...(more > 0 ? { fuelHome: more } : {}) };
          }
        }
        const u0 = usesOf(d.pieces());
        const key = stepKey(step);
        d.hand.refusal = undefined;
        let n = 0;
        let what: string | undefined;
        /** Track RF9 (W9): what a smelt step took out of the furnace (its experience comes with that). */
        let taken: number | undefined;
        /** Track RF18 (F4): the step's uses as the step itself counted them (the Nether trip's), else the pieces' change. */
        let stepUses: { n: number; line: string } | undefined;
        if (step.kind === 'collect') {
          opened.add(`${step.at.x},${step.at.y},${step.at.z}`);
          this.phase = `the output of the furnace at ${step.at.x} ${step.at.y} ${step.at.z}`;
          const c = await d.collect(step.at);
          n = typeof c === 'number' ? c : c.n;
          what = typeof c === 'number' ? undefined : c.what;
        } else if (step.kind === 'post') {
          // stand at the post until dawn, the bounds, a flight, the time bound, mended, or stopped
          this.phase = `at the post (${step.at}) by night`;
          const stop = (): string | undefined => {
            if (this.aborted) return `stopped (${this.aborted})`;
            if (d.now() - this.startedAt > this.minutes * 60_000) return `the ${this.minutes}-minute bound`;
            if (this.need().points <= 0) return 'mended';
            return undefined;
          };
          const r = d.stand ? await d.stand(stop) : { kills: 0, why: 'no post', ms: 0 };
          n = r.kills;
          tried.add(key);
          postEnd = r.why === 'mended' ? undefined : `the post: ${r.why}`;
          d.log?.info(`mend: the post ended after ${Math.round(r.ms / 1000)} s: ${r.why}`);
        } else if (step.kind === 'fish') {
          // Track XP1: fishing, until the step's count, the need met, the bound or stopped
          const stop = (): boolean => this.aborted !== undefined || d.now() - this.startedAt > this.minutes * 60_000 || this.need().points <= 0;
          this.phase = `fishing at the water by ${step.stand.x} ${step.stand.y} ${step.stand.z}`;
          const r = d.fish ? await d.fish(step, stop) : { n: 0, why: 'no fishing here' };
          n = r.n;
          d.log?.info(`mend: fishing ended: ${r.why}`);
          if (n <= 0) cause = r.why;
        } else if (step.kind === 'nether') {
          // Track NQ1: the trip runs as a job of its own (tasks/process/nether-trip.ts); the chore hands the body to it
          this.phase = 'a trip to the Nether for quartz';
          const r: Awaited<ReturnType<NonNullable<MendJobDeps['nether']>>> = d.nether ? await d.nether(step, () => this.aborted !== undefined || d.now() - this.startedAt > this.minutes * 60_000) : { n: 0, why: 'no trip' };
          n = r.n;
          if (r.uses !== undefined && r.usesLine !== undefined) stepUses = { n: r.uses, line: r.usesLine };
          tried.add(key);
          d.log?.info(`mend: the Nether trip: ${r.why}`);
          left = r.left;
          if (r.own) postEnd = r.why;
          if (!handTaken && !r.own) await takeHand(); // (Track RF19: the trip adopted is over: the job's hand now)
        } else {
          if (step.kind === 'smelt' && step.from === 'home') {
            this.phase = `${step.n} ${step.item} out of the chests at home`;
            const got = await d.withdraw(step.item, step.n);
            if (got <= 0 || this.aborted) {
              tried.add(key);
              continue;
            }
          }
          // Track RF9 (W10): the fuel the carried fuel does not cover, out of the chests at home first
          if ((step.kind === 'smelt' || step.kind === 'cook') && step.fuelHome && d.withdrawFuel) {
            this.phase = `fuel out of the chests at home`;
            const now = await d.withdrawFuel(step.fuelHome);
            if (this.aborted) continue;
            if (now <= 0) {
              d.log?.info('mend: the chests at home gave no fuel');
              tried.add(key);
              continue;
            }
          }
          const cmd = stepCommand(step)!;
          const name = step.kind === 'smelt' ? 'smelt' : step.kind === 'cook' ? 'cook' : 'mine';
          const c0 = step.kind === 'smelt' ? (d.carried().get(step.item) ?? 0) : step.kind === 'cook' ? d.rawFood() : 0;
          const product = step.kind === 'smelt' ? smeltedOf(step.item) : undefined;
          const p0 = product ? (d.carried().get(product) ?? 0) : 0;
          this.phase = `!${cmd}`;
          // (Track RF17, F5: the step also ends once the pieces have what the job wanted: a smelt pays as it goes)
          const last = await d.run(cmd, name, MEND_STEP_MS, () => this.aborted !== undefined || d.now() - this.startedAt > this.minutes * 60_000 || this.need().points <= 0);
          n = step.kind === 'smelt' ? c0 - (d.carried().get(step.item) ?? 0) : step.kind === 'cook' ? c0 - d.rawFood() : Number(/(\d+)\/\d+/.exec(last ?? '')?.[1] ?? 0);
          if (product) taken = Math.max(0, (d.carried().get(product) ?? 0) - p0);
          if (step.kind === 'smelt' && n > 0) this.chore?.spent(n);
          d.log?.info(`mend: !${cmd}: ${last ?? 'no reply'}`);
        }
        const gained = stepUses?.n ?? usesOf(d.pieces()) - u0;
        if (n > 0 || step.kind === 'post') steps.push(stepDone(step, n, what, taken));
        if (n <= 0 || gained <= 0) tried.add(key);
        // a step that paid nothing: the hand's last refusal says why (`not held: a zombie 5 blocks off with a clear way to me`)
        // (read through a function: the step's awaits set it, which the narrowing above does not see)
        const refused = gained <= 0 ? refusalOf(d.hand) : undefined;
        if (refused) cause = refused;
        // Track RF9 (W9): a smelt that took nothing out paid no experience yet
        else if (gained <= 0 && n > 0 && taken === 0) cause = 'nothing came out of the furnace yet (its experience comes with the output)';
        // Track RF9 (W8): an empty furnace is no source: no line of its own (the collect said it held nothing)
        // (Track RF18, F4: a Nether trip's step says the trip's own count and words: `+204 uses (netherite_pickaxe +179, ...)`)
        if (step.kind !== 'collect' || n > 0) d.log?.info(`mend: ${stepDone(step, n, what, taken)}: ${stepUses ? stepUses.line : `+${gained} uses`}${refused ? ` (${refused})` : ''}`);
        if (postEnd) {
          why = postEnd;
          break;
        }
      }
    } finally {
      await d.hand.unstage?.();
      d.hand.want = undefined;
      d.hand.job = false;
      this.phase = 'done';
    }
    const after = d.pieces();
    const uses = usesOf(after) - usesOf(before);
    const gain = gainLine(first.queue, after, before);
    // nothing mended: the line names the cause (the hand's refusal, or that the steps paid experience the piece never got)
    // (no step at all: the stop reason says why)
    const zero = cause ?? (steps.length ? 'no orb reached a Mending piece in the hand or worn' : undefined);
    const none = uses > 0 || !zero ? '' : ` (uses gained 0: ${zero})`;
    const went = d.went?.(this.startedAt);
    const backIn = this.backIn();
    // (Track RF21: and what its trip left at home: RC21's line after `!stop` said nothing of the elytra)
    return { line: `mend: ${gain || 'nothing mended'}${none} in ${jobTime(d.now() - this.startedAt)}${steps.length ? `: ${steps.join(', ')}` : ''}; stopped: ${why}${left ? `; ${left}` : ''}`, uses, steps, why, ...(went ? { went } : {}), ...(backIn !== undefined ? { backIn } : {}) };
  }
}

// ---- the chore ---------------------------------------------------------------------------------------------------

/** The Mending piece the chore is for: one at or under MEND_CHORE_SHARE of its uses (worst share first), or undefined. */
export function choreLow(pieces: readonly MendPiece[]): MendPiece | undefined {
  return mendQueue(pieces).find((p) => p.left / p.max <= MEND_CHORE_SHARE);
}

/** What the chore reads (chat/commands-mend.ts wires the bot; unit tests pass fakes). */
export interface MendChoreDeps {
  /**
   * (`active`: Track RF10 (W7), another chore at work keeps the body: the chore waits for it; Track XP1 (round 10, F6):
   * any process at work does, and `find`: a walk home not yet ended)
   */
  processes: Pick<ProcessManager, 'userProcesses'> & Partial<Pick<ProcessManager, 'active' | 'find'>>;
  settings: { get(k: 'autoMend'): boolean };
  /** By day (the chores' clock). */
  isDay(): boolean;
  home(): Vec3 | undefined;
  /**
   * Track RF23: where the body stands against the home area (HomeLogistics.area: the home point's reach and the known home
   * containers' and anvil's; Track M15 (F5) made it round the containers first); without it the home point's reach.
   */
  homeArea?(): HomeAreaLook | undefined;
  position(): Vec3;
  /**
   * What keeps the chore from the body: its line, or undefined. Track RF12 (F2): a hostile within MEND_CHORE_HOME that can
   * reach the bot or hurt it from where it is (tasks/mend-threat.ts choreThreat); `pending`: one whose way is not known yet
   * and not near: the chore does not start for it, a pass under way goes on. A plain line is a threat.
   */
  threat(): ChoreThreatLine;
  /** Not held by a test save or a respawn. */
  idle?(): boolean;
  pieces(): MendPiece[];
  /** A typed `!mend` job runs. */
  busy(): boolean;
  /** A job with the chore's sources (MendJob with `chore`). */
  job(chore: { cap(): number; spent(n: number): void }): MendJob;
  /** Stop what the job runs (the walk, the furnace). */
  cancel(): void;
  /**
   * Track K9 (decision 0121 addendum, carry or park): a set-aside Mending piece a build's upkeep put into the home chests
   * (nothing mends it at a build site), by item name, while the chests hold one; undefined: none.
   */
  parked?(): string | undefined;
  /** Track K9: take that piece back out of the home chests (the most worn Mending one); true when it is carried. */
  bringBack?(name: string, cancelled: () => boolean): Promise<boolean>;
  now?(): number;
  log?: { info(m: string): void; warn(m: string): void };
}

/**
 * Track RF19: `!mend stop` holds the chore off this long (ms), or until the next typed `!mend` (RC19: 8 s after a
 * `!mend stop` the chore started a trip to the Nether again).
 */
export const MEND_STOP_HOLD_MS = 10 * 60_000;
/** Track RF19: `!mend status`'s reason while a `!mend stop` holds the chore off. */
const HOLD_WHY = 'held by !mend stop';

/** Track RF12: `!mend status`'s reason while a hostile keeps the chore off (`not now: a zombie 9 blocks off ...`). */
const THREAT_WHY = 'not now: ';

/**
 * autoMend (auto, PRIORITY.chore, default off): by day, no user process, the bot in the home area (Track RF23:
 * tasks/home-area.ts), no hostile within MEND_CHORE_HOME that can reach it, a Mending piece at or under MEND_CHORE_SHARE of its uses and the hour's bound not reached: a `!mend` job with
 * the cheap sources only (the furnace outputs where the cooker looks, a smelt of raw metal out of the chests at home in
 * reach), never the ore near or the post. A pass that mended nothing waits MEND_CHORE_BACKOFF_MS.
 */
export class MendChore extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'mend';
  private run0: MendJob | undefined;
  private lastCheck = -Infinity;
  nextTry = -Infinity;
  readonly ledger = new HourLedger();
  readonly stats = { started: 0, finished: 0, uses: 0 };
  last: MendReport | undefined;
  lastWhy = '';
  private readonly d: MendChoreDeps;

  constructor(d: MendChoreDeps) {
    super();
    this.d = d;
    this.persistent = true;
  }

  private now(): number {
    return (this.d.now ?? (() => performance.now()))();
  }

  get priority(): number {
    return PRIORITY.chore;
  }

  get running(): boolean {
    return this.run0 !== undefined;
  }

  /** The pass running now. */
  get current(): MendJob | undefined {
    return this.run0;
  }

  override wants(): boolean {
    const d = this.d;
    if (this.run0) {
      const t = d.threat();
      return d.isDay() && !cutsPass(t);
    }
    const now = this.now();
    if (now - this.lastCheck < 1000 || now < this.nextTry) return false;
    this.lastCheck = now;
    if (!d.settings.get('autoMend')) return false;
    // Track RF19: held off by `!mend stop` (Track RF20, F7: `!mend status` reads the hold itself, holdWhy)
    if (now < this.heldUntil) return false;
    if (!d.isDay() || d.busy() || d.processes.userProcesses().length > 0 || !(d.idle?.() ?? true)) return false;
    const home = d.home();
    if (!home) {
      this.lastWhy = 'no home set';
      return false;
    }
    const low = choreLow(d.pieces());
    // Track K9: with none carried, a piece the upkeep parked at home is taken back first
    const back = low ? undefined : d.parked?.();
    // Track RF23 (Track M15, F5 first): the home area (tasks/home-area.ts), the rule every home chore starts by; out of it
    // with a piece to mend the chore says why once (the log, `!mend status`)
    const here = choreHere(choreArea(d.homeArea?.(), home, d.position()), this.lastWhy, !!low || !!back);
    this.lastWhy = here.why;
    if (here.said) d.log?.info(`mend chore: ${here.said}`);
    if (!here.here) return false;
    if (!low && !back) {
      this.lastWhy = `no Mending piece at or under ${Math.round(MEND_CHORE_SHARE * 100)} % of its uses`;
      return false;
    }
    // Track RF12 (F2): a hostile that can reach the bot (or shoot it) keeps the chore off, and the chore says why once (the
    // log, `!mend status`). Track RF42: one whose way is not known yet holds it the same way, the reason naming the mob
    // waited for (before: the last reason kept, saying nothing; tasks/mend-threat.ts choreStart). (Asked once a piece needs
    // it: no line for a mob while nothing is to mend.)
    const t = d.threat();
    if (t) {
      const why = typeof t === 'string' ? t : t.why;
      if (!this.lastWhy.startsWith(THREAT_WHY)) d.log?.info(`mend chore: not now: ${why}`);
      this.lastWhy = `${THREAT_WHY}${why}`;
      return false;
    }
    if (this.lastWhy.startsWith(THREAT_WHY)) this.lastWhy = '';
    // Track RF10 (W7): another chore at work (the home chore reading the chests) keeps the body until it is done. Track
    // XP1 (round 10, F6): any process at work does, whatever its rank: the walk home after a fight (ranked under the
    // chores) was taken 0.24 s into it, twice. A walk home not yet ended (waiting for the body or its ground) keeps it too:
    // the chore asks again when it is over, no timer
    const other = d.processes.active;
    if (other && other !== this && !(other.idle?.() ?? false)) return false;
    if ((d.processes.find?.('home') ?? []).some((p) => !p.done)) return false;
    const job = d.job({ cap: () => this.ledger.left(this.now()), spent: (n) => this.ledger.add(this.now(), n) });
    // the hour's bound ends the smelts; Track XP1: a chore that chooses by time has other sources (fishing, the ore near)
    if (this.ledger.left(now) <= 0 && !job.chore?.plan) {
      this.lastWhy = `the bound of ${MEND_CHORE_ITEMS_HOUR} items smelted in the last hour`;
      this.nextTry = now + 60_000;
      return false;
    }
    // Track RF10 (W7): no source at hand (a piece parked at home is a pass of its own): the body is not taken
    const none = back ? undefined : job.noSource();
    if (none) {
      if (this.lastWhy !== none) d.log?.info(`mend chore: the ${low!.name} at ${low!.left}/${low!.max}: not now: ${none}`);
      this.lastWhy = none;
      this.nextTry = now + Math.min(job.backIn() ?? MEND_CHORE_BACKOFF_MS, MEND_CHORE_BACKOFF_MS); // (Track RF12, W3)
      return false;
    }
    const plan = job.planLine();
    if (plan) d.log?.info(`mend chore: ${plan}`);
    this.run0 = job;
    this.bring = back;
    this.stats.started++;
    this.lastWhy = '';
    d.log?.info(low ? `mend chore: the ${low.name} at ${low.left}/${low.max}` : `mend chore: the ${back} set aside in the chests at home: taking it back to mend it`);
    return true;
  }

  /** Track K9: the parked piece the pass takes back out of the home chests first. */
  private bring: string | undefined;

  protected run(t: number): void {
    const job = this.run0;
    if (job?.phase !== 'starting') return;
    const bring = this.bring;
    this.bring = undefined;
    const d = this.d;
    const first = async (): Promise<void> => {
      if (!bring || !d.bringBack) return;
      job.phase = `the ${bring} out of the chests at home`;
      const ok = await d.bringBack(bring, () => this.run0 !== job || job.aborted !== undefined);
      d.log?.info(`mend chore: the ${bring} ${ok ? 'taken back out of the chests at home' : 'not taken back (none in the chests at home)'}`);
    };
    void first().then(() => job.run()).then(
      (r) => {
        if (this.run0 !== job) return;
        this.end(job, r);
      },
      (err: unknown) => {
        this.d.log?.warn(`mend chore: ${err instanceof Error ? err.message : String(err)}`);
        if (this.run0 === job) this.end(job, undefined);
      },
    );
    void t;
  }

  private end(job: MendJob, r: MendReport | undefined): void {
    this.run0 = undefined;
    this.last = r;
    this.stats.finished++;
    const gained = (r?.uses ?? 0) > 0;
    if (r) this.stats.uses += r.uses;
    // a pass cut short (a command, a fight, the night) is asked again soon; one that mended nothing waits; Track RF12 (W3):
    // one that left a furnace smelting comes back when its output is ready (not before)
    const back = r?.backIn;
    this.nextTry = this.now() + (back !== undefined && !job.aborted ? Math.min(back, MEND_CHORE_BACKOFF_MS) : gained || job.aborted ? 1000 : MEND_CHORE_BACKOFF_MS);
    this.d.log?.info(`mend chore: ${r ? r.line : 'error'}`);
    this.yieldControl();
  }

  protected halt(): void {
    const job = this.run0;
    if (job && !job.aborted) job.aborted = 'the chore was pre-empted';
    this.d.cancel();
  }

  protected override reset(): void {
    if (this.run0) this.run0.aborted = 'stopped';
  }

  /** Stop the running pass (a typed `!mend`). */
  drop(): void {
    if (this.run0) this.run0.aborted = 'a typed !mend';
  }

  /** Track RF19: no pass before this time (ms, the chore's clock): `!mend stop`'s hold. */
  heldUntil = -Infinity;

  /** Track RF19: `!mend stop`: the pass under way ends and none starts for `ms`. */
  holdOff(ms: number): void {
    if (this.run0) this.run0.aborted = '!mend stop';
    this.heldUntil = this.now() + ms;
  }

  /** Track RF19: a typed `!mend` ends the hold. */
  unhold(): void {
    this.heldUntil = -Infinity;
  }

  /**
   * Track RF20 (F7): `!mend status`'s reason while `!mend stop` holds the chore off, for the hold's whole time, from the
   * hold itself (RC20: after a `!mend stop` the status said the reason of the last check, `the night's fights at home ...
   * pay the most now`, three times in 2 minutes: the chore backing off after its pass never looked at the hold); undefined:
   * no hold.
   */
  holdWhy(): string | undefined {
    const left = this.heldUntil - this.now();
    return left > 0 ? `${HOLD_WHY} for ${plural(Math.ceil(left / 60_000), 'more minute')}` : undefined;
  }

  status(): ProcessStatus {
    return { line: this.run0 ? `mend chore: ${this.run0.phase}` : 'mend (auto)' };
  }

  /** `autoMend on, running: !smelt raw_iron 16; 16 of 32 items this hour` for `!mend status`. */
  line(): string {
    const on = this.d.settings.get('autoMend');
    const used = this.ledger.used(this.now());
    const why = this.holdWhy() ?? this.lastWhy;
    return `autoMend ${on ? 'on' : 'off'}${this.run0 ? `, running: ${this.run0.phase}` : ''}${used ? `; ${used} of ${MEND_CHORE_ITEMS_HOUR} items this hour` : ''}${on && why ? ` (${why})` : ''}`;
  }
}

// ---- Track XP2: the mend a trip runs before its flight ------------------------------------------------------------------

export interface TripMendOptions {
  /** The status line (`mending the elytra first, then flying to cave_end`). */
  label: string;
  /** One run of the mend (a MendJob to the trip's uses); `alive` false: the job stops. Resolves with its report. */
  begin(alive: () => boolean): Promise<MendReport>;
  /** Ends the step that runs now (the walk to the bank, the cast): a pause or a stop. */
  cancel(): void;
  /** The uses of the elytra now (the watchdog's progress: a catch mends some). */
  uses?(): number;
}

/** How a trip's mend ended: its report (the last run's when it was stopped), or why it was stopped. */
export interface TripMendEnd {
  ok: boolean;
  report?: MendReport;
  reason?: string;
}

/**
 * Track XP2 (decision 0110 addendum): the mend a trip runs before its flight, as one of the trip's steps (a user
 * process, as its walk and its flight are). Survival takes the body from it as from a walk: the job stops, and runs again
 * from where the body stands when the body comes back (the elytra's need is the trip's uses, so it goes on where it was).
 * A stop of the trip or of the process ends it (`result`: not ok).
 */
export class TripMendProcess extends BaseProcess {
  readonly name = 'tripmend';
  readonly kind = 'user' as const;
  readonly result: Promise<TripMendEnd>;
  private resolve!: (e: TripMendEnd) => void;
  private running: Promise<unknown> | undefined;
  private last: MendReport | undefined;
  private readonly o: TripMendOptions;

  constructor(o: TripMendOptions) {
    super();
    this.o = o;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    const go = async (): Promise<void> => {
      // (a run a pause stopped ends first: one job at a time)
      if (this.running) await this.running;
      if (t !== this.token || this.done) return;
      const p = this.o.begin(() => t === this.token && !this.done);
      this.running = p.catch(() => undefined);
      try {
        const r = await p;
        this.last = r;
        if (t !== this.token || this.done) return; // paused: the resume runs it again; stopped: onStopped said so
        this.finish();
        this.resolve({ ok: true, report: r });
      } catch (e) {
        if (t !== this.token || this.done) return;
        this.finish();
        this.resolve({ ok: false, reason: e instanceof Error ? e.message : String(e) });
      }
    };
    void go();
  }

  protected halt(): void {
    this.o.cancel();
  }

  protected override onStopped(reason: StopReason): void {
    this.resolve({ ok: false, reason, ...(this.last ? { report: this.last } : {}) });
  }

  stallSignal(): { value: number } | undefined {
    const u = this.o.uses?.();
    return u === undefined ? undefined : { value: u };
  }

  status(): ProcessStatus {
    return { line: this.o.label };
  }
}
