// Track B34 (decision 0160 addendum 5; docs/build.md "Held cells are never billed", "Stands no walk gets to are no
// goal"): round 5's Realm check of a file build (a box of 218 cells). A resume after 5 cells were set to air and 3 to
// andesite (3 of stone left from before) billed `8 cobblestone, 3 oak_planks` for the 5 cells (3 and 2) and refused
// with 4 and 2 carried: the cells holding another block, which the build leaves as they are, were billed. A plain run's
// status said `/ 215` while the resume and the end said 218. The 5-cell repair's walks took 79 of its 86 s: 11 of the
// 12 stands of its first walk lay inside the closed box.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { BuildController, type BuildHost } from '../../../src/chat/commands-build.ts';
import type { ChatLine } from '../../../src/chat/text.ts';
import { silentLogger } from '../../../src/log.ts';
import { chooseTool } from '../../../src/skills/dig/tools.ts';
import { BuildJob, type JobDeps } from '../../../src/skills/build/job.ts';
import { planBuild, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { BuildRunner, cleanerWork, progressLine } from '../../../src/skills/build/runner.ts';
import { key, type BuildBlock, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import type { GotoOptions } from '../../../src/skills/types.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

const F = FLOOR_Y + 1;
const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };
const tmp = mkdtempSync(join(tmpdir(), 'b34-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const until = async (fn: () => boolean): Promise<void> => {
  await vi.waitFor(
    () => {
      if (!fn()) throw new Error('the condition did not hold in 60 s');
    },
    { timeout: 60_000, interval: 5 },
  );
};

function host(inv: Record<string, number>, file: string): { h: BuildHost; said: string[]; bot: FakeBot; pm: ProcessManager } {
  const world = new FlatWorld();
  const bot = new FakeBot(world, new FakeInventory(inv), { x: 0.5, y: F, z: 0.5 });
  const pm = new ProcessManager();
  const said: string[] = [];
  const h: BuildHost = {
    world,
    position: () => bot.feet,
    inventory: bot.inv,
    throwawayMin: () => 16,
    scaffold: () => true,
    processes: pm,
    runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
    dispatch: () => {},
    load: () => {
      throw new Error('no files');
    },
    say: (m) => said.push(m),
    log: silentLogger,
    progressFile: () => file,
  };
  return { h, said, bot, pm };
}

async function cmd(c: BuildController, text: string): Promise<string[]> {
  const out: string[] = [];
  await c.run(LINE, text.split(' '), (m) => out.push(m));
  return out;
}

/** The floor's cells (x 2..6, z 2..6 at F). */
const cells = (): Cell[] => {
  const out: Cell[] = [];
  for (let x = 2; x <= 6; x++) for (let z = 2; z <= 6; z++) out.push({ x, y: F, z });
  return out;
};

describe('Track B34 (F3): the cells holding another block are never billed', () => {
  it('a resume with 5 cells to place again and 3 holding oak planks, 5 stone carried: it places the 5 (before: billed 8, refused `need 3 more stone`)', async () => {
    const file = join(tmp, 'f3.json');
    const t = host({ stone: 25, dirt: 16 }, file);
    const c = new BuildController(t.h);
    await cmd(c, `floor 2 ${F} 2 6 6 stone`);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.said.at(-1)).toMatch(/^build floor 5x5 stone: done, 25 \/ 25 placed/);
    expect(t.bot.inv.count('stone')).toBe(0);
    const all = cells();
    for (const p of all.slice(0, 5)) t.bot.world.set(p, 'air');
    for (const p of all.slice(10, 13)) t.bot.world.set(p, 'oak_planks');
    t.bot.inv.add('stone', 5); // exactly what the 5 cells need
    t.said.length = 0;
    const r = await cmd(c, 'resume');
    expect(r.join(' ')).not.toContain('need');
    expect(r[0]).toMatch(/^resuming build floor 5x5 stone: 17 of 25 done; 8 changed since/);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.said.at(-1)).toMatch(/^build floor 5x5 stone: done, 22 \/ 25 placed, 0 skipped.*; 3 cells hold another block \(left as they are\)/);
    for (const p of all.slice(0, 5)) expect(t.bot.world.name(p)).toBe('stone');
    expect(t.bot.inv.count('stone')).toBe(0);
  });

  const spec = (): BuildSpec => ({ kind: 'file', label: 'box', places: cells().map((pos) => ({ pos, name: 'stone' })) });
  const jobOf = (w: FlatWorld, progress?: BuildProgress, survey?: ReturnType<typeof BuildJob.survey>, s: BuildSpec = spec()) => {
    const bot = new FakeBot(w, new FakeInventory({ stone: 64, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      ...(progress ? { progress } : {}),
    };
    return new BuildJob(s, { x: 0, y: F, z: 0 }, deps, { max: 4096, ...(survey ? { survey: survey.survey, left: survey.left, leftovers: survey.leftovers } : {}) });
  };
  const progressOf = (s: BuildSpec) => new BuildProgress(undefined, { args: [], feet: { x: 0, y: F, z: 0 }, label: s.label, kind: s.kind, box: { min: { x: 2, y: F, z: 2 }, max: { x: 6, y: F, z: 6 } }, total: s.places.length, fetch: false });

  it('a job over 17 cells in place, 3 of oak planks and 5 empty: its bill and its sections ask 5 stone, its total keeps the 3 (before: 8 billed)', async () => {
    const w = new FlatWorld();
    const all = cells();
    for (const p of all.slice(5)) w.set(p, 'stone');
    for (const p of all.slice(10, 13)) w.set(p, 'oak_planks');
    const j = jobOf(w);
    expect(j.plan.materials).toEqual({ stone: 5 });
    expect(j.needAhead().get('stone')).toBe(5);
    expect(await j.run()).toEqual({ state: 'done' });
    // (the 17 in place when it began are no work of a new job: its total is the 5 and the 3)
    expect(progressLine(j)).toBe('5 / 8 placed, 0 skipped');
  });

  it('the resume of a done job with 3 cells changed to oak planks and 2 to air: the survey says them, the bill asks 2', () => {
    const w = new FlatWorld();
    const s = spec();
    const p = progressOf(s);
    const all = cells();
    for (const c of all) {
      w.set(c, 'stone');
      p.mark(c);
    }
    for (const c of all.slice(0, 3)) w.set(c, 'oak_planks');
    for (const c of all.slice(3, 5)) w.set(c, 'air');
    const sv = BuildJob.survey(s, w, p);
    expect(sv.survey).toMatchObject({ done: 20, other: 3, air: 2, cells: 25 });
    const j = jobOf(w, p, sv);
    expect(j.plan.materials).toEqual({ stone: 2 });
    expect(j.total).toBe(25);
  });

  it('a cell holding a scaffold block of the build (dug, then placed) is billed, a cell of another block is not', () => {
    const w = new FlatWorld();
    const s = spec();
    const p = progressOf(s);
    const all = cells();
    for (const c of all.slice(2)) {
      w.set(c, 'stone');
      p.mark(c);
    }
    w.set(all[0]!, 'dirt'); // a scaffold block the run before left in a cell of the build
    p.scaffold(all[0]!, true);
    w.set(all[1]!, 'oak_planks'); // another block: left
    const j = jobOf(w, p);
    expect(j.plan.materials).toEqual({ stone: 1 });
    expect(BuildJob.leftHeld(s.places.slice(0, 2), w, new Set([key(all[0]!)])).map((b) => key(b.pos))).toEqual([key(all[1]!)]);
  });
});

describe('Track B34 (W10): a plain run keeps the cells holding another block in its total, as a job and a resume do', () => {
  it('a floor of 25 over 1 cell of oak planks: the status and the end say `/ 25` (before: `/ 24` and `24 / 24`)', async () => {
    const file = join(tmp, 'w10.json');
    const t = host({ stone: 100, dirt: 16 }, file);
    t.bot.world.set({ x: 4, y: F, z: 4 }, 'oak_planks');
    const c = new BuildController(t.h);
    let mid: string | undefined;
    let n = 0;
    t.bot.onStep = () => {
      if (++n === 5) mid = c.status();
    };
    await cmd(c, `floor 2 ${F} 2 6 6 stone`);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(mid).toMatch(/^build: \d+ \/ 25 placed/);
    expect(t.said.at(-1)).toMatch(/^build floor 5x5 stone: done, 24 \/ 25 placed, 0 skipped.*; 1 cell holds another block \(left as it is\): 4 -60 4 oak_planks$/);
  });

  it('BuildRunner: the cells of another block in the total, its work stays the work; a clear keeps its work', () => {
    const w = new FlatWorld();
    w.set({ x: 2, y: F, z: 2 }, 'stone');
    w.set({ x: 2, y: F, z: 3 }, 'oak_planks');
    const spec: BuildSpec = { kind: 'file', label: 'f', places: cells().map((pos) => ({ pos, name: 'stone' })) };
    const bot = new FakeBot(w, new FakeInventory({ stone: 64 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(planBuild(w, spec, { start: { x: 0, y: F, z: 0 }, scaffold: true, maxColumn: 6 }), bot.deps());
    expect(r.total).toBe(23); // (the work: the job reads it so)
    expect(progressLine(r)).toBe('0 / 24 placed, 0 skipped');
    // the cleaner a stop runs says the same
    expect(progressLine(cleanerWork(r, () => Promise.resolve({ state: 'done' })))).toBe('0 / 24 placed, 0 skipped');
    const clear: BuildSpec = { kind: 'clear', label: 'c', places: [], box: { min: { x: 2, y: F, z: 2 }, max: { x: 3, y: F, z: 3 } } };
    w.set({ x: 3, y: F, z: 3 }, 'stone');
    const rc = new BuildRunner(planBuild(w, clear, { start: { x: 0, y: F, z: 0 }, scaffold: true, maxColumn: 6 }), bot.deps());
    expect(progressLine(rc)).toBe(`0 / ${rc.total} dug, 0 skipped`);
  });
});

/** A closed box of cobblestone x 0..6, z 0..6, y F..F+5 (roof at F+5), but for `hole`. */
function closedBox(w: FlatWorld, hole: Cell): BuildBlock[] {
  const out: BuildBlock[] = [];
  for (let y = F; y <= F + 5; y++) {
    for (let x = 0; x <= 6; x++) {
      for (let z = 0; z <= 6; z++) {
        const wall = x === 0 || x === 6 || z === 0 || z === 6 || y === F + 5;
        if (!wall) continue;
        const pos = { x, y, z };
        out.push({ pos, name: 'cobblestone' });
        if (key(pos) !== key(hole)) w.set(pos, 'cobblestone');
      }
    }
  }
  return out;
}

const inside = (c: Cell): boolean => c.x >= 1 && c.x <= 5 && c.z >= 1 && c.z <= 5 && c.y < F + 5;

describe('Track B34 (W13): a walk to a stand', () => {
  it('the stands inside the closed build are no goal of a walk from outside (before: offered with the ones outside)', async () => {
    const w = new FlatWorld();
    const hole = { x: 6, y: F + 3, z: 3 };
    const places = closedBox(w, hole);
    const spec: BuildSpec = { kind: 'file', label: 'box', places };
    const bot = new FakeBot(w, new FakeInventory({ cobblestone: 4, dirt: 16 }), { x: 3.5, y: F, z: 10.5 }, { unreachable: new Set(places.map((p) => key(p.pos))) });
    const goals: Cell[][] = [];
    const d = bot.deps();
    const plan = planBuild(w, spec, { start: { x: 3, y: F, z: 10 }, scaffold: true, maxColumn: 6 });
    expect(plan.steps.filter((s) => s.op === 'place')).toHaveLength(1);
    const r = new BuildRunner(plan, {
      ...d,
      goto: (g: NavGoal, o?: GotoOptions) => {
        goals.push((g.type === 'any' ? g.goals : [g]).flatMap((x) => (x.type === 'block' ? [x.p] : [])));
        return d.goto(g, o);
      },
    });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(w.name(hole)).toBe('cobblestone');
    expect(goals.length).toBeGreaterThan(0);
    expect(goals.flat().filter(inside)).toEqual([]);
    expect(r.stats.shutStands).toBeGreaterThan(0);
  });

  it('from the ground the short way first, then the walk of any length (before: the long search at once)', async () => {
    const w = new FlatWorld();
    const spec: BuildSpec = { kind: 'file', label: 'f', places: [{ pos: { x: 20, y: F, z: 0 }, name: 'stone' }] };
    const bot = new FakeBot(w, new FakeInventory({ stone: 4 }), { x: 0.5, y: F, z: 0.5 });
    const d = bot.deps();
    const opts: (number | undefined)[] = [];
    const r = new BuildRunner(planBuild(w, spec, { start: { x: 0, y: F, z: 0 }, scaffold: true, maxColumn: 6 }), {
      ...d,
      goto: (g: NavGoal, o?: GotoOptions) => {
        opts.push(o?.maxWay);
        // no short way: a bounded walk finds none, the long one gets there
        return o?.maxWay !== undefined ? Promise.resolve({ ok: false, reason: 'unreachable' }) : d.goto(g, o);
      },
    });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(opts.length).toBe(2);
    expect(opts[0]).toBeGreaterThanOrEqual(24);
    expect(opts[1]).toBeUndefined();
    expect(r.stats.boundedFails).toBe(1);
  });
});

describe('Track B34 (W11): a scaffold dig takes the fastest carried tool, else the hand', () => {
  it('dirt with oak planks held and a pickaxe and an axe carried: the held slot, at the hand’s speed (no tool digs dirt faster)', () => {
    const slots = [{ name: 'netherite_pickaxe' }, { name: 'netherite_axe' }, null, null, null, null, { name: 'oak_planks' }, null, null];
    const c = chooseTool('dirt', slots, 6)!;
    expect(c.slot).toBe(6);
    expect(c.ticks).toBe(chooseTool('dirt', [], 0)!.ticks);
  });

  it('with a shovel carried: the shovel', () => {
    const slots = [{ name: 'netherite_pickaxe' }, { name: 'iron_shovel' }, null, null, null, null, { name: 'oak_planks' }, null, null];
    expect(chooseTool('dirt', slots, 6)!.slot).toBe(1);
  });
});
