// docs/trading.md "A Mending book for your gear", decision 0162 "Addendum: the Mending kit": the rules of `!mending`,
// pure (the job: tasks/process/mending.ts; the wiring: chat/commands-mending.ts).
//
//   gear         every item that wears out the bot has: worn, held and carried (survival/mend.ts gearPieces reads
//                them, with their Mending), inside its carried shulker boxes (the box item's NBT `Items`), and the
//                chests at home it knows (ChestRecord: counts by name, and how many of each have Mending when read)
//   books        the Mending books it has: carried, in its carried boxes, at home (by the chest records)
//   offers       the Mending books the librarians in the trade book sell, cheapest first, then the nearest
//   chooseBook   a book with Mending alone first (carried, then boxed, then at home); one with more on it only when
//                the owner said so (`extra`): its other enchantments would go on the item too
//   chooseTarget the piece of a name that gets the book: without Mending, without Infinity, at hand first
//   refusals     Mending already, Infinity (Mending cannot sit with it), no durability (only things that wear out
//                take Mending), too expensive (40 levels or more: the cost said first), too few levels
//   plan         the anvil's operation (skills/items/anvil.ts combineOp: the book's enchantments at the book's
//                multiplier, both pieces' prior-work penalties) and its checks before anything is bought or moved
//   lines        `!mending status`, the end line (levels, emeralds, the anvil's wear), the missing emeralds with what
//                could be sold for them, the elytra's renewal when it has Mending already
import { tagEnchants } from '../../world/inventory.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { itemsText } from '../home/bring.ts';
import { gearPieces, type GearInventory, type PieceWhere } from '../survival/mend.ts';
import { ENCH_MENDING, maxDurability } from '../survival/tools.ts';
import { ageWords, enchantWords, levelWord, usesLeft, type KnownTrader, type Offer } from '../trade/offers.ts';
import { checkOp, combineOp, repairCostOf, TOO_EXPENSIVE, type AnvilOp, type AnvilPiece, type Ench } from './anvil.ts';

export const ENCHANTED_BOOK = 'enchanted_book';
export const PLAIN_BOOK = 'book';
export const EMERALD = 'emerald';
export const ELYTRA_NAME = 'elytra';
/** Bedrock's enchantment id of Infinity: Mending cannot sit with it on a bow. */
export const ENCH_INFINITY = 22;
/** Enchantments Mending cannot sit with on one item (the game refuses the combination). */
export const NOT_WITH_MENDING: Readonly<Record<number, string>> = { [ENCH_INFINITY]: 'Infinity' };
/** The anvil blocks from new to nearly broken (the anvil's wear in the end line). */
export const ANVIL_STAGES = ['anvil', 'chipped_anvil', 'damaged_anvil'] as const;

export const word = (name: string): string => name.replace(/^minecraft:/, '').replace(/_/g, ' ');
const plural = (n: number, w: string): string => `${n} ${w}${n === 1 ? '' : 's'}`;
const emeralds = (n: number): string => plural(n, 'emerald');

export type GearWhere = PieceWhere | 'box' | 'home';

/** One piece of gear (an item that wears out), wherever the bot keeps it. */
export interface Gear {
  name: string;
  where: GearWhere;
  /** worn: the armour slot (0 head .. 3 feet); held / carried: the inventory slot; box: the box's inventory slot. */
  slot?: number;
  /** box: the slot inside the box. */
  inBox?: number;
  /** home: how many of the name the chests hold. */
  count?: number;
  /** Mending on it (home: how many of `count` have it; undefined: not known). */
  mending: boolean;
  homeMending?: number;
  enchants: Ench[];
  repairCost: number;
  left?: number;
  max?: number;
}

/** A Mending book the bot has. */
export interface BookAt {
  where: 'carried' | 'box' | 'home';
  slot?: number;
  inBox?: number;
  enchants: Ench[];
  repairCost: number;
  /** home: how many. */
  count?: number;
}

export interface MendingInventory extends GearInventory {
  rawItem?(window: number, slot: number): unknown;
}

const NBT_ITEMS = (raw: unknown): unknown[] => {
  const list = (raw as { extra?: { nbt?: { nbt?: { value?: { Items?: { value?: { value?: unknown } } } } } } } | undefined)?.extra?.nbt?.nbt?.value?.Items?.value?.value;
  return Array.isArray(list) ? list : [];
};

interface BoxEntry {
  Name?: { value?: unknown };
  Slot?: { value?: unknown };
  tag?: { value?: { Damage?: { value?: unknown }; RepairCost?: { value?: unknown }; ench?: unknown } };
}

/** What a shulker box item holds that matters here: the gear and the enchanted books, with their slot inside. */
export function boxItems(raw: unknown): { name: string; inBox: number; enchants: Ench[]; repairCost: number; damage: number }[] {
  const out: { name: string; inBox: number; enchants: Ench[]; repairCost: number; damage: number }[] = [];
  (NBT_ITEMS(raw) as BoxEntry[]).forEach((e, i) => {
    const name = typeof e.Name?.value === 'string' ? e.Name.value.replace(/^minecraft:/, '') : '';
    if (!name || (name !== ENCHANTED_BOOK && maxDurability(name) === undefined)) return;
    const tag = e.tag?.value;
    const dmg = tag?.Damage?.value;
    const rc = tag?.RepairCost?.value;
    const slot = e.Slot?.value;
    out.push({ name, inBox: typeof slot === 'number' ? slot : i, enchants: (tagEnchants(tag) ?? []).map((x) => ({ id: x.id, lvl: x.lvl })), repairCost: typeof rc === 'number' && rc > 0 ? rc : 0, damage: typeof dmg === 'number' ? dmg : 0 });
  });
  return out;
}

/** A chest record as `!mending` reads it (world/cache/chests.ts ChestRecord). */
export interface HomeChest {
  contents: Readonly<Record<string, number>>;
  /** Items with Mending by name when read (enchanted_book: the Mending books); absent: read before it was kept. */
  mending?: Readonly<Record<string, number>>;
}

const enchOf = (it: ItemStack | null | undefined): Ench[] => (it?.enchants ?? []).map((e) => ({ id: e.id, lvl: e.lvl }));

/** Every piece of gear (see the file comment). `boxes`: the carried boxes' slots it may read. */
export function gearOf(inv: MendingInventory, o: { toolWearLimit: number; mendAt: number; boxes: readonly number[]; home: readonly HomeChest[] }): Gear[] {
  const out: Gear[] = [];
  for (const p of gearPieces(inv, o.toolWearLimit, o.mendAt)) {
    const it = p.where === 'worn' ? inv.window(120)?.slots[p.slot] : p.where === 'offhand' ? inv.window(119)?.slots[0] : inv.slots[p.slot];
    const raw = p.where === 'worn' ? inv.rawItem?.(120, p.slot) : p.where === 'offhand' ? inv.rawItem?.(119, 0) : inv.rawItem?.(0, p.slot);
    out.push({ name: p.name.replace(/^minecraft:/, ''), where: p.where, slot: p.slot, mending: p.mending, enchants: enchOf(it), repairCost: it?.repairCost ?? repairCostOf(raw), left: p.left, max: p.max });
  }
  for (const b of o.boxes) {
    for (const e of boxItems(inv.rawItem?.(0, b))) {
      if (e.name === ENCHANTED_BOOK) continue;
      const max = maxDurability(e.name) ?? 0;
      out.push({ name: e.name, where: 'box', slot: b, inBox: e.inBox, mending: e.enchants.some((x) => x.id === ENCH_MENDING), enchants: e.enchants, repairCost: e.repairCost, left: Math.max(0, max - e.damage), max });
    }
  }
  const home = new Map<string, { count: number; mending: number; known: boolean }>();
  for (const c of o.home) {
    for (const [k, n] of Object.entries(c.contents)) {
      const name = k.replace(/^minecraft:/, '');
      if (n <= 0 || maxDurability(name) === undefined) continue;
      const h = home.get(name) ?? { count: 0, mending: 0, known: true };
      h.count += n;
      if (c.mending) h.mending += c.mending[k] ?? c.mending[name] ?? 0;
      else h.known = false;
      home.set(name, h);
    }
  }
  for (const [name, h] of [...home].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push({ name, where: 'home', count: h.count, mending: h.known && h.mending >= h.count, ...(h.known ? { homeMending: h.mending } : {}), enchants: [], repairCost: 0 });
  }
  return out;
}

const hasM = (e: readonly Ench[]): boolean => e.some((x) => x.id === ENCH_MENDING);

/** The Mending books the bot has: carried (slots 0..35), in the carried boxes it may use, at home (by the records). */
export function booksOf(inv: MendingInventory, boxes: readonly number[], home: readonly HomeChest[]): BookAt[] {
  const out: BookAt[] = [];
  inv.slots.slice(0, 36).forEach((it, i) => {
    if (!it || it.count <= 0 || it.name.replace(/^minecraft:/, '') !== ENCHANTED_BOOK || !hasM(enchOf(it))) return;
    out.push({ where: 'carried', slot: i, enchants: enchOf(it), repairCost: it.repairCost ?? repairCostOf(inv.rawItem?.(0, i)) });
  });
  for (const b of boxes) for (const e of boxItems(inv.rawItem?.(0, b))) if (e.name === ENCHANTED_BOOK && hasM(e.enchants)) out.push({ where: 'box', slot: b, inBox: e.inBox, enchants: e.enchants, repairCost: e.repairCost });
  const n = home.reduce((a, c) => a + (c.mending?.[ENCHANTED_BOOK] ?? c.mending?.[`minecraft:${ENCHANTED_BOOK}`] ?? 0), 0);
  if (n > 0) out.push({ where: 'home', count: n, enchants: [{ id: ENCH_MENDING, lvl: 1 }], repairCost: 0 });
  return out;
}

/** The enchantments of a book besides Mending. */
export const others = (b: Pick<BookAt, 'enchants'>): Ench[] => b.enchants.filter((e) => e.id !== ENCH_MENDING);

const WHERE_RANK: Readonly<Record<BookAt['where'], number>> = { carried: 0, box: 1, home: 2 };

/**
 * The book to spend: Mending alone first (carried, then boxed, then at home; the lowest prior-work penalty), then, only
 * with `extra`, one with more on it (the fewest other enchantments). `withMore`: the best book with more on it, when no
 * book with Mending alone is there (the reply says what else is on it before it is spent).
 */
export function chooseBook(books: readonly BookAt[], extra = false): { book?: BookAt; withMore?: BookAt } {
  const rank = (a: BookAt, b: BookAt): number => others(a).length - others(b).length || WHERE_RANK[a.where] - WHERE_RANK[b.where] || a.repairCost - b.repairCost || (a.slot ?? 0) - (b.slot ?? 0);
  const pure = books.filter((b) => others(b).length === 0).sort(rank)[0];
  if (pure) return { book: pure };
  const more = books.filter((b) => others(b).length > 0).sort(rank)[0];
  if (!more) return {};
  return extra ? { book: more } : { withMore: more };
}

/** A Mending book on offer: the villager, the offer, how far, how old the reading is. */
export interface BookOffer {
  trader: KnownTrader & { readAt?: number };
  offer: Offer;
  emeralds: number;
  dist: number;
}

const emeraldsOf = (o: Offer): number => (o.buyA.name === EMERALD ? o.buyA.count : 0) + (o.buyB?.name === EMERALD ? o.buyB.count : 0);

/** The Mending books the librarians in the trade book sell now (open, uses left), cheapest first, then the nearest. */
export function bookOffers(traders: readonly (KnownTrader & { readAt?: number })[], from: Vec3 | undefined): BookOffer[] {
  const out: BookOffer[] = [];
  for (const t of traders) {
    for (const o of t.offers) {
      if (o.tier > t.level || usesLeft(o) <= 0 || o.sell.name !== ENCHANTED_BOOK || !hasM(o.sell.enchants ?? []) || emeraldsOf(o) === 0) continue;
      out.push({ trader: t, offer: o, emeralds: emeraldsOf(o), dist: from ? Math.hypot(t.pos.x - from.x, t.pos.y - from.y, t.pos.z - from.z) : 0 });
    }
  }
  return out.sort((a, b) => a.emeralds - b.emeralds || a.dist - b.dist);
}

/** The book an offer sells, as the anvil sees it (a librarian's book is new: no prior-work penalty). */
export const offeredBook = (o: Offer): BookAt => ({ where: 'carried', enchants: (o.sell.enchants ?? []).map((e) => ({ id: e.id, lvl: e.lvl })), repairCost: 0 });

/** `24 emeralds + 1 book -> Mending (a librarian (apprentice), 12 blocks away, read 3 min ago)`. */
export function offerText(b: BookOffer, now: number): string {
  const extra = (b.offer.sell.enchants ?? []).filter((e) => e.id !== ENCH_MENDING);
  const price = [b.offer.buyA, b.offer.buyB].filter((x): x is NonNullable<typeof x> => !!x).map((x) => itemsText(x.count, x.name)).join(' + ');
  const age = b.trader.readAt !== undefined ? `, read ${ageWords(now - b.trader.readAt)}` : '';
  return `${price} (${b.trader.profession} (${levelWord(b.trader.level)}), ${Math.round(b.dist)} blocks away${age}${extra.length ? `; the book also has ${extra.map(enchantWords).join(', ')}` : ''})`;
}

// ---- the item ----------------------------------------------------------------------------------------------------

/** Why an item cannot take Mending (undefined: it can). */
export function itemRefusal(g: Pick<Gear, 'name' | 'enchants' | 'mending'>): string | undefined {
  const w = word(g.name);
  if (maxDurability(g.name) === undefined) return `a ${w} cannot take Mending: only things that wear out take it (tools, weapons, armour, an elytra, a shield, a bow)`;
  if (g.mending || hasM(g.enchants)) return `my ${w} has Mending already`;
  const clash = g.enchants.find((e) => NOT_WITH_MENDING[e.id] !== undefined);
  if (clash) return `my ${w} has ${NOT_WITH_MENDING[clash.id]}, and Mending cannot sit with ${NOT_WITH_MENDING[clash.id]} on one item`;
  return undefined;
}

const WHERE_PICK: Readonly<Record<GearWhere, number>> = { held: 0, carried: 0, offhand: 1, worn: 2, box: 3, home: 4 };

/**
 * The piece of `name` that gets the book: of those that can take it, at hand first (held or carried, the offhand, worn,
 * a carried box, the chests at home), then the most worn. When none can, the refusal of the first one found (`my iron
 * pickaxe has Mending already`); undefined `refusal` and `gear`: the bot has none.
 */
export function chooseTarget(gear: readonly Gear[], name: string): { gear?: Gear; refusal?: string } {
  const n = name.replace(/^minecraft:/, '');
  const mine = gear.filter((g) => g.name === n);
  const can = mine.filter((g) => (g.where === 'home' ? (g.homeMending === undefined || g.homeMending < (g.count ?? 0)) && !g.mending : !itemRefusal(g)));
  const best = can.sort((a, b) => WHERE_PICK[a.where] - WHERE_PICK[b.where] || (a.left ?? 0) / Math.max(1, a.max ?? 1) - (b.left ?? 0) / Math.max(1, b.max ?? 1) || (a.slot ?? 0) - (b.slot ?? 0))[0];
  if (best) return { gear: best };
  const first = mine.find((g) => g.where !== 'home') ?? mine[0];
  if (!first) return {};
  return { refusal: first.where === 'home' ? `every ${word(n)} in the chests at home has Mending already` : itemRefusal(first)! };
}

/** `!mending all`: the bot's own gear at hand (held, carried, the offhand, worn) that can take Mending, the cheapest first. */
export function allTargets(gear: readonly Gear[]): Gear[] {
  return gear.filter((g) => ['held', 'carried', 'offhand', 'worn'].includes(g.where) && !itemRefusal(g)).sort((a, b) => a.repairCost - b.repairCost || WHERE_PICK[a.where] - WHERE_PICK[b.where] || (a.slot ?? 0) - (b.slot ?? 0));
}

// ---- the cost ----------------------------------------------------------------------------------------------------

/** The anvil's view of a target and a book. */
export function anvilPieces(g: Pick<Gear, 'name' | 'enchants' | 'repairCost' | 'left' | 'max'>, b: Pick<BookAt, 'enchants' | 'repairCost'>): { target: AnvilPiece; book: AnvilPiece } {
  const max = g.max ?? maxDurability(g.name) ?? 1;
  return {
    target: { name: g.name, left: g.left ?? max, max, repairCost: g.repairCost, enchants: g.enchants.map((e) => ({ ...e })) },
    book: { name: ENCHANTED_BOOK, left: 0, max, repairCost: b.repairCost, enchants: b.enchants.map((e) => ({ ...e })), book: true },
  };
}

export type CostCheck = { ok: true; op: AnvilOp } | { ok: false; kind: 'expensive' | 'levels' | 'unknown_levels' | 'nothing'; why: string; op: AnvilOp };

/** The book on the target at the anvil: its cost, and whether the anvil and the levels allow it (said before anything moves). */
export function costCheck(g: Pick<Gear, 'name' | 'enchants' | 'repairCost' | 'left' | 'max'>, b: Pick<BookAt, 'enchants' | 'repairCost'>, levels: number | undefined): CostCheck {
  const p = anvilPieces(g, b);
  const op = combineOp(p.target, p.book);
  const r = checkOp(op, levels, { last: true });
  if (!r) return { ok: true, op };
  const w = word(g.name);
  const pen = g.repairCost + b.repairCost;
  switch (r.kind) {
    case 'expensive':
      return { ok: false, kind: 'expensive', op, why: `it would cost ${op.cost} levels at the anvil, and the anvil refuses ${TOO_EXPENSIVE} or more ("too expensive"): the ${w} has been worked on an anvil too often (prior-work penalty ${pen})` };
    case 'levels':
      return { ok: false, kind: 'levels', op, why: `it costs ${op.cost} levels at the anvil and I have ${levels ?? 0}: give me levels, or let me gain some (smelting, ores, fights)` };
    case 'unknown_levels':
      return { ok: false, kind: 'unknown_levels', op, why: 'my experience level is not known yet: try again in a moment' };
    default:
      return { ok: false, kind: 'nothing', op, why: r.why };
  }
}

// ---- emeralds ----------------------------------------------------------------------------------------------------

/** What the bot has of an item: carried, in its carried boxes, in the chests at home. */
export interface Have {
  loose: number;
  boxes: number;
  home: number;
}
const total = (h: Have): number => h.loose + h.boxes + h.home;

/** A sale that would bring emeralds: an item the bot has, a villager in the trade book that buys it. */
export interface SaleHint {
  item: string;
  /** Items sold (whole trades within the uses left). */
  n: number;
  emeralds: number;
  who: string;
}

/** The best sales for emeralds from the trade book, for the items the bot has (`have(item)`: the total it has). */
export function saleHints(traders: readonly KnownTrader[], have: (item: string) => number, max = 2): SaleHint[] {
  const best = new Map<string, SaleHint>();
  for (const t of traders) {
    for (const o of t.offers) {
      if (o.tier > t.level || o.buyB || o.sell.name !== EMERALD || o.buyA.name === EMERALD || usesLeft(o) <= 0) continue;
      const k = Math.min(Math.floor(have(o.buyA.name) / Math.max(1, o.buyA.count)), usesLeft(o));
      if (k <= 0) continue;
      const h: SaleHint = { item: o.buyA.name, n: k * o.buyA.count, emeralds: k * o.sell.count, who: `${t.profession} (${levelWord(t.level)})` };
      const cur = best.get(h.item);
      if (!cur || h.emeralds > cur.emeralds) best.set(h.item, h);
    }
  }
  return [...best.values()].sort((a, b) => b.emeralds - a.emeralds || a.item.localeCompare(b.item)).slice(0, max);
}

const haveWords = (h: Have): string => {
  const parts = [h.loose ? `${h.loose} carried` : '', h.boxes ? `${h.boxes} in my boxes` : '', h.home ? `${h.home} at home` : ''].filter(Boolean);
  return parts.length ? ` (${parts.join(', ')})` : '';
};

/**
 * The price of a book on offer against what the bot has: undefined when it can pay, else the line that says what is
 * missing and what could be sold for the emeralds (`the Mending book costs 24 emeralds and a book; I have 10 emeralds
 * (4 carried, 6 in my boxes): 14 missing; I could sell 40 wheat to a farmer (novice) for 2 emeralds (!trade sell wheat 40)`).
 */
export function missingLine(o: Offer, have: { emerald: Have; book: Have }, hints: readonly SaleHint[]): string | undefined {
  const needE = emeraldsOf(o);
  const needB = [o.buyA, o.buyB].filter((x) => x?.name === PLAIN_BOOK).reduce((a, x) => a + (x?.count ?? 0), 0);
  const shortE = Math.max(0, needE - total(have.emerald));
  const shortB = Math.max(0, needB - total(have.book));
  if (shortE === 0 && shortB === 0) return undefined;
  const price = `${emeralds(needE)}${needB ? ` and ${needB === 1 ? 'a book' : plural(needB, 'book')}` : ''}`;
  const parts = [`the Mending book costs ${price}`];
  if (shortE > 0) {
    parts.push(`I have ${emeralds(total(have.emerald))}${haveWords(have.emerald)}: ${shortE} missing`);
    if (hints.length) parts.push(`I could sell ${hints.map((h) => `${itemsText(h.n, h.item)} to a ${h.who} for ${emeralds(h.emeralds)} (!trade sell ${h.item} ${h.n})`).join(', or ')}`);
    else parts.push('nothing I have is bought for emeralds by a villager I know (!trades lists what they buy)');
  }
  if (shortB > 0) parts.push(`and I have no book: bring one, or !craft book (paper and leather)`);
  return parts.join('; ');
}

// ---- the lines ---------------------------------------------------------------------------------------------------

/** The anvil's wear in words, from its block before and after (undefined after: it broke). */
export function anvilWear(before: string | undefined, after: string | undefined): string {
  const stage = (n: string | undefined): number => (n ? ANVIL_STAGES.indexOf(n.replace(/^minecraft:/, '') as (typeof ANVIL_STAGES)[number]) : -1);
  const say = ['intact', 'chipped', 'damaged'];
  const b = stage(before);
  const a = stage(after);
  if (a < 0) return 'the anvil broke';
  if (a === b || b < 0) return `the anvil is ${say[a]}${a === 0 ? '' : ' (it wears with use and breaks in the end)'}`;
  return `the anvil is ${say[a]} now (it was ${say[b]})`;
}

export interface MendingDone {
  name: string;
  /** Levels the server took, or the planned cost when not read. */
  levels: number;
  levelsBefore?: number | undefined;
  levelsAfter?: number | undefined;
  /** Emeralds paid for the book (0: a book the bot had). */
  emeralds: number;
  /** Where the book came from: `a librarian (novice)`, `my inventory`, `a carried box`, `the chests at home`. */
  bookFrom: string;
  /** The book's other enchantments that went on too. */
  extra?: Ench[];
  wear: string;
}

/** The end line of one item: `mending: the iron pickaxe has Mending now, for 2 levels (30 -> 28) and 24 emeralds ...`. */
export function doneLine(d: MendingDone): string {
  const lv = d.levelsBefore !== undefined && d.levelsAfter !== undefined ? ` (level ${d.levelsBefore} -> ${d.levelsAfter})` : '';
  const paid = d.emeralds > 0 ? ` and ${emeralds(d.emeralds)} (the book from ${d.bookFrom})` : ` and no emeralds (a book from ${d.bookFrom})`;
  const extra = d.extra?.length ? `; the book's ${d.extra.map(enchantWords).join(', ')} went on too` : '';
  return `mending: the ${word(d.name)} has Mending now, for ${plural(d.levels, 'level')}${lv}${paid}${extra}; ${d.wear}`;
}

/** The refusal of a book with more on it than Mending (said before it is spent). */
export function withMoreLine(target: string, b: BookAt, again: string): string {
  const where = b.where === 'carried' ? 'I carry' : b.where === 'box' ? 'in my boxes' : 'at home';
  return `the only Mending book ${where} also has ${others(b).map(enchantWords).join(', ')}, which would go on the ${word(target)} too: ${again} extra spends it, or bring a book with Mending alone`;
}

/** What renews an elytra that has Mending already (a book adds nothing): the anvil's ways when the levels allow, else experience. */
export function elytraRenewLine(o: { levels: number | undefined; membranes?: { units: number; cost: number } | undefined; combine?: { cost: number } | undefined; left?: number | undefined; max?: number | undefined }): string {
  const wear = o.left !== undefined && o.max !== undefined ? ` (${o.left}/${o.max})` : '';
  const ways: string[] = [];
  if (o.membranes) ways.push(`!repair elytra renews it with ${plural(o.membranes.units, 'phantom membrane')} for ${plural(o.membranes.cost, 'level')}`);
  if (o.combine) ways.push(`!repair elytra combine joins it with my second elytra for ${plural(o.combine.cost, 'level')}`);
  const xp = 'it mends itself from experience while worn or held: wear it while smelting or near an experience farm (!mend elytra does that)';
  if ((o.levels ?? 0) > 0 && ways.length) return `my elytra${wear} has Mending already, so a book adds nothing; ${ways.join(', or ')}; or ${xp}`;
  if ((o.levels ?? 0) <= 0) return `my elytra${wear} has Mending already, so a book adds nothing, and I have no levels to spend at an anvil: ${xp}`;
  return `my elytra${wear} has Mending already, so a book adds nothing, and I have no phantom membranes or second elytra for the anvil: ${xp}`;
}

/** `!mending status`'s gear part: what has Mending and what has not, by place. */
export function gearParts(gear: readonly Gear[]): string[] {
  const at = (g: Gear): string => (g.where === 'worn' ? ' (worn)' : g.where === 'offhand' ? ' (offhand)' : '');
  const hand = gear.filter((g) => !['box', 'home'].includes(g.where));
  const boxed = gear.filter((g) => g.where === 'box');
  const home = gear.filter((g) => g.where === 'home');
  const parts: string[] = [];
  // the same item in the same place counted once (`5 netherite pickaxes`), told apart by wear when it differs
  const grouped = (gs: readonly Gear[], tail: (g: Gear) => string): string[] => {
    const groups = new Map<string, Gear[]>();
    for (const g of gs) {
      const k = `${g.name}|${at(g)}|${tail(g)}`;
      groups.set(k, [...(groups.get(k) ?? []), g]);
    }
    return [...groups.values()].map((list) => {
      const g = list[0]!;
      const lefts = list.map((x) => x.left).filter((x): x is number => x !== undefined).sort((a, b) => b - a);
      const wear = list.length > 1 && lefts.length === list.length && new Set(lefts).size > 1 ? ` (${lefts.slice(0, -1).join(', ')} and ${lefts.at(-1)!} uses left)` : '';
      return `${list.length === 1 ? word(g.name) : itemsText(list.length, word(g.name))}${at(g)}${wear}${tail(g)}`;
    });
  };
  const list = (gs: readonly Gear[]): { yes: string[]; no: string[] } => ({
    yes: grouped(gs.filter((g) => g.mending), () => ''),
    no: grouped(gs.filter((g) => !g.mending), (g) => (g.enchants.some((e) => e.id === ENCH_INFINITY) ? ' (Infinity: cannot take it)' : '')),
  });
  const say = (head: string, l: { yes: string[]; no: string[] }): string => `${head}: ${[l.yes.length ? `Mending on ${l.yes.join(', ')}` : '', l.no.length ? `no Mending on ${l.no.join(', ')}` : ''].filter(Boolean).join('; ')}`;
  parts.push(hand.length ? say('carried and worn', list(hand)) : 'carried and worn: nothing that wears out');
  if (boxed.length) parts.push(say('in my boxes', list(boxed)));
  if (home.length) {
    // a chest counted but its items' enchantments not read: say what is not known, not that the items are unknown
    const h = home.map((g) => (g.homeMending === undefined ? `${itemsText(g.count ?? 0, word(g.name))} (Mending not checked yet: !chests scan checks)` : `${itemsText(g.count ?? 0, word(g.name))} (${g.homeMending} with Mending)`));
    parts.push(`at home: ${h.join(', ')}`);
  }
  return parts;
}

/** `!mending status`'s books part: the books the bot has, then those on offer, cheapest first. */
export function bookParts(books: readonly BookAt[], offers: readonly BookOffer[], now: number, max = 3): string[] {
  const carried = books.filter((b) => b.where === 'carried').length;
  const boxed = books.filter((b) => b.where === 'box').length;
  const home = books.filter((b) => b.where === 'home').reduce((a, b) => a + (b.count ?? 0), 0);
  const have = [carried ? `${carried} carried` : '', boxed ? `${boxed} in my boxes` : '', home ? `${home} at home` : ''].filter(Boolean);
  const parts = [`Mending books: ${have.length ? have.join(', ') : 'none'}`];
  if (offers.length) parts.push(`on offer, cheapest first: ${offers.slice(0, max).map((o) => offerText(o, now)).join('; ')}${offers.length > max ? `; and ${offers.length - max} more` : ''}`);
  else parts.push('no librarian I know sells one (!trades near reads the villagers near me)');
  return parts;
}
