// A player's recovered things stay theirs (skills/items/recovered.ts, decision 0165 addendum): the marks by slot and
// item identity, moves within the inventory (in one update or two), merges onto the bot's own stacks, the armour
// swap, what leaves the inventory, and the checks the bot's other rules call.
import { describe, expect, it } from 'vitest';
import { ARMOR_BASE, isRecoveredSlot, itemPrint, MOVE_GRACE_MS, OFFHAND_INDEX, recoveredMarksOf, recoveredSlots, recoveredWorn, RecoveredMarks, setRecoveredMarks, slotsWithoutRecovered } from '../../../src/skills/items/recovered.ts';
import type { ItemStack } from '../../../src/world/types.ts';

const item = (name: string, count = 1, extra: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...extra });

/** 41 slots (36 main, 4 worn, the offhand) and a clock. */
function inv() {
  const slots: (ItemStack | null)[] = Array.from({ length: 41 }, () => null);
  let t = 1000;
  const marks = new RecoveredMarks({ slots: () => slots, now: () => t });
  return {
    slots,
    marks,
    tick: (ms: number) => {
      t += ms;
    },
    set(i: number, s: ItemStack | null) {
      slots[i] = s;
      marks.update();
    },
  };
}

describe('the marks (skills/items/recovered.ts)', () => {
  it('a capture marks what is new to the inventory as the player\'s, nothing the bot had', () => {
    const b = inv();
    b.set(0, item('stone_pickaxe'));
    b.set(1, item('cobblestone', 10));
    b.marks.capture('Steve');
    b.set(2, item('diamond', 3));
    b.set(1, item('cobblestone', 30)); // 20 picked up onto the bot's own 10
    b.set(3, item('iron_chestplate', 1, { damage: 12 }));
    b.marks.endCapture();
    b.set(4, item('dirt', 5)); // after the capture: the bot's own
    expect(b.marks.list('Steve').map((m) => [m.slot, m.name, m.count])).toEqual([
      [2, 'diamond', 3],
      [1, 'cobblestone', 20],
      [3, 'iron_chestplate', 1],
    ]);
    expect(b.marks.held('steve')).toEqual({ stacks: 3, items: 24 });
    expect(b.marks.slots()).toEqual(new Set([1, 2, 3]));
  });

  it('a move within the inventory takes the mark along, in one update or in two (up to MOVE_GRACE_MS apart)', () => {
    const b = inv();
    b.marks.capture('Steve');
    b.set(5, item('diamond', 3));
    b.marks.endCapture();
    // one update: 5 -> 12
    b.slots[5] = null;
    b.slots[12] = item('diamond', 3);
    b.marks.update();
    expect(b.marks.slots('Steve')).toEqual(new Set([12]));
    // two updates: 12 emptied, then 20 filled a second later
    b.set(12, null);
    expect(b.marks.slots('Steve').size).toBe(0);
    b.tick(1000);
    b.set(20, item('diamond', 3));
    expect(b.marks.slots('Steve')).toEqual(new Set([20]));
    expect(b.marks.stats.moved).toBe(6);
  });

  it('a split stays marked across both slots; a swap with the bot\'s own item does not mark the bot\'s', () => {
    const b = inv();
    b.set(0, item('oak_log', 64));
    b.marks.capture('Steve');
    b.set(1, item('bread', 10));
    b.marks.endCapture();
    b.slots[1] = item('bread', 6);
    b.slots[2] = item('bread', 4);
    b.marks.update();
    expect(b.marks.list('Steve').map((m) => [m.slot, m.count])).toEqual([
      [1, 6],
      [2, 4],
    ]);
    // swap slot 0 (the bot's logs) with slot 1 (the player's bread)
    b.slots[0] = item('bread', 6);
    b.slots[1] = item('oak_log', 64);
    b.marks.update();
    expect(b.marks.slots('Steve')).toEqual(new Set([0, 2]));
  });

  it("the armour swap: the player's chestplate moves to the worn slot, the bot's old one into the inventory unmarked", () => {
    const b = inv();
    const chest = ARMOR_BASE + 1;
    b.set(chest, item('leather_chestplate'));
    b.marks.capture('Steve');
    b.set(7, item('iron_chestplate'));
    // still capturing (the keeper put it on 1.5 s after the pick-up): the bot's own piece is no new item
    b.slots[7] = item('leather_chestplate');
    b.slots[chest] = item('iron_chestplate');
    b.marks.update();
    b.marks.endCapture();
    expect(b.marks.list('Steve').map((m) => [m.slot, m.name])).toEqual([[chest, 'iron_chestplate']]);
    setRecoveredMarks(b, b.marks);
    expect(recoveredWorn(b)).toEqual({ armor: new Set([1]), offhand: false });
    expect(recoveredSlots(b).size).toBe(0);
  });

  it('what leaves the inventory loses its mark once MOVE_GRACE_MS passed; the bot\'s own part of a stack is used first', () => {
    const b = inv();
    b.set(3, item('cobblestone', 10));
    b.marks.capture('Steve');
    b.set(3, item('cobblestone', 30));
    b.marks.endCapture();
    b.set(3, item('cobblestone', 25)); // the bot used 5: its own
    expect(b.marks.held('Steve').items).toBe(20);
    b.set(3, item('cobblestone', 12)); // 13 more: 5 of its own, 8 of the player's
    expect(b.marks.held('Steve').items).toBe(12);
    b.set(3, null); // dropped (handed over)
    b.tick(MOVE_GRACE_MS + 1);
    b.marks.update();
    expect(b.marks.held('Steve')).toEqual({ stacks: 0, items: 0 });
    expect(b.marks.stats.lost).toBe(20); // the 8 the bot used and the 12 dropped
    // the same item picked up later, outside a capture: the bot's own
    b.set(9, item('cobblestone', 12));
    expect(b.marks.held('Steve').items).toBe(0);
  });

  it('the identity: wear, enchantments, an anvil name and a rocket flight tell stacks apart', () => {
    expect(itemPrint(item('diamond_sword', 1, { damage: 3 }))).not.toBe(itemPrint(item('diamond_sword', 1, { damage: 4 })));
    expect(itemPrint(item('elytra', 1, { enchants: [{ id: 26, lvl: 1 }, { id: 17, lvl: 3 }] }))).toBe(itemPrint(item('elytra', 1, { enchants: [{ id: 17, lvl: 3 }, { id: 26, lvl: 1 }] })));
    expect(itemPrint(item('elytra', 1, { customName: 'Steve' }))).not.toBe(itemPrint(item('elytra')));
    expect(itemPrint(item('firework_rocket', 64, { flight: 1 }))).not.toBe(itemPrint(item('firework_rocket', 64, { flight: 3 })));
    // a worn elytra of the player's is not taken for the bot's own of another wear
    const b = inv();
    b.set(8, item('elytra', 1, { damage: 100 }));
    b.marks.capture('Steve');
    b.set(9, item('elytra', 1, { damage: 5 }));
    b.marks.endCapture();
    expect(b.marks.slots('Steve')).toEqual(new Set([9]));
  });

  it('release forgets a player\'s marks (all or some slots); two players are kept apart', () => {
    const b = inv();
    b.marks.capture('Steve');
    b.set(1, item('diamond', 2));
    b.set(2, item('bread', 5));
    b.marks.capture('Alex');
    b.set(3, item('emerald', 9));
    b.marks.endCapture();
    expect(b.marks.owners().sort()).toEqual(['Alex', 'Steve']);
    b.marks.release('steve', [1]);
    expect(b.marks.slots('Steve')).toEqual(new Set([2]));
    b.marks.release('Steve');
    expect(b.marks.slots()).toEqual(new Set([3]));
  });

  it('the checks: empty for an inventory with no marks; the main slots and the offhand by index', () => {
    const plain = {};
    expect(recoveredSlots(plain).size).toBe(0);
    expect(recoveredWorn(plain)).toEqual({ armor: new Set(), offhand: false });
    expect(recoveredMarksOf(plain)).toBeUndefined();
    const b = inv();
    setRecoveredMarks(b, b.marks);
    b.marks.capture('Steve');
    b.set(4, item('golden_apple', 2));
    b.set(OFFHAND_INDEX, item('totem_of_undying'));
    b.marks.endCapture();
    expect(isRecoveredSlot(b, 4)).toBe(true);
    expect(isRecoveredSlot(b, 5)).toBe(false);
    expect(recoveredSlots(b)).toEqual(new Set([4]));
    expect(recoveredWorn(b).offhand).toBe(true);
    const masked = slotsWithoutRecovered(b);
    expect(masked[4]).toBeNull();
    expect(masked[OFFHAND_INDEX]?.name).toBe('totem_of_undying'); // only the main inventory is masked
    setRecoveredMarks(b, undefined);
    expect(recoveredSlots(b).size).toBe(0);
    expect(slotsWithoutRecovered(b)).toBe(b.slots);
  });
});
