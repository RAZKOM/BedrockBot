// The brake (decision 0152, docs/queue.md "The brake"): after repeated trouble the bot stops working until the owner
// has looked. It trips on
//   - BRAKE_DEATHS deaths within BRAKE_DEATHS_MS (3 in 30 min),
//   - BRAKE_FAILS queued jobs in a row that failed or ended partly done (3; a done job sets the count back, a cancelled
//     or skipped one leaves it; one the brake or a restart ended does not count),
//   - BRAKE_RECONNECTS reconnects within BRAKE_RECONNECTS_MS (6 in 10 min).
// Tripped, it ends the running queued job (failed, ended by the brake), stops every command the same way, holds the
// chores, walks home when it can, says so once in chat and records `brake.tripped` (an alert: a panel note, Discord).
// The queue starts nothing while it is on; survival runs on (eating, the flee, the mob reflex, the night shelter, the
// food stock). A command the owner types still runs. `!brake` shows it, `!brake release` (owners: every command is
// theirs) lets the bot work again; turning the `brake` setting off releases it too. The state is kept next to the
// queue file (`<server>.brake.json`), so a restart keeps the brake on.
//
//   const b = new Brake(ports, loadBrakeFile(file));
//   events.subscribe((e) => b.onEvent(e));   // counts and trips
//   b.start();                               // after a restart with the brake on: the chores held again
//   b.release('owner', 'Steve');             // `!brake release`
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { events } from '../events/bus.ts';
import { clipText, durationText, type BotEvent } from '../events/registry.ts';
import { silentLogger, type Logger } from '../log.ts';
import { senderLabel } from '../chat/chat.ts';
import type { CommandDeps } from './process/deps.ts';
import type { JobQueue } from './queue.ts';
import { plural } from '../chat/style.ts';

export const BRAKE_DEATHS = 3;
export const BRAKE_DEATHS_MS = 30 * 60_000;
export const BRAKE_FAILS = 3;
export const BRAKE_RECONNECTS = 6;
export const BRAKE_RECONNECTS_MS = 10 * 60_000;

export type BrakeTrigger = 'deaths' | 'failures' | 'reconnects';

/** What the file keeps. */
export interface BrakeData {
  v: 1;
  on: boolean;
  trigger?: BrakeTrigger | undefined;
  why?: string | undefined;
  /** When it tripped (wall-clock ms). */
  since?: number | undefined;
  /** The deaths and reconnects in their windows (wall-clock ms). */
  deaths: number[];
  reconnects: number[];
  /** Queued jobs in a row that ended short, the last few of them (`#4 !mine coal 8`). */
  streak: number;
  fails: string[];
}

export interface BrakePorts {
  /** The `brake` setting. */
  enabled(): boolean;
  /** Stop the work: the running queued job and every command (failed, ended by the brake). Returns what was stopped. */
  stopWork(why: string): string[];
  /** Hold the chores (why), or let them go (undefined). */
  holdChores(why: string | undefined): void;
  /** Walk home when there is a home. */
  goHome(): void;
  /** One line in chat. */
  say(m: string): void;
  save?(d: BrakeData): void;
  now?(): number;
  log?: Logger;
  /** Runs the trip's work after the event that tripped it (default a timer of 0: the bus calls its listeners in the emit). */
  defer?(fn: () => void): void;
}

const empty = (): BrakeData => ({ v: 1, on: false, deaths: [], reconnects: [], streak: 0, fails: [] });
const nums = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : []);
const TRIGGERS: readonly string[] = ['deaths', 'failures', 'reconnects'];

/** A file's data made whole (an old or hand-edited file). */
export function brakeData(d: Partial<BrakeData> | undefined): BrakeData {
  if (!d || typeof d !== 'object') return empty();
  const on = d.on === true;
  return {
    v: 1,
    on,
    ...(on && typeof d.trigger === 'string' && TRIGGERS.includes(d.trigger) ? { trigger: d.trigger } : {}),
    ...(on ? { why: typeof d.why === 'string' ? clipText(d.why) : 'it was on before the restart' } : {}),
    ...(on && typeof d.since === 'number' ? { since: d.since } : {}),
    deaths: nums(d.deaths),
    reconnects: nums(d.reconnects),
    streak: typeof d.streak === 'number' && d.streak > 0 ? Math.floor(d.streak) : 0,
    fails: Array.isArray(d.fails) ? d.fails.filter((x): x is string => typeof x === 'string').slice(-BRAKE_FAILS) : [],
  };
}

/** `12 min`, `45 s`. */
const span = (ms: number): string => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.max(1, Math.round(ms / 60_000))} min`);

export class Brake {
  private readonly p: BrakePorts;
  private readonly log: Logger;
  private d: BrakeData;

  constructor(p: BrakePorts, saved?: Partial<BrakeData>) {
    this.p = p;
    this.log = p.log ?? silentLogger;
    this.d = brakeData(saved);
  }

  private now(): number {
    return this.p.now?.() ?? Date.now();
  }

  get on(): boolean {
    return this.d.on;
  }

  /** The queue's port: why no job starts, or undefined. */
  braked(): string | undefined {
    return this.d.on ? (this.d.why ?? 'the brake is on') : undefined;
  }

  /** A copy of the data (the file, tests). */
  data(): BrakeData {
    return JSON.parse(JSON.stringify(this.d)) as BrakeData;
  }

  /** After a restart with the brake on: hold the chores again (the queue reads `braked` by itself). */
  start(): void {
    if (!this.d.on) return;
    this.log.info(`brake: on since before the restart (${this.d.why ?? 'no reason kept'})`);
    this.p.holdChores(this.d.why ?? 'the brake');
  }

  /** Every event: counts what trips the brake and trips it. */
  onEvent(e: BotEvent): void {
    if (this.d.on) return;
    const d = e.data as Record<string, unknown>;
    const now = e.ts;
    switch (e.kind) {
      case 'life.died': {
        this.d.deaths = [...this.d.deaths.filter((t) => now - t < BRAKE_DEATHS_MS), now];
        const cause = typeof d.cause === 'string' ? d.cause.replace(/^death\.attack\./, '').replace(/\.(player|item)$/, '') : undefined;
        if (this.d.deaths.length >= BRAKE_DEATHS) this.trip('deaths', `${plural(this.d.deaths.length, 'death')} in ${span(now - this.d.deaths[0]!)}${cause ? ` (the last: ${cause})` : ''}`, this.d.deaths.length, BRAKE_DEATHS_MS);
        break;
      }
      case 'connection.reconnected': {
        this.d.reconnects = [...this.d.reconnects.filter((t) => now - t < BRAKE_RECONNECTS_MS), now];
        if (this.d.reconnects.length >= BRAKE_RECONNECTS) this.trip('reconnects', `${plural(this.d.reconnects.length, 'reconnect')} in ${span(now - this.d.reconnects[0]!)}`, this.d.reconnects.length, BRAKE_RECONNECTS_MS);
        break;
      }
      case 'queue.failed':
      case 'queue.partial': {
        if (d.endedBy === 'brake' || d.endedBy === 'restart') break;
        this.d.streak++;
        this.d.fails = [...this.d.fails, clipText(`#${String(d.id)} ${String(d.command)}`, 60)].slice(-BRAKE_FAILS);
        if (this.d.streak >= BRAKE_FAILS) this.trip('failures', `${this.d.streak} queued jobs in a row ended short (the last: ${this.d.fails.at(-1)})`, this.d.streak);
        break;
      }
      case 'queue.finished':
        if (d.state === 'done') {
          this.d.streak = 0;
          this.d.fails = [];
        }
        break;
      default:
        return;
    }
    this.save();
  }

  /** Trip now (the counts above; tests). The work is stopped right after the event that tripped it. */
  trip(trigger: BrakeTrigger, why: string, count: number, windowMs?: number): void {
    if (this.d.on || !this.p.enabled()) return;
    const w = clipText(why);
    this.d = { ...this.d, on: true, trigger, why: w, since: this.now() };
    this.save();
    this.log.warn(`brake: on: ${w}`);
    const act = (): void => {
      if (!this.d.on) return;
      let stopped: string[] = [];
      try {
        stopped = this.p.stopWork(w);
        this.p.holdChores(w);
        this.p.goHome();
      } catch (e) {
        this.log.warn(`brake: stopping the work failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      events.emit('brake.tripped', { trigger, why: w, count, ...(windowMs !== undefined ? { windowS: Math.round(windowMs / 1000) } : {}), stopped: stopped.map((s) => clipText(s, 80)).slice(0, 8) });
      this.p.say(`brake: I stopped working: ${clipText(w, 90)}. The queue waits; I still eat, flee and shelter. !brake release lets me work again`);
    };
    if (this.p.defer) this.p.defer(act);
    else setTimeout(act, 0);
  }

  /** `!brake release` (how owner) or the setting turned off (how setting). False when it was off. */
  release(how: 'owner' | 'setting', by?: string): boolean {
    if (!this.d.on) return false;
    const afterS = this.d.since !== undefined ? Math.max(0, Math.round((this.now() - this.d.since) / 1000)) : 0;
    this.d = empty();
    this.save();
    this.p.holdChores(undefined);
    this.log.info(`brake: released (${how}${by ? ` by ${by}` : ''}) after ${afterS} s`);
    events.emit('brake.released', { how, ...(by ? { by: clipText(by, 60) } : {}), afterS });
    return true;
  }

  /** `!brake`: one or two lines. */
  lines(): string[] {
    const now = this.now();
    if (this.d.on) {
      const since = this.d.since !== undefined ? ` for ${durationText((now - this.d.since) / 1000)}` : '';
      return [`brake: on${since}: ${this.d.why ?? 'no reason kept'}; the queue waits, the jobs stopped; !brake release lets me work again`];
    }
    const deaths = this.d.deaths.filter((t) => now - t < BRAKE_DEATHS_MS).length;
    const rec = this.d.reconnects.filter((t) => now - t < BRAKE_RECONNECTS_MS).length;
    const off = this.p.enabled() ? '' : ' (the brake setting is off: it never trips)';
    return [`brake: off${off}; deaths ${deaths} of ${BRAKE_DEATHS} in 30 min, queued jobs ended short in a row ${this.d.streak} of ${BRAKE_FAILS}, reconnects ${rec} of ${BRAKE_RECONNECTS} in 10 min`];
  }

  private save(): void {
    try {
      this.p.save?.(this.data());
    } catch (e) {
      this.log.warn(`brake: saving failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}

/** The brake's file next to the queue's: `<dir>/<server>.brake.json`; undefined: memory only. */
export function brakeFileOf(queueFile: string | undefined): string | undefined {
  return queueFile ? queueFile.replace(/\.json$/, '') + '.brake.json' : undefined;
}

/** The saved brake, or undefined (no file, unreadable: off, logged). */
export function loadBrakeFile(file: string | undefined, warn: (m: string) => void = () => undefined): BrakeData | undefined {
  if (!file || !existsSync(file)) return undefined;
  try {
    const d = JSON.parse(readFileSync(file, 'utf8')) as Partial<BrakeData>;
    if (d?.v === 1) return brakeData(d);
    warn(`brake: ${file} is not a brake file (v 1): the brake starts off`);
  } catch (e) {
    warn(`brake: ${file} could not be read (${e instanceof Error ? e.message : String(e)}): the brake starts off`);
  }
  return undefined;
}

/** Written atomically (a temp file, then a rename). */
export function saveBrakeFile(file: string, d: BrakeData): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(d)}\n`);
  renameSync(tmp, file);
}

const brakes = new WeakMap<object, Brake>();

/** The task's brake (the panel's alert slot reads it; undefined before registerBrake or without processes). */
export function brakeOf(task: object): Brake | undefined {
  return brakes.get(task);
}

/**
 * The afk task's brake and `!brake` (from registerQueueCommands: the queue's file locates the brake's). `queue` is read
 * when the brake trips (the queue is made after the brake, whose `braked` it reads).
 */
export function registerBrake(d: CommandDeps, queueFile: string | undefined, queue: () => JobQueue | undefined): Brake | undefined {
  const { processes } = d;
  if (!processes) return undefined;
  const task = d.task;
  const file = brakeFileOf(queueFile);
  const brake = new Brake(
    {
      enabled: () => d.settings.get('brake'),
      stopWork: (why) => {
        const stopped: string[] = [];
        // the commands first, ended by the brake (the queue's own stop of them would be the owner's)
        stopped.push(...processes.stopUser([], 'brake'));
        const job = queue()?.halt(why);
        if (job) stopped.unshift(job);
        return stopped;
      },
      holdChores: (why) => processes.holdChores(why),
      goHome: () => {
        void d.pve?.returnHome('brake', { timeoutTicks: 6000 }).catch(() => undefined);
      },
      say: (m) => void d.chat.sayKept(m, { level: 'quiet', priority: 'alert' }), // an alert: before any reply
      save: (data) => {
        if (file) saveBrakeFile(file, data);
      },
      log: d.log,
    },
    loadBrakeFile(file, (m) => d.log.warn(m)),
  );
  brakes.set(task, brake);
  const offEvents = events.subscribe((e) => brake.onEvent(e));
  const offSetting = d.settings.onChange((key, v) => {
    if (key === 'brake' && v === false) brake.release('setting');
  });
  brake.start();
  const stop = task.stop.bind(task);
  task.stop = () => {
    offEvents();
    offSetting();
    brakes.delete(task);
    stop();
  };
  d.chat.register({
    name: 'brake',
    help: '[release] (after 3 deaths in 30 min, 3 failed queued jobs in a row or 6 reconnects in 10 min the bot stops working until released; release lets it work again)',
    tier: 'more',
    group: 'control',
    example: '!brake release',
    auto: 'trips by itself after repeated trouble: the queue waits, the jobs stop, the bot walks home',
    run: ({ reply, args, sender }) => {
      const a = (args[0] ?? '').toLowerCase();
      if (a === '' || a === 'status') {
        for (const l of brake.lines()) reply(l);
        return;
      }
      if (a === 'release' || a === 'off') {
        reply(brake.release('owner', senderLabel(sender)) ? `brake: released; the queue goes on${queue()?.paused ? ' once resumed (!queue resume: it was paused before)' : ''}` : 'brake: it is not on');
        return;
      }
      reply('usage: !brake [release]');
    },
  });
  return brake;
}
