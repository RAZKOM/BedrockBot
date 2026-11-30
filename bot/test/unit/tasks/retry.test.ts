// Decision 0153 (docs/queue.md "Retries", "Resume", "A typed command cut short"): the retry rules (tasks/retry.ts) and
// the queue that follows them: which ends are tried again and which never, the delays, `try 2 of 3`, a job that goes
// on from what it had done after a restart or a death, the brake counting a job once, askOwner after the tries, the
// counts kept in the file while a job runs, and a typed command a restart or a death cut short.
import { afterEach, describe, expect, it } from 'vitest';
import type { Process } from '../../../src/tasks/process/manager.ts';
import { events } from '../../../src/events/bus.ts';
import type { BotEvent } from '../../../src/events/registry.ts';
import { counted, failed, partial, stopped, type JobResult } from '../../../src/tasks/process/result.ts';
import { currentScope, inScope, newScope, type CommandScope } from '../../../src/chat/scope.ts';
import { Brake } from '../../../src/tasks/brake.ts';
import { GAP_MS, JobQueue, SETTLE_MS, type JobHolder, type QueueData, type QueuePorts } from '../../../src/tasks/queue.ts';
import { PASSING, RETRY_DELAY_MAX_MS, keepsText, resumePlan, retryCause, retryDelayMs, typedNote } from '../../../src/tasks/retry.ts';

describe('the retry rules', () => {
  it('tries again after a restart, a lost connection, a death and a fault that passes', () => {
    expect(retryCause({ state: 'failed', endedBy: 'restart' })).toEqual({ cause: 'restart' });
    expect(retryCause({ state: 'failed', endedBy: 'disconnect', why: 'it took too long' })).toEqual({ cause: 'disconnect' });
    expect(retryCause({ state: 'failed', endedBy: 'death', why: 'the bot died during it: run it again' })).toEqual({ cause: 'death' });
    expect(retryCause({ state: 'partial', endedBy: 'death', why: 'got 3 of 8 iron_ore: the bot died' })).toEqual({ cause: 'death' });
    for (const why of [
      'unloaded: the goal is in unloaded world, walk closer',
      'got 0 of 1: the world past here is not loaded',
      'the box is not loaded (10 64 10)',
      'timed out after 30000 ms waiting for chunks',
      'it took too long',
      'no answer to the craft',
    ]) expect(retryCause({ state: 'failed', why }), why).toEqual({ cause: 'passing' });
    expect(PASSING.length).toBe(2);
  });

  it('never tries again a cancel, the brake, the watchdog, the limit, a refusal, a shortfall or any other failure', () => {
    expect(retryCause({ state: 'done' })).toEqual({ never: 'done' });
    expect(retryCause({ state: 'cancelled', endedBy: 'owner' })).toEqual({ never: 'cancelled' });
    expect(retryCause({ state: 'skipped' })).toEqual({ never: 'skipped' });
    expect(retryCause({ state: 'failed', endedBy: 'brake', why: 'it took too long' })).toEqual({ never: 'brake' });
    expect(retryCause({ state: 'failed', endedBy: 'watchdog' })).toEqual({ never: 'watchdog' });
    expect(retryCause({ state: 'failed', endedBy: 'time limit' })).toEqual({ never: 'time limit' });
    expect(retryCause({ state: 'failed', endedBy: 'newer command' })).toEqual({ never: 'newer command' });
    expect(retryCause({ state: 'failed', end: 'usage: !mine <block> [n]' })).toEqual({ never: 'refusal' });
    expect(retryCause({ state: 'failed', end: 'unknown command !mien; try !help' })).toEqual({ never: 'refusal' });
    expect(retryCause({ state: 'failed', why: 'the bot has no permission for that command' })).toEqual({ never: 'refusal' });
    expect(retryCause({ state: 'partial', why: 'got 8 of 20 iron: only 8 were in the chests I know: put more in a home chest, or !chests scan' })).toEqual({ never: 'shortfall' });
    expect(retryCause({ state: 'partial', why: 'get kit: done; short: bed (it took too long)' })).toEqual({ never: 'shortfall' });
    expect(retryCause({ state: 'failed', why: 'unreachable: no way there' })).toEqual({ never: 'not passing' });
  });

  it('waits 10 s, then 60 s, then longer, at most 10 min', () => {
    expect([1, 2, 3, 4, 9].map(retryDelayMs)).toEqual([10_000, 60_000, 360_000, RETRY_DELAY_MAX_MS, RETRY_DELAY_MAX_MS]);
  });

  it('each kind goes on from what it keeps', () => {
    expect(resumePlan('!goto 1 2 3', '!', 'restart')).toEqual({ line: '!goto 1 2 3' });
    expect(resumePlan('!home go', '!', 'death')).toEqual({ line: '!home go' });
    expect(resumePlan('!home set', '!', 'death')).toMatchObject({ not: expect.stringContaining('!home is not run again') as string });
    expect(resumePlan('!bring iron 20 home', '!', 'disconnect')).toEqual({ line: '!bring iron 20 home' });
    expect(resumePlan('!get kit iron', '!', 'death')).toEqual({ line: '!get kit iron' });
    expect(resumePlan('!chests scan', '!', 'restart')).toEqual({ line: '!chests scan' });
    // mine: the count still wanted; a death drops what it carried; several kinds from the top; all got: finished
    expect(resumePlan('!mine 64 iron_ore', '!', 'restart', { got: 40, wanted: 64 })).toEqual({ line: '!mine 24 iron_ore', base: 40 });
    expect(resumePlan('!mine iron_ore 64', '!', 'passing', { got: 40, wanted: 64 })).toEqual({ line: '!mine 24 iron_ore', base: 40 });
    expect(resumePlan('!mine 64 iron_ore', '!', 'death', { got: 40, wanted: 64 })).toEqual({ line: '!mine 64 iron_ore', base: 0 });
    expect(resumePlan('!mine 8 coal_ore 4 iron_ore', '!', 'restart', { got: 3 })).toEqual({ line: '!mine 8 coal_ore 4 iron_ore' });
    expect(resumePlan('!mine 64 iron_ore', '!', 'restart', { got: 64, wanted: 64 })).toMatchObject({ finished: true });
    expect(resumePlan('!mine diamond_ore', '!', 'restart', { got: 0, wanted: 1 })).toEqual({ line: '!mine diamond_ore', base: 0 });
    // gather into a chest keeps what it put there, a death or not; without a chest the logs carried count
    expect(resumePlan('!gather 64 10 64 -5', '!', 'death', { got: 20, wanted: 64 })).toEqual({ line: '!gather 44 10 64 -5', base: 20 });
    expect(resumePlan('!gather 64', '!', 'restart', { got: 20, wanted: 64 })).toEqual({ line: '!gather 64' });
    // a build goes on with its own progress (and takes over a build that went on by itself)
    expect(resumePlan('!build file hut 10 64 10', '!', 'restart')).toEqual({ line: '!build resume', adopt: 'build' });
    expect(resumePlan('!build status', '!', 'restart')).toHaveProperty('not');
    // the rest may have half done their work
    for (const c of ['!quarry 5 5 5 here', '!tunnel north 20', '!smelt iron 8', '!farm new', '!craft bread']) expect(resumePlan(c, '!', 'restart'), c).toHaveProperty('not');
    expect(keepsText('!mine 64 iron_ore', { line: '!mine 24 iron_ore', base: 40 }, 'restart', { got: 40, wanted: 64 })).toBe('40 of 64 done: going on with !mine 24 iron_ore');
    expect(keepsText('!mine 64 iron_ore', { line: '!mine 64 iron_ore', base: 0 }, 'death', { got: 40, wanted: 64 })).toBe('from the start: what I carried was dropped');
  });

  it('the typed command note says what it was doing and the command that goes on', () => {
    const prog = { got: 40, wanted: 64 };
    expect(typedNote({ command: '!mine 64 iron_ore', cause: 'restart', plan: resumePlan('!mine 64 iron_ore', '!', 'restart', prog), prog })).toBe('before the restart I was running !mine 64 iron_ore (40 of 64 done): !mine 24 iron_ore finishes it');
    expect(typedNote({ command: '!goto 1 2 3', cause: 'death', plan: { line: '!goto 1 2 3' }, prog: {} })).toBe('the death stopped !goto 1 2 3: !goto 1 2 3 runs it again');
    expect(typedNote({ command: '!quarry 5 5 5 here', cause: 'restart', plan: resumePlan('!quarry 5 5 5 here', '!', 'restart'), prog: {} })).toMatch(/^before the restart I was running !quarry 5 5 5 here; !quarry is not run again by itself: it may have half done its work$/);
  });
});

// ---- the queue -----------------------------------------------------------------------------------------------------

interface FakeProc {
  name: string;
  kind: 'user' | 'auto';
  priority: number;
  done: boolean;
  result: Promise<unknown>;
  outcome: Promise<JobResult>;
  got: number;
  wanted: number | undefined;
  end(r: JobResult): void;
  status(): { line: string };
  jobCounts?(): { got: number; wanted: number } | undefined;
}

function proc(name: string, wanted?: number): FakeProc {
  let res!: (v: JobResult) => void;
  const outcome = new Promise<JobResult>((r) => (res = r));
  const p: FakeProc = {
    name,
    kind: 'user',
    priority: 40,
    done: false,
    result: outcome,
    outcome,
    got: 0,
    wanted,
    end(r) {
      p.done = true;
      res(r);
    },
    status: () => ({ line: `${name} ${p.got}/${p.wanted ?? '-'}` }),
  };
  if (wanted !== undefined) p.jobCounts = () => ({ got: p.got, wanted: p.wanted! });
  return p;
}

/** The file as the next start reads it (each start reads it again). */
const file = (d: QueueData | undefined): QueueData => JSON.parse(JSON.stringify(d)) as QueueData;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

interface Rig {
  t: number;
  users: FakeProc[];
  said: string[];
  levels: string[];
  ran: string[];
  ready: boolean;
  online: boolean;
  dead: boolean;
  retryMax: number;
  resumeTyped: boolean;
  saved: QueueData | undefined;
  scopes: Map<FakeProc, CommandScope | undefined>;
  timers: { at: number; fn: () => void }[];
  q: JobQueue;
  start(name: string, wanted?: number): FakeProc;
  later(ms: number, fn: () => void): void;
}

/** A bot with its queue; `commands` maps a command name to what running it does. */
function rig(commands: Record<string, (r: Rig, args: string[]) => void>, saved?: QueueData, o: { retryMax?: number; resumeTyped?: boolean; extra?: Partial<QueuePorts>; t?: number } = {}): Rig {
  const r: Rig = {
    t: o.t ?? 1_000_000,
    users: [],
    said: [],
    levels: [],
    ran: [],
    ready: true,
    online: true,
    dead: false,
    retryMax: o.retryMax ?? 2,
    resumeTyped: o.resumeTyped ?? false,
    saved: undefined,
    scopes: new Map(),
    timers: [],
    q: undefined as unknown as JobQueue,
    start(name, wanted) {
      const p = proc(name, wanted);
      r.users.push(p);
      r.scopes.set(p, currentScope());
      void p.outcome.then(() => {
        r.users = r.users.filter((x) => x !== p);
      });
      return p;
    },
    later(ms, fn) {
      const scope = currentScope();
      r.timers.push({ at: r.t + ms, fn: () => inScope(scope, fn) });
    },
  };
  const holder: JobHolder = { name: 'get', current: () => undefined };
  const ports: QueuePorts = {
    run: (c) => {
      r.ran.push(c);
      const [name, ...args] = c.slice(1).split(' ');
      commands[name!]?.(r, args);
      return true;
    },
    has: (n) => n in commands || ['queue', 'stop'].includes(n),
    userProcesses: () => r.users as unknown as Process[],
    stopProcess: (p) => (p as unknown as FakeProc).end(stopped('stopped')),
    active: () => r.users.at(-1),
    holders: [holder],
    ready: () => r.ready && r.online && !r.dead,
    dead: () => r.online && r.dead,
    online: () => r.online,
    retryMax: () => r.retryMax,
    resumeTyped: () => r.resumeTyped,
    scopeOf: (p) => r.scopes.get(p as unknown as FakeProc),
    say: (m, level) => {
      r.said.push(m);
      r.levels.push(level ?? 'quiet');
    },
    now: () => r.t,
    save: (d) => {
      r.saved = d;
    },
    ...o.extra,
  };
  r.q = new JobQueue(ports, saved);
  return r;
}

async function run(r: Rig, ms: number): Promise<void> {
  for (let s = 0; s < ms; s += 250) {
    r.t += 250;
    for (const x of r.timers.filter((x) => x.at <= r.t)) {
      r.timers.splice(r.timers.indexOf(x), 1);
      x.fn();
    }
    await flush();
    r.q.tick(r.t);
    await flush();
  }
}

/** A walk that arrives after `ms`, or ends with `fail` (a JobResult) then. */
const walk = (ms: number, fail?: JobResult) => (r: Rig): void => {
  const p = r.start('goto');
  r.later(ms, () => {
    if (!p.done) p.end(fail ?? { state: 'done' });
  });
};

/** A mine that mines one block a second up to its count (`stopAt`: it stops there with `end`). */
const mine = (stopAt?: number, end?: (got: number, want: number) => JobResult) => (r: Rig, args: string[]): void => {
  const want = Number(args.find((a) => /^\d+$/.test(a)) ?? 1);
  const p = r.start('mine', want);
  const step = (): void => {
    if (p.done) return;
    if (stopAt !== undefined && p.got >= stopAt && end) return p.end(end(p.got, want));
    p.got++;
    if (p.got >= want) return p.end(counted(p.got, want, 'none left', 'iron_ore'));
    r.later(1000, step);
  };
  r.later(1000, step);
};

const seen: BotEvent[] = [];
const off = events.subscribe((e) => {
  if (e.kind.startsWith('queue.')) seen.push(e);
});
afterEach(() => {
  seen.length = 0;
});
void off;

describe('the queue tries again (decision 0153)', () => {
  it('a restart: the running walk goes on as try 2 of 3 after 10 s, the next job after it', async () => {
    const a = rig({ goto: walk(60_000) });
    a.q.add('!goto 1 2 3', 'Steve', 'chat');
    a.q.add('!goto 4 5 6', 'Steve', 'chat');
    await run(a, GAP_MS + 500);
    expect(a.saved?.jobs[0]?.state).toBe('running');
    const b = rig({ goto: walk(3000) }, file(a.saved));
    expect(b.q.get(1)).toMatchObject({ state: 'waiting', try: 2, tries: 3 });
    expect(b.said).toEqual(['queue: #1 !goto 1 2 3: try 2 of 3 in 10 s (the bot restarted)']);
    expect(b.levels).toEqual(['normal']);
    expect(b.q.lines()[0]).toMatch(/^queue: waiting #1 !goto 1 2 3 \(try 2 of 3\), #2 !goto 4 5 6/);
    expect(seen.filter((e) => e.kind === 'queue.retry').map((e) => e.data)).toEqual([expect.objectContaining({ id: 1, try: 2, tries: 3, cause: 'restart', inS: 10 })]);
    await run(b, 9000);
    expect(b.ran).toEqual([]); // the delay
    await run(b, 1500);
    expect(b.ran).toEqual(['!goto 1 2 3']);
    expect(b.q.lines()[0]).toMatch(/^queue: running #1 !goto 1 2 3 \(try 2 of 3; goto/);
    await run(b, 3000 + SETTLE_MS + 500);
    expect(b.q.get(1)).toMatchObject({ state: 'done', try: 2, end: expect.stringMatching(/\(2 tries\)$/) as string });
    expect(b.said.at(-1)).toBe('queue: #1 !goto 1 2 3 done after 2 tries');
    expect(b.q.lines()[1]).toMatch(/^ended: #1 !goto 1 2 3 done after 2 tries/);
    expect(seen.filter((e) => e.kind === 'queue.started').length).toBe(1); // a next try is the same job
    expect(seen.find((e) => e.kind === 'queue.finished')?.data).toMatchObject({ id: 1, state: 'done', tries: 2 });
    await run(b, GAP_MS + 500);
    expect(b.ran).toEqual(['!goto 1 2 3', '!goto 4 5 6']);
    // retryMax 0: as before, not run again
    const c = rig({ goto: walk(1000) }, file(a.saved), { retryMax: 0 });
    expect(c.q.get(1)).toMatchObject({ state: 'failed', endedBy: 'restart', end: expect.stringMatching(/not run again \(!queue retry 1 puts it back\)$/) as string });
  });

  it('a restart in a counting job: the count is kept in the file while it runs, the next try asks for the rest and the job ends done with the total', async () => {
    const a = rig({ mine: mine() });
    a.q.add('!mine 64 iron_ore', 'Steve', 'chat');
    await run(a, GAP_MS + 40_500);
    expect(a.saved?.jobs[0]).toMatchObject({ state: 'running', got: 40, wanted: 64 });
    const b = rig({ mine: mine() }, file(a.saved));
    expect(b.q.get(1)).toMatchObject({ state: 'waiting', try: 2, base: 40, next: '!mine 24 iron_ore' });
    expect(b.said).toEqual(['queue: #1 !mine 64 iron_ore: try 2 of 3 in 10 s (the bot restarted; 40 of 64 done: going on with !mine 24 iron_ore)']);
    await run(b, 10_500);
    expect(b.ran).toEqual(['!mine 24 iron_ore']);
    await run(b, 5000);
    expect(b.saved?.jobs[0]).toMatchObject({ state: 'running', got: 45, wanted: 64 }); // the total while it runs
    await run(b, 20_000 + SETTLE_MS);
    expect(b.q.get(1)).toMatchObject({ state: 'done', got: 64, wanted: 64, end: expect.stringMatching(/\(2 tries, 64 of 64 in all\)$/) as string });
    expect(b.said.at(-1)).toBe('queue: #1 !mine 64 iron_ore done after 2 tries (64 of 64)');
    // a second restart in the next try goes on from the total again
    const c = rig({ mine: mine() }, file(a.saved));
    await run(c, 15_500);
    const d = rig({ mine: mine() }, file(c.saved));
    expect(d.q.get(1)).toMatchObject({ try: 3, base: 45, next: '!mine 19 iron_ore' });
    expect(d.said.at(-1)).toMatch(/try 3 of 3 in 60 s \(the bot restarted; 45 of 64 done: going on with !mine 19 iron_ore\)$/);
    // the last try's restart: no tries left, not run again
    await run(d, 62_000);
    expect(d.saved?.jobs[0]).toMatchObject({ state: 'running', try: 3 });
    const e = rig({ mine: mine() }, file(d.saved));
    expect(e.q.get(1)).toMatchObject({ state: 'failed', endedBy: 'restart', end: expect.stringMatching(/\(try 3 of 3\); not run again/) as string });
  });

  it('a death: the walk goes on once the bot is back in the game; a mine starts again from its count', async () => {
    const r = rig({ goto: walk(30_000) });
    r.q.add('!goto 1 2 3', 'Steve', 'chat');
    await run(r, GAP_MS + 2000);
    r.dead = true;
    const p = r.users[0]!;
    await run(r, 500);
    p.end(stopped('death', {}));
    await run(r, SETTLE_MS + 500);
    expect(r.q.get(1)).toMatchObject({ state: 'waiting', try: 2 });
    expect(r.said.at(-1)).toBe('queue: #1 !goto 1 2 3: try 2 of 3 in 10 s (the bot died)');
    await run(r, 15_000); // dead: it waits
    expect(r.ran).toEqual(['!goto 1 2 3']);
    r.dead = false;
    await run(r, GAP_MS + 500);
    expect(r.ran).toEqual(['!goto 1 2 3', '!goto 1 2 3']);
    // the mine's blocks were dropped: the whole count again
    const m = rig({ mine: mine() });
    m.q.add('!mine 8 iron_ore', 'Steve', 'chat');
    await run(m, GAP_MS + 3500);
    m.dead = true;
    m.users[0]!.end(stopped('death', { got: 3, wanted: 8 }));
    await run(m, SETTLE_MS + 500);
    expect(m.q.get(1)).toMatchObject({ state: 'waiting', try: 2, base: 0 });
    expect(m.said.at(-1)).toBe('queue: #1 !mine 8 iron_ore: try 2 of 3 in 10 s (the bot died; from the start: what I carried was dropped)');
  });

  it('a lost connection: a try that fails while it is down is tried again', async () => {
    const r = rig({ get: (x) => x.start('chests') });
    r.q.add('!get iron', 'Steve', 'chat');
    await run(r, GAP_MS + 1000);
    r.online = false;
    await run(r, 1000);
    r.users[0]!.end(failed('the chest did not open'));
    await run(r, SETTLE_MS + 500);
    expect(r.q.get(1)).toMatchObject({ state: 'waiting', try: 2 });
    expect(r.said.at(-1)).toMatch(/try 2 of 3 in 10 s \(the connection was lost\)$/);
  });

  it('a passing fault is tried up to retryMax, 10 s then 60 s apart; the last end says the tries, asks the owner and counts once for the brake', async () => {
    const unloaded = failed('unloaded: the goal is in unloaded world, walk closer');
    const asked: string[] = [];
    const r = rig({ goto: walk(1000, unloaded) }, undefined, { extra: { ask: (s) => (asked.push(s.text), undefined) } });
    r.q.setOnFail('stop');
    r.q.add('!goto 900 64 900', 'Steve', 'chat');
    await run(r, GAP_MS + 1000 + SETTLE_MS + 500);
    expect(r.q.get(1)).toMatchObject({ state: 'waiting', try: 2, retryAt: expect.any(Number) as number });
    expect(r.q.paused).toBe(false);
    expect(asked).toEqual([]);
    await run(r, 10_000 + 1000 + SETTLE_MS + 500);
    expect(r.q.get(1)).toMatchObject({ state: 'waiting', try: 3 });
    expect(r.said.at(-1)).toMatch(/try 3 of 3 in 60 s \(unloaded: the goal is in unloaded world, walk closer\)$/);
    await run(r, 50_000);
    expect(r.ran.length).toBe(2); // 60 s
    await run(r, 10_000 + 1000 + SETTLE_MS + 500);
    expect(r.ran.length).toBe(3);
    expect(r.q.get(1)).toMatchObject({ state: 'failed', try: 3, why: 'unloaded: the goal is in unloaded world, walk closer (after 3 tries)' });
    expect(r.said).toContain('queue: #1 !goto 900 64 900 failed after 3 tries: unloaded: the goal is in unloaded world, walk closer');
    expect(asked.length).toBe(1); // only once the tries were spent
    expect(r.q.paused).toBe(true); // onfail stop, after the tries
    const kinds = seen.map((e) => e.kind);
    expect(kinds.filter((k) => k === 'queue.retry').length).toBe(2);
    expect(kinds.filter((k) => k === 'queue.failed').length).toBe(1);
    // the brake sees one failure for the job
    const b = new Brake({ enabled: () => true, stopWork: () => [], holdChores: () => undefined, goHome: () => undefined, say: () => undefined, save: () => undefined, now: () => r.t, defer: (fn) => fn() });
    for (const e of seen) b.onEvent(e);
    expect(b.data().streak).toBe(1);
  }, 30_000);

  it('never tries again a removed job, the brake, a refusal or a shortfall', async () => {
    const short = partial('got 8 of 20 iron: only 8 were in the chests I know: put more in a home chest, or !chests scan', { got: 8, wanted: 20 });
    const endsWith = (name: string, r: JobResult) => (x: Rig): void => {
      const p = x.start(name);
      x.later(500, () => p.end(r));
    };
    const r = rig({ goto: walk(30_000), bring: endsWith('bring', short), mine: endsWith('mine', failed('usage: !mine <block> [n]')) });
    r.q.add('!goto 1 2 3', 'Steve', 'chat');
    await run(r, GAP_MS + 1000);
    r.q.remove(1);
    await run(r, SETTLE_MS + 1000);
    expect(r.q.get(1)).toMatchObject({ state: 'cancelled' });
    r.q.add('!goto 1 2 3', 'Steve', 'chat');
    await run(r, GAP_MS + 1000);
    r.q.halt('3 deaths in 2 min');
    await run(r, SETTLE_MS + 1000);
    expect(r.q.get(2)).toMatchObject({ state: 'failed', endedBy: 'brake' });
    r.q.add('!bring iron 20 home', 'Steve', 'chat');
    r.q.add('!mine x', 'Steve', 'chat');
    await run(r, 2 * (GAP_MS + 1000 + SETTLE_MS + 1000));
    expect(r.q.get(3)).toMatchObject({ state: 'partial', got: 8, wanted: 20 });
    expect(r.q.get(4)).toMatchObject({ state: 'failed' });
    expect([1, 2, 3, 4].map((id) => r.q.get(id)?.try)).toEqual([undefined, undefined, undefined, undefined]);
    expect(seen.some((e) => e.kind === 'queue.retry')).toBe(false);
  });

  it('a job that waits for its next try, removed: it ends cancelled (its group in the timeline closes)', async () => {
    const r = rig({ goto: walk(1000, failed('it took too long')) });
    r.q.add('!goto 1 2 3', 'Steve', 'chat');
    await run(r, GAP_MS + 1000 + SETTLE_MS + 500);
    expect(r.q.get(1)).toMatchObject({ state: 'waiting', try: 2 });
    const n = r.said.length;
    expect(r.q.remove(1)).toBe('queue: removed #1 !goto 1 2 3');
    expect(r.q.get(1)).toMatchObject({ state: 'cancelled', endedBy: 'owner', why: 'stopped by !queue remove by the owner while it waited for its next try' });
    expect(r.said.length).toBe(n);
    expect(seen.find((e) => e.kind === 'queue.finished')?.data).toMatchObject({ id: 1, state: 'cancelled' });
    await run(r, 15_000);
    expect(r.ran).toEqual(['!goto 1 2 3']);
  });

  it('a build goes on with its own progress: after a restart it takes over the build that went on by itself', async () => {
    const a = rig({ build: (x) => void x.start('build') });
    a.q.add('!build file hut 10 64 10', 'Steve', 'chat');
    await run(a, GAP_MS + 1000);
    const b = rig({ build: (x) => void x.start('build') }, file(a.saved));
    expect(b.q.get(1)).toMatchObject({ state: 'waiting', try: 2, next: '!build resume', adopt: 'build' });
    const own = b.start('build'); // the build's own resume after the restart
    await run(b, 1000);
    expect(b.ran).toEqual([]);
    expect(b.q.runningJob()?.id).toBe(1);
    own.end({ state: 'done', got: 96, wanted: 96 });
    await run(b, SETTLE_MS + 500);
    expect(b.q.get(1)).toMatchObject({ state: 'done', got: 96, wanted: 96 });
    // without the build's own resume: `!build resume` after the delay
    const c = rig({ build: (x) => void x.start('build') }, file(a.saved));
    await run(c, 10_500);
    expect(c.ran).toEqual(['!build resume']);
  });
});

describe('a typed command cut short (decision 0153)', () => {
  /** The owner types `line` (its work starts in its own scope, as the chat does). */
  function typed(r: Rig, line: string, start: (r: Rig) => void): void {
    const [name, ...args] = line.slice(1).split(' ');
    inScope(newScope('chat', line, r.t), () => {
      r.q.onTyped(name!, args, 'Steve', 'chat');
      start(r);
    });
  }

  it('a restart: said once with the command that finishes it, not run by itself', async () => {
    const a = rig({ mine: mine() });
    typed(a, '!mine 64 iron_ore', (x) => mine()(x, ['64', 'iron_ore']));
    await run(a, 40_500);
    expect(a.saved?.typed).toEqual([{ command: '!mine 64 iron_ore', by: 'Steve', via: 'chat', at: expect.any(Number) as number, got: 40, wanted: 64 }]);
    const b = rig({ mine: mine() }, file(a.saved));
    expect(b.said).toEqual(['before the restart I was running !mine 64 iron_ore (40 of 64 done): !mine 24 iron_ore finishes it']);
    expect(b.saved?.typed).toBeUndefined();
    await run(b, 20_000);
    expect(b.ran).toEqual([]);
    // the next start says nothing again
    expect(rig({ mine: mine() }, file(b.saved)).said).toEqual([]);
    // resumeTyped on: queued and resumed
    const c = rig({ mine: mine() }, file(a.saved), { resumeTyped: true });
    expect(c.said).toEqual(['before the restart I was running !mine 64 iron_ore (40 of 64 done): it goes on as queued job #1 (try 2 of 3)']);
    await run(c, 10_500);
    expect(c.ran).toEqual(['!mine 24 iron_ore']);
    await run(c, 24_000 + SETTLE_MS + 500);
    expect(c.q.get(1)).toMatchObject({ state: 'done', got: 64, wanted: 64, by: 'Steve' });
  }, 30_000);

  it('a death: said once; work that ended by itself or was stopped leaves no note', async () => {
    const r = rig({ goto: walk(60_000) });
    typed(r, '!goto 1 2 3', (x) => walk(60_000)(x));
    await run(r, 3000);
    r.dead = true;
    await run(r, 500);
    r.users[0]!.end(stopped('death'));
    await run(r, SETTLE_MS + 500);
    expect(r.said).toEqual(['the death stopped !goto 1 2 3: !goto 1 2 3 runs it again']);
    expect(r.saved?.typed).toBeUndefined();
    r.dead = false;
    typed(r, '!goto 4 5 6', (x) => walk(2000)(x));
    typed(r, '!goto 7 8 9', (x) => walk(60_000)(x));
    await run(r, 3000 + SETTLE_MS);
    r.users.find((p) => !p.done)!.end(stopped('stopped'));
    await run(r, SETTLE_MS + 500);
    expect(r.said.length).toBe(1);
  });
});
