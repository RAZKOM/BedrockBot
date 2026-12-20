// docs/dev/home.md "Decision table": where each carried stack goes when the bot unloads
// at home. Pure: the inventory and the chest memory in, a list of (slot, count, chest) moves out; the
// home logistics (logistics.ts) walks, opens and deposits, then plans again with what it saw.
//
// Per stack, the first rule that has a chest with room wins (and a stack may be split over chests; decision 0166):
//   1. same     a chest that already holds this item (the one holding most of it first)
//   2. family   a chest of the item's family (families.ts): one whose label, own name or sign names the family first,
//               then the one holding the most of that family
//   3. empty    an empty chest that names no family (it becomes the family of what goes in)
//   4. any      any chest with room (one that names no family first, the chest of spares last): never left while room exists
// A chest with no free slot and no partial stack of the item is skipped. What fits nowhere is overflow:
// the logistics then fills an empty shulker box from the box chest with it.
//
// Never unloaded: food, armour, tools and weapons (anything with durability), totems, ender chests
// (`keepOnDropItems`, the same list `!drop items` keeps), the throwaway reserve (16 blocks of
// cobblestone / dirt / cobbled deepslate / netherrack in all, cobblestone first) and one empty shulker
// box (the stash step's). Further empty boxes go to the box chest (the chest holding the most boxes);
// full boxes (NBT `Items` not empty) go there too, or with `all` are listed for emptying.
//
// docs/dev/home.md "Boxing": boxes named `keepBoxName` (bot_loot) are kept and, when
// they hold items, listed for emptying (`emptyNamed`); with a named box carried no unnamed box is held back
// for the stash step. Rule 1 also counts what a chest's full boxes hold. When the chests holding an item
// cannot take what the bot carries of it and a spare empty box is known (carried, or in a chest), the plan
// starts with `box` steps: take up to 27 loose stacks of that item out of its chest, fill a spare box with
// them (topped up with the bot's own stacks), put the box back into that chest; the kinds with a home claim
// their room before the label / emptiest rules. The compaction (`compact`, crafting into blocks) is
// filled by its `compactPlanner` at the end and run by its `compactRunner` (logistics.ts doUnload).
//
// Fill steps (docs/dev/home.md "Full boxes from what the bot carries"): per stackable kind, what the bot has in all (loose,
// plus inside its bot_loot boxes; with `all` inside its other full boxes too, never the fireworks box), the reserve held
// back; every full box's worth (27 x maxStack) becomes a `fill` step: a spare filled with it and stored by the rules
// above (the chest holding the item, else labelled, else the emptiest one without spares; one free slot for the box).
// They come before the box steps; the remainder unloads loose.
//
// Tidy steps (`tidy`, docs/dev/home.md "Full boxes out of the chests"; the owner asked that a chest holding enough of one
// item to fill a shulker box get that box filled): a home chest holding 27 full stacks or more of one stackable item
// loose gets `box` steps with `tidy` set: 27 of its stacks into a spare, the full box back into that chest. Never a
// shulker box block, never the chest of spares (or one labelled for boxes); planned only on request (after the
// deposits of `!unload`, and by the idle chore), MAX_TIDY_STEPS at most, none once no spare is left.
//
// decision 0052; the owner reported harvested crops were never unloaded since the bot counted them as food: 
// crops that are food too (CROP_FOODS: carrots, potatoes, beetroots, melon slices, berries) are no longer kept whole.
// The food reserve (`foodReserve`, default 64 items) is filled by the best food carried: other food (cooked, bread,
// ...) is still never unloaded and counts first; the crops fill what it leaves, the best (nutrition + saturation)
// first; their surplus is unloaded like loot. Of each item the farm replants (wheat_seeds, beetroot_seeds, carrot,
// potato; farm/crops.ts SEEDS; Track FD1: cocoa beans and nether wart too, REPLANTS) `seedReserve` (default 32) stays for
// `!farm`; the rest of the seeds goes too. The farm's own deposit keeps the same (farm/farmer.ts keepBack).
//
// decision 0096, docs/dev/pve.md "Milk on hand": `milkKeep` (default 2) milk buckets stay (milkReserve, keep reason
// `milk_reserve`), and with fewer than that carried, the empty buckets that would refill the rest; further milk and
// empty buckets are unloaded like loot, so the unload and the milk stock never undo each other.
//
// decision 0097, docs/dev/flight-kit.md "Rockets on hand": the rockets are kept whole already (keepOnDropItems); of the
// materials one craft round to `fireworksKeep` (default 64) stays (materialsReserve, keep reason `rocket_reserve`):
// ceil(keep / 3) paper and gunpowder, and sugar cane for the paper that round lacks; the rest is unloaded like loot.
//
// Track K9 (decision 0121 addendum point 14, docs/flight.md "Upkeep by time"): with no fireworks box carried, the loose
// rockets beyond `fireworksKeep` are unloaded like loot (looseRocketKeep: the hotbar's stacks kept first); with a fireworks
// box, or `fireworksKeep` 0, every loose rocket stays as before. A live build carried 430 to 480 loose rockets (7 slots).
//
// decision 0108, docs/dev/flight-kit.md "An elytra on hand": an elytra is gear and stays, but a low spare (UnloadSlot.store,
// skills/supply/elytra.ts elytraToStore: not the one with the most uses, under 100 uses over its worn limit, no Mending)
// is unloaded like loot, so the elytra the stock rule swaps out do not fill the inventory; the best one never is.
//
// decision 0137, docs/dev/home.md "Junk is never stored": junk (skills/inventory/junk.ts junkOf: the keeper's junk
// list, mob gear no better than what the bot has and with no enchantment the kit uses, arrows and phantom membranes over
// their caps, what the chests hold counted first) is never moved, boxed or kept: it is listed in `junk` and the
// logistics drops it at the end of the unload.
import { keepOnDropItems } from '../../chat/commands-survival.ts';
import { materialsReserve, ROCKET } from '../fly/rockets.ts';
import { rocketHold } from '../items/upkeep.ts';
import { DEFAULT_THROWAWAY_MIN, THROWAWAY_BLOCKS } from '../survival/keeper.ts';
import { isShulkerBox, maxStackOf } from '../container/chest.ts';
import type { Vec3 } from '../../world/types.ts';
import { chestFamily, declaredFamily, FAMILY_NAMES, familyOf, familyStacks, type Family } from './families.ts';
import { BOX_SLOTS, MAX_BOX_STEPS, MAX_FILL_STEPS, MAX_TIDY_STEPS } from './boxing.ts';
import { ENCH_MENDING, maxDurability } from '../survival/tools.ts';
import { foodInfo } from '../survival/eat.ts';
import { REPLANTS } from '../farm/crops.ts';
import { armourSlotOf } from '../survival/armour.ts';
import { gearClass, gearRank, goldKept, junkOf, type JunkPick } from '../inventory/junk.ts';

import { plural } from '../../chat/style.ts';
/** One inventory slot as the planner sees it. */
export interface UnloadSlot {
  slot: number;
  name: string;
  count: number;
  /** Shulker boxes: slots used inside (NBT `Items`), 0 = empty. */
  boxUsed?: number;
  /** the flight kit's fireworks box (never unloaded, never the box chest's). */
  flightKit?: boolean;
  /** a box named `keepBoxName` (bot_loot): kept, emptied when it holds items. */
  named?: boolean;
  /** a box whose wire item is unknown (name, contents): kept, never a spare, never stored. */
  unknown?: boolean;
  /** Shulker boxes holding items: what they hold (NBT `Items`), for the fill steps. */
  boxItems?: Readonly<Record<string, number>>;
  /** decision 0108: a worn spare elytra (skills/supply/elytra.ts elytraToStore): unloaded like loot, though gear is kept. */
  store?: boolean;
  /** the uses spent and the enchantments (the junk rule judges mob gear by them). */
  damage?: number | undefined;
  enchants?: readonly { id: number; lvl?: number }[] | undefined;
}

/** A target container as the planner sees it (from the chest memory). */
export interface PlanChest {
  key: string;
  pos: Vec3;
  kind: string;
  label?: string | undefined;
  /** decision 0166: its own name or a sign on it (ChestRecord.sign). */
  sign?: string | undefined;
  free: number;
  contents: Readonly<Record<string, number>>;
  room: Readonly<Record<string, number>>;
  boxes: { empty: number; full: number };
  /** what the full boxes inside hold (rule 1 counts it; ChestRecord.inBoxes). */
  inBoxes?: Readonly<Record<string, number>> | undefined;
  /** Full stacks by item (ChestRecord.fullStacks): a tidy step needs 27 of one item. */
  fullStacks?: Readonly<Record<string, number>> | undefined;
}

/** decision 0166: same item, the item's family, an empty chest (it becomes that family's), any chest with room; boxes go with boxes. */
export type Rule = 'same' | 'family' | 'empty' | 'any' | 'boxes';

export interface UnloadMove {
  slot: number;
  name: string;
  count: number;
  /** PlanChest.key */
  to: string;
  rule: Rule;
}

export type KeepReason = 'kept' | 'reserve' | 'stash_box' | 'flight_kit' | 'named_box' | 'unknown_box' | 'food_reserve' | 'milk_reserve' | 'rocket_reserve' | 'build_box' | 'build_loose'; // flight_kit; named_box; food_reserve; milk_reserve; rocket_reserve; build_box, build_loose

/**
 * a step that makes room before the deposits.
 *   box      take `stacks` loose stacks of `item` out of chest `chest`, fill a spare box with them and
 *            `produce` stacks the bot carries, put the full box into `chest`; `spare`: `carried` or the
 *            key of the chest the empty box comes from
 */
export type UnloadStep =
  | { kind: 'box'; item: string; chest: string; stacks: number; produce: number; spare: string; tidy?: true }
  /** fill: a spare (`carried` or a chest key) filled with 27 full stacks of `item` (the loose ones first, then out of the carried boxes), stored in `chest` */
  | { kind: 'fill'; item: string; chest: string; spare: string };

export interface UnloadPlan {
  moves: UnloadMove[];
  /** What stays in the inventory on purpose, by name. */
  kept: { name: string; count: number; why: KeepReason }[];
  /** Unloadable items no chest has room for. */
  overflow: { slot: number; name: string; count: number }[];
  /** `all`: slots of full shulker boxes to empty into the chests. */
  fullBoxes: number[];
  /** The chest that holds the most shulker boxes (where boxes go and come from), if any. */
  boxChest: string | undefined;
  /** slots of named (bot_loot) boxes holding items: emptied into the inventory, kept. */
  emptyNamed: number[];
  /** steps before the deposits (fill, then box), in order. */
  steps: UnloadStep[];
  /** kinds whose chest is full and could not be boxed: `no_spare` (no empty box known), `boxes_full` (the chest holds no loose stack of it and no free slot for a box). */
  blocked: { item: string; chest: string; why: 'no_spare' | 'boxes_full' }[];
  /** kinds to compact 9 -> 1 into blocks (skills/craft/compact.ts) before the moves, when their chest fills up or overflows; `count` = items. */
  compact?: { kind: string; count: number }[];
  /** decision 0137: junk (skills/inventory/junk.ts junkOf): never moved into a chest, never kept; the logistics drops it. */
  junk: JunkPick[];
}

/** fills `UnloadPlan.compact` (installed by skills/craft/compact.ts `installCompactPlanner`); undefined = no compaction step. */
export let compactPlanner: ((slots: readonly UnloadSlot[], plan: UnloadPlan, chests: readonly PlanChest[]) => { kind: string; count: number }[]) | undefined;
export function setCompactPlanner(fn: typeof compactPlanner): void {
  compactPlanner = fn;
}
/**
 * runs the plan's `compact` steps (crafts the blocks; installed by chat/commands-craft.ts, reset when the task
 * stops). The unload job (logistics.ts doUnload, under its serial lock) calls it before the moves when installed and gets
 * the reply fragment back (`compacted 27 raw_iron into 3 raw_iron_block`), or undefined when nothing was compacted.
 */
export let compactRunner: ((steps: readonly { kind: string; count: number }[], cancelled: () => boolean) => Promise<string | undefined>) | undefined;
export function setCompactRunner(fn: typeof compactRunner): void {
  compactRunner = fn;
}

export interface PlanOptions {
  /** `!unload all`: full shulker boxes are emptied instead of stored. */
  all?: boolean;
  /** Throwaway blocks kept in all. Default 16 (DEFAULT_THROWAWAY_MIN). */
  reserve?: number;
  throwaway?: readonly string[];
  /** Keep one empty shulker box for the stash step. Default true. */
  keepBox?: boolean;
  /** Tie-break between equal chests: nearer to this point first. */
  origin?: Vec3;
  maxStack?: (name: string) => number;
  /** plan `box` steps (default true). */
  boxing?: boolean;
  /** box steps at most (default MAX_BOX_STEPS). */
  maxBoxSteps?: number;
  /** Fill steps (default: as `boxing`). */
  filling?: boolean;
  /** Fill steps at most (default MAX_FILL_STEPS). */
  maxFillSteps?: number;
  /** item kinds not to box (a box step for them failed in this run). */
  noBox?: ReadonlySet<string>;
  /** Tidy steps only (no fill or box steps for the bot's items): the chests' own full boxes' worth (default false). */
  tidy?: boolean;
  /**
   * decision 0090 decision 11: the spares job. Only the empty unnamed boxes beyond the stash step's one
   * move, and only into a chest of spares with room (`spareChestState`); everything else is kept (`kept`). A spare with
   * no such chest is overflow (kept by the bot).
   */
  spares?: boolean;
  /** Tidy steps at most (default MAX_TIDY_STEPS). */
  maxTidySteps?: number;
  /** Kinds held back this round (a fill put off until the other items are away): kept, not unloaded. */
  hold?: ReadonlySet<string>;
  /**
   * Track RF61 (Realm check 57): counts held back by kind (bare names), from the last slots of each kind like the
   * reserves and on top of them: what a `!get` just brought (chat/commands-home.ts `gotKeep`). The rest of the kind (the
   * bot's own surplus) and every other stack is planned as before.
   */
  holdCount?: ReadonlyMap<string, number>;
  /**
   * Track RF63: an item of the junk list the chests hold a stack's worth of (JUNK_STOCKED) is a stock of the owner's: stored,
   * not thrown. Default on; off for `!unload junk` (it empties the junk out of the chests on purpose).
   */
  stockedKept?: boolean;
  /**
   * Track RF46: empty boxes kept past the stash step's one (taken at home for a tidy step the deposits leave due at a far
   * chest; logistics.ts spareFirst): kept, not put back into the chest of spares.
   */
  keepSpares?: number;
  /**
   * Track RF49 (Realm check 45): empty boxes taken at home for a tidy step that never came (logistics.ts `sparesOwed`):
   * the spares job sends them back to the chest of spares, also when that leaves no box carried for the stash step (the
   * bot carried none before it took them), and they count as spares for its trigger (`unloadableStacks`). Before, the
   * stash step's rule kept the first one, and the bot carried an empty box out of the chest of spares for good.
   */
  returnSpares?: number;
  /** Tidy steps not to plan: `chestKey|item` (one failed while that chest's record stayed the same). */
  noTidy?: ReadonlySet<string>;
  /** Chests not to take a spare from (one refused while its record stayed the same). */
  noSpareFrom?: ReadonlySet<string>;
  /** Item kinds not to fill a box with (a fill step for them failed in this run). */
  noFill?: ReadonlySet<string>;
  /**
   * decision 0144: shulker box kinds a build that exists places (running, stopped, resumable): no box of them
   * is a spare (carried or in a chest, where the chest's empty boxes of them are not counted as spares) and none is kept
   * for the stash step. A box of them is the build's: nothing is put into it.
   */
  buildBoxes?: ReadonlySet<string>;
  /**
   * decision 0145: a build exists (running, stopped, resumable, refused after its plan): the items it uses and
   * those that count only while carried loose (materials.ts looseOnlyItems). Its loose-only items are never stored
   * (`build_loose`: a banner's colour is lost in a chest), and every carried unnamed box that is empty (its stow room) or
   * holds any of its items stays (`build_box`), never filled, boxed into or stored. On the Realm the idle chore after a
   * stopped build stored all 8 of its white boxes, full of build items, and its 3 banner stacks.
   */
  build?: { items: ReadonlySet<string>; loose: ReadonlySet<string> };
  /** The armour worn (names): carried pieces no better than it are unloaded (`gearKept`). */
  worn?: readonly string[];
  /** food items kept in all, the crops filling what the other food leaves (default DEFAULT_FOOD_RESERVE). */
  foodReserve?: number;
  /** of each seed the farm replants, this many kept (default DEFAULT_SEED_RESERVE). */
  seedReserve?: number;
  /** milk buckets kept (`milkKeep`, default DEFAULT_MILK_KEEP) and the empty buckets that refill the rest (`milkReserve`). */
  milkKeep?: number;
  /** the rockets kept (`fireworksKeep`, default 64): the paper, gunpowder and sugar cane of one craft round kept (`materialsReserve`). */
  fireworksKeep?: number;
  /** the name junk list (default DEFAULT_JUNK). */
  junk?: readonly string[];
  /** `keepMobGear`: mob gear is never junk. */
  keepMobGear?: boolean;
  /** Track BK2: `mobBow` is on: no arrow is junk (junk.ts bowGear); those the bow's gear does not keep are stored. */
  bowGear?: boolean;
  /** never junk (a running build's bill, a `!get`'s item). */
  protect?: readonly string[];
  /** decision 0166: gear slots that are never spare (a tool kept for mending, what a running build carries for itself; `mobBow`'s arrows, Track BW3): never junk, never unloaded, said with the kept. */
  keepGear?: ReadonlySet<number>;
  /**
   * Track RF36 (skills/inventory/owned.ts): gear slots of the bot's own (not picked up as loot): never junk, but stored or
   * kept as any gear (the emergency kit's armour stored after a re-kit, for the vault's next fill).
   */
  ownedGear?: ReadonlySet<number>;
}

/** crops that are food too: kept only within the food reserve (see the file comment). */
export const CROP_FOODS: ReadonlySet<string> = new Set(['carrot', 'potato', 'beetroot', 'melon_slice', 'sweet_berries', 'glow_berries']);
export const DEFAULT_FOOD_RESERVE = 64;
export const DEFAULT_SEED_RESERVE = 32;
/** decision 0096: milk buckets kept on hand by default (`milkKeep`). */
export const DEFAULT_MILK_KEEP = 2;

/**
 * decision 0096: what stays of the milk: `keep` milk buckets, and empty buckets for the milk missing to `keep` (a cow
 * refills them; `!milk`, autoMilk). The rest is unloaded like loot. A milk bucket does not stack; empty buckets stack to 16.
 */
export function milkReserve(slots: readonly { name: string; count: number }[], keep = DEFAULT_MILK_KEEP): Map<string, number> {
  let milk = 0;
  let empty = 0;
  for (const s of slots) {
    const n = bareName(s.name);
    if (s.count <= 0) continue;
    if (n === 'milk_bucket') milk += s.count;
    else if (n === 'bucket') empty += s.count;
  }
  const out = new Map<string, number>();
  const k = Math.max(0, Math.floor(keep));
  const m = Math.min(milk, k);
  if (m > 0) out.set('milk_bucket', m);
  const e = Math.min(empty, k - m);
  if (e > 0) out.set('bucket', e);
  return out;
}

const bareName = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/**
 * of each crop kind, how many stay: the food reserve's share (the other food carried counts first, then the
 * crops by food value) or the seed reserve of a seed the farm plants, whichever is more.
 */
export function cropReserve(slots: readonly { name: string; count: number }[], food = DEFAULT_FOOD_RESERVE, seeds = DEFAULT_SEED_RESERVE): Map<string, number> {
  const have = new Map<string, number>();
  let other = 0;
  for (const s of slots) {
    const n = bareName(s.name);
    if (s.count <= 0 || isShulkerBox(n)) continue;
    if (CROP_FOODS.has(n) || REPLANTS.has(n)) have.set(n, (have.get(n) ?? 0) + s.count);
    else {
      const f = foodInfo(n);
      if (f && !f.bad) other += s.count;
    }
  }
  const out = new Map<string, number>();
  let budget = Math.max(0, food - other);
  const value = (n: string): number => (foodInfo(n)?.nutrition ?? 0) + (foodInfo(n)?.saturation ?? 0);
  for (const n of [...have.keys()].filter((k) => CROP_FOODS.has(k)).sort((a, b) => value(b) - value(a) || a.localeCompare(b))) {
    const k = Math.min(have.get(n)!, budget);
    budget -= k;
    if (k > 0) out.set(n, k);
  }
  for (const n of have.keys()) {
    const k = REPLANTS.has(n) ? Math.max(out.get(n) ?? 0, Math.min(have.get(n)!, seeds)) : 0;
    if (k > 0) out.set(n, k);
  }
  return out;
}

// the gear classes and ranks (gearClass, gearRank, UNUSED_GEAR) live with the junk rule (skills/inventory/junk.ts),
// which judges mob gear by them
export { UNUSED_GEAR } from '../inventory/junk.ts';

/** Track RF12 (W12): the Lure enchantment's id (the rod the unload keeps). */
const ENCH_LURE = 24;
/** Track RF42: the Silk Touch enchantment's id (the pickaxe the unload keeps; skills/home/ender.ts isSilkPickaxe). */
const ENCH_SILK = 16;

/**
 * Track RF42 (Realm check 40): of the Silk Touch pickaxes carried, the one the bot keeps as kit (its slot), or undefined.
 * Only a Silk Touch pickaxe picks the bot's ender chest up again (skills/home/ender.ts), so one always stays carried,
 * whatever else it carries: on the Realm the idle unload stored the diamond one (a netherite pickaxe outranked it)
 * and left the bot with its carried ender chest and nothing to pick it up with. Of several, the most uses left first
 * (it is rarely dug with: the dig's last choice), then the lowest slot.
 */
export function silkKept(slots: readonly { slot: number; name: string; count: number; damage?: number | undefined; enchants?: readonly { id: number; lvl?: number }[] | undefined }[]): number | undefined {
  const strip = (x: string) => (x.startsWith('minecraft:') ? x.slice(10) : x);
  const left = (s: (typeof slots)[number]): number => (maxDurability(strip(s.name)) ?? 0) - (s.damage ?? 0);
  const silk = slots.filter((s) => s.count > 0 && s.slot >= 0 && s.slot < 36 && strip(s.name).endsWith('_pickaxe') && (s.enchants ?? []).some((e) => e.id === ENCH_SILK && (e.lvl ?? 1) > 0));
  return [...silk].sort((a, b) => left(b) - left(a) || a.slot - b.slot)[0]?.slot;
}

/** Items with durability or armour: kept by `!unload` only when `gearKept` keeps their slot. */
export function isGear(name: string): boolean {
  const n = name.startsWith('minecraft:') ? name.slice(10) : name;
  return maxDurability(n) !== undefined || armourSlotOf(n) !== undefined;
}

/**
 * The gear slots `!unload` keeps: per class (each armour slot, each tool kind, shield, shears, elytra ...) the
 * carried pieces of the best rank among those carried and the armour worn (spares of that rank stay too);
 * worse pieces and `UNUSED_GEAR` are unloaded (2026-10-31 Realm: leather and gold armour, bows and an iron
 * sword stayed with a bot in full netherite). Decision 0166: a piece that is never spare stays too: one with Mending (it
 * is mended while carried) and the `keep` slots (a tool kept for mending, what a running build carries for itself).
 * RC16: one golden armour piece while none is worn (junk.ts `goldKept`: the Nether trip's gold, carried). Track RF42: one
 * Silk Touch pickaxe (`silkKept`), whatever pickaxe outranks it.
 */
export function gearKept(slots: readonly { slot: number; name: string; count: number; damage?: number | undefined; enchants?: readonly { id: number; lvl?: number }[] | undefined }[], worn: readonly string[] = [], keep?: ReadonlySet<number>): Set<number> {
  const best = new Map<string, number>();
  const strip = (x: string) => (x.startsWith('minecraft:') ? x.slice(10) : x);
  for (const name of [...worn, ...slots.filter((s) => s.count > 0).map((s) => s.name)].map(strip)) {
    const c = gearClass(name);
    if (c !== undefined) best.set(c, Math.max(best.get(c) ?? -1, gearRank(name)));
  }
  const out = new Set<number>();
  for (const s of slots) {
    const n = strip(s.name);
    const c = gearClass(n);
    if (s.count > 0 && c !== undefined && gearRank(n) >= best.get(c)!) out.add(s.slot);
    else if (s.count > 0 && (keep?.has(s.slot) || s.enchants?.some((e) => e.id === ENCH_MENDING))) out.add(s.slot);
  }
  // Track RF12 (W12): the best fishing rod carried stays (the mend chore fishes with it): the most Lure, then Mending, then
  // the most uses left. On the live world the unload stored the Lure III rod and kept a fished plain one with Mending
  const rods = slots.filter((s) => s.count > 0 && strip(s.name) === 'fishing_rod');
  const lvl = (s: (typeof slots)[number], id: number): number => s.enchants?.find((e) => e.id === id)?.lvl ?? (s.enchants?.some((e) => e.id === id) ? 1 : 0);
  const rod = [...rods].sort((a, b) => lvl(b, ENCH_LURE) - lvl(a, ENCH_LURE) || lvl(b, ENCH_MENDING) - lvl(a, ENCH_MENDING) || (a.damage ?? 0) - (b.damage ?? 0) || a.slot - b.slot)[0];
  if (rod) out.add(rod.slot);
  // Track RF42: one Silk Touch pickaxe always stays (the bot's ender chest is picked up with it alone)
  const silk = silkKept(slots);
  if (silk !== undefined) out.add(silk);
  // RC16 fault 3: one golden armour piece carried stays while none is worn (the Nether trip wears it: junk.ts goldKept)
  const gold = goldKept(slots.filter((s) => s.slot >= 0 && s.slot < 36), worn.map((name) => ({ name })));
  if (gold !== undefined) out.add(gold);
  return out;
}

interface SimChest {
  c: PlanChest;
  free: number;
  room: Record<string, number>;
  contents: Record<string, number>;
  boxes: number;
  inBoxes: Record<string, number>;
  empties: number;
}

/**
 * Track K9: the loose rockets each slot keeps when only `fireworksKeep` of them stay: no fireworks box carried and
 * `fireworksKeep` over 0 (skills/items/upkeep.ts rocketHold: the hotbar's first). Empty: every loose rocket is kept.
 */
export function looseRocketKeep(slots: readonly UnloadSlot[], fireworksKeep: number | undefined): Map<number, number> {
  if (!fireworksKeep || fireworksKeep <= 0 || slots.some((s) => s.flightKit && isShulkerBox(s.name) && s.count > 0)) return new Map();
  return rocketHold(
    slots.filter((s) => bareName(s.name) === ROCKET && s.count > 0).map((s) => ({ slot: s.slot, count: s.count })),
    fireworksKeep,
  );
}

/** Why an item is never unloaded (`keepOnDropItems`), without the shulker boxes (handled apart). */
export function keptItem(name: string): boolean {
  return !isShulkerBox(name) && keepOnDropItems(name) && !CROP_FOODS.has(bareName(name)); // crops: the food reserve (cropReserve)
}

/** Throwaway reserve per kind: `reserve` in all, the kinds in THROWAWAY_BLOCKS order (cobblestone first). */
export function reserveByKind(slots: readonly UnloadSlot[], reserve = DEFAULT_THROWAWAY_MIN, kinds: readonly string[] = THROWAWAY_BLOCKS): Map<string, number> {
  const out = new Map<string, number>();
  let left = reserve;
  for (const k of kinds) {
    if (left <= 0) break;
    const have = slots.filter((s) => s.name === k).reduce((a, s) => a + s.count, 0);
    const r = Math.min(have, left);
    if (r > 0) out.set(k, r);
    left -= r;
  }
  return out;
}

/**
 * what the unload holds back of each kind: the throwaway reserve (`reserveByKind`) and the crop / seed reserve
 * (`cropReserve`); `all` sums them. The one rule for the planner and the logistics' box and fill steps (they must not pack
 * what the plan keeps).
 */
export function heldBack(slots: readonly UnloadSlot[], opts: Pick<PlanOptions, 'reserve' | 'throwaway' | 'foodReserve' | 'seedReserve' | 'milkKeep' | 'fireworksKeep'> = {}): { throwaway: Map<string, number>; crops: Map<string, number>; milk: Map<string, number>; rockets: Map<string, number>; all: Map<string, number> } {
  const throwaway = reserveByKind(slots, opts.reserve ?? DEFAULT_THROWAWAY_MIN, opts.throwaway ?? THROWAWAY_BLOCKS);
  const crops = cropReserve(slots, opts.foodReserve, opts.seedReserve);
  const milk = milkReserve(slots, opts.milkKeep);
  const rockets = materialsReserve(slots, opts.fireworksKeep); // paper, gunpowder, sugar cane for one craft round
  const all = new Map(throwaway);
  for (const [k, v] of crops) all.set(k, (all.get(k) ?? 0) + v);
  for (const [k, v] of milk) all.set(k, (all.get(k) ?? 0) + v);
  for (const [k, v] of rockets) all.set(k, (all.get(k) ?? 0) + v);
  return { throwaway, crops, milk, rockets, all };
}

function capacity(s: SimChest, name: string, max: number): number {
  return (s.room[name] ?? 0) + s.free * max;
}

function put(s: SimChest, name: string, n: number, max: number): void {
  const fromRoom = Math.min(s.room[name] ?? 0, n);
  if (fromRoom > 0) s.room[name] = (s.room[name] ?? 0) - fromRoom;
  const rest = n - fromRoom;
  if (rest > 0) {
    const slots = Math.ceil(rest / max);
    s.free -= slots;
    s.room[name] = (s.room[name] ?? 0) + slots * max - rest;
  }
  s.contents[name] = (s.contents[name] ?? 0) + n;
}

const dist = (c: PlanChest, o: Vec3 | undefined): number => (o ? Math.hypot(c.pos.x + 0.5 - o.x, c.pos.y + 0.5 - o.y, c.pos.z + 0.5 - o.z) : 0);

/**
 * Track RF44 (Realm check 41): one stack or less of an item goes to a chest within UNLOAD_NEAR of the bot by the rules
 * but the last (one holding it, one of its family, an empty one), before a farther one: on the Realm the idle unload
 * walked 81 blocks to the field's chest (the one holding the most carrots) to store 32, and 77 back. More than a stack
 * goes by the rules alone (the chest holding the most of it).
 */
export const UNLOAD_NEAR = 16;

function pickNear(sims: readonly SimChest[], name: string, max: number, origin: Vec3): { s: SimChest; rule: Rule } | undefined {
  const near = sims.filter((x) => capacity(x, name, max) > 0 && !isShulkerBox(x.c.kind) && dist(x.c, origin) <= UNLOAD_NEAR);
  if (near.length === 0) return undefined;
  const t = placeIn(near, name, origin, 'unload');
  return t && t.rule !== 'any' ? t : undefined;
}

/** Pick the target for `name` by the rules; undefined when no chest has room. */
function pick(sims: readonly SimChest[], name: string, max: number, origin: Vec3 | undefined, boxUsed?: number, mode: 'unload' | 'sort' = 'unload'): { s: SimChest; rule: Rule } | undefined {
  const box = isShulkerBox(name);
  const open = sims.filter((s) => capacity(s, name, max) > 0 && !(box && isShulkerBox(s.c.kind)));
  const near = (a: SimChest, b: SimChest) => dist(a.c, origin) - dist(b.c, origin);
  if (box) {
    // a box goes with boxes of the same state: empty boxes to the chest holding empty boxes, full ones to the chest holding
    // full ones (the owner: a chest of empty shulkers is not a chest of sand-filled shulkers, even when the box colours match)
    const full = (boxUsed ?? 0) > 0;
    const alike = open.filter((s) => (full ? s.c.boxes.full : s.c.boxes.empty) > 0).sort((a, b) => (full ? b.c.boxes.full - a.c.boxes.full : b.c.boxes.empty - a.c.boxes.empty) || near(a, b));
    if (alike[0]) return { s: alike[0], rule: 'boxes' };
  }
  return placeIn(open, name, origin, mode);
}

/** A sim's family now (what it names, else what it holds: an empty chest filled in the plan takes the family of what went in). */
const simFamily = (s: SimChest): Family | undefined => chestFamily({ label: s.c.label, sign: s.c.sign, contents: s.contents, inBoxes: s.inBoxes });
/** Nothing in it, no family named on it, not the chest of spares. */
const isEmptySim = (s: SimChest): boolean => Object.values(s.contents).every((v) => v <= 0) && Object.values(s.inBoxes).every((v) => v <= 0) && declaredFamily(s.c) === undefined && !isSpareChest(s.c);

/**
 * decision 0166: the rules among the containers with room (`open`): the same item, the item's family, an empty one, any
 * one (`unload` only: a stack is never left while room exists; a chest of no family first, the chest of spares last).
 * `sort` (`!chests sort`): the same item only in a chest of the item's family, no `any`.
 */
function placeIn(open: readonly SimChest[], name: string, origin: Vec3 | undefined, mode: 'unload' | 'sort'): { s: SimChest; rule: Rule } | undefined {
  const near = (a: SimChest, b: SimChest) => dist(a.c, origin) - dist(b.c, origin);
  const fam = familyOf(name);
  const held = (s: SimChest) => (s.contents[name] ?? 0) + (s.inBoxes[name] ?? 0); // the boxes' contents count
  const same = open.filter((s) => held(s) > 0 && (mode === 'unload' || simFamily(s) === fam)).sort((a, b) => held(b) - held(a) || near(a, b));
  if (same[0]) return { s: same[0], rule: 'same' };
  // a chest that names the family first, then the one holding the most of it
  const ofFam = (s: SimChest): number => familyStacks(s.contents, s.inBoxes).get(fam) ?? 0;
  const family = open.filter((s) => !isSpareChest(s.c) && simFamily(s) === fam).sort((a, b) => Number(declaredFamily(b.c) === fam) - Number(declaredFamily(a.c) === fam) || ofFam(b) - ofFam(a) || b.free - a.free || near(a, b));
  if (family[0]) return { s: family[0], rule: 'family' };
  const empty = open.filter(isEmptySim).sort((a, b) => b.free - a.free || near(a, b));
  if (empty[0]) return { s: empty[0], rule: 'empty' };
  if (mode === 'sort') return undefined;
  const any = [...open].sort((a, b) => Number(isSpareChest(a.c)) - Number(isSpareChest(b.c)) || Number(declaredFamily(a.c) !== undefined) - Number(declaredFamily(b.c) !== undefined) || b.free - a.free || near(a, b));
  if (any[0]) return { s: any[0], rule: 'any' };
  return undefined;
}

/**
 * decision 0145: a carried box that is a build's while the build exists: unnamed, known, not the fireworks
 * box, and empty (the build's stow room) or holding any of its items.
 */
export function buildCarried(s: Pick<UnloadSlot, 'name' | 'count' | 'named' | 'flightKit' | 'unknown' | 'boxUsed' | 'boxItems'>, build: PlanOptions['build']): boolean {
  if (!build || s.count <= 0 || !isShulkerBox(s.name) || s.named || s.flightKit || s.unknown) return false;
  if ((s.boxUsed ?? 0) === 0) return true;
  return Object.keys(s.boxItems ?? {}).some((k) => build.items.has(bareName(k)) || build.loose.has(bareName(k)));
}

/** The plan for one unload (see the file comment). */
export function planUnload(slots: readonly UnloadSlot[], chests: readonly PlanChest[], opts0: PlanOptions = {}): UnloadPlan {
  // (a build's loose-only items are never filled into a box or boxed either)
  const loose = opts0.build?.loose;
  const opts: PlanOptions = loose?.size ? { ...opts0, noBox: new Set([...(opts0.noBox ?? []), ...loose]), noFill: new Set([...(opts0.noFill ?? []), ...loose]) } : opts0;
  const maxOf = opts.maxStack ?? maxStackOf;
  const gear = gearKept(slots, opts.worn, opts.keepGear);
  // (a chest's boxes of a kind the build places are none of its spares: every one of them is taken off the empties)
  const buildBoxes = (c: PlanChest): number => [...(opts.buildBoxes ?? [])].reduce((a, k) => a + (c.contents[k] ?? 0), 0);
  const sims: SimChest[] = chests.map((c) => ({ c, free: c.free, room: { ...c.room }, contents: { ...c.contents }, boxes: c.boxes.empty + c.boxes.full, inBoxes: { ...(c.inBoxes ?? {}) }, empties: Math.max(0, c.boxes.empty - buildBoxes(c)) }));
  const plan: UnloadPlan = { moves: [], kept: [], overflow: [], fullBoxes: [], boxChest: undefined, emptyNamed: [], steps: [], blocked: [], junk: [] };
  const keep = (name: string, count: number, why: KeepReason) => {
    // Track RF39: nothing kept is no entry (a claimed kind whose stack the reserve held already read `0 cobblestone`)
    if (count <= 0) return;
    const k = plan.kept.find((x) => x.name === name && x.why === why);
    if (k) k.count += count;
    else plan.kept.push({ name, count, why });
  };
  const move = (slot: number, name: string, count: number, to: string, rule: Rule) => {
    const m = plan.moves.find((x) => x.slot === slot && x.to === to && x.name === name);
    if (m) m.count += count;
    else plan.moves.push({ slot, name, count, to, rule });
  };
  // the box chest: most shulker boxes inside (a box placed as a block is never one)
  const boxSims = sims.filter((s) => s.boxes > 0 && !isShulkerBox(s.c.kind)).sort((a, b) => b.boxes - a.boxes || dist(a.c, opts.origin) - dist(b.c, opts.origin));
  plan.boxChest = boxSims[0]?.c.key;
  const toBoxChest = (slot: number, name: string, items?: Readonly<Record<string, number>>): void => {
    // a full box of one kind goes where a full box of that kind goes (its chest, else labelled, else the emptiest one
    // without spares), never into the chest of empty boxes unless no other has room
    const kinds = Object.keys(items ?? {});
    const own = kinds.length === 1 ? fillTarget(sims, kinds[0]!, opts.origin) : undefined;
    const target = own ?? [...boxSims, ...sims.filter((s) => !isShulkerBox(s.c.kind) && !boxSims.includes(s)).sort((a, b) => b.free - a.free || dist(a.c, opts.origin) - dist(b.c, opts.origin))].find((s) => s.free > 0);
    if (!target) {
      plan.overflow.push({ slot, name, count: 1 });
      return;
    }
    target.free--;
    target.boxes++;
    target.contents[name] = (target.contents[name] ?? 0) + 1;
    move(slot, name, 1, target.c.key, 'boxes');
  };

  const held = heldBack(slots, opts); // shared with the logistics' box and fill steps
  const reserve = held.throwaway;
  // hold the reserve back from the last slots of each kind
  const movable = new Map<number, number>();
  for (const s of slots) movable.set(s.slot, s.count);
  for (const [kind, r] of reserve) {
    let hold = r;
    for (const s of [...slots].filter((x) => x.name === kind).sort((a, b) => b.slot - a.slot)) {
      if (hold <= 0) break;
      const h = Math.min(hold, s.count);
      movable.set(s.slot, s.count - h);
      hold -= h;
    }
    keep(kind, r, 'reserve');
  }
  // the food reserve's crops and the farm's seeds, held back the same way
  for (const [kind, r] of held.crops) {
    let hold = r;
    for (const s of [...slots].filter((x) => bareName(x.name) === kind).sort((a, b) => b.slot - a.slot)) {
      if (hold <= 0) break;
      const h = Math.min(hold, movable.get(s.slot) ?? s.count);
      movable.set(s.slot, (movable.get(s.slot) ?? s.count) - h);
      hold -= h;
    }
    if (r - hold > 0) keep(kind, r - hold, 'food_reserve');
  }
  // the milk on hand and the empty buckets that refill it, held back the same way
  for (const [kind, r] of held.milk) {
    let hold = r;
    for (const s of [...slots].filter((x) => bareName(x.name) === kind).sort((a, b) => b.slot - a.slot)) {
      if (hold <= 0) break;
      const h = Math.min(hold, movable.get(s.slot) ?? s.count);
      movable.set(s.slot, (movable.get(s.slot) ?? s.count) - h);
      hold -= h;
    }
    if (r - hold > 0) keep(kind, r - hold, 'milk_reserve');
  }
  // the rocket materials of one craft round to fireworksKeep, held back the same way
  for (const [kind, r] of held.rockets) {
    let hold = r;
    for (const s of [...slots].filter((x) => bareName(x.name) === kind).sort((a, b) => b.slot - a.slot)) {
      if (hold <= 0) break;
      const h = Math.min(hold, movable.get(s.slot) ?? s.count);
      movable.set(s.slot, (movable.get(s.slot) ?? s.count) - h);
      hold -= h;
    }
    if (r - hold > 0) keep(kind, r - hold, 'rocket_reserve');
  }
  // Track RF61: what a `!get` just brought, held back the same way (on top of the reserves: the get's count is the owner's)
  for (const [kind, r] of opts.holdCount ?? []) {
    let hold = r;
    for (const s of [...slots].filter((x) => bareName(x.name) === kind).sort((a, b) => b.slot - a.slot)) {
      if (hold <= 0) break;
      const h = Math.min(hold, movable.get(s.slot) ?? s.count);
      movable.set(s.slot, (movable.get(s.slot) ?? s.count) - h);
      hold -= h;
    }
    if (r - hold > 0) keep(kind, r - hold, 'kept');
  }
  // decision 0137: junk is never stored: planned as drops (plan.junk), held out of every move, box and fill step;
  // the capped items (arrows, phantom membranes) count what the chests hold first
  const junkSlots = new Set<number>();
  if (!opts.spares) {
    const stored: Record<string, number> = {};
    for (const c of chests) for (const src of [c.contents, c.inBoxes ?? {}]) for (const [k, v] of Object.entries(src)) stored[k] = (stored[k] ?? 0) + v;
    // decision 0166: what the carried boxes hold is what the bot has too
    const boxed: Record<string, number> = {};
    for (const sl of slots) for (const [k, v] of Object.entries(sl.boxItems ?? {})) boxed[k] = (boxed[k] ?? 0) + v;
    plan.junk = junkOf(
      slots.filter((s) => s.count > 0 && !isShulkerBox(s.name) && !s.flightKit),
      { ...(opts.junk ? { junk: opts.junk } : {}), ...(opts.worn ? { worn: opts.worn } : {}), ...(opts.keepMobGear ? { keepMobGear: true } : {}), ...(opts.bowGear ? { bowGear: true } : {}), ...(opts.protect ? { protect: opts.protect } : {}), ...(opts.keepGear || opts.ownedGear ? { keep: new Set([...(opts.keepGear ?? []), ...(opts.ownedGear ?? [])]) } : {}), stored, boxed, stockedKept: opts.stockedKept !== false },
    );
    for (const j of plan.junk) {
      const s = slots.find((x) => x.slot === j.slot);
      movable.set(j.slot, Math.max(0, (movable.get(j.slot) ?? s?.count ?? 0) - j.count));
      if (j.count >= (s?.count ?? 0)) junkSlots.add(j.slot);
    }
  }

  // a named box carried serves the stash step: no unnamed box is held back for it
  let boxKept = !(opts.keepBox ?? true) || slots.some((s) => s.named && !s.flightKit && s.count > 0);
  const buildBox = (name: string): boolean => opts.buildBoxes?.has(name.replace(/^minecraft:/, '')) ?? false;
  // while a build exists, the carried boxes that are its stow room or hold its items are its own
  const ofBuild = (s: UnloadSlot): boolean => buildCarried(s, opts.build);
  const spareSlots = slots.filter((s) => isShulkerBox(s.name) && !s.named && !s.flightKit && !s.unknown && (s.boxUsed ?? 0) === 0 && s.count > 0 && !buildBox(s.name) && !ofBuild(s)).sort((a, b) => a.slot - b.slot);
  // (Track RF46: a box taken for a tidy step to come serves it, the stash step's one too: one stays empty after it)
  const carriedSpares = (boxKept || (opts.keepSpares ?? 0) > 0 ? spareSlots : spareSlots.slice(1)).map((s) => s.slot);
  const usedSpares = new Set<number>();
  let sparesKept = 0; // (Track RF46)
  if (opts.spares) return planSpares(slots, sims, spareSlots, boxKept || owedAll(spareSlots.length, opts.returnSpares), plan, keep, move, opts.origin);
  if (!opts.tidy && (opts.filling ?? opts.boxing ?? true)) planFillSteps(slots, sims, movable, carriedSpares, usedSpares, plan, opts, maxOf);
  if (opts.tidy) planTidySteps(sims, carriedSpares, usedSpares, plan, opts, maxOf);
  else if (opts.boxing ?? true) planBoxSteps(slots, sims, movable, carriedSpares, usedSpares, plan, opts, maxOf);
  const rocketKeep = looseRocketKeep(slots, opts.fireworksKeep); // Track K9
  // kinds with a home (rule 1) claim their room first
  const home = (name: string) => sims.some((x) => (x.contents[name] ?? 0) + (x.inBoxes[name] ?? 0) > 0);
  for (const s of [...slots].sort((a, b) => Number(!home(a.name)) - Number(!home(b.name)) || a.slot - b.slot)) {
    if (s.count <= 0) continue;
    if (s.flightKit) {
      keep(s.name, s.count, 'flight_kit'); // the fireworks box stays with the bot
      continue;
    }
    if (s.unknown && isShulkerBox(s.name)) {
      keep(s.name, 1, 'unknown_box'); // name and contents unknown: it stays
      continue;
    }
    if (s.named && isShulkerBox(s.name)) {
      keep(s.name, 1, 'named_box'); // the bot's own box stays; its items are unloaded after emptying it
      if ((s.boxUsed ?? 0) > 0) plan.emptyNamed.push(s.slot);
      continue;
    }
    if (usedSpares.has(s.slot)) continue; // a spare a box or fill step fills
    if (junkSlots.has(s.slot)) continue; // dropped, never stored nor kept
    // decision 0145: a build's boxes (its stow room, its items) and its loose-only items stay with the bot
    if (ofBuild(s)) {
      keep(s.name, 1, 'build_box');
      continue;
    }
    if (opts.build?.loose.has(bareName(s.name))) {
      keep(s.name, movable.get(s.slot) ?? s.count, 'build_loose'); // (the milk reserve's share counted there)
      continue;
    }
    if (isShulkerBox(s.name)) {
      if ((s.boxUsed ?? 0) > 0) {
        if (opts.all) plan.fullBoxes.push(s.slot);
        else toBoxChest(s.slot, s.name, s.boxItems);
        continue;
      }
      if (!boxKept && !buildBox(s.name)) {
        boxKept = true;
        keep(s.name, 1, 'stash_box');
        continue;
      }
      if (sparesKept < (opts.keepSpares ?? 0) && !buildBox(s.name)) {
        sparesKept++; // (Track RF46: for the tidy step to come)
        keep(s.name, 1, 'kept');
        continue;
      }
      toBoxChest(s.slot, s.name);
      continue;
    }
    if (opts.hold?.has(s.name)) {
      keep(s.name, movable.get(s.slot) ?? s.count, 'kept');
      continue;
    }
    const rk = rocketKeep.get(s.slot); // Track K9: no fireworks box: the rockets over fireworksKeep go like loot
    if (rk !== undefined && rk < s.count) {
      if (rk > 0) keep(s.name, rk, 'kept');
      movable.set(s.slot, s.count - rk);
    } else if (keptItem(s.name) && !s.store && (!isGear(s.name) || gear.has(s.slot))) {
      keep(s.name, s.count, 'kept');
      continue;
    } else if (opts.keepGear?.has(s.slot) && !s.store) {
      // Track BW3: a kept slot that is no gear stays and is said with the kept (`mobBow`: the bow's arrows; RC18's line
      // listed the bow and left out its 53 arrows)
      keep(s.name, movable.get(s.slot) ?? s.count, 'kept');
      continue;
    }
    let left = movable.get(s.slot) ?? s.count;
    const max = maxOf(s.name);
    const small = opts.origin !== undefined && slots.filter((x) => x.name === s.name).reduce((a, x) => a + (movable.get(x.slot) ?? x.count), 0) <= max;
    while (left > 0) {
      const t = (small ? pickNear(sims, s.name, max, opts.origin!) : undefined) ?? pick(sims, s.name, max, opts.origin, s.boxUsed);
      if (!t) {
        plan.overflow.push({ slot: s.slot, name: s.name, count: left });
        break;
      }
      const n = Math.min(left, capacity(t.s, s.name, max));
      put(t.s, s.name, n, max);
      move(s.slot, s.name, n, t.s.c.key, t.rule);
      left -= n;
    }
  }
  const compact = compactPlanner?.(slots, plan, chests); // the compaction step
  if (compact?.length) plan.compact = compact;
  return plan;
}

/**
 * Stacks of unloadable items carried (the autoUnload trigger counts these) and full shulker boxes. `spares`, the
 * empty unnamed boxes the unload sends back to the chest of spares (all but the stash step's one), and `free`, the free
 * inventory slots (the chore's slot trigger: tasks/process/unload.ts).
 */
export function unloadableStacks(slots: readonly UnloadSlot[], opts: Pick<PlanOptions, 'reserve' | 'throwaway' | 'foodReserve' | 'seedReserve' | 'milkKeep' | 'fireworksKeep' | 'junk' | 'worn' | 'keepMobGear' | 'bowGear' | 'protect' | 'build' | 'returnSpares' | 'holdCount'> & { dropsJunk?: boolean } = {}): { stacks: number; fullBoxes: number; spares: number; free: number } {
  const { dropsJunk, returnSpares, ...rest } = opts;
  // (Track RF49: boxes owed back to the chest of spares count as spares, the stash step's one included)
  const owed = returnSpares !== undefined && returnSpares > 0;
  const plan = planUnload(slots, [], { ...rest, keepBox: !owed || !owedAll(slots.filter((s) => isShulkerBox(s.name) && !s.named && !s.flightKit && !s.unknown && (s.boxUsed ?? 0) === 0 && s.count > 0 && !buildCarried(s, rest.build)).length, returnSpares), boxing: false });
  // the junk the unload drops counts like a stack it puts away (`dropsJunk`: a dropper is wired)
  const stacks = new Set([...plan.overflow.filter((o) => !isShulkerBox(o.name)).map((o) => o.slot), ...(dropsJunk ? plan.junk.map((j) => j.slot) : [])]).size;
  const fullBoxes = slots.filter((s) => isShulkerBox(s.name) && (s.boxUsed ?? 0) > 0 && !s.flightKit && !buildCarried(s, opts.build)).length; // not the fireworks box; nor a build's
  const bySlot = new Map(slots.map((s) => [s.slot, s]));
  const spares = plan.overflow.filter((o) => isShulkerBox(o.name) && (bySlot.get(o.slot)?.boxUsed ?? 0) === 0).length;
  const free = 36 - new Set(slots.filter((s) => s.count > 0 && s.slot >= 0 && s.slot < 36).map((s) => s.slot)).size;
  return { stacks, fullBoxes, spares, free };
}

/**
 * Track RF8 (W12): the carried boxes an unload empties into the inventory and the stacks they hold: the named (bot_loot)
 * boxes holding something always, with `all` every other box holding something too; never the fireworks box (the order of
 * HomeLogistics emptyFullBoxes / emptyNextBox). `!unload all` said `unloading 5 stacks` and ended `24 stacks` (19 out of
 * the box the stash step filled).
 */
export function boxesToEmpty(slots: readonly UnloadSlot[], all: boolean): { boxes: number; stacks: number } {
  const b = slots.filter((s) => isShulkerBox(s.name) && s.count > 0 && !s.flightKit && !s.unknown && (s.boxUsed ?? 0) > 0 && (s.named === true || all));
  return { boxes: b.length, stacks: b.reduce((a, s) => a + (s.boxUsed ?? 0), 0) };
}

/**
 * Track RF9 (W11): the inventory as it is once the boxes boxesToEmpty names are emptied: each box empty, what it held
 * laid out as loose stacks in the free slots (then past slot 35 when they do not fit; the planner counts them alike).
 */
export function emptiedSlots(slots: readonly UnloadSlot[], all: boolean, maxOf: (name: string) => number = maxStackOf): UnloadSlot[] {
  const boxes = new Set(slots.filter((s) => isShulkerBox(s.name) && s.count > 0 && !s.flightKit && !s.unknown && (s.boxUsed ?? 0) > 0 && (s.named === true || all)));
  const used = new Set(slots.filter((s) => s.count > 0).map((s) => s.slot));
  const free = Array.from({ length: 36 }, (_, i) => i).filter((i) => !used.has(i));
  let k = 0;
  const next = (): number => (k < free.length ? free[k++]! : 36 + k++ - free.length);
  const out: UnloadSlot[] = slots.map((s) => {
    if (!boxes.has(s)) return s;
    const r: UnloadSlot = { ...s, boxUsed: 0 };
    delete r.boxItems;
    return r;
  });
  for (const b of boxes) {
    for (const [name, n] of Object.entries(b.boxItems ?? {})) {
      for (let left = n; left > 0; ) {
        const c = Math.min(left, Math.max(1, maxOf(name)));
        out.push({ slot: next(), name, count: c });
        left -= c;
      }
    }
  }
  return out;
}

/**
 * Track RF9 (W11): the unload's start count as its end means it: the stacks it stores once the boxes it empties first
 * are emptied, what it keeps (the throwaway reserve, the food, the kit) left out whether it lay loose or in a box.
 * `fromBoxes`: how many of them the emptying adds. On a live world `!unload all` began `unloading 26 stacks (23 of them
 * out of 1 shulker box)` and ended `unloaded: 23 stacks`: 3 stacks the unload keeps were in the first count.
 */
export function startCount(slots: readonly UnloadSlot[], all: boolean, opts: Parameters<typeof unloadableStacks>[1] = {}): { stacks: number; fromBoxes: number; boxes: number } {
  const e = boxesToEmpty(slots, all);
  const before = unloadableStacks(slots, opts).stacks;
  if (e.boxes === 0) return { stacks: before, fromBoxes: 0, boxes: 0 };
  const after = unloadableStacks(emptiedSlots(slots, all), opts).stacks;
  return { stacks: after, fromBoxes: Math.max(0, after - before), boxes: e.boxes };
}

/** `unloading 24 stacks (19 of them out of 1 shulker box) into 90 known containers`: the unload's start line (Track RF8). */
export function unloadStartLine(load: { stacks: number; fullBoxes: number }, emptied: { boxes: number; stacks: number }, known: number, held = false): string {
  const total = load.stacks + emptied.stacks;
  const out = emptied.boxes && emptied.stacks ? ` (${emptied.stacks} of them out of ${emptied.boxes === 1 ? '1 shulker box' : `${emptied.boxes} shulker boxes`})` : '';
  const whole = Math.max(0, load.fullBoxes - emptied.boxes); // full boxes stored as they are
  return `unloading ${total} stack${total === 1 ? '' : 's'}${out}${whole ? ` and ${whole} full shulker box${whole === 1 ? '' : 'es'}` : ''} into ${known} known container${known === 1 ? '' : 's'}${held ? ' (held: !resume)' : ''}`;
}

/** the slots a box takes when `items` are split into stacks of `max`. */
const stacksOf = (items: number, max: number): number => Math.ceil(items / max);

/**
 * the `box` steps (see the file comment). Per item kind with a home (a chest holding it, loose or
 * boxed) whose chests cannot take what the bot carries: while they cannot and a spare is known, one box of
 * up to 27 stacks: the target chest's loose stacks first (27 slots freed for 1), topped up with the bot's
 * own. The simulation moves the stacks into the box (the chest gains the freed slots, the bot's slots lose
 * the boxed items), so the moves after it go to the chest.
 */
function planBoxSteps(slots: readonly UnloadSlot[], sims: SimChest[], movable: Map<number, number>, carriedSpares: number[], usedSpares: Set<number>, plan: UnloadPlan, opts: PlanOptions, maxOf: (name: string) => number): void {
  const maxSteps = (opts.maxBoxSteps ?? MAX_BOX_STEPS) + plan.steps.length; // the fill steps before them have their own limit
  const kinds: string[] = [];
  for (const s of [...slots].sort((a, b) => a.slot - b.slot)) if (!kinds.includes(s.name) && !isShulkerBox(s.name) && !s.flightKit && !keptItem(s.name)) kinds.push(s.name);
  for (const name of kinds) {
    const max = maxOf(name);
    if (max <= 1 || opts.noBox?.has(name)) continue; // unstackable items gain nothing from a box
    const carried = (): number => slots.filter((s) => s.name === name).reduce((a, s) => a + (movable.get(s.slot) ?? s.count), 0);
    const same = (): SimChest[] => sims.filter((x) => !isShulkerBox(x.c.kind) && (x.contents[name] ?? 0) + (x.inBoxes[name] ?? 0) > 0);
    const fits = (): number => same().reduce((a, x) => a + capacity(x, name, max), 0);
    if (same().length === 0 || carried() <= fits()) continue;
    // the chest that holds most of it (loose first: those are the stacks a box frees)
    const target = same().sort((a, b) => (b.contents[name] ?? 0) - (a.contents[name] ?? 0) || (b.inBoxes[name] ?? 0) - (a.inBoxes[name] ?? 0) || dist(a.c, opts.origin) - dist(b.c, opts.origin))[0]!;
    while (carried() > fits()) {
      if (plan.steps.length >= maxSteps) break;
      const loose = target.contents[name] ?? 0;
      const looseSlots = loose > 0 ? Math.max(1, Math.round((loose + (target.room[name] ?? 0)) / max)) : 0;
      const t = Math.min(looseSlots, BOX_SLOTS);
      const p = Math.min(BOX_SLOTS - t, stacksOf(carried(), max));
      if (t + p < 2 || target.free + t < 1) {
        plan.blocked.push({ item: name, chest: target.c.key, why: 'boxes_full' });
        break;
      }
      const spare = takeSpare(sims, target, carriedSpares, usedSpares, opts.noSpareFrom);
      if (!spare) {
        plan.blocked.push({ item: name, chest: target.c.key, why: 'no_spare' });
        break;
      }
      plan.steps.push({ kind: 'box', item: name, chest: target.c.key, stacks: t, produce: p, spare });
      // the chest: t loose stacks out (full ones first), one box in
      const taken = t >= looseSlots ? loose : Math.min(loose, t * max);
      target.contents[name] = loose - taken;
      if (target.contents[name] === 0) {
        delete target.contents[name];
        delete target.room[name];
      }
      const produced = Math.min(carried(), p * max);
      target.free += t - 1;
      target.boxes++;
      target.inBoxes[name] = (target.inBoxes[name] ?? 0) + taken + produced;
      // the bot: `produced` items into the box, from the last slots of the kind
      let left = produced;
      for (const s of [...slots].filter((x) => x.name === name).sort((a, b) => b.slot - a.slot)) {
        if (left <= 0) break;
        const m = movable.get(s.slot) ?? s.count;
        const n = Math.min(m, left);
        movable.set(s.slot, m - n);
        left -= n;
      }
    }
  }
}

/** A spare for a box or fill step (simulated): a carried one first, else one out of the chest holding empty boxes nearest to `target`. */
function takeSpare(sims: SimChest[], target: SimChest, carriedSpares: readonly number[], usedSpares: Set<number>, avoid?: ReadonlySet<string>): string | undefined {
  const mine = carriedSpares.find((x) => !usedSpares.has(x));
  if (mine !== undefined) {
    usedSpares.add(mine);
    return 'carried';
  }
  const from = sims.filter((x) => x.empties > 0 && !isShulkerBox(x.c.kind) && !avoid?.has(x.c.key)).sort((a, b) => Number(b === target) - Number(a === target) || dist(a.c, target.c.pos) - dist(b.c, target.c.pos))[0];
  if (!from) return undefined;
  from.empties--;
  from.boxes--;
  from.free++;
  return from.c.key;
}

/** Where a full box of `name` goes: rule 1 (most of it, loose or boxed), else 2 (label), else 3 (the emptiest unlabelled chest); never the chest of spares (a chest of empty boxes is not one of full ones); one free slot needed. */
function fillTarget(sims: readonly SimChest[], name: string, origin: Vec3 | undefined): SimChest | undefined {
  const open = sims.filter((s) => s.free >= 1 && !isShulkerBox(s.c.kind) && !isSpareChest(s.c)); // never the chest of spares
  const near = (a: SimChest, b: SimChest) => dist(a.c, origin) - dist(b.c, origin);
  const held = (s: SimChest) => (s.contents[name] ?? 0) + (s.inBoxes[name] ?? 0);
  return open.filter((s) => held(s) > 0).sort((a, b) => held(b) - held(a) || near(a, b))[0] ?? placeIn(open, name, origin, 'unload')?.s;
}

/**
 * The `fill` steps (see the file comment): per stackable kind the bot's loose items (`movable`: the reserve is held
 * back) plus what its bot_loot boxes hold (with `all` its other full boxes too; never the fireworks box or an unknown
 * box), less the reserve those would add once emptied; one step per full box's worth while a target and a spare are
 * known. The simulation stores the box in the target and takes the loose items first, so the moves after it carry
 * only the remainder (what is left in the boxes is emptied and unloaded later, like today).
 */
function planFillSteps(slots: readonly UnloadSlot[], sims: SimChest[], movable: Map<number, number>, carriedSpares: number[], usedSpares: Set<number>, plan: UnloadPlan, opts: PlanOptions, maxOf: (name: string) => number): void {
  const maxSteps = opts.maxFillSteps ?? MAX_FILL_STEPS;
  const boxed = new Map<string, number>();
  for (const s of slots) {
    if (!isShulkerBox(s.name) || s.flightKit || s.unknown || (s.boxUsed ?? 0) <= 0 || !(s.named || opts.all)) continue;
    for (const [k, v] of Object.entries(s.boxItems ?? {})) boxed.set(k, (boxed.get(k) ?? 0) + v);
  }
  // the reserve once the boxes are emptied (the loose part of it is out of `movable` already)
  const loose = slots.filter((s) => !isShulkerBox(s.name));
  const reserve = opts.reserve ?? DEFAULT_THROWAWAY_MIN;
  const kindsOf = opts.throwaway ?? THROWAWAY_BLOCKS;
  const reserveNow = reserveByKind(loose, reserve, kindsOf);
  const reserveAll = reserveByKind([...loose, ...[...boxed].map(([name, count]) => ({ slot: -1, name, count }))], reserve, kindsOf);
  const kinds = [...new Set([...[...loose].sort((a, b) => a.slot - b.slot).map((s) => s.name), ...boxed.keys()])];
  for (const name of kinds) {
    const max = maxOf(name);
    if (max <= 1 || isShulkerBox(name) || keptItem(name) || opts.noFill?.has(name)) continue;
    const full = BOX_SLOTS * max;
    const looseOf = (): number => loose.filter((s) => s.name === name).reduce((a, s) => a + (movable.get(s.slot) ?? s.count), 0);
    let fromBoxes = Math.max(0, (boxed.get(name) ?? 0) - Math.max(0, (reserveAll.get(name) ?? 0) - (reserveNow.get(name) ?? 0)));
    while (looseOf() + fromBoxes >= full && plan.steps.length < maxSteps) {
      const target = fillTarget(sims, name, opts.origin);
      if (!target) break;
      const spare = takeSpare(sims, target, carriedSpares, usedSpares, opts.noSpareFrom);
      if (!spare) break;
      plan.steps.push({ kind: 'fill', item: name, chest: target.c.key, spare });
      target.free--;
      target.boxes++;
      target.inBoxes[name] = (target.inBoxes[name] ?? 0) + full;
      // the loose stacks go in first (the last slots of the kind first), then the boxes' items
      let left = full;
      for (const s of [...loose].filter((x) => x.name === name).sort((a, b) => b.slot - a.slot)) {
        if (left <= 0) break;
        const m = movable.get(s.slot) ?? s.count;
        const n = Math.min(m, left);
        movable.set(s.slot, m - n);
        left -= n;
      }
      fromBoxes -= left;
    }
  }
}

/** A chest that holds the spare boxes (or is labelled for boxes): never tidied, its room is the spares'. */
export function isSpareChest(c: Pick<PlanChest, 'boxes' | 'label'>): boolean {
  return c.boxes.empty > 0 || /\b(shulkers?|boxes|box|spares?)\b/i.test(c.label ?? '');
}

/**
 * the chest of spares the spares job may use: a read chest (not a box block) that holds an empty
 * shulker box or is labelled for boxes. `room`: one has a free slot (`key`: the one holding the most empty boxes, then
 * the nearest); `full`: there is one, none with a free slot; `none`: no such chest.
 */
export function spareChestState(chests: readonly PlanChest[], origin?: Vec3): { state: 'room' | 'full' | 'none'; key?: string } {
  const all = chests.filter((c) => !isShulkerBox(c.kind) && isSpareChest(c));
  if (all.length === 0) return { state: 'none' };
  const open = all.filter((c) => c.free > 0).sort((a, b) => b.boxes.empty - a.boxes.empty || dist(a, origin) - dist(b, origin));
  return open[0] ? { state: 'room', key: open[0].key } : { state: 'full' };
}

/**
 * Track RF49: every empty spare carried is owed back (`returnSpares` covers them all): none is kept for the stash step
 * (the bot carried none before it took them for a tidy step that never came).
 */
export function owedAll(spares: number, owed: number | undefined): boolean {
  return (owed ?? 0) > 0 && spares > 0 && spares <= (owed ?? 0);
}

/**
 * The spares job's plan (`opts.spares`): of the empty unnamed boxes carried, the stash step's one is kept (none when a
 * named box serves it) and the rest go to the chest of spares, one slot each, while it has room; the rest of the
 * inventory is kept as it is.
 */
function planSpares(
  slots: readonly UnloadSlot[],
  sims: SimChest[],
  spareSlots: readonly UnloadSlot[],
  boxKept: boolean,
  plan: UnloadPlan,
  keep: (name: string, count: number, why: KeepReason) => void,
  move: (slot: number, name: string, count: number, to: string, rule: Rule) => void,
  origin: Vec3 | undefined,
): UnloadPlan {
  const spare = new Set(spareSlots.map((x) => x.slot));
  for (const s of slots) if (s.count > 0 && !spare.has(s.slot)) keep(s.name, s.count, 'kept');
  let kept = boxKept;
  for (const s of spareSlots) {
    if (!kept) {
      kept = true;
      keep(s.name, 1, 'stash_box');
      continue;
    }
    const target = sims
      .filter((x) => !isShulkerBox(x.c.kind) && isSpareChest(x.c) && x.free > 0)
      .sort((a, b) => b.empties - a.empties || dist(a.c, origin) - dist(b.c, origin))[0];
    if (!target) {
      plan.overflow.push({ slot: s.slot, name: s.name, count: 1 });
      continue;
    }
    target.free--;
    target.boxes++;
    target.empties++;
    target.contents[s.name] = (target.contents[s.name] ?? 0) + 1;
    move(s.slot, s.name, 1, target.c.key, 'boxes');
  }
  return plan;
}

/**
 * The tidy steps (see the file comment): per home chest (not a box block, not the chest of spares) and stackable kind
 * it holds in 27 full stacks or more (ChestRecord.fullStacks: partial stacks never count), one `box` step of 27 stacks,
 * a spare (carried first; never from a chest in `noSpareFrom`) each, while spares last; never a (chest, item) in
 * `noTidy`. The execution takes full stacks only.
 */
function planTidySteps(sims: SimChest[], carriedSpares: number[], usedSpares: Set<number>, plan: UnloadPlan, opts: PlanOptions, maxOf: (name: string) => number): void {
  const maxSteps = opts.maxTidySteps ?? MAX_TIDY_STEPS;
  const near = (a: SimChest, b: SimChest) => dist(a.c, opts.origin) - dist(b.c, opts.origin);
  for (const sim of sims.filter((x) => !isShulkerBox(x.c.kind) && !isSpareChest(x.c)).sort(near)) {
    const fullStacks: Record<string, number> = { ...(sim.c.fullStacks ?? {}) };
    for (const name of Object.keys(fullStacks).sort()) {
      const max = maxOf(name);
      if (max <= 1 || isShulkerBox(name) || keptItem(name) || opts.noBox?.has(name) || opts.noTidy?.has(`${sim.c.key}|${name}`)) continue;
      const full = BOX_SLOTS * max;
      while ((fullStacks[name] ?? 0) >= BOX_SLOTS) {
        if (plan.steps.length >= maxSteps) return;
        const spare = takeSpare(sims, sim, carriedSpares, usedSpares, opts.noSpareFrom);
        if (!spare) return; // no spare left: nothing more to tidy
        plan.steps.push({ kind: 'box', item: name, chest: sim.c.key, stacks: BOX_SLOTS, produce: 0, spare, tidy: true });
        fullStacks[name] = (fullStacks[name] ?? 0) - BOX_SLOTS;
        sim.contents[name] = (sim.contents[name] ?? 0) - full;
        if (sim.contents[name] === 0) delete sim.contents[name];
        sim.free += BOX_SLOTS - 1;
        sim.boxes++;
        sim.inBoxes[name] = (sim.inBoxes[name] ?? 0) + full;
      }
    }
  }
}

/** decision 0096 decision 12: which stacks a take with no room unloads first, and how short that leaves it. */
export interface RoomChoice {
  /** Inventory slots that go (each one emptied whole by its move). */
  slots: number[];
  /** The plan's moves of those slots, by chest in visit order. */
  moves: UnloadMove[];
  /** Free slots still missing after these moves (0: the take fits). */
  short: number;
}

/**
 * decision 0096 decision 12, docs/dev/home.md "Making room for a take": the room a take from the home chests needs, by the
 * unloader's own rules. `plan` is an unload plan without box or fill steps (`planUnload(..., { boxing: false })`): what it
 * keeps (the keep reasons: the kit, the gear, the reserves, milk_reserve, rocket_reserve) never goes. Of what it moves,
 * only a slot moved whole into one chest frees a slot (a stack whose reserve stays does not), never a shulker box (an
 * unload of loot: the carried boxes stay), never an item of `protect` (the take's own item). The fewest chests first: the
 * chest taking the most such slots, then the next; in a chest, the main inventory before the hotbar, the last slot
 * first. At most `need` slots.
 */
export function roomChoice(slots: readonly UnloadSlot[], plan: UnloadPlan, need: number, opts: { protect?: readonly string[] } = {}): RoomChoice {
  const want = Math.max(0, Math.floor(need));
  const protect = new Set((opts.protect ?? []).map(bareName));
  const bySlot = new Map(slots.map((s) => [s.slot, s]));
  const movesOf = new Map<number, UnloadMove[]>();
  for (const m of plan.moves) movesOf.set(m.slot, [...(movesOf.get(m.slot) ?? []), m]);
  // the slots one chest takes whole, by chest
  const byChest = new Map<string, number[]>();
  for (const [slot, ms] of movesOf) {
    const s = bySlot.get(slot);
    if (!s || s.count <= 0 || isShulkerBox(s.name) || protect.has(bareName(s.name))) continue;
    if (ms.length !== 1 || ms[0]!.count < s.count) continue;
    byChest.set(ms[0]!.to, [...(byChest.get(ms[0]!.to) ?? []), slot]);
  }
  const order = [...byChest.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const out: RoomChoice = { slots: [], moves: [], short: 0 };
  for (const [, list] of order) {
    if (out.slots.length >= want) break;
    for (const slot of [...list].sort((a, b) => Number(a < 9) - Number(b < 9) || b - a)) {
      if (out.slots.length >= want) break;
      out.slots.push(slot);
      out.moves.push(movesOf.get(slot)![0]!);
    }
  }
  out.short = Math.max(0, want - out.slots.length);
  return out;
}

/**
 * the free inventory slots a take of `want` items of `names` needs: what the carried partial stacks of them
 * cannot hold, in stacks of the first name's size (a milk bucket stacks to 1, an empty bucket to 16), plus `spare` (slots
 * the job needs after the take: the crafted rockets' stack, the milk buckets a bucket stack turns into). Whole boxes need
 * a slot each (`boxes`); a take out of a box placed next to the bot needs three to start and keeps two free (boxes.ts
 * takeOut).
 */
export function slotsForTake(
  inv: readonly ({ name: string; count: number } | null | undefined)[],
  names: readonly string[],
  want: number,
  o: { mode?: 'loose' | 'box' | 'extract'; spare?: number; boxes?: number; maxOf?: (name: string) => number } = {},
): number {
  const maxOf = o.maxOf ?? maxStackOf;
  const ns = new Set(names.map(bareName));
  const max = Math.max(1, maxOf(bareName(names[0] ?? '')));
  let partial = 0;
  for (let i = 0; i < Math.min(36, inv.length); i++) {
    const s = inv[i];
    if (s && s.count > 0 && ns.has(bareName(s.name))) partial += Math.max(0, maxOf(bareName(s.name)) - s.count);
  }
  const stacks = Math.ceil(Math.max(0, want - partial) / max);
  const base = o.mode === 'box' ? Math.max(1, o.boxes ?? 1) : o.mode === 'extract' ? Math.max(3, stacks + 2) : stacks;
  return base + Math.max(0, Math.floor(o.spare ?? 0));
}

/** A container as the simulation starts it (no build boxes taken off its spares). */
const simOf = (c: PlanChest): SimChest => ({ c, free: c.free, room: { ...c.room }, contents: { ...c.contents }, boxes: c.boxes.empty + c.boxes.full, inBoxes: { ...(c.inBoxes ?? {}) }, empties: c.boxes.empty });

/**
 * decision 0166: where these stacks go by the unload's rules (same item, family, empty, any), simulated over `chests`, by
 * chest key; a stack no chest has room for is left out. A build's park asks this for the stacks it chose.
 */
export function placeStacks(stacks: readonly { slot: number; name: string; count: number }[], chests: readonly PlanChest[], origin?: Vec3, maxOf: (name: string) => number = maxStackOf): Map<string, number[]> {
  const sims = chests.map(simOf);
  const out = new Map<string, number[]>();
  for (const st of stacks) {
    if (st.count <= 0) continue;
    const max = maxOf(st.name);
    const t = pick(sims, st.name, max, origin);
    if (!t) continue;
    put(t.s, st.name, Math.min(st.count, capacity(t.s, st.name, max)), max);
    out.set(t.s.c.key, [...(out.get(t.s.c.key) ?? []), st.slot]);
  }
  return out;
}

/** One move of `!chests sort`: `count` of `item` out of chest `from` into chest `to` (keys). */
export interface SortMove {
  from: string;
  to: string;
  item: string;
  count: number;
  family: Family;
}

/** What `!chests sort` would move, what stays where it is for want of room, and each chest's family before the moves. */
export interface SortPlan {
  moves: SortMove[];
  left: { from: string; item: string; count: number; family: Family }[];
  families: Map<string, Family | undefined>;
}

/** The simulation's chest gives `n` of `name` (its slots freed as the stacks go). */
function takeOut(s: SimChest, name: string, n: number, max: number): void {
  const before = s.contents[name] ?? 0;
  const after = Math.max(0, before - n);
  s.free += Math.ceil(before / max) - Math.ceil(after / max);
  if (after > 0) {
    s.contents[name] = after;
    s.room[name] = Math.ceil(after / max) * max - after;
  } else {
    delete s.contents[name];
    delete s.room[name];
  }
}

/**
 * decision 0166, `!chests sort`: each chest (not a shulker box block, not the chest of spares) keeps the family it names or
 * holds most of (judged before any move); every loose stack of another family moves to a chest of its family (the one
 * holding that item first), else to an empty chest (which becomes that family's); where neither has room it stays (`left`).
 * Shulker boxes and what is inside them never move. The nearest chests first; `skip` (`chestKey|item`): not again this run.
 */
export function planSort(chests: readonly PlanChest[], opts: { origin?: Vec3; maxStack?: (name: string) => number; skip?: ReadonlySet<string> } = {}): SortPlan {
  const maxOf = opts.maxStack ?? maxStackOf;
  const sims = chests.filter((c) => !isShulkerBox(c.kind) && !isSpareChest(c)).map(simOf);
  const families = new Map(sims.map((s) => [s.c.key, simFamily(s)] as const));
  const plan: SortPlan = { moves: [], left: [], families };
  const near = (a: SimChest, b: SimChest) => dist(a.c, opts.origin) - dist(b.c, opts.origin);
  for (const src of [...sims].sort(near)) {
    const own = families.get(src.c.key);
    for (const item of Object.keys(src.c.contents).sort()) {
      const fam = familyOf(item);
      let count = src.c.contents[item] ?? 0;
      if (count <= 0 || isShulkerBox(item) || fam === own || opts.skip?.has(`${src.c.key}|${item}`)) continue;
      const max = maxOf(item);
      while (count > 0) {
        const t = placeIn(sims.filter((s) => s !== src && capacity(s, item, max) > 0), item, opts.origin, 'sort');
        if (!t) {
          plan.left.push({ from: src.c.key, item, count, family: fam });
          break;
        }
        const n = Math.min(count, capacity(t.s, item, max));
        put(t.s, item, n, max);
        takeOut(src, item, n, max);
        plan.moves.push({ from: src.c.key, to: t.s.c.key, item, count: n, family: fam });
        count -= n;
      }
    }
  }
  return plan;
}

/** decision 0166: inventory slots `!chests sort` keeps free while it carries stacks between chests. */
export const SORT_FREE = 2;
/** decision 0166: chests `!chests sort` takes stacks out of in one run at most. */
export const MAX_SORT_TRIPS = 32;

/** decision 0166: what `!chests sort` did: the stacks moved (from, to: chest names), what stays where it is, why it ended. */
export interface SortReport {
  ok: boolean;
  reason?: string;
  moved: { name: string; count: number; from: string; to: string; family: Family }[];
  /** Left where they are: no chest of their family and no empty chest has room. */
  left: { name: string; count: number; from: string; family: Family }[];
  /** Taken out but no chest took them back (`no_room`): they stay carried. */
  carried?: { name: string; count: number }[];
  /** Chests the stacks were taken out of. */
  chests: number;
  requests: number;
  ms: number;
}

export const sortReport = (reason?: string): SortReport => ({ ok: !reason, ...(reason ? { reason } : {}), moved: [], left: [], chests: 0, requests: 0, ms: 0 });

/**
 * decision 0166, the reply of `!chests sort` (at most 256 characters): what moved where, with the family; what stays where
 * it is for want of room and what to do; or why it did not start.
 */
export function sortLine(rep: SortReport, max = 256): string {
  if (rep.reason === 'building') return 'chests sort: not while a build runs (it takes its blocks from these chests); after the build ends';
  if (rep.reason === 'no_home') return 'chests sort: no home set (!home set)';
  if (rep.reason === 'no_chests') return 'chests sort: I know no chest near home yet (!chests scan)';
  if (rep.reason?.startsWith('held: ')) return `chests sort: not now: ${rep.reason.slice(6)} (!test inv restore first)`;
  if (rep.reason === 'inventory_full' && rep.moved.length === 0) return `chests sort: I need ${SORT_FREE + 1} free slots to carry stacks between the chests: !unload first`;
  const by = new Map<string, { name: string; count: number; to: string; family: Family }>();
  for (const m of rep.moved) {
    const k = `${m.name}|${m.to}`;
    const o = by.get(k);
    if (o) o.count += m.count;
    else by.set(k, { name: m.name, count: m.count, to: m.to, family: m.family });
  }
  const leftKinds = new Set(rep.left.map((l) => l.name)).size;
  const leftText = rep.left.length
    ? `; ${leftKinds} kind${leftKinds === 1 ? '' : 's'} stay where they are (no chest of their family and no empty chest has room: add a chest${rep.left[0] ? `; ${rep.left[0].count} ${rep.left[0].name} in ${rep.left[0].from}` : ''})`
    : '';
  const carried = rep.carried?.length ? `; I still carry ${rep.carried.map((c) => `${c.count} ${c.name}`).join(', ')} (no chest had room)` : '';
  const why = rep.reason === 'interrupted' ? ' (stopped)' : rep.reason === 'inventory_full' ? ' (my inventory is full: !unload, then again)' : '';
  if (by.size === 0) return rep.left.length ? `chests sort: nothing moved${leftText}${why}` : `chests sort: every chest holds one family already${why}`;
  const items = rep.moved.reduce((a, m) => a + m.count, 0);
  const head = `chests sort: moved ${[...by.values()].map((m) => `${m.count} ${m.name} -> ${m.to} (${FAMILY_NAMES[m.family]})`).join(', ')}`;
  const full = `${head}${leftText}${carried}${why}`;
  if (full.length <= max) return full;
  const kinds = new Set(rep.moved.map((m) => m.name)).size;
  const into = new Set(rep.moved.map((m) => m.to)).size;
  return `chests sort: moved ${plural(items, 'item')} of ${kinds} kind${kinds === 1 ? '' : 's'} out of ${rep.chests} chest${rep.chests === 1 ? '' : 's'} into ${into}${leftText}${carried}${why}`.slice(0, max);
}
