/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF56 (Realm check 53), the home side of a build's fetch:
//   3 a scan from a pit the build dug and could not leave: a container only a walk from home reaches is no unreachable
//     container (no mark, the rest left pending); a mark keeps the cell it was made from, and a mark made more than
//     MARK_MOVED off is probed again within its hour.
//   4 the wood of a chest and a crafting table: Bedrock's per-wood recipes (mangrove, crimson, warped planks) no longer
//     beat the planks tag recipe that uses spare wood or the build's own planks when their logs have no source near; the
//     craft step falls back to the chain without `needed` for any item; the stuck line says what the craft lacks.
//   5 the ender chest is kit: a build's park never parks it.
//   7 the park: every chest with room tried and none got to is said as such; two failed walks from one spot stop it.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { kitItem } from '../../src/chat/commands-build.ts';
import { billOf, billSteps, canCraftNow, craftWhy, nextFetchStep, parkKinds, type Bill, type FetchNow } from '../../src/skills/build/bill.ts';
import { maxStackOf } from '../../src/skills/container/chest.ts';
import { planChain } from '../../src/skills/craft/chain.ts';
import { bareName, RecipeIndex, type CraftingDataPacket } from '../../src/skills/craft/recipes.ts';
import { sourceRecords } from '../../src/skills/home/bring.ts';
import { MARK_MOVED, markedAway, reachableAgain } from '../../src/skills/home/logistics.ts';
import type { PathResult } from '../../src/skills/nav/astar.ts';
import { THROWAWAY_BLOCKS } from '../../src/skills/survival/keeper.ts';
import { ChestMemory, chestKey, type ChestRecord } from '../../src/world/cache/chests.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { fakeHome, item } from './skills/home-fakes.ts';
import { loadFixture, recordedLogin } from './world/helpers.ts';

const never = () => false;
const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
const rec = (x: number, contents: Record<string, number>, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 20, stacks: 3, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...o });
/** A straight path of `blocks` blocks ending at `at` (Track B16's probe). */
const found = (blocks: number, at: Vec3): PathResult => ({ status: 'found', path: Array.from({ length: blocks + 1 }, (_, i) => ({ x: at.x - (blocks - i), y: at.y, z: at.z, feet: at.y, move: 'walk' as const, cost: 1 })), cost: blocks, expanded: blocks, ms: 1, unknown: false, limited: false });
const NONE: PathResult = { status: 'none', path: [{ x: 0, y: 0, z: 0, feet: 0, move: 'start', cost: 0 }], cost: 0, expanded: 50, ms: 1, unknown: false, limited: false };
const capture = (lines: string[]) => ({ debug() {}, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) });
const gotos = (calls: readonly string[]): string[] => calls.filter((c) => c.startsWith('goto '));

// ---- 3: the scan from a pit ---------------------------------------------------------------------------------------

describe('Track RF56 (3): the home chests read from a pit the build dug: no mark, the rest pending', () => {
  /** A trench the build dug beside home (0 0 0), 2 deep: 5 blocks off home (at home), and no walk leaves it. */
  const PIT = { x: -4.5, y: -2, z: 0.5 };
  const HELD: Record<number, Record<string, number>> = { 3: { oak_log: 128 }, 5: { glass: 128, sand: 2 }, 7: { spruce_log: 64, cherry_log: 44 } };
  const containers = { '3,0,0': { kind: 'chest', items: [item('oak_log'), item('oak_log')] }, '5,0,0': { kind: 'chest', items: [item('glass'), item('glass'), item('sand', 2)] }, '7,0,0': { kind: 'chest', items: [item('spruce_log'), item('cherry_log', 44)] } };

  it('Realm 2026-12-20: one walk fails, nothing is marked, the other two wait for a scan from elsewhere; their contents still count (before: three walks, three marks for an hour)', async () => {
    const lines: string[] = [];
    const gotoFail = new Set(['3,0,0', '5,0,0', '7,0,0']);
    const h = fakeHome({
      containers,
      inv: [],
      gotoFail,
      // no path from the pit; from home a straight walk to each
      probe: async (g, from) => {
        const p = (g as { p: Vec3 }).p;
        return Math.floor(from.y) < 0 ? NONE : found(Math.ceil(Math.abs(p.x - from.x)), p);
      },
      log: capture(lines),
    });
    for (const [x, c] of Object.entries(HELD)) h.memory.set(rec(Number(x), c));
    h.setPos(PIT);
    expect(h.logistics.atHome()).toBe(true);
    const r = await h.logistics.scan(never);
    expect(r.ok).toBe(true);
    // one container walked to (the stand, then the chest's own goal), the walk failed from the pit
    const walked = [...new Set(gotos(h.calls))];
    expect(walked).toHaveLength(1);
    expect(gotos(h.calls)).toHaveLength(2);
    const first = walked[0]!.slice('goto '.length);
    expect(r.failed.map((f) => `${chestKey(f.p)} ${f.reason}`)).toEqual([`${first} goto: unreachable from -5 -2 0 (a walk from home gets there)`]);
    expect(r.unreachable).toEqual([]);
    expect(r.read).toEqual([]);
    expect(r.pending!.map(chestKey).sort()).toEqual(['3,0,0', '5,0,0', '7,0,0'].filter((k) => k !== first));
    expect(lines).toContain('chests: no walk from -5 -2 0 where I stand to the containers a walk from home reaches: 2 containers left for a scan from elsewhere');
    // nothing marked; what the chests held is still the home's stock (a take from home, `!stock`)
    for (const x of [3, 5, 7]) expect(h.memory.get({ x, y: 0, z: 0 })).toMatchObject({ contents: HELD[x], readAt: 1 });
    for (const x of [3, 5, 7]) expect(h.memory.get({ x, y: 0, z: 0 })?.unreachable).toBeUndefined();
    expect(sourceRecords(h.memory.all()).map(chestKey).sort()).toEqual(['3,0,0', '5,0,0', '7,0,0']);
    expect(h.logistics.looseCounts().get('oak_log')).toBe(128);
    expect(h.logistics.looseCounts().get('glass')).toBe(128);
    // out of the pit, back on home's block: the next scan reads all three (before: skipped for the hour as unreachable)
    gotoFail.clear();
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    const r2 = await h.logistics.scan(never);
    expect(r2.read.map(chestKey).sort()).toEqual(['3,0,0', '5,0,0', '7,0,0']);
    expect(r2.unreachable).toEqual([]);
  });

  it('a mark keeps the cell its probe or walk started from: home for a probe from home, the feet for a failed walk', async () => {
    const h = fakeHome({
      containers: { '5,0,0': { kind: 'chest' }, '9,0,0': { kind: 'chest' } },
      inv: [],
      gotoFail: new Set(['5,0,0']), // a probe reaches it, the walk does not
      probe: async (g, from) => {
        const p = (g as { p: Vec3 }).p;
        return p.x === 9 ? NONE : found(Math.ceil(Math.abs(p.x - from.x)), p); // 9 0 0: no path from anywhere
      },
    });
    h.setPos({ x: 2.5, y: 0, z: 0.5 }); // at home, off home's block: a failed probe is probed again from home
    const r = await h.logistics.scan(never);
    expect(r.unreachable!.map((u) => `${chestKey(u.p)} ${u.reason}`).sort()).toEqual(['5,0,0 goto: unreachable', '9,0,0 no path']);
    expect(h.memory.get({ x: 9, y: 0, z: 0 })).toMatchObject({ unreachable: 'no path', unreachableFrom: { x: 0, y: 0, z: 0 } });
    expect(h.memory.get({ x: 5, y: 0, z: 0 })).toMatchObject({ unreachable: 'goto: unreachable', unreachableFrom: { x: 2, y: 0, z: 0 } });
    // a read takes the mark and its cell away
    expect(reachableAgain(h.memory.get({ x: 5, y: 0, z: 0 })!)).not.toHaveProperty('unreachableFrom');
  });

  it('the cell goes into the chests file and comes back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf56-home-'));
    try {
      const a = new ChestMemory({ dir });
      a.set(rec(3, { oak_log: 128 }, { unreachable: 'goto: unreachable', unreachableAt: 5000, unreachableFrom: { x: -5, y: -2, z: 0 } }));
      a.set(rec(5, { glass: 128 }, { unreachable: 'no path', unreachableAt: 6000 })); // (a mark made before: no cell)
      await a.flush();
      const b = new ChestMemory({ dir });
      expect(b.get({ x: 3, y: 0, z: 0 })).toMatchObject({ unreachable: 'goto: unreachable', unreachableAt: 5000, unreachableFrom: { x: -5, y: -2, z: 0 }, contents: { oak_log: 128 } });
      expect(b.get({ x: 5, y: 0, z: 0 })).toMatchObject({ unreachable: 'no path', unreachableAt: 6000 });
      expect(b.get({ x: 5, y: 0, z: 0 })).not.toHaveProperty('unreachableFrom');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('markedAway: a mark with its cell more than MARK_MOVED (8) off in any axis, by the cells the feet are in', () => {
    const m = rec(3, {}, { unreachable: 'goto: unreachable', unreachableAt: 1, unreachableFrom: { x: 0, y: 0, z: 0 } });
    expect(MARK_MOVED).toBe(8);
    expect(markedAway(m, { x: 0.5, y: 0, z: 0.5 })).toBe(false);
    expect(markedAway(m, { x: 8.9, y: 0, z: 0.5 })).toBe(false); // (cell 8)
    expect(markedAway(m, { x: 9.1, y: 0, z: 0.5 })).toBe(true); // (cell 9)
    expect(markedAway(m, { x: -8.5, y: 0, z: 0.5 })).toBe(true); // (cell -9)
    expect(markedAway(m, { x: 0.5, y: 9, z: 0.5 })).toBe(true); // (up 9: another floor)
    expect(markedAway(m, { x: 0.5, y: 0, z: -9.5 })).toBe(true);
    expect(markedAway(m, undefined)).toBe(false);
    // a mark with no cell (made before) and no mark at all: nothing to say
    expect(markedAway(rec(3, {}, { unreachable: 'no path', unreachableAt: 1 }), { x: 50, y: 0, z: 0 })).toBe(false);
    expect(markedAway(rec(3, {}, { unreachableFrom: { x: 0, y: 0, z: 0 } }), { x: 50, y: 0, z: 0 })).toBe(false);
  });

  it('within its hour a mark made 20 blocks off is probed and read again from home; one with no cell keeps its hour (before: all three skipped; Track RF58: a walk\'s mark made near from another cell is probed again as well)', async () => {
    const now = 1_000_000;
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: [item('oak_log'), item('oak_log')] }, '5,0,0': { kind: 'chest' }, '7,0,0': { kind: 'chest' } },
      inv: [],
      now: () => now,
      probe: async (g, from) => {
        const p = (g as { p: Vec3 }).p;
        return found(Math.ceil(Math.abs(p.x - from.x)), p);
      },
    });
    const at = now - 10 * 60_000; // 10 minutes ago
    h.memory.set(rec(3, {}, { readAt: 0, size: 0, unreachable: 'goto: unreachable', unreachableAt: at, unreachableFrom: { x: -20, y: 0, z: 0 } })); // the build's pit 20 off
    h.memory.set(rec(5, {}, { readAt: 0, size: 0, unreachable: 'goto: unreachable', unreachableAt: at, unreachableFrom: { x: 2, y: 0, z: 0 } }));
    h.memory.set(rec(7, {}, { readAt: 0, size: 0, unreachable: 'no path', unreachableAt: at }));
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    const r = await h.logistics.scan(never);
    // (Track RF58: the walk's mark made 2 off is probed again too, as the group of its cell, and read: a way from here
    // reaches it now; the mark with no cell keeps its hour)
    expect(r.read.map(chestKey).sort()).toEqual(['3,0,0', '5,0,0']);
    expect(r.unreachable!.map((u) => chestKey(u.p)).sort()).toEqual(['7,0,0']);
    const three = h.memory.get({ x: 3, y: 0, z: 0 })!;
    expect(three).toMatchObject({ contents: { oak_log: 128 }, readAt: now });
    expect(three.unreachable).toBeUndefined();
    expect(three).not.toHaveProperty('unreachableFrom');
    expect(h.memory.get({ x: 5, y: 0, z: 0 })!.unreachable).toBeUndefined();
    expect(gotos(h.calls).map((c) => c.slice('goto '.length)).sort()).toEqual(['3,0,0', '5,0,0']);
  });
});

// ---- 4: the wood of a chest and a crafting table -------------------------------------------------------------------

/**
 * The server's whole recipe set (the BDS 1.26.60.6 crafting_data of fixtures/1.26.60/login-idle, its item names from the
 * same login's item registry): Bedrock's chest, crafting table and stick recipes of mangrove, crimson and warped planks
 * (priority 2) beside the planks tag recipes, and the planks of every wood from its logs, wood and stripped kinds.
 */
let full: RecipeIndex | undefined;
const FULL = (): RecipeIndex => {
  if (full) return full;
  const names = new Map(recordedLogin().itemRegistry.itemstates.map((s) => [s.runtime_id, bareName(s.name)] as const));
  const index = new RecipeIndex((id) => names.get(id));
  index.handle(loadFixture('login-idle.jsonl.gz').find((l) => l.name === 'crafting_data')!.params as CraftingDataPacket);
  return (full = index);
};
/** A build's cells still to place (buildNeedOf): its oak planks, and the chest and the table it places. */
const NEEDED = (n: string): number => (n === 'oak_planks' ? 300 : n === 'chest' || n === 'crafting_table' ? 1 : 0);
/** No source near: the raw wood of the per-wood recipes (their logs, stems, wood, hyphae and stripped kinds). */
const FAR = (i: string): boolean => /(^|_)(mangrove|crimson|warped)_(log|wood|stem|hyphae)$/.test(i);
const usesOf = (p: ReturnType<typeof planChain>, step: string): Record<string, number> => Object.fromEntries(p.uses?.get(step) ?? []);

describe('Track RF56 (4): the wood of a chest and a crafting table is the wood at hand', () => {
  it('1 chest, the build needing its oak planks: spare spruce logs make the planks, no oak plank is eaten (before: crimson planks, a stem missing); with no options the carried planks as before', () => {
    // (the recipe set has the per-wood recipes the Realm round chose: chest and table of mangrove, crimson and warped
    // planks at priority 2, mangrove planks from 4 kinds of wood)
    const ids = (item: string) => FULL().byOutput(item).map((r) => `${r.id} ${r.priority}`);
    expect(ids('chest')).toEqual(['minecraft:Chest_recipeId 0', 'minecraft:chest_from_crimson_planks 2', 'minecraft:chest_from_mangrove_planks 2', 'minecraft:chest_from_warped_planks 2']);
    expect(ids('crafting_table')).toHaveLength(5);
    expect(FULL().byOutput('mangrove_planks').map((r) => r.input.find((i) => i)?.name)).toEqual(['mangrove_log', 'stripped_mangrove_log', 'stripped_mangrove_wood', 'mangrove_wood']);
    const slots = [st('oak_planks', 8), st('spruce_log', 2)];
    const p = planChain(FULL(), [{ item: 'chest', n: 1 }], slots, { tableNear: true, needed: NEEDED });
    expect(p.missing).toEqual([]);
    expect(p.steps).toEqual([
      { item: 'spruce_planks', n: 8, table: false },
      { item: 'chest', n: 1, table: true },
    ]);
    expect(usesOf(p, 'chest')).toEqual({ spruce_planks: 8 });
    expect(p.left?.get('oak_planks')).toBe(8);
    // (no `needed`: the first carried planks with nothing missing, as before)
    const plain = planChain(FULL(), [{ item: 'chest', n: 1 }], slots, { tableNear: true });
    expect(plain.missing).toEqual([]);
    expect(usesOf(plain, 'chest')).toEqual({ oak_planks: 8 });
    expect(plain.left?.get('spruce_log')).toBe(2);
  });

  it("1 chest from the build's own oak planks alone: with the per-wood raw far, the planks tag recipe of the oak planks, nothing missing (before, and without `far`: a per-wood recipe, its wood missing)", () => {
    const slots = [st('oak_planks', 8)];
    const p = planChain(FULL(), [{ item: 'chest', n: 1 }], slots, { tableNear: true, needed: NEEDED, far: FAR });
    expect(p.missing).toEqual([]);
    expect(p.steps).toEqual([{ item: 'chest', n: 1, table: true }]);
    expect(usesOf(p, 'chest')).toEqual({ oak_planks: 8 });
    // (what `far` changes: without it the recipe that eats none of the build's planks wins, its raw wood to get)
    const q = planChain(FULL(), [{ item: 'chest', n: 1 }], slots, { tableNear: true, needed: NEEDED });
    expect(q.missing.map((m) => m.item).join(' ')).toMatch(/crimson|mangrove|warped/);
  });

  it('Realm 2026-12-20: a build of oak planks with its chest and table, 44 oak planks spare, oak, spruce and cherry logs at home: no get, no gather (before: `get mangrove_log`, 139 s of gather)', () => {
    const b = billOf({
      need: new Map([
        ['oak_planks', 20],
        ['chest', 1],
        ['crafting_table', 1],
      ]),
      loose: new Map([['oak_planks', 64]]),
      boxed: new Map(),
      home: new Map([
        ['oak_log', 128],
        ['spruce_log', 64],
        ['cherry_log', 44],
      ]),
      recipes: FULL(),
      chain: { needed: NEEDED },
      furnaceNear: true,
    });
    expect(b.get).toEqual([]);
    expect(b.cannot).toEqual([]);
    expect(billSteps(b).join('; ')).not.toMatch(/!get|mangrove|crimson|warped/);
    const made = b.crafts.map((c) => c.item);
    expect(made).toEqual(expect.arrayContaining(['chest', 'crafting_table']));
    expect(made.filter((m) => m.endsWith('_planks')).every((m) => ['oak_planks', 'spruce_planks', 'cherry_planks'].includes(m))).toBe(true);
    expect(made.join(' ')).not.toMatch(/mangrove|crimson|warped/);
  });

  describe("the craft step's chain (bill.ts craftChain)", () => {
    const tableBill = (): Bill => ({
      items: [{ item: 'crafting_table', need: 1, loose: 0, boxed: 0, home: 0, make: 1, short: 0, how: 'craft', from: '4 oak_planks' }],
      bring: [],
      unbox: [],
      crafts: [{ item: 'crafting_table', n: 1, table: false }],
      smelts: [],
      furnace: false,
      fuel: [],
      get: [],
      cannot: [],
      ok: false,
    });
    const nowWith = (slots: ItemStack[]): FetchNow => ({ slots, recipes: FULL(), boxed: new Map(), boxRoom: 0, never: THROWAWAY_BLOCKS, round: true, chain: { needed: NEEDED } });

    it("a table of the build's own carried oak planks when the chain that spares them lacks more: crafted (before: `nothing to do from what I carry (cannot craft 1 crafting_table yet)`)", () => {
      const now = nowWith([st('oak_planks', 40)]);
      // (the chain that spares the build's planks wants crimson planks: a stem no box holds)
      expect(planChain(FULL(), [{ item: 'crafting_table', n: 1 }], now.slots, now.chain).missing.length).toBeGreaterThan(0);
      expect(craftWhy(now, 'crafting_table', 1)).toBeUndefined();
      expect(canCraftNow(now, 'crafting_table', 1)).toBe(true);
      expect(nextFetchStep(tableBill(), now)).toEqual({ kind: 'run', command: 'craft crafting_table 1' });
    });

    it('nothing to make it of: the stuck line says what the first waiting craft lacks', () => {
      const s = nextFetchStep(tableBill(), nowWith([]));
      expect(s).toEqual({ kind: 'stuck', why: 'nothing to do from what I carry (cannot craft 1 crafting_table yet: 1 crafting_table needs 1 more oak_log)' });
    });
  });
});

// ---- 5: the ender chest is kit ------------------------------------------------------------------------------------

describe("Track RF56 (5): a build's park keeps the bot's ender chest", () => {
  const KIT = [st('netherite_pickaxe', 1), st('netherite_axe', 1), st('elytra', 1), st('cooked_beef', 32), st('firework_rocket'), st('totem_of_undying', 1)];

  it('kitItem: the ender chest (a stack of 64) and whatever the unload keeps; build blocks and loot are not', () => {
    expect(maxStackOf('ender_chest')).toBe(64);
    expect(kitItem('ender_chest')).toBe(true);
    expect(kitItem('totem_of_undying')).toBe(true);
    expect(kitItem('firework_rocket')).toBe(true);
    expect(kitItem('gunpowder')).toBe(false);
    expect(kitItem('stone')).toBe(false);
    expect(kitItem('chest')).toBe(false);
  });

  it('Realm 2026-12-20: a round that parks its dead weight parks the gunpowder and leaves the ender chest carried (before: both into a home chest)', () => {
    const recipes = new RecipeIndex(() => undefined);
    const b = billOf({ need: new Map([['stone', 64]]), loose: new Map(), boxed: new Map(), home: new Map([['stone', 64]]), recipes });
    expect(b.bring).toEqual([{ item: 'stone', n: 64 }]);
    const slots = [...KIT, st('ender_chest', 1), st('gunpowder', 24)];
    const now: FetchNow = { slots, recipes, park: true, never: THROWAWAY_BLOCKS, kit: kitItem };
    expect(parkKinds(b, now)).toEqual(['gunpowder']);
    expect(nextFetchStep(b, { ...now, round: true })).toEqual({ kind: 'park', items: ['gunpowder'] });
  });
});

// ---- 7: the park's words ------------------------------------------------------------------------------------------

describe('Track RF56 (7): a park that gets to no chest says so', () => {
  const ROW = { '3,0,0': { kind: 'chest' }, '6,0,0': { kind: 'chest' }, '9,0,0': { kind: 'chest' } };
  const read = async (h: ReturnType<typeof fakeHome>, fail: Set<string>, keys: string[]): Promise<void> => {
    await h.logistics.scan(never); // (the chests read with room)
    for (const k of keys) fail.add(k);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
  };

  it('every chest with room tried, each walk failed (the bot moving): no chest with room I could get to (before: `no chest at home has a free slot`)', async () => {
    const fail = new Set<string>();
    const h = fakeHome({ containers: ROW, inv: [item('tuff', 16), item('quartz', 16), item('copper_ore', 9)], gotoFail: fail });
    await read(h, fail, Object.keys(ROW));
    expect(h.logistics.parkRoom()).toBe(81);
    h.calls.length = 0;
    h.fail.onGoto = () => {
      const p = h.position();
      h.setPos({ x: p.x + 2, y: p.y, z: p.z }); // (each failed walk ends 2 blocks on)
    };
    const r = await h.logistics.park(never, [0, 1, 2]);
    expect(gotos(h.calls)).toHaveLength(3);
    expect(r).toMatchObject({ moved: [], chests: 0, left: 3, reason: 'no chest at home with room I could get to (3 chests I could not reach: goto: unreachable)' });
  });

  it('one chest opened, the other not got to: no other chest with room I could get to', async () => {
    // Track B9's home: the tuff to the stone chest 3 0 0, the rest to the empty chest -5 0 0, which no walk gets to now
    const fail = new Set<string>();
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: Array.from({ length: 25 }, () => item('stone')) }, '-5,0,0': { kind: 'chest' }, '0,0,4': { kind: 'white_shulker_box' } },
      inv: [item('iron_pickaxe', 1), item('tuff', 16), item('quartz', 16), item('red_shulker_box', 1), item('copper_ore', 9)],
      gotoFail: fail,
    });
    await read(h, fail, ['-5,0,0']);
    const r = await h.logistics.park(never, [1, 2, 3, 4]);
    expect(r.moved.map((m) => `${m.count} ${m.name} -> ${m.to}`)).toEqual(['16 tuff -> chest 3 0 0']);
    expect(r).toMatchObject({ chests: 1, left: 3, reason: 'no other chest at home with room I could get to (1 chest I could not reach: goto: unreachable)' });
  });

  it('Realm 2026-12-20: shut in, two walks in a row that never left the spot stop the park (before: a walk to every chest, 17 searches in 6.6 s)', async () => {
    const fail = new Set<string>();
    const h = fakeHome({ containers: ROW, inv: [item('tuff', 16), item('quartz', 16), item('copper_ore', 9)], gotoFail: fail });
    await read(h, fail, Object.keys(ROW));
    h.calls.length = 0;
    const r = await h.logistics.park(never, [0, 1, 2]);
    expect(gotos(h.calls)).toHaveLength(2);
    expect(r).toMatchObject({ moved: [], chests: 0, left: 3, reason: 'no walk from 0 0 0 where I stand to a chest at home (goto: unreachable)' });
  });
});
