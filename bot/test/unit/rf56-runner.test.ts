// Track RF56, the build runner's part: (2) a section never ends shut in a pit it dug (outOfOwnPit: at the section's end,
// at a stop, before a fetch round the bot climbs out of its own pit, by a column of scaffold against its wall when the
// blocks are carried; with no way out the run says where it stands, stats.shutIn); (6) a scaffold place that lands after
// a stop (a pillar's jump, a scaffold step, a pit's column) is booked as out, so the stop's cleaner takes it down.
// Run on BuildRunner over FakeBot, the walks by the reach proof (sim.ts walkReach) as Tracks B40 to B43's pit cases.
import { describe, expect, it } from 'vitest';
import { placeStructure } from '../../src/skills/build/formats/index.ts';
import { readLayers } from '../../src/skills/build/formats/layers.ts';
import { planBuild, type Plan } from '../../src/skills/build/plan.ts';
import { BuildRunner, type RunnerDeps } from '../../src/skills/build/runner.ts';
import { parseKey, walkReach } from '../../src/skills/build/sim.ts';
import { key, type BuildSpec, type Cell } from '../../src/skills/build/types.ts';
import { shapeOf } from './skills/build-b35-measure.ts';
import { PIT_BOX, pitIn } from './skills/build-b41-measure.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './skills/build-fakes.ts';

const OPTS = { scaffold: true, safeEdge: 3, maxColumn: 6, shapeOf } as const;
/** The feet on the grass. */
const GROUND = FLOOR_Y + 1;
/** The clear: 3 x 3, 4 deep under the grass (less than STAIR_KEEP: no stair kept, the last digs from its floor). */
const DEEP = 4;
const BOX = { min: { x: 0, y: FLOOR_Y - DEEP + 1, z: 0 }, max: { x: 2, y: FLOOR_Y, z: 2 } };
const START: Cell = { x: -3, y: GROUND, z: 1 };
const inBox = (c: Cell): boolean => c.x >= BOX.min.x && c.x <= BOX.max.x && c.y >= BOX.min.y && c.y <= BOX.max.y && c.z >= BOX.min.z && c.z <= BOX.max.z;
const feetOf = (bot: FakeBot): Cell => ({ x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) });
/** The feet on the pit's lowest layer still standing or on its floor: 3 or more under the rim, inside the box. */
const low = (f: Cell): boolean => f.y <= BOX.min.y + 1 && inBox({ ...f, y: BOX.max.y });
const quiet = { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} };

/** The world's cells under the grass outside the clear's box that are air now (dug by something other than the plan). */
function dugOutside(w: FlatWorld): string[] {
  const out: string[] = [];
  for (const [k, b] of w.cells) {
    const c = parseKey(k);
    if (c.y <= FLOOR_Y && !inBox(c) && b.boxes.length === 0) out.push(k);
  }
  return out;
}

/** A tub of bedrock round the clear's box (two thick at its sides and under it): its walls may not be dug. */
function bedrockTub(): FlatWorld {
  const w = new FlatWorld();
  for (let x = BOX.min.x - 2; x <= BOX.max.x + 2; x++)
    for (let z = BOX.min.z - 2; z <= BOX.max.z + 2; z++)
      for (let y = BOX.min.y - 2; y <= FLOOR_Y; y++) if (!inBox({ x, y, z })) w.set({ x, y, z }, 'bedrock');
  return w;
}

/**
 * The clear of BOX planned from START and run on FakeBot with `items` carried; the keeper's throwaway kinds are
 * cobblestone only (the grass and dirt the clear digs are no scaffold). `more`: deps over the fake's (the runner by `r()`).
 */
function pitClear(w: FlatWorld, items: Record<string, number>, more: (bot: FakeBot, r: () => BuildRunner) => Partial<RunnerDeps> = () => ({})) {
  const spec: BuildSpec = { kind: 'clear', label: 'pit', places: [], box: BOX };
  const plan = planBuild(w, spec, { start: START, ...OPTS });
  const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], PIT_BOX) === true;
  const bot = new FakeBot(w, new FakeInventory(items), { x: START.x + 0.5, y: START.y, z: START.z + 0.5 }, { walks });
  const log: string[] = [];
  const at = (m: string): void => void log.push(m);
  const runner: BuildRunner = new BuildRunner(plan, {
    ...bot.deps(),
    reserve: () => ({ throwawayMin: bot.throwawayMin, throwaway: ['cobblestone'] }),
    log: { info: at, warn: (m: string) => at(`WARN ${m}`), debug: () => {}, error: at },
    ...more(bot, () => runner),
  });
  return { plan, r: runner, bot, log };
}


describe("Track RF56 (2): a section never ends shut in a pit it dug", () => {
  it("a clear 3 x 3, 4 deep, ending on its own floor: out on a column of cobblestone against its wall at the section's end, the column dug again, nothing of the ground round it dug (before: done on the pit's floor)", async () => {
    const w = new FlatWorld();
    const t = pitClear(w, { cobblestone: 16, stone_pickaxe: 1 });
    expect(t.plan.stair ?? 0).toBe(0);
    const end = await t.r.run();
    expect(end).toEqual({ state: 'done' });
    // the scene: the plan left the bot on its pit's floor (c6be5391 ended there: no step after the last dig moves it)
    expect(t.log.join('\n')).toMatch(new RegExp(`build: the section's end: in a pit I dug at -?\\d+ ${BOX.min.y} -?\\d+ \\(\\d+ cells? a walk gets round\\): climbing out`));
    // out on the rim, not in the pit
    const f = feetOf(t.bot);
    expect(f.y).toBeGreaterThanOrEqual(GROUND);
    expect(inBox({ ...f, y: BOX.max.y })).toBe(false);
    expect(t.r.stats.shutIn).toBeUndefined();
    expect(t.r.stats.pitColumns).toBe(1);
    // every cell of the box dug, the column's blocks dug again (none left in the pit), nothing outside the box dug
    for (let x = BOX.min.x; x <= BOX.max.x; x++) for (let y = BOX.min.y; y <= BOX.max.y; y++) for (let z = BOX.min.z; z <= BOX.max.z; z++) expect(w.name({ x, y, z })).toBe('air');
    expect(t.r.scaffoldsOut()).toBe(0);
    expect(t.r.stats.scaffoldsPlaced).toBeGreaterThan(0);
    expect(t.r.stats.scaffoldsRemoved).toBe(t.r.stats.scaffoldsPlaced);
    expect([...w.cells.values()].filter((b) => b.name === 'cobblestone')).toEqual([]);
    expect(t.bot.inv.count('cobblestone')).toBe(16);
    expect(dugOutside(w)).toEqual([]);
  }, 60_000);

  it('the same clear in a tub of bedrock with no scaffold block carried: no way out, and the run says where it stands (stats.shutIn)', async () => {
    const w = bedrockTub();
    const t = pitClear(w, { stone_pickaxe: 1 });
    const end = await t.r.run();
    expect(end).toEqual({ state: 'done' });
    const s = t.r.stats.shutIn;
    expect(s).toBeDefined();
    expect(s!.why).toBe("the section's end");
    expect(s!.at.y).toBe(BOX.min.y);
    expect(inBox(s!.at)).toBe(true);
    expect(feetOf(t.bot)).toEqual(s!.at);
    expect(t.log.join('\n')).toMatch(/the \d+ scaffold blocks? up its wall (is|are) more than the 0 carried/);
    // (the bedrock untouched)
    expect([...w.cells.entries()].filter(([k, b]) => !inBox(parseKey(k)) && parseKey(k).y <= FLOOR_Y && b.name !== 'bedrock')).toEqual([]);
  }, 60_000);

  it('a food round asked on the pit floor: the run ends `restock` only once the bot stands on the rim (before: on the floor, its walk home unreachable)', async () => {
    const w = new FlatWorld();
    let asked = 0;
    const t = pitClear(w, { cobblestone: 16, stone_pickaxe: 1 }, (bot) => ({
      food: () => {
        if (asked > 0 || !low(feetOf(bot))) return undefined;
        asked++;
        return { kind: 'round', why: 'food 5 of 20' };
      },
    }));
    const end = await t.r.run();
    expect(asked).toBe(1);
    expect(end).toEqual({ state: 'restock', items: [], food: true });
    expect(t.log.join('\n')).toMatch(new RegExp(`build: a fetch round: in a pit I dug at -?\\d+ (${BOX.min.y}|${BOX.min.y + 1}) -?\\d+ .*: climbing out`));
    expect(feetOf(t.bot).y).toBeGreaterThanOrEqual(GROUND);
    expect(t.r.stats.shutIn).toBeUndefined();
    expect(t.r.scaffoldsOut()).toBe(0);
    expect(dugOutside(w)).toEqual([]);
    // the run goes on afterwards at the same step and ends out of the pit again
    const again = await t.r.run();
    expect(again).toEqual({ state: 'done' });
    expect(feetOf(t.bot).y).toBeGreaterThanOrEqual(GROUND);
  }, 60_000);

  it('a stop on the pit floor (food gone): the stop climbs out before it ends `stopped`', async () => {
    const w = new FlatWorld();
    let asked = 0;
    const t = pitClear(w, { cobblestone: 16, stone_pickaxe: 1 }, (bot) => ({
      food: () => {
        if (asked > 0 || !low(feetOf(bot))) return undefined;
        asked++;
        return { kind: 'stop', why: 'no food left' };
      },
    }));
    const end = await t.r.run();
    expect(end).toEqual({ state: 'stopped', reason: 'no food left' });
    expect(t.log.join('\n')).toMatch(new RegExp(`build: the stop: in a pit I dug at -?\\d+ (${BOX.min.y}|${BOX.min.y + 1}) -?\\d+ .*: climbing out`));
    expect(feetOf(t.bot).y).toBeGreaterThanOrEqual(GROUND);
    expect(t.r.scaffoldsOut()).toBe(0);
    expect(dugOutside(w)).toEqual([]);
  }, 60_000);
});

// ---- 6 --------------------------------------------------------------------------------------------------------------

/** A runner over `plan` whose place `stopAt` says is the one under way when the stop comes: pause() before it lands. */
function stopDuring(plan: Plan, bot: FakeBot, stopAt: (p: Cell) => boolean, more: Partial<RunnerDeps> = {}) {
  const base = bot.deps();
  let stops = 0;
  const r: BuildRunner = new BuildRunner(plan, {
    ...base,
    log: quiet,
    place: (p, o) => {
      if (stops === 0 && stopAt(p)) {
        stops++;
        r.pause(); // (the stop came; the click already went: the block lands after it)
      }
      return base.place(p, o);
    },
    ...more,
  });
  return { r, stops: () => stops };
}

describe('Track RF56 (6): a scaffold place that lands after the stop is booked, and the stop takes it down', () => {
  it("a pillar's jump under way when the stop comes: the block is counted out and the stop's cleaner digs it (Realm: a cobblestone left at the pillar's top 0.1 s after `!build stop`)", async () => {
    const w = new FlatWorld();
    const high = { x: 3, y: GROUND + 8, z: 0 };
    w.set(high, 'cobblestone');
    const plan = planBuild(w, { kind: 'clear', label: 'block', places: [], box: { min: high, max: high } }, { start: { x: 0, y: GROUND, z: 0 }, ...OPTS });
    const pillar = plan.steps.find((s) => s.op === 'pillar');
    expect(pillar).toBeDefined();
    const baseCell = pillar!.op === 'pillar' ? pillar!.base : high;
    const bot = new FakeBot(w, new FakeInventory({ dirt: 64 }), { x: 0.5, y: GROUND, z: 0.5 });
    const t = stopDuring(plan, bot, (p) => key(p) === key(feetOf(bot)));
    expect(await t.r.run()).toEqual({ state: 'paused' });
    expect(t.stops()).toBe(1);
    // the jump's block stands at the column's base: booked (c6be5391: not booked, 0 out)
    expect(w.name(baseCell)).toBe('dirt');
    expect(t.r.scaffoldsOut()).toBe(1);
    expect(t.r.stats.scaffoldsPlaced).toBe(1);
    // the stop's cleaner (the job's cleanup after the pause) takes it down
    expect(await t.r.cleanup('stopped')).toEqual({ state: 'stopped', reason: 'stopped' });
    expect(w.name(baseCell)).toBe('air');
    expect(t.r.scaffoldsOut()).toBe(0);
    expect(t.r.stats.scaffoldsRemoved).toBe(1);
    expect(feetOf(bot).y).toBe(GROUND);
  }, 60_000);

  it("a scaffold step's place under way when the stop comes (the overhang's support): booked, and dug by the stop", async () => {
    const w = new FlatWorld();
    const blocks = placeStructure(readLayers(JSON.stringify({ name: 'overhang', layers: [['#..'], ['#..'], ['#.#']], legend: { '#': 'cobblestone' } })), { x: 3, y: GROUND, z: 0 });
    const plan = planBuild(w, { kind: 'file', label: 'overhang', places: blocks }, { start: { x: 0, y: GROUND, z: 0 } });
    const sc = plan.steps.find((s) => s.op === 'scaffold');
    expect(sc).toBeDefined();
    const at = sc!.op === 'scaffold' ? sc!.pos : { x: 0, y: 0, z: 0 };
    const bot = new FakeBot(w, new FakeInventory({ cobblestone: 4, dirt: 16 }), { x: 0.5, y: GROUND, z: 0.5 });
    const t = stopDuring(plan, bot, (p) => key(p) === key(at));
    expect(await t.r.run()).toEqual({ state: 'paused' });
    expect(t.stops()).toBe(1);
    expect(w.name(at)).toBe('dirt');
    // (c6be5391: the step loop left before finishStep booked it: 0 out, and the stop left the dirt)
    expect(t.r.scaffoldsOut()).toBe(1);
    expect(t.r.stats.scaffoldsPlaced).toBe(1);
    expect(await t.r.cleanup('stopped')).toEqual({ state: 'stopped', reason: 'stopped' });
    expect(w.name(at)).toBe('air');
    expect(t.r.scaffoldsOut()).toBe(0);
    expect(t.r.stats.scaffoldsRemoved).toBe(1);
  }, 60_000);

  it("a pit column's block under way when the stop comes (the builder climbing out of a pit 8 deep in sand): booked out and in the progress", async () => {
    const w = new FlatWorld();
    pitIn(w, 6, 6, 8, 'sand');
    const y = GROUND;
    const spec: BuildSpec = { kind: 'file', label: 'wall', places: [0, 1, 2, 3].map((x) => ({ pos: { x, y, z: 14 }, name: 'stone_bricks' })) };
    const plan = planBuild(w, spec, { start: { x: 1, y, z: 17 }, ...OPTS });
    const walks = (from: Cell, to: Cell): boolean => walkReach(w, from, [to], PIT_BOX) === true;
    const f0 = { x: 3, y: FLOOR_Y - 7, z: 3 };
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 64, dirt: 64 }), { x: f0.x + 0.5, y: f0.y, z: f0.z + 0.5 }, { walks });
    const booked: string[] = [];
    let landed: Cell | undefined;
    const t = stopDuring(
      plan,
      bot,
      (p) => {
        // (the column's first block: beside the feet at their level, in the pit)
        const f = feetOf(bot);
        const hit = f.y < FLOOR_Y && p.y === f.y && key(p) !== key(f);
        if (hit) landed = p;
        return hit;
      },
      { scaffoldAt: (c: Cell, up: boolean) => void booked.push(`${up ? '+' : '-'}${key(c)}`) },
    );
    expect(await t.r.run()).toEqual({ state: 'paused' });
    expect(t.stops()).toBe(1);
    expect(landed).toBeDefined();
    expect(w.name(landed!)).toBe('dirt');
    // (c6be5391: climbPit returned on the stop before booking it: 0 out, nothing in the progress)
    expect(t.r.scaffoldsOut()).toBe(1);
    expect(t.r.stats.scaffoldsPlaced).toBe(1);
    expect(booked).toEqual([`+${key(landed!)}`]);
    expect((await t.r.cleanup('stopped')).state).toBe('stopped');
  }, 60_000);
});
