// Decision 0163, docs/dev/enchanting-brewing.md "The table": the enchanting table's rules as the bot plans with them.
// Pure: blocks, the offers packet and the inventory in; the power, the offers, the choice and the refusals out.
// Measured on BDS 1.26.60.6 (bds-craft, test/e2e/enchant-brew.test.ts `EB_PROBE=enchant`):
//
//   offers   after an item goes into the table the server sends `player_enchant_options` with three options (an empty
//            list at the open, and for an item the table does not take, an enchanted one too). Each option lists every
//            enchantment the item will get (`equip_enchants`, `held_enchants`, `self_enchants` by how the enchantment
//            works): the item got exactly the listed set in every run, so the bot reads the whole offer, not one hint
//   cost     an option's `cost` is the level it needs; taking option k (0..2) takes k + 1 levels and k + 1 lapis
//            (option 3 at level 30: 30 -> 27, 3 lapis; option 1 on a book: 30 -> 29, 1 lapis)
//   the id   `option_id` is the recipe network id the choice names (4771, 4772, 4773, counting up from the last crafting
//            recipe's 4770 and on with every offer). minecraft-data 3.119.0 reads it as a zigzag varint and BDS writes
//            it plain, so it arrives as -2386, 2386, -2387: `optionNetworkId` turns it back
//   power    the third option costs 2 x the power at 15 (30 with 15 bookshelves in every run)
import type { BlockInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { ENCH_MENDING, maxDurability } from '../survival/tools.ts';

export const ENCHANTING_TABLE = 'enchanting_table';
export const BOOKSHELF = 'bookshelf';
export const LAPIS = 'lapis_lazuli';
/** The table's power stops at this many bookshelves. */
export const MAX_POWER = 15;

/**
 * An enchantment by its Bedrock id: the name a player reads and its highest level. Track RF41: every id the game has, and
 * the one table every line names an enchantment by (`enchantText`; the anvil and the trade words too). 0 to 37 as
 * minecraft-data's Bedrock list; 38 to 41 measured on BDS 1.26.60 (e2e rf41-pen `ids`).
 */
export const ENCHANTMENTS: Readonly<Record<number, { name: string; max: number }>> = {
  0: { name: 'Protection', max: 4 },
  1: { name: 'Fire Protection', max: 4 },
  2: { name: 'Feather Falling', max: 4 },
  3: { name: 'Blast Protection', max: 4 },
  4: { name: 'Projectile Protection', max: 4 },
  5: { name: 'Thorns', max: 3 },
  6: { name: 'Respiration', max: 3 },
  7: { name: 'Depth Strider', max: 3 },
  8: { name: 'Aqua Affinity', max: 1 },
  9: { name: 'Sharpness', max: 5 },
  10: { name: 'Smite', max: 5 },
  11: { name: 'Bane of Arthropods', max: 5 },
  12: { name: 'Knockback', max: 2 },
  13: { name: 'Fire Aspect', max: 2 },
  14: { name: 'Looting', max: 3 },
  15: { name: 'Efficiency', max: 5 },
  16: { name: 'Silk Touch', max: 1 },
  17: { name: 'Unbreaking', max: 3 },
  18: { name: 'Fortune', max: 3 },
  19: { name: 'Power', max: 5 },
  20: { name: 'Punch', max: 2 },
  21: { name: 'Flame', max: 1 },
  22: { name: 'Infinity', max: 1 },
  23: { name: 'Luck of the Sea', max: 3 },
  24: { name: 'Lure', max: 3 },
  25: { name: 'Frost Walker', max: 2 },
  [ENCH_MENDING]: { name: 'Mending', max: 1 },
  27: { name: 'Curse of Binding', max: 1 },
  28: { name: 'Curse of Vanishing', max: 1 },
  29: { name: 'Impaling', max: 5 },
  30: { name: 'Riptide', max: 3 },
  31: { name: 'Loyalty', max: 3 },
  32: { name: 'Channeling', max: 1 },
  33: { name: 'Multishot', max: 1 },
  34: { name: 'Piercing', max: 4 },
  35: { name: 'Quick Charge', max: 3 },
  36: { name: 'Soul Speed', max: 3 },
  37: { name: 'Swift Sneak', max: 3 },
  38: { name: 'Wind Burst', max: 3 },
  39: { name: 'Density', max: 5 },
  40: { name: 'Breach', max: 4 },
  41: { name: 'Lunge', max: 3 },
};

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V'];

export interface Ench {
  id: number;
  lvl: number;
}

/** `Efficiency IV`, `Silk Touch`, `enchantment 99`. */
export function enchantText(e: Ench): string {
  const d = ENCHANTMENTS[e.id];
  if (!d) return `enchantment ${e.id}${e.lvl > 1 ? ` ${e.lvl}` : ''}`;
  return d.max > 1 ? `${d.name} ${ROMAN[e.lvl] ?? e.lvl}` : d.name;
}

/**
 * Track ST1: the enchanted books among `slots` by their enchantments (`Efficiency IV`; a book of two: `Unbreaking II,
 * Mending`), for the chest memory (world/cache/chests.ts ChestRecord.books).
 */
export function booksOf(slots: readonly (Pick<ItemStack, 'name' | 'count' | 'enchants'> | null | undefined)[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const st of slots) {
    if (!st || st.count <= 0 || st.name.replace(/^minecraft:/, '') !== 'enchanted_book' || !st.enchants?.length) continue;
    const k = st.enchants.map((e) => enchantText({ id: e.id, lvl: e.lvl ?? 1 })).join(', ');
    out[k] = (out[k] ?? 0) + st.count;
  }
  return out;
}

const norm = (s: string): string => s.toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_');

/** An enchantment word (`silk_touch`, `silk touch`, `Fortune`) -> its id, or undefined. */
export function enchantIdOf(word: string): number | undefined {
  const w = norm(word).replace(/^curse_of_/, '');
  for (const [id, d] of Object.entries(ENCHANTMENTS)) {
    const n = norm(d.name).replace(/^curse_of_/, '');
    if (n === w) return Number(id);
  }
  return undefined;
}

// ---- the power ---------------------------------------------------------------------------------------------------------

export interface TablePower {
  /** Bookshelves that count (at most 15 matter). */
  shelves: number;
  /** Bookshelves round the table that a block between them and the table hides. */
  blocked: number;
  /** min(shelves, 15). */
  power: number;
}

const isAir = (b: BlockInfo | undefined): boolean => b === undefined || b.name === 'air';

/**
 * The bookshelves that power the table at `t`: the ring two blocks out, at the table's level and one above, each counted
 * only while the cell between it and the table (and the one above that) is air (the game's rule; a torch or a carpet in
 * between hides it). An unloaded cell counts as nothing.
 */
export function tablePower(blockAt: (p: Vec3) => BlockInfo | undefined, t: Vec3): TablePower {
  let shelves = 0;
  let blocked = 0;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dz === 0) continue;
      const open = isAir(blockAt({ x: t.x + dx, y: t.y, z: t.z + dz })) && isAir(blockAt({ x: t.x + dx, y: t.y + 1, z: t.z + dz }));
      const cells: [number, number][] = [[2 * dx, 2 * dz]];
      if (dx !== 0 && dz !== 0) cells.push([2 * dx, dz], [dx, 2 * dz]);
      for (const [cx, cz] of cells) {
        for (const dy of [0, 1]) {
          if (blockAt({ x: t.x + cx, y: t.y + dy, z: t.z + cz })?.name !== BOOKSHELF) continue;
          if (open) shelves++;
          else blocked++;
        }
      }
    }
  }
  return { shelves, blocked, power: Math.min(MAX_POWER, shelves) };
}

/** `table power 15` (`table power 15 (2 bookshelves hidden by a block in between)`). */
export function powerText(p: TablePower): string {
  return `table power ${p.power}${p.blocked > 0 ? ` (${p.blocked} bookshel${p.blocked === 1 ? 'f' : 'ves'} hidden by a block in between)` : ''}`;
}

// ---- the offers ---------------------------------------------------------------------------------------------------------

/** The recipe network id a choice names, from the packet's `option_id` (see the file comment: read as zigzag, sent plain). */
export function optionNetworkId(v: number): number {
  return v >= 0 ? 2 * v : -2 * v - 1;
}

/** One of the table's three offers. */
export interface Offer {
  /** 0, 1, 2: the button. */
  slot: number;
  /** The level it needs. */
  cost: number;
  /** Levels and lapis it takes (slot + 1). */
  take: number;
  /** Every enchantment the item gets. */
  enchants: Ench[];
  /** The recipe network id the choice names. */
  recipe: number;
}

interface RawOption {
  cost?: unknown;
  option_id?: unknown;
  equip_enchants?: { id?: unknown; level?: unknown }[];
  held_enchants?: { id?: unknown; level?: unknown }[];
  self_enchants?: { id?: unknown; level?: unknown }[];
}

/** `player_enchant_options` -> the offers (an empty list: the table offers nothing for that item). */
export function parseOffers(packet: unknown): Offer[] {
  const opts = (packet as { options?: RawOption[] } | undefined)?.options;
  if (!Array.isArray(opts)) return [];
  return opts.map((o, slot) => {
    const enchants: Ench[] = [];
    for (const list of [o.equip_enchants, o.held_enchants, o.self_enchants]) {
      for (const e of list ?? []) {
        const id = Number(e.id);
        const lvl = Number(e.level);
        if (Number.isFinite(id) && Number.isFinite(lvl)) enchants.push({ id, lvl });
      }
    }
    return { slot, cost: Number(o.cost) || 0, take: slot + 1, enchants, recipe: optionNetworkId(Number(o.option_id) || 0) };
  });
}

/** `Efficiency IV, Unbreaking III`. */
export function offerText(o: Pick<Offer, 'enchants'>): string {
  return o.enchants.map(enchantText).join(', ') || 'nothing named';
}

export type Choice = { ok: true; offer: Offer; why: string } | { ok: false; why: string };

/**
 * What `!enchant` asks for: the highest it can pay, the cheapest, or one naming an enchantment. `by` (Track ST1, the
 * Silk Touch roll: skills/enchant/silk-roll.ts): the caller's own choice over the offers it reads (none taken: the item
 * and the lapis come back).
 */
export type EnchantAsk = { kind: 'best' } | { kind: 'cheap' } | { kind: 'enchant'; id: number } | { kind: 'by'; choose(offers: readonly Offer[], levels: number, lapis: number): Choice };

/** An offer the bot can pay now: the level it needs, and the levels and lapis it takes. */
export function canPay(o: Offer, levels: number, lapis: number): boolean {
  return levels >= o.cost && levels >= o.take && lapis >= o.take;
}

/**
 * The offer to take. best: the highest cost it can pay; cheap: the lowest; an enchantment: of the offers naming it that it
 * can pay, the highest level of it, then the cheaper. Refused in plain words: no offer, none it can pay, none naming it.
 */
export function chooseOffer(offers: readonly Offer[], ask: EnchantAsk, levels: number, lapis: number): Choice {
  if (offers.length === 0) return { ok: false, why: 'the table offers nothing for it' };
  if (ask.kind === 'by') return ask.choose(offers, levels, lapis);
  const pay = offers.filter((o) => canPay(o, levels, lapis));
  const costs = offers.map((o) => o.cost).join(', ');
  if (ask.kind === 'enchant') {
    const name = ENCHANTMENTS[ask.id]?.name ?? `enchantment ${ask.id}`;
    const naming = offers.filter((o) => o.enchants.some((e) => e.id === ask.id));
    if (naming.length === 0) return { ok: false, why: `none of the offers has ${name} (${offers.map((o) => `${o.cost}: ${offerText(o)}`).join('; ')})` };
    const lvl = (o: Offer): number => o.enchants.find((e) => e.id === ask.id)?.lvl ?? 0;
    const best = naming.filter((o) => canPay(o, levels, lapis)).sort((a, b) => lvl(b) - lvl(a) || a.cost - b.cost)[0];
    if (!best) {
      const c = naming.sort((a, b) => a.cost - b.cost)[0]!;
      return { ok: false, why: `the offer with ${name} needs level ${c.cost}, ${c.take} level${c.take === 1 ? '' : 's'} and ${c.take} lapis, and I have level ${levels} and ${lapis} lapis` };
    }
    return { ok: true, offer: best, why: `the offer with ${enchantText({ id: ask.id, lvl: lvl(best) })} (offers ${costs})` };
  }
  if (pay.length === 0) {
    const c = [...offers].sort((a, b) => a.cost - b.cost)[0]!;
    return { ok: false, why: `the cheapest offer needs level ${c.cost} and ${c.take} lapis, and I have level ${levels} and ${lapis} lapis` };
  }
  const sorted = [...pay].sort((a, b) => a.cost - b.cost);
  const o = ask.kind === 'cheap' ? sorted[0]! : sorted.at(-1)!;
  const of = offers.length === 3 ? 'of 3 offers' : `of ${offers.length}`;
  return { ok: true, offer: o, why: `${ask.kind === 'cheap' ? 'the cheapest' : pay.length < offers.length ? 'the best I can pay' : 'the best'} ${of}: ${costs}` };
}

// ---- what goes on the table ----------------------------------------------------------------------------------------

/** Items with uses that a table never takes. */
const NO_TABLE = new Set(['elytra', 'shield', 'shears', 'flint_and_steel', 'carrot_on_a_stick', 'warped_fungus_on_a_stick', 'brush']);

/** Can the table enchant this kind of item at all (tools, weapons, armour, books)? */
export function tableTakes(name: string): boolean {
  const n = name.replace(/^minecraft:/, '');
  if (n === 'book') return true;
  return maxDurability(n) !== undefined && !NO_TABLE.has(n);
}

/**
 * The owner's standing rule on Mending gear: an item that is enchanted (Mending above all) never goes on a table or into a
 * stand, unless the owner named it exactly (its slot, or its whole anvil name). The refusal in words, or undefined.
 */
export function enchantedRefusal(it: Pick<ItemStack, 'name' | 'enchants' | 'customName'>, o: { named: boolean; owner: boolean }): string | undefined {
  const list = it.enchants ?? [];
  if (list.length === 0) return undefined;
  if (o.named && o.owner) return undefined;
  const word = it.name.replace(/^minecraft:/, '').replace(/_/g, ' ');
  const what = list.some((e) => e.id === ENCH_MENDING) ? 'has Mending' : `is enchanted (${list.map(enchantText).join(', ')})`;
  if (o.named) return `my ${word} ${what}: only the owner may name an enchanted item for that`;
  return `my ${word} ${what}, and I never put an enchanted item on the table (the owner can name it exactly: slot <n>)`;
}

/** The slots of `name` carried (0..35), the unenchanted ones first. */
export function candidates(slots: readonly (ItemStack | null)[], name: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < Math.min(slots.length, 36); i++) if (slots[i]?.name === name && (slots[i]?.count ?? 0) > 0) out.push(i);
  return out.sort((a, b) => (slots[a]!.enchants?.length ?? 0) - (slots[b]!.enchants?.length ?? 0) || a - b);
}

/** Lapis carried loose. */
export function lapisCarried(slots: readonly (ItemStack | null)[]): number {
  let n = 0;
  for (let i = 0; i < Math.min(slots.length, 36); i++) if (slots[i]?.name === LAPIS) n += slots[i]!.count;
  return n;
}
