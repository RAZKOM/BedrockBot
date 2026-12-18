// Track B43 (docs/build.md "Deep pits and slab floors", decision 0171 addendum 7): a shaft 1 wide is climbed out of (a
// pillar of throwaway blocks up it, or ladders up its wall, carried or crafted from sticks), the pit's floor is picked
// up before a kept stair's climb and the stair's blocks that fall to it are counted, and a clear in several sections
// keeps one stair for the whole box.
import { describe, expect, it } from 'vitest';
import { BuildJob, type JobDeps } from '../../../src/skills/build/job.ts';
import { planBuild, type PlanOptions } from '../../../src/skills/build/plan.ts';
import { BuildRunner, type RunnerDeps } from '../../../src/skills/build/runner.ts';
import * as sim from '../../../src/skills/build/sim.ts';
import { keptStair, pitColumn, walkReach } from '../../../src/skills/build/sim.ts';
import type { WalkDeps } from '../../../src/skills/build/walkway.ts';
import { key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { shapeOf } from './build-b35-measure.ts';
import { pitIn } from './build-b41-measure.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

// (by the module, so the file runs on the code before the change: the cases fail, not the import)
const { shaftOut } = sim;
const DEEP_BOX = { min: { x: -30, y: FLOOR_Y - 60, z: -30 }, max: { x: 40, y: FLOOR_Y + 20, z: 40 } };
const OPTS = { scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf } as const;
const GROUND = FLOOR_Y + 1;
const quiet = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

/** A body that climbs a ladder in its feet cell while the jump is held (0.2 a tick) and steps onto `rim` off the top one. */
function ladderBody(bot: FakeBot, rim: Cell): WalkDeps {
  let keys: { jump?: boolean; forward?: number; sneak?: boolean } = {};
  const cell = (): Cell => ({ x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) });
  return {
    position: () => bot.feet,
    onGround: () => bot.ground,
    move: (c) => void (keys = { ...keys, ...c }),
    waitTicks: (n) => {
      for (let i = 0; i < n; i++) {
        const c = cell();
        const on = bot.world.name(c) === 'ladder';
        if (keys.jump && on) {
          bot.feet = { ...bot.feet, y: bot.feet.y + 0.2 };
          bot.ground = false;
        } else if (keys.jump && keys.forward && bot.world.name({ ...c, y: c.y - 1 }) === 'ladder' && c.y >= rim.y - 1) {
          bot.feet = { x: rim.x + 0.5, y: rim.y, z: rim.z + 0.5 };
          bot.ground = true;
        }
      }
      return Promise.resolve();
    },
  };
}

interface ShaftRun {
  state: string;
  placed: number;
  feet: Cell;
  stats: BuildRunner['stats'];
  log: string[];
  bot: FakeBot;
}

/** The builder on the floor of a shaft 1 x 1, `deep` deep at x 0 z 0, a wall of 4 on the ground 14 off to build. */
async function shaftRun(deep: number, items: Record<string, number>, more: (bot: FakeBot) => Partial<RunnerDeps> = () => ({})): Promise<ShaftRun> {
  const w = new FlatWorld();
  pitIn(w, 1, 1, deep);
  const spec: BuildSpec = { kind: 'file', label: 'wall', places: [0, 1, 2, 3].map((x) => ({ pos: { x, y: GROUND, z: 14 }, name: 'stone_bricks' })) };
  const plan = planBuild(w, spec, { start: { x: 1, y: GROUND, z: 17 }, ...OPTS });
  const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], DEEP_BOX) === true;
  const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 4, ...items }), { x: 0.5, y: FLOOR_Y - deep + 1, z: 0.5 }, { walks });
  const log: string[] = [];
  const at = (m: string): void => void log.push(m);
  const r = new BuildRunner(plan, { ...bot.deps(), ...more(bot), log: { info: at, warn: at, debug: () => {}, error: at } });
  const end = await r.run();
  return { state: end.state, placed: r.stats.placed, feet: { x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) }, stats: r.stats, log, bot };
}

describe('Track B43: a shaft 1 wide is climbed out of', () => {
  it('shaftOut: a shaft 1 x 1, 30 deep: the rim on the ground, 29 blocks for a pillar, 30 ladders up a wall; pitColumn has none', () => {
    const w = new FlatWorld();
    pitIn(w, 1, 1, 30);
    const f = { x: 0, y: FLOOR_Y - 29, z: 0 };
    expect(pitColumn(w, f)).toBeUndefined();
    const sh = shaftOut(w, f)!;
    expect(sh.rim.y).toBe(GROUND);
    expect(Math.abs(sh.rim.x) + Math.abs(sh.rim.z)).toBe(1);
    expect(sh.levels).toBe(29);
    expect(sh.open).toBe(true);
    expect(sh.ladder?.cells.length).toBe(30);
    expect(sh.ladder?.cells[0]).toEqual(f);
    // the rim on the ladders' wall
    expect(sh.rim).toEqual({ x: sh.ladder!.side.x, y: GROUND, z: sh.ladder!.side.z });
  });

  it('shaftOut: none in a pit 2 wide, none when the shaft is shut under its rim, none for goals no higher than it', () => {
    const w = new FlatWorld();
    pitIn(w, 2, 1, 20);
    expect(shaftOut(w, { x: 0, y: FLOOR_Y - 19, z: 0 })).toBeUndefined();
    const s = new FlatWorld();
    pitIn(s, 1, 1, 20);
    s.set({ x: 0, y: FLOOR_Y - 5, z: 0 }, 'stone');
    expect(shaftOut(s, { x: 0, y: FLOOR_Y - 19, z: 0 })).toBeUndefined();
    const g = new FlatWorld();
    pitIn(g, 1, 1, 20);
    expect(shaftOut(g, { x: 0, y: FLOOR_Y - 19, z: 0 }, [{ x: 5, y: FLOOR_Y - 19, z: 5 }])).toBeUndefined();
  });

  it('the builder on the floor of a shaft 1 x 1, 30 deep, 64 dirt: out on a pillar of 29, the wall built, the blocks left in the shaft said', async () => {
    const m = await shaftRun(30, { dirt: 64 });
    // (976870cf: 0 of 4 placed, `walk: unreachable`: no column of two cells fits a shaft 1 wide)
    expect(m.state).toBe('done');
    expect(m.placed).toBe(4);
    expect(m.feet.y).toBe(GROUND);
    expect(m.stats.shaftPillars).toBe(1);
    expect(m.stats.shaftLeft).toBe(29);
    expect(m.bot.inv.count('dirt')).toBe(64 - 29);
    for (let y = FLOOR_Y - 29; y < FLOOR_Y; y++) expect(m.bot.world.name({ x: 0, y, z: 0 })).toBe('dirt');
    expect(m.log.join('\n')).toMatch(/in a shaft 1 wide at 0 -90 0 .*pillaring up 29 throwaway blocks to the rim/);
  }, 60_000);

  it('no throwaway blocks, 30 ladders carried: out on ladders up the wall, the wall built', async () => {
    const m = await shaftRun(30, { ladder: 30 }, (bot) => ({ walkMove: ladderBody(bot, shaftOut(bot.world, { x: 0, y: FLOOR_Y - 29, z: 0 })!.rim) }));
    expect(m.state).toBe('done');
    expect(m.placed).toBe(4);
    expect(m.feet.y).toBe(GROUND);
    expect(m.stats.shaftLadders).toBe(1);
    expect(m.stats.shaftLeft).toBe(30);
    expect(m.bot.inv.count('ladder')).toBe(0);
    for (let y = FLOOR_Y - 29; y <= FLOOR_Y; y++) expect(m.bot.world.name({ x: 0, y, z: 0 })).toBe('ladder');
  }, 60_000);

  it('no blocks and no ladders but 70 sticks: the ladders crafted, then climbed', async () => {
    const asked: number[] = [];
    const m = await shaftRun(30, { stick: 70 }, (bot) => ({
      walkMove: ladderBody(bot, shaftOut(bot.world, { x: 0, y: FLOOR_Y - 29, z: 0 })!.rim),
      craft: (item: string, n: number) => {
        asked.push(n);
        const k = Math.min(Math.ceil(n / 3), Math.floor(bot.inv.count('stick') / 7));
        bot.inv.add('stick', -7 * k);
        bot.inv.add(item, 3 * k);
        return Promise.resolve(3 * k);
      },
    }));
    expect(asked).toEqual([30]);
    expect(m.state).toBe('done');
    expect(m.placed).toBe(4);
    expect(m.stats.shaftLadders).toBe(1);
  }, 60_000);

  it('neither enough blocks nor ladders: not started, and the log says why', async () => {
    const m = await shaftRun(30, { dirt: 10 });
    expect(m.placed).toBe(0);
    expect(m.stats.shaftPillars ?? 0).toBe(0);
    expect(m.log.join('\n')).toMatch(/in a shaft 1 wide at 0 -90 0 .*the 29 throwaway blocks a pillar up it needs are more than the 10 carried, and the 30 ladders up its wall are more than the 0 carried/);
  }, 60_000);
});

function shaft(sx: number, sz: number, deep: number): BuildSpec {
  return { kind: 'clear', label: 'shaft', places: [], box: { min: { x: 0, y: FLOOR_Y - deep + 1, z: 0 }, max: { x: sx - 1, y: FLOOR_Y, z: sz - 1 } } };
}

describe('Track B43: the pit floor before the climb, the stair blocks counted', () => {
  it('a shaft 3 x 3, 40 deep: the floor picked up before the climb (every drop of the main dig), the 40 stair blocks counted lost', async () => {
    const w = new FlatWorld();
    const spec = shaft(3, 3, 40);
    const start = { x: -2, y: GROUND, z: 1 };
    const plan = planBuild(w, spec, { start, ...OPTS });
    const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], DEEP_BOX) === true;
    // (drops lie until a pickup reaches them: the fake's collect takes them all from 8 out)
    const bot = new FakeBot(w, new FakeInventory({}), { x: start.x + 0.5, y: start.y, z: start.z + 0.5 }, { walks, lateDrops: true });
    const lines: string[] = [];
    const r = new BuildRunner(plan, { ...bot.deps(), log: { ...quiet, info: (m: string) => void lines.push(m) } });
    expect(await r.run()).toEqual({ state: 'done' });
    const carried = bot.inv.count('dirt') + bot.inv.count('grass_block');
    // (976870cf: the floor never picked up before the climb, no count of the stair's blocks)
    expect(r.stats.floorPicks).toBe(1);
    expect(carried).toBe(360 - 40);
    expect(r.stats.stairLost).toBe(40);
    expect(lines.join('\n')).toMatch(/the stair's 40 blocks fell to the pit's floor/);
  }, 60_000);
});

describe('Track B43: a clear in several sections keeps one stair', () => {
  function clearJob(deep: number, max: number) {
    const w = new FlatWorld();
    const spec = shaft(3, 3, deep);
    const start = { x: -2, y: GROUND, z: 1 };
    const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], DEEP_BOX) === true;
    const bot = new FakeBot(w, new FakeInventory({}), { x: start.x + 0.5, y: start.y, z: start.z + 0.5 }, { walks });
    const held = new Set<string>();
    let most = 0;
    const lines: string[] = [];
    const deps: JobDeps = {
      world: w,
      position: () => ({ x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) }),
      plan: (sp: BuildSpec, po: PlanOptions) => Promise.resolve(planBuild(w, sp, { ...po, safeEdge: 3, shapeOf })),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      stairAt: (c, on) => {
        if (on) held.add(key(c));
        else held.delete(key(c));
        most = Math.max(most, held.size);
      },
      log: { ...quiet, info: (m: string) => void lines.push(m), warn: (m: string) => void lines.push(m) },
    };
    return { w, spec, bot, held, most: () => most, lines, job: new BuildJob(spec, start, deps, { max }) };
  }

  it('a shaft 3 x 3, 40 deep in 4 sections of 10 layers: every cell dug, the stair dug last, the bot on the ground beside it', async () => {
    const t = clearJob(40, 90);
    expect(t.job.sections.length).toBe(4);
    let end = await t.job.run();
    for (let i = 0; i < 8 && end.state === 'paused'; i++) end = await t.job.run();
    expect(end).toEqual({ state: 'done' });
    const b = t.spec.box!;
    let notAir = 0;
    for (let x = b.min.x; x <= b.max.x; x++) for (let y = b.min.y; y <= b.max.y; y++) for (let z = b.min.z; z <= b.max.z; z++) if (t.w.name({ x, y, z }) !== 'air') notAir++;
    expect(notAir).toBe(0);
    // (976870cf: no stair in a clear of several sections: the bot ends on the shaft's floor, 40 down)
    expect(Math.floor(t.bot.feet.y + 1e-3)).toBe(GROUND);
    expect(t.job.stats.stairDug).toBe(40);
    // every step held from the first section on (RF32: no other walk digs one), none at the end
    expect(t.most()).toBe(40);
    expect(t.held.size).toBe(0);
    expect(keptStair(t.w, b, { x: -2, y: GROUND, z: 1 })).toBeUndefined(); // (the box is all air now)
  }, 120_000);
});
