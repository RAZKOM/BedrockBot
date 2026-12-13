// Track NQ1 (decision 0041 addendum "The quartz trip", docs/dev/nether.md "The quartz trip"): a trip to the Nether for
// quartz as one job (a user process): from where the bot stands in the overworld through the `portal` waypoint, a stay
// that mines quartz round the portal with the Mending piece held at each break, back through the portal, and home. The
// rules are tasks/nether-trip.ts; the wiring chat/commands-nether-trip.ts (`!mend nether`, the mend job's `nether` step).
//
//   start    refused before anything moves: not in the overworld, no portal waypoint, nothing to mend, health or food under
//            14, no pickaxe, no golden piece (point 4)
//   stow     an elytra carried that is not the piece being mended goes into the chests at home (point 7)
//   gold     the golden piece on (pinned: the armour pass leaves it) (point 4)
//   there    the portal trip (PortalProcess, run as this job's own step): the walk to the portal is on foot (point 7)
//   arrive   back at once when the bot arrives burning, among fires or where it could not step into the portal again (point 3)
//   stay     the quartz within NETHER_RADIUS of the portal, nearest first, dug with the piece in the hand; ended by a ghast's
//            aim or its fireball (point 1) or the bounds (point 6); fire resistance is drunk at the first burn (point 1)
//   back     the portal trip back; when its walk finds no way, back along the trail of where the bot stood (point 5)
//   gear     the piece the gold replaced goes back on; home on foot; the elytra left at home taken again
// Survival pre-empts the job as it pre-empts a walk (the fire escape, a flight, a fight) and the job goes on where it was;
// a death or `!stop` ends it. The trip is one process from the first step to the last, so the dimension change does not
// stop it (chat/commands-portal.ts) and no chore takes the body between its steps.
import type { Vec3 } from '../../connection/types.ts';
import { plural } from '../../chat/style.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { FIRE_BLOCKS } from '../../skills/survival/fire.ts';
import type { ArmourSlot } from '../../skills/survival/armour.ts';
import { mendQueue, pointsToMend, type MendPiece } from '../../skills/survival/mend.ts';
import { isExposed } from '../../skills/mine/seen.ts';
import type { SkillResult } from '../../skills/types.ts';
import { dimensionName, dimWaypointName, NETHER, OVERWORLD } from '../../world/dimension.ts';
import type { ItemStack } from '../../world/types.ts';
import { arrivalCheck, ARRIVAL_FIRE_R, entryCells, ghastCheck, goldPlan, NETHER_BELOW, NETHER_RADIUS, stayCheck, strayElytra, Trail, type GoldPlan, type TripEntity } from '../nether-trip.ts';
import type { ProcessMover } from './goto.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { feetIn, PortalProcess, type PortalDeps, type PortalOutcome } from './portal.ts';

/** The process's name (chat/commands-portal.ts keeps it through a dimension change). */
export const NETHER_TRIP = 'nethertrip';
/** A walk to the next ore: this many ticks at most. */
const ORE_WALK_TICKS = 400;
/**
 * ... and at most this many blocks of flat walking (decision 0127 `maxWay`): an ore whose way is longer (down a cliff
 * the walk takes no drop of, in a pocket) ends `unreachable` in a few ticks instead of searches of the loaded world
 * (the first stays: 12 to 26 s an ore, 9 of 16 ores near one site).
 */
const ORE_WAY = 2 * NETHER_RADIUS;
/** An ore no walk reached: the ores within this many blocks of it (its vein, the same cliff) are left with it. */
const VEIN_R = 2;
/** The piece the gold replaced: tries to put it back on (20 ticks apart). */
const GEAR_TRIES = 3;
/** A hop of the trail back: this many ticks at most. */
const HOP_TICKS = 300;
/** A walk home after the trip: at most this many ticks; started only within this many blocks of home. */
const HOME_TICKS = 6000;
const HOME_NEAR = 160;

export type TripPhase = 'start' | 'stow' | 'gold' | 'there' | 'arrive' | 'stay' | 'back' | 'trail' | 'gear' | 'home' | 'fetch' | 'done';

export interface NetherTripDeps {
  /** The portal trip's deps (world, loop, mover, grid, waypoints, position, radius). */
  portal: PortalDeps;
  world: PortalDeps['world'] & { readonly entities: ReadonlyMap<bigint, TripEntity> };
  mover: ProcessMover;
  /** Every tick (the input loop's onBeforeStep); returns the removal. */
  onTick(fn: () => void): () => void;
  health(): number;
  food(): number;
  /** The bot burns (BurnWatch.burning) / fire resistance is on. */
  burning(): boolean;
  fireResistant(): boolean;
  /** Flights on foot and fire escapes so far (counts). */
  flees(): number;
  fireEscapes(): number;
  /** The mob tracker's `target_eid` rule. */
  targetsUs(rid: bigint): boolean;
  pieces(): MendPiece[];
  /** The Mending hand (tasks/mend-hand.ts): the piece staged for the stay, held at each ore. */
  hand: { want: string | undefined; job: boolean; stage?(): Promise<void>; unstage?(): Promise<void>; afterOre?(): Promise<void> };
  slots(): readonly (ItemStack | null)[];
  /** Armour worn (head, chest, legs, feet). */
  worn(): readonly (ItemStack | null)[];
  /** Put the piece in inventory slot `from` on; `pin`: the armour pass leaves it on. */
  wear(from: number, pin: boolean): Promise<boolean>;
  /** Forget the pin of armour slot `slot` (the armour pass puts the best piece there on again). */
  unpin?(slot: ArmourSlot): void;
  dig(p: Vec3): Promise<SkillResult>;
  /** Pick up the drops round the body. */
  collect(): Promise<unknown>;
  /** Stop the running walk and dig. */
  cancel(): void;
  /** A fire resistance potion is carried / drink one (true: drunk). */
  carriesFireResistance?(): boolean;
  drinkFireResistance?(): Promise<boolean>;
  /** Put these inventory slots into the chests at home (the elytra not mended); slots moved. Undefined: no home to leave them in. */
  park?: ((slots: readonly number[]) => Promise<number>) | undefined;
  /** Take `name` back out of the chests at home. */
  fetch?(name: string): Promise<boolean>;
  home?(): Vec3 | undefined;
  /** Experience points in the bar (a total), for the report. */
  xp?(): number | undefined;
  log?: Logger;
  now?: () => number;
}

export interface NetherTripOptions {
  /** The piece to mend (its name); undefined: the damaged Mending piece with the smallest share of its uses. */
  want?: string | undefined;
  /** The stay's bound (minutes). */
  minutes: number;
}

export interface NetherTripReport {
  ok: boolean;
  /** One line for the owner. */
  line: string;
  /** Why the stay (or the trip) ended. */
  why: string;
  /** Uses mended over the Mending pieces, quartz mined, points to the bar. */
  uses: number;
  quartz: number;
  bar: number;
  ms: number;
  stayMs: number;
  /** How the bot came back: `through the portal`, `along the trail, then through the portal`, or why it did not. */
  back?: string;
  /** Why it went back at once on arrival (point 3), when it did. */
  arrival?: string;
  /** The trip never left the overworld (refused or the portal failed). */
  refused?: boolean;
  /** It ended in the Nether. */
  inNether?: boolean;
}

const fmt = (p: Vec3): string => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;
const usesOf = (ps: readonly MendPiece[]): number => ps.filter((p) => p.mending).reduce((a, p) => a + p.left, 0);
const LAVA = new Set(['lava', 'flowing_lava']);
/** A fortress's and a bastion's own blocks: no ore within STRUCTURE_KEEP of one is mined (not in scope: their mobs). */
export const STRUCTURE_BLOCKS: ReadonlySet<string> = new Set(['nether_brick', 'nether_brick_fence', 'nether_brick_stairs', 'polished_blackstone_bricks', 'cracked_polished_blackstone_bricks', 'gilded_blackstone', 'chiseled_polished_blackstone', 'polished_blackstone_brick_stairs', 'polished_blackstone_brick_slab', 'polished_blackstone_brick_wall']);
export const STRUCTURE_KEEP = 12;
const FALLING = new Set(['gravel', 'sand', 'red_sand']);

export class NetherTripProcess extends BaseProcess {
  readonly name = NETHER_TRIP;
  readonly kind = 'user' as const;
  phase: TripPhase = 'start';
  readonly result: Promise<NetherTripReport>;
  readonly trail = new Trail();
  readonly stats = { quartz: 0, hops: 0, drinks: 0, failedOres: 0 };
  private resolve!: (r: NetherTripReport) => void;
  private readonly d: NetherTripDeps;
  private readonly o: NetherTripOptions;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly startedAt: number;
  private crossing: PortalProcess | undefined;
  private offTick: (() => void) | undefined;
  /** the piece mended (its name), fixed at the start. */
  private piece: string | undefined;
  private uses0 = 0;
  private xp0: number | undefined;
  private gold: Extract<GoldPlan, { from: number }> | undefined;
  private parked = false;
  private stayAt: number | undefined;
  private stayMs = 0;
  /** why the stay ends (a bound, a ghast, the arrival); set by the tick or the stay. */
  private stayWhy: string | undefined;
  private arrivalWhy: string | undefined;
  private portalAt: Vec3 | undefined;
  private flees0 = 0;
  private fire0 = 0;
  private drinkDue = false;
  private burnSeen = false;
  private trailTried = false;
  private backHow: string | undefined;
  private staged = false;
  private handWas: { want: string | undefined; job: boolean } | undefined;
  private failed = new Set<string>();
  private homeAt: Vec3 | undefined;
  private line = 'starting';

  constructor(deps: NetherTripDeps, opts: NetherTripOptions) {
    super();
    this.d = deps;
    this.o = opts;
    this.log = deps.log ?? silentLogger;
    this.now = deps.now ?? (() => performance.now());
    this.startedAt = this.now();
    this.result = new Promise((r) => {
      this.resolve = r;
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  status(): ProcessStatus {
    return { line: `the Nether for quartz: ${this.line}` };
  }

  /** The piece mended (its name), once the trip started. */
  get mending(): string | undefined {
    return this.piece;
  }

  protected run(t: number): void {
    this.offTick ??= this.d.onTick(() => this.everyTick());
    void this.drive(t).catch((e: unknown) => {
      if (t === this.token) void this.end(false, `failed (${e instanceof Error ? e.message : String(e)})`);
    });
  }

  protected halt(why: 'pause' | 'stop'): void {
    if (why === 'pause') this.crossing?.pause();
    else this.crossing?.stop('stopped');
    this.d.cancel();
    this.d.portal.loop.release();
  }

  protected override onStopped(reason: StopReason): void {
    this.offTick?.();
    this.offTick = undefined;
    if (this.staged) {
      this.staged = false;
      void this.d.hand.unstage?.();
      this.handBack();
    }
    const nether = this.d.world.self.dimension !== OVERWORLD;
    const where = nether ? `; I am in the Nether at ${this.here()} (!overworld takes me back)` : '';
    if (!nether && this.gold) void this.gearBack();
    this.resolve(this.report(false, reason === 'death' ? 'a death' : `stopped (${reason})`, where));
  }

  private here(): string {
    const p = this.d.portal.position() ?? this.d.world.self.pos;
    return fmt(p);
  }

  // ---- the steps ------------------------------------------------------------------------------------------------------

  private async drive(t: number): Promise<void> {
    for (let i = 0; i < 64; i++) {
      if (t !== this.token || this.done) return;
      switch (this.phase) {
        case 'start': {
          const why = this.refusal();
          if (why) return void (await this.end(false, why, { refused: true }));
          this.phase = 'stow';
          break;
        }
        case 'stow': {
          const queue = mendQueue(this.d.pieces(), this.piece);
          const worn = this.d.worn()[1];
          if (worn?.name === 'elytra' && !(queue[0]?.name === 'elytra' && queue[0].where === 'worn')) return void (await this.end(false, 'the elytra I wear would come along (a death in the Nether loses it): put a chestplate on me first', { refused: true }));
          const stray = strayElytra(this.d.slots(), queue[0]);
          if (stray.length > 0) {
            if (!this.d.park) return void (await this.end(false, 'the elytra would come along (a death in the Nether loses it) and no chest at home is in reach to leave it in', { refused: true }));
            this.line = 'leaving the elytra in a chest at home';
            const moved = await this.d.park(stray);
            if (t !== this.token) return;
            if (moved < stray.length) return void (await this.end(false, 'the elytra would come along (a death in the Nether loses it): it could not be left in a chest at home', { refused: true }));
            this.parked = true;
            this.log.info(`nether trip: the elytra left at home (it is not the piece mended: ${this.piece ?? '?'})`);
          }
          this.phase = 'gold';
          break;
        }
        case 'gold': {
          const plan = goldPlan(this.d.slots(), this.d.worn());
          if (!plan) return void (await this.end(false, 'no golden armour piece to wear (piglins turn on a player who wears none): bring a golden helmet', { refused: true }));
          if ('from' in plan) {
            this.line = `putting on the ${plan.item}`;
            const ok = await this.d.wear(plan.from, true);
            if (t !== this.token) return;
            if (!ok) return void (await this.end(false, `the ${plan.item} could not be put on`, { refused: true }));
            this.gold = plan;
            this.log.info(`nether trip: wearing the ${plan.item} for the stay${plan.replaces ? ` (the ${plan.replaces} carried)` : ''}`);
          }
          this.phase = 'there';
          break;
        }
        case 'there': {
          if (this.stayWhy) {
            this.backHow = 'never left';
            this.phase = 'gear';
            break;
          }
          this.line = 'walking to the portal and through it';
          const r = await this.cross(t, NETHER);
          if (!r) return;
          if (!r.ok) {
            this.phase = 'gear';
            this.stayWhy = `the way there: ${r.reason ?? 'failed'}`;
            this.backHow = 'never left';
            break;
          }
          this.portalAt = r.arrival ?? this.portalFromWaypoint() ?? this.d.world.self.pos;
          this.phase = 'arrive';
          break;
        }
        case 'arrive': {
          this.flees0 = this.d.flees();
          this.fire0 = this.d.fireEscapes();
          const me = this.d.portal.position() ?? this.d.world.self.pos;
          this.trail.add(me);
          const feet = { x: Math.floor(me.x), y: Math.floor(me.y + 1e-6), z: Math.floor(me.z) };
          const fires = this.d.world.find((b) => FIRE_BLOCKS.has(b.name), { origin: feet, radius: ARRIVAL_FIRE_R, max: 64 }).length;
          const exits = this.portalAt ? entryCells((p) => this.d.world.blockAt(p), this.portalAt, (p) => feetIn(this.d.portal.grid, p), true).length : 0;
          const why = arrivalCheck({ burning: this.d.burning(), fires, exits });
          if (this.stayWhy) this.phase = 'back';
          else if (why) {
            this.arrivalWhy = why;
            this.stayWhy = why;
            this.log.warn(`nether trip: back at once: ${why}`);
            this.phase = 'back';
          } else this.phase = 'stay';
          break;
        }
        case 'stay': {
          await this.stay(t);
          if (t !== this.token) return;
          this.phase = 'back';
          break;
        }
        case 'back': {
          if (this.drinkDue) {
            await this.drink();
            if (t !== this.token) return;
          }
          this.line = `back through the portal (${this.stayWhy ?? 'the stay is over'})`;
          this.log.info(`nether trip: ${this.line}; ${plural(this.stats.quartz, 'quartz', 'quartz')} mined`);
          const r = await this.cross(t, OVERWORLD);
          if (!r) return;
          if (r.ok) {
            this.backHow = this.trailTried ? `along the trail (${plural(this.stats.hops, 'hop')}), then through the portal` : 'through the portal';
            this.phase = 'gear';
            break;
          }
          if (!this.trailTried && this.trail.points.length > 0 && (r.reason ?? '').includes('could not reach')) {
            this.log.info(`nether trip: the walk to the portal found no way (${r.reason ?? '?'}); back along the trail`);
            this.phase = 'trail';
            break;
          }
          this.backHow = `not back: ${r.reason ?? 'failed'}`;
          return void (await this.end(false, this.stayWhy ?? 'the stay ended', { inNether: true, stuck: r.stuck === true }));
        }
        case 'trail': {
          this.trailTried = true;
          const pts = this.trail.back(this.d.portal.position() ?? this.d.world.self.pos);
          this.line = `back along the trail (${plural(pts.length, 'point')})`;
          for (const p of pts) {
            const r = await this.d.mover.goto({ type: 'near', p, r: 1.5 }, { timeoutTicks: HOP_TICKS });
            if (t !== this.token) return;
            if (r.ok) this.stats.hops++;
            else this.log.info(`nether trip: the trail's point ${fmt(p)} not reached (${r.reason ?? 'failed'})`);
          }
          this.phase = 'back';
          break;
        }
        case 'gear': {
          if (this.gold) {
            this.line = 'the armour back';
            await this.gearBack();
            if (t !== this.token) return;
          }
          if (this.backHow === 'never left') return void (await this.end(false, this.stayWhy ?? 'the portal failed', { refused: true }));
          this.phase = 'home';
          break;
        }
        case 'home': {
          const home = this.homeAt;
          const me = this.d.portal.position() ?? this.d.world.self.pos;
          if (home && Math.hypot(me.x - home.x - 0.5, me.z - home.z - 0.5) > 4) {
            this.line = 'walking home';
            await this.d.mover.goto({ type: 'near', p: home, r: 3 }, { timeoutTicks: HOME_TICKS });
            if (t !== this.token) return;
          }
          this.phase = 'fetch';
          break;
        }
        case 'fetch': {
          if (this.parked && this.d.fetch) {
            this.line = 'taking the elytra back';
            const ok = await this.d.fetch('elytra');
            if (t !== this.token) return;
            this.log.info(`nether trip: the elytra ${ok ? 'taken back out of the chests at home' : 'not taken back (it is in the chests at home)'}`);
          }
          this.phase = 'done';
          break;
        }
        case 'done':
          return void (await this.end(true, this.stayWhy ?? 'the stay is over'));
      }
    }
  }

  /** Why the trip cannot start (point 4, the bounds, the portal), or undefined. Fixes the piece. */
  private refusal(): string | undefined {
    const dim = this.d.world.self.dimension;
    if (dim !== OVERWORLD) return `the trip starts in the overworld (I am in the ${dimensionName(dim)})`;
    const q = mendQueue(this.d.pieces(), this.o.want);
    if (q.length === 0) {
      const has = this.d.pieces().filter((p) => p.mending && (!this.o.want || p.name === this.o.want));
      return this.o.want ? (has.length ? `the ${this.o.want} is mended` : `no ${this.o.want} with Mending carried or worn`) : has.length ? 'every Mending piece is mended' : 'nothing with Mending carried or worn';
    }
    this.piece = q[0]!.name;
    if (!this.portalFromWaypoint()) return 'no portal known in the overworld: take me through one with !nether once, or stand in front of one and say !wp set portal';
    const h = this.d.health();
    const f = this.d.food();
    if (h < NETHER_BELOW) return `health ${Math.floor(h)} under ${NETHER_BELOW}: let me heal first`;
    if (f < NETHER_BELOW) return `food ${Math.floor(f)} under ${NETHER_BELOW}: let me eat first`;
    if (!this.d.slots().some((s) => s?.name.endsWith('_pickaxe'))) return 'no pickaxe to mine quartz with';
    if (!goldPlan(this.d.slots(), this.d.worn())) return 'no golden armour piece to wear (piglins turn on a player who wears none): bring a golden helmet';
    this.uses0 = usesOf(this.d.pieces());
    this.xp0 = this.d.xp?.();
    this.homeAt = this.d.home?.();
    const me = this.d.portal.position() ?? this.d.world.self.pos;
    if (this.homeAt && Math.hypot(me.x - this.homeAt.x - 0.5, me.z - this.homeAt.z - 0.5) > HOME_NEAR) this.homeAt = undefined;
    return undefined;
  }

  /** The overworld's `portal` waypoint (the trip's way there). */
  private portalFromWaypoint(): Vec3 | undefined {
    const w = this.d.portal.waypoints?.get(dimWaypointName(OVERWORLD, 'portal'));
    return w && w.y !== null ? { x: w.x, y: w.y, z: w.z } : undefined;
  }

  /** One crossing (the portal trip as this job's step; a pause pauses it, a resume goes on with it). */
  private async cross(t: number, target: number): Promise<PortalOutcome | undefined> {
    if (this.crossing?.target === target && !this.crossing.done) this.crossing.resume();
    else {
      this.crossing = new PortalProcess(target, this.d.portal);
      this.crossing.start();
    }
    const c = this.crossing;
    const r = await c.result;
    if (t !== this.token) return undefined;
    if (this.crossing === c) this.crossing = undefined;
    return r;
  }

  /** The points the piece still wants. */
  private need(): number {
    const p = mendQueue(this.d.pieces(), this.piece)[0];
    return p ? pointsToMend(p) : 0;
  }

  /** The stay: quartz round the portal, nearest the body first, until a bound, a ghast or no more ore. */
  private async stay(t: number): Promise<void> {
    this.stayAt ??= this.now();
    if (!this.staged) {
      this.handWas = { want: this.d.hand.want, job: this.d.hand.job };
      this.d.hand.want = this.piece;
      this.d.hand.job = true;
      this.staged = true;
      await this.d.hand.stage?.();
      if (t !== this.token) return;
    }
    try {
      for (let n = 0; n < 512; n++) {
        if (this.drinkDue) {
          await this.drink();
          if (t !== this.token) return;
        }
        const why = this.stayWhy ?? this.ghast() ?? this.bounds();
        if (why) {
          this.stayWhy = why;
          return;
        }
        const ore = this.nextOre();
        if (!ore) {
          this.stayWhy = `no more quartz within ${NETHER_RADIUS} blocks of the portal`;
          return;
        }
        this.line = `mining quartz at ${fmt(ore)} (${this.stats.quartz} so far)`;
        const w = await this.d.mover.goto({ type: 'getToBlock', p: ore }, { timeoutTicks: ORE_WALK_TICKS, maxWay: ORE_WAY });
        if (t !== this.token) return;
        if (this.stayWhy) continue;
        if (!w.ok) {
          this.fail(ore, `the walk: ${w.reason ?? 'failed'}`, VEIN_R);
          continue;
        }
        const r = await this.d.dig(ore);
        if (t !== this.token) return;
        if (!r.ok) {
          this.fail(ore, `the dig: ${r.reason ?? 'failed'}`);
          continue;
        }
        this.stats.quartz++;
        await this.d.hand.afterOre?.();
        if (t !== this.token) return;
        await this.d.collect();
        if (t !== this.token) return;
      }
    } finally {
      if (t === this.token || this.done) {
        this.stayMs = this.now() - (this.stayAt ?? this.now());
        if (this.staged) {
          this.staged = false;
          await this.d.hand.unstage?.();
          this.handBack();
        }
      }
    }
  }

  /** The hand's job switches as they were before the stay (a `!mend` job that runs the trip as its step goes on). */
  private handBack(): void {
    this.d.hand.want = this.handWas?.want;
    this.d.hand.job = this.handWas?.job ?? false;
    this.handWas = undefined;
  }

  /** Point 1: a carried fire resistance potion drunk (the first burn). */
  private async drink(): Promise<void> {
    this.drinkDue = false;
    if (this.d.fireResistant() || !this.d.drinkFireResistance) return;
    this.line = 'drinking fire resistance';
    const ok = await this.d.drinkFireResistance().catch(() => false);
    if (ok) this.stats.drinks++;
    this.log.info(`nether trip: burning: ${ok ? 'drank fire resistance' : 'the fire resistance potion could not be drunk'}`);
  }

  /**
   * End the trip as soon as it can (the mend job's bound, `!mend stop`): before the crossing it ends there; in the Nether
   * the stay ends and the bot comes back through the portal.
   */
  wrapUp(why: string): void {
    if (this.done) return;
    this.stayWhy ??= why;
    if (this.phase === 'stay' && this.controlled) this.d.cancel();
  }

  private fail(p: Vec3, why: string, vein = 0): void {
    this.failed.add(`${p.x},${p.y},${p.z}`);
    this.stats.failedOres++;
    let more = 0;
    if (vein > 0) {
      for (const q of this.d.world.find((b, q) => b.name === 'quartz_ore' && !this.failed.has(`${q.x},${q.y},${q.z}`), { origin: p, radius: vein + 1, max: 64 })) {
        if (Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y), Math.abs(q.z - p.z)) > vein) continue;
        this.failed.add(`${q.x},${q.y},${q.z}`);
        more++;
      }
    }
    this.log.info(`nether trip: quartz at ${fmt(p)} left${more ? ` with ${plural(more, 'ore')} by it` : ''} (${why})`);
  }

  /** The nearest quartz ore within NETHER_RADIUS of the portal that is safe to dig (no lava beside it, nothing falls). */
  private nextOre(): Vec3 | undefined {
    const at = this.portalAt;
    const me = this.d.portal.position();
    if (!at || !me) return undefined;
    const w = this.d.world;
    const name = (p: Vec3): string => w.blockAt(p)?.name ?? '';
    const safe = (p: Vec3): boolean => {
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0, 2, 0]] as const) if (LAVA.has(name({ x: p.x + dx, y: p.y + dy, z: p.z + dz }))) return false;
      return !FALLING.has(name({ x: p.x, y: p.y + 1, z: p.z }));
    };
    // (an ore with an open face: a walk reaches it without digging, as the mend's ore step)
    const found = w.find((b, p) => b.name === 'quartz_ore' && !this.failed.has(`${p.x},${p.y},${p.z}`) && isExposed((q) => w.blockAt(q), p), { origin: at, radius: NETHER_RADIUS, max: 256 });
    // not by a fortress or a bastion (their blocks: blazes, wither skeletons, brutes)
    const built = w.find((b) => STRUCTURE_BLOCKS.has(b.name), { origin: at, radius: NETHER_RADIUS + STRUCTURE_KEEP, max: 64 });
    const away = (p: Vec3): boolean => !built.some((q) => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < STRUCTURE_KEEP);
    const ok = found.filter((p) => safe(p) && away(p)).sort((a, b) => Math.hypot(a.x + 0.5 - me.x, a.y - me.y, a.z + 0.5 - me.z) - Math.hypot(b.x + 0.5 - me.x, b.y - me.y, b.z + 0.5 - me.z));
    return ok[0];
  }

  /** Point 1 now (ghastCheck), or undefined. */
  private ghast(): string | undefined {
    const me = this.d.portal.position() ?? this.d.world.self.pos;
    return ghastCheck(me, this.d.world.entities.values(), (rid) => this.d.targetsUs(rid));
  }

  /** Point 6's bounds now (stayCheck), or undefined. */
  private bounds(): string | undefined {
    const me = this.d.portal.position() ?? this.d.world.self.pos;
    const at = this.portalAt ?? me;
    return stayCheck({
      ms: this.now() - (this.stayAt ?? this.now()),
      maxMs: this.o.minutes * 60_000,
      health: this.d.health(),
      food: this.d.food(),
      flees: this.d.flees() - this.flees0,
      fireEscapes: this.d.fireEscapes() - this.fire0,
      fromPortal: Math.hypot(me.x - at.x - 0.5, me.y - at.y, me.z - at.z - 0.5),
      need: this.need(),
    });
  }

  /** Every tick in the Nether: the trail, fire resistance at the first burn, and in the stay the ghast rule and the bounds. */
  private everyTick(): void {
    if (this.done || this.d.world.self.dimension !== NETHER) return;
    const me = this.d.portal.position();
    if (!me) return;
    this.trail.add(me);
    // point 1: fire resistance at the first burn, when one is carried: the walk or the dig under way stops, the stay drinks
    // first (the fire escape drinks first too while the trip runs: chat/commands-nether-trip.ts)
    const burning = this.d.burning();
    if (burning && !this.burnSeen && !this.d.fireResistant() && (this.d.carriesFireResistance?.() ?? false)) {
      this.burnSeen = true;
      this.drinkDue = true;
      if (this.controlled && this.phase === 'stay') this.d.cancel();
    }
    if (!burning) this.burnSeen = false;
    if (this.phase !== 'stay' || this.stayWhy) return;
    const why = this.ghast() ?? this.bounds();
    if (!why) return;
    this.stayWhy = why;
    this.log.info(`nether trip: the stay ends: ${why}`);
    if (this.controlled) this.d.cancel();
  }

  /** The piece the gold replaced back on (the gold's pin ends with it). */
  private async gearBack(): Promise<void> {
    const g = this.gold;
    if (!g) return;
    this.gold = undefined;
    const worn = this.d.worn()[g.slot];
    if (worn?.name !== g.item || !g.replaces) return;
    // (the stays: a wear refused while the armour pass after a fight ran left the gold on with its pin, 1 of 30: tried
    // again 20 ticks later, at most 3 times; then the pin goes and the armour pass puts the best piece on)
    let ok = false;
    for (let i = 0; i < GEAR_TRIES && !ok; i++) {
      if (i > 0) await this.d.portal.loop.waitTicks(20);
      if (this.d.worn()[g.slot]?.name !== g.item) return;
      const from = this.d.slots().findIndex((s, j) => j < 36 && s?.name === g.replaces);
      if (from < 0) return;
      ok = await this.d.wear(from, false);
    }
    if (!ok) this.d.unpin?.(g.slot);
    this.log.info(`nether trip: ${ok ? `the ${g.replaces} back on` : `the ${g.replaces} could not be put back on (the ${g.item} unpinned: the armour pass puts the best piece on)`}`);
  }

  private report(ok: boolean, why: string, extra = ''): NetherTripReport {
    const uses = usesOf(this.d.pieces()) - this.uses0;
    const xp = this.d.xp?.();
    const bar = xp !== undefined && this.xp0 !== undefined ? Math.max(0, Math.round(xp - this.xp0)) : 0;
    const ms = this.now() - this.startedAt;
    const parts = [
      this.piece ? `${this.piece} +${plural(uses, 'use')}` : undefined,
      this.stats.quartz ? `${this.stats.quartz} quartz` : undefined,
      bar ? `${plural(bar, 'point')} to the bar` : undefined,
      this.backHow && this.backHow !== 'never left' ? `back ${this.backHow}` : undefined,
    ].filter(Boolean);
    const s = Math.round(ms / 1000);
    const line = `mend nether: ${parts.join(', ') || 'nothing gained'} in ${s < 60 ? `${s} s` : `${Math.round(s / 60)} min`}; ${this.arrivalWhy ? `back at once: ${this.arrivalWhy}` : `ended: ${why}`}${extra}`;
    return {
      ok,
      line,
      why,
      uses,
      quartz: this.stats.quartz,
      bar,
      ms,
      stayMs: this.stayMs,
      ...(this.backHow ? { back: this.backHow } : {}),
      ...(this.arrivalWhy ? { arrival: this.arrivalWhy } : {}),
    };
  }

  private async end(ok: boolean, why: string, o: { refused?: boolean; inNether?: boolean; stuck?: boolean } = {}): Promise<void> {
    if (this.done) return;
    this.offTick?.();
    this.offTick = undefined;
    if (this.staged) {
      this.staged = false;
      await this.d.hand.unstage?.();
      this.handBack();
    }
    // (a portal with nothing to stand on in front: the server sends the body on only after it stepped off and in again)
    const where = o.stuck ? `; I am in the portal at ${this.here()} in the Nether with nothing to stand on in front of it: put a block in front of it, then say !overworld` : `; I am in the Nether at ${this.here()} (!overworld takes me back)`;
    const r = this.report(ok, why, o.inNether ? where : '');
    if (o.refused) {
      r.refused = true;
      r.line = `mend nether: ${why}`;
    }
    if (o.inNether) r.inNether = true;
    this.d.portal.loop.release();
    this.finish();
    this.resolve(r);
  }
}
