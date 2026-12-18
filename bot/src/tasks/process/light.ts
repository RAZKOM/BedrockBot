// Track LT1 (docs/light.md): `!light` in survival as a user process (priority user): the flee, a guard fight and the
// night rule pre-empt it like any command; a resume plans the area again from the world as it is (skills/light/job.ts).
import type { LightEnd, LightJob } from '../../skills/light/job.ts';
import { BaseProcess, PRIORITY, type ProcessStatus } from './manager.ts';
import { done, failed, partial, type JobResult } from './result.ts';

const torches = (n: number): string => `${n} torch${n === 1 ? '' : 'es'}`;

/** Decision 0150: how a `!light` ended: done only with no dark spot left in an area wholly seen (Track RF26). */
export function lightState(e: LightEnd): JobResult['state'] {
  if (!e.darkAfter && !e.unseen) return 'done';
  return e.placed ? 'partial' : 'failed';
}

/**
 * The end line of a `!light`: its state, what it placed, in how long, the spots still dark and why. Track RF26: the
 * state's head is the line's own (`light: done: ...`, `light: partly done: ...`, `light: failed: ...`: the job-end
 * wrapper says it as it is, never `light: done: light: ...`), and "no dark spawn spot left" only over an area seen.
 */
export function lightEndLine(label: string, e: LightEnd): string {
  const secs = Math.max(1, Math.round(e.ms / 1000));
  const state = lightState(e);
  const head = `light: ${state === 'partial' ? 'partly done' : state}: ${label}: ${e.placed ? `placed ${torches(e.placed)}` : 'no torch placed'} in ${secs} s`;
  if (state === 'done') return `${head}, no dark spawn spot left`;
  const unseen = e.unseen ? `; ${e.unseen} column${e.unseen === 1 ? '' : 's'} of the area not seen (not loaded): walk near ${e.unseen === 1 ? 'it' : 'them'} and run it again` : '';
  const dark = e.darkAfter ? `; ${e.darkAfter} spawn spot${e.darkAfter === 1 ? '' : 's'} ${e.unseen ? 'seen ' : ''}still dark` : '';
  return `${head}${dark}${unseen}${e.why ? ` (${e.why})` : ''}`;
}

/** Decision 0150: how a `!light` ended. */
export function lightResult(label: string, e: LightEnd): JobResult {
  const line = lightEndLine(label, e);
  const counts = { got: e.placed, wanted: e.planned };
  const state = lightState(e);
  return state === 'done' ? done(line, counts) : state === 'partial' ? partial(line, counts) : failed(line, counts);
}

export class LightProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'light';
  readonly job: LightJob;
  readonly label: string;
  readonly result: Promise<LightEnd>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (e: LightEnd) => void;
  private readonly cancel: () => void;

  constructor(job: LightJob, label: string, cancel: () => void) {
    super();
    this.job = job;
    this.label = label;
    this.cancel = cancel;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (e) => lightResult(label, e));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    void this.job.run(() => t !== this.token).then(
      (e) => {
        if (t !== this.token) return;
        this.finish();
        this.resolve(e);
      },
      (err: unknown) => {
        if (t !== this.token) return;
        this.finish();
        this.resolve({ placed: this.job.placed, planned: this.job.planned ?? 0, darkBefore: this.job.darkBefore ?? 0, darkAfter: this.job.last?.dark ?? 0, why: err instanceof Error ? err.message : String(err), ms: 0 });
      },
    );
  }

  protected halt(): void {
    this.cancel();
  }

  protected override onStopped(): void {
    this.resolve({ placed: this.job.placed, planned: this.job.planned ?? 0, darkBefore: this.job.darkBefore ?? 0, darkAfter: this.job.last?.dark ?? 0, ms: 0 });
  }

  status(): ProcessStatus {
    return { line: `light ${this.label}: ${this.job.progress()}` };
  }
}
