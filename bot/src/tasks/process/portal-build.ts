// Track NP1 (docs/nether.md "Building a portal"): `!portal build` as a user process (priority user): the flee, a guard
// fight and the night rule pre-empt it like any command; a resume runs the job again from the world as it is (the
// obsidian placed so far stays placed: skills/portal/job.ts). And `!get obsidian`'s lava route (skills/portal/lava.ts).
import type { PortalBuildEnd, PortalBuildJob } from '../../skills/portal/job.ts';
import type { LavaEnd, LavaObsidianJob } from '../../skills/portal/lava.ts';
import { BaseProcess, PRIORITY, type ProcessStatus } from './manager.ts';
import { done, failed, partial, type JobResult } from './result.ts';

const fmt = (p: { x: number; y: number; z: number }): string => `${p.x} ${p.y} ${p.z}`;

/** The end line of a portal build (`portal: built and lit at 10 64 3 (10 obsidian placed, 2 dug) in 41 s`). */
export function portalBuildLine(e: PortalBuildEnd): string {
  const secs = Math.max(1, Math.round(e.ms / 1000));
  const what = `${e.placed} obsidian placed${e.dug ? `, ${e.dug} dug` : ''}`;
  if (e.lit) return `portal: built and lit at ${fmt(e.base)} (${what}) in ${secs} s`;
  return `portal: not built: ${e.why ?? 'stopped'} (${what}, ${secs} s)`;
}

export class PortalBuildProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'portal-build';
  readonly job: PortalBuildJob;
  readonly result: Promise<PortalBuildEnd>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (e: PortalBuildEnd) => void;
  private readonly cancel: () => void;

  constructor(job: PortalBuildJob, cancel: () => void) {
    super();
    this.job = job;
    this.cancel = cancel;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (e) => (e.lit ? done(portalBuildLine(e), { got: 1, wanted: 1 }) : failed(portalBuildLine(e), { got: 0, wanted: 1 })));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    void this.job.run(() => t !== this.token || this.done).then(
      (e) => {
        if (t !== this.token || this.done) return;
        this.finish();
        this.resolve(e);
      },
      (err: unknown) => {
        if (t !== this.token || this.done) return;
        this.finish();
        this.resolve({ lit: false, placed: this.job.placed, dug: this.job.dug, base: this.job.base, axis: this.job.frame.axis, why: err instanceof Error ? err.message : String(err), ms: 0 });
      },
    );
  }

  protected halt(): void {
    this.cancel();
  }

  protected override onStopped(): void {
    this.resolve({ lit: false, placed: this.job.placed, dug: this.job.dug, base: this.job.base, axis: this.job.frame.axis, why: 'stopped', ms: 0 });
  }

  status(): ProcessStatus {
    return { line: `portal build at ${fmt(this.job.frame.origin)}: ${this.job.progress()}` };
  }
}

/** The end line of the lava route (`get obsidian: 4 got (4 made from lava, 4 dug) in 52 s`). */
export function lavaObsidianLine(e: LavaEnd, want: number): string {
  const secs = Math.max(1, Math.round(e.ms / 1000));
  // (Track RF32: the made blocks still on the lava, said)
  const left = e.left ? `; ${e.left} made obsidian left on the lava` : '';
  return `get obsidian: ${e.got}/${want} got (${e.made} made from lava, ${e.dug} dug) in ${secs} s${e.why ? `; ${e.why}` : ''}${left}`;
}

/** Track NP1: `!get obsidian` by water on still lava (obsidianFromLava), a user process like the mine it stands for. */
export class LavaObsidianProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'obsidian';
  readonly job: LavaObsidianJob;
  readonly result: Promise<LavaEnd>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (e: LavaEnd) => void;
  private readonly cancel: () => void;

  constructor(job: LavaObsidianJob, cancel: () => void) {
    super();
    this.job = job;
    this.cancel = cancel;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (e) => {
      const line = lavaObsidianLine(e, job.want);
      const counts = { got: e.got, wanted: job.want };
      return e.got >= job.want ? done(line, counts) : e.got > 0 ? partial(line, counts) : failed(line, counts);
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    void this.job.run(() => t !== this.token || this.done).then(
      (e) => {
        if (t !== this.token || this.done) return;
        this.finish();
        this.resolve(e);
      },
      (err: unknown) => {
        if (t !== this.token || this.done) return;
        this.finish();
        this.resolve({ made: this.job.made, dug: this.job.dug, got: this.job.got, why: err instanceof Error ? err.message : String(err), ms: 0 });
      },
    );
  }

  protected halt(): void {
    this.cancel();
  }

  protected override onStopped(): void {
    this.resolve({ made: this.job.made, dug: this.job.dug, got: this.job.got, why: 'stopped', ms: 0 });
  }

  status(): ProcessStatus {
    return { line: `obsidian from lava: ${this.job.progress()}` };
  }
}
