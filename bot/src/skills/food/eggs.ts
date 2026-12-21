// Track FD2, docs/food.md "Eggs", docs/dev/food.md "Shearing and eggs": the eggs a chicken lays, picked up off the
// ground and kept (for cake and pumpkin pie; never thrown, never junk). Pure rules plus the EggPicker skill:
//
//   eggCounts   the eggs carried by kind (egg, brown_egg, blue_egg: the chicken's variants), stacks of EGG_STACK (16)
//   eggRoom     how many more of a kind fit (empty slots and the room on its stacks, at 16 a stack)
//   eggTargets  the egg item actors lying within the radius of the bot or within EGG_HOME_R of home (a chicken pen
//               at home), not the bot's own throws, nearest first
//   EggPicker   the eggs of each pen in turn: walk in to the nearest (the normal walk, closeDoors: the gate is closed
//               behind), the pen's gates within reach closed, the eggs picked up (collect with closeDoors, only eggs),
//               then out of the pen with its gates closed; eggs outside any pen picked up as they lie. An egg lies 5
//               minutes before it despawns.
import { silentLogger, type Logger } from '../../log.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import type { BreedMover } from './breed.ts';
import { GateMisses, GATE_CROWDED, insidePen, inPenOrRim, walkSkips, leaveLine, type Pen, type ThreatHold } from './pen.ts';
import type { GotoOptions, SkillResult } from '../types.ts';

/** The eggs a chicken lays (the temperate one, the cold and warm variants). */
export const EGG_KINDS: readonly string[] = ['egg', 'brown_egg', 'blue_egg'];
/** Eggs stack to 16. */
export const EGG_STACK = 16;
/** `!eggs` looks this far round the bot by default (blocks, horizontal), at most EGG_RADIUS_MAX. */
export const EGG_RADIUS = 16;
export const EGG_RADIUS_MAX = 48;
/** ... and this many blocks above or below it. */
export const EGG_DY = 4;
/** Eggs within this of home count too (the chicken pen at home; the chore's area). */
export const EGG_HOME_R = 24;
/** One pickup walk's ticks at most (per pen or loose egg group). */
export const EGG_PICK_TICKS = 400;

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

export function isEgg(name: string): boolean {
  return EGG_KINDS.includes(bare(name));
}

/** Eggs carried by kind and in all (slots 0..35). */
export function eggCounts(slots: readonly ({ name: string; count: number } | null | undefined)[]): { total: number; by: Record<string, number> } {
  const by: Record<string, number> = {};
  let total = 0;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    if (!s || s.count <= 0 || !isEgg(s.name)) continue;
    const n = bare(s.name);
    by[n] = (by[n] ?? 0) + s.count;
    total += s.count;
  }
  return { total, by };
}

/** How many more eggs of `kind` fit in slots 0..35: the free slots at EGG_STACK each and the room on its own stacks. */
export function eggRoom(slots: readonly ({ name: string; count: number } | null | undefined)[], kind: string): number {
  let room = 0;
  for (let i = 0; i < 36; i++) {
    const s = slots[i];
    if (!s || s.count <= 0) room += EGG_STACK;
    else if (bare(s.name) === bare(kind)) room += Math.max(0, EGG_STACK - s.count);
  }
  return room;
}

/** `5 eggs (4 egg, 1 brown egg)`; `no eggs`. */
export function eggLine(by: Readonly<Record<string, number>>): string {
  const parts = EGG_KINDS.filter((k) => (by[k] ?? 0) > 0).map((k) => `${by[k]} ${k.replace(/_/g, ' ')}`);
  const total = Object.values(by).reduce((a, b) => a + b, 0);
  if (total === 0) return 'no eggs';
  const head = `${total} egg${total === 1 ? '' : 's'}`;
  return parts.length > 1 || (parts.length === 1 && !by.egg) ? `${head} (${parts.join(', ')})` : head;
}

export interface EggArea {
  center: Vec3;
  radius: number;
  dy: number;
}

export interface EggQuery {
  areas: readonly EggArea[];
  me: Vec3;
  /** The bot's own throws (skills/inventory/thrown.ts) and eggs given up on. */
  ignore?(rid: bigint): boolean;
}

/** The egg item actors of the areas, nearest first. */
export function eggTargets(entities: Iterable<EntityInfo>, q: EggQuery): EntityInfo[] {
  const out: { e: EntityInfo; d: number }[] = [];
  for (const e of entities) {
    if (bare(e.type) !== 'item' || !e.item || !isEgg(e.item.name)) continue;
    if (q.ignore?.(e.runtimeId)) continue;
    const p = e.pos;
    if (!q.areas.some((a) => Math.hypot(p.x - a.center.x, p.z - a.center.z) <= a.radius && Math.abs(p.y - a.center.y) <= a.dy)) continue;
    out.push({ e, d: Math.hypot(p.x - q.me.x, p.y - q.me.y, p.z - q.me.z) });
  }
  return out.sort((a, b) => a.d - b.d).map((x) => x.e);
}

/** The eggs lying, by kind. */
export function lyingByKind(eggs: readonly EntityInfo[]): Record<string, number> {
  const by: Record<string, number> = {};
  for (const e of eggs) {
    const k = bare(e.item?.name ?? 'egg');
    by[k] = (by[k] ?? 0) + (e.item?.count ?? 1);
  }
  return by;
}

export interface EggPickerDeps {
  entities: () => ReadonlyMap<bigint, EntityInfo>;
  mover: BreedMover;
  position(): Vec3;
  inventory: { readonly slots: readonly (ItemStack | null)[] };
  /** The eggs round `origin` within `r` picked up (collect: only eggs, closeDoors); what came in by name. */
  collect(origin: Vec3, r: number, cancelled: () => boolean, o?: { gateWait?: number }): Promise<{ gained: Record<string, number>; reason?: string | undefined }>;
  /** The pen an egg lies in (food/pen.ts at its cell), and the one round the bot. */
  penAt?(p: Vec3): Pen | undefined;
  leavePen?(pen: Pen, cancelled: () => boolean): Promise<{ ok: boolean; closed: number; reason?: string | undefined; open?: Vec3[] | undefined }>;
  closeGates?(pen: Pen, cancelled: () => boolean): Promise<number>;
  /** Track RF30: into a pen whose gate a walk found crowded (cross.ts enterPen: the lure, the step over the fence). */
  enterPen?(pen: Pen, r: SkillResult, cancelled: () => boolean): Promise<{ ok: boolean }>;
  /** Track RF32: a block to step over a fence on is carried: no wait at a crowded gate on the way in (Track RF41: or a food all of `pen`'s animals follow). */
  canStep?(pen?: Pen): boolean;
  /** The bot's own throws (never walked to). */
  ignore?(rid: bigint): boolean;
  /** A hostile near that can reach the bot or shoot it ends the pass (Track RF64: with a hold, after a stand for it). */
  threat?(): string | undefined;
  /** Track RF64: the stand for a hostile (none: a hostile ends the pass at once). */
  waitTicks?(n: number): Promise<void>;
  log?: Logger;
  now?: () => number;
}

/** Track RF64: what one `!eggs` keeps over its passes (EggsProcess). */
export interface EggPickOptions {
  /** The stands for a hostile (pen.ts ThreatHold). */
  hold?: ThreatHold | undefined;
  /** Every egg actor seen while the job looked (runtime id -> its count): `seen` counts them all, once. */
  seen?: Map<bigint, number> | undefined;
}

export type EggReason = 'done' | 'no_eggs' | 'full' | 'hostile' | 'interrupted';

export interface EggResult {
  ok: boolean;
  reason: EggReason;
  /** Eggs that came into the inventory by kind. */
  picked: Record<string, number>;
  /** Eggs seen lying while the job looked (Track RF64: at its start and at each round, over every pass of the job). */
  seen: number;
  /** Eggs left lying (no room, not reached). */
  left: number;
  /** Track RF64: of those left, the eggs not seen before the end (laid or come into view since the job's last look). */
  fresh?: number;
  /** Pens walked into. */
  pens: number;
  threat?: string;
  ms: number;
  /** Track RF30: the eggs behind a crowded pen gate (`2 eggs behind the crowded gate at x y z`): out of reach over the fence. */
  behind?: string;
}

/** The pen's centre at its floor (the collect's origin for every egg in it). */
function penCentre(pen: Pen): Vec3 {
  return { x: (pen.min.x + pen.max.x + 1) / 2, y: pen.y, z: (pen.min.z + pen.max.z + 1) / 2 };
}

const secs = (ms: number): string => `${Math.round(ms / 100) / 10} s`;

export class EggPicker {
  private readonly d: EggPickerDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  readonly totals = { picked: 0, runs: 0 };
  /** eggs given up on this pass (not reached, no room). */
  private readonly skip = new Set<bigint>();

  constructor(d: EggPickerDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.now = d.now ?? (() => performance.now());
  }

  /**
   * The eggs of the areas now, nearest first (not the bot's own throws); without `all`, not the ones this pass gave up
   * on (Track RF30: `!eggs status` counts every one: it said `none lying near` right after a pass left 2).
   */
  targets(areas: readonly EggArea[], all = false): EntityInfo[] {
    return eggTargets(this.d.entities().values(), { areas, me: this.d.position(), ignore: (r) => (!all && this.skip.has(r)) || (this.d.ignore?.(r) ?? false) });
  }

  async pick(areas: readonly EggArea[], cancelled: () => boolean, o: EggPickOptions = {}): Promise<EggResult> {
    const t0 = this.now();
    this.totals.runs++;
    this.skip.clear();
    const before = eggCounts(this.d.inventory.slots).by;
    // Track RF64: every egg seen while the job looks, once (the first `!eggs` of Realm check 60 said `none picked up of 1
    // seen` for its second pass after its first took 2)
    const seenIds = o.seen ?? new Map<bigint, number>();
    const look = (eggs: readonly EntityInfo[]): void => {
      for (const e of eggs) if (!seenIds.has(e.runtimeId)) seenIds.set(e.runtimeId, e.item?.count ?? 1);
    };
    look(this.targets(areas));
    const seenN = (): number => [...seenIds.values()].reduce((a, b) => a + b, 0);
    const res: EggResult = { ok: false, reason: 'done', picked: {}, seen: seenN(), left: 0, pens: 0, ms: 0 };
    const pens = new Map<string, Pen>();
    const misses = new GateMisses();
    const entered = new Set<string>();
    const finish = async (reason: EggReason): Promise<EggResult> => {
      if (misses.size > 0) res.behind = misses.line();
      if (reason !== 'interrupted' && !cancelled()) await this.leave(pens, cancelled);
      const now = eggCounts(this.d.inventory.slots).by;
      for (const k of EGG_KINDS) if ((now[k] ?? 0) > (before[k] ?? 0)) res.picked[k] = (now[k] ?? 0) - (before[k] ?? 0);
      const got = Object.values(res.picked).reduce((a, b) => a + b, 0);
      this.totals.picked += got;
      const lying = eggTargets(this.d.entities().values(), { areas, me: this.d.position(), ignore: (r) => this.d.ignore?.(r) ?? false });
      res.left = lying.reduce((a, e) => a + (e.item?.count ?? 1), 0);
      const fresh = lying.filter((e) => !seenIds.has(e.runtimeId)).reduce((a, e) => a + (e.item?.count ?? 1), 0);
      if (fresh > 0) res.fresh = fresh;
      const seen = Math.max(seenN(), got); // (an egg picked up on the way was seen by the world)
      res.seen = seen;
      res.reason = reason === 'done' && got === 0 && seen === 0 ? 'no_eggs' : reason;
      res.ok = got > 0;
      res.ms = this.now() - t0;
      this.log.info(`eggs: ${eggLine(res.picked)} picked up of ${seen} seen, ${res.left} left${fresh ? ` (${fresh} new since I looked)` : ''} (${res.reason}${res.threat ? `: ${res.threat}` : ''}) in ${secs(res.ms)}`);
      return res;
    };
    for (let round = 0; round < 64; round++) {
      if (cancelled()) return finish('interrupted');
      const t = this.d.threat?.();
      if (t) {
        // Track RF64: stand for it (the guard fights it meanwhile) and go on, or end when it stays
        const d = this.d;
        const h = o.hold && d.waitTicks ? await o.hold.hold({ job: 'eggs', why: t, threat: () => d.threat?.(), cancelled, waitTicks: (n) => d.waitTicks!(n), log: (l) => this.log.info(l) }) : 'stays';
        if (h === 'cancelled') return finish('interrupted');
        if (h === 'stays') {
          res.threat = this.d.threat?.() ?? t;
          return finish('hostile');
        }
        continue;
      }
      look(this.targets(areas));
      const egg = this.targets(areas).find((e) => eggRoom(this.d.inventory.slots, e.item?.name ?? 'egg') > 0);
      if (!egg) return finish(this.targets(areas).length > 0 ? 'full' : 'done');
      const pen = this.d.penAt?.({ x: egg.pos.x, y: egg.pos.y, z: egg.pos.z });
      const r0 = eggCounts(this.d.inventory.slots).total;
      if (pen) {
        if (!pens.has(pen.id)) res.pens++;
        pens.set(pen.id, pen);
        // in through the gate (closed behind by the walk), every gate in reach checked, the pen's eggs picked up
        if (!insidePen(pen, this.d.position())) {
          // (Track RF32: with a step possible the crowded gate is not waited at: the step comes at once)
          const fast = this.d.enterPen && !entered.has(pen.id) && this.d.canStep?.(pen) === true;
          const walkIn = (g?: GotoOptions): Promise<SkillResult> => this.d.mover.goto({ type: 'near', p: { x: egg.pos.x, y: Math.floor(egg.pos.y), z: egg.pos.z }, r: 1 }, { timeoutTicks: EGG_PICK_TICKS, closeDoors: true, ...g });
          let w = await walkIn(fast ? { gateWait: 0 } : undefined);
          if (cancelled()) return finish('interrupted');
          // Track RF30: the pen's gate stayed crowded: in past it once a pass (the lure, the step over the fence)
          if (!w.ok && w.reason === GATE_CROWDED && this.d.enterPen && !entered.has(pen.id)) {
            entered.add(pen.id);
            if ((await this.d.enterPen(pen, w, cancelled)).ok && !cancelled()) w = await walkIn();
            if (cancelled()) return finish('interrupted');
          }
          if (walkSkips(w)) {
            // the eggs of a pen behind its crowded gate: out of reach over the fence, said in the end line
            if (w.reason === GATE_CROWDED) for (const e of this.targets(areas).filter((x) => this.d.penAt?.(x.pos)?.id === pen.id)) misses.add(w, 'egg', e.runtimeId, e.item?.count ?? 1);
            for (const e of this.targets(areas).filter((x) => this.d.penAt?.(x.pos)?.id === pen.id)) this.skip.add(e.runtimeId);
            this.skip.add(egg.runtimeId);
            continue;
          }
          if (this.d.closeGates && insidePen(pen, this.d.position())) await this.d.closeGates(pen, cancelled);
        }
        const c = penCentre(pen);
        const r = Math.hypot((pen.max.x - pen.min.x + 1) / 2, (pen.max.z - pen.min.z + 1) / 2) + 1; // the corners too
        await this.d.collect(c, r, cancelled);
        if (cancelled()) return finish('interrupted');
        if (this.d.closeGates && insidePen(pen, this.d.position())) await this.d.closeGates(pen, cancelled);
      } else {
        // Track RF32: an egg on a pen's fence (in no pen, a pen's cell beside it) is picked up from either side: never
        // waited for at a crowded gate (RC32: a 5 s wait at the gate for an egg lying on the fence's top)
        const rim = this.rimPen(egg.pos);
        await this.d.collect({ ...egg.pos }, 3, cancelled, rim ? { gateWait: 0 } : undefined);
        if (cancelled()) return finish('interrupted');
      }
      // an egg still lying where it was after its walk is not walked to again this pass
      if (eggCounts(this.d.inventory.slots).total <= r0 && this.d.entities().has(egg.runtimeId)) this.skip.add(egg.runtimeId);
    }
    return finish('done');
  }

  /**
   * Track RF32: the pen whose fence `p` lies on or in (no pen at it, one in a cell beside it at its height or, for an
   * egg on the fence's top, one lower), or undefined.
   */
  private rimPen(p: Vec3): Pen | undefined {
    if (!this.d.penAt || this.d.penAt(p)) return undefined;
    for (const dy of [0, -1])
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const pen = this.d.penAt({ x: p.x + dx, y: Math.floor(p.y) + dy, z: p.z + dz });
        if (pen) return pen;
      }
    return undefined;
  }

  /** Out of the pen the bot stands in, its gates closed; the gates of the other pens walked through closed when in reach. */
  private async leave(pens: ReadonlyMap<string, Pen>, cancelled: () => boolean): Promise<void> {
    const me = this.d.position();
    const pen = [this.d.penAt?.(me), ...pens.values()].filter((p): p is Pen => !!p).find((p) => inPenOrRim(p, me));
    if (pen && this.d.leavePen) {
      const r = await this.d.leavePen(pen, cancelled);
      this.log.info(leaveLine('eggs', r));
      return;
    }
    for (const p of pens.values()) {
      if (cancelled() || !this.d.closeGates) break;
      const n = await this.d.closeGates(p, cancelled);
      if (n > 0) this.log.info(`eggs: closed ${n} gate(s) of the pen`);
    }
  }
}
