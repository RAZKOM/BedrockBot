// Decision 0152 (docs/processes.md "The watchdog"): a user process in control that gets nowhere for stallMinutes is
// stopped, failed, ended by the watchdog, with what it was doing and since when; its clock stands still while it waits
// on purpose, is pre-empted, held, or the bot is away; each process's own signal and the body's fallback.
import { afterEach, describe, expect, it } from 'vitest';
import { events } from '../../../src/events/bus.ts';
import type { BotEvent } from '../../../src/events/registry.ts';
import { currentScope, inScope, newScope } from '../../../src/chat/scope.ts';
import { BuildProcess } from '../../../src/tasks/process/build.ts';
import { FarmProcess } from '../../../src/tasks/process/farm.ts';
import { FoodProcess } from '../../../src/tasks/process/food.ts';
import { GotoProcess } from '../../../src/tasks/process/goto.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessKind, type ProcessStatus } from '../../../src/tasks/process/manager.ts';
import { stopped, type JobResult } from '../../../src/tasks/process/result.ts';
import { SmeltProcess } from '../../../src/tasks/process/smelt.ts';
import { clockText, spanText, STEP_MAX_MS, Watchdog, type Progress } from '../../../src/tasks/process/watchdog.ts';
import type { Vec3 } from '../../../src/connection/types.ts';

const MIN = 60_000;

/** A process that does nothing by itself; the test sets its signal and its wait. */
class Still extends BaseProcess {
  readonly name: string;
  readonly kind: ProcessKind;
  prio: number;
  want = true;
  signal: Progress | undefined;
  wait: string | undefined;
  readonly result: Promise<string>;
  private resolve!: (v: string) => void;
  readonly outcome: Promise<JobResult>;
  constructor(name = 'goto', kind: ProcessKind = 'user', prio: number = PRIORITY.user) {
    super();
    this.name = name;
    this.kind = kind;
    this.prio = prio;
    this.result = new Promise((r) => (this.resolve = r));
    this.outcome = this.outcomeFrom(this.result, () => ({ state: 'done' as const }));
  }
  get priority(): number {
    return this.prio;
  }
  override wants(): boolean {
    return !this.done && this.want;
  }
  protected run(): void {}
  protected halt(): void {}
  protected override onStopped(): void {
    this.resolve('stopped');
  }
  stallSignal(): Progress | undefined {
    return this.signal;
  }
  waitingFor(): string | undefined {
    return this.wait;
  }
  status(): ProcessStatus {
    return { line: `walking to 10 64 3, 24 blocks left` };
  }
}

/** A manager with a fake clock and body; `step(ms)` moves the clock in ticks of `dt` and ticks the manager. */
function rig(o: { stallMin?: number; inactive?: () => boolean } = {}) {
  const h = {
    t: new Date(2026, 10, 30, 14, 2, 0).getTime(),
    pos: { x: 0.5, y: 64, z: 0.5 } as Vec3 | undefined,
    inv: 0,
    stalls: [] as { name: string; why: string; scope: unknown }[],
    pm: undefined as unknown as ProcessManager,
    step(ms: number, dt = 500): void {
      for (let s = 0; s < ms; s += dt) {
        h.t += dt;
        h.pm.tick();
      }
    },
  };
  h.pm = new ProcessManager({
    stallMs: () => (o.stallMin ?? 10) * MIN,
    body: () => ({ pos: h.pos, inv: h.inv }),
    now: () => h.t,
    inactive: o.inactive ?? (() => false),
    onStall: (p, why) => h.stalls.push({ name: p.name, why, scope: currentScope() }),
  });
  return h;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const seen: BotEvent[] = [];
const off = events.subscribe((e) => {
  if (e.kind.startsWith('job.')) seen.push(e);
});
afterEach(() => {
  seen.length = 0;
});
void off;

describe('the watchdog (decision 0152)', () => {
  it('a process that gets nowhere for stallMinutes is stopped: failed, ended by the watchdog, with what it did and since when', async () => {
    const h = rig();
    const scope = newScope('chat', '!goto 10 64 3');
    const p = inScope(scope, () => h.pm.add(new Still()));
    h.step(10 * MIN - 1000);
    expect(p.done).toBe(false);
    h.step(1500);
    expect(p.done).toBe(true);
    expect(h.pm.has(p)).toBe(false);
    const why = `nothing changed for 10 min since ${clockText(new Date(2026, 10, 30, 14, 2, 0).getTime())} (walking to 10 64 3, 24 blocks left): see what holds it up, then run it again`;
    expect(h.stalls).toEqual([{ name: 'goto', why, scope }]); // said in the command's own scope (the queue keeps it as the job's line)
    expect(await p.outcome).toEqual({ state: 'failed', by: 'watchdog', why });
    const failed = seen.find((e) => e.kind === 'job.failed');
    expect(failed?.data).toMatchObject({ job: 'goto', reason: why, endedBy: 'watchdog', kind: 'user' });
    expect(h.pm.watchRecords().at(-1)).toMatchObject({ name: 'goto', stalled: true, signal: 'body' });
  });

  it('the body a block away or the inventory changing is progress for a process without its own signal', () => {
    const h = rig();
    const p = h.pm.add(new Still());
    h.step(9 * MIN);
    h.pos = { x: 1.6, y: 64, z: 0.5 }; // 1.1 blocks
    h.step(9 * MIN);
    h.inv++;
    h.step(9 * MIN);
    h.pos = { x: 1.9, y: 64, z: 0.9 }; // 0.5 blocks from the last mark: not progress
    h.step(1.5 * MIN);
    expect(p.done).toBe(true);
    expect(h.pm.watchRecords().at(-1)!.longestMs).toBeGreaterThanOrEqual(10 * MIN);
  });

  it('its own signal: a value that changes is progress; with `only`, the body moving and the inventory are not', () => {
    const h = rig();
    const p = h.pm.add(new Still());
    p.signal = { value: '40 52', only: true };
    for (let i = 0; i < 20; i++) {
      h.pos = { x: (i % 2) * 5, y: 64, z: 0 }; // to and fro
      h.inv++;
      h.step(MIN);
    }
    expect(p.done).toBe(true); // stopped after 10 min of going to and fro
    const q = h.pm.add(new Still('build'));
    q.signal = { value: 1 };
    for (let i = 0; i < 30; i++) {
      q.signal = { value: i };
      h.step(MIN);
    }
    expect(q.done).toBe(false);
    // without `only` the body counts beside the signal
    q.signal = { value: 'same' };
    for (let i = 0; i < 30; i++) {
      h.pos = { x: (i % 2) * 5, y: 64, z: 0 };
      h.step(MIN);
    }
    expect(q.done).toBe(false);
  });

  it('waiting on purpose stops the clock; it goes on from where it stood when the wait ends', () => {
    const h = rig();
    const p = h.pm.add(new Still('farm'));
    h.step(6 * MIN);
    p.wait = 'waiting for the crops to grow';
    h.step(60 * MIN);
    expect(p.done).toBe(false);
    p.wait = undefined;
    h.step(3 * MIN);
    expect(p.done).toBe(false);
    h.step(1.5 * MIN);
    expect(p.done).toBe(true);
    expect(h.pm.watchRecords().at(-1)).toMatchObject({ name: 'farm', stalled: true });
    expect(h.pm.watchRecords().at(-1)!.waitedMs).toBeGreaterThanOrEqual(60 * MIN);
  });

  it('a pre-emption, !pause and the bot away (dead, not spawned) stop the clock; what moved meanwhile was not its doing', () => {
    let away = false;
    const h = rig({ inactive: () => away });
    const p = h.pm.add(new Still());
    h.step(8 * MIN);
    // a flee, the night, a fight: the higher one has the body (an auto process is not watched)
    const night = h.pm.add(new Still('night', 'auto', PRIORITY.night));
    h.step(60 * MIN);
    expect(h.pm.active).toBe(night);
    night.want = false;
    h.pm.tick();
    expect(h.pm.active).toBe(p);
    h.step(1.5 * MIN);
    expect(p.done).toBe(false);
    // `!pause`
    h.pm.hold();
    h.step(60 * MIN);
    h.pm.unhold();
    expect(p.done).toBe(false);
    // dead
    away = true;
    h.step(60 * MIN);
    away = false;
    expect(p.done).toBe(false);
    // control came back each time with the clock as it was: 8 + 1.5 min so far
    h.step(0.4 * MIN);
    expect(p.done).toBe(false);
    h.step(0.5 * MIN);
    expect(p.done).toBe(true);
  });

  it('a gap in the ticks is not stall time; stallMinutes 0 never stops; the limit is read live', () => {
    const h = rig();
    const p = h.pm.add(new Still());
    h.pm.tick();
    h.t += 3 * 3600_000; // the machine slept
    h.pm.tick();
    expect(p.done).toBe(false);
    const w = new Watchdog({ stallMs: () => 0, now: () => h.t });
    const q = new Still();
    for (let i = 0; i < 100; i++) {
      h.t += STEP_MAX_MS;
      expect(w.observe(q)).toBeUndefined();
    }
    expect(w.idleMs(q)).toBeGreaterThan(90_000);
    let limit = 60;
    const v = new Watchdog({ stallMs: () => limit * MIN, now: () => h.t });
    v.observe(q);
    for (let i = 0; i < 20 * 60; i++) {
      h.t += 1000;
      v.observe(q);
    }
    limit = 15;
    h.t += 1000;
    expect(v.observe(q)?.why).toMatch(/^nothing changed for 20 min since /);
  });

  it('spanText and the why stay short', () => {
    expect(spanText(45_000)).toBe('45 s');
    expect(spanText(10 * MIN)).toBe('10 min');
    expect(spanText(65 * MIN)).toBe('1 h 5 min');
    expect(spanText(60 * MIN)).toBe('1 h');
    expect(stopped('stalled')).toEqual({ state: 'failed', by: 'watchdog', why: 'stopped: nothing changed for a long time: run it again' });
    expect(stopped('brake', { got: 3, wanted: 8 })).toMatchObject({ state: 'failed', by: 'brake', got: 3, wanted: 8 });
  });
});

describe('the processes\' own signals (decision 0152)', () => {
  it('goto: nearer its goal than ever, in a straight line or along its plan; that alone', () => {
    let pos: Vec3 = { x: 0.5, y: 64, z: 0.5 };
    const nav = { busy: true, active: undefined as unknown };
    const g = new GotoProcess({ goal: { type: 'block', p: { x: 40, y: 64, z: 0 } }, mover: { nav, goto: () => new Promise(() => undefined), cancel() {} } as never, position: () => pos });
    const a = g.stallSignal()!;
    expect(a).toEqual({ value: '40 Infinity', only: true });
    pos = { x: 20.5, y: 64, z: 0.5 };
    expect(g.stallSignal()!.value).toBe('20 Infinity');
    pos = { x: 0.5, y: 64, z: 0.5 }; // back again: no new best
    expect(g.stallSignal()!.value).toBe('20 Infinity');
    // a goal without a place: the fallback
    const s = new GotoProcess({ goal: { type: 'surface' } as never, mover: { nav, goto: () => new Promise(() => undefined), cancel() {} } as never, position: () => pos });
    expect(s.stallSignal()).toBeUndefined();
  });

  it('build: the runner\'s counts and its section line', () => {
    const stats = { placed: 3, dug: 0, replaced: 0, scaffoldsPlaced: 1, scaffoldsRemoved: 0, skipped: [], processed: 4, refills: 0, activeMs: 0, retries: 0, walks: 9 };
    const runner = { plan: { spec: { label: 'house' } }, stats, total: 10, busy: false, run: () => new Promise(() => undefined), pause() {}, etaS: () => undefined, rate: () => undefined, detail: () => 'section 2 of 5' };
    const b = new BuildProcess(runner as never);
    const v1 = b.stallSignal().value;
    stats.walks++; // a walk is not progress
    expect(b.stallSignal().value).toBe(v1);
    stats.placed++;
    expect(b.stallSignal().value).not.toBe(v1);
    expect(b.stallSignal().only).toBeUndefined();
  });

  it('smelt: the cooker\'s count; in the shell by night it waits on purpose', () => {
    const cooker = { phase: 'smelting 8 raw_iron (furnace)' };
    const job = { req: { kind: 'smelt' }, phase: 'smelt', line: () => cooker.phase };
    const s = new SmeltProcess({ cooker } as never, job as never);
    const v = s.stallSignal().value;
    cooker.phase = 'smelting 7 raw_iron (furnace)';
    expect(s.stallSignal().value).not.toBe(v);
    expect(s.waitingFor()).toBeUndefined();
    job.phase = 'open';
    expect(s.waitingFor()).toBe('in the shell until it is safe to open');
  });

  it('farm: the crops growing is a wait, a full inventory is not; food: its line', () => {
    const task = { state: 'waiting', stats: { harvested: 0 } };
    const f = new FarmProcess(task as never, {} as never);
    expect(f.waitingFor()).toBe('waiting for the crops to grow');
    task.state = 'full';
    expect(f.waitingFor()).toBeUndefined();
    let line = 'food 2/8 items (hunting cow)';
    const food = new FoodProcess({ cooker: { phase: 'idle' } } as never, { opts: { hunt: true }, line: () => line } as never);
    expect(food.stallSignal()).toEqual({ value: 'food 2/8 items (hunting cow)' });
    line = 'food 3/8 items (hunting cow)';
    expect(food.stallSignal().value).toBe('food 3/8 items (hunting cow)');
  });

  it('a process\'s signal that throws is the fallback, never a fault of the manager', async () => {
    const h = rig({ stallMin: 1 });
    const p = h.pm.add(new Still());
    p.stallSignal = () => {
      throw new Error('boom');
    };
    p.waitingFor = () => {
      throw new Error('boom');
    };
    h.step(1.1 * MIN);
    expect(p.done).toBe(true);
    await flush();
  });
});
