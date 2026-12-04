// Track B22 (decision 0160, docs/build.md "Scaffold the build hides"): the scaffold a finished build hides stays, the
// bot comes down off a column by a step or a water drop instead of digging it, and never stays stranded up on the build.
// The offline measure (build-measure.ts) of the generated tall valley art with and without it, and of a map art file
// when B22_MAPART_FILE names one (B22_PRINT=<file> appends the lines).
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readStructure } from '../../../src/skills/build/formats/index.ts';
import { chooseLanding, comeDown, Keeper, keepRuleOf, landingOpen, landings, standsFrom, stranded, takesWater, waterDrop, yawTowards, STEP_DROP, WATER_DROP_MAX, type DownDeps, type DropDeps, type KeepRule } from '../../../src/skills/build/descent.ts';
import { BuildJob, changedNote, ETA_MIN_MS, PIXEL_ROUNDS, type JobDeps } from '../../../src/skills/build/job.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { planBuild, planBuildOnce, type Plan, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { BuildRunner, progressLine, type RunnerDeps } from '../../../src/skills/build/runner.ts';
import { hiddenLeftovers, tripHow } from '../../../src/chat/commands-build.ts';
import { add, key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { parseSpec } from '../../../src/skills/build/spec.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';
import { measureJob, measureLine, tallArt, valleySpec } from './build-measure.ts';

const F = FLOOR_Y + 1;

const print = (line: string): void => {
  console.log(`[B22] ${line}`);
  if (process.env.B22_PRINT) appendFileSync(process.env.B22_PRINT, `${line}\n`);
};

const mapRule = (cols: number[][], water = false): KeepRule => ({ map: true, cols, water });

describe('Track B22: which scaffold cells may stay (KeepRule)', () => {
  it('a map art: under the column\'s art block, never in a build cell, never above it, never outside the art', () => {
    const k = new Keeper(mapRule([[0, 0, F + 5, F + 2]]));
    expect(k.may({ x: 0, y: F, z: 0 })).toBe(true);
    expect(k.may({ x: 0, y: F + 4, z: 0 })).toBe(true);
    expect(k.may({ x: 0, y: F + 2, z: 0 })).toBe(false); // a support of the art: a build cell
    expect(k.may({ x: 0, y: F + 5, z: 0 })).toBe(false); // the art block itself
    expect(k.may({ x: 0, y: F + 6, z: 0 })).toBe(false); // above it: the map would show it
    expect(k.may({ x: 1, y: F, z: 0 })).toBe(false); // outside the art
  });

  it('any other build: only walled in on four sides by its cells and covered', () => {
    // a ring of wall 5 x 5 (x, z 0..4), 4 high, a roof at F + 4 over the inside
    const cols: number[][] = [];
    for (let x = 0; x <= 4; x++)
      for (let z = 0; z <= 4; z++) {
        const edge = x === 0 || x === 4 || z === 0 || z === 4;
        cols.push([x, z, ...(edge ? [F, F + 1, F + 2, F + 3, F + 4] : [F + 4])]);
      }
    const k = new Keeper({ map: false, cols, water: false });
    expect(k.may({ x: 2, y: F + 1, z: 2 })).toBe(true); // inside, under the roof, walls on all sides
    expect(k.may({ x: 2, y: F + 4, z: 2 })).toBe(false); // the roof cell
    // a wall with a gap on one side: open to the outside
    const open = new Keeper({ map: false, cols: cols.map((c) => (c[0] === 4 && c[1] === 2 ? [4, 2, F + 4] : c)), water: false });
    expect(open.may({ x: 2, y: F + 1, z: 2 })).toBe(false);
    expect(open.may({ x: 3, y: F + 1, z: 1 })).toBe(true); // that row is still walled
  });

  it('keepRuleOf: the columns of the area only, and nothing for a clear', () => {
    const spec: BuildSpec = { kind: 'file', label: 'x', places: [{ pos: { x: 0, y: F + 3, z: 0 }, name: 'stone' }, { pos: { x: 40, y: F + 3, z: 0 }, name: 'stone' }], map: true };
    const r = keepRuleOf(spec, { min: { x: -5, y: F, z: -5 }, max: { x: 5, y: F + 9, z: 5 } }, true)!;
    expect(r.cols).toEqual([[0, 0, F + 3]]);
    expect(r.map).toBe(true);
    expect(r.water).toBe(true);
    expect(keepRuleOf({ kind: 'clear', label: 'c', places: [], box: { min: { x: 0, y: F, z: 0 }, max: { x: 1, y: F, z: 1 } } }, { min: { x: -5, y: F, z: -5 }, max: { x: 5, y: F, z: 5 } }, false)).toBeUndefined();
  });
});

describe('Track B22: the way down off a top (landings, chooseLanding)', () => {
  const column = (w: FlatWorld, x: number, z: number, h: number): void => {
    for (let k = 0; k < h; k++) w.set({ x, y: F + k, z }, 'cobblestone');
  };

  it('a column top of 3: a harmless step down to any side', () => {
    const w = new FlatWorld();
    column(w, 0, 0, 3);
    const ls = landings(w, { x: 0, y: F + 3, z: 0 }, WATER_DROP_MAX);
    expect(ls).toHaveLength(4);
    expect(ls.every((l) => l.drop === 3 && l.water)).toBe(true);
    expect(chooseLanding(ls, false)?.way).toBe('step');
  });

  it('a column top of 20: a water drop with a bucket, none without; the least drop first', () => {
    const w = new FlatWorld();
    column(w, 0, 0, 20);
    column(w, 1, 0, 6); // a ledge 6 high east of it
    const ls = landings(w, { x: 0, y: F + 20, z: 0 }, WATER_DROP_MAX);
    expect(chooseLanding(ls, false)).toBeUndefined();
    const l = chooseLanding(ls, true)!;
    expect(l.way).toBe('water');
    expect(l.land).toEqual({ x: 1, y: F + 6, z: 0 });
    expect(l.drop).toBe(14);
  });

  it('no water drop onto a block that does not take the water on its top, nor deeper than WATER_DROP_MAX', () => {
    const w = new FlatWorld();
    column(w, 0, 0, 10);
    for (const [x, z] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const)
      w.set({ x, y: F, z }, 'oak_slab'); // a slab: no full top (a waterlogged top slab breaks nothing)
    expect(chooseLanding(landings(w, { x: 0, y: F + 10, z: 0 }, WATER_DROP_MAX), true)).toBeUndefined();
    expect(takesWater({ name: 'white_wool', boxes: [[0, 0, 0, 1, 1, 1]] })).toBe(true);
    expect(takesWater({ name: 'oak_leaves', boxes: [[0, 0, 0, 1, 1, 1]] })).toBe(false);
    expect(takesWater({ name: 'chest', boxes: [[0, 0, 0, 1, 1, 1]] })).toBe(false);
    const deep = new FlatWorld();
    column(deep, 0, 0, WATER_DROP_MAX + 4);
    expect(chooseLanding(landings(deep, { x: 0, y: F + WATER_DROP_MAX + 4, z: 0 }, WATER_DROP_MAX), true)).toBeUndefined();
  });

  it('the yaw towards a side (Bedrock: 0 south, 90 west, -90 east, 180 north)', () => {
    expect(yawTowards(0, 1)).toBeCloseTo(0);
    expect(yawTowards(-1, 0)).toBeCloseTo(90);
    expect(yawTowards(1, 0)).toBeCloseTo(-90);
    expect(Math.abs(yawTowards(0, -1))).toBeCloseTo(180);
  });
});

/** A spec of one tall cell at (0, top, 0) and its column's supports, as a map art: the column for it is hidden below. */
function towerArt(top: number, extra: Cell[] = []): BuildSpec {
  const places = [{ pos: { x: 0, y: F + top, z: 0 }, name: 'white_wool' }, ...extra.map((pos) => ({ pos, name: 'white_wool' }))];
  return { kind: 'file', label: 'tower', places, map: true };
}

describe('Track B22: the planner leaves a column the build hides', () => {
  const area = { min: { x: -8, y: F - 1, z: -8 }, max: { x: 8, y: F + 30, z: 8 } };
  const descends = (p: Plan) => p.steps.filter((s): s is Extract<Step, { op: 'descend' }> => s.op === 'descend');

  it('without a bucket: the lowest 3 cells of a column under hidden cells stay (a step down), the rest are dug', () => {
    // a block 10 up at (1, 0) over nothing: the column stands beside it at (0, 0) or round it; the art covers 0..2 x 0..2
    const cells: Cell[] = [];
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (x !== 0 || z !== 0) cells.push({ x, y: F + 12, z });
    const spec = towerArt(12, cells);
    const p0 = planBuild(new FlatWorld(), spec, { start: { x: 0, y: F, z: -6 }, maxColumn: 16, area });
    const keep = keepRuleOf(spec, area, false)!;
    const p1 = planBuild(new FlatWorld(), spec, { start: { x: 0, y: F, z: -6 }, maxColumn: 16, area, keep });
    expect(descends(p0).every((d) => !d.keep)).toBe(true);
    const kept = descends(p1).filter((d) => d.keep);
    expect(kept.length).toBeGreaterThan(0);
    for (const d of kept) {
      expect(d.keep).toBeLessThanOrEqual(STEP_DROP);
      expect(d.way).toBe('step');
    }
    expect(p1.kept).toBe(kept.reduce((a, d) => a + d.keep!, 0));
    expect(p1.skipped).toEqual(p0.skipped);
  });

  it('with a bucket: the whole hidden column stays and the bot drops onto water; the peak counts the blocks it leaves', () => {
    const cells: Cell[] = [];
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (x !== 0 || z !== 0) cells.push({ x, y: F + 12, z });
    const spec = towerArt(12, cells);
    const keep = keepRuleOf(spec, area, true)!;
    const p0 = planBuild(new FlatWorld(), spec, { start: { x: 0, y: F, z: -6 }, maxColumn: 16, area });
    const p1 = planBuild(new FlatWorld(), spec, { start: { x: 0, y: F, z: -6 }, maxColumn: 16, area, keep });
    const kept = descends(p1).filter((d) => d.keep);
    expect(kept.some((d) => d.way === 'water' && d.keep! > STEP_DROP)).toBe(true);
    for (const d of kept) expect(d.keep).toBeLessThan(d.height + 1);
    expect(p1.scaffoldPeak).toBeGreaterThanOrEqual(p0.scaffoldPeak);
    // no kept cell is a cell of the build, none is above its column's art block
    const k = new Keeper(keep);
    for (const d of kept) for (let i = 0; i < d.keep!; i++) expect(k.may(add(d.base, 0, i, 0))).toBe(true);
  });

  it('a build that is no map art keeps nothing under the map rule (keepRuleOf map false: walled-in cells only)', () => {
    const r = parseSpec(['pillar', '0', String(F), '0', '12', 'stone'], { feet: { x: 0, y: F, z: 0 } });
    if (!r.ok) throw new Error(r.error);
    const keep = keepRuleOf(r.spec, area, true)!;
    expect(keep.map).toBe(false);
    const p = planBuild(new FlatWorld(), r.spec, { start: { x: 3, y: F, z: 0 }, maxColumn: 16, area, keep });
    expect(p.kept ?? 0).toBe(0);
  });
});

describe('Track B22: a kept block never costs a cell', () => {
  /** Art blocks (each over its support) at `x, y over the ground, z`. */
  const art = (cells: number[][]): BuildSpec => ({
    kind: 'file',
    label: 'art',
    map: true,
    free: true,
    column: 60,
    places: cells.flatMap(([x, y, z]) => [
      { pos: { x: x!, y: F + y! - 1, z: z! }, name: 'stone' },
      { pos: { x: x!, y: F + y!, z: z! }, name: 'white_wool' },
    ]),
  });
  const columns = (p: Plan) => {
    const out: { base: string; height: number; keep: number }[] = [];
    for (const s of p.steps) {
      if (s.op === 'pillar') out.push({ base: `${s.base.x},${s.base.z}`, height: s.height, keep: 0 });
      if (s.op === 'descend') out[out.length - 1]!.keep = s.keep ?? 0;
    }
    return out;
  };

  it('a top cell only a column grown again on its base reaches: that base is dug as before, the others keep theirs', () => {
    // 3 x 5 columns of art, the section's area just over them: the cell 21 up at (1, 2) and the one 20 up at (1, 3)
    // are reached only from columns on the base (1, 3) grown again after it served lower cells
    const spec = art([
      [0, 4, 0], [0, 13, 1], [0, 22, 2], [0, 7, 3], [0, 20, 4],
      [1, 6, 0], [1, 7, 1], [1, 26, 3], [1, 10, 4],
      [2, 25, 0], [2, 9, 1], [2, 25, 3], [2, 4, 4],
    ]);
    const a = { min: { x: 0, y: F - 1, z: 0 }, max: { x: 2, y: F + 40, z: 4 } };
    const o: PlanOptions = { start: { x: 0, y: F, z: -1 }, maxColumn: 60, area: a, scaffold: true, free: true };
    const keep = keepRuleOf(spec, a, false)!;
    const before = planBuild(new FlatWorld(), spec, o);
    const alone = planBuildOnce(new FlatWorld(), spec, { ...o, keep });
    const p = planBuild(new FlatWorld(), spec, { ...o, keep });
    expect(before.skipped).toEqual([]);
    // kept blocks alone: the column on (1, 3) keeps 3, and the cells the later column there placed are left
    expect(alone.skipped.length).toBeGreaterThan(0);
    expect(columns(alone).find((c) => c.base === '1,3')!.keep).toBe(3);
    // with the check: every cell placed; every column on (1, 3) dug as before; the column on (0, 2) still keeps 3
    expect(p.skipped).toEqual([]);
    expect(p.work).toBe(before.work);
    const cols = columns(p);
    expect(cols.filter((c) => c.base === '1,3').map((c) => c.keep)).toEqual(cols.filter((c) => c.base === '1,3').map(() => 0));
    expect(cols.filter((c) => c.base === '1,3').length).toBeGreaterThan(1);
    expect(cols.find((c) => c.base === '0,2')!.keep).toBe(3);
    expect(p.kept).toBe(3);
  });

  it('with a bucket: a column kept whole under a cell another column on its base reaches is dug as before', () => {
    const spec = art([[0, 21, 0], [0, 18, 1], [0, 16, 2], [1, 4, 0], [1, 31, 1]]);
    const a = { min: { x: 0, y: F - 1, z: 0 }, max: { x: 1, y: F + 40, z: 2 } };
    const o: PlanOptions = { start: { x: 0, y: F, z: -1 }, maxColumn: 60, area: a, scaffold: true, free: true };
    const keep = keepRuleOf(spec, a, true)!;
    const before = planBuild(new FlatWorld(), spec, o);
    const alone = planBuildOnce(new FlatWorld(), spec, { ...o, keep });
    const p = planBuild(new FlatWorld(), spec, { ...o, keep });
    expect(before.skipped).toEqual([]);
    expect(alone.skipped.length).toBeGreaterThan(0);
    expect(columns(alone)[0]!.keep).toBeGreaterThan(STEP_DROP); // (a water drop off the whole column)
    expect(p.skipped).toEqual([]);
    expect(columns(p)).toEqual(columns(before));
  });

  it('never a landing the build walls in (a pit between taller strips): it has to walk out of a small pocket', () => {
    const w = new FlatWorld();
    expect(landingOpen(w, { x: 0, y: F, z: 0 })).toBe(true);
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) if (x || z) for (let y = F; y < F + 4; y++) w.set({ x, y, z }, 'stone');
    expect(landingOpen(w, { x: 0, y: F, z: 0 })).toBe(false); // walls 4 high round it
    w.set({ x: 1, y: F, z: 0 }, 'air');
    w.set({ x: 1, y: F + 1, z: 0 }, 'air');
    expect(landingOpen(w, { x: 0, y: F, z: 0 })).toBe(true); // a way out
  });
});

describe('Track B22: the offline measure of a tall valley art, the columns left standing', () => {
  it('the generated art (2 x 1 tiles, strips 20 and more high): as many placed, fewer column blocks dug', () => {
    const s = tallArt(64, 33, 21);
    const spec = valleySpec(s);
    const before = measureJob(spec, { x: 32, y: F, z: -72 });
    const step = measureJob(spec, { x: 32, y: F, z: -72 }, { keep: { water: false } });
    const water = measureJob(spec, { x: 32, y: F, z: -72 }, { keep: { water: true } });
    print(measureLine('generated 64x33, digging every column (B21)', before));
    print(measureLine('generated 64x33, kept, no bucket (steps of 3)', step));
    print(measureLine('generated 64x33, kept, a water bucket', water));
    expect(step.placed).toBe(before.placed);
    expect(water.placed).toBe(before.placed);
    expect(step.unreachable).toBeLessThanOrEqual(before.unreachable + 2);
    expect(water.unreachable).toBeLessThanOrEqual(before.unreachable + 2);
    expect(water.kept).toBeGreaterThan(step.kept);
    expect(water.seconds).toBeLessThan(before.seconds);
  }, 600_000);

  const file = process.env.B22_MAPART_FILE;
  it.skipIf(!file || !existsSync(file))('the map art file named by B22_MAPART_FILE', () => {
    const s = readStructure(readFileSync(file!), 'litematic', 'art');
    const spec = valleySpec(s);
    for (const [name, o] of [
      ['map art file, digging every column (B21)', {}],
      ['map art file, kept, a water bucket', { keep: { water: true } }],
      ['map art file, kept, no bucket (steps of 3)', { keep: { water: false } }],
    ] as const) {
      const m = measureJob(spec, { x: 10, y: F, z: -80 }, o);
      print(measureLine(name, m));
    }
  }, 6 * 3_600_000);
});

describe('Track B22: the runner leaves the kept blocks and comes off them', () => {
  const area = { min: { x: -8, y: F - 1, z: -8 }, max: { x: 8, y: F + 30, z: 8 } };
  const ring = (): Cell[] => {
    const cells: Cell[] = [];
    for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (x !== 0 || z !== 0) cells.push({ x, y: F + 12, z });
    return cells;
  };

  async function run(water: boolean, o: { dropFails?: boolean; ups?: number[] } = {}) {
    const spec = towerArt(12, ring());
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ white_wool: 64, netherrack: 256 }), { x: 0.5, y: F, z: -5.5 });
    const keep = keepRuleOf(spec, area, water)!;
    const plan = planBuild(w, spec, { start: { x: 0, y: F, z: -6 }, maxColumn: 16, area, keep });
    const drops: Cell[] = [];
    const deps = {
      ...bot.deps(),
      ...(water
        ? {
            canWaterDrop: () => undefined,
            bucketUp: () => (o.ups?.push(bot.feet.y), Promise.resolve()),
            waterDrop: (land: Cell) => {
              drops.push(land);
              if (o.dropFails) return Promise.resolve({ ok: false, why: 'the clutch missed', hpLost: 0, ticks: 30 });
              bot.feet = { x: land.x + 0.5, y: land.y, z: land.z + 0.5 };
              return Promise.resolve({ ok: true, hpLost: 0, ticks: 40 });
            },
          }
        : {}),
    };
    const r = new BuildRunner(plan, deps);
    const end = await r.run();
    return { plan, r, end, w, bot, drops, keep: new Keeper(keep) };
  }

  it('no bucket: the steps of 3 leave their blocks, every cell placed, nothing out', async () => {
    const t = await run(false);
    expect(t.end).toEqual({ state: 'done' });
    expect(t.r.stats.skipped).toEqual([]);
    expect(t.r.stats.scaffoldsKept).toBe(t.plan.kept);
    expect(t.r.stats.scaffoldsRemoved + (t.r.stats.scaffoldsKept ?? 0)).toBe(t.r.stats.scaffoldsPlaced);
    expect(t.r.scaffoldsOut()).toBe(0); // (the kept blocks are no scaffold out: no cleanup digs them)
    for (const p of towerArt(12, ring()).places) expect(t.w.name(p.pos)).toBe('white_wool');
  });

  it('a water bucket: the whole hidden column stays, the bot drops onto the landing; only hidden cells keep a block', async () => {
    const t = await run(true);
    expect(t.end).toEqual({ state: 'done' });
    expect(t.drops.length).toBeGreaterThan(0);
    expect(t.r.stats.waterDrops).toBe(t.drops.length);
    expect(t.r.stats.scaffoldsKept).toBeGreaterThan(STEP_DROP);
    // every block left in the world that is no cell of the build is one the build hides
    const want = new Set(towerArt(12, ring()).places.map((p) => key(p.pos)));
    for (const [k, b] of t.w.cells) {
      if (b.name === 'air' || want.has(k)) continue;
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      expect(t.keep.may({ x, y, z })).toBe(true);
    }
  });

  it('a climb over 3 starts with the water bucket put in the hotbar, on the ground (a push off is clutched)', async () => {
    const ups: number[] = [];
    const t = await run(true, { ups });
    expect(t.end).toEqual({ state: 'done' });
    expect(ups.length).toBeGreaterThan(0);
    expect(ups.every((y) => y === F)).toBe(true);
  });

  it('a water drop that fails on the top: the kept blocks are dug after all (as before)', async () => {
    const t = await run(true, { dropFails: true });
    expect(t.end).toEqual({ state: 'done' });
    expect(t.r.stats.scaffoldsKept ?? 0).toBe(0);
    expect(t.r.scaffoldsOut()).toBe(0);
    expect(t.r.stats.scaffoldsRemoved).toBe(t.r.stats.scaffoldsPlaced);
  });
});

interface Vec {
  x: number;
  y: number;
  z: number;
}

describe('Track B22: up on the build with no walk down (stranded, comeDown)', () => {
  /** A strip 12 high at x 0, z 0..4 (the build), the bot on its top at z 2. */
  function strip(o: { water?: boolean } = {}) {
    const w = new FlatWorld();
    const cells = new Set<string>();
    for (let z = 0; z <= 4; z++)
      for (let y = F; y < F + 12; y++) {
        w.set({ x: 0, y, z }, 'white_wool');
        cells.add(key({ x: 0, y, z }));
      }
    let feet: Vec = { x: 0.5, y: F + 12, z: 2.5 };
    const lines: string[] = [];
    const dug: Cell[] = [];
    const drops: Cell[] = [];
    const d: DownDeps = {
      blockAt: (p) => w.blockAt(p),
      position: () => feet,
      onGround: () => true,
      waitTicks: () => Promise.resolve(),
      goto: (g) => {
        feet = { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 };
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        w.set(p, 'air');
        let y = Math.floor(feet.y);
        while (w.blockAt({ x: Math.floor(feet.x), y: y - 1, z: Math.floor(feet.z) })!.boxes.length === 0) y--;
        feet = { ...feet, y };
        return Promise.resolve({ ok: true });
      },
      ...(o.water
        ? {
            canWater: () => undefined,
            waterDrop: (land: Cell) => {
              drops.push(land);
              feet = { x: land.x + 0.5, y: land.y, z: land.z + 0.5 };
              return Promise.resolve({ ok: true, hpLost: 0, ticks: 40 });
            },
          }
        : {}),
      log: { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: () => {}, debug: () => {} },
    };
    const onBuild = (c: Cell) => cells.has(key(c));
    return { w, d, onBuild, lines, dug, drops, feet: () => feet, cells };
  }

  it('stranded on a strip top: no walk gets off the build; on the ground: not; a stair of the build down: not', () => {
    const t = strip();
    expect(stranded(t.w, { x: 0, y: F + 12, z: 2 }, t.onBuild)).toMatchObject({ stranded: true, sure: true });
    expect(stranded(t.w, { x: 1, y: F, z: 2 }, t.onBuild).stranded).toBe(false);
    for (let k = 1; k <= 11; k++) t.w.set({ x: k, y: F + 11 - k, z: 2 }, 'white_wool');
    const stair = (c: Cell) => t.onBuild(c) || (c.z === 2 && c.x > 0 && c.y === F + 11 - c.x);
    expect(stranded(t.w, { x: 0, y: F + 12, z: 2 }, stair).stranded).toBe(false);
    expect(standsFrom(t.w, { x: 0, y: F + 12, z: 2 }, 24, 4000).whole).toBe(true);
  });

  it('with a water bucket: the water drop off the strip, nothing dug', async () => {
    const t = strip({ water: true });
    const r = await comeDown(t.d, { onBuild: t.onBuild, dug: (c) => t.dug.push(c) });
    expect(r.way).toBe('water');
    expect(t.drops).toHaveLength(1);
    expect(t.dug).toHaveLength(0);
    expect(t.feet().y).toBe(F);
    expect(t.lines.some((l) => /^build: water drop of 12 from .* \(stranded on the build\)/.test(l))).toBe(true);
  });

  it('without: the blocks under the feet dug until a walk gets off (a drop of 3 at most), and said', async () => {
    const t = strip();
    const r = await comeDown(t.d, { onBuild: t.onBuild, dug: (c) => t.dug.push(c) });
    expect(r.way).toBe('dig');
    expect(t.dug.length).toBe(12 - STEP_DROP);
    expect(t.feet().y).toBe(F + STEP_DROP);
    expect(t.lines.some((l) => l.startsWith(`build: came down by digging ${12 - STEP_DROP} blocks under me`))).toBe(true);
  });

  it('not on the build: nothing done', async () => {
    const t = strip();
    t.d.position = () => ({ x: 5.5, y: F, z: 5.5 });
    expect((await comeDown(t.d, { onBuild: t.onBuild })).way).toBe('none');
  });

  it('never digs over a deep drop under the block', async () => {
    const t = strip();
    for (let y = F + 6; y <= F + 9; y++) t.w.set({ x: 0, y, z: 2 }, 'air');
    const r = await comeDown(t.d, { onBuild: t.onBuild });
    expect(r.way).toBe('none');
    expect(r.why).toMatch(/digging down would drop me 5 blocks/);
  });
});

describe('Track B22: the water drop (waterDrop) moves the body and waits for the clutch', () => {
  it('steps off towards the landing, lets go in the air, waits for the clutch, says the health lost', async () => {
    let tick = 0;
    let pos: Vec = { x: 0.5, y: F + 20, z: 0.5 };
    let ground = true;
    let clutch = 0;
    let forward = 0;
    const moves: { forward?: number; yaw?: number; sneak?: boolean }[] = [];
    let wanted = false;
    let wantedInAir = false;
    const d: DropDeps = {
      position: () => pos,
      onGround: () => ground,
      inWater: () => false,
      waitTicks: () => {
        tick++;
        if (forward > 0 && ground && tick > 3) {
          ground = false; // off the edge
          pos = { x: 1.6, y: pos.y, z: 0.5 };
        } else if (!ground) {
          wantedInAir ||= wanted;
          pos = { ...pos, y: Math.max(F, pos.y - 2) };
          if (pos.y === F) {
            ground = true;
            clutch = 10;
          }
        } else if (clutch > 0) clutch--;
        return Promise.resolve();
      },
      move: (c) => {
        moves.push(c);
        if (c.forward !== undefined) forward = c.forward;
      },
      bucketReady: () => Promise.resolve(true),
      want: (on) => (wanted = on),
      clutching: () => clutch > 0,
      health: () => 20,
    };
    const r = await waterDrop(d, { x: 1, y: F, z: 0 });
    expect(r).toMatchObject({ ok: true, hpLost: 0 });
    expect(wantedInAir).toBe(true);
    expect(wanted).toBe(false);
    expect(clutch).toBe(0);
    // (Track B27: to the edge sneaking, then off it with the sneak let go)
    expect(moves[0]).toMatchObject({ forward: 1, sneak: true });
    expect(moves[1]).toMatchObject({ forward: 1, sneak: false });
    expect(moves[0]!.yaw).toBeCloseTo(-90, 0);
  });

  it('no bucket: nothing moves', async () => {
    const moves: unknown[] = [];
    const r = await waterDrop({ position: () => ({ x: 0.5, y: F + 9, z: 0.5 }), onGround: () => true, inWater: () => false, waitTicks: () => Promise.resolve(), move: (c) => void moves.push(c), bucketReady: () => Promise.resolve('no water bucket'), want: () => {}, clutching: () => false, health: () => 20 }, { x: 1, y: F, z: 0 });
    expect(r).toMatchObject({ ok: false, why: 'no water bucket' });
    expect(moves).toEqual([]);
  });
});

describe('Track B22: the job (the map pixel check, sections with nothing left, the total, the eta, a stuck walk)', () => {
  /** A job over `spec` with the bot at `feet`; `walk` the navigator (moves the bot), `comeDown` the way down. */
  function job(
    spec: BuildSpec,
    feet: Cell,
    o: {
      walk?: (bot: FakeBot, c: Cell) => boolean;
      comeDown?: JobDeps['comeDown'];
      world?: FlatWorld;
      max?: number;
      inv?: Record<string, number>;
      more?: Partial<JobDeps>;
      runner?: (bot: FakeBot) => Partial<RunnerDeps>;
    } = {},
  ) {
    const w = o.world ?? new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory(o.inv ?? { white_wool: 256, stone: 256, dirt: 64, cobblestone: 64 }), { x: feet.x + 0.5, y: feet.y, z: feet.z + 0.5 });
    const lines: string[] = [];
    const walks: Cell[] = [];
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks, ...o.runner?.(bot) }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      ...(o.walk ? { approach: (c: Cell) => (walks.push(c), Promise.resolve(o.walk!(bot, c))) } : {}),
      ...(o.comeDown ? { comeDown: o.comeDown } : {}),
      log: { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: () => {}, debug: () => {} },
      ...o.more,
    };
    return { w, bot, lines, walks, job: new BuildJob(spec, feet, deps, { max: o.max ?? 4096 }) };
  }
  const flatArt = (n: number): BuildSpec => {
    const places = [];
    for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) places.push({ pos: { x, y: F, z }, name: 'white_wool' });
    return { kind: 'file', label: 'art', places, map: true };
  };

  it('a map art: a block over a pixel is dug and a wrong top placed again; the end line counts them', async () => {
    const w = new FlatWorld();
    w.set({ x: 1, y: F + 1, z: 1 }, 'dirt'); // over a pixel
    w.set({ x: 2, y: F, z: 2 }, 'stone'); // a wrong top (left by the plan: another block in its cell)
    const t = job(flatArt(4), { x: -2, y: F, z: 0 }, { world: w });
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(t.w.name({ x: 1, y: F + 1, z: 1 })).toBe('air');
    expect(t.w.name({ x: 2, y: F, z: 2 })).toBe('white_wool');
    expect(t.job.pixels).toEqual({ checked: 16, fixed: 2, wrong: 0, unread: 0 });
    expect(changedNote(t.job)).toContain('map pixels: 16 checked, 2 fixed');
    expect(t.lines.some((l) => l.startsWith('build: map pixels: 16 checked: 2 blocks over or in an art top to dig, 1 top to place again'))).toBe(true);
    expect(PIXEL_ROUNDS).toBe(2);
  });

  it('no map art: no pixel check', async () => {
    const t = job({ ...flatArt(3), map: false }, { x: -2, y: F, z: 0 });
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(t.job.pixels).toBeUndefined();
    expect(t.lines.some((l) => l.includes('map pixels'))).toBe(false);
  });

  it('a section with nothing left is passed without a walk; the total stays the cells to place', async () => {
    // two sections (max 8): the first in place already when the job began (out of the total), the second's cells half
    // in place by a placement nobody marked after the job began (found: done)
    const w = new FlatWorld();
    const places = [];
    for (let x = 0; x < 16; x++) places.push({ pos: { x, y: F, z: 0 }, name: 'stone' });
    const spec: BuildSpec = { kind: 'file', label: 'two', places };
    for (let x = 0; x < 8; x++) w.set({ x, y: F, z: 0 }, 'stone');
    const t = job(spec, { x: 20, y: F, z: 0 }, { world: w, max: 8, walk: (bot, c) => ((bot.feet = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 }), true) });
    const total0 = t.job.total;
    for (let x = 8; x < 12; x++) w.set({ x, y: F, z: 0 }, 'stone');
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(total0).toBe(8);
    expect(t.job.total).toBe(8);
    expect(t.job.found).toBe(4);
    expect(progressLine(t.job)).toBe('8 / 8 placed, 0 skipped');
    expect(t.lines.some((l) => /^build: section \d of 2: nothing left to place \(passed\)$/.test(l))).toBe(true);
  });

  it('a cell skipped as its section ran and placed by the try after: the total stays the cells to place', async () => {
    let refusals = 3;
    const t = job(flatArt(3), { x: -2, y: F, z: 0 }, {
      runner: (bot) => {
        const deps = bot.deps();
        return { place: (p, po) => (p.x === 1 && p.z === 1 && refusals-- > 0 ? Promise.resolve({ ok: false, reason: 'refused' }) : deps.place(p, po)) };
      },
    });
    expect(await t.job.run()).toEqual({ state: 'done' });
    expect(refusals).toBeLessThanOrEqual(0);
    expect(t.lines.some((l) => l.startsWith('build: one more try for the 1 cell'))).toBe(true);
    expect(t.job.total).toBe(9);
    expect(progressLine(t.job)).toBe('9 / 9 placed, 0 skipped');
  });

  it('a column step skipped (pushed off it): no skip once its scaffold is gone and every cell it served is placed', () => {
    const w = new FlatWorld();
    w.set({ x: 5, y: F, z: 5 }, 'cobblestone'); // a column still standing
    w.set({ x: 0, y: F, z: 0 }, 'white_wool'); // a served cell placed (by the try after)
    const t = job(flatArt(3), { x: -2, y: F, z: 0 }, { world: w });
    const j = t.job as unknown as { agg: { skipped: { pos: Cell; reason: string }[] }; served: Map<string, Cell[]>; dropCleanedDescends(): void };
    const skip = (x: number, reason: string) => ({ pos: { x, y: F, z: 5 }, reason });
    j.agg.skipped.push(
      skip(5, 'descend: waited: no stand in reach'), // its scaffold still stands: a skip
      skip(6, 'descend: waited: no stand in reach'), // gone, served nothing left: no skip
      skip(7, 'no stand in reach'), // a cell of the build: a skip
      skip(8, 'pillar: column: wait:no stand in reach'), // gone, its served cell placed: no skip
      skip(9, 'pillar: column: wait:no stand in reach'), // gone, a served cell not placed: a skip
    );
    j.served.set(key({ x: 8, y: F, z: 5 }), [{ x: 0, y: F, z: 0 }]);
    j.served.set(key({ x: 9, y: F, z: 5 }), [{ x: 0, y: F, z: 0 }, { x: 1, y: F, z: 1 }]);
    j.dropCleanedDescends();
    expect(j.agg.skipped.map((k) => k.pos.x)).toEqual([5, 7, 9]);
  });

  it('a column step skipped: the cells it served are the places its plan made from that column top', () => {
    const t = job(flatArt(3), { x: -2, y: F, z: 0 });
    const j = t.job as unknown as { served: Map<string, Cell[]>; noteServed(r: unknown): void };
    const base = { x: 4, y: F, z: 4 };
    const steps: Step[] = [
      { op: 'pillar', base, height: 6 },
      { op: 'place', pos: { x: 3, y: F + 6, z: 4 }, name: 'white_wool', item: 'white_wool', top: { x: 4, y: F + 6, z: 4 } },
      { op: 'place', pos: { x: 3, y: F + 6, z: 5 }, name: 'white_wool', item: 'white_wool', top: { x: 4, y: F + 6, z: 4 } },
      { op: 'place', pos: { x: 0, y: F, z: 0 }, name: 'white_wool', item: 'white_wool' },
      { op: 'descend', base, height: 6 },
    ];
    j.noteServed({ stats: { skipped: [{ pos: base, reason: 'pillar: column: wait:no stand in reach' }, { pos: { x: 0, y: F, z: 0 }, reason: 'place: timeout' }] }, plan: { steps } });
    expect([...j.served.entries()]).toEqual([
      [
        key(base),
        [
          { x: 3, y: F + 6, z: 4 },
          { x: 3, y: F + 6, z: 5 },
        ],
      ],
    ]);
  });

  it('the eta waits for a long enough stretch', () => {
    const t = job(flatArt(30), { x: -2, y: F, z: 0 });
    expect(t.job.etaS()).toBeUndefined();
    expect(ETA_MIN_MS).toBe(60_000);
  });

  it('a walk that fails at once from the same cell twice: down first, then again; no way down stops the job', async () => {
    // a cell inside a closed wall, the bot outside: the section's walk in and the sweep's go to the same stand
    const w = new FlatWorld();
    for (let i = -5; i <= 5; i++)
      for (let y = F; y < F + 3; y++)
        for (const [x, z] of [
          [i, -5],
          [i, 5],
          [-5, i],
          [5, i],
        ] as const)
          w.set({ x, y, z }, 'stone');
    const downs: boolean[] = [];
    const t = job({ kind: 'file', label: 'inside', places: [{ pos: { x: 0, y: F, z: 0 }, name: 'stone' }] }, { x: -8, y: F, z: 0 }, {
      world: w,
      walk: () => false,
      comeDown: (o) => {
        downs.push(o.force === true);
        return Promise.resolve(o.force ? { way: 'none' as const, why: 'no way down' } : { way: 'none' as const });
      },
    });
    const end = await t.job.run();
    expect(downs.some((f) => f)).toBe(true);
    expect(end.state).toBe('stopped');
    expect((end as { reason: string }).reason).toMatch(/^the walk to the stand at -?\d+ -60 -?\d+ fails at once from -8 -60 0 \(no way down\): get me down .*!build resume$/);
  });

  it('a fetch round from a strip top: the bot comes down (a map art digs) before the round walks home', async () => {
    // the Realm's stop: a walk planned from a strip top with only drops down; here the round is due at once (no wool)
    const calls: { digFirst?: boolean }[] = [];
    const t = job(flatArt(3), { x: -2, y: F, z: 0 }, {
      inv: { stone: 64, cobblestone: 64 },
      more: { canFetch: () => true },
      comeDown: (o) => {
        calls.push(o.digFirst !== undefined ? { digFirst: o.digFirst } : {});
        return Promise.resolve({ way: 'dig' as const });
      },
    });
    const end = await t.job.run();
    expect(end).toMatchObject({ state: 'restock', items: ['white_wool'] });
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.every((c) => c.digFirst === true)).toBe(true);
    expect(t.lines).toContain('build: down before a fetch round (dig)');
  });

  it('a room shut in by the build, on its ground floor: never stranded (nothing dug)', () => {
    const w = new FlatWorld();
    const cells = new Set<string>();
    const put = (c: Cell) => (w.set(c, 'stone'), cells.add(key(c)));
    for (let x = -3; x <= 3; x++)
      for (let z = -3; z <= 3; z++) {
        put({ x, y: F, z }); // the floor
        put({ x, y: F + 4, z }); // the roof
        if (Math.abs(x) === 3 || Math.abs(z) === 3) for (let y = F + 1; y <= F + 3; y++) put({ x, y, z });
      }
    expect(stranded(w, { x: 0, y: F + 1, z: 0 }, (c) => cells.has(key(c)))).toMatchObject({ stranded: false });
  });

  it('scaffold blocks a run before left: those the map art hides stay (forgotten), the rest are dug first', () => {
    const spec: BuildSpec = { kind: 'file', label: 'art', places: [{ pos: { x: 0, y: F + 6, z: 0 }, name: 'white_wool' }, { pos: { x: 3, y: F, z: 0 }, name: 'white_wool' }], map: true };
    const progress = new BuildProgress(undefined, { args: [], feet: { x: -3, y: F, z: 0 }, label: spec.label, kind: spec.kind, box: { min: { x: 0, y: F, z: 0 }, max: { x: 3, y: F + 6, z: 0 } }, total: 2, fetch: false });
    const left: Cell[] = [];
    for (let y = F; y < F + 6; y++) left.push({ x: 0, y, z: 0 }); // under the art block: hidden
    left.push({ x: 1, y: F, z: 0 }); // beside it: shows
    for (const c of left) progress.scaffold(c, true);
    const w = new FlatWorld();
    const lines: string[] = [];
    const deps = (mode: 'map' | 'off'): JobDeps => ({
      world: w,
      position: () => ({ x: -3, y: F, z: 0 }),
      plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, po)),
      runner: () => {
        throw new Error('not run');
      },
      options: { scaffold: true, maxColumn: 6 },
      progress,
      keepMode: () => mode,
      log: { info: (m: string) => void lines.push(m), warn: () => {}, error: () => {}, debug: () => {} },
    });
    const off = new BuildJob(spec, { x: -3, y: F, z: 0 }, deps('off'), { leftovers: left });
    expect(off.sections.filter((s) => s.cleanup).reduce((a, s) => a + s.cells, 0)).toBe(7);
    const on = new BuildJob(spec, { x: -3, y: F, z: 0 }, deps('map'), { leftovers: left });
    expect(on.sections.filter((s) => s.cleanup).reduce((a, s) => a + s.cells, 0)).toBe(1);
    expect(on.keptBefore).toBe(6);
    expect(progress.scaffoldCells()).toEqual([{ x: 1, y: F, z: 0 }]);
    expect(lines).toContain('build: 6 scaffold blocks left by the run before hidden under the build: left');
  });

  it('a trip line names a move by the server', () => {
    expect(tripHow(false, 203, 1, undefined)).toBe('moved by the server (a teleport or a respawn: 203 blocks in 1 s)');
    expect(tripHow(false, 120, 30, 'no elytra')).toBe('walked (not flying: no elytra)');
    expect(tripHow(true, 203, 5, undefined)).toBe('flew');
  });
});

describe('Track B22: a stand past the loaded world is given up after one try', () => {
  it('a walk that touched unloaded world: its stands are not walked to again', async () => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ stone: 8 }), { x: 0.5, y: F, z: 0.5 });
    const spec: BuildSpec = { kind: 'file', label: 'edge', places: [{ pos: { x: 8, y: F, z: 0 }, name: 'stone' }] };
    const plan = planBuild(w, spec, { start: { x: 0, y: F, z: 0 }, maxColumn: 6 });
    const lines: string[] = [];
    let gotos = 0;
    const r = new BuildRunner(plan, {
      ...bot.deps(),
      goto: () => {
        gotos++;
        return Promise.resolve({ ok: false, reason: 'unreachable: no progress possible (no node closer to the goal than the start; 812 expanded, touched unloaded world)' });
      },
      log: { info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m), error: () => {}, debug: () => {} },
    });
    await r.run();
    expect(gotos).toBe(1);
    expect(lines.some((l) => l.endsWith('touched unloaded world: not tried again'))).toBe(true);
    expect(r.stats.placed).toBe(0);
  });
});

describe('Track B22: the resume reply counts the leftovers the build hides', () => {
  it('hiddenLeftovers: under a map art block, by the setting', () => {
    const spec: BuildSpec = { kind: 'file', label: 'art', places: [{ pos: { x: 0, y: F + 6, z: 0 }, name: 'white_wool' }], map: true };
    const cells = [
      { x: 0, y: F, z: 0 },
      { x: 0, y: F + 1, z: 0 },
      { x: 1, y: F, z: 0 },
    ];
    expect(hiddenLeftovers(spec, cells, 'map')).toBe(2);
    expect(hiddenLeftovers(spec, cells, 'off')).toBe(0);
    expect(hiddenLeftovers({ ...spec, map: false }, cells, 'map')).toBe(0);
  });
});
