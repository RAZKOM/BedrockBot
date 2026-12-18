// docs/dev/home.md "Bring", decision 0040: `!bring` as a user process (PRIORITY.user 40).
// Two phases, each run again from scratch after a pre-emption (flee, guard, night, a newer command,
// !pause): the withdrawal plans from the chest memory and the inventory (what is already carried
// counts, so a resumed withdrawal only takes what is still missing), the delivery walks to the player
// again from wherever the bot stands (the come logic: the tracked player, else the locator bar) or home.
import type { WithdrawReport } from '../../skills/home/logistics.ts';
import type { BringItem } from '../../skills/home/bring.ts';
import { BaseProcess, PRIORITY, type ProcessKind, type ProcessStatus, type StopReason } from './manager.ts';
import { counted, failed, partial, reasonWords, type JobResult } from './result.ts';

import { walkLeftWords } from './goto.ts'; // Track RF10 (F1): one wording
/** Decision 0150: how a bring ended: what it carried of `want` (a box counts as delivered whole), and where it went. */
export function bringResult(r: BringResult | undefined, job: BringJob): JobResult {
  if (!r) return failed(`the chest run or the walk failed: run it again from near home`);
  const got = r.withdraw.boxes.length > 0 ? Math.max(job.want, r.withdraw.carried) : r.withdraw.carried;
  const none = job.ender ? `no ${job.item.word} taken out of my ender chest${r.withdraw.reason ? ` (${r.withdraw.reason})` : ''}` : `no ${job.item.word} in the chests I know${r.withdraw.reason ? ` (${reasonWords(r.withdraw.reason)})` : ''}: put some in a home chest, or !chests scan`;
  if (!r.deliver) return failed(none, { got: 0, wanted: job.want });
  if (!r.deliver.ok) return failed(`got ${got} of ${job.want}, but the walk failed: ${reasonWords(r.deliver.reason)}`, { got, wanted: job.want });
  const to = 'player' in job.to ? job.to.player : 'home';
  if (r.deliver.at === 'home' && to !== 'home') return partial(`brought ${got} home, not to ${to}: ${r.deliver.fallback ?? 'they could not be reached'}`, { got, wanted: job.want });
  return counted(got, job.want, job.ender ? `only ${got} were in my ender chest` : `only ${got} were in the chests I know: put more in a home chest, or !chests scan`, job.item.word);
}

export interface BringJob {
  item: BringItem;
  want: number;
  /** A player name, or home. */
  to: { player: string } | { home: true };
  /** Track EC1: out of the bot's ender chest (`!bring ... from ender`), not the chests at home. */
  ender?: true;
}

export interface DeliverResult {
  ok: boolean;
  reason?: string;
  /** Where the items ended up: at the player (within 2 blocks) or at home. */
  at: 'player' | 'home';
  /** Why the bot went home instead of to the player (`Steve is not online`). */
  fallback?: string;
}

export interface BringResult {
  withdraw: WithdrawReport;
  deliver: DeliverResult | undefined;
}

/** What the process drives (wired in chat/commands-bring.ts; faked in the unit tests). */
export interface BringRunner {
  withdraw(cancelled: () => boolean, job: BringJob): Promise<WithdrawReport>;
  /** Walk to the player (within 2 blocks) or home. */
  deliver(cancelled: () => boolean, job: BringJob): Promise<DeliverResult>;
  /** Cancel the running skill (walk, follow). */
  cancel(): void;
  /** Blocks left on the current walk, for the status line. */
  remaining?(): number | undefined;
}

export type BringPhase = 'withdraw' | 'deliver';

/** Merge a resumed withdrawal's report into the earlier one. */
export function mergeWithdraw(a: WithdrawReport | undefined, b: WithdrawReport): WithdrawReport {
  if (!a) return b;
  const taken = { ...a.taken };
  for (const [k, v] of Object.entries(b.taken)) taken[k] = (taken[k] ?? 0) + v;
  return {
    ...b,
    ...(a.room && !b.room ? { room: a.room } : {}), // the room an interrupted run made
    taken,
    from: [...new Set([...a.from, ...b.from])],
    boxes: [...a.boxes, ...b.boxes],
    chests: a.chests + b.chests,
    requests: a.requests + b.requests,
    ms: a.ms + b.ms,
  };
}

export class BringProcess extends BaseProcess {
  readonly name = 'bring';
  readonly kind: ProcessKind = 'user';
  readonly result: Promise<BringResult | undefined>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: BringResult | undefined) => void;
  private readonly runner: BringRunner;
  readonly job: BringJob;
  phase: BringPhase = 'withdraw';
  report: WithdrawReport | undefined;
  private runs = 0;

  constructor(runner: BringRunner, job: BringJob) {
    super();
    this.runner = runner;
    this.job = job;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => bringResult(r, job));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  private target(): string {
    return 'player' in this.job.to ? this.job.to.player : 'home';
  }

  protected run(t: number): void {
    this.runs++;
    const cancelled = () => t !== this.token || this.done;
    const fail = () => {
      if (cancelled()) return;
      this.finish();
      this.resolve(undefined);
    };
    if (this.phase === 'withdraw') {
      void this.runner.withdraw(cancelled, this.job).then((rep) => {
        this.report = mergeWithdraw(this.report, rep); // an interrupted run's takes count too
        if (cancelled()) return;
        // nothing carried and no box taken: nothing to bring
        if (rep.carried <= 0 && this.report.boxes.length === 0) {
          this.finish();
          this.resolve({ withdraw: this.report, deliver: undefined });
          return;
        }
        this.phase = 'deliver';
        this.deliver(t);
      }, fail);
      return;
    }
    this.deliver(t);
  }

  private deliver(t: number): void {
    const cancelled = () => t !== this.token || this.done;
    void this.runner.deliver(cancelled, this.job).then(
      (d) => {
        if (cancelled()) return;
        this.finish();
        this.resolve({ withdraw: this.report!, deliver: d });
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

  behaviour(): string {
    return this.phase === 'withdraw' ? `taking ${this.job.item.word} out of ${this.job.ender ? 'my ender chest' : 'the chests'}` : `bringing ${this.job.item.word} to ${this.target()}`;
  }

  /** Track RF10 (F1): the blocks of the walk to the player still to go (`!status`), undefined while it takes from the chests. */
  walkLeft(): { blocks: number } | undefined {
    const left = this.controlled && this.phase === 'deliver' ? this.runner.remaining?.() : undefined;
    return left !== undefined ? { blocks: left } : undefined;
  }

  status(): ProcessStatus {
    const state = this.controlled ? 'running' : this.runs > 0 ? 'paused' : 'waiting';
    const left = this.walkLeft()?.blocks;
    const what = `bring ${this.job.want} ${this.job.item.word} to ${this.target()}`;
    const doing = this.phase === 'withdraw' ? `taking from ${this.job.ender ? 'my ender chest' : 'the chests'}` : `walking to ${this.target()}${left !== undefined ? `, ${walkLeftWords(left)}` : ''}`;
    return { line: `${what}: ${doing} (${state})` };
  }
}
