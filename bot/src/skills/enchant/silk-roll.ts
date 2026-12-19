// Track ST1 (docs/home.md "The Silk Touch pickaxe", docs/dev/enchanting-brewing.md "Rolling for Silk Touch", decision 0163
// addendum): Silk Touch out of an enchanting table by reading its offers. The table offers what its seed gives for the
// item on it, and the seed changes only when an enchant is taken (measured on BDS: the same item read twice got the same
// three offers), so a look is free and a roll costs the cheapest offer.
//
// One round:
//   1. the pickaxe: a plain diamond pickaxe from home on the table (never the one the bot digs with); an offer with Silk
//      Touch that the levels pay is taken (a Silk Touch pickaxe straight from the table), else it comes back;
//   2. the book: an offer with Silk Touch that the levels pay is taken (the book goes to the anvil next, so the levels it
//      asks there stay: `anvilLevels`); else the cheapest offer the levels pay (1 level, 1 lapis): the book is enchanted
//      with something else, the table's seed changes, and the next round reads new offers.
// An offer with Silk Touch the levels do not pay yet is never rolled away: it stays offered until the next enchant, so
// the rounds end there and say what it needs. The rolls stop at the cap (`silkRollLevels`), with no book or lapis left,
// or with too few levels for the cheapest offer. The books made on the way are the caller's to put away (`stow`).
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemStack } from '../../world/types.ts';
import { plural } from '../../chat/style.ts';
import type { EnchantOutcome } from './enchanter.ts';
import { canPay, chooseOffer, enchantText, lapisCarried, offerText, type Choice, type EnchantAsk, type Offer } from './table.ts';

export const SILK_TOUCH = 16;
/** Free inventory slots a roll needs (an enchanted book does not stack): fewer, and the books made are put away first. */
export const ROLL_FREE = 2;

const bare = (n: string): string => n.replace(/^minecraft:/, '');

/** An offer with Silk Touch. */
export const silkIn = (o: Pick<Offer, 'enchants'>): boolean => o.enchants.some((e) => e.id === SILK_TOUCH);
/** An item with Silk Touch. */
export const hasSilk = (s: Pick<ItemStack, 'enchants'> | null | undefined): boolean => !!s && (s.enchants ?? []).some((e) => e.id === SILK_TOUCH);

/** The offer with Silk Touch the levels pay leaving `keep` levels (the fewest levels taken first), else none. */
export function silkChoice(offers: readonly Offer[], levels: number, lapis: number, keep = 0): Choice {
  const silk = offers.filter(silkIn);
  const pay = silk.filter((o) => canPay(o, levels, lapis) && levels - o.take >= keep).sort((a, b) => a.take - b.take);
  if (pay[0]) return { ok: true, offer: pay[0], why: `the offer with Silk Touch (${offerText(pay[0])})` };
  if (silk.length && keep > 0) {
    const c = [...silk].sort((a, b) => a.cost - b.cost)[0]!;
    if (canPay(c, levels, lapis)) return { ok: false, why: `the offer with Silk Touch takes ${plural(c.take, 'level')} and the anvil ${keep} after it, and I have level ${levels}` };
  }
  return chooseOffer(offers, { kind: 'enchant', id: SILK_TOUCH }, levels, lapis);
}

/**
 * The book's round: the offer with Silk Touch the levels pay (leaving `keep`); an offer with Silk Touch they do not pay:
 * none (it stays); else the cheapest the levels pay leaving `keep` + 1 (a Silk Touch offer at the next round's cheapest
 * is still paid), while `left` levels of the cap pay its take.
 */
export function rollChoice(offers: readonly Offer[], levels: number, lapis: number, left: number, keep = 0): Choice {
  if (offers.some(silkIn)) return silkChoice(offers, levels, lapis, keep);
  const c = chooseOffer(offers, { kind: 'cheap' }, levels, lapis);
  if (!c.ok) return c;
  if (c.offer.take > left) return { ok: false, why: `the next roll takes ${plural(c.offer.take, 'level')} and the cap leaves ${left}` };
  if (keep > 0 && levels - c.offer.take < keep + 1) return { ok: false, why: `a roll would leave level ${levels - c.offer.take}, under the ${keep + 1} a Silk Touch book and the anvil need` };
  return c;
}

/** A plain book carried (0..35), the last slot first (the hotbar keeps the tools), or -1. */
export function bookSlot(slots: readonly (ItemStack | null)[]): number {
  for (let i = Math.min(35, slots.length - 1); i >= 0; i--) if (slots[i] && bare(slots[i]!.name) === 'book' && slots[i]!.count > 0) return i;
  return -1;
}

export interface RollDeps {
  slots(): readonly (ItemStack | null)[];
  level(): number | undefined;
  /** The pickaxe the job may look with (a plain diamond pickaxe it took from home), or -1. */
  pick(): number;
  /** One enchant at the table of the item in `slot` (skills/enchant/enchanter.ts Enchanter.enchant). */
  enchant(slot: number, ask: EnchantAsk): Promise<EnchantOutcome>;
  /** The books made so far put away (a chest at home), then back at the table: undefined, or why not. */
  stow?(cancelled: () => boolean): Promise<string | undefined>;
  /** Levels the rolls spend at most (`silkRollLevels`). */
  cap: number;
  /** Levels a Silk Touch book still needs after its take (the anvil's); default 0. */
  anvilLevels?: number;
  log?: Logger;
}

export type RollEnd = 'silk' | 'cap' | 'levels' | 'books' | 'lapis' | 'room' | 'kept' | 'table' | 'stopped';

export interface RollReport {
  ok: boolean;
  /** What got Silk Touch. */
  got?: 'pickaxe' | 'book';
  /** Its player slot. */
  slot?: number;
  /** Books enchanted without Silk Touch (the rolls). */
  rolls: number;
  /** Times the pickaxe's offers were read. */
  looks: number;
  /** Levels spent in all (the rolls and the take). */
  levels: number;
  /** Lapis spent. */
  lapis: number;
  /** The enchantments of the books made by the rolls (`Efficiency IV`), one entry a book. */
  made: string[];
  end: RollEnd;
  /** The end in a few words (`the cap of 30 levels`, `no book left`). */
  why: string;
  /** A Silk Touch offer the levels do not pay yet: its level and the item. */
  kept?: { cost: number; on: string };
}

const freeSlots = (slots: readonly (ItemStack | null)[]): number => slots.slice(0, 36).filter((s) => !s || s.count <= 0).length;
const offersText = (os: readonly Offer[]): string => os.map((o) => `${o.cost}: ${offerText(o)}`).join('; ');
const cheapest = (os: readonly Offer[]): Offer | undefined => [...os].sort((a, b) => a.cost - b.cost)[0];
const enchText = (it: ItemStack | null | undefined): string => (it?.enchants ?? []).map((e) => enchantText({ id: e.id, lvl: e.lvl ?? 1 })).join(', ');

/** The rounds (see the file comment) until Silk Touch, the cap, or nothing left to roll with. */
export async function rollForSilk(d: RollDeps, cancelled: () => boolean): Promise<RollReport> {
  const log = d.log ?? silentLogger;
  const keep = d.anvilLevels ?? 0;
  const r: RollReport = { ok: false, rolls: 0, looks: 0, levels: 0, lapis: 0, made: [], end: 'stopped', why: 'stopped' };
  const end = (e: RollEnd, why: string, extra: Partial<RollReport> = {}): RollReport => Object.assign(r, { end: e, why }, extra);
  const spend = (o: EnchantOutcome): void => {
    const paid = o.levelsBefore !== undefined && o.levelsAfter !== undefined ? o.levelsBefore - o.levelsAfter : (o.chosen?.take ?? 0);
    r.levels += Math.max(0, paid);
    r.lapis += o.lapisUsed ?? o.chosen?.take ?? 0;
  };
  const silkOf = (os: readonly Offer[]): Offer | undefined => os.filter(silkIn).sort((a, b) => a.cost - b.cost)[0];
  const kept = (o: Offer, on: string): RollReport => end('kept', `the table offers Silk Touch on ${on} for level ${o.cost}`, { kept: { cost: o.cost, on } });
  let lookPick = true;
  for (let round = 1; ; round++) {
    if (cancelled()) return end('stopped', 'stopped');
    // room for the book a roll makes (with the cap spent, a last look needs room for a Silk Touch book only)
    const room = d.cap - r.levels >= 1 ? ROLL_FREE : 1;
    if (freeSlots(d.slots()) < room) {
      const w = d.stow ? await d.stow(cancelled) : 'no chest to put them in';
      if (cancelled()) return end('stopped', 'stopped');
      if (w !== undefined || freeSlots(d.slots()) < room) return end('room', `no room for more books (${w ?? 'none put away'})`);
    }
    // 1. the pickaxe's offers (it comes back unless one has Silk Touch the levels pay)
    let pickSilk: Offer | undefined;
    const pick = lookPick ? d.pick() : -1;
    if (pick >= 0) {
      const o = await d.enchant(pick, { kind: 'by', choose: (os, lv, lp) => silkChoice(os, lv, lp) });
      if (cancelled() && !o.ok) return end('stopped', 'stopped');
      r.looks++;
      log.info(`silk: round ${round}: the pickaxe's offers ${offersText(o.offers) || 'none'}${o.ok ? ` -> took ${o.chosen?.cost}` : ''}`);
      if (o.ok) {
        spend(o);
        if (hasSilk(o.item)) return end('silk', 'Silk Touch', { ok: true, got: 'pickaxe', slot: o.slot });
        return end('table', `the pickaxe got ${enchText(o.item) || 'something else'}`);
      }
      pickSilk = silkOf(o.offers);
      if (o.reason === 'no_offers') lookPick = false; // nothing to read on it: no more looks this run
      else if (o.reason !== 'no_choice') return end('table', o.why ?? `the table: ${o.reason ?? 'failed'}`);
    }
    // 2. the book: Silk Touch taken, else a roll (none while the pickaxe's Silk Touch offer waits for levels)
    const book = bookSlot(d.slots());
    if (book < 0) return pickSilk ? kept(pickSilk, 'the diamond pickaxe') : end('books', 'no book left');
    if (lapisCarried(d.slots()) < 1) return pickSilk ? kept(pickSilk, 'the diamond pickaxe') : end('lapis', 'no lapis left');
    const left = d.cap - r.levels;
    let capped = false;
    const choose = (os: readonly Offer[], lv: number, lp: number): Choice => {
      if (pickSilk) return silkChoice(os, lv, lp, keep);
      const c = rollChoice(os, lv, lp, left, keep);
      if (!c.ok && !os.some(silkIn)) {
        const ch = cheapest(os);
        capped = !!ch && ch.take > left && canPay(ch, lv, lp);
      }
      return c;
    };
    const o = await d.enchant(book, { kind: 'by', choose });
    if (cancelled() && !o.ok) return end('stopped', 'stopped');
    log.info(`silk: round ${round}: the book's offers ${offersText(o.offers) || 'none'}${o.ok ? ` -> took ${o.chosen?.cost} (${plural(o.chosen?.take ?? 0, 'level')})` : ` (${o.why ?? o.reason ?? 'none taken'})`}; level ${d.level() ?? '?'}`);
    if (o.ok) {
      spend(o);
      if (hasSilk(o.item)) return end('silk', 'Silk Touch', { ok: true, got: 'book', slot: o.slot });
      r.rolls++;
      r.made.push(enchText(o.item) || (o.chosen ? offerText(o.chosen) : 'an enchantment'));
      continue;
    }
    const silk = silkOf(o.offers);
    if (silk) return kept(silk, 'a book');
    if (pickSilk) return kept(pickSilk, 'the diamond pickaxe');
    if (o.reason === 'no_choice') return capped ? end('cap', `the cap of ${plural(d.cap, 'level')}`) : end('levels', o.why ?? 'too few levels for the cheapest offer');
    return end('table', o.why ?? `the table: ${o.reason ?? 'failed'}`);
  }
}
