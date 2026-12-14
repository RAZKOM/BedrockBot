// The flight kit (docs/dev/flight-kit.md "The kit"): the elytra, the firework rockets and
// the shulker box that holds fireworks. Pure helpers over the inventory model: what the kit is, how
// many rockets are at hand, whether the elytra may still fly, and the owner's supply lines.
//
// A "fireworks box" is any shulker box whose NBT `Items` are firework rockets only (an empty box is
// not one; the owner can name one with `!fly box <slot>`, see `FlightKitMemory`). The kit is never
// dropped by the keeper, never stashed, never unloaded, never used as the stash box, and kept by
// `!drop all` / `!drop items`; `!drop flightkit` drops it.
import { DEFAULT_MEND_AT, durabilityLeft, hasMending, maxDurability, mendReserve, unbreakingLevel } from '../survival/tools.ts';
import { isShulkerBox, shulkerContents, shulkerSlotsUsed } from '../container/chest.ts';
import { renewalsWord } from '../items/anvil.ts';
import type { ItemStack } from '../../world/types.ts';
import { plural } from '../../chat/style.ts';
import { ROCKETS_PER_CRAFT } from './rockets.ts';

export const ROCKET = 'firework_rocket';
export const ELYTRA = 'elytra';
/** An elytra breaks in the air: land with this many uses above `toolWearLimit`. */
export const ELYTRA_RESERVE = 20;

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

export function isRocket(name: string): boolean {
  return bare(name) === ROCKET;
}

export function isElytra(name: string): boolean {
  return bare(name) === ELYTRA;
}

/** A shulker box item whose contents (NBT `Items`) are firework rockets only. `raw`: the wire item. */
export function isFireworksBox(name: string, raw: unknown): boolean {
  if (!isShulkerBox(name)) return false;
  if (shulkerSlotsUsed(raw) === 0) return false;
  const c = shulkerContents(raw);
  const kinds = Object.keys(c);
  return kinds.length > 0 && kinds.every((k) => isRocket(k));
}

/** Rockets inside a fireworks box (0 for any other item). */
export function boxRockets(name: string, raw: unknown): number {
  if (!isShulkerBox(name)) return 0;
  return shulkerContents(raw)[ROCKET] ?? 0;
}

/**
 * An item that belongs to the flight kit by its name alone: the elytra and the rockets. (A fireworks
 * box needs the raw item: `isFireworksBox`.) Used by the keeper, the stash and the unloader.
 */
export function isFlightKitItem(name: string): boolean {
  return isElytra(name) || isRocket(name);
}

/** The slots a box memory remembers: the owner's named box (`!fly box <slot>`), by inventory slot. */
export interface FlightKitMemory {
  /** The inventory slot the owner named as the fireworks box (any shulker box there counts). */
  namedBoxSlot?: number | undefined;
  /** Track SB2: the elytra flown last, as it came off the back (FlightKitOps.wearChestplate): the tie-break of `elytraAtHand`. */
  lastElytra?: ElytraMark | undefined;
}

/** Track SB2: an elytra known again by what its stack says (its wear, enchantments, prior work and name). */
export interface ElytraMark {
  damage: number;
  enchants: string;
  repairCost: number;
  customName?: string;
}

export function elytraMark(it: Pick<ItemStack, 'damage' | 'enchants' | 'repairCost' | 'customName'>): ElytraMark {
  const ench = [...(it.enchants ?? [])].sort((a, b) => a.id - b.id || a.lvl - b.lvl).map((e) => `${e.id}:${e.lvl}`).join(',');
  return { damage: it.damage ?? 0, enchants: ench, repairCost: it.repairCost ?? 0, ...(it.customName ? { customName: it.customName } : {}) };
}

const sameMark = (a: ElytraMark, b: ElytraMark): boolean => a.damage === b.damage && a.enchants === b.enchants && a.repairCost === b.repairCost && (a.customName ?? '') === (b.customName ?? '');

/**
 * Track SB2 (RC24 F2: a worn plain elytra given into an earlier slot became the one in use, and the repair chore renewed
 * it as such): the carried elytra the kit puts on when none is worn, and the one the stock rule counts as at hand. Not the
 * first in slot order: Mending first (the bot's own elytra keeps up by experience), then the most uses left, then the one
 * flown last (`last`), then the first slot. -1: none carried.
 */
export function elytraAtHand(slots: readonly (ItemStack | null | undefined)[], last?: ElytraMark): number {
  let best = -1;
  let key: [number, number, number] | undefined;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    if (!s || s.count <= 0 || !isElytra(s.name)) continue;
    const k: [number, number, number] = [hasMending(s) ? 1 : 0, durabilityLeft(s) ?? elytraMax(), last && sameMark(elytraMark(s), last) ? 1 : 0];
    if (!key || k[0] > key[0] || (k[0] === key[0] && (k[1] > key[1] || (k[1] === key[1] && k[2] > key[2])))) {
      best = i;
      key = k;
    }
  }
  return best;
}

/** The kit memory of a task (the fly commands set it; the keeper, the stash and the unloader read it). */
const memories = new WeakMap<object, FlightKitMemory>();
export function flightKitMemoryOf(task: object | undefined): FlightKitMemory {
  if (!task) return {};
  let m = memories.get(task);
  if (!m) {
    m = {};
    memories.set(task, m);
  }
  return m;
}

/** The inventory slots (0..35) the flight kit occupies now: the elytra, every rocket stack and the fireworks box. */
export function flightKitSlots(inv: KitInventory, task: object | undefined): Set<number> {
  const out = new Set<number>();
  const k = readKit(inv, flightKitMemoryOf(task));
  inv.slots.slice(0, 36).forEach((s, i) => {
    if (!s || s.count <= 0) return;
    if (isElytra(s.name) || isRocket(s.name) || i === k.boxSlot) out.add(i);
  });
  return out;
}

export interface KitInventory {
  readonly slots: readonly (ItemStack | null)[];
  rawItem?(window: number, slot: number): unknown;
  window?(id: number): { readonly slots: readonly (ItemStack | null)[] } | undefined;
}

export interface FlightKit {
  /** Inventory slot of an elytra (the first), or -1. */
  elytraSlot: number;
  /** The elytra is worn (armour slot 1). */
  elytraWorn: boolean;
  /** Uses left on the elytra at hand (worn first), undefined without one. */
  elytraLeft: number | undefined;
  /** The elytra at hand has Mending: it is set aside at its mending reserve (elytraWornLimit), not flown until it breaks. */
  elytraMending?: boolean;
  /** the Unbreaking level of the elytra at hand (absent: none): a trip costs it a share of the uses (wear.ts useShare). */
  elytraUnbreaking?: number;
  /** Track K11: the anvil's prior-work tag of the elytra at hand (absent: never renewed): `!fly status` says the renewals left. */
  elytraRepairCost?: number;
  /** Rockets in the hotbar (slots 0..8) and in the whole inventory. */
  rocketsHotbar: number;
  rockets: number;
  /** Inventory slot of the fireworks box (the named slot first, else the box holding most), or -1. */
  boxSlot: number;
  /** Rockets inside the box. */
  boxRockets: number;
}

/** The kit as the inventory shows it now. */
export function readKit(inv: KitInventory, memory: FlightKitMemory = {}): FlightKit {
  const slots = inv.slots.slice(0, 36);
  const worn = inv.window?.(120)?.slots[1] ?? null;
  const elytraWorn = !!worn && isElytra(worn.name);
  // (Track SB2: the one at hand by its worth, not the first in slot order: elytraAtHand)
  const elytraSlot = elytraAtHand(slots, memory.lastElytra);
  let rockets = 0;
  let rocketsHotbar = 0;
  let boxSlot = -1;
  let box = 0;
  const named = memory.namedBoxSlot;
  slots.forEach((s, i) => {
    if (!s || s.count <= 0) return;
    if (isRocket(s.name)) {
      rockets += s.count;
      if (i < 9) rocketsHotbar += s.count;
    }
    if (isShulkerBox(s.name)) {
      const raw = inv.rawItem?.(0, i);
      const n = boxRockets(s.name, raw);
      const isNamed = named === i;
      if (isNamed || isFireworksBox(s.name, raw)) {
        if (boxSlot < 0 || isNamed || (named !== boxSlot && n > box)) {
          boxSlot = i;
          box = n;
        }
      }
    }
  });
  const piece = elytraWorn ? worn : elytraSlot >= 0 ? slots[elytraSlot] : null;
  const elytraLeft = piece ? durabilityLeft(piece) : undefined;
  const elytraMending = !!piece && hasMending(piece);
  const elytraUnbreaking = piece ? unbreakingLevel(piece) : 0;
  const elytraRepairCost = piece?.repairCost ?? 0;
  return { elytraSlot, elytraWorn, elytraLeft, ...(elytraMending ? { elytraMending } : {}), ...(elytraUnbreaking > 0 ? { elytraUnbreaking } : {}), ...(elytraRepairCost > 0 ? { elytraRepairCost } : {}), rocketsHotbar, rockets, boxSlot, boxRockets: box };
}

/**
 * `toolWearLimit` + the reserve: at or under this many uses the elytra is "worn" (no takeoff; land now). A Mending elytra
 * (`kit.elytraMending`) is set aside earlier, at its mending reserve (DEFAULT_MEND_AT percent: 44 of 432 uses), so it
 * is mended (`!mend`) instead of flown until it breaks.
 */
export function elytraWornLimit(toolWearLimit: number, kit?: Pick<FlightKit, 'elytraMending'>): number {
  const base = toolWearLimit + ELYTRA_RESERVE;
  return kit?.elytraMending ? Math.max(base, mendReserve(ELYTRA, DEFAULT_MEND_AT)) : base;
}

export function elytraMax(): number {
  return maxDurability(ELYTRA) ?? 432;
}

/** `elytra worn: 25 uses left; I will not fly until it is mended or replaced` */
export function elytraWornLine(left: number, mending = false): string {
  return mending ? `elytra set aside to be mended: ${plural(left, 'use')} left (it has Mending: !mend); I will not fly it until then` : `elytra worn: ${plural(left, 'use')} left; I will not fly until it is mended or replaced`;
}

/**
 * `fireworks low: 9 rockets left and the box is empty; give me more (drop them or !bring firework_rocket 64)`; with no
 * fireworks box carried (`box` false) `... left and no fireworks box; ...` (W5, Track FR2: it said the box was empty with
 * none carried, and named the item `fireworks_rocket`, which `!bring` does not know).
 */
export function fireworksLowLine(rockets: number, box = true): string {
  return `fireworks low: ${rockets} rocket${rockets === 1 ? '' : 's'} left and ${box ? 'the box is empty' : 'no fireworks box'}; give me more (drop them or !bring firework_rocket 64)`;
}

/** `kept the flight kit (elytra, 23 rockets, the fireworks box); !drop flightkit drops it` */
export function keptKitLine(kit: FlightKit): string {
  const parts: string[] = [];
  if (kit.elytraSlot >= 0 || kit.elytraWorn) parts.push('elytra');
  if (kit.rockets > 0) parts.push(`${kit.rockets} rocket${kit.rockets === 1 ? '' : 's'}`);
  if (kit.boxSlot >= 0) parts.push('the fireworks box');
  return `kept the flight kit (${parts.join(', ')}); !drop flightkit drops it`;
}

export type KitRefusal = 'no_elytra' | 'elytra_worn' | 'no_rockets';

/**
 * Whether a flight may start: an elytra (worn or carried) above the worn limit, and rockets at hand
 * (in the inventory or in the box). The reply text for a refusal.
 */
/** `otherRockets`: rockets in the other carried shulker boxes (Supply.carried), taken out before the takeoff. */
export function kitReady(kit: FlightKit, toolWearLimit: number, otherRockets = 0): { ok: true } | { ok: false; reason: KitRefusal; line: string } {
  if (!kit.elytraWorn && kit.elytraSlot < 0) return { ok: false, reason: 'no_elytra', line: 'fly: no elytra (I need one in the inventory or on my back)' };
  if (kit.elytraLeft !== undefined && kit.elytraLeft <= elytraWornLimit(toolWearLimit, kit)) return { ok: false, reason: 'elytra_worn', line: elytraWornLine(kit.elytraLeft, kit.elytraMending) };
  if (kit.rockets === 0 && kit.boxRockets === 0 && otherRockets <= 0) return { ok: false, reason: 'no_rockets', line: 'fly: no firework rockets (give me some, or a shulker box of them)' };
  return { ok: true };
}

/**
 * docs/dev/flight.md "A flight from the box alone": the rockets a takeoff, a hop or a route is
 * simulated with before the flight starts. The loose rockets (the hotbar's, else the inventory's) when there are any:
 * a flight with loose rockets is decided as before, on fewer rockets than it may have after a refill, which only ever
 * makes the check stricter. With none loose, the rockets the flight will have once FlyProcess.prepare has refilled the
 * hotbar: up to a stack from the fireworks box, else from the other carried boxes (`otherRockets`, Supply.carried).
 * Before, a kit of the box alone was simulated with 0 rockets: every takeoff fell short ("it needs a rocket"), the
 * command said there was no clear climb and walked the whole way, and the refill that would have given it rockets was
 * never reached.
 */
export function rocketsForFlight(kit: Pick<FlightKit, 'rockets' | 'rocketsHotbar' | 'boxRockets'>, otherRockets = 0): number {
  const loose = kit.rocketsHotbar || kit.rockets;
  if (loose > 0) return loose;
  if (kit.boxRockets > 0) return Math.min(64, kit.boxRockets);
  return Math.min(64, Math.max(0, otherRockets));
}

/**
 * docs/dev/flight-kit.md "Rockets by need", decision 0143: an automatic flight's rockets against its need.
 * The need is ROCKET_NEED_MARGIN times the energy model's rockets for the way (plan.ts estimateRockets, the climb as the
 * trip readiness counts it: rockets.ts tripRocketNeed doubles it the same way): the Realm's flight of 1 490 blocks fired
 * 9 to 10 where the model says 8, crafted rockets burn shorter, a go-around or a valley's climb costs more. `fireworksMin`
 * is no part of it: it is the hotbar's refill threshold (the box) and when the owner is asked for more.
 */
export const ROCKET_NEED_MARGIN = 2;

/** the rockets an automatic flight wants at hand before it starts, from the energy model's `estimate`. */
export function rocketNeed(estimate: number): number {
  return Math.max(1, Math.ceil(ROCKET_NEED_MARGIN * Math.max(0, estimate)));
}

/** every rocket at hand for a flight: loose, in the fireworks box and in the other carried boxes (`otherRockets`). */
export function rocketsAtHand(kit: Pick<FlightKit, 'rockets' | 'boxRockets'>, otherRockets = 0): number {
  return kit.rockets + kit.boxRockets + Math.max(0, otherRockets);
}

/**
 * `14 rockets at hand (loose, in the boxes) and the flight of 600 blocks needs about 16: give me 2 more, or 1 paper and 1
 * gunpowder` (a walk's reason). Track FR1: what would help is said (the trip readiness has crafted what it carried).
 */
export function rocketsShortLine(have: number, need: number, distance: number): string {
  const more = Math.max(1, need - have);
  const pairs = Math.ceil(more / ROCKETS_PER_CRAFT);
  return `${have} rocket${have === 1 ? '' : 's'} at hand (loose, in the boxes) and the flight of ${plural(Math.round(distance), 'block')} needs about ${need}: give me ${more} more, or ${pairs} paper and ${pairs} gunpowder`;
}

/** Track FR1: a flight this long or longer says what it will cost in its first line (tripPriceLine). */
export const PRICE_SAID_FROM = 1000;

/**
 * Track FR1, docs/dev/flight-kit.md "Long trips with no box": a long flight's price, said up front:
 * `about 9 rockets of the 45 at hand and 119 of the elytra's uses`; `crafted`: of those at hand, the ones crafted for it
 * from what is carried (` (60 crafted from what I carry)`). `rockets`: the energy model's for the rockets at hand
 * (plan.ts estimateRockets, LONG_BURN_PER for crafted ones); `uses`: the flight's seconds (the server takes one a second).
 */
// (W6, Track FR2: `short`, fewer at hand than the flight's need: the rockets at hand are said once, by the line of
// their own (rocketsUnderNeedLine); the price said `about 15 rockets of the 4 at hand` beside it)
export function tripPriceLine(rockets: number, have: number, uses: number, crafted = 0, short = false): string {
  return `about ${plural(rockets, 'rocket')}${short ? '' : ` of the ${have} at hand${crafted > 0 ? ` (${crafted} crafted from what I carry)` : ''}`} and ${uses} of the elytra's uses`;
}

/**
 * W6, Track FR2: a flight that goes on fewer rockets than its need (rocketNeed: twice the energy model's): `fly: 4
 * rockets at hand, under the 30 I want for this flight: if they run out I come down and walk the rest`.
 */
export function rocketsUnderNeedLine(have: number, need: number): string {
  return `fly: ${plural(have, 'rocket')} at hand, under the ${need} I want for this flight: if they run out I come down and walk the rest`;
}

/**
 * `!fly status`'s rocket line: the rockets at hand, the fireworks box (or that there is none: nothing refills
 * the hotbar then), and what a flight of `flyMin` blocks and one of 1 000 burn (the energy model, `estimate`) and want at
 * hand (rocketNeed). `fly: rockets: 30 at hand; no fireworks box (...); a 50-block flight burns about 1 (wants 2 at
 * hand), a 1000-block one about 6 (wants 12)`.
 */
export function rocketsStatusLine(kit: Pick<FlightKit, 'rockets' | 'boxRockets' | 'boxSlot'>, otherRockets: number, flyMin: number, fireworksMin: number, estimate: (distance: number) => number): string {
  const have = rocketsAtHand(kit, otherRockets);
  const box = kit.boxSlot >= 0 ? `the fireworks box holds ${kit.boxRockets}` : `no fireworks box (nothing refills the hotbar under fireworksMin ${fireworksMin})`;
  const short = Math.max(1, Math.round(flyMin));
  const of = (dist: number): string => `${estimate(dist)} (wants ${rocketNeed(estimate(dist))} at hand)`;
  return `fly: rockets: ${have} at hand${otherRockets > 0 ? ` (${otherRockets} in my other boxes)` : ''}; ${box}; a ${short}-block flight burns about ${of(short)}, a 1000-block one about ${of(1000)}`;
}

/**
 * docs/dev/flight-routes.md "A window refills its rockets from the box": a corridor window under a roof
 * with this many loose rockets or more is proven and flown on them, as before the track (no refill is looked at): twice
 * the most seen. The Realm's cave logs: proofs planned 1 to 4 rockets (n 11), windows fired 2 to 4 (n 8); the corridor
 * e2e's bore 0 to 2 and 1 to 2. A window that needs more than the hand holds is bailed out by its own tracker (a partial
 * plan, the sink to the floor), never flown dry.
 */
export const WINDOW_ROCKETS_SURE = 8;
/**
 * the rockets a window keeps over what its proof's plan fires before it flies without a refill: the trackers
 * plan again in the air (a shorter burn than planned, a correction) and may fire one more than the proof each time; two
 * covers the re-plans of the windows measured (1 to 4 a window) without a refill for every low hand.
 */
export const WINDOW_ROCKET_RESERVE = 2;

/**
 * the rockets a corridor window under a roof is proven with. The loose ones (as before) when there are
 * WINDOW_ROCKETS_SURE or more or no refill can be made where the body stands; else what the hotbar holds after the
 * refill (up to a stack from the fireworks box), the F13 rule (`rocketsForFlight`) carried over to a hand that is low
 * rather than empty: a window is decided on the rockets it will have.
 */
export function rocketsForWindow(kit: Pick<FlightKit, 'rockets' | 'rocketsHotbar' | 'boxRockets'>, refill: boolean): number {
  const loose = kit.rocketsHotbar || kit.rockets;
  if (loose >= WINDOW_ROCKETS_SURE || !refill || kit.boxRockets <= 0) return loose;
  return Math.max(loose, Math.min(64, kit.rocketsHotbar + kit.boxRockets));
}

/**
 * a window refills before it flies when its loose rockets are fewer than its proof's plan fires plus
 * WINDOW_ROCKET_RESERVE (and fewer than WINDOW_ROCKETS_SURE: with that many nothing changes). `planRockets` undefined
 * (no proof): the loose ones under WINDOW_ROCKETS_SURE.
 */
export function windowRefillWanted(loose: number, planRockets?: number): boolean {
  if (loose >= WINDOW_ROCKETS_SURE) return false;
  if (planRockets === undefined) return true;
  return loose < planRockets + WINDOW_ROCKET_RESERVE;
}

/** `elytra 410/432, 23 rockets (16 in the hotbar), box 64` for status lines. */
/**
 * Track FR4 (W4): the line of an elytra swapped in for a trip after `!fly`'s reply named the one worn (the takeoff's
 * checks, tasks/process/elytra.ts forTrip): the reply's elytra is not the one that flies.
 */
export function spareOnLine(before: number | undefined, after: number | undefined): string {
  return `fly: the elytra I wore (${before ?? '?'}/${elytraMax()}) does not cover this trip: flying on another (${after ?? '?'}/${elytraMax()})`;
}

export function kitLine(kit: FlightKit, o: { renewals?: boolean } = {}): string {
  // Track K11: `!fly status` (o.renewals) says the renewals left of an elytra renewed at an anvil: `elytra 235/432 (on, 1 renewal left)`
  const tags = [...(kit.elytraWorn ? ['on'] : []), ...(o.renewals && renewalsWord(kit.elytraRepairCost) ? [renewalsWord(kit.elytraRepairCost)] : [])];
  const el = kit.elytraWorn || kit.elytraSlot >= 0 ? `elytra ${kit.elytraLeft ?? '?'}/${elytraMax()}${tags.length ? ` (${tags.join(', ')})` : ''}` : 'no elytra';
  const box = kit.boxSlot >= 0 ? `, box ${kit.boxRockets}` : ', no box';
  return `${el}, ${kit.rockets} rocket${kit.rockets === 1 ? '' : 's'} (${kit.rocketsHotbar} in the hotbar)${box}`;
}

/**
 * The owner's supply lines: each one once, and not again until what it
 * reports changed (the rocket count, the uses left). Checked after a landing and before a refused flight.
 */
export class SupplyWatch {
  private saidRockets: number | undefined;
  private saidUses: number | undefined;

  /**
   * The lines to say now (none when nothing is low or it was said for this count already). `rocketsSaid` (Track FR3, W4):
   * another line of the trip says the rockets already (the warning of a flight on fewer than its need, the walk after an
   * out-of-rockets landing): this count is taken as said, so a trip says its rockets once, not three times.
   */
  check(kit: FlightKit, fireworksMin: number, toolWearLimit: number, o: { rocketsSaid?: boolean } = {}): string[] {
    const out: string[] = [];
    if (kit.boxRockets === 0 && kit.rockets < fireworksMin && (kit.elytraWorn || kit.elytraSlot >= 0)) {
      if (this.saidRockets !== kit.rockets) {
        this.saidRockets = kit.rockets;
        if (!o.rocketsSaid) out.push(fireworksLowLine(kit.rockets, kit.boxSlot >= 0));
      }
    } else this.saidRockets = undefined;
    if (kit.elytraLeft !== undefined && kit.elytraLeft <= elytraWornLimit(toolWearLimit, kit)) {
      if (this.saidUses !== kit.elytraLeft) {
        this.saidUses = kit.elytraLeft;
        out.push(elytraWornLine(kit.elytraLeft, kit.elytraMending));
      }
    } else this.saidUses = undefined;
    return out;
  }
}
