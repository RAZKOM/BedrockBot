// `!mine <block> [n]` as a user process of the afk task (docs/mining.md
// "As a process"). Pre-empted (guard, flee, night, a newer command, `!pause`) = MineTask.pause() (the
// running goto / dig is cancelled; a cancelled dig is not counted as a failure); resumed =
// MineTask.resume() (a fresh scan picks the nearest target again). It ends by itself (n mined, no
// seen ore left, low health, no pickaxe) or with `!mine stop` / `!stop` / a `!farm`. A death drops it.
// while the job explores for more ore (nothing known, below n) the status line says so with the
// round and the blocks dug (`mine iron_ore 212/1000: exploring (round 3, 420 blocks)`).
import type { TagLike } from '../../chat/levels.ts';
import type { MineOptions, MineState, MineTask } from '../../skills/mine/miner.ts';
import { minedItem } from '../../skills/items/catalog.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { StashStep } from './stashStep.ts'; // the stash step, shared with the quarry
import { counted, reasonWords, type JobResult } from './result.ts';

/** Decision 0150: how a mine ended (`got` the blocks mined of `want`), with what would let it finish. */
export function mineResult(s: MineState, got: number, want: number, block: string, err: string | undefined): JobResult {
  const short =
    s === 'none_left' ? `no more ${block} known near: explore further, or mine elsewhere`
    : s === 'no_pickaxe' ? `no pickaxe that can mine ${block} is carried: craft or bring one`
    : s === 'low_health' ? reasonWords('low_health')
    : err === 'inventory full' ? reasonWords('inventory_full')
    : (err ?? 'it stopped before the count');
  return counted(got, want, short, block);
}

export class MineProcess extends BaseProcess {
  readonly name = 'mine';
  readonly kind = 'user' as const;
  readonly result: Promise<MineState>;
  readonly outcome: Promise<JobResult>;
  readonly task: MineTask;
  readonly opts: MineOptions;
  private resolve!: (s: MineState) => void;
  private started = false;
  /** The job's line to its owner (the trip home's start line); set by the command. */
  note: ((line: string, tag: TagLike) => void) | undefined;

  constructor(task: MineTask, opts: MineOptions) {
    super();
    this.task = task;
    this.opts = opts;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (s) => mineResult(s, this.task.stats.mined, this.opts.count ?? 1, [...this.task.names][0] ?? this.opts.block, this.task.lastError));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(): void {
    if (!this.started) {
      this.started = true;
      void this.task.start(this.opts).then((s) => {
        if (this.done) return;
        this.finish();
        this.resolve(s);
      });
      return;
    }
    this.task.resume();
  }

  /** the stash step (tasks/process/stashStep.ts, shared with the quarry). */
  private readonly stash = new StashStep();

  /**
   * docs/dev/get.md "Stash": every tick in control, when fewer than 2 inventory slots are free
   * (also right at the start), pause the task, run the stash step (chest, shulker box, drop junk) and
   * resume; still full: a trip home and back (skills/home/trip.ts), then on; no home or no room there: the job ends
   * with why. A pre-emption cancels the step (the manager's
   * control change, commands-get) and the next tick in control checks again.
   */
  tick(): void {
    const t = this.token;
    const names = this.task.names;
    this.stash.check(
      this.manager,
      this.started && this.controlled && this.task.running && this.task.state !== 'collect',
      {
        label: 'mine',
        wanted: (n) => [...names].some((b) => minedItem(b) === n),
        pause: () => this.task.pause(),
        resume: () => this.task.resume(),
        full: (why) => {
          this.task.stop();
          this.task.state = 'failed';
          this.task.lastError = why ?? 'inventory full';
          this.finish();
          this.resolve('failed');
        },
        note: (l, tag) => this.note?.(l, tag),
      },
      () => t === this.token && !this.done,
    );
  }

  protected halt(why: 'pause' | 'stop'): void {
    if (why === 'pause') this.task.pause();
  }

  protected override onStopped(_reason: StopReason): void {
    if (this.started) this.task.stop();
    this.resolve('stopped');
  }

  behaviour(): string {
    return `mining ${this.task.stats.mined}/${this.opts.count ?? 1} ${[...this.task.names][0] ?? this.opts.block}`;
  }

  /** The work clock's count (watchdog.ts WorkWatch): the blocks mined. */
  workSignal(): number {
    return this.task.stats.mined;
  }

  /** Decision 0153: the blocks mined so far (a resumed job asks only for the rest). */
  jobCounts(): { got: number; wanted: number } {
    return { got: this.task.stats.mined, wanted: this.opts.count ?? 1 };
  }

  /** Where the job is (small fields; a restart may go on with the count still wanted): mined of want, the trips home. */
  checkpoint(): { block: string; mined: number; want: number; trips: number } {
    return { block: [...this.task.names][0] ?? this.opts.block, mined: this.task.stats.mined, want: this.opts.count ?? 1, trips: this.stash.trips };
  }

  status(): ProcessStatus {
    const s = this.task.stats;
    const want = this.opts.count ?? 1;
    const state = this.controlled ? this.task.state : this.started ? 'paused' : 'waiting';
    const elapsedS = s.startedAt !== undefined ? (Date.now() - s.startedAt) / 1000 : 0;
    const etaS = s.mined > 0 && elapsedS > 0 ? ((want - s.mined) * elapsedS) / s.mined : undefined;
    const vein = this.task.vein ? `, vein ${this.task.vein.done}/${this.task.vein.size}` : '';
    const what = this.task.quotas.length > 1 ? `mine: ${this.task.quotaLine()}` : `mine ${[...this.task.names][0] ?? this.opts.block} ${s.mined}/${want}`; // several kinds
    const explore = this.controlled ? this.task.exploreLine() : undefined; // `mine iron_ore 212/1000: exploring (round 3, 420 blocks)`
    if (explore) return { line: `${what}: ${explore}`, etaS };
    return { line: `${what} (${state}, ${s.blacklisted.length} skipped${vein})`, etaS };
  }
}
