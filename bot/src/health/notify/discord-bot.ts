// The bot's own Discord bot (decision 0118, docs/discord.md): the owner commands the Minecraft bot from Discord and
// answers its questions with buttons, from a phone on any network, with nothing exposed (the gateway is an outbound
// websocket, everything sent goes over outbound REST; no port, no interactions URL).
//
//   const bot = new DiscordBot({ chat, settings: runtime, tokens: tokenSource({ env, configDir }), log });
//   setupPanel({ ..., noteSinks: [bot] });   // the notes (alerts, questions) through away mode's limiter
//   bot.start();                             // connects while `discordBot` is on and a token is set
//   bot.stop();
//
// A command from Discord runs exactly as the panel's: one chat line through Chat.handle as the first owner, `typed`,
// marked `discord` (viaDiscord). The rules of who, where and what are in discord-access.ts (decision 0118 "Security
// model"); this file wires them: the gateway's MESSAGE_CREATE through gate(), refusal() and the per-user limiter; the
// replies said during the call as one reply message, then what that command and the processes it started say for
// FOLLOW_MS in batches (only lines in the command's own scope, core/scope.ts; a line from any other command
// or from nobody's is never followed); the notes to the notes channel or the allowed users' DMs with the question's
// choices as buttons; INTERACTION_CREATE (a press) answered within Discord's 3 s; `!discord [status|test]`. Nothing
// here throws into the bot: every handler is caught. The messages' layout: discord.ts (notes) and discord-reply.ts.
//
// decision 0118 addendum D3: slash commands (discord-slash.ts) registered over REST after READY (a PUT only when a
// scope's hash changed), each run through the same door as a text command (the users and channels, the refusals, the
// per-user limit, Chat.handle as the first owner in a scope of its own) and answered within the 3 s: at once when it
// said something during its call, else deferred, the later lines as the reply's edit and follow-ups; a stranger, another
// channel, a refusal and the limit get an ephemeral answer only that user sees; autocomplete answers with the bot's own
// commands and waypoints (nothing for a stranger). `discordText off` drops text commands and every intent. `!discord
// setup` walks the set-up (discord-setup.ts).
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { parseCommand, type Chat } from '../../chat/chat.ts';
import { settingNotes } from '../../chat/commands.ts';
import { currentScope, newScope, outsideScope, playerPerson, type CommandScope } from '../../core/scope.ts';
import type { RuntimeSettings } from '../../config/settings.ts';
import { viaDiscord } from '../../events/actor.ts';
import { events as globalBus, type EventBus } from '../../events/bus.ts';
import { durationText, type BotEvent } from '../../events/registry.ts';
import type { Logger } from '../../log.ts';
import type { AskCard, AskView } from '../../tasks/ask.ts';
import { panelLine, playerLine } from '../panel/index.ts';
import { aRole, hideCommandText, roleWords } from '../../chat/roles.ts';
import { type Role } from '../../core/role.ts';
import type { Note } from '../panel/notes.ts';
import { choiceShort, outcomePayload, payloadFor, type AskOutcome, type DiscordPayload } from './discord.ts';
import { appIdFromToken, buttonId, COMMAND_MAX, cutText, discordUserAs, gate, idSet, idsText, IDS_MAX, IgnoreCounts, interactionGate, INTERACTION_REFUSAL, mentionId, notesText, parseButtonId, refusal, scrubToken, SNOWFLAKE_RE, tokenText, UserLimiter, USER_RATE, type TokenState } from './discord-access.ts';
import { stripFormatting } from '../../core/text.ts';
import { asWord, last4, LinkBook, maskTag, roleText, syncRoles, SYNC_FILE, SyncStore, userEntries, withoutUser, withUser } from './discord-people.ts'; // decision 0158
import { replyMessages } from './discord-reply.ts';
import { DISCORD_INTENTS, discordGatewayUrl, DiscordGateway, loopbackGatewayUrl, SLASH_ONLY_INTENTS, type GatewayState, type WsFactory } from './discord-gateway.ts';
import { DiscordRest, type RestFetch, type RestResult } from './discord-rest.ts';
import { setupCheck, setupLines } from './discord-setup.ts';
import { autocomplete, CALLBACK as SLASH_CALLBACK, COMMANDS_FILE, EPHEMERAL as SLASH_EPHEMERAL, INTERACTION, SlashRegistry, slashLine, slashText } from './discord-slash.ts';
import type { TagLike } from '../../core/levels.ts'; // a line's level (decision 0151)

/** What the bot says after a command is followed into its channel this long (`arrived at ...`), in batches. */
export const FOLLOW_MS = 120_000;
export const FOLLOW_BATCH_MS = 2_000;
/** Follow-up messages at most per command (the rest stays in the game chat and the panel). */
export const FOLLOW_MESSAGES = 8;
/** A command that said nothing during its call: the first look for its lines after this long. */
export const FIRST_WAIT_MS = 1_500;
/** Ignored messages are logged as one count line at most this often. */
export const COUNT_LOG_MS = 10 * 60_000;
/** Notes waiting at most (the oldest is dropped and counted). */
export const NOTES_QUEUE_MAX = 10;
/** Questions whose messages are remembered (to edit them when answered). */
export const ASK_KEEP = 16;
/** Discord commands whose lines are followed at once (the oldest follow ends first). */
export const FOLLOWS_MAX = 4;
/** A failed send is logged at most this often (the count and the last failure are in `!discord`). */
export const FAIL_LOG_MS = 60_000;
/** Decision 0158: with discordSync on, the roles are put in step this long after a change, and every SYNC_EVERY_MS. */
export const SYNC_DELAY_MS = 3_000;
export const SYNC_EVERY_MS = 3_600_000;
/** Interaction response types: a message (4, with flags 64: only the presser sees it), an update of the pressed message (7). */
const CALLBACK = { message: SLASH_CALLBACK.message, update: SLASH_CALLBACK.update } as const;
const EPHEMERAL = SLASH_EPHEMERAL;
const NO_MENTIONS = { parse: [] as [] };

/** The chat parts the bot uses (`onSaid` captures the replies, as for the panel's ChatTap; `commandInfo` for autocomplete). */
export type BotChat = Pick<Chat, 'handle' | 'owners' | 'prefix' | 'say' | 'register' | 'onSaid' | 'channelShows'> & Partial<Pick<Chat, 'commandInfo' | 'roleOf'>>;

/**
 * where a command's reply goes. A text command: its channel, the first message a reply to the user's. A slash
 * command: its interaction (the first message the reply itself, edited in when the answer was deferred; the rest
 * follow-ups), each call after the interaction's own answer (`ack`).
 */
type ReplyTo = { kind: 'channel'; channel: string; ref: string } | { kind: 'slash'; app: string; token: string; ack: Promise<unknown>; original: boolean };

export interface DiscordBotDeps {
  chat: BotChat;
  /** The settings; `set` writes `discordUsers` for `!discord add|remove` and `/link` (decision 0158). */
  settings: (Pick<RuntimeSettings, 'get' | 'onChange'> & Partial<Pick<RuntimeSettings, 'set'>>) | undefined;
  tokens: { get(): TokenState; reload(): TokenState };
  log: Logger;
  /** Tests: the loopback origin (discord.ts testOrigin) instead of Discord. */
  origin?: string | undefined;
  /** Why nothing may connect (the test origin variable set to something not loopback). */
  blocked?: string | undefined;
  bus?: Pick<EventBus, 'subscribe'>;
  /** The Minecraft bot's name, for the notes. */
  bot?: () => string | undefined;
  /** the waypoint names (`/goto`'s autocomplete). */
  waypoints?: () => readonly string[];
  /** Decision 0158: a player in the game now by name (their in-game spelling), for `/link <gamertag>`. */
  players?: { find(name: string): string | undefined };
  /** Decision 0158: a secret whispered to one player alone (Chat.whisperSecret); why not, or undefined when sent. */
  whisper?: (name: string, text: string) => string | undefined;
  /** the config directory, where the slash commands' hashes are kept (COMMANDS_FILE); undefined: in memory. */
  stateDir?: string | undefined;
  ws?: WsFactory;
  fetch?: RestFetch;
  now?: () => number;
  random?: () => number;
  backoffBaseMs?: number;
}

/** Discord's button styles (https://discord.com/developers/docs/interactions/message-components#button-object-button-styles). */
export const BUTTON_STYLE = { primary: 1, secondary: 2, success: 3, danger: 4 } as const;

/**
 * A question message's button rows (5 to a row). each label is the choice's own short word (`Retry`, `Skip`,
 * `Pause queue`); the default is the one primary (blurple) button and the others secondary (grey), and the message says
 * once what no answer does (`Unanswered: Skip in 5 minutes`). Not green or red: no choice the bot asks about is a
 * good-or-bad one, and red would read as "this loses work", which none does (each only decides what the queue does next).
 */
export function askButtons(run: string, v: AskView, card?: AskCard): { type: 1; components: { type: 2; style: number; label: string; custom_id: string }[] }[] {
  const buttons = v.choices.map((c) => ({
    type: 2 as const,
    style: c.id === v.default ? BUTTON_STYLE.primary : BUTTON_STYLE.secondary,
    label: cutText(choiceShort(c.id, card), 80),
    custom_id: buttonId(run, v.id, c.id),
  }));
  const rows: { type: 1; components: typeof buttons }[] = [];
  for (let i = 0; i < buttons.length && rows.length < 5; i += 5) rows.push({ type: 1, components: buttons.slice(i, i + 5) });
  return rows;
}

interface AskRec {
  id: number;
  note: Note;
  view: AskView;
  card: AskCard | undefined;
  posts: { channel: string; message: string }[];
  answer?: AskOutcome;
}

/** The question message once it is answered or its default taken: the matter kept, the outcome said, no buttons. */
export function answeredPayload(rec: Pick<AskRec, 'note' | 'view' | 'answer'> & { card?: AskCard | undefined }, bot?: string): DiscordPayload & { components: [] } {
  return outcomePayload({ note: rec.note, view: rec.view, card: rec.card, answer: rec.answer, bot });
}

/** What the bot reads of an INTERACTION_CREATE. */
interface Interaction {
  id?: unknown;
  token?: unknown;
  type?: unknown;
  application_id?: unknown;
  guild_id?: unknown;
  channel_id?: unknown;
  channel?: { id?: unknown };
  data?: { custom_id?: unknown; name?: unknown; options?: unknown; resolved?: { users?: Record<string, { username?: unknown; global_name?: unknown }> } };
  member?: { user?: { id?: unknown; username?: unknown; global_name?: unknown } };
  user?: { id?: unknown; username?: unknown; global_name?: unknown };
  message?: { id?: unknown; content?: unknown };
}

interface Follow {
  /** the Discord command whose lines these are. */
  scope: CommandScope;
  /** the channel (a text command) or the interaction (a slash command). */
  to: ReplyTo;
  until: number;
  lines: string[];
  left: number;
  text: string;
  said: boolean;
  timer?: NodeJS.Timeout | undefined;
}

export class DiscordBot {
  private readonly d: DiscordBotDeps;
  private readonly rest: DiscordRest;
  private readonly gw: DiscordGateway;
  /** This run's tag in every button id: a button from before a restart answers nothing. */
  readonly run = randomBytes(4).toString('hex');
  private readonly limiter = new UserLimiter();
  private readonly ignored = new IgnoreCounts();
  /** The Discord command being run now and what it said during the call (only lines in its scope). */
  private capturing: { scope: CommandScope; lines: string[] } | undefined;
  /** per Discord command (its scope's id), the lines it says after its call, for FOLLOW_MS. */
  private readonly follows = new Map<number, Follow>();
  private readonly asks = new Map<number, AskRec>();
  private pressing: string | undefined;
  /** the Discord user whose press is being run (the answered message names them). */
  private presser: string | undefined;
  private readonly dms = new Map<string, string>();
  private readonly notes: { payload: DiscordPayload; rec?: AskRec }[] = [];
  private notesBusy = false;
  private readonly offs: (() => void)[] = [];
  private countTimer: NodeJS.Timeout | undefined;
  private lastWaitLog = -Infinity;
  private lastFailLog = -Infinity;
  private lastFail: string | undefined;
  /** The last message to Discord went (false: it failed; `!discord` then says what to do). */
  private lastSent = true;
  private token: string | undefined;
  private started = false;
  /** the slash commands' registration (its hashes in the config directory). */
  readonly slash: SlashRegistry;
  private syncing: Promise<unknown> = Promise.resolve();
  readonly stats = { run: 0, refused: 0, limited: 0, presses: 0, sent: 0, failed: 0, notes: 0, dropped: 0, slash: 0, autocomplete: 0, links: 0 };
  /** Decision 0158: the link codes of `/link <gamertag>`. */
  readonly links: LinkBook;
  /** Decision 0158: the names Discord showed for user ids (messages, interactions, look-ups), for `!discord people`. */
  private readonly names = new Map<string, { name: string; keys: string[] }>();
  /** Decision 0158: the roles and nicknames the bot made (SYNC_FILE). */
  private readonly syncStore: SyncStore;
  private syncTimer: NodeJS.Timeout | undefined;
  private syncEvery: NodeJS.Timeout | undefined;
  private syncRun: Promise<unknown> = Promise.resolve();
  private lastSyncNotes = '';

  constructor(d: DiscordBotDeps) {
    this.d = d;
    this.rest = new DiscordRest({ token: () => this.tokenState(), origin: d.origin, ...(d.fetch ? { fetch: d.fetch } : {}), ...(d.now ? { now: d.now } : {}), log: d.log });
    this.slash = new SlashRegistry({ file: d.stateDir ? join(d.stateDir, COMMANDS_FILE) : undefined, call: (m, p, b) => this.rest.call(m, p, b), log: d.log, ...(d.now ? { now: d.now } : {}) });
    this.links = new LinkBook(() => this.now());
    this.syncStore = new SyncStore(d.stateDir ? join(d.stateDir, SYNC_FILE) : undefined, d.log);
    const origin = d.origin;
    this.gw = new DiscordGateway({
      token: () => {
        const t = this.tokenState();
        return t.state === 'set' ? t.token : undefined;
      },
      url: async () => {
        const r = await this.rest.call('GET', '/gateway/bot');
        if (!r.ok && r.status === 401) this.gw.stop('the token was refused (401): make a new one in the developer portal'); // no loop on a dead token
        const url = r.ok ? (r.body as { url?: unknown } | undefined)?.url : undefined;
        return typeof url === 'string' ? url : undefined;
      },
      allowUrl: origin ? (u) => loopbackGatewayUrl(u, origin) : discordGatewayUrl,
      intents: () => this.intents(), // none with text commands off
      onDispatch: (t, data) => this.onDispatch(t, data),
      onState: (s) => this.onState(s),
      ...(d.ws ? { ws: d.ws } : {}),
      log: d.log,
      ...(d.now ? { now: d.now } : {}),
      ...(d.random ? { random: d.random } : {}),
      ...(d.backoffBaseMs !== undefined ? { backoffBaseMs: d.backoffBaseMs } : {}),
    });
    // every line said: capture the ones a Discord command makes, follow the later ones (at `verboseDiscord`, decision 0151)
    d.chat.onSaid((l) => {
      if (d.chat.channelShows('discord', l.level, l.topic)) this.onSay(l.text);
    });
    d.chat.register({
      name: 'discord',
      help: '[status|test|setup|people|add <who> [member|owner|<gamertag>]|remove <who>|sync|commands [sync|remove]] (the Discord bot: connected or not, how many people it knows; people lists them; add and remove change who may command it (a Discord id, an @mention or a name); a player links their own account with /link <gamertag> in Discord; sync puts their Discord roles in step; setup checks each set-up step; the panel signs in by a code sent by Discord)',
      tier: 'more',
      group: 'info',
      example: '!discord add 111111111111111111 member',
      run: ({ reply: say, args }) => {
        // every line of !discord goes back to whoever asked and nowhere else (people's names, Discord ids, gamertags):
        // never the public chat, also when it comes late (the lists come after a Discord call; a late line is quiet)
        const reply = (l: string, tag?: TagLike): void => say(l, { level: typeof tag === 'string' ? tag : (tag?.level ?? 'normal'), to: 'own' });
        const sub = (args[0] ?? 'status').toLowerCase();
        this.reload();
        if (sub === 'status') {
          // the owner's rule: a reply never explains the bot's insides. The plain line says connected or not, who it
          // knows and what to do; the counts go to the log (the panel's Advanced, Discord, shows them too) and
          // `!discord setup` checks each set-up step with its fix
          const [plain, ...diagnostics] = this.statusLines();
          reply(plain!);
          for (const l of diagnostics) this.d.log.info(l);
          return;
        }
        // decision 0158: who the bot knows on Discord (the owner's; chat/roles.ts)
        if (sub === 'people') {
          void this.peopleLines().then((ls) => ls.forEach((l) => reply(l, 'quiet')), () => reply('discord people: the list could not be read', 'quiet'));
          return;
        }
        if (sub === 'add' || sub === 'remove') {
          void (sub === 'add' ? this.addCmd(args.slice(1)) : Promise.resolve().then(() => this.removeCmd(args.slice(1)))).then((l) => reply(l, 'quiet'), (e: unknown) => reply(`discord ${sub}: ${e instanceof Error ? e.message : String(e)}`, 'quiet'));
          return;
        }
        if (sub === 'sync') {
          reply('discord sync: putting the Discord roles in step ...');
          void this.runSync(false).then((ls) => ls.forEach((l) => reply(l, 'quiet')), () => reply('discord sync: it failed (the log says why)', 'quiet'));
          return;
        }
        if (sub === 'setup' || sub === 'check') {
          reply('discord setup: checking (the switch, the token, the gateway, the servers, the users, the channels, the notes, the slash commands) ...');
          void this.setup().then(
            (ls) => ls.forEach((l) => reply(l, 'quiet')),
            () => reply('discord setup: the check failed', 'quiet'),
          );
          return;
        }
        if (sub === 'commands') {
          this.commandsCmd((args[1] ?? 'status').toLowerCase(), reply);
          return;
        }
        if (sub !== 'test') {
          reply('usage: !discord [status|test|setup|people|add <who> [member|owner|<gamertag>]|remove <who>|sync|commands [sync|remove]]');
          return;
        }
        void this.test({ title: 'test notification', body: 'nothing to do', ts: this.now(), kind: 'notify.test' }).then(
          (l) => reply(l, 'quiet'),
          () => reply('discord bot: the test failed', 'quiet'),
        );
      },
    });
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private tokenState(): TokenState {
    try {
      return this.d.tokens.get();
    } catch {
      return { state: 'unset' };
    }
  }

  private setting(key: 'discordBot' | 'discordUsers' | 'discordChannels' | 'discordNotes' | 'discordText' | 'discordSync' | 'discordOwnerRole' | 'discordMemberRole' | 'discordNicknames'): unknown {
    try {
      return this.d.settings?.get(key);
    } catch {
      return undefined;
    }
  }

  private on(): boolean {
    return this.setting('discordBot') === true && !this.d.blocked;
  }

  /** text commands (`discordText`, on unless set off: an older settings source has no key). */
  private textOn(): boolean {
    return this.setting('discordText') !== false;
  }

  /** the intents IDENTIFY asks for: the messages and their content with text commands, else none. */
  private intents(): number {
    return this.textOn() ? DISCORD_INTENTS : SLASH_ONLY_INTENTS;
  }

  private text(key: 'discordUsers' | 'discordChannels' | 'discordNotes', fallback: string): string {
    const v = this.setting(key);
    return typeof v === 'string' ? v : fallback;
  }

  private users(): Set<string> {
    return idSet(this.text('discordUsers', 'none'));
  }

  private channels(): Set<string> {
    return idSet(this.text('discordChannels', 'none'));
  }

  private notesTo(): string {
    return this.text('discordNotes', 'dm');
  }

  private scrub(s: string): string {
    return scrubToken(s, this.token);
  }

  /** Connect while on and a token is set; follow `discordBot`. */
  start(): void {
    if (this.started) return;
    this.started = true;
    const off = this.d.settings?.onChange((key) => {
      if (key === 'discordBot') this.apply();
      // other intents need a new session (IDENTIFY); a new channel may be in a new server for the commands
      const gs = this.gw.status();
      if (key === 'discordText' && gs.state !== 'off' && (gs.state === 'stopped' || gs.intents !== this.intents())) {
        outsideScope(() => this.gw.stop());
        this.apply();
      }
      if (key === 'discordChannels' && this.gw.status().state === 'ready') void this.syncSlash();
      // decision 0158: who has which role changed, or how the roles are named: the Discord roles follow
      if (['discordSync', 'discordUsers', 'members', 'discordOwnerRole', 'discordMemberRole', 'discordNicknames'].includes(key)) this.scheduleSync();
    });
    if (off) this.offs.push(off);
    try {
      this.offs.push((this.d.bus ?? globalBus).subscribe((e) => this.onEvent(e)));
    } catch {
      // no bus: no edits of answered questions
    }
    settingNotes.set('discordBot', () => this.settingNote());
    this.countTimer = setInterval(() => {
      const l = this.ignored.drain();
      if (l) this.d.log.info(`discord bot: ${l} in the last ${COUNT_LOG_MS / 60_000} min (docs/discord.md "Security model")`);
    }, COUNT_LOG_MS);
    this.countTimer.unref?.();
    this.syncEvery = outsideScope(() => setInterval(() => this.scheduleSync(0), SYNC_EVERY_MS));
    this.syncEvery.unref?.();
    this.apply();
  }

  /** Read the token again (the env, else the file) and connect, reconnect or close to match. */
  reload(): void {
    try {
      this.d.tokens.reload();
    } catch {
      // the old value stays
    }
    this.apply();
  }

  /**
   * Connected exactly while on with a token. A new token (the file or the env changed) starts again; a gateway stopped
   * for good (a refused token, a missing intent, too many sessions) stays stopped until the token or `discordBot`
   * changes, so a status command never starts a loop.
   */
  private apply(): void {
    // the gateway's socket and timers belong to no command (a `!set discordBot on` typed somewhere would
    // otherwise lend its scope to everything the gateway runs later)
    outsideScope(() => this.applyNow());
  }

  private applyNow(): void {
    const t = this.tokenState();
    const tok = t.state === 'set' ? t.token : undefined;
    const changed = tok !== this.token;
    this.token = tok;
    if (!this.started) return;
    if (!this.on() || !tok) {
      if (this.gw.status().state !== 'off') this.gw.stop();
      return;
    }
    if (changed && this.gw.status().state !== 'off') this.gw.stop();
    if (this.gw.status().state === 'off') this.gw.start();
  }

  stop(): void {
    this.started = false;
    for (const o of this.offs.splice(0)) o();
    settingNotes.delete('discordBot');
    clearInterval(this.countTimer);
    clearInterval(this.syncEvery);
    clearTimeout(this.syncTimer);
    this.syncTimer = undefined;
    for (const f of this.follows.values()) clearTimeout(f.timer);
    this.follows.clear();
    this.gw.stop();
    this.rest.stop();
  }

  private onState(s: GatewayState): void {
    const g = this.gw.status();
    if (s === 'ready') this.d.log.info(`discord bot: gateway ready (${g.sessions} session${g.sessions === 1 ? '' : 's'}, ${g.resumes} resumed)`);
    else if (s === 'stopped' && g.why) this.d.log.warn(this.scrub(`discord bot: stopped: ${g.why}`));
    else if (s === 'waiting' && this.now() - this.lastWaitLog >= COUNT_LOG_MS) {
      this.lastWaitLog = this.now();
      this.d.log.info(this.scrub(`discord bot: gateway lost (${g.lastClose ?? 'no answer'}): reconnecting`));
    }
  }

  // ---- in: messages and presses --------------------------------------------------------------------------------------

  private onDispatch(t: string, data: unknown): void {
    if (t === 'MESSAGE_CREATE') this.onMessage(data);
    else if (t === 'INTERACTION_CREATE') this.onInteraction(data);
    else if (t === 'READY') {
      void this.syncSlash(); // a new session (a resume keeps what was registered)
      this.scheduleSync(); // decision 0158: the roles, with discordSync on
    }
  }

  /**
   * the slash commands where they are wanted: for direct messages (global) and in the server of each listed
   * channel (GET /channels/<id> names it); a PUT only for a scope whose hash changed. One sync at a time, outside every
   * command's scope. `force` registers again even when nothing changed (`!discord commands sync`).
   */
  syncSlash(force = false): Promise<unknown> {
    this.syncing = this.syncing.then(() =>
      outsideScope(async () => {
        try {
          const app = this.appId();
          if (!app || !this.on()) return;
          const guilds = new Set<string>();
          for (const ch of this.channels()) {
            const r = await this.rest.call('GET', `/channels/${ch}`);
            const g = r.ok ? (r.body as { guild_id?: unknown } | undefined)?.guild_id : undefined;
            if (typeof g === 'string') guilds.add(g);
          }
          const st = await this.slash.sync(app, [...guilds], force);
          const done = st.filter((s) => s.how === 'registered' || s.state === 'removed').length;
          const failed = st.filter((s) => s.state === 'failed');
          if (done) this.d.log.info(`discord bot: slash commands ${slashText(st)}`);
          if (failed.length) this.d.log.warn(this.scrub(`discord bot: slash commands: ${slashText(st)} (!discord setup says what to do)`));
        } catch (e) {
          this.d.log.warn(this.scrub(`discord bot: slash commands not registered: ${e instanceof Error ? e.message : String(e)}`));
        }
      }),
    );
    return this.syncing;
  }

  /** The application's id: READY's, else the token's first part. */
  private appId(): string | undefined {
    const t = this.tokenState();
    return this.gw.status().app ?? appIdFromToken(t.state === 'set' ? t.token : undefined);
  }

  private onMessage(data: unknown): void {
    if (!this.on() || !this.textOn()) return; // discordText off: no text command at all
    const m = (data ?? {}) as { id?: unknown; channel_id?: unknown; guild_id?: unknown; author?: { id?: unknown; bot?: unknown; system?: unknown; username?: unknown; global_name?: unknown }; webhook_id?: unknown; type?: unknown; content?: unknown };
    const channel = typeof m.channel_id === 'string' ? m.channel_id : '';
    const author = typeof m.author?.id === 'string' ? m.author.id : '';
    this.remember(author, m.author);
    // decision 0158: `!link <gamertag>` / `!link <code>` from anyone (a stranger too) in a direct message; in a listed
    // channel only a pointer there (a code typed in a channel would be seen by everyone in it)
    const link = this.textLink(m, channel, author);
    if (link !== undefined) {
      const where: ReplyTo = { kind: 'channel', channel, ref: typeof m.id === 'string' ? m.id : '' };
      if (typeof m.guild_id === 'string') this.replyTo(where, ['Link your account in a direct message to the bot, or with /link (only you see its answers).']);
      else this.onLink(author, link, (l) => this.replyTo(where, [l]));
      return;
    }
    const v = gate(
      { channelId: channel, guildId: typeof m.guild_id === 'string' ? m.guild_id : undefined, authorId: author, authorBot: m.author?.bot === true || m.author?.system === true, webhookId: typeof m.webhook_id === 'string' ? m.webhook_id : undefined, type: typeof m.type === 'number' ? m.type : 0, content: typeof m.content === 'string' ? m.content : '' },
      { users: this.users(), channels: this.channels(), self: this.gw.status().self ?? undefined, prefix: this.d.chat.prefix },
    );
    if (!v.run) {
      if (v.why !== 'self') this.ignored.add(v.why);
      return;
    }
    const where: ReplyTo = { kind: 'channel', channel, ref: typeof m.id === 'string' ? m.id : '' };
    const lim = this.limiter.take(author, this.now());
    if (lim !== 'ok') {
      this.stats.limited++;
      if (lim === 'over') this.replyTo(where, [`slow down: at most ${USER_RATE.max} commands in ${USER_RATE.windowMs / 1000} s from one user; the rest of this window is ignored`]);
      return;
    }
    const cmd = parseCommand(v.text, this.d.chat.prefix);
    if (!cmd) {
      this.ignored.add('not a command');
      return;
    }
    const why = refusal(cmd.name, cmd.args);
    if (why) {
      this.stats.refused++;
      this.d.log.info(`discord: ${this.d.chat.prefix}${cmd.name} refused (from ${author}): ${why}`);
      this.replyTo(where, [`${this.d.chat.prefix}${cmd.name} is not taken from Discord: ${why}`]);
      return;
    }
    const run = this.runLine(v.text, author, 'text');
    if (run === undefined) {
      this.replyTo(where, ['no owner to run commands as (owners empty and consoleOwner off)']);
      return;
    }
    this.follow(run, where, v.text, 0);
  }

  /**
   * this command's later lines (said in its scope) follow; every other command's follow goes on by itself.
   * `answered`: messages of the reply already sent (a slash command's immediate answer); none: the reply now.
   */
  private follow(run: { scope: CommandScope; lines: string[] }, to: ReplyTo, text: string, answered: number): void {
    const { scope, lines } = run;
    const f: Follow = { scope, to, until: this.now() + FOLLOW_MS, lines: [], left: FOLLOW_MESSAGES, text, said: lines.length > 0 };
    this.follows.set(scope.id, f);
    while (this.follows.size > FOLLOWS_MAX) this.endFollow(this.follows.values().next().value!);
    if (lines.length) {
      const msgs = replyMessages(lines);
      for (const c of msgs.slice(answered)) this.sendTo(to, c);
    } else this.flushSoon(f, FIRST_WAIT_MS);
  }

  /**
   * One line through Chat.handle as the first owner, marked discord, in a command scope of its own (core/scope.ts);
   * the scope and the replies said in it during the call.
   */
  private runLine(text: string, from: string, how: 'text' | 'press' | 'slash'): { scope: CommandScope; lines: string[] } | undefined {
    // decision 0155: the user's role (discordUsers: a bare id an owner, =member, =<gamertag> that player's role and name)
    const who = this.whoIs(from);
    const line = who.player ? playerLine(who.player, text) : panelLine(this.d.chat.owners, text);
    if (!line) return undefined;
    const as = line.type === 'announcement' ? 'console' : line.source;
    this.d.log.info(`discord: ${hideCommandText(text)} (${how === 'press' ? 'a button, ' : how === 'slash' ? 'a slash command, ' : ''}as ${as === 'console' ? as : maskTag(as)}, ${aRole(who.role)}, from ${from})`);
    this.stats.run++;
    const prev = this.capturing;
    // the person (CommandScope.person): the panel shows this command's replies on that person's devices and the owners'
    const cap = { scope: newScope('discord', text, this.now(), undefined, who.role, who.player ? playerPerson(who.player) : `discord:${from}`), lines: [] as string[] };
    this.capturing = cap;
    try {
      viaDiscord(() => this.d.chat.handle(line, true, cap.scope));
    } catch (e) {
      this.d.log.warn(`discord: ${hideCommandText(text)} failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200));
    } finally {
      this.capturing = prev;
    }
    return cap;
  }

  /**
   * a line the bot says is a Discord command's only when it is said in that command's scope (during its call,
   * in what its promises and timers run, in the user processes it added). Any other line (another command's, typed in
   * the game or the panel; a chore's; a reflex's) never reaches Discord this way: the notes go through the limiter.
   */
  private onSay(m: string): void {
    const s = currentScope();
    if (!s) return;
    if (this.capturing?.scope === s) {
      if (this.capturing.lines.length < 200) this.capturing.lines.push(m);
      return;
    }
    const f = this.follows.get(s.id);
    if (f?.scope !== s) return;
    if (this.now() > f.until || f.left <= 0) {
      this.endFollow(f);
      return;
    }
    if (f.lines.length < 200) f.lines.push(m);
    this.flushSoon(f, FOLLOW_BATCH_MS);
  }

  private endFollow(f: Follow): void {
    clearTimeout(f.timer);
    f.timer = undefined;
    if (this.follows.get(f.scope.id) === f) this.follows.delete(f.scope.id);
  }

  private flushSoon(f: Follow, ms: number): void {
    if (f.timer) return;
    // the timer belongs to no command: what the flush posts is not a line of the bot's
    f.timer = outsideScope(() =>
      setTimeout(() => {
        f.timer = undefined;
        this.flush(f);
      }, ms),
    );
    f.timer.unref?.();
  }

  private flush(f: Follow): void {
    if (this.follows.get(f.scope.id) !== f) return;
    const lines = f.lines.splice(0);
    if (!lines.length) {
      if (!f.said) {
        f.said = true;
        this.replyTo(f.to, [`${f.text}: no reply yet (what it says in the next ${durationText(FOLLOW_MS / 1000)} follows here)`]);
      }
      return;
    }
    const msgs = replyMessages(lines, Math.max(1, f.left));
    f.left -= msgs.length;
    f.said = true;
    for (const c of msgs) this.sendTo(f.to, c);
    if (f.left <= 0) this.endFollow(f);
  }

  private replyTo(to: ReplyTo, lines: readonly string[]): void {
    for (const c of replyMessages(lines)) this.sendTo(to, c);
  }

  /**
   * One reply message. To a channel: the first a reply to the user's message. To a slash command: after the
   * interaction's answer, the first into the deferred answer itself (PATCH @original), the rest as follow-ups; in order.
   * Both carry no pings. A follow-up needs no bot token: the interaction's own token (15 minutes) is in its path.
   */
  private sendTo(to: ReplyTo, content: string): void {
    if (to.kind === 'channel') {
      const ref = to.ref;
      to.ref = '';
      void this.post(to.channel, { content, allowed_mentions: NO_MENTIONS, ...(ref ? { message_reference: { message_id: ref, fail_if_not_exists: false } } : {}) });
      return;
    }
    const original = to.original;
    to.original = false;
    const base = `/webhooks/${to.app}/${to.token}`;
    to.ack = to.ack.then(() =>
      this.rest
        .call(original ? 'PATCH' : 'POST', original ? `${base}/messages/@original` : base, { content, allowed_mentions: NO_MENTIONS }, { noAuth: true })
        .then((r) => this.count(r, original ? 'the reply to a slash command' : 'a follow-up of a slash command')),
    );
  }

  private async post(channel: string, body: Record<string, unknown>): Promise<string | undefined> {
    if (!channel) return undefined;
    const r = await this.rest.call('POST', `/channels/${channel}/messages`, body);
    return this.count(r, `a message to channel ...${channel.slice(-4)}`) ? ((r as { body: { id?: unknown } }).body?.id as string | undefined) : undefined;
  }

  private count(r: RestResult, what: string): boolean {
    this.lastSent = r.ok;
    if (r.ok) {
      this.stats.sent++;
      return true;
    }
    this.stats.failed++;
    this.lastFail = this.scrub(`${what}: ${r.status ?? 'no answer'} ${r.why}`);
    if (this.now() - this.lastFailLog >= FAIL_LOG_MS) {
      this.lastFailLog = this.now();
      this.d.log.warn(`discord bot: ${this.lastFail} (failures are logged at most once a minute)`);
    }
    return false;
  }

  private onInteraction(data: unknown): void {
    const i = (data ?? {}) as Interaction;
    if (typeof i.id !== 'string' || typeof i.token !== 'string') return;
    const path = `/interactions/${i.id}/${i.token}/callback`;
    const what = i.type === INTERACTION.command ? 'the answer to a slash command' : i.type === INTERACTION.autocomplete ? 'an autocomplete' : 'the answer to a press';
    const respond = (body: Record<string, unknown>): Promise<unknown> => this.rest.call('POST', path, body, { noAuth: true, callback: true }).then((r) => this.count(r, what));
    const answer = (type: number, body: Record<string, unknown>): Promise<unknown> => respond({ type, data: { allowed_mentions: NO_MENTIONS, ...body } });
    const quiet = (text: string): Promise<unknown> => answer(CALLBACK.message, { content: cutText(text, 2000), flags: EPHEMERAL });
    const user = typeof i.member?.user?.id === 'string' ? i.member.user.id : typeof i.user?.id === 'string' ? i.user.id : '';
    this.remember(user, i.member?.user ?? i.user);
    for (const [id, u] of Object.entries(i.data?.resolved?.users ?? {})) this.remember(id, u); // `/add user:` names the user it picked
    if (i.type === INTERACTION.autocomplete) return this.onAutocomplete(i, user, respond);
    if (i.type === INTERACTION.command) return this.onSlash(i, user, answer, respond, quiet);
    if (i.type !== INTERACTION.component) return; // a button press
    if (!this.on() || !user || !this.users().has(user)) {
      this.stats.refused++;
      this.ignored.add('press');
      void quiet('Only the users this bot was told to take commands from may answer.');
      return;
    }
    const b = parseButtonId(i.data?.custom_id);
    if (!b) {
      void quiet('Not a button this bot knows.');
      return;
    }
    if (b.run !== this.run) {
      const content = typeof i.message?.content === 'string' ? i.message.content : '';
      void answer(CALLBACK.update, { content: cutText(`${content} (closed: the bot started again since this question)`, 2000), components: [] });
      return;
    }
    const lim = this.limiter.take(user, this.now());
    if (lim !== 'ok') {
      this.stats.limited++;
      void quiet(`Slow down: at most ${USER_RATE.max} commands in ${USER_RATE.windowMs / 1000} s.`);
      return;
    }
    this.stats.presses++;
    this.pressing = typeof i.message?.id === 'string' ? i.message.id : undefined;
    this.presser = user;
    let lines: string[] | undefined;
    try {
      lines = this.runLine(`${this.d.chat.prefix}answer ${b.ask} ${b.choice}`, user, 'press')?.lines;
    } finally {
      this.pressing = undefined;
      this.presser = undefined;
    }
    const rec = this.asks.get(b.ask);
    if (lines?.some((l) => l.includes('answered: ')) && rec?.answer) void answer(CALLBACK.update, answeredPayload(rec, this.botName()) as unknown as Record<string, unknown>);
    else void quiet(lines?.length ? replyMessages(lines, 1)[0] ?? 'no reply' : 'no owner to run commands as');
  }

  /** who and where an interaction comes from. */
  private who(i: Interaction, user: string): { userId: string; guildId: string | undefined; channelId: string } {
    const channel = typeof i.channel_id === 'string' ? i.channel_id : typeof i.channel?.id === 'string' ? i.channel.id : '';
    return { userId: user, guildId: typeof i.guild_id === 'string' ? i.guild_id : undefined, channelId: channel };
  }

  /**
   * a slash command, through the text commands' door: the user and the channel (interactionGate), the line it
   * stands for (slashLine), its length, the per-user limit, the refusals; then Chat.handle as the first owner in a scope
   * of its own. Answered within the 3 s: with the reply when the command said something during its call, else deferred
   * ("thinking") and the reply edited in. A stranger, another channel, a refusal and the limit: an answer only that user
   * sees, nothing run.
   */
  private onSlash(i: Interaction, user: string, answer: (type: number, body: Record<string, unknown>) => Promise<unknown>, respond: (body: Record<string, unknown>) => Promise<unknown>, quiet: (text: string) => Promise<unknown>): void {
    const p = this.d.chat.prefix;
    if (!this.on()) {
      void quiet('The bot does not take commands from Discord now (discordBot off).');
      return;
    }
    // decision 0158: `/link` from anyone, anywhere the command shows; every answer only that user sees
    if (i.data?.name === 'link') {
      const line = slashLine(i.data, p) ?? '';
      this.onLink(user, line.replace(/^\S+\s*/, ''), (l) => void quiet(l));
      return;
    }
    const g = interactionGate(this.who(i, user), { users: this.users(), channels: this.channels() });
    if (!g.run) {
      this.stats.refused++;
      this.ignored.add(g.why);
      void quiet(INTERACTION_REFUSAL[g.why]);
      return;
    }
    const text = slashLine(i.data, p);
    if (!text) {
      void quiet('Not a command this bot registers (an old one: !discord commands sync registers the current ones).');
      return;
    }
    if (text.length > COMMAND_MAX) {
      this.ignored.add('too long');
      void quiet(`Too long: at most ${COMMAND_MAX} characters.`);
      return;
    }
    const lim = this.limiter.take(user, this.now());
    if (lim !== 'ok') {
      this.stats.limited++;
      void quiet(`Slow down: at most ${USER_RATE.max} commands in ${USER_RATE.windowMs / 1000} s from one user.`);
      return;
    }
    const cmd = parseCommand(text, p);
    if (!cmd) {
      void quiet(`${text}: not a command line (it starts with a command's name, e.g. goto home)`);
      return;
    }
    const why = refusal(cmd.name, cmd.args);
    if (why) {
      this.stats.refused++;
      this.d.log.info(`discord: ${p}${cmd.name} refused (a slash command, from ${user}): ${why}`);
      void quiet(`${p}${cmd.name} is not taken from Discord: ${why}`);
      return;
    }
    this.stats.slash++;
    const app = typeof i.application_id === 'string' ? i.application_id : (this.appId() ?? '');
    const run = this.runLine(text, user, 'slash');
    if (!run) {
      void quiet('no owner to run commands as (owners empty and consoleOwner off)');
      return;
    }
    const first = run.lines.length ? replyMessages(run.lines)[0] : undefined;
    const ack = first !== undefined ? answer(CALLBACK.message, { content: first }) : respond({ type: SLASH_CALLBACK.deferred });
    this.follow(run, { kind: 'slash', app, token: String(i.token), ack, original: first === undefined }, text, first !== undefined ? 1 : 0);
  }

  /** autocomplete: the bot's commands and waypoints to an allowed user in an allowed place, nothing to anyone else. */
  private onAutocomplete(i: Interaction, user: string, respond: (body: Record<string, unknown>) => Promise<unknown>): void {
    this.stats.autocomplete++;
    const g = interactionGate(this.who(i, user), { users: this.users(), channels: this.channels() });
    let choices: { name: string; value: string }[] = [];
    if (this.on() && g.run) {
      try {
        choices = autocomplete({ data: i.data, commands: this.d.chat.commandInfo?.() ?? [], waypoints: this.d.waypoints?.() ?? [], prefix: this.d.chat.prefix });
      } catch {
        choices = [];
      }
    }
    void respond({ type: SLASH_CALLBACK.autocomplete, data: { choices } });
  }

  /** A question's end (the bus's ask.answered): its messages are edited to say so, the buttons gone. */
  private onEvent(e: BotEvent): void {
    if (e.kind !== 'ask.answered') return;
    const a = e.data as AskOutcome & { id: number };
    const rec = this.asks.get(a.id);
    if (!rec || rec.answer) return;
    // a press answers synchronously inside its own run: the presser is the one named (a mention: Discord shows the name)
    rec.answer = { choice: a.choice, how: a.how, by: a.by, afterS: a.afterS, ...(a.how === 'discord' && this.presser ? { user: this.presser } : {}) };
    for (const p of rec.posts) if (p.message !== this.pressing) this.edit(rec, p);
  }

  private edit(rec: AskRec, p: { channel: string; message: string }): void {
    void this.rest.call('PATCH', `/channels/${p.channel}/messages/${p.message}`, answeredPayload(rec, this.botName())).then((r) => this.count(r, 'the edit of a question'));
  }

  private botName(): string | undefined {
    try {
      const b = this.d.bot?.();
      return b === '' ? undefined : b;
    } catch {
      return undefined;
    }
  }

  // ---- out: the notes (away mode's NoteSink) ------------------------------------------------------------------------

  /** Notes would be sent now: on, a token, somewhere to send them. */
  active(): boolean {
    const to = this.notesTo();
    return this.on() && this.tokenState().state === 'set' && to !== 'none' && (to !== 'dm' || this.users().size > 0);
  }

  /** A note the limiter let through; a question with its choices as buttons. Never throws. */
  send(note: Note, ask?: AskView, card?: AskCard): void {
    try {
      if (!this.active()) return;
      const payload: DiscordPayload & { components?: unknown } = payloadFor(note, { ...(this.botName() ? { bot: this.botName()! } : {}), ...(ask ? { ask, buttons: true } : {}), ...(card ? { card } : {}), now: this.now() });
      let rec: AskRec | undefined;
      if (ask && note.ask !== null) {
        payload.components = askButtons(this.run, ask, card);
        rec = { id: ask.id, note, view: ask, card, posts: [] };
        this.asks.set(ask.id, rec);
        while (this.asks.size > ASK_KEEP) this.asks.delete(this.asks.keys().next().value!);
      }
      this.notes.push({ payload, ...(rec ? { rec } : {}) });
      while (this.notes.length > NOTES_QUEUE_MAX) {
        this.notes.shift();
        this.stats.dropped++;
      }
      void this.pumpNotes();
    } catch (e) {
      this.d.log.warn(this.scrub(`discord bot: a note failed: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  private async pumpNotes(): Promise<void> {
    if (this.notesBusy) return;
    this.notesBusy = true;
    try {
      while (this.notes.length) {
        const n = this.notes.shift()!;
        for (const ch of await this.targets()) {
          const id = await this.post(ch, n.payload as unknown as Record<string, unknown>);
          if (!id || !n.rec) continue;
          const p = { channel: ch, message: id };
          n.rec.posts.push(p);
          if (n.rec.answer) this.edit(n.rec, p); // answered before the message was out
        }
        this.stats.notes++;
      }
    } catch {
      // the next note tries again
    } finally {
      this.notesBusy = false;
    }
  }

  /** The channels notes go to: the notes channel, or a DM channel per allowed user (opened once). */
  private async targets(): Promise<string[]> {
    const to = this.notesTo();
    if (to === 'none') return [];
    if (to !== 'dm') return [to];
    const out: string[] = [];
    for (const u of this.users()) {
      const ch = await this.dmChannel(u);
      if (ch) out.push(ch);
    }
    return out;
  }

  /** The DM channel with a user (opened once). */
  private async dmChannel(u: string): Promise<string | undefined> {
    const known = this.dms.get(u);
    if (known) return known;
    const r = await this.rest.call('POST', '/users/@me/channels', { recipient_id: u });
    const id = r.ok ? (r.body as { id?: unknown } | undefined)?.id : undefined;
    if (typeof id !== 'string') {
      this.count(r, `the DM to user ...${u.slice(-4)}`);
      return undefined;
    }
    this.dms.set(u, id);
    return id;
  }

  /**
   * Who a Discord user is now (decision 0155): a listed id's role (a bare id an owner, `=member`, `=<gamertag>` that
   * player's role, and the player their commands run as); anyone else a guest.
   */
  whoIs(id: string): { role: Role; player?: string } {
    const as = discordUserAs(this.text('discordUsers', 'none'), id);
    if (!as) return { role: 'guest' };
    if ('role' in as) return { role: as.role };
    return { role: this.d.chat.roleOf?.({ kind: 'player', name: as.player, xuid: '' }) ?? 'guest', player: as.player };
  }

  /** Decision 0155: a sign-in code can go out by direct message now. */
  loginAvailable(): boolean {
    return !this.d.blocked && this.tokenState().state === 'set' && this.on() && this.users().size > 0;
  }

  /**
   * Decision 0155: a panel sign-in code to a listed user by direct message (docs/panel.md "Sign-in"). `query` picks the
   * user: the whole id, its last 4 digits, the gamertag it is mapped to, their Discord name, or nothing when one user is
   * listed. `text` makes the message for the user found. Never says which users are listed.
   */
  async sendLoginCode(query: string, text: (u: { id: string; role: Role }) => string): Promise<{ ok: true; id: string; role: Role } | { ok: false; why: string }> {
    const none = { ok: false as const, why: 'no code was sent: the owner adds your Discord account with !discord add, or you link it in Discord with /link <gamertag>' };
    if (this.d.blocked || this.tokenState().state !== 'set' || !this.on()) return { ok: false, why: 'no code can be sent by Discord now: sign in from the game or another device' };
    const q = query.trim().toLowerCase();
    const all = [...this.users()];
    if (q === '' && all.length > 1) return { ok: false, why: 'type your gamertag, your Discord name or the last 4 digits of your Discord id first' };
    const hits = all.filter((id) => {
      if (q === '') return all.length === 1;
      if (id === q || (q.length === 4 && id.endsWith(q))) return true;
      if (this.names.get(id)?.keys.includes(q)) return true;
      const as = discordUserAs(this.text('discordUsers', 'none'), id);
      return as !== undefined && 'player' in as && as.player.toLowerCase() === q;
    });
    if (hits.length !== 1) return none;
    const id = hits[0]!;
    const who = this.whoIs(id);
    if (who.role === 'guest') return none;
    const ch = await this.dmChannel(id);
    if (!ch) return { ok: false, why: 'the direct message could not be sent (see the bot log)' };
    const sent = await this.post(ch, { content: text({ id, role: who.role }), allowed_mentions: NO_MENTIONS });
    if (!sent) return { ok: false, why: 'the direct message could not be sent (see the bot log)' };
    this.d.log.info(`discord: a panel sign-in code went to user ...${id.slice(-4)} by direct message`);
    return { ok: true, id, role: who.role };
  }

  /** `!discord test` and `!notify test`: one note now to where notes go; the outcome as a line. */
  async test(note: Pick<Note, 'title' | 'body' | 'ts' | 'kind'>): Promise<string> {
    const t = this.tokenState();
    if (this.d.blocked) return `discord bot: ${this.d.blocked}`;
    if (t.state !== 'set') return `discord bot: token ${tokenText(t)} (docs/discord.md)`;
    if (!this.on()) return 'discord bot: off (!set discordBot on)';
    const to = this.notesTo();
    if (to === 'none') return 'discord bot: notes go nowhere (discordNotes none)';
    if (to === 'dm' && this.users().size === 0) return 'discord bot: no user to send a DM to (discordUsers none)';
    const payload = { ...payloadFor({ ...note, ask: null, n: 1 }, { ...(this.botName() ? { bot: this.botName()! } : {}), test: true }), allowed_mentions: NO_MENTIONS };
    const before = this.stats.failed;
    const chs = await this.targets();
    let ok = 0;
    for (const ch of chs) if (await this.post(ch, payload)) ok++;
    const where = to === 'dm' ? `${ok} of ${this.users().size} DM${this.users().size === 1 ? '' : 's'}` : `${ok} of 1 channel (${notesText(to)})`;
    return this.scrub(ok > 0 && this.stats.failed === before ? `discord bot: test sent to ${where}` : `discord bot: test sent to ${where}; ${this.stats.failed - before} failed (the log says why)`);
  }

  /** One line for `!notify` and /api/away. */
  statusLine(): string {
    const g = this.gw.status();
    return `discord bot: ${this.on() ? 'on' : 'off'}, gateway ${g.state}, notes ${notesText(this.notesTo())}; ${this.stats.notes} notes, ${this.stats.sent} sent, ${this.stats.failed} failed, ${this.stats.dropped} dropped`;
  }

  /** Decision 0158: why the bot is not connected to Discord, or undefined when it is. */
  private connWhy(): string | undefined {
    const g = this.gw.status();
    const t = this.tokenState();
    if (this.d.blocked) return this.d.blocked;
    if (!this.on()) return 'it is switched off: !set discordBot on';
    if (t.state !== 'set') return 'no working token is set: docs/discord.md "Set-up from nothing"';
    if (g.state === 'ready') return undefined;
    return g.state === 'stopped' && g.why ? g.why : 'it is connecting; if this lasts, !discord setup says what is missing';
  }

  /** `2 people (1 owner, 1 member)`: who the bot knows on Discord, by role. */
  private knownText(): string {
    const ids = [...this.users()];
    if (!ids.length) return 'nobody yet (an owner adds people: !discord add <id or @name>; a player links: /link <gamertag> in Discord)';
    const by = { owner: 0, member: 0, guest: 0 };
    for (const id of ids) by[this.whoIs(id).role]++;
    const parts = [by.owner ? `${by.owner} owner${by.owner === 1 ? '' : 's'}` : '', by.member ? `${by.member} member${by.member === 1 ? '' : 's'}` : '', by.guest ? `${by.guest} with no role` : ''].filter(Boolean);
    return `${ids.length} ${ids.length === 1 ? 'person' : 'people'} (${parts.join(', ')}; !discord people lists them)`;
  }

  /**
   * `!discord`'s plain line (connected or not, who it knows, what to do), then the diagnostics for the log and the panel's
   * Advanced: the state, the lists' sizes (never the ids' whole digits), the counts.
   */
  statusLines(): string[] {
    const why = this.connWhy();
    const failed = !why && !this.lastSent ? '; its last message could not be sent: !discord setup says why' : '';
    const plain = `discord: ${why ? `not connected (${why})` : 'connected'}; knows ${this.knownText()}${failed}`;
    const g = this.gw.status();
    const t = this.tokenState();
    const state = g.state === 'ready' ? `ready for ${durationText((this.now() - g.since) / 1000)}` : g.state === 'stopped' && g.why ? `stopped: ${g.why}` : g.state;
    const link = `${g.sessions} session${g.sessions === 1 ? '' : 's'}, ${g.resumes} resumed, ${g.reconnects} reconnects${g.latencyMs !== null ? `, heartbeat ${g.latencyMs} ms` : ''}${g.lastClose && g.state !== 'ready' ? `, last: ${g.lastClose}` : ''}`;
    const head = `discord bot: ${this.on() ? 'on' : this.d.blocked ? `off (${this.d.blocked})` : 'off (!set discordBot on)'}, token ${tokenText(t)}; gateway ${state} (${link})`;
    const users = this.users().size;
    const chans = this.channels().size;
    const lists = `discord bot: ${users} user${users === 1 ? '' : 's'}${users === 0 ? ' (nobody may command it: !set discordUsers <your Discord user id>)' : ''}, ${chans} channel${chans === 1 ? '' : 's'}, notes ${notesText(this.notesTo())}; in: ${this.stats.run} run, ${this.stats.presses} presses, ${this.stats.refused} refused, ${this.stats.limited} rate-limited, ${this.ignored.total} ignored; out: ${this.stats.sent} sent, ${this.stats.failed} failed${this.lastFail ? ` (last: ${this.lastFail})` : ''}, ${this.rest.waiting()} waiting`;
    const slash = `discord bot: text commands ${this.textOn() ? 'on' : 'off (slash commands only, no intent asked for)'}; slash commands ${slashText(this.slash.status())}; ${this.stats.slash} run, ${this.stats.autocomplete} autocompletes`;
    return [this.scrub(plain), this.scrub(head), this.scrub(lists), this.scrub(slash)];
  }

  /** `!discord setup`: every set-up step with its state and fix (discord-setup.ts), the invite link last. */
  async setup(): Promise<string[]> {
    const t = this.tokenState();
    const r = await setupCheck({
      on: this.on(),
      blocked: this.d.blocked,
      token: t,
      text: this.textOn(),
      gateway: this.gw.status(),
      restStopped: this.rest.stopped(),
      users: [...this.users()],
      channels: [...this.channels()],
      notes: this.notesTo(),
      slash: this.slash.status(),
      ...(t.state === 'set' && !this.d.blocked ? { call: (m: string, p: string) => this.rest.call(m, p) } : {}),
    });
    return setupLines(r).map((l) => this.scrub(l));
  }

  /** `!discord commands [status|sync|remove]`. */
  private commandsCmd(sub: string, reply: (l: string, tag?: TagLike) => void): void {
    const app = this.appId();
    if (sub === 'status') {
      reply(`discord bot: slash commands ${slashText(this.slash.status())}${this.slash.known().length ? `; registered before: ${this.slash.known().length} scope${this.slash.known().length === 1 ? '' : 's'}` : ''}`);
      return;
    }
    if (sub !== 'sync' && sub !== 'remove') {
      reply('usage: !discord commands [status|sync|remove]');
      return;
    }
    if (!app || this.tokenState().state !== 'set') {
      reply('discord bot: the application id is not known yet (a token, then the gateway: !discord setup)');
      return;
    }
    const done = sub === 'sync' ? this.syncSlash(true).then(() => this.slash.status()) : outsideScope(() => this.slash.remove(app));
    void done.then(
      (st) => reply(`discord bot: slash commands ${sub === 'sync' ? slashText(st) : `removed from ${st.filter((s) => s.state === 'removed').length} of ${st.length} scope${st.length === 1 ? '' : 's'}`}`, 'quiet'),
      () => reply('discord bot: the slash commands call failed', 'quiet'),
    );
  }

  /** The second line of `!set discordBot [on|off]`. */
  private settingNote(): string | undefined {
    this.reload();
    const t = this.tokenState();
    if (this.setting('discordBot') !== true) return undefined;
    if (this.d.blocked) return `discordBot: ${this.d.blocked}`;
    if (t.state === 'unset') return 'discordBot: no token is set, so nothing connects: put it in env BEDROCKBOT_DISCORD_TOKEN or discord-bot.token in the config directory, never in chat (docs/discord.md)';
    if (t.state === 'refused') return `discordBot: the token is ${tokenText(t)}, so nothing connects (docs/discord.md)`;
    const users = this.text('discordUsers', 'none');
    return `discordBot: token ${tokenText(t)}; connecting (!discord says when it is ready); users ${idsText(users)}${idSet(users).size === 0 ? ': nobody may command it yet (!set discordUsers <your Discord user id>)' : ''}`;
  }

  // ---- decision 0158: people, links and the Discord roles ------------------------------------------------------------

  /** A Discord user's names as Discord showed them (their display name first), kept for `!discord people` and look-ups. */
  private remember(id: string, u: { username?: unknown; global_name?: unknown } | undefined, nick?: unknown): void {
    if (!SNOWFLAKE_RE.test(id) || !u) return;
    // eslint-disable-next-line no-control-regex
    const clean = (v: unknown): string => (typeof v === 'string' ? stripFormatting(`${v} `).replace(/[\u0000-\u001f\u007f@`]/g, '').trim().slice(0, 32) : ''); // a name goes into a whisper: no colour code, no mention
    const all = [clean(u.global_name), clean(u.username), clean(nick)].filter(Boolean);
    if (!all.length) return;
    const old = this.names.get(id);
    this.names.delete(id);
    this.names.set(id, { name: all[0]!, keys: [...new Set([...all.map((n) => n.toLowerCase()), ...(old?.keys ?? [])])].slice(0, 6) });
    if (this.names.size > 200) this.names.delete(this.names.keys().next().value!);
  }

  /** The names of these users, asked of Discord for the ones not seen yet (GET /users/<id>: no intent needed). */
  private async fillNames(ids: readonly string[]): Promise<void> {
    if (this.connWhy() !== undefined) return;
    for (const id of ids.filter((x) => !this.names.has(x)).slice(0, 10)) {
      const r = await outsideScope(() => this.rest.call('GET', `/users/${id}`));
      if (r.ok) this.remember(id, r.body as { username?: unknown; global_name?: unknown });
    }
  }

  /** `!link <gamertag>` / `!link <code>` typed as a message (a direct message, or `!link` in a listed channel): its argument, else undefined. */
  private textLink(m: { guild_id?: unknown; author?: { bot?: unknown; system?: unknown }; webhook_id?: unknown; type?: unknown; content?: unknown }, channel: string, author: string): string | undefined {
    if (typeof m.webhook_id === 'string' || m.author?.bot === true || m.author?.system === true || !SNOWFLAKE_RE.test(author) || author === this.gw.status().self) return undefined;
    const type = typeof m.type === 'number' ? m.type : 0;
    if (type !== 0 && type !== 19) return undefined;
    const dm = typeof m.guild_id !== 'string';
    if (!dm && !this.channels().has(channel)) return undefined;
    const first = (typeof m.content === 'string' ? m.content : '').split(/\r?\n/).find((l) => l.trim() !== '')?.trim() ?? '';
    const p = this.d.chat.prefix;
    const body = first.startsWith(p) ? first.slice(p.length) : dm ? first : undefined;
    const mm = body === undefined ? null : /^link(?:\s+(.*))?$/i.exec(body.trim());
    return mm ? (mm[1] ?? '').trim().slice(0, 40) : undefined;
  }

  /**
   * `/link <gamertag>`: a code whispered to that player in the game (never shown on Discord); `/link <code>`: the
   * Discord account acts as that player from now on (`<id>=<gamertag>` in discordUsers), with the player's role. Anyone
   * may ask, a stranger too: only the player who reads the whisper can finish it. `answer` goes to that user alone.
   */
  private onLink(user: string, arg: string, answer: (line: string) => void): void {
    const p = this.d.chat.prefix;
    try {
      const lim = this.limiter.take(user, this.now());
      if (lim !== 'ok') {
        this.stats.limited++;
        if (lim === 'over') answer(`Slow down: at most ${USER_RATE.max} commands in ${USER_RATE.windowMs / 1000} s.`);
        return;
      }
      const a = arg.trim();
      if (!a) {
        answer(`/link <your gamertag> (or ${p}link <your gamertag>): the bot whispers you a code in the game; then /link <that code> here, and your Discord account acts as your player, with your player's role.`);
        return;
      }
      if (/^\d{6}$/.test(a)) {
        this.finishLink(user, a, answer);
        return;
      }
      if (!/^[A-Za-z][A-Za-z0-9 _.-]{0,31}$/.test(a)) {
        answer('That is not a gamertag: /link <your gamertag>, as the game shows it.');
        return;
      }
      const online = this.d.players?.find(a);
      const self = this.botName();
      if (!online || online.toLowerCase() === self?.toLowerCase()) {
        answer(`No player named ${a} is in the game now: join the game with that gamertag, then /link ${a} again.`);
        return;
      }
      if (!this.d.whisper) {
        answer(`This bot cannot whisper in the game: ask its owner to add you (${p}discord add).`);
        return;
      }
      const r = this.links.start(user, online);
      if (!r.ok) {
        answer(`Not now: ${r.why}.`);
        return;
      }
      const who = this.names.get(user)?.name ?? `user ${last4(user)}`;
      const why = this.d.whisper(online, `${who} on Discord asks to act as you with the bot. If that is you, send the bot on Discord: /link ${r.code} (5 min, once). If not, ignore this and never give the code to anyone.`);
      if (why) {
        answer(`The code could not be whispered to ${online}: ${why}.`);
        return;
      }
      this.stats.links++;
      this.d.log.info(`discord: a link code went to ${maskTag(online)} by whisper, for user ${last4(user)}`);
      answer(`A code went to ${online} in the game as a whisper (only they see it). Type it here within 5 minutes: /link <the code> (or ${p}link <the code>).`);
    } catch (e) {
      this.d.log.warn(this.scrub(`discord: a link failed: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  private finishLink(user: string, code: string, answer: (line: string) => void): void {
    const r = this.links.finish(user, code);
    if (!r.ok) {
      answer(`Not linked: ${r.why}.`);
      return;
    }
    const s = this.d.settings;
    try {
      if (!s?.set) throw new Error('the settings cannot be changed here');
      s.set('discordUsers', withUser(this.text('discordUsers', 'none'), user, r.gamertag));
    } catch (e) {
      answer(`Not linked: ${e instanceof Error ? e.message : String(e)}.`);
      return;
    }
    const who = this.whoIs(user);
    const name = this.names.get(user)?.name ?? `user ${last4(user)}`;
    this.d.log.info(`discord: user ${last4(user)} linked to ${maskTag(r.gamertag)} (${aRole(who.role)})`);
    this.d.whisper?.(r.gamertag, `Linked: ${name} on Discord now acts as you with the bot (the owner can undo it: ${this.d.chat.prefix}discord remove).`);
    const may = who.role === 'guest' ? `you may use ${roleWords('guest', this.d.chat.prefix)}; the owner can make ${r.gamertag} a member` : `you may use ${roleWords(who.role, this.d.chat.prefix)}`;
    answer(`Linked: on Discord you act as ${r.gamertag} now, ${roleText(who.role)}: ${may}. Send commands in a direct message to the bot${this.channels().size ? ' or in its channel' : ''}.`);
  }

  /** A Discord user named in a command: an id or @mention as it is, else a name looked up (case-insensitive) in the bot's servers. */
  private async findUser(q: string): Promise<{ ok: true; id: string } | { ok: false; why: string }> {
    const id = mentionId(q);
    if (id) return { ok: true, id };
    const name = q.trim().replace(/^@/, '').toLowerCase();
    if (!/^[^\s@#:<>]{2,32}$/.test(name)) return { ok: false, why: `"${q.slice(0, 32)}" is not a Discord id, an @mention or a name` };
    const ids = new Set<string>();
    for (const [i, n] of this.names) if (n.keys.includes(name)) ids.add(i);
    const g = this.gw.status();
    let refused = false;
    if (this.connWhy() === undefined && g.guilds?.length) {
      for (const guild of g.guilds.slice(0, 5)) {
        const r = await outsideScope(() => this.rest.call('GET', `/guilds/${guild}/members/search?query=${encodeURIComponent(name)}&limit=10`));
        if (!r.ok) {
          if (r.status === 403) refused = true;
          continue;
        }
        for (const m of (Array.isArray(r.body) ? r.body : []) as { user?: { id?: unknown; username?: unknown; global_name?: unknown }; nick?: unknown }[]) {
          const uid = typeof m.user?.id === 'string' ? m.user.id : '';
          if (!SNOWFLAKE_RE.test(uid)) continue;
          this.remember(uid, m.user, m.nick);
          if ([m.user?.username, m.user?.global_name, m.nick].some((v) => typeof v === 'string' && v.toLowerCase() === name)) ids.add(uid);
        }
      }
    } else if (!ids.size) {
      return { ok: false, why: `the bot is not connected to Discord, so it cannot look "${q}" up: give the Discord id instead (Developer Mode, then right-click the name > Copy User ID)` };
    }
    if (ids.size === 1) return { ok: true, id: [...ids][0]! };
    if (ids.size > 1) return { ok: false, why: `${ids.size} people are called "${q}": give the Discord id or an @mention instead` };
    return { ok: false, why: `nobody called "${q}" is in the bot's servers${refused ? ' (Discord refused the name search: switch on the Server Members Intent, docs/discord.md "People")' : ''}: give the Discord id (Developer Mode, then right-click the name > Copy User ID) or an @mention` };
  }

  /** `Alice (...1234)` or `user ...1234`. */
  private personText(id: string): string {
    const n = this.names.get(id)?.name;
    return n ? `${n} (${last4(id)})` : `user ${last4(id)}`;
  }

  /** `!discord add <who> [member|owner|<gamertag>]`: the person written into discordUsers (the owner's). */
  private async addCmd(args: readonly string[]): Promise<string> {
    const p = this.d.chat.prefix;
    const usage = `usage: ${p}discord add <Discord id, @mention or name> [member|owner|<gamertag>] (member when left out)`;
    if (!args[0]) return usage;
    const as = asWord(args.slice(1).join(' '));
    if (!as) return `${usage}; "${args.slice(1).join(' ').slice(0, 32)}" is none of these`;
    const f = await this.findUser(args[0]);
    if (!f.ok) return `discord add: ${f.why}`;
    const s = this.d.settings;
    if (!s?.set) return 'discord add: the settings cannot be changed here';
    await this.fillNames([f.id]);
    const listed = this.users().has(f.id);
    const before = this.whoIs(f.id).role;
    s.set('discordUsers', withUser(this.text('discordUsers', 'none'), f.id, as)); // a SettingError (a full list) is the reply
    const now = this.whoIs(f.id);
    const what = now.player ? `acting as ${now.player}, ${roleText(now.role)}` : roleText(now.role);
    this.d.log.info(`discord: ${listed ? 'changed' : 'added'} user ${last4(f.id)}: ${now.player ? `acting as ${maskTag(now.player)}, ${roleText(now.role)}` : what}`);
    return listed ? `discord: ${this.personText(f.id)} is now ${what} (was ${roleText(before)})` : `discord: added ${this.personText(f.id)}, ${what}: they may command the bot from Discord and get a panel sign-in code by Discord`;
  }

  /** `!discord remove <who>` (an id, an @mention, the last 4 digits, a name or the gamertag a person acts as). */
  private removeCmd(args: readonly string[]): string {
    const p = this.d.chat.prefix;
    const q = args.join(' ').trim();
    if (!q) return `usage: ${p}discord remove <Discord id, @mention, name or the last 4 digits> (${p}discord people lists them)`;
    const entries = userEntries(this.text('discordUsers', 'none'));
    const id = mentionId(q);
    const ql = q.replace(/^\.{3}/, '').replace(/^@/, '').toLowerCase();
    const hits = entries.filter((e) => (id ? e.id === id : (/^\d{4}$/.test(ql) && e.id.endsWith(ql)) || (e.as !== '' && !/^(owner|member)$/i.test(e.as) && e.as.toLowerCase() === ql) || this.names.get(e.id)?.keys.includes(ql) === true));
    if (hits.length === 0) return `discord remove: "${q.slice(0, 32)}" is not one of the bot's Discord people (${p}discord people lists them)`;
    if (hits.length > 1) return `discord remove: ${hits.length} people match "${q.slice(0, 32)}": give the Discord id or the last 4 digits`;
    const s = this.d.settings;
    if (!s?.set) return 'discord remove: the settings cannot be changed here';
    const who = hits[0]!.id;
    const name = this.personText(who);
    s.set('discordUsers', withoutUser(this.text('discordUsers', 'none'), who));
    this.d.log.info(`discord: removed user ${last4(who)}`);
    return `discord: removed ${name}: they may no longer command the bot from Discord, and their panel devices are signed out`;
  }

  /** `!discord people`: each person with their Discord name, role and gamertag, a few to a line. */
  private async peopleLines(): Promise<string[]> {
    const p = this.d.chat.prefix;
    const entries = userEntries(this.text('discordUsers', 'none'));
    if (!entries.length) return [`discord people: nobody yet: ${p}discord add <Discord id, @mention or name> [member|owner], or a player types /link <gamertag> in Discord`];
    await this.fillNames(entries.map((e) => e.id));
    const lines: string[] = [];
    let cur = `discord people (${entries.length} of ${IDS_MAX}): `;
    let first = true;
    for (const e of entries) {
      const w = this.whoIs(e.id);
      const part = `${this.personText(e.id)}: ${w.player ? `${w.player}, ` : ''}${roleText(w.role)}`;
      if (!first && cur.length + part.length > 230) {
        lines.push(cur);
        cur = '';
        first = true;
      }
      cur += first ? part : `; ${part}`;
      first = false;
    }
    lines.push(cur);
    return lines.map((l) => this.scrub(l));
  }

  /** The panel's Access list (GET /api/discord/people, the owner's): each person, and why the names may be missing. */
  async people(): Promise<{ people: { id: string; name: string | null; role: Role; player: string | null }[]; why?: string }> {
    const entries = userEntries(this.text('discordUsers', 'none'));
    await this.fillNames(entries.map((e) => e.id));
    const why = this.connWhy();
    return { people: entries.map((e) => ({ id: e.id, name: this.names.get(e.id)?.name ?? null, role: this.whoIs(e.id).role, player: this.whoIs(e.id).player ?? null })), ...(why ? { why: 'the names show once the bot is connected to Discord' } : {}) };
  }

  /** The Discord roles and nicknames in step once (discord-people.ts syncRoles); its lines. `auto`: a scheduled run (logs only changes). */
  runSync(auto: boolean): Promise<string[]> {
    const run = this.syncRun.then(() =>
      outsideScope(async () => {
        const g = this.gw.status();
        const ready = this.connWhy() === undefined;
        const people = userEntries(this.text('discordUsers', 'none')).map((e) => {
          const w = this.whoIs(e.id);
          return { id: e.id, role: w.role, gamertag: w.player };
        });
        const name = (k: 'discordOwnerRole' | 'discordMemberRole', d: string): string => {
          const v = this.setting(k);
          return typeof v === 'string' ? v : d;
        };
        const r = await syncRoles({ call: (m, path, b) => this.rest.call(m, path, b), self: ready ? g.self : null, guilds: ready ? g.guilds : null, people, names: { owner: name('discordOwnerRole', 'Bot owner'), member: name('discordMemberRole', 'Bot member') }, nicknames: this.setting('discordNicknames') === true, state: this.syncStore.state, app: this.appId() });
        this.syncStore.save();
        const lines = r.lines.map((l) => this.scrub(l));
        if (auto) {
          const notes = lines.filter((l) => !l.startsWith('discord sync: ')).join('\n');
          if (r.changed) for (const l of lines.filter((x) => x.startsWith('discord sync: '))) this.d.log.info(l);
          if (notes !== this.lastSyncNotes) for (const l of notes.split('\n').filter(Boolean)) this.d.log.warn(`discord sync: ${l}`);
          this.lastSyncNotes = notes;
        } else if (this.setting('discordSync') !== true) lines.push('discordSync is off, so this ran once: !set discordSync on keeps the Discord roles in step by themselves');
        return lines;
      }),
    );
    this.syncRun = run.catch(() => undefined);
    return run;
  }

  /** With discordSync on: a sync soon (after a change, a READY, every hour). */
  private scheduleSync(ms = SYNC_DELAY_MS): void {
    if (!this.started || this.syncTimer || this.setting('discordSync') !== true || !this.on()) return;
    this.syncTimer = outsideScope(() =>
      setTimeout(() => {
        this.syncTimer = undefined;
        void this.runSync(true).catch(() => undefined);
      }, ms),
    );
    this.syncTimer.unref?.();
  }
}
