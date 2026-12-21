// Chat layer: parses every `text` packet, runs `!commands` by the sender's role (chat/roles.ts), and
// sends replies as player chat.
import type { Connection } from '../connection/connection.ts';
import type { TextPacket } from '../connection/types.ts';
import { createLogger, type Logger } from '../log.ts';
import { parseText, type ChatLine } from '../core/text.ts';
import { commandInfo, helpReplies, type CommandInfo, type HelpSettings } from './help.ts';
import { richHelpReplies } from './help-rich.ts'; // chat style (docs/chat-style.md)
import { colorize, cutWords, Doc, endLines, fitWire, isStyled, MAX_WIRE, paint, PLAIN_MODE, strip, wireSize, type StyleMode, type Tone } from '../core/style.ts';
import { commandRequestPacket, isRouteStyle, routeCommand, SLASH_MAX, SlashRoute, tellCommand, type CommandOutputLike, type RouteStatus, type RouteStyle, type RouteVia } from './route.ts'; // the optional /me, /say, /tellraw routes
import { currentTag, levelFor, shows, toTag, topicOf, type Channel, type Level, type LevelSource, type LineTag, type Priority, type TagLike } from '../core/levels.ts'; // message levels and channels (decision 0151)
import { fromDiscord, fromPanel } from '../events/actor.ts';
import { currentScope, inScope, newScope, outsideScope, type CommandScope } from '../core/scope.ts'; // which command a line is
import { aRole, refusalText, requiredRole, roleOf, seesSetting } from './roles.ts'; // who may do what (decision 0155)
import { roleAllows, type Role } from '../core/role.ts';
import { offlineOk } from '../health/panel/client/menu.ts'; // Track RF8 (W1): what still answers while the bot is not in the game
import { codeWords } from './code-words.ts'; // Track RF55: reason codes in words

/** Longest multi-line block (visible text plus codes) say() lets through when `chatLines` is on; the wire limit is style.ts MAX_WIRE. */
const MAX_BLOCK = 440;

/** The "route was refused" line waits this long, so replies refused together are resent before it. */
const WARN_DELAY_MS = 400;

/** A kick the server gives for a slash command it would not take (seen on the Realm during the End credits). */
export const COMMAND_KICK = /invalid_command_request/i;

/** After such a kick, replies go out as plain chat this long (a restart or `!colors` tries the route again sooner). */
export const KICK_OFF_MS = 10 * 60_000;

/** lines sayKept holds at most (the oldest goes first), and how long each waits for a free slot. */
export const KEPT_MAX = 4;
export const KEPT_MS = 120_000;

/**
 * replies past the rate limit wait (oldest first) instead of being dropped: at most this many, each for at
 * most this long. The limit itself (maxReplies per replyWindowMs) is unchanged, so a reply loop still sends no more than
 * it did; the queue only turns "lost" into "a little later". Two windows' worth at the default 8 per 10 s.
 */
export const REPLY_QUEUE_MAX = 16;
export const REPLY_QUEUE_MS = 60_000;

/** between waiting lines of one command merged into one message. */
export const MERGE_SEP = ' | ';

/**
 * docs/chat-style.md "Which line goes first": progress lines (a job's steps, a chore's notes) use at most
 * maxReplies - PROGRESS_RESERVE slots of the window (half of it), so a reply or an alert said while a job is busy finds
 * a slot at once, also for a player typing a command every 3 s (with 2 kept free, the third answer in 10 s waited 2 s on
 * bds-reg). A progress line that waited PROGRESS_WAIT_MS is dropped from the chat (the log says how many; the panel's
 * list got it when it was said), and at most PROGRESS_QUEUE_MAX progress messages wait (the oldest goes first).
 */
export const PROGRESS_RESERVE = 4;
export const PROGRESS_WAIT_MS = 10_000;
export const PROGRESS_QUEUE_MAX = 6;
/**
 * When a reply or an alert of a job waits or goes out while that job's progress lines wait, the newest of them goes
 * just before it at its priority (so the job's own lines stay in order) and the older ones are dropped.
 */
export const PROGRESS_CARRIED = 1;

/** The rank of a priority: lower goes first. */
const RANK: Readonly<Record<Priority, number>> = { alert: 0, reply: 1, progress: 2 };

/** A guest whose command is refused is told so at most this often (a stranger's chat never turns into a stream of refusals). */
export const GUEST_TELL_MS = 10 * 60_000;

/** Who sent a chat line. The console is `say` / `tell` typed into the BDS console (or docker exec). */
export type Sender = { kind: 'console' } | { kind: 'player'; name: string; xuid: string };

export interface OwnerConfig {
  /** Player names (case-insensitive). */
  names: readonly string[];
  /** XUIDs (exact). Offline-mode players have none, so local BDS tests use names. */
  xuids: readonly string[];
  /** Accept commands typed into the server console (`say !status`). Default true. */
  allowConsole: boolean;
}

export const DEFAULT_OWNERS: OwnerConfig = { names: [], xuids: [], allowConsole: true };

/**
 * Build an owner config from CLI/env entries: `Steve` (a name) or `xuid:2535412345678901`.
 * Entries may also be comma-separated lists.
 */
export function parseOwners(entries: readonly string[], allowConsole = true): OwnerConfig {
  const names: string[] = [];
  const xuids: string[] = [];
  for (const entry of entries.flatMap((e) => e.split(','))) {
    const t = entry.trim();
    if (!t) continue;
    if (t.toLowerCase().startsWith('xuid:')) {
      const x = t.slice(5).trim();
      if (x) xuids.push(x);
    } else {
      names.push(t);
    }
  }
  return { names, xuids, allowConsole };
}

/**
 * Who sent `line`, or undefined when it is not something a person typed: system and json messages,
 * truth-pack lines, join/leave translations, and the bot's own chat echoed back.
 *
 * The console shows up as source "Server" with an empty XUID on `announcement` (`say`) and
 * `whisper` (`tell`) lines. A player chatting under the name "Server" sends `chat`, not
 * `announcement`; only an operator could fake a console `say`, and online players always have an XUID.
 */
export function senderOf(line: ChatLine, ownName: string): Sender | undefined {
  if (line.truth || !line.source) return undefined;
  if (line.source.toLowerCase() === ownName.toLowerCase()) return undefined;
  if (line.type !== 'chat' && line.type !== 'whisper' && line.type !== 'announcement') return undefined;
  if (line.source === 'Server' && line.xuid === '' && line.type !== 'chat') return { kind: 'console' };
  return { kind: 'player', name: line.source, xuid: line.xuid };
}

/** Who typed a game line, for its scope (whispered replies): a player by name, the console, or nobody (not a person's line). */
export function askerOf(line: ChatLine, ownName: string): { kind: 'player'; name: string } | { kind: 'console' } | undefined {
  const s = senderOf(line, ownName);
  if (!s) return undefined;
  return s.kind === 'console' ? { kind: 'console' } : { kind: 'player', name: s.name };
}

export function isOwner(sender: Sender, owners: OwnerConfig): boolean {
  if (sender.kind === 'console') return owners.allowConsole;
  if (sender.xuid && owners.xuids.includes(sender.xuid)) return true;
  const name = sender.name.toLowerCase();
  return owners.names.some((n) => n.toLowerCase() === name);
}

export function senderLabel(sender: Sender): string {
  return sender.kind === 'console' ? 'console' : sender.name;
}

export interface ParsedCommand {
  name: string;
  args: string[];
}

/** `!status`, `!pos`, `! quit` -> { name, args }; anything else -> undefined. */
export function parseCommand(body: string, prefix = '!'): ParsedCommand | undefined {
  const text = body.trim();
  if (!text.startsWith(prefix)) return undefined;
  const words = text.slice(prefix.length).trim().split(/\s+/).filter(Boolean);
  const [first, ...args] = words;
  if (!first || !/^[a-z][\w-]*$/i.test(first)) return undefined;
  return { name: first.toLowerCase(), args };
}

export interface CommandContext {
  line: ChatLine;
  sender: Sender;
  args: string[];
  /** Say a line of this command (later too). `tag`: its level (and topic); untagged it is `normal` while run() runs, else `verbose` (core/levels.ts). */
  reply: (message: string, tag?: TagLike) => void;
  /** The role the command runs as (the dispatch's one check, decision 0155). */
  role?: Role;
}

/** docs/ux.md: `front` commands are the short `!help`; everything else is `more` (`!help all`). */
export type CommandTier = 'front' | 'more';
/** the help groups, in the order `!help` prints them. */
export type CommandGroup = 'go' | 'work' | 'fight' | 'home' | 'control' | 'info';

export interface CommandDef {
  name: string;
  /** `<syntax> (one-line description)`: `!help <command>` splits it at the last parenthesis. */
  help: string;
  /** Default `more` (a name in help.ts FRONT_DOOR registered without a tier counts as front). */
  tier?: CommandTier;
  group?: CommandGroup;
  /** A command line that works as typed, e.g. `!get wood 16`. */
  example?: string;
  /** "also happens on its own when ...": only what the bot really does by itself today. */
  auto?: string;
  run(ctx: CommandContext): void;
}

export type CommandEvent =
  /** `typed` = the owner typed it (a game chat line or the panel's /api/cmd), not a job's own dispatch of a step. */
  | { kind: 'run'; name: string; sender: Sender; args?: readonly string[]; typed?: boolean }
  | { kind: 'denied'; name: string; sender: Sender }
  | { kind: 'unknown'; name: string; sender: Sender };

export interface ChatOptions {
  owners?: OwnerConfig;
  prefix?: string;
  log?: Logger;
  /** Longer replies are cut (BDS accepts up to 512 characters of chat). Default 256. */
  maxReplyLength?: number;
  /** At most this many replies per `replyWindowMs` (loop and spam guard). Default 8 per 10 s. */
  maxReplies?: number;
  replyWindowMs?: number;
}

/** A line the bot said, as the listeners of Chat.onSaid see it (the panel's list, Discord). */
export interface SaidLine {
  text: string;
  level: Level;
  topic: string;
  /** The channel of the game copy: `whisper` (to `to`, or the chat when it could not be whispered), `chat`, `console`. */
  channel: Channel;
  /** The player it was whispered to. */
  to?: string;
  /** It went to the game (or waits for a slot): false when the game channel's level hides it or the chat layer dropped it. */
  sent: boolean;
  /** Only for the one who asked (a sign-in reply, `to: 'asker'`; an `own` line of a command not typed on the panel): never in a list other people read (the panel's bot chat). */
  private?: boolean;
}

/**
 * A line for the asker alone (`to: 'asker' | 'own'`: the sign-in replies, the `!discord` lists) is logged without its
 * text: the panel shows the log to every signed-in member (decision 0155 "Addendum: whose replies").
 */
export const logText = (message: string, priv: boolean | undefined): string => (priv ? '(a line for the asker alone; its text is not logged)' : message);

/** After the server refused a whisper: this one line, once, says why replies come in the chat. */
export const WHISPER_REFUSED = (why: string, prefix: string): string => `replies come in the chat, not as whispers: the server refused /tell (${why}); ${prefix}set replyTo chat keeps them there`;

/** Outbound player chat packet. BDS drops the connection when `category` is not 'authored'. */
export function chatPacket(sourceName: string, message: string): TextPacket {
  return {
    needs_translation: false,
    category: 'authored',
    type: 'chat',
    source_name: sourceName,
    message,
    xuid: '',
    platform_chat_id: '',
    has_filtered_message: false,
  };
}

/**
 * Track RF8 (W1, decision 0155 addendum): the answer to a command typed while the bot is not in the game (`connecting`:
 * the first join or a restart's; `closed`: a session ended and the reconnect waits), or undefined when it runs: in the
 * game, or one of the panel's offline commands (health/panel/client/menu.ts offlineOk: `!status`, `!set`, `!stop`, ...),
 * which answer from the bot's own state. A command before the first connect (`idle`, a split second at the start) runs.
 */
export function notInGameText(state: string, name: string, prefix = '!'): string | undefined {
  if ((state !== 'connecting' && state !== 'closed') || offlineOk(name)) return undefined;
  const where = state === 'connecting' ? 'not in the game yet (joining the server)' : 'not in the game (disconnected, reconnecting)';
  return `${prefix}${name}: ${where}: ask again once I have spawned`;
}

export class Chat {
  readonly owners: OwnerConfig;
  readonly prefix: string;
  private readonly conn: Connection;
  private readonly log: Logger;
  private readonly maxReplyLength: number;
  private readonly maxReplies: number;
  private readonly replyWindowMs: number;
  private readonly commands = new Map<string, CommandDef>();
  private readonly lineListeners = new Set<(line: ChatLine) => void>();
  private readonly commandListeners = new Set<(e: CommandEvent) => void>();
  private readonly replyTimes: number[] = [];
  private off: (() => void) | undefined;
  private offOutput: (() => void) | undefined;
  private offClose: (() => void) | undefined;
  private readonly route = new SlashRoute(() => Date.now());
  /** The `chatVia` value the last message saw, to notice a switch to a slash route (a restart counts: undefined before the first message). */
  private lastVia: string | undefined;
  /** A try the owner caused (a switch, a restart, `!colors`) has not been answered by a refusal yet: the first refusal is told in chat. */
  private routeTest = false;
  private warnTimer: ReturnType<typeof setTimeout> | undefined;
  /** Whispers to the player who asked (`replyTo whisper`): sent ones are tracked, a refusal sends the text to the chat and pauses them. */
  private readonly whisperRoute = new SlashRoute(() => Date.now());
  /** The "replies come in the chat" line was said (once a run). */
  private whisperWarned = false;
  /** Scopes whose handler (def.run) is running right now: an untagged line said in one is `normal` (core/levels.ts). */
  private readonly inRun: CommandScope[] = [];
  private readonly saidListeners = new Set<(l: SaidLine) => void>();
  /** When each guest was last told a command is not theirs (GUEST_TELL_MS). */
  private readonly guestTold = new Map<string, number>();

  /** The `members` setting's names, read live (chat/roles.ts); unset: no members. Set by the afk task's role wiring. */
  memberSource: (() => readonly string[]) | undefined;

  /** The role of `sender` now: an owner, a member, else a guest (chat/roles.ts). */
  roleOf(sender: Sender): Role {
    let members: readonly string[] = [];
    try {
      members = this.memberSource?.() ?? [];
    } catch {
      // the setting cannot be read: no members
    }
    return roleOf(sender, this.owners, members);
  }

  /**
   * The levels of the channels (docs/chat-style.md "Levels and channels"), read live on every line. Set by the afk task's
   * UX wiring (modes.ts) from the `verbose*` and `replyTo` settings; undefined = every line goes to the chat, as in the
   * unit tests and the other tasks.
   */
  levelSource: LevelSource | undefined;

  constructor(conn: Connection, opts: ChatOptions = {}) {
    this.conn = conn;
    this.owners = opts.owners ?? DEFAULT_OWNERS;
    this.prefix = opts.prefix ?? '!';
    this.log = opts.log ?? createLogger('info', 'chat');
    this.maxReplyLength = opts.maxReplyLength ?? 256;
    this.maxReplies = opts.maxReplies ?? 8;
    this.replyWindowMs = opts.replyWindowMs ?? 10_000;
    // `!commands` = `!help all` (`!help` itself is registered with the built-ins, commands.ts)
    this.register({
      name: 'commands',
      help: '(every command by group, names only: the same as !help all)',
      group: 'info',
      example: '!commands',
      run: ({ reply }) => {
        for (const line of this.helpReplies(['all'])) reply(line);
      },
    });
  }

  register(def: CommandDef): void {
    this.commands.set(def.name.toLowerCase(), def);
  }

  commandNames(): string[] {
    return [...this.commands.keys()];
  }

  /** is the command registered (e.g. `!unload` before it was added). */
  has(name: string): boolean {
    return this.commands.has(name.toLowerCase());
  }

  /** `!name help (also on its own: ...)` per command, ` | ` between (the natural-language prompt's reference). */
  helpText(): string {
    return [...this.commands.values()].map((c) => `${this.prefix}${c.name} ${c.help}${c.auto ? ` (also on its own: ${c.auto})` : ''}`).join(' | ');
  }

  /** every command with its tier, group, syntax, description, example and auto line. */
  commandInfo(): CommandInfo[] {
    return [...this.commands.values()].map((c) => commandInfo(c));
  }

  /** the settings `!help settings` lists (set by the afk task's registration, help.ts registerUx). */
  helpSettings: HelpSettings | undefined;

  /**
   * a next-step hint for a reply (help.ts hintFor); undefined = none. say() appends it when
   * the result still fits in one message.
   */
  hinter: ((message: string) => string | undefined) | undefined;

  /**
   * Chat style switches, read live on every message (docs/chat-style.md). Set by the afk task's UX wiring
   * (modes.ts registerUxCommands) from the `chatColor`, `chatLines` and `chatVia` settings; undefined = all
   * off / chat, which is how every unit test and every other task runs.
   */
  styleSource: { color(): boolean; lines(): boolean; via?(): string } | undefined;

  /** True while no slash command may be sent (the End credits, world/credits.ts): replies go out as plain chat. */
  slashHold: (() => boolean) | undefined;

  /** The switches right now (both off when no source is wired or it throws). While replies go out as tellraw a Doc measures its messages as the command counts them (`tellraw`). */
  styleMode(): StyleMode {
    try {
      if (!this.styleSource) return PLAIN_MODE;
      const mode: StyleMode = { color: this.styleSource.color(), lines: this.styleSource.lines() };
      if (this.slashStyle() === 'tellraw') mode.tellraw = true;
      return mode;
    } catch {
      return PLAIN_MODE;
    }
  }

  /**
   * The slash route in use (`chatVia me | say | tellraw`), or undefined for plain chat or while the server's refusal
   * is fresh. The one place that reads the setting, so it is also where a switch to a slash route (or the first
   * message after a start with one on) is noticed: that clears an old refusal and makes the next message the
   * test; a refusal of it is told in chat.
   */
  private slashStyle(): RouteStyle | undefined {
    try {
      const via = this.styleSource?.via?.();
      if (via !== this.lastVia) {
        this.lastVia = via;
        if (isRouteStyle(via)) this.retryRoute();
      }
      if (this.slashHold?.()) return undefined; // e.g. the End credits: the server kicks for any command until they end
      return isRouteStyle(via) && this.route.usable() ? via : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Try the slash route again now (`!colors`, a switch of `chatVia`): forgets a refusal, and the next reply is the
   * test; if the server refuses it, the owner gets one chat line saying so. Harmless while `chatVia` is `chat`.
   */
  retryRoute(): void {
    this.route.reset();
    this.routeTest = true;
  }

  /**
   * The reply route for `!colors`: what `chatVia` asks for (`setting`), what is in use now (`via`: `chat` while
   * the server's refusal is fresh), and whether the server refused (`refused` + its message id; the route is
   * tried again after RETRY_MS).
   */
  routeStatus(): { setting: string; via: RouteVia; route: RouteStatus } {
    let setting = 'chat';
    try {
      setting = this.styleSource?.via?.() ?? 'chat';
    } catch {
      /* the setting cannot be read: chat */
    }
    return { setting, via: this.slashStyle() ?? 'chat', route: this.route.status() };
  }

  /**
   * `text` in a tone when `chatColor` is on, else `text` unchanged. For the one time a command KNOWS what its
   * words mean and does not want them guessed: `reply(`${chat.paint('bad', 'refused')}: no chest`)`. A reply
   * with a painted part is sent as it is (the automatic colour skips it), so paint the parts that matter.
   */
  paint(tone: Tone, text: string): string {
    return paint(tone, text, this.styleMode().color);
  }

  /**
   * The messages of a long, structured answer. With `chatLines` on: what `build` makes of a fresh Doc in the
   * live modes. Off: `plain`, exactly as given. Write both once; do not test the modes yourself.
   *
   *   for (const m of chat.layout(oldLines, (d) => d.title('stock').pairs(rows))) reply(m);
   */
  layout(plain: readonly string[] | (() => string[]), build: (d: Doc) => void): string[] {
    const mode = this.styleMode();
    if (!mode.lines) return typeof plain === 'function' ? plain() : [...plain];
    const d = new Doc(mode);
    build(d);
    return d.messages();
  }

  /** the `!help [all | settings | <command>]` reply lines. */
  helpReplies(args: readonly string[] = [], role?: Role): string[] {
    const mode = this.styleMode();
    const infos = this.commandInfo();
    // an owner's settings for an owner alone; no role: the bot's own callers (the dispatch always names one)
    const settings = role === undefined || !this.helpSettings ? this.helpSettings : { ...this.helpSettings, shows: (k: string) => seesSetting(role, k) };
    if (mode.lines) return richHelpReplies(infos, args, { prefix: this.prefix, maxLength: this.maxReplyLength, settings, mode });
    return helpReplies(infos, args, { prefix: this.prefix, maxLength: this.maxReplyLength, settings });
  }

  start(): void {
    if (this.off) return;
    this.off = this.conn.on('text', (p) => {
      this.handle(parseText(p), true); // a line from the server is typed
    });
    // a /say or /tellraw the server refused (the bot is not an operator) comes back here as command_output; the text goes out as chat instead
    this.offOutput = this.conn.on('command_output', (p) => {
      this.onCommandOutput(p);
    });
    // a kick FOR a command (the End credits, 2026-11-04): replies go out as chat for a while, so the reconnect does not loop
    this.offClose = typeof this.conn.onClose === 'function' ? this.conn.onClose((info) => {
      this.onClose(info);
    }) : undefined;
  }

  stop(): void {
    this.off?.();
    this.off = undefined;
    this.offOutput?.();
    this.offOutput = undefined;
    this.offClose?.();
    this.offClose = undefined;
    clearTimeout(this.warnTimer);
    this.warnTimer = undefined;
    clearTimeout(this.keptTimer);
    this.keptTimer = undefined;
  }

  /** The server dropped the connection over a command request: the slash route stays off for KICK_OFF_MS, across the reconnect. */
  private onClose(info: { kind?: string; reason?: string; kick?: { reason: string } }): void {
    const reason = info.kick?.reason ?? info.reason ?? '';
    if (info.kind !== 'kick' || !COMMAND_KICK.test(reason)) return;
    this.route.refuse(reason, KICK_OFF_MS);
    this.log.warn(`kicked for a command request (${reason}): replies go out as plain chat for ${KICK_OFF_MS / 60_000} min`);
  }

  /** `command_output` for one of our slash commands: when it failed, resend the text as chat and pause the route (route.ts). */
  private onCommandOutput(packet: Record<string, unknown>): void {
    const p = packet as CommandOutputLike;
    const first = p.output?.[0]?.message_id;
    const id = typeof first === 'string' ? first : undefined;
    const uuid = typeof p.origin?.uuid === 'string' ? p.origin.uuid : undefined;
    const successCount = typeof p.success_count === 'number' ? p.success_count : 0;
    const told = this.whisperRoute.onOutput(uuid, successCount, id);
    if (told !== undefined) {
      if (told === '') this.log.warn(`/tell refused (${id ?? 'no message id'}): a line for the asker alone was not sent`);
      else this.onWhisperRefused(told, id ?? 'no message id');
      return;
    }
    const text = this.route.onOutput(uuid, successCount, id);
    if (text === undefined) return;
    const why = id ?? 'no message id';
    if (this.conn.state !== 'spawned') return;
    this.conn.queue('text', chatPacket(this.conn.username, text));
    const via = this.lastVia ?? 'tellraw';
    if (this.routeTest) {
      // the owner asked for the route (or just switched to it): tell them it did not work, once, where they are looking
      this.routeTest = false;
      this.log.warn(`/${via} refused (${why}); replies stay in chat. ${this.prefix}colors tries again`);
      // `/me` needs no operator rights, so a refusal of it is not about that
      const opHint = via === 'me' ? '' : ' The bot is probably not an operator; make it one, then';
      // a moment later, so the rest of a burst that was refused together (a help block) is resent before the warning
      this.warnTimer = setTimeout(() => {
        this.warnTimer = undefined;
        if (this.conn.state !== 'spawned') return;
        this.conn.queue('text', chatPacket(this.conn.username, this.finish(`chatVia ${via}: refused by the server (${why}), so replies stay in chat.${opHint} ${this.prefix}colors tries again`)));
      }, WARN_DELAY_MS);
    } else {
      this.log.info(`/${via} refused again (${why}); chat for ${Math.round(this.route.status().retryInMs ?? 0) / 1000} s more`);
    }
  }

  /**
   * A whisper the server refused: its text goes to the chat at once, whispers pause for RETRY_MS (route.ts), and the
   * first refusal of the run says why, once, in the chat.
   */
  private onWhisperRefused(text: string, why: string): void {
    if (this.conn.state !== 'spawned') return;
    this.conn.queue('text', chatPacket(this.conn.username, text));
    this.log.warn(`/tell refused (${why}): replies go to the chat for ${Math.round((this.whisperRoute.status().retryInMs ?? 0) / 1000)} s`);
    if (this.whisperWarned) return;
    this.whisperWarned = true;
    this.warnTimer = setTimeout(() => {
      this.warnTimer = undefined;
      if (this.conn.state !== 'spawned') return;
      this.conn.queue('text', chatPacket(this.conn.username, this.finish(WHISPER_REFUSED(why, this.prefix))));
    }, WARN_DELAY_MS);
  }

  /** Whispers to the player who asked: on (or not tried yet), or paused after a refusal (for the tests and `!verbose`). */
  whisperStatus(): RouteStatus {
    return this.whisperRoute.status();
  }

  /**
   * A secret for one player (a Discord link code, decision 0158): a `/tell` to that player alone. Never the chat (not
   * even when the server refuses the whisper), never a SaidLine (no panel list, no Discord), never logged with its text.
   * Returns why it was not sent, or undefined.
   */
  whisperSecret(name: string, text: string): string | undefined {
    if (this.conn.state !== 'spawned') return 'the bot is not in the game now';
    let hold: boolean;
    try {
      hold = this.slashHold?.() === true;
    } catch {
      hold = true;
    }
    if (hold) return 'the bot cannot whisper now (the server takes no command from it for a while): try again in a few minutes';
    const tell = tellCommand(name, text);
    if (tell === undefined) return 'that cannot be whispered';
    this.replyTimes.push(Date.now());
    this.conn.queue('command_request', commandRequestPacket(tell)); // not tracked: a refusal pauses no whisper and is never resent
    this.log.info(`whispered a private line to ${name} (its text is not logged)`);
    return undefined;
  }

  /** Every parsed chat line (including truth lines and our own echo). */
  onLine(fn: (line: ChatLine) => void): () => void {
    this.lineListeners.add(fn);
    return () => {
      this.lineListeners.delete(fn);
    };
  }

  /** Commands run, denied (not an owner) or unknown. */
  onCommand(fn: (e: CommandEvent) => void): () => void {
    this.commandListeners.add(fn);
    return () => {
      this.commandListeners.delete(fn);
    };
  }

  /** Drop the window's entries older than replyWindowMs; how many messages it holds now. */
  private windowCount(now: number): number {
    while (this.replyTimes.length > 0 && now - (this.replyTimes[0] ?? 0) > this.replyWindowMs) this.replyTimes.shift();
    return this.replyTimes.length;
  }

  /** How many messages of the window a line of `prio` may find taken and still go: progress leaves PROGRESS_RESERVE free. */
  private limitFor(prio: Priority): number {
    return prio === 'progress' ? Math.max(1, this.maxReplies - PROGRESS_RESERVE) : this.maxReplies;
  }

  /** A line of `prio` may go out now: the rate limit's window has room for it (the old entries are dropped). */
  private slotFor(prio: Priority, now: number): boolean {
    return this.windowCount(now) < this.limitFor(prio);
  }

  /** A line of `prio` waits (one at or above it is waiting). */
  private waitingAtOrAbove(prio: Priority): boolean {
    return this.waiting.some((k) => RANK[k.prio] <= RANK[prio]);
  }

  /**
   * Lines waiting for a slot, in the order they were said; flush() sends the first of the highest priority waiting
   * (docs/chat-style.md "Which line goes first"). `kept` lines are sayKept's: they also wait out a death or a reconnect,
   * KEPT_MAX of them for KEPT_MS, and are said again when they go. The others are say()'s, each held as its finished
   * wire text (lines of one command and one priority merged; `lines` counts them): replies and alerts REPLY_QUEUE_MAX of
   * them for REPLY_QUEUE_MS, progress PROGRESS_QUEUE_MAX for PROGRESS_WAIT_MS. Each carries the scope it was said in.
   */
  private readonly waiting: { message: string; until: number; scope: CommandScope | undefined; kept: boolean; prio: Priority; lines: number; topic: string; to?: string; priv?: boolean; tag?: TagLike }[] = [];
  private keptTimer: ReturnType<typeof setTimeout> | undefined;
  /** say() lines the full queue turned away since the last notice. */
  private droppedFast = 0;
  /** True while flush() hands a kept line to say(): it goes out at once (the slot was checked). */
  private direct = false;
  /** Progress lines dropped from the chat since the last log line, by topic (logged once per flush). */
  private readonly droppedProgress = new Map<string, number>();
  /** When the last "dropped N progress lines" log line was written. */
  private dropLoggedAt = 0;

  /**
   * docs/dev/early-game.md "The end line": a line that must reach the owner (a `!get` job's end line). Sent at once
   * when the rate limit has room; else (the limit full, or the bot not spawned: a death, a reconnect) it is kept and sent
   * as soon as it has, after the lines of its priority waiting before it. At most KEPT_MAX lines, each for KEPT_MS. Its
   * priority is its tag's, else `reply`: it is never dropped for progress. Seen on fresh worlds: a job's end line dropped
   * by say() when its step's own replies had filled the window.
   */
  sayKept(message: string, tag: TagLike = 'quiet'): boolean {
    const now = Date.now();
    const ended = this.endSplit(message, toTag(tag) ?? { level: 'quiet' as const }); // Track RF53: the chat keeps the short form
    message = ended.message;
    const base = ended.tag;
    const prio: Priority = base.priority ?? 'reply';
    const t: LineTag = { ...base, priority: prio };
    const scope = currentScope();
    if (this.conn.state === 'spawned' && !this.waitingAtOrAbove(prio) && !this.progressOf(scope) && this.slotFor(prio, now)) return this.say(message, t);
    // the same line kept once; for another player it is another line (a whisper to each owner)
    const whose = (s: CommandScope | undefined): string | undefined => (s?.asker?.kind === 'player' ? s.asker.name : undefined);
    if (!this.waiting.some((k) => k.kept && k.message === message && whose(k.scope) === whose(scope))) {
      this.carryProgress(scope, prio);
      if (this.keptCount >= KEPT_MAX) this.waiting.splice(this.waiting.findIndex((k) => k.kept), 1);
      this.waiting.push({ message, until: now + KEPT_MS, scope, kept: true, prio, lines: 1, topic: t.topic ?? topicOf(scope), tag: t });
      this.log.info(`chat: keeping for a free slot: ${message}`);
    }
    this.flush();
    return false;
  }

  /** Lines kept by sayKept that wait for a slot. */
  get keptCount(): number {
    return this.waiting.filter((k) => k.kept).length;
  }

  /** say() lines waiting for a slot (every priority). */
  get waitingCount(): number {
    return this.waiting.filter((k) => !k.kept).length;
  }

  /** say() replies and alerts waiting for a slot (REPLY_QUEUE_MAX bounds them). */
  private get replyWaiting(): number {
    return this.waiting.filter((k) => !k.kept && k.prio !== 'progress').length;
  }

  /** Progress messages waiting for a slot. */
  get progressCount(): number {
    return this.waiting.filter((k) => k.prio === 'progress').length;
  }

  /** A job's progress lines wait. */
  private progressOf(scope: CommandScope | undefined): boolean {
    return scope !== undefined && this.waiting.some((k) => k.prio === 'progress' && k.scope === scope);
  }

  /** Count a progress message dropped from the chat (flush logs the count). */
  private dropProgress(k: { lines: number; topic: string }): void {
    this.droppedProgress.set(k.topic, (this.droppedProgress.get(k.topic) ?? 0) + k.lines);
  }

  /**
   * A reply or an alert of `scope` is about to wait or go: that job's waiting progress lines must not come after it. The
   * newest PROGRESS_CARRIED go first at its priority (to the end of that priority's line, where the new line goes too);
   * the older ones are dropped from the chat.
   */
  private carryProgress(scope: CommandScope | undefined, prio: Priority): void {
    if (scope === undefined || prio === 'progress') return;
    const mine = this.waiting.filter((k) => k.prio === 'progress' && k.scope === scope);
    if (mine.length === 0) return;
    const keep = mine.slice(-PROGRESS_CARRIED);
    for (const k of mine) {
      this.waiting.splice(this.waiting.indexOf(k), 1);
      if (!keep.includes(k)) this.dropProgress(k);
    }
    for (const k of keep) this.waiting.push({ ...k, prio, until: Math.max(k.until, Date.now() + REPLY_QUEUE_MS) });
  }

  /** Index of the next line to send: the first waiting line of the highest priority waiting, or -1. */
  private nextIndex(): number {
    let best = -1;
    for (let i = 0; i < this.waiting.length; i++) if (best < 0 || RANK[this.waiting[i]!.prio] < RANK[this.waiting[best]!.prio]) best = i;
    return best;
  }

  /**
   * Send what waits while the window has room, the highest priority first and in order within one; then the overflow
   * notice; then wait for the next slot. Progress lines that waited too long are dropped here, and the log says how many.
   */
  private flush(): void {
    clearTimeout(this.keptTimer);
    this.keptTimer = undefined;
    let now = Date.now();
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      const k = this.waiting[i]!;
      if (now <= k.until || (k.prio === 'progress' && !k.kept)) continue; // progress: after the sends below
      this.waiting.splice(i, 1);
      if (!k.kept) this.droppedFast++;
      this.log.warn(`chat: a ${k.kept ? 'kept' : 'waiting'} line expired unsent: ${logText(k.message, k.priv)}`);
    }
    for (;;) {
      const i = this.nextIndex();
      if (i < 0) break;
      const k = this.waiting[i]!;
      if (this.conn.state !== 'spawned' || !this.slotFor(k.prio, now)) break;
      this.waiting.splice(i, 1);
      if (k.kept) {
        this.direct = true;
        try {
          inScope(k.scope, () => this.say(k.message, k.tag)); // still the command's line it was
        } finally {
          this.direct = false;
        }
      } else {
        // the wrappers of say() (panel, Discord) saw these lines when they were said: the wire text goes straight out
        this.replyTimes.push(now);
        this.send(k.message, k.to, k.priv);
        if (k.lines > 1) this.log.info(`chat: sent ${k.lines} ${k.prio} lines of ${k.topic} as one message`);
      }
      now = Date.now();
    }
    // a progress line still waiting after PROGRESS_WAIT_MS (a slot came, and it did not get one) leaves the chat's line
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      const k = this.waiting[i]!;
      if (k.prio !== 'progress' || k.kept || now <= k.until) continue;
      this.waiting.splice(i, 1);
      this.dropProgress(k);
    }
    // one log line per window at most while it goes on, and the rest when the line has emptied
    if (this.droppedProgress.size > 0 && (!this.waiting.some((k) => k.prio === 'progress') || now - this.dropLoggedAt >= this.replyWindowMs)) {
      const parts = [...this.droppedProgress].map(([topic, n]) => `${topic} ${n}`);
      const total = [...this.droppedProgress.values()].reduce((a, b) => a + b, 0);
      this.droppedProgress.clear();
      this.dropLoggedAt = now;
      this.log.info(`chat: dropped ${total} progress line${total === 1 ? '' : 's'} from the chat (${parts.join(', ')}): the chat was full, replies and alerts went first; the panel's list has them`);
    }
    if (this.droppedFast > 0 && this.replyWaiting === 0 && this.conn.state === 'spawned' && this.slotFor('reply', now)) {
      const n = this.droppedFast;
      this.droppedFast = 0;
      this.replyTimes.push(now);
      this.send(this.finish(`(${n} line${n === 1 ? '' : 's'} dropped: too fast)`));
      this.log.warn(`chat: told ${n} dropped line${n === 1 ? '' : 's'}`);
    }
    if (this.waiting.length === 0 && this.conn.state !== 'spawned') this.droppedFast = 0; // the notice is for the burst it was in, not a later session
    if (this.waiting.length === 0 && this.droppedFast === 0) return;
    // the next line can go when enough of the window's oldest entries have aged out; not spawned: look again in a second
    const head = this.waiting[this.nextIndex()];
    const limit = this.limitFor(head?.prio ?? 'reply');
    const frees = this.replyTimes[Math.max(0, this.replyTimes.length - limit)];
    const wait = this.conn.state === 'spawned' && frees !== undefined ? Math.max(20, frees + this.replyWindowMs - now + 20) : 1000;
    this.keptTimer = outsideScope(() => setTimeout(() => this.flush(), wait));
    this.keptTimer.unref?.();
  }

  /** Every line said (after its level is known), for the channels that are not the game: the panel's list, Discord. */
  onSaid(fn: (l: SaidLine) => void): () => void {
    this.saidListeners.add(fn);
    return () => {
      this.saidListeners.delete(fn);
    };
  }

  /** Does `channel` show a line at `level` of `topic`? Always true while no level source is wired. */
  channelShows(channel: Channel, level: Level, topic: string): boolean {
    const src = this.levelSource;
    return !src || shows(levelFor(src, channel, topic), level);
  }

  /**
   * Say a line as the bot (docs/chat-style.md "Levels and channels"). Its level: `tag`, else the `at()` tag around it,
   * else `normal` while its command's handler runs, else `verbose`. Its game copy goes to the player who typed the
   * command (a whisper, `replyTo whisper`), to the chat for a console command, or to the chat for everyone else, each
   * at that channel's level; the panel and Discord read it through onSaid, the log at its own level. Past the rate limit
   * the line waits for a slot by its priority (priorityOf; docs/chat-style.md "Which line goes first"). Returns false
   * when the game copy was dropped (not spawned, or the waiting queue full); a line the game channel's level hides
   * returns true.
   */
  say(message: string, tag?: TagLike): boolean {
    const scope = currentScope();
    const tagged = toTag(tag) ?? currentTag();
    // Track RF55 (Realm check 51): a reason code in words (code-words.ts), but in a `!say` text (to: 'chat')
    if (tagged?.to !== 'chat') message = codeWords(message);
    const ended = this.endSplit(message, tagged); // Track RF53: a job's end line (LineTag.end)
    message = ended.message;
    const t = ended.tag;
    const level: Level = t?.level ?? (scope !== undefined && this.inRun.includes(scope) ? 'normal' : 'verbose');
    const topic = t?.topic ?? topicOf(scope);
    // `asker` and `own`: the game copy is a whisper to the player who asked, or none (levels.ts LineTag.to); an `own`
    // line of a panel command stays in the panel's bot chat (its asker reads it there), any other is private
    const own = t?.to === 'own';
    const toAsker = t?.to === 'asker' || own;
    const priv = toAsker && !(own && scope?.via === 'panel');
    const dest = toAsker ? this.askerOnly(scope) : t?.to === 'chat' ? { channel: 'chat' as const } : this.destination(scope);
    const onWire = (!toAsker || dest.to !== undefined) && this.channelShows(dest.channel, level, topic);
    const prio = this.priorityOf(t, level, scope, toAsker); // a line for the asker alone is a reply (decision 0164)
    const sent = onWire ? this.sayWire(message, dest.to, toAsker, t?.to === 'chat', prio, topic) : false;
    if (this.levelSource && this.channelShows('log', level, topic)) this.log.info(`said [${level} ${topic}] ${dest.to ? `to ${dest.to}` : dest.channel}${onWire ? '' : ' (not in the game)'}: ${logText(message, toAsker)}`);
    const said: SaidLine = { text: message, level, topic, channel: dest.channel, ...(dest.to ? { to: dest.to } : {}), sent, ...(priv ? { private: true } : {}) };
    for (const fn of [...this.saidListeners]) {
      try {
        fn(said);
      } catch {
        // a listener never breaks the game chat
      }
    }
    return onWire ? sent : true;
  }

  /**
   * Track RF53: a job's end line (LineTag.end) past CHAT_END_BYTES: the whole line said at the verbose level first (the
   * panel and the log; the asker's own copy kept to the asker), and the short form (core/style.ts chatShort) goes on at
   * the line's own tag, without the flag. Any other line comes back as it is.
   */
  private endSplit<T extends LineTag | undefined>(message: string, t: T): { message: string; tag: T } {
    if (t?.end === undefined) return { message, tag: t };
    const { end, ...rest } = t;
    const e = endLines(message, typeof end === 'string' ? codeWords(end) : undefined); // (Track RF55: its short form in words too)
    if (e.full !== undefined) this.say(e.full, { level: 'verbose', ...(rest.topic !== undefined ? { topic: rest.topic } : {}), ...(rest.to !== undefined ? { to: rest.to } : {}) });
    return { message: e.chat, tag: rest as T };
  }

  /** Commands a person typed (the game, the console, the panel, Discord): their answer is a reply. */
  private readonly typedScopes = new WeakSet<CommandScope>();
  /** Typed commands whose handler is running right now. */
  private readonly typedRun: CommandScope[] = [];
  /** Typed commands that have said their first line (their acknowledgement). */
  private readonly answered = new WeakSet<CommandScope>();

  /**
   * A line's priority, from where it was made, never from its words (docs/chat-style.md "Which line goes first"): the
   * tag's; `reply` for a line for the asker alone, a `quiet` line (an end line, a question, a refusal), and what a typed
   * command says while its handler runs and its first line (its answer, a job's start line, also after an await);
   * else `progress` (a job's steps, a chore's notes, the start line of a job the queue started).
   */
  private priorityOf(t: LineTag | undefined, level: Level, scope: CommandScope | undefined, priv: boolean): Priority {
    let p: Priority = t?.priority ?? (priv || level === 'quiet' ? 'reply' : 'progress');
    if (scope !== undefined && this.typedScopes.has(scope)) {
      if (p === 'progress' && (this.typedRun.includes(scope) || !this.answered.has(scope))) p = 'reply';
      this.answered.add(scope);
    }
    return p;
  }

  /**
   * Where the game copy of a line goes: a line of a command a player typed in the game is theirs (`whisper`, whispered
   * while `replyTo` is whisper and the server takes /tell), a console command's goes to the chat (`console`), every
   * other line (a chore, an alert, a panel, Discord or queue command) to the chat for everyone (`chat`).
   */
  private destination(scope: CommandScope | undefined): { channel: Channel; to?: string } {
    const a = scope?.asker;
    if (a?.kind === 'console') return { channel: 'console' };
    if (a?.kind !== 'player') return { channel: 'chat' };
    let whisper: boolean;
    try {
      whisper = this.levelSource?.replyTo() === 'whisper' && this.whisperRoute.usable() && !this.slashHold?.();
    } catch {
      whisper = false;
    }
    return whisper ? { channel: 'whisper', to: a.name } : { channel: 'whisper' };
  }

  /**
   * A line for the asker alone (`to: 'asker'`): a whisper to the player who typed the command, whatever `replyTo` says;
   * none for a console, panel, Discord or queue command, or while no slash command may be sent (it never goes to the
   * public chat).
   */
  private askerOnly(scope: CommandScope | undefined): { channel: Channel; to?: string } {
    const a = scope?.asker;
    let hold: boolean;
    try {
      hold = this.slashHold?.() === true;
    } catch {
      hold = true;
    }
    return a?.kind === 'player' && !hold ? { channel: 'whisper', to: a.name } : { channel: 'whisper' };
  }

  /**
   * The game copy: at once, or waiting for a slot past the rate limit (to `to` as a whisper, else the chat). `priv`: a
   * whisper that is never sent to the chat instead; `bare`: no next-step hint (a `!say` text); `prio`: which line goes
   * first (a progress line goes at once only while the window keeps PROGRESS_RESERVE free).
   */
  private sayWire(message: string, to?: string, priv = false, bare = false, prio: Priority = 'reply', topic = 'other'): boolean {
    if (this.conn.state !== 'spawned') {
      this.log.warn(`not spawned, dropping chat: ${logText(message, priv)}`);
      return false;
    }
    const now = Date.now();
    const text = bare ? this.finish(message) : this.finishReply(message);
    const scope = currentScope();
    if (this.direct) {
      // a kept line flush() hands back: its slot was checked
      this.replyTimes.push(now);
      this.send(text, to, priv);
      return true;
    }
    this.carryProgress(scope, prio); // a job's reply never goes before its own waiting steps
    if (!this.waitingAtOrAbove(prio) && this.slotFor(prio, now)) {
      this.replyTimes.push(now);
      this.send(text, to, priv);
      return true;
    }
    // past the limit: the line waits as its wire text, after the last waiting line of its priority when that is of the
    // same command, in one message while the bytes allow (docs/chat-style.md "The reply queue"; a multi-line block stays
    // a message of its own)
    let last: (typeof this.waiting)[number] | undefined;
    for (let i = this.waiting.length - 1; i >= 0 && !last; i--) if (this.waiting[i]!.prio === prio) last = this.waiting[i];
    if (last && !last.kept && scope !== undefined && last.scope === scope && last.to === to && (last.priv ?? false) === priv && !last.message.includes('\n') && !text.includes('\n')) {
      const joined = `${last.message}${MERGE_SEP}${text}`;
      if (wireSize(joined) <= MAX_WIRE) {
        last.message = joined;
        last.lines++;
        this.log.info(`chat rate limit, waiting for a slot (with the line before): ${logText(message, priv)}`);
        return true;
      }
    }
    if (prio === 'progress') {
      // under pressure the oldest progress goes (from the chat only: the panel's list got it when it was said)
      while (this.progressCount >= PROGRESS_QUEUE_MAX) {
        const i = this.waiting.findIndex((k) => k.prio === 'progress');
        this.dropProgress(this.waiting[i]!);
        this.waiting.splice(i, 1);
      }
    } else if (this.replyWaiting >= REPLY_QUEUE_MAX) {
      // the loop guard: replies past two windows' worth are dropped (an alert takes the place of the newest reply)
      const i = prio === 'alert' ? this.waiting.findLastIndex((k) => !k.kept && k.prio === 'reply') : -1;
      this.droppedFast++;
      if (i < 0) {
        this.log.warn(`chat rate limit, queue full, dropping: ${logText(message, priv)}`);
        this.flush();
        return false;
      }
      this.log.warn(`chat rate limit, queue full, dropping for an alert: ${logText(this.waiting[i]!.message, this.waiting[i]!.priv ?? false)}`);
      this.waiting.splice(i, 1);
    }
    this.waiting.push({ message: text, until: now + (prio === 'progress' ? PROGRESS_WAIT_MS : REPLY_QUEUE_MS), scope, kept: false, prio, lines: 1, topic, ...(to ? { to } : {}), ...(priv ? { priv } : {}) });
    this.log.info(`chat rate limit, waiting for a slot${prio === 'reply' ? '' : ` (${prio})`}: ${logText(message, priv)}`);
    this.flush();
    return true;
  }

  /** A reply's wire text: the hint when it fits, then finish(). */
  private finishReply(message: string): string {
    const hint = this.hint(message);
    return this.finish(hint ? `${message} ${hint}` : message);
  }

  /**
   * The last step: the finished text goes out as player chat, or as `/me`, `/say` or `/tellraw @a` when `chatVia`
   * asks for it, the server has not refused it lately, the style can carry the text (no `@` for /me and /say) and
   * the command stays under route.ts SLASH_MAX (a longer command makes the server drop the connection). Whatever
   * the route, the text is the same; the only commands ever sent are those three (route.ts routeCommand).
   */
  private send(text: string, to?: string, priv = false): void {
    // a reply to the player who asked: `/tell` (a refusal comes back as command_output: resent as chat, onCommandOutput;
    // a private one is tracked without its text, so it is never resent to the chat)
    const tell = to !== undefined ? tellCommand(to, text) : undefined;
    if (tell !== undefined) {
      const packet = commandRequestPacket(tell);
      this.whisperRoute.track(packet.origin.uuid, priv ? '' : text);
      this.conn.queue('command_request', packet);
      return;
    }
    if (priv) {
      this.log.info(`not sent: a line for ${to ?? 'the asker'} alone that cannot be whispered`);
      return;
    }
    const style = this.slashStyle();
    if (style) {
      const command = routeCommand(style, text);
      if (command !== undefined && wireSize(command) <= SLASH_MAX) {
        const packet = commandRequestPacket(command);
        this.route.track(packet.origin.uuid, text);
        this.conn.queue('command_request', packet);
        return;
      }
    }
    this.conn.queue('text', chatPacket(this.conn.username, text));
  }

  /**
   * The text that goes on the wire (docs/chat-style.md): cut to the reply limit, then coloured when `chatColor`
   * is on. A message that already carries codes (a Doc block, `!colors`) is left as it is. Whatever the codes
   * add, the result is at most style.ts MAX_WIRE characters: the server drops a longer chat message silently.
   */
  private finish(message: string): string {
    const mode = this.styleMode();
    if (isStyled(message)) return fitWire(message, message);
    const limit = mode.lines && message.includes('\n') ? MAX_BLOCK : this.maxReplyLength;
    const text = cutWords(message, limit); // at a word, its brackets closed
    return mode.color ? fitWire(colorize(text), strip(text)) : fitWire(text, text); // bytes, not characters: see style.ts MAX_WIRE
  }

  /** handle() calls in progress (a job's step dispatched inside a typed command's handler is not typed). */
  private depth = 0;

  /**
   * Process one parsed line (exposed for tests). `typed`: the line came from the server (the game chat, the
   * console) or the panel's /api/cmd; its command event says so when it is not nested in another command's handler.
   * Every other caller (the obtain job, `!mend`, `!build`, the natural-language plan, the job queue) dispatches steps.
   */
  handle(line: ChatLine, typed = false, scope?: CommandScope): void {
    const outer = this.depth === 0;
    // core/scope.ts: a line typed (the game, the console, the panel, Discord) is a command of its own; a step
    // another command dispatches (the obtain job, the queue, a plan) stays in that command's scope
    const via = fromDiscord() ? 'discord' : fromPanel() ? 'panel' : line.type === 'announcement' ? 'console' : 'chat';
    // a new scope carries the sender's role (chat/roles.ts), so every step the command dispatches is checked as it
    const sender = senderOf(line, this.conn.username);
    const s = scope ?? (typed && outer ? undefined : currentScope()) ?? newScope(via, line.body, Date.now(), via === 'chat' || via === 'console' ? askerOf(line, this.conn.username) : undefined, sender ? this.roleOf(sender) : undefined);
    this.depth++;
    try {
      inScope(s, () => this.handleLine(line, typed && outer, s));
    } finally {
      this.depth--;
    }
  }

  private handleLine(line: ChatLine, typed: boolean, scope: CommandScope): void {
    for (const fn of [...this.lineListeners]) fn(line);
    const sender = senderOf(line, this.conn.username);
    if (!sender) return;
    const cmd = parseCommand(line.body, this.prefix);
    if (!cmd) return;
    if (typed) this.typedScopes.add(scope); // a person waits for its answer: a reply (priorityOf)
    // the one role check (decision 0155): the scope's role (the panel device's, the Discord user's, the queued job's,
    // the command's that dispatched this step), else the sender's
    const role = scope.role ?? this.roleOf(sender);
    const def = this.commands.get(cmd.name);
    if (!def && role === 'guest') {
      this.log.info(`ignoring ${this.prefix}${cmd.name} from ${senderLabel(sender)} (a guest)`);
      this.emit({ kind: 'denied', name: cmd.name, sender });
      return;
    }
    if (!def) {
      this.emit({ kind: 'unknown', name: cmd.name, sender });
      this.say(`unknown command ${this.prefix}${cmd.name}; try ${this.prefix}help`, 'quiet');
      return;
    }
    const need = requiredRole(cmd.name, cmd.args);
    if (!roleAllows(role, need)) {
      this.log.info(`refusing ${this.prefix}${cmd.name} from ${senderLabel(sender)} (${aRole(role)}; it needs ${aRole(need)})`);
      this.emit({ kind: 'denied', name: cmd.name, sender });
      if (role !== 'guest' || this.tellGuest(sender)) this.say(refusalText(this.prefix, cmd.name, need), 'quiet');
      return;
    }
    // Track RF8 (W1): a command typed while the bot is not in the game (joining, reconnecting) would answer from an empty
    // world (`fly: no elytra, 0 rockets` 3 s before the spawn): one rule for every command; the panel's offline list runs
    const away = typed ? notInGameText(this.conn.state, cmd.name, this.prefix) : undefined;
    if (away) {
      this.log.info(`${this.prefix}${cmd.name} from ${senderLabel(sender)}: not run (${this.conn.state})`);
      this.say(away, 'quiet');
      return;
    }
    this.log.info(`${this.prefix}${cmd.name} from ${senderLabel(sender)}`);
    this.emit({ kind: 'run', name: cmd.name, sender, args: cmd.args, typed });
    this.inRun.push(scope); // what the handler says before it returns is its start line or its answer: `normal` untagged
    if (typed) this.typedRun.push(scope);
    try {
      def.run({ line, sender, args: cmd.args, role, reply: (m, tag) => { inScope(scope, () => this.say(m, tag)); } }); // a later reply is still this command's
    } catch (e) {
      this.log.error(`${this.prefix}${cmd.name} failed: ${e instanceof Error ? e.message : String(e)}`);
      this.say(`${this.prefix}${cmd.name} failed`, 'quiet');
    } finally {
      this.inRun.splice(this.inRun.lastIndexOf(scope), 1);
      if (typed) this.typedRun.splice(this.typedRun.lastIndexOf(scope), 1);
    }
  }

  /** A guest is told a refusal at most every GUEST_TELL_MS. */
  private tellGuest(sender: Sender): boolean {
    const key = sender.kind === 'console' ? 'console' : sender.name.toLowerCase();
    const now = Date.now();
    const last = this.guestTold.get(key);
    if (last !== undefined && now - last < GUEST_TELL_MS) return false;
    if (this.guestTold.size > 256) this.guestTold.clear();
    this.guestTold.set(key, now);
    return true;
  }

  private hint(message: string): string | undefined {
    try {
      const h = this.hinter?.(message);
      return h && message.length + 1 + h.length <= this.maxReplyLength ? h : undefined;
    } catch {
      return undefined;
    }
  }

  private emit(e: CommandEvent): void {
    for (const fn of [...this.commandListeners]) fn(e);
  }
}
