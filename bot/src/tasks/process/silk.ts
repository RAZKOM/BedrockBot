// Track EV1 (decision 0176, docs/home.md "The Silk Touch pickaxe", docs/dev/home.md "The ender vault"): the gate of the
// vault's uses away from home. Only a Silk Touch pickaxe picks the bot's ender chest up again (any other one breaks it
// into obsidian), so the carried ender chest is set down away from home only with one carried (skills/home/ender.ts).
//
// `!get silk_touch_pickaxe` (and the vault chore once by itself): a Silk Touch book out of the chests at home combined
// with a diamond pickaxe at an anvil.
//   books     the chest memory counts the Silk Touch books of every chest it read (ChestRecord.silk, Track EV1); a chest
//             read before that was kept holds books of unknown enchantments: the take opens it and reads them (the
//             withdrawal's choice at the chest refuses every other book). A Silk Touch book the bot carries counts (the
//             one the enchanting table gave: Track ST1). No Silk Touch book: the enchanting table makes one
//             (tasks/process/silk-table.ts, Track ST1).
//   pickaxe   a diamond pickaxe out of the chests at home with no Silk Touch and no Fortune (the anvil never joins the
//             two), the one with the fewest enchantments and the lowest prior-work penalty first; never the pickaxe the
//             bot digs with (Track ST1: or the plain one the table's job took out of them already: `pick`).
//   cost      the book's Silk Touch costs 4 levels (Silk Touch's multiplier 8, halved for a book) plus both pieces'
//             prior-work penalties: the book and the pickaxe with the lowest penalties are taken (skills/items/anvil.ts
//             combineOp, checkOp: the levels and the 40-level limit checked before anything is paid).
//   anvil     the anvil by home (tasks/process/repair.ts homeAnvil) or one near; with none, one is made only when the
//             chests at home hold iron in plenty (ANVIL_IRON_PLENTY ingots' worth, twice an anvil's 31), set down beside
//             the bot, used and picked up again; else the reply says what is missing.
//   never     the elytra goes on no anvil here; nothing but the book and the pickaxe is put in.
import { checkOp, combineOp, pieceOf, pieceText, repairCostOf, type AnvilOp, type AnvilPiece } from '../../skills/items/anvil.ts';
import type { AnvilOutcome, AnvilUse } from '../../skills/items/anvil-use.ts';
import { isSilkPickaxe, silkSlot } from '../../skills/home/ender.ts';
import { ENCH_MENDING } from '../../skills/survival/tools.ts';
import type { NearWalk } from '../../skills/nav/nearway.ts';
import type { ChestRecord } from '../../world/cache/chests.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { plural } from '../../core/style.ts';

export const ENCH_SILK_TOUCH = 16;
export const ENCH_FORTUNE = 18;
export const ENCHANTED_BOOK = 'enchanted_book';
/** The pickaxe a Silk Touch book goes onto. */
export const SILK_BASE = 'diamond_pickaxe';
/** Iron an anvil takes in ingots' worth: 3 iron blocks and 4 ingots. */
export const ANVIL_IRON = 31;
/** An anvil is made only when the chests at home hold this much iron (ingots' worth): twice an anvil's. */
export const ANVIL_IRON_PLENTY = 2 * ANVIL_IRON;
/** The levels a Silk Touch book costs on an item with no prior-work penalty (Silk Touch I, multiplier 8 halved for a book). */
export const SILK_BOOK_LEVELS = 4;

const bare = (n: string): string => n.replace(/^minecraft:/, '');

/** an enchanted book with Silk Touch. */
export function isSilkBook(s: Pick<ItemStack, 'name' | 'enchants'> | null | undefined): boolean {
  return !!s && bare(s.name) === ENCHANTED_BOOK && (s.enchants ?? []).some((e) => e.id === ENCH_SILK_TOUCH && (e.lvl ?? 1) > 0);
}

/** a pickaxe a Silk Touch book may go onto: a diamond pickaxe with neither Silk Touch nor Fortune (the anvil never joins those). */
export function silkBaseOk(s: Pick<ItemStack, 'name' | 'enchants'> | null | undefined): boolean {
  return !!s && bare(s.name) === SILK_BASE && !(s.enchants ?? []).some((e) => e.id === ENCH_SILK_TOUCH || e.id === ENCH_FORTUNE);
}

/** The anvil's view of an enchanted book (no uses; its prior-work tag from the item or its NBT). */
export function bookPiece(s: Pick<ItemStack, 'name' | 'enchants' | 'repairCost'>, raw?: unknown): AnvilPiece {
  return { name: bare(s.name), left: 0, max: 0, repairCost: s.repairCost ?? repairCostOf(raw), enchants: (s.enchants ?? []).map((e) => ({ id: e.id, lvl: e.lvl })), book: true };
}

/** What the chests at home hold for the job, by the chest memory. */
export interface SilkStock {
  /** Silk Touch books in chests read with their enchantments. */
  books: number;
  /** Enchanted books in chests read before their enchantments were kept (unknown: the take reads them). */
  unread: number;
  /** Diamond pickaxes (Track RF42: without the Silk Touch ones, which are no base for a book). */
  picks: number;
  /** Iron in ingots' worth (blocks count 9). */
  iron: number;
  /**
   * Track RF42: Silk Touch pickaxes lying loose in the chests at home (`ChestRecord.silk`, any pickaxe kind; absent:
   * none). Track RF52: a machine's chest too (`skip` is for the materials, never for a take-back: Realm check 48 had
   * the bot's own in a hopper line's chest, unseen, and an owner's book spent on a new one).
   */
  stored?: number;
  /** Track RF52: Silk Touch pickaxes recorded in chests at home the bot cannot reach (none is made while one lies there). */
  storedAway?: number;
}

/** Track RF42: the pickaxe kinds by the order a stored Silk Touch one is fetched in (the cheapest that does the job first). */
export const PICKAXE_KINDS: readonly string[] = ['diamond_pickaxe', 'iron_pickaxe', 'golden_pickaxe', 'copper_pickaxe', 'stone_pickaxe', 'wooden_pickaxe', 'netherite_pickaxe'];

/** Track RF42: of a chest's record, the Silk Touch pickaxes it holds loose, by kind (none: empty). */
export function silkPicksIn(r: Pick<ChestRecord, 'silk'>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(r.silk ?? {})) if (k.endsWith('_pickaxe') && v > 0) out[k] = v;
  return out;
}

/** Track RF52: the Silk Touch pickaxes a chest's record holds loose, every kind. */
const silkHeld = (r: ChestRecord): number => Object.values(silkPicksIn(r)).reduce((a, v) => a + v, 0);

/**
 * The stock in the read chests (`skip`: chests whose materials the job never takes, a machine's). Track RF52: the stored
 * Silk Touch pickaxes count in every read chest, a machine's too (the take-back is a take, not a cooker's input).
 */
export function silkStock(records: readonly ChestRecord[], skip?: (r: ChestRecord) => boolean): SilkStock {
  const out: SilkStock = { books: 0, unread: 0, picks: 0, iron: 0, stored: 0, storedAway: 0 };
  for (const r of records) {
    if (r.readAt <= 0) continue;
    const picks = silkHeld(r);
    if (r.unreachable) out.storedAway = (out.storedAway ?? 0) + picks;
    else out.stored = (out.stored ?? 0) + picks;
    if (skip?.(r)) continue;
    const books = r.contents[ENCHANTED_BOOK] ?? 0;
    if (r.silk === undefined) out.unread += books;
    else out.books += r.silk[ENCHANTED_BOOK] ?? 0;
    // (Track RF42: a Silk Touch diamond pickaxe is no base: on the Realm `2 diamond pickaxes` counted the stored one)
    out.picks += Math.max(0, (r.contents[SILK_BASE] ?? 0) - (r.silk?.[SILK_BASE] ?? 0));
    out.iron += (r.contents.iron_ingot ?? 0) + 9 * (r.contents.iron_block ?? 0);
  }
  return out;
}

/** Track RF36: the enchanted books the chests at home hold (read or not). */
export function booksAtHome(records: readonly ChestRecord[], skip?: (r: ChestRecord) => boolean): number {
  return records.reduce((a, r) => a + (r.readAt > 0 && !skip?.(r) ? (r.contents[ENCHANTED_BOOK] ?? 0) : 0), 0);
}

/**
 * Track RF36: why no Silk Touch book came, in plain words. On the Realm the line said `no Silk Touch book came out of
 * the chests at home (the chests at home gave none (the 80 there do not fit))`: the 80 were enchanted books with no
 * Silk Touch. Every book read and none with it: `no Silk Touch book at home (the 80 enchanted books there have none;
 * ...)`; books not read yet: how many.
 */
export function noSilkBookWords(s: SilkStock, books: number): string {
  const makes = SILK_TABLE_HINT;
  if (s.unread > 0) return `no Silk Touch book came out of the chests at home (${plural(s.unread, 'book')} not read yet)`;
  if (books > 0) return `no Silk Touch book at home (the ${plural(books, 'enchanted book')} there ${books === 1 ? 'has' : 'have'} none; ${makes})`;
  return `no Silk Touch book at home (${makes})`;
}

/**
 * Track ST1: what makes a Silk Touch book (before: `an enchanting table or a librarian makes one; I do neither`; the bot
 * makes one at an enchanting table now, tasks/process/silk-table.ts).
 */
export const SILK_TABLE_HINT = '!get silk_touch_pickaxe makes one at an enchanting table';

/** The chest-memory rule of the book's take: a chest known to hold no Silk Touch book is never opened for one. */
export function noSilkThere(r: ChestRecord): boolean {
  return r.silk !== undefined && !((r.silk[ENCHANTED_BOOK] ?? 0) > 0);
}

/**
 * `!vault status`'s Silk Touch line: `Silk Touch pickaxe: carried` / Track RF42: `none carried; 1 in the chests at home
 * (!get silk_touch_pickaxe takes it)` / `none: 2 Silk Touch books at home (!get silk_touch_pickaxe)` / `none: no Silk
 * Touch book known at home (71 books not read yet: !get silk_touch_pickaxe reads them)` / `none: no Silk Touch book at
 * home`. On the Realm (check 40) the line said `none` while the chest memory held the one the unload had stored.
 */
export function silkLine(carried: boolean, s: SilkStock): string {
  const stored = s.stored ?? 0;
  // Track RF53 (Realm check 49: `carried` alone, the owner's in a chest at home not counted): the stored ones too
  if (carried) {
    const away = s.storedAway ?? 0;
    const more = [...(stored > 0 ? [`${stored} more in the chests at home`] : []), ...(away > 0 ? [`${away} in a chest at home I cannot reach`] : [])];
    return `Silk Touch pickaxe: carried${more.length ? `; ${more.join(', ')}` : ''}`;
  }
  if (stored > 0) return `Silk Touch pickaxe: none carried; ${stored} in the chests at home (!get silk_touch_pickaxe takes ${stored === 1 ? 'it' : 'one'})`;
  // Track RF52: one recorded where no walk gets to it: no other one is made while it lies there
  if ((s.storedAway ?? 0) > 0) return `Silk Touch pickaxe: none carried; ${s.storedAway} in a chest at home I cannot reach (clear the way, then !get silk_touch_pickaxe)`;
  if (s.books > 0) return `Silk Touch pickaxe: none; ${plural(s.books, 'Silk Touch book')} at home (!get silk_touch_pickaxe)`;
  if (s.unread > 0) return `Silk Touch pickaxe: none; no Silk Touch book known at home (${plural(s.unread, 'book')} not read yet: !get silk_touch_pickaxe reads them)`;
  return 'Silk Touch pickaxe: none; no Silk Touch book at home (!get silk_touch_pickaxe makes one at an enchanting table)';
}

export interface SilkDeps {
  inventory: { readonly slots: readonly (ItemStack | null)[]; rawItem?(window: number, slot: number): unknown };
  /** The chest memory at home. */
  records(): ChestRecord[];
  /** Chests the job never opens (a machine's). */
  skip?: (r: ChestRecord) => boolean;
  /** The experience level (undefined: not sent yet). */
  level(): number | undefined;
  /**
   * One item out of the chests at home that `accept` takes (read at the chest; `rank` higher first, `chest` the chest
   * order by its memory): its player slot, or why none came. `anyChest` (Track RF52, a take-back): a machine's chest
   * too (the wiring's `skip` keeps the job's materials out of one, never the bot's own pickaxe).
   */
  take(name: string, pick: { accept: (st: ItemStack) => boolean; rank?: (st: ItemStack) => number; chest?: (r: ChestRecord) => number; skip?: (r: ChestRecord) => boolean; anyChest?: boolean }, cancelled: () => boolean): Promise<{ slot?: number; why?: string }>;
  /** The anvil to use (by home, or near the bot). */
  anvil(): Vec3 | undefined;
  /** An anvil made out of the iron at home and set down beside the bot (only called with iron in plenty). */
  makeAnvil?(cancelled: () => boolean): Promise<{ at?: Vec3; why?: string }>;
  /** The made anvil dug and picked up again after its use. */
  pickUpAnvil?(at: Vec3, cancelled: () => boolean): Promise<string | undefined>;
  walkTo(anvil: Vec3, cancelled: () => boolean): Promise<NearWalk>;
  inReach(anvil: Vec3): boolean;
  use(at: Vec3, u: AnvilUse, predict: (target: ItemStack) => ItemStack): Promise<AnvilOutcome>;
  log?: Logger;
}

export interface SilkReport {
  ok: boolean;
  /** The reply (`get silk_touch_pickaxe: ...`). */
  line: string;
  /** Track RF52: the game chat's form when `line` is longer than CHAT_END_BYTES (core/style.ts endLines). */
  short?: string;
  /** Where the Silk Touch pickaxe is. */
  slot?: number;
  op?: AnvilOp;
  /** Levels paid (the experience attribute before and after). */
  paid?: number;
  interrupted?: boolean;
}

const HEAD = 'get silk_touch_pickaxe: ';

/** Track RF53: the answer when the bot carries a Silk Touch pickaxe (`!get silk_touch_pickaxe` starts nothing then). */
export function silkCarriedLine(slot: number): string {
  return `${HEAD}I carry one already (slot ${slot})`;
}
const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

/** Track ST1: the job's options: the plain diamond pickaxe the table's job took out of the chests at home already. */
export interface SilkOptions {
  /** Its player slot (the job takes no other). */
  pick?: number;
}

/** The refusal before anything moves (undefined: the job may start). */
export function silkPrecheck(d: Pick<SilkDeps, 'inventory' | 'records' | 'skip' | 'level' | 'anvil' | 'makeAnvil'>, o: SilkOptions = {}): SilkReport | undefined {
  const have = silkSlot(d.inventory.slots);
  if (have >= 0) return { ok: true, line: silkCarriedLine(have), slot: have };
  const s = silkStock(d.records(), d.skip);
  // Track RF52 (Realm check 48): never a new one while the chest memory holds one, a machine's chest or out of reach
  // included (the take-back runs first: fetchSilkPickaxe; on the Realm an owner's book was spent beside the bot's own)
  const kept = d.records().find((r) => r.readAt > 0 && silkHeld(r) > 0);
  if (kept) return { ok: false, line: `${HEAD}one lies in the ${kept.kind.replace(/_/g, ' ')} at ${fmt(kept)}${kept.unreachable ? `, which I cannot reach (${kept.unreachable})` : ' (!get silk_touch_pickaxe takes it)'}; I make no other one while it is there`, short: `${HEAD}one lies at ${fmt(kept)}; I make no other` };
  // Track ST1: a Silk Touch book carried counts (the table's), and so does the pickaxe the table's job carries
  const bookCarried = d.inventory.slots.slice(0, 36).some((x) => isSilkBook(x));
  if (o.pick !== undefined && silkBaseOk(d.inventory.slots[o.pick])) s.picks += 1;
  if (s.books + s.unread === 0 && !bookCarried) {
    const books = booksAtHome(d.records(), d.skip);
    if (books > 0) return { ok: false, line: `${HEAD}${noSilkBookWords(s, books)}${s.picks ? '' : '; no diamond pickaxe either'}` };
    return { ok: false, line: `${HEAD}no Silk Touch book in the chests at home${s.picks ? '' : ' and no diamond pickaxe'} (${SILK_TABLE_HINT})` };
  }
  if (s.picks === 0) return { ok: false, line: `${HEAD}no diamond pickaxe without Fortune in the chests at home to put Silk Touch on` };
  if (!d.anvil() && !(d.makeAnvil && s.iron >= ANVIL_IRON_PLENTY)) return { ok: false, line: `${HEAD}no anvil by home, and ${s.iron} iron (ingots' worth) at home is short of the ${ANVIL_IRON_PLENTY} I make one from` };
  const lv = d.level();
  if (lv !== undefined && lv < SILK_BOOK_LEVELS) return { ok: false, line: `${HEAD}the book costs ${SILK_BOOK_LEVELS} levels at the anvil and I have ${lv}` };
  return undefined;
}

/**
 * Track RF36: the job's result for its process: a failure carries its line's words as the `reason` (events/jobs.ts
 * outcomeOf: the away note's body), not `failed`.
 */
export function silkResult(r: SilkReport): SilkReport & { reason?: string } {
  return r.ok || r.interrupted ? r : { ...r, reason: r.line.startsWith(HEAD) ? r.line.slice(HEAD.length) : r.line };
}

/**
 * Track RF52: with no Silk Touch pickaxe recorded in a chest the bot reaches and one recorded in a chest it cannot reach,
 * the refusal (nothing is made while it lies there); undefined otherwise.
 */
export function silkAway(records: readonly ChestRecord[]): SilkReport | undefined {
  const held = records.filter((r) => r.readAt > 0 && silkHeld(r) > 0);
  const a = held.find((r) => r.unreachable);
  if (!a || held.some((r) => !r.unreachable)) return undefined;
  return { ok: false, line: `${HEAD}one lies in the ${a.kind.replace(/_/g, ' ')} at ${fmt(a)}, which I cannot reach (${a.unreachable ?? 'no way'}); I make no other one while it is there`, short: `${HEAD}one lies at ${fmt(a)}, out of my reach` };
}

/**
 * Track RF42 (Realm check 40): a Silk Touch pickaxe already in the chests at home is taken back before one is made. On the
 * Realm the idle unload had stored the bot's own, `!vault status` said `none` and `!get silk_touch_pickaxe` planned a new
 * one from a book (refused: 3 levels of the 4). The chests the memory says hold one are asked (`ChestRecord.silk`), the
 * cheapest kind first (PICKAXE_KINDS), and of a kind the piece with no Mending and the fewest other enchantments: an
 * owner's Mending netherite pickaxe with Silk Touch is the last one taken. Undefined: none is stored (the make goes on).
 *
 * Track RF52 (Realm check 48): the bot's own, put in a chest of a hopper line, was skipped as a machine's chest (`skip`,
 * the materials' rule) and an owner's Silk Touch book went onto an owner's pickaxe at the anvil. A take-back asks any
 * read chest (`anyChest`: a machine's too; it is a take, not a cooker's input). One recorded only where no walk gets
 * to it, or one that does not come out while the memory still holds it: a refusal (`ok: false`) that says where it
 * lies, and nothing is made; a record the take proved stale (read again at the chest: none there) lets the make go on.
 */
export async function fetchSilkPickaxe(d: Pick<SilkDeps, 'inventory' | 'records' | 'take' | 'log'>, cancelled: () => boolean): Promise<SilkReport | undefined> {
  const have = silkSlot(d.inventory.slots);
  if (have >= 0) return { ok: true, line: silkCarriedLine(have), slot: have };
  const read = (): ChestRecord[] => d.records().filter((r) => r.readAt > 0 && silkHeld(r) > 0);
  const recs = read().filter((r) => !r.unreachable);
  if (!recs.length) return silkAway(d.records());
  const kinds = PICKAXE_KINDS.filter((k) => recs.some((r) => (silkPicksIn(r)[k] ?? 0) > 0));
  let why: string | undefined;
  for (const kind of kinds) {
    const there = (r: ChestRecord): number => silkPicksIn(r)[kind] ?? 0;
    const rank = (st: ItemStack): number => -(1000 * Number((st.enchants ?? []).some((e) => e.id === ENCH_MENDING)) + 10 * (st.enchants?.length ?? 0));
    const r = await d.take(kind, { accept: (st) => bare(st.name) === kind && isSilkPickaxe(st), rank, chest: there, skip: (rec) => there(rec) <= 0, anyChest: true }, cancelled);
    if (cancelled()) return { ok: false, line: `${HEAD}stopped`, interrupted: true };
    if (r.slot !== undefined && isSilkPickaxe(d.inventory.slots[r.slot] ?? null)) {
      d.log?.info(`silk: took the ${kind} with Silk Touch out of the chests at home (slot ${r.slot})`);
      return { ok: true, line: `${HEAD}took the ${kind.replace(/_/g, ' ')} with Silk Touch out of the chests at home (slot ${r.slot}); it picks my ender chest up again`, short: `${HEAD}took mine back from the chests at home (slot ${r.slot})`, slot: r.slot };
    }
    why = r.why;
  }
  // the take read the chests again: a record still holding one stops the make (it is there, the take did not get it)
  const still = read();
  if (still.length === 0) {
    d.log?.info(`silk: the Silk Touch pickaxe the chest memory held is gone (${why ?? 'none came'}): making one`);
    return undefined;
  }
  const at = still.find((r) => !r.unreachable) ?? still[0]!;
  return { ok: false, line: `${HEAD}the one in the ${at.kind.replace(/_/g, ' ')} at ${fmt(at)} did not come out (${why ?? 'none came'}); I make no other one while it is there`, short: `${HEAD}the one at ${fmt(at)} did not come out` };
}

/** The job (see the file comment): the Silk Touch pickaxe in a player slot, or why not. */
export async function makeSilkPickaxe(d: SilkDeps, cancelled: () => boolean, o: SilkOptions = {}): Promise<SilkReport> {
  const log = d.log ?? silentLogger;
  const stop: SilkReport = { ok: false, line: `${HEAD}stopped`, interrupted: true };
  const pre = silkPrecheck(d, o);
  if (pre) return pre;
  // the anvil first: nothing comes out of the chests for a job with no anvil
  let anvil = d.anvil();
  let made = false;
  if (!anvil) {
    const m = await d.makeAnvil!(cancelled);
    if (cancelled()) return stop;
    if (!m.at) return { ok: false, line: `${HEAD}no anvil by home, and making one failed (${m.why ?? 'no reason'})` };
    anvil = m.at;
    made = true;
    log.info(`silk: made an anvil and set it down at ${fmt(anvil)}`);
  }
  const at = anvil;
  const finish = async (r: SilkReport): Promise<SilkReport> => {
    if (!made || cancelled()) return r;
    const why = await d.pickUpAnvil?.(at, cancelled);
    return { ...r, line: `${r.line}; the anvil I made ${why ? `stays at ${fmt(at)} (${why})` : 'is picked up again'}` };
  };
  // the book: a Silk Touch one, the lowest prior-work penalty first, the chests known to hold one first
  const skip = (r: ChestRecord): boolean => noSilkThere(r) || (d.skip?.(r) ?? false);
  let book = d.inventory.slots.slice(0, 36).findIndex((x) => isSilkBook(x));
  if (book < 0) {
    const b = await d.take(ENCHANTED_BOOK, { accept: (st) => isSilkBook(st), rank: (st) => -(st.repairCost ?? 0), chest: (r) => r.silk?.[ENCHANTED_BOOK] ?? 0, skip }, cancelled);
    if (cancelled()) return stop;
    if (b.slot === undefined || !isSilkBook(d.inventory.slots[b.slot])) {
      const s = silkStock(d.records(), d.skip);
      return finish({ ok: false, line: `${HEAD}${noSilkBookWords(s, booksAtHome(d.records(), d.skip))}` });
    }
    book = b.slot;
  }
  // the pickaxe: out of the chests at home (never one the bot carries: it may be the one it digs with), a plain one first
  // (fewest enchantments, then the lowest prior-work penalty)
  const p: { slot?: number; why?: string } = o.pick !== undefined && silkBaseOk(d.inventory.slots[o.pick]) ? { slot: o.pick } : await d.take(SILK_BASE, { accept: (st) => silkBaseOk(st), rank: (st) => -(10 * (st.enchants?.length ?? 0) + (st.repairCost ?? 0)), ...(d.skip ? { skip: d.skip } : {}) }, cancelled);
  if (cancelled()) return stop;
  if (p.slot === undefined || !silkBaseOk(d.inventory.slots[p.slot])) return finish({ ok: false, line: `${HEAD}no diamond pickaxe without Fortune came out of the chests at home${p.why ? ` (${p.why})` : ''}; the book stays with me` });
  const pick = p.slot;
  const target = pieceOf(d.inventory.slots[pick]!, d.inventory.rawItem?.(0, pick));
  const bookIt = d.inventory.slots[book]!;
  if (!target) return finish({ ok: false, line: `${HEAD}the pickaxe in slot ${pick} has no uses I know` });
  const op = combineOp(target, bookPiece(bookIt, d.inventory.rawItem?.(0, book)));
  const no = checkOp(op, d.level());
  if (no) return finish({ ok: false, line: `${HEAD}${no.why}; the book and the pickaxe stay with me`, op });
  log.info(`silk: ${pieceText(target)} with ${pieceText(op.sacrifice!)} at ${fmt(at)} for ${plural(op.cost, 'level')}`);
  if (!d.inReach(at)) {
    const w = await d.walkTo(at, cancelled);
    if (cancelled()) return stop;
    if (!w.ok || !d.inReach(at)) return finish({ ok: false, line: `${HEAD}the walk to the anvil at ${fmt(at)} failed (${w.ok ? 'out of reach' : w.why}); the book and the pickaxe stay with me`, op });
  }
  const r = await d.use(at, { input: pick, material: { slot: book, count: 1 } }, (t) => ({ ...t, enchants: op.result.enchants.map((e) => ({ ...e })), ...(op.result.repairCost > 0 ? { repairCost: op.result.repairCost } : {}) }));
  if (cancelled() && !r.ok) return stop;
  const paid = r.levelsBefore !== undefined && r.levelsAfter !== undefined ? r.levelsBefore - r.levelsAfter : undefined;
  const now = r.item ?? d.inventory.slots[pick];
  if (!r.ok || !isSilkPickaxe(now ?? null)) return finish({ ok: false, line: `${HEAD}the anvil at ${fmt(at)} refused it (${r.reason ?? 'no Silk Touch on the result'}${r.left ? `; ${r.left} stayed in it` : ''}); the book and the pickaxe stay with me`, op });
  return finish({ ok: true, line: `${HEAD}made one: a diamond pickaxe with Silk Touch for ${plural(paid ?? op.cost, 'level')} at the anvil at ${fmt(at)} (slot ${pick}); it picks my ender chest up again`, short: `${HEAD}made one at the anvil (${plural(paid ?? op.cost, 'level')}, slot ${pick})`, slot: pick, op, ...(paid !== undefined ? { paid } : {}) });
}
