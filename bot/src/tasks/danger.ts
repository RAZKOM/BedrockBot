// The danger alert (docs/survival.md "When the bot is in danger", docs/dev/away.md "Alert rules"): the bot tells the
// owners when its life is at risk and nobody may be watching. It only says; what it does about it (eating, going home)
// is the survival kit's and the jobs' own.
//
//   in danger   for DANGER_HOLD_MS (a minute) without a break:
//               - starving: food 0 and nothing carried it may eat (skills/survival/eat.ts chooseFood), or
//               - critical health: health at HEALTH_CRITICAL (6) or less (chat/vitals.ts)
//   the episode one line when it starts, the same again every DANGER_REPEAT_MS (30 min) while it lasts, and one line
//               when both have been clear for DANGER_HOLD_MS. A death ends it without a line (the death has its note).
//               While the bot is not spawned nothing is known: a start or an end then needs a whole minute seen again.
//   the line    a whisper to each owner in the game at the quiet level (an alert, chat-style.md "Levels and channels"),
//               the public chat only while no owner is in the game; and the events
//               life.danger (an alert: a note on the panel's pages and Discord, the panel's alert slot) and
//               life.recovered (the "over" note).
import { foodLow, HEALTH_CRITICAL, vitalsOf, type Vitals } from '../chat/vitals.ts';
import type { Chat } from '../chat/chat.ts';
import { whereText } from '../chat/commands.ts';
import type { LineTag } from '../chat/levels.ts';
import { inScope, newScope } from '../chat/scope.ts';
import type { Vec3 } from '../connection/types.ts';
import { events as defaultBus, type EventBus } from '../events/bus.ts';
import { OnlinePlayers } from '../health/notify/discord-people.ts';
import { silentLogger, type Logger } from '../log.ts';
import { chooseFood } from '../skills/survival/eat.ts';
import type { ItemStack } from '../world/types.ts';
import type { CommandDeps } from './process/deps.ts';

import { plural } from '../chat/style.ts';
/** How long a danger lasts before it is said, and how long it is gone before "over" is said. */
export const DANGER_HOLD_MS = 60_000;
/** While it lasts, the line again this often. */
export const DANGER_REPEAT_MS = 30 * 60_000;
/** How often the bars are read. */
export const DANGER_TICK_MS = 1000;

/** One reading of the bars; undefined from `read` while the bot is not spawned. */
export interface DangerReading {
  health: number | null | undefined;
  food: number | null | undefined;
  dead: boolean;
  /** Something carried it may eat now (canEatNow); undefined: not known (then never "nothing to eat"). */
  canEat: boolean | undefined;
}

export interface DangerPorts {
  read(): DangerReading | undefined;
  /** Where it is in words (`at home`, `300 blocks from home`; dangerWhere), when known. */
  where?(): string | undefined;
  /** A home is set (`!home go` can send it there). */
  hasHome?(): boolean;
  /** One line to the owners in the game (tellOwners). */
  say(line: string): void;
  /** The command prefix (`!`). */
  prefix?: string;
  bus?: Pick<EventBus, 'emit'>;
  /** Wall-clock ms (the panel shows `since`). */
  now?: () => number;
  log?: Logger;
}

export type DangerWhy = 'starving' | 'health' | 'both';

/** The episode the panel's alert slot shows. */
export interface DangerView {
  why: DangerWhy;
  text: string;
  /** When the danger began (wall-clock ms). */
  since: number;
}

/** Something carried it may eat now, by the eater's own rule (inventory slots 0..35). */
export function canEatNow(slots: readonly (ItemStack | null | undefined)[] | undefined, health: number, food: number): boolean | undefined {
  if (!slots) return undefined;
  return chooseFood(slots, { health, food }) !== undefined;
}

/** `5 min`, `1 h 30 min`. */
export function minutesText(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/** The line said when a danger starts (and again while it lasts, with `forMs`). */
export function dangerLine(why: DangerWhy, v: Vitals, o: { where?: string | undefined; hasHome?: boolean | undefined; prefix?: string | undefined; forMs?: number | undefined }): string {
  const p = o.prefix ?? '!';
  const what =
    why === 'both'
      ? `I'm starving with nothing to eat and my health is low (${v.health ?? '?'} of 20)`
      : why === 'starving'
        ? `I'm starving with nothing to eat (health ${v.health ?? '?'} of 20)`
        : `my health has stayed low: ${v.line}`;
  const head = o.forMs !== undefined ? `still in danger after ${minutesText(o.forMs)}: ` : '';
  const at = o.where ? `, ${o.where}` : '';
  // never a promise of what the bot will do by itself: only what the owner can do
  const help = why === 'health' && !v.noFood && !foodLow(v) ? 'come and help' : 'bring me food';
  const way = o.hasHome && o.where !== AT_HOME ? `${p}home go sends me home` : `${p}come brings me to you`;
  return `${head}${what}${at}: ${help}, or ${way}`;
}

/** Where the bot is when it stands within the home radius. */
export const AT_HOME = 'at home';

/**
 * Where the bot is, for the danger line: `at home` within `radius` blocks of home (horizontal, the radius of the chests
 * at home: homeChestRadius), else `300 blocks from home`; without a home, or in another dimension, `fallback` (a near
 * waypoint or the coordinates, commands.ts whereText).
 */
export function dangerWhere(o: { pos?: Vec3 | undefined; dimension?: number | undefined; home?: Vec3 | undefined; radius: number; fallback?: string | undefined }): string | undefined {
  if (!o.pos || !o.home || (o.dimension ?? 0) !== 0) return o.fallback;
  const d = Math.hypot(o.pos.x - (o.home.x + 0.5), o.pos.z - (o.home.z + 0.5));
  return d <= o.radius ? AT_HOME : `${plural(Math.round(d), 'block')} from home`;
}

/** The game copy's level: an alert (shown at every level but off), sent before any reply (decision 0164); the danger line and "out of danger" alike, and the job lines to the owners (tellOwners with its own topic). */
export const DANGER_TAG: LineTag = { level: 'quiet', topic: 'danger', priority: 'alert' };

/**
 * The game copy of a danger line: a whisper to each owner in the game (by name; an owner known by XUID alone cannot be
 * whispered to), kept for a free slot as an end line is; the public chat only while no owner is in the game. A whisper
 * the server refuses is not said in the chat instead (the panel and Discord have the note). Returns the owners whispered.
 * `o.topic`: the lines' topic (default `danger`); `o.skip`: owners who already got the line (lower case: not whispered
 * again); `o.noChat`: the public chat already has it (not said there again).
 */
export function tellOwners(chat: Pick<Chat, 'sayKept' | 'roleOf'>, online: readonly string[], line: string, now: number = Date.now(), o: { topic?: string; skip?: ReadonlySet<string>; noChat?: boolean } = {}): string[] {
  const topic = o.topic ?? 'danger';
  const owners = online.filter((name) => chat.roleOf({ kind: 'player', name, xuid: '' }) === 'owner');
  if (owners.length === 0) {
    if (!o.noChat) chat.sayKept(line, { ...DANGER_TAG, topic });
    return [];
  }
  const to = owners.filter((name) => !o.skip?.has(name.toLowerCase()));
  for (const name of to) inScope(newScope('chat', `(${topic})`, now, { kind: 'player', name }), () => chat.sayKept(line, { ...DANGER_TAG, topic, to: 'asker' }));
  return to;
}

/** The players in the game, one list a connection (a task built again keeps the list read since the connection began). */
const onlineByConn = new WeakMap<object, OnlinePlayers>();
export function onlineOf(conn: ConstructorParameters<typeof OnlinePlayers>[0]): OnlinePlayers {
  let o = onlineByConn.get(conn);
  if (!o) onlineByConn.set(conn, (o = new OnlinePlayers(conn)));
  return o;
}

export class DangerWatch {
  private readonly p: DangerPorts;
  private readonly bus: Pick<EventBus, 'emit'>;
  private readonly now: () => number;
  private readonly log: Logger;
  private lowSince: number | undefined;
  private starveSince: number | undefined;
  private clearSince: number | undefined;
  private ep: { since: number; said: number; why: DangerWhy; text: string } | undefined;
  private timer: NodeJS.Timeout | undefined;
  readonly stats = { episodes: 0, said: 0, over: 0 };

  constructor(p: DangerPorts) {
    this.p = p;
    this.bus = p.bus ?? defaultBus;
    this.now = p.now ?? Date.now;
    this.log = p.log ?? silentLogger;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), DANGER_TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The episode now (the panel's alert slot), undefined while the bot is fine. */
  current(): DangerView | undefined {
    return this.ep ? { why: this.ep.why, text: this.ep.text, since: this.ep.since } : undefined;
  }

  tick(now = this.now()): void {
    const r = this.p.read();
    if (!r) {
      // not spawned: nothing is known, so a start or an end needs a whole minute seen again (an episode stays open)
      this.lowSince = this.starveSince = this.clearSince = undefined;
      return;
    }
    if (r.dead) {
      if (this.ep) this.log.info(`danger: ended by a death after ${minutesText(now - this.ep.since)}`);
      this.ep = undefined;
      this.lowSince = this.starveSince = this.clearSince = undefined;
      return;
    }
    const v = vitalsOf(r);
    const low = v.health !== null && v.health <= HEALTH_CRITICAL;
    const starving = v.foodWord === 'starving' && r.canEat === false;
    this.lowSince = low ? (this.lowSince ?? now) : undefined;
    this.starveSince = starving ? (this.starveSince ?? now) : undefined;
    const lowHeld = this.lowSince !== undefined && now - this.lowSince >= DANGER_HOLD_MS;
    const starveHeld = this.starveSince !== undefined && now - this.starveSince >= DANGER_HOLD_MS;
    if (!this.ep) {
      if (!lowHeld && !starveHeld) return;
      // one held for the minute, the other true now too (it began a moment later): both are said
      const why: DangerWhy = low && starving ? 'both' : starveHeld ? 'starving' : 'health';
      const since = Math.min(lowHeld ? this.lowSince! : now, starveHeld ? this.starveSince! : now);
      this.stats.episodes++;
      this.ep = { since, said: now, why, text: '' };
      this.announce(why, v, now, false);
      return;
    }
    if (low || starving) {
      this.clearSince = undefined;
      const why: DangerWhy = low && starving ? 'both' : starving ? 'starving' : 'health';
      this.ep.why = why;
      if (now - this.ep.said >= DANGER_REPEAT_MS) {
        this.ep.said = now;
        this.announce(why, v, now, true);
      }
      return;
    }
    this.clearSince ??= now;
    if (now - this.clearSince < DANGER_HOLD_MS) return;
    const after = now - this.ep.since;
    this.ep = undefined;
    this.clearSince = undefined;
    this.stats.over++;
    const text = `out of danger after ${minutesText(after)}: ${v.line}`;
    this.p.say(text);
    this.bus.emit('life.recovered', { health: v.health ?? 0, food: v.food ?? 0, afterS: Math.round(after / 1000), text });
    this.log.info(`danger: ${text}`);
  }

  private announce(why: DangerWhy, v: Vitals, now: number, again: boolean): void {
    const ep = this.ep!;
    const text = dangerLine(why, v, { where: this.p.where?.(), hasHome: this.p.hasHome?.(), prefix: this.p.prefix, forMs: again ? now - ep.since : undefined });
    ep.text = text;
    this.stats.said++;
    this.p.say(text);
    this.bus.emit('life.danger', { why, health: v.health ?? 0, food: v.food ?? 0, sinceS: Math.round((now - ep.since) / 1000), again, text });
    this.log.warn(`danger: ${text}`);
  }
}

const watches = new WeakMap<object, DangerWatch>();

/** The task's danger watch (the panel's alert slot reads it). */
export function dangerOf(task: object): DangerWatch | undefined {
  return watches.get(task);
}

/** The task's danger watch: on the movement stack only (it reads the world's bars and inventory). */
export function registerDanger(d: CommandDeps): DangerWatch | undefined {
  const world = d.world;
  if (!world) return undefined;
  const online = onlineOf(d.conn);
  const watch = new DangerWatch({
    read: () => {
      if (d.conn.state !== 'spawned') return undefined;
      const { health, food } = world.self;
      return { health, food, dead: !(d.task.alive?.() ?? true), canEat: canEatNow(world.inventory.slots, health, food) };
    },
    where: () =>
      dangerWhere({ pos: d.position(), dimension: world.self.dimension, home: d.task.home?.get(), radius: d.settings.get('homeChestRadius'), fallback: whereText(d.task.statusNow?.()?.where) }),
    hasHome: () => d.task.home?.get() !== undefined,
    say: (m) => {
      const to = tellOwners(d.chat, online.names(), m);
      d.log.info(`danger: the line went ${to.length ? `as a whisper to ${to.join(', ')}` : 'to the chat (no owner in the game)'}`);
    },
    prefix: d.chat.prefix,
    log: d.log,
  });
  watches.set(d.task, watch);
  watch.start();
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    watch.stop();
    watches.delete(d.task);
    stop();
  };
  return watch;
}
