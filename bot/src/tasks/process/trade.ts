// docs/dev/trading.md, decision 0162: `!trade` and `!trades near` as a user process (PRIORITY.user 40). Flee, guard and
// night pre-empt it as usual; it carries on afterwards from what it has done (the trades made count).
import { BaseProcess, PRIORITY, type ProcessKind, type ProcessStatus, type StopReason } from './manager.ts';
import { counted, failed, type JobResult } from './result.ts';

import { plural } from '../../chat/style.ts';
export type TradeJob =
  | { kind: 'buy'; item: string; want: number }
  | { kind: 'sell'; item: string; want: number }
  /** `!trades near`: read the windows of the villagers within `radius` of the bot. */
  | { kind: 'read'; radius: number };

/** How a job ended, as the runner says it. */
export interface TradeOutcome {
  /** Items bought or sold (read: villagers read). */
  got: number;
  /** Items asked for (read: villagers found). */
  wanted: number;
  /** The end line (plain words; what to do when it fell short). */
  line: string;
  /** Why it stopped short, in words that say what would let it finish (for the result). */
  short?: string;
  /** Nothing was done for a reason other than a shortfall (no way there, no window): failed with this. */
  error?: string;
}

/** What the process drives (wired in chat/commands-trade.ts; faked in the unit tests). */
export interface TradeRunner {
  /** Run the job from where it stands; `progress` holds what earlier runs did (a resumed run adds to it). */
  go(cancelled: () => boolean, job: TradeJob, progress: TradeProgress): Promise<TradeOutcome>;
  /** Cancel the running walk. */
  cancel(): void;
  /** Blocks left on the current walk, for the status line. */
  remaining?(): number | undefined;
}

/** What the job has done so far (kept across a pre-emption). */
export interface TradeProgress {
  got: number;
  /** Emeralds paid or earned. */
  emeralds: number;
  /** Villagers read (`!trades near`), by id. */
  read: string[];
  /** What it does now, for !status. */
  doing: string;
}

const itemWord = (job: TradeJob): string => (job.kind === 'read' ? 'villagers' : job.item);

/** Decision 0150: how a trade job ended. */
export function tradeResult(o: TradeOutcome | undefined, job: TradeJob): JobResult {
  if (!o) return failed('the trade stopped before it ended: run it again');
  if (o.error && o.got <= 0) return failed(o.error, { got: 0, wanted: o.wanted });
  return counted(o.got, o.wanted, o.short ?? o.error ?? 'it stopped short', itemWord(job));
}

export class TradeProcess extends BaseProcess {
  readonly name = 'trade';
  readonly kind: ProcessKind = 'user';
  readonly result: Promise<TradeOutcome | undefined>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: TradeOutcome | undefined) => void;
  private readonly runner: TradeRunner;
  readonly job: TradeJob;
  readonly progress: TradeProgress = { got: 0, emeralds: 0, read: [], doing: 'starting' };
  private runs = 0;

  constructor(runner: TradeRunner, job: TradeJob) {
    super();
    this.runner = runner;
    this.job = job;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => tradeResult(r, job));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    this.runs++;
    const cancelled = () => t !== this.token || this.done;
    void this.runner.go(cancelled, this.job, this.progress).then(
      (o) => {
        if (cancelled()) return;
        this.finish();
        this.resolve(o);
      },
      () => {
        if (cancelled()) return;
        this.finish();
        this.resolve(undefined);
      },
    );
  }

  protected halt(): void {
    this.runner.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve(undefined);
  }

  private what(): string {
    const j = this.job;
    if (j.kind === 'read') return `read the villagers within ${j.radius} blocks`;
    return `${j.kind} ${j.want} ${j.item}`;
  }

  behaviour(): string {
    return this.job.kind === 'read' ? 'reading what the villagers near me trade' : `trading with a villager (${this.what()})`;
  }

  status(): ProcessStatus {
    const state = this.controlled ? 'running' : this.runs > 0 ? 'paused' : 'waiting';
    const left = this.controlled ? this.runner.remaining?.() : undefined;
    const n = this.job.kind === 'read' ? `${this.progress.read.length} read` : `${this.progress.got} of ${this.job.want}`;
    return { line: `trade: ${this.what()}: ${this.progress.doing}${left !== undefined ? `, ${plural(Math.round(left), 'block')} left` : ''}; ${n} (${state})` };
  }
}
