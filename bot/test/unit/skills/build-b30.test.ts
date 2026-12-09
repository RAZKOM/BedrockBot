// Track B30 (decision 0160 addendum, docs/build.md "The end check"): `done` is true. The end check reads every cell the
// progress counts done, and a map art's pixels, part by part, walking near each part not loaded, across the pauses its
// walks make (the pixel check before gave up at its first walk and the art ended `done` with no `map pixels:` line);
// what it cannot read stops the build instead of `done`. A valley art's supports are chosen once and kept (a resume
// chose them again from what it saw: `118934 of 118730 done`, then 156 phantom cells). A plan made again that is the
// one cut off climbs at once (the same 5 cells planned twice, the same walk failed again for 45 s). A user command
// given during a fetch round runs first and the round waits for it (`!repair` was trampled into `busy already`).
// A section's plan skips are in its work (`384 / 336 placed`).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BuildController, type BuildHost } from '../../../src/chat/commands-build.ts';
import { inScope, newScope } from '../../../src/chat/scope.ts';
import type { ChatLine } from '../../../src/chat/text.ts';
import { silentLogger } from '../../../src/log.ts';
import { BuildJob, changedNote, END_ROUNDS, PIXEL_ROUNDS, type JobDeps } from '../../../src/skills/build/job.ts';
import { resumeSupports } from '../../../src/skills/build/mapart.ts';
import { BuildProgress, loadProgress } from '../../../src/skills/build/progress.ts';
import { planBuild, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { BuildRunner, progressLine } from '../../../src/skills/build/runner.ts';
import { cellOf, key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessStatus } from '../../../src/tasks/process/manager.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

const F = FLOOR_Y + 1;
const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const recipes = new RecipeIndex((id) => fx.items[String(id)]);
recipes.handle(fx);
const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };

/** A world the bot sees `view` blocks round its feet (as the server's chunk radius): farther cells are not known. */
class ViewWorld extends FlatWorld {
  at: () => Vec3 | undefined = () => undefined;
  readonly view: number;
  constructor(view: number) {
    super();
    this.view = view;
  }
  override blockAt(p: Cell) {
    const me = this.at();
    if (me && Math.max(Math.abs(p.x + 0.5 - me.x), Math.abs(p.z + 0.5 - me.z)) > this.view) return undefined;
    return super.blockAt(p);
  }
  /** The block there, known or not (the test's own look). */
  truth(p: Cell): string {
    return super.blockAt(p)!.name;
  }
}

const row = (n: number, depth: number, name: string): BuildSpec['places'] => {
  const out: BuildSpec['places'] = [];
  for (let x = 0; x < n; x++) for (let z = 0; z < depth; z++) out.push({ pos: { x, y: F, z }, name });
  return out;
};

/**
 * A build placed and marked done whole (a resume of a build that said done, or a restart near its end), the bot at
 * `feet`; the survey (BuildJob.survey) keeps the cells it cannot see done, as a resume does. `walk`: the trip near a
 * part not loaded moves the bot there (`move`) or gets nowhere (`stay`); either way it is a user process of its own in
 * the host, which pauses the job (BuildJob.pause).
 */
function resumed(spec: BuildSpec, feet: Cell, o: { world: ViewWorld; walk: 'move' | 'stay'; gone?: Cell[] }) {
  const w = o.world;
  const bot = new FakeBot(w, new FakeInventory({ white_wool: 256, stone: 256, dirt: 64, cobblestone: 64 }), { x: feet.x + 0.5, y: feet.y, z: feet.z + 0.5 });
  w.at = () => bot.feet;
  const gone = new Set((o.gone ?? []).map(key));
  for (const p of spec.places) if (!gone.has(key(p.pos)) && !w.cells.has(key(p.pos))) w.set(p.pos, p.name);
  const xs = spec.places.map((p) => p.pos.x);
  const zs = spec.places.map((p) => p.pos.z);
  const box = { min: { x: Math.min(...xs), y: F, z: Math.min(...zs) }, max: { x: Math.max(...xs), y: F, z: Math.max(...zs) } };
  const progress = new BuildProgress(undefined, { args: [], feet, label: spec.label, kind: spec.kind, box, total: spec.places.length, fetch: false });
  for (const p of spec.places) progress.mark(p.pos);
  const lines: string[] = [];
  const walks: Cell[] = [];
  const ref: { job?: BuildJob } = {};
  const deps: JobDeps = {
    world: w,
    position: () => bot.feet,
    plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
    runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
    options: { scaffold: true, maxColumn: 6 },
    have: (it) => bot.inv.count(it),
    progress,
    approach: (c: Cell) => {
      walks.push(c);
      if (o.walk === 'move') bot.feet = { x: c.x + 0.5, y: F, z: box.min.z - 3 + 0.5 }; // (beside the build, on the ground)
      ref.job!.pause();
      return Promise.resolve(o.walk === 'move');
    },
    log: { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: () => {}, debug: () => {} },
  };
  const { survey, left, leftovers } = BuildJob.survey(spec, w, progress);
  const job = new BuildJob(spec, feet, deps, { max: 4096, survey, left, leftovers });
  ref.job = job;
  return { w, bot, job, lines, walks, progress, survey };
}

/** The job run until it ends (each walk of the end check pauses it: the host runs it again after the walk). */
async function runToEnd(job: BuildJob): Promise<{ end: Awaited<ReturnType<BuildJob['run']>>; pauses: number }> {
  let pauses = 0;
  for (let i = 0; i < 12; i++) {
    const end = await job.run();
    if (end.state !== 'paused') return { end, pauses };
    pauses++;
  }
  throw new Error('the job never ended');
}

describe('Track B30: the end check reads what it counts done, part by part (BuildJob.endCheck)', () => {
  it('a map art whose far part is not loaded: the check walks there, goes on after the walk paused it, fixes the top and says `map pixels:`', async () => {
    // 64 x 2 columns (two parts of 32), the bot 40 blocks' view from x -2: the part at x 32..63 is not loaded
    const w = new ViewWorld(40);
    const spec: BuildSpec = { kind: 'file', label: 'art', places: row(64, 2, 'white_wool'), map: true };
    w.set({ x: 50, y: F, z: 1 }, 'stone'); // a wrong top where the bot cannot see it
    const t = resumed(spec, { x: -2, y: F, z: 0 }, { world: w, walk: 'move' });
    expect(t.survey.unknown).toBe(50); // (x 39..63: kept done, not read)
    const { end, pauses } = await runToEnd(t.job);
    // before: the pixel check's walk paused the job and it ended `done` at once, no pixel read, the stone left
    expect(end).toEqual({ state: 'done' });
    expect(pauses).toBeGreaterThanOrEqual(1);
    expect(w.truth({ x: 50, y: F, z: 1 })).toBe('white_wool');
    expect(t.job.pixels).toEqual({ checked: 128, fixed: 1, wrong: 0, unread: 0 });
    expect(changedNote(t.job)).toContain('map pixels: 128 checked, 1 fixed');
    expect(changedNote(t.job)).toMatch(/end check: 128 cells read \(1 walk to parts not loaded\)/);
    expect(t.lines.some((l) => /^build: end check: the part at 48 1 is not loaded \(\d+ blocks away\): walking near it to read it$/.test(l))).toBe(true);
    expect(END_ROUNDS).toBe(PIXEL_ROUNDS);
  });

  it('any build: cells kept done unread at a resume (not loaded then) that are gone are read, placed again and said', async () => {
    const w = new ViewWorld(40);
    const spec: BuildSpec = { kind: 'file', label: 'floor', places: row(64, 2, 'stone') };
    const gone = [
      { x: 40, y: F, z: 0 },
      { x: 45, y: F, z: 1 },
      { x: 60, y: F, z: 0 },
    ];
    const t = resumed(spec, { x: -2, y: F, z: 0 }, { world: w, walk: 'move', gone });
    expect(t.survey.done).toBe(128); // (all marked: the 3 are not known, so kept done)
    const { end } = await runToEnd(t.job);
    expect(end).toEqual({ state: 'done' });
    // before: `done` with the 3 cells air (no end read for a build that is not a map art; unknown cells were never read)
    for (const c of gone) expect(w.truth(c)).toBe('stone');
    expect(t.job.undoneCount).toBe(3);
    expect(changedNote(t.job)).toContain('3 cells undone since placed, 3 placed again');
    expect(changedNote(t.job)).toMatch(/end check: 128 cells read/);
    // (read where the walk loaded them: by the end check, or by the section check of the cells placed before when the job
    // goes on after the walk)
    expect(t.lines.some((l) => /^build: (end check: )?3 cells (counted done are gone|placed before are gone since) \(3 stone; first at /.test(l))).toBe(true);
    expect(progressLine(t.job)).toBe('128 / 128 placed, 0 skipped');
  });

  it('a part the walk does not load: the build stops with the cells it could not read, never `done`', async () => {
    const w = new ViewWorld(40);
    const spec: BuildSpec = { kind: 'file', label: 'floor', places: row(64, 2, 'stone') };
    const t = resumed(spec, { x: -2, y: F, z: 0 }, { world: w, walk: 'stay' });
    const { end } = await runToEnd(t.job);
    // (x 39..63 of the far part: 25 columns x 2)
    expect(end).toEqual({ state: 'stopped', reason: 'the end check could not read 50 cells of the build (their parts did not load where I walked): !build resume reads them' });
    expect(t.job.endRead).toMatchObject({ unread: 50, walks: 1 });
  });

  it('all loaded: one read, no walk; the end line says what it read', async () => {
    const w = new ViewWorld(200);
    const spec: BuildSpec = { kind: 'file', label: 'floor', places: row(8, 2, 'stone') };
    w.set({ x: 3, y: F, z: 1 }, 'dirt'); // another block in a done cell: left, counted
    const t = resumed(spec, { x: -2, y: F, z: 0 }, { world: w, walk: 'move' });
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(t.walks).toEqual([]);
    expect(t.job.endRead).toEqual({ read: 16, walks: 0, other: 1, unread: 0 });
    // (Track B33: the cell holding another block is said by where, in a part of its own: commands-build.ts)
    expect(changedNote(t.job)).toContain('end check: 16 cells read');
    expect(t.job.heldCells()).toEqual([{ pos: { x: 3, y: F, z: 1 }, name: 'dirt' }]);
  });
});

describe('Track B30: the resume counts the build’s own cells (BuildJob.survey)', () => {
  it('a marked cell that is no cell of the build now: unmarked, not done, said (before: `118934 of 118730 done`)', () => {
    const w = new FlatWorld();
    const places = row(4, 1, 'stone');
    for (const p of places) w.set(p.pos, 'stone');
    const spec: BuildSpec = { kind: 'file', label: 'row', places };
    const progress = new BuildProgress(undefined, { args: [], feet: { x: 0, y: F, z: 0 }, label: 'row', kind: 'file', box: { min: { x: 0, y: F, z: 0 }, max: { x: 5, y: F + 1, z: 0 } }, total: 4, fetch: false });
    for (const p of places) progress.mark(p.pos);
    // two cells a resume before took for supports (and placed): no cell of this spec
    for (const c of [{ x: 5, y: F, z: 0 }, { x: 4, y: F + 1, z: 0 }]) {
      w.set(c, 'cobblestone');
      progress.mark(c);
    }
    const { survey } = BuildJob.survey(spec, w, progress);
    expect(survey.cells).toBe(4);
    expect(survey.stale).toBe(2);
    expect(survey.done).toBe(4);
    expect(progress.has({ x: 5, y: F, z: 0 })).toBe(false);
  });
});

describe('Track B30: a valley art’s supports are kept (resumeSupports, BuildProgress supports)', () => {
  const art = [{ pos: { x: 0, y: F + 5, z: 0 } }, { pos: { x: 1, y: F + 5, z: 0 } }, { pos: { x: 2, y: F + 5, z: 0 } }];
  it('kept ones win: a resume builds the same cells, whatever it sees now', () => {
    const kept = [{ x: 0, y: F + 4, z: 0 }];
    expect(resumeSupports(art, kept, () => [{ x: 1, y: F + 4, z: 0 }], () => [], () => false)).toEqual(kept);
  });

  it('a progress from before (none kept): the supports it marks, and the computed ones under art not placed yet', () => {
    const marked = [art[0]!.pos, { x: 0, y: F + 4, z: 0 }, art[1]!.pos];
    const computed = [
      { x: 0, y: F + 4, z: 0 }, // marked already
      { x: 1, y: F + 4, z: 0 }, // under an art cell placed: not needed now (a phantom of a world not loaded)
      { x: 2, y: F + 4, z: 0 }, // under one not placed: kept
    ];
    const done = new Set(marked.map(key));
    expect(resumeSupports(art, undefined, () => computed, () => marked, (c) => done.has(key(c)))).toEqual([
      { x: 0, y: F + 4, z: 0 },
      { x: 2, y: F + 4, z: 0 },
    ]);
  });

  it('kept in the progress file across a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'b30-'));
    try {
      const file = join(dir, 'p.json');
      const data = { args: ['file', 'art', 'map'], feet: { x: 0, y: F, z: 0 }, label: 'art', kind: 'file' as const, box: { min: { x: 0, y: F, z: 0 }, max: { x: 9, y: F + 9, z: 9 } }, total: 10, fetch: false };
      const p = new BuildProgress(file, data);
      expect(p.supportCells()).toBeUndefined();
      const sup = [
        { x: 1, y: F + 2, z: 3 },
        { x: 9, y: F + 9, z: 9 },
      ];
      p.setSupports(sup);
      p.mark({ x: 0, y: F, z: 0 });
      p.flush();
      const back = new BuildProgress(file, loadProgress(file)!);
      expect(back.supportCells()).toEqual(sup);
      expect(back.has({ x: 0, y: F, z: 0 })).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Track B30: a plan made again that is the one cut off climbs at once', () => {
  it('back from a trip, the walks to the stands find no way: planned again the same, the first stand is climbed to (before: the same walks failed again first)', async () => {
    const w = new FlatWorld();
    const spec: BuildSpec = { kind: 'file', label: 'row', places: row(3, 1, 'stone').map((p) => ({ ...p, pos: { ...p.pos, x: p.pos.x + 10 } })) };
    const A = { x: 0, y: F, z: 0 };
    const B = { x: 0, y: F, z: 6 };
    const bot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 32 }), { x: A.x + 0.5, y: F, z: A.z + 0.5 });
    const lines: string[] = [];
    const plain: string[] = [];
    let climbs = 0;
    let plans = 0;
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      // (the planner's plan holds the same stands from either cell, as the live one did)
      plan: (sp: BuildSpec, po: PlanOptions) => {
        plans++;
        const p = planBuild(w, sp, { ...po, start: A });
        if (plans === 1) bot.feet = { x: B.x + 0.5, y: F, z: B.z + 0.5 }; // a trip took the bot elsewhere
        return Promise.resolve(p);
      },
      runner: (plan, hooks) => {
        const d = bot.deps();
        return new BuildRunner(plan, {
          ...d,
          ...hooks,
          goto: (g, o) => {
            const at = key(cellOf(bot.feet));
            if (!o?.allowPlace && at === key(B)) {
              plain.push(at);
              return Promise.resolve({ ok: false, reason: 'unreachable' });
            }
            if (o?.allowPlace) climbs++;
            return d.goto(g, o);
          },
        });
      },
      options: { scaffold: true, maxColumn: 6 },
      log: { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: () => {}, debug: () => {} },
    };
    const job = new BuildJob(spec, A, deps, { max: 4096 });
    expect(await job.run()).toEqual({ state: 'done' });
    for (const p of spec.places) expect(w.name(p.pos)).toBe('stone');
    expect(job.agains).toBe(1);
    expect(lines.filter((l) => /^build: section 1 of 1 planned again from 0 -?\d+ 6 is the plan that was cut off: climbing to its stands at once$/.test(l))).toHaveLength(1);
    // the 2 walks that cut it off, then the climb (before: 2 more walks from the same cell, then the climb); Track B34:
    // and the short way tried once before them
    expect(plain).toHaveLength(3);
    expect(climbs).toBeGreaterThanOrEqual(1);
    expect(job.climbsFirst).toBe(1);
  });
});

describe('Track B30: a section’s plan skips are in its work (K9 `384 / 336 placed`)', () => {
  it('cells past the loaded world when the section was planned, placed by the sweep: counted once', async () => {
    const w = new ViewWorld(40);
    const spec: BuildSpec = { kind: 'file', label: 'strip', places: row(70, 1, 'stone') };
    const bot = new FakeBot(w, new FakeInventory({ stone: 128, dirt: 32 }), { x: -1.5, y: F, z: 0.5 });
    w.at = () => bot.feet;
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
    };
    const lines: string[] = [];
    deps.log = { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: () => {}, debug: () => {} };
    const job = new BuildJob(spec, { x: -2, y: F, z: 0 }, deps, { max: 4096 });
    expect(await job.run()).toEqual({ state: 'done' });
    for (const p of spec.places) expect(w.truth(p.pos)).toBe('stone');
    // the section planned 39 (31 past the view), the sweep 6 (25 still past it), its [again] the 25
    expect(lines.filter((l) => /^build: section \d of \d \(\d+ cells(, the sweep)?\): \d+ to do/.test(l)).map((l) => l.replace(/^build: section \d of \d \((\d+) cells.*?\): (\d+) to do, \d+ already, (\d+) skipped.*$/, '$1 $2 $3'))).toEqual(['70 39 31', '31 6 25', '25 25 0']);
    // before: `70 / 64 placed`: the plan's 31 `unloaded` cells were in no total (the sweep that placed them is in none),
    // the [again] of the sweep's 25 was
    expect(progressLine(job)).toBe('70 / 70 placed, 0 skipped');
  });
});

/** A user process (an owner's command, or a step the round dispatched) that holds the body until it ends. */
class Watch extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name: string;
  starts = 0;
  pauses = 0;
  constructor(name: string) {
    super();
    this.name = name;
  }
  get priority(): number {
    return PRIORITY.user;
  }
  get has(): boolean {
    return this.controlled;
  }
  protected run(): void {
    this.starts++;
  }
  protected halt(why: 'pause' | 'stop'): void {
    if (why === 'pause') this.pauses++;
  }
  end(): void {
    this.finish();
  }
  status(): ProcessStatus {
    return { line: this.name };
  }
}

const until = async (fn: () => boolean, what = 'the condition', logs?: readonly string[]): Promise<void> => {
  await vi.waitFor(
    () => {
      if (!fn()) throw new Error(`${what} did not hold in 60 s${logs ? `; the log: ${logs.slice(-30).join(' | ')}` : ''}`);
    },
    { timeout: 60_000, interval: 5 },
  );
};

describe('Track B30: a build the plain run would not check runs as a job (BuildController.start)', () => {
  let pm: ProcessManager | undefined;
  afterEach(() => pm?.dispose());

  /** A controller over `w` (the bot at `feet`, its view following it), the manager ticking as the bot's loop does. */
  function host(w: FlatWorld, feet: Vec3, files: Record<string, { name: string; size: { x: number; y: number; z: number }; blocks: BuildSpec['places'] }> = {}) {
    const bot = new FakeBot(w, new FakeInventory({ white_wool: 256, stone: 256, dirt: 64, cobblestone: 64 }), feet);
    if (w instanceof ViewWorld) w.at = () => bot.feet;
    const m = (pm = new ProcessManager({
      onTick: (fn) => {
        const t = setInterval(fn, 20);
        return () => clearInterval(t);
      },
    }));
    const said: string[] = [];
    const logs: string[] = [];
    const items = bot.inv;
    const h: BuildHost = {
      world: w,
      position: () => bot.feet,
      inventory: items,
      throwawayMin: () => 16,
      scaffold: () => true,
      processes: m,
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      dispatch: () => undefined,
      load: (n) => {
        const f = files[n];
        if (!f) throw new Error(`no file ${n}`);
        return f;
      },
      say: (l) => void said.push(l),
      log: { ...silentLogger, info: (l: string) => void logs.push(l) },
      slots: (): ItemStack[] => [...items.items.entries()].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 })),
      approach: (c) => {
        bot.feet = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 };
        return Promise.resolve(true);
      },
    };
    return { bot, said, logs, c: new BuildController(h) };
  }

  it('a strip partly past the loaded world: a job, every cell placed and counted (before: a plain run, the cells past it left out of its count)', async () => {
    const w = new ViewWorld(40);
    const t = host(w, { x: -1.5, y: F, z: -1.5 });
    await t.c.run(LINE, ['floor', '0', String(F), '0', '69', '0', 'stone'], (l) => void t.said.push(l));
    await until(() => t.said.some((l) => /^build floor .*: (done|stopped)/.test(l)), 'the end line', [...t.said, ...t.logs]);
    expect(t.logs.some((l) => /^build: \d+ cells past the loaded world: run as a job/.test(l))).toBe(true);
    expect(t.said.find((l) => /^build floor .*: done/.test(l)), [...t.said, ...t.logs].join(' | ')).toMatch(/: done, 70 \/ 70 placed, 0 skipped/);
    for (let x = 0; x < 70; x++) expect(w.truth({ x, y: F, z: 0 })).toBe('stone');
  });

  it('a map art smaller than a section: a job, whose end line says the end check and the pixels (before: a plain run, no `map pixels:`)', async () => {
    const w = new FlatWorld();
    // (a file's cells from y 0)
    const art = { name: 'art', size: { x: 16, y: 1, z: 2 }, blocks: row(16, 2, 'white_wool').map((b) => ({ ...b, pos: { ...b.pos, y: 0 } })) };
    // (x 0 z 0 is in the map square from -64: the art goes at its north-west corner)
    const t = host(w, { x: -60.5, y: F, z: -66.5 }, { art });
    await t.c.run(LINE, ['file', 'art', 'map', '0', String(F), '0'], (l) => void t.said.push(l));
    await until(() => t.said.some((l) => /^build file art .*: (done|stopped)/.test(l)), 'the end line', [...t.said, ...t.logs]);
    const end = t.said.find((l) => /^build file art .*: done/.test(l));
    expect(end, [...t.said, ...t.logs].join(' | ')).toMatch(/: done, 32 \/ 32 placed, 0 skipped/);
    expect(end).toMatch(/map pixels: 32 checked, 0 fixed/);
    for (let x = 0; x < 16; x++) for (let z = 0; z < 2; z++) expect(w.name({ x: x - 64, y: F, z: z - 64 })).toBe('white_wool');
  });
});

describe('Track B30: a user command given while a fetch round runs is the user’s: the round waits for it', () => {
  let pm: ProcessManager | undefined;
  afterEach(() => pm?.dispose());

  /** A floor of 2 500 end stone with 64 carried (a job fetched in rounds), the manager ticking as the bot's loop does. */
  function floor(o: { upkeep?: BuildHost['upkeep']; cancel?: () => void; scoped?: boolean } = {}) {
    const bot = new FakeBot(new FlatWorld(), new FakeInventory({ end_stone: 64, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const items = bot.inv;
    const m = (pm = new ProcessManager({
      onTick: (fn) => {
        const t = setInterval(fn, 20);
        return () => clearInterval(t);
      },
    }));
    const steps: Watch[] = [];
    const lingering: Watch[] = [];
    const said: string[] = [];
    const logs: string[] = [];
    const h: BuildHost = {
      world: bot.world,
      position: () => bot.feet,
      inventory: items,
      throwawayMin: () => 16,
      scaffold: () => true,
      processes: m,
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      // `!bring end_stone N home`: a step process of its own, which the test ends (N in all, what is carried first)
      // (`scoped`: in a scope of its own, as Chat.handle gives a step of a build that runs in no command's scope, and a
      // second process of that step that stays after it)
      // (the first step the test ends; the later ones end by themselves)
      dispatch: (_l, cmd) => {
        const w = cmd.split(' ');
        if (w[0] !== 'bring') return;
        const p = new Watch('bring');
        steps.push(p);
        const end = p.end.bind(p);
        p.end = () => {
          items.add(w[1]!, Math.max(0, Number(w[2]) - items.count(w[1]!)));
          end();
        };
        if (steps.length > 1) setTimeout(() => p.end(), 50);
        if (!o.scoped) {
          m.add(p);
          return;
        }
        inScope(newScope('chat', `!${cmd}`), () => {
          const q = new Watch(`bring-after-${steps.length}`);
          lingering.push(q);
          m.add(q);
          m.add(p);
        });
      },
      load: () => {
        throw new Error('no files');
      },
      say: (l) => void said.push(l),
      log: { ...silentLogger, info: (l: string) => void logs.push(l) },
      slots: (): ItemStack[] => [...items.items.entries()].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 })),
      bill: () => ({ recipes, chain: {}, furnaceNear: () => false, home: () => new Map([['end_stone', 5000]]) }),
      approach: (c) => {
        bot.feet = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 };
        return Promise.resolve(true);
      },
      // (the upkeep runs at home: home is where the bot is, so the round's step needs no trip)
      ...(o.upkeep ? { upkeep: o.upkeep, home: () => ({ x: Math.floor(bot.feet.x), y: F, z: Math.floor(bot.feet.z) }) } : {}),
      ...(o.cancel ? { cancel: o.cancel } : {}),
    };
    return { bot, items, pm: m, steps, lingering, said, logs, c: new BuildController(h) };
  }

  /** The owner's command, typed after the build began (a scope of its own, as Chat.handle gives it). */
  const typed = (m: ProcessManager, command: string): Watch => {
    const p = new Watch(command.slice(1).split(' ')[0]!);
    inScope(newScope('chat', command), () => m.add(p));
    return p;
  };

  it('`!repair elytra` during a round’s step: it runs, nothing of the build takes the body from it, the round goes on after it', async () => {
    const t = floor();
    await t.c.run(LINE, ['floor', '60', String(F), '60', '109', '109', 'end_stone', 'fetch'], () => undefined);
    await until(() => t.steps.length === 1);
    const user = typed(t.pm, '!repair elytra');
    expect(user.has).toBe(true);
    t.steps[0]!.end(); // the round's step ends while the command runs
    await until(() => t.said.some((l) => l.endsWith(': waiting for !repair elytra to end; the fetch round goes on after it')));
    await new Promise((r) => setTimeout(r, 1500)); // (a poll of the round or more)
    // before: the round ended and the build's next process took the body (`repair: busy already` until the build ended)
    expect(user.pauses).toBe(0);
    expect(user.has).toBe(true);
    user.end(); // its reply is its own
    await until(() => t.logs.some((l) => / !repair elytra ended: the fetch round goes on \(waited \d+ s\)$/.test(l)));
    await until(() => t.pm.userProcesses().some((p) => p.name === 'build' && (p as unknown as { controlled: boolean }).controlled));
    t.c.stop();
    await until(() => t.pm.userProcesses().length === 0);
  });

  it('K9’s upkeep step at home: a command given during it stops it, the round waits for the command', async () => {
    let cancelled: (() => boolean) | undefined;
    let finish: (() => void) | undefined;
    let cancels = 0;
    const t = floor({
      upkeep: (_use, c) =>
        new Promise((res) => {
          cancelled = c;
          finish = () => res({ lines: [], asks: [], logs: [] });
        }),
      cancel: () => void cancels++,
    });
    await t.c.run(LINE, ['floor', '60', String(F), '60', '109', '109', 'end_stone', 'fetch'], () => undefined);
    await until(() => t.steps.length === 1, 'the first step', t.logs);
    t.steps[0]!.end();
    await until(() => cancelled !== undefined, 'the upkeep step', t.logs);
    expect(cancelled!()).toBe(false);
    await new Promise((r) => setTimeout(r, 100)); // (the round's process has the body again: the bot's loop ticks)
    const user = typed(t.pm, '!repair elytra');
    // before: the upkeep step went on (RepairController.serial kept `!repair` waiting behind it)
    expect(cancels).toBe(1);
    expect(cancelled!()).toBe(true);
    finish!();
    await until(() => t.said.some((l) => l.endsWith(': waiting for !repair elytra to end; the fetch round goes on after it')));
    expect(user.pauses).toBe(0);
    user.end();
    await until(() => t.logs.some((l) => l.includes('!repair elytra ended: the fetch round goes on')));
    t.c.stop();
    await until(() => t.pm.userProcesses().length === 0);
  });

  it('a step the round dispatches in a scope of its own (an auto-resumed build’s) is the build’s: the round never waits for it', async () => {
    const t = floor({ scoped: true });
    await t.c.run(LINE, ['floor', '60', String(F), '60', '109', '109', 'end_stone', 'fetch'], () => undefined);
    await until(() => t.steps.length === 1);
    t.steps[0]!.end(); // (its second process stays)
    await until(() => t.logs.some((l) => /^build: fetch round 1 for .* done in \d+ commands/.test(l)));
    expect(t.lingering[0]!.done).toBe(false);
    expect(t.said.filter((l) => l.includes('waiting for'))).toEqual([]);
    for (const q of t.lingering) q.end();
    t.c.stop();
    await until(() => t.pm.userProcesses().length === 0);
  });
});
