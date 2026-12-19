// decision 0121, docs/dev/flight-kit.md "Renewing an elytra at an anvil": a worn elytra (or another carried item)
// renewed at an anvil, as processes (the shape of the elytra on hand):
//
// - planRepair (pure): the operation the bot would pay for: the item's repair material (phantom membranes for an elytra)
//   when there is any (it spends no second item), else a combine with a second one; the base of a combine is the piece
//   whose enchantments the other lacks (skills/items/anvil.ts chooseBase); refused before anything moves when there is
//   nothing to gain, it would be too expensive, the levels are short, or it would be the item's last renewal (the next one
//   would cost 40 levels or more: the reply says the penalty and the next cost first; `last` pays it anyway).
// - RepairJob: the plan, then the means (membranes out of the carried boxes or the chests at home: Supply.ensure; a second
//   elytra out of a carried box or the chests at home: the elytra controller's own source), the plan again on what is now
//   carried, the walk to the anvil, a worn elytra taken off, the operation (skills/items/anvil-use.ts), the result put on
//   again where it was (on the back, or carried in the slot of the base).
// - RepairProcess (user, `!repair`).
// - RepairChore (auto, PRIORITY.chore, `autoRepair`, default off): by day, idle in the home area (Track RF23:
//   tasks/home-area.ts; out of it with work due, `not here: ...` in its status), no hostile
//   within REPAIR_THREAT that can reach the bot or shoot it (Track RP1), an anvil within ANVIL_NEAR, the elytra at hand
//   under ELYTRA_LOW_USES uses over its worn limit, without Mending (a Mending elytra is mended with experience:
//   tasks/process/mend.ts, which never raises the penalty),
//   phantom membranes to hand and the levels: the membranes only (a combine spends an elytra: the owner's call), never the
//   last renewal. A pass that changed nothing waits REPAIR_BACKOFF_MS.
// - RepairController.tripHint: the takeoff's refusal for the elytra (chat/commands-fly.ts spareFor) offers `!repair` when
//   the renewal it would pay covers the trip.
// - Track K9 (decision 0121 addendum): RepairController.upkeep, the upkeep decision by time (skills/items/upkeep.ts) at a
//   job's natural point (a build's start and its fetch rounds at home): the elytra for the trips the job still expects
//   (renewed with membranes when that costs the job less time than walking the trips, a Mending one too), a set-aside
//   tool for its digs (renewed with its material, or two set-aside ones combined). With autoRepair off it does nothing.
//   The chore says once when an anvil near home would let it renew the elytra.
// - Track K10 (decision 0121 addendum 2): `!repair` from wherever the bot is (RepairController.fromAnywhere). The means
//   are what the storage index knows at home, boxed included, in reach or not, and the anvil is one within ANVIL_NEAR of
//   the bot, else of home, else one seen or remembered (the world cache's marks) within ANVIL_SEEN of the bot
//   (findAnvil). When the means are at home and the bot is not, or the anvil is by home beyond ANVIL_WALK, the job ends
//   asking for the trip home (reason `travel`, nothing moved); the controller says the trip with its price (flown or
//   walked, the seconds), makes it the way `!goto` goes (flown when the kit covers it) and runs the job again there. The
//   chore and the upkeep never travel (their stop is priced where the bot stands), and the upkeep's job is given up when
//   it runs past twice its priced stop and UPKEEP.overrunS (a build is never held longer than the decision priced it). A
//   second elytra remembered at home that is not there, or does not fit, is said, and the next way is chosen.
// - Track K11 (decision 0121 addendum 3): a renewal's penalty lasts. A piece with no renewal left is said as such before
//   anything moves (spentWhy); `!repair` on a Mending piece above half is refused with what mends it and the time
//   (mendFirstWhy; `anyway` renews it, `last` too); the last renewal's refusal says how to spend it; the upkeep's own
//   jobs pass `anyway` (its decision renews only when a trip needs the piece) and say once a job a last renewal it keeps.
// - Track EL1 (decision 0121 addendum 6): a Mending elytra goes to an anvil only as a last resort (mendingLastResort):
//   the chore and the upkeep never while autoMend or mendOnTheWay keeps it up, nor while it is over its worn limit, and
//   never its last renewal; a typed `!repair` on one kept up is refused with what mends it unless `anyway` (K9's "the
//   anvil is quicker than experience" above is gone: the owner's elytra spent five of its six renewals that way). The
//   spare pass (`repairSpares`, default off, inside the chore): a worn spare elytra without Mending, carried or in the
//   chests at home with its wear known (skills/supply/elytra.ts wornSpares), renewed with membranes at an anvil
//   (planSpare, SpareJob), else two plain ones joined in the crafting grid (no levels); what it took out goes back into
//   the chests; no anvil: one line, nothing done (the bot never places one).
// - Track RP1 (decision 0121 addendum 7, Realm check 22): the chore counts a hostile as the mend chore does
//   (tasks/mend-threat.ts choreThreat within REPAIR_THREAT: one with a way to the bot, or a shooter with a line; drowned
//   penned in water under the home floor held it off for good and cut a pass short of the chest); a pass under way goes
//   on past a hostile whose way is not known yet. Work the chore planned is dropped when its setting is turned off or a
//   `!stop` came (dropWhy), and planned again afresh. A worn spare at home out of reach is said so and looked at again
//   soon. `!repair` on a full Mending elytra says it needs nothing.
import type { Vec3 } from '../../connection/types.ts';
import type { RuntimeSettings } from '../../config/settings.ts';
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemStack } from '../../world/types.ts';
import type { NearWalk } from '../../skills/nav/nearway.ts';
import { checkOp, chooseBase, combineOp, materialOp, mendFirst, minCost, penaltyLine, pieceOf, pieceText, renewalsLeft, renewalsWord, repairMaterials, TOO_EXPENSIVE, unitsNeeded, type AnvilOp, type AnvilPiece, type OpRefusal } from '../../skills/items/anvil.ts';
import type { AnvilOutcome, AnvilUse } from '../../skills/items/anvil-use.ts';
import { covers, ELYTRA, ELYTRA_LOW_USES, sameWear, wearOf, wornSpares, type ElytraNeed, type ElytraState, type WornSpare } from '../../skills/supply/elytra.ts';
import { combinedDamage, maxDurability } from '../../skills/survival/tools.ts';
import { USES_PER_XP } from '../../skills/survival/mend.ts';
import { MEND_DEFAULT_MIN } from './mend.ts';
import { askLine, decideDigs, decideElytra, decidePark, decisionLog, doneLine, elytraHand, flySeconds, keepLine, parkLine, rocketHold, rocketsKeep, tripsWith, UPKEEP, usableTool, walkSeconds, type Means, type ParkItem, type ToolHand } from '../../skills/items/upkeep.ts';
import { elytraMax, elytraWornLimit, isElytra, isFireworksBox, ROCKET } from '../../skills/fly/kit.ts';
import { BaseProcess, PRIORITY, type ProcessManager, type ProcessStatus, type StopReason } from './manager.ts';
import { cutsPass, NOT_NOW, type ChoreThreatLine } from '../mend-threat.ts';
import { choreArea, choreHere, NOT_HERE } from '../home-area.ts';
import type { HomeAreaLook } from '../../skills/home/reach.ts';

import { plural } from '../../chat/style.ts';
/** An anvil this near the bot is walked to (blocks); Track K10: or this near home. */
export const ANVIL_NEAR = 24;
/** Track K10: an anvil (or home) farther than this from the bot: the trip home first (a near walk is bounded: nav/nearway.ts). */
export const ANVIL_WALK = 48;
/** Track K10: an anvil seen or remembered (the world cache's marks) within this of the bot is used too. */
export const ANVIL_SEEN = 48;
/** A hostile this near that can reach the bot or shoot it (tasks/mend-threat.ts choreThreat): the chore does not start. */
export const REPAIR_THREAT = 16;
/** After a chore's pass that changed nothing, or a refusal (ms). */
export const REPAIR_BACKOFF_MS = 10 * 60_000;
const CHECK_MS = 1000;
const WINDOW_ARMOR = 120;

export type RepairMode = 'membranes' | 'combine';

export interface RepairAsk {
  /** `elytra` or another item with durability. */
  item: string;
  mode?: RepairMode;
  /** Pay for the item's last renewal (after it every operation would be too expensive). */
  last?: boolean;
  /**
   * Track K11: renew a Mending piece above half too (`!repair <piece> anyway`; `last` implies it). Without it such a piece
   * is refused with what mends it: a renewal raises the penalty for good, experience does not. The upkeep sets it (its
   * decision renews only when a trip needs the piece now).
   */
  anyway?: boolean;
  /** Track K9 (the upkeep decision): the target in this player slot, not the most worn of the item. */
  slot?: number;
  /** Track K9: a combine with the piece in this player slot only. */
  with?: number;
  /** Track K9: at most this many units of the repair material (a tool's: only what the job's digs need). */
  units?: number;
  /** Track K9: this anvil (one near home the upkeep found), not the nearest within ANVIL_NEAR of the bot. */
  anvil?: Vec3;
  /**
   * Track K10: the job may end asking for the trip home first (reason `travel`): the means at home count in reach or not.
   * Only `!repair` (RepairController.fromAnywhere) sets it; the chore and the upkeep stay where they are.
   */
  trip?: boolean;
}

/** A second piece to combine with, and where it is. */
export interface Spare {
  piece: AnvilPiece;
  /** Player slot (carried loose) or a carried box (`box`: its slot and the slot inside). */
  slot?: number;
  box?: { slot: number; inBox: number };
}

export interface RepairInput {
  target: AnvilPiece;
  /** The material and the units of it to hand (carried, in the carried boxes, in the chests at home when allowed). */
  material?: { name: string; have: number };
  spares: readonly Spare[];
  levels: number | undefined;
  mode?: RepairMode;
  last?: boolean;
}

export type RepairPlan =
  | { ok: true; op: AnvilOp; kind: 'material'; units: number }
  | { ok: true; op: AnvilOp; kind: 'combine'; spare: Spare; base: 'target' | 'spare'; why: string }
  | { ok: false; kind: OpRefusal['kind'] | 'no_means'; why: string; op?: AnvilOp };

const itemWord = (name: string): string => name.replace(/^minecraft:/, '').replace(/_/g, ' ');

/** One way round of a combine with one second piece. */
interface Cand {
  spare: Spare;
  op: AnvilOp;
  base: 'target' | 'spare';
  why: string;
  refusal?: OpRefusal;
}

/** The operation to pay for, or why none (see the file comment). */
export function planRepair(i: RepairInput): RepairPlan {
  const t = i.target;
  const word = itemWord(t.name);
  const matWord = i.material ? itemWord(i.material.name) : undefined;
  if (i.mode !== 'combine' && i.material && i.material.have > 0) {
    const op = materialOp(t, i.material.name, i.material.have);
    if (!op) return { ok: false, kind: 'nothing', why: `nothing to gain: the ${word} is at ${t.left}/${t.max}` };
    const r = checkOp(op, i.levels, { last: i.last === true });
    return r ? { ok: false, kind: r.kind, why: r.why, op } : { ok: true, op, kind: 'material', units: op.units ?? 0 };
  }
  // Track K10: the short case said plainly: what to get (the means are counted carried, boxed and in the chests at home)
  const mats = matWord ? (matWord.endsWith('s') ? matWord : `${matWord}s`) : undefined;
  if (i.mode === 'membranes') return { ok: false, kind: 'no_means', why: mats ? `no ${mats} carried, boxed or in the chests at home: get more ${mats}` : `no repair material for the ${word}` };
  if (i.spares.length === 0) {
    if (i.mode === 'combine') return { ok: false, kind: 'no_means', why: `no second ${word} to combine with (carried, boxed or in the chests at home): give me one` };
    return { ok: false, kind: 'no_means', why: mats ? `no ${mats} and no second ${word} to combine with (carried, boxed or in the chests at home): get more ${mats}, or give me a second ${word}` : `the ${word} has no repair material I know and no second ${word} to combine with (carried, boxed or in the chests at home): give me a second ${word}` };
  }
  if (t.left >= t.max && i.spares.every((s) => s.piece.enchants.every((e) => t.enchants.some((f) => f.id === e.id && f.lvl >= e.lvl)))) return { ok: false, kind: 'nothing', why: `nothing to gain: the ${word} is at ${t.left}/${t.max}` };
  // both ways round for each second piece: the same uses and enchantments, different levels (chooseBase says why)
  const cands: Cand[] = [];
  for (const spare of i.spares) {
    const c = chooseBase(t, spare.piece);
    const cheap = c.base === 'a' ? 'target' : 'spare';
    for (const [op, base] of [[combineOp(t, spare.piece), 'target'], [combineOp(spare.piece, t), 'spare']] as const) {
      const refusal = checkOp(op, i.levels, { last: i.last === true });
      const why = base === cheap ? c.why : `${base === 'target' ? 'it is the base' : 'the other one is the base'}: the other way round gains nothing`;
      cands.push({ spare, op, base, why, ...(refusal ? { refusal } : {}) });
    }
  }
  const rank = (a: Cand, b: Cand): number => b.op.result.left - a.op.result.left || b.op.result.enchants.length - a.op.result.enchants.length || a.op.cost - b.op.cost;
  const best = cands.filter((c) => !c.refusal).sort(rank)[0];
  if (best) return { ok: true, op: best.op, kind: 'combine', spare: best.spare, base: best.base, why: best.why };
  // (the refusal that names the real block first: too expensive, the levels, the last renewal, before nothing to gain)
  const worst = [...cands].sort((a, b) => Number(a.refusal!.kind === 'nothing') - Number(b.refusal!.kind === 'nothing') || a.op.cost - b.op.cost)[0]!;
  return { ok: false, kind: worst.refusal!.kind, why: worst.refusal!.why, op: worst.op };
}

/** `elytra 1 -> 432/432 with 4 phantom membranes for 4 levels` or `... combined with the spare (82/432) ...`. */
export function opLine(op: AnvilOp, paid?: number): string {
  const w = itemWord(op.target.name);
  const how = op.kind === 'material' ? `with ${op.units} ${itemWord(op.material ?? 'material')}${(op.units ?? 0) === 1 ? '' : 's'}` : op.kind === 'book' ? 'with an enchanted book' : `combined with ${pieceText(op.sacrifice!)}`;
  const levels = paid !== undefined && paid !== op.cost ? `${paid} levels (planned ${op.cost})` : `${op.cost} level${op.cost === 1 ? '' : 's'}`;
  return `${w} ${op.target.left} -> ${op.result.left}/${op.target.max} ${how} for ${levels}`;
}

/**
 * Track K11: what mends a Mending piece and how long it takes at a furnace (UPKEEP.mendFurnacePpm): `!mend elytra 25 mends
 * it (99 experience points, about 24 min at a furnace)`; the minutes asked for when the default bound is too short.
 */
export function mendHint(p: Pick<AnvilPiece, 'name' | 'left' | 'max'>): string {
  const item = p.name.replace(/^minecraft:/, '');
  const points = Math.ceil(Math.max(0, p.max - p.left) / USES_PER_XP);
  const min = points / UPKEEP.mendFurnacePpm;
  const bound = Math.min(120, Math.ceil(min / 5) * 5);
  const took = min >= 90 ? `about ${Math.round(min / 60)} h` : `about ${Math.max(1, Math.round(min))} min`;
  return `!mend ${item}${bound > MEND_DEFAULT_MIN ? ` ${bound}` : ''} mends it (${points} experience point${points === 1 ? '' : 's'}, ${took} at a furnace)`;
}

/**
 * Track K11: a piece with no renewal left (its prior-work penalty makes every operation 40 levels or more, both pieces' tags
 * counted in a combine): said before anything moves, not as `too expensive` at the anvil.
 */
export function spentWhy(p: AnvilPiece): { why: string; notes: string[] } {
  const w = itemWord(p.name);
  const mending = p.enchants.some((e) => e.id === 26);
  return { why: `the ${w} cannot be renewed any more: its prior-work penalty is ${p.repairCost}, so any renewal would cost ${minCost(p.repairCost)} levels or more and the anvil refuses ${TOO_EXPENSIVE} or more`, notes: [mending ? mendHint(p) : `use another ${w}`] };
}

/**
 * Track K11: `!repair` on a Mending piece above half (anvil.ts mendFirst): refused with what to do. `plan`: what the
 * renewal now would be (its levels and the renewals it leaves), or why it is refused (`last`: the one renewal left is kept).
 */
export function mendFirstWhy(p: AnvilPiece, plan: RepairPlan, kept?: string): { why: string; notes: string[] } {
  const w = itemWord(p.name);
  // Track RP1 (RC22 F5): at full uses there is nothing to mend or renew (before: `!mend elytra mends it (0 experience
  // points ...)` and an offer to spend its last renewal)
  if (p.left >= p.max) return { why: `the ${w} has Mending and ${p.left}/${p.max} uses: it needs nothing${kept ? ` (${kept} keeps it up)` : ''}`, notes: [] };
  const item = p.name.replace(/^minecraft:/, '');
  const left = renewalsLeft(p.repairCost);
  const now = left === 1 ? ' (its 1 renewal left is kept for when it is worn)' : plan.ok ? ` (a renewal now costs ${plan.op.cost} level${plan.op.cost === 1 ? '' : 's'} and leaves ${renewalsLeft(plan.op.result.repairCost)}; each one raises the next one's cost for good)` : ` (${left} renewals left; each one raises the next one's cost for good)`;
  const by = kept && !mendFirst(p) ? `, and ${kept} keeps it up` : '';
  return { why: `the ${w} has Mending and ${p.left}/${p.max} uses${by}: mend it rather than renew it${now}`, notes: [mendHint(p), left === 1 ? `!repair ${item} last spends it now` : `!repair ${item} anyway renews it now`] };
}

/**
 * Decision 0121 addendum 6: what keeps a Mending piece up with no anvil, as the setting that does it: `autoMend` (the
 * mend chore: smelts, fishing, ores, the night's fights at home, the Nether trip) or `mendOnTheWay` (the orbs of the
 * bot's work picked up with the piece worn or held). Undefined: nothing at all.
 */
export function mendingSource(settings: Pick<RuntimeSettings, 'get'>): string | undefined {
  if (settings.get('autoMend')) return 'autoMend';
  if (settings.get('mendOnTheWay')) return 'mendOnTheWay';
  return undefined;
}

const hasMend = (p: Pick<AnvilPiece, 'enchants'>): boolean => p.enchants.some((e) => e.id === 26);

/**
 * Decision 0121 addendum 6: the bot's own anvil renewal of a Mending elytra (the chore, the upkeep) is a last resort.
 * Each renewal raises its prior-work penalty for good, and the owner's real elytra had spent five of its six (RC21:
 * `1 renewal left`) while Mending kept it near 432. So: never while a Mending source keeps it up (mendingSource), never
 * while it still flies (over its worn limit), and the renewal it would make is never its last (checkOp), so it can always
 * be renewed once more. Undefined: it may be renewed; else why not, in the owner's words.
 */
export function mendingLastResort(p: Pick<AnvilPiece, 'left' | 'max' | 'enchants'>, settings: Pick<RuntimeSettings, 'get'>, toolWearLimit: number): string | undefined {
  if (!hasMend(p)) return undefined;
  const src = mendingSource(settings);
  if (src) return `the elytra has Mending and ${src} keeps it up: it goes to no anvil (each renewal raises its prior-work penalty for good)`;
  const limit = elytraWornLimit(toolWearLimit, { elytraMending: true });
  if (p.left > limit) return `the elytra has Mending and ${p.left}/${p.max} uses: renewed at an anvil only once it is worn (${limit} or under) with nothing to mend it`;
  return undefined;
}

/**
 * Track RF6 (K11's rules in `!repair status`): what a renewal now would be, as `!repair` would treat it. A plain one:
 * `full with 1 phantom membrane for 32 levels`. A Mending piece above half (mendFirst): what mends it, and the command that
 * renews it anyway. The last renewal: kept, and the command that spends it. None: nothing to renew, or too expensive.
 * On the live world the status offered `full with 1 phantom membrane for 32 levels` for a Mending elytra at 427/432 with
 * 1 renewal left, which `!repair` itself refuses.
 */
export function renewOffer(p: AnvilPiece, kept?: string): string | undefined {
  const units = unitsNeeded(p);
  const left = renewalsLeft(p.repairCost);
  if (units <= 0 || left <= 0) return undefined;
  const item = p.name.replace(/^minecraft:/, '');
  const mat = repairMaterials(p.name)?.[0] ?? 'material';
  const cost = `${units} ${itemWord(mat)}${units === 1 ? '' : 's'} for ${materialOp(p, mat, units)?.cost ?? p.repairCost + units} levels`;
  // (decision 0121 addendum 6: a Mending elytra kept up by `kept` is offered as `!repair` treats it: mend, or anyway)
  const mending = mendFirst(p) || (kept && hasMend(p)) ? `Mending mends it (!mend ${item}); ` : '';
  if (left === 1) return `${mending}its 1 renewal left is kept for when it is worn (!repair ${item} last spends it: ${cost})`;
  if (mending) return `${mending}!repair ${item} anyway renews it (${cost})`;
  return `full with ${cost}`;
}

export interface RepairReport {
  ok: boolean;
  item: string;
  /** The plan paid (or refused). */
  op?: AnvilOp;
  /** Levels the server took (before - after). */
  paid?: number;
  levels?: { before?: number | undefined; after?: number | undefined };
  /** The result as the server holds it. */
  after?: AnvilPiece;
  /** A combine's base and why. */
  base?: string;
  /** The means fetched first (`3 phantom membranes out of the chests at home`). */
  fetched?: string[];
  /** It was on the back and is again (false: it could not be put on again). */
  worn?: boolean;
  why?: string;
  /** Track K10 (reason `travel`): the trip home the job needs first, and what is there. */
  travel?: { to: Vec3; blocks: number; why: string };
  /** Track K10: the trips made first (`went home first (197 blocks in 52 s)`). */
  trips?: string[];
  /** Track K11: what to do instead, after a refusal (`!mend elytra 25 mends it (...)`, `!repair elytra anyway renews it now`). */
  notes?: string[];
  reason: 'done' | 'refused' | 'failed' | 'interrupted' | 'travel';
}

/** Chat replies are cut at 256 characters (chat.ts maxReplyLength): parts are packed into lines under REPLY_MAX. */
export const REPLY_MAX = 240;

/** `parts` joined with `; ` into as few lines as fit REPLY_MAX, each after the first starting with `head`. */
export function packLines(parts: readonly string[], head = 'repair: ', max = REPLY_MAX): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const p of parts) {
    if (cur === '') cur = p;
    else if (cur.length + 2 + p.length <= max) cur = `${cur}; ${p}`;
    else {
      lines.push(cur);
      cur = `${head}${p}`;
    }
  }
  if (cur !== '') lines.push(cur);
  return lines;
}

/** The reply of `!repair`: one line, or two when it does not fit one. */
export function repairLines(r: RepairReport): string[] {
  if (r.reason === 'interrupted') return [`repair: stopped${r.why ? ` (${r.why})` : ''}`];
  if (!r.ok) return packLines([`repair: ${r.why ?? 'failed'}`, ...(r.notes ?? []), ...(r.trips ?? []), ...(r.fetched?.length ? [`fetched ${r.fetched.join(', ')} (carried now)`] : [])]);
  const op = r.op!;
  const shown = { ...op, result: { ...op.result, ...(r.after ? { left: r.after.left, repairCost: r.after.repairCost } : {}) } };
  const lv = r.levels?.before !== undefined && r.levels.after !== undefined ? ` (level ${r.levels.before} -> ${r.levels.after})` : '';
  const parts = [`repair: ${opLine(shown, r.paid)}${lv}`, penaltyLine(shown)];
  if (r.worn === true) parts.push('on my back again');
  if (r.worn === false) parts.push('it could not be put on again: carried');
  if (r.base) parts.push(r.base);
  if (r.fetched?.length) parts.push(`fetched ${r.fetched.join(', ')}`);
  if (r.trips?.length) parts.push(...r.trips);
  // Track K10: a renewal short of full says plainly what would fill it
  const more = op.kind === 'material' && sameName(op.target.name, ELYTRA) ? unitsNeeded({ ...op.target, left: r.after?.left ?? op.result.left }) : 0;
  if (more > 0) parts.push(`${more} more phantom membrane${more === 1 ? '' : 's'} would fill it: get more phantom membranes`);
  return packLines(parts);
}

/** The chore's log line (the reply's lines joined). */
export function repairReply(r: RepairReport): string {
  return repairLines(r).join(' | ');
}

export interface RepairDeps {
  processes: ProcessManager;
  settings: Pick<RuntimeSettings, 'get'>;
  inventory: { readonly slots: readonly (ItemStack | null)[]; window(id: number): { readonly slots: readonly (ItemStack | null)[] } | undefined; rawItem?(window: number, slot: number): unknown };
  /** Every elytra to hand (the elytra controller's state: the back, the kit, loose, boxes, the home count). */
  elytra(): ElytraState | undefined;
  /** The experience level, undefined until the server sent it. */
  level(): number | undefined;
  position(): Vec3;
  home(): Vec3 | undefined;
  /** Track RF23: where the body stands against the home area (HomeLogistics.area); without it the home point's reach. */
  homeArea?(): HomeAreaLook | undefined;
  /** Anvils within `radius` of `origin`, nearest first. */
  anvils(origin: Vec3, radius: number): Vec3[];
  /** Units of `names` to hand: loose, in the carried boxes, in the chests at home (and whether those are in reach). */
  available(names: readonly string[]): { loose: number; boxes: number; home: number; homeInReach: boolean };
  /** Make `n` of `names` loose (boxes, then the chests at home when `home`). */
  fetch(names: readonly string[], n: number, o: { home: boolean; cancelled: () => boolean }): Promise<{ loose: number; why?: string | undefined }>;
  /** A second elytra out of a carried box (its slot, the slot inside), or out of the chests at home (ranked by uses). */
  elytraFromBox?(slot: number, inBox: number, cancelled: () => boolean): Promise<{ got: number; why: string }>;
  elytraFromHome?(rank: (st: ItemStack) => number, cancelled: () => boolean): Promise<{ got: number; why?: string | undefined }>;
  /** A walk to the anvil (bounded when it is near: nav/nearway.ts nearBlockBound): arrived, or why not. */
  walkTo(anvil: Vec3, cancelled: () => boolean): Promise<NearWalk>;
  /** The anvil within reach of the feet. */
  inReach(anvil: Vec3): boolean;
  anvil: { use(at: Vec3, u: AnvilUse, predict: (target: ItemStack) => ItemStack): Promise<AnvilOutcome>; takeOff(to: number, armour?: number): Promise<boolean> };
  /** The elytra in player slot `from` onto the back. */
  wear(from: number): Promise<{ ok: boolean; reason?: string }>;
  isDay(): boolean;
  /**
   * What keeps the chore off. Track RP1 (RC22 F1): the mend chore's rule (tasks/mend-threat.ts choreThreat): a hostile
   * with a way to the bot, or a shooter with a line on it; `pending`: one whose way is not known yet (the chore does not
   * start for it, a pass under way goes on). A plain line is a threat.
   */
  threat(): ChoreThreatLine;
  cancel(): void;
  idle?(): boolean;
  afterJob?(): void;
  /** Track K9: a line said to the owner (the chore's one line when an anvil near home would let it renew). */
  say?(line: string): void;
  /** Track K9: these inventory slots, whole, into the chests at home (the home logistics' park); what moved by item. */
  park?(slots: readonly number[], cancelled: () => boolean): Promise<{ parked: Record<string, number>; reason?: string | undefined }>;
  /** Track K10: the chests at home are in reach (HomeLogistics.inReach); absent: what `available` says. */
  homeInReach?(): boolean;
  /** Track K10: what the bot sees within `radius` of this point is first-hand: every column there is loaded with its ground (a far column a server sends with no sections reads all air); absent: yes. */
  loaded?(p: Vec3, radius: number): boolean;
  /** Track K10: the trip to `to` the way `!goto` goes (flown when the kit covers it, else walked): arrived, or why not. */
  travel?(to: Vec3, why: string): Promise<{ ok: boolean; why?: string | undefined; interrupted?: boolean }>;
  /** Decision 0121 addendum 6: one elytra out of the chests at home that `accept` takes (read at the chest). */
  spareFromHome?(accept: (st: ItemStack) => boolean, cancelled: () => boolean): Promise<{ got: number; why?: string | undefined }>;
  /** Decision 0121 addendum 6: the items in player slots `a` and `b` joined in the crafting grid (the result in `a`). */
  gridJoin?(a: number, b: number): Promise<{ ok: boolean; why?: string | undefined }>;
  log?: Logger;
  now?: () => number;
}

/** Track K9: what a job still expects of the pieces it relies on (RepairController.upkeep). */
export interface UpkeepUse {
  /** Trips of `blocks` each, flown when the elytra covers them (a trip within flyMin is walked anyway: none). */
  trips?: { count: number; blocks: number } | undefined;
  /** Digs of `block` (the scaffold kind, the blocks a clear digs); `fallback`: the tool the job makes when none is left. */
  digs?: { count: number; block: string; fallback?: string | undefined } | undefined;
  /** The job in the lines' words (`this build`). */
  job: string;
  /** Experience points a minute the sources at hand pay (a job's site: 0). */
  mendPpm?: number;
  /** The home point: an anvil within ANVIL_NEAR of it counts too (the bot at a home chest farther off). */
  home?: Vec3 | undefined;
  /**
   * A fetch round at home (carry or park): the blocks the job still needs beyond what it carries, what it carries for
   * them now, and the trip's length (home to the job; flown when the elytra covers it).
   */
  rounds?: { need: number; carried: number; blocks: number } | undefined;
}

/** Track K9: what the upkeep did: the lines to say (one a piece changed), the alert to say once a job, the log lines. */
export interface UpkeepDone {
  lines: string[];
  asks: string[];
  logs: string[];
}

/** Where the target is. */
interface Located {
  piece: AnvilPiece;
  /** Player slot, or undefined on the back. */
  slot?: number;
  worn: boolean;
}

const pieceFrom = (it: ItemStack | null | undefined, raw: unknown): AnvilPiece | undefined => (it && it.count > 0 ? pieceOf(it, raw) : undefined);
const sameName = (a: string, b: string): boolean => a.replace(/^minecraft:/, '') === b.replace(/^minecraft:/, '');

/** Track K10: an anvil the job can use, where it was found and how far it is from the bot (blocks). */
export interface AnvilChoice {
  at: Vec3;
  /** `here`: within ANVIL_NEAR of the bot; `home`: within ANVIL_NEAR of home; `seen`: seen or remembered within ANVIL_SEEN of the bot. */
  where: 'here' | 'home' | 'seen';
  distance: number;
}

/**
 * Track K10: the anvil to use. On the Realm a `!repair` 39 blocks from the anvil beside home said `no anvil within 24
 * blocks`: only the bot's surroundings were searched. Now: within ANVIL_NEAR of the bot, else within ANVIL_NEAR of home
 * (the loaded world, or the world cache's marks of columns not loaded), else one seen or remembered within ANVIL_SEEN of
 * the bot. `homeFirst` (the means are at home and the bot goes there): the one by home before the one here.
 */
export function findAnvil(d: Pick<RepairDeps, 'anvils' | 'position' | 'home'> & { settings?: Pick<RuntimeSettings, 'get'> | undefined }, o: { homeFirst?: boolean; seen?: boolean } = {}): AnvilChoice | undefined {
  const me = d.position();
  const home = d.home();
  const at = (p: Vec3 | undefined, where: AnvilChoice['where']): AnvilChoice | undefined => (p ? { at: p, where, distance: Math.hypot(p.x + 0.5 - me.x, p.y - me.y, p.z + 0.5 - me.z) } : undefined);
  const here = (): AnvilChoice | undefined => at(d.anvils(me, ANVIL_NEAR)[0], 'here');
  const byHome = (): AnvilChoice | undefined => (home ? at(homeAnvil(d, home), 'home') : undefined);
  const first = o.homeFirst ? (byHome() ?? here()) : (here() ?? byHome());
  return first ?? (o.seen === false ? undefined : at(d.anvils(me, ANVIL_SEEN)[0], 'seen'));
}

/** Track RF4: an anvil this far above or below home's floor still counts as by home (blocks). */
export const ANVIL_HOME_RISE = 16;

/** Track RF4: how far from home's centre (flat) an anvil counts as by home: the home chest radius, at least ANVIL_NEAR. */
export function anvilHomeRadius(d: { settings?: Pick<RuntimeSettings, 'get'> | undefined }): number {
  const r = Number(d.settings?.get('homeChestRadius'));
  return Math.max(ANVIL_NEAR, Number.isFinite(r) ? r : 0);
}

/**
 * Track RF4: the anvil by home: the nearest within anvilHomeRadius of home's centre measured flat, and within
 * ANVIL_HOME_RISE of its floor, in the loaded world or among the world cache's marks (`anvils` gives both). On the Realm
 * the anvil 23.4 blocks from home's centre flat was 24.5 away counting the height, and from 9 600 blocks off `!repair
 * status` said `no anvil within 24 blocks of me or of home` (near home it was found from the bot, not from home).
 */
export function homeAnvil(d: Pick<RepairDeps, 'anvils'> & { settings?: Pick<RuntimeSettings, 'get'> | undefined }, home: Vec3): Vec3 | undefined {
  const c = { x: home.x + 0.5, y: home.y, z: home.z + 0.5 };
  const r = anvilHomeRadius(d);
  const flat = (p: Vec3): number => Math.hypot(p.x + 0.5 - c.x, p.z + 0.5 - c.z);
  const ok = d.anvils(c, Math.hypot(r, ANVIL_HOME_RISE) + 1).filter((p) => flat(p) <= r && Math.abs(p.y - c.y) <= ANVIL_HOME_RISE);
  return ok.sort((a, b) => flat(a) - flat(b))[0];
}

/** Track RF4: `no anvil within 24 blocks of me or of home` (with a home chest radius past 24: `... or 32 of home`). */
function noAnvilNear(homeR: number): string {
  return `no anvil within ${ANVIL_NEAR} blocks of me or ${homeR === ANVIL_NEAR ? '' : `${homeR} `}of home`;
}

/** Track K10: the refusal when no anvil is known (`no anvil within 24 blocks of me or of home, nor one I remember within 48 blocks (I never place one)`). */
export function noAnvilWhy(home: boolean, homeR = ANVIL_NEAR): string {
  return home ? `${noAnvilNear(homeR)}, nor one I remember within ${ANVIL_SEEN} blocks (I never place one)` : `no anvil within ${ANVIL_SEEN} blocks that I know of (I never place one)`;
}

const fmtCell = (p: Vec3): string => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;
/** The chore's reason with no anvil it would walk to (`no anvil within 24 blocks of me or of home`). */
const noAnvilChore = (d: { settings?: Pick<RuntimeSettings, 'get'> | undefined }): string => noAnvilNear(anvilHomeRadius(d));

/** One pass (see the file comment). */
export class RepairJob {
  readonly ask: RepairAsk;
  phase = 'planning';
  constructor(ask: RepairAsk) {
    this.ask = ask;
  }

  line(): string {
    return `repair ${itemWord(this.ask.item)} (${this.phase})`;
  }

  /** The target: the elytra at hand (on the back, else the kit's), or the most worn carried piece of the item. */
  locate(d: RepairDeps): Located | undefined {
    const inv = d.inventory;
    if (this.ask.slot !== undefined) return this.reread(d, { slot: this.ask.slot, worn: false }); // Track K9
    if (sameName(this.ask.item, ELYTRA)) {
      const c = d.elytra()?.current;
      if (!c) return undefined;
      return this.reread(d, c.source === 'back' ? { worn: true } : { slot: c.slot, worn: false });
    }
    let best: Located | undefined;
    inv.slots.slice(0, 36).forEach((it, i) => {
      if (!it || !sameName(it.name, this.ask.item)) return;
      const p = pieceFrom(it, inv.rawItem?.(0, i));
      if (p && (!best || p.left < best.piece.left)) best = { piece: p, slot: i, worn: false };
    });
    return best;
  }

  /** The piece at a place again (on the back, or a player slot). */
  reread(d: RepairDeps, at: { slot?: number | undefined; worn: boolean }): Located | undefined {
    const inv = d.inventory;
    if (at.worn) {
      const p = pieceFrom(inv.window(WINDOW_ARMOR)?.slots[1], inv.rawItem?.(WINDOW_ARMOR, 1));
      return p && sameName(p.name, this.ask.item) ? { piece: p, worn: true } : undefined;
    }
    if (at.slot === undefined) return undefined;
    const p = pieceFrom(inv.slots[at.slot], inv.rawItem?.(0, at.slot));
    return p && sameName(p.name, this.ask.item) ? { piece: p, slot: at.slot, worn: false } : undefined;
  }

  /** The second pieces carried loose (and, for the elytra, in the carried boxes). */
  spares(d: RepairDeps, target: Located): Spare[] {
    const inv = d.inventory;
    const out: Spare[] = [];
    inv.slots.slice(0, 36).forEach((it, i) => {
      if (i === target.slot || !it || !sameName(it.name, this.ask.item) || (this.ask.with !== undefined && i !== this.ask.with)) return;
      const p = pieceFrom(it, inv.rawItem?.(0, i));
      if (p) out.push({ piece: p, slot: i });
    });
    if (sameName(this.ask.item, ELYTRA) && this.ask.with === undefined) {
      const max = maxDurability(ELYTRA) ?? 432;
      for (const s of d.elytra()?.spares ?? []) {
        if (s.source !== 'box' || s.slot === undefined) continue;
        const enchants = [...(s.unbreaking ? [{ id: 17, lvl: s.unbreaking }] : []), ...(s.mending ? [{ id: 26, lvl: 1 }] : [])];
        // (a boxed piece's prior-work tag is read once it is out: planned with 0)
        out.push({ piece: { name: ELYTRA, left: s.left, max, repairCost: 0, enchants }, box: { slot: s.slot, inBox: s.inBox ?? 0 } });
      }
    }
    return out;
  }

  /**
   * The planner's input: `storage` counts the carried boxes and the chests at home in reach, else what is loose only.
   * Track K10: `home` true counts the chests at home in reach or not (the storage index, boxed included: the trip home
   * fetches them); false never; absent: in reach only.
   */
  input(d: RepairDeps, target: Located, storage: boolean, home?: boolean): RepairInput {
    const mats = repairMaterials(this.ask.item);
    let material: RepairInput['material'];
    if (mats) {
      const a = d.available(mats);
      const have = storage ? a.loose + a.boxes + ((home ?? a.homeInReach) ? a.home : 0) : a.loose;
      material = { name: mats[0]!, have: this.ask.units !== undefined ? Math.min(have, this.ask.units) : have }; // (Track K9: a cap)
    }
    const spares = this.spares(d, target);
    return { target: target.piece, ...(material ? { material } : {}), spares: storage ? spares : spares.filter((s) => s.slot !== undefined), levels: d.level(), ...(this.ask.mode ? { mode: this.ask.mode } : {}), ...(this.ask.last ? { last: true } : {}) };
  }

  /**
   * Track RF23 (RC23 F2): the refusals a job says before anything moves, read where the bot stands: no such piece, no
   * renewal left (spentWhy), a Mending piece mended rather than renewed (mendFirstWhy). Undefined: none of them. `!repair`
   * asks it before any process starts (RC23: a refused `!repair elytra` started a `repair` process, cut the home chest
   * scan and left `job repair failed` as an away note for a plain refusal); run() begins with it too.
   */
  precheck(d: RepairDeps): RepairReport | undefined {
    const word = itemWord(this.ask.item);
    const no = (why: string, notes?: string[]): RepairReport => ({ ok: false, item: this.ask.item, reason: 'refused', why, ...(notes ? { notes } : {}) });
    const target = this.locate(d);
    if (!target) return no(sameName(this.ask.item, ELYTRA) ? 'no elytra on my back or carried' : maxDurability(this.ask.item) === undefined ? `a ${word} has no uses to renew` : `no ${word} carried`);
    // Track K11: a piece with no renewal left is said as such before anything moves
    if (renewalsLeft(target.piece.repairCost) === 0) {
      const w = spentWhy(target.piece);
      return no(w.why, w.notes);
    }
    // Track K11: a Mending piece above half is mended, not renewed (a renewal's penalty lasts), unless asked; decision 0121
    // addendum 6: a Mending elytra kept up by a Mending source too, whatever its uses
    const kept = sameName(this.ask.item, ELYTRA) && hasMend(target.piece) ? mendingSource(d.settings) : undefined;
    if (this.ask.anyway || this.ask.last || !(mendFirst(target.piece) || kept)) return undefined;
    const mats = repairMaterials(this.ask.item) ?? [];
    const home = d.home();
    const reach = d.homeInReach?.() ?? d.available(mats).homeInReach;
    const trip = this.ask.trip === true && !!home && !reach;
    const w = mendFirstWhy(target.piece, planRepair(this.input(d, target, true, reach || trip)), kept);
    return no(w.why, w.notes);
  }

  async run(d: RepairDeps, cancelled: () => boolean): Promise<RepairReport> {
    const pre = this.precheck(d);
    if (pre) {
      this.phase = 'done';
      return pre;
    }
    const word = itemWord(this.ask.item);
    const rep: RepairReport = { ok: false, item: this.ask.item, reason: 'refused' };
    const end = (why: string, reason: RepairReport['reason'] = 'refused'): RepairReport => {
      rep.why = why;
      rep.reason = reason;
      this.phase = 'done';
      return rep;
    };
    // (no such piece, none left, a Mending piece mended rather than renewed: precheck, above)
    let target = this.locate(d);
    if (!target) return end(`no ${word} carried`);
    const at = { slot: target.slot, worn: target.worn };
    const mats = repairMaterials(this.ask.item) ?? [];
    const matWord = itemWord(mats[0] ?? 'material');
    // Track K10: where the bot stands against home: the chests at home in reach, and whether the job may ask for the trip
    const home = d.home();
    const reach = d.homeInReach?.() ?? d.available(mats).homeInReach;
    const trip = this.ask.trip === true && !!home && !reach;
    const toHome = (why: string): RepairReport => {
      const me = d.position();
      rep.travel = { to: home!, blocks: Math.hypot(home!.x + 0.5 - me.x, home!.z + 0.5 - me.z), why };
      return end(`the trip home first: ${why}`, 'travel');
    };
    let plan = planRepair(this.input(d, target, true, reach || trip));
    // a second elytra only in the chests at home: fetched, then planned (its uses are read at the chest)
    const es = d.elytra();
    let missing = '';
    if (!plan.ok && plan.kind === 'no_means' && this.ask.mode !== 'membranes' && sameName(this.ask.item, ELYTRA) && es && es.home > 0 && (es.homeInReach || trip) && d.elytraFromHome) {
      if (!es.homeInReach) return toHome(`a second elytra in the chests at home to combine with`);
      this.phase = 'a second elytra out of the chests at home';
      const got = await d.elytraFromHome((st) => (maxDurability(ELYTRA) ?? 432) - (st.damage ?? 0), cancelled);
      if (cancelled()) return end('', 'interrupted');
      if (got.got > 0) (rep.fetched ??= []).push('an elytra out of the chests at home');
      // Track K10: a remembered spare that is not there (or does not fit) is said, and the next way is chosen
      // (short: the refusal before it and this fit one chat reply)
      else missing = !got.why || got.why.includes('fewer there than remembered') ? 'the elytra I remembered at home was not there' : `the elytra at home: ${got.why.replace(/^the chests at home gave none /, '')}`;
      target = this.reread(d, at) ?? target;
      plan = planRepair(this.input(d, target, true, true));
    }
    if (!plan.ok) {
      // Track K11: the last renewal is refused with how to spend it anyway (and, with Mending, what mends it)
      if (plan.kind === 'last') rep.notes = [`!repair ${this.ask.item.replace(/^minecraft:/, '')} last spends it`, ...(target.piece.enchants.some((e) => e.id === 26) ? [mendHint(target.piece)] : [])];
      return end(missing ? `${plan.why}; ${missing}` : plan.why);
    }
    // Track K10: the means at home and the bot away: the trip home first, to the anvil by home when there is one
    const a0 = plan.kind === 'material' ? d.available(mats) : undefined;
    const fromHome = plan.kind === 'material' && a0 ? Math.max(0, plan.units - a0.loose - a0.boxes) : 0;
    const needHome = fromHome > 0 && !reach;
    const choice = this.ask.anvil ? { at: this.ask.anvil, where: 'here' as const, distance: Math.hypot(this.ask.anvil.x + 0.5 - d.position().x, this.ask.anvil.z + 0.5 - d.position().z) } : findAnvil(d, { homeFirst: needHome });
    const meansWord = needHome ? `${fromHome} ${matWord}${fromHome === 1 ? '' : 's'} in the chests at home` : '';
    if (!choice) {
      // home not in sight: the anvil there is not known first-hand; the trip shows it (the means there too)
      if (trip && d.loaded && !d.loaded(home, anvilHomeRadius(d))) return toHome(`${meansWord ? `${meansWord}, and ` : ''}an anvil looked for by home (home is out of sight)`);
      return end(noAnvilWhy(!!home, anvilHomeRadius(d)));
    }
    const anvil = choice.at;
    // (a seen one is within ANVIL_SEEN of the block centre; an anvil the caller chose, the upkeep's, was priced by it)
    const far = !this.ask.anvil && choice.distance > ANVIL_WALK + 2;
    if (trip && (needHome || (far && choice.where === 'home'))) return toHome(`${meansWord ? `${meansWord} and ` : ''}${choice.where === 'home' ? `the anvil at ${fmtCell(anvil)} by home` : `then the anvil at ${fmtCell(anvil)}`}`);
    if (far) return end(`the anvil I know at ${fmtCell(anvil)} is ${plural(Math.round(choice.distance), 'block')} away (I walk to one within ${ANVIL_WALK}): bring me nearer, or !repair from home`);
    // the means into the inventory
    if (plan.kind === 'material') {
      const loose = d.available(mats).loose;
      if (loose < plan.units) {
        this.phase = `${matWord}s out of storage`;
        const r = await d.fetch(mats, plan.units, { home: true, cancelled });
        if (cancelled()) return end('', 'interrupted');
        if (r.loose > loose) (rep.fetched ??= []).push(`${r.loose - loose} ${matWord}${r.loose - loose === 1 ? '' : 's'}`);
        if (r.loose < 1) return end(`could not fetch ${matWord}s${r.why ? ` (${r.why})` : ''}`, 'failed');
      }
    } else if (plan.spare.box) {
      this.phase = 'the second elytra out of a carried box';
      const r = d.elytraFromBox ? await d.elytraFromBox(plan.spare.box.slot, plan.spare.box.inBox, cancelled) : { got: 0, why: 'no supply layer' };
      if (cancelled()) return end('', 'interrupted');
      if (r.got <= 0) return end(`the carried box gave no elytra (${r.why})`, 'failed');
      (rep.fetched ??= []).push('an elytra out of a carried box');
    }
    // the plan again on what is carried now (the true tags, the units carried)
    target = this.reread(d, at);
    if (!target) return end(`the ${word} moved meanwhile`, 'failed');
    plan = planRepair({ ...this.input(d, target, false), mode: plan.kind === 'material' ? 'membranes' : 'combine' });
    if (!plan.ok) return end(plan.why);
    // the anvil
    if (!d.inReach(anvil)) {
      this.phase = `walking to the anvil at ${anvil.x} ${anvil.y} ${anvil.z}`;
      const w = await d.walkTo(anvil, cancelled);
      if (cancelled()) return end('', 'interrupted');
      if (!w.ok || !d.inReach(anvil)) return end(`could not reach the anvil at ${anvil.x} ${anvil.y} ${anvil.z}: ${w.ok ? 'the walk ended out of its reach' : w.why}`, 'failed');
    }
    // a worn elytra comes off first (the anvil does not take from the armour slot)
    let slot = target.slot;
    const tookOff = target.worn;
    if (tookOff) {
      this.phase = 'taking the elytra off';
      const free = freeSlot(d.inventory.slots);
      if (free === undefined) return end('no free inventory slot to take the elytra off into', 'failed');
      if (!(await d.anvil.takeOff(free))) return end('could not take the elytra off', 'failed');
      slot = free;
      // (a chestplate the armour pass puts on meanwhile changes nothing: the result goes on with a swap)
    }
    if (slot === undefined) return end(`the ${word} is not in a slot`, 'failed');
    let op = plan.op;
    let input = slot;
    let material: { slot: number; count: number };
    if (plan.kind === 'material') {
      const from = largestSlot(d.inventory.slots, mats);
      if (from === undefined) return this.putBack(d, rep, tookOff, slot, end(`no ${matWord} carried`, 'failed'));
      const have = d.inventory.slots[from]!.count;
      // (one stack goes in: at most the units of the largest one)
      if (have < plan.units) op = materialOp(op.target, mats[0]!, have) ?? op;
      material = { slot: from, count: op.units ?? plan.units };
    } else {
      const s = plan.spare.slot;
      if (s === undefined) return this.putBack(d, rep, tookOff, slot, end(`the second ${word} is not carried`, 'failed'));
      if (plan.base === 'spare') {
        input = s;
        material = { slot, count: 1 };
      } else material = { slot: s, count: 1 };
      rep.base = plan.base === 'spare' ? `the base was the other one (${shortPiece(plan.spare.piece)}): ${plan.why.replace(/^the other one is the base: /, '')}` : `the base was the ${tookOff ? 'worn' : 'carried'} one: ${plan.why.replace(/^it is the base:? ?/, '')}`;
    }
    rep.op = op;
    this.phase = 'at the anvil';
    const inv = d.inventory;
    const name = inv.slots[input]?.customName;
    const paid = op;
    const r = await d.anvil.use(anvil, { input, material, ...(name !== undefined ? { name } : {}) }, (t) => {
      const pred: ItemStack = { ...t, damage: Math.max(0, paid.target.max - paid.result.left), repairCost: paid.result.repairCost };
      if (paid.result.enchants.length) pred.enchants = paid.result.enchants.map((e) => ({ ...e }));
      return pred;
    });
    rep.levels = { before: r.levelsBefore, after: r.levelsAfter };
    if (!r.ok) {
      const why =
        r.reason === 'refused'
          ? `the anvil refused it (status ${String(r.status)}: too few levels or too expensive by the server's count; planned ${op.cost} levels at level ${r.levelsBefore ?? '?'})`
          : r.reason === 'open_failed'
            ? 'the anvil did not open'
            : r.reason === 'no_anvil'
              ? 'the anvil is gone'
              : `the anvil operation failed (${r.reason ?? 'unknown'})`;
      return this.putBack(d, rep, tookOff, slot, end(`${why}${r.left ? `; left in the anvil: ${r.left}` : ''}`, 'failed'));
    }
    rep.ok = true;
    rep.reason = 'done';
    if (r.levelsBefore !== undefined && r.levelsAfter !== undefined) rep.paid = r.levelsBefore - r.levelsAfter;
    const after = pieceFrom(inv.slots[input], inv.rawItem?.(0, input));
    if (after) rep.after = after;
    d.log?.info(`repair: ${opLine(op, rep.paid)}; the server holds ${after ? pieceText(after) : 'nothing in the slot'}${r.left ? `; left in the anvil: ${r.left}` : ''}`);
    this.phase = 'done';
    return this.putBack(d, rep, tookOff, input, rep);
  }

  /** The elytra taken off goes on again (the result, or the target after a failure, in slot `slot`). */
  private async putBack(d: RepairDeps, rep: RepairReport, tookOff: boolean, slot: number, out: RepairReport): Promise<RepairReport> {
    if (!tookOff) return out;
    const it = d.inventory.slots[slot];
    if (!it || !sameName(it.name, ELYTRA)) {
      rep.worn = false;
      return out;
    }
    const w = await d.wear(slot);
    rep.worn = w.ok;
    if (!w.ok) d.log?.warn(`repair: the elytra could not be put on again (${w.reason ?? 'refused'})`);
    return out;
  }
}

/** `82/432, Mending, penalty 3`. */
function shortPiece(p: AnvilPiece): string {
  return pieceText(p).replace(/^\S+ /, '').replace(/ \((.*)\)$/, ', $1');
}

function freeSlot(slots: readonly (ItemStack | null)[]): number | undefined {
  for (let i = 9; i < 36; i++) if (!slots[i]) return i;
  for (let i = 0; i < 9; i++) if (!slots[i]) return i;
  return undefined;
}

function largestSlot(slots: readonly (ItemStack | null)[], names: readonly string[]): number | undefined {
  let best: number | undefined;
  for (let i = 0; i < 36; i++) {
    const s = slots[i];
    if (!s || s.count <= 0 || !names.some((n) => sameName(n, s.name))) continue;
    if (best === undefined || s.count > slots[best]!.count) best = i;
  }
  return best;
}

/** `!repair`: a user process around one RepairJob. */
export class RepairProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'repair';
  readonly result: Promise<RepairReport>;
  private resolve!: (r: RepairReport) => void;
  private job: RepairJob;
  private readonly c: RepairController;

  constructor(c: RepairController, ask: RepairAsk) {
    super();
    this.c = c;
    this.job = new RepairJob(ask);
    this.result = new Promise((r) => {
      this.resolve = r;
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    const job = new RepairJob(this.job.ask);
    this.job = job;
    void this.c.serial(() => job.run(this.c.d, () => t !== this.token)).then(
      (r) => {
        if (t !== this.token) return;
        this.finish();
        this.resolve(r);
      },
      (err: unknown) => {
        this.c.d.log?.warn(`repair: ${err instanceof Error ? err.message : String(err)}`);
        this.finish();
        this.resolve({ ok: false, item: job.ask.item, reason: 'failed', why: err instanceof Error ? err.message : String(err) });
      },
    );
  }

  protected halt(): void {
    this.c.d.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve({ ok: false, item: this.job.ask.item, reason: 'interrupted' });
  }

  behaviour(): string {
    return this.job.line();
  }

  status(): ProcessStatus {
    return { line: this.job.line() };
  }
}

/** The background renewal (auto, PRIORITY.chore; see the file comment). Registered once; never done. */
// ---- decision 0121 addendum 6: the worn spare elytras -------------------------------------------------------------------

/** What the spare pass does: one spare renewed with membranes, two plain ones joined in the grid, or the ones it took put back. */
export type SparePlan =
  | { kind: 'membranes'; spare: WornSpare; op: AnvilOp }
  | { kind: 'grid'; a: WornSpare; b: WornSpare; left: number }
  /** elytras an interrupted pass took out of the chests at home and left carried: put back */
  | { kind: 'return'; slots: number[] };

const usesWord = (left: number): string => `${left}/${elytraMax()}`;
/** planSpare's reason with no worn spare at all (nothing to wait for). */
const NO_WORN_SPARE = 'no worn spare elytra';
const elytraSlots = (slots: readonly (ItemStack | null)[]): number[] => slots.slice(0, 36).flatMap((s, i) => (s && s.count > 0 && isElytra(s.name) ? [i] : []));

/** A worn spare as an anvil piece: one carried read from its slot, one at home from the chest memory's wear. */
function sparePiece(d: RepairDeps, w: WornSpare): AnvilPiece {
  if (w.slot !== undefined) {
    const p = pieceFrom(d.inventory.slots[w.slot], d.inventory.rawItem?.(0, w.slot));
    if (p) return p;
  }
  return { name: ELYTRA, left: w.left, max: elytraMax(), repairCost: w.repairCost ?? 0, enchants: w.unbreaking ? [{ id: 17, lvl: w.unbreaking }] : [] };
}

/**
 * Decision 0121 addendum 6: what the spare pass would do now, or why nothing (with the one line for the owner when only
 * an anvil is missing). The most worn spare (skills/supply/elytra.ts wornSpares: no Mending, under ELYTRA_LOW_USES over its
 * worn limit, carried loose or in the chests at home in reach with its wear known, never one a trip parked) is renewed
 * with phantom membranes at an anvil when the membranes to hand (carried, boxed, at home in reach) bring it over that
 * line, the levels are there and it is not its last renewal (checkOp). Else the two most worn spares with no enchantment
 * are joined in the crafting grid: both pieces' uses and 5 % of 432, no levels, the prior-work penalty back to 0 (the
 * grid keeps no enchantment; measured on BDS: 58 + 40 -> 119/432).
 */
export function planSpare(d: RepairDeps): { plan?: SparePlan; why?: string; ask?: string; far?: true } {
  const s = d.elytra();
  if (!s) return { why: 'no elytra known' };
  const tw = d.settings.get('toolWearLimit');
  const spares = wornSpares(s, tw);
  if (!spares.length) {
    // Track RP1 (RC22 F3): a worn spare at home out of reach is not "none" (`far`: the chore looks again soon)
    const away = s.homeInReach ? undefined : wornSpares({ ...s, homeInReach: true }, tw).find((w) => w.where === 'home');
    return away ? { why: `the worn spare elytra at home (${usesWord(away.left)}) is out of reach`, far: true } : { why: NO_WORN_SPARE };
  }
  const mats = repairMaterials(ELYTRA) ?? [];
  const a = d.available(mats);
  const have = a.loose + a.boxes + (a.homeInReach ? a.home : 0);
  const anvil = findAnvil(d);
  const near = anvil && anvil.distance <= ANVIL_WALK + 2;
  const first = spares[0]!;
  let why = 'no phantom membranes (carried, boxed or at home)';
  let ask: string | undefined;
  const op = have > 0 ? materialOp(sparePiece(d, first), mats[0]!, have) : undefined;
  if (op) {
    const refusal = checkOp(op, d.level());
    const enough = covers({ left: op.result.left, mending: false, unbreaking: first.unbreaking ?? 0 }, tw, { uses: ELYTRA_LOW_USES });
    if (refusal) why = `the spare elytra (${usesWord(first.left)}): ${refusal.why}`;
    else if (!enough) why = `${plural(have, 'phantom membrane')} would not bring the spare elytra (${usesWord(first.left)}) ${ELYTRA_LOW_USES} uses over its worn limit`;
    else if (near) return { plan: { kind: 'membranes', spare: first, op } };
    else {
      why = noAnvilChore(d);
      ask = `an anvil within ${anvilHomeRadius(d)} blocks of home would let me renew the spare elytra (${usesWord(first.left)}: ${plural(op.units ?? 0, 'phantom membrane')}, ${plural(op.cost, 'level')})`;
    }
  }
  // (a carried one's enchantments read from its slot, one at home's from the chest memory)
  const plain = spares.filter((x) => (x.slot !== undefined ? (d.inventory.slots[x.slot]?.enchants?.length ?? 0) : (x.enchants ?? 0)) === 0);
  if (plain.length >= 2 && d.gridJoin) {
    const [x, y] = plain as [WornSpare, WornSpare];
    const left = elytraMax() - combinedDamage(ELYTRA, elytraMax() - x.left, elytraMax() - y.left);
    if (left > Math.max(x.left, y.left)) return { plan: { kind: 'grid', a: x, b: y, left } };
  }
  return { why, ...(ask ? { ask } : {}) };
}

/** What a spare pass did: the line said (what it cost), or why not. */
export interface SpareReport {
  ok: boolean;
  reason: 'done' | 'refused' | 'failed' | 'interrupted';
  why?: string;
  line?: string;
  repair?: RepairReport;
}

/**
 * Decision 0121 addendum 6: one spare pass. A spare at home is taken out of the chests (the one whose wear the memory
 * read, matched at the chest), renewed by a RepairJob on its slot (`anyway`: it has no Mending) or joined in the grid,
 * and everything this pass took out goes back into the chests at home (HomeLogistics.park), renewed or not. `home` is the
 * chore's: the slots taken out and not yet put back (an interrupted pass puts them back on its next turn).
 */
export class SpareJob {
  phase = 'starting';
  readonly plan: SparePlan;
  private readonly home: Set<number>;

  constructor(plan: SparePlan, home: Set<number>) {
    this.plan = plan;
    this.home = home;
  }

  line(): string {
    const p = this.plan;
    if (p.kind === 'membranes') return `renewing a spare elytra (${usesWord(p.spare.left)}): ${this.phase}`;
    if (p.kind === 'grid') return `joining two worn spare elytras: ${this.phase}`;
    return 'putting spare elytras back in the chests at home';
  }

  /** The spare in a player slot: carried already, or taken out of the chests at home (its wear matched at the chest). */
  private async bring(d: RepairDeps, w: WornSpare, cancelled: () => boolean): Promise<{ slot: number } | { why: string; interrupted?: true }> {
    if (w.where === 'loose' && w.slot !== undefined) return { slot: w.slot };
    if (!d.spareFromHome) return { why: 'no way to the chests at home' };
    this.phase = 'a spare elytra out of the chests at home';
    const before = new Set(elytraSlots(d.inventory.slots));
    const r = await d.spareFromHome((st) => isElytra(st.name) && sameWear(wearOf(st), w), cancelled);
    const slot = elytraSlots(d.inventory.slots).find((i) => !before.has(i));
    if (slot !== undefined) this.home.add(slot);
    if (cancelled()) return { why: '', interrupted: true };
    if (r.got <= 0 || slot === undefined) return { why: `the spare elytra (${usesWord(w.left)}) was not in the chests at home${r.why ? ` (${r.why})` : ''}` };
    return { slot };
  }

  async run(d: RepairDeps, cancelled: () => boolean): Promise<SpareReport> {
    const p = this.plan;
    const stop: SpareReport = { ok: false, reason: 'interrupted' };
    let rep: SpareReport;
    if (p.kind === 'return') rep = { ok: true, reason: 'done' };
    else if (p.kind === 'membranes') {
      const at = await this.bring(d, p.spare, cancelled);
      if ('interrupted' in at) return stop;
      if ('why' in at) rep = { ok: false, reason: 'failed', why: at.why };
      else {
        this.phase = 'at the anvil';
        const r = await new RepairJob({ item: ELYTRA, slot: at.slot, mode: 'membranes', anyway: true, ...(p.op.units ? { units: p.op.units } : {}) }).run(d, cancelled);
        if (r.reason === 'interrupted' || cancelled()) return stop;
        const op = r.op;
        if (!r.ok || !op) rep = { ok: false, reason: r.reason === 'refused' ? 'refused' : 'failed', why: r.why ?? 'failed', repair: r };
        else {
          const left = r.after?.left ?? op.result.left;
          const renewals = renewalsWord(r.after?.repairCost ?? op.result.repairCost);
          rep = { ok: true, reason: 'done', repair: r, line: `renewed a spare elytra: ${op.target.left} -> ${usesWord(left)} with ${plural(op.units ?? 0, 'phantom membrane')} for ${plural(r.paid ?? op.cost, 'level')}${renewals ? ` (${renewals})` : ''}` };
        }
      }
    } else {
      const x = await this.bring(d, p.a, cancelled);
      if ('interrupted' in x) return stop;
      const y = 'why' in x ? x : await this.bring(d, p.b, cancelled);
      if ('interrupted' in y) return stop;
      if ('why' in x || 'why' in y) rep = { ok: false, reason: 'failed', why: 'why' in x ? x.why : (y as { why: string }).why };
      else {
        this.phase = 'joining them in the crafting grid';
        const g = await d.gridJoin!(x.slot, y.slot);
        if (cancelled()) return stop;
        if (!g.ok) rep = { ok: false, reason: 'failed', why: `the crafting grid did not join them (${g.why ?? 'no reason'})` };
        else {
          this.home.delete(y.slot);
          const st = d.inventory.slots[x.slot];
          const left = st && isElytra(st.name) ? elytraMax() - (st.damage ?? 0) : p.left;
          rep = { ok: true, reason: 'done', line: `joined two worn spare elytras (${p.a.left} and ${usesWord(p.b.left)}) in the crafting grid: one at ${usesWord(left)}, no levels` };
        }
      }
    }
    // what this pass took out of the chests at home goes back, renewed or not
    const slots = [...this.home].filter((i) => isElytra(d.inventory.slots[i]?.name ?? ''));
    if (slots.length && d.park) {
      this.phase = 'back into the chests at home';
      const r = await d.park(slots, cancelled);
      if (cancelled()) return stop;
      const moved = Object.entries(r.parked).reduce((n, [k, c]) => n + (isElytra(k) ? c : 0), 0);
      for (const i of slots) if (!isElytra(d.inventory.slots[i]?.name ?? '')) this.home.delete(i);
      if (moved >= slots.length) this.home.clear();
      const back = moved > 0 ? 'back in the chests at home' : `still carried (${r.reason ?? 'the chests at home took none'})`;
      if (rep.line) rep.line += `; ${back}`;
      else if (p.kind === 'return') rep.line = `put ${plural(moved, 'spare elytra', 'spare elytras')} back in the chests at home${moved < slots.length ? `; ${back}` : ''}`;
    } else this.home.clear();
    this.phase = 'done';
    return rep;
  }
}

/** The chore's log line as a spare pass starts. */
function spareStart(p: SparePlan): string {
  if (p.kind === 'membranes') return `a worn spare elytra (${usesWord(p.spare.left)}${p.spare.where === 'home' ? ', in the chests at home' : ', carried'}): renewing it with ${plural(p.op.units ?? 0, 'phantom membrane')} for ${plural(p.op.cost, 'level')}; ${penaltyLine(p.op)}`;
  if (p.kind === 'grid') return `two worn spare elytras (${p.a.left} and ${usesWord(p.b.left)}): joining them in the crafting grid (one at ${usesWord(p.left)}, no levels)`;
  return `${plural(p.slots.length, 'spare elytra', 'spare elytras')} I took out of the chests at home: putting them back`;
}

export class RepairChore extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'repair';
  private job: RepairJob | undefined;
  /** Decision 0121 addendum 6: the spare pass under way (repairSpares). */
  private spare: SpareJob | undefined;
  /** The slots a spare pass took out of the chests at home and has not put back. */
  private readonly fromHome = new Set<number>();
  private lastCheck = -Infinity;
  /** Track RP1 (RC22 F2): the manager's `!stop` count when the job or the pass was planned (dropWhy). */
  private plannedQuiets: number | undefined;
  nextTry = -Infinity;
  readonly stats = { checks: 0, started: 0, finished: 0, spares: 0 };
  last: RepairReport | undefined;
  /** Decision 0121 addendum 6: the last spare pass. */
  lastSpare: SpareReport | undefined;
  lastWhy = '';
  /** Track SB2 (RC24 F3): why the spare pass does not start (its `not here`), said under repairSpares. */
  spareWhy = '';
  private readonly c: RepairController;

  constructor(c: RepairController) {
    super();
    this.c = c;
    this.persistent = true;
  }

  get priority(): number {
    return PRIORITY.chore;
  }

  get running(): boolean {
    return this.job !== undefined || this.spare !== undefined;
  }

  /** Why the chore would not renew the elytra now (undefined: it would). */
  reason(): string | undefined {
    return this.look().why;
  }

  /**
   * Why the chore would not renew the elytra now (undefined: it would), and (Track K9) the one line for the owner when
   * only an anvil is missing. A Mending elytra only as a last resort (decision 0121 addendum 6, mendingLastResort): no
   * Mending source on and worn to its limit, and never its last renewal; from Track K9 to it the chore renewed one
   * whenever the anvil was quicker than mending it by experience, and the owner's elytra spent five of its six renewals.
   */
  look(): { why?: string; ask?: string } {
    const d = this.c.d;
    const s = d.elytra();
    const cur = s?.current;
    if (!cur) return { why: 'no elytra at hand' };
    const tw = d.settings.get('toolWearLimit');
    if (covers(cur, tw, { uses: ELYTRA_LOW_USES })) return { why: `the elytra has ${ELYTRA_LOW_USES} uses or more over its worn limit` };
    const job = new RepairJob({ item: ELYTRA, mode: 'membranes' });
    const t = job.locate(d);
    if (!t) return { why: 'no elytra at hand' };
    const p = planRepair(job.input(d, t, true));
    // Track K10: the anvil by home counts too (the bot idles in the home area, the anvil may be farther from it),
    // and the walk to it is priced from where the bot stands
    const anvil = findAnvil(d);
    const veto = mendingLastResort(t.piece, d.settings, tw);
    if (veto) return { why: veto };
    if (!anvil || anvil.distance > ANVIL_WALK + 2) {
      const ask = p.ok ? `an anvil within ${anvilHomeRadius(d)} blocks of home would let me renew the elytra (${p.op.units} phantom membrane${p.op.units === 1 ? '' : 's'}, ${p.op.cost} level${p.op.cost === 1 ? '' : 's'}) and fly the trips I walk now` : undefined;
      return { why: noAnvilChore(d), ...(ask ? { ask } : {}) };
    }
    return p.ok ? {} : { why: p.why };
  }

  /** Track K9 / decision 0121 addendum 6: the no-anvil line was said this session (again only after an anvil was found or a renewal ran). */
  private asked = false;
  private askedSpare = false;

  /** Decision 0121 addendum 6: what the spare pass would do now (planSpare), or the spares this chore took out to put back. */
  lookSpare(): { plan?: SparePlan; why?: string; ask?: string; far?: true } {
    const d = this.c.d;
    const back = [...this.fromHome].filter((i) => isElytra(d.inventory.slots[i]?.name ?? ''));
    if (back.length) return { plan: { kind: 'return', slots: back } };
    this.fromHome.clear();
    return planSpare(d);
  }

  /**
   * Track RF23: the spare pass has work, wherever the bot stands (a cheap look for the home area's `not here`): spares
   * this chore took out to put back, or a worn spare carried or at home (in reach or not).
   */
  private sparesDue(): boolean {
    const d = this.c.d;
    if ([...this.fromHome].some((i) => isElytra(d.inventory.slots[i]?.name ?? ''))) return true;
    const s = d.elytra();
    return !!s && wornSpares({ ...s, homeInReach: true }, d.settings.get('toolWearLimit')).length > 0;
  }

  /**
   * Track RP1 (RC22 F2): why planned work is dropped: its setting turned off, or a `!stop` since it was planned (the
   * quiet holds the chore without asking it; afterwards the plan ran as it was made, 41 blocks from home on the Realm).
   * The next look plans afresh with every check. Undefined: it stands.
   */
  private dropWhy(): string | undefined {
    const d = this.c.d;
    if (d.processes.quiets !== this.plannedQuiets) return 'stopped by the owner';
    if (this.spare && !d.settings.get('repairSpares')) return 'repairSpares off';
    if (this.job && !d.settings.get('autoRepair')) return 'autoRepair off';
    return undefined;
  }

  private dropPlanned(why: string): void {
    this.c.d.log?.info(`repair chore: ${this.spare ? 'the spare pass' : 'the renewal'} dropped (${why})`);
    this.drop();
  }

  /** The job or the pass planned now (the `!stop` count it was planned under: dropWhy). */
  private planned(): void {
    this.plannedQuiets = this.c.d.processes.quiets;
  }

  override wants(): boolean {
    const d = this.c.d;
    if (this.job || this.spare) {
      const gone = this.dropWhy();
      if (gone) {
        this.dropPlanned(gone);
        return false;
      }
      // Track RP1 (RC22 F1): a hostile whose way is not known yet does not cut a pass under way (the drowned under the
      // home floor are probed again at every few blocks of the walk)
      const t = d.threat();
      return d.isDay() && !cutsPass(t);
    }
    const now = this.c.now();
    if (now - this.lastCheck < CHECK_MS || now < this.nextTry) return false;
    this.lastCheck = now;
    const hand = !!d.settings.get('autoRepair');
    const spares = !!d.settings.get('repairSpares');
    if (!hand && !spares) return false;
    if (d.processes.userProcesses().length > 0 || !(d.idle?.() ?? true)) return false;
    const home = d.home();
    if (!home) {
      this.lastWhy = 'no home set';
      return false;
    }
    // Track RF23 (RC23 F1): the home area (tasks/home-area.ts; before, 16 across of the home point, silent: the unload
    // ended by a chest 16.6 off and the chore, due, stood idle there 4 minutes); out of it with work due, `not here: ...`
    const cur = d.elytra()?.current;
    const handDue = hand && !!cur && !covers(cur, d.settings.get('toolWearLimit'), { uses: ELYTRA_LOW_USES }) && !(cur.mending && mendingSource(d.settings));
    const spareDue = spares && this.sparesDue();
    // Track SB2 (RC24 F3): the `not here` of work the spare pass has is said under repairSpares, the elytra's under
    // autoRepair (both shared lastWhy: a spare's `not here` read as autoRepair's)
    const notHere = [this.lastWhy, this.spareWhy].find((w) => w.startsWith(NOT_HERE));
    const here = choreHere(choreArea(d.homeArea?.(), home, d.position(), d.settings), notHere ?? this.lastWhy, handDue || spareDue);
    const away = here.why.startsWith(NOT_HERE);
    const clear = (w: string): string => (w.startsWith(NOT_HERE) ? '' : w);
    const lastSpare = this.spareWhy;
    this.lastWhy = away && handDue ? here.why : clear(this.lastWhy);
    this.spareWhy = away && spareDue ? here.why : '';
    if (here.said) d.log?.info(`repair chore: ${handDue ? '' : 'spares: '}${here.said}`);
    if (!here.here) return false;
    // Track RF24 (RC25 F2): the chore runs by day; by night it says so where work is due (before: it returned before
    // any reason, so a worn spare due at night said nothing)
    if (!d.isDay()) {
      this.held('night', handDue, spareDue, lastSpare);
      return false;
    }
    // Track RP1 (RC22 F1): only a hostile that can reach the bot or shoot it (choreThreat); Track RF42: one whose way is
    // not known yet holds it with its own reason (before: the last reason kept; tasks/mend-threat.ts choreStart)
    const t = d.threat();
    if (t) {
      this.held(typeof t === 'string' ? t : t.why, handDue, spareDue, lastSpare);
      return false;
    }
    let why: string | undefined;
    let wait = false; // (a reason that waits REPAIR_BACKOFF_MS)
    if (hand && cur && !covers(cur, d.settings.get('toolWearLimit'), { uses: ELYTRA_LOW_USES })) {
      this.stats.checks++;
      const look = this.look();
      why = look.why;
      wait = why !== undefined;
      if (!why) {
        this.asked = false;
        this.job = new RepairJob({ item: ELYTRA, mode: 'membranes' });
        this.planned();
        this.stats.started++;
        this.lastWhy = '';
        const t = this.job.locate(d);
        const lr = cur.mending && t ? ` (Mending, worn and nothing mends it: a last resort; prior-work penalty ${t.piece.repairCost}, ${renewalsLeft(t.piece.repairCost)} renewals left before it)` : '';
        d.log?.info(`repair chore: the elytra at ${cur.left} uses${lr}: renewing it with phantom membranes`);
        return true;
      }
      // Track K9: only an anvil is missing: said once (the anvil is the owner's block; the bot never places one)
      if (look.ask && !this.asked) {
        this.asked = true;
        d.log?.info(`repair chore: ${look.ask}`);
        d.say?.(look.ask);
      } else if (!look.ask && why !== noAnvilChore(d)) this.asked = false;
    }
    // decision 0121 addendum 6: the worn spares (repairSpares, default off)
    if (spares) {
      const sp = this.lookSpare();
      if (sp.plan) {
        if (sp.plan.kind !== 'return') this.askedSpare = false;
        this.spare = new SpareJob(sp.plan, this.fromHome);
        this.planned();
        this.stats.spares++;
        this.lastWhy = '';
        d.log?.info(`repair chore: ${spareStart(sp.plan)}`);
        return true;
      }
      if (sp.ask && !this.askedSpare) {
        this.askedSpare = true;
        d.log?.info(`repair chore: ${sp.ask}`);
        d.say?.(sp.ask);
      }
      // (no worn spare: nothing to wait for; one at home out of reach (RP1): said, looked at again soon; a refusal waits
      // like the elytra's)
      if (sp.why && sp.why !== NO_WORN_SPARE) {
        why = why ? `${why}; spares: ${sp.why}` : `spares: ${sp.why}`;
        if (!sp.far) wait = true;
      }
    }
    // (Track RP1, RC22 F3: a look with nothing to say clears the last reason: `spares: no worn spare elytra` stayed shown
    // next to `worn spares 58/432 at home`)
    this.lastWhy = why ?? '';
    if (wait) this.nextTry = now + REPAIR_BACKOFF_MS;
    return false;
  }

  /**
   * Track RF24: why the chore waits now (`night`, a hostile; undefined: a probe still running, the last reason kept), as
   * `not now: <why>` under the setting whose work is due (the elytra's under autoRepair, a spare's under repairSpares);
   * with nothing due a `not now` is said nowhere. Before, a hostile's was set under autoRepair with nothing due (RC24 F4,
   * RC25 F1: `not now: a drowned 6 blocks off, its way to me not known yet` at home, all renewed).
   */
  private held(why: string | undefined, handDue: boolean, spareDue: boolean, lastSpare: string): void {
    const w = why === undefined ? undefined : `${NOT_NOW}${why}`;
    const clear = (s: string): string => (s.startsWith(NOT_NOW) ? '' : s);
    this.lastWhy = handDue ? (w ?? this.lastWhy) : clear(this.lastWhy);
    this.spareWhy = spareDue ? (w ?? (lastSpare.startsWith(NOT_NOW) ? lastSpare : '')) : '';
  }

  drop(): void {
    if (!this.job && !this.spare) return;
    this.job = undefined;
    this.spare = undefined;
    this.token++;
    if (this.controlled) this.c.d.cancel();
  }

  protected run(t: number): void {
    // Track RP1 (RC22 F2): planned again only while its setting is on and no `!stop` came since
    const gone = this.dropWhy();
    if (gone) {
      this.dropPlanned(gone);
      return;
    }
    if (this.spare) {
      // decision 0121 addendum 6: planned again on what is carried now (an interrupted pass's spares are put back first)
      const sp = this.lookSpare();
      if (!sp.plan) {
        this.spare = undefined;
        this.endSpare({ ok: false, reason: 'refused', why: sp.why ?? 'nothing to do' }, sp.far === true);
        return;
      }
      const fresh = new SpareJob(sp.plan, this.fromHome);
      this.spare = fresh;
      void this.c.serial(() => fresh.run(this.c.d, () => t !== this.token || this.spare !== fresh)).then(
        (r) => {
          if (this.spare !== fresh || r.reason === 'interrupted') return;
          this.endSpare(r);
        },
        (err: unknown) => {
          this.c.d.log?.warn(`repair chore: ${err instanceof Error ? err.message : String(err)}`);
          if (this.spare === fresh) this.endSpare(undefined);
        },
      );
      return;
    }
    const job = this.job;
    if (!job) return;
    const fresh = new RepairJob(job.ask);
    this.job = fresh;
    void this.c.serial(() => fresh.run(this.c.d, () => t !== this.token || this.job !== fresh)).then(
      (r) => {
        if (this.job !== fresh || r.reason === 'interrupted') return;
        this.end(r);
      },
      (err: unknown) => {
        this.c.d.log?.warn(`repair chore: ${err instanceof Error ? err.message : String(err)}`);
        if (this.job === fresh) this.end(undefined);
      },
    );
  }

  private end(r: RepairReport | undefined): void {
    this.job = undefined;
    this.last = r;
    this.stats.finished++;
    this.nextTry = this.c.now() + (r?.ok ? CHECK_MS : REPAIR_BACKOFF_MS);
    if (r && !r.ok) this.lastWhy = r.why ?? 'failed';
    const d = this.c.d;
    d.log?.info(`repair chore: done, ${r ? repairReply(r) : 'error'}`);
    d.afterJob?.();
  }

  protected halt(): void {
    this.c.d.cancel();
  }

  /**
   * Decision 0121 addendum 6: a spare pass's end: its line said (what it cost), the next look after the back-off.
   * `soon`: the spare is out of reach (Track RP1, RC22 F3): looked at again at the next check, when the bot is home.
   */
  private endSpare(r: SpareReport | undefined, soon = false): void {
    this.spare = undefined;
    this.lastSpare = r;
    this.stats.finished++;
    // (a pass that put spares back looks again soon: the plan it was cut from may still stand)
    this.nextTry = this.c.now() + (r?.ok || soon ? CHECK_MS : REPAIR_BACKOFF_MS);
    if (r && !r.ok) this.lastWhy = `spares: ${r.why ?? 'failed'}`;
    const d = this.c.d;
    d.log?.info(`repair chore: spares: ${r ? (r.line ?? r.why ?? r.reason) : 'error'}`);
    if (r?.line) d.say?.(r.line);
    d.afterJob?.();
  }

  protected override reset(): void {
    this.job = undefined;
    this.spare = undefined;
  }

  behaviour(): string {
    return this.job ? `${this.job.line()} (auto)` : this.spare ? `${this.spare.line()} (auto)` : 'repair (auto)';
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}

/** Track K10: `upkeep: the elytra renewal was given up after 75 s (its stop was priced at 21 s; walking to the anvil at ...): this build goes on without it`. */
export function overLine(what: string, o: { s: number; stopS: number; phase: string }, job: string): string {
  return `upkeep: ${what} was given up after ${Math.round(o.s)} s (its stop was priced at ${o.stopS} s; ${o.phase}): ${job} goes on without it`;
}

/** Builds the chore, starts `!repair`, gives the status and the takeoff's hint. */
export class RepairController {
  readonly chore: RepairChore;
  readonly d: RepairDeps;
  private readonly log: Logger;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(d: RepairDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.chore = d.processes.add(new RepairChore(this));
  }

  now(): number {
    return (this.d.now ?? (() => performance.now()))();
  }

  serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** `!repair ...`. */
  /** Track RF23 (RC23 F2): `!repair`'s refusal before any process starts (RepairJob.precheck), or undefined. */
  refusal(ask: RepairAsk): RepairReport | undefined {
    return new RepairJob({ ...ask, trip: true }).precheck(this.d);
  }

  repair(ask: RepairAsk): RepairProcess {
    this.chore.drop();
    return this.d.processes.add(new RepairProcess(this, ask));
  }

  /** Track K10: a trip of `!repair` is under way (a second `!repair` is busy meanwhile). */
  traveling = false;

  /**
   * Track K10: `!repair` from wherever the bot is. The job runs where the bot stands; when it ends asking for the trip
   * home (the means in the chests at home, the anvil by home), the trip is said with its price (`say`), made the way
   * `!goto` goes (deps.travel: flown when the kit covers it) and the job runs again at home. One trip at most: a job that
   * asks again after it is refused with where the bot ended.
   */
  async fromAnywhere(ask: RepairAsk, say?: (line: string) => void): Promise<RepairReport> {
    // Track RF23 (RC23 F2): a plain refusal is said before any process starts
    const pre = this.refusal(ask);
    if (pre) return pre;
    const trips: string[] = [];
    const withTrips = (r: RepairReport): RepairReport => (trips.length ? { ...r, trips: [...(r.trips ?? []), ...trips] } : r);
    for (let leg = 0; ; leg++) {
      const r = await this.repair({ ...ask, trip: true }).result;
      if (r.reason !== 'travel' || !r.travel) return withTrips(r);
      const t = r.travel;
      if (leg > 0 || !this.d.travel) return withTrips({ ok: false, item: ask.item, reason: 'failed', why: leg > 0 ? `I am still ${plural(Math.round(t.blocks), 'block')} from home after the trip there (${t.why})` : `${t.why}, and I cannot make the trip home from here` });
      const price = this.tripPrice(t.blocks);
      const line = `repair: going home first (${plural(Math.round(t.blocks), 'block')}, ${price}) for ${t.why}`;
      this.log.info(line);
      say?.(line);
      const t0 = this.now();
      this.traveling = true;
      let went: { ok: boolean; why?: string | undefined; interrupted?: boolean };
      try {
        went = await this.d.travel(t.to, 'the repair');
      } finally {
        this.traveling = false;
      }
      const secs = Math.round((this.now() - t0) / 1000);
      if (went.interrupted) return withTrips({ ok: false, item: ask.item, reason: 'interrupted', why: 'on the way home' });
      if (!went.ok) return withTrips({ ok: false, item: ask.item, reason: 'failed', why: `could not get home for the repair: ${went.why ?? 'the trip failed'}` });
      trips.push(`went home first (${plural(Math.round(t.blocks), 'block')} in ${secs} s)`);
      this.log.info(`repair: home after ${secs} s (priced ${price})`);
    }
  }

  /**
   * Track K10: the trip home priced as the upkeep prices a trip (skills/items/upkeep.ts): flown when autoFly is on, the
   * trip is longer than flyMin and the elytra at hand covers it, else walked (`about 52 s walked: the elytra does not
   * cover it`).
   */
  tripPrice(blocks: number): string {
    const d = this.d;
    const cur = new RepairJob({ item: ELYTRA }).locate(d);
    const tw = d.settings.get('toolWearLimit');
    const flyMin = Number(d.settings.get('flyMin'));
    const may = !!d.settings.get('autoFly') && Number.isFinite(flyMin) && blocks > flyMin;
    const covered = !!cur && tripsWith([elytraHand(cur.piece)], 1, blocks, tw).flown === 1;
    if (may && covered) return `about ${Math.round(flySeconds(blocks))} s flown`;
    return `about ${Math.round(walkSeconds(blocks))} s walked${may ? (cur ? ': the elytra does not cover it' : ': no elytra') : ''}`;
  }

  /** What `!repair` would do now for the elytra (nothing moves): the plan, or why none. */
  preview(ask: RepairAsk = { item: ELYTRA }): RepairPlan | undefined {
    const job = new RepairJob(ask);
    const t = job.locate(this.d);
    return t ? planRepair(job.input(this.d, t, true, !!this.d.home())) : undefined;
  }

  /**
   * Track K9 (decision 0121 addendum): the upkeep decision at a job's natural point (skills/items/upkeep.ts). The elytra
   * for `use.trips` and the tools that dig `use.digs.block` are priced in seconds; the one option that saves the job the
   * most (at least UPKEEP.minSaveS) is done here, at an anvil within ANVIL_NEAR of the bot (walked to, never placed), with
   * the job's own process holding the body (no process of its own). Nothing at all with autoRepair off. A line for each
   * piece renewed; with no anvil in reach and a renewal there worth UPKEEP.askS or more, the line that says so (`asks`:
   * the caller says it once a job).
   */
  async upkeep(use: UpkeepUse, cancelled: () => boolean): Promise<UpkeepDone> {
    const out: UpkeepDone = { lines: [], asks: [], logs: [] };
    const d = this.d;
    if (!d.settings.get('autoRepair')) return out;
    const tw = d.settings.get('toolWearLimit');
    const mendAt = d.settings.get('mendAt');
    const anvilAt = (): Vec3 | undefined => d.anvils(d.position(), ANVIL_NEAR)[0] ?? (use.home ? homeAnvil(d, use.home) : undefined);
    const near = (): { distance: number } | undefined => {
      const a = anvilAt();
      const p = d.position();
      return a ? { distance: Math.hypot(a.x + 0.5 - p.x, a.y - p.y, a.z + 0.5 - p.z) } : undefined;
    };
    const means = (names: readonly string[]): Means => {
      const a = d.available(names);
      return { loose: a.loose, boxes: a.boxes, home: a.homeInReach ? a.home : 0 };
    };
    // the elytra, for the trips (with autoFly off every trip is walked: nothing to gain)
    const trips = use.trips;
    if (trips && trips.count > 0 && d.settings.get('autoFly')) {
      const a0 = anvilAt();
      const job = new RepairJob({ item: ELYTRA, mode: 'membranes', anyway: true, ...(a0 ? { anvil: a0 } : {}) }); // (Track K11: the decision renews only for a trip that needs it)
      const t = job.locate(d);
      if (t) {
        const spares = (d.elytra()?.spares ?? []).map((p) => ({ left: p.left, mending: p.mending, unbreaking: p.unbreaking ?? 0 }));
        // (decision 0121 addendum 6: a Mending elytra goes to an anvil only as a last resort, whatever the time it saves)
        const veto = mendingLastResort(t.piece, d.settings, tw);
        const dec = decideElytra({ piece: t.piece, spares, trips: trips.count, blocks: trips.blocks, toolWearLimit: tw, anvil: near(), levels: d.level(), membranes: means(repairMaterials(ELYTRA) ?? []), mendPpm: use.mendPpm ?? 0, ...(veto ? { noRenew: veto } : {}) });
        out.logs.push(`upkeep: the elytra ${t.piece.left}/${t.piece.max} for ${trips.count} trip${trips.count === 1 ? '' : 's'} of ${Math.round(trips.blocks)} blocks: ${decisionLog(dec)}`);
        if (dec.best.kind === 'renew') {
          const h = await this.serial(() => this.held(dec.best.stopS, cancelled, job, (c) => job.run(d, c)));
          const r = h.r;
          if (r.ok) out.lines.push(doneLine('elytra', dec, { trips: trips.count, job: use.job, ...(r.paid !== undefined ? { paid: r.paid } : {}) }));
          else if (h.over) out.lines.push(overLine('the elytra renewal', h.over, use.job));
          else if (r.reason !== 'interrupted') out.lines.push(`upkeep: the elytra was not renewed: ${r.why ?? 'failed'}`);
        } else if (dec.ask) out.asks.push(askLine('elytra', dec.ask, { radius: ANVIL_NEAR, job: use.job }));
        else if (dec.keep) out.asks.push(keepLine(dec.keep, { job: use.job })); // Track K11: the last renewal kept is said (once a job)
      }
    }
    // the tools, for the digs
    const digs = use.digs;
    if (digs && digs.count > 0 && !cancelled()) {
      const inv = d.inventory;
      const tools: ToolHand[] = [];
      inv.slots.slice(0, 36).forEach((it, i) => {
        if (!it || it.count <= 0 || maxDurability(it.name) === undefined) return;
        const p = pieceOf(it, inv.rawItem?.(0, i));
        if (p) tools.push({ ...p, slot: i });
      });
      const dec = decideDigs({
        block: digs.block,
        digs: digs.count,
        tools,
        toolWearLimit: tw,
        mendAt,
        fallback: digs.fallback,
        anvil: near(),
        levels: d.level(),
        material: (name) => {
          const m = repairMaterials(name);
          return m ? { name: m[0]!, means: means(m) } : undefined;
        },
        mendPpm: use.mendPpm ?? 0,
      });
      out.logs.push(`upkeep: the tools for ${digs.count} ${digs.block} to dig: ${decisionLog(dec)}`);
      const b = dec.best;
      if ((b.kind === 'renew' || b.kind === 'combine') && b.slot !== undefined) {
        const name = inv.slots[b.slot]?.name ?? '';
        const a1 = anvilAt();
        const at = a1 ? { anvil: a1 } : {};
        const ask: RepairAsk = b.kind === 'renew' ? { item: name, slot: b.slot, mode: 'membranes', anyway: true, ...at, ...(b.op?.units !== undefined ? { units: b.op.units } : {}) } : { item: name, slot: b.slot, mode: 'combine', anyway: true, ...at, ...(b.with !== undefined ? { with: b.with } : {}) };
        const tj = new RepairJob(ask);
        const h = await this.serial(() => this.held(b.stopS, cancelled, tj, (c) => tj.run(d, c)));
        const r = h.r;
        if (r.ok) out.lines.push(doneLine('digs', dec, { digs: digs.count, block: digs.block, job: use.job, ...(r.paid !== undefined ? { paid: r.paid } : {}) }));
        else if (h.over) out.lines.push(overLine(`the ${name.replace(/_/g, ' ')} ${b.kind === 'combine' ? 'combine' : 'renewal'}`, h.over, use.job));
        else if (r.reason !== 'interrupted') out.lines.push(`upkeep: the ${name.replace(/_/g, ' ')} was not ${b.kind === 'combine' ? 'combined' : 'renewed'}: ${r.why ?? 'failed'}`);
      } else if (dec.ask) out.asks.push(askLine('digs', dec.ask, { radius: ANVIL_NEAR, job: use.job }));
    }
    // carry or park: slots carried for nothing that the rounds could fill: the set-aside Mending pieces nothing chose, at a
    // site where nothing mends them, and with no fireworks box the rockets beyond what the trips need (a live map art
    // carried six such netherite pickaxes and seven stacks of rockets and stopped twice with its inventory full)
    const rounds = use.rounds;
    if (rounds && d.park && !cancelled()) {
      const inv = d.inventory;
      const items: ParkItem[] = [];
      const pieces: string[] = [];
      const rockets: { slot: number; count: number }[] = [];
      let fireworksBox = false;
      inv.slots.slice(0, 36).forEach((it, i) => {
        if (!it || it.count <= 0) return;
        if (isFireworksBox(it.name, inv.rawItem?.(0, i))) fireworksBox = true;
        if (it.name === ROCKET) rockets.push({ slot: i, count: it.count });
        if (it.name === ELYTRA || maxDurability(it.name) === undefined) return;
        const p = pieceOf(it, inv.rawItem?.(0, i));
        if (p && p.enchants.some((e) => e.id === 26) && !usableTool(p, tw, mendAt)) {
          items.push({ slot: i, name: it.name, count: 1, why: 'mending' });
          pieces.push(`${p.name} ${p.left}/${p.max}`);
        }
      });
      const keep = fireworksBox ? Infinity : rocketsKeep(Number(d.settings.get('fireworksKeep')) || 0, use.trips?.count ?? 0, rounds.blocks, Number(d.settings.get('flyMaxClimb')) || 0);
      const hold = rocketHold(rockets, keep);
      for (const r of rockets) if ((hold.get(r.slot) ?? r.count) === 0) items.push({ slot: r.slot, name: ROCKET, count: r.count, why: 'rockets' });
      if (items.length) {
        // a round's trips as they go now: flown when autoFly is on and the elytra at hand covers one, else walked
        const cur = new RepairJob({ item: ELYTRA }).locate(d);
        const flies = d.settings.get('autoFly') && rounds.blocks > 0 && !!cur && tripsWith([elytraHand(cur.piece)], 1, rounds.blocks, tw).flown === 1;
        const tripS = flies ? flySeconds(rounds.blocks) : walkSeconds(rounds.blocks);
        const dec = decidePark({ items, need: rounds.need, carried: rounds.carried, roundS: 2 * tripS, mendPpm: use.mendPpm ?? 0 });
        const extra = items.filter((x) => x.why === 'rockets');
        const what = [
          ...(pieces.length ? [`${pieces.length} set-aside Mending piece${pieces.length === 1 ? '' : 's'} (${pieces.join(', ')})`] : []),
          ...(extra.length ? [`${extra.length} stack${extra.length === 1 ? '' : 's'} of rockets beyond the ${keep} kept (${extra.reduce((n, x) => n + x.count, 0)})`] : []),
        ];
        out.logs.push(`upkeep: ${what.join(', ')}: ${dec.park.length ? 'park' : 'carry'}: ${dec.why}`);
        if (dec.park.length) {
          const r = await d.park(dec.park.map((x) => x.slot), cancelled);
          const asked = new Map<string, number>();
          for (const x of dec.park) if (x.why === 'mending') asked.set(x.name, (asked.get(x.name) ?? 0) + 1);
          const names = [...asked].flatMap(([k, c]) => Array<string>(Math.min(c, r.parked[k] ?? 0)).fill(k));
          for (const k of names) this.parked.set(k, (this.parked.get(k) ?? 0) + 1);
          const n = r.parked[ROCKET] ?? 0;
          if (names.length || n > 0) out.lines.push(parkLine(names, n > 0 ? { n, keep: rockets.reduce((a, x) => a + x.count, 0) - n } : undefined, dec));
          if (r.reason) out.logs.push(`upkeep: the park left some: ${r.reason}`);
        }
      }
    }
    return out;
  }

  /**
   * Track K10: an upkeep job held to its price. The decision priced the stop it makes in the job (`stopS`: the walk to
   * the anvil and back, the material made loose, the operation); past twice that and UPKEEP.overrunS the job is given up
   * (its cancel, and the running walk or fetch cancelled), so a build is never held much longer than the decision priced.
   */
  private async held(stopS: number | undefined, cancelled: () => boolean, job: RepairJob, run: (c: () => boolean) => Promise<RepairReport>): Promise<{ r: RepairReport; over?: { s: number; capS: number; stopS: number; phase: string } }> {
    const capS = 2 * Math.max(0, stopS ?? 0) + UPKEEP.overrunS;
    const t0 = this.now();
    let over: { s: number; capS: number; stopS: number; phase: string } | undefined;
    const late = (): boolean => {
      if (!over && this.now() - t0 > capS * 1000) {
        over = { s: (this.now() - t0) / 1000, capS, stopS: Math.round(stopS ?? 0), phase: job.phase };
        this.log.info(`upkeep: ${job.line()} given up after ${Math.round(over.s)} s (its stop priced ${over.stopS} s, held at most ${Math.round(capS)} s)`);
        this.d.cancel();
      }
      return over !== undefined;
    };
    const timer = setInterval(late, 1000);
    (timer as { unref?: () => void }).unref?.();
    try {
      const r = await run(() => cancelled() || late());
      return over ? { r, over } : { r };
    } finally {
      clearInterval(timer);
    }
  }

  /**
   * Track K9: the set-aside Mending pieces the upkeep put into the home chests, by item name (in memory: a restart forgets
   * them; they stay in the chests). The mend chore takes one back at home before it mends (tasks/process/mend.ts).
   */
  readonly parked = new Map<string, number>();

  /** Track K9: one parked piece is carried again (the mend chore took it back), or is no longer in the chests. */
  unpark(name: string): void {
    const n = (this.parked.get(name) ?? 0) - 1;
    if (n > 0) this.parked.set(name, n);
    else this.parked.delete(name);
  }

  /**
   * The takeoff's refusal for the elytra (chat/commands-fly.ts): `; !repair renews it at an anvil (3 phantom membranes,
   * 4 levels: 432/432)` when the renewal `!repair` would pay covers the trip; the levels it lacks when only they are
   * short; empty otherwise.
   */
  tripHint(need: ElytraNeed): string {
    try {
      const job = new RepairJob({ item: ELYTRA });
      const t = job.locate(this.d);
      if (!t) return '';
      // Track K10: the means at home count from anywhere (`!repair` goes home for them), as the chore and `!repair` count them
      const input = job.input(this.d, t, true, !!this.d.home());
      // Track K11: the command that would do it: `!repair last` for the last renewal, `!repair anyway` for a Mending piece above half
      const p0 = planRepair(input);
      const p = p0.ok ? p0 : planRepair({ ...input, last: true });
      const kept = hasMend(t.piece) ? mendingSource(this.d.settings) : undefined; // (decision 0121 addendum 6: kept up: `anyway`)
      const cmd = `!repair${!p0.ok && p0.kind === 'last' ? ' last' : mendFirst(t.piece) || kept ? ' anyway' : ''}`;
      const tw = this.d.settings.get('toolWearLimit');
      const after = (op: AnvilOp): boolean => covers({ left: op.result.left, mending: op.result.enchants.some((e) => e.id === 26), unbreaking: op.result.enchants.find((e) => e.id === 17)?.lvl ?? 0 }, tw, need);
      const how = (op: AnvilOp): string => (op.kind === 'material' ? `${op.units} phantom membrane${op.units === 1 ? '' : 's'}` : 'combined with the second elytra');
      if (p.ok) return after(p.op) ? `; ${cmd} renews it at an anvil (${how(p.op)}, ${p.op.cost} level${p.op.cost === 1 ? '' : 's'}: ${p.op.result.left}/${p.op.target.max}${cmd.endsWith(' last') ? ', its last renewal' : ''})` : '';
      if (p.kind === 'levels' && p.op && after(p.op)) return `; ${cmd} at an anvil would cover it with ${p.op.cost} levels (I have ${input.levels ?? '?'})`;
      return '';
    } catch (err) {
      this.log.warn(`repair: the trip hint: ${err instanceof Error ? err.message : String(err)}`);
      return '';
    }
  }

  /** `!repair status` (one line joined). */
  statusLine(): string {
    return this.statusLines().join(' | ');
  }

  /** `!repair status`: one line, or two when it does not fit one. */
  statusLines(): string[] {
    const job = new RepairJob({ item: ELYTRA });
    const t = job.locate(this.d);
    const lv = this.d.level();
    const anvil = findAnvil(this.d); // Track K10: by home too, or one remembered
    const mats = this.d.available(repairMaterials(ELYTRA) ?? []);
    const parts: string[] = [];
    if (t) {
      const left = renewalsLeft(t.piece.repairCost);
      parts.push(`${pieceText(t.piece, { penalty: false })}${t.worn ? ' on my back' : ' carried'}, ${left > 0 ? `${left} renewal${left === 1 ? '' : 's'} left before too expensive` : 'too expensive to renew'}`);
      const offer = renewOffer(t.piece, hasMend(t.piece) ? mendingSource(this.d.settings) : undefined);
      if (offer) parts.push(offer);
    } else parts.push('no elytra at hand');
    parts.push(`phantom membranes ${mats.loose} carried${mats.boxes ? `, ${mats.boxes} boxed` : ''}${mats.home ? `, ${mats.home} at home` : ''}`);
    parts.push(`level ${lv ?? '?'}`);
    parts.push(anvil ? `anvil at ${fmtCell(anvil.at)}${anvil.where === 'home' ? ' by home' : ''}${anvil.distance > ANVIL_WALK + 2 ? ` (${plural(Math.round(anvil.distance), 'block')} away: !repair goes home first)` : ''}` : noAnvilChore(this.d));
    const ch = this.chore;
    const waitS = Math.max(0, Math.ceil((ch.nextTry - this.now()) / 1000));
    parts.push(`autoRepair ${this.d.settings.get('autoRepair') ? 'on' : 'off'}${ch.running ? ', running' : waitS > 0 ? `, next look in ${waitS} s` : ''}${ch.lastWhy ? ` (${ch.lastWhy})` : ''}`);
    // decision 0121 addendum 6: the worn spares and the last spare pass
    const es = this.d.elytra();
    // (Track RP1: the ones at home out of reach too, said so)
    const worn = es ? wornSpares({ ...es, homeInReach: true }, this.d.settings.get('toolWearLimit')) : [];
    const at = es?.homeInReach ? 'at home' : 'at home (out of reach)';
    // (Track SB2, RC24 F3: the spare pass's own `not here`, not autoRepair's)
    if (worn.length || this.d.settings.get('repairSpares') || ch.lastSpare?.line) parts.push(`repairSpares ${this.d.settings.get('repairSpares') ? 'on' : 'off'}${ch.spareWhy ? ` (${ch.spareWhy})` : ''}${worn.length ? `: worn spares ${worn.map((w) => `${w.left}/${elytraMax()} ${w.where === 'home' ? at : 'carried'}`).join(', ')}` : ''}${ch.lastSpare?.line ? `; last: ${ch.lastSpare.line}` : ''}`);
    return packLines([`repair: ${parts[0]!}`, ...parts.slice(1)]);
  }

  dispose(): void {
    this.d.processes.stop(this.chore);
  }
}

