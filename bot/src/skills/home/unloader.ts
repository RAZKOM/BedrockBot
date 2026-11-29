// Track AG (wave 9, docs/home.md "Decision table"): where each carried stack goes when the bot unloads
// at home. Pure: the inventory and the chest memory in, a list of (slot, count, chest) moves out; the
// home logistics (logistics.ts) walks, opens and deposits, then plans again with what it saw.
//
// Per stack, the first rule that has a chest with room wins (and a stack may be split over chests):
//   1. same     a chest that already holds this item (the one holding most of it first)
//   2. label    a chest whose label names the item's category (ores, wood, food, blocks, junk, tools) or the item
//   3. emptiest the unlabelled chest with the most free slots
// A chest with no free slot and no partial stack of the item is skipped. What fits nowhere is overflow:
// the logistics then fills an empty shulker box from the box chest with it.
//
// Never unloaded: food, armour, tools and weapons (anything with durability), totems, ender chests
// (`keepOnDropItems`, the same list `!drop items` keeps), the throwaway reserve (16 blocks of
// cobblestone / dirt / cobbled deepslate / netherrack in all, cobblestone first) and one empty shulker
// box (the stash step's). Further empty boxes go to the box chest (the chest holding the most boxes);
// full boxes (NBT `Items` not empty) go there too, or with `all` are listed for emptying.
//
// Track AV (docs/home.md "Boxing at the chests"): boxes named `keepBoxName` (bot_loot) are kept and, when
// they hold items, listed for emptying (`emptyNamed`); with a named box carried no unnamed box is held back
// for the stash step. Rule 1 also counts what a chest's full boxes hold. When the chests holding an item
// cannot take what the bot carries of it and a spare empty box is known (carried, or in a chest), the plan
// starts with `box` steps: take up to 27 loose stacks of that item out of its chest, fill a spare box with
// them (topped up with the bot's own stacks), put the box back into that chest; the kinds with a home claim
// their room before the label / emptiest rules. Track AW's compaction (`compact`, crafting into blocks) is
// filled by its `compactPlanner` at the end and run by its `compactRunner` (logistics.ts doUnload).
//
// Fill steps (docs/home.md "Full boxes from what the bot carries"): per stackable kind, what the bot has in all (loose,
// plus inside its bot_loot boxes; with `all` inside its other full boxes too, never the fireworks box), the reserve held
// back; every full box's worth (27 x maxStack) becomes a `fill` step: a spare filled with it and stored by the rules
// above (the chest holding the item, else labelled, else the emptiest one without spares; one free slot for the box).
// They come before the box steps; the remainder unloads loose.
//
// Tidy steps (`tidy`, docs/home.md "Full boxes out of the chests"; the owner asked that a chest holding enough of one
// item to fill a shulker box get that box filled): a home chest holding 27 full stacks or more of one stackable item
// loose gets `box` steps with `tidy` set: 27 of its stacks into a spare, the full box back into that chest. Never a
// shulker box block, never the chest of spares (or one labelled for boxes); planned only on request (after the
// deposits of `!unload`, and by the idle chore), MAX_TIDY_STEPS at most, none once no spare is left.
//
// Track BJ (decision 0052; the owner reported harvested crops were never unloaded since the bot counted them as food):
// crops that are food too (CROP_FOODS: carrots, potatoes, beetroots, melon slices, berries) are no longer kept whole.
// The food reserve (`foodReserve`, default 64 items) is filled by the best food carried: other food (cooked, bread,
// ...) is still never unloaded and counts first; the crops fill what it leaves, the best (nutrition + saturation)
// first; their surplus is unloaded like loot. Of each item the farm replants (wheat_seeds, beetroot_seeds, carrot,
// potato; farm/crops.ts SEEDS) `seedReserve` (default 32) stays for `!farm`; the rest of the seeds goes too.
//
// Track K1 (ADR 0096, docs/pve.md "Milk on hand"): `milkKeep` (default 2) milk buckets stay (milkReserve, keep reason
// `milk_reserve`), and with fewer than that carried, the empty buckets that would refill the rest; further milk and
// empty buckets are unloaded like loot, so the unload and the milk stock never undo each other.
//
// Track R9 (ADR 0097, docs/flight.md "Rockets on hand"): the rockets are kept whole already (keepOnDropItems); of the
// materials one craft round to `fireworksKeep` (default 64) stays (materialsReserve, keep reason `rocket_reserve`):
// ceil(keep / 3) paper and gunpowder, and sugar cane for the paper that round lacks; the rest is unloaded like loot.
//
// Track K4 (ADR 0108, docs/flight.md "An elytra on hand"): an elytra is gear and stays, but a low spare (UnloadSlot.store,
// skills/supply/elytra.ts elytraToStore: not the one with the most uses, under 100 uses over its worn limit, no Mending)
// is unloaded like loot, so the elytra the stock rule swaps out do not fill the inventory; the best one never is.
//
// Track B12 (ADR 0137, docs/home.md "Junk is never stored"): junk (skills/inventory/junk.ts junkOf: the keeper's junk
// list, mob gear no better than what the bot has and with no enchantment the kit uses, arrows and phantom membranes over
// their caps, what the chests hold counted first) is never moved, boxed or kept: it is listed in `junk` and the
// logistics drops it at the end of the unload.
import { keepOnDropItems } from '../../chat/commands-survival.ts';
import { materialsReserve } from '../fly/rockets.ts'; // Track R9
import { DEFAULT_THROWAWAY_MIN, THROWAWAY_BLOCKS } from '../survival/keeper.ts';
import { isShulkerBox, maxStackOf } from '../container/chest.ts';
import type { Vec3 } from '../../world/types.ts';
import { labelMatches } from './categories.ts';
import { BOX_SLOTS, MAX_BOX_STEPS, MAX_FILL_STEPS, MAX_TIDY_STEPS } from './boxing.ts'; // Track AV
import { maxDurability } from '../survival/tools.ts';
import { foodInfo } from '../survival/eat.ts'; // Track BJ
import { SEEDS } from '../farm/crops.ts'; // Track BJ
import { armourSlotOf } from '../survival/armour.ts';
import { gearClass, gearRank, junkOf, type JunkPick } from '../inventory/junk.ts'; // Track B12

/** One inventory slot as the planner sees it. */
export interface UnloadSlot {
  slot: number;
  name: string;
  count: number;
  /** Shulker boxes: slots used inside (NBT `Items`), 0 = empty. */
  boxUsed?: number;
  /** Track AU: the flight kit's fireworks box (never unloaded, never the box chest's). */
  flightKit?: boolean;
  /** Track AV: a box named `keepBoxName` (bot_loot): kept, emptied when it holds items. */
  named?: boolean;
  /** Track AV: a box whose wire item is unknown (name, contents): kept, never a spare, never stored. */
  unknown?: boolean;
  /** Shulker boxes holding items: what they hold (NBT `Items`), for the fill steps. */
  boxItems?: Readonly<Record<string, number>>;
  /** Track K4 (ADR 0108): a worn spare elytra (skills/supply/elytra.ts elytraToStore): unloaded like loot, though gear is kept. */
  store?: boolean;
  /** Track B12: the uses spent and the enchantments (the junk rule judges mob gear by them). */
  damage?: number | undefined;
  enchants?: readonly { id: number; lvl?: number }[] | undefined;
}

/** A target container as the planner sees it (from the chest memory). */
export interface PlanChest {
  key: string;
  pos: Vec3;
  kind: string;
  label?: string | undefined;
  free: number;
  contents: Readonly<Record<string, number>>;
  room: Readonly<Record<string, number>>;
  boxes: { empty: number; full: number };
  /** Track AV: what the full boxes inside hold (rule 1 counts it; ChestRecord.inBoxes). */
  inBoxes?: Readonly<Record<string, number>> | undefined;
  /** Full stacks by item (ChestRecord.fullStacks): a tidy step needs 27 of one item. */
  fullStacks?: Readonly<Record<string, number>> | undefined;
}

export type Rule = 'same' | 'label' | 'emptiest' | 'boxes';

export interface UnloadMove {
  slot: number;
  name: string;
  count: number;
  /** PlanChest.key */
  to: string;
  rule: Rule;
}

export type KeepReason = 'kept' | 'reserve' | 'stash_box' | 'flight_kit' | 'named_box' | 'unknown_box' | 'food_reserve' | 'milk_reserve' | 'rocket_reserve' | 'build_box' | 'build_loose'; // Track AU: flight_kit; Track AV: named_box; Track BJ: food_reserve; Track K1: milk_reserve; Track R9: rocket_reserve; Track B16: build_box, build_loose

/**
 * Track AV: a step that makes room before the deposits.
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
  /** Track AV: slots of named (bot_loot) boxes holding items: emptied into the inventory, kept. */
  emptyNamed: number[];
  /** Track AV: steps before the deposits (fill, then box), in order. */
  steps: UnloadStep[];
  /** Track AV: kinds whose chest is full and could not be boxed: `no_spare` (no empty box known), `boxes_full` (the chest holds no loose stack of it and no free slot for a box). */
  blocked: { item: string; chest: string; why: 'no_spare' | 'boxes_full' }[];
  /** Track AW: kinds to compact 9 -> 1 into blocks (skills/craft/compact.ts) before the moves, when their chest fills up or overflows; `count` = items. */
  compact?: { kind: string; count: number }[];
  /** Track B12 (ADR 0137): junk (skills/inventory/junk.ts junkOf): never moved into a chest, never kept; the logistics drops it. */
  junk: JunkPick[];
}

/** Track AW: fills `UnloadPlan.compact` (installed by skills/craft/compact.ts `installCompactPlanner`); undefined = no compaction step. */
export let compactPlanner: ((slots: readonly UnloadSlot[], plan: UnloadPlan, chests: readonly PlanChest[]) => { kind: string; count: number }[]) | undefined;
export function setCompactPlanner(fn: typeof compactPlanner): void {
  compactPlanner = fn;
}
/**
 * Track AW: runs the plan's `compact` steps (crafts the blocks; installed by chat/commands-craft.ts, reset when the task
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
  /** Track AV: plan `box` steps (default true). */
  boxing?: boolean;
  /** Track AV: box steps at most (default MAX_BOX_STEPS). */
  maxBoxSteps?: number;
  /** Fill steps (default: as `boxing`). */
  filling?: boolean;
  /** Fill steps at most (default MAX_FILL_STEPS). */
  maxFillSteps?: number;
  /** Track AV: item kinds not to box (a box step for them failed in this run). */
  noBox?: ReadonlySet<string>;
  /** Tidy steps only (no fill or box steps for the bot's items): the chests' own full boxes' worth (default false). */
  tidy?: boolean;
  /**
   * Track V1 follow-up (ADR 0090 decision 11): the spares job. Only the empty unnamed boxes beyond the stash step's one
   * move, and only into a chest of spares with room (`spareChestState`); everything else is kept (`kept`). A spare with
   * no such chest is overflow (kept by the bot).
   */
  spares?: boolean;
  /** Tidy steps at most (default MAX_TIDY_STEPS). */
  maxTidySteps?: number;
  /** Kinds held back this round (a fill put off until the other items are away): kept, not unloaded. */
  hold?: ReadonlySet<string>;
  /** Tidy steps not to plan: `chestKey|item` (one failed while that chest's record stayed the same). */
  noTidy?: ReadonlySet<string>;
  /** Chests not to take a spare from (one refused while its record stayed the same). */
  noSpareFrom?: ReadonlySet<string>;
  /** Item kinds not to fill a box with (a fill step for them failed in this run). */
  noFill?: ReadonlySet<string>;
  /**
   * Track B15 (decision 0144): shulker box kinds a build that exists places (running, stopped, resumable): no box of them
   * is a spare (carried or in a chest, where the chest's empty boxes of them are not counted as spares) and none is kept
   * for the stash step. A box of them is the build's: nothing is put into it.
   */
  buildBoxes?: ReadonlySet<string>;
  /**
   * Track B16 (decision 0145): a build exists (running, stopped, resumable, refused after its plan): the items it uses and
   * those that count only while carried loose (materials.ts looseOnlyItems). Its loose-only items are never stored
   * (`build_loose`: a banner's colour is lost in a chest), and every carried unnamed box that is empty (its stow room) or
   * holds any of its items stays (`build_box`), never filled, boxed into or stored. On the Realm the idle chore after a
   * stopped build stored all 8 of its white boxes, full of build items, and its 3 banner stacks.
   */
  build?: { items: ReadonlySet<string>; loose: ReadonlySet<string> };
  /** The armour worn (names): carried pieces no better than it are unloaded (`gearKept`). */
  worn?: readonly string[];
  /** Track BJ: food items kept in all, the crops filling what the other food leaves (default DEFAULT_FOOD_RESERVE). */
  foodReserve?: number;
  /** Track BJ: of each seed the farm replants, this many kept (default DEFAULT_SEED_RESERVE). */
  seedReserve?: number;
  /** Track K1: milk buckets kept (`milkKeep`, default DEFAULT_MILK_KEEP) and the empty buckets that refill the rest (`milkReserve`). */
  milkKeep?: number;
  /** Track R9: the rockets kept (`fireworksKeep`, default 64): the paper, gunpowder and sugar cane of one craft round kept (`materialsReserve`). */
  fireworksKeep?: number;
  /** Track B12: the name junk list (default DEFAULT_JUNK). */
  junk?: readonly string[];
  /** Track B12: `keepMobGear`: mob gear is never junk. */
  keepMobGear?: boolean;
  /** Track B12: never junk (a running build's bill, a `!get`'s item). */
  protect?: readonly string[];
}

/** Track BJ: crops that are food too: kept only within the food reserve (see the file comment). */
export const CROP_FOODS: ReadonlySet<string> = new Set(['carrot', 'potato', 'beetroot', 'melon_slice', 'sweet_berries', 'glow_berries']);
export const DEFAULT_FOOD_RESERVE = 64;
export const DEFAULT_SEED_RESERVE = 32;
/** Track K1 (ADR 0096): milk buckets kept on hand by default (`milkKeep`). */
export const DEFAULT_MILK_KEEP = 2;

/**
 * Track K1 (ADR 0096): what stays of the milk: `keep` milk buckets, and empty buckets for the milk missing to `keep` (a cow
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
 * Track BJ: of each crop kind, how many stay: the food reserve's share (the other food carried counts first, then the
 * crops by food value) or the seed reserve of a seed the farm plants, whichever is more.
 */
export function cropReserve(slots: readonly { name: string; count: number }[], food = DEFAULT_FOOD_RESERVE, seeds = DEFAULT_SEED_RESERVE): Map<string, number> {
  const have = new Map<string, number>();
  let other = 0;
  for (const s of slots) {
    const n = bareName(s.name);
    if (s.count <= 0 || isShulkerBox(n)) continue;
    if (CROP_FOODS.has(n) || SEEDS.has(n)) have.set(n, (have.get(n) ?? 0) + s.count);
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
    const k = SEEDS.has(n) ? Math.max(out.get(n) ?? 0, Math.min(have.get(n)!, seeds)) : 0;
    if (k > 0) out.set(n, k);
  }
  return out;
}

// Track B12: the gear classes and ranks (gearClass, gearRank, UNUSED_GEAR) live with the junk rule (skills/inventory/junk.ts),
// which judges mob gear by them
export { UNUSED_GEAR } from '../inventory/junk.ts';

/** Items with durability or armour: kept by `!unload` only when `gearKept` keeps their slot. */
export function isGear(name: string): boolean {
  const n = name.startsWith('minecraft:') ? name.slice(10) : name;
  return maxDurability(n) !== undefined || armourSlotOf(n) !== undefined;
}

/**
 * The gear slots `!unload` keeps: per class (each armour slot, each tool kind, shield, shears, elytra ...) the
 * carried pieces of the best rank among those carried and the armour worn (spares of that rank stay too);
 * worse pieces and `UNUSED_GEAR` are unloaded (2026-10-31 Realm: leather and gold armour, bows and an iron
 * sword stayed with a bot in full netherite).
 */
export function gearKept(slots: readonly { slot: number; name: string; count: number }[], worn: readonly string[] = []): Set<number> {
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
  }
  return out;
}

interface SimChest {
  c: PlanChest;
  free: number;
  room: Record<string, number>;
  contents: Record<string, number>;
  boxes: number;
  /** Track AV */
  inBoxes: Record<string, number>;
  empties: number;
}

/** Why an item is never unloaded (`keepOnDropItems`), without the shulker boxes (handled apart). */
export function keptItem(name: string): boolean {
  return !isShulkerBox(name) && keepOnDropItems(name) && !CROP_FOODS.has(bareName(name)); // Track BJ: crops: the food reserve (cropReserve)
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
 * Track BJ: what the unload holds back of each kind: the throwaway reserve (`reserveByKind`) and the crop / seed reserve
 * (`cropReserve`); `all` sums them. The one rule for the planner and the logistics' box and fill steps (they must not pack
 * what the plan keeps).
 */
export function heldBack(slots: readonly UnloadSlot[], opts: Pick<PlanOptions, 'reserve' | 'throwaway' | 'foodReserve' | 'seedReserve' | 'milkKeep' | 'fireworksKeep'> = {}): { throwaway: Map<string, number>; crops: Map<string, number>; milk: Map<string, number>; rockets: Map<string, number>; all: Map<string, number> } {
  const throwaway = reserveByKind(slots, opts.reserve ?? DEFAULT_THROWAWAY_MIN, opts.throwaway ?? THROWAWAY_BLOCKS);
  const crops = cropReserve(slots, opts.foodReserve, opts.seedReserve);
  const milk = milkReserve(slots, opts.milkKeep); // Track K1
  const rockets = materialsReserve(slots, opts.fireworksKeep); // Track R9: paper, gunpowder, sugar cane for one craft round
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

/** Pick the target for `name` by the rules; undefined when no chest has room. */
function pick(sims: readonly SimChest[], name: string, max: number, origin: Vec3 | undefined, boxUsed?: number): { s: SimChest; rule: Rule } | undefined {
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
  const held = (s: SimChest) => (s.contents[name] ?? 0) + (s.inBoxes[name] ?? 0); // Track AV: the boxes' contents count
  const same = open.filter((s) => held(s) > 0).sort((a, b) => held(b) - held(a) || near(a, b));
  if (same[0]) return { s: same[0], rule: 'same' };
  const label = open.filter((s) => labelMatches(s.c.label, name)).sort((a, b) => b.free - a.free || near(a, b));
  if (label[0]) return { s: label[0], rule: 'label' };
  const empty = open.filter((s) => !s.c.label).sort((a, b) => b.free - a.free || near(a, b));
  if (empty[0]) return { s: empty[0], rule: 'emptiest' };
  return undefined;
}

/**
 * Track B16 (decision 0145): a carried box that is a build's while the build exists: unnamed, known, not the fireworks
 * box, and empty (the build's stow room) or holding any of its items.
 */
export function buildCarried(s: Pick<UnloadSlot, 'name' | 'count' | 'named' | 'flightKit' | 'unknown' | 'boxUsed' | 'boxItems'>, build: PlanOptions['build']): boolean {
  if (!build || s.count <= 0 || !isShulkerBox(s.name) || s.named || s.flightKit || s.unknown) return false;
  if ((s.boxUsed ?? 0) === 0) return true;
  return Object.keys(s.boxItems ?? {}).some((k) => build.items.has(bareName(k)) || build.loose.has(bareName(k)));
}

/** The plan for one unload (see the file comment). */
export function planUnload(slots: readonly UnloadSlot[], chests: readonly PlanChest[], opts0: PlanOptions = {}): UnloadPlan {
  // (Track B16: a build's loose-only items are never filled into a box or boxed either)
  const loose = opts0.build?.loose;
  const opts: PlanOptions = loose?.size ? { ...opts0, noBox: new Set([...(opts0.noBox ?? []), ...loose]), noFill: new Set([...(opts0.noFill ?? []), ...loose]) } : opts0;
  const maxOf = opts.maxStack ?? maxStackOf;
  const gear = gearKept(slots, opts.worn);
  // (Track B15: a chest's boxes of a kind the build places are none of its spares: every one of them is taken off the empties)
  const buildBoxes = (c: PlanChest): number => [...(opts.buildBoxes ?? [])].reduce((a, k) => a + (c.contents[k] ?? 0), 0);
  const sims: SimChest[] = chests.map((c) => ({ c, free: c.free, room: { ...c.room }, contents: { ...c.contents }, boxes: c.boxes.empty + c.boxes.full, inBoxes: { ...(c.inBoxes ?? {}) }, empties: Math.max(0, c.boxes.empty - buildBoxes(c)) }));
  const plan: UnloadPlan = { moves: [], kept: [], overflow: [], fullBoxes: [], boxChest: undefined, emptyNamed: [], steps: [], blocked: [], junk: [] };
  const keep = (name: string, count: number, why: KeepReason) => {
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

  const held = heldBack(slots, opts); // Track BJ: shared with the logistics' box and fill steps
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
  // Track BJ: the food reserve's crops and the farm's seeds, held back the same way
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
  // Track K1: the milk on hand and the empty buckets that refill it, held back the same way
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
  // Track R9: the rocket materials of one craft round to fireworksKeep, held back the same way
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
  // Track B12 (ADR 0137): junk is never stored: planned as drops (plan.junk), held out of every move, box and fill step;
  // the capped items (arrows, phantom membranes) count what the chests hold first
  const junkSlots = new Set<number>();
  if (!opts.spares) {
    const stored: Record<string, number> = {};
    for (const c of chests) for (const src of [c.contents, c.inBoxes ?? {}]) for (const [k, v] of Object.entries(src)) stored[k] = (stored[k] ?? 0) + v;
    plan.junk = junkOf(
      slots.filter((s) => s.count > 0 && !isShulkerBox(s.name) && !s.flightKit),
      { ...(opts.junk ? { junk: opts.junk } : {}), ...(opts.worn ? { worn: opts.worn } : {}), ...(opts.keepMobGear ? { keepMobGear: true } : {}), ...(opts.protect ? { protect: opts.protect } : {}), stored },
    );
    for (const j of plan.junk) {
      const s = slots.find((x) => x.slot === j.slot);
      movable.set(j.slot, Math.max(0, (movable.get(j.slot) ?? s?.count ?? 0) - j.count));
      if (j.count >= (s?.count ?? 0)) junkSlots.add(j.slot);
    }
  }

  // Track AV: a named box carried serves the stash step: no unnamed box is held back for it
  let boxKept = !(opts.keepBox ?? true) || slots.some((s) => s.named && !s.flightKit && s.count > 0);
  const buildBox = (name: string): boolean => opts.buildBoxes?.has(name.replace(/^minecraft:/, '')) ?? false; // Track B15
  // Track B16: while a build exists, the carried boxes that are its stow room or hold its items are its own
  const ofBuild = (s: UnloadSlot): boolean => buildCarried(s, opts.build);
  const spareSlots = slots.filter((s) => isShulkerBox(s.name) && !s.named && !s.flightKit && !s.unknown && (s.boxUsed ?? 0) === 0 && s.count > 0 && !buildBox(s.name) && !ofBuild(s)).sort((a, b) => a.slot - b.slot);
  const carriedSpares = (boxKept ? spareSlots : spareSlots.slice(1)).map((s) => s.slot);
  const usedSpares = new Set<number>();
  if (opts.spares) return planSpares(slots, sims, spareSlots, boxKept, plan, keep, move, opts.origin);
  if (!opts.tidy && (opts.filling ?? opts.boxing ?? true)) planFillSteps(slots, sims, movable, carriedSpares, usedSpares, plan, opts, maxOf);
  if (opts.tidy) planTidySteps(sims, carriedSpares, usedSpares, plan, opts, maxOf);
  else if (opts.boxing ?? true) planBoxSteps(slots, sims, movable, carriedSpares, usedSpares, plan, opts, maxOf);
  // Track AV: kinds with a home (rule 1) claim their room first
  const home = (name: string) => sims.some((x) => (x.contents[name] ?? 0) + (x.inBoxes[name] ?? 0) > 0);
  for (const s of [...slots].sort((a, b) => Number(!home(a.name)) - Number(!home(b.name)) || a.slot - b.slot)) {
    if (s.count <= 0) continue;
    if (s.flightKit) {
      keep(s.name, s.count, 'flight_kit'); // Track AU: the fireworks box stays with the bot
      continue;
    }
    if (s.unknown && isShulkerBox(s.name)) {
      keep(s.name, 1, 'unknown_box'); // Track AV: name and contents unknown: it stays
      continue;
    }
    if (s.named && isShulkerBox(s.name)) {
      keep(s.name, 1, 'named_box'); // Track AV: the bot's own box stays; its items are unloaded after emptying it
      if ((s.boxUsed ?? 0) > 0) plan.emptyNamed.push(s.slot);
      continue;
    }
    if (usedSpares.has(s.slot)) continue; // Track AV: a spare a box or fill step fills
    if (junkSlots.has(s.slot)) continue; // Track B12: dropped, never stored nor kept
    // Track B16 (decision 0145): a build's boxes (its stow room, its items) and its loose-only items stay with the bot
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
      toBoxChest(s.slot, s.name);
      continue;
    }
    if (opts.hold?.has(s.name)) {
      keep(s.name, movable.get(s.slot) ?? s.count, 'kept');
      continue;
    }
    if (keptItem(s.name) && !s.store && (!isGear(s.name) || gear.has(s.slot))) {
      keep(s.name, s.count, 'kept');
      continue;
    }
    let left = movable.get(s.slot) ?? s.count;
    const max = maxOf(s.name);
    while (left > 0) {
      const t = pick(sims, s.name, max, opts.origin, s.boxUsed);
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
  const compact = compactPlanner?.(slots, plan, chests); // Track AW: the compaction step
  if (compact?.length) plan.compact = compact;
  return plan;
}

/**
 * Stacks of unloadable items carried (the autoUnload trigger counts these) and full shulker boxes. Track V1: `spares`, the
 * empty unnamed boxes the unload sends back to the chest of spares (all but the stash step's one), and `free`, the free
 * inventory slots (the chore's slot trigger: tasks/process/unload.ts).
 */
export function unloadableStacks(slots: readonly UnloadSlot[], opts: Pick<PlanOptions, 'reserve' | 'throwaway' | 'foodReserve' | 'seedReserve' | 'milkKeep' | 'fireworksKeep' | 'junk' | 'worn' | 'keepMobGear' | 'protect' | 'build'> & { dropsJunk?: boolean } = {}): { stacks: number; fullBoxes: number; spares: number; free: number } {
  const { dropsJunk, ...rest } = opts;
  const plan = planUnload(slots, [], { ...rest, keepBox: true, boxing: false });
  // Track B12: the junk the unload drops counts like a stack it puts away (`dropsJunk`: a dropper is wired)
  const stacks = new Set([...plan.overflow.filter((o) => !isShulkerBox(o.name)).map((o) => o.slot), ...(dropsJunk ? plan.junk.map((j) => j.slot) : [])]).size;
  const fullBoxes = slots.filter((s) => isShulkerBox(s.name) && (s.boxUsed ?? 0) > 0 && !s.flightKit && !buildCarried(s, opts.build)).length; // Track AV: not the fireworks box; Track B16: nor a build's
  const bySlot = new Map(slots.map((s) => [s.slot, s]));
  const spares = plan.overflow.filter((o) => isShulkerBox(o.name) && (bySlot.get(o.slot)?.boxUsed ?? 0) === 0).length;
  const free = 36 - new Set(slots.filter((s) => s.count > 0 && s.slot >= 0 && s.slot < 36).map((s) => s.slot)).size;
  return { stacks, fullBoxes, spares, free };
}

/** Track AV: the slots a box takes when `items` are split into stacks of `max`. */
const stacksOf = (items: number, max: number): number => Math.ceil(items / max);

/**
 * Track AV: the `box` steps (see the file comment). Per item kind with a home (a chest holding it, loose or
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
  return (
    open.filter((s) => held(s) > 0).sort((a, b) => held(b) - held(a) || near(a, b))[0] ??
    open.filter((s) => labelMatches(s.c.label, name)).sort((a, b) => b.free - a.free || near(a, b))[0] ??
    open.filter((s) => !s.c.label).sort((a, b) => b.free - a.free || near(a, b))[0]
  );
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
function isSpareChest(c: PlanChest): boolean {
  return c.boxes.empty > 0 || /\b(shulkers?|boxes|box|spares?)\b/i.test(c.label ?? '');
}

/**
 * Track V1 follow-up: the chest of spares the spares job may use: a read chest (not a box block) that holds an empty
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

/** Track K3 (ADR 0096 decision 12): which stacks a take with no room unloads first, and how short that leaves it. */
export interface RoomChoice {
  /** Inventory slots that go (each one emptied whole by its move). */
  slots: number[];
  /** The plan's moves of those slots, by chest in visit order. */
  moves: UnloadMove[];
  /** Free slots still missing after these moves (0: the take fits). */
  short: number;
}

/**
 * Track K3 (ADR 0096 decision 12, docs/home.md "Room for a take"): the room a take from the home chests needs, by the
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
 * Track K3: the free inventory slots a take of `want` items of `names` needs: what the carried partial stacks of them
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
