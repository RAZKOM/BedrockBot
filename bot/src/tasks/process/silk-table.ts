// Track ST1 (docs/home.md "The Silk Touch pickaxe", docs/dev/enchanting-brewing.md "Rolling for Silk Touch", decisions
// 0163 and 0176 addenda): `!get silk_touch_pickaxe` with no Silk Touch book at home makes one at an enchanting table.
//
//   the table   the one by home: the bot's own (the `enchanting` waypoint it set), else one standing within TABLE_NEAR of
//               home (the owner's: used as it stands, nothing built); with none, the enchanting corner
//               (skills/enchant/corner.ts: the table and 15 bookshelves on natural ground by home, apart from the
//               owner's things, never on a way), its blocks the bot's own and kept standing
//   materials   the table: 4 obsidian, 2 diamonds and a book; a bookshelf: 6 planks and 3 books; books from paper and
//               leather, out of the chests at home (loose stacks, never a machine's chest or a kind a build keeps) and
//               crafted. What is missing is said before anything moves
//   the rolls   skills/enchant/silk-roll.ts: a plain diamond pickaxe's offers read each round (free), a book enchanted
//               with the cheapest offer when neither has Silk Touch; at most `silkRollLevels` levels (the cap)
//   levels      the bot's own: with fewer than the top offer asks (30 at 15 bookshelves) it says how many it has and
//               needs; the mend chore's Nether trips are where levels come from (never an experience farm)
//   the end     a Silk Touch pickaxe from the table is the job's end; a Silk Touch book goes onto a diamond pickaxe at the
//               anvil (tasks/process/silk.ts, the pickaxe it looked with); the books made on the way go into a chest at
//               home (the chest memory notes their enchantments: ChestRecord.books), the plain books, lapis and pickaxe
//               the job took go back
import { plural } from '../../chat/style.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { CORNER_SHELVES, type CornerPlan } from '../../skills/enchant/corner.ts';
import type { EnchantOutcome } from '../../skills/enchant/enchanter.ts';
import { rollForSilk, type RollReport } from '../../skills/enchant/silk-roll.ts';
import { BOOKSHELF, ENCHANTING_TABLE, type EnchantAsk } from '../../skills/enchant/table.ts';
import type { NearWalk } from '../../skills/nav/nearway.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { SILK_BOOK_LEVELS, type SilkReport } from './silk.ts';

/** The level the top offer asks at a table of 15 bookshelves (2 x the power; measured on BDS: 30 in every run). */
export const SILK_TABLE_LEVELS = 30;
/** Books the corner takes: 3 a bookshelf, 1 the table. */
export const CORNER_BOOKS = 3 * CORNER_SHELVES + 1;
/** Lapis the rolls take besides one a roll: the Silk Touch offer's take, up to 3. */
const LAPIS_TAKE = 3;

const HEAD = 'get silk_touch_pickaxe: ';
const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
const bare = (n: string): string => n.replace(/^minecraft:/, '');

/**
 * The level the top offer of a table of power `p` asks at most: 30 at 15 bookshelves; under it (the owner's table with
 * fewer) the top offer's highest roll (8 + p / 2 + p).
 */
export function topLevel(power: number): number {
  const p = Math.max(0, Math.min(15, Math.floor(power)));
  return Math.min(SILK_TABLE_LEVELS, 8 + Math.floor(p / 2) + p);
}

/** The table the job uses. */
export type TableSite = { kind: 'standing'; at: Vec3; power: number; own: boolean } | { kind: 'corner'; plan: CornerPlan } | { kind: 'none'; why: string };

/** What the plan is read from (the wiring fills it from the world, the inventory and the chest memory at home). */
export interface TablePlanInput {
  level: number | undefined;
  cap: number;
  site: TableSite;
  /** Plain books carried and loose in the chests at home. */
  books: number;
  /** Lapis carried and loose at home. */
  lapis: number;
  /** For a corner: what its table and bookshelves lack after the chests at home (the craft chain's missing raw materials). */
  missing: readonly { item: string; n: number }[];
  /**
   * Track RF52 (Realm check 48: `I lack 1 diamond block, 90 sugar cane and 168 rabbit hide`): the same lack named at the
   * level the corner is planned at (`2 diamonds and 42 books`: chain.ts lackAt); said instead of `missing` when given.
   */
  lack?: readonly { item: string; n: number }[];
  /** Track RF52: bookshelves and an enchanting table carried or loose at home (the corner makes only the rest). */
  stored?: { shelves: number; table: number };
  /** Books left for the rolls once the corner is made (books crafted from paper and leather counted). */
  rollBooks: number;
}

export type TablePlan = { ok: true; line: string; shelves: number; table: boolean; rolls: number } | { ok: false; line: string };

const listText = (xs: readonly string[]): string => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/** Track RF52: words for a count of an item (`2 diamonds`, `42 books`, `4 obsidian`, `48 planks`, `1 lapis lazuli`). */
export function itemWords(n: number, item: string): string {
  const w = item.replace(/^minecraft:/, '').replace(/_/g, ' ');
  if (n === 1 || /(s|obsidian|lazuli|glass|wood|cane|leather)$/.test(w)) return `${n} ${w}`;
  return `${n} ${w.endsWith('shelf') ? `${w.slice(0, -5)}shelves` : `${w}s`}`;
}

/**
 * Track RF52 (Realm check 48): what the plan reads of the stock, carried and loose at home (`have`): plain books, lapis
 * lazuli with each lapis block as 9 (`no lapis lazuli` with 2 blocks at home), the bookshelves and enchanting tables
 * stored (6 bookshelves at home were not counted: the corner asked for 46 books where 28 do).
 */
export function tableStock(have: (name: string) => number): { books: number; lapis: number; stored: { shelves: number; table: number } } {
  return { books: have('book'), lapis: have('lapis_lazuli') + 9 * have('lapis_block'), stored: { shelves: have(BOOKSHELF), table: have(ENCHANTING_TABLE) } };
}

/**
 * Track RF52 (Realm check 48: after a failed corner 86 planks and a crafted crafting table stayed carried): what goes
 * back into the chests at home at the job's end: of every name the job took out of them or crafted (`touched`), what
 * is carried over the count it began with (`base`); an enchanted book never (the books made are stowed by themselves).
 */
export function leftoversOf(touched: Iterable<string>, base: ReadonlyMap<string, number>, carried: (name: string) => number): { name: string; n: number }[] {
  const out: { name: string; n: number }[] = [];
  for (const name of new Set(touched)) {
    if (name === 'enchanted_book') continue;
    const n = carried(name) - (base.get(name) ?? 0);
    if (n > 0) out.push({ name, n });
  }
  return out;
}

/**
 * Track RF52: what the corner's crafts take at the level it is planned at, after the bookshelves and the table stored
 * (carried or loose at home): 3 books and 6 planks a bookshelf, 1 book, 4 obsidian and 2 diamonds the table.
 */
export function cornerNeeds(shelves: number, stored: { shelves: number; table: number } = { shelves: 0, table: 0 }): { shelves: number; table: number; books: number; planks: number; obsidian: number; diamonds: number } {
  const make = Math.max(0, shelves - stored.shelves);
  const table = stored.table > 0 ? 0 : 1;
  return { shelves: make, table, books: 3 * make + table, planks: 6 * make, obsidian: 4 * table, diamonds: 2 * table };
}

/** The corner's words: `an enchanting table and 15 bookshelves`, `12 bookshelves` (3 standing). */
function cornerWords(plan: CornerPlan): string {
  const n = plan.shelves.length;
  return n === CORNER_SHELVES ? `an enchanting table and ${plural(n, 'bookshelf', 'bookshelves')}` : `an enchanting table and ${plural(n, 'bookshelf', 'bookshelves')} (${plan.have.length} of mine stand there)`;
}

/**
 * The plan line said before anything moves, or the refusal: `no Silk Touch book at home: I make an enchanting table and
 * 15 bookshelves (needs 46 books: have 94), then roll books for Silk Touch (up to 30 levels: I have 41)`.
 */
export function tablePlan(i: TablePlanInput): TablePlan {
  const pre = `${HEAD}no Silk Touch book at home`;
  const power = i.site.kind === 'standing' ? i.site.power : CORNER_SHELVES;
  const need = topLevel(power);
  if (i.level !== undefined && i.level < need) return { ok: false, line: `${pre}, and an enchanting table${i.site.kind === 'standing' && power < CORNER_SHELVES ? ` of power ${power}` : ''} offers its best for level ${need}: I have ${i.level} (the mend chore's Nether trips get levels)` };
  if (i.lapis < 1) return { ok: false, line: `${pre}, and no lapis lazuli carried or in the chests at home (each roll at the enchanting table takes 1)` };
  if (i.site.kind === 'none') return { ok: false, line: `${pre}, and ${i.site.why}` };
  if (i.cap < 1) return { ok: false, line: `${pre}; silkRollLevels is 0, so I roll no books (!set silkRollLevels 30)` };
  const levels = `up to ${plural(i.cap, 'level')}${i.level !== undefined ? `: I have ${i.level}` : ''}`;
  if (i.site.kind === 'standing') {
    if (i.rollBooks < 1) return { ok: false, line: `${pre}, and no book carried or in the chests at home to roll at the enchanting table at ${fmt(i.site.at)}` };
    return { ok: true, line: `${pre}: I roll books for Silk Touch at ${i.site.own ? 'my' : 'the'} enchanting table at ${fmt(i.site.at)} (${power === CORNER_SHELVES ? '15 bookshelves' : `power ${power}`}; ${levels})`, shelves: 0, table: false, rolls: Math.min(i.cap, i.rollBooks) };
  }
  const plan = i.site.plan;
  const corner = cornerNeeds(plan.shelves.length, i.stored);
  const books = corner.books;
  const needText = listText([books > 0 ? plural(books, 'book') : '', corner.obsidian ? `${corner.obsidian} obsidian` : '', corner.diamonds ? plural(corner.diamonds, 'diamond') : ''].filter(Boolean));
  const lack = i.lack?.length ? i.lack : i.missing;
  if (i.missing.length) return { ok: false, line: `${pre}; ${cornerWords(plan)} need ${needText || 'nothing more'}, and I lack ${listText(lack.map((m) => itemWords(m.n, m.item)))} (not carried or in the chests at home)` };
  if (i.rollBooks < 1) return { ok: false, line: `${pre}; ${cornerWords(plan)} take ${plural(books, 'book')} of my ${i.books}, and none would be left to roll` };
  return { ok: true, line: `${pre}: I make ${cornerWords(plan)} (needs ${plural(books, 'book')}: have ${i.books}), then roll books for Silk Touch (${levels})`, shelves: plan.shelves.length, table: true, rolls: Math.min(i.cap, i.rollBooks) };
}

// ---- setting the corner down ---------------------------------------------------------------------------------------

export interface CornerBuildDeps {
  blockAt(p: Vec3): { name: string } | undefined;
  /** A walk to stand in the cell (the navigator's `block` goal). */
  goto(p: Vec3, cancelled: () => boolean): Promise<{ ok: boolean; reason?: string }>;
  dig(p: Vec3): Promise<{ ok: boolean; reason?: string }>;
  place(p: Vec3, o: { face: 'up'; item: string }): Promise<{ ok: boolean; reason?: string }>;
  /** The bot set it down (skills/items/placed.ts). */
  record(name: string, p: Vec3): void;
  log?: Logger;
}

/**
 * The corner set down: the plants cleared, the bookshelves from the table's cell (low ones first: a high one stands on
 * one), the table from the cell by the entrance. The table's cell, or why not.
 */
export async function buildCorner(d: CornerBuildDeps, plan: CornerPlan, cancelled: () => boolean): Promise<{ at?: Vec3; why?: string }> {
  const log = d.log ?? silentLogger;
  const is = (p: Vec3, name: string): boolean => bare(d.blockAt(p)?.name ?? '') === name;
  const w = await d.goto(plan.table, cancelled);
  if (cancelled()) return { why: 'stopped' };
  if (!w.ok) return { why: `the walk to ${fmt(plan.table)} failed (${w.reason ?? 'no way'})` };
  for (const c of plan.covers) {
    if (cancelled()) return { why: 'stopped' };
    if (bare(d.blockAt(c)?.name ?? 'air') === 'air') continue;
    await d.dig(c);
  }
  const order = [...plan.shelves].sort((a, b) => a.y - b.y);
  let set = 0;
  for (const p of order) {
    if (cancelled()) return { why: 'stopped' };
    if (is(p, BOOKSHELF)) continue;
    const r = await d.place(p, { face: 'up', item: BOOKSHELF });
    if (!is(p, BOOKSHELF)) return { why: `setting a bookshelf down at ${fmt(p)} failed (${r.reason ?? `it is ${d.blockAt(p)?.name ?? 'unknown'}`})` };
    d.record(BOOKSHELF, p);
    set++;
  }
  const s = await d.goto(plan.stand, cancelled);
  if (cancelled()) return { why: 'stopped' };
  if (!s.ok) return { why: `the walk to ${fmt(plan.stand)} by the table's cell failed (${s.reason ?? 'no way'})` };
  if (!is(plan.table, ENCHANTING_TABLE)) {
    const r = await d.place(plan.table, { face: 'up', item: ENCHANTING_TABLE });
    if (!is(plan.table, ENCHANTING_TABLE)) return { why: `setting the enchanting table down at ${fmt(plan.table)} failed (${r.reason ?? `it is ${d.blockAt(plan.table)?.name ?? 'unknown'}`})` };
  }
  d.record(ENCHANTING_TABLE, plan.table);
  log.info(`silk: the enchanting corner at ${fmt(plan.table)}: ${plural(set, 'bookshelf', 'bookshelves')} set down, the entrance ${fmt(plan.entrance)}`);
  return { at: { ...plan.table } };
}

// ---- the job ---------------------------------------------------------------------------------------------------------

export interface SilkTableDeps {
  slots(): readonly (ItemStack | null)[];
  level(): number | undefined;
  /** `silkRollLevels`. */
  cap(): number;
  /** The corner's bookshelves and table carried: out of the chests at home and crafted. Undefined, or why not. */
  makeItems(shelves: number, cancelled: () => boolean): Promise<string | undefined>;
  /** The corner's place again (the materials' walks may have changed the world), or undefined. */
  spotAgain(): CornerPlan | undefined;
  build(plan: CornerPlan, cancelled: () => boolean): Promise<{ at?: Vec3; why?: string }>;
  /** The table is the home's from now on (the `enchanting` waypoint, when the bot set it down). */
  remember(at: Vec3, own: boolean): void;
  /** The table's power as it stands. */
  power(at: Vec3): number;
  /** Books (`books`), lapis and a plain diamond pickaxe to look with out of the chests at home. The pickaxe's slot, -1 for none. */
  takeRoll(books: number, lapis: number, cancelled: () => boolean): Promise<{ pick: number; why?: string }>;
  walkTo(at: Vec3, cancelled: () => boolean): Promise<NearWalk>;
  inReach(at: Vec3): boolean;
  enchant(at: Vec3, slot: number, ask: EnchantAsk): Promise<EnchantOutcome>;
  /** The enchanted books `made` (slots) into a chest at home; then back to the table. Undefined, or why not. */
  stow(made: (slot: number) => boolean, back: Vec3 | undefined, cancelled: () => boolean): Promise<string | undefined>;
  /** What the job took out of the chests at home and did not use (plain books, lapis, the pickaxe) back into them. */
  putBack(names: readonly string[], cancelled: () => boolean): Promise<void>;
  /** The carried Silk Touch book on the pickaxe in `pick` (-1: one from home) at the anvil (tasks/process/silk.ts). */
  anvil(pick: number, cancelled: () => boolean): Promise<SilkReport>;
  log?: Logger;
}

export interface SilkTableReport extends SilkReport {
  /** The rolls (absent: the job ended before them). */
  roll?: RollReport;
  /** The table used, and whether the bot set it down in this run. */
  table?: Vec3;
  built?: boolean;
}

/** The plain words of a roll's end. */
function rollText(r: RollReport): string {
  const spent = `${plural(r.levels, 'level')}, ${r.lapis} lapis`;
  return r.rolls > 0 ? `${plural(r.rolls, 'roll')} (${spent})` : spent;
}

/** The enchanted book slots carried now. */
const enchantedBooks = (slots: readonly (ItemStack | null)[]): Set<number> => new Set(slots.slice(0, 36).flatMap((s, i) => (s && s.count > 0 && bare(s.name) === 'enchanted_book' ? [i] : [])));

/** The job (see the file comment) after `tablePlan` said yes; `plan` is its plan. */
export async function silkByTable(d: SilkTableDeps, plan: Extract<TablePlan, { ok: true }>, site: Exclude<TableSite, { kind: 'none' }>, cancelled: () => boolean): Promise<SilkTableReport> {
  const log = d.log ?? silentLogger;
  const stop: SilkTableReport = { ok: false, line: `${HEAD}stopped`, interrupted: true };
  let at: Vec3;
  let built = false;
  if (site.kind === 'corner') {
    const why = await d.makeItems(plan.shelves, cancelled);
    if (cancelled()) return stop;
    // (Track RF54: the chat's short words keep the innermost why: `... the enchanting table was not made (no table)`)
    if (why) return { ok: false, line: `${HEAD}making the enchanting table and its bookshelves failed (${why})`, short: `${HEAD}the enchanting table was not made (${/\(([^()]+)\)\)*$/.exec(why)?.[1] ?? why})` };
    const again = d.spotAgain();
    if (!again) return { ok: false, line: `${HEAD}no place for the enchanting corner by home any more; the table and the bookshelves stay with me` };
    const b = await d.build(again, cancelled);
    if (cancelled()) return stop;
    if (!b.at) return { ok: false, line: `${HEAD}setting the enchanting corner down failed (${b.why ?? 'no reason'})` };
    at = b.at;
    built = true;
    d.remember(at, true);
  } else at = site.at;
  const power = d.power(at);
  if (built && power < CORNER_SHELVES) log.warn(`silk: the corner at ${fmt(at)} has power ${power}`);
  const done = (r: SilkTableReport): SilkTableReport => ({ ...r, table: at, built });
  // the rolls' things: books, lapis and a plain diamond pickaxe to look with
  const before = enchantedBooks(d.slots());
  const took = await d.takeRoll(plan.rolls + 1, plan.rolls + LAPIS_TAKE, cancelled);
  if (cancelled()) return stop;
  if (took.why) log.info(`silk: the rolls' things: ${took.why}`);
  const pick = took.pick;
  if (!d.inReach(at)) {
    const w = await d.walkTo(at, cancelled);
    if (cancelled()) return stop;
    if (!w.ok || !d.inReach(at)) return done({ ok: false, line: `${HEAD}the walk to the enchanting table at ${fmt(at)} failed (${w.ok ? 'out of reach' : w.why})` });
  }
  const made = (slot: number): boolean => !before.has(slot) && bare(d.slots()[slot]?.name ?? '') === 'enchanted_book';
  const roll = await rollForSilk(
    {
      slots: () => d.slots(),
      level: () => d.level(),
      pick: () => (pick >= 0 && bare(d.slots()[pick]?.name ?? '') === 'diamond_pickaxe' && !(d.slots()[pick]?.enchants?.length) ? pick : -1),
      enchant: (slot, ask) => d.enchant(at, slot, ask),
      stow: (c) => d.stow(made, at, c),
      cap: d.cap(),
      anvilLevels: SILK_BOOK_LEVELS,
      log,
    },
    cancelled,
  );
  if (cancelled() && !roll.ok) return done({ ...stop, roll });
  log.info(`silk: the rolls ended: ${roll.end} (${roll.why}); ${rollText(roll)}; books made: ${roll.made.join('; ') || 'none'}`);
  const at0 = `the enchanting table at ${fmt(at)}`;
  const away = async (): Promise<string> => {
    const keep = (slot: number): boolean => made(slot) && !(roll.got === 'book' && slot === roll.slot);
    const n = d.slots().slice(0, 36).filter((_, i) => keep(i)).length;
    if (n === 0) return '';
    const why = await d.stow(keep, undefined, cancelled);
    return why ? `; ${plural(n, 'book')} made stay with me (${why})` : `; ${plural(n, 'book')} made put away at home`;
  };
  if (roll.ok && roll.got === 'pickaxe') {
    const books = await away();
    await d.putBack(['book', 'lapis_lazuli'], cancelled);
    // (no `it picks my ender chest up again` here: the line stays within one chat line with the books' note)
    return done({ ok: true, line: `${HEAD}made one at ${at0}: a diamond pickaxe with Silk Touch (slot ${roll.slot}) after ${rollText(roll)}${books}`, short: `${HEAD}made one at the enchanting table (${plural(roll.levels, 'level')})`, ...(roll.slot !== undefined ? { slot: roll.slot } : {}), paid: roll.levels, roll });
  }
  if (roll.ok && roll.got === 'book') {
    const p = pick >= 0 && bare(d.slots()[pick]?.name ?? '') === 'diamond_pickaxe' ? pick : -1;
    const a = await d.anvil(p, cancelled);
    if (cancelled() && !a.ok) return done({ ...stop, roll });
    const books = await away();
    await d.putBack(['book', 'lapis_lazuli', ...(a.ok ? [] : ['enchanted_book'])], cancelled);
    const tail = a.line.startsWith(HEAD) ? a.line.slice(HEAD.length) : a.line;
    // the anvil's own line is long (its place, the ender chest): one line of what came of it, the books' note kept
    if (a.ok) return done({ ...a, line: `${HEAD}made one: a diamond pickaxe with Silk Touch${a.slot !== undefined ? ` (slot ${a.slot})` : ''}, its book from ${at0} after ${rollText(roll)}, then ${plural(a.paid ?? SILK_BOOK_LEVELS, 'level')} at the anvil${books}`, short: `${HEAD}made one at the enchanting table and the anvil (${plural(roll.levels + (a.paid ?? SILK_BOOK_LEVELS), 'level')})`, paid: roll.levels + (a.paid ?? 0), roll });
    return done({ ok: false, line: `${HEAD}a Silk Touch book from ${at0} after ${rollText(roll)}; then ${tail}${books}`, roll });
  }
  const books = await away();
  await d.putBack(['book', 'lapis_lazuli', 'diamond_pickaxe'], cancelled);
  const ended = rollEndWords(roll, d.level());
  return done({ ok: false, line: `${HEAD}no Silk Touch at ${at0} after ${rollText(roll)}: ${ended}${books}`, roll });
}

/** Why the rolls ended without Silk Touch, with what the player can do. */
export function rollEndWords(r: RollReport, level: number | undefined): string {
  switch (r.end) {
    case 'cap':
      return `the cap of ${plural(r.levels, 'level')} is spent (silkRollLevels; !get silk_touch_pickaxe rolls on)`;
    case 'kept':
      return `${r.why}, and I have level ${level ?? '?'}: it stays offered until the table enchants something, so once I have the levels (the mend chore's Nether trips) !get silk_touch_pickaxe takes it`;
    case 'levels':
      return `too few levels left for the cheapest offer (level ${level ?? '?'}; the mend chore's Nether trips get levels)`;
    case 'books':
      return 'no plain book left (books come from paper and leather)';
    case 'lapis':
      return 'no lapis lazuli left';
    case 'room':
      return `${r.why}: make room (!unload at home), then ask again`;
    default:
      return r.why;
  }
}
