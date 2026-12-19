// Eating (docs/survival.md). Verified on BDS 1.26.60.6 with the truth
// pack's food reading and item use log:
//
//   select   mob_equipment (Hotbar.select) when the food is not held; a stack in the main inventory is
//            moved to the hotbar first (item_stack_request with the inventory screen open); the click goes
//            CLICK_AFTER_SWITCH inputs after it (Track RF46: a click a tick after a switch is dropped now and then)
//   start    inventory_transaction { item_use, action_type 'click_air', trigger 'player_input',
//            block_position 0 0 0, face 255, hotbar_slot, hand main_hand, held_item = the wire item,
//            player_pos = eye, click_pos 0, block_runtime_id 0, prediction success }
//            -> truth itemStartUse (useDuration 32), own actor flag `action` (using an item) set
//   finish   NOTHING more from the client: the server completes the use itself 31 to 32 ticks later and
//            sends a clientbound inventory_transaction { item_release, consume } with the new stack,
//            inventory_content, update_attributes (player.hunger, player.saturation), the `burp` sound
//   cancel   inventory_transaction { item_release, action_type 'release', hotbar_slot, held_item,
//            head_pos = eye } (truth itemReleaseUse + itemStopUse), or selecting another slot
//   refused  with food 20 the click starts nothing (no event, nothing changes)
//   ignored  Track RF43: a click whose held_item count is not the server's (a pickup into the stack still on its way)
//            starts nothing either: the server answers with the `action` flag off and the slot's content a tick later
//            (BDS 1.26.60; a stack id that differs is taken). The input loop takes such a bite back out of the model
//            (InputLoop.itemUseState `refused`) and the bite is clicked again at once with the fresh stack, up to
//            USE_RETRIES times, the slot announced again first. Eaten means the food went up (or, for a drink, the item
//            changed), never a stack that shrank: the farm plants from the same carrots mid-bite, and its click cut the
//            server's use (`done after 4 ticks, food 17 -> 17` on the Realm).
//
// When: food < 18 (natural regeneration needs 18), or health < 10 and food < 20. Never starts during a
// fight unless health < 6; stops when hit hard (one drop of `hardHit` or more). Best food: see
// `chooseFood` (the bad foods only when nothing else is there and food < 6).
//
// docs/dev/survival.md "Rotten flesh", decision 0139: the bad foods are a last resort, eaten only to stay alive (no
// other food at all, and the food under BAD_FOOD_BELOW), and the Hunger effect a bite of rotten flesh gives is counted
// (`EatState.hunger`, HungerWatch): food 9 with the effect still running is food 9 less what the effect will take, so
// the rules do not take it for a bar that will hold.
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { HandClick, ItemStack, Vec3 } from '../../world/types.ts';
import { plural } from '../../chat/style.ts';
import { wireItemOf } from '../place/place.ts';

export interface FoodInfo {
  /** Hunger points restored. */
  nutrition: number;
  /** Saturation points restored. */
  saturation: number;
  /** Ticks of use (default 32). */
  ticks?: number;
  /** Eaten only when nothing else is there and food < 6 (rotten flesh, spider eye, pufferfish, poisonous potato). */
  bad?: boolean;
  /** A small chance of a bad effect (raw chicken): ranked down. */
  risky?: boolean;
  /** Only in an emergency (health < 6): golden apples. */
  precious?: boolean;
}

/** Bedrock food values (nutrition, saturation = nutrition x modifier x 2), the common foods. */
export const FOODS: Readonly<Record<string, FoodInfo>> = {
  cooked_beef: { nutrition: 8, saturation: 12.8 },
  cooked_porkchop: { nutrition: 8, saturation: 12.8 },
  golden_carrot: { nutrition: 6, saturation: 14.4 },
  cooked_mutton: { nutrition: 6, saturation: 9.6 },
  cooked_salmon: { nutrition: 6, saturation: 9.6 },
  cooked_chicken: { nutrition: 6, saturation: 7.2 },
  rabbit_stew: { nutrition: 10, saturation: 12 },
  mushroom_stew: { nutrition: 6, saturation: 7.2 },
  beetroot_soup: { nutrition: 6, saturation: 7.2 },
  baked_potato: { nutrition: 5, saturation: 6 },
  bread: { nutrition: 5, saturation: 6 },
  cooked_cod: { nutrition: 5, saturation: 6 },
  cooked_rabbit: { nutrition: 5, saturation: 6 },
  pumpkin_pie: { nutrition: 8, saturation: 4.8 },
  honey_bottle: { nutrition: 6, saturation: 1.2, ticks: 40 },
  apple: { nutrition: 4, saturation: 2.4 },
  carrot: { nutrition: 3, saturation: 3.6 },
  beef: { nutrition: 3, saturation: 1.8 },
  porkchop: { nutrition: 3, saturation: 1.8 },
  rabbit: { nutrition: 3, saturation: 1.8 },
  mutton: { nutrition: 2, saturation: 1.2 },
  chicken: { nutrition: 2, saturation: 1.2, risky: true },
  cod: { nutrition: 2, saturation: 0.4 },
  salmon: { nutrition: 2, saturation: 0.4 },
  tropical_fish: { nutrition: 1, saturation: 0.2 },
  melon_slice: { nutrition: 2, saturation: 1.2 },
  sweet_berries: { nutrition: 2, saturation: 0.4 },
  glow_berries: { nutrition: 2, saturation: 0.4 },
  cookie: { nutrition: 2, saturation: 0.4 },
  beetroot: { nutrition: 1, saturation: 1.2 },
  potato: { nutrition: 1, saturation: 0.6 },
  dried_kelp: { nutrition: 1, saturation: 0.2, ticks: 16 },
  golden_apple: { nutrition: 4, saturation: 9.6, precious: true },
  rotten_flesh: { nutrition: 4, saturation: 0.8, bad: true },
  spider_eye: { nutrition: 2, saturation: 3.2, bad: true },
  pufferfish: { nutrition: 1, saturation: 0.2, bad: true },
  poisonous_potato: { nutrition: 2, saturation: 1.2, bad: true },
};
// never eaten automatically: chorus_fruit (teleports), suspicious_stew (random effect), enchanted_golden_apple

export function foodInfo(name: string): FoodInfo | undefined {
  return FOODS[name.startsWith('minecraft:') ? name.slice(10) : name];
}

export interface EatState {
  food: number;
  health: number;
  /** hunger points the Hunger effect on the bot will still take (HungerWatch.loss); 0 or absent: none. */
  hunger?: number;
}

/** the food bar once the Hunger effect on the bot has run out (the bar itself without one). */
export function effectiveFood(s: EatState): number {
  return s.food - Math.max(0, s.hunger ?? 0);
}

/** the bad foods (rotten flesh, ...) only below this food, the Hunger effect counted: at 6 or less the body cannot sprint, at 0 it starves. */
export const BAD_FOOD_BELOW = 6;

/** The rule: eat when food < 18, or health < 10 and food < 20 (the food less what the Hunger effect will take). */
export function wantsToEat(s: EatState): boolean {
  return effectiveFood(s) < 18 || (s.health < 10 && s.food < 20);
}

/** Bedrock's effect id of Hunger (mob_effect effect_id; rotten flesh gives it). */
export const HUNGER_EFFECT = 17;
/** food exhaustion the Hunger effect adds a tick at level I (amplifier 0); 4 exhaustion take one hunger point. */
export const HUNGER_EXHAUSTION_PER_TICK = 0.005;

/** the Hunger effect on the bot (mob_effect for its own runtime id): its level and when it ends (now() ms). */
export interface SelfHunger {
  amplifier: number;
  until: number;
}

/** the hunger points the Hunger effect will still take (its exhaustion to its end, 4 a point; saturation not counted). */
export function hungerLoss(h: SelfHunger | undefined, now: number): number {
  if (!h || now >= h.until) return 0;
  const ticks = (h.until - now) / 50;
  return (ticks * HUNGER_EXHAUSTION_PER_TICK * (Math.max(0, h.amplifier) + 1)) / 4;
}

/** follows the Hunger effect on the bot from the server's mob_effect packets (add, modify, remove; a respawn clears it). */
export class HungerWatch {
  current: SelfHunger | undefined;
  private readonly unsubs: (() => void)[] = [];
  private readonly now: () => number;

  constructor(source: { on(name: string, fn: (p: Record<string, unknown>) => void): unknown }, selfId: () => bigint, now: () => number = () => performance.now()) {
    this.now = now;
    const id = (v: unknown): bigint | undefined => {
      try {
        return typeof v === 'bigint' ? v : typeof v === 'number' || typeof v === 'string' ? BigInt(v) : undefined;
      } catch {
        return undefined;
      }
    };
    const offs = [
      source.on('mob_effect', (p) => {
        if (id(p.runtime_entity_id) !== selfId() || p.effect_id !== HUNGER_EFFECT) return;
        if (p.event_id === 'remove' || p.event_id === 3) this.current = undefined;
        else this.current = { amplifier: typeof p.amplifier === 'number' ? p.amplifier : 0, until: this.now() + (typeof p.duration === 'number' ? p.duration : 0) * 50 };
      }),
      source.on('respawn', (p) => {
        if (p.state === 1) this.current = undefined;
      }),
    ];
    for (const off of offs) if (typeof off === 'function') this.unsubs.push(off as () => void);
  }

  /** Hunger points the effect will still take (0 with none). */
  loss(): number {
    return hungerLoss(this.current, this.now());
  }

  dispose(): void {
    for (const u of this.unsubs.splice(0)) u();
  }
}

/**
 * The best food among inventory slots 0..35: highest saturation plus the nutrition that is not wasted
 * (20 - food), raw chicken ranked down; golden apples only below health 6; the bad foods only when
 * nothing else is there and the food, less what the Hunger effect will take, is under BAD_FOOD_BELOW.
 * Ties: hotbar first, then the lower slot. undefined = nothing edible.
 */
export function chooseFood(slots: readonly (ItemStack | null | undefined)[], s: EatState): { slot: number; name: string; info: FoodInfo } | undefined {
  const missing = Math.max(0, 20 - s.food);
  let best: { slot: number; name: string; info: FoodInfo; score: number } | undefined;
  let worst: { slot: number; name: string; info: FoodInfo; score: number } | undefined;
  for (let slot = 0; slot < Math.min(slots.length, 36); slot++) {
    const it = slots[slot];
    if (!it || it.count <= 0) continue;
    const info = foodInfo(it.name);
    if (!info) continue;
    if (info.precious && s.health >= 6) continue;
    let score = info.saturation + Math.min(info.nutrition, missing) * 1.5 - (info.risky ? 4 : 0) - (slot >= 9 ? 0.01 : 0);
    if (missing < 1) score = info.saturation;
    const cand = { slot, name: it.name, info, score };
    if (info.bad) {
      if (!worst || score > worst.score) worst = cand;
    } else if (!best || score > best.score || (score === best.score && slot < best.slot)) {
      best = cand;
    }
  }
  const pick = best ?? (effectiveFood(s) < BAD_FOOD_BELOW ? worst : undefined);
  return pick && { slot: pick.slot, name: pick.name, info: pick.info };
}

/** natural regeneration needs the food bar at this or over. */
export const REGEN_FOOD = 18;

/** A player's full health. */
export const MAX_HEALTH = 20;

/**
 * Track RF24, docs/dev/survival.md "Health that stops short of full": a health mark natural regeneration reaches. The
 * server heals whole points, and only while a whole point fits under the max (measured on BDS 1.26.65 with food 20:
 * 19 -> 20, 18.25 -> 19.25, then 19.25 stays, as do 19.57 and 19.14 after armoured hits; the bot's reading is the
 * server's to three places): an armoured hit takes a part of a point, so the health stops up to a point short of 20 (on
 * the Realm 19.2 for 13 minutes). A mark over MAX_HEALTH - 1 is met at MAX_HEALTH - 1; a wait for a full bar would
 * never end.
 */
export function regenMark(mark: number): number {
  return Math.min(mark, MAX_HEALTH - 1);
}

/**
 * Track M15 (W5), docs/dev/survival.md "A bite while waiting": the bite for a body that waits (in a shell, or fleeing at low
 * health), every point of it kept. Of the foods carried (chooseFood's rules: no precious one at health 6 or over, a bad
 * one only with no other and the food under BAD_FOOD_BELOW), the one with the most points (nutrition), eaten once the
 * bar has room for all of it (food <= 20 - its points); with `low` (the health still to heal) and the bar under
 * REGEN_FOOD (no regeneration), the smallest that brings the bar to REGEN_FOOD (none does: the biggest) at once.
 * `keep`: this many of the foods stay uneaten (the way home), unless the bar is empty. Ties: more saturation, the
 * hotbar, the lower slot. undefined: no bite now. On the Realm a shell ate a bite at food 18 and 19 (1 or 2 of 2 points
 * kept): 18 cod in three shells, then health 5.8 with nothing to eat.
 */
export function boundedBite(slots: readonly (ItemStack | null | undefined)[], s: EatState, o: { low: boolean; keep?: number }): { slot: number; name: string; info: FoodInfo } | undefined {
  const food = effectiveFood(s);
  const room = 20 - s.food;
  if (room <= 0) return undefined;
  const good: { slot: number; name: string; info: FoodInfo; count: number }[] = [];
  const bad: { slot: number; name: string; info: FoodInfo; count: number }[] = [];
  for (let slot = 0; slot < Math.min(slots.length, 36); slot++) {
    const it = slots[slot];
    if (!it || it.count <= 0) continue;
    const info = foodInfo(it.name);
    if (!info || (info.precious && s.health >= 6)) continue;
    (info.bad ? bad : good).push({ slot, name: it.name, info, count: it.count });
  }
  const pool = good.length > 0 ? good : food < BAD_FOOD_BELOW ? bad : [];
  const total = pool.reduce((n, f) => n + f.count, 0);
  if (total === 0 || (total <= (o.keep ?? 0) && food > 0)) return undefined;
  const better = (a: (typeof pool)[number], b: (typeof pool)[number]): boolean => a.info.saturation > b.info.saturation || (a.info.saturation === b.info.saturation && a.slot < b.slot);
  let pick: (typeof pool)[number] | undefined;
  if (o.low && s.food < REGEN_FOOD) {
    // the regeneration back at once: the smallest that reaches REGEN_FOOD, else the biggest
    const need = REGEN_FOOD - s.food;
    for (const f of pool) if (f.info.nutrition >= need && (!pick || f.info.nutrition < pick.info.nutrition || (f.info.nutrition === pick.info.nutrition && better(f, pick)))) pick = f;
    if (!pick) for (const f of pool) if (!pick || f.info.nutrition > pick.info.nutrition || (f.info.nutrition === pick.info.nutrition && better(f, pick))) pick = f;
  } else {
    for (const f of pool) if (!pick || f.info.nutrition > pick.info.nutrition || (f.info.nutrition === pick.info.nutrition && better(f, pick))) pick = f;
    if (pick && pick.info.nutrition > room) return undefined; // not yet: the bar has no room for all of it
  }
  return pick && { slot: pick.slot, name: pick.name, info: pick.info };
}

/** The click that starts using the held item (click_air), BDS 1.26.60 shape. */
export function useItemTransaction(a: { hotbarSlot: number; held: ItemV4; eye: Vec3 }): Record<string, unknown> {
  return {
    transaction: {
      legacy: { legacy_request_id: 0 },
      transaction_type: 'item_use',
      actions: [],
      transaction_data: {
        action_type: 'click_air',
        trigger_type: 'player_input',
        block_position: { x: 0, y: 0, z: 0 },
        face: 255,
        hotbar_slot: a.hotbarSlot,
        hand: 'main_hand',
        held_item: a.held,
        player_pos: { ...a.eye },
        click_pos: { x: 0, y: 0, z: 0 },
        block_runtime_id: 0,
        client_prediction: 'success',
        client_cooldown_state: 'off',
      },
    },
  };
}

/** Stop using the held item (item_release / release), BDS 1.26.60 shape. */
export function releaseItemTransaction(a: { hotbarSlot: number; held: ItemV4; eye: Vec3 }): Record<string, unknown> {
  return {
    transaction: {
      legacy: { legacy_request_id: 0 },
      transaction_type: 'item_release',
      actions: [],
      transaction_data: { action_type: 'release', hotbar_slot: a.hotbarSlot, held_item: a.held, head_pos: { ...a.eye }, hand: 'main_hand' },
    },
  };
}

export type EatReason = 'not_hungry' | 'no_food' | 'busy' | 'fighting' | 'move_failed' | 'no_hotbar' | 'interrupted' | 'hit' | 'timeout' | 'refused' | 'not_ready' | 'not_started';

export interface EatResult {
  ok: boolean;
  reason?: EatReason;
  item?: string;
  slot?: number;
  foodBefore?: number;
  foodAfter?: number;
  ticks?: number;
  /** The stack came from the main inventory. */
  fetched?: boolean;
  /** Track RF43: clicks the server did not start before this one (InputLoop.itemUseState `refused`). */
  retries?: number;
  /** Track RF44: ticks waited for the held stack to settle before the clicks (pickups landing in it). */
  settled?: number;
  /** Track RF48: the bite's click went out after a throwaway one (the hand's last use was on a block: primeBite). */
  primed?: boolean;
}

export interface EatLoop {
  readonly state: { pos: Vec3; ready: boolean };
  waitTicks(n: number): Promise<void>;
  /** Track RF40: the item is in use (the input loop slows the move as the server does). */
  setItemUse?(on: boolean): void;
  /** Track RF43: what the server made of the click (the own `action` flag, InputLoop.itemUseState); absent: not known. */
  readonly itemUseState?: 'idle' | 'pending' | 'using' | 'refused' | 'ended';
}

/** Track RF43: clicks again after a bite the server did not start (a pickup raced the click), the slot announced first. */
export const USE_RETRIES = 2;
/** Track RF43: ticks a bite the server ended waits for the food to show (the attribute update trails the flag). */
const FOOD_WAIT = 10;
/** Track RF43: a bite the server ended this few ticks after the click was never under way (stopped as it started). */
const STOP_AT_ONCE = 6;
/**
 * Track RF46 (Realm check 43): inputs between a slot switch's announcement (mob_equipment) and the bite's click. The
 * server drops a click that comes a tick after a switch to its slot now and then, silently (no use event, no flag, no
 * slot sent back): on the Realm the first click of 12 of 13 bites of a farm run (each a switch from the farm's slot, the
 * click a tick after it); every click 2 ticks after a re-announcement of the same slot started (13 of 13), as did those
 * 3 or more ticks after a switch. On BDS 1.26.60 a raw click a tick after a switch started 2 of 3 standing, 2 ticks
 * after 6 of 6, a tick after a re-announcement 6 of 6.
 */
export const CLICK_AFTER_SWITCH = 3;
/**
 * Track RF48 (Realm check 44): BDS drops the first `click_air` after a use on a block (a `click_block`, a break's
 * block actions) with no answer at all (no use event, no flag, no slot sent back), however long after; the next
 * `click_air` is taken. Measured with the rf44-farm-eat probe on bds-home (BDS 1.26.60.6): 16 of 16 bite clicks whose
 * last use was a planting or a break (11 to 191 ticks before) dropped, every click after a `click_air` started (the two
 * refused with a resync were a pickup's count race). The packets of a dropped click and of the one 16 ticks later that
 * started were the same (slot, item, count, stack id, standing still, the slot announced 3 and 2 ticks before). So a
 * bite whose click comes after a use on a block (Connection.lastClick) sends one throwaway `click_air` with it, in the
 * same batch: the server drops that one and takes the bite's (9 of 9). docs/movement.md "Using an item".
 */
export function primeBite(last: HandClick | undefined): boolean {
  return last === 'block';
}

export interface EatInventory {
  readonly slots: readonly (ItemStack | null)[];
  readonly selected: number;
  rawItem(window: number, slot: number): ItemV4 | undefined;
  /** Track RF44: each change of a slot (world/inventory.ts onChange): the bite waits for the held stack to settle. */
  onChange?(fn: (window: number, slot: number | undefined) => void): () => void;
}

/**
 * Track RF44 (Realm check 41): ticks the held stack must stay unchanged before a click (a pickup's slot update is on its
 * way for about a round trip after the last one came), and the most a bite waits for that. On the Realm 8 of 11 clicks
 * of the farm's bites were not started by the server, 2 of 4 bites given up with the food unchanged: each came within a
 * second of a harvest of 20 to 67 crops, whose carrots were being picked up into the held stack.
 */
export const SETTLE_QUIET = 4;
export const SETTLE_MAX = 30;

/**
 * Track RF44: of the food chosen, the hotbar stack a pickup cannot change: a full one (a pickup goes onto a stack with
 * room, or a free slot), the chosen one when it is full already or none is; ties: the selected slot, then the lower one.
 * Only stacks of the same item and metadata in the hotbar (a stack in the main inventory would need a request to move).
 */
export function steadySlot(slots: readonly (ItemStack | null | undefined)[], slot: number, selected: number, maxStack: (name: string) => number): number {
  const it = slots[slot];
  if (!it || slot >= 9) return slot;
  const max = maxStack(it.name);
  if (it.count >= max) return slot;
  let best = -1;
  for (let i = 0; i < 9; i++) {
    const s = slots[i];
    if (s?.name !== it.name || s.metadata !== it.metadata || s.count < max) continue;
    if (best < 0 || i === selected) best = i;
  }
  return best < 0 ? slot : best;
}

export interface EatDeps {
  loop: EatLoop;
  inventory: EatInventory;
  self: { readonly food: number; readonly health: number };
  hotbar: { select(slot: number): boolean; rawItem(slot: number): ItemV4 | undefined; noteRaw?(slot: number, item: ItemV4 | undefined): void };
  /** Track RF48: `lastClick`, what the hand last did (Connection.lastClick); absent: not known, no extra click. */
  source: { queue(name: string, params: Record<string, unknown>): void; lastClick?(): HandClick | undefined };
  /** Move a stack from a main-inventory slot into the hotbar (returns the hotbar slot). */
  toHotbar?: (slot: number) => Promise<number | undefined>;
  /**
   * No food loose: take some out of the carried shulker boxes (Supply.ensure: place the box, take, pick it up).
   * True when food came out. Only asked while the body stands on dry ground and is not fighting.
   */
  fromBoxes?: (names: readonly string[], n: number) => Promise<boolean>;
  /** The body may stop to place a box now (standing, dry, not in a fight). */
  canStop?: () => boolean;
  /** hunger points the Hunger effect on the bot will still take (HungerWatch.loss). */
  hunger?: () => number;
  /** Track RF44: a drop of this item lies where the server picks it up into the inventory now (the bite waits). */
  pickupNear?: (name: string) => boolean;
  /** Track RF44: an item's stack size (container/chest.ts maxStackOf); default 64. */
  maxStack?: (name: string) => number;
  logger?: Logger;
}

/** The foods taken out of a carried box when none is loose: every food but the bad, the risky and the precious ones. */
export const BOX_FOODS: readonly string[] = Object.entries(FOODS)
  .filter(([, f]) => !f.bad && !f.risky && !f.precious)
  .map(([n]) => n);
/** How many food items one trip into a box takes out. */
export const BOX_FOOD_TAKE = 16;

export interface EatOptions {
  /** Eat even when full enough by the rule (still refused by the server at food 20). */
  force?: boolean;
  /** One health drop of this much stops eating. Default 4. */
  hardHit?: number;
  /** Re-select the slot held before eating afterwards. Default true. */
  restoreSlot?: boolean;
  /** Track M15 (W5): this food and no other (boundedBite's choice); none carried: `no_food`. */
  item?: string;
}

const EYE = 1.62;

export class EatController {
  private readonly d: EatDeps;
  private readonly log: Logger;
  private running = false;
  private cancelled: EatReason | undefined;
  readonly stats = { eaten: 0, failed: 0, interrupted: 0 };

  /** Track RF44: the loop tick each hotbar slot last changed at (-1: the whole inventory). */
  private readonly changed = new Map<number, number>();

  constructor(deps: EatDeps) {
    this.d = deps;
    this.log = deps.logger ?? silentLogger;
    deps.inventory.onChange?.((window, slot) => {
      const t = this.tick();
      if (window === 0 && t !== undefined && (slot === undefined || slot < 9)) this.changed.set(slot ?? -1, t);
    });
  }

  private tick(): number | undefined {
    const t = (this.d.loop.state as { tick?: bigint | number }).tick;
    return t === undefined ? undefined : Number(t);
  }

  /**
   * Track RF44: wait (SETTLE_MAX ticks at most) until the held stack has stayed unchanged SETTLE_QUIET ticks and, for a
   * stack with room, no drop of the food lies where the server picks it up. The server starts no bite whose click names
   * a count that is not its own, and a pickup's slot update reaches the model a round trip after the server changed the
   * stack. The ticks waited.
   */
  private async settle(slot: number, name: string): Promise<number> {
    const { loop, inventory: inv } = this.d;
    const full = (inv.slots[slot]?.count ?? 0) >= (this.d.maxStack ?? (() => 64))(name);
    let waited = 0;
    for (; waited < SETTLE_MAX && !this.cancelled; waited++) {
      const now = this.tick();
      const last = Math.max(this.changed.get(slot) ?? -Infinity, this.changed.get(-1) ?? -Infinity);
      const busy = (now !== undefined && now - last < SETTLE_QUIET) || (!full && (this.d.pickupNear?.(name) ?? false));
      if (!busy) break;
      await loop.waitTicks(1);
    }
    return waited;
  }

  get busy(): boolean {
    return this.running;
  }

  /** Stop eating now (item_release). */
  cancel(reason: EatReason = 'interrupted'): void {
    if (this.running) this.cancelled = reason;
  }

  private eye(): Vec3 {
    const p = this.d.loop.state.pos;
    return { x: p.x, y: p.y + EYE, z: p.z };
  }

  private held(slot: number): ItemV4 {
    const inv = this.d.inventory;
    return wireItemOf(inv.slots[slot], inv.rawItem(0, slot) ?? this.d.hotbar.rawItem(slot));
  }

  /** Eat the best food once (see the file comment). */
  async eat(opts: EatOptions = {}): Promise<EatResult> {
    if (this.running) return { ok: false, reason: 'busy' };
    if (!this.d.loop.state.ready) return { ok: false, reason: 'not_ready' };
    const s: EatState = { food: this.d.self.food, health: this.d.self.health, hunger: this.d.hunger?.() ?? 0 };
    if (s.food >= 20 || (!opts.force && !wantsToEat(s))) return { ok: false, reason: 'not_hungry', foodBefore: s.food };
    if (opts.item !== undefined) {
      // Track M15 (W5): the bite chosen by the caller (boundedBite), the hotbar's stack first
      const want = opts.item.replace(/^minecraft:/, '');
      const slots = this.d.inventory.slots;
      let slot = -1;
      for (let i = 0; i < Math.min(slots.length, 36) && slot < 0; i++) if (slots[i] && slots[i]!.count > 0 && slots[i]!.name.replace(/^minecraft:/, '') === want) slot = i;
      const info = foodInfo(want);
      if (slot < 0 || !info) return { ok: false, reason: 'no_food', foodBefore: s.food };
      this.running = true;
      this.cancelled = undefined;
      try {
        return await this.run({ slot, name: slots[slot]!.name, info }, s, opts);
      } finally {
        this.running = false;
      }
    }
    let pick = chooseFood(this.d.inventory.slots, s);
    // only bad food loose (or none) while the boxes hold real food: take some out first (the owner: the bot knew what
    // its boxes held but went hungry)
    if ((!pick || foodInfo(pick.name)?.bad) && this.d.fromBoxes && (this.d.canStop?.() ?? true)) {
      this.running = true;
      try {
        if (await this.d.fromBoxes(BOX_FOODS, BOX_FOOD_TAKE)) pick = chooseFood(this.d.inventory.slots, s) ?? pick;
      } finally {
        this.running = false;
      }
    }
    if (!pick) return { ok: false, reason: 'no_food', foodBefore: s.food };
    this.running = true;
    this.cancelled = undefined;
    try {
      return await this.run(pick, s, opts);
    } finally {
      this.running = false;
    }
  }

  /**
   * drink a carried item that is used like food but is no food (a milk bucket: it clears every effect, the poison
   * with it; 32 ticks of use, the bucket stays). Slots 0..35; one in the main inventory goes to the hotbar first. Hunger does
   * not matter (the server lets it be drunk at food 20). `metadata` picks one kind of a named item (a potion's
   * aux value: 12 and 13 fire resistance).
   */
  async drink(name: string, opts: EatOptions = {}, metadata?: readonly number[]): Promise<EatResult> {
    if (this.running) return { ok: false, reason: 'busy' };
    if (!this.d.loop.state.ready) return { ok: false, reason: 'not_ready' };
    const slots = this.d.inventory.slots;
    let slot = -1;
    for (let i = 0; i < Math.min(slots.length, 36) && slot < 0; i++) if (slots[i]?.name === name && (slots[i]?.count ?? 0) > 0 && (!metadata || metadata.includes(slots[i]!.metadata))) slot = i;
    if (slot < 0) return { ok: false, reason: 'no_food', item: name };
    this.running = true;
    this.cancelled = undefined;
    try {
      return await this.run({ slot, name, info: { nutrition: 0, saturation: 0 } }, { food: this.d.self.food, health: this.d.self.health }, opts);
    } finally {
      this.running = false;
    }
  }

  private async run(pick: { slot: number; name: string; info: FoodInfo }, s: EatState, opts: EatOptions): Promise<EatResult> {
    const { loop, inventory: inv, hotbar, source } = this.d;
    const base: EatResult = { ok: false, item: pick.name, foodBefore: s.food };
    let slot = pick.slot;
    if (slot >= 9) {
      const to = await this.d.toHotbar?.(slot);
      if (to === undefined) return { ...base, reason: 'move_failed' };
      slot = to;
      base.fetched = true;
    } else {
      // Track RF44: a full stack of the same food in the hotbar takes no pickup: no click of it races one
      slot = steadySlot(inv.slots, slot, inv.selected, this.d.maxStack ?? (() => 64));
    }
    base.slot = slot;
    const prev = inv.selected;
    // Track RF46: a switch's announcement goes out CLICK_AFTER_SWITCH inputs before the click (the stack's settle counts)
    let gap = 0;
    if (slot !== inv.selected) {
      if (!hotbar.select(slot)) return { ...base, reason: 'no_hotbar' };
      gap = CLICK_AFTER_SWITCH;
    }
    let settled = 0;
    for (let retry = 0; ; retry++) {
      const t0 = this.tick();
      settled += await this.settle(slot, pick.name);
      if (settled > 0) base.settled = settled;
      const passed = t0 === undefined ? settled : (this.tick() ?? t0) - t0;
      if (gap > passed && !this.cancelled) await loop.waitTicks(gap - passed);
      gap = 0;
      if (this.cancelled) return { ...base, reason: this.cancelled, ...(retry ? { retries: retry } : {}) };
      const stack0 = inv.slots[slot];
      if (stack0?.name !== pick.name) return { ...base, reason: 'interrupted', ...(retry ? { retries: retry } : {}) };
      const count0 = stack0.count;
      const click = useItemTransaction({ hotbarSlot: slot, held: this.held(slot), eye: this.eye() });
      // Track RF48: the server drops the first click into the air after a use on a block (a planting, a break): one to drop
      if (primeBite(source.lastClick?.())) {
        source.queue('inventory_transaction', click);
        base.primed = true;
      } else delete base.primed;
      source.queue('inventory_transaction', click);
      loop.setItemUse?.(true);
      let r: EatResult;
      try {
        r = await this.using(pick, slot, prev, { food0: this.d.self.food, health0: this.d.self.health, count0, base: { ...base, ...(retry ? { retries: retry } : {}) } }, opts, retry < USE_RETRIES);
      } finally {
        loop.setItemUse?.(false);
      }
      // Track RF43: the server did not start it (a pickup raced the click): the slot again, then the click with the
      // stack as the server sent it back (its answer brings the slot's content)
      if (r.reason !== 'not_started' || retry >= USE_RETRIES || this.cancelled) return r;
      hotbar.select(slot);
      await loop.waitTicks(2);
    }
  }

  /** the bite under way: wait for it to end (eaten, cut, or out of time). */
  private async using(pick: { slot: number; name: string; info: FoodInfo }, slot: number, prev: number, at: { food0: number; health0: number; count0: number; base: EatResult }, opts: EatOptions, again = false): Promise<EatResult> {
    const { loop, inventory: inv, hotbar, source } = this.d;
    const { food0, health0, count0, base } = at;
    this.log.info(`eat: ${pick.name} from slot ${slot}${base.fetched ? ' (fetched)' : ''}, food ${food0}, health ${health0}${base.settled ? `, after ${plural(base.settled, 'tick')} for the stack to settle` : ''}${base.primed ? ', a click first (the last click was on a block)' : ''}`);
    let lastHealth = health0;
    const hardHit = opts.hardHit ?? 4;
    const limit = (pick.info.ticks ?? 32) + 15;
    let ticks = 0;
    let outcome: EatReason | 'ok' | undefined;
    // Track RF40: the server ends the use after the food's use ticks; the inventory says so a tick or two later
    const useTicks = pick.info.ticks ?? 32;
    const drink = pick.info.nutrition === 0;
    for (; ticks < limit; ticks++) {
      await loop.waitTicks(1);
      if (ticks + 1 >= useTicks) loop.setItemUse?.(false);
      const now = inv.slots[slot];
      if (this.d.self.food > food0) {
        outcome = 'ok';
        break;
      }
      // Track RF43: the server's answer decides (the own `action` flag); without it, or for a drink (no food to rise), a
      // stack that shrank or changed is the bite done, as before
      const us = loop.itemUseState;
      if (us === 'refused') {
        outcome = 'not_started';
        break;
      }
      if ((us === undefined || drink) && (now?.name !== pick.name || now.count < count0)) {
        outcome = 'ok';
        break;
      }
      if (us === 'ended' && !drink) {
        // the server ended the use: eaten when the food shows it, else cut (another click on the same stack, a slot change)
        for (let i = 0; i < FOOD_WAIT && this.d.self.food <= food0; i++) await loop.waitTicks(1);
        // (ended within STOP_AT_ONCE ticks of the click: the server stopped it as it started, as for a slot it holds
        // another item in (BDS: start and stop on the same tick): not started, clicked again with the slot announced)
        outcome = this.d.self.food > food0 ? 'ok' : ticks < STOP_AT_ONCE ? 'not_started' : 'interrupted';
        break;
      }
      const h = this.d.self.health;
      // a hard hit stops eating (fight or flee first), except below 6 health where eating is the way out
      if (lastHealth - h >= hardHit && h >= 6) this.cancelled ??= 'hit';
      lastHealth = h;
      if (inv.selected !== slot) {
        outcome = 'interrupted'; // somebody switched the slot: the server stopped the use
        break;
      }
      if (this.cancelled) {
        source.queue('inventory_transaction', releaseItemTransaction({ hotbarSlot: slot, held: this.held(slot), eye: this.eye() }));
        outcome = this.cancelled;
        break;
      }
    }
    loop.setItemUse?.(false); // (the server ended the use: the move is no longer slowed)
    if (outcome === 'ok') {
      // the attribute update can trail the inventory change by a tick
      for (let i = 0; i < 5 && this.d.self.food <= food0; i++) await loop.waitTicks(1);
    }
    const result: EatResult = { ...base, ok: outcome === 'ok', foodAfter: this.d.self.food, ticks: ticks + 1 };
    if (outcome !== 'ok') result.reason = outcome ?? (food0 >= 20 ? 'refused' : 'timeout');
    if (result.ok) this.stats.eaten++;
    else if (result.reason === 'hit' || result.reason === 'interrupted') this.stats.interrupted++;
    else if (!(result.reason === 'not_started' && again)) this.stats.failed++;
    this.log.info(`eat: ${pick.name} ${result.ok ? `done after ${result.ticks} ticks` : result.reason === 'not_started' ? `not started by the server after ${result.ticks} ticks${again ? '; clicking again' : ''}` : result.reason}, food ${food0} -> ${result.foodAfter}${base.retries ? ` (${plural(base.retries, 'click')} not started before)` : ''}`);
    if ((opts.restoreSlot ?? true) && !(result.reason === 'not_started' && again) && prev !== slot && inv.selected === slot && prev >= 0 && prev < 9) hotbar.select(prev);
    return result;
  }
}
