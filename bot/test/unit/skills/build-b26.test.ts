// Track B26 (decision 0167 addendum 2, docs/build.md "A column under an overhang", "Drops that fall out of the
// pickup's reach", "Status through a start and a resume", "A kind the home chests are out of"): the tall map art
// stopped short twice on one column
// (`pillar: in_body` three times, the same cell, the column dug each time); `!build status` said `idle` all through a
// resume's trip home; a round for a kind the home chests were out of ran empty until the loop guard; a round for the
// scaffold pickaxe took back the worn ones it had parked at home and `went on without` it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { BuildController, type BuildHost } from '../../../src/chat/commands-build.ts';
import { mendAsideLine } from '../../../src/chat/commands-survival.ts';
import type { ChatLine } from '../../../src/chat/text.ts';
import { silentLogger } from '../../../src/log.ts';
import { billOf, HOME_OUT } from '../../../src/skills/build/bill.ts';
import { planBuild } from '../../../src/skills/build/plan.ts';
import { BuildRunner, dropLanding, jumpBlocked, type RunnerDeps } from '../../../src/skills/build/runner.ts';
import { parseSpec } from '../../../src/skills/build/spec.ts';
import { key, type Cell } from '../../../src/skills/build/types.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';

const F = FLOOR_Y + 1;
const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const recipes = new RecipeIndex((id) => fx.items[String(id)]);
recipes.handle(fx);
// (the build fixture has no tool recipes: the stone pickaxe's is in the early game's)
const fxEarly = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-early-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const early = new RecipeIndex((id) => fxEarly.items[String(id)]);
early.handle(fxEarly);
const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };
const tmp = mkdtempSync(join(tmpdir(), 'b26-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const until = async (fn: () => boolean): Promise<void> => {
  await vi.waitFor(
    () => {
      if (!fn()) throw new Error('the condition did not hold in 60 s');
    },
    { timeout: 60_000, interval: 5 },
  );
};

/** A pillar plan: a 9-high stone pillar at 0,0 (a scaffold column beside it). */
function pillarPlan(world: FlatWorld, noBases?: ReadonlySet<string>) {
  const r0 = parseSpec(['pillar', '0', String(F), '6', '9', 'stone'], { feet: { x: 0, y: F, z: 0 } });
  if (!r0.ok) throw new Error(r0.error);
  return planBuild(world, r0.spec, { start: { x: 0, y: F, z: 0 }, maxColumn: 10, ...(noBases ? { noBases } : {}) });
}

describe('Track B26: the head room over the whole body', () => {
  const w = new FlatWorld();
  const g = { x: 10, y: F + 5, z: 10 };
  w.set({ x: 11, y: g.y + 2, z: 10 }, 'cobblestone'); // the neighbour strip's support 2 over the feet

  it('a centred body is under its own column only: no block of the neighbour is over its jump', () => {
    expect(jumpBlocked((p) => w.blockAt(p), g, { x: 10.5, y: g.y, z: 10.5 })).toBeUndefined();
    expect(jumpBlocked((p) => w.blockAt(p), g, { x: 10.69, y: g.y, z: 10.5 })).toBeUndefined();
  });

  it('a body 0.25 off the middle towards it stands under the neighbour column too: that block is over the jump', () => {
    expect(jumpBlocked((p) => w.blockAt(p), g, { x: 10.75, y: g.y, z: 10.5 })).toEqual({ x: 11, y: g.y + 2, z: 10 });
    // off the other way: nothing there
    expect(jumpBlocked((p) => w.blockAt(p), g, { x: 10.25, y: g.y, z: 10.5 })).toBeUndefined();
  });
});

describe('Track B26: a pillar under an overhang', () => {
  /**
   * The B25 tall run's column: the walk to its base ends 0.25 off the middle towards a neighbour column that holds a
   * block 2 over the feet at some height; a jump there hits it (`in_body`, as the PlaceSkill says when the jump did not
   * rise). With `centre` the runner centres first.
   */
  function overhangRun(withCentre: boolean) {
    const world = new FlatWorld();
    const plan = pillarPlan(world);
    const pillar = plan.steps.find((s) => s.op === 'pillar');
    if (pillar?.op !== 'pillar') throw new Error('no pillar step');
    const b = pillar.base;
    // (away from the build's own column at 0, 6)
    const dx = b.x !== 0 ? Math.sign(b.x) : 0;
    const dz = dx === 0 ? Math.sign(b.z - 6) : 0;
    const hang = { x: b.x + dx, y: b.y + 5, z: b.z + dz }; // over the body's jump at feet b.y + 3
    world.set(hang, 'cobblestone');
    const bot = new FakeBot(world, new FakeInventory({ stone: 9, cobblestone: 40 }), { x: 0.5, y: F, z: 0.5 });
    const deps = bot.deps();
    let hits = 0;
    let centred = 0;
    const d: RunnerDeps = {
      ...deps,
      goto: async (goal, o) => {
        const r = await deps.goto(goal, o);
        // the walk ends off the middle, towards the neighbour column
        if (goal.type === 'block' && key(goal.p) === key(b)) bot.feet = { ...bot.feet, x: b.x + 0.5 + 0.25 * dx, z: b.z + 0.5 + 0.25 * dz };
        return r;
      },
      place: (p, o) => {
        const c = { x: Math.floor(bot.feet.x), y: Math.floor(bot.feet.y + 1e-3), z: Math.floor(bot.feet.z) };
        if (key(p) === key(c) && jumpBlocked((q) => world.blockAt(q), c, bot.feet)) {
          hits++;
          return Promise.resolve({ ok: false, reason: 'in_body' });
        }
        return deps.place(p, o);
      },
      ...(withCentre
        ? {
            centre: (cell: Cell) => {
              centred++;
              bot.feet = { ...bot.feet, x: cell.x + 0.5, z: cell.z + 0.5 };
              return Promise.resolve(true);
            },
          }
        : {}),
    };
    return { runner: new BuildRunner(plan, d), world, base: b, height: pillar.height, hits: () => hits, centred: () => centred };
  }

  it('the runner centres on the column before the jump a block beside it is over: done, nothing skipped (before: in_body three times, skipped)', async () => {
    const t = overhangRun(true);
    expect(await t.runner.run()).toEqual({ state: 'done' });
    expect(t.runner.stats.skipped).toEqual([]);
    expect(t.hits()).toBe(0);
    expect(t.centred()).toBe(1);
    expect(t.runner.stats.centred).toBe(1);
    for (let y = F; y < F + 9; y++) expect(t.world.name({ x: 0, y, z: 6 })).toBe('stone');
  });

  it('a column whose jump still has no room after centring is given up at once, its base noted for the plans after it', async () => {
    const t = overhangRun(true);
    // a block over the column itself as well, 2 over the last jump's feet (put there after the plan): centring cannot help
    t.world.set({ x: t.base.x, y: t.base.y + t.height + 1, z: t.base.z }, 'cobblestone');
    await t.runner.run();
    const sk = t.runner.stats.skipped.find((s) => s.reason.startsWith('pillar:'));
    expect(sk?.reason).toMatch(/^pillar: pillar: (in_body|no head room)/);
    expect(t.hits()).toBe(2); // (one try, one after centring: never three the same way)
    expect([...t.runner.noBases]).toEqual([key(t.base)]);
  });

  it('a base given up is no column of a later plan (PlanOptions.noBases)', () => {
    const world = new FlatWorld();
    const p0 = pillarPlan(world);
    const s0 = p0.steps.find((s) => s.op === 'pillar');
    if (s0?.op !== 'pillar') throw new Error('no pillar step');
    const p1 = pillarPlan(world, new Set([key(s0.base)]));
    const s1 = p1.steps.find((s) => s.op === 'pillar');
    expect(s1?.op).toBe('pillar');
    if (s1?.op === 'pillar') expect(key(s1.base)).not.toBe(key(s0.base));
  });
});

describe('Track B26: drops that fall out of the pickup’s reach', () => {
  it('dropLanding: the first cell over a block (or a liquid) under the dug one', () => {
    const w = new FlatWorld();
    expect(dropLanding((p) => w.blockAt(p), { x: 0, y: F + 5, z: 0 })).toEqual({ x: 0, y: F, z: 0 });
    w.set({ x: 0, y: F + 2, z: 0 }, 'stone');
    expect(dropLanding((p) => w.blockAt(p), { x: 0, y: F + 5, z: 0 })).toEqual({ x: 0, y: F + 3, z: 0 });
  });

  it('a block dug from beside it over a pit: its drop is walked to and picked up (before: left lying 8 below)', async () => {
    // a block 2 up over a pit 8 deep, 3 blocks from where the bot stands; the plain pickup round the stand does not reach
    // the pit's floor (the fake: only a pickup of 8 or more brings late drops in)
    const world = new FlatWorld();
    const at = { x: 3, y: F + 2, z: 0 };
    world.set(at, 'cobblestone');
    for (let y = F + 1; y >= F - 8; y--) world.set({ x: 3, y, z: 0 }, 'air');
    const r0 = parseSpec(['clear', '3', String(F + 2), '0', '3', String(F + 2), '0'], { feet: { x: 0, y: F, z: 0 } });
    if (!r0.ok) throw new Error(r0.error);
    const plan = planBuild(world, r0.spec, { start: { x: 0, y: F, z: 0 } });
    const bot = new FakeBot(world, new FakeInventory({ cobblestone: 20 }), { x: 0.5, y: F, z: 0.5 }, { lateDrops: true });
    const walks: string[] = [];
    const deps: RunnerDeps = {
      ...bot.deps(),
      dropsNear: (c) => (Math.abs(c.x - 3) <= 1 && Math.abs(c.z) <= 1 ? bot.dropped.length : 0),
      collectAt: (o, r) => {
        walks.push(`${Math.floor(o.x)} ${Math.floor(o.y)} ${Math.floor(o.z)} r ${r}`);
        const got: Record<string, number> = {};
        for (const n of bot.dropped.splice(0)) {
          bot.inv.add(n, 1);
          got[n] = (got[n] ?? 0) + 1;
        }
        return Promise.resolve({ ok: true, gained: got });
      },
    };
    const runner = new BuildRunner(plan, deps);
    expect(await runner.run()).toEqual({ state: 'done' });
    expect(world.name(at)).toBe('air');
    expect(walks).toEqual([`3 ${F - 8} 0 r 3`]);
    expect(bot.dropped).toEqual([]);
    expect(bot.inv.count('cobblestone')).toBe(21);
    expect(runner.stats.fallenWalks).toBe(1);
  });
});

describe('Track B26: a kind the home chests are out of', () => {
  it('the cannot line says the read home chests are out of it (before: only `no recipe and !get does not know it`)', () => {
    const b = billOf({ need: new Map([['light_gray_terracotta', 63]]), loose: new Map(), home: new Map(), recipes, homeRead: true });
    expect(b.cannot).toEqual([{ item: 'light_gray_terracotta', n: 63, why: `${HOME_OUT}; no recipe and !get does not know it` }]);
    // no home read: as before
    const b2 = billOf({ need: new Map([['light_gray_terracotta', 63]]), loose: new Map(), home: new Map(), recipes });
    expect(b2.cannot[0]!.why).toBe('no recipe and !get does not know it');
  });

  it('a round asked for such a kind stops with the line and what the build still needs (homeOutAsked)', () => {
    const b = billOf({ need: new Map([['light_gray_terracotta', 63]]), loose: new Map(), home: new Map(), recipes, homeRead: true });
    const fake = { jobRun: { job: { needAhead: () => new Map([['light_gray_terracotta', 4141]]) } }, h: { inventory: { count: () => 0 }, boxed: (it: string) => (it === 'light_gray_terracotta' ? 621 : 0) } };
    const homeOutAsked = (BuildController.prototype as unknown as { homeOutAsked: (this: unknown, bill: unknown, f: unknown) => string | undefined }).homeOutAsked;
    expect(homeOutAsked.call(fake, b, { asked: ['light_gray_terracotta'] })).toBe(`cannot get 63 light_gray_terracotta (${HOME_OUT}; no recipe and !get does not know it); the build still needs 3520 light_gray_terracotta: put it in a home chest and !build resume`);
    // a round for another kind: no stop of this kind
    expect(homeOutAsked.call(fake, b, { asked: ['stone'] })).toBeUndefined();
  });
});

describe('Track B26: the scaffold pickaxe when home holds only the worn ones the build parked there', () => {
  /** A controller on fakes whose `!craft` makes the item at once (its inputs not counted: the bill is what is tested). */
  function toolHost(home: Record<string, number>, inv: Record<string, number> = { cobblestone: 64, oak_planks: 8 }) {
    const bot = new FakeBot(new FlatWorld(), new FakeInventory(inv), { x: 0.5, y: F, z: 0.5 });
    const items = bot.inv;
    const dispatched: string[] = [];
    const alerts: string[] = [];
    let clock = 0;
    const h: BuildHost = {
      world: bot.world,
      position: () => bot.feet,
      inventory: items,
      throwawayMin: () => 16,
      scaffold: () => true,
      processes: new ProcessManager(),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      dispatch: (_l, cmd) => {
        dispatched.push(cmd);
        const w = cmd.split(' ');
        if (w[0] === 'craft') items.add(w[1]!, Number(w[2]));
      },
      load: () => {
        throw new Error('no files');
      },
      say: (m, tag) => void (tag ? alerts.push(m) : undefined),
      log: silentLogger,
      slots: (): ItemStack[] => [...items.items.entries()].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 })),
      bill: () => ({ recipes: early, chain: {}, furnaceNear: () => false, home: () => new Map(Object.entries(home)) }),
      homeChests: () => 3,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        await Promise.resolve();
      },
    };
    const c = new BuildController(h);
    const priv = c as unknown as {
      noteWornHome: (n: readonly string[]) => void;
      toolStep: (run: unknown, f: unknown, n: number) => Promise<true | string>;
      sayNoTool: (label: string, why: string) => void;
      jobRun: unknown;
    };
    return { c, priv, items, dispatched, alerts };
  }
  const LINE0: ChatLine = LINE;
  const fetching = () => ({ label: 'art', cancelled: false, step: 0, command: '', t0: 0, stepAt: 0, round: 3 });

  it('the bill counts no worn pickaxe the build parked at home: it crafts one (before: a take of the worn ones)', () => {
    const t = toolHost({ stone_pickaxe: 4 });
    const before = t.c.billFor({ materials: { stone_pickaxe: 1 }, scaffoldPeak: 0 });
    expect(before.bring).toEqual([{ item: 'stone_pickaxe', n: 1 }]);
    t.priv.noteWornHome(['stone_pickaxe', 'stone_pickaxe', 'stone_pickaxe', 'stone_pickaxe']);
    const after = t.c.billFor({ materials: { stone_pickaxe: 1 }, scaffoldPeak: 0 });
    expect(after.bring).toEqual([]);
    expect(after.cannot).toEqual([]);
    expect(after.crafts.map((s) => s.item)).toContain('stone_pickaxe');
  });

  it('a round that brought no usable one makes one from cobblestone and planks (toolStep)', async () => {
    const t = toolHost({ stone_pickaxe: 4 });
    t.priv.noteWornHome(['stone_pickaxe', 'stone_pickaxe', 'stone_pickaxe', 'stone_pickaxe']);
    const run = { ctx: { line: LINE0 }, cancelled: false };
    expect(await t.priv.toolStep(run, fetching(), 3)).toBe(true);
    expect(t.dispatched.at(-1)).toBe('craft stone_pickaxe 1');
    expect(t.items.count('stone_pickaxe')).toBe(1);
  });

  it('with nothing to make one from and nothing got: why, and one plain alert a job (before: `went on without stone_pickaxe`)', async () => {
    // (no cobblestone and no wood: the bill gets them, and here a get brings nothing)
    const t = toolHost({}, { dirt: 16 });
    const run = { ctx: { line: LINE0 }, cancelled: false };
    const why = await t.priv.toolStep(run, fetching(), 3);
    expect(why).toBe('!get cobblestone 3 changed nothing');
    expect(t.items.count('stone_pickaxe')).toBe(0);
    t.priv.jobRun = { toolPlain: false };
    t.priv.sayNoTool('file art', why as string);
    t.priv.sayNoTool('file art', why as string);
    // (one alert: the chat's byte limit may cut it in lines)
    expect(t.alerts.join(' ')).toBe('build file art: no stone_pickaxe for the scaffold: none usable at home, making one stopped (!get cobblestone 3 changed nothing); digging it with a Mending tool while one lasts, else by hand. Put a stone_pickaxe in a home chest');
    // a bill that names no way: said as the bill says it
    const t2 = toolHost({}, { dirt: 16 });
    t2.priv.jobRun = { toolPlain: false };
    t2.priv.sayNoTool('file art', 'cannot make one: 1 stone_pickaxe (no recipes yet)');
    expect(t2.alerts.join(' ')).toContain('none usable at home, cannot make one: 1 stone_pickaxe (no recipes yet); digging it');
  });
});

describe('Track B26: !build status through a resume', () => {
  it('says the resume and its step from its start: a trip home to read the chests (before: `build: idle`)', async () => {
    const file = join(tmp, 'resume.json');
    const bot = new FakeBot(new FlatWorld(), new FakeInventory({ end_stone: 25, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const items = bot.inv;
    const pm = new ProcessManager();
    const said: string[] = [];
    let trip: (() => void) | undefined;
    const trips: string[] = [];
    const h: BuildHost = {
      world: bot.world,
      position: () => bot.feet,
      inventory: items,
      throwawayMin: () => 16,
      scaffold: () => true,
      processes: pm,
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      dispatch: () => undefined,
      load: () => {
        throw new Error('no files');
      },
      say: (m) => said.push(m),
      log: silentLogger,
      slots: (): ItemStack[] => [...items.items.entries()].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 })),
      bill: () => ({ recipes, chain: {}, furnaceNear: () => false, home: () => new Map() }),
      progressFile: () => file,
      home: () => ({ x: 60, y: F, z: 60 }),
      rescan: () => Promise.resolve(undefined), // the home chests out of reach from the build
      approach: (c, o) => {
        trips.push(`${c.x} ${c.y} ${c.z} ${o?.why ?? ''}`);
        return new Promise<boolean>((res) => (trip = () => res(false)));
      },
    };
    const c = new BuildController(h);
    let n = 0;
    let stopped = '';
    bot.onStep = () => {
      if (++n === 12) stopped = c.stop();
    };
    await c.run(LINE, ['floor', '2', String(F), '2', '6', '6', 'end_stone', 'fetch'], () => undefined);
    await until(() => stopped !== '' && pm.userProcesses().length === 0);
    bot.onStep = undefined;
    // the rest of the end stone is gone: the resume's bill reads the home chests, which are out of reach: a trip home
    items.add('end_stone', -items.count('end_stone'));
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { state: string };
    writeFileSync(file, JSON.stringify({ ...saved, state: 'stopped' }));
    expect(c.status()).toMatch(/^build: idle/);
    const out: string[] = [];
    await c.run(LINE, ['resume'], (m) => out.push(m));
    expect(out[0]).toMatch(/^resuming build floor 5x5 end_stone/);
    await until(() => trip !== undefined);
    expect(trips).toEqual([`60 ${F} 60 home (to read the chests again)`]);
    expect(c.status()).toMatch(/^build: resuming floor 5x5 end_stone: a trip home to read the home chests again \(\d+ s; \d+ s in all\)$/);
    trip!();
    await until(() => !c.status().includes('resuming'));
    expect(c.status()).toMatch(/^build: idle/);
  });
});

describe('Track B26: the Mending items set aside, in one line', () => {
  it('several at once (a spawn): one line with each by name and its uses (before: a line each)', () => {
    expect(mendAsideLine([{ name: 'netherite_pickaxe', left: 204 }, { name: 'netherite_pickaxe', left: 0 }, { name: 'elytra', left: 9 }])).toBe(
      '3 items with Mending are down to their reserve, set aside so they do not break: 2 netherite_pickaxe (0, 204 uses), elytra (9 uses); !mend gathers experience to mend them, the worst first',
    );
    expect(mendAsideLine([{ name: 'elytra', left: 9 }])).toBe('elytra has Mending and is down to 9 uses: set aside so it does not break; !mend elytra gathers experience to mend it');
  });
});
