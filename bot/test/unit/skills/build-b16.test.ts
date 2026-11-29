/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track B16 (decision 0145, docs/build.md, docs/home.md): what a build keeps through the home chores and a drop.
//   - the scan probes a container past the walk limit from where the bot stands again from home (a row of chests)
//   - a drop ends the scan: nothing it probed or visited across it is unreachable or failed
//   - while a build exists the unload keeps its carried boxes (stow room, its items) and its loose-only items
import { describe, expect, it } from 'vitest';
import { chestKey } from '../../../src/world/cache/chests.ts';
import { buildCarried, planUnload, unloadableStacks, type PlanChest, type UnloadSlot } from '../../../src/skills/home/unloader.ts';
import type { PathResult } from '../../../src/skills/nav/astar.ts';

import { fakeHome } from './home-fakes.ts';
import { kitItem, kitSpare, KIT_FOOD_KEEP } from '../../../src/chat/commands-build.ts';
import { billOf, nextFetchStep, parkKinds, type FetchNow } from '../../../src/skills/build/bill.ts';
import { RecipeIndex } from '../../../src/skills/craft/recipes.ts';
import { THROWAWAY_BLOCKS } from '../../../src/skills/survival/keeper.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';

const never = () => false;
/** A straight path of `blocks` blocks ending at `at`. */
const found = (blocks: number, at: Vec3): PathResult => ({ status: 'found', path: Array.from({ length: blocks + 1 }, (_, i) => ({ x: at.x - (blocks - i), y: at.y, z: at.z, feet: at.y, move: 'walk' as const, cost: 1 })), cost: blocks, expanded: blocks, ms: 1, unknown: false, limited: false });

describe('Track B16: the scan from where the bot stands', () => {
  // a row of chests along +x from home (0 0 0); the path to each is its distance from the probe's start
  const row = { '3,0,0': { kind: 'chest' }, '28,0,0': { kind: 'chest' }, '40,0,0': { kind: 'chest' } };
  const probe = async (g: unknown, from: Vec3): Promise<PathResult> => {
    const p = (g as { p: Vec3 }).p;
    return found(Math.ceil(Math.abs(p.x - from.x)), p);
  };

  it('a chest past the walk limit from the bot 7 blocks off home is probed again from home: read; one no path from home reaches stays unreachable', async () => {
    const froms: string[] = [];
    const h = fakeHome({
      containers: row,
      inv: [],
      probe: async (g, from) => {
        froms.push(`${chestKey((g as { p: Vec3 }).p)} from ${Math.floor(from.x)}`);
        return probe(g, from);
      },
    });
    h.settings.set('homeChestWalk', '32');
    h.settings.set('homeChestRadius', '48');
    h.setPos({ x: -6.5, y: 0, z: 0.5 }); // beside home (within AT_HOME), away from the row
    const r = await h.logistics.scan(never);
    // 28 is 35 path blocks from the bot, 28 from home; 40 is over 32 from both
    expect(froms.slice(0, 5)).toEqual(['3,0,0 from -7', '28,0,0 from -7', '28,0,0 from 0', '40,0,0 from -7', '40,0,0 from 0']); // (then the visit order's)
    expect(r.read.map((x) => chestKey(x)).sort()).toEqual(['28,0,0', '3,0,0']);
    expect(r.unreachable!.map((u) => `${chestKey(u.p)} ${u.reason}`)).toEqual(['40,0,0 path 40 blocks']);
    expect(h.memory.get({ x: 28, y: 0, z: 0 })?.unreachable).toBeUndefined();
  });

  it('a drop during a probe or a visit ends the scan; the chest it was on is neither unreachable nor failed', async () => {
    let closes = 0;
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest' }, '5,0,0': { kind: 'chest' } },
      inv: [],
      gotoFail: new Set(['3,0,0']),
      session: () => closes,
      probe: async (g, from) => {
        if (chestKey((g as { p: Vec3 }).p) === '5,0,0') closes++; // the drop, while 5 0 0 is probed
        return probe(g, from);
      },
    });
    h.settings.set('homeChestWalk', '32');
    const r = await h.logistics.scan(never);
    expect(r).toMatchObject({ ok: false, reason: 'connection lost', failed: [] });
    expect(h.memory.get({ x: 5, y: 0, z: 0 })?.unreachable).toBeUndefined();
    // the visit: the walk to 3 0 0 fails because of the drop (closes changed meanwhile)
    const h2 = fakeHome({ containers: { '3,0,0': { kind: 'chest' } }, inv: [], gotoFail: new Set(['3,0,0']), session: () => (h2calls().some((c) => c === 'goto 3,0,0') ? 1 : 0) });
    const h2calls = () => h2.calls;
    const r2 = await h2.logistics.scan(never);
    expect(r2).toMatchObject({ ok: false, reason: 'connection lost', failed: [] });
    expect(h2.memory.get({ x: 3, y: 0, z: 0 })?.unreachable).toBeUndefined();
    // without a drop the same failed walk marks it unreachable, as before
    const h3 = fakeHome({ containers: { '3,0,0': { kind: 'chest' } }, inv: [], gotoFail: new Set(['3,0,0']), session: () => 0 });
    await h3.logistics.scan(never);
    expect(h3.memory.get({ x: 3, y: 0, z: 0 })?.unreachable).toMatch(/^goto:/);
  });
});

describe('Track B16: a round for the Realm kit (fault 4)', () => {
  const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
  // the kit of the Realm stop: 5 food kinds, tools, an iron sword, rockets, gunpowder
  const KIT = [st('potato', 7), st('dirt', 16), st('netherite_axe', 1), st('netherite_pickaxe', 1), st('netherite_shovel', 1), st('carrot', 32), st('elytra', 1), st('beef', 1), st('firework_rocket'), st('firework_rocket'), st('iron_sword', 1), st('porkchop', 2), st('chicken', 3)];

  it('kitSpare: the food kinds but the one with the most nutrition (tools and weapons stay the kit)', () => {
    expect([...kitSpare(KIT)].sort()).toEqual(['beef', 'chicken', 'porkchop', 'potato']);
    // the best food under KIT_FOOD_KEEP: every kind kept
    expect(kitSpare([st('carrot', 10), st('potato', 7)]).size).toBe(0);
    expect(32 * 3).toBeGreaterThanOrEqual(KIT_FOOD_KEEP);
    // a round's park moves them (parkKinds): kit kinds are no dead weight unless spare
    const b = billOf({ need: new Map([['stone', 64]]), loose: new Map(), boxed: new Map(), home: new Map([['stone', 64]]), recipes: new RecipeIndex(() => undefined) });
    const now: FetchNow = { slots: [...KIT, st('gunpowder', 24)], park: true, never: THROWAWAY_BLOCKS, kit: kitItem, kitSpare: kitSpare(KIT) };
    expect(parkKinds(b, now).sort()).toEqual(['beef', 'chicken', 'gunpowder', 'porkchop', 'potato']);
    expect(parkKinds(b, { ...now, kitSpare: undefined })).toEqual(['gunpowder']);
  });

  it('a throwaway kind the build places, past the reserve: a stow takes all but the reserve (before: never stowed, 6 slots of dirt)', () => {
    const recipes = new RecipeIndex(() => undefined);
    const need = new Map(Object.entries({ stone: 640, dirt: 400, glass: 640 }));
    const b = billOf({ need, loose: new Map([['dirt', 400]]), boxed: new Map([['stone', 640]]), home: new Map([['glass', 640]]), recipes });
    const slots = [...KIT, ...Array.from({ length: 6 }, () => st('dirt')), st('dirt', 16), ...Array.from({ length: 10 }, () => st('cobbled_deepslate'))];
    const now: FetchNow = { slots, recipes, boxed: new Map([['stone', 640]]), boxRoom: 100, never: THROWAWAY_BLOCKS, neverKeep: 16, homeLoose: new Map([['glass', 640]]), round: true };
    const s = nextFetchStep(b, now);
    expect(s).toEqual({ kind: 'stow', keep: { dirt: 16 } });
    // without neverKeep (a fetch that knows no reserve): as before, no stow of dirt
    expect(nextFetchStep(b, { ...now, neverKeep: undefined }).kind).not.toBe('stow');
  });
});

describe('Track B16: the unload while a build exists', () => {
  const chest = (key: string): PlanChest => ({ key, pos: { x: 3, y: 0, z: 0 }, kind: 'chest', label: undefined, free: 27, contents: {}, room: {}, boxes: { empty: 0, full: 0 } });
  const box = (slot: number, holds?: Record<string, number>): UnloadSlot => ({ slot, name: 'white_shulker_box', count: 1, boxUsed: holds ? Object.keys(holds).length : 0, ...(holds ? { boxItems: holds } : {}) });
  // the Realm's stop: 8 white boxes (5 hold the build's stone, 1 sand, 2 empty), 3 banner stacks, 2 buckets, the kit
  const slots: UnloadSlot[] = [
    box(0, { stone: 1728 }),
    box(1, { stone: 1728 }),
    box(2, { stone: 1728 }),
    box(3, { stone: 1728, smooth_quartz: 64 }),
    box(4, { stone: 64 }),
    box(5, { sand: 64 }),
    box(6),
    box(7),
    { slot: 8, name: 'banner', count: 6 },
    { slot: 9, name: 'banner', count: 3 },
    { slot: 10, name: 'banner', count: 2 },
    { slot: 11, name: 'bucket', count: 2 },
    { slot: 12, name: 'gunpowder', count: 24 },
    { slot: 13, name: 'stone', count: 64 },
  ];
  const build = { items: new Set(['stone', 'smooth_quartz', 'banner']), loose: new Set(['banner', 'bucket', 'water_bucket']) };

  it('its carried boxes (stow room, its items) and its loose-only items stay; the rest goes as before', () => {
    const p = planUnload(slots, [chest('a'), chest('b')], { build, milkKeep: 0 });
    const kept = (why: string) => p.kept.filter((k) => k.why === why).reduce((a, k) => a + k.count, 0);
    expect(kept('build_box')).toBe(7);
    expect(p.kept.filter((k) => k.why === 'build_loose').map((k) => `${k.count} ${k.name}`).sort()).toEqual(['11 banner', '2 bucket']);
    const moved = p.moves.map((m) => m.name).sort();
    expect(moved).toEqual(['gunpowder', 'stone', 'white_shulker_box']); // the sand box, the loose stone (a chest has it)
    expect(p.moves.find((m) => m.name === 'white_shulker_box')?.slot).toBe(5);
    // the chore's trigger: only the sand box counts as a full box to put away
    expect(unloadableStacks(slots, { build }).fullBoxes).toBe(1);
    expect(unloadableStacks(slots, {}).fullBoxes).toBe(6);
  });

  it('without a build: as before (every full box and the banners are stored, one empty box kept for the stash step)', () => {
    const p = planUnload(slots, [chest('a'), chest('b')], { milkKeep: 0 });
    expect(p.kept.filter((k) => k.why === 'build_box' || k.why === 'build_loose')).toEqual([]);
    expect(p.moves.filter((m) => m.name === 'white_shulker_box')).toHaveLength(7);
    expect(p.moves.some((m) => m.name === 'banner')).toBe(true);
  });

  it('a build box: unnamed, known, not the fireworks box, empty or holding a build item', () => {
    expect(buildCarried(box(0), build)).toBe(true);
    expect(buildCarried(box(0, { stone: 64 }), build)).toBe(true);
    expect(buildCarried(box(0, { sand: 64 }), build)).toBe(false);
    expect(buildCarried({ ...box(0), named: true }, build)).toBe(false);
    expect(buildCarried({ ...box(0, { firework_rocket: 586 }), name: 'red_shulker_box', flightKit: true }, build)).toBe(false);
    expect(buildCarried({ ...box(0), unknown: true }, build)).toBe(false);
    expect(buildCarried(box(0), undefined)).toBe(false);
  });
});
