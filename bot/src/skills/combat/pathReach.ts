// docs/dev/pve.md "Path-reachable targets", decision 0036: can the bot walk to a mob,
// and how far? The owner reported from the Realm that the bot got stuck fighting mobs behind walls on
// its way to places. The terrain rule of targeting.ts (`reachability`: the mob stands on a standable
// cell) says nothing about a path: a zombie behind a glass wall, a fence or a window passed it, the
// fight pre-empted the walk, and the approach failed `unreachable` again and again.
//
// Before guard commits to a mob that is not within reach, a bounded probe plan (the same pattern as
// skills/home/reach.ts: 4 000 nodes, 300 ms, sliced on the main thread with a yield between slices,
// never digging or placing, no mob-avoidance cost) looks for a path from the bot's feet to a cell
// within PROBE_GOAL_R (1.5 blocks, 3D, cell centre to the mob's feet: the mob's own cell or a
// neighbour, never the far side of a 1-thick wall, which is 1.8 at the least) of the mob. Its length
// in blocks (`pathBlocks`) is the mob's walking distance.
//
// - One probe at a time; a verdict is cached per mob for CACHE_MS (5 s) and probed again when the mob
//   moved more than MOVED (3) blocks, or the bot did (the distance is from the bot's feet).
// - Track RF24: the last verdict stays readable (`peek`) for KEEP_MS (30 s) after it was made, also past an attempt
//   that gave none: the home chores' rule (tasks/mend-threat.ts choreThreat) reads it while the next probe runs. Before,
//   the guard's prune dropped it as it went stale, so every 5 s a drowned penned 6 blocks off was `its way to me not
//   known yet` for the probe's few ticks: a repair pass started a tick before was cut and started again 0.11 s later
//   (Realm check 25), and `!repair status` said the drowned with nothing due.
// - A start that is not standable (the bot in the air, in water) gives no verdict: tried again after
//   RETRY_MS.
// - Track RF42 (Realm check 40): every mob asked about is remembered for WANT_MS (`wants`), and when a probe ends the
//   next one starts at once for the mob asked about that has no verdict to read (never probed, or its last one older than
//   KEEP_MS), the longest waiting first, then for one whose last verdict is older than REFRESH_MS (so `peek` never runs
//   out for a mob still asked about). Before, a probe started only inside a `lookup` that found the slot free, for the
//   first mob in the asker's order: the vault chore looks every 5 s (VAULT_LOOK_MS) and a verdict is fresh for 5 s
//   (CACHE_MS), so its two nearest hostiles were probed in turn at every look and the third and beyond never were; their
//   `its way to me not known yet` held the vault chore for 29 minutes with a gap to fill (zombies, creepers and drowned in a cave and water under home). A mob gone from the world or
//   dead (`gone`) leaves the queue; `waiting` says how long a mob asked about has had no verdict at all (the home chores'
//   rule times such a mob out: tasks/mend-threat.ts WAIT_MAX_MS).
// - `stats` counts the probes and their cost (docs/pve.md has the measured numbers).
import type { Logger } from '../../log.ts';
import type { EntityInfo, Vec3 } from '../../world/types.ts';
import type { PathResult } from '../nav/astar.ts';
import type { NavGoal } from '../nav/goals.ts';
import { pathBlocks, probePath, PROBE_MS, PROBE_NODES, type ProbeNav } from '../home/reach.ts';
import { entityFeet } from './hostiles.ts';

/** A verdict is good this long (ms) ... */
export const CACHE_MS = 5000;
/** ... unless the mob (or the bot) moved more than this many blocks since. */
export const MOVED = 3;
/** Track RF24: the last verdict is kept this long (ms) for `peek` (prune drops it after). */
export const KEEP_MS = 30_000;
/** No verdict (start not standable, no grid): ask again after this long (ms). */
export const RETRY_MS = 500;
/** The probe's goal: a cell centre this close (3D) to the mob's feet. */
export const PROBE_GOAL_R = 1.5;
/** Track RF42: a mob asked about stays in the probe queue this long after its last ask (ms). */
export const WANT_MS = 2 * CACHE_MS;
/** Track RF42: the queue probes a mob still asked about again when its last verdict is this old (ms; under KEEP_MS). */
export const REFRESH_MS = 15_000;

export type PathVerdict =
  /** A path of `blocks` blocks to a cell next to the mob. */
  | { ok: true; blocks: number }
  /** No path within the probe's budget (`reason`: 'no path', 'no path within 4000 nodes', ...). */
  | { ok: false; reason: string };

interface Entry {
  /** When the verdict (or the failed attempt) was made (performance.now()). */
  at: number;
  /** The mob's feet and the bot's feet the verdict was made for. */
  mob: Vec3;
  from: Vec3;
  verdict: PathVerdict | undefined;
  /** Track RF24: the last verdict made for the mob and when, kept past an attempt that gave none (`peek`, KEEP_MS). */
  last?: { v: PathVerdict; at: number } | undefined;
}

/** Track RF42: a mob asked about (the probe queue). */
interface Want {
  e: EntityInfo;
  /** The asker's feet at the last ask. */
  me: Vec3;
  /** The last ask (performance.now()). */
  asked: number;
  /** Since when it has had no verdict to read (undefined: it has one). */
  since: number | undefined;
}

export interface PathReachDeps {
  /** The navigator (its grid and plan options); undefined = no probes (every lookup says 'none'). */
  nav: () => ProbeNav | undefined;
  /** Track RF42: the mob is gone (removed from the world, or dead): it leaves the probe queue. */
  gone?: (rid: bigint) => boolean;
  log?: Logger;
  /** The probe (tests replace it). Default: reach.ts `probePath` with this file's budget. */
  probe?: (nav: ProbeNav, goal: NavGoal, from: Vec3) => Promise<PathResult | undefined>;
}

const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** The probe's goal for a mob at `feet`. */
export function mobGoal(feet: Vec3): NavGoal {
  return { type: 'near', p: { x: feet.x, y: feet.y, z: feet.z }, r: PROBE_GOAL_R };
}

/** What a probe result says (no length limit here: the caller compares `blocks` with its own). */
export function pathVerdict(r: PathResult): PathVerdict {
  if (r.status === 'found') return { ok: true, blocks: pathBlocks(r.path) };
  if (r.status === 'none') return { ok: false, reason: 'no path' };
  if (r.limited) return { ok: false, reason: `no path within ${PROBE_NODES} nodes` };
  return { ok: false, reason: 'no path in the loaded world' };
}

export class PathReach {
  private readonly d: PathReachDeps;
  private readonly cache = new Map<bigint, Entry>();
  /** Track RF42: the mobs asked about lately (the probe queue, see the file comment). */
  private readonly wants = new Map<bigint, Want>();
  private busy: bigint | undefined;
  /** Probes run, their summed and largest search time (ms), nodes expanded, cache answers; Track RF42: probes the queue started. */
  readonly stats = { probes: 0, ms: 0, maxMs: 0, expanded: 0, maxExpanded: 0, found: 0, failed: 0, cached: 0, queued: 0 };

  constructor(deps: PathReachDeps) {
    this.d = deps;
  }

  /** A probe is running. */
  get probing(): boolean {
    return this.busy !== undefined;
  }

  /**
   * The cached verdict for `e` seen from `me`, if it is fresh; otherwise a probe is started (when none
   * runs) and the answer is 'pending'. 'none' = no navigator to probe with.
   */
  lookup(e: EntityInfo, me: Vec3): PathVerdict | 'pending' | 'none' {
    const nav = this.d.nav();
    if (!nav) return 'none';
    const now = performance.now();
    const feet = entityFeet(e);
    const c = this.cache.get(e.runtimeId);
    const fresh = c !== undefined && this.fresh(c, feet, me, now);
    // Track RF42: remembered for the queue (with how long it has had nothing to read)
    const w = this.wants.get(e.runtimeId);
    const known = (fresh && c.verdict !== undefined) || this.last(e.runtimeId) !== undefined;
    this.wants.set(e.runtimeId, { e, me: { ...me }, asked: now, since: known ? undefined : (w?.since ?? now) });
    if (fresh) {
      this.pump(nav);
      if (c.verdict) {
        this.stats.cached++;
        return c.verdict;
      }
      return 'pending'; // the last attempt had no standable start: wait RETRY_MS
    }
    if (this.busy === undefined) this.start(nav, e.runtimeId, feet, me);
    return 'pending';
  }

  /**
   * Track RF42: how long (ms) a mob asked about has had no verdict to read: not fresh, none kept within KEEP_MS (0: it
   * has one, or it is not asked about).
   */
  waiting(rid: bigint): number {
    const w = this.wants.get(rid);
    if (w?.since === undefined || this.last(rid) !== undefined) return 0;
    return performance.now() - w.since;
  }

  /** Track RF42: the mobs in the probe queue now (status, tests). */
  get queued(): number {
    return this.wants.size;
  }

  /**
   * Track RF42: with no probe running, the next one for the queue (see the file comment): a mob with no verdict to read
   * first (the longest waiting), then one whose last verdict is older than REFRESH_MS (the oldest); a mob fresh or within
   * its RETRY_MS after an attempt with no standable start waits. Wants not asked for WANT_MS, and gone mobs, leave.
   */
  private pump(nav: ProbeNav | undefined = this.d.nav()): void {
    if (this.busy !== undefined || !nav) return;
    const now = performance.now();
    let best: { rid: bigint; w: Want; key: number; none: boolean } | undefined;
    for (const [rid, w] of this.wants) {
      if (now - w.asked > WANT_MS || (this.d.gone?.(rid) ?? false)) {
        this.wants.delete(rid);
        continue;
      }
      const feet = entityFeet(w.e);
      const c = this.cache.get(rid);
      if (c && this.fresh(c, feet, w.me, now)) continue;
      const l = this.last(rid);
      if (l && now - l.at < REFRESH_MS) continue;
      // (no verdict: waiting since, the oldest first; an old one: its age, after every mob with none)
      const none = l === undefined;
      const key = none ? (w.since ?? now) : l.at;
      if (!best || (none && !best.none) || (none === best.none && key < best.key)) best = { rid, w, key, none };
    }
    if (!best) return;
    this.stats.queued++;
    this.start(nav, best.rid, entityFeet(best.w.e), best.w.me);
  }

  /**
   * The last verdict without starting anything, stale or not (KEEP_MS; Track RF24: also while a new probe runs, and
   * past an attempt with no standable start): the home chores' rule reads it, status, tests.
   */
  peek(rid: bigint): PathVerdict | undefined {
    return this.last(rid)?.v;
  }

  /** The last verdict made for the mob within KEEP_MS, and when. */
  private last(rid: bigint): { v: PathVerdict; at: number } | undefined {
    const l = this.cache.get(rid)?.last;
    return l && performance.now() - l.at <= KEEP_MS ? l : undefined;
  }

  /** Forget a mob (dead, gone) or everything (Track RF42: the queue's want too). */
  forget(rid?: bigint): void {
    if (rid === undefined) {
      this.cache.clear();
      this.wants.clear();
    } else {
      this.cache.delete(rid);
      this.wants.delete(rid);
    }
  }

  /**
   * Drop entries older than KEEP_MS (called now and then; the map stays small). Track RF24: before, older than CACHE_MS,
   * so a stale verdict was gone while its next probe ran.
   */
  prune(): void {
    const now = performance.now();
    for (const [k, c] of this.cache) if (now - c.at > KEEP_MS) this.cache.delete(k);
    for (const [k, w] of this.wants) if (now - w.asked > WANT_MS || (this.d.gone?.(k) ?? false)) this.wants.delete(k); // Track RF42
  }

  private fresh(c: Entry, feet: Vec3, me: Vec3, now: number): boolean {
    const ttl = c.verdict ? CACHE_MS : RETRY_MS;
    return now - c.at < ttl && dist(c.mob, feet) <= MOVED && dist(c.from, me) <= MOVED;
  }

  private start(nav: ProbeNav, rid: bigint, feet: Vec3, me: Vec3): void {
    this.busy = rid;
    const from = { ...me };
    const mob = { ...feet };
    // (`from` is the bot's own feet: on a fence's top the probe starts from that perch, as the approach's goto does)
    const probe = this.d.probe ?? ((n: ProbeNav, g: NavGoal, f: Vec3) => probePath(n, g, f, { nodes: PROBE_NODES, ms: PROBE_MS, body: true }));
    void probe(nav, mobGoal(mob), from)
      .then((r) => {
        let verdict: PathVerdict | undefined;
        if (r) {
          verdict = pathVerdict(r);
          this.stats.probes++;
          this.stats.ms += r.ms;
          this.stats.maxMs = Math.max(this.stats.maxMs, r.ms);
          this.stats.expanded += r.expanded;
          this.stats.maxExpanded = Math.max(this.stats.maxExpanded, r.expanded);
          if (verdict.ok) this.stats.found++;
          else this.stats.failed++;
          this.d.log?.debug(`guard: probe to #${rid}: ${verdict.ok ? `${verdict.blocks.toFixed(1)} blocks` : verdict.reason} (${r.expanded} nodes, ${r.ms.toFixed(1)} ms)`);
        }
        const at = performance.now();
        this.cache.set(rid, { at, mob, from, verdict, last: verdict ? { v: verdict, at } : this.last(rid) });
        const w = this.wants.get(rid);
        if (w && verdict) w.since = undefined; // Track RF42: it has one to read now
      })
      .catch((err: unknown) => {
        this.d.log?.warn(`guard: probe to #${rid} failed: ${err instanceof Error ? err.message : String(err)}`);
        this.cache.set(rid, { at: performance.now(), mob, from, verdict: undefined, last: this.last(rid) });
      })
      .finally(() => {
        this.busy = undefined;
        this.pump(); // Track RF42: the next mob asked about with no verdict to read, at once
      });
  }
}

/** The navigator behind a mover, as a probe needs it (`Navigator` has `grid` and `planOptions`); no mob-avoidance cost. */
export function probeNavOf(mover: { readonly nav: unknown } | undefined): ProbeNav | undefined {
  const n = mover?.nav as Partial<ProbeNav> | undefined;
  if (!n || typeof n.planOptions !== 'function' || !n.grid) return undefined;
  const grid = n.grid;
  const planOptions = n.planOptions.bind(n);
  return {
    grid,
    planOptions: (o) => {
      const opts = { ...planOptions(o) };
      delete opts.cellCost;
      return opts;
    },
  };
}
