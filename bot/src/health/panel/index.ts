// LAN control panel (docs/panel.md, decision 0026): a page at `/` on the health server
// that shows what `!status` shows plus vitals, the log tail, the debug map and the `!set` table, and
// runs `!commands` through the chat's command handler as the first owner.
//
//   const panel = setupPanel({ settings, conn, metrics, chat, built, runningTask, runtime, ... });
//   health = new HealthServer({ ..., ...panel.healthOptions });   // host + token check when shared
//   await panel.start(health);                                     // mounts the routes / own server
//
// Where it serves (planPanel): panel.port ?? healthPort. Same port as the health server = one server
// on panel.host; another port = the health server stays as it was (127.0.0.1, no sign-in) and the panel
// gets its own server on panel.host:panel.port (with /healthz, /metrics and /map too). Whatever it binds,
// every path but /healthz needs a signed-in device (panel/auth.ts, decision 0155) or, while panelTokenLogin
// is on, the config token.
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';
import type { Chat, OwnerConfig, Sender } from '../../chat/chat.ts';
import { senderLabel } from '../../chat/chat.ts';
import type { TagLike } from '../../chat/levels.ts';
import { formatStatus } from '../../chat/commands.ts';
import type { Settings } from '../../config/resolve.ts';
import type { RuntimeSettings } from '../../config/settings.ts';
import type { Connection } from '../../connection/connection.ts';
import { HealthServer } from '../../connection/health.ts';
import type { Metrics } from '../../connection/metrics.ts';
import type { Logger } from '../../log.ts';
import type { RunningTask } from '../../tasks/base.ts';
import type { BuiltContext } from '../../tasks/context.ts';
import type { WalkingTask } from '../../tasks/registry.ts';
import { flyControlOf } from '../../chat/commands-fly.ts';
import { milkControllerOf } from '../../chat/commands-milk.ts';
import { rocketsControllerOf } from '../../chat/commands-rockets.ts';
import { elytraControlOf } from '../../chat/commands-elytra.ts';
import type { ChatLine } from '../../chat/text.ts';
import type { WorldCache } from '../../world/cache/cache.ts';
import { mapRoutes, mapSource, type HealthRoute } from '../map/routes.ts';
import { MapBuilder } from '../map/data.ts'; // decision 0062: the map screen
import { MapLive } from '../map/live.ts';
import { FaceStore } from './faces.ts'; // decision 0161: the players' faces
import { PositionsLive } from './positions.ts'; // decision 0161: the live positions
import type { BlockColours } from './icons/colours.ts';
import { isLoopbackInterface, panelAuth, RateLimiter, signInRoutes, type DiscordCodeSender, type PanelPrincipal } from './auth.ts';
import { addressText, agoText, CONFIRM_MS, DeviceBook, devicesFileOf, type PendingDevice, type Subject } from './devices.ts'; // decision 0155: signed-in devices
import { newScope, currentScope } from '../../chat/scope.ts';
import { aRole, hideSignInCode, roleAllows, type Role } from '../../chat/roles.ts';
import { LogRing } from './logRing.ts';
import { panelRoutes, type CommandResult } from './routes.ts';
import { buildPanelHelp, buildPanelState, liteState, type PanelChatLine, type PanelState } from './state.ts'; // buildPanelHelp; decision 0061: liteState for the stream
import { buildMemory, chestRows, MEMORY_TTL_MS, type PanelMemory } from './memory.ts';
import { mapMarks, marksWindow, MARKS_RADIUS } from './marks.ts'; // decision 0062: a window and the block marks
import { IconBook } from './icons/book.ts'; // decision 0046: the item pictures
import { assetDir, FsAssets } from './icons/source.ts';
import { eventRoutes } from '../../events/routes.ts'; // decision 0059: GET /api/events
import { viaPanel } from '../../events/actor.ts';
import { events as eventBus, type EventBus } from '../../events/bus.ts'; // decision 0061: the events topic
import { formatEvent } from '../../events/registry.ts';
import { clientModules } from './assets.ts'; // decision 0061: the page's browser modules
import { StreamHub, type Topic } from './stream.ts'; // decision 0061: the push channel
import { PANEL_BUDGETS } from './budgets.ts';
import { EVENTS_TOPIC, STATE_SAMPLE_MS, STATE_TOPIC } from './shared.ts';
import { StorageLive } from './storage.ts'; // decision 0065: storage as a database
import { JobsLive } from './jobs.ts'; // the job queue and the standing goals
import { goalsOf, queueOf } from '../../chat/commands-queue.ts';
import { brakeOf } from '../../tasks/brake.ts';
import { homeControlOf } from '../../chat/commands-home.ts';
import { buildControllerOf } from '../../chat/commands-build.ts'; // GET /api/build
import { operatorOf } from '../../chat/commands-operator.ts'; // GET /api/preview (decision 0157)
import { AwayLive, type NoteSink } from './away.ts'; // away mode; NoteSink
import { askBoxOf } from '../../chat/commands-ask.ts';
import { settingNotes } from '../../chat/commands.ts';
import { scrub, webhookText, type DiscordSink } from '../notify/discord.ts'; // notes to Discord

export interface PanelPlan {
  mode: 'off' | 'shared' | 'separate';
  host: string;
  port: number | undefined;
  token: string | undefined;
}

/** Where the panel serves (pure; unit-tested). Any interface: every request needs a signed-in device (decision 0155). */
export function planPanel(healthPort: number | undefined, panel: Settings['panel']): PanelPlan {
  const port = panel.port ?? healthPort;
  const mode = port === undefined ? 'off' : healthPort !== undefined && port === healthPort ? 'shared' : 'separate';
  return { mode, host: panel.host, port, token: panel.token };
}

/** The chat line a panel command becomes: from the first owner name, else the first owner XUID, else the console. */
export function panelLine(owners: OwnerConfig, text: string): ChatLine | undefined {
  const name = owners.names[0];
  if (name) return { type: 'chat', source: name, message: text, body: text, xuid: '', truth: false };
  const xuid = owners.xuids[0];
  if (xuid) return { type: 'chat', source: 'panel', message: text, body: text, xuid, truth: false };
  if (owners.allowConsole) return { type: 'announcement', source: 'Server', message: `[Server] ${text}`, body: text, xuid: '', truth: false };
  return undefined;
}

/** The chat line a command becomes when it runs as a player (a device a player signed in, a Discord user mapped to one). */
export function playerLine(name: string, text: string): ChatLine {
  return { type: 'chat', source: name, message: text, body: text, xuid: '', truth: false };
}

/** Panel URLs for a bound host: every LAN IPv4 address for 0.0.0.0 / ::, else the host itself. */
export function panelUrls(host: string, port: number, ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  if (host !== '0.0.0.0' && host !== '::') return [`http://${host.includes(':') ? `[${host}]` : host}:${port}/`];
  const lan = Object.values(ifaces)
    .flatMap((l) => l ?? [])
    .filter((i) => i.family === 'IPv4' && !i.internal)
    .map((i) => `http://${i.address}:${port}/`);
  return [...new Set([...lan, `http://127.0.0.1:${port}/`])];
}

/** The bot's own chat (everything Chat.say sends), newest last. */
export class ChatTap {
  private readonly lines: (PanelChatLine & { scope?: number; private?: boolean })[] = [];
  total = 0;
  private readonly capacity: number;

  constructor(capacity = 30) {
    this.capacity = capacity;
  }

  /** Every line the chat says, at the panel's level (`verbosePanel`, docs/chat-style.md "Levels and channels"). */
  attach(chat: Pick<Chat, 'onSaid' | 'channelShows'>): void {
    chat.onSaid((l) => {
      // decision 0155: a line for its asker alone (a sign-in reply) is kept for that command's answer, never listed
      if (l.private || chat.channelShows('panel', l.level, l.topic)) this.add(l.text, l.sent, Date.now(), l.private ? currentScope()?.id : undefined);
    });
  }

  /** `privateTo`: the scope whose answer alone may show it. */
  add(text: string, sent: boolean, ts = Date.now(), privateTo?: number): void {
    this.lines.push({ ts, text, sent, ...(privateTo !== undefined ? { scope: privateTo, private: true } : {}) });
    this.total++;
    if (this.lines.length > this.capacity) this.lines.splice(0, this.lines.length - this.capacity);
  }

  /** Lines added after `total` was `mark` (a private one only for `scope`). */
  since(mark: number, scope?: number): string[] {
    const n = Math.min(this.total - mark, this.lines.length);
    return n > 0 ? this.lines.slice(-n).filter((l) => !l.private || (scope !== undefined && l.scope === scope)).map((l) => l.text) : [];
  }

  /** The bot-chat list every signed-in device sees (no private line). */
  list(): PanelChatLine[] {
    return this.lines.filter((l) => !l.private).map(({ ts, text, sent }) => ({ ts, text, sent }));
  }
}

export interface PanelDeps {
  settings: Pick<Settings, 'healthPort' | 'panel' | 'server' | 'task'>;
  conn: Connection;
  metrics: Metrics;
  chat: Chat;
  built: BuiltContext;
  runningTask: RunningTask;
  runtime?: RuntimeSettings;
  worldCache?: WorldCache;
  log: Logger;
  /** The item pictures; default: the minecraft-assets package when it is installed (tests pass their own or null for none). */
  icons?: IconBook | null;
  /** Decision 0061: where the `events` stream topic comes from; default the process's event bus (decision 0059). */
  events?: Pick<EventBus, 'subscribe'> & Partial<Pick<EventBus, 'query'>>;
  /** Decision 0062: block colours and top-face textures of the map; default the installed package's (null: none). */
  colours?: BlockColours | null;
  /** docs/away.md "Discord": the notes to the owner's webhook too; away mode runs with it even while the panel is off. */
  discord?: DiscordSink;
  /** docs/discord.md: more places notes go (the Discord bot); away mode runs with them too. */
  noteSinks?: readonly NoteSink[];
  /** Decision 0155: the Discord bot, for sign-in codes by direct message and a Discord user's role now. */
  discordLogin?: DiscordCodeSender & { whoIs(id: string): { role: Role } };
}

export interface Panel {
  readonly plan: PanelPlan;
  /** Merge into the health server's options (host and token check) when the panel shares it. */
  readonly healthOptions: { host?: string; auth?: HealthRoute };
  /** Mount the routes on `health` (shared) or start the panel's own server; false = failed (logged). */
  start(health: HealthServer | undefined): Promise<boolean>;
  stop(): Promise<void>;
  urls(): string[];
  state(): PanelState;
  /** Run a command line as `who` (a device, the token); without one as the first owner (the bot's own callers). */
  run(text: string, who?: PanelPrincipal): CommandResult;
  /** Decision 0155: the signed-in devices and the codes waiting. */
  readonly devices: DeviceBook;
  /**
   * Decision 0061: the push channel. Other modules add topics here (docs/panel.md "Add a topic"):
   * `panel.hub.topic('farm', { kind: 'event' }).publish(...)`; the page listens with `page.listen('farm', fn)`.
   * The panel itself carries `state` and `events` (every bot event, decision 0059).
   */
  readonly hub: StreamHub;
  /** The state topic (a snapshot on connect, then deltas; sampled every STATE_SAMPLE_MS while a stream listens). */
  readonly stateTopic: Topic;
  /** Decision 0062: the map screen's tiles, overlays and slices (topics `map`, `map-live`; /api/map/*); undefined while the panel is off. */
  readonly map: MapLive | undefined;
  /** Decision 0161: the live positions (topic `positions`) and the faces (/api/face/<id>); undefined while the panel is off. */
  readonly positions: PositionsLive | undefined;
  /** Decision 0065: the storage index's wire (topic `storage`, /api/storage*); undefined while the panel is off. */
  readonly storage: StorageLive | undefined;
  /** the job queue's wire (topic `jobs`, /api/jobs); undefined while the panel is off. */
  readonly jobs: JobsLive | undefined;
  /** Add a route behind the panel's token (asked after the panel's own, before the health server's); works before or after start(). */
  use(route: HealthRoute): void;
}

/** The item pictures from the minecraft-assets package, null (and a log line) when it is not installed. */
function openIcons(log: Logger): IconBook | null {
  const dir = assetDir();
  if (!dir) {
    log.warn('panel: item pictures off (the minecraft-assets package is not installed: pnpm install); the inventory keeps its drawn glyphs');
    return null;
  }
  return new IconBook(new FsAssets(dir));
}

export function setupPanel(d: PanelDeps): Panel {
  const { conn, metrics, chat, built, runningTask, log } = d;
  const plan = planPanel(d.settings.healthPort, d.settings.panel);
  const logs = new LogRing(200);
  const replies = new ChatTap(30);
  const walking = runningTask as WalkingTask;
  const clock = plan.mode === 'off' ? undefined : built.ctx.clock(); // created before connecting (passive listener)
  replies.attach(chat); // every reply the bot says, also when the panel is off (cheap)
  let own: HealthServer | undefined;
  let boundPort: number | undefined;
  // decision 0155: the signed-in devices (a file beside settings.json, private), checked on every request
  const roleOfSubject = (s: Subject): Role => {
    if (s.kind === 'token') return 'owner';
    if (s.kind === 'player') return chat.roleOf({ kind: 'player', name: s.name, xuid: '' });
    return d.discordLogin?.whoIs(s.id).role ?? 'guest';
  };
  const devices = new DeviceBook({ file: devicesFileOf(d.runtime?.file), roleOf: roleOfSubject, log });
  const auth = panelAuth({ token: plan.token, tokenLogin: () => d.runtime?.get('panelTokenLogin') !== false, loopback: isLoopbackInterface(plan.host), book: devices });

  // ---- what the statuses need beyond the existing closures (passive listeners, only when the panel serves)
  const unsubs: (() => void)[] = [];
  let saturation: number | undefined;
  let rain = false;
  let thunder = false;
  let weatherKnown = false;
  const hits = { n: 0, damage: 0, last: undefined as { damage: number; at: number } | undefined };
  if (plan.mode !== 'off') {
    unsubs.push(
      conn.on('update_attributes', (p) => {
        for (const a of p.attributes) if (a.name === 'minecraft:player.saturation') saturation = a.current;
      }),
      conn.on('level_event', (p: { event?: unknown }) => {
        const e = p.event;
        if (e === 'start_rain' || e === 3001) rain = true;
        else if (e === 'stop_rain' || e === 3003) rain = false;
        else if (e === 'start_thunder' || e === 3002) thunder = true;
        else if (e === 'stop_thunder' || e === 3004) thunder = false;
        else return;
        weatherKnown = true;
      }),
    );
    const off = walking.pve?.mobs.onHit((_g, damage) => {
      if (damage <= 0) return;
      hits.n++;
      hits.damage += damage;
      hits.last = { damage, at: Date.now() };
    });
    if (off) unsubs.push(off);
  }
  const icons = plan.mode === 'off' ? null : d.icons !== undefined ? d.icons : openIcons(log);
  const cache = (): WorldCache | undefined => d.worldCache;
  let memo: { at: number; value: PanelMemory } | undefined;
  const memory = (): PanelMemory | undefined => {
    const c = cache();
    if (!c) return undefined;
    const now = Date.now();
    if (!memo || now - memo.at > MEMORY_TTL_MS) memo = { at: now, value: buildMemory(c, runningTask.position()) };
    return memo.value;
  };

  let away: AwayLive | undefined; // away mode (made below, with the hub)
  const state = (): PanelState =>
    buildPanelState({
      away: () => away?.state(),
      brake: () => { const b = brakeOf(runningTask)?.data(); return b?.on ? { trigger: b.trigger ?? null, why: b.why ?? '', since: b.since ?? null } : undefined; }, // decision 0152: the alert slot
      name: () => conn.username,
      server: d.settings.server,
      task: d.settings.task,
      connState: () => conn.state,
      healthy: () => conn.state === 'spawned' && (runningTask.alive?.() ?? true),
      gameVersion: () => conn.gameVersion,
      statusLines: () => {
        const snap = metrics.snapshot();
        const line = formatStatus({
          uptimeS: snap.uptimeS,
          sessionS: snap.session?.uptimeS,
          reconnects: snap.reconnects,
          kicks: snap.kicks.total,
          position: runningTask.position(),
          gameVersion: conn.gameVersion,
          tick: conn.tick,
          extra: runningTask.statusLine?.() ?? { task: d.settings.task },
        });
        return [line, ...(walking.processLines?.() ?? [])];
      },
      stack: () => walking.processes?.stack(),
      paused: () => walking.processes?.paused, // the Pause / Resume buttons
      vitals: () => ({
        health: built.respawn?.health ?? built.mobility?.world.self.health ?? null,
        food: built.mobility ? built.mobility.world.self.food : null,
      }),
      position: () => runningTask.position(),
      dimension: () => built.mobility?.world.self.dimension,
      timeOfDay: () => clock?.timeOfDay,
      settings: d.runtime,
      logs: () => logs.tail(50),
      chat: () => replies.list(),
      commands: () => chat.commandNames(),
      // inventory and statuses
      inventory: () => built.mobility?.world.inventory,
      icons: () => icons !== null,
      saturation: () => saturation,
      flight: () => flyControlOf(runningTask)?.state(),
      milk: () => milkControllerOf(runningTask)?.panelLine(),
      rockets: () => rocketsControllerOf(runningTask)?.panelLine(),
      elytra: () => elytraControlOf(runningTask)?.panelLine(),
      weather: () => (weatherKnown ? (thunder ? 'thunder' : rain ? 'rain' : 'clear') : undefined),
      day: () => {
        const t = clock?.time;
        return t === undefined ? undefined : Math.floor(t / 24000);
      },
      deaths: () => (built.respawn ? { deaths: built.respawn.deaths, lastDeath: built.respawn.lastDeath } : undefined),
      combat: () => {
        const p = walking.pve;
        if (!p) return undefined;
        const t = p.combat.totals;
        return {
          fights: p.stats.fights,
          kills: p.stats.kills,
          retargets: t.retargets,
          flees: p.stats.flees,
          guardTriggers: p.stats.guardTriggers,
          hits: hits.n,
          damageTaken: Math.round(hits.damage * 10) / 10,
          lastHit: hits.last ? { damage: hits.last.damage, agoS: Math.round((Date.now() - hits.last.at) / 1000) } : null,
        };
      },
      memory,
      planner: () => {
        const nav = built.mobility?.skills.nav;
        if (!nav) return undefined;
        const s = nav.planner?.stats;
        const threads = d.runtime ? Number(d.runtime.get('plannerThreads')) : null;
        return {
          threads,
          running: nav.planner !== undefined,
          plans: s?.plans ?? 0,
          interims: s?.interims ?? 0,
          results: s?.results ?? 0,
          failed: s?.failed ?? 0,
          forwardMs: Math.round((s?.forwardMs ?? 0) * 10) / 10,
          maxForwardMs: Math.round((s?.maxForwardMs ?? 0) * 100) / 100,
          starts: s?.starts ?? 0,
          crashes: s?.crashes ?? 0,
        };
      },
      link: () => {
        const l = conn.link;
        const r = built.respawn;
        const death = r?.dead ? r.lastDeath : undefined;
        const died = death ? Date.parse(death.ts) : NaN;
        return {
          ...l,
          lastDisconnect: metrics.lastDisconnect,
          ...(r?.dead ? { dead: { since: Number.isFinite(died) ? died : Date.now(), cause: death?.cause ?? 'unknown', respawnAt: r.respawnDelayMs >= 0 && Number.isFinite(died) ? died + r.respawnDelayMs : null } } : {}),
        };
      },
      conn: () => {
        const m = metrics.snapshot();
        return {
          server: d.settings.server,
          version: conn.gameVersion,
          state: conn.state,
          uptimeS: m.uptimeS,
          sessionS: m.session?.uptimeS ?? null,
          reconnects: m.reconnects,
          disconnects: m.disconnects,
          kicks: m.kicks.total,
          lastDisconnect: m.lastDisconnect ? `${m.lastDisconnect.ts} ${m.lastDisconnect.kind}: ${m.lastDisconnect.reason}`.slice(0, 200) : null,
        };
      },
    });

  // ---- decision 0061: the push channel (GET /api/stream) and its state topic
  const hub = new StreamHub({ log });
  const stateTopic = hub.topic(STATE_TOPIC, { kind: 'state', read: () => liteState(state()), sampleMs: STATE_SAMPLE_MS, budget: PANEL_BUDGETS.snapshot, deltaBudget: PANEL_BUDGETS.delta });
  // the events topic (decision 0059, docs/dev/events.md "Live subscription"): every new event as it is
  // recorded, with its display text; a page that connects late asks GET /api/events?since=<id> once
  const eventsTopic = hub.topic(EVENTS_TOPIC, { kind: 'event', budget: PANEL_BUDGETS.event });
  if (plan.mode !== 'off') unsubs.push((d.events ?? eventBus).subscribe((e) => eventsTopic.publish({ ...e, text: formatEvent(e) })));
  let pushT: NodeJS.Timeout | undefined;
  /** After a command: push the state soon (the command's effect: settings, stack, chat), not only on the next sample. */
  const pushSoon = (): void => {
    if (pushT || hub.stats().clients === 0) return;
    pushT = setTimeout(() => {
      pushT = undefined;
      stateTopic.refresh();
    }, 250);
    pushT.unref();
  };

  const run = (text: string, who?: PanelPrincipal): CommandResult => {
    // decision 0155: the device's player (else the first owner), with the device's role: the dispatch checks it
    const line = who?.player ? playerLine(who.player, text) : panelLine(chat.owners, text);
    if (!line) return { ok: false, replies: [], error: 'no owner to run commands as (owners empty and consoleOwner off)' };
    const as = line.type === 'announcement' ? 'console' : line.source;
    const role = who?.role ?? 'owner';
    log.info(`panel: ${hideSignInCode(text)} (as ${as}, ${who ? `${who.device ? `device ${who.name}` : 'the token'}, ${aRole(role)}` : 'the bot'})`);
    const mark = replies.total;
    const scope = newScope('panel', text, Date.now(), undefined, role);
    viaPanel(() => chat.handle(line, true, scope)); // decision 0059: command.received source panel; typed (the queue holds for it)
    pushSoon(); // decision 0061: the stream shows the effect without waiting for the sampler
    return { ok: true, replies: replies.since(mark, scope.id) };
  };

  const urls = (): string[] => (plan.mode === 'off' || boundPort === undefined ? [] : panelUrls(plan.host, boundPort));

  // decision 0155: `!panel login <code>` shows what the code would sign in; `!panel login yes` (or `<code> yes` after the
  // preview) signs it in. Every reply about sign-in goes to the asker alone (a whisper), never with the code.
  const previews = new Map<string, { pending: PendingDevice; until: number }>();
  const priv = (reply: (m: string, tag?: TagLike) => void) => (m: string): void => reply(m, { level: 'quiet', to: 'asker' });
  const login = (args: readonly string[], sender: Sender, say: (m: string) => void): void => {
    const s = currentScope();
    if (sender.kind !== 'player' || s?.via !== 'chat' || s.asker?.kind !== 'player') {
      say(`${chat.prefix}panel login works from the game only: whisper /tell ${conn.username} ${chat.prefix}panel login <code> with the code the sign-in page shows`);
      return;
    }
    const role = s.role ?? chat.roleOf(sender);
    if (!roleAllows(role, 'member')) {
      say('only the owner and the members may sign a device in to the panel');
      return;
    }
    const key = sender.name.toLowerCase();
    const now = Date.now();
    const word = (args[0] ?? '').toLowerCase();
    const yes = word === 'yes' || (args[1] ?? '').toLowerCase() === 'yes';
    const code = word === 'yes' ? undefined : args[0];
    const shown = previews.get(key);
    if (yes && shown && now < shown.until && (code === undefined || code === shown.pending.code) && devices.waiting(shown.pending)) {
      previews.delete(key);
      devices.grant(shown.pending, { role, subject: { kind: 'player', name: sender.name }, by: `in game by ${sender.name}` });
      log.info(`panel: ${sender.name} signed in ${shown.pending.label} (${addressText(shown.pending.address)}) as ${role}`);
      say(`signed in: ${shown.pending.label} opens the panel as ${role === 'owner' ? 'an owner' : 'a member'} for 90 days (${chat.prefix}panel devices lists the devices)`);
      return;
    }
    if (code === undefined) {
      say(shown ? 'that sign-in ran out: type the code again' : `usage: ${chat.prefix}panel login <code> (the code the sign-in page shows; whisper it)`);
      return;
    }
    const r = devices.check(code, `player:${key}`);
    if (!r.ok) {
      previews.delete(key);
      say(`panel login: ${r.why}`);
      return;
    }
    previews.set(key, { pending: r.pending, until: now + CONFIRM_MS });
    say(`panel login: ${r.pending.label} from ${addressText(r.pending.address)}, asked ${agoText(now - r.pending.createdAt)}, would open the panel as ${role === 'owner' ? 'an owner' : 'a member'} for 90 days. If that is your device: ${chat.prefix}panel login yes within 2 min. If not, do nothing.`);
  };
  chat.register({
    name: 'panel',
    help: '[login <code> | devices | revoke <name>|all] (control panel URLs; login signs a device in with the code its sign-in page shows; the page can also send the code by Discord once your Discord account is added: !discord add, or /link in Discord)',
    group: 'info', example: '!panel',
    run: ({ reply, sender, args }) => {
      const sub = (args[0] ?? '').toLowerCase();
      const say = priv(reply);
      if (sub === 'login') return login(args.slice(1), sender, say);
      if (sub === 'devices') {
        const list = devices.list();
        if (list.length === 0) return say(`panel: no device is signed in (open the panel and type ${chat.prefix}panel login <code> to sign one in)`);
        const now = Date.now();
        say(`panel devices: ${list.map((r) => `${r.name} (${devices.roleNow(r)}, ${r.by}, seen ${agoText(now - r.lastSeen)})`).join('; ')}; ${chat.prefix}panel revoke <name> signs one out`);
        return;
      }
      if (sub === 'revoke') {
        const name = (args[1] ?? '').toLowerCase();
        if (!name) return say(`usage: ${chat.prefix}panel revoke <name>|all (${chat.prefix}panel devices lists them)`);
        const gone = devices.revoke(name);
        say(gone.length ? `panel: signed out ${gone.join(', ')}` : `panel: no device ${name} (${chat.prefix}panel devices lists them)`);
        return;
      }
      if (sub !== '') return reply(`usage: ${chat.prefix}panel [login <code> | devices | revoke <name>]`);
      if (plan.mode === 'off') {
        reply('panel is off: set healthPort (or panel.port) in the config; see docs/panel.md');
        return;
      }
      const u = urls();
      if (u.length === 0) {
        reply('panel is not serving (see the log)');
        return;
      }
      reply(`panel: ${u.join(' ')} (the page shows a code: whisper it to me with ${chat.prefix}panel login <code>, or get it by Discord once your Discord account is added)`);
      log.info(`!panel from ${senderLabel(sender)}`);
    },
  });

  // ---- decision 0062: the map screen (docs/map.md): tiles over the `map` topic, overlays on `map-live`, /api/map/*
  const mob = built.mobility;
  const mapSrc = mapSource({
    world: mob?.world,
    cache: d.worldCache,
    position: () => runningTask.position(),
    skillsStatus: () => mob?.skills.status(),
    taskStatus: () => runningTask.status(),
    server: d.settings.server,
    ...(d.colours !== undefined ? { colours: d.colours } : {}),
  });
  const colours = mapSrc.colours as BlockColours | null | undefined;
  const map = plan.mode === 'off' ? undefined : new MapLive({ hub, builder: new MapBuilder(mapSrc), source: mapSrc, colours, log });
  // decision 0161: the bot, the players and the mobs about 10 a second while a page shows the map; the players' faces
  const faces = plan.mode === 'off' ? undefined : new FaceStore(conn);
  const positions = plan.mode === 'off' ? undefined : new PositionsLive({ hub, source: { position: () => runningTask.position(), yaw: () => mob?.loop?.command.yaw, name: () => conn.username, world: mob?.world, faces } });

  // ---- decision 0065: storage as a database (docs/storage.md): the same chest memory `!stock` reads, what the bot carries
  const storage =
    plan.mode === 'off'
      ? undefined
      : new StorageLive({
          hub,
          source: {
            memory: () => homeControlOf(runningTask)?.memory() ?? cache()?.chests,
            inventory: () => mob?.world.inventory,
            home: () => {
              const h = walking.home?.get();
              return h ? { x: h.x + 0.5, y: h.y, z: h.z + 0.5, dim: 0 } : undefined; // the home point has no dimension: the overworld
            },
            bot: () => {
              const p = runningTask.position();
              return p ? { ...p, dim: mob?.world.self.dimension ?? 0 } : undefined;
            },
            runAs: () => chat.owners.names[0] ?? null, // panelLine: the first owner name, else the console (xuid-only: no position known either)
          },
          events: d.events ?? eventBus,
          log,
        });

  // ---- the job queue and the standing goals (docs/queue.md); the view's actions are chat commands
  const jobs = plan.mode === 'off' ? undefined : new JobsLive({ hub, source: { queue: () => queueOf(runningTask), goals: () => goalsOf(runningTask), runAs: () => chat.owners.names[0] ?? null }, log });

  // ---- away mode (docs/away.md): the timeline, the notes (notify), the questions; in the lite state
  if (plan.mode !== 'off' || d.discord || d.noteSinks?.length) { // Discord needs the notes without the panel too (the bot too)
    const bus = d.events ?? eventBus;
    away = new AwayLive({
      bus: { subscribe: (fn) => bus.subscribe(fn), query: (q) => (bus.query ? bus.query(q) : eventBus.query(q)) },
      source: { asks: () => askBoxOf(runningTask), notify: () => d.runtime?.get('notify') === true },
      changed: () => pushSoon(),
      log,
      ...(d.discord ? { discord: d.discord } : {}),
      ...(d.noteSinks?.length ? { sinks: d.noteSinks } : {}),
    });
  }

  // ---- `!notify` (status, test); `!set notifyDiscord` says when no URL is set. Never prints the URL.
  const discord = d.discord;
  if (discord) {
    settingNotes.set('notifyDiscord', () => {
      if (d.runtime?.get('notifyDiscord') !== true) return undefined;
      discord.reload();
      const w = discord.webhookState();
      if (w.state === 'unset') return 'notifyDiscord: no webhook URL is set, so nothing is sent: put it in env BEDROCKBOT_DISCORD_WEBHOOK or discord-webhook.url in the config directory, never in chat (docs/away.md "Discord")';
      if (w.state === 'refused') return `notifyDiscord: the webhook URL is ${webhookText(w)}, so nothing is sent (docs/away.md "Discord")`;
      return `notifyDiscord: webhook ${webhookText(w)}; !notify test sends one`;
    });
  }
  chat.register({
    name: 'notify',
    help: '[status|test] (where notifications go: the panel pages, Discord; test sends one through each)',
    tier: 'more',
    group: 'info',
    example: '!notify test',
    run: ({ reply, args }) => {
      const sub = (args[0] ?? 'status').toLowerCase();
      discord?.reload();
      if (sub === 'status') {
        for (const l of away ? away.statusLines() : ['notify: away mode is off (the panel is off and no Discord sink)']) reply(l);
        return;
      }
      if (sub !== 'test') {
        reply('usage: !notify [status|test]');
        return;
      }
      if (!away) {
        reply('notify: away mode is off (the panel is off and no Discord sink)');
        return;
      }
      void away.test().then(
        (lines) => {
          for (const l of lines) reply(l, 'quiet');
        },
        (e: unknown) => reply(scrub(`notify test failed: ${e instanceof Error ? e.message : String(e)}`), 'quiet'),
      );
    },
  });

  // decision 0155: the sign-in and device routes (the auth hook lets the sign-in page's own through unsigned)
  const signIn = signInRoutes({ book: devices, discord: d.discordLogin, botName: () => conn.username });
  const routes = panelRoutes({
    state,
    run,
    limiter: new RateLimiter(5, 1000),
    help: () => buildPanelHelp({ commands: () => chat.commandInfo(), settings: d.runtime }), // Help tab
    chests: () => chestRows(cache()?.chests.all() ?? [], runningTask.position()), // the memory block's list
    marks: (url) => {
      // chests and herds on the panel's map; decision 0062: the map's window and the block marks
      const w = marksWindow(url);
      return mapMarks(cache(), w?.origin ?? runningTask.position(), w?.radius ?? MARKS_RADIUS);
    },
    ...(icons ? { icon: (name: string) => icons.png(name) } : {}), // decision 0046
    ...(colours && typeof colours.texture === 'function' ? { tex: (name: string) => colours.texture(name) } : {}), // decision 0062
    build: () => ({ texts: buildControllerOf(runningTask)?.texts() ?? [] }), // the full texts of the build replies
    preview: (cmd) => operatorOf(runningTask)?.preview(cmd), // decision 0157: an operator command's preview
  });
  // decision 0061: one route list behind the sign-in: the panel's own routes, the stream, whatever other
  // modules add with use() (docs/panel.md "Add a topic"), then the page's modules (/ui/<hash>/...)
  let modulesRoute: HealthRoute | undefined;
  const routeList: HealthRoute[] = [signIn, routes, hub.route(), ...(map ? [map.route()] : []), ...(positions ? [positions.route()] : []), ...(storage ? [storage.route()] : []), ...(jobs ? [jobs.route()] : []), ...(away ? [away.route()] : [])];
  const allRoutes: HealthRoute = (path, req, res) => {
    for (const r of routeList) if (r(path, req, res)) return true;
    return modulesRoute?.(path, req, res) ?? false;
  };
  const healthOptions = plan.mode === 'shared' ? { host: plan.host, auth } : {};

  return {
    plan,
    healthOptions,
    state,
    run,
    devices,
    urls,
    hub,
    stateTopic,
    map,
    positions,
    storage,
    jobs,
    use: (route) => {
      routeList.push(route);
    },
    async start(health) {
      if (plan.mode === 'off') return true;
      try {
        modulesRoute = clientModules().route(); // decision 0061: stripped once, kept in memory
      } catch (e) {
        log.error(`panel: the page's modules do not load: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
      logs.tap();
      if (plan.mode === 'shared') {
        if (!health) return false;
        health.use(allRoutes);
        health.use(eventRoutes()); // decision 0059
        boundPort = plan.port;
      } else {
        const debugMap = mapRoutes(mapSrc);
        own = new HealthServer({ port: plan.port ?? 0, host: plan.host, metrics, alive: () => runningTask.alive?.() ?? true, log, routes: debugMap, auth });
        own.use(allRoutes);
        own.use(eventRoutes()); // decision 0059
        try {
          boundPort = await own.start();
        } catch (e) {
          log.error(`panel on ${plan.host}:${plan.port} failed: ${e instanceof Error ? e.message : String(e)}`);
          own = undefined;
          return false;
        }
      }
      log.info(`control panel: ${urls().join(' ')} (sign-in required; ${devices.list().length} device(s) signed in${devices.file ? `, kept in ${devices.file}` : ', in memory only'})`);
      return true;
    },
    async stop() {
      logs.stop();
      hub.close(); // decision 0061: ends every stream
      map?.stop(); // decision 0062
      faces?.dispose(); // decision 0161
      storage?.stop(); // decision 0065
      jobs?.stop();
      away?.stop();
      if (discord) settingNotes.delete('notifyDiscord');
      if (pushT) clearTimeout(pushT);
      for (const u of unsubs.splice(0)) u();
      await own?.stop();
      own = undefined;
    },
  };
}
