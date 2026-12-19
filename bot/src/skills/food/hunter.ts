// Hunting for food (docs/food.md): pick the next passive food mob
// (finder.ts: adults only, never below `leave` of a kind within the radius), walk to it with a `near`
// goal, kill it with the combat skill (which refuses players on its own) and pick up the drops with
// the collect skill. Stops after `want` food items, when no target is left, or when cancelled.
// Track RF49 (Realm check 45): its walks to a herd or a target take no fall that costs health while another way exists
// (`huntWalk`: GotoOptions.hurtFalls false first, the fall rules as they are only when that finds no way): on the Realm
// the walk off a ledge to the next pig fell 5.9 and 9.9 blocks (detourFallHp lets a fall of 2 HP save a walk round).
//
//   const h = new Hunter({ entities, position, mover, combat, inventory, isBaby, isDead });
//   const r = await h.hunt({ want: 6, center, leave: () => 2 }, () => token !== myToken);
import { silentLogger, type Logger } from '../../log.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import type { FightResult } from '../combat/combat.ts';
import { bareType, entityFeet } from '../combat/hostiles.ts';
import type { Goal } from '../nav/goals.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { countHerd, foodItemCount, pickTarget, type FoodTarget, type HerdCount } from './finder.ts';
import { GateMisses, GATE_CROWDED, inPenOrRim, insidePen, walkSkips, type Pen } from './pen.ts';
import type { CollectOptions } from '../collect/collect.ts';
import { isFoodDrop, isFoodItem, sweepItems } from '../collect/sweep.ts';

export interface HuntMover {
  goto(goal: Goal, opts?: GotoOptions): Promise<SkillResult>;
  collect(radius: number, timeoutTicks: number, opts?: CollectOptions): Promise<unknown>; // opts (the floor sweep's filter)
}

export interface HuntCombat {
  fight(runtimeId: bigint): Promise<FightResult>;
}

export interface HunterDeps {
  entities: () => ReadonlyMap<bigint, EntityInfo>;
  /** Feet. */
  position: () => Vec3;
  mover: HuntMover;
  combat: HuntCombat;
  inventory: { readonly slots: readonly (ItemStack | null)[] };
  isBaby(rid: bigint): boolean;
  isDead?(rid: bigint): boolean;
  /** the pen a mob stands in (pen.ts PenDetector); without it every mob is wild. */
  penOf?(e: EntityInfo): Pen | undefined;
  /** never hunted (fed for breeding within the last 5 minutes). */
  spare?(rid: bigint): boolean;
  /** the pen around a feet position; after hunting in a pen the bot walks out and closes the gate. */
  penAt?(feet: Vec3): Pen | undefined;
  /** walk out of a pen and close its gates (pen.ts leavePen). */
  leavePen?(pen: Pen, cancelled: () => boolean): Promise<{ ok: boolean; closed: number; reason?: string | undefined }>;
  /** close the open gates of a pen within reach (pen.ts closePenGates); after walking into a pen. */
  closeGates?(pen: Pen, cancelled: () => boolean): Promise<number>;
  /** Track RF30: into a pen whose gate a walk found crowded (cross.ts enterPen): true when the bot is in. */
  enterPen?(pen: Pen, r: SkillResult, cancelled: () => boolean): Promise<{ ok: boolean }>;
  log?: Logger;
  now?: () => number;
}

export interface HuntOptions {
  /** Food items to gather (inventory delta). */
  want: number;
  /** Centre of the search (the bot when the job started). */
  center: Vec3;
  /** Search radius. Default 48. */
  radius?: number;
  /** Adults of each kind to leave within the radius (read every pick: the `foodLeave` setting). */
  leave: () => number;
  /** Drops are picked up within this radius after a kill. Default 8. */
  collectRadius?: number;
  /** Called after every kill with the running totals. */
  onKill?: (r: { kind: string; gained: number; killed: number }) => void;
  /** may penned animals of `kind` in `pen` be taken (down to PEN_KEEP adults)? Default never. */
  penAllowed?: (pen: Pen, kind: string) => boolean;
  /** wild adults of a kind kept beyond `leave` (read every pick: the sheep a bed needs). */
  keep?: (kind: string) => number;
}

/** Track RF30: `drops_left`: a kill's food lies where the bot could not pick it up (in a pen behind its crowded gate); no new kill is made for it. */
export type HuntReason = 'done' | 'none_left' | 'interrupted' | 'drops_left';

export interface HuntResult {
  ok: boolean;
  reason: HuntReason;
  /** Food items gained (inventory delta, measured around every kill and pickup). */
  gained: number;
  killed: number;
  /** Kills by kind. */
  kinds: Record<string, number>;
  fights: { kind: string; reason: string; ticks: number }[];
  /** Track RF30: what was left, in words: a kill's drops not reached, the animals behind a crowded gate. */
  left?: string;
}

/** A target that failed is skipped this long (ms). */
export const IGNORE_MS = 30_000;
/** Closer than this the fight approaches by itself; farther, a near goal first. */
const APPROACH_FROM = 4;
/** Track RF30: a kill's food drops lying within this of where it died (blocks) are its own (picked up before any new kill). */
export const DROPS_R = 3;

export class Hunter {
  private readonly d: HunterDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  /** runtime id -> skip until (ms). */
  readonly ignore = new Map<bigint, number>();
  /** The mob being hunted right now. */
  current: FoodTarget | undefined;
  /** the pen of the last penned target. */
  private lastPen: Pen | undefined;

  constructor(deps: HunterDeps) {
    this.d = deps;
    this.log = deps.log ?? silentLogger;
    this.now = deps.now ?? (() => performance.now());
  }

  isBaby(rid: bigint): boolean {
    return this.d.isBaby(rid);
  }

  /** `cow 4+1 babies, pig 2` within `radius` of `center` (dead mobs left out); `; in pens cow 2` for penned ones. */
  herdLine(center: Vec3, radius = 48): string {
    const pens = new Map<string, Map<string, HerdCount>>();
    const penOf = this.d.penOf?.bind(this.d);
    const herd = countHerd(this.d.entities().values(), { center, radius, isBaby: (rid) => this.d.isBaby(rid), isDead: (rid) => this.d.isDead?.(rid) ?? false, ...(penOf ? { penOf } : {}) }, pens);
    const line = (m: Map<string, HerdCount>): string[] => [...m.entries()].map(([k, c]) => `${k} ${c.adults}${c.babies ? `+${c.babies} ${c.babies === 1 ? 'baby' : 'babies'}` : ''}`);
    const parts = line(herd);
    const penned = new Map<string, HerdCount>();
    for (const m of pens.values()) {
      for (const [k, c] of m) {
        const t = penned.get(k) ?? { adults: 0, babies: 0 };
        t.adults += c.adults;
        t.babies += c.babies;
        penned.set(k, t);
      }
    }
    const p = line(penned);
    if (!parts.length && !p.length) return 'no food mobs';
    return `${parts.length ? parts.join(', ') : 'no wild food mobs'}${p.length ? `; in pens ${p.join(', ')}` : ''}`;
  }

  /** The target the next pick would choose (no side effects). */
  peek(o: Pick<HuntOptions, 'center' | 'radius' | 'leave' | 'penAllowed' | 'keep'>): FoodTarget | undefined {
    const now = this.now();
    const penOf = this.d.penOf?.bind(this.d);
    return pickTarget(this.d.entities().values(), {
      center: o.center,
      radius: o.radius ?? 48,
      leave: o.leave(),
      me: this.d.position(),
      isBaby: (rid) => this.d.isBaby(rid),
      isDead: (rid) => this.d.isDead?.(rid) ?? false,
      ignored: (rid) => (this.ignore.get(rid) ?? 0) > now || (this.d.spare?.(rid) ?? false),
      ...(penOf ? { penOf } : {}),
      ...(o.penAllowed ? { penAllowed: o.penAllowed } : {}),
      ...(o.keep ? { keep: o.keep } : {}),
    });
  }

  /** walk towards a remembered herd (the normal walk; a fight or flight pre-empts the process). */
  walkTo(p: Vec3, r: number, timeoutTicks: number): Promise<SkillResult> {
    return this.huntWalk({ type: 'near', p: { x: p.x, y: Math.floor(p.y), z: p.z }, r }, { timeoutTicks });
  }

  /**
   * Track RF49: a hunt's walk with no fall that costs health (GotoOptions.hurtFalls false); only when that finds no way
   * (`unreachable`) the walk again with the fall rules as they are (a herd below a cliff stays huntable).
   */
  private async huntWalk(goal: Goal, opts: GotoOptions): Promise<SkillResult> {
    const r = await this.d.mover.goto(goal, { ...opts, hurtFalls: false });
    if (r.ok || r.reason !== 'unreachable') return r;
    this.log.info(`food: no way to ${goal.type === 'near' ? `${Math.floor(goal.p.x)} ${goal.p.y} ${Math.floor(goal.p.z)}` : 'it'} without a fall that hurts; walking with the fall rules`);
    return this.d.mover.goto(goal, opts);
  }

  async hunt(o: HuntOptions, cancelled: () => boolean): Promise<HuntResult> {
    const res: HuntResult = { ok: false, reason: 'done', gained: 0, killed: 0, kinds: {}, fights: [] };
    let penHunt = false; // a penned target was hunted: leave the pen at the end
    const inv = this.d.inventory;
    const entered = new Set<string>(); // Track RF30: the pens the hunt went into past a crowded gate (once each)
    const misses = new GateMisses();
    while (res.gained < o.want) {
      if (cancelled()) return { ...res, reason: 'interrupted' };
      // collect/sweep.ts: food lying within 8 blocks first (a drop left after a kill, the owner's)
      const had = foodItemCount(inv.slots);
      if (await sweepItems((r, t2, c) => this.d.mover.collect(r, t2, c), isFoodDrop, { entities: this.d.entities, position: this.d.position, hard: isFoodItem })) res.gained += Math.max(0, foodItemCount(inv.slots) - had);
      if (cancelled()) return { ...res, reason: 'interrupted' };
      if (res.gained >= o.want) break;
      const t = this.peek(o);
      if (!t) {
        res.reason = 'none_left';
        break;
      }
      this.current = t;
      if (t.pen) {
        penHunt = true;
        this.lastPen = t.pen;
      }
      const before = foodItemCount(inv.slots);
      const rid = t.entity.runtimeId;
      if (t.distance > APPROACH_FROM) {
        const f = entityFeet(t.entity);
        const near = (): Promise<SkillResult> => this.huntWalk({ type: 'near', p: { x: f.x, y: Math.floor(f.y), z: f.z }, r: t.pen ? 1.5 : 2.5 }, { timeoutTicks: 400, ...(t.pen ? { closeDoors: true } : {}) }); // into a pen: close the gate behind; Track RF49: no fall that hurts first
        let r = await near();
        if (cancelled()) return { ...res, reason: 'interrupted' };
        // Track RF30: a pen whose gate stays crowded: in past it (the lure, the step over the fence), once a pen a hunt
        if (t.pen && !r.ok && r.reason === GATE_CROWDED && this.d.enterPen && !entered.has(t.pen.id)) {
          entered.add(t.pen.id);
          if ((await this.d.enterPen(t.pen, r, cancelled)).ok && !cancelled()) r = await near();
          if (cancelled()) return { ...res, reason: 'interrupted' };
        }
        // walked into a pen: close the gate behind (a walk that ends just inside leaves it open)
        if (t.pen && this.d.closeGates && insidePen(t.pen, this.d.position())) await this.d.closeGates(t.pen, cancelled);
        if (cancelled()) return { ...res, reason: 'interrupted' };
        // a near goal on a wandering mob may time out or end beside it; only a failed plan skips it
        if (walkSkips(r)) {
          misses.add(r, t.kind, rid);
          this.log.info(`food: ${t.kind} #${rid} unreachable (${r.reason}), skipped for ${IGNORE_MS / 1000} s`);
          this.ignore.set(rid, this.now() + IGNORE_MS);
          continue;
        }
      }
      const fight = await this.d.combat.fight(rid);
      if (cancelled()) return { ...res, reason: 'interrupted' };
      res.fights.push({ kind: t.kind, reason: fight.reason, ticks: fight.ticks });
      if (!fight.ok) {
        if (fight.reason === 'interrupted') return { ...res, reason: 'interrupted' };
        // Track RF30: a penned animal fought from outside over the fence (its gate crowded, the walk's near goal met at
        // the fence) and out of reach: in past the gate once (the lure, the step over the fence), the same one again
        if (fight.reason === 'unreachable' && t.pen && !insidePen(t.pen, this.d.position()) && this.d.enterPen && !entered.has(t.pen.id) && !cancelled()) {
          entered.add(t.pen.id);
          if ((await this.d.enterPen(t.pen, { ok: false, reason: 'unreachable' }, cancelled)).ok) {
            penHunt = true;
            continue;
          }
          if (cancelled()) return { ...res, reason: 'interrupted' };
        }
        this.log.info(`food: fight with ${t.kind} #${rid} ended ${fight.reason}, skipped for ${IGNORE_MS / 1000} s`);
        this.ignore.set(rid, this.now() + IGNORE_MS);
        continue;
      }
      res.killed++;
      res.kinds[t.kind] = (res.kinds[t.kind] ?? 0) + 1;
      const died = entityFeet(this.d.entities().get(rid) ?? t.entity);
      await this.d.mover.collect(o.collectRadius ?? 8, 200);
      // Track RF30: the kill's own food drops are picked up before any new kill (RC30: the first drops lay behind the
      // crowded gate, and a second sheep was killed for the same food item): in past the gate once (the lure, the step
      // over the fence) and picked up again; still lying, the hunt ends with them said, no new kill
      let lying = this.dropsAt(died);
      if (lying > 0 && !cancelled() && t.pen && !insidePen(t.pen, this.d.position()) && this.d.enterPen && !entered.has(t.pen.id)) {
        entered.add(t.pen.id);
        const gate = (await this.d.mover.goto({ type: 'near', p: { x: died.x, y: Math.floor(died.y), z: died.z }, r: 1 }, { timeoutTicks: 200, closeDoors: true }));
        if (!gate.ok && gate.reason === GATE_CROWDED && (await this.d.enterPen(t.pen, gate, cancelled)).ok && !cancelled()) await this.d.mover.collect(o.collectRadius ?? 8, 200);
        else if (gate.ok && !cancelled()) await this.d.mover.collect(o.collectRadius ?? 8, 200);
        if (gate.ok || insidePen(t.pen, this.d.position())) penHunt = true;
        lying = this.dropsAt(died);
      }
      if (cancelled()) {
        res.gained += Math.max(0, foodItemCount(inv.slots) - before);
        return { ...res, reason: 'interrupted' };
      }
      res.gained += Math.max(0, foodItemCount(inv.slots) - before);
      this.log.info(`food: killed ${t.kind}, ${res.gained}/${o.want} food items`);
      o.onKill?.({ kind: t.kind, gained: res.gained, killed: res.killed });
      if (lying > 0 && res.gained < o.want) {
        res.reason = 'drops_left';
        res.left = `the drops of the ${t.kind} (${lying} food) lie at ${Math.floor(died.x)} ${Math.floor(died.y)} ${Math.floor(died.z)}${t.pen ? ', in the pen behind its crowded gate' : ''}: no other animal killed for them`;
        this.log.info(`food: ${res.left}`);
        break;
      }
    }
    this.current = undefined;
    res.ok = res.gained >= o.want;
    if (res.ok) res.reason = 'done';
    if (!res.ok && misses.size > 0 && !res.left) res.left = misses.line();
    if (penHunt) await this.leavePen(cancelled);
    return res;
  }

  /** Track RF30: food items lying within DROPS_R of `at` (a kill's own drops, not picked up). */
  dropsAt(at: Vec3): number {
    let n = 0;
    for (const e of this.d.entities().values()) {
      if (bareType(e.type) !== 'item' || !e.item || !isFoodDrop(e.item.name)) continue;
      if (Math.hypot(e.pos.x - at.x, e.pos.z - at.z) <= DROPS_R && Math.abs(e.pos.y - at.y) <= 2) n += e.item.count;
    }
    return n;
  }

  /** inside a pen (or in its gate): walk out of it and close its gate, so the animals stay in. */
  async leavePen(cancelled: () => boolean): Promise<boolean> {
    const me = this.d.position();
    const pen = this.d.penAt?.(me) ?? this.lastPen;
    this.lastPen = undefined;
    if (!pen || !inPenOrRim(pen, me) || cancelled() || !this.d.leavePen) return false;
    const r = await this.d.leavePen(pen, cancelled);
    this.log.info(`food: left the pen (${r.ok ? 'ok' : (r.reason ?? 'failed')}, ${r.closed} gate(s) closed)`);
    return r.ok;
  }
}
