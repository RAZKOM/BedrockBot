// Message levels and channels (docs/chat-style.md "Levels and channels", decision 0151). Every line the bot says carries a
// level and a topic; each channel shows the lines at or under its own level:
//
//   quiet     questions to the owner, alerts (death, low health, stuck), the one end line of a job
//   normal    quiet, plus a command's start line and its major steps ("going home for supplies")
//   verbose   the reasoning: what was skipped and why, each step of a job
//   debug     anything else
//
//   channel   who reads it                                            default
//   chat      the public game chat: lines for everyone (chores, alerts, the echo of a panel or Discord command)   quiet
//   whisper   the player who typed the command (a /tell, or the chat when that cannot be used)                  normal
//   discord   the Discord reply and follow of a Discord command                                                 normal
//   panel     the panel's bot-chat list                                                                         verbose
//   console   a command typed in the server console (its replies go to the game chat)                           debug
//   log       the bot's log                                                                                     debug
//
// The topic is the command or area (`get`, `fly`, `home`): by default the command the line belongs to (core/scope.ts),
// else `other`. `!verbose <channel> <level> <topic>` gives one topic its own level on one channel.
//
// How a line gets its level, first match:
//   1. the tag passed with it: `reply(line, 'quiet')`, `chat.say(line, { level: 'quiet', topic: 'home' })`;
//   2. the tag of the code around it: `at('quiet', () => this.say(line))` (synchronous only; for code that holds a plain
//      `(m: string) => void` callback);
//   3. a line said while the command's own handler runs (before it returns): `normal` (its start line or its answer);
//   4. `sayKept` (a line that must reach the owner): `quiet`;
//   5. anything else: `verbose`.
//
// A line also has a priority (LineTag.priority, chat.ts priorityOf): which line goes first when the chat's rate limit
// is full (alert, reply, progress; docs/chat-style.md "Which line goes first").
import type { CommandScope } from './scope.ts';

export type Level = 'quiet' | 'normal' | 'verbose' | 'debug';
export const LEVELS: readonly Level[] = ['quiet', 'normal', 'verbose', 'debug'];

export type Channel = 'chat' | 'whisper' | 'discord' | 'panel' | 'console' | 'log';
export const CHANNELS: readonly Channel[] = ['chat', 'whisper', 'discord', 'panel', 'console', 'log'];

/** The setting that holds each channel's level. */
export const CHANNEL_SETTING = {
  chat: 'verboseChat',
  whisper: 'verboseWhisper',
  discord: 'verboseDiscord',
  panel: 'verbosePanel',
  console: 'verboseConsole',
  log: 'verboseLog',
} as const satisfies Record<Channel, string>;

export const DEFAULT_LEVELS: Readonly<Record<Channel, Level>> = { chat: 'quiet', whisper: 'normal', discord: 'normal', panel: 'verbose', console: 'debug', log: 'debug' };

/** Where a reply to a player's command goes: a whisper to them, or the public chat. */
export type ReplyTo = 'whisper' | 'chat';

export interface LineTag {
  level: Level;
  /** The command or area; default the line's command (scope), else `other`. */
  topic?: string;
  /**
   * Where the game copy goes, whatever `replyTo` says: `asker` only to the player who typed the command, as a whisper,
   * never the public chat (no game copy for a console, panel, Discord or queue command; the sign-in replies); `own` the
   * same game copy, and the line goes back to whoever asked on every door: the panel's bot chat for a panel command, the
   * Discord reply for a Discord one, no list other people read for a command typed elsewhere (people's names and
   * Discord ids: the `!discord` lists); `chat` the public chat for everyone (`!say`). Default: the line's channel
   * (chat.ts destination).
   */
  to?: 'asker' | 'own' | 'chat';
  /**
   * Which line goes first past the chat's rate limit (docs/chat-style.md "Which line goes first"). Default (chat.ts
   * priorityOf): `reply` for a line for the asker alone, a `quiet` line, and the lines a typed command answers with (what
   * it says while its handler runs, and its first line); else `progress`. Set `alert` where the line is made for the
   * brake, a death, a stop by the watchdog, a bot that needs help.
   */
  priority?: Priority;
  /**
   * Track RF53: the line is a job's end line (an owner command's last line: `crafted ...`, `chests: ...`, `arrived at ...`).
   * Past CHAT_END_BYTES (core/style.ts) the game chat gets its short form (chatShort: `end` when it is a string, the job's
   * own short words) and the panel and the log the whole line, said first at the verbose level (chat.ts Chat.say,
   * endLines). Status answers, questions and refusals are not end lines: they keep every word.
   */
  end?: true | string;
}

/** Track RF53: a job's end line at the quiet level (LineTag.end). */
export const END_LINE: LineTag = Object.freeze({ level: 'quiet', end: true });
/** Track RF53: a job's end line that needs the owner (a failure): the alert priority. */
export const END_ALERT: LineTag = Object.freeze({ level: 'quiet', priority: 'alert', end: true });

/**
 * The order lines leave past the rate limit: every waiting `alert` before every waiting `reply`, every reply before every
 * waiting `progress` line; within one priority, the order they were said. Only progress lines are merged or dropped
 * under pressure, and progress may use only part of the window, so a reply or an alert finds a slot.
 */
export type Priority = 'alert' | 'reply' | 'progress';
export const PRIORITIES: readonly Priority[] = ['alert', 'reply', 'progress'];

/** What callers pass: a level alone, or a level and a topic. */
export type TagLike = Level | LineTag;

export function toTag(t: TagLike | undefined): LineTag | undefined {
  if (t === undefined) return undefined;
  return typeof t === 'string' ? { level: t } : t;
}

/** Track RF53: `t` (default `quiet`) as a job's end line (LineTag.end), its level and priority kept. */
export function asEnd(t?: TagLike): LineTag {
  return { ...(toTag(t) ?? { level: 'quiet' }), end: true };
}

export function isLevel(v: unknown): v is Level {
  return typeof v === 'string' && (LEVELS as readonly string[]).includes(v);
}

export function isChannel(v: unknown): v is Channel {
  return typeof v === 'string' && (CHANNELS as readonly string[]).includes(v);
}

/** True when a channel at `channel` shows a line at `line` (quiet < normal < verbose < debug). */
export function shows(channel: Level, line: Level): boolean {
  return LEVELS.indexOf(line) <= LEVELS.indexOf(channel);
}

/** The topic of a command scope: `!get wood 16` -> `get`; no scope (a chore, an alert) -> `other`. */
export function topicOf(scope: Pick<CommandScope, 'command'> | undefined): string {
  const m = scope ? /^\W*([a-z][\w-]*)/i.exec(scope.command) : null;
  return m ? m[1]!.toLowerCase() : 'other';
}

// ---- the tag of the code around a line (synchronous) --------------------------------------------------------------

let current: LineTag | undefined;

/**
 * Run `fn` with every line it says (synchronously) tagged `tag`, for code that holds a plain `(m: string) => void`
 * callback: `at('quiet', () => this.say(endLine))`. A tag passed with the line itself still wins.
 */
export function at<T>(tag: TagLike, fn: () => T): T {
  const prev = current;
  current = toTag(tag);
  try {
    return fn();
  } finally {
    current = prev;
  }
}

/** The tag `at` set for the running code, if any. */
export function currentTag(): LineTag | undefined {
  return current;
}

// ---- topic overrides: `verboseTopics` -------------------------------------------------------------------------------

const TOPIC_RE = /^[a-z][\w-]{0,31}$/;

/**
 * `whisper:fly=verbose, chat:home=normal` / `none` -> the same, normalised (sorted, one space between entries). Throws
 * an Error that says what is wrong (the setting wraps it in a SettingError).
 */
export function parseTopicsText(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (s === '' || s === 'none') return 'none';
  const out = new Map<string, Level>();
  for (const part of s.split(/[\s,]+/).filter(Boolean)) {
    const m = /^([a-z]+):([^=]+)=([a-z]+)$/.exec(part);
    if (!m || !isChannel(m[1]) || !TOPIC_RE.test(m[2]!) || !isLevel(m[3])) {
      throw new Error(`verboseTopics entries are channel:topic=level (channels ${CHANNELS.join(', ')}; levels ${LEVELS.join(', ')}), got "${part}"`);
    }
    out.set(`${m[1]}:${m[2]}`, m[3]);
  }
  return out.size === 0 ? 'none' : [...out].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(' ');
}

/** The overrides as a map `channel:topic` -> level. */
export function topicLevels(text: string): Map<string, Level> {
  const out = new Map<string, Level>();
  if (!text || text === 'none') return out;
  for (const part of text.split(/[\s,]+/)) {
    const m = /^([a-z]+:[^=]+)=([a-z]+)$/.exec(part);
    if (m && isLevel(m[2])) out.set(m[1]!, m[2]);
  }
  return out;
}

/** The overrides with one entry set (`level` undefined: removed). */
export function withTopic(text: string, channel: Channel, topic: string, level: Level | undefined): string {
  const m = topicLevels(text);
  if (level === undefined) m.delete(`${channel}:${topic}`);
  else m.set(`${channel}:${topic}`, level);
  return m.size === 0 ? 'none' : [...m].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(' ');
}

// ---- what Chat reads -------------------------------------------------------------------------------------------------

/** The levels in force, read live on every line. */
export interface LevelSource {
  level(channel: Channel): Level;
  /** A topic's own level on a channel, if one is set. */
  topic(channel: Channel, topic: string): Level | undefined;
  replyTo(): ReplyTo;
}

/** The level a channel shows for `topic`. */
export function levelFor(src: LevelSource, channel: Channel, topic: string): Level {
  try {
    return src.topic(channel, topic) ?? src.level(channel);
  } catch {
    return DEFAULT_LEVELS[channel];
  }
}

/** The settings the levels live in (only `get` / `set` are needed: no import of config/settings.ts here). */
export interface LevelSettings {
  get(key: string): unknown;
  set(key: string, raw: unknown): unknown;
}

/** The `verboseTopics` text (`none` when it is not a string). */
const topicsText = (s: Pick<LevelSettings, 'get'>): string => {
  const v = s.get('verboseTopics');
  return typeof v === 'string' ? v : 'none';
};

/** The LevelSource over the runtime settings (modes.ts wires it). */
export function settingsLevels(s: Pick<LevelSettings, 'get'>): LevelSource {
  let cachedText: string | undefined;
  let cached = new Map<string, Level>();
  return {
    level: (c) => {
      const v = s.get(CHANNEL_SETTING[c]);
      return isLevel(v) ? v : DEFAULT_LEVELS[c];
    },
    topic: (c, t) => {
      const text = topicsText(s);
      if (text !== cachedText) {
        cachedText = text;
        cached = topicLevels(text);
      }
      return cached.get(`${c}:${t}`);
    },
    replyTo: () => (s.get('replyTo') === 'chat' ? 'chat' : 'whisper'),
  };
}

// ---- `!verbose` --------------------------------------------------------------------------------------------------------

/** `!verbose`: every channel's level, the topic overrides and where replies go (one line). */
export function verboseStatus(s: Pick<LevelSettings, 'get'>, prefix = '!'): string {
  const src = settingsLevels(s);
  const ch = CHANNELS.map((c) => `${c} ${src.level(c)}`).join(', ');
  const topics = topicsText(s);
  const t = topics === 'none' ? 'no topic of its own' : `topics ${topics.replace(/ /g, ', ')}`;
  return `levels: ${ch}; ${t}; replies to a player: ${src.replyTo() === 'whisper' ? 'whispered' : 'in the chat'} (replyTo ${src.replyTo()}); ${prefix}verbose <channel> <level> [topic] changes one`;
}

/** `!verbose [<channel> <level> [topic]]`. Returns the reply lines. */
export function verboseCommand(s: LevelSettings, args: readonly string[], prefix = '!'): string[] {
  const usage = `usage: ${prefix}verbose [<channel> <level> [topic]] (channels ${CHANNELS.join(', ')}; levels ${LEVELS.join(', ')})`;
  if (args.length === 0 || args[0]?.toLowerCase() === 'status') return [verboseStatus(s, prefix)];
  const [c, l, t, ...rest] = args.map((a) => a.toLowerCase());
  if (!isChannel(c) || rest.length > 0) return [usage];
  if (l === undefined) {
    const src = settingsLevels(s);
    return [`${c}: ${src.level(c)} (${prefix}verbose ${c} <level> sets it)`];
  }
  if (!isLevel(l)) return [usage];
  try {
    if (t === undefined) {
      s.set(CHANNEL_SETTING[c], l);
      return [`${c} shows ${l} lines now (${levelWords(l)})`];
    }
    const topic = t.replace(/^!+/, '');
    if (!TOPIC_RE.test(topic)) return [`verbose: a topic is a command or area name such as fly or home, got "${t}"`];
    const own = settingsLevels(s).level(c);
    const text = topicsText(s);
    s.set('verboseTopics', withTopic(text, c, topic, l === own ? undefined : l));
    return [l === own ? `${c}: ${topic} lines follow the channel again (${own})` : `${c} shows ${l} lines of ${topic} now, ${own} for the rest`];
  } catch (e) {
    return [`verbose: ${e instanceof Error ? e.message : String(e)}`];
  }
}

/** What a level adds, in a few words. */
export function levelWords(l: Level): string {
  switch (l) {
    case 'quiet':
      return 'questions, alerts and the end of each job';
    case 'normal':
      return 'quiet, plus start lines and big steps';
    case 'verbose':
      return 'normal, plus the reasons for each step';
    default:
      return 'everything';
  }
}
