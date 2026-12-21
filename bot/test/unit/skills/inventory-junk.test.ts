/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// decision 0137, docs/dev/inventory.md "The junk rule", docs/dev/home.md "Junk is never stored": the junk rule
// (skills/inventory/junk.ts) and where it acts: which mob gear is junk and which is kept, the capped items, the collect
// after a fight leaving junk on the ground, the unload never storing junk (it throws it away), the room chore's junk
// step, and `!unload junk` taking the junk out of the home chests.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { collectItems, type CollectDeps } from '../../../src/skills/collect/collect.ts';
import { junkCleanLine, unloadLine } from '../../../src/skills/home/logistics.ts';
import { planUnload, unloadableStacks, type PlanChest, type UnloadSlot } from '../../../src/skills/home/unloader.ts';
import { ARROW_KEEP, chestJunk, dropOrders, isMobGear, junkCandidate, junkOf, junkPickup, MEMBRANE_KEEP, mobGearJunk, neverSpare, strayGear, type JunkItem } from '../../../src/skills/inventory/junk.ts';
import { armourScore, armourSlotOf, WINDOW_ARMOR } from '../../../src/skills/survival/armour.ts';
import { repairMaterials } from '../../../src/skills/items/anvil.ts';
import { RecoveredMarks, recoveredSlots, setRecoveredMarks } from '../../../src/skills/items/recovered.ts';
import { inventoryTools } from '../../../src/skills/survival/index.ts';
import { mendStatusLine, type MendPiece } from '../../../src/skills/survival/mend.ts';
import { planRoom, type RoomSlot } from '../../../src/skills/inventory/room.ts';
import { ENCH_MENDING, ENCH_UNBREAKING, maxDurability } from '../../../src/skills/survival/tools.ts';
import { ENCH_PROTECTION } from '../../../src/skills/fall/damage.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import { PveController } from '../../../src/tasks/pve.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { ItemV4 } from '../../../src/world/packets.ts';
import type { EntityInfo, ItemStack } from '../../../src/world/types.ts';
import { fakeHome, item } from './home-fakes.ts';
import { FakeLoop, FakeMover, FakeSource } from './pve-fakes.ts';

const j = (slot: number, name: string, count = 1, extra: Partial<JunkItem> = {}): JunkItem => ({ slot, name, count, ...extra });
const netherite = ['netherite_helmet', 'netherite_chestplate', 'netherite_leggings', 'netherite_boots'];
const never = () => false;

describe('junk rule: mob gear', () => {
  it('the kinds mobs wear or hold are mob gear; diamond and netherite, tools and the elytra are not', () => {
    for (const n of ['bow', 'crossbow', 'iron_sword', 'golden_sword', 'stone_sword', 'wooden_sword', 'leather_helmet', 'chainmail_chestplate', 'golden_leggings', 'iron_boots', 'minecraft:iron_sword']) expect(isMobGear(n)).toBe(true);
    for (const n of ['diamond_sword', 'netherite_sword', 'diamond_helmet', 'netherite_boots', 'iron_pickaxe', 'iron_axe', 'elytra', 'shield', 'trident', 'turtle_helmet', 'rotten_flesh']) expect(isMobGear(n)).toBe(false);
  });

  it('a plain piece no better than what the bot wears or carries is junk; damaged or not', () => {
    const items = [j(0, 'netherite_sword'), j(1, 'iron_sword', 1, { damage: 120 }), j(2, 'iron_chestplate', 1, { damage: 5 }), j(3, 'leather_boots'), j(4, 'golden_helmet'), j(5, 'chainmail_leggings')];
    // (RC16 fault 3: the one golden piece stays, the Nether trip's gold; a second is junk)
    expect([...mobGearJunk(items, { worn: netherite })].sort()).toEqual([1, 2, 3, 5]);
    expect([...mobGearJunk([...items, j(6, 'golden_boots')], { worn: netherite })].sort()).toEqual([1, 2, 3, 5, 6]);
    // the sword: no better sword carried, the best plain one stays (the least worn), the others go
    const swords = [j(0, 'iron_sword', 1, { damage: 200 }), j(1, 'iron_sword', 1, { damage: 10 }), j(2, 'stone_sword'), j(3, 'golden_sword')];
    expect([...mobGearJunk(swords)].sort()).toEqual([0, 2, 3]);
  });

  it('a piece better than what the bot has stays: nothing worn there, or a better tier', () => {
    // wearing leather boots, nothing on the head: the iron boots and the best helmet stay, the worse helmet goes
    const items = [j(0, 'iron_boots', 1, { damage: 100 }), j(1, 'iron_helmet'), j(2, 'leather_helmet')];
    expect([...mobGearJunk(items, { worn: ['leather_boots'] })]).toEqual([2]);
    // the same boots worn: the carried iron boots are no better
    expect([...mobGearJunk(items, { worn: ['iron_boots'] })].sort()).toEqual([0, 2]);
  });

  it('decision 0166: any enchantment keeps a piece (Mending, Unbreaking, Protection, any other); a plain one beside it goes', () => {
    expect(neverSpare({ enchants: [{ id: ENCH_MENDING }] })).toBe(true);
    expect(neverSpare({ enchants: [{ id: 9 }] })).toBe(true);
    expect(neverSpare({ enchants: [] })).toBe(false);
    expect(neverSpare({})).toBe(false);
    const items = [j(0, 'diamond_sword'), j(1, 'iron_sword', 1, { enchants: [{ id: ENCH_MENDING, lvl: 1 }] }), j(2, 'iron_helmet', 1, { enchants: [{ id: ENCH_PROTECTION, lvl: 2 }] }), j(3, 'bow', 1, { enchants: [{ id: ENCH_UNBREAKING, lvl: 3 }] }), j(4, 'iron_boots', 1, { enchants: [{ id: 9, lvl: 1 }] }), j(5, 'iron_boots')];
    expect([...mobGearJunk(items, { worn: netherite })]).toEqual([5]);
  });

  it('bows: the one best bow stays when no other is carried or in the home chests; keepMobGear keeps all; protect keeps a kind', () => {
    const bows = [j(0, 'bow', 1, { damage: 300 }), j(1, 'bow', 1, { damage: 20 }), j(2, 'crossbow')];
    expect([...mobGearJunk(bows)].sort()).toEqual([0]);
    expect([...mobGearJunk(bows, { stored: { bow: 1, crossbow: 2 } })].sort()).toEqual([0, 1, 2]);
    expect([...mobGearJunk(bows, { keepMobGear: true })]).toEqual([]);
    expect([...mobGearJunk([j(0, 'iron_sword'), j(1, 'diamond_sword')], { protect: ['iron_sword'] })]).toEqual([]);
  });
});

describe('junk rule: names and caps', () => {
  it('the junk list goes whole; bones and gunpowder never (bone meal, rockets); string and spider eyes do', () => {
    const picks = junkOf([j(0, 'rotten_flesh', 40), j(1, 'bone', 12), j(2, 'gunpowder', 20), j(3, 'string', 5), j(4, 'spider_eye', 2), j(5, 'poisonous_potato', 1), j(6, 'coal', 9)]);
    expect(picks.map((p) => `${p.count} ${p.name} ${p.why}`)).toEqual(['40 rotten_flesh junk', '5 string junk', '2 spider_eye junk', '1 poisonous_potato junk']);
    // a running job's item is never junk (a build's bill of wool needs string)
    expect(junkOf([j(3, 'string', 5)], { protect: ['string'] })).toEqual([]);
  });

  it(`arrows: none kept without a bow, ${ARROW_KEEP} with one (the main inventory's small stacks go first)`, () => {
    expect(junkOf([j(0, 'arrow', 30)]).map((p) => p.count)).toEqual([30]);
    const withBow = junkOf([j(0, 'bow', 1, { enchants: [{ id: ENCH_MENDING }] }), j(1, 'arrow', 64), j(20, 'arrow', 30), j(21, 'arrow', 10)]);
    expect(withBow).toEqual([
      { slot: 21, name: 'arrow', count: 10, why: 'surplus' },
      { slot: 20, name: 'arrow', count: 30, why: 'surplus' },
    ]);
    // a bow in the home chests keeps arrows too
    expect(junkOf([j(1, 'arrow', 20)], { stored: { bow: 1 } })).toEqual([]);
  });

  it(`phantom membranes: ${MEMBRANE_KEEP} kept, carried and stored together`, () => {
    expect(junkOf([j(4, 'phantom_membrane', 11)]).map((p) => p.count)).toEqual([11 - MEMBRANE_KEEP]);
    expect(junkOf([j(4, 'phantom_membrane', 3)], { stored: { phantom_membrane: MEMBRANE_KEEP } }).map((p) => p.count)).toEqual([3]);
    expect(junkOf([j(4, 'phantom_membrane', 3)], { stored: { phantom_membrane: 2 } })).toEqual([]);
  });

  it('a chest name that may hold junk (the memory knows names only)', () => {
    expect(['rotten_flesh', 'iron_sword', 'leather_boots', 'bow', 'arrow', 'phantom_membrane'].every((n) => junkCandidate(n))).toBe(true);
    expect(['coal', 'bone', 'gunpowder', 'diamond_sword', 'netherite_boots'].some((n) => junkCandidate(n))).toBe(false);
    expect(junkCandidate('iron_sword', { keepMobGear: true })).toBe(false);
    expect(junkCandidate('rotten_flesh', { protect: ['rotten_flesh'] })).toBe(false);
  });

  it('drop orders: mob gear names its slots, the rest any stack of the item', () => {
    const picks = junkOf([j(0, 'diamond_sword'), j(3, 'iron_sword'), j(5, 'iron_sword'), j(7, 'rotten_flesh', 10), j(9, 'rotten_flesh', 5)]);
    expect(dropOrders(picks)).toEqual([
      { name: 'iron_sword', count: 2, slots: [3, 5] },
      { name: 'rotten_flesh', count: 15 },
    ]);
  });
});

describe('junk rule: the collect after a fight skips junk', () => {
  const kit = [j(0, 'diamond_sword'), j(1, 'cooked_beef', 20)];
  it('junkPickup: rotten flesh, plain iron gear, arrows with no bow are left; coal, a Mending sword, iron boots with none worn are taken', () => {
    expect(junkPickup({ name: 'rotten_flesh', count: 2 }, kit)).toBe(true);
    expect(junkPickup({ name: 'iron_sword', count: 1, damage: 40 }, kit)).toBe(true);
    expect(junkPickup({ name: 'iron_helmet', count: 1 }, kit, { worn: netherite })).toBe(true);
    expect(junkPickup({ name: 'arrow', count: 3 }, kit)).toBe(true);
    expect(junkPickup({ name: 'coal', count: 1 }, kit)).toBe(false);
    expect(junkPickup({ name: 'bone', count: 1 }, kit)).toBe(false);
    expect(junkPickup({ name: 'gunpowder', count: 1 }, kit)).toBe(false);
    expect(junkPickup({ name: 'iron_sword', count: 1, enchants: [{ id: ENCH_MENDING, lvl: 1 }] }, kit)).toBe(false);
    expect(junkPickup({ name: 'iron_boots', count: 1 }, kit, { worn: ['netherite_helmet'] })).toBe(false);
    expect(junkPickup({ name: 'iron_sword', count: 1 }, kit, { keepMobGear: true })).toBe(false);
    // arrows with a kept bow: taken while under the cap
    const archer = [...kit, j(2, 'bow'), j(3, 'arrow', 20)];
    expect(junkPickup({ name: 'arrow', count: 4 }, archer)).toBe(false);
    expect(junkPickup({ name: 'arrow', count: 4 }, [...kit, j(2, 'bow'), j(3, 'arrow', ARROW_KEEP)])).toBe(true);
    expect(junkPickup({ name: 'phantom_membrane', count: 1 }, kit)).toBe(false);
    expect(junkPickup({ name: 'phantom_membrane', count: 1 }, [...kit, j(5, 'phantom_membrane', MEMBRANE_KEEP)])).toBe(true);
  });

  it('collectItems with that filter walks to the coal only', async () => {
    const entities = new Map<bigint, EntityInfo>();
    const at = (id: bigint, name: string, x: number, extra: Partial<ItemStack> = {}): void => {
      entities.set(id, { runtimeId: id, uniqueId: id, type: 'minecraft:item', item: { name, networkId: 1, count: 1, metadata: 0, ...extra }, pos: { x, y: -59.875, z: 0.5 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: -1e9 });
    };
    at(1n, 'rotten_flesh', 1.5);
    at(2n, 'iron_sword', 2.5, { damage: 50 });
    at(3n, 'bow', 3.5);
    at(4n, 'coal', 4.5);
    const slots: (ItemStack | null)[] = [{ ...item('diamond_sword', 1) }, { ...item('bow', 1) }, ...Array.from({ length: 34 }, () => null)];
    const walked: string[] = [];
    const state = { pos: { x: 0.5, y: -60, z: 0.5 }, corrections: 0, tick: 0n };
    const deps: CollectDeps = {
      entities: () => entities,
      state: () => state,
      waitTicks: async (n) => {
        state.tick += BigInt(n);
      },
      goto: async (g0: NavGoal) => {
        const g = g0.type === 'any' ? g0.goals[0]! : g0;
        if (g.type !== 'near') return { ok: false, reason: 'bad' };
        const e = [...entities.values()].find((x) => Math.abs(x.pos.x - g.p.x) < 0.01)!;
        walked.push(e.item!.name);
        entities.delete(e.runtimeId);
        state.tick += 20n;
        return { ok: true };
      },
      inventory: { slots, room: () => 64, count: () => 0 },
      cancelled: never,
    };
    const items = slots.flatMap((s, i) => (s ? [{ slot: i, name: s.name, count: s.count }] : []));
    const r = await collectItems(8, 400, deps, { filter: (it) => !junkPickup(it, items, { worn: netherite }) });
    expect(r.ok).toBe(true);
    expect(walked).toEqual(['coal']);
    expect([...entities.keys()].sort()).toEqual([1n, 2n, 3n]);
  });

  it('guard: every collect after a fight in the PvE task goes through collectAfterFight with the snapshot from before the fight', () => {
    const src = fs.readFileSync(new URL('../../../src/tasks/pve.ts', import.meta.url), 'utf8');
    expect(src.match(/c\.mover\.collect\(/g) ?? []).toEqual([]);
    expect((src.match(/await c\.collectAfterFight\(held\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
    // the snapshot is taken before each fight starts (the bot picks up what lies at its feet during the fight)
    // (Track RF64: the guard's fight may first shut a pen gate a walk left open: the snapshot still comes before it)
    expect((src.match(/const held = c\.junkSnapshot\(\);[^\n]*\n(\s*\/\/[^\n]*\n)*\s*((void|const r = await) |const shut = c\.gateLeft\?\.\([^\n]*\n\s*const fight: [^\n]*?)c\.combat\.fight\(/g) ?? []).length).toBe(2);
    expect(src).toContain('this.mover.collect(this.collectRadius, 200, { ...this.pickupFilter(), ...(this.penAcross ? { across: this.penAcross } : {}) })');
    // Track M13: the shell's blocks after its take-down, the shell's kinds only (no fight, no junk)
    expect(src).toContain("this.mover.collect(SHELL_PICKUP_R, SHELL_PICKUP_TICKS, { filter: (it) => SEAL_BLOCKS.includes(it.name.replace(/^minecraft:/, '')) })");
    const home = fs.readFileSync(new URL('../../../src/chat/commands-home.ts', import.meta.url), 'utf8');
    expect(home).toMatch(/d\.task\.pve\.junkThrow = \(orders\) => throwJunk\(orders\)/);
  });

  it('collectAfterFight: the junk picked up since the fight started is thrown away (during the fight, the collect, the throw); the rest and the older junk stay', async () => {
    const NAMES: Record<number, string> = { 1: 'diamond_sword', 2: 'iron_sword', 3: 'rotten_flesh', 4: 'coal', 5: 'string', 6: 'leather_boots' };
    const toItem = (i: ItemV4): ItemStack | null => (i.network_id === 0 ? null : { name: NAMES[i.network_id]!, networkId: i.network_id, count: i.count, metadata: 0 });
    const v4 = (id: number, count: number): ItemV4 => ({ network_id: id, count, metadata: 0, has_stack_id: false, block_runtime_id: 0 });
    const inventory = new Inventory(toItem, () => 1n);
    const put = (slot: number, id: number, n: number): void => inventory.handleInventorySlot({ window_id: 0, slot, item: v4(id, n) });
    put(0, 1, 1);
    put(5, 5, 4); // string from before the fight: the room chore's, not this fight's
    const loop = Object.assign(new FakeLoop(), { waitTicks: async (): Promise<void> => undefined });
    let collects = 0;
    class Mover extends FakeMover {
      collect(): Promise<unknown> {
        collects++;
        put(3, 4, 2); // the coal it walked to
        put(1, 2, 1); // the iron sword beside it
        // the collect's own count says nothing of the rotten flesh: it came during the fight
        return Promise.resolve({ ok: true, gained: { coal: 2, iron_sword: 1 } });
      }
    }
    const pve = new PveController({ source: new FakeSource(), world: { entities: new Map(), inventory, self: { runtimeId: 1n, health: 20 } }, loop, skills: new Mover(), home: () => undefined, shelter: () => undefined, inactive: () => false, options: {} });
    const before = pve.junkSnapshot();
    put(2, 3, 3); // picked up during the fight (the bot stood on the drops)
    await pve.collectAfterFight(before); // no thrower wired: nothing thrown
    const thrown: { name: string; count: number; slots?: number[] }[][] = [];
    pve.junkThrow = async (orders) => {
      thrown.push(orders);
      for (const o of orders) for (let s = 0; s < 36; s++) if (inventory.slots[s]?.name === o.name && (!o.slots || o.slots.includes(s))) put(s, 0, 0);
      if (thrown.length === 1) put(7, 6, 1); // the walk out of the throw's reach picked up leather boots (none worn: better than none, kept)
      if (thrown.length === 1) put(8, 3, 2); // and 2 more rotten flesh
    };
    await pve.collectAfterFight(before);
    expect(collects).toBe(2);
    expect(thrown).toEqual([
      [{ name: 'iron_sword', count: 1, slots: [1] }, { name: 'rotten_flesh', count: 3 }],
      [{ name: 'rotten_flesh', count: 2 }],
    ]);
    expect(inventory.slots.slice(0, 9).map((s) => s?.name ?? null)).toEqual(['diamond_sword', null, null, 'coal', null, 'string', null, 'leather_boots', null]);
  });
});

describe('the unload never stores junk', () => {
  let n = 0;
  const chest = (o: Partial<PlanChest> & { key?: string }): PlanChest => {
    const i = n++;
    return { key: o.key ?? `c${i}`, pos: o.pos ?? { x: i * 3, y: 0, z: 0 }, kind: o.kind ?? 'chest', label: o.label, free: o.free ?? 27, contents: o.contents ?? {}, room: o.room ?? {}, boxes: o.boxes ?? { empty: 0, full: 0 }, ...(o.inBoxes ? { inBoxes: o.inBoxes } : {}) };
  };
  const s = (slot: number, name: string, count = 64, extra: Partial<UnloadSlot> = {}): UnloadSlot => ({ slot, name, count, ...extra });

  it('junk is planned as drops: not moved, not kept, not overflow, even into a chest labelled junk', () => {
    const slots = [s(0, 'diamond_sword', 1), s(1, 'iron_sword', 1, { damage: 30 }), s(2, 'rotten_flesh', 40), s(3, 'coal', 20), s(4, 'leather_chestplate', 1), s(5, 'arrow', 12), s(6, 'phantom_membrane', 10), s(7, 'bone', 9)];
    const p = planUnload(slots, [chest({ key: 'junk', label: 'junk' }), chest({ key: 'e' })], { worn: netherite });
    expect(p.moves.map((m) => m.name).sort()).toEqual(['bone', 'coal', 'phantom_membrane']);
    expect(p.moves.find((m) => m.name === 'phantom_membrane')!.count).toBe(MEMBRANE_KEEP);
    expect(p.junk.map((x) => `${x.count} ${x.name}`).sort()).toEqual(['1 iron_sword', '1 leather_chestplate', '12 arrow', `${10 - MEMBRANE_KEEP} phantom_membrane`, '40 rotten_flesh'].sort());
    expect(p.kept.map((k) => k.name)).toEqual(['diamond_sword']);
    expect(p.overflow).toEqual([]);
    // what the chests hold counts first: with 8 membranes stored every carried one is junk
    const q = planUnload(slots, [chest({ key: 'e', contents: { phantom_membrane: MEMBRANE_KEEP } })], { worn: netherite });
    expect(q.moves.some((m) => m.name === 'phantom_membrane')).toBe(false);
    expect(q.junk.find((x) => x.name === 'phantom_membrane')!.count).toBe(10);
    // a bow in a chest: the carried plain bow is junk (bows would pile up there)
    expect(planUnload([s(0, 'bow', 1)], [chest({ key: 'e', contents: { bow: 1 } })]).junk.map((x) => x.name)).toEqual(['bow']);
    expect(planUnload([s(0, 'bow', 1)], [chest({ key: 'e' })]).moves.map((x) => x.name)).toEqual(['bow']);
  });

  it('no fill or box step packs junk; the chore trigger counts the junk slots', () => {
    const slots = Array.from({ length: 28 }, (_, i) => s(i, 'rotten_flesh', 64));
    const p = planUnload([...slots, s(30, 'undyed_shulker_box', 1, { boxUsed: 0 }), s(31, 'undyed_shulker_box', 1, { boxUsed: 0 })], [chest({ key: 'e', contents: { rotten_flesh: 32 } })]); // (Track RF63: under a stack: no stock of the owner's)
    expect(p.steps).toEqual([]);
    expect(p.moves.filter((m) => m.name === 'rotten_flesh')).toEqual([]);
    expect(p.junk).toHaveLength(28);
    expect(unloadableStacks(slots, { dropsJunk: true }).stacks).toBe(28);
    expect(unloadableStacks(slots).stacks).toBe(0); // no dropper wired: nothing for the chore to do
  });

  it('an unload throws the junk away at its end and says so; the chest gets only the coal', async () => {
    const dropped: string[] = [];
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest' } },
      inv: [item('diamond_sword', 1), item('rotten_flesh', 30), item('coal', 20), { ...item('iron_sword', 1), damage: 40 }],
      dropJunk: (inv) => async (orders) => {
        const out: { name: string; count: number }[] = [];
        for (const o of orders) {
          let left = o.count;
          inv.forEach((x, i) => {
            if (x?.name !== o.name || left <= 0 || o.slots?.includes(i) === false) return;
            const k = Math.min(left, x.count);
            inv[i] = x.count - k > 0 ? { ...x, count: x.count - k } : null;
            left -= k;
          });
          out.push({ name: o.name, count: o.count - left });
          dropped.push(`${o.count - left} ${o.name}${o.slots ? ` from ${o.slots.join(',')}` : ''}`);
        }
        return { dropped: out };
      },
    });
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never);
    expect(r.ok).toBe(true);
    expect(r.moved).toEqual([{ name: 'coal', count: 20, to: 'chest 3 0 0' }]);
    expect(dropped.sort()).toEqual(['1 iron_sword from 3', '30 rotten_flesh']);
    expect(h.boxes.get('3,0,0')!.slots.filter((x) => x).map((x) => x!.name)).toEqual(['coal']);
    expect(unloadLine(r)).toContain('threw away 30 rotten_flesh, 1 iron_sword (junk)');
    expect(h.inv.filter((x) => x).map((x) => x!.name)).toEqual(['diamond_sword']);
  });

  it('what a `!get` brought (holdCount) is never junk, whatever kind it is: list junk, mob gear, a capped item (before: thrown away by the next unload)', () => {
    const gets: [string, number, Record<string, number>][] = [['string', 20, { string: 10 }], ['spider_eye', 8, {}], ['iron_leggings', 1, {}], ['phantom_membrane', 5, { phantom_membrane: 20 }]];
    for (const [name, count, contents] of gets) {
      const slots = [s(0, 'diamond_leggings', 1), s(10, name, count)];
      const at = [chest({ key: 'e', contents })];
      expect(planUnload(slots, at).junk.map((x) => x.name), name).toEqual([name]); // (not asked for: junk as ever)
      const p = planUnload(slots, at, { holdCount: new Map([[name, count]]) });
      expect(p.junk, name).toEqual([]);
      expect(p.moves.filter((m) => m.name === name), name).toEqual([]);
      expect(p.kept.find((k) => k.name === name), name).toMatchObject({ count });
    }
    // one rule for the unload, the room chore and the pickups: what the owner asked for, by a take from home too
    const cmd = fs.readFileSync(new URL('../../../src/chat/commands-home.ts', import.meta.url), 'utf8');
    expect(cmd).toMatch(/const getProduce = [^;]*;[^;]*;\s*return new Set\(\[.*\.\.\.gotKept\(\)\.keys\(\)\]\);/s);
    expect(cmd.match(/getProduce\(\)/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('with no dropper the junk stays carried and the line says why', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest' } }, inv: [item('rotten_flesh', 30), item('coal', 20)] });
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never);
    expect(r.moved.map((m) => m.name)).toEqual(['coal']);
    expect(unloadLine(r)).toContain('junk: kept 30 rotten_flesh: no way to drop it');
  });
});

describe('the room chore drops junk before the inventory is full', () => {
  const inv = (list: [string, number, Partial<RoomSlot>?][]): RoomSlot[] => list.map(([name, count, extra], slot) => ({ slot, name, count, key: `${name}|0|-`, ...(extra ?? {}) }));
  it('mob gear goes from its own slot; the best sword stays', () => {
    const fill: [string, number][] = Array.from({ length: 30 }, (_, i) => [`stone_bricks_${i}`, 64]);
    const slots = inv([['iron_sword', 1, { damage: 200 }], ['iron_sword', 1, { damage: 5 }], ['leather_helmet', 1], ['rotten_flesh', 12], ['bow', 1], ['bow', 1, { damage: 100 }], ...fill]);
    const p = planRoom(slots, { worn: ['diamond_helmet'] });
    const junk = p.steps.filter((x) => x.kind === 'junk');
    expect(junk.map((x) => x.kind === 'junk' && `${x.count} ${x.name}${x.from ? ` from ${x.from.join(',')}` : ''}`).sort()).toEqual(['1 bow from 5', '1 iron_sword from 0', '1 leather_helmet from 2', '12 rotten_flesh'].sort());
    expect(p.after).toBeGreaterThanOrEqual(4); // 0 free before: the four junk slots
    // keepMobGear: only the rotten flesh
    const k = planRoom(slots, { worn: ['diamond_helmet'], keepMobGear: true }).steps.filter((x) => x.kind === 'junk');
    expect(k.map((x) => x.kind === 'junk' && x.name)).toEqual(['rotten_flesh']);
  });
});

describe('!unload junk: the junk out of the home chests', () => {
  it('chestJunk: judged against the inventory and the other chests', () => {
    const chest = [j(0, 'rotten_flesh', 64), j(1, 'iron_sword'), j(2, 'iron_sword', 1, { enchants: [{ id: ENCH_MENDING, lvl: 1 }] }), j(3, 'coal', 64), j(4, 'phantom_membrane', 12), j(5, 'bow'), j(6, 'arrow', 30)];
    const own = [j(0, 'diamond_sword')];
    expect(chestJunk(chest, own).map((p) => `${p.slot} ${p.count} ${p.name}`)).toEqual(['0 64 rotten_flesh', '1 1 iron_sword', `4 ${12 - MEMBRANE_KEEP} phantom_membrane`]);
    // a bow carried: the chest's bow is junk; the arrows stay (a bow kept)
    expect(chestJunk(chest, [...own, j(1, 'bow')]).map((p) => p.name)).toContain('bow');
    // the other chests hold 8 membranes already: all 12 go
    expect(chestJunk(chest, own, { stored: { phantom_membrane: MEMBRANE_KEEP } }).find((p) => p.name === 'phantom_membrane')!.count).toBe(12);
  });

  it('takes the junk out chest by chest, throws it away, says how much; the rest stays', async () => {
    const thrown: { name: string; count: number }[] = [];
    const h = fakeHome({
      containers: {
        '3,0,0': { kind: 'chest', items: [item('rotten_flesh', 64), item('rotten_flesh', 64), item('coal', 20), item('iron_sword', 1), { ...item('iron_sword', 1), enchants: [{ id: ENCH_MENDING, lvl: 1 }] }] },
        '-3,0,0': { kind: 'chest', items: [item('string', 12), item('leather_boots', 1), item('oak_log', 32)] },
        '0,0,4': { kind: 'chest', items: [item('stone', 64)] },
      },
      inv: [item('diamond_sword', 1)],
      dropJunk: (inv) => async (orders) => {
        const out: { name: string; count: number }[] = [];
        for (const o of orders) {
          let left = o.count;
          inv.forEach((x, i) => {
            if (x?.name !== o.name || left <= 0 || o.slots?.includes(i) === false) return;
            const k = Math.min(left, x.count);
            inv[i] = x.count - k > 0 ? { ...x, count: x.count - k } : null;
            left -= k;
          });
          out.push({ name: o.name, count: o.count - left });
          thrown.push({ name: o.name, count: o.count - left });
        }
        return { dropped: out };
      },
      junkOptions: () => ({ protect: [] }),
    });
    await h.logistics.scan(never);
    h.calls.length = 0;
    const r = await h.logistics.unload(never, { junk: true });
    expect(r.ok).toBe(true);
    const by = (list: { name: string; count: number }[]) => Object.fromEntries([...list.reduce((m, x) => m.set(x.name, (m.get(x.name) ?? 0) + x.count), new Map<string, number>())]);
    expect(by(thrown)).toEqual({ rotten_flesh: 128, iron_sword: 1, string: 12 }); // the leather boots stay: no boots worn, better than none
    expect(by(r.dropped!)).toEqual(by(thrown));
    expect(r.cleaned).toEqual({ chests: 2, left: [] });
    // the chest without junk names was never opened
    expect(h.calls.filter((c) => c.startsWith('open'))).not.toContain('open 0,0,4');
    expect(h.boxes.get('3,0,0')!.slots.filter((x) => x).map((x) => `${x!.name}${x!.enchants ? '*' : ''}`).sort()).toEqual(['coal', 'iron_sword*']);
    expect(h.boxes.get('-3,0,0')!.slots.filter((x) => x).map((x) => x!.name)).toEqual(['leather_boots', 'oak_log']);
    expect(h.memory.get({ x: 3, y: 0, z: 0 })!.contents).toEqual({ coal: 20, iron_sword: 1 });
    expect(junkCleanLine(r)).toBe('unload junk: threw away 12 string, 128 rotten_flesh, 1 iron_sword (from 2 chests), 141 in all'); // nearest chest first (the scan left the bot by the west one)
    expect(h.inv.filter((x) => x).map((x) => x!.name)).toEqual(['diamond_sword']);
  });

  it('with a full inventory it throws its own junk first; a chest it cannot empty in one go is opened again', async () => {
    const thrown: string[] = [];
    const inv0 = [item('diamond_sword', 1), ...Array.from({ length: 32 }, (_, i) => item(`stone_${i}`, 64)), item('rotten_flesh', 5)];
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: Array.from({ length: 6 }, () => item('rotten_flesh', 64)) } },
      inv: inv0,
      dropJunk: (inv) => async (orders) => {
        for (const o of orders) {
          let left = o.count;
          inv.forEach((x, i) => {
            if (x?.name !== o.name || left <= 0) return;
            const k = Math.min(left, x.count);
            inv[i] = x.count - k > 0 ? { ...x, count: x.count - k } : null;
            left -= k;
          });
          thrown.push(`${o.count - left} ${o.name}`);
        }
        return { dropped: orders.map((o) => ({ name: o.name, count: o.count })) };
      },
    });
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never, { junk: true });
    expect(r.ok).toBe(true);
    expect(thrown[0]).toBe('5 rotten_flesh'); // its own first
    expect(thrown.reduce((a, t) => a + Number(t.split(' ')[0]), 0)).toBe(5 + 6 * 64);
    expect(h.boxes.get('3,0,0')!.slots.every((x) => !x)).toBe(true);
    expect(h.calls.filter((c) => c.startsWith('open 3,0,0')).length).toBeGreaterThan(2);
  });

  it('refuses with no dropper; says when nothing was there', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('coal', 5)] } }, inv: [] });
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never, { junk: true });
    expect(r.ok).toBe(false);
    expect(junkCleanLine(r)).toContain('no way to drop junk here');
    const g = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('coal', 5)] } }, inv: [], dropJunk: () => async () => ({ dropped: [] }) });
    await g.logistics.scan(never);
    expect(junkCleanLine(await g.logistics.unload(never, { junk: true }))).toBe('unload junk: no junk in the chests at home or carried');
  });
});

// Track RF5 (decision 0137 addendum 2): on the live world a collect after a fight gained a copper_helmet (no mob gear:
// the copper tier was unknown) and a skeleton's bow with its arrows was carried through the whole round, shown in
// `!inv` tools and `!mend status`, and thrown only at the home unload (the home holding a bow). The pickup now judges as
// the unload does: against the home chests and the carried boxes too; a player's things are never junk.
describe('Track RF5: mob gear at the pickup, as at the unload', () => {
  it('copper armour and a copper sword are mob gear: a plain copper helmet beside a netherite one is junk at the pickup', () => {
    for (const n of ['copper_helmet', 'copper_chestplate', 'copper_leggings', 'copper_boots', 'copper_sword', 'minecraft:copper_helmet']) expect(isMobGear(n)).toBe(true);
    expect(isMobGear('copper_pickaxe')).toBe(false);
    expect(armourSlotOf('copper_helmet')).toBe(0);
    expect(armourScore('copper_chestplate')).toBe(40);
    expect([maxDurability('copper_helmet'), maxDurability('copper_chestplate'), maxDurability('copper_leggings'), maxDurability('copper_boots'), maxDurability('copper_pickaxe')]).toEqual([121, 176, 165, 143, 190]);
    expect([...mobGearJunk([j(0, 'copper_helmet')], { worn: netherite })]).toEqual([0]);
    expect(junkPickup({ name: 'copper_helmet', count: 1 }, [j(0, 'diamond_sword')], { worn: netherite })).toBe(true);
    // nothing worn on the head: better than none, kept (and put on)
    expect(junkPickup({ name: 'copper_helmet', count: 1 }, [j(0, 'diamond_sword')], { worn: [] })).toBe(false);
    expect(repairMaterials('copper_chestplate')).toEqual(['copper_ingot']);
  });

  /** A PvE controller on a model inventory: `put(slot, id, count)` sets a slot (ids: NAMES). */
  const NAMES: Record<number, string> = { 1: 'netherite_sword', 2: 'bow', 3: 'arrow', 4: 'bone', 5: 'iron_sword', 6: 'netherite_helmet', 7: 'copper_helmet' };
  const v4 = (id: number, count: number): ItemV4 => ({ network_id: id, count, metadata: 0, has_stack_id: false, block_runtime_id: 0 });
  const rig = () => {
    const toItem = (i: ItemV4): ItemStack | null => (i.network_id === 0 ? null : { name: NAMES[i.network_id]!, networkId: i.network_id, count: i.count, metadata: 0 });
    const inventory = new Inventory(toItem, () => 1n);
    const put = (slot: number, id: number, n: number): void => inventory.handleInventorySlot({ window_id: 0, slot, item: v4(id, n) });
    put(0, 1, 1);
    const loop = Object.assign(new FakeLoop(), { waitTicks: async (): Promise<void> => undefined });
    const gains: [number, number, number][] = [];
    class Mover extends FakeMover {
      collect(): Promise<unknown> {
        for (const [s, id, n] of gains) put(s, id, n);
        return Promise.resolve({ ok: true });
      }
    }
    const pve = new PveController({ source: new FakeSource(), world: { entities: new Map(), inventory, self: { runtimeId: 1n, health: 20 } }, loop, skills: new Mover(), home: () => undefined, shelter: () => undefined, inactive: () => false, options: {} });
    const thrown: { name: string; count: number; slots?: number[] }[][] = [];
    pve.junkThrow = async (orders) => {
      thrown.push(orders);
      for (const o of orders) for (let s = 0; s < 36; s++) if (inventory.slots[s]?.name === o.name && (!o.slots || o.slots.includes(s))) put(s, 0, 0);
    };
    return { inventory, put, pve, gains, thrown };
  };
  const ground = (name: string, count = 1): ItemStack => ({ name, networkId: 9, count, metadata: 0 });

  it("the collect's filter: a bow and arrows are left on the ground when the home chests keep a bow (and its 64 arrows); the first bow with none at home is taken", () => {
    const r = rig();
    expect(r.pve.pickupFilter().filter(ground('bow'))).toBe(true); // nothing known of home: the one best bow
    r.pve.junkHave = () => ({ stored: { bow: 1, arrow: ARROW_KEEP }, boxed: {} });
    expect(r.pve.pickupFilter().filter(ground('bow'))).toBe(false);
    expect(r.pve.pickupFilter().filter(ground('arrow', 6))).toBe(false);
    expect(r.pve.pickupFilter().filter(ground('bone', 2))).toBe(true);
    // a bow in a carried box counts the same
    r.pve.junkHave = () => ({ stored: {}, boxed: { bow: 1 } });
    expect(r.pve.pickupFilter().filter(ground('bow'))).toBe(false);
    r.pve.junkHave = () => ({ stored: {}, boxed: {} });
    expect(r.pve.pickupFilter().filter(ground('bow'))).toBe(true);
  });

  it('collectAfterFight: the bow, its arrows and a copper helmet picked up with the bones are thrown at once; the bones stay', async () => {
    const r = rig();
    r.pve.junkHave = () => ({ stored: { bow: 1, arrow: 200 }, boxed: {} });
    r.inventory.handleInventorySlot({ window_id: WINDOW_ARMOR, slot: 0, item: v4(6, 1) });
    const before = r.pve.junkSnapshot();
    r.gains.push([2, 2, 1], [3, 3, 6], [4, 4, 2], [5, 7, 1]);
    await r.pve.collectAfterFight(before);
    expect(r.thrown).toEqual([[{ name: 'bow', count: 1, slots: [2] }, { name: 'copper_helmet', count: 1, slots: [5] }, { name: 'arrow', count: 6 }]]);
    expect(r.inventory.slots.slice(0, 6).map((s) => s?.name ?? null)).toEqual(['netherite_sword', null, null, null, 'bone', null]);
  });

  it("a player's things (fetched by !recover) are never junk at the pickup: their iron sword stays, the bot's own spare goes", async () => {
    const r = rig();
    const marks = new RecoveredMarks({ slots: () => r.inventory.slots });
    setRecoveredMarks(r.inventory, marks);
    try {
      marks.capture('Steve');
      r.put(6, 5, 1);
      marks.update();
      marks.endCapture();
      expect([...recoveredSlots(r.inventory)]).toEqual([6]);
      const before = r.pve.junkSnapshot();
      r.gains.push([7, 5, 1]);
      await r.pve.collectAfterFight(before);
      expect(r.thrown).toEqual([[{ name: 'iron_sword', count: 1, slots: [7] }]]);
      expect(r.inventory.slots[6]?.name).toBe('iron_sword');
    } finally {
      setRecoveredMarks(r.inventory, undefined);
    }
  });

  it('the home unload and the pickup see the same: junkHave counts the read home chests and the carried boxes', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('bow', 1), item('arrow', 64)] } }, inv: [] });
    await h.logistics.scan(never);
    expect(h.logistics.junkHave()).toEqual({ stored: { bow: 1, arrow: 64 }, boxed: {} });
  });

  it("`!inv` tools and `!mend status` leave out a mob's bow or crossbow (no Mending); a Mending bow is still mended; a trident is named as before", () => {
    const ok = () => true;
    const bow: ItemStack = { name: 'bow', networkId: 1, count: 1, metadata: 0, damage: 4 };
    const pick: ItemStack = { name: 'netherite_pickaxe', networkId: 2, count: 1, metadata: 0, damage: 918 };
    expect(inventoryTools([pick, bow, null], ok)).toEqual(['netherite_pickaxe 1113/2031']);
    expect(strayGear('bow') && strayGear('crossbow') && strayGear('minecraft:bow')).toBe(true);
    expect(strayGear('trident') || strayGear('netherite_pickaxe') || strayGear('iron_sword')).toBe(false);
    const piece = (name: string, mending: boolean): MendPiece => ({ name, where: 'carried', slot: 0, left: 10, max: maxDurability(name)!, mending, aside: false, wornOut: false });
    const axe = { ...piece('netherite_axe', true), left: 2031 };
    expect(mendStatusLine([axe, piece('netherite_pickaxe', false), piece('bow', false)])).toBe('mend: Mending on netherite_axe full; no Mending: netherite_pickaxe');
    expect(mendStatusLine([axe, piece('bow', true)])).toBe('mend: Mending on bow 10/384, netherite_axe full');
    expect(mendStatusLine([axe, piece('trident', false)])).toBe('mend: Mending on netherite_axe full; no Mending: trident');
  });
});
