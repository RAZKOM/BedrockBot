/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track EC1 (decision 0175, docs/dev/home.md "The ender chest"): the bot's ender chest on fakes. The memory (contents,
// the ender chests known by place and dimension, the file), the watch on every open, the Digger's guard (an ender chest
// only by the ender skill's own pick-up and only with Silk Touch), the eye of ender kept for an ender chest's own craft,
// `!stock` and the storage index counting it, `!put ... in ender` / `!bring ... from ender` parsing and replies, the
// session (one standing used and never dug; the carried one set down, used and picked up again with Silk Touch, or left
// standing and remembered without it), the Mending elytra refused, and the stash step's ender step before a shulker box.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BringController, endLine, type BringHost } from '../../../src/chat/commands-bring.ts';
import { parsePutArgs } from '../../../src/chat/commands-home.ts';
import { neverConsume } from '../../../src/chat/commands-craft.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import { Stash, type StashSkills } from '../../../src/skills/container/stash.ts';
import { Digger, type DigLoop, type DigWorld } from '../../../src/skills/dig/index.ts';
import { parseBringArgs, resolveBringItem } from '../../../src/skills/home/bring.ts';
import { ENDER_CHEST, EnderMemory, EnderOps, enderRefusal, enderStatusLine, ingredientAllowed, keepFor, silkSlot, watchEnder, type EnderDeps } from '../../../src/skills/home/ender.ts';
import { stockLine } from '../../../src/skills/home/memory.ts';
import { buildStorageIndex } from '../../../src/skills/home/storage.ts';
import type { TickExtrasProvider } from '../../../src/skills/input/inputLoop.ts';
import type { ChestRecord } from '../../../src/world/cache/chests.ts';
import type { BlockInfo, ContainerView, ItemStack, Vec3 } from '../../../src/world/types.ts';
import type { WithdrawReport } from '../../../src/skills/home/logistics.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import type { BringRunner, DeliverResult } from '../../../src/tasks/process/bring.ts';
import type { Sender } from '../../../src/chat/chat.ts';

const item = (name: string, count = 64, enchants?: { id: number; lvl: number }[]): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...(enchants ? { enchants } : {}) });
const SILK = [{ id: 16, lvl: 1 }];
const MENDING = [{ id: 26, lvl: 1 }];
const AIR: BlockInfo = { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
const STONE: BlockInfo = { name: 'stone', stateId: 1, states: {}, hardness: 1.5, solid: true, boxes: [[0, 0, 0, 1, 1, 1]] };
const ENDER: BlockInfo = { name: 'ender_chest', stateId: 2, states: {}, hardness: 22.5, solid: true, boxes: [[0.0625, 0, 0.0625, 0.9375, 0.875, 0.9375]] };
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const rec = (x: number, contents: Record<string, number>): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 20, stacks: 3, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1 });

describe('EnderMemory', () => {
  it('keeps the contents as last seen and the ender chests by place and dimension; a placed one stays the bot\'s; it is written and read back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ender-'));
    try {
      const m = new EnderMemory({ dir });
      expect(m.readAt).toBe(0);
      expect(m.free()).toBe(27);
      m.setSlots([item('diamond', 12), null, item('elytra', 1, MENDING), item('diamond', 3)], 1000);
      expect(m.counts()).toEqual({ diamond: 15, elytra: 1 });
      expect(m.free()).toBe(24);
      m.remember({ x: 1, y: 2, z: 3 }, 0, 'bot', 5);
      m.remember({ x: 1, y: 2, z: 3 }, 0, 'seen', 6); // seen again: still the bot's own
      m.remember({ x: 1, y: 2, z: 3 }, -1 + 2, 'seen', 7); // the same cell in the Nether is another one
      expect(m.isOwn({ x: 1, y: 2, z: 3 }, 0)).toBe(true);
      expect(m.isOwn({ x: 1, y: 2, z: 3 }, 1)).toBe(false);
      expect(m.placedIn(0)).toHaveLength(1);
      await m.flush();
      const again = new EnderMemory({ dir });
      expect(again.counts()).toEqual({ diamond: 15, elytra: 1 });
      expect(again.readAt).toBe(1000);
      expect(again.slots()[2]?.enchants).toEqual(MENDING);
      expect(again.isOwn({ x: 1, y: 2, z: 3 }, 0)).toBe(true);
      expect(again.forget({ x: 1, y: 2, z: 3 }, 0)).toBe(true);
      expect(again.placedIn(0)).toEqual([]);
      expect(enderStatusLine(m, 1000 + 120_000)).toBe('ender chest: 15 diamond, 1 elytra; 24 slots of 27 free (read 2 min ago); ender chests I know: 1 2 3 (nether), 1 2 3 (mine)');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('watchEnder: any ender chest window the bot opens is read, on its contents and on every change; another container is not', () => {
    const opens = new Set<(c: { id: number; pos: Vec3 }) => void>();
    const closes = new Set<(id: number) => void>();
    const changes = new Set<(w: number, s: number | undefined) => void>();
    const windows = new Map<number, ContainerView>();
    const blocks: Record<string, string> = { '5,0,5': 'ender_chest', '7,0,7': 'chest' };
    const mem = new EnderMemory();
    const off = watchEnder({
      containers: { onOpen: (fn) => (opens.add(fn), () => opens.delete(fn)), onClose: (fn) => (closes.add(fn), () => closes.delete(fn)) },
      inventory: { window: (id) => windows.get(id), onChange: (fn) => (changes.add(fn), () => changes.delete(fn)) },
      blockAt: (p) => ({ name: blocks[key(p)] ?? 'air' }),
      dimension: () => 0,
      memory: () => mem,
      now: () => 50,
    });
    const slots = (list: (ItemStack | null)[]): (ItemStack | null)[] => [...list, ...Array.from({ length: 27 - list.length }, () => null)];
    // a chest: nothing read
    windows.set(3, { id: 3, slots: slots([item('dirt')]) });
    for (const fn of opens) fn({ id: 3, pos: { x: 7, y: 0, z: 7 } });
    expect(mem.readAt).toBe(0);
    // the ender chest: read at once, and again on a change while open
    windows.set(4, { id: 4, slots: slots([item('emerald', 5)]) });
    for (const fn of opens) fn({ id: 4, pos: { x: 5, y: 0, z: 5 } });
    expect(mem.counts()).toEqual({ emerald: 5 });
    expect(mem.get({ x: 5, y: 0, z: 5 }, 0)?.by).toBe('seen');
    windows.set(4, { id: 4, slots: slots([item('emerald', 5), item('gold_ingot', 9)]) });
    for (const fn of changes) fn(4, 1);
    expect(mem.counts()).toEqual({ emerald: 5, gold_ingot: 9 });
    for (const fn of closes) fn(4);
    windows.set(4, { id: 4, slots: slots([]) });
    for (const fn of changes) fn(4, 1); // closed: no longer the ender window
    expect(mem.counts()).toEqual({ emerald: 5, gold_ingot: 9 });
    off();
    expect(opens.size + closes.size + changes.size).toBe(0);
  });
});

// ---- the Digger's guard ------------------------------------------------------------------------------------------------

class FakeLoop implements DigLoop {
  state = { pos: { x: 0.5, y: -60, z: 0.5 }, tick: 0n, ready: true };
  setCommand(): void {}
  setTickExtras(_fn: TickExtrasProvider | undefined): void {}
}

describe('the Digger never breaks an ender chest but by the ender skill, with Silk Touch', () => {
  const setup = (tool: ItemStack | null) => {
    const world: DigWorld & { inventory: { slots: (ItemStack | null)[]; selected: number } } = {
      blockAt: (p) => (p.x === 2 && p.y === -60 && p.z === 0 ? ENDER : AIR),
      onBlockUpdate: () => () => undefined,
      inventory: { slots: [tool, ...Array.from({ length: 35 }, () => null)], selected: 0 },
    };
    return new Digger({ loop: new FakeLoop(), world, hotbar: { select: () => true } });
  };
  it('any other dig is refused (a quarry, a build, a plain dig): ender_chest_kept', async () => {
    const r = await setup(item('diamond_pickaxe', 1, SILK)).dig({ x: 2, y: -60, z: 0 });
    expect(r).toMatchObject({ ok: false, reason: 'ender_chest_kept' });
  });
  it('its own pick-up with a plain pickaxe is refused: no_silk_touch (a plain pickaxe breaks it into 8 obsidian)', async () => {
    const r = await setup(item('diamond_pickaxe', 1)).dig({ x: 2, y: -60, z: 0 }, { tool: 0, ownEnder: true });
    expect(r).toMatchObject({ ok: false, reason: 'no_silk_touch' });
  });
});

// ---- crafting ----------------------------------------------------------------------------------------------------------

describe('an eye of ender is an ingredient of an ender chest only', () => {
  it('kept by every craft but the ender chest\'s own', () => {
    expect(neverConsume('ender_eye')).toBe(true);
    expect(ingredientAllowed('ender_eye', 'ender_chest')).toBe(true);
    expect(ingredientAllowed('ender_eye', 'end_crystal')).toBe(false);
    expect(keepFor(neverConsume, 'ender_chest')!('ender_eye')).toBe(false);
    expect(keepFor(neverConsume, 'end_crystal')!('ender_eye')).toBe(true);
    expect(keepFor(neverConsume, 'ender_chest')!('obsidian')).toBe(false);
    expect(keepFor(neverConsume, 'ender_chest')!('diamond_pickaxe')).toBe(true); // the rest of the rule stays
  });
});

// ---- !stock, the storage index ----------------------------------------------------------------------------------------

describe('!stock and the storage index count the ender chest, said apart', () => {
  const mem = new EnderMemory();
  mem.setSlots([item('diamond', 12), item('emerald', 3)], 100);
  it('!stock and !stock <item>', () => {
    const store = { all: () => [rec(3, { diamond: 5, coal: 20 })] };
    expect(stockLine(store, 'diamonds', undefined, Infinity, mem)).toBe('diamonds: 5 in chest 3 0 0, 12 in my ender chest (17 in all)');
    expect(stockLine(store, 'emerald', undefined, Infinity, mem)).toBe('emerald: 3 in my ender chest (none in the 1 container I know)');
    expect(stockLine(store, undefined, undefined, Infinity, mem)).toBe('stock: 1 container: 20 coal, 5 diamond; my ender chest: 12 diamond, 3 emerald');
    expect(stockLine({ all: () => [] }, 'diamond', undefined, Infinity, mem)).toBe('diamond: 12 in my ender chest');
    // never read: as before
    expect(stockLine(store, 'diamond', undefined, Infinity, new EnderMemory())).toBe('diamond: 5 in chest 3 0 0');
  });
  it('the index: an ender place, its totals', () => {
    const ix = buildStorageIndex({ dims: [{ dim: 0, records: [rec(3, { diamond: 5 })] }], ender: { counts: mem.counts(), readAt: 100 }, now: 200 });
    expect(ix.items.get('diamond')).toMatchObject({ total: 17, loose: 5, ender: 12 });
    expect(ix.where('diamond').map((p) => `${p.where} ${p.count}`)).toEqual(['ender 12', 'chest 5']);
    expect(ix.totals()).toMatchObject({ items: 20, ender: 15 });
  });
});

// ---- the commands --------------------------------------------------------------------------------------------------------

describe('!put ... in ender, !bring ... from ender', () => {
  it('parses the ender chest as the target and the source', () => {
    const known = (n: string) => ['diamond', 'elytra'].includes(n);
    expect(parsePutArgs(['diamonds', '12', 'in', 'ender'], known)).toEqual({ at: 'ender', item: 'diamond', n: 12 });
    expect(parsePutArgs(['slot', '4', 'in', 'my', 'ender', 'chest'], known)).toEqual({ at: 'ender', slot: 4 });
    expect(parsePutArgs(['diamond', 'in', '1', '2', '3'], known)).toEqual({ at: { x: 1, y: 2, z: 3 }, item: 'diamond', n: 1 });
    expect(parsePutArgs(['diamond', 'in', 'enderman'], known)).toHaveProperty('error');
    expect(parseBringArgs(['diamond', '5', 'from', 'ender'])).toEqual({ name: 'diamond', count: 5, to: undefined, ender: true });
    expect(parseBringArgs(['elytra', 'from', 'my', 'ender', 'chest', 'to', 'home'])).toEqual({ name: 'elytra', count: undefined, to: 'home', ender: true });
    expect(parseBringArgs(['diamond', 'from', 'chest'])).toHaveProperty('error');
  });

  it('a Mending elytra and the elytra flown never go in', () => {
    expect(enderRefusal(item('elytra', 1, MENDING))).toBe('a Mending elytra never goes into the ender chest');
    expect(enderRefusal(item('elytra', 1), true)).toBe('the elytra I fly with stays with me');
    expect(enderRefusal(item('elytra', 1))).toBeUndefined();
    expect(enderRefusal(item('diamond', 1, MENDING))).toBeUndefined();
  });

  const steve: Sender = { kind: 'player', name: 'Steve', xuid: '' };
  const bringHost = (records: ChestRecord[], ender: Record<string, number>, why?: string) => {
    const processes = new ProcessManager();
    const jobs: string[] = [];
    const runner: BringRunner = {
      withdraw: async (_c, job) => {
        jobs.push(`withdraw ${job.want} ${job.item.word}${job.ender ? ' from ender' : ''}`);
        return new Promise<WithdrawReport>(() => undefined);
      },
      deliver: async () => new Promise<DeliverResult>(() => undefined),
      cancel: () => undefined,
    };
    const h: BringHost = { processes, records: () => records, inventory: () => [], home: () => ({ x: 0, y: 0, z: 0 }), runner, settings: new RuntimeSettings(), ender: { counts: () => ender, readAt: 5, why: () => why } };
    const said: string[] = [];
    const c = new BringController(h);
    return { said, jobs, run: (a: string) => c.run(steve, a.split(' '), (m) => said.push(m)) };
  };

  it('!bring from ender starts a take out of it; without `from ender` the chests are said short and the ender chest named', async () => {
    const t = bringHost([rec(3, { coal: 4 })], { diamond: 12 });
    t.run('diamond 5 from ender');
    expect(t.said).toEqual(['bringing 5 diamonds to Steve (from my ender chest: 12 there when I last looked)']);
    await new Promise((r) => setTimeout(r, 0));
    expect(t.jobs).toEqual(['withdraw 5 diamond from ender']);
    t.run('diamond 5');
    expect(t.said[1]).toBe('bring: no diamond in the chests I know; 12 in my ender chest: !bring diamond from ender');
    t.run('emerald from ender');
    expect(t.said[2]).toBe('bring: my ender chest held no emerald when I last opened it (!stock ender)');
    const u = bringHost([], { diamond: 12 }, 'I carry no ender chest and know none near (!get ender_chest makes one)');
    u.run('diamond from ender');
    expect(u.said).toEqual(['bring: I carry no ender chest and know none near (!get ender_chest makes one)']);
  });

  it('the end line says the ender chest', () => {
    const job = { item: resolveBringItem('diamond', new Set(['diamond'])), want: 5, to: { player: 'Steve' }, ender: true as const };
    const w: WithdrawReport = { ok: true, taken: { diamond: 5 }, from: ['my ender chest, set down and picked up again'], boxes: [], carried: 5, chests: 1, requests: 0, ms: 1 };
    expect(endLine(job, { withdraw: w, deliver: { ok: true, at: 'player' } })).toBe('brought 5 diamonds (from my ender chest, set down and picked up again)');
    expect(endLine(job, { withdraw: { ...w, taken: {}, from: [], carried: 0, reason: 'my ender chest held no more' }, deliver: undefined })).toBe('bring: took no diamond out of my ender chest: my ender chest held no more');
  });
});

// ---- the session ---------------------------------------------------------------------------------------------------------

function opsHarness(o: { slots: (ItemStack | null)[]; blocks?: Record<string, BlockInfo>; home?: Vec3; toHotbar?: boolean }) {
  const slots: (ItemStack | null)[] = [...o.slots, ...Array.from({ length: 36 - o.slots.length }, () => null)];
  const blocks: Record<string, BlockInfo> = { ...o.blocks };
  const blockAt = (p: Vec3): BlockInfo => blocks[key(p)] ?? (p.y < 0 ? STONE : AIR);
  const calls: string[] = [];
  const window: (ItemStack | null)[] = Array.from({ length: 27 }, () => null);
  const mem = new EnderMemory();
  const view: ContainerView = { id: 7, slots: window };
  let lying: string | undefined;
  const d: EnderDeps = {
    skills: {
      goto: async (g) => {
        calls.push(`goto ${key((g as { p: Vec3 }).p)}`);
        return { ok: true };
      },
      open: async (p) => {
        calls.push(`open ${key(p)}`);
        return blockAt(p).name === ENDER_CHEST ? { ok: true, view, open: { id: 7, type: 'container', pos: p, openedAt: 0 }, block: 'ender_chest' } : { ok: false, reason: 'not_a_container:air' };
      },
      closeContainer: async () => {
        calls.push('close');
        return true;
      },
      depositSlots: async (_v, moves) => {
        const moved: Record<string, number> = {};
        for (const m of moves) {
          const s = slots[m.slot];
          if (!s) continue;
          const to = window.findIndex((x) => !x);
          if (to < 0) return { ok: false, reason: 'container_full', moved, total: 0, requests: 0, errors: 0 };
          window[to] = { ...s, count: m.count };
          moved[s.name] = (moved[s.name] ?? 0) + m.count;
          slots[m.slot] = s.count > m.count ? { ...s, count: s.count - m.count } : null;
        }
        calls.push(`deposit ${JSON.stringify(moved)}`);
        return { ok: true, moved, total: 0, requests: moves.length, errors: 0 };
      },
      take: async (_v, slot, count) => {
        const s = window[slot]!;
        const n = Math.min(count ?? s.count, s.count);
        const to = slots.findIndex((x) => !x);
        slots[to] = { ...s, count: n };
        window[slot] = s.count > n ? { ...s, count: s.count - n } : null;
        calls.push(`take ${n} ${s.name}`);
        return { ok: true, moved: n, to };
      },
      place: async (p, po) => {
        calls.push(`place ${key(p)} ${String(po?.item)}`);
        const i = slots.findIndex((s) => s?.name === po?.item);
        if (i < 0) return { ok: false, reason: 'no_item' };
        slots[i] = slots[i]!.count > 1 ? { ...slots[i]!, count: slots[i]!.count - 1 } : null;
        blocks[key(p)] = ENDER;
        return { ok: true };
      },
      dig: async (p, opts) => {
        calls.push(`dig ${key(p)} tool ${String(opts?.tool)} own ${String(opts?.ownEnder)}`);
        blocks[key(p)] = AIR;
        lying = ENDER_CHEST;
        return { ok: true };
      },
      collect: async () => {
        calls.push('collect');
        if (lying) slots[slots.findIndex((x) => !x)] = item(lying, 1);
        lying = undefined;
        return { ok: true, gained: {}, pickedUp: 1, skipped: 0, ticks: 5, corrections: 0 };
      },
    },
    inventory: { slots, window: (id) => (id === 7 ? view : undefined) },
    blockAt,
    find: (origin, r) => Object.entries(blocks).filter(([, b]) => b.name === ENDER_CHEST).map(([k]) => { const [x, y, z] = k.split(',').map(Number); return { x: x!, y: y!, z: z! }; }).filter((p) => Math.hypot(p.x - origin.x, p.y - origin.y, p.z - origin.z) <= r),
    position: () => ({ x: 0.5, y: 0, z: 0.5 }),
    dimension: () => 0,
    home: () => o.home,
    homeRadius: () => 16,
    memory: () => mem,
    spots: () => [{ x: 1, y: 0, z: 0 }],
    ...(o.toHotbar
      ? {
          toHotbar: async (slot: number) => {
            calls.push(`toHotbar ${slot}`);
            [slots[8], slots[slot]] = [slots[slot]!, slots[8]!];
            return 8;
          },
        }
      : {}),
  };
  return { ops: new EnderOps(d), slots, calls, window, mem, blocks };
}

describe('EnderOps.session', () => {
  it('the carried one: set down beside the bot, the items put in, picked up again with the Silk Touch pickaxe (moved into the hotbar first)', async () => {
    const h = opsHarness({ slots: [item('cobblestone'), item(ENDER_CHEST, 1), item('diamond', 20), ...Array.from({ length: 7 }, () => null), item('diamond_pickaxe', 1, SILK)], toHotbar: true });
    const r = await h.ops.put(() => false, () => [{ slot: 2, count: 20, name: 'diamond' }]);
    expect(r).toMatchObject({ ok: true, placed: true, pickedUp: true, value: { moved: { diamond: 20 }, left: 0 } });
    expect(h.calls).toEqual(['place 1,0,0 ender_chest', 'open 1,0,0', 'deposit {"diamond":20}', 'close', 'toHotbar 10', 'dig 1,0,0 tool 8 own true', 'collect']);
    expect(h.ops.carried()).toBe(1);
    expect(h.mem.counts()).toEqual({ diamond: 20 });
    expect(h.mem.placedIn(0)).toEqual([]); // picked up: forgotten
  });

  it('no Silk Touch pickaxe: it stays standing, remembered as the bot\'s own, and never dug with a plain pickaxe', async () => {
    const h = opsHarness({ slots: [item('diamond_pickaxe', 1), item(ENDER_CHEST, 1), item('diamond', 20)] });
    const r = await h.ops.put(() => false, () => [{ slot: 2, count: 20, name: 'diamond' }]);
    expect(r).toMatchObject({ ok: true, placed: true, left: 'no Silk Touch pickaxe to pick it up (a plain one breaks it into obsidian)' });
    expect(h.calls.some((c) => c.startsWith('dig'))).toBe(false);
    expect(h.mem.isOwn({ x: 1, y: 0, z: 0 }, 0)).toBe(true);
    // later, with a Silk Touch pickaxe: that one is used and picked up again
    h.slots[3] = item('iron_pickaxe', 1, SILK);
    h.slots[4] = item('gold_ingot', 7);
    h.calls.length = 0;
    const again = await h.ops.put(() => false, () => [{ slot: 4, count: 7, name: 'gold_ingot' }]);
    expect(again).toMatchObject({ ok: true, pickedUp: true, value: { moved: { gold_ingot: 7 } } });
    expect(again.placed).toBe(false);
    expect(h.calls).toEqual(['goto 1,0,0', 'open 1,0,0', 'deposit {"gold_ingot":7}', 'close', 'dig 1,0,0 tool 3 own true', 'collect']);
    expect(h.ops.carried()).toBe(1);
    // the stash step never sets one down without Silk Touch
    const g = opsHarness({ slots: [item(ENDER_CHEST, 1), item('diamond', 20)] });
    expect(g.ops.why({ needSilk: true, findR: 6, walkR: 0 })).toBe('I carry an ender chest but no Silk Touch pickaxe to pick it up again');
  });

  it('one standing near (anyone\'s): walked to and used, never set down or dug', async () => {
    const h = opsHarness({ slots: [item(ENDER_CHEST, 1), item('diamond_pickaxe', 1, SILK)], blocks: { '4,0,3': ENDER } });
    h.window[5] = item('emerald', 30);
    const r = await h.ops.take(() => false, (n) => n === 'emerald', 10);
    expect(r).toMatchObject({ ok: true, at: { x: 4, y: 0, z: 3 }, value: { taken: { emerald: 10 } } });
    expect(h.calls).toEqual(['goto 4,0,3', 'open 4,0,3', 'take 10 emerald', 'close']);
    expect(h.mem.counts()).toEqual({ emerald: 20 });
    expect(h.mem.get({ x: 4, y: 0, z: 3 }, 0)?.by).toBe('seen');
    expect(await h.ops.pickUp({ x: 4, y: 0, z: 3 })).toEqual({ ok: false, reason: 'it is not one I placed (never broken)' });
    expect(h.calls.some((c) => c.startsWith('dig'))).toBe(false);
  });

  it('Track RF35: a second session waits for the one under way (RC35: a second bring failed `busy with the ender chest` at once)', async () => {
    const h = opsHarness({ slots: [item(ENDER_CHEST, 1)], blocks: { '4,0,3': ENDER } });
    h.window[5] = item('emerald', 30);
    const first = h.ops.take(() => false, (n) => n === 'emerald', 10);
    const second = h.ops.take(() => false, (n) => n === 'emerald', 5);
    expect(await first).toMatchObject({ ok: true, value: { taken: { emerald: 10 } } });
    expect(await second).toMatchObject({ ok: true, value: { taken: { emerald: 5 } } });
    expect(h.calls).toEqual(['goto 4,0,3', 'open 4,0,3', 'take 10 emerald', 'close', 'goto 4,0,3', 'open 4,0,3', 'take 5 emerald', 'close']);
    // a stopped one stops waiting
    let stop = false;
    const third = h.ops.take(() => false, (n) => n === 'emerald', 1);
    const fourth = h.ops.take(() => stop, (n) => n === 'emerald', 1);
    stop = true;
    await third;
    expect(await fourth).toMatchObject({ ok: false, reason: 'interrupted' });
  });

  it('at home in the home area: the one at home first', async () => {
    const h = opsHarness({ slots: [item(ENDER_CHEST, 1)], blocks: { '2,0,-1': ENDER, '-9,0,9': ENDER }, home: { x: -10, y: 0, z: 10 } });
    expect(h.ops.pick().near).toEqual({ x: -9, y: 0, z: 9 });
  });

  it('silkSlot: a hotbar one first', () => {
    expect(silkSlot([item('diamond_pickaxe', 1), ...Array.from({ length: 10 }, () => null), item('iron_pickaxe', 1, SILK)])).toBe(11);
    expect(silkSlot([item('stone', 1), item('netherite_pickaxe', 1, SILK)])).toBe(1);
    expect(silkSlot([item('diamond_shovel', 1, SILK)])).toBe(-1);
  });
});

// ---- the stash step ------------------------------------------------------------------------------------------------------

describe('the stash step: the ender chest before a shulker box', () => {
  const run = async (stashEnder: boolean) => {
    const slots: (ItemStack | null)[] = [item('diamond', 30), item('raw_iron', 40), item('undyed_shulker_box', 1), ...Array.from({ length: 33 }, () => item('cobblestone'))];
    const calls: string[] = [];
    const skills: StashSkills = {
      goto: async () => ({ ok: true }),
      open: async () => ({ ok: false, reason: 'timeout' }),
      deposit: async () => ({ ok: true, moved: {}, total: 0, requests: 0, errors: 0 }),
      closeContainer: async () => true,
      place: async (p, o) => {
        calls.push(`place ${String(o?.item)}`);
        return { ok: false, reason: 'rejected' };
      },
      dig: async () => ({ ok: true }),
      collect: async () => ({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 1, corrections: 0 }),
      cancel: () => undefined,
    };
    const settings = new RuntimeSettings();
    settings.applyStartup('stashEnder', stashEnder);
    const stash = new Stash({ skills, inventory: { slots, freeSlots: () => slots.map((s, i) => (s ? -1 : i)).filter((i) => i >= 0) }, blockAt: (p) => (p.y < 0 ? STONE : AIR), position: () => ({ x: 0.5, y: 0, z: 0.5 }), settings });
    stash.ender = {
      ready: () => true,
      room: () => 27,
      put: async (moves) => {
        calls.push(`ender ${moves.map((m) => `${m.count} ${m.name}`).join(', ')}`);
        const moved: Record<string, number> = {};
        for (const m of moves) {
          moved[m.name] = (moved[m.name] ?? 0) + m.count;
          slots[m.slot] = null;
        }
        return { ok: true, moved, where: { x: 1, y: 0, z: 0 }, pickedUp: true };
      },
    };
    const ok = await stash.ifFull({ label: 'mine', wanted: (n) => n === 'diamond' });
    return { ok, calls, stash };
  };
  it('the finds and the items of value go in (never the filler), and no box is set down', async () => {
    const r = await run(true);
    expect(r.ok).toBe(true);
    expect(r.calls).toEqual(['ender 30 diamond, 40 raw_iron']);
    expect(r.stash.attempts[0]!.steps.map((s) => s.kind)).toEqual(['ender']);
    expect(r.stash.stats.ender).toBe(1);
  });
  it('stashEnder off: the box as before', async () => {
    const r = await run(false);
    expect(r.calls[0]).toBe('place undyed_shulker_box');
  });
});
