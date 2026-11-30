// Track B20 (ADR 0149, docs/build.md "Cells no walk of the plan reaches"): a plan made where no walk of the planner gets
// near some cells (the bot outside a walled house) says so with a stand that would place each, and a job walks there by
// the navigator and plans the section again; a block the mine digs as it is is got, not crafted from raw materials that
// must be got too; a block of another dimension is no raw material; a get that brought none is no raw of a craft.
import { describe, expect, it } from 'vitest';
import { billOf } from '../../../src/skills/build/bill.ts';
import { BuildJob, WALK_IN_TRIES, type JobDeps } from '../../../src/skills/build/job.ts';
import { NO_STAND_REACHED, planBuild, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import type { BuildSpec, Cell } from '../../../src/skills/build/types.ts';
import { planChain } from '../../../src/skills/craft/chain.ts';
import type { Recipe } from '../../../src/skills/craft/recipes.ts';
import { minedOnlyIn, notGotIn } from '../../../src/skills/items/catalog.ts';
import { NETHER, OVERWORLD, THE_END } from '../../../src/world/dimension.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { FakeBot, FakeInventory, FlatWorld } from './build-fakes.ts';

const F = -60;

/** A ring of stone 3 high round (0, 0) at distance `r` (no gap: no walk of the planner gets in). */
function walled(w: FlatWorld, r: number): void {
  for (let i = -r; i <= r; i++) {
    for (let y = F; y < F + 3; y++) {
      for (const [x, z] of [
        [i, -r],
        [i, r],
        [-r, i],
        [r, i],
      ] as const) {
        w.set({ x, y, z }, 'stone');
      }
    }
  }
}

describe('cells no walk of the plan reaches (Track B20)', () => {
  const area = { min: { x: -10, y: F - 2, z: -10 }, max: { x: 10, y: F + 6, z: 10 } };

  it('a plain cell and a water cell inside a wall, planned from outside: skipped as not reached, each with a stand inside that places it', () => {
    const w = new FlatWorld();
    walled(w, 6);
    const spec: BuildSpec = {
      kind: 'file',
      label: 'inside',
      places: [
        { pos: { x: 0, y: F, z: 0 }, name: 'stone' },
        { pos: { x: 1, y: F, z: 0 }, name: 'water', states: { liquid_depth: 0 } },
      ],
    };
    const plan = planBuild(w, spec, { start: { x: -8, y: F, z: 0 }, area, scaffold: true, maxColumn: 6 });
    expect(plan.work).toBe(0);
    expect(plan.skipped.map((s) => s.reason).sort()).toEqual([NO_STAND_REACHED, `water: ${NO_STAND_REACHED}`]);
    expect(plan.unreached).toHaveLength(2);
    for (const u of plan.unreached!) {
      // (the stand is inside the wall and in reach of its cell)
      expect(Math.abs(u.stand.x)).toBeLessThan(6);
      expect(Math.abs(u.stand.z)).toBeLessThan(6);
      expect(Math.hypot(u.stand.x - u.pos.x, u.stand.z - u.pos.z)).toBeLessThanOrEqual(5.5);
    }
    // from that stand both are placed (before: the same plan, so every such cell stayed skipped)
    const again = planBuild(w, spec, { start: plan.unreached![0]!.stand, area, scaffold: true, maxColumn: 6 });
    expect(again.skipped).toEqual([]);
    expect(again.work).toBe(2);
    expect(again.unreached).toBeUndefined();
  });

  it('a cell some walk gets near but no stand gives its states is no unreached cell', () => {
    const w = new FlatWorld();
    // a log whose axis faces (x) are both stone: no click gives it, from anywhere
    w.set({ x: -1, y: F, z: 0 }, 'stone');
    w.set({ x: 1, y: F, z: 0 }, 'stone');
    w.set({ x: -1, y: F - 1, z: 0 }, 'stone');
    const spec: BuildSpec = { kind: 'file', label: 'log', places: [{ pos: { x: 0, y: F + 1, z: 5 }, name: 'stone' }] };
    const plan = planBuild(w, spec, { start: { x: 0, y: F, z: 3 }, area, scaffold: true, maxColumn: 6 });
    expect(plan.unreached).toBeUndefined();
  });

  /** A job of `places` with the bot at `feet`; `walk` moves it (the navigator), or undefined: no approach. */
  function job(places: BuildSpec['places'], feet: Cell, walk?: (bot: FakeBot, c: Cell) => boolean) {
    const w = new FlatWorld();
    walled(w, 5);
    const bot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 32 }), { x: feet.x + 0.5, y: feet.y, z: feet.z + 0.5 });
    const lines: string[] = [];
    const walks: Cell[] = [];
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      ...(walk ? { approach: (c: Cell) => (walks.push(c), Promise.resolve(walk(bot, c))) } : {}),
      log: { info: (m: string) => void lines.push(m), warn: () => {}, error: () => {}, debug: () => {} },
    };
    return { w, bot, lines, walks, job: new BuildJob({ kind: 'file', label: 'inside', places }, { x: 0, y: F, z: 0 }, deps, { max: 4096 }) };
  }
  const centre = [{ pos: { x: 0, y: F, z: 0 }, name: 'stone' }];

  it('a job planned from outside the wall walks to the stand inside and plans the section again: done, nothing skipped', async () => {
    const t = job(centre, { x: -8, y: F, z: 0 }, (bot, c) => ((bot.feet = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 }), true));
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(t.walks).toHaveLength(1);
    expect(t.job.stats.placed).toBe(1);
    expect(t.job.stats.skipped).toEqual([]);
    expect(t.w.name({ x: 0, y: F, z: 0 })).toBe('stone');
    expect(t.lines.some((l) => /^build: section 1 of 1: 1 cell no walk from -8 -60 0 gets to \(first at 0 -60 0\): walking to -?\d+ -60 -?\d+ and planning again$/.test(l))).toBe(true);
    expect(t.lines.some((l) => /^build: section 1 planned again from .*: 0 cells no walk gets to \(1 before\), 0 skipped \(1 before\)$/.test(l))).toBe(true);
  });

  it('no walk gets there (or no navigator): the cell is skipped as not reached, after one try', async () => {
    const stuck = job(centre, { x: -8, y: F, z: 0 }, () => false);
    expect(await stuck.job.run()).toEqual({ state: 'done' });
    expect(stuck.walks).toHaveLength(2); // (one for the section, one for the sweep of its skipped cell)
    expect(stuck.job.stats.skipped.map((s) => s.reason)).toEqual([NO_STAND_REACHED]);
    expect(stuck.lines.some((l) => l.includes('did not move me'))).toBe(true);
    const none = job(centre, { x: -8, y: F, z: 0 });
    expect(await none.job.run()).toEqual({ state: 'done' });
    expect(none.job.stats.skipped.map((s) => s.reason)).toEqual([NO_STAND_REACHED]);
  });

  it('each walk that gets the plan no further ends the walks; at most WALK_IN_TRIES', async () => {
    // a walk that moves the bot one block along the outside each time: no plan from there reaches more
    const t = job(centre, { x: -8, y: F, z: 0 }, (bot) => ((bot.feet = { ...bot.feet, z: bot.feet.z + 1 }), true));
    expect(await t.job.run()).toEqual({ state: 'done' });
    // (each section planned again once: no fewer cells cut off, so no second walk; the section and its sweep)
    expect(t.walks).toHaveLength(2);
    expect(WALK_IN_TRIES).toBe(3);
    expect(t.job.stats.skipped.map((s) => s.reason)).toEqual([NO_STAND_REACHED]);
  });
});

describe('a block the mine digs as it is is got, not crafted from raw materials that must be got too (Track B20)', () => {
  const rec = (out: string, n: number, ins: Record<string, number>): Recipe => ({
    id: `minecraft:${out}`,
    networkId: 1,
    shaped: false,
    width: 0,
    height: 0,
    input: Object.entries(ins).map(([name, count]) => ({ name, count, metadata: 32767 })),
    output: [{ name: out, count: n, networkId: 1, metadata: 0, blockRuntimeId: 0 }],
    block: 'crafting_table',
    priority: 0,
  });
  // the server's chain (Bedrock 1.26): andesite stairs from andesite, andesite from diorite and cobblestone, diorite
  // from quartz and cobblestone
  const all = [rec('andesite_stairs', 4, { andesite: 6 }), rec('andesite', 2, { diorite: 1, cobblestone: 1 }), rec('diorite', 2, { quartz: 2, cobblestone: 2 })];
  const index = { byOutput: (item: string) => all.filter((r) => r.output[0]!.name === item) };
  const slots: (ItemStack | null)[] = [{ name: 'cobblestone', count: 64, networkId: 0, metadata: 0 }];

  it('the chain: andesite with `got` is left missing (got), without it crafted from diorite from quartz as before', () => {
    const raw = (i: string) => ['andesite', 'diorite', 'quartz', 'cobblestone'].includes(i);
    const before = planChain(index, [{ item: 'andesite_stairs', n: 4 }], slots, { tableNear: true, raw });
    expect(before.missing).toEqual([{ item: 'quartz', n: 4 }]);
    const p = planChain(index, [{ item: 'andesite_stairs', n: 4 }], slots, { tableNear: true, raw, got: (i) => ['andesite', 'diorite'].includes(i) });
    expect(p.missing).toEqual([{ item: 'andesite', n: 6 }]);
    expect(p.steps.map((s) => s.item)).toEqual(['andesite_stairs']);
    // andesite whose inputs are carried is still crafted (nothing more to get)
    const carried = planChain(index, [{ item: 'andesite_stairs', n: 4 }], [...slots, { name: 'diorite', count: 6, networkId: 0, metadata: 0 }], { tableNear: true, raw, got: (i) => i === 'andesite' });
    expect(carried.missing).toEqual([]);
    expect(carried.steps.map((s) => s.item)).toEqual(['andesite', 'andesite_stairs']);
  });

  it('the bill: andesite stairs with cobblestone carried get andesite (before: `!get quartz`)', () => {
    const bill = billOf({ need: new Map([['andesite_stairs', 4]]), loose: new Map([['cobblestone', 64]]), recipes: index, chain: { tableNear: true } });
    expect(bill.cannot).toEqual([]);
    expect(bill.get.map((g) => g.item)).toEqual(['andesite']);
    expect(bill.crafts.map((c) => c.item)).toEqual(['andesite_stairs']);
  });

  it('the bill: quartz is no raw material in the overworld (mined in the nether only); in the nether it is', () => {
    const need = new Map([['diorite', 4]]);
    const loose = new Map([['cobblestone', 64]]);
    const over = billOf({ need, loose, recipes: index, chain: { tableNear: true }, dimension: OVERWORLD });
    expect(over.get.map((g) => g.item)).toEqual(['diorite']);
    const quartz = billOf({ need: new Map([['quartz', 4]]), loose, recipes: index, chain: { tableNear: true }, dimension: OVERWORLD });
    expect(quartz.cannot).toEqual([{ item: 'quartz', n: 4, why: 'quartz is mined in the nether only, and I am in the overworld' }]);
    const nether = billOf({ need: new Map([['quartz', 4]]), loose, recipes: index, chain: { tableNear: true }, dimension: NETHER });
    expect(nether.cannot).toEqual([]);
    expect(nether.get.map((g) => g.item)).toEqual(['quartz']);
  });

  it('the bill: a get that brought none this round is no raw of a craft (the chain takes another way), still got for itself', () => {
    // a block with two recipes: from quartz (first), or from andesite and cobblestone
    const two = [{ ...rec('chiselled', 1, { quartz: 1 }), priority: 0 }, { ...rec('chiselled', 1, { andesite: 1, cobblestone: 1 }), priority: 1 }];
    const idx = { byOutput: (i: string) => two.filter((r) => r.output[0]!.name === i) };
    const loose = new Map([['cobblestone', 64]]);
    const need = new Map([['chiselled', 2]]);
    const before = billOf({ need, loose, recipes: idx, chain: { tableNear: true } });
    expect(before.get.map((g) => g.item)).toEqual(['quartz']);
    const after = billOf({ need, loose, recipes: idx, chain: { tableNear: true }, failed: new Set(['quartz']) });
    expect(after.get.map((g) => g.item)).toEqual(['andesite']);
    expect(after.crafts.map((c) => c.item)).toEqual(['chiselled']);
    // the build's own quartz is still got (the fetch's own checks stop a get that brings none again)
    const own = billOf({ need: new Map([['quartz', 4]]), loose, recipes: idx, chain: { tableNear: true }, failed: new Set(['quartz']) });
    expect(own.get.map((g) => g.item)).toEqual(['quartz']);
  });

  it('the bill: a failed get rules out every item got the same way (no tree for oak logs: none for acacia logs either)', () => {
    // a table from 4 planks of any kind, each kind's planks from its logs (the server sends a recipe for every kind)
    const table: Recipe = { ...rec('crafting_table', 1, {}), input: [{ tag: 'minecraft:planks', count: 4, metadata: 32767 }] };
    const kinds = ['oak', 'acacia', 'birch'];
    const recipes = [table, ...kinds.map((k) => rec(`${k}_planks`, 4, { [`${k}_log`]: 1 }))];
    const idx = { byOutput: (i: string) => recipes.filter((r) => r.output[0]!.name === i), outputs2: () => recipes.map((r) => r.output[0]!.name) };
    const need = new Map([['crafting_table', 1]]);
    const loose = new Map<string, number>();
    const before = billOf({ need, loose, recipes: idx, chain: {} });
    expect(before.get.map((g) => g.item)).toEqual(['oak_log']);
    // (before this rule the next bill asked `!get acacia_log`, then birch, cherry, mangrove..., 20 s each)
    const after = billOf({ need, loose, recipes: idx, chain: {}, failed: new Set(['oak_log']) });
    expect(after.get.map((g) => g.item).filter((i) => i !== 'oak_log')).toEqual([]);
    // with no other way the failed get makes nothing a cannot: the bill as if it had not failed (the fetch's checks stop it)
    expect(after.cannot).toEqual([]);
    expect(after.get.map((g) => g.item)).toEqual(['oak_log']);
  });

  it('the catalog: the blocks generated in one dimension only', () => {
    expect(minedOnlyIn('quartz')).toBe(NETHER);
    expect(minedOnlyIn('netherrack')).toBe(NETHER);
    expect(minedOnlyIn('andesite')).toBeUndefined();
    expect(minedOnlyIn('oak_log')).toBeUndefined();
    expect(notGotIn('quartz', OVERWORLD)).toBe('quartz is mined in the nether only, and I am in the overworld');
    expect(notGotIn('quartz', THE_END)).toBe('quartz is mined in the nether only, and I am in the end');
    expect(notGotIn('quartz', NETHER)).toBeUndefined();
    expect(notGotIn('quartz', undefined)).toBeUndefined();
    expect(notGotIn('cobblestone', NETHER)).toBeUndefined();
  });
});
