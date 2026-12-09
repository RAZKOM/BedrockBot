// `!farm [radius]` as a user process of the afk task (docs/farming.md
// "As a process"). Pre-empted (guard, flee, night, a newer command, `!pause`) = FarmTask.pause() (the
// running dig / place / goto is cancelled, counters kept); resumed = FarmTask.resume() (it scans the
// field again and goes on). It runs until stopped (`!farm stop`, `!stop`, a `!mine`): when there is
// nothing to do it waits (re-scans every 60 s) and reports idle() so the keepalive nudge may run.
// It survives a death (paused while dead, resumed after the respawn, like gather).
import type { Vec3 } from '../../connection/types.ts';
import type { FarmOptions, FarmState, FarmTask } from '../../skills/farm/farmer.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { done, failed, partial, type JobResult } from './result.ts';

import { plural } from '../../chat/style.ts';
/**
 * Decision 0150: how a farm run ended (it runs until stopped; `done` after its rounds, `failed` with the farmer's error;
 * full with no trip home that could help after a harvest: partly done, with why).
 */
export function farmResult(s: FarmState, harvested: number, err: string | undefined): JobResult {
  if (s === 'failed' && harvested > 0 && err?.startsWith('inventory full')) return partial(`farming stopped after ${harvested} harvested: ${err}`, { got: harvested });
  if (s === 'failed') return failed(`farming stopped: ${err ?? 'an error (the log has it)'}`, { got: harvested });
  return done(`${harvested} harvested`, { got: harvested });
}

export class FarmProcess extends BaseProcess {
  readonly name = 'farm';
  readonly kind = 'user' as const;
  override readonly survivesDeath = true;
  readonly result: Promise<FarmState>;
  readonly outcome: Promise<JobResult>;
  readonly task: FarmTask;
  readonly opts: FarmOptions;
  private resolve!: (s: FarmState) => void;
  private started = false;

  constructor(task: FarmTask, opts: FarmOptions) {
    super();
    this.task = task;
    this.opts = opts;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (s) => farmResult(s, this.task.stats.harvested, this.task.lastError));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(): void {
    if (!this.started) {
      this.started = true;
      void this.task.start(this.opts).then((s) => {
        // stop() resolves through onStopped; a failure (or maxRounds) ends the process here
        if (this.done) return;
        this.finish();
        this.resolve(s);
      });
      return;
    }
    this.task.resume();
  }

  protected halt(why: 'pause' | 'stop'): void {
    if (why === 'pause') this.task.pause();
  }

  protected override onStopped(_reason: StopReason): void {
    if (this.started) this.task.stop();
    this.resolve('stopped');
  }

  /** Waiting for crops to grow: the bot stands, the keepalive nudge may run. */
  idle(): boolean {
    return this.task.state === 'waiting' || this.task.state === 'full';
  }

  /** Decision 0152: the crops growing is a wait on purpose (a full inventory is not: it waits for the owner for good). */
  waitingFor(): string | undefined {
    return this.task.state === 'waiting' ? 'waiting for the crops to grow' : undefined;
  }

  /** The work clock's count (watchdog.ts WorkWatch): the crops harvested. */
  workSignal(): number {
    return this.task.stats.harvested;
  }

  behaviour(): string {
    return `farming (${this.task.stats.harvested} harvested)`;
  }

  status(): ProcessStatus {
    const s = this.task.stats;
    const c = this.opts.center;
    const state = this.controlled ? this.task.state : this.started ? 'paused' : 'waiting';
    const follow = this.opts.follow ? `, following (${this.task.areas.length} area${this.task.areas.length === 1 ? '' : 's'})` : '';
    return { line: `farm r=${this.opts.radius ?? 8} at ${fmtC(c)}${follow}: ${s.harvested} harvested, ${s.planted} planted, ${s.boneMealUsed} bone meal, ${plural(s.trips, 'trip')} (${state})` };
  }
}

function fmtC(c: Vec3): string {
  return `${Math.floor(c.x)} ${Math.floor(c.y)} ${Math.floor(c.z)}`;
}
