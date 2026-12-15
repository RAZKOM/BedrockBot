// The owners hear of a long job that ended short and of a job that runs without getting anywhere (tasks/job-alerts.ts,
// docs/processes.md "When a long job ends short" and "Working without getting anywhere"): the end line where the job's
// lines go when none of them reached the game; one line to the owners for a job of 10 min or more that ended partly
// done or failed (not for a short one, one a person stopped, a death), never twice to the owner who had its end; the
// work clock (watchdog.ts WorkWatch through ProcessManager.watchWork): at 30 min, again every 30 min, the over line,
// held time not counted and said when the hold itself lasts 30 min, nothing for a job that works.
import { describe, expect, it } from 'vitest';
import { inScope, newScope, type CommandScope } from '../../../src/chat/scope.ts';
import { EventBus } from '../../../src/events/bus.ts';
import type { BotEvent } from '../../../src/events/registry.ts';
import { noteFor } from '../../../src/health/panel/notes.ts';
import { tellOwners } from '../../../src/tasks/danger.ts';
import { endLine, holdText, JOB_SETTLE_MS, JobEnds, longLine, SaidLog, workLine, type Reached } from '../../../src/tasks/job-alerts.ts';
import { BaseProcess, PRIORITY, ProcessManager, type Process, type ProcessKind, type ProcessStatus } from '../../../src/tasks/process/manager.ts';
import { done, failed, partial, stopped, type JobResult } from '../../../src/tasks/process/result.ts';
import { BuildProcess } from '../../../src/tasks/process/build.ts';
import { FarmProcess } from '../../../src/tasks/process/farm.ts';
import { MineProcess } from '../../../src/tasks/process/mine.ts';
import { jobAlertTimes, JOB_LONG_MS, WORK_MS, WORK_REPEAT_MS, WorkWatch, type WorkAlert } from '../../../src/tasks/process/watchdog.ts';

const S = 1000;
const MIN = 60 * S;
const T0 = new Date(2026, 11, 1, 12, 0, 0).getTime();

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

// ---- the end of a job ----------------------------------------------------------------------------------------------

/** A user process whose end the test sets (`end(result)`). */
function proc(name: string): Process & { end(r: JobResult): void } {
  let resolve!: (r: JobResult) => void;
  const outcome = new Promise<JobResult>((r) => (resolve = r));
  const p = {
    name,
    kind: 'user' as const,
    priority: PRIORITY.user,
    done: false,
    outcome,
    wants: () => true,
    start() {},
    resume() {},
    pause() {},
    stop() {},
    status: () => ({ line: `${name} running` }),
    end(r: JobResult) {
      p.done = true;
      resolve(r);
    },
  };
  return p;
}

/** The job ends over a fake list of user processes; what it said, told and emitted. */
function ends(o: { holders?: { name: string; current(): object | undefined; outcome?(j: object): Promise<JobResult> | undefined }[] } = {}) {
  const h = {
    t: T0,
    users: [] as Process[],
    scopes: new Map<Process, CommandScope | undefined>(),
    said: new SaidLog(),
    endLines: [] as { line: string; scope: CommandScope | undefined; topic: string }[],
    tells: [] as { line: string; skip: Reached }[],
    ev: [] as BotEvent[],
  };
  const bus = new EventBus();
  bus.strict = true;
  bus.subscribe((e) => h.ev.push(e));
  const je = new JobEnds({
    users: () => h.users,
    scopeOf: (p) => h.scopes.get(p),
    ...(o.holders ? { holders: o.holders } : {}),
    sayEnd: (line, scope, topic) => h.endLines.push({ line, scope, topic }),
    tell: (line, skip) => h.tells.push({ line, skip }),
    reached: (scopes, since) => h.said.reached(scopes, since),
    bus,
    now: () => h.t,
  });
  const add = (p: Process, scope: CommandScope | undefined): void => {
    h.users.push(p);
    h.scopes.set(p, scope);
  };
  /** The process is over (the manager dropped it). */
  const gone = (p: Process): void => {
    h.users = h.users.filter((x) => x !== p);
  };
  const run = async (ms: number): Promise<void> => {
    for (let i = 0; i < ms / S; i++) {
      h.t += S;
      je.tick(h.t);
      await flush();
    }
  };
  return { h, je, add, gone, run };
}

const steve = (): CommandScope => newScope('chat', '!mine iron_ore 8', T0, { kind: 'player', name: 'Steve' });
const MINE_SHORT = 'got 3 of 8 iron_ore: no more iron_ore known near: explore further, or mine elsewhere';

describe('the end of a job', () => {
  it('a long job that ended partly done: one line to the owners, and job.long; its end line where its lines go when none reached the game', async () => {
    const { h, add, gone, run } = ends();
    const s = steve();
    const p = proc('mine');
    add(p, s);
    await run(12 * MIN);
    p.end(partial(MINE_SHORT, { got: 3, wanted: 8 }));
    gone(p);
    await run(JOB_SETTLE_MS + S);
    // nothing of it reached the game: its end line, at the quiet level, in its command's scope (a whisper to Steve)
    expect(h.endLines).toEqual([{ line: `mine: partly done: ${MINE_SHORT}`, scope: s, topic: 'mine' }]);
    expect(h.tells).toHaveLength(1);
    expect(h.tells[0]!.line).toBe(`mine ended partly done after 12 min: ${MINE_SHORT}`);
    // Steve had the end line: not whispered twice
    expect([...h.tells[0]!.skip.names]).toEqual(['steve']);
    expect(h.ev.map((e) => [e.kind, e.sev])).toEqual([['job.long', 'alert']]);
    expect(h.ev[0]!.data).toMatchObject({ job: 'mine', state: 'partial', durationS: 12 * 60, why: MINE_SHORT });
    // said once
    await run(10 * MIN);
    expect(h.tells).toHaveLength(1);
  });

  it('the job\'s own end line went to the owner who asked: no end line added, no second whisper to them', async () => {
    const { h, add, gone, run } = ends();
    const s = steve();
    const p = proc('mine');
    add(p, s);
    await run(15 * MIN);
    p.end(failed('got 0 of 8 iron_ore: no pickaxe that can mine iron_ore is carried: craft or bring one'));
    gone(p);
    await flush();
    inScope(s, () => h.said.add({ sent: true, to: 'Steve' }, s, h.t)); // the mine's own end line, whispered
    await run(JOB_SETTLE_MS + S);
    expect(h.endLines).toEqual([]);
    expect(h.tells.map((t) => [t.line, [...t.skip.names], t.skip.chat])).toEqual([['mine ended failed after 15 min: got 0 of 8 iron_ore: no pickaxe that can mine iron_ore is carried: craft or bring one', ['steve'], false]]);
  });

  it('short, stopped by a person, by a death or a restart: no line to the owners', async () => {
    const cases: [number, JobResult][] = [
      [5 * MIN, failed('got nothing')],
      [9 * MIN + 50 * S, partial('got 3 of 8')],
      [30 * MIN, stopped('stopped')],
      [30 * MIN, stopped('replaced')],
      [30 * MIN, stopped('death')],
      [30 * MIN, stopped('dispose')],
      [30 * MIN, stopped('brake')],
      [30 * MIN, done()],
    ];
    for (const [ms, r] of cases) {
      const { h, add, gone, run } = ends();
      const p = proc('mine');
      add(p, steve());
      await run(ms);
      p.end(r);
      gone(p);
      await run(JOB_SETTLE_MS + S);
      expect(h.tells, JSON.stringify(r)).toEqual([]);
      expect(h.ev, JSON.stringify(r)).toEqual([]);
      // a cancel says nothing more (the !stop answers); a death or a restart says it itself
      if (r.state === 'cancelled' || r.by === 'death' || r.by === 'restart') expect(h.endLines).toEqual([]);
      else expect(h.endLines).toHaveLength(1);
    }
  });

  it('the watchdog\'s stop of a long job is said as stalled; its own note stays the stall note', async () => {
    const { h, add, gone, run } = ends();
    const p = proc('goto');
    add(p, newScope('panel', '!goto 10 64 3'));
    await run(11 * MIN);
    p.end(stopped('stalled', {}, 'nothing changed for 10 min since 12:01 (walking to 10 64 3): see what holds it up, then run it again'));
    gone(p);
    await run(JOB_SETTLE_MS + S);
    expect(h.tells.map((t) => t.line)).toEqual(['goto stalled after 11 min: nothing changed for 10 min since 12:01 (walking to 10 64 3): see what holds it up, then run it again']);
    expect(h.ev[0]!.data).toMatchObject({ endedBy: 'watchdog' });
    expect(noteFor(h.ev[0]!)).toBeUndefined();
  });

  it('a build is one job over its processes: the rounds, a fetch with no result of its own, the cleanup that ends it', async () => {
    const { h, add, gone, run } = ends();
    const s = newScope('panel', '!build file mapart');
    const sec = proc('build');
    const hold = proc('build-hold');
    add(sec, s);
    add(hold, s);
    await run(8 * MIN);
    sec.end(done('out of white_wool: fetching more', { step: true, got: 212, wanted: 640 }));
    gone(sec);
    const fetch = { ...proc('build'), outcome: undefined } as unknown as Process; // a fetch round hands out no result
    add(fetch, s);
    await run(4 * MIN);
    gone(fetch);
    const clean = proc('build');
    add(clean, s);
    await run(MIN);
    const why = 'stopped at 212 of 640 placed: fetch round 4: take from home: 1 jungle_log: nothing moved';
    clean.end(partial(why, { got: 212, wanted: 640 }));
    gone(clean);
    await run(20 * S);
    gone(hold); // the boxes after the build were picked up
    await run(JOB_SETTLE_MS + S);
    // a panel command's lines go to the chat: the build's own end line is not tagged and reached nobody there
    expect(h.endLines).toEqual([{ line: `build: partly done: ${why}`, scope: s, topic: 'build' }]);
    expect(h.tells.map((t) => [t.line, t.skip.chat])).toEqual([[`build ended partly done after 13 min: ${why}`, true]]);
  });

  it('the processes of no command (a build resumed after a restart) are one job too', async () => {
    const { h, add, gone, run } = ends();
    const p = proc('build');
    add(p, undefined);
    await run(20 * MIN);
    p.end(failed('stopped at 0 of 96 placed: cannot get 16 snow_layer'));
    gone(p);
    await run(JOB_SETTLE_MS + S);
    expect(h.endLines).toEqual([{ line: 'build: failed: stopped at 0 of 96 placed: cannot get 16 snow_layer', scope: undefined, topic: 'build' }]);
    expect(h.tells).toHaveLength(1);
  });

  it('a !get job: its own result over its steps\' processes; its end line is its own', async () => {
    const job = {};
    let cur: object | undefined = job;
    let resolve!: (r: JobResult) => void;
    const outcome = new Promise<JobResult>((r) => (resolve = r));
    const { h, add, gone, run } = ends({ holders: [{ name: 'get', current: () => cur, outcome: () => outcome }] });
    const s = newScope('chat', '!get kit iron', T0, { kind: 'player', name: 'Steve' });
    await run(S);
    const step = proc('gather');
    add(step, s);
    await run(6 * MIN);
    step.end(failed('got 0 of 8 logs: no more trees near')); // a step that failed: the job tried another way
    gone(step);
    await run(6 * MIN); // between steps: no process
    cur = undefined;
    resolve(partial('short of bed'));
    await run(JOB_SETTLE_MS + S);
    expect(h.endLines).toEqual([]);
    expect(h.tells.map((t) => t.line)).toEqual(['get ended partly done after 12 min: short of bed']);
  });

  it('the end line and the long line in words', () => {
    expect(endLine('build', done(undefined, { got: 640, wanted: 640 }))).toBe('build: done (640 of 640)');
    expect(endLine('mine', failed('no pickaxe'))).toBe('mine: failed: no pickaxe');
    expect(longLine('build', partial('stopped at 212 of 640 placed'), 3 * 3600_000 + 12 * MIN)).toBe('build ended partly done after 3 h 12 min: stopped at 212 of 640 placed');
    expect(jobAlertTimes.longMs).toBe(JOB_LONG_MS);
    expect(JOB_LONG_MS).toBe(10 * MIN);
  });

  it('Track RF25: a why that is already the job\'s own end line is said once, not under the head again (RC26: `scan: done: scan: done: ...`)', () => {
    const line = 'scan: done: 3211 of 3211 chunks seen (190 new), no gaps; teleport, 3 stops, 7 s';
    expect(endLine('scan', done(line, { got: 3211, wanted: 3211 }))).toBe(line);
    expect(endLine('scan', partial('scan: partly done: 9 of 12 chunks seen (4 new), 3 gaps left (3 unreachable on foot); walk, 2 stops, 1 min'))).toBe('scan: partly done: 9 of 12 chunks seen (4 new), 3 gaps left (3 unreachable on foot); walk, 2 stops, 1 min');
    expect(endLine('scan', failed('scan failed (the server refused spectator mode): 0 of 9 chunks seen'))).toBe('scan failed (the server refused spectator mode): 0 of 9 chunks seen');
    expect(longLine('scan', partial('scan: partly done: 9 of 12 chunks seen'), 12 * MIN)).toBe('scan ended partly done after 12 min: 9 of 12 chunks seen');
    // a why that only names the job, or another state, keeps the head
    expect(endLine('scan', failed('scan: done is not what happened'))).toBe('scan: failed: scan: done is not what happened');
    expect(endLine('build', partial('build site blocked'))).toBe('build: partly done: build site blocked');
  });

  it('tellOwners: an owner who had it is not whispered again; the chat only when no owner is in the game and it did not have it', () => {
    const said: { line: string; to?: string | undefined; priority?: string | undefined }[] = []; // priority: decision 0164
    const chat = {
      sayKept: (line: string, tag: unknown) => {
        said.push({ line, to: (tag as { to?: string }).to, priority: (tag as { priority?: string }).priority });
        return true;
      },
      roleOf: (s: { name?: string }) => (s.name === 'Steve' || s.name === 'Alex' ? ('owner' as const) : ('guest' as const)),
    };
    expect(tellOwners(chat as never, ['Steve', 'Alex', 'Bob'], 'x', T0, { topic: 'job', skip: new Set(['steve']) })).toEqual(['Alex']);
    expect(said).toEqual([{ line: 'x', to: 'asker', priority: 'alert' }]);
    said.length = 0;
    expect(tellOwners(chat as never, ['Bob'], 'y', T0, { topic: 'job', noChat: true })).toEqual([]);
    expect(said).toEqual([]);
    expect(tellOwners(chat as never, ['Bob'], 'z', T0, { topic: 'job' })).toEqual([]);
    expect(said).toEqual([{ line: 'z', to: undefined, priority: 'alert' }]);
  });

  it('notes: job.long is one note; a long job\'s own process and queue notes give way, a stall keeps its own', () => {
    const ev = (kind: string, data: Record<string, unknown>): BotEvent => ({ id: 1, ts: T0, kind, sev: 'alert', data }) as BotEvent;
    expect(noteFor(ev('job.long', { job: 'build', state: 'partial', durationS: 11_400, why: 'w', text: 'build ended partly done after 3 h 10 min: w' }))).toMatchObject({ key: 'job.long', title: 'job build partly done after 3 h 10 min', line: 'build ended partly done after 3 h 10 min: w' });
    expect(noteFor(ev('job.partial', { job: 'mine', why: 'w', durationS: 900, kind: 'user' }))).toBeUndefined();
    expect(noteFor(ev('job.partial', { job: 'mine', why: 'w', durationS: 500, kind: 'user' }))).toBeDefined();
    expect(noteFor(ev('queue.failed', { id: 4, command: '!mine coal 8', end: 'e', why: 'w', durationS: 900 }))).toBeUndefined();
    expect(noteFor(ev('queue.failed', { id: 4, command: '!mine coal 8', end: 'e', why: 'w', durationS: 900, endedBy: 'disconnect' }))).toBeDefined();
    expect(noteFor(ev('job.failed', { job: 'goto', reason: 'w', durationS: 700, kind: 'user', endedBy: 'watchdog' }))!.title).toBe('job goto stalled');
    expect(noteFor(ev('job.nowork', { job: 'build', held: false, minutes: 45, again: false, text: 't' }))).toMatchObject({ key: 'job.nowork', title: 'job build made no progress for 45 min' });
    expect(noteFor(ev('job.working', { job: 'build', afterS: 3120, text: 't' }))).toMatchObject({ key: 'job.working', title: 'job build is getting on again' });
  });
});

// ---- the work clock --------------------------------------------------------------------------------------------------

/** A user process with no work count (a build's fetch round, a walk); it may wait on purpose. */
class Plain extends BaseProcess {
  readonly name: string;
  readonly kind: ProcessKind;
  prio: number;
  want = true;
  count = 0;
  wait: string | undefined;
  constructor(name = 'build', kind: ProcessKind = 'user', prio: number = PRIORITY.user) {
    super();
    this.name = name;
    this.kind = kind;
    this.prio = prio;
  }
  get priority(): number {
    return this.prio;
  }
  override wants(): boolean {
    return !this.done && this.want;
  }
  protected run(): void {}
  protected halt(): void {}
  waitingFor(): string | undefined {
    return this.wait;
  }
  behaviour(): string {
    return this.name === 'night' ? 'sheltering for the night' : this.name;
  }
  status(): ProcessStatus {
    return { line: `${this.name} wall: ${this.count} / 640 placed` };
  }
  end(): void {
    this.finish();
  }
}

/** A user process with a work count the test moves. */
class Worker extends Plain {
  workSignal(): number {
    return this.count;
  }
}

function work(o: { inactive?: () => boolean } = {}) {
  const h = {
    t: T0,
    alerts: [] as WorkAlert[],
    danger: undefined as string | undefined,
    pm: undefined as unknown as ProcessManager,
    step(ms: number): void {
      for (let s = 0; s < ms; s += S) {
        h.t += S;
        h.pm.tick();
      }
    },
  };
  h.pm = new ProcessManager({ now: () => h.t, inactive: o.inactive ?? (() => false) });
  h.pm.watchWork({ ms: () => WORK_MS, repeatMs: () => WORK_REPEAT_MS, heldBy: () => h.danger, on: (a) => h.alerts.push(a), now: () => h.t });
  return h;
}

describe('the work clock', () => {
  it('a job whose count stands still for 30 min: one line, again every 30 min, one when it moves again; nothing is stopped', () => {
    const h = work();
    const b = inScope(newScope('chat', '!build wall'), () => h.pm.add(new Worker('build')));
    h.step(S); // the first reading
    h.step(WORK_MS - S);
    expect(h.alerts).toEqual([]);
    h.step(S);
    expect(h.alerts.map((a) => [a.kind, a.name, a.ms, a.again, a.line])).toEqual([['stuck', 'build', WORK_MS, false, 'build wall: 0 / 640 placed']]);
    h.step(WORK_REPEAT_MS - S);
    expect(h.alerts).toHaveLength(1);
    h.step(S);
    expect(h.alerts.map((a) => [a.kind, a.ms, a.again])).toEqual([['stuck', WORK_MS, false], ['stuck', WORK_MS + WORK_REPEAT_MS, true]]);
    b.count = 1;
    h.step(S);
    expect(h.alerts.at(-1)).toMatchObject({ kind: 'over', name: 'build' });
    expect(h.alerts.at(-1)!.ms).toBe(WORK_MS + WORK_REPEAT_MS + S);
    h.step(WORK_MS - 2 * S);
    expect(h.alerts).toHaveLength(3);
    expect(b.done).toBe(false);
    expect(h.pm.active).toBe(b);
  });

  it('no line for a job that works', () => {
    const h = work();
    const b = h.pm.add(new Worker('mine'));
    for (let i = 0; i < 18; i++) {
      h.step(25 * MIN);
      b.count++;
    }
    expect(h.alerts).toEqual([]);
  });

  it('held time is not counted; a hold that itself lasts 30 min is said, with what holds it', () => {
    const h = work();
    const b = h.pm.add(new Worker('build'));
    const night = h.pm.add(new Worker('night', 'auto', PRIORITY.night));
    night.want = false;
    h.step(S);
    h.step(20 * MIN);
    night.want = true; // dusk: the night takes the body
    h.step(29 * MIN);
    expect(h.alerts).toEqual([]);
    h.step(MIN);
    expect(h.alerts.map((a) => [a.kind, a.ms, a.heldBy, a.heldDoing])).toEqual([['held', WORK_MS, 'night', 'sheltering for the night']]);
    night.want = false; // morning
    h.step(10 * MIN - S);
    expect(h.alerts).toHaveLength(1);
    h.step(S);
    expect(h.alerts.at(-1)).toMatchObject({ kind: 'stuck', ms: WORK_MS }); // 20 + 10 min running, the night not counted
    b.count++;
    h.step(S);
    expect(h.alerts.at(-1)!.kind).toBe('over');
  });

  it('a short hold says nothing; the danger holds it too; !pause, a wait on purpose and the bot away stand it still', () => {
    let away = false;
    const h = work({ inactive: () => away });
    const b = h.pm.add(new Worker('farm'));
    const flee = h.pm.add(new Worker('flee', 'auto', PRIORITY.flee));
    flee.want = false;
    h.step(S);
    h.step(25 * MIN);
    flee.want = true;
    h.step(5 * MIN);
    flee.want = false;
    h.danger = 'danger';
    h.step(20 * MIN);
    h.danger = undefined;
    h.pm.hold();
    h.step(60 * MIN);
    h.pm.unhold();
    b.wait = 'waiting for the crops to grow';
    h.step(60 * MIN);
    b.wait = undefined;
    away = true;
    h.step(60 * MIN);
    away = false;
    expect(h.alerts).toEqual([]);
    h.step(5 * MIN);
    expect(h.alerts.map((a) => [a.kind, a.ms])).toEqual([['stuck', WORK_MS]]);
    // the danger's own hold, said when it lasts the 30 min
    h.danger = 'danger';
    h.step(WORK_MS);
    expect(h.alerts.at(-1)).toMatchObject({ kind: 'held', heldBy: 'danger' });
  });

  it('the clock is the job\'s: a build between its processes keeps it (a fetch round counts); a newer command stands it still', () => {
    const h = work();
    const s = newScope('chat', '!build file house');
    const a = inScope(s, () => h.pm.add(new Worker('build')));
    a.count = 212;
    h.step(S);
    h.step(10 * MIN);
    a.end();
    const fetch = inScope(s, () => h.pm.add(new Plain('build')));
    h.step(15 * MIN); // the fetch round: nothing placed
    fetch.end();
    const b = inScope(s, () => h.pm.add(new Worker('build')));
    b.count = 212; // the same job's count
    // someone types a walk meanwhile: not the build's time
    const walk = inScope(newScope('chat', '!goto home'), () => h.pm.add(new Plain('goto')));
    h.step(40 * MIN);
    expect(h.alerts).toEqual([]);
    walk.end();
    h.step(5 * MIN - S);
    expect(h.alerts).toEqual([]);
    h.step(S);
    expect(h.alerts.map((x) => [x.kind, x.name, x.ms])).toEqual([['stuck', 'build', WORK_MS]]);
    // the job ended: its clock goes with it (a new build starts from nothing)
    b.end();
    h.step(S);
    const c = h.pm.add(new Worker('build'));
    h.step(WORK_MS - S);
    expect(h.alerts).toHaveLength(1);
    void c;
  });

  it('off at 0; a count that throws is no count', () => {
    const w = new WorkWatch({ ms: () => 0, now: () => T0 });
    const key = {};
    expect(w.observe([{ key, name: 'build', p: { workSignal: () => 1 }, state: 'on', line: '' }])).toEqual([]);
    let t = T0;
    const w2 = new WorkWatch({ ms: () => 2 * S, now: () => t });
    const bad = {
      workSignal: (): number => {
        throw new Error('boom');
      },
    };
    const out: WorkAlert[] = [];
    for (let i = 0; i < 5; i++) {
      t += S;
      out.push(...w2.observe([{ key, name: 'mine', p: bad, state: 'on', line: 'l' }]));
    }
    expect(out.map((a) => a.kind)).toEqual(['stuck']);
  });

  it('the lines in words', () => {
    const base = { name: 'build', again: false, line: 'build wall: 212 / 640 placed, fetch round 4' };
    expect(workLine({ ...base, kind: 'stuck', ms: 45 * MIN }, '300 blocks from home')).toBe(
      'the build has placed nothing for 45 min (300 blocks from home; last: build wall: 212 / 640 placed, fetch round 4): !build status shows more, !build stop stops it',
    );
    expect(workLine({ ...base, kind: 'stuck', ms: 75 * MIN, again: true }, undefined)).toBe('the build still has placed nothing after 1 h 15 min (last: build wall: 212 / 640 placed, fetch round 4): !build status shows more, !build stop stops it');
    expect(workLine({ ...base, kind: 'held', ms: 31 * MIN, heldBy: 'night' }, 'at home')).toBe('the build has placed nothing for 31 min while I shelter for the night (at home): it goes on by itself after that; !build stop stops it');
    expect(workLine({ ...base, kind: 'over', ms: 52 * MIN }, 'at home')).toBe('the build is placing again after 52 min with nothing placed');
    expect(workLine({ ...base, name: 'mine', kind: 'stuck', ms: 30 * MIN }, undefined)).toBe('the mine has mined nothing for 30 min (last: build wall: 212 / 640 placed, fetch round 4): !status shows more, !mine stop stops it');
    expect(holdText('danger', undefined)).toBe('while I am in danger (starving or hurt)');
    expect(holdText('rockets', 'making rockets')).toBe("while I'm busy (making rockets)");
    for (const l of [workLine({ ...base, kind: 'stuck', ms: WORK_MS }, 'at home'), workLine({ ...base, kind: 'held', ms: WORK_MS, heldBy: 'flee' }, 'at home')]) {
      expect(l).not.toMatch(/process|signal|watchdog|section|round \d+ of/);
    }
  });

  it('the processes\' work counts: a build\'s cells placed and replaced, a mine\'s blocks mined, a farm\'s crops harvested', () => {
    const stats = { placed: 3, dug: 5, replaced: 2, scaffoldsPlaced: 1, scaffoldsRemoved: 0, skipped: [], processed: 4, refills: 0, activeMs: 0, retries: 0, walks: 9 };
    const runner = { plan: { spec: { label: 'house' } }, stats, total: 10, busy: false, run: () => new Promise(() => undefined), pause() {}, etaS: () => undefined, rate: () => undefined, detail: () => 'section 2 of 5' };
    const b = new BuildProcess(runner as never);
    expect(b.workSignal()).toBe(5);
    stats.dug++;
    stats.scaffoldsPlaced++; // a scaffold, a dig: no work of the build's
    expect(b.workSignal()).toBe(5);
    const mine = new MineProcess({ stats: { mined: 7 }, names: new Set(['iron_ore']) } as never, { block: 'iron_ore', count: 8 });
    expect(mine.workSignal()).toBe(7);
    const farm = new FarmProcess({ state: 'full', stats: { harvested: 40 } } as never, {} as never);
    expect(farm.workSignal()).toBe(40);
  });
});
