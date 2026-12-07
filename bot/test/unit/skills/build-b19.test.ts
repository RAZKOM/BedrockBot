// decision 0148, docs/build.md "What changes under a build": a build cell that holds water or lava takes its block;
// the liquid in the cells a structure file leaves empty inside its box is drained (a block into each, dug again) when the
// build closes it in, and left and said when it flows in from outside; a running job reads its done cells again after
// each section and before `done`, places the ones gone since (a blast, a player) again and names them when a round cannot
// get their items; the end line keeps its counts whole (lists cut first) and drops an entry a later section settled; a
// resume gives each kind of change its own examples; a block with states that no reachable stand reaches says so.
import { describe, expect, it } from 'vitest';
import { resumeChanges } from '../../../src/chat/commands-build.ts';
import { drainCells, DRAIN_MAX, hasDrain } from '../../../src/skills/build/drain.ts';
import { BuildJob, changedNote, UNDONE_END_ROUNDS, type JobDeps } from '../../../src/skills/build/job.ts';
import { NO_STAND_REACHED, planBuild, planDrain, type Plan, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { endLine, LINE_BYTES, REPLY_LINES, wrapLine } from '../../../src/skills/build/reply.ts';
import { BuildRunner, type RunnerHooks } from '../../../src/skills/build/runner.ts';
import { placeInto } from '../../../src/skills/build/sim.ts';
import type { BuildBlock, BuildSpec, Cell } from '../../../src/skills/build/types.ts';
import { FakeBot, FakeInventory, FlatWorld, type FakeClick } from './build-fakes.ts';

const F = -60;
const START: Cell = { x: 0, y: F, z: 0 };
const at = (x: number, z: number, y = F): Cell => ({ x, y, z });
const stone = (x: number, z: number, y = F): BuildBlock => ({ pos: at(x, z, y), name: 'stone' });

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

describe('a build cell that holds water or lava (Track B19)', () => {
  it('water and lava, a source or flowing, take a block; a solid block does not', () => {
    for (const n of ['water', 'flowing_water', 'lava', 'flowing_lava', 'air']) expect(placeInto({ name: n, boxes: [] })).toBe(true);
    expect(placeInto({ name: 'stone', boxes: [[0, 0, 0, 1, 1, 1]] })).toBe(false);
    expect(placeInto(undefined)).toBe(false);
  });

  it('the plan places into them (they were `occupied` and left: done 95 / 95 with water in the 96th)', () => {
    const w = new FlatWorld();
    w.set(at(4, 4), 'water', { liquid_depth: 0 });
    w.set(at(5, 4), 'flowing_water', { liquid_depth: 3 });
    w.set(at(6, 4), 'lava', { liquid_depth: 0 });
    const places = [stone(3, 4), stone(4, 4), stone(5, 4), stone(6, 4)];
    const plan = planBuild(w, { kind: 'file', label: 'wet', places }, { start: START });
    expect(plan.occupied).toBe(0);
    expect(plan.work).toBe(4);
    expect(plan.materials).toEqual({ stone: 4 });
  });

  it('a water cell of the file over lava stays `occupied` (it would make obsidian)', () => {
    const w = new FlatWorld();
    w.set(at(4, 4), 'lava', { liquid_depth: 0 });
    const plan = planBuild(w, { kind: 'file', label: 'w', places: [{ pos: at(4, 4), name: 'water', states: { liquid_depth: 0 } }] }, { start: START });
    expect(plan.occupied).toBe(1);
  });

  it('the runner places a block into water and flowing water: the cells hold stone', async () => {
    const w = new FlatWorld();
    w.set(at(4, 4), 'water', { liquid_depth: 0 });
    w.set(at(5, 4), 'flowing_water', { liquid_depth: 3 });
    const places = [stone(4, 4), stone(5, 4)];
    const plan = planBuild(w, { kind: 'file', label: 'wet', places }, { start: START });
    const bot = new FakeBot(w, new FakeInventory({ stone: 2, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(plan, bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    expect([w.name(at(4, 4)), w.name(at(5, 4))]).toEqual(['stone', 'stone']);
    expect(r.stats.skipped).toEqual([]);
  });
});

describe('the liquid in the cells a file leaves empty (Track B19)', () => {
  /** A ring of stone round (4..6, 4..6) with water in its middle cell (5, 5): the file leaves that cell empty. */
  const ring = (): BuildBlock[] => {
    const out: BuildBlock[] = [];
    for (let x = 4; x <= 6; x++) for (let z = 4; z <= 6; z++) if (x !== 5 || z !== 5) out.push(stone(x, z));
    return out;
  };

  it('finds a body the build closes in; one that touches liquid outside it is fed; one over the bound is big', () => {
    const places = ring();
    const keys = new Set(places.map((p) => `${p.pos.x},${p.pos.y},${p.pos.z}`));
    const isBuild = (c: Cell): boolean => keys.has(`${c.x},${c.y},${c.z}`);
    const box = { min: at(4, 4), max: at(6, 6) };
    const w = new FlatWorld();
    for (const p of places) w.set(p.pos, 'stone');
    w.set(at(5, 5), 'water', { liquid_depth: 0 });
    expect(drainCells(w, box, isBuild)).toEqual({ cells: [at(5, 5)], fed: 0, big: 0 });
    // the ring's east cell still water, and water past it: the body is fed from outside the build
    w.set(at(6, 5), 'water', { liquid_depth: 0 });
    w.set(at(7, 5), 'water', { liquid_depth: 0 });
    expect(drainCells(w, box, isBuild)).toMatchObject({ cells: [], fed: 1 });
    // a body of more cells than the bound is left
    const big = { min: at(0, 0), max: at(20, 20) };
    const w2 = new FlatWorld();
    for (let x = 1; x < 20; x++) for (let z = 1; z < 20; z++) w2.set(at(x, z), 'water', { liquid_depth: 0 });
    expect(drainCells(w2, big, () => false, DRAIN_MAX)).toMatchObject({ cells: [], big: 19 * 19 });
    expect(hasDrain(w2, [stone(0, 0), stone(20, 20)])).toBe(true);
    expect(hasDrain(new FlatWorld(), [stone(0, 0), stone(20, 20)])).toBe(false);
  });

  it('the drain plan: a throwaway block into each cell, the lowest first, then each dug, the highest first', () => {
    const w = new FlatWorld();
    for (const p of ring()) w.set(p.pos, 'stone');
    for (const p of ring()) w.set({ ...p.pos, y: F + 1 }, 'stone');
    w.set(at(5, 5), 'water', { liquid_depth: 0 });
    w.set(at(5, 5, F + 1), 'flowing_water', { liquid_depth: 8 });
    const plan = planDrain(w, { kind: 'file', label: 'd', places: [] }, [at(5, 5), at(5, 5, F + 1)], { start: START });
    expect(plan.steps.map((s) => `${s.op} ${'pos' in s ? s.pos.y - F : ''}`)).toEqual(['scaffold 0', 'scaffold 1', 'unscaffold 1', 'unscaffold 0']);
    expect(plan.drain).toEqual({ filled: 2, left: [] });
    expect(plan.work).toBe(0);
  });

  it('a job drains the water in the ring (before its end), counts no block of it as placed and says it', async () => {
    const w = new FlatWorld();
    w.set(at(5, 5), 'water', { liquid_depth: 0 });
    const spec: BuildSpec = { kind: 'file', label: 'ring', places: ring() };
    const bot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 32 }), { x: 0.5, y: F, z: 0.5 });
    const job = new BuildJob(spec, START, jobDeps(bot, { progress: progressOf(spec) }));
    expect(await job.run()).toEqual({ state: 'done' });
    expect(w.name(at(5, 5))).toBe('air');
    expect(job.stats.placed).toBe(8);
    expect(job.total).toBe(8);
    expect(changedNote(job)).toBe('; liquid in 1 cell the file leaves empty: 1 drained');
  });

  it('water that flows in from outside the build is left and said', async () => {
    const w = new FlatWorld();
    // the ring open on its east side: water in its middle and past it
    const places = ring().filter((p) => !(p.pos.x === 6 && p.pos.z === 5));
    for (const x of [5, 6, 7]) w.set(at(x, 5), 'water', { liquid_depth: 0 });
    const spec: BuildSpec = { kind: 'file', label: 'open', places };
    const bot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 32 }), { x: 0.5, y: F, z: 0.5 });
    const job = new BuildJob(spec, START, jobDeps(bot, { progress: progressOf(spec) }));
    expect(await job.run()).toEqual({ state: 'done' });
    expect(w.name(at(5, 5))).toBe('water');
    expect(changedNote(job)).toBe('; liquid in 2 cells the file leaves empty: 0 drained, 2 left (it flows in from outside the build)');
  });
});

describe('cells undone since placed (Track B19)', () => {
  /** A row of stone in sections of 4 cells; after the first section `undo` cells it placed are set to air. */
  async function undoneRun(undo: number, inv: Record<string, number>, canFetch = false): Promise<{ job: BuildJob; w: FlatWorld; end: unknown }> {
    const w = new FlatWorld();
    const places = [0, 1, 2, 3, 4, 5, 6, 7].map((x) => stone(x + 3, 4));
    const spec: BuildSpec = { kind: 'file', label: 'rows', places };
    const bot = new FakeBot(w, new FakeInventory(inv), { x: 0.5, y: F, z: 0.5 });
    let first = true;
    const runner = (plan: Plan, hooks: RunnerHooks): BuildRunner => {
      const r = new BuildRunner(plan, { ...bot.deps(), ...hooks });
      const run = r.run.bind(r);
      r.run = async () => {
        const e = await run();
        if (first) {
          first = false;
          // (a blast, between the sections)
          for (const st of plan.steps.slice(0, undo)) if (st.op === 'place') w.set(st.pos, 'air');
        }
        return e;
      };
      return r;
    };
    const job = new BuildJob(spec, START, jobDeps(bot, { progress: progressOf(spec), runner, canFetch: () => canFetch }), { max: 4 });
    const end = await job.run();
    return { job, w, end };
  }

  it('the section check finds them gone and places them again; placed once each in the count', async () => {
    const { job, w, end } = await undoneRun(2, { stone: 10, dirt: 16 });
    expect(end).toEqual({ state: 'done' });
    for (let x = 3; x <= 10; x++) expect(w.name(at(x, 4))).toBe('stone');
    expect(job.stats.placed).toBe(8);
    expect(job.total).toBe(8);
    expect(job.undoneCount).toBe(2);
    expect(job.placedAgain).toBe(2);
    expect(changedNote(job)).toBe('; 2 cells undone since placed, 2 placed again');
  });

  it('with no item for them: the round is asked for what they place, and the stop can name them', async () => {
    const { job, end } = await undoneRun(3, { stone: 8, dirt: 16 }, true);
    expect(end).toMatchObject({ state: 'restock', items: ['stone'] });
    // (not placed now: off the count until they are placed again; it read `8 / 8 placed` at the stop)
    expect(job.stats.placed).toBe(5);
    expect(job.undoneNote(['stone'])).toBe('3 stone cells undone since placed (a blast or a player?)');
    expect(job.undoneNote(['quartz_block'])).toBe('');
  });

  it('a cell holding another block is left (a resume says it), and the check before `done` runs at most its rounds', async () => {
    const w = new FlatWorld();
    const places = [stone(3, 4), stone(4, 4)];
    const spec: BuildSpec = { kind: 'file', label: 'two', places };
    const bot = new FakeBot(w, new FakeInventory({ stone: 40, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const p = progressOf(spec);
    let n = 0;
    // a griefer: the first cell is air again after every runner, the second is dirt
    const runner = (plan: Plan, hooks: RunnerHooks): BuildRunner => {
      const r = new BuildRunner(plan, { ...bot.deps(), ...hooks });
      const run = r.run.bind(r);
      r.run = async () => {
        const e = await run();
        n++;
        w.set(at(3, 4), 'air');
        w.set(at(4, 4), 'dirt');
        return e;
      };
      return r;
    };
    const job = new BuildJob(spec, START, jobDeps(bot, { progress: p, runner }));
    expect(await job.run()).toEqual({ state: 'done' });
    // the first section, its check's redo, then the end's two rounds: no more
    expect(n).toBe(2 + UNDONE_END_ROUNDS);
    expect(job.undoneSince.get('stone')).toBe(1 + UNDONE_END_ROUNDS);
    expect(job.goneAgain).toBe(1);
    // (Track B30: the end check reads the dirt in the second cell and says it; Track B33: by where, in a part of its own:
    // the cell is held, off the placed count)
    expect(changedNote(job)).toBe(`; end check: 2 cells read; 3 cells undone since placed, 3 placed again, 1 gone again (left after ${UNDONE_END_ROUNDS} rounds)`);
    expect(job.heldCells()).toEqual([{ pos: at(4, 4), name: 'dirt' }]);
  });

  it('one read of each done cell: 100 000 cells checked in well under a second a check', () => {
    const w = new FlatWorld();
    const places: BuildBlock[] = [];
    for (let x = 0; x < 100; x++) for (let z = 0; z < 100; z++) for (let y = 0; y < 10; y++) places.push(stone(x, z, F + y));
    const spec: BuildSpec = { kind: 'file', label: 'big', places };
    const p = progressOf(spec);
    for (const b of places) {
      p.mark(b.pos);
      w.set(b.pos, 'stone');
    }
    const bot = new FakeBot(w, new FakeInventory({}), { x: 0.5, y: F, z: 0.5 });
    const job = new BuildJob(spec, START, jobDeps(bot, { progress: p }));
    job.findUndone(); // (resolved once)
    w.set(at(50, 50, F + 3), 'air');
    const t0 = performance.now();
    const gone = job.findUndone();
    const ms = performance.now() - t0;
    expect(gone.map((b) => b.pos)).toEqual([at(50, 50, F + 3)]);
    expect(ms).toBeLessThan(1500);
  });
});

describe('the end line keeps its counts (Track B19)', () => {
  it('a snow cell found melted by the last check of a section, topped up by the melt rounds and melted again is not listed `with other states`', async () => {
    const w = new FlatWorld();
    const places: BuildBlock[] = [5, 6, 7].map((x) => ({ pos: at(x, 4), name: 'snow_layer', states: { height: 3 } }));
    const spec: BuildSpec = { kind: 'file', label: 'melt', places };
    let melt = 100;
    // the game's rules for snow (a click on it adds a layer), and a random tick that melts the cell placed first each
    // time all are full: before the runner's last check reads the cells (on the server: by a froglight)
    const click: FakeClick = (_p, o, _eye, item, here) => {
      if (item !== 'snow_layer') return { name: item };
      const r = o.merge ? (here.name === item ? { name: item, states: { height: Number(here.states?.height ?? 0) + 1 } } : undefined) : { name: item, states: { height: 0 } };
      queueMicrotask(() => {
        const full = places.every((b) => Number(w.blockAt(b.pos)!.states?.height ?? -1) === 3);
        if (full && melt > 0) {
          melt--;
          w.set(places[2]!.pos, 'snow_layer', { height: 0 }); // (the cell placed first)
        }
      });
      return r;
    };
    const bot = new FakeBot(w, new FakeInventory({ snow_layer: 64 }), { x: 0.5, y: F, z: 0.5 }, { click });
    const job = new BuildJob(spec, START, jobDeps(bot, { progress: progressOf(spec) }));
    expect(await job.run()).toEqual({ state: 'done' });
    expect(w.blockAt(places[2]!.pos)!.states).toEqual({ height: 0 });
    // (it was `1 with other states: snow_layer 7 -60 4 (height=3 not 0)` beside the melt count)
    expect(job.stats.wrong ?? []).toEqual([]);
    expect(job.melted).toMatchObject({ again: 2, left: 1 });
  });

  it('the lists are cut from the last, each leaving its count; the head is never cut', () => {
    const head = 'build file x at 1 2 3: done, 7 / 7 placed, 40 skipped in 20 s; snow: 3 melted and topped up, 2 melted again (left after 2 rounds), 3 by a block light over 11 (they melt again)';
    const long = (n: number, what: string) => Array.from({ length: n }, (_, i) => `${what} ${i} -60 ${i} (a reason long enough)`).join(', ');
    const parts = [
      { full: `; 3 with other states: ${long(3, 'snow_layer')}`, short: '; 3 with other states' },
      { full: `; skipped: ${long(40, 'stone')}` },
    ];
    const e = endLine(head, parts);
    expect(e.cut).toBe(true);
    expect(e.line.startsWith(head)).toBe(true);
    expect(e.line).toContain('; 3 with other states');
    expect(e.line).toContain('(all: !build more)');
    expect(wrapLine(e.line, LINE_BYTES).length).toBeLessThanOrEqual(REPLY_LINES);
    // all of it when it fits
    expect(endLine('build x: done', [{ full: '; skipped: 1 2 3 (out of reach)' }])).toEqual({ line: 'build x: done; skipped: 1 2 3 (out of reach)', cut: false });
  });
});

describe('the resume line (Track B19)', () => {
  it('each count has its own examples: an air cell is never listed as the other block', () => {
    const t = resumeChanges(
      {
        done: 3,
        air: 1,
        other: 1,
        found: 0,
        leftovers: 0,
        examples: [
          { pos: at(1, 1), name: 'air', kind: 'air' },
          { pos: at(2, 2), name: 'dirt', kind: 'other' },
        ],
      },
      'placed again',
    );
    expect(t).toBe(`, 1 air again (placed again): 1 ${F} 1 air, 1 another block (left as it is): 2 ${F} 2 dirt`);
  });

  it('the survey names water in a done cell as water, among the cells placed again', () => {
    const w = new FlatWorld();
    const places = [stone(3, 4), stone(4, 4)];
    const spec: BuildSpec = { kind: 'file', label: 'two', places };
    const p = progressOf(spec);
    p.mark(at(3, 4));
    p.mark(at(4, 4));
    w.set(at(3, 4), 'flowing_water', { liquid_depth: 2 });
    w.set(at(4, 4), 'dirt');
    const { survey } = BuildJob.survey(spec, w, p);
    expect(survey).toMatchObject({ air: 1, other: 1 });
    expect(survey.examples).toEqual([
      { pos: at(3, 4), name: 'flowing_water', kind: 'air' },
      { pos: at(4, 4), name: 'dirt', kind: 'other' },
    ]);
  });
});

describe('a block with states no reachable stand reaches (Track B19)', () => {
  it('says no stand is reached, not that none gives its states', () => {
    // a closed room 11 x 11 inside, 4 high with a roof; the log in its middle, the bot outside
    const w = new FlatWorld();
    for (let x = 0; x <= 12; x++) {
      for (let z = 0; z <= 12; z++) {
        for (let y = 0; y < 4; y++) if (x === 0 || z === 0 || x === 12 || z === 12) w.set(at(x + 10, z + 10, F + y), 'stone');
        w.set(at(x + 10, z + 10, F + 4), 'stone');
      }
    }
    w.set(at(15, 16), 'stone');
    w.set(at(17, 16), 'stone');
    const log: BuildBlock = { pos: at(16, 16), name: 'oak_log', states: { pillar_axis: 'x' } };
    const outside = planBuild(w, { kind: 'file', label: 'l', places: [log] }, { start: START, scaffold: true });
    expect(outside.skipped.map((s) => s.reason)).toEqual([`pillar: ${NO_STAND_REACHED}`]);
    const inside = planBuild(w, { kind: 'file', label: 'l', places: [log] }, { start: at(14, 14), scaffold: true });
    expect(inside.skipped).toEqual([]);
  });
});
