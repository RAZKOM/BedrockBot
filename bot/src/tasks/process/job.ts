// The base every typed job stands on: a feature says what its work is, this says how a job behaves.
//
//   const job = processes.add(new Job(spec, bodyStop(d), log));   // one of a name: a newer one takes its place
//   registerJobCommand(d, { name: 'fish', parse, job, status });  // !fish <what> | stop | status
//
// What a feature need not think of: a pause cancels the body and the work is called again on the resume; an error ends the
// job as failed with its message, but one that comes from work a pause cut off ends nothing; a stop keeps what was got; the
// end line is said once, and not after the owner's own stop, which has its own answer.
import type { Logger } from '../../log.ts';
import { END_LINE } from '../../core/levels.ts';
import type { CommandDeps } from './deps.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { errorResult, failed, stopped, stopWhyOf, type JobResult } from './result.ts';
import type { Progress } from './watchdog.ts';

export interface JobSpec {
  name: string;
  /**
   * Does the work, or after a pause what is left of it. Checks `cut` after every wait and returns once it is true: the body
   * is no longer this job's. Returns how the job ended; what it returns after a cut is ignored.
   */
  work(cut: () => boolean): Promise<JobResult | undefined>;
  /** What it has got so far, and of how many when it was asked for a number. */
  counts(): { got: number; wanted?: number };
  /** The status line. */
  line(): string;
  /** The line it ends with. */
  endLine(): string;
  /** A number that grows with every piece of work done: the watchdog stops a job where it stands still. */
  steps(): number;
}

/** Ends whatever the body does: the fight, the walk, the skill. */
export const bodyStop = (d: Pick<CommandDeps, 'pve' | 'skills'>) => (): void => {
  if (d.pve?.combat.busy) d.pve.combat.cancel();
  if (d.pve?.mover.nav.busy) d.pve.mover.cancel();
  d.skills?.cancel();
};

export class Job extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name: string;
  readonly spec: JobSpec;
  readonly outcome: Promise<JobResult>;
  private settle!: (r: JobResult) => void;
  private error: string | undefined;
  private readonly stopBody: () => void;
  private readonly log: Logger;

  constructor(spec: JobSpec, stopBody: () => void, log: Logger) {
    super();
    this.name = spec.name;
    this.spec = spec;
    this.stopBody = stopBody;
    this.log = log;
    this.outcome = new Promise((r) => {
      this.settle = r;
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    const cut = (): boolean => t !== this.token;
    const work = async (): Promise<JobResult> => (await this.spec.work(cut)) ?? failed('it ended without saying how');
    void work()
      .catch((err: unknown) => {
        const r = errorResult(err);
        if (!cut()) {
          this.error = r.why;
          this.log.warn(`${this.name}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
        }
        return { ...r, ...this.spec.counts() };
      })
      .then((r) => {
        if (cut()) return;
        this.finish();
        this.settle(r);
      });
  }

  protected halt(): void {
    this.stopBody();
  }

  protected override onStopped(reason: StopReason): void {
    this.settle(stopped(reason, this.spec.counts(), stopWhyOf(this)));
  }

  endLine(): string {
    const { got, wanted } = this.spec.counts();
    return this.error ? `${this.name}: ${this.error} (${got}${wanted === undefined ? '' : ` of ${wanted}`} by then)` : this.spec.endLine();
  }

  stallSignal(): Progress {
    return { value: String(this.spec.steps()) };
  }

  workSignal(): number {
    return this.spec.steps();
  }

  status(): ProcessStatus {
    return { line: this.spec.line() };
  }
}

export interface JobCommand<W> {
  name: string;
  help: string;
  example: string;
  group: 'work';
  auto?: string;
  /** What may be typed, for the usage line. */
  usage: string;
  /** The words after the name as what is wanted, or what is wrong with them. */
  parse(args: readonly string[]): W | { error: string };
  /** The job for it, or why it cannot start. `start`: says the start line, once the job knows what it will do. */
  job(want: W, start: (line: string) => void): JobSpec | string;
  /** The status after the name; `running`: the job there is. */
  status(running: JobSpec | undefined): string;
}

/** `!name <what> | stop | status`. The job has its place before its work looks for anything, so `!stop` always reaches it. */
export function registerJobCommand<W extends object>(d: CommandDeps, c: JobCommand<W>): void {
  const { processes } = d;
  if (!processes) {
    d.chat.register({ name: c.name, help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking(c.name)) });
    return;
  }
  const running = (): Job | undefined => processes.find(c.name).find((p): p is Job => p instanceof Job && !p.done);
  d.chat.register({
    name: c.name,
    help: c.help,
    group: c.group,
    example: c.example,
    ...(c.auto ? { auto: c.auto } : {}),
    run: ({ reply, args }) => {
      const word = args.length === 1 ? args[0]!.toLowerCase() : '';
      const now = running();
      if (word === 'status') return reply(`${c.name}: ${c.status(now?.spec)}`);
      if (word === 'stop') {
        if (!now) return reply(`${c.name}: nothing to stop`);
        processes.stop(now, 'stopped');
        return reply(now.endLine());
      }
      const want = c.parse(args);
      if ('error' in want) return reply(`usage: !${c.name} ${c.usage} | stop | status (${String(want.error)})`);
      const spec = c.job(want, (line) => reply(line));
      if (typeof spec === 'string') return reply(`${c.name}: ${spec}`);
      const job = processes.add(new Job(spec, bodyStop(d), d.log));
      if (processes.paused) reply(`${c.name}: held (!resume starts it)`);
      void job.outcome.then((r) => {
        if (r.by !== 'owner' && r.by !== 'newer command') reply(job.endLine(), END_LINE);
      });
    },
  });
}
