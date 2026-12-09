// Track B27 (decision 0167 addendum 3, docs/build.md "Where a map art's hours went"): the live map art's time sinks
// after B26: columns climbed only for every cell on them to wait, a pillar that ate its own column's cobblestone, walks
// to a box stand that searched 50 s for no way, water drops that came down a cell past their landing, shulker boxes dug
// by hand while a pickaxe was carried, `!build status` saying `(paused)` all through the build's own trips, and every
// fetch round's trip home ending at the home point with the chest that held the round's blocks back towards the build;
// after B26, rounds for the cobblestone a kept column had used up that ended `done in 0 commands` with a dozen carried.
import { describe, expect, it, vi } from 'vitest';
import { BuildController, parkFirst, type BuildHost } from '../../../src/chat/commands-build.ts';
import type { ChatLine } from '../../../src/chat/text.ts';
import { silentLogger } from '../../../src/log.ts';
import { BASE_OUT, HOME_OUT, nextFetchStep } from '../../../src/skills/build/bill.ts';
import { waterDrop, type DropDeps } from '../../../src/skills/build/descent.ts';
import { BuildJob, KEPT_AHEAD_MAX, type JobDeps } from '../../../src/skills/build/job.ts';
import { planBuild, type Plan, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { BuildRunner, STUCK_WALKS, type RunnerDeps, type RunnerStats } from '../../../src/skills/build/runner.ts';
import { add, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { stepBody } from '../../../src/skills/input/physics.ts';
import type { BodyState, MoveCommand } from '../../../src/skills/input/types.ts';
import { nearWay } from '../../../src/skills/nav/nearway.ts';
import { boxDigSlot } from '../../../src/skills/supply/boxes.ts';
import { resolveBringItem } from '../../../src/skills/home/bring.ts';
import type { ChestRecord } from '../../../src/world/cache/chests.ts';
import { BuildProcess } from '../../../src/tasks/process/build.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessStatus } from '../../../src/tasks/process/manager.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { readFileSync } from 'node:fs';
import { FakeBot, FakeInventory, FLOOR_Y, FlatWorld } from './build-fakes.ts';
import { fakeHome, item, nbt } from './home-fakes.ts';

const F = FLOOR_Y + 1;
const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
const recipes = new RecipeIndex((id) => fx.items[String(id)]);
recipes.handle(fx);
const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };

/** A user process that holds the body until stopped (a walk, an owner's command). */
class Hold extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name: string;
  constructor(name: string) {
    super();
    this.name = name;
  }
  get priority(): number {
    return PRIORITY.user;
  }
  protected run(): void {}
  protected halt(): void {}
  status(): ProcessStatus {
    return { line: this.name };
  }
}

const until = async (fn: () => boolean): Promise<void> => {
  await vi.waitFor(
    () => {
      if (!fn()) throw new Error('the condition did not hold in 60 s');
    },
    { timeout: 60_000, interval: 5 },
  );
};

/** A column of `height` at `base` whose top places `cells` (each `kinds[i]`), then any `more` steps after it. */
function columnPlan(base: Cell, height: number, cells: Cell[], kinds: string[], before: Step[] = [], more: Step[] = []): Plan {
  const top = add(base, 0, height, 0);
  const steps: Step[] = [...before, { op: 'pillar', base, height }, ...cells.map((pos, i): Step => ({ op: 'place', pos, name: kinds[i]!, item: kinds[i]!, top })), { op: 'descend', base, height }, ...more];
  const placed = steps.flatMap((s) => (s.op === 'place' ? [{ pos: s.pos, name: s.name }] : []));
  const materials: Record<string, number> = {};
  for (const p of placed) materials[p.name] = (materials[p.name] ?? 0) + 1;
  return { spec: { kind: 'file', label: 'column', places: placed }, steps, work: placed.length, already: 0, occupied: 0, skipped: [], scaffolds: height, scaffoldPeak: height, materials, ms: 0 };
}
const post = (w: FlatWorld, c: Cell, below = c.y): void => {
  for (let y = F; y < below; y++) w.set({ x: c.x, y, z: c.z }, 'stone');
};

describe('Track B27: the pillar keeps its own column’s cells’ kind', () => {
  it('both scaffold kinds are the art’s: the pillar takes the dirt, the cobblestone cell on the top is placed (before: out of cobblestone on the column, skipped)', async () => {
    const w = new FlatWorld();
    const base = { x: 5, y: F, z: 5 };
    const cell = { x: 6, y: F + 4, z: 5 };
    post(w, cell);
    // a dirt cell placed later on the ground (dirt is the art's too: a tie of the scaffold kinds' ranks before)
    const later: Step[] = [{ op: 'place', pos: { x: 12, y: F, z: 0 }, name: 'dirt', item: 'dirt' }];
    const plan = columnPlan(base, 4, [cell], ['cobblestone'], [], later);
    const bot = new FakeBot(w, new FakeInventory({ cobblestone: 4, dirt: 30, stone_pickaxe: 1 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(plan, bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.skipped).toEqual([]);
    expect(w.name(cell)).toBe('cobblestone');
    // the column went up on dirt
    expect(bot.log.filter((l) => l.endsWith('(pillar)')).every((l) => l.includes(' dirt '))).toBe(true);
  });

  it('with only the column’s own kind carried, the pillar still takes it (nothing else to climb on)', async () => {
    const w = new FlatWorld();
    const base = { x: 5, y: F, z: 5 };
    const cell = { x: 6, y: F + 4, z: 5 };
    post(w, cell);
    const plan = columnPlan(base, 4, [cell], ['cobblestone']);
    const bot = new FakeBot(w, new FakeInventory({ cobblestone: 30, stone_pickaxe: 1 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(plan, bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    expect(w.name(cell)).toBe('cobblestone');
    expect(bot.pillarJumps).toBe(4);
  });
});

describe('Track B27: a column none of whose cells can be clicked is not climbed', () => {
  /** A ground cell refused 3 times (left open); a column whose only top cell stands on it. */
  function idleRun(extraSide = false) {
    const w = new FlatWorld();
    const under = { x: 6, y: F + 2, z: 5 };
    post(w, under); // its post: stone at F, F + 1
    const cell = { x: 6, y: F + 3, z: 5 };
    if (extraSide) post(w, { x: 7, y: F + 4, z: 5 }); // a block beside the cell: it can be clicked after all
    const before: Step[] = [{ op: 'place', pos: under, name: 'stone', item: 'stone' }];
    const plan = columnPlan({ x: 5, y: F, z: 5 }, 3, [cell], ['oak_planks'], before);
    const bot = new FakeBot(w, new FakeInventory({ stone: 4, oak_planks: 4, dirt: 30 }), { x: 0.5, y: F, z: 0.5 }, { rejectFirst: 3 });
    const r = new BuildRunner(plan, bot.deps());
    return { r, bot, w, cell, under };
  }

  it('its only cell waits for the cell under it, left open: no climb, the cell skipped as before (before: climbed 3 up and dug down again)', async () => {
    const t = idleRun();
    expect(await t.r.run()).toEqual({ state: 'done' });
    expect(t.bot.pillarJumps).toBe(0);
    expect(t.r.stats.idleColumns).toBe(1);
    expect(t.r.stats.skipped.map((s) => s.reason)).toEqual(['place: place: rejected', `place: waited: waits for ${t.under.x} ${t.under.y} ${t.under.z} (nothing else to click)`]);
  });

  it('a cell with another side to click goes: the column is climbed as before', async () => {
    const t = idleRun(true);
    expect(await t.r.run()).toEqual({ state: 'done' });
    expect(t.bot.pillarJumps).toBe(3);
    expect(t.r.stats.idleColumns ?? 0).toBe(0);
    expect(t.w.name(t.cell)).toBe('oak_planks');
  });
});

describe('Track B27: a walk to a near stand is bounded', () => {
  it('walk(goal, epoch, near): the navigator gets nearWay as maxWay; a none from it digs no way out (before: unbounded, 50 s a search)', async () => {
    const w = new FlatWorld();
    const plan = columnPlan({ x: 5, y: F, z: 5 }, 3, [], []);
    const bot = new FakeBot(w, new FakeInventory({ dirt: 30 }), { x: 0.5, y: F, z: 0.5 });
    const seen: unknown[] = [];
    const deps: RunnerDeps = {
      ...bot.deps(),
      goto: (g, o) => {
        seen.push(o);
        return Promise.resolve({ ok: false, reason: 'shut in (no way out)' });
      },
    };
    const r = new BuildRunner(plan, deps) as unknown as { walk(goal: unknown, epoch: number, near?: Cell): Promise<{ ok: boolean }>; epoch: number; stats: { boundedFails?: number } };
    const to = { x: 2, y: F, z: 1 };
    const res = await r.walk({ type: 'block', p: to }, r.epoch, to);
    expect(res.ok).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ maxWay: nearWay(bot.feet, { x: 2.5, y: F, z: 1.5 }), allowBreak: false, digWay: false });
    expect(r.stats.boundedFails).toBe(1);
  });
});

describe('Track B27: a water drop comes down in its landing cell', () => {
  /** The movement model over a 1-wide column `h` high at x 0, a strip `wall` high at x 2; the landing is x 1. */
  function drop(h: number, wall: number) {
    return dropWith(h, wall, () => undefined);
  }
  function dropWith(h: number, wall: number, seen: (c: Partial<MoveCommand>) => void) {
    const solid = (x: number, y: number, z: number): boolean => y < F || (x === 0 && z === 0 && y < F + h) || (x === 2 && z === 0 && y < F + wall);
    let b: BodyState = { pos: { x: 0.5, y: F + h, z: 0.5 }, vel: { x: 0, y: 0, z: 0 }, onGround: true, collidedHorizontally: false, collidedVertically: true, jumpTicks: 0, sprinting: false, sneaking: false };
    let cmd: MoveCommand = { forward: 0, strafe: 0, yaw: 0, pitch: 0, jump: false, sneak: false, sprint: false };
    const d: DropDeps = {
      position: () => b.pos,
      onGround: () => b.onGround,
      inWater: () => false,
      waitTicks: (n) => {
        for (let i = 0; i < n; i++) b = stepBody(b, cmd, { solidAt: solid }).state;
        return Promise.resolve();
      },
      move: (c) => {
        seen(c);
        cmd = { ...cmd, ...c };
      },
      bucketReady: () => Promise.resolve(true),
      want: () => undefined,
      clutching: () => false,
      health: () => 20,
    };
    return waterDrop(d, { x: 1, y: F, z: 0 });
  }

  // (before: x 2.48 to 2.73 from the top's middle at x 0.5, over the strip; with 0.2 of the forward key the model came
  // down by the middle, but BDS corrects a fractional key and the e2e drops came down 1.5 to 1.7 past it)
  it.each([5, 8, 14, 30])('off a column %i high beside a strip 4 high: down in the landing cell, never on the strip (before: on the strip, a cell past it)', async (h) => {
    const r = await drop(h, 4);
    expect(r.ok).toBe(true);
    expect(r.off).toBeLessThanOrEqual(0.2);
  });

  it('whole keys only: the sneak to the edge, the step off, the back key in the air, never a fraction of a key', async () => {
    const keys: number[] = [];
    const r = await dropWith(14, 4, (c) => {
      if (c.forward !== undefined) keys.push(c.forward);
    });
    expect(r.ok).toBe(true);
    expect(keys.every((k) => k === 1 || k === 0 || k === -1)).toBe(true);
    expect(keys).toContain(-1);
  });
});

describe('Track B27: a shulker box is dug with a tool the digger’s rule allows', () => {
  const stone = (damage = 0) => ({ name: 'stone_pickaxe', damage });

  it('the Mending pickaxe set aside sits in the hotbar: the carried stone pickaxe digs (before: the hand, 60 ticks)', () => {
    const slots = [{ name: 'netherite_pickaxe', damage: 2021 }, stone(), null, { name: 'water_bucket' }];
    const aside = (it: { name: string }) => it.name !== 'netherite_pickaxe';
    const s = boxDigSlot('white_shulker_box', slots, aside);
    // the digger's own choice (the stone pickaxe: the rule skips the netherite one)
    expect(s).toBeUndefined();
  });

  it('two stone pickaxes, the first at its last 60 uses: the other one (before: the hand)', () => {
    expect(boxDigSlot('white_shulker_box', [stone(71), stone(), null])).toBe(1);
  });

  it('only worn ones: the hand, as before', () => {
    expect(boxDigSlot('white_shulker_box', [stone(71), { name: 'dirt' }])).toBe(1);
    // no tool at all: the digger's own choice (the hand)
    expect(boxDigSlot('white_shulker_box', [{ name: 'dirt' }])).toBeUndefined();
  });
});

describe('Track B27: !build status while the build’s own trip holds the body', () => {
  it('BuildProcess: `: <what it does>` while not in control and its own work runs, `(paused)` otherwise', () => {
    const runner = { plan: { spec: { label: 'art', kind: 'file' } }, etaS: () => undefined, stats: { placed: 3, dug: 0, replaced: 0, skipped: [] }, total: 9 };
    let own: string | undefined = 'walking to section 2 of 3 (40 blocks to go, 5 s)';
    const p = new BuildProcess(runner as never, () => own);
    expect(p.statusText()).toMatch(/: walking to section 2 of 3 \(40 blocks to go, 5 s\)$/);
    expect(p.status().line).toMatch(/: walking to section 2 of 3/);
    own = undefined;
    expect(p.statusText()).toMatch(/ \(paused\)$/);
  });

  it('a far section: the job’s walk to it says so (before: `(paused)`); an owner’s command on top of it: `(paused)`', async () => {
    // (a floor of 2 500 end stone, 64 carried, the rest at home: more than the inventory holds, a job fetched in rounds)
    const bot = new FakeBot(new FlatWorld(), new FakeInventory({ end_stone: 64, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const items = bot.inv;
    const pm = new ProcessManager();
    let trip: (() => void) | undefined;
    const h: BuildHost = {
      world: bot.world,
      position: () => bot.feet,
      inventory: items,
      throwawayMin: () => 16,
      scaffold: () => true,
      processes: pm,
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      // `!bring end_stone N home`: N in all, what is carried counting first
      dispatch: (_l, cmd) => {
        const w = cmd.split(' ');
        if (w[0] === 'bring') items.add(w[1]!, Math.max(0, Number(w[2]) - items.count(w[1]!)));
      },
      load: () => {
        throw new Error('no files');
      },
      say: () => undefined,
      log: silentLogger,
      slots: (): ItemStack[] => [...items.items.entries()].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 })),
      bill: () => ({ recipes, chain: {}, furnaceNear: () => false, home: () => new Map([['end_stone', 5000]]) }),
      // (as the host's: the walk is a user process of its own, which takes the body from the build's)
      approach: (c) =>
        new Promise<boolean>((res) => {
          const walk = pm.add(new Hold('goto'));
          trip = () => {
            pm.stop(walk);
            bot.feet = { x: c.x + 0.5, y: c.y, z: c.z + 0.5 };
            res(true);
          };
        }),
    };
    const c = new BuildController(h);
    const out: string[] = [];
    await c.run(LINE, ['floor', '60', String(F), '60', '109', '109', 'end_stone', 'fetch'], (m) => out.push(m));
    await until(() => trip !== undefined);
    expect(c.status()).toMatch(/^build: 0 \/ 2500 placed, 0 skipped, section 1 of 1(, eta [^:]+)?: walking to section 1 of 1 \(\d+ blocks to go, \d+ s\)$/);
    // an owner's command (a user process) added on top: the build is held by it
    const g = pm.add(new Hold('follow'));
    expect(c.status()).toMatch(/ \(paused\)$/);
    pm.stop(g);
    c.stop();
    trip!();
    await until(() => pm.userProcesses().length === 0);
  });
});

describe('Track B27: a take’s trip home goes to the nearest chest that holds its blocks', () => {
  it('the trip ends at that chest, not at the home point (before: the home point, then a walk back towards the build)', async () => {
    const bot = new FakeBot(new FlatWorld(), new FakeInventory({ dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const items = bot.inv;
    const home = new Map([['end_stone', 64]]);
    const trips: string[] = [];
    const h: BuildHost = {
      world: bot.world,
      position: () => bot.feet,
      inventory: items,
      throwawayMin: () => 16,
      scaffold: () => true,
      processes: new ProcessManager(),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      dispatch: () => undefined,
      load: () => {
        throw new Error('no files');
      },
      say: () => undefined,
      log: silentLogger,
      slots: (): ItemStack[] => [...items.items.entries()].filter(([, c]) => c > 0).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 })),
      bill: () => ({ recipes, chain: {}, furnaceNear: () => false, home: () => new Map(home) }),
      homeLoose: () => new Map(home),
      homeChests: () => 2,
      home: () => ({ x: 200, y: F, z: 0 }),
      flyMin: () => 20,
      // the barrel with the end stone 10 blocks nearer the build than the home point, another one past it
      takeFrom: (it) => (it.includes('end_stone') ? [{ x: 214, y: F, z: 0 }, { x: 190, y: F, z: 2 }] : []),
      takeHome: (want) => {
        const taken: Record<string, number> = {};
        for (const [k, n] of Object.entries(want)) {
          const m = Math.min(n, home.get(k) ?? 0);
          home.set(k, (home.get(k) ?? 0) - m);
          items.add(k, m);
          taken[k] = m;
        }
        return Promise.resolve({ taken, chests: 1 });
      },
      approach: (c, o) => {
        trips.push(`${c.x} ${c.y} ${c.z} ${o?.why ?? ''}`);
        bot.feet = { x: (o?.land ?? c).x + 0.5, y: (o?.land ?? c).y, z: (o?.land ?? c).z + 0.5 };
        return Promise.resolve(true);
      },
    };
    const c = new BuildController(h);
    const said: string[] = [];
    await c.run(LINE, ['floor', '2', String(F), '2', '6', '6', 'end_stone', 'fetch'], (m) => said.push(m));
    await until(() => c.status().startsWith('build: idle'));
    expect(trips[0]).toMatch(new RegExp(`^190 ${F} 2 home for `));
    expect(said.join(' ')).not.toMatch(/stopped/);
  });

  it('takeChest: the nearest of the chests that hold any of the items; none without a home or such a chest', () => {
    const at = { x: 0.5, y: F, z: 0.5 };
    const mk = (o: Partial<BuildHost>) => new BuildController({ position: () => at, home: () => ({ x: 100, y: F, z: 0 }), ...o } as BuildHost);
    expect(mk({ takeFrom: () => [{ x: 120, y: F, z: 0 }, { x: 90, y: F, z: 5 }] }).takeChest(['stone'])).toEqual({ x: 90, y: F, z: 5 });
    expect(mk({ takeFrom: () => [] }).takeChest(['stone'])).toBeUndefined();
    expect(mk({}).takeChest(['stone'])).toBeUndefined();
    expect(mk({ home: undefined, takeFrom: () => [{ x: 90, y: F, z: 5 }] }).takeChest(['stone'])).toBeUndefined();
  });
});

describe('Track B27: a fetch round for the scaffold kind while the scaffold is short', () => {
  const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
  // the Realm's shape: a kept column of 40 used up most of what the round before mined; 12 cobblestone and 20 dirt
  // carried (the reserve is 16), the round's 4 cobblestone cells and 49 scaffold blocks, 5 free slots, no home chest
  const step = (cobblestone: number) => {
    const inv = new FakeInventory({ cobblestone, dirt: 20 });
    const slots = [st('cobblestone', cobblestone), st('dirt', 20), ...Array.from({ length: 29 }, (_, i) => st(`netherite_sword_${i}`, 1))];
    const c = new BuildController({ inventory: inv, throwawayMin: () => 16, slots: () => slots } as unknown as BuildHost);
    const b = c.billFor({ materials: { cobblestone: 4 }, scaffoldPeak: 49 });
    return { b, s: nextFetchStep(b, { slots, recipes, round: true, asked: ['cobblestone'] }) };
  };

  it('12 carried, 21 short: the round mines them (before: `done in 0 commands`, three such rounds and the loop guard stopped the build)', () => {
    const { b, s } = step(12);
    expect(b.scaffold).toMatchObject({ item: 'cobblestone', short: 21 });
    expect(s).toEqual({ kind: 'run', command: 'get cobblestone 21' });
  });

  it('asked as dirt (the pillar’s kind): the same get of the kind the bill counts the scaffold under', () => {
    const inv = new FakeInventory({ cobblestone: 12, dirt: 20 });
    const slots = [st('cobblestone', 12), st('dirt', 20)];
    const c = new BuildController({ inventory: inv, throwawayMin: () => 16, slots: () => slots } as unknown as BuildHost);
    expect(nextFetchStep(c.billFor({ materials: { cobblestone: 4 }, scaffoldPeak: 49 }), { slots, recipes, round: true, asked: ['dirt'] })).toEqual({ kind: 'run', command: 'get cobblestone 21' });
  });

  it('33 carried, the scaffold covered: done, as before', () => {
    const { b, s } = step(33);
    expect(b.scaffold).toBeUndefined();
    expect(s).toEqual({ kind: 'done' });
  });
});

describe('Track B27: a round’s scaffold blocks cover the kept columns of the sections after it', () => {
  const spec: BuildSpec = { kind: 'file', label: 'f', places: [{ pos: { x: 4, y: -60, z: 4 }, name: 'cobblestone' }] };
  const job = (): BuildJob => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({}), { x: 0.5, y: -60, z: 0.5 });
    const deps: JobDeps = { world: w, position: () => bot.feet, plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)), runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }), options: { scaffold: true, maxColumn: 6 }, have: () => 0, canFetch: () => true };
    return new BuildJob(spec, { x: 0, y: -60, z: 0 }, deps, { max: 4096 });
  };
  // a running section with 49 scaffold blocks at its peak whose plan keeps `kept` blocks standing in all
  const running = (kept: number, seen?: { blocks: number; sections: number }) => {
    const j = job();
    (j as unknown as { runner: unknown }).runner = { remainingNeed: () => ({ items: new Map([['cobblestone', 4]]), scaffolds: 49, seq: [{ item: 'cobblestone', n: 4 }], kept }) };
    if (seen) Object.assign((j as unknown as { keptSeen: { blocks: number; sections: number } }).keptSeen, seen);
    return j;
  };

  it('the running section keeps 60: 49 and two sections of 60 (before: 49, and the next kept column used them up)', () => {
    expect(running(60).roundNeed(10, () => 64).scaffoldPeak).toBe(49 + 120);
  });

  it('the sections run so far kept 90 in 3: 30 a section, two of them', () => {
    expect(running(60, { blocks: 90, sections: 3 }).roundNeed(10, () => 64).scaffoldPeak).toBe(49 + 60);
  });

  it('at most KEPT_AHEAD_MAX, and the stacks of the slots the round has but 2', () => {
    expect(running(400).roundNeed(10, () => 64).scaffoldPeak).toBe(49 + KEPT_AHEAD_MAX);
    expect(running(400).roundNeed(3, () => 64).scaffoldPeak).toBe(49 + 64);
    expect(running(400).roundNeed(2, () => 64).scaffoldPeak).toBe(49);
  });

  it('no column kept: the running section’s peak, as before', () => {
    expect(running(0).roundNeed(10, () => 64).scaffoldPeak).toBe(49);
  });
});

describe('Track B27: a place stand only a long walk reaches is climbed to', () => {
  interface Opts {
    allowPlace?: boolean;
    maxWay?: number;
  }
  // the bot at x 0 on the floor (`onBuild`: the floor is a cell of the build, as an art's terrace), the stands for a cell
  // at x 6 (x 4 and on); `plain`: what a walk that may not place gets
  const run = async (plain: (o: Opts) => boolean, place = true, onBuild = true, leftDug = true) => {
    const w = new FlatWorld();
    const plan = columnPlan({ x: 9, y: F, z: 9 }, 3, [], []);
    const bot = new FakeBot(w, new FakeInventory({ dirt: 30 }), { x: 0.5, y: F, z: 0.5 });
    const base = bot.deps();
    const seen: Opts[] = [];
    const deps: RunnerDeps = {
      ...base,
      leftDug,
      avoid: (p) => onBuild && p.y === F - 1,
      goto: (g, o) => {
        seen.push(o ?? {});
        const ok = o?.allowPlace ? place : plain(o ?? {});
        return ok ? base.goto(g, o) : Promise.resolve({ ok: false, reason: 'unreachable: no path within the bound' });
      },
    };
    const r = new BuildRunner(plan, deps) as unknown as { standFor(t: Cell, ok: (f: Cell) => boolean, prefer: Cell | undefined, epoch: number): Promise<true | string>; epoch: number; stats: RunnerStats };
    const res = await r.standFor({ x: 6, y: F, z: 0 }, (f) => f.x >= 4, undefined, r.epoch);
    return { res, seen: seen.map((o) => `${o.allowPlace ? 'place' : 'walk'}${o.maxWay !== undefined ? ' bounded' : ''}`), stats: r.stats };
  };

  it('no short walk: a climb within the same bound gets there (before: one walk of any length, 129 blocks for 1.4 on the Realm)', async () => {
    const { res, seen, stats } = await run((o) => o.maxWay === undefined);
    expect(res).toBe(true);
    expect(seen).toEqual(['walk bounded', 'place bounded']);
    expect(stats.detourClimbs).toBe(1);
    expect(stats.boundedFails).toBe(1);
  });

  it('a short walk: that walk only, no climb', async () => {
    const { res, seen, stats } = await run(() => true);
    expect(res).toBe(true);
    expect(seen).toEqual(['walk bounded']);
    expect(stats.detourClimbs).toBeUndefined();
  });

  it('from the ground beside the build (not on it): the short way, then the walk of any length, no climb (decisions 0136, 0138; Track B34)', async () => {
    const { res, seen, stats } = await run((o) => o.maxWay === undefined, true, false);
    expect(res).toBe(true);
    expect(seen).toEqual(['walk bounded', 'walk']);
    expect(stats.detourClimbs).toBeUndefined();
  });

  it('a job tells its runners that what a climb leaves is dug at the end (leftDug)', async () => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ stone: 4 }), { x: 0.5, y: F, z: 0.5 });
    const told: (boolean | undefined)[] = [];
    const spec: BuildSpec = { kind: 'file', label: 'f', places: [{ pos: { x: 2, y: F, z: 0 }, name: 'stone' }] };
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)),
      runner: (plan, hooks) => (told.push(hooks.leftDug), new BuildRunner(plan, { ...bot.deps(), ...hooks })),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
    };
    expect(await new BuildJob(spec, { x: 0, y: F, z: 0 }, deps, { max: 4096 }).run()).toEqual({ state: 'done' });
    expect(told.length).toBeGreaterThan(0);
    expect(told.every((t) => t === true)).toBe(true);
  });

  it('a plain run (nobody digs what a climb leaves at the end): the short way, then the walk of any length, no climb (Track B34)', async () => {
    const { res, seen, stats } = await run((o) => o.maxWay === undefined, true, true, false);
    expect(res).toBe(true);
    expect(seen).toEqual(['walk bounded', 'walk']);
    expect(stats.detourClimbs).toBeUndefined();
  });

  it('no short way even with blocks placed: the walk of any length, as before', async () => {
    const { res, seen, stats } = await run((o) => o.maxWay === undefined, false);
    expect(res).toBe(true);
    expect(seen).toEqual(['walk bounded', 'place bounded', 'walk']);
    expect(stats.detourClimbs).toBeUndefined();
  });
});

describe('Track B27: walks that keep finding no way from one spot stop the build (the bot seems stuck)', () => {
  // the Realm: a body the world model put in the air in a cave failed 765 walks from the same spot in 33 minutes;
  // every section planned again from there skipped its cells, 1 816 in all, until a fetch round stopped the build
  const floor = (): BuildSpec => ({ kind: 'file', label: 'f', places: Array.from({ length: 25 }, (_, i) => ({ pos: { x: 10 + (i % 5), y: F, z: (i / 5) | 0 }, name: 'stone' })) });
  const stuckJob = (moveAfter?: number, reason = 'unreachable') => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ stone: 64 }), { x: 0.5, y: F, z: 0.5 });
    let walks = 0;
    const deps = (): RunnerDeps => ({
      ...bot.deps(),
      // no walk gets anywhere and none moves the body (`moveAfter`: from that walk on, they all do)
      goto: (g) => {
        walks++;
        if (moveAfter !== undefined && walks > moveAfter) return bot.deps().goto(g, {});
        return Promise.resolve({ ok: false, reason });
      },
    });
    const jd: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
    };
    return { job: new BuildJob(floor(), { x: 10, y: F, z: 0 }, jd, { max: 4096 }), walks: () => walks, bot };
  };

  it('stopped with a plain line and an alert, the cells left to do (before: the job ended `done` with nothing placed)', async () => {
    const { job, walks } = stuckJob();
    const end = await job.run();
    expect(end).toMatchObject({ state: 'stopped', alert: true });
    expect(end.state === 'stopped' && end.reason).toMatch(/^I seem to be stuck at 0 -60 0: \d+ walks in a row from there found no way.*; the cells stay to do: move me \(or reconnect me\) and !build resume$/);
    expect(job.stats.placed).toBe(0);
    expect(job.stats.skipped).toEqual([]);
    expect(job.stats.stuckStops).toBe(1);
    // (Track B34: the 8 walks of any length, and before them a short way tried once from the spot by each plan's runner)
    expect(walks()).toBe(10);
  });

  it('walks the server kept moving back (`corrected`) count the same', async () => {
    const { job, walks } = stuckJob(undefined, 'corrected: the server kept moving the bot back');
    const end = await job.run();
    expect(end).toMatchObject({ state: 'stopped', alert: true });
    expect(job.stats.skipped).toEqual([]);
    expect(walks()).toBe(10); // (Track B34: 8 and the 2 short ways, as above)
  });

  it('a walk that gets somewhere starts the count again: the build goes on and is done', async () => {
    const { job } = stuckJob(STUCK_WALKS - 1);
    expect(await job.run()).toEqual({ state: 'done' });
    expect(job.stats.placed).toBe(25);
  });
});

describe('Track B27: a shulker box left standing over the bot is walked to before its break', () => {
  it('8 blocks over the feet: a walk first (before: no walk, the break said `unreachable` at once)', async () => {
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [item('undyed_shulker_box', 1)], raws: [nbt(Array.from({ length: 27 }, () => ({ name: 'dirt', count: 64 })))] } }, inv: [] });
    h.settings.set('throwawayMin', '0');
    await h.logistics.scan(() => false);
    h.fail.digInterrupt = true;
    await h.logistics.withdraw(() => false, { item: resolveBringItem('dirt', ['dirt']), want: 10 });
    const k = [...h.logistics.boxes.standing][0]!;
    const [x, y, z] = k.split(',').map(Number) as [number, number, number];
    h.setPos({ x: x + 0.5, y: y - 8, z: z + 0.5 });
    h.calls.length = 0;
    await h.logistics.boxes.recover(() => false);
    expect(h.calls.filter((c) => c.startsWith('goto'))).toHaveLength(1);
    expect(h.logistics.boxes.standing.size).toBe(0);
  });
});

describe('Track B27: a park’s trip home ends at the chest the park opens first', () => {
  const rec = (x: number, contents: Record<string, number>, free: number): ChestRecord => ({ x, y: F, z: 0, kind: 'chest', size: 27, free, stacks: 27 - free, contents, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1 });
  const records = [rec(0, {}, 27), rec(30, { gray_terracotta: 256 }, 23), rec(-20, { cobblestone: 64 }, 26)];
  const here = { x: 80.5, y: F, z: 0.5 };

  it('the stacks go where the unload’s rules put them: a compass to the empty chest, terracotta to its own', () => {
    expect(parkFirst([{ slot: 0, name: 'compass', count: 1 }], records, here)).toEqual({ x: 0, y: F, z: 0 });
    expect(parkFirst([{ slot: 0, name: 'gray_terracotta', count: 64 }], records, here)).toEqual({ x: 30, y: F, z: 0 });
  });

  it('none: no chest read, or nothing to park', () => {
    expect(parkFirst([{ slot: 0, name: 'compass', count: 1 }], [], here)).toBeUndefined();
    expect(parkFirst([], records, here)).toBeUndefined();
  });
});

describe('Track B27: a round gets the scaffold’s throwaway blocks out of the base, never in it', () => {
  const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
  // 12 cobblestone carried (the reserve is 16), 49 scaffold blocks, 64 white terracotta asked (home holds 640), a
  // compass of no use to the bill (dead weight a round parks at home first), 10 free slots
  const roundStep = (inBase: boolean | undefined, terracotta = true, swords = 23) => {
    const inv = new FakeInventory({ cobblestone: 12, dirt: 20, compass: 1 });
    const slots = [st('cobblestone', 12), st('dirt', 20), st('compass', 1), ...Array.from({ length: swords }, (_, i) => st(`netherite_sword_${i}`, 1))];
    const home = new Map(terracotta ? [['white_terracotta', 640]] : []);
    const c = new BuildController({ inventory: inv, throwawayMin: () => 16, slots: () => slots, bill: () => ({ recipes, chain: {}, furnaceNear: () => false, home: () => new Map(home) }) } as unknown as BuildHost);
    const b = c.billFor({ materials: { cobblestone: 4, ...(terracotta ? { white_terracotta: 64 } : {}) }, scaffoldPeak: 49 });
    const kit = (n: string) => n.startsWith('netherite_');
    return nextFetchStep(b, { slots, recipes, round: true, asked: [terracotta ? 'white_terracotta' : 'cobblestone'], park: true, kit, homeLoose: home, ...(inBase === undefined ? {} : { inBase }) });
  };

  it('at the site: the get first, before the trip home (before: the park at home, then the get there)', () => {
    expect(roundStep(undefined).kind).toBe('park');
    expect(roundStep(false)).toEqual({ kind: 'run', command: 'get cobblestone 21' });
  });

  it('in the base: no get of them (every block there is protected); the round goes on with the rest', () => {
    const s = roundStep(true);
    expect(s.kind === 'run' && s.command.startsWith('get ')).toBe(false);
    expect(s.kind).toBe('park');
  });

  it('in the base with only the scaffold short: the round is done (the next, at the site, mines them)', () => {
    expect(roundStep(true, false, 5)).toEqual({ kind: 'done' });
    expect(roundStep(false, false, 5)).toEqual({ kind: 'run', command: 'get cobblestone 21' });
    // (short of room it parks at home as before, and gets none there)
    expect(roundStep(true, false)).toMatchObject({ kind: 'park' });
  });
});

describe('Track B27: a build material home is out of is got out of the base, or the round stops for it in the base', () => {
  const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
  // dirt is a colour of the art (69 short, none carried, none at home), white terracotta comes from home, a compass of
  // no use to the bill (dead weight a round parks at home first), 10 free slots
  const roundStep = (inBase: boolean | undefined, terracotta = true) => {
    const inv = new FakeInventory({ cobblestone: 64, compass: 1 });
    const slots = [st('cobblestone', 64), st('compass', 1), ...Array.from({ length: 23 }, (_, i) => st(`netherite_sword_${i}`, 1))];
    const home = new Map(terracotta ? [['white_terracotta', 640]] : []);
    const c = new BuildController({ inventory: inv, throwawayMin: () => 16, slots: () => slots, bill: () => ({ recipes, chain: {}, furnaceNear: () => false, home: () => new Map(home) }), homeChests: () => 3 } as unknown as BuildHost);
    const b = c.billFor({ materials: { dirt: 69, ...(terracotta ? { white_terracotta: 64 } : {}) }, scaffoldPeak: 0 });
    const kit = (n: string) => n.startsWith('netherite_');
    return nextFetchStep(b, { slots, recipes, round: true, asked: ['dirt'], park: true, kit, homeLoose: home, ...(inBase === undefined ? {} : { inBase }) });
  };

  it('at the site: the get of the asked kind first, before the trip home (before: the park at home, then `!get dirt 69` there)', () => {
    expect(roundStep(undefined).kind).toBe('park');
    expect(roundStep(false)).toEqual({ kind: 'run', command: 'get dirt 69' });
  });

  it('in the base: no get; the park and the take first, then a stop that says home is out of it (before: `!get dirt 69` at home, `changed nothing`)', () => {
    expect(roundStep(true).kind).toBe('park');
    expect(roundStep(true, false)).toEqual({ kind: 'stuck', why: `cannot get 69 dirt (${HOME_OUT}; ${BASE_OUT})`, base: [{ item: 'dirt', n: 69 }] });
  });

  it('the stop says what the build still needs of it (baseOut)', () => {
    const fake = { jobRun: { job: { needAhead: () => new Map([['dirt', 422]]) } }, h: { inventory: { count: () => 0 }, boxed: () => 0 } };
    const baseOut = (BuildController.prototype as unknown as { baseOut: (this: unknown, why: string, base: unknown) => string }).baseOut;
    expect(baseOut.call(fake, `cannot get 69 dirt (${HOME_OUT}; ${BASE_OUT})`, [{ item: 'dirt', n: 69 }])).toBe(`cannot get 69 dirt (${HOME_OUT}; ${BASE_OUT}); the build still needs 422 dirt: put it in a home chest and !build resume`);
  });

  it('a start’s fetch (no round) in the base: the same stop, no get; out of it the get as before', () => {
    const inv = new FakeInventory({ cobblestone: 64 });
    const slots = [st('cobblestone', 64)];
    const c = new BuildController({ inventory: inv, throwawayMin: () => 16, slots: () => slots, bill: () => ({ recipes, chain: {}, furnaceNear: () => false, home: () => new Map() }), homeChests: () => 3 } as unknown as BuildHost);
    const b = c.billFor({ materials: { dirt: 69 }, scaffoldPeak: 0 });
    expect(nextFetchStep(b, { slots, recipes, park: true, inBase: true })).toMatchObject({ kind: 'stuck', base: [{ item: 'dirt', n: 69 }] });
    expect(nextFetchStep(b, { slots, recipes, park: true, inBase: false })).toEqual({ kind: 'run', command: 'get dirt 69' });
  });
});
