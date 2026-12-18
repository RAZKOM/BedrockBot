// Track RF32 (docs/build.md "Deep pits and slab floors"): Realm check 32 saw a 30-deep `!build clear` dig its own kept
// stair, 2 runs of 2: a pickup walk to a drop at the box's edge planned `no way without digging up to 12 natural blocks;
// planning with it` and dug the step over the drop, and the climb ended at the gap with the bot 18 down. Now the steps
// still standing are held from every other walk and dig while the clear runs (BuildController.keptCells, the
// navigator's noBreak), the builder's pickups never dig, a drop no plain walk reaches is counted, and a step found gone
// on the way up is filled with a carried block and climbed on.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BuildController, type BuildHost } from '../../../src/chat/commands-build.ts';
import { silentLogger } from '../../../src/log.ts';
import { planBuild } from '../../../src/skills/build/plan.ts';
import { BuildRunner } from '../../../src/skills/build/runner.ts';
import { keptStair, walkReach } from '../../../src/skills/build/sim.ts';
import { key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { cellKey } from '../../../src/skills/nav/grid.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { shapeOf } from './build-b35-measure.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

const DEEP_BOX = { min: { x: -30, y: FLOOR_Y - 60, z: -30 }, max: { x: 40, y: FLOOR_Y + 20, z: 40 } };
const OPTS = { scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf } as const;
const START: Cell = { x: -2, y: FLOOR_Y + 1, z: 1 };

function shaft(sx: number, sz: number, deep: number): BuildSpec {
  return { kind: 'clear', label: 'shaft', places: [], box: { min: { x: 0, y: FLOOR_Y - deep + 1, z: 0 }, max: { x: sx - 1, y: FLOOR_Y, z: sz - 1 } } };
}

function bench(deep: number) {
  const w = new FlatWorld();
  const spec = shaft(3, 3, deep);
  const plan = planBuild(w, spec, { start: START, ...OPTS });
  const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], DEEP_BOX) === true;
  const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 4 }), { x: START.x + 0.5, y: START.y, z: START.z + 0.5 }, { walks });
  const lines: string[] = [];
  const at = (m: string): void => void lines.push(m);
  const log = { info: at, warn: at, debug: () => {}, error: at };
  const steps = keptStair(w, spec.box!, START)?.steps ?? [];
  const air = (): number => {
    const b = spec.box!;
    let n = 0;
    for (let x = b.min.x; x <= b.max.x; x++) for (let y = b.min.y; y <= b.max.y; y++) for (let z = b.min.z; z <= b.max.z; z++) if (w.name({ x, y, z }) === 'air') n++;
    return n;
  };
  const feet = (): Cell => ({ x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) });
  return { w, spec, plan, bot, lines, log, steps, air, feet, cells: 9 * deep };
}

describe('RF32: the kept stair is held from every other walk while the clear runs', () => {
  it('every step still standing is held (RunnerDeps.stairAt and stairHeldNow) from the start; each let go as it is dug; none at the end', async () => {
    const b = bench(20);
    const held = new Set<string>();
    const calls: string[] = [];
    const r = new BuildRunner(b.plan, {
      ...b.bot.deps(),
      log: b.log,
      stairAt: (c: Cell, on: boolean) => {
        calls.push(`${on ? '+' : '-'}${key(c)}`);
        if (on) held.add(key(c));
        else held.delete(key(c));
      },
    });
    let most = 0;
    let duringStair = -1;
    b.bot.onStep = () => {
      most = Math.max(most, held.size);
      // the first stair dig: every step over the one being dug still held
      if (duringStair < 0 && (r.stats.stairDug ?? 0) === 1) duringStair = r.stairHeldNow().length;
    };
    expect(await r.run()).toEqual({ state: 'done' });
    expect(most).toBe(b.steps.length);
    expect(duringStair).toBe(b.steps.length - 1);
    expect(held.size).toBe(0);
    expect(r.stairHeldNow()).toEqual([]);
    expect(calls.filter((c) => c.startsWith('+'))).toHaveLength(b.steps.length);
    expect(b.air()).toBe(b.cells);
    expect(b.feet().y).toBe(FLOOR_Y + 1);
  }, 60_000);

  it('the controller: a held step is in keptCells (the navigator noBreak and the direct digs rules), let go it is not', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'rf32-kept-'));
    try {
      const h = { world: new FlatWorld(), position: () => ({ x: 0, y: 0, z: 0 }), inventory: new FakeInventory(), throwawayMin: () => 16, scaffold: () => true, processes: new ProcessManager(), runner: () => undefined as never, dispatch: () => undefined, load: () => undefined as never, say: () => undefined, log: silentLogger, progressFile: () => join(tmp, 'none.json') } as unknown as BuildHost;
      const c = new BuildController(h);
      const step = { x: 2, y: -20, z: 0 };
      c.holdStair(step, true);
      c.holdStair({ x: 2, y: -19, z: 1 }, true);
      expect(c.keptCells()?.has(cellKey(2, -20, 0))).toBe(true);
      expect(c.keptCells()?.has(cellKey(2, -19, 1))).toBe(true);
      c.holdStair(step, false);
      expect(c.keptCells()?.has(cellKey(2, -20, 0))).toBe(false);
      expect(c.keptCells()?.has(cellKey(2, -19, 1))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('RF32: a step found gone on the way up is filled and climbed on', () => {
  it('a step dug from under it while the clear ran (RC32: by a pickup walk): filled with a carried block, the bot out on the ground, the shaft dug whole', async () => {
    const b = bench(20);
    const r = new BuildRunner(b.plan, { ...b.bot.deps(), log: b.log });
    const gone = b.steps[6]!;
    let done = false;
    b.bot.onStep = () => {
      // once the climb has begun (the lowest step dug), something digs a step 6 over it
      if (!done && (r.stats.stairDug ?? 0) >= 1) {
        done = true;
        b.w.set(gone, 'air');
      }
    };
    expect(await r.run()).toEqual({ state: 'done' });
    expect(done).toBe(true);
    expect(r.stats.stairFilled).toBe(1);
    expect(r.stats.skipped).toEqual([]);
    expect(b.air()).toBe(b.cells);
    expect(b.feet().y).toBe(FLOOR_Y + 1);
    expect(b.lines.some((l) => l.includes(`the stair's step at ${gone.x} ${gone.y} ${gone.z} was gone: filled with dirt to climb on`))).toBe(true);
  }, 60_000);
});

describe('RF32: the builder counts the drops no plain walk reaches', () => {
  it('a pickup that gives drops up (collect `skipped`): counted in stats.dropsLeft and said once a call', async () => {
    const b = bench(8);
    const r = new BuildRunner(b.plan, {
      ...b.bot.deps(),
      log: b.log,
      collect: () => Promise.resolve({ ok: true, skipped: 2 }),
    });
    await r.run();
    expect(r.stats.dropsLeft ?? 0).toBeGreaterThan(0);
    expect(b.lines.some((l) => l.startsWith('build: 2 drops left lying: no walk that digs nothing reaches them'))).toBe(true);
  }, 60_000);
});
