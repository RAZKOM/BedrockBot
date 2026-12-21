// decision 0146, docs/build.md "Layered blocks": layered cells (snow layers, sea pickles, candles) counted by
// layer in the plan, the bill, a round's want and the runner's takes; a part-filled cell topped up (resume, plan,
// runner), a higher one `another block`; snow got from snowballs (`!get snowball`, the server's two recipes); snow that
// melts checked once more before `done` within a bound, and the cells by a strong block light counted.
import { readFileSync } from 'node:fs';
import { BuildController, type BuildHost } from '../../../src/chat/commands-build.ts';
import type { ChatLine } from '../../../src/core/text.ts';
import { silentLogger } from '../../../src/log.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { describe, expect, it } from 'vitest';
import { billOf, getHow, SNOW_ITEMS } from '../../../src/skills/build/bill.ts';
import { BuildJob, layersNote, placeSections, type JobDeps } from '../../../src/skills/build/job.ts';
import { blockLight, MELT_ROUNDS, meltsAt, melts } from '../../../src/skills/build/melt.ts';
import { planBuild, planLine, type Plan, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { BuildRunner, type RunnerHooks } from '../../../src/skills/build/runner.ts';
import { itemsLeft, layerFill, layeredOf, placementOf, type Placement } from '../../../src/skills/build/states.ts';
import type { BuildBlock, BuildSpec, Cell } from '../../../src/skills/build/types.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { lookup, minedItem } from '../../../src/skills/items/catalog.ts';
import { minedBlockFor } from '../../../src/skills/items/obtain.ts';
import { resolveTargets } from '../../../src/skills/mine/miner.ts';
import { FakeBot, FakeInventory, FlatWorld, type FakeClick } from './build-fakes.ts';

const F = -60;
const START: Cell = { x: 0, y: F, z: 0 };
const pl = (name: string, states: Record<string, unknown> = {}): Placement => {
  const p = placementOf({ name, states });
  if (!('family' in p)) throw new Error(`no placement for ${name}`);
  return p;
};
const snow = (h: number) => ({ name: 'snow_layer', states: { height: h } });
const snowAt = (x: number, z: number, h: number): BuildBlock => ({ pos: { x, y: F, z }, ...snow(h) });

/** The game's rules for the layered blocks: a first click places one, a click on it adds one (measured, build-measure). */
const server: FakeClick = (_p, o, _eye, item, here) => {
  const COUNT: Record<string, string> = { snow_layer: 'height', sea_pickle: 'cluster_count', candle: 'candles' };
  const state = COUNT[item];
  if (!state) return { name: item };
  if (o.merge) return here.name === item ? { name: item, states: { ...here.states, [state]: Number(here.states?.[state] ?? 0) + 1 } } : undefined;
  return { name: item, states: { [state]: 0 } };
};

function jobDeps(bot: FakeBot, extra: Partial<JobDeps> = {}): JobDeps {
  return {
    world: bot.world,
    position: () => bot.feet,
    plan: (s: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(bot.world, s, o)),
    runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
    options: { scaffold: true, maxColumn: 6, safeEdge: 3 },
    have: (it) => bot.inv.count(it),
    log: undefined,
    ...extra,
  };
}

const progressOf = (spec: BuildSpec): BuildProgress => {
  const xs = spec.places.map((p) => p.pos);
  const min = { x: Math.min(...xs.map((c) => c.x)), y: Math.min(...xs.map((c) => c.y)), z: Math.min(...xs.map((c) => c.z)) };
  const max = { x: Math.max(...xs.map((c) => c.x)), y: Math.max(...xs.map((c) => c.y)), z: Math.max(...xs.map((c) => c.z)) };
  return new BuildProgress(undefined, { args: [], feet: START, label: spec.label, kind: spec.kind, box: { min, max }, total: spec.places.length, fetch: true });
};

describe('layered placements (Track B17)', () => {
  it('snow layers, sea pickles and candles are layered by their count state; slabs, candle cakes and plain blocks are not', () => {
    expect(layeredOf(pl('snow_layer', { height: 3 }))).toEqual({ state: 'height', want: 3 });
    expect(layeredOf(pl('sea_pickle', { cluster_count: 2, dead_bit: false }))).toEqual({ state: 'cluster_count', want: 2 });
    expect(layeredOf(pl('white_candle', { candles: 1, lit: false }))).toEqual({ state: 'candles', want: 1 });
    expect(layeredOf(pl('snow_layer', { height: 0 }))).toEqual({ state: 'height', want: 0 });
    expect(layeredOf(pl('oak_double_slab', { 'minecraft:vertical_half': 'bottom' }))).toBeUndefined();
    expect(layeredOf(pl('white_candle_cake', { lit: false }))).toBeUndefined();
    expect(layeredOf(pl('stone'))).toBeUndefined();
  });

  it('a cell counts what it lacks: 4 layers wanted, 2 there: 2; as many: none; more: none and `high`; another block: all', () => {
    const p = pl('snow_layer', { height: 3 });
    expect(itemsLeft(p, undefined)).toEqual([['snow_layer', 4]]);
    expect(itemsLeft(p, { name: 'air' })).toEqual([['snow_layer', 4]]);
    expect(itemsLeft(p, snow(1))).toEqual([['snow_layer', 2]]);
    expect(layerFill(p, snow(1))).toMatchObject({ fill: 'low', have: 1, want: 3 });
    expect(itemsLeft(p, snow(3))).toEqual([]);
    expect(layerFill(p, snow(3))?.fill).toBe('done');
    expect(itemsLeft(p, snow(5))).toEqual([]);
    expect(layerFill(p, snow(5))?.fill).toBe('high');
    expect(itemsLeft(p, { name: 'stone' })).toEqual([['snow_layer', 4]]);
    // a candle: `candles` 2 is 3 candles; one there (0): 2 more
    expect(itemsLeft(pl('white_candle', { candles: 2 }), { name: 'white_candle', states: { candles: 0 } })).toEqual([['white_candle', 2]]);
    // a cell of a plain block is all of it, whatever is there
    expect(itemsLeft(pl('stone'), { name: 'stone' })).toEqual([['stone', 1]]);
  });
});

describe('the plan counts by layer and tops up (Track B17)', () => {
  it('a lower snow cell and a lower pickle are placed onto (only what they lack), a higher snow cell is left and said', () => {
    const w = new FlatWorld();
    w.set({ x: 2, y: F, z: 0 }, 'snow_layer', { height: 1 });
    w.set({ x: 3, y: F, z: 0 }, 'snow_layer', { height: 5 });
    w.set({ x: 4, y: F, z: 0 }, 'snow_layer', { height: 3 });
    w.set({ x: 5, y: F, z: 0 }, 'sea_pickle', { cluster_count: 0 });
    const spec: BuildSpec = {
      kind: 'file',
      label: 'layers',
      places: [snowAt(2, 0, 3), snowAt(3, 0, 3), snowAt(4, 0, 3), { pos: { x: 5, y: F, z: 0 }, name: 'sea_pickle', states: { cluster_count: 2, dead_bit: false } }, snowAt(6, 0, 3)],
    };
    const plan = planBuild(w, spec, { start: START });
    expect(plan.materials).toEqual({ snow_layer: 2 + 4, sea_pickle: 2 });
    expect(plan).toMatchObject({ work: 3, already: 1, occupied: 1, higher: 1 });
    expect(plan.steps.filter((s) => s.op === 'place').map((s) => 'pos' in s && s.pos.x)).toEqual(expect.arrayContaining([2, 5, 6]));
    expect(planLine(plan)).toContain('1 occupied (left; 1 with more layers than the file)');
  });

  it('the runner tops the lower cells up with clicks on the block itself and leaves the higher one: every cell at the file', async () => {
    const w = new FlatWorld();
    w.set({ x: 2, y: F, z: 3 }, 'snow_layer', { height: 1 });
    w.set({ x: 3, y: F, z: 3 }, 'snow_layer', { height: 6 });
    w.set({ x: 5, y: F, z: 3 }, 'sea_pickle', { cluster_count: 0 });
    const places = [snowAt(2, 3, 3), snowAt(3, 3, 3), { pos: { x: 5, y: F, z: 3 }, name: 'sea_pickle', states: { cluster_count: 2 } }, snowAt(6, 3, 2)];
    const spec: BuildSpec = { kind: 'file', label: 'layers', places };
    const plan = planBuild(w, spec, { start: START });
    const bot = new FakeBot(w, new FakeInventory({ snow_layer: 64, sea_pickle: 8 }), { x: 0.5, y: F, z: 0.5 }, { click: server });
    const runner = new BuildRunner(plan, bot.deps());
    // the round's want before a block went down: by layer (2 + 3) and by pickle (2)
    expect(Object.fromEntries(runner.remainingNeed().items)).toEqual({ snow_layer: 5, sea_pickle: 2 });
    const end = await runner.run();
    expect(end).toEqual({ state: 'done' });
    expect(w.blockAt({ x: 2, y: F, z: 3 })!.states).toEqual({ height: 3 });
    expect(w.blockAt({ x: 3, y: F, z: 3 })!.states).toEqual({ height: 6 }); // left
    expect(w.blockAt({ x: 5, y: F, z: 3 })!.states).toEqual({ cluster_count: 2 });
    expect(w.blockAt({ x: 6, y: F, z: 3 })!.states).toEqual({ height: 2 });
    expect(bot.inv.count('snow_layer')).toBe(64 - 2 - 3);
    expect(bot.inv.count('sea_pickle')).toBe(8 - 2);
    expect(runner.stats.toppedUp).toBe(2);
    expect(runner.stats.wrong ?? []).toEqual([]);
    expect(layersNote(runner)).toBe('; 1 with more layers than the file (left); 2 topped up');
  });
});

describe('a top-up from where the cell is in reach (Track B17)', () => {
  it('a part-filled cell far from the bot: it walks to a stand first (on the Realm the clicks went from where it stood: out_of_reach)', async () => {
    const w = new FlatWorld();
    const t = { x: 14, y: F, z: 0 };
    w.set(t, 'snow_layer', { height: 0 });
    const plan = planBuild(w, { kind: 'file', label: 'far', places: [{ pos: t, ...snow(3) }] }, { start: START });
    const bot = new FakeBot(w, new FakeInventory({ snow_layer: 8 }), { x: 0.5, y: F, z: 0.5 }, { click: server });
    const reach: number[] = [];
    const deps = bot.deps();
    const runner = new BuildRunner(plan, {
      ...deps,
      place: (p, o) => {
        reach.push(Math.hypot(p.x + 0.5 - bot.feet.x, p.y + 0.5 - (bot.feet.y + 1.62), p.z + 0.5 - bot.feet.z));
        return deps.place(p, o);
      },
    });
    expect(await runner.run()).toEqual({ state: 'done' });
    expect(w.blockAt(t)!.states).toEqual({ height: 3 });
    expect(reach).toHaveLength(3);
    for (const d of reach) expect(d).toBeLessThanOrEqual(4.5);
    expect(bot.gotos).toBeGreaterThan(0);
  });
});

describe('the Realm case: a resume over part-melted snow (Track B17)', () => {
  // 7 snow cells of 4 layers (height 3), placed and marked; then 3, 2, 3, 3, 2, 1 and one bare
  const heights = [3, 2, 3, 3, 2, 1, -1];
  const places = heights.map((_, i) => snowAt(2 + i, 2, 3));
  const spec: BuildSpec = { kind: 'file', label: 'house', places };
  const world = (): FlatWorld => {
    const w = new FlatWorld();
    heights.forEach((h, i) => {
      if (h >= 0) w.set({ x: 2 + i, y: F, z: 2 }, 'snow_layer', { height: h });
    });
    return w;
  };

  it('the survey tops up the lower cells (not `another block`) and places the bare one again; the bill asks 8, not 16', () => {
    const w = world();
    const p = progressOf(spec);
    for (const b of places) p.mark(b.pos);
    const s = BuildJob.survey(spec, w, p);
    expect(s.survey).toMatchObject({ done: 3, low: 3, air: 1, other: 0 });
    expect(s.left).toEqual([]);
    expect(s.survey.examples.map((e) => e.name)).toContain('snow_layer height=2 not 3 (topped up)');
    const bot = new FakeBot(w, new FakeInventory(), { x: 0.5, y: F, z: 0.5 }, { click: server });
    const job = new BuildJob(spec, START, jobDeps(bot, { progress: p }), { survey: s.survey, left: s.left });
    expect(job.plan.materials).toEqual({ snow_layer: 8 });
    // the round's want before the section is planned: its items, by layer too
    expect(job.roundNeed(20, () => 64).materials).toEqual({ snow_layer: 8 });
  });

  it('a done cell with more layers than the file stays `another block`, and its example says so', () => {
    const w = new FlatWorld();
    w.set({ x: 2, y: F, z: 2 }, 'snow_layer', { height: 6 });
    const sp: BuildSpec = { kind: 'file', label: 'one', places: [snowAt(2, 2, 3)] };
    const p = progressOf(sp);
    p.mark({ x: 2, y: F, z: 2 });
    const s = BuildJob.survey(sp, w, p);
    expect(s.survey).toMatchObject({ done: 0, other: 1 });
    expect(s.survey.examples[0]!.name).toBe('snow_layer height=6 not 3 (more than the file)');
  });

  it('a fresh job (no progress) over part-filled cells asks only what they lack too', () => {
    const bot = new FakeBot(world(), new FakeInventory(), { x: 0.5, y: F, z: 0.5 }, { click: server });
    const job = new BuildJob(spec, START, jobDeps(bot));
    // 3 cells full, 3 lacking 1 + 1 + 2, the bare one 4
    expect(job.plan.materials).toEqual({ snow_layer: 8 });
  });
});

describe('snow melts (Track B17)', () => {
  it('block light: a froglight beside a cell gives 14, three air cells off 12 (melts), four 11 (stays); a wall stops it', () => {
    const w = new FlatWorld();
    w.set({ x: 0, y: F, z: 0 }, 'ochre_froglight');
    const at = (x: number): number => blockLight((c) => w.blockAt(c), { x, y: F, z: 0 });
    expect(at(1)).toBe(14);
    expect(at(3)).toBe(12);
    expect(at(4)).toBe(11);
    expect(meltsAt((c) => w.blockAt(c), { x: 3, y: F, z: 0 })).toBe(true);
    expect(meltsAt((c) => w.blockAt(c), { x: 4, y: F, z: 0 })).toBe(false);
    // a stone wall round a cell (sides, over it; the grass under it): no light in
    const v = new FlatWorld();
    v.set({ x: 10, y: F, z: 0 }, 'ochre_froglight');
    for (const c of [{ x: 12, y: F, z: 0 }, { x: 11, y: F, z: 1 }, { x: 11, y: F, z: -1 }, { x: 11, y: F + 1, z: 0 }]) v.set(c, 'stone');
    v.set({ x: 10, y: F, z: 0 }, 'stone');
    v.set({ x: 9, y: F, z: 0 }, 'ochre_froglight');
    expect(blockLight((c) => v.blockAt(c), { x: 11, y: F, z: 0 })).toBe(0);
    expect(melts('snow_layer')).toBe(true);
    expect(melts({ name: 'snow' })).toBe(false);
  });

  it('snow layers go in the last stretch (the late sections)', () => {
    const places: BuildBlock[] = [...[0, 1, 2].map((x) => ({ pos: { x, y: F, z: 5 }, name: 'stone' })), { pos: { x: 0, y: F + 1, z: 5 }, ...snow(0) }];
    const s = placeSections({ kind: 'file', label: 'x', places }, START);
    expect(s.sections.map((x) => [x.late === true, x.spec.places.map((p) => p.name)])).toEqual([
      [false, ['stone', 'stone', 'stone']],
      [true, ['snow_layer']],
    ]);
  });

  /** Snow cells by a froglight; the world melts one placed cell to 1 layer each time all are full, `budget` times. */
  async function meltRun(budget: number): Promise<{ job: BuildJob; w: FlatWorld; bot: FakeBot }> {
    const w = new FlatWorld();
    w.set({ x: 4, y: F, z: 4 }, 'ochre_froglight');
    const places = [snowAt(5, 4, 3), snowAt(6, 4, 3), snowAt(9, 4, 3)];
    const spec: BuildSpec = { kind: 'file', label: 'melt', places };
    const bot = new FakeBot(w, new FakeInventory({ snow_layer: 64 }), { x: 0.5, y: F, z: 0.5 }, { click: server });
    let left = budget;
    // (the game's random ticks: between the bot's ticks)
    const tick = (): Promise<void> => {
      const full = places.every((b) => Number(w.blockAt(b.pos)!.states?.height ?? -1) === 3);
      if (full && left > 0) {
        left--;
        w.set(places[0]!.pos, 'snow_layer', { height: 0 });
      }
      return Promise.resolve();
    };
    const p = progressOf(spec);
    // (a section's runner ends, then the random ticks melt what it placed)
    const runner = (plan: Plan, hooks: RunnerHooks): BuildRunner => {
      const r = new BuildRunner(plan, { ...bot.deps(), ...hooks });
      const run = r.run.bind(r);
      r.run = async () => {
        const e = await run();
        await tick();
        return e;
      };
      return r;
    };
    const job = new BuildJob(spec, START, jobDeps(bot, { progress: p, runner }));
    const end = await job.run();
    expect(end).toEqual({ state: 'done' });
    return { job, w, bot };
  }

  it('a cell that melted after it was placed is topped up before `done`; the cells by the light are counted', async () => {
    const { job, w } = await meltRun(1);
    expect(w.blockAt({ x: 5, y: F, z: 4 })!.states).toEqual({ height: 3 });
    expect(job.melted).toEqual({ again: 1, left: 0, lit: 2 });
    expect(layersNote(job)).toContain('snow: 1 melted and topped up, 2 by a block light over 11 (they melt again)');
  });

  it('a cell that keeps melting is topped up MELT_ROUNDS times, then left and said: the build ends', async () => {
    const { job } = await meltRun(100);
    expect(job.melted.again).toBe(MELT_ROUNDS);
    expect(job.melted.left).toBe(1);
    expect(layersNote(job)).toContain(`1 melted again (left after ${MELT_ROUNDS} rounds)`);
  });
});

describe('snow can be got (Track B17)', () => {
  const build = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
  const snowFx = JSON.parse(readFileSync(new URL('../fixtures/crafting-snow-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
  const items = { ...build.items, ...snowFx.items };
  const recipes = new RecipeIndex((id) => items[String(id)]);
  recipes.handle({ ...build, shaped_recipes: [...(build.shaped_recipes ?? []), ...(snowFx.shaped_recipes ?? [])] });

  it("the server's recipes: 4 snowballs make a snow block in the hand's grid, 3 snow blocks 6 layers at a table", () => {
    const block = recipes.byOutput('snow')[0]!;
    expect(block.output[0]!.count).toBe(1);
    expect(block.input.filter(Boolean).map((i) => i!.name)).toEqual(['snowball', 'snowball', 'snowball', 'snowball']);
    expect([block.width, block.height]).toEqual([2, 2]);
    const layer = recipes.byOutput('snow_layer')[0]!;
    expect(layer.output[0]!.count).toBe(6);
    expect(layer.input.filter(Boolean).map((i) => i!.name)).toEqual(['snow', 'snow', 'snow']);
    expect([layer.width, layer.height]).toEqual([3, 1]);
  });

  it('`!get snowball` digs snow and snow layers (`!mine snow`); a snow block or layer is crafted, never got', () => {
    expect(lookup('snowball', 3)).toMatchObject({ strategy: 'mine', item: 'snowball', target: 'snow', command: 'mine snow 3' });
    expect(lookup('snowballs')).toMatchObject({ command: 'mine snow 8' });
    expect(minedItem('snow')).toBe('snowball');
    expect(minedBlockFor('snowball')).toBe('snow');
    expect([...resolveTargets('snow')].sort()).toEqual(['snow', 'snow_layer']);
    expect(getHow('snowball')).toEqual({ item: 'snowball', per: 4 });
    expect(getHow('snow')).toBeUndefined();
    expect(getHow('snow_layer')).toBeUndefined();
    expect([...SNOW_ITEMS].sort()).toEqual(['snow', 'snow_layer', 'snowball']);
  });

  it('the bill makes snow layers from snowballs it gets: 8 layers are 2 crafts of 6, 6 snow blocks, 24 snowballs (6 blocks dug)', () => {
    const b = billOf({ need: new Map([['snow_layer', 8]]), loose: new Map([['crafting_table', 1]]), recipes, furnaceNear: false, chain: { tableNear: true } });
    expect(b.cannot).toEqual([]);
    expect(b.get).toEqual([{ item: 'snowball', n: 24, command: 'snowball', count: 6 }]);
    expect(b.crafts.map((c) => c.item)).toEqual(['snow', 'snow_layer']);
  });

  it('with no snow known (or no shovel) the bill says why it cannot get them', () => {
    const b = billOf({ need: new Map([['snow_layer', 8]]), loose: new Map(), recipes, furnaceNear: false, chain: { tableNear: true }, noSnow: 'no snow known near me' });
    expect(b.get).toEqual([]);
    expect(b.cannot.map((c) => `${c.n} ${c.item} (${c.why})`)).toEqual(['8 snow_layer (no snow known near me)']);
    // snow at home is brought, whatever the world holds
    const h = billOf({ need: new Map([['snow_layer', 8]]), loose: new Map(), home: new Map([['snow_layer', 8]]), recipes, furnaceNear: false, noSnow: 'no snow known near me' });
    expect(h.cannot).toEqual([]);
    expect(h.bring).toEqual([{ item: 'snow_layer', n: 8 }]);
  });
});

describe('the end line (Track B17)', () => {
  it('says nothing when there is nothing layered to say', () => {
    const w = new FlatWorld();
    const plan = planBuild(w, { kind: 'file', label: 'p', places: [{ pos: { x: 2, y: F, z: 2 }, name: 'stone' }] }, { start: START });
    const runner = new BuildRunner(plan, new FakeBot(w, new FakeInventory({ stone: 1 }), { x: 0.5, y: F, z: 0.5 }).deps());
    expect(layersNote(runner)).toBe('');
  });
});

describe('the controller (Track B17)', () => {
  const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };
  const cmd = async (c: BuildController, text: string): Promise<string[]> => {
    const out: string[] = [];
    await c.run(LINE, text.split(' '), (m) => out.push(m));
    return out;
  };
  function host(inv: Record<string, number>, world = new FlatWorld()): { h: BuildHost; said: string[]; bot: FakeBot } {
    const bot = new FakeBot(world, new FakeInventory(inv), { x: 0.5, y: F, z: 0.5 }, { click: server });
    const said: string[] = [];
    const h: BuildHost = {
      world,
      position: () => bot.feet,
      inventory: bot.inv,
      throwawayMin: () => 16,
      scaffold: () => true,
      processes: new ProcessManager(),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      dispatch: () => undefined,
      load: () => {
        throw new Error('no files');
      },
      say: (m) => said.push(m),
      log: silentLogger,
    };
    return { h, said, bot };
  }
  const slotsOf = (o: Record<string, number>) => (): { name: string; count: number; networkId: number; metadata: number }[] => Object.entries(o).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 }));

  it('a small build with snow layers runs as a job (its snow read again before `done`); one without stays a plain run', async () => {
    const t = host({ snow_layer: 16, stone: 8, dirt: 16 });
    const c = new BuildController(t.h);
    expect(await cmd(c, `wall 2 ${F} 5 4 5 1 snow_layer`)).toEqual(['building wall 3x1 snow_layer: 3 to place in 1 section']);
    for (let i = 0; i < 400 && t.said.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(t.said[0]).toMatch(/^build wall 3x1 snow_layer: done, 3 \/ 3 placed.*\(1 section\)/);
    const u = host({ stone: 8, dirt: 16 });
    const d = new BuildController(u.h);
    expect(await cmd(d, `wall 2 ${F} 5 4 5 1 stone`)).toEqual(['building wall 3x1 stone: 3 to place; about 1 s']);
  });

  it('the bill: snow layers with no shovel, or no snow near, say why; with both, `!get snowball`', async () => {
    const recipesFx = JSON.parse(readFileSync(new URL('../fixtures/crafting-snow-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
    const base = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
    const items = { ...base.items, ...recipesFx.items };
    const recipes = new RecipeIndex((id) => items[String(id)]);
    recipes.handle({ ...base, shaped_recipes: [...(base.shaped_recipes ?? []), ...(recipesFx.shaped_recipes ?? [])] });
    const run = async (inv: Record<string, number>, near: boolean): Promise<string[]> => {
      const t = host(inv);
      t.h.slots = slotsOf(inv);
      t.h.bill = () => ({ recipes, chain: { tableNear: true }, furnaceNear: () => false, home: () => new Map(), snowNear: () => near });
      return cmd(new BuildController(t.h), `materials wall 2 ${F} 5 4 5 1 snow_layer`);
    };
    expect((await run({ dirt: 16 }, true)).join(' | ')).toContain('no shovel carried: snow drops snowballs to a shovel only');
    expect((await run({ dirt: 16, iron_shovel: 1 }, false)).join(' | ')).toContain('no snow known within 32 blocks of me outside the base');
    const ok = (await run({ dirt: 16, iron_shovel: 1 }, true)).join(' | ');
    expect(ok).not.toContain('cannot');
    expect(ok).toContain('snowball');
  });
});
