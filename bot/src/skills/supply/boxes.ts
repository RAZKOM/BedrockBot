// decision 0052, docs/dev/home.md "Supply": the carried shulker box next to the bot, the
// one routine every job uses. Moved here out of the home logistics (logistics.ts), where the
// unload's box, fill and empty steps grew it; `!bring`'s extract and the build's refill (supply.ts) use it
// too, so there is one copy of each step:
//
//   place     the box of an inventory slot onto a free cell next to the bot (stash.ts boxSpots; never a cell
//             `avoid` names, e.g. the build's footprint); it must be the box the place skill picks
//             (`placesExactly`; `toHotbar` moves it there first); a different box placed (the model moved
//             meanwhile) is broken and picked up again
//   take out  open it, take what fits (or `only` that item, `want` of it at most), always keeping two
//             inventory slots free (the box's own and one for whatever else lies there and is picked up with
//             it: the pickup found the inventory full, Realm 2026-10-30), close
//   put in    open it, deposit the moves the caller plans (planned again after each pass: the survival keeper
//             may move a stack to the hotbar meanwhile), close
//   pick up   break it (a box broken meanwhile: straight to the pickup) and collect it, nearer first; not
//             found: remembered and walked to at once, else later (`fetchLeft`)
//   recover   a box still standing (its break was interrupted: `standing` keeps it until the box is confirmed
//             gone) is broken and picked up, the boxes left on the ground fetched; at the start of every job that
//             uses boxes (the unload's debts, `!bring`'s withdrawal, the Supply's ensure / stow, the build's run).
//             Only within RECOVER_RANGE blocks of the bot (a farther one is kept, and chat said where it was left);
//             a box on the ground is given up after MAX_FETCH_TRIES walks or LEFT_MAX_AGE_MS (said in chat)
//   cancel    after a pre-emption the clean-up is short (one break, one pickup within 4 blocks), the rest is left
//             to `recover`: the process that pre-empted owns the bot
//
// decision 0167: a box is set down only where its drop stays in reach (boxDropSafe: every side a wall, a floor or a drop
// of at most BOX_DROP_FALL; never a column top or a strip at height), "picked up" means the inventory holds one more box
// than before (by count and by what the box holds), never that a collect ran, and a box left on the ground is looked
// for where its drop lies (`boxDrops`, the item entities: down a column, on the ground below), with what it held kept
// (`held`) for the alert when it is given up (`onLost`).
//
// Track RF49 (Realm check 45): a box step (take out, take back, put in, and the break and pickup on their own) waits for
// a bite under way and holds the automatic bite off from the place to the pickup unless the food is urgent (`bite`:
// SurvivalKit.holdEat); a dig that fails is tried once more after any bite has ended, and a box that still stands is said
// with what it holds (`a shulker box (16 stacks of carrot) still stands at x y z; ...`).
//
// The logistics' BoxOps and the Supply's share one `BoxState` (left boxes, standing cells), so either job clears
// what the other left behind; the home chore ignores the block updates of a standing cell.
//
// Container traffic goes through the skills given (the chest skill sets the `shulker` slot type per window).
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, ContainerView, Vec3 } from '../../world/types.ts';
import type { CollectOptions, CollectResult } from '../collect/collect.ts';
import { isShulkerBox, maxStackOf, shulkerContents, shulkerSlotsUsed, stacksOnto, type DepositResult, type OpenResult } from '../container/chest.ts';
import { BOX_BITE_WAIT_TICKS, boxSpots, type BoxBite } from '../container/stash.ts';
import type { DigOptions, DigResult } from '../dig/digger.ts';
import { chooseTool, HOTBAR_SIZE } from '../dig/tools.ts';
import { durabilityLeft, maxDurability } from '../survival/tools.ts';
import { isKeptBox, placesExactly } from '../home/boxing.ts';
import { fmtPos } from '../home/memory.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { PlaceOptions, PlaceResult } from '../place/place.ts';
import type { GotoOptions, SkillResult } from '../types.ts';

export interface BoxSkills {
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  open(p: Vec3): Promise<OpenResult>;
  closeContainer(view: ContainerView | number): Promise<boolean>;
  take(view: ContainerView, slot: number, count?: number, prefer?: readonly number[]): Promise<{ ok: boolean; reason?: string; to?: number; moved: number }>;
  depositSlots(view: ContainerView, moves: readonly { slot: number; count: number; name?: string }[]): Promise<DepositResult>;
  place(p: Vec3, opts?: PlaceOptions): Promise<PlaceResult>;
  dig(p: Vec3, opts?: DigOptions): Promise<DigResult>;
  collect(radius: number, timeoutTicks: number, opts?: CollectOptions): Promise<CollectResult>;
}

export interface BoxOpsDeps {
  skills: BoxSkills;
  inventory: { readonly slots: readonly ({ name: string; count: number; metadata?: number; damage?: number } | null)[]; rawItem?(window: number, slot: number): unknown };
  blockAt(p: Vec3): BlockInfo | undefined;
  position(): Vec3 | undefined;
  /** The `keepBoxName` setting (bot_loot): a picked-up box of the other sort is not taken for the one broken. */
  keepName(): string;
  /** Select a hotbar slot (Hotbar.select), so the placed box is the one wanted. */
  selectHotbar?(slot: number): void;
  /** A box the place skill would not pick by itself: move it where it would (its slot), or why not. */
  toHotbar?(slot: number, cancelled: () => boolean): Promise<number | string>;
  log?: Logger;
  /** The log lines' prefix (`unload`, `supply`). */
  label?: string;
  /** Another BoxOps' state to share (the task's Supply shares the logistics'). */
  state?: BoxState;
  /** A line for the owner (chat): where a box was left, a box given up. */
  notify?(line: string): void;
  now?(): number;
  /**
   * decision 0167: where shulker box items lie in the world now (the item entities): a box dug and not picked up is looked
   * for there, within DROP_LOOK sideways of its cell and anywhere below it. Without it only round the cell itself.
   */
  boxDrops?(): Vec3[];
  /** Track B27: the digger's tool rule (a tool worn or set aside to be mended is none); without it every tool counts. */
  toolOk?(item: { name: string; damage?: number }): boolean;
  /** Track RF49: the survival kit's bite (see the file comment); without it no step waits for one or holds it. */
  bite?: BoxBite;
}

// Track RF49: the bite as a box step sees it (BoxBite, BOX_BITE_WAIT_TICKS) lives in container/stash.ts, whose own box
// step uses it too (this file imports that one, never the other way)
export { BOX_BITE_WAIT_TICKS, type BoxBite } from '../container/stash.ts';

/**
 * Track RF49: what a box holds in a few words (`16 stacks of carrot`, `12 iron_ingot and 3 stacks of coal`, `2 kinds more`
 * past two): undefined for an empty or unknown box.
 */
export function boxHeldText(held: Readonly<Record<string, number>> | undefined, maxOf: (name: string) => number = maxStackOf): string | undefined {
  const kinds = Object.entries(held ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (kinds.length === 0) return undefined;
  const one = ([name, n]: [string, number]): string => {
    const max = Math.max(1, maxOf(name));
    if (n < max) return `${n} ${name}`;
    const stacks = Math.ceil(n / max);
    return `${stacks} stack${stacks === 1 ? '' : 's'} of ${name}`;
  };
  const shown = kinds.slice(0, 2).map(one).join(' and ');
  const more = kinds.length - 2;
  return more > 0 ? `${shown}, ${more} kind${more === 1 ? '' : 's'} more` : shown;
}

/**
 * decision 0167: how far below a box's floor its drop may come to rest beside it (a step down a walk takes, inside
 * the pickup's reach). A box dug on a column top or a 1-wide strip at height drops its item off the edge: on the Realm a
 * box of 26 stacks set down on an art strip 81 high fell to the ground, no pickup round the cell found it, and it despawned.
 */
export const BOX_DROP_FALL = 3;

const LIQUID = /(^|:|_)(water|lava)$/;

/**
 * decision 0167: may a shulker box stand at `p` (its own cell, lid and floor checked by stash.ts boxSpots)? Its drop
 * pops out a little sideways when it is dug: every one of the 8 cells round it must stop it (a block with a collision
 * box) or have a floor at most BOX_DROP_FALL below the box's floor, with no liquid on the way (water carries an item off,
 * lava burns it) and nothing unknown (not loaded).
 */
export function boxDropSafe(blockAt: (p: Vec3) => { readonly name: string; readonly boxes: readonly unknown[] } | undefined, p: Vec3): boolean {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      if (dx === 0 && dz === 0) continue;
      const n = { x: p.x + dx, y: p.y, z: p.z + dz };
      const b = blockAt(n);
      if (!b || b.name === 'unknown' || LIQUID.test(b.name)) return false;
      if (b.boxes.length > 0) continue; // a wall: the drop stays on the box's side
      let floor = false;
      for (let k = 1; k <= BOX_DROP_FALL + 1; k++) {
        const c = blockAt({ x: n.x, y: p.y - k, z: n.z });
        if (!c || c.name === 'unknown' || LIQUID.test(c.name)) return false;
        if (c.boxes.length > 0) {
          floor = true;
          break;
        }
      }
      if (!floor) return false;
    }
  }
  return true;
}

/** decision 0167: a box's drop is looked for within this many blocks sideways of its cell (anywhere below it). */
export const DROP_LOOK = 8;

/** decision 0167: the note on `no free cell for the box` when every free cell beside the bot was over a drop. */
export const BOX_HIGH = 'none where its drop stays in reach';

/**
 * decision 0134: a shulker box is dug with the tool that digs it fastest only while that tool has more than
 * this many uses left; then by hand (a box drops whatever breaks it: 60 ticks by hand against 10 with an iron pickaxe).
 * The refills of a large build set a box down and dig it hundreds of times: on a house of 9 406 blocks 239 box digs wore
 * a new iron pickaxe down to the wear limit at 3 685 placed, and no carried tool dug the scaffold any more.
 */
export const BOX_DIG_KEEP = 64;

type ToolSlot = { name: string; damage?: number } | null | undefined;

/**
 * the hotbar slot to dig a shulker box `block` from, or undefined (the digger's own choice). `ok`: the digger's tool rule
 * (skills/dig/digger.ts toolOk: a tool worn to its wear limit or set aside to be mended counts as an empty hand).
 * The digger's own choice when that tool has more than BOX_DIG_KEEP uses left (or is no tool); else the fastest other
 * tool the rule allows with more than that left; else a hand slot.
 * Track B27: before, the fastest tool in the hotbar was judged by itself, the rule not asked: a pickaxe set aside to be
 * mended, or one at BOX_DIG_KEEP uses, sent every box dig to the hand while another pickaxe the build carried had
 * hundreds of uses (on the Realm 443 box digs by hand, 60 ticks each, about 22 minutes of a map art's 4.8 hours: the
 * Mending pickaxes set aside, 0 to 204 uses left, sat in the hotbar).
 */
export function boxDigSlot(block: string, slots: readonly ToolSlot[], ok: (item: { name: string; damage?: number }) => boolean = () => true): number | undefined {
  const isTool = (s: ToolSlot): s is { name: string; damage?: number } => !!s && maxDurability(s.name) !== undefined;
  const left = (s: { name: string; damage?: number }): number => durabilityLeft({ name: s.name, damage: s.damage ?? 0 }) ?? Infinity;
  const own = chooseTool(block, slots.map((s) => (isTool(s) && !ok(s) ? null : s)), 0);
  const ownSlot = own && own.item !== null ? slots[own.slot] : undefined;
  if (!isTool(ownSlot) || left(ownSlot) > BOX_DIG_KEEP) return undefined;
  const fresh = chooseTool(block, slots.map((s) => (isTool(s) && (!ok(s) || left(s) <= BOX_DIG_KEEP) ? null : s)), 0);
  const freshSlot = fresh && fresh.item !== null ? slots[fresh.slot] : undefined;
  const hand = chooseTool(block, [null], 0);
  if (fresh && isTool(freshSlot) && (!hand || fresh.ticks < hand.ticks)) return fresh.slot;
  for (let i = 0; i < HOTBAR_SIZE; i++) {
    const it = slots[i];
    if (!it || maxDurability(it.name) === undefined) return i;
  }
  return undefined;
}

/** `recover` walks to a box within this many blocks of the bot only. */
export const RECOVER_RANGE = 24;
/** walks to a box left on the ground before it is given up. */
export const MAX_FETCH_TRIES = 3;
/** a box left on the ground this long is given up (30 min). */
export const LEFT_MAX_AGE_MS = 30 * 60_000;

/** Boxes a BoxOps left in the world (shared by the BoxOps of one task). */
export interface BoxState {
  /** Boxes broken and not picked up again: walked back for (at once, or once there is room). */
  readonly leftBoxes: Vec3[];
  /** Cells (`x,y,z`) where a box stands or is being placed: no home container; cleared once the box is confirmed gone. */
  readonly standing: Set<string>;
  /** Per left box (`x,y,z`): walks so far and when it was left. */
  readonly left?: Map<string, { tries: number; since: number }>;
  /**
   * decision 0129: called after `standing` or `leftBoxes` changed (a box set down, broken, left or picked up),
   * synchronously, so a job can record a box out in the world before the place request goes (the build's progress file).
   */
  onChange?: (() => void) | undefined;
  /** decision 0167: what each box out in the world holds (`x,y,z` -> item -> count), as last seen (its window, or carried). */
  readonly held?: Map<string, Record<string, number>>;
  /** decision 0167: a box left on the ground given up (not found: picked up by someone, despawned): where, and what it held. */
  onLost?: ((at: Vec3, held: Readonly<Record<string, number>> | undefined) => void) | undefined;
}

/** Counts of what a step did (the callers' reports: UnloadReport, WithdrawReport). */
export interface BoxTally {
  requests: number;
}

const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const cellKey = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

/** the clock's bounds on a step at a placed box: the open, one take or deposit call, the close. */
export const BOX_OPEN_MS = 20_000;
export const BOX_MOVE_MS = 120_000;
export const BOX_CLOSE_MS = 10_000;

/** `p`, or `value` when it has not ended after `ms` (then `onLate` is called once). */
export function bounded<T>(p: Promise<T>, ms: number, value: T, onLate?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onLate?.();
      resolve(value);
    }, ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

export class BoxOps {
  private readonly d: BoxOpsDeps;
  private readonly log: Logger;
  readonly state: BoxState;

  constructor(d: BoxOpsDeps) {
    this.log = d.log ?? silentLogger;
    // decision 0138: every step at a placed box ends: the open, each take and deposit and the close are
    // bounded by the clock as well as by their own ticks (a wait in ticks that never came due left a box open and
    // standing for 29 minutes). A step that ran out is said as `timeout`; the box is then broken and picked up as after
    // any failed open.
    const s = d.skills;
    const late = <T>(what: string, p: Promise<T>, ms: number, value: T): Promise<T> => bounded(p, ms, value, () => this.log.warn(`${this.label}: ${what} did not end in ${ms / 1000} s: given up`));
    const skills: BoxSkills = Object.assign(Object.create(s) as BoxSkills, {
      open: (p: Vec3) => late('the open', s.open(p), BOX_OPEN_MS, { ok: false, reason: 'timeout' }),
      closeContainer: (v: ContainerView | number) => late('the close', s.closeContainer(v), BOX_CLOSE_MS, false),
      take: (v: ContainerView, slot: number, count?: number, prefer?: readonly number[]) => late('a take', s.take(v, slot, count, prefer), BOX_MOVE_MS, { ok: false, reason: 'timeout', moved: 0 }),
      depositSlots: (v: ContainerView, m: readonly { slot: number; count: number; name?: string }[]) => late('a deposit', s.depositSlots(v, m), BOX_MOVE_MS, { ok: false, reason: 'timeout', moved: {}, total: 0, requests: 0, errors: 0 }),
    });
    this.d = { ...d, skills };
    this.state = d.state ?? { leftBoxes: [], standing: new Set(), left: new Map(), held: new Map() };
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private meta(at: Vec3): { tries: number; since: number } {
    const m = this.state.left;
    const k = cellKey(at);
    let e = m?.get(k);
    if (!e) {
      e = { tries: 0, since: this.now() };
      m?.set(k, e);
    }
    return e;
  }

  /** Within RECOVER_RANGE blocks of the bot (unknown position: yes). */
  private inRange(at: Vec3): boolean {
    const f = this.d.position();
    return !f || Math.hypot(f.x - at.x - 0.5, f.y - at.y, f.z - at.z - 0.5) <= RECOVER_RANGE;
  }

  /** Remember a box left on the ground (once per cell). */
  private leave(at: Vec3): void {
    if (this.leftBoxes.some((p) => cellKey(p) === cellKey(at))) return;
    this.leftBoxes.push(at);
    this.meta(at);
    this.changed();
  }

  /** the BoxState's watcher (BoxState.onChange); a watcher that throws is logged, never the box work's failure. */
  private changed(): void {
    try {
      this.state.onChange?.();
    } catch (e) {
      this.log.warn(`${this.label}: box state watcher: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** a cell where a box stands now (marked before its place request: the watcher records it first). */
  private markStanding(p: Vec3): void {
    const k = cellKey(p);
    if (this.standing.has(k)) return;
    this.standing.add(k);
    this.changed();
  }

  /** a standing cell's box is gone from the world (picked up, broken, never placed). */
  private unmarkStanding(p: Vec3 | string): void {
    if (this.standing.delete(typeof p === 'string' ? p : cellKey(p))) this.changed();
  }

  /** Say where a box was left when it is still on the ground (not picked up by the walk to it). */
  private sayLeft(at: Vec3): void {
    if (this.leftBoxes.some((p) => cellKey(p) === cellKey(at))) this.d.notify?.(`left a shulker box on the ground at ${fmtPos(at)}; I pick it up when I am near it again`);
  }

  /** Boxes broken and not picked up again (BoxState). */
  get leftBoxes(): Vec3[] {
    return this.state.leftBoxes;
  }

  /** Cells where a box stands (BoxState): the chore ignores their block updates. */
  get standing(): Set<string> {
    return this.state.standing;
  }

  /** Something to clean up: a box standing or one left on the ground. */
  get pending(): boolean {
    return this.standing.size > 0 || this.leftBoxes.length > 0;
  }

  /**
   * Boxes this layer left behind: one still standing (an interrupted break) is broken and picked up, a cell whose box
   * is gone is forgotten (its item, if any, fetched), then the left boxes are fetched. Run with nothing else using boxes.
   */
  async recover(cancelled: () => boolean): Promise<void> {
    for (const k of [...this.standing]) {
      if (cancelled()) return;
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      const at = { x, y, z };
      const b = this.d.blockAt(at);
      if (!b || b.name === 'unknown') continue; // not loaded: kept for later
      if (!isShulkerBox(b.name)) {
        this.unmarkStanding(k);
        continue;
      }
      if (!this.inRange(at)) continue; // far away: kept (chat said where)
      const feet = this.d.position();
      // (Track B27: by the distance in three dimensions: a box 8 blocks over the feet was never walked to, its break
      // answered `unreachable` (out of reach) at once, and the build went home without it)
      if (feet && Math.hypot(feet.x - x - 0.5, feet.y - y, feet.z - z - 0.5) > 3.5) await this.d.skills.goto({ type: 'near', p: centre(at), r: 2 }, { timeoutTicks: 400 });
      const back = await this.breakAndPickUp(at, () => false);
      this.log.info(`${this.label}: the box left standing at ${fmtPos(at)}: ${typeof back === 'number' ? 'picked up' : back}`);
    }
    await this.fetchLeft(cancelled);
  }

  private get label(): string {
    return this.d.label ?? 'unload';
  }

  /** Track RF49: wait (BOX_BITE_WAIT_TICKS at most) while a bite is under way: the ticks waited. */
  private async biteEnd(): Promise<number> {
    const b = this.d.bite;
    if (!b) return 0;
    let n = 0;
    for (; n < BOX_BITE_WAIT_TICKS && b.busy(); n++) await b.waitTicks(1);
    return n;
  }

  /** Track RF49: `fn` after any bite under way, with the automatic bite held off (unless urgent) until it ends. */
  private async biteHeld<T>(fn: () => Promise<T>): Promise<T> {
    const waited = await this.biteEnd();
    if (waited > 0) this.log.debug(`${this.label}: waited ${waited} ticks for a bite before a box step`);
    const release = this.d.bite?.hold();
    try {
      return await fn();
    } finally {
      release?.();
    }
  }

  /** Track RF49: what the box standing at `at` holds as last seen, in a few words (boxHeldText). */
  heldAt(at: Vec3): string | undefined {
    return boxHeldText(this.state.held?.get(cellKey(at)));
  }

  /** Free inventory slots (0..35). */
  freeSlots(): number[] {
    const out: number[] = [];
    this.d.inventory.slots.slice(0, 36).forEach((s, i) => {
      if (!s || s.count <= 0) out.push(i);
    });
    for (let i = this.d.inventory.slots.length; i < 36; i++) out.push(i);
    return out;
  }

  /** Box slots carried (inventory slot -> NBT slots used). */
  boxSlots(): Map<number, number> {
    const out = new Map<number, number>();
    this.d.inventory.slots.slice(0, 36).forEach((s, i) => {
      if (s && s.count > 0 && isShulkerBox(s.name)) out.set(i, shulkerSlotsUsed(this.d.inventory.rawItem?.(0, i)));
    });
    return out;
  }

  /** The inventory slots holding a shulker box. */
  boxKeys(): Set<number> {
    return new Set(this.boxSlots().keys());
  }

  /** decision 0167: the shulker boxes carried (slots 0..35), by count. */
  private boxCount(): number {
    let n = 0;
    for (const s of this.d.inventory.slots.slice(0, 36)) if (s && s.count > 0 && isShulkerBox(s.name)) n += s.count;
    return n;
  }

  /** decision 0167: the carried boxes now, for `gained`. */
  private snapshot(): { n: number; census: Map<string, number> } {
    return { n: this.boxCount(), census: this.boxCensus() };
  }

  /**
   * decision 0167: the slot of a box the inventory gained since `before`: one more box carried by count, and a box
   * whose identity (name, custom name, contents) is carried more often than before (`named`: of that sort only). A box
   * that only moved between slots (the keeper's hotbar move, a resync) is no gain: on the Realm a pickup that gained
   * nothing was logged `picked up on the second try` (a slot not in the old list), and the box despawned on the ground.
   */
  private gained(before: { n: number; census: ReadonlyMap<string, number> }, named?: boolean): number | undefined {
    if (this.boxCount() <= before.n) return undefined;
    const now = this.boxCensus();
    for (const i of this.boxKeys()) {
      const id = this.identity(i);
      if ((now.get(id) ?? 0) > (before.census.get(id) ?? 0) && (named === undefined || this.namedAt(i) === named)) return i;
    }
    return undefined;
  }

  /** decision 0167: what the box at `at` holds now (its open window's slots). */
  private noteHeld(at: Vec3, view: ContainerView): void {
    const c: Record<string, number> = {};
    for (const st of view.slots) {
      if (!st || st.count <= 0) continue;
      const n = st.name.replace(/^minecraft:/, '');
      c[n] = (c[n] ?? 0) + st.count;
    }
    this.state.held?.set(cellKey(at), c);
  }

  /**
   * decision 0167: a shulker box item lying within DROP_LOOK sideways of the cell `at` and not above it (fallen off a
   * column, off a strip, down a hole), the nearest sideways first; undefined without the item entities or none there.
   */
  private dropOf(at: Vec3): Vec3 | undefined {
    const c = centre(at);
    const near = (this.d.boxDrops?.() ?? []).filter((p) => Math.hypot(p.x - c.x, p.z - c.z) <= DROP_LOOK && p.y <= at.y + 2);
    near.sort((a, b) => Math.hypot(a.x - c.x, a.z - c.z) - Math.hypot(b.x - c.x, b.z - c.z) || b.y - a.y);
    return near[0];
  }

  /** Is the box in inventory slot `i` a named (bot_loot) one? */
  namedAt(i: number): boolean {
    return isKeptBox(this.d.inventory.slots[i]?.name ?? '', this.d.inventory.rawItem?.(0, i), this.d.keepName());
  }

  /**
   * New inventory slots that taking the stack `st` out of a window uses: none for what tops up partial stacks of the same
   * item (a shulker box never stacks). a partial stack with other wire NBT than `raw` (`st`'s wire item) has
   * no room for it (a Flight 2 rocket never tops up a Flight 1 stack); one whose NBT is not known still counts.
   */
  slotsFor(st: { name: string; count: number; metadata?: number }, raw?: unknown): number {
    const max = maxStackOf(st.name);
    let room = 0;
    if (!isShulkerBox(st.name)) {
      this.d.inventory.slots.slice(0, 36).forEach((s, i) => {
        if (s && s.count < max && stacksOnto(st, raw, s, this.d.inventory.rawItem?.(0, i)) !== false) room += max - s.count;
      });
    }
    return Math.ceil(Math.max(0, st.count - room) / max);
  }

  /** What identifies the box of `slot`: its name, its custom name and its contents. */
  private identity(slot: number): string {
    const raw = this.d.inventory.rawItem?.(0, slot);
    const c = shulkerContents(raw);
    return `${this.d.inventory.slots[slot]?.name ?? ''}|${this.namedAt(slot)}|${Object.keys(c).sort().map((k) => `${k}:${c[k]}`).join(',')}`;
  }

  /** The slot of the box with identity `id` (`prefer` first). */
  private locate(id: string, prefer: number): number | undefined {
    if (isShulkerBox(this.d.inventory.slots[prefer]?.name ?? '') && this.identity(prefer) === id) return prefer;
    return [...this.boxKeys()].find((i) => this.identity(i) === id);
  }

  /** The box of `slot` where the place skill picks it (`toHotbar`), or why not. */
  private async exact(slot: number, cancelled: () => boolean): Promise<number | string> {
    if (placesExactly(this.d.inventory.slots, slot)) return slot;
    if (!this.d.toHotbar) return 'the box is not in the hotbar';
    return this.d.toHotbar(slot, cancelled);
  }

  /**
   * Place the box of `slot`, take what fits into the inventory (`only`: that item, `want` of it at most; the rest stays in
   * the box), break it, pick it up: `emptied` / `emptied partly` or why not; `out.slot`: where the box came back to.
   * The slot the placed box left stays free for it: the broken box drops as an item and needs a slot to come back to
   * (the contents filled it, the box stayed on the ground and the run stuck, Realm 2026-10-30).
   */
  async takeOut(slot: number, tally: BoxTally, cancelled: () => boolean, only?: { item: string | ((name: string) => boolean); want: number; /** that slot of the box only (the elytra chosen by its uses) */ slot?: number }, out?: { slot?: number }, avoid?: (p: Vec3) => boolean): Promise<string> {
    return this.biteHeld(() => this.takeOutHeld(slot, tally, cancelled, only, out, avoid)); // (Track RF49)
  }

  private async takeOutHeld(slot: number, tally: BoxTally, cancelled: () => boolean, only?: { item: string | ((name: string) => boolean); want: number; slot?: number }, out?: { slot?: number }, avoid?: (p: Vec3) => boolean): Promise<string> {
    const named = this.namedAt(slot);
    const id = this.identity(slot);
    const s = await this.exact(slot, cancelled);
    if (typeof s === 'string') {
      // never placed: still carried, maybe moved by the hotbar move (found by its name and contents)
      const at = this.locate(id, slot);
      if (out && at !== undefined) out.slot = at;
      return s;
    }
    const placed = await this.place(s, cancelled, avoid);
    if ('reason' in placed) {
      if (out && placed.slot !== undefined) out.slot = placed.slot;
      return placed.reason;
    }
    let left = 0;
    let got = 0;
    const o = await this.openPlaced(placed.at);
    if (o.ok) {
      try {
        const wanted = (name: string): boolean => !only || (typeof only.item === 'string' ? name === only.item : only.item(name));
        // (the slot asked for, while it holds the item; else any slot of it, as without one)
        const pinned = only?.slot !== undefined && o.view.slots[only.slot] && wanted(o.view.slots[only.slot]!.name) ? only.slot : undefined;
        for (let i = 0; i < o.view.slots.length; i++) {
          if (cancelled()) break;
          const st = o.view.slots[i];
          if (!st) continue;
          if (only && (!wanted(st.name) || got >= only.want || (pinned !== undefined && i !== pinned))) continue;
          const count = only ? Math.min(st.count, only.want - got) : undefined;
          // two slots stay free (see the file comment)
          if (this.freeSlots().length - this.slotsFor(count === undefined ? st : { ...st, count }, this.d.inventory.rawItem?.(o.view.id, i)) < 2) {
            left++;
            continue;
          }
          const t = await this.d.skills.take(o.view, i, count);
          got += t.moved;
          if (t.moved > 0) tally.requests++;
          if (o.view.slots[i]) left++;
          if (!t.ok && t.reason !== 'inventory_full') break;
        }
      } finally {
        this.noteHeld(placed.at, o.view);
        await this.d.skills.closeContainer(o.view);
      }
    }
    // picked up also after a cancel (a short try; the rest and an interrupted break: `standing` / the left boxes for `recover`)
    const back = await this.cleanUp(placed.at, cancelled, named);
    if (typeof back === 'string') return back;
    if (out) out.slot = back;
    if (cancelled()) return 'interrupted';
    if (!o.ok) return `open: ${o.reason}`;
    return left > 0 ? 'emptied partly' : 'emptied';
  }

  /**
   * `!test inv restore`: place the box of `slot`, take out at most `want` of each item (by name),
   * the box's last slots first (what a deposit added sits in the slots that were free; the box's own stacks keep theirs),
   * keeping two inventory slots free as takeOut does, break it and pick it up: what was taken, the box's slot after, and
   * why it stopped (undefined: all of `want` taken).
   */
  async takeBack(slot: number, want: Readonly<Record<string, number>>, tally: BoxTally, cancelled: () => boolean, avoid?: (p: Vec3) => boolean): Promise<{ taken: Record<string, number>; slot?: number; why?: string }> {
    return this.biteHeld(() => this.takeBackHeld(slot, want, tally, cancelled, avoid)); // (Track RF49)
  }

  private async takeBackHeld(slot: number, want: Readonly<Record<string, number>>, tally: BoxTally, cancelled: () => boolean, avoid?: (p: Vec3) => boolean): Promise<{ taken: Record<string, number>; slot?: number; why?: string }> {
    const taken: Record<string, number> = {};
    const named = this.namedAt(slot);
    const id = this.identity(slot);
    const s = await this.exact(slot, cancelled);
    if (typeof s === 'string') {
      const at = this.locate(id, slot);
      return { taken, ...(at !== undefined ? { slot: at } : {}), why: s };
    }
    const placed = await this.place(s, cancelled, avoid); // the build's cells to avoid
    if ('reason' in placed) return { taken, ...(placed.slot !== undefined ? { slot: placed.slot } : {}), why: placed.reason };
    const left = (n: string) => (want[n] ?? 0) - (taken[n] ?? 0);
    let why: string | undefined;
    const o = await this.openPlaced(placed.at);
    if (o.ok) {
      try {
        for (let i = o.view.slots.length - 1; i >= 0; i--) {
          if (cancelled()) break;
          const st = o.view.slots[i];
          if (!st || left(st.name) <= 0) continue;
          const count = Math.min(st.count, left(st.name));
          if (this.freeSlots().length - this.slotsFor({ ...st, count }, this.d.inventory.rawItem?.(o.view.id, i)) < 2) {
            why = 'no room in the inventory';
            continue;
          }
          const t = await this.d.skills.take(o.view, i, count);
          if (t.moved > 0) {
            taken[st.name] = (taken[st.name] ?? 0) + t.moved;
            tally.requests++;
          }
          if (!t.ok && t.reason !== 'inventory_full') {
            why = `take: ${t.reason ?? 'failed'}`;
            break;
          }
        }
      } finally {
        this.noteHeld(placed.at, o.view);
        await this.d.skills.closeContainer(o.view);
      }
    } else why = `open: ${o.reason}`;
    const back = await this.cleanUp(placed.at, cancelled, named);
    if (typeof back === 'string') return { taken, why: back };
    if (cancelled()) why = 'interrupted';
    if (!why && Object.keys(want).some((n) => left(n) > 0)) why = 'not all found in the box';
    return { taken, slot: back, ...(why ? { why } : {}) };
  }

  /**
   * Place the box of `slot` (where the place skill picks it) next to the bot, deposit `moves(view)` in up to 3 passes
   * (an empty list ends them), close, break it and pick it up again, also after a cancel (never left standing): the
   * items moved, the box's slot after the pickup (or why it did not come back), and why the box did not open. Track RF49:
   * `at`, where it was set down (a box that did not come back may still stand there: `standing`).
   */
  async putIn(slot: number, moves: (view: ContainerView) => { slot: number; count: number; name?: string }[], tally: BoxTally, cancelled: () => boolean, opts: { onMoved?: (r: DepositResult) => void; avoid?: (p: Vec3) => boolean } = {}): Promise<{ moved: number; back: number | string; open?: string; at?: Vec3 } | { reason: string }> {
    return this.biteHeld(() => this.putInHeld(slot, moves, tally, cancelled, opts)); // (Track RF49)
  }

  private async putInHeld(slot: number, moves: (view: ContainerView) => { slot: number; count: number; name?: string }[], tally: BoxTally, cancelled: () => boolean, opts: { onMoved?: (r: DepositResult) => void; avoid?: (p: Vec3) => boolean }): Promise<{ moved: number; back: number | string; open?: string; at?: Vec3 } | { reason: string }> {
    const named = this.namedAt(slot);
    const s = await this.exact(slot, cancelled);
    if (typeof s === 'string') return { reason: s };
    const placed = await this.place(s, cancelled, opts.avoid);
    if ('reason' in placed) return placed;
    let moved = 0;
    const o = await this.openPlaced(placed.at);
    if (o.ok) {
      try {
        for (let pass = 0; pass < 3; pass++) {
          const m = moves(o.view);
          if (m.length === 0) break;
          const r = await this.d.skills.depositSlots(o.view, m);
          tally.requests += r.requests;
          moved += r.total;
          opts.onMoved?.(r);
          if (r.total === 0 || r.reason === 'container_full' || cancelled()) break;
        }
      } finally {
        this.noteHeld(placed.at, o.view);
        await this.d.skills.closeContainer(o.view);
      }
    }
    const back = await this.cleanUp(placed.at, cancelled, named);
    return { moved, back, ...(o.ok ? {} : { open: o.reason }), at: placed.at };
  }

  /**
   * Walk back to the boxes left on the ground and pick them up: true when a box came back. `keep`: one still not found
   * stays remembered for the next job's try (the walk right after the break), else it is given up.
   */
  async fetchLeft(cancelled: () => boolean, keep = false): Promise<boolean> {
    let got = false;
    // (each box stays in the list until it is picked up or given up, so a watcher reading the list mid-walk, the
    // build's progress, still sees it; before, the list was emptied for the walk and refilled after)
    const todo = [...this.leftBoxes];
    while (todo.length > 0) {
      if (this.freeSlots().length === 0 || cancelled()) break;
      const at = todo.shift()!;
      const m = this.meta(at);
      if (this.now() - m.since > LEFT_MAX_AGE_MS || m.tries >= MAX_FETCH_TRIES) {
        this.giveUp(at);
        continue;
      }
      // decision 0167: where its drop lies (fallen off a column top, down to the ground below), else round its cell
      const drop = this.dropOf(at);
      const to = drop ?? centre(at);
      if (!this.inRange(drop ? { x: Math.floor(to.x), y: Math.floor(to.y), z: Math.floor(to.z) } : at)) continue; // far away: kept (chat said where)
      m.tries++;
      const before = this.snapshot();
      await this.d.skills.goto({ type: 'near', p: to, r: 1.5 }, { timeoutTicks: 400 });
      if (cancelled()) break;
      await this.d.skills.collect(6, 100, { origin: to, filter: (i) => isShulkerBox(i.name) });
      // (only a box the inventory gained: a collect that ran and a box that moved between slots are no pickup)
      const ok = this.gained(before) !== undefined;
      got ||= ok;
      const where = drop && Math.floor(drop.y) < at.y - 1 ? ` (its drop ${at.y - Math.floor(drop.y)} below)` : '';
      this.log.info(`${this.label}: the box left at ${fmtPos(at)}${where}: ${ok ? 'picked up on the second try' : keep && m.tries < MAX_FETCH_TRIES ? 'not found yet (tried again by the next job)' : 'still not found (picked up by a player, or gone)'}`);
      if (ok) {
        this.state.left?.delete(cellKey(at));
        this.state.held?.delete(cellKey(at));
        this.forget(at);
      } else if (!(keep && m.tries < MAX_FETCH_TRIES)) this.giveUp(at);
    }
    return got;
  }

  /** a left box picked up or given up: out of the list. */
  private forget(at: Vec3): void {
    const i = this.leftBoxes.findIndex((p) => cellKey(p) === cellKey(at));
    if (i < 0) return;
    this.leftBoxes.splice(i, 1);
    this.changed();
  }

  private giveUp(at: Vec3): void {
    this.state.left?.delete(cellKey(at));
    const held = this.state.held?.get(cellKey(at));
    this.state.held?.delete(cellKey(at));
    this.forget(at);
    this.d.notify?.(`gave up on the shulker box left at ${fmtPos(at)} (not found)`);
    try {
      this.state.onLost?.(at, held); // decision 0167: the job's alert, with what it held
    } catch (e) {
      this.log.warn(`${this.label}: box lost watcher: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Break the box at `at` and pick it up again (also an empty one): its new inventory slot, or why not. `named`: the
   * box broken is (true) or is not (false) a bot_loot box: a new slot of the other sort (another box lying there) is
   * not taken for it. A box not picked up is remembered (also on a cancel) and fetched later.
   */
  async breakAndPickUp(at: Vec3, cancelled: () => boolean, named?: boolean, quick = false): Promise<number | string> {
    return this.biteHeld(() => this.breakAndPickUpHeld(at, cancelled, named, quick)); // (Track RF49)
  }

  private async breakAndPickUpHeld(at: Vec3, cancelled: () => boolean, named?: boolean, quick = false): Promise<number | string> {
    const before = this.snapshot();
    // a box broken meanwhile (a player, a mob, an explosion): no dig, straight to the pickup
    const standsNow = (): string | undefined => {
      const b = this.d.blockAt(at);
      return b && b.name !== 'unknown' && isShulkerBox(b.name) ? b.name : undefined;
    };
    const first = standsNow();
    if (first) {
      const dig = (name: string): Promise<DigResult> => {
        const hand = boxDigSlot(name, this.d.inventory.slots, (it) => this.d.toolOk?.(it) ?? true); // the tool's last uses are kept (Track B27: by the digger's rule)
        return this.d.skills.dig(at, hand === undefined ? undefined : { tool: hand });
      };
      const dg = await dig(first);
      let failed = !dg.ok && dg.reason !== 'no_block' ? (dg.reason ?? 'failed') : undefined;
      // Track RF49: once more after any bite under way has ended (on the Realm a bite's clicks cut the dig: `timeout after
      // 12 ticks`), while the box still stands
      if (failed && failed !== 'interrupted' && !cancelled()) {
        const waited = await this.biteEnd();
        const again = standsNow();
        this.log.info(`${this.label}: the dig of the box at ${fmtPos(at)} ended ${failed}${waited > 0 ? ` (a bite under way: waited ${waited} ticks for it)` : ''}; ${again ? 'digging it again' : 'it is gone now'}`);
        if (again) {
          const dg2 = await dig(again);
          failed = !dg2.ok && dg2.reason !== 'no_block' ? (dg2.reason ?? 'failed') : undefined;
        } else failed = undefined;
      }
      // still standing: `standing` keeps the cell (the chore ignores it; `recover` breaks it later)
      if (failed) {
        const holds = boxHeldText(this.state.held?.get(cellKey(at)));
        this.d.notify?.(`a shulker box${holds ? ` (${holds})` : ''} still stands at ${fmtPos(at)}; I break it and pick it up when I am near it again`);
        return failed === 'interrupted' ? 'interrupted' : `break: ${failed}`;
      }
    }
    // decision 0167: a box the inventory gained, by count and by what it holds (never a slot that only changed)
    const fresh = (): number | undefined => this.gained(before, named);
    // `quick` (after a cancel): one pickup close by, the rest is left to `recover`
    for (const radius of quick ? [4] : [4, 6, 10]) {
      await this.d.skills.collect(radius, 100, { origin: centre(at), filter: (i) => isShulkerBox(i.name) });
      if (fresh() !== undefined) break;
      if (cancelled()) break;
    }
    // decision 0167: its drop fell out of those rounds (off an edge, down a hole): one pickup where it lies
    const drop = !quick && fresh() === undefined && !cancelled() ? this.dropOf(at) : undefined;
    if (drop && Math.hypot(drop.x - at.x - 0.5, drop.y - at.y, drop.z - at.z - 0.5) > 4) await this.d.skills.collect(4, 100, { origin: drop, filter: (i) => isShulkerBox(i.name) });
    // gone from the world (picked up, or an item on the ground; left first, so a watcher never sees it nowhere)
    if (fresh() === undefined) this.leave(at);
    else this.state.held?.delete(cellKey(at));
    this.unmarkStanding(at);
    if (fresh() === undefined && cancelled()) return 'interrupted';
    return fresh() ?? `the box was not picked up again (left at ${fmtPos(at)})`;
  }

  /** After the work at a placed box: cancelled meanwhile, the short clean-up (see the file comment), else pickUpOrFetch. */
  private cleanUp(at: Vec3, cancelled: () => boolean, named?: boolean): Promise<number | string> {
    if (!cancelled()) return this.pickUpOrFetch(at, () => false, named);
    return this.breakAndPickUp(at, cancelled, named, true).then((r) => {
      if (typeof r === 'string') this.sayLeft(at);
      return r;
    });
  }

  /** breakAndPickUp, then (not picked up) a walk to it at once: its slot, or why not. */
  async pickUpOrFetch(at: Vec3, cancelled: () => boolean, named?: boolean): Promise<number | string> {
    const keys = this.snapshot();
    const back = await this.breakAndPickUp(at, cancelled, named);
    if (typeof back !== 'string' || back === 'interrupted') return back;
    await this.fetchLeft(cancelled, true);
    const got = this.gained(keys, named);
    if (got === undefined) this.sayLeft(at);
    return got ?? back;
  }

  /**
   * open the box just placed at `at`; one more click when the first gets no container_open (the Realm
   * 2026-11-16: placed, `no container_open`, the cell's lid free in the model as far as the log shows), and the block
   * over the lid in the log line when neither opens it (a block with a collision box there keeps a box shut:
   * container/stash.ts lidOpen).
   */
  private async openPlaced(at: Vec3): Promise<OpenResult> {
    const first = await this.d.skills.open(at);
    if (first.ok || first.reason !== 'timeout') return first;
    const again = await this.d.skills.open(at);
    const lid = this.d.blockAt({ ...at, y: at.y + 1 });
    this.log.warn(`${this.label}: the box at ${fmtPos(at)} did not open on the first click (${again.ok ? 'opened on the second' : `nor the second: ${again.reason}`}; over the lid: ${lid?.name ?? 'not loaded'}${lid && lid.boxes.length > 0 ? ' with a collision box' : ''})`);
    return again;
  }

  /**
   * Place the box of `slot` next to the bot (`slot` selected when in the hotbar; `placesExactly` must hold), never on a
   * cell `avoid` names (nor under one: the lid). A different box placed (the model moved meanwhile) is broken and picked up again;
   * which box went is told by the census of the boxes carried (`wrongBox`), not by their slots.
   */
  async place(slot: number, cancelled: () => boolean, avoid?: (p: Vec3) => boolean): Promise<{ at: Vec3 } | { reason: string; slot?: number }> {
    const inv = this.d.inventory.slots;
    const name = inv[slot]?.name;
    if (!name || !isShulkerBox(name)) return { reason: `no box in slot ${slot}` };
    if (!placesExactly(inv, slot)) return { reason: 'the box is not in the hotbar (another box of that colour would be placed)', slot };
    if (slot < 9) this.d.selectHotbar?.(slot);
    // the boxes by what they are (name, custom name, contents), not by slot: an exchange, a keeper
    // move or a resync may move another box meanwhile (the Realm 2026-11-16 judged the right box placed the wrong one)
    const want = this.identity(slot);
    const before = this.boxCensus();
    const held = shulkerContents(this.d.inventory.rawItem?.(0, slot));
    const feet = this.d.position();
    const free = (feet ? boxSpots((q) => this.d.blockAt(q), feet) : []).filter((p) => !avoid || (!avoid(p) && !avoid({ ...p, y: p.y + 1 })));
    // decision 0167: never where its drop can fall out of reach (a column top, a strip at height)
    const spots = free.filter((p) => boxDropSafe((q) => this.d.blockAt(q), p));
    let at: Vec3 | undefined;
    for (const p of spots.slice(0, 3)) {
      // standing before the place: its own block update is never read as a new container (and a watcher has
      // recorded it before the request goes)
      this.markStanding(p);
      const r = await this.d.skills.place(p, { face: 'up', item: name });
      if (r.ok) {
        at = p;
        this.state.held?.set(cellKey(p), held);
        break;
      }
      if (!isShulkerBox(this.d.blockAt(p)?.name ?? '')) this.unmarkStanding(p);
      if (cancelled()) return { reason: 'interrupted', slot };
    }
    if (!at) return { reason: `no free cell for the box next to the bot${spots.length === 0 && free.length > 0 ? ` (${BOX_HIGH})` : ''}`, slot };
    // a pre-emption right after the place: the box is broken and picked up again rather than left standing
    if (cancelled()) {
      const back = await this.breakAndPickUp(at, cancelled, undefined, true);
      if (typeof back === 'string') this.sayLeft(at);
      return { reason: 'interrupted', ...(typeof back === 'number' ? { slot: back } : {}) };
    }
    const wrong = wrongBox(before, this.boxCensus(), want, name);
    if (wrong) {
      this.log.warn(`${this.label}: placed another box than the ${name} wanted at ${fmtPos(at)}: ${wrong}`);
      await this.breakAndPickUp(at, () => false);
      return { reason: cancelled() ? 'interrupted' : `placed another box than the one wanted (picked it up again): ${wrong}` };
    }
    return { at };
  }

  /** The boxes carried by identity (name, custom name, contents): how many of each. */
  private boxCensus(): Map<string, number> {
    const out = new Map<string, number>();
    for (const i of this.boxKeys()) {
      const id = this.identity(i);
      out.set(id, (out.get(id) ?? 0) + 1);
    }
    return out;
  }
}

/**
 * was another box placed than the one wanted? The census of the carried boxes before and after the
 * place (by identity, BoxOps.identity), wherever they lie: every box but the wanted one is still carried, and the wanted
 * one is gone or (the server's slot update not in yet) still there. The change when another box went, else undefined.
 */
export function wrongBox(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>, want: string, wantName: string): string | undefined {
  const nameOf = (id: string) => id.slice(0, id.indexOf('|'));
  const byName = (m: ReadonlyMap<string, number>) => {
    const out = new Map<string, number>();
    for (const [id, n] of m) out.set(nameOf(id), (out.get(nameOf(id)) ?? 0) + n);
    return out;
  };
  // by name first (a box whose contents the model lost still counts as itself)
  const nb = byName(before);
  const na = byName(after);
  const lost: string[] = [];
  for (const [n, c] of nb) {
    const a = na.get(n) ?? 0;
    if (a < c - (n === wantName ? 1 : 0)) lost.push(`${n} ${c} -> ${a}`);
  }
  if (lost.length > 0) return `gone from the inventory: ${lost.join(', ')}`;
  // a box of the same colour: the one gone must be the wanted one
  for (const [id, c] of before) {
    if (id === want || nameOf(id) !== wantName) continue;
    const a = after.get(id) ?? 0;
    if (a < c && (after.get(want) ?? 0) >= (before.get(want) ?? 0)) return `the other ${wantName} (${id.split('|').slice(1).join(' ') || 'empty'}) is gone, the wanted one still carried`;
  }
  return undefined;
}
