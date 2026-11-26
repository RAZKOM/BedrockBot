// Track B12 (ADR 0137, docs/inventory.md "Junk"): the one rule for what the bot throws away. A long build at a site
// with home chests filled its inventory and the site chests twice with what the fight reflex's kills dropped and the
// collect after each fight picked up: damaged bows, iron and leather armour, iron swords, rotten flesh, arrows, phantom
// membranes. The room chore, the unload, the collect after a fight and `!unload junk` all ask this module.
//
// Junk is, of what the bot carries (or a home chest holds, for `!unload junk`):
//   name       the keeper's junk list (DEFAULT_JUNK: rotten flesh, poisonous potatoes, string, spider eyes), never an
//              item the keeper never drops (neverDrop: bones make bone meal, gunpowder makes rockets), never an item a
//              running job wants (`protect`: a build's bill, a `!get`'s item)
//   mob gear   bows, crossbows, and swords and armour of the tiers mobs wear (wooden, stone, golden, iron swords;
//              leather, chainmail, golden, iron armour), unless the piece carries an enchantment the kit or the tool
//              rules use (VALUED_ENCHANTS: Mending, Unbreaking, Protection, Feather Falling) or it is better than what
//              the bot has: per class (an armour slot, the sword, the bow, the crossbow) the one plain piece with the
//              best rank (the unloader's gearRank: armourScore, the tool tier), then the most uses left, is kept when it
//              ranks above every piece worn and every other piece carried of that class; the other plain pieces are junk.
//              A bow and a crossbow rank by their uses only: the one best is kept when no other is carried or in
//              the home chests (the unload stores bows: UNUSED_GEAR).
//              `keepMobGear` (setting, default off) turns this part off
//   surplus    arrows beyond ARROW_KEEP when a bow or crossbow is kept (none kept: every arrow), phantom membranes beyond
//              MEMBRANE_KEEP (the elytra renewal's material, `!repair`), what the home chests hold counted first
//
// Pure: slots in, picks out. Nothing here drops anything.
import { armourScore, armourSlotOf } from '../survival/armour.ts';
import { DEFAULT_JUNK, neverDrop } from '../survival/keeper.ts';
import { durabilityLeft, ENCH_MENDING, ENCH_UNBREAKING, maxDurability } from '../survival/tools.ts';
import { ENCH_FEATHER_FALLING, ENCH_PROTECTION } from '../fall/damage.ts';

/** Arrows kept when a bow or crossbow is kept (a stack: the owner's kit carries one with its bow). */
export const ARROW_KEEP = 64;
/** Phantom membranes kept, carried and in the home chests together: two renewals of a fully worn elytra (4 each). */
export const MEMBRANE_KEEP = 8;
/** Enchantments that keep a piece of mob gear: the ones the tool rules (Mending, Unbreaking) and the kit's fall model (Protection, Feather Falling) read. */
export const VALUED_ENCHANTS: ReadonlySet<number> = new Set([ENCH_MENDING, ENCH_UNBREAKING, ENCH_PROTECTION, ENCH_FEATHER_FALLING]);
/** Capped items: kept up to their cap, the rest is junk. */
export const CAPPED: readonly string[] = ['arrow', 'phantom_membrane'];

const SWORD_TIERS = new Set(['wooden', 'stone', 'golden', 'iron']);
const ARMOUR_TIERS = new Set(['leather', 'chainmail', 'golden', 'iron']);
const RANGED = new Set(['bow', 'crossbow']);

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/** Gear the bot has no skill for (no ranged attack, no fishing, no riding): unloaded like loot, never kept by `!unload`. */
export const UNUSED_GEAR: ReadonlySet<string> = new Set(['bow', 'crossbow', 'trident', 'fishing_rod', 'mace', 'carrot_on_a_stick', 'warped_fungus_on_a_stick', 'brush']);
const TOOL_RANK: Readonly<Record<string, number>> = { wooden: 0, golden: 1, stone: 2, iron: 3, diamond: 4, netherite: 5 };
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

/** The piece carries an enchantment the kit or the tool rules use. */
export function valuedEnchant(item: { enchants?: readonly { id: number }[] | undefined }): boolean {
  return (item.enchants ?? []).some((e) => VALUED_ENCHANTS.has(e.id));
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
  arrowKeep?: number;
  membraneKeep?: number;
  /** Items that count as what the bot has but are never junk themselves (the inventory, when a chest's stacks are judged). */
  own?: readonly JunkItem[];
}

export type JunkWhy = 'junk' | 'mob_gear' | 'surplus';

/** A stack (or part of one) to throw away. */
export interface JunkPick {
  slot: number;
  name: string;
  count: number;
  why: JunkWhy;
}

/** The class a piece of mob gear competes in: its armour slot, `sword`, or the bow / crossbow itself. */
function mobClass(n: string): string {
  if (RANGED.has(n)) return n;
  return gearClass(n) ?? n;
}

/** The rank a piece holds in its class (bows and crossbows: all equal, their uses decide). */
function mobRank(n: string): number {
  return RANGED.has(n) ? 0 : gearRank(n);
}

/**
 * The mob gear among `items` that is junk (see the file comment): per class, the plain pieces all but the best one,
 * and that one too unless it ranks above every worn piece and every other carried piece of the class. `own` are the
 * items that count as what the bot has but are never junk themselves (the inventory, for a chest's pieces: their slot
 * numbers must differ from the items').
 */
export function mobGearJunk(items: readonly JunkItem[], opts: Pick<JunkOptions, 'worn' | 'keepMobGear' | 'protect' | 'own' | 'stored'> = {}): Set<number> {
  const out = new Set<number>();
  if (opts.keepMobGear) return out;
  const protect = new Set([...(opts.protect ?? [])].map(bare));
  const best = new Map<string, number>(); // the best rank the bot has per class (worn, carried not mob gear or enchanted)
  const has = (name: string): void => {
    const n = bare(name);
    if (maxDurability(n) === undefined && armourSlotOf(n) === undefined) return;
    const c = isMobGear(n) ? mobClass(n) : gearClass(n);
    if (c === undefined) return;
    best.set(c, Math.max(best.get(c) ?? -Infinity, isMobGear(n) ? mobRank(n) : gearRank(n)));
  };
  for (const w of opts.worn ?? []) has(typeof w === 'string' ? w : w.name);
  // a bow or crossbow the home chests hold is one the bot has (the unload stores them: they would pile up there)
  for (const r of RANGED) if ((opts.stored?.[r] ?? 0) > 0) has(r);
  const plain = new Map<string, JunkItem[]>();
  for (const it of [...(opts.own ?? []), ...items]) {
    const n = bare(it.name);
    if (it.count <= 0) continue;
    if (!isMobGear(n) || valuedEnchant(it) || protect.has(n)) {
      has(n);
      continue;
    }
    const c = mobClass(n);
    const g = plain.get(c) ?? [];
    g.push(it);
    plain.set(c, g);
  }
  const mine = new Set(items.map((i) => i.slot));
  for (const [c, g] of plain) {
    // the best rank, then the most uses left, then what the bot has before a chest's or the ground's piece (a tie keeps
    // the one carried: no pickup and drop for nothing)
    const theirs = (x: JunkItem): number => Number(x.slot < 0 || x.slot >= 36);
    const order = [...g].sort((a, b) => mobRank(bare(b.name)) - mobRank(bare(a.name)) || (durabilityLeft({ name: bare(b.name), damage: b.damage }) ?? 0) - (durabilityLeft({ name: bare(a.name), damage: a.damage }) ?? 0) || theirs(a) - theirs(b) || a.slot - b.slot);
    const top = order[0]!;
    const keepTop = mobRank(bare(top.name)) > (best.get(c) ?? -Infinity);
    order.forEach((it, i) => {
      if ((i > 0 || !keepTop) && mine.has(it.slot)) out.add(it.slot);
    });
  }
  return out;
}

/** A bow or crossbow the junk rule keeps is among `items` (or the home chests hold one). */
function bowKept(items: readonly JunkItem[], opts: JunkOptions, gear: ReadonlySet<number>): boolean {
  if (items.some((i) => i.count > 0 && RANGED.has(bare(i.name)) && !gear.has(i.slot))) return true;
  return (opts.stored?.bow ?? 0) + (opts.stored?.crossbow ?? 0) > 0;
}

/** The cap of a capped item (CAPPED), with what the home chests hold taken off. */
function capOf(name: string, keepsBow: boolean, opts: JunkOptions): number {
  const stored = opts.stored?.[name] ?? 0;
  const cap = name === 'arrow' ? (keepsBow ? (opts.arrowKeep ?? ARROW_KEEP) : 0) : (opts.membraneKeep ?? MEMBRANE_KEEP);
  return Math.max(0, cap - stored);
}

/**
 * What of `items` is junk (see the file comment), in slot order per kind: the name junk and the mob gear whole, the
 * capped items' surplus from the smallest stacks of the main inventory first (the hotbar's last). Pure.
 */
export function junkOf(items: readonly JunkItem[], opts: JunkOptions = {}): JunkPick[] {
  const names = new Set((opts.junk ?? DEFAULT_JUNK).map(bare));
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
    let over = mine.reduce((a, i) => a + i.count, 0) - capOf(name, keepsBow, opts);
    // the main inventory's smallest stacks first (the hotbar keeps the arrows the bow shoots)
    for (const it of [...mine].sort((a, b) => Number(a.slot >= 0 && a.slot < 9) - Number(b.slot >= 0 && b.slot < 9) || a.count - b.count || b.slot - a.slot)) {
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
  if (protect.has(n)) return false;
  if (CAPPED.includes(n) && !names.has(n)) {
    // capped: skipped once what is carried reaches the cap (a pile that fits under it, even in part, is picked up)
    const have = items.filter((i) => bare(i.name) === n).reduce((a, i) => a + i.count, 0);
    return have >= capOf(n, bowKept(items, opts, mobGearJunk(items, opts)), opts);
  }
  return junkOf([...items, { ...item, slot: -1 }], opts).some((p) => p.slot === -1 && p.count >= item.count);
}

/**
 * A name that may be junk in a chest (the chest memory knows names and counts only): on the junk list, mob gear (unless
 * `keepMobGear`), or a capped item. A chest holding one is opened by `!unload junk`, where `junkOf` judges each stack.
 */
export function junkCandidate(name: string, opts: Pick<JunkOptions, 'junk' | 'keepMobGear' | 'protect'> = {}): boolean {
  const n = bare(name);
  if (new Set([...(opts.protect ?? [])].map(bare)).has(n)) return false;
  if ((opts.junk ?? DEFAULT_JUNK).map(bare).includes(n) && !neverDrop(n)) return true;
  if (!opts.keepMobGear && isMobGear(n)) return true;
  return CAPPED.includes(n);
}

/**
 * Track B12: the junk among the stacks of one open chest (`chest`, slot numbers of the window), judged against what the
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
