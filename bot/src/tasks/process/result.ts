// How a job ended (decision 0150, docs/processes.md "How a job ended"): one result that every job hands out and every
// reader uses (the job events, the queue, the away timeline, the panel's Activity, the owner's question on Discord).
//
//   done        it reached its goal
//   partial     it ended by itself short of its goal: got some, or did most of it (3 of 8 iron, 95 of 96 cells)
//   failed      it ended without its goal, or something it did not choose ended it (a death, a restart, a limit)
//   cancelled   the owner, or a newer command, stopped it
//
// `why` is a plain sentence a player understands; when the job fell short or failed it says what would let it finish
// (`needs 4 quartz: none in the chests I know`). `by` says who or what ended a job that did not end by itself.
// `step`: the result of one step of a larger job (a build's box work, a fetch round's hand-over): the job's own end
// decides over it.
//
//   readonly outcome = this.outcomeFrom(this.result, (v) => counted(got, want, 'no more trees near'));   // a process
//   stopped('replaced')                       // {state: 'cancelled', by: 'newer command', why: ...}
//   lineState('get kit: done in 212 s; short: bed (...)')   // 'partial' (a reply's words, for reply-only commands)
import { cutWords } from '../../core/style.ts';
import type { StopReason } from './manager.ts';

export const RESULT_STATES = ['done', 'partial', 'failed', 'cancelled'] as const;
export type ResultState = (typeof RESULT_STATES)[number];
export const ENDED_BY = ['owner', 'newer command', 'death', 'disconnect', 'restart', 'time limit', 'watchdog', 'brake'] as const;
export type EndedBy = (typeof ENDED_BY)[number];

export interface JobResult {
  state: ResultState;
  /** Who or what ended it, when it did not end by itself. */
  by?: EndedBy;
  /** How many it was asked for, and how many it got (items, cells, logs), when the job counts. */
  wanted?: number;
  got?: number;
  /** A plain sentence: what happened, and for partial or failed what would let it finish. */
  why?: string;
  /** One step of a larger job: the job's own end decides over it. */
  step?: boolean;
  /** A step that ended short while its job went on another way (a trip's flight, then the walk): its end notifies nobody. */
  onward?: boolean;
  /**
   * Track FR3 (W1): the job a step belongs to, by the command the player typed (`fly`): a step whose end is its job's one
   * end (the trip gave up there) is told under that name, not the step's own (`job goto failed` for a `!fly home`).
   */
  trip?: string;
}

/** A value that already is a JobResult (an old shape carries `reason` or `ok`, never both state words and those). */
export function isJobResult(v: unknown): v is JobResult {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.state === 'string' && (RESULT_STATES as readonly string[]).includes(o.state) && !('reason' in o) && !('ok' in o);
}

/** The words a player reads for a state (`!queue`, the queue's lines). */
export function stateWord(s: string): string {
  return s === 'partial' ? 'partly done' : s;
}

const clean = (r: JobResult): JobResult => {
  const out: JobResult = { state: r.state };
  if (r.by !== undefined) out.by = r.by;
  if (r.wanted !== undefined) out.wanted = r.wanted;
  if (r.got !== undefined) out.got = r.got;
  if (r.why) out.why = cutWords(r.why, 200);
  if (r.step) out.step = true;
  if (r.onward) out.onward = true;
  if (r.trip) out.trip = r.trip;
  return out;
};

export function done(why?: string, extra: Partial<JobResult> = {}): JobResult {
  return clean({ ...extra, state: 'done', ...(why ? { why } : {}) });
}

export function partial(why: string, extra: Partial<JobResult> = {}): JobResult {
  return clean({ ...extra, state: 'partial', why });
}

export function failed(why: string, extra: Partial<JobResult> = {}): JobResult {
  return clean({ ...extra, state: 'failed', why });
}

/** How the process manager's stop reason ends a job. */
const STOPS: Readonly<Record<StopReason, Pick<JobResult, 'state' | 'by' | 'why'>>> = {
  stopped: { state: 'cancelled', by: 'owner', why: 'stopped by the owner' },
  replaced: { state: 'cancelled', by: 'newer command', why: 'a newer command took its place' },
  dropped: { state: 'cancelled', by: 'newer command', why: 'a command took the bot over' },
  death: { state: 'failed', by: 'death', why: 'the bot died before it was finished: run it again' },
  dispose: { state: 'failed', by: 'restart', why: 'the bot was stopped (a restart) before it was finished: run it again' },
  // the watchdog (docs/processes.md "The watchdog") and the brake (docs/queue.md "The brake")
  stalled: { state: 'failed', by: 'watchdog', why: 'stopped: nothing changed for a long time: run it again' },
  brake: { state: 'failed', by: 'brake', why: 'the brake stopped the work: !brake says why, !brake release lets the bot work again' },
};

/** The manager's own words for one stop it made (the watchdog's: what the job was doing and since when nothing changed). */
const stopWhys = new WeakMap<object, string>();

/** Keep `why` as the words of the manager's stop of `p` (set just before the stop). */
export function noteStop(p: object, why: string): void {
  stopWhys.set(p, why);
}

/** The words the manager gave for its stop of `p`, if it gave any. */
export function stopWhyOf(p: object): string | undefined {
  return stopWhys.get(p);
}

export function isStopReason(s: unknown): s is StopReason {
  return typeof s === 'string' && Object.hasOwn(STOPS, s);
}

/**
 * A job the process manager stopped (`!stop`, replaced, a death, the bot stopping, the watchdog, the brake); what it had
 * got is kept. `why`: the manager's own words for this stop (stopWhyOf), in place of the reason's.
 */
export function stopped(reason: StopReason, had: Partial<JobResult> = {}, why?: string): JobResult {
  const s = STOPS[reason];
  const n = had.got !== undefined && had.wanted !== undefined ? ` (${had.got} of ${had.wanted} by then)` : '';
  return clean({ ...(had.wanted !== undefined ? { wanted: had.wanted } : {}), ...(had.got !== undefined ? { got: had.got } : {}), ...s, why: `${why ?? s.why}${n}`, ...(had.step ? { step: true } : {}) });
}

/**
 * A counting job's end: all of it = done; some = partial; none = failed. `short`: why it stopped short, in words that
 * say what would let it finish (`no more iron_ore known near: explore further or mine elsewhere`).
 */
export function counted(got: number, wanted: number, short: string, what = ''): JobResult {
  const g = Math.max(0, Math.floor(got));
  const of = `${g} of ${wanted}${what ? ` ${what}` : ''}`;
  if (g >= wanted) return done(undefined, { got: g, wanted });
  if (g > 0) return partial(`got ${of}: ${short}`, { got: g, wanted });
  return failed(`got ${of}: ${short}`, { got: g, wanted });
}

/** Reason tokens of the skills and processes in words a player reads (an unknown token: its words, `_` as spaces). */
const REASON_WORDS: Readonly<Record<string, string>> = {
  unreachable: 'no way there was found: pick a nearer place, or open a way',
  timeout: 'it took too long',
  timed_out: 'it took too long',
  corrected: 'the server kept moving the bot back',
  no_tool: 'no tool for it is carried: craft or bring one',
  no_pickaxe: 'no pickaxe that can mine it is carried: craft or bring one',
  none_left: 'none left that I know of near: explore further, or try elsewhere',
  low_health: 'my health got low: let me heal, then run it again',
  inventory_full: 'my inventory is full: unload at home (!unload), then run it again',
  'inventory full': 'my inventory is full: unload at home (!unload), then run it again',
  not_found: 'I cannot find them',
  interrupted: 'interrupted',
  error: 'an error stopped it (the log has it)',
  dusk: 'dusk came: it waits for the day',
  nothing_to_cook: 'nothing raw to cook is carried',
  no_fuel: 'no fuel: bring coal, charcoal or wood',
  no_furnace_item: 'no furnace carried and none could be made: bring 8 cobblestone',
  walk_failed: 'the walk to the furnace failed',
  no_spot: 'no room to set a furnace down here',
  place_failed: 'the furnace could not be set down',
  no_furnace: 'no furnace near: set one down or !furnace',
  dead: 'the bot died',
};

export function reasonWords(r: string | undefined, fallback = 'it did not finish'): string {
  if (!r) return fallback;
  return REASON_WORDS[r] ?? r.replace(/_/g, ' ');
}

/**
 * A walk's or a flight's `{ok, reason?, note?, nextTo?}` (SkillResult) as a result (decision 0150 addendum). An `ok` with
 * a note ended beside a goal cell nobody stands in: with `nextTo` it stood next to it, within the goal's reach
 * (navigator.ts NEXT_TO_REACH: a waypoint on a chest, a tree, a fence), which is done; without it, it only got near
 * (under a cell high in the air, finishShort within reach of a cell it could not get onto), which is partly done. The
 * note says where it stopped and why either way.
 */
export function skillResult(r: { ok: boolean; reason?: string; note?: string; nextTo?: string }): JobResult {
  if (r.ok) return !r.note ? done() : r.nextTo ? done(r.note) : partial(r.note);
  if (r.reason === 'interrupted') return { state: 'cancelled', why: 'interrupted' };
  if (r.reason === 'replaced') return stopped('replaced');
  const words = reasonWords(r.reason, 'it did not get there');
  return failed(r.note ? `${words} (${r.note})` : words);
}

/** An error thrown out of a job. */
export function errorResult(e: unknown): JobResult {
  return failed(`an error stopped it: ${e instanceof Error ? e.message : String(e)}`);
}

// ---- a reply's words (reply-only commands, a multi-step job's end line) ---------------------------------------------

/** Replies that read as a refusal or a failure (the chat's common forms, nl/plan.ts COMMON_FAIL, and the job words). */
export const FAIL_RE = /(^usage: |^unknown command |needs a task that can walk|^refused|not available|\bfailed\b|\bstopped\b|\bcannot\b|\bcan't\b|\bunreachable\b|\bgot nothing\b|\bno way\b| must be |^unknown setting|^no command |\bgave up\b|\btimed? ?out\b|^no |^[a-z]+: no [\w ]+ (for|to|in|near|within|known|carried)\b|\bmissing\b|\bnot (found|known|set)\b|^[a-z]+: no \w+ set\b|^[a-z]+: I know no\b|^[a-z]+: no waypoint\b)/i;
/** Replies that say the goal was reached, whatever other words they hold. */
export const OK_RE = /(: done in |already carried|^arrived at |^arrived next to |^here \(|^landed )/i;
/** An explicit shortfall: some of it is missing (`; short: bed`, `3 skipped`, `skipped: ...`). Never done. */
export const SHORT_RE = /(; short: |\bshort of\b|\b[1-9]\d* (cells? )?skipped\b|\bskipped: )/i;
/** Nothing came of it (`got nothing`, `took nothing`, `0 of 6`). Never done. */
export const NOTHING_RE = /(\bgot nothing\b|\btook nothing\b|(^|[^\d/])0 of \d+)/i;

/**
 * The state a reply-only command or a multi-step job's end line gives. An explicit shortfall is never done: in a line
 * that says the goal was reached (`get kit: done in 212 s; short: bed`, `...; food 0 of 6: !hunt got nothing`) it is
 * partly done; elsewhere a line that got nothing failed, and a shortfall without a failure word is partly done.
 */
export function lineState(line: string | undefined): 'done' | 'partial' | 'failed' {
  if (!line) return 'done';
  const ok = OK_RE.test(line);
  const fail = FAIL_RE.test(line);
  if (NOTHING_RE.test(line)) return ok ? 'partial' : 'failed';
  if (SHORT_RE.test(line)) return ok || !fail ? 'partial' : 'failed';
  return ok || !fail ? 'done' : 'failed';
}

/** A reply's or an end line's result (its words; `why` the line itself when it did not reach its goal). */
export function lineResult(line: string | undefined): JobResult {
  const s = lineState(line);
  return s === 'done' ? done(line) : s === 'partial' ? partial(line ?? '') : failed(line ?? 'failed');
}

// ---- the multi-step jobs and the build, read from what they hand out -------------------------------------------------

/**
 * The obtain job's (`!get`, `!get kit`) end line as a result. `gained`: the items its steps gained in all (a job that
 * stopped after it got some of the way is partly done).
 */
export function obtainResult(line: string, gained = 0): JobResult {
  const by = /: stopped by (\S+(?: \S+)?) after /.exec(line)?.[1];
  if (by) return clean({ state: 'cancelled', by: /^!(stop|get stop|queue)/.test(by) ? 'owner' : 'newer command', why: `stopped by ${by}` });
  if (line.includes(': failed (')) return failed(line);
  const s = lineState(line);
  if (s === 'done') return done();
  const after = /: stopped after [^:]*: (.*)$/.exec(line)?.[1];
  const short = /; short: ([^;]*)/.exec(line)?.[1];
  const food = /; (food \d+ of \d+: [^;]*)/.exec(line)?.[1];
  const why = after ?? (short ? `short of ${short}` : food) ?? line;
  return s === 'partial' || gained > 0 ? partial(why) : failed(why);
}

/** What a build's process ends with (skills/build/runner.ts RunnerEnd, and a cancel by the manager). */
export type BuildEndLike = { state: 'done' } | { state: 'stopped'; reason: string } | { state: 'paused' } | { state: 'restock'; items: string[] } | { state: 'again' } | { state: 'cancelled'; reason: StopReason };

/**
 * A build process's end as a result. `progress`: its progress line (`212 / 640 placed, 3 skipped`). A fetch round's
 * hand-over (`restock`) and a section planned again (`again`) are steps of the build, not its end.
 */
export function buildResult(end: BuildEndLike, progress: string, stopWhy?: string): JobResult {
  const m = /^(\d+) \/ (\d+) (\w+), (\d+) skipped/.exec(progress);
  const got = m ? Number(m[1]) : undefined;
  const wanted = m ? Number(m[2]) : undefined;
  const verb = m?.[3] ?? 'placed';
  const skipped = m ? Number(m[4]) : 0;
  const counts = got !== undefined && wanted !== undefined ? { got, wanted } : {};
  const of = got !== undefined ? `${got} of ${wanted} ${verb}` : progress;
  switch (end.state) {
    case 'done':
      return skipped > 0 ? partial(`${of}, ${skipped} cell${skipped === 1 ? '' : 's'} skipped: !build more says why`, counts) : done(undefined, counts);
    case 'cancelled':
      return stopped(end.reason, counts, stopWhy);
    case 'stopped': {
      // (a scaffold cleanup after `!build stop` ends with the stop's word)
      if (isStopReason(end.reason)) return stopped(end.reason, counts, stopWhy);
      const why = `stopped at ${of}: ${end.reason}`;
      return (got ?? 0) > 0 ? partial(why, counts) : failed(why, counts);
    }
    case 'restock':
      return done(`out of ${end.items.join(', ')}: fetching more`, { ...counts, step: true });
    default:
      return done(undefined, { ...counts, step: true });
  }
}

/** A build's box step (taking out of the chests, picking boxes up): its line's words, as one step of the build. */
export function stepLine(line: string, stopWhy?: string): JobResult {
  const c = /^cancelled: (\w+)/.exec(line)?.[1];
  if (c && isStopReason(c)) return { ...stopped(c, {}, stopWhy), step: true };
  const r = line.startsWith('failed: ') ? failed(line) : lineResult(line);
  return { ...r, step: true };
}
