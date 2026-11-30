// Decision 0152 (docs/queue.md "The brake"): its three triggers, what it stops and holds while survival runs on, its
// release, and its state across a restart (the file beside the queue's).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { events } from '../../../src/events/bus.ts';
import { EVENT_KINDS, type BotEvent, type EventData, type EventKind } from '../../../src/events/registry.ts';
import { Brake, BRAKE_DEATHS_MS, BRAKE_RECONNECTS_MS, brakeData, brakeFileOf, loadBrakeFile, saveBrakeFile, type BrakeData, type BrakePorts } from '../../../src/tasks/brake.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessKind, type ProcessStatus } from '../../../src/tasks/process/manager.ts';
import type { JobResult } from '../../../src/tasks/process/result.ts';

const MIN = 60_000;
let nextId = 1;
const ev = <K extends EventKind>(kind: K, data: EventData<K>, ts: number): BotEvent => ({ id: nextId++, ts, kind, sev: EVENT_KINDS[kind].severity, data });
const died = (ts: number, cause = 'death.attack.zombie'): BotEvent => ev('life.died', { n: 1, cause }, ts);
const qfail = (id: number, ts: number, endedBy?: 'brake' | 'restart' | 'death'): BotEvent => ev('queue.failed', { id, command: `!mine coal ${id}`, end: 'e', durationS: 5, ...(endedBy ? { endedBy } : {}) }, ts);
const qend = (id: number, state: 'done' | 'cancelled' | 'skipped', ts: number): BotEvent => ev('queue.finished', { id, command: `!pos ${id}`, state, end: 'e', durationS: 1 }, ts);

/** The brake with fake ports: what it stopped, held, said, saved. */
function rig(saved?: Partial<BrakeData>, enabled = true) {
  const h = {
    t: 10_000_000,
    on: enabled,
    stopped: [] as string[],
    held: [] as (string | undefined)[],
    home: 0,
    said: [] as string[],
    saved: undefined as BrakeData | undefined,
    b: undefined as unknown as Brake,
  };
  const ports: BrakePorts = {
    enabled: () => h.on,
    stopWork: (why) => {
      h.stopped.push(why);
      return ['#4 !mine coal 8', 'mine coal 3/8'];
    },
    holdChores: (why) => h.held.push(why),
    goHome: () => void h.home++,
    say: (m) => h.said.push(m),
    save: (d) => (h.saved = d),
    now: () => h.t,
    defer: (fn) => fn(),
  };
  h.b = new Brake(ports, saved);
  return h;
}

const seen: BotEvent[] = [];
const off = events.subscribe((e) => {
  if (e.kind.startsWith('brake.')) seen.push(e);
});
afterEach(() => {
  seen.length = 0;
});
void off;

describe('the brake (decision 0152): what trips it', () => {
  it('3 deaths in 30 min trip it; 3 spread wider do not', () => {
    const h = rig();
    h.b.onEvent(died(h.t));
    h.b.onEvent(died(h.t + 20 * MIN));
    h.b.onEvent(died(h.t + BRAKE_DEATHS_MS + 1)); // the first is out of the window
    expect(h.b.on).toBe(false);
    h.b.onEvent(died(h.t + BRAKE_DEATHS_MS + 5 * MIN, 'death.attack.skeleton'));
    expect(h.b.on).toBe(true);
    expect(h.b.braked()).toBe('3 deaths in 15 min (the last: skeleton)');
    expect(h.b.data()).toMatchObject({ on: true, trigger: 'deaths', since: h.t });
  });

  it('3 queued jobs in a row that ended short trip it; a done one sets the count back, a cancelled or skipped one leaves it; one the brake or a restart ended does not count', () => {
    const h = rig();
    h.b.onEvent(qfail(1, h.t));
    h.b.onEvent(qfail(2, h.t));
    h.b.onEvent(qend(3, 'done', h.t));
    h.b.onEvent(qfail(4, h.t));
    h.b.onEvent(qend(5, 'cancelled', h.t));
    h.b.onEvent(qend(6, 'skipped', h.t));
    h.b.onEvent(qfail(7, h.t, 'restart'));
    h.b.onEvent(qfail(8, h.t, 'brake'));
    h.b.onEvent(ev('queue.partial', { id: 9, command: '!bring iron 20 home', end: 'e', why: 'got 8 of 20 iron', durationS: 1 }, h.t));
    expect(h.b.on).toBe(false);
    expect(h.b.data()).toMatchObject({ streak: 2, fails: ['#4 !mine coal 4', '#9 !bring iron 20 home'] });
    h.b.onEvent(qfail(10, h.t, 'death')); // a death that ended a job counts as a job that ended short
    expect(h.b.on).toBe(true);
    expect(h.b.braked()).toBe('3 queued jobs in a row ended short (the last: #10 !mine coal 10)');
  });

  it('6 reconnects in 10 min trip it; 5 do not', () => {
    const h = rig();
    const rec = (ts: number): void => h.b.onEvent(ev('connection.reconnected', { server: 's', offlineS: 5 }, ts));
    for (let i = 0; i < 5; i++) rec(h.t + i * MIN); // 0 .. 4 min
    expect(h.b.on).toBe(false);
    rec(h.t + BRAKE_RECONNECTS_MS + 30_000); // 10.5 min: the first is out of the window
    expect(h.b.on).toBe(false);
    rec(h.t + BRAKE_RECONNECTS_MS + 45_000); // 1 .. 10.75 min: 6
    expect(h.b.on).toBe(true);
    expect(h.b.braked()).toBe('6 reconnects in 10 min');
  });

  it('the setting off: it never trips (it still counts); other events are not counted', () => {
    const h = rig(undefined, false);
    for (let i = 0; i < 4; i++) h.b.onEvent(died(h.t + i * MIN));
    expect(h.b.on).toBe(false);
    expect(h.b.lines()[0]).toMatch(/^brake: off \(the brake setting is off: it never trips\); deaths 4 of 3 in 30 min/);
    h.saved = undefined;
    h.b.onEvent(ev('combat.kill', { mob: 'zombie' }, h.t));
    expect(h.saved).toBeUndefined();
  });
});

describe('the brake (decision 0152): tripped and released', () => {
  it('stops the work, holds the chores, walks home, says so once and records an alert; tripped, it counts nothing more', () => {
    const h = rig();
    for (let i = 0; i < 3; i++) h.b.onEvent(died(h.t + i * MIN));
    expect(h.stopped).toEqual(['3 deaths in 2 min (the last: zombie)']);
    expect(h.held).toEqual(['3 deaths in 2 min (the last: zombie)']);
    expect(h.home).toBe(1);
    expect(h.said).toEqual(['brake: I stopped working: 3 deaths in 2 min (the last: zombie). The queue waits; I still eat, flee and shelter. !brake release lets me work again']);
    expect(seen.map((e) => [e.kind, e.sev, e.data])).toEqual([['brake.tripped', 'alert', { trigger: 'deaths', why: '3 deaths in 2 min (the last: zombie)', count: 3, windowS: 1800, stopped: ['#4 !mine coal 8', 'mine coal 3/8'] }]]);
    expect(h.b.lines()[0]).toMatch(/^brake: on for 0 s: 3 deaths in 2 min \(the last: zombie\); the queue waits, the jobs stopped; !brake release lets me work again$/);
    h.b.onEvent(died(h.t + 3 * MIN));
    h.b.trip('failures', 'again', 3);
    expect(h.said).toHaveLength(1);
    expect(h.stopped).toHaveLength(1);
  });

  it('released: the chores go on, the counts start again, the queue may start (braked is undefined), an event says who', () => {
    const h = rig();
    for (let i = 0; i < 3; i++) h.b.onEvent(died(h.t + i * MIN));
    h.t += 5 * MIN;
    expect(h.b.release('owner', 'Steve')).toBe(true);
    expect(h.held.at(-1)).toBeUndefined();
    expect(h.b.braked()).toBeUndefined();
    expect(h.b.data()).toEqual({ v: 1, on: false, deaths: [], reconnects: [], streak: 0, fails: [] });
    expect(seen.at(-1)).toMatchObject({ kind: 'brake.released', sev: 'notable', data: { how: 'owner', by: 'Steve', afterS: 300 } });
    expect(h.b.release('owner', 'Steve')).toBe(false);
    // two deaths after the release do not trip it again
    h.b.onEvent(died(h.t + MIN));
    h.b.onEvent(died(h.t + 2 * MIN));
    expect(h.b.on).toBe(false);
  });

  it('survives a restart: the saved data brings it back on, and start() holds the chores again', () => {
    const a = rig();
    for (let i = 0; i < 3; i++) a.b.onEvent(died(a.t + i * MIN));
    const saved = a.saved!;
    expect(saved.on).toBe(true);
    const b = rig(JSON.parse(JSON.stringify(saved)) as BrakeData);
    expect(b.b.on).toBe(true);
    expect(b.b.braked()).toBe('3 deaths in 2 min (the last: zombie)');
    b.b.start();
    expect(b.held).toEqual(['3 deaths in 2 min (the last: zombie)']);
    expect(b.stopped).toEqual([]); // nothing runs after a restart: nothing to stop, no line said again
    expect(b.said).toEqual([]);
    // the counts survive too
    const c = rig({ v: 1, on: false, deaths: [b.t, b.t + MIN], reconnects: [], streak: 0, fails: [] });
    c.b.onEvent(died(c.t + 2 * MIN));
    expect(c.b.on).toBe(true);
  });

  it('the file beside the queue\'s: written atomically, read back, a broken or foreign file is off', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brake-'));
    try {
      const q = join(dir, 'queue', '127.0.0.1_19132.json');
      const f = brakeFileOf(q)!;
      expect(f).toBe(join(dir, 'queue', '127.0.0.1_19132.brake.json'));
      expect(brakeFileOf(undefined)).toBeUndefined();
      saveBrakeFile(f, brakeData({ on: true, trigger: 'reconnects', why: '6 reconnects in 7 min', since: 5, deaths: [], reconnects: [1, 2], streak: 0, fails: [] }));
      expect(loadBrakeFile(f)).toMatchObject({ on: true, trigger: 'reconnects', why: '6 reconnects in 7 min', reconnects: [1, 2] });
      const warn: string[] = [];
      writeFileSync(f, '{nope');
      expect(loadBrakeFile(f, (m) => warn.push(m))).toBeUndefined();
      writeFileSync(f, JSON.stringify({ v: 2, on: true }));
      expect(loadBrakeFile(f, (m) => warn.push(m))).toBeUndefined();
      expect(warn).toHaveLength(2);
      expect(loadBrakeFile(join(dir, 'none.json'))).toBeUndefined();
      // a hand-edited file is made whole
      expect(brakeData({ on: true })).toEqual({ v: 1, on: true, why: 'it was on before the restart', deaths: [], reconnects: [], streak: 0, fails: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** A process of the manager for the hold test. */
class P extends BaseProcess {
  readonly name: string;
  readonly kind: ProcessKind;
  readonly prio: number;
  want = true;
  readonly result: Promise<string>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (v: string) => void;
  constructor(name: string, kind: ProcessKind, prio: number) {
    super();
    this.name = name;
    this.kind = kind;
    this.prio = prio;
    this.persistent = kind === 'auto';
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
  status(): ProcessStatus {
    return { line: `${this.name} line` };
  }
}

describe('the brake on the manager (decision 0152)', () => {
  it('the commands stop, failed by the brake; the chores hold; survival, the food stock and the walk home run on', async () => {
    const pm = new ProcessManager();
    const mine = pm.add(new P('mine', 'user', PRIORITY.user));
    const chore = pm.add(new P('food', 'auto', PRIORITY.chore));
    const lines = pm.stopUser([], 'brake');
    expect(lines).toEqual(['mine line']);
    expect(await mine.outcome).toEqual({ state: 'failed', by: 'brake', why: 'the brake stopped the work: !brake says why, !brake release lets the bot work again' });
    pm.tick();
    expect(pm.active).toBe(chore);
    pm.holdChores('3 deaths in 2 min');
    expect(pm.choresHeld).toBe('3 deaths in 2 min');
    expect(pm.active).toBeUndefined(); // the chore lost the body
    const home = pm.add(new P('home', 'auto', PRIORITY.home));
    pm.tick();
    expect(pm.active).toBe(home); // the walk home is no chore
    const stock = pm.add(new P('food-stock', 'auto', PRIORITY.user + 2));
    pm.tick();
    expect(pm.active).toBe(stock);
    const flee = pm.add(new P('flee', 'auto', PRIORITY.flee));
    pm.tick();
    expect(pm.active).toBe(flee);
    flee.want = false;
    stock.want = false;
    home.want = false;
    pm.tick();
    expect(pm.active).toBeUndefined();
    // a command typed meanwhile still runs (the owner is there)
    const typed = pm.add(new P('goto', 'user', PRIORITY.user));
    expect(pm.active).toBe(typed);
    pm.stopUser();
    pm.holdChores(undefined);
    pm.tick();
    expect(pm.active).toBe(chore);
  });
});
