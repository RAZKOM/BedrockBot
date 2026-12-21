// The trip home of a long job whose inventory fills (docs/dev/home.md "The trip home"). A quarry, a
// tunnel, a mine, a gather or a farm that has no room left after the stash step (skills/container/stash.ts: the
// stash chest, a carried shulker box, junk dropped) does not end there: it walks home, unloads by the unloader's
// rules (logistics.ts unload: the kit, tools, food, rockets, the throwaway, food and seed reserves and one empty
// shulker box stay; `hold` keeps the job's own items too, such as a tunnel's torches), walks back to where it left
// and goes on. One `normal` line says so: `inventory full: unloading at home, back in about 2 min`.
//
// It refuses (the job then ends partly done, with why) when there is no home, when the chest memory knows home
// chests but none has room for what is carried, when nothing carried goes to a chest (all of it is kit), when a
// `!test inv` save holds the chests, after a trip that freed fewer than TRIP_MIN_FREE slots, and when home is farther
// than TRIP_MAX_BLOCKS (a job far from home is not walked home by itself to make room). With no chest known at home
// yet the trip reads the chests there first (logistics.ts scan). Only this trip of a full inventory has the cap: the
// builder's fetch rounds go home by their own walk.
//
// The walks are the processes' own (settingsMover: allowBreak, allowPlace, sprint), with a time limit that grows
// with the distance; the supervisor's watchdog (tasks/process/watchdog.ts) is what ends a walk that gets nowhere.
// The trip runs inside the job's process (the stash step, tasks/process/stashStep.ts, or the farm's own loop): a
// pre-emption (flee, night, `!pause`) moves the manager's control, which cancels the trip (chat/commands-home.ts, as
// the stash step's), and the job checks again when it has the body back.
import type { TagLike } from '../../core/levels.ts';
import { silentLogger, type Logger } from '../../log.ts';
import type { Vec3 } from '../../world/types.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import type { ScanReport, UnloadReport } from './logistics.ts';

import { plural } from '../../core/style.ts';
/** After a trip home fewer free slots than this: the trip did not help (the rest is kit), the job ends. */
export const TRIP_MIN_FREE = 4;
/** The estimate of the unload itself (s): measured 2.2 to 6.9 s for 10 stacks, more for a full inventory and boxes. */
export const TRIP_UNLOAD_S = 30;
/**
 * Home farther than this (blocks, sideways) from where the inventory filled: no trip by itself; the job ends partly done
 * and says why. 1000 blocks is about 11 min home and back (tripSeconds); past it the trip outlasts most jobs and crosses
 * ground the bot has not seen (the Realm 2026-12-01: an 8 000-block trip, about 83 min, from a mine 4 blocks from its ore).
 */
export const TRIP_MAX_BLOCKS = 1000;
/** Walking speed of the estimate (blocks per second, sprinting on a path about 1.3 times the straight line). */
const TRIP_SPEED = 4.3 / 1.3;

export const NO_HOME_WHY = 'inventory full and no home is set: !home set by a chest, then run it again';
export const NO_ROOM_WHY = 'inventory full and no home chest has room: put a chest at home, or !home set';
/** The refusal of a trip past TRIP_MAX_BLOCKS: what was refused, why, and what the owner can do. */
export function farWhy(dist: number): string {
  return `inventory full and home is ${plural(Math.round(dist), 'block')} away: I only go home to unload by myself within ${TRIP_MAX_BLOCKS} blocks; !home go sends me home, or !drop <item> makes room`;
}

/**
 * Is home too far for a walk home to unload that nobody asked for (the trip, and the walk home after a job that ended
 * with a full inventory)? The same cap; `!home go` is never capped.
 */
export function tooFarToUnload(at: Vec3 | undefined, home: Vec3 | undefined): boolean {
  return !!at && !!home && Math.hypot(at.x - home.x, at.z - home.z) > TRIP_MAX_BLOCKS;
}
export const ALL_KIT_WHY = 'inventory full of things I keep (tools, food, rockets, the kit): !drop what I do not need';

/** What the trip asks of the home logistics (HomeLogistics; faked in the unit tests). */
export interface TripLogistics {
  /** The remembered containers around home. */
  records(): readonly unknown[];
  /** The unload plan now (`box.hold`: kinds that stay). */
  plan(all?: boolean, reserve?: string, box?: { hold?: ReadonlySet<string> }): { moves: readonly unknown[]; steps: readonly unknown[]; junk: readonly unknown[]; overflow: readonly unknown[] };
  unload(cancelled: () => boolean, opts?: { hold?: readonly string[] }): Promise<UnloadReport>;
  scan(cancelled: () => boolean): Promise<ScanReport>;
}

export interface HomeTripDeps {
  home(): Vec3 | undefined;
  /** Feet. */
  position(): Vec3 | undefined;
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  logistics: TripLogistics;
  /** Free inventory slots now (0..35). */
  free(): number;
  /** Cancel the running walk or chest step (a pre-emption: the manager's control moved). */
  cancel?(): void;
  /** Why nothing may be put into the chests now (a `!test inv` save waits: skills/test/guard.ts). */
  held?(): string | undefined;
  /** The line for the owner when the job gives none (`job.note`). */
  say?(line: string, tag?: TagLike): void;
  log?: Logger;
  now?: () => number;
}

/** One job's trip. */
export interface TripJob {
  /** `quarry`, `mine`, `farm` (the log). */
  label: string;
  /** True once the job is paused, stopped or replaced: the trip stops at the next step. */
  cancelled(): boolean;
  /** Item kinds that stay with the bot (a tunnel's torches). */
  hold?: readonly string[];
  /** The job's own line to its owner (its reply, tagged); else HomeTripDeps.say. */
  note?(line: string, tag: TagLike): void;
  /** Walk back to where the trip started (default true; the farm walks back to its field itself). */
  back?: boolean;
}

export interface TripResult {
  ok: boolean;
  /** Why the job should end (a sentence for its end line), when not ok. */
  why?: string;
  /** Interrupted by a pre-emption: neither ok nor a reason to end; the job checks again. */
  interrupted?: boolean;
  /** Items stored by name. */
  stored: Record<string, number>;
  /** Track RF46: where they went, item by item (the unload's container names, `double chest 350 66 -31`). */
  into?: { name: string; to: string }[];
  freeBefore: number;
  freeAfter: number;
  /** The walk back to the job's place reached it. */
  back: boolean;
  ms: number;
}

/** Seconds a trip of `dist` blocks home and back takes, the unload included (the start line's estimate). */
export function tripSeconds(dist: number): number {
  return Math.round((2 * Math.max(0, dist)) / TRIP_SPEED + TRIP_UNLOAD_S);
}

/** `about 2 min` (at least 1). */
export function aboutMinutes(s: number): string {
  return `about ${Math.max(1, Math.round(s / 60))} min`;
}

/** The start line: `inventory full: unloading at home, back in about 2 min`. */
export function tripLine(dist: number): string {
  return `inventory full: unloading at home, back in ${aboutMinutes(tripSeconds(dist))}`;
}

/** A walk's time limit for `dist` blocks (ticks): 1 minute plus 0.75 s a block, 1 to 60 minutes. */
export function walkTicks(dist: number): number {
  return Math.max(1200, Math.min(72_000, Math.round(20 * (60 + 0.75 * Math.max(0, dist)))));
}

const hdist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.z - b.z);
const cellOf = (p: Vec3): Vec3 => ({ x: Math.floor(p.x), y: Math.floor(p.y + 1e-3), z: Math.floor(p.z) });

export class HomeTrip {
  private readonly d: HomeTripDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  /** A trip runs. */
  busy = false;
  readonly stats = { trips: 0, ok: 0, refused: 0, interrupted: 0 };
  /** The last trip (tests, status). */
  last: TripResult | undefined;
  /** cancel() was called during the running trip. */
  private stopped = false;

  constructor(d: HomeTripDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    const now = d.now;
    this.now = now ? () => now() : () => Date.now();
  }

  /** Why no trip home can help now; undefined when one can (chests unknown: the trip reads them at home). */
  refusal(hold?: readonly string[]): string | undefined {
    const home = this.d.home();
    if (!home) return NO_HOME_WHY;
    const at = this.d.position();
    if (at && tooFarToUnload(at, home)) return farWhy(hdist(at, home));
    const held = this.d.held?.();
    if (held !== undefined) return `inventory full and the home chests are held (${held})`;
    if (this.d.logistics.records().length === 0) return undefined;
    const p = this.d.logistics.plan(false, undefined, hold?.length ? { hold: new Set(hold) } : {});
    if (p.moves.length + p.steps.length + p.junk.length > 0) return undefined;
    return p.overflow.length > 0 ? NO_ROOM_WHY : ALL_KIT_WHY;
  }

  /** Stop the running trip (a pre-emption): it answers `interrupted` and the job checks again when it has the body back. */
  cancel(): void {
    if (!this.busy) return;
    this.stopped = true;
    this.d.cancel?.();
  }

  /** Walk home, unload, walk back. Never throws. */
  async run(job: TripJob): Promise<TripResult> {
    const t0 = this.now();
    const freeBefore = this.d.free();
    const res = (o: Partial<TripResult> & { ok: boolean }): TripResult => {
      const r: TripResult = { stored: {}, freeBefore, freeAfter: this.d.free(), back: false, ms: this.now() - t0, ...o };
      this.last = r;
      if (r.interrupted) this.stats.interrupted++;
      else if (r.ok) this.stats.ok++;
      else this.stats.refused++;
      this.log.info(`trip home (${job.label}): ${r.ok ? 'done' : r.interrupted ? 'interrupted' : `refused: ${r.why}`}; ${freeBefore} -> ${plural(r.freeAfter, 'slot')} free in ${(r.ms / 1000).toFixed(1)} s`);
      return r;
    };
    if (this.busy) return res({ ok: false, interrupted: true });
    const why = this.refusal(job.hold);
    if (why) return res({ ok: false, why });
    const home = this.d.home()!;
    const from = this.d.position();
    this.busy = true;
    this.stopped = false;
    const cancelled = (): boolean => this.stopped || job.cancelled();
    this.stats.trips++;
    try {
      const dist = from ? hdist(from, home) : 0;
      const line = tripLine(dist);
      if (job.note) job.note(line, 'normal');
      else this.d.say?.(line, 'normal');
      const at = { x: home.x + 0.5, y: home.y, z: home.z + 0.5 };
      const there = from && hdist(from, at) <= 2 && Math.abs(from.y - home.y) <= 2;
      if (!there) {
        const g = await this.d.goto({ type: 'near', p: at, r: 2 }, { timeoutTicks: walkTicks(dist) });
        if (cancelled()) return res({ ok: false, interrupted: true });
        if (!g.ok) return res({ ok: false, why: `inventory full and the walk home failed (${g.reason ?? 'failed'}): clear the way home, or unload me (!unload)` });
      }
      if (this.d.logistics.records().length === 0) {
        await this.d.logistics.scan(cancelled);
        if (cancelled()) return res({ ok: false, interrupted: true });
        if (this.d.logistics.records().length === 0) return res({ ok: false, why: NO_ROOM_WHY });
      }
      const u = await this.d.logistics.unload(cancelled, job.hold?.length ? { hold: job.hold } : {});
      if (cancelled()) return res({ ok: false, interrupted: true });
      const stored: Record<string, number> = {};
      for (const m of u.moved) stored[m.name] = (stored[m.name] ?? 0) + m.count;
      const into = u.moved.map((m) => ({ name: m.name, to: m.to })); // (Track RF46: the farm's end stash knows them)
      if (this.d.free() < TRIP_MIN_FREE) return res({ ok: false, stored, into, why: u.left.length > 0 || !u.ok ? NO_ROOM_WHY : ALL_KIT_WHY });
      let back = false;
      if (from && (job.back ?? true)) {
        const b = await this.d.goto({ type: 'block', p: cellOf(from) }, { timeoutTicks: walkTicks(dist) });
        if (cancelled()) return res({ ok: false, interrupted: true, stored, into });
        back = b.ok;
        if (!b.ok) this.log.info(`trip home (${job.label}): the walk back to ${cellOf(from).x} ${cellOf(from).y} ${cellOf(from).z} failed (${b.reason ?? 'failed'}); the job goes on from here`);
      }
      return res({ ok: true, stored, into, back });
    } catch (e) {
      return res({ ok: false, why: `inventory full and the trip home failed (${e instanceof Error ? e.message : String(e)})` });
    } finally {
      this.busy = false;
    }
  }
}

/** The trip of a process manager (one per bot: chat wiring sets it, the stash step reads it). */
const trips = new WeakMap<object, HomeTrip>();

export function setHomeTrip(key: object, trip: HomeTrip): void {
  trips.set(key, trip);
}

export function homeTripFor(key: object | undefined): HomeTrip | undefined {
  return key ? trips.get(key) : undefined;
}
