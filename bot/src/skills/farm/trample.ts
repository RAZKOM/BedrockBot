// Track RF38 (Realm check 37), docs/dev/farming.md "Trampling": farmland the bot's own walk tramples is tilled and
// planted again at once. A walk prices a landing on farmland (nav/navigator.ts FARMLAND_DROP_COST) and takes one only
// with no other way within that much more; on BDS 1.26 one terrace down tramples about 1 landing in 4 at any pace (80
// tries: walking off 8 of 32, sprinting 9 of 32, the navigator's own drop 3 of 16). On the Realm a `!home go` from the
// top of the owner's terraced carrot field trampled a cell that way and walked on.
//
// The watch reads the block updates: farmland under the body that turns to dirt or grass (TRAMPLED_SOILS) during a walk
// or within TRAMPLE_GAP_TICKS after one is the walk's. With a hoe carried and the seed of the crop that stood there (or
// none stood there), the follower is held (BotSkills.holdWalk), the cell is tilled from where the body stands (the hoe on
// the cell under the feet works: 4 of 4 on BDS) and the seed planted into the cell the body stands in (a crop has no
// collision box: 4 of 4 on BDS), then the walk goes on. Without them the cell is said once in the log. The farm's own
// landing down a terrace (farmer.ts `dropDown`) names its seed first (`expect`: the cell was harvested before the drop)
// and waits for the watch (`settle`).
//
// Track RF40 (Realm check 38): the watch also keeps where the body last touched down (`landedSince`: the soil cell
// under the feet on the first tick on the ground after one in the air, else a cell trampled under it), so the farm's
// step down judges the step by the body: a landing that trampled its cell (a full dirt block then, the walk's goal one
// block lower than the feet: the goto ended `unreachable`) is a step made, and the line names the cell landed on.
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, Vec3 } from '../../world/types.ts';
import { cropOf, posKey } from './crops.ts';
import { HOES, TRAMPLED_SOILS } from './farmer.ts';

/** A walk that ended this many ticks ago still owns a trample (the server's update comes a tick or two after the landing). */
export const TRAMPLE_GAP_TICKS = 20;
/** A crop broken (to air) this many ticks before its farmland turned to dirt stood there (the two updates come apart). */
const CROP_MEMORY_TICKS = 40;
/** Ticks the watch waits for the body to stand before it clicks, and for a trampled crop's drop to be picked up. */
const STAND_WAIT = 10;
const PICKUP_WAIT = 10;
/** Most ticks `settle` waits for a repair under way (two clicks of up to 20 ticks each, and the waits before). */
const SETTLE_MAX = 100;

export type TrampleOutcome = 'kept' | 'planted' | 'tilled' | 'left' | 'failed';

export interface TrampleDeps {
  world: {
    blockAt(p: Vec3): BlockInfo | undefined;
    onBlockUpdate(fn: (p: Vec3, before: BlockInfo | undefined, after: BlockInfo) => void): () => void;
    readonly inventory: { count(name: string): number };
  };
  /** feet, and whether the body stands (undefined: not ready). */
  body(): { pos: Vec3; onGround: boolean } | undefined;
  /** a walk (the navigator's goto) under way now. */
  walking(): boolean;
  /** the loop's tick count. */
  tick(): number;
  waitTicks(n: number): Promise<void>;
  /** the hoe used on the cell (ItemClicker.useOn, no turn: the follower is held). */
  till(soil: Vec3, hoe: string): Promise<{ ok: boolean; reason?: string }>;
  /** the seed planted in the cell over the soil (PlaceSkill with no collision box: the body may stand in it). */
  plant(crop: Vec3, seed: string): Promise<{ ok: boolean; reason?: string }>;
  /** the watch may act now (not in a fight, health enough). Default always. */
  allowed?(): boolean;
  /**
   * Track RF43: the other bodies in view (mobs, players, not the bot's own nor items): who stood over a cell that turned
   * to dirt away from the bot's body. Undefined: such a cell is said with no one seen.
   */
  others?(): Iterable<{ type: string; pos: Vec3 }>;
  logger?: Logger;
}

/**
 * Track RF43 (Realm check 40): farmland that turned to dirt or grass away from the bot's body: who or what made it.
 * `self`: the bot's body over it with no walk under way; `mob`: a body other than the bot's over the cell (`by` its kind,
 * `drowned`); `dried`: no crop on it and no water reaching it (moisture 0), the random tick turns such farmland to dirt;
 * `unseen`: none of these.
 */
export interface OtherTrample {
  soil: Vec3;
  tick: number;
  crop: string | undefined;
  cause: 'self' | 'mob' | 'dried' | 'unseen';
  by?: string;
}

/** A body over the cell this far off its centre (a mob's box is up to 0.7 wide, and moves by a tick before the update). */
const OTHER_REACH = 1.2;

/** Track RF43: who stood over cell `p` (the nearest other body, its feet 0.5 to 2.5 over the soil), and how far off. */
export function bodyOver(others: Iterable<{ type: string; pos: Vec3 }>, p: Vec3): { by: string; off: number } | undefined {
  let best: { by: string; off: number } | undefined;
  for (const e of others) {
    const off = Math.hypot(e.pos.x - (p.x + 0.5), e.pos.z - (p.z + 0.5));
    if (off > OTHER_REACH || e.pos.y < p.y + 0.5 || e.pos.y > p.y + 2.5) continue;
    if (!best || off < best.off) best = { by: e.type.replace(/^minecraft:/, ''), off };
  }
  return best;
}

export interface TrampleStats {
  /** farmland trampled under the body by a walk. */
  trampled: number;
  /** of those, tilled and planted again / tilled with nothing to plant / left (no hoe or seed) / a click refused. */
  planted: number;
  tilled: number;
  left: number;
  failed: number;
}

/** Track RF40: where the body touched down: the soil cell under the feet, the feet's y, the tick. */
export interface Touchdown {
  soil: Vec3;
  feet: number;
  tick: number;
}

/** Track RF40: touchdowns kept (the farm asks for the one of its step, a few ticks old). */
const TOUCHDOWNS_KEPT = 16;

/** Track RF41: the body's position at a tick (the walk's recent ones: a trample's update comes a round trip late). */
interface Seen {
  pos: Vec3;
  tick: number;
}

/**
 * The body's box (0.3 each side of the feet) stands over cell `p`'s top, the feet on it or just above it (a landing's
 * last ticks in the air included).
 */
export function overCell(pos: Vec3, p: Vec3): boolean {
  return Math.abs(pos.x - (p.x + 0.5)) < 0.8 && Math.abs(pos.z - (p.z + 0.5)) < 0.8 && pos.y >= p.y + 0.5 && pos.y <= p.y + 2.5;
}

interface Pending {
  soil: Vec3;
  /** the tick the trample was seen. */
  tick: number;
  /** the crop that stood there (block name), if any. */
  crop: string | undefined;
}

/** Track RF38: tills and plants again the farmland a walk of the bot tramples (see the file's head). */
export class TrampleWatch {
  readonly stats: TrampleStats = { trampled: 0, planted: 0, tilled: 0, left: 0, failed: 0 };
  private readonly log: Logger;
  private readonly off: () => void;
  private readonly cropsGone = new Map<string, { crop: string; tick: number }>();
  private readonly expected = new Map<string, { seed: string; tick: number }>();
  private readonly queue: Pending[] = [];
  private readonly outcomes = new Map<string, { outcome: TrampleOutcome; since: number }>();
  private current: string | undefined;
  /** cells said once in the log (no hoe, no seed). */
  private readonly noted = new Set<string>();
  private lastWalk = -Infinity;
  private running = false;
  /** Track RF40: the body was in the air on the last step; the touchdowns since (newest last). */
  private airborne = false;
  private readonly touchdowns: Touchdown[] = [];
  /** Track RF41: the body's positions of the last TRAMPLE_GAP_TICKS ticks (oldest first). */
  private readonly recent: Seen[] = [];

  private readonly d: TrampleDeps;

  constructor(d: TrampleDeps) {
    this.d = d;
    this.log = d.logger ?? silentLogger;
    this.off = d.world.onBlockUpdate((p, before, after) => this.update(p, before, after));
  }

  /** The watch is tilling or planting: the walk's follower holds still (BotSkills.holdWalk). */
  get busy(): boolean {
    return this.running;
  }

  /** Called every tick: a walk under way now; a touchdown after a tick in the air (Track RF40). */
  step(): void {
    if (this.d.walking()) this.lastWalk = this.d.tick();
    const b = this.d.body();
    if (!b) return;
    const now = this.d.tick();
    this.recent.push({ pos: { x: b.pos.x, y: b.pos.y, z: b.pos.z }, tick: now });
    while (this.recent.length && now - this.recent[0]!.tick > TRAMPLE_GAP_TICKS) this.recent.shift();
    if (!b.onGround) this.airborne = true;
    else if (this.airborne) {
      this.airborne = false;
      this.touchdown({ x: Math.floor(b.pos.x), y: Math.floor(b.pos.y - 0.01), z: Math.floor(b.pos.z) }, b.pos.y);
    }
  }

  private touchdown(soil: Vec3, feet: number): void {
    this.touchdowns.push({ soil, feet, tick: this.d.tick() });
    if (this.touchdowns.length > TOUCHDOWNS_KEPT) this.touchdowns.shift();
  }

  /**
   * Track RF40: the first touchdown at or after tick `since` with the feet lower than `below` (the take-off's feet less
   * half a block: a step down, not a hop on the take-off's own level); a trample seen under the body counts as one.
   */
  landedSince(since: number, below = Infinity): Touchdown | undefined {
    return this.touchdowns.find((t) => t.tick >= since && t.feet < below);
  }

  stop(): void {
    this.off();
  }

  /** The farm's landing on `soil`: plant `seed` there if the landing tramples it (the crop was harvested before). */
  expect(soil: Vec3, seed: string): void {
    this.expected.set(posKey(soil), { seed, tick: this.d.tick() });
  }

  /**
   * What became of `soil` after a landing that began at tick `since`: waits up to `ticks` for a trample there, then for
   * its repair (up to SETTLE_MAX). 'kept': no trample came.
   */
  async settle(soil: Vec3, since: number, ticks = 6): Promise<TrampleOutcome> {
    const k = posKey(soil);
    const done = () => {
      const o = this.outcomes.get(k);
      return o && o.since >= since ? o.outcome : undefined;
    };
    for (let i = 0; i < ticks && !this.pending(k) && !done(); i++) await this.d.waitTicks(1);
    for (let i = 0; i < SETTLE_MAX && this.pending(k); i++) await this.d.waitTicks(1);
    return done() ?? 'kept';
  }

  /** a trample of cell `k` waits or is being repaired. */
  private pending(k: string): boolean {
    return this.current === k || this.queue.some((q) => posKey(q.soil) === k);
  }

  /** Track RF43: listeners for farmland turned to dirt away from the body (the farm counts and mends its own field's). */
  private readonly otherFns = new Set<(e: OtherTrample) => void>();

  /** Track RF43: called for each farmland block that turns to dirt or grass away from the bot's body (see OtherTrample). */
  onOther(fn: (e: OtherTrample) => void): () => void {
    this.otherFns.add(fn);
    return () => this.otherFns.delete(fn);
  }

  /** Track RF45: listeners for each trample of a walk the watch dealt with (the farm counts its own field's). */
  private readonly mendFns = new Set<(e: { soil: Vec3; outcome: TrampleOutcome; tick: number }) => void>();

  /**
   * Track RF45 (Realm check 42): called for each trample under the bot's walk once the watch dealt with it (`planted`,
   * `tilled`, `left`, `failed`); the farm counts those on its field during a run, the walk off to a trip home included.
   */
  onMended(fn: (e: { soil: Vec3; outcome: TrampleOutcome; tick: number }) => void): () => void {
    this.mendFns.add(fn);
    return () => this.mendFns.delete(fn);
  }

  private update(p: Vec3, before: BlockInfo | undefined, after: BlockInfo): void {
    const now = this.d.tick();
    if (before && cropOf(before.name) && !cropOf(after.name)) {
      this.cropsGone.set(posKey(p), { crop: before.name, tick: now });
      if (this.cropsGone.size > 64) for (const [k, v] of this.cropsGone) if (now - v.tick > CROP_MEMORY_TICKS) this.cropsGone.delete(k);
      return;
    }
    if (before?.name !== 'farmland' || !TRAMPLED_SOILS.has(after.name)) return;
    const above = { x: p.x, y: p.y + 1, z: p.z };
    const gone = this.cropsGone.get(posKey(above));
    const crop = gone && now - gone.tick <= CROP_MEMORY_TICKS ? gone.crop : cropOf(this.d.world.blockAt(above)?.name)?.block;
    const b = this.d.body();
    // under the body: the cell its box stands over (0.3 each side of the feet), the feet on its top or just above; now,
    // or at a tick of the last TRAMPLE_GAP_TICKS (Track RF41: the update comes a round trip after the landing)
    const walked = this.d.walking() || now - this.lastWalk <= TRAMPLE_GAP_TICKS;
    if (!walked || !b || !(overCell(b.pos, p) || this.recent.some((r) => now - r.tick <= TRAMPLE_GAP_TICKS && overCell(r.pos, p)))) {
      this.other(p, before, crop, now);
      return;
    }
    this.stats.trampled++;
    // (a trample is a touchdown on that cell: the sims and a body whose air tick the step missed)
    if (!this.touchdowns.some((t) => now - t.tick <= TRAMPLE_GAP_TICKS && posKey(t.soil) === posKey(p))) this.touchdown({ ...p }, p.y + 0.9375);
    this.queue.push({ soil: { ...p }, tick: now, crop });
    if (!this.running) void this.work();
  }

  /**
   * Track RF43 (Realm check 40): farmland turned to dirt away from the bot's body (no walk, or not under it). On the
   * Realm 11 of 17 cells a `!farm` run tilled again had no `walk: trampled` line: each was dirt when its stand came,
   * with drowned on the field and no jump or drop of the bot over it. Who stood over it is said (a mob drops onto
   * farmland as a body does: one terrace down tramples about 1 in 3); with no one, empty farmland with no water near
   * (moisture 0) dried out (the random tick turns it to dirt). The farm counts its own field's and tills them again.
   */
  private other(p: Vec3, before: BlockInfo, crop: string | undefined, tick: number): void {
    const b = this.d.body();
    const self = !!b && overCell(b.pos, p);
    const who = !self && this.d.others ? bodyOver(this.d.others(), p) : undefined;
    const dry = Number(before.states?.moisturized_amount ?? -1) === 0;
    const e: OtherTrample = { soil: { ...p }, tick, crop, cause: self ? 'self' : who ? 'mob' : !crop && dry ? 'dried' : 'unseen', ...(who ? { by: who.by } : {}) };
    for (const fn of this.otherFns) fn(e);
  }

  private async work(): Promise<void> {
    this.running = true;
    try {
      while (this.queue.length) {
        const job = this.queue.shift()!;
        this.current = posKey(job.soil);
        const outcome = await this.repair(job).catch((e: unknown) => {
          this.log.warn(`walk: the trampled farmland at ${fmt(job.soil)}: ${e instanceof Error ? e.message : String(e)}`);
          return 'failed' as const;
        });
        if (outcome !== 'kept') {
          this.stats[outcome]++;
          for (const fn of this.mendFns) fn({ soil: { ...job.soil }, outcome, tick: job.tick });
        }
        this.outcomes.set(posKey(job.soil), { outcome, since: job.tick });
        if (this.outcomes.size > 64) for (const [k, v] of this.outcomes) if (this.d.tick() - v.since > 1200) this.outcomes.delete(k);
        this.current = undefined;
      }
    } finally {
      this.current = undefined;
      this.running = false;
    }
  }

  private async repair(job: Pending): Promise<TrampleOutcome> {
    const k = posKey(job.soil);
    const exp = this.expected.get(k);
    this.expected.delete(k);
    const seed = job.crop ? cropOf(job.crop)!.seed : exp && this.d.tick() - exp.tick <= 600 ? exp.seed : undefined;
    const what = job.crop ? ` (${job.crop} stood there)` : '';
    const inv = this.d.world.inventory;
    const hoe = HOES.find((h) => inv.count(h) > 0);
    if (!hoe || (this.d.allowed && !this.d.allowed())) return this.note(k, job.soil, `trampled the farmland at ${fmt(job.soil)}${what}; ${hoe ? 'not the moment to till it' : 'no hoe carried to till it again'}`);
    // the body stands before it clicks (the trample comes with the landing)
    for (let i = 0; i < STAND_WAIT && !this.d.body()?.onGround; i++) await this.d.waitTicks(1);
    // the trampled crop's drop lands at the feet: its pickup may be the seed
    for (let i = 0; i < PICKUP_WAIT && seed && inv.count(seed) === 0; i++) await this.d.waitTicks(1);
    if (seed && inv.count(seed) === 0) return this.note(k, job.soil, `trampled the farmland at ${fmt(job.soil)}${what}; no ${seed} carried to plant it again`);
    if (!TRAMPLED_SOILS.has(this.d.world.blockAt(job.soil)?.name ?? '')) return 'kept';
    const t = await this.d.till(job.soil, hoe);
    if (!t.ok || this.d.world.blockAt(job.soil)?.name !== 'farmland') {
      this.log.info(`walk: trampled the farmland at ${fmt(job.soil)}${what}; the hoe did not till it (${t.reason ?? 'no update'})`);
      return 'failed';
    }
    if (!seed) {
      this.log.info(`walk: trampled the farmland at ${fmt(job.soil)}; tilled again`);
      return 'tilled';
    }
    const above = { x: job.soil.x, y: job.soil.y + 1, z: job.soil.z };
    const r = await this.d.plant(above, seed);
    if (!r.ok) {
      this.log.info(`walk: trampled the farmland at ${fmt(job.soil)}${what}; tilled again, the ${seed} not planted (${r.reason ?? 'no update'})`);
      return 'tilled';
    }
    this.log.info(`walk: trampled the farmland at ${fmt(job.soil)}${what}; tilled and planted ${seed} again`);
    return 'planted';
  }

  private note(k: string, _soil: Vec3, line: string): TrampleOutcome {
    if (!this.noted.has(k)) {
      this.noted.add(k);
      this.log.info(`walk: ${line}`);
    }
    return 'left';
  }
}

function fmt(p: Vec3): string {
  return `${p.x} ${p.y} ${p.z}`;
}
