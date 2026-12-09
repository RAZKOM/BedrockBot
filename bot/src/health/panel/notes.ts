// Notifications (decision 0116, docs/dev/away.md "Notifications"): which events become a notification, what each one
// says (what happened and what the owner can do), and the rate limit. Pure (unit-tested); health/panel/away.ts feeds it
// the bus and hands the notes to the open pages, which show them (a system notification where the browser allows one,
// else the page's banner and title).
//
// The rate limit, so three deaths in a minute are not three pings:
// - one kind (`life.died`) at most once per NOTE_COOLDOWN_MS; the ones in between are folded into one note sent when
//   the cooldown ends (`the bot died (3 times in 1 min 12 s)`, the last one's text);
// - at most NOTE_WINDOW_MAX notes in NOTE_WINDOW_MS over every kind; beyond it they wait, folded, until the window
//   frees a place;
// - a question (`ask.asked`) is never folded with another and skips the window (it needs an answer before its wait
//   runs out; the box keeps at most 4 open), but has its own cooldown of ASK_NOTE_COOLDOWN_MS.
import { durationText, formatEvent, type BotEvent } from '../../events/registry.ts';
import { cutWords, plural } from '../../chat/style.ts';
import { jobAlertTimes } from '../../tasks/process/watchdog.ts';

export const NOTE_COOLDOWN_MS = 60_000;
export const NOTE_WINDOW_MS = 10 * 60_000;
export const NOTE_WINDOW_MAX = 5;
export const ASK_NOTE_COOLDOWN_MS = 10_000;
/** Notes kept for the pages (the newest). */
export const NOTES_KEEP = 20;
export const NOTE_TITLE_MAX = 80;
export const NOTE_BODY_MAX = 300;

export interface Note {
  /** This run's sequence (a restart starts again: the page remembers the last `ts` it showed, not the id). */
  id: number;
  ts: number;
  /** The event kind it came from (`life.died`, `ask.asked`). */
  kind: string;
  /** The event id (the newest folded one). */
  event: number;
  title: string;
  body: string;
  /** Events folded into it (1: just this one). */
  n: number;
  /** A question's id (the page's answer buttons), else null. */
  ask: number | null;
  /**
   * what happened in one line (`zombie at 10 64 -3`), for a Discord message's body; the page shows `body`
   * and never gets this (AwayLive.state leaves it out).
   */
  line?: string;
}

export interface NoteDraft {
  key: string;
  kind: string;
  event: number;
  ts: number;
  title: string;
  body: string;
  ask: number | null;
  /** A question: no folding, no window. */
  urgent: boolean;
  /** see Note.line. */
  line?: string;
  /**
   * Decision 0152: notes of one key that stand for different things (each job's end): folded, they make one summary,
   * `<n> <group> in <time>` with the items listed, in place of the last one's text.
   */
  group?: string;
  item?: string;
}

const clip = (s: string, n: number): string => cutWords(s, n);
/** a note's one line at most. */
export const NOTE_LINE_MAX = 160;
const xyz = (p: unknown): string | undefined => {
  const q = p as { x?: unknown; y?: unknown; z?: unknown } | undefined;
  return q && typeof q.x === 'number' && typeof q.y === 'number' && typeof q.z === 'number' ? `${Math.floor(q.x)} ${Math.floor(q.y)} ${Math.floor(q.z)}` : undefined;
};

/** the server's death ids (`death.attack.<id>`) in words; an id not listed is shown as it is. */
const CAUSE_WORDS: Readonly<Record<string, string>> = {
  generic: 'killed',
  outOfWorld: 'fell out of the world',
  fall: 'fell',
  lava: 'lava',
  inFire: 'burned',
  onFire: 'burned',
  drown: 'drowned',
  starve: 'starved',
  explosion: 'blown up',
  inWall: 'suffocated',
  freeze: 'froze',
  wither: 'withered',
  lightningBolt: 'lightning',
  fallingBlock: 'a falling block',
  sweetBerry: 'a berry bush',
};

/** a death's cause and place in one line (`zombie at 10 64 -3`, `skeleton (arrow) at 4 70 2`, `fell at 3 70 9`). */
export function deathLine(d: Record<string, unknown>): string {
  const id = typeof d.cause === 'string' ? d.cause.replace(/^death\.attack\./, '').replace(/\.(player|item)$/, '') : undefined;
  const cause = id === undefined ? 'unknown cause' : (CAUSE_WORDS[id] ?? id);
  // the killer, when the server named one (`%entity.zombie.name`)
  const who = Array.isArray(d.messages) ? d.messages.map((m) => /^%?entity\.([a-z_]+)\.name$/.exec(String(m))?.[1]?.replace(/_/g, ' ')).find((m) => m !== undefined) : undefined;
  const at = xyz(d.at);
  // `mob` and `player` say only that something killed it: the killer is the cause then (`zombie`), else beside it (`skeleton (arrow)`)
  const what = who && who !== cause ? (cause === 'mob' || cause === 'player' ? who : `${who} (${cause})`) : cause;
  return clip(`${what}${at ? ` at ${at}` : ''}`, NOTE_LINE_MAX);
}

/** Decision 0152: the one key of every job's end (one note per end, a summary of those within the cooldown). */
export const JOB_NOTE_KEY = 'job.end';
/** A job ended by these has its note already (the death, the restart, the brake). */
const NOTED_ELSEWHERE = new Set(['death', 'restart', 'brake', 'owner', 'newer command']);

/**
 * A long job's end that job.long does not note (tasks/job-alerts.ts): these keep their own note (a stall's note says
 * `stalled`; job.long says nothing of a time limit or a lost connection).
 */
const LONG_NOT_NOTED = new Set(['time limit', 'disconnect', 'watchdog']);

/** Decision 0152: a job's end that notifies: a command typed outside the queue, or a queued job (its queue event). */
function jobNote(e: BotEvent, d: Record<string, unknown>, base: Omit<NoteDraft, 'key' | 'title' | 'body'>): NoteDraft | undefined {
  const queue = e.kind.startsWith('queue.');
  if (!queue && (d.kind !== 'user' || d.queued === true)) return undefined;
  // a step its job went on from another way (a trip's flight that came down short, then the walk): the job's own end notes
  if (d.onward === true) return undefined;
  if (typeof d.endedBy === 'string' && NOTED_ELSEWHERE.has(d.endedBy)) return undefined;
  // a job that ran long has one note, job.long's (it ran as long when this one did)
  if (typeof d.durationS === 'number' && d.durationS * 1000 >= jobAlertTimes.longMs && !(typeof d.endedBy === 'string' && LONG_NOT_NOTED.has(d.endedBy))) return undefined;
  const partial = e.kind.endsWith('.partial');
  const word = partial ? 'partly done' : d.endedBy === 'watchdog' ? 'stalled' : 'failed';
  const what = queue ? `#${String(d.id)} ${String(d.command)}` : String(d.job);
  const raw = queue ? (d.why ?? d.end) : partial ? d.why : d.reason;
  const why = typeof raw === 'string' && raw !== '' ? raw : word;
  const item = clip(`${what} ${word}`, 60);
  return { ...base, key: JOB_NOTE_KEY, title: clip(`job ${what} ${word}`, NOTE_TITLE_MAX), body: `${why}. The panel's Activity shows what led to it.`, line: clip(why, NOTE_LINE_MAX), group: 'more jobs ended short', item };
}

/** The notification an event makes, or undefined (only alerts and questions notify). */
export function noteFor(e: BotEvent): NoteDraft | undefined {
  const d = e.data as Record<string, unknown>;
  const text = formatEvent(e);
  const base = { kind: e.kind, event: e.id, ts: e.ts, ask: null, urgent: false };
  switch (e.kind) {
    case 'job.failed':
    case 'job.partial':
    case 'queue.failed':
    case 'queue.partial':
      return jobNote(e, d, base);
    case 'brake.tripped':
      // never waits behind the window: the bot stopped working until the owner looks
      return { ...base, key: e.kind, urgent: true, title: 'the bot stopped working (the brake)', body: `${String(d.why)}. The queue holds and its jobs stopped; it still eats, flees and shelters. !brake release lets it work again.`, line: clip(`${String(d.why)}: !brake release lets it work again`, NOTE_LINE_MAX) };
    case 'life.died':
      // Track RF6: with keepInventory on (known at the death) nothing lies at the spot
      return { ...base, key: e.kind, title: 'the bot died', body: `${text}. ${d.kept === true ? 'It respawns by itself with its things (the world keeps inventories): nothing lies at the spot.' : 'It respawns by itself; what it carried lies at the spot for 5 minutes.'} The panel's Activity shows what led to it.`, line: deathLine(d) };
    case 'life.playerdied': // decision 0165: an owner's or member's death
      return { ...base, key: e.kind, title: clip(`${String(d.player)} died`, NOTE_TITLE_MAX), body: clip(`${text}. The bot told them in the game; the waypoint ${String(d.waypoint)} marks the spot.`, NOTE_BODY_MAX), line: clip(text, NOTE_LINE_MAX) };
    case 'life.danger': {
      // tasks/danger.ts: urgent (never behind the window: the bot may die before it frees); once a 30 min at most
      const what = d.why === 'both' ? 'the bot is starving and its health is low' : d.why === 'starving' ? 'the bot is starving' : "the bot's health stays low";
      const title = d.again === true && typeof d.sinceS === 'number' ? `${what} (for ${Math.max(1, Math.round(d.sinceS / 60))} min)` : what;
      return { ...base, key: e.kind, urgent: true, title: clip(title, NOTE_TITLE_MAX), body: clip(`${String(d.text)}. The panel's Activity shows what led to it.`, NOTE_BODY_MAX), line: clip(String(d.text), NOTE_LINE_MAX) };
    }
    case 'life.recovered': // the end of a life.danger: a note though notable, so whoever heard of the danger hears it ended
      return { ...base, key: e.kind, title: 'the bot is out of danger', body: clip(String(d.text), NOTE_BODY_MAX), line: clip(String(d.text), NOTE_LINE_MAX) };
    case 'job.long': // tasks/job-alerts.ts: a long job ended short; one note per job (its processes' and the queue's notes give way)
      if (typeof d.endedBy === 'string' && LONG_NOT_NOTED.has(d.endedBy)) return undefined;
      return { ...base, key: e.kind, title: clip(`job ${String(d.job)} ${d.state === 'partial' ? 'partly done' : 'failed'} after ${durationText(Number(d.durationS))}`, NOTE_TITLE_MAX), body: clip(`${String(d.text)}. The panel's Activity shows what led to it.`, NOTE_BODY_MAX), line: clip(String(d.text), NOTE_LINE_MAX) };
    case 'job.nowork': {
      const title = `job ${String(d.job)} ${d.held === true ? 'held' : 'made no progress'} for ${Math.max(1, Math.round(Number(d.minutes)))} min`;
      return { ...base, key: e.kind, title: clip(title, NOTE_TITLE_MAX), body: clip(`${String(d.text)}. Nothing was stopped.`, NOTE_BODY_MAX), line: clip(String(d.text), NOTE_LINE_MAX) };
    }
    case 'job.working': // the end of a job.nowork: a note though notable, so whoever heard of it hears it ended
      return { ...base, key: e.kind, title: clip(`job ${String(d.job)} is getting on again`, NOTE_TITLE_MAX), body: clip(String(d.text), NOTE_BODY_MAX), line: clip(String(d.text), NOTE_LINE_MAX) };
    case 'connection.kicked':
      return { ...base, key: e.kind, title: 'the bot was kicked', body: `${text}. ${d.willReconnect === true ? 'It reconnects by itself; nothing to do unless it happens again.' : 'It does not reconnect: start it again on its machine.'}`, line: clip(`${typeof d.message === 'string' ? d.message : typeof d.reason === 'string' ? d.reason : 'no reason'}: ${d.willReconnect === true ? 'it reconnects by itself' : 'start it again on its machine'}`, NOTE_LINE_MAX) };
    case 'connection.lost':
      return { ...base, key: e.kind, title: 'the bot lost the connection for good', body: `${text}. It does not reconnect by itself: start it again on its machine.`, line: 'start it again on its machine' };
    case 'ask.asked': {
      const id = typeof d.id === 'number' ? d.id : 0;
      const wait = typeof d.waitS === 'number' ? durationText(d.waitS) : 'a while';
      return { ...base, key: `${e.kind}:${String(d.key)}`, ask: id, urgent: true, title: `the bot asks (#${id})`, body: `${String(d.text)} Answer in the panel, or !answer ${id} <choice> in the game; unanswered in ${wait}: ${String(d.default)}.` };
    }
    default:
      return e.sev === 'alert' ? { ...base, key: e.kind, title: clip(text, NOTE_TITLE_MAX), body: "The panel's Activity has the rest." } : undefined;
  }
}

interface Pending {
  first: number;
  last: NoteDraft;
  n: number;
  /** Decision 0152: the folded drafts' items (a group's summary). */
  items: string[];
}

export class NoteLimiter {
  private readonly lastAt = new Map<string, number>();
  private sent: number[] = [];
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;
  readonly stats = { offered: 0, sent: 0, folded: 0 };

  /** A new draft: the note to send now, or undefined (folded until its cooldown or the window allows). */
  offer(d: NoteDraft, now: number): Note | undefined {
    this.stats.offered++;
    const p = this.pending.get(d.key);
    if (p && !d.urgent) {
      p.n++;
      p.last = d;
      if (d.item) p.items.push(d.item);
      this.stats.folded++;
      return undefined;
    }
    if (this.allowed(d, now)) return this.send(d, 1, now, d.ts);
    this.pending.set(d.key, { first: d.ts, last: d, n: 1, items: d.item ? [d.item] : [] });
    this.stats.folded++;
    return undefined;
  }

  /** Folded notes whose time came (call every second or so). */
  due(now: number): Note[] {
    const out: Note[] = [];
    for (const [key, p] of [...this.pending.entries()].sort((a, b) => a[1].first - b[1].first)) {
      if (!this.allowed(p.last, now)) continue;
      this.pending.delete(key);
      out.push(this.send(p.last, p.n, now, p.first, p.items));
    }
    return out;
  }

  get waiting(): number {
    return this.pending.size;
  }

  private allowed(d: NoteDraft, now: number): boolean {
    const last = this.lastAt.get(d.key);
    const cool = d.urgent ? ASK_NOTE_COOLDOWN_MS : NOTE_COOLDOWN_MS;
    if (last !== undefined && now - last < cool) return false;
    if (d.urgent) return true;
    this.sent = this.sent.filter((t) => now - t < NOTE_WINDOW_MS);
    return this.sent.length < NOTE_WINDOW_MAX;
  }

  private send(d: NoteDraft, n: number, now: number, first: number, items: readonly string[] = []): Note {
    this.lastAt.set(d.key, now);
    if (!d.urgent) this.sent.push(now);
    this.stats.sent++;
    if (n > 1 && d.group && items.length > 0) {
      // decision 0152: several different things (jobs) in one summary
      const list = items.join('; ');
      return { id: this.nextId++, ts: now, kind: d.kind, event: d.event, title: clip(`${n} ${d.group} in ${durationText((d.ts - first) / 1000)}`, NOTE_TITLE_MAX), body: clip(`${list}. The panel's Activity has each one's why.`, NOTE_BODY_MAX), n, ask: d.ask, line: clip(list, NOTE_LINE_MAX) };
    }
    const title = n > 1 ? `${d.title} (${plural(n, 'time')} in ${durationText((d.ts - first) / 1000)})` : d.title;
    return { id: this.nextId++, ts: now, kind: d.kind, event: d.event, title: clip(title, NOTE_TITLE_MAX), body: clip(n > 1 ? `The last: ${d.body}` : d.body, NOTE_BODY_MAX), n, ask: d.ask, ...(d.line ? { line: d.line } : {}) };
  }
}
