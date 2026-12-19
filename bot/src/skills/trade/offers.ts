// docs/trading.md, docs/dev/trading.md: a villager's trade window as the server sends it, and the choice of an offer.
// Verified on BDS 1.26.60.6 (bds-world; a farmer, a fisherman and a mason):
//
//   open     a right click on the villager (interact mouse_over_entity, then inventory_transaction item_use_on_entity
//            action 'interact', as for feeding an animal) -> update_trade { window_id, window_type 'trading',
//            trade_tier (0 novice .. 4 master), villager_unique_id, display_name 'entity.villager.<profession>',
//            offers: NBT { Recipes: [...], TierExpRequirements } } in 150 to 300 ms; no container_open comes
//   offers   every tier's offers are listed, those above trade_tier locked; each { buyA, buyB?, buyCountA, buyCountB,
//            sell, uses, maxUses, tier, netId, ... }; an item is { Name 'minecraft:emerald', Count, Damage (32767: any),
//            Block? { name, states } for a block, tag? { ench: [{ id, lvl }] } }. buyCountA is the price with the
//            villager's demand and discounts; buyA.Count the base price
//   ids      villager_unique_id is the entity's unique id as an unsigned zigzag number (25769803589 for -12884901795):
//            traderId decodes it to the id add_entity gave
//   after    no update_trade follows a trade: the uses are counted here (a level-up sends a new one)
import type { Vec3 } from '../../world/types.ts';
import { enchantText } from '../enchant/table.ts';

/** One side of an offer: an item and how many. */
export interface TradeItem {
  name: string;
  count: number;
  /** The item's data value (`Damage`; undefined: any, the NBT's 32767). */
  metadata?: number;
  /** A block item's block (its name and states), for the bought stack's block id. */
  block?: { name: string; states: Record<string, unknown> };
  /** Enchantments on the item (an enchanted book's, a tool's). */
  enchants?: { id: number; lvl: number }[];
}

export interface Offer {
  /** The recipe id the trade request names. */
  netId: number;
  buyA: TradeItem;
  buyB?: TradeItem;
  sell: TradeItem;
  uses: number;
  maxUses: number;
  /** The level the villager must reach (0 novice .. 4 master). */
  tier: number;
}

/** What one opening of a villager's window says. */
export interface TradeWindow {
  windowId: number;
  /** The villager's unique id (as add_entity gives it), as a string. */
  villager: string;
  /** `farmer`, `librarian`, `wandering trader` ... */
  profession: string;
  /** 0 novice .. 4 master. */
  level: number;
  /** Every offer, those of higher levels too (an offer above `level` is locked). */
  offers: Offer[];
}

export const LEVELS = ['novice', 'apprentice', 'journeyman', 'expert', 'master'] as const;
export const levelWord = (l: number): string => LEVELS[l] ?? `level ${l + 1}`;

/** display_name's last word -> the profession (`entity.villager.armor` is an armorer). */
const PROFESSIONS: Readonly<Record<string, string>> = { armor: 'armorer', weapon: 'weaponsmith', tool: 'toolsmith', leather: 'leatherworker' };

/** Where each profession works: the block a villager of it is found next to. */
export const WORKSTATIONS: Readonly<Record<string, string>> = {
  armorer: 'blast_furnace',
  butcher: 'smoker',
  cartographer: 'cartography_table',
  cleric: 'brewing_stand',
  farmer: 'composter',
  fisherman: 'barrel',
  fletcher: 'fletching_table',
  leatherworker: 'cauldron',
  librarian: 'lectern',
  mason: 'stonecutter_block',
  shepherd: 'loom',
  toolsmith: 'smithing_table',
  weaponsmith: 'grindstone',
};

/** Bedrock's enchantment ids, for an offer's words (`enchanted_book (Mending)`) and `!trade mending`. */
export const ENCHANTS: readonly string[] = [
  'protection', 'fire_protection', 'feather_falling', 'blast_protection', 'projectile_protection', 'thorns', 'respiration',
  'depth_strider', 'aqua_affinity', 'sharpness', 'smite', 'bane_of_arthropods', 'knockback', 'fire_aspect', 'looting',
  'efficiency', 'silk_touch', 'unbreaking', 'fortune', 'power', 'punch', 'flame', 'infinity', 'luck_of_the_sea', 'lure',
  'frost_walker', 'mending', 'binding', 'vanishing', 'impaling', 'riptide', 'loyalty', 'channeling', 'multishot',
  'piercing', 'quick_charge', 'soul_speed', 'swift_sneak', 'wind_burst', 'density', 'breach', 'lunge',
];

/** `Unbreaking III`, `Mending` (Track RF41: the one table of names, skills/enchant/table.ts ENCHANTMENTS). */
export function enchantWords(e: { id: number; lvl: number }): string {
  return enchantText(e);
}

/** prismarine-nbt's typed tags as plain values (a compound an object, a list an array). */
export function plainNbt(v: unknown): unknown {
  if (!v || typeof v !== 'object') return v;
  const t = v as { type?: unknown; value?: unknown };
  if (typeof t.type !== 'string' || !('value' in t)) return v;
  if (t.type === 'compound') return Object.fromEntries(Object.entries((t.value ?? {}) as Record<string, unknown>).map(([k, x]) => [k, plainNbt(x)]));
  if (t.type === 'list') {
    const l = t.value as { type?: string; value?: unknown[] } | undefined;
    return (l?.value ?? []).map((x) => plainNbt(l?.type === 'compound' || l?.type === 'list' ? { type: l.type, value: x } : x));
  }
  return t.value;
}

/** villager_unique_id as add_entity's unique id (see the file comment). */
export function traderId(raw: unknown): string {
  let v: bigint;
  try {
    v = BigInt(String(raw));
  } catch {
    return String(raw);
  }
  if (v < 0n) return v.toString(); // already signed
  return ((v >> 1n) ^ -(v & 1n)).toString();
}

const bare = (n: unknown): string => (typeof n === 'string' ? n : '').replace(/^minecraft:/, '');
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'bigint' ? Number(v) : d);

function tradeItem(raw: unknown, count?: unknown): TradeItem | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const name = bare(o.Name);
  if (!name || name === 'air') return undefined;
  const c = num(count, 0) > 0 ? num(count) : num(o.Count, 1);
  const out: TradeItem = { name, count: c };
  const dmg = num(o.Damage, 0);
  if (dmg !== 32767) out.metadata = dmg;
  const b = o.Block as { name?: unknown; states?: unknown } | undefined;
  if (b && typeof b === 'object' && b.name) out.block = { name: bare(b.name), states: (b.states && typeof b.states === 'object' ? b.states : {}) as Record<string, unknown> };
  const ench = (o.tag as { ench?: unknown } | undefined)?.ench;
  if (Array.isArray(ench) && ench.length) out.enchants = ench.map((e) => ({ id: num((e as { id?: unknown }).id), lvl: num((e as { lvl?: unknown }).lvl, 1) }));
  return out;
}

/** The profession in display_name (`entity.villager.mason` -> mason). */
export function professionOf(displayName: unknown): string {
  const s = typeof displayName === 'string' ? displayName : '';
  if (s.includes('wandering_trader')) return 'wandering trader';
  const m = /^entity\.villager\.([a-z_]+)/.exec(s);
  if (m) return PROFESSIONS[m[1]!] ?? m[1]!;
  const last = s.split('.').filter((w) => w && w !== 'name').at(-1);
  return last ? last.replace(/_/g, ' ') : 'villager';
}

/** An update_trade packet's window, or undefined when it is not one. */
export function parseUpdateTrade(p: unknown): TradeWindow | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const o = p as Record<string, unknown>;
  const offers = plainNbt(o.offers) as { Recipes?: unknown[] } | undefined;
  const list: Offer[] = [];
  for (const r of offers?.Recipes ?? []) {
    const x = r as Record<string, unknown>;
    const buyA = tradeItem(x.buyA, x.buyCountA);
    const sell = tradeItem(x.sell);
    if (!buyA || !sell) continue;
    const offer: Offer = { netId: num(x.netId), buyA, sell, uses: num(x.uses), maxUses: num(x.maxUses), tier: num(x.tier) };
    const buyB = num(x.buyCountB) > 0 || x.buyB ? tradeItem(x.buyB, x.buyCountB) : undefined;
    if (buyB) offer.buyB = buyB;
    list.push(offer);
  }
  return {
    windowId: num(o.window_id),
    villager: traderId(o.villager_unique_id),
    profession: professionOf(o.display_name),
    level: num(o.trade_tier),
    offers: list,
  };
}

// ---- words ---------------------------------------------------------------------------------------------------------

const itemWords = (i: TradeItem): string => `${i.count} ${i.name}${i.enchants?.length ? ` (${i.enchants.map(enchantWords).join(', ')})` : ''}`;

/** `1 emerald + 6 cod -> 6 cooked_cod (16 left)`. */
export function offerWords(o: Offer): string {
  const left = Math.max(0, o.maxUses - o.uses);
  return `${itemWords(o.buyA)}${o.buyB ? ` + ${itemWords(o.buyB)}` : ''} -> ${itemWords(o.sell)} (${left === 0 ? 'none left' : `${left} left`})`;
}

/** `2 min ago`, `3 h ago`, `just now`. */
export function ageWords(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 2 * 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

// ---- the choice --------------------------------------------------------------------------------------------------

/** A villager the bot knows, as the choice needs it. */
export interface KnownTrader {
  id: string;
  profession: string;
  level: number;
  offers: readonly Offer[];
  /** Where it stands now (in view) or last stood. */
  pos: Vec3;
}

export interface Choice {
  trader: KnownTrader;
  offer: Offer;
  /** Emeralds per item bought, or items per emerald sold (the lower the better). */
  price: number;
  /** Blocks from the bot. */
  dist: number;
}

export const usesLeft = (o: Offer): number => Math.max(0, o.maxUses - o.uses);
const open = (t: KnownTrader, o: Offer): boolean => o.tier <= t.level && usesLeft(o) > 0;

/** Does an offer's sell item answer `want` (an item name, or an enchantment's on a book or a tool)? */
export function sells(o: Offer, want: string): boolean {
  if (o.sell.name === want) return true;
  return (o.sell.enchants ?? []).some((e) => ENCHANTS[e.id] === want);
}

const emeraldsOf = (o: Offer): number => (o.buyA.name === 'emerald' ? o.buyA.count : 0) + (o.buyB?.name === 'emerald' ? o.buyB.count : 0);

/**
 * The offers that sell `want`, best first: the fewest emeralds an item, then the nearest. Only open offers (the villager's
 * level reaches them, uses left) that cost emeralds.
 */
export function buyChoices(traders: readonly KnownTrader[], want: string, from: Vec3): Choice[] {
  const out: Choice[] = [];
  for (const t of traders) {
    for (const o of t.offers) {
      if (!open(t, o) || !sells(o, want) || emeraldsOf(o) === 0) continue;
      out.push({ trader: t, offer: o, price: emeraldsOf(o) / Math.max(1, o.sell.count), dist: Math.hypot(t.pos.x - from.x, t.pos.y - from.y, t.pos.z - from.z) });
    }
  }
  return out.sort((a, b) => a.price - b.price || a.dist - b.dist);
}

/** The offers that buy `item` for emeralds, best first: the fewest items an emerald, then the nearest. */
export function sellChoices(traders: readonly KnownTrader[], item: string, from: Vec3): Choice[] {
  const out: Choice[] = [];
  for (const t of traders) {
    for (const o of t.offers) {
      if (!open(t, o) || o.buyA.name !== item || o.buyB || o.sell.name !== 'emerald') continue;
      out.push({ trader: t, offer: o, price: o.buyA.count / Math.max(1, o.sell.count), dist: Math.hypot(t.pos.x - from.x, t.pos.y - from.y, t.pos.z - from.z) });
    }
  }
  return out.sort((a, b) => a.price - b.price || a.dist - b.dist);
}

/** Trades needed for `n` items bought (whole trades) or sold (whole trades of what `n` covers), within the uses left. */
export function tradesFor(o: Offer, n: number, side: 'buy' | 'sell'): number {
  const per = side === 'buy' ? o.sell.count : o.buyA.count;
  const k = side === 'buy' ? Math.ceil(n / Math.max(1, per)) : Math.floor(n / Math.max(1, per));
  return Math.max(0, Math.min(k, usesLeft(o)));
}
