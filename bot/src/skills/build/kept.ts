// The kit is never a material (Track F23, docs/build.md "The kit is never a material", decision 0143). On the Realm a
// house placed 6 red shulker boxes and the bot's fireworks box was a red shulker box with 499 rockets: the fetch brought
// 5 from home and counted 6 (`red_shulker_box 6: have 6 carried`), so the kit's box would have been placed in the house
// with the rockets inside. A carried item that belongs to a kit is never counted as a build's block, never placed by a
// build and never used as a build's store:
//   fireworks  the flight kit's fireworks box: a shulker box of rockets only, or the slot named with `!fly box`
//   named      a shulker box named with the keep name (`bot_loot`: the bot's own loot box)
//   full       any other shulker box that holds something: placed, its contents would be built into the world
//   kit        the elytra, the rockets, and anything with durability (tools, weapons, armour)
// A build that places shulker boxes counts the empty ones only (a box it brought from home is empty: the bill counts
// only those at home too). A box whose wire item is unknown is counted as before (it cannot be told; the Supply never
// uses one either). Pure: the slots and their wire items in, the kept slots out; chat/commands-build.ts wires them into
// the build's counts (keptCounts), its slot view for the bill (FetchNow.kept) and the placer's slot choice (skipSlot).
import { itemSpec } from '../../world/inventory.ts';
import type { ItemStack } from '../../world/types.ts';
import { isShulkerBox, shulkerSlotsUsed } from '../container/chest.ts';
import { isFireworksBox, isFlightKitItem } from '../fly/kit.ts';
import { isKeptBox } from '../home/boxing.ts';
import { maxDurability } from '../survival/tools.ts';
import type { InventoryCounts } from './materials.ts';

export type KeptWhy = 'fireworks' | 'named' | 'full' | 'kit';

export interface KeptSlot {
  slot: number;
  name: string;
  count: number;
  why: KeptWhy;
}

export interface KeptInventory {
  readonly slots: readonly (Pick<ItemStack, 'name' | 'count'> | null | undefined)[];
  rawItem?(window: number, slot: number): unknown;
}

export interface KeptOptions {
  /** The keep name of the bot's own boxes (`keepBoxName`, default bot_loot). */
  keepName?: string | undefined;
  /** The inventory slot named as the fireworks box (`!fly box`). */
  flightBoxSlot?: number | undefined;
}

/** The inventory slots (0..35) a build never uses as its blocks, each with why (see the header). */
export function keptSlots(inv: KeptInventory, o: KeptOptions = {}): KeptSlot[] {
  const out: KeptSlot[] = [];
  const slots = inv.slots.slice(0, 36);
  slots.forEach((s, i) => {
    if (!s || s.count <= 0) return;
    if (isShulkerBox(s.name)) {
      const raw = inv.rawItem?.(0, i);
      let why: KeptWhy | undefined;
      if (o.flightBoxSlot === i || isFireworksBox(s.name, raw)) why = 'fireworks';
      else if (isKeptBox(s.name, raw, o.keepName)) why = 'named';
      else if (raw !== undefined && shulkerSlotsUsed(raw) > 0) why = 'full';
      if (why) out.push({ slot: i, name: s.name, count: s.count, why });
      return;
    }
    if (isFlightKitItem(s.name) || maxDurability(s.name) !== undefined) out.push({ slot: i, name: s.name, count: s.count, why: 'kit' });
  });
  return out;
}

/** The slot numbers of `kept`. */
export function keptSet(kept: readonly KeptSlot[]): Set<number> {
  return new Set(kept.map((k) => k.slot));
}

/**
 * The build's count of an item: the inventory's (slots 0..35, `name/N` by metadata as Inventory.count) less the kept
 * slots. What the bill, the materials and the runner count as carried.
 */
export function keptCounts(inv: KeptInventory, kept: () => ReadonlySet<number>): InventoryCounts {
  return {
    count(name: string): number {
      const { name: want, meta } = itemSpec(name);
      const k = kept();
      let n = 0;
      const slots = inv.slots.slice(0, 36);
      for (let i = 0; i < slots.length; i++) {
        const s: (Pick<ItemStack, 'name' | 'count'> & { metadata?: number }) | null | undefined = slots[i];
        if (s?.name === want && (meta === undefined || s.metadata === meta) && !k.has(i)) n += s.count;
      }
      return n;
    },
  };
}

const WHY_ONE: Record<KeptWhy, string> = { fireworks: 'is the fireworks box', named: 'is my own named box', full: 'holds items', kit: 'is my kit' };
const WHY_MANY: Record<KeptWhy, string> = { fireworks: 'are fireworks boxes', named: 'are my own named boxes', full: 'hold items', kit: 'are my kit' };

/**
 * The bill's note for `item`: `1 more is the fireworks box, kept`, `2 more hold items, kept` (several reasons joined
 * with `; `), or undefined when no kept slot holds it.
 */
export function keptNote(kept: readonly KeptSlot[], item: string): string | undefined {
  const by = new Map<KeptWhy, number>();
  for (const k of kept) if (k.name === item) by.set(k.why, (by.get(k.why) ?? 0) + k.count);
  if (!by.size) return undefined;
  return [...by.entries()].map(([why, n]) => `${n} more ${n === 1 ? WHY_ONE[why] : WHY_MANY[why]}, kept`).join('; ');
}
