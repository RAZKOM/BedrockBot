/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF63 (Realm check 59), the leftovers:
//   1 a pen chicken died at night by a pen job and no line said how: an animal's death near the bot is logged with what the
//     bot knows of it; an archer shooting at the bot during a pen job is fought as with no walk (its misses fly into the
//     pen); the bow follows a miss until it comes down; a pickup a pen job did not look for is said.
//   2 the quarry's shovel is decided before its start line, the dirt by hand said with its why; one crafted between two
//     layers from what the box gave.
//   3 the lows: `!cook`'s plan with the fuel it takes from home, the cookers taken out of the home chests put back,
//     `!fish`'s time with its cook, the scan's game line why first, `!explore`'s cells and the area's marks, `!light`'s
//     torches counted by the world, the pen step's own drop told by its entity, an owner command before a guard pickup,
//     the quarry's game line, an item home stocks stored, not thrown as junk.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { exploreShort } from '../../src/chat/commands-explore.ts';
import { scanLine, scanShutShort, scanShort } from '../../src/chat/commands-home.ts';
import { noShovelWhy, quarryShort } from '../../src/chat/commands-quarry.ts';
import { homeFuelTake } from '../../src/chat/commands-smelt.ts';
import { CHAT_END_BYTES, wireSize } from '../../src/chat/style.ts';
import { PlacedBlocks } from '../../src/skills/items/placed.ts';
import { aimAt, ARROW_MODEL, arrowPath, bystander, MISS_DROP, OVERSHOOT } from '../../src/skills/combat/bow.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import { PEN_JOBS, penArcher, pickThreat, type TargetingHost } from '../../src/skills/combat/targeting.ts';
import { Explorer } from '../../src/skills/explore/explorer.ts';
import { FishJob, type FishJobDeps } from '../../src/skills/fish/job.ts';
import { stepLitter, stepOver, stepSpots } from '../../src/skills/food/cross.ts';
import type { Pen } from '../../src/skills/food/pen.ts';
import { Smelter, withFuel } from '../../src/skills/food/smelter.ts';
import type { ScanReport } from '../../src/skills/home/logistics.ts';
import { planUnload, type UnloadSlot } from '../../src/skills/home/unloader.ts';
import { homeStocks, JUNK_STOCKED, junkOf } from '../../src/skills/inventory/junk.ts';
import { pickupLevel } from '../../src/skills/inventory/thrown.ts';
import { placedByWorld } from '../../src/skills/light/job.ts';
import type { QuarryJob } from '../../src/skills/mine/quarry.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { silentLogger, type Logger } from '../../src/log.ts';
import { BaseProcess, PRIORITY, ProcessManager } from '../../src/tasks/process/manager.ts';
import { animalDeathLine, ANIMAL_DEATH_R } from '../../src/tasks/pve.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeSource, mob } from './skills/pve-fakes.ts';

const never = () => false;
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const stack = (name: string, count: number): ItemStack => ({ name, count, networkId: 1, metadata: 0 });
const pad = (xs: (ItemStack | null)[]): (ItemStack | null)[] => [...xs, ...Array.from({ length: 36 - xs.length }, () => null)];
const carriedOf = (slots: readonly (ItemStack | null)[], name: string): number => slots.reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);
const give = (slots: (ItemStack | null)[], name: string, n: number): void => {
  const i = slots.findIndex((s) => s?.name === name);
  if (i >= 0) slots[i] = stack(name, slots[i]!.count + n);
  else slots[slots.findIndex((s) => !s)] = stack(name, n);
};
const takeSome = (slots: (ItemStack | null)[], name: string, n: number): number => {
  let left = n;
  for (let i = 0; i < slots.length && left > 0; i++) {
    const s = slots[i];
    if (s?.name !== name) continue;
    const k = Math.min(left, s.count);
    slots[i] = s.count - k > 0 ? stack(name, s.count - k) : null;
    left -= k;
  }
  return n - left;
};
const ent = (rid: number, type: string, pos: Vec3, extra: Partial<EntityInfo> = {}): EntityInfo => ({ runtimeId: BigInt(rid), uniqueId: BigInt(rid), type: `minecraft:${type}`, pos, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0, ...extra });
function logger(lines: string[]): Logger {
  const push = (m: string): void => void lines.push(m);
  return { info: push, warn: push, debug: () => undefined, error: push };
}

// ---- 1: the pen chicken's death ---------------------------------------------------------------------------------------

describe('Track RF63 (1): an animal\'s death near the bot is logged; the pen\'s archer fought; the miss followed down', () => {
  it('Realm 2026-12-20: a pen chicken died and no line said how: the tracker tells of a death once, with its last hurt and the server\'s cause', () => {
    const s0 = new FakeSource();
    let now = 1000;
    const ents = new Map<bigint, EntityInfo>([[30n, ent(30, 'chicken', { x: 20261.9, y: 95, z: -454.8 })]]);
    const mobs = new MobTracker(s0, { entities: () => ents, selfRuntimeId: () => 1n, selfPos: () => ({ x: 20262, y: 95, z: -460 }), now: () => now });
    const heard: { rid: bigint; cause: number | undefined; at: number | undefined }[] = [];
    mobs.onDeath((rid, st) => void heard.push({ rid, cause: st.lastHurtData, at: st.lastHurtAt }));
    s0.emit('entity_event', { runtime_entity_id: 30n, event_id: 'hurt_animation', data: 3 });
    now = 1400;
    s0.emit('entity_event', { runtime_entity_id: 30n, event_id: 'death_animation', data: 0 });
    s0.emit('entity_event', { runtime_entity_id: 30n, event_id: 'death_animation', data: 0 }); // (sent again: heard once)
    expect(heard).toEqual([{ rid: 30n, cause: 3, at: 1000 }]);
    expect(ANIMAL_DEATH_R).toBeGreaterThanOrEqual(32);
    expect(animalDeathLine({ type: 'minecraft:chicken', rid: 30n, at: { x: 20261.9, y: 95, z: -454.8 }, hurtAgo: 400, cause: 3, nearest: { type: 'minecraft:skeleton', rid: 42n, d: 9.06 }, mine: 'my arrow at phantom #12 1.2 s before' })).toBe(
      'animal: chicken #30 died at 20261 95 -455 (hurt 0.4 s before: projectile; skeleton #42 9.1 off; my arrow at phantom #12 1.2 s before)',
    );
    expect(animalDeathLine({ type: 'minecraft:cow', rid: 5n, at: { x: 0, y: 64, z: 0 } })).toBe('animal: cow #5 died at 0 64 0 (no hostile within 24; no strike or arrow of mine)');
    // the controller listens, passive animals only, its own fight's target at debug
    const pve = src('tasks/pve.ts');
    expect(pve).toMatch(/this\.mobs\.onDeath\(\(rid, st\) => this\.noteAnimalDeath\(rid, st\)\)/);
    expect(pve).toMatch(/classify\(e\.type\) !== 'passive'\) return;/);
  });

  const F = 0;
  function host(walking: string[], hit: boolean, paused = false) {
    const s0 = new FakeSource();
    const me = { x: 0.5, y: F, z: 0.5 };
    const ents = new Map<bigint, EntityInfo>([[8n, mob(8n, 'minecraft:skeleton', { x: -9.5, y: F, z: 0.5 })]]);
    const mobs = new MobTracker(s0, { entities: () => ents, selfRuntimeId: () => 1n, selfPos: () => me });
    s0.emit('start_game', { entity_id: -42n });
    s0.emit('set_health', { health: 20 });
    if (hit) s0.emit('set_entity_data', { runtime_entity_id: 8n, metadata: [{ key: 'target_eid', value: -42n }] });
    const h: TargetingHost = {
      mobs,
      ignore: new Map(),
      d: { world: { entities: ents }, home: () => undefined },
      processes: { userProcesses: () => walking.map((name) => ({ name })), paused },
      guardRadius: 16,
      guardReach: 24,
      guardWhileWalking: 'near',
      pathReach: { lookup: () => ({ ok: true, blocks: 10 }) },
      mover: { nav: { busy: false } },
      log: silentLogger,
      health: () => 20,
      position: () => me,
    } as unknown as TargetingHost;
    return h;
  }

  it('Realm 2026-12-20: a skeleton 10 off shot at the bot inside the pen during `!eggs` and was left alone by the walk rule: during a pen job it is fought', () => {
    expect([...PEN_JOBS].sort()).toEqual(['breed', 'eggs', 'milk', 'shear']);
    const eggs = host(['eggs'], true);
    expect(penArcher(eggs, eggs.d.world.entities.get(8n)!)).toBe(true);
    expect(pickThreat(eggs, eggs.position(), false)?.e.runtimeId).toBe(8n);
    // a walk that is no pen job: the walk rule as before (an archer 10 path blocks off is left alone)
    const walk = host(['goto'], true);
    expect(pickThreat(walk, walk.position(), false)).toBeUndefined();
    // not aiming at the bot, or held by !pause: no exception
    expect(penArcher(host(['eggs'], false), mob(8n, 'minecraft:skeleton', { x: -9.5, y: F, z: 0.5 }))).toBe(false);
    expect(penArcher(host(['eggs'], true, true), mob(8n, 'minecraft:skeleton', { x: -9.5, y: F, z: 0.5 }))).toBe(false);
  });

  it('a miss at a phantom 16 off a little over the eye comes down about 40 blocks out: a chicken there is a bystander (before: the line ended 16 past the aim)', () => {
    const eye = { x: 0.5, y: 1.62, z: 0.5 };
    const aim = aimAt(ARROW_MODEL, eye, { type: 'minecraft:phantom', pos: { x: 0.5, y: 2, z: 16.5 }, vel: { x: 0, y: 0, z: 0 } })!;
    const p = arrowPath(ARROW_MODEL, eye, aim, ARROW_MODEL.speed, undefined);
    const down = p.over.find((q) => q.y < 0.5 && q.y > 0)!;
    expect(down).toBeDefined();
    expect(down.z).toBeGreaterThan(32);
    const o = { self: 1n, target: 9n, threat: (e: EntityInfo) => /phantom|zombie/.test(e.type) };
    expect(bystander([...p.to, ...p.over], [ent(30, 'chicken', { x: 0.7, y: 0, z: down.z })], o)?.type).toBe('minecraft:chicken');
    // the followed miss ends where it has fallen MISS_DROP under its path: not to OVERSHOOT under the ground
    expect(OVERSHOOT).toBe(64);
    const last = p.over.at(-1)!;
    expect(last.y).toBeGreaterThan(Math.min(...p.to.map((q) => q.y)) - MISS_DROP - 1);
  });

  it('a pickup a pen job did not look for is said (before: 2 feathers and a raw chicken came in on `!eggs` with no line)', () => {
    expect(pickupLevel(false, false, 'eggs', 'minecraft:feather')).toBe('info');
    expect(pickupLevel(false, false, 'eggs', 'chicken')).toBe('info');
    expect(pickupLevel(false, false, 'eggs', 'egg')).toBe('debug');
    expect(pickupLevel(false, false, 'shear', 'white_wool')).toBe('debug');
    expect(pickupLevel(false, false, 'breed', 'leather')).toBe('info');
    expect(pickupLevel(false, false, 'light', 'torch')).toBe('debug');
    // a mine or a build picks up its own work of many kinds: debug as before; a collect's pickups the collect counts
    expect(pickupLevel(false, false, 'mine', 'cobblestone')).toBe('debug');
    expect(pickupLevel(false, true, 'eggs', 'feather')).toBe('debug');
    expect(src('skills/survival/index.ts')).toMatch(/pickupLevel\(own, deps\.skills\.status\?\.\(\)\.running === 'collect', this\.jobNow\?\.\(\), e\.item\?\.name\)/);
  });
});

// ---- 2: the quarry's shovel -------------------------------------------------------------------------------------------

describe('Track RF63 (2): the quarry\'s shovel, decided before it is said', () => {
  it('Realm 2026-12-20: no shovel to be had: the start line says the dirt is dug by hand and why (before: `a shovel first`, then none in the same ms)', () => {
    expect(noShovelWhy('far', ['stick'])).toBe('home out of reach; no stick to craft a stone one');
    expect(noShovelWhy('empty', ['cobblestone', 'stick'])).toBe('no plain shovel in the chests at home; no cobblestone or stick to craft a stone one');
    expect(noShovelWhy(undefined, [])).toBe('none to craft');
    const q = src('chat/commands-quarry.ts');
    // the source is decided before the start line, the step only runs what was decided
    expect(q.indexOf('shovelSource(toolOk)')).toBeGreaterThan(0);
    expect(q.indexOf('shovelSource(toolOk)')).toBeLessThan(q.indexOf('const shovelWords'));
    expect(q).toMatch(/: byHand \? `; its \$\{cells\.shovel\} dirt and sand cells by hand \(\$\{byHand\}\)`/);
    expect(q).toMatch(/p\.prep = \(cancelled\) => shovelStep\(cells\.shovel, toolOk, cancelled, src\)/);
  });

  it('a shovel crafted between two layers from what the box gave (a tree\'s logs, the stone\'s cobblestone) while enough dirt cells are left', () => {
    const q = src('chat/commands-quarry.ts');
    expect(q).toMatch(/job\.between = async \(cancelled\) =>/);
    expect(q).toMatch(/if \(left < QUARRY_SHOVEL_MIN\) return;/);
    const m = src('skills/mine/quarry.ts');
    expect(m).toMatch(/if \(this\.between && this\.index < this\.spec\.slices\.length\) \{\n\s+await this\.between\(\(\) => !this\.alive\(e\)\);/);
  });

  it('the game chat\'s end line fits and keeps the cells and the hand (before: `... done in 99 s [cells: 46 dirt...]`)', () => {
    const job = { spec: { label: 'quarry 5x3x5' }, stats: { dug: 73, dugBy: { dirt: 46, grass_block: 25, stone: 2 }, startedAt: Date.now() - 99_000 } } as unknown as QuarryJob;
    const l = quarryShort(job, 'done', true);
    expect(l).toBe('quarry 5x3x5: 73 dug in 99 s (46 dirt, 25 grass_block, 2 stone); dirt by hand');
    expect(wireSize(l)).toBeLessThanOrEqual(CHAT_END_BYTES);
    const failed = { ...job, lastError: 'blocked: lava at 3 60 9' } as unknown as QuarryJob;
    expect(quarryShort(failed, 'failed')).toMatch(/^quarry 5x3x5: 73 dug \(failed\) in 99 s .*; blocked: lava at 3 60 9$/);
    expect(src('chat/commands-quarry.ts')).toMatch(/end: quarryShort\(job, s,/);
  });
});

// ---- 3: the lows ------------------------------------------------------------------------------------------------------

const GROUND = -61;
const FULL = [[0, 0, 0, 1, 1, 1]] as unknown as BlockInfo['boxes'];
const block = (name: string, solid = true): BlockInfo => {
  try {
    return blockInfoOf(solid ? name : 'air');
  } catch {
    return { name, stateId: -1, states: {}, hardness: 1, solid, boxes: solid ? FULL : [] };
  }
};
const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;

/** rf57's flat home rig, the cookers dug and picked up, and a putBack into the home chests. */
function smelterAt(slots: (ItemStack | null)[], homeCookers: Map<string, number>) {
  const standing: { p: Vec3; kind: string }[] = [];
  const fetched: string[] = [];
  const back: string[] = [];
  const home = new Map(homeCookers);
  const s = new Smelter({
    blockAt: (p) => {
      const c = standing.find((x) => same(x.p, p));
      if (c) return block(c.kind);
      return p.y === GROUND ? block('grass_block') : p.y < GROUND ? block('dirt') : block('air', false);
    },
    slots: () => slots,
    me: () => ({ x: 0.5, y: -60, z: 0.5 }),
    home: () => ({ x: 0, y: -60, z: 0 }),
    placed: new PlacedBlocks(() => 0),
    unusable: () => undefined,
    canHave: () => false,
    make: () => Promise.resolve(false),
    goto: () => Promise.resolve({ ok: true }),
    place: (p, opt) => {
      const item = String(opt?.item);
      if (takeSome(slots, item, 1) < 1) return Promise.resolve({ ok: false, reason: 'no_item' });
      standing.push({ p: { ...p }, kind: item });
      return Promise.resolve({ ok: true });
    },
    dig: (p) => {
      const i = standing.findIndex((x) => same(x.p, p));
      if (i >= 0) {
        give(slots, standing[i]!.kind, 1);
        standing.splice(i, 1);
      }
      return Promise.resolve({ ok: true });
    },
    collect: () => Promise.resolve({ ok: true }),
    waitTicks: () => Promise.resolve(),
    buildBox: () => undefined,
    cookers: () => 4,
    keep: () => false,
    homeStock: () => new Map(),
    canHaveWith: () => undefined,
    homeCookers: () => home,
    fetch: (item, n) => {
      const have = Math.min(n, home.get(item) ?? 0);
      fetched.push(`${n} ${item}`);
      home.set(item, (home.get(item) ?? 0) - have);
      if (have > 0) give(slots, item, have);
      return Promise.resolve(have >= n);
    },
    putBack: async (kind, n) => {
      const k = takeSome(slots, kind, n);
      back.push(`${k} ${kind}`);
      home.set(kind, (home.get(kind) ?? 0) + k);
      return k;
    },
  });
  return { s, standing, fetched, back, home };
}

describe('Track RF63 (3): the cook\'s plan and its cookers', () => {
  it('homeFuelTake: coal first, then charcoal, until the carried fuel smelts every item (fetchFuel\'s rule)', () => {
    expect([...homeFuelTake(12, 0, new Map([['coal', 744]]))]).toEqual([['coal', 2]]);
    expect([...homeFuelTake(12, 8, new Map([['coal', 744]]))]).toEqual([['coal', 1]]);
    expect([...homeFuelTake(12, 16, new Map([['coal', 744]]))]).toEqual([]);
    expect([...homeFuelTake(20, 0, new Map([['coal', 1], ['charcoal', 5]]))]).toEqual([['coal', 1], ['charcoal', 2]]);
    expect(withFuel(pad([]), new Map([['coal', 2]])).filter((x) => x?.name === 'coal')).toEqual([stack('coal', 2)].map((x) => ({ ...x, networkId: 0 })));
  });

  it('Realm 2026-12-20: 12 beef, no fuel carried, 2 coal and 14 furnaces at home: the start line\'s plan is the split it runs (before: one furnace, about 2 min; the run split over 2 in 80 s)', () => {
    const slots = pad([stack('beef', 12), stack('stone_pickaxe', 1)]);
    const m = smelterAt(slots, new Map([['furnace', 14]]));
    const have = new Map([['beef', 12]]);
    const bare = m.s.planWhy(have, 12).plan;
    const fuelled = m.s.planWhy(have, 12, { fuel: homeFuelTake(12, 0, new Map([['coal', 744]])) }).plan!;
    expect(fuelled.kinds.length).toBeGreaterThan(bare?.kinds.length ?? 0);
    const cp = src('chat/commands-smelt.ts');
    expect(cp).toMatch(/smelter\.planWhy\(have, n, \{ fuel: plannedFuel\(n\) \}\) : \{\};/);
  });

  it('Realm 2026-12-20: the 2 furnaces a split took out of the home chests go back there after it (before: they stayed carried)', async () => {
    const slots = pad([stack('raw_iron', 16), stack('coal', 4), stack('stone_pickaxe', 1)]);
    const m = smelterAt(slots, new Map([['furnace', 14]]));
    const plan = m.s.plan(new Map([['raw_iron', 16]]), 16)!;
    expect(plan.stock?.[0]).toMatchObject({ kind: 'furnace', fetch: plan.kinds.length });
    const cookers = await m.s.setUp(plan, [], never);
    expect(carriedOf(slots, 'furnace')).toBe(0);
    const pu = await m.s.pickUp(cookers, [], never);
    expect(pu.picked).toBe(plan.kinds.length);
    expect(pu.back).toBe(plan.kinds.length);
    expect(m.back).toEqual([`${plan.kinds.length} furnace`]);
    expect(carriedOf(slots, 'furnace')).toBe(0);
    expect(m.home.get('furnace')).toBe(14);
    // one carried before the split stays carried (only what came out of the chests goes back)
    const slots2 = pad([stack('raw_iron', 16), stack('coal', 4), stack('stone_pickaxe', 1), stack('furnace', 1)]);
    const m2 = smelterAt(slots2, new Map([['furnace', 14]]));
    const plan2 = m2.s.plan(new Map([['raw_iron', 16]]), 16)!;
    const c2 = await m2.s.setUp(plan2, [], never);
    await m2.s.pickUp(c2, [], never);
    expect(carriedOf(slots2, 'furnace')).toBe(1);
  });
});

describe('Track RF63 (3): shorter or truer lines', () => {
  it('Realm 2026-12-20: `!fish`\'s time has the cook after the casts (before: 1.1 min said, 1 min 55 s taken)', async () => {
    const inv = { slots: new Array<ItemStack | null>(36).fill(null), selected: 0 };
    inv.slots[0] = { ...stack('fishing_rod', 1), damage: 10 };
    let now = 0;
    const deps: FishJobDeps = {
      cast: async () => {
        now += 16_000;
        inv.slots[5] = stack('cod', (inv.slots[5]?.count ?? 0) + 1);
        return { bite: true, ms: 15_000 };
      },
      inventory: inv,
      spot: () => ({ stand: { x: 0, y: 64, z: 0 }, water: { x: 0, y: 63, z: 4 } }),
      walkTo: async () => undefined,
      rodInHand: async () => 0,
      wearLimit: () => 5,
      position: () => ({ x: 0.5, y: 64, z: 0.5 }),
      waitTicks: async () => undefined,
      cook: async () => {
        now += 51_000;
        return 'cooked 4 cod';
      },
      now: () => now,
    };
    const job = new FishJob({ n: 4, cook: true });
    expect(await job.run(deps, never)).toBe(true);
    expect(job.cookMs).toBe(51_000);
    // 4 casts of 16 s and the cook's 51 s: 115 s
    expect(job.endLine()).toMatch(/^fish: done: 4 catches in 1\.9 min .*cooked 4 cod \(51 s of it\)$/);
  });

  const shutScan: ScanReport = { ok: false, found: 19, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 1200, radius: 24, pending: new Array(19).fill(null) as never[], shutIn: { at: { x: 20214.5, y: 95, z: -489.5 }, places: 12, door: 'the iron door at 20216 95 -489 opens only from the other side' } };

  it('Realm 2026-12-20: the scan shut in says its why first in the game chat (before: `chests: read 0 of 19 within 24 blocks, I am shut in at x y z: the...`)', () => {
    const l = scanShort(shutScan);
    expect(l).toBe(scanShutShort(shutScan));
    expect(wireSize(l)).toBeLessThanOrEqual(CHAT_END_BYTES);
    expect(l).toBe('chests: shut in by the iron door at 20216 95 -489: read 0 of 19, in 1.2 s'); // (with `, 19 left` it is 82 bytes)
    // the whole line: the containers left wait for a scan from elsewhere (before: `the home chore reads them next`)
    expect(scanLine(shutScan)).toContain('read 0 (19 pending: left for a scan from elsewhere)');
    expect(scanLine({ ...shutScan, shutIn: undefined })).toContain('(19 pending: the home chore reads them next)');
  });

  it('Realm 2026-12-20: `!explore 32` said only `0 cells visited`: the cells add up (the one stood in counted) and the area\'s marks are said', () => {
    const fake = Object.assign(Object.create(Explorer.prototype) as object, {
      stats: { visited: 0, covered: 13, stood: 1, cells: 14, water: 0, lava: 0, unreachable: 0, newColumns: 0, ores: 0, forests: 0, herds: 0, containers: 0, area: { columns: 14, ores: 3, containers: 17 }, startedAt: 0, finishedAt: 5000, path: [] },
      opts: { radius: 32 },
      lastError: undefined,
      now: () => 5000,
    }) as unknown as Explorer;
    const short = exploreShort(fake, 'done');
    expect(short).toBe('explore r=32: 0 of 14 cells visited, 13 seen, 1 stood in; area: 17 containers');
    expect(fake.short('done', 200, wireSize)).toBe('explore r=32: 0 of 14 cells visited, 13 seen already, 1 stood in; area: 17 containers, 3 ores');
    expect(wireSize(short)).toBeLessThanOrEqual(CHAT_END_BYTES);
    expect(Explorer.prototype.summary.call(fake)).toMatch(/0 cells visited \(13 of 14 seen already \(cached before or seen from the cells visited\), 1 stood in at the start\).* in the area's 14 cached chunks: 3 ores, 17 containers/);
    expect(src('chat/commands-explore.ts')).toMatch(/end: exploreShort\(explorer, s\)/);
    expect(src('skills/explore/explorer.ts')).toMatch(/this\.cells\.some\(\(c\) => c\.cx === hc\.cx && c\.cz === hc\.cz\)\) this\.stats\.stood = 1;/);
  });

  it('Realm 2026-12-20: `!light` said 2 torches with 3 placed (one click the bow interrupted went in): counted by the world', () => {
    const torch = new Set(['1,0,1', '5,0,5', '9,0,9']);
    const at = (p: Vec3): string | undefined => (p.x > 20 ? undefined : torch.has(`${p.x},${p.y},${p.z}`) ? 'torch' : 'air');
    const tried = [
      { p: { x: 1, y: 0, z: 1 }, ok: true },
      { p: { x: 5, y: 0, z: 5 }, ok: true },
      { p: { x: 9, y: 0, z: 9 }, ok: false }, // interrupted, placed by the server
      { p: { x: 12, y: 0, z: 12 }, ok: false }, // refused: none there
      { p: { x: 30, y: 0, z: 30 }, ok: true }, // not loaded now: as its click said
    ];
    expect(placedByWorld(tried, at)).toBe(4);
    expect(src('skills/light/job.ts')).toMatch(/this\.placed = placedByWorld\(/);
  });

  it('Realm 2026-12-20: an owner command given while the guard walks to a fight\'s drops goes first (before: `!breed` began 10.5 s late)', () => {
    class Cmd extends BaseProcess {
      readonly kind = 'user' as const;
      readonly priority = PRIORITY.user;
      readonly name: string;
      constructor(name: string) {
        super();
        this.name = name;
      }
      protected run(): void {}
      protected halt(): void {}
      status() {
        return { line: this.name };
      }
    }
    const pm = new ProcessManager();
    pm.add(new Cmd('eggs'));
    const since = pm.lastSeq;
    expect(pm.userSince(since)).toEqual([]);
    pm.add(new Cmd('breed'));
    expect(pm.userSince(since).map((p) => p.name)).toEqual(['breed']);
    const pve = src('tasks/pve.ts');
    expect(pve).toMatch(/ep\?\.phase === 'collect' && ep\.since !== undefined && !this\.c\.processes\.paused/);
    expect(pve).toMatch(/\(ep as \{ since\?: number \}\)\.since = c\.processes\.lastSeq;/);
  });

  it('Realm 2026-12-20: the home unload threw a string away with 704 string in the home chests: an item home stocks is stored, not junk', () => {
    expect(JUNK_STOCKED).toBe(64);
    expect(homeStocks('minecraft:string', { string: 704 })).toBe(true);
    expect(homeStocks('rotten_flesh', { rotten_flesh: 12 })).toBe(false);
    const items = [{ slot: 9, name: 'string', count: 1 }, { slot: 10, name: 'rotten_flesh', count: 4 }];
    expect(junkOf(items, { stored: { string: 704 }, stockedKept: true }).map((j) => j.name)).toEqual(['rotten_flesh']);
    expect(junkOf(items, { stored: { string: 704 } }).map((j) => j.name)).toEqual(['string', 'rotten_flesh']); // (`!unload junk`, the pickups)
    const slots: UnloadSlot[] = [{ slot: 9, name: 'string', count: 1 }, { slot: 10, name: 'rotten_flesh', count: 4 }];
    const chest = { key: 'c', pos: { x: 0, y: 0, z: 0 }, kind: 'chest', free: 20, contents: { string: 704 }, room: {}, boxes: { empty: 0, full: 0 } };
    const p = planUnload(slots, [chest], {});
    expect(p.junk.map((j) => j.name)).toEqual(['rotten_flesh']);
    expect(p.moves.filter((m) => m.name === 'string').reduce((a, m) => a + m.count, 0)).toBe(1);
    // `!unload junk` empties the junk out of the chests on purpose: the stock rule is off for it
    expect(planUnload(slots, [chest], { stockedKept: false }).junk.map((j) => j.name)).toEqual(['string', 'rotten_flesh']);
    expect(src('skills/home/logistics.ts')).toMatch(/this\.cleaningJunk = true;\n\s+try \{\n\s+return await this\.doCleanJunk\(cancelled\);/);
  });
});

// ---- 3: the pen step's own drop ---------------------------------------------------------------------------------------

/** A flat world (floor y -1) with a 7 x 7 oak fence pen at x 0..6, z 0..6 (rf31's). */
class World {
  readonly blocks = new Map<string, BlockInfo>();
  set(x: number, y: number, z: number, name: string): void {
    this.blocks.set(`${x},${y},${z}`, blockInfoOf(name));
  }
  blockAt(p: Vec3): BlockInfo | undefined {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (Math.abs(x) > 64 || Math.abs(z) > 64) return undefined;
    return this.blocks.get(`${x},${y},${z}`) ?? (y < 0 ? blockInfoOf('grass_block') : blockInfoOf('air'));
  }
}
const PEN: Pen = { id: '1,0,1', y: 0, min: { x: 1, z: 1 }, max: { x: 5, z: 5 }, cells: 25, fences: 23 };

describe('Track RF63 (3): the pen step\'s own drop told by its entity', () => {
  it('Realm 2026-12-20: the step in\'s dirt, lying where the body landed, was picked up during the press and the step out\'s stayed in the pen with no word: the press waits for its own drop', async () => {
    const w = new World();
    for (let x = 0; x < 7; x++) for (let z = 0; z < 7; z++) if (x === 0 || x === 6 || z === 0 || z === 6) w.set(x, 0, z, 'oak_fence');
    let me: Vec3 = { x: 1.5, y: 0, z: 3.5 };
    const s = stepSpots(w, PEN, [], me, 'out')[0]!;
    const k: 'x' | 'z' = s.inside.x !== s.outside.x ? 'x' : 'z';
    const out = Math.sign(s.outside[k] - s.inside[k]);
    const slots = pad([stack('dirt', 4)]);
    // the step in's drop, 1.7 past the landing cell's middle: the body's press reaches it
    const past = { x: s.outside.x + 0.5, y: 0, z: s.outside.z + 0.5 };
    past[k] += out * 1.7;
    const ents: EntityInfo[] = [ent(400, 'item', past, { item: stack('dirt', 1) })];
    let cmd: { forward?: number } = {};
    let hopping = false;
    const lines: string[] = [];
    const r = await stepOver(
      {
        world: w,
        mover: {
          goto: (goal) => {
            if (goal.type === 'block') me = { x: goal.p.x + 0.5, y: goal.p.y, z: goal.p.z + 0.5 };
            return Promise.resolve({ ok: true });
          },
        },
        place: (p) => {
          takeSome(slots, 'dirt', 1);
          w.set(p.x, p.y, p.z, 'dirt');
          me = { ...me, y: p.y + 1 };
          hopping = true;
          return Promise.resolve({ ok: true });
        },
        dig: (p) => {
          w.set(p.x, p.y, p.z, 'air');
          // the drop lies in the far half of its cell, out of reach across the fence
          ents.push(ent(500, 'item', { x: p.x + 0.5 - out * (k === 'x' ? 0.3 : 0), y: p.y, z: p.z + 0.5 - out * (k === 'z' ? 0.3 : 0) }, { item: stack('dirt', 1) }));
          return Promise.resolve({ ok: true });
        },
        loop: {
          get state() {
            return { pos: me, onGround: true };
          },
          setCommand: (c: { forward?: number }) => {
            cmd = c;
          },
          release: () => {
            cmd = {};
          },
          waitTicks: async (n: number) => {
            if (cmd.forward && hopping) {
              me = { ...me, [k]: me[k] + out * 0.25 * n };
              if ((me[k] - (s.fence[k] + 0.5)) * out > 0.6) me = { ...me, y: 0 };
            }
            // the server's pickup: an item whose box meets the body's grown by 1 (1.425 to its middle on each level axis)
            for (let i = ents.length - 1; i >= 0; i--) {
              const e = ents[i]!;
              if (!e.item || Math.abs(e.pos.x - me.x) > 1.425 || Math.abs(e.pos.z - me.z) > 1.425 || Math.abs(e.pos.y - me.y) > 1) continue;
              give(slots, e.item.name, e.item.count);
              ents.splice(i, 1);
            }
            await flush();
          },
        },
        inventory: { slots },
        entities: () => ents,
        log: logger(lines),
      },
      s,
      'out',
      never,
    );
    expect(r.ok).toBe(true);
    expect(ents.some((e) => e.runtimeId === 400n)).toBe(false); // the step in's drop came in on the way
    expect(ents.some((e) => e.runtimeId === 500n)).toBe(true); // its own lies in the pen
    expect(lines.some((l) => l.includes('picked up across the fence'))).toBe(false);
    expect(stepLitter(w).some((l) => l.cell.x === s.inside.x && l.cell.z === s.inside.z)).toBe(true); // picked up on the next visit
    // the job picks an earlier step's drop in the pen up before it leaves
    expect(src('skills/food/cross.ts')).toMatch(/if \(insidePen\(pen, me\)\) await pickLitter\(d, pen, cancelled\);\n\s+const gates = penGates/);
  });
});
