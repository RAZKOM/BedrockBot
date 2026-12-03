// decision 0167, docs/build.md "Room at home": what a build's fetch round puts into the home chests when it is
// at home and short of inventory room after its park (bill.ts `park`: the loose kinds the round does not use). Pure: the
// round (chat/commands-build.ts makeRoom) carries it out, one kind of step after the other, and stops as soon as there
// is room:
//   1. the stacks of a full carried box that the next sections do not place (boxStacks): out of the box, into a chest,
//      so the box takes the loose build items the stretch does not place;
//   2. a whole carried box that holds nothing the next sections place (wholeBoxes), the fullest first;
//   3. last, a tool the bot carries twice or more of whose uses are fewer than the best one's of the same item and which
//      has no Mending (spareTools), the most worn first. The best of each kind, every Mending item, the armour, the
//      elytra, the buckets and the flight kit are never stored.
// On the Realm a round for room stopped a map art with 2 free slots and full boxes at home beside chests with room, the bot
// carrying 7 netherite pickaxes (two worn to 9 and 10 uses, no Mending) and 11 stacks of rockets.
import { isShulkerBox } from '../container/chest.ts';
import { isFlightKitItem } from '../fly/kit.ts';
import { durabilityLeft, hasMending } from '../survival/tools.ts';

/** A carried box as the round sees it (Supply.boxes: usable, not the flight kit's, not unknown). */
export interface RoomBox {
  slot: number;
  name: string;
  contents: Readonly<Record<string, number>>;
  /** NBT slots used (27: full). */
  used: number;
  /** The bot's own named box (keepBoxName): never put away whole. */
  named: boolean;
}

/** An inventory slot as the round sees it. */
export interface RoomSlot {
  name: string;
  count: number;
  damage?: number | undefined;
  enchants?: readonly { id: number }[] | undefined;
}

/** The tools whose duplicates may be stored: digging tools, weapons and the like (never armour, elytra, buckets). */
const TOOL = /_(pickaxe|axe|shovel|hoe|sword)$|^(shears|bow|crossbow|trident|fishing_rod|flint_and_steel|brush|mace)$/;

/**
 * decision 0167: the inventory slots of tools the bot carries more than one of (by item) that are worse than the best
 * one of that item (fewer uses left) and have no Mending, the most worn first. `kept` slots (none here by default) are
 * never named.
 */
export function spareTools(slots: readonly (RoomSlot | null | undefined)[], kept: ReadonlySet<number> = new Set()): number[] {
  const byName = new Map<string, { slot: number; left: number; mending: boolean }[]>();
  slots.slice(0, 36).forEach((s, i) => {
    if (!s || s.count <= 0 || isShulkerBox(s.name) || isFlightKitItem(s.name) || !TOOL.test(s.name)) return;
    const left = durabilityLeft({ name: s.name, damage: s.damage ?? 0 });
    if (left === undefined) return;
    const l = byName.get(s.name) ?? [];
    l.push({ slot: i, left, mending: hasMending(s) });
    byName.set(s.name, l);
  });
  const out: { slot: number; left: number }[] = [];
  for (const l of byName.values()) {
    if (l.length < 2) continue;
    const best = Math.max(...l.map((x) => x.left));
    for (const x of l) if (!x.mending && x.left < best && !kept.has(x.slot)) out.push(x);
  }
  return out.sort((a, b) => a.left - b.left || a.slot - b.slot).map((x) => x.slot);
}

/**
 * Track B25: the inventory slots of tools worn to the wear limit (`worn`: the survival kit's rule, the digger takes them
 * for an empty hand) that have no Mending: no use left to the build, they only hold slots. Never armour, the elytra,
 * buckets, a shulker box or the flight kit; `kept` slots are never named.
 */
export function wornTools(slots: readonly (RoomSlot | null | undefined)[], worn: (s: RoomSlot) => boolean, kept: ReadonlySet<number> = new Set()): number[] {
  const out: number[] = [];
  slots.slice(0, 36).forEach((s, i) => {
    if (!s || s.count <= 0 || kept.has(i) || isShulkerBox(s.name) || isFlightKitItem(s.name) || !TOOL.test(s.name)) return;
    if (durabilityLeft({ name: s.name, damage: s.damage ?? 0 }) === undefined || hasMending(s)) return;
    if (worn(s)) out.push(i);
  });
  return out;
}

/**
 * decision 0167: the carried boxes a round may put away whole: holding something, nothing `soon` names (the next
 * sections' kinds), not named, not a kind `own` names (a box the build places); the fullest first.
 */
export function wholeBoxes(boxes: readonly RoomBox[], soon: (item: string) => boolean, own: (name: string) => boolean = () => false): number[] {
  return boxes
    .filter((b) => b.used > 0 && !b.named && !own(b.name) && !Object.keys(b.contents).some((k) => (b.contents[k] ?? 0) > 0 && soon(k)))
    .sort((a, b) => b.used - a.used || a.slot - b.slot)
    .map((b) => b.slot);
}

/**
 * decision 0167: for a full carried box (27 slots used) that holds kinds `soon` names and kinds it does not, the kinds it
 * does not and how many of each it holds: those stacks go to the home chests so the box has room. Full boxes only, the
 * one holding most of them first.
 */
export function boxStacks(boxes: readonly RoomBox[], soon: (item: string) => boolean, full = 27): { slot: number; items: Record<string, number> }[] {
  const out: { slot: number; items: Record<string, number>; n: number }[] = [];
  for (const b of boxes) {
    if (b.used < full) continue;
    const kinds = Object.keys(b.contents).filter((k) => (b.contents[k] ?? 0) > 0);
    if (!kinds.some(soon)) continue;
    const items: Record<string, number> = {};
    let n = 0;
    for (const k of kinds) {
      if (soon(k)) continue;
      items[k] = b.contents[k]!;
      n += b.contents[k]!;
    }
    if (n > 0) out.push({ slot: b.slot, items, n });
  }
  return out.sort((a, b) => b.n - a.n || a.slot - b.slot).map(({ slot, items }) => ({ slot, items }));
}
