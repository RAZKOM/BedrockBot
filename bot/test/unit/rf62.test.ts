/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF62 (Realm check 58), the leftovers:
//   1 a job's walk home has the idle walk's bound: past JOB_HOME_MAX the bot stays and says once why (`!breed`, `!eggs` set
//     off home from 20 000 blocks out); a `!breed` or `!eggs` started more than HOME_RETURN_NEAR from home walks no way home.
//   2 the cook near home uses the smelter's cooker rules: a cooker of its own standing or carried or in the home chests (a
//     smoker for food), set down by the split's rules (never inside a build) and picked up after, the fuel out of the home
//     chests, nothing set down with no fuel; away from home a cooker near, never one seen holding another's things.
//   3 `!fish` ranks its stands by a bounded walk plan with no digging and tries the next one when a walk fails; the end
//     line's time counts the walks.
//   4 the cook leaves others' cookers alone after COOK_FOREIGN_MAX of them; its walks are near walks with no digging.
//   5 the idle unload keeps a cook's few coal beside RF61's `!get` count.
//   6 `!cook` near home runs as a smelt (the split over its own cookers, smokers first) with the estimate in its start line.
//   7 a quarry of many dirt, sand and gravel cells gets a usable shovel first (home chests, else crafted iron or stone).
//   8 `!craft bucket` with no iron names the 3 iron ingots (not 1 iron block) and the ingots at home.
//   9 the lows: explore's seen cells, `!light`'s short end line, `!shear`'s refusal, the quarry's cell counts, no junk
//     thrown under a built roof, the pen step's block picked up.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { craftRaw, missingLine } from '../../src/chat/commands-craft.ts';
import { fishFromWords } from '../../src/chat/commands-fish.ts';
import { cookEndLine } from '../../src/chat/commands-food.ts';
import { lightEta, lightShort } from '../../src/chat/commands-light.ts';
import { hasShovel, quarryCells, quarryEndLine, quarryEta, QUARRY_SHOVEL_MIN } from '../../src/chat/commands-quarry.ts';
import { smeltLine } from '../../src/chat/commands-smelt.ts';
import { RuntimeSettings } from '../../src/config/settings.ts';
import { Explorer } from '../../src/skills/explore/explorer.ts';
import { planChain } from '../../src/skills/craft/chain.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../src/skills/craft/recipes.ts';
import { findFishSpot, findFishSpots, type FishCells, type FishSpot } from '../../src/skills/fish/fisher.ts';
import { FishJob, rankStands, type FishJobDeps } from '../../src/skills/fish/job.ts';
import * as cook from '../../src/skills/food/cook.ts';
import type { CookOptions, CookResult } from '../../src/skills/food/cook.ts';
import { cookFuelKeep, rawFoodCounts } from '../../src/skills/food/finder.ts';
import type { Smelter } from '../../src/skills/food/smelter.ts';
import type { SplitCooker } from '../../src/skills/food/split.ts';
import { unloadLine } from '../../src/skills/home/logistics.ts';
import { OUTDOOR_STEPS, outdoorSpot, underBuiltRoof } from '../../src/skills/inventory/thrown.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { EggsProcess, type EggsDeps } from '../../src/tasks/process/eggs.ts';
import { BreedProcess, FoodJob, HOME_RETURN_NEAR, type FoodDeps, type SmeltCookRun } from '../../src/tasks/process/food.ts';
import { QuarryProcess } from '../../src/tasks/process/quarry.ts';
import type { QuarryJob } from '../../src/skills/mine/quarry.ts';
import { noShearsWords } from '../../src/tasks/process/shear.ts';
import { fuelCarried, ownWhyWords, SmeltJob, type SmeltDeps } from '../../src/tasks/process/smelt.ts';
import { homeTooFarLine, JOB_HOME_MAX, PveController } from '../../src/tasks/pve.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { fakeHome, item } from './skills/home-fakes.ts';
import { FakeLoop, FakeMover, FakeSource } from './skills/pve-fakes.ts';

const never = () => false;
const tick = () => new Promise<void>((r) => setImmediate(r));
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const pad = (xs: (ItemStack | null)[]): (ItemStack | null)[] => [...xs, ...Array.from({ length: 36 - xs.length }, () => null)];
const carriedOf = (slots: readonly (ItemStack | null)[], name: string): number => slots.reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

// ---- 1: the walk home's bound ----------------------------------------------------------------------------------------

/** afk-processes.test.ts's PveController on fakes, with the owner's line (`said`). */
function pveRig(home: Vec3) {
  const src0 = new FakeSource();
  const loop = new FakeLoop();
  const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
  const settings = new RuntimeSettings();
  settings.set('mobReflex', false);
  const said: string[] = [];
  const pve = new PveController({
    source: src0,
    world: { entities: new Map<bigint, EntityInfo>(), inventory: new Inventory(() => null, () => 1n), self: { runtimeId: 1n, health: 20 } },
    loop,
    skills: mover,
    home: () => home,
    shelter: () => undefined,
    inactive: () => false,
    options: { guard: { on: false } },
    settings,
    say: (l: string) => void said.push(l),
  });
  src0.emit('start_game', { entity_id: -42n });
  src0.emit('set_health', { health: 20 });
  return { pve, loop, mover, said };
}

describe('Track RF62 (1): a job\'s walk home has the idle walk\'s bound', () => {
  it(`Realm 2026-12-20: home 20 000 blocks off: no walk, said once with the distance (before: \`food: returning home\` from the demo base)`, async () => {
    const r = pveRig({ x: 0, y: -60, z: 0 });
    r.loop.pos = { x: 20_000.5, y: -60, z: -380.5 };
    // (not awaited: on the old source the walk never ends on the fake)
    let a: { ok: boolean; reason?: string } | undefined;
    void r.pve.returnHome('food').then((x) => (a = x as typeof a));
    void r.pve.returnHome('eggs');
    await tick();
    expect(r.mover.gotos).toHaveLength(0);
    expect(a).toMatchObject({ ok: false, reason: 'far: 20004 blocks from home, more than 256 to walk' });
    expect(r.said).toEqual(['home is 20004 blocks off, too far to walk (more than 256): staying here; !home go walks there']);
    // within the bound the walk goes, and the next far trip is said again
    r.loop.pos = { x: 100.5, y: -60, z: 0.5 };
    void r.pve.returnHome('food');
    await tick();
    expect(r.mover.gotos).toHaveLength(1);
  });

  it('a caller\'s own bound (the trip home after a respawn, decision 0168) stands and says nothing', async () => {
    const r = pveRig({ x: 0, y: -60, z: 0 });
    r.loop.pos = { x: 600.5, y: -60, z: 0.5 };
    void r.pve.returnHome('respawn', { walkMax: 1000 });
    await tick();
    expect(r.mover.gotos).toHaveLength(1);
    expect(r.said).toEqual([]);
    expect(JOB_HOME_MAX).toBe(256);
    expect(homeTooFarLine(300, 256, 'no elytra')).toBe('home is 300 blocks off, too far to walk (more than 256); no flight (no elytra): staying here; !home go walks there');
  });

  it('the trips home by flight: past the bound a declined flight is no walk either, said by the controller', () => {
    const s = src('chat/commands-fly.ts');
    expect(s).toMatch(/const walkMax = opts\.walkMax \?\? JOB_HOME_MAX;/);
    expect(s).toMatch(/if \(opts\.walkMax === undefined\) pve\.homeTooFar\(why, homeFar, walkMax, no\);/);
  });

  it('`!eggs` and `!breed` hand the job\'s start to the walk home (no walk home after a job started far out)', async () => {
    const froms: (Vec3 | undefined)[] = [];
    const d = {
      picker: { pick: async () => ({ ok: true, reason: 'done', picked: { egg: 2 }, seen: 2, left: 0, pens: 0, ms: 10 }), targets: () => [] },
      position: () => ({ x: 20_100.5, y: 64, z: -380.5 }),
      home: () => ({ x: 0, y: 64, z: 0 }),
      inventory: { slots: [] }, // (Track RF64: the job counts the eggs that came in by the world)
      afterJob: (from?: Vec3) => void froms.push(from),
    } as unknown as EggsDeps;
    const p = new EggsProcess(d, 16);
    p.start();
    await p.result;
    await tick();
    expect(froms).toEqual([{ x: 20_100.5, y: 64, z: -380.5 }]);
    const fromB: (Vec3 | undefined)[] = [];
    const breeder = { current: undefined, breed: async () => ({ ok: true, reason: 'done', kind: 'cow', fed: 2, pairs: 1, babies: 1, refused: 0, ms: 10, used: { wheat: 2 } }) };
    const b = new BreedProcess({ breeder, cancel: () => {}, position: () => ({ x: 20_000.5, y: 64, z: 0.5 }), afterJob: (f?: Vec3) => void fromB.push(f) } as unknown as FoodDeps, { kind: 'cow', pairs: 1, center: { x: 20_000, y: 64, z: 0 }, radius: 16 });
    b.start();
    await b.result;
    await tick();
    expect(fromB).toEqual([{ x: 20_000.5, y: 64, z: 0.5 }]);
    // the commands walk home only from within HOME_RETURN_NEAR of it
    expect(HOME_RETURN_NEAR).toBe(64);
    expect(src('chat/commands-shear.ts')).toMatch(/afterJob: \(from\) => \{[^}]*HOME_RETURN_NEAR/);
    expect(src('chat/commands-food.ts')).toMatch(/HOME_RETURN_NEAR/);
  });
});

// ---- 2, 4, 6: the cook ------------------------------------------------------------------------------------------------

/** a cooker that cooks at once with the coal carried (1 a 8 items); `ok` says where it may (the others hold another's things). */
function cookerAt(slots: (ItemStack | null)[], calls: string[], o: { ok?: (p: Vec3) => boolean; free?: Vec3; block?: string } = {}) {
  return {
    phase: 'idle',
    canCook: () => rawFoodCounts(slots).size > 0 && carriedOf(slots, 'coal') > 0,
    furnaces: () => [],
    cook: async (c: CookOptions): Promise<CookResult> => {
      const at = c.only ?? c.prefer ?? o.free;
      calls.push(`cook ${at ? key(at) : 'none'}${c.only ? ' only' : ''}${c.skipForeign ? ' skipForeign' : ''}${c.nearWalk ? ' nearWalk' : ''}${c.near !== undefined ? ` near ${c.near}` : ''}`);
      if (!at) return { ok: false, reason: 'no_furnace_near', cooked: {}, fuel: {}, ticks: 0 };
      if (o.ok && !o.ok(at)) return { ok: false, reason: 'furnace_busy', cooked: {}, fuel: {}, ticks: 0, put: 0 };
      const n = carriedOf(slots, 'beef');
      const coal = Math.ceil(n / 8);
      if (carriedOf(slots, 'coal') < coal) return { ok: false, reason: 'no_fuel', cooked: {}, fuel: {}, ticks: 0, put: 0, furnace: at, block: o.block ?? 'smoker' };
      for (let i = 0; i < slots.length; i++) if (slots[i]?.name === 'beef') slots[i] = null;
      const ci = slots.findIndex((s) => s?.name === 'coal');
      slots[ci] = slots[ci]!.count > coal ? { ...slots[ci]!, count: slots[ci]!.count - coal } : null;
      slots[slots.findIndex((s) => !s)] = item('cooked_beef', n);
      return { ok: true, reason: 'done', cooked: { cooked_beef: n }, fuel: { coal }, ticks: n * 100, put: n, furnace: at, block: o.block ?? 'smoker' };
    },
  };
}

const OWN = { x: 6, y: -60, z: 0 };
/** the smelter's one-cooker step: `placed` the result of setting one down (it lands in `into`), the calls logged. */
function smelterOf(calls: string[], placed: 'ok' | 'no_spot' | 'no_furnace_item' = 'ok') {
  return {
    plan: () => (calls.push('plan'), undefined),
    standing: (c: SplitCooker) => calls.includes(`placed ${key(c.p)}`),
    placeOne: async (into: SplitCooker[], _c: () => boolean, names?: readonly string[]) => {
      calls.push(`placeOne ${names?.join(',') ?? '-'}`);
      if (placed !== 'ok') return { r: { ok: false, reason: placed }, crafted: false };
      into.push({ p: OWN, block: 'smoker' });
      calls.push(`placed ${key(OWN)}`);
      return { r: { ok: true, pos: OWN, walked: false }, crafted: false };
    },
    pickUp: async (into: SplitCooker[]) => (calls.push(`pickUp ${into.length}`), { picked: into.length, kept: 0, left: [] }),
  } as unknown as Smelter;
}

function cookJob(slots: (ItemStack | null)[], calls: string[], o: { placed?: 'ok' | 'no_spot' | 'no_furnace_item'; own?: Vec3; place?: boolean; free?: Vec3 } = {}) {
  const d: SmeltDeps = {
    cooker: cookerAt(slots, calls, { ...(o.free ? { free: o.free } : {}) }),
    smelter: smelterOf(calls, o.placed),
    placeFurnace: async () => (calls.push('placeFurnace'), { ok: true, pos: { x: 1, y: -60, z: 1 }, walked: false, already: false }),
    furnacesCarried: () => 0,
    slots: () => slots,
    cancel: () => undefined,
    ...(o.own ? { ownCooker: () => o.own } : {}),
  };
  const job = new SmeltJob({ kind: 'smelt', inputs: rawFoodCounts, split: true, cook: { place: o.place ?? true } });
  return { job, d };
}

describe('Track RF62 (2): the cook near home uses the smelter\'s cooker rules', () => {
  it('Realm 2026-12-20: no cooker of its own standing: a smoker set down by the split\'s rules, cooked in alone and picked up (before: a furnace set down in the house and left)', async () => {
    const slots = pad([item('beef', 8), item('coal', 4)]);
    const calls: string[] = [];
    const { job, d } = cookJob(slots, calls);
    await job.run(d, never);
    const r = job.result();
    expect(calls.filter((c) => !c.startsWith('placed'))).toEqual(['plan', 'placeOne beef', `cook ${key(OWN)} only`, 'pickUp 1']);
    expect(calls).not.toContain('placeFurnace');
    expect(r).toMatchObject({ ok: true, cook: { cooked: { cooked_beef: 8 } }, pickUp: { picked: 1 } });
    expect(smeltLine(r, true)).toBe('cooked 8 cooked_beef in the smoker at 6 -60 0 (40 s, fuel 1 coal); smoker placed at 6 -60 0 and picked up again');
  });

  it('a cooker of its own standing near home (one it set down before, a stocked smoker): used, nothing set down', async () => {
    const slots = pad([item('beef', 8), item('coal', 4)]);
    const calls: string[] = [];
    const mine = { x: -3, y: -60, z: 2 };
    const { job, d } = cookJob(slots, calls, { own: mine });
    await job.run(d, never);
    expect(calls.filter((c) => c.startsWith('placeOne') || c === 'placeFurnace')).toEqual([]);
    expect(calls).toContain(`cook ${key(mine)} only`);
    expect(job.result()).toMatchObject({ ok: true, cook: { cooked: { cooked_beef: 8 } } });
  });

  it('no fuel carried (and none came out of the home chests): nothing set down, the fuel it lacks said (before: a furnace set down, then `no fuel`)', async () => {
    const slots = pad([item('beef', 8)]);
    const calls: string[] = [];
    const { job, d } = cookJob(slots, calls);
    await job.run(d, never);
    const r = job.result();
    expect(calls.filter((c) => c.startsWith('placeOne') || c === 'placeFurnace' || c.startsWith('cook'))).toEqual([]);
    expect(r.reason).toBe('no_fuel');
    expect(smeltLine(r, true)).toMatch(/^cook: no fuel for 8 beef: 1 coal or charcoal .* wanted; none carried/);
    expect(fuelCarried(pad([item('beef', 8), item('coal', 2), item('oak_planks', 4)]))).toBe(16 + 6); // (items smelted: coal 8 each, planks 1.5)
  });

  it('no spot for one of its own (the home inside the owner\'s house): no cooker set down by the old rule; a free cooker near home, the others\' left alone, and the why said', async () => {
    const slots = pad([item('beef', 8), item('coal', 4)]);
    const calls: string[] = [];
    const free = { x: 9, y: -60, z: 3 };
    const { job, d } = cookJob(slots, calls, { placed: 'no_spot', free });
    await job.run(d, never);
    const r = job.result();
    expect(calls).not.toContain('placeFurnace');
    expect(calls).toContain(`cook ${key(free)} skipForeign nearWalk`);
    expect(r).toMatchObject({ ok: true, ownWhy: ownWhyWords({ ok: false, reason: 'no_spot' }) });
    expect(smeltLine(r, true)).toBe(`cooked 8 cooked_beef in the smoker at 9 -60 3 (40 s, fuel 1 coal) (${ownWhyWords({ ok: false, reason: 'no_spot' })})`);
    // cookFurnace off: none set down at all
    const off = cookJob(pad([item('beef', 8), item('coal', 4)]), (calls.length = 0, calls), { place: false, free });
    await off.job.run(off.d, never);
    expect(calls.filter((c) => c.startsWith('placeOne') || c === 'placeFurnace' || c === 'plan')).toEqual([]);
    expect(off.job.result().ownWhy).toBe('no furnace or smoker of mine standing near home, and cookFurnace is off');
  });

  it('the food job near home runs its cook as that smelt; away from home (past JOB_HOME_MAX) a cooker near the bot only, nothing set down', async () => {
    const slots = pad([item('beef', 8), item('coal', 4)]);
    const calls: string[] = [];
    const run: SmeltCookRun = {
      run: async () => (calls.push('smeltCook run'), true),
      result: () => ({ cook: { ok: true, reason: 'done', cooked: { cooked_beef: 8 }, fuel: { coal: 1 }, ticks: 800, furnace: OWN, block: 'smoker' }, line: 'cooked 8 cooked_beef in the smoker at 6 -60 0 (40 s, fuel 1 coal); smoker placed at 6 -60 0 and picked up again' }),
      line: () => 'cooking 8 beef',
    };
    const deps = {
      cooker: cookerAt(slots, calls, { free: { x: 2, y: -60, z: 0 } }),
      inventory: { slots },
      settings: new RuntimeSettings(),
      ensureFurnace: async () => void calls.push('ensureFurnace'),
      smeltCook: (o: { typed: boolean }) => (calls.push(`smeltCook typed=${o.typed}`), run),
      position: () => ({ x: 0.5, y: -60, z: 0.5 }),
    } as unknown as FoodDeps;
    const job = new FoodJob(0, { hunt: false, cook: true });
    expect(await job.run(deps, never)).toBe(true);
    expect(calls).toEqual(['smeltCook typed=true', 'smeltCook run']);
    const r = job.result();
    expect(r).toMatchObject({ ok: true, cook: { cooked: { cooked_beef: 8 } } });
    expect(cookEndLine(r, 64)).toMatch(/^cooked 8 cooked_beef in the smoker at 6 -60 0 \(40 s, fuel 1 coal\); smoker placed at 6 -60 0 and picked up again; food carried 64 points$/);
    // away: no smelt, no furnace set down, a cooker near the bot with others' left alone
    calls.length = 0;
    const away = new FoodJob(0, { hunt: false, cook: true, away: true });
    expect(await away.run(deps, never)).toBe(true);
    expect(calls).toEqual(['cook 2,-60,0 skipForeign nearWalk near 32']);
  });
});

describe('Track RF62 (4): others\' cookers are no search', () => {
  it('the cook leaves the rest alone after COOK_FOREIGN_MAX holding another\'s things, skips those seen before and walks near walks with no digging', () => {
    expect(cook.COOK_FOREIGN_MAX).toBe(2);
    const s = src('skills/food/cook.ts');
    expect(s).toMatch(/o\.skipForeign/);
    expect(s).toMatch(/maxWay: nearWay\(/);
    expect(s).toMatch(/digWay: false/);
    expect(s).toMatch(/hold things that are not mine: the other/);
  });
});

describe('Track RF62 (6): `!cook` runs as a smelt, split over its own cookers', () => {
  it('the cook\'s smelt is a split one (smokers first by SM2\'s plan) and its plan words carry the estimate', () => {
    const s = src('chat/commands-smelt.ts');
    const cookSrc = s.slice(s.indexOf('food.d.smeltCook = '), s.indexOf('food.d.fuelHome = '));
    expect(cookSrc).toMatch(/kind: 'smelt'/);
    expect(cookSrc).toMatch(/split: true/);
    expect(cookSrc).toMatch(/cook: \{ place: /);
    const plan = s.slice(s.indexOf('food.d.cookPlan = '), s.indexOf('food.d.cookPlan = ') + 1500);
    expect(plan).toMatch(/smeltEta/);
    expect(src('chat/commands-food.ts')).toMatch(/cookPlan\?\.\(\)/);
  });
});

// ---- 5: the cook's fuel kept from the unload ----------------------------------------------------------------------------

describe('Track RF62 (5): the idle unload keeps a cook\'s few coal', () => {
  it('cookFuelKeep: one coal for 8 raw items, at most 4, charcoal for the rest; none with no raw food', () => {
    expect([...cookFuelKeep(pad([item('beef', 20), item('coal', 30)]))]).toEqual([['coal', 3]]);
    expect([...cookFuelKeep(pad([item('beef', 64), item('porkchop', 64), item('coal', 30)]))]).toEqual([['coal', 4]]);
    expect([...cookFuelKeep(pad([item('beef', 20), item('coal', 1), item('charcoal', 9)]))]).toEqual([['coal', 1], ['charcoal', 2]]);
    expect(cookFuelKeep(pad([item('coal', 30)])).size).toBe(0);
  });

  it('Realm 2026-12-20: 20 raw beef and 30 coal carried: the unload stores 27 coal and keeps 3 (before: all the coal stored, the cook then said no fuel)', async () => {
    const inv = pad([item('beef', 20), item('coal', 30), item('oak_log', 12)]);
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('coal', 5)] }, '5,0,0': { kind: 'chest', items: [item('oak_log', 5)] } }, inv, cookFuelKept: () => cookFuelKeep(inv) });
    await h.logistics.scan(never);
    const rep = await h.logistics.unload(never);
    expect(carriedOf(h.inv, 'coal')).toBe(3);
    expect(unloadLine(rep)).toMatch(/kept .*3 coal/);
    expect(src('chat/commands-home.ts')).toMatch(/cookFuelKept: \(\) => cookFuelKeep\(world\.inventory\.slots\)/);
  });
});

// ---- 3: the fishing stand ----------------------------------------------------------------------------------------------

describe('Track RF62 (3): `!fish` ranks its stands by a walk plan', () => {
  const stand = (x: number, z: number): FishSpot => ({ stand: { x, y: 64, z }, water: { x, y: 63, z: z + 4 } });

  it('Realm 2026-12-20: the nearest stand (a planter inside the owner\'s trapdoors) has no way to it: the next one by walk is chosen', async () => {
    const me = { x: 0.5, y: 64, z: 0.5 };
    const probed: string[] = [];
    const cands = [stand(2, 0), stand(8, 0), stand(-14, 0), stand(30, 0)];
    const walks = new Map([['8,64,0', 9], ['-14,64,0', 15], ['30,64,0', 31]]);
    const r = await rankStands(cands, me, async (p) => (probed.push(key(p)), walks.get(key(p))));
    expect(r.best?.stand).toEqual({ x: 8, y: 64, z: 0 });
    expect(r.best?.walk).toBe(9);
    expect(r.none).toEqual([{ x: 2, y: 64, z: 0 }]);
    // the stand 30 off is not probed: no walk to it can be shorter than 9
    expect(probed).toEqual(['2,64,0', '8,64,0']);
  });

  it('findFishSpots: several stands of one search, nearest first, the first the same as findFishSpot\'s', () => {
    const W = { liquid: 'water' as const, floor: false, boxes: [], danger: false };
    const A = { liquid: undefined, floor: false, boxes: [], danger: false };
    const S = { liquid: undefined, floor: true, boxes: [[0, 0, 0, 1, 1, 1]], danger: false };
    const cells = ((x: number, y: number, z: number) => (z >= 3 && z <= 12 && Math.abs(x) <= 8 && y >= -2 && y <= -1 ? W : y < 0 ? S : A)) as unknown as FishCells;
    const one = findFishSpot(cells, { x: 0.5, y: 0, z: 0.5 }, 32)!;
    const many = findFishSpots(cells, { x: 0.5, y: 0, z: 0.5 }, 32, 8, undefined, 6);
    expect(many.length).toBeGreaterThan(1);
    expect(many[0]!.stand).toEqual(one.stand);
    const d = (s: FishSpot) => Math.hypot(s.stand.x + 0.5 - 0.5, s.stand.z + 0.5 - 0.5);
    for (let i = 1; i < many.length; i++) expect(d(many[i]!)).toBeGreaterThanOrEqual(d(many[i - 1]!) - 1e-9);
  });

  it('a walk to the chosen stand fails: the stand is left for the session and the next one fished from; the end line\'s time counts the walks (before: `0 catches in 0 s` after 33 s)', async () => {
    const inv = { slots: new Array<ItemStack | null>(36).fill(null), selected: 0 };
    inv.slots[0] = { ...item('fishing_rod', 1), damage: 10 };
    let at: Vec3 = { x: 0, y: 64, z: 0 };
    let now = 0;
    const unreached: Vec3[] = [];
    const logs: string[] = [];
    const deps: FishJobDeps = {
      cast: async () => {
        now += 5000;
        inv.slots[5] = item('cod', (inv.slots[5]?.count ?? 0) + 1);
        return { bite: true, ms: 4000 };
      },
      inventory: inv,
      spot: (skip) => {
        now += 200; // (the probes)
        for (const x of [2, 6, 10]) {
          const p = { x, y: 64, z: 0 };
          if (!skip?.(p)) return { stand: p, water: { x, y: 63, z: 5 } };
        }
        return 'no open water within 32 blocks a cast reaches';
      },
      unreached: (p) => void unreached.push(p),
      walkTo: async (p) => {
        now += 15_000;
        if (p.x === 2) return 'could not walk to the stand at 2 64 0 (no way found)';
        at = p;
        return undefined;
      },
      rodInHand: async () => 0,
      wearLimit: () => 5,
      position: () => ({ x: at.x + 0.5, y: 64, z: at.z + 0.5 }),
      waitTicks: async () => undefined,
      log: { info: (m: string) => void logs.push(m), debug: () => undefined, warn: () => undefined, error: () => undefined },
      now: () => now,
    };
    const job = new FishJob({ n: 2, cook: false });
    expect(await job.run(deps, never)).toBe(true);
    expect(job.why).toBe('done');
    expect(job.catches).toBe(2);
    expect(job.spot?.stand).toEqual({ x: 6, y: 64, z: 0 });
    expect(unreached).toEqual([{ x: 2, y: 64, z: 0 }]);
    expect(logs).toContain('fish: no walk to the stand at 2 64 0 (could not walk to the stand at 2 64 0 (no way found)): on to the stand at 6 64 0');
    // 2 looks, 2 walks of 15 s, 2 casts of 5 s: 40.4 s
    expect(job.endLine()).toMatch(/^fish: done: 2 catches in 40 s /);
  });

  it('the start line names the stand and the water apart (before: `at the water 5 blocks off`, the water being the stand)', () => {
    expect(fishFromWords({ stand: { x: 12, y: -60, z: 1 }, water: { x: 12, y: -61, z: 7 }, walk: 5 }, { x: 12.5, y: -60, z: 6.5 })).toBe('from the stand at 12 -60 1 (5 blocks of walk), casting to 12 -61 7');
    expect(fishFromWords({ stand: { x: 12, y: -60, z: 1 }, water: { x: 12, y: -61, z: 7 } }, { x: 12.5, y: -60, z: 1.5 })).toBe('from here, casting to 12 -61 7');
  });

  it('the command ranks by a bounded plan with no digging and walks there with no digging', () => {
    const s = src('chat/commands-fish.ts');
    expect(s).toMatch(/rankStands\(/);
    expect(s).toMatch(/goto\(\{ type: 'block', p: stand \}, \{ allowBreak: false, digWay: false, maxWay: nearWay\(/);
  });
});

// ---- 7: the quarry's shovel ----------------------------------------------------------------------------------------------

describe('Track RF62 (7): a quarry of many dirt cells gets a shovel first', () => {
  const blocks = (f: (p: Vec3) => string) => (p: Vec3): BlockInfo => blockInfoOf(f(p));

  it('Realm 2026-12-20: 71 dirt cells dug by hand with only a worn shovel: the cells are counted, a usable shovel looked for, the estimate said', () => {
    const box = { min: { x: 0, y: 60, z: 0 }, max: { x: 5, y: 62, z: 5 } };
    const c = quarryCells(box, blocks((p) => (p.y === 62 ? 'air' : p.y === 61 ? 'dirt' : (p.x + p.z) % 2 ? 'stone' : 'gravel')));
    expect(c).toEqual({ cells: 72, shovel: 36 + 18 });
    expect(c.shovel).toBeGreaterThanOrEqual(QUARRY_SHOVEL_MIN);
    const ok = (st: ItemStack): boolean => 250 - (st.damage ?? 0) > 10;
    expect(hasShovel(pad([{ ...item('iron_shovel', 1), damage: 240 }]), ok)).toBe(false);
    expect(hasShovel(pad([{ ...item('stone_shovel', 1), damage: 3 }]), ok)).toBe(true);
    expect(hasShovel(pad([item('iron_pickaxe', 1)]), ok)).toBe(false);
    expect(quarryEta(c, true)).toBe('about 69 s');
    expect(quarryEta(c, false)).toBe('about 2 min'); // (54 cells by hand, 1.35 s each: 90 s)
  });

  it('the shovel step runs before the first dig, its line said; a pause in it runs it again', async () => {
    const order: string[] = [];
    const job = {
      spec: { kind: 'quarry', box: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }, start: { x: 0, y: 0, z: 0 }, keep: [] },
      stats: { dug: 0, skipped: new Set(), dugBy: {} },
      start: () => (order.push('start'), new Promise(() => undefined)),
      resume: () => order.push('resume'),
      summary: () => 'quarry',
      throwawayShort: () => 0,
      dugNames: () => [],
    } as unknown as QuarryJob;
    const p = new QuarryProcess(job);
    const notes: string[] = [];
    p.note = (l) => void notes.push(l);
    p.prep = async () => (order.push('prep'), 'quarry: an iron_shovel out of the chests at home for its 54 dirt and gravel cells');
    p.start();
    await tick();
    await tick();
    expect(order).toEqual(['prep', 'start']);
    expect(notes).toEqual(['quarry: an iron_shovel out of the chests at home for its 54 dirt and gravel cells']);
    const cmd = src('chat/commands-quarry.ts');
    expect(cmd).toMatch(/p\.prep = \(cancelled\) => shovelStep\(/);
  });

  it('a stop or a pause in the step before the first dig cancels its walk (before: it walked on to the chest)', async () => {
    for (const end of ['stop', 'pause'] as const) {
      const job = { spec: { kind: 'quarry' }, stats: { dug: 0, skipped: new Set() }, start: () => new Promise(() => undefined), stop: () => undefined, pause: () => undefined, summary: () => 'quarry', throwawayShort: () => 0 } as unknown as QuarryJob;
      const p = new QuarryProcess(job);
      let cancels = 0;
      p.prep = () => new Promise(() => undefined);
      p.cancelPrep = () => void cancels++;
      p.start();
      await tick();
      if (end === 'stop') p.stop('stopped');
      else p.pause();
      expect(cancels, end).toBeGreaterThan(0);
    }
    expect(src('chat/commands-quarry.ts')).toMatch(/p\.cancelPrep = \(\) => mob\.skills\.cancel\(\)/);
  });

  it('the end line counts the cells dug by block (`[cells: 41 dirt, ...]`, before `[41 dirt, ...]` read as items)', () => {
    const job = { stats: { dugBy: { dirt: 41, stone: 9 }, startedAt: Date.now() }, summary: () => 'quarry 6x6x3: 50 dug' } as unknown as QuarryJob;
    expect(quarryEndLine(job, 'done')).toMatch(/^quarry 6x6x3: 50 dug done in \d+ s \[cells: 41 dirt, 9 stone\]$/);
  });
});

// ---- 8: `!craft`'s missing materials -----------------------------------------------------------------------------------

describe('Track RF62 (8): `!craft` names the real missing input', () => {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/crafting-data-iron-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
  const recipes = new RecipeIndex((id) => fx.items[String(id)]);
  recipes.handle(fx);
  const empty = pad([]);

  it('Realm 2026-12-20: `!craft bucket 1` with no iron: 3 iron_ingot named first, the ingots at home said (before: `no oak_log ... 1 iron_block missing; ... 9 iron_ingot first`)', () => {
    const was = planChain(recipes, [{ item: 'bucket', n: 1 }], empty, {});
    expect(was.missing.map((m) => m.item)).toContain('iron_block'); // (the plan with no raw rule, as before)
    const c = planChain(recipes, [{ item: 'bucket', n: 1 }], empty, { raw: craftRaw('bucket') });
    expect(c.missing).toEqual(expect.arrayContaining([{ item: 'iron_ingot', n: 3 }]));
    expect(c.missing.map((m) => m.item)).not.toContain('iron_block');
    expect(c.steps.map((s) => s.item)).not.toContain('iron_ingot');
    expect(missingLine('bucket', c, undefined, false, new Map([['iron_ingot', 40]]))).toBe('craft: no iron_ingot for bucket (3 iron_ingot, 1 oak_log missing; it would craft 4 oak_planks, 1 crafting_table first; 40 iron_ingot at home: !craft there takes them)');
  });

  it('craftRaw: a storage block or nugget is no raw material unless it is what is crafted from', () => {
    expect(craftRaw('bucket')('iron_block')).toBe(false);
    expect(craftRaw('bucket')('iron_nugget')).toBe(false);
    expect(craftRaw('bucket')('iron_ingot')).toBe(true);
    expect(craftRaw('iron_ingot')('iron_block')).toBe(true); // (`!craft iron_ingot` unpacks a block)
    const c = planChain(recipes, [{ item: 'iron_ingot', n: 3 }], empty, { raw: craftRaw('iron_ingot') });
    expect(c.missing).toEqual([{ item: 'iron_block', n: 1 }]);
  });

  it('at home with the missing materials loose in the chests: taken out first, then crafted', () => {
    const s = src('chat/commands-craft.ts');
    expect(s).toMatch(/out of the chests at home\$\{c\.steps\.length > 1/);
    expect(s).toMatch(/new CraftProcess\(runner, \{ kind: 'craft', item: a\.item, n: a\.n, fetch \}/);
    expect(s).toMatch(/raw: craftRaw\(item\)/);
  });
});

// ---- 9: the lows ----------------------------------------------------------------------------------------------------------

describe('Track RF62 (9): shorter or truer lines', () => {
  it('explore: the cells seen already are said (`0 cells visited` with no why before)', () => {
    const fake = { stats: { visited: 11, covered: 794, cells: 805, water: 0, lava: 0, unreachable: 0, newColumns: 3, ores: 0, forests: 1, herds: 0, containers: 0, startedAt: 0, finishedAt: 5000, path: [] }, opts: { radius: 256 }, now: () => 5000 };
    expect(Explorer.prototype.summary.call(fake as unknown as Explorer)).toMatch(/^explore r=256: 11 cells visited \(794 of 805 seen already \(cached before or seen from the cells visited\)\), 3 new chunks cached/);
  });

  it('!light: the short end line keeps the end (`no dark spawn spot left`), the start line has its estimate', () => {
    const line = 'light: round 12 40 -9 r 16: done: placed 7 torches in 44 s, no dark spawn spot left';
    expect(lightShort(line, 'round 12 40 -9 r 16')).toBe('light: done: placed 7 torches in 44 s, no dark spawn spot left');
    expect(lightEta(7)).toBe('about 42 s');
    expect(src('chat/commands-light.ts')).toMatch(/end: lightShort\(/);
  });

  it('!shear with no shears: the refusal before any start line, the home chests\' shears said out of reach', () => {
    expect(noShearsWords(false, 2)).toBe('no shears carried or in my boxes (2 in the chests at home, out of reach from here: !get shears there) and no 2 iron ingots to make some');
    expect(noShearsWords(false)).toBe('no shears (carried, in my boxes or at home) and no 2 iron ingots to make some');
    const s = src('chat/commands-shear.ts');
    expect(s.indexOf('reply(`shear: ${noShearsWords(')).toBeGreaterThan(0);
    expect(s.indexOf('reply(`shear: ${noShearsWords(')).toBeLessThan(s.indexOf('reply(c.targets.length ? `shearing '));
    expect(s).toMatch(/end: `shear: \$\{r\.short\}`/);
  });

  it('junk is never thrown under a built roof: the nearest open cell by walk', () => {
    const blocks = new Map<string, BlockInfo>();
    const at = (p: Vec3): BlockInfo => blocks.get(key(p)) ?? blockInfoOf(p.y < 0 ? 'grass_block' : 'air');
    // a house 7 x 7 of planks, its roof at y 4, its door open at x 3
    for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) blocks.set(key({ x, y: 4, z }), blockInfoOf('oak_planks'));
    for (let y = 0; y <= 3; y++)
      for (let i = -3; i <= 3; i++) {
        for (const p of [{ x: -3, y, z: i }, { x: i, y, z: -3 }, { x: i, y, z: 3 }]) blocks.set(key(p), blockInfoOf('oak_planks'));
        if (!(i === 0 && y <= 1)) blocks.set(key({ x: 3, y, z: i }), blockInfoOf('oak_planks'));
      }
    expect(underBuiltRoof(at, { x: 0.5, y: 0, z: 0.5 })).toBe(true);
    expect(underBuiltRoof(at, { x: 10.5, y: 0, z: 0.5 })).toBe(false);
    const out = outdoorSpot(at, { x: 0.5, y: 0, z: 0.5 })!;
    expect(out).toBeDefined();
    expect(out.x).toBeGreaterThanOrEqual(6); // 2 off the roof's edge (x 3) too
    expect(OUTDOOR_STEPS).toBe(32);
    expect(src('chat/commands-home.ts')).toMatch(/underBuiltRoof\(/);
  });

  it('the pen step\'s block is pressed for after its dig, kept as litter only when it is not picked up', () => {
    const s = src('skills/food/cross.ts');
    expect(s).toMatch(/const picked = dug && !cancelled\(\) \? await pressForDrop\(d, start, item, cancelled(, before)?\) : false;/); // (Track RF63: the drop by its entity)
  });
});
