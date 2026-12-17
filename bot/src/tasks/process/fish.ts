// Track FD1, docs/food.md "Fishing": `!fish [n | minutes]` as a user process around one FishJob (skills/fish/job.ts).
// Pre-empted (guard, flee, night, a newer command, `!pause`) = the cast under way is reeled in and the walk cancelled;
// resumed = it walks back to the bank and casts on, the catch and the time fished kept. `!fish stop` and `!stop` end it.
import type { Logger } from '../../log.ts';
import type { FishJob, FishJobDeps } from '../../skills/fish/job.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { counted, done, failed, partial, type JobResult } from './result.ts';
import type { Progress } from './watchdog.ts';
import { plural } from '../../chat/style.ts';

/** How a fishing job ended (decision 0150): a count of catches, or the time asked for. */
export function fishResult(job: FishJob, stoppedWhy?: string): JobResult {
  const n = job.catches;
  if (stoppedWhy) return partial(stoppedWhy, { got: n });
  if (job.want !== undefined) return counted(n, job.want, job.why, 'catches');
  if (job.why.endsWith('min up')) return done(plural(n, 'catch', 'catches'), { got: n });
  return n > 0 ? partial(job.why, { got: n }) : failed(job.why || 'no catch', { got: 0 });
}

export class FishProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'fish';
  readonly result: Promise<FishJob>;
  readonly outcome: Promise<JobResult>;
  readonly job: FishJob;
  private resolve!: (j: FishJob) => void;
  private readonly d: FishJobDeps & { cancel(): void; afterJob?(): void };
  private readonly log: Logger | undefined;

  constructor(d: FishJobDeps & { cancel(): void; afterJob?(): void }, job: FishJob) {
    super();
    this.d = d;
    this.job = job;
    this.log = d.log;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (j) => fishResult(j));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    void this.job.run(this.d, () => t !== this.token).then(
      (over) => {
        if (!over || t !== this.token) return;
        this.finish();
        this.resolve(this.job);
        this.d.afterJob?.();
      },
      (err: unknown) => {
        this.log?.warn(`fish: ${err instanceof Error ? err.message : String(err)}`);
        this.job.why = 'an error (the log has it)';
        this.finish();
        this.resolve(this.job);
      },
    );
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    if (!this.job.why) this.job.why = 'stopped';
    this.resolve(this.job);
  }

  behaviour(): string {
    return this.job.line();
  }

  /** Decision 0152: the catches (and the casts: a cast with no bite is work too). */
  stallSignal(): Progress {
    return { value: `${this.job.stats.casts} ${this.job.catches}` };
  }

  workSignal(): number {
    return this.job.stats.casts;
  }

  status(): ProcessStatus {
    return { line: this.job.line() };
  }
}
