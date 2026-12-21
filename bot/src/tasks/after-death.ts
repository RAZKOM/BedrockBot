// Track RF36 (docs/survival.md "After a respawn", docs/dev/death.md "The bot's own death"): after a death that lost the
// bot's things, the way home, the pick-up of its own drops and the re-kit come before every chore.
//
// On the Realm (RC36, keepInventory off for the check) the bot respawned by home with nothing, and the food chore started
// a hunt at once, bare-handed and with no armour, 110 blocks off for 2 minutes; the trip home it cut short ended there and
// the vault's re-kit judged `I carry no ender chest and know none near` from where the hunt had ended, with no retry. At
// home 64 of its rockets lay 3 to 6 blocks from the death spot for 4 minutes, and standing 6 blocks from its own drops
// for 30 s it took none: nothing picked them up but the walks that passed over them.
//
//   what it carried   the inventory before the server's clear (deathSnapshot: the clear's slot by slot states,
//                     within CLEAR_BURST_MS of the death event, stepped back over)
//                     (a rolling snapshot over the main inventory, the armour and the offhand: AfterDeath.slots)
//   lost              the world drops inventories (game rule keepInventory false; unknown: the respawned inventory
//                     holds fewer stacks than the snapshot) and the snapshot held something
//   the hold          from the respawn of such a death until the respawn's hooks are over (the trip home, then the
//                     vault's re-kit or its reason; RespawnController.afterHooks), a new death, or AFTER_DEATH_HOLD_MS:
//                     ProcessManager.own holds every chore but `drops` (the walk home is never held; a user's command
//                     runs as ever)
//   the sweep         `drops` (DropSweep, auto, PRIORITY.chore + 2: before the walk home and every chore): while the bot
//                     is within DEATH_SWEEP_NEAR of the spot in its dimension and item actors of the kinds it carried lie
//                     within DEATH_COLLECT_RADIUS (8) of the spot (seen, so not despawned), the collect walks to them
//                     from the spot (plain walks; one no near way reaches is left); SWEEP_TRIES rounds a death; the
//                     re-kit waits for it (`settle`), so it fills only what is still missing
//   own drops         a pickup of a stack the death dropped (its name, wear and enchantments) is the bot's own again,
//                     never mob loot (`ownDrop`, skills/inventory/owned.ts)
//   the list          (Track RF39) each pickup crosses its stack off the death's list (`left`): the same identity
//                     first, then the same name, by count; every pickup, gear or not (on the Realm the sweep's own
//                     crossbow, enchanted, was never crossed off, and a mob's plain crossbow 2.9 min later matched it by
//                     name as `of mine`). The sweep's gains that no pickup event crossed off are crossed off by name at
//                     its end (`crossOff`, the identities carried first), and a sweep that leaves none ends the list
//                     (`endList`): a piece picked up after that is loot again.
//   where they lie    (Track RF39) once the respawn's hooks are over (or the hold's time ran out), drops still on the
//                     list farther than DEATH_SWEEP_NEAR (or in another dimension) are said once in a short line with
//                     their despawn time (`dropsWhereLine`): `my things lie at 426 77 -74 (108 off) for about 4 min
//                     more: !goto death fetches them`; the walk there brings the bot within the sweep's reach.
import { DEATH_COLLECT_RADIUS, DROP_ACTIVE_RANGE, DROP_DESPAWN_MS, dropsLost } from '../skills/items/death-return.ts';
import { dimensionWords } from '../chat/commands-nav.ts';
import { gearKey } from '../skills/inventory/owned.ts';
import { itemsOfKind } from '../skills/collect/sweep.ts';
import type { CollectOptions, CollectResult } from '../skills/collect/collect.ts';
import { plural } from '../core/style.ts';
import { silentLogger, type Logger } from '../log.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../world/types.ts';
import { BaseProcess, PRIORITY, type ProcessStatus } from './process/manager.ts';
import type { RespawnEvent } from './respawn.ts';

/** The hold after a death lets go after this long whatever runs (ms). */
export const AFTER_DEATH_HOLD_MS = 6 * 60_000;
/** The sweep runs only while the bot is this near the death spot (blocks; it never walks back from farther). */
export const DEATH_SWEEP_NEAR = 32;
/** A death's drops are looked for this long (ms; drops in unloaded chunks do not age, those seen are there). */
export const OWN_DROPS_MS = 30 * 60_000;
/** Collect rounds a death at most. */
export const SWEEP_TRIES = 3;
/** Ticks of one round's collect at most. */
export const SWEEP_TICKS = 600;
/** The sweep's look, at most this often (ms). */
const CHECK_MS = 500;
/** The server's clear of a death: the inventory's states that began this long (ms) before the death event at most. */
export const CLEAR_BURST_MS = 1000;

/**
 * What the bot carried when it died: the inventory before the server's clear. The clear comes slot by slot, partly or
 * wholly before the death event (on bds-home the death event found 1 stack of 5 left), so from the last state back,
 * every state that began within CLEAR_BURST_MS of the death and holds no more than the one before it is the clear's,
 * and the first that is not is the inventory it died with. Not the fullest of the last seconds: a /clear and a /give
 * 2 s before the death would make it the kit of before the clear.
 */
export function deathSnapshot(states: readonly { at: number; slots: ItemStack[] }[], t: number): ItemStack[] {
  const total = (x: readonly ItemStack[]): number => x.reduce((n, s) => n + s.count, 0);
  let i = states.length - 1;
  if (i < 0) return [];
  while (i > 0 && t - states[i]!.at <= CLEAR_BURST_MS && total(states[i - 1]!.slots) >= total(states[i]!.slots)) i--;
  return states[i]!.slots;
}

/** After a respawn the body is where the respawn put it for this long (ms), whatever the model says. */
const RESPAWN_FEET_MS = 3000;
/** The snapshot of a death is the last inventory with anything in it seen this long before it (the server's clear may come first). */
const SNAP_MS = 3000;

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);
/** The item name of a gearKey. */
const nameOfKey = (k: string): string => k.slice(0, k.indexOf('|'));

type Slot = ItemStack | null | undefined;

/** Stacks in a slot list. */
export function stacksIn(slots: readonly Slot[]): number {
  return slots.reduce((a, s) => a + (s && s.count > 0 ? 1 : 0), 0);
}

/**
 * Whether a death took the bot's things: with `keepInventory` on nothing dropped; off, when it carried anything; not
 * known (no game rules read), when the respawned body holds fewer stacks than it carried.
 */
export function deathLost(keepInventory: boolean | undefined, before: readonly Slot[], after: readonly Slot[]): boolean {
  if (keepInventory === true) return false;
  const had = stacksIn(before);
  if (had === 0) return false;
  return keepInventory === false || stacksIn(after) < had;
}

export interface OwnDeath {
  n: number;
  /** ms (the deps' clock) of the death. */
  ms: number;
  spot: Vec3 | undefined;
  dimension: number;
  cause: string;
  /** What it carried (copies; the main inventory, the armour, the offhand). */
  slots: ItemStack[];
  /** The drops are lost (the respawn's judgement; undefined until the respawn). */
  lost?: boolean;
  /** Stacks of `slots` not picked up again yet, by gearKey. */
  left: Map<string, number>;
  /** Track RF39: items crossed off `left` so far, by name (the sweep's end counts what its pickups crossed off). */
  crossed: Map<string, number>;
  /** Track RF39: the sweep left none: the list is over, nothing picked up now is of the death's drops. */
  ended?: boolean;
  /** Track RF39: where the drops lie was said. */
  told?: boolean;
}

export interface AfterDeathDeps {
  respawn: { onEvent(fn: (e: RespawnEvent) => void): () => void; afterHooks(fn: () => void): void; readonly dead?: boolean };
  processes: { own(why: string, lets?: readonly string[]): () => void; add<P extends BaseProcess>(p: P): P };
  /** The main inventory, the armour worn and the offhand together. */
  allSlots: () => readonly Slot[];
  onInventory: (fn: () => void) => () => void;
  keepInventory: () => boolean | undefined;
  entities: () => ReadonlyMap<bigint, EntityInfo>;
  position: () => Vec3 | undefined;
  dimension: () => number;
  collect: (radius: number, timeoutTicks: number, opts?: CollectOptions) => Promise<CollectResult>;
  cancel: () => void;
  /** Track RF39: a line for the chat (where far drops lie); none: the log only. */
  say?: (line: string) => void;
  now?: () => number;
  log?: Logger;
}

/**
 * Track RF39: the line that says where a death's drops lie and how long they last. `near`: a player (the bot) was within
 * DROP_ACTIVE_RANGE of them since the death, so their 5-minute despawn clock ran all along (skills/items/death-return.ts);
 * else it starts when someone comes near. Undefined when the clock has run out. `goto`: the `death` waypoint leads there.
 */
export function dropsWhereLine(o: { spot: Vec3; off: number | undefined; sinceMs: number; near: boolean; dimension?: string; goto: boolean }): string | undefined {
  const at = `${Math.floor(o.spot.x)} ${Math.floor(o.spot.y)} ${Math.floor(o.spot.z)}`;
  const leftMs = DROP_DESPAWN_MS - o.sinceMs;
  if (o.near && leftMs <= 0) return undefined;
  const where = o.dimension ? ` in ${o.dimension}` : o.off !== undefined ? ` (${Math.round(o.off)} off)` : '';
  const last = o.near ? ` for about ${Math.max(1, Math.round(leftMs / 60_000))} min more` : `, for ${DROP_DESPAWN_MS / 60_000} min once I am near`;
  return `my things lie at ${at}${where}${last}${o.goto ? ': !goto death fetches them' : ''}`;
}

/** The coordinator (see the file comment). One per bot, built with the process manager. */
export class AfterDeath {
  private readonly d: AfterDeathDeps;
  private readonly now: () => number;
  private readonly log: Logger;
  private history: { at: number; slots: ItemStack[] }[] = [];
  private death: OwnDeath | undefined;
  private release: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  readonly sweep: DropSweep;
  private readonly offs: (() => void)[] = [];
  readonly stats = { deaths: 0, lost: 0, holds: 0, ownPickups: 0 };

  constructor(d: AfterDeathDeps) {
    this.d = d;
    this.now = d.now ?? (() => Date.now());
    this.log = d.log ?? silentLogger;
    this.sweep = d.processes.add(new DropSweep(this, d));
    this.look();
    this.offs.push(
      d.onInventory(() => this.look()),
      d.respawn.onEvent((e) => {
        if (e.kind === 'death') this.died(e.death.n, e.death.at, e.death.cause);
        else if (e.kind === 'respawn') this.respawned(e.feet);
      }),
    );
    d.respawn.afterHooks(() => {
      this.letGo('the respawn hooks are over');
      this.tellWhere();
    });
  }

  private copy(): ItemStack[] {
    return this.d.allSlots().flatMap((s) => (s && s.count > 0 ? [{ ...s }] : []));
  }

  /** The rolling snapshot (while alive): the inventories seen in the last SNAP_MS, and the last one before them. */
  private look(): void {
    if (this.d.respawn.dead) return;
    const t = this.now();
    this.history.push({ at: t, slots: this.copy() });
    const keep = this.history.filter((h) => t - h.at <= SNAP_MS);
    const older = this.history.filter((h) => t - h.at > SNAP_MS).at(-1);
    this.history = older ? [older, ...keep] : keep;
  }

  private died(n: number, at: Vec3 | undefined, cause: string): void {
    this.letGo('a new death');
    const slots = deathSnapshot([...this.history, { at: this.now(), slots: this.copy() }], this.now());
    this.stats.deaths++;
    const left = new Map<string, number>();
    for (const s of slots) left.set(gearKey(s), (left.get(gearKey(s)) ?? 0) + s.count);
    this.death = { n, ms: this.now(), spot: at ? { ...at } : undefined, dimension: this.d.dimension(), cause, slots: slots.map((s) => ({ ...s })), left, crossed: new Map() };
    this.sweep.newDeath();
  }

  private respawned(feet: Vec3): void {
    this.feet = { at: { ...feet }, ms: this.now() };
    const dd = this.death;
    if (!dd || dd.lost !== undefined) return;
    dd.lost = deathLost(this.d.keepInventory(), dd.slots, this.d.allSlots());
    this.history = [];
    if (!dd.lost) return;
    this.stats.lost++;
    this.stats.holds++;
    this.log.info(`after death ${dd.n}: lost ${plural(dd.slots.length, 'stack')}${dd.spot ? ` at ${Math.floor(dd.spot.x)} ${Math.floor(dd.spot.y)} ${Math.floor(dd.spot.z)}` : ''}; the way home, my drops and the re-kit come before the chores`);
    this.release = this.d.processes.own('after my death: the way home, my drops and the re-kit first', ['drops']);
    this.timer = setTimeout(() => {
      this.letGo(`${AFTER_DEATH_HOLD_MS / 60_000} min`);
      this.tellWhere();
    }, AFTER_DEATH_HOLD_MS);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** The hold lets go (the re-kit ran or said why not, a new death, the time). */
  letGo(why: string): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const r = this.release;
    this.release = undefined;
    if (r) {
      this.log.info(`after death: the chores may run again (${why})`);
      r();
    }
  }

  /** Where the respawn put the body, and when. */
  private feet: { at: Vec3; ms: number } | undefined;

  /**
   * Where the body is: the respawn's feet for RESPAWN_FEET_MS after it (the body's model may still hold the death spot
   * then: on bds-home a sweep started 60 blocks from the spot, judged from it), else the body's position.
   */
  where(): Vec3 | undefined {
    const f = this.feet;
    return f && this.now() - f.ms < RESPAWN_FEET_MS ? f.at : this.d.position();
  }

  /** The chores are held for a death now. */
  get holding(): boolean {
    return this.release !== undefined;
  }

  /** The last death, while its drops may still lie (OWN_DROPS_MS). */
  current(): OwnDeath | undefined {
    const dd = this.death;
    return dd && this.now() - dd.ms <= OWN_DROPS_MS ? dd : undefined;
  }

  /** The last death lost the bot's things (the respawn judged so). */
  lostGear(): boolean {
    return this.current()?.lost === true;
  }

  /** What the bot carried at its last death (copies), while it is recent. */
  carriedBefore(): ItemStack[] {
    return this.current()?.slots.map((s) => ({ ...s })) ?? [];
  }

  /**
   * A pickup of one of the stacks the death dropped (its name, wear, enchantments): the bot's own again (the loot marks
   * ask it; true takes that stack off the death's list).
   */
  ownDrop(item: ItemStack): boolean {
    const dd = this.current();
    if (!dd?.lost || dd.ended) return false;
    // the same identity first; else the same name (the drop's wear may be read from its NBT where the slot's came from
    // its data value), by count over as many stacks of the list as the pickup holds
    const name = bare(item.name);
    const own = gearKey(item);
    const keys = [...dd.left.keys()].filter((x) => nameOfKey(x) === name).sort((a, b) => Number(b === own) - Number(a === own));
    let n = item.count;
    for (const k of keys) if (n > 0) n -= this.take(dd, k, n);
    if (n === item.count) return false;
    this.stats.ownPickups++;
    return true;
  }

  /** Up to `n` of the list's stack `k` crossed off; how many. */
  private take(dd: OwnDeath, k: string, n: number): number {
    const have = dd.left.get(k) ?? 0;
    const c = Math.min(have, n);
    if (c <= 0) return 0;
    dd.left.set(k, have - c);
    const name = nameOfKey(k);
    dd.crossed.set(name, (dd.crossed.get(name) ?? 0) + c);
    return c;
  }

  /**
   * Track RF39: `n` of `name` picked up that no pickup event crossed off (the sweep's gains): the identities carried now
   * first, then the rest of that name. How many were crossed off.
   */
  crossOff(dd: OwnDeath, name: string, n: number): number {
    if (dd !== this.current() || !dd.lost || dd.ended) return 0;
    const carried = new Set(this.d.allSlots().flatMap((s) => (s && s.count > 0 ? [gearKey(s)] : [])));
    const keys = [...dd.left.keys()].filter((x) => nameOfKey(x) === bare(name)).sort((a, b) => Number(carried.has(b)) - Number(carried.has(a)));
    let left = n;
    for (const k of keys) if (left > 0) left -= this.take(dd, k, left);
    return n - left;
  }

  /** Track RF39: the sweep left none: the death's list is over (a piece picked up now is not of its drops). */
  endList(dd: OwnDeath, why: string): void {
    if (dd !== this.current() || dd.ended) return;
    dd.ended = true;
    const rest = [...dd.left.values()].reduce((a, b) => a + b, 0);
    dd.left.clear();
    this.log.info(`after death ${dd.n}: the list of my drops ends (${why})${rest ? `; ${plural(rest, 'item')} on it not seen picked up` : ''}`);
  }

  /**
   * Track RF39: drops still on the list that the sweep cannot reach from here (farther than DEATH_SWEEP_NEAR, or in
   * another dimension): said once a death, after the respawn's hooks (the trip home, the re-kit).
   */
  private tellWhere(): void {
    const dd = this.current();
    if (!dd?.lost || !dd.spot || dd.ended || dd.told || dropsLost(dd.cause) === 'gone') return;
    if (![...dd.left.values()].some((n) => n > 0)) return;
    const me = this.where();
    const dim = this.d.dimension();
    const other = dim !== dd.dimension;
    const off = me && !other ? Math.hypot(me.x - dd.spot.x, me.y - dd.spot.y, me.z - dd.spot.z) : undefined;
    if (!other && (off === undefined || off <= DEATH_SWEEP_NEAR)) return; // the sweep's: near enough to be picked up
    const flat = (p: Vec3 | undefined): boolean => p !== undefined && Math.hypot(p.x - dd.spot!.x, p.z - dd.spot!.z) <= DROP_ACTIVE_RANGE;
    const near = !other && flat(this.feet?.at) && flat(me);
    const line = dropsWhereLine({ spot: dd.spot, off, sinceMs: this.now() - dd.ms, near, ...(other ? { dimension: dimensionWords(dd.dimension) } : {}), goto: !other && dd.dimension === 0 });
    dd.told = true;
    if (!line) {
      this.log.info(`after death ${dd.n}: my drops at ${Math.floor(dd.spot.x)} ${Math.floor(dd.spot.y)} ${Math.floor(dd.spot.z)} have despawned by now`);
      return;
    }
    this.log.info(`after death ${dd.n}: ${line}`);
    this.d.say?.(line);
  }

  /**
   * Wait while the sweep is due or runs (the re-kit comes after it: it fills only what is still missing), at most
   * `maxMs`. Resolves true when the sweep has nothing more to do.
   */
  async settle(cancelled: () => boolean, maxMs = 120_000, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<boolean> {
    const t0 = this.now();
    while (!cancelled() && (this.sweep.running || this.sweep.due()) && this.now() - t0 < maxMs) await wait(250);
    return !this.sweep.running && !this.sweep.due();
  }

  dispose(): void {
    this.letGo('disposed');
    for (const o of this.offs.splice(0)) o();
  }
}

/** The pick-up of the bot's own death drops (see the file comment). Registered once; never done. */
export class DropSweep extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'drops';
  private running_ = false;
  private lastCheck = -Infinity;
  private tries = 0;
  private readonly missed = new Map<bigint, Vec3>();
  last: { got: number; left: number; reason?: string } | undefined;
  readonly stats = { rounds: 0, picked: 0 };
  private readonly a: AfterDeath;
  private readonly d: AfterDeathDeps;
  private readonly now: () => number;

  constructor(a: AfterDeath, d: AfterDeathDeps) {
    super();
    this.a = a;
    this.d = d;
    this.persistent = true;
    this.now = d.now ?? (() => Date.now());
  }

  get priority(): number {
    return PRIORITY.chore + 2;
  }

  get running(): boolean {
    return this.running_;
  }

  newDeath(): void {
    this.tries = 0;
    this.missed.clear();
    this.last = undefined;
  }

  /** The kinds of the death's drops (every kind when nothing was seen carried). */
  private kindsOf(dd: OwnDeath): (name: string) => boolean {
    const names = new Set(dd.slots.map((s) => bare(s.name)));
    return names.size ? (n) => names.has(bare(n)) : () => true;
  }

  /** The drops lie near and are worth a round now (no side effects). */
  due(): boolean {
    const dd = this.a.current();
    if (!dd?.lost || !dd.spot || this.tries >= SWEEP_TRIES || this.d.respawn.dead) return false;
    if (dropsLost(dd.cause) === 'gone') return false;
    if (this.d.dimension() !== dd.dimension) return false;
    const me = this.a.where();
    if (!me || Math.hypot(me.x - dd.spot.x, me.y - dd.spot.y, me.z - dd.spot.z) > DEATH_SWEEP_NEAR) return false;
    return itemsOfKind(this.d.entities(), dd.spot, DEATH_COLLECT_RADIUS, this.kindsOf(dd), this.missed) > 0;
  }

  override wants(): boolean {
    if (this.running_) return true;
    const t = this.now();
    if (t - this.lastCheck < CHECK_MS) return false;
    this.lastCheck = t;
    if (!this.due()) return false;
    const dd = this.a.current()!;
    this.running_ = true;
    this.d.log?.info(`drops: my things lie within ${DEATH_COLLECT_RADIUS} of where I died (${Math.floor(dd.spot!.x)} ${Math.floor(dd.spot!.y)} ${Math.floor(dd.spot!.z)}): picking them up`);
    return true;
  }

  protected run(t: number): void {
    const dd = this.a.current();
    if (!dd?.spot) {
      this.running_ = false;
      return;
    }
    const spot = dd.spot;
    const kind = this.kindsOf(dd);
    this.tries++;
    this.stats.rounds++;
    const before = new Map(dd.crossed);
    void this.d.collect(DEATH_COLLECT_RADIUS, SWEEP_TICKS, { origin: spot, filter: (i) => kind(i.name), graceTicks: 0, missed: this.missed }).then(
      (r) => {
        if (t !== this.token) return;
        this.end(r, dd, before, kind);
      },
      (e: unknown) => {
        this.d.log?.warn(`drops: ${e instanceof Error ? e.message : String(e)}`);
        if (t === this.token) this.end(undefined, dd, before, kind);
      },
    );
  }

  private end(r: CollectResult | undefined, dd: OwnDeath, before: ReadonlyMap<string, number>, kind: (n: string) => boolean): void {
    this.running_ = false;
    const spot = dd.spot!;
    // Track RF39: the gains no pickup event crossed off the death's list are crossed off now
    for (const [name, n] of Object.entries(r?.gained ?? {})) {
      const seen = (dd.crossed.get(bare(name)) ?? 0) - (before.get(bare(name)) ?? 0);
      if (n > seen) this.a.crossOff(dd, name, n - seen);
    }
    const got = r ? Object.values(r.gained).reduce((a, b) => a + b, 0) : 0;
    this.stats.picked += got;
    const left = itemsOfKind(this.d.entities(), spot, DEATH_COLLECT_RADIUS, kind);
    const reason = r && !r.ok ? r.reason : undefined;
    this.last = { got, left, ...(reason ? { reason } : {}) };
    // no room: no more rounds (the items given up on stay in `missed`; the next round is only for the others)
    if (reason === 'inventory_full') this.tries = SWEEP_TRIES;
    this.d.log?.info(`drops: picked up ${plural(got, 'item')} of mine${left ? `; ${plural(left, 'stack')} still lie within ${DEATH_COLLECT_RADIUS} of the spot${reason ? ` (${reason.replace(/_/g, ' ')})` : ''}` : '; none left'}`);
    // Track RF39: none left: the list ends (a mob's piece of a kind it dropped is loot again)
    if (!left) this.a.endList(dd, 'the sweep left none');
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override reset(): void {
    this.running_ = false;
  }

  behaviour(): string {
    return 'picking up my things where I died (auto)';
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}

// ---- the bot's AfterDeath, by its task (registry.ts sets it; the vault's re-kit and the loot marks ask) ---------------

const coordinators = new WeakMap<object, AfterDeath>();

export function setAfterDeath(task: object, a: AfterDeath | undefined): void {
  if (a) coordinators.set(task, a);
  else coordinators.delete(task);
}

export function afterDeathOf(task: object): AfterDeath | undefined {
  return coordinators.get(task);
}
