// Job events from the process manager (decision 0059, docs/dev/events.md "Jobs"). The manager calls one
// line at each transition (tasks/process/manager.ts: add, finished, remove); this file turns them into
// job.started / job.finished / job.partial / job.failed / job.stopped (and home.arrived for the home return).
//
// A job is any process that ends: the owner's commands, a chore's episode, the home return. The
// persistent auto processes (flee, guard, night, the chore watchers) are registered once and never
// end, so they are not jobs (flee has its own event). How it ended is one result (decision 0150,
// tasks/process/result.ts JobResult): the process's `outcome` promise when it has one, else its
// `result` promise read by `outcomeOf` (the old shapes: SkillResult `{ok, reason}`, a state string like
// `done` / `failed` / `none_left`, `{state, reason}` of a build); a process without either finishes `done`.
import type { Process, StopReason } from '../tasks/process/manager.ts';
import { done, failed, isJobResult, isStopReason, lineResult, reasonWords, stopped, stopWhyOf, type JobResult } from '../tasks/process/result.ts';
import { currentActor } from './actor.ts';
import { currentScope } from '../chat/scope.ts';
import { events } from './bus.ts';
import { clipText as clip } from './registry.ts';

interface Tracked {
  t0: number;
  settled: boolean;
  hasResult: boolean;
  /** Who started it: the player who typed the command, else where it came from (`console`, `panel`, `discord`, `queue`). */
  by: string | undefined;
  /** Decision 0152: added by a queued job (the queue's own event notifies, not this one). */
  queued: boolean;
}

const tracked = new WeakMap<Process, Tracked>();

/** Old stop words (a death and the bot stopping have their own rule: stopped()). */
const STOP_WORDS = new Set(['stopped', 'interrupted', 'replaced', 'cancelled', 'canceled', 'preempted', 'death', 'dispose', 'dropped']);
const OK_WORDS = new Set(['done', 'finished', 'complete', 'completed', 'arrived', 'ok', 'full']);
/** Numbers worth showing next to a result (`killed 3, want 3`). */
const DETAIL_KEYS = ['killed', 'want', 'gained', 'crafted', 'wanted', 'fed', 'pairs', 'deposited', 'taken', 'placed', 'dug', 'distance', 'seconds'];

function details(o: Record<string, unknown>): string {
  const parts = DETAIL_KEYS.filter((k) => typeof o[k] === 'number').slice(0, 4).map((k) => `${k} ${String(o[k])}`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}

/** A stop word of an old shape as a result. */
function stopWord(w: string): JobResult {
  if (isStopReason(w)) return stopped(w);
  if (w === 'preempted') return stopped('replaced');
  return { state: 'cancelled', why: w };
}

/**
 * Classify a process result (pure; unit-tested): a JobResult as it is, and the old shapes of the processes that hand
 * out no `outcome`. A free-form line (a box step's `took 64 stone out of 2 chests`) is read by its words, never
 * taken for a failure because it is not one word.
 */
export function outcomeOf(v: unknown): JobResult {
  if (v === undefined || v === null) return done();
  if (isJobResult(v)) return v;
  if (typeof v === 'string') {
    if (STOP_WORDS.has(v)) return stopWord(v);
    if (OK_WORDS.has(v)) return done(v === 'done' ? undefined : v);
    if (/\s/.test(v)) return lineResult(clip(v));
    return failed(reasonWords(v));
  }
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const reason = o.reason === undefined ? undefined : typeof o.reason === 'string' ? o.reason : JSON.stringify(o.reason);
    if (typeof o.ok === 'boolean') {
      if (o.ok) return done(clip(`${reason ?? 'ok'}${details(o)}`));
      if (reason && STOP_WORDS.has(reason)) return stopWord(reason);
      return failed(clip(`${reasonWords(reason, 'failed')}${details(o)}`));
    }
    if (typeof o.state === 'string') {
      // a build's `{state: 'cancelled', reason}` (the manager's reason); `{state: 'stopped', reason}` says why it stopped
      if (reason && isStopReason(reason) && STOP_WORDS.has(o.state)) return stopped(reason);
      if (o.state === 'stopped' && reason) return failed(clip(reason));
      const r = outcomeOf(o.state);
      return r.state === 'failed' && reason ? failed(clip(`${r.why ?? o.state}: ${reason}`)) : r;
    }
    const d = details(o).trim();
    return done(d ? `done ${d}` : undefined);
  }
  return done(typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);
}

function isPersistent(p: Process): boolean {
  return (p as unknown as { persistent?: unknown }).persistent === true;
}

function lineOf(p: Process): string {
  try {
    return clip(p.status().line);
  } catch {
    return p.name;
  }
}

const seconds = (t: Tracked): number => Math.round((Date.now() - t.t0) / 100) / 10;

/** The counts of a result for an event (only when the job counts). */
const countsOf = (r: JobResult): { got?: number; wanted?: number } => (r.got !== undefined && r.wanted !== undefined ? { got: r.got, wanted: r.wanted } : {});

/** `token`: the manager's stop reason when it removed the job (job.stopped's `reason`). */
function settle(p: Process, r: JobResult, token?: StopReason): void {
  const t = tracked.get(p);
  if (!t || t.settled) return;
  t.settled = true;
  const durationS = seconds(t);
  const why = r.why ? clip(r.why) : undefined;
  const endedBy = r.by ? { endedBy: r.by } : {};
  // (`onward`: a step its job went on from another way, decision 0150 addendum: no note of its own)
  const whose = { kind: p.kind, ...(t.queued ? { queued: true } : {}), ...(r.onward ? { onward: true } : {}) };
  if (r.state === 'done') {
    events.emit('job.finished', { job: p.name, result: why ?? 'done', durationS, ...countsOf(r) });
    if (p.name === 'home') events.emit('home.arrived', { durationS });
  } else if (r.state === 'partial') {
    events.emit('job.partial', { job: r.trip ?? p.name, why: why ?? 'it fell short', durationS, ...countsOf(r), ...whose });
  } else if (r.state === 'failed') {
    // (Track FR3, W1: a step that was its trip's end is told as the trip, by the command typed)
    events.emit('job.failed', { job: r.trip ?? p.name, reason: why ?? 'failed', durationS, ...countsOf(r), ...endedBy, ...whose });
  } else {
    const by = currentActor()?.name;
    events.emit('job.stopped', { job: p.name, reason: token ?? 'stopped', durationS, ...(by ? { by } : {}), ...endedBy, ...(why ? { why } : {}) });
  }
}

/** The process's result: its `outcome` (a JobResult) first, else its `result` read by outcomeOf; undefined: neither. */
export function resultPromise(p: Process): Promise<JobResult> | undefined {
  const o = (p as unknown as { outcome?: unknown }).outcome;
  if (o instanceof Promise) return o as Promise<JobResult>;
  const r = (p as unknown as { result?: unknown }).result;
  return r instanceof Promise ? (r as Promise<unknown>).then(outcomeOf) : undefined;
}

/** ProcessManager.add: a job started (persistent processes are not jobs). */
export function jobAdded(p: Process): void {
  if (isPersistent(p) || tracked.has(p)) return;
  const result = resultPromise(p);
  const hasResult = result !== undefined;
  const by = currentActor()?.name;
  const scope = currentScope();
  tracked.set(p, { t0: Date.now(), settled: false, hasResult, by: scope?.asker?.kind === 'player' ? scope.asker.name : (by ?? scope?.via), queued: scope?.via === 'queue' });
  events.emit('job.started', { job: p.name, kind: p.kind, line: lineOf(p), ...(by ? { by } : {}) });
  if (result) {
    result.then(
      (v) => {
        settle(p, v);
      },
      (e: unknown) => {
        settle(p, failed(clip(e instanceof Error ? e.message : String(e))));
      },
    );
  }
}

/** Who started a job (a player's name, `console`, `panel`, `discord`, `queue`); undefined: nobody's command (a chore). `!status` says it. */
export function jobBy(p: Process): string | undefined {
  return tracked.get(p)?.by;
}

/** ProcessManager.finished: it ended by itself; the result promise says how (a process without one: done). */
export function jobFinished(p: Process): void {
  const t = tracked.get(p);
  if (t && !t.hasResult) settle(p, done());
}

/** ProcessManager.remove: stopped before it ended (`!stop`, replaced, a death, the bot exiting, the watchdog, the brake). */
export function jobRemoved(p: Process, reason: StopReason): void {
  settle(p, stopped(reason, {}, stopWhyOf(p)), reason);
}
