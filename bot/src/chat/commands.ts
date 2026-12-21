// Built-in chat commands: !status !pos !quit !help.
import type { Connection } from '../connection/connection.ts';
import { formatDuration, type Metrics } from '../connection/metrics.ts';
import type { Vec3 } from '../connection/types.ts';
import type { Chat, Sender } from './chat.ts';
import { senderLabel } from './chat.ts';
import { describeSetting, formatSettingValue, SETTING_KEYS, SettingError, settingKey } from '../config/settings.ts';
import { isOwnerSetting, seesSetting } from './roles.ts'; // an owner's settings (decision 0155 "Addendum: whose replies")
import type { CommandDeps } from '../tasks/process/deps.ts';
import { FIRST_SETTINGS, type HelpSettings } from './help.ts';
import { richSettings } from './help-rich.ts'; // chat style (docs/chat-style.md)
import { commandRequestPacket } from './route.ts';
import type { TagLike } from '../core/levels.ts'; // a line's level (decision 0151)
import { foodLow, healthLow, vitalsOf } from './vitals.ts'; // health and food in words (docs/survival.md)
import { WOOD_KINDS, woodKindOf } from '../skills/items/catalog.ts'; // Track RF11: `!gather n more oak`
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines
import { ruleTagShort } from '../skills/nav/reach.ts'; // Track RF56: `!home go`'s why in RF55's words

export { commandRequestPacket }; // kept for the importers that knew it from here

export interface BuiltinDeps {
  conn: Connection;
  metrics: Metrics;
  /** The bot's feet position, when known. */
  position: () => Vec3 | undefined;
  /** Graceful shutdown (disconnect, exit 0). Called after the goodbye reply had time to go out. */
  quit: (by: Sender) => void;
  /** Extra `key value` parts for !status (e.g. task name, nudges). */
  extraStatus?: () => Record<string, string | number>;
  /** Extra reply lines after the !status line (the process stack). */
  extraLines?: () => string[];
  /** What `!status` tells a newcomer (statusNowLines); undefined: the detail lines, as `!status all`. */
  now?: () => StatusNow | undefined;
  /** Delay between the !quit reply and quit(), so the reply is flushed (> 1 tick). Default 300 ms. */
  quitDelayMs?: number;
}

export function formatPos(p: Vec3 | undefined): string {
  return p ? `${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)}` : 'unknown';
}

export interface StatusParts {
  uptimeS: number;
  sessionS: number | undefined;
  reconnects: number;
  kicks: number;
  position: Vec3 | undefined;
  gameVersion: string;
  tick: bigint | number;
  extra?: Record<string, string | number>;
}

/** One-line status, e.g. `status: up 1h02m, session 12m03s, reconnects 1, kicks 0, pos 0.50 -60.00 0.50, version 1.26.51, tick 14460`. */
export function formatStatus(s: StatusParts): string {
  const parts = [
    `up ${formatDuration(s.uptimeS)}`,
    `session ${s.sessionS === undefined ? '-' : formatDuration(s.sessionS)}`,
    `reconnects ${s.reconnects}`,
    `kicks ${s.kicks}`,
    `pos ${formatPos(s.position)}`,
    `version ${s.gameVersion}`,
    `tick ${s.tick}`,
  ];
  for (const [k, v] of Object.entries(s.extra ?? {})) parts.push(`${k} ${v}`);
  return `status: ${parts.join(', ')}`;
}

/** What `!status` tells a newcomer (statusNowLines): read live by the task that walks (commands-nav.ts nowFacts). */
export interface StatusNow {
  /** The job or behaviour in control: its line and who asked for it (a name, `console`, `the panel`, ...; undefined: by itself). */
  doing?: { line: string; by?: string | undefined; byItself?: boolean } | undefined;
  /** The commands are held by `!pause`. */
  held?: boolean;
  /** What comes next: the first queued command (or a paused job), and how many more wait. */
  next?: { what: string; more: number } | undefined;
  health?: number | undefined;
  food?: number | undefined;
  /** Something carried it may eat now (absent: not known); false with food low adds `nothing to eat`, as `!health` says. */
  canEat?: boolean | undefined;
  /** The waypoint near the feet (within NEAR_WAYPOINT) and how far, else the feet; the dimension when not the overworld. */
  where?: { waypoint?: string; dist?: number; pos?: Vec3; dimension?: string } | undefined;
}

/**
 * `!status` for a newcomer: one or two lines, what the bot does and for whom, what is next, health when hurt and food
 * when hungry (in the words of `!health`, chat/vitals.ts), where it is (a near waypoint by name and distance, else
 * coordinates). `!status all` keeps the old detail lines.
 */
export function statusNowLines(s: StatusNow, prefix = '!'): string[] {
  const d = s.doing;
  const who = d?.byItself ? ' (by itself)' : d?.by ? ` for ${d.by}` : '';
  const first = [`doing: ${d ? `${d.line}${who}` : 'nothing'}${s.held ? ` (held by ${prefix}pause: ${prefix}resume)` : ''}`];
  if (s.next) first.push(`next: ${s.next.what}${s.next.more > 0 ? ` (+${s.next.more} more)` : ''}`);
  const second: string[] = [];
  const at = whereText(s.where);
  if (at) second.push(at);
  const v = vitalsOf({ health: s.health, food: s.food, canEat: s.canEat }); // the same call as !health
  const low: string[] = [];
  if (v.health !== null && healthLow(v)) low.push(`health ${v.health} of 20 (${v.healthWord})`);
  if (v.food !== null && foodLow(v)) low.push(`food ${v.food} of 20 (${v.foodWord}${v.noFood ? ', nothing to eat' : ''})`);
  if (low.length) second.push(low.join(', '));
  second.push(`${prefix}status all: details`);
  return [first.join('; '), second.join('; ')];
}

/** Where the bot is in words: `at home`, `near home (12 blocks)`, `at 10 64 -4 in nether`; undefined when not known. */
export function whereText(w: StatusNow['where']): string | undefined {
  if (!w) return undefined;
  const dim = w.dimension ? ` in ${w.dimension}` : '';
  if (w.waypoint !== undefined && w.dist !== undefined) return w.dist <= 3 ? `at ${w.waypoint}${dim}` : `near ${w.waypoint}${dim} (${Math.round(w.dist)} blocks)`;
  return w.pos ? `at ${Math.floor(w.pos.x)} ${Math.floor(w.pos.y)} ${Math.floor(w.pos.z)}${dim}` : undefined;
}

export function registerBuiltinCommands(chat: Chat, deps: BuiltinDeps): void {
  const { conn, metrics } = deps;
  chat.register({
    name: 'status',
    help: '[all] (what I am doing and what is next; all: the details)',
    tier: 'front', group: 'info', example: '!status',
    run: ({ reply, args }) => {
      // a newcomer's two lines when the task can tell them (it walks); `!status all` and other tasks: the details
      const now = (args[0] ?? '').toLowerCase() === 'all' ? undefined : deps.now?.();
      if (now) {
        for (const line of statusNowLines(now, chat.prefix)) reply(line, 'quiet');
        return;
      }
      const snap = metrics.snapshot();
      reply(
        formatStatus({
          uptimeS: snap.uptimeS,
          sessionS: snap.session?.uptimeS,
          reconnects: snap.reconnects,
          kicks: snap.kicks.total,
          position: deps.position(),
          gameVersion: conn.gameVersion,
          tick: conn.tick,
          extra: deps.extraStatus?.(),
        }),
      );
      for (const line of deps.extraLines?.() ?? []) reply(line); // process stack
    },
  });
  chat.register({
    name: 'pos',
    help: '(feet position)',
    group: 'info', example: '!pos',
    run: ({ reply }) => {
      reply(`pos ${formatPos(deps.position())}`);
    },
  });
  chat.register({
    name: 'quit',
    help: '(disconnect and exit)',
    group: 'control', example: '!quit',
    run: ({ reply, sender }) => {
      reply(`bye (quit by ${senderLabel(sender)})`);
      setTimeout(() => { deps.quit(sender); }, deps.quitDelayMs ?? 300);
    },
  });
  chat.register({
    name: 'help',
    help: '[all | settings | <command>] (this list; all: every command)',
    tier: 'front', group: 'info', example: '!help get',
    run: ({ reply, args, role }) => {
      for (const line of chat.helpReplies(args, role)) reply(line); // help.ts
    },
  });
}

// ---- Phase 5 hardening commands: !health !shelter !home ----------

export interface HardeningDeps {
  /** Health, food, deaths and the last death cause for !health; `canEat`: something carried it may eat now (absent: not known). */
  health: () => { health: number | null; food?: number | null | undefined; deaths: number; dead: boolean; lastCause?: string | null; canEat?: boolean | undefined };
  /** Night safety; undefined when the task cannot walk (no movement stack). */
  shelter?: {
    get(): Vec3 | undefined;
    set(p: Vec3 | undefined): void;
    /** Short state, e.g. `sheltered`, `day`, `unreachable`. */
    state(): string;
  };
  /** Home point (return after respawn / at dawn); undefined when the task cannot walk. */
  home?: {
    get(): Vec3 | undefined;
    set(p: Vec3 | undefined): void;
    /** Walk home now (`!home go`); Track RF56: a failed walk's why (the navigator's explain: `cause`, `note`). */
    go?(): Promise<{ ok: boolean; reason?: string; cause?: string; note?: string }>;
  };
  /** Walk to a feet block now (`!goto x y z`); undefined when the task cannot walk. */
  goto?: (p: Vec3) => Promise<{ ok: boolean; reason?: string }>;
  /** Current feet position (for `set`). */
  position: () => Vec3 | undefined;
}

/** Parse `x y z` into a feet block, or undefined. */
function parseBlock(args: string[]): Vec3 | undefined {
  if (args.length !== 3) return undefined;
  const n = args.map(Number);
  if (!n.every((v) => Number.isFinite(v))) return undefined;
  return { x: Math.floor(n[0]!), y: Math.floor(n[1]!), z: Math.floor(n[2]!) };
}

function blockOf(p: Vec3): Vec3 {
  return { x: Math.floor(p.x), y: Math.floor(p.y + 1e-6), z: Math.floor(p.z) };
}

function fmtBlock(p: Vec3 | undefined): string {
  return p ? `${p.x} ${p.y} ${p.z}` : 'none';
}

/** Parse `set`, `set x y z`, `clear` arguments for !shelter / !home. */
function pointCommand(name: string, target: NonNullable<HardeningDeps['home']>, position: () => Vec3 | undefined, extra?: () => string) {
  return ({ reply, args }: { reply: (m: string, tag?: TagLike) => void; args: string[] }) => {
    const [sub, ...rest] = args;
    if (sub === undefined || sub === 'show') {
      reply(`${name} ${fmtBlock(target.get())}${extra ? `, ${extra()}` : ''}${target.get() && target.go ? ` (!${name} go walks there)` : ''}`);
      return;
    }
    if (sub === 'clear') {
      target.set(undefined);
      reply(`${name} cleared`);
      return;
    }
    if (sub === 'go') {
      const p = target.get();
      if (!p) {
        reply(`${name} is not set`);
        return;
      }
      if (!target.go) {
        reply(`${name} go is not available`);
        return;
      }
      reply(`walking to ${name} ${fmtBlock(p)}`);
      void target.go().then((r) => {
        // interrupted (a newer command, !stop, a death) stays quiet: the newer command's reply or the death line says so
        if (r.ok) reply(`arrived at ${name}`, END_LINE);
        else if (r.reason !== 'interrupted') {
          // Track RF56: why, in RF55's words as `!goto` says them (Realm check 53: `home: unreachable` in 6 ticks, no why,
          // the bot in a pit inside the base): `home: unreachable (no digging in the base (protectRadius))`, the game
          // chat's end line short `home: unreachable (no digging in the base)`
          const rules = ruleTagShort(r.cause);
          const reason = r.reason ?? 'failed';
          reply(`${name}: ${reason}${r.note ? ` (${r.note})` : ''}`, rules ? { ...END_LINE, end: `${name}: ${reason} (${rules})` } : END_LINE);
        }
      });
      return;
    }
    if (sub === 'set') {
      let p: Vec3 | undefined;
      if (rest.length === 3) {
        const n = rest.map(Number);
        if (n.every((v) => Number.isFinite(v))) p = { x: Math.floor(n[0]!), y: Math.floor(n[1]!), z: Math.floor(n[2]!) };
      } else {
        const here = position();
        if (here) p = blockOf(here);
      }
      if (!p) {
        reply(`usage: !${name} set [x y z] | clear (position unknown)`);
        return;
      }
      target.set(p);
      reply(`${name} set to ${fmtBlock(p)}`);
      return;
    }
    reply(`usage: !${name} [show] | set [x y z] | go | clear`);
  };
}

export function registerHardeningCommands(chat: Chat, deps: HardeningDeps): void {
  chat.register({
    name: 'health',
    help: '(health and food in words, deaths, last death cause)',
    group: 'info', example: '!health',
    run: ({ reply }) => {
      const h = deps.health();
      // chat/vitals.ts: the rounding and the words of !status, the panel and the danger alert
      const v = vitalsOf({ health: h.health, food: h.food, dead: h.dead, canEat: h.canEat });
      const cause = h.lastCause ? h.lastCause.replace(/^death\.attack\./, '') : undefined;
      reply(`${v.line}; deaths ${h.deaths}${cause ? ` (last: ${cause})` : ''}`);
    },
  });
  const shelter = deps.shelter;
  chat.register({
    name: 'shelter',
    help: '[show] | set [x y z] | clear (night shelter)',
    group: 'home', example: '!shelter set', auto: 'with a shelter set it walks there at dusk and waits out the night inside',
    run: shelter
      ? pointCommand('shelter', shelter, deps.position, () => `state ${shelter.state()}`)
      : ({ reply }) => {
          reply('shelter needs a task that can walk (start with --walk, --shelter or --target realm)');
        },
  });
  const gotoFn = deps.goto;
  chat.register({
    name: 'goto',
    help: 'x y z (walk to a feet block now)',
    group: 'go', example: '!goto 10 -60 20',
    run: gotoFn
      ? ({ reply, args }) => {
          const p = parseBlock(args);
          if (!p) {
            reply('usage: !goto x y z');
            return;
          }
          reply(`walking to ${fmtBlock(p)}`);
          void gotoFn(p).then((r) => {
            reply(r.ok ? `arrived at ${fmtBlock(p)}` : `goto: ${r.reason ?? 'failed'}`, END_LINE);
          });
        }
      : ({ reply }) => {
          reply('goto needs a task that can walk (start with --walk, --home or --target realm)');
        },
  });
  const home = deps.home;
  chat.register({
    name: 'home',
    help: '[show] | set [x y z] | go | clear (home point; go walks there)',
    tier: 'front', group: 'home', example: '!home set', auto: 'it walks home after a respawn, at dawn and after a guard fight',
    run: home
      ? pointCommand('home', home, deps.position)
      : ({ reply }) => {
          reply('home needs a task that can walk (start with --walk, --home or --target realm)');
        },
  });
}

// A slash command sent as the bot (`command_request`) is built by route.ts commandRequestPacket (moved there
// with the tellraw route, which needs it too); `/tell` needs no operator rights on BDS (*unverified on a Realm*).

/** Whisper `message` to every named owner (XUID-only owners cannot be addressed by /tell). Returns the names. */
export function whisperOwners(conn: Pick<Connection, 'state' | 'queue'>, names: readonly string[], message: string): string[] {
  if (conn.state !== 'spawned') return [];
  const clean = message.replace(/[\r\n]+/g, ' ').slice(0, 200);
  for (const n of names) conn.queue('command_request', commandRequestPacket(`/tell "${n.replace(/"/g, '')}" ${clean}`));
  return [...names];
}

// ---- !gather (tasks/gatherWood.ts) ----------------------------------

export interface GatherCommandDeps {
  /**
   * Start (or restart) gathering `n` logs; `chest` overrides the configured chest; `more`: n more than are carried;
   * `kind` (Track RF11): only that wood kind counts (`oak`). Returns the reply.
   */
  start(n: number, chest: Vec3 | undefined, more?: boolean, kind?: string): string;
  /** Stop gathering. Returns the reply. */
  stop(): string;
  /** One-line gather status. */
  status(): string;
}

/** `!gather <n> [more] [<wood kind>] [x y z]` | `!gather stop` | `!gather` (status). */
export function registerGatherCommands(chat: Chat, deps: GatherCommandDeps): void {
  chat.register({
    name: 'gather',
    help: '<n> [more] [<wood kind>] [x y z] | stop (gather n logs into the chest, or until n are carried; more: n more than are carried; a kind such as oak: only its logs count)',
    group: 'work', example: '!gather 16', // !get wood runs it
    run: ({ args: typed, reply }) => {
      // Track RF57 (Realm check 53): the kind before the count (`!gather oak_log 32`, as `!get` takes it) is the same ask
      const args = typed.length >= 2 && !Number.isFinite(Number(typed[0])) && woodKindOf(typed[0]!) && Number.isInteger(Number(typed[1])) ? [typed[1]!, ...(typed[2]?.toLowerCase() === 'more' ? ['more'] : []), typed[0]!, ...typed.slice(typed[2]?.toLowerCase() === 'more' ? 3 : 2)] : typed;
      const [first, ...rest] = args;
      if (first === undefined || first === 'status') {
        reply(deps.status());
        return;
      }
      if (first === 'stop') {
        reply(deps.stop());
        return;
      }
      const usage = 'usage: !gather <n> [more] [<wood kind>] [x y z] | stop';
      const n = Number(first);
      if (!Number.isInteger(n) || n <= 0 || n > 100_000) {
        reply(usage);
        return;
      }
      // Track RF4: `more`: n logs more than are carried (what `!get` runs)
      const more = rest[0]?.toLowerCase() === 'more';
      let xyz = more ? rest.slice(1) : rest;
      // Track RF11: a wood kind (`oak`, `oak_log`: what `!get oak_log` runs): only its logs count
      const word = xyz[0];
      const kind = word !== undefined && !Number.isFinite(Number(word)) ? woodKindOf(word) : undefined;
      if (word !== undefined && !Number.isFinite(Number(word)) && !kind) {
        reply(`gather: no wood kind "${word}" (${WOOD_KINDS.join(', ')}); ${usage}`);
        return;
      }
      if (kind) xyz = xyz.slice(1);
      let chest: Vec3 | undefined;
      if (xyz.length > 0) {
        const c = xyz.map(Number);
        if (c.length !== 3 || c.some((v) => !Number.isFinite(v))) {
          reply(usage);
          return;
        }
        chest = { x: Math.floor(c[0]!), y: Math.floor(c[1]!), z: Math.floor(c[2]!) };
      }
      reply(kind ? deps.start(n, chest, more, kind) : more ? deps.start(n, chest, true) : deps.start(n, chest));
    },
  });
}

// ---- process manager and runtime settings (docs/processes.md) --------
//   !pause      hold the owner's commands (goto, follow, come, kill, gather); guard, flee and night keep running
//   !resume     release them (the newest continues where it was)
//   !set                       list every setting with its value
//   !set <key>                 one setting: value, bounds, default, description
//   !set <key> <value|default> validate, apply live, persist to settings.json
// (!stop is registered with the PvE commands, commands-pve.ts; it stops every command and what it
// pre-empted. The process stack is printed by !status as a second line.)

/** Split `parts` into reply lines of at most `max` characters (chat replies are cut at 256). */
export function chunkLine(prefix: string, parts: readonly string[], max = 240): string[] {
  const lines: string[] = [];
  let cur = prefix;
  for (const p of parts) {
    const add = cur === prefix ? p : `, ${p}`;
    if (cur.length + add.length > max && cur !== prefix) {
      lines.push(cur);
      cur = `${prefix}${p}`;
    } else {
      cur += add;
    }
  }
  if (cur !== prefix || lines.length === 0) lines.push(cur);
  return lines;
}

export function registerProcessCommands(deps: CommandDeps): void {
  const pm = deps.processes;
  if (!pm) {
    for (const name of ['pause', 'resume']) {
      deps.chat.register({
        name,
        help: '(needs walking)',
        run: ({ reply }) => {
          reply(deps.needsWalking(name));
        },
      });
    }
    return;
  }
  deps.chat.register({
    name: 'pause',
    help: '(hold the running command; guard and night keep running)',
    group: 'control', example: '!pause',
    run: ({ reply }) => {
      const lines = pm.userProcesses().map((p) => p.behaviour?.() ?? p.name);
      pm.hold();
      reply(lines.length ? `paused: ${lines.join(', ')} (!resume to continue)` : 'nothing to pause (commands given now wait for !resume)');
    },
  });
  deps.chat.register({
    name: 'resume',
    help: '(continue after !pause; after !stop, the chores and the walk home start again)',
    group: 'control', example: '!resume',
    run: ({ reply }) => {
      const was = pm.unhold();
      const a = pm.active;
      reply(was ? `resumed${a ? `: ${a.behaviour?.() ?? a.name}` : ''}` : 'nothing paused');
    },
  });
}

/**
 * a second line a setting's `!set <key>` and `!set <key> <value>` replies add, when there is one (notifyDiscord
 * with no webhook URL set). Keyed by setting; the panel registers its own (health/panel/index.ts).
 */
export const settingNotes = new Map<string, () => string | undefined>();
const settingNote = (key: string): string | undefined => {
  try {
    return settingNotes.get(key)?.();
  } catch {
    return undefined;
  }
};

export function registerSettingsCommands(deps: CommandDeps): void {
  const s = deps.settings;
  deps.chat.register({
    name: 'set',
    help: '[all | <key> [<value>|default]] (runtime settings; no args: the ones you may want to change; all: every one)',
    group: 'control', example: '!set fleeHealth 10',
    run: ({ reply: say, args, role }) => {
      const [name, ...rest] = args;
      // an owner's setting (roles.ts OWNER_SETTINGS: ids, gamertags) is answered to its asker alone and listed for an owner alone
      const reply = (m: string): void => (name && isOwnerSetting(name) ? say(m, { level: 'normal', to: 'own' }) : say(m));
      const shows = (k: string): boolean => role === undefined || seesSetting(role, k); // no role: the bot's own callers (the dispatch always names one)
      // no args: the settings an owner may want to change (help.ts FIRST_SETTINGS); `all`: every setting
      const all = name?.toLowerCase() === 'all' && rest.length === 0;
      if (name === undefined || all) {
        const mode = deps.chat.styleMode();
        if (mode.lines) {
          // chatLines on: grouped, one heading per group (the same Doc as `!help settings`)
          const modeLine = deps.chat.helpSettings?.mode;
          const hs: HelpSettings = { get: (k) => s.get(k), shows, ...(modeLine ? { mode: modeLine } : {}) };
          for (const m of richSettings(hs, { prefix: deps.chat.prefix, mode }, all)) reply(m);
          return;
        }
        const p = deps.chat.prefix;
        const keys = (all ? SETTING_KEYS : FIRST_SETTINGS).filter(shows);
        const lines = chunkLine(all ? 'settings: ' : 'settings you may want to change: ', keys.map((k) => `${k} ${formatSettingValue(k, s.get(k))}`));
        if (!all) lines.push(`${p}set <key> explains one, ${p}set <key> <value> changes it, ${p}set all lists all ${SETTING_KEYS.length}`);
        for (const line of lines) reply(line);
        return;
      }
      const key = settingKey(name);
      if (!key) {
        reply(`unknown setting ${name}; !set lists them`);
        return;
      }
      if (rest.length === 0) {
        reply(describeSetting(key, s.get(key)));
        const n = settingNote(key);
        if (n) reply(n);
        return;
      }
      const old = s.get(key);
      try {
        const v = rest.length === 1 && rest[0]!.toLowerCase() === 'default' ? s.reset(key) : s.set(key, rest.join(' '));
        reply(`${key} = ${formatSettingValue(key, v)} (was ${formatSettingValue(key, old)})${s.file ? '' : ', not saved (no settings file)'}`);
        const n = settingNote(key);
        if (n) reply(n);
      } catch (e) {
        reply(e instanceof SettingError ? e.message : `!set failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  });
}
