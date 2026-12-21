// The job queue (decision 0115, docs/queue.md): an ordered list of the owner's commands that the bot runs one
// after another, as if the owner typed each one when the one before it had ended. It lives in the bot, not in the
// page: the chat (`!queue`, chat/commands-queue.ts) and the panel's Activity (health/panel/jobs.ts) use the same
// object, and it is kept in the config directory across restarts.
//
//   const q = new JobQueue(ports);              // ports: run a command as the owner, the process manager, the jobs
//   q.add('!get kit iron', 'Steve', 'chat');    // refused at once for what cannot be queued (QUEUE_REFUSE)
//   q.tick(now);                                // every POLL_MS: start the next job, watch the running one
//
// Rules (each has its reason in docs/queue.md):
// - A job is a command line the chat already understands. It runs through the chat handler as the first owner, so
//   it does exactly what the typed command does; the process manager's priorities (flee, guard, the night, the
//   reflex, the flight) stay as they are: the queue never moves the body itself.
// - One job at a time. The next starts only when the bot is free: no user process, no multi-step job (the obtain
//   job, `!mend`), nothing auto in control (a fight, the night, a chore, the walk home), and it has been free for
//   GAP_MS, so a due chore takes its turn between two jobs. A chore or the walk home that holds the bot longer than
//   HOLD_MAX_MS is pre-empted by the next job (as a typed command would); a fight, a flight and the night never are.
// - A job's end: the work it started (the user processes added after its dispatch, or the obtain or mend job it
//   started) has gone and stayed gone SETTLE_MS; a command that starts no work ends when its reply has come and
//   REPLY_QUIET_MS passed (or START_MAX_MS with no reply). The state comes from the process's result (events/jobs.ts
//   outcomeOf), the obtain job's end line, else the reply's words (lineState).
// - A command the owner types (in the game, the panel or Discord) that does work holds the queue while that work runs;
//   when it has ended the queue goes on by itself and says so in one line (a typed `!stop` pauses it instead). The
//   running job is left to the process manager (a newer command stacks over it or replaces it) and watched to its end.
// - A job that fails: the next one runs (onFail `next`, the default), or the queue pauses (`stop`).
// - A restart: the job that was running is not run again (it may have half done its work): it is ended `cancelled`
//   with the reason, and the queue goes on by its onFail rule (`!queue retry <id>` puts it back).
// - decision 0116: every job's start and end is an event (queue.started, queue.finished, queue.failed: the away
//   timeline groups by them). With `ask` (askOwner on) a failed job asks the owner retry / next / stop and the queue
//   holds until the answer; unanswered, the onFail rule decides, as without the question.
// - decision 0115 addendum: a job runs in its own command scope (core/scope.ts), and only the lines said in it
//   (its replies, its processes', its multi-step job's) are the job's: a reply to a command typed meanwhile in the game,
//   the panel or Discord is never a job's end line.
// - Decision 0153 (tasks/retry.ts): a try that a restart, a lost connection, a death or a failure that passes by itself
//   ended is tried again (at most retryMax times, 10 s then 60 s apart), as the same job going on from what it had done
//   (`try 2 of 3`); the counts of a counting job are kept in the file while it runs, so a restart reads them. A command
//   typed outside the queue that a restart or a death cut short is told of once (resumeTyped: queued and resumed).
import { events } from '../events/bus.ts';
import { resultPromise } from '../events/jobs.ts';
import { done as doneResult, failed as failedResult, lineResult, lineState, stateWord, type EndedBy, type JobResult } from './process/result.ts'; // decision 0150
import { clipText } from '../events/registry.ts';
import { cutWords, strip } from '../core/style.ts';
import { silentLogger, type Logger } from '../log.ts';
import type { AskAnswer, AskSpec } from './ask.ts';
import { currentScope, inScope, newScope, playerPerson, type CommandScope } from '../core/scope.ts';
import { currentTag, toTag, type TagLike } from '../core/levels.ts';
import { hideCommandText, isInstantBuild } from '../chat/roles.ts';
import { type Role } from '../core/role.ts';
import { PRIORITY, type Process } from './process/manager.ts';
import { causeText, keepsText, resumePlan, retryCause, retryDelayMs, typedNote, type Progress, type ResumePlan, type RetryCause, type TryEnd } from './retry.ts'; // decision 0153

/** Decision 0150: `partial` = ended by itself short of its goal (it counts as a failure for onfail and askOwner). */
export type JobState = 'waiting' | 'running' | 'done' | 'partial' | 'failed' | 'skipped' | 'cancelled';
export type JobVia = 'chat' | 'panel' | 'console' | 'discord'; // discord
/** How a job's end was known: its processes, a multi-step job's end line, its reply, or the queue ended it. */
export type JobEndHow = 'process' | 'job' | 'reply' | 'restart' | 'limit' | 'removed' | 'brake' | 'none';
export type OnFail = 'next' | 'stop';

export interface QueueJob {
  id: number;
  /** The command line as it runs (`!get kit iron`). */
  command: string;
  /** Who added it (`Steve`, `console`). */
  by: string;
  via: JobVia;
  addedAt: number;
  state: JobState;
  startedAt?: number | undefined;
  endedAt?: number | undefined;
  /** The end line: the last reply of the job, or what the queue saw. */
  end?: string | undefined;
  how?: JobEndHow | undefined;
  /** Decision 0150: why it ended so, in a plain sentence (what would let it finish when it fell short or failed). */
  why?: string | undefined;
  /** Who or what ended it when it did not end by itself (the owner, a newer command, a death, a restart, the limit). */
  endedBy?: EndedBy | undefined;
  /** What it got of what it was asked for, when the job counts (decision 0153: kept while it runs, all its tries). */
  got?: number | undefined;
  wanted?: number | undefined;
  /** Decision 0153: the try that runs or comes next (absent: the first). */
  try?: number | undefined;
  /** Decision 0153: the most tries it gets (1 + retryMax when it was first tried again). */
  tries?: number | undefined;
  /** Decision 0153: a waiting try starts no sooner than this. */
  retryAt?: number | undefined;
  /** Decision 0153: what the tries before had got (a counting kind): the running try's count is added to it. */
  base?: number | undefined;
  /** Decision 0153: the line the next try runs when it is not the command (`!mine 24 iron_ore`, `!build resume`). */
  next?: string | undefined;
  /** Decision 0153: the process the next try takes over when it is there (a build that went on by itself). */
  adopt?: string | undefined;
  /** The role of whoever queued it (chat/roles.ts): the job's commands are checked against it. Absent (an older file): an owner. */
  role?: Role | undefined;
}

/** Decision 0153: a command typed outside the queue whose work runs (the file keeps it: a restart tells of it). */
export interface TypedRecord {
  command: string;
  by: string;
  via: JobVia;
  at: number;
  got?: number | undefined;
  wanted?: number | undefined;
}

/** What the file keeps (and a restart reads). */
export interface QueueData {
  v: 1;
  paused: boolean;
  why?: string | undefined;
  onFail: OnFail;
  nextId: number;
  jobs: QueueJob[];
  /** Decision 0153: typed commands whose work was running. */
  typed?: TypedRecord[] | undefined;
}

/** Waiting jobs at most. */
export const QUEUE_MAX = 32;
/** Ended jobs kept (the newest). */
export const HISTORY_KEEP = 20;
/** A command line's length at most (the chat's own limit is 256 with the prefix and `queue add`). */
export const COMMAND_MAX = 200;
/** A command that only answers (`!set`, `!wp`): its reply must have come this long after the dispatch ... */
export const START_MS = 1500;
/** ... a command that does work but started none (a refusal): this long (a process may start a few seconds late). */
export const START_WORK_MS = 5000;
/** ... and nothing more said for this long. */
export const REPLY_QUIET_MS = 1000;
/** A command that started no work and said nothing has ended after this. */
export const START_MAX_MS = 20_000;
/** The work a job started must stay gone this long (a job's next step may come a moment later). */
export const SETTLE_MS = 2000;
/** The bot must be free this long between two jobs (a chore checks every second and wants a few quiet seconds). */
export const GAP_MS = 5000;
/** A chore or the walk home holding the bot longer than this is pre-empted by the next job. */
export const HOLD_MAX_MS = 20 * 60_000;
/** A job that runs longer than this is stopped (a net under the end detection; the obtain job's kit takes up to 30 min). */
export const JOB_MAX_MS = 3 * 3600_000;
/** The queue's tick. */
export const POLL_MS = 250;
/** End lines are cut to this length. */
export const LINE_MAX = 200;
/** Decision 0153: a try that fails within this long of the connection being down was ended by the lost connection. */
export const DROP_RECENT_MS = 30_000;
/** Decision 0153: typed commands followed at once (the newest). */
export const TYPED_MAX = 3;
/** Decision 0153: a multi-step job (the obtain job) that starts this soon after a typed command is that command's. */
export const TYPED_OWN_MS = 2000;
/** Decision 0153: a multi-step job's end line that says a death ended it (the obtain job's `stopped by a death`). */
const DEATH_RE = /\bstopped by a death\b|\bthe bot died\b/i;

/**
 * Commands the queue never holds, and why (refused at `!queue add`). Each either never ends by itself, acts on the
 * running work, waits for the owner, or is the queue's own.
 */
export const QUEUE_REFUSE: Readonly<Record<string, string>> = {
  queue: 'the queue does not hold its own commands',
  goals: 'it only answers: type it',
  stop: 'it acts on the running work: type it when you want it',
  pause: 'it acts on the running work: type it when you want it (or !queue pause)',
  resume: 'it acts on the running work: type it when you want it',
  quit: 'it ends the bot',
  follow: 'it never ends by itself',
  learn: 'it records a flight the owner flies',
  test: 'the test bench runs its own series',
  do: 'a plan of commands waits for !yes: queue the commands themselves',
  yes: 'it answers a plan that waits',
  no: 'it answers a plan that waits',
  answer: 'it answers a question that waits',
  brake: 'it acts on the running work: type it when you want it', // decision 0152
};

/** Commands that, typed, never pause the queue: they only answer or switch, or (`quit`) end the bot, whose restart has its own rule. */
export const QUEUE_REPLY_ONLY: ReadonlySet<string> = new Set(['status', 'pos', 'help', 'commands', 'health', 'inv', 'stock', 'boxes', 'set', 'wp', 'shelter', 'mode', 'colors', 'panel', 'queue', 'goals', 'pause', 'resume', 'guard', 'quit', 'answer', 'brake', 'role', 'say', 'run']); // role, say, run: decision 0155
/** First arguments that make any command only answer (`!get status`, `!sleep on`). */
const REPLY_ARGS: ReadonlySet<string> = new Set(['status', 'list', 'show', 'help', 'on', 'off']);

/** Why `!name args` cannot be queued, or undefined when it can. `has`: the command is registered. */
export function queueRefusal(name: string, args: readonly string[], has: (name: string) => boolean): string | undefined {
  const n = name.toLowerCase();
  const a = (args[0] ?? '').toLowerCase();
  if (!has(n)) return `no command !${n}`;
  const r = QUEUE_REFUSE[n];
  if (r) return r;
  if (a === 'stop') return 'it acts on the running work: type it when you want it';
  // `!farm [radius]` follows the field and ends once nothing is ready; `wait` stays and looks again every minute
  if (n === 'farm' && args.some((w) => w.toLowerCase() === 'wait')) return 'it waits for crops until stopped (!farm without wait ends once nothing is ready)';
  return operatorRefusal(n, args);
}

/**
 * Decision 0157: an operator command changes the world at once, so the queue holds it only with `yes` at the end (its
 * preview seen first: typed, or the panel's); a bare `yes` / `no` answers a preview that waits. `!light` too (decision
 * 0174: its preview waits for a yes, so queued without one it would end having placed nothing).
 */
function operatorRefusal(n: string, args: readonly string[]): string | undefined {
  const a = (args[0] ?? '').toLowerCase();
  // Track B33: an instant build (`!build ... instant yes`) is one too; another build is the builder's own
  if (n === 'build') {
    if (!isInstantBuild(args)) return undefined;
    if (args.length === 1) return 'it answers a preview that waits: type it';
    if ((args.at(-1) ?? '').toLowerCase() !== 'yes') return 'it changes the world at once: see its preview first (type !build ... instant), then queue it with yes at the end';
    return undefined;
  }
  // Track LT1: `!light` asks first (its torch count), survival or instant: queued with yes at the end only
  if (n === 'light') {
    if (['status', 'stop'].includes(a)) return undefined;
    if (args.length === 1 && (a === 'yes' || a === 'no')) return 'it answers a preview that waits: type it';
    if ((args.at(-1) ?? '').toLowerCase() !== 'yes') return 'it asks first: see its preview (type !light ...), then queue it with yes at the end';
    return undefined;
  }
  const changes = n === 'fill' || n === 'empty' || n === 'clone' || n === 'undo' || (n === 'structure' && (a === 'load' || a === 'yes' || a === 'no'));
  if (!changes || (n === 'undo' && (a === 'list' || a === 'yes') && args.length === 1)) return undefined;
  if (args.length === 1 && (a === 'yes' || a === 'no')) return 'it answers a preview that waits: type it';
  if ((args.at(-1) ?? '').toLowerCase() !== 'yes') return `it changes the world at once: see its preview first (type !${n} ...), then queue it with yes at the end`;
  return undefined;
}

/** A typed `!name args` that does work (it moves the bot or starts a job): it pauses the queue. */
export function typedWork(name: string, args: readonly string[]): boolean {
  const n = name.toLowerCase();
  const a = (args[0] ?? '').toLowerCase();
  if (QUEUE_REPLY_ONLY.has(n)) return false;
  if (a && REPLY_ARGS.has(a)) return false;
  if (n === 'home' && a !== 'go') return false; // `!home` shows it, `!home set` sets it
  if (n === 'chests' && a !== 'scan') return false;
  return true;
}

/** The state a reply-only command gives (its words; decision 0150: an explicit shortfall is never done). */
export { lineState };

const clip = (s: string): string => cutWords(s, LINE_MAX);

/** `!queue`'s ended line at most (a chat reply is cut at 256 characters: Chat's maxReplyLength). */
export const ENDED_LINE = 250;

/**
 * The room each why gets in `!queue`'s ended line (`budget`: the characters the whys may take in all): the short ones
 * whole, the rest share what is left equally.
 */
export function whyRoom(lengths: readonly number[], budget: number): number[] {
  const out = lengths.map(() => 0);
  let left = Math.max(0, budget);
  const order = lengths.map((n, i) => ({ n, i })).sort((a, b) => a.n - b.n);
  order.forEach(({ n, i }, k) => {
    const give = Math.min(n, Math.floor(left / (order.length - k)));
    out[i] = give;
    left -= give;
  });
  return out;
}

/** A multi-step job the chat starts (the obtain job of `!get`, `!mend`): its processes come and go between steps. */
export interface JobHolder {
  name: string;
  /** The job object now (undefined: none runs). */
  current(): object | undefined;
  /** Its end line once it ends, when the holder hands one out (the obtain job's `result`). */
  end?(job: object): Promise<string> | undefined;
  /** Decision 0150: how it ended (the obtain job's end line read with its steps, the mend job's report). */
  outcome?(job: object): Promise<JobResult> | undefined;
  /** Stop that job (a running queue job removed). */
  stop?(job: object): void;
  /** Its status line (the panel's running job). */
  status?(job: object): string | undefined;
}

export interface QueuePorts {
  /** Run one command line (with its prefix) as the owner; false when nobody can run it (no owner). */
  run(command: string): boolean;
  /** The command is registered. */
  has(name: string): boolean;
  prefix?: string;
  userProcesses(): readonly Process[];
  stopProcess(p: Process): void;
  /** The process in control. */
  active(): Pick<Process, 'name' | 'kind' | 'priority'> | undefined;
  holders: readonly JobHolder[];
  /** In the game, alive and ready: a job may start. */
  ready(): boolean;
  /** The bot is dead now (a death while a job runs fails a job its process ended as interrupted). */
  dead?(): boolean;
  /** Decision 0153: connected and in the game, dead or alive (false while the connection is down). */
  online?(): boolean;
  /** Decision 0153: the most times a job is tried again (the retryMax setting); absent: never (each try is final). */
  retryMax?(): number;
  /** Decision 0153: a typed command a restart or a death cut short goes into the queue and on (the resumeTyped setting). */
  resumeTyped?(): boolean;
  /** Decision 0153: the command scope a user process was added in (a typed command's own work). */
  scopeOf?(p: Process): CommandScope | undefined;
  /** One line to the owner (past the chat's rate limit); `level` (decision 0151) quiet unless given. */
  say(m: string, level?: 'quiet' | 'normal'): void;
  now?(): number;
  /** Keep the data (the file); called after every change. */
  save?(d: QueueData): void;
  log?: Logger;
  /**
   * ask the owner (askOwner on: tasks/ask.ts with the askWaitS wait); undefined = do not ask (off). The
   * promise always resolves: with the answer, or with the default when the wait runs out.
   */
  ask?(spec: Omit<AskSpec, 'waitMs'>): Promise<AskAnswer> | undefined;
  /** a typed `!name args` is the answer to a question (`!yes` / `!no` taken by one): it does not pause the queue. */
  isAnswer?(name: string, args: readonly string[]): boolean;
  /** Decision 0152: the brake is on (why): no job starts (tasks/brake.ts); the queue's own pause is left as it is. */
  braked?(): string | undefined;
}

/** the question's key when a queued job failed (a newer failure replaces an older question). */
export const ASK_KEY = 'queue-fail';

/**
 * A command typed while the queue had work (a "Run now"): the queue holds until that command's work has ended, then
 * goes on by itself (docs/queue.md "A command typed meanwhile"). Not kept across a restart.
 */
interface TypedHold {
  name: string;
  /** The typed command's scope: its processes are the ones added in it (no scopeOf: any process not the job's). */
  scope: CommandScope | undefined;
  t0: number;
  /** The multi-step jobs that ran when it was typed (a new one is its work). */
  hBefore: (object | undefined)[];
  seen: boolean;
  idleSince?: number | undefined;
}

/** The running job's watch: what its dispatch started and what was said meanwhile. */
interface Watch {
  job: QueueJob;
  /** the job's own command scope: only the lines said in it are the job's. */
  scope: CommandScope;
  t0: number;
  /** START_MS or START_WORK_MS. */
  startMs: number;
  before: Set<Process>;
  hBefore: (object | undefined)[];
  procs: Map<Process, { outcome?: JobResult; at?: number }>;
  owned: { h: JobHolder; job: object; end?: string; outcome?: JobResult }[];
  replies: { m: string; at: number }[];
  seenWork: boolean;
  idleSince?: number | undefined;
  /** When the job's work went (the settle confirmed it): the job's end time. */
  workEnd?: number | undefined;
  endAt?: number | undefined;
  /** A typed command came: nothing started after it is the job's. */
  frozen: boolean;
  preempted?: string | undefined;
  /** Removed while it ran (`!queue remove`). */
  cancel?: string | undefined;
  limit?: boolean;
  /** The bot died while the job ran (seen on a poll). */
  died?: boolean;
  /** Decision 0152: the brake stopped it (the brake's why). */
  brake?: string | undefined;
  /** Decision 0153: when the connection was last seen down while the job ran. */
  offlineAt?: number | undefined;
}

/** Decision 0153: a typed command's work, followed until it ends (a restart or a death that cuts it is told of). */
interface TypedWatch {
  rec: TypedRecord;
  scope: CommandScope | undefined;
  t0: number;
  procs: Map<Process, { outcome?: JobResult }>;
  owned: { h: JobHolder; job: object; end?: string }[];
  hBefore: (object | undefined)[];
  /** Its work was seen (only then is it kept in the file). */
  seen: boolean;
  idleSince?: number | undefined;
  died: boolean;
}

export interface QueueJobView {
  id: number;
  command: string;
  by: string;
  via: JobVia;
  state: JobState;
  addedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  end: string | null;
  /** Decision 0150: why it ended so (null: done with nothing to add, or not ended). */
  why: string | null;
  endedBy: EndedBy | null;
  /** Decision 0153: the try (2 or more) and the most tries, once it was tried again. */
  try?: number;
  tries?: number;
}

/** What the panel and `!queue` show. */
export interface QueueView {
  paused: boolean;
  why: string | null;
  onFail: OnFail;
  running: (QueueJobView & { line: string | null }) | null;
  waiting: QueueJobView[];
  /** Ended jobs, oldest first (a list that scrolls: the panel's delta is one op when a job ends). */
  ended: QueueJobView[];
  /** Why the next job does not start yet (null: it starts, or nothing waits). */
  hold: string | null;
}

export type AddResult = { ok: true; job: QueueJob; pos: number } | { ok: false; why: string };

/**
 * A reply as a job's end line: plain words, never colour codes or a framed block's rules (on the Realm 2026-12-01 the
 * ended list showed `#21 !help done` with the colour code and the rule of a `!help` page). A block (a Doc: several lines in one message) is its title, else its first line, with how
 * many lines it had; its pages are one line.
 */
export function endWords(m: string): string {
  const lines = strip(m).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Track RF4: a frame's rule cut short too (`======== commands 3/3 ========...`: an end line kept before this rule,
  // shown again by `!queue` with its colour codes on the Realm): its title, never the rule
  const rule = /^={3,}(?:\s*(.*?)\s*(?:={3,}.*|\.\.\.|…)?)?$/;
  const body = lines.filter((l) => !rule.test(l));
  const title = lines.map((l) => rule.exec(l)?.[1]?.replace(/ \d+\/\d+$/, '')).find((t) => !!t);
  if (title) return `answered with ${title} in the chat`;
  if (lines.length <= 1) return body[0] ?? '';
  return `${body[0] ?? ''}${body.length > 1 ? ` (and ${body.length - 1} more line${body.length === 2 ? '' : 's'})` : ''}`;
}

/** A job as `!queue` and the panel show it to everyone: no owner setting's value in its command (roles.ts hideCommandText). */
const viewOf = (j: QueueJob): QueueJobView => ({ id: j.id, command: hideCommandText(j.command), by: j.by, via: j.via, state: j.state, addedAt: j.addedAt, startedAt: j.startedAt ?? null, endedAt: j.endedAt ?? null, end: j.end ? endWords(j.end) : null, why: j.why ? endWords(j.why) : null, endedBy: j.endedBy ?? null, ...((j.try ?? 1) > 1 ? { try: j.try!, tries: j.tries ?? j.try! } : {}) });

/** Decision 0153: `try 2 of 3`. */
export const tryText = (j: Pick<QueueJob, 'try' | 'tries'>): string => `try ${j.try ?? 1} of ${j.tries ?? j.try ?? 1}`;

export class JobQueue {
  private readonly p: QueuePorts;
  private readonly log: Logger;
  private data: QueueData = { v: 1, paused: false, onFail: 'next', nextId: 1, jobs: [] };
  private w: Watch | undefined;
  private freeSince: number | undefined;
  private heldSince: number | undefined;
  private holdWhy: string | null = null;
  private dispatching = false;
  /** Jobs ended since the queue last ran empty (the summary line). */
  private run = { done: 0, partial: 0, failed: 0, other: 0 };
  private readonly listeners = new Set<() => void>();
  /** a failed job's question to the owner is open: no job starts until it is answered or its wait ran out. */
  private asking: { job: QueueJob; since: number; held: string | undefined } | undefined;
  /** Decision 0153: the typed commands whose work is followed (the newest TYPED_MAX). */
  private typedW: TypedWatch[] = [];
  /** A command typed meanwhile whose work holds the queue (the newest). */
  private typedHold: TypedHold | undefined;

  constructor(p: QueuePorts, saved?: QueueData) {
    this.p = p;
    this.log = p.log ?? silentLogger;
    if (saved) this.load(saved);
  }

  private now(): number {
    return this.p.now?.() ?? Date.now();
  }

  get prefix(): string {
    return this.p.prefix ?? '!';
  }

  /** Decision 0153: the most times a job is tried again now (0: never). */
  private retryMax(): number {
    const n = Number(this.p.retryMax?.() ?? 0);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  }

  /**
   * Read a saved queue (a restart): a job that was running goes on as its next try when its kind resumes and tries are
   * left (decision 0153), else it is not run again; a typed command that was running is told of (or queued: resumeTyped).
   */
  private load(d: QueueData): void {
    const jobs = Array.isArray(d.jobs) ? d.jobs.filter((j) => j && typeof j.id === 'number' && typeof j.command === 'string') : [];
    this.data = { v: 1, paused: d.paused === true, why: d.why, onFail: d.onFail === 'stop' ? 'stop' : 'next', nextId: Math.max(Number(d.nextId) || 1, ...jobs.map((j) => j.id + 1)), jobs };
    const now = this.now();
    let moved = false;
    for (const j of jobs) {
      if (j.state !== 'running') continue;
      const s = j.startedAt !== undefined ? Math.max(0, Math.round((now - j.startedAt) / 1000)) : undefined;
      // decision 0153: the same job goes on (its counts were kept in the file while it ran)
      const max = this.retryMax();
      const t = j.try ?? 1;
      const plan = max > 0 && t < 1 + max ? resumePlan(j.command, this.prefix, 'restart', { got: j.got, wanted: j.wanted }) : undefined;
      if (plan && !('not' in plan)) {
        moved = true;
        if (plan.finished) {
          this.finishedBefore(j, now);
          continue;
        }
        this.schedule(j, 'restart', plan, undefined, now, 1 + max);
        continue;
      }
      // decision 0150: a restart is not the owner stopping it: the job did not finish (failed, ended by the restart)
      j.state = 'failed';
      j.how = 'restart';
      j.endedBy = 'restart';
      j.endedAt = now;
      const tries = t > 1 ? ` (${tryText(j)})` : '';
      j.end = `stopped by a restart${s !== undefined ? ` (started ${s} s before)` : ''}${tries}; not run again (!queue retry ${j.id} puts it back)`;
      j.why = plan && 'not' in plan ? `the bot restarted while it ran; it may have half done its work, so it is not run again by itself: !queue retry ${j.id} runs it again` : `the bot restarted while it ran${tries}: !queue retry ${j.id} runs it again`;
      this.clearRetry(j);
      this.log.info(`queue: #${j.id} ${j.command} was running at the restart: not run again`);
      if (this.data.onFail === 'stop') this.setPaused(true, `a restart stopped #${j.id}`);
    }
    // decision 0153: typed commands a restart cut short
    const typed = Array.isArray(d.typed) ? d.typed.filter((r) => r && typeof r.command === 'string' && r.command.startsWith(this.prefix)).slice(-TYPED_MAX) : [];
    for (const rec of typed) {
      moved = true;
      this.typedCut(rec, 'restart', now);
    }
    this.trim();
    if (moved) this.saveOnly();
  }

  /** The data as the file keeps it (a copy). */
  snapshot(): QueueData {
    return JSON.parse(JSON.stringify(this.data)) as QueueData;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** The file only (a running job's counts: the panel follows the running job by its own sampler). */
  private saveOnly(): void {
    try {
      this.p.save?.(this.snapshot());
    } catch (e) {
      this.log.warn(`queue: saving failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private changed(): void {
    this.saveOnly();
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch {
        /* a listener's fault is not the queue's */
      }
    }
  }

  get paused(): boolean {
    return this.data.paused;
  }

  get onFail(): OnFail {
    return this.data.onFail;
  }

  jobs(): readonly QueueJob[] {
    return this.data.jobs;
  }

  waiting(): QueueJob[] {
    return this.data.jobs.filter((j) => j.state === 'waiting');
  }

  runningJob(): QueueJob | undefined {
    return this.w?.job;
  }

  get(id: number): QueueJob | undefined {
    return this.data.jobs.find((j) => j.id === id);
  }

  // ---- the owner's edits ----------------------------------------------------------------------------------------------

  /**
   * `!queue add <command>`: the line as typed (with or without the prefix); refused at once with the reason. `role`: the
   * adder's (chat/roles.ts; the caller checks the line against it), the job's commands run with it.
   */
  add(text: string, by: string, via: JobVia, front = false, role: Role = 'owner'): AddResult {
    const pre = this.prefix;
    const t = text.trim();
    const line = t.startsWith(pre) ? t : `${pre}${t}`;
    if (line.length > COMMAND_MAX) return { ok: false, why: `the command is longer than ${COMMAND_MAX} characters` };
    const words = line.slice(pre.length).trim().split(/\s+/).filter(Boolean);
    const [name, ...args] = words;
    if (!name || !/^[a-z][\w-]*$/i.test(name)) return { ok: false, why: `not a command: ${t || '(nothing)'}` };
    const why = queueRefusal(name, args, (n) => this.p.has(n));
    if (why) return { ok: false, why: `cannot queue !${name.toLowerCase()}: ${why}` };
    if (this.waiting().length >= QUEUE_MAX) return { ok: false, why: `the queue holds ${QUEUE_MAX} waiting jobs already` };
    const job: QueueJob = { id: this.data.nextId++, command: `${pre}${[name.toLowerCase(), ...args].join(' ')}`, by, via, addedAt: this.now(), state: 'waiting', ...(role !== 'owner' ? { role } : {}) };
    if (front) {
      const i = this.data.jobs.findIndex((j) => j.state === 'waiting');
      if (i < 0) this.data.jobs.push(job);
      else this.data.jobs.splice(i, 0, job);
    } else this.data.jobs.push(job);
    const pos = this.waiting().indexOf(job) + 1;
    this.log.info(`queue: + #${job.id} ${job.command} (by ${by} via ${via}, ${pos} of ${this.waiting().length})`);
    this.changed();
    return { ok: true, job, pos };
  }

  /** `!queue remove <id>`: a waiting job goes; the running one is stopped (its processes, its job) and ends cancelled. */
  remove(id: number, by = 'the owner'): string {
    const j = this.get(id);
    if (!j) return `queue: no job #${id}`;
    if (j.state === 'waiting' && j.startedAt !== undefined) {
      this.dropRetry(j, `!queue remove by ${by}`); // decision 0153: a job that waits for its next try ends (its start was an event)
      return `queue: removed #${id} ${j.command}`;
    }
    if (j.state === 'waiting') {
      this.data.jobs.splice(this.data.jobs.indexOf(j), 1);
      this.changed();
      return `queue: removed #${id} ${j.command}`;
    }
    const w = this.w;
    if (w?.job === j) {
      w.cancel = `!queue remove by ${by}`;
      w.frozen = true;
      this.stopWork(w);
      this.changed();
      return `queue: stopping #${id} ${j.command}`;
    }
    return `queue: #${id} has ended (${j.state}); !queue clear ended drops the ended ones`;
  }

  /**
   * Decision 0152, the brake: the running job's work is stopped and the job ends failed, ended by the brake (it asks
   * nobody and does not pause the queue: the brake holds it). Returns the job's command, or undefined when none ran.
   */
  halt(why: string): string | undefined {
    const w = this.w;
    if (!w) return undefined;
    w.brake = why;
    w.frozen = true;
    this.stopWork(w);
    this.changed();
    return `#${w.job.id} ${w.job.command}`;
  }

  /** `!queue move <id> <pos>`: 1 = the next to run. */
  move(id: number, pos: number): string {
    const j = this.get(id);
    if (j?.state !== 'waiting') return `queue: no waiting job #${id}`;
    const wait = this.waiting();
    const to = Math.max(1, Math.min(wait.length, Math.floor(pos)));
    const rest = wait.filter((x) => x !== j);
    rest.splice(to - 1, 0, j);
    const others = this.data.jobs.filter((x) => x.state !== 'waiting');
    this.data.jobs = [...others, ...rest];
    this.changed();
    return `queue: #${id} ${j.command} is ${to} of ${wait.length}`;
  }

  /** `!queue clear [ended]`: the waiting jobs go (the running one goes on); `ended`: the history goes. */
  clear(ended = false): string {
    const before = this.data.jobs.length;
    let dropped = 0;
    if (!ended) {
      for (const j of this.waiting().filter((x) => x.startedAt !== undefined)) {
        this.dropRetry(j, '!queue clear');
        dropped++;
      }
    }
    this.data.jobs = this.data.jobs.filter((j) => (ended ? j.state === 'waiting' || j.state === 'running' : j.state !== 'waiting'));
    const n = before - this.data.jobs.length + dropped;
    this.changed();
    return ended ? `queue: ${n} ended job${n === 1 ? '' : 's'} dropped` : `queue: ${n} waiting job${n === 1 ? '' : 's'} removed${this.w ? `; #${this.w.job.id} runs on (!queue remove ${this.w.job.id} stops it)` : ''}`;
  }

  /** `!queue retry <id>`: an ended job again, as the next to run (with the role of whoever retries it). */
  retry(id: number, by: string, via: JobVia, role: Role = 'owner'): AddResult {
    const j = this.get(id);
    if (!j) return { ok: false, why: `queue: no job #${id}` };
    if (j.state === 'waiting' || j.state === 'running') return { ok: false, why: `queue: #${id} has not ended` };
    return this.add(j.command, by, via, true, role);
  }

  private setPaused(on: boolean, why?: string): void {
    this.data.paused = on;
    this.data.why = on ? why : undefined;
  }

  /** `!queue pause`: no new job starts; the running one goes on. */
  pause(why = '!queue pause'): string {
    if (this.data.paused) return `queue: paused already (${this.data.why ?? 'paused'})`;
    this.setPaused(true, why);
    this.changed();
    return `queue: paused${this.w ? `; #${this.w.job.id} ${this.w.job.command} runs on to its end` : ''}; !queue resume goes on`;
  }

  /** `!queue resume` (also ends the hold of a command typed meanwhile). */
  resume(): string {
    if (!this.data.paused && this.typedHold) {
      this.typedHold = undefined;
      this.freeSince = undefined;
      this.changed();
      const n = this.waiting()[0];
      return `queue: goes on now${n ? `; next #${n.id} ${n.command}` : ' (nothing waits)'}`;
    }
    if (!this.data.paused) return 'queue: not paused';
    this.typedHold = undefined;
    this.setPaused(false);
    this.freeSince = undefined;
    this.changed();
    const next = this.waiting()[0];
    return `queue: resumed${next ? `; next #${next.id} ${next.command}` : ' (nothing waits)'}`;
  }

  setOnFail(v: OnFail): string {
    this.data.onFail = v;
    this.changed();
    return `queue: a failed job ${v === 'next' ? 'is followed by the next one' : 'pauses the queue'}`;
  }

  // ---- what the bot said and what the owner typed --------------------------------------------------------------------

  /**
   * Every reply the bot says (wired over chat.say): the running job keeps its own (said in its scope) for its end line.
   * A line for whoever asked alone (`to: 'asker' | 'own'`: the `!discord` lists) is never an end line, which everyone
   * signed in to the panel reads: the job keeps that it answered, not what.
   */
  observeReply(m: string, tag?: TagLike): void {
    const w = this.w;
    if (!w || w.frozen || m.startsWith('queue:')) return; // after a typed command the replies are its own
    if (currentScope() !== w.scope) return; // another command's line (typed in the game, the panel, Discord)
    const to = (toTag(tag) ?? currentTag())?.to;
    if (to === 'asker' || to === 'own') {
      m = `the answer went to ${w.job.by} only`;
      if (w.replies.at(-1)?.m === m) return; // one such line for a list of them
    } else {
      m = endWords(m);
      if (!m || w.replies.at(-1)?.m === m) return; // a block's pages: one line for all of them
    }
    w.replies.push({ m, at: this.now() });
    if (w.replies.length > 20) w.replies.shift();
  }

  /**
   * A command typed (Chat's `typed` run events, in the command's scope) that does work: the queue holds while that work
   * runs and goes on by itself when it has ended (tickHold), saying so in one line; a typed `!stop` pauses it instead.
   * Decision 0153: its work is followed (`by` who typed it, `via` where), so a restart or a death that cuts it short is
   * told of.
   */
  onTyped(name: string, args: readonly string[], by = 'the owner', via: JobVia = 'chat'): void {
    if (this.dispatching || !typedWork(name, args) || this.p.isAnswer?.(name, args)) return;
    this.followTyped(name, args, by, via);
    const w = this.w;
    if (w) {
      w.frozen = true;
      w.preempted ??= `!${name}`;
    }
    if (!w && this.waiting().length === 0) return;
    if (this.data.paused) {
      if (w) this.changed();
      return;
    }
    const n = name.toLowerCase();
    if (n === 'stop' && args.length === 0) {
      // the general stop: the owner wants the bot still, the queue too
      this.typedHold = undefined;
      this.setPaused(true, '!stop was typed');
      const next = this.waiting()[0];
      this.log.info(`queue: paused: !stop was typed${w ? ` while #${w.job.id} ran` : ''}`);
      this.p.say(`queue: paused: !stop was typed${next ? `; !queue resume goes on with #${next.id} ${next.command}` : ''}`);
      this.changed();
      return;
    }
    this.typedHold = { name: n, scope: currentScope(), t0: this.now(), hBefore: this.p.holders.map((h) => h.current()), seen: false };
    this.log.info(`queue: holds while !${n} runs${w ? ` (#${w.job.id} is left to it)` : ''}`);
    this.changed();
  }

  /**
   * The hold of a command typed meanwhile: its work (the processes added in its scope, a multi-step job it started) has
   * gone and stayed gone SETTLE_MS, or none came in START_WORK_MS: the queue goes on, in one line. True while it holds.
   */
  private tickHold(now: number): boolean {
    const t = this.typedHold;
    if (!t) return false;
    const w = this.w;
    const scoped = this.p.scopeOf !== undefined && t.scope !== undefined;
    const procs = this.p.userProcesses().some((p) => !p.done && !w?.procs.has(p) && (!scoped || this.p.scopeOf!(p) === t.scope));
    const jobs = this.p.holders.some((h, i) => {
      const cur = h.current();
      return cur !== undefined && cur !== t.hBefore[i] && !w?.owned.some((o) => o.job === cur);
    });
    if (procs || jobs) {
      t.seen = true;
      t.idleSince = undefined;
      return true;
    }
    if (!t.seen) {
      if (now - t.t0 < START_WORK_MS) return true;
    } else {
      t.idleSince ??= now;
      if (now - t.idleSince < SETTLE_MS) return true;
    }
    this.typedHold = undefined;
    this.freeSince = undefined;
    if (this.data.paused) return false;
    const next = this.waiting()[0];
    const on = w ? `#${w.job.id} ${w.job.command} runs on` : next ? `next #${next.id} ${next.command}` : undefined;
    this.log.info(`queue: !${t.name} has ended: going on`);
    if (on) this.p.say(`queue: !${t.name} has ended, so the queue goes on (${on})`);
    this.changed();
    return false;
  }

  // ---- running ---------------------------------------------------------------------------------------------------------

  /** What keeps the next job from starting now (undefined: the bot is free). */
  private busy(): { kind: 'command' | 'safety' | 'chore'; why: string } | undefined {
    const users = this.p.userProcesses();
    if (users.length > 0) return { kind: 'command', why: `a command runs (${users[0]!.name})` };
    const h = this.p.holders.find((x) => x.current() !== undefined);
    if (h) return { kind: 'command', why: `a ${h.name} job runs` };
    const a = this.p.active();
    if (!a) return undefined;
    if (a.priority > PRIORITY.chore) return { kind: 'safety', why: `${a.name} has the bot` };
    return { kind: 'chore', why: `${a.name === 'home' ? 'the walk home' : `the ${a.name} chore`} runs` };
  }

  /** One step: start the next job when it may, watch the running one. */
  tick(now = this.now()): void {
    this.tickTyped(now);
    const held = this.tickHold(now);
    if (this.w) {
      this.watch(this.w, now);
      return;
    }
    if (held && !this.data.paused) {
      this.freeSince = undefined;
      this.heldSince = undefined;
      this.setHold(this.waiting().length ? `!${this.typedHold!.name} runs: the queue goes on when it ends` : null);
      return;
    }
    if (this.asking) {
      this.freeSince = undefined;
      this.setHold(`the owner is asked about #${this.asking.job.id} (retry, next or stop)`);
      return;
    }
    const next = this.waiting()[0];
    const braked = this.p.braked?.();
    if (braked) {
      this.freeSince = undefined;
      this.heldSince = undefined;
      this.setHold(next ? `the brake is on (${braked}): !brake release goes on` : null);
      return;
    }
    if (!next || this.data.paused) {
      this.freeSince = undefined;
      this.heldSince = undefined;
      this.setHold(this.data.paused && next ? `paused (${this.data.why ?? 'paused'})` : null);
      return;
    }
    if (!this.p.ready()) {
      this.freeSince = undefined;
      this.setHold('the bot is not in the game, or dead');
      return;
    }
    // decision 0153: a next try that takes over work that went on by itself (a build's own resume after the restart)
    const adopt = next.adopt;
    const own = adopt ? this.p.userProcesses().find((x) => !x.done && (x.name === adopt || x.name.startsWith(`${adopt}-`))) : undefined;
    if (own) {
      this.start(next, now, own);
      return;
    }
    const b = this.busy();
    if (b) {
      this.freeSince = undefined;
      if (b.kind !== 'chore') {
        this.heldSince = undefined;
        this.setHold(b.why);
        return;
      }
      this.heldSince ??= now;
      if (now - this.heldSince < HOLD_MAX_MS) {
        this.setHold(b.why);
        return;
      }
      this.log.info(`queue: ${b.why} for ${Math.round(HOLD_MAX_MS / 60_000)} min: #${next.id} starts over it`);
    } else {
      this.heldSince = undefined;
      this.freeSince ??= now;
      if (now - this.freeSince < GAP_MS) {
        this.setHold(`the gap between jobs (${Math.ceil((GAP_MS - (now - this.freeSince)) / 1000)} s)`);
        return;
      }
    }
    // decision 0153: a next try waits out its delay (the bot free meanwhile: it starts as soon as the delay is over)
    if (next.retryAt !== undefined && now < next.retryAt) {
      this.setHold(`the next try of #${next.id} in ${Math.ceil((next.retryAt - now) / 1000)} s (${tryText(next)})`);
      return;
    }
    this.start(next, now);
  }

  private setHold(why: string | null): void {
    if (this.holdWhy === why) return;
    const was = this.holdWhy;
    this.holdWhy = why;
    // the countdowns change every second: the panel's sampler picks them up; a real change is pushed at once
    const countdown = (s: string | null | undefined): string | undefined => (s?.startsWith('the gap') ? 'gap' : s?.startsWith('the next try') ? s.replace(/ in \d+ s/, '') : undefined);
    if (!(countdown(was) !== undefined && countdown(was) === countdown(why))) for (const fn of [...this.listeners]) fn();
  }

  /** `adopt`: the next try takes over this process instead of running a line (decision 0153). */
  private start(job: QueueJob, now: number, adopt?: Process): void {
    const first = job.startedAt === undefined;
    const line = adopt ? undefined : (job.next ?? job.command);
    job.state = 'running';
    job.startedAt ??= now; // decision 0153: the job's start (its first try's)
    job.retryAt = undefined;
    const w: Watch = {
      job,
      // the queuer's role (chat/roles.ts); its replies the panel shows to the player who queued it (CommandScope.person)
      scope: newScope('queue', line ?? job.command, now, undefined, job.role ?? 'owner', job.via === 'chat' || job.via === 'panel' ? playerPerson(job.by) : undefined),
      t0: now,
      startMs: START_MS,
      before: new Set(this.p.userProcesses().filter((p) => p !== adopt)),
      hBefore: this.p.holders.map((h) => h.current()),
      procs: new Map(),
      owned: [],
      replies: [],
      seenWork: false,
      frozen: false,
    };
    const [name, ...args] = (line ?? job.command).slice(this.prefix.length).split(/\s+/);
    if (typedWork(name ?? '', args)) w.startMs = START_WORK_MS;
    this.w = w;
    this.freeSince = undefined;
    this.heldSince = undefined;
    this.holdWhy = null;
    this.log.info(`queue: #${job.id} ${job.command} starts${(job.try ?? 1) > 1 ? ` (${tryText(job)}${adopt ? `: going on with the ${adopt.name} that runs` : line !== job.command ? `: ${line}` : ''})` : ''}`);
    if (first) events.emit('queue.started', { id: job.id, command: job.command, by: clipText(job.by, 60) }); // decision 0153: a next try is the same job
    this.changed();
    if (!line) {
      this.attach(w);
      return;
    }
    let ran: boolean;
    this.dispatching = true;
    try {
      ran = inScope(w.scope, () => this.p.run(line)); // the dispatch (not typed) takes this scope
    } catch (e) {
      w.replies.push({ m: `${line} failed: ${e instanceof Error ? e.message : String(e)}`, at: this.now() });
      ran = true;
    } finally {
      this.dispatching = false;
    }
    if (!ran) {
      this.w = undefined;
      this.end(job, 'skipped', 'no owner to run it as (owners empty and consoleOwner off)', 'none');
      return;
    }
    this.attach(w); // the work a synchronous handler started
  }

  /** Take the work the job's dispatch started (until a typed command freezes the watch). */
  private attach(w: Watch): void {
    if (w.frozen) return;
    for (const p of this.p.userProcesses()) {
      if (w.before.has(p) || w.procs.has(p)) continue;
      const rec: { outcome?: JobResult; at?: number } = {};
      w.procs.set(p, rec);
      // decision 0150: the process's outcome (a JobResult), else its result's old shape (events/jobs.ts outcomeOf)
      resultPromise(p)?.then(
        (v) => {
          rec.outcome = v;
          rec.at = this.now();
        },
        (e: unknown) => {
          rec.outcome = failedResult(e instanceof Error ? e.message : String(e));
          rec.at = this.now();
        },
      );
    }
    this.p.holders.forEach((h, i) => {
      const cur = h.current();
      if (!cur || cur === w.hBefore[i] || w.owned.some((o) => o.job === cur)) return;
      const o: { h: JobHolder; job: object; end?: string; outcome?: JobResult } = { h, job: cur };
      w.owned.push(o);
      h.end?.(cur)?.then(
        (line) => {
          o.end = line;
        },
        () => undefined,
      );
      h.outcome?.(cur)?.then(
        (r) => {
          o.outcome = r;
        },
        () => undefined,
      );
    });
  }

  private live(w: Watch): boolean {
    const users = new Set(this.p.userProcesses());
    for (const p of w.procs.keys()) if (!p.done && users.has(p)) return true;
    return w.owned.some((o) => o.h.current() === o.job);
  }

  private stopWork(w: Watch): void {
    for (const o of w.owned) if (o.h.current() === o.job) o.h.stop?.(o.job);
    const users = new Set(this.p.userProcesses());
    for (const p of w.procs.keys()) if (!p.done && users.has(p)) this.p.stopProcess(p);
  }

  private watch(w: Watch, now: number): void {
    if (w.endAt !== undefined) {
      if (now >= w.endAt) this.finish(w);
      return;
    }
    this.attach(w);
    if (!w.died && this.p.dead?.() === true) {
      w.died = true;
      this.log.info(`queue: #${w.job.id} ${w.job.command}: the bot died while it ran`);
    }
    if (this.p.online?.() === false) w.offlineAt = now; // decision 0153: a try that fails now was ended by the lost connection
    this.track(w);
    if (now - w.t0 > JOB_MAX_MS && !w.limit) {
      w.limit = true;
      w.frozen = true;
      this.log.warn(`queue: #${w.job.id} ${w.job.command} ran ${Math.round(JOB_MAX_MS / 3600_000)} h: stopping it`);
      this.stopWork(w);
    }
    if (this.live(w)) {
      w.seenWork = true;
      w.idleSince = undefined;
      return;
    }
    if (w.seenWork) {
      w.idleSince ??= now;
      if (now - w.idleSince >= SETTLE_MS) {
        w.endAt = now;
        w.workEnd = w.idleSince;
      }
      return;
    }
    // no work seen: a command that only answers (or refused)
    const last = w.replies.at(-1)?.at;
    if ((last !== undefined && now - w.t0 >= w.startMs && now - last >= REPLY_QUIET_MS) || now - w.t0 >= START_MAX_MS || w.cancel || w.brake) w.endAt = now;
  }

  /** The job's end: its state and end line from what the watch saw. */
  private finish(w: Watch): void {
    this.w = undefined;
    const job = w.job;
    const last = w.replies.at(-1)?.m;
    let state: JobState;
    let end: string;
    let how: JobEndHow;
    // decision 0150: the job's result decides; the words only for a command that started no work
    let r: JobResult;
    const holder = w.owned.find((o) => o.end !== undefined || o.outcome !== undefined) ?? w.owned[0];
    if (holder) {
      how = 'job';
      end = holder.end ?? last ?? `${holder.h.name} job ended`;
      r = holder.outcome ?? lineResult(end);
      state = r.state;
    } else if (w.procs.size > 0) {
      how = 'process';
      const all = [...w.procs.values()];
      // a process replaced by a newer one of its name is not the job's end (its own next step took over)
      const settled = all.filter((x) => x.outcome && x.outcome.by !== 'newer command').sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
      // a step of a larger job (a build's box work) decides only when nothing else ended
      const main = settled.filter((x) => !x.outcome!.step);
      const replaced = settled.length === 0 && all.some((x) => x.outcome?.state === 'cancelled');
      r = (main.at(-1) ?? settled.at(-1))?.outcome ?? (replaced && w.preempted ? { state: 'cancelled', by: 'newer command', why: `${w.preempted} was typed` } : doneResult());
      state = r.state;
      end = last ?? (r.why ? `${stateWord(r.state)}: ${r.why}` : stateWord(r.state));
      // the process decides over the words (a stopped goto says nothing of its own)
      if (r.state === 'cancelled') end = `${w.preempted ? `${w.preempted} was typed` : (r.why ?? 'stopped')}${last ? ` (last: ${last})` : ''}`;
      // a death stops the walk as interrupted or with the manager's `death` reason: the job failed all the same
      if (!w.preempted && (r.by === 'death' || (w.died && state === 'cancelled'))) {
        state = 'failed';
        r = { ...r, state: 'failed', by: 'death', why: 'the bot died during it: run it again' };
        end = `the bot died during it (${end})`;
      }
      // cancelled only when the owner or a newer command stopped it
      if (state === 'cancelled' && r.by !== undefined && r.by !== 'owner' && r.by !== 'newer command') state = 'failed';
    } else {
      how = 'reply';
      end = last ?? '(no reply)';
      r = last ? lineResult(last) : doneResult();
      state = r.state;
    }
    let endedBy = r.by;
    let why = r.why;
    if (w.limit) {
      state = 'failed';
      how = 'limit';
      endedBy = 'time limit';
      end = `stopped at the queue's ${Math.round(JOB_MAX_MS / 3600_000)} h limit${last ? `: ${last}` : ''}`;
      why = `it ran past the queue's ${Math.round(JOB_MAX_MS / 3600_000)} h limit: !queue retry ${job.id} runs it again`;
    }
    if (w.brake && !w.cancel) {
      state = 'failed';
      how = 'brake';
      endedBy = 'brake';
      end = `stopped by the brake${last ? `: ${last}` : ''}`;
      why = `the brake stopped it (${w.brake}): !brake release, then !queue retry ${job.id}`;
    } else if (w.cancel) {
      state = 'cancelled';
      how = 'removed';
      endedBy = 'owner';
      end = `stopped by ${w.cancel}${last ? `: ${last}` : ''}`;
      why = `stopped by ${w.cancel}`;
    } else if (w.preempted && (state === 'failed' || state === 'partial')) {
      state = 'cancelled';
      endedBy = 'newer command';
      end = `${w.preempted} was typed: ${end}`;
      why = `${w.preempted} was typed while it ran`;
    }
    const short = state === 'failed' || state === 'partial';
    // decision 0153: a multi-step job a death ended (its end line says so), as a process is
    if (short && endedBy === undefined && how === 'job' && !w.preempted && (w.died || DEATH_RE.test(end))) endedBy = 'death';
    // decision 0153: a try that ended short while the connection was down (or just after) was ended by the lost connection
    if (short && endedBy === undefined && w.offlineAt !== undefined && this.now() - w.offlineAt <= DROP_RECENT_MS) endedBy = 'disconnect';
    // decision 0153: the job's counts over its tries (a resumed try asked only for the rest); none: the running counts
    let got = r.got;
    let wanted = r.wanted;
    if (r.got === undefined) {
      got = job.got;
      wanted = job.wanted;
    } else if (job.base !== undefined) {
      got = job.base + r.got;
      wanted = job.wanted ?? (r.wanted !== undefined ? job.base + r.wanted : undefined);
      if (why && r.wanted !== undefined && wanted !== undefined) why = why.replace(`got ${r.got} of ${r.wanted}`, `got ${got} of ${wanted}`);
      if (state === 'partial' && wanted !== undefined && got >= wanted) state = 'done';
    }
    job.why = why === end ? undefined : why;
    job.endedBy = state === 'done' ? undefined : endedBy;
    job.got = got;
    job.wanted = wanted;
    const at = w.cancel || w.limit || w.brake ? undefined : w.workEnd;
    const next = this.retryAfter(job, { state, endedBy, why, end }, this.now());
    if (next === 'retry') {
      this.changed();
      return;
    }
    if (next === 'finished') {
      state = 'done';
      job.endedBy = undefined;
      job.why = undefined;
    }
    this.end(job, state, end, how, at);
  }

  /** `at`: when the work ended (before the settle that confirmed it), else now. */
  private end(job: QueueJob, state: JobState, end: string, how: JobEndHow, at?: number): void {
    const now = at ?? this.now();
    // decision 0153: a job tried more than once says so, with its count over all its tries
    const t = job.try ?? 1;
    const counts = job.got !== undefined && job.wanted !== undefined ? `${job.got} of ${job.wanted}` : undefined;
    if (t > 1) {
      end = `${end} (${t} tries${counts ? `, ${counts} in all` : ''})`;
      if (job.why) job.why = `${job.why} (after ${t} tries)`;
    }
    this.clearRetry(job);
    job.state = state;
    job.endedAt = now;
    job.end = clip(end);
    job.how = how;
    if (job.why) job.why = clip(job.why);
    if (t > 1 && (state === 'done' || state === 'partial' || state === 'failed')) this.p.say(`queue: #${job.id} ${job.command} ${stateWord(state)} after ${t} tries${counts ? ` (${counts})` : ''}${job.why ? `: ${job.why.replace(/ \(after \d+ tries\)$/, '')}` : ''}`);
    if (state === 'done') this.run.done++;
    else if (state === 'partial') this.run.partial++;
    else if (state === 'failed') this.run.failed++;
    else this.run.other++;
    const s = job.startedAt !== undefined ? Math.round((now - job.startedAt) / 100) / 10 : 0;
    this.log.info(`queue: #${job.id} ${job.command} ${state} after ${s} s (${how}): ${job.end}${job.why ? ` [${job.why}]` : ''}`);
    // one event per end (the away timeline's job groups); decision 0150: with why and who ended it
    const tries = t > 1 ? { tries: t } : {}; // decision 0153
    const extra = { ...(job.why ? { why: job.why } : {}), ...(job.endedBy ? { endedBy: job.endedBy } : {}), ...tries };
    if (state === 'failed') events.emit('queue.failed', { id: job.id, command: job.command, end: job.end, durationS: s, ...extra });
    else if (state === 'partial') events.emit('queue.partial', { id: job.id, command: job.command, end: job.end, why: job.why ?? job.end, durationS: s, ...(job.got !== undefined && job.wanted !== undefined ? { got: job.got, wanted: job.wanted } : {}), ...tries });
    else if (state === 'done' || state === 'cancelled' || state === 'skipped') events.emit('queue.finished', { id: job.id, command: job.command, state, end: job.end, durationS: s, ...extra });
    // decision 0150: partly done counts as a failure for the onfail rule and the owner's question
    const failed = state === 'failed' || state === 'partial' || state === 'skipped';
    // decision 0152: a job the brake ended asks nobody and pauses nothing (the brake holds the queue)
    const braked = job.endedBy === 'brake';
    // a failed job asks the owner (askOwner on); the queue holds until the answer, the default is the onFail rule
    const asked = !braked && (state === 'failed' || state === 'partial') && this.askOwner(job);
    if (!asked && !braked && failed && this.data.onFail === 'stop' && !this.data.paused) {
      this.setPaused(true, `#${job.id} ${stateWord(state)}`);
      this.p.say(`queue: paused: #${job.id} ${job.command} ${stateWord(state)} (${job.why ?? job.end}); !queue resume goes on`);
    }
    if (this.waiting().length === 0) {
      const r = this.run;
      const n = r.done + r.partial + r.failed + r.other;
      if (n > 1 || failed) this.p.say(`queue: all ${n} job${n === 1 ? '' : 's'} ended: ${r.done} done${r.partial ? `, ${r.partial} partly done` : ''}${r.failed ? `, ${r.failed} failed` : ''}${r.other ? `, ${r.other} cancelled or skipped` : ''}`);
      this.run = { done: 0, partial: 0, failed: 0, other: 0 };
    }
    this.trim();
    this.changed();
  }

  /**
   * ask the owner what to do after a failed job (retry it, go on with the next, pause the queue). Returns
   * false when nobody is asked (askOwner off): the onFail rule acts at once, as before. The default is the onFail rule,
   * so a question nobody answers ends exactly as the queue did without it, only later by the wait.
   */
  private askOwner(job: QueueJob): boolean {
    const def = this.data.onFail;
    // decision 0150: a job partly done asks as a failed one, and says which it was and why
    const word = job.state === 'partial' ? 'ended partly done' : 'failed';
    const head = job.state === 'partial' ? 'partly done' : 'failed';
    const cause = job.why ?? job.end ?? 'failed';
    const pending = this.p.ask?.({
      key: ASK_KEY,
      text: `job #${job.id} ${job.command} ${word} (${clipText(cause, 70)}): retry it, go on with the next, or pause the queue?`,
      choices: [
        { id: 'retry', label: 'retry it (next in line)', aliases: ['yes', 'again'], short: 'Retry', done: 'Retried' },
        { id: 'next', label: 'go on with the next', aliases: def === 'next' ? ['no', 'skip', 'go'] : ['skip', 'go'], short: 'Skip', done: 'Skipped' },
        { id: 'stop', label: 'pause the queue', aliases: def === 'stop' ? ['no', 'pause'] : ['pause'], short: 'Pause queue', done: 'Queue paused' },
      ],
      default: def,
      // the message card's words (Discord): the matter, the cause, the push line
      title: `Job #${job.id} ${head}: ${job.command}`,
      detail: job.why && job.end && job.why !== job.end ? `${job.why} (${job.end})` : cause,
      push: `Job #${job.id} ${head}: retry, skip or pause the queue?`,
    });
    if (!pending) return false;
    const asking = { job, since: this.now(), held: undefined as string | undefined };
    // with `onfail stop` the queue is paused now, as before the question (kept on disk: a restart while it waits leaves
    // the queue paused, never running on); an answer of retry or next takes back this pause only
    if (def === 'stop' && !this.data.paused) {
      asking.held = `#${job.id} ${head}: the owner is asked`;
      this.setPaused(true, asking.held);
    }
    this.asking = asking;
    pending.then(
      (a) => this.answered(asking, a),
      () => this.answered(asking, { id: 0, choice: def, how: 'closed', afterMs: 0 }),
    );
    return true;
  }

  private answered(asking: { job: QueueJob; since: number; held: string | undefined }, a: AskAnswer): void {
    if (this.asking !== asking) return;
    this.asking = undefined;
    const job = asking.job;
    const who = a.how === 'timeout' ? 'unanswered: the onfail rule' : a.how === 'replaced' || a.how === 'closed' ? `${a.how}: the onfail rule` : `${a.by ?? 'the owner'} chose ${a.choice}`;
    this.log.info(`queue: #${job.id} ${stateWord(job.state)}; ${who} (${a.choice})`);
    // the pause made while asking (onfail stop) is taken back; a stop below pauses again with who chose it
    if (asking.held !== undefined && this.data.paused && this.data.why === asking.held) this.setPaused(false);
    if (a.choice === 'retry') {
      const via: JobVia = a.how === 'panel' || a.how === 'console' || a.how === 'discord' ? a.how : 'chat';
      const r = this.add(job.command, a.by ?? job.by, via, true);
      this.p.say(r.ok ? `queue: #${job.id} again as #${r.job.id} ${r.job.command} (${who})` : `queue: #${job.id} not retried: ${r.why}`);
    } else if (a.choice === 'stop') {
      if (!this.data.paused) this.setPaused(true, `#${job.id} ${stateWord(job.state)} (${who})`);
      this.p.say(`queue: paused: #${job.id} ${job.command} ${stateWord(job.state)} (${who}); !queue resume goes on`);
    }
    this.freeSince = undefined;
    this.changed();
  }

  /** the job a question waits on (the panel's hold line, tests). */
  askingAbout(): QueueJob | undefined {
    return this.asking?.job;
  }

  // ---- decision 0153: retries, resume, typed commands -------------------------------------------------------------------

  /**
   * After a try that did not reach its goal: the job waits for its next try when the try's end passes by itself
   * (tasks/retry.ts retryCause), tries are left and its kind goes on safely (resumePlan). `finished`: the tries before
   * had got all of it. Undefined: this end is the job's end.
   */
  private retryAfter(job: QueueJob, e: TryEnd, now: number): 'retry' | 'finished' | undefined {
    const max = this.retryMax();
    if (max === 0 || (e.state !== 'failed' && e.state !== 'partial')) return undefined;
    const c = retryCause(e);
    if (!('cause' in c)) {
      this.log.info(`queue: #${job.id} not tried again (${c.never})`);
      return undefined;
    }
    const tries = 1 + max;
    if ((job.try ?? 1) >= tries) return undefined;
    const plan = resumePlan(job.command, this.prefix, c.cause, { got: job.got, wanted: job.wanted });
    if ('not' in plan) {
      this.log.info(`queue: #${job.id} not tried again: ${plan.not}`);
      return undefined;
    }
    if (plan.finished) return 'finished';
    this.schedule(job, c.cause, plan, e.why ?? e.end, now, tries);
    return 'retry';
  }

  /** The job waits for its next try (it keeps its place: first in line); one `normal` line unless `silent`. */
  private schedule(job: QueueJob, cause: RetryCause, plan: Exclude<ResumePlan, { not: string }>, why: string | undefined, now: number, tries: number, silent = false): void {
    const t = job.try ?? 1;
    const delay = retryDelayMs(t);
    const prog: Progress = { got: job.got, wanted: job.wanted };
    job.state = 'waiting';
    job.try = t + 1;
    job.tries = tries;
    job.retryAt = now + delay;
    job.base = plan.base;
    if (plan.base !== undefined) job.got = plan.base;
    job.next = plan.line !== job.command ? plan.line : undefined;
    job.adopt = plan.adopt;
    job.endedAt = undefined;
    job.end = undefined;
    job.how = undefined;
    job.endedBy = undefined;
    const keeps = keepsText(job.command, plan, cause, prog);
    job.why = clip(`${causeText(cause, why)}${keeps ? `; ${keeps}` : ''}`);
    const inS = Math.round(delay / 1000);
    this.log.info(`queue: #${job.id} ${job.command}: ${tryText(job)} in ${inS} s (${cause}${job.next ? `: ${job.next}` : ''})`);
    events.emit('queue.retry', { id: job.id, command: job.command, try: job.try, tries, cause, why: job.why, inS, ...(job.next ? { next: job.next } : {}) });
    if (!silent) this.p.say(`queue: #${job.id} ${job.command}: ${tryText(job)} in ${inS} s (${job.why})`, 'normal');
  }

  /** A job that waits for its next try, removed: it ends cancelled by the owner after the tries it had. */
  private dropRetry(job: QueueJob, by: string): void {
    job.try = Math.max(1, (job.try ?? 2) - 1);
    job.endedBy = 'owner';
    job.why = `stopped by ${by} while it waited for its next try`;
    this.end(job, 'cancelled', job.why, 'removed');
  }

  /** A job's retry fields go when it ends (its try and tries stay: the view says how many it took). */
  private clearRetry(job: QueueJob): void {
    job.retryAt = undefined;
    job.base = undefined;
    job.next = undefined;
    job.adopt = undefined;
  }

  /** A job whose tries had got all of it before it ended (a restart just after its last block): done. */
  private finishedBefore(job: QueueJob, now: number): void {
    job.state = 'done';
    job.endedAt = now;
    job.how = 'restart';
    job.endedBy = undefined;
    job.why = undefined;
    job.end = `it had got all of it${job.got !== undefined && job.wanted !== undefined ? ` (${job.got} of ${job.wanted})` : ''}`;
    this.clearRetry(job);
    this.log.info(`queue: #${job.id} ${job.command}: ${job.end}`);
  }

  /** A typed command's work a restart or a death cut short: said once, or queued and resumed (resumeTyped). */
  private typedCut(rec: TypedRecord, cause: 'restart' | 'death', now: number): void {
    const prog: Progress = { got: rec.got, wanted: rec.wanted };
    const plan = resumePlan(rec.command, this.prefix, cause, prog);
    let queued: { id: number; tryText: string; paused: boolean } | undefined;
    if (this.p.resumeTyped?.() === true && !('not' in plan) && !plan.finished && this.waiting().length < QUEUE_MAX) {
      const job: QueueJob = { id: this.data.nextId++, command: rec.command, by: rec.by, via: rec.via, addedAt: now, state: 'waiting', got: rec.got, wanted: rec.wanted };
      const i = this.data.jobs.findIndex((j) => j.state === 'waiting');
      if (i < 0) this.data.jobs.push(job);
      else this.data.jobs.splice(i, 0, job);
      this.schedule(job, cause, plan, undefined, now, Math.max(2, 1 + this.retryMax()), true);
      queued = { id: job.id, tryText: tryText(job), paused: this.data.paused };
    }
    const note = typedNote({ command: rec.command, cause, plan, prog, ...(queued ? { queued } : {}) });
    this.log.info(`queue: typed ${rec.command} cut short by ${cause === 'restart' ? 'a restart' : 'a death'}${queued ? `: queued as #${queued.id}` : ''}`);
    this.p.say(note);
    if (queued) this.changed();
  }

  /** A command typed outside the queue that may be cut short: its work is followed (the scope it runs in). */
  private followTyped(name: string, args: readonly string[], by: string, via: JobVia): void {
    if (!this.p.scopeOf || queueRefusal(name, args, (n) => this.p.has(n))) return;
    const command = `${this.prefix}${[name.toLowerCase(), ...args].join(' ')}`;
    if (command.length > COMMAND_MAX) return;
    const now = this.now();
    this.typedW.push({ rec: { command, by, via, at: now }, scope: currentScope(), t0: now, procs: new Map(), owned: [], hBefore: this.p.holders.map((h) => h.current()), seen: false, died: false });
    while (this.typedW.length > TYPED_MAX) this.typedW.shift();
  }

  /** Every tick: the typed commands' work; one that ended goes (a death that cut it is told of). */
  private tickTyped(now: number): void {
    if (this.typedW.length === 0) return;
    const users = this.p.userProcesses();
    const live = new Set(users);
    let dirty = false;
    for (const tw of [...this.typedW]) {
      for (const p of users) {
        if (tw.procs.has(p) || tw.scope === undefined || this.p.scopeOf?.(p) !== tw.scope || this.w?.procs.has(p)) continue;
        const rec: { outcome?: JobResult } = {};
        tw.procs.set(p, rec);
        resultPromise(p)?.then(
          (v) => {
            rec.outcome = v;
          },
          () => undefined,
        );
      }
      this.p.holders.forEach((h, i) => {
        const cur = h.current();
        if (!cur || cur === tw.hBefore[i] || now - tw.t0 > TYPED_OWN_MS || tw.owned.some((o) => o.job === cur) || this.w?.owned.some((o) => o.job === cur)) return;
        const o: { h: JobHolder; job: object; end?: string } = { h, job: cur };
        tw.owned.push(o);
        h.end?.(cur)?.then(
          (line) => {
            o.end = line;
          },
          () => undefined,
        );
      });
      const running = [...tw.procs.keys()].filter((p) => !p.done && live.has(p));
      const on = running.length > 0 || tw.owned.some((o) => o.h.current() === o.job);
      if (on) {
        tw.idleSince = undefined;
        if (this.p.dead?.() === true) tw.died = true;
        if (!tw.seen) {
          tw.seen = true;
          dirty = true;
        }
        for (const p of running) {
          const c = p.jobCounts?.();
          if (c && (c.got !== tw.rec.got || c.wanted !== tw.rec.wanted)) {
            tw.rec.got = c.got;
            tw.rec.wanted = c.wanted;
            dirty = true;
          }
        }
        continue;
      }
      if (!tw.seen) {
        // no work seen: a command that only answered, or one that refused
        if (now - tw.t0 > START_MAX_MS) this.typedW.splice(this.typedW.indexOf(tw), 1);
        continue;
      }
      tw.idleSince ??= now;
      if (now - tw.idleSince < SETTLE_MS) continue;
      this.typedW.splice(this.typedW.indexOf(tw), 1);
      dirty = true;
      const outs = [...tw.procs.values()].map((x) => x.outcome).filter((x): x is JobResult => x !== undefined);
      const byDeath =
        tw.owned.length > 0 ? tw.owned.some((o) => o.end !== undefined && DEATH_RE.test(o.end))
        : outs.some((o) => o.by === 'death') || (tw.died && !outs.some((o) => o.state === 'done' || o.by === 'owner' || o.by === 'newer command'));
      if (byDeath) this.typedCut(tw.rec, 'death', now);
    }
    if (dirty) {
      const seen = this.typedW.filter((t) => t.seen).map((t) => t.rec);
      this.data.typed = seen.length ? seen : undefined;
      this.saveOnly();
    }
  }

  /** The running try's counts (a counting kind) as the job's, kept in the file (a restart reads them). */
  private track(w: Watch): void {
    const users = new Set(this.p.userProcesses());
    let c: { got: number; wanted: number } | undefined;
    for (const p of w.procs.keys()) if (!p.done && users.has(p)) c = p.jobCounts?.() ?? c;
    if (!c) return;
    const j = w.job;
    const got = (j.base ?? 0) + c.got;
    const wanted = j.base !== undefined ? (j.wanted ?? j.base + c.wanted) : c.wanted;
    if (got === j.got && wanted === j.wanted) return;
    j.got = got;
    j.wanted = wanted;
    this.saveOnly();
  }

  /** The newest HISTORY_KEEP ended jobs stay. */
  private trim(): void {
    const ended = this.data.jobs.filter((j) => j.state !== 'waiting' && j.state !== 'running');
    if (ended.length <= HISTORY_KEEP) return;
    const drop = new Set(ended.slice(0, ended.length - HISTORY_KEEP));
    this.data.jobs = this.data.jobs.filter((j) => !drop.has(j));
  }

  // ---- what it shows ---------------------------------------------------------------------------------------------------

  /** The running job's live line: its process's status, or its job's. */
  private liveLine(w: Watch): string | null {
    const users = new Set(this.p.userProcesses());
    for (const o of w.owned) if (o.h.current() === o.job) return o.h.status?.(o.job) ?? null;
    for (const p of w.procs.keys()) {
      if (p.done || !users.has(p)) continue;
      try {
        return p.status().line;
      } catch {
        return p.name;
      }
    }
    return null;
  }

  /** The command typed meanwhile that holds the queue until its work has ended (`!goto`), or undefined. */
  heldBy(): string | undefined {
    return this.typedHold ? `${this.prefix}${this.typedHold.name}` : undefined;
  }

  /** Why the next job does not start yet (null: nothing waits or it starts now). */
  hold(): string | null {
    return this.holdWhy;
  }

  view(endedMax = 10): QueueView {
    const w = this.w;
    const ended = this.data.jobs.filter((j) => j.state !== 'waiting' && j.state !== 'running').slice(-endedMax);
    return {
      paused: this.data.paused,
      why: this.data.paused ? (this.data.why ?? null) : null,
      onFail: this.data.onFail,
      running: w ? { ...viewOf(w.job), line: this.liveLine(w) } : null,
      waiting: this.waiting().map(viewOf),
      ended: ended.map(viewOf),
      hold: w ? null : this.holdWhy,
    };
  }

  /** `!queue`: one or two lines. */
  lines(): string[] {
    const v = this.view(3);
    const head = `queue${v.paused ? ` (paused: ${v.why ?? 'paused'})` : ''}${v.onFail === 'stop' ? ' (a failure pauses it)' : ''}:`;
    const parts: string[] = [];
    // decision 0153: a job tried again says which try it is
    const tried = (j: QueueJobView): string => (j.try !== undefined ? tryText(j) : '');
    if (v.running) {
      const inner = [tried(v.running), v.running.line ?? ''].filter(Boolean).join('; ');
      parts.push(`running #${v.running.id} ${v.running.command}${inner ? ` (${inner})` : ''}`);
    }
    if (v.waiting.length) parts.push(`waiting ${v.waiting.map((j) => `#${j.id} ${j.command}${j.try !== undefined ? ` (${tried(j)})` : ''}`).join(', ')}`);
    else if (!v.running) parts.push('nothing waits');
    if (!v.running && v.hold && v.waiting.length) parts.push(`next when free: ${v.hold}`);
    const out = [`${head} ${parts.join('; ')}`];
    if (v.ended.length) {
      // each ended job's why cut at a word with its brackets closed, so that the line fits one chat message
      const ended = [...v.ended].reverse();
      const heads = ended.map((j) => `#${j.id} ${j.command} ${stateWord(j.state)}${j.try !== undefined ? ` after ${j.try} tries` : ''}`);
      const whys = ended.map((j) => (j.why ?? j.end ?? '').replace(/ \(after \d+ tries\)$/, ''));
      const fixed = 'ended: '.length + heads.reduce((a, h) => a + h.length, 0) + 2 * (ended.length - 1) + 3 * whys.filter(Boolean).length;
      const room = whyRoom(whys.map((w) => w.length), ENDED_LINE - fixed);
      const parts = heads.map((h, i) => {
        const w = whys[i] ? cutWords(whys[i], room[i]!) : '';
        return w && w !== '...' ? `${h} (${w})` : h;
      });
      out.push(`ended: ${parts.join('; ')}`);
    }
    return out;
  }
}
