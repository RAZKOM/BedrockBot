/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// docs/dev/home.md "Bring": the pure part of `!bring` (skills/home/bring.ts: the word ->
// item names, the arguments, the plan, the reply words) and the withdrawal job of the home logistics
// (logistics.ts `withdraw`) on a fake home: nearest chest first, what is carried counts first, the
// memory counts down at once, a stale memory sends the bot on, whole shulker boxes only as the last
// source, cancellation.
import { describe, expect, it, vi } from 'vitest';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import { isShulkerBox, snapshotOf } from '../../../src/skills/container/chest.ts';
import { boxesOf, defaultCount, extractChoice, halfBox, itemsText, parseBringArgs, planBring, resolveBringItem, stockOf } from '../../../src/skills/home/bring.ts';
import { HomeLogistics, LOCK_MAX_MS, type HomeSkills } from '../../../src/skills/home/logistics.ts';
import { stockLine } from '../../../src/skills/home/memory.ts';
import { ChestMemory, chestKey, type ChestRecord } from '../../../src/world/cache/chests.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';

const item = (name: string, count = 64): ItemStack => ({ name, count, networkId: 1, metadata: 0 });
const block = (name: string, solid = true): BlockInfo => ({ name, stateId: 1, states: {}, hardness: 1, solid, boxes: solid ? [[0, 0, 0, 1, 1, 1]] : [] });
const nbt = (items: { name: string; count: number }[]) => ({ extra: { nbt: { nbt: { value: { Items: { value: { value: items.map((i) => ({ Name: { value: `minecraft:${i.name}` }, Count: { value: i.count } })) } } } } } } });

const rec = (x: number, contents: Record<string, number>, extra: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 20, stacks: 7, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...extra });

describe('bring: the word, the arguments, the reply words', () => {
  it('resolves through the memory names first, then the catalog', () => {
    expect(resolveBringItem('torches', ['torch', 'coal'])).toEqual({ word: 'torches', names: ['torch'], boxes: false });
    expect(resolveBringItem('torch', ['torch'])).toMatchObject({ names: ['torch'] });
    expect(resolveBringItem('shulker')).toEqual({ word: 'shulker_box', names: ['shulker_box'], boxes: true });
    expect(resolveBringItem('iron', ['iron_ingot']).names).toEqual(['iron_ingot', 'raw_iron']);
    expect(resolveBringItem('diamonds', ['diamond']).names).toEqual(['diamond']);
    expect(resolveBringItem('coal').names).toEqual(['coal']);
    expect(resolveBringItem('wood', ['oak_log', 'birch_log', 'coal']).names).toEqual(['oak_log', 'birch_log', 'logs']);
    expect(resolveBringItem('minecraft:Ender_Pearl', ['ender_pearl']).names).toEqual(['ender_pearl']);
    expect(resolveBringItem('unobtainium').names).toEqual(['unobtainium']);
    // an exact item the chests or the inventory hold is that item only (a build's `!bring stone 192` is not cobblestone)
    expect(resolveBringItem('stone', ['stone', 'cobblestone']).names).toEqual(['stone']);
    expect(resolveBringItem('raw_iron', ['raw_iron', 'iron_ingot']).names).toEqual(['raw_iron']);
    expect(defaultCount(resolveBringItem('torch', ['torch']))).toBe(64);
    expect(defaultCount(resolveBringItem('shulker'))).toBe(1);
    expect(defaultCount(resolveBringItem('ender_pearl', ['ender_pearl']))).toBe(16);
  });

  it('parses <item> [n] [to <player>|home], [n] <item>, me', () => {
    expect(parseBringArgs(['torch', '64'])).toEqual({ name: 'torch', count: 64, to: undefined });
    expect(parseBringArgs(['64', 'torches'])).toEqual({ name: 'torches', count: 64, to: undefined });
    expect(parseBringArgs(['coal', 'home'])).toEqual({ name: 'coal', count: undefined, to: 'home' });
    expect(parseBringArgs(['iron', '20', 'to', 'Steve'])).toEqual({ name: 'iron', count: 20, to: 'Steve' });
    expect(parseBringArgs(['iron', 'to', 'home'])).toEqual({ name: 'iron', count: undefined, to: 'home' });
    expect(parseBringArgs(['me', '64', 'torches'])).toEqual({ name: 'torches', count: 64, to: undefined });
    expect(parseBringArgs(['torches', 'to', 'me'])).toEqual({ name: 'torches', count: undefined, to: undefined });
    expect(parseBringArgs(['ender', 'pearl', '4'])).toEqual({ name: 'ender_pearl', count: 4, to: undefined });
    expect(parseBringArgs(['home'])).toEqual({ name: 'home', count: undefined, to: undefined }); // one word: an item called home
    expect(parseBringArgs(['torch', 'to'])).toEqual({ error: 'to <player> or to home' });
    expect(parseBringArgs(['4', 'coal', '5'])).toEqual({ error: 'one count only' });
    expect(parseBringArgs(['coal', '0'])).toEqual({ error: 'count must be 1 to 2304' });
  });

  it('item words: plural where it reads well', () => {
    expect(itemsText(64, 'torch')).toBe('64 torches');
    expect(itemsText(1, 'torch')).toBe('1 torch');
    expect(itemsText(20, 'coal')).toBe('20 coal');
    expect(itemsText(2, 'diamond')).toBe('2 diamonds');
    expect(itemsText(8, 'iron_ingot')).toBe('8 iron_ingots');
    expect(itemsText(1, 'undyed_shulker_box')).toBe('1 shulker box');
    expect(itemsText(3, 'red_shulker_box')).toBe('3 shulker boxes');
  });
});

describe('bring: Track BJ, whole boxes or items out of a box', () => {
  const dirt = resolveBringItem('dirt', ['dirt']);
  const full = { dirt: 1728 };
  const o = { x: 0, y: 0, z: 0 };
  const boxRec = (x: number, contents: Record<string, number>, list: Record<string, number>[]) =>
    rec(x, { ...contents, undyed_shulker_box: list.length }, { boxes: { empty: 0, full: list.length }, inBoxes: list.reduce<Record<string, number>>((a, b) => { for (const [k, v] of Object.entries(b)) a[k] = (a[k] ?? 0) + v; return a; }, {}), boxList: list });

  it('half a box is the threshold; the extract box is the one holding enough with the least', () => {
    expect(halfBox(dirt)).toBe(864);
    expect(halfBox(resolveBringItem('ender_pearl', ['ender_pearl']))).toBe(216);
    expect(extractChoice([0, 1728, 100, 30], 50)).toBe(2);
    expect(extractChoice([0, 1728, 100, 30], 200)).toBe(1);
    expect(extractChoice([10, 30], 200)).toBe(1);
    expect(extractChoice([0, 0], 5)).toBeUndefined();
  });

  it('!bring dirt 1000 with loose dirt and a full box: the box first, not 16 stacks', () => {
    const p = planBring([rec(2, { dirt: 640 }), boxRec(4, {}, [full])], dirt, 1000, 0, o);
    expect(p.sources.map((s) => [s.key, s.take, s.box, s.boxes])).toEqual([['4,0,0', 1000, true, 1]]);
    expect(p.short).toBe(0);
  });

  it('!bring dirt 2000: one box, then the loose remainder; a second box only once the loose stacks run out', () => {
    const p = planBring([rec(2, { dirt: 640 }), boxRec(4, {}, [full, full])], dirt, 2000, 0, o);
    expect(p.sources.map((s) => [s.key, s.take, s.box, !!s.extract])).toEqual([
      ['4,0,0', 1728, true, false],
      ['2,0,0', 272, false, false],
    ]);
    const q = planBring([rec(2, { dirt: 100 }), boxRec(4, {}, [full, full])], dirt, 2000, 0, o);
    expect(q.sources.map((s) => [s.key, s.take, s.box, !!s.extract])).toEqual([
      ['4,0,0', 1728, true, false],
      ['2,0,0', 100, false, false],
      ['4,0,0', 172, false, true],
    ]);
  });

  it('!bring dirt 10 with boxes only: taken out of the smallest box holding enough; never a whole box', () => {
    const p = planBring([boxRec(4, {}, [full, { dirt: 40, stone: 64 }])], dirt, 10, 0, o);
    expect(p.sources).toEqual([{ key: '4,0,0', pos: { x: 4, y: 0, z: 0 }, kind: 'chest', take: 10, box: false, extract: true }]);
  });

  it('a box of nothing but the item comes whole when it would be emptied anyway; the rest out of a box', () => {
    const small = { dirt: 500 };
    const p = planBring([boxRec(4, {}, [small, small, small])], dirt, 1200, 0, o);
    expect(p.sources.map((s) => [s.take, s.box, !!s.extract, s.boxes])).toEqual([
      [1000, true, false, 2], // 500 <= what is still needed: whole
      [200, false, true, undefined], // 200 < 500: out of the box
    ]);
    const q = planBring([boxRec(4, {}, [small, small, small])], dirt, 1900, 0, o);
    expect(q.sources.map((s) => [s.take, s.box, s.boxes])).toEqual([[1500, true, 3]]);
    expect(q.short).toBe(400);
    // a mixed box with 5 dirt (review d60c241 #9): never whole, even with 1000 missing
    const r = planBring([boxRec(4, {}, [{ dirt: 5, stone: 1000 }, { dirt: 1728 }])], dirt, 1000, 0, o);
    expect(r.sources.map((s) => [s.take, s.box, !!s.extract])).toEqual([[1000, true, false]]);
    const m = planBring([boxRec(4, {}, [{ dirt: 5, stone: 1000 }])], dirt, 1000, 0, o);
    expect(m.sources.map((s) => [s.take, s.box, !!s.extract])).toEqual([[5, false, true]]);
  });

  it('an old record without the per-box list: its boxes as one', () => {
    const r = rec(4, { undyed_shulker_box: 1 }, { boxes: { empty: 0, full: 1 }, inBoxes: { dirt: 1728 } });
    expect(boxesOf(r)).toEqual([{ dirt: 1728 }]);
    expect(planBring([r], dirt, 900, 0, o).sources[0]).toMatchObject({ box: true, take: 900 });
  });
});

describe('bring: the plan', () => {
  const torch = resolveBringItem('torch', ['torch']);

  it('nearest chest first by the memory, carried items first, the rest short', () => {
    const records = [rec(10, { torch: 30 }), rec(3, { torch: 40 }), rec(5, { coal: 64 })];
    const p = planBring(records, torch, 64, 0, { x: 0, y: 0, z: 0 });
    expect(p.sources.map((s) => [s.key, s.take, s.box])).toEqual([
      ['3,0,0', 40, false],
      ['10,0,0', 24, false],
    ]);
    expect(p).toMatchObject({ need: 64, loose: 70, boxed: 0, short: 0 });
    expect(planBring(records, torch, 64, 50, { x: 0, y: 0, z: 0 }).sources).toEqual([{ key: '3,0,0', pos: { x: 3, y: 0, z: 0 }, kind: 'chest', take: 14, box: false }]);
    expect(planBring(records, torch, 64, 64).sources).toEqual([]);
    expect(planBring(records, torch, 100, 0)).toMatchObject({ short: 30 });
  });

  it('skips unread, unreachable and partner records; boxes only when the loose stacks are short', () => {
    const dia = resolveBringItem('diamond', ['diamond']);
    const records = [
      rec(2, { diamond: 1 }),
      rec(4, { undyed_shulker_box: 1 }, { boxes: { empty: 0, full: 1 }, inBoxes: { diamond: 2 } }),
      rec(6, { diamond: 50 }, { unreachable: 'no path', unreachableAt: 1 }),
      rec(8, { diamond: 50 }, { readAt: 0 }),
    ];
    expect(stockOf(records, dia)).toEqual({ loose: 1, boxed: 2, chests: 2 });
    const p = planBring(records, dia, 1, 0, { x: 0, y: 0, z: 0 });
    expect(p.sources).toHaveLength(1);
    expect(p.sources[0]!.box).toBe(false);
    // 2 still needed and a box of nothing but 2 diamonds: emptied anyway, so it comes whole
    const q = planBring(records, dia, 3, 0, { x: 0, y: 0, z: 0 });
    expect(q.sources.map((s) => [s.key, s.take, s.box, !!s.extract])).toEqual([
      ['2,0,0', 1, false, false],
      ['4,0,0', 2, true, false],
    ]);
    // 1 still needed: below what the box holds: taken out of it
    const e = planBring(records, dia, 2, 0, { x: 0, y: 0, z: 0 });
    expect(e.sources.map((s) => [s.key, s.take, s.box, !!s.extract])).toEqual([
      ['2,0,0', 1, false, false],
      ['4,0,0', 1, false, true],
    ]);
    // the other half of a double chest is never a source
    const dbl = [rec(2, { diamond: 5 }, { partner: { x: 3, y: 0, z: 0 } }), rec(3, { diamond: 5 })];
    expect(stockOf(dbl, dia).loose).toBe(5);
  });
});

/** A fake home of chests (memory read by a scan first) for the withdrawal. */
function fakeHome(containers: Record<string, { items: (ItemStack | null)[]; raws?: unknown[] }>, inv0: (ItemStack | null)[] = []) {
  const boxes = new Map<string, { slots: (ItemStack | null)[]; raws: unknown[] }>();
  for (const [k, c] of Object.entries(containers)) boxes.set(k, { slots: [...c.items, ...Array.from({ length: 27 - c.items.length }, () => null)], raws: [...(c.raws ?? [])] });
  const inv: (ItemStack | null)[] = [...inv0, ...Array.from({ length: 36 - inv0.length }, () => null)];
  const invRaws: unknown[] = [];
  let pos: Vec3 = { x: 0.5, y: 0, z: 0.5 };
  let open: { slots: (ItemStack | null)[]; raws: unknown[] } | undefined;
  const calls: string[] = [];
  let onGoto: (() => void) | undefined;
  const parse = (k: string): Vec3 => {
    const [x, y, z] = k.split(',').map(Number);
    return { x: x!, y: y!, z: z! };
  };
  const blockAt = (p: Vec3): BlockInfo => (boxes.has(chestKey(p)) ? block('chest') : p.y < 0 ? block('stone') : block('air', false));
  const skills: HomeSkills = {
    goto: async (g) => {
      const p = (g as { p: Vec3 }).p;
      calls.push(`goto ${chestKey(p)}`);
      onGoto?.();
      pos = { x: p.x + 1, y: 0, z: p.z };
      return { ok: true };
    },
    open: async (p) => {
      calls.push(`open ${chestKey(p)}`);
      const b = boxes.get(chestKey(p));
      if (!b) return { ok: false, reason: 'not_a_container' };
      open = b;
      return { ok: true, view: { id: 5, slots: b.slots }, open: { id: 5, type: 'container', pos: p, openedAt: 0 }, block: 'chest' };
    },
    closeContainer: async () => {
      calls.push('close');
      open = undefined;
      return true;
    },
    snapshot: (v) => snapshotOf(v.slots, (i) => open?.raws[i]),
    depositSlots: async () => ({ ok: false, reason: 'no', moved: {}, total: 0, requests: 0, errors: 0 }),
    take: async (_v, slot, count) => {
      const b = open!;
      const it = b.slots[slot];
      if (!it) return { ok: false, reason: 'empty_source', moved: 0 };
      let to = isShulkerBox(it.name) ? -1 : inv.findIndex((s) => s?.name === it.name && s.count < 64);
      if (to < 0) to = inv.findIndex((s) => !s);
      if (to < 0) return { ok: false, reason: 'inventory_full', moved: 0 };
      const n = Math.min(count ?? it.count, it.count, 64 - (inv[to]?.count ?? 0));
      inv[to] = { ...it, count: (inv[to]?.count ?? 0) + n };
      invRaws[to] = b.raws[slot];
      b.slots[slot] = it.count - n > 0 ? { ...it, count: it.count - n } : null;
      if (!b.slots[slot]) b.raws[slot] = undefined;
      calls.push(`take ${slot} ${n}`);
      return { ok: true, moved: n, to };
    },
    place: async () => ({ ok: false, reason: 'no' }),
    dig: async () => ({ ok: false, reason: 'no' }),
    collect: async () => ({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 1, corrections: 0 }),
    cancel: () => calls.push('cancel'),
  };
  const memory = new ChestMemory();
  const logistics = new HomeLogistics({
    skills,
    inventory: { slots: inv, rawItem: (w, s) => (w === 0 ? invRaws[s] : open?.raws[s]) },
    world: {
      find: (pred, opts) =>
        [...boxes.keys()]
          .map(parse)
          .filter((p) => Math.hypot(p.x + 0.5 - opts.origin.x, p.z + 0.5 - opts.origin.z) <= opts.radius && pred(blockAt(p), p))
          .sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z)),
      blockAt,
    },
    position: () => pos,
    home: () => ({ x: 0, y: 0, z: 0 }),
    memory: () => memory,
    settings: new RuntimeSettings(),
    now: () => 1_000_000,
  });
  return {
    logistics,
    boxes,
    inv,
    calls,
    memory,
    onGoto: (fn: (() => void) | undefined) => {
      onGoto = fn;
    },
  };
}

const never = () => false;

describe('bring: the withdrawal (logistics.withdraw)', () => {
  it('64 torches from 40 + 30: nearest chest first, then the next; the memory counts down at once', async () => {
    const h = fakeHome({ '3,0,0': { items: [item('torch', 40)] }, '-8,0,0': { items: [item('torch', 30), item('coal', 64)] } });
    await h.logistics.scan(never);
    const torch = resolveBringItem('torch', ['torch']);
    const r = await h.logistics.withdraw(never, { item: torch, want: 64 });
    expect(r).toMatchObject({ ok: true, taken: { torch: 64 }, carried: 64, chests: 2, requests: 2, boxes: [] });
    // the scan ended at the chest at -8: it is the nearest now
    expect(r.from).toEqual(['chest -8 0 0', 'chest 3 0 0']);
    expect(h.calls.filter((c) => c.startsWith('open')).slice(-2)).toEqual(['open -8,0,0', 'open 3,0,0']);
    expect(h.memory.get({ x: -8, y: 0, z: 0 })!.contents).toEqual({ coal: 64 });
    expect(h.memory.get({ x: 3, y: 0, z: 0 })!.contents).toEqual({ torch: 6 });
    expect(stockLine(h.memory, 'torch')).toBe('torch: 6 in chest 3 0 0');
    // carried counts first: nothing more to take
    const again = await h.logistics.withdraw(never, { item: torch, want: 64 });
    expect(again).toMatchObject({ ok: true, taken: {}, chests: 0, carried: 64 });
  });

  it('a stale memory: the chest holds less than remembered, the bot goes on to the next one', async () => {
    const h = fakeHome({ '3,0,0': { items: [item('torch', 40)] }, '-8,0,0': { items: [item('torch', 30)] } });
    await h.logistics.scan(never);
    h.boxes.get('-8,0,0')!.slots[0] = item('torch', 10); // someone took 20 since the scan (the bot stands next to it)
    const r = await h.logistics.withdraw(never, { item: resolveBringItem('torch', ['torch']), want: 32 });
    expect(r).toMatchObject({ ok: true, taken: { torch: 32 }, chests: 2 });
    expect(h.memory.get({ x: -8, y: 0, z: 0 })!.contents).toEqual({});
    expect(h.memory.get({ x: 3, y: 0, z: 0 })!.contents).toEqual({ torch: 18 });
  });

  it('Track BK2: a chest whose stacks the take\'s choice refuses is passed over for the next one (before: the take ended there)', async () => {
    // the scan ends by the chest at -8: the nearest; it holds a worn Power II bow, the one at 3 plain bows that are not worn
    const bow = (damage: number, power = false): ItemStack => ({ ...item('bow', 1), damage, ...(power ? { enchants: [{ id: 19, lvl: 2 }] } : {}) });
    const h = fakeHome({ '3,0,0': { items: [bow(4), bow(84)] }, '-8,0,0': { items: [bow(369, true)] } });
    await h.logistics.scan(never);
    const fresh = { accept: (st: ItemStack) => (st.damage ?? 0) < 384 - 38, rank: (st: ItemStack) => -(st.damage ?? 0) };
    const r = await h.logistics.withdraw(never, { item: resolveBringItem('bow', ['bow']), want: 1, pick: fresh });
    expect(h.calls.filter((c) => c.startsWith('open')).slice(-2)).toEqual(['open -8,0,0', 'open 3,0,0']);
    expect(r).toMatchObject({ ok: true, taken: { bow: 1 }, chests: 2 });
    expect(h.inv.find((s) => s?.name === 'bow')?.damage).toBe(4);
    // the refused bow stays remembered (the memory keeps no wear); with no pick the nearest gives it
    expect(h.memory.get({ x: -8, y: 0, z: 0 })!.contents).toEqual({ bow: 1 });
  });

  it('short: takes all there is', async () => {
    const h = fakeHome({ '3,0,0': { items: [item('iron_ingot', 8)] } });
    await h.logistics.scan(never);
    const r = await h.logistics.withdraw(never, { item: resolveBringItem('iron', ['iron_ingot']), want: 20 });
    expect(r).toMatchObject({ ok: true, taken: { iron_ingot: 8 }, carried: 8, chests: 1 });
  });

  it('Track BJ: a big need: the box full of the item is taken whole before the loose stacks; its memory leaves the box counts', async () => {
    const full = Array.from({ length: 27 }, () => ({ name: 'dirt', count: 64 }));
    const h = fakeHome({ '3,0,0': { items: [item('dirt', 5), item('undyed_shulker_box', 1)], raws: [undefined, nbt(full)] } });
    await h.logistics.scan(never);
    const before = h.memory.get({ x: 3, y: 0, z: 0 })!;
    expect(before.boxes).toEqual({ empty: 0, full: 1 });
    expect(before.inBoxes).toEqual({ dirt: 1728 });
    expect(before.boxList).toEqual([{ dirt: 1728 }]);
    const r = await h.logistics.withdraw(never, { item: resolveBringItem('dirt', ['dirt']), want: 1000 });
    expect(r).toMatchObject({ ok: true, taken: { undyed_shulker_box: 1 }, boxes: [{ name: 'undyed_shulker_box', items: 1728, from: 'chest 3 0 0' }], carried: 0 });
    const after = h.memory.get({ x: 3, y: 0, z: 0 })!;
    expect(after.boxes).toEqual({ empty: 0, full: 0 });
    expect(after.inBoxes).toBeUndefined();
    expect(after.boxList).toBeUndefined();
    expect(after.contents).toEqual({ dirt: 5 });
    expect(h.inv.some((s) => s?.name === 'undyed_shulker_box')).toBe(true);
  });

  it('!bring shulker: empty boxes before full ones', async () => {
    const h = fakeHome({ '3,0,0': { items: [item('undyed_shulker_box', 1), item('red_shulker_box', 1)], raws: [nbt([{ name: 'stone', count: 1 }])] } });
    await h.logistics.scan(never);
    const r = await h.logistics.withdraw(never, { item: resolveBringItem('shulker'), want: 1 });
    expect(r.taken).toEqual({ red_shulker_box: 1 });
  });

  it('cancelled during the walk: interrupted, nothing taken', async () => {
    const h = fakeHome({ '3,0,0': { items: [item('torch', 40)] } });
    await h.logistics.scan(never);
    let stop = false;
    h.onGoto(() => {
      stop = true;
    });
    const r = await h.logistics.withdraw(() => stop, { item: resolveBringItem('torch', ['torch']), want: 10 });
    expect(r).toMatchObject({ ok: false, reason: 'interrupted', taken: {} });
  });
});

// decision 0138, docs/build.md "Rounds for a furnished part": several kinds' loose stacks in one job
describe('take: several kinds out of the home chests in one visit a chest (logistics.takeLoose, Track B13)', () => {
  it('a dozen kinds in two chests: two chests opened, every kind taken, the memory counts down', async () => {
    const kinds = ['flower_pot', 'jungle_button', 'lantern', 'candle', 'ladder', 'rail', 'lever', 'torch', 'loom', 'bell', 'anvil', 'barrel'];
    const h = fakeHome({ '3,0,0': { items: kinds.slice(0, 6).map((k, i) => item(k, i + 2)) }, '-8,0,0': { items: [...kinds.slice(6).map((k, i) => item(k, i + 2)), item('coal', 64)] } });
    await h.logistics.scan(never);
    expect([...h.logistics.looseCounts()].length).toBe(13);
    const opens0 = h.calls.filter((c) => c.startsWith('open')).length;
    const r = await h.logistics.takeLoose(never, Object.fromEntries(kinds.map((k) => [k, 1])));
    expect(Object.keys(r.taken).sort()).toEqual([...kinds].sort());
    expect(Object.values(r.taken).every((n) => n === 1)).toBe(true);
    expect(r).toMatchObject({ chests: 2, requests: 12 });
    expect(r.reason).toBeUndefined();
    expect(h.calls.filter((c) => c.startsWith('open')).length - opens0).toBe(2);
    // what was not asked for stays; the memory follows at once
    expect(h.memory.get({ x: -8, y: 0, z: 0 })!.contents.coal).toBe(64);
    expect(h.memory.get({ x: 3, y: 0, z: 0 })!.contents.flower_pot).toBe(1);
    expect(h.logistics.looseCounts().get('flower_pot')).toBe(1);
  });

  it('keeps the slots asked free: what finds no slot is left, a stack that tops up a carried one still comes', async () => {
    // 33 slots taken (3 free), 5 torches among them
    const inv = [item('torch', 5), ...Array.from({ length: 32 }, (_, i) => item(`kit_${i}`, 1))];
    const h = fakeHome({ '3,0,0': { items: [item('lantern', 4), item('rail', 8), item('ladder', 3), item('torch', 20)] } }, inv);
    await h.logistics.scan(never);
    const r = await h.logistics.takeLoose(never, { lantern: 4, rail: 8, ladder: 3, torch: 20 }, { keepFree: 1 });
    expect(r.taken).toEqual({ lantern: 4, rail: 8, torch: 20 });
    expect(r.reason).toBe('inventory_full');
    expect(h.inv.filter((s) => !s).length).toBe(1);
    expect(h.memory.get({ x: 3, y: 0, z: 0 })!.contents).toEqual({ ladder: 3 });
  });

  it('Track B15: a stack that tops up a carried one comes with fewer free slots than keepFree (0 free)', async () => {
    const inv = [item('jungle_log', 16), ...Array.from({ length: 35 }, (_, i) => item(`kit_${i}`, 1))];
    const h = fakeHome({ '3,0,0': { items: [item('jungle_log', 20), item('rail', 8)] } }, inv);
    await h.logistics.scan(never);
    const r = await h.logistics.takeLoose(never, { jungle_log: 1, rail: 8 }, { keepFree: 1 });
    expect(r.taken).toEqual({ jungle_log: 1 });
    expect(r.reason).toBe('inventory_full');
    expect(h.inv.find((s) => s?.name === 'jungle_log')?.count).toBe(17);
  });

  it('nothing comes out of a shulker box in a chest, and a chest that holds none of it is not opened', async () => {
    const h = fakeHome({ '3,0,0': { items: [item('undyed_shulker_box', 1), item('rail', 2)], raws: [nbt([{ name: 'lantern', count: 9 }])] }, '-8,0,0': { items: [item('coal', 64)] } });
    await h.logistics.scan(never);
    expect(h.logistics.looseCounts().get('lantern')).toBeUndefined();
    const opens0 = h.calls.filter((c) => c.startsWith('open')).length;
    const r = await h.logistics.takeLoose(never, { lantern: 4, rail: 2 });
    expect(r.taken).toEqual({ rail: 2 });
    expect(h.calls.filter((c) => c.startsWith('open')).length - opens0).toBe(1);
    expect(h.inv.some((s) => s?.name === 'undyed_shulker_box')).toBe(false);
  });

  it('cancelled during the walk: interrupted, nothing taken', async () => {
    const h = fakeHome({ '3,0,0': { items: [item('torch', 40)] } });
    await h.logistics.scan(never);
    let stop = false;
    h.onGoto(() => {
      stop = true;
    });
    expect(await h.logistics.takeLoose(() => stop, { torch: 10 })).toMatchObject({ reason: 'interrupted', taken: {} });
  });
});

describe('a job of the home logistics that never ends does not hold the next for good (Track B13)', () => {
  it('after LOCK_MAX_MS the job behind it runs', async () => {
    const h = fakeHome({ '3,0,0': { items: [item('torch', 40)] } });
    await h.logistics.scan(never);
    vi.useFakeTimers();
    try {
      void h.logistics.exclusive(() => new Promise<void>(() => {}));
      let ended = false;
      const p = h.logistics.takeLoose(never, { torch: 10 }).then((r) => ((ended = true), r));
      await vi.advanceTimersByTimeAsync(LOCK_MAX_MS - 1000);
      expect(ended).toBe(false); // (jobs run one after the other while the one before may still end)
      await vi.advanceTimersByTimeAsync(2000);
      expect((await p).taken).toEqual({ torch: 10 });
    } finally {
      vi.useRealTimers();
    }
  });
});
