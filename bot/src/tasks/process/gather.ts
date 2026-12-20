// Wood gathering as a process of the AFK task (docs/processes.md):
// `!gather N [x y z]` and `--chest x,y,z` on the afk task run GatherWoodTask (tasks/gatherWood.ts)
// as a user process. Pre-empted (guard, flee, night, a newer command) = GatherWoodTask.pause() (the
// running skill is cancelled, counters kept); resumed = GatherWoodTask.resume() (it goes on from
// find-tree, usually the half-felled tree, which is the nearest). It survives a death (paused while
// dead, resumed after the respawn, like `--task gather`). `--task gather` itself is unchanged.
import type { Vec3 } from '../../connection/types.ts';
import type { Logger } from '../../log.ts';
import { GatherWoodTask, logsHeld, logsIn, type GatherDeps, type GatherOptions, type GatherState } from '../gatherWood.ts';
import { BaseProcess, PRIORITY, type ProcessManager, type ProcessStatus, type StopReason } from './manager.ts';
import { at as atLevel, END_LINE } from '../../chat/levels.ts'; // a line's level (decision 0151)
import { counted, failed, type JobResult } from './result.ts';
import { plural } from '../../chat/style.ts';

/** Decision 0150: how a gather ended (`got` the logs deposited or carried). */
export function gatherResult(s: GatherState, got: number, want: number, err: string | undefined): JobResult {
  if (s === 'dead') return failed('the bot died while gathering: run it again', { got, wanted: want });
  return counted(got, want, err ?? 'no more trees found near: walk to a forest, then run it again', 'logs');
}

/**
 * Track RF4: the gather's end line. Into a chest: `gather done: 16/16 logs`; a total carried (`!gather N`): `gather done:
 * 24/20 logs`; N more (`!gather N more`, `!get`): `gather done: 32/32 logs gathered, 66 carried` (a `!get oak_log 32` with
 * 34 logs carried ended at once `gather done: 34/32 logs`, nothing gathered).
 */
export function gatherEndLine(s: GatherState, got: number, n: number, o: { chest: boolean; more: boolean; carried: number; why?: string | undefined; kind?: string | undefined }): string {
  const logs = o.kind ? `${o.kind} logs` : 'logs'; // (Track RF11: the kind asked for, the only one counted)
  const what = o.more ? `${logs} gathered, ${o.carried} carried` : logs;
  return `gather ${s}: ${got}/${n} ${what}${o.why ? ` (${o.why})` : ''}`;
}

export class GatherProcess extends BaseProcess {
  readonly name = 'gather';
  readonly kind = 'user' as const;
  override readonly survivesDeath = true;
  readonly result: Promise<GatherState>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (s: GatherState) => void;
  private started = false;
  private pausedAt: number | undefined;
  private pausedMs = 0;
  readonly task: GatherWoodTask;
  readonly opts: GatherOptions;

  constructor(task: GatherWoodTask, opts: GatherOptions) {
    super();
    this.task = task;
    this.opts = opts;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (s) => gatherResult(s, this.progress(), this.opts.target, this.task.lastError));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(): void {
    if (this.pausedAt !== undefined) {
      this.pausedMs += Date.now() - this.pausedAt;
      this.pausedAt = undefined;
    }
    if (!this.started) {
      this.started = true;
      void this.task.start(this.opts).then((s) => {
        // stopped by stop() resolves through onStopped; done / failed end the process here
        if (this.done) return;
        this.finish();
        this.resolve(s);
      });
      return;
    }
    this.task.resume();
  }

  protected halt(why: 'pause' | 'stop'): void {
    if (why === 'pause') {
      this.pausedAt = Date.now();
      this.task.pause('preempted');
    }
  }

  protected override onStopped(_reason: StopReason): void {
    if (this.started) this.task.stop();
    this.resolve('stopped');
  }

  /** Logs gathered so far: deposited (chest) or carried (no chest; a `more` run less what it carried at its start). */
  progress(): number {
    // (Track RF8: the logs the stash step boxed count, GatherWoodTask.gathered)
    return this.opts.chest ? this.task.stats.deposited : this.task.gathered();
  }

  /** Track RF11: where the gather works next (GatherWoodTask.walkGoal). */
  walkGoal(): Vec3 | undefined {
    return this.task.walkGoal();
  }

  behaviour(): string {
    return `gathering ${this.progress()}/${this.opts.target} ${this.opts.kind ? `${this.opts.kind} logs` : 'logs'}`;
  }

  /** Decision 0153: the logs so far (into a chest: a resumed job asks only for the rest). */
  jobCounts(): { got: number; wanted: number } {
    return { got: this.progress(), wanted: this.opts.target };
  }

  status(): ProcessStatus {
    const st = this.task.status();
    const state = this.controlled ? String(st.state) : this.started ? 'paused' : 'waiting';
    const done = this.progress();
    const elapsedS = Number(st.elapsedS) - this.pausedMs / 1000;
    const etaS = this.started && done > 0 && elapsedS > 0 ? ((this.opts.target - done) * elapsedS) / done : undefined;
    return { line: `gather ${done}/${this.opts.target} ${this.opts.kind ? `${this.opts.kind} logs` : 'logs'} (${state}, ${plural(this.task.stats.treesFelled, 'tree')})`, etaS };
  }
}

export interface AfkGatherOptions {
  deps: GatherDeps;
  processes: ProcessManager;
  /** Default chest (`--chest`, config tasks.afk.chest). */
  chest?: Vec3;
  searchRadius?: number;
  log: Logger;
  /** Tell the owner when a run ends by itself. */
  say?: (msg: string) => void;
}

/** The `!gather` command backend for the afk task. */
export class AfkGather {
  readonly task: GatherWoodTask;
  private readonly o: AfkGatherOptions;
  private chest: Vec3 | undefined;
  current: GatherProcess | undefined;

  constructor(o: AfkGatherOptions) {
    this.o = o;
    this.chest = o.chest;
    this.task = new GatherWoodTask({ ...o.deps, log: o.log });
  }

  /**
   * `!gather N [more] [kind] [x y z]` (also `--chest` with `tasks.afk.targetLogs`); `more` (`!gather N more`, what `!get`
   * runs): N logs more than are carried now; `kind` (Track RF11: `oak`, what `!get oak_log` runs): only that wood kind
   * counts and only its trees are felled. Returns the reply.
   */
  start(n: number, at: Vec3 | undefined, more = false, kind?: string): string {
    if (at) this.chest = at;
    const chest = this.chest;
    const p = new GatherProcess(this.task, { target: n, ...(chest ? { chest } : {}), ...(more && !chest ? { more } : {}), ...(kind ? { kind } : {}), searchRadius: this.o.searchRadius ?? 48 });
    this.current = p;
    this.o.processes.add(p);
    const had = more && !chest ? logsHeld(this.o.deps.inventory, kind) : 0;
    void p.result.then((s) => {
      if (s !== 'stopped') atLevel(END_LINE, () => this.o.say?.(gatherEndLine(s, chest ? this.task.stats.deposited : p.progress(), n, { chest: !!chest, more: more && !chest, carried: logsIn(this.o.deps.inventory.slots, kind), why: this.task.lastError, kind }))); // the end line (chat/levels.ts)
    });
    const logs = kind ? `${kind} log` : 'log';
    if (chest) return `gathering ${plural(n, logs)} into the chest at ${chest.x} ${chest.y} ${chest.z}`;
    return more && had > 0 ? `gathering ${plural(n, logs)} more than the ${had} I carry (no chest: keeping them)` : `gathering ${plural(n, logs)} (no chest: keeping them)`;
  }

  stop(): string {
    const p = this.current;
    if (!p || p.done) return 'not gathering';
    const got = p.progress();
    this.o.processes.stop(p, 'stopped');
    return `stopped (${plural(got, 'log')} ${p.opts.chest ? 'deposited' : 'gathered'})`;
  }

  status(): string {
    const p = this.current;
    if (!p) return 'gather: idle';
    return `gather: ${p.status().line}${p.done ? ' (ended)' : ''}`;
  }

  /** At a death: count it (the manager pauses the process while dead). */
  onDeath(): void {
    if (this.current && !this.current.done && this.task.running) this.task.stats.deaths++;
  }
}
