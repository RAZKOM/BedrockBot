// Track RF10: round 9's faults outside the flight (the Realm, 2026-12-09) and the mend watcher's notes. F2 (the walk home
// after a fight cut by the walk to the orbs and never taken up again), F1 (`!status` says what is left of a walk), F4 (a
// home junk throw carried again by the next walk; the pickup lines), W5 (one rule for the walk to a fight's drops and to
// its orbs; the junk that walk picks up goes the junk way), W6 (a hold a far hostile cut at once is no hold), W7 (the
// mend chore and the home chore's chest reading). On fakes.
import { describe, expect, it } from 'vitest';
import { nowLine, statusNow } from '../../src/chat/commands-nav.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import { Avoidance, THROWN_AVOID_R, THROWN_WEIGHT } from '../../src/skills/nav/avoidance.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import { pickupLevel, throwAway, throwDirection, THROW_AWAY_R, type ThrowAwayDeps } from '../../src/skills/inventory/thrown.ts';
import type { GearInventory } from '../../src/skills/survival/mend.ts';
import { ENCH_MENDING, maxDurability } from '../../src/skills/survival/tools.ts';
import { HOLD_CUT_TICKS, MendHand, type MendHandDeps } from '../../src/tasks/mend-hand.ts';
import { dropsThreat, nearHostile, type HoldThreatDeps } from '../../src/tasks/mend-threat.ts';
import { GotoProcess } from '../../src/tasks/process/goto.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessStatus } from '../../src/tasks/process/manager.ts';
import { MendChore, MendJob, type MendChoreDeps, type MendJobDeps } from '../../src/tasks/process/mend.ts';
import { HomeChore, type HomeRunner } from '../../src/tasks/process/unload.ts';
import { PveController } from '../../src/tasks/pve.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './skills/pve-fakes.ts';

const tool = (name: string, left: number, mending = true): ItemStack => ({ name, count: 1, damage: maxDurability(name)! - left, ...(mending ? { enchants: [{ id: ENCH_MENDING, lvl: 1 }] } : {}) }) as ItemStack;
const invOf = (slots: (ItemStack | null)[], selected = 0): GearInventory & { slots: (ItemStack | null)[]; selected: number } => ({
  slots: Array.from({ length: 36 }, (_, i) => slots[i] ?? null),
  selected,
  window: () => undefined,
});
const orb = (id: number, x: number): EntityInfo => ({ runtimeId: BigInt(id), type: 'minecraft:xp_orb', pos: { x, y: 0, z: 0 } }) as EntityInfo;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

/**
 * A hand over a fake inventory and a fake body: orbs lie 5 off (no pickup until the walk to them); `onWait` runs at every
 * tick waited (a walk home starting, a phantom's line). `body`: what holds the body now (`free`, `home`, `job`).
 */
function handRig(o: { body?: () => 'free' | 'home' | 'job'; threat?: (tick: number) => { why: string } | undefined; pick?: boolean; afterWalk?: () => Promise<void> } = {}) {
  const inv = invOf([tool('diamond_sword', 1561, false), tool('elytra', 100)]);
  const ents = new Map<bigint, EntityInfo>();
  const log: string[] = [];
  const walks: Vec3[] = [];
  const home = { paused: 0, resumed: 0, order: [] as string[] };
  let ticks = 0;
  const body = o.body ?? (() => 'free');
  const d: MendHandDeps = {
    inventory: inv,
    select: (s) => {
      inv.selected = s;
    },
    swap: () => Promise.resolve({ ok: true }),
    entities: () => ents,
    position: () => ({ x: 0, y: 0, z: 0 }),
    walkTo: (p) => {
      walks.push(p);
      home.order.push('walk');
      return Promise.resolve(true);
    },
    threat: () => o.threat?.(ticks),
    handFree: () => body() === 'free',
    homeWalk: () => body() === 'home',
    pauseHome: () => {
      home.paused++;
      home.order.push('pause');
    },
    resumeHome: () => {
      home.resumed++;
      home.order.push('resume');
    },
    ...(o.afterWalk ? { afterWalk: o.afterWalk } : {}),
    settings: () => ({ on: true, toolWearLimit: 10, mendAt: 10 }),
    waitTicks: (n) => {
      ticks += n;
      // the orbs come once the body walked to them: each mends the held piece
      if ((o.pick ?? true) && walks.length > 0 && ents.size > 0) {
        ents.clear();
        const h = inv.slots[inv.selected];
        if (h?.name === 'elytra') inv.slots[inv.selected] = { ...h, damage: Math.max(0, (h.damage ?? 0) - 6) };
      }
      return Promise.resolve();
    },
    log: { info: (m: string) => log.push(m), warn: (m: string) => log.push(m), error: (m: string) => log.push(m), debug: () => undefined },
  };
  const hand = new MendHand(d);
  for (let i = 0; i < 3; i++) ents.set(BigInt(i), orb(i, 5));
  return { hand, inv, ents, log, walks, home, ticks: () => ticks };
}

describe('Track RF10 F2: a walk home the walk to the orbs would cut is stopped for it and started again after', () => {
  it('the live case: the hold starts with the hand free, the walk home after the fight starts during it: stopped before the walk to the orbs, started again after the hold', async () => {
    let walkingHome = false;
    const r = handRig({ body: () => (walkingHome ? 'home' : 'free') });
    r.hand.tick();
    walkingHome = true; // `guard: returning home` 20 ms after the kill, the hold already running
    await settle();
    expect(r.walks.length).toBe(1);
    expect(r.home.order).toEqual(['pause', 'walk', 'resume']);
    expect(r.log).toContain('mend: the orbs of the fight first, then home');
    expect(r.inv.slots[1]?.damage).toBeLessThan(332);
  });

  it('another job holds the body (a command, the kit): no walk to the orbs (it would cut that work), said why; nothing resumed', async () => {
    let job = false;
    const r = handRig({ body: () => (job ? 'job' : 'free'), pick: false });
    r.hand.tick();
    job = true;
    await settle();
    expect(r.walks).toEqual([]);
    expect(r.home).toMatchObject({ paused: 0, resumed: 0 });
    expect(r.log.some((l) => /^mend: no walk to the orbs 5\.0 blocks off: the body is busy$/.test(l))).toBe(true);
  });

  it('a walk home is stopped every time the walk to the orbs would cut it (once a walk at the hold start, again at the walk)', async () => {
    let walkingHome = true;
    const r = handRig({ body: () => (walkingHome ? 'home' : 'free') });
    r.hand.tick(); // the watcher's own stop at the hold's start (fightOrbs)
    await settle();
    expect(r.home).toMatchObject({ paused: 1, resumed: 1 });
    // the walk home again (the one started again: the watcher does not stop it at a hold's start)...
    r.walks.length = 0; // (the rig's orbs come once the body walked to them)
    for (let i = 0; i < 3; i++) r.ents.set(BigInt(10 + i), orb(10 + i, 5));
    walkingHome = false;
    r.hand.tick(); // ...a hold with the hand free a moment
    walkingHome = true;
    await settle();
    // ...and its walk to the orbs stops it once more, and starts it again
    expect(r.home).toMatchObject({ paused: 2, resumed: 2 });
  });
});

describe('Track RF10 W6: a hold a hostile cut at once is no hold', () => {
  it(`a far phantom's line ends the hold within ${HOLD_CUT_TICKS} ticks, nothing mended: not counted, not quiet; a longer one is a hold that mended nothing (Track XP1, W3: not counted either)`, async () => {
    const r = handRig({ pick: false, threat: (t) => (t >= 3 ? { why: 'a phantom 24 blocks off flying, with a line on me' } : undefined) });
    const res = await r.hand.catchOrbs('orbs');
    expect(res.why).toBe('hostile');
    expect(r.hand.stats.holds).toBe(0);
    expect(r.hand.stats.skipped.cut).toBe(1);
    expect(r.log.some((l) => /^mend: no hold of the elytra for orbs \(ended: a hostile \(a phantom 24 blocks off flying, with a line on me\) after \d ticks\)$/.test(l))).toBe(true);
    const long = handRig({ pick: false, threat: (t) => (t >= 15 ? { why: 'a zombie 9 blocks off with a clear way to me (10 path blocks)' } : undefined) });
    const longRes = await long.hand.catchOrbs('orbs');
    expect(long.hand.stats.holds).toBe(0);
    expect(long.hand.stats.skipped.nothing).toBe(1);
    expect(longRes.why).toBe('hostile');
  });
});

describe('Track RF10 W5: the junk the walk to the orbs picked up goes the junk way; one rule for the walk to the drops', () => {
  it("after a hold that walked, the body still the watcher's: afterWalk runs, before the walk home starts again; no walk, none", async () => {
    let walkingHome = false;
    const seq: string[] = [];
    const r = handRig({
      body: () => (walkingHome ? 'home' : 'free'),
      afterWalk: () => {
        seq.push(`junk after ${r.home.resumed} resumes`);
        return Promise.resolve();
      },
    });
    r.hand.tick();
    walkingHome = true;
    await settle();
    expect(r.home.order).toEqual(['pause', 'walk', 'resume']);
    expect(seq).toEqual(['junk after 0 resumes']);
    // a hold that made no walk (the orbs at the feet): nothing
    const none: string[] = [];
    const n = handRig({ afterWalk: () => (none.push('junk'), Promise.resolve()) });
    n.ents.clear();
    n.ents.set(1n, orb(1, 1));
    await n.hand.catchOrbs('orbs');
    expect(none).toEqual([]);
  });

  const threatRig = (ents: EntityInfo[], verdict: (e: EntityInfo) => { ok: boolean; blocks?: number; reason?: string }) => {
    const map = new Map(ents.map((e) => [e.runtimeId, e]));
    const me = { x: 0.5, y: 64, z: 0.5 };
    const mobs = new MobTracker({ on: () => () => undefined }, { entities: () => map, selfRuntimeId: () => 0n, selfPos: () => me });
    const d: HoldThreatDeps = { entities: () => map, mobs, grid: () => undefined, path: () => ({ lookup: (e) => verdict(e) as never, peek: () => undefined }) };
    return { d, me };
  };
  it('dropsThreat: a drowned in a lake within 16 with no way to the bot: no threat (the old rule: a hostile within 16); a zombie with a way: one', () => {
    const killed = mob(7n, 'minecraft:zombie', { x: 3.5, y: 64, z: 0.5 });
    const drowned = mob(8n, 'minecraft:drowned', { x: 12.5, y: 62, z: 4.5 });
    const a = threatRig([killed, drowned], () => ({ ok: false, reason: 'no path' }));
    expect(nearHostile(a.d, a.me, 16)).toMatch(/^a (zombie|drowned)/);
    expect(dropsThreat(a.d, a.me, killed, 200, 16)).toBeUndefined();
    const z = mob(9n, 'minecraft:zombie', { x: 10.5, y: 64, z: 0.5 });
    const b = threatRig([killed, z], (e) => (e.runtimeId === 9n ? { ok: true, blocks: 11 } : { ok: false, reason: 'no path' }));
    expect(dropsThreat(b.d, b.me, killed, 200, 16)?.why).toMatch(/^a zombie 10 blocks off with a clear way to me/);
    // the killed one alone (its death animation): no threat
    const c = threatRig([killed], () => ({ ok: true, blocks: 3 }));
    expect(dropsThreat(c.d, c.me, killed, 200, 16)).toBeUndefined();
  });

  it('the guard collects the drops by that rule when it is wired (a drowned 14 off that cannot reach: before, no collect at all)', async () => {
    const run = async (blocked: boolean | undefined): Promise<number> => {
      const src = new FakeSource();
      const loop = new FakeLoop();
      let collects = 0;
      const mover = Object.assign(new FakeMover(), {
        collect: () => {
          collects++;
          return Promise.resolve({ ok: true });
        },
      });
      const ents = new Map<bigint, EntityInfo>();
      const pve = new PveController({ source: src, world: { entities: ents, inventory: new Inventory(() => null, () => 1n), self: { runtimeId: 1n, health: 20 } }, loop, skills: mover, home: () => ({ x: 0, y: -60, z: 0 }), shelter: () => undefined, inactive: () => false, options: { guard: { on: true, radius: 16 } } });
      pve.settings.set('mobReflex', false);
      if (blocked !== undefined) pve.dropsBlocked = () => blocked;
      src.emit('start_game', { entity_id: -42n });
      src.emit('set_health', { health: 20 });
      ents.set(7n, mob(7n, 'minecraft:zombie', { x: 0.5, y: -60, z: 10.5 }));
      ents.set(8n, mob(8n, 'minecraft:drowned', { x: 0.5, y: -63, z: 22.5 })); // 14 from where the zombie fell, outside the guard's radius
      loop.step(6);
      loop.pos = { x: 0.5, y: -60, z: 8.5 };
      src.emit('entity_event', { runtime_entity_id: 7n, event_id: 'death_animation', data: 0 });
      loop.step(1);
      await new Promise<void>((r) => setImmediate(r));
      return collects;
    };
    expect(await run(undefined)).toBe(0); // the strict rule unwired: a hostile within 16
    expect(await run(false)).toBe(1);
    expect(await run(true)).toBe(0);
  });

  it('throwPickedJunk: the junk the inventory gained since the snapshot is thrown, said with where it was picked up', async () => {
    const NAMES: Record<number, string> = { 1: 'diamond_sword', 3: 'rotten_flesh', 4: 'coal' };
    const inventory = new Inventory((i) => (i.network_id === 0 ? null : { name: NAMES[i.network_id]!, networkId: i.network_id, count: i.count, metadata: 0 }), () => 1n);
    const put = (slot: number, id: number, n: number): void => inventory.handleInventorySlot({ window_id: 0, slot, item: { network_id: id, count: n, metadata: 0, has_stack_id: false, block_runtime_id: 0 } });
    put(0, 1, 1);
    const loop = Object.assign(new FakeLoop(), { waitTicks: (): Promise<void> => Promise.resolve() });
    const lines: string[] = [];
    const pve = new PveController({ source: new FakeSource(), world: { entities: new Map(), inventory, self: { runtimeId: 1n, health: 20 } }, loop, skills: new FakeMover(), home: () => undefined, shelter: () => undefined, inactive: () => false, options: {}, log: { info: (m: string) => lines.push(m), warn: () => undefined, error: () => undefined, debug: () => undefined } } as never);
    const before = pve.junkSnapshot();
    put(2, 3, 2); // the walk to the orbs went over the kill's rotten flesh
    put(3, 4, 1); // and a coal (kept)
    const thrown: { name: string; count: number }[][] = [];
    pve.junkThrow = (orders) => {
      thrown.push(orders);
      for (const o of orders) for (let s = 0; s < 36; s++) if (inventory.slots[s]?.name === o.name) put(s, 0, 0);
      return Promise.resolve();
    };
    await pve.throwPickedJunk(before, 'on the walk to the orbs');
    expect(thrown).toEqual([[{ name: 'rotten_flesh', count: 2 }]]);
    expect(inventory.slots[3]?.name).toBe('coal');
    expect(lines).toContain('pve: picked up junk on the walk to the orbs (2 rotten_flesh): throwing it away');
  });
});

describe('Track RF10 F1: `!status` says what is left of a walk, as `!status all` does', () => {
  it('a walk with a plan: the label, the blocks of its way left and the ETA; before a plan, the label alone', () => {
    const path = Array.from({ length: 11 }, (_, i) => ({ x: i, feet: 64, z: 0 }));
    const nav: { busy: boolean; active?: unknown; lastReport?: undefined } = { busy: true, active: { goal: { type: 'block', p: { x: 10, y: 64, z: 0 } }, path, passedAbs: -1 } };
    const mover = { goto: () => new Promise<never>(() => undefined), cancel: () => undefined, nav };
    const pm = new ProcessManager();
    const p = pm.add(new GotoProcess({ goal: { type: 'block', p: { x: 10, y: 64, z: 0 } }, label: 'walking to rc2', mover, position: () => ({ x: 0.5, y: 64, z: 0.5 }) }));
    const now = statusNow({ processes: pm, position: () => ({ x: 0.5, y: 64, z: 0.5 }), waypoints: () => [] });
    expect(now.doing?.line).toMatch(/^walking to rc2, 10 blocks of walk left, eta \d+ s$/);
    // `!status all` (the stack's line) says the same blocks
    expect(pm.stack()[0]?.line).toBe('walking to rc2, 10 blocks of walk left');
    nav.active = undefined;
    expect(nowLine(p)).toBe('walking to rc2');
  });
  it('a process with no walk keeps its behaviour; one with no behaviour its status line', () => {
    class Plain extends BaseProcess {
      readonly name = 'plain';
      readonly kind = 'user' as const;
      get priority(): number {
        return PRIORITY.user;
      }
      protected run(): void {}
      protected halt(): void {}
      status(): ProcessStatus {
        return { line: 'plain: 3 of 5' };
      }
    }
    expect(nowLine(new Plain())).toBe('plain: 3 of 5');
    const b = Object.assign(new Plain(), { behaviour: () => 'mining iron' });
    expect(nowLine(b)).toBe('mining iron');
  });
});

describe('Track RF10 F4: a home junk throw is not walked over by the next walk; the pickup lines', () => {
  it('the planner: a cell on an own throw costs THROWN_WEIGHT times what it did (any detour of about 30 blocks a cell wins)', () => {
    const a = new Avoidance({ entities: () => new Map(), throws: () => [{ x: 0.5, y: 64, z: 0.5 }], mobRadius: () => 0, spawnerRadius: () => 0 });
    const f = a.costFn()!;
    const one = 8 + 12 * (THROWN_AVOID_R + 1 - 0);
    expect(f(0, 64, 0)).toBeCloseTo(THROWN_WEIGHT * one, 5);
    expect(f(0, 64, 0)).toBeGreaterThan(100);
    expect(f(5, 64, 0)).toBe(0);
    // the planner worker rebuilds it from the sources: the weight rides along
    expect((f as { avoidance?: { sources: { weight?: number }[] } }).avoidance?.sources[0]?.weight).toBe(THROWN_WEIGHT);
  });

  it('the throw lands away from where the bot walks next, however far (home 18 off): the far side, not towards it', () => {
    const open = (): boolean => false;
    const feet = { x: 0.5, y: 64, z: 0.5 };
    const dir = throwDirection(open, feet, [], { x: 18, y: 64, z: 0 })!;
    expect(dir.x).toBeLessThan(0); // home is east: the throw goes west
    // without a next place: any free direction (the axes first)
    expect(throwDirection(open, feet, [])).toEqual({ x: 1, z: 0 });
  });

  it('the walk out of reach keeps to the side of where the bot walks next (no farther from it than the bot stood), else anywhere', async () => {
    const goals: NavGoal[] = [];
    const ents = new Map<bigint, EntityInfo>();
    const ids: bigint[] = [];
    let first = true;
    const deps: ThrowAwayDeps = {
      position: () => ({ x: 0.5, y: 64, z: 0.5 }),
      solidAt: () => false,
      lookAt: () => Promise.resolve(),
      waitTicks: () => Promise.resolve(),
      drop: () => {
        ents.set(5n, { runtimeId: 5n, type: 'minecraft:item', pos: { x: -2, y: 64, z: 0.5 }, item: { name: 'rotten_flesh', count: 9 } } as EntityInfo);
        ids.push(5n);
        return Promise.resolve({ ok: true, dropped: 9 });
      },
      thrown: () => ({ list: () => [...ids], markAway: () => undefined }) as never,
      entities: () => ents,
      goto: (g) => {
        goals.push(g);
        const ok = !first;
        first = false;
        return Promise.resolve(ok ? { ok: true } : { ok: false, reason: 'unreachable' });
      },
      goesTo: () => ({ x: 18, y: 64, z: 0 }),
    };
    const r = await throwAway(deps);
    expect(r.away).toBe('ok');
    expect(goals[0]).toMatchObject({ type: 'runAway', r: THROW_AWAY_R, tether: { x: 18.5, z: 0.5 } });
    expect((goals[0] as { tether: { r: number } }).tether.r).toBeCloseTo(18 + 1, 5);
    expect(goals[1]).toMatchObject({ type: 'runAway', r: THROW_AWAY_R });
    expect((goals[1] as { tether?: unknown }).tether).toBeUndefined();
  });

  it('pickup lines: an own throw back is told at info whatever runs; a pickup on a walk too; a collect or a mine at debug', () => {
    expect(pickupLevel(true, false, 'goto')).toBe('info');
    expect(pickupLevel(true, true, 'mine')).toBe('info');
    expect(pickupLevel(false, false, 'goto')).toBe('info');
    expect(pickupLevel(false, false, undefined)).toBe('info');
    expect(pickupLevel(false, true, undefined)).toBe('debug');
    expect(pickupLevel(false, false, 'mine')).toBe('debug');
    expect(pickupLevel(false, false, 'build')).toBe('debug');
  });
});

describe('Track RF10 W7: the mend chore asks for a source before it takes the body, waits for another chore, and a cut chest reading goes on', () => {
  const piece = { name: 'netherite_pickaxe', slot: 1, where: 'carried' as const, left: 1197, max: 2031, mending: true, aside: false };
  const choreRig = (o: { source: boolean; active?: unknown }) => {
    const jobs: MendJob[] = [];
    const lines: string[] = [];
    const d: MendChoreDeps = {
      processes: { userProcesses: () => [], ...(o.active ? { active: o.active as never } : {}) },
      settings: { get: () => true },
      isDay: () => true,
      home: () => ({ x: 0, y: 64, z: 0 }),
      position: () => ({ x: 3, y: 64, z: 0 }),
      threat: () => undefined,
      pieces: () => [piece as never],
      busy: () => false,
      job: (c) => {
        const jd: MendJobDeps = {
          pieces: () => [piece as never],
          hand: { want: undefined, job: false },
          furnaces: () => (o.source ? [{ x: 1, y: 64, z: 0 }] : []),
          collect: () => Promise.resolve(0),
          carried: () => new Map(),
          rawFood: () => 0,
          fuelItems: () => 0,
          home: () => new Map([['raw_iron', 16]]),
          withdraw: () => Promise.resolve(0),
          ore: () => undefined,
          run: () => Promise.resolve(undefined),
          now: () => 0,
        };
        const j = new MendJob(jd, undefined, 10, c);
        jobs.push(j);
        return j;
      },
      cancel: () => undefined,
      now: () => 0,
      log: { info: (m) => lines.push(m), warn: (m) => lines.push(m) },
    };
    return { chore: new MendChore(d), jobs, lines };
  };

  it('no source at hand (raw iron at home, no fuel): the body is not taken; the reason kept for `!mend status`, said once', () => {
    const r = choreRig({ source: false });
    expect(r.chore.wants()).toBe(false);
    expect(r.chore.running).toBe(false);
    expect(r.chore.lastWhy).toMatch(/^no source of experience: needs fuel/);
    expect(r.lines.filter((l) => l.includes('not now: no source of experience')).length).toBe(1);
    const ok = choreRig({ source: true });
    expect(ok.chore.wants()).toBe(true);
  });

  it('another chore at work (the home chore reading the chests) keeps the body; an idle one does not', () => {
    const busy = { name: 'home-chore', kind: 'auto', priority: PRIORITY.chore, done: false } as never;
    expect(choreRig({ source: true, active: busy }).chore.wants()).toBe(false);
    const idle = { name: 'night', kind: 'auto', priority: PRIORITY.night, done: false, idle: () => true } as never;
    expect(choreRig({ source: true, active: idle }).chore.wants()).toBe(true);
  });

  it('the home chore: a chest reading another chore cut goes on when the body is free again, also once the next look would start none', async () => {
    const calls: string[] = [];
    let release: ((cut: boolean) => void) | undefined;
    const runner: HomeRunner = {
      unload: () => Promise.reject(new Error('no unload here')),
      scan: (c) => {
        calls.push('scan');
        return new Promise((r) => {
          release = () => r(c() ? { ok: false, reason: 'interrupted', found: 0, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 1 } : { ok: true, found: 1, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 1 });
        });
      },
      cancel: () => {
        calls.push('cancel');
        release?.(true);
      },
    };
    let t = 0;
    let seen = true;
    const chore = new HomeChore({ runner, atHome: () => true, homeSeen: () => (seen ? { seen: true } : { seen: false, why: 'a column not in view', settling: false }), idle: () => true, autoUnload: () => false, load: () => ({ stacks: 0, fullBoxes: 0 }), known: () => 2, now: () => t });
    class Other extends BaseProcess {
      readonly name = 'mend';
      readonly kind = 'auto' as const;
      want = false;
      get priority(): number {
        return PRIORITY.chore;
      }
      override wants(): boolean {
        return this.want;
      }
      protected run(): void {}
      protected halt(): void {}
      status(): ProcessStatus {
        return { line: 'mend chore' };
      }
      end(): void {
        this.want = false;
        this.yieldControl();
      }
    }
    const pm = new ProcessManager();
    pm.add(chore);
    const other = pm.add(new Other());
    t = 2000;
    pm.tick();
    expect(calls).toEqual(['scan']);
    other.want = true; // a newer chore of the same rank takes the body
    pm.tick();
    expect(calls).toEqual(['scan', 'cancel']);
    await settle();
    seen = false; // what would start a new reading now says none (the columns round home are not all in view)
    t = 5000;
    other.end();
    pm.tick();
    expect(calls).toEqual(['scan', 'cancel', 'scan']);
  });
});
