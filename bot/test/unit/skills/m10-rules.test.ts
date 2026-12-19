// docs/dev/pve.md "after the flight", decision 0079 addendum: the guard tests for this track's rules.
import { describe, expect, it, vi } from 'vitest';
import { BACK_HOME_ARM, backHomeBlock, guardWalksHome, HOME_SHOT_WAIT_MS, homeShooterWait, JOB_HOME_AT, JOB_HOME_IDLE_MS, JOB_HOME_MAX, jobHomeAt, PLACING_JOBS, PveController, PVE_RULES_DEFAULT } from '../../../src/tasks/pve.ts';
import { BaseProcess, PRIORITY, STOP_QUIET_MS } from '../../../src/tasks/process/manager.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { EntityInfo, Vec3 } from '../../../src/world/types.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './pve-fakes.ts';

const F = -60;

function controller(health: number, home: Vec3 | undefined) {
  const src = new FakeSource();
  const loop = new FakeLoop();
  const ents = new Map<bigint, EntityInfo>();
  const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
  const self = { runtimeId: 1n, health, food: 20 };
  const pve = new PveController({ source: src, world: { entities: ents, inventory: new Inventory(() => null, () => 1n), self }, loop, skills: mover, home: () => home, shelter: () => undefined, inactive: () => false, options: { guard: { on: true, radius: 16 } } });
  src.emit('start_game', { entity_id: -42n });
  src.emit('set_health', { health });
  pve.settings.set('mobReflex', false);
  return { src, loop, ents, pve, mover, self };
}

const homeWalks = (m: FakeMover): number => m.gotos.filter((g) => (g.goal.type as string) === 'block' && (g.goal as unknown as { p: Vec3 }).p.x === 0 && (g.goal as unknown as { p: Vec3 }).p.z === 0).length;

/**
 * A flight from a pillager that starts at `start` with home at 0 0; the flight then ends at `out` (the minute is up) with
 * whatever `after` leaves in the world, and the loop runs on a second.
 */
function flightThenIdle(on: boolean, start: Vec3, out: Vec3, after: (ents: Map<bigint, EntityInfo>) => void) {
  const s = controller(20, { x: 0, y: F, z: 0 });
  s.pve.rules.backHome = on;
  s.loop.pos = start;
  s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: start.x + 9, y: F, z: start.z }));
  s.pve.setGuard({ on: true, radius: 16 });
  s.loop.step(30);
  expect(s.pve.processes.active?.name).toBe('flee');
  s.loop.pos = out;
  s.ents.delete(8n);
  after(s.ents);
  const t = performance.now();
  const spy = vi.spyOn(performance, 'now').mockReturnValue(t + 61_000); // past FLEE_MAX_MS: the flight gives up
  s.loop.step(6);
  spy.mockReturnValue(t + 64_000);
  s.loop.step(30);
  spy.mockRestore();
  return s;
}

describe('home ahead of a following archer (followHome)', () => {
  it('is off by default; on, the flight runs home with the pillager behind and closes the doors on the way; off, no home leg while it follows', () => {
    expect(PVE_RULES_DEFAULT.followHome).toBe(false);
    for (const on of [false, true]) {
      const s = controller(20, { x: 0, y: F, z: 0 });
      s.pve.rules.followHome = on;
      s.loop.pos = { x: 30.5, y: F, z: 0.5 };
      s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: 42.5, y: F, z: 1.5 }));
      s.pve.setGuard({ on: true, radius: 16 });
      s.loop.step(30);
      expect(s.pve.processes.active?.name).toBe('flee');
      const t = performance.now();
      const spy = vi.spyOn(performance, 'now');
      for (const dt of [3000, 6000, 9000]) {
        spy.mockReturnValue(t + dt);
        s.mover.finish({ ok: false, reason: 'interrupted' });
        s.loop.step(10);
      }
      spy.mockRestore();
      const i = s.mover.gotos.findIndex((g) => (g.goal.type as string) === 'block');
      if (!on) expect(i).toBe(-1);
      else {
        expect(i).toBeGreaterThanOrEqual(0);
        expect(s.mover.gotoOpts[i]?.closeDoors).toBe(true);
      }
      s.pve.dispose();
    }
  });

  it('not with the pillager between the bot and home', () => {
    expect(
      ((): boolean => {
        const s = controller(20, { x: 0, y: F, z: 0 });
        s.pve.rules.followHome = true;
        s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: 18.5, y: F, z: 1.5 }));
        const r = s.pve.homeAhead({ x: 30.5, y: F, z: 0.5 }, { x: 0, y: F, z: 0 });
        s.pve.dispose();
        return r;
      })(),
    ).toBe(false);
    const s = controller(20, { x: 0, y: F, z: 0 });
    expect(s.pve.homeAhead({ x: 30.5, y: F, z: 0.5 }, { x: 0, y: F, z: 0 })).toBe(false); // no archer known: nothing to be ahead of
    s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: 42.5, y: F, z: 1.5 }));
    expect(s.pve.homeAhead({ x: 30.5, y: F, z: 0.5 }, { x: 0, y: F, z: 0 })).toBe(true);
    s.pve.dispose();
  });

  it('guard does not chase an archer with a fist (on); off, it does', () => {
    for (const on of [false, true]) {
      const s = controller(20, { x: 0, y: F, z: 0 });
      s.pve.rules.followHome = on;
      s.pve.rules.bareArcher = false; // the archer out of the flight's reach: only guard looks at it
      s.loop.pos = { x: 0.5, y: F, z: 0.5 };
      s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: 10.5, y: F, z: 0.5 }));
      s.pve.setGuard({ on: true, radius: 16 });
      s.loop.step(10);
      expect(s.pve.processes.active?.name === 'guard').toBe(!on);
      s.pve.dispose();
    }
  });
});

describe('home again after a flight (backHome)', () => {
  it('backHomeBlock: a melee mob within 24 of the bot, an archer or a witch within 16 of it, of home or of the way, else clear', () => {
    const clear = { melee: 0, shooter: false, homeShot: false, wayShot: false };
    expect(backHomeBlock(clear)).toBeUndefined();
    expect(backHomeBlock({ ...clear, melee: 1 })).toMatch(/hostile within 24/);
    expect(backHomeBlock({ ...clear, shooter: true })).toMatch(/within 16$/);
    expect(backHomeBlock({ ...clear, homeShot: true })).toMatch(/of home/);
    expect(backHomeBlock({ ...clear, wayShot: true })).toMatch(/way home/);
  });

  it('is on by default; on, a flight from near home that ends with nothing near walks home; off, the bot stays out', () => {
    expect(PVE_RULES_DEFAULT.backHome).toBe(true);
    for (const on of [false, true]) {
      const s = flightThenIdle(on, { x: 6.5, y: F, z: 0.5 }, { x: 80.5, y: F, z: 0.5 }, () => undefined);
      expect(homeWalks(s.mover)).toBe(on ? 1 : 0);
      if (on) expect(s.pve.processes.active?.name).toBe('home');
      s.pve.dispose();
    }
  });

  it('waits while an archer stands near home, and walks once it is gone', () => {
    const s = flightThenIdle(true, { x: 6.5, y: F, z: 0.5 }, { x: 80.5, y: F, z: 0.5 }, (ents) => ents.set(9n, mob(9n, 'minecraft:skeleton', { x: 5.5, y: F, z: 3.5 })));
    expect(homeWalks(s.mover)).toBe(0);
    s.ents.delete(9n);
    s.loop.step(20);
    // gone while 75 off: remembered at its last place for SHOOTER_MEMORY_MS (it may only be out of the server's range)
    expect(homeWalks(s.mover)).toBe(0);
    const spy = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 130_000);
    s.loop.step(20);
    spy.mockRestore();
    expect(homeWalks(s.mover)).toBe(1);
    s.pve.dispose();
  });

  it('waits while a hostile is within 24 of the bot (seen or not)', () => {
    const s = flightThenIdle(true, { x: 6.5, y: F, z: 0.5 }, { x: 80.5, y: F, z: 0.5 }, (ents) => ents.set(9n, mob(9n, 'minecraft:zombie', { x: 100.5, y: F, z: 0.5 })));
    expect(homeWalks(s.mover)).toBe(0);
    s.pve.dispose();
  });

  it(`a flight that starts more than ${BACK_HOME_ARM} from home does not arm it`, () => {
    const start = { x: BACK_HOME_ARM + 10.5, y: F, z: 0.5 };
    const s = flightThenIdle(true, start, { x: 150.5, y: F, z: 0.5 }, () => undefined);
    expect(homeWalks(s.mover)).toBe(0);
    s.pve.dispose();
  });

  it('an archer 20 off to the side of the way does not hold the walk', () => {
    const s = flightThenIdle(true, { x: 6.5, y: F, z: 0.5 }, { x: 80.5, y: F, z: 0.5 }, (ents) => ents.set(9n, mob(9n, 'minecraft:skeleton', { x: 70.5, y: F, z: 20.5 })));
    expect(homeWalks(s.mover)).toBe(1);
    s.pve.dispose();
  });

  it('a flight that starts on the home point arms it (its start is not "home again"); a skeleton 30 off and away from the way does not hold the walk', () => {
    const s = controller(20, { x: 0, y: F, z: 0 });
    s.pve.rules.backHome = true;
    s.loop.pos = { x: 0.5, y: F, z: 0.5 };
    s.ents.set(8n, mob(8n, 'minecraft:skeleton', { x: 7.5, y: F, z: 0.5 }));
    s.pve.setGuard({ on: true, radius: 16 });
    s.loop.step(30);
    expect(s.pve.processes.active?.name).toBe('flee');
    expect(s.pve.backHomeArmed).toBeDefined();
    s.loop.pos = { x: 57.5, y: F, z: 0.5 };
    s.ents.set(8n, mob(8n, 'minecraft:skeleton', { x: 30.5, y: F, z: 30.5 }));
    const t = performance.now();
    const spy = vi.spyOn(performance, 'now');
    for (let dt = 61_000; dt < 66_000; dt += 500) {
      spy.mockReturnValue(t + dt);
      s.mover.finish({ ok: false, reason: 'interrupted' });
      s.loop.step(10);
    }
    spy.mockRestore();
    expect(s.pve.processes.active?.name).toBe('home');
    expect(s.pve.backHomes).toBe(1);
    s.pve.dispose();
  });

  it('a blade carried: not armed (the kits with a blade are untouched)', () => {
    const s = controller(20, { x: 0, y: F, z: 0 });
    s.pve.rules.backHome = true;
    vi.spyOn(s.pve, 'carriesBlade').mockReturnValue(true);
    s.pve.noteFlightStart({ x: 6.5, y: F, z: 0.5 });
    expect(s.pve.backHomeArmed).toBeUndefined();
    s.pve.dispose();
  });

  it('in the flight: no home leg past an archer that stands on the way home, beyond 24 (on); off, the leg goes home', () => {
    for (const on of [false, true]) {
      const s = controller(20, { x: 0, y: F, z: 0 });
      s.pve.rules.backHome = on;
      s.pve.rules.followRun = false; // its way check (archerNearWay) keeps this leg out too: backHome's own A/B
      s.loop.pos = { x: 6.5, y: F, z: 0.5 };
      s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: 15.5, y: F, z: 0.5 }));
      s.pve.setGuard({ on: true, radius: 16 });
      s.loop.step(30);
      expect(s.pve.processes.active?.name).toBe('flee');
      // 60 out; a skeleton 26 off, between the bot and home
      s.loop.pos = { x: 60.5, y: F, z: 0.5 };
      s.ents.delete(8n);
      s.ents.set(9n, mob(9n, 'minecraft:skeleton', { x: 34.5, y: F, z: 2.5 }));
      const t = performance.now();
      const spy = vi.spyOn(performance, 'now');
      for (const dt of [3000, 6000, 9000]) {
        spy.mockReturnValue(t + dt);
        s.mover.finish({ ok: false, reason: 'interrupted' });
        s.loop.step(10);
      }
      spy.mockRestore();
      expect(homeWalks(s.mover) > 0).toBe(!on);
      s.pve.dispose();
    }
  });

  it('in the flight: no home leg with a pillager beyond 24 of the bot whose way home passes within 24 of it (18 off the way), on or off', () => {
    for (const on of [false, true]) {
      const s = controller(20, { x: 0, y: F, z: 0 });
      s.pve.rules.backHome = on;
      s.loop.pos = { x: 6.5, y: F, z: 0.5 };
      s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: 15.5, y: F, z: 0.5 }));
      s.pve.setGuard({ on: true, radius: 16 });
      s.loop.step(30);
      expect(s.pve.processes.active?.name).toBe('flee');
      // 60 out; the pillager 24.8 from the bot, behind it towards home and 18 off the way (beyond SHOOTER_WAY's 16)
      s.loop.pos = { x: 60.5, y: F, z: 0.5 };
      s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: 43.5, y: F, z: 18.5 }));
      const t = performance.now();
      const spy = vi.spyOn(performance, 'now');
      for (const dt of [3000, 6000, 9000]) {
        spy.mockReturnValue(t + dt);
        s.mover.finish({ ok: false, reason: 'interrupted' });
        s.loop.step(10);
      }
      spy.mockRestore();
      expect(homeWalks(s.mover)).toBe(0);
      s.pve.dispose();
    }
  });

  it('in the flight: the home leg with a pillager beyond 24 whose way home stays beyond 24 of it (off to the side, behind the bot)', () => {
    const s = controller(20, { x: 0, y: F, z: 0 });
    s.pve.rules.backHome = false;
    s.loop.pos = { x: 6.5, y: F, z: 0.5 };
    s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: 15.5, y: F, z: 0.5 }));
    s.pve.setGuard({ on: true, radius: 16 });
    s.loop.step(30);
    // 60 out; the pillager 26 off, beyond the bot (away from home): the way home runs from it
    s.loop.pos = { x: 60.5, y: F, z: 0.5 };
    s.ents.set(8n, mob(8n, 'minecraft:pillager', { x: 70.5, y: F, z: 24.5 }));
    const t = performance.now();
    const spy = vi.spyOn(performance, 'now');
    for (const dt of [3000, 6000, 9000]) {
      spy.mockReturnValue(t + dt);
      s.mover.finish({ ok: false, reason: 'interrupted' });
      s.loop.step(10);
    }
    spy.mockRestore();
    expect(homeWalks(s.mover)).toBeGreaterThan(0);
    s.pve.dispose();
  });

  it('a stop or a death disarms it', () => {
    const s = controller(20, { x: 0, y: F, z: 0 });
    s.pve.rules.backHome = true;
    s.pve.noteFlightStart({ x: 6.5, y: F, z: 0.5 });
    expect(s.pve.backHomeArmed).toBeDefined();
    s.pve.stop();
    expect(s.pve.backHomeArmed).toBeUndefined();
    s.pve.noteFlightStart({ x: 6.5, y: F, z: 0.5 });
    s.pve.onDeath();
    expect(s.pve.backHomeArmed).toBeUndefined();
    s.pve.dispose();
  });
});

// Track RF5 (decision 0011 addendum): on the live world the idle bot was found guarding 57 blocks from home. A guard
// fight walked home only when it ended within the home area, so a chase that ended past it left the bot out; and a job
// from home that ended away left it idle there.
class FakeJob extends BaseProcess {
  readonly kind = 'user' as const;
  readonly priority = PRIORITY.user;
  readonly name: string;
  constructor(name: string) {
    super();
    this.name = name;
  }
  protected run(): void {}
  protected halt(): void {}
  status() {
    return { line: this.name };
  }
  end(): void {
    this.finish();
  }
}

describe('Track RF5: home again after a guard chase and after a job from home', () => {
  it('guardWalksHome: a fight that started in the home area walks back from wherever the chase ended; one started far out does not', () => {
    expect(guardWalksHome({ startedHome: true, homeDist: 40, area: 32 })).toBe(true);
    expect(guardWalksHome({ startedHome: false, homeDist: 40, area: 32 })).toBe(false);
    expect(guardWalksHome({ startedHome: false, homeDist: 20, area: 32 })).toBe(true);
    expect(guardWalksHome({ startedHome: true, homeDist: 1, area: 32 })).toBe(false);
  });

  it('a guard chase from home that ends 40 blocks out walks home', async () => {
    const s = controller(20, { x: 0, y: F, z: 0 });
    s.pve.setGuard({ on: true, radius: 16 });
    s.loop.pos = { x: 0.5, y: F, z: 6.5 };
    s.ents.set(7n, mob(7n, 'minecraft:zombie', { x: 0.5, y: F, z: 16.5 }));
    s.loop.step(5);
    expect(s.pve.behaviour()).toBe('fighting zombie');
    s.loop.pos = { x: 0.5, y: F, z: 40.5 }; // it ran, the bot after it
    s.src.emit('entity_event', { runtime_entity_id: 7n, event_id: 'death_animation', data: 0 });
    s.loop.step(1);
    await new Promise<void>((r) => setImmediate(r));
    await new Promise<void>((r) => setImmediate(r));
    s.ents.delete(7n);
    s.loop.step(5);
    expect(homeWalks(s.mover)).toBe(1);
    expect(s.pve.behaviour()).toBe('returning home');
    s.pve.dispose();
  });

  /** A job added at `start` that ends at `end`, then the loop runs on past the idle time. */
  const jobThenIdle = (name: string, start: Vec3, end: Vec3, opts: { on?: boolean; idleMs?: number } = {}) => {
    const s = controller(20, { x: 0, y: F, z: 0 });
    s.pve.rules.jobHome = opts.on ?? true;
    s.loop.pos = start;
    const job = s.pve.processes.add(new FakeJob(name));
    s.loop.step(40);
    s.loop.pos = end;
    s.loop.step(20);
    job.end();
    s.loop.step(40);
    const t = performance.now();
    const spy = vi.spyOn(performance, 'now').mockReturnValue(t + (opts.idleMs ?? JOB_HOME_IDLE_MS + 1000));
    s.loop.step(40);
    spy.mockRestore();
    return s;
  };

  it(`is on by default; a job started at home that left the bot 50 out walks it home after ${JOB_HOME_IDLE_MS / 1000} s idle; off, it stays`, () => {
    expect(PVE_RULES_DEFAULT.jobHome).toBe(true);
    for (const on of [true, false]) {
      const s = jobThenIdle('mend', { x: 2.5, y: F, z: 0.5 }, { x: 50.5, y: F, z: 0.5 }, { on });
      expect(homeWalks(s.mover)).toBe(on ? 1 : 0);
      if (on) expect(s.pve.behaviour()).toBe('returning home');
      s.pve.dispose();
    }
  });

  it('not before the idle time; not after a placing command (goto, come, follow, fly); not for a job started far out; not within 8 of home; not past JOB_HOME_MAX', () => {
    const early = jobThenIdle('mend', { x: 2.5, y: F, z: 0.5 }, { x: 50.5, y: F, z: 0.5 }, { idleMs: 30_000 });
    expect(homeWalks(early.mover)).toBe(0);
    early.pve.dispose();
    for (const name of PLACING_JOBS) {
      const s = jobThenIdle(name, { x: 2.5, y: F, z: 0.5 }, { x: 50.5, y: F, z: 0.5 });
      expect(homeWalks(s.mover), name).toBe(0);
      s.pve.dispose();
    }
    const far = jobThenIdle('mine', { x: 60.5, y: F, z: 0.5 }, { x: 90.5, y: F, z: 0.5 });
    expect(homeWalks(far.mover)).toBe(0);
    far.pve.dispose();
    const near = jobThenIdle('mine', { x: 2.5, y: F, z: 0.5 }, { x: 6.5, y: F, z: 0.5 });
    expect(homeWalks(near.mover)).toBe(0);
    near.pve.dispose();
    const tooFar = jobThenIdle('build', { x: 2.5, y: F, z: 0.5 }, { x: JOB_HOME_MAX + 20.5, y: F, z: 0.5 });
    expect(homeWalks(tooFar.mover)).toBe(0);
    expect(tooFar.pve.jobHomeArmed).toBeUndefined();
    tooFar.pve.dispose();
  });

  it('waits while a hostile is near the bot and walks once the way is clear', () => {
    const s = jobThenIdle('mend', { x: 2.5, y: F, z: 0.5 }, { x: 50.5, y: F, z: 0.5 }, { idleMs: 30_000 });
    s.pve.setGuard({ on: false });
    s.ents.set(9n, mob(9n, 'minecraft:zombie', { x: 70.5, y: F, z: 0.5 }));
    const t = performance.now();
    const spy = vi.spyOn(performance, 'now').mockReturnValue(t + JOB_HOME_IDLE_MS + 1000);
    s.loop.step(40);
    expect(homeWalks(s.mover)).toBe(0);
    s.ents.delete(9n);
    s.loop.step(40);
    spy.mockRestore();
    expect(homeWalks(s.mover)).toBe(1);
    s.pve.dispose();
  });

  it('Track RF45 (Realm check 42): a zombie 20 off whose path probe found no way to the bot holds no idle walk home; one with a way does (before: any hostile within 24 held it)', () => {
    for (const way of [false, true]) {
      const s = jobThenIdle('get', { x: 2.5, y: F, z: 0.5 }, { x: 50.5, y: F, z: 0.5 }, { idleMs: 30_000 });
      s.pve.setGuard({ on: false });
      s.ents.set(9n, mob(9n, 'minecraft:zombie', { x: 70.5, y: F, z: 0.5 }));
      const probe = vi.spyOn(s.pve.pathReach, 'lookup').mockReturnValue(way ? { ok: true, blocks: 21 } : { ok: false, reason: 'no path' });
      const t = performance.now();
      const spy = vi.spyOn(performance, 'now').mockReturnValue(t + JOB_HOME_IDLE_MS + 1000);
      s.loop.step(40);
      spy.mockRestore();
      probe.mockRestore();
      expect(homeWalks(s.mover), way ? 'a way' : 'no way').toBe(way ? 0 : 1);
      s.pve.dispose();
    }
  });
});

describe('Track RF6 (W1): `!stop` stops the walks home the bot starts by itself', () => {
  it('a job from home stopped by `!stop` 50 out does not walk the idle bot home (jobHome disarmed)', () => {
    const s = controller(20, { x: 0, y: F, z: 0 });
    s.loop.pos = { x: 2.5, y: F, z: 0.5 };
    s.pve.processes.add(new FakeJob('mend'));
    s.loop.step(40);
    s.loop.pos = { x: 50.5, y: F, z: 0.5 };
    s.loop.step(20);
    expect(s.pve.jobHomeArmed?.names).toEqual(['mend']);
    expect(s.pve.stopCommands()).toBe('mend');
    expect(s.pve.jobHomeArmed).toBeUndefined();
    s.loop.step(40);
    const t = performance.now();
    const spy = vi.spyOn(performance, 'now').mockReturnValue(t + JOB_HOME_IDLE_MS + 1000);
    s.loop.step(80);
    spy.mockRestore();
    expect(homeWalks(s.mover)).toBe(0);
    s.pve.dispose();
  });

  it(`a walk home asked for after \`!stop\` (after a guard fight, a chore) waits ${STOP_QUIET_MS / 60_000} min; \`!resume\` or the time ends the wait`, () => {
    for (const end of ['resume', 'time'] as const) {
      const s = controller(20, { x: 0, y: F, z: 0 });
      s.loop.pos = { x: 40.5, y: F, z: 0.5 };
      s.pve.stopCommands();
      void s.pve.returnHome('guard', { timeoutTicks: 2400, ifIdle: true });
      s.loop.step(20);
      expect(homeWalks(s.mover)).toBe(0);
      expect(s.pve.behaviour()).toBe('guarding r=16');
      const t = Date.now();
      const spy = vi.spyOn(Date, 'now').mockReturnValue(t + (end === 'time' ? STOP_QUIET_MS + 1000 : 1000));
      if (end === 'resume') expect(s.pve.processes.unhold()).toBe(true);
      s.loop.step(5);
      spy.mockRestore();
      expect(homeWalks(s.mover), end).toBe(1);
      expect(s.pve.behaviour()).toBe('returning home');
      s.pve.dispose();
    }
  });
});

describe('Track RF7 (F2, W12): the walk home with an archer at home, and the home chests', () => {
  /** A floor at F + 3 over the home area (a room above, the archers in it). */
  const floorGrid = { stand: () => undefined, cls: (_x: number, y: number) => (y === F + 3 ? { boxes: [[0, 0, 0, 1, 1, 1]], top: 1, leaves: false } : undefined) };
  /** A job from home that left the bot 50 out, past its idle time, guard off, with `setup` done first; the loop runs on to `ms`. */
  const idleOut = (setup: (s: ReturnType<typeof controller>) => void, ms = JOB_HOME_IDLE_MS + 1000) => {
    const s = controller(20, { x: 0, y: F, z: 0 });
    s.loop.pos = { x: 2.5, y: F, z: 0.5 };
    const job = s.pve.processes.add(new FakeJob('mend'));
    s.loop.step(40);
    s.loop.pos = { x: 50.5, y: F, z: 0.5 };
    s.pve.setGuard({ on: false });
    job.end();
    s.loop.step(40);
    setup(s);
    const t = performance.now();
    const spy = vi.spyOn(performance, 'now').mockReturnValue(t + ms);
    s.loop.step(40);
    return { s, t, spy };
  };

  it('an archer within 16 of home that a floor shuts off from home and the way holds no walk home (before: 7.5 min on the Realm)', () => {
    for (const floor of [false, true]) {
      const { s, spy } = idleOut((x) => {
        if (floor) (x.mover.nav as { grid?: unknown }).grid = floorGrid;
        x.ents.set(9n, mob(9n, 'minecraft:skeleton', { x: 5.5, y: F + 4, z: 3.5 }));
      });
      spy.mockRestore();
      expect(homeWalks(s.mover), floor ? 'shut off' : 'in sight').toBe(floor ? 1 : 0);
      s.pve.dispose();
    }
  });

  it(`a wait for an archer in sight of home ends after ${HOME_SHOT_WAIT_MS / 60_000} min: the bot stays (disarmed), no walk`, () => {
    const { s, t, spy } = idleOut((x) => x.ents.set(9n, mob(9n, 'minecraft:skeleton', { x: 5.5, y: F, z: 3.5 })));
    expect(homeWalks(s.mover)).toBe(0);
    expect(s.pve.jobHomeArmed).toBeDefined();
    spy.mockReturnValue(t + JOB_HOME_IDLE_MS + 1000 + HOME_SHOT_WAIT_MS - 5000);
    s.loop.step(40);
    expect(s.pve.jobHomeArmed).toBeDefined();
    spy.mockReturnValue(t + JOB_HOME_IDLE_MS + 1000 + HOME_SHOT_WAIT_MS + 1000);
    s.loop.step(40);
    spy.mockRestore();
    expect(s.pve.jobHomeArmed).toBeUndefined();
    expect(homeWalks(s.mover)).toBe(0);
    s.pve.dispose();
  });

  it('homeShooterWait: only the shooter reasons at home or on the way are capped', () => {
    const clear = { melee: 0, shooter: false, homeShot: false, wayShot: false };
    expect(homeShooterWait(backHomeBlock({ ...clear, homeShot: true })!)).toBe(true);
    expect(homeShooterWait(backHomeBlock({ ...clear, wayShot: true })!)).toBe(true);
    expect(homeShooterWait(backHomeBlock({ ...clear, shooter: true })!)).toBe(false);
    expect(homeShooterWait(backHomeBlock({ ...clear, melee: 1 })!)).toBe(false);
  });

  it(`W12: after a chest scan (chests) the bot is home within homeChestRadius; after other jobs within ${JOB_HOME_AT} (RF46: !unload too)`, () => {
    expect(jobHomeAt(['chests'], 16)).toBe(16);
    expect(jobHomeAt(['mend'], 16)).toBe(JOB_HOME_AT);
    expect(jobHomeAt(['chests', 'mend'], 16)).toBe(JOB_HOME_AT);
    expect(jobHomeAt(['chests'], 4)).toBe(JOB_HOME_AT);
    // Track RF46 (Realm check 43): an owner's !unload that ended 23 off home at a field chest left the bot there (a !put
    // to the same chest walked it home); it walks home as other jobs do
    expect(jobHomeAt(['unload'], 16)).toBe(JOB_HOME_AT);
    expect(jobHomeAt(['chests', 'unload'], 32)).toBe(JOB_HOME_AT);
    // a scan that ended 13 out among the chests walks nothing (before: `idle after chests, 13 blocks from home`)
    for (const name of ['chests', 'unload', 'mend']) {
      const s = controller(20, { x: 0, y: F, z: 0 });
      s.loop.pos = { x: 2.5, y: F, z: 0.5 };
      const job = s.pve.processes.add(new FakeJob(name));
      s.loop.step(40);
      s.loop.pos = { x: 13.5, y: F, z: 0.5 };
      job.end();
      s.loop.step(40);
      const spy = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + JOB_HOME_IDLE_MS + 1000);
      s.loop.step(40);
      spy.mockRestore();
      expect(homeWalks(s.mover), name).toBe(name === 'chests' ? 0 : 1);
      s.pve.dispose();
    }
  });
});
