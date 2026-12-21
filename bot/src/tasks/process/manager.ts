// Process manager (docs/processes.md). One process controls the bot at a
// time: every tick the manager asks each registered process whether it wants control (`wants()`),
// gives control to the one with the highest priority, pauses (does not stop) the one it replaces and
// resumes it when the higher one is done. Modelled on Baritone's PathingControlManager.
//
//   flee 100 > guard defending in place 85 > night shelter 80 > guard fight 60 > user command 40
//   (goto, follow, come, kill, gather; newest on top) > home return 20 > idle
//
// Two kinds of processes:
// - `auto` processes are registered once and decide by themselves when they want control (flee, the
//   guard fight, night shelter) or are requested and dropped (home return).
// - `user` processes are the owner's commands. They stack: a new command pre-empts the running one
//   (a new command of the same name replaces it), which resumes when the new one ends. `!pause` holds
//   every user process (auto processes keep running), `!resume` releases them, `!stop` stops them all.
//
// Lifecycle calls, all synchronous: start() (first control, or control again after it had stopped
// wanting it), pause() (pre-empted while it still wants control), resume() (control back after a
// pause), release() (it stopped wanting control while active; default pause()), stop(reason) (removed:
// cancelled, replaced, dropped at a death or the end), tick() (every tick while active). A process
// that finishes calls `manager.finished(this)` (BaseProcess.finish does), which removes it at once.
import type { Metrics } from '../../connection/metrics.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { jobAdded, jobFinished, jobRemoved } from '../../events/jobs.ts'; // decision 0059: job events
import { currentScope, inScope, type CommandScope } from '../../core/scope.ts'; // a user process says its lines in its command's scope
import { errorResult, noteStop, stopWhyOf, stopped as stoppedResult, type JobResult } from './result.ts'; // decision 0150: how a job ended
import { Watchdog, WorkWatch, type BodySignal, type Progress, type WatchRecord, type WorkAlert, type WorkView } from './watchdog.ts'; // decision 0152: the watchdog; the work clock
import type { Vec3 } from '../../world/types.ts';
import { plural } from '../../core/style.ts';

/**
 * Track B33: the automatic processes that run in creative too: the walk home, and the flight's in-air holder (a `!fly`
 * or a trip's flight holds the body by it).
 */
export const CREATIVE_RUNS: ReadonlySet<string> = new Set(['home', 'flight']);

export const PRIORITY = {
  flee: 100,
  /** Guard fighting in place (inside the night shelter, or while the health is low). */
  defend: 85,
  night: 80,
  guard: 60,
  user: 40,
  chore: 30, // automatic chores (food gathering) below user commands, above the home return
  home: 20,
} as const;

/**
 * `!stop` (decision 0012 addendum 2026-12-09): this long after it, or until a command adds work (a user process), a
 * `!resume` or a death, the auto processes ranked under the commands (the chores, the walk home) do not get the body.
 * On the live world a `!stop` during the home chore's chest reading said it stopped and the chore went on, walking
 * 162 blocks back home after a teleport.
 */
export const STOP_QUIET_MS = 5 * 60_000;

/**
 * Track RF12 (Realm round 11, F6): a chore that lost the body mid-way (a command, a trip, a fight) and would take it back
 * this far (blocks) from where it lost it is dropped instead (its episode forgotten: it judges again from where the body
 * is). On the live world `!fly 880 80 -85` paused the food chore at home; at the goal the chore went on, found nothing
 * and flew the bot 697 blocks home: the owner's goal wins until the next command or the usual idle return.
 */
export const CHORE_DROP_R = 32;

export type ProcessKind = 'user' | 'auto';
/** `stalled`: the watchdog (watchdog.ts); `brake`: the brake (tasks/brake.ts). Both fail the job. */
export type StopReason = 'stopped' | 'replaced' | 'death' | 'dropped' | 'dispose' | 'stalled' | 'brake';

export interface ProcessStatus {
  /** One line, e.g. `walking to 10 -60 3, 24 blocks left`. */
  line: string;
  /** Estimated seconds to completion, when known. */
  etaS?: number | undefined;
}

export interface Process {
  /** Short type name: goto, follow, come, kill, gather, flee, guard, night, home. */
  readonly name: string;
  readonly kind: ProcessKind;
  /** Read every tick (may depend on state: the guard fight is 85 in place, else 60). */
  readonly priority: number;
  /** User processes: kept across a death (paused while dead, resumed after the respawn). */
  readonly survivesDeath?: boolean;
  /** True once its work is over (the manager drops it). Auto processes that persist never set it. */
  readonly done: boolean;
  /** Wants control now. Called every tick for every process; may prepare its next step. */
  wants(): boolean;
  start(): void;
  resume(): void;
  pause(): void;
  release?(): void;
  stop(reason: StopReason): void;
  tick?(): void;
  /** Has control but keeps the bot still (e.g. sheltered): the keepalive nudge may run. */
  idle?(): boolean;
  status(): ProcessStatus;
  /** Short behaviour for `!status` (`walking to 10 -60 3`); default status().line. */
  behaviour?(): string;
  /** Track FR4 (W2): an auto process that holds the body for another's step (the flight in the air for its trip): `!status` names that one. */
  holdsFor?(): Process | undefined;
  /**
   * Track RF10 (F1): what is left of the walk it is on (blocks along its way, the ETA): `!status` adds it to the
   * behaviour, as `!status all` and the panel say it (`walking to rc2, 3282 blocks of walk left, eta 9 min 45 s`).
   */
  walkLeft?(): { blocks: number; etaS?: number | undefined } | undefined;
  /** Track RF11: the block its walk goes to (a walk's goal, a job's next work): a junk throw lands away from it (nextWalk). */
  walkGoal?(): Vec3 | undefined;
  /** Called by the manager when the process is added (BaseProcess keeps it for finish()). */
  attach?(m: ProcessManager): void;
  /** How the job ended (decision 0150, result.ts): the job events and the queue read it before `result`. */
  readonly outcome?: Promise<JobResult>;
  /** Decision 0152: its own progress signal for the watchdog (watchdog.ts); none = the body and the inventory. */
  stallSignal?(): Progress | undefined;
  /**
   * Track RF21: an auto process under the commands that `!stop`'s quiet does not hold (the return of the flight kit a Nether
   * trip left at home: RC21's elytra stayed in a home chest through the 5 minutes). The quiet still holds it when it was the
   * one in control at the `!stop` (the owner stopped that very work); a command still outranks it.
   */
  readonly outranksQuiet?: boolean;
  /** Decision 0152: it waits on purpose now (what for): the watchdog's clock stands still. */
  waitingFor?(): string | undefined;
  /** The job's count of work done (cells placed, blocks mined): the work clock says when it stands still (watchdog.ts WorkWatch). */
  workSignal?(): number;
  /** Decision 0153: what it got so far of what it was asked for (a job that counts): the queue keeps it for a resume. */
  jobCounts?(): { got: number; wanted: number } | undefined;
}

export type EntryState = 'new' | 'active' | 'paused' | 'idle';

interface Entry {
  p: Process;
  state: EntryState;
  /** Order of addition (user processes: the newest wins among equals). */
  seq: number;
  /** the command that added a user process (its lines are that command's); auto processes belong to none. */
  scope: CommandScope | undefined;
  /** Track RF12: a chore that lost the body mid-way: where the body stood then (CHORE_DROP_R). */
  pausedAt?: Vec3 | undefined;
}

export interface StackEntry {
  name: string;
  kind: ProcessKind;
  priority: number;
  state: EntryState;
  /** Paused because `!pause` holds the user processes. */
  held: boolean;
  line: string;
  etaS: number | undefined;
}

export interface ProcessManagerOptions {
  /** Dead, not spawned, settling after a respawn: no process runs (the active one is paused). */
  inactive?: () => boolean;
  /** Auto processes stopped when a user process is added (the owner moved the bot on purpose). Default ['home']. */
  dropOnUser?: readonly string[];
  /** Subscribe to the per-tick hook (InputLoop.onBeforeStep); omit to call tick() yourself. */
  onTick?: (fn: () => void) => () => void;
  log?: Logger;
  metrics?: Metrics;
  /** Decision 0152: the watchdog's limit (ms, read every tick; 0 = off). Omitted: no watchdog. */
  stallMs?: () => number;
  /** The watchdog's fallback signal: where the body stands, a count that changes with the inventory. */
  body?: () => BodySignal | undefined;
  now?: () => number;
  /** A process the watchdog stops, before the stop (in its command's scope: a line said is that command's). */
  onStall?: (p: Process, why: string) => void;
  /**
   * Track B33 (docs/processes.md): the bot is in creative now. Then every automatic process but the walk home and a
   * flight under way (CREATIVE_RUNS) rests (no flee, guard, night shelter, eating, mending or chore: nothing hurts or
   * tires a creative player); back in survival they go on as before.
   */
  creative?: () => boolean;
}

export class ProcessManager {
  private readonly entries: Entry[] = [];
  private current: Entry | undefined;
  private seq = 0;
  private held = false;
  private arbitrating = false;
  private again = false;
  private readonly inactive: () => boolean;
  private readonly dropOnUser: readonly string[];
  private readonly log: Logger;
  private readonly metrics: Metrics | undefined;
  private readonly unsub: (() => void) | undefined;
  private readonly listeners = new Set<(e: { kind: 'control'; from: string | undefined; to: string | undefined }) => void>();
  /** Track RF7: told when control moves, after the one that had it was paused and before the next one starts. */
  private readonly handovers = new Set<(e: { from: string | undefined; to: string | undefined }) => void>();
  /** Track RF48: told of every process added, before its first arbitration (onAdded). */
  private readonly addeds = new Set<(p: Process) => void>();
  private readonly watchdog: Watchdog | undefined;
  private readonly onStall: ((p: Process, why: string) => void) | undefined;
  /** The brake holds the chores (why), see holdChores. */
  private choresHeldFor: string | undefined;
  /** The work clock (watchWork), and the jobs that have a work count by their key (watchdog.ts WorkView.key). */
  private work: { w: WorkWatch; heldBy?: (() => string | undefined) | undefined; on: (a: WorkAlert) => void } | undefined;
  private readonly workJobs = new Map<object, string>();
  /** Track RF21: the process in control at the `!stop` (its quiet holds it, outranksQuiet or not). */
  private quietStopped: Process | undefined;
  /** `!stop`'s quiet: until this time (now()) the auto processes under the commands wait (quiet()). */
  private quietUntil: number | undefined;
  private quietCount = 0;
  /** Track RF11: the trips that own the body now (own), each with what it is for (Track RF36: and the chores it lets run). */
  private readonly trips = new Map<object, { why: string; lets: ReadonlySet<string> }>();
  private readonly now: () => number;
  /** The watchdog's body signal (Track RF12: where the body stands, for CHORE_DROP_R). */
  private readonly body: (() => BodySignal | undefined) | undefined;
  /** Track B33: in creative the automatic processes rest (ProcessManagerOptions.creative). */
  private readonly creative: (() => boolean) | undefined;

  constructor(opts: ProcessManagerOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.inactive = opts.inactive ?? (() => false);
    this.dropOnUser = opts.dropOnUser ?? ['home'];
    this.log = opts.log ?? silentLogger;
    this.metrics = opts.metrics;
    this.watchdog = opts.stallMs ? new Watchdog({ stallMs: opts.stallMs, ...(opts.body ? { body: opts.body } : {}), ...(opts.now ? { now: opts.now } : {}), log: this.log }) : undefined;
    this.onStall = opts.onStall;
    this.body = opts.body;
    this.creative = opts.creative;
    this.unsub = opts.onTick?.(() => {
      this.tick();
    });
  }

  /** The process in control, if any. */
  get active(): Process | undefined {
    const c = this.current;
    return c && !c.p.done ? c.p : undefined;
  }

  /** User processes are held by `!pause`. */
  get paused(): boolean {
    return this.held;
  }

  /** A process controls the bot and moves it (the keepalive nudge waits). */
  busy(): boolean {
    const a = this.active;
    return a !== undefined && !(a.idle?.() ?? false);
  }

  has(p: Process): boolean {
    return this.entries.some((e) => e.p === p);
  }

  /** Processes of this name (user or auto). */
  find(name: string): Process[] {
    return this.entries.filter((e) => e.p.name === name).map((e) => e.p);
  }

  userProcesses(): Process[] {
    return this.entries.filter((e) => e.p.kind === 'user').map((e) => e.p);
  }

  /** Track RF63: the number the next process added gets; a user process added since `n` has its own above it (userSince). */
  get lastSeq(): number {
    return this.seq;
  }

  /** Track RF63: the user processes added after the one numbered `n` (lastSeq at that time), not ended. */
  userSince(n: number): Process[] {
    return this.entries.filter((e) => e.p.kind === 'user' && e.seq > n && !e.p.done).map((e) => e.p);
  }

  /**
   * Track BW4: the processes that lost the body and still want it back (paused, not `!pause`'s held commands): a walk guard's
   * fight stopped waits here (the bow's rule counts it as a job: tasks/pve.ts bowJob).
   */
  waiting(): Process[] {
    return this.entries.filter((e) => e !== this.current && e.state === 'paused' && !e.p.done && !(this.held && e.p.kind === 'user')).map((e) => e.p);
  }

  /** The command a user process was added for (its scope), undefined for an auto process (decision 0153: typed work). */
  scopeOf(p: Process): CommandScope | undefined {
    return this.entries.find((e) => e.p === p)?.scope;
  }

  onControl(fn: (e: { kind: 'control'; from: string | undefined; to: string | undefined }) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /**
   * Track RF7: `fn` runs when control moves, before the new holder starts: the place to cancel work that belongs to the
   * one that lost it (a cancel in onControl comes after the new holder's start and would cancel the new holder's walk).
   */
  onHandover(fn: (e: { from: string | undefined; to: string | undefined }) => void): () => void {
    this.handovers.add(fn);
    return () => {
      this.handovers.delete(fn);
    };
  }

  /**
   * Track RF48: `fn` runs for every process added, before the arbitration that may start it, so the body is still where
   * the job starts. A poll misses a job that starts and ends between two looks (Realm check 44: an owner's `!unload` of
   * 0.5 s at a chest at hand never armed the idle walk home).
   */
  onAdded(fn: (p: Process) => void): () => void {
    this.addeds.add(fn);
    return () => {
      this.addeds.delete(fn);
    };
  }

  /**
   * Add a process and arbitrate at once (a command starts in the same tick). A user process
   * replaces the user processes of the same name (they are stopped with reason `replaced`).
   */
  add<P extends Process>(p: P): P {
    if (this.has(p)) return p;
    if (p.kind === 'user') {
      this.quietUntil = undefined; // work given: the chores may run again after it
      for (const e of [...this.entries]) {
        if (e.p.kind === 'user' && e.p.name === p.name) this.remove(e, 'replaced');
        else if (e.p.kind === 'auto' && this.dropOnUser.includes(e.p.name)) this.remove(e, 'dropped');
      }
    }
    p.attach?.(this);
    this.entries.push({ p, state: 'new', seq: ++this.seq, scope: p.kind === 'user' ? currentScope() : undefined });
    this.log.debug(`process: + ${p.name} (${p.kind}, priority ${p.priority})`);
    jobAdded(p); // decision 0059
    for (const fn of [...this.addeds]) {
      try {
        fn(p);
      } catch (err) {
        this.log.warn(`process ${p.name}: an added listener failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.arbitrate();
    return p;
  }

  /** Stop and remove one process. */
  stop(p: Process, reason: StopReason = 'stopped'): boolean {
    const e = this.entries.find((x) => x.p === p);
    if (!e) return false;
    this.remove(e, reason);
    this.arbitrate();
    return true;
  }

  /**
   * The active process gives control back now (its episode was cancelled from outside, e.g. guard
   * off): it is released and arbitration runs again (it may get control again with a fresh start()).
   */
  yieldControl(p: Process): void {
    const c = this.current;
    if (c?.p !== p) return;
    this.current = undefined;
    c.state = 'idle';
    this.call(c, 'release');
    this.arbitrate();
  }

  /** A process finished its work: drop it now (no stop() call), control moves on at the next arbitration. */
  finished(p: Process): void {
    const i = this.entries.findIndex((x) => x.p === p);
    if (i < 0) return;
    const [e] = this.entries.splice(i, 1);
    if (this.current === e) this.current = undefined;
    this.log.debug(`process: - ${p.name} (done)`);
    this.watchdog?.end(p);
    jobFinished(p); // decision 0059
  }

  /**
   * `!stop`: stop every user process (the active one and those it pre-empted) and the processes
   * named in `alsoNames` (e.g. a pending home return). Auto processes keep running. Returns the
   * status lines of what was stopped, active first.
   */
  stopUser(alsoNames: readonly string[] = [], reason: StopReason = 'stopped'): string[] {
    const victims = this.entries.filter((e) => e.p.kind === 'user' || alsoNames.includes(e.p.name)).sort((a, b) => this.rank(b) - this.rank(a));
    const lines = victims.map((e) => e.p.status().line);
    for (const e of victims) this.remove(e, reason);
    this.held = false;
    this.arbitrate();
    return lines;
  }

  /** `!pause`: hold the user processes (the active one is paused). Returns false when there is none. */
  hold(): boolean {
    this.held = true;
    this.arbitrate();
    return this.entries.some((e) => e.p.kind === 'user');
  }

  /**
   * Decision 0152, the brake: hold the chores (auto processes ranked from PRIORITY.chore up to under the commands; the
   * walk home, the food stock, the walk home to heal and every survival process run on). undefined releases them.
   */
  holdChores(why: string | undefined): void {
    this.choresHeldFor = why;
    this.arbitrate();
  }

  /**
   * The work clock (watchdog.ts WorkWatch): every tick, the user jobs that have a work count (`workSignal`), grouped by
   * the command that added them (its scope), are read; `on` gets what it says. `heldBy`: a hold from outside the
   * processes (the danger alert), in words, or undefined. Say-only: nothing is stopped. One watcher; returns its removal.
   */
  watchWork(o: { ms: () => number; repeatMs?: () => number; heldBy?: () => string | undefined; on: (a: WorkAlert) => void; now?: () => number }): () => void {
    const w = new WorkWatch({ ms: o.ms, ...(o.repeatMs ? { repeatMs: o.repeatMs } : {}), ...(o.now ? { now: o.now } : {}) });
    const entry = { w, heldBy: o.heldBy, on: o.on };
    this.work = entry;
    return () => {
      if (this.work === entry) this.work = undefined;
    };
  }

  /** Why the chores are held, if they are. */
  get choresHeld(): string | undefined {
    return this.choresHeldFor;
  }

  /** The watchdog's records of the processes that ended (the longest stretch each had with nothing changing). */
  watchRecords(): readonly WatchRecord[] {
    return this.watchdog?.records ?? [];
  }

  /** `!resume`. Returns false when nothing was held (neither `!pause` nor `!stop`'s quiet). */
  unhold(): boolean {
    const was = this.held || this.quietLeft() > 0;
    this.held = false;
    this.quietUntil = undefined;
    this.arbitrate();
    return was;
  }

  /**
   * `!stop` (STOP_QUIET_MS): for `ms`, or until a user process is added, `!resume` or a death, the auto processes ranked
   * under the commands (the chores at 30, the walk home at 20) do not get the body; the one in control loses it now (it
   * is released: its skill is cancelled, it plans again afterwards). Survival (flee, the guard fight, the night
   * shelter, the walk home to heal, the food stock) runs on. Returns what the one in control was doing, if any.
   */
  quiet(ms: number = STOP_QUIET_MS): string | undefined {
    const c = this.current;
    this.quietUntil = this.now() + ms;
    this.quietCount++;
    this.quietStopped = c && !c.p.done ? c.p : undefined;
    const was = c && !c.p.done && this.quietHeld(c.p) ? lineOrName(c.p, true) : undefined;
    this.arbitrate();
    return was;
  }

  /**
   * Track RF11: a trip owns the body from its start to its end (`!fly`, a `!goto` or `!come` that may fly, the trip home
   * that flies: a walk to a takeoff site, the flight, the walk in): while it does, no chore takes the body, also between
   * its steps, when no process of the trip holds it and the trip decides its next step (the mend chore took the body in
   * the 64 ms between a walk to a takeoff site and its flight). Danger and survival interrupt as ever (they rank over the
   * chores) and the walk home is not held (a trip home walks as it). The returned release ends the hold at once: nothing
   * waits after a trip; a second call does nothing. Replaces Track FR3's 5 s hold after each step.
   * Track RF36: `lets` names chores this hold lets run (after a death, the pick-up of the bot's own drops comes first).
   */
  own(why: string, lets: readonly string[] = []): () => void {
    const key = {};
    this.trips.set(key, { why, lets: new Set(lets) });
    this.arbitrate();
    return () => {
      if (this.trips.delete(key)) this.arbitrate();
    };
  }

  /**
   * Track RF11: where the body walks next: the walk goal (Process.walkGoal) of the process in control, else of the one
   * ranked first of those waiting (a walk a fight paused goes on after it). undefined: none walks anywhere. A junk throw
   * lands away from it (skills/inventory/thrown.ts goesTo), so the next walk does not lead back over the throw.
   */
  nextWalk(): Vec3 | undefined {
    const order = this.entries.filter((e) => !e.p.done).sort((a, b) => (a === this.current ? -1 : b === this.current ? 1 : this.rank(b) - this.rank(a)));
    for (const e of order) {
      try {
        const g = e.p.walkGoal?.();
        if (g) return g;
      } catch {
        // (a process that cannot say: the next one)
      }
    }
    return undefined;
  }

  /** Track RF11: what the trip that owns the body is for (the newest; undefined: no trip owns it). */
  get ownedBy(): string | undefined {
    return [...this.trips.values()].at(-1)?.why;
  }

  /**
   * Track RP1 (RC22 F2): the `!stop` quiets so far. A chore that planned work before one drops it (the quiet holds a chore
   * without asking it, so the plan would run after the quiet as it was made, where the bot no longer is).
   */
  get quiets(): number {
    return this.quietCount;
  }

  /** ms left of `!stop`'s quiet (0: none). */
  quietLeft(): number {
    const u = this.quietUntil;
    if (u === undefined) return 0;
    const left = u - this.now();
    if (left > 0) return left;
    this.quietUntil = undefined;
    return 0;
  }

  /** At a death: stop the user processes that do not survive it and the named auto processes. */
  onDeath(alsoNames: readonly string[] = []): void {
    this.quietUntil = undefined; // the walk home after the respawn is no chore the owner stopped
    for (const e of [...this.entries]) {
      if ((e.p.kind === 'user' && !e.p.survivesDeath) || alsoNames.includes(e.p.name)) this.remove(e, 'death');
    }
    this.pauseCurrent();
  }

  /** Active first, then paused / waiting processes by priority; idle auto processes are left out. */
  stack(): StackEntry[] {
    return [...this.entries]
      .filter((e) => !e.p.done && (e === this.current || e.state === 'paused' || e.p.kind === 'user'))
      .sort((a, b) => (a === this.current ? -1 : b === this.current ? 1 : this.rank(b) - this.rank(a)))
      .map((e) => {
        const st = e.p.status();
        return {
          name: e.p.name,
          kind: e.p.kind,
          priority: e.p.priority,
          state: e === this.current ? 'active' : e.state,
          held: this.held && e.p.kind === 'user',
          line: st.line,
          etaS: st.etaS,
        };
      });
  }

  tick(): void {
    this.arbitrate();
    const c = this.current;
    if (c && !c.p.done && c.state === 'active' && c.p.tick) inScope(c.scope, () => c.p.tick!());
    this.watch();
    this.watchWorkTick();
  }

  dispose(): void {
    this.unsub?.();
    for (const e of [...this.entries]) this.remove(e, 'dispose');
    this.current = undefined;
  }

  // ---- internals ---------------------------------------------------------------------------------

  /** Decision 0152: one step of the watchdog's clock for the user process in control; a stall stops it (failed). */
  private watch(): void {
    const w = this.watchdog;
    if (!w) return;
    const c = this.current;
    const p = c && !c.p.done && c.state === 'active' && c.p.kind === 'user' ? c.p : undefined;
    const s = w.observe(p);
    if (!s || !p || !c) return;
    this.log.warn(`watchdog: ${p.name} stopped: ${s.why}`);
    this.metrics?.inc(`process.${p.name}.stalled`);
    noteStop(p, s.why);
    try {
      inScope(c.scope, () => this.onStall?.(p, s.why));
    } catch (err) {
      this.log.warn(`watchdog: telling of the stop failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.stop(p, 'stalled');
  }

  /** One step of the work clock over the user jobs that have a work count (watchWork). */
  private watchWorkTick(): void {
    const work = this.work;
    if (!work) return;
    const byKey = new Map<object, Entry[]>();
    for (const e of this.entries) {
      if (e.p.kind !== 'user' || e.p.done) continue;
      const k = e.scope ?? NO_SCOPE;
      const list = byKey.get(k);
      if (list) list.push(e);
      else byKey.set(k, [e]);
      if (typeof e.p.workSignal === 'function' && !this.workJobs.has(k)) this.workJobs.set(k, e.p.name);
    }
    for (const k of [...this.workJobs.keys()]) if (!byKey.has(k)) this.workJobs.delete(k);
    const cur = this.current && !this.current.p.done ? this.current : undefined;
    let away = false;
    let outside: string | undefined;
    try {
      away = this.inactive();
      outside = work.heldBy?.();
    } catch {
      outside = undefined;
    }
    const views: WorkView[] = [];
    for (const [key, name] of this.workJobs) {
      const es = byKey.get(key)!;
      const sig = es.find((e) => typeof e.p.workSignal === 'function');
      const mine = cur !== undefined && es.includes(cur);
      let state: WorkView['state'] = 'on';
      let heldBy: string | undefined;
      let heldDoing: string | undefined;
      if (away || this.held) state = 'still';
      else if (outside) {
        state = 'held';
        heldBy = outside;
      } else if (mine) state = waitsNow(cur.p) ? 'still' : 'on';
      else if (cur?.p.kind === 'auto') {
        state = 'held';
        heldBy = cur.p.name;
        heldDoing = lineOrName(cur.p, true);
      } else if (cur) state = 'still'; // a newer command (someone typed it): its own work
      views.push({ key, name, p: sig?.p, state, heldBy, heldDoing, line: lineOrName((mine ? cur : (sig ?? es[0]!)).p, false) });
    }
    for (const a of work.w.observe(views)) {
      try {
        work.on(a);
      } catch (err) {
        this.log.warn(`work clock: telling failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** A chore the brake holds (holdChores), or an auto process under the commands `!stop`'s quiet holds (quiet). */
  private choreHeld(p: Process): boolean {
    if (this.quietHeld(p)) return true;
    if (p.kind === 'auto' && !CREATIVE_RUNS.has(p.name) && this.creative?.() === true) return true; // Track B33
    return (this.choresHeldFor !== undefined || this.tripHolds(p)) && isChore(p);
  }

  /** Track RF36: a trip's hold holds this chore (one that names it in `lets` lets it run). */
  private tripHolds(p: Process): boolean {
    for (const t of this.trips.values()) if (!t.lets.has(p.name)) return true;
    return false;
  }

  /**
   * `!stop`'s quiet holds it: an auto process ranked under the commands (a chore, the walk home); Track RF21: not one that
   * outranks the quiet (`outranksQuiet`), unless it was the one in control at the `!stop`.
   */
  quietHeld(p: Process): boolean {
    if (p.kind !== 'auto' || p.priority >= PRIORITY.user || this.quietLeft() <= 0) return false;
    return !p.outranksQuiet || p === this.quietStopped;
  }

  /** Sort key: priority first, newer additions win among equals. */
  private rank(e: Entry): number {
    return e.p.priority * 1e9 + e.seq;
  }

  private remove(e: Entry, reason: StopReason): void {
    const i = this.entries.indexOf(e);
    if (i < 0) return;
    this.entries.splice(i, 1);
    if (this.current === e) this.current = undefined;
    this.log.debug(`process: - ${e.p.name} (${reason})`);
    this.watchdog?.end(e.p, reason === 'stalled');
    jobRemoved(e.p, reason); // decision 0059
    try {
      inScope(e.scope, () => e.p.stop(reason));
    } catch (err) {
      this.log.warn(`process ${e.p.name}: stop failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private pauseCurrent(): void {
    const c = this.current;
    if (!c) return;
    this.current = undefined;
    c.state = 'paused';
    this.markPaused(c);
    this.call(c, 'pause');
  }

  /** Track RF12: a chore that loses the body mid-way remembers where the body stood (CHORE_DROP_R). */
  private markPaused(e: Entry): void {
    if (isChore(e.p)) e.pausedAt = this.position();
  }

  private position(): Vec3 | undefined {
    try {
      const p = this.body?.()?.pos;
      return p ? { x: p.x, y: p.y, z: p.z } : undefined;
    } catch {
      return undefined;
    }
  }

  private call(e: Entry, fn: 'start' | 'resume' | 'pause' | 'release'): void {
    try {
      inScope(e.scope, () => (fn === 'release' ? (e.p.release ?? e.p.pause).call(e.p) : e.p[fn]()));
    } catch (err) {
      this.log.warn(`process ${e.p.name}: ${fn} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Pick the process that should have control and switch to it. Re-entrant calls are folded into one more round. */
  private arbitrate(): void {
    if (this.arbitrating) {
      this.again = true;
      return;
    }
    this.arbitrating = true;
    try {
      let rounds = 0;
      do {
        this.again = false;
        this.round();
      } while (this.again && ++rounds < 5);
    } finally {
      this.arbitrating = false;
    }
  }

  private round(): void {
    for (const e of [...this.entries]) if (e.p.done) this.finished(e.p);
    if (this.inactive()) {
      this.pauseCurrent();
      return;
    }
    let best: Entry | undefined;
    let bestRank = -Infinity;
    const wanting = new Set<Entry>();
    for (const e of [...this.entries]) {
      if (e.p.kind === 'user' && this.held) continue;
      if (this.choreHeld(e.p)) continue;
      let w = false;
      try {
        w = !e.p.done && inScope(e.scope, () => e.p.wants());
      } catch (err) {
        this.log.warn(`process ${e.p.name}: wants() failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!w) {
        e.pausedAt = undefined; // (Track RF12: its episode is over: nothing to go back to)
        continue;
      }
      wanting.add(e);
      const r = this.rank(e);
      if (r > bestRank) {
        bestRank = r;
        best = e;
      }
    }
    // paused auto processes that no longer want control are dropped back to idle (they reset in stop/release)
    for (const e of this.entries) {
      if (e.state === 'paused' && e !== best && !wanting.has(e) && e.p.kind === 'auto' && !(this.current === e)) e.state = 'idle';
    }
    const cur = this.current;
    if (best === cur) return;
    // Track RF12 (F6): a chore that lost the body mid-way and would take it back far from there is dropped, not resumed
    if (best && best !== cur && best.pausedAt && isChore(best.p)) {
      const at = best.pausedAt;
      const me = this.position();
      const far = me ? Math.hypot(me.x - at.x, me.z - at.z) : 0;
      if (far > CHORE_DROP_R) {
        best.pausedAt = undefined;
        best.state = 'idle';
        this.log.info(`process: ${best.p.name} dropped: the body is ${plural(Math.round(far), 'block')} from where it stopped (over ${CHORE_DROP_R}); it judges again from here`);
        try {
          inScope(best.scope, () => best.p.stop('dropped'));
        } catch (err) {
          this.log.warn(`process ${best.p.name}: stop failed: ${err instanceof Error ? err.message : String(err)}`);
        }
        this.again = true;
        return;
      }
    }
    if (best) best.pausedAt = undefined;
    const from = cur?.p.name;
    if (cur) {
      this.current = undefined;
      if (this.entries.includes(cur)) {
        if (wanting.has(cur) || (cur.p.kind === 'user' && this.held)) {
          cur.state = 'paused';
          this.markPaused(cur);
          this.call(cur, 'pause');
        } else {
          cur.state = 'idle';
          if (this.choreHeld(cur.p)) this.markPaused(cur); // (Track RF12: held by a trip or the brake mid-way)
          this.call(cur, 'release');
        }
      }
    }
    for (const fn of [...this.handovers]) fn({ from, to: best?.p.name }); // Track RF7: the old holder's work ends first
    if (best && this.entries.includes(best)) {
      const resumed = best.state === 'paused';
      best.state = 'active';
      this.current = best;
      this.call(best, resumed ? 'resume' : 'start');
      this.log.info(`process: ${best.p.name}${resumed ? ' resumed' : ' started'}${from ? ` (was ${from})` : ''}`);
      this.metrics?.inc(`process.${best.p.name}.${resumed ? 'resumed' : 'started'}`);
    } else if (from) {
      this.log.debug(`process: idle (was ${from})`);
    }
    for (const fn of [...this.listeners]) fn({ kind: 'control', from, to: this.current?.p.name });
  }
}

/** Track RF12: a chore (auto, ranked from the chores up to under the commands, never the walk home). */
function isChore(p: Process): boolean {
  return p.kind === 'auto' && p.priority >= PRIORITY.chore && p.priority < PRIORITY.user && p.name !== 'home';
}

/**
 * Convenience base: keeps the manager, a `token` that async callbacks compare against (bumped on
 * every pause / stop, so a skill that was cancelled by a pre-emption cannot report back), and
 * `finish()`. Subclasses implement run() (start and resume), halt() (pause, release and stop) and status().
 */
export abstract class BaseProcess implements Process {
  abstract readonly name: string;
  abstract readonly kind: ProcessKind;
  abstract get priority(): number;
  readonly survivesDeath: boolean = false;
  /** Registered once and never done (flee, guard, night): stop() only cancels and resets. */
  protected persistent = false;
  done = false;
  protected manager: ProcessManager | undefined;
  protected token = 0;
  /** Has control right now. */
  protected controlled = false;
  /** Why the manager stopped it before it ended (undefined: it ended by itself, or it runs). */
  protected stopReason: StopReason | undefined;

  attach(m: ProcessManager): void {
    this.manager = m;
  }

  wants(): boolean {
    return !this.done;
  }

  start(): void {
    this.controlled = true;
    this.run(++this.token, false);
  }

  resume(): void {
    this.controlled = true;
    this.run(++this.token, true);
  }

  pause(): void {
    this.token++;
    if (this.controlled) this.halt('pause');
    this.controlled = false;
  }

  release(): void {
    this.pause();
  }

  stop(reason: StopReason): void {
    this.token++;
    const had = this.controlled;
    this.controlled = false;
    if (had) this.halt('stop');
    if (this.persistent) {
      this.reset();
      return;
    }
    if (!this.done) {
      this.done = true;
      this.stopReason = reason;
      this.onStopped(reason);
    }
  }

  /**
   * Decision 0150: the job's result from its `result` promise (`map` reads the value and the process's counts); a stop
   * by the manager makes it `stopped(reason)`, keeping what it had got. Called in the constructor after `result`.
   */
  protected outcomeFrom<T>(result: Promise<T>, map: (v: T) => JobResult): Promise<JobResult> {
    return result.then(
      (v) => {
        let r: JobResult;
        try {
          r = map(v);
        } catch (e) {
          r = errorResult(e);
        }
        return this.stopReason ? stoppedResult(this.stopReason, r, stopWhyOf(this)) : r;
      },
      (e: unknown) => errorResult(e),
    );
  }

  /** Begin (or continue after a pause) with this token; async results must check `t === this.token`. */
  protected abstract run(t: number, resumed: boolean): void;
  /** Cancel whatever runs (the skill, the follower, the fight). */
  protected abstract halt(why: 'pause' | 'stop'): void;
  /** Stopped before it finished (resolve the caller's promise). */
  protected onStopped(_reason: StopReason): void {}
  /** Persistent processes: forget the current episode (stop, a death). */
  protected reset(): void {}
  abstract status(): ProcessStatus;

  /** Give control back to the manager now (after cancelling the episode from outside). */
  protected yieldControl(): void {
    if (this.controlled) this.manager?.yieldControl(this);
  }

  /** Work is over: drop from the manager. */
  protected finish(): void {
    if (this.done) return;
    this.done = true;
    this.token++;
    this.controlled = false;
    this.manager?.finished(this);
  }
}

/** The work clock's key of the processes added by no command (watchdog.ts WorkView.key). */
const NO_SCOPE: object = Object.freeze({});

/** The process waits on purpose now (its waitingFor). */
function waitsNow(p: Process): boolean {
  try {
    return !!p.waitingFor?.();
  } catch {
    return false;
  }
}

/** Its status line (`behaviour`: the short one for !status), else its name. */
function lineOrName(p: Process, behaviour: boolean): string {
  try {
    return (behaviour ? p.behaviour?.() : undefined) ?? p.status().line;
  } catch {
    return p.name;
  }
}

/** `12 s`, `3 min 5 s` */
export function formatEta(s: number | undefined): string | undefined {
  if (s === undefined || !Number.isFinite(s)) return undefined;
  const r = Math.max(0, Math.round(s));
  return r < 60 ? `${r} s` : `${Math.floor(r / 60)} min ${r % 60} s`;
}

/** `[active] goto 10 -60 3, 24 blocks left, eta 6 s; [paused] gather 3/10 logs` for !status. */
export function formatStack(stack: readonly StackEntry[]): string {
  if (stack.length === 0) return 'idle';
  return stack
    .map((e) => {
      const eta = formatEta(e.etaS);
      const state = e.held ? 'held' : e.state === 'new' ? 'waiting' : e.state;
      return `[${state}] ${e.line}${eta ? `, eta ${eta}` : ''}`;
    })
    .join('; ');
}
