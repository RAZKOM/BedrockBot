// docs/build.md "The kit is never a material", docs/dev/flight-kit.md "Rockets by need", decision 0143: 
// the kept slots a build never counts, places, parks or plans on (skills/build/kept.ts), the bill's note for them, the
// fetch's count and `!bring`'s; the rockets an automatic flight wants at hand (skills/fly/kit.ts).
import { describe, expect, it } from 'vitest';
import { BuildController, type BuildHost } from '../../../src/chat/commands-build.ts';
import { billItemText, nextFetchStep, parkKinds, type Bill, type FetchNow } from '../../../src/skills/build/bill.ts';
import { keptCounts, keptNote, keptSet, keptSlots } from '../../../src/skills/build/kept.ts';
import { estimateRockets } from '../../../src/skills/fly/plan.ts';
import { readKit, rocketNeed, rocketsAtHand, rocketsShortLine, rocketsStatusLine, ROCKET_NEED_MARGIN } from '../../../src/skills/fly/kit.ts';
import { notCarriedBoxSlots } from '../../../src/skills/home/boxing.ts';
import { silentLogger } from '../../../src/log.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { FlatWorld } from './build-fakes.ts';

const st = (name: string, count = 1): ItemStack => ({ name, count, networkId: 1, metadata: 0 });
/** A shulker box wire item with NBT Items (and a display name). */
const boxRaw = (items: { name: string; count: number }[], name?: string) => ({
  extra: { nbt: { nbt: { value: { ...(name ? { display: { value: { Name: { value: name } } } } : {}), Items: { value: { value: items.map((i) => ({ Name: { value: `minecraft:${i.name}` }, Count: { value: i.count } })) } } } } } },
});
const EMPTY_BOX = { extra: {} };

/** Slots and wire items: an inventory the kept rules read. */
function inventory(slots: (ItemStack | null)[], raws: Record<number, unknown> = {}) {
  const all = [...slots, ...Array.from({ length: 36 - slots.length }, () => null)];
  return { slots: all, rawItem: (_w: number, i: number) => (i in raws ? raws[i] : isBoxSlot(all[i]) ? EMPTY_BOX : undefined) };
}
const isBoxSlot = (s: ItemStack | null | undefined): boolean => !!s && s.name.endsWith('shulker_box');

/** The Realm's case: a house that places red boxes, the fireworks box a red one with 499 rockets, 5 empty red boxes brought. */
function realmInventory() {
  return inventory(
    [st('firework_rocket', 30), st('red_shulker_box'), st('red_shulker_box'), st('red_shulker_box'), st('red_shulker_box'), st('red_shulker_box'), st('red_shulker_box'), st('elytra'), st('iron_pickaxe'), st('white_shulker_box'), st('white_shulker_box'), st('stone_bricks', 64)],
    {
      1: boxRaw([{ name: 'firework_rocket', count: 64 }, { name: 'firework_rocket', count: 64 }, { name: 'firework_rocket', count: 64 }, { name: 'firework_rocket', count: 64 }, { name: 'firework_rocket', count: 64 }, { name: 'firework_rocket', count: 64 }, { name: 'firework_rocket', count: 64 }, { name: 'firework_rocket', count: 51 }]),
      9: boxRaw([{ name: 'oak_log', count: 64 }]),
      10: boxRaw([{ name: 'dirt', count: 64 }], 'bot_loot'),
    },
  );
}

describe('Track F23: the kit is never a material (skills/build/kept.ts)', () => {
  it('the kept slots: the fireworks box, a named box, a box that holds items, the flight kit and the tools; never an empty box or a block', () => {
    const inv = realmInventory();
    const kept = keptSlots(inv);
    expect(kept.map((k) => [k.slot, k.name, k.why])).toEqual([
      [0, 'firework_rocket', 'kit'],
      [1, 'red_shulker_box', 'fireworks'],
      [7, 'elytra', 'kit'],
      [8, 'iron_pickaxe', 'kit'],
      [9, 'white_shulker_box', 'full'],
      [10, 'white_shulker_box', 'named'],
    ]);
    // the slot `!fly box` named is the fireworks box whatever it holds (here an empty one)
    expect(keptSlots(inv, { flightBoxSlot: 3 }).find((k) => k.slot === 3)?.why).toBe('fireworks');
    // a box whose wire item is unknown is counted as before (it cannot be told)
    const unknown = inventory([st('red_shulker_box')], { 0: undefined });
    expect(keptSlots(unknown)).toEqual([]);
  });

  it('the build counts without the kept slots: 5 red boxes of 6 carried, the 64 stone bricks, no rockets, no elytra', () => {
    const inv = realmInventory();
    const set = keptSet(keptSlots(inv));
    const c = keptCounts(inv, () => set);
    expect(c.count('red_shulker_box')).toBe(5);
    expect(c.count('stone_bricks')).toBe(64);
    expect(c.count('firework_rocket')).toBe(0);
    expect(c.count('elytra')).toBe(0);
    expect(c.count('white_shulker_box')).toBe(0);
  });

  it('the note the bill says: `1 more is the fireworks box, kept`, several reasons joined', () => {
    const kept = keptSlots(realmInventory());
    expect(keptNote(kept, 'red_shulker_box')).toBe('1 more is the fireworks box, kept');
    expect(keptNote(kept, 'white_shulker_box')).toBe('1 more holds items, kept; 1 more is my own named box, kept');
    expect(keptNote(kept, 'stone_bricks')).toBeUndefined();
    const item = { item: 'red_shulker_box', need: 6, loose: 5, boxed: 0, home: 0, make: 0, short: 0, kept: keptNote(kept, 'red_shulker_box')! };
    expect(billItemText(item)).toBe('red_shulker_box 6: have 5 carried (1 more is the fireworks box, kept)');
  });

  it('the bill of a house of 6 red boxes says the fireworks box and brings the one missing (the Realm: it counted the kit box as the sixth)', () => {
    const inv = realmInventory();
    const set = keptSet(keptSlots(inv));
    const h: BuildHost = {
      world: new FlatWorld(),
      position: () => ({ x: 0, y: -60, z: 0 }),
      inventory: keptCounts(inv, () => set),
      slots: () => inv.slots,
      kept: () => keptSlots(inv),
      bill: () => ({ furnaceNear: () => false, home: () => new Map([['red_shulker_box', 3]]) }),
      throwawayMin: () => 16,
      scaffold: () => true,
      processes: new ProcessManager(),
      runner: () => {
        throw new Error('no runner');
      },
      dispatch: () => undefined,
      load: () => {
        throw new Error('no files');
      },
      say: () => undefined,
      log: silentLogger,
    };
    // the 5 carried and 1 at home: before, the fireworks box made it 6 carried and nothing was brought
    const inv5 = inventory(inv.slots.filter((s, i) => i !== 6), { 1: inv.rawItem(0, 1), 8: inv.rawItem(0, 9), 9: inv.rawItem(0, 10) });
    const set5 = keptSet(keptSlots(inv5));
    const h5: BuildHost = { ...h, inventory: keptCounts(inv5, () => set5), slots: () => inv5.slots, kept: () => keptSlots(inv5) };
    const bill = new BuildController(h5).billFor({ materials: { red_shulker_box: 6 }, scaffoldPeak: 0 });
    const row = bill.items.find((i) => i.item === 'red_shulker_box')!;
    expect(billItemText(row)).toBe('red_shulker_box 6: have 4 carried, 2 at home (1 more is the fireworks box, kept)');
    expect(bill.bring).toEqual([{ item: 'red_shulker_box', n: 2 }]);
    // with the fetch's count: `!bring red_shulker_box 6 home` (4 carried + 2), never 7
    const now: FetchNow = { slots: inv5.slots, kept: set5 };
    expect(nextFetchStep(bill, now)).toEqual({ kind: 'run', command: 'bring red_shulker_box 6 home' });
    // and with all 6 carried besides the kit box: the bill is done with them
    expect(new BuildController(h).billFor({ materials: { red_shulker_box: 6 }, scaffoldPeak: 0 }).items[0]).toMatchObject({ loose: 5, home: 1 });
  });

  it('the fetch never parks a kept slot (the fireworks box is not dead weight of a kind the build places)', () => {
    const inv = realmInventory();
    const set = keptSet(keptSlots(inv));
    const bill: Bill = { items: [{ item: 'stone_bricks', need: 64, loose: 64, boxed: 0, home: 0, make: 0, short: 0 }], bring: [], unbox: [], crafts: [], smelts: [], furnace: false, fuel: [], get: [], cannot: [], ok: true };
    const now: FetchNow = { slots: inv.slots, kept: set, ownBox: (n) => n === 'red_shulker_box', never: [] };
    expect(parkKinds(bill, now)).toEqual(['red_shulker_box']); // the empty red boxes only (the host parks only empty ones)
    const only: FetchNow = { slots: inventory([st('red_shulker_box'), st('stone_bricks', 64)], { 0: inv.rawItem(0, 1) }).slots, kept: new Set([0]), ownBox: (n) => n === 'red_shulker_box', never: [] };
    expect(parkKinds(bill, only)).toEqual([]);
  });

  it('`!bring`\'s count of carried boxes: no named box, no fireworks box, no box that holds items', () => {
    const inv = realmInventory();
    expect([...notCarriedBoxSlots(inv, 'bot_loot')].sort((a, b) => a - b)).toEqual([1, 9, 10]);
    expect([...notCarriedBoxSlots(inv, 'bot_loot', 2)].sort((a, b) => a - b)).toEqual([1, 2, 9, 10]);
  });
});

describe('Track F23: rockets by need (skills/fly/kit.ts)', () => {
  const est = (dist: number): number => estimateRockets(dist, Math.min(120, dist / 10 + 12));

  it('the need is twice the energy model\'s rockets: 20 cover 300 blocks, 30 cover 600, a 1490-block flight wants 16', () => {
    expect(ROCKET_NEED_MARGIN).toBe(2);
    expect(rocketNeed(est(300))).toBeLessThanOrEqual(20);
    expect(rocketNeed(est(600))).toBeLessThanOrEqual(30);
    expect(rocketNeed(est(1490))).toBe(16); // the Realm fired 9 to 10
    expect(rocketNeed(0)).toBe(1);
  });

  it('the rockets at hand: loose, the fireworks box and the other carried boxes', () => {
    const k = readKit({ slots: [st('firework_rocket', 20), st('elytra'), ...Array.from({ length: 34 }, () => null)] });
    expect(rocketsAtHand(k)).toBe(20);
    expect(rocketsAtHand({ rockets: 3, boxRockets: 64 }, 10)).toBe(77);
    expect(rocketsShortLine(2, 12, 1000.4)).toBe('2 rockets at hand (loose, in the boxes) and the flight of 1000 blocks needs about 12: give me 10 more, or 4 paper and 4 gunpowder'); // (Track FR1: what would help)
  });

  it('`!fly status`\'s rocket line: no fireworks box said, what a flyMin and a 1000-block flight take', () => {
    const line = rocketsStatusLine({ rockets: 30, boxRockets: 0, boxSlot: -1 }, 0, 50, 16, est);
    expect(line).toBe(`fly: rockets: 30 at hand; no fireworks box (nothing refills the hotbar under fireworksMin 16); a 50-block flight burns about ${est(50)} (wants ${rocketNeed(est(50))} at hand), a 1000-block one about ${est(1000)} (wants ${rocketNeed(est(1000))} at hand)`);
    expect(rocketsStatusLine({ rockets: 5, boxRockets: 128, boxSlot: 3 }, 12, 50, 16, est)).toMatch(/^fly: rockets: 145 at hand \(12 in my other boxes\); the fireworks box holds 128; /);
  });
});
