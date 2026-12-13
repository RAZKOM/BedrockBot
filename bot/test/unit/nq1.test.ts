// Track NQ1: a trip to the Nether for quartz (decision 0041 addendum "The quartz trip", docs/dev/nether.md "The quartz
// trip"). The rules of open points 1 and 3 to 7 (tasks/nether-trip.ts), the trip as one job on a fake world with a portal
// in both dimensions (tasks/process/nether-trip.ts), the portal walk's new cells (tasks/process/portal.ts), the fire
// escape's potion first, the lava edges in the planner (nav/avoidance.ts), the trip as a source of experience
// (tasks/process/mend.ts), and the afk registry: the trip kept through the dimension change, `!mend nether` off by default.
import { describe, expect, it, vi } from 'vitest';
import { Chat } from '../../src/chat/chat.ts';
import { Metrics } from '../../src/connection/metrics.ts';
import { RuntimeSettings, SETTINGS_VALUE_KEY } from '../../src/config/settings.ts';
import { silentLogger } from '../../src/log.ts';
import { Avoidance, costFunction, DEFAULT_AVOIDANCE_COSTS } from '../../src/skills/nav/avoidance.ts';
import { findPath, NavGrid } from '../../src/skills/nav/index.ts';
import { armourSlotOf } from '../../src/skills/survival/armour.ts';
import type { BurnWatch } from '../../src/skills/survival/fire.ts';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import type { CommonTaskOptions, TaskContext } from '../../src/tasks/base.ts';
import { createMobility, type Mobility } from '../../src/tasks/mobility.ts';
import { WorldClock } from '../../src/tasks/night.ts';
import { arrivalCheck, entryCells, ghastCheck, goldPlan, lavaEdges, NETHER_BELOW, NETHER_RADIUS, NETHER_STRAY, netherOffer, netherPpm, sourceRefusal, stayCheck, stayCosts, stepOffCells, strayElytra, Trail, type StayState } from '../../src/tasks/nether-trip.ts';
import { BaseProcess, PRIORITY, ProcessManager } from '../../src/tasks/process/manager.ts';
import { chooseMendSource, MendJob, mendOffers, planMendSource, type MendJobDeps, type MendSourceState } from '../../src/tasks/process/mend.ts';
import { NETHER_TRIP, NetherTripProcess, type NetherTripDeps } from '../../src/tasks/process/nether-trip.ts';
import { FireProcess, PORTAL_WAIT_MS, PortalProcess, type PortalDeps } from '../../src/tasks/process/portal.ts';
import { afkTask, type WalkingTask } from '../../src/tasks/registry.ts';
import { priceOffer } from '../../src/tasks/xp-plan.ts';
import { RespawnController } from '../../src/tasks/respawn.ts';
import type { DimensionChange } from '../../src/world/dimension.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { flatGen } from './skills/genworld.ts';
import { flush, setup as connSetup, TARGET } from './connection-fakes.ts';

const item = (name: string, count = 1, o: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...o });
const info = (name: string, states: Record<string, unknown> = {}, solid = false): BlockInfo => ({ name, stateId: 1, states, hardness: 0, solid, boxes: solid ? [[0, 0, 0, 1, 1, 1]] : [] });
const k = (p: Vec3): string => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;

// ---- point 1: ghasts ---------------------------------------------------------------------------------------------------

describe('point 1: a ghast that aims at the bot or its fireball near sends it back', () => {
  const me = { x: 0, y: 64, z: 0 };
  const ghast = (rid: bigint, x: number) => ({ runtimeId: rid, type: 'minecraft:ghast', pos: { x, y: 70, z: 0 } });
  it('ghastCheck: an aiming ghast within 64, a fireball within 12; a ghast not aiming, a far fireball and a blaze fireball are no reason', () => {
    expect(ghastCheck(me, [ghast(1n, 30)], (r) => r === 1n)).toMatch(/^a ghast 31 blocks off aims at me$/);
    expect(ghastCheck(me, [ghast(1n, 30)], () => false)).toBeUndefined();
    expect(ghastCheck(me, [ghast(1n, 80)], () => true)).toBeUndefined();
    expect(ghastCheck(me, [{ runtimeId: 2n, type: 'minecraft:fireball', pos: { x: 6, y: 66, z: 0 } }], () => false)).toMatch(/^a ghast's fireball 6 blocks off$/);
    expect(ghastCheck(me, [{ runtimeId: 2n, type: 'minecraft:fireball', pos: { x: 30, y: 66, z: 0 } }], () => false)).toBeUndefined();
    expect(ghastCheck(me, [{ runtimeId: 3n, type: 'minecraft:small_fireball', pos: { x: 2, y: 64, z: 0 } }], () => true)).toBeUndefined();
  });

  it('the fire escape drinks a carried fire resistance potion first while the trip runs (before: a walk out first)', async () => {
    const w = flatGen();
    w.put(0, -60, 0, 'fire');
    w.put(1, -60, 0, 'fire');
    const pos: Vec3 = { x: 0.5, y: -60, z: 0.5 };
    let resistant = false;
    const order: string[] = [];
    const watch = { sample: () => undefined, hurtByFire: () => true, burning: () => true, onFire: true, fireResistant: () => resistant, touchesLava: () => false } as unknown as BurnWatch;
    const fire = new FireProcess({
      watch,
      grid: new NavGrid(w),
      mover: {
        goto: () => {
          order.push('walk');
          return Promise.resolve({ ok: true });
        },
        cancel: () => undefined,
        nav: { busy: false },
      },
      position: () => pos,
      drinkFireResistance: () => {
        order.push('drink');
        resistant = true;
        return Promise.resolve(true);
      },
    });
    fire.drinkFirst = () => true;
    const m = new ProcessManager();
    m.add(fire);
    for (let i = 0; i < 10; i++) {
      m.tick();
      await new Promise((r) => setImmediate(r));
    }
    expect(order[0]).toBe('drink');
    expect(order).not.toContain('walk');
    expect(fire.lastEnd).toBe('resisted');
    expect(fire.stats.drinks).toBe(1);
  });
});

// ---- point 3: the arrival and the portal walk --------------------------------------------------------------------------

describe('point 3: the arrival, and a portal stepped into from any side', () => {
  it('arrivalCheck: burning, fires near, no cell to step in from', () => {
    expect(arrivalCheck({ burning: true, fires: 0, exits: 4 })).toBe('I arrived burning');
    expect(arrivalCheck({ burning: false, fires: 2, exits: 4 })).toMatch(/^I arrived among fires \(2 within 3 blocks\)$/);
    expect(arrivalCheck({ burning: false, fires: 0, exits: 0 })).toBe('the portal I arrived in has no place to stand in front of it');
    expect(arrivalCheck({ burning: false, fires: 0, exits: 1 })).toBeUndefined();
  });

  it('entryCells: in front of every column, a step down in, beside the frame; the plain cells in front of the found column first', () => {
    const blocks = new Map<string, BlockInfo>();
    for (const x of [10, 11]) for (const y of [-60, -59, -58]) blocks.set(`${x},${y},5`, info('portal', { portal_axis: 'x' }));
    const at = (p: Vec3) => blocks.get(k(p)) ?? info('air');
    const all = entryCells(at, { x: 10, y: -60, z: 5 }, () => true);
    expect(all.slice(0, 2).map((e) => e.stand)).toEqual([
      { x: 10, y: -60, z: 4 },
      { x: 10, y: -60, z: 6 },
    ]);
    expect(all.filter((e) => e.kind === 'front')).toHaveLength(4);
    expect(all.filter((e) => e.kind === 'frame').map((e) => k(e.stand))).toEqual(expect.arrayContaining(['9,-60,4', '12,-60,4', '9,-60,6', '12,-60,6']));
    // nothing to stand on in front of the portal but a block one up on one side: a step down in; the frame's sides
    blocks.set('10,-60,4', info('netherrack', {}, true));
    blocks.set('11,-60,4', info('netherrack', {}, true));
    const stands = (p: Vec3): boolean => (p.z === 4 && p.y === -59) || (p.x === 12 && p.z === 6);
    const some = entryCells(at, { x: 10, y: -60, z: 5 }, stands);
    expect(some.map((e) => `${e.kind} ${k(e.stand)} -> ${k(e.into)}`)).toEqual(['step 10,-59,4 -> 10,-60,5', 'step 11,-59,4 -> 11,-60,5', 'frame 12,-60,6 -> 11,-60,5']);
    // an unknown cell counts only when `known` is false
    expect(entryCells(at, { x: 10, y: -60, z: 5 }, () => undefined, true)).toEqual([]);
    // a portal along z faces x
    const zb = new Map<string, BlockInfo>([['0,0,0', info('portal', { portal_axis: 'z' })]]);
    expect(entryCells((p) => zb.get(k(p)) ?? info('air'), { x: 0, y: 0, z: 0 }, () => true).filter((e) => e.kind === 'front').map((e) => k(e.stand))).toEqual(['-1,0,0', '1,0,0']);
  });

  it('the portal walk goes to the other column or the frame side when the cells in front of the found one have no floor (before: refused)', async () => {
    for (const blocked of [['10,-60,4', '10,-60,6'], ['10,-60,4', '10,-60,6', '11,-60,4', '11,-60,6']]) {
      const { deps, fw, gotos } = portalWorld({ noStand: new Set(blocked) });
      const r = await runProcess(new PortalProcess(1, deps));
      expect(r.ok).toBe(true);
      expect(fw.self.dimension).toBe(1);
      const g = gotos[0] as { goals?: { p: Vec3 }[]; p?: Vec3 };
      const cells = (g.goals?.map((x) => x.p) ?? [g.p!]).map(k);
      for (const b of blocked) expect(cells).not.toContain(b);
    }
  });

  it('a body already in the portal with no cell to stand in front waits in it (before: refused, "no free cell")', async () => {
    const noStand = new Set<string>();
    for (const x of [9, 10, 11, 12]) for (const z of [4, 6]) for (const y of [-60, -59]) noStand.add(`${x},${y},${z}`);
    const { deps, fw, gotos, pos } = portalWorld({ noStand });
    pos.x = 10.5;
    pos.z = 5.5;
    const r = await runProcess(new PortalProcess(1, deps));
    expect(r.ok).toBe(true);
    expect(fw.self.dimension).toBe(1);
    expect(gotos).toHaveLength(0);
  });

  it('entryCells: a cell in front on a floor with a low top (soul sand) is stood one down; a carpet is too low (before: none, the arrival on soul sand went back at once and was stuck)', () => {
    const blocks = new Map<string, BlockInfo>();
    for (const x of [10, 11]) for (const y of [-60, -59, -58]) blocks.set(`${x},${y},5`, info('portal', { portal_axis: 'x' }));
    for (const x of [9, 10, 11, 12]) for (const z of [4, 6]) blocks.set(`${x},-61,${z}`, info(z === 4 ? 'soul_sand' : 'white_carpet', {}, true));
    const at = (p: Vec3) => blocks.get(k(p)) ?? info('air');
    // the grid's feet heights: soul sand's top 0.875 holds the feet in its own cell, a carpet's 0.0625 too
    const feet = (p: Vec3): number => (p.y === -61 ? (p.z === 4 ? -60.125 : -60.9375) : Number.NaN);
    const e = entryCells(at, { x: 10, y: -60, z: 5 }, feet, true);
    expect(e.map((x) => `${x.kind} ${k(x.stand)} -> ${k(x.into)}`)).toEqual(['front 10,-61,4 -> 10,-60,5', 'front 11,-61,4 -> 11,-60,5']);
    expect(arrivalCheck({ burning: false, fires: 0, exits: e.length })).toBeUndefined();
  });

  it('back at once after an arrival: the body steps off the portal, its whole box, a moment, and in again: one entry (before: 15 s in vain first)', async () => {
    const { deps, fw, pos, now } = portalWorld({ outTicks: 0 });
    pos.x = 10.5;
    pos.z = 5.4;
    const warns: string[] = [];
    const r = await runProcess(new PortalProcess(1, { ...deps, log: { ...silentLogger, warn: (m: string) => void warns.push(m) } }));
    expect(r.ok).toBe(true);
    expect(fw.self.dimension).toBe(1);
    expect(warns.filter((w) => w.includes('no dimension change'))).toEqual([]);
    expect(now()).toBeLessThan(PORTAL_WAIT_MS);
  });

  it('a body that just stepped out of the portal waits off it a moment before stepping in (before: in at once, 15 s in vain)', async () => {
    const { deps, fw, pos, now } = portalWorld({ outTicks: 0 });
    pos.x = 10.5;
    pos.z = 4.5;
    const r = await runProcess(new PortalProcess(1, deps));
    expect(r.ok).toBe(true);
    expect(fw.self.dimension).toBe(1);
    expect(now()).toBeLessThan(PORTAL_WAIT_MS);
  });

  it('nothing to stand on in front but magma: the body steps off onto it sneaking and in again (before: a step to the edge of its own cell, two waits in vain)', async () => {
    const noStand = new Set<string>();
    for (const x of [9, 10, 11, 12]) for (const z of [4, 6]) for (const y of [-60, -59]) noStand.add(`${x},${y},${z}`);
    const { deps, fw, pos, cmds, now } = portalWorld({ noStand, outTicks: 0 });
    for (const x of [10, 11]) fw.blocks.set(`${x},-61,6`, info('magma', {}, true));
    pos.x = 10.5;
    pos.z = 5.5;
    const r = await runProcess(new PortalProcess(1, deps));
    expect(r.ok).toBe(true);
    expect(fw.self.dimension).toBe(1);
    expect(now()).toBeLessThan(PORTAL_WAIT_MS);
    // every step it took over the magma cell it took sneaking
    const onMagma = cmds.filter((c) => c.at.z >= 6 && (c.forward ?? 0) > 0);
    expect(onMagma.length).toBeGreaterThan(0);
    expect(onMagma.every((c) => c.sneak === true)).toBe(true);
    const offs = () => stepOffCells((p) => fw.blocks.get(k(p)) ?? info('air'), { x: 10, y: -60, z: 5 }, (p) => deps.grid.stand(p.x, p.y, p.z), (p) => deps.grid.perch!(p.x, p.y, p.z));
    expect(offs()).toEqual([
      { stand: { x: 10, y: -60, z: 6 }, into: { x: 10, y: -60, z: 5 }, sneak: true },
      { stand: { x: 11, y: -60, z: 6 }, into: { x: 11, y: -60, z: 5 }, sneak: true },
    ]);
    // a fire on the magma (a ghast's fireball lit it): never stepped into (the stays, before: 8 of burning, health 13)
    fw.blocks.set('10,-60,6', info('fire'));
    expect(offs()).toEqual([{ stand: { x: 11, y: -60, z: 6 }, into: { x: 11, y: -60, z: 5 }, sneak: true }]);
  });

  it('nowhere to step off: one wait, then stuck, and the trip says what the player can do (before: two waits of 15 s, "!overworld takes me back")', async () => {
    const noStand = new Set<string>();
    for (const x of [9, 10, 11, 12]) for (const z of [4, 6]) for (const y of [-61, -60, -59]) noStand.add(`${x},${y},${z}`);
    const { deps, fw, pos } = portalWorld({ noStand, outTicks: 0 });
    pos.x = 10.5;
    pos.z = 5.5;
    const warns: string[] = [];
    const r = await runProcess(new PortalProcess(1, { ...deps, log: { ...silentLogger, warn: (m: string) => void warns.push(m) } }));
    expect(r).toMatchObject({ ok: false, stuck: true, reason: 'the portal at 10,-60,5 has no place in front of it to step out onto and in again' });
    expect(fw.self.dimension).toBe(0);
    expect(warns.filter((w) => w.includes('no dimension change'))).toHaveLength(1);
  });
});

// ---- point 4: gold -------------------------------------------------------------------------------------------------------

describe('point 4: a golden piece worn for the stay; none: refused', () => {
  const worn = [item('netherite_helmet'), item('netherite_chestplate'), item('netherite_leggings'), item('netherite_boots')];
  it('goldPlan: one worn is enough; else the carried piece that costs the least armour; none: undefined', () => {
    expect(goldPlan([], [item('golden_helmet'), null, null, null])).toEqual({ worn: 'golden_helmet' });
    const slots = Array.from({ length: 36 }, () => null as ItemStack | null);
    slots[4] = item('golden_boots');
    slots[7] = item('golden_helmet');
    expect(goldPlan(slots, worn)).toEqual({ from: 7, item: 'golden_helmet', slot: 0, replaces: 'netherite_helmet' });
    slots[7] = null;
    expect(goldPlan(slots, worn)).toMatchObject({ from: 4, item: 'golden_boots', slot: 3 });
    slots[4] = item('golden_sword');
    expect(goldPlan(slots, worn)).toBeUndefined();
    expect(goldPlan([item('golden_apple')], [])).toBeUndefined();
  });
});

// ---- point 5: the trail ------------------------------------------------------------------------------------------------

describe('point 5: the way back along where the bot stood', () => {
  it('Trail: a point every 3 blocks; back from the body, newest first, the points it stands by skipped', () => {
    const t = new Trail();
    for (let x = 0; x <= 12; x += 0.5) t.add({ x: x + 0.5, y: 64, z: 0.5 });
    expect(t.points.map((p) => p.x)).toEqual([0, 3, 6, 9, 12]);
    expect(t.back({ x: 12.5, y: 64, z: 0.5 }).map((p) => p.x)).toEqual([9, 6, 3, 0]);
    expect(t.back({ x: 20.5, y: 64, z: 0.5 }).map((p) => p.x)).toEqual([12, 9, 6, 3, 0]);
  });
});

// ---- point 6: the bounds -----------------------------------------------------------------------------------------------

describe('point 6: the stay bounds', () => {
  const ok: StayState = { ms: 0, maxMs: 180_000, health: 20, food: 20, flees: 0, fireEscapes: 0, fromPortal: 5, need: 100 };
  it('stayCheck: mended, health and food 14, a flight on foot, a fire escape, the radius, the time', () => {
    expect(stayCheck(ok)).toBeUndefined();
    expect(stayCheck({ ...ok, need: 0 })).toBe('mended');
    expect(stayCheck({ ...ok, health: NETHER_BELOW - 0.5 })).toBe('health 13 under 14');
    expect(stayCheck({ ...ok, health: NETHER_BELOW })).toBeUndefined();
    expect(stayCheck({ ...ok, food: 13 })).toBe('food 13 under 14');
    expect(stayCheck({ ...ok, flees: 1 })).toBe('a flight on foot');
    expect(stayCheck({ ...ok, fireEscapes: 1 })).toBe('a fire escape');
    expect(stayCheck({ ...ok, fromPortal: NETHER_RADIUS + NETHER_STRAY + 1 })).toMatch(/^33 blocks from the portal$/);
    expect(stayCheck({ ...ok, ms: 180_000 })).toBe('the 3-minute bound');
  });
});

// ---- point 7: one job --------------------------------------------------------------------------------------------------

describe('point 7: one job; the elytra not mended stays home; no edge over a lava sea', () => {
  it('strayElytra: every elytra carried but the one mended', () => {
    const slots = Array.from({ length: 36 }, () => null as ItemStack | null);
    slots[3] = item('elytra');
    slots[9] = item('elytra');
    expect(strayElytra(slots, undefined)).toEqual([3, 9]);
    expect(strayElytra(slots, { name: 'elytra', where: 'carried', slot: 9 })).toEqual([3]);
    expect(strayElytra(slots, { name: 'elytra', where: 'worn', slot: 1 })).toEqual([3, 9]);
    expect(strayElytra(slots, { name: 'diamond_pickaxe', where: 'carried', slot: 3 })).toEqual([3, 9]);
  });

  it('lavaEdges: the air over a lava sea beside a ledge; the planner keeps a block off the edge (before: along it)', () => {
    // a cliff of netherrack up to y -50 for z <= 0, a lava sea at y -61 for z >= 1 (open air above it)
    const w = flatGen({ x: -8, y: -64, z: -8 }, { x: 32, y: 24, z: 24 });
    w.fill({ x: -8, y: -61, z: -8 }, { x: 23, y: -50, z: 0 }, 'netherrack');
    w.fill({ x: -8, y: -61, z: 1 }, { x: 23, y: -61, z: 15 }, 'lava');
    const lava: Vec3[] = [];
    for (let x = -8; x <= 23; x++) for (let z = 1; z <= 15; z++) lava.push({ x, y: -61, z });
    const at = { blockAt: (p: Vec3) => w.blockAt(p.x, p.y, p.z) };
    const edges = lavaEdges(at, lava);
    expect(edges.length).toBeGreaterThan(0);
    expect(edges.every((c) => c.z === 1 && c.y === -49)).toBe(true); // the column beside the cliff top only, at its feet level
    expect(lavaEdges(at, lava, { lo: -60, hi: -52 })).toEqual([]);
    // the walk along the cliff top
    const a = new Avoidance({ entities: () => new Map() });
    const plain = findPath(new NavGrid(w), { x: 0, y: -49, z: 0 }, { type: 'block', p: { x: 14, y: -49, z: 0 } }, { cellCost: a.costFn() });
    a.edges = () => edges;
    const kept = findPath(new NavGrid(w), { x: 0, y: -49, z: 0 }, { type: 'block', p: { x: 14, y: -49, z: 0 } }, { cellCost: a.costFn() });
    expect(plain.status).toBe('found');
    expect(kept.status).toBe('found');
    expect(plain.path.slice(2, -2).some((n) => n.z === 0)).toBe(true);
    expect(kept.path.slice(3, -3).every((n) => n.z <= -1)).toBe(true);
    expect(costFunction(a.sources(), DEFAULT_AVOIDANCE_COSTS)!(5, -49, 0)).toBe(60);
    // the same shape far out (a Nether 5000 and -9000 blocks out): the same cells, moved
    const far = { blockAt: (p: Vec3) => w.blockAt(p.x - 5000, p.y, p.z + 9000) };
    const moved = lavaEdges(far, lava.map((l) => ({ x: l.x + 5000, y: l.y, z: l.z - 9000 })));
    expect(moved).toEqual(edges.map((c) => ({ x: c.x + 5000, y: c.y, z: c.z - 9000 })));
  });

  it('stayCosts: in the Nether the walk takes no drop it cannot climb back (before: down a 3-block step with no way up)', () => {
    // a shelf at feet y -57 for z <= 0, the floor below at feet y -60 for z >= 1: a drop of 3 between them
    const w = flatGen({ x: -8, y: -64, z: -8 }, { x: 32, y: 24, z: 24 });
    w.fill({ x: -8, y: -61, z: -8 }, { x: 23, y: -58, z: 0 }, 'netherrack');
    const down = { type: 'block' as const, p: { x: 4, y: -60, z: 6 } };
    const plain = findPath(new NavGrid(w), { x: 4, y: -57, z: -3 }, down, {});
    expect(plain.status).toBe('found');
    expect(findPath(new NavGrid(w), { x: 4, y: -60, z: 6 }, { type: 'block', p: { x: 4, y: -57, z: -3 } }, {}).status).not.toBe('found'); // no way back up
    const kept = findPath(new NavGrid(w), { x: 4, y: -57, z: -3 }, down, { costs: stayCosts(undefined, true) });
    expect(kept.status).not.toBe('found');
    // a stair of single steps down is walked both ways
    for (let i = 0; i < 3; i++) w.fill({ x: 10, y: -61, z: 1 + i }, { x: 10, y: -59 - i, z: 1 + i }, 'netherrack');
    expect(findPath(new NavGrid(w), { x: 4, y: -57, z: -3 }, down, { costs: stayCosts(undefined, true) }).status).toBe('found');
    // off, or another rule's costs: as they were; the End's 1 kept
    expect(stayCosts({ maxDrop: 3 }, false)).toEqual({ maxDrop: 3 });
    expect(stayCosts(undefined, false)).toBeUndefined();
    expect(stayCosts({ maxDrop: 1 }, true)).toEqual({ maxDrop: 1 });
  });
});

// ---- the trip as one job on a fake world -------------------------------------------------------------------------------

interface PortalFake {
  self: { dimension: number; pos: Vec3 };
  blocks: Map<string, BlockInfo>;
  listeners: Set<(e: DimensionChange) => void>;
}

/**
 * A portal (axis x) at x 10..11, y -60..-58, z 5 in both dimensions; the server moves the bot after 80 ticks in it, and
 * again only after it left the portal. `noStand`: feet cells nobody stands in. `walk`: the fake walk's answer.
 */
/**
 * A portal 2 wide at x 10..11, z 5, y -60..-58, as BDS treats it (the stays): a body travels after 80 ticks with its feet in
 * a portal cell, an entry counts only after its box (0.6 wide) touched no portal cell for 10 ticks (`outTicks` at the
 * start: 0 for a body that just arrived or left), and the time is refreshed while it touches one.
 */
function portalWorld(o: { noStand?: Set<string>; walk?: (goal: unknown) => boolean; outTicks?: number } = {}) {
  const fw: PortalFake = { self: { dimension: 0, pos: { x: 10.5, y: -60, z: 1.5 } }, blocks: new Map(), listeners: new Set() };
  for (const x of [10, 11]) for (const y of [-60, -59, -58]) fw.blocks.set(`${x},${y},5`, info('portal', { portal_axis: 'x' }));
  let t = 0;
  let inside = 0;
  let out = o.outTicks ?? 100;
  let armed = out >= 10;
  const pos = fw.self.pos;
  const touches = (): boolean => {
    for (const dx of [-0.299, 0.299]) for (const dz of [-0.299, 0.299]) if (fw.blocks.get(k({ x: pos.x + dx, y: pos.y, z: pos.z + dz }))?.name === 'portal') return true;
    return false;
  };
  const cmds: { forward?: number; sneak?: boolean; at: Vec3 }[] = [];
  const entities = new Map<bigint, { runtimeId: bigint; type: string; pos: Vec3 }>();
  const world = {
    self: fw.self,
    entities,
    blockAt: (p: Vec3) => fw.blocks.get(k(p)) ?? info('air'),
    find: (pred: (b: BlockInfo, p: Vec3) => boolean, q: { origin: Vec3; radius: number; max: number }) => {
      const out: Vec3[] = [];
      for (const [key, b] of fw.blocks) {
        const [x, y, z] = key.split(',').map(Number) as [number, number, number];
        if (Math.hypot(x - q.origin.x, y - q.origin.y, z - q.origin.z) <= q.radius && pred(b, { x, y, z })) out.push({ x, y, z });
      }
      return out;
    },
    dimensions: { onChange: (fn: (e: DimensionChange) => void) => (fw.listeners.add(fn), () => fw.listeners.delete(fn)), changing: false },
    waitForChunks: () => Promise.resolve(),
  };
  let cmd: { forward?: number; yaw?: number; sneak?: boolean } = {};
  const loop: PortalDeps['loop'] = {
    state: { pos, ready: true },
    setCommand: (c) => {
      cmd = { ...cmd, ...c };
      cmds.push({ forward: cmd.forward, sneak: cmd.sneak, at: { ...pos } });
    },
    release: () => {
      cmd = { forward: 0, yaw: cmd.yaw };
    },
    waitTicks: (n) => {
      for (let i = 0; i < n; i++) {
        t += 50;
        if (cmd.forward) {
          const yaw = ((cmd.yaw ?? 0) * Math.PI) / 180;
          pos.x += -Math.sin(yaw) * 0.2 * cmd.forward;
          pos.z += Math.cos(yaw) * 0.2 * cmd.forward;
        }
        if (touches()) {
          if (out > 0) {
            armed = out >= 10;
            out = 0;
          }
          if (armed && fw.blocks.get(k(pos))?.name === 'portal' && ++inside >= 80) {
            const from = fw.self.dimension;
            fw.self.dimension = from === 0 ? 1 : 0;
            inside = 0;
            armed = false;
            for (const fn of fw.listeners) fn({ phase: 'arrived', from, to: fw.self.dimension, position: { ...pos }, loadingScreenId: 1, ms: 500 });
          }
        } else {
          out++;
          inside = 0;
        }
      }
      return Promise.resolve();
    },
  };
  const gotos: unknown[] = [];
  const opts: unknown[] = [];
  const mover: PortalDeps['mover'] = {
    goto: (goal, o2) => {
      gotos.push(goal);
      opts.push(o2);
      if (o.walk && !o.walk(goal)) return Promise.resolve({ ok: false, reason: 'no path' });
      const g = goal as { type: string; p?: Vec3; goals?: { p: Vec3 }[] };
      const p = g.p ?? g.goals?.[0]?.p;
      if (p) {
        pos.x = p.x + 0.5;
        pos.y = p.y;
        pos.z = p.z + (g.type === 'getToBlock' ? -0.5 : 0.5);
      }
      return Promise.resolve({ ok: true });
    },
    cancel: () => undefined,
    nav: { busy: false },
  };
  const wps = new Map<string, { x: number; y: number | null; z: number }>();
  const deps: PortalDeps = {
    world,
    loop,
    mover,
    grid: {
      stand: (x, y, z) => (fw.blocks.get(`${x},${y},${z}`)?.name === 'portal' || o.noStand?.has(`${x},${y},${z}`) || fw.blocks.get(`${x},${y - 1},${z}`)?.name === 'magma' ? Number.NaN : y),
      perch: (x, y, z) => (fw.blocks.get(`${x},${y - 1},${z}`)?.name === 'magma' ? y : Number.NaN),
    },
    waypoints: { get: (n) => wps.get(n), set: (n, p) => void wps.set(n, { ...p }) },
    position: () => pos,
    now: () => t,
  };
  return { fw, deps, wps, gotos, opts, pos, world, entities, cmds, now: () => t };
}

async function runProcess<T>(p: BaseProcess & { result: Promise<T> }, ticks: (() => void)[] = [], m = new ProcessManager()): Promise<T> {
  m.add(p);
  for (let i = 0; i < 4000 && !p.done; i++) {
    m.tick();
    for (const f of ticks) f();
    await Promise.resolve();
    await new Promise((r) => setImmediate(r));
  }
  return p.result;
}

/** The trip's deps over portalWorld: an elytra with Mending in slot 9 at 100 of 432, quartz in the Nether by the portal. */
function tripWorld(o: { ores?: Vec3[]; gold?: boolean; noStand?: Set<string>; walk?: (goal: unknown) => boolean; elytraWorn?: boolean; spare?: boolean } = {}) {
  const pw = portalWorld({ noStand: o.noStand, walk: o.walk });
  for (const p of o.ores ?? [{ x: 14, y: -60, z: 8 }, { x: 8, y: -59, z: 9 }, { x: 16, y: -60, z: 3 }]) pw.fw.blocks.set(k(p), info('quartz_ore', {}, true));
  pw.wps.set('portal', { x: 10, y: -60, z: 5 });
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  slots[0] = item('diamond_pickaxe');
  slots[9] = item('elytra', 1, { damage: 332 });
  if (o.spare) slots[12] = item('elytra');
  if (o.gold !== false) slots[5] = item('golden_helmet');
  const worn: (ItemStack | null)[] = [item('netherite_helmet'), item(o.elytraWorn ? 'elytra' : 'netherite_chestplate'), item('netherite_leggings'), item('netherite_boots')];
  let uses = 100;
  const s = {
    health: 20,
    food: 20,
    burning: false,
    resistant: false,
    flees: 0,
    escapes: 0,
    aims: new Set<bigint>(),
    wears: [] as string[],
    parked: [] as number[],
    fetched: 0,
    drinks: 0,
    digs: 0,
    potion: false,
    onDig: undefined as (() => void) | undefined,
  };
  const tickFns: (() => void)[] = [];
  const hand = { want: undefined as string | undefined, job: false, stage: vi.fn(() => Promise.resolve()), unstage: vi.fn(() => Promise.resolve()), afterOre: vi.fn(() => Promise.resolve()) };
  const deps: NetherTripDeps = {
    portal: pw.deps,
    world: pw.world,
    mover: pw.deps.mover,
    onTick: (fn) => {
      tickFns.push(fn);
      return () => void tickFns.splice(tickFns.indexOf(fn), 1);
    },
    health: () => s.health,
    food: () => s.food,
    burning: () => s.burning,
    fireResistant: () => s.resistant,
    flees: () => s.flees,
    fireEscapes: () => s.escapes,
    targetsUs: (rid) => s.aims.has(rid),
    pieces: (): MendPiece[] => [{ name: 'elytra', where: 'carried', slot: 9, left: uses, max: 432, mending: true, aside: false, wornOut: false }],
    hand,
    slots: () => slots,
    worn: () => worn,
    wear: (from, pin) => {
      const it = slots[from]!;
      const slot = armourSlotOf(it.name)!;
      s.wears.push(`${it.name}${pin ? ' pinned' : ''}`);
      slots[from] = worn[slot] ?? null;
      worn[slot] = it;
      return Promise.resolve(true);
    },
    dig: (p) =>
      new Promise((r) =>
        setImmediate(() => {
          pw.fw.blocks.delete(k(p));
          uses = Math.min(432, uses + 7);
          s.digs++;
          s.onDig?.();
          r({ ok: true });
        }),
      ),
    collect: () => Promise.resolve(),
    cancel: () => undefined,
    carriesFireResistance: () => s.potion,
    drinkFireResistance: () => {
      s.drinks++;
      s.resistant = true;
      return Promise.resolve(true);
    },
    park: (ps) => {
      s.parked.push(...ps);
      for (const i of ps) slots[i] = null;
      return Promise.resolve(ps.length);
    },
    fetch: () => {
      s.fetched++;
      return Promise.resolve(true);
    },
    now: pw.now,
  };
  return { ...pw, deps, s, slots, worn, hand, tickFns, uses: () => uses };
}

describe('the trip as one job (tasks/process/nether-trip.ts)', () => {
  it('there, a stay round the portal with the piece in the hand, back, the gold off: one process', async () => {
    const w = tripWorld();
    const p = new NetherTripProcess(w.deps, { minutes: 3 });
    expect(p.name).toBe(NETHER_TRIP);
    expect(p.priority).toBe(PRIORITY.user);
    const r = await runProcess(p, w.tickFns);
    expect(r).toMatchObject({ ok: true, quartz: 3, back: 'through the portal' });
    expect(r.why).toMatch(/^no more quartz within 24 blocks of the portal$/);
    expect(r.uses).toBe(21);
    expect(w.fw.self.dimension).toBe(0);
    expect(w.s.wears).toEqual(['golden_helmet pinned', 'netherite_helmet']);
    expect(w.worn[0]?.name).toBe('netherite_helmet');
    expect(w.hand.stage).toHaveBeenCalledTimes(1);
    expect(w.hand.afterOre).toHaveBeenCalledTimes(3);
    expect(w.hand.job).toBe(false);
    expect(r.line).toMatch(/^mend nether: elytra \+21 uses, 3 quartz, back through the portal in \d+ s; ended: no more quartz/);
  });

  it('the piece the gold replaced goes back on after a refused wear (the armour pass busy after a fight); refused 3 times: the gold unpinned (before: the gold kept, pinned)', async () => {
    for (const refusals of [1, 3]) {
      const w = tripWorld();
      const wear = w.deps.wear.bind(w.deps);
      let left = refusals;
      const unpinned: number[] = [];
      w.deps.wear = (from, pin) => (!pin && left-- > 0 ? Promise.resolve(false) : wear(from, pin));
      w.deps.unpin = (slot) => void unpinned.push(slot);
      const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
      expect(r.ok).toBe(true);
      if (refusals === 1) {
        expect(w.worn[0]?.name).toBe('netherite_helmet');
        expect(unpinned).toEqual([]);
      } else {
        expect(w.worn[0]?.name).toBe('golden_helmet');
        expect(unpinned).toEqual([0]);
      }
    }
  });

  it('a buried ore is left (no walk reaches it without digging); the ores with an open face are mined (before: walked to)', async () => {
    const w = tripWorld();
    const ore = { x: 12, y: -62, z: 6 };
    w.fw.blocks.set(k(ore), info('quartz_ore', {}, true));
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) w.fw.blocks.set(k({ x: ore.x + dx, y: ore.y + dy, z: ore.z + dz }), info('netherrack', {}, true));
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.quartz).toBe(3);
    expect(w.gotos.some((g) => JSON.stringify(g).includes('"x":12,"y":-62,"z":6'))).toBe(false);
    expect(w.fw.blocks.get(k(ore))?.name).toBe('quartz_ore');
  });

  it('an ore no bounded walk reaches is left with its vein (before: each ore of it walked to in turn)', async () => {
    const a = { x: 14, y: -60, z: 8 };
    const isA = (g: unknown): boolean => JSON.stringify(g).includes('"p":{"x":14,"y":-60,"z":8}');
    const w = tripWorld({ ores: [a, { x: 15, y: -61, z: 9 }, { x: 4, y: -59, z: 9 }], walk: (g) => !isA(g) });
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.quartz).toBe(1);
    const ores = w.gotos.filter((g) => (g as { type: string }).type === 'getToBlock').map((g) => JSON.stringify((g as { p: Vec3 }).p));
    expect(ores).toContain(JSON.stringify(a));
    expect(ores).not.toContain(JSON.stringify({ x: 15, y: -61, z: 9 }));
    expect(w.fw.blocks.get(k({ x: 15, y: -61, z: 9 }))?.name).toBe('quartz_ore');
    // each ore walk is bounded (decision 0127)
    const i = w.gotos.findIndex(isA);
    expect(w.opts[i]).toMatchObject({ maxWay: 2 * NETHER_RADIUS });
  });

  it('a `!mend` job running the trip as its step gets its hand back as it had it', async () => {
    const w = tripWorld();
    w.hand.want = 'elytra';
    w.hand.job = true;
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.ok).toBe(true);
    expect(w.hand.unstage).toHaveBeenCalledTimes(1);
    expect(w.hand).toMatchObject({ want: 'elytra', job: true });
  });

  it('point 1: a ghast aiming at the bot ends the stay and it goes back through the portal', async () => {
    const w = tripWorld({ ores: [{ x: 14, y: -60, z: 8 }, { x: 15, y: -60, z: 8 }, { x: 16, y: -60, z: 8 }, { x: 17, y: -60, z: 8 }] });
    w.s.onDig = () => {
      w.entities.set(5n, { runtimeId: 5n, type: 'minecraft:ghast', pos: { x: 30, y: -40, z: 8 } });
      w.s.aims.add(5n);
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.why).toMatch(/^a ghast \d+ blocks off aims at me$/);
    expect(r.quartz).toBeLessThanOrEqual(2);
    expect(r.back).toBe('through the portal');
    expect(w.fw.self.dimension).toBe(0);
  });

  it('point 1: fire resistance drunk at the first burn when one is carried', async () => {
    const w = tripWorld();
    w.s.potion = true;
    w.s.onDig = () => {
      w.s.burning = true;
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(w.s.drinks).toBe(1);
    expect(r.ok).toBe(true);
  });

  it('point 3: arriving burning, it goes back at once (no ore mined)', async () => {
    const w = tripWorld();
    w.fw.listeners.add((e) => {
      if (e.to === 1) w.s.burning = true;
    });
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.arrival).toBe('I arrived burning');
    expect(r.quartz).toBe(0);
    expect(w.fw.self.dimension).toBe(0);
    expect(r.line).toMatch(/back at once: I arrived burning$/);
  });

  it('point 3: an arrival portal with nothing to stand on in front: back at once, and when stuck the player is told what to do (before: "!overworld takes me back", which waits in vain too)', async () => {
    const noStand = new Set<string>();
    const w = tripWorld({ noStand });
    w.fw.listeners.add((e) => {
      if (e.to === 1) for (const x of [9, 10, 11, 12]) for (const z of [4, 6]) for (const y of [-61, -60, -59]) noStand.add(`${x},${y},${z}`);
    });
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.arrival).toBe('the portal I arrived in has no place to stand in front of it');
    expect(w.fw.self.dimension).toBe(1);
    expect(r.inNether).toBe(true);
    expect(r.line).toMatch(/I am in the portal at 10 -60 5 in the Nether with nothing to stand on in front of it: put a block in front of it, then say !overworld$/);
  });

  it('point 4: no golden piece: refused before anything moves', async () => {
    const w = tripWorld({ gold: false });
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.refused).toBe(true);
    expect(r.line).toBe('mend nether: no golden armour piece to wear (piglins turn on a player who wears none): bring a golden helmet');
    expect(w.gotos).toHaveLength(0);
  });

  it('point 5: the walk to the portal finds no way back: back along the trail, then through the portal', async () => {
    let inNetherWalks = 0;
    const w = tripWorld({
      walk: (g) => {
        const goal = g as { type: string };
        if (goal.type !== 'any' && goal.type !== 'block') return true;
        // the first walk back to the portal in the Nether fails
        return !(w.fw.self.dimension === 1 && (goal.type === 'any' || goal.type === 'block') && inNetherWalks++ === 0);
      },
    });
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.back).toMatch(/^along the trail \(\d+ hops?\), then through the portal$/);
    expect(w.fw.self.dimension).toBe(0);
  });

  it('point 6: health under 14 ends the stay', async () => {
    const w = tripWorld();
    w.s.onDig = () => {
      w.s.health = 12;
    };
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(r.why).toBe('health 12 under 14');
    expect(r.quartz).toBe(1);
    expect(w.fw.self.dimension).toBe(0);
  });

  it('point 7: an elytra carried that is not mended is left at home and taken back; one worn and not mended: refused', async () => {
    const w = tripWorld({ spare: true });
    // the elytra mended is the damaged one in slot 9; the full one in slot 12 stays home
    const r = await runProcess(new NetherTripProcess(w.deps, { minutes: 3 }), w.tickFns);
    expect(w.s.parked).toEqual([12]);
    expect(w.s.fetched).toBe(1);
    expect(r.ok).toBe(true);
    const v = tripWorld({ elytraWorn: true });
    const r2 = await runProcess(new NetherTripProcess(v.deps, { minutes: 3 }), v.tickFns);
    expect(r2.refused).toBe(true);
    expect(r2.line).toMatch(/the elytra I wear would come along/);
  });

  it('a wrap-up (the mend job ended, !mend stop) brings the bot back from the stay', async () => {
    const w = tripWorld({ ores: [{ x: 14, y: -60, z: 8 }, { x: 15, y: -60, z: 8 }, { x: 16, y: -60, z: 8 }] });
    const p = new NetherTripProcess(w.deps, { minutes: 3 });
    w.s.onDig = () => p.wrapUp('!mend stop');
    const r = await runProcess(p, w.tickFns);
    expect(r.why).toBe('!mend stop');
    expect(r.quartz).toBe(1);
    expect(w.fw.self.dimension).toBe(0);
  });
});

// ---- the source -------------------------------------------------------------------------------------------------------

describe('the quartz trip as a source of experience (tasks/process/mend.ts, xp-plan)', () => {
  const base = (o: Partial<MendSourceState> = {}): MendSourceState => ({ points: 200, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 64, home: new Map(), tried: new Set(), ...o });
  const nether = { portal: { x: 100, y: 64, z: 0 }, walk: 100 };

  it('sourceRefusal: the kit, the vitals, and a portal whose reachable quartz the last trip mined out (before: chosen again)', () => {
    const ok = { gold: true, pickaxe: true, health: 20, food: 20 };
    expect(sourceRefusal(ok)).toBeUndefined();
    expect(sourceRefusal({ ...ok, gold: false })).toBe('no golden armour piece to wear there');
    expect(sourceRefusal({ ...ok, pickaxe: false })).toBe('no pickaxe');
    expect(sourceRefusal({ ...ok, food: 13 })).toBe('health or food under 14');
    // the last trip found the ores a walk reaches mined out: never again by the planner (an hour later too)
    expect(sourceRefusal({ ...ok, last: { agoMs: 3_600_000, mended: false, quartz: 19, minedOut: true } })).toBe('the quartz near the portal that a walk reaches is mined out (the last trip: 19 ores)');
    // ended for another reason without mending: 10 minutes, then again
    expect(sourceRefusal({ ...ok, last: { agoMs: 120_000, mended: false, quartz: 4, minedOut: false } })).toBe('the last trip ended 2 minutes ago');
    expect(sourceRefusal({ ...ok, last: { agoMs: 11 * 60_000, mended: false, quartz: 4, minedOut: false } })).toBeUndefined();
    expect(sourceRefusal({ ...ok, last: { agoMs: 60_000, mended: true, quartz: 30, minedOut: false } })).toBeUndefined();
    // refused: offered with why, never the planner's choice
    expect(planMendSource(base({ nether: { ...nether, refused: sourceRefusal({ ...ok, last: { agoMs: 0, mended: false, quartz: 0, minedOut: true } }) } }), { trips: true, critical: false }).kind).not.toBe('nether');
  });

  it('priced by time: the walk to the portal and back, the crossings, then the stay', () => {
    const o = netherOffer(nether, 200);
    expect(o.kind).toBe('nether');
    expect(o.ppm).toBeCloseTo(netherPpm(), 6);
    expect(o.setupS).toBeGreaterThan(2 * 100 / 5);
    expect(netherOffer(nether, 10).step?.minutes).toBe(3);
    // at most what one trip through a portal picks up, its share to the piece (the stays: 117 at the best portal of 40;
    // before: a 10-minute stay's 344, and a 6-minute stay asked for 200 points)
    expect(o.cap).toBeCloseTo(103.2, 6);
    expect(priceOffer(o, 300).points).toBeCloseTo(103.2, 6);
    expect(o.step).toMatchObject({ kind: 'nether', portal: nether.portal, minutes: 3 });
    expect(netherOffer({ ...nether, refused: 'no pickaxe' }, 10).refused).toBe('no pickaxe');
    expect(mendOffers(base({ nether })).map((x) => x.kind)).toContain('nether');
    expect(mendOffers(base({ nether, tried: new Set(['nether']) })).map((x) => x.kind)).not.toContain('nether');
  });

  it('a typed !mend takes it only when it is the fastest: over a carried smelt for a large need, not over the ore near for a small one', () => {
    const carried = new Map([['raw_iron', 64]]);
    expect(chooseMendSource(base({ carried, nether }))).toMatchObject({ kind: 'nether' });
    expect(chooseMendSource(base({ carried }))).toMatchObject({ kind: 'smelt' });
    expect(chooseMendSource(base({ points: 10, ore: { block: 'diamond_ore', count: 4 }, oreWalk: 6, nether }))).toMatchObject({ kind: 'mine' });
    expect(chooseMendSource(base({ carried, nether: { ...nether, refused: 'no golden armour piece to wear there' } }))).toMatchObject({ kind: 'smelt' });
    // the own furnace output still first
    expect(chooseMendSource(base({ furnaces: [{ x: 1, y: 64, z: 1 }], nether }))).toMatchObject({ kind: 'collect' });
  });

  it('the chore planner: the trip when fastest; a far portal loses to fishing for a small need', () => {
    const fish = { stand: { x: 5, y: 64, z: 0 }, water: { x: 9, y: 63, z: 0 }, walk: 6, rod: 'carried' as const, uses: 300, lure: 0 };
    expect(planMendSource(base({ nether, fish }), { trips: false, critical: false })).toMatchObject({ kind: 'nether' });
    expect(planMendSource(base({ points: 8, nether: { ...nether, walk: 600 }, fish }), { trips: false, critical: false })).toMatchObject({ kind: 'fish' });
  });

  it('a mend job runs the step through its own trip; a trip mend (`until`) never offers it', async () => {
    const steps: unknown[] = [];
    let left = 100;
    const jd = (): MendJobDeps => ({
      pieces: () => [{ name: 'elytra', where: 'carried', slot: 9, left, max: 432, mending: true, aside: false, wornOut: false }],
      hand: { want: undefined, job: false },
      furnaces: () => [],
      collect: () => Promise.resolve(0),
      carried: () => new Map(),
      rawFood: () => 0,
      fuelItems: () => 0,
      home: () => new Map(),
      withdraw: () => Promise.resolve(0),
      ore: () => undefined,
      run: () => Promise.resolve(undefined),
      now: () => 0,
      netherSource: () => nether,
      nether: (step) => {
        steps.push(step);
        left = 432;
        return Promise.resolve({ n: 40, why: 'mended' });
      },
    });
    const r = await new MendJob(jd(), undefined, 15).run();
    expect(steps).toHaveLength(1);
    expect(r.line).toMatch(/went to the Nether for quartz \(40 mined\)/);
    expect(r.uses).toBe(332);
    // a trip's own mend (until): no Nether
    left = 100;
    const probe = new MendJob(jd(), 'elytra', 5, { cap: () => 64, spent: () => undefined, plan: { trips: () => true, critical: () => true }, until: 300 });
    expect(probe.bestOffer(100)?.kind).not.toBe('nether');
  });
});

// ---- the afk registry ---------------------------------------------------------------------------------------------------

async function afkBot() {
  vi.useFakeTimers();
  const { conn, clients } = connSetup();
  const chat = new Chat(conn, { log: silentLogger, maxReplies: 100 });
  let m: Mobility | undefined;
  const COMMON: CommonTaskOptions = { nudgeIntervalS: 240, heartbeat: false, home: { x: 5, y: -60, z: 5 }, shelter: undefined, walk: true, respawnDelayMs: 2000 };
  const settings = new RuntimeSettings();
  const ctx: TaskContext = {
    name: 'afk',
    conn,
    metrics: new Metrics(),
    chat,
    log: silentLogger,
    version: '1.26.60',
    options: COMMON,
    values: { 'no-config': true, [SETTINGS_VALUE_KEY]: settings },
    taskConfig: {},
    logger: () => silentLogger,
    respawn: () => new RespawnController(conn),
    mobility: () => (m ??= createMobility(conn, { version: '1.26.60' })),
    clock: () => new WorldClock(conn),
  };
  const task = afkTask.create(ctx) as WalkingTask;
  const p = conn.connect(TARGET);
  await flush();
  const client = clients[0]!;
  client.spawn(7n);
  await p;
  const said: string[] = [];
  const origSay = chat.say.bind(chat);
  chat.say = (msg: string) => {
    said.push(msg);
    return origSay(msg);
  };
  const command = (text: string) => chat.handle({ type: 'announcement', source: 'Server', message: `[Server] ${text}`, body: text, xuid: '', truth: false });
  return { conn, client, chat, task, mob: m!, said, command, settings };
}

/** A user process named as the trip (the registry's dimension rule keeps it by name). */
class FakeTrip extends BaseProcess {
  readonly name = NETHER_TRIP;
  readonly kind = 'user' as const;
  get priority(): number {
    return PRIORITY.user;
  }
  protected run(): void {}
  protected halt(): void {}
  status() {
    return { line: 'the Nether for quartz' };
  }
}

describe('the afk registry and the trip (chat/commands-portal.ts, chat/commands-mend.ts)', () => {
  it('the trip is kept through the dimension change; other user processes stop (before: the trip stopped too)', async () => {
    const b = await afkBot();
    try {
      const trip = b.task.processes!.add(new FakeTrip());
      b.client.receive('change_dimension', { dimension: 1, position: { x: 100.5, y: 70, z: 50.5 }, respawn: false, loading_screen_id: 3 });
      expect(b.mob.world.self.dimension).toBe(1);
      expect(trip.done).toBe(false);
      expect(b.task.processes!.find(NETHER_TRIP)).toHaveLength(1);
    } finally {
      b.task.stop();
      b.conn.disconnect();
      vi.useRealTimers();
    }
  });

  it('!mend nether: off by default with how to turn it on; on, refused without a portal known', async () => {
    const b = await afkBot();
    try {
      expect(b.settings.get('mendNether')).toBe(false);
      b.command('!mend nether');
      expect(b.said.at(-1)).toBe('mend: the trip to the Nether is off (!set mendNether on turns it on)');
      b.settings.set('mendNether', true);
      b.command('!mend nether 99');
      expect(b.said.at(-1)).toBe('mend: !mend nether [<piece>] [minutes 1..10]');
    } finally {
      b.task.stop();
      b.conn.disconnect();
      vi.useRealTimers();
    }
  });
});
