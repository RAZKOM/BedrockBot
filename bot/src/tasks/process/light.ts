// Track LT1 (docs/light.md): `!light` in survival as a user process (priority user): the flee, a guard fight and the
// night rule pre-empt it like any command; a resume plans the area again from the world as it is (skills/light/job.ts).
import type { LightEnd, LightJob } from '../../skills/light/job.ts';
import { BaseProcess, PRIORITY, type ProcessStatus } from './manager.ts';
import { done, failed, partial, type JobResult } from './result.ts';

const torches = (n: number): string => `${n} torch${n === 1 ? '' : 'es'}`;

/** The end line of a `!light`: what it placed, in how long, and the spots still dark. */
export function lightEndLine(label: string, e: LightEnd): string {
  const secs = Math.max(1, Math.round(e.ms / 1000));
  const dark = e.darkAfter ? `; ${e.darkAfter} spawn spot${e.darkAfter === 1 ? '' : 's'} still dark${e.why ? ` (${e.why})` : ''}` : '';
  return `light: ${label}: ${e.placed ? `placed ${torches(e.placed)}` : 'no torch placed'} in ${secs} s${e.darkAfter ? '' : ', no dark spawn spot left'}${dark}`;
}

/** Decision 0150: how a `!light` ended. */
export function lightResult(label: string, e: LightEnd): JobResult {
  const line = lightEndLine(label, e);
  const counts = { got: e.placed, wanted: e.planned };
  if (!e.darkAfter) return done(line, counts);
  return e.placed ? partial(line, counts) : failed(line, counts);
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
