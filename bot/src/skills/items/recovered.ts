// A player's things the bot fetched (`!recover`, docs/death.md "Fetching your things", decision 0165 addendum) stay
// that player's until they are handed back. The bot's own rules must leave them alone: the junk rule, the armour and
// elytra swaps, mending, the kit and the storage (in a test the bot put on a recovered iron chestplate within 1.5 s).
//
// The marks are kept by slot and by item identity (`itemPrint`: the name, metadata, wear, enchantments, an anvil
// name, a rocket's flight), so they follow the items when the bot moves them within its inventory:
//
//   a move       a slot loses marked items and another slot gains items of the same identity: the mark moves there
//                (also when the two changes arrive in separate updates, up to MOVE_GRACE_MS apart)
//   a merge      picked up onto a stack of the bot's own (10 cobblestone + 20 of the player's): 20 of that slot are
//                marked; what the bot uses of the stack comes out of its own part first
//   a capture    while `capture(owner)` runs (the pick-up at the death spot, the teleport), items that are new to the
//                inventory (more of that identity than before, not a move) are marked as the owner's
//   gone         marked items that leave the inventory and come back nowhere within MOVE_GRACE_MS (handed over, put
//                in a chest, dropped, eaten, the bot died) lose their mark
//
// The slots are one list: the main inventory 0..35, the worn armour 36..39 (head, chest, legs, feet: window 120) and
// the offhand 40 (window 119). The checks for the rest of the bot are `recoveredSlots(inv)` (main inventory slots)
// and `recoveredWorn(inv)` (the armour and offhand indices), both empty when nothing is held for anyone.
import type { ItemStack } from '../../world/types.ts';
import { silentLogger, type Logger } from '../../log.ts';

/** The first armour index in the slot list (window 120's slot 0, the head). */
export const ARMOR_BASE = 36;
/** The offhand's index in the slot list (window 119's slot 0). */
export const OFFHAND_INDEX = 40;
/** Marked items that left a slot count as moved when they show up elsewhere this soon (ms). */
export const MOVE_GRACE_MS = 3000;

type Slot = ItemStack | null | undefined;

/** An item's identity: what makes two stacks the same thing to a player. */
export function itemPrint(s: ItemStack): string {
  const ench = s.enchants?.length ? s.enchants.map((e) => `${e.id}:${e.lvl}`).sort().join(',') : '';
  return [s.name, s.metadata ?? 0, s.damage ?? 0, ench, s.customName ?? '', s.flight ?? ''].join('|');
}

export interface Mark {
  /** The index in the slot list (0..35 main, 36..39 worn, 40 offhand). */
  slot: number;
  /** The player the items belong to (as typed in `!recover`, any case). */
  owner: string;
  print: string;
  name: string;
  /** How many of that slot are the owner's. */
  count: number;
}

interface Pending {
  print: string;
  n: number;
  at: number;
  /** The owner of marked items that left a slot; undefined: the bot's own items that left a slot. */
  owner?: string;
  name: string;
}

interface Snap {
  print: string;
  name: string;
  count: number;
}

export interface RecoveredMarksOptions {
  /** The slot list now (main 0..35, then the worn armour and the offhand). */
  slots: () => readonly Slot[];
  now?: () => number;
  log?: Logger;
}

export class RecoveredMarks {
  private readonly slotsNow: () => readonly Slot[];
  private readonly now: () => number;
  private readonly log: Logger;
  private prev: (Snap | undefined)[];
  private marks: Mark[] = [];
  private pending: Pending[] = [];
  private capturing: string | undefined;
  readonly stats = { captured: 0, moved: 0, lost: 0 };

  constructor(o: RecoveredMarksOptions) {
    this.slotsNow = o.slots;
    this.now = o.now ?? (() => Date.now());
    this.log = o.log ?? silentLogger;
    this.prev = snapshot(this.slotsNow());
  }

  /** From now on, items new to the inventory are `owner`'s (until endCapture). */
  capture(owner: string): void {
    this.update();
    this.capturing = owner;
  }

  endCapture(): void {
    this.update();
    this.capturing = undefined;
  }

  /** Who the running capture is for. */
  capturingFor(): string | undefined {
    return this.capturing;
  }

  /** Read the inventory again and move, add or drop marks (call it after every inventory change; cheap). */
  update(): void {
    const t = this.now();
    const now = snapshot(this.slotsNow());
    const n = Math.max(now.length, this.prev.length);
    const losses: { slot: number; print: string; name: string; n: number }[] = [];
    const gains: { slot: number; print: string; name: string; n: number }[] = [];
    for (let i = 0; i < n; i++) {
      const p = this.prev[i];
      const c = now[i];
      if (p && c?.print !== p.print) {
        losses.push({ slot: i, print: p.print, name: p.name, n: p.count });
        if (c) gains.push({ slot: i, print: c.print, name: c.name, n: c.count });
      } else if (p && c) {
        const d = c.count - p.count;
        if (d < 0) losses.push({ slot: i, print: p.print, name: p.name, n: -d });
        else if (d > 0) gains.push({ slot: i, print: c.print, name: c.name, n: d });
      } else if (c) gains.push({ slot: i, print: c.print, name: c.name, n: c.count });
    }
    // the marks of each slot keep what the slot still holds of their item (the bot's own part of a stack goes first)
    for (const l of losses) {
      const here = this.marks.filter((m) => m.slot === l.slot && m.print === l.print);
      const marked = here.reduce((a, m) => a + m.count, 0);
      const c = now[l.slot];
      let keep = Math.min(marked, c?.print === l.print ? c.count : 0);
      let markedLost = 0;
      for (const m of here) {
        const k = Math.min(m.count, keep);
        keep -= k;
        const lost = m.count - k;
        if (lost > 0) {
          this.pending.push({ print: m.print, n: lost, at: t, owner: m.owner, name: m.name });
          markedLost += lost;
        }
        m.count = k;
      }
      const own = l.n - markedLost;
      if (own > 0) this.pending.push({ print: l.print, n: own, at: t, name: l.name });
    }
    for (const g of gains) {
      let left = g.n;
      // marked items that left a slot come back here first (a move), then the bot's own (a move of its own things)
      for (const mine of [true, false]) {
        for (const p of this.pending) {
          if (left <= 0) break;
          if (p.print !== g.print || p.n <= 0 || (p.owner !== undefined) !== mine) continue;
          const k = Math.min(p.n, left);
          p.n -= k;
          left -= k;
          if (p.owner !== undefined) {
            this.add(g.slot, p.owner, g.print, g.name, k);
            this.stats.moved += k;
          }
        }
      }
      if (left > 0 && this.capturing !== undefined) {
        this.add(g.slot, this.capturing, g.print, g.name, left);
        this.stats.captured += left;
      }
    }
    // marked items that showed up nowhere in time are gone (handed over, stored, dropped, eaten)
    for (const p of this.pending) {
      if (p.n > 0 && t - p.at > MOVE_GRACE_MS && p.owner !== undefined) {
        this.stats.lost += p.n;
        this.log.info(`recovered: ${p.n} ${p.name} of ${p.owner}'s left the inventory`);
        p.n = 0;
      }
    }
    this.pending = this.pending.filter((p) => p.n > 0 && t - p.at <= MOVE_GRACE_MS);
    this.marks = this.marks.filter((m) => m.count > 0);
    this.prev = now;
  }

  private add(slot: number, owner: string, print: string, name: string, n: number): void {
    const m = this.marks.find((x) => x.slot === slot && x.print === print && x.owner.toLowerCase() === owner.toLowerCase());
    if (m) m.count += n;
    else this.marks.push({ slot, owner, print, name, count: n });
  }

  /** Every mark (a copy), or only `owner`'s. */
  list(owner?: string): Mark[] {
    this.update();
    const o = owner?.toLowerCase();
    return this.marks.filter((m) => o === undefined || m.owner.toLowerCase() === o).map((m) => ({ ...m }));
  }

  /** The slot list indices holding someone's (or `owner`'s) things. */
  slots(owner?: string): Set<number> {
    return new Set(this.list(owner).map((m) => m.slot));
  }

  /** The players the bot holds things for. */
  owners(): string[] {
    const out = new Map<string, string>();
    for (const m of this.list()) out.set(m.owner.toLowerCase(), m.owner);
    return [...out.values()];
  }

  /** Stacks (marked slots) and items held for `owner`. */
  held(owner: string): { stacks: number; items: number } {
    const l = this.list(owner);
    return { stacks: new Set(l.map((m) => m.slot)).size, items: l.reduce((a, m) => a + m.count, 0) };
  }

  /** Forget `owner`'s marks (all, or on these slots): the items were handed over or put away on purpose. */
  release(owner: string, slots?: Iterable<number>): void {
    this.update();
    const o = owner.toLowerCase();
    const only = slots ? new Set(slots) : undefined;
    this.marks = this.marks.filter((m) => m.owner.toLowerCase() !== o || (only !== undefined && !only.has(m.slot)));
    this.pending = this.pending.filter((p) => p.owner?.toLowerCase() !== o);
  }
}

function snapshot(slots: readonly Slot[]): (Snap | undefined)[] {
  return slots.map((s) => (s && s.count > 0 ? { print: itemPrint(s), name: s.name, count: s.count } : undefined));
}

// ---- the checks for the rest of the bot -----------------------------------------------------------------------------

const byInventory = new WeakMap<object, RecoveredMarks>();

/** Register the marks of one inventory model (the `!recover` wiring does, once a bot). */
export function setRecoveredMarks(inv: object, marks: RecoveredMarks | undefined): void {
  if (marks) byInventory.set(inv, marks);
  else byInventory.delete(inv);
}

/** The marks of an inventory model, if any. */
export function recoveredMarksOf(inv: object): RecoveredMarks | undefined {
  return byInventory.get(inv);
}

const NONE: ReadonlySet<number> = new Set();

/**
 * The main inventory slots (0..35) holding a player's recovered things: the junk rule, the armour and elytra swaps,
 * mending, the kit and the storage leave these slots alone. Empty when nothing is held.
 */
export function recoveredSlots(inv: object): ReadonlySet<number> {
  const m = byInventory.get(inv);
  if (!m) return NONE;
  const s = m.slots();
  if (s.size === 0) return NONE;
  return new Set([...s].filter((i) => i < ARMOR_BASE));
}

/** Is main inventory slot `slot` (0..35) a player's recovered thing? */
export function isRecoveredSlot(inv: object, slot: number): boolean {
  return recoveredSlots(inv).has(slot);
}

/** The worn pieces that are a player's recovered things: window 120 slots (0 head .. 3 feet) and `offhand`. */
export function recoveredWorn(inv: object): { armor: ReadonlySet<number>; offhand: boolean } {
  const m = byInventory.get(inv);
  if (!m) return { armor: NONE, offhand: false };
  const s = m.slots();
  return { armor: new Set([...s].filter((i) => i >= ARMOR_BASE && i < OFFHAND_INDEX).map((i) => i - ARMOR_BASE)), offhand: s.has(OFFHAND_INDEX) };
}

/**
 * `inv`'s slots with the main inventory slots holding a player's recovered things left out (null), for the counts and
 * plans that must not take them for the bot's own (the kit's planner, the food count). The same array when none are.
 */
export function slotsWithoutRecovered(inv: { readonly slots: readonly (ItemStack | null)[] }): readonly (ItemStack | null)[] {
  const theirs = recoveredSlots(inv);
  if (theirs.size === 0) return inv.slots;
  return inv.slots.map((s, i) => (theirs.has(i) ? null : s));
}
