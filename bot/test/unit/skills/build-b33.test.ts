// Track B33 (decision 0160 addendum 4, decision 0167 addendum 5; docs/build.md "The end check", "The pillar keeps its
// column's own kind"): round 4's Realm check of a file build (a box of 264 cells). With 3 of its cells set to stone, the
// plan found them `occupied`, the job's total dropped them (264 -> 261) and its end line never said them; a resume of the
// done build answered `is done (nothing to resume)` without reading, over 5 cells gone and 3 of stone; and a resumed
// section pillared on cobblestone, a block of the build, while it carried 62 dirt.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { BuildController, type BuildHost } from '../../../src/chat/commands-build.ts';
import type { ChatLine } from '../../../src/chat/text.ts';
import { silentLogger } from '../../../src/log.ts';
import { BuildJob, changedNote, heldLine, type JobDeps } from '../../../src/skills/build/job.ts';
import { planBuild, type Plan, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { BuildRunner, progressLine } from '../../../src/skills/build/runner.ts';
import { add, key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

const F = FLOOR_Y + 1;
const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };
const tmp = mkdtempSync(join(tmpdir(), 'b33-'));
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

/** The floor's cells (x 2..6, z 2..6 at F) in the order the tests break them. */
const cells = (): Cell[] => {
  const out: Cell[] = [];
  for (let x = 2; x <= 6; x++) for (let z = 2; z <= 6; z++) out.push({ x, y: F, z });
  return out;
};

describe('Track B33: a done build is read again by a resume; its cells holding another block stay in its total and are said', () => {
  it('a floor of 25 built, then 5 cells set to air and 3 to oak planks: the resume places the 5, keeps 25 in the total and says the 3 (before: `is done (nothing to resume)`)', async () => {
    const file = join(tmp, 'floor.json');
    const t = host({ stone: 100, dirt: 16 }, file);
    const c = new BuildController(t.h);
    await cmd(c, `floor 2 ${F} 2 6 6 stone`);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.said.at(-1)).toMatch(/^build floor 5x5 stone: done, 25 \/ 25 placed/);
    const all = cells();
    const air = all.slice(0, 5);
    const other = all.slice(10, 13);
    for (const p of air) t.bot.world.set(p, 'air');
    for (const p of other) t.bot.world.set(p, 'oak_planks');
    t.said.length = 0;
    const r = await cmd(c, 'resume');
    // (the line is cut where it runs past a chat line)
    expect(r.join(' ')).toBe(`resuming build floor 5x5 stone: 17 of 25 done; 8 changed since, 5 air again (placed again): ${air.slice(0, 3).map((p) => `${p.x} ${F} ${p.z} air`).join(', ')}, +2 more, 3 another block (left as they are): ${other.map((p) => `${p.x} ${F} ${p.z} oak_planks`).join(', ')}; done before: every cell is read again`);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    const end = t.said.at(-1)!;
    // all 25 in the total, 22 placed (the 3 of oak planks are not), the 3 said
    expect(end).toMatch(/^build floor 5x5 stone: done, 22 \/ 25 placed, 0 skipped/);
    expect(end).toContain(`; 3 cells hold another block (left as they are): ${other.map((p) => `${p.x} ${F} ${p.z} oak_planks`).join(', ')}`);
    for (const p of air) expect(t.bot.world.name(p)).toBe('stone');
    for (const p of other) expect(t.bot.world.name(p)).toBe('oak_planks');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { state: string; count: number; total: number; held?: number };
    expect(saved).toMatchObject({ state: 'done', count: 22, total: 25, held: 3 });
    // done but for the 3: read, nothing to place, the 3 said
    expect(await cmd(c, 'resume')).toEqual([`build: floor 5x5 stone is done (nothing to resume): its 25 cells read, 22 in place; 3 cells hold another block (left as they are): ${other.map((p) => `${p.x} ${F} ${p.z} oak_planks`).join(', ')}`]);
    // one of them taken out: the resume places it
    t.bot.world.set(other[0]!, 'air');
    t.said.length = 0;
    const again = await cmd(c, 'resume');
    expect(again[0]).toMatch(/^resuming build floor 5x5 stone: 22 of 25 done; 2 cells hold another block \(left as they are\): .*; done before: every cell is read again$/);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(t.said.at(-1)).toMatch(/^build floor 5x5 stone: done, 23 \/ 25 placed, 0 skipped.*; 2 cells hold another block \(left as they are\)/);
    expect(t.bot.world.name(other[0]!)).toBe('stone');
  });

  it('a done build with nothing changed: read, and said done with its count (no job runs)', async () => {
    const file = join(tmp, 'same.json');
    const t = host({ stone: 100, dirt: 16 }, file);
    const c = new BuildController(t.h);
    await cmd(c, `floor 2 ${F} 2 6 6 stone`);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    expect(await cmd(c, 'resume')).toEqual(['build: floor 5x5 stone is done (nothing to resume): its 25 cells read, 25 in place']);
    expect(t.pm.userProcesses()).toHaveLength(0);
  });

  it('a plain build over cells holding another block: its end line says them and its progress counts them in its total', async () => {
    const file = join(tmp, 'plain.json');
    const t = host({ stone: 100, dirt: 16 }, file);
    const other = [{ x: 4, y: F, z: 4 }];
    t.bot.world.set(other[0]!, 'oak_planks');
    const c = new BuildController(t.h);
    await cmd(c, `floor 2 ${F} 2 6 6 stone`);
    await until(() => t.said.length > 0 && t.pm.userProcesses().length === 0);
    // (Track B34: a plain run's total is the build's cells, as a job's: the 24 it places and the 1 holding another block)
    expect(t.said.at(-1)).toMatch(/^build floor 5x5 stone: done, 24 \/ 25 placed, 0 skipped.*; 1 cell holds another block \(left as it is\): 4 -60 4 oak_planks$/);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ state: 'done', count: 24, total: 25, held: 1 });
  });
});

describe('Track B33: a job keeps the cells holding another block in its total (BuildJob.total, heldCells)', () => {
  const spec = (): BuildSpec => ({ kind: 'file', label: 'box', places: cells().map((pos) => ({ pos, name: 'stone' })) });
  const jobOf = (w: FlatWorld, progress?: BuildProgress, survey?: ReturnType<typeof BuildJob.survey>) => {
    const bot = new FakeBot(w, new FakeInventory({ stone: 64, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      ...(progress ? { progress } : {}),
    };
    return new BuildJob(spec(), { x: 0, y: F, z: 0 }, deps, { max: 4096, ...(survey ? { survey: survey.survey, left: survey.left, leftovers: survey.leftovers } : {}) });
  };
  const progressOf = (s: BuildSpec) => new BuildProgress(undefined, { args: [], feet: { x: 0, y: F, z: 0 }, label: s.label, kind: s.kind, box: { min: { x: 2, y: F, z: 2 }, max: { x: 6, y: F, z: 6 } }, total: s.places.length, fetch: false });

  it('3 cells of stone-to-be holding dirt: `22 / 25 placed` and the 3 said (before: `22 / 22`, nothing said)', async () => {
    const w = new FlatWorld();
    const other = cells().slice(0, 3);
    for (const p of other) w.set(p, 'dirt');
    const j = jobOf(w, progressOf(spec()));
    expect(await j.run()).toEqual({ state: 'done' });
    expect(progressLine(j)).toBe('22 / 25 placed, 0 skipped');
    expect(j.heldCells().map((h) => key(h.pos)).sort()).toEqual(other.map(key).sort());
    expect(j.heldCells().every((h) => h.name === 'dirt')).toBe(true);
    // (the end check read every cell: the 22 placed and the 3 held)
    expect(j.endRead).toMatchObject({ read: 25, other: 3 });
    expect(changedNote(j)).not.toContain('another block');
  });

  it('a cell counted done that holds another block at the end check: off the placed count, held and said (before: counted placed, said only as a count)', async () => {
    const w = new FlatWorld();
    const p = progressOf(spec());
    const bot = new FakeBot(w, new FakeInventory({ stone: 64, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const target = cells()[7]!;
    let n = 0;
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
      runner: (plan, hooks) => {
        const r = new BuildRunner(plan, { ...bot.deps(), ...hooks });
        const run = r.run.bind(r);
        r.run = async () => {
          const e = await run();
          if (n++ === 0) w.set(target, 'oak_planks'); // someone swaps a placed block once the section is done
          return e;
        };
        return r;
      },
      options: { scaffold: true, maxColumn: 6 },
      progress: p,
    };
    const j = new BuildJob(spec(), { x: 0, y: F, z: 0 }, deps, { max: 4096 });
    expect(await j.run()).toEqual({ state: 'done' });
    expect(progressLine(j)).toBe('24 / 25 placed, 0 skipped');
    expect(j.heldCells()).toEqual([{ pos: target, name: 'oak_planks' }]);
    expect(p.has(target)).toBe(false);
  });

  it('the survey of a resume: a done cell holding another block is unmarked (in the total, not done), a cell never marked holding one is counted held', () => {
    const w = new FlatWorld();
    const s = spec();
    const p = progressOf(s);
    const all = cells();
    for (const c of all) w.set(c, 'stone');
    for (const c of all.slice(0, 20)) p.mark(c); // 5 left unmarked, all holding stone
    w.set(all[0]!, 'dirt'); // marked, another block now
    w.set(all[21]!, 'oak_planks'); // never marked, another block
    const sv = BuildJob.survey(s, w, p);
    expect(sv.survey).toMatchObject({ done: 23, other: 1, held: 1, cells: 25, found: 4 });
    expect(p.has(all[0]!)).toBe(false);
    const j = jobOf(w, p, sv);
    // before planning: 23 done, the 2 others in the sections' cells
    expect(j.total).toBe(25);
  });

  it('heldLine: a few, then a count; one cell said as one', () => {
    const h = [1, 2, 3, 4, 5].map((x) => ({ pos: { x, y: F, z: 0 }, name: 'stone' }));
    expect(heldLine(h)).toBe(`5 cells hold another block (left as they are): 1 ${F} 0 stone, 2 ${F} 0 stone, 3 ${F} 0 stone, +2 more`);
    expect(heldLine(h.slice(0, 1))).toBe(`1 cell holds another block (left as it is): 1 ${F} 0 stone`);
    expect(heldLine(h.slice(0, 2), { n: 7 })).toBe(`7 cells hold another block (left as they are): 1 ${F} 0 stone, 2 ${F} 0 stone, +5 more`);
    expect(heldLine([])).toBe('');
  });
});

describe('Track B33: the pillar takes a kind the build never places before one it places elsewhere (W11)', () => {
  /** A column of 4 whose top places one oak planks cell; the build's cobblestone cells were placed before (not in the steps). */
  const plan = (): Plan => {
    const base = { x: 5, y: F, z: 5 };
    const top = add(base, 0, 4, 0);
    const cell = { x: 6, y: F + 4, z: 5 };
    const steps: Step[] = [{ op: 'pillar', base, height: 4 }, { op: 'place', pos: cell, name: 'oak_planks', item: 'oak_planks', top }, { op: 'descend', base, height: 4 }];
    const places = [{ pos: cell, name: 'oak_planks' }, ...[0, 1, 2, 3].map((y) => ({ pos: { x: 6, y: F + y, z: 5 }, name: 'cobblestone' }))];
    return { spec: { kind: 'file', label: 'box', places }, steps, work: 1, already: 4, occupied: 0, skipped: [], scaffolds: 4, scaffoldPeak: 4, materials: { oak_planks: 1 }, ms: 0 };
  };

  it('the build’s last cobblestone cell placed, 62 dirt and 20 cobblestone carried: the pillar goes up on dirt (before: on cobblestone, the first kind of a tie)', async () => {
    const w = new FlatWorld();
    for (let y = F; y < F + 4; y++) w.set({ x: 6, y, z: 5 }, 'cobblestone');
    const bot = new FakeBot(w, new FakeInventory({ cobblestone: 20, dirt: 62, oak_planks: 4, stone_pickaxe: 1 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(plan(), bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    const pillar = bot.log.filter((l) => l.endsWith('(pillar)')).map((l) => l.split(' ')[2]!);
    expect(pillar).toHaveLength(4);
    expect(pillar.every((k) => k === 'dirt')).toBe(true);
  });

  it('in a job: a kind its other sections place counts as the build’s (RunnerDeps.buildItems)', async () => {
    const w = new FlatWorld();
    for (let y = F; y < F + 4; y++) w.set({ x: 6, y, z: 5 }, 'stone');
    const p = plan();
    // this section's spec places no cobblestone; the job's whole build does
    const only: Plan = { ...p, spec: { ...p.spec, places: p.spec.places.slice(0, 1) } };
    const bot = new FakeBot(w, new FakeInventory({ cobblestone: 20, dirt: 62, oak_planks: 4, stone_pickaxe: 1 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(only, { ...bot.deps(), buildItems: () => ['oak_planks', 'cobblestone'] });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(bot.log.filter((l) => l.endsWith('(pillar)')).every((l) => l.split(' ')[2] === 'dirt')).toBe(true);
  });

  it('with only the build’s kind carried, the pillar still takes it', async () => {
    const w = new FlatWorld();
    for (let y = F; y < F + 4; y++) w.set({ x: 6, y, z: 5 }, 'cobblestone');
    const bot = new FakeBot(w, new FakeInventory({ cobblestone: 20, oak_planks: 4, stone_pickaxe: 1 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(plan(), bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    expect(bot.log.filter((l) => l.endsWith('(pillar)')).every((l) => l.split(' ')[2] === 'cobblestone')).toBe(true);
  });
});
