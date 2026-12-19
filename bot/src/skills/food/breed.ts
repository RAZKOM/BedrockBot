// Breeding (docs/dev/food.md "Breeding"): feed pairs of adult animals with their food so
// they make a baby. Per animal: walk next to it (a `near` goal, 1.8 blocks), put the food in the hand
// (select the hotbar slot, or pull it from the main inventory with the combat skill's HotbarPuller),
// look at it, and send the same packet the client sends for a right click on a mob:
//
//   interact { action_id: 'mouse_over_entity', target_entity_id, position }       (the hover, harmless)
//   inventory_transaction { transaction_type: 'item_use_on_entity', transaction_data: { entity_runtime_id,
//     action_type: 'interact', hotbar_slot, hand: 'main_hand', held_item (wire item), player_pos (eye),
//     click_pos (the aim point relative to the mob's position) } }
//
// The server takes one item and puts the mob in love mode (actor flag `inlove` in set_entity_data); two
// mobs in love near each other walk together and a baby appears (add_entity with the `baby` flag)
// a few seconds later. Verified on BDS 1.26.60.6 by the food-breed e2e (docs/dev/food.md "Packets").
// After feeding, the bot steps 4 blocks away from the pair (it would stand in their way) and waits up
// to 10 s for the babies. Parents can breed again after 5 minutes (vanilla); fed mobs are remembered
// for that long and never fed twice, and the hunt spares them (Hunter `spare`). The result counts the food used and,
// when fewer pairs than asked were fed, says why (`shortWhy`: how many were ready and what the others were, a mob
// that did not take the food or could not be reached, a fence between them, the food running out).
import { silentLogger, type Logger } from '../../log.ts';
import type { ItemV4 } from '../../world/packets.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { bareType, entityFeet, entitySize, isPlayerEntity } from '../combat/hostiles.ts';
import { EYE_HEIGHT, lookAngles } from '../dig/look.ts';
import type { Goal } from '../nav/goals.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { foodKindOf } from './finder.ts';
import { GateMisses, GatePast, inPenOrRim, insidePen, walkSkips, type Pen } from './pen.ts';

/** What each food animal eats to breed (Bedrock item ids without the namespace), preferred first. */
export const BREED_FOOD: Readonly<Record<string, readonly string[]>> = {
  cow: ['wheat'],
  mooshroom: ['wheat'],
  sheep: ['wheat'],
  pig: ['carrot', 'potato', 'beetroot'],
  chicken: ['wheat_seeds', 'beetroot_seeds', 'pumpkin_seeds', 'melon_seeds', 'torchflower_seeds', 'pitcher_pod'],
  rabbit: ['dandelion', 'yellow_flower', 'carrot', 'golden_carrot'],
};

/** Parents cannot breed again for this long (vanilla 5 minutes). */
export const BREED_COOLDOWN_MS = 5 * 60_000;
/** Feeding distance (eye to the mob's position). */
const FEED_REACH = 3;
/** Babies are counted within this many blocks of a pair. */
const BABY_RADIUS = 8;

const short = (name: string): string => (name.startsWith('minecraft:') ? name.slice(10) : name);

/** The breeding items of a kind (empty for non-food mobs). */
export function breedFoodOf(kind: string): readonly string[] {
  return BREED_FOOD[bareType(kind)] ?? [];
}

/** Items carried (slots 0..35) that a kind breeds with. */
export function breedItemCount(slots: readonly (ItemStack | null | undefined)[], kind: string): number {
  let n = 0;
  for (const c of breedItemCounts(slots, kind).values()) n += c;
  return n;
}

/** Items carried (slots 0..35) that a kind breeds with, by item (no namespace). */
export function breedItemCounts(slots: readonly (ItemStack | null | undefined)[], kind: string): Map<string, number> {
  const food = breedFoodOf(kind);
  const out = new Map<string, number>();
  for (let i = 0; i < Math.min(slots.length, 36); i++) {
    const it = slots[i];
    const name = it ? short(it.name) : '';
    if (it && it.count > 0 && food.includes(name)) out.set(name, (out.get(name) ?? 0) + it.count);
  }
  return out;
}

/** The plural of a kind for the replies (`cows`; `sheep` stays `sheep`). */
export function kindPlural(kind: string): string {
  return kind === 'sheep' ? kind : `${kind}s`;
}

/** Score for the hotbar puller: a breeding item of `kind` (preferred first), else 0. */
export function breedItemScore(kind: string): (it: ItemStack) => number {
  const food = breedFoodOf(kind);
  return (it) => {
    const i = food.indexOf(short(it.name));
    return i < 0 ? 0 : 100 - i;
  };
}

const AIR_ITEM: ItemV4 & { extra: unknown } = { network_id: 0, count: 0, metadata: 0, has_stack_id: false, block_runtime_id: 0, extra: { has_nbt: 0, can_place_on: [], can_destroy: [] } };

/** The packet of a right click on a mob with the held item (BDS 1.26.60 shape). */
export function feedTransaction(a: { target: bigint; hotbarSlot: number; held: ItemV4 | undefined; eye: Vec3; click: Vec3 }): Record<string, unknown> {
  return {
    transaction: {
      legacy: { legacy_request_id: 0 },
      transaction_type: 'item_use_on_entity',
      actions: [],
      transaction_data: {
        entity_runtime_id: a.target,
        action_type: 'interact',
        hotbar_slot: a.hotbarSlot,
        hand: 'main_hand',
        held_item: a.held && a.held.network_id !== 0 ? a.held : AIR_ITEM,
        player_pos: { ...a.eye },
        click_pos: { ...a.click },
      },
    },
  };
}

export interface BreedMover {
  goto(goal: Goal, opts?: GotoOptions): Promise<SkillResult>;
}

export interface BreedLoop {
  readonly state: { readonly pos: Vec3 };
  setCommand(c: { yaw?: number; pitch?: number }): void;
  waitTicks(n: number): Promise<void>;
}

export interface BreedHotbar {
  select(slot: number): boolean;
  rawItem(slot: number): ItemV4 | undefined;
}

export interface BreedPuller {
  pull(job: string, score: (item: ItemStack) => number, opts?: { select?: boolean }): Promise<PullResult> | undefined;
  /** Track RF30: the pull undone at the job's end (the item it parked back in its hotbar slot; hotbar-moves.ts putBack). */
  putBack?(r: PullResult, parkedName: string | undefined): Promise<boolean>;
}

/** What a pull did (hotbar-moves.ts EnsureResult): the slot, and the main-inventory slot the hotbar item went to. */
export interface PullResult {
  ok: boolean;
  slot?: number;
  item?: string;
  moved?: boolean;
  from?: number;
  parked?: number;
  exchanged?: boolean;
  /** why a pull failed (EnsureResult's reason) */
  reason?: string;
}

/**
 * Track RF30: the pulls of a job (an item moved into the hotbar that parked another), undone at its end: RC30's
 * breeding left its wheat in slot 0 and the owner's cobblestone in the main inventory.
 */
export class PullUndo {
  private readonly pulls: { r: PullResult; name: string }[] = [];
  /** Record a pull: `parked` the parked item's name (read from its slot right after the pull). */
  note(r: PullResult | undefined, slots: readonly (ItemStack | null)[]): void {
    if (!r?.ok || !r.moved || r.parked === undefined) return;
    const name = slots[r.parked]?.name;
    if (name) this.pulls.push({ r, name });
  }
  async undo(puller: BreedPuller | undefined): Promise<void> {
    const list = this.pulls.splice(0).reverse();
    if (!puller?.putBack) return;
    for (const p of list) await puller.putBack(p.r, p.name).catch(() => false);
  }
}

export interface BreederDeps {
  entities: () => ReadonlyMap<bigint, EntityInfo>;
  mover: BreedMover;
  loop: BreedLoop;
  inventory: { readonly slots: readonly (ItemStack | null)[]; readonly selected: number };
  hotbar: BreedHotbar;
  /** Main inventory -> hotbar moves (CombatController.puller). */
  puller?: BreedPuller | undefined;
  source: { queue(name: string, params: Record<string, unknown>): void };
  isBaby(rid: bigint): boolean;
  /** Love mode (the `inlove` flag); without it only the item count tells a feed worked. */
  isInLove?(rid: bigint): boolean;
  isDead?(rid: bigint): boolean;
  /** Babies first seen at or after `since` (performance.now() ms). */
  babiesSince?(since: number): bigint[];
  penOf?(e: EntityInfo): Pen | undefined;
  /** The pen around a feet position (the bot's: after feeding inside a pen it walks out, closing the gate). */
  penAt?(feet: Vec3): Pen | undefined;
  /** Walk out of a pen and close its gates (pen.ts leavePen). */
  leavePen?(pen: Pen, cancelled: () => boolean): Promise<{ ok: boolean; closed: number; reason?: string | undefined }>;
  /** Close the open gates of a pen within reach (pen.ts closePenGates); after walking into a pen. */
  closeGates?(pen: Pen, cancelled: () => boolean): Promise<number>;
  /** Track RF30: into a pen whose gate a walk found crowded (cross.ts enterPen: the lure, the step over the fence). */
  enterPen?(pen: Pen, r: SkillResult, cancelled: () => boolean): Promise<{ ok: boolean }>;
  /** Track RF32: a block to step over a fence on is carried (GatePast: no wait at a crowded gate); Track RF41: or a food all of `pen`'s animals follow. */
  canStep?(pen?: Pen): boolean;
  log?: Logger;
  now?: () => number;
}

export interface BreedOptions {
  /** Kind to breed (`cow`); default: the kind with the most adults that the bot has food for. */
  kind?: string | undefined;
  /** Pairs to feed (each pair makes one baby). */
  pairs: number;
  /** Where to look for adults, and how far (horizontal). */
  center: Vec3;
  radius: number;
  /** Only animals of this pen. */
  pen?: Pen | undefined;
  /** Wait this long for the babies after feeding (ticks). Default 200 (10 s). */
  waitTicks?: number;
}

/**
 * Track RF30: `behind`: the pairs stand behind a crowded pen gate (kept shut for the animals in the pen). Track RF31:
 * `no_hand`: the food carried could not be put in the hand (the hotbar move was refused): nothing fed, no walk on.
 */
export type BreedReason = 'done' | 'no_food' | 'no_pair' | 'interrupted' | 'refused' | 'behind' | 'no_hand';

export interface BreedResult {
  ok: boolean;
  reason: BreedReason;
  kind: string | undefined;
  /** Animals fed (the server took the item). */
  fed: number;
  /** Pairs fully fed. */
  pairs: number;
  /** Babies that appeared near the pairs within the wait. */
  babies: number;
  /** Feeds the server did not take (no item used, no love mode). */
  refused: number;
  ms: number;
  /** The kind's food used, by item (carried at the start minus at the end). */
  used?: Record<string, number> | undefined;
  /** Why fewer pairs than asked were fed, in plain words (only then). */
  why?: string | undefined;
  /** Track RF30: the animals behind a crowded pen gate (`2 sheep behind the crowded gate at x y z`). */
  behind?: string | undefined;
}

/** Track RF31: the step clear of the fed pair is a near walk worth at most this many blocks (GotoOptions.maxWay). */
export const STAND_CLEAR_WAY = 8;

/** Track RF30: over the fence, the walk to a penned animal ends this near it (blocks; within FEED_REACH of the eye). */
export const FEED_OVER_FENCE_R = 2.3;

/** What the `!breed` end line adds after the babies: the food used, then why a pair is short (`, 2 wheat used; ...`). */
export function breedDetails(r: Pick<BreedResult, 'used' | 'why'>): string {
  const used = Object.entries(r.used ?? {})
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k}`);
  return `${used.length ? `, ${used.join(', ')} used` : ''}${r.why ? `; ${r.why}` : ''}`;
}

/** The kind's mobs round a point as the breeder sees them: ready adults, babies, adults in love, adults fed lately. */
export interface HerdCensus {
  ready: number;
  babies: number;
  inLove: number;
  fedLately: number;
}

/** Why fewer pairs than wanted: the herd at the start, and what the job met. Undefined when nothing explains it. */
export function shortWhy(a: {
  kind: string;
  want: number;
  where: string;
  census: HerdCensus;
  noFood?: string | undefined;
  split?: boolean;
  refused: number;
  gone: number;
}): string | undefined {
  const parts: string[] = [];
  const plural = kindPlural(a.kind);
  const one = (n: number, word: string, many: string): string => `${n} ${n === 1 ? word : many}`;
  if (a.census.ready < 2 * a.want) {
    const c = a.census;
    const not = [c.babies ? one(c.babies, 'baby', 'babies') : '', c.fedLately ? `${c.fedLately} fed in the last 5 minutes` : '', c.inLove ? `${c.inLove} already in love` : ''].filter(Boolean);
    parts.push(`only ${c.ready} ${c.ready === 1 ? a.kind : plural} ${c.ready === 1 ? 'was' : 'were'} ready ${a.where}${not.length ? ` (not ready: ${not.join(', ')})` : ''}`);
  }
  if (a.split) parts.push(`the other ready ${plural} stand on the other side of a fence`);
  if (a.refused) parts.push(`${one(a.refused, a.kind, plural)} did not take the food`);
  if (a.gone) parts.push(`${one(a.gone, a.kind, plural)} walked off or could not be reached`);
  if (a.noFood) parts.push(`out of ${a.noFood} (2 a pair)`);
  return parts.length ? parts.join('; ') : undefined;
}

/** Adult food mobs that may be fed now: not babies, not dead, not in love, not fed within the cooldown. */
export function breedable(
  entities: Iterable<EntityInfo>,
  q: { kind?: string | undefined; center: Vec3; radius: number; isBaby(rid: bigint): boolean; isDead?(rid: bigint): boolean; isInLove?(rid: bigint): boolean; fedRecently?(rid: bigint): boolean; inPen?(e: EntityInfo): boolean },
): Map<string, EntityInfo[]> {
  const out = new Map<string, EntityInfo[]>();
  for (const e of entities) {
    if (isPlayerEntity(e)) continue;
    const kind = foodKindOf(e.type);
    if (!kind || (q.kind && q.kind !== kind)) continue;
    const rid = e.runtimeId;
    if (q.isBaby(rid) || q.isDead?.(rid) || q.isInLove?.(rid) || q.fedRecently?.(rid)) continue;
    const f = entityFeet(e);
    if (Math.hypot(f.x - q.center.x, f.z - q.center.z) > q.radius || Math.abs(f.y - q.center.y) > 8) continue;
    if (q.inPen && !q.inPen(e)) continue;
    const list = out.get(kind) ?? [];
    list.push(e);
    out.set(kind, list);
  }
  return out;
}

/**
 * The pair to feed from `list` (nearest to the bot first): the first animal with a partner in the same pen
 * (`penId`: undefined = not in a pen; two animals outside any pen pair up), and its nearest such partner.
 */
export function samePenPair(list: readonly EntityInfo[], penId: (e: EntityInfo) => string | undefined, dist: (a: Vec3, b: Vec3) => number): [EntityInfo, EntityInfo] | undefined {
  for (const a of list) {
    const id = penId(a);
    const fa = entityFeet(a);
    let best: EntityInfo | undefined;
    let bestD = Infinity;
    for (const b of list) {
      if (b === a || penId(b) !== id) continue;
      const dd = dist(entityFeet(b), fa);
      if (dd < bestD) {
        bestD = dd;
        best = b;
      }
    }
    if (best) return [a, best];
  }
  return undefined;
}

export class Breeder {
  private readonly d: BreederDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  /** runtime id -> when it was fed (ms, deps.now()). */
  readonly fedAt = new Map<bigint, number>();
  /** Totals (status, measurements). */
  readonly totals = { fed: 0, refused: 0, pairs: 0, babies: 0 };
  /** Track RF30: the animals a walk could not reach past a crowded pen gate this run; the pens gone into past one. */
  private readonly misses = new GateMisses();
  private readonly past = new GatePast();
  private readonly undo = new PullUndo();
  /** The mob being fed right now. */
  current: { kind: string; runtimeId: bigint } | undefined;

  constructor(d: BreederDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.now = d.now ?? (() => performance.now());
  }

  /** Fed within the cooldown (the hunt spares it; it is not fed again). */
  fedRecently(rid: bigint): boolean {
    const t = this.fedAt.get(rid);
    return t !== undefined && this.now() - t < BREED_COOLDOWN_MS;
  }

  /** Breedable adults by kind around a point (for the chore and the replies). */
  candidates(o: Pick<BreedOptions, 'kind' | 'center' | 'radius' | 'pen'>): Map<string, EntityInfo[]> {
    const d = this.d;
    const pen = o.pen;
    return breedable(d.entities().values(), {
      kind: o.kind,
      center: o.center,
      radius: o.radius,
      isBaby: (r) => d.isBaby(r),
      isDead: (r) => d.isDead?.(r) ?? false,
      isInLove: (r) => d.isInLove?.(r) ?? false,
      fedRecently: (r) => this.fedRecently(r),
      ...(pen ? { inPen: (e: EntityInfo) => d.penOf?.(e)?.id === pen.id } : {}),
    });
  }

  /** The kind's mobs within the area (and pen) by state, for the end line's reason. */
  census(o: Pick<BreedOptions, 'center' | 'radius' | 'pen'>, kind: string): HerdCensus {
    const d = this.d;
    const out: HerdCensus = { ready: this.candidates({ ...o, kind }).get(kind)?.length ?? 0, babies: 0, inLove: 0, fedLately: 0 };
    for (const e of d.entities().values()) {
      if (isPlayerEntity(e) || foodKindOf(e.type) !== kind || d.isDead?.(e.runtimeId)) continue;
      const f = entityFeet(e);
      if (Math.hypot(f.x - o.center.x, f.z - o.center.z) > o.radius || Math.abs(f.y - o.center.y) > 8) continue;
      if (o.pen && d.penOf?.(e)?.id !== o.pen.id) continue;
      if (d.isBaby(e.runtimeId)) out.babies++;
      else if (d.isInLove?.(e.runtimeId)) out.inLove++;
      else if (this.fedRecently(e.runtimeId)) out.fedLately++;
    }
    return out;
  }

  /** The kind to breed: the given one, else the one with the most breedable adults (2+) and 2+ items carried. */
  chooseKind(o: Pick<BreedOptions, 'kind' | 'center' | 'radius' | 'pen'>): { kind: string | undefined; reason?: BreedReason } {
    const c = this.candidates(o);
    const slots = this.d.inventory.slots;
    if (o.kind) {
      if (breedItemCount(slots, o.kind) < 2) return { kind: o.kind, reason: 'no_food' };
      if ((c.get(o.kind)?.length ?? 0) < 2) return { kind: o.kind, reason: 'no_pair' };
      return { kind: o.kind };
    }
    let best: { kind: string; n: number } | undefined;
    let anyPair = false;
    for (const [kind, list] of c) {
      if (list.length < 2) continue;
      anyPair = true;
      if (breedItemCount(slots, kind) < 2) continue;
      if (!best || list.length > best.n) best = { kind, n: list.length };
    }
    if (best) return { kind: best.kind };
    return { kind: undefined, reason: anyPair ? 'no_food' : 'no_pair' };
  }

  async breed(o: BreedOptions, cancelled: () => boolean): Promise<BreedResult> {
    try {
      return await this.breedRun(o, cancelled);
    } finally {
      await this.undo.undo(this.d.puller); // Track RF30: the hotbar as it was
    }
  }

  private async breedRun(o: BreedOptions, cancelled: () => boolean): Promise<BreedResult> {
    const t0 = this.now();
    const res: BreedResult = { ok: false, reason: 'done', kind: undefined, fed: 0, pairs: 0, babies: 0, refused: 0, ms: 0 };
    // the kind's food carried at the start (what the end line counts as used)
    const start: { food?: Map<string, number> } = {};
    const used = (): Record<string, number> | undefined => {
      if (!start.food || !res.kind) return undefined;
      const now = breedItemCounts(this.d.inventory.slots, res.kind);
      return Object.fromEntries([...start.food].map(([k, n]) => [k, Math.max(0, n - (now.get(k) ?? 0))]));
    };
    this.misses.clear();
    this.past.clear();
    const finish = (reason: BreedReason): BreedResult => {
      this.current = undefined;
      if (this.misses.size > 0) res.behind = this.misses.line();
      // Track RF30: nothing fed only because the pair stood behind a crowded gate: said as such (was `no two sheep ready`)
      if (this.misses.size > 0 && res.pairs === 0 && (reason === 'no_pair' || reason === 'refused') && res.refused === 0) reason = 'behind';
      res.used = used();
      res.reason = reason;
      res.ok = reason === 'done' && res.pairs > 0;
      res.ms = this.now() - t0;
      return res;
    };
    const pick = this.chooseKind(o);
    res.kind = pick.kind;
    if (pick.reason || !pick.kind) return finish(pick.reason ?? 'no_pair');
    const kind = pick.kind;
    // Track RF31: the food in the hotbar before any walk (RC31: the pull was refused, the bot walked into the pen and
    // clicked the sheep with no wheat in the hand: "the sheep did not take the food", a failed job)
    if (!(await this.foodInHotbar(kind))) return finish('no_hand');
    if (cancelled()) return finish('interrupted');
    const babiesFrom = performance.now();
    const mids: Vec3[] = [];
    // what the end line says: the food used, and why fewer pairs than asked
    start.food = breedItemCounts(this.d.inventory.slots, kind);
    const census = this.census(o, kind);
    const miss = { noFood: undefined as string | undefined, split: false, gone: 0 };
    const why = (): string | undefined =>
      res.pairs >= o.pairs ? undefined : shortWhy({ kind, want: o.pairs, where: o.pen ? 'in the pen' : `within ${o.radius} blocks`, census, ...miss, refused: res.refused });
    for (let p = 0; p < o.pairs; p++) {
      if (cancelled()) return finish('interrupted');
      if (breedItemCount(this.d.inventory.slots, kind) < 2) {
        if (res.pairs === 0) return finish('no_food');
        miss.noFood = breedFoodOf(kind)[0];
        break;
      }
      const list = this.candidates({ ...o, kind }).get(kind) ?? [];
      if (list.length < 2) {
        if (res.pairs === 0) return finish('no_pair');
        break;
      }
      const me = this.d.loop.state.pos;
      const dist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      list.sort((a, b) => dist(entityFeet(a), me) - dist(entityFeet(b), me));
      // the two of a pair stand on the same side of every fence (both in one pen, or both outside any): a pair
      // split by a fence ate the food, made no baby and was locked out for 5 minutes
      const pair = samePenPair(list, (e) => this.d.penOf?.(e)?.id, dist);
      if (!pair) {
        if (res.pairs === 0) return finish('no_pair');
        miss.split = true;
        break;
      }
      const [a, b] = pair;
      let fedPair = 0;
      for (const e of [a, b]) {
        const r = await this.feed(e, kind, cancelled);
        if (r === 'interrupted') return finish('interrupted');
        if (r === 'no_hand') return finish(res.pairs > 0 ? 'done' : 'no_hand');
        if (r === 'fed') {
          fedPair++;
          res.fed++;
        } else if (r === 'refused') res.refused++;
        else miss.gone++;
      }
      if (fedPair === 2) {
        res.pairs++;
        this.totals.pairs++;
        const pa = entityFeet(this.d.entities().get(a.runtimeId) ?? a);
        const pb = entityFeet(this.d.entities().get(b.runtimeId) ?? b);
        mids.push({ x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2, z: (pa.z + pb.z) / 2 });
      } else if (res.fed === 0 && res.refused >= 2) {
        return finish('refused');
      }
    }
    res.why = why();
    if (mids.length === 0) return finish(res.refused > 0 ? 'refused' : 'no_pair');
    // stand clear of the pairs (4 blocks from the first pair, on the bot's side)
    await this.standClear(mids[0]!, cancelled);
    if (cancelled()) return finish('interrupted');
    const want = res.pairs;
    const wait = o.waitTicks ?? 200;
    for (let t = 0; t < wait; t += 5) {
      res.babies = this.babiesNear(babiesFrom, mids);
      if (res.babies >= want || cancelled()) break;
      await this.d.loop.waitTicks(5);
    }
    res.babies = this.babiesNear(babiesFrom, mids);
    this.totals.babies += res.babies;
    res.used = used();
    this.log.info(`breed: ${res.pairs} of ${o.pairs} ${kind} pair(s) fed, ${res.babies} baby(ies) after ${Math.round((this.now() - t0) / 100) / 10} s${breedDetails(res)}`);
    return finish(cancelled() ? 'interrupted' : 'done');
  }

  private babiesNear(since: number, mids: readonly Vec3[]): number {
    const ids = this.d.babiesSince?.(since) ?? [];
    let n = 0;
    for (const rid of ids) {
      const e = this.d.entities().get(rid);
      if (!e) continue;
      const f = entityFeet(e);
      if (mids.some((m) => Math.hypot(f.x - m.x, f.z - m.z) <= BABY_RADIUS)) n++;
    }
    return n;
  }

  /** Feed one mob: approach, hold the food, look, click. */
  private async feed(e0: EntityInfo, kind: string, cancelled: () => boolean): Promise<'fed' | 'refused' | 'gone' | 'interrupted' | 'no_hand'> {
    const d = this.d;
    const rid = e0.runtimeId;
    this.current = { kind, runtimeId: rid };
    for (let attempt = 0; attempt < 3; attempt++) {
      const e = d.entities().get(rid);
      if (!e || d.isDead?.(rid)) return 'gone';
      const f = entityFeet(e);
      const eye = (): Vec3 => {
        const p = d.loop.state.pos;
        return { x: p.x, y: p.y + EYE_HEIGHT, z: p.z };
      };
      const aim = (): Vec3 => {
        const cur = d.entities().get(rid) ?? e;
        const ff = entityFeet(cur);
        return { x: ff.x, y: ff.y + entitySize(cur.type).h * 0.6, z: ff.z };
      };
      if (Math.hypot(aim().x - eye().x, aim().y - eye().y, aim().z - eye().z) > FEED_REACH - 0.5) {
        // Track RF30: a penned animal with the bot outside its pen: fed over the fence (it comes to the food in the hand)
        const pen0 = d.penOf?.(e);
        const over = pen0 && !insidePen(pen0, d.loop.state.pos) ? FEED_OVER_FENCE_R : 1.8;
        const approach = (g?: GotoOptions): Promise<SkillResult> => d.mover.goto({ type: 'near', p: { x: f.x, y: Math.floor(f.y), z: f.z }, r: over }, { timeoutTicks: 300, closeDoors: true, ...g }); // (Track RF32: `g` no gate wait)
        // Track RF30/RF31: past a crowded gate once a run a pen (the lure, the step over the fence), a pen not got
        // into skipped after; a target in no pen with the bot shut in a pen: out of it first
        const r = await this.past.walk({ pen0, me: () => d.loop.state.pos, approach, cancelled }, d);
        if (cancelled()) return 'interrupted';
        if (walkSkips(r)) {
          if (pen0) this.misses.add(r, kind, rid); // the pen's gate stayed crowded (Track RF29): said in the end line
          return 'gone';
        }
        // walked into the pen: close the gate behind
        const pen = d.penOf?.(d.entities().get(rid) ?? e);
        if (pen && d.closeGates && insidePen(pen, d.loop.state.pos)) await d.closeGates(pen, cancelled);
        if (cancelled()) return 'interrupted';
      }
      // the food in the hand (Track RF31: never a click without it)
      const slot = await this.holdFood(kind);
      if (cancelled()) return 'interrupted';
      if (slot === undefined) return 'no_hand';
      const target = aim();
      if (Math.hypot(target.x - eye().x, target.y - eye().y, target.z - eye().z) > FEED_REACH) continue; // it walked off: approach again
      d.loop.setCommand(lookAngles(eye(), target));
      await d.loop.waitTicks(2);
      if (cancelled()) return 'interrupted';
      const before = breedItemCount(d.inventory.slots, kind);
      const now = aim();
      const cur = d.entities().get(rid) ?? e;
      d.source.queue('interact', { action_id: 'mouse_over_entity', target_entity_id: rid, has_position: true, position: { ...now } });
      d.source.queue('inventory_transaction', feedTransaction({ target: rid, hotbarSlot: slot, held: d.hotbar.rawItem(slot), eye: eye(), click: { x: now.x - cur.pos.x, y: now.y - cur.pos.y, z: now.z - cur.pos.z } }));
      for (let i = 0; i < 20; i++) {
        await d.loop.waitTicks(1);
        if (breedItemCount(d.inventory.slots, kind) < before || d.isInLove?.(rid)) {
          this.fedAt.set(rid, this.now());
          this.totals.fed++;
          this.log.info(`breed: fed ${kind} #${rid} (${i + 1} ticks; in love ${d.isInLove?.(rid) ?? '?'})`);
          return 'fed';
        }
        if (cancelled()) return 'interrupted';
      }
      this.totals.refused++;
      this.log.info(`breed: ${kind} #${rid} did not take the food (attempt ${attempt + 1})`);
    }
    return 'refused';
  }

  /**
   * Track RF31: the kind's food in the hotbar (pulled from the main inventory, not selected: a food in the hand draws
   * the animals to the gate); false when the pull failed. Without a puller (fakes) the hand is tried at the click.
   */
  private async foodInHotbar(kind: string): Promise<boolean> {
    const d = this.d;
    const score = breedItemScore(kind);
    const inBar = (): boolean => d.inventory.slots.slice(0, 9).some((it) => !!it && it.count > 0 && score(it) > 0);
    if (inBar() || !d.puller) return true;
    const r = await d.puller.pull(`breed ${kind}`, score, { select: false });
    this.undo.note(r, d.inventory.slots);
    if (inBar()) return true;
    this.log.info(`breed: the ${breedFoodOf(kind)[0] ?? 'food'} could not be moved to the hotbar${r && !r.ok ? ` (${r.reason})` : ''}`);
    return false;
  }

  /** Select a hotbar slot with the kind's food (pulling it from the main inventory when needed). */
  private async holdFood(kind: string): Promise<number | undefined> {
    const d = this.d;
    const score = breedItemScore(kind);
    const sel = d.inventory.slots[d.inventory.selected];
    if (sel && sel.count > 0 && score(sel) > 0) return d.inventory.selected;
    let best: { slot: number; s: number } | undefined;
    for (let i = 0; i < 9; i++) {
      const it = d.inventory.slots[i];
      if (!it || it.count <= 0) continue;
      const s = score(it);
      if (s > 0 && (!best || s > best.s)) best = { slot: i, s };
    }
    if (!best && d.puller) {
      const r = await d.puller.pull(`breed ${kind}`, score, { select: true });
      this.undo.note(r, d.inventory.slots);
      if (r?.ok) {
        const s2 = d.inventory.slots[d.inventory.selected];
        if (s2 && score(s2) > 0) return d.inventory.selected;
      }
      for (let i = 0; i < 9; i++) {
        const it = d.inventory.slots[i];
        if (it && it.count > 0 && score(it) > 0) best = { slot: i, s: score(it) };
      }
    }
    if (!best) return undefined;
    if (best.slot !== d.inventory.selected) {
      d.hotbar.select(best.slot);
      await d.loop.waitTicks(2);
    }
    return best.slot;
  }

  private async standClear(mid: Vec3, cancelled: () => boolean): Promise<void> {
    const me = this.d.loop.state.pos;
    // inside a pen: out of it, 2 blocks past its nearest side, closing the gate behind (animals stay in)
    // (the pair's pen; the bot counts as inside on its rim too, e.g. standing in the open gate)
    const pen = this.d.penAt?.(mid) ?? this.d.penAt?.(me);
    if (pen && inPenOrRim(pen, me) && this.d.leavePen) {
      const r = await this.d.leavePen(pen, cancelled);
      this.log.info(`breed: left the pen (${r.ok ? 'ok' : (r.reason ?? 'failed')}, ${r.closed} gate(s) closed)`);
      return;
    }
    // Track RF31: fed over the fence, the pair in a pen and the bot out of it: the fence keeps it clear (RC31: a walk to
    // a cell 2 blocks off with no way burnt 5 s)
    if (this.d.penAt?.(mid) && !inPenOrRim(this.d.penAt(mid)!, me)) return;
    let dx = me.x - mid.x;
    let dz = me.z - mid.z;
    const len = Math.hypot(dx, dz);
    if (len >= 4) return;
    if (len < 0.1) {
      dx = 1;
      dz = 0;
    } else {
      dx /= len;
      dz /= len;
    }
    const p = { x: mid.x + dx * 4, y: Math.floor(me.y), z: mid.z + dz * 4 };
    if (cancelled()) return;
    await this.d.mover.goto({ type: 'near', p, r: 1 }, { timeoutTicks: 100, maxWay: STAND_CLEAR_WAY });
  }
}

/** Track RF6 (W12): a known pen (the chorePen) within this many blocks (flat) is looked in by `!breed` too. */
export const BREED_PEN_NEAR = 48;

/** The middle of a pen's inside, at its feet level. */
export function penCentre(pen: Pen): Vec3 {
  return { x: (pen.min.x + pen.max.x + 1) / 2, y: pen.y, z: (pen.min.z + pen.max.z + 1) / 2 };
}

/** Where a `!breed` job looks for its pairs (BreedOptions' area). */
export interface BreedArea {
  kind: string | undefined;
  center: Vec3;
  radius: number;
  pen?: Pen | undefined;
}

export type BreedCheck =
  | { ok: true; area: BreedArea; atPen: boolean }
  | { ok: false; reason: 'no_food' | 'no_pair'; kind: string | undefined; penLooked: Pen | undefined };

/**
 * Track RF6 (W12): `!breed`'s check before it starts (and says it starts): two ready adults of the kind and the food
 * for them round the bot (`radius`), else in the known pen (the chorePen) when it is within BREED_PEN_NEAR blocks; the
 * job then looks there. On the live world `!breed cow 2` at home said `breeding 2 cow pairs`, then at once `no two cows
 * ready within 16 blocks` with the chore's pen about 25 blocks off, and left a failed-job note. A refusal here starts
 * nothing: the reply says why and what to do.
 */
export function breedCheck(b: Pick<Breeder, 'chooseKind'>, o: { kind?: string | undefined; me: Vec3; radius: number; pen?: Pen | undefined }): BreedCheck {
  const here = b.chooseKind({ kind: o.kind, center: o.me, radius: o.radius });
  if (!here.reason && here.kind) return { ok: true, area: { kind: here.kind, center: o.me, radius: o.radius }, atPen: false };
  const pen = o.pen;
  const c = pen ? penCentre(pen) : undefined;
  if (!pen || !c || Math.hypot(c.x - o.me.x, c.z - o.me.z) > BREED_PEN_NEAR) return { ok: false, reason: here.reason === 'no_food' ? 'no_food' : 'no_pair', kind: here.kind ?? o.kind, penLooked: undefined };
  // the whole pen (at most 25 x 25) from its middle
  const radius = Math.max(o.radius, Math.ceil(Math.hypot(pen.max.x - pen.min.x + 1, pen.max.z - pen.min.z + 1) / 2) + 1);
  const there = b.chooseKind({ kind: o.kind, center: c, radius, pen });
  if (!there.reason && there.kind) return { ok: true, area: { kind: there.kind, center: c, radius, pen }, atPen: true };
  const reason = here.reason === 'no_food' || there.reason === 'no_food' ? 'no_food' : 'no_pair';
  return { ok: false, reason, kind: there.kind ?? here.kind ?? o.kind, penLooked: pen };
}
