// Retries and resume for queued jobs (decision 0153, docs/queue.md "Retries" and "Resume"). The rules the job queue
// (tasks/queue.ts) follows when a try of a job ends without its goal, in one place:
//
//   retryCause({ state: 'failed', endedBy: 'restart' })        // { cause: 'restart' }
//   retryCause({ state: 'partial', why: 'got 8 of 20 iron: only 8 were in the chests I know: ...' })  // { never: 'shortfall' }
//   retryDelayMs(1)                                              // 10 000 before the first retry, 60 000 before the second
//   resumePlan('!mine 64 iron_ore', '!', 'restart', { got: 40, wanted: 64 })   // { line: '!mine 24 iron_ore', base: 40 }
//
// Tried again by itself:
//   - a try ended by a restart or a lost connection;
//   - a try ended by a death (the queue starts the next try once the bot is back in the game and free: the walk home
//     after the respawn and a `!get` job's own walk back for its drops come first);
//   - a failure whose words say it passes by itself (PASSING: a chunk not loaded yet, the server not answering in time).
// Never: a cancel (the owner, a newer command), the brake, the watchdog, the time limit, a usage or permission refusal,
// an explicit shortfall a new try would not change (`only 8 were in the chests I know`), and every other failure.
//
// A new try is the same job going on (RESUME: what each kind keeps). A kind not in the list is not tried again after a
// restart, a disconnect or a death: it may have half done its work (a quarry digs from where the bot stands).
import type { EndedBy } from './process/result.ts';
import { cutWords } from '../chat/style.ts';

export type RetryCause = 'restart' | 'disconnect' | 'death' | 'passing';

/** The first retry waits this long; each later one RETRY_GROWTH times longer, at most RETRY_DELAY_MAX_MS. */
export const RETRY_FIRST_MS = 10_000;
export const RETRY_GROWTH = 6;
export const RETRY_DELAY_MAX_MS = 10 * 60_000;

/** How long before retry `n` (1 = the first retry, the job's try 2): 10 s, 60 s, 6 min, 10 min ... */
export function retryDelayMs(n: number): number {
  return Math.min(RETRY_DELAY_MAX_MS, RETRY_FIRST_MS * RETRY_GROWTH ** Math.max(0, Math.floor(n) - 1));
}

/**
 * The words of failures that pass by themselves, and where each comes from:
 * - a chunk not loaded yet: skills/nav/reach.ts causeWords (`unloaded: the goal is in unloaded world, walk closer`, a
 *   walk that found no way while the goal's chunks were not in), skills/nav/navigator.ts shortWhy (`the world past here
 *   is not loaded`, a walk stopped short at the loaded world's edge), skills/mine/quarry.ts (`the box is not loaded`),
 *   a dig or a place refused with the `unloaded` reason, world/index.ts waitForChunks (`... waiting for chunks`);
 * - the server not answering in time: skills/container/chest.ts and world/containers.ts `timeout` (a chest that did
 *   not open, an item move the server did not answer; in words `it took too long`, result.ts REASON_WORDS), the
 *   crafter's `no answer to the craft`, a walk's own `timeout`.
 */
export const PASSING: readonly { re: RegExp; what: string }[] = [
  { re: /\bunloaded\b|\bnot loaded\b|\bwaiting for chunks\b/i, what: 'a chunk was not loaded yet' },
  { re: /\btimed? ?out\b|\btook too long\b|\bno answer\b|\bdid not answer\b/i, what: 'the server did not answer in time' },
];

/** A refusal for usage or permission: a new try gives the same answer. */
export const REFUSAL_RE = /(^usage: |^unknown command |^no command |\bnot an owner\b|\bpermission\b|\bnot allowed\b|^cannot queue )/i;
/** An explicit shortfall a new try would not change (`only 8 were in the chests I know`, `; short: bed`, `short of`). */
export const SHORTFALL_RE = /(\bonly \d+ (were |was )?(in|left|known)\b|; short: |\bshort of\b)/i;

/** How a try ended, as the queue saw it. */
export interface TryEnd {
  state: string;
  endedBy?: EndedBy | undefined;
  why?: string | undefined;
  end?: string | undefined;
}

/** Why a try is tried again, or why it never is (a short key: tests and the log). */
export function retryCause(e: TryEnd): { cause: RetryCause } | { never: string } {
  if (e.state === 'done') return { never: 'done' };
  if (e.state === 'cancelled') return { never: 'cancelled' };
  if (e.state === 'skipped') return { never: 'skipped' };
  if (e.state !== 'failed' && e.state !== 'partial') return { never: e.state };
  const by = e.endedBy;
  if (by === 'brake' || by === 'watchdog' || by === 'time limit' || by === 'owner' || by === 'newer command') return { never: by };
  const words = [e.why, e.end].filter((x): x is string => !!x);
  if (words.some((w) => REFUSAL_RE.test(w))) return { never: 'refusal' };
  if (by === 'restart' || by === 'disconnect' || by === 'death') return { cause: by };
  if (words.some((w) => SHORTFALL_RE.test(w))) return { never: 'shortfall' };
  if (words.some((w) => PASSING.some((p) => p.re.test(w)))) return { cause: 'passing' };
  return { never: 'not passing' };
}

/** What the tries before had got, for a kind that counts. */
export interface Progress {
  got?: number | undefined;
  wanted?: number | undefined;
}

/**
 * The next try of a job: the line it runs, what the tries before had got (`base`, a counting kind: the job's got is
 * base plus the new try's), the process a try takes over when the work went on by itself (`adopt`), `finished` when
 * the tries before had got it all. `not`: the kind does not go on safely, why.
 */
export type ResumePlan = { line: string; base?: number; adopt?: string; finished?: boolean } | { not: string };

/** `!build` words that build (each keeps its progress: `!build resume` goes on with it). */
const BUILDS = new Set(['fill', 'clear', 'replace', 'wall', 'floor', 'pillar', 'file', 'resume']);
const isCount = (w: string | undefined): boolean => w !== undefined && /^\d+$/.test(w);

/**
 * How a job goes on after a try ended by `cause` (docs/queue.md "Resume"; each kind's rule there):
 *   goto, home go          the same line: the goal
 *   bring, get             the same line: what is carried counts, it gets only what is still missing
 *   unload, chests scan    the same line: nothing to keep
 *   mine (one kind)        the count still wanted; after a death the whole count (what was carried was dropped)
 *   mine (several kinds)   the same line, from the top (the counts of each kind are not kept)
 *   gather n x y z         the logs still wanted into the chest (kept after a death: they are in the chest)
 *   gather n               the same line: the logs carried count
 *   build                  `!build resume` (its own progress), taking over a build that went on by itself
 * Every other kind: not (it may have half done its work).
 */
export function resumePlan(line: string, prefix: string, cause: RetryCause, prog: Progress = {}): ResumePlan {
  const words = line.slice(prefix.length).trim().split(/\s+/).filter(Boolean);
  const name = (words[0] ?? '').toLowerCase();
  const args = words.slice(1);
  const a0 = (args[0] ?? '').toLowerCase();
  const not = { not: `${prefix}${name} is not run again by itself: it may have half done its work` };
  switch (name) {
    case 'goto':
    case 'bring':
    case 'get':
    case 'unload':
      return { line };
    case 'home':
      return a0 === 'go' ? { line } : not;
    case 'chests':
      return a0 === 'scan' ? { line } : not;
    case 'build':
      return BUILDS.has(a0) ? { line: `${prefix}build resume`, adopt: 'build' } : not;
    case 'mine': {
      const counts = args.filter(isCount);
      if (counts.length > 1) return { line }; // several kinds: from the top
      const asked = counts.length === 1 ? Number(counts[0]) : 1;
      // what the tries before had got: dropped at a death
      const had = cause === 'death' ? 0 : Math.max(0, Math.floor(prog.got ?? 0));
      const wanted = Math.max(asked, Math.floor(prog.wanted ?? asked));
      const left = wanted - had;
      if (left <= 0) return { line, base: had, finished: true };
      if (had === 0) return { line, base: 0 };
      const rest = args.filter((w) => !isCount(w));
      return { line: `${prefix}mine ${left} ${rest.join(' ')}`.trimEnd(), base: had };
    }
    case 'gather': {
      if (!isCount(args[0])) return not;
      const chest = args.length >= 4 && args.slice(1, 4).every((w) => /^-?\d+$/.test(w));
      if (!chest) return { line };
      // into a chest: what the tries before put there stays there, a death or not
      const had = Math.max(0, Math.floor(prog.got ?? 0));
      const wanted = Math.max(Number(args[0]), Math.floor(prog.wanted ?? Number(args[0])));
      const left = wanted - had;
      if (left <= 0) return { line, base: had, finished: true };
      return had === 0 ? { line, base: 0 } : { line: `${prefix}gather ${left} ${args.slice(1).join(' ')}`, base: had };
    }
    default:
      return not;
  }
}

/** The cause in plain words for the retry line (`the bot restarted`). */
export function causeText(cause: RetryCause, why?: string): string {
  switch (cause) {
    case 'restart':
      return 'the bot restarted';
    case 'disconnect':
      return 'the connection was lost';
    case 'death':
      return 'the bot died';
    case 'passing':
      return why ? cutWords(why, 90) : 'it failed for a moment';
  }
}

/** What the next try keeps, in words (`40 of 64 done: !mine 24 iron_ore`), or undefined when it runs the same line. */
export function keepsText(command: string, plan: { line: string; base?: number }, cause: RetryCause, prog: Progress): string | undefined {
  if (plan.line !== command) return `${plan.base !== undefined && prog.wanted !== undefined ? `${plan.base} of ${prog.wanted} done: ` : ''}going on with ${plan.line}`;
  if (cause === 'death' && /^\S+ ?mine\b/.test(command) && (prog.got ?? 0) > 0) return 'from the start: what I carried was dropped';
  return undefined;
}

/**
 * The one line said once for a typed command (not queued) a restart or a death cut short: what it was doing and how
 * to go on. `queued`: it was put in the queue (resumeTyped on) as job #n.
 */
export function typedNote(o: { command: string; cause: 'restart' | 'death'; plan: ResumePlan; prog: Progress; queued?: { id: number; tryText: string; paused: boolean } }): string {
  const head = o.cause === 'restart' ? `before the restart I was running ${o.command}` : `the death stopped ${o.command}`;
  const had = o.prog.got !== undefined && o.prog.wanted !== undefined ? ` (${o.prog.got} of ${o.prog.wanted} done)` : '';
  if ('not' in o.plan) return `${head}${had}; ${o.plan.not}`;
  if (o.queued) return `${head}${had}: it goes on as queued job #${o.queued.id} (${o.queued.tryText})${o.queued.paused ? '; the queue is paused: !queue resume' : ''}`;
  if (o.plan.finished) return `${head}${had}: it had got all of it`;
  const dropped = o.cause === 'death' && o.plan.line === o.command && /^\S+ ?mine\b/.test(o.command) && (o.prog.got ?? 0) > 0 ? ' (what I carried was dropped)' : '';
  const how = o.plan.adopt ? `${o.plan.line} goes on with it` : o.plan.line === o.command ? `${o.plan.line} runs it again${dropped}` : `${o.plan.line} finishes it`;
  return `${head}${had}: ${how}`;
}
