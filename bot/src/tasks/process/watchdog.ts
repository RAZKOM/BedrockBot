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
