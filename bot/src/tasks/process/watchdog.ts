// The watchdog (decision 0152, docs/processes.md "The watchdog"): a user process that has the body and gets nowhere for
// `stallMinutes` is stopped by the process manager: failed, ended by the watchdog, with what it was doing and since when
// nothing changed.
//
// Its clock runs only while the process is in control. Pre-empted (a flee, a fight, the night, the food stock, a
// flight in the air), held by `!pause`, the bot dead, settling or away: the clock stands still. It stands still too
// while the process says it waits on purpose (`waitingFor()`: the crops to grow, the player it follows standing by).
//
// What counts as getting on (any of them sets the clock back to 0):
//   - the process's own signal (`stallSignal()`): a value that changes whenever the work gets on (a build's cell counts, a
//     furnace's count going down, a walk's best distance to its goal). With `only`, that value alone counts;
//   - else, and beside a signal without `only`: the body a block (BODY_MOVE) away from where it last got on, or the
//     inventory changing (a slot, a container's window).
//
//   const w = new Watchdog({ stallMs: () => 10 * 60_000, body: () => ({ pos, inv }) });
//   const s = w.observe(manager.current);   // every tick: the user process in control, or undefined
//   if (s) manager.stop(p, 'stalled');       // s.why: `nothing changed for 10 min since 14:02 (walking to ...): ...`
import type { Vec3 } from '../../connection/types.ts';
import { durationText } from '../../events/registry.ts';
import { cutWords } from '../../chat/style.ts';
import { silentLogger, type Logger } from '../../log.ts';

/** A process's own progress signal. */
export interface Progress {
  /** Changes whenever the work gets on (a count, a best distance in whole blocks, a line that names the count). */
  value: number | string;
  /** The value alone counts: the body moving or the inventory changing is not progress (a walk going to and fro). */
  only?: boolean;
}

/** What the watchdog reads of a process (the manager's Process has these). */
export interface Watched {
  readonly name: string;
  stallSignal?(): Progress | undefined;
  /**
   * The job's own count of work done (a build's cells placed, a mine's blocks mined): read by the work clock (WorkWatch),
   * which only says when it stands still for long; it never stops anything.
   */
  workSignal?(): number;
  waitingFor?(): string | undefined;
  status(): { line: string };
}

/** The body's fallback signal: where it stands, and a count that changes with the inventory. */
export interface BodySignal {
  pos?: Vec3 | undefined;
  inv?: number | undefined;
}

/** The body this far from where it last got on is progress (blocks). */
export const BODY_MOVE = 1;
/** One step of the clock at most (ms): a gap in the ticks (the loop stopped, the machine slept) is not stall time. */
export const STEP_MAX_MS = 1000;
/** A process whose longest still stretch was this long says so in the log when it ends (a near stall). */
export const NOTE_STRETCH_MS = 30_000;
/** Ended processes whose longest still stretch is kept (`ProcessManager.watchRecords`). */
export const RECORDS_KEEP = 50;

export interface WatchdogOptions {
  /** The limit now (ms); 0 = off. Read at every step (`stallMinutes`). */
  stallMs: () => number;
  /** The body's signal; undefined = none (only the processes' own signals count). */
  body?: () => BodySignal | undefined;
  now?: () => number;
  log?: Logger;
}

/** A stall: the words for the job's end. */
export interface Stall {
  why: string;
  idleMs: number;
  /** Wall-clock ms of the last progress. */
  since: number;
  /** What the process was doing (its status line). */
  doing: string;
}

/** One ended process: its longest stretch with nothing changing, and which signal it was read by. */
export interface WatchRecord {
  name: string;
  longestMs: number;
  /** own: its own signal; body: the body and the inventory; both: a signal without `only`. */
  signal: 'own' | 'body' | 'both';
  /** Ms waited on purpose (not counted). */
  waitedMs: number;
  stalled: boolean;
  endedAt: number;
}

interface Clock {
  value: number | string | undefined;
  pos: Vec3 | undefined;
  inv: number | undefined;
  idleMs: number;
  since: number;
  at: number;
  longestMs: number;
  waitedMs: number;
  own: boolean;
  only: boolean;
  warned: boolean;
}

const clip = (s: string, n: number): string => cutWords(s, n);
const two = (n: number): string => String(n).padStart(2, '0');
/** `14:02` (the bot's local clock). */
export function clockText(ms: number): string {
  const d = new Date(ms);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** `45 s`, `10 min`, `1 h 5 min`. */
export function spanText(ms: number): string {
  return ms < 60_000 ? `${Math.round(ms / 1000)} s` : durationText(Math.round(ms / 60_000) * 60).replace(/ 0 s$/, '').replace(/ 0 min$/, '');
}

export class Watchdog {
  private readonly o: WatchdogOptions;
  private readonly clocks = new Map<Watched, Clock>();
  private last: Watched | undefined;
  private readonly log: Logger;
  readonly records: WatchRecord[] = [];

  constructor(o: WatchdogOptions) {
    this.o = o;
    this.log = o.log ?? silentLogger;
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  /**
   * One step with the user process in control (undefined: none, or the body is held elsewhere). Returns a stall when
   * `p` has had nothing change for the limit; the caller stops it.
   */
  observe(p: Watched | undefined): Stall | undefined {
    const now = this.now();
    if (p !== this.last) {
      // control changed: the one that has it now starts from here (what moved meanwhile was not its doing)
      this.last = p;
      if (p) this.rebase(p, now);
      return undefined;
    }
    if (!p) return undefined;
    const c = this.clocks.get(p) ?? this.rebase(p, now);
    const dt = Math.min(Math.max(0, now - c.at), STEP_MAX_MS);
    c.at = now;
    let wait: string | undefined;
    try {
      wait = p.waitingFor?.();
    } catch {
      wait = undefined;
    }
    if (wait) {
      c.waitedMs += dt;
      return undefined;
    }
    if (this.progressed(p, c)) {
      c.idleMs = 0;
      c.since = now;
      c.warned = false;
      return undefined;
    }
    c.idleMs += dt;
    if (c.idleMs > c.longestMs) c.longestMs = c.idleMs;
    const limit = this.o.stallMs();
    if (!(limit > 0)) return undefined;
    if (c.idleMs >= limit) {
      const doing = clip(lineOf(p), 80);
      return { why: `nothing changed for ${spanText(c.idleMs)} since ${clockText(c.since)} (${doing}): see what holds it up, then run it again`, idleMs: c.idleMs, since: c.since, doing };
    }
    if (!c.warned && c.idleMs >= limit / 2) {
      c.warned = true;
      this.log.info(`watchdog: ${p.name} has had nothing change for ${spanText(c.idleMs)} (it is stopped at ${spanText(limit)}): ${clip(lineOf(p), 120)}`);
    }
    return undefined;
  }

  /** The process left the manager (ended, stopped, stalled): its record is kept, its clock dropped. */
  end(p: Watched, stalled = false): void {
    const c = this.clocks.get(p);
    if (this.last === p) this.last = undefined;
    if (!c) return;
    this.clocks.delete(p);
    const signal = c.own ? (c.only ? 'own' : 'both') : 'body';
    this.records.push({ name: p.name, longestMs: Math.round(c.longestMs), signal, waitedMs: Math.round(c.waitedMs), stalled, endedAt: this.now() });
    if (this.records.length > RECORDS_KEEP) this.records.splice(0, this.records.length - RECORDS_KEEP);
    if (!stalled && c.longestMs >= NOTE_STRETCH_MS) this.log.info(`watchdog: ${p.name} ended; its longest stretch with nothing changing was ${spanText(c.longestMs)} (${signal} signal)`);
  }

  /** The clock of `p` now (tests, the status). */
  idleMs(p: Watched): number | undefined {
    return this.clocks.get(p)?.idleMs;
  }

  /** Read the signals afresh without counting them (control came back): the clock itself is kept. */
  private rebase(p: Watched, now: number): Clock {
    let c = this.clocks.get(p);
    if (!c) {
      c = { value: undefined, pos: undefined, inv: undefined, idleMs: 0, since: now, at: now, longestMs: 0, waitedMs: 0, own: false, only: false, warned: false };
      this.clocks.set(p, c);
    }
    c.at = now;
    const own = readProgress(p);
    if (own) {
      c.value = own.value;
      c.own = true;
      c.only = own.only === true;
    }
    const b = this.body();
    c.pos = b?.pos ? { x: b.pos.x, y: b.pos.y, z: b.pos.z } : undefined;
    c.inv = b?.inv;
    return c;
  }

  private body(): BodySignal | undefined {
    try {
      return this.o.body?.();
    } catch {
      return undefined;
    }
  }

  private progressed(p: Watched, c: Clock): boolean {
    let on = false;
    const own = readProgress(p);
    if (own) {
      c.own = true;
      c.only = own.only === true;
      if (own.value !== c.value) {
        c.value = own.value;
        on = true;
      }
      if (own.only) return on;
    }
    const b = this.body();
    if (b?.pos) {
      if (!c.pos || Math.hypot(b.pos.x - c.pos.x, b.pos.y - c.pos.y, b.pos.z - c.pos.z) >= BODY_MOVE) {
        if (c.pos) on = true;
        c.pos = { x: b.pos.x, y: b.pos.y, z: b.pos.z };
      }
    }
    if (b?.inv !== undefined && b.inv !== c.inv) {
      if (c.inv !== undefined) on = true;
      c.inv = b.inv;
    }
    return on;
  }
}

function readProgress(p: Watched): Progress | undefined {
  try {
    return p.stallSignal?.();
  } catch {
    return undefined;
  }
}

function lineOf(p: Watched): string {
  try {
    return p.status().line;
  } catch {
    return p.name;
  }
}

// ---- the work clock: a job that runs and gets nothing done (docs/processes.md "Working without getting anywhere") -----
//
// Say-only: it never stops or pauses anything (the stop above is `stallMinutes`'s). A job that has a work count
// (`workSignal()`) and runs while the count stands still for WORK_MS is told to the owners once, again every
// WORK_REPEAT_MS while it lasts, and once more when the count moves again. The clock is the job's (its command's
// processes: a build between two of its rounds keeps it), so a fetch round with no cell placed counts. It counts only
// while the job's own processes have the body:
//   on      the job's process has the body: the clock runs;
//   held    a higher process has it (the night, a flee, the food stock, the walk home to heal) or the bot is in danger:
//           the clock stands still, and a hold that itself lasts WORK_MS is said (once, then every WORK_REPEAT_MS);
//   still   paused by `!pause`, waiting on purpose (the crops growing), a newer command of its own, the bot dead or away:
//           the clock stands still, nothing is said.

/** A job's count standing still this long while it runs is said to the owners (a build's fetch round with a trip home
 * runs 10 to 20 min with no cell placed: 30 min is above that). */
export const WORK_MS = 30 * 60_000;
/** While it lasts, said again this often. */
export const WORK_REPEAT_MS = 30 * 60_000;
/** A job that ran this long and ended short is said to the owners (tasks/job-alerts.ts). */
export const JOB_LONG_MS = 10 * 60_000;

/**
 * The times in force (tasks/job-alerts.ts and the notes read them live). Only an e2e suite changes them, to see an alert
 * in seconds; nothing else writes them.
 */
export const jobAlertTimes = { longMs: JOB_LONG_MS, workMs: WORK_MS, repeatMs: WORK_REPEAT_MS };

export type WorkState = 'on' | 'held' | 'still';

/** One job as the manager sees it this tick. */
export interface WorkView {
  /** The job: its command's scope (every process it added), or one key for the processes of no command. */
  key: object;
  /** Its name (`build`). */
  name: string;
  /** Its process with a work count, while there is one (none between a build's rounds: the count read last is kept). */
  p: Pick<Watched, 'workSignal'> | undefined;
  state: WorkState;
  /** held: what holds it (the process's name, or `danger`) and what that is doing (its behaviour line). */
  heldBy?: string | undefined;
  heldDoing?: string | undefined;
  /** What the job does now (the status line of its process with the body, else its own). */
  line: string;
}

/** What the work clock says (the words are the caller's: tasks/job-alerts.ts). */
export interface WorkAlert {
  /** stuck: running with the count still; held: held that long; over: the count moved after one of those. */
  kind: 'stuck' | 'held' | 'over';
  key: object;
  name: string;
  /** stuck: the running time with nothing done; held: how long the hold has lasted; over: since the last work. */
  ms: number;
  /** A repeat of the same alert. */
  again: boolean;
  heldBy?: string | undefined;
  heldDoing?: string | undefined;
  line: string;
}

interface WorkClockState {
  value: number | undefined;
  idleMs: number;
  heldMs: number;
  /** idleMs (heldMs) when its line was last said. */
  saidIdle: number | undefined;
  saidHeld: number | undefined;
  /** A line was said since the last work: the next work says the over line. */
  alerted: boolean;
  lastWork: number;
  at: number;
}

export interface WorkWatchOptions {
  /** The limit now (ms); 0 = off. */
  ms: () => number;
  repeatMs?: () => number;
  now?: () => number;
}

export class WorkWatch {
  private readonly o: WorkWatchOptions;
  private readonly clocks = new Map<object, WorkClockState>();

  constructor(o: WorkWatchOptions) {
    this.o = o;
  }

  /** The running time with nothing done of a job now (tests, the status). */
  idleMs(key: object): number | undefined {
    return this.clocks.get(key)?.idleMs;
  }

  /** One step over the jobs that have a work count; a job not in `views` has ended (its clock is dropped). */
  observe(views: readonly WorkView[]): WorkAlert[] {
    const now = this.o.now?.() ?? Date.now();
    let limit: number;
    let repeat: number;
    try {
      limit = this.o.ms();
      repeat = this.o.repeatMs?.() ?? WORK_REPEAT_MS;
    } catch {
      limit = 0;
      repeat = WORK_REPEAT_MS;
    }
    const out: WorkAlert[] = [];
    const seen = new Set<object>();
    for (const v of views) {
      seen.add(v.key);
      const value = readWork(v.p);
      let c = this.clocks.get(v.key);
      if (!c) {
        this.clocks.set(v.key, { value, idleMs: 0, heldMs: 0, saidIdle: undefined, saidHeld: undefined, alerted: false, lastWork: now, at: now });
        continue;
      }
      const dt = Math.min(Math.max(0, now - c.at), STEP_MAX_MS);
      c.at = now;
      const alert = (kind: WorkAlert['kind'], ms: number, again: boolean): void => {
        out.push({ kind, key: v.key, name: v.name, ms, again, line: v.line, ...(kind === 'held' ? { heldBy: v.heldBy, heldDoing: v.heldDoing } : {}) });
      };
      if (value !== undefined && value !== c.value) {
        const first = c.value === undefined;
        c.value = value;
        if (!first) {
          if (c.alerted) alert('over', now - c.lastWork, false);
          c = { value, idleMs: 0, heldMs: 0, saidIdle: undefined, saidHeld: undefined, alerted: false, lastWork: now, at: now };
          this.clocks.set(v.key, c);
          continue;
        }
      }
      if (!(limit > 0)) continue;
      if (v.state === 'on') {
        c.heldMs = 0;
        c.saidHeld = undefined;
        c.idleMs += dt;
        if (c.idleMs >= limit && (c.saidIdle === undefined || c.idleMs - c.saidIdle >= repeat)) {
          alert('stuck', c.idleMs, c.saidIdle !== undefined);
          c.saidIdle = c.idleMs;
          c.alerted = true;
        }
      } else if (v.state === 'held') {
        c.heldMs += dt;
        if (c.heldMs >= limit && (c.saidHeld === undefined || c.heldMs - c.saidHeld >= repeat)) {
          alert('held', c.heldMs, c.saidHeld !== undefined);
          c.saidHeld = c.heldMs;
          c.alerted = true;
        }
      }
    }
    for (const k of [...this.clocks.keys()]) if (!seen.has(k)) this.clocks.delete(k);
    return out;
  }
}

function readWork(p: Pick<Watched, 'workSignal'> | undefined): number | undefined {
  try {
    const v = p?.workSignal?.();
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
