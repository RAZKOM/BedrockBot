// Job events from the process manager (decision 0059, docs/dev/events.md "Jobs"): outcomes from the
// result promise, stops with the manager's reason and the actor, persistent processes ignored.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setActor } from '../../../src/events/actor.ts';
import { events } from '../../../src/events/bus.ts';
import { outcomeOf } from '../../../src/events/jobs.ts';
import type { BotEvent } from '../../../src/events/registry.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessKind, type ProcessStatus } from '../../../src/tasks/process/manager.ts';
import type { JobResult } from '../../../src/tasks/process/result.ts';

class Job extends BaseProcess {
  readonly kind: ProcessKind;
  readonly name: string;
  readonly result: Promise<unknown>;
  resolve!: (v: unknown) => void;
  constructor(name: string, kind: ProcessKind = 'user', opts: { persistent?: boolean } = {}) {
    super();
    this.name = name;
    this.kind = kind;
    this.persistent = opts.persistent ?? false;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
  }
  get priority(): number {
    return this.kind === 'user' ? PRIORITY.user : PRIORITY.home;
  }
  protected run(): void {}
  protected halt(): void {}
  protected override onStopped(): void {
    this.resolve('stopped');
  }
  end(v: unknown): void {
    this.finish();
    this.resolve(v);
  }
  status(): ProcessStatus {
    return { line: `${this.name} line` };
  }
}

/** A process with an outcome (decision 0150) beside its old result. */
class Outcome extends Job {
  readonly outcome: Promise<JobResult>;
  private out!: (r: JobResult) => void;
  constructor(name: string) {
    super(name);
    this.outcome = new Promise((r) => {
      this.out = r;
    });
  }
  override end(v: unknown, r?: JobResult): void {
    super.end(v);
    this.out(r ?? { state: 'done' });
  }
}

/** A process without a result promise. */
class Plain extends Job {
  override readonly result = undefined as unknown as Promise<unknown>;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('job events', () => {
  let seen: BotEvent[];
  beforeEach(() => {
    events.reset();
    events.strict = true;
    seen = [];
    events.subscribe((e) => seen.push(e));
  });
  afterEach(() => {
    events.reset();
  });

  it('outcomeOf classifies the result shapes the processes use (decision 0150: one JobResult)', () => {
    expect(outcomeOf({ ok: true })).toEqual({ state: 'done', why: 'ok' });
    expect(outcomeOf({ ok: true, reason: 'done', killed: 3, want: 3, fights: [] })).toEqual({ state: 'done', why: 'done (killed 3, want 3)' });
    expect(outcomeOf({ ok: false, reason: 'unreachable' })).toMatchObject({ state: 'failed', why: expect.stringMatching(/^no way there was found/) as string });
    expect(outcomeOf({ ok: false, reason: 'interrupted' })).toEqual({ state: 'cancelled', why: 'interrupted' });
    expect(outcomeOf('done')).toEqual({ state: 'done' });
    expect(outcomeOf('none_left')).toMatchObject({ state: 'failed', why: expect.stringMatching(/^none left/) as string });
    expect(outcomeOf('stopped')).toMatchObject({ state: 'cancelled', by: 'owner' });
    expect(outcomeOf({ state: 'cancelled', reason: 'stopped' })).toMatchObject({ state: 'cancelled', by: 'owner' });
    expect(outcomeOf({ state: 'cancelled', reason: 'replaced' })).toMatchObject({ state: 'cancelled', by: 'newer command' });
    expect(outcomeOf({ state: 'failed', reason: 'no blocks' })).toEqual({ state: 'failed', why: 'failed: no blocks' });
    expect(outcomeOf(undefined)).toEqual({ state: 'done' });
    expect(outcomeOf({ withdraw: {}, deliver: undefined })).toEqual({ state: 'done' });
    // a JobResult passes as it is
    expect(outcomeOf({ state: 'partial', why: 'got 3 of 8', got: 3, wanted: 8 })).toEqual({ state: 'partial', why: 'got 3 of 8', got: 3, wanted: 8 });
  });

  it('fact 1 (old code: cancelled): a build stopped by a cannot get is no stop by the owner', () => {
    const r = outcomeOf({ state: 'stopped', reason: 'fetch round 3: cannot get 16 snow_layer (no recipe and !get does not know it)' });
    expect(r.state).toBe('failed');
    expect(r.why).toMatch(/cannot get 16 snow_layer/);
  });

  it('fact 4 (old code: failed): a free-form success line is read by its words, not filed as failed', () => {
    expect(outcomeOf('took 64 stone out of 2 chests at home').state).toBe('done');
    expect(outcomeOf('took nothing out of 1 chest at home (no room)').state).toBe('failed');
  });

  it('started, then finished with the duration; failed with the reason', async () => {
    const m = new ProcessManager();
    const a = m.add(new Job('mine'));
    a.end('done');
    await flush();
    const b = m.add(new Job('goto'));
    b.end({ ok: false, reason: 'no path' });
    await flush();
    expect(seen.map((e) => e.kind)).toEqual(['job.started', 'job.finished', 'job.started', 'job.failed']);
    expect(seen[0]!.data).toEqual({ job: 'mine', kind: 'user', line: 'mine line' });
    expect(seen[1]!.data).toMatchObject({ job: 'mine', result: 'done' });
    expect(seen[3]!.data).toMatchObject({ job: 'goto', reason: 'no path' });
    expect(typeof (seen[3]!.data as { durationS: number }).durationS).toBe('number');
  });

  it('stopped by the manager with its reason and the command actor; the late result does not add a second event', async () => {
    const m = new ProcessManager();
    setActor({ name: 'Steve', source: 'chat', command: 'kill' });
    const a = m.add(new Job('kill'));
    const b = m.add(new Job('kill')); // replaces a
    await flush(); // the actor is gone after the synchronous run
    setActor({ name: 'console', source: 'panel', command: 'stop' });
    m.stopUser();
    await flush();
    const kinds = seen.map((e) => `${e.kind} ${(e.data as { job: string }).job}`);
    expect(kinds).toEqual(['job.started kill', 'job.stopped kill', 'job.started kill', 'job.stopped kill']);
    expect(seen[0]!.data).toMatchObject({ by: 'Steve' });
    expect(seen[1]!.data).toMatchObject({ reason: 'replaced', by: 'Steve' });
    expect(seen[3]!.data).toMatchObject({ reason: 'stopped', by: 'console' });
    expect(a.done && b.done).toBe(true);
  });

  it('persistent processes are not jobs; the home return records home.arrived; a process without a result finishes done', async () => {
    const m = new ProcessManager();
    m.add(new Job('guard', 'auto', { persistent: true }));
    const home = m.add(new Job('home', 'auto'));
    home.end({ ok: true });
    await flush();
    const plain = m.add(new Plain('come'));
    plain.done = true;
    m.tick(); // the manager drops done processes
    await flush();
    expect(seen.map((e) => `${e.kind} ${(e.data as { job?: string }).job ?? ''}`)).toEqual(['job.started home', 'job.finished home', 'home.arrived ', 'job.started come', 'job.finished come']);
    expect(seen[0]!.data).toMatchObject({ kind: 'auto' });
  });

  it('a death drops the user processes: failed, ended by the death (decision 0150: not cancelled)', async () => {
    const m = new ProcessManager();
    m.add(new Job('goto'));
    m.onDeath();
    await flush();
    expect(seen.map((e) => e.kind)).toEqual(['job.started', 'job.failed']);
    expect(seen[1]!.data).toMatchObject({ endedBy: 'death', reason: expect.stringMatching(/died/) as string });
  });

  it('a process with an outcome: partial is job.partial with why and the counts; the outcome decides over the result', async () => {
    const m = new ProcessManager();
    const a = m.add(new Outcome('mine'));
    a.end('done', { state: 'partial', why: 'got 3 of 8 iron_ore: no more known near', got: 3, wanted: 8 });
    await flush();
    expect(seen.map((e) => e.kind)).toEqual(['job.started', 'job.partial']);
    expect(seen[1]!.data).toMatchObject({ job: 'mine', why: 'got 3 of 8 iron_ore: no more known near', got: 3, wanted: 8 });
  });
});
