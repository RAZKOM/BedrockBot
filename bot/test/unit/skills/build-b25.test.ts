// Track B25 (decision 0167 addendum, docs/build.md "The round at the site", "The loop guard", "The tools a build carries",
// "The trip back", "A refused item stack request"): a fetch round never runs empty. On the Realm a map art ran 45 rounds
// `done in 0 commands; 2 free slots after it` in 2.5 h while home held the kinds it was out of; its rounds asked 2, 4, 5
// and 7 stone pickaxes; every trip back landed by home.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BuildController, kitItem, LAND_MARGIN, landOff, LOOP_ROUNDS } from '../../../src/chat/commands-build.ts';
import { billOf, nextFetchStep, noRoomFor, type FetchNow } from '../../../src/skills/build/bill.ts';
import { planBuild } from '../../../src/skills/build/plan.ts';
import { wornTools } from '../../../src/skills/build/room.ts';
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import { parseSpec } from '../../../src/skills/build/spec.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { BotSkills } from '../../../src/skills/index.ts';
import { THROWAWAY_BLOCKS } from '../../../src/skills/survival/keeper.ts';
import { maxDurability } from '../../../src/skills/survival/tools.ts';
import { Containers } from '../../../src/world/containers.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { ItemV4 } from '../../../src/world/packets.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';
import { fakeWorld, harness } from './fakes.ts';
import { flatGen } from './genworld.ts';

const F = FLOOR_Y + 1;
const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const recipes = new RecipeIndex((id) => fx.items[String(id)]);
recipes.handle(fx);
const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
// (the kit: tools the bill never parks or counts, as the Realm's 5 pickaxes and 10 stacks of rockets)
const kit = (n: string): boolean => kitItem(n) || n.startsWith('netherite_sword_');
const fill = (n: number): ItemStack[] => Array.from({ length: n }, (_, i) => st(`netherite_sword_${i}`, 1));

describe('Track B25: a round at the site with 1 or 2 free slots and a kind home holds', () => {
  // the Realm's shape: out of gray_terracotta 150 blocks from home, light_blue_terracotta and dirt carried, sandstone in
  // full boxes (boxRoom 0), the rest of the 36 slots the kit
  const step = (free: number, boxed: boolean, park = true) => {
    const slots = [st('light_blue_terracotta', 20), st('dirt', 36), ...fill(34 - free)];
    const home = new Map([
      ['gray_terracotta', 1463],
      ['light_blue_terracotta', 203],
    ]);
    const need = new Map<string, number>([
      ['gray_terracotta', 55],
      ['light_blue_terracotta', 20],
      ...(boxed ? [['sandstone', 64] as [string, number]] : []),
    ]);
    const inBoxes = new Map(boxed ? [['sandstone', 213]] : []);
    const b = billOf({ need, loose: new Map([['light_blue_terracotta', 20]]), boxed: inBoxes, home, recipes });
    const now: FetchNow = { slots, recipes, boxed: inBoxes, boxRoom: 0, never: THROWAWAY_BLOCKS, kit, homeLoose: home, round: true, asked: ['gray_terracotta'], park, buildItem: (n) => n.endsWith('terracotta') || n === 'sandstone' };
    return nextFetchStep(b, now);
  };

  it('2 or 3 free slots, a kind in the boxes: the round takes the asked kind from home (before: `done`, 0 commands)', () => {
    for (const free of [2, 3]) {
      for (const boxed of [false, true]) {
        const s = step(free, boxed);
        expect(s.kind).toBe('home');
        if (s.kind === 'home') {
          expect(Object.keys(s.want)).toEqual(['gray_terracotta']);
          expect(s.keep ?? 1).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('1 free slot and nothing to park: a stop for room that names the kind and what home holds (before: `done`)', () => {
    for (const boxed of [false, true]) {
      const s = step(1, boxed);
      expect(s).toEqual({ kind: 'stuck', why: noRoomFor(1, 'gray_terracotta', 1463) });
      if (s.kind === 'stuck') expect(s.why).toMatch(/^my inventory is full \(1 free slot\): no slot for the gray_terracotta the build is out of \(the home chests hold 1463\)$/);
    }
  });

  it('1 free slot with a loose kind the round does not use: it is parked first', () => {
    const slots = [st('light_blue_terracotta', 20), st('dirt', 36), st('tuff', 64), ...fill(32)];
    const home = new Map([['gray_terracotta', 1463]]);
    const need = new Map([['gray_terracotta', 55]]);
    const b = billOf({ need, loose: new Map(), boxed: new Map(), home, recipes });
    const now: FetchNow = { slots, recipes, boxed: new Map(), boxRoom: 0, never: THROWAWAY_BLOCKS, kit, homeLoose: home, round: true, asked: ['gray_terracotta'], park: true, buildItem: (n) => n.endsWith('terracotta') };
    const s = nextFetchStep(b, now);
    expect(s.kind).toBe('park');
    if (s.kind === 'park') expect(s.items).toContain('tuff');
  });
});

describe('Track B25: worn tools with no use left', () => {
  const pick = (damage: number, mending = false) => ({ name: 'stone_pickaxe', count: 1, damage, ...(mending ? { enchants: [{ id: 26 }] } : {}) });
  const max = maxDurability('stone_pickaxe')!;
  // the survival kit's rule: worn at 10 uses left or fewer
  const worn = (s: { name: string; damage?: number | undefined }) => (maxDurability(s.name) ?? 0) - (s.damage ?? 0) <= 10;

  it('the worn ones without Mending, never a fresh one, a Mending one, armour, the elytra or a bucket', () => {
    const slots = [pick(0), pick(max), pick(max - 10), pick(max - 11), pick(max, true), { name: 'iron_chestplate', count: 1, damage: 239 }, { name: 'elytra', count: 1, damage: 431 }, { name: 'bucket', count: 1 }, null];
    expect(wornTools(slots, worn)).toEqual([1, 2]);
    expect(wornTools(slots, worn, new Set([1]))).toEqual([2]);
    expect(wornTools(slots, () => false)).toEqual([]);
  });
});

describe('Track B25: the trip back lands by the next stand', () => {
  // a map art 128 x 128 whose home lies a few blocks off its west edge
  const box = { min: { x: 0, y: F, z: 0 }, max: { x: 127, y: F + 20, z: 127 } };
  const home = { x: -6, y: F, z: 64 };

  it('a stand at the far side: the ring by the stand, not the ring by home (before: 124 blocks from the stand)', () => {
    const land = landOff(box, { x: 120, y: F, z: 60 }, home)!;
    expect(land).toEqual({ x: 127 + LAND_MARGIN, y: F, z: 60 });
    expect(Math.hypot(land.x - 120, land.z - 60)).toBeLessThanOrEqual(LAND_MARGIN + 8);
  });

  it('a stand near home’s side: the side home is on, as before', () => {
    expect(landOff(box, { x: 5, y: F, z: 60 }, home)).toEqual({ x: -LAND_MARGIN, y: F, z: 64 });
  });

  // the Realm: walks aimed at a raised stand on the art (20 to 25 over the ground) ended unreachable; the trip's goal is
  // the ground off the build, never the stand's height
  it('a raised stand on the art: the landing is on the ground off the build, at the ground’s height', () => {
    const w = new FlatWorld();
    const art = { min: { x: 0, y: F, z: 0 }, max: { x: 127, y: F + 25, z: 127 } };
    const land = landOff(art, { x: 120, y: F + 20, z: 60 }, home, w)!;
    expect(land).toEqual({ x: 127 + LAND_MARGIN, y: F, z: 60 });
    // a tree's crown over that cell (leaves 4 and 5 up, nothing under them): still the ground under it (before: the
    // crown's top, 6 up)
    for (const dy of [4, 5]) w.set({ x: 127 + LAND_MARGIN, y: F + dy, z: 60 }, 'oak_leaves');
    expect(landOff(art, { x: 120, y: F + 20, z: 60 }, home, w)).toEqual({ x: 127 + LAND_MARGIN, y: F, z: 60 });
  });
});

describe('Track B25: the scaffold tool ask ends once a usable tool is carried', () => {
  it('the round brought a pickaxe the wear rule lets dig: no more asked (before: the ask stayed, 1 more a round)', async () => {
    const r0 = parseSpec(['pillar', '0', String(F), '6', '9', 'stone'], { feet: { x: 0, y: F, z: 0 } });
    if (!r0.ok) throw new Error(r0.error);
    const p = planBuild(new FlatWorld(), r0.spec, { start: { x: 0, y: F, z: 0 }, maxColumn: 8 });
    const bot = new FakeBot(new FlatWorld(), new FakeInventory({ stone: 9, cobblestone: 16 }), { x: 0.5, y: F, z: 0.5 });
    let usable = false;
    const kept = (b: string) => (b === 'cobblestone' ? { slot: 2, name: 'netherite_pickaxe', left: 198, limit: 10 } : undefined);
    const r = new BuildRunner(p, { ...bot.deps(), harvests: (b) => usable || b !== 'cobblestone', keptTool: kept, fetchMore: () => true });
    expect(await r.run()).toEqual({ state: 'restock', items: ['stone_pickaxe'] });
    expect(r.remainingNeed().tool).toEqual({ item: 'stone_pickaxe', n: 1 });
    // the round brought one, fresh
    bot.inv.add('stone_pickaxe', 1);
    usable = true;
    expect(r.remainingNeed().tool).toBeUndefined();
  });
});

describe('Track B25: a refused item stack request asks the server for the whole inventory', () => {
  const toItem = (i: ItemV4): ItemStack | null => (i.network_id === 0 ? null : { name: i.network_id === 1 ? 'stone_pickaxe' : 'cobblestone', networkId: i.network_id, count: i.count, metadata: 0, ...(i.stack_id !== undefined ? { stackId: i.stack_id } : {}) });
  const wire = (id: number, count: number, stackId: number): ItemV4 => ({ network_id: id, count, metadata: 0, has_stack_id: stackId > 0, stack_id: stackId, block_runtime_id: 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }) as ItemV4;
  const AIR = wire(0, 0, 0);

  it('the move is rolled back and a resync is asked (before: only a warning, the model left as it was)', async () => {
    const fns = new Map<string, ((p: Record<string, unknown>) => void)[]>();
    const src = {
      on: (n: string, fn: (p: Record<string, unknown>) => void) => {
        fns.set(n, [...(fns.get(n) ?? []), fn]);
        return () => undefined;
      },
      queue: () => undefined,
      receive: (n: string, p: object) => (fns.get(n) ?? []).forEach((fn) => fn(p as Record<string, unknown>)),
    };
    const inv = new Inventory(toItem, () => 1n);
    const asked: string[] = [];
    inv.resyncer = (why) => asked.push(why);
    const ctr = new Containers(src, inv);
    const input = Array.from({ length: 36 }, (_, i) => (i === 9 ? wire(1, 1, 50) : i === 4 ? wire(2, 64, 51) : AIR));
    const content = { window_id: 'inventory', input };
    inv.handleInventoryContent(content);
    src.receive('inventory_content', content);
    const p = ctr.move({ window: 0, slot: 9 }, { window: 0, slot: 4 }, 1);
    src.receive('item_stack_response', { responses: [{ status: 'error', request_id: -1 }] });
    expect((await p).ok).toBe(false);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/the server refused item stack request -1/);
    expect(inv.unsure).toBeDefined();
  });
});

describe('Track B25: no walk pillars with a running build’s own blocks', () => {
  it('scaffoldItems leaves out what noPillar names (before: the art’s stone held in the hand was pillared)', () => {
    const h = harness({ x: 0.5, y: -60, z: 0.5 });
    const inv = new Inventory((i: ItemV4) => (i.network_id === 0 ? null : { name: ['', 'iron_pickaxe', 'stone', 'dirt'][i.network_id]!, networkId: i.network_id, count: i.count, metadata: 0 }), () => 1n);
    const w = (id: number, count: number): ItemV4 => ({ network_id: id, count, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } }) as ItemV4;
    inv.handleInventoryContent({ window_id: 'inventory', input: Array.from({ length: 36 }, (_, i) => (i === 0 ? w(1, 1) : i === 1 ? w(2, 64) : i === 2 ? w(3, 64) : w(0, 0))) });
    const skills = new BotSkills({ loop: h.loop, world: { ...fakeWorld(flatGen()), inventory: inv } });
    expect(skills.scaffoldItems()).toEqual(expect.arrayContaining(['stone', 'dirt']));
    skills.noPillar = (n) => n === 'stone';
    expect(skills.scaffoldItems()).not.toContain('stone');
    expect(skills.scaffoldItems()).toContain('dirt');
    skills.dispose();
  });
});

describe('Track B25: the loop guard', () => {
  interface Run { loop?: { count: number; idle: number; items: string[] } }
  const roundLoop = (BuildController.prototype as unknown as { roundLoop: (this: unknown, run: Run, count: number, items: readonly string[]) => string | undefined }).roundLoop;

  it('LOOP_ROUNDS rounds in a row with nothing placed after any of them stop the next one; a placement between resets it', () => {
    const run: Run = {};
    expect(roundLoop.call({}, run, 100, ['gray_terracotta'])).toBeUndefined(); // round 1
    for (let i = 1; i < LOOP_ROUNDS; i++) expect(roundLoop.call({}, run, 100, ['gray_terracotta'])).toBeUndefined();
    const why = roundLoop.call({}, run, 100, ['light_blue_terracotta']);
    expect(why).toBe(`${LOOP_ROUNDS} fetch rounds in a row and nothing placed after any of them (out of gray_terracotta, light_blue_terracotta): stopped instead of going round again; !build resume tries again`);
    // a cell placed between two rounds: counted again from there
    const r2: Run = {};
    for (let i = 0; i < 10; i++) expect(roundLoop.call({}, r2, 100 + (i % 2), ['dirt'])).toBeUndefined();
  });
});
