// Track NQ1 (decision 0041 addendum "The quartz trip", docs/dev/nether.md "The quartz trip"): a trip to the Nether for
// quartz as one job (a user process): from where the bot stands in the overworld through the `portal` waypoint, a stay
// that mines quartz round the portal with the Mending piece held at each break, back through the portal, and home. The
// rules are tasks/nether-trip.ts; the wiring chat/commands-nether-trip.ts (`!mend nether`, the mend job's `nether` step).
//
//   start    refused before anything moves: not in the overworld, no portal waypoint, nothing to mend, health or food under
//            14, no pickaxe, no golden piece (point 4)
//   stow     an elytra carried that is not the piece being mended goes into the chests at home (point 7)
//   gold     the golden piece on (pinned: the armour pass leaves it) (point 4); none carried: one out of the chests at
//            home first (Track RF17)
//   there    the portal trip (PortalProcess, run as this job's own step): the walk to the portal is on foot (point 7)
//   arrive   back at once when the bot arrives burning, among fires or where it could not step into the portal again (point 3)
//   stay     the quartz within NETHER_RADIUS of the portal, nearest first, dug with the piece in the hand; ended by a ghast's
//            aim or its fireball (point 1) or the bounds (point 6); fire resistance is drunk at the first burn (point 1)
//   back     the portal trip back; when its walk finds no way, back along the trail of where the bot stood (point 5)
//   gear     the piece the gold replaced goes back on; home on foot; the elytra left at home taken again
// Track RF19: what the stow parks is on a note (tasks/process/nether-owed.ts) from the moment it leaves the inventory; every
// end in the overworld with the body still the job's (a refusal after the stow, a trip that never left) takes it back
// first, and what a stop, a death, an end in the Nether or a restart leaves at home the return chore takes back.
// Survival pre-empts the job as it pre-empts a walk (the fire escape, a flight, a fight) and the job goes on where it was;
// a death or `!stop` ends it. The trip is one process from the first step to the last, so the dimension change does not
// stop it (chat/commands-portal.ts) and no chore takes the body between its steps.
//
// Track NQ2 (docs/dev/nether.md "Digging to quartz"): with the tunnel planner's view in the deps (`tunnel`), the stay digs
// to the quartz no walk reaches: a 1-wide staircase straight at it (skills/mine/tunnel.ts planTunnel, as the miner's
// direct tunnel), each block under netherDigRule on the live world right before its dig and looked at again after it
// (lavaOpened: closed with a block at once, the body steps back), each step in under stepRule; the way back climbs to the
// portal's level first (tunnel.ts climbTo: the walk, a pillar of the blocks carried, a dug stair), then the portal's walk,
// then the trail. The walks of the stay take drops as deep as the blocks carried pillar back up (dropAllowance).
import type { Vec3 } from '../../connection/types.ts';
import { plural } from '../../chat/style.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { FIRE_BLOCKS } from '../../skills/survival/fire.ts';
import type { ArmourSlot } from '../../skills/survival/armour.ts';
import { mendQueue, pieceIs, pointsToMend, USES_PER_XP, type MendPiece } from '../../skills/survival/mend.ts';
import { hasMending, maxDurability } from '../../skills/survival/tools.ts';
import { isExposed, lineOfSight } from '../../skills/mine/seen.ts';
import { climbTo, planTunnel, type ClimbIO, type TunnelPlan, type TunnelWorld } from '../../skills/mine/tunnel.ts';
import { EYE_HEIGHT } from '../../skills/dig/look.ts';
import type { SkillResult } from '../../skills/types.ts';
import { dimensionName, dimWaypointName, NETHER, OVERWORLD } from '../../world/dimension.ts';
import type { ItemStack } from '../../world/types.ts';
import { arrivalCheck, ARRIVAL_FIRE_R, dropAllowance, entryCells, frontFloors, ghastCheck, goldFetch, goldPlan, groundMissing, isLiquid, lavaOpened, NETHER_BELOW, NETHER_RADIUS, netherDigRule, stackId, stayCheck, stepRule, strayElytra, Trail, type GoldPlan, type StackId, type TripEntity } from '../nether-trip.ts';
import type { ProcessMover } from './goto.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { done, failed, stopped, stopWhyOf, type JobResult } from './result.ts';
import { feetIn, PortalProcess, type PortalDeps, type PortalOutcome } from './portal.ts';
import { carriedOwed, owedWords, type OwedLedger } from './nether-owed.ts';

/** Point 4's refusal: no golden piece carried, worn or (Track RF17) in the chests at home in reach. */
const NO_GOLD = 'no golden armour piece to wear (piglins turn on a player who wears none): bring a golden helmet';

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
/**
 * RC16 fault 1: before the first ore search the columns within NETHER_RADIUS of the portal are waited for this many
 * ticks at most (looked at every GROUND_POLL); the portal's own wait covers the columns round the body only.
 */
export const GROUND_WAIT_TICKS = 400;
const GROUND_POLL = 10;
/** Track NQ2: a tunnel to one ore digs at most this many blocks (the miner's `mineTunnelLen` by default). */
export const TUNNEL_MAX = 32;
/**
 * ... and starts with a walk (no digging) this near the ore when the tunnel from where the body stands is longer or
 * blocked: the nearer first, then the farther (the stays: an ore in a cavern's wall over the floor has no stand within
 * 3, and the walk near it failed for 77 ores in 6 of 10 live trips, each leaving the ores by it).
 */
export const NEAR_ORE: readonly number[] = [3, 6];
/**
 * Track NQ2: an ore picked this many times and neither mined nor left is left (a guard: in the final stays one ore was
 * picked 501 times in 48 s, its tunnel ending each time at another quartz the dig rules refused, which was left each
 * time instead of it, until the stay's 512 rounds ran out).
 */
export const ORE_TRIES = 3;
/** A step into a dug cell: this many ticks at most. */
const STEP_TICKS = 200;
/** Ticks after a dig before the opening is looked at again (the server's block updates round it). */
export const LOOK_TICKS = 2;
/** Lava opened: the ores within this many blocks of the opening are left, and the body steps back at least this far. */
export const LAVA_KEEP = 4;
const LAVA_BACK = 2;
/** Blocks in the eye's line to an ore dug first (the miner's sight digs). */
const SIGHT_DIGS = 3;
/** An ore with a face open is priced this many blocks nearer than a buried one (no dig). */
const BURIED_EXTRA = 4;
const QUARTZ: ReadonlySet<string> = new Set(['quartz_ore']);
/**
 * Track RF18 (F1): the portal's own area: the body within this many blocks (along the ground) of where it stood when the
 * stay began (the step off the portal), and within PORTAL_AREA_DY of it in height. An ore left from farther off was left
 * for where the body happened to stand (the tunnel from there too long, the walk from there unreachable), not for
 * itself: RC18's first trip ended `277 quartz ores within 24: 277 failed or left`, all judged from a pocket 16 blocks from
 * the portal, and the next trip dug 37 of them from the portal in 2 minutes.
 */
export const PORTAL_AREA = 4;
const PORTAL_AREA_DY = 2;
/** Track RF18 (F1): times a stay walks back to the portal's area to judge again the ores left from away from it. */
export const REGROUPS = 2;
/** Track RF18 (F1): the walk back to the portal's area: this many ticks at most. */
const REGROUP_TICKS = 600;

/** An ore the stay goes for: a face of it open (walked to) or buried (dug to). */
interface OreCand {
  p: Vec3;
  exposed: boolean;
}

/** One safe dig's (or a dug way's) outcome: `lava` the opening met a liquid (closed with a block if it could be). */
interface DigOutcome {
  kind: 'ok' | 'refused' | 'failed' | 'lava' | 'interrupted';
  why: string;
}

export type TripPhase = 'start' | 'stow' | 'gold' | 'there' | 'arrive' | 'stay' | 'back' | 'trail' | 'gear' | 'home' | 'fetch' | 'done';

export interface NetherTripDeps {
  /** The portal trip's deps (world, loop, mover, grid, waypoints, position, radius). */
  portal: PortalDeps;
  /** `isLoaded` (RC16): the world's chunk columns (undefined: every column counts as loaded). */
  world: PortalDeps['world'] & { readonly entities: ReadonlyMap<bigint, TripEntity>; isLoaded?(cx: number, cz: number): boolean };
  /**
   * Track NQ2: the tunnel planner's view (the navigator's grid and break rules, skills/mine/wire.ts minerTunnelWorld);
   * undefined: the stay digs nothing but the ores a walk reaches (NQ1's trip).
   */
  tunnel?: TunnelWorld | undefined;
  /** Track NQ2: put a throwaway block into cell `p` (an opening onto lava closed). */
  place?(p: Vec3): Promise<SkillResult>;
  /** Track NQ2: throwaway blocks carried (a pillar back up). */
  throwaways?(): number;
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
  /**
   * Track EC1 (decision 0175, setting `netherEnderSpares`, off by default): of these inventory slots (the elytras the stow
   * leaves behind) put the spares into the bot's ender chest: no Mending elytra and not the one flown (enderRefusal); the
   * slots whose elytra went in. They stay there (no debt to take back); the rest goes to `park` as before.
   */
  enderSpares?: ((slots: readonly number[]) => Promise<number[]>) | undefined;
  /** RC16 fault 2: take these very items (their name, wear, enchantments) back out of the chests at home; how many came. */
  fetch?(items: readonly StackId[]): Promise<number | boolean>;
  /**
   * Track RF19: the note of the items owed back (tasks/process/nether-owed.ts): what the stow parked is added at once, what
   * the trip takes back is settled; what it could not take back stays on it for the return chore (RC19: a stopped trip
   * left the real elytra in a home chest for 46 minutes).
   */
  owed?: Pick<OwedLedger, 'add' | 'settle'> | undefined;
  /**
   * Track RF22 (F5): what the return chore says of the items owed (nether-owed.ts ParkedReturn.note: `the elytra stays in
   * the chests at home: I take it back first`, or `(taken back when I am home)`): the trip's lines say the same words
   * as `!stop`'s reply (RC22: `I take it back first` and `taken back when I am home` in the same second).
   */
  owedNote?(): string | undefined;
  /**
   * Track RF21: the chests at home are in reach (the home logistics' inReach). An end in the overworld out of their reach
   * walks home first, then takes the parked items back (RC21: `!mend stop` 39 off on the walk to the portal ended `0 of 1
   * elytra taken back`). Undefined: the take is tried from where the body stands.
   */
  homeIn?(): boolean;
  /**
   * Track RF17 (F1): what the chests at home in reach hold of the golden armour pieces (name -> count; undefined or empty:
   * none, or no home in reach), and take one of `name` out of them (true: it is carried now).
   */
  goldHome?(): Readonly<Record<string, number>> | undefined;
  fetchGold?(name: string): Promise<boolean>;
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
  /** Uses mended on the piece the trip went for (RC16 fault 5: never another piece's, never below 0), quartz mined, points to the bar. */
  uses: number;
  /**
   * Track RF18 (F4): the uses every Mending piece gained on the trip (the piece's and the others', each name at 0 at
   * least), and in words (`usesWords`): the trip's line and the mend job's step line say this one count (RC18: the trip
   * said `+179 uses`, the piece's, and the mend job `+204 uses`, every piece's).
   */
  usesAll: number;
  usesLine: string;
  quartz: number;
  bar: number;
  /** Track NQ2: the points picked up (every Mending piece's uses gained and the bar), and those that reached the piece. */
  picked: number;
  piece: number;
  /**
   * RC16 fault 1: the stay found no quartz left over loaded ground round the portal (the planner's `mined out`); Track
   * RF18 (F1): every ore left was left for itself or from the portal's area, none for where the body happened to stand.
   */
  minedOut: boolean;
  /**
   * Track RF22 (F7): the stay ended with ores left from where the body stood (`no more quartz I could reach from where I
   * stood`, RF18's end that is no `minedOut`): the next pick waits as after any end that did not mend, and says why.
   */
  unreached?: boolean;
  /** Track NQ2: blocks dug to buried ores, ores reached by a tunnel, openings onto a liquid and those closed, the climb back up. */
  dug: number;
  buried: number;
  lava: { opened: number; closed: number };
  climb?: string;
  /** Track NQ2: a block put in front of the arrival portal, which had no cell to step in from (frontFloors). */
  front?: boolean;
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
  /** Track RF19: the items parked at home not taken back at the trip's end (the return chore takes them back). */
  owed?: number;
  /**
   * Track RF21: what the trip left at home in words (`the elytra stays in the chests at home (taken back when I am home)`):
   * the typed `!mend` job's end line says it too (RC21: `mend: nothing mended in 10 s; stopped: stopped (!stop)` said
   * nothing of the elytra).
   */
  left?: string;
}

const fmt = (p: Vec3): string => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;
/** The uses left of the Mending pieces by name (summed over pieces of one name). */
function usesBy(ps: readonly MendPiece[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of ps) if (p.mending) m.set(p.name, (m.get(p.name) ?? 0) + p.left);
  return m;
}
/**
 * RC16 fault 5: the uses gained by name between two counts, each name at 0 at least: a piece that left the inventory (an
 * elytra parked at home, another fetched back) is no loss of the trip's (the Realm: `netherite_pickaxe +-432 uses`).
 */
export function usesGained(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [name, n] of after) out.set(name, Math.max(0, n - (before.get(name) ?? n)));
  return out;
}

/**
 * Track RF18 (F4): the uses gained in words, the piece first: `netherite_pickaxe +179 uses`, or with other pieces
 * `+204 uses (netherite_pickaxe +179, netherite_chestplate +23, netherite_boots +2)`; undefined: none gained.
 */
export function usesWords(gained: ReadonlyMap<string, number>, piece?: string): string | undefined {
  const got = [...gained].filter(([k, n]) => n > 0 || k === piece);
  if (piece && !got.some(([k]) => k === piece)) got.push([piece, 0]);
  got.sort((a, b) => Number(b[0] === piece) - Number(a[0] === piece) || b[1] - a[1]);
  const all = got.reduce((a, [, n]) => a + n, 0);
  if (!got.length) return undefined;
  if (got.length === 1) return `${got[0]![0]} +${plural(got[0]![1], 'use')}`;
  return `+${plural(all, 'use')} (${got.map(([k, n]) => `${k} +${n}`).join(', ')})`;
}
/** Track RF19: the items of `ids` not carried or worn in `have` (each carried slot answers one of them). */
export function notCarried(ids: readonly StackId[], have: readonly (ItemStack | null)[]): StackId[] {
  const still = carriedOwed(ids, have);
  const out = [...ids];
  for (const c of still) out.splice(out.indexOf(c), 1);
  return out;
}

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
  /**
   * Track RF20 (W2): how the job ended in the job's own words (decision 0150): the job events and the quiet end line read
   * this, not the report's `ok` (RC20: after `!stop` the line said `nethertrip: failed: failed (dug 0)`, with the elytra
   * left in the chests at home said nowhere in the game).
   */
  readonly outcome: Promise<JobResult>;
  readonly trail = new Trail();
  /** Track NQ2: `dug` blocks dug to ores, `buried` ores reached by a tunnel, `steps` steps into dug cells, `opened` / `closed` openings onto a liquid. */
  readonly stats = { quartz: 0, hops: 0, drinks: 0, failedOres: 0, dug: 0, buried: 0, steps: 0, opened: 0, closed: 0 };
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
  private uses0 = new Map<string, number>();
  private xp0: number | undefined;
  private gold: Extract<GoldPlan, { from: number }> | undefined;
  private parked = false;
  /** RC16 fault 2: the very items parked at home (fetched back after); Track RF19: those not taken back yet. */
  private parkedIds: StackId[] = [];
  /** RC16 fault 1: the search over loaded ground found no quartz left. */
  private minedOut = false;
  /** Track RF22 (F7): the stay ended with ores left from where the body stood. */
  private unreached = false;
  /** Track NQ2: the floors of the cells in front of the arrival portal (never dug). */
  private readonly keepCells = new Set<string>();
  /** Track NQ2: the climb to the portal's level ran; how it got up. */
  private climbed = false;
  private climbHow: string | undefined;
  private frontPlaced = false;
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
  /**
   * Track RF18 (F1): the ores in `failed` left from away from the portal's area (PORTAL_AREA) for where the body stood (a
   * tunnel too long, a walk unreachable from there), not for themselves: judged again from the portal's area before the
   * portal is called mined out.
   */
  private readonly failedAway = new Set<string>();
  /** Track RF18 (F1): where the body stood when the stay began (the portal's area), and the walks back to it. */
  private stayFrom: Vec3 | undefined;
  private regroups = 0;
  /** Track RF18 (F1): the ore under way was picked with the body away from the portal's area. */
  private pickedAway = false;
  /** Track NQ2: how many times each ore was picked (ORE_TRIES). */
  private readonly tries = new Map<string, number>();
  private homeAt: Vec3 | undefined;
  private line = 'starting';
  /** Track RF20 (F6): why the trip was asked to end early (wrapUp: `!mend stop`, the mend job's end), once asked. */
  private wrapped: string | undefined;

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
    this.outcome = this.result.then((r) => this.outcomeOf(r));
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
    // (Track RF19: the elytra parked stays on the note: the return chore takes it back when the bot is at home)
    // (Track RF21: the stop said once, in the manager's words: RC21's line said `stopped (stopped)`)
    this.resolve(this.report(false, reason === 'death' ? 'a death' : (stopped(reason, {}, stopWhyOf(this)).why ?? 'stopped'), `${where}${this.owedLine()}`));
  }

  /**
   * Track RF19: `; the elytra stays in the chests at home (taken back when I am home)`, or nothing. Track RF22 (F5): in the
   * return chore's words when it is wired (owedNote), as `!stop`'s reply says it.
   */
  private owedLine(): string {
    if (!this.parkedIds.length) return '';
    return `; ${this.d.owedNote?.() ?? `${owedWords(this.parkedIds)} stays in the chests at home (taken back when I am home)`}`;
  }

  /**
   * Track RF22 (F5): before the crossing, with items parked at home and the chests out of reach, the walk home an end now
   * makes first (`walking home for the elytra first (43 blocks)`), for `!mend stop`'s reply; undefined: none.
   */
  homeWalkNote(): string | undefined {
    if (this.done || !this.parked || this.parkedIds.length === 0 || this.d.world.self.dimension !== OVERWORLD || !this.d.fetch) return undefined;
    const home = this.homeAt ?? this.d.home?.();
    if (!home || !this.d.homeIn || this.d.homeIn()) return undefined;
    const me = this.d.portal.position() ?? this.d.world.self.pos;
    return `walking home for ${owedWords(this.parkedIds)} first (${plural(Math.round(Math.hypot(me.x - home.x - 0.5, me.z - home.z - 0.5)), 'block')})`;
  }

  /** Track RF19: the inventory and the armour worn. */
  private have(): (ItemStack | null)[] {
    return [...this.d.slots(), ...this.d.worn()];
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
          const why = this.check();
          if (why) return void (await this.end(false, why, { refused: true }));
          this.phase = 'stow';
          break;
        }
        case 'stow': {
          // (Track RF20, F6: asked to end before the stow: nothing is parked or put on, the trip ends here)
          if (this.wrapped) {
            this.phase = 'there';
            break;
          }
          const why = this.stowRefusal();
          if (why) return void (await this.end(false, why, { refused: true }));
          let stray = strayElytra(this.d.slots(), mendQueue(this.d.pieces(), this.piece)[0]);
          // Track EC1: the spares into the ender chest first (`netherEnderSpares`): they stay there, nothing owed back
          if (stray.length > 0 && this.d.enderSpares) {
            this.line = 'leaving the spare elytras in my ender chest';
            const sent = await this.d.enderSpares(stray);
            if (t !== this.token) return;
            if (sent.length) {
              this.log.info(`nether trip: ${sent.length} spare elytra${sent.length === 1 ? '' : 's'} left in my ender chest`);
              stray = stray.filter((i) => !sent.includes(i));
            }
          }
          if (stray.length > 0 && this.d.park) {
            this.line = 'leaving the elytra in a chest at home';
            // (RC16 fault 2: the very items, to fetch these back and no other of their kind)
            const ids = stray.flatMap((i) => {
              const s = this.d.slots()[i];
              return s ? [stackId(s)] : [];
            });
            const moved = await this.d.park(stray);
            // Track RF19: what left the inventory is owed back at once, whatever happens next (a pause or a stop here
            // too: the stow is not done again for an elytra no longer carried)
            const gone = notCarried(ids, this.have());
            if (gone.length > 0) {
              this.parkedIds.push(...gone);
              this.parked = true;
              this.d.owed?.add(gone);
              this.countAway(gone, -1); // (RC16 fault 5: no loss of the trip's)
            }
            if (t !== this.token) return;
            if (moved < stray.length) return void (await this.endBack(t, false, 'the elytra would come along (a death in the Nether loses it): it could not be left in a chest at home', { refused: true }));
            this.log.info(`nether trip: the elytra left at home (it is not the piece mended: ${this.piece ?? '?'})`);
          }
          this.phase = 'gold';
          break;
        }
        case 'gold': {
          // (Track RF20, F6: asked to end after the stow: no gold put on, the elytra parked taken back at once)
          if (this.wrapped) {
            this.phase = 'there';
            break;
          }
          let plan = goldPlan(this.d.slots(), this.d.worn());
          // Track RF17 (F1): none carried or worn: one out of the chests at home first
          const fetch = plan ? undefined : this.goldAtHome();
          if (fetch && this.d.fetchGold) {
            this.line = `taking a ${fetch.replace(/_/g, ' ')} out of the chests at home`;
            const got = await this.d.fetchGold(fetch);
            if (t !== this.token) return;
            this.log.info(`nether trip: ${got ? `the ${fetch} taken out of the chests at home` : `the chests at home gave no ${fetch}`}`);
            plan = goldPlan(this.d.slots(), this.d.worn());
          }
          if (!plan) return void (await this.endBack(t, false, NO_GOLD, { refused: true }));
          if ('from' in plan) {
            this.line = `putting on the ${plan.item}`;
            const ok = await this.d.wear(plan.from, true);
            if (t !== this.token) return;
            if (!ok) return void (await this.endBack(t, false, `the ${plan.item} could not be put on`, { refused: true }));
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
            // (Track RF20, F6: a walk ended by wrapUp ends for its why, not as `interrupted`)
            this.stayWhy ??= `the way there: ${r.reason ?? 'failed'}`;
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
          const entriesNow = (): ReturnType<typeof entryCells> => (this.portalAt ? entryCells((p) => this.d.world.blockAt(p), this.portalAt, (p) => feetIn(this.d.portal.grid, p), true) : []);
          let entries = entriesNow();
          // Track NQ2: no cell to step in from: a throwaway block put in front of the portal makes one (else held in it)
          if (entries.length === 0 && !this.stayWhy && (await this.frontFloor(t))) entries = entriesNow();
          if (t !== this.token) return;
          const exits = entries.length;
          // Track NQ2: the floor in front of the portal is never dug (the way back steps in from it)
          for (const e of entries) this.keepCells.add(`${e.stand.x},${e.stand.y - 1},${e.stand.z}`);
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
          // Track NQ2: up to the portal's level first (a walk, a pillar of the blocks carried, a dug stair), once
          if (!this.climbed && this.d.tunnel && !this.arrivalWhy && this.d.world.self.dimension === NETHER) {
            this.climbed = true;
            await this.climb(t);
            if (t !== this.token) return;
          }
          const r = await this.cross(t, OVERWORLD);
          if (!r) return;
          if (r.ok) {
            const up = this.climbHow ? `${this.climbHow}, then ` : '';
            this.backHow = this.trailTried ? `${up}along the trail (${plural(this.stats.hops, 'hop')}), then through the portal` : `${up}through the portal`;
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
          // (Track RF19: a trip that never left takes the elytra back before it ends: RC19's `could not reach the portal:
          // interrupted` ended here with the elytra in the chest)
          if (this.backHow === 'never left') return void (await this.endBack(t, false, this.stayWhy ?? 'the portal failed', { refused: true }));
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
          if (!(await this.takeBack(t))) return;
          this.phase = 'done';
          break;
        }
        case 'done':
          return void (await this.end(true, this.stayWhy ?? 'the stay is over'));
      }
    }
  }

  /**
   * RC16 fault 4: why the trip would be refused if started now (its start's checks and the elytra's), asked before it is
   * started (chat/commands-nether-trip.ts `refusal`): a refused `!mend nether` says only why, never that it goes first,
   * and leaves no failed job behind.
   */
  refusal(): string | undefined {
    return this.check() ?? this.stowRefusal();
  }

  /** Point 7's refusals before the stow: an elytra worn that is not the piece, one carried with no chest at home in reach. */
  private stowRefusal(): string | undefined {
    const queue = mendQueue(this.d.pieces(), this.piece);
    const worn = this.d.worn()[1];
    if (worn?.name === 'elytra' && !(queue[0]?.name === 'elytra' && queue[0].where === 'worn')) return 'the elytra I wear would come along (a death in the Nether loses it): put a chestplate on me first';
    if (strayElytra(this.d.slots(), queue[0]).length > 0 && !this.d.park) return 'the elytra would come along (a death in the Nether loses it) and no chest at home is in reach to leave it in';
    return undefined;
  }

  /** Why the trip cannot start (point 4, the bounds, the portal), or undefined. Fixes the piece. */
  private check(): string | undefined {
    const dim = this.d.world.self.dimension;
    if (dim !== OVERWORLD) return `the trip starts in the overworld (I am in the ${dimensionName(dim)})`;
    const q = mendQueue(this.d.pieces(), this.o.want);
    if (q.length === 0) {
      const has = this.d.pieces().filter((p) => p.mending && (!this.o.want || pieceIs(p.name, this.o.want)));
      return this.o.want ? (has.length ? `the ${this.o.want} is mended` : `no ${this.o.want} with Mending carried or worn`) : has.length ? 'every Mending piece is mended' : 'nothing with Mending carried or worn';
    }
    this.piece = q[0]!.name;
    if (!this.portalFromWaypoint()) return 'no portal known in the overworld: take me through one with !nether once, or stand in front of one and say !wp set portal';
    const h = this.d.health();
    const f = this.d.food();
    if (h < NETHER_BELOW) return `health ${Math.floor(h)} under ${NETHER_BELOW}: let me heal first`;
    if (f < NETHER_BELOW) return `food ${Math.floor(f)} under ${NETHER_BELOW}: let me eat first`;
    if (!this.d.slots().some((s) => s?.name.endsWith('_pickaxe'))) return 'no pickaxe to mine quartz with';
    if (!goldPlan(this.d.slots(), this.d.worn()) && !this.goldAtHome()) return NO_GOLD;
    this.uses0 = usesBy(this.d.pieces());
    this.xp0 = this.d.xp?.();
    this.homeAt = this.d.home?.();
    const me = this.d.portal.position() ?? this.d.world.self.pos;
    if (this.homeAt && Math.hypot(me.x - this.homeAt.x - 0.5, me.z - this.homeAt.z - 0.5) > HOME_NEAR) this.homeAt = undefined;
    return undefined;
  }

  /** Track RF17 (F1): the golden piece to take out of the chests at home (goldFetch), when the trip can take one. */
  private goldAtHome(): string | undefined {
    if (!this.d.fetchGold) return undefined;
    const home = this.d.goldHome?.();
    return home ? goldFetch(home, this.d.worn()) : undefined;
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
    this.stayFrom ??= { ...(this.d.portal.position() ?? this.d.world.self.pos) };
    if (!this.staged) {
      this.handWas = { want: this.d.hand.want, job: this.d.hand.job };
      this.d.hand.want = this.piece;
      this.d.hand.job = true;
      this.staged = true;
      await this.d.hand.stage?.();
      if (t !== this.token) return;
    }
    try {
      // RC16 fault 1: the ground round the portal loaded before the first search (the Realm: the search ran 1.2 s after
      // the arrival with the columns still coming, found nothing and the portal was called mined out)
      await this.groundWait(t);
      if (t !== this.token) return;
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
          // Track RF18 (F1): the ores left from away from the portal's area are judged again from it (twice at most)
          if (this.failedAway.size > 0 && this.regroups < REGROUPS) {
            this.regroups++;
            const back = await this.regroup(t);
            if (t !== this.token) return;
            if (back) continue;
          }
          this.log.info(`nether trip: no ore left: ${this.oreSkips()}`);
          const g = this.ground();
          // (never `mined out` from a search over ground not loaded: the next trip would never be offered)
          if (g.missing > 0) this.stayWhy = `no quartz found within ${NETHER_RADIUS} blocks of the portal (${g.missing} of ${plural(g.of, 'chunk')} round it never loaded)`;
          // (Track RF18, F1: nor from ores left for where the body stood, away from the portal: the next trip goes on)
          else if (this.failedAway.size > 0) {
            this.unreached = true;
            this.stayWhy = `no more quartz I could reach from where I stood (${plural(this.failedAway.size, 'ore')} left away from the portal)`;
          }
          else {
            this.minedOut = true;
            this.stayWhy = `no more quartz within ${NETHER_RADIUS} blocks of the portal`;
          }
          return;
        }
        await this.mineOre(t, ore);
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

  /** Track RF18 (F1): the body is in the portal's area (PORTAL_AREA of where the stay began). */
  private atPortal(): boolean {
    const me = this.d.portal.position();
    const at = this.stayFrom;
    if (!me || !at) return true;
    return Math.hypot(me.x - at.x, me.z - at.z) <= PORTAL_AREA && Math.abs(me.y - at.y) <= PORTAL_AREA_DY;
  }

  /**
   * Track RF18 (F1): no ore left but some left from away from the portal's area: back to it (the climb to the portal's
   * level, then a walk to where the stay began) and those ores forgotten, so each is judged again from there; false when
   * the body did not get back (the ores stay left, and the portal is not called mined out).
   */
  private async regroup(t: number): Promise<boolean> {
    const at = this.stayFrom;
    const me = this.d.portal.position();
    const n = this.failedAway.size;
    if (!at || !me) return false;
    this.line = 'back to the portal to look for quartz from there';
    this.log.info(`nether trip: ${plural(n, 'ore')} left from where I stood (${fmt(me)}, ${plural(Math.round(Math.hypot(me.x - at.x, me.z - at.z)), 'block')} from the portal): back to the portal to judge them from there`);
    if (this.d.tunnel && Math.floor(me.y + 1e-6) < Math.floor(at.y + 1e-6)) {
      await this.climb(t);
      if (this.halted(t)) return false;
    }
    if (!this.atPortal()) {
      const w = await this.d.mover.goto({ type: 'near', p: { x: Math.floor(at.x), y: Math.floor(at.y + 1e-6), z: Math.floor(at.z) }, r: 1 }, { timeoutTicks: REGROUP_TICKS, maxWay: ORE_WAY });
      if (this.halted(t)) return false;
      if (!w.ok && !this.atPortal()) {
        this.log.info(`nether trip: the walk back to the portal: ${w.reason ?? 'failed'}`);
        return false;
      }
    }
    if (!this.atPortal()) return false;
    for (const key of this.failedAway) this.failed.delete(key);
    this.failedAway.clear();
    return true;
  }

  /** RC16 fault 1: the columns within NETHER_RADIUS of the portal not loaded yet (no `isLoaded` known: none missing). */
  private ground(): { missing: number; of: number } {
    const at = this.portalAt;
    const w = this.d.world;
    if (!at || !w.isLoaded) return { missing: 0, of: 0 };
    return groundMissing((cx, cz) => w.isLoaded!(cx, cz), { x: at.x + 0.5, y: at.y, z: at.z + 0.5 }, NETHER_RADIUS);
  }

  /** RC16 fault 1: wait (GROUND_WAIT_TICKS at most) for the columns round the portal. */
  private async groundWait(t: number): Promise<void> {
    let g = this.ground();
    if (g.missing === 0) return;
    this.line = 'waiting for the ground round the portal to load';
    const t0 = this.now();
    for (let i = 0; i * GROUND_POLL < GROUND_WAIT_TICKS && g.missing > 0; i++) {
      await this.d.portal.loop.waitTicks(GROUND_POLL);
      if (t !== this.token || this.stayWhy) return;
      g = this.ground();
    }
    this.log.info(`nether trip: the ground round the portal ${g.missing ? `still lacks ${g.missing} of ${plural(g.of, 'chunk')}` : `loaded (${plural(g.of, 'chunk')})`} after ${Math.round((this.now() - t0) / 100) / 10} s`);
  }

  /**
   * One ore: walked to when a face of it is open (NQ1); a buried one, or one no walk reaches, dug to (Track NQ2: a
   * staircase straight at it from where the body stands, or from a walk near it first); then the blocks in the eye's line
   * to it and the ore itself, each a safe dig, with the piece in the hand at the ore's break.
   */
  private async mineOre(t: number, ore: OreCand): Promise<void> {
    let p = ore.p;
    const key = `${p.x},${p.y},${p.z}`;
    const tries = (this.tries.get(key) ?? 0) + 1;
    this.tries.set(key, tries);
    // (Track RF18, F1: judged from where the body stood when it picked the ore: the walks near it are the judging's own)
    this.pickedAway = !this.atPortal();
    if (tries > ORE_TRIES) return this.fail(p, `picked ${ORE_TRIES} times, never mined`, 0, true);
    this.line = `mining quartz at ${fmt(p)} (${this.stats.quartz} so far)`;
    let reached = false;
    if (ore.exposed) {
      const w = await this.d.mover.goto({ type: 'getToBlock', p }, { timeoutTicks: ORE_WALK_TICKS, maxWay: ORE_WAY });
      if (t !== this.token || this.stayWhy) return;
      if (!w.ok && !this.d.tunnel) return this.fail(p, `the walk: ${w.reason ?? 'failed'}`, VEIN_R);
      reached = w.ok;
    }
    if (!reached) {
      const r = await this.digTo(t, p);
      if (t !== this.token || this.stayWhy) return;
      if (!r.ok) return this.fail(p, r.why, r.vein, r.lava === true);
      p = r.ore;
      this.stats.buried++;
    }
    // the eye's line to the ore: a block in it dug first (the miner's sight digs)
    for (let i = 0; this.d.tunnel && i < SIGHT_DIGS; i++) {
      const me = this.d.portal.position();
      if (!me) break;
      const sight = lineOfSight((q) => this.d.world.blockAt(q), { x: me.x, y: me.y + EYE_HEIGHT, z: me.z }, p);
      if (sight.clear || !sight.blocker || (this.d.world.blockAt(sight.blocker)?.boxes.length ?? 0) === 0) break;
      const quartz = this.d.world.blockAt(sight.blocker)?.name === 'quartz_ore';
      const r = await this.safeDig(t, sight.blocker, quartz);
      if (t !== this.token) return;
      if (r.kind !== 'ok') return this.fail(p, `the block in the way at ${fmt(sight.blocker)}: ${r.why}`, r.kind === 'lava' ? LAVA_KEEP : 0, r.kind === 'lava');
      if (quartz) {
        this.stats.quartz++;
        await this.d.hand.afterOre?.();
      }
      if (this.halted(t)) return;
    }
    if (this.halted(t)) return;
    const r = await this.safeDig(t, p, true);
    if (t !== this.token) return;
    if (r.kind !== 'ok') return this.fail(p, r.kind === 'failed' ? `the dig: ${r.why}` : r.why, r.kind === 'lava' ? LAVA_KEEP : 0, r.kind === 'lava');
    this.stats.quartz++;
    await this.d.hand.afterOre?.();
    if (this.halted(t)) return;
    await this.d.collect();
  }

  /**
   * Track NQ2 rule 1: to a buried ore (or one no walk reached): the miner's direct tunnel (planTunnel, a 1-wide staircase
   * straight at it, every cell under the trip's dig rules) from where the body stands when it digs TUNNEL_MAX blocks at
   * most, else from a walk near the ore first. Ends in reach of the ore, or with another quartz as the next block (`ore`:
   * mined first).
   */
  private async digTo(t: number, ore: Vec3): Promise<{ ok: true; ore: Vec3 } | { ok: false; why: string; vein: number; lava?: boolean }> {
    const tw = this.tunnelWorld();
    if (!tw) return { ok: false, why: 'buried (no digging)', vein: 0 };
    let plan = this.planTo(tw, ore);
    // a plan that ends at another quartz the dig rules refuse is no way in (it was left instead, and the ore picked again)
    const endWhy = (x: TunnelPlan): string | undefined => (x.end === 'ore' && x.ore ? this.digWhy(x.ore) : undefined);
    const fits = (x: TunnelPlan | undefined): boolean => !!x?.ok && x.dug <= TUNNEL_MAX && !endWhy(x);
    const said = (x: TunnelPlan): string => {
      const end = endWhy(x);
      return end && x.ore ? `another quartz in the way at ${fmt(x.ore)}: ${end}` : `a tunnel of ${plural(x.dug, 'block')}`;
    };
    if (!fits(plan)) {
      const tried = [`from where I stood: ${!plan ? 'none' : plan.ok ? said(plan) : (plan.why ?? 'blocked')}`];
      let walked = false;
      for (const r of NEAR_ORE) {
        const w = await this.d.mover.goto({ type: 'near', p: ore, r }, { timeoutTicks: ORE_WALK_TICKS, maxWay: ORE_WAY });
        if (this.halted(t)) return { ok: false, why: 'interrupted', vein: 0 };
        if (!w.ok) {
          tried.push(`the walk within ${r}: ${w.reason ?? 'failed'}`);
          continue;
        }
        walked = true;
        plan = this.planTo(tw, ore);
        if (fits(plan)) break;
        tried.push(`within ${r}: ${!plan ? 'no place to dig from' : plan.ok ? said(plan) : `no way to dig to it: ${plan.why ?? 'blocked'}`}`);
      }
      // (no walk near it at all: the ores by it are left too, as an open ore's failed walk leaves them)
      if (!fits(plan)) return { ok: false, why: tried.join('; '), vein: walked ? 0 : VEIN_R };
    }
    if (!plan) return { ok: false, why: 'no place to dig from', vein: 0 };
    if (plan.dug > 0) this.line = `digging to quartz at ${fmt(ore)} (${plural(plan.dug, 'block')})`;
    const r = await this.runSteps(t, plan);
    if (r.kind !== 'ok') return { ok: false, why: r.why, vein: r.kind === 'lava' ? LAVA_KEEP : 0, ...(r.kind === 'lava' ? { lava: true } : {}) };
    return { ok: true, ore: plan.end === 'ore' && plan.ore ? plan.ore : ore };
  }

  /**
   * The tunnel plan from the body's feet to `ore` (undefined: no body). The feet cell is the one over the block stood on:
   * on soul sand (its top 0.875) or a slab the cell over it, not the block's own (a soul sand valley's stays).
   */
  private planTo(tw: TunnelWorld, ore: Vec3): TunnelPlan | undefined {
    const me = this.d.portal.position();
    if (!me) return undefined;
    const feet = { x: Math.floor(me.x), y: Math.floor(me.y + 0.5), z: Math.floor(me.z) };
    return planTunnel(tw, feet, { kind: 'ore', p: ore }, { mode: 'stairs', names: QUARTZ });
  }

  /**
   * The tunnel planner's view with the trip's dig rules on top of the navigator's (netherDigRule: no liquid on any face,
   * nothing above that could fall, nothing not loaded); undefined: no digging (the deps have no tunnel view).
   */
  private tunnelWorld(): TunnelWorld | undefined {
    const tw = this.d.tunnel;
    if (!tw) return undefined;
    const w = this.d.world;
    return {
      ...tw,
      breakRule: (q) => {
        const nav = tw.breakRule(q);
        if (nav === 'air') return nav;
        // (the planner says the cell itself: `soul_sand above it at <the cell>`, not the rule's own place as well)
        return (netherDigRule(w, q) ?? this.portalKeep(q))?.replace(/ at -?\d+ -?\d+ -?\d+$/, '') ?? nav;
      },
      cell: (q) => tw.cell(q),
      blockAt: (q) => tw.blockAt(q),
    };
  }

  /**
   * Track NQ2: the stay's own steps stop: an interrupt (the token), or the stay's end (`stayWhy`: a ghast or a blaze, the
   * bounds). The stay's end cancels the walk or dig under way only, and a dig to an ore went on after it: the near walk's
   * next radius, then the tunnel down and its steps (the final stays: a ghast aimed at 8 blocks, the bot dug on down two
   * steps into its fire and died there). A dig's own look at the opening still runs (safeDig: the token only), and so do
   * the climb's digs on the way back.
   */
  private halted(t: number): boolean {
    return t !== this.token || this.stayWhy !== undefined;
  }

  /**
   * Dig a planned tunnel step by step: each block a safe dig (its rules on the live world first, the opening looked at
   * after), and before each step in, the step's cells looked at again (stepRule: open and dry, a solid floor).
   */
  private async runSteps(t: number, plan: TunnelPlan): Promise<DigOutcome> {
    for (const st of plan.steps) {
      for (const c of st.dig) {
        if (this.halted(t)) return { kind: 'interrupted', why: 'interrupted' };
        const b = this.d.world.blockAt(c);
        if (b?.boxes.length === 0 && !isLiquid(b.name)) continue; // open already
        const r = await this.safeDig(t, c, false);
        if (r.kind !== 'ok') return r;
      }
      if (this.halted(t)) return { kind: 'interrupted', why: 'interrupted' };
      const why = stepRule(this.d.world, st.feet);
      if (why) return { kind: 'refused', why: `the step into ${fmt(st.feet)}: ${why}` };
      const g = await this.d.mover.goto({ type: 'block', p: st.feet }, { timeoutTicks: STEP_TICKS, allowBreak: false });
      if (this.halted(t)) return { kind: 'interrupted', why: 'interrupted' };
      if (!g.ok) return { kind: 'failed', why: `could not step into ${fmt(st.feet)}: ${g.reason ?? 'failed'}` };
      this.stats.steps++;
    }
    return { kind: 'ok', why: '' };
  }

  /** Track NQ2 rule 1: why the trip may not dig `c` now (netherDigRule, then the navigator's and the portal's rules). */
  private digWhy(c: Vec3): string | undefined {
    return netherDigRule(this.d.world, c) ?? this.navRule(c);
  }

  /**
   * Track NQ2 rules 1 and 3: one dig of the trip (a tunnel's block, a block in the eye's line, the ore): its rules on the
   * live world right before it (netherDigRule, the navigator's break rules), then the dig, then a look at the opening a
   * moment later: a liquid in it or beside it is closed at once with a block and the body steps back (`lava`).
   */
  private async safeDig(t: number, c: Vec3, ore: boolean): Promise<DigOutcome> {
    const why = this.digWhy(c);
    if (why) return { kind: 'refused', why };
    const r = await this.d.dig(c);
    if (t !== this.token) return { kind: 'interrupted', why: 'interrupted' };
    if (!r.ok) return { kind: 'failed', why: r.reason ?? 'failed' };
    if (!ore) this.stats.dug++;
    await this.d.portal.loop.waitTicks(LOOK_TICKS);
    if (t !== this.token) return { kind: 'interrupted', why: 'interrupted' };
    const wet = lavaOpened(this.d.world, c);
    if (!wet) return { kind: 'ok', why: '' };
    const what = (this.d.world.blockAt(wet)?.name ?? 'lava').replace('flowing_', '');
    await this.closeOpening(t, c, what);
    return { kind: 'lava', why: `the dig at ${fmt(c)} opened onto ${what} at ${fmt(wet)}` };
  }

  /**
   * The navigator's own break rules for `c` (protected, built, the base), when the deps have them; and the portal kept
   * (Track NQ2: its frame, its blocks, the floor in front of it: the way back).
   */
  private navRule(c: Vec3): string | undefined {
    const keep = this.portalKeep(c);
    if (keep) return keep;
    const r = this.d.tunnel?.breakRule(c);
    return r === undefined || r === 'air' ? undefined : r;
  }

  /** Track NQ2: why `c` is the portal's to keep (an obsidian or portal block, the floor in front of it), or undefined. */
  private portalKeep(c: Vec3): string | undefined {
    const n = this.d.world.blockAt(c)?.name ?? '';
    if (n === 'obsidian' || n === 'crying_obsidian' || n === 'portal') return `the portal's ${n} at ${fmt(c)}`;
    if (this.keepCells.has(`${c.x},${c.y},${c.z}`)) return `the floor in front of the portal at ${fmt(c)}`;
    return undefined;
  }

  /**
   * Track NQ2 rule 3: a dig opened onto lava (or any liquid): a block into the opening at once, then a step back along
   * the way the body came (the trail's newest point LAVA_BACK or more from the opening). Not closed: the stay ends.
   */
  private async closeOpening(t: number, c: Vec3, what: string): Promise<void> {
    this.stats.opened++;
    this.log.warn(`nether trip: the dig at ${fmt(c)} opened onto ${what}: closing it`);
    const placed: SkillResult = this.d.place ? await this.d.place(c).catch((e: unknown) => ({ ok: false, reason: e instanceof Error ? e.message : String(e) })) : { ok: false, reason: 'no block to place' };
    if (t !== this.token) return;
    if (placed.ok) this.stats.closed++;
    else this.stayWhy ??= `a dig opened onto ${what} at ${fmt(c)} and it could not be closed`;
    const me = this.d.portal.position() ?? this.d.world.self.pos;
    const back = this.trail.back(me).find((q) => Math.hypot(q.x - c.x, q.y - c.y, q.z - c.z) >= LAVA_BACK);
    if (back) await this.d.mover.goto({ type: 'near', p: back, r: 1 }, { timeoutTicks: HOP_TICKS, allowBreak: false });
    this.log.info(`nether trip: the opening at ${fmt(c)} ${placed.ok ? 'closed' : `not closed (${placed.reason ?? 'failed'})`}; stepped back${back ? ` to ${fmt(back)}` : ''}`);
  }

  /**
   * Track NQ2 rule 2: the way back up to the portal's level before the portal's walk (skills/mine/tunnel.ts climbTo: the
   * walk, a pillar of the throwaway blocks carried, a stair dug up, every dig a safe dig). What it took is said in the
   * trip's end line (`climbed by a pillar of 3 blocks`).
   */
  private async climb(t: number): Promise<void> {
    const at = this.portalAt;
    const me = this.d.portal.position();
    const tw = this.tunnelWorld();
    if (!at || !me || !tw) return;
    // (on the portal's level or above: the portal's own walk)
    if (Math.floor(me.y + 1e-6) >= at.y) return;
    const top = entryCells((p) => this.d.world.blockAt(p), at, (p) => feetIn(this.d.portal.grid, p), true)
      .map((e) => e.stand)
      .sort((a, b) => Math.hypot(a.x + 0.5 - me.x, a.y - me.y, a.z + 0.5 - me.z) - Math.hypot(b.x + 0.5 - me.x, b.y - me.y, b.z + 0.5 - me.z))[0];
    if (!top) return;
    this.line = 'climbing back to the portal';
    const io: ClimbIO = {
      dig: async (p) => {
        const r = await this.safeDig(t, p, false);
        return r.kind === 'ok' ? { ok: true } : { ok: false, reason: r.why };
      },
      breakRule: (p) => tw.breakRule(p),
      alive: () => t === this.token && !this.done,
      // (no walk of the climb digs: its stair's digs are the safe digs above; a pillar places)
      goto: (goal, o) => this.d.mover.goto(goal, { ...o, allowBreak: false }),
      position: () => this.d.portal.position(),
      waitTicks: (n) => this.d.portal.loop.waitTicks(n),
      throwaways: () => this.d.throwaways?.() ?? 0,
      pillarFirst: true,
    };
    const r = await climbTo(io, tw, top, { log: (m: string) => this.log.info(`nether trip: the climb: ${m}`) });
    if (t !== this.token) return;
    if (r.placed > 0) this.climbHow = `climbed by a pillar of ${plural(r.placed, 'block')}`;
    else if (r.dug > 0) this.climbHow = `climbed by a stair of ${plural(r.dug, 'block')} dug`;
    this.log.info(`nether trip: the climb to the portal at ${fmt(top)}: ${r.ok ? 'up' : `not up (${r.reason ?? 'failed'})`}${r.placed ? `, ${plural(r.placed, 'block')} placed` : ''}${r.dug ? `, ${plural(r.dug, 'block')} dug` : ''}`);
  }

  /**
   * Track NQ2: the arrival portal has no cell to step in from (the way back, and the step off it before): a throwaway
   * block into the first floor cell in front of it that takes one (frontFloors, at most 4 tried); true when one did.
   */
  private async frontFloor(t: number): Promise<boolean> {
    const at = this.portalAt;
    if (!at || !this.d.place || this.d.world.self.dimension !== NETHER) return false;
    for (const p of frontFloors((q) => this.d.world.blockAt(q), at).slice(0, 4)) {
      const r: SkillResult = await this.d.place(p).catch((e: unknown) => ({ ok: false, reason: e instanceof Error ? e.message : String(e) }));
      if (t !== this.token) return false;
      this.log.info(`nether trip: a block in front of the portal at ${fmt(p)}: ${r.ok ? 'placed' : (r.reason ?? 'failed')}`);
      if (r.ok) return (this.frontPlaced = true);
    }
    return false;
  }

  /**
   * Track NQ2 rule 2: the deepest drop a walk of the stay may take now (the planner's costs while the trip is in the
   * Nether, chat/commands-nether-trip.ts): dropAllowance of the throwaway blocks carried and the feet's depth under the
   * portal; 1 before the arrival or without the blocks' count.
   */
  dropAllowance(): number {
    const at = this.portalAt;
    const me = this.d.portal.position();
    if (!at || !me || !this.d.throwaways || this.d.world.self.dimension !== NETHER) return 1;
    return dropAllowance({ throwaways: this.d.throwaways(), depth: at.y - Math.floor(me.y + 1e-6) });
  }

  /**
   * RC16 fault 5: Mending items parked at home (`sign` -1) or fetched back (+1) leave the uses counted before the trip
   * (`uses0`) as if they had never been carried: the uses gained are the piece's, never another of its kind's.
   */
  private countAway(ids: readonly StackId[], sign: 1 | -1): void {
    for (const id of ids) {
      if (!hasMending(id)) continue;
      const left = Math.max(0, (maxDurability(id.name) ?? 0) - (id.damage ?? 0));
      this.uses0.set(id.name, (this.uses0.get(id.name) ?? 0) + sign * left);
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
   * Track RF19: the items parked taken back out of the chests at home (in the overworld, with a fetch), the note settled
   * by the very items carried again; what did not come stays on it (the return chore takes it back). False when the
   * job lost the body meanwhile (a pause: the step runs again on the resume, for what is still owed).
   */
  private async takeBack(t: number): Promise<boolean> {
    if (!this.parked || !this.d.fetch || this.parkedIds.length === 0 || this.d.world.self.dimension !== OVERWORLD) return true;
    // Track RF21: out of the chests' reach (an end on the walk to the portal), back into it first
    const home = this.homeAt ?? this.d.home?.();
    if (home && this.d.homeIn && !this.d.homeIn()) {
      const me = this.d.portal.position() ?? this.d.world.self.pos;
      this.line = 'walking home for the elytra';
      this.log.info(`nether trip: walking home for ${owedWords(this.parkedIds)} (${plural(Math.round(Math.hypot(me.x - home.x - 0.5, me.z - home.z - 0.5)), 'block')}: the chests are out of reach)`);
      const r = await this.d.mover.goto({ type: 'near', p: home, r: 3 }, { timeoutTicks: HOME_TICKS });
      if (t !== this.token) return false;
      if (!r.ok && !this.d.homeIn()) this.log.info(`nether trip: the walk home ended short (${r.reason ?? 'failed'})`);
    }
    this.line = 'taking the elytra back';
    const ids = [...this.parkedIds];
    const got = await this.d.fetch(ids);
    const n = Math.min(ids.length, typeof got === 'number' ? got : got ? ids.length : 0);
    this.countAway(ids.slice(0, n), 1); // (the items back: their uses count as before the trip)
    this.parkedIds = ids.slice(n);
    this.d.owed?.settle(carriedOwed(ids, this.have()));
    const all = ids.length;
    this.log.info(`nether trip: ${n >= all ? `the ${all === 1 ? 'elytra' : `${all} elytra`} taken back out of the chests at home` : `${n} of ${plural(all, 'elytra', 'elytra')} taken back (the rest is in the chests at home: taken back when I am home)`}`);
    return t === this.token;
  }

  /** Track RF19: an end with the body in the overworld and still the job's: the items parked taken back first. */
  private async endBack(t: number, ok: boolean, why: string, o: { refused?: boolean } = {}): Promise<void> {
    if (!(await this.takeBack(t))) return;
    await this.end(ok, why, o);
  }

  /**
   * End the trip as soon as it can (the mend job's bound, `!mend stop`): before the crossing it ends there; in the Nether
   * the stay ends and the bot comes back through the portal. Track RF20 (F6): before the crossing the walk to the portal
   * (the crossing's `find` and `walk`) is stopped at once, and the trip ends there, the elytra it parked taken back first
   * (RC20: `!mend stop` came 1 s after the park, the reply said `coming back`, and the trip walked 188.7 blocks, crossed
   * and only then came back). A body already stepping into the portal or waiting in it crosses and comes back at once.
   * Returns `before` when the trip ends before the crossing, `back` when it comes back from the Nether, undefined when it
   * is over already.
   */
  wrapUp(why: string): 'before' | 'back' | undefined {
    if (this.done) return undefined;
    this.stayWhy ??= why;
    this.wrapped ??= why;
    if (this.phase === 'stay' && this.controlled) this.d.cancel();
    if (!this.beforeCrossing()) return 'back';
    const c = this.crossing;
    if (c && !c.done && c.target === NETHER) c.stop('stopped');
    return 'before';
  }

  /** Track RF20 (F6): the trip has not crossed yet and will not now (no step into the portal under way). */
  private beforeCrossing(): boolean {
    if (this.d.world.self.dimension !== OVERWORLD) return false;
    if (this.phase === 'start' || this.phase === 'stow' || this.phase === 'gold') return true;
    if (this.phase !== 'there') return false;
    const c = this.crossing;
    return !c || c.done || c.target !== NETHER || c.phase === 'find' || c.phase === 'walk';
  }

  /**
   * Leave ore `p` (and the ores within `vein` of it). Track RF18 (F1): unless `own` (the ore's own cause: picked
   * ORE_TRIES times, a dig by it opened onto lava), an ore picked while the body stood away from the portal's area is
   * left for where the body stood (`failedAway`): judged again from the portal's area before the portal is called mined
   * out. (Picked from the portal's area, the walks near it and the tunnels from them were that judging.)
   */
  private fail(p: Vec3, why: string, vein = 0, own = false): void {
    const away = !own && this.pickedAway;
    const leave = (key: string): void => {
      this.failed.add(key);
      if (away) this.failedAway.add(key);
      else this.failedAway.delete(key);
    };
    leave(`${p.x},${p.y},${p.z}`);
    this.stats.failedOres++;
    let more = 0;
    if (vein > 0) {
      for (const q of this.d.world.find((b, q) => b.name === 'quartz_ore' && !this.failed.has(`${q.x},${q.y},${q.z}`), { origin: p, radius: vein + 1, max: 64 })) {
        if (Math.max(Math.abs(q.x - p.x), Math.abs(q.y - p.y), Math.abs(q.z - p.z)) > vein) continue;
        leave(`${q.x},${q.y},${q.z}`);
        more++;
      }
    }
    this.log.info(`nether trip: quartz at ${fmt(p)} left${more ? ` with ${plural(more, 'ore')} by it` : ''} (${why})`);
  }

  /**
   * The next quartz ore within NETHER_RADIUS of the portal that is safe to dig (no lava beside it or two above it,
   * nothing above it that falls; Track NQ2: netherDigRule, no liquid at all on its faces) and away from a fortress or a
   * bastion: an ore with an open face (a walk reaches it without digging) and, with the tunnel view (Track NQ2), a
   * buried one too, priced BURIED_EXTRA blocks farther; the nearest the body first.
   */
  private nextOre(): OreCand | undefined {
    const at = this.portalAt;
    const me = this.d.portal.position();
    if (!at || !me) return undefined;
    const w = this.d.world;
    const dig = !!this.d.tunnel;
    const open = (p: Vec3): boolean => isExposed((q) => w.blockAt(q), p);
    // (an ore with an open face: a walk reaches it without digging, as the mend's ore step; NQ2: a buried one is dug to)
    const found = w.find((b, p) => b.name === 'quartz_ore' && !this.failed.has(`${p.x},${p.y},${p.z}`) && (dig || open(p)), { origin: at, radius: NETHER_RADIUS, max: 512 });
    const built = this.structureBlocks(at);
    let best: (OreCand & { score: number }) | undefined;
    for (const p of found) {
      if (this.oreKept(p, built)) continue;
      const exposed = open(p);
      const score = Math.hypot(p.x + 0.5 - me.x, p.y - me.y, p.z + 0.5 - me.z) + (exposed ? 0 : BURIED_EXTRA);
      if (!best || score < best.score) best = { p, exposed, score };
    }
    return best ? { p: best.p, exposed: best.exposed } : undefined;
  }

  /** The blocks of a fortress or a bastion within reach of the ores round the portal (their mobs: blazes, wither skeletons, brutes). */
  private structureBlocks(at: Vec3): Vec3[] {
    return this.d.world.find((b) => STRUCTURE_BLOCKS.has(b.name), { origin: at, radius: NETHER_RADIUS + STRUCTURE_KEEP, max: 64 });
  }

  /**
   * Why ore `p` is left (undefined: it is mined): lava on a face or two above, a block above that falls, by a structure,
   * and with digging on the dig rule (netherDigRule) on the ore itself, without its cell.
   */
  private oreKept(p: Vec3, built: readonly Vec3[]): string | undefined {
    const w = this.d.world;
    const name = (q: Vec3): string => w.blockAt(q)?.name ?? '';
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0, 2, 0]] as const) if (LAVA.has(name({ x: p.x + dx, y: p.y + dy, z: p.z + dz }))) return 'lava by it';
    if (FALLING.has(name({ x: p.x, y: p.y + 1, z: p.z }))) return 'a falling block above it';
    if (built.some((q) => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) < STRUCTURE_KEEP)) return 'by a fortress or a bastion';
    return this.d.tunnel ? netherDigRule(w, p)?.replace(/ at -?\d+ -?\d+ -?\d+$/, '') : undefined;
  }

  /** A log line when no ore is left: the quartz within the radius by what left each (the Realm's and the tests' why). */
  private oreSkips(): string {
    const at = this.portalAt;
    if (!at) return 'no portal';
    const w = this.d.world;
    const all = w.find((b) => b.name === 'quartz_ore', { origin: at, radius: NETHER_RADIUS, max: 4096 });
    const built = this.structureBlocks(at);
    const n = new Map<string, number>();
    for (const p of all) {
      const buried = !this.d.tunnel && !isExposed((q) => w.blockAt(q), p);
      const key = `${p.x},${p.y},${p.z}`;
      // (Track RF18, F1: those left for where the body stood, away from the portal, apart)
      const why = this.failedAway.has(key) ? 'left from away from the portal' : this.failed.has(key) ? 'failed or left' : buried ? 'buried (no digging)' : (this.oreKept(p, built) ?? 'none');
      n.set(why, (n.get(why) ?? 0) + 1);
    }
    return `${plural(all.length, 'quartz ore')} within ${NETHER_RADIUS}${n.size ? `: ${[...n].map(([k, v]) => `${v} ${k}`).join(', ')}` : ''}`;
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

  /**
   * Track RF20 (W2): the job's result from its report (the trip's quiet end line is `nethertrip: <state>: <why>`): done
   * with the report's words; a stop by the manager as every stopped job (cancelled: the stop's reply says it), except that
   * one which leaves items parked at home says so (RC20: `nethertrip: failed: failed (dug 0)` after `!stop`, the elytra
   * left in the chests said nowhere in the game); an end asked for by wrapUp before the crossing as a stop; a refusal or
   * a failure with the report's words.
   */
  private outcomeOf(r: NetherTripReport): JobResult {
    const words = r.line.replace(/^mend nether: /, '');
    const owed = this.owedLine();
    const reason = this.stopReason;
    if (reason) {
      const s = stopped(reason, {}, stopWhyOf(this));
      if (!owed) return s;
      // (a cancelled job is said by nobody: one that leaves the elytra at home is said, with what stays there)
      return s.state === 'cancelled' ? failed(`${s.why ?? 'stopped'}${owed}`, s.by ? { by: s.by } : {}) : { ...s, why: `${s.why ?? 'stopped'}${owed}` };
    }
    if (r.ok) return done(words);
    if (r.refused && this.wrapped && r.back === 'never left' && !owed) return { state: 'cancelled', why: words };
    return failed(words);
  }

  private report(ok: boolean, why: string, extra = ''): NetherTripReport {
    // RC16 fault 5: the piece's own uses (an elytra parked or fetched is no gain or loss of the trip's)
    const gained = usesGained(this.uses0, usesBy(this.d.pieces()));
    const uses = this.piece ? (gained.get(this.piece) ?? 0) : 0;
    const xp = this.d.xp?.();
    const bar = xp !== undefined && this.xp0 !== undefined ? Math.max(0, Math.round(xp - this.xp0)) : 0;
    const all = [...gained.values()].reduce((a, n) => a + n, 0);
    const ms = this.now() - this.startedAt;
    // (Track RF18, F4: every piece's uses, the piece first: one count with the mend job's step line)
    const words = usesWords(gained, this.piece);
    const parts = [
      words,
      this.stats.quartz ? `${this.stats.quartz} quartz${this.stats.buried ? ` (${this.stats.buried} dug to)` : ''}` : undefined,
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
      usesAll: all,
      usesLine: words ?? '+0 uses',
      quartz: this.stats.quartz,
      bar,
      picked: all / USES_PER_XP + bar,
      piece: uses / USES_PER_XP,
      minedOut: this.minedOut,
      ...(this.unreached ? { unreached: true } : {}),
      dug: this.stats.dug,
      buried: this.stats.buried,
      lava: { opened: this.stats.opened, closed: this.stats.closed },
      ...(this.climbHow ? { climb: this.climbHow } : {}),
      ...(this.frontPlaced ? { front: true } : {}),
      ms,
      stayMs: this.stayMs,
      ...(this.backHow ? { back: this.backHow } : {}),
      ...(this.arrivalWhy ? { arrival: this.arrivalWhy } : {}),
      ...(this.parkedIds.length ? { owed: this.parkedIds.length, left: this.owedLine().slice(2) } : {}),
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
    const r = this.report(ok, why, `${o.inNether ? where : ''}${this.owedLine()}`);
    if (o.refused) {
      r.refused = true;
      // (Track RF20, F6: a trip asked to end before it crossed says so, not its why alone)
      r.line = `mend nether: ${this.wrapped && this.backHow === 'never left' ? `ended before the crossing: ${why}` : why}${this.owedLine()}`;
    }
    if (o.inNether) r.inNether = true;
    this.d.portal.loop.release();
    this.finish();
    this.resolve(r);
  }
}
