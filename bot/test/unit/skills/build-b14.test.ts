// Track B14 (ADR 0140, docs/build.md "Every block of a file"): the kinds a structure file's build used to refuse or
// skip. Blocks on a holder whose click uses it (the sneak key), end rods nothing holds, string, vines (on a block and
// under a vine), coral fans, candle cakes, grindstones, plain banners, water from buckets with the cells that fill by
// themselves, and the cells no column of `buildColumnMax` reaches. The rules behind them were measured on a server
// (e2e build-measure-b14); here on fakes.
import { describe, expect, it } from 'vitest';
import { fillAtWorldWater, type BucketDeps } from '../../../src/skills/build/bucket.ts';
import { mapJavaState } from '../../../src/skills/build/formats/java.ts';
import { hung, unheld, withoutUnheld } from '../../../src/skills/build/hang.ts';
import { BuildJob, placeSections, type JobDeps } from '../../../src/skills/build/job.ts';
import { billOf, deadWeight } from '../../../src/skills/build/bill.ts';
import { looseOnlyItems, materialsOf, usable } from '../../../src/skills/build/materials.ts';
import { COLUMN_LAST, planBuild, plainPlacement, type Plan, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { MISSING_KINDS, missingKinds } from '../../../src/skills/build/reply.ts';
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import { canPlaceFar, canPlaceFrom, LAST_REACH, type BlockLike } from '../../../src/skills/build/sim.ts';
import { BANNER_META, itemsUsed, placementOf, resolveBlocks, supportFits, unsupportedBlock, type Placement } from '../../../src/skills/build/states.ts';
import { key, type BuildBlock, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { bucketsFor, comesBack, fillsBySelf, isSource, WATER_BUCKETS_MAX } from '../../../src/skills/build/water.ts';
import type { BlockInfo, Vec3 } from '../../../src/world/types.ts';
import { block, FakeBot, FakeInventory, FlatWorld } from './build-fakes.ts';

const F = -60;
const START: Cell = { x: -3, y: F, z: -3 };
const at = (x: number, y: number, z: number, name: string, states?: Record<string, unknown>): BuildBlock => ({ pos: { x, y, z }, name, ...(states ? { states } : {}) });
const placed = (b: Pick<BuildBlock, 'name' | 'states'>): Placement => {
  const p = placementOf(b);
  if (!('need' in p)) throw new Error(`${b.name}: ${'refuse' in p ? p.refuse : 'a second cell'}`);
  return p;
};
const why = (b: Pick<BuildBlock, 'name' | 'states'>): string => {
  const p = placementOf(b);
  return 'refuse' in p ? p.refuse : '';
};
const file = (places: BuildBlock[], label = 'f'): BuildSpec => ({ kind: 'file', label, places });
const opts = (o: Partial<PlanOptions> = {}): PlanOptions => ({ start: START, scaffold: true, ...o });
const places = (p: Plan): Extract<Step, { op: 'place' }>[] => p.steps.filter((s): s is Extract<Step, { op: 'place' }> => s.op === 'place');

describe('placementOf: the kinds placed since Track B14 (measured)', () => {
  it('water: a source is poured from a bucket the bot keeps; flowing water is no cell of the build; lava stays refused', () => {
    const src = placed({ name: 'water', states: { liquid_depth: 0 } });
    expect(src).toMatchObject({ family: 'water', name: 'water', item: 'bucket', water: true, check: { liquid_depth: 0 }, final: { liquid_depth: 0 } });
    expect(src.need).toMatchObject({ dry: true });
    expect(itemsUsed(src)).toEqual([]);
    expect(plainPlacement(src)).toBe(false);
    // a file that names no depth means a source (a layers file's `water`)
    expect(placed({ name: 'water' }).water).toBe(true);
    for (const b of [{ name: 'water', states: { liquid_depth: 3 } }, { name: 'flowing_water', states: { liquid_depth: 0 } }, { name: 'water', states: { liquid_depth: 8 } }]) {
      expect(placementOf(b)).toMatchObject({ flow: true });
    }
    const r = resolveBlocks([at(0, 0, 0, 'water', { liquid_depth: 0 }), at(1, 0, 0, 'water', { liquid_depth: 2 }), at(2, 0, 0, 'lava')]);
    expect(r.cells.map((c) => c.block.pos.x)).toEqual([0]);
    expect(r.flows).toBe(1);
    expect(r.refused.map((x) => `${x.block.name}: ${x.reason}`)).toEqual(['lava: no liquids']);
    // typed by name it is still refused (a pool is a structure file's)
    expect(unsupportedBlock('water')).toBe('no liquids');
    expect(unsupportedBlock('lava')).toBe('no liquids');
  });

  it('a bubble column is a source the game turns into one: the same bucket, checked by its name', () => {
    const b = placed({ name: 'bubble_column', states: { drag_down: false } });
    expect(b).toMatchObject({ family: 'water', name: 'bubble_column', item: 'bucket', water: true, check: {}, ignored: ['drag_down'] });
  });

  it('string: trip_wire from the string item, on any face, without a box and with nothing to hold it', () => {
    const s = placed({ name: 'trip_wire', states: { attached_bit: 0, powered_bit: 0 } });
    expect(s).toMatchObject({ family: 'string', item: 'string', boxless: true });
    expect(s.need.faces).toHaveLength(6);
    expect(s.need.realSupport).toBeUndefined();
    expect(plainPlacement(s)).toBe(false);
  });

  it('a vine: the side face of the block on the side its bit names; more than one face and none are refused', () => {
    // vine_direction_bits: south 1, west 2, north 4, east 8 = the side the holder is on; the face clicked is the opposite
    const faces = Object.fromEntries([1, 2, 4, 8].map((bits) => [bits, placed({ name: 'vine', states: { vine_direction_bits: bits } }).need.faces[0]]));
    expect(faces).toEqual({ 1: 'north', 2: 'east', 4: 'south', 8: 'west' });
    expect(placed({ name: 'vine', states: { vine_direction_bits: 2 } }).need).toMatchObject({ realSupport: true, full: true });
    expect(why({ name: 'vine', states: { vine_direction_bits: 3 } })).toMatch(/more than one face/);
    expect(why({ name: 'vine', states: { vine_direction_bits: 0 } })).toMatch(/from above only/);
    expect(why({ name: 'glow_lichen', states: {} })).toMatch(/not measured/);
  });

  it('coral fans: a dead one on a floor or a wall (its item the fan), a living one refused; the wall direction by the face', () => {
    expect(placed({ name: 'dead_brain_coral_fan' })).toMatchObject({ family: 'coral fan', item: 'dead_brain_coral_fan', need: { faces: ['up'], realSupport: true, full: 'firm' } });
    const dirs = [0, 1, 2, 3].map((d) => placed({ name: 'dead_horn_coral_wall_fan', states: { coral_direction: d } }));
    expect(dirs.map((p) => p.need.faces[0])).toEqual(['west', 'east', 'north', 'south']);
    expect(dirs[0]).toMatchObject({ item: 'dead_horn_coral_fan', check: { coral_direction: 0 } });
    expect(why({ name: 'brain_coral_fan' })).toMatch(/dies out of water/);
    expect(why({ name: 'fire_coral_wall_fan', states: { coral_direction: 1 } })).toMatch(/dies out of water/);
    expect(why({ name: 'dead_fire_coral_wall_fan', states: {} })).toMatch(/without a direction/);
    // a full block holds them; leaves hold a vine and no fan; a slab holds neither
    const full: BlockLike = block('stone');
    const leaves: BlockLike = block('azalea_leaves');
    const slab: BlockLike = { name: 'oak_slab', boxes: [[0, 0, 0, 1, 0.5, 1]] };
    expect(supportFits(full, { faces: ['up'], full: 'firm' })).toBe(true);
    expect(supportFits(leaves, { faces: ['up'], full: 'firm' })).toBe(false);
    expect(supportFits(leaves, { faces: ['east'], full: true })).toBe(true);
    expect(supportFits(slab, { faces: ['east'], full: true })).toBe(false);
  });

  it('a candle cake: a cake, then the candle of its colour on it; the materials count both', () => {
    const plain = placed({ name: 'candle_cake', states: { lit: 0 } });
    expect(plain).toMatchObject({ family: 'candle cake', name: 'candle_cake', placed: 'cake', item: 'cake', merges: 1, mergeItem: 'candle' });
    expect(placed({ name: 'light_blue_candle_cake' }).mergeItem).toBe('light_blue_candle');
    expect(itemsUsed(plain)).toEqual([['cake', 1], ['candle', 1]]);
    expect(itemsUsed(placed({ name: 'oak_double_slab' }))).toEqual([['oak_slab', 2]]);
  });

  it('banners: plain, of the colour the file names (the item with that metadata); refused when the file gives none', () => {
    expect(BANNER_META).toMatchObject({ white: 15, light_gray: 7, black: 0 });
    const wall = placed({ name: 'wall_banner', states: { facing_direction: 5, colour: 'white' } });
    expect(wall).toMatchObject({ family: 'banner', item: 'banner/15', need: { faces: ['east'], realSupport: true }, check: { facing_direction: 5 } });
    const floor = placed({ name: 'standing_banner', states: { ground_sign_direction: 4, colour: 'black' } });
    expect(floor).toMatchObject({ item: 'banner/0', need: { faces: ['up'], yaw: -90, realSupport: true }, check: { ground_sign_direction: 4 } });
    expect(why({ name: 'wall_banner', states: { facing_direction: 5 } })).toMatch(/block entity data/);
    // a Java file's banner keeps its colour through the mapping
    expect(mapJavaState('minecraft:light_gray_wall_banner[facing=north]')).toEqual({ ok: true, name: 'wall_banner', states: { facing_direction: 2, colour: 'light_gray' } });
    expect(mapJavaState('minecraft:white_banner[rotation=8]')).toMatchObject({ name: 'standing_banner', states: { ground_sign_direction: 8, colour: 'white' } });
  });

  it('an end rod needs nothing to hold it; a standing grindstone does; the Java states of water, grindstones, wall fans and bubble columns', () => {
    expect(placed({ name: 'end_rod', states: { facing_direction: 1 } }).need).toEqual({ faces: ['up'] });
    expect(placed({ name: 'end_rod', states: { facing_direction: 3 } }).need).toEqual({ faces: ['north'] });
    expect(placed({ name: 'grindstone', states: { attachment: 'standing', direction: 0 } }).need.realSupport).toBe(true);
    expect(mapJavaState('minecraft:water[level=0]')).toMatchObject({ name: 'water', states: { liquid_depth: 0 } });
    expect(mapJavaState('minecraft:water[level=5]')).toMatchObject({ name: 'water', states: { liquid_depth: 5 } });
    expect(mapJavaState('minecraft:grindstone[face=wall,facing=east]')).toMatchObject({ name: 'grindstone', states: { attachment: 'side', direction: 3 } });
    expect(mapJavaState('minecraft:grindstone[face=floor,facing=north]')).toMatchObject({ states: { attachment: 'standing' } });
    expect(mapJavaState('minecraft:grindstone[face=ceiling,facing=north]')).toMatchObject({ states: { attachment: 'hanging' } });
    expect(mapJavaState('minecraft:dead_brain_coral_wall_fan[facing=north,waterlogged=false]')).toMatchObject({ name: 'dead_brain_coral_wall_fan', states: { coral_direction: 2 } });
    expect(mapJavaState('minecraft:bubble_column[drag=false]')).toMatchObject({ name: 'bubble_column', states: { drag_down: 0 } });
    // the wall grindstone of a Java file is placed on its holder's face
    const java = mapJavaState('minecraft:grindstone[face=wall,facing=east]');
    expect(java.ok && placed({ name: java.name, states: java.states }).need).toMatchObject({ faces: ['east'], realSupport: true });
  });
});

describe('what a file hangs on a block whose click uses it (hang.ts, Track B14)', () => {
  const reasons = (blocks: BuildBlock[]) => unheld(blocks).map((u) => `${u.block.pos.x},${u.block.pos.y},${u.block.pos.z} ${u.block.name}: ${u.reason}`).sort();

  it('a sign on a cauldron, carpets on a crafter and a smithing table, a rod on a button and on a tripwire hook, a banner on a shulker box: none refused', () => {
    const blocks = [
      ...Array.from({ length: 25 }, (_, i) => at(i % 5, 0, Math.floor(i / 5), 'stone')),
      at(0, 1, 0, 'cauldron'),
      at(1, 1, 0, 'jungle_wall_sign', { facing_direction: 5 }),
      at(0, 1, 2, 'crafter', { orientation: 'north_up' }),
      at(0, 2, 2, 'gray_carpet'),
      at(2, 1, 2, 'smithing_table'),
      at(2, 2, 2, 'gray_carpet'),
      at(4, 1, 0, 'cherry_button', { facing_direction: 1 }),
      at(4, 2, 0, 'end_rod', { facing_direction: 1 }),
      at(4, 1, 4, 'stone'),
      at(4, 1, 3, 'tripwire_hook', { direction: 2 }),
      at(4, 2, 3, 'end_rod', { facing_direction: 1 }),
      at(2, 1, 4, 'red_shulker_box'),
      at(2, 1, 3, 'wall_banner', { facing_direction: 2, colour: 'black' }),
      at(4, 3, 4, 'stone'),
    ];
    expect(reasons(blocks)).toEqual([]);
    expect(withoutUnheld(file(blocks)).places).toHaveLength(blocks.length);
  });

  it('a flower pot on a trapdoor: placed on one closed in the upper half, refused on one in the lower half or open (measured)', () => {
    const pot = (st: Record<string, unknown>) => reasons([at(0, 0, 0, 'stone'), at(1, 0, 0, 'pale_oak_trapdoor', { direction: 2, ...st }), at(1, 1, 0, 'flower_pot'), at(2, 2, 2, 'stone')]);
    expect(pot({ upside_down_bit: 1, open_bit: 0 })).toEqual([]);
    expect(pot({ upside_down_bit: 0, open_bit: 0 })).toEqual(['1,1,0 flower_pot: on pale_oak_trapdoor, which is open or in the lower half (no floor for it)']);
    expect(pot({ upside_down_bit: 1, open_bit: 1 })).toEqual(['1,1,0 flower_pot: on pale_oak_trapdoor, which is open or in the lower half (no floor for it)']);
  });

  it('a vine under a vine is held (hung): its holder cell may be empty or hold another vine; alone it hangs on nothing', () => {
    // a post with an arm; a vine on the arm, one under it with nothing behind, and one whose holder cell holds a vine
    const post = [at(0, 0, 1, 'stone'), at(0, 1, 1, 'stone'), at(0, 2, 1, 'stone'), at(0, 2, 0, 'stone')];
    const v1 = at(1, 2, 0, 'vine', { vine_direction_bits: 2 });
    const h = at(1, 1, 0, 'vine', { vine_direction_bits: 2 });
    const s = at(0, 1, 0, 'vine', { vine_direction_bits: 1 });
    const h1 = at(1, 0, 0, 'vine', { vine_direction_bits: 2 });
    const all = [...post, v1, h, s, h1, at(2, 3, 2, 'stone')];
    expect(reasons(all)).toEqual([]);
    const hg = hung(all);
    expect([...hg.temp.keys()].sort()).toEqual([key(h1.pos), key(h.pos)].sort());
    expect(hg.temp.get(key(h.pos))).toEqual(s.pos);
    expect(hg.under.get(key(h1.pos))).toEqual(h.pos);
    expect(hg.after.get(key(s.pos))).toEqual([h.pos]);
    // without the vine over it, the lower one hangs on nothing; one with another side has no vine over it either
    expect(reasons([...post, h, at(2, 3, 2, 'stone')])).toEqual(['1,1,0 vine: it hangs on nothing in the file']);
    expect(reasons([...post, v1, at(1, 1, 0, 'vine', { vine_direction_bits: 4 }), at(1, 1, 1, 'stone'), at(2, 3, 2, 'stone')])).toEqual([]);
    expect(hung([...post, v1, at(1, 1, 0, 'vine', { vine_direction_bits: 4 }), at(2, 3, 2, 'stone')]).temp.size).toBe(0);
    // a section of a build: the vine over it stands in the world
    const world = (c: Cell) => (key(c) === key(v1.pos) ? { name: 'vine', states: { vine_direction_bits: 2 } } : undefined);
    expect(hung([h], undefined, world).temp.has(key(h.pos))).toBe(true);
    expect(hung([h]).temp.size).toBe(0);
  });
});

describe('the planner and the runner: the new kinds built (Track B14)', () => {
  /** A fake server for the states the clicks give (the face for attached blocks, a candle on a cake). */
  const click: NonNullable<ConstructorParameters<typeof FakeBot>[3]>['click'] = (p, o, _eye, item, here) => {
    if (o.merge) return here.name === 'cake' && item.endsWith('candle') ? { name: item === 'candle' ? 'candle_cake' : `${item}_cake` } : undefined;
    const want = byPos.get(key(p));
    if (!want) return { name: item };
    const pl = placed(want);
    // (a scaffold block set into a cell of the build for a click is that block)
    if (item !== pl.item) return { name: item };
    if (o.face && !pl.need.faces.includes(o.face)) return undefined;
    return { name: pl.placed, ...(want.states ? { states: { ...want.states } } : {}) };
  };
  let byPos = new Map<string, BuildBlock>();
  const run = async (blocks: BuildBlock[], inv: Record<string, number>, w = new FlatWorld(), o: Partial<PlanOptions> = {}) => {
    byPos = new Map(blocks.map((b) => [key(b.pos), b] as const));
    const plan = planBuild(w, withoutUnheld(file(blocks)), opts(o));
    const bot = new FakeBot(w, new FakeInventory({ dirt: 32, ...inv }), { x: START.x + 0.5, y: F, z: START.z + 0.5 }, { click });
    const sneaks: string[] = [];
    const deps = bot.deps();
    const runner = new BuildRunner(plan, {
      ...deps,
      place: (p, opt) => {
        if (opt.sneak) sneaks.push(key(p));
        return deps.place(p, opt);
      },
    });
    const end = await runner.run();
    return { plan, bot, runner, end, w, sneaks };
  };

  it('a sign on a cauldron, a carpet on a crafter and a rod on a button: planned on their holders and built', async () => {
    const blocks = [
      at(0, F, 0, 'cauldron'),
      at(1, F, 0, 'jungle_wall_sign', { facing_direction: 5 }),
      at(0, F, 2, 'crafter'),
      at(0, F + 1, 2, 'gray_carpet'),
      at(3, F, 0, 'cherry_button', { facing_direction: 1 }),
      at(3, F + 1, 0, 'end_rod', { facing_direction: 1 }),
    ];
    const w = new FlatWorld();
    // (a button has no box: it is clicked all the same)
    const r = await run(blocks, { cauldron: 1, jungle_sign: 1, crafter: 1, gray_carpet: 1, cherry_button: 1, end_rod: 1 }, w);
    expect(r.plan.skipped).toEqual([]);
    expect(r.plan.refused).toBeUndefined();
    expect(r.plan.scaffolds).toBe(0);
    expect(r.end).toEqual({ state: 'done' });
    expect(r.runner.stats.skipped).toEqual([]);
    expect(w.name({ x: 1, y: F, z: 0 })).toBe('jungle_wall_sign');
    expect(w.name({ x: 0, y: F + 1, z: 2 })).toBe('gray_carpet');
    expect(w.name({ x: 3, y: F + 1, z: 0 })).toBe('end_rod');
  });

  it('two end rods that point at each other in the air: a block for the first one’s click in the second one’s cell, dug before the second goes in', async () => {
    const a = at(2, F + 2, 0, 'end_rod', { facing_direction: 3 });
    const b = at(2, F + 2, 1, 'end_rod', { facing_direction: 2 });
    const r = await run([a, b], { end_rod: 2 });
    expect(r.plan.skipped).toEqual([]);
    expect(r.end).toEqual({ state: 'done' });
    expect(r.w.name(a.pos)).toBe('end_rod');
    expect(r.w.name(b.pos)).toBe('end_rod');
    // the click block stood in a cell of the pair and is gone; nothing else is left
    const ops = r.plan.steps.map((s) => ('pos' in s ? `${s.op} ${key(s.pos)}` : s.op));
    const first = ops.findIndex((x) => x.startsWith('place '));
    const temp = r.plan.steps[first - 1]!;
    expect(temp.op).toBe('scaffold');
    expect('pos' in temp && [key(a.pos), key(b.pos)]).toContain('pos' in temp ? key(temp.pos) : '');
    expect(r.runner.stats.scaffoldsPlaced).toBe(r.runner.stats.scaffoldsRemoved);
    expect([...r.w.cells.values()].filter((x) => x.name === 'dirt')).toEqual([]);
  });

  it('a vine under a vine, and beside the vine another one hangs on: after the vine over it, on a block that is dug at once', async () => {
    const w = new FlatWorld();
    const post = [at(0, F, 1, 'stone'), at(0, F + 1, 1, 'stone'), at(0, F + 2, 1, 'stone'), at(0, F + 2, 0, 'stone')];
    const v1 = at(1, F + 2, 0, 'vine', { vine_direction_bits: 2 });
    const h = at(1, F + 1, 0, 'vine', { vine_direction_bits: 2 });
    const s = at(0, F + 1, 0, 'vine', { vine_direction_bits: 1 });
    const h1 = at(1, F, 0, 'vine', { vine_direction_bits: 2 });
    const r = await run([...post, h1, s, h, v1], { vine: 4, stone: 4 }, w);
    expect(r.plan.skipped).toEqual([]);
    expect(r.end).toEqual({ state: 'done' });
    const order = places(r.plan).map((x) => key(x.pos));
    expect(order.indexOf(key(v1.pos))).toBeLessThan(order.indexOf(key(h.pos)));
    expect(order.indexOf(key(h.pos))).toBeLessThan(order.indexOf(key(s.pos)));
    expect(order.indexOf(key(h.pos))).toBeLessThan(order.indexOf(key(h1.pos)));
    for (const b of [v1, h, s, h1]) expect(w.blockAt(b.pos)).toMatchObject({ name: 'vine', states: b.states });
    expect([...w.cells.values()].filter((x) => x.name === 'dirt')).toEqual([]);
  });

  it('string, coral fans, a candle cake and banners: placed with their items; the materials name the candle and the banner’s colour', async () => {
    const w = new FlatWorld();
    const blocks = [
      at(3, F, 0, 'stone'),
      at(0, F, 0, 'trip_wire'),
      at(0, F + 1, 0, 'trip_wire'),
      at(1, F, 0, 'dead_brain_coral_fan'),
      at(2, F, 0, 'white_candle_cake'),
      at(4, F, 0, 'wall_banner', { facing_direction: 5, colour: 'white' }),
      at(5, F, 2, 'standing_banner', { ground_sign_direction: 0, colour: 'black' }),
    ];
    const r = await run(blocks, { stone: 1, string: 2, dead_brain_coral_fan: 1, cake: 1, white_candle: 1, 'banner/15': 1, 'banner/0': 1 }, w);
    expect(r.plan.materials).toEqual({ stone: 1, string: 2, dead_brain_coral_fan: 1, cake: 1, white_candle: 1, 'banner/15': 1, 'banner/0': 1 });
    expect(r.end).toEqual({ state: 'done' });
    expect(r.runner.stats.skipped).toEqual([]);
    expect(w.name({ x: 0, y: F + 1, z: 0 })).toBe('trip_wire');
    expect(w.name({ x: 2, y: F, z: 0 })).toBe('white_candle_cake');
    expect(w.name({ x: 4, y: F, z: 0 })).toBe('wall_banner');
    expect(r.bot.inv.count('white_candle')).toBe(0);
    expect(r.bot.inv.count('banner/15')).toBe(0);
    // a coral fan on leaves has nothing that holds it
    const l = new FlatWorld();
    l.set({ x: 1, y: F, z: 0 }, 'azalea_leaves');
    const onLeaves = planBuild(l, file([at(1, F + 1, 0, 'dead_brain_coral_fan')]), opts());
    expect(onLeaves.skipped.map((k) => k.reason)).toEqual(['coral fan: nothing to hang it on']);
  });
});

describe('a step of two items asks a round for each (Track B15)', () => {
  it('a candle cake with neither carried: `restock` for the cake, then for the candle at the same step; then done', async () => {
    const w = new FlatWorld();
    const cake = at(2, F, 0, 'candle_cake');
    const click: NonNullable<ConstructorParameters<typeof FakeBot>[3]>['click'] = (_p, o, _eye, item, here) => {
      if (o.merge) return here.name === 'cake' && item === 'candle' ? { name: 'candle_cake' } : undefined;
      return { name: item };
    };
    const plan = planBuild(w, withoutUnheld(file([cake])), opts());
    const bot = new FakeBot(w, new FakeInventory({ dirt: 32 }), { x: START.x + 0.5, y: F, z: START.z + 0.5 }, { click });
    const r = new BuildRunner(plan, { ...bot.deps(), fetchMore: () => true });
    expect(await r.run()).toEqual({ state: 'restock', items: ['cake'] });
    bot.inv.add('cake', 1);
    r.reload();
    // (it used to stop here: `out of candle`, the step had asked its one round)
    expect(await r.run()).toEqual({ state: 'restock', items: ['candle'] });
    // the same kind a second time at the same step: the stop as before
    r.reload();
    expect((await r.run()).state).toBe('stopped');
    bot.inv.add('candle', 1);
    r.reload();
    expect(await r.run()).toEqual({ state: 'done' });
    expect(w.name(cake.pos)).toBe('candle_cake');
  });
});

describe('water (water.ts, Track B14)', () => {
  const cells = (x0: number, x1: number, z0: number, z1: number, y = F): Cell[] => {
    const out: Cell[] = [];
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) out.push({ x, y, z });
    return out;
  };

  it('the buckets a build’s water asks for: two when a source of it comes back, else one a cell up to four', () => {
    expect(bucketsFor([])).toBe(0);
    expect(bucketsFor([{ x: 0, y: 0, z: 0 }])).toBe(1);
    // two apart with a cell of the build between them, an L, a row of three: a cell has two beside it
    expect(bucketsFor(cells(0, 2, 0, 0))).toBe(2);
    expect(bucketsFor([{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 1, y: 0, z: 1 }])).toBe(2);
    expect(bucketsFor(cells(0, 11, 0, 7))).toBe(2);
    // two side by side, and cells apart: nothing comes back
    expect(bucketsFor(cells(0, 1, 0, 0))).toBe(2);
    expect(bucketsFor([0, 3, 6, 9, 12, 15].map((x) => ({ x, y: 0, z: 0 })))).toBe(WATER_BUCKETS_MAX);
  });

  it('the cells that fill by themselves: two sources beside them over a floor, then the cells those fill', () => {
    const pool = cells(0, 3, 0, 2);
    const want = new Map(pool.map((c) => [key(c), c] as const));
    const floor = () => true;
    // a corner and the cell across its diagonal: the two between them, no more
    expect(fillsBySelf(want, new Set(['0,-60,0', '1,-60,1']), floor).map(key).sort()).toEqual(['0,-60,1', '1,-60,0']);
    // one more two along the edge: the cell between fills, and the cells those fill in turn; the far row has one
    // source beside each of its cells and stays
    const got = fillsBySelf(want, new Set(['0,-60,0', '1,-60,1', '3,-60,0']), floor).map(key);
    expect(got.sort()).toEqual(['0,-60,1', '1,-60,0', '2,-60,0', '2,-60,1', '3,-60,1']);
    // over no floor nothing fills
    expect(fillsBySelf(want, new Set(['0,-60,0', '1,-60,1']), () => false)).toEqual([]);
    // one source alone fills nothing
    expect(fillsBySelf(want, new Set(['0,-60,0']), floor)).toEqual([]);
  });

  it('a source comes back when two sources are beside it over a block or a source', () => {
    const w = new FlatWorld();
    for (const x of [0, 1, 2]) w.set({ x, y: F, z: 0 }, 'water', { liquid_depth: 0 });
    w.set({ x: 3, y: F, z: 0 }, 'water', { liquid_depth: 1 });
    const blockAt = (c: Cell) => w.blockAt(c);
    expect(isSource(w.blockAt({ x: 3, y: F, z: 0 }))).toBe(false);
    expect(isSource({ name: 'bubble_column' })).toBe(true);
    expect(comesBack(blockAt, { x: 1, y: F, z: 0 })).toBe(true);
    expect(comesBack(blockAt, { x: 0, y: F, z: 0 })).toBe(false);
    expect(comesBack(blockAt, { x: 2, y: F, z: 0 })).toBe(false);
    w.set({ x: 1, y: F - 1, z: 0 }, 'air');
    expect(comesBack(blockAt, { x: 1, y: F, z: 0 })).toBe(false);
  });

  /** A basin sunk into the ground: its cells at F - 1 (the ground's top layer dug out), stone under it. */
  const basin = (w: FlatWorld, pool: readonly Cell[]): void => {
    for (const c of pool) {
      w.set(c, 'air');
      w.set({ x: c.x, y: c.y - 1, z: c.z }, 'stone');
    }
  };

  it('a pool of 12 by 8: planned after every other block, 11 pours for its 96 cells, the middle never clicked', () => {
    const w = new FlatWorld();
    const pool = cells(0, 11, 0, 7, F - 1);
    basin(w, pool);
    const blocks = [...pool.map((c) => at(c.x, c.y, c.z, 'water', { liquid_depth: 0 })), at(14, F, 0, 'stone'), at(14, F + 1, 0, 'stone')];
    const plan = planBuild(w, file(blocks), opts());
    expect(plan.skipped).toEqual([]);
    expect(plan.work).toBe(98);
    const steps = places(plan);
    // the stone first, the water after it
    expect(steps.slice(0, 2).map((s) => s.name)).toEqual(['stone', 'stone']);
    const water = steps.slice(2);
    expect(water.every((s) => s.pl?.water)).toBe(true);
    const pours = water.filter((s) => !s.self);
    expect(pours.length).toBeLessThanOrEqual(11);
    expect(water.filter((s) => s.self)).toHaveLength(96 - pours.length);
    // no pour in the middle of the pool (4 or more cells from every edge is out of a rim stand's reach)
    for (const s of pours) expect(Math.min(s.pos.x, 11 - s.pos.x, s.pos.z, 7 - s.pos.z)).toBeLessThanOrEqual(2);
    // no stand in the pool's own cells
    for (const s of pours) expect(pool.some((c) => s.stand && key(c) === key(s.stand))).toBe(false);
    // the buckets: two, whatever the cells
    expect(plan.materials).toEqual({ stone: 2, bucket: 2 });
  });

  it('built: two empty buckets, one trip to the world’s water, then the bucket is filled from the pool itself; the buckets stay', async () => {
    const w = new FlatWorld();
    const pool = cells(0, 5, 0, 3, F - 1);
    basin(w, pool);
    const blocks = pool.map((c) => at(c.x, c.y, c.z, 'water', { liquid_depth: 0 }));
    const plan = planBuild(w, file(blocks), opts());
    const bot = new FakeBot(w, new FakeInventory({ bucket: 2, dirt: 16 }), { x: START.x + 0.5, y: F, z: START.z + 0.5 }, { pool, lake: true });
    const runner = new BuildRunner(plan, bot.deps());
    expect(await runner.run()).toEqual({ state: 'done' });
    for (const c of pool) expect(isSource(w.blockAt(c)), key(c)).toBe(true);
    expect(runner.stats.skipped).toEqual([]);
    expect(runner.stats.placed).toBe(24);
    expect(bot.waterTrips).toBe(1);
    expect(runner.stats.waterTrips).toBe(1);
    expect(bot.pours).toBe(runner.stats.poured);
    expect(bot.pours).toBeLessThan(12);
    expect(bot.takes).toBe(bot.pours - 2);
    expect(bot.inv.count('bucket') + bot.inv.count('water_bucket')).toBe(2);
    // with one bucket: a trip for each of the first two pours, then the pool
    const w2 = new FlatWorld();
    basin(w2, pool);
    const bot2 = new FakeBot(w2, new FakeInventory({ bucket: 1, dirt: 16 }), { x: START.x + 0.5, y: F, z: START.z + 0.5 }, { pool, lake: true });
    expect(await new BuildRunner(planBuild(w2, file(blocks), opts()), bot2.deps()).run()).toEqual({ state: 'done' });
    expect(bot2.waterTrips).toBe(2);
    for (const c of pool) expect(isSource(w2.blockAt(c)), key(c)).toBe(true);
  });

  it('a bubble column: a source over soul sand, waited for; with no water in the world and no source that comes back the build stops and says so', async () => {
    const w = new FlatWorld();
    const c = { x: 2, y: F - 1, z: 0 };
    w.set(c, 'air');
    w.set({ x: 2, y: F - 2, z: 0 }, 'soul_sand');
    const plan = planBuild(w, file([at(c.x, c.y, c.z, 'bubble_column', { drag_down: false })]), opts());
    expect(plan.materials).toEqual({ bucket: 1 });
    const bot = new FakeBot(w, new FakeInventory({ water_bucket: 1 }), { x: START.x + 0.5, y: F, z: START.z + 0.5 });
    expect(await new BuildRunner(plan, bot.deps()).run()).toEqual({ state: 'done' });
    expect(w.name(c)).toBe('bubble_column');
    expect(bot.inv.count('bucket')).toBe(1);
    // an empty bucket and nowhere to fill it
    const w2 = new FlatWorld();
    w2.set(c, 'air');
    const bot2 = new FakeBot(w2, new FakeInventory({ bucket: 1 }), { x: START.x + 0.5, y: F, z: START.z + 0.5 });
    const end = await new BuildRunner(planBuild(w2, file([at(c.x, c.y, c.z, 'water')]), opts()), bot2.deps()).run();
    expect(end).toMatchObject({ state: 'stopped' });
    expect(end.state === 'stopped' && end.reason).toMatch(/no water to fill the bucket with/);
    // and with no bucket at all: out of bucket
    const bot3 = new FakeBot(w2, new FakeInventory({}), { x: START.x + 0.5, y: F, z: START.z + 0.5 });
    const end3 = await new BuildRunner(planBuild(w2, file([at(c.x, c.y, c.z, 'water')]), opts()), bot3.deps()).run();
    expect(end3.state === 'stopped' && end3.reason).toMatch(/out of bucket/);
  });

  it('a full bucket counts as a bucket in the materials', () => {
    const inv = new FakeInventory({ bucket: 1, water_bucket: 1 });
    expect(usable(inv, 'bucket', { throwawayMin: 16 })).toBe(2);
    expect(materialsOf({ materials: { bucket: 2 }, scaffoldPeak: 0 }, inv, { throwawayMin: 0 }).ok).toBe(true);
    expect(materialsOf({ materials: { bucket: 2 }, scaffoldPeak: 0 }, new FakeInventory({ water_bucket: 1 }), { throwawayMin: 0 }).lines[0]).toMatchObject({ need: 2, have: 1, missing: 1 });
  });

  it('what a build carries loose only: its banners by colour and its buckets are never a round’s dead weight', () => {
    // (a first run on a server: a fetch round parked the build's 11 banners in a home chest, where no count keeps a colour)
    expect(looseOnlyItems({ stone: 40, 'banner/15': 6, 'banner/0': 2, bucket: 2 }).sort()).toEqual(['banner', 'bucket', 'water_bucket']);
    expect(looseOnlyItems({ stone: 40, oak_planks: 3 })).toEqual([]);
    expect(looseOnlyItems({ 'banner/15': 0 })).toEqual([]);
    // the round's rule with them named as the build's own: not parked
    const slots = [
      { name: 'banner', count: 6, networkId: 0, metadata: 15 },
      { name: 'rotten_flesh', count: 5, networkId: 0, metadata: 0 },
      { name: 'bucket', count: 2, networkId: 0, metadata: 0 },
    ];
    const own = new Set(looseOnlyItems({ 'banner/15': 6, bucket: 2 }));
    const bill = billOf({ need: new Map([['stone', 4]]), loose: new Map(), boxed: new Map(), home: new Map([['stone', 64]]) });
    const parked = deadWeight(bill, { slots, park: true, buildItem: (n) => own.has(n) }).items;
    expect(parked).toEqual(['rotten_flesh']);
  });

  it('the empty buckets filled at the world’s water: the nearest pool, a take for each bucket, and back', async () => {
    const lake = new Set(['20,-61,0', '21,-61,0', '20,-61,1']);
    const blockAt = (p: Vec3): BlockInfo | undefined => {
      const k = `${p.x},${p.y},${p.z}`;
      if (lake.has(k)) return { name: 'water', stateId: 1, states: { liquid_depth: 0 }, hardness: 100, solid: false, boxes: [] };
      if (p.y <= -61) return { name: 'grass_block', stateId: 2, states: {}, hardness: 1, solid: true, boxes: [[0, 0, 0, 1, 1, 1]] };
      return { name: 'air', stateId: 0, states: {}, hardness: 0, solid: false, boxes: [] };
    };
    const inv = new FakeInventory({ bucket: 2 });
    let feet: Vec3 = { x: 0.5, y: F, z: 0.5 };
    const walks: string[] = [];
    const d: BucketDeps = {
      blockAt,
      find: (pred) => [...lake].map((k) => k.split(',').map(Number)).map(([x, y, z]) => ({ x: x!, y: y!, z: z! })).filter((p) => pred(blockAt(p)!, p)),
      position: () => feet,
      goto: (g) => {
        if (g.type === 'near') {
          feet = { x: g.p.x - 1.5, y: F, z: g.p.z };
          walks.push(`${Math.round(g.p.x)},${Math.round(g.p.z)}`);
        }
        return Promise.resolve({ ok: true });
      },
      useOn: (p, item) => {
        if (item === 'bucket' && lake.has(`${p.x},${p.y},${p.z}`) && inv.count('bucket') > 0) {
          inv.add('bucket', -1);
          inv.add('water_bucket', 1);
        }
        return Promise.resolve({ ok: true });
      },
      count: (item) => inv.count(item),
      waitTicks: () => Promise.resolve(),
    };
    expect(await fillAtWorldWater(d, () => false)).toBe(true);
    expect(inv.count('water_bucket')).toBe(2);
    expect(walks).toHaveLength(2);
    expect(walks[1]).toBe('1,1');
    // no water anywhere
    lake.clear();
    inv.add('water_bucket', -2);
    inv.add('bucket', 2);
    expect(await fillAtWorldWater(d, () => false)).toMatch(/no still water seen within/);
  });
});

describe('cells no column of buildColumnMax reaches (Track B14)', () => {
  /** A roof `high` over the ground on four posts, `side` square. */
  const roofed = (high: number, side = 5): BuildBlock[] => {
    const out: BuildBlock[] = [];
    for (const [x, z] of [[0, 0], [side - 1, 0], [0, side - 1], [side - 1, side - 1]] as const) for (let y = 0; y < high; y++) out.push(at(x, F + y, z, 'stone'));
    for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) out.push(at(x, F + high, z, 'dark_oak_planks'));
    return out;
  };

  it('a roof 13 over the ground: with a column limit of 6 every cell gets a column of last resort, none over COLUMN_LAST; built to the end', async () => {
    const blocks = roofed(13);
    const w = new FlatWorld();
    const plan = planBuild(w, file(blocks), opts({ maxColumn: 6 }));
    expect(plan.skipped).toEqual([]);
    const heights = plan.steps.filter((s) => s.op === 'pillar').map((s) => (s.op === 'pillar' ? s.height : 0));
    expect(Math.max(...heights)).toBeGreaterThan(6);
    expect(Math.max(...heights)).toBeLessThanOrEqual(COLUMN_LAST);
    const bot = new FakeBot(w, new FakeInventory({ stone: 52, dark_oak_planks: 25, dirt: 64 }), { x: START.x + 0.5, y: F, z: START.z + 0.5 });
    const runner = new BuildRunner(plan, bot.deps());
    expect(await runner.run()).toEqual({ state: 'done' });
    expect(runner.stats.skipped).toEqual([]);
    for (const b of blocks) expect(w.name(b.pos), key(b.pos)).toBe(b.name);
    expect(runner.stats.scaffoldsPlaced).toBe(runner.stats.scaffoldsRemoved);
    // past COLUMN_LAST and its reach nothing helps: a roof 30 up is skipped as out of reach, as before
    const high = planBuild(new FlatWorld(), file(roofed(30)), opts({ maxColumn: 6 }));
    expect(high.skipped.some((k) => k.reason === 'out of reach')).toBe(true);
    // `buildColumnMax` at COLUMN_LAST or over it plans the same roof without a last resort
    expect(planBuild(new FlatWorld(), file(blocks), opts({ maxColumn: 16 })).skipped).toEqual([]);
  });

  it('the last try’s reach: a cell’s centre up to LAST_REACH from the eye when the block it is clicked on is in reach', () => {
    const w = new FlatWorld();
    // a row of blocks at the feet's level, the bot at x 0: the cell at x 5 is 5 away, its neighbour at x 4 in reach
    for (let x = 1; x <= 4; x++) w.set({ x, y: F, z: 0 }, 'stone');
    const f = { x: 0, y: F, z: 0 };
    expect(canPlaceFrom(w, f, { x: 5, y: F, z: 0 })).toBe(false);
    expect(canPlaceFar(w, f, { x: 5, y: F, z: 0 })).toBe(true);
    expect(canPlaceFar(w, f, { x: 6, y: F, z: 0 })).toBe(false);
    expect(LAST_REACH).toBeGreaterThan(4.5);
    // a cell with nothing to click within the reach is not placed from far either
    const lone = new FlatWorld();
    lone.set({ x: 6, y: F + 3, z: 0 }, 'stone');
    expect(canPlaceFar(lone, f, { x: 5, y: F + 3, z: 0 })).toBe(false);
  });

  it('a step planned from farther off says so, and the runner looks for its stand with that reach', async () => {
    // lava for ground from z 3 on (no stand over it), no scaffolding: a row at head height out over the lava, each block
    // clicked on the one before it; its far end is past 4.5 from the last stand and within LAST_REACH
    const w = new FlatWorld();
    for (let x = -8; x <= 12; x++) for (let z = 3; z <= 12; z++) w.set({ x, y: F - 1, z }, 'lava');
    w.set({ x: 0, y: F + 1, z: 2 }, 'stone');
    const row = [3, 4, 5, 6, 7].map((z) => at(0, F + 1, z, 'stone'));
    const plan = planBuild(w, file(row), { start: { x: 0, y: F, z: 0 }, scaffold: false });
    const far = places(plan).filter((s) => s.far);
    expect(plan.skipped).toEqual([]);
    expect(far.length).toBeGreaterThan(0);
    const bot = new FakeBot(w, new FakeInventory({ stone: 5 }), { x: 0.5, y: F, z: 0.5 });
    expect(await new BuildRunner(plan, bot.deps()).run()).toEqual({ state: 'done' });
    for (const b of row) expect(w.name(b.pos)).toBe('stone');
  });

  it('a wide roof: the cells in its middle go in after the ring that holds them, none is skipped as `no support`', () => {
    // 9 by 9 on four posts, 13 up: a cell has a face to click only once a neighbour is in; the ones whose turn comes
    // before that wait for the layer's other cells (they were skipped at once when no chain of support blocks reached)
    const plan = planBuild(new FlatWorld(), file(roofed(13, 9)), opts({ maxColumn: 6 }));
    expect(plan.skipped).toEqual([]);
    expect(places(plan).filter((s) => s.name === 'dark_oak_planks')).toHaveLength(81);
  });
});

describe('sections, the end text and a build that ended with cells left (Track B14)', () => {
  it('the water in sections of its own after every other one; coral fans and hanging vines with the last blocks; the buckets counted once', () => {
    const blocks: BuildBlock[] = [];
    for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) blocks.push(at(x, F - 1, z, x > 0 && x < 5 && z > 0 && z < 5 ? 'water' : 'stone', x > 0 && x < 5 && z > 0 && z < 5 ? { liquid_depth: 0 } : undefined));
    for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) blocks.push(at(x, F - 2, z, 'stone'));
    blocks.push(at(8, F - 1, 0, 'stone'), at(8, F, 0, 'dead_brain_coral_fan'), at(9, F - 1, 0, 'redstone_block'));
    const s = placeSections(file(blocks), START, 40);
    const kinds = s.sections.map((sec) => [...new Set(sec.spec.places.map((b) => b.name))].sort().join('+'));
    // the stone in sections of 40 cells or fewer, then the last blocks (the fan, the power source), then the water
    expect(kinds.at(-1)).toBe('water');
    expect(kinds.at(-2)).toBe('dead_brain_coral_fan+redstone_block');
    expect(kinds.slice(0, -2).every((k) => k === 'stone')).toBe(true);
    expect(s.sections.at(-1)).toMatchObject({ late: true, cells: 16 });
    expect(s.sections.at(-1)!.items).toEqual(new Map([['bucket', 2]]));
    expect(s.materials).toMatchObject({ bucket: 2, dead_brain_coral_fan: 1, redstone_block: 1 });
    expect(s.materials.water).toBeUndefined();
    expect(s.water).toHaveLength(16);
  });

  it('a job: the pool is poured after the walls; a resume with the pool half done still asks two buckets, with it done none', async () => {
    const w = new FlatWorld();
    const pool: Cell[] = [];
    const blocks: BuildBlock[] = [];
    for (let x = 0; x < 6; x++) {
      for (let z = 0; z < 5; z++) {
        const inside = x > 0 && x < 5 && z > 0 && z < 4;
        w.set({ x, y: F - 1, z }, 'air');
        w.set({ x, y: F - 2, z }, 'stone');
        if (inside) pool.push({ x, y: F - 1, z });
        blocks.push(at(x, F - 1, z, inside ? 'water' : 'stone', inside ? { liquid_depth: 0 } : undefined));
      }
    }
    const bot = new FakeBot(w, new FakeInventory({ stone: 18, bucket: 2, dirt: 16 }), { x: START.x + 0.5, y: F, z: START.z + 0.5 }, { pool, lake: true });
    const feetCell = (): Cell => ({ x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) });
    const deps: JobDeps = {
      world: w,
      position: () => feetCell(),
      plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => usable(bot.inv, it, { throwawayMin: 0 }),
    };
    const job = new BuildJob(file(blocks), START, deps, { max: 12 });
    expect(job.plan.materials).toEqual({ stone: 18, bucket: 2 });
    expect(job.sections.at(-1)!.spec.places.every((b) => b.name === 'water')).toBe(true);
    expect(await job.run()).toEqual({ state: 'done' });
    expect(job.stats.skipped).toEqual([]);
    expect(job.stats.placed).toBe(30);
    for (const c of pool) expect(isSource(w.blockAt(c))).toBe(true);
    for (const b of blocks.filter((x) => x.name === 'stone')) expect(w.name(b.pos)).toBe('stone');
    // the rim was whole before the first pour
    const firstPour = bot.log.findIndex((l) => l.startsWith('pour '));
    expect(bot.log.slice(firstPour).some((l) => l.includes(' stone'))).toBe(false);
    // begun again over the finished build: nothing left to get
    expect(new BuildJob(file(blocks), START, deps, { max: 12 }).plan.materials).toEqual({});
    // with half the pool gone: the buckets again, not a cell of water in the bill
    for (const c of pool.slice(0, 6)) w.set(c, 'air');
    expect(new BuildJob(file(blocks), START, deps, { max: 12 }).plan.materials).toEqual({ bucket: 2 });
  });

  it('the end text’s kinds: what is missing by kind and count, the most first', () => {
    const names = [...Array.from({ length: 35 }, () => 'dark_oak_planks'), 'rail', 'rail', ...Array.from({ length: 98 }, () => 'water'), 'vine'];
    expect(missingKinds(names)).toEqual(['98 water', '35 dark_oak_planks', '2 rail', '1 vine']);
    expect(missingKinds([])).toEqual([]);
    expect(MISSING_KINDS).toBeGreaterThanOrEqual(4);
  });
});
