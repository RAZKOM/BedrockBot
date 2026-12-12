// Track B39 (docs/build.md "Nothing left out of reach", decision 0171 addendum): the survival builder
// leaves nothing out of reach that a way it can make gets to. A storey of the build that no stair, ladder or door joins
// gets a way up of its own (a hatch dug in its floor and a ladder up the wall under it, taken down when the plan ends);
// a dig-out digs its out-of-reach cells after the cells under them opened stands; with buildRise a column goes over
// buildColumnMax when its top reaches enough more cells to pay for it; and the build's own door, left open by a walk
// through it, is the build's at a resume. Planned on a world with the game's own block shapes (build-b35-measure.ts).
import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BuildJob } from '../../../src/skills/build/job.ts';
import { COLUMN_OVER_COST, planBuild, type Step } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { ownBlock, placementOf, type Placement } from '../../../src/skills/build/states.ts';
import { key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { castleAnswer } from '../../e2e/instant-castle.ts';
import { b35Line, fileSpec, GROUND, loadFixture, measureB35, setSite, shapeOf, ShapeWorld } from './build-b35-measure.ts';
import { cellar, columnStats, digLine, levelPreset, measureDig, presetSpec } from './build-b39-measure.ts';
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import { parseSpec } from '../../../src/skills/build/spec.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

const RUN = process.env.B39_MEASURE === '1';
const ONLY = process.env.B39_ONLY ? new RegExp(process.env.B39_ONLY) : undefined;
const want = (n: string): boolean => !ONLY || ONLY.test(n);
const F = GROUND + 1;
const print = (line: string): void => {
  console.log(`[B39] ${line}`);
  if (process.env.B39_PRINT) appendFileSync(process.env.B39_PRINT, `${line}\n`);
};
const startOr = (c: Cell): Cell => {
  const e = process.env.B39_START?.split(',').map(Number);
  return e?.length === 3 ? { x: e[0]!, y: F + e[1]!, z: e[2]! } : c;
};
const extra = (): Record<string, unknown> => ({ ...(process.env.B39_COLMAX ? { maxColumn: Number(process.env.B39_COLMAX) } : {}), ...(process.env.B39_RISE ? { rise: Number(process.env.B39_RISE) } : {}), ...(process.env.B39_WALK ? { walkways: { water: true } } : {}) });

/**
 * Two storeys of stone bricks `side` x `side` on the ground: a floor, walls 4 high, a floor, walls 4 high, a roof; a
 * doorway 1 x 2 into the ground storey (south), no stair, ladder or door between the storeys.
 */
function twoStoreys(side: number): BuildSpec {
  const places = [];
  for (let y = 0; y <= 10; y++)
    for (let x = 0; x < side; x++)
      for (let z = 0; z < side; z++) {
        const floor = y === 0 || y === 5 || y === 10;
        if (!floor && x !== 0 && x !== side - 1 && z !== 0 && z !== side - 1) continue;
        if (z === side - 1 && x === Math.floor(side / 2) && (y === 1 || y === 2)) continue;
        places.push({ pos: { x, y: F + y, z }, name: 'stone_bricks' });
      }
  return { kind: 'file', label: `two storeys ${side}x${side}`, places };
}

describe('Track B39: a storey no walk reaches gets a way up of its own', () => {
  it('two storeys with no stair or ladder: every cell placed, the way up taken down, nothing left', () => {
    const w = new ShapeWorld();
    const spec = twoStoreys(11);
    const m = measureB35(w, spec, { x: 5, y: F, z: 14 });
    print(b35Line('two storeys 11x11', m));
    expect(m.skipped).toBe(0);
    expect(m.placed).toBe(spec.places.length);
    expect(m.ways).toBeGreaterThanOrEqual(1);
    expect(m.wayLadders).toBeGreaterThan(0);
    // the ladders dug and the hatch placed again: the world holds the build, cell for cell, and no scaffold
    expect(m.scaffoldLeft).toBe(0);
    expect(m.wrongAtEnd).toBe(0);
    for (const c of w.cells.values()) expect(c.name).not.toBe('ladder');
  }, 120_000);

  it('the way\'s steps: the hatch dug from below, ladders bottom up, then the ladders dug top down and the hatch placed again', () => {
    const w = new ShapeWorld();
    const spec = twoStoreys(11);
    const plan = planBuild(w, spec, { start: { x: 5, y: F, z: 14 }, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    type Cellular = Extract<Step, { op: 'dig' | 'place' }>;
    const way = plan.steps.filter((s): s is Cellular => (s.op === 'dig' && s.way === true) || (s.op === 'place' && (s.temp === true || s.again === true)));
    const hatch = way.find((s) => s.op === 'dig' && s.name === 'stone_bricks');
    expect(hatch).toBeDefined();
    const ladders = way.filter((s) => s.op === 'place' && s.temp);
    expect(ladders.map((s) => s.pos.y)).toEqual([...ladders.map((s) => s.pos.y)].sort((a, b) => a - b));
    expect(ladders.at(-1)!.pos).toEqual(hatch!.pos);
    const dug = way.filter((s) => s.op === 'dig' && s.name === 'ladder');
    expect(dug.map((s) => s.pos.y)).toEqual([...ladders.map((s) => s.pos.y)].reverse());
    const again = way.at(-1)!;
    expect(again).toMatchObject({ op: 'place', again: true, pos: hatch!.pos, name: 'stone_bricks' });
    // (taken down from under the storey: every stand of the digs and the place again is under the hatch)
    expect([...dug, again].filter((s) => !s.stand || s.stand.y >= hatch!.pos.y).map((s) => `${s.op} ${s.name} ${JSON.stringify(s.pos)} from ${JSON.stringify(s.stand)}`)).toEqual([]);
    // the build's cells counted once: the hatch placed again is no work of the plan's
    expect(plan.steps.filter((s) => s.op === 'place' && !s.temp && !s.again).length).toBe(spec.places.length);
  }, 120_000);
});

describe('Track B39: the runner makes the way and takes it down', () => {
  it('two storeys run by the builder: every cell of the build placed and counted once, the ladders gone, the hatch back', async () => {
    const w = new FlatWorld();
    const spec: BuildSpec = { ...twoStoreys(11), places: twoStoreys(11).places.map((b) => ({ ...b, pos: { ...b.pos, y: b.pos.y - F + FLOOR_Y + 1 } })) };
    const start = { x: 5, y: FLOOR_Y + 1, z: 14 };
    const plan = planBuild(w, spec, { start, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    expect(plan.skipped).toEqual([]);
    expect(plan.steps.filter((s) => s.op === 'place' && s.temp).length).toBeGreaterThan(0);
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 1000, ladder: 16, dirt: 512 }), { x: start.x + 0.5, y: start.y, z: start.z + 0.5 });
    const done: string[] = [];
    const r = new BuildRunner(plan, { ...bot.deps(), cellDone: (c) => done.push(key(c)) });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.skipped).toEqual([]);
    expect(r.stats.placed).toBe(spec.places.length);
    for (const b of spec.places) expect(w.name(b.pos)).toBe('stone_bricks');
    expect([...w.cells.values()].filter((b) => b.name === 'ladder')).toEqual([]);
    expect(bot.inv.count('ladder')).toBe(16);
    // (every cell of the build marked done; the ladders' cells never)
    const cells = new Set(spec.places.map((b) => key(b.pos)));
    expect(done.filter((k) => !cells.has(k))).toEqual([]);
    expect(new Set(done).size).toBe(cells.size);
  }, 120_000);
});

describe('Track B39: a dug cellar is dug from its own floor', () => {
  it('the underground_house dug into a hill: every cell dug in one plan, none skipped out of reach', () => {
    const c = cellar();
    const m = measureDig(c.w, c.digs, c.start, 'hill_cellar');
    print(digLine('hill_cellar [dig out]', m));
    expect(m.firstSkipped).toBe(0);
    expect(m.firstDug).toBe(m.cells);
    expect(m.left).toBe(0);
  }, 120_000);
});

/** A ring of stone bricks `side` x `side`, `h` high, with no way in: its walls are placed from columns outside. */
function ring(side: number, h: number): BuildSpec {
  const places = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) if (x === 0 || x === side - 1 || z === 0 || z === side - 1) places.push({ pos: { x, y: F + y, z }, name: 'stone_bricks' });
  return { kind: 'file', label: `ring ${side}x${side}x${h}`, places };
}

describe('Track B39: with buildRise a column over the limit pays for itself', () => {
  // (the base source with buildRise 64 on a ring 6 x 6 x 18: 12 columns of 115 blocks, as the Realm's 13 of 126)
  it('a ring 6 x 6 x 18 with no way in, buildRise 64: a few columns over the limit, fewer blocks', () => {
    const m = measureB35(new ShapeWorld(), ring(6, 18), { x: -3, y: F, z: -3 }, { rise: 64 });
    print(b35Line('ring 6x6x18 rise 64', m));
    expect(m.skipped).toBe(0);
    expect(m.scaffoldLeft).toBe(0);
    expect(m.columns).toBeLessThanOrEqual(10);
    expect(m.columnBlocks).toBeLessThanOrEqual(95);
    expect(COLUMN_OVER_COST).toBeGreaterThan(1);
  }, 120_000);

  it('without buildRise no column goes over buildColumnMax but as a last try (a low ring: as before)', () => {
    const m = measureB35(new ShapeWorld(), ring(10, 12), { x: -3, y: F, z: -3 });
    expect(m).toMatchObject({ skipped: 0, columns: 12, columnBlocks: 70, highest: 6 });
    const r = measureB35(new ShapeWorld(), ring(10, 12), { x: -3, y: F, z: -3 }, { rise: 64 });
    print(b35Line('ring 10x10x12 rise 64', r));
    expect(r.skipped).toBe(0);
    expect(r.columnBlocks).toBeLessThanOrEqual(70);
  }, 120_000);
});

describe('Track B39: the build\'s own door left open is its own', () => {
  const s = presetSpec('storage_room', { x: 0, y: FLOOR_Y + 1, z: 0 });
  const doors = s.places.filter((b) => b.name.endsWith('door'));
  const opened = (b: (typeof s.places)[number]) => (b.name.endsWith('door') ? { ...b.states, open_bit: true } : b.states);
  const built = (open: boolean): FlatWorld => {
    const w = new FlatWorld();
    for (const b of s.places) w.set(b.pos, b.name, open ? opened(b) : b.states);
    return w;
  };
  const progressOf = (): BuildProgress => {
    const min = { x: Math.min(...s.places.map((b) => b.pos.x)), y: Math.min(...s.places.map((b) => b.pos.y)), z: Math.min(...s.places.map((b) => b.pos.z)) };
    const max = { x: Math.max(...s.places.map((b) => b.pos.x)), y: Math.max(...s.places.map((b) => b.pos.y)), z: Math.max(...s.places.map((b) => b.pos.z)) };
    const p = new BuildProgress(undefined, { args: [], feet: { x: 0, y: FLOOR_Y + 1, z: 0 }, label: s.label, kind: s.kind, box: { min, max }, total: s.places.length, fetch: false });
    for (const b of s.places) p.mark(b.pos);
    return p;
  };

  it('the storage_room preset has a door (the case of the e2e resume)', () => {
    expect(doors.length).toBeGreaterThan(0);
  });

  it('a resume with the door open: every cell done, none another block', () => {
    const sv = BuildJob.survey(s, built(true), progressOf());
    expect(sv.survey.other).toBe(0);
    expect(sv.survey.examples.filter((e) => e.name.includes('door'))).toEqual([]);
    expect(sv.survey.done).toBe(BuildJob.survey(s, built(false), progressOf()).survey.done);
  });

  it('a plan over the build with its door open places nothing and skips nothing', () => {
    const plan = planBuild(built(true), s, { start: { x: -3, y: FLOOR_Y + 1, z: -3 }, scaffold: true, maxColumn: 6 });
    expect(plan.steps.filter((x) => x.op === 'place')).toEqual([]);
    expect(plan.skipped.filter((x) => doors.some((d) => key(d.pos) === key(x.pos)))).toEqual([]);
  });

  it('the rule: a door, trapdoor or fence gate is its own open or shut; its kind, its facing and its half still count', () => {
    const of = (name: string, states: Record<string, unknown>): Placement => {
      const r = placementOf({ name, states });
      if ('refuse' in r || 'companion' in r) throw new Error(`no placement of ${name}`);
      return r;
    };
    const pl = of('wooden_door', { 'minecraft:cardinal_direction': 'north', upper_block_bit: false, open_bit: false, door_hinge_bit: false });
    expect(ownBlock(pl, { name: 'wooden_door', states: { ...pl.final, open_bit: true } })).toBe(true);
    expect(pl.final).toHaveProperty('open_bit');
    expect(ownBlock(pl, { name: 'wooden_door', states: { ...pl.final, 'minecraft:cardinal_direction': 'south' } })).toBe(false);
    expect(ownBlock(pl, { name: 'spruce_door', states: pl.final })).toBe(false);
    const trap = of('oak_trapdoor', { direction: 1, upside_down_bit: false, open_bit: false });
    expect(ownBlock(trap, { name: 'oak_trapdoor', states: { ...trap.final, open_bit: true } })).toBe(true);
    expect(ownBlock(trap, { name: 'oak_trapdoor', states: { ...trap.final, upside_down_bit: true } })).toBe(false);
  });
});

describe.skipIf(!RUN)('Track B39: the measure (B39_MEASURE=1)', () => {
  const at = { x: 0, y: F, z: 0 };
  it.skipIf(!want('pagoda'))('pagoda', () => {
    const f = loadFixture('pagoda');
    const w = new ShapeWorld();
    setSite(w, f, at);
    print(b35Line('pagoda', measureB35(w, fileSpec(f.text, at, 'pagoda'), { x: -2, y: F, z: 9 }, extra())));
  }, 900_000);
  it.skipIf(!want('large_house'))('large_house', () => {
    const w = new ShapeWorld();
    const spec = levelPreset(w, 'large_house', { x: 0, y: GROUND, z: 0 });
    print(b35Line('large_house', measureB35(w, spec, startOr({ x: -4, y: F, z: -4 }), extra())));
  }, 900_000);
  it.skipIf(!want('watch_tower'))('watch_tower', () => {
    const w = new ShapeWorld();
    const spec = levelPreset(w, 'watch_tower', { x: 0, y: GROUND, z: 0 });
    print(b35Line('watch_tower', measureB35(w, spec, startOr({ x: -4, y: F, z: -4 }), extra())));
  }, 900_000);
  it.skipIf(!want('hill_cellar'))('hill_cellar', () => {
    const c = cellar();
    print(digLine('hill_cellar [dig out]', measureDig(c.w, c.digs, c.start, 'hill_cellar [dig out]')));
  }, 900_000);
  it.skipIf(!want('castle'))('castle', () => {
    const w = new ShapeWorld();
    const a = castleAnswer() as { structure: { layers: string[][]; legend: Record<string, unknown> } };
    const text = JSON.stringify({ name: 'stone_castle', layers: a.structure.layers, legend: a.structure.legend });
    const inBox = (c: Cell, x0: number, x1: number, z0: number, z1: number): boolean => c.x >= x0 && c.x <= x1 && c.z >= z0 && c.z <= z1;
    const part = (c: Cell): string => (inBox(c, 13, 30, 13, 30) ? 'keep' : [[2, 2], [41, 2], [2, 41], [41, 41]].some(([x, z]) => inBox(c, x! - 5, x! + 5, z! - 5, z! + 5)) ? 'towers' : 'walls');
    const cs = columnStats(part);
    print(b35Line('castle', measureB35(w, fileSpec(text, at, 'stone_castle'), { x: 21, y: F, z: 48 }, { ...extra(), onPlan: cs.onPlan })));
    print(`castle columns: ${cs.line()}`);
  }, 3_600_000);
});

// Track DR2: the way up walked in at once, nothing left lying (the RC14 Realm box: these two storeys 11 x 11, 681 blocks)
describe('Track DR2: the way up made from the room it climbs from, its ladders all picked up', () => {
  const inside = (c: Cell, side: number): boolean => c.x > 0 && c.x < side - 1 && c.z > 0 && c.z < side - 1;

  it('the hatch dug and the ladders put up from stands inside the house (from outside they went up through the wall)', () => {
    for (const start of [
      { x: 5, y: F, z: 14 },
      { x: 6, y: F, z: 11 },
      { x: 11, y: F, z: 9 },
    ]) {
      const w = new ShapeWorld();
      const plan = planBuild(w, twoStoreys(11), { start, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
      expect(plan.skipped).toEqual([]);
      const made = plan.steps.filter((s) => (s.op === 'dig' && s.way === true && s.name !== 'ladder') || (s.op === 'place' && s.temp === true));
      expect(made.length).toBeGreaterThan(1);
      const outside = made.filter((s) => 'stand' in s && (!s.stand || !inside(s.stand, 11) || s.stand.y !== F + 1));
      expect(outside.map((s) => `${s.op} ${'pos' in s ? JSON.stringify(s.pos) : ''} from ${'stand' in s ? JSON.stringify(s.stand) : '-'}`), JSON.stringify(start)).toEqual([]);
    }
  }, 120_000);

  it('the top ladder (in the hatch) dug from the rung under it: its drop popped onto the storey floor is picked up there', async () => {
    const w = new FlatWorld();
    const spec: BuildSpec = { ...twoStoreys(11), places: twoStoreys(11).places.map((b) => ({ ...b, pos: { ...b.pos, y: b.pos.y - F + FLOOR_Y + 1 } })) };
    const start = { x: 5, y: FLOOR_Y + 1, z: 14 };
    const plan = planBuild(w, spec, { start, scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf });
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 1000, ladder: 16, dirt: 512 }), { x: start.x + 0.5, y: start.y, z: start.z + 0.5 });
    const base = bot.deps();
    // the fake server's drop: a ladder dug in a hole of a floor pops up onto the floor round it; only a body on the
    // rung under it is near enough to pick it up. (The fake places a ladder without its states: the runner digs it and
    // places it again while it puts the way up; the hole's last dig is the way's.)
    const holeDigs = new Map<string, boolean>();
    const solid = (c: Cell): boolean => (w.blockAt(c)?.boxes.length ?? 0) > 0;
    const sides = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const;
    // the fake body on a ladder: jump climbs 0.2 a tick, sneak holds, no key drops it to the floor under it (a goto ends
    // on no ladder cell: the runner walks to the ladder's foot and climbs)
    let keys: { jump?: boolean; sneak?: boolean } = {};
    const onLadder = (): boolean => w.name({ x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) }) === 'ladder';
    const grounded = (): boolean => Math.abs(bot.feet.y - Math.round(bot.feet.y)) < 1e-6 && solid({ x: Math.floor(bot.feet.x), y: Math.round(bot.feet.y) - 1, z: Math.floor(bot.feet.z) });
    const walkMove = {
      position: () => bot.feet,
      onGround: grounded,
      move: (c: { jump?: boolean; sneak?: boolean }) => {
        keys = c;
      },
      waitTicks: async (n: number) => {
        if (keys.jump) {
          for (let i = 0; i < n && onLadder(); i++) bot.feet = { ...bot.feet, y: bot.feet.y + 0.2 };
        } else if (!keys.sneak) {
          let y = Math.floor(bot.feet.y + 1e-3);
          while (!solid({ x: Math.floor(bot.feet.x), y: y - 1, z: Math.floor(bot.feet.z) })) y--;
          bot.feet = { ...bot.feet, y };
        }
        await base.waitTicks(n);
      },
    };
    const r = new BuildRunner(plan, {
      ...base,
      walkMove,
      dig: async (c, o) => {
        const hole = w.name(c) === 'ladder' && w.name({ ...c, y: c.y + 1 }) === 'air' && sides.filter(([dx, dz]) => solid({ x: c.x + dx, y: c.y, z: c.z + dz })).length >= 3;
        const f = bot.feet;
        const onRung = Math.floor(f.x) === c.x && Math.floor(f.z) === c.z && Math.floor(f.y + 1e-3) === c.y - 1;
        const res = await base.dig(c, o);
        if (res.ok && hole) holeDigs.set(key(c), onRung && o?.offGround === true); // (held on the ladder: at the off-ground speed)
        return res;
      },
    });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.skipped).toEqual([]);
    expect(holeDigs.size).toBe(1);
    const left = [...holeDigs].filter(([, onRung]) => !onRung).map(([k]) => k);
    expect(left, 'ladders left lying on the storey floor').toEqual([]);
    expect(bot.inv.count('ladder')).toBe(16);
    expect([...w.cells.values()].filter((b) => b.name === 'ladder')).toEqual([]);
    for (const b of spec.places) expect(w.name(b.pos)).toBe('stone_bricks');
  }, 120_000);

  it('a column block that landed after its step was cut is dug with the column: the climb again is not refused', async () => {
    const FF = FLOOR_Y + 1;
    const s = parseSpec(['pillar', '0', String(FF), '6', '9', 'stone'], { feet: { x: 0, y: FF, z: 0 } });
    if (!s.ok) throw new Error(s.error);
    const w = new FlatWorld();
    const plan = planBuild(w, s.spec, { start: { x: 0, y: FF, z: 0 }, maxColumn: 8 });
    const bot = new FakeBot(w, new FakeInventory({ stone: 9, cobblestone: 32 }), { x: 0.5, y: FF, z: 0.5 });
    const base = bot.deps();
    let jumps = 0;
    let column: Cell | undefined;
    const r = new BuildRunner(plan, {
      ...base,
      place: async (p, o) => {
        const f = bot.feet;
        const pillar = Math.floor(f.x) === p.x && Math.floor(f.z) === p.z && Math.floor(f.y + 1e-3) === p.y && p.y > FLOOR_Y;
        const res = await base.place(p, o);
        if (res.ok && pillar && ++jumps === 2) {
          // the guard's pre-emption: the 2nd block landed, the step was cut, the body walked off to fight
          column = { x: p.x, y: p.y - 1, z: p.z };
          bot.feet = { x: p.x + 3.5, y: FF, z: p.z + 0.5 };
          return { ok: false, reason: 'interrupted' };
        }
        return res;
      },
    });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(column).toBeDefined();
    expect(r.stats.skipped).toEqual([]);
    // no throwaway block left on the column's cells
    for (let k = 0; k < 9; k++) expect(['air', 'stone']).toContain(w.name({ ...column!, y: column!.y + k }));
    expect(r.stats.scaffoldsPlaced).toBe(r.stats.scaffoldsRemoved);
  }, 120_000);
});
