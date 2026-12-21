// The owners hear of a job that ran long and ended short, and of a job that runs without getting anywhere
// (docs/processes.md "When a long job ends short" and "Working without getting anywhere", decision 0150 addendum
// 2026-12-01). It only says: nothing here stops, pauses or starts anything.
//
//   a job       every user process one command added (its scope: a build's sections, fetch rounds, box work and the
//               steps it dispatched are one job), or the processes of no command together; a `!get` or `!mend` job
//               (chat/commands-queue.ts jobHolders) with the processes of its steps. It ends when none of its
//               processes is left for JOB_SETTLE_MS. How it ended: its multi-step job's result, else its last result
//               that is not a step (the queue's rule, decision 0150).
//   its end     said once where its lines go (core/levels.ts: a whisper to the player who typed it, else the chat), at
//               the quiet level, when none of its own lines reached the game since its result came (an untagged end
//               line is verbose: a job started from the panel, Discord, the queue or a restart said it nowhere).
//   a long one  ran jobAlertTimes.longMs (10 min) or more and ended partly done or failed, not stopped by a person and
//               not by a death, a restart, a lost connection or the brake (those say it themselves): one line to the
//               owners (tellOwners: a whisper to each owner in the game, the chat only while none is), not to an owner
//               who already got its end, and the event job.long (a note on the panel and Discord, the alert slot).
//   no work     the work clock (watchdog.ts WorkWatch, the manager's watchWork): a job whose count of work done stands
//               still while it runs; its lines go to the owners the same way, with job.nowork and job.working.
import type { SaidLine } from '../chat/chat.ts';
import { whereText } from '../chat/commands.ts';
import { jobHolders } from '../chat/commands-queue.ts';
import { topicOf } from '../core/levels.ts';
import { currentScope, inScope, type CommandScope } from '../core/scope.ts';
import { cutWords } from '../core/style.ts';
import { events as defaultBus, type EventBus } from '../events/bus.ts';
import { resultPromise } from '../events/jobs.ts';
import { silentLogger, type Logger } from '../log.ts';
import { dangerOf, dangerWhere, minutesText, onlineOf, tellOwners } from './danger.ts';
import type { CommandDeps } from './process/deps.ts';
import type { Process } from './process/manager.ts';
import { stateWord, type JobResult } from './process/result.ts';
import { jobAlertTimes, type WorkAlert } from './process/watchdog.ts';
import type { JobHolder } from './queue.ts';

/** A job's processes all gone this long: it has ended (the next step of a build or a `!get` comes sooner). */
export const JOB_SETTLE_MS = 3000;
/** A `!get` or `!mend` job seen this soon after a job began is that job's (the command that started it). */
export const HOLDER_JOIN_MS = 5000;
/** Lines kept for the "did it reach the game" question. */
const SAID_KEEP_MS = 10 * 60_000;
const SAID_KEEP_MAX = 500;
/** Who or what ended a job that says it itself: no long-job line. */
const SAYS_ITSELF = new Set(['owner', 'newer command', 'death', 'restart', 'disconnect', 'brake']);

/** Who already got a job's end in the game: owners whispered (lower case), and whether the public chat had it. */
export interface Reached {
  names: Set<string>;
  chat: boolean;
}

const none = (): Reached => ({ names: new Set(), chat: false });

/** The lines said and where they went, by their command (Chat.onSaid). */
export class SaidLog {
  private lines: { at: number; scope: CommandScope | undefined; to: string | undefined; sent: boolean }[] = [];

  add(l: Pick<SaidLine, 'sent' | 'to'>, scope: CommandScope | undefined, at: number): void {
    this.lines.push({ at, scope, to: l.to, sent: l.sent });
    const old = at - SAID_KEEP_MS;
    let i = 0;
    while (i < this.lines.length && (this.lines[i]!.at < old || this.lines.length - i > SAID_KEEP_MAX)) i++;
    if (i > 0) this.lines.splice(0, i);
  }

  /** Where the lines of `scopes` (every command: undefined) that reached the game since `since` went. */
  reached(scopes: ReadonlySet<CommandScope | undefined> | undefined, since: number): Reached {
    const r = none();
    for (const l of this.lines) {
      if (l.at < since || !l.sent || (scopes && !scopes.has(l.scope))) continue;
      if (l.to) r.names.add(l.to.toLowerCase());
      else r.chat = true;
    }
    return r;
  }
}

export interface JobEndsPorts {
  /** The user processes now (ProcessManager.userProcesses). */
  users(): readonly Process[];
  /** The command a process was added for. */
  scopeOf(p: Process): CommandScope | undefined;
  /** The multi-step jobs (`!get`, `!mend`). */
  holders?: readonly Pick<JobHolder, 'name' | 'current' | 'outcome'>[];
  /** Say the job's end line at the quiet level in its command's scope (where its lines go). */
  sayEnd(line: string, scope: CommandScope | undefined, topic: string): void;
  /** One line to the owners in the game, but not to those in `skip` (tellOwners). */
  tell(line: string, skip: Reached): void;
  /** Where the lines of the job's commands went since `since` (undefined scopes: every command's). */
  reached(scopes: ReadonlySet<CommandScope | undefined> | undefined, since: number): Reached;
  /** The game takes a line now (spawned): else the job's own kept line goes out later, and no end line is added. */
  inGame?(): boolean;
  bus?: Pick<EventBus, 'emit'>;
  now?: () => number;
  log?: Logger;
}

interface JobRec {
  name: string;
  t0: number;
  scopes: Set<CommandScope | undefined>;
  keys: object[];
  procs: Map<Process, { outcome?: JobResult; at?: number }>;
  holder?: { h: Pick<JobHolder, 'name' | 'current' | 'outcome'>; job: object; outcome?: JobResult; at?: number };
  idleSince?: number;
}

/** The key of the processes added by no command. */
const NO_SCOPE: object = Object.freeze({});

/** `build`, not `build-hold` (the job's name: its first process's, without the step's part). */
const baseName = (n: string): string => n.split('-')[0] ?? n;

/**
 * A job's end in one line: `build: partly done: stopped at 212 of 640 placed: ...`, `build: done (640 of 640)`. Its why
 * says what would let it finish (decision 0150).
 */
export function endLine(name: string, r: JobResult): string {
  const counts = r.got !== undefined && r.wanted !== undefined ? ` (${r.got} of ${r.wanted})` : '';
  // a why that is already the job's own end line (`scan: done: ...`, `scan failed (...): ...`) is said as it is: the
  // head again made `scan: done: scan: done: ...` (Realm check 26)
  if (r.why && ownEndLine(name, r)) return r.why;
  if (r.state === 'done') return r.why ? `${name}: done: ${r.why}` : `${name}: done${counts}`;
  return `${name}: ${stateWord(r.state)}${r.why ? `: ${r.why}` : counts}`;
}

/** The why starts with the job's name and its state (`scan: done`, `scan: partly done`, `scan failed`). */
function ownEndLine(name: string, r: JobResult): boolean {
  const w = r.why ?? '';
  const state = stateWord(r.state);
  return [`${name}: ${state}`, `${name} ${state}`].some((h) => w === h || w.startsWith(`${h}:`) || w.startsWith(`${h} (`) || w.startsWith(`${h};`));
}

/** The line the owners get for a long job that ended short: `build ended partly done after 3 h 10 min: ...`. */
export function longLine(name: string, r: JobResult, ms: number): string {
  const how = r.by === 'watchdog' ? 'stalled' : `ended ${stateWord(r.state)}`;
  // the job's own end line without its head (`scan: partly done: 40 of 50 ...` -> `40 of 50 ...`)
  const why = r.why && ownEndLine(name, r) ? r.why.replace(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:? ${stateWord(r.state)}:? ?`), '') : r.why;
  return `${name} ${how} after ${minutesText(ms)}${why ? `: ${why}` : ''}`;
}

export class JobEnds {
  private readonly p: JobEndsPorts;
  private readonly bus: Pick<EventBus, 'emit'>;
  private readonly now: () => number;
  private readonly log: Logger;
  private readonly byKey = new Map<object, JobRec>();
  private readonly open: JobRec[] = [];
  readonly stats = { jobs: 0, endLines: 0, long: 0 };

  constructor(p: JobEndsPorts) {
    this.p = p;
    this.bus = p.bus ?? defaultBus;
    this.now = p.now ?? Date.now;
    this.log = p.log ?? silentLogger;
  }

  /** The jobs running now (tests, the status). */
  running(): { name: string; t0: number }[] {
    return this.open.map((j) => ({ name: j.name, t0: j.t0 }));
  }

  /** One look (every second). */
  tick(now = this.now()): void {
    let users: readonly Process[];
    try {
      users = this.p.users();
    } catch {
      users = [];
    }
    const live = new Set(users.filter((p) => !p.done));
    for (const h of this.p.holders ?? []) {
      let cur: object | undefined;
      try {
        cur = h.current();
      } catch {
        cur = undefined;
      }
      if (!cur || this.byKey.has(cur)) continue;
      const job = this.open.filter((j) => !j.holder && now - j.t0 <= HOLDER_JOIN_MS).at(-1) ?? this.newJob(h.name, now, undefined, false);
      const rec: NonNullable<JobRec['holder']> = { h, job: cur };
      job.holder = rec;
      job.keys.push(cur);
      this.byKey.set(cur, job);
      h.outcome?.(cur)?.then(
        (v) => {
          rec.outcome = v;
          rec.at = this.now();
        },
        () => undefined,
      );
    }
    for (const proc of live) {
      const scope = this.p.scopeOf(proc);
      const key = scope ?? NO_SCOPE;
      let job = this.byKey.get(key);
      if (!job) {
        // a step of a running `!get` or `!mend` job is that job's
        job = this.open.find((j) => j.holder && this.holderRuns(j)) ?? this.newJob(baseName(proc.name), now, scope, true);
        if (!job.scopes.has(scope)) job.scopes.add(scope);
        job.keys.push(key);
        this.byKey.set(key, job);
      }
      if (job.procs.has(proc)) continue;
      const rec: { outcome?: JobResult; at?: number } = {};
      job.procs.set(proc, rec);
      resultPromise(proc)?.then(
        (v) => {
          rec.outcome = v;
          rec.at = this.now();
        },
        () => undefined,
      );
    }
    for (const job of [...this.open]) {
      const on = [...job.procs.keys()].some((p) => live.has(p)) || this.holderRuns(job);
      if (on) {
        job.idleSince = undefined;
        continue;
      }
      job.idleSince ??= now;
      if (now - job.idleSince >= JOB_SETTLE_MS) this.end(job, now);
    }
  }

  private newJob(name: string, now: number, scope: CommandScope | undefined, withScope: boolean): JobRec {
    const job: JobRec = { name, t0: now, scopes: new Set(withScope ? [scope] : []), keys: [], procs: new Map() };
    this.open.push(job);
    this.stats.jobs++;
    return job;
  }

  private holderRuns(j: JobRec): boolean {
    if (!j.holder) return false;
    try {
      return j.holder.h.current() === j.holder.job;
    } catch {
      return false;
    }
  }

  /** How the job ended and when that was known; undefined: nothing of it handed out a result (nothing is said). */
  private resultOf(job: JobRec): { r: JobResult; at: number | undefined } | undefined {
    if (job.holder?.outcome) return { r: job.holder.outcome, at: job.holder.at };
    const all = [...job.procs.values()].filter((x) => x.outcome !== undefined);
    if (all.length === 0) return undefined;
    // a process replaced by a newer one of its name is not the job's end; a step decides only when nothing else ended
    const settled = all.filter((x) => x.outcome!.by !== 'newer command').sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    const main = settled.filter((x) => !x.outcome!.step);
    const pick = main.at(-1) ?? settled.at(-1) ?? all.at(-1)!;
    return { r: pick.outcome!, at: pick.at };
  }

  private end(job: JobRec, now: number): void {
    this.open.splice(this.open.indexOf(job), 1);
    for (const k of job.keys) if (this.byKey.get(k) === job) this.byKey.delete(k);
    const res = this.resultOf(job);
    if (!res) return;
    const { r } = res;
    const ms = (job.idleSince ?? now) - job.t0;
    // (Track FR6: a step its trip went on after, a walk out's leg, notifies nobody: the trip says its own end)
    if (r.state === 'cancelled' || r.onward === true) return;
    const since = (res.at ?? job.idleSince ?? now) - 1000;
    // a multi-step job with no process of its own: its end line is said by it, in a command this does not know
    const scopes = job.scopes.size > 0 ? job.scopes : undefined;
    const got = this.p.reached(scopes, since);
    const first = [...job.scopes][0];
    // the end line where the job's lines go (decision 0151): only when none of them reached the game
    if (!job.holder && got.names.size === 0 && !got.chat && r.by !== 'restart' && r.by !== 'death' && (this.p.inGame?.() ?? true)) {
      const line = endLine(job.name, r);
      this.stats.endLines++;
      this.log.info(`job end: ${job.name}: its end line reached no one: said at the quiet level: ${line}`);
      this.p.sayEnd(line, first, first ? topicOf(first) : job.name);
      if (first?.asker?.kind === 'player') got.names.add(first.asker.name.toLowerCase());
      else got.chat = true;
    }
    if (ms < jobAlertTimes.longMs || (r.state !== 'partial' && r.state !== 'failed') || (r.by !== undefined && SAYS_ITSELF.has(r.by))) return;
    const text = longLine(job.name, r, ms);
    this.stats.long++;
    this.p.tell(text, got);
    this.bus.emit('job.long', { job: job.name, state: r.state, durationS: Math.round(ms / 1000), why: r.why ?? stateWord(r.state), ...(r.by ? { endedBy: r.by } : {}), text });
    this.log.warn(`job end: ${text}`);
  }
}

// ---- the work clock's lines ----------------------------------------------------------------------------------------

/** What a job does, in words: `placed`, `placing`, and where to look and how to stop it. */
const WORK_WORDS: Readonly<Record<string, { did: string; doing: string; status: string; stop: string }>> = {
  build: { did: 'placed', doing: 'placing', status: 'build status', stop: 'build stop' },
  mine: { did: 'mined', doing: 'mining', status: 'status', stop: 'mine stop' },
  farm: { did: 'harvested', doing: 'harvesting', status: 'status', stop: 'farm stop' },
  quarry: { did: 'dug', doing: 'digging', status: 'status', stop: 'quarry stop' },
  tunnel: { did: 'dug', doing: 'digging', status: 'status', stop: 'tunnel stop' },
};
const WORK_DEFAULT = { did: 'done', doing: 'working', status: 'status', stop: 'stop' };

/** What holds a job, in words after `while I`. */
const HOLD_WORDS: Readonly<Record<string, string>> = {
  night: 'shelter for the night',
  flee: 'get away from danger',
  guard: 'fight off mobs',
  'food-stock': 'get food',
  food: 'get food',
  heal: 'go home to heal',
  home: 'go home',
  flight: 'fly',
  danger: 'am in danger (starving or hurt)',
};

/** `while I shelter for the night`, `while I'm busy (<what it does>)`. */
export function holdText(by: string | undefined, doing: string | undefined): string {
  const w = by ? HOLD_WORDS[by] : undefined;
  return w ? `while I ${w}` : `while I'm busy${doing || by ? ` (${doing ?? by})` : ''}`;
}

/** The line of a work alert (stuck, held, over); `where`: where the bot is, in words. */
export function workLine(a: Pick<WorkAlert, 'kind' | 'name' | 'ms' | 'again' | 'heldBy' | 'heldDoing' | 'line'>, where: string | undefined, prefix = '!'): string {
  const w = WORK_WORDS[a.name] ?? WORK_DEFAULT;
  const job = `the ${a.name}`;
  if (a.kind === 'over') return `${job} is ${w.doing} again after ${minutesText(a.ms)} with nothing ${w.did}`;
  const inside = [where, a.line ? `last: ${a.line}` : undefined].filter((x) => x).join('; ');
  if (a.kind === 'held') {
    return `${job} has ${w.did} nothing for ${minutesText(a.ms)} ${holdText(a.heldBy, a.heldDoing)}${where ? ` (${where})` : ''}: it goes on by itself after that; ${prefix}${w.stop} stops it`;
  }
  const head = a.again ? `${job} still has ${w.did} nothing after ${minutesText(a.ms)}` : `${job} has ${w.did} nothing for ${minutesText(a.ms)}`;
  return `${head}${inside ? ` (${inside})` : ''}: ${prefix}${w.status} shows more, ${prefix}${w.stop} stops it`;
}

/** The status line of a job in the alert, cut short (the whole line is in `!status`). */
export const LAST_LINE_MAX = 90;

// ---- the wiring ----------------------------------------------------------------------------------------------------

export interface JobAlerts {
  ends: JobEnds;
  said: SaidLog;
  stop(): void;
}

const alertsByTask = new WeakMap<object, JobAlerts>();

/** The task's job alerts (tests). */
export function jobAlertsOf(task: object): JobAlerts | undefined {
  return alertsByTask.get(task);
}

/** The job alerts of a task with a process manager (one row in tasks/registry.ts). */
export function registerJobAlerts(d: CommandDeps): JobAlerts | undefined {
  const processes = d.processes;
  if (!processes) return undefined;
  const online = onlineOf(d.conn);
  const said = new SaidLog();
  const offSaid = d.chat.onSaid((l) => said.add(l, currentScope(), Date.now()));
  const where = (): string | undefined =>
    dangerWhere({ pos: d.position(), dimension: d.world?.self.dimension, home: d.task.home?.get(), radius: d.settings.get('homeChestRadius'), fallback: whereText(d.task.statusNow?.()?.where) });
  const tell = (line: string, skip: Reached): void => {
    const to = tellOwners(d.chat, online.names(), line, Date.now(), { topic: 'job', skip: skip.names, noChat: skip.chat });
    d.log.info(`job alert: the line went ${to.length ? `as a whisper to ${to.join(', ')}` : skip.chat || skip.names.size ? 'to no one more (they had it)' : 'to the chat (no owner in the game)'}`);
  };
  const ends = new JobEnds({
    users: () => processes.userProcesses(),
    scopeOf: (p) => processes.scopeOf(p),
    holders: jobHolders(d.task),
    sayEnd: (line, scope, topic) => void inScope(scope, () => d.chat.sayKept(line, { level: 'quiet', topic, end: true })), // Track RF53: the end-line rule
    tell,
    reached: (scopes, since) => said.reached(scopes, since),
    inGame: () => d.conn.state === 'spawned',
    log: d.log,
  });
  const offWork = processes.watchWork({
    ms: () => jobAlertTimes.workMs,
    repeatMs: () => jobAlertTimes.repeatMs,
    heldBy: () => (dangerOf(d.task)?.current() ? 'danger' : undefined),
    on: (a) => {
      const text = workLine({ ...a, line: cutWords(a.line, LAST_LINE_MAX) }, where(), d.chat.prefix);
      tell(text, none());
      if (a.kind === 'over') defaultBus.emit('job.working', { job: a.name, afterS: Math.round(a.ms / 1000), text });
      else defaultBus.emit('job.nowork', { job: a.name, held: a.kind === 'held', minutes: Math.round(a.ms / 60_000), again: a.again, text });
      d.log[a.kind === 'over' ? 'info' : 'warn'](`work clock: ${text}`);
    },
  });
  const timer = setInterval(() => {
    try {
      ends.tick();
    } catch (e) {
      d.log.warn(`job alerts: tick failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, 1000);
  timer.unref();
  const stopTask = d.task.stop.bind(d.task);
  const alerts: JobAlerts = {
    ends,
    said,
    stop: () => {
      clearInterval(timer);
      offSaid();
      offWork();
    },
  };
  d.task.stop = () => {
    alerts.stop();
    alertsByTask.delete(d.task);
    stopTask();
  };
  alertsByTask.set(d.task, alerts);
  return alerts;
}
