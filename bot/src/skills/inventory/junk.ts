// decision 0137, docs/dev/inventory.md "The junk rule": the one rule for what the bot throws away. A long build at a site
// with home chests filled its inventory and the site chests twice with what the fight reflex's kills dropped and the
// collect after each fight picked up: damaged bows, iron and leather armour, iron swords, rotten flesh, arrows, phantom
// membranes. The room chore, the unload, the collect after a fight and `!unload junk` all ask this module.
//
// Junk is, of what the bot carries (or a home chest holds, for `!unload junk`):
//   name       the keeper's junk list (DEFAULT_JUNK: rotten flesh, poisonous potatoes, string, spider eyes), never an
//              item the keeper never drops (neverDrop: bones make bone meal, gunpowder makes rockets), never an item a
//              running job wants (`protect`: a build's bill, a `!get`'s item)
//   mob gear   bows, crossbows, and swords and armour of the tiers mobs wear (wooden, stone, golden, copper, iron
//              swords; leather, chainmail, golden, copper, iron armour) that the spare judgement (decision 0166, spareGear) finds
//              spare: the bot owns a better or equal piece for the same use (an armour slot, the sword, the bow, the
//              crossbow), worn, carried, in its carried boxes or in the home chests; ranked by the unloader's gearRank
//              (armourScore, the tool tier), then the uses left. Never a piece with any enchantment (neverSpare), nor
//              the slots the caller keeps (`keep`: a tool kept for mending, what a running build carries). A bow and a
//              crossbow rank by their uses only: the one best is kept when no other is carried, boxed or at home (the
//              unload stores bows: UNUSED_GEAR). One golden armour piece is kept while the bot has no other on it
//              (goldKept, RC16: piglins, the Nether trip's gold; Track RF17: a carried one though the home chests hold
//              more). `keepMobGear` (setting, default off) turns this part off
//   surplus    arrows beyond ARROW_KEEP when a bow or crossbow is kept (none kept: every arrow), phantom membranes beyond
//              MEMBRANE_KEEP (the elytra renewal's material, `!repair`), what the home chests hold counted first; none
//              while an elytra is owned (worn, carried, boxed or at home: ownsElytra, Track RF4). With `mobBow` on no
//              arrow is ever junk (Track BK2, `bowGear`): they are the bow's, carried up to ARROW_KEEP (the unload keeps
//              those: combat/bow.ts bowGearSlots) and the rest stored like loot, whatever bow is carried (RC20: with the
//              only bow spent the unload threw 72 away); a pickup tops the carried ones up to ARROW_KEEP
//   join stock Track RF21 (F7): with `mobBow` on, a spare plain bow carried or picked up with at least BOW_STOCK_SHARE of a
//              new bow's uses that no join takes now (bowJoins: the kept plain bow is not worn) is no junk: the unload
//              stores it as the bow kit's join stock, the most uses first, while the home chests hold fewer than
//              BOW_STOCK_CAP bows (a slot each: the stock never grows past it). RC21's unload threw away spare plain
//              bows with 301 and 102 uses while the kit joined home bows with about 100
//   the join   Track RF22 (F6): a spare is joined into the kept plain bow only when the join pays (bowJoinPays): the
//              kept bow is worn (under a tenth of its uses), or the join loses at most BOW_JOIN_WASTE of a new bow's
//              uses past 384; RC22's unload joined a 222 into a kept 300 (138 uses lost)
//
// Pure: slots in, picks out. Nothing here drops anything.
import { armourScore, armourSlotOf } from '../survival/armour.ts';
import { DEFAULT_JUNK, neverDrop } from '../survival/keeper.ts';
import { COMBINE_BONUS, combinedDamage, durabilityLeft, maxDurability } from '../survival/tools.ts';

/** Arrows kept when a bow or crossbow is kept (a stack: the owner's kit carries one with its bow). */
export const ARROW_KEEP = 64;
/** Phantom membranes kept, carried and in the home chests together: two renewals of a fully worn elytra (4 each). */
export const MEMBRANE_KEEP = 8;
/** Track RF21 (F7): a spare plain bow with at least this share of a new bow's uses is stored as join stock under `mobBow`, not junked ... */
export const BOW_STOCK_SHARE = 0.5;
/** ... while the home chests hold fewer than this many bows (bows do not stack: the stock's cap, in slots). */
export const BOW_STOCK_CAP = 48;
/** Capped items: kept up to their cap, the rest is junk. */
export const CAPPED: readonly string[] = ['arrow', 'phantom_membrane'];

// (Track RF5: copper too: zombies and skeletons wear copper armour since Bedrock 1.21.110; a copper_helmet was carried)
const SWORD_TIERS = new Set(['wooden', 'stone', 'golden', 'copper', 'iron']);
const ARMOUR_TIERS = new Set(['leather', 'chainmail', 'golden', 'copper', 'iron']);
const RANGED = new Set(['bow', 'crossbow']);

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/** Gear the bot has no skill for (no ranged attack, no fishing, no riding): unloaded like loot, never kept by `!unload`. */
export const UNUSED_GEAR: ReadonlySet<string> = new Set(['bow', 'crossbow', 'trident', 'fishing_rod', 'mace', 'carrot_on_a_stick', 'warped_fungus_on_a_stick', 'brush']);
const TOOL_RANK: Readonly<Record<string, number>> = { wooden: 0, golden: 1, stone: 2, copper: 2.5, iron: 3, diamond: 4, netherite: 5 };
const TOOL_CLASSES = ['sword', 'pickaxe', 'axe', 'shovel', 'hoe'];

/** The class one piece of gear competes in (an armour slot, a tool kind, or the item itself); undefined: no gear, or gear the bot never uses (UNUSED_GEAR). */
export function gearClass(name: string): string | undefined {
  const n = bare(name);
  if (UNUSED_GEAR.has(n)) return undefined;
  const a = armourSlotOf(n);
  if (a !== undefined) return `armour ${a}`;
  const us = n.lastIndexOf('_');
  if (us > 0 && TOOL_RANK[n.slice(0, us)] !== undefined && TOOL_CLASSES.includes(n.slice(us + 1))) return n.slice(us + 1);
  return maxDurability(n) !== undefined ? n : undefined;
}

/**
 * Track RF5: mob gear the bot never uses itself (a bow, a crossbow: it has no ranged attack, UNUSED_GEAR): not among
 * its tools in `!inv`, and without Mending not among the pieces `!mend status` names (a Mending one is still mended).
 */
export function strayGear(name: string): boolean {
  const n = bare(name);
  return UNUSED_GEAR.has(n) && isMobGear(n);
}

/** The rank of a piece in its class: armourScore for armour, the tier for tools (wooden 0 .. netherite 5). */
export function gearRank(name: string): number {
  const n = bare(name);
  if (armourSlotOf(n) !== undefined) return armourScore(n);
  const us = n.lastIndexOf('_');
  return TOOL_RANK[n.slice(0, us)] ?? 0;
}

/** A kind mobs wear or hold: a bow, a crossbow, a sword or an armour piece of the tiers above. */
export function isMobGear(name: string): boolean {
  const n = bare(name);
  if (RANGED.has(n)) return true;
  const us = n.lastIndexOf('_');
  if (us < 0) return false;
  const tier = n.slice(0, us);
  if (n.slice(us + 1) === 'sword') return SWORD_TIERS.has(tier);
  return armourSlotOf(n) !== undefined && ARMOUR_TIERS.has(tier);
}

/** One stack as the junk rule sees it (an inventory slot 0..35, or any other number for a chest slot or an item on the ground). */
export interface JunkItem {
  slot: number;
  name: string;
  count: number;
  damage?: number | undefined;
  enchants?: readonly { id: number; lvl?: number }[] | undefined;
}

export interface JunkOptions {
  /** The name junk list (default DEFAULT_JUNK). */
  junk?: readonly string[];
  /** The armour worn (names; with damage and enchants when known). */
  worn?: readonly (string | JunkItem)[];
  /** `keepMobGear`: mob gear is never junk. */
  keepMobGear?: boolean;
  /** Never junk: what a running job wants (a build's bill, a `!get`'s item). */
  protect?: Iterable<string>;
  /** What the home chests hold by name (the capped items' counts; a bow there keeps arrows). */
  stored?: Readonly<Record<string, number>>;
  /**
   * Track RF63 (Realm check 59: the home unload threw a string away as junk with 704 string in the home chests): an item
   * of the name junk list that `stored` holds JUNK_STOCKED of or more is a stock of the owner's: stored, not junk (the
   * home unload's plan; `!unload junk` and the pickups judge as before).
   */
  stockedKept?: boolean;
  arrowKeep?: number;
  membraneKeep?: number;
  /** Items that count as what the bot has but are never junk themselves (the inventory, when a chest's stacks are judged). */
  own?: readonly JunkItem[];
  /** decision 0166: slots never junk (a tool kept for mending, what a running build carries for itself): they count as what the bot has. */
  keep?: ReadonlySet<number>;
  /** decision 0166: what the bot's carried shulker boxes hold, by name (gear there is gear the bot has). */
  boxed?: Readonly<Record<string, number>>;
  /**
   * `mobBow` is on (decision 0172): the arrows are the bow's kit, never junk, carried or in a chest (Track BK2: RC20's
   * unload threw 72 away while the only bow carried was spent; Track BW2: RC17's pickup threw the bow's 57 away with 1064
   * at home); a pickup tops the carried ones up to `arrowKeep`.
   */
  bowGear?: boolean;
}

export type JunkWhy = 'junk' | 'mob_gear' | 'surplus';

/** A stack (or part of one) to throw away. */
export interface JunkPick {
  slot: number;
  name: string;
  count: number;
  why: JunkWhy;
}

/** decision 0166: a piece no other piece can make spare: it carries an enchantment (any, Mending among them). */
export function neverSpare(item: { enchants?: readonly { id: number }[] | undefined }): boolean {
  return (item.enchants?.length ?? 0) > 0;
}

/** A piece of gear the bot owns that counts against a candidate (worn, carried, in a carried box, at home); never judged itself. */
export interface CoverPiece {
  name: string;
  /** Unknown (a piece known by its name only: in a chest, in a box): counted as unworn. */
  damage?: number | undefined;
  /** Track RF17 (F1): in the home chests or a carried shulker box, not on the body or loose in the inventory. */
  away?: boolean;
}

/** One piece in the spare judgement's ranking (slot -1: a cover piece known by name). */
interface P {
  name: string;
  rank: number;
  left: number;
  cover: boolean;
  slot: number;
}

/** The use a piece serves (its armour slot, its tool kind, the bow and the crossbow each their own); undefined for no gear. */
function useOf(n: string): string | undefined {
  if (RANGED.has(n)) return n;
  if (maxDurability(n) === undefined && armourSlotOf(n) === undefined) return undefined;
  return gearClass(n);
}

/**
 * decision 0166, the one spare judgement: of the `candidates` (pieces that may be spare), those the bot does not need
 * because it owns a better or equal piece for the same use: per use, every piece it owns (the `cover` pieces, then the
 * candidates) is ranked by its rank (gearRank: the armour score, the tool tier; bows and crossbows all equal), then its
 * uses left (a piece known by name only counts as unworn), then the cover before a candidate, then a carried candidate
 * (slots 0 to 35) before a chest's or the ground's; the first of a use is never spare, every candidate after it is (the one
 * before it ranks higher, or as high with as many uses left). The caller leaves out what is never spare (neverSpare, the
 * kit's kept items, a tool kept for mending, a player's things, what a running build carries): those count as cover.
 */
export function spareGear(candidates: readonly JunkItem[], cover: readonly CoverPiece[]): Set<number> {
  const byUse = new Map<string, P[]>();
  const add = (name: string, damage: number | undefined, isCover: boolean, slot: number): void => {
    const n = bare(name);
    const u = useOf(n);
    if (u === undefined) return;
    const left = durabilityLeft({ name: n, damage: damage ?? 0 }) ?? 0;
    const g = byUse.get(u) ?? [];
    g.push({ name: n, rank: RANGED.has(n) ? 0 : gearRank(n), left, cover: isCover, slot });
    byUse.set(u, g);
  };
  for (const c of cover) add(c.name, c.damage, true, -1);
  for (const it of candidates) if (it.count > 0) add(it.name, it.damage, false, it.slot);
  const out = new Set<number>();
  const away = (p: P): number => Number(p.slot < 0 || p.slot >= 36);
  for (const g of byUse.values()) {
    const order = [...g].sort((a, b) => b.rank - a.rank || b.left - a.left || Number(b.cover) - Number(a.cover) || away(a) - away(b) || a.slot - b.slot);
    order.forEach((p, i) => {
      if (i > 0 && !p.cover) out.add(p.slot);
    });
  }
  return out;
}

/**
 * The mob gear among `items` that is junk (see the file comment): the plain mob gear (never one with an enchantment,
 * never `protect`ed, never a `keep` slot) that the spare judgement (spareGear) finds spare against everything else the bot
 * has: the armour worn, the other items, `own` (items that count as what the bot has but are never junk themselves: the
 * inventory, for a chest's pieces: their slot numbers must differ from the items'), `boxed` (what its carried boxes hold)
 * and `stored` (what the home chests hold).
 */
export function mobGearJunk(items: readonly JunkItem[], opts: Pick<JunkOptions, 'worn' | 'keepMobGear' | 'protect' | 'own' | 'stored' | 'keep' | 'boxed' | 'bowGear'> = {}): Set<number> {
  if (opts.keepMobGear) return new Set();
  const protect = new Set([...(opts.protect ?? [])].map(bare));
  const cover: CoverPiece[] = [];
  for (const w of opts.worn ?? []) cover.push(typeof w === 'string' ? { name: w } : { name: w.name, damage: w.damage });
  // the home chests and the carried boxes: known by name only (a bow there is one the bot has: the unload stores them)
  for (const src of [opts.stored ?? {}, opts.boxed ?? {}]) for (const [k, v] of Object.entries(src)) if (v > 0) cover.push({ name: k, away: true });
  const candidates: JunkItem[] = [];
  const mine = new Set(items.map((i) => i.slot));
  for (const it of [...(opts.own ?? []), ...items]) {
    const n = bare(it.name);
    if (it.count <= 0) continue;
    if (!mine.has(it.slot) || !isMobGear(n) || neverSpare(it) || protect.has(n) || opts.keep?.has(it.slot)) cover.push({ name: n, damage: it.damage });
    else candidates.push(it);
  }
  const out = spareGear(candidates, cover);
  const gold = goldKept(candidates, cover);
  if (gold !== undefined) out.delete(gold);
  if (opts.bowGear) for (const slot of bowStock(items, out, opts.stored?.bow ?? 0)) out.delete(slot);
  return out;
}

/**
 * Track RF21 (F7): of the spare bows in `spare` (slots of `items`), the plain ones carried or on the ground (slot -1) with at
 * least BOW_STOCK_SHARE of a new bow's uses that no join takes now (bowJoins), the most uses first, while `stored` (the
 * bows at home) and those kept here stay under BOW_STOCK_CAP: stored as the kit's join stock, not junk. Pure.
 */
export function bowStock(items: readonly JunkItem[], spare: ReadonlySet<number>, stored: number): number[] {
  let room = BOW_STOCK_CAP - Math.max(0, stored);
  if (room <= 0) return [];
  const isBow = (i: JunkItem): boolean => bare(i.name) === 'bow' && i.count === 1 && !neverSpare(i) && i.slot < 36 && spare.has(i.slot);
  const joined = new Set(bowJoins(items, items.filter(isBow).map((i) => i.slot)).map((j) => j.spare));
  const max = maxDurability('bow') ?? 384;
  const good = items.filter((i) => isBow(i) && !joined.has(i.slot) && (durabilityLeft({ name: 'bow', damage: i.damage ?? 0 }) ?? 0) >= BOW_STOCK_SHARE * max).sort((a, b) => (a.damage ?? 0) - (b.damage ?? 0) || a.slot - b.slot);
  const out: number[] = [];
  for (const i of good) {
    if (room <= 0) break;
    out.push(i.slot);
    room--;
  }
  return out;
}

const isGoldenArmour = (n: string): boolean => n.startsWith('golden_') && armourSlotOf(n) !== undefined;

/**
 * RC16 fault 3: one golden armour piece is gear, never junk, while the bot has no other on it (worn, or carried and kept):
 * piglins leave a player who wears one alone, and the Nether trip is refused without one (the Realm: `!unload` threw the
 * trip's golden helmet away as spare against the netherite one worn, and the next trip was refused for no gold). The one
 * kept is the trip's own choice (tasks/nether-trip.ts goldPlan): the least armour lost where it goes on, then the most
 * uses left, then a carried one. Track RF17 (F1): golden pieces in the home chests or a carried box (`away` cover) are
 * no reason to throw the carried one away (the trip wears a carried piece: RC17's `!unload` threw the golden helmet away
 * twice, 6 golden helmets at home); they keep a piece in a chest from being kept, as before. The slot kept, or undefined.
 */
export function goldKept(candidates: readonly JunkItem[], cover: readonly CoverPiece[]): number | undefined {
  if (cover.some((c) => !c.away && isGoldenArmour(bare(c.name)))) return undefined;
  const goldAway = cover.some((c) => c.away && isGoldenArmour(bare(c.name)));
  const wornAt = new Map<number, number>();
  for (const c of cover) {
    const s = armourSlotOf(bare(c.name));
    if (s !== undefined && !c.away) wornAt.set(s, Math.max(wornAt.get(s) ?? 0, armourScore(bare(c.name))));
  }
  let best: { slot: number; loss: number; left: number; away: number } | undefined;
  for (const it of candidates) {
    const n = bare(it.name);
    const away = Number(it.slot < 0 || it.slot >= 36);
    if (it.count <= 0 || !isGoldenArmour(n) || (away && goldAway)) continue;
    const loss = (wornAt.get(armourSlotOf(n)!) ?? 0) - armourScore(n);
    const left = durabilityLeft({ name: n, damage: it.damage ?? 0 }) ?? 0;
    if (!best || loss < best.loss || (loss === best.loss && (left > best.left || (left === best.left && away < best.away)))) best = { slot: it.slot, loss, left, away };
  }
  return best?.slot;
}

/**
 * Track RF11: the plain bows to join in the crafting grid before a throw (Crafter.combine): the plain bow the junk rule
 * keeps (carried, not one of `spares`, no enchantment; the most uses left) and the spare plain bows (`spares`: the slots
 * of the bow picks), the most uses left first, while the kept one has lost uses and the join pays (Track RF22, F6:
 * bowJoinPays; a spare it does not take is skipped, a smaller one may still be). A join loses every enchantment, so an
 * enchanted bow is never one (it is kept: an anvil may join it later). Each pair leaves the joined bow in `keep`; the
 * spares not listed are thrown as before. Track RF12 (Realm round 11, F4): with no plain bow kept (a bow in the home chests
 * makes every carried one a spare) the spares join with each other all the same, into the least worn of them: two worn
 * plain bows were thrown whole. Pure.
 */
export function bowJoins(items: readonly JunkItem[], spares: readonly number[]): { keep: number; spare: number }[] {
  const plain = (i: JunkItem): boolean => bare(i.name) === 'bow' && i.count === 1 && !neverSpare(i) && i.slot >= 0 && i.slot < 36;
  const spare = new Set(spares);
  const byWear = (a: JunkItem, b: JunkItem): number => (a.damage ?? 0) - (b.damage ?? 0) || a.slot - b.slot;
  const spareBows = items.filter((i) => plain(i) && spare.has(i.slot)).sort(byWear);
  const kept = items.filter((i) => plain(i) && !spare.has(i.slot)).sort(byWear)[0] ?? spareBows.shift();
  if (!kept) return [];
  let damage = kept.damage ?? 0;
  const out: { keep: number; spare: number }[] = [];
  for (const s of spareBows) {
    if (damage <= 0) break;
    // Track RF22 (F6): only a join that pays (bowJoinPays); a spare it does not take stays a spare (join stock or junk)
    if (!bowJoinPays(damage, s.damage ?? 0)) continue;
    out.push({ keep: kept.slot, spare: s.slot });
    damage = combinedDamage('bow', damage, s.damage ?? 0);
  }
  return out;
}

/**
 * Track RF22 (F6): a join wastes this share of a new bow's uses at most when the kept bow is not worn: the uses past a
 * new bow's (the kept one's left, the spare's left and the grid's bonus over 384) are lost.
 */
export const BOW_JOIN_WASTE = 0.1;

/**
 * Track RF22 (F6): the uses a join of a spare plain bow (`spareDamage`) into the kept one (`keptDamage`) loses: what the
 * two have left and the grid's bonus (COMBINE_BONUS) past a new bow's uses.
 */
export function bowJoinWaste(keptDamage: number, spareDamage: number): number {
  const max = maxDurability('bow') ?? 384;
  const left = (d: number): number => Math.max(0, max - Math.max(0, d));
  return Math.max(0, left(keptDamage) + left(spareDamage) + Math.floor(max * COMBINE_BONUS) - max);
}

/**
 * Track RF22 (F6), the rule chosen: a spare plain bow is joined into the kept one when the kept one is worn (combat/bow.ts
 * BOW_WORN_SHARE: under a tenth of its uses left, whatever the join loses), or when the join loses at most BOW_JOIN_WASTE
 * of a new bow's uses (38 of 384); else the spare stays a spare: join stock under `mobBow` (bowStock, RF21's rule and cap),
 * else junk. RC22: the unload joined good spares into a kept bow that had lost a single use (a 222 into a 300 lost 138
 * uses), and the join stock was only reached with a kept bow never used.
 */
export function bowJoinPays(keptDamage: number, spareDamage: number): boolean {
  const max = maxDurability('bow') ?? 384;
  if (max - Math.max(0, keptDamage) < max * JOIN_WORN_SHARE) return true;
  return bowJoinWaste(keptDamage, spareDamage) <= BOW_JOIN_WASTE * max;
}

/** combat/bow.ts BOW_WORN_SHARE, the same share (combat/bow.ts imports this module: a guard test keeps the two equal). */
export const JOIN_WORN_SHARE = 0.1;

/** A bow or crossbow the junk rule keeps is among `items` (or the home chests hold one). */
function bowKept(items: readonly JunkItem[], opts: JunkOptions, gear: ReadonlySet<number>): boolean {
  if (items.some((i) => i.count > 0 && RANGED.has(bare(i.name)) && !gear.has(i.slot))) return true;
  return (opts.stored?.bow ?? 0) + (opts.stored?.crossbow ?? 0) > 0;
}

/**
 * Track RF4: an elytra is owned: worn, among `items`, in `own`, in the carried boxes or in the home chests. While one is,
 * phantom membranes (its renewal material) are never junk: the unload stores them instead (the home unload threw two
 * away with 240 at home, as the surplus over MEMBRANE_KEEP).
 */
export function ownsElytra(items: readonly JunkItem[], opts: Pick<JunkOptions, 'worn' | 'own' | 'boxed' | 'stored'>): boolean {
  const is = (n: string): boolean => bare(n) === 'elytra';
  if ((opts.worn ?? []).some((w) => is(typeof w === 'string' ? w : w.name))) return true;
  if ([...items, ...(opts.own ?? [])].some((i) => i.count > 0 && is(i.name))) return true;
  return (opts.boxed?.elytra ?? 0) + (opts.stored?.elytra ?? 0) > 0;
}

/** The cap of a capped item (CAPPED), with what the home chests hold taken off. */
function capOf(name: string, keepsBow: boolean, opts: JunkOptions, items: readonly JunkItem[] = []): number {
  if (name === 'phantom_membrane' && ownsElytra(items, opts)) return Infinity;
  if (name === 'arrow' && opts.bowGear) return Infinity; // the bow's kit: never junk (Track BK2)
  const stored = opts.stored?.[name] ?? 0;
  const cap = name === 'arrow' ? (keepsBow ? (opts.arrowKeep ?? ARROW_KEEP) : 0) : (opts.membraneKeep ?? MEMBRANE_KEEP);
  return Math.max(0, cap - stored);
}

/** Track RF63: the home chests hold a stack's worth of an item or more: a stock of the owner's, never thrown as junk. */
export const JUNK_STOCKED = 64;

/** Track RF63: `stored` (the home chests by name) holds JUNK_STOCKED of `name` or more. */
export function homeStocks(name: string, stored: Readonly<Record<string, number>> | undefined): boolean {
  if (!stored) return false;
  const n = bare(name);
  let c = 0;
  for (const [k, v] of Object.entries(stored)) if (bare(k) === n) c += v;
  return c >= JUNK_STOCKED;
}

/**
 * What of `items` is junk (see the file comment), in slot order per kind: the name junk and the mob gear whole, the
 * capped items' surplus from the smallest stacks of the main inventory first (the hotbar's last). Pure.
 */
export function junkOf(items: readonly JunkItem[], opts: JunkOptions = {}): JunkPick[] {
  const names = new Set((opts.junk ?? DEFAULT_JUNK).map(bare));
  if (opts.bowGear) names.delete('arrow'); // the bow's kit, also when the junk list names it (Track BK2)
  if (opts.stockedKept) for (const n of [...names]) if (homeStocks(n, opts.stored) && !CAPPED.includes(n)) names.delete(n); // (Track RF63)
  const protect = new Set([...(opts.protect ?? [])].map(bare));
  const gear = mobGearJunk(items, opts);
  const out: JunkPick[] = [];
  for (const it of [...items].sort((a, b) => a.slot - b.slot)) {
    const n = bare(it.name);
    if (it.count <= 0 || protect.has(n)) continue;
    if (gear.has(it.slot)) out.push({ slot: it.slot, name: n, count: it.count, why: 'mob_gear' });
    else if (names.has(n) && !neverDrop(n)) out.push({ slot: it.slot, name: n, count: it.count, why: 'junk' });
  }
  const keepsBow = bowKept(items, opts, gear);
  for (const name of CAPPED) {
    if (protect.has(name) || names.has(name)) continue;
    const mine = items.filter((i) => bare(i.name) === name && i.count > 0);
    let over = mine.reduce((a, i) => a + i.count, 0) - capOf(name, keepsBow, opts, items);
    // the main inventory's smallest stacks first (the hotbar keeps the arrows the bow shoots); a kept slot (`keep`: the
    // bow's arrows under `mobBow`, a player's things) counts but is never thrown (Track BW2)
    for (const it of mine.filter((i) => !opts.keep?.has(i.slot)).sort((a, b) => Number(a.slot >= 0 && a.slot < 9) - Number(b.slot >= 0 && b.slot < 9) || a.count - b.count || b.slot - a.slot)) {
      if (over <= 0) break;
      const n = Math.min(over, it.count);
      out.push({ slot: it.slot, name, count: n, why: 'surplus' });
      over -= n;
    }
  }
  return out;
}

/**
 * An item on the ground that would only be thrown away again once picked up: the collect after a fight skips it. The
 * carried `items` are what the bot has; `item` is judged as one more stack of them (slot -1).
 */
export function junkPickup(item: Omit<JunkItem, 'slot'>, items: readonly JunkItem[], opts: JunkOptions = {}): boolean {
  const n = bare(item.name);
  const protect = new Set([...(opts.protect ?? [])].map(bare));
  const names = new Set((opts.junk ?? DEFAULT_JUNK).map(bare));
  if (opts.bowGear) names.delete('arrow');
  if (protect.has(n)) return false;
  // Track RF11: a plain bow the kept plain bow, worn, takes in a join (bowJoins) is picked up, not left (Track RF22, F6:
  // a join that pays, bowJoinPays; one that does not is judged as any spare: join stock or junk)
  if (n === 'bow' && item.count === 1 && !neverSpare(item) && !opts.keepMobGear) {
    const gear = mobGearJunk(items, opts);
    if (items.some((i) => bare(i.name) === 'bow' && i.count === 1 && !neverSpare(i) && i.slot >= 0 && i.slot < 36 && !gear.has(i.slot) && (i.damage ?? 0) > 0 && bowJoinPays(i.damage ?? 0, item.damage ?? 0))) return false;
  }
  if (CAPPED.includes(n) && !names.has(n)) {
    // capped: skipped once what is carried reaches the cap (a pile that fits under it, even in part, is picked up); the
    // bow's arrows up to ARROW_KEEP (no junk: the rest stay where they lie)
    const have = items.filter((i) => bare(i.name) === n).reduce((a, i) => a + i.count, 0);
    if (n === 'arrow' && opts.bowGear) return have >= (opts.arrowKeep ?? ARROW_KEEP);
    return have >= capOf(n, bowKept(items, opts, mobGearJunk(items, opts)), opts, items);
  }
  return junkOf([...items, { ...item, slot: -1 }], opts).some((p) => p.slot === -1 && p.count >= item.count);
}

/**
 * A name that may be junk in a chest (the chest memory knows names and counts only): on the junk list, mob gear (unless
 * `keepMobGear`), or a capped item. A chest holding one is opened by `!unload junk`, where `junkOf` judges each stack.
 */
export function junkCandidate(name: string, opts: Pick<JunkOptions, 'junk' | 'keepMobGear' | 'protect' | 'bowGear'> = {}): boolean {
  const n = bare(name);
  if (new Set([...(opts.protect ?? [])].map(bare)).has(n)) return false;
  if (n === 'arrow' && opts.bowGear) return false; // the bow's kit (Track BK2)
  if ((opts.junk ?? DEFAULT_JUNK).map(bare).includes(n) && !neverDrop(n)) return true;
  if (!opts.keepMobGear && isMobGear(n)) return true;
  return CAPPED.includes(n);
}

/**
 * the junk among the stacks of one open chest (`chest`, slot numbers of the window), judged against what the
 * bot has (`own`: the inventory, its pieces of gear count as had; the capped items it carries count first, then
 * `stored`, what the other chests hold). Pure.
 */
export function chestJunk(chest: readonly JunkItem[], own: readonly JunkItem[], opts: JunkOptions = {}): JunkPick[] {
  const off = 1000; // window slots apart from the inventory's
  const items = chest.map((c) => ({ ...c, slot: c.slot + off }));
  const stored: Record<string, number> = { ...(opts.stored ?? {}) };
  for (const o of own) {
    const n = bare(o.name);
    if (CAPPED.includes(n) || RANGED.has(n)) stored[n] = (stored[n] ?? 0) + o.count;
  }
  return junkOf(items, { ...opts, own, stored })
    .map((p) => ({ ...p, slot: p.slot - off }))
    .sort((a, b) => a.slot - b.slot);
}

/** Picks grouped by item for the drop: `slots` are the stacks a mob-gear drop may take (undefined: any stack of the item). */
export function dropOrders(picks: readonly JunkPick[]): { name: string; count: number; slots?: number[] }[] {
  const out: { name: string; count: number; slots?: number[] }[] = [];
  const by = new Map<string, { name: string; count: number; slots?: number[] }>();
  for (const p of picks) {
    const key = `${p.name}|${p.why === 'mob_gear' ? 'gear' : 'any'}`;
    let o = by.get(key);
    if (!o) {
      o = { name: p.name, count: 0, ...(p.why === 'mob_gear' ? { slots: [] } : {}) };
      by.set(key, o);
      out.push(o);
    }
    o.count += p.count;
    o.slots?.push(p.slot);
  }
  return out;
}

/** `5 rotten_flesh, 2 iron_sword` (counts by name, in order). */
export function junkLine(items: readonly { name: string; count: number }[]): string {
  const m = new Map<string, number>();
  for (const x of items) m.set(x.name, (m.get(x.name) ?? 0) + x.count);
  return [...m].map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing';
}
