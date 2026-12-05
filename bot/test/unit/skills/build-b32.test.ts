// Track B32 (decision 0160 addendum 3, docs/build.md "What a fetch round gathers", "The end check"): the pass that made a
// live map art's 1 303 dirt pixels coarse dirt showed four builder faults. A repair round took only the running part's
// need (18 to 60 coarse dirt a round with 26 to 28 slots free: 14 rounds); the end line said `51 still wrong after 2
// rounds` of blocks the last round had dug (a part only dug in was not read again); a resume said `117877 / 117718
// placed` (the dirt tops a stop left unmarked were planned `occupied`, out of the total, and placed by the pixel round);
// and scaffold outlived the build: what the end check's own sections left out was never dug (the dig of what is left ran
// once, before the first check), and a climb that pillared over the box it scanned left its blocks unknown.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BuildJob, changedNote, type JobDeps } from '../../../src/skills/build/job.ts';
import { planBuild, type Plan, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { BuildRunner, progressLine } from '../../../src/skills/build/runner.ts';
import { parseSpec } from '../../../src/skills/build/spec.ts';
import type { BlockLike } from '../../../src/skills/build/sim.ts';
import { key, type BuildBlock, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { block, FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

const F = FLOOR_Y + 1;

/** A map art file of one layer (`kind(x, z)` a column's block), `w` x `d`, as the formats read it. */
const artFile = (w: number, d: number, kind: (x: number, z: number) => string) => ({
  name: 'art',
  size: { x: w, y: 1, z: d },
  blocks: [...Array(w * d).keys()].map((i) => ({ pos: { x: i % w, y: 0, z: Math.floor(i / w) }, name: kind(i % w, Math.floor(i / w)) })),
});

/** `!build file art map <x> <y> <z>` over `file` (the map square of 0 0: the art at -64 -64). */
const mapSpecOf = (file: ReturnType<typeof artFile>): BuildSpec => {
  const r = parseSpec(['file', 'art', 'map', '0', String(F), '0'], { load: () => file });
  if (!r.ok) throw new Error(r.error);
  return r.spec;
};

/** A job over `spec` with the bot at `feet` in `w`; `marked`: the cells the progress marks done (a resume). */
function job(spec: BuildSpec, feet: Cell, w: FlatWorld, o: { marked?: (b: BuildBlock) => boolean; progress?: boolean; inv?: Record<string, number>; runner?: JobDeps['runner'] } = {}) {
  const bot = new FakeBot(w, new FakeInventory(o.inv ?? { white_wool: 256, stone: 256, coarse_dirt: 256, dirt: 64, cobblestone: 64 }), { x: feet.x + 0.5, y: feet.y, z: feet.z + 0.5 });
  const lines: string[] = [];
  const xs = spec.places.map((p) => p.pos.x);
  const zs = spec.places.map((p) => p.pos.z);
  const box = { min: { x: Math.min(...xs), y: F, z: Math.min(...zs) }, max: { x: Math.max(...xs), y: F, z: Math.max(...zs) } };
  const progress = o.marked || o.progress ? new BuildProgress(undefined, { args: [], feet, label: spec.label, kind: spec.kind, box, total: spec.places.length, fetch: false }) : undefined;
  for (const p of o.marked ? spec.places.filter(o.marked) : []) progress!.mark(p.pos);
  const deps: JobDeps = {
    world: w,
    position: () => bot.feet,
    plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
    runner: o.runner ?? ((plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks })),
    options: { scaffold: true, maxColumn: 6 },
    have: (it) => bot.inv.count(it),
    ...(progress ? { progress } : {}),
    log: { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: () => {}, debug: () => {} },
  };
  const sv = o.marked && progress ? BuildJob.survey(spec, w, progress) : undefined;
  const j = new BuildJob(spec, feet, deps, { max: 4096, ...(sv ? { survey: sv.survey, left: sv.left, leftovers: sv.leftovers } : {}) });
  return { bot, lines, job: j, survey: sv?.survey, progress, deps };
}

describe('Track B32: a fetch round brings what the rest of the build needs of the kinds it fetches (BuildJob.roundNeed, roundSame)', () => {
  // four sections of 64 coarse dirt (a map art's pixel round: a part's tops each), the bot carrying none; the home chests
  // hold the dirt and gravel to craft it (no coarse dirt loose there: the round crafts it)
  // (the sections run from the far end; one white wool block in the last: a kind this round does not fetch)
  const strip = (): BuildSpec => ({ kind: 'file', label: 'tops', places: [...Array(256).keys()].map((i) => ({ pos: { x: i, y: F, z: 0 }, name: i === 63 ? 'white_wool' : 'coarse_dirt' })) });
  const deps = (o: { stocked?: (item: string, n: number) => number; homeLoose?: Map<string, number> } = {}): JobDeps => ({
    world: new FlatWorld(),
    position: () => ({ x: -2, y: F, z: 0 }),
    plan: (sp, po) => Promise.resolve(planBuild(new FlatWorld(), sp, po)),
    runner: () => {
      throw new Error('no runner');
    },
    options: { scaffold: true, maxColumn: 6 },
    have: () => 0,
    canFetch: () => true,
    ...(o.homeLoose ? { homeLoose: () => o.homeLoose! } : {}),
    ...(o.stocked ? { stocked: o.stocked } : {}),
  });
  const room = { margin: 4, keepFree: 1 };

  it('a crafted kind: the running section’s 64 and the 191 the sections after it place, in one round (before: 64, a round a section)', () => {
    const j = new BuildJob(strip(), { x: -2, y: F, z: 0 }, deps({ stocked: (_it, n) => n }), { max: 64 });
    expect(j.sections.length).toBe(4);
    expect([...j.sections[0]!.items]).toEqual([['coarse_dirt', 64]]);
    const need = j.roundNeed(26, () => 64, room);
    expect(need.materials.coarse_dirt).toBe(255);
    // (no other kind is crafted ahead: the wool of the sections after it is not this round's, Track B9)
    expect(need.materials.white_wool).toBeUndefined();
  });

  it('as much as can be had without a gather (`stocked`), and as far as the room holds', () => {
    const some = new BuildJob(strip(), { x: -2, y: F, z: 0 }, deps({ stocked: (_it, n) => Math.min(n, 100) }), { max: 64 });
    expect(some.roundNeed(26, () => 64, room).materials.coarse_dirt).toBe(100);
    // 4 slots: the running section's stack and no more (the reserve keeps the rest)
    const tight = new BuildJob(strip(), { x: -2, y: F, z: 0 }, deps({ stocked: (_it, n) => n }), { max: 64 });
    expect(tight.roundNeed(6, () => 64, room).materials.coarse_dirt).toBeLessThanOrEqual(128);
    expect(tight.roundNeed(6, () => 64, room).materials.coarse_dirt).toBeGreaterThanOrEqual(63);
  });

  it('a kind loose at home is not asked twice (roundSame, then roundAhead for the other kinds)', () => {
    const j = new BuildJob(strip(), { x: -2, y: F, z: 0 }, deps({ stocked: (_it, n) => n, homeLoose: new Map([['coarse_dirt', 1000], ['white_wool', 10]]) }), { max: 64 });
    const need = j.roundNeed(26, () => 64, room);
    expect(need.materials.coarse_dirt).toBe(255);
    // (the wool loose at home: the sections after it take it as before, Track B21)
    expect(need.materials.white_wool).toBe(1);
  });

  it('the controller’s `stocked` is the bill with no gather: crafted from what home holds, no more', async () => {
    const { BuildController } = await import('../../../src/chat/commands-build.ts');
    const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-coarse-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
    const recipes = new RecipeIndex((id) => fx.items[String(id)]);
    recipes.handle(fx);
    const inv = new FakeInventory({ dirt: 30 });
    const home = new Map([['gravel', 40], ['dirt', 10]]);
    // (the controller with only what stockedOf reads of its host)
    const c = Object.create(BuildController.prototype) as { h: unknown; lessWorn: (m: Map<string, number>) => Map<string, number>; stockedOf: (item: string, n: number) => number };
    c.h = {
      throwawayMin: () => 0,
      inventory: inv,
      slots: () => [{ name: 'dirt', count: 30 }],
      bill: () => ({ home: () => home, recipes, furnaceNear: () => false }),
    };
    c.lessWorn = (m) => m;
    // 40 dirt and 40 gravel make 80 coarse dirt; asked 200, 80 can be had
    expect(c.stockedOf('coarse_dirt', 200)).toBe(80);
    expect(c.stockedOf('coarse_dirt', 50)).toBe(50);
  });
});

describe('Track B32: `still wrong` is of the world after the last round (BuildJob.endCheck)', () => {
  it('blocks over tops dug by the first round: the second reads those parts again, 0 still wrong (before: 6 still wrong, all dug)', async () => {
    const file = artFile(8, 4, () => 'white_wool');
    const spec = mapSpecOf(file);
    const w = new FlatWorld();
    for (const p of spec.places) w.set(p.pos, p.name);
    // 6 cobblestone blocks over tops (a staircase left on the art), no wrong top: the round only digs
    const over: Cell[] = [0, 1, 2, 3, 4, 5].map((i) => ({ x: -64 + i, y: F + 1 + (i % 3), z: -64 + 1 }));
    for (const c of over) w.set(c, 'cobblestone');
    const t = job(spec, { x: -66, y: F, z: -64 }, w, { marked: () => true });
    expect(await t.job.run()).toEqual({ state: 'done' });
    for (const c of over) expect(w.name(c)).toBe('air');
    expect(t.job.pixels).toMatchObject({ checked: 32, fixed: 6, wrong: 0 });
    expect(changedNote(t.job)).toContain('map pixels: 32 checked, 6 fixed');
    expect(changedNote(t.job)).not.toContain('still wrong');
  });

  it('a block over a top the round could not dig is still said wrong, and not counted fixed', async () => {
    const spec = mapSpecOf(artFile(8, 4, () => 'white_wool'));
    const w = new FlatWorld();
    for (const p of spec.places) w.set(p.pos, p.name);
    const over = { x: -64 + 2, y: F + 1, z: -64 + 2 };
    w.set(over, 'cobblestone');
    // the block comes back after each dig (a player puts it again)
    const bot = new FakeBot(w, new FakeInventory({ white_wool: 64 }), { x: -65.5, y: F, z: -63.5 });
    const d = bot.deps();
    const t = job(spec, { x: -66, y: F, z: -64 }, w, {
      marked: () => true,
      runner: (plan, hooks) =>
        new BuildRunner(plan, {
          ...d,
          ...hooks,
          dig: async (p, o) => {
            const r = await d.dig(p, o);
            if (key(p) === key(over)) w.set(over, 'cobblestone');
            return r;
          },
        }),
    });
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(w.name(over)).toBe('cobblestone');
    expect(t.job.pixels).toMatchObject({ checked: 32, fixed: 0, wrong: 1 });
  });
});

describe('Track B32: a resume’s total counts every cell it counts placed (BuildJob.total)', () => {
  // 8 x 4: dirt pixels on (x + z) even (built as coarse dirt), white wool on odd
  const file = artFile(8, 4, (x, z) => ((x + z) % 2 === 0 ? 'dirt' : 'white_wool'));
  const at = (x: number, z: number): Cell => ({ x: -64 + x, y: F, z: -64 + z });
  const artAsBefore = (): FlatWorld => {
    const w = new FlatWorld();
    for (let x = 0; x < 8; x++) for (let z = 0; z < 4; z++) w.set(at(x, z), (x + z) % 2 === 0 ? 'dirt' : 'white_wool');
    return w;
  };

  it('dirt tops a stop left unmarked in the pixel round: planned `occupied`, placed by the next round, counted (before: `32 / 16 placed`)', async () => {
    const spec = mapSpecOf(file);
    const w = artAsBefore();
    // the progress of a run stopped in its pixel round: every cell marked but the 16 dirt tops it had unmarked
    const t = job(spec, { x: -66, y: F, z: -64 }, w, { marked: (b) => b.name !== 'coarse_dirt' });
    expect(t.survey).toMatchObject({ done: 16 });
    expect(await t.job.run()).toEqual({ state: 'done' });
    for (let x = 0; x < 8; x++) for (let z = 0; z < 4; z++) expect(w.name(at(x, z))).toBe((x + z) % 2 === 0 ? 'coarse_dirt' : 'white_wool');
    expect(progressLine(t.job)).toBe('32 / 32 placed, 0 skipped');
  });

  it('a new build over an art built before (no mark at all): the tops it places again are in its total (before: `16 / 0 placed`)', async () => {
    const spec = mapSpecOf(file);
    const w = artAsBefore();
    const t = job(spec, { x: -66, y: F, z: -64 }, w, { progress: true });
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(progressLine(t.job)).toBe('16 / 16 placed, 0 skipped');
  });
});

describe('Track B32: no scaffold outlives the build', () => {
  it('a block the end check’s own sections leave out is dug before the build says done (before: it stood, the progress had it)', async () => {
    const file = artFile(8, 4, (x, z) => ((x + z) % 2 === 0 ? 'dirt' : 'white_wool'));
    const spec = mapSpecOf(file);
    const w = new FlatWorld();
    for (let x = 0; x < 8; x++) for (let z = 0; z < 4; z++) w.set({ x: -64 + x, y: F, z: -64 + z }, (x + z) % 2 === 0 ? 'dirt' : 'white_wool');
    // the pixel round's first section leaves a scaffold block out beside the art (as a climb does: the progress has it)
    const left = { x: -66, y: F, z: -60 };
    let firstPixel = true;
    const bot = new FakeBot(w, new FakeInventory({ white_wool: 64, coarse_dirt: 64, cobblestone: 64 }), { x: -65.5, y: F, z: -63.5 });
    const t = job(spec, { x: -66, y: F, z: -64 }, w, {
      marked: () => true,
      runner: (plan, hooks) => {
        if (firstPixel && plan.spec.label.endsWith('[pixels]')) {
          firstPixel = false;
          w.set(left, 'cobblestone');
          hooks.scaffoldAt?.(left, true);
        }
        return new BuildRunner(plan, { ...bot.deps(), ...hooks });
      },
    });
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(firstPixel).toBe(false);
    expect(w.name(left)).toBe('air');
    expect(t.progress!.scaffoldCells()).toEqual([]);
    expect(t.job.scaffoldLeft).toBe(0);
  });

  it('a climb that pillars up over the box it scans: its blocks are known by the block updates, all of them scaffold out (before: the 5 in the box)', async () => {
    const w = new FlatWorld();
    // a platform 2 high: no walk climbs it from the ground
    for (let x = 4; x <= 24; x++) for (let z = -12; z <= 12; z++) for (let y = F; y < F + 2; y++) w.set({ x, y, z }, 'stone_bricks');
    const listeners = new Set<(p: Cell, before: BlockLike | undefined, after: BlockLike) => void>();
    const setAndTell = (p: Cell, name: string): void => {
      const before = w.blockAt(p);
      w.set(p, name);
      for (const fn of listeners) fn(p, before, block(name));
    };
    const step = () => [...w.cells].some(([k, b]) => Number(k.split(',')[1]) === F && b.name === 'dirt');
    const unreachable = new Set<string>();
    const bot: FakeBot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 32 }), { x: 0.5, y: F, z: 0.5 }, { unreachable });
    unreachable.has = (k: string) => Number(k.split(',')[1]) - Math.floor(bot.feet.y) >= 2 && !step();
    const base = bot.deps();
    const out: string[] = [];
    const posts = Array.from({ length: 6 }, (_, i) => ({ pos: { x: 10 + i, y: F + 2, z: 0 }, stand: { x: 10 + i, y: F + 2, z: 1 } }));
    const steps: Step[] = posts.map((c) => ({ op: 'place', pos: c.pos, name: 'stone', item: 'stone', stand: c.stand }));
    const plan: Plan = { spec: { kind: 'file', label: 'posts', places: posts.map((c) => ({ pos: c.pos, name: 'stone' })) }, steps, work: 6, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials: { stone: 6 }, ms: 0 };
    const r = new BuildRunner(plan, {
      ...base,
      blockUpdates: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      goto: (g, o) => {
        if (!o?.allowPlace) return base.goto(g, o);
        // the navigator's way: a pillar 11 high beside the platform (over a tree, say), then over and down onto it
        for (let y = F; y <= F + 10; y++) {
          bot.feet = { x: 2.5, y, z: 1.5 };
          setAndTell({ x: 2, y, z: 1 }, 'dirt');
          bot.inv.add('dirt', -1);
        }
        const to = g.type === 'any' ? g.goals[0]! : g;
        if (to.type === 'block') bot.feet = { x: to.p.x + 0.5, y: to.p.y, z: to.p.z + 0.5 };
        return Promise.resolve({ ok: true });
      },
      scaffoldAt: (c, up) => void (up && out.push(key(c))),
      planAgain: () => false,
    });
    r.afterTrip();
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.placed).toBe(6);
    expect(out.sort()).toEqual(Array.from({ length: 11 }, (_, i) => key({ x: 2, y: F + i, z: 1 })).sort());
    expect(listeners.size).toBe(0);
  });
});
