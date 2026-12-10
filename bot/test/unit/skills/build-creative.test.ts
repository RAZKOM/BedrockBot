// Track B33: the creative menu (world/creative.ts) and the creative take (skills/build/creative.ts) on fakes: which
// entry an item is taken from, the request's actions, the slot predicted and put back on a refusal, the count mode the
// server takes, a full inventory, and items the menu lacks.
import { describe, expect, it } from 'vitest';
import { CREATIVE_OUTPUT, CREATIVE_OUTPUT_SLOT, CREATIVE_WIRE_TYPE, CreativeTaker } from '../../../src/skills/build/creative.ts';
import { CreativeCatalogue, isCreativeMode } from '../../../src/world/creative.ts';
import type { ItemV4 } from '../../../src/world/packets.ts';
import type { ItemStack } from '../../../src/world/types.ts';

const NAMES: Record<number, string> = { 1: 'minecraft:stone', 2: 'minecraft:oak_planks', 3: 'minecraft:potion', 4: 'minecraft:glass' };
const itemName = (id: number): string | undefined => NAMES[id];
const raw = (network_id: number, metadata = 0, extra?: unknown): ItemV4 => ({ network_id, count: 1, metadata, has_stack_id: false, block_runtime_id: 0, ...(extra ? { extra } : {}) });

function menu(): CreativeCatalogue {
  const c = new CreativeCatalogue();
  c.handle({
    items: [
      { entry_id: 10, item: raw(3, 5) }, // a potion variant first
      { entry_id: 11, item: raw(3, 0) },
      { entry_id: 20, item: raw(1, 0) },
      { entry_id: 21, item: raw(1, 1) }, // granite and the like: another metadata of the same id
      { entry_id: 30, item: raw(2, 0, { has_nbt: true, nbt: { nbt: { value: { display: {} } } } }) },
      { entry_id: 31, item: raw(2, 0) },
      { entry_id: 40, item: { network_id: 0 } }, // dropped (no item)
    ],
  });
  return c;
}

interface Sent {
  actions: Record<string, unknown>[];
}

function rig(answer: (actions: Record<string, unknown>[], n: number) => 'ok' | 'error' | 'timeout', slotsUsed: number[] = []) {
  const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
  for (const i of slotsUsed) slots[i] = { name: 'dirt', networkId: 9, count: 64, metadata: 0 };
  const sent: Sent[] = [];
  let id = -800001;
  let screens = 0;
  const taker = new CreativeTaker({
    catalogue: menu(),
    itemName,
    inventory: {
      slots,
      setItem: (_w: unknown, slot: number, stack: ItemStack | null) => {
        slots[slot] = stack;
      },
      rawItem: () => undefined,
    },
    requests: {
      peekId: () => id,
      withScreen: async <T>(fn: () => Promise<T>) => {
        screens++;
        return fn();
      },
      send: (actions: Record<string, unknown>[]) => {
        sent.push({ actions });
        const status = answer(actions, sent.length);
        const r = { status, request_id: id };
        id -= 2;
        return Promise.resolve(status === 'timeout' ? { status: 'timeout' as const, request_id: r.request_id } : r);
      },
    },
    stackOf: (item) => (item === 'potion' ? 1 : 64),
  });
  return { taker, slots, sent, screens: () => screens };
}

describe('Track B33: the creative menu', () => {
  it('names a creative player by the server\'s word or number', () => {
    expect(isCreativeMode('creative')).toBe(true);
    expect(isCreativeMode(1)).toBe(true);
    expect(isCreativeMode('survival')).toBe(false);
    expect(isCreativeMode('spectator')).toBe(false);
    expect(isCreativeMode(undefined)).toBe(false);
  });

  it('takes the plain entry of an item (metadata 0, no NBT) over its variants, whatever the order', () => {
    const c = menu();
    expect(c.size).toBe(6);
    expect(c.entryOf('stone', itemName)?.entryId).toBe(20);
    expect(c.entryOf('minecraft:potion', itemName)?.entryId).toBe(11);
    expect(c.entryOf('oak_planks', itemName)?.entryId).toBe(31);
    expect(c.entryOf('glass', itemName)).toBeUndefined();
  });

  it('asks again when the names were not known yet (the item registry after the menu)', () => {
    const c = menu();
    expect(c.entryOf('stone', () => undefined)).toBeUndefined();
    expect(c.entryOf('stone', itemName)?.entryId).toBe(20);
  });
});

describe('Track B33: the creative take', () => {
  it('a stack a request: craft_creative with the entry, then the stack out of creative_output into a free main slot', async () => {
    const r = rig(() => 'ok');
    const t = await r.taker.take({ stone: 100, oak_planks: 10 });
    expect(t).toEqual({ took: { stone: 100, oak_planks: 10 }, absent: [], full: false });
    expect(r.screens()).toBe(1);
    expect(r.sent).toHaveLength(3);
    expect(r.sent[0]!.actions).toEqual([
      { type_id: 'craft_creative', legacy_type_id: CREATIVE_WIRE_TYPE, item_id: 20, times_crafted: 1 },
      { type_id: 'place', legacy_type_id: 1, count: 64, source: { slot_type: { container_id: CREATIVE_OUTPUT }, slot: CREATIVE_OUTPUT_SLOT, stack_id: -800001 }, destination: { slot_type: { container_id: 'inventory' }, slot: 9, stack_id: 0 } },
    ]);
    expect(r.sent[1]!.actions[1]).toMatchObject({ count: 36, destination: { slot: 10 } });
    expect(r.sent[2]!.actions[0]).toMatchObject({ item_id: 31 });
    expect(r.slots.slice(9, 12).map((s) => s && `${s.count} ${s.name}`)).toEqual(['64 stone', '36 stone', '10 oak_planks']);
  });

  it('a refused whole stack is asked again one creation an item, and that way is kept', async () => {
    const r = rig((a) => ((a[0] as { times_crafted: number }).times_crafted === 1 && (a[1] as { count: number }).count > 1 ? 'error' : 'ok'));
    const t = await r.taker.take({ stone: 70 });
    expect(t.took).toEqual({ stone: 70 });
    expect(r.sent.map((s) => (s.actions[0] as { times_crafted: number }).times_crafted)).toEqual([1, 64, 6]);
    expect(r.slots[9]).toMatchObject({ name: 'stone', count: 64 });
  });

  it('a refusal both ways puts the slot back and stops with the server\'s words', async () => {
    const r = rig(() => 'error');
    const t = await r.taker.take({ stone: 5, oak_planks: 5 });
    expect(t.took).toEqual({});
    expect(t.failed).toBe('the server refused the creative take of 5 stone');
    expect(r.slots[9]).toBeNull();
    expect(r.sent).toHaveLength(2);
  });

  it('no answer is not asked again another way', async () => {
    const r = rig(() => 'timeout');
    const t = await r.taker.take({ stone: 5 });
    expect(t.failed).toBe('the server did not answer the creative take of 5 stone');
    expect(r.sent).toHaveLength(1);
    expect(r.slots[9]).toBeNull();
  });

  it('fills the main slots, then the hotbar, then says it is full; an item the menu lacks is named', async () => {
    const used = Array.from({ length: 36 }, (_, i) => i).filter((i) => i !== 35 && i !== 4);
    const r = rig(() => 'ok', used);
    const t = await r.taker.take({ glass: 3, stone: 200 });
    expect(t.absent).toEqual(['glass']);
    expect(t.took).toEqual({ stone: 128 });
    expect(t.full).toBe(true);
    expect(r.sent.map((s) => (s.actions[1] as { destination: { slot: number } }).destination.slot)).toEqual([35, 4]);
    expect((r.sent[1]!.actions[1] as { destination: { slot_type: { container_id: string } } }).destination.slot_type.container_id).toBe('hotbar');
  });

  it('a cancelled take stops between stacks', async () => {
    const r = rig(() => 'ok');
    let n = 0;
    const t = await r.taker.take({ stone: 640 }, () => ++n > 2);
    expect(t.took).toEqual({ stone: 128 });
    expect(r.taker.has('stone')).toBe(true);
    expect(r.taker.has('glass')).toBe(false);
  });
});
