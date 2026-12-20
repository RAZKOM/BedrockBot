// Farming loop (docs/farming.md), the sibling of GatherWoodTask (tasks/gatherWood.ts):
//
//   scan      farmland within `radius` of the centre; the cell above each is mature / growing / empty
//   work      harvest mature crops, replant empty farmland with the matching seed, bone meal growing
//             crops (when `useBoneMeal()` and bone meal is carried)
//   stand     pick the standing cell that reaches the most work (dig and click reach), preferring
//             cells that are not farmland; refuse a route with a drop onto farmland (trampling)
//   act       at the cell: harvest (dig, 1 tick) each mature crop in reach, bone meal growing ones
//             until mature then harvest them, let the drops next to the body be picked up, plant the
//             empty cells in reach, collect the drops, plant the rest
//   pause     pause() (the process manager pre-empts `!farm`) cancels the running skill and holds the
//             loop; resume() goes on with a fresh scan
//
// Planting never races a pickup (measured on BDS 1.26.60.6, docs/farming.md): the click
// carries the held stack (count, stack id); when the server merges a picked-up seed into that stack
// after the client built the click but before it processes it, it refuses the click (`rejected`:
// update_block with the old block, then a full inventory resync). Harvest drops are picked up about
// 10 ticks after they spawn, so the farmer harvests everything in reach first and waits (at most
// SETTLE_TICKS) while a drop of the seed lies within pickup range before each planting.
//   deposit   inventory full -> walk to the chest, deposit crops and surplus seeds, come back
//   wait      nothing to do -> re-scan every `waitTicks` (1200) until stop()
//
// Trampling (measured on BDS 1.26.60.6, docs/farming.md): walking over farmland never tramples it;
// falls of 0.75 blocks or less never did, 0.9 to 1.25 sometimes, 1.5 and more always; a jump in
// place on farmland (fall 1.25) trampled 4 of 6 times. The planner has no hook for a per-cell rule,
// so the farmer (1) never plans to jump while standing on farmland, (2) prefers standing cells off
// the farmland, and (3) checks the planned route (`plan`) and refuses one whose drop lands on farmland.
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, ContainerView, ItemStack, Vec3 } from '../../world/types.ts';
import { floorLevel, itemLevel, LevelWays, type CollectOptions, type CollectResult } from '../collect/collect.ts';
import type { DepositResult, OpenResult } from '../container/chest.ts';
import type { DigOptions, DigResult, ManyBreakOptions, ManyBreakResult } from '../dig/digger.ts';
import { EYE_HEIGHT, serverReachDistance } from '../dig/look.ts';
import type { NavGoal } from '../nav/goals.ts';
import { jumpLandingFall } from '../nav/astar.ts'; // Track PF2: a jump up a terrace
import { nearBlockBound, nearWalkWhy, nearWay } from '../nav/nearway.ts';
import type { ManyOptions, ManyResult, PlaceOptions, PlaceResult } from '../place/place.ts';
import { closestDistance, cornerDistance, SERVER_CLICK_REACH } from '../place/place.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import type { ClickResult } from './click.ts';
import type { TagLike } from '../../chat/levels.ts';
import type { TripJob, TripResult } from '../home/trip.ts';
import type { OtherTrample, TrampleOutcome } from './trample.ts';
import { FarmlandMemory, type FarmlandRecord } from '../../world/cache/farmland.ts'; // Track RF45
import { BONE_MEAL, CROPS, FARMLAND, FARM_ITEMS, SEEDS, cropOf, fieldCell, posKey, scanField, type CropDef, type FieldCell, type FieldScan } from './crops.ts';
import { aboutText, emptyField, FIELD_MAX, FIELD_RANGE, floodField, planRoute, routeSeconds, type ColumnKind, type Field, type RoutePlan, type StandOption } from './route.ts';
import { cutWords, plural, wireSize } from '../../chat/style.ts';
import { ExtraCrops, extraDone, extraLine, kindCounts, EXTRA_CROPS, type ExtraKind } from './extra.ts';
import { heldBack, type UnloadSlot } from '../home/unloader.ts';
import { chestNeighbours, chestPairOf } from '../home/discovery.ts';
import { chestMachine, machineWords } from '../container/machine.ts'; // Track RF59: never a machine's chest

export type FarmState = 'idle' | 'done' | 'scan' | 'walk' | 'harvest' | 'bonemeal' | 'till' | 'plant' | 'collect' | 'to_chest' | 'deposit' | 'waiting' | 'full' | 'paused' | 'stopped' | 'failed';

export interface FarmOptions {
  /** Centre of the field (feet position or block). */
  center: Vec3;
  /** Farmland within this many blocks (x and z) of the centre. Default 8. */
  radius?: number;
  /** Chest for the harvest; default the nearest chest within radius + 16 of the centre. */
  chest?: Vec3;
  /** Deposit when fewer than this many inventory slots are free. Default 2. */
  minFreeSlots?: number;
  /** Ticks between two scans when there is nothing to do. Default 1200. */
  waitTicks?: number;
  /** Bone meal clicks per crop at most. Default 8. */
  maxBoneMealPerCrop?: number;
  /** Planning margin on the reaches (the body stops up to 0.3 off the cell centre). Default 0.35. */
  reachMargin?: number;
  /** A cell whose harvest / plant failed this often is left alone until the next wait. Default 3. */
  cellAttempts?: number;
  /** Stop after this many rounds (tests); default unlimited. */
  maxRounds?: number;
  /**
   * Follow the field (`!farm`; docs/dev/farming.md "Following the field"): every round scans around the start, around
   * where the bot worked and around farmland found at the edge of a scan, so a field longer than the radius is
   * worked as the bot walks along it; empty farmland with no known crop gets the seed carried most; and the job
   * ends `done` when nothing is ready to harvest or plant (instead of waiting for crops to grow). Default off:
   * the old wait-and-rescan around `center` (`!farm r wait`).
   */
  follow?: boolean;
  /** Following: no scan centre farther than this from `center`. Default FARM_FOLLOW_RANGE (64). */
  maxRange?: number;
  /**
   * decision 0142: tell the owner what the farm does (chat): what it found, a deposit before the work, a
   * move to another field, a seed taken back, a walk refused. Default none (the farm chore and `!farm new` stay quiet).
   */
  say?: (msg: string, tag?: TagLike) => void;
  /**
   * out of a seed with empty farmland left, take that seed back from the farm's chest, else from the home
   * chests (FarmDeps.takeHome), as much as the empty cells want and the room allows. `!farm` sets it. Default false.
   */
  refill?: boolean;
  /**
   * with `follow`, find the whole field first (floodField: everything joined to the farmland within the
   * radius) and work it along one planned route (planRoute: stands in a serpentine sweep) instead of the greedy best
   * stand each round. `!farm` sets it (setting farmRoute). Default false (the farm chore, `!farm new`, `wait`).
   */
  route?: boolean;
  /**
   * Track RF13: at the end of a run done (nothing left to harvest or plant), the seeds the field does not need any more
   * (seedStacks' surplus; the largest stack of each stays) go into the field's chest, not home with the next chore.
   * `!farm` sets it; a `!get` of a crop clears it (the crop asked for stays carried). Default false.
   */
  stash?: boolean;
  /**
   * Track RF46: what becomes of seeds the end's stash could not store (the tail of its line): `walk` the bot walks home
   * with them (the caller's walk, FarmTask.unstashed), `chore` the bot is in the home area (the home chore stores them),
   * `far` home is past the trip's cap; undefined: no home (nothing said).
   */
  afterStash?: () => 'walk' | 'chore' | 'far' | undefined;
  /**
   * Track FD1 (skills/farm/extra.ts): once the field has nothing left to do, the other crops near it (melons, pumpkins,
   * sugar cane, sweet berries, cocoa, nether wart) are harvested and kept up. Default true.
   */
  extra?: boolean;
  /** Track FD1: that crop only (`!farm melon`, a `!get` of it): the farmland is left as it is, the pass takes that kind. */
  only?: ExtraKind;
}

/**
 * Track FD1: the unload chore's rules the farm's deposit keeps to (settings autoUnload, foodReserve, seedReserve,
 * fireworksKeep, milkKeep; skills/home/unloader.ts heldBack). With `autoUnload` off the harvest stays carried unless the
 * inventory is full; the food and seeds the unload would keep are never stored.
 */
export interface FarmKeepRules {
  autoUnload: boolean;
  foodReserve?: number;
  seedReserve?: number;
  fireworksKeep?: number;
  milkKeep?: number;
}

/** Track PF1 (F3): the chests near the field (or the body) a deposit chooses from, nearest first. */
export const CHEST_CHOICES = 8;

/** Track RF59: a walk to a chest cut by a fight is walked again after it this many times (then the caller hears `cut`). */
export const CHEST_WALK_CUTS = 1;

/**
 * Track RF55 (Realm check 51): the wall time (ms) the chest choice may spend planning the walks to its candidates
 * (findChest): those not planned by then count after the planned ones, by the straight line.
 */
export const CHEST_WEIGH_MS = 1000;

/**
 * Track RF46: a remembered container counts as near the field within this many blocks across of the farmland the run saw
 * (its bounding box), and within FIELD_CHEST_DY up or down of it.
 */
export const FIELD_CHEST_NEAR = 16;
export const FIELD_CHEST_DY = 16;

/** Track RF46: what the end's stash reads of a remembered container (world/cache/chests.ts ChestRecord). */
export interface FarmChestRecord {
  x: number;
  y: number;
  z: number;
  kind: string;
  /** window size when read (0: never opened). */
  size: number;
  free: number;
  contents: Readonly<Record<string, number>>;
  room: Readonly<Record<string, number>>;
  /** Track RF54: wall-clock ms of the read (world/cache/chests.ts ChestRecord.readAt). */
  readAt?: number;
}

/** Track RF54: `ms` as hours past one, else minutes (`3 h`, `40 min`). */
function hoursText(ms: number): string {
  return ms >= 3600_000 ? `${Math.round(ms / 3600_000)} h` : `${Math.max(1, Math.round(ms / 60_000))} min`;
}

/** Track RF54: the remembered container has room for one of `items` (an unread one, size 0, may). */
export function chestHasRoom(c: Pick<FarmChestRecord, 'size' | 'free' | 'room'>, items: readonly string[]): boolean {
  return c.size === 0 || c.free > 0 || items.some((k) => (c.room[k] ?? 0) > 0);
}

/** Track RF46: `chest 350 66 -31` / `double chest 350 66 -31` (the unload's container names): the position. */
export function containerAt(name: string): Vec3 | undefined {
  const m = /(-?\d+) (-?\d+) (-?\d+)\s*$/.exec(name);
  return m ? { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) } : undefined;
}

/** Following the field: scan centres at most this far from the start, and at most this many of them. */
export const FARM_FOLLOW_RANGE = 64;
export const FARM_FOLLOW_AREAS = 128;

export interface FarmStats {
  startedAt: number | undefined;
  finishedAt: number | undefined;
  rounds: number;
  harvested: number;
  harvestedByCrop: Record<string, number>;
  planted: number;
  /** Trampled farmland (dirt) re-tilled with a hoe. */
  tilled: number;
  /**
   * Track RF43: of those, by what turned them to dirt as the farmland watch saw it (OtherTrample's cause: `mob`,
   * `dried`, `self`, `unseen`), and those found after the end check (lateLook).
   */
  tilledBy: Record<string, number>;
  tilledLate: number;
  /** Track RF44, RF45: farmland lost since an earlier run (the farmland record) tilled this run (not counted in `tilled`). */
  holes: number;
  boneMealUsed: number;
  boneMealGrown: number;
  stands: number;
  standFailures: number;
  /** Candidate standing cells refused because their route dropped onto farmland. */
  trampleRoutesRefused: number;
  /**
   * Track RF37: walks refused because their only way within the bound drops onto farmland (a terraced field with no path
   * or steps down): the cells they were for are left and said in the end line.
   */
  dropWays: number;
  /**
   * Track RF38: steps down a terrace onto farmland the farm took (the only way to a stand or the chest; the landing
   * harvested first and, if trampled, tilled and planted again), of them trampled, and of those left (no hoe or seed).
   */
  landings: number;
  landingsTrampled: number;
  landingsLeft: number;
  collectRounds: number;
  /** walks through the cells that cover the drops (sweepDrops). */
  sweeps: number;
  collected: Record<string, number>;
  trips: number;
  deposited: Record<string, number>;
  waits: number;
  failures: number;
  /** Bot ticks per harvest dig (from the dig result). */
  harvestTicks: number[];
  /** Bot ticks per planting (call to the block update). */
  plantTicks: number[];
  /** Plantings retried once after a `rejected` answer (Track RF48: and a batch's cells not clicked after one). */
  plantRetries: number;
  /** `rejected` answers to plantings (first tries and retries). */
  plantRejected: number;
  /** Track RF48: batch plantings not clicked after a refusal in the same batch (ManyOptions.haltOnReject). */
  plantHalted: number;
  /** Track RF48: plantings refused or not clicked in a batch that the batch right after planted from the same stand. */
  plantAgain: number;
  /** ticks waited for drops next to the body to be picked up before a planting. */
  settleTicks: number;
  /** Track RF44: ticks the farm's hand waited for a bite to end (FarmDeps.eating). */
  biteTicks: number;
  /** times the loop was paused (pre-empted) and resumed. */
  pauses: number;
  /** stands refused because no walk reached them within their bound without digging (plan or goto). */
  walksRefused: number;
  /** stands below the farmland they serve (a hole in the field) taken (no other stand reached the cells). */
  sunkStands: number;
  /** Track RF51: route stands with no walk within the cheap bound walked to as another stand that reaches their cells. */
  otherStands: number;
  /** walks to another field (a farmland not joined to the one worked before). */
  fieldMoves: number;
  /** the route: passes planned, stands planned in all, the planned walk (blocks of the ways walked to stands). */
  routePasses: number;
  routeStands: number;
  walked: number;
  /** seeds taken back by name (the farm's chest and the home chests) and the trips for it. */
  taken: Record<string, number>;
  takeTrips: number;
}

/** The skills the farmer uses (BotSkills satisfies it). */
export interface FarmSkills {
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  dig(p: Vec3, opts?: DigOptions): Promise<DigResult>;
  place(p: Vec3, opts?: PlaceOptions): Promise<PlaceResult>;
  collect(radius: number, timeoutTicks: number, opts?: CollectOptions): Promise<CollectResult>;
  /** ripe crops several a tick (BotSkills.breakMany); without it each crop is dug on its own. */
  breakMany?(cells: readonly Vec3[], opts?: ManyBreakOptions): Promise<ManyBreakResult>;
  /** plantings several a tick (BotSkills.placeMany); without it each cell is planted on its own. */
  placeMany?(cells: readonly Vec3[], opts: ManyOptions): Promise<ManyResult>;
  open(p: Vec3): Promise<OpenResult>;
  deposit(view: ContainerView, filter: (i: ItemStack) => boolean): Promise<DepositResult>;
  /** Track RF44: exact counts of inventory slots into the open window (the run's end stores its surplus to the item). */
  depositSlots?(view: ContainerView, moves: readonly { slot: number; count: number; name?: string }[]): Promise<DepositResult>;
  closeContainer(view: ContainerView | number): Promise<boolean>;
  cancel(): void;
}

/** A planned route, for the trampling check (Navigator.plan). */
export interface FarmPlan {
  status: 'found' | 'partial' | 'none';
  path: readonly { x: number; y: number; z: number; feet: number; move: string }[];
  /** the way's cost in blocks of flat sprinting (its ticks over TICKS.sprint); unknown: the straight distance counts. */
  blocks?: number;
}

/** what a plan is asked for: from another cell than the body's (the way out of a stand), within a bound. */
export interface FarmPlanOptions {
  /** Feet position to plan from (default the body). */
  from?: Vec3;
  /** The walk is worth at most this many blocks (GotoOptions.maxWay): no search past it. */
  maxWay?: number;
  /**
   * Track RF37: the farmland rule lifted (falls onto farmland allowed, priced: Track RF38): to find the step down a
   * terrace when every way drops onto farmland (`dropDown`: the landing prepared), or say why a walk has no way.
   */
  drops?: boolean;
}

export interface FarmDeps {
  skills: FarmSkills;
  /**
   * Plan only (Navigator.plan, farmland drops avoided, nothing dug); enables the trampling check and the
   * walk's cost in the stand choice. Only `found` counts: a partial plan (cut by its bound, or by unloaded world) is no way.
   */
  plan?: (goal: NavGoal, o?: FarmPlanOptions) => FarmPlan | undefined;
  /** move `count` of window slot `slot` of an open container into the inventory (ChestSkill.take). */
  take?: (view: ContainerView, slot: number, count: number) => Promise<{ ok: boolean; moved: number; reason?: string }>;
  /**
   * take these items out of the home chests (HomeLogistics.takeLoose), leaving `keepFree` slots free; what
   * came and why not more. Undefined: no home logistics.
   */
  takeHome?: (want: Readonly<Record<string, number>>, cancelled: () => boolean, keepFree: number) => Promise<{ taken: Record<string, number>; reason?: string }>;
  /**
   * Full with no chest near the field: a trip home to unload and back (skills/home/trip.ts); undefined (no home
   * logistics): the farm waits as before. The walk back is the farm's own (it plans from where the bot stands).
   */
  tripHome?: (job: TripJob) => Promise<TripResult> | undefined;
  /**
   * Track RF46: the containers the home logistics remember (world/cache/chests.ts ChestMemory): the end's stash takes one
   * near the field when no chest is in view near the start (on the Realm the field's own chests stood 26 to 30 off).
   */
  chests?: () => { near(origin: Vec3, radius: number): readonly FarmChestRecord[] } | undefined;
  /** the surface block of column (x, z) as the world cache remembers it (a column not loaded), for the field's fill. */
  surfaceAt?: (x: number, z: number) => { name: string; y: number } | undefined;
  /** Feet height when the body can stand in cell (x, y, z), NaN when not, undefined when unknown (NavGrid.stand). */
  stand: (x: number, y: number, z: number) => number | undefined;
  world: {
    blockAt(p: Vec3): BlockInfo | undefined;
    find(pred: (b: BlockInfo, p: Vec3) => boolean, o: { origin: Vec3; radius: number; max: number; class?: 'chest' }): Vec3[];
    readonly inventory: { readonly slots: readonly (ItemStack | null)[]; freeSlots(): number[]; count(name: string): number };
    /** Item drops (entity tracker), for "is anything left to collect". */
    readonly entities?: ReadonlyMap<bigint, { type: string; pos: Vec3; item?: ItemStack }>;
    /** Track RF57: a chest's block entity (its pairx/pairz: the other half of a double chest, RF54's chestPairOf). */
    blockEntityAt?(p: Vec3): Record<string, unknown> | undefined;
  };
  /** Bone meal / berry clicks (skills/farm/click.ts); `avoid`: items a null (any) hand must not hold (bone meal on a bush). */
  click: (p: Vec3, item: string | null, opts?: { avoid?: readonly string[] }) => Promise<ClickResult>;
  /** Cancel a running click (stop()). */
  cancelClick?: () => void;
  /** Feet position when known. */
  position: () => Vec3 | undefined;
  /** The bot can act (spawned, input loop ready, alive). */
  ready: () => boolean;
  waitTicks: (n: number) => Promise<void>;
  /** Setting `useBoneMeal` (default true); read on every round (the settings can drive it). */
  useBoneMeal?: () => boolean;
  /** Track FD1: the unload chore's rules (read at each deposit); undefined: none kept back, the end's stash allowed (tests). */
  keepRules?: () => FarmKeepRules;
  /**
   * Track RF38: the farmland watch (skills/farm/trample.ts) a landing down a terrace waits for: `expect` names the seed
   * of a cell harvested before the landing, `settle` says what became of it (tilled and planted again if trampled).
   * Undefined: a trampled cell is tilled with the field's other trampled cells.
   */
  landing?: {
    expect(soil: Vec3, seed: string): void;
    settle(soil: Vec3, since: number, ticks?: number): Promise<'kept' | 'planted' | 'tilled' | 'left' | 'failed'>;
    /** Track RF40: where the body touched down since tick `since`, the feet lower than `below` (TrampleWatch.landedSince). */
    landedSince?(since: number, below?: number): { soil: Vec3; feet: number; tick: number } | undefined;
    /** Track RF43: farmland turned to dirt away from the body, with who or what did it (TrampleWatch.onOther). */
    onOther?(fn: (e: OtherTrample) => void): () => void;
    /**
     * Track RF45: each trample of the bot's walk the watch mended or left (TrampleWatch.onMended). With it the farm counts
     * its field's tramples of any walk of the run (the walk off to a trip home too) and a step down counts none itself.
     */
    onMended?(fn: (e: { soil: Vec3; outcome: TrampleOutcome; tick: number }) => void): () => void;
  };
  /**
   * Track RF45: the farmland cells the farmer saw, kept across runs and restarts (WorldCache.farm); a dirt cell of the
   * field is tilled only when this says it was farmland. Undefined: the task's own record in memory.
   */
  known?: () => FarmlandRecord | undefined;
  /** the loop's tick count (the landing's `since`). */
  tick?: () => number;
  /**
   * Track RF44: a bite under way (the survival kit's EatController.busy). The farm's next dig, plant, till or bone meal
   * waits for it (BITE_WAIT_TICKS at most): a click with the held stack or a slot change cuts a bite, and on the Realm the
   * plantings from the eaten stack ran between a bite's clicks (`place: 62 of 62 carrot` while `eat: carrot not started`).
   */
  eating?: () => boolean;
  log?: Logger;
  now?: () => number;
}

/** Reaches used for planning (the skills check their own: dig 5, click 5 and the server's 7.19). */
export const DIG_REACH = 5;
export const CLICK_REACH = 5;
export const DIG_SERVER_REACH = 10;

type WorkKind = 'harvest' | 'plant' | 'bonemeal' | 'till';

/** Hoes, any of which re-tills trampled farmland (dirt or grass with air above). */
export const HOES = ['netherite_hoe', 'diamond_hoe', 'iron_hoe', 'golden_hoe', 'stone_hoe', 'wooden_hoe'] as const;
/**
 * Track RF37: what trampled farmland turns into. On BDS dirt; on the Realm one of the two cells a planned drop trampled
 * read as grass_block afterwards (the other dirt), and the end check, which looked for dirt only, said the field had
 * none empty.
 */
export const TRAMPLED_SOILS: ReadonlySet<string> = new Set(['dirt', 'grass_block']);

/**
 * Track RF45 (Realm check 42): farmland the field lost: dirt or grass (TRAMPLED_SOILS) with air over it where the
 * farmer saw farmland (`was`: the farmland record, world/cache/farmland.ts). Track RF44's rule (dirt with farmland on
 * all four sides) tilled 8 of the owner's cells on the Realm, dirt for months (the terraces' steps): a cell never seen
 * as farmland is never tilled.
 */
export function lostFarmlandAt(blockAt: (p: Vec3) => BlockInfo | undefined, p: Vec3, was: (p: Vec3) => boolean): boolean {
  if (!TRAMPLED_SOILS.has(blockAt(p)?.name ?? '')) return false;
  const above = blockAt({ x: p.x, y: p.y + 1, z: p.z });
  if (above?.name !== 'air') return false;
  return was(p);
}

/** Track RF45: `3 min ago`, `2 h ago`, `4 days ago` (how long since a cell was seen as farmland). */
export function agoText(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

interface Work {
  kind: WorkKind;
  cell: FieldCell;
}

interface StandCell {
  x: number;
  y: number;
  z: number;
  feet: number;
  onFarmland: boolean;
  /** the feet are below the top of the lowest farmland it reaches (a hole in the field). */
  sunk: boolean;
  work: Work[];
  score: number;
  /** Straight distance from the body (the walk's lower bound). */
  dist: number;
}


/** Eye position for a body standing at the centre of cell (x, z) with feet height `feet`. */
export function eyeAt(x: number, feet: number, z: number): Vec3 {
  return { x: x + 0.5, y: feet + EYE_HEIGHT, z: z + 0.5 };
}

/** True when work `w` can be done from `eye` (with `margin` blocks to spare). */
export function workInReach(eye: Vec3, kind: WorkKind, cell: FieldCell, margin = 0): boolean {
  if (kind === 'harvest') return closestDistance(eye, cell.crop) <= DIG_REACH - margin && serverReachDistance(eye, cell.crop) <= DIG_SERVER_REACH - margin;
  const b = kind === 'plant' || kind === 'till' ? cell.soil : cell.crop;
  return closestDistance(eye, b) <= CLICK_REACH - margin && cornerDistance(eye, b) <= SERVER_CLICK_REACH - margin;
}

/** The block the body stands on in node (x, y, z) with feet height `feet`. */
export function floorOf(x: number, y: number, z: number, feet: number): Vec3 {
  return feet - y > 1e-6 ? { x, y, z } : { x, y: y - 1, z };
}

/** Extra margin around the body (0.6 wide) within which a cell is not planted: BDS refused plantings next to the body. */
export const BODY_PAD = 0.15;

/** The body at `feet` (0.6 x 1.8), grown by `pad` horizontally, touches cell `p`. */
export function bodyNear(p: Vec3, feet: Vec3, pad: number): boolean {
  const w = 0.3 + pad;
  return feet.x + w > p.x && feet.x - w < p.x + 1 && feet.z + w > p.z && feet.z - w < p.z + 1 && feet.y < p.y + 1 && feet.y + 1.8 > p.y;
}

/** a drop this close to the feet (horizontally, blocks) is about to be picked up: plantings wait for it. */
export const PICKUP_RANGE = 2;
/** a drop older than this (ms since first seen) that is still lying there is not being picked up. */
export const PICKUP_FRESH_MS = 1000;
/** at most this many ticks of waiting for such a pickup before a planting (drops are picked up about 10 ticks after they spawn). */
export const SETTLE_TICKS = 16;
/** Track RF44: at most this many ticks the farm's hand waits for a bite (a bite takes 32 to 40, its settle up to 30 more). */
export const BITE_WAIT_TICKS = 80;
/** Track RF44: the farm's end line in the game chat at most (bytes); the whole line goes to the log and the panel. */
export const FARM_SHORT_BYTES = 160;
/**
 * Track RF51 (Realm check 47): a whole end line longer than this (bytes) goes to the game chat as its head and the two
 * counts (`endShort`). The big field's said 70 bytes, the demo field's whole line 124 (`farm: done, nothing left to
 * harvest or plant: 360 farmland, none empty; 4 harvested, 4 planted, 0 bone meal, 2 deposit trips`).
 */
export const FARM_CHAT_BYTES = 80;
/** ripe crops broken a tick, and seeds planted a tick (docs/dev/farming.md "Harvest and planting several a tick"). */
export const HARVEST_PER_TICK = 8;
export const PLANT_PER_TICK = 8;
/** Track RF48: ticks waited after a batch with refused plantings before the batch again (the server's inventory resync). */
export const REJECT_RESYNC_TICKS = 3;

/**
 * A drop this far (blocks, on each horizontal axis) from the centre of a cell the body walks into is picked up there:
 * the server's pickup box is the body grown by 1 block sideways (1.3 from its centre, 1.425 to an item's centre), less
 * the 0.3 a walk to a cell may end off its centre.
 */
export const SWEEP_COVER = 1;
/** ticks a sweep waits at its end for the last pickups (the server hands an item over a tick or two after the touch). */
export const SWEEP_SETTLE = 4;
/** A band's walk costs this many blocks more than its length (the stop at its end and the start of the next). */
export const SWEEP_BAND_COST = 2;

/** A cell a sweep walks into, and the drops (indices into the drops given) it picks up there. */
export interface SweepCell {
  x: number;
  y: number;
  z: number;
  feet: number;
  drops: number[];
}

/**
 * The drops walked in rows (docs/dev/farming.md "Drops picked up on one walk"), pure: the drops are cut into bands
 * 2 x `cover` + 1 wide, laid along x or z at the offset that gives the shortest walk (the bands' lengths, the steps
 * between them and SWEEP_BAND_COST a band; a tie goes along the longer side), and each band is one straight walk along its
 * middle line from the cell next to its first drop to the cell next to its last (the body picks up what it passes
 * within `cover`); the bands are walked to and fro, the first the one nearer to `from`, from its end nearer to `from`.
 * Each cell carries the drops of its band. A band end with no cell to stand in near it (water, a wall) gives no walk:
 * its drops are left to the cell sweep after it.
 */
export function sweepRows(drops: readonly Vec3[], stand: (x: number, y: number, z: number) => number | undefined, from: Vec3, cover = SWEEP_COVER): SweepCell[] {
  if (drops.length === 0) return [];
  const width = 2 * cover + 1;
  /** The bands for one way of laying them: along x or z, shifted by `shift` cells; `cost` the walk's rough length. */
  const layout = (alongX: boolean, shift: number) => {
    const across = (p: { x: number; z: number }) => (alongX ? p.z : p.x);
    const along = (p: { x: number; z: number }) => (alongX ? p.x : p.z);
    const lo = Math.min(...drops.map((d) => Math.floor(across(d)))) - shift;
    const bands = new Map<number, number[]>();
    drops.forEach((d, i) => {
      const k = Math.floor((Math.floor(across(d)) - lo) / width);
      (bands.get(k) ?? bands.set(k, []).get(k)!).push(i);
    });
    let cost = (bands.size - 1) * width + bands.size * SWEEP_BAND_COST;
    for (const idx of bands.values()) cost += Math.max(...idx.map((i) => along(drops[i]!))) - Math.min(...idx.map((i) => along(drops[i]!)));
    return { alongX, lo, bands, cost, along, across };
  };
  // the layout with the shortest walk: bands along either side, at any of their `width` offsets (ties: along the
  // longer side, unshifted)
  const span = (f: (d: Vec3) => number) => Math.max(...drops.map(f)) - Math.min(...drops.map(f));
  const longX = span((d) => d.x) >= span((d) => d.z);
  let best = layout(longX, 0);
  for (const ax of [longX, !longX])
    for (let s = 0; s < width; s++) {
      const l = layout(ax, s);
      if (l.cost < best.cost - 1e-9) best = l;
    }
  const { alongX, lo, bands, along, across } = best;
  let keys = [...bands.keys()].sort((a, b) => a - b);
  const mid = (k: number) => lo + k * width + cover + 0.5;
  if (Math.abs(across(from) - mid(keys.at(-1)!)) < Math.abs(across(from) - mid(keys[0]!))) keys = keys.reverse();
  const cellAt = (a: number, c: number) => (alongX ? { x: a, z: c } : { x: c, z: a });
  /** A cell to stand in near (alongCell, the band's middle) for a drop at height y, looking inward (`step`) first. */
  const find = (a0: number, c0: number, y: number, step: number): SweepCell | undefined => {
    const fy = Math.floor(y + 0.01);
    for (const da of [0, step, 2 * step])
      for (const dc of [0, -1, 1].filter((v) => Math.abs(v) <= cover)) {
        const { x, z } = cellAt(a0 + da, c0 + dc);
        for (const ny of [fy, fy - 1, fy + 1]) {
          const feet = stand(x, ny, z);
          if (feet !== undefined && Number.isFinite(feet) && Math.abs(feet - y) <= 1.5) return { x, y: ny, z, feet, drops: [] };
        }
      }
    return undefined;
  };
  const out: SweepCell[] = [];
  let at = along(from);
  for (const k of keys) {
    const idx = bands.get(k)!;
    const sorted = [...idx].sort((i, j) => along(drops[i]!) - along(drops[j]!));
    const first = drops[sorted[0]!]!;
    const last = drops[sorted.at(-1)!]!;
    // to and fro: start at the end nearer to where the last band ended
    const forward = Math.abs(at - along(first)) <= Math.abs(at - along(last));
    const [s, e] = forward ? [first, last] : [last, first];
    const c0 = lo + k * width + cover;
    const dir = Math.sign(along(e) - along(s)) || 1;
    const a = find(Math.floor(along(s)), c0, s.y, dir);
    const b = find(Math.floor(along(e)), c0, e.y, -dir);
    if (!a || !b) continue;
    a.drops = [...idx];
    out.push(a);
    if (b.x !== a.x || b.z !== a.z || b.y !== a.y) out.push({ ...b, drops: [...idx] });
    at = along({ x: b.x + 0.5, z: b.z + 0.5 });
  }
  return out;
}

/**
 * The cells to walk through so the body passes within SWEEP_COVER of every drop (docs/dev/farming.md "Drops picked up
 * on one walk"), pure: of the cells a body can stand in (`stand`: feet height, NaN or undefined when not) next to the
 * drops, the one that covers the most drops not covered yet (ties: the nearer to `from`), again until every drop that any
 * cell covers is covered; then walked nearest first from `from`. Drops no standable cell covers are left out.
 */
export function sweepCells(drops: readonly Vec3[], stand: (x: number, y: number, z: number) => number | undefined, from: Vec3, cover = SWEEP_COVER): SweepCell[] {
  const cands = new Map<string, SweepCell>();
  drops.forEach((d, i) => {
    const fx = Math.floor(d.x);
    const fz = Math.floor(d.z);
    const fy = Math.floor(d.y + 0.01);
    for (let x = fx - 1; x <= fx + 1; x++)
      for (let z = fz - 1; z <= fz + 1; z++) {
        if (Math.abs(x + 0.5 - d.x) > cover || Math.abs(z + 0.5 - d.z) > cover) continue;
        // the node a body stands in next to an item: its own level, the farmland under it (node = the farmland), one up
        for (const y of [fy, fy - 1, fy + 1]) {
          const k = `${x},${y},${z}`;
          const known = cands.get(k);
          if (known) {
            known.drops.push(i);
            break;
          }
          const feet = stand(x, y, z);
          if (feet === undefined || !Number.isFinite(feet) || Math.abs(feet - d.y) > 1.5) continue;
          cands.set(k, { x, y, z, feet, drops: [i] });
          break;
        }
      }
  });
  const covered = new Set<number>();
  const picked: SweepCell[] = [];
  const all = [...cands.values()];
  const dist = (c: SweepCell, p: Vec3) => Math.hypot(c.x + 0.5 - p.x, c.z + 0.5 - p.z);
  for (;;) {
    let best: SweepCell | undefined;
    let bestN = 0;
    for (const c of all) {
      const n = c.drops.filter((i) => !covered.has(i)).length;
      if (n > bestN || (n === bestN && n > 0 && best && dist(c, from) < dist(best, from))) {
        best = c;
        bestN = n;
      }
    }
    if (!best) break;
    for (const i of best.drops) covered.add(i);
    picked.push(best);
  }
  // nearest first from `from`, then the walk shortened (2-opt: a stretch walked the other way round when that is
  // shorter): nearest first alone zigzags across a field and leaves far cells for the end
  const out: SweepCell[] = [];
  let at = from;
  const left = new Set(picked);
  while (left.size) {
    let next: SweepCell | undefined;
    for (const c of left) if (!next || dist(c, at) < dist(next, at)) next = c;
    left.delete(next!);
    out.push(next!);
    at = { x: next!.x + 0.5, y: next!.feet, z: next!.z + 0.5 };
  }
  return shortenWalk(out, from);
}

/** The cells' centres' distance on the ground. */
const cellDist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * An open walk from `from` through `cells` made shorter by 2-opt (any stretch reversed when the walk gets shorter;
 * at most SWEEP_2OPT_ROUNDS passes). The first leg starts at `from`; the walk's end is free.
 */
export function shortenWalk<T extends { x: number; z: number }>(cells: readonly T[], from: { x: number; z: number }): T[] {
  const w = [...cells];
  const n = w.length;
  if (n < 3) return w;
  const pt = (i: number) => (i < 0 ? { x: from.x - 0.5, z: from.z - 0.5 } : w[i]!);
  for (let round = 0; round < SWEEP_2OPT_ROUNDS; round++) {
    let better = false;
    for (let i = 0; i < n - 1; i++)
      for (let j = i + 1; j < n; j++) {
        // legs (i-1 -> i) and (j -> j+1) become (i-1 -> j) and (i -> j+1); past the end there is no leg
        const a = pt(i - 1);
        const before = cellDist(a, w[i]!) + (j + 1 < n ? cellDist(w[j]!, w[j + 1]!) : 0);
        const after = cellDist(a, w[j]!) + (j + 1 < n ? cellDist(w[i]!, w[j + 1]!) : 0);
        if (after < before - 1e-9) {
          for (let lo = i, hi = j; lo < hi; lo++, hi--) [w[lo], w[hi]] = [w[hi]!, w[lo]!];
          better = true;
        }
      }
    if (!better) break;
  }
  return w;
}

/** Most 2-opt passes over a sweep's walk (each pass is n^2 / 2 checks; a sweep has tens of cells). */
export const SWEEP_2OPT_ROUNDS = 8;

/** The length on the ground of the open walk from `from` through `cells` (cell centres). */
export function walkLength(cells: readonly { x: number; z: number }[], from: { x: number; z: number }): number {
  let len = 0;
  let at = { x: from.x - 0.5, z: from.z - 0.5 };
  for (const c of cells) {
    len += cellDist(at, c);
    at = c;
  }
  return len;
}

/** Standing cells (best first) whose routes are planned before giving up on a round. */
export const STAND_TRIES = 24;

/** Falls up to this height onto farmland never trampled it (measured: 0/16 up to 0.75, 3/12 at 0.9 to 1.1). */
export const SAFE_FALL = 0.75;

/**
 * True when a planned route drops onto farmland from higher than SAFE_FALL. Walks, the 0.0625 step
 * from grass onto farmland (the planner calls it a drop) and jumps up onto farmland are fine.
 */
export function routeTramples(path: FarmPlan['path'], blockAt: (p: Vec3) => BlockInfo | undefined): boolean {
  return farmlandDrop(path, blockAt) > SAFE_FALL;
}

/** Moves that go down without a fall (a ladder or vine, out of water). */
const CONTROLLED: ReadonlySet<string> = new Set(['climb', 'climbOut', 'swim', 'swimOut']);

/**
 * moves that land with a jump. A jump's landing on farmland is counted as a fall of JUMP_FALL, but a jump up whose fall
 * from its apex is at most SAFE_FALL (Track PF2: one up a terrace, 0.25; 0 of 24 trampled on BDS): jumping in place on
 * farmland trampled 4 of 6 ("Trampling (measured)"), and on a field with a
 * water line the e2e farm-route measured 2 cells trampled by walks across the line (a parkour or a jump out of the
 * water onto the row beyond). JUMP_FALL is over SAFE_FALL: refused.
 */
const JUMPS: ReadonlySet<string> = new Set(['jump', 'parkour', 'swimOut']);
export const JUMP_FALL = 1;

/** The fall of move `i` of a planned route onto farmland (0 = none or no more than SAFE_FALL; a jump's landing JUMP_FALL). */
function landingFall(path: FarmPlan['path'], i: number, blockAt: (p: Vec3) => BlockInfo | undefined): number {
  const n = path[i]!;
  const on = () => blockAt(floorOf(n.x, n.y, n.z, n.feet))?.name === FARMLAND;
  let worst = 0;
  // (Track PF2: a jump up lands from its apex: up a terrace, 0.25, no fall onto the farmland; 0 of 24 trampled on BDS)
  const upOk = n.move === 'jump' && jumpLandingFall(n.feet - path[i - 1]!.feet) <= SAFE_FALL;
  if (JUMPS.has(n.move) && !upOk && on()) worst = JUMP_FALL;
  const fall = path[i - 1]!.feet - n.feet;
  if (fall > SAFE_FALL && fall > worst && !CONTROLLED.has(n.move) && on()) worst = fall;
  return worst;
}

/** The deepest fall of a planned route onto farmland (0 = none; drops, parkour and the like; a jump's landing JUMP_FALL). */
export function farmlandDrop(path: FarmPlan['path'], blockAt: (p: Vec3) => BlockInfo | undefined): number {
  let worst = 0;
  for (let i = 1; i < path.length; i++) worst = Math.max(worst, landingFall(path, i, blockAt));
  return worst;
}

/** Track RF38: the index of the first move of a planned route that lands on farmland from more than SAFE_FALL (-1: none). */
export function firstLanding(path: FarmPlan['path'], blockAt: (p: Vec3) => BlockInfo | undefined): number {
  for (let i = 1; i < path.length; i++) if (landingFall(path, i, blockAt) > SAFE_FALL) return i;
  return -1;
}

/** Track RF38: a landing down a terrace the farm prepares (`dropDown`): the take-off, the landing's feet cell, its soil. */
export interface Landing {
  off: Vec3;
  land: Vec3;
  soil: Vec3;
  /** lower is better: a ripe crop, then empty farmland with its seed carried, empty without, a young crop; and the shift. */
  score: number;
}

/**
 * Track RF38: the landings beside the planned one (`from` the take-off, `to` the landing) along the terrace's edge, best
 * first: the same step down (take-off and landing feet as planned) shifted up to LANDING_SHIFT cells sideways, onto
 * farmland. `state(soil)` scores a landing's cell: a ripe crop 0 (harvested first: nothing to lose), empty farmland with
 * its seed carried 1, empty with none 2, a young crop 4 (the landing tramples about 1 in 4: its growth is lost then);
 * each cell of shift adds 0.75.
 */
export function landingChoices(
  from: { x: number; y: number; z: number; feet: number },
  to: { x: number; y: number; z: number; feet: number },
  stand: (x: number, y: number, z: number) => number | undefined,
  blockAt: (p: Vec3) => BlockInfo | undefined,
  state: (soil: Vec3) => number,
): Landing[] {
  const dx = Math.sign(to.x - from.x);
  const dz = Math.sign(to.z - from.z);
  const side = Math.abs(dx) + Math.abs(dz) === 1 ? (dx !== 0 ? { x: 0, z: 1 } : { x: 1, z: 0 }) : undefined;
  const out: Landing[] = [];
  for (let k = -LANDING_SHIFT; k <= LANDING_SHIFT; k++) {
    if (k !== 0 && !side) continue;
    const ox = side ? side.x * k : 0;
    const oz = side ? side.z * k : 0;
    const off = { x: from.x + ox, y: from.y, z: from.z + oz };
    const land = { x: to.x + ox, y: to.y, z: to.z + oz };
    const fo = stand(off.x, off.y, off.z);
    const fl = stand(land.x, land.y, land.z);
    if (fo === undefined || !Number.isFinite(fo) || Math.abs(fo - from.feet) > 0.01) continue;
    if (fl === undefined || !Number.isFinite(fl) || Math.abs(fl - to.feet) > 0.01) continue;
    const soil = floorOf(land.x, land.y, land.z, fl);
    if (blockAt(soil)?.name !== FARMLAND) continue;
    out.push({ off, land, soil, score: state(soil) + 0.75 * Math.abs(k) });
  }
  return out.sort((a, b) => a.score - b.score);
}

/**
 * Track RF40: the steps down a terrace in the end line, with the landings that trampled their cell: `stepped down a
 * terrace onto farmland 11 times (the only way), 5 landings trampled and tilled again` (and `, 1 trampled and left` for
 * one the watch could not mend: no seed, or the hoe refused).
 */
export function stepsLine(s: Pick<FarmStats, 'landings' | 'landingsTrampled' | 'landingsLeft'>): string {
  const mended = s.landingsTrampled - s.landingsLeft;
  return (
    `stepped down a terrace onto farmland ${s.landings === 1 ? 'once' : `${countText(s.landings)} times`} (the only way)` +
    (mended > 0 ? `, ${mended === 1 ? '1 landing' : `${countText(mended)} landings`} trampled and tilled again` : '') +
    (s.landingsLeft > 0 ? `, ${countText(s.landingsLeft)} trampled and left` : '')
  );
}

/**
 * Track RF43: the end line's ` (2 trampled during the run, tilled and planted again)`, with what the farmland watch saw
 * turn them to dirt (`: 1 by a mob, 1 dried out`), and a cell found after the end check (lateLook) said as that (Realm
 * check 40: a cell trampled after the end check was counted `trampled during the run`).
 */
export function tilledText(s: Pick<FarmStats, 'tilled' | 'tilledBy' | 'tilledLate'>): string {
  if (!s.tilled) return '';
  const late = Math.min(s.tilledLate ?? 0, s.tilled);
  const during = s.tilled - late;
  const when = [during ? `${countText(during)} during the run` : '', late ? `${countText(late)}${during ? '' : ' trampled'} after the end check` : ''].filter((x) => x);
  const by = s.tilledBy ?? {};
  const mobs = by.mob ?? 0;
  const dried = by.dried ?? 0;
  const why = [mobs ? `${countText(mobs)} by ${mobs === 1 ? 'a mob' : 'mobs'}` : '', dried ? `${countText(dried)} dried out` : ''].filter((x) => x).join(', ');
  const verb = dried ? 'trampled or dried out' : 'trampled';
  const head = during ? `${when[0]!.replace(' during', ` ${verb} during`)}${when[1] ? ` and ${when[1]}` : ''}` : when[0]!;
  return ` (${head}, tilled and planted again${why ? `: ${why}` : ''})`;
}

/** Track RF38: said with a step down left for want of a hoe. */
const HOE_HINT = ' (with a hoe I step down and till what the landing tramples)';
/** Track RF38: drops left on a lower level a round's last sweep steps down a terrace for. */
export const SWEEP_STEP_MIN = 4;
/** Track RF38: cells sideways along a terrace's edge a landing may move from the planned one. */
export const LANDING_SHIFT = 2;
/** Track RF38: steps down a terrace one walk to a stand or the chest may take (a field of more terraces: walked again). */
export const MAX_LANDINGS = 8;
/** Track RF40: ticks a step down waits for the body to touch down after its goto ended. */
const TOUCHDOWN_WAIT = 10;
/** Track RF40: said when a walk took its MAX_LANDINGS steps down already. */
const LANDINGS_DONE = `stepped down ${MAX_LANDINGS} times on this walk already`;


/** Following: add scan centre `p` unless one is within half the radius of it already, it is beyond `range` from the start, or there are FARM_FOLLOW_AREAS. */
export function addArea(areas: Vec3[], p: Vec3, start: Vec3, radius: number, range: number): boolean {
  if (areas.length >= FARM_FOLLOW_AREAS) return false;
  if (Math.hypot(p.x - start.x, p.z - start.z) > range) return false;
  if (areas.some((a) => Math.abs(a.x - p.x) <= radius / 2 && Math.abs(a.z - p.z) <= radius / 2 && Math.abs(a.y - p.y) <= 4)) return false;
  areas.push({ ...p });
  return true;
}

// ---- decision 0142: stands a walk reaches cheaply, a deposit that keeps the seeds, what it says ----------

/** Score per block of walk to a stand (a planting is worth 2): the walk is part of the stand's cost. */
export const WALK_WEIGHT = 0.3;
/** A stand's walk may cost at most FARM_WAY_FACTOR x its straight distance + FARM_WAY_SLACK blocks (the cheap pass). */
export const FARM_WAY_FACTOR = 2;
export const FARM_WAY_SLACK = 16;
/** With no stand in the cheap bound, the best FARM_LONG_TRIES are planned with FARM_WAY_LONG blocks more (a gate round a fence, a terrace step). */
export const FARM_WAY_LONG = 64;
export const FARM_LONG_TRIES = 6;
/**
 * Track RF51 (Realm check 47): a route stand with no walk within its cheap bound gives way to one of at most this many
 * other stands (the nearest first) that reach every cell it was to work, when one has a walk within its own cheap bound.
 */
export const STAND_OTHER_TRIES = 3;
/** Farther than this from the nearest work, the bot walks to the field first (no stand is planned from afar). */
export const FARM_FAR = 24;
/** A stand whose feet are more than this below the top of the lowest farmland it reaches stands in a hole of the field. */
export const SUNK_DEPTH = 0.5;
/** Farmland's top over its block. */
export const FARMLAND_TOP = 0.9375;
/** Farmland cells with at most this many columns of other ground between them (x and z, 1 in y) are one field (route.ts FIELD_GAP). */
export const FIELD_GAP = 2;
/** Chat notes of a refused walk, at most this many a run (the log has every one). */
export const WALK_NOTES = 3;
/** The route's progress in chat at most this often. */
export const PROGRESS_MS = 60_000;

/** Bound in blocks for the walk to a stand `dist` away: the cheap pass, or (`long`) the second pass. */
export function wayBound(dist: number, long = false): number {
  return Math.ceil(FARM_WAY_FACTOR * dist + FARM_WAY_SLACK + (long ? FARM_WAY_LONG : 0));
}

/** True when feet at `feet` stand below the top of the lowest soil (farmland block y) by more than SUNK_DEPTH. */
export function isSunk(feet: number, lowestSoilY: number): boolean {
  return feet < lowestSoilY + FARMLAND_TOP - SUNK_DEPTH;
}

/** `1 408` (a space between thousands). */
export function countText(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * Of each seed item (wheat seeds, beetroot seeds, carrots, potatoes) the stacks carried: `surplus`, those beyond what the
 * empty farmland still to plant wants (`wants` by seed item), and `wanted`, the kept ones but the largest. The largest
 * stack always stays (the margin: the replanting of the harvests to come), then stacks, largest first, until the
 * cells' need is covered. Track FD1: `keep` (the unload chore's reserve by item, FarmTask.keepBack) is kept before the
 * cells' need and is never `wanted` (a full inventory stores the wanted stacks, never the reserve).
 */
export function seedStacks(slots: readonly (ItemStack | null)[], wants: ReadonlyMap<string, number>, keep?: ReadonlyMap<string, number>): { surplus: ItemStack[]; wanted: ItemStack[] } {
  const inv = slots.slice(0, 36);
  const surplus: ItemStack[] = [];
  const wanted: ItemStack[] = [];
  for (const seed of SEEDS) {
    const stacks = inv.filter((s): s is ItemStack => s?.name === seed).sort((a, b) => b.count - a.count);
    const want = wants.get(seed) ?? 0;
    const reserve = keep?.get(seed) ?? 0;
    let kept = 0;
    stacks.forEach((s, i) => {
      if (i === 0 || kept < reserve) kept += s.count;
      else if (kept < want) {
        kept += s.count;
        wanted.push(s);
      } else surplus.push(s);
    });
  }
  return { surplus: surplus.sort((a, b) => a.count - b.count), wanted: wanted.sort((a, b) => a.count - b.count) };
}

/**
 * Track RF44 (Realm check 41): the seeds the run's end stores, to the item: of each seed carried, what is over the field's
 * want and the kept reserve (whichever is more; without keep rules the largest stack), the smallest stacks first, the last
 * one in part. The stack rule (seedStacks: whole stacks, the largest kept) left 96 carrots carried against a reserve of
 * 64 when they lay in two stacks under 64 each; the idle unload walked 81 blocks later for the 32 over.
 */
export function surplusMoves(slots: readonly (ItemStack | null)[], wants: ReadonlyMap<string, number>, keep?: ReadonlyMap<string, number>): { slot: number; name: string; count: number }[] {
  const inv = slots.slice(0, 36);
  const out: { slot: number; name: string; count: number }[] = [];
  for (const seed of SEEDS) {
    const stacks = inv.flatMap((s, slot) => (s?.name === seed && s.count > 0 ? [{ slot, count: s.count }] : [])).sort((a, b) => a.count - b.count || b.slot - a.slot);
    const total = stacks.reduce((a, x) => a + x.count, 0);
    // (no keep rules, as in tests: the largest stack stays, as by the stack rule)
    let over = total - Math.max(wants.get(seed) ?? 0, keep ? (keep.get(seed) ?? 0) : (stacks.at(-1)?.count ?? 0));
    for (const st of stacks) {
      if (over <= 0) break;
      const n = Math.min(over, st.count);
      out.push({ slot: st.slot, name: seed, count: n });
      over -= n;
    }
  }
  return out;
}

/**
 * What a deposit stores: produce that is no seed (wheat, beetroot, poisonous potatoes) all of it; of each seed item
 * every stack beyond what the empty farmland still to plant wants (seedStacks: the largest stack always stays); then,
 * only while fewer than `minFree` are free, the smallest of the wanted stacks (never a seed's last one). Nothing else
 * (tools, blocks). The old rule kept one stack of each seed and stored every other: on the Realm 1 152 carrots went into
 * the chest and about 1 100 cells stayed empty. Track RF13: the surplus was stored only until 4 slots were free, so a
 * field with few empty cells kept 19 stacks (`keeping 1 216 carrot to plant` at each of 7 deposits on the Realm).
 */
export function depositPlan(slots: readonly (ItemStack | null)[], wants: ReadonlyMap<string, number>, minFree: number, keep?: ReadonlyMap<string, number>): ItemStack[] {
  const inv = slots.slice(0, 36);
  let free = inv.filter((s) => !s).length;
  const out: ItemStack[] = [];
  // Track FD1: of each produce `keep` holds back, the largest stacks stay until it is covered (food, sugar cane, wart)
  const held = new Set<ItemStack>();
  if (keep) {
    for (const [name, n] of keep) {
      if (!FARM_ITEMS.has(name) || SEEDS.has(name) || n <= 0) continue;
      let kept = 0;
      for (const s of inv.filter((x): x is ItemStack => x?.name === name).sort((a, b) => b.count - a.count)) {
        if (kept >= n) break;
        held.add(s);
        kept += s.count;
      }
    }
  }
  for (const s of inv) {
    if (s && FARM_ITEMS.has(s.name) && !SEEDS.has(s.name) && !held.has(s)) {
      out.push(s);
      free++;
    }
  }
  const { surplus, wanted } = seedStacks(inv, wants, keep);
  for (const s of surplus) {
    out.push(s);
    free++;
  }
  for (const s of wanted) {
    if (free >= minFree) break;
    out.push(s);
    free++;
  }
  return out;
}

/** The farmland keys of the field `start` lies in: cells with at most FIELD_GAP columns between them on x and z, and 1 on y, are joined. */
export function fieldOf(cells: readonly FieldCell[], start: Vec3): Set<string> {
  const at = new Map<string, Vec3>();
  for (const c of cells) at.set(posKey(c.soil), c.soil);
  const out = new Set<string>();
  if (!at.has(posKey(start))) return out;
  const todo: Vec3[] = [start];
  out.add(posKey(start));
  while (todo.length) {
    const p = todo.pop()!;
    for (let dx = -FIELD_GAP - 1; dx <= FIELD_GAP + 1; dx++)
      for (let dz = -FIELD_GAP - 1; dz <= FIELD_GAP + 1; dz++)
        for (let dy = -1; dy <= 1; dy++) {
          const k = posKey({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
          const q = at.get(k);
          if (q && !out.has(k)) {
            out.add(k);
            todo.push(q);
          }
        }
  }
  return out;
}

/**
 * The farm's first line: what it found and what it will do, or why there is nothing to do.
 * `farm: 57 empty farmland, 0 ripe, 0 growing; planting carrot`.
 */
export function foundLine(scan: FieldScan, work: readonly { kind: WorkKind; cell: FieldCell }[], where: string): string {
  if (scan.cells.length === 0) return `farm: no farmland within ${where}; nothing to do`;
  const head = `farm: ${countText(scan.cells.length)} farmland: ${countText(scan.empty.length)} empty, ${countText(scan.mature.length)} ripe, ${countText(scan.growing.length)} growing`;
  const did: string[] = [];
  const n = (k: WorkKind) => work.filter((w) => w.kind === k);
  if (n('harvest').length) did.push(`harvesting ${countText(n('harvest').length)}`);
  const seeds = [...new Set(n('plant').map((w) => w.cell.kind?.seed).filter((s): s is string => !!s))];
  if (n('plant').length) did.push(`planting ${countText(n('plant').length)} with ${seeds.join(', ')}`);
  if (n('bonemeal').length) did.push(`bone meal on ${countText(n('bonemeal').length)}`);
  if (n('till').length) did.push(`tilling ${countText(n('till').length)} trampled`);
  const unplanted = scan.empty.length - n('plant').length;
  if (unplanted > 0) did.push(`no seed carried for ${countText(unplanted)} empty`);
  if (did.length === 0) did.push('nothing ripe and nothing to plant');
  return `${head}; ${did.join(', ')}`;
}

export class FarmTask {
  readonly name = 'farm';
  state: FarmState = 'idle';
  readonly stats: FarmStats = newStats();
  opts: FarmOptions | undefined;
  lastError: string | undefined;
  /** Track FM1: why the job stopped, in the owner's words (the end line `farm: stopped: ...`); undefined: lastError's line. */
  private stopWhy: string | undefined;
  /** why the last deposit trip failed, in the owner's words. */
  private depositWhy: string | undefined;
  private readonly d: FarmDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  private gen = 0;
  /** soil position -> the crop last seen growing there (replant the same). */
  private readonly memory = new Map<string, CropDef>();
  private readonly cellFails = new Map<string, number>();
  private readonly standFails = new Map<string, number>();
  private readonly doneFns = new Set<(s: FarmState) => void>();
  private chest: Vec3 | undefined;
  /**
   * Track PF1 (F3): the chests the run found it could not use (no way to them, did not open, took nothing): the nearest
   * one left is the next. Not for a chest the owner named (FarmOptions.chest).
   */
  private readonly badChests = new Set<string>();
  /** Track RF43: why each of badChests is no use (`full`, `no way to it`, ...): the stop line names them. */
  private readonly badWhy = new Map<string, string>();
  /** Track RF43: a chest was dropped by the last deposit trip (the next one is tried at once: no failure in a row). */
  private chestDropped = false;
  /** Track RF59: the last deposit trip's walk was cut by a fight (twice): no failure counted, the chest kept. */
  private walkCut = false;
  /**
   * Track RF43 (Realm check 40): a run that follows the field (`!farm`) harvests each cell once: the soil keys seen this
   * run, and those first seen ripe (`owed`: a harvest owed by this run, cleared by the harvest). A crop that ripens after
   * the run first saw its cell is left for the next run (`once`); before, a run on a large field chased the ripening.
   */
  private readonly firstSeen = new Set<string>();
  private readonly owed = new Set<string>();
  /** seed item -> empty farmland of the last scan that wants it (the deposit keeps that many). */
  private wants = new Map<string, number>();
  /** seed items a take-back found none of this run, with why (`none in the chest, none at home`). */
  private readonly noSeed = new Map<string, string>();
  /** the farmland keys of the field worked last (a stand in another one is a move, said in chat). */
  private lastField: Set<string> | undefined;
  /** Track RF45: the farmland keys of every field worked this run (a stand in one of them again is no move). */
  private readonly fieldsWorked = new Set<string>();
  private walkNotes = 0;
  /** how the run ended, in words (the done line). */
  private outcome: string | undefined;
  /** Track RF44: the outcome's head for the game chat (leftLine): `done: 1 610 farmland, none empty`, or its first part. */
  private outcomeShort: string | undefined;
  /** seeds planted this run by item (the seed of empty cells nothing is known for). */
  private readonly plantedSeeds = new Map<string, number>();
  private paused = false;
  private beforePause: FarmState = 'scan';
  /** Track FD1: the other crops near the field (skills/farm/extra.ts), worked once the field has nothing left to do. */
  readonly extra: ExtraCrops;
  /** the other crops were said this run. */
  private extraSaid = false;
  /** the extra pass found the inventory full with nothing the deposit may store: said once a run. */
  private extraFullSaid = false;

  constructor(deps: FarmDeps) {
    this.d = deps;
    this.log = deps.log ?? silentLogger;
    this.now = deps.now ?? (() => Date.now());
    this.extra = new ExtraCrops({
      skills: deps.skills,
      click: (p, item, o) => deps.click(p, item, o),
      world: deps.world,
      position: () => deps.position(),
      waitTicks: (n) => deps.waitTicks(n),
      onHarvest: (kind) => {
        this.stats.harvested++;
        this.stats.harvestedByCrop[kind] = (this.stats.harvestedByCrop[kind] ?? 0) + 1;
      },
      onReplant: () => this.stats.planted++,
      ...(deps.log ? { log: deps.log } : {}),
    });
    deps.landing?.onOther?.((e) => this.onOther(e));
    deps.landing?.onMended?.((e) => this.onMended(e));
    this.ownRecord = new FarmlandMemory({ now: this.now });
  }

  /** Track RF45: the farmland record when no world cache gives one (tests, `BEDROCKBOT_CACHE=0`): this task's, in memory. */
  private readonly ownRecord: FarmlandMemory;

  /** Track RF45: the farmland cells the farmer saw, across runs and restarts (FarmDeps.known). */
  get known(): FarmlandRecord {
    return this.d.known?.() ?? this.ownRecord;
  }

  /** Track RF45: a run under way (`done` is no run: its end line is said and its listeners promise nothing). */
  private get active(): boolean {
    return this.running && this.state !== 'done';
  }

  /**
   * Track RF45 (Realm check 42): a trample of the bot's walk the farmland watch mended, on a cell of this run's field:
   * counted with the run's tramples. On the Realm the one on the walk off to the trip home was mended and said
   * (`walk: trampled ... tilled and planted carrot again`) but the end line counted only the steps' two.
   */
  private onMended(e: { soil: Vec3; outcome: TrampleOutcome; tick: number }): void {
    if (!this.active || !this.soils.has(posKey(e.soil))) return;
    if (e.outcome !== 'planted' && e.outcome !== 'tilled') return;
    this.stats.tilled++;
    if (e.outcome === 'planted') this.stats.planted++;
  }

  /** Track RF43: the field's cells turned to dirt away from the body, by soil key (the till counts them by cause). */
  private readonly lostBy = new Map<string, OtherTrample>();

  /**
   * Track RF43 (Realm check 40): a cell of the field worked this run turned to dirt away from the body: said once in the
   * log with who or what did it; the run tills and plants it again as any trampled cell (`trampled`), counted by cause.
   */
  private onOther(e: OtherTrample): void {
    const k = posKey(e.soil);
    if (!this.soils.has(k)) return;
    const what = e.cause === 'mob' ? `trampled by a ${e.by ?? 'mob'}` : e.cause === 'dried' ? 'dried out (no crop on it and no water near)' : e.cause === 'self' ? 'trampled under me with no walk under way' : `${e.crop ? `its ${e.crop} broken` : 'empty'}, nobody seen over it`;
    // Track RF45 (Realm check 42): only a run under way tills it; else the farmland record keeps it (with its crop) and
    // the next run finds it lost and tills it. On the Realm the ended run's listener said `I till and plant it again`
    // for 8 cells set back to dirt after it, with no job running.
    if (!this.active) {
      this.known.seen(e.soil, e.crop);
      this.log.info(`farm: the farmland at ${fmt(e.soil)} turned to dirt: ${what}; no farm run now: the next one tills it`);
      return;
    }
    this.lostBy.set(k, e);
    const crop = e.crop ? cropOf(e.crop) : undefined;
    if (crop && !this.memory.has(k)) this.memory.set(k, crop);
    this.log.info(`farm: the farmland at ${fmt(e.soil)} turned to dirt: ${what}; ${this.hoe() ? 'I till and plant it again' : 'no hoe carried to till it again'}`);
  }

  /** Track RF43: `; 1 farmland left empty (381 72 -37)` for a run that stops or fails (the done line says its own). */
  private leftNote = '';

  private leftAtStop(): string {
    const w = this.d.world;
    const empty: Vec3[] = [];
    for (const [k, soil] of this.soils) if (fieldCell((p) => w.blockAt(p), soil, this.memory.get(k)).state === 'empty') empty.push(soil);
    const lost = this.trampled(true);
    const holes = lost.filter((c) => this.holes.has(posKey(c.soil))).map((c) => c.soil); // (Track RF44, RF45)
    const dirt = lost.length - holes.length;
    const at = (ps: Vec3[]) => ps.slice(0, 3).map(fmt).join(', ') + (ps.length > 3 ? ` and ${countText(ps.length - 3)} more` : '');
    const parts = [empty.length ? `${countText(empty.length)} farmland left empty (${at(empty)})` : '', dirt ? `${countText(dirt)} trampled and left as dirt` : '', holes.length ? `${countText(holes.length)} farmland lost since an earlier run left as dirt (${at(holes)})` : ''].filter((x) => x);
    return parts.length ? `; ${parts.join(', ')}` : '';
  }

  get running(): boolean {
    return !['idle', 'stopped', 'failed'].includes(this.state);
  }

  /** Start (or restart). Resolves when the loop ends (stop(), maxRounds, or a failure). */
  start(opts: FarmOptions): Promise<FarmState> {
    this.gen++;
    this.d.skills.cancel();
    this.opts = opts;
    Object.assign(this.stats, newStats());
    this.stats.startedAt = this.now();
    this.soils.clear();
    this.dropLeft.clear();
    this.holes.clear();
    this.lostMended.length = 0;
    this.shutLevels.clear();
    this.cellFails.clear();
    this.standFails.clear();
    this.lastError = undefined;
    this.stopWhy = undefined;
    this.depositWhy = undefined;
    this.chest = opts.chest;
    this.badChests.clear();
    this.badWhy.clear();
    this.refusedSaid.clear();
    this.storedIn.clear(); // (Track RF46)
    this.unstashed = undefined;
    this.chestDropped = false;
    this.firstSeen.clear();
    this.owed.clear();
    this.lostBy.clear();
    this.leftNote = '';
    this.wants = new Map();
    this.noSeed.clear();
    this.lastField = undefined;
    this.fieldsWorked.clear();
    this.walkNotes = 0;
    this.outcome = undefined;
    this.outcomeShort = undefined;
    this.lateBack = false;
    this.lateCells.clear();
    this.onlyRun = false;
    this.plantedSeeds.clear();
    this.collectMissed.clear();
    this.pickTally.left.clear();
    this.pickTally.level.clear();
    this.missedLevel = undefined;
    this.ways.clear();
    this.waysLevel = undefined;
    this.extra.reset();
    this.extraSaid = false;
    this.extraFullSaid = false;
    // what was said is said again on the next command
    this.foundSaid = false;
    this.fullSaid = false;
    this.tripWhy = undefined;
    this.planSaid = false;
    this.state = 'scan';
    this.log.info(`farm: radius ${opts.radius ?? 8} around ${fmt(opts.center)}, chest ${opts.chest ? fmt(opts.chest) : 'nearest'}`);
    const gen = this.gen;
    return this.run(gen).catch((e: unknown) => {
      this.lastError = e instanceof Error ? e.message : String(e);
      this.log.error(`farm: ${this.lastError}`);
      return this.end(gen, 'failed');
    });
  }

  stop(): void {
    if (!this.running) return;
    this.gen++;
    this.paused = false;
    this.d.skills.cancel();
    this.d.cancelClick?.();
    this.end(this.gen, 'stopped');
  }

  /** Pre-empted (process manager): cancel the running skill at once and hold the loop until resume(). */
  pause(): void {
    if (!this.running || this.paused) return;
    this.paused = true;
    this.stats.pauses++;
    this.beforePause = this.state;
    this.state = 'paused';
    this.d.skills.cancel();
    this.d.cancelClick?.();
    this.log.info('farm: paused');
  }

  /** Go on after pause() with a fresh scan. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    // a short pause may end before the loop noticed it (e.g. inside a wait): show what it does again
    if (this.state === 'paused') this.state = this.beforePause;
    this.log.info('farm: resumed');
  }

  get isPaused(): boolean {
    return this.paused;
  }

  onDone(fn: (s: FarmState) => void): () => void {
    this.doneFns.add(fn);
    return () => this.doneFns.delete(fn);
  }

  status(): Record<string, unknown> {
    const s = this.stats;
    const end = s.finishedAt ?? this.now();
    return {
      state: this.state,
      radius: this.opts?.radius ?? null,
      center: this.opts?.center ?? null,
      chest: this.chest ?? null,
      elapsedS: s.startedAt ? +((end - s.startedAt) / 1000).toFixed(1) : 0,
      lastError: this.lastError ?? null,
      ...s,
      harvestTicks: undefined,
      plantTicks: undefined,
    };
  }

  /** One line for chat. */
  summary(): string {
    const s = this.stats;
    return `farm: ${this.state}, ${s.harvested} harvested${this.byCrop()}, ${s.planted} planted, ${s.boneMealUsed} bone meal, ${s.trips} trips, ${s.rounds} rounds`;
  }

  /**
   * Track FD1: the harvests by crop when the run harvested more than one kind or another crop than the farmland's
   * (` (40 wheat, 6 melon, 12 sugar cane)`); empty otherwise.
   */
  byCrop(): string {
    const by = this.stats.harvestedByCrop;
    const kinds = Object.keys(by).filter((k) => (by[k] ?? 0) > 0);
    const one = kinds[0] ?? '';
    if (kinds.length === 0 || (kinds.length === 1 && !(one in EXTRA_CROPS))) return '';
    const farmland = kinds.filter((k) => !(k in EXTRA_CROPS)).map((k) => `${by[k]} ${k}`);
    const extra = kindCounts(by);
    return ` (${[...farmland, ...(extra ? [extra] : [])].join(', ')})`;
  }

  /** Track RF28: the run was for one other crop (`!farm 12 cocoa`): its outcome says the harvest. */
  private onlyRun = false;

  /**
   * the line for the end of a run (chat): what is left empty and why, then the counts.
   * Track RF28: each count once (the Realm's cocoa run said `3 cocoa harvested (3 growing); 3 harvested, 3 planted, 0
   * bone meal, 0 deposit trips; other crops: 3 cocoa; planted again 3 of 3 cocoa; ...`): the farmland's counts
   * without the other crops' (said after them, by crop), left out when the run did nothing on farmland; for one other
   * crop alone its harvest is the outcome's and not said again.
   * `farm: done, nothing left to harvest or plant: 1 678 farmland, none empty; ...` or
   * `farm: out of carrot: 1 128 empty farmland left (none in the chest, none at home); ...`.
   */
  endLine(): string {
    const s = this.stats;
    const took = Object.entries(s.taken).map(([k, v]) => `${countText(v)} ${k}`).join(', ');
    const ex = this.extra.stats;
    const ended = this.state !== 'stopped' && this.state !== 'failed'; // (a stop's line has no outcome: the harvest said in the tail)
    const other = extraDone(ex, { harvest: !(this.onlyRun && ended) });
    const fh = s.harvested - Object.values(ex.harvested).reduce((a: number, n) => a + (n ?? 0), 0);
    const fp = s.planted - ex.replanted;
    const field = fh || fp || s.boneMealUsed || s.trips || took || (!other && !(this.onlyRun && ended)) ? `${fh} harvested, ${fp} planted, ${s.boneMealUsed} bone meal, ${s.trips} deposit trip${s.trips === 1 ? '' : 's'}${took ? `, took ${took} in ${s.takeTrips} trip${s.takeTrips === 1 ? '' : 's'}` : ''}` : '';
    const t = [field, other].filter((x) => x).join('; ');
    const tail = t ? `; ${t}` : '';
    const left = this.leftNote ?? '';
    if (this.state === 'failed') return this.stopWhy ? `farm: stopped: ${this.stopWhy}${tail}${left}` : `farm: failed (${this.lastError ?? 'unknown'})${tail}${left}`;
    if (this.state === 'stopped') return `farm: stopped${tail}${left}`;
    return `farm: ${this.outcome ?? `${this.state}`}${tail}`;
  }

  /**
   * Track RF44 (Realm check 41): the end line for the game chat, FARM_SHORT_BYTES at most: the whole line when it fits,
   * else the outcome's head and the counts (`farm: done: 1 610 farmland, none empty; 1 367 harvested, 1 370 planted`);
   * the whole line goes to the log and the panel (chat/commands-farm.ts). On the Realm the done line of a terraced field
   * was 326 characters in the game chat. Track RF51: the whole line only up to FARM_CHAT_BYTES (the head and the counts
   * are no longer than it: `farm: done: 360 farmland, none empty; 4 harvested, 4 planted`, 61 bytes for 124).
   */
  endShort(): string {
    const full = this.endLine();
    if (wireSize(full) <= FARM_CHAT_BYTES) return full;
    const s = this.stats;
    const ex = this.extra.stats;
    const fh = s.harvested - Object.values(ex.harvested).reduce((a: number, n) => a + (n ?? 0), 0);
    const fp = s.planted - ex.replanted;
    const counts = `${countText(fh)} harvested, ${countText(fp)} planted`;
    const head =
      this.state === 'failed' ? (this.stopWhy ? `stopped: ${this.stopWhy}` : `failed (${this.lastError ?? 'unknown'})`) : this.state === 'stopped' ? 'stopped' : this.onlyRun ? (this.outcome ?? this.state) : (this.outcomeShort ?? this.outcome ?? this.state);
    const short = cutWords(`farm: ${head}; ${counts}`, FARM_SHORT_BYTES, wireSize);
    return wireSize(short) < wireSize(full) || wireSize(full) > FARM_SHORT_BYTES ? short : full;
  }

  // ---- the loop ----------------------------------------------------------------------------------

  private alive(gen: number): boolean {
    return gen === this.gen;
  }

  /** Track RF59: waits while the run is paused (a fight, the night); false when it was stopped meanwhile. */
  private async pauseOver(gen: number): Promise<boolean> {
    while (this.paused && this.alive(gen)) await this.d.waitTicks(5);
    return this.alive(gen);
  }

  /** Alive and not paused: the work steps go on. */
  private go(gen: number): boolean {
    return gen === this.gen && !this.paused;
  }

  private end(gen: number, state: FarmState): FarmState {
    if (gen !== this.gen && state !== 'stopped') return this.state;
    this.state = state;
    this.stats.finishedAt = this.now();
    // Track RF43: a run that stops or fails says the farmland it leaves empty (Realm check 40: 381 72 -37 left so, unsaid)
    this.leftNote = (state === 'stopped' || state === 'failed') && !this.opts?.only ? this.leftAtStop() : '';
    const again = this.stats.plantAgain > 0 ? ` (${this.stats.plantAgain} planted again at once)` : '';
    // (Track RF61: the drops the collects gave up, once a run: before, a line each collect)
    const t = this.pickTally;
    const gaveUp = t.left.size || t.level.size ? `; drops given up by the pickups: ${t.level.size} on a level no walk reached, ${t.left.size} left where they lay before` : '';
    this.log.info(`${this.summary()}; ${this.stats.plantRejected} plantings rejected${again}, ${this.stats.settleTicks} ticks waited for pickups, ${this.stats.biteTicks} for bites${gaveUp}${this.lastError ? ` (${this.lastError})` : ''}`);
    for (const fn of [...this.doneFns]) fn(state);
    return state;
  }

  private async run(gen: number): Promise<FarmState> {
    const o = this.opts!;
    if (o.route && o.follow) return this.runRoute(gen);
    const radius = o.radius ?? 8;
    const minFree = o.minFreeSlots ?? 2;
    let depositFails = 0;
    /** Track RF38: steps down a terrace since the last stand chosen (MAX_LANDINGS: then the work is left). */
    let landings = 0;
    /** Following: the scan centres (the start first). */
    const areas: Vec3[] = [{ ...o.center }];
    this.areas = areas;
    while (this.alive(gen)) {
      if (o.maxRounds !== undefined && this.stats.rounds >= o.maxRounds) return this.end(gen, 'idle');
      if (this.paused) {
        this.state = 'paused';
        await this.d.waitTicks(5);
        continue;
      }
      if (!this.d.ready()) {
        this.state = 'waiting';
        await this.d.waitTicks(20);
        continue;
      }
      const inv = this.d.world.inventory;
      if (inv.freeSlots().length < minFree) {
        // the deposit keeps the seeds the empty farmland in view wants, so look first (and say what is there)
        const known = this.scanNow(areas, radius);
        if (!this.foundSaid) this.sayFound(known, radius);
      }
      if (inv.freeSlots().length < minFree && this.depositables().length > 0) {
        const chest = this.findChest();
        const trip = chest ? undefined : await this.tripHome(gen);
        if (!this.alive(gen)) break;
        if (trip === 'ok') continue;
        if (trip === 'refused') {
          this.lastError = this.tripWhy;
          return this.end(gen, 'failed');
        }
        if (!chest) {
          if (this.badChests.size > 0) return this.depositStop(gen, true); // Track PF1 (F3): every chest near tried
          this.state = 'full';
          this.lastError = 'inventory full and no chest';
          this.log.warn(`farm: ${this.lastError}; waiting`);
          if (!this.fullSaid) this.say(`farm: inventory full and no chest within ${radius + 16} to store the harvest in; waiting`);
          this.fullSaid = true;
          await this.sleep(gen, o.waitTicks ?? 1200);
          continue;
        }
        const ok = await this.depositTrip(gen, chest);
        if (!this.alive(gen)) break;
        if (this.paused) continue; // pre-empted on the way: not a failed trip
        if (!ok && this.chestDropped) continue; // Track RF43: the next chest (or home) at once, no failure in a row
        if (!ok && this.walkCut) continue; // Track RF59: a walk cut by fights is no failed trip
        if (!ok) {
          if (++depositFails >= 3) return this.depositStop(gen);
          await this.d.waitTicks(40);
        } else depositFails = 0;
        continue;
      }

      this.state = 'scan';
      this.stats.rounds++;
      const scan = this.scanNow(areas, radius);
      // farmland seen this run that is dirt now (trampled): re-tilled and replanted when a hoe is carried
      const work = o.only ? [] : [...this.workOf(scan), ...(this.hoe() ? this.trampled().map((cell) => ({ kind: 'till' as const, cell })) : [])];
      if (!this.foundSaid) {
        if (o.only) this.foundSaid = true; // (Track FD1: one other crop only: the farmland is not its business)
        else this.sayFound(scan, radius, work);
      }
      if (work.length === 0) {
        // anything left on the ground in the field? (following: around the bot, which is where it last worked)
        const dropsAt = o.follow ? (this.d.position() ?? o.center) : o.center;
        if (this.dropsNear(dropsAt, radius + 2) && inv.freeSlots().length > 0) {
          const swept = await this.sweepDrops(gen, dropsAt, radius + 2, true);
          if (!this.alive(gen)) break;
          if (swept > 0) continue;
          this.state = 'collect';
          this.stats.collectRounds++;
          // dropsNear looks in a square; the collect radius is a circle: cover the square's corners (a
          // drop in a corner of a 9 x 9 field was 6.4 blocks from the centre and stayed there)
          const c = await this.d.skills.collect(Math.ceil((radius + 2) * Math.SQRT2), 300, { origin: dropsAt, filter: (i) => FARM_ITEMS.has(i.name), avoidFarmlandDrops: true, ...this.pickups() });
          this.addCollected(c);
          if (!this.alive(gen)) break;
          if (c.pickedUp > 0) continue;
        }
        // Track FD1: the other crops near the field (melons, pumpkins, sugar cane, berries, cocoa, nether wart)
        if ((await this.extraPass(gen, radius, minFree, scan.cells.length)) === 'again') continue;
        if (!this.alive(gen)) break;
        // out of a seed with empty farmland left: take it back (the farm's chest, then the home chests)
        if (o.refill && (await this.refill(gen, minFree))) continue;
        if (!this.alive(gen)) break;
        if (this.paused) continue;
        this.outcome = o.only ? this.onlyLine(o.only, radius) : this.leftLine(scan);
        this.onlyRun = o.only !== undefined; // (Track RF28: the outcome says that crop's harvest)
        if (o.follow) {
          this.log.info(`farm: ${this.outcome} (${scan.cells.length} farmland in ${areas.length} area${areas.length === 1 ? '' : 's'}, ${scan.growing.length} growing)`);
          const before = this.emptyKeys(scan);
          await this.stashSurplus(gen);
          if (!this.alive(gen)) break;
          if (this.lateLook(before, () => this.scanNow(areas, radius))) continue;
          return this.end(gen, 'done');
        }
        this.state = 'waiting';
        this.stats.waits++;
        this.cellFails.clear();
        this.standFails.clear();
        this.noSeed.clear(); // a chest may hold the seed by the next scan
        this.log.info(`farm: nothing to do (${scan.cells.length} farmland, ${scan.growing.length} growing); next scan in ${o.waitTicks ?? 1200} ticks`);
        await this.sleep(gen, o.waitTicks ?? 1200);
        continue;
      }

      // far from the field (back from a take at home, after a flee) the bot walks there first: no stand is
      // planned from afar (each plan would search the way the whole distance)
      if (await this.walkToField(gen, work)) continue;
      if (!this.alive(gen)) break;
      const stand = this.chooseStand(work, o.reachMargin ?? 0.35);
      const aim = stand ? undefined : this.dropAim;
      if (aim) {
        // Track RF38: the only way to the best stand drops onto farmland: a step down with the landing prepared, then again
        const at = `the stand at ${aim.stand.x} ${aim.stand.y} ${aim.stand.z}`;
        const down = landings < MAX_LANDINGS ? await this.dropDown(gen, { type: 'block', p: { x: aim.stand.x, y: aim.stand.y, z: aim.stand.z } }, aim.bound, at) : this.noDrop(LANDINGS_DONE);
        if (!this.alive(gen)) break;
        if (down === 'down') {
          landings++;
          continue;
        }
        if (down === 'none') {
          this.shutLevel(aim.stand.y);
          this.dropLeftOf(aim.keys, at);
        }
      } else if (stand) landings = 0;
      if (!stand) {
        this.stats.failures++;
        // only the work the refused cells were chosen for: the rest of a big field is tried next round (a Realm
        // terraced field: failing every item ended the job after 94 of 1491 cells)
        for (const w of this.refusedWork.length ? this.refusedWork : work) this.failCell(w.cell);
        this.log.warn(`farm: no standing cell reaches ${this.refusedWork.length || work.length} of ${work.length} work items`);
        await this.d.waitTicks(20);
        continue;
      }
      this.noteFieldMove(scan, stand, o);
      this.state = 'walk';
      // a farm never digs a way to its own field (digWay false), and the walk keeps to the bound its plan had
      const g = await this.d.skills.goto({ type: 'block', p: { x: stand.x, y: stand.y, z: stand.z } }, { timeoutTicks: 2400, avoidFarmlandDrops: true, digWay: false, ...(this.standWay !== undefined ? { maxWay: this.standWay } : {}) });
      if (!this.alive(gen)) break;
      if (!g.ok) {
        if (g.reason === 'interrupted') {
          await this.d.waitTicks(10);
          continue;
        }
        this.stats.standFailures++;
        const k = `${stand.x},${stand.y},${stand.z}`;
        if (g.reason === 'unreachable') {
          // no walk without digging: this stand is left for the run (until a wait), the next round picks another
          this.standFails.set(k, 2);
          this.stats.walksRefused++;
          this.walkNote(`farm: no walk to the stand at ${stand.x} ${stand.y} ${stand.z} without digging; trying the next one`);
        } else this.standFails.set(k, (this.standFails.get(k) ?? 0) + 1);
        this.log.warn(`farm: goto ${k}: ${g.reason}${g.note ? ` (${g.note})` : ''}`);
        continue;
      }
      if (stand.sunk) this.stats.sunkStands++;
      this.stats.stands++;
      const did = (): number => this.stats.harvested + this.stats.planted + this.stats.tilled + this.stats.holes + this.stats.boneMealUsed;
      const before = did();
      await this.workHere(gen, scan, work.filter((w) => w.kind === 'till').map((w) => w.cell), stand);
      // a stand where nothing got done (a planting refused for the body next to the cell: a 3 x 3 plot's dry
      // middle reached every cell and was chosen again for ever) counts as a failed stand, so the next round stands elsewhere
      if (this.alive(gen) && !this.paused && did() === before) {
        const k = `${stand.x},${stand.y},${stand.z}`;
        this.standFails.set(k, (this.standFails.get(k) ?? 0) + 1);
        this.log.info(`farm: nothing done standing at ${k} (${work.length} work items chosen for it)`);
      }
      // following: where it worked is scanned from now on (the field beyond the start's radius comes into view)
      const at = this.d.position();
      if (o.follow && at) addArea(areas, at, o.center, radius, o.maxRange ?? FARM_FOLLOW_RANGE);
    }
    return this.state;
  }

  // ---- decision 0142: the whole field, planned once, worked along its route ------------------------------

  /** The field this run works (grows as more of it loads). */
  field: Field = emptyField();
  /** The route being walked and the stand it is at (status, tests). */
  route: RoutePlan | undefined;
  routeAt = 0;
  private planSaid = false;
  private lastProgress = 0;

  /** A column next to one at height `y`, for floodField: loaded blocks first-hand, else the cache's remembered surface. */
  classifyColumn(x: number, z: number, y: number): ColumnKind {
    const at = (yy: number) => this.d.world.blockAt({ x, y: yy, z });
    const here = at(y);
    if (here === undefined) {
      const s = this.d.surfaceAt?.(x, z);
      if (!s) return { kind: 'unknown' };
      const soil = s.name === FARMLAND ? s.y : cropOf(s.name) ? s.y - 1 : undefined;
      if (soil !== undefined && Math.abs(soil - y) <= 1) return { kind: 'field', y: soil };
      return s.y > y ? { kind: 'stop' } : { kind: 'gap', y };
    }
    for (const yy of [y, y + 1, y - 1]) if (at(yy)?.name === FARMLAND) return { kind: 'field', y: yy };
    const over = at(y + 1);
    if (over === undefined) return { kind: 'unknown' };
    // a block over the field's level (a fence, a wall, a hedge, a bank) ends the field; a path, water, grass or a hole does not
    if (over.boxes.length > 0) return { kind: 'stop' };
    return { kind: 'gap', y };
  }

  /** Fill the field from the farmland within the radius of the start (the field grows into `this.field`). */
  private fillField(radius: number, range: number): Field {
    const o = this.opts!;
    const starts = this.scan(o.center, radius).cells.map((c) => c.soil);
    return floodField(starts, { classify: (x, z, y) => this.classifyColumn(x, z, y), origin: o.center, maxRange: range }, this.field);
  }

  /** Every cell of the field as it is now (memory and the deposit's wants kept as by a scan). */
  private scanWhole(field: Field): FieldScan {
    const w = this.d.world;
    const cells: FieldCell[] = [];
    for (const [k, soil] of field.cells) {
      const c = fieldCell((p) => w.blockAt(p), soil, this.memory.get(k));
      if (c.kind && c.state !== 'empty') this.memory.set(k, c.kind);
      this.soils.set(k, soil);
      cells.push(c);
    }
    this.noteLost(cells);
    // empty cells with no crop known take the field's commonest crop, else (as following) the seed carried most
    const counts = new Map<CropDef, number>();
    for (const c of cells) if (c.kind && c.state !== 'empty') counts.set(c.kind, (counts.get(c.kind) ?? 0) + 1);
    const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const carried = this.carriedCrop();
    for (const c of cells) {
      if (c.state !== 'empty') continue;
      c.kind ??= common;
      if (!c.kind || this.d.world.inventory.count(c.kind.seed) === 0) c.kind = carried ?? c.kind;
    }
    const scan = { cells, mature: cells.filter((c) => c.state === 'mature'), growing: cells.filter((c) => c.state === 'growing'), empty: cells.filter((c) => c.state === 'empty') };
    const wants = new Map<string, number>();
    for (const c of scan.empty) {
      if ((this.cellFails.get(posKey(c.soil)) ?? 0) >= (this.opts?.cellAttempts ?? 3)) continue;
      const seed = this.seedFor(c);
      if (seed) wants.set(seed, (wants.get(seed) ?? 0) + 1);
    }
    // Track RF46: the cells to till and plant again (trampled, or lost since an earlier run) want their seed too
    for (const c of this.hoe() ? this.trampled() : []) {
      const seed = this.seedFor(c);
      if (seed) wants.set(seed, (wants.get(seed) ?? 0) + 1);
    }
    this.wants = wants;
    return this.once(scan);
  }

  /**
   * Track RF43 (Realm check 40): with `follow` (a `!farm` run) a ripe crop is work only when the run first saw its cell
   * ripe (`owed`); one that ripened since is moved to `growing` (its state stays `mature`: the end line counts it) and
   * left for the next run. On the Realm a field of 1 611 farmland ripened about as fast as the bot worked it (about 34
   * cells a minute, a round about 47 minutes): run 1 made 16 passes in 38 minutes, the later ones for the 9 to 46 cells
   * that had ripened since the pass before, and run 2 was stopped by hand after 27 minutes; neither reached the end check.
   * Empty, trampled and bone-mealed cells stay work as before.
   */
  private once(scan: FieldScan): FieldScan {
    if (!this.opts?.follow) return scan;
    for (const c of scan.cells) {
      const k = posKey(c.soil);
      if (this.firstSeen.has(k) || (c.state !== 'mature' && c.state !== 'growing' && c.state !== 'empty')) continue;
      this.firstSeen.add(k);
      if (c.state === 'mature') this.owed.add(k);
    }
    const later = scan.mature.filter((c) => !this.owed.has(posKey(c.soil)));
    if (later.length === 0) return scan;
    return { ...scan, mature: scan.mature.filter((c) => this.owed.has(posKey(c.soil))), growing: [...scan.growing, ...later] };
  }

  /** Track RF43: of a scan (once), the ripe crops left for the next run. */
  private ripeLater(scan: FieldScan): number {
    return scan.growing.filter((c) => c.state === 'mature').length;
  }

  /** Standing cells round the work cells and the cells each reaches (plant and harvest reach, with the margin). */
  standOptions(cells: ReadonlyMap<string, Vec3>, margin: number): StandOption[] {
    const blockAt = (p: Vec3) => this.d.world.blockAt(p);
    const byCol = new Map<string, Vec3[]>();
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const c of cells.values()) {
      (byCol.get(`${c.x},${c.z}`) ?? byCol.set(`${c.x},${c.z}`, []).get(`${c.x},${c.z}`)!).push(c);
      x0 = Math.min(x0, c.x);
      x1 = Math.max(x1, c.x);
      z0 = Math.min(z0, c.z);
      z1 = Math.max(z1, c.z);
      y0 = Math.min(y0, c.y);
      y1 = Math.max(y1, c.y);
    }
    const out: StandOption[] = [];
    for (let x = x0 - 4; x <= x1 + 4; x++) {
      for (let z = z0 - 4; z <= z1 + 4; z++) {
        // only columns with a cell within 5
        let near = false;
        for (let dx = -5; dx <= 5 && !near; dx++) for (let dz = -5; dz <= 5 && !near; dz++) if (byCol.has(`${x + dx},${z + dz}`)) near = true;
        if (!near) continue;
        for (let y = y0 - 1; y <= y1 + 2; y++) {
          if ((this.standFails.get(`${x},${y},${z}`) ?? 0) >= 2 || this.levelShut(y)) continue;
          const feet = this.d.stand(x, y, z);
          if (feet === undefined || !Number.isFinite(feet)) continue;
          const eye = eyeAt(x, feet, z);
          const reach: string[] = [];
          let low = Infinity;
          for (let dx = -5; dx <= 5; dx++)
            for (let dz = -5; dz <= 5; dz++) {
              if (!dx && !dz) continue; // never the cell the body stands in
              for (const soil of byCol.get(`${x + dx},${z + dz}`) ?? []) {
                const cell: FieldCell = { soil, crop: { x: soil.x, y: soil.y + 1, z: soil.z }, state: 'empty', kind: undefined, growth: undefined };
                if (!workInReach(eye, 'plant', cell, margin) || !workInReach(eye, 'harvest', cell, margin)) continue;
                reach.push(posKey(soil));
                low = Math.min(low, soil.y);
              }
            }
          if (reach.length === 0) continue;
          out.push({ x, y, z, feet, onFarmland: blockAt(floorOf(x, y, z, feet))?.name === FARMLAND, sunk: isSunk(feet, low), reach });
        }
      }
    }
    return out;
  }

  /** The cells of `scan` with work now (harvest, plant with a seed carried, bone meal), and trampled ones to till. */
  private routeWork(scan: FieldScan): Work[] {
    return [...this.workOf(scan), ...(this.hoe() ? this.trampled().map((cell) => ({ kind: 'till' as const, cell })) : [])];
  }

  /** `field of 1 678 farmland (62 x 31): 1 128 to plant, 0 to harvest, 550 growing; needs 1 128 carrot, carrying 346`. */
  private fieldLine(field: Field, scan: FieldScan, plan?: RoutePlan, cells?: number, routeOnly = false): string {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const c of field.cells.values()) {
      minX = Math.min(minX, c.x);
      maxX = Math.max(maxX, c.x);
      minZ = Math.min(minZ, c.z);
      maxZ = Math.max(maxZ, c.z);
    }
    const inv = this.d.world.inventory;
    const unloaded = scan.cells.length - scan.empty.length - scan.mature.length - scan.growing.length;
    // Track RF46: cells to till first (trampled, or farmland lost since an earlier run) are to plant too: run 2 on the
    // Realm said `0 to plant` with 3 lost cells it then tilled and planted
    const till = this.hoe() ? this.trampled().length : 0;
    const need = [...this.wants].map(([seed, n]) => `${countText(n)} ${seed}, carrying ${countText(inv.count(seed))}`);
    const head = `farm: field of ${countText(field.cells.size)} farmland (${maxX - minX + 1} x ${maxZ - minZ + 1}): ${countText(scan.empty.length + till)} to plant${till ? ` (${countText(till)} to till first)` : ''}, ${countText(scan.mature.length)} to harvest, ${countText(scan.growing.length)} growing${unloaded ? `, ${countText(unloaded)} not in view` : ''}${field.frontier.size ? '; it goes on out of view' : ''}`;
    const route = plan ? `; route of ${plan.stands.length} stand${plan.stands.length === 1 ? '' : 's'}, ${aboutText(routeSeconds(plan, cells ?? 0))}` : '';
    // the field said already (before a deposit): only the route and the need
    if (routeOnly && plan) return `farm: ${route.slice(2)}${need.length ? `; needs ${need.join('; ')}` : ''}`;
    return `${head}${route}${need.length ? `; needs ${need.join('; ')}` : ''}`;
  }

  /** Work the field along planned routes (see FarmOptions.route): a pass plans the cells with work, then walks its stands. */
  private async runRoute(gen: number): Promise<FarmState> {
    const o = this.opts!;
    const radius = o.radius ?? 8;
    const minFree = o.minFreeSlots ?? 2;
    const range = o.maxRange ?? FIELD_RANGE;
    const margin = o.reachMargin ?? 0.35;
    this.areas = [{ ...o.center }];
    this.field = emptyField();
    this.route = undefined;
    this.routeAt = 0;
    this.planSaid = false;
    this.lastProgress = this.now();
    let depositFails = 0;
    let idle = 0;
    const did = (): number => this.stats.harvested + this.stats.planted + this.stats.tilled + this.stats.holes + this.stats.boneMealUsed;
    while (this.alive(gen)) {
      if (o.maxRounds !== undefined && this.stats.rounds >= o.maxRounds) return this.end(gen, 'idle');
      if (this.paused) {
        this.state = 'paused';
        await this.d.waitTicks(5);
        continue;
      }
      if (!this.d.ready()) {
        this.state = 'waiting';
        await this.d.waitTicks(20);
        continue;
      }
      if (this.tripWhy) {
        this.lastError = this.tripWhy;
        return this.end(gen, 'failed');
      }
      this.state = 'scan';
      const field = this.fillField(radius, range);
      const scan = this.scanWhole(field);
      const inv = this.d.world.inventory;
      if (inv.freeSlots().length < minFree && this.depositables().length > 0) {
        if (!this.foundSaid) {
          this.foundSaid = true;
          this.say(this.fieldLine(field, scan));
        }
        const r = await this.depositRound(gen, radius);
        if (!this.alive(gen)) break;
        if (r === 'stop') return this.depositStop(gen, true);
        if (r === 'failed' && ++depositFails >= 3) return this.depositStop(gen);
        if (r === 'ok') depositFails = 0;
        continue;
      }
      const work = o.only ? [] : this.routeWork(scan);
      if (work.length === 0 || idle >= 3) {
        if (!this.foundSaid) {
          this.foundSaid = true;
          if (!o.only && (field.cells.size || !this.extraNear(radius))) this.say(field.cells.size ? this.fieldLine(field, scan) : foundLine(scan, [], `${radius} of ${Math.floor(o.center.x)} ${Math.floor(o.center.y)} ${Math.floor(o.center.z)}`));
        }
        // drops left in the field, then the seed taken back for empty cells, then the end
        const here = this.d.position();
        if (here && this.dropsNear(here, radius + 2) && inv.freeSlots().length > 0) {
          const swept = await this.sweepDrops(gen, here, radius + 2, true);
          if (!this.alive(gen)) break;
          if (swept > 0) continue;
          this.state = 'collect';
          this.stats.collectRounds++;
          const c = await this.d.skills.collect(Math.ceil((radius + 2) * Math.SQRT2), 300, { origin: here, filter: (i) => FARM_ITEMS.has(i.name), avoidFarmlandDrops: true, ...this.pickups() });
          this.addCollected(c);
          if (!this.alive(gen)) break;
          if (c.pickedUp > 0) continue;
        }
        // Track FD1: the other crops near the field
        if ((await this.extraPass(gen, radius, minFree, field.cells.size)) === 'again') continue;
        if (!this.alive(gen)) break;
        if (o.refill && (await this.refill(gen, minFree))) {
          idle = 0;
          continue;
        }
        if (!this.alive(gen)) break;
        if (this.paused) continue;
        this.outcome = o.only ? this.onlyLine(o.only, radius) : this.leftLine(scan);
        this.onlyRun = o.only !== undefined; // (Track RF28: the outcome says that crop's harvest)
        if (field.capped) this.outcome += `; the field goes on past what one run takes (${range} from the start, ${countText(FIELD_MAX)} cells)`;
        this.log.info(`farm: ${this.outcome} (field of ${field.cells.size} farmland, ${scan.growing.length} growing, ${this.stats.routePasses} route passes)`);
        const before = this.emptyKeys(scan);
        await this.stashSurplus(gen);
        if (!this.alive(gen)) break;
        if (this.lateLook(before, () => this.scanWhole(field))) {
          idle = 0;
          continue;
        }
        return this.end(gen, 'done');
      }
      // the seed need up front: out of a seed the empty cells want, take it back before the walk
      if (o.refill && [...this.wants].some(([seed]) => inv.count(seed) === 0 && !this.noSeed.has(seed)) && (await this.refill(gen, minFree))) continue;
      if (!this.alive(gen)) break;
      const cells = new Map<string, Vec3>(work.map((w) => [posKey(w.cell.soil), w.cell.soil]));
      const plan = planRoute(cells, this.standOptions(cells, margin), this.d.position());
      this.stats.routePasses++;
      this.stats.routeStands += plan.stands.length;
      this.route = plan;
      this.routeAt = 0;
      if (!this.planSaid) {
        this.planSaid = true;
        this.say(this.fieldLine(field, scan, plan, cells.size, this.foundSaid));
        this.foundSaid = true;
      } else this.log.info(`farm: route pass ${this.stats.routePasses}: ${plural(cells.size, 'cell')} with work, ${plural(plan.stands.length, 'stand')}, ${plan.uncovered.length} out of reach of any stand`);
      for (const k of plan.uncovered) this.failCellKey(k);
      const before = did();
      await this.followRoute(gen, plan, field, margin, radius, range);
      if (!this.alive(gen)) break;
      // a pass that did nothing: its cells count a failure each, so three such passes end the run (never for ever)
      if (!this.paused && did() === before) {
        idle++;
        for (const w of work) this.failCell(w.cell);
      } else idle = 0;
    }
    return this.state;
  }

  private failCellKey(k: string): void {
    this.cellFails.set(k, (this.cellFails.get(k) ?? 0) + 1);
  }

  /** The inventory is full: say it and store what the field does not want (depositPlan). */
  private async depositRound(gen: number, radius: number): Promise<'ok' | 'failed' | 'next' | 'stop' | 'none'> {
    const chest = this.findChest();
    const trip = chest || this.tripWhy ? undefined : await this.tripHome(gen);
    if (trip) return trip === 'ok' ? 'ok' : 'failed';
    if (this.tripWhy) return 'failed';
    if (!chest) {
      if (this.badChests.size > 0) return 'stop'; // Track PF1 (F3): every chest near tried
      this.state = 'full';
      this.lastError = 'inventory full and no chest';
      this.log.warn(`farm: ${this.lastError}; waiting`);
      if (!this.fullSaid) this.say(`farm: inventory full and no chest within ${radius + 16} to store the harvest in; waiting`);
      this.fullSaid = true;
      await this.sleep(gen, this.opts?.waitTicks ?? 1200);
      return 'none';
    }
    const ok = await this.depositTrip(gen, chest);
    if (!this.alive(gen) || this.paused) return 'none';
    // Track RF43: the chest was dropped (full, no way to it, ...): the next one (or the trip home) at once, no failure
    // counted. On the Realm the third failure in a row stopped the run with every field chest full and a home to go to.
    if (!ok && this.chestDropped) return 'next';
    if (!ok && this.walkCut) return 'none'; // Track RF59: a walk cut by fights is no failed trip
    if (!ok) {
      await this.d.waitTicks(40);
      return 'failed';
    }
    // (a full chest that took part of the harvest is dropped too: the inventory may still be full)
    return 'ok';
  }

  /** Walk the route's stands in order; at each, everything in reach. Grows the route when more of the field loads. */
  private async followRoute(gen: number, plan: RoutePlan, field: Field, margin: number, radius: number, range: number): Promise<void> {
    const o = this.opts!;
    const minFree = o.minFreeSlots ?? 2;
    const w = this.d.world;
    const planned = new Set<string>();
    for (const s of plan.stands) for (const k of s.reach) planned.add(k);
    let unloaded = [...field.cells].filter(([, p]) => w.blockAt(p) === undefined).map(([k]) => k);
    for (let i = 0; i < plan.stands.length; i++) {
      this.routeAt = i;
      if (!this.alive(gen)) return;
      while (this.paused && this.alive(gen)) {
        this.state = 'paused';
        await this.d.waitTicks(5);
      }
      if (!this.alive(gen)) return;
      if (!this.d.ready()) {
        await this.d.waitTicks(20);
        i--;
        continue;
      }
      if (o.maxRounds !== undefined && this.stats.rounds >= o.maxRounds) return;
      const st = plan.stands[i]!;
      // the cells of this stand as they are now
      const near = new Map<string, Vec3>();
      for (const [k, p] of field.cells) if (Math.abs(p.x - st.x) <= 6 && Math.abs(p.z - st.z) <= 6) near.set(k, p);
      const scan = this.scanOf(near);
      const mine = new Set(st.reach);
      const work = this.routeWork(scan).filter((x) => mine.has(posKey(x.cell.soil)));
      if (work.length === 0) continue;
      this.stats.rounds++;
      if (w.inventory.freeSlots().length < minFree && this.depositables().length > 0) {
        const r = await this.depositRound(gen, radius);
        if (r === 'failed' || r === 'stop' || !this.alive(gen)) return; // the pass ends; the next one plans from where the bot is
        i--;
        continue;
      }
      // out of a seed this stand's empty cells want: take it back first (the route goes on from here)
      if (o.refill && scan.empty.some((c) => mine.has(posKey(c.soil)) && this.seedFor(c) && w.inventory.count(this.seedFor(c)!) === 0 && !this.noSeed.has(this.seedFor(c)!))) {
        if (await this.refill(gen, minFree)) {
          i--;
          continue;
        }
        if (!this.alive(gen)) return;
      }
      // Track FM1: a stand planned on a cell that changed since (on a trampled cell this pass tilled and planted again) is
      // no stand now: its cells go to the next pass, planned from the field as it is (not a refused walk)
      if (Number.isNaN(this.d.stand(st.x, st.y, st.z))) {
        this.log.info(`farm: the stand at ${st.x} ${st.y} ${st.z} is no stand now (the ground changed); its cells go to the next pass`);
        continue;
      }
      this.noteFieldMove(scan, { ...st, sunk: st.sunk, work, score: 0, dist: 0, onFarmland: st.onFarmland }, o, field.cells);
      this.state = 'walk';
      const cells = new Map(work.map((x) => [posKey(x.cell.soil), x.cell.soil]));
      const at = await this.walkToStand(gen, st, () => this.standOptions(cells, margin).filter((o) => !o.sunk && work.every((x) => o.reach.includes(posKey(x.cell.soil)))));
      if (!at) {
        if (this.paused) i--; // pre-empted on the way: the same stand after the resume
        continue;
      }
      await this.workHere(gen, scan, work.filter((x) => x.kind === 'till').map((x) => x.cell), at);
      if (this.paused) {
        i--;
        continue;
      }
      this.progressNote(plan, i);
      // more of the field in view: fill again and append stands for the new cells with work
      const grown = unloaded.filter((k) => w.blockAt(field.cells.get(k)!) !== undefined);
      if (grown.length || [...field.frontier.values()].some((f) => w.blockAt({ x: f.x, y: f.y, z: f.z }) !== undefined || this.d.surfaceAt?.(f.x, f.z))) {
        const size = field.cells.size;
        this.fillField(radius, range);
        unloaded = [...field.cells].filter(([, p]) => w.blockAt(p) === undefined).map(([k]) => k);
        const more = new Map<string, Vec3>();
        const fresh = this.scanOf(field.cells);
        for (const x of this.routeWork(fresh)) {
          const k = posKey(x.cell.soil);
          if (!planned.has(k)) more.set(k, x.cell.soil);
        }
        if (more.size) {
          const ext = planRoute(more, this.standOptions(more, margin), this.d.position());
          for (const s of ext.stands) for (const k of s.reach) planned.add(k);
          plan.stands.push(...ext.stands);
          plan.walk += ext.walk;
          this.stats.routeStands += ext.stands.length;
          this.log.info(`farm: the field grew from ${size} to ${field.cells.size} farmland: ${more.size} more cells with work, ${plural(ext.stands.length, 'stand')} appended`);
        }
      }
    }
    this.routeAt = plan.stands.length;
  }

  /** A FieldScan of these cells as they are now (the memory's crops for empty ones; no wants changed). */
  private scanOf(cells: ReadonlyMap<string, Vec3>): FieldScan {
    const w = this.d.world;
    const carried = this.carriedCrop();
    const out: FieldCell[] = [];
    for (const [k, soil] of cells) {
      const c = fieldCell((p) => w.blockAt(p), soil, this.memory.get(k));
      if (c.kind && c.state !== 'empty') this.memory.set(k, c.kind);
      if (c.state === 'empty' && (!c.kind || w.inventory.count(c.kind.seed) === 0)) c.kind = carried ?? c.kind;
      out.push(c);
    }
    return this.once({ cells: out, mature: out.filter((c) => c.state === 'mature'), growing: out.filter((c) => c.state === 'growing'), empty: out.filter((c) => c.state === 'empty') });
  }

  /**
   * The walk to a route's stand: planned first within its bound (the cheap one, then the long one), never digging, no
   * fall onto farmland (Track RF37; before, Track FM1 took one terrace down as a last resort, unprepared, and the
   * Realm's carrot field lost 2 cells), a stand in a hole only with a way out. Track RF38: when the only way drops onto
   * farmland, a terrace at a time down it with the landing prepared (`dropDown`, up to MAX_LANDINGS), then planned
   * again. Undefined when no walk gets there (the stand is left; its cells go to the next pass, or are said left when the
   * only way drops onto farmland and no step down could be made); else the stand walked to.
   * Track RF51 (Realm check 47): with no walk within the cheap bound, `others` (the stands that reach every cell this one
   * was to work) are planned within theirs before the long bound (`otherStand`): on the Realm the route chose a stand on
   * a machine's wall by the field (a stand on the farmland costs 4 cells in the route's score) and walked 139 blocks round
   * to it for one cell, then found no walk back onto the field from it; a stand on the farmland beside the cell was
   * within the cheap bound.
   */
  private async walkToStand(gen: number, stand: StandOption, others?: () => StandOption[]): Promise<StandOption | undefined> {
    let st = stand;
    let k = `${st.x},${st.y},${st.z}`;
    const blockAt = (p: Vec3) => this.d.world.blockAt(p);
    let pos = this.d.position();
    let dist = pos ? Math.hypot(st.x + 0.5 - pos.x, st.feet - pos.y, st.z + 0.5 - pos.z) : 0;
    let bound = wayBound(dist, true);
    let blocks = dist;
    // Track RF38: a way that only drops onto farmland is stepped down a terrace at a time (dropDown), then planned again
    for (let landings = 0; this.d.plan; landings++) {
      pos = this.d.position();
      dist = pos ? Math.hypot(st.x + 0.5 - pos.x, st.feet - pos.y, st.z + 0.5 - pos.z) : 0;
      blocks = dist;
      let ok = false;
      const tried: string[] = []; // what each pass found, for the log line of a refusal
      // the cheap bound, then (Track RF51) another stand within its cheap bound, then the long one
      for (const pass of ['cheap', 'other', 'long'] as const) {
        if (pass === 'other') {
          const other = landings === 0 && others ? this.otherStand(st, others(), blockAt) : undefined;
          if (!other) {
            if (landings === 0 && others) tried.push('other stands none');
            continue;
          }
          this.log.info(`farm: no walk to the stand at ${k.replace(/,/g, ' ')} within ${bound} blocks; the stand at ${other.stand.x} ${other.stand.y} ${other.stand.z} reaches its cells within ${other.bound} (${Math.round(other.blocks)} blocks)`);
          this.stats.otherStands++;
          st = other.stand;
          k = `${st.x},${st.y},${st.z}`;
          bound = other.bound;
          blocks = other.blocks;
          ok = true;
          break;
        }
        const long = pass !== 'cheap';
        bound = wayBound(dist, long);
        const p = this.d.plan({ type: 'block', p: { x: st.x, y: st.y, z: st.z } }, { maxWay: bound });
        if (p?.status !== 'found') {
          tried.push(`${pass} ${p?.status ?? 'no plan'}`);
          continue;
        }
        const fall = farmlandDrop(p.path, blockAt);
        if (fall > SAFE_FALL) {
          this.stats.trampleRoutesRefused++;
          tried.push(`${pass} falls ${fall.toFixed(2)} onto farmland`);
          continue;
        }
        if (st.sunk && pos) {
          const out = this.d.plan({ type: 'near', p: pos, r: 2 }, { from: { x: st.x + 0.5, y: st.feet, z: st.z + 0.5 }, maxWay: bound });
          if (out?.status !== 'found' || farmlandDrop(out.path, blockAt) > SAFE_FALL) {
            tried.push(`${pass} no way out of the hole`);
            continue;
          }
        }
        blocks = p.blocks ?? dist;
        ok = true;
        break;
      }
      if (ok) break;
      if (landings < MAX_LANDINGS && !st.sunk) {
        const down = await this.dropDown(gen, { type: 'block', p: { x: st.x, y: st.y, z: st.z } }, bound, `the stand at ${st.x} ${st.y} ${st.z}`);
        if (down === 'stop') return undefined;
        if (down === 'down') continue;
      } else this.noDrop(st.sunk ? 'the stand is in a hole' : LANDINGS_DONE);
      this.stats.walksRefused++;
      this.standFails.set(k, 2);
      const drop = this.onlyDrop({ type: 'block', p: { x: st.x, y: st.y, z: st.z } }, bound);
      if (drop) {
        this.shutLevel(st.y);
        this.dropLeftOf(st.reach, `the stand at ${st.x} ${st.y} ${st.z}`);
      }
      this.log.info(`farm: no walk to the stand at ${st.x} ${st.y} ${st.z} within ${bound} blocks without digging or a fall onto farmland (${tried.join(', ')}${drop ? '; the only way drops onto farmland' : ''})`);
      return undefined;
    }
    const g = await this.d.skills.goto({ type: 'block', p: { x: st.x, y: st.y, z: st.z } }, { timeoutTicks: 2400, avoidFarmlandDrops: true, digWay: false, maxWay: bound });
    if (!this.alive(gen)) return undefined;
    if (!g.ok) {
      if (g.reason === 'interrupted') return undefined;
      this.stats.standFailures++;
      if (g.reason === 'unreachable') {
        this.standFails.set(k, 2);
        this.stats.walksRefused++;
        this.walkNote(`farm: no walk to the stand at ${st.x} ${st.y} ${st.z} without digging; going on with the next one`);
      } else this.standFails.set(k, (this.standFails.get(k) ?? 0) + 1);
      this.log.warn(`farm: goto ${k}: ${g.reason}${g.note ? ` (${g.note})` : ''}`);
      return undefined;
    }
    this.stats.stands++;
    this.stats.walked += blocks;
    if (st.sunk) this.stats.sunkStands++;
    return st;
  }

  /**
   * Track RF51: of `options` (stands that reach every cell `st` was to work), the nearest STAND_OTHER_TRIES at most
   * planned within each one's cheap bound, no fall onto farmland: the first found, with its bound and walk.
   */
  private otherStand(st: StandOption, options: readonly StandOption[], blockAt: (p: Vec3) => BlockInfo | undefined): { stand: StandOption; bound: number; blocks: number } | undefined {
    const pos = this.d.position();
    if (!pos || !this.d.plan) return undefined;
    const dist = (o: StandOption) => Math.hypot(o.x + 0.5 - pos.x, o.feet - pos.y, o.z + 0.5 - pos.z);
    const list = options.filter((o) => (o.x !== st.x || o.y !== st.y || o.z !== st.z) && (this.standFails.get(`${o.x},${o.y},${o.z}`) ?? 0) < 2).sort((a, b) => dist(a) - dist(b));
    for (const o of list.slice(0, STAND_OTHER_TRIES)) {
      const bound = wayBound(dist(o));
      const p = this.d.plan({ type: 'block', p: { x: o.x, y: o.y, z: o.z } }, { maxWay: bound });
      if (p?.status !== 'found' || farmlandDrop(p.path, blockAt) > SAFE_FALL) continue;
      return { stand: o, bound, blocks: p.blocks ?? dist(o) };
    }
    return undefined;
  }

  /** Every PROGRESS_MS: `farm: 412 of 1 128 planted, stand 12 of 41, about 2 min left`. */
  private progressNote(plan: RoutePlan, i: number): void {
    const now = this.now();
    if (now - this.lastProgress < PROGRESS_MS) return;
    this.lastProgress = now;
    const s = this.stats;
    const left = plan.stands.length - i - 1;
    const per = s.stands > 0 && s.startedAt !== undefined ? (now - s.startedAt) / 1000 / s.stands : 3;
    this.say(`farm: ${countText(s.planted)} planted, ${countText(s.harvested)} harvested; stand ${i + 1} of ${plan.stands.length}, ${aboutText(left * per)} left`);
  }

  /** Following: the scan centres of the current run (status, tests). */
  areas: readonly Vec3[] = [];

  /**
   * Following (docs/dev/farming.md "Following the field"): the union of the scans around every centre in `areas`
   * (cells deduplicated); farmland within 1 of a scan's edge adds a centre there, so the next round sees the
   * field beyond it. Empty cells with no known crop get the carried seed the bot has most of.
   */
  private scanFollow(areas: Vec3[], radius: number, range: number): FieldScan {
    const seen = new Map<string, FieldCell>();
    // (areas grows while it is walked: an array's for-of visits the centres added during the loop too)
    for (const a of areas) {
      const s = this.scan(a, radius);
      for (const c of s.cells) {
        seen.set(posKey(c.soil), c);
        if (Math.abs(c.soil.x + 0.5 - a.x) >= radius - 1 || Math.abs(c.soil.z + 0.5 - a.z) >= radius - 1) addArea(areas, { x: c.soil.x + 0.5, y: c.soil.y + 1, z: c.soil.z + 0.5 }, areas[0]!, radius, range);
      }
    }
    const cells = [...seen.values()];
    const carried = this.carriedCrop();
    // empty farmland: the crop remembered for it (or the field's most common one) when its seed is carried, else the
    // seed carried most (an empty field, or the field's own seed ran out: the owner wants every empty cell planted);
    // with no seed carried at all it keeps the crop it wants (the take-back asks for that seed)
    for (const c of cells) if (c.state === 'empty' && (!c.kind || this.d.world.inventory.count(c.kind.seed) === 0)) c.kind = carried ?? c.kind;
    return { cells, mature: cells.filter((c) => c.state === 'mature'), growing: cells.filter((c) => c.state === 'growing'), empty: cells.filter((c) => c.state === 'empty') };
  }

  /** The crop of the seed item carried most (for farmland nothing is remembered for), undefined without seeds. */
  private carriedCrop(): CropDef | undefined {
    let best: { c: CropDef; n: number } | undefined;
    for (const c of Object.values(CROPS)) {
      const n = this.d.world.inventory.count(c.seed);
      if (n > 0 && (!best || n > best.n)) best = { c, n };
    }
    return best?.c;
  }

  // ---- what it says, the seeds it keeps and takes back, the walk to the field ----------------------------

  private foundSaid = false;
  private fullSaid = false;
  /** The bound (blocks) of the walk chooseStand found to the stand it returned; the goto keeps to it. */
  private standWay: number | undefined;

  private say(msg: string, tag?: TagLike): void {
    this.log.info(`farm: say: ${msg}`);
    if (tag) this.opts?.say?.(msg, tag);
    else this.opts?.say?.(msg);
  }

  /** A trip refused (no home, no room there): why the run ends. */
  private tripWhy: string | undefined;

  /**
   * Full and no chest near: a trip home and back (FarmDeps.tripHome); 'ok' when it came back with room or was
   * pre-empted, 'refused' (tripWhy set) when it cannot help, undefined without a trip (the old wait).
   */
  private async tripHome(gen: number): Promise<'ok' | 'refused' | undefined> {
    // (Track RF38: the trip's walks are plain walks: a drop onto farmland only with no other way within its price, a
    // trampled cell tilled and planted again by the farmland watch; with RF37's rule a terraced field with no path down
    // had no trip home at all)
    const run = this.d.tripHome?.({ label: 'farm', cancelled: () => !this.go(gen), hold: [BONE_MEAL], back: false, note: (l, t) => this.say(l, t) });
    if (!run) return undefined;
    this.state = 'to_chest';
    this.stats.trips++;
    const r = await run;
    // Track RF46: the containers the trip put the field's produce in (the end's stash may use one near the field)
    for (const m of r.into ?? []) {
      const at = containerAt(m.to);
      if (at && FARM_ITEMS.has(m.name.replace(/^minecraft:/, ''))) this.storedIn.set(posKey(at), at);
    }
    if (r.ok || r.interrupted) return 'ok';
    this.tripWhy = r.why ?? 'inventory full';
    return 'refused';
  }

  /** A refused walk in chat, at most WALK_NOTES a run (the log has each one). */
  private walkNote(msg: string): void {
    if (this.walkNotes++ < WALK_NOTES) this.say(msg);
    else this.log.info(msg);
  }

  /** The scan of this round (following or not); the empty cells' seeds are kept as the deposit's wants. */
  private scanNow(areas: Vec3[], radius: number): FieldScan {
    const o = this.opts!;
    const scan = o.follow ? this.scanFollow(areas, radius, o.maxRange ?? FARM_FOLLOW_RANGE) : this.scan(o.center, radius);
    const wants = new Map<string, number>();
    for (const c of scan.empty) {
      if ((this.cellFails.get(posKey(c.soil)) ?? 0) >= (o.cellAttempts ?? 3)) continue;
      const seed = this.seedFor(c);
      if (seed) wants.set(seed, (wants.get(seed) ?? 0) + 1);
    }
    // Track RF46: the cells to till and plant again (trampled, or lost since an earlier run) want their seed too
    for (const c of this.hoe() ? this.trampled() : []) {
      const seed = this.seedFor(c);
      if (seed) wants.set(seed, (wants.get(seed) ?? 0) + 1);
    }
    this.wants = wants;
    return this.once(scan);
  }

  /** The seed an empty cell wants: its crop's, else the seed planted most this run, else the one carried most. */
  private seedFor(c: FieldCell): string | undefined {
    if (c.kind) return c.kind.seed;
    const planted = [...this.plantedSeeds].sort((a, b) => b[1] - a[1])[0]?.[0];
    return planted ?? this.carriedCrop()?.seed;
  }

  /** Track FD1: other crops are near (a run with no farmland says their line, not `no farmland ... nothing to do`). */
  private extraNear(radius: number): boolean {
    const o = this.opts!;
    return o.extra !== false && this.extra.scan(this.areas.length ? this.areas : [o.center], radius, o.only).work.length > 0;
  }

  private sayFound(scan: FieldScan, radius: number, work?: Work[]): void {
    this.foundSaid = true;
    const c = this.opts!.center;
    if (scan.cells.length === 0 && this.extraNear(radius)) return;
    this.say(foundLine(scan, work ?? this.workOf(scan), `${radius} of ${Math.floor(c.x)} ${Math.floor(c.y)} ${Math.floor(c.z)}`));
  }

  /**
   * `farm: inventory full, stored 1 408 carrot in the chest at x y z first (keeping 346 carrot to plant)`: said after
   * the deposit, from what the chest took (`moved`); the seeds still carried that were stored or are wanted, after it.
   */
  private depositLine(chest: Vec3, moved: Readonly<Record<string, number>>, first: boolean, full = false): string {
    const inv = this.d.world.inventory;
    const what = Object.entries(moved).filter(([, v]) => v > 0).map(([k, v]) => `${countText(v)} ${k}`).join(', ');
    // Track RF43: a full chest leaves what it did not take: said as that, not as a keep
    if (full) {
      const left = Object.keys(moved).filter((k) => inv.count(k) > 0).map((k) => `${countText(inv.count(k))} ${k}`);
      return `farm: inventory full, stored ${what} in the chest at ${fmt(chest)}${first ? ' first' : ''}; it is full now${left.length ? ` (${left.join(', ')} still carried)` : ''}`;
    }
    const kept = [...SEEDS].filter((s) => inv.count(s) > 0 && ((moved[s] ?? 0) > 0 || (this.wants.get(s) ?? 0) > 0)).map((s) => `${countText(inv.count(s))} ${s}`);
    return `farm: inventory full, stored ${what} in the chest at ${fmt(chest)}${first ? ' first' : ''}${kept.length ? ` (keeping ${kept.join(', ')} to plant)` : ''}`;
  }

  /** Track RF13: `farm: stored 1 225 carrot the field needs no more in the chest at x y z (keeping 64 carrot)`. */
  private stashLine(chest: Vec3, moved: Readonly<Record<string, number>>): string {
    const inv = this.d.world.inventory;
    const what = Object.entries(moved).filter(([, v]) => v > 0).map(([k, v]) => `${countText(v)} ${k}`).join(', ');
    // Track RF50: a chest that took only part: what is still over the keep (the stash goes on), not `keeping` all carried
    const over = this.surplusCounts();
    const more = Object.entries(over).filter(([k]) => (moved[k] ?? 0) > 0).map(([k, v]) => `${countText(v)} ${k}`);
    if (more.length) return `farm: stored ${what} in the chest at ${fmt(chest)}; ${more.join(', ')} more to store`;
    const kept = [...SEEDS].filter((s) => inv.count(s) > 0 && (moved[s] ?? 0) > 0).map((s) => `${countText(inv.count(s))} ${s}`);
    return `farm: stored ${what} the field needs no more in the chest at ${fmt(chest)}${kept.length ? ` (keeping ${kept.join(', ')})` : ''}`;
  }

  /**
   * Out of a seed with empty farmland left (only seeds none of is carried): take it back from the farm's chest, else
   * from the home chests, as much as those cells want and the room leaves minFree slots free. True when anything came.
   * A seed none was found of is not asked again this run (a wait clears it).
   */
  private async refill(gen: number, minFree: number): Promise<boolean> {
    const inv = this.d.world.inventory;
    const short = new Map<string, number>();
    for (const [seed, n] of this.wants) if (inv.count(seed) === 0 && !this.noSeed.has(seed)) short.set(seed, n);
    if (short.size === 0) return false;
    for (const [seed, n] of [...short].sort((a, b) => b[1] - a[1])) {
      // the room leaves minFree slots free; one stack always fits a free slot (the deposit never stores a seed's last stack)
      const free = inv.freeSlots().length;
      const room = free === 0 ? 0 : Math.max(1, free - minFree) * 64;
      if (room <= 0) {
        this.noSeed.set(seed, 'no free slot');
        continue;
      }
      const want = Math.min(n, room);
      const why: string[] = [];
      let got = 0;
      const chest = this.findChest();
      if (!chest) why.push('no chest near');
      else {
        this.say(`farm: out of ${seed} with ${countText(n)} empty farmland left: taking up to ${countText(want)} from the chest at ${fmt(chest)}`);
        const r = await this.takeFromChest(gen, chest, seed, want);
        if (!this.go(gen)) return false;
        got += r.got;
        if (r.got === 0) why.push(r.why ?? 'none in the chest');
      }
      if (got === 0 && this.d.takeHome) {
        this.say(why.length ? `farm: ${why.join(', ')}; taking up to ${countText(want)} ${seed} from the home chests` : `farm: out of ${seed} with ${countText(n)} empty farmland left: taking up to ${countText(want)} from the home chests`);
        this.state = 'to_chest';
        this.stats.takeTrips++;
        const r = await this.d.takeHome({ [seed]: want }, () => !this.go(gen), minFree);
        if (!this.go(gen)) return false;
        const t = r.taken[seed] ?? 0;
        got += t;
        if (t > 0) this.stats.taken[seed] = (this.stats.taken[seed] ?? 0) + t;
        else why.push(r.reason && r.reason !== 'no_home' ? `none at home (${r.reason})` : r.reason === 'no_home' ? 'no home set' : 'none at home');
      } else if (got === 0) why.push('no home chests');
      this.log.info(`farm: take ${seed}: ${got} of ${want}${why.length ? ` (${why.join(', ')})` : ''}`);
      if (got > 0) {
        this.say(`farm: took ${countText(got)} ${seed}; planting on`);
        return true;
      }
      this.noSeed.set(seed, why.join(', '));
    }
    return false;
  }

  /** Walk to the chest, take up to `want` of `item` out of it, close it. */
  private async takeFromChest(gen: number, chest: Vec3, item: string, want: number): Promise<{ got: number; why?: string }> {
    if (!this.d.take) return { got: 0, why: 'cannot take from a chest' };
    this.state = 'to_chest';
    this.stats.takeTrips++;
    const g = await this.walkToChest(gen, chest);
    if (!this.go(gen)) return { got: 0, why: 'interrupted' };
    if (!g.ok) return { got: 0, why: `the chest not reached (${g.why})` };
    const o = await this.d.skills.open(chest);
    if (!this.go(gen)) {
      if (o.ok) await this.d.skills.closeContainer(o.view);
      return { got: 0, why: 'interrupted' };
    }
    if (!o.ok) return { got: 0, why: `the chest did not open (${o.reason})` };
    let got = 0;
    try {
      for (let i = 0; i < o.view.slots.length && got < want && this.go(gen); i++) {
        const s = o.view.slots[i];
        if (s?.name !== item) continue;
        const r = await this.d.take(o.view, i, Math.min(s.count, want - got));
        got += r.moved;
        if (!r.ok && r.moved === 0) break; // no room left, or the window went away
      }
    } finally {
      await this.d.skills.closeContainer(o.view);
    }
    if (got > 0) this.stats.taken[item] = (this.stats.taken[item] ?? 0) + got;
    return got > 0 ? { got } : { got: 0, why: 'none in the chest' };
  }

  /**
   * How the run ends, in words: `done, nothing left to harvest or plant: 81 farmland, none empty`, or what stays empty and
   * why (`out of carrot: 1 128 empty farmland left (none in the chest, none at home)`, cells that failed 3 times).
   */
  private leftLine(scan: FieldScan): string {
    const inv = this.d.world.inventory;
    const attempts = this.opts?.cellAttempts ?? 3;
    // Track RF37: cells whose only way drops onto farmland (left), and farmland trampled during the run
    const dropLeft = scan.cells.filter((c) => c.state !== 'growing' && this.dropLeft.has(posKey(c.soil))).length;
    const empty = scan.empty.filter((c) => !this.dropLeft.has(posKey(c.soil)));
    const failed = empty.filter((c) => (this.cellFails.get(posKey(c.soil)) ?? 0) >= attempts).length;
    const bySeed = new Map<string, number>();
    let unknown = 0;
    // Track RF38: empty with its seed carried now and never failed (on the Realm 10 cells harvested from the terrace above
    // whose carrots fell one terrace down, out of the walks' reach; the seed came later): before, said nowhere
    let other = 0;
    for (const c of empty) {
      if ((this.cellFails.get(posKey(c.soil)) ?? 0) >= attempts) continue;
      const seed = this.seedFor(c);
      if (!seed) unknown++;
      else if (inv.count(seed) === 0) bySeed.set(seed, (bySeed.get(seed) ?? 0) + 1);
      else other++;
    }
    const parts: string[] = [];
    for (const [seed, n] of bySeed) parts.push(`out of ${seed}: ${countText(n)} empty farmland left${this.noSeed.has(seed) ? ` (${this.noSeed.get(seed)})` : this.opts?.refill ? '' : ' (no take-back in this mode)'}`);
    if (unknown) parts.push(`no seed carried: ${countText(unknown)} empty farmland left (no crop known for it)`);
    if (failed) parts.push(`${countText(failed)} empty farmland not planted after ${attempts} tries`);
    if (other) parts.push(`${countText(other)} empty farmland left (not reached this run)`);
    const dropEmpty = scan.empty.length - empty.length;
    // (Track RF40: with a hoe the steps down are made; cells left are those no step reached, with why)
    if (dropLeft && this.hoe()) parts.push(`${countText(dropLeft)} farmland left${dropEmpty ? ` (${countText(dropEmpty)} of them empty)` : ''}: no step down a terrace reached ${dropLeft === 1 ? 'it' : 'them'}${this.dropWhy ? ` (${this.dropWhy})` : ''}`);
    else if (dropLeft) parts.push(`${countText(dropLeft)} farmland left${dropEmpty ? ` (${countText(dropEmpty)} of them empty)` : ''}: the only way to ${dropLeft === 1 ? 'it' : 'them'} drops onto farmland (a path or steps down the terraces lets me reach ${dropLeft === 1 ? 'it' : 'them'}, or a hoe: I step down and till what the landing tramples)`);
    const allLost = this.trampled(true);
    // Track RF44, RF45: farmland lost since an earlier run left as it is: named with where it is and why
    const holeCells = allLost.filter((c) => this.holes.has(posKey(c.soil)));
    if (holeCells.length) parts.push(`${countText(holeCells.length)} farmland lost since an earlier run left as dirt (${holeCells.slice(0, 3).map((c) => fmt(c.soil)).join(', ')}${holeCells.length > 3 ? ` and ${countText(holeCells.length - 3)} more` : ''}): ${this.hoe() ? `${holeCells.length === 1 ? 'it' : 'they'} would not till` : 'no hoe carried to till it'}`);
    const lostCells = allLost.filter((c) => !this.holes.has(posKey(c.soil)));
    const lost = lostCells.length;
    // (Track RF41: trampled after the end check, on the walk to the chest, and not gone back to: said so)
    const after = lostCells.every((c) => this.lateCells.has(posKey(c.soil))) && this.lateBack;
    if (lost) parts.push(`${countText(lost)} farmland trampled ${after ? 'after the end check' : 'during the run'} and left as ${lostCells.some((c) => this.d.world.blockAt(c.soil)?.name === 'grass_block') ? 'dirt or grass' : 'dirt'}${!this.hoe() ? ' (no hoe carried to till it again)' : after ? ' (on the walk to the chest)' : ' (it would not till)'}`);
    const s = this.stats;
    // Track RF45: farmland lost since an earlier run (the farmland record), tilled again: named
    const mended = this.lostMended;
    const tilled = tilledText(this.stats) + (s.holes ? `; ${countText(s.holes)} farmland lost since an earlier run tilled and planted again (${mended.slice(0, 3).map(fmt).join(', ')}${mended.length > 3 ? ` and ${countText(mended.length - 3)} more` : ''})` : '');
    // Track RF38: the steps down a terrace (`dropDown`)
    const steps = s.landings ? `; ${stepsLine(s)}` : '';
    // Track RF43: crops that ripened after the run first saw them are the next run's (once)
    const later = this.ripeLater(scan);
    const next = later ? `; ${countText(later)} ripened during the run, left for the next one` : '';
    this.outcomeShort = parts.length === 0 ? `done: ${countText(scan.cells.length)} farmland, none empty` : `${parts[0]}${parts.length > 1 ? ` and ${parts.length - 1} more` : ''}`;
    if (parts.length === 0) return `done, ${later ? 'every cell worked once' : 'nothing left to harvest or plant'}: ${countText(scan.cells.length)} farmland, none empty${tilled}${steps}${next}`;
    return parts.join('; ') + tilled + steps + next;
  }

  /** Far from every work cell (more than FARM_FAR): walk to the nearest one first. True when a walk was made. */
  private async walkToField(gen: number, work: Work[]): Promise<boolean> {
    const pos = this.d.position();
    if (!pos || work.length === 0) return false;
    let best: Work | undefined;
    let bd = Infinity;
    for (const w of work) {
      const d = Math.hypot(w.cell.crop.x + 0.5 - pos.x, w.cell.crop.z + 0.5 - pos.z);
      if (d < bd) {
        bd = d;
        best = w;
      }
    }
    if (!best || bd <= FARM_FAR) return false;
    this.state = 'walk';
    this.log.info(`farm: ${bd.toFixed(0)} blocks from the field: walking to ${fmt(best.cell.crop)} first`);
    const g = await this.d.skills.goto({ type: 'near', p: { x: best.cell.crop.x + 0.5, y: best.cell.crop.y, z: best.cell.crop.z + 0.5 }, r: 4 }, { timeoutTicks: 6000, avoidFarmlandDrops: true, digWay: false });
    if (!this.alive(gen)) return true;
    if (!g.ok && g.reason !== 'interrupted') {
      this.walkNote(`farm: no walk back to the field (${g.reason}) from ${Math.floor(pos.x)} ${Math.floor(pos.y)} ${Math.floor(pos.z)}, ${bd.toFixed(0)} blocks off`);
      return false;
    }
    const at = this.d.position();
    // moved nearer: plan the stands from there; else go on to the stand choice (one walk a round at most)
    return !!at && Math.hypot(at.x - pos.x, at.z - pos.z) > 2;
  }

  /** Following on: a stand in another field than the one worked last is said in chat, with how far and the range rule. */
  private noteFieldMove(scan: FieldScan, stand: StandCell, o: FarmOptions, known?: ReadonlyMap<string, Vec3>): void {
    const cell = stand.work[0]?.cell.soil;
    if (!cell) return;
    if (this.lastField?.has(posKey(cell))) return;
    // the route knows the whole field (a stand's own reading covers only its reach); the greedy loop its scan
    const field = fieldOf(known ? [...known.values()].map((soil) => ({ soil }) as FieldCell) : scan.cells, cell);
    // Track RF45 (Realm check 42): a work cell in no known field (a lost cell being tilled) is no field: on the Realm
    // `moving on to another field: 0 farmland` came, then the same field again `1 610 farmland` a second later
    if (field.size === 0) return;
    const before = this.lastField;
    this.lastField = field;
    // the same field, grown (more of it loaded or read since), or one worked before this run: not a move
    let seen = false;
    for (const k of field) if (this.fieldsWorked.has(k)) seen = true;
    for (const k of field) this.fieldsWorked.add(k);
    if (!before || seen) return;
    this.stats.fieldMoves++;
    const pos = this.d.position();
    const far = pos ? Math.hypot(stand.x + 0.5 - pos.x, stand.z + 0.5 - pos.z) : 0;
    const rule = o.follow ? `following: farmland found at the edge of a scan, within ${o.maxRange ?? FARM_FOLLOW_RANGE} of the start` : `within ${o.radius ?? 8} of the start`;
    this.say(`farm: moving on to another field: ${countText(field.size)} farmland, ${far.toFixed(0)} blocks away at ${stand.x} ${stand.y} ${stand.z} (${rule})`);
  }

  private async sleep(gen: number, ticks: number): Promise<void> {
    for (let t = 0; t < ticks && this.go(gen); t += 20) await this.d.waitTicks(Math.min(20, ticks - t));
  }

  private scan(center: Vec3, radius: number): FieldScan {
    const w = this.d.world;
    const scan = scanField((p) => w.blockAt(p), (pred, o) => w.find(pred, o), center, radius, this.memory);
    for (const c of scan.cells) {
      if (c.kind && c.state !== 'empty') this.memory.set(posKey(c.soil), c.kind);
      this.soils.set(posKey(c.soil), c.soil);
    }
    this.noteLost(scan.cells);
    return scan;
  }

  private canPlant(c: FieldCell): boolean {
    return !!c.kind && this.d.world.inventory.count(c.kind.seed) > 0;
  }

  private boneMealOn(): boolean {
    return (this.d.useBoneMeal?.() ?? true) && this.d.world.inventory.count(BONE_MEAL) > 0;
  }

  private workOf(scan: FieldScan): Work[] {
    const ok = (c: FieldCell) => (this.cellFails.get(posKey(c.soil)) ?? 0) < (this.opts?.cellAttempts ?? 3);
    const out: Work[] = [];
    for (const c of scan.mature) if (ok(c)) out.push({ kind: 'harvest', cell: c });
    for (const c of scan.empty) if (ok(c) && this.canPlant(c)) out.push({ kind: 'plant', cell: c });
    if (this.boneMealOn()) for (const c of scan.growing) if (ok(c)) out.push({ kind: 'bonemeal', cell: c });
    return out;
  }

  private failCell(c: FieldCell): void {
    const k = posKey(c.soil);
    this.cellFails.set(k, (this.cellFails.get(k) ?? 0) + 1);
  }

  /**
   * Standing cells around the work, best first (decision 0142): the most work in reach (harvests 3,
   * plantings 2), off the farmland (+4 on it), and the walk there (WALK_WEIGHT a block, the planned way's cost, the
   * straight distance until planned). Only a `found` plan within the walk's bound counts (a partial one is no way: on the
   * Realm a partial plan over unloaded world was taken, and the walk then dug round a hill for 93 s). A stand below the
   * farmland it serves (a hole in the field) gets only the cells no other stand reaches, and only with a way out that
   * does not trample. The cheap pass plans up to STAND_TRIES stands within wayBound(d); with none, FARM_LONG_TRIES more
   * within the long bound (Track RF37: never a step down onto farmland; with only such a way the work is left and said).
   */
  private chooseStand(work: Work[], margin: number): StandCell | undefined {
    const blockAt = (p: Vec3) => this.d.world.blockAt(p);
    const pos = this.d.position();
    this.standWay = undefined;
    this.dropAim = undefined;
    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const w of work) {
      x0 = Math.min(x0, w.cell.soil.x);
      x1 = Math.max(x1, w.cell.soil.x);
      z0 = Math.min(z0, w.cell.soil.z);
      z1 = Math.max(z1, w.cell.soil.z);
      y0 = Math.min(y0, w.cell.soil.y);
      y1 = Math.max(y1, w.cell.soil.y);
    }
    const value = (ws: Work[]) => ws.reduce((a, w) => a + (w.kind === 'harvest' ? 3 : 2), 0); // tills count like plantings
    let cands: StandCell[] = [];
    for (let x = x0 - 4; x <= x1 + 4; x++) {
      for (let z = z0 - 4; z <= z1 + 4; z++) {
        for (let y = y0 - 1; y <= y1 + 2; y++) {
          const feet = this.d.stand(x, y, z);
          if (feet === undefined || !Number.isFinite(feet)) continue;
          if ((this.standFails.get(`${x},${y},${z}`) ?? 0) >= 2 || this.levelShut(y)) continue;
          const onFarmland = blockAt(floorOf(x, y, z, feet))?.name === FARMLAND;
          const eye = eyeAt(x, feet, z);
          const reach = work.filter((w) => !(w.cell.crop.x === x && w.cell.crop.z === z) && workInReach(eye, w.kind, w.cell, margin));
          if (reach.length === 0) continue;
          const dist = pos ? Math.hypot(x + 0.5 - pos.x, feet - pos.y, z + 0.5 - pos.z) : 0;
          let low = Infinity;
          for (const w of reach) low = Math.min(low, w.cell.soil.y);
          const sunk = isSunk(feet, low);
          // most work in reach, harvests weigh more (they free cells to plant); off the farmland; near the bot
          cands.push({ x, y, z, feet, onFarmland, sunk, work: reach, score: -value(reach) + (onFarmland ? 4 : 0) + WALK_WEIGHT * dist, dist });
        }
      }
    }
    // a stand in a hole of the field only for the cells no stand at the field's height reaches
    const level = new Set<Work>();
    for (const c of cands) if (!c.sunk) for (const w of c.work) level.add(w);
    cands = cands.filter((c) => {
      if (!c.sunk) return true;
      c.work = c.work.filter((w) => !level.has(w));
      c.score = -value(c.work) + (c.onFarmland ? 4 : 0) + WALK_WEIGHT * c.dist;
      return c.work.length > 0;
    });
    cands.sort((a, b) => a.score - b.score);
    this.refusedWork = [];
    if (!this.d.plan) return cands[0];
    const plan = this.d.plan;
    const tried = new Set<Work>();
    let walksRefused = 0;
    let dropsRefused = 0;
    /** Plan the walk to `c` within `bound`; its score with the walk, or undefined (no way, or a refused one). */
    const walk = (c: StandCell, bound: number): number | undefined => {
      for (const w of c.work) tried.add(w);
      const p = plan({ type: 'block', p: { x: c.x, y: c.y, z: c.z } }, { maxWay: bound });
      if (p?.status !== 'found') {
        walksRefused++;
        return undefined;
      }
      if (farmlandDrop(p.path, blockAt) > SAFE_FALL) {
        this.stats.trampleRoutesRefused++;
        dropsRefused++;
        return undefined;
      }
      if (c.sunk && pos) {
        // the way out of the hole, back to where the body is now, must exist and not trample
        const out = plan({ type: 'near', p: pos, r: 2 }, { from: { x: c.x + 0.5, y: c.feet, z: c.z + 0.5 }, maxWay: bound });
        if (out?.status !== 'found' || farmlandDrop(out.path, blockAt) > SAFE_FALL) {
          walksRefused++;
          return undefined;
        }
      }
      return c.score + WALK_WEIGHT * ((p.blocks ?? c.dist) - c.dist);
    };
    let best: { c: StandCell; score: number; bound: number } | undefined;
    for (const c of cands.slice(0, STAND_TRIES)) {
      // the walk is never shorter than the straight line: a stand scoring worse before its walk cannot win
      if (best && c.score >= best.score) break;
      const bound = wayBound(c.dist);
      const s = walk(c, bound);
      if (s !== undefined && (!best || s < best.score)) best = { c, score: s, bound };
    }
    if (!best) {
      for (const c of cands.slice(0, FARM_LONG_TRIES)) {
        const bound = wayBound(c.dist, true);
        const s = walk(c, bound);
        if (s !== undefined && (!best || s < best.score)) best = { c, score: s, bound };
      }
    }
    if (walksRefused) {
      this.stats.walksRefused += walksRefused;
      this.log.info(`farm: ${walksRefused} stand${walksRefused === 1 ? '' : 's'} with no walk within the bound without digging`);
    }
    if (best) {
      this.standWay = best.bound;
      return best.c;
    }
    // Track RF37: no way within the bound but a drop onto farmland (a terraced field with no path or steps down); Track
    // RF38: the loop steps down to it with the landing prepared (`dropAim`), and only if that fails is the work left and
    // said (before RF37, Track FM1 stepped down one terrace onto the crops unprepared)
    const first = cands[0];
    if (first && (walksRefused || dropsRefused) && this.onlyDrop({ type: 'block', p: { x: first.x, y: first.y, z: first.z } }, wayBound(first.dist, true))) {
      this.dropAim = { stand: first, bound: wayBound(first.dist, true), keys: [...tried].map((w) => posKey(w.cell.soil)) };
    }
    if (this.stats.trampleRoutesRefused || walksRefused) this.log.info(`farm: ${Math.min(cands.length, STAND_TRIES)} standing cells refused (routes drop onto farmland or no walk within the bound)`);
    if (walksRefused && cands.length) this.walkNote(`farm: no walk without digging to stands for ${countText(tried.size)} of the cells; leaving them for now`);
    this.refusedWork = [...tried];
    return undefined;
  }

  /** Track RF41: the run went back to the field once for cells empty or trampled after its end check (`lateLook`). */
  private lateBack = false;
  /** Track RF41: the cells `lateLook` found (the end line says them as found after the end check). */
  private readonly lateCells = new Set<string>();

  /** Track RF41: the keys of the cells empty or trampled at the end check (`scan` and the trampled soils now). */
  private emptyKeys(scan: FieldScan): Set<string> {
    return new Set([...scan.empty, ...this.trampled(true)].map((c) => posKey(c.soil)));
  }

  /**
   * Track RF41 (Realm check 39): the field read again from the world after the run's last walk (the stash's walk to the
   * chest crosses it). On the Realm a cell trampled on that walk was left as dirt with its carrot gone, after the end line
   * had said `none empty`. A cell empty or trampled now that was not at the end check (`before`) sends the run back to
   * the field once (true: the loop goes on, it tills and plants it); after that, or with nothing to do it with, the end
   * line is made again from the fresh read, so it says such a cell.
   */
  private lateLook(before: ReadonlySet<string>, rescan: () => FieldScan): boolean {
    if (this.opts?.only) return false;
    const fresh = rescan();
    const seen = new Set<string>(before);
    const late = [...fresh.empty, ...this.trampled(true)].filter((c) => !seen.has(posKey(c.soil)) && !!seen.add(posKey(c.soil)));
    if (late.length === 0) return false;
    for (const c of late) this.lateCells.add(posKey(c.soil));
    const where = late.slice(0, 3).map((c) => fmt(c.soil)).join(', ') + (late.length > 3 ? ` and ${countText(late.length - 3)} more` : '');
    const can = late.some((c) => (TRAMPLED_SOILS.has(this.d.world.blockAt(c.soil)?.name ?? '') ? !!this.hoe() : this.d.world.inventory.count(this.seedFor(c) ?? '') > 0));
    if (!this.lateBack && can) {
      this.lateBack = true;
      this.log.info(`farm: ${countText(late.length)} farmland empty or trampled since the end check (${where}): back to it`);
      return true;
    }
    this.outcome = this.leftLine(fresh);
    this.log.info(`farm: ${countText(late.length)} farmland empty or trampled since the end check (${where}): ${this.outcome}`);
    return false;
  }

  /** Every farmland block seen this run (soil key -> position): one that turns to dirt was trampled. */
  private readonly soils = new Map<string, Vec3>();

  /** Track RF44, RF45: farmland the field lost (lostFarmlandAt) found this run, by soil key; tilled as trampled cells. */
  private readonly holes = new Set<string>();

  /**
   * Track RF45 (Realm check 42): the soils of a scan are farmland now: the farmland record keeps them (with their crop),
   * and the record's cells in the scan's box (one block round it) that are dirt or grass with air over them now are the
   * field's lost farmland: each joins the run's soils (the till work, `trampled`) with its crop. A recorded cell that is
   * something else now (a path, a block) is forgotten. Track RF44 took any dirt with farmland on all four sides and
   * tilled 8 of the owner's step cells on the Realm.
   */
  private noteLost(cells: Iterable<FieldCell>): void {
    const blockAt = (p: Vec3) => this.d.world.blockAt(p);
    const rec = this.known;
    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (const c of cells) {
      const soil = c.soil;
      if (blockAt(soil)?.name === FARMLAND) rec.seen(soil, c.state !== 'empty' ? c.kind?.block : undefined);
      min.x = Math.min(min.x, soil.x - 1);
      min.y = Math.min(min.y, soil.y - 1);
      min.z = Math.min(min.z, soil.z - 1);
      max.x = Math.max(max.x, soil.x + 1);
      max.y = Math.max(max.y, soil.y + 1);
      max.z = Math.max(max.z, soil.z + 1);
    }
    if (min.x > max.x) return;
    const now = this.now();
    for (const r of rec.within(min, max)) {
      const p = { x: r.x, y: r.y, z: r.z };
      const k = posKey(p);
      if (this.holes.has(k) || this.soils.has(k)) continue;
      const b = blockAt(p);
      if (!b || b.name === FARMLAND) continue;
      if (!TRAMPLED_SOILS.has(b.name)) {
        rec.forget(p); // (the owner made it something else)
        continue;
      }
      if (!lostFarmlandAt(blockAt, p, () => true)) continue;
      this.holes.add(k);
      this.soils.set(k, p);
      const crop = cropOf(r.crop);
      if (crop && !this.memory.has(k)) this.memory.set(k, crop);
      this.log.info(`farm: ${fmt(p)} was farmland when I saw it last (${agoText(now - r.at)}), ${b.name} now: ${this.hoe() ? 'I till and plant it again' : 'no hoe carried to till it'}`);
    }
  }

  /** Track RF45: the lost farmland cells tilled again this run, in order (the end line names them). */
  private readonly lostMended: Vec3[] = [];

  /** A hoe carried, else undefined. */
  private hoe(): string | undefined {
    return HOES.find((h) => this.d.world.inventory.count(h) > 0);
  }

  /**
   * Farmland seen this run that is dirt or grass with air above now (trampled: TRAMPLED_SOILS), as empty cells; `all`:
   * those that failed too often too (the end line counts them).
   */
  private trampled(all = false): FieldCell[] {
    const w = this.d.world;
    const out: FieldCell[] = [];
    for (const [k, soil] of this.soils) {
      if (!TRAMPLED_SOILS.has(w.blockAt(soil)?.name ?? '') || (!all && (this.cellFails.get(k) ?? 0) >= (this.opts?.cellAttempts ?? 3))) continue;
      const above = w.blockAt({ x: soil.x, y: soil.y + 1, z: soil.z });
      if (above && above.name !== 'air') continue;
      out.push({ soil, crop: { x: soil.x, y: soil.y + 1, z: soil.z }, state: 'empty', kind: this.memory.get(k), growth: undefined });
    }
    return out;
  }

  /** The work the standing cells refused by the last chooseStand() were picked for. */
  private refusedWork: Work[] = [];

  private eyeNow(): Vec3 | undefined {
    const p = this.d.position();
    return p ? { x: p.x, y: p.y + EYE_HEIGHT, z: p.z } : undefined;
  }

  private inReachNow(kind: WorkKind, c: FieldCell): boolean {
    const eye = this.eyeNow();
    if (!eye) return false;
    // the server refuses a placement into a cell the body touches (and pads the body a little)
    if (kind === 'plant' && bodyNear(c.crop, { x: eye.x, y: eye.y - EYE_HEIGHT, z: eye.z }, BODY_PAD)) return false;
    return workInReach(eye, kind, c, 0.05);
  }

  /** Everything in reach of where the bot stands: harvest + replant, bone meal, collect, plant. */
  private async workHere(gen: number, scan: FieldScan, tills: FieldCell[] = [], stand?: { x: number; y: number; z: number; feet: number }): Promise<void> {
    const w = this.d.world;
    const fresh = (c: FieldCell): FieldCell => fieldCell((p) => w.blockAt(p), c.soil, this.memory.get(posKey(c.soil)) ?? c.kind);
    const byDistance = (cells: FieldCell[]) => {
      const eye = this.eyeNow();
      return eye ? [...cells].sort((a, b) => closestDistance(eye, a.crop) - closestDistance(eye, b.crop)) : cells;
    };
    const plantAll = async (cells: FieldCell[]): Promise<boolean> => {
      const ready = (c0: FieldCell): FieldCell | undefined => {
        const c = fresh(c0);
        return c.state === 'empty' && this.canPlant(c) && this.inReachNow('plant', c) ? c : undefined;
      };
      if (this.d.skills.placeMany) {
        await this.plantMany(gen, byDistance(cells), ready);
        return this.go(gen);
      }
      for (const c0 of byDistance(cells)) {
        if (!this.go(gen)) return false;
        const c = ready(c0);
        if (c) await this.plant(gen, c);
      }
      return this.go(gen);
    };
    // 1. harvest everything mature in reach (planting waits: the drops are picked up meanwhile)
    const ripe: FieldCell[] = [];
    for (const c0 of byDistance(scan.mature)) {
      const c = fresh(c0);
      if (c.state === 'mature' && this.inReachNow('harvest', c)) ripe.push(c);
    }
    if (this.d.skills.breakMany && ripe.length > 1) await this.harvestMany(gen, ripe);
    else
      for (const c of ripe) {
        if (!this.go(gen)) return;
        await this.harvest(c, gen);
      }
    if (!this.go(gen)) return;
    // 2. bone meal growing crops in reach, then harvest them
    if (this.boneMealOn()) {
      for (const c0 of byDistance([...scan.growing, ...scan.empty])) {
        if (!this.go(gen) || !this.boneMealOn()) break;
        let c = fresh(c0);
        if (c.state !== 'growing' || !this.inReachNow('bonemeal', c)) continue;
        for (let i = 0; i < (this.opts?.maxBoneMealPerCrop ?? 8) && c.state === 'growing' && this.boneMealOn() && this.go(gen); i++) {
          this.state = 'bonemeal';
          await this.biteWait(gen);
          const r = await this.d.click(c.crop, BONE_MEAL);
          if (!r.ok) {
            this.log.info(`farm: bone meal on ${fmt(c.crop)}: ${r.reason}`);
            if (r.reason !== 'interrupted') this.failCell(c);
            break;
          }
          this.stats.boneMealUsed++;
          c = fresh(c);
        }
        if (!this.go(gen)) return;
        if (c.state === 'mature') {
          this.stats.boneMealGrown++;
          await this.harvest(c, gen);
        }
      }
    }
    // 2b. re-till trampled farmland in reach (it is planted below with the rest)
    const tilled: FieldCell[] = [];
    for (const c of byDistance(tills)) {
      const hoe = this.hoe();
      if (!this.go(gen) || !hoe) break;
      if (!TRAMPLED_SOILS.has(w.blockAt(c.soil)?.name ?? '') || !this.inReachNow('till', c)) continue;
      this.state = 'till';
      await this.biteWait(gen);
      const r = await this.d.click(c.soil, hoe);
      if (!this.go(gen)) return;
      if (!r.ok || w.blockAt(c.soil)?.name !== FARMLAND) {
        if (!r.ok && r.reason === 'interrupted') return;
        this.failCell(c);
        this.log.info(`farm: till ${fmt(c.soil)} with ${hoe}: ${r.ok ? `now ${w.blockAt(c.soil)?.name}` : r.reason}`);
        continue;
      }
      // Track RF44, RF45: farmland lost since an earlier run is no trample of this one (counted apart, named)
      if (this.holes.has(posKey(c.soil))) {
        this.stats.holes++;
        this.lostMended.push(c.soil);
      }
      else this.stats.tilled++;
      // Track RF43: by what turned it to dirt (the farmland watch), and whether it came after the end check (lateLook)
      const lost = this.lostBy.get(posKey(c.soil));
      if (lost) this.stats.tilledBy[lost.cause] = (this.stats.tilledBy[lost.cause] ?? 0) + 1;
      this.lostBy.delete(posKey(c.soil));
      if (this.lateCells.has(posKey(c.soil))) this.stats.tilledLate++;
      if (!this.memory.has(posKey(c.soil))) {
        const k = c.kind ?? this.carriedCrop();
        if (k) this.memory.set(posKey(c.soil), k);
      }
      tilled.push(fresh(c));
    }
    // 3. replant the harvested cells (and any empty one) in reach
    if (!(await plantAll([...scan.mature, ...scan.empty, ...scan.growing, ...tilled]))) return;
    // 4. the drops around here: one walk through the cells that cover them, then a collect for any left over
    const here = this.d.position();
    if (here && this.dropsNear(here, 6)) {
      await this.sweepDrops(gen, here, 6);
      if (!this.go(gen)) return;
      if (this.dropsNear(here, 6)) {
        this.state = 'collect';
        this.stats.collectRounds++;
        const r = await this.d.skills.collect(6, 200, { origin: here, filter: (i) => FARM_ITEMS.has(i.name), avoidFarmlandDrops: true, ...this.pickups() });
        this.addCollected(r);
        if (!this.go(gen)) return;
      }
    }
    // 5. plant what is still empty in reach (seeds may have come with the drops), then from the stand again for the
    // rest of its cells (the walk over the drops ended elsewhere)
    const all = [...scan.empty, ...scan.mature, ...scan.growing, ...tilled];
    if (!(await plantAll(all))) return;
    if (!stand) return;
    const eye = eyeAt(stand.x, stand.feet, stand.z);
    const left = all.filter((c0) => {
      const c = fresh(c0);
      return c.state === 'empty' && this.canPlant(c) && workInReach(eye, 'plant', c, 0.05) && !this.inReachNow('plant', c);
    });
    const at = this.d.position();
    // still on the stand: what is left is out of reach from it anyway (a cell next to the body), no walk helps
    if (left.length === 0 || (at && Math.hypot(stand.x + 0.5 - at.x, stand.z + 0.5 - at.z) < 0.75)) return;
    this.state = 'walk';
    const g = await this.d.skills.goto({ type: 'block', p: { x: stand.x, y: stand.y, z: stand.z } }, { timeoutTicks: 400, avoidFarmlandDrops: true, digWay: false, ...(at ? { maxWay: wayBound(Math.hypot(stand.x + 0.5 - at.x, stand.z + 0.5 - at.z)) } : {}) });
    if (!this.go(gen) || !g.ok) return;
    await plantAll(left);
  }

  /** First time each item drop was seen (ms): only fresh drops are still waiting for their pickup delay. */
  private readonly dropSeen = new Map<bigint, number>();

  /** Note the drops in the world now (called after each harvest, so a drop's first sighting is about its spawn). */
  private noteDrops(): void {
    const ents = this.d.world.entities;
    if (!ents) return;
    const now = this.now();
    for (const [id, e] of ents) if (e.type === 'minecraft:item' && !this.dropSeen.has(id)) this.dropSeen.set(id, now);
    if (this.dropSeen.size > 512) for (const id of [...this.dropSeen.keys()]) if (!ents.has(id)) this.dropSeen.delete(id);
  }

  /**
   * A fresh drop of `item` (seen less than PICKUP_FRESH_MS ago) lies within pickup range of the body:
   * the server is about to merge it into the held stack. An older drop that is still there is out of
   * the server's pickup range (it would have been picked up) and does not count.
   */
  private pickupPending(item: string): boolean {
    const ents = this.d.world.entities;
    const p = this.d.position();
    if (!ents || !p) return false;
    this.noteDrops();
    const now = this.now();
    for (const [id, e] of ents) {
      if (e.type !== 'minecraft:item' || e.item?.name !== item) continue;
      if (now - (this.dropSeen.get(id) ?? now) > PICKUP_FRESH_MS) continue;
      if (Math.abs(e.pos.x - p.x) <= PICKUP_RANGE && Math.abs(e.pos.z - p.z) <= PICKUP_RANGE && e.pos.y > p.y - 1.5 && e.pos.y < p.y + 2.8) return true;
    }
    return false;
  }

  /** Track RF44: wait (at most BITE_WAIT_TICKS) while a bite is under way (FarmDeps.eating). */
  private async biteWait(gen: number): Promise<void> {
    for (let i = 0; i < BITE_WAIT_TICKS && this.go(gen) && (this.d.eating?.() ?? false); i++) {
      this.stats.biteTicks++;
      await this.d.waitTicks(1);
    }
  }

  /** Wait (at most SETTLE_TICKS) until no drop of `item` is about to be picked up. */
  private async settle(gen: number, item: string): Promise<void> {
    for (let i = 0; i < SETTLE_TICKS && this.go(gen) && this.pickupPending(item); i++) {
      this.stats.settleTicks++;
      await this.d.waitTicks(1);
    }
  }

  private async harvest(c: FieldCell, gen = this.gen): Promise<boolean> {
    this.state = 'harvest';
    await this.biteWait(gen);
    const r = await this.d.skills.dig(c.crop);
    if (!r.ok) {
      if (r.reason !== 'interrupted') this.failCell(c);
      this.log.info(`farm: harvest ${fmt(c.crop)}: ${r.reason}`);
      return false;
    }
    this.stats.harvested++;
    this.owed.delete(posKey(c.soil));
    this.noteDrops();
    const k = c.kind?.block ?? r.block ?? '?';
    this.stats.harvestedByCrop[k] = (this.stats.harvestedByCrop[k] ?? 0) + 1;
    if (r.ticks !== undefined) this.stats.harvestTicks.push(r.ticks);
    if (c.kind) this.memory.set(posKey(c.soil), c.kind);
    return true;
  }

  /**
   * Every ripe crop in reach at once (docs/dev/farming.md "Harvest and planting several a tick"): HARVEST_PER_TICK
   * breaks a tick, none waiting for the server's answer to the one before. Only cells read mature just now are sent.
   */
  private async harvestMany(gen: number, cells: FieldCell[]): Promise<void> {
    this.state = 'harvest';
    await this.biteWait(gen);
    if (!this.go(gen)) return;
    const byKey = new Map(cells.map((c) => [posKey(c.crop), c]));
    const r = await this.d.skills.breakMany!(
      cells.map((c) => c.crop),
      { perTick: HARVEST_PER_TICK },
    );
    const each = r.broken.length ? Math.round((r.ticks / r.broken.length) * 10) / 10 : 0;
    for (const p of r.broken) {
      const c = byKey.get(posKey(p));
      if (!c) continue;
      this.stats.harvested++;
      this.owed.delete(posKey(c.soil));
      const k = c.kind?.block ?? '?';
      this.stats.harvestedByCrop[k] = (this.stats.harvestedByCrop[k] ?? 0) + 1;
      this.stats.harvestTicks.push(each);
      if (c.kind) this.memory.set(posKey(c.soil), c.kind);
    }
    this.noteDrops();
    for (const f of r.failed) {
      const c = byKey.get(posKey(f.pos));
      if (!c || f.reason === 'interrupted' || !this.go(gen)) continue;
      this.failCell(c);
      this.log.info(`farm: harvest ${fmt(c.crop)}: ${f.reason}`);
    }
  }

  /**
   * Plant the cells `ready` passes, several a tick (docs/dev/farming.md "Harvest and planting several a tick"): per seed,
   * the pickups about to land in the held stack first (settle), then one placeMany a stack, PLANT_PER_TICK clicks a
   * tick onto the farmland's top. Track RF48 (Realm check 44): a refused click (the held stack changed under it: a
   * pickup) stops the batch's later clicks (haltOnReject), and the refused and unsent cells go into one more batch from
   * the same stand after the server's resync (REJECT_RESYNC_TICKS) and the settle; one that fails again is left for a
   * later pass. Before, the farm logged each refused cell `rejected` and walked back to plant it later, unsaid: on the
   * Realm 56 of 64 refused right after a dig of 68 crops (the first tick's 8 planted), planted 30 s later.
   */
  private async plantMany(gen: number, cells: FieldCell[], ready: (c: FieldCell) => FieldCell | undefined): Promise<void> {
    const bySeed = new Map<string, FieldCell[]>();
    for (const c0 of cells) {
      const c = ready(c0);
      if (c?.kind) (bySeed.get(c.kind.seed) ?? bySeed.set(c.kind.seed, []).get(c.kind.seed)!).push(c);
    }
    for (const [seed, list] of bySeed) {
      let left = list;
      // cells the batch found no face for (its reach is not the farm's): planted one by one after it
      const single: FieldCell[] = [];
      // Track RF48: cells refused (or not clicked after a refusal) once, in the next batch from here
      const retried = new Set<string>();
      // one stack a call: go on while a call plants anything
      for (let round = 0; left.length && round < 8 && this.go(gen); round++) {
        this.state = 'plant';
        await this.settle(gen, seed);
        if (!this.go(gen)) return;
        // the cells as they are now (a pickup may have taken the last seed; nothing planted twice)
        left = left.map((c) => ready(c)).filter((c): c is FieldCell => !!c && c.kind?.seed === seed);
        if (!left.length) break;
        await this.biteWait(gen);
        if (!this.go(gen)) return;
        const r = await this.d.skills.placeMany!(
          left.map((c) => c.crop),
          { item: seed, perTick: PLANT_PER_TICK, face: 'up', haltOnReject: true },
        );
        const byKey = new Map(left.map((c) => [posKey(c.crop), c]));
        for (const p of r.placed) {
          if (retried.has(posKey(p))) this.stats.plantAgain++;
          this.stats.planted++;
          this.plantedSeeds.set(seed, (this.plantedSeeds.get(seed) ?? 0) + 1);
          this.stats.plantTicks.push(Math.round((r.ticks / r.placed.length) * 10) / 10);
          byKey.delete(posKey(p));
        }
        let more = false;
        const again: FieldCell[] = [];
        let refused = 0;
        let halted = 0;
        for (const f of r.failed) {
          const c = byKey.get(posKey(f.pos));
          if (!c) continue;
          if (f.reason === 'no_item') {
            more = true; // past the stack's end: the next call takes the next stack
            continue;
          }
          byKey.delete(posKey(f.pos));
          if (f.reason === 'interrupted') continue;
          if (f.reason === 'no_face') {
            single.push(c);
            continue;
          }
          if (f.reason === 'rejected') {
            this.stats.plantRejected++;
            refused++;
          } else if (f.reason === 'halted') {
            this.stats.plantHalted++;
            halted++;
          }
          if ((f.reason === 'rejected' || f.reason === 'halted') && !retried.has(posKey(c.crop))) {
            retried.add(posKey(c.crop));
            again.push(c);
            continue;
          }
          this.failCell(c);
          this.log.info(`farm: plant ${seed} at ${fmt(c.crop)}: ${f.reason}${retried.has(posKey(c.crop)) ? ' again (left for a later pass)' : ''}`);
        }
        if (again.length > 0 && this.go(gen)) {
          this.stats.plantRetries += again.length;
          const notSent = halted > 0 ? `, ${halted} not clicked after it` : '';
          this.log.info(`farm: ${plural(refused, `${seed} planting`)} refused by the server${notSent} (the held stack changed under the clicks: a pickup); planting ${again.length} again from here`);
          await this.d.waitTicks(REJECT_RESYNC_TICKS);
          left = [...byKey.values(), ...again];
          continue;
        }
        if (!r.placed.length || !more) break;
        left = [...byKey.values()];
      }
      for (const c0 of single) {
        if (!this.go(gen)) return;
        const c = ready(c0);
        if (c) await this.plant(gen, c);
      }
    }
  }

  private async plant(gen: number, c: FieldCell): Promise<boolean> {
    const kind = c.kind;
    if (!kind) return false;
    this.state = 'plant';
    await this.settle(gen, kind.seed);
    await this.biteWait(gen);
    if (!this.go(gen)) return false;
    let r = await this.d.skills.place(c.crop, { face: 'up', item: kind.seed });
    if (!r.ok && r.reason === 'rejected') {
      // A pickup merged into the seed stack between the click and the server reading it (the held
      // stack no longer matched). Should not happen after settle(); kept as a safety net: one retry
      // with the current item after the server's inventory resync.
      this.stats.plantRejected++;
      this.stats.plantRetries++;
      await this.d.waitTicks(3);
      await this.settle(gen, kind.seed);
      r = await this.d.skills.place(c.crop, { face: 'up', item: kind.seed });
      if (!r.ok && r.reason === 'rejected') this.stats.plantRejected++;
    }
    if (!r.ok) {
      if (r.reason !== 'interrupted') this.failCell(c);
      this.log.info(`farm: plant ${kind.seed} at ${fmt(c.crop)}: ${r.reason}`);
      return false;
    }
    this.stats.planted++;
    this.plantedSeeds.set(kind.seed, (this.plantedSeeds.get(kind.seed) ?? 0) + 1);
    if (r.ticks !== undefined) this.stats.plantTicks.push(r.ticks);
    return true;
  }

  /**
   * The farm's drops within `r` of `origin` (that fit the inventory) picked up on one walk through the cells that cover
   * them (sweepCells): no walk to each drop, no wait at each. A cell whose drops are gone already (picked up on the
   * way) is passed over. Returns the items gained; what is left is for collect(). Track RF38, `stepDown` (a round's last
   * sweep): with SWEEP_STEP_MIN drops or more left on a lower level no walk reached (a terrace below), a step down
   * onto it with the landing prepared (`dropDown`); it returns at least 1 then (the caller's next round sweeps there).
   * On the Realm the last sweeps of a run picked up 0 and left 49, 25 and 24 drops one terrace down: 58 carrots lay.
   */
  /** Drops a sweep walked past and left (in water, out of the pickup's height): the next sweeps from the same level leave them to collect(). */
  private readonly sweepMissed = new Set<bigint>();
  private sweepLevel: number | undefined;

  private async sweepDrops(gen: number, origin: Vec3, r: number, stepDown = false): Promise<number> {
    const w = this.d.world;
    const ents = w.entities;
    const pos = this.d.position();
    if (!ents || !pos) return 0;
    // (Track RF38: a drop left from one level is tried again from another)
    const level = Math.floor(pos.y + 1e-6);
    if (level !== this.sweepLevel) {
      this.sweepMissed.clear();
      this.sweepLevel = level;
    }
    const inv = w.inventory;
    const fits = (name: string) => inv.freeSlots().length > 0 || inv.slots.some((s) => s?.name === name && s.count < 64);
    const list: { id: bigint; pos: Vec3 }[] = [];
    for (const [id, e] of ents) {
      if (e.type !== 'minecraft:item' || !e.item || !FARM_ITEMS.has(e.item.name) || !fits(e.item.name) || this.sweepMissed.has(id)) continue;
      if (Math.abs(e.pos.x - origin.x) > r || Math.abs(e.pos.z - origin.z) > r || Math.abs(e.pos.y - origin.y) > 4) continue;
      list.push({ id, pos: { ...e.pos } });
    }
    if (list.length === 0) return 0;
    const standAt = (x: number, y: number, z: number) => this.d.stand(x, y, z);
    const counts = () => new Map([...FARM_ITEMS].map((n) => [n, inv.count(n)]));
    const before = counts();
    this.state = 'collect';
    this.stats.sweeps++;
    let walked = 0;
    let blocks = 0;
    // Track RF37: a level no walk got down (or up) to from the body's level is not tried again for the sweep's other cells
    // on it (on the Realm 8 walks one terrace down ended `unreachable` in 11 s, each a search and its retry). Track RF51:
    // levels by height (`floorLevel`), and the run's memory too (`levelWays`: what an earlier sweep or collect near here
    // learnt), the sweep's own failures going into it
    const noWay = new LevelWays(Infinity);
    const ways = this.levelWays();
    let skipped = 0;
    /** Walk `cells` in order, passing over a cell whose drops (indices into `of`) are gone; false when stopped. */
    const walk = async (cells: SweepCell[], of: { id: bigint }[]): Promise<boolean> => {
      for (const c of cells) {
        if (!this.go(gen)) return false;
        if (!c.drops.some((i) => ents.has(of[i]!.id))) continue;
        const here = this.d.position();
        const to = floorLevel(c.feet);
        if (here && (noWay.shut(here, to) || ways.shut(here, to))) {
          noWay.note(here, to); // (the step down below counts it)
          skipped++;
          continue;
        }
        if (here) blocks += Math.hypot(c.x + 0.5 - here.x, c.z + 0.5 - here.z);
        const g = await this.d.skills.goto({ type: 'block', p: { x: c.x, y: c.y, z: c.z } }, { timeoutTicks: 200, avoidFarmlandDrops: true, digWay: false, hurtFalls: false, ...(here ? { maxWay: wayBound(Math.hypot(c.x + 0.5 - here.x, c.z + 0.5 - here.z)) } : {}) });
        if (!this.alive(gen)) return false;
        if (!g.ok && g.reason === 'interrupted') return false;
        if (!g.ok && g.reason === 'unreachable' && here) {
          noWay.note(here, to);
          ways.note(here, to);
        }
        walked++;
      }
      return true;
    };
    // the rows first (long straight walks), then a cell next to each drop they left
    const rows = sweepRows(list.map((d) => d.pos), standAt, pos);
    const near = (d: Vec3) => {
      const f = this.d.position() ?? pos;
      return Math.abs(d.x - f.x) <= 1.5 && Math.abs(d.z - f.z) <= 1.5;
    };
    /** The last pickups by the body (the server hands an item over a tick or two after the touch). */
    const settle = async () => {
      for (let i = 0; i < SWEEP_SETTLE && this.go(gen) && list.some((d) => ents.has(d.id) && near(d.pos)); i++) await this.d.waitTicks(1);
    };
    if (!(await walk(rows, list))) return 0;
    await settle();
    const rest = list.filter((d) => ents.has(d.id));
    const cells = rest.length ? sweepCells(rest.map((d) => d.pos), standAt, this.d.position() ?? pos) : [];
    if (!(await walk(cells, rest))) return 0;
    await settle();
    let gained = 0;
    for (const [n, c] of counts()) {
      const d = c - (before.get(n) ?? 0);
      if (d <= 0) continue;
      gained += d;
      this.stats.collected[n] = (this.stats.collected[n] ?? 0) + d;
    }
    const missed = list.filter((d) => ents.has(d.id));
    for (const d of missed) this.sweepMissed.add(d.id);
    if (this.sweepMissed.size > 512) for (const id of [...this.sweepMissed]) if (!ents.has(id)) this.sweepMissed.delete(id);
    const here = this.d.position() ?? pos;
    const below = stepDown && noWay.size ? missed.filter((d) => itemLevel(d.pos.y) < floorLevel(here.y)) : [];
    if (below.length >= SWEEP_STEP_MIN && this.go(gen)) {
      below.sort((a, b) => Math.hypot(a.pos.x - here.x, a.pos.z - here.z) - Math.hypot(b.pos.x - here.x, b.pos.z - here.z));
      const t = below[0]!.pos;
      const down = await this.dropDown(gen, { type: 'near', p: t, r: 1.5 }, wayBound(Math.hypot(t.x - here.x, t.z - here.z), true), `the ${plural(below.length, 'drop')} at ${Math.floor(t.x)} ${Math.floor(t.y)} ${Math.floor(t.z)}`);
      if (down === 'down') {
        this.log.info(`farm: sweep of ${plural(list.length, 'drop')}: stepped down a terrace for the ${plural(below.length, 'drop')} on a level no walk reached`);
        return Math.max(1, gained);
      }
    }
    this.log.info(`farm: sweep of ${plural(list.length, 'drop')}: ${rows.length} row ends, then ${plural(cells.length, 'cell')} for ${plural(rest.length, 'drop')} left by the rows; ${walked} walked to, ${Math.round(blocks)} blocks, ${gained} items picked up, ${plural(missed.length, 'drop')} left${skipped ? `; ${plural(skipped, 'cell')} on a level no walk reached passed over` : ''}`);
    return gained;
  }

  /**
   * Track RF38: the farm's collects give up an item for the body's level (`missed`, cleared when the body stands on
   * another level: from a terrace lower the drop is walked to again) and pass over the other items on a level no walk
   * reached (`levelSkip`). On the Realm one run made 114 walks `unreachable` to drops one terrace down in 88 s.
   */
  private pickups(): Pick<CollectOptions, 'missed' | 'levelSkip' | 'digWay' | 'hurtFalls' | 'tally'> {
    const level = this.bodyLevel();
    if (level !== this.missedLevel) {
      this.collectMissed.clear();
      this.missedLevel = level;
    }
    // Track RF51: the levels the sweeps learnt too; and a pickup walk neither digs nor takes a fall that hurts (on the
    // Realm each walk one terrace down was planned three times: plain, digging up to 12 natural blocks of the field's
    // terraces, with the falls that hurt; 6 ticks to end `unreachable`, now 2)
    return { missed: this.collectMissed, levelSkip: this.levelWays(), digWay: false, hurtFalls: false, tally: this.pickTally }; // (Track RF61: said once a run, `end`)
  }

  private readonly collectMissed = new Map<bigint, Vec3>();
  /** Track RF61: the drops the run's collects left where they lay before and passed over on a level no walk reached. */
  private readonly pickTally = { left: new Set<bigint>(), level: new Set<bigint>() };
  private missedLevel: number | undefined;

  /**
   * Track RF51 (Realm check 47): the levels no pickup walk reached from the body's level, near where each was learnt,
   * shared by the drop sweeps and the collects; forgotten when the body's level changes (a step down, a jump up: the
   * field round it changed, a landing may be a way now).
   */
  private levelWays(): LevelWays {
    const p = this.d.position();
    const level = p ? floorLevel(p.y) : undefined;
    if (level !== this.waysLevel) {
      this.ways.clear();
      this.waysLevel = level;
    }
    return this.ways;
  }

  private readonly ways = new LevelWays();
  private waysLevel: number | undefined;

  private addCollected(c: CollectResult): void {
    for (const [k, v] of Object.entries(c.gained)) if (v > 0) this.stats.collected[k] = (this.stats.collected[k] ?? 0) + v;
  }

  private dropsNear(p: Vec3, r: number): boolean {
    const ents = this.d.world.entities;
    if (!ents) return false;
    for (const e of ents.values()) {
      if (e.type !== 'minecraft:item' || !e.item || !FARM_ITEMS.has(e.item.name)) continue;
      if (Math.abs(e.pos.x - p.x) <= r && Math.abs(e.pos.z - p.z) <= r && Math.abs(e.pos.y - p.y) <= 4) return true;
    }
    return false;
  }

  // ---- Track FD1: the other crops ------------------------------------------------------------------

  /**
   * The other crops near the field (skills/farm/extra.ts) once it has nothing left to do: said once a run, harvested
   * and planted again nearest first. `again`: the loop goes round first (paused, or the inventory full with something
   * the deposit stores); `done`: nothing (more) to do, or none of it can be done now.
   */
  private async extraPass(gen: number, radius: number, minFree: number, farmland: number): Promise<'done' | 'again'> {
    const o = this.opts!;
    if (o.extra === false || !this.go(gen)) return this.go(gen) ? 'done' : 'again';
    const centers = this.areas.length ? this.areas : [o.center];
    const scan = this.extra.scan(centers, radius, o.only);
    if (!this.extraSaid) {
      this.extraSaid = true;
      const line = extraLine(scan);
      if (line) this.say(line);
    }
    if (scan.work.length === 0) return 'done';
    this.state = 'harvest';
    const r = await this.extra.pass({ centers, radius, go: () => this.go(gen), minFree, ...(o.only ? { only: o.only } : {}) });
    if (!this.alive(gen)) return 'again';
    if (r === 'stopped') return 'again';
    if (r === 'full') {
      if (this.depositables().length > 0) return 'again';
      if (!this.extraFullSaid) {
        this.extraFullSaid = true;
        this.say(`farm: inventory full and nothing the deposit may store; ${plural(this.extra.last?.work.length ?? 0, 'other crop')} left`);
      }
      return 'done';
    }
    if (farmland === 0) this.log.info(`farm: no farmland near; ${extraDone(this.extra.stats) || 'no other crop harvested'}`);
    return 'done';
  }

  /** Track FD1: the outcome of a run for one other crop: `done, 6 melon harvested` or `no ripe melon within 8`. */
  private onlyLine(kind: ExtraKind, radius: number): string {
    const n = this.extra.stats.harvested[kind] ?? 0;
    const label = EXTRA_CROPS[kind].label;
    const growing = this.extra.last?.growing[kind] ?? 0;
    if (n > 0) return `done, ${n} ${label} harvested${growing ? ` (${growing} growing)` : ''}`;
    return `no ripe ${label} within ${radius}${growing ? ` (${growing} growing)` : ''}`;
  }

  // ---- deposit -------------------------------------------------------------------------------------

  private findChest(): Vec3 | undefined {
    if (this.chest) return this.chest;
    const o = this.opts!;
    const isChest = (b: { name: string }) => b.name === 'chest' || b.name === 'barrel';
    // Track PF1 (F3): the nearest one the run has not found unusable (CHEST_CHOICES of each origin, nearest first)
    // Track RF45: and not one an earlier run found no way to (the farmland record keeps it CHEST_REFUSED_MS): on the Realm
    // 341 69 -45 and -78 were tried and dropped by every run and named in its end line
    // Track RF54 (Realm check 50): and not one remembered full with no room for what goes in (rememberedFull): the run
    // walked 31 s to 389 74 -63 that two runs before had found full
    // Track RF57 (Realm check 52): per double chest: a half is out with its other half (chestOut)
    const usable = (ps: Vec3[]): Vec3[] => ps.filter((p) => !this.chestOut(p, true));
    const found = usable(this.d.world.find(isChest, { origin: o.center, radius: (o.radius ?? 8) + 16, max: CHEST_CHOICES }));
    // following the field: the bot may be far from the start by now
    const at = o.follow ? this.d.position() : undefined;
    const follow = at ? usable(this.d.world.find(isChest, { origin: at, radius: (o.radius ?? 8) + 16, max: CHEST_CHOICES })) : [];
    // Track RF55: with a planner, the shortest walk of these, the chests the run stored in near the field too
    this.chest = this.d.plan ? this.byWalk([...found, ...follow, ...this.storedNear()]) : (found[0] ?? follow[0]);
    if (this.chest) this.log.info(`farm: using the chest at ${fmt(this.chest)}`);
    return this.chest;
  }

  /**
   * Track RF55 (Realm check 51): of the candidate chests, the one with the shortest walk from the body (the walk
   * walkToChest plans: within the near bound and FARM_WAY_LONG more, no drop onto farmland), planned nearest first by
   * the straight line, CHEST_CHOICES at most and within CHEST_WEIGH_MS. On the Realm the mid-run deposit at the field's
   * east end took the hut's chest 21 blocks off as the crow flies, a 115-block walk round the field's wall (28 s), while
   * the chest the trip home had stored in stood by the field's west end. None with a planned way: the nearest by the
   * straight line, as before (its walk may still step down a terrace: walkToChest's dropDown).
   */
  private byWalk(cands: readonly Vec3[]): Vec3 | undefined {
    const me = this.d.position();
    const line = (p: Vec3): number => (me ? Math.hypot(p.x + 0.5 - me.x, p.y + 0.5 - me.y, p.z + 0.5 - me.z) : 0);
    // one of each double chest: its other half (a walk of the same length) is not planned again
    const seen = new Set<string>();
    const all: Vec3[] = [];
    for (const p of [...cands].sort((a, b) => line(a) - line(b))) {
      if (seen.has(posKey(p))) continue;
      seen.add(posKey(p));
      for (const h of chestNeighbours((q) => this.d.world.blockAt(q), p, this.d.world.blockAt(p)?.name ?? '')) seen.add(posKey(h));
      all.push(p);
    }
    if (all.length <= 1 || !me) return all[0];
    const t0 = performance.now();
    const walks: { p: Vec3; blocks: number | undefined }[] = [];
    for (const p of all.slice(0, CHEST_CHOICES)) {
      if (walks.length > 0 && performance.now() - t0 > CHEST_WEIGH_MS) break;
      const bound = (nearBlockBound(me, p).maxWay ?? nearWay(me, { x: p.x + 0.5, y: p.y + 0.5, z: p.z + 0.5 })) + FARM_WAY_LONG;
      const r = this.d.plan?.({ type: 'getToBlock', p, reach: 4, face: false }, { maxWay: bound });
      walks.push({ p, blocks: r?.status === 'found' ? r.blocks : undefined });
    }
    const best = walks.filter((w) => w.blocks !== undefined).sort((a, b) => a.blocks! - b.blocks! || line(a.p) - line(b.p))[0];
    const ms = Math.round(performance.now() - t0);
    const here = { x: Math.floor(me.x), y: Math.floor(me.y), z: Math.floor(me.z) };
    this.log.info(`farm: chests by walk from ${fmt(here)}: ${walks.map((w) => `${fmt(w.p)} ${Math.round(line(w.p))} off, ${w.blocks !== undefined ? `a walk of ${Math.round(w.blocks)}` : 'no short way'}`).join('; ')}${all.length > walks.length ? `; ${all.length - walks.length} more not planned` : ''} (${ms} ms)`);
    return best?.p ?? all[0];
  }

  /** Track RF55: the chests the run stored in (its deposits, the trips home) near the field and usable now (stashChest's `run`). */
  private storedNear(): Vec3[] {
    const box = this.seenBox();
    if (!box) return [];
    const near = (p: Vec3): boolean =>
      p.x >= box.min.x - FIELD_CHEST_NEAR && p.x <= box.max.x + FIELD_CHEST_NEAR && p.z >= box.min.z - FIELD_CHEST_NEAR && p.z <= box.max.z + FIELD_CHEST_NEAR && p.y >= box.min.y - FIELD_CHEST_DY && p.y <= box.max.y + FIELD_CHEST_DY;
    return [...this.storedIn.values()].filter((p) => near(p) && !this.chestOut(p, true) && /chest|barrel/.test(this.d.world.blockAt(p)?.name ?? ''));
  }

  /**
   * Track PF1 (F3): the chest chosen by the run (not one the owner named) is no use (`why`): the next deposit goes to the
   * nearest other one, else home (tripHome) or the full-inventory wait. On the Realm the nearest chest to a field was in a
   * house with no way to it within the walk's bound; the job tried it three times and stopped after 909 carrots.
   */
  private dropChest(chest: Vec3, why: string, halves: readonly Vec3[] = [], items: readonly string[] = []): void {
    if (this.opts?.chest || this.chest !== chest) return;
    if (why === 'no way to it') this.known.refuseChest(chest, why); // (Track RF45: the next runs skip it a while)
    // Track RF54: a full one too, with both halves and the items it had no room for (refusedBefore: the next runs skip it
    // for those items until it is read again with room)
    if (why === 'full') for (const p of [chest, ...halves]) this.known.refuseChest(p, why, undefined, items);
    this.badChests.add(posKey(chest));
    this.badWhy.set(posKey(chest), why);
    for (const p of halves) this.badChests.add(posKey(p)); // (not said again in the stop line)
    this.chest = undefined;
    this.chestDropped = true;
    this.log.info(`farm: not the chest at ${fmt(chest)}${halves.length ? ` (nor its other half at ${halves.map(fmt).join(', ')})` : ''} (${why}): the next deposit goes to another one`);
  }

  /**
   * Track RF57 (Realm check 52): a chest kept out of the choice, applied per double chest: the run dropped it or its other
   * half, an earlier run refused one of them (refusedBefore), or (`full`) the memory holds one of them full with no room
   * (rememberedFull). On the Realm the walk weighed 341 69 -46, the other half of 341 69 -45 the skip line had just named.
   */
  private chestOut(p: Vec3, full: boolean): boolean {
    if (this.machineOut(p)) return true;
    const halves = [p, ...this.otherHalf(p)];
    return halves.some((h) => this.badChests.has(posKey(h)) || this.refusedBefore(h) || (full && this.rememberedFull(h)));
  }

  /**
   * Track RF59 (Realm check 55): a chest that is part of a machine (skills/container/machine.ts chestMachine: one a hopper
   * feeds or empties) is never the run's choice, logged once: on the Realm the end stash chose the output chest of the
   * owner's hopper smelter (`using the chest at 340 66 -45 for the seeds left`), and RC52's mid-run deposit had stored 121
   * carrots in it. A chest the owner names (`!farm ... x y z`) is not chosen here: it is used as named.
   */
  private machineOut(p: Vec3): boolean {
    const why = chestMachine(this.d.world, p);
    if (!why) return false;
    if (!this.refusedSaid.has(posKey(p))) this.skipSaid(p, machineWords(why));
    return true;
  }

  /** Track RF57: the other half of a double chest: its block entity's pair (RF54), else the chests beside it of its kind. */
  private otherHalf(p: Vec3): Vec3[] {
    const w = this.d.world;
    const kind = w.blockAt(p)?.name ?? '';
    const be = chestPairOf(w.blockEntityAt && ((q) => w.blockEntityAt!(q)), (q) => w.blockAt(q), p, kind);
    return be ? [be] : chestNeighbours((q) => w.blockAt(q), p, kind);
  }

  /** Track RF45: chests an earlier run found no way to, said once a run in the log. */
  private readonly refusedSaid = new Set<string>();

  /**
   * Track RF45: an earlier run found no way to this chest (within CHEST_REFUSED_MS): kept out of the choice, logged once.
   * Track RF54: or found it full, while every item to store now is one it had no room for and no read of the chest since
   * (the home memory's, chests()) shows room for one of them.
   */
  private refusedBefore(p: Vec3): boolean {
    const r = this.known.chestRefused(p);
    if (!r) return false;
    const k = posKey(p);
    if (r.why === 'full') {
      const items = this.storeNames();
      if (items.length > 0 && r.items?.length && !items.every((n) => r.items!.includes(n))) return false;
      const read = this.memoryRecord(p);
      if (read?.readAt !== undefined && r.at !== undefined && read.readAt > r.at && chestHasRoom(read, items)) return false;
      if (!this.refusedSaid.has(k)) {
        const ago = r.at !== undefined ? ` ${hoursText(this.now() - r.at)} ago` : '';
        this.skipSaid(p, `full when a run opened it${ago}${r.items?.length ? `, no room for ${r.items.join(', ')}` : ''}; skipped until it is read with room, or in ${hoursText(r.until - this.now())}`);
      }
      return true;
    }
    if (!this.refusedSaid.has(k)) this.skipSaid(p, `${r.why} on an earlier run; tried again in ${Math.max(1, Math.round((r.until - this.now()) / 3600_000))} h`);
    return true;
  }

  /**
   * Track RF55 (Realm check 51): a chest kept out of the choice, said once in the log, and a double chest once for both
   * halves (`farm: not the chest at 388 74 -63 (nor its other half at 389 74 -63) (full when ...)`): on the Realm the
   * end stash logged the same skip for 388 74 -63 and for 389 74 -63, the two halves of one double chest.
   */
  private skipSaid(p: Vec3, why: string): void {
    const k = posKey(p);
    if (this.refusedSaid.has(k)) return;
    this.refusedSaid.add(k);
    const halves = chestNeighbours((q) => this.d.world.blockAt(q), p, this.d.world.blockAt(p)?.name ?? '');
    if (halves.some((h) => this.refusedSaid.has(posKey(h)))) return; // (said with its other half)
    for (const h of halves) this.refusedSaid.add(posKey(h));
    this.log.info(`farm: not the chest at ${fmt(p)}${halves.length ? ` (nor its other half at ${halves.map(fmt).join(', ')})` : ''} (${why})`);
  }

  /**
   * Track RF54: the home memory (chests()) holds the chest as read full, with no room for any item to store now: kept
   * out of the choice, logged once. Its record is its last read, so a chest read with room since is chosen again.
   */
  private rememberedFull(p: Vec3): boolean {
    const c = this.memoryRecord(p);
    if (!c || chestHasRoom(c, this.storeNames())) return false;
    if (!this.refusedSaid.has(posKey(p))) this.skipSaid(p, `remembered full${c.readAt !== undefined ? ` when read ${hoursText(this.now() - c.readAt)} ago` : ''}, no room for ${this.storeNames().join(', ') || 'what I carry'}`);
    return true;
  }

  /** Track RF54: the home memory's record of the container at `p`, if it holds one. */
  private memoryRecord(p: Vec3): FarmChestRecord | undefined {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    return this.d.chests?.()?.near({ x: x + 0.5, y: y + 0.5, z: z + 0.5 }, 1.5).find((c) => c.x === x && c.y === y && c.z === z);
  }

  /** Track RF54: the items a deposit would store now (the produce and spare seeds, and the end's surplus). */
  private storeNames(): string[] {
    return [...new Set([...this.depositables().map((s) => s.name), ...Object.keys(this.surplusCounts())])];
  }

  /**
   * Track RF43: the stop line when every chest near was tried: `the chests near the field are full (340 66 -45, 190 66
   * -63); no way to the chest at 341 69 -46` (a double chest's other half not said again).
   */
  private chestsWhy(): string {
    const by = new Map<string, string[]>();
    for (const [k, why] of this.badWhy) by.set(why, [...(by.get(why) ?? []), k.split(',').join(' ')]);
    const one = (at: string[]) => at.length === 1;
    return [...by].map(([why, at]) => (why === 'full' ? `the chest${one(at) ? '' : 's'} at ${at.join(', ')} ${one(at) ? 'is' : 'are'} full` : `the chest${one(at) ? '' : 's'} at ${at.join(', ')}: ${why}`)).join('; ');
  }

  /**
   * Stacks to deposit (depositPlan): produce that is no seed, then of each seed item the stacks the known empty
   * farmland does not want; wanted seeds only while fewer than minFreeSlots are free. The largest stack of each seed
   * always stays.
   */
  depositables(): ItemStack[] {
    return depositPlan(this.d.world.inventory.slots, this.wants, this.opts?.minFreeSlots ?? 2, this.keepBack());
  }

  /**
   * Track FD1: what the unload chore keeps of each item (skills/home/unloader.ts heldBack: the food reserve the crops fill
   * after the other food, the seed reserve of each item the farm plants, the sugar cane of one rocket round); undefined
   * without the rules (tests). MED3 on the Realm: the farm's chest trip stored the bot's own 61 carrots.
   */
  keepBack(): Map<string, number> | undefined {
    const r = this.d.keepRules?.();
    if (!r) return undefined;
    const slots: UnloadSlot[] = [];
    this.d.world.inventory.slots.slice(0, 36).forEach((s, slot) => {
      if (s && s.count > 0) slots.push({ slot, name: s.name, count: s.count });
    });
    return heldBack(slots, {
      ...(r.foodReserve !== undefined ? { foodReserve: r.foodReserve } : {}),
      ...(r.seedReserve !== undefined ? { seedReserve: r.seedReserve } : {}),
      ...(r.fireworksKeep !== undefined ? { fireworksKeep: r.fireworksKeep } : {}),
      ...(r.milkKeep !== undefined ? { milkKeep: r.milkKeep } : {}),
    }).all;
  }

  /**
   * Track RF13 (F2): a run done puts the seeds the field does not need any more into its chest (`stash`): on the Realm a
   * field of 1 678 farmland ended carrying 1 289 carrots, which the next home chore put into the home chests. The chest
   * the run used, else one near the field (no trip home for it); the produce stays carried.
   */
  private async stashSurplus(gen: number): Promise<void> {
    this.unstashed = undefined;
    if (!this.opts?.stash) return;
    // Track FD1: with autoUnload off the bot keeps what it carries; only a full inventory makes a deposit
    const rules = this.d.keepRules?.();
    if (rules && !rules.autoUnload) {
      if (this.surplusLeft()) this.log.info('farm: autoUnload is off: the seeds left stay carried');
      return;
    }
    if (!this.surplusLeft()) return;
    // Track RF40: a chest the run chose that is no use is dropped (PF1's dropChest) and the next nearest one tried, as a
    // deposit does. On the Realm the run's last chest (388 74 -63, 17 blocks from the bot as the crow flies) stood in a
    // house beyond the field's south wall: the walk round the wall is longer than the chest walk's bound (129 blocks), and
    // the seeds stayed carried with `the seeds left were not stored`.
    // Track RF46 (Realm check 43): past the chests in view near the start or the bot, the ones the run stored in and the
    // remembered ones near the field (stashChest): on the Realm the field's own chests stood 26 to 30 off the start and
    // the run ended with 206 carrots over the keep, 65 off home, and no line.
    // Track RF50 (Realm check 46): the stash goes on until the surplus is stored or no chest is left. On the Realm the run
    // ended by the field's east end, findChest chose a hut's chest 21 off as the crow flies (a 118.7-block walk), it took
    // 85 and was full, and the stash returned as soon as anything was stored: 850 over the keep stayed carried with no
    // line and no walk home. The order is the run's own: the chest it deposited in, the chests it stored in near the field
    // (the trip home's field chest was 350 66 -31), then findChest's nearest in view, then the remembered ones near the
    // field. A chest dropped (full, no way, did not open, took nothing) hands on to the next; one the owner named is the
    // only one; a walk cut by a fight ends the stash.
    // Track RF59 (Realm check 55): the stash waits out a fight that pauses the run (before, the run ended `done` while
    // the bow shot, the seeds carried and the chest written off); a walk cut by fights twice ends the stash in words
    let tries = 0;
    for (; tries < CHEST_CHOICES && this.surplusLeft(); tries++) {
      const chest = this.stashNext();
      if (!chest) break;
      const stored = await this.depositTrip(gen, chest, true);
      if (!(await this.pauseOver(gen))) return;
      if (this.walkCut) {
        this.depositWhy = `fights cut the walk to the chest at ${fmt(chest)} ${CHEST_WALK_CUTS + 1} times`;
        tries++;
        break;
      }
      if (this.chest !== chest) continue; // (dropped: the next one)
      if (this.opts.chest || !stored) {
        tries++;
        break; // (the chest the owner named, or the walk cut)
      }
      if (this.surplusLeft()) {
        // stored part and not full (a deposit error): not this one again
        this.depositWhy = `the chest at ${fmt(chest)} took only part`;
        this.dropChest(chest, 'it took only part');
      }
    }
    if (!(await this.pauseOver(gen))) return;
    const left = this.surplusCounts();
    if (Object.keys(left).length === 0) return;
    this.unstashed = left;
    const last = this.depositWhy ?? 'no chest took them';
    const why = tries > 1 ? `${plural(tries, 'chest')} tried, ${last}` : tries > 0 ? last : 'no chest near the field';
    const after = this.opts.afterStash?.();
    const tail = after === 'walk' ? '; I take them home' : after === 'chore' ? '; the home chore stores them' : after === 'far' ? '; home is too far to walk them there (!home go)' : '';
    this.say(`farm: ${Object.entries(left).map(([k, v]) => `${countText(v)} ${k}`).join(', ')} over what I keep not stored: ${why}${tail}`);
  }

  /**
   * Track RF46: the seeds over the keep the end's stash did not store (by item), when it stored none or only part; the
   * caller walks home with them (FarmOptions.afterStash `walk`).
   */
  unstashed: Record<string, number> | undefined;

  /** Track RF46: chests the run stored the field's produce in (its own deposits and the trips home), by position key. */
  private readonly storedIn = new Map<string, Vec3>();

  /**
   * Track RF50: the end stash's next chest: the run's chest, then one the run stored in near the field (`run`), then
   * findChest's nearest in view, then a remembered one near the field (`known`).
   */
  private stashNext(): Vec3 | undefined {
    if (this.chest) return this.chest; // (the run's chest, or the one the owner named)
    return this.stashChest('run') ?? this.findChest() ?? this.stashChest('known');
  }

  /**
   * Track RF46: the end's stash past findChest: a chest the run stored in (`run`), else a container the home logistics
   * remember (`known`), within FIELD_CHEST_NEAR across of the farmland the run saw (FIELD_CHEST_DY up or down); not one the
   * run dropped or an earlier run found no way to, nor one remembered full with no room for the surplus. Nearest to the
   * bot first; it becomes the run's chest (a failed trip drops it as findChest's). Track RF50: `run` comes before
   * findChest's pick (a chest in view may be a long walk round a wall), `known` after it.
   */
  private stashChest(which: 'run' | 'known'): Vec3 | undefined {
    const box = this.seenBox();
    const me = this.d.position();
    if (!box || !me) return undefined;
    const near = (p: Vec3): boolean =>
      p.x >= box.min.x - FIELD_CHEST_NEAR && p.x <= box.max.x + FIELD_CHEST_NEAR && p.z >= box.min.z - FIELD_CHEST_NEAR && p.z <= box.max.z + FIELD_CHEST_NEAR && p.y >= box.min.y - FIELD_CHEST_DY && p.y <= box.max.y + FIELD_CHEST_DY;
    const usable = (p: Vec3): boolean => near(p) && !this.chestOut(p, false);
    const left = Object.keys(this.surplusCounts());
    const room = (c: FarmChestRecord): boolean => chestHasRoom(c, left);
    const out = new Map<string, Vec3>();
    if (which === 'run') for (const [k, p] of this.storedIn) if (usable(p)) out.set(k, p);
    const center = { x: (box.min.x + box.max.x) / 2, y: (box.min.y + box.max.y) / 2, z: (box.min.z + box.max.z) / 2 };
    // (the query a little wider than the box's corner: the memory measures to cell centres; `near` decides)
    const reach = Math.hypot(box.max.x - box.min.x, box.max.z - box.min.z) / 2 + FIELD_CHEST_NEAR * Math.SQRT2 + 2;
    const passed: string[] = [];
    const memory = which === 'known' ? this.d.chests?.() : undefined;
    for (const c of memory?.near(center, reach) ?? []) {
      const p = { x: c.x, y: c.y, z: c.z };
      if (out.has(posKey(p)) || this.storedIn.has(posKey(p))) continue;
      const block = this.d.world.blockAt(p)?.name;
      const why = c.kind.includes('shulker') ? 'a shulker box' : !near(p) ? 'not near the field' : this.machineOut(p) ? 'part of a machine' : !usable(p) ? 'dropped' : !room(c) ? 'full' : block && !/chest|barrel/.test(block) ? `${block} there now` : undefined;
      if (why) passed.push(`${fmt(p)} ${why}`);
      else out.set(posKey(p), p);
    }
    const d2 = (p: Vec3): number => (p.x + 0.5 - me.x) ** 2 + (p.z + 0.5 - me.z) ** 2;
    const pick = [...out.values()].sort((a, b) => d2(a) - d2(b))[0];
    if (!pick) {
      if (which === 'run') return undefined;
      this.log.info(`farm: no chest near the field for the seeds left (${memory ? `${plural(passed.length, 'remembered container')} near it${passed.length ? `: ${passed.slice(0, 4).join(', ')}` : ''}` : 'no chest memory'})`);
      return undefined;
    }
    this.chest = pick;
    this.log.info(`farm: using the chest at ${fmt(pick)} for the seeds left (${this.storedIn.has(posKey(pick)) ? 'stored in this run' : 'a known one near the field'})`);
    return pick;
  }

  /** Track RF46: the bounding box of the farmland the run saw (the field), undefined before any. */
  private seenBox(): { min: Vec3; max: Vec3 } | undefined {
    if (this.soils.size === 0) return undefined;
    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (const p of this.soils.values()) {
      min.x = Math.min(min.x, p.x);
      min.y = Math.min(min.y, p.y);
      min.z = Math.min(min.z, p.z);
      max.x = Math.max(max.x, p.x);
      max.y = Math.max(max.y, p.y);
      max.z = Math.max(max.z, p.z);
    }
    return { min, max };
  }

  /** Track RF46: the seeds over the keep, by item (what the end's stash would store). */
  private surplusCounts(): Record<string, number> {
    const slots = this.d.world.inventory.slots;
    const out: Record<string, number> = {};
    if (this.d.skills.depositSlots) for (const m of surplusMoves(slots, this.wants, this.keepBack())) out[m.name] = (out[m.name] ?? 0) + m.count;
    else for (const st of seedStacks(slots, this.wants, this.keepBack()).surplus) out[st.name] = (out[st.name] ?? 0) + st.count;
    return out;
  }

  /** Track RF44: seeds over what the run keeps are carried (to the item with depositSlots, else by whole stacks). */
  private surplusLeft(): boolean {
    const slots = this.d.world.inventory.slots;
    return this.d.skills.depositSlots ? surplusMoves(slots, this.wants, this.keepBack()).length > 0 : seedStacks(slots, this.wants, this.keepBack()).surplus.length > 0;
  }

  /** `end` (Track RF13): the run's last trip, with the surplus seeds only (stashSurplus). */
  private async depositTrip(gen: number, chest: Vec3, end = false): Promise<boolean> {
    const first = this.stats.planted + this.stats.harvested === 0;
    this.chestDropped = false;
    this.walkCut = false;
    this.state = 'to_chest';
    this.stats.trips++;
    const g = await this.walkToChest(gen, chest);
    if (!this.alive(gen)) return false;
    if (!g.ok && g.cut) {
      // Track RF59: cut by a fight twice (walkToChest walked once more after the first): no verdict on the chest, no
      // error of the run (the end line said `(goto chest: ... failed (interrupted))`); the caller tries again or ends
      this.walkCut = true;
      this.log.info(`farm: the walk to the chest at ${fmt(chest)} was cut ${CHEST_WALK_CUTS + 1} times; the chest stays a choice`);
      return false;
    }
    if (!g.ok) {
      this.depositWhy = g.why;
      this.lastError = `goto chest: ${g.why}`;
      this.log.warn(`farm: ${this.lastError}`);
      this.dropChest(chest, 'no way to it');
      return false;
    }
    this.state = 'deposit';
    const o = await this.d.skills.open(chest);
    if (!this.alive(gen)) return false;
    if (!o.ok) {
      this.depositWhy = `the chest at ${fmt(chest)} did not open (${o.reason})`;
      this.lastError = `open chest: ${o.reason}`;
      this.log.warn(`farm: ${this.lastError}`);
      this.dropChest(chest, 'it did not open');
      return false;
    }
    // the plan as the chest is reached, by slot and item: a stack the chest took part of (a partial stack there) is a
    // new object in its slot, and its rest is stored too
    const slots = this.d.world.inventory.slots;
    const chosen = new Map<number, string>();
    for (const st of end ? seedStacks(slots, this.wants, this.keepBack()).surplus : this.depositables()) chosen.set(slots.indexOf(st), st.name);
    // (Track RF44: the end's surplus to the item where the skill can)
    const exact = end && this.d.skills.depositSlots ? surplusMoves(slots, this.wants, this.keepBack()) : undefined;
    const r = exact ? await this.d.skills.depositSlots!(o.view, exact) : await this.d.skills.deposit(o.view, (i) => chosen.get(slots.indexOf(i)) === i.name);
    for (const [k, v] of Object.entries(r.moved)) this.stats.deposited[k] = (this.stats.deposited[k] ?? 0) + v;
    if (r.total > 0) this.storedIn.set(posKey(chest), chest); // (Track RF46: the end's stash may come back to it)
    const double = o.view.slots.length > 27;
    await this.d.skills.closeContainer(o.view);
    this.log.info(`farm: deposited ${JSON.stringify(r.moved)}${r.ok ? '' : ` (${r.reason})`}`);
    // Track RF43 (Realm check 40): a full chest is said full and dropped with its other half (a double chest is one
    // container: on the Realm the run tried 340 66 -45, then its other half 340 66 -46, both `container_full`, and the
    // third failure in a row named a chest with no way to it); before, a chest that took part of the harvest was kept
    // and the line said `(keeping 903 carrot to plant)` for what the full chest left
    const full = r.reason === 'container_full';
    // Track RF45: a chest dropped before this one is no error of the run once the harvest is stored (on the Realm the done
    // line's detail named `goto chest: I can't find a way ... to the chest at 341 69 -45` though the run stored fine)
    // (Track RF50: and a full chest before it: the end's stash goes on to the next chest)
    if (r.total > 0 && /^((goto|open) chest|deposit): /.test(this.lastError ?? '')) this.lastError = undefined;
    if (r.total > 0) this.say(end ? this.stashLine(chest, r.moved) : this.depositLine(chest, r.moved, first, full));
    if (!r.ok) this.lastError = `deposit: ${r.reason}`;
    if (full) {
      this.depositWhy = `the chest at ${fmt(chest)} is full`;
      const kind = this.d.world.blockAt(chest)?.name ?? 'chest';
      this.dropChest(chest, 'full', double ? chestNeighbours((p) => this.d.world.blockAt(p), chest, kind) : [], [...new Set([...chosen.values(), ...(exact ?? []).map((m) => m.name)])]);
    } else if (r.total === 0) {
      this.depositWhy = `the chest at ${fmt(chest)} took nothing${r.reason ? ` (${r.reason})` : ' (full?)'}`;
      this.dropChest(chest, 'it took nothing');
    }
    return r.total > 0;
  }

  /** Three deposit trips failed in a row: the job stops, saying why in the owner's words (Track FM1). */
  private depositStop(gen: number, tried = false): FarmState {
    // Track RF43: every chest near tried: the line names why each was no use (`the chests at ... are full`)
    // (one chest tried: its own words, `I can't find a way of 44 blocks or less to the chest at ...`)
    const each = tried && this.badWhy.size > 1 ? this.chestsWhy() : '';
    this.stopWhy = each ? `no chest near the field takes the harvest: ${each}` : (this.depositWhy ?? `I could not store the harvest in the chest${this.chest ? ` at ${fmt(this.chest)}` : ''}`);
    // Track PF1 (F3): `tried`: every chest near was tried, each once
    this.lastError = `${tried ? `no chest near took the harvest (${plural(this.badWhy.size, 'chest')} tried)` : 'deposit failed 3 times in a row'}: ${this.stopWhy}`;
    return this.end(gen, 'failed');
  }

  /**
   * Track RF37: whether the only way to `goal` within `bound` blocks drops onto farmland (a plan with the farmland rule
   * lifted finds one that does). Only to say why a walk was refused: never walked.
   */
  private onlyDrop(goal: NavGoal, bound: number | undefined): boolean {
    const p = this.d.plan?.(goal, { ...(bound !== undefined ? { maxWay: bound } : {}), drops: true });
    if (p?.status !== 'found' || farmlandDrop(p.path, (q) => this.d.world.blockAt(q)) <= SAFE_FALL) return false;
    this.stats.dropWays++;
    return true;
  }

  /**
   * Track RF38, decision 0142 addendum, docs/dev/farming.md "Terraced fields": the step down a terrace when every way to
   * `goal` within `bound` drops onto farmland (a terraced field whose terraces step down onto each other, its walkways
   * higher than the field: the owner's carrot field). The first landing on farmland of the way planned with drops (each
   * priced, nav/navigator.ts FARMLAND_DROP_COST: the fewest) is chosen again beside it along the terrace's edge
   * (`landingChoices`: a ripe crop first, then empty farmland with its seed carried, a young crop last); the walk goes to
   * its take-off with no drop, harvests a ripe crop there from above, steps down onto the cell and waits for the farmland
   * watch (`landing.settle`): one terrace down tramples about 1 landing in 4 on BDS, and a trampled cell is tilled and
   * planted again at once (the seed named before the drop). A cell the landing kept is planted from where the body
   * stands (a crop has no collision box). Only with a hoe carried (without one a trampled cell stays dirt: the work is
   * left and said, as with no way). 'down': the body stands one terrace lower (the caller plans again from there);
   * 'none': no such way; 'stop': the job ended or was pre-empted.
   */
  private async dropDown(gen: number, goal: NavGoal, bound: number | undefined, where: string): Promise<'down' | 'none' | 'stop'> {
    const w = this.d.world;
    const blockAt = (p: Vec3) => w.blockAt(p);
    this.dropWhy = undefined;
    if (!this.hoe()) return 'none';
    const p = this.d.plan?.(goal, { ...(bound !== undefined ? { maxWay: bound } : {}), drops: true });
    if (p?.status !== 'found') return this.noDrop(`no way to it within ${bound ?? 'the'} blocks even with a step down`);
    const i = firstLanding(p.path, blockAt);
    if (i < 1) return this.noDrop('its way has no step down onto farmland');
    const state = (soil: Vec3): number => {
      const c = fieldCell(blockAt, soil, this.memory.get(posKey(soil)));
      if (c.state === 'mature') return 0;
      if (c.state === 'empty') return this.seedFor(c) && w.inventory.count(this.seedFor(c)!) > 0 ? 1 : 2;
      return 4;
    };
    const choices = landingChoices(p.path[i - 1]!, p.path[i]!, this.d.stand, blockAt, state);
    // the take-off walked to with no drop (the planned one is: no landing on farmland comes before it)
    const pick = choices.find((c) => {
      const way = this.d.plan?.({ type: 'block', p: c.off }, bound !== undefined ? { maxWay: bound } : {});
      return way?.status === 'found';
    });
    if (!pick) return this.noDrop(`no walk without a drop to the edge above ${fmt(floorOf(p.path[i]!.x, p.path[i]!.y, p.path[i]!.z, p.path[i]!.feet))}`);
    this.state = 'walk';
    const g = await this.d.skills.goto({ type: 'block', p: pick.off }, { timeoutTicks: 2400, avoidFarmlandDrops: true, digWay: false, ...(bound !== undefined ? { maxWay: bound } : {}) });
    if (!this.alive(gen) || this.paused || (!g.ok && g.reason === 'interrupted')) return 'stop';
    if (!g.ok) return this.noDrop(`the walk to the edge at ${fmt(pick.off)} failed (${g.reason ?? 'unknown'})`);
    let cell = fieldCell(blockAt, pick.soil, this.memory.get(posKey(pick.soil)));
    const ripe = cell.state === 'mature' && this.inReachNow('harvest', cell);
    if (ripe) {
      await this.harvest(cell);
      if (!this.go(gen)) return 'stop';
      cell = fieldCell(blockAt, pick.soil, this.memory.get(posKey(pick.soil)) ?? cell.kind);
    }
    const seed = cell.state === 'empty' ? this.seedFor(cell) : undefined;
    if (seed) this.d.landing?.expect(pick.soil, seed);
    const since = this.d.tick?.() ?? 0;
    const offFeet = this.d.position()?.y ?? pick.off.y + 1;
    this.state = 'walk';
    // Track RF40: the step off creeps (creepDrops), so the body lands on the cell chosen, not the one beyond it
    const down = await this.d.skills.goto({ type: 'block', p: pick.land }, { timeoutTicks: 200, digWay: false, maxWay: 4, creepDrops: true });
    if (!this.alive(gen) || (!down.ok && down.reason === 'interrupted')) return 'stop';
    // Track RF40: the step is judged by the body, not the goto. A landing that trampled its cell stands on a full dirt
    // block, a block over the goal's node, and the goto ended `unreachable`: on the Realm 3 steps made that way were
    // counted as no way and their stands' cells said left with the no-hoe line while the watch tilled the landing.
    const landed = await this.touchdown(since, offFeet);
    if (!landed) return this.noDrop(`the step onto ${fmt(pick.soil)} did not land (${down.ok ? 'no landing seen' : (down.reason ?? 'unknown')})`);
    this.stats.landings++;
    const soil = landed;
    const out = (await this.d.landing?.settle(soil, since)) ?? (TRAMPLED_SOILS.has(blockAt(soil)?.name ?? '') ? 'left' : 'kept');
    if (!this.alive(gen)) return 'stop';
    if (out !== 'kept') this.stats.landingsTrampled++;
    if (out === 'left' || out === 'failed') this.stats.landingsLeft++;
    // (Track RF45: with the watch's mends counted as they come (onMended), the step counts none itself)
    if (!this.d.landing?.onMended && (out === 'planted' || out === 'tilled')) this.stats.tilled++;
    if (!this.d.landing?.onMended && out === 'planted') this.stats.planted++;
    // the landing chosen, harvested before and not trampled (or landed beside): planted from where the body stands
    const now = fieldCell(blockAt, pick.soil, this.memory.get(posKey(pick.soil)) ?? cell.kind);
    if (now.state === 'empty' && seed && w.inventory.count(seed) > 0 && !(posKey(soil) === posKey(pick.soil) && out !== 'kept')) {
      const r = await this.d.skills.place(now.crop, { face: 'up', item: seed, box: [] });
      if (r.ok) {
        this.stats.planted++;
        this.plantedSeeds.set(seed, (this.plantedSeeds.get(seed) ?? 0) + 1);
      }
    }
    const beside = posKey(soil) !== posKey(pick.soil) ? ` (chosen: ${fmt(pick.soil)})` : '';
    this.log.info(`farm: stepped down onto the farmland at ${fmt(soil)}${beside} (the only way to ${where}${ripe ? '; its crop harvested first' : ''}): ${out === 'kept' ? 'not trampled' : out === 'planted' ? 'trampled, tilled and planted again' : out === 'tilled' ? 'trampled, tilled again' : 'trampled, left as it is'}`);
    return 'down';
  }

  /**
   * Track RF40: the soil cell the body touched down on in a step down that began at tick `since` from feet `offFeet`:
   * the farmland watch's touchdown (a trample counts), else the cell under the feet once they are half a block or more
   * lower than the take-off's. Undefined: the body is still on the take-off's level (the step was not made). Waits up to
   * TOUCHDOWN_WAIT ticks for a body still in the air.
   */
  private async touchdown(since: number, offFeet: number): Promise<Vec3 | undefined> {
    const below = offFeet - 0.5;
    for (let i = 0; ; i++) {
      const t = this.d.landing?.landedSince?.(since, below);
      if (t) return t.soil;
      const p = this.d.position();
      if (p && p.y < below && (i >= TOUCHDOWN_WAIT || !this.d.landing?.landedSince)) return { x: Math.floor(p.x), y: Math.floor(p.y - 0.01), z: Math.floor(p.z) };
      if (i >= TOUCHDOWN_WAIT) return undefined;
      await this.d.waitTicks(1);
    }
  }

  /** Track RF40: no step down (`dropWhy` says why: the left cells' line names it while a hoe is carried). */
  private noDrop(why: string): 'none' {
    this.dropWhy = why;
    return 'none';
  }

  /** Track RF40: why the last step down could not be made (a hoe carried). */
  private dropWhy: string | undefined;

  /** Track RF37: the cells (soil keys) whose only way drops onto farmland: left, said once in chat and in the end line. */
  private dropLeftOf(keys: Iterable<string>, where: string): void {
    const before = this.dropLeft.size;
    for (const k of keys) this.dropLeft.add(k);
    const n = this.dropLeft.size - before;
    if (n <= 0) return;
    // Track RF40: with a hoe the step down is made, so a cell left is one no step reached: said with why (on the Realm
    // the hoe-less line came right after a step that had landed and trampled, while the watch tilled the landing)
    if (this.hoe()) this.walkNote(`farm: no step down a terrace to ${where} (${this.dropWhy ?? 'none could be made'}); leaving ${countText(n)} cell${n === 1 ? '' : 's'} there`);
    else this.walkNote(`farm: the only way to ${where} drops onto farmland (it would trample it); leaving ${countText(n)} cell${n === 1 ? '' : 's'} there${HOE_HINT}`);
  }

  /** Track RF38: the last chooseStand() found its best stand's only way drops onto farmland (the greedy loop steps down). */
  private dropAim: { stand: StandCell; bound: number; keys: string[] } | undefined;

  /** Track RF37: work cells (soil keys) left because the only way to them drops onto farmland. */
  private readonly dropLeft = new Set<string>();

  /**
   * Track RF37: stand levels (cell y) whose only way from the body's level (the key) drops onto farmland. While the body
   * is on that level no stand on them is chosen: a route planned for a terraced field picks the stands that reach two
   * terraces from the lower one, and with no way down every one of them was refused in turn, pass after pass, and the
   * top terrace, worked from its own stands, was never worked.
   */
  private readonly shutLevels = new Map<number, Set<number>>();

  private bodyLevel(): number | undefined {
    const p = this.d.position();
    return p ? Math.floor(p.y + 1e-6) : undefined;
  }

  /** a stand on level `y` is out while the body is on a level from which only a drop onto farmland led there. */
  private levelShut(y: number): boolean {
    const from = this.bodyLevel();
    return from !== undefined && from !== y && (this.shutLevels.get(from)?.has(y) ?? false);
  }

  private shutLevel(y: number): void {
    const from = this.bodyLevel();
    if (from === undefined || from === y) return;
    (this.shutLevels.get(from) ?? this.shutLevels.set(from, new Set()).get(from)!).add(y);
  }

  /**
   * Track FM1, docs/dev/farming.md "Terraced fields": the walk to the farm's chest (a deposit, a take-back), nothing dug,
   * within the near bound, then FARM_WAY_LONG more (the way round a terraced field to its path or steps), no fall onto
   * farmland (Track RF37: before, a last resort stepped down one terrace onto the crops, unprepared). Track RF38: when
   * the only way drops onto farmland, a terrace at a time down it with the landing prepared (`dropDown`). Else why not,
   * in the owner's words.
   */
  private async walkToChest(gen: number, chest: Vec3): Promise<ChestWalk> {
    // Track RF59 (Realm check 55): a walk cut by a fight (the farm paused by the guard or the bow) or a stop is no verdict
    // on the chest (PF1): after the fight it is walked once more; cut again, the caller hears `cut` and drops nothing. On
    // the Realm a phantom cut the end stash's walk 30 blocks along and the run wrote the chest off as `no way to it` and
    // ended with `(goto chest: the walk to the chest at ... failed (interrupted))`.
    for (let cuts = 0; ; cuts++) {
      const r = await this.walkToChestOnce(gen, chest);
      if (r.ok || !r.cut || cuts >= CHEST_WALK_CUTS) return r;
      if (!(await this.pauseOver(gen))) return r;
      this.log.info(`farm: the walk to the chest at ${fmt(chest)} was cut${cuts === 0 ? '' : ' again'}: walking there again`);
    }
  }

  private async walkToChestOnce(gen: number, chest: Vec3): Promise<ChestWalk> {
    const goal: NavGoal = { type: 'getToBlock', p: chest, reach: 4, face: false }; // within reach from any height
    const at = fmt(chest);
    let bound: { maxWay?: number };
    for (let landings = 0; ; landings++) {
      bound = nearBlockBound(this.d.position(), chest); // a chest near the body: a near way only (nav/nearway.ts)
      let p = this.d.plan?.(goal, bound);
      if (p && p.status !== 'found' && bound.maxWay !== undefined) {
        bound = { maxWay: bound.maxWay + FARM_WAY_LONG };
        p = this.d.plan?.(goal, bound);
      }
      if (!p || p.status === 'found') break;
      if (landings < MAX_LANDINGS) {
        const down = await this.dropDown(gen, goal, bound.maxWay, `the chest at ${at}`);
        if (down === 'stop') return { ok: false, why: 'interrupted', cut: true };
        if (down === 'down') continue;
      } else this.noDrop(LANDINGS_DONE);
      if (this.onlyDrop(goal, bound.maxWay)) {
        // Track RF40: with a hoe the step down is made; why it was not, else the hoe-less words
        if (this.hoe()) return { ok: false, why: `I can't get back to the chest at ${at} from the field: no step down a terrace (${this.dropWhy ?? 'none could be made'})` };
        return { ok: false, why: `I can't get back to the chest at ${at} from the field without a drop onto farmland (it would trample it): a path or steps down the terraces lets me, or a hoe (I step down and till what the landing tramples)` };
      }
      if (p.status === 'none') return { ok: false, why: `I can't find a way${bound.maxWay !== undefined ? ` of ${plural(bound.maxWay, 'block')} or less` : ''} to the chest at ${at}: clear a way to it, or bring me closer` };
      break;
    }
    const g = await this.d.skills.goto(goal, { timeoutTicks: 4000, avoidFarmlandDrops: true, digWay: false, ...bound });
    if (!this.alive(gen) || (!g.ok && g.reason === 'interrupted')) return { ok: false, why: 'interrupted', cut: true };
    if (g.ok) return { ok: true };
    return { ok: false, why: g.reason === 'unreachable' ? `I can't get to the chest at ${at}: ${nearWalkWhy(g, bound.maxWay)}` : `the walk to the chest at ${at} failed (${g.reason ?? 'unknown'})` };
  }
}

/** Track RF59: the walk to a chest: there, or why not; `cut` (a fight or a stop cut it) is no verdict on the chest. */
type ChestWalk = { ok: true } | { ok: false; why: string; cut?: true };

function newStats(): FarmStats {
  return {
    startedAt: undefined,
    finishedAt: undefined,
    rounds: 0,
    harvested: 0,
    harvestedByCrop: {},
    planted: 0,
    tilled: 0,
    tilledBy: {},
    tilledLate: 0,
    holes: 0,
    boneMealUsed: 0,
    boneMealGrown: 0,
    stands: 0,
    standFailures: 0,
    trampleRoutesRefused: 0,
    dropWays: 0,
    landings: 0,
    landingsTrampled: 0,
    landingsLeft: 0,
    collectRounds: 0,
    sweeps: 0,
    collected: {},
    trips: 0,
    deposited: {},
    waits: 0,
    failures: 0,
    harvestTicks: [],
    plantTicks: [],
    plantRetries: 0,
    plantRejected: 0,
    plantHalted: 0,
    plantAgain: 0,
    settleTicks: 0,
    biteTicks: 0,
    pauses: 0,
    walksRefused: 0,
    routePasses: 0,
    routeStands: 0,
    walked: 0,
    sunkStands: 0,
    otherStands: 0,
    fieldMoves: 0,
    taken: {},
    takeTrips: 0,
  };
}

function fmt(p: Vec3): string {
  return `${p.x} ${p.y} ${p.z}`;
}

