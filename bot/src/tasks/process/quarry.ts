// `!quarry` / `!tunnel` as a user process of the afk task (docs/dev/mining.md "Quarry and tunnel").
// Pre-empted (guard, flee, night, eating, a newer command, `!pause`) = QuarryJob.pause() (the runner's
// skill is cancelled); resumed = QuarryJob.resume() (the current slice is planned again from where the
// bot stands, after walking back to the job when it is far). The stash step runs like mine's
// (tasks/process/stashStep.ts): the dug blocks' items are the produce (kept, packed first) unless
// `quarryKeepStone` is off, and then the job's collects leave the junk on the ground (else they pick up
// what the stash step dropped), keeping only enough throwaway blocks for the keeper's reserve. Still full after the
// stash step: a trip home (skills/home/trip.ts; a tunnel keeps its torches) and back to the slice it was on. It ends by
// itself (every slice, a blocked tunnel, no pickaxe, full with no home or no room there)
// or with `!quarry stop` / `!tunnel stop` / `!stop`. A death drops it.
import { isStashJunk } from '../../skills/container/stash.ts';
import { minedItem } from '../../skills/items/catalog.ts';
import type { TagLike } from '../../chat/levels.ts';
import type { QuarryJob, QuarryState } from '../../skills/mine/quarry.ts';
import { THROWAWAY_BLOCKS } from '../../skills/survival/keeper.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { StashStep } from './stashStep.ts';
import type { Vec3 } from '../../world/types.ts';
import { done, failed, partial, reasonWords, type JobResult } from './result.ts';

/** Decision 0150: how a quarry or a tunnel ended (`dug`, `skipped` cells; `summary` its line with the skip reasons). */
export function quarryResult(s: QuarryState, dug: number, skipped: number, summary: string, err: string | undefined): JobResult {
  if (s === 'done') return skipped > 0 ? partial(`${summary}: ${skipped} cell${skipped === 1 ? '' : 's'} left (next to liquid or unsafe)`, { got: dug }) : done(undefined, { got: dug });
  const why = `${summary}: ${err === 'inventory full' ? reasonWords('inventory_full') : (err ?? 'it stopped')}`;
  return dug > 0 ? partial(why, { got: dug }) : failed(why);
}

/** What the job's collects pick up: everything with quarryKeepStone on; else no junk, but throwaway blocks while short of the reserve. */
export function quarryTakes(name: string, keepStone: boolean, throwawayShort: boolean): boolean {
  if (keepStone || !isStashJunk(name)) return true;
  return throwawayShort && THROWAWAY_BLOCKS.includes(name.replace(/^minecraft:/, ''));
}

export class QuarryProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name: string;
  readonly job: QuarryJob;
  readonly result: Promise<QuarryState>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (s: QuarryState) => void;
  private started = false;
  private readonly stash = new StashStep();
  /** Setting `quarryKeepStone`: stone, cobblestone, deepslate, ... are produce (else junk for the stash step). */
  private readonly keepStone: () => boolean;
  /** The job's line to its owner (the trip home's start line); set by the command. */
  note: ((line: string, tag: TagLike) => void) | undefined;
  /**
   * Track RF62 (Realm check 58): a step before the first dig (the command's shovel step: a usable shovel out of the home
   * chests or crafted for a box of many dirt, sand and gravel cells); its line, if any, goes to `note`. A pause in it runs
   * it again on the resume.
   */
  prep: ((cancelled: () => boolean) => Promise<string | undefined>) | undefined;
  /** Cancels the skill `prep` is running. */
  cancelPrep: (() => void) | undefined;
  private prepped = false;

  constructor(job: QuarryJob, keepStone: () => boolean = () => true) {
    super();
    this.job = job;
    this.name = job.spec.kind;
    this.keepStone = keepStone;
    job.take = (n) => quarryTakes(n, this.keepStone(), job.throwawayShort());
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (s) => quarryResult(s, job.stats.dug, job.stats.skipped.size, job.summary(), job.lastError));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    if (!this.started && this.prep && !this.prepped) {
      const cancelled = (): boolean => t !== this.token || this.done;
      void this.prep(cancelled).then(
        (line) => {
          if (cancelled()) return; // (paused: the resume runs it again)
          this.prepped = true;
          if (line) this.note?.(line, 'normal');
          this.run(t);
        },
        () => {
          if (cancelled()) return;
          this.prepped = true;
          this.run(t);
        },
      );
      return;
    }
    if (!this.started) {
      this.started = true;
      void this.job.start().then((s) => {
        if (this.done) return;
        this.finish();
        this.resolve(s);
      });
      return;
    }
    this.job.resume();
  }

  /** The produce: what the dug blocks drop (stone-like blocks only with quarryKeepStone on). */
  wanted(name: string): boolean {
    const keep = this.keepStone();
    return this.job.dugNames().some((b) => minedItem(b) === name && (keep || !isStashJunk(name)));
  }

  /** Track RF11: where it digs (the stair head, else the box's middle at the start's height): a junk throw lands away from it. */
  walkGoal(): Vec3 | undefined {
    const s = this.job.spec;
    return s.exit ?? { x: Math.floor((s.box.min.x + s.box.max.x) / 2), y: s.start.y, z: Math.floor((s.box.min.z + s.box.max.z) / 2) };
  }

  tick(): void {
    const t = this.token;
    this.stash.check(
      this.manager,
      this.started && this.controlled && this.job.state === 'run',
      {
        label: this.name,
        wanted: (n) => this.wanted(n),
        pause: () => this.job.pause(),
        leave: () => this.job.surface(),
        resume: () => this.job.resume(),
        full: (why) => this.job.abort(why ?? 'inventory full'), // out of the pit first; the job's end ends the process (run)
        hold: () => (this.job.spec.kind === 'tunnel' ? ['torch'] : []),
        note: (l, tag) => this.note?.(l, tag),
      },
      () => t === this.token && !this.done,
    );
  }

  protected halt(why: 'pause' | 'stop'): void {
    if (!this.started) this.cancelPrep?.(); // the step before the first dig: its walk or craft ends now
    else if (why === 'pause') this.job.pause();
  }

  protected override onStopped(_reason: StopReason): void {
    if (this.started) this.job.stop();
    this.resolve('stopped');
  }

  /** The work clock's count (watchdog.ts WorkWatch): the cells dug. */
  workSignal(): number {
    return this.job.stats.dug;
  }

  behaviour(): string {
    return `${this.job.spec.label}: ${this.job.progress()}`;
  }

  /** Where the job is (small fields; a restart may go on from it with QuarryJob's `from`): the slice, the counts, the trips home. */
  checkpoint(): { kind: string; slice: number; slices: number; dug: number; skipped: number; trips: number } {
    return { kind: this.job.spec.kind, ...this.job.checkpoint(), trips: this.stash.trips };
  }

  status(): ProcessStatus {
    const state = this.stash.running ? 'stashing' : this.controlled ? this.job.state : this.started ? 'paused' : 'waiting';
    return { line: `${this.job.spec.label}: ${this.job.progress()} (${state})`, etaS: this.job.etaS() };
  }
}
