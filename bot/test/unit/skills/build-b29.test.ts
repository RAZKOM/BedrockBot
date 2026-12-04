// Track B29 (decision 0167 addendum 4, docs/build.md "Room for what runs out next"): a live map art stopped twice in 40
// minutes with `my inventory is full (1 free slot): no slot for the dirt the build is out of (the home chests hold 244)
// and nothing more to park at home`: each round before had asked as much as filled the inventory (a throwaway kind the
// build places, cobblestone and dirt, counted free and had at once; the scaffold's stacks not counted; the take filling
// down to one free slot), so the next kind to run out had no slot, and the build's own blocks placed later were never
// parked. With the build stopped, the idle room chore then threw 473 of the cobblestone the art places.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { BuildController, roundLeftText, SLOT_MARGIN, type BuildHost } from '../../../src/chat/commands-build.ts';
import { silentLogger } from '../../../src/log.ts';
import { freeSlotsOf, HOME_TAKE_FREE } from '../../../src/skills/build/bill.ts';
import { BuildJob, type JobDeps, type RoundRoom } from '../../../src/skills/build/job.ts';
import { materialsOf, reserveWithout, usable } from '../../../src/skills/build/materials.ts';
import { planBuild, type Plan, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { BuildRunner, UNBOX_MIN } from '../../../src/skills/build/runner.ts';
import { add, type BuildBlock, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { maxStackOf } from '../../../src/skills/container/chest.ts';
import { planRoom, type RoomSlot } from '../../../src/skills/inventory/room.ts';
import { THROWAWAY_BLOCKS } from '../../../src/skills/survival/keeper.ts';
import { buildStockOf, setBuildStock } from '../../../src/tasks/process/build.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

const F = FLOOR_Y + 1;
const RESERVE = 32; // throwawayMin
const ROOM: RoundRoom = { margin: SLOT_MARGIN, keepFree: HOME_TAKE_FREE };
/** The fixed load of the live bot: 6 Mending pickaxes set aside and 448 loose rockets, 13 slots. */
const FIXED: Record<string, number> = { diamond_pickaxe: 6, firework_rocket: 448 };
const KIT = new Set(['diamond_pickaxe', 'firework_rocket', 'bread']);

interface Run { item: string; n: number }

/** The 36 slots of what `inv` holds, each kind in stacks of its size (FakeInventory keeps counts only). */
function stacked(inv: FakeInventory): ItemStack[] {
  const out: ItemStack[] = [];
  for (const [name, count] of inv.items) {
    const st = maxStackOf(name);
    for (let left = count; left > 0; left -= st) out.push({ name, count: Math.min(st, left), networkId: 0, metadata: 0 });
  }
  return out;
}

const counts = (runs: readonly Run[]): Map<string, number> => {
  const m = new Map<string, number>();
  for (const r of runs) m.set(r.item, (m.get(r.item) ?? 0) + r.n);
  return m;
};

/**
 * A map art of 2 or more sections in layers: the first is run by a fake runner whose steps left place `seq` in that order
 * (and `scaffolds` at once), the others place `later` (one record a section). `have` as the controller's (usable: the
 * throwaway reserve held back) unless given.
 */
function artJob(inv: FakeInventory, seq: readonly Run[], later: readonly Record<string, number>[], o: { have?: (it: string) => number; homeLoose?: ReadonlyMap<string, number>; scaffolds?: number; first?: Record<string, number> } = {}) {
  const w = new FlatWorld();
  const bot = new FakeBot(w, inv, { x: 0.5, y: F, z: -3.5 });
  const places: BuildBlock[] = [];
  const layer = (y: number, kinds: Map<string, number>): void => {
    let i = 0;
    for (const [name, n] of kinds) for (let k = 0; k < n; k++, i++) places.push({ pos: { x: i % 64, y, z: Math.floor(i / 64) }, name });
  };
  // (the first layer's cells: `first`, else the steps left; each layer a section of its own: two together exceed `max`)
  const first = o.first ? new Map(Object.entries(o.first)) : counts(seq);
  layer(F, first);
  later.forEach((m, i) => layer(F + 1 + i, new Map(Object.entries(m))));
  const spec: BuildSpec = { kind: 'file', label: 'art', places };
  const max = Math.max(...[first, ...later.map((m) => new Map(Object.entries(m)))].map((m) => [...m.values()].reduce((a, b) => a + b, 0)));
  const deps: JobDeps = {
    world: w,
    position: () => bot.feet,
    plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
    runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
    options: { scaffold: true, maxColumn: 6 },
    have: o.have ?? ((it) => usable(inv, it, { throwawayMin: RESERVE })),
    scaffoldHave: () => Math.max(0, THROWAWAY_BLOCKS.reduce((a, k) => a + inv.count(k), 0) - RESERVE),
    canFetch: () => true,
    ...(o.homeLoose ? { homeLoose: () => o.homeLoose! } : {}),
  };
  const job = new BuildJob(spec, { x: 0, y: F, z: 0 }, deps, { max });
  expect(job.sections.length).toBe(1 + later.length);
  (job as unknown as { runner: unknown }).runner = { remainingNeed: () => ({ items: counts(seq), scaffolds: o.scaffolds ?? 24, seq: [...seq], kept: 0 }) };
  return { job, bot, w };
}

/** A build host on `inv` with the inventory's real slots (stacks), the kit, and a park of whole slots to the home chests. */
function host(inv: FakeInventory, o: { progressFile?: string } = {}): BuildHost & { chests: Record<string, number> } {
  const w = new FlatWorld();
  const bot = new FakeBot(w, inv, { x: 0.5, y: F, z: -3.5 });
  const chests: Record<string, number> = {};
  return {
    chests,
    world: w,
    position: () => bot.feet,
    inventory: inv,
    throwawayMin: () => RESERVE,
    scaffold: () => true,
    processes: new ProcessManager(),
    runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
    dispatch: () => undefined,
    load: () => {
      throw new Error('no files');
    },
    say: () => undefined,
    log: silentLogger,
    slots: () => stacked(inv),
    kit: (n) => KIT.has(n),
    park: () => Promise.resolve({ parked: {} }),
    parkRoom: () => 50,
    homeChests: () => 2,
    parkSlots: (ix) => {
      const s = stacked(inv);
      const parked: Record<string, number> = {};
      for (const i of ix) {
        const x = s[i];
        if (!x) continue;
        parked[x.name] = (parked[x.name] ?? 0) + x.count;
      }
      for (const [k, n] of Object.entries(parked)) {
        inv.add(k, -n);
        chests[k] = (chests[k] ?? 0) + n;
      }
      return Promise.resolve({ parked });
    },
    ...(o.progressFile ? { progressFile: () => o.progressFile } : {}),
  };
}

/**
 * The round's take as the bill makes it (asks against what is had, the scaffold short as cobblestone: commands-build.ts
 * billFor), done on a copy of the inventory: the free slots after it, and the kinds the next sections need still short.
 */
function afterTake(inv: FakeInventory, need: Pick<Plan, 'materials' | 'scaffoldPeak'>, horizon: ReadonlyMap<string, number>): { free: number; open: string[] } {
  const r = { throwawayMin: RESERVE };
  const m = materialsOf(need, inv, r);
  const after = new FakeInventory(Object.fromEntries(inv.items));
  for (const [k, n] of Object.entries(need.materials)) after.add(k, Math.max(0, n - usable(inv, k, r)));
  after.add('cobblestone', m.scaffoldShort);
  const open = [...horizon].filter(([k, n]) => usable(after, k, r) < n).map(([k]) => k);
  return { free: freeSlotsOf(stacked(after)), open };
}

// the running section's steps left in build order, as the live art's rounds asked them (cobblestone, planks, terracotta
// and dirt, the dirt again later), and the section after it
const SEQ: Run[] = [
  { item: 'cobblestone', n: 430 },
  { item: 'oak_planks', n: 157 },
  { item: 'dark_oak_planks', n: 14 },
  { item: 'light_gray_terracotta', n: 448 },
  { item: 'dirt', n: 18 },
  { item: 'cobblestone', n: 300 },
  { item: 'light_gray_terracotta', n: 200 },
  { item: 'dirt', n: 120 },
  { item: 'white_wool', n: 64 },
];
const NEXT = { dirt: 300, light_gray_terracotta: 200, cobblestone: 200, white_wool: 100 };

/** A column of `height` at `base` whose top places `cells` (each `kinds[i]`), then `more` steps (as build-b27's). */
function columnPlan(base: Cell, height: number, cells: Cell[], kinds: string[], more: Step[] = []): Plan {
  const top = add(base, 0, height, 0);
  const steps: Step[] = [{ op: 'pillar', base, height }, ...cells.map((pos, i): Step => ({ op: 'place', pos, name: kinds[i]!, item: kinds[i]!, top })), { op: 'descend', base, height }, ...more];
  const placed = steps.flatMap((s) => (s.op === 'place' ? [{ pos: s.pos, name: s.name }] : []));
  const materials: Record<string, number> = {};
  for (const p of placed) materials[p.name] = (materials[p.name] ?? 0) + 1;
  return { spec: { kind: 'file', label: 'column', places: placed }, steps, work: placed.length, already: 0, occupied: 0, skipped: [], scaffolds: height, scaffoldPeak: height, materials, ms: 0 };
}

describe('Track B29: the scaffold never eats the build’s own blocks', () => {
  // the live map art's numbers: the art's dirt and cobblestone left to place over its sections, carried, at home
  const LIVE_HAVE: Record<string, number> = { dirt: 9, cobblestone: 357 };
  const LIVE_HOME = new Map([
    ['dirt', 244],
    ['cobblestone', 5454],
  ]);
  const liveJob = (o: { home?: ReadonlyMap<string, number>; have?: Record<string, number> } = {}) => {
    const inv = new FakeInventory({ ...FIXED, ...(o.have ?? LIVE_HAVE) });
    const have = (it: string): number => (o.have ?? LIVE_HAVE)[it] ?? 0;
    // the steps left of the running section and two sections after it: 222 dirt and 5 502 cobblestone in all
    return artJob(inv, [{ item: 'cobblestone', n: 502 }, { item: 'dirt', n: 22 }], [{ cobblestone: 2500, dirt: 100 }, { cobblestone: 2500, dirt: 100 }], { have, homeLoose: o.home ?? LIVE_HOME });
  };
  /** The kept columns of the sections run so far (decision 0160): a map art's columns stay and use their blocks up. */
  const keptSoFar = (job: BuildJob, blocks: number, sections: number): void => {
    Object.assign((job as unknown as { keptSeen: { blocks: number; sections: number } }).keptSeen, { blocks, sections });
  };

  it('the live numbers: dirt 222 on the bill, 9 carried, 244 at home; cobblestone 5 502, 357 and 5 454: the cobblestone has the surplus, and with the kept columns ahead the dirt is no scaffold at all', () => {
    const { job } = liveJob();
    expect(job.needAhead().get('dirt')).toBe(222);
    expect(job.needAhead().get('cobblestone')).toBe(5502);
    // the scaffold's use: the running section's 24 at once
    expect(job.scaffoldSurplus('dirt')).toBe(9 + 244 - 222 - 24);
    expect(job.scaffoldSurplus('cobblestone')).toBe(357 + 5454 - 5502 - 24);
    expect(job.scaffoldSurplus('netherrack')).toBeUndefined(); // (not the build's: any of it is scaffold)
    expect(job.scaffoldKinds()).toEqual({ ask: 'cobblestone', off: [], on: true });
    // 40 blocks a section kept so far: 80 more for the next two sections; the dirt no longer covers the art's need
    keptSoFar(job, 120, 3);
    (job as unknown as { surplusCache: unknown }).surplusCache = undefined;
    expect(job.scaffoldSurplus('dirt')).toBe(9 + 244 - 222 - 24 - 80);
    expect(job.scaffoldKinds()).toEqual({ ask: 'cobblestone', off: ['dirt'], on: true });
  });

  it('the pillar of a column whose own cell is cobblestone, with the art’s dirt carried: cobblestone (before: B27’s rank put the dirt first, the 9 carried went into the pillar)', async () => {
    const run = async (hook: boolean) => {
      const { job } = liveJob();
      const w = new FlatWorld();
      const base = { x: 5, y: F, z: 5 };
      const cell = { x: 6, y: F + 8, z: 5 };
      for (let y = F; y < cell.y; y++) w.set({ x: cell.x, y, z: cell.z }, 'stone');
      const plan = columnPlan(base, 8, [cell], ['cobblestone'], [{ op: 'place', pos: { x: 12, y: F, z: 0 }, name: 'dirt', item: 'dirt' }]);
      const bot = new FakeBot(w, new FakeInventory({ ...LIVE_HAVE, stone_pickaxe: 1 }), { x: 0.5, y: F, z: 0.5 });
      const r = new BuildRunner(plan, { ...bot.deps(), ...(hook ? { scaffoldSurplus: (k: string) => job.scaffoldSurplus(k) } : {}) });
      expect(await r.run()).toEqual({ state: 'done' });
      expect(w.name(cell)).toBe('cobblestone');
      return bot.log.filter((l) => l.endsWith('(pillar)')).map((l) => l.split(' ')[2]!);
    };
    const before = await run(false);
    expect(before.filter((k) => k === 'dirt').length).toBe(8);
    const after = await run(true);
    expect(after).toHaveLength(8);
    expect(after.every((k) => k === 'cobblestone')).toBe(true);
  });

  it('a kind the build is short of is no scaffold while another kind can be had: only it carried, the runner asks a round for the other', async () => {
    const { job } = liveJob();
    keptSoFar(job, 120, 3);
    const w = new FlatWorld();
    const base = { x: 5, y: F, z: 5 };
    const cell = { x: 6, y: F + 4, z: 5 };
    for (let y = F; y < cell.y; y++) w.set({ x: cell.x, y, z: cell.z }, 'stone');
    const plan = columnPlan(base, 4, [cell], ['dirt']);
    const bot = new FakeBot(w, new FakeInventory({ dirt: 40, stone_pickaxe: 1 }), { x: 0.5, y: F, z: 0.5 });
    const asked: string[][] = [];
    const r = new BuildRunner(plan, {
      ...bot.deps(),
      scaffoldSurplus: (k: string) => job.scaffoldSurplus(k),
      fetchMore: (items: readonly string[]) => {
        asked.push([...items]);
        return true;
      },
    });
    const end = await r.run();
    expect(end).toEqual({ state: 'restock', items: ['cobblestone'] });
    expect(bot.log.filter((l) => l.endsWith('(pillar)'))).toEqual([]);
  });

  it('the round asks its scaffold as the kind with the surplus and counts none of the short kind’s blocks (before: the carried dirt counted as scaffold, no scaffold asked)', () => {
    // the scaffold short: 40 scaffold blocks, 30 dirt and 20 cobblestone carried, 9 dirt the build's own
    const inv = new FakeInventory({ dirt: 30, cobblestone: 20 });
    const plan = { materials: { dirt: 9 }, scaffoldPeak: 40 };
    expect(materialsOf(plan, inv, { throwawayMin: 16 }).scaffoldShort).toBe(0);
    expect(materialsOf(plan, inv, { throwawayMin: 16 }, undefined, ['dirt']).scaffoldShort).toBe(20);
    // the live round: its asks say the kind and the kinds that are no scaffold; the bill counts the short under it
    const { job } = liveJob();
    keptSoFar(job, 120, 3);
    const need = job.roundNeed(20, maxStackOf);
    expect(need.scaffoldPeak).toBeGreaterThan(0);
    expect(need.scaffoldOff).toEqual(['dirt']);
    expect(need.scaffoldKind).toBe('cobblestone');
    const c = new BuildController(host(new FakeInventory({ ...FIXED, ...LIVE_HAVE })));
    const bill = c.billFor(need);
    expect(bill.scaffold?.item).toBe('cobblestone');
    expect(bill.scaffold?.kinds).not.toContain('dirt');
    expect(bill.scaffold?.short).toBeGreaterThan(0);
  });

  it('cobblestone short too: the kind the home chests hold beyond the build is asked; none anywhere: the rule is off (cobblestone, as before)', () => {
    const home = new Map([['dirt', 500]]);
    const notDirt = liveJob({ home, have: { cobblestone: 357 } });
    // the home's 500 dirt cover the art's 222 and the scaffold with 254 to spare; the cobblestone is 5 169 short
    expect(notDirt.job.scaffoldSurplus('dirt')).toBe(500 - 222 - 24);
    expect(notDirt.job.scaffoldKinds().off).toEqual(['cobblestone']);
    expect(notDirt.job.scaffoldKinds().ask).toBe('dirt');
    const none = liveJob({ home: new Map(), have: { cobblestone: 10, dirt: 9 } });
    expect(none.job.scaffoldKinds()).toEqual({ ask: 'cobblestone', off: [], on: false });
  });

  it('a kind the build is short of holds none of the throwaway reserve: its blocks count whole and the round brings the reserve’s share as the scaffold’s kind (before: 10 dirt with 4 cobblestone, the reserve kept the dirt and the rounds after were `out of dirt`)', () => {
    const inv = new FakeInventory({ dirt: 10, cobblestone: 4 });
    const r = { throwawayMin: 16 };
    // before: the reserve's 16 took the 4 cobblestone and 12 of the dirt
    expect(usable(inv, 'dirt', r)).toBe(0);
    const before = materialsOf({ materials: { dirt: 7 }, scaffoldPeak: 16 }, inv, r);
    expect(before.lines[0]).toMatchObject({ item: 'dirt', have: 0, missing: 7 });
    expect(before.reserveShort).toBe(2);
    // after: the reserve is the other kinds' only
    const off = reserveWithout(r, ['dirt']);
    expect(off.throwaway).toEqual(THROWAWAY_BLOCKS.filter((k) => k !== 'dirt'));
    expect(reserveWithout(r, [])).toBe(r);
    expect(usable(inv, 'dirt', off)).toBe(10);
    expect(usable(inv, 'cobblestone', off)).toBe(0);
    const m = materialsOf({ materials: { dirt: 7 }, scaffoldPeak: 16 }, inv, off, undefined, ['dirt']);
    expect(m.lines[0]).toMatchObject({ item: 'dirt', have: 10, missing: 0 });
    expect(m.reserveShort).toBe(12);
    expect(m.scaffoldShort).toBe(12);
    // the bill: no dirt asked of home; the scaffold's 12 and the reserve's 12 as cobblestone
    const h = host(inv);
    h.throwawayMin = () => 16;
    h.bill = () => ({ furnaceNear: () => false, home: () => new Map([['cobblestone', 500]]) });
    const c = new BuildController(h);
    const ask = { materials: { dirt: 7 }, scaffoldPeak: 16, scaffoldKind: 'cobblestone', scaffoldOff: ['dirt'] };
    const bill = c.billFor(ask);
    expect(bill.items.find((x) => x.item === 'dirt')).toMatchObject({ loose: 7, home: 0, short: 0 });
    expect(bill.bring).toEqual([{ item: 'cobblestone', n: 24 }]);
    expect(bill.get).toEqual([]);
    // (before: none of the dirt carried counted, home had none, so a `!get dirt`: the e2e's round mined the ground)
    const was = c.billFor({ materials: { dirt: 7 }, scaffoldPeak: 16 });
    expect(was.items.find((x) => x.item === 'dirt')?.loose).toBe(0);
    expect(was.get.map((g) => g.item)).toContain('dirt');
  });
});

describe('Track B29: a round leaves room for what runs out next', () => {
  const start = () => new FakeInventory({ ...FIXED, cobblestone: 100, bread: 20 });

  it('the live asks with 13 slots of fixed load: after the take a slot for each kind the next sections still need and the take’s (before: 2 free with 4 kinds short; on the live art the next round stopped on the full inventory)', () => {
    const inv = start();
    expect(freeSlotsOf(stacked(inv))).toBe(20);
    const { job } = artJob(inv, SEQ, [NEXT]);
    const c = new BuildController(host(inv));
    const need = c.roundAsks(job);
    const { free, open } = afterTake(inv, need, job.nextCounts());
    expect(open.length).toBeGreaterThan(0);
    expect(free).toBeGreaterThanOrEqual(Math.max(SLOT_MARGIN, open.length + HOME_TAKE_FREE));
    // the kinds that run out soonest come first: the first kinds of the steps left are asked, a later one is not
    expect(need.materials.cobblestone).toBeGreaterThan(0);
    expect(need.materials.oak_planks).toBe(157);
    expect(need.materials.white_wool ?? 0).toBe(0);
    // what it left out is said once, in plain words
    expect(need.left?.free).toBeGreaterThanOrEqual(open.length + HOME_TAKE_FREE);
    expect(roundLeftText(need.left)).toMatch(/^; left \d+ slots free for the kinds the next sections run out of \([a-z_, ]+\) and a take: .+ wait for a later round$/);
  });

  it('BuildJob.roundNeed with RoundRoom: the asks and the scaffold’s new stacks leave the reserve free (before: the slots filled, fewer free than the kinds short)', () => {
    const inv = start();
    const { job } = artJob(inv, SEQ, [NEXT], { scaffolds: 90 });
    const slots = freeSlotsOf(stacked(inv));
    const need = job.roundNeed(slots, maxStackOf, ROOM);
    const { free, open } = afterTake(inv, need, job.nextCounts());
    expect(free).toBeGreaterThanOrEqual(Math.max(SLOT_MARGIN, open.length + HOME_TAKE_FREE));
    // the scaffold is the running section's (no room left for more is not a reason to ask less of it)
    expect(need.scaffoldPeak).toBe(90);
    // before: the slots the round had (freeSlots: a throwaway kind's stacks counted free, less SLOT_MARGIN), no room rule
    const old = 36 - stacked(inv).filter((s) => !THROWAWAY_BLOCKS.includes(s.name)).length - SLOT_MARGIN;
    const before = afterTake(inv, job.roundNeed(old, maxStackOf), job.nextCounts());
    expect(before.free).toBeLessThan(before.open.length + HOME_TAKE_FREE);
  });

  it('a kind had covers itself: with no slot to spare what is carried of the next kinds is still asked (the bill takes nothing for it)', () => {
    const inv = new FakeInventory({ ...FIXED, light_gray_terracotta: 640, oak_planks: 640, bread: 20 });
    expect(freeSlotsOf(stacked(inv))).toBe(2);
    const { job } = artJob(inv, [{ item: 'light_gray_terracotta', n: 300 }, { item: 'oak_planks', n: 100 }, { item: 'dirt', n: 50 }], [NEXT]);
    const need = job.roundNeed(2, maxStackOf, ROOM);
    expect(need.materials).toMatchObject({ light_gray_terracotta: 300, oak_planks: 100 });
  });

  it('a kind carried in plenty for the next sections is not topped up for the ones after them (before: 600 more terracotta, 10 slots)', () => {
    const inv = new FakeInventory({ ...FIXED, bread: 20 });
    const boxed = 2000;
    const have = (it: string): number => (it === 'light_gray_terracotta' ? boxed : usable(inv, it, { throwawayMin: RESERVE }));
    const { job } = artJob(inv, [{ item: 'light_gray_terracotta', n: 100 }], [{ light_gray_terracotta: 500 }, { light_gray_terracotta: 1000 }, { light_gray_terracotta: 1000 }], { have, homeLoose: new Map([['light_gray_terracotta', 5000]]), first: { light_gray_terracotta: 1000 } });
    expect(job.roundNeed(20, maxStackOf).materials.light_gray_terracotta).toBe(2600);
    expect(job.roundNeed(20, maxStackOf, ROOM).materials.light_gray_terracotta).toBe(100);
  });

  it('more kinds open than half the slots: the room kept is half of them and the asks take the other half (a slot each kind open would leave the round one stack)', () => {
    const inv = new FakeInventory({ ...FIXED, bread: 20 });
    const KINDS = ['stone', 'granite', 'diorite', 'andesite', 'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'white_wool', 'green_wool', 'moss_block', 'glass', 'bricks', 'sandstone', 'smooth_stone', 'quartz_block', 'polished_andesite', 'polished_diorite', 'polished_granite', 'mud_bricks', 'tuff', 'calcite', 'deepslate_bricks'];
    const { job } = artJob(inv, KINDS.map((item) => ({ item, n: 100 })), [{ stone: 100 }]);
    const need = job.roundNeed(20, maxStackOf, ROOM);
    const stacks = Object.entries(need.materials).reduce((a, [k, n]) => a + Math.ceil(n / maxStackOf(k)), 0);
    expect(Object.keys(need.materials).length).toBeGreaterThan(1);
    // the asks and the take's transit slot within the half the reserve leaves
    expect(stacks + 1).toBeLessThanOrEqual(10);
    expect(stacks).toBeGreaterThanOrEqual(8);
  });

  it('roundLeftText: nothing left out, nothing said', () => {
    expect(roundLeftText(undefined)).toBe('');
    expect(roundLeftText({ free: 6, open: ['dirt'], out: {}, scaffold: 0 })).toBe('');
    expect(roundLeftText({ free: 6, open: ['dirt', 'white_wool'], out: { cobblestone: 192 }, scaffold: 40 })).toBe('; left 6 slots free for the kinds the next sections run out of (dirt, white_wool) and a take: 192 cobblestone, 40 scaffold blocks wait for a later round');
  });
});

describe('Track B29: a round with no slot parks the build’s own blocks placed latest', () => {
  // the inventory full: the fixed load, and the art's own blocks; out of dirt, which the home chests hold
  const full = () => new FakeInventory({ ...FIXED, light_gray_terracotta: 448, white_wool: 256, oak_planks: 192, cobblestone: 300, dark_oak_planks: 128, smooth_stone: 128 });
  const seq: Run[] = [
    { item: 'dirt', n: 18 },
    { item: 'light_gray_terracotta', n: 300 },
    { item: 'oak_planks', n: 150 },
    { item: 'cobblestone', n: 200 },
    { item: 'smooth_stone', n: 100 },
    { item: 'dark_oak_planks', n: 100 },
    { item: 'dirt', n: 100 },
  ];
  interface Room { makeRoom(job: BuildJob, items: readonly string[], keep: Readonly<Record<string, number>>, cancelled: () => boolean, later?: Record<string, number>): Promise<string | undefined> }

  it('0 free slots: the kind placed latest goes home, as few slots as leave UNBOX_MIN free (before: no room made, the round stopped)', async () => {
    const inv = full();
    expect(freeSlotsOf(stacked(inv))).toBe(0);
    const { job } = artJob(inv, seq, [{ white_wool: 300, dirt: 200 }]);
    const h = host(inv);
    const c = new BuildController(h);
    const later: Record<string, number> = {};
    const made = await (c as unknown as Room).makeRoom(job, ['dirt'], {}, () => false, later);
    expect(made).toBe('made room at home: put 192 white_wool (placed later; a later round brings them back) into the chests (0 -> 3 free slots)');
    expect(later).toEqual({ white_wool: 192 });
    expect(freeSlotsOf(stacked(inv))).toBe(UNBOX_MIN);
    for (const k of Object.keys(FIXED)) expect(inv.count(k)).toBe(FIXED[k]);
    expect(inv.count('light_gray_terracotta')).toBe(448);
  });

  it('laterSlots: latest first; never the kind the round is for, the next cell’s or the kit; a throwaway kind last and only beyond the scaffold and the reserve', () => {
    const inv = full();
    const { job } = artJob(inv, seq, [{ white_wool: 300, dirt: 200 }]);
    const c = new BuildController(host(inv));
    const slots = stacked(inv);
    const names = c.laterSlots(job, ['dirt']).map((i) => slots[i]!.name);
    expect([...new Set(names)]).toEqual(['white_wool', 'dark_oak_planks', 'smooth_stone', 'oak_planks', 'light_gray_terracotta', 'cobblestone']);
    // 300 cobblestone carried, 32 the reserve, 24 the section's scaffold: 244 may go (the 44 and 3 of the 64s)
    expect(names.filter((n) => n === 'cobblestone').length).toBe(4);
    const next = artJob(inv, [{ item: 'light_gray_terracotta', n: 10 }, ...seq], [{ white_wool: 300 }]).job;
    expect(c.laterSlots(next, ['dirt']).map((i) => slots[i]!.name)).not.toContain('light_gray_terracotta');
  });

  it('nothing of the build’s own can go (only the kit and the next cell’s kind): no room made, the stop as before', async () => {
    const inv = new FakeInventory({ ...FIXED, light_gray_terracotta: 64 * 23 });
    expect(freeSlotsOf(stacked(inv))).toBe(0);
    const { job } = artJob(inv, [{ item: 'light_gray_terracotta', n: 2000 }, { item: 'dirt', n: 50 }], [{ dirt: 300 }]);
    const c = new BuildController(host(inv));
    expect(await (c as unknown as Room).makeRoom(job, ['dirt'], {}, () => false, {})).toBeUndefined();
  });
});

describe('Track B29: a build that can still go on keeps its blocks from the room chore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'b29-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const progress = (name: string, state: 'stopped' | 'done', count: number): string => {
    const file = join(dir, `${name}.json`);
    const box = { min: { x: 0, y: F, z: 0 }, max: { x: 9, y: F, z: 9 } };
    writeFileSync(file, JSON.stringify({ v: 1, args: ['file', 'art', '0', String(F), '0'], feet: { x: 0, y: F, z: 0 }, label: 'file art at 0 -60 0', kind: 'file', box, total: 100, count, done: '', state, fetch: true, kinds: { boxes: [], items: ['cobblestone', 'light_gray_terracotta'] }, at: new Date(0).toISOString() }));
    return file;
  };
  // away from home, 2 free slots: 9 stacks of cobblestone (576) and 25 of terracotta
  const slots: RoomSlot[] = [...Array.from({ length: 9 }, (_, i) => ({ slot: i, name: 'cobblestone', count: 64 })), ...Array.from({ length: 25 }, (_, i) => ({ slot: 9 + i, name: 'light_gray_terracotta', count: 64 }))];
  const stone = (task: object) => planRoom(slots, { stoneKeep: 64, wanted: new Set(buildStockOf(task)) }).steps.filter((s) => s.kind === 'stone');

  it('stopped with cells left: its items and scaffold kinds are its stock, never thrown as stone (before: 512 cobblestone dropped, dropStone 64)', () => {
    const c = new BuildController(host(new FakeInventory(), { progressFile: progress('stopped', 'stopped', 40) }));
    const task = {};
    setBuildStock(task, () => c.stockKinds());
    expect(buildStockOf(task)).toEqual(expect.arrayContaining(['cobblestone', 'light_gray_terracotta', ...THROWAWAY_BLOCKS]));
    expect(stone(task)).toEqual([]);
  });

  it('done: none; the room chore keeps dropStone of each stone kind as before', () => {
    const c = new BuildController(host(new FakeInventory(), { progressFile: progress('done', 'done', 100) }));
    const task = {};
    setBuildStock(task, () => c.stockKinds());
    expect(buildStockOf(task)).toEqual([]);
    expect(stone(task)).toEqual([{ kind: 'stone', name: 'cobblestone', count: 512, keep: 64, slots: 8 }]);
  });

  it('no build at all: none', () => {
    const c = new BuildController(host(new FakeInventory()));
    expect(c.stockKinds()).toEqual([]);
    expect(buildStockOf({})).toEqual([]);
  });
});
