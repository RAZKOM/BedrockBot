// Track RF36 (decision 0137 addendum, docs/dev/inventory.md "The junk rule"): which mob gear the bot may throw away.
// B12's junk rule (decision 0137) meant the worn, plain mob bows, crossbows, swords and armour a kill drops and a collect
// picks up. On the Realm (RC36) it threw away the bot's own crossbow twice (the unload at home, then the farm's deposit
// trip: it despawned) and, after a death, the emergency kit's golden chestplate, chainmail helmet and iron sword the vault
// had just given it: each was spare against what the bot owns, and nothing told the rule where a piece came from.
//
// Loot is now what the bot picked up from the ground that was not its own:
//
//   a pickup   the server's take_item_entity by the bot of an item actor (skills/survival/index.ts) whose item is mob
//              gear (junk.ts isMobGear) and carries no enchantment: loot, unless it was the bot's own throw coming back
//              (ThrownItems) or one of the stacks it dropped at its own death (tasks/after-death.ts ownDrop; Track
//              RF39: every pickup is crossed off the death's list, gear or not, so a stack taken back is never matched
//              again by a stranger's piece of that name)
//   its stack  the pickup's slot update comes a tick or more after the take (or, now and then, before it): a carried
//              count of that item identity (`gearKey`: the name, the wear, the enchantments) that rose within
//              LOOT_MATCH_MS of a pickup of that name is the loot; the identity, not the slot, is kept, so a move within
//              the inventory keeps it
//   gone       an identity whose carried count (main inventory, the armour, the offhand) falls under its loot count
//              loses the rest (stored, thrown, worn out); one that comes back from a chest is no loot then
//
// Every other piece of gear the bot carries is its own: what it carried when the session began, what came out of a chest,
// the vault, a craft or an anvil, its own drops picked up again. Those are never mob junk (`ownedGearSlots`, the junk
// rule's `keep`). With no LootMarks (a test without a survival kit) every piece is judged as before.
//
// The vault's want (`setGearWants`): the kit's names its emergency box is short of are never junk either (`guardedNames`,
// the junk rule's `protect`): an iron helmet while the box lacks a helmet is stored, for the next `!vault fill`.
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemStack } from '../../world/types.ts';
import { isMobGear, neverSpare } from './junk.ts';

/** A rise of a carried identity this close to a pickup of that name is the pickup's stack (ms, either order). */
export const LOOT_MATCH_MS = 3000;

type Slot = ItemStack | null | undefined;

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/** A piece's identity to the loot marks: the name, the wear, the enchantments. */
export function gearKey(s: Pick<ItemStack, 'name' | 'damage' | 'enchants'>): string {
  const ench = s.enchants?.length ? s.enchants.map((e) => `${e.id}:${e.lvl}`).sort().join(',') : '';
  return `${bare(s.name)}|${s.damage ?? 0}|${ench}`;
}

/** Mob gear the junk rule may judge at all: a kind mobs wear or hold, with no enchantment. */
function lootable(s: Pick<ItemStack, 'name' | 'enchants'>): boolean {
  return isMobGear(bare(s.name)) && !neverSpare(s);
}

export interface LootMarksOptions {
  /** Every slot the bot carries: the main inventory 0..35, then the worn armour and the offhand. */
  slots: () => readonly Slot[];
  now?: () => number;
  log?: Logger;
}

export class LootMarks {
  private readonly slotsNow: () => readonly Slot[];
  private readonly now: () => number;
  private readonly log: Logger;
  /** Carried counts by identity at the last look. */
  private prev: Map<string, number>;
  /** Loot by identity: how many of the carried ones came from the ground. */
  private readonly loot = new Map<string, number>();
  /** Pickups of loot whose stack has not shown up yet, by name. */
  private pending: { name: string; n: number; at: number }[] = [];
  /** Rises of a carried identity no pickup claimed yet (a slot update before its take). */
  private rises: { key: string; name: string; n: number; at: number }[] = [];
  /**
   * Track RF36: one of the stacks the bot dropped at its death (tasks/after-death.ts): picked up again it is its own, not
   * loot. Called once per pickup; true takes that stack off the death's list.
   */
  ownDrop: ((item: ItemStack) => boolean) | undefined;
  readonly stats = { picked: 0, marked: 0, own: 0, gone: 0 };

  constructor(o: LootMarksOptions) {
    this.slotsNow = o.slots;
    this.now = o.now ?? (() => Date.now());
    this.log = o.log ?? silentLogger;
    this.prev = this.counts();
  }

  private counts(): Map<string, number> {
    const m = new Map<string, number>();
    for (const s of this.slotsNow()) if (s && s.count > 0 && lootable(s)) m.set(gearKey(s), (m.get(gearKey(s)) ?? 0) + s.count);
    return m;
  }

  /** A pickup by the bot (`own`: its own throw coming back). */
  picked(item: ItemStack, own: boolean): void {
    // Track RF39: every pickup of a stack the death dropped crosses it off the death's list, gear the junk rule never
    // judges too (an enchanted crossbow, a pickaxe): on the Realm the sweep took the bot's own crossbow back without a
    // word, its entry stayed, and a plain crossbow off an armour stand 2.9 min later matched it by name as `of mine`
    const mine = !own && this.ownDrop?.(item) === true;
    if (!lootable(item)) return;
    if (own || mine) {
      this.stats.own++;
      this.log.info(`loot: picked up ${item.count} ${bare(item.name)} of mine (${own ? 'my own throw' : 'my death\'s drops'})`);
      return;
    }
    this.stats.picked++;
    this.log.info(`loot: picked up ${item.count} ${bare(item.name)} (${gearKey(item)}) from the ground: mob loot to the junk rule`);
    const t = this.now();
    const name = bare(item.name);
    let left = item.count;
    // a slot update that came first
    for (const r of this.rises) {
      if (left <= 0) break;
      if (r.name !== name || r.n <= 0 || t - r.at > LOOT_MATCH_MS) continue;
      const k = Math.min(r.n, left);
      this.mark(r.key, k);
      r.n -= k;
      left -= k;
    }
    if (left > 0) this.pending.push({ name, n: left, at: t });
  }

  private mark(key: string, n: number): void {
    this.loot.set(key, (this.loot.get(key) ?? 0) + n);
    this.stats.marked += n;
  }

  /** Read the inventory again (after every change; cheap). */
  update(): void {
    const t = this.now();
    const now = this.counts();
    for (const [key, c] of now) {
      const rise = c - (this.prev.get(key) ?? 0);
      if (rise <= 0) continue;
      const name = key.slice(0, key.indexOf('|'));
      let left = rise;
      for (const p of this.pending) {
        if (left <= 0) break;
        if (p.name !== name || p.n <= 0 || t - p.at > LOOT_MATCH_MS) continue;
        const k = Math.min(p.n, left);
        this.mark(key, k);
        p.n -= k;
        left -= k;
      }
      if (left > 0) this.rises.push({ key, name, n: left, at: t });
    }
    // loot that is no longer carried is gone (an identity's carried count under its loot count)
    for (const [key, n] of this.loot) {
      const c = now.get(key) ?? 0;
      if (c >= n) continue;
      this.stats.gone += n - c;
      if (c > 0) this.loot.set(key, c);
      else this.loot.delete(key);
    }
    this.pending = this.pending.filter((p) => p.n > 0 && t - p.at <= LOOT_MATCH_MS);
    this.rises = this.rises.filter((r) => r.n > 0 && t - r.at <= LOOT_MATCH_MS);
    this.prev = now;
  }

  /** How many of this identity are loot now. */
  lootCount(item: Pick<ItemStack, 'name' | 'damage' | 'enchants'>): number {
    return this.loot.get(gearKey(item)) ?? 0;
  }

  /**
   * The main inventory slots (0..35) holding mob gear of the bot's own (not loot). Of an identity some of whose pieces
   * are loot, the loot ones are taken from the end of the inventory (a pickup fills the first free slot from the hotbar
   * on, so a piece the bot had before sits nearer the start).
   */
  ownedSlots(): Set<number> {
    this.update();
    const slots = this.slotsNow();
    const out = new Set<number>();
    const left = new Map(this.loot);
    for (let i = Math.min(35, slots.length - 1); i >= 0; i--) {
      const s = slots[i];
      if (!s || s.count <= 0 || !lootable(s)) continue;
      const key = gearKey(s);
      const l = left.get(key) ?? 0;
      if (l >= s.count) {
        left.set(key, l - s.count);
        continue;
      }
      if (l > 0) left.set(key, 0);
      out.add(i);
    }
    return out;
  }
}

const marksOf = new WeakMap<object, LootMarks>();
const wantsOf = new WeakMap<object, () => Iterable<string>>();
const ownDropsOf = new WeakMap<object, (item: ItemStack) => boolean>();

/** Track RF36: the after-death coordinator registers its check of a pickup against the stacks the death dropped. */
export function setOwnDrops(inv: object, fn: ((item: ItemStack) => boolean) | undefined): void {
  if (fn) ownDropsOf.set(inv, fn);
  else ownDropsOf.delete(inv);
}

/** One of the stacks the bot's last death dropped (false with no coordinator). */
export function isOwnDrop(inv: object, item: ItemStack): boolean {
  return ownDropsOf.get(inv)?.(item) ?? false;
}

/** The survival kit registers (or, at dispose, removes) the bot's LootMarks under its inventory model. */
export function setLootMarks(inv: object, m: LootMarks | undefined): void {
  if (m) marksOf.set(inv, m);
  else marksOf.delete(inv);
}

/** The bot's LootMarks for `inv`, if a survival kit runs on it. */
export function lootMarksOf(inv: object): LootMarks | undefined {
  return marksOf.get(inv);
}

/** Track RF36: the vault registers the names its emergency box is short of (never junk while it is). */
export function setGearWants(inv: object, fn: (() => Iterable<string>) | undefined): void {
  if (fn) wantsOf.set(inv, fn);
  else wantsOf.delete(inv);
}

/** The bot's own mob gear among the main inventory slots (empty with no LootMarks: everything is judged as before). */
export function ownedGearSlots(inv: object): ReadonlySet<number> {
  return marksOf.get(inv)?.ownedSlots() ?? new Set<number>();
}

/** Item names never junk now: the vault's emergency box is short of them. */
export function guardedNames(inv: object): string[] {
  try {
    return [...(wantsOf.get(inv)?.() ?? [])];
  } catch {
    return [];
  }
}
