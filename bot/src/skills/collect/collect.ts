// collect(radius, timeoutTicks): walk over item entities (drops) near the bot
// until none is left that can be picked up. Pickup itself is the server's: it hands an item to a
// player whose box (expanded by about 1 block horizontally) touches it, then sends
// take_item_entity (the EntityTracker removes the actor) and the inventory update.
//
// Inventory full: an item whose kind does not fit (no empty slot and no partial stack with room) is
// skipped; when only such items are left the result is { ok: false, reason: 'inventory_full' }.
//
// Hard to reach (`hard`, decision 0051): an item the plain walk cannot reach (on a ledge, in a hole, behind
// leaves) gets one walk that may dig and place (the navigator's allowBreak / allowPlace under the same rules:
// protected area, digPenalty, throwaway blocks; on such walks only natural terrain is dug, BotSkills), bounded
// by `hardBlocks` blocks dug + placed and `hardTicks` per walk, and per collect call by `hardWalks` walks and
// about the caller's own timeout in all. Never for saplings, sticks, apples or seeds (not worth a pillar). The
// blocks that walk placed are scaffold (`deps.scaffold`, BotSkills.scaffold): dug again after the pickup
// (place/scaffold.ts), unless removing them would strand the bot (then they stay and the log says so).
//
// The bot's own throws (`ignore`, skills/inventory/thrown.ts) are never walked to: a collect after
// a fight picked up the stone the room chore had just dropped.
//
// Track RF34: an item whose walk would drop the bot where no walk gets back (`wayBack`: collect/wayback.ts) is left
// where it lies.
//
// A plain walk to an item is bounded (decision 0127: GotoOptions.maxWay from nav/nearway.ts): an item no
// short way reaches (on the leaves, behind the trunk's last log) is `unreachable` at once.
import { silentLogger, type Logger } from '../../log.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { maxStackOf } from '../container/chest.ts';
import type { NavGoal } from '../nav/goals.ts';
import { nearWay } from '../nav/nearway.ts';
import { ScaffoldRecord, type ClearResult } from '../place/scaffold.ts';
import type { GotoOptions, SkillResult } from '../types.ts';

export interface CollectDeps {
  entities: () => ReadonlyMap<bigint, EntityInfo>;
  state: () => { pos: Vec3; corrections: number; tick: bigint };
  goto: (goal: NavGoal, opts?: GotoOptions) => Promise<SkillResult>;
  waitTicks: (n: number) => Promise<void>;
  /** Player inventory (for room and the gained counts). */
  inventory: { readonly slots: readonly (ItemStack | null)[]; room(name: string, maxStack?: number): number; count(name: string): number };
  cancelled: () => boolean;
  logger?: Logger;
  /** Clock of EntityInfo.updatedAt (performance.now by default). */
  now?: () => number;
  /** A walk that may dig and place, recording the blocks it places and stopping after `maxBlocks` (BotSkills.scaffoldGoto). */
  hardGoto?: (goal: NavGoal, opts: GotoOptions, record: ScaffoldRecord, maxBlocks: number) => Promise<SkillResult>;
  /** Item actors such a walk was tried for already, kept across collect calls (one walk per item: the sweeps run before every target). */
  hardTried?: Set<bigint>;
  /** The pending scaffold the hard walk records into (BotSkills.scaffold; default a fresh one per walk). */
  scaffold?: ScaffoldRecord;
  /** Dig the recorded scaffold again (BotSkills.clearScaffold). */
  clearScaffold?: (record: ScaffoldRecord) => Promise<ClearResult>;
  /** item actors never walked to (the bot's own throws: skills/inventory/thrown.ts). */
  ignore?: (runtimeId: bigint) => boolean;
  /**
   * Track RF34: why a walk from the feet at `from` to an item at `to` would leave the body where no walk gets back (a
   * fall into a pit: collect/wayback.ts noWayBack), or undefined. Such an item is left where it lies.
   */
  wayBack?: (from: Vec3, to: Vec3) => string | undefined;
}

export interface CollectOptions {
  /** Only these items (default all). */
  filter?: (item: ItemStack) => boolean;
  /** Centre of the search (default the bot's position at the start). */
  origin?: Vec3;
  /** goto 'near' radius around an item. Default 0.8. */
  near?: number;
  /** Give up on an item after this many approaches. Default 2. */
  attemptsPerItem?: number;
  /**
   * An item whose position changed within this many ms is still moving (falling from a log higher
   * up, bouncing): wait for it to settle before planning a path to it. Default 250.
   */
  settleMs?: number;
  /** Wait at most this many ticks per item for it to settle. Default 60. */
  maxSettleTicks?: number;
  /**
   * Do not report "nothing to collect" before this many ticks: the drop of the block broken last
   * (add_item_entity) arrives a moment after its update_block, so a collect started right after a
   * dig would otherwise miss it. Default 10.
   */
  graceTicks?: number;
  /** An item the plain walk cannot reach gets one walk that may dig and place (scaffold dug again after). Default false. */
  hard?: boolean;
  /** Only these items get that walk (default every item the collect takes). */
  hardFilter?: (item: ItemStack) => boolean;
  /** Blocks dug + placed by that walk at most. Default 8. */
  hardBlocks?: number;
  /** Ticks for one such walk at most: min(this, max(120, timeoutTicks)). Default 300. */
  hardTicks?: number;
  /** Such walks per collect call at most. Default 2. Their ticks in all stay within max(timeoutTicks, one walk). */
  hardWalks?: number;
  /** the walks plan round falls and jumps onto farmland (GotoOptions.avoidFarmlandDrops; the farmer). */
  avoidFarmlandDrops?: boolean;
  /** Track FD2: the walks close a door or gate they opened (GotoOptions.closeDoors; the pickups in a pen: the pen stays closed). */
  closeDoors?: boolean;
  /**
   * Track RF32: the plain walks never dig a way (GotoOptions.digWay false): the builder's pickups. On the Realm a pickup
   * walk in a clear's pit dug a step of the stair the clear kept to stand under it (`no way without digging up to 12
   * natural blocks; planning with it`); an item no plain walk reaches is left where it lies (`missed`).
   */
  digWay?: false;
  /** Track RF32: ticks a walk waits at a crowded pen gate (GotoOptions.gateWait): 0 for an egg on a pen's fence. */
  gateWait?: number;
  /**
   * Items given up on, with where each lay, kept by the caller across its calls (decision 0006 "Addendum: wood at a
   * player's pace"): an item still lying there is not walked to again; one that moved (the leaves under it decayed) is.
   * The calls fill it.
   */
  missed?: Map<bigint, Vec3>;
  /**
   * Track RF38: a walk to an item that ends `unreachable` gives up, for the rest of the call, every other item on the
   * same floor level as seen from the body's level (the farmer: a terrace one down that no walk without a drop onto
   * farmland reaches; on the Realm 26 such walks in one call, about 0.3 s each, and 114 in 88 s). Default false.
   * Track RF51: a `LevelWays` the caller keeps across its calls (the farmer's drop sweep and its collects share one):
   * the pairs it holds are passed over from the start, near where they were learnt, and the call's own go into it.
   */
  levelSkip?: boolean | LevelWays;
  /**
   * Track RF61 (Realm check 57): the drops left where they lay before (`missed`) and those passed over on a level no
   * walk reached go into these sets (by runtime id) instead of the call's log line: the caller says them once a run. On
   * the Realm a 13-minute farm run logged `N passed over on a level no walk reached` (up to 40) and `18 left where it
   * lay before` with nearly every collect, the same drops each time.
   */
  tally?: { left: Set<bigint>; level: Set<bigint> };
  /**
   * Track RF51: the plain walks take no fall that hurts (GotoOptions.hurtFalls false): the farmer's pickups. A walk that
   * found no way planned once more with such falls (`no way without a fall that hurts; planning with it`), 2 ticks.
   */
  hurtFalls?: false;
  /**
   * Track RF64 (Realm check 60: the guard's pickup after a fight walked into a pen for 3 wool, and the next chore's walk
   * left it by the gate as a sheep went out): why a walk from the body to an item would go into or out of a pen (the
   * gate guard's `across`), or undefined. Such an item is left where it lies: the chores' collects never cross a pen's
   * fence; a pen job's own pickups do not pass it.
   */
  across?: (from: Vec3, to: Vec3) => string | undefined;
}

/**
 * Track RF51: an item actor rests this far over the floor it lies on (on a full block's top 0.125 over it; on farmland,
 * whose top is 0.9375 of its cell, 0.0625 into the cell over it).
 */
export const ITEM_REST = 0.125;

/**
 * Track RF51 (Realm check 47), docs/dev/farming.md "Terraced fields": the level of a floor, the feet's height rounded. A
 * body on farmland (its feet 0.9375 into the farmland's cell) and one on a full block a cell higher (its feet at the
 * next cell's 0) stand on one level, as do the items lying there. Before (Track RF38), the floor of the y: an item on a
 * full block one terrace down had the level of a body on farmland one terrace up, and a collect walked to it after
 * the walk to an item on that terrace's farmland had ended `unreachable` (on the Realm 22:43:25, two walks in 0.3 s).
 */
export function floorLevel(feetY: number): number {
  return Math.round(feetY);
}

/** Track RF51: the level of the floor an item lying at `itemY` rests on (`floorLevel`). */
export function itemLevel(itemY: number): number {
  return floorLevel(itemY - ITEM_REST);
}

/** Track RF51: a level pair learnt counts within this many blocks (on the level) of where the body stood. */
export const LEVEL_NEAR = 8;
/** Track RF51: places kept for one level pair at most (the oldest out first). */
const LEVEL_PLACES = 32;

/**
 * Track RF51 (Realm check 47), docs/dev/farming.md "Terraced fields": the levels no walk reached from the body's level,
 * with where the body stood when a walk ended `unreachable`. The farmer keeps one for its drop sweeps and its collects
 * (cleared when the body's level changes): on the Realm each sweep's walk one terrace down ended `unreachable`, and
 * the collect right after it walked to a drop on that terrace again, 35 walks in a run of 15 min. A pair holds only
 * within `near` blocks of a place it was learnt at: from farther along a terrace a way down may be within a walk's bound.
 */
export class LevelWays {
  private readonly no = new Map<string, Vec3[]>();
  readonly near: number;
  constructor(near = LEVEL_NEAR) {
    this.near = near;
  }

  /** No walk from the body with its feet at `from` to level `to`: one ended `unreachable` within `near` of it. */
  shut(from: Vec3, to: number): boolean {
    const at = this.no.get(`${floorLevel(from.y)}>${to}`);
    return !!at?.some((p) => Math.hypot(p.x - from.x, p.z - from.z) <= this.near);
  }

  /** A walk from `from` to level `to` (another level than the body's) ended `unreachable`. */
  note(from: Vec3, to: number): void {
    const level = floorLevel(from.y);
    if (level === to) return;
    const k = `${level}>${to}`;
    const at = this.no.get(k) ?? this.no.set(k, []).get(k)!;
    at.push({ x: from.x, y: from.y, z: from.z });
    if (at.length > LEVEL_PLACES) at.shift();
  }

  clear(): void {
    this.no.clear();
  }

  get size(): number {
    return this.no.size;
  }
}

/** An item given up on is walked to again once it lies this far (blocks, on any axis) from where it lay. */
export const MISSED_MOVE = 0.5;

/** `missed` keeps at most this many items: past it, the items no longer in the world are dropped from it. */
export const MISSED_KEEP = 256;

/**
 * Track RF28: how far over the item's cell (`cellY`) the feet may stand for the server to hand over an item lying at
 * `itemY`: its pickup box reaches 0.5 under the feet (the item's own box, 0.25 high, is left as slack).
 */
export function pickupAbove(itemY: number, cellY: number): number {
  return itemY + 0.5 - cellY;
}

/** Drops never worth a walk that digs or places: saplings, sticks, apples, seeds. */
export function isMinorDrop(name: string): boolean {
  const n = name.startsWith('minecraft:') ? name.slice(10) : name;
  return n.endsWith('_sapling') || n === 'stick' || n === 'apple' || n.endsWith('_seeds') || n === 'mangrove_propagule' || n === 'wheat_seeds';
}

export type CollectResult = SkillResult & {
  /** Items gained by name (inventory deltas over the call). */
  gained: Record<string, number>;
  /** Item actors that disappeared after an approach. */
  pickedUp: number;
  /** Items ignored: unreachable, did not fit, or not picked up after the approaches. */
  skipped: number;
  ticks: number;
  corrections: number;
  /** Walks that may dig and place (`hard`), scaffold blocks they placed and left in the world. */
  hardWalks?: number;
  scaffoldPlaced?: number;
  scaffoldLeft?: number;
};

const ITEM = 'minecraft:item';

function totals(slots: readonly (ItemStack | null)[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of slots) if (s) m.set(s.name, (m.get(s.name) ?? 0) + s.count);
  return m;
}

/**
 * Track RF35: an item is in a collect's range when it is within `radius` of the origin on the
 * level and within `radius` above or below it (a cylinder, not a ball). The drops of a dig or a fight lie on the floor
 * under where they fell: on the Realm the drops on a pit's floor 7 down and 4 off (8.1 in 3D) lay just past r=8 while a
 * drop 8 off on the level was taken. A fall the bot cannot walk back from is still refused by the way-back rule
 * (wayback.ts), not by the range.
 */
export function inCollectRange(p: Vec3, origin: Vec3, radius: number): boolean {
  return Math.hypot(p.x - origin.x, p.z - origin.z) <= radius && Math.abs(p.y - origin.y) <= radius;
}

export async function collectItems(radius: number, timeoutTicks: number, deps: CollectDeps, opts: CollectOptions = {}): Promise<CollectResult> {
  const log = deps.logger ?? silentLogger;
  const origin = opts.origin ?? { ...deps.state().pos };
  const before = totals(deps.inventory.slots);
  const c0 = deps.state().corrections;
  const attempts = new Map<bigint, number>();
  const settleWaits = new Map<bigint, number>();
  const now = deps.now ?? (() => performance.now());
  const skip = new Set<bigint>();
  const tick0 = deps.state().tick;
  const elapsed = () => Number(deps.state().tick - tick0);
  let ticks = 0;
  let pickedUp = 0;
  const hardTried = deps.hardTried ?? new Set<bigint>();
  let hardWalks = 0;
  let scaffoldPlaced = 0;
  let scaffoldLeft = 0;
  const missed = opts.missed;
  if (missed && missed.size > MISSED_KEEP) for (const id of [...missed.keys()]) if (!deps.entities().has(id)) missed.delete(id);
  /** Items left lying as before (given up on in an earlier call and not moved since). */
  const leftAsBefore = new Set<bigint>();
  /**
   * Track RF38 (levelSkip): body level > item floor level pairs a walk found no way between in this call (wherever the
   * body stands); items passed over on them. Track RF51: by `floorLevel` / `itemLevel`, and the caller's `LevelWays`
   * too (near where it learnt each pair).
   */
  const noLevel = new LevelWays(Infinity);
  const shared = opts.levelSkip instanceof LevelWays ? opts.levelSkip : undefined;
  let levelSkipped = 0;
  const levelIds = new Set<bigint>(); // (Track RF61: the tally's)
  const stillMissed = (e: EntityInfo): boolean => {
    const m = missed?.get(e.runtimeId);
    if (!m) return false;
    if (Math.abs(m.x - e.pos.x) < MISSED_MOVE && Math.abs(m.y - e.pos.y) < MISSED_MOVE && Math.abs(m.z - e.pos.z) < MISSED_MOVE) return true;
    missed!.delete(e.runtimeId); // it moved: worth a walk again
    return false;
  };
  const giveUp = (e: EntityInfo): void => {
    skip.add(e.runtimeId);
    missed?.set(e.runtimeId, { ...e.pos });
  };
  const result = (r: SkillResult): CollectResult => {
    const after = totals(deps.inventory.slots);
    const gained: Record<string, number> = {};
    for (const [n, c] of after) {
      const d = c - (before.get(n) ?? 0);
      if (d > 0) gained[n] = d;
    }
    const out: CollectResult = { ...r, gained, pickedUp, skipped: skip.size, ticks: elapsed(), corrections: deps.state().corrections - c0 };
    if (hardWalks) Object.assign(out, { hardWalks, scaffoldPlaced, scaffoldLeft });
    const hard = hardWalks ? `, ${hardWalks} hard walk(s) (${scaffoldPlaced} scaffold placed, ${scaffoldLeft} left)` : '';
    if (opts.tally) {
      for (const id of leftAsBefore) opts.tally.left.add(id);
      for (const id of levelIds) opts.tally.level.add(id);
    }
    const left = opts.tally ? '' : `${leftAsBefore.size ? `, ${leftAsBefore.size} left where it lay before` : ''}${levelSkipped ? `, ${levelSkipped} passed over on a level no walk reached` : ''}`;
    log.info(`collect r=${radius}: ${r.ok ? 'ok' : r.reason}, gained ${JSON.stringify(gained)}, ${pickedUp} picked up, ${skip.size} skipped${left}, ${ticks} ticks${hard}`);
    return out;
  };
  const candidates = (): EntityInfo[] =>
    [...deps.entities().values()].filter((e) => {
      if (e.type !== ITEM || e.item === undefined || skip.has(e.runtimeId) || deps.ignore?.(e.runtimeId)) return false;
      if (opts.filter && !opts.filter(e.item)) return false;
      if (!inCollectRange(e.pos, origin, radius)) return false; // (Track RF35: level radius, and as far up or down)
      if (stillMissed(e)) {
        leftAsBefore.add(e.runtimeId);
        return false;
      }
      return true;
    });

  let hardTicks = 0; // ticks spent in hard walks and their cleanup: on top of timeoutTicks
  while ((ticks = elapsed()) - hardTicks < timeoutTicks) {
    if (deps.cancelled()) return result({ ok: false, reason: 'interrupted' });
    const all = candidates();
    const fits = all.filter((e) => deps.inventory.room(e.item!.name, maxStackOf(e.item!.name)) > 0);
    if (all.length === 0) {
      if (elapsed() >= (opts.graceTicks ?? 10)) return result({ ok: true });
      await deps.waitTicks(2);
      continue;
    }
    if (fits.length === 0) return result({ ok: false, reason: 'inventory_full' });
    const pos = deps.state().pos;
    fits.sort((a, b) => Math.hypot(a.pos.x - pos.x, a.pos.y - pos.y, a.pos.z - pos.z) - Math.hypot(b.pos.x - pos.x, b.pos.y - pos.y, b.pos.z - pos.z));
    const e = fits[0]!;
    // A drop still falling (its y keeps changing) has no reachable floor yet.
    const waited = settleWaits.get(e.runtimeId) ?? 0;
    if (now() - e.updatedAt < (opts.settleMs ?? 250) && waited < (opts.maxSettleTicks ?? 60)) {
      settleWaits.set(e.runtimeId, waited + 2);
      await deps.waitTicks(2);
      continue;
    }
    const n = (attempts.get(e.runtimeId) ?? 0) + 1;
    attempts.set(e.runtimeId, n);
    if (n > (opts.attemptsPerItem ?? 2)) {
      giveUp(e);
      log.info(`collect: giving up on ${e.item!.name} x${e.item!.count} at ${e.pos.x.toFixed(1)} ${e.pos.y.toFixed(1)} ${e.pos.z.toFixed(1)}`);
      continue;
    }
    // Item actors rest about 0.125 above the floor they lie on. The server picks an item up when the player's box
    // grown by 1 block sideways and 0.5 up and down touches it, so the bot does not need to stand in the item's cell:
    // the cell itself when it can stand there, else one of the cells around it, below it (the drop in the hole an ore
    // left in a wall or a ceiling) or on top of it. A 3D `near` goal sent the bot 16 blocks around a cave for a
    // diamond 1 block away (Realm, 2026-10-30: 3 of 7 diamonds left in their holes).
    const cell = { x: Math.floor(e.pos.x), y: Math.floor(e.pos.y + 0.01), z: Math.floor(e.pos.z) };
    if (opts.levelSkip && (noLevel.shut(pos, itemLevel(e.pos.y)) || shared?.shut(pos, itemLevel(e.pos.y)))) {
      giveUp(e);
      levelSkipped++;
      levelIds.add(e.runtimeId);
      continue;
    }
    // The second approach goes onto the item's floor only: `getToBlock` can be met already where the bot stands, beside
    // the cell but out of the server's pickup box for an item at a cell corner (wood-fell e2e 2026-10-30: two goto's of
    // 0 blocks, then the log was given up).
    // Track RF28: never from a floor a block over the item's (the server's box reaches 0.5 under the feet: a cocoa bean in
    // a hole beside the garden was walked to 3 times from its edge, within `near`'s 1.5, and left: `giving up`)
    // Track RF34: never a fall into a place no walk climbs out of (RC34: the pickup after a fight dropped 6.9 into a
    // clear's new pit for 2 cobblestone and sat on its floor)
    const trap = deps.wayBack?.(pos, e.pos) ?? opts.across?.(pos, e.pos);
    if (trap) {
      giveUp(e);
      log.info(`collect: ${e.item!.name} at ${e.pos.x.toFixed(1)} ${e.pos.y.toFixed(1)} ${e.pos.z.toFixed(1)} not walked to (${trap}): left where it lies`);
      continue;
    }
    const above = pickupAbove(e.pos.y, cell.y);
    const near: NavGoal = { type: 'near', p: { x: e.pos.x, y: cell.y, z: e.pos.z }, r: opts.near ?? 0.8, above };
    const goal: NavGoal = n >= 2 ? near : { type: 'any', goals: [near, { type: 'getToBlock', p: cell, reach: 1.6, face: false, low: 2, high: 0 }] };
    // decision 0127: a pickup is worth a short way only (nearWay): an item no such way reaches ends
    // `unreachable` in a few ticks (then the hard walk, or the next item) instead of whole-world searches until the timeout
    const g = await deps.goto(goal, { timeoutTicks: Math.max(20, Math.min(400, timeoutTicks - ticks)), maxWay: nearWay(pos, e.pos), ...(opts.avoidFarmlandDrops ? { avoidFarmlandDrops: true } : {}), ...(opts.closeDoors ? { closeDoors: true } : {}), ...(opts.digWay === false ? { digWay: false } : {}), ...(opts.hurtFalls === false ? { hurtFalls: false } : {}), ...(opts.gateWait !== undefined ? { gateWait: opts.gateWait } : {}) });
    if (!g.ok && g.reason === 'interrupted') return result({ ok: false, reason: 'interrupted' });
    const perWalk = Math.min(opts.hardTicks ?? 300, Math.max(120, timeoutTicks)); // a pillar of 4 takes about 60 ticks plus the walk
    const hardOk =
      opts.hard &&
      deps.hardGoto &&
      !hardTried.has(e.runtimeId) &&
      !isMinorDrop(e.item!.name) &&
      (!opts.hardFilter || opts.hardFilter(e.item!)) &&
      hardWalks < (opts.hardWalks ?? 2) &&
      hardTicks + perWalk <= Math.max(timeoutTicks, perWalk);
    // a goal the navigator blacklisted after earlier failures is no way there either (no walk that digs for it, as before)
    const noWay = !g.ok && (g.reason === 'unreachable' || g.reason === 'blacklisted');
    if (!g.ok && g.reason === 'unreachable' && hardOk) {
      // on a ledge, in a hole: one walk that may dig and place, its scaffold dug again after the pickup
      hardTried.add(e.runtimeId);
      hardWalks++;
      const h0 = elapsed();
      const record = deps.scaffold ?? new ScaffoldRecord();
      const size0 = record.size;
      // onto the item's own floor: a walk that may place stops at the first goal it can, and the `getToBlock` member (2 below
      // the item, beside it) ended on a 2-block pillar out of the pickup reach of an item lying at a cell corner (e2e, 1 of 5)
      const onFloor: NavGoal = { type: 'near', p: { x: e.pos.x, y: cell.y, z: e.pos.z }, r: opts.near ?? 0.8, above };
      const h = await deps.hardGoto!(onFloor, { allowBreak: true, allowPlace: true, timeoutTicks: perWalk }, record, opts.hardBlocks ?? 8);
      if (h.ok) {
        for (let i = 0; i < 10 && deps.entities().has(e.runtimeId); i++) await deps.waitTicks(1);
        if (!deps.entities().has(e.runtimeId)) pickedUp++;
      }
      const placed = Math.max(0, record.size - size0);
      log.info(`collect: ${e.item!.name} at ${e.pos.x.toFixed(1)} ${e.pos.y.toFixed(1)} ${e.pos.z.toFixed(1)}: walk with digging / placing ${h.ok ? 'ok' : h.reason}, ${placed} scaffold block(s)`);
      scaffoldPlaced += placed;
      if (record.size > 0 && deps.clearScaffold) scaffoldLeft += (await deps.clearScaffold(record)).left.filter((l) => l.why !== 'interrupted').length;
      else scaffoldLeft += placed;
      hardTicks += elapsed() - h0;
      if (deps.cancelled()) return result({ ok: false, reason: 'interrupted' });
      continue;
    }
    if (noWay) {
      // e.g. on top of leaves: the next approach is the same search on the same ground, so it is given up at once (a
      // caller that keeps `missed` walks to it again once it moved: the leaves under it decayed)
      giveUp(e);
      if (opts.levelSkip) {
        noLevel.note(pos, itemLevel(e.pos.y));
        shared?.note(pos, itemLevel(e.pos.y));
      }
      log.info(`collect: ${e.item!.name} at ${e.pos.x.toFixed(1)} ${e.pos.y.toFixed(1)} ${e.pos.z.toFixed(1)} unreachable: left where it lies`);
      continue;
    }
    // Pickup follows within a few ticks of touching it.
    for (let i = 0; i < 10 && deps.entities().has(e.runtimeId); i++) await deps.waitTicks(1);
    if (!deps.entities().has(e.runtimeId)) pickedUp++;
  }
  return result({ ok: false, reason: 'timeout' });
}
