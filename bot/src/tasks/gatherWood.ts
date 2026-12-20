// GatherWood task: a state machine
//
//   find-tree -> fell (goto + dig, bottom up) -> collect drops -> (target reached or inventory
//   full) -> goto chest -> open -> deposit logs -> close -> repeat until N logs are in the chest
//
// Logs of any kind count towards the target; saplings, apples and sticks are picked up (they are
// drops near the tree) but never counted and never deposited. Only logs are dug unless
// `allowDig` says otherwise. Started from the CLI (`--task gather --target-logs 64 --chest x,y,z`)
// or by chat (`!gather 64 [x y z]`, `!gather stop`); `!status` shows the state.
//
// Death (minimum here): tasks/respawn.ts presses respawn; on its death event the task
// pauses (skills cancelled), after the respawn it resumes from find-tree. Items lost at the death
// are not fetched back.
//
// Remembered forests (docs/world-cache.md "Remembered forests"): when find-tree finds no tree
// within the search radius, the task asks its ForestFinder (`useForests`; loaded logs farther away
// and logs the world cache remembers from earlier visits, also before a restart) for the nearest log
// cluster, walks there with an `any` goal (near the cluster's nearest logs) and searches again from
// there. A cluster that yields no tree after the walk, or that cannot be reached, is put on the navigator's
// blacklist (its logs), so the next search skips it.
import type { ParseArgsOptionsConfig } from 'node:util';
import { registerGatherCommands } from '../chat/commands.ts';
import type { Vec3 } from '../connection/types.ts';
import { silentLogger, type Logger } from '../log.ts';
import type { BotSkills, Tree } from '../skills/index.ts';
import type { TripJob, TripResult } from '../skills/home/trip.ts';
import { fellableLogs, groundedLogs, isLog, logKind, type BlockLookup } from '../skills/tree/tree.ts';
import { isShulkerBox, shulkerContents } from '../skills/container/chest.ts';
import { Containers } from '../world/containers.ts';
import { findLogClusters, type LogCluster } from '../world/find.ts';
import { Hotbar } from '../world/hotbar.ts';
import type { EntityInfo, ItemStack } from '../world/types.ts';
import type { RunningTask, TaskContext, TaskDefinition } from './base.ts';
import { isWoodDrop, sweepItems } from '../skills/collect/sweep.ts';
import { plural } from '../chat/style.ts';
import { shutWords } from '../skills/nav/shut.ts';
import { isBuiltBlock } from '../skills/terrain/classify.ts'; // Track RF7 (W15)

export type GatherState =
  | 'idle'
  | 'find'
  | 'fell'
  | 'collect'
  | 'to_chest'
  | 'deposit'
  | 'waiting'
  | 'dead'
  | 'done'
  | 'failed'
  | 'stopped';

export interface GatherOptions {
  /** Logs to put into the chest (or to carry, without a chest). */
  target: number;
  /** Chest position (block). Without one the task stops once it carries `target` logs. */
  chest?: Vec3;
  /**
   * Track RF4: without a chest, `target` logs more than were carried at the start (`!gather 32 more`, what `!get` runs),
   * not a total carried. With a chest the logs put in are counted anyway.
   */
  more?: boolean;
  /**
   * Track RF11: the wood kind asked for (`oak` for `!get oak_log`): only its logs count and only its trees are felled (a
   * forest whose loaded logs are all of other kinds is passed over). undefined: any log kind counts (`!get log`).
   */
  kind?: string;
  /** Centre of the tree search. Default: the chest, else the bot's position at start. */
  origin?: Vec3;
  /** Tree search radius around the origin. Default 48. */
  searchRadius?: number;
  /** Drop pickup radius around a felled tree. Default 8. */
  collectRadius?: number;
  /** Ticks for one collect round. Default 300. */
  collectTicks?: number;
  /** Deposit when this few inventory slots are left. Default 2. */
  minFreeSlots?: number;
  /** Extra blocks the feller may dig (default none: logs only). */
  allowDig?: (name: string) => boolean;
  /** Give up on a tree after this many attempts that left logs. Default 2. */
  treeAttempts?: number;
  /** Rounds without any tree before giving up (100 ticks apart). Default 5. */
  noTreeRounds?: number;
  /** search radius for remembered / far log clusters when none is near. Default 256. */
  forestRadius?: number;
  /** walks to log clusters per run at most. Default 8. */
  maxForestWalks?: number;
}

/** where the gather task looks for trees beyond its search radius (`cachedForests`). */
export interface ForestFinder {
  /** Log clusters (loaded and remembered) within `radius` of `origin`, nearest first, blacklisted logs left out. */
  clusters(origin: Vec3, radius: number): LogCluster[];
  /** Put a log on the blacklist at once (the navigator's NavBlacklist: skipped by the tree finder and by `clusters`). */
  blacklist?(p: Vec3, why: string): void;
  /** Track RF7 (W15): the loaded block at a cell (builtForest reads round a forest's logs). */
  blockAt?(p: Vec3): { name: string } | undefined;
}

/** Track RF7 (W15): a block a player puts in a building beside logs (built blocks, containers, stripped logs). */
const builtNear = (name: string): boolean => isBuiltBlock(name) || /(^|_)(chest|barrel|furnace|smoker)$/.test(name) || name.startsWith('stripped_');

/**
 * Track RF7 (W15): why a log cluster is a building and no forest, or undefined: a built block in the cell at its centre (on
 * the Realm a hopper), or at least half of its loaded logs (4 or more looked at, 32 at most) beside a built block. The
 * gather walked to such a `forest` and found no tree there.
 */
export function builtForest(c: LogCluster, blockAt: (p: Vec3) => { name: string } | undefined): string | undefined {
  const at = { x: Math.floor(c.center.x), y: Math.floor(c.center.y), z: Math.floor(c.center.z) };
  const mid = blockAt(at);
  if (mid && builtNear(mid.name)) return `${mid.name} at its centre ${at.x} ${at.y} ${at.z}`;
  const side = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
  let seen = 0;
  let built = 0;
  for (const p of c.logs) {
    if (p.cached || seen >= 32) continue;
    seen++;
    if (side.some(([dx, dy, dz]) => {
      const b = blockAt({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
      return !!b && builtNear(b.name);
    })) built++;
  }
  return seen >= 4 && built * 2 >= seen ? `${built} of ${plural(seen, 'log')} beside built blocks` : undefined;
}

/** Track RF58: the mean of positions (a cluster's centre after its logs were filtered: the walk's line names it). */
export function meanOf(ps: readonly Vec3[]): Vec3 {
  const n = Math.max(1, ps.length);
  return { x: ps.reduce((a, p) => a + p.x, 0) / n, y: ps.reduce((a, p) => a + p.y, 0) / n, z: ps.reduce((a, p) => a + p.z, 0) / n };
}

/** Track RF7 (W15): where a forest is said and searched from: its log nearest to the logs' mean (on a log it found). */
export function forestAnchor(c: LogCluster): Vec3 {
  let best = c.logs[0] ?? c.center;
  let bd = Infinity;
  for (const p of c.logs) {
    const d = Math.hypot(p.x - c.center.x, p.y - c.center.y, p.z - c.center.z);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return { x: best.x, y: best.y, z: best.z };
}

export interface GatherStats {
  startedAt: number | undefined;
  finishedAt: number | undefined;
  deposited: number;
  /** Logs a trip home put into the home chests (no chest of its own): they count toward the target. */
  storedHome: number;
  /** Track RF4: logs carried at the start of a `more` run without a chest (not counted toward its target). */
  startCarried: number;
  logsBroken: number;
  treesFelled: number;
  treesFailed: number;
  trips: number;
  depositFailures: number;
  collectRounds: number;
  inventoryFull: number;
  corrections: number;
  repaths: number;
  digFailures: number;
  deaths: number;
  saplings: number;
  /** walks to a log cluster beyond the search radius, clusters blacklisted (nothing there / unreachable). */
  forestWalks: number;
  forestsBlacklisted: number;
}

export interface GatherDeps {
  skills: Pick<BotSkills, 'findTrees' | 'fellTree' | 'collect' | 'goto' | 'open' | 'deposit' | 'closeContainer' | 'cancel' | 'status'> & { inBase?(p: Vec3, margin?: number): boolean };
  /** `rawItem` (the wire item's NBT): the logs inside the carried shulker boxes count too (Track RF8, logsHeld). */
  inventory: { readonly slots: readonly (ItemStack | null)[]; freeSlots(): number[]; rawItem?(window: number, slot: number): unknown };
  /** Feet position when known. */
  position: () => Vec3 | undefined;
  /** The bot can act (spawned, input loop ready, alive). */
  ready: () => boolean;
  waitTicks: (n: number) => Promise<void>;
  /** Correction counter (InputLoop.state.corrections). */
  corrections: () => number;
  /** the entities (the floor sweep: logs lying within 8 blocks are picked up before the next tree). */
  entities?: () => ReadonlyMap<bigint, EntityInfo>;
  log?: Logger;
  now?: () => number;
}

const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;

/** Track RF58: fells of one tree that reached no stand and could not pillar with a hostile near before it is left. */
export const HOSTILE_TREE_TRIES = 3;

/**
 * Why a gather found no tree: none in the search radius, or the ones there all stand in the base (protectRadius round
 * home: BotSkills.findTrees leaves the owner's own trees and log builds there alone).
 */
export function noTreesLine(radius: number, left: { base: number; baseRadius: number }, kind?: string): string {
  if (kind !== undefined) return `no ${kind} trees within ${radius} blocks${left.base > 0 ? ' outside the base' : ''} (only ${kind} logs count; !get log takes any kind)`;
  if (left.base <= 0) return `no trees within ${radius} blocks`;
  const n = left.base === 1 ? 'the 1 tree' : `the ${plural(left.base, 'tree')}`;
  return `no trees within ${radius} blocks outside the base: ${n} near ${left.base === 1 ? 'stands' : 'stand'} within ${left.baseRadius} blocks of home, where I fell none (!set protectRadius makes the base smaller, or send me further out)`;
}

/** Track RF4: a run shorter than this gives no rate (a 0 s run said `122400000/h`). */
export const RATE_MIN_S = 10;

/** Track RF4: `n` an hour over `seconds`, or undefined for a run under RATE_MIN_S. */
export function perHour(n: number, seconds: number): number | undefined {
  return Number.isFinite(seconds) && seconds >= RATE_MIN_S ? Math.round((n / seconds) * 3600) : undefined;
}

/** Track RF11: a log of the kind asked for (`kind`: a wood kind, `oak`), or of any kind without one. */
export function logCounts(name: string | undefined, kind?: string): boolean {
  const k = logKind(name?.replace(/^minecraft:/, ''));
  return k !== undefined && (kind === undefined || k === kind);
}

/** Logs carried in the player inventory (Track RF11: of `kind` only, when given). */
export function logsIn(slots: readonly (ItemStack | null)[], kind?: string): number {
  let n = 0;
  for (const s of slots.slice(0, 36)) if (s && logCounts(s.name, kind)) n += s.count;
  return n;
}

/**
 * Track RF8 (W12): the logs the bot holds: loose, and inside the shulker boxes it carries (their NBT). The stash step boxes
 * the gather's own logs when the inventory fills; counted loose only they were lost (`!stop` said `gather 0/64 logs` with
 * 31 logs boxed).
 */
export function logsHeld(inv: { readonly slots: readonly (ItemStack | null)[]; rawItem?(window: number, slot: number): unknown }, kind?: string): number {
  let n = logsIn(inv.slots, kind);
  inv.slots.slice(0, 36).forEach((s, i) => {
    if (!s || !isShulkerBox(s.name) || !inv.rawItem) return;
    for (const [name, c] of Object.entries(shulkerContents(inv.rawItem(0, i)))) if (logCounts(name, kind)) n += c * s.count;
  });
  return n;
}

/**
 * Track RF11: a forest worth a walk for `kind`: one of its logs (the first 32 looked at) is of that kind, or some are not
 * loaded (remembered: the kind unknown). A forest whose loaded logs are all of other kinds gives nothing that counts.
 */
export function forestHasKind(cluster: Pick<LogCluster, 'logs'>, kind: string | undefined, blockAt: ((p: Vec3) => { name: string } | undefined) | undefined): boolean {
  if (kind === undefined || !blockAt) return true;
  let unknown = false;
  for (const p of cluster.logs.slice(0, 32)) {
    const b = blockAt(p);
    if (!b) unknown = true;
    else if (logCounts(b.name, kind)) return true;
  }
  return unknown;
}

export class GatherWoodTask {
  readonly name = 'gather';
  state: GatherState = 'idle';
  readonly stats: GatherStats = newStats();
  opts: GatherOptions | undefined;
  lastError: string | undefined;
  private readonly d: GatherDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  /** Generation of the run loop; stop() / start() bump it so an old loop ends. */
  private gen = 0;
  private paused = false;
  private resumeFns: (() => void)[] = [];
  private readonly treeFails = new Map<string, number>();
  /** Track RF58: fells of a tree that ended `hostile_near` with no log off it (HOSTILE_TREE_TRIES). */
  private readonly hostileFails = new Map<string, number>();
  /** Track RF58: a forest walk found the start shut in: the run ends with it. */
  private shutAt: { at: Vec3; places: number; door?: string } | undefined; // (Track RF61: `door`)
  /** Track RF7 (W7): the trunk columns (x z) of the trees this run took logs from: each counts once in treesFelled. */
  private readonly felled: { x: number; z: number }[] = [];
  /** Drops given up on this run (on the leaves, no way there), where each lay: not walked to again until it moves. */
  private readonly missed = new Map<bigint, Vec3>();
  private readonly doneFns = new Set<(s: GatherState) => void>();
  private c0 = 0;
  private origin: Vec3 | undefined;
  /** Track RF11: the base of the tree it works at (the last one chosen): where it walks next (walkGoal). */
  private treeAt: Vec3 | undefined;
  /** remembered / far forests, and the cluster the last forest walk went to (until a tree is felled there). */
  private forests: ForestFinder | undefined;
  private forest: LogCluster | undefined;
  /** the stash step when the inventory fills (skills/container/stash.ts, docs/get.md); set by commands-get. */
  stash: { ifFull(job: { label?: string; chest?: Vec3 | undefined; wanted?: (name: string) => boolean }): Promise<boolean> } | undefined;
  /** Still full after the stash step and no chest of its own: a trip home and back (skills/home/trip.ts); set by commands-home. */
  trip: ((job: TripJob) => Promise<TripResult>) | undefined;

  constructor(deps: GatherDeps) {
    this.d = deps;
    this.log = deps.log ?? silentLogger;
    this.now = deps.now ?? (() => Date.now());
  }

  /** walk to remembered or far forests when no tree is within the search radius (undefined: off). */
  useForests(f: ForestFinder | undefined): void {
    this.forests = f;
  }

  get running(): boolean {
    return !['idle', 'done', 'failed', 'stopped'].includes(this.state);
  }

  /** Track RF11: where the run works next (the tree it is at, else the centre of its search): a junk throw lands away from it. */
  walkGoal(): Vec3 | undefined {
    return this.running ? (this.treeAt ?? this.origin) : undefined;
  }

  /** Start (or restart with new options). Resolves when the run ends (done, failed or stopped). */
  start(opts: GatherOptions): Promise<GatherState> {
    if (!Number.isInteger(opts.target) || opts.target <= 0) throw new Error(`target must be a positive integer, got ${opts.target}`);
    this.gen++;
    // a new run never inherits a pause. The afk task keeps one GatherWoodTask for every `!gather`; a run
    // stopped while paused (the flight on foot or the night rule holding the body, then `!get stop`, or the job's flight
    // rule ending the step) left `paused` set, and the next run waited in its loop for a resume that never came:
    // `gather 0/2 logs (find, 0 trees)` and nothing logged after its start (an e2e, 3 of 3 and 3 of 5)
    this.paused = false;
    this.wake();
    this.d.skills.cancel();
    this.opts = opts;
    Object.assign(this.stats, newStats());
    this.stats.startedAt = this.now();
    this.stats.startCarried = opts.more && !opts.chest ? logsHeld(this.d.inventory, opts.kind) : 0;
    this.c0 = this.d.corrections();
    this.treeFails.clear();
    this.hostileFails.clear();
    this.shutAt = undefined;
    this.felled.length = 0;
    this.missed.clear();
    this.lastError = undefined;
    this.forest = undefined;
    this.origin = opts.origin ?? opts.chest;
    this.treeAt = undefined;
    this.state = 'find';
    this.log.info(`gather: target ${plural(opts.target, opts.kind ? `${opts.kind} log` : 'log')}, chest ${opts.chest ? key(opts.chest) : 'none'}, search radius ${opts.searchRadius ?? 48}`);
    const gen = this.gen;
    return this.run(gen).catch((e: unknown) => {
      this.lastError = e instanceof Error ? e.message : String(e);
      this.log.error(`gather: ${this.lastError}`);
      return this.end(gen, 'failed');
    });
  }

  stop(): void {
    if (!this.running) return;
    this.gen++;
    this.paused = false; // the pause ends with the run
    this.d.skills.cancel();
    this.end(this.gen, 'stopped');
    this.wake();
  }

  /** Death: cancel the running skill and wait for resume(). */
  pause(why = 'dead'): void {
    if (!this.running) return;
    this.paused = true;
    this.stats.deaths += why === 'dead' ? 1 : 0;
    this.state = 'dead';
    this.d.skills.cancel();
    this.log.warn(`gather: paused (${why})`);
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (this.state === 'dead') this.state = 'find';
    this.log.info('gather: resumed');
    this.wake();
  }

  onDone(fn: (s: GatherState) => void): () => void {
    this.doneFns.add(fn);
    return () => this.doneFns.delete(fn);
  }

  status(): Record<string, unknown> {
    const s = this.stats;
    const end = s.finishedAt ?? this.now();
    const elapsedS = s.startedAt ? (end - s.startedAt) / 1000 : 0;
    return {
      state: this.state,
      target: this.opts?.target ?? null,
      chest: this.opts?.chest ?? null,
      carried: logsIn(this.d.inventory.slots, this.opts?.kind),
      elapsedS: +elapsedS.toFixed(1),
      logsPerHour: perHour(this.gathered(), elapsedS) ?? 0,
      lastError: this.lastError ?? null,
      ...s,
    };
  }

  /** `key value` parts for !status. */
  statusLine(): Record<string, string | number> {
    const st = this.status();
    return {
      task: 'gather',
      state: this.state,
      logs: `${this.stats.deposited}/${this.opts?.target ?? 0}`,
      carried: st.carried as number,
      trees: this.stats.treesFelled,
      corrections: this.stats.corrections,
      deaths: this.stats.deaths,
    };
  }

  /**
   * Track RF4: the logs this run got: put into the chest, or (no chest) carried now and stored by its trips home, less
   * what was carried at the start of a `more` run. A run with no chest that ended short used to say `0 logs deposited`.
   */
  gathered(): number {
    if (this.opts?.chest) return this.stats.deposited;
    return Math.max(0, logsHeld(this.d.inventory, this.opts?.kind) + this.stats.storedHome - this.stats.startCarried);
  }

  // ---- the loop ----------------------------------------------------------------------------------

  private end(gen: number, state: GatherState): GatherState {
    if (gen !== this.gen && state !== 'stopped') return this.state;
    this.state = state;
    this.stats.finishedAt = this.now();
    this.stats.corrections = this.d.corrections() - this.c0;
    const s = this.status();
    const rate = perHour(this.gathered(), Number(s.elapsedS));
    const got = this.opts?.chest ? `${plural(this.stats.deposited, 'log')} deposited` : `${plural(this.gathered(), 'log')} gathered, ${String(s.carried)} carried`;
    this.log.info(
      `gather: ${state} after ${String(s.elapsedS)} s: ${got}${rate === undefined ? '' : ` (${rate}/h)`}, ${this.stats.logsBroken} broken, ` +
        `${plural(this.stats.treesFelled, 'tree')}, ${plural(this.stats.trips, 'trip')}, ${plural(this.stats.corrections, 'correction')}, ${plural(this.stats.deaths, 'death')}${this.lastError ? ` (${this.lastError})` : ''}`,
    );
    for (const fn of [...this.doneFns]) fn(state);
    return state;
  }

  private wake(): void {
    for (const fn of this.resumeFns.splice(0)) fn();
  }

  private waitResume(): Promise<void> {
    return new Promise((resolve) => this.resumeFns.push(resolve));
  }

  private alive(gen: number): boolean {
    return gen === this.gen;
  }

  private async run(gen: number): Promise<GatherState> {
    const o = this.opts!;
    const minFree = o.minFreeSlots ?? 2;
    let noTree = 0;
    let depositFailsInARow = 0;
    while (this.alive(gen)) {
      this.stats.corrections = this.d.corrections() - this.c0;
      if (this.paused) {
        await this.waitResume();
        continue;
      }
      if (!this.d.ready()) {
        this.state = 'waiting';
        await this.d.waitTicks(20);
        continue;
      }
      this.origin ??= this.d.position();
      const carried = logsIn(this.d.inventory.slots, o.kind);
      const need = o.target - this.stats.deposited;
      if (!o.chest && this.gathered() >= o.target) {
        this.stats.deposited = this.gathered();
        return this.end(gen, 'done');
      }
      if (o.chest && need <= 0) return this.end(gen, 'done');
      const full = this.d.inventory.freeSlots().length < minFree;
      if (full) this.stats.inventoryFull++;
      if (full && this.stash && !(o.chest && carried > 0)) {
        // the stash step (chest, shulker box, drop junk); still full: the job ends. Track RF8: logs it boxed still count
        // (logsHeld); logs it put into a stash chest count as stored
        const h0 = logsHeld(this.d.inventory, o.kind);
        const stashed = await this.stash.ifFull({ label: 'gather', chest: o.chest, wanted: isLog });
        if (!o.chest) this.stats.storedHome += Math.max(0, h0 - logsHeld(this.d.inventory, o.kind));
        if (stashed) continue;
        if (this.trip && !o.chest) {
          const h1 = logsHeld(this.d.inventory, o.kind);
          const r = await this.trip({ label: 'gather', cancelled: () => !this.alive(gen) || this.paused });
          if (!this.alive(gen)) break;
          // (the logs it stored: by name, or what left the inventory with a box stored whole)
          let logs = 0;
          for (const [n, c] of Object.entries(r.stored)) if (logCounts(n, o.kind)) logs += c;
          this.stats.storedHome += Math.max(logs, h1 - logsHeld(this.d.inventory, o.kind));
          if (r.ok || r.interrupted) continue;
          this.lastError = r.why ?? 'inventory full';
          return this.end(gen, 'failed');
        }
        this.lastError = 'inventory full';
        return this.end(gen, 'failed');
      }
      if (o.chest && carried > 0 && (carried >= need || full)) {
        const ok = await this.depositTrip(gen, o.chest);
        if (!this.alive(gen)) break;
        if (!ok) {
          if (this.paused) continue;
          depositFailsInARow++;
          if (depositFailsInARow >= 3) {
            this.lastError = 'deposit failed 3 times in a row';
            return this.end(gen, 'failed');
          }
          await this.d.waitTicks(40);
        } else {
          depositFailsInARow = 0;
        }
        continue;
      }
      if (full && !o.chest) {
        this.lastError = 'inventory full and no chest';
        return this.end(gen, 'failed');
      }

      // collect/sweep.ts: logs lying within 8 blocks first (own drops left, the owner's dropped wood)
      if (this.d.entities && (await sweepItems((r, t, c) => this.d.skills.collect(r, t, c), isWoodDrop, { entities: this.d.entities, position: this.d.position, hard: isLog, missed: this.missed }))?.pickedUp) continue;
      if (!this.alive(gen)) break;

      // find-tree
      this.state = 'find';
      const pos = this.d.position() ?? this.origin!;
      const left = { base: 0, baseRadius: 0 };
      const trees = this.d.skills
        .findTrees(o.searchRadius ?? 48, { origin: this.origin ?? pos, left })
        .filter((t) => (this.treeFails.get(key(t.base)) ?? 0) < (o.treeAttempts ?? 2))
        // Track RF11: with a kind asked for, its trees only (another kind's logs would not count)
        .filter((t) => o.kind === undefined || t.kind === o.kind);
      if (trees.length === 0) {
        // a remembered (or just far) forest
        const walk = await this.walkToForest(gen, pos, o);
        if (!this.alive(gen)) break;
        if (this.shutAt) {
          this.lastError = shutWords(this.shutAt.at, this.shutAt.places, this.shutAt.door);
          return this.end(gen, 'failed');
        }
        if (walk === 'walked' || walk === 'interrupted' || walk === 'failed') continue;
        noTree++;
        if (carried > 0 && o.chest) {
          await this.depositTrip(gen, o.chest);
          continue;
        }
        if (noTree >= (o.noTreeRounds ?? 5)) {
          this.lastError = noTreesLine(o.searchRadius ?? 48, left, o.kind);
          return this.end(gen, 'failed');
        }
        this.state = 'waiting';
        await this.d.waitTicks(100);
        continue;
      }
      noTree = 0;
      const dist = (t: Tree) => Math.hypot(t.base.x + 0.5 - pos.x, t.base.y - pos.y, t.base.z + 0.5 - pos.z);
      const tree = [...trees].sort((a, b) => dist(a) - dist(b))[0]!;
      this.treeAt = { ...tree.base };

      // fell (the feller walks to the tree itself)
      this.state = 'fell';
      const f = await this.d.skills.fellTree(tree, { allowDig: o.allowDig });
      if (!this.alive(gen)) break;
      this.stats.logsBroken += f.broken.length;
      this.stats.repaths += f.repaths;
      this.stats.digFailures += f.digFailures;
      if (f.broken.length > 0) this.forest = undefined; // the forest yielded logs
      // Track RF7 (W7): a tree counts once logs came off it, also when its felling was cut short (a guard fight) and its
      // rest felled after the resume; on the Realm `1 tree` was said with two felled, the first one cut short
      if (f.broken.length > 0 && !this.felled.some((c) => Math.abs(c.x - tree.base.x) <= 1 && Math.abs(c.z - tree.base.z) <= 1)) {
        this.felled.push({ x: tree.base.x, z: tree.base.z });
        this.stats.treesFelled++;
      }
      // Track RF58 (Realm check 54): the walks never left the start, shut in: the job ends at once and says so (before:
      // the same oak tried 82 times in 226 s, then `no oak trees within 48 blocks`)
      if (f.reason === 'shut_in' && f.shut) {
        this.lastError = shutWords(f.shut.at, f.shut.places, f.shut.door);
        return this.end(gen, 'failed');
      }
      // Track RF58: a tree whose fell ends `hostile_near` with no stand reached is tried a few times, not without end
      if (!f.ok && f.reason === 'hostile_near' && f.broken.length === 0) {
        const n = (this.hostileFails.get(key(tree.base)) ?? 0) + 1;
        this.hostileFails.set(key(tree.base), n);
        if (n >= HOSTILE_TREE_TRIES) {
          this.treeFails.set(key(tree.base), o.treeAttempts ?? 2);
          this.stats.treesFailed++;
          this.log.warn(`gather: tree at ${key(tree.base)}: no stand reached and no pillar with a hostile near, ${plural(n, 'time')}: left`);
        }
      }
      if (!f.ok && f.reason !== 'interrupted' && f.reason !== 'hostile_near') {
        this.stats.treesFailed++;
        this.treeFails.set(key(tree.base), (this.treeFails.get(key(tree.base)) ?? 0) + 1);
        this.log.warn(`gather: tree at ${key(tree.base)}: ${f.reason ?? 'failed'} (${plural(f.left.length, 'log')} left)`);
      }
      if (this.paused) continue;

      // collect
      this.state = 'collect';
      this.stats.collectRounds++;
      const saplingsBefore = this.saplings();
      const c = await this.d.skills.collect(o.collectRadius ?? 8, o.collectTicks ?? 300, {
        origin: { x: tree.base.x + 0.5, y: tree.base.y, z: tree.base.z + 0.5 },
        // a log on a ledge or caught in another canopy: one walk that may dig and place (decision 0051)
        hard: true,
        hardFilter: (i) => isLog(i.name),
        missed: this.missed,
      });
      if (!this.alive(gen)) break;
      this.stats.saplings += Math.max(0, this.saplings() - saplingsBefore);
      if (!c.ok && c.reason === 'inventory_full') this.stats.inventoryFull++;
    }
    return this.state;
  }

  private saplings(): number {
    let n = 0;
    for (const s of this.d.inventory.slots) if (s?.name.endsWith('_sapling')) n += s.count;
    return n;
  }

  /**
   * no tree within the search radius. The cluster the last walk went to yielded nothing:
   * blacklist it. Then walk to the nearest log cluster (loaded farther away, or remembered by the
   * world cache) with an `any` goal near its nearest logs; the search continues from there.
   */
  private async walkToForest(gen: number, pos: Vec3, o: GatherOptions): Promise<'walked' | 'none' | 'failed' | 'interrupted'> {
    const f = this.forests;
    if (!f) return 'none';
    if (this.forest) {
      this.blacklistForest(this.forest, 'no tree found there');
      this.forest = undefined;
    }
    if (this.stats.forestWalks >= (o.maxForestWalks ?? 8)) return 'none';
    // the trees with a log inside the base are never felled (findTrees leaves them out): a forest of them is no forest
    // to walk to (Track RF57: the same rule, tree by tree: treeExcluded, fellableLogs)
    const inBase = this.d.skills.inBase?.bind(this.d.skills);
    const blockAt = f.blockAt?.bind(f);
    const fellable = (x: LogCluster): LogCluster => (inBase ? { ...x, logs: fellableLogs(blockAt as BlockLookup | undefined, x.logs, (p) => inBase(p), (p, m) => inBase(p, m)) } : x);
    let cluster: LogCluster | undefined;
    for (const k0 of f.clusters(pos, o.forestRadius ?? 256).map(fellable)) {
      let k = k0;
      if (k.logs.length === 0) continue;
      // Track RF7 (W15): logs in a building are no forest: dropped (blacklisted, not walked to again)
      if (!forestHasKind(k, o.kind, blockAt)) continue; // Track RF11: none of its loaded logs of the kind asked for
      // Track RF58: lone branch logs with no trunk down to the ground: no forest (blacklisted, not walked to again)
      const grounded = groundedLogs(blockAt as BlockLookup | undefined, k.logs);
      if (grounded.length === 0) {
        this.blacklistForest(k, 'no trunk down to the ground (branch logs only)');
        continue;
      }
      if (grounded.length < k.logs.length) k = { ...k, logs: grounded, center: meanOf(grounded) };
      const built = blockAt ? builtForest(k, blockAt) : undefined;
      if (built) {
        this.blacklistForest(k, `a building, not a forest: ${built}`);
        continue;
      }
      cluster = k;
      break;
    }
    if (!cluster) return 'none';
    // Track RF57 (Realm check 53): aimed at logs of the kind asked for (`!gather 16 birch` walked 101.5 blocks to an oak
    // trunk, then 25 more to the first birch: the cluster's first 8 logs were of any kind)
    const aim = o.kind && blockAt ? cluster.logs.filter((p) => logCounts(blockAt(p)?.name ?? '', o.kind)) : [];
    const members = (aim.length ? aim : cluster.logs).slice(0, 8).map((p) => ({ type: 'near' as const, p: { x: p.x + 0.5, y: p.y, z: p.z + 0.5 }, r: 4 }));
    const c = forestAnchor(cluster); // (Track RF7: on a log it found, never inside built blocks)
    this.log.info(
      `gather: no tree within ${o.searchRadius ?? 48} blocks; walking to a forest of ${plural(cluster.logs.length, 'log')} (${cluster.cached} remembered) ` +
        `at ${Math.round(c.x)} ${Math.round(c.y)} ${Math.round(c.z)}, ${cluster.distance.toFixed(0)} blocks away`,
    );
    this.state = 'find';
    const g = await this.d.skills.goto({ type: 'any', goals: members }, { timeoutTicks: 1200 + Math.round(cluster.distance * 20) });
    if (!this.alive(gen)) return 'interrupted';
    if (!g.ok && (g.reason === 'interrupted' || this.paused)) return 'interrupted';
    this.stats.forestWalks++;
    if (!g.ok && g.shut) {
      this.shutAt = { at: this.d.position() ?? pos, places: g.shut, ...(g.shutDoor ? { door: g.shutDoor } : {}) }; // (Track RF58: run ends with the words; Track RF61: the door)
      return 'failed';
    }
    if (!g.ok) {
      this.blacklistForest(cluster, `walk: ${g.reason}`);
      return 'failed';
    }
    this.forest = cluster;
    this.origin = { x: Math.floor(c.x), y: Math.floor(c.y), z: Math.floor(c.z) };
    return 'walked';
  }

  private blacklistForest(cluster: LogCluster, why: string): void {
    this.stats.forestsBlacklisted++;
    for (const p of cluster.logs) this.forests?.blacklist?.(p, why);
    const c = cluster.center;
    this.log.warn(`gather: forest at ${Math.round(c.x)} ${Math.round(c.y)} ${Math.round(c.z)} (${plural(cluster.logs.length, 'log')}) blacklisted: ${why}`);
  }

  /** goto chest -> open -> deposit logs -> close. */
  private async depositTrip(gen: number, chest: Vec3): Promise<boolean> {
    this.state = 'to_chest';
    this.stats.trips++;
    const g = await this.d.skills.goto({ type: 'near', p: { x: chest.x + 0.5, y: chest.y, z: chest.z + 0.5 }, r: 2 }, { timeoutTicks: 4000 });
    if (!this.alive(gen)) return false;
    if (!g.ok) {
      this.stats.depositFailures++;
      this.lastError = `goto chest: ${g.reason}`;
      this.log.warn(`gather: ${this.lastError}`);
      return false;
    }
    this.state = 'deposit';
    const o = await this.d.skills.open(chest);
    if (!this.alive(gen)) return false;
    if (!o.ok) {
      this.stats.depositFailures++;
      this.lastError = `open chest: ${o.reason}`;
      this.log.warn(`gather: ${this.lastError}`);
      return false;
    }
    const kind = this.opts?.kind;
    const r = await this.d.skills.deposit(o.view, (i) => logCounts(i.name, kind));
    let moved = 0;
    for (const [name, n] of Object.entries(r.moved)) if (logCounts(name, kind)) moved += n;
    this.stats.deposited += moved;
    await this.d.skills.closeContainer(o.view);
    this.log.info(`gather: deposited ${plural(moved, 'log')} (${this.stats.deposited}/${this.opts?.target ?? 0})${r.ok ? '' : ` - ${r.reason}`}`);
    if (!r.ok) {
      this.stats.depositFailures++;
      this.lastError = `deposit: ${r.reason}`;
      return moved > 0;
    }
    return true;
  }
}

function newStats(): GatherStats {
  return {
    startedAt: undefined,
    finishedAt: undefined,
    deposited: 0,
    storedHome: 0,
    startCarried: 0,
    logsBroken: 0,
    treesFelled: 0,
    treesFailed: 0,
    trips: 0,
    depositFailures: 0,
    collectRounds: 0,
    inventoryFull: 0,
    corrections: 0,
    repaths: 0,
    digFailures: 0,
    deaths: 0,
    saplings: 0,
    forestWalks: 0,
    forestsBlacklisted: 0,
  };
}

/** forests are searched in this vertical window around the bot (logs deep underground, e.g. an ancient city, are no forest). */
export const FOREST_MAX_BELOW = 24;
export const FOREST_MAX_ABOVE = 48;

/**
 * the ForestFinder over a World (loaded logs and, with a world cache attached, remembered
 * ones; the cache is read at call time) and the navigator's blacklist (a blacklisted log is
 * skipped by the clusters and by BotSkills.findTrees).
 */
export function cachedForests(
  world: Parameters<typeof findLogClusters>[0],
  blacklist?: { blocked(p: Vec3): boolean; failBlock(p: Vec3, why?: string): boolean; has(key: string): boolean; failures: number },
): ForestFinder {
  return {
    clusters: (origin, radius) =>
      findLogClusters(world, origin, radius, { maxBelow: FOREST_MAX_BELOW, maxAbove: FOREST_MAX_ABOVE, ...(blacklist ? { skip: (p: Vec3) => blacklist.blocked(p) } : {}) }),
    // Track RF7 (W15): the loaded blocks round a forest's logs (a World has blockAt)
    ...(typeof (world as { blockAt?: unknown }).blockAt === 'function' ? { blockAt: (p: Vec3) => (world as unknown as { blockAt(p: Vec3): { name: string } | undefined }).blockAt(p) } : {}),
    blacklist: blacklist
      ? (p, why) => {
          // NavBlacklist skips a key after `failures` failures: count them all now (nothing to retry there)
          for (let i = 0; i < blacklist.failures && !blacklist.blocked(p); i++) blacklist.failBlock(p, why);
        }
      : undefined,
  };
}

/** give the gather task of the afk task (`!gather`) the remembered forests (one call from tasks/registry.ts). */
export function useCachedForests(task: GatherWoodTask | undefined, world: Parameters<typeof findLogClusters>[0] | undefined, blacklist?: Parameters<typeof cachedForests>[1]): void {
  if (task && world) task.useForests(cachedForests(world, blacklist));
}

/** `x,y,z` or `x y z` -> block position. */
export function parseBlockPos(s: string | undefined): Vec3 | undefined {
  if (!s) return undefined;
  const parts = s.split(/[,\s]+/).filter(Boolean).map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return undefined;
  const [x, y, z] = parts as [number, number, number];
  return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
}

// ---- CLI task -------------------------------------------------------------------------------------

const GATHER_CLI: ParseArgsOptionsConfig = {
  'target-logs': { type: 'string' },
  chest: { type: 'string' },
  'search-radius': { type: 'string' },
  'exit-when-done': { type: 'boolean' },
  'allow-dig': { type: 'string' },
};

export const gatherTask: TaskDefinition = {
  name: 'gather',
  summary: 'gather wood: fell trees, collect logs, store them in a chest (!gather N, !gather stop)',
  defaultUsername: 'WoodBot',
  cliOptions: GATHER_CLI,
  usage: `  --target-logs <n>        start at once: put n logs into the chest (else wait for !gather N)
  --chest <x,y,z>          the chest (block position); !gather N x y z overrides it
  --search-radius <n>      tree search radius around the chest (default 48)
  --exit-when-done         disconnect and exit 0 when the target is reached (exit 1 on failure)
  --allow-dig <names>      blocks besides logs the feller may dig, comma list (default none)`,
  create(ctx: TaskContext): RunningTask {
    const log = ctx.logger('gather');
    const values = ctx.values;
    const cfg = ctx.taskConfig;
    const num = (v: unknown): number | undefined => (v === undefined || v === null || v === '' ? undefined : Number(v));
    const target = num(values['target-logs'] ?? cfg.targetLogs);
    const chestArg = (values.chest ?? cfg.chest) as string | Vec3 | undefined;
    let chest = typeof chestArg === 'string' ? parseBlockPos(chestArg) : chestArg;
    if (typeof chestArg === 'string' && !chest) throw new Error(`--chest must be x,y,z, got "${chestArg}"`);
    const radius = num(values['search-radius'] ?? cfg.searchRadius) ?? 48;
    if (target !== undefined && (!Number.isInteger(target) || target <= 0)) throw new Error(`--target-logs must be a positive integer`);
    const exitWhenDone = values['exit-when-done'] === true || cfg.exitWhenDone === true;
    const allowRaw = values['allow-dig'] ?? cfg.allowDig;
    const allowList = new Set((Array.isArray(allowRaw) ? allowRaw.map(String) : typeof allowRaw === 'string' ? allowRaw.split(',') : []).map((n) => n.trim().replace(/^minecraft:/, '')).filter(Boolean));
    const allowDig = allowList.size ? (name: string) => allowList.has(name) : undefined;

    const mob = ctx.mobility();
    const hotbar = new Hotbar(ctx.conn, { inventory: mob.world.inventory, runtimeId: () => mob.world.self.runtimeId });
    const containers = new Containers(ctx.conn, mob.world.inventory, { logger: log });
    mob.skills.attach({ hotbar, containers, source: ctx.conn });
    const respawn = ctx.respawn();
    const gather = new GatherWoodTask({
      skills: mob.skills,
      inventory: mob.world.inventory,
      position: () => mob.position(),
      ready: () => ctx.conn.state === 'spawned' && mob.loop.state.ready && !respawn.dead,
      waitTicks: (n) => (ctx.conn.state === 'spawned' ? mob.loop.waitTicks(n) : new Promise((r) => setTimeout(r, n * 50))),
      corrections: () => mob.loop.state.corrections,
      entities: () => mob.world.entities, // the floor sweep
      log,
    });
    gather.useForests(cachedForests(mob.world, mob.skills.nav.blacklist)); // remembered forests
    respawn.onEvent((e) => {
      if (e.kind === 'death') gather.pause('dead');
    });
    respawn.afterRespawn(async (_feet, _death, signal) => {
      await mob.world.waitForChunks(2, { timeoutMs: 10_000 }).catch(() => undefined);
      await mob.loop.waitTicks(10);
      if (!signal.aborted) gather.resume();
    });
    const begin = (n: number, at: Vec3 | undefined, more = false, kind?: string) => {
      if (at) chest = at;
      void gather.start({ target: n, chest, searchRadius: radius, allowDig, ...(more ? { more } : {}), ...(kind ? { kind } : {}) });
    };
    if (exitWhenDone) {
      gather.onDone((s) => {
        if (s === 'stopped') return;
        log.info(`gather ${s}; exiting (--exit-when-done)`);
        process.exitCode = s === 'done' ? 0 : 1;
        // index.ts finishes cleanly (disconnect, metrics) on SIGTERM; exit code 1 for a failure.
        setTimeout(() => {
          if (s === 'done') process.emit('SIGTERM', 'SIGTERM');
          else process.exit(1);
        }, 500);
      });
    }
    registerGatherCommands(ctx.chat, {
      start: (n, at, more, kind) => {
        const c = at ?? chest;
        begin(n, at, more, kind);
        return `gathering ${plural(n, kind ? `${kind} log` : 'log')}${c ? ` into the chest at ${c.x} ${c.y} ${c.z}` : ' (no chest: keeping them)'}`;
      },
      stop: () => {
        const was = gather.running;
        gather.stop();
        return was ? `stopped (${plural(gather.gathered(), 'log')} ${gather.opts?.chest ? 'deposited' : 'gathered'})` : 'not gathering';
      },
      status: () => {
        const s = gather.status();
        return `gather: ${String(s.state)}, ${gather.stats.deposited}/${gather.opts?.target ?? 0} logs, carried ${String(s.carried)}, ${plural(gather.stats.treesFelled, 'tree')}, ${String(s.elapsedS)} s`;
      },
    });
    let started = false;
    return {
      name: 'gather',
      start: () => {
        if (target !== undefined && !started) {
          started = true;
          begin(target, undefined);
        }
      },
      stop: () => {
        gather.stop();
        containers.dispose();
        hotbar.dispose();
        mob.dispose();
      },
      status: () => ({ ...gather.status(), skills: mob.skills.status().running ?? null, respawn: respawn.status() }),
      position: () => mob.position(),
      statusLine: () => gather.statusLine(),
      alive: () => !respawn.dead,
    };
  },
};
