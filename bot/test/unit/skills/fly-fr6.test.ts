/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track FR6 (the Realm check, round 10): a stop stops the whole trip, in every phase (F1: chat/trip-stop.ts, the
// corridor's legs), a stopped flight puts the chestplate back once it stands (F2), a takeoff refusal says its real
// cause and a cause a few blocks on does not change is walked once, watched, not in legs (F3), an urgent bite is taken
// before the takeoff (F5), and the walk out's line says the spacing it uses (W7).
import { describe, expect, it } from 'vitest';
import { registerFlyCommands } from '../../../src/chat/commands-fly.ts';
import { inScope, newScope } from '../../../src/chat/scope.ts';
import { TripStops, tripOwn } from '../../../src/chat/trip-stop.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import { silentLogger } from '../../../src/log.ts';
import { CorridorExecutor, type CorridorPorts, type StepOutcome } from '../../../src/skills/fly/corridor/executor.ts';
import type { FlightController } from '../../../src/skills/fly/controller.ts';
import { climbCause, takeoffCause, takeoffCauseLine } from '../../../src/skills/fly/glide.ts';
import { legSpacingSaid } from '../../../src/skills/fly/sites.ts';
import type { Goal, SkillResult } from '../../../src/skills/types.ts';
import { parseBlockArgs, type CommandDeps } from '../../../src/tasks/process/deps.ts';
import { FlyProcess, type FlyDeps, type FlyTarget } from '../../../src/tasks/process/fly.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { PveController } from '../../../src/tasks/pve.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';
import { corridorWorld } from './fly-corridor-world.ts';

const FEET = -60;
const item = (name: string, count = 1, damage?: number): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...(damage !== undefined ? { damage } : {}) });
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(f: () => T | undefined, n = 250): Promise<T | undefined> => {
  for (let i = 0; i < n; i++) {
    const v = f();
    if (v !== undefined) return v;
    await tick();
  }
  return undefined;
};

describe('F1: a trip and its stop (chat/trip-stop.ts)', () => {
  it('a stop marks the trip stopped, says what it did and ends the walks it added; a new trip after it is not stopped', async () => {
    const trips = new TripStops();
    const ended: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const seen: boolean[] = [];
    const run = trips.run('home', async () => {
      trips.stage('walking out to open sky to take off');
      tripOwn(() => ended.push('walk'), held);
      await held;
      seen.push(trips.stopped());
    });
    expect(trips.running().map((r) => r.label)).toEqual(['home']);
    expect(trips.stopped()).toBe(false); // (outside the trip)
    expect(trips.stop()).toEqual(['the trip to home (walking out to open sky to take off)']);
    expect(ended).toEqual(['walk']);
    release();
    await run;
    expect(seen).toEqual([true]);
    expect(trips.running()).toEqual([]);
    expect(trips.stop()).toEqual([]);
    await trips.run('Steve', async () => expect(trips.stopped()).toBe(false));
  });

  it('a walk added after the stop is ended at once; a trip inside a trip is the same trip', async () => {
    const trips = new TripStops();
    const ended: string[] = [];
    await trips.run('home', async () => {
      await trips.run('the takeoff site', async () => {
        expect(trips.running()).toHaveLength(1);
        trips.stop();
      });
      tripOwn(() => ended.push('late walk'), new Promise(() => undefined));
      expect(trips.stopped()).toBe(true);
    });
    expect(ended).toEqual(['late walk']);
  });

  it('`!fly stop` (stop flying) ends only the trips that may fly: a plain walk to a block goes on; `!stop` ends it', async () => {
    const trips = new TripStops();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const runs = [
      trips.run('10 64 10', () => held), // a plain walk to a block
      trips.run('home', () => held, { flies: true }), // the trip home, a `!fly`
      trips.run('Steve', async () => {
        trips.mayFly(); // a `!come` that decided a flight
        await held;
      }),
    ];
    expect(trips.stop({ flying: true })).toEqual(['the trip to home', 'the trip to Steve']);
    expect(trips.running().map((r) => r.label)).toEqual(['10 64 10']);
    expect(trips.stop()).toEqual(['the trip to 10 64 10']);
    release();
    await Promise.all(runs);
  });

  it("code run in a command's scope or a process's (chat/scope.ts inScope) is no part of the trip", async () => {
    const trips = new TripStops();
    const owned: string[] = [];
    await trips.run('home', async () => {
      trips.stop();
      inScope(newScope('chat', '!gather'), () => {
        expect(trips.stopped()).toBe(false);
        tripOwn(() => owned.push('chore'), new Promise(() => undefined));
      });
      inScope(undefined, () => expect(trips.stopped()).toBe(false));
    });
    expect(owned).toEqual([]);
  });

  it("`!stop` (PveController.stopCommands) says the trip it stopped when no process ran (base: it said what it was doing, and the trip went on)", () => {
    const fake = {
      tripStop: () => ['the trip to home (walking out to open sky to take off)'],
      processes: { stopUser: () => [], quiet: () => undefined },
      behaviour: () => 'guarding r=16',
    };
    expect(PveController.prototype.stopCommands.call(fake as unknown as PveController)).toBe('the trip to home (walking out to open sky to take off)');
    const busy = { ...fake, processes: { stopUser: () => ['goto'], quiet: () => undefined } };
    expect(PveController.prototype.stopCommands.call(busy as unknown as PveController)).toBe('goto');
  });
});

/**
 * The trips of commands-fly.ts on a fake world: flat ground, a stone slab FEET .. FEET + 6 over |x|, |z| <= 10 with
 * a 2-high tunnel at x = 0 (the bot underground). Every walk is held until the test ends it (`end`).
 */
function tripRig() {
  const solid = (x: number, y: number, z: number): boolean => {
    if (y < -64 || y > 319) return false;
    if (y <= FEET - 1) return true;
    if (Math.abs(x) <= 10 && Math.abs(z) <= 10 && y <= FEET + 6) return !(x === 0 && z >= -2 && z <= 2 && y <= FEET + 1);
    return false;
  };
  const block = (s: boolean) => ({ name: s ? 'stone' : 'air', stateId: 1, states: {}, hardness: s ? 1.5 : 0, solid: s, boxes: [] });
  const slots: (ItemStack | null)[] = [item('firework_rocket', 64), item('elytra', 1, 0), ...Array.from({ length: 34 }, () => null)];
  const inventory = { slots, selected: 0, rawItem: () => undefined, window: (id: number) => (id === 120 ? { slots: [null, null, null, null] } : undefined) };
  const world = { blockAt: (p: Vec3) => block(solid(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))), inventory, entityTracker: {}, self: { health: 20, dimension: 0 }, cache: undefined };
  const loop = { state: { ready: true, pos: { x: 0.5, y: FEET, z: 0.5 }, vel: { x: 0, y: 0, z: 0 }, gliding: false, onGround: true }, waitTicks: () => Promise.resolve() };
  const added: unknown[] = [];
  const said: string[] = [];
  const walks: { goal: Goal; end: (r: SkillResult) => void }[] = [];
  const released: string[] = [];
  const cmds = new Map<string, { name: string; run(ctx: unknown): void }>();
  const pve: Record<string, unknown> = {
    returnHome: () => Promise.resolve({ ok: true }),
    walk: (g: Goal) =>
      new Promise<SkillResult>((res) =>
        walks.push({
          goal: g,
          end: (r) => {
            if (r.ok && g.type === 'block') loop.state.pos = { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 };
            res(r);
          },
        }),
      ),
    come: () => Promise.resolve({ ok: true }),
    playerFeet: (n: string) => (n === 'Steve' ? { x: 0.5, y: FEET, z: 300.5 } : undefined),
    mover: undefined,
    hotbar: undefined,
    tripStocks: [],
  };
  const deps = {
    chat: { register: (c: { name: string; run(ctx: unknown): void }) => void cmds.set(c.name, c), say: (m: string) => said.push(m) },
    task: { name: 'afk', stop: () => {} },
    conn: { queue: () => {} },
    mobility: { loop },
    skills: { nav: {} },
    world,
    // (`own`, Track RF11: the trip's hold on the body; `released`: the holds given back)
    processes: { add: (p: unknown) => added.push(p), find: () => [], stop: () => true, userProcesses: () => [], active: undefined, own: (why: string) => () => void released.push(why) },
    settings: new RuntimeSettings(),
    pve,
    log: silentLogger,
    parseBlock: parseBlockArgs,
    needsWalking: (c: string) => `${c} needs walking`,
  } as unknown as CommandDeps;
  registerFlyCommands(deps);
  const fly = (args: string[]): string[] => {
    const out: string[] = [];
    cmds.get('fly')!.run({ args, sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
    return out;
  };
  return { pve: pve as { come(n: string): Promise<SkillResult>; walk(g: Goal, o?: unknown, label?: string): Promise<SkillResult>; tripStop?: () => string[] }, said, walks, added, fly, released };
}

describe('F1: `!fly stop` and `!stop` stop a trip between its steps (commands-fly.ts)', () => {
  it('`!fly stop` while a `!come` walks out to open sky: it says what it stopped, and nothing starts after the leg (base: `fly: not flying`, then the takeoff)', async () => {
    const r = tripRig();
    const done = r.pve.come('Steve');
    const leg = await waitFor(() => r.walks[0]);
    expect(leg?.goal).toEqual({ type: 'block', p: { x: 0, y: FEET + 7, z: 4 } });
    expect(r.said[0]).toMatch(/walking towards Steve and taking off outside$/);
    expect(r.fly(['stop'])).toEqual(['fly: stopped the trip to Steve (walking out to open sky to take off)']);
    // the trip's hold on the body (Track RF11) is given back at once, before the leg's walk has ended
    expect(r.released).toEqual(['coming to Steve']);
    // the leg's walk came to its end as the stop came (between two steps: no process held the body)
    leg!.end({ ok: true });
    expect(await done).toMatchObject({ ok: false, reason: 'interrupted' });
    await tick(100);
    expect(r.walks).toHaveLength(1);
    expect(r.added.some((p) => p instanceof FlyProcess)).toBe(false);
  });

  it("`!stop`'s trip stop (pve.tripStop) the same: the trip's line, no next step", async () => {
    const r = tripRig();
    const done = r.pve.come('Steve');
    const leg = await waitFor(() => r.walks[0]);
    expect(r.pve.tripStop?.()).toEqual(['the trip to Steve (walking out to open sky to take off)']);
    leg!.end({ ok: true });
    expect(await done).toMatchObject({ ok: false, reason: 'interrupted' });
    await tick(100);
    expect(r.walks).toHaveLength(1);
    expect(r.added.some((p) => p instanceof FlyProcess)).toBe(false);
    // nothing running: nothing said
    expect(r.pve.tripStop?.()).toEqual([]);
    expect(r.fly(['stop'])).toEqual(['fly: not flying']);
  });
});

describe('F1: `!fly stop` leaves a plain walk to a block alone; `!stop` ends it', () => {
  it('a `!goto` 5 blocks off (no flight decided): `!fly stop` says `not flying` and the walk goes on; the trip stop ends it', async () => {
    const r = tripRig();
    const done = r.pve.walk({ type: 'block', p: { x: 0, y: FEET, z: 5 } }, {}, 'walking to 0 -60 5');
    const w = await waitFor(() => r.walks[0]);
    expect(w).toBeDefined();
    expect(r.fly(['stop'])).toEqual(['fly: not flying']);
    expect(r.pve.tripStop?.()).toEqual(['the trip to 0 -60 5']);
    w!.end({ ok: false, reason: 'interrupted' });
    expect(await done).toMatchObject({ ok: false });
  });
});

describe('F1, F3: the corridor and a stop or a walk with no way (executor.ts)', () => {
  const origin = { x: 1000, z: 2000 };
  const rig = (o: { walk: (cell: Vec3, at: Vec3) => StepOutcome; stopped?: () => boolean; legs?: 'walk' | 'all' }) => {
    const w = corridorWorld(origin);
    const walkLeg = { ...w.corridor.legs.at(-1)!, from: w.flyEnd, portals: [] };
    const corridor = o.legs === 'all' ? { ...w.corridor, status: 'found' as const } : { ...w.corridor, status: 'found' as const, legs: [walkLeg] };
    const provider = w.stub([corridor]);
    let pos: Vec3 = o.legs === 'all' ? { x: w.start.x + 0.5, y: w.start.y, z: w.start.z + 0.5 } : { x: w.flyEnd.x + 0.5, y: w.flyEnd.y, z: w.flyEnd.z + 0.5 };
    const walks: Vec3[] = [];
    const skies: Vec3[] = [];
    const ports: CorridorPorts = {
      provider,
      position: () => ({ ...pos }),
      dim: () => 0,
      solid: (x, y, z) => w.solidAt(x, y, z),
      loaded: () => true,
      waitLoaded: () => Promise.resolve(true),
      flySky: (cell) => {
        skies.push(cell);
        pos = { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 };
        return Promise.resolve({ ok: true, at: { ...pos } });
      },
      flyUnder: () => Promise.resolve({ ok: false, reason: 'unused' }),
      walk: (cell) => {
        walks.push(cell);
        const s = o.walk(cell, pos);
        if (s.at) pos = { ...s.at };
        return Promise.resolve(s);
      },
      stopped: o.stopped ?? (() => false),
    };
    return { w, walks, skies, ex: new CorridorExecutor(ports, { underFly: false }) };
  };

  it('a walk leg stopped a block short of its end is stopped, not arrived (base: the leg counted as walked, the next began)', async () => {
    let stopped = false;
    const t = rig({
      walk: (cell) => {
        stopped = true;
        return { ok: false, reason: 'interrupted', at: { x: cell.x + 1.3, y: cell.y, z: cell.z + 0.5 } };
      },
      stopped: () => stopped,
    });
    const r = await t.ex.run(t.w.goal, 'home');
    expect(r).toMatchObject({ ok: false, reason: 'interrupted' });
    expect(t.walks).toHaveLength(1);
  });

  it('... the same with no stop asked of the corridor (a walk interrupted by the owner): never a leg end', async () => {
    const t = rig({ walk: (cell) => ({ ok: false, reason: 'interrupted', at: { x: cell.x + 0.8, y: cell.y, z: cell.z + 0.5 } }) });
    const r = await t.ex.run(t.w.goal, 'home');
    expect(r.ok).toBe(false);
    expect(r.legs.at(-1)).toMatchObject({ ok: false });
  });

  it("a fly leg's walk underground with no way, from the same place: the trip ends after one re-plan (base: 5 re-plans, the same walk each)", async () => {
    const t = rig({ legs: 'all', walk: (_cell, at) => ({ ok: false, reason: 'unreachable', at: { ...at } }) });
    const r = await t.ex.run(t.w.goal, 'home');
    expect(r.ok).toBe(false);
    expect(r.plans).toBe(2);
    expect(t.walks).toHaveLength(1);
    expect(r.reason).toMatch(/failed \(unreachable\), and the plan from here is the same way$/);
  });
});

describe('F3: the takeoff refusal says its cause (glide.ts climbCause, takeoffCause)', () => {
  it('a climb into terrain not loaded is no solid; a solid met in the loaded world is; out of rockets is its own', () => {
    expect(climbCause({ hits: 3, unknownHits: 3, wet: false, end: undefined })).toBe('unloaded');
    expect(climbCause({ hits: 4, unknownHits: 3, wet: false, end: undefined })).toBe('solid');
    expect(climbCause({ hits: 0, wet: true, end: undefined })).toBe('solid');
    expect(climbCause({ hits: 0, unknownHits: 0, wet: false, end: { ok: false, reason: 'no_rockets' } as never })).toBe('rockets');
    expect(climbCause({ hits: 0, wet: false, end: undefined })).toBe('other');
  });

  it('the commoner of the unloaded and rocket causes, when at least as common as a solid; else a solid', () => {
    // the Realm: 11 of 12 headings into terrain not loaded, 1 short of the landing
    expect(takeoffCause({ headings: 12, unloaded: 11, rockets: 1, solid: 0, other: 0 })).toBe('unloaded');
    expect(takeoffCause({ headings: 3, unloaded: 0, rockets: 3, solid: 0, other: 0 })).toBe('rockets');
    expect(takeoffCause({ headings: 8, unloaded: 2, rockets: 0, solid: 6, other: 0 })).toBe('solid');
    expect(takeoffCause({ headings: 0, unloaded: 0, rockets: 0, solid: 0, other: 0 })).toBeUndefined();
  });

  it('the lines: no `walk outside first`, the counts said', () => {
    const t = { headings: 12, unloaded: 11, rockets: 1, solid: 1, other: 0 };
    expect(takeoffCauseLine('unloaded', t, 2)).toBe('fly: no takeoff from here: the climb would go into terrain not loaded yet (11 of 12 headings; 1 meets a solid)');
    expect(takeoffCauseLine('rockets', { headings: 3, unloaded: 0, rockets: 3, solid: 0, other: 0 }, 2)).toBe('fly: no takeoff from here: too few rockets for the climb (2 at hand: it comes down short on 3 of 3 headings)');
  });

  it('W7: the walk out says the spacing its legs use (base: `a takeoff try every 32 blocks`, the legs 5 to 20)', () => {
    expect(legSpacingSaid(32)).toMatch(/^a takeoff try at an open-sky cell \d+ to 32 blocks on, the nearest first under a roof, from \d+ on under open sky$/);
  });
});

/** A FlyProcess with the elytra and 64 rockets on flat open ground (as fly-fr4.test.ts F5). */
function flyRig(o: { hungry?: number; eating?: number; busy?: () => boolean } = {}) {
  const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
  slots[0] = item('firework_rocket', 64);
  const armour: (ItemStack | null)[] = [null, item('elytra'), null, null];
  const inv = { slots, selected: 0, rawItem: () => undefined, window: (id: number) => (id === 120 ? { slots: armour } : undefined), freeSlots: () => [] };
  const calls: string[] = [];
  let hungry = o.hungry ?? 0;
  let eating = 0;
  let land: ((r: unknown) => void) | undefined;
  const controller = {
    active: false,
    flyTo: () => {
      calls.push('flyTo');
      controller.active = true;
      return new Promise((r) => (land = r));
    },
    landNow: () => {
      calls.push('landNow');
      // the landing takes a few ticks, then the flight's report
      setTimeout(() => {
        controller.active = false;
        land?.({ ok: false, reason: 'stopped', ticks: 100, rockets: 1 });
      }, 30);
    },
    status: () => ({ active: controller.active }),
  };
  const deps: FlyDeps = {
    controller: controller as unknown as FlightController,
    kitOps: {
      rocketsToHotbar: async () => ({ ok: true }),
      wearElytra: async () => ({ ok: true }),
      wearChestplate: async () => {
        calls.push('chestplate');
        armour[1] = item('netherite_chestplate');
        return { ok: true };
      },
    } as unknown as FlyDeps['kitOps'],
    inventory: inv,
    memory: () => ({}),
    settings: new RuntimeSettings(),
    position: () => ({ x: 0.5, y: FEET, z: 0.5 }),
    skyTop: () => FEET - 1,
    cell: (_x, y) => y < FEET,
    say: () => undefined,
    hungry: () => hungry > 0,
    eating: () => {
      const now = eating > 0;
      calls.push(now ? 'eating' : hungry > 0 ? 'hungry' : 'not eating');
      return now;
    },
    ...(o.busy ? { kitBusy: o.busy } : {}),
    waitTicks: async (n) => {
      if (eating > 0) eating -= n;
      else if (hungry > 0 && (hungry -= n) <= 0) eating = o.eating ?? 0; // the survival pass starts the bite
      await new Promise((r) => setImmediate(r));
    },
  };
  const target: FlyTarget = { x: 0.5, z: 300.5, top: FEET, half: 1, label: 'the goal' };
  const p = new FlyProcess(target, deps);
  const pm = new ProcessManager();
  pm.add(p);
  pm.tick();
  return { calls, p, pm, armour };
}

describe('F2: a flight stopped in the air puts the chestplate back once it stands (tasks/process/fly.ts)', () => {
  it('`!stop` in the air: the landing, then the chestplate (base: the elytra stayed on, 3 minutes on the Realm)', async () => {
    const r = flyRig();
    await waitFor(() => (r.calls.includes('flyTo') ? true : undefined));
    r.pm.stop(r.p, 'stopped');
    expect(await r.p.result).toMatchObject({ ok: false, reason: 'interrupted' });
    await waitFor(() => (r.calls.includes('chestplate') ? true : undefined));
    expect(r.calls.filter((c) => c === 'landNow' || c === 'chestplate')).toEqual(['landNow', 'chestplate']);
    expect(r.armour[1]?.name).toBe('netherite_chestplate');
  });

  it('replaced by a newer flight (its elytra in use): no chestplate', async () => {
    const r = flyRig({ busy: () => true });
    await waitFor(() => (r.calls.includes('flyTo') ? true : undefined));
    r.pm.stop(r.p, 'replaced');
    await r.p.result;
    await tick(200);
    expect(r.calls).not.toContain('chestplate');
    expect(r.armour[1]?.name).toBe('elytra');
  });
});

describe('F5: an urgent bite is taken before the takeoff (tasks/process/fly.ts prepare)', () => {
  it('food at the urgent level: the takeoff waits for the bite to start and to end (base: the takeoff at once, 25 s in the air at food 6)', async () => {
    const r = flyRig({ hungry: 10, eating: 3 });
    await waitFor(() => (r.calls.includes('flyTo') ? true : undefined));
    expect(r.calls.slice(-5)).toEqual(['eating', 'eating', 'eating', 'not eating', 'flyTo']);
    expect(r.calls).toContain('hungry');
  });

  it('a due bite that never starts (no food the pass takes): the takeoff after URGENT_START_TICKS, not stuck', async () => {
    const r = flyRig({ hungry: 10_000 });
    expect(await waitFor(() => (r.calls.includes('flyTo') ? true : undefined))).toBe(true);
  });

  it('no urgent bite: the takeoff at once', async () => {
    const r = flyRig();
    await waitFor(() => (r.calls.includes('flyTo') ? true : undefined));
    expect(r.calls).toEqual(['not eating', 'flyTo']);
  });
});
