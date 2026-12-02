// decision 0166, docs/dev/home.md "Item families": every item belongs to one family (skills/home/families.ts); a stack
// goes to a chest with the same item, else its family's chest, else an empty chest, else any chest with room
// (unloader.ts placeIn, planUnload, placeStacks); `!chests` shows one line per family (memory.ts familyLines);
// `!chests sort` moves stored stacks to their family's chest (unloader.ts planSort, logistics.ts sort) and is refused
// while a build runs; the one spare judgement (inventory/junk.ts spareGear) and what is never spare.
import { describe, expect, it } from 'vitest';
import { blockData } from '../../../src/data/blockData.ts';
import { chestFamily, declaredFamily, FAMILIES, familyOf, familyOfWords, familyStacks, judgedFamily, miscReason } from '../../../src/skills/home/families.ts';
import { chestsLine, familyLines, recordFrom, signOf } from '../../../src/skills/home/memory.ts';
import { gearKept, placeStacks, planSort, planUnload, sortLine, type PlanChest, type SortReport, type UnloadSlot } from '../../../src/skills/home/unloader.ts';
import { mobGearJunk, neverSpare, spareGear, type JunkItem } from '../../../src/skills/inventory/junk.ts';
import { snapshotOf } from '../../../src/skills/container/chest.ts';
import { ENCH_MENDING } from '../../../src/skills/survival/tools.ts';
import type { ChestRecord } from '../../../src/world/cache/chests.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { fakeHome, item } from './home-fakes.ts';

const never = () => false;
let n = 0;
const chest = (o: Partial<PlanChest> & { key?: string }): PlanChest => {
  const i = n++;
  return { key: o.key ?? `c${i}`, pos: o.pos ?? { x: i * 3, y: 0, z: 0 }, kind: o.kind ?? 'chest', label: o.label, ...(o.sign ? { sign: o.sign } : {}), free: o.free ?? 27, contents: o.contents ?? {}, room: o.room ?? {}, boxes: o.boxes ?? { empty: 0, full: 0 } };
};
const s = (slot: number, name: string, count = 64, extra: Partial<UnloadSlot> = {}): UnloadSlot => ({ slot, name, count, ...extra });

describe('item families', () => {
  it('every item of the game maps to one family; none is misc without a reason', () => {
    const items = blockData<{ itemsArray: { name: string }[] }>().itemsArray;
    expect(items.length).toBeGreaterThan(1500);
    const noReason: string[] = [];
    const counts = new Map<string, number>();
    for (const it of items) {
      const f = familyOf(it.name);
      expect(FAMILIES).toContain(f);
      counts.set(f, (counts.get(f) ?? 0) + 1);
      if (f === 'misc' && !miscReason(it.name)) noReason.push(it.name);
    }
    expect(noReason).toEqual([]);
    // every family but misc holds something
    for (const f of FAMILIES) expect(counts.get(f) ?? 0).toBeGreaterThan(0);
  });

  it('by rule and by table, with or without the minecraft: prefix', () => {
    const want: Record<string, string> = {
      coal: 'ores', 'minecraft:raw_iron': 'ores', iron_ingot: 'ores', copper_ore: 'ores', diamond: 'ores',
      oak_log: 'wood', spruce_planks: 'wood', stick: 'wood', oak_sapling: 'wood',
      cobblestone: 'stone', tuff: 'stone', cobbled_deepslate: 'stone', stone_bricks: 'stone', glass: 'stone',
      sand: 'dirt', gravel: 'dirt', dirt: 'dirt', grass_block: 'dirt',
      bread: 'food', cooked_beef: 'food',
      wheat: 'farming', wheat_seeds: 'farming', bone_meal: 'farming',
      redstone: 'redstone', repeater: 'redstone',
      iron_pickaxe: 'tools', shears: 'tools', crafting_table: 'tools',
      iron_sword: 'combat', iron_chestplate: 'combat', bow: 'combat', arrow: 'combat', shield: 'combat',
      rotten_flesh: 'drops', bone: 'drops', gunpowder: 'drops', string: 'drops',
      potion: 'brewing', blaze_powder: 'brewing', glass_bottle: 'brewing',
      enchanted_book: 'enchanting', book: 'enchanting',
      red_wool: 'decoration', flower_pot: 'decoration',
      minecart: 'transport', rail: 'transport', elytra: 'transport', firework_rocket: 'transport',
      netherrack: 'nether', end_stone: 'end',
      undyed_shulker_box: 'misc', chest: 'misc', barrier: 'misc',
    };
    for (const [name, f] of Object.entries(want)) expect([name, familyOf(name)]).toEqual([name, f]);
    expect(miscReason('red_shulker_box')).toBe('storage');
    expect(miscReason('barrier')).toBe('creative only');
    expect(miscReason('cobblestone')).toBeUndefined();
  });

  it('a chest names its family by a word (label, own name, sign), else by what it holds most of (a tie: the first family)', () => {
    expect(familyOfWords('Ores')).toBe('ores');
    expect(familyOfWords('my logs')).toBe('wood');
    expect(familyOfWords('Building blocks')).toBe('stone');
    expect(familyOfWords('random')).toBeUndefined();
    expect(familyOfWords(undefined)).toBeUndefined();
    expect(declaredFamily({ label: undefined, sign: 'potions' })).toBe('brewing');
    expect(declaredFamily({ label: 'wood', sign: 'potions' })).toBe('wood'); // the label first
    // judged: by stacks (ceil(count / max stack)); boxes inside a chest are left out of the judgement
    expect(familyStacks({ cobblestone: 130, iron_ingot: 64, undyed_shulker_box: 3 })).toEqual(new Map([['stone', 3], ['ores', 1]]));
    expect(judgedFamily({ cobblestone: 64, iron_ingot: 64 })).toBe('ores'); // a tie: FAMILIES order
    expect(judgedFamily({})).toBeUndefined();
    expect(chestFamily({ label: 'food', contents: { cobblestone: 640 } })).toBe('food');
    expect(chestFamily({ contents: { cobblestone: 640 } })).toBe('stone');
  });
});

describe('where a stack goes (decision 0166)', () => {
  it('1 the same item; 2 its family (judged by contents; a declared chest first); 3 an empty chest, which is then that family\'s; 4 any chest with room', () => {
    const same = chest({ key: 'same', contents: { raw_gold: 5 }, free: 26 });
    const ores = chest({ key: 'ores', contents: { iron_ingot: 640 }, free: 17 });
    const signed = chest({ key: 'signed', sign: 'ores', free: 27 });
    const empty = chest({ key: 'empty', free: 27 });
    const p = planUnload([s(0, 'raw_gold', 10), s(1, 'coal', 30), s(2, 'oak_log', 64), s(3, 'oak_planks', 20)], [same, ores, signed, empty], { reserve: 0 });
    expect(p.moves).toEqual([
      { slot: 0, name: 'raw_gold', count: 10, to: 'same', rule: 'same' },
      { slot: 1, name: 'coal', count: 30, to: 'signed', rule: 'family' }, // a chest that names the family beats one judged
      { slot: 2, name: 'oak_log', count: 64, to: 'empty', rule: 'empty' },
      { slot: 3, name: 'oak_planks', count: 20, to: 'empty', rule: 'family' }, // the empty chest is wood's now
    ]);
    // nothing of its family and no empty chest: any chest with room (never refused while room exists)
    const only = planUnload([s(0, 'red_wool', 5)], [ores], { reserve: 0 });
    expect(only.moves).toEqual([{ slot: 0, name: 'red_wool', count: 5, to: 'ores', rule: 'any' }]);
    expect(only.overflow).toEqual([]);
  });

  it("a full family chest falls back: to an empty chest, else to another family's chest with room", () => {
    const stone = chest({ key: 'stone', contents: { cobblestone: 27 * 64 }, free: 0 });
    const wood = chest({ key: 'wood', contents: { oak_log: 64 }, free: 26 });
    const empty = chest({ key: 'empty', free: 27 });
    expect(planUnload([s(0, 'andesite', 64)], [stone, wood, empty], { reserve: 0 }).moves).toEqual([{ slot: 0, name: 'andesite', count: 64, to: 'empty', rule: 'empty' }]);
    expect(planUnload([s(0, 'andesite', 64)], [stone, wood], { reserve: 0 }).moves).toEqual([{ slot: 0, name: 'andesite', count: 64, to: 'wood', rule: 'any' }]);
    // a stack split: what the family chest holds, then the fallback
    const part = chest({ key: 'part', contents: { cobblestone: 60 }, room: { cobblestone: 4 }, free: 0 });
    expect(planUnload([s(0, 'cobblestone', 64)], [part, wood], { reserve: 0 }).moves).toEqual([
      { slot: 0, name: 'cobblestone', count: 4, to: 'part', rule: 'same' },
      { slot: 0, name: 'cobblestone', count: 60, to: 'wood', rule: 'any' },
    ]);
  });

  it('the chest of spare shulker boxes takes loose stacks last, and is never an empty or a family chest', () => {
    const spares = chest({ key: 'spares', boxes: { empty: 2, full: 0 }, contents: { undyed_shulker_box: 2 }, free: 25 });
    const wood = chest({ key: 'wood', contents: { oak_log: 64 }, free: 3 });
    expect(planUnload([s(0, 'cobblestone', 64)], [spares, wood], { reserve: 0, boxing: false }).moves).toEqual([{ slot: 0, name: 'cobblestone', count: 64, to: 'wood', rule: 'any' }]);
    expect(planUnload([s(0, 'cobblestone', 64)], [spares], { reserve: 0, boxing: false }).moves).toEqual([{ slot: 0, name: 'cobblestone', count: 64, to: 'spares', rule: 'any' }]);
  });

  it('placeStacks (a build\'s park): each slot whole to the chest the rules pick, the fallback when the family chest is full; none when no chest has room', () => {
    const stone = chest({ key: 'stone', contents: { cobblestone: 64 }, free: 1 });
    const wood = chest({ key: 'wood', contents: { oak_log: 64 }, free: 10 });
    const placed = placeStacks([{ slot: 3, name: 'tuff', count: 64 }, { slot: 4, name: 'andesite', count: 64 }, { slot: 5, name: 'birch_log', count: 64 }], [stone, wood]);
    expect(placed).toEqual(new Map([['stone', [3]], ['wood', [4, 5]]]));
    expect(placeStacks([{ slot: 0, name: 'tuff', count: 64 }], [chest({ key: 'full', free: 0 })])).toEqual(new Map());
  });
});

describe('!chests sort (planSort)', () => {
  it('a mixed chest gives the stacks of other families to their chest, else to an empty chest; the rest stays where it is', () => {
    const mixed = chest({ key: 'mixed', pos: { x: 0, y: 0, z: 0 }, contents: { cobblestone: 640, oak_log: 128, bread: 10, red_shulker_box: 1 }, free: 13 });
    const wood = chest({ key: 'wood', pos: { x: 3, y: 0, z: 0 }, contents: { birch_log: 64 }, free: 26 });
    const empty = chest({ key: 'empty', pos: { x: 6, y: 0, z: 0 }, free: 27 });
    const p = planSort([mixed, wood, empty], { origin: { x: 0, y: 0, z: 0 } });
    expect(p.families.get('mixed')).toBe('stone');
    expect(p.moves).toEqual([
      { from: 'mixed', to: 'empty', item: 'bread', count: 10, family: 'food' },
      { from: 'mixed', to: 'wood', item: 'oak_log', count: 128, family: 'wood' },
    ]);
    expect(p.left).toEqual([]);
    // no chest of the family and no empty chest: left (a sort never fills another family's chest)
    const q = planSort([mixed, wood]);
    expect(q.moves.map((m) => `${m.item} -> ${m.to}`)).toEqual(['oak_log -> wood']);
    expect(q.left).toEqual([{ from: 'mixed', item: 'bread', count: 10, family: 'food' }]);
    // what gave nothing is skipped on the next try
    expect(planSort([mixed, wood, empty], { skip: new Set(['mixed|oak_log']) }).moves.map((m) => m.item)).toEqual(['bread']);
  });

  it('one family a chest: nothing to move; shulker box blocks and the chest of spares are never sorted', () => {
    const stone = chest({ key: 'stone', contents: { cobblestone: 640, andesite: 64 }, free: 16 });
    const spares = chest({ key: 'spares', boxes: { empty: 3, full: 0 }, contents: { undyed_shulker_box: 3, oak_log: 64 }, free: 23 });
    const box = chest({ key: 'box', kind: 'red_shulker_box', contents: { bread: 5, cobblestone: 64 }, free: 25 });
    const empty = chest({ key: 'empty', free: 27 });
    expect(planSort([stone, spares, box, empty]).moves).toEqual([]);
  });

  it('the reply: what moved where with the family; what stays for want of room; the refusal while a build runs; at most 256 characters', () => {
    const base: SortReport = { ok: true, moved: [], left: [], chests: 0, requests: 0, ms: 0 };
    expect(sortLine({ ...base, ok: false, reason: 'building' })).toBe('chests sort: not while a build runs (it takes its blocks from these chests); after the build ends');
    expect(sortLine(base)).toBe('chests sort: every chest holds one family already');
    expect(sortLine({ ...base, chests: 1, moved: [{ name: 'oak_log', count: 64, from: 'chest 0 0 0', to: 'chest 3 0 0', family: 'wood' }, { name: 'oak_log', count: 64, from: 'chest 0 0 0', to: 'chest 3 0 0', family: 'wood' }] })).toBe('chests sort: moved 128 oak_log -> chest 3 0 0 (wood and logs)');
    expect(sortLine({ ...base, left: [{ name: 'bread', count: 10, from: 'chest 0 0 0', family: 'food' }] })).toBe('chests sort: nothing moved; 1 kind stay where they are (no chest of their family and no empty chest has room: add a chest; 10 bread in chest 0 0 0)');
    const many = Array.from({ length: 30 }, (_, i) => ({ name: `item_${i}`, count: 64, from: 'chest 0 0 0', to: `chest ${i} 0 0`, family: 'stone' as const }));
    const line = sortLine({ ...base, chests: 2, moved: many });
    expect(line.length).toBeLessThanOrEqual(256);
    expect(line).toBe('chests sort: moved 1920 items of 30 kinds out of 2 chests into 30');
  });
});

describe('!chests: one line per family', () => {
  const rec = (x: number, items: [string, number][], o: Partial<ChestRecord> = {}): ChestRecord => {
    const slots = Array.from({ length: 27 }, () => null) as (ItemStack | null)[];
    items.forEach(([name, count], i) => (slots[i] = item(name, count)));
    return { ...recordFrom({ x, y: 0, z: 0 }, 'chest', snapshotOf(slots), undefined, 1000), ...o };
  };
  it('the families with their chests nearest first and how full; the empty ones; the spares; a hint for a mixed one', () => {
    const recs = [
      rec(10, [['cobblestone', 64], ['cobblestone', 64], ['oak_log', 64]]),
      rec(3, [['iron_ingot', 64]]),
      rec(6, [['raw_gold', 30]], { label: 'ores' }),
      rec(20, []),
      rec(30, [['undyed_shulker_box', 1], ['undyed_shulker_box', 1]]),
    ];
    expect(chestsLine(recs)).toBe('chests: 5 remembered (5 reachable): 5 chests (ores) | 2 families, 1 mixed, 1 empty');
    expect(familyLines(recs, { x: 0, y: 0, z: 0 })).toEqual([
      'ores and ingots: 2 containers, 2 of 54 slots used: chest 3 0 0 1/27, chest 6 0 0 (ores) 1/27',
      'stone and building blocks: 1 container, 3 of 27 slots used: chest 10 0 0 3/27 (mixed)',
      'empty: 1 container: chest 20 0 0',
      'shulker boxes: 1 container: chest 30 0 0 2/27 (2 empty boxes)',
      "1 container holds more than one family: !chests sort moves the stacks to their family's chest",
    ]);
    // many: one line of at most 256 characters with how many more
    const lots = Array.from({ length: 40 }, (_, i) => rec(i * 2, [['cobblestone', 64]]));
    const [line] = familyLines(lots);
    expect(line!.length).toBeLessThanOrEqual(256);
    expect(line).toMatch(/^stone and building blocks: 40 containers, 40 of 1080 slots used: chest 0 0 0 1\/27, .* \.\.\. and \d+ more$/);
  });
});

describe('a chest\'s own name or a sign on it (signOf)', () => {
  it('its own name first; else a sign beside it or above it (either half of a double chest), one with a family word first; colour codes left out', () => {
    const be = new Map<string, Record<string, unknown>>();
    const at = (p: { x: number; y: number; z: number }) => be.get(`${p.x},${p.y},${p.z}`);
    expect(signOf(at, { x: 0, y: 0, z: 0 })).toBeUndefined();
    be.set('1,0,0', { id: 'Sign', FrontText: { Text: 'hello' } });
    expect(signOf(at, { x: 0, y: 0, z: 0 })).toBe('hello');
    be.set('5,0,0', { id: 'HangingSign', FrontText: { Text: '§4Wood §rand logs' } });
    expect(signOf(at, { x: 0, y: 0, z: 0 }, { x: 4, y: 0, z: 0 })).toBe('Wood and logs'); // the partner's sign names a family
    be.set('0,0,0', { id: 'Chest', CustomName: '§aOres' });
    expect(signOf(at, { x: 0, y: 0, z: 0 })).toBe('Ores');
    be.set('9,1,0', { id: 'Sign', Text: 'potions' }); // above, the old single text
    expect(signOf(at, { x: 9, y: 0, z: 0 })).toBe('potions');
    be.set('8,0,9', { id: 'Banner', Text: 'food' }); // not a sign
    expect(signOf(at, { x: 9, y: 0, z: 9 })).toBeUndefined();
  });
});

describe('the spare judgement (decision 0166)', () => {
  const j = (slot: number, name: string, extra: Partial<JunkItem> = {}): JunkItem => ({ slot, name, count: 1, ...extra });
  it('spare only when the bot owns a better or equal piece for the same use; the best of a use never', () => {
    // worn diamond chestplate: the carried iron one is spare; the iron helmet has no better helmet: kept
    expect([...spareGear([j(0, 'iron_chestplate'), j(1, 'iron_helmet')], [{ name: 'diamond_chestplate' }])]).toEqual([0]);
    // equal pieces: the one with more uses left stays
    expect([...spareGear([j(0, 'iron_sword', { damage: 200 }), j(1, 'iron_sword', { damage: 3 })], [])]).toEqual([0]);
    // the same piece in a home chest (known by name, counted unworn) or a carried box covers a carried one
    expect([...spareGear([j(0, 'iron_boots')], [{ name: 'iron_boots' }])]).toEqual([0]);
    // a pickaxe and an axe are different uses
    expect([...spareGear([j(0, 'iron_pickaxe'), j(1, 'iron_axe')], [{ name: 'diamond_shovel' }])]).toEqual([]);
  });

  it('never spare: any enchantment, a protected kind, a kept slot (a tool kept for mending, what a build carries); the carried boxes and the home count as owned', () => {
    expect(neverSpare({ enchants: [{ id: ENCH_MENDING }] })).toBe(true);
    const worn = ['diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'diamond_boots'];
    const items = [j(0, 'iron_sword', { enchants: [{ id: 17, lvl: 1 }] }), j(1, 'iron_helmet'), j(2, 'iron_boots'), j(3, 'golden_sword'), j(4, 'bow')];
    expect([...mobGearJunk(items, { worn })].sort()).toEqual([1, 2, 3]); // the enchanted sword ranks above the gold one
    expect([...mobGearJunk(items, { worn, keep: new Set([1, 2]) })].sort()).toEqual([3]);
    expect([...mobGearJunk(items, { worn, protect: ['iron_helmet'] })].sort()).toEqual([2, 3]);
    // a bow in a carried box or at home: the carried one is spare
    expect([...mobGearJunk(items, { worn, boxed: { bow: 1 } })].sort()).toEqual([1, 2, 3, 4]);
    expect([...mobGearJunk(items, { worn, stored: { bow: 1 } })].sort()).toEqual([1, 2, 3, 4]);
  });

  it('the unload keeps a Mending piece and the kept slots carried; the rest of the worse gear is stored', () => {
    const slots = [s(0, 'diamond_pickaxe', 1), s(1, 'stone_pickaxe', 1, { enchants: [{ id: ENCH_MENDING, lvl: 1 }] }), s(2, 'stone_pickaxe', 1), s(3, 'iron_pickaxe', 1)];
    expect([...gearKept(slots)].sort()).toEqual([0, 1]);
    expect([...gearKept(slots, [], new Set([2]))].sort()).toEqual([0, 1, 2]);
    const p = planUnload(slots, [chest({ key: 'e' })], { reserve: 0, keepGear: new Set([2]) });
    expect(p.moves.map((m) => m.slot)).toEqual([3]);
    expect(p.junk).toEqual([]);
  });
});

describe('home logistics: families at the chests (decision 0166)', () => {
  it('park follows the families within the home chests and falls back to any chest with room', async () => {
    const h = fakeHome({
      containers: {
        '3,0,0': { kind: 'chest', items: [...Array.from({ length: 26 }, () => item('cobblestone')), null] }, // stone, 1 free
        '-3,0,0': { kind: 'chest', items: [item('oak_log')] }, // wood
      },
      inv: [item('tuff', 64), item('andesite', 64), item('birch_log', 64), item('coal', 64)],
    });
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    const r = await h.logistics.park(never, [0, 1, 2, 3]);
    expect(r.left).toBe(0);
    expect(r.moved.map((m) => `${m.count} ${m.name} -> ${m.to}`).sort()).toEqual(['64 andesite -> chest -3 0 0', '64 birch_log -> chest -3 0 0', '64 coal -> chest -3 0 0', '64 tuff -> chest 3 0 0']);
  });

  it('sort moves a mixed chest\'s stacks to their family\'s chest and says so; refused while a build runs, nothing opened', async () => {
    const containers = {
      '3,0,0': { kind: 'chest', items: [item('cobblestone'), item('cobblestone'), item('oak_log', 30)] },
      '-3,0,0': { kind: 'chest', items: [item('birch_log')] },
    };
    const busy = fakeHome({ containers, inv: [], building: () => true });
    await busy.logistics.scan(never);
    const calls = busy.calls.length;
    const no = await busy.logistics.sort(never);
    expect(no).toMatchObject({ ok: false, reason: 'building', moved: [] });
    expect(busy.calls.length).toBe(calls);
    expect(sortLine(no)).toContain('not while a build runs');

    const h = fakeHome({ containers, inv: [] });
    await h.logistics.scan(never);
    const r = await h.logistics.sort(never);
    expect(r.ok).toBe(true);
    expect(r.moved).toEqual([{ name: 'oak_log', count: 30, from: 'chest 3 0 0', to: 'chest -3 0 0', family: 'wood' }]);
    expect(sortLine(r)).toBe('chests sort: moved 30 oak_log -> chest -3 0 0 (wood and logs)');
    expect(h.boxes.get('3,0,0')!.slots.filter(Boolean).map((x) => x!.name)).toEqual(['cobblestone', 'cobblestone']);
    expect(h.boxes.get('-3,0,0')!.slots.filter(Boolean).map((x) => `${x!.count} ${x!.name}`).sort()).toEqual(['30 oak_log', '64 birch_log']);
    expect(h.inv.every((x) => !x)).toBe(true);
    // again: nothing to move
    expect(sortLine(await h.logistics.sort(never))).toBe('chests sort: every chest holds one family already');
  });

  it('the stash chests remember a sign beside a chest and a stack follows it', async () => {
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest' }, '-3,0,0': { kind: 'chest' } },
      inv: [item('coal', 64)],
      blockEntityAt: (p) => (p.x === -3 && p.y === 1 && p.z === 0 ? { id: 'Sign', FrontText: { Text: 'Ores' } } : undefined),
    });
    await h.logistics.scan(never);
    expect(h.memory.get({ x: -3, y: 0, z: 0 })).toMatchObject({ sign: 'Ores' });
    expect(h.logistics.plan().moves).toEqual([expect.objectContaining({ name: 'coal', to: '-3,0,0', rule: 'family' })]);
  });
});
