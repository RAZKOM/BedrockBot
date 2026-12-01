// LAN control panel: GET /api/state, the JSON the page polls every 2 s. Built from
// closures so it is testable without a connection (test/unit/health/panel-state.test.ts).
import type { Vec3 } from '../../connection/types.ts';
import { SETTING_DEFS, SETTING_KEYS, formatSettingValue, type SettingDef, type SettingKey, type SettingSource } from '../../config/settings.ts';
import type { StackEntry } from '../../tasks/process/manager.ts';
import { GROUP_ORDER, settingGroups, type CommandInfo } from '../../chat/help.ts'; // Help tab
import { MODE_KEYS, MODE_NAMES, modeLine, modeValues } from '../../chat/modes.ts';
import type { SettingValue } from '../../config/settings.ts';
import { buildInventory, type InventorySource, type PanelInventory } from './inventory.ts';
import type { PanelMemory } from './memory.ts';
import type { PanelAway } from './away.ts';
import { vitalsOf, type FoodWord, type HealthWord } from '../../chat/vitals.ts'; // the words of !health

export const PANEL_STATE_VERSION = 1;

export interface PanelSetting {
  key: string;
  kind: 'boolean' | 'number' | 'text'; // text: stashChest, chorePen
  value: string;
  default: string;
  min?: number;
  max?: number;
  unit?: string;
  /** text settings: what the value may be (`x y z|none`). */
  values?: string;
  source: SettingSource;
  description: string;
}

export interface PanelChatLine {
  /** On the chat topic: its number in the bot's run (one count for every line), so a replayed line shows once. */
  id?: number;
  ts: number;
  text: string;
  /** False when the chat layer dropped it (not spawned, rate limit): shown only here. */
  sent: boolean;
}

export interface PanelState {
  v: number;
  ts: number;
  bot: { name: string; server: string; task: string; state: string; healthy: boolean; gameVersion: string };
  /** The `!status` reply: status line, then the process line(s). */
  status: string[];
  stack: { name: string; kind: string; priority: number; state: string; line: string; etaS: number | null }[];
  /** `!pause` holds the commands (the Pause / Resume buttons); null without a process manager. */
  paused: boolean | null;
  self: {
    /** As a player reads them, and their state in words (chat/vitals.ts: the same as !health and !status). */
    health: number | null;
    food: number | null;
    healthWord: HealthWord | null;
    foodWord: FoodWord | null;
    pos: { x: number; y: number; z: number } | null;
    dimension: string | null;
    timeOfDay: number | null;
    phase: 'day' | 'dusk' | 'night' | 'dawn' | null;
    /** player.saturation (update_attributes), null until the server sent it. */
    saturation: number | null;
    /** `gliding, 23 rockets` while a flight runs, else `on the ground, 23 rockets`; null without the fly commands. */
    flight: string | null;
    /** `1 of 2 milk buckets, 1 empty` (chat/commands-milk.ts); null without the milk commands or with milkKeep 0 and no milk. */
    milk: string | null;
    /** `40 of 64 (10 loose, 30 in the box), 0 gunpowder, 0 paper` (chat/commands-rockets.ts); null without the rockets commands. */
    rockets: string | null;
    /** `410/432 on, spares 432 (box)` (chat/commands-elytra.ts); null without the elytra commands or any elytra. */
    elytra: string | null;
    /** from level_event start / stop rain / thunder; null until one arrived. */
    weather: 'clear' | 'rain' | 'thunder' | null;
    /** the world's day number (absolute time / 24000). */
    day: number | null;
    /** deaths this run and the last one (RespawnController). */
    deaths: number | null;
    lastDeath: { cause: string; ts: string; messages: string[] } | null;
  };
  /** the graphical inventory (inventory.ts); null without the world model. */
  inventory: PanelInventory | null;
  /** The item pictures (GET /icons/<name>.png, icons/book.ts) are served: false when the minecraft-assets package is not installed, then the cells keep their drawn glyphs. */
  icons: boolean;
  /** the current job: the active user process (else the first user process) of the stack. */
  job: { name: string; state: string; line: string; etaS: number | null } | null;
  /** PvE totals (PveController.stats + CombatController.totals) and the damage taken while the panel ran. */
  combat: PanelCombat | null;
  /** what the bot remembers (memory.ts), counts only; null without a world cache. */
  memory: PanelMemory | null;
  /** the planner worker (skills/nav/worker.ts PlannerStats); null without one. */
  planner: PanelPlanner | null;
  /** the connection (metrics). */
  conn: PanelConn | null;
  /** Whether the bot is in the game, and if not why and until when (the page's offline banner, link() below). */
  link: PanelLink;
  /** away mode (health/panel/away.ts): the notify switch, the timeline's mark, the newest notes, the open questions; null without the panel's away wiring. */
  away: PanelAway | null;
  /** Decision 0152: the brake while it is on (the alert slot; null: off, or no brake in this task). */
  brake: PanelBrake | null;
  /** The danger alert's episode while it lasts (tasks/danger.ts; the alert slot); null: the bot is fine. */
  danger: PanelDanger | null;
  settings: PanelSetting[];
  logs: string[];
  chat: PanelChatLine[];
  commands: string[];
  quick: string[];
}

/** docs/survival.md "When the bot is in danger": why (starving, health or both), the line it said, since when (wall-clock ms). */
export interface PanelDanger {
  why: string;
  text: string;
  since: number;
}

/** Decision 0152, docs/panel.md "The alert slot": why the brake tripped and since when (wall-clock ms). */
export interface PanelBrake {
  trigger: string | null;
  why: string;
  since: number | null;
}

export interface PanelCombat {
  fights: number;
  kills: number;
  retargets: number;
  flees: number;
  guardTriggers: number;
  /** Hits taken and the health they cost since the bot started (pve MobTracker.onHit). */
  hits: number;
  damageTaken: number;
  lastHit: { damage: number; agoS: number } | null;
}

export interface PanelPlanner {
  /** plannerThreads (0 = planning in the main thread). */
  threads: number | null;
  running: boolean;
  plans: number;
  interims: number;
  results: number;
  failed: number;
  /** Main-thread ms forwarding world changes to the worker: total and the longest flush. */
  forwardMs: number;
  maxForwardMs: number;
  starts: number;
  crashes: number;
}

/**
 * The link to the game as the offline banner shows it (docs/panel.md "When the bot is not connected"):
 *   online        spawned and alive: no banner
 *   connecting    the first join (or before it)
 *   reconnecting  the session ended; a reconnect is scheduled (retryAt) or running (attempt n)
 *   signin        a Realm join waits for the Microsoft device-code sign-in (signIn)
 *   dead          spawned but dead until the respawn (death)
 *   offline       closed for good (no reconnect: the bot is stopping)
 */
export interface PanelLink {
  phase: 'online' | 'connecting' | 'reconnecting' | 'signin' | 'dead' | 'offline';
  /** The connection state (idle / connecting / spawned / closed). */
  state: string;
  /** Epoch ms the phase began (the state change; the death); null when unknown. */
  since: number | null;
  /** Epoch ms of the next reconnect attempt (or the respawn press while dead); null when none is scheduled. */
  retryAt: number | null;
  /** Reconnect attempts since the last spawn. */
  attempt: number;
  lastDisconnect: { ts: string; kind: string; reason: string } | null;
  signIn: { message: string | null; url: string | null; code: string | null; expiresAt: number | null } | null;
  death: { cause: string } | null;
}

/** What `link` reads (Connection.link, the metrics' last disconnect, the respawn controller). */
export interface PanelLinkSource {
  state: string;
  since?: number;
  retryAt?: number;
  attempt?: number;
  signIn?: { message?: string; verification_uri?: string; user_code?: string; expires_in?: number; at: number };
  lastDisconnect?: { ts: string; kind: string; reason: string } | null;
  /** Dead (between the death and the respawn): when, why, and when the respawn is pressed (null: never). */
  dead?: { since: number; cause: string; respawnAt: number | null };
}

/** The banner's phase and facts from the link source (pure; `now` epoch ms). */
export function panelLink(l: PanelLinkSource, now = Date.now()): PanelLink {
  const sign = l.signIn;
  const last = l.lastDisconnect ? { ts: l.lastDisconnect.ts, kind: l.lastDisconnect.kind, reason: String(l.lastDisconnect.reason).slice(0, 200) } : null;
  const attempt = l.attempt ?? 0;
  let phase: PanelLink['phase'];
  if (l.state === 'spawned') phase = l.dead ? 'dead' : 'online';
  else if (l.state === 'closed') phase = 'offline';
  else if (sign) phase = 'signin';
  else if ((l.retryAt !== undefined && l.retryAt > now) || attempt > 0) phase = 'reconnecting';
  else phase = 'connecting';
  return {
    phase,
    state: l.state,
    since: phase === 'dead' ? (l.dead?.since ?? null) : (l.since ?? null),
    retryAt: phase === 'dead' ? (l.dead?.respawnAt ?? null) : phase === 'reconnecting' && l.retryAt !== undefined && l.retryAt > now ? l.retryAt : null,
    attempt,
    lastDisconnect: last,
    signIn:
      phase === 'signin' && sign
        ? { message: sign.message ?? null, url: sign.verification_uri ?? null, code: sign.user_code ?? null, expiresAt: sign.expires_in !== undefined ? sign.at + sign.expires_in * 1000 : null }
        : null,
    death: phase === 'dead' && l.dead ? { cause: l.dead.cause } : null,
  };
}

export interface PanelConn {
  server: string;
  version: string;
  state: string;
  uptimeS: number;
  sessionS: number | null;
  reconnects: number;
  disconnects: number;
  kicks: number;
  lastDisconnect: string | null;
}

/** Decision 0156: the command bar's six fixed chips (the bar's suggestions do the rest). */
export const QUICK_COMMANDS = ['!come', '!home go', '!unload', '!eat', '!guard on', '!status'];

export interface PanelStateSource {
  name: () => string;
  server: string;
  task: string;
  connState: () => string;
  healthy: () => boolean;
  gameVersion: () => string;
  statusLines: () => string[];
  stack?: () => readonly StackEntry[] | undefined;
  vitals: () => { health: number | null; food: number | null | undefined; dead?: boolean };
  position: () => Vec3 | undefined;
  dimension: () => number | undefined;
  timeOfDay: () => number | undefined;
  settings?: { get(key: SettingKey): boolean | number; source(key: SettingKey): SettingSource };
  logs: () => string[];
  chat: () => PanelChatLine[];
  commands: () => string[];
  // ---- all optional; a missing or throwing one gives null ----
  inventory?: () => InventorySource | undefined;
  /** Whether /icons/<name>.png is served. */
  icons?: () => boolean;
  saturation?: () => number | undefined;
  /** the flight state (chat/commands-fly.ts FlyControl.state). */
  flight?: () => { gliding: boolean; rockets: number; phase: string | undefined } | undefined;
  /** the milk on hand (MilkController.panelLine). */
  milk?: () => string | undefined;
  /** the rockets on hand (RocketsController.panelLine). */
  rockets?: () => string | undefined;
  /** the elytra on hand (ElytraController.panelLine). */
  elytra?: () => string | undefined;
  weather?: () => 'clear' | 'rain' | 'thunder' | undefined;
  day?: () => number | undefined;
  deaths?: () => { deaths: number; lastDeath?: { cause: string; ts: string; messages: string[] } | undefined } | undefined;
  combat?: () => PanelCombat | undefined;
  memory?: () => PanelMemory | undefined;
  planner?: () => PanelPlanner | undefined;
  conn?: () => PanelConn | undefined;
  /** ProcessManager.paused. */
  paused?: () => boolean | undefined;
  /** The offline banner's facts (absent: from connState alone). */
  link?: () => PanelLinkSource;
  /** away mode (AwayLive.state). */
  away?: () => PanelAway | undefined;
  /** Decision 0152: the brake while it is on (undefined: off). */
  brake?: () => PanelBrake | undefined;
  /** The danger alert while it lasts (undefined: the bot is fine). */
  danger?: () => PanelDanger | undefined;
}

const DIMENSIONS: Record<number, string> = { 0: 'overworld', 1: 'nether', 2: 'the_end' };

export function dimensionName(d: number | undefined): string | null {
  if (d === undefined) return null;
  return DIMENSIONS[d] ?? String(d);
}

/** Time of day (0..23999) -> day / dusk (12000) / night (13000) / dawn (23000). */
export function phaseOf(tod: number | undefined): PanelState['self']['phase'] {
  if (tod === undefined) return null;
  if (tod >= 23000) return 'dawn';
  if (tod >= 13000) return 'night';
  if (tod >= 12000) return 'dusk';
  return 'day';
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

function settingRow(key: SettingKey, s: NonNullable<PanelStateSource['settings']>): PanelSetting {
  const def: SettingDef = SETTING_DEFS[key];
  const row: PanelSetting = {
    key,
    kind: def.kind,
    value: formatSettingValue(key, s.get(key)),
    default: formatSettingValue(key, def.default),
    source: s.source(key),
    description: def.description,
  };
  if (def.kind === 'number') {
    row.min = def.min;
    row.max = def.max;
    if (def.unit) row.unit = def.unit;
  } else if (def.kind === 'text') {
    row.values = def.values;
  }
  return row;
}

/** One poll's worth; every part guarded so a throwing source cannot break the page. */
export function buildPanelState(src: PanelStateSource, now = Date.now()): PanelState {
  const safe = <T>(fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };
  const pos = safe(src.position, undefined);
  const v = vitalsOf(safe(src.vitals, { health: null, food: null }));
  const tod = safe(src.timeOfDay, undefined);
  const settings = src.settings;
  const stack = safe(() => src.stack?.() ?? [], []).map((e) => ({ name: e.name, kind: e.kind, priority: e.priority, state: e.held ? 'held' : e.state, line: e.line, etaS: e.etaS ?? null }));
  const user = stack.find((e) => e.kind === 'user' && e.state === 'active') ?? stack.find((e) => e.kind === 'user');
  const deaths = safe(() => src.deaths?.(), undefined);
  const ld = deaths?.lastDeath;
  const opt = <T>(fn: (() => T | undefined) | undefined): T | null => (fn ? (safe(fn, undefined) ?? null) : null);
  const inv = safe(() => src.inventory?.(), undefined);
  return {
    v: PANEL_STATE_VERSION,
    ts: now,
    bot: {
      name: safe(src.name, ''),
      server: src.server,
      task: src.task,
      state: safe(src.connState, 'unknown'),
      healthy: safe(src.healthy, false),
      gameVersion: safe(src.gameVersion, ''),
    },
    status: safe(src.statusLines, []),
    stack,
    paused: opt(src.paused),
    self: {
      health: v.health,
      food: v.food,
      healthWord: v.healthWord,
      foodWord: v.foodWord,
      pos: pos ? { x: round2(pos.x), y: round2(pos.y), z: round2(pos.z) } : null,
      dimension: dimensionName(safe(src.dimension, undefined)),
      timeOfDay: tod ?? null,
      phase: phaseOf(tod),
      saturation: opt(src.saturation),
      flight: (() => { const f = safe(() => src.flight?.(), undefined); return f ? `${f.gliding ? 'gliding' : f.phase ? `flight: ${f.phase}` : 'on the ground'}, ${f.rockets} rocket${f.rockets === 1 ? '' : 's'}` : null; })(),
      milk: opt(src.milk),
      rockets: opt(src.rockets),
      elytra: opt(src.elytra),
      weather: opt(src.weather),
      day: opt(src.day),
      deaths: typeof deaths?.deaths === 'number' ? deaths.deaths : null,
      lastDeath: ld ? { cause: ld.cause, ts: ld.ts, messages: ld.messages.slice(0, 3) } : null,
    },
    inventory: inv ? safe(() => buildInventory(inv), null) : null,
    icons: safe(() => src.icons?.() ?? false, false),
    job: user ? { name: user.name, state: user.state, line: user.line, etaS: user.etaS } : null,
    combat: opt(src.combat),
    memory: opt(src.memory),
    planner: opt(src.planner),
    conn: opt(src.conn),
    link: panelLink(safe(() => src.link?.() ?? { state: safe(src.connState, 'unknown') }, { state: safe(src.connState, 'unknown') }), now),
    away: opt(src.away),
    brake: opt(src.brake),
    danger: opt(src.danger),
    settings: settings ? SETTING_KEYS.map((k) => safe(() => settingRow(k, settings), undefined)).filter((r): r is PanelSetting => r !== undefined) : [],
    logs: safe(src.logs, []),
    chat: safe(src.chat, []),
    commands: safe(src.commands, []),
    quick: QUICK_COMMANDS,
  };
}

// ---- the page's poll (GET /api/state?lite=1) ----------------------------------------------

/** The state without what never changes while the bot runs (setting descriptions, defaults, ranges; the command names; the quick buttons): the page has those from its first render. */
export type PanelStateLite = Omit<PanelState, 'settings' | 'commands' | 'quick' | 'chat'> & {
  lite: true;
  settings: Pick<PanelSetting, 'key' | 'value' | 'source'>[];
  /** The bot chat the viewer reads (the page's first paint, its poll); absent on the stream, whose chat topic carries it. */
  chat?: PanelChatLine[];
};

export function liteState(s: PanelState): PanelStateLite {
  const { settings, commands: _c, quick: _q, ...rest } = s;
  return { ...rest, lite: true, settings: settings.map((r) => ({ key: r.key, value: r.value, source: r.source })) };
}

// ---- the Help tab (GET /api/help, fetched once when the tab is opened; docs/ux.md) --------

export interface PanelHelpCommand {
  name: string;
  tier: string;
  group: string;
  syntax: string;
  help: string;
  example: string;
  auto: string;
}

export interface PanelHelp {
  commands: PanelHelpCommand[];
  settings: { key: string; group: string; value: string; default: string; description: string }[];
  modes: { name: string; values: Record<string, string> }[];
  /** The mode the settings match now (`careful`, ..., `custom (...)`). */
  mode: string;
}

export interface PanelHelpSource {
  commands: () => readonly CommandInfo[];
  settings?: { get<K extends SettingKey>(key: K): SettingValue<K> } | undefined;
}

/** The command registry (front door first, then by group), the settings by group and the modes. */
export function buildPanelHelp(src: PanelHelpSource): PanelHelp {
  const order = (g: string): number => GROUP_ORDER.indexOf(g as (typeof GROUP_ORDER)[number]);
  const commands = [...src.commands()]
    .sort((a, b) => (a.tier === b.tier ? order(a.group) - order(b.group) || a.name.localeCompare(b.name) : a.tier === 'front' ? -1 : 1))
    .map((c) => ({ name: c.name, tier: c.tier, group: c.group, syntax: c.syntax === c.phrase ? '' : c.syntax, help: c.phrase, example: c.example ?? `!${c.name}`, auto: c.auto ?? '' }));
  const s = src.settings;
  const settings = settingGroups().flatMap(([group, keys]) =>
    keys.map((k) => ({ key: k, group, value: s ? formatSettingValue(k, s.get(k)) : '', default: formatSettingValue(k, SETTING_DEFS[k].default), description: SETTING_DEFS[k].description })),
  );
  const modes = MODE_NAMES.map((m) => {
    const v = modeValues(m);
    return { name: m, values: Object.fromEntries(MODE_KEYS.map((k) => [k, formatSettingValue(k, v[k])])) };
  });
  return { commands, settings, modes, mode: s ? modeLine(s) : 'unknown' };
}
