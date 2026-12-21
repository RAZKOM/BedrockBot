// Track AG (wave 9, docs/home.md): home logistics. Two jobs, both cancellable between steps (the
// process that runs them cancels the skills on a pre-emption and runs the job again on resume):
//
//   scan     find every container within `homeChestRadius` of home (discovery.ts), walk to each one not
//            read in the last 10 minutes, open it, snapshot it into the chest memory, close it;
//            remembered containers whose block is gone are forgotten. Track AN: with `homeChestWalk` > 0
//            every candidate first gets a bounded probe plan (reach.ts, no walking); those without a
//            path, or with a path longer than homeChestWalk, are remembered as unreachable (skipped for
//            an hour, or until `!chests scan`); the nearest MAX_READS_PER_SCAN by path length are read,
//            nearest-neighbour; the rest is reported as pending (the chore reads them next)
//   unload   plan (unloader.ts) from the inventory and the memory, walk to the nearest chest with moves,
//            open it, refresh its memory, plan again for that chest with what it really holds, deposit,
//            close; repeat. Then, while unloadable items are left and a chest holds an empty shulker box:
//            take the box, place it next to the bot, fill it, break it, pick it up and store the full box
//            in the box chest. With `all`, full shulker boxes carried (not the fireworks box) are emptied
//            (placed, opened, emptied into the inventory but for the slot the box needs back, broken,
//            picked up) and their items unloaded like the rest, one box after the other until none holds items.
//            Track AV (boxing.ts, docs/home.md "Boxing at the chests"): the plan's `box` steps run first
//            (a spare box, carried or taken from a chest; the target chest's loose stacks into the
//            inventory, in rounds when the inventory is short of room; the box placed next to the chest,
//            filled with that item's stacks, broken, picked up, stored in the chest), boxes named
//            `keepBoxName` (bot_loot) are emptied into the inventory between deposit passes and kept.
//            Fill steps (before the box steps): every full box's worth of one item the bot has (loose plus in
//            its bot_loot boxes) goes into a spare, in rounds (the item taken out of a bot_loot box, the
//            spare placed, filled, broken, picked up), and the full box into that item's chest. After the
//            deposits, tidy steps: a home chest holding 27 full stacks of one item loose gets them boxed there.
//   tidy     the idle chore's part of that: tidy steps only (MAX_TIDY_STEPS); what a failed step took out
//            of a chest goes back there.
//   withdraw Track AS (`!bring`, bring.ts): plan from the memory and the inventory, walk to the nearest
//            chest of the plan (the scan's stand cell), open it, take the item's stacks (or, when the
//            loose stacks are not enough, whole shulker boxes holding it), refresh its memory, close;
//            plan again; repeat until carried or no chest is left. Track K3 (ADR 0096 decision 12): a take with no
//            free slot for what it wants (and the `spare` slots its job needs after it) makes room first when the
//            bot is in reach of home (homeChestReach): the stacks the take needs only, unloaded by the unloader's
//            own rules (roomChoice: loot, never the kit, the reserves or a carried box), then the take.
//   park     Track B9 (a build's fetch): the inventory slots the caller chose, whole, into the chests at home by the
//            unload's rules (decision 0166: same item, family, empty, any with room).
//   sort     decision 0166 (`!chests sort`): stored stacks moved so each chest holds one family where room allows
//            (unloader.ts planSort); refused while a build runs.
//   junk     Track B12 (ADR 0137, `!unload junk`): the carried junk thrown away, then the junk of the home chests
//            (skills/inventory/junk.ts chestJunk) taken out a chest at a time and thrown away. An unload also throws
//            the carried junk away at its end (unloader.ts `junk`: never stored).
//
// Every chest trip refreshes that chest's record. All container traffic goes through the task's one
// Containers (`shared` counts its item_stack_requests while a job ran; `requests` the job's own).
import { guardedNames, ownedGearSlots } from '../inventory/owned.ts';
import type { RuntimeSettings } from '../../config/settings.ts';
import { serviceKey } from '../../core/services.ts';
import { silentLogger, type Logger } from '../../log.ts';
import { chestKey, type ChestMemoryStore, type ChestRecord } from '../../world/cache/chests.ts';
import type { ContainerView, ItemStack, Vec3 } from '../../world/types.ts';
import { OVERWORLD } from '../../world/dimension.ts'; // Track RP1: the home's records from any dimension
import type { CollectOptions, CollectResult } from '../collect/collect.ts';
import { isShulkerBox, maxStackOf, shulkerContents, shulkerSlotsUsed, type ContainerSnapshot, type DepositResult, type OpenResult } from '../container/chest.ts';
import { BoxOps, type BoxBite } from '../supply/boxes.ts'; // Track BJ; Track RF49: BoxBite
import { isFireworksBox } from '../fly/kit.ts'; // Track AU: the fireworks box is never unloaded
import { elytraWearOf } from '../supply/elytra.ts'; // decision 0121 addendum 6: the elytras' wear in the chest memory
import type { DigOptions, DigResult } from '../dig/digger.ts';
import type { PathResult } from '../nav/astar.ts';
import { shutNodes, shutWords } from '../nav/shut.ts';
export { shutWords };
import type { NavGoal } from '../nav/goals.ts';
import type { PlaceOptions, PlaceResult } from '../place/place.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { chestNeighbours, chestPairOf, findContainers, isHomeContainer, visitOrder, visitOrderBanded, type DiscoveryWorld, type FoundContainer } from './discovery.ts';
import { chestName, fmtPos, partnerKeys, planChests, recordFrom, signOf, unreadRecord } from './memory.ts';
import { chestMachine, machineWords } from '../container/machine.ts'; // Track RF59: no deposit into a machine's chest
import { durabilityLeft, maxDurability } from '../survival/tools.ts'; // Track RF59: the gear's uses left at a read
import { chestGoal, homeArea, standOf, verdict, type HomeAreaLook } from './reach.ts';
import { bringMatches, countOf, extractChoice, halfBox, planBring, sourceRecords, wholeOk, type BringItem } from './bring.ts'; // Track AS; Track BJ: halves, extracts; Track B13: sourceRecords
import { compactRunner, startCount, heldBack, MAX_SORT_TRIPS, placeStacks, planSort, planUnload, roomChoice, slotsForTake, sortLine, sortReport, SORT_FREE, spareChestState, unloadableStacks, type SortReport, type UnloadPlan, type UnloadSlot, type UnloadStep } from './unloader.ts';
import { familyOf } from './families.ts'; // decision 0166
import { bowScore } from '../combat/bow.ts'; // Track RF21 (F4): the best bow of a chest (ChestRecord.bow)
import { recoveredSlots } from '../items/recovered.ts'; // a player's things fetched by !recover (decision 0165 addendum)
import { booksOf } from '../enchant/table.ts'; // Track ST1: the enchanted books by their enchantments (ChestRecord.books)
import { itemDisplayName } from '../../world/inventory.ts'; // Track EV1: a box with a name is never the vault's spare
import { BOX_SLOTS, carriedBoxes, carriedSpares, isKeptBox, keepNameOf, MAX_BOX_STEPS, MAX_FILL_STEPS, MAX_TIDY_STEPS, namedBoxesWord, notCarriedBoxSlots, placesExactly } from './boxing.ts'; // Track AV
import { DEFAULT_THROWAWAY_MIN, THROWAWAY_BLOCKS } from '../survival/keeper.ts';
import { cutWords, plural, wireSize } from '../../core/style.ts';
import { codeWords } from '../../chat/code-words.ts'; // Track RF55
import { exchangeFor } from '../container/exchange.ts';
import { dropFirst } from '../container/stash.ts'; // the junk the stash drops first is never boxed at unload either
import { CAPPED, chestJunk, dropOrders, isMobGear, junkCandidate, junkLine, type JunkItem } from '../inventory/junk.ts'; // Track B12

/** A container read within this many ms is not read again by a scan. */
export const READ_FRESH_MS = 10 * 60_000;
/**
 * Track PF1 (F2): the same for the session's scan (the chore's first at home after a spawn). A restart or a reconnect is no
 * absence: what the bot read in the hour before stands, as it would with no restart (no scan reads a container again
 * within a session). On the Realm every deploy and every reconnect read all 89 containers in reach again: 48 such scans
 * in a week, about 70 s each.
 */
export const SESSION_FRESH_MS = 60 * 60_000;
/** Track RF12 (W4): the Lure enchantment's id (a rod's in the chest memory, ChestRecord.lure). */
const ENCH_LURE = 24;
/** Track EV1: Silk Touch (build/bill.ts ENCH_SILK_TOUCH). */
const ENCH_SILK_TOUCH = 16;
/** The bot is "at home" within this many blocks (horizontal) of the home point. */
export const AT_HOME = 8;
/** Shulker boxes filled per unload run at most. */
export const MAX_BOXES_PER_RUN = 3;
/** Deposit passes per unload run at most: each one unloads, then empties the next carried box (`all`: every full box of the inventory). */
export const MAX_UNLOAD_PASSES = 24;
/**
 * Track RF46: a tidy step's empty box is taken before the walk to its far chest (spareFirst) when the chest of spares is at
 * least this far (blocks across) from it: the box fetched later costs the walk back and out again.
 */
export const SPARE_FIRST_FAR = 16;

/**
 * Track RF50 (Realm check 46): the full stacks of one item a chest holds after `n` more are put in the way the deposit
 * lays them down (chest.ts depositSlots: onto a partial stack of the item first, else an empty slot): `full` full stacks,
 * `loose` items loose in all, `room` left on its partial stacks (the record's fullStacks, contents and room). Every
 * partial stack there is topped up before a new one is begun, so once `n` covers `room` they are all full and the rest
 * makes whole stacks. Short of that, which ones fill is not known; each takes at most max - 1, so at least n / (max - 1)
 * of them do (the least it can be: a box is taken ahead only when the step is sure).
 */
export function depositFullStacks(at: { full: number; loose: number; room: number }, n: number, max: number): number {
  if (max <= 1 || n <= 0) return at.full;
  if (n < at.room) return at.full + Math.floor(n / (max - 1));
  const partials = Math.max(0, Math.round((at.loose - at.full * max + at.room) / max));
  return at.full + partials + Math.floor((n - at.room) / max);
}

/** Rounds of one fill step at most (a take out of a carried box, or a fill of the spare: 27 stacks need 2 to 4 with ~25 free slots). */
export const MAX_FILL_ROUNDS = 12;
/** Track AN: a container found unreachable is not probed again for this long (ms), unless `!chests scan`. */
export const UNREACHABLE_RETRY_MS = 60 * 60_000;
/** Track AN: containers opened per scan at most (the rest stays pending for the next idle moment). */
export const MAX_READS_PER_SCAN = 64;
/** Candidates probed from the bot's position to pick the next container of a scan (the real path, not the straight line). */
export const NEXT_PROBES = 8;
/** Track RF7 (W2): a teleport farther than this (blocks) during a chest job ends the job where the bot is. */
export const MOVED_FAR = 16;

export interface HomeSkills {
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  open(p: Vec3): Promise<OpenResult>;
  closeContainer(view: ContainerView | number): Promise<boolean>;
  snapshot(view: ContainerView): ContainerSnapshot | undefined;
  depositSlots(view: ContainerView, moves: readonly { slot: number; count: number; name?: string }[], opts?: { skip?: (name: string) => boolean }): Promise<DepositResult>;
  take(view: ContainerView, slot: number, count?: number, prefer?: readonly number[]): Promise<{ ok: boolean; reason?: string; to?: number; moved: number }>;
  place(p: Vec3, opts?: PlaceOptions): Promise<PlaceResult>;
  dig(p: Vec3, opts?: DigOptions): Promise<DigResult>;
  collect(radius: number, timeoutTicks: number, opts?: CollectOptions): Promise<CollectResult>;
  cancel(): void;
}

export interface HomeDeps {
  skills: HomeSkills;
  inventory: { readonly slots: readonly ({ name: string; count: number; metadata?: number; damage?: number; enchants?: readonly { id: number; lvl?: number }[] } | null)[]; rawItem?(window: number, slot: number): unknown; window?(id: number): { readonly slots: readonly ({ name: string } | null | undefined)[] } | undefined }; // window 120: the armour worn; Track B12: damage and enchants (the junk rule)
  world: DiscoveryWorld;
  position(): Vec3 | undefined;
  home(): Vec3 | undefined;
  memory(): ChestMemoryStore;
  settings: Pick<RuntimeSettings, 'get'>;
  /** The task's shared Containers: request counts, and inventory-to-inventory moves while a window is open. */
  containers?: {
    readonly stats: { requests: number };
    move?(src: { window: number; slot: number }, dst: { window: number; slot: number }, count: number): Promise<{ ok: boolean }>;
  };
  /** Select a hotbar slot (Hotbar.select), so a placed shulker box is the one wanted. */
  selectHotbar?(slot: number): void;
  /** Track AU: the inventory slot the owner named as the fireworks box (`!fly box <slot>`): kept like a fireworks-only box. */
  flightBoxSlot?(): number | undefined;
  /** Track BJ: a line for the owner (chat): where a box was left on the ground. */
  notify?(line: string): void;
  /** Track AN: a bounded probe plan (reach.ts probePath) from `from` to `goal`; undefined: `from` is no standable node. Without it scans use the radius only. */
  probe?(goal: NavGoal, from: Vec3): Promise<PathResult | undefined>;
  /**
   * Track T3 follow-up (skills/test/guard.ts): why nothing may be put into the chests now (a `!test inv` save waits for
   * its restore: the inventory holds a preset's made-up items). The unload, the tidy and the spares jobs then end at once
   * with that reason, whoever started them (the chore, `!unload`, a `!get`'s unload).
   */
  held?(): string | undefined;
  /** Track K4 (ADR 0108): inventory slots of carried gear the unloader stores anyway (the worn spare elytra: skills/supply/elytra.ts elytraToStore). */
  stored?(): ReadonlySet<number>;
  /**
   * Track B6 (decision 0131): items a running build needs (tasks/process/build.ts buildKeepsOf): a take's room
   * (roomFor) never unloads them (a build's fetch took out what the step before it had brought).
   */
  keep?(): readonly string[];
  /**
   * Track B15 (decision 0144): a build that exists (running, stopped, resumable: tasks/process/build.ts buildKindsOf):
   * the shulker box kinds it places and the items it uses. No box of those kinds is a spare (carried or in a chest, for a
   * box, fill or tidy step), and none of those items is boxed by the unload or the tidy: they stay loose, where the
   * build's rounds take them. On the Realm the idle chore boxed 27 stacks of a stopped build's smooth quartz into one of
   * the house's own red boxes, parked in a chest. With `box`: no container in it is a home container (records, scan):
   * an e2e's unload filled the boxes the stopped build had placed at its site, inside the home radius.
   */
  build?(): { boxes: readonly string[]; items: readonly string[]; loose?: readonly string[]; box?: { min: Vec3; max: Vec3 } }; // (Track B16: loose, its loose-only items)
  /**
   * Track B16 (decision 0145): the connection's session (a count of its closes). A scan whose session changes ends
   * (`connection lost`) and marks nothing unreachable or failed from it: a probe on the cleared world or a visit cut by
   * the drop says nothing about the chest. On a test server a kick during a start's scan let the scan go on across the
   * drop: the visit in flight ended `open: unreachable` and the chest's stale record stayed in the bill.
   */
  session?(): number;
  /**
   * Track B12 (ADR 0137): the junk rule's settings (skills/inventory/junk.ts: the junk list, `keepMobGear`, what a running
   * job wants and is never junk; Track BK2: `bowGear`, `mobBow` on: no arrow is junk).
   */
  junkOptions?(): { junk?: readonly string[]; keepMobGear?: boolean; protect?: readonly string[]; bowGear?: boolean };
  /**
   * Track B12: throw these away (each `name` and `count`; `slots`: only from these inventory slots) and walk out of reach
   * of them (skills/inventory/thrown.ts throwAway). Without it the unload keeps its junk and `!unload junk` refuses.
   */
  dropJunk?(orders: readonly { name: string; count: number; slots?: readonly number[] }[], cancelled: () => boolean): Promise<{ dropped: { name: string; count: number }[]; reason?: string }>;
  /** decision 0166: a build runs (its processes, or its controller holds a job): stored stock is never moved by itself then, and `!chests sort` refuses. */
  building?(): boolean;
  /** Track RF23: the anvil by home (tasks/process/repair.ts homeAnvil), if any: the home area reaches round it too (area). */
  anvil?(): Vec3 | undefined;
  /** decision 0166: the block entity at a cell (simplified NBT): a container's own name, a sign on it. */
  blockEntityAt?(p: Vec3): Record<string, unknown> | undefined;
  /** decision 0166: inventory slots of gear that is never spare (the kit's kept items, a tool kept for mending, what a running build carries for itself): the unload keeps them. */
  gearKeep?(): ReadonlySet<number>;
  /**
   * Track RF37 (skills/inventory/claims.ts): the kinds a running user job claimed (a `!smelt`'s input, fuel and
   * cooker materials): every plan holds them back, and a deposit under way skips them.
   */
  claimed?(): ReadonlySet<string>;
  /**
   * Track RF61 (Realm check 57): counts held back by kind (bare names) on top of the reserves: what a `!get` brought at
   * home (chat/commands-home.ts `gotKeep`). Every plan and the load count keep that many; the bot's own surplus of the
   * kind and every other stack are unloaded as before.
   */
  gotKept?(): ReadonlyMap<string, number>;
  /**
   * Track RF62 (Realm check 58): the fuel kept for a cook to come (skills/food/finder.ts cookFuelKeep: a few coal for the
   * raw food carried), held back like `gotKept` and added to it.
   */
  cookFuelKept?(): ReadonlyMap<string, number>;
  /**
   * Track RF61: the words of the iron door that shuts the body in at `cell` (nav/reach.ts startDoorBar, nav/reach.ts
   * doorWords), if any: a scan's probe from the body that finds its start shut in says the door (a walk's goto carries
   * them itself: SkillResult `shutDoor`).
   */
  shutDoor?(cell: Vec3): string | undefined;
  /** Track RF49: the survival kit's bite: the box steps wait for one under way and hold it off (supply/boxes.ts BoxBite). */
  bite?: BoxBite;
  log?: Logger;
  now?: () => number;
}

export interface ScanReport {
  ok: boolean;
  reason?: string;
  found: number;
  read: ChestRecord[];
  /** Read less than 10 minutes ago (not opened again). */
  fresh: number;
  forgotten: number;
  failed: { p: Vec3; reason: string }[];
  requests: number;
  ms: number;
  /** Track AN: homeChestRadius of this scan. */
  radius?: number;
  /** Track AN: homeChestWalk of this scan (0 = radius only); undefined when nothing was probed. */
  walk?: number;
  /** Track AN: probe plans made and their time (ms, wall clock: the slices and the waits between them). */
  probes?: number;
  probeMs?: number;
  /** Track AN: candidates whose probe found a path within `walk` (read, pending, or partners). */
  reachable?: number;
  /** Track AN: containers the bot could not get to (this scan's probes and walks, and those remembered from the last hour). */
  unreachable?: { p: Vec3; kind: string; reason: string; from?: Vec3 }[];
  /** Track AN: reachable containers left for the next scan (MAX_READS_PER_SCAN). */
  pending?: Vec3[];
  /**
   * Track RF58: the walks of this scan never left the bot's cell, shut in (SkillResult `shut`): where and how many places it
   * can stand on; the containers left were not walked to (pending) and none of them is marked.
   */
  shutIn?: { at: Vec3; places: number; door?: string }; // (Track RF61: `door`, the iron door's words)
  /** Track RF58: marks made from elsewhere this scan probed again (markedAway, and the cells one of whose marks is reached). */
  reprobed?: number;
  /** Track RF59: `probeOnly`: read containers whose mark a plan cleared (no walk, no read: their last read stands). */
  cleared?: number;
  /** Track RF59: where the scan's probes started (the bot at home, else home): the unreachable lines name the nearest places to it. */
  at?: Vec3;
}

export interface ScanOptions {
  /** Read containers read less than 10 minutes ago too. */
  force?: boolean;
  /** Track PF1 (F2): the session's scan: a container read less than SESSION_FRESH_MS ago counts as fresh. */
  session?: boolean;
  /** Track AN: probe the containers remembered as unreachable again (`!chests scan`). */
  retry?: boolean;
  /** Only these blocks (containers that appeared, pending ones). */
  only?: Vec3[];
  /**
   * Track RF59 (Realm check 55): plans only: a container read before whose probe finds a way within the walk limit gets
   * its unreachable mark cleared and its last read stands (no walk, no read); one never read is walked to and read as
   * before. The build's probe of its marks (commands-build.ts reprobe): on the Realm it walked to and read all 17 marked
   * chests (32.4 s) for 4 glass, saying nothing.
   */
  probeOnly?: boolean;
}

/** Track AN: a record without its unreachable mark. */
export function reachableAgain(r: ChestRecord): ChestRecord {
  const out = { ...r };
  delete out.unreachable;
  delete out.unreachableAt;
  delete out.unreachableFrom;
  delete out.unreachableShut;
  return out;
}

/** Track RF56: how far the bot moves before a mark made where it stood is probed again (markedAway). */
export const MARK_MOVED = 8;

/**
 * Track RF56 (Realm check 53): whether a container's unreachable mark was made from somewhere else than `from` (more
 * than MARK_MOVED off, its cell recorded): then it says nothing of a walk from here. On the Realm a build's fetch read the
 * home chests from a trench it had dug itself and could not leave: every chest was marked unreachable, the next round
 * felled three trees 50 to 170 blocks off for 12 oak logs while a home chest held 128, and walked 170 blocks home for
 * 2 sand while another held 128 glass. A mark with no cell (made before) keeps its hour.
 */
export function markedAway(r: ChestRecord, from: Vec3 | undefined): boolean {
  const u = r.unreachableFrom;
  if (!r.unreachable || !u || !from) return false;
  const off = Math.max(Math.abs(Math.floor(from.x) - u.x), Math.abs(Math.floor(from.y) - u.y), Math.abs(Math.floor(from.z) - u.z));
  // Track RF58: a mark made from a start that was shut in says nothing of any other cell (the body got out, or moved)
  return off > MARK_MOVED || (off > 0 && (r.unreachableShut ?? 0) > 0);
}

/**
 * Track RF59 (Realm check 55): the marked containers a build's bill asks about: those read before and marked unreachable
 * from a cell (a failed walk or a probe) whose last read holds what the bill lacks. On the Realm a `!build fill` of 4
 * glass read all 17 marked chests (32.4 s) before its first line.
 * Track RF60 (Realm check 56): first those that hold the build's own blocks (`need`), nearest to `from` first until the
 * need is met; only while it is not, those that hold the inputs it is made of (`inputs`: the bill's gets), nearest first
 * until they are met. RF59 went nearest-first over both and stopped once the inputs were met: from the demo home the
 * sand chest stood nearer than the glass chest, the glass chest was never probed, and the fetch planned `4 sand; smelt 4
 * sand -> glass` with 128 glass 6 blocks off.
 */
export function marksFor(records: readonly ChestRecord[], need: ReadonlyMap<string, number>, inputs: ReadonlyMap<string, number>, from: Vec3 | undefined): Vec3[] {
  const holds = (r: ChestRecord, item: string): number => (r.contents[item] ?? 0) + (r.inBoxes?.[item] ?? 0);
  const d = (r: ChestRecord): number => (from ? Math.hypot(r.x + 0.5 - from.x, r.y + 0.5 - from.y, r.z + 0.5 - from.z) : 0);
  const marked = records.filter((x) => !!x.unreachable && !!x.unreachableFrom && x.readAt > 0).sort((a, b) => d(a) - d(b));
  const out: Vec3[] = [];
  const taken = new Set<ChestRecord>();
  const met = (m: ReadonlyMap<string, number>): boolean => [...m.values()].every((n) => n <= 0);
  /** the marks holding what `want` still lacks, nearest first, until it is met: false when it never was. */
  const pass = (want: ReadonlyMap<string, number>): boolean => {
    const left = new Map(want);
    for (const r of marked) {
      if (met(left)) break;
      if (taken.has(r)) continue;
      let useful = false;
      for (const [item, n] of left) {
        const h = n > 0 ? holds(r, item) : 0;
        if (h <= 0) continue;
        useful = true;
        left.set(item, n - h);
      }
      if (!useful) continue;
      taken.add(r);
      out.push({ x: r.x, y: r.y, z: r.z });
    }
    return met(left);
  };
  // (the build's own blocks met by the marks: the inputs that would make them are no reason to probe more)
  if (pass(need) && need.size > 0) return out;
  if (inputs.size > 0) pass(inputs);
  return out;
}

/**
 * Track RF58: a container's unreachable mark was left by a failed walk (`goto: ...`) from another cell than the one `from`
 * stands in (its cell recorded): a mark a scan from here may find stale (doScan probes one of each cell's marks and, when
 * it is reached from here, all of them; markedAway's marks are probed again at once). The build's fetch asks a scan of
 * these (reprobe). A probe's verdict (`no path`, `path 40 blocks`) is the planner's from its start, home as a rule: it
 * keeps RF56's MARK_MOVED rule, so the chore's scans do not probe it again each time the bot stands a block further on.
 */
export function markedElsewhere(r: ChestRecord, from: Vec3 | undefined): boolean {
  const u = r.unreachableFrom;
  if (!r.unreachable?.startsWith('goto:') || !u || !from) return false;
  return Math.floor(from.x) !== u.x || Math.floor(from.y) !== u.y || Math.floor(from.z) !== u.z;
}

/** Track RF58: a probe's search that found its start shut in (navigator.ts shutNodes): the places it holds. */
export function probeShut(r: PathResult | undefined): number | undefined {
  return r ? shutNodes([{ status: r.status, nodes: r.path.length, expanded: r.expanded, limited: r.limited, unknown: r.unknown, ...(r.bounded ? { bounded: true } : {}) }], 0) : undefined;
}

/**
 * Track RF58: the build's line for its scan of the marks made elsewhere (commands-build.ts reprobe): undefined when the
 * scan probed none again (every mark still judged from where it was made).
 */
export function reprobeLine(r: Pick<ScanReport, 'reprobed' | 'read' | 'unreachable' | 'shutIn' | 'cleared'>): string | undefined {
  if (r.shutIn) return shutWords(r.shutIn.at, r.shutIn.places, r.shutIn.door);
  if (!r.reprobed) return undefined;
  // (Track RF59: a probe-only scan's cleared marks: a plan proves the way, the last read stands)
  const cleared = r.cleared ? `${r.cleared} reachable by plan, ` : '';
  return `${r.reprobed} marked unreachable from elsewhere probed again: ${cleared}${r.read.length} read, ${r.unreachable?.length ?? 0} unreachable`;
}

/**
 * Track RF58: where a scan's unreachable containers were judged from (`unreachable` with its `from`): ` from x y z` when
 * every one with a cell has the same; with more places, Track RF59 (Realm check 55: `19 unreachable from 2 places` named
 * none): the nearest one or two to `near` (else the first), ` from x y z and x y z` or ` from x y z, x y z and 2 more
 * places`; empty with none.
 */
export function unreachableFrom(list: readonly { from?: Vec3 }[] | undefined, near?: Vec3, names = 2): string {
  const cells = new Map<string, Vec3>();
  for (const u of list ?? []) if (u.from) cells.set(fmtPos(u.from), u.from);
  if (cells.size === 0) return '';
  const d = (p: Vec3): number => (near ? Math.hypot(p.x + 0.5 - near.x, p.y - near.y, p.z + 0.5 - near.z) : 0);
  const named = [...cells.values()].sort((a, b) => d(a) - d(b)).map(fmtPos);
  const n = Math.max(1, Math.min(names, named.length));
  const head = named.slice(0, n);
  const rest = named.length - n;
  if (rest === 0) return ` from ${head.length === 1 ? head[0] : `${head.slice(0, -1).join(', ')} and ${head[head.length - 1]}`}`;
  return ` from ${head.join(', ')} and ${plural(rest, 'more place')}`;
}

export interface UnloadedLine {
  name: string;
  count: number;
  to: string;
}

/** Track RF33, `!put`: what went into the one container named. */
export interface PutReport {
  ok: boolean;
  reason?: string;
  at: Vec3;
  /** The container's block (`barrel`). */
  block?: string;
  moved: Record<string, number>;
  /** What was asked and did not go in. */
  left: number;
}

/**
 * Track RF33, `!put <item> [n]`: the carried stacks (slots 0..35) of `item` up to `n` items, slot order; `keep`: slots never
 * taken (the elytra the flight kit puts on: a spare is put away, never the one flown).
 */
export function putPick(slots: readonly ({ name: string; count: number } | null | undefined)[], item: string, n: number, keep: ReadonlySet<number> = new Set()): { slot: number; count: number; name: string }[] {
  const want = item.replace(/^minecraft:/, '');
  const out: { slot: number; count: number; name: string }[] = [];
  let left = n;
  for (let i = 0; i < Math.min(36, slots.length) && left > 0; i++) {
    const st = slots[i];
    if (!st || st.count <= 0 || keep.has(i) || st.name.replace(/^minecraft:/, '') !== want) continue;
    const c = Math.min(st.count, left);
    out.push({ slot: i, count: c, name: st.name });
    left -= c;
  }
  return out;
}

/** Track RF33: a `!put` report in words (`put: 1 bundle into the barrel at 322 64 -56`). */
/**
 * Track RF54: `putLine`'s chat form when nothing went in: the why before the place (`put: no 64 carrot went in: it is
 * full`; the whole line names the container). Undefined when something went in (putLine's own words fit or are cut).
 */
export function putShort(r: PutReport, what: string): string | undefined {
  const moved = Object.values(r.moved).some((n) => n > 0);
  return moved ? undefined : `put: no ${what} went in${r.reason ? `: ${r.reason}` : ''}`;
}

export function putLine(r: PutReport, what: string): string {
  const moved = Object.entries(r.moved).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`);
  const where = `${r.block ? `the ${r.block.replace(/^minecraft:/, '')}` : 'the container'} at ${fmtPos(r.at)}`;
  if (!moved.length) return `put: no ${what} went into ${where}${r.reason ? `: ${r.reason}` : ''}`;
  return `put: ${moved.join(', ')} into ${where}${r.left > 0 ? `; ${r.left} did not go in${r.reason ? ` (${r.reason})` : ''}` : ''}`;
}

export interface UnloadReport {
  ok: boolean;
  reason?: string;
  /** Track BJ: boxes owed to a chest that could not go back yet / were given up (`the shulker box from chest 1 2 3 could not go back: ...`). */
  notes?: string[];
  /**
   * Track RF49 (Realm check 45): a box step's box that still stands with something in it (its dig failed): where, what it
   * holds and why (`a box of 16 stacks of carrot left standing at 348 67 -32 (break: timeout)`); before, the tidy said
   * `nothing boxed` and walked home with 16 stacks of carrots in the open.
   */
  standing?: { at: Vec3; holds: string; why: string }[];
  /** Moved items by (item, container name), in order. */
  moved: UnloadedLine[];
  kept: UnloadPlan['kept'];
  /** Unloadable items that stayed (no room anywhere, no empty box). */
  left: { name: string; count: number }[];
  /** Shulker boxes filled and stored. */
  boxes: number;
  /** Full shulker boxes emptied (`all`). */
  emptied: number;
  /** Track AV: box steps done: `stacks` stacks of `item` boxed at chest `chest` (its name), the empty box from `from`. */
  boxed?: { item: string; stacks: number; chest: string; from: string; took: number; rounds: number; ms: number }[];
  /** Fill steps done: a spare filled with 27 full stacks of `item` (`took` items out of the carried boxes), stored in `chest` (its name). */
  filled?: { item: string; chest: string; from: string; took: number; rounds: number; ms: number }[];
  /** Track AV: named (bot_loot) boxes emptied into the inventory, and how many named boxes stayed carried. */
  emptiedNamed?: number;
  namedKept?: number;
  /** Track AV: the `keepBoxName` of the run (the reply's `kept 2 bot_loot boxes`). */
  keepName?: string;
  /** Track AV/AW: the compact runner's reply fragment (`compacted 27 raw_iron into 3 raw_iron_block`). */
  compacted?: string;
  /** Track AV: why items were left (a kind whose chest could not be boxed). */
  blocked?: { item: string; chest: string; why: 'no_spare' | 'boxes_full' }[];
  /** Track B12: junk thrown away (by item), and why some was not (`junkWhy`). */
  dropped?: { name: string; count: number }[];
  /**
   * Track RF7 (W5): items the unload meant to move that left the inventory some other way while it ran (not into a chest,
   * not thrown by the unload): named in the end line, so its counts agree with what left.
   */
  gone?: { name: string; count: number }[];
  /**
   * Track RF46: what the unload meant to store and still carries at its end (a chest it could not reach, or one that took
   * nothing): named in the end line, so `kept` is only what the bot keeps.
   */
  unstored?: { name: string; count: number }[];
  junkWhy?: string;
  /** Track B12: `!unload junk`: the chests the junk came out of, and the junk still in the chests after it. */
  cleaned?: { chests: number; left: { name: string; count: number }[] };
  chests: number;
  /** The job's own item_stack_requests (deposits and takes). */
  requests: number;
  /** item_stack_requests on the shared Containers while the job ran. */
  shared: number;
  ms: number;
}

/**
 * Track B13 (decision 0138): what a take of several kinds' loose stacks did: the items taken by name, the containers that
 * gave something, the chests opened, and why it stopped short (`inventory_full`: a stack found no slot beside the ones
 * kept free; `interrupted`; `no_home`).
 */
export interface TakeLooseReport {
  taken: Record<string, number>;
  from: string[];
  chests: number;
  requests: number;
  notes?: string[];
  reason?: string;
}

/** Track B13: how long a job of the home logistics waits for the one before it (they run one after the other). */
export const LOCK_MAX_MS = 10 * 60_000;
/** Track B13: chests one take of several kinds opens at most. */
export const MAX_TAKE_CHESTS = 32;

/** Track AS: what one `!bring` withdrawal did. */
/** Track B9: what a park moved (by item and chest), the chests opened, the stacks left. */
export interface ParkReport {
  moved: { name: string; count: number; to: string }[];
  chests: number;
  requests: number;
  left: number;
  reason?: string;
}

export interface WithdrawReport {
  ok: boolean;
  reason?: string;
  /** Track RF59: the walk to a chest never left the bot's cell (shut in): where and how many places it can stand on; no other chest is tried. */
  shutIn?: { at: Vec3; places: number; door?: string }; // (Track RF61: `door`, the iron door's words)
  /** Items taken by name (loose stacks; boxes count under their own name). */
  taken: Record<string, number>;
  /** Containers that gave something, by name (`chest 3 -60 -2`). */
  from: string[];
  /** Full shulker boxes taken out and the matching items inside each. */
  boxes: { name: string; items: number; from: string }[];
  /** Track BJ: items taken out of a box placed next to the bot (`back`: the box went back into its chest). */
  extracted?: { items: number; from: string; back: boolean }[];
  /** Track BJ: owed boxes that could not go back (see UnloadReport.notes). */
  notes?: string[];
  /**
   * Track K3 (ADR 0096 decision 12): the room made first, at home, for a take with no free slot: the slots the take
   * needed (`need`, the most asked for in one go), the stacks unloaded and where, and why no (or too little) room was
   * made (`why`: nothing to unload, out of reach of home, a `!test inv` save holding the chests).
   */
  room?: { need: number; unloaded: number; moved: UnloadedLine[]; why?: string };
  /** Matching items carried after the job (top-level inventory). */
  carried: number;
  /** Chest trips. */
  chests: number;
  requests: number;
  ms: number;
}

/** What an interrupted or failed box step took: `loose` items of `item` and the box it was filling, owed to `chest`. */
interface Debt {
  chest: string;
  item: string;
  loose: number;
  box: number | undefined;
  /** Track BJ: an extract's box: the box holding exactly this (any slot; also one fetched from the ground later). */
  contents?: Record<string, number>;
  /** Track BJ: failed put-backs so far (MAX_DEBT_TRIES, then given up and said). */
  tries?: number;
  /** Track RF5: the chest (its key) the step took its empty spare out of, and the empty boxes carried before the step. */
  spareFrom?: string;
  spares?: number;
}

/** Track RF5: why a box step takes no spare out of a chest: every hotbar slot holds what the bot keeps. */
export const NO_HOTBAR_SLOT = 'no free hotbar slot to place a shulker box from';

/** Track BJ: put-back attempts of a debt before it is given up (the reply says so). */
export const MAX_DEBT_TRIES = 3;
/** Track K3: room-making unloads per withdrawal at most (one before a take, one more after a take that still ran full). */
export const MAX_ROOM_TRIES = 2;

/** Track K3: a withdrawal's request: `spare` free slots are wanted after the take too (the crafted rockets, the milk). */
export interface WithdrawRequest {
  item: BringItem;
  want: number;
  spare?: number;
  /**
   * Track K4 (ADR 0108): which loose stacks of the item a take may have and in what order, read at the chest (the memory
   * keeps no uses): `accept` false leaves a stack there, `rank` higher first (the elytra with the most uses left).
   */
  pick?: {
    accept?(st: ItemStack): boolean;
    rank?(st: ItemStack): number;
    /**
     * Track RF21 (F4): which chest to walk to first, by its memory (higher first, then the nearest): the bow kit's and
     * `!get bow`'s best bow across every home chest (ChestRecord.bow), not the nearest chest's best.
     */
    chest?(r: ChestRecord): number;
    /** Track EV1: containers this take never opens (a chest that is part of the owner's machine: the vault's rule). */
    skip?: (r: ChestRecord) => boolean;
    /** Track EV1: loose stacks only: no shulker box is taken out or opened (the vault never takes the owner's boxes). */
    looseOnly?: boolean;
  };
  /**
   * Track RF50 (Realm check 46): no box taken whole unless the take empties it (bring.ts planBring `extract`): the items
   * come out of it at the chest and the box goes back into that chest (`!get`'s take from home).
   */
  extract?: boolean;
}

/** `1 stack` / `3 stacks`. */
const stacksText = (n: number): string => `${n} stack${n === 1 ? '' : 's'}`;
/** `64 andesite, 64 granite` (an unload's moved lines, by item). */
function movedText(moved: readonly UnloadedLine[]): string {
  const by = new Map<string, number>();
  for (const m of moved) by.set(m.name, (by.get(m.name) ?? 0) + m.count);
  return [...by].map(([k, v]) => `${v} ${k}`).join(', ');
}

/**
 * Track K3: the reply words of a withdrawal's room step: `made room: unloaded 1 stack (64 andesite)`, or why none was made
 * (`no room made: ...`); undefined when no room was asked for.
 */
export function roomLine(w: Pick<WithdrawReport, 'room'>): string | undefined {
  const r = w.room;
  if (!r) return undefined;
  if (r.unloaded > 0) return `made room: unloaded ${stacksText(r.unloaded)}${r.moved.length ? ` (${movedText(r.moved)})` : ''}${r.why ? `; ${r.why}` : ''}`;
  return `no room made${r.why ? `: ${r.why}` : ''}`;
}

const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
/** Track B13: an item name without its namespace. */
const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);
const hdist = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.z - b.z);

export const HOME_CHESTS = serviceKey<HomeLogistics>('home chests');

export class HomeLogistics {
  private readonly d: HomeDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  private running = 0;
  /** Jobs run one after the other: a cancelled job finishes its current step before the next starts. */
  private chain: Promise<void> = Promise.resolve();
  lastScan: ScanReport | undefined;
  lastUnload: UnloadReport | undefined;

  /** Track BJ: the placed-box steps (place, take out, put in, pick up), shared with `!bring` and the supply layer. */
  readonly boxes: BoxOps;

  constructor(d: HomeDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.now = d.now ?? (() => Date.now());
    this.boxes = new BoxOps({
      skills: d.skills,
      inventory: d.inventory,
      blockAt: (p) => d.world.blockAt(p),
      position: () => d.position(),
      keepName: () => this.keepName(),
      ...(d.selectHotbar ? { selectHotbar: (slot: number) => d.selectHotbar!(slot) } : {}),
      toHotbar: (slot, cancelled) => this.boxToHotbar(slot, cancelled),
      ...(d.notify ? { notify: (l: string) => d.notify!(l) } : {}),
      ...(d.now ? { now: d.now } : {}),
      ...(d.bite ? { bite: d.bite } : {}), // Track RF49
      log: this.log,
    });
  }

  /** A job runs (block updates it causes itself are ignored by the trigger). */
  get busy(): boolean {
    return this.running > 0;
  }

  /** Track BJ: run `fn` under the serial lock (the task's Supply: its box work never overlaps a home job). */
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    return this.serial(fn);
  }

  /**
   * Track RF7 (W2): the job running now: its `cancelled` and whether something outside (a teleport) moved the bot far
   * during it. Such a job ends where the bot is (its walks would walk it all the way back), with one log line.
   */
  private job: { cancelled: (() => boolean) | undefined; moved?: string } | undefined;

  /**
   * Track RF7 (W2): the bot was teleported from `from` to `to`. More than MOVED_FAR during a job: the job ends where the
   * bot is (its walk now under way is its own and is stopped; a job cancelled before is left alone, as the walk running
   * then is the next holder's). On the Realm a 70-block teleport during the chest-read chore walked the bot home.
   */
  teleported(from: Vec3 | undefined, to: Vec3): void {
    const j = this.job;
    if (!j || j.moved !== undefined || !from) return;
    const d = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    if (d <= MOVED_FAR) return;
    if (!j.cancelled || j.cancelled()) return; // (a build's box work under `exclusive` keeps its own rules)
    j.moved = `moved ${plural(Math.round(d), 'block')} by a teleport`;
    this.log.info(`home: ${j.moved} during a chest job: it ends here (no walk back)`);
    this.d.skills.cancel();
  }

  /** Track RF7: the running job was moved far (`teleported`): its steps end as cancelled ones do. */
  private moved(): boolean {
    return this.job?.moved !== undefined;
  }

  /** Run `fn` after the previous job ended (serialised), counted in `busy`. */
  private async serial<T>(fn: () => Promise<T>, cancelled?: () => boolean): Promise<T> {
    const prev = this.chain;
    let release!: () => void;
    this.chain = new Promise((r) => {
      release = r;
    });
    this.running++;
    try {
      // Track B13 (decision 0138): a job before that never ends must not hold every job after it (a box step that hung
      // kept the pickup after a `!build stop` waiting until a restart): after LOCK_MAX_MS the next one goes on
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = await Promise.race([prev.then(() => false), new Promise<boolean>((r) => (timer = setTimeout(() => r(true), LOCK_MAX_MS)))]);
      clearTimeout(timer);
      if (late) this.log.warn(`home: a job before this one has not ended in ${LOCK_MAX_MS / 60_000} min: going on without it`);
      const job = { cancelled };
      this.job = job;
      try {
        return await fn();
      } finally {
        if (this.job === job) this.job = undefined;
      }
    } finally {
      this.running--;
      release();
    }
  }

  radius(): number {
    return Number(this.d.settings.get('homeChestRadius'));
  }

  /** Track AN: the walking distance limit (path blocks; 0 = no path check). */
  walkLimit(): number {
    return Number(this.d.settings.get('homeChestWalk'));
  }

  /** Within AT_HOME blocks of home (horizontal, 4 vertical). */
  atHome(): boolean {
    const h = this.d.home();
    const p = this.d.position();
    return !!h && !!p && hdist({ x: h.x + 0.5, y: h.y, z: h.z + 0.5 }, p) <= AT_HOME && Math.abs(p.y - h.y) <= 4;
  }

  /** The remembered containers within the radius of home (or of the bot without a home). */
  records(): ChestRecord[] {
    const at = this.d.home() ?? this.d.position();
    if (!at) return [];
    const inBuild = this.inBuild();
    const near = this.d.memory().near(centre(at), this.radius() + 1);
    return inBuild ? near.filter((r) => !inBuild(r)) : near;
  }

  /**
   * Track RF59 (Realm check 55): the containers a deposit may choose: records() without the chests that are part of a
   * machine (skills/container/machine.ts chestMachine: one a hopper feeds or empties; a double chest by either half). Every
   * deposit the bot chooses by itself (the unload and its steps, the spares, the sort, the room a take makes, a build's
   * park) plans over these; a take reads records() (its own skip). On the Realm the hopper smelter's output chest held
   * the farm's carrots.
   */
  storeRecords(records: readonly ChestRecord[] = this.records()): ChestRecord[] {
    const out: ChestRecord[] = [];
    for (const r of records) {
      const why = this.machineOf(r);
      if (!why) {
        out.push(r);
        continue;
      }
      const k = chestKey(r);
      if (!this.machineSaid.has(k)) {
        this.machineSaid.add(k);
        this.log.info(`home: not the ${chestName(r)} for a deposit (${machineWords(why)})`);
      }
    }
    return out;
  }

  /** Track RF59: the machine chests already named in the log (once a session each). */
  private readonly machineSaid = new Set<string>();

  /** Track RF59: why the container of `r` is part of a machine (chestMachine), undefined when not or not loaded. */
  machineOf(r: Pick<ChestRecord, 'x' | 'y' | 'z'>): string | undefined {
    const w = this.d.world;
    return chestMachine({ blockAt: (p) => w.blockAt(p), ...(w.entities ? { entities: w.entities } : {}), ...(this.d.blockEntityAt ? { blockEntityAt: (p: Vec3) => this.d.blockEntityAt!(p) } : {}) }, { x: r.x, y: r.y, z: r.z });
  }

  /**
   * Track RP1 (RC22 F8): the home's containers as the memory has them in the overworld, read from dimension `dim` (the
   * one the bot is in). The chest memory is per dimension, so in the Nether records() is the Nether's and `!elytra
   * status` there left out the spare at home. In the overworld: records(). Home is an overworld place.
   */
  homeRecords(dim: number): ChestRecord[] {
    if (dim === OVERWORLD) return this.records();
    const h = this.d.home();
    const all = this.d.memory().byDimension?.().find((x) => x.dim === OVERWORLD)?.records;
    if (!h || !all) return [];
    const o = centre(h);
    const r = this.radius() + 1;
    const inBuild = this.inBuild();
    const d = (x: ChestRecord): number => Math.hypot(x.x + 0.5 - o.x, x.y + 0.5 - o.y, x.z + 0.5 - o.z);
    return all.filter((x) => d(x) <= r && !inBuild?.(x)).sort((a, b) => d(a) - d(b));
  }

  /** Track B15 (decision 0144): a cell of the box of a build that exists (its placed containers are no home's). */
  private inBuild(): ((p: Vec3) => boolean) | undefined {
    const box = this.d.build?.().box;
    if (!box) return undefined;
    return (p) => p.x >= box.min.x && p.x <= box.max.x && p.y >= box.min.y && p.y <= box.max.y && p.z >= box.min.z && p.z <= box.max.z;
  }

  /** The inventory as the unloader sees it (with shulker box contents from the raw items). */
  /** Track RF7: the items carried now (inventory slots 0 to 35), by name. */
  private carriedKinds(): Map<string, number> {
    const out = new Map<string, number>();
    for (const st of this.d.inventory.slots.slice(0, 36)) if (st && st.count > 0) out.set(st.name, (out.get(st.name) ?? 0) + st.count);
    return out;
  }

  slots(): UnloadSlot[] {
    const out: UnloadSlot[] = [];
    const keep = this.keepName();
    const owed = this.owedSlots(); // Track BJ: a box owed to a chest is never unloaded elsewhere
    const stored = this.d.stored?.() ?? new Set<number>(); // Track K4: the worn spare elytra
    const theirs = recoveredSlots(this.d.inventory); // a player's things fetched by !recover (decision 0165 addendum)
    this.d.inventory.slots.slice(0, 36).forEach((s, i) => {
      if (!s || s.count <= 0 || owed.has(i) || theirs.has(i)) return;
      const raw = this.d.inventory.rawItem?.(0, i);
      out.push({ slot: i, name: s.name, count: s.count, ...(s.damage !== undefined ? { damage: s.damage } : {}), ...(s.enchants ? { enchants: s.enchants } : {}), ...(stored.has(i) ? { store: true } : {}),...(isShulkerBox(s.name) ? { boxUsed: shulkerSlotsUsed(raw) } : {}), ...(isShulkerBox(s.name) && shulkerSlotsUsed(raw) > 0 ? { boxItems: shulkerContents(raw) } : {}), ...(isFireworksBox(s.name, raw) || this.d.flightBoxSlot?.() === i ? { flightKit: true } : {}), ...(isKeptBox(s.name, raw, keep) ? { named: true } : {}), ...(isShulkerBox(s.name) && raw === undefined ? { unknown: true } : {}) }); // Track AU: the fireworks box is kept; Track AV: named boxes
    });
    return out;
  }

  /** Track BJ: does the box in inventory slot `i` settle debt `d` (an unnamed box holding exactly its contents, or only its item)? */
  private settles(d: Debt, i: number): boolean {
    const st = this.d.inventory.slots[i];
    if (!st || !isShulkerBox(st.name) || this.boxes.namedAt(i)) return false;
    const c = shulkerContents(this.d.inventory.rawItem?.(0, i));
    const k = Object.keys(c);
    if (d.contents) return k.length === Object.keys(d.contents).length && k.every((x) => c[x] === d.contents![x]);
    return k.length === 1 && k[0] === d.item;
  }

  /** Track BJ: the carried boxes owed to a chest (an extract's box that did not go back): no job uses them meanwhile. */
  owedSlots(): Set<number> {
    const out = new Set<number>();
    for (const d of this.debts) {
      if (!d.contents) continue;
      const i = d.box !== undefined && !out.has(d.box) && this.settles(d, d.box) ? d.box : [...this.boxes.boxKeys()].find((x) => !out.has(x) && this.settles(d, x));
      if (i !== undefined) out.add(i);
    }
    return out;
  }

  /** Track BJ: the skills the placed-box steps use (the task's Supply builds its own BoxOps on them). */
  skillsForBoxes(): HomeSkills {
    return this.d.skills;
  }

  /** Track AV: the `keepBoxName` setting (bot_loot). */
  keepName(): string {
    return keepNameOf(this.d.settings.get('keepBoxName'));
  }

  /** Track AV: the throwaway reserve (`throwawayMin`, default 16). */
  private reserve(): number | undefined {
    const r = Number(this.d.settings.get('throwawayMin'));
    return Number.isFinite(r) && r >= 0 ? r : undefined;
  }

  /** Track BJ: the food and seed reserves (`foodReserve`, `seedReserve`); Track K1: the milk kept (`milkKeep`); Track R9: the rockets kept (`fireworksKeep`). */
  private crops(): { foodReserve?: number; seedReserve?: number; milkKeep?: number; fireworksKeep?: number } {
    const f = Number(this.d.settings.get('foodReserve'));
    const s = Number(this.d.settings.get('seedReserve'));
    const m = Number(this.d.settings.get('milkKeep'));
    const k = Number(this.d.settings.get('fireworksKeep'));
    return { ...(Number.isFinite(f) && f >= 0 ? { foodReserve: f } : {}), ...(Number.isFinite(s) && s >= 0 ? { seedReserve: s } : {}), ...(Number.isFinite(m) && m >= 0 ? { milkKeep: m } : {}), ...(Number.isFinite(k) && k >= 0 ? { fireworksKeep: k } : {}) };
  }

  /** What the autoUnload chore looks at: unloadable stacks carried and full boxes; Track V1: the spare empty boxes and the free slots. */
  /** Track RF8: the carried boxes an unload (`all`: every full one) empties first, and the stacks they hold (unloader.ts boxesToEmpty). */
  /**
   * Track RF60 (Realm check 56): the stacks an unload now stores, measured as its end line measures them (the items of a
   * kind over the kind's stack size: unloadShort), out of the unload's own plan (its keep rules and the claims): the start
   * line said `7 stacks` (the slots of unloadableStacks, a slot split by a reserve counted whole) and the end `5 stacks into
   * 5 containers`. What no chest has room for counts too (the end line names it `left ... (no room)`).
   */
  planStacks(all: boolean): number {
    const plan = this.plan(all);
    const by = new Map<string, number>();
    for (const m of [...plan.moves, ...plan.overflow.filter((o) => !isShulkerBox(o.name))]) by.set(m.name, (by.get(m.name) ?? 0) + m.count);
    for (const st of plan.steps) if (st.kind === 'box' && st.produce > 0) by.set(st.item, (by.get(st.item) ?? 0) + st.produce * maxStackOf(st.item)); // (boxed with the chest's own: the end line's `boxed`)
    return [...by].reduce((a, [n, c]) => a + Math.ceil(c / maxStackOf(n)), 0);
  }

  emptied(all: boolean): { boxes: number; stacks: number } {
    // Track RF9 (W11): the stacks the emptying adds to what is stored, what the unload keeps of them left out
    const c = startCount(this.slots(), all, this.loadOpts());
    return { boxes: c.boxes, stacks: c.fromBoxes };
  }

  /** The keep rules the unload's counts use (load, emptied). */
  private loadOpts(): Parameters<typeof unloadableStacks>[1] {
    const r = this.reserve();
    const worn = (this.d.inventory.window?.(120)?.slots ?? []).flatMap((x) => (x ? [x.name] : []));
    const owed = this.owedSpares(); // Track RF49: a box owed back to the chest of spares is one the spares job returns
    return { ...(r !== undefined ? { reserve: r } : {}), ...this.crops(), ...this.junkOpts(), ...this.buildOpt(), worn, dropsJunk: !!this.d.dropJunk, ...(owed > 0 ? { returnSpares: owed } : {}), ...this.gotOpt() }; // Track B12: the junk counts when it can be dropped; Track B16: a build's boxes and loose-only items never count
  }

  load(): { stacks: number; fullBoxes: number; spares: number; free: number } {
    const l = unloadableStacks(this.slots(), this.loadOpts());
    // (the free slots of the inventory itself: `slots()` leaves out a box owed to a chest)
    return { ...l, free: this.d.inventory.slots.slice(0, 36).filter((s) => !s || s.count <= 0).length + Math.max(0, 36 - this.d.inventory.slots.length) };
  }

  /** The unload plan now; `reserve`: one free slot of that chest is kept (for a full box that goes back there). */
  plan(all = false, reserve?: string, box: { on?: boolean; fill?: boolean; tidy?: boolean; spares?: boolean; skip?: ReadonlySet<string>; skipFill?: ReadonlySet<string>; hold?: ReadonlySet<string>; records?: readonly ChestRecord[] } = {}): UnloadPlan {
    const p = this.d.position();
    const chests = planChests(this.storeRecords(box.records ?? this.records())).map((c) => (c.key === reserve ? { ...c, free: Math.max(0, c.free - 1) } : c));
    const r = this.reserve();
    // Track B15 (decision 0144): a build's boxes are no spares, its items never boxed (loose for its rounds)
    const b = this.d.build?.();
    const items = b?.items.length ? new Set(b.items) : undefined;
    const merge = (x: ReadonlySet<string> | undefined): ReadonlySet<string> | undefined => (items ? new Set([...(x ?? []), ...items]) : x);
    const skip = merge(box.skip);
    const skipFill = merge(box.skipFill);
    const claimed = this.d.claimed?.();
    const hold = this.jobHold || claimed?.size ? new Set([...(box.hold ?? []), ...(this.jobHold ?? []), ...(claimed ?? [])]) : box.hold;
    return planUnload(this.slots(), chests, {
      ...(b?.boxes.length ? { buildBoxes: new Set(b.boxes) } : {}),
      ...this.buildOpt(b), // Track B16: its carried boxes and loose-only items stay
      all,
      ...(p ? { origin: p } : {}),
      ...(r !== undefined ? { reserve: r } : {}),
      boxing: box.on ?? true, // Track AV
      filling: box.fill ?? box.on ?? true,
      ...(box.tidy ? { tidy: true } : {}),
      ...(box.spares ? { spares: true } : {}), // Track V1 follow-up: the spares job
      ...(skip ? { noBox: skip } : {}),
      ...(skipFill ? { noFill: skipFill } : {}),
      ...(hold?.size ? { hold } : {}),
      ...this.gotOpt(), // Track RF61: what a `!get` brought
      ...(this.tidySpares ? { keepSpares: this.tidySpares } : {}), // Track RF46: spares taken for a tidy step to come
      ...(box.spares && this.owedSpares() > 0 ? { returnSpares: this.owedSpares() } : {}), // Track RF49: owed back
      noTidy: this.unchanged(this.tidyFailed),
      noSpareFrom: this.unchanged(this.spareRefused),
      worn: (this.d.inventory.window?.(120)?.slots ?? []).flatMap((x) => (x ? [x.name] : [])),
      ...this.crops(), // Track BJ
      ...this.junkOpts(), // Track B12
      ...(this.d.gearKeep ? { keepGear: this.d.gearKeep() } : {}), // decision 0166: never spare
      ...this.ownedOpt(), // Track RF36: the bot's own gear is never mob junk
      ...(this.cleaningJunk ? { stockedKept: false } : {}), // Track RF63: `!unload junk` throws the stocked junk too
    });
  }
  /** Track RF63: `!unload junk` runs (the unload's plan throws the junk the chests stock too). */
  private cleaningJunk = false;

  /**
   * Track B16 (decision 0145): while a build exists, the unload's `build` option: the carried boxes that are its stow room
   * or hold its items, and its loose-only items (a banner by colour, a water build's buckets), stay with the bot.
   */
  private buildOpt(b = this.d.build?.()): { build?: { items: ReadonlySet<string>; loose: ReadonlySet<string> } } {
    if (!b || (b.boxes.length === 0 && b.items.length === 0)) return {};
    return { build: { items: new Set(b.items), loose: new Set(b.loose ?? []) } };
  }

  /** Track RF61: the counts a `!get` brought, held back (none: no option); Track RF62: the cook's fuel added. */
  private gotOpt(): { holdCount?: ReadonlyMap<string, number> } {
    const g = this.d.gotKept?.();
    const c = this.d.cookFuelKept?.();
    if (!c?.size) return g?.size ? { holdCount: g } : {};
    const m = new Map(g ?? []);
    for (const [k, v] of c) m.set(k, (m.get(k) ?? 0) + v);
    return { holdCount: m };
  }

  /** Track B12: the junk rule's options (HomeDeps.junkOptions); Track RF36: what the vault's emergency box is short of is protected too. */
  private junkOpts(): { junk?: readonly string[]; keepMobGear?: boolean; protect?: readonly string[]; bowGear?: boolean } {
    const o = this.d.junkOptions?.() ?? {};
    const protect = [...new Set([...(o.protect ?? []), ...guardedNames(this.d.inventory)])];
    return { ...(o.junk ? { junk: o.junk } : {}), ...(o.keepMobGear ? { keepMobGear: true } : {}), ...(protect.length ? { protect } : {}), ...(o.bowGear ? { bowGear: true } : {}) };
  }

  /** Track RF36 (skills/inventory/owned.ts): the carried gear slots of the bot's own (never mob junk). */
  private ownedOpt(): { ownedGear?: ReadonlySet<number> } {
    const owned = ownedGearSlots(this.d.inventory);
    return owned.size ? { ownedGear: owned } : {};
  }

  /** Tidy steps that failed, by `chestKey|item`: the chest's readAt then (not planned again until the chest is read anew). */
  private readonly tidyFailed = new Map<string, number>();
  /** Chests that gave no spare though the memory counted one, with their readAt then. */
  private readonly spareRefused = new Map<string, number>();

  /** The keys of `m` whose chest record was not read again since (the others are dropped). */
  private unchanged(m: Map<string, number>): Set<string> {
    const out = new Set<string>();
    for (const [k, at] of m) {
      const [x, y, z] = k.split('|')[0]!.split(',').map(Number);
      if (this.d.memory().get({ x: x!, y: y!, z: z! })?.readAt === at) out.add(k);
      else m.delete(k);
    }
    return out;
  }

  private requests(): number {
    return this.d.containers?.stats.requests ?? 0;
  }


  /**
   * Track RF33, `!put <item> [n] in x y z`: the stacks `pick` names (read when the job runs: the slots of that moment)
   * into the one container at `at`, nothing else moved. The owner's own placing: the walk and the open are the scan's
   * (`visit`), the deposit the unload's.
   */
  put(cancelled: () => boolean, at: Vec3, pick: () => readonly { slot: number; count: number; name: string }[]): Promise<PutReport> {
    return this.serial(() => this.doPut(cancelled, at, pick), cancelled);
  }

  private async doPut(cancelled: () => boolean, at: Vec3, pick: () => readonly { slot: number; count: number; name: string }[]): Promise<PutReport> {
    const block = this.d.world.blockAt(at)?.name;
    const rep: PutReport = { ok: false, at, ...(block ? { block } : {}), moved: {}, left: 0 };
    if (!block || !isHomeContainer(block)) return { ...rep, reason: block ? `${block.replace(/^minecraft:/, '')} is no container` : 'that place is not loaded' };
    const moves = pick();
    rep.left = moves.reduce((a, m) => a + m.count, 0);
    if (!moves.length) return { ...rep, reason: 'none carried' };
    const v = await this.visit(at, block, cancelled);
    if (!v.ok) return { ...rep, reason: v.reason };
    try {
      const r = await this.d.skills.depositSlots(v.view, moves);
      rep.moved = { ...r.moved };
      rep.left = Math.max(0, rep.left - Object.values(r.moved).reduce((a, n) => a + n, 0));
      rep.ok = rep.left === 0;
      // Track RF55 (Realm check 51): the deposit's code in words (`put: no 1 dirt went into the chest at x y z: container_full`)
      if (!rep.ok) rep.reason = r.reason === 'container_full' || (!r.reason && v.record.free === 0) ? 'it is full' : r.reason ? codeWords(r.reason) : 'it took no more';
      this.remember(at, v.record.kind, v.view);
    } finally {
      await this.d.skills.closeContainer(v.view);
    }
    this.log.info(`put: ${Object.entries(rep.moved).map(([k, n]) => `${n} ${k}`).join(', ') || 'nothing'} -> ${block} ${fmtPos(at)}${rep.reason ? ` (${rep.reason})` : ''}`);
    return rep;
  }

  // ---- reading one container ------------------------------------------------------------------

  /** Walk to a container, open it, remember what it holds, keep it open (the caller closes it). */
  /** The stand cells the probes found, by container key: the walk goes there, not to whatever cell the goal picks (Realm 2026-10-30: a chest 5 blocks from home sent the bot 180 blocks around the house to a cell behind the wall). */
  private readonly stands = new Map<string, Vec3>();

  private async visit(p: Vec3, kind: string, cancelled: () => boolean): Promise<{ ok: true; view: ContainerView; record: ChestRecord } | { ok: false; reason: string; shut?: number; shutDoor?: string }> {
    // Track RF7: a cancelled job walks nowhere (the walk would be the new holder's); one moved far by a teleport ends
    if (cancelled() || this.moved()) return { ok: false, reason: 'interrupted' };
    let stand = this.stands.get(chestKey(p));
    if (!stand && this.d.probe && this.walkLimit() > 0) {
      const here = this.d.position();
      if (here) stand = standOf(await this.d.probe(chestGoal(p), here));
    }
    let g = stand ? await this.d.skills.goto({ type: 'block', p: stand }, { timeoutTicks: 800 }) : { ok: false as const, reason: 'no stand' };
    if (!g.ok && !cancelled() && !this.moved() && g.reason !== 'interrupted') g = await this.d.skills.goto(chestGoal(p), { timeoutTicks: 800 }); // 40 s: a stuck walk must not eat the scan // 40 s: the probe already said it is reachable; a stuck walk must not eat the scan // within reach from any height (stacked chests, shelves, Track AN: up to 3 blocks above the feet); `near` failed for chests above floor level on the Realm
    if (cancelled() || this.moved()) return { ok: false, reason: 'interrupted' };
    if (!g.ok) return { ok: false, reason: `goto: ${g.reason ?? 'failed'}`, ...(g.shut ? { shut: g.shut } : {}), ...(g.shut && g.shutDoor ? { shutDoor: g.shutDoor } : {}) }; // (Track RF58: the start shut in; Track RF61: by an iron door)
    let o = await this.d.skills.open(p);
    // a container opened and closed a moment ago sometimes misses one click (seen with barrels): once more
    if (!o.ok && o.reason === 'timeout' && !cancelled() && !this.moved()) o = await this.d.skills.open(p);
    // (Track RF7: an open cut by a teleport says nothing about the chest: not marked unreachable)
    if (cancelled() || this.moved()) {
      if (o.ok) await this.d.skills.closeContainer(o.view);
      return { ok: false, reason: 'interrupted' };
    }
    if (!o.ok) {
      // the block is gone or is no container any more: forget it
      const b = this.d.world.blockAt(p);
      if (b && b.name !== 'unknown' && !isHomeContainer(b.name)) this.d.memory().delete(p);
      return { ok: false, reason: `open: ${o.reason}` };
    }
    const record = this.remember(p, o.block ?? kind, o.view);
    return { ok: true, view: o.view, record };
  }

  /**
   * Track RF41 (Realm check 39): a container a job of the bot opened outside these jobs (the farm's deposit, a take of
   * its own), read as its window closes (BotSkills.onContainerClosing), so the memory holds what went in. On the Realm the
   * farm stored 2 060 carrots in a chest the memory still had as never read and `unreachable: path 65 blocks` (a scan's
   * probe past homeChestWalk), and `!stock carrot` missed them. The read is a record of it (recordFrom: its unreachable
   * mark goes: the bot was there and opened it). A chest, barrel or trapped chest within the home radius, or any
   * container the memory knows (the other half of a remembered double chest is read into that record); never while a
   * job of these runs (it reads its own), never a build's box.
   */
  noteRead(p: Vec3, kind: string, view: ContainerView): ChestRecord | undefined {
    if (this.running > 0 || !isHomeContainer(kind)) return undefined;
    const mem = this.d.memory();
    let at: Vec3 = p;
    let known = mem.get(p);
    if (!known) {
      const half = mem.all().find((r) => r.partner && chestKey(r.partner) === chestKey(p));
      if (half) {
        at = { x: half.x, y: half.y, z: half.z };
        known = half;
      }
    }
    if (!known) {
      const h = this.d.home();
      if (isShulkerBox(kind) || !h || Math.hypot(p.x + 0.5 - centre(h).x, p.y + 0.5 - centre(h).y, p.z + 0.5 - centre(h).z) > this.radius() + 1) return undefined;
      if (this.inBuild()?.(p)) return undefined;
    }
    const was = known?.unreachable;
    const fresh = !known || known.readAt === 0;
    const r = this.remember(at, known?.kind ?? kind, view);
    if (was || fresh) this.log.info(`chests: read the ${kind.replace(/^minecraft:/, '')} at ${fmtPos(at)} as it closed (${plural(r.stacks, 'stack')})${was ? `; no longer unreachable (${was})` : ''}`);
    return r;
  }

  /** Snapshot the open window into the memory (double chest: its other half becomes the partner). */
  private remember(p: Vec3, kind: string, view: ContainerView): ChestRecord {
    const mem = this.d.memory();
    // Track RF50 (Realm check 46): the window's slots as they are now, as the snapshot reads them. The server's
    // inventory_content for an open window replaces its slot list; `view.slots` is the list of the open, so a box put in
    // after such a packet had no contents in the record (`!stock carrot` short by 828 until the chest was read again: the
    // snapshot counted the box full, the contents loop never saw it) and a box taken out was counted as neither empty
    // nor full (its raw gone, its stale slot still there).
    const slots = (this.d.inventory.window?.(view.id)?.slots as ContainerView['slots'] | undefined) ?? view.slots;
    const snap = this.d.skills.snapshot(view) ?? { size: slots.length, counts: {}, stacks: 0, free: slots.length, double: false, room: {}, boxes: { empty: 0, full: 0 } };
    let partner: Vec3 | undefined;
    if (snap.double) {
      // Track RF54: the block entity's pair first (a wall of chests two deep: a chest beside it and one behind it)
      const be = chestPairOf(this.d.blockEntityAt && ((q) => this.d.blockEntityAt!(q)), (q) => this.d.world.blockAt(q), p, kind);
      const n = be ? [be] : chestNeighbours((q) => this.d.world.blockAt(q), p, kind);
      if (n.length === 1) {
        partner = n[0];
        mem.delete(partner!); // the other half is no container of its own
      }
    }
    const r = recordFrom(p, kind, snap, mem.get(p), this.now(), partner);
    // Track AS: what the full shulker boxes hold (the `!bring` plan and the `!get` hint read it)
    const inBoxes: Record<string, number> = {};
    const boxList: Record<string, number>[] = []; // Track BJ: per box
    slots.forEach((s, i) => {
      if (!s || !isShulkerBox(s.name)) return;
      const inside = shulkerContents(this.d.inventory.rawItem?.(view.id, i));
      for (const [k, v] of Object.entries(inside)) inBoxes[k] = (inBoxes[k] ?? 0) + v;
      if (Object.keys(inside).length) boxList.push(inside);
    });
    // Track AV: boxes named keepBoxName are the owner's (never spares, never the box chest's load): out of the box counts
    const keep = this.keepName();
    let namedEmpty = 0;
    let namedFull = 0;
    slots.forEach((s, i) => {
      if (!s || !isShulkerBox(s.name)) return;
      const raw = this.d.inventory.rawItem?.(view.id, i);
      if (raw !== undefined && !isKeptBox(s.name, raw, keep)) return; // a box without its wire item is no spare either
      if (shulkerSlotsUsed(raw) > 0) namedFull += s.count;
      else namedEmpty += s.count;
    });
    const r2: ChestRecord = namedEmpty + namedFull > 0 ? { ...r, boxes: { empty: Math.max(0, r.boxes.empty - namedEmpty), full: Math.max(0, r.boxes.full - namedFull) } } : r;
    // the full stacks by item (a tidy step boxes 27 of them; partial stacks never count)
    const fullStacks: Record<string, number> = {};
    for (const st of slots) if (st && !isShulkerBox(st.name) && maxStackOf(st.name) > 1 && st.count >= maxStackOf(st.name)) fullStacks[st.name] = (fullStacks[st.name] ?? 0) + 1;
    const r3: ChestRecord = { ...r2 };
    delete r3.fullStacks;
    delete r3.boxList;
    // decision 0166: its own name or a sign on it (a family word there names its family)
    const sign = this.d.blockEntityAt ? signOf((q) => this.d.blockEntityAt!(q), p, partner) : undefined;
    if (sign) r3.sign = sign;
    if (Object.keys(fullStacks).length) r3.fullStacks = fullStacks;
    if (boxList.length) r3.boxList = boxList;
    // the loose items with Mending by name (`!mending`: the gear at home, the Mending books)
    r3.mending = {};
    for (const st of slots) if (st?.enchants?.some((e) => e.id === 26)) r3.mending[st.name] = (r3.mending[st.name] ?? 0) + st.count;
    // Track EV1: the loose items with Silk Touch by name (the Silk Touch books `!get silk_touch_pickaxe` combines with a pickaxe)
    r3.silk = {};
    for (const st of slots) if (st?.enchants?.some((e) => e.id === ENCH_SILK_TOUCH)) r3.silk[st.name] = (r3.silk[st.name] ?? 0) + st.count;
    // Track RF36: the loose enchanted items by name (the vault's fill asks a chest only for the plain ones it holds)
    r3.enchanted = {};
    for (const st of slots) if (st && st.count > 0 && st.enchants?.length) r3.enchanted[st.name] = (r3.enchanted[st.name] ?? 0) + st.count;
    // Track RF59: the uses left of each loose plain piece of gear (a `!get`'s start line leaves the worn ones out)
    delete r3.gearLeft;
    const gearLeft: Record<string, number[]> = {};
    for (const st of slots) {
      if (!st || st.count <= 0 || st.enchants?.length || maxDurability(st.name) === undefined) continue;
      const left = durabilityLeft(st);
      if (left !== undefined) for (let i = 0; i < st.count; i++) (gearLeft[st.name] ??= []).push(left);
    }
    if (Object.keys(gearLeft).length) r3.gearLeft = gearLeft;
    // Track ST1: the loose enchanted books by their enchantments (the Silk Touch rolls' books put away, the owner's)
    delete r3.books;
    const books = booksOf(slots);
    if (Object.keys(books).length) r3.books = books;
    // Track RF12 (W4): the best Lure on a loose fishing rod (the mend chore prices a rod at home by it)
    delete r3.lure;
    const lure = Math.max(0, ...slots.flatMap((st) => (st?.name === 'fishing_rod' ? (st.enchants ?? []).filter((e) => e.id === ENCH_LURE).map((e) => e.lvl) : [])));
    if (lure > 0) r3.lure = lure;
    // Track RF21 (F4): the best loose bow's rank (the bow kit and `!get bow` walk to the chest with the best one)
    delete r3.bow;
    const bow = Math.max(0, ...slots.map((st) => bowScore(st)));
    if (bow > 0) r3.bow = bow;
    // the loose elytras' wear (`!elytra status` and the spare renewal: a count alone said a parked elytra as a worn spare)
    delete r3.elytra;
    const wear = elytraWearOf(slots);
    if (wear.length) r3.elytra = wear;
    const rec: ChestRecord = Object.keys(inBoxes).length ? { ...r3, inBoxes } : r3;
    mem.set(rec);
    return rec;
  }

  // ---- scan --------------------------------------------------------------------------------------

  /**
   * Find and read the containers around home (see the file comment). `force` reads fresh ones too;
   * `retry` (Track AN) probes the ones remembered as unreachable again; `only` limits the scan to these blocks.
   */
  scan(cancelled: () => boolean, opts: ScanOptions = {}): Promise<ScanReport> {
    return this.serial(() => this.doScan(cancelled, opts), cancelled);
  }

  /** Unload at home (see the file comment). */
  unload(cancelled: () => boolean, opts: { all?: boolean; junk?: boolean; hold?: readonly string[] } = {}): Promise<UnloadReport> {
    if (opts.junk) return this.heldReport('unload junk') ?? this.serial(async () => {
      this.cleaningJunk = true;
      try {
        return await this.doCleanJunk(cancelled);
      } finally {
        this.cleaningJunk = false;
      }
    }, cancelled); // Track B12: `!unload junk`
    // `hold`: a job's own items stay through this unload (skills/home/trip.ts: a tunnel's torches)
    const hold = opts.hold?.length ? new Set(opts.hold) : undefined;
    return (
      this.heldReport('unload') ??
      this.serial(async () => {
        this.jobHold = hold;
        try {
          return await this.doUnload(cancelled, opts);
        } finally {
          this.jobHold = undefined;
        }
      }, cancelled)
    );
  }

  /** The kinds the running unload keeps for its job (unload's `hold`). */
  private jobHold: ReadonlySet<string> | undefined;

  /**
   * Track RF49 (Realm check 45): empty boxes an unload took for a tidy step that never came (the deposit fit loose, or the
   * items left another way), owed back to the chest of spares: the next unload or tidy serves its own tidy step with them
   * first (`takeOwed`), and the spares job puts them back (unloader.ts `returnSpares`), the last one too. On the Realm such
   * a box stayed carried for good and a later unload took a second one.
   */
  private sparesOwed = 0;

  /** Track RF49: the owed boxes still carried (empty, unnamed, not the flight kit's): a box used or filled since owes nothing. */
  owedSpares(): number {
    if (this.sparesOwed <= 0) return 0;
    const n = carriedSpares(carriedBoxes(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.())).length;
    return Math.min(this.sparesOwed, n);
  }

  /** Track RF49: a job that may run tidy steps starts: the owed boxes serve them (kept like the boxes it takes itself). */
  private takeOwed(): void {
    this.tidySpares = this.owedSpares();
    this.sparesOwed = 0;
  }

  /** Track RF49: the job ends: the boxes taken for a tidy step it did not use are owed back to the chest of spares. */
  private leaveOwed(what: string): void {
    const n = Math.min(this.tidySpares, carriedSpares(carriedBoxes(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.())).length);
    this.tidySpares = 0;
    this.sparesOwed = n;
    if (n > 0) this.log.info(`${what}: ${n === 1 ? 'the empty box' : `${n} empty boxes`} taken for a tidy step that did not come go${n === 1 ? 'es' : ''} back to the chest of spares`);
  }

  /** Track RF46: empty boxes the running unload took before a far walk for a tidy step to come (unload's `keepSpares`). */
  private tidySpares = 0;

  /** Track T3 follow-up: a report that moved nothing, when a `!test inv` save waits (HomeDeps.held). */
  private heldReport(job: string): Promise<UnloadReport> | undefined {
    const why = this.d.held?.();
    if (why === undefined) return undefined;
    this.log.info(`home: ${job} held: ${why}`);
    return Promise.resolve({ ok: false, reason: `held: ${why}`, moved: [], kept: [], left: [], boxes: 0, emptied: 0, chests: 0, requests: 0, shared: 0, ms: 0 });
  }

  /** The idle chore's tidy job: the home chests' own full boxes' worth into spares (tidy steps only). */
  tidy(cancelled: () => boolean): Promise<UnloadReport> {
    return this.heldReport('tidy') ?? this.serial(() => this.doTidy(cancelled), cancelled);
  }

  /**
   * Track V1 follow-up (ADR 0090 decision 11): the idle chore's spares job: the empty unnamed boxes carried beyond the
   * stash step's one go into the chest of spares; nothing else is moved.
   */
  returnSpares(cancelled: () => boolean): Promise<UnloadReport> {
    return this.heldReport('spares') ?? this.serial(() => this.doReturnSpares(cancelled), cancelled);
  }

  /** Track V1 follow-up: the chest of spares known at home (unloader.ts spareChestState). */
  spareChest(): 'room' | 'full' | 'none' {
    return spareChestState(planChests(this.storeRecords()), this.d.position()).state;
  }

  /** Track BJ: of `item`, what the unload holds back (the throwaway reserve, the food and seed reserve; unloader.ts heldBack). */
  private holdOf(item: string): number {
    const r = this.reserve();
    return heldBack(this.slots(), { ...(r !== undefined ? { reserve: r } : {}), ...this.crops() }).all.get(item) ?? 0;
  }

  /** A tidy step is due: a home chest holds 27 full stacks' worth of one item loose and a spare is known. */
  tidyDue(): boolean {
    if (this.d.building?.()) return false; // decision 0166: stored stock never moves by itself while a build runs
    return this.plan(false, undefined, { tidy: true }).steps.length > 0;
  }

  /** Track AS: take `want` of the item out of the chests at home (see the file comment); what is carried counts first. */
  withdraw(cancelled: () => boolean, req: WithdrawRequest): Promise<WithdrawReport> {
    return this.serial(() => this.doWithdraw(cancelled, req), cancelled);
  }

  /**
   * Track EV1 (decision 0176): one empty shulker box with no name out of a chest at home that remembers empty boxes (the
   * nearest first), for the bot's ender vault: never a box with a name (one the owner labelled, or a bot_loot box), never
   * a kind a build places, never one out of a shulker box block. Its inventory slot, or why none came.
   */
  spareBox(cancelled: () => boolean, skip?: (r: ChestRecord) => boolean): Promise<number | string> {
    const why = this.d.held?.();
    if (why !== undefined) return Promise.resolve(`held: ${why}`);
    return this.serial(async () => {
      const me = this.d.position();
      const own = new Set(this.d.build?.().boxes ?? []);
      const far = (r: ChestRecord): number => (me ? Math.hypot(r.x + 0.5 - me.x, r.y - me.y, r.z + 0.5 - me.z) : 0);
      const recs = this.records()
        .filter((r) => r.readAt > 0 && !r.unreachable && r.boxes.empty > 0 && !isShulkerBox(r.kind) && !skip?.(r))
        .sort((a, b) => far(a) - far(b));
      for (const r of recs.slice(0, 4)) {
        if (cancelled()) return 'interrupted';
        if (this.boxes.freeSlots().length === 0) return 'no free inventory slot for a box';
        const pos = { x: r.x, y: r.y, z: r.z };
        const v = await this.visit(pos, r.kind, cancelled);
        if (!v.ok) {
          if (v.reason === 'interrupted') return 'interrupted';
          continue;
        }
        try {
          const raw = (i: number): unknown => this.d.inventory.rawItem?.(v.view.id, i);
          const slot = v.view.slots.findIndex((st, i) => !!st && isShulkerBox(st.name) && raw(i) !== undefined && shulkerSlotsUsed(raw(i)) === 0 && !st.customName && itemDisplayName(raw(i)) === undefined && !own.has(st.name.replace(/^minecraft:/, '')));
          if (slot < 0) {
            this.remember(pos, v.record.kind, v.view);
            continue;
          }
          const t = await this.d.skills.take(v.view, slot, 1);
          this.remember(pos, v.record.kind, v.view);
          if (!t.ok || t.to === undefined) return `take: ${t.reason ?? 'failed'}`;
          return t.to;
        } finally {
          await this.d.skills.closeContainer(v.view);
        }
      }
      return recs.length ? 'the chests at home hold no empty shulker box with no name' : 'no empty shulker box known in the chests at home';
    }, cancelled);
  }

  /**
   * Track B9 (decision 0134, docs/build.md "What a fetch round gathers"): these inventory slots, whole, into the chests at home: each
   * stack where the unload's rules put it (decision 0166: the same item, its family, an empty chest, else any chest with
   * room; never a shulker box block, nor the other half of a double chest), the nearest of those chests first, the next
   * while slots are left, each chest's memory read again. The caller (a build's fetch) chose the stacks; nothing the
   * unload keeps is asked about. What moved by item and chest; `reason` when something is left.
   */
  park(cancelled: () => boolean, slots: readonly number[]): Promise<ParkReport> {
    const why = this.d.held?.();
    if (why !== undefined) return Promise.resolve({ moved: [], chests: 0, requests: 0, left: slots.length, reason: `held: ${why}` });
    return this.serial(() => this.doPark(cancelled, slots), cancelled);
  }

  /** Track B9: free slots in the read chests at home a park can use (planChests, no shulker box block). */
  parkRoom(): number {
    return planChests(this.storeRecords())
      .filter((c) => !isShulkerBox(c.kind))
      .reduce((a, c) => a + c.free, 0);
  }

  /** Track B10: the read chests at home a park could use (no shulker box block), full or not. */
  parkChests(): number {
    return planChests(this.storeRecords()).filter((c) => !isShulkerBox(c.kind)).length;
  }

  private async doPark(cancelled: () => boolean, slots: readonly number[]): Promise<ParkReport> {
    const rep: ParkReport = { moved: [], chests: 0, requests: 0, left: 0 };
    const inv = this.d.inventory.slots;
    let todo = slots.filter((i) => (inv[i]?.count ?? 0) > 0);
    const tried = new Set<string>();
    // Track RF56 (Realm check 53): the visits no walk got to, and those in a row from one spot (a start shut in)
    let unreached = 0;
    let lastWhy = '';
    let stuck: { at: Vec3; n: number } | undefined;
    while (todo.length && !cancelled()) {
      const here = this.d.position();
      // decision 0166: each stack where an unload puts it (the same item, its family, an empty chest, else any chest
      // with room), the nearest of those chests first
      const chests = planChests(this.storeRecords()).filter((c) => !isShulkerBox(c.kind) && !tried.has(c.key));
      const placed = placeStacks(todo.map((slot) => ({ slot, name: inv[slot]!.name, count: inv[slot]!.count })), chests, here);
      const list = chests.filter((c) => placed.has(c.key));
      if (here) list.sort((a, b) => Math.hypot(a.pos.x - here.x, a.pos.z - here.z) - Math.hypot(b.pos.x - here.x, b.pos.z - here.z));
      const t = list[0];
      if (!t) {
        // (Track RF56: every chest with room tried and none got to is no chest without a free slot: on the Realm the
        // park said so for 17 chests a build's pit kept it from)
        rep.reason = unreached ? `no ${rep.chests ? 'other ' : ''}chest at home with room I could get to (${plural(unreached, 'chest')} I could not reach: ${lastWhy})` : 'no chest at home has a free slot';
        break;
      }
      tried.add(t.key);
      const v = await this.visit(t.pos, t.kind, cancelled);
      if (!v.ok) {
        this.log.info(`park: ${t.kind} ${fmtPos(t.pos)}: ${v.reason}`);
        if (v.reason === 'interrupted') break;
        unreached++;
        lastWhy = v.reason;
        // (Track RF56: two walks in a row that never left the spot: the start is shut in, the other chests would fail the
        // same way, each after a search of its own)
        const me = this.d.position();
        if (v.reason.startsWith('goto:') && here && me && Math.hypot(me.x - here.x, me.y - here.y, me.z - here.z) < 1) {
          stuck = stuck && Math.hypot(stuck.at.x - me.x, stuck.at.y - me.y, stuck.at.z - me.z) < 1 ? { at: stuck.at, n: stuck.n + 1 } : { at: me, n: 1 };
          if (stuck.n >= 2) {
            rep.reason = `no walk from ${fmtPos({ x: Math.floor(me.x), y: Math.floor(me.y), z: Math.floor(me.z) })} where I stand to a chest at home (${v.reason})`;
            break;
          }
        } else stuck = undefined;
        continue;
      }
      stuck = undefined;
      rep.chests++;
      try {
        const moves = placed.get(t.key)!.filter((slot) => (inv[slot]?.count ?? 0) > 0).slice(0, Math.max(1, v.record.free)).map((slot) => ({ slot, count: inv[slot]!.count, name: inv[slot]!.name }));
        const r = await this.d.skills.depositSlots(v.view, moves);
        rep.requests += r.requests;
        const to = chestName(this.remember(t.pos, v.record.kind, v.view));
        for (const [name, count] of Object.entries(r.moved)) {
          const l = rep.moved.find((x) => x.name === name && x.to === to);
          if (l) l.count += count;
          else rep.moved.push({ name, count, to });
        }
        // the slots the result says went in whole are done (the inventory's own update may come a moment later)
        const left: Record<string, number> = { ...r.moved };
        const done = new Set<number>();
        for (const m of moves) {
          if ((left[m.name] ?? 0) < m.count) continue;
          left[m.name] = left[m.name]! - m.count;
          done.add(m.slot);
        }
        todo = todo.filter((i) => !done.has(i));
      } finally {
        await this.d.skills.closeContainer(v.view);
      }
      todo = todo.filter((i) => (inv[i]?.count ?? 0) > 0);
    }
    if (cancelled()) rep.reason = 'interrupted';
    rep.left = todo.length;
    if (rep.left && !rep.reason) rep.reason = `${rep.left} stack${rep.left === 1 ? '' : 's'} did not go in`;
    this.log.info(`park: ${rep.moved.map((m) => `${m.count} ${m.name} -> ${m.to}`).join(', ') || 'nothing moved'}${rep.reason ? ` (${rep.reason})` : ''}`);
    return rep;
  }

  /**
   * Track B13 (decision 0138, docs/build.md "Rounds for a furnished part"): the loose stacks of several kinds out of
   * the chests at home in one job. `want`: how many more of each item (not what is carried in all). Each read chest the
   * memory says holds any of them loose is opened once, the nearest first, and every wanted stack in it is taken while
   * more than `keepFree` inventory slots stay free (a stack that tops up a carried one needs none). Nothing comes out of
   * a shulker box in a chest (`!bring` does that, a kind at a time), and no room is made: the caller (a build's fetch
   * round) asks for what fits. A dozen kinds of a few blocks each were a dozen `!bring` commands, each its own walk to
   * the chest and back to the home point.
   */
  takeLoose(cancelled: () => boolean, want: Readonly<Record<string, number>>, opts: { keepFree?: number } = {}): Promise<TakeLooseReport> {
    return this.serial(() => this.doTakeLoose(cancelled, want, Math.max(0, opts.keepFree ?? 1)), cancelled);
  }

  /** Track B13: what the read chests at home hold loose, by item (not what is inside their shulker boxes). */
  looseCounts(): Map<string, number> {
    const out = new Map<string, number>();
    for (const r of sourceRecords(this.records())) for (const [k, v] of Object.entries(r.contents)) if (v > 0 && !isShulkerBox(k)) out.set(bare(k), (out.get(bare(k)) ?? 0) + v);
    return out;
  }

  private async doTakeLoose(cancelled: () => boolean, want: Readonly<Record<string, number>>, keepFree: number): Promise<TakeLooseReport> {
    const t0 = this.now();
    const rep: TakeLooseReport = { taken: {}, from: [], chests: 0, requests: 0 };
    const finish = (reason?: string): TakeLooseReport => {
      if (reason) rep.reason = reason;
      const took = Object.entries(rep.taken).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing';
      this.log.info(`take: ${reason ? `ended (${reason})` : 'done'}: took ${took} from ${plural(rep.from.length, 'container')} in ${plural(rep.chests, 'trip')} (${((this.now() - t0) / 1000).toFixed(1)} s)`);
      return rep;
    };
    if (!this.d.home()) return finish('no_home');
    // an earlier extract's box (or one left standing / on the ground) goes back first, as for a withdrawal
    if (this.debts.length > 0 || this.boxes.pending) {
      if ((await this.settleDebts(rep, cancelled)) === 'interrupted') return finish('interrupted');
    }
    const kinds = Object.keys(want).map(bare);
    const wanted = new Map(Object.entries(want).map(([k, n]) => [bare(k), n] as const));
    const left = (k: string): number => Math.max(0, (wanted.get(k) ?? 0) - (rep.taken[k] ?? 0));
    const holds = (r: ChestRecord): boolean => Object.entries(r.contents).some(([k, v]) => v > 0 && left(bare(k)) > 0);
    const tried = new Set<string>();
    let full = false;
    for (let round = 0; round < MAX_TAKE_CHESTS && !full; round++) {
      if (cancelled()) return finish('interrupted');
      if (!kinds.some((k) => left(k) > 0)) break;
      const here = this.d.position();
      const list = sourceRecords(this.records()).filter((r) => !tried.has(chestKey(r)) && !isShulkerBox(r.kind) && holds(r));
      if (here) list.sort((a, b) => Math.hypot(a.x - here.x, a.z - here.z) - Math.hypot(b.x - here.x, b.z - here.z));
      const next = list[0];
      if (!next) break;
      tried.add(chestKey(next));
      const pos = { x: next.x, y: next.y, z: next.z };
      const v = await this.visit(pos, next.kind, cancelled);
      if (!v.ok) {
        if (v.reason === 'interrupted') return finish('interrupted');
        this.log.info(`take: ${next.kind} at ${fmtPos(pos)}: ${v.reason}`);
        continue;
      }
      rep.chests++;
      let got = 0;
      try {
        for (let i = 0; i < v.view.slots.length; i++) {
          if (cancelled()) break;
          const st = v.view.slots[i];
          if (!st || st.count <= 0 || isShulkerBox(st.name)) continue;
          const k = bare(st.name);
          const n = Math.min(left(k), st.count);
          if (n <= 0) continue;
          // (a stack that fits on the carried ones of its kind needs no slot: it is taken with the inventory full too)
          // (Track B15: a top-up of a carried stack takes no slot and keeps every free one: taken under keepFree too; on
          // the Realm kit a take of 1 jungle_log onto a carried 16 ended `inventory_full` twice and stopped the build)
          const slots = slotsForTake(this.d.inventory.slots, [k], n);
          if (slots > 0 && this.boxes.freeSlots().length - slots < keepFree) {
            full = true;
            continue;
          }
          const t = await this.d.skills.take(v.view, i, n);
          if (t.moved > 0) {
            rep.requests++;
            rep.taken[k] = (rep.taken[k] ?? 0) + t.moved;
            got += t.moved;
          }
          if (!t.ok) {
            full ||= t.reason === 'inventory_full';
            break;
          }
        }
        const after = this.remember(pos, v.record.kind, v.view);
        if (got > 0 && !rep.from.includes(chestName(after))) rep.from.push(chestName(after));
      } finally {
        await this.d.skills.closeContainer(v.view);
      }
    }
    if (cancelled()) return finish('interrupted');
    return finish(full && kinds.some((k) => left(k) > 0) ? 'inventory_full' : undefined);
  }

  /**
   * decision 0166, `!chests sort`: stored stacks moved so each chest holds one family (unloader.ts planSort). The nearest
   * chest with stacks to move is opened and those stacks taken out (while SORT_FREE inventory slots stay free), then each
   * goes to its family's chest, the nearest first; a stack whose chest turned out full goes where an unload would put it
   * (any chest with room, its own chest again at the worst), so none stays carried while room exists. Then the next
   * chest, at most MAX_SORT_TRIPS. Refused while a build runs (`building`: the build takes its blocks from these chests)
   * and while a `!test inv` save holds the chests.
   */
  sort(cancelled: () => boolean): Promise<SortReport> {
    const why = this.d.held?.();
    if (why !== undefined) return Promise.resolve(sortReport(`held: ${why}`));
    if (this.d.building?.()) return Promise.resolve(sortReport('building'));
    return this.serial(() => this.doSort(cancelled), cancelled);
  }

  private async doSort(cancelled: () => boolean): Promise<SortReport> {
    const t0 = this.now();
    const rep = sortReport();
    const finish = (reason?: string): SortReport => {
      if (reason) rep.reason = reason;
      rep.ok = !reason;
      rep.ms = this.now() - t0;
      const here = this.d.position();
      rep.left = planSort(planChests(this.storeRecords()), here ? { origin: here } : {}).left.map((l) => ({ name: l.item, count: l.count, from: this.nameOf(l.from), family: l.family }));
      this.log.info(`chests sort: ${sortLine(rep)}`);
      return rep;
    };
    if (!this.d.home()) return finish('no_home');
    if (this.records().filter((r) => r.readAt > 0).length === 0) return finish('no_chests');
    const skip = new Set<string>(); // chest|item that gave nothing this run
    const failed = new Set<string>(); // chests that did not open this run
    for (let trip = 0; trip < MAX_SORT_TRIPS; trip++) {
      if (cancelled()) return finish('interrupted');
      if (this.d.building?.()) return finish('building');
      const here = this.d.position();
      const chests = planChests(this.storeRecords()).filter((c) => !failed.has(c.key));
      const plan = planSort(chests, { ...(here ? { origin: here } : {}), skip });
      if (plan.moves.length === 0) break;
      const byKey = new Map(chests.map((c) => [c.key, c] as const));
      const d = (key: string): number => {
        const c = byKey.get(key)!;
        return here ? Math.hypot(c.pos.x - here.x, c.pos.z - here.z) : 0;
      };
      const srcKey = [...new Set(plan.moves.map((m) => m.from))].sort((a, b) => d(a) - d(b))[0]!;
      const src = byKey.get(srcKey)!;
      const want = new Map<string, number>();
      for (const m of plan.moves) if (m.from === srcKey) want.set(m.item, (want.get(m.item) ?? 0) + m.count);
      if (this.boxes.freeSlots().length <= SORT_FREE) return finish('inventory_full');
      const v = await this.visit(src.pos, src.kind, cancelled);
      if (!v.ok) {
        if (v.reason === 'interrupted') return finish('interrupted');
        this.log.info(`chests sort: ${src.kind} ${fmtPos(src.pos)}: ${v.reason}`);
        failed.add(srcKey);
        continue;
      }
      rep.chests++;
      const taken = new Map<string, number>();
      const prefer: number[] = [];
      try {
        for (let i = 0; i < v.view.slots.length; i++) {
          if (cancelled()) break;
          const st = v.view.slots[i];
          if (!st || st.count <= 0 || isShulkerBox(st.name)) continue;
          const n = Math.min(st.count, (want.get(st.name) ?? 0) - (taken.get(st.name) ?? 0));
          if (n <= 0) continue;
          if (slotsForTake(this.d.inventory.slots, [st.name], n) > 0 && this.boxes.freeSlots().length <= SORT_FREE) break;
          const t = await this.d.skills.take(v.view, i, n);
          if (t.moved > 0) {
            rep.requests++;
            taken.set(st.name, (taken.get(st.name) ?? 0) + t.moved);
            if (t.to !== undefined) prefer.push(t.to);
          }
          if (!t.ok) break;
        }
        this.remember(src.pos, v.record.kind, v.view);
      } finally {
        await this.d.skills.closeContainer(v.view);
      }
      if (taken.size === 0) {
        for (const k of want.keys()) skip.add(`${srcKey}|${k}`);
        continue;
      }
      // each taken item to the chests the plan named, nearest first
      const budget = new Map(taken);
      const targets = new Map<string, Map<string, number>>();
      for (const m of plan.moves) {
        if (m.from !== srcKey) continue;
        const n = Math.min(m.count, budget.get(m.item) ?? 0);
        if (n <= 0) continue;
        budget.set(m.item, budget.get(m.item)! - n);
        const t = targets.get(m.to) ?? new Map<string, number>();
        t.set(m.item, (t.get(m.item) ?? 0) + n);
        targets.set(m.to, t);
      }
      const rest = new Map(taken);
      const from = chestName(this.d.memory().get(src.pos) ?? unreadRecord(src.pos, src.kind));
      const put = async (key: string, items: Map<string, number>): Promise<boolean> => {
        const r = await this.putItems(key, items, prefer, cancelled);
        if (r === 'interrupted') return false;
        rep.requests += r.requests;
        for (const [name, count] of r.moved) {
          rest.set(name, (rest.get(name) ?? 0) - count);
          rep.moved.push({ name, count, from, to: r.to, family: familyOf(name) });
        }
        return true;
      };
      const tried = new Set<string>();
      for (const key of [...targets.keys()].sort((a, b) => d(a) - d(b))) {
        tried.add(key);
        if (!(await put(key, targets.get(key)!))) return finish('interrupted');
      }
      // what did not fit where the plan said: where an unload puts it (any chest with room, at worst back where it was)
      for (let n = 0; n < 4 && [...rest.values()].some((x) => x > 0); n++) {
        const stacks = [...rest].filter(([, c]) => c > 0).map(([name, count], i) => ({ slot: i, name, count }));
        const placed = placeStacks(stacks, planChests(this.storeRecords()).filter((c) => !isShulkerBox(c.kind) && !tried.has(c.key)), this.d.position());
        if (placed.size === 0) break;
        for (const [key, idx] of placed) {
          tried.add(key);
          if (!(await put(key, new Map(idx.map((i) => [stacks[i]!.name, stacks[i]!.count] as const))))) return finish('interrupted');
        }
      }
      const stuck = [...rest].filter(([, c]) => c > 0);
      if (stuck.length) {
        rep.carried = stuck.map(([name, count]) => ({ name, count }));
        return finish('no_room');
      }
    }
    return finish();
  }

  /** decision 0166: a chest's name from its key (`chest 1 2 3 (ores)`). */
  private nameOf(key: string): string {
    const [x, y, z] = key.split(',').map(Number);
    const r = this.d.memory().get({ x: x!, y: y!, z: z! });
    return r ? chestName(r) : key.replace(/,/g, ' ');
  }

  /**
   * decision 0166: `items` (counts by name) out of the inventory into the chest `key`: the slots in `prefer` first (where a
   * take put them), then the main inventory before the hotbar; the chest's memory read again. What went in, by name.
   */
  private async putItems(key: string, items: ReadonlyMap<string, number>, prefer: readonly number[], cancelled: () => boolean): Promise<{ moved: Map<string, number>; to: string; requests: number } | 'interrupted'> {
    const c = planChests(this.records()).find((x) => x.key === key);
    const out = { moved: new Map<string, number>(), to: key.replace(/,/g, ' '), requests: 0 };
    if (!c) return out;
    const v = await this.visit(c.pos, c.kind, cancelled);
    if (!v.ok) {
      if (v.reason === 'interrupted') return 'interrupted';
      this.log.info(`chests sort: ${c.kind} ${fmtPos(c.pos)}: ${v.reason}`);
      return out;
    }
    try {
      const inv = this.d.inventory.slots;
      const order = [...new Set([...prefer, ...Array.from({ length: 27 }, (_, i) => i + 9), ...Array.from({ length: 9 }, (_, i) => i)])];
      const moves: { slot: number; count: number; name: string }[] = [];
      for (const [name, want] of items) {
        let left = want;
        for (const slot of order) {
          if (left <= 0) break;
          const st = inv[slot];
          if (st?.name !== name || st.count <= 0 || moves.some((m) => m.slot === slot)) continue;
          const n = Math.min(left, st.count);
          moves.push({ slot, count: n, name });
          left -= n;
        }
      }
      if (moves.length) {
        const r = await this.d.skills.depositSlots(v.view, moves);
        out.requests = r.requests;
        for (const [name, count] of Object.entries(r.moved)) if (count > 0) out.moved.set(name, count);
      }
      out.to = chestName(this.remember(c.pos, v.record.kind, v.view));
    } finally {
      await this.d.skills.closeContainer(v.view);
    }
    return out;
  }

  /**
   * Track K2/K3: the chests at home are in reach; `why` says why not. Track RF23: the home area's rule (area), the one
   * every home chore starts by.
   */
  inReach(): { inReach: boolean; why?: string } {
    const a = this.area();
    return a.inside ? { inReach: true } : { inReach: false, ...(a.why ? { why: a.why } : {}) };
  }

  /**
   * Track RF23, docs/dev/home.md "The home area": the body counts as home here (home/reach.ts homeArea: the home point's
   * reach, and the known home containers' and the anvil by home's), or within AT_HOME of home.
   */
  area(): HomeAreaLook {
    const h = this.d.home();
    const p = this.d.position();
    if (this.atHome() && h && p) return { inside: true, across: hdist({ x: h.x + 0.5, y: h.y, z: h.z + 0.5 }, p) };
    const anvil = this.d.anvil?.();
    const spots: Vec3[] = this.records().map((r) => ({ x: r.x, y: r.y, z: r.z }));
    if (anvil) spots.push(anvil);
    return homeArea(h, p, this.radius(), spots);
  }

  /**
   * Track K3 (ADR 0096 decision 12, docs/home.md "Room for a take"): a take at home needs `need` more free slots: unload
   * that many stacks first by the unloader's rules (unloader.ts roomChoice: loot only, never what the plan keeps, never a
   * carried box, never the take's own item), one chest trip per target chest. Runs inside the withdrawal's serial lock.
   */
  private async roomFor(need: number, protect: readonly string[], rep: WithdrawReport, cancelled: () => boolean): Promise<'interrupted' | undefined> {
    const room = (rep.room ??= { need: 0, unloaded: 0, moved: [] });
    room.need = Math.max(room.need, need);
    delete room.why;
    const held = this.d.held?.();
    if (held !== undefined) {
      room.why = `held: ${held}`;
      this.log.info(`withdraw: no room for ${stacksText(need)}: nothing unloaded (${room.why})`);
      return undefined;
    }
    const reach = this.inReach();
    if (!reach.inReach) {
      room.why = `not at home: ${reach.why ?? 'out of reach'}`;
      this.log.info(`withdraw: no room for ${stacksText(need)}: nothing unloaded (${room.why})`);
      return undefined;
    }
    const kept = this.d.keep?.() ?? []; // Track B6: a running build's items stay
    const choice = roomChoice(this.slots(), this.plan(false, undefined, { on: false }), need, { protect: kept.length ? [...protect, ...kept] : protect });
    if (choice.slots.length === 0) {
      room.why = 'nothing to unload (what I carry is kept, or no chest has room for it)';
      this.log.info(`withdraw: no room for ${stacksText(need)}: ${room.why}`);
      return undefined;
    }
    this.log.info(`withdraw: no room for ${stacksText(need)}: unloading ${choice.slots.length} first${choice.short > 0 ? ` (${choice.short} short: the rest is kept or fits no chest)` : ''}`);
    const t0 = this.now();
    const free0 = this.boxes.freeSlots().length;
    const ur: UnloadReport = { ok: true, moved: [], kept: [], left: [], boxes: 0, emptied: 0, chests: 0, requests: 0, shared: 0, ms: 0 };
    const only = new Set(choice.slots);
    const keys = [...new Set(choice.moves.map((m) => m.to))];
    for (const key of keys) {
      if (cancelled()) return 'interrupted';
      const target = planChests(this.records()).find((c) => c.key === key);
      if (!target) continue;
      const r = await this.depositAt(target.pos, ur, cancelled, false, undefined, undefined, false, only);
      if (r === 'interrupted') return 'interrupted';
      if (r !== 'ok') this.log.info(`withdraw: making room at ${target.kind} ${fmtPos(target.pos)}: ${r}`);
    }
    rep.chests += ur.chests;
    rep.requests += ur.requests;
    room.moved.push(...ur.moved);
    const freed = Math.max(0, this.boxes.freeSlots().length - free0);
    room.unloaded += freed;
    if (freed < need) room.why = `${need - freed} slot${need - freed === 1 ? '' : 's'} short (${choice.short > 0 ? 'the rest is kept or fits no chest' : 'a chest took less'})`;
    this.log.info(`withdraw: made room: unloaded ${stacksText(freed)}${ur.moved.length ? ` (${movedText(ur.moved)})` : ''} into ${ur.chests} container${ur.chests === 1 ? '' : 's'} in ${((this.now() - t0) / 1000).toFixed(1)} s; ${this.boxes.freeSlots().length} free`);
    return undefined;
  }

  /** Track AS: matching items in the inventory (slots 0..35). */
  carried(item: BringItem): number {
    let n = 0;
    // Track AV: the bot_loot boxes and the fireworks box do not count as carried boxes (Track F23: nor a box that holds items)
    const kept = notCarriedBoxSlots(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.());
    this.d.inventory.slots.slice(0, 36).forEach((s, i) => {
      if (s && s.count > 0 && !kept.has(i) && bringMatches(item, s.name)) n += s.count;
    });
    return n;
  }

  private async doWithdraw(cancelled: () => boolean, req: WithdrawRequest): Promise<WithdrawReport> {
    const t0 = this.now();
    const rep: WithdrawReport = { ok: false, taken: {}, from: [], boxes: [], carried: 0, chests: 0, requests: 0, ms: 0 };
    const finish = (reason?: string): WithdrawReport => {
      rep.ok = reason === undefined;
      if (reason) rep.reason = reason;
      rep.carried = this.carried(req.item);
      rep.ms = this.now() - t0;
      const took = Object.entries(rep.taken).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing';
      this.log.info(`bring: withdraw ${rep.ok ? 'done' : `ended (${reason})`}: took ${took}${rep.boxes.length ? ` (${rep.boxes.length} full shulker boxes)` : ''} from ${plural(rep.from.length, 'container')} in ${plural(rep.chests, 'trip')}; carrying ${rep.carried} (${(rep.ms / 1000).toFixed(1)} s)`);
      return rep;
    };
    if (!this.d.home()) return finish('no_home');
    // Track BJ: an earlier extract's box (or one left standing / on the ground) goes back first
    if (this.debts.length > 0 || this.boxes.pending) {
      if ((await this.settleDebts(rep, cancelled)) === 'interrupted') return finish('interrupted');
    }
    const failed = new Set<string>();
    let boxItems = 0;
    let roomTries = 0;
    // Track BK2: with a choice read at the chest (`pick`), a chest whose loose stacks gave none this withdrawal still holds
    // them in the memory (the pick refused them, the memory keeps no wear): the plan leaves them out, so the next chest is
    // asked (RC20: the nearest chest's worn bow ended a take of one that is not worn there, 49 plain bows in the others)
    // (Track EV1: `pick.skip`, containers this take never touches: a machine's chest, the vault's rule)
    const skip = req.pick?.skip;
    const loose = (r: ChestRecord): ChestRecord => (req.pick?.looseOnly ? { ...r, inBoxes: {}, boxList: [] } : r);
    const all = (): ChestRecord[] => (skip ? this.records().filter((r) => !skip(r)) : this.records()).map(loose);
    const records = (): ChestRecord[] => {
      if (!req.pick?.accept || failed.size === 0) return all();
      return all().map((r) => (failed.has(`${chestKey(r)}:loose`) ? { ...r, contents: Object.fromEntries(Object.entries(r.contents).filter(([k]) => !bringMatches(req.item, k))) } : r));
    };
    // (Track RF21, F4: the choice's chest rank, the best bow's chest first)
    const choice = req.pick;
    const chestRank = choice?.chest ? (r: ChestRecord): number => choice.chest!(r) : undefined;
    for (let round = 0; round < 24; round++) {
      if (cancelled()) return finish('interrupted');
      const plan = planBring(records(), req.item, req.want, this.carried(req.item) + boxItems, this.d.position(), chestRank, req.extract === true);
      if (plan.need <= 0) break;
      const mode = (x: { box: boolean; extract?: true }): 'extract' | 'box' | 'loose' => (x.extract ? 'extract' : x.box ? 'box' : 'loose');
      const next = plan.sources.find((x) => !failed.has(`${x.key}:${mode(x)}`));
      if (!next) break;
      const tag = `${next.key}:${mode(next)}`;
      // Track K3: no free slot for this take (and the spare the job needs after it): make room at home first
      const slotsNeeded = (): number => slotsForTake(this.d.inventory.slots, req.item.boxes ? ['shulker_box'] : req.item.names, Math.min(plan.need, next.take), { mode: mode(next), spare: req.spare ?? 0, ...(next.boxes !== undefined ? { boxes: next.boxes } : {}) });
      const short = slotsNeeded() - this.boxes.freeSlots().length;
      if (short > 0 && roomTries < MAX_ROOM_TRIES) {
        roomTries++;
        if ((await this.roomFor(short, req.item.boxes ? [] : req.item.names, rep, cancelled)) === 'interrupted') return finish('interrupted');
      }
      const v = await this.visit(next.pos, next.kind, cancelled);
      if (!v.ok) {
        if (v.reason === 'interrupted') return finish('interrupted');
        this.log.info(`bring: ${next.kind} at ${fmtPos(next.pos)}: ${v.reason}`);
        // Track RF59 (Realm check 55): the walk never left the bot's cell: shut in; no other chest is walked to and the take
        // ends with the words (`!get oak_log 4` from a pocket said `the chests at home gave none (no chest with oak log reached)`)
        if (v.shut) {
          const me = this.d.position();
          const at = me ? { x: Math.floor(me.x), y: Math.floor(me.y), z: Math.floor(me.z) } : { ...next.pos };
          rep.shutIn = { at, places: v.shut, ...(v.shutDoor ? { door: v.shutDoor } : {}) };
          return finish(shutWords(at, v.shut, v.shutDoor));
        }
        failed.add(tag);
        continue;
      }
      rep.chests++;
      let got = 0;
      let full = false;
      let extractSlot: number | undefined; // Track BJ: the box taken out for an extract (the chest is closed first)
      let extractBox: { name: string; inside: number } | undefined;
      try {
        let left = plan.need;
        const used = (i: number): number => shulkerSlotsUsed(this.d.inventory.rawItem?.(v.view.id, i));
        const half = halfBox(req.item);
        // Track BJ: what each box of the window holds of the item and in all (a bot_loot box is never taken out of)
        const boxInfo = v.view.slots.map((st, i) => {
          if (!st || !isShulkerBox(st.name)) return { inside: 0, total: 0, named: false };
          const raw = this.d.inventory.rawItem?.(v.view.id, i);
          const c = shulkerContents(raw);
          return { inside: countOf(req.item, c), total: Object.values(c).reduce((a, x) => a + x, 0), named: isKeptBox(st.name, raw, this.keepName()) };
        });
        const wholeBox = async (i: number): Promise<void> => {
          const inside = boxInfo[i]!.inside;
          const boxName = v.view.slots[i]!.name;
          const t = await this.d.skills.take(v.view, i, 1);
          if (t.moved > 0) {
            rep.requests++;
            rep.taken[boxName] = (rep.taken[boxName] ?? 0) + 1;
            rep.boxes.push({ name: boxName, items: inside, from: chestName(v.record) });
            boxItems += inside;
            left -= inside;
            got += inside;
          }
          if (!t.ok) full = t.reason === 'inventory_full';
        };
        const extractable = boxInfo.map((b) => (b.named ? 0 : b.inside));
        const pick = next.extract ? extractChoice(extractable, left) : undefined;
        if (pick !== undefined && wholeOk(boxInfo[pick]!.inside, boxInfo[pick]!.total, left, half, req.extract === true)) {
          // the box would be emptied (nothing but the item, no more than needed): it comes whole (no empty box goes back)
          await wholeBox(pick);
        } else if (next.extract) {
          // Track BJ: one box out (into the hotbar: the place takes it), the items come out of it next to the bot
          const inside = extractable;
          const i = pick;
          if (i !== undefined && this.boxes.freeSlots().length >= 3) {
            await this.freeHotbarSlot();
            extractBox = { name: v.view.slots[i]!.name, inside: inside[i]! };
            const t = await this.d.skills.take(v.view, i, 1, [8, 7, 6, 5, 4, 3, 2, 1, 0]);
            if (t.moved > 0) rep.requests++;
            if (t.ok && t.to !== undefined) extractSlot = await this.hotbarWhileOpen(t.to);
          } else if (i !== undefined) full = true;
        } else if (!next.box) {
          // loose stacks: the preferred name first; shulker boxes asked for: the empty ones first
          const rank = (name: string): number => {
            const k = req.item.names.indexOf(name);
            return k < 0 ? req.item.names.length : k;
          };
          const pick = req.pick; // Track K4: the stacks read at the chest (an elytra's uses)
          const slots = v.view.slots
            .map((st, i) => ({ st, i }))
            .filter((x) => !!x.st && x.st.count > 0 && bringMatches(req.item, x.st.name) && (pick?.accept?.(x.st) ?? true))
            .sort((a, b) => rank(a.st!.name) - rank(b.st!.name) || (pick?.rank ? pick.rank(b.st!) - pick.rank(a.st!) : 0) || (req.item.boxes ? used(a.i) - used(b.i) : 0) || a.i - b.i);
          for (const { st, i } of slots) {
            if (left <= 0 || cancelled()) break;
            const itemName = st!.name;
            const t = await this.d.skills.take(v.view, i, Math.min(left, st!.count));
            if (t.moved > 0) {
              rep.requests++;
              rep.taken[itemName] = (rep.taken[itemName] ?? 0) + t.moved;
              left -= t.moved;
              got += t.moved;
            }
            if (!t.ok || t.reason === 'inventory_full') {
              full = t.reason === 'inventory_full';
              break;
            }
          }
        } else {
          // whole boxes holding the item, the fullest first (Track BJ: the plan's rule, bring.ts wholeOk: mostly full of it
          // for a big need, or nothing but the item and no more than needed; a mixed box with a few of it is taken out of)
          const order = boxInfo
            .map((b, i) => ({ i, ...b }))
            .filter((x) => x.inside > 0)
            .sort((a, b) => b.inside - a.inside || a.i - b.i);
          for (const { i, inside, total } of order) {
            if (left <= 0 || cancelled() || full) break;
            if (!wholeOk(inside, total, left, half, req.extract === true)) continue;
            await wholeBox(i);
          }
        }
        // the memory follows at once (counts down; a box taken out leaves the box counts)
        const after = this.remember(next.pos, v.record.kind, v.view);
        if (got > 0 && !rep.from.includes(chestName(after))) rep.from.push(chestName(after));
      } finally {
        await this.d.skills.closeContainer(v.view);
      }
      if (extractSlot !== undefined) {
        const e = await this.extractFrom(extractSlot, next, req.item, plan.need, extractBox!, rep, cancelled);
        got += e.got;
        boxItems += e.whole ?? 0;
        if (e.reason === 'interrupted') return finish('interrupted');
        if (e.reason) this.log.info(`bring: taking ${req.item.word} out of a box from ${chestName(v.record)}: ${e.reason}`);
        if (e.got === 0 && this.boxes.freeSlots().length < 3) full = true;
      }
      if (cancelled()) return finish('interrupted');
      if (full) {
        // Track K3: the take ran out of room (the estimate before it was short): make room once more and go on
        const rest = Math.max(0, req.want - this.carried(req.item) - boxItems);
        if (rest <= 0) continue;
        if (roomTries >= MAX_ROOM_TRIES) return finish('inventory_full');
        roomTries++;
        const before = rep.room?.unloaded ?? 0;
        const need = Math.max(1, slotsForTake(this.d.inventory.slots, req.item.boxes ? ['shulker_box'] : req.item.names, rest, { mode: mode(next), spare: req.spare ?? 0 }) - this.boxes.freeSlots().length);
        if ((await this.roomFor(need, req.item.boxes ? [] : req.item.names, rep, cancelled)) === 'interrupted') return finish('interrupted');
        if ((rep.room?.unloaded ?? 0) <= before) return finish('inventory_full');
        continue;
      }
      if (got === 0) failed.add(tag); // it held less than remembered: the refreshed memory sends the next round elsewhere
    }
    return finish();
  }

  /**
   * Track BJ (decision 0052): the box of inventory slot `slot`, just taken out of the chest at `from`: placed next to the
   * bot, `want` of the item taken out of it (two inventory slots kept free, see emptyBox), broken, picked up and put
   * back into that chest. What was taken, and why it stopped short (a box not put back is carried: the reply says so).
   */
  private async extractFrom(slot: number, from: { key: string; pos: Vec3; kind: string }, item: BringItem, want: number, box: { name: string; inside: number }, rep: WithdrawReport, cancelled: () => boolean): Promise<{ got: number; whole?: number; reason?: string }> {
    const byName = (): Record<string, number> => {
      const m: Record<string, number> = {};
      for (const s of this.d.inventory.slots.slice(0, 36)) if (s && s.count > 0 && bringMatches(item, s.name)) m[s.name] = (m[s.name] ?? 0) + s.count;
      return m;
    };
    const before = byName();
    const contents = { ...shulkerContents(this.d.inventory.rawItem?.(0, slot)) };
    const out: { slot?: number } = {};
    const r = await this.boxes.takeOut(slot, rep, cancelled, { item: (n) => bringMatches(item, n), want }, out);
    let got = 0;
    for (const [k, v] of Object.entries(byName())) {
      const n = v - (before[k] ?? 0);
      if (n <= 0) continue;
      rep.taken[k] = (rep.taken[k] ?? 0) + n;
      got += n;
      // what the box holds now (the debt below finds it by that)
      const left = (contents[k] ?? 0) - n;
      if (left > 0) contents[k] = left;
      else delete contents[k];
    }
    const name = chestName(this.d.memory().get(from.pos) ?? unreadRecord(from.pos, from.kind));
    if (got > 0 && !rep.from.includes(name)) rep.from.push(name);
    // nothing came out and the box is carried as it was (no free cell, the place failed, it did not open): it comes whole
    if (got === 0 && r !== 'interrupted' && out.slot !== undefined) {
      rep.taken[box.name] = (rep.taken[box.name] ?? 0) + 1;
      rep.boxes.push({ name: box.name, items: box.inside, from: name });
      if (!rep.from.includes(name)) rep.from.push(name);
      this.log.info(`bring: taking ${item.word} out of a shulker box from ${name}: ${r}; the box comes whole`);
      return { got: box.inside, whole: box.inside };
    }
    const line = { items: got, from: name, back: false };
    (rep.extracted ??= []).push(line);
    // the box goes back into its chest: at once, else (interrupted, not stored, left on the ground) as a debt the next
    // withdrawal or unload settles first (never filed elsewhere by an unload)
    const debt = (at: number | undefined): void => {
      // the box's own NBT when it is carried (the arithmetic only for one on the ground)
      const c = at !== undefined && isShulkerBox(this.d.inventory.slots[at]?.name ?? '') ? shulkerContents(this.d.inventory.rawItem?.(0, at)) : contents;
      this.debts.push({ chest: from.key, item: `shulker box (${item.word})`, loose: 0, box: at, contents: { ...c } });
    };
    if (r === 'interrupted' || out.slot === undefined) {
      debt(out.slot);
      this.log.info(`bring: took ${got} ${item.word} out of a shulker box from ${name}; the box goes back later (${r})`);
      return { got, reason: r === 'interrupted' ? r : `the box goes back later: ${r}` };
    }
    const back = await this.storeBox(from.pos, from.kind, out.slot, cancelled, rep);
    line.back = typeof back !== 'string';
    this.log.info(`bring: took ${got} ${item.word} out of a shulker box from ${name}; the box ${typeof back !== 'string' ? 'went back' : `goes back later (${back})`}`);
    if (typeof back === 'string') {
      debt(out.slot);
      return { got, reason: back === 'interrupted' ? back : `the box goes back later: ${back}` };
    }
    return { got, ...(r.startsWith('emptied') ? {} : { reason: r }) };
  }

  /** Track AN: remember that the bot cannot get to the container at p (kept until a read or `!chests clear`). */
  private markUnreachable(p: Vec3, kind: string, reason: string, rep: ScanReport, from?: Vec3, shut?: number): void {
    const mem = this.d.memory();
    const rec = reachableAgain(mem.get(p) ?? unreadRecord(p, kind));
    const at = from ? { unreachableFrom: { x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) } } : {}; // (Track RF56)
    mem.set({ ...rec, unreachable: reason, unreachableAt: this.now(), ...at, ...(from && shut ? { unreachableShut: shut } : {}) }); // (Track RF58)
    rep.unreachable!.push({ p: { x: p.x, y: p.y, z: p.z }, kind: rec.kind, reason, ...(at.unreachableFrom ? { from: at.unreachableFrom } : {}) });
  }

  /**
   * Track RF54: the found chests a found chest's block entity pairs with it (chestPairOf), as kept half -> other half: the
   * kept one is the half read before (its record), else the one nearer home (found is nearest first).
   */
  private pairHalves(found: readonly FoundContainer[]): Map<string, FoundContainer> {
    const out = new Map<string, FoundContainer>();
    if (!this.d.blockEntityAt) return out;
    const mem = this.d.memory();
    const byKey = new Map(found.map((f) => [chestKey(f.p), f]));
    const taken = new Set<string>();
    for (const f of found) {
      if (taken.has(chestKey(f.p))) continue;
      const q = chestPairOf((p) => this.d.blockEntityAt!(p), (p) => this.d.world.blockAt(p), f.p, f.kind);
      const g = q ? byKey.get(chestKey(q)) : undefined;
      if (!g || taken.has(chestKey(g.p))) continue;
      const read = (x: FoundContainer): boolean => (mem.get(x.p)?.readAt ?? 0) > 0;
      const [keep, half] = read(g) && !read(f) ? [g, f] : [f, g];
      out.set(chestKey(keep.p), half);
      taken.add(chestKey(f.p));
      taken.add(chestKey(g.p));
    }
    return out;
  }

  private async doScan(cancelled: () => boolean, opts: ScanOptions): Promise<ScanReport> {
    const t0 = this.now();
    const r0 = this.requests();
    const rep: ScanReport = { ok: false, found: 0, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 0, radius: this.radius(), unreachable: [], pending: [] };
    let foundKeys: string[] = [];
    let reachKeys: string[] | undefined;
    /** Track RF54: the halves of double chests a found chest's block entity pairs with it (pairHalves): never one alone. */
    let halfKeys = new Set<string>();
    const finish = (reason?: string): ScanReport => {
      // a double chest is one container: its other half (a known partner) is not counted
      const halves = partnerKeys(this.d.memory().all());
      for (const k of halfKeys) halves.add(k); // (Track RF54: the halves the block entities pair)
      if (foundKeys.length) rep.found = foundKeys.filter((k) => !halves.has(k)).length;
      if (reachKeys) rep.reachable = reachKeys.filter((k) => !halves.has(k)).length;
      rep.ok = reason === undefined;
      if (reason) rep.reason = reason;
      rep.requests = this.requests() - r0;
      rep.ms = this.now() - t0;
      this.lastScan = rep;
      const probed = rep.walk !== undefined ? `, ${rep.reachable} reachable within ${rep.walk} path blocks (${rep.probes} probes in ${((rep.probeMs ?? 0) / 1000).toFixed(1)} s)` : '';
      this.log.info(
        `chests: scan ${rep.ok ? 'done' : `ended (${reason})`}: ${rep.found} found${probed}, ${rep.read.length} read, ${rep.pending!.length} pending, ${rep.unreachable!.length} unreachable, ${rep.fresh} fresh, ${rep.forgotten} forgotten, ${rep.failed.length} failed in ${(rep.ms / 1000).toFixed(1)} s`,
      );
      return rep;
    };
    const home = this.d.home();
    if (!home) return finish('no_home');
    if (cancelled()) return finish('interrupted');
    // Track B16 (decision 0145): a drop ends the scan; nothing it probed or visited across it counts
    const s0 = this.d.session?.();
    const lost = (): boolean => s0 !== undefined && this.d.session!() !== s0;
    const radius = rep.radius!;
    const mem = this.d.memory();
    const inBuild = this.inBuild();
    const found = findContainers(this.d.world, home, radius).filter((f) => !inBuild?.(f.p)); // Track B15: not a build's
    rep.found = found.length;
    foundKeys = found.map((f) => chestKey(f.p));
    const at = new Set(foundKeys);
    // forget remembered containers whose (loaded) block is no container any more
    for (const r of mem.near(centre(home), radius + 1)) {
      if (at.has(chestKey(r))) continue;
      const b = this.d.world.blockAt(r);
      if (b && b.name !== 'unknown' && !isHomeContainer(b.name)) {
        mem.delete(r);
        rep.forgotten++;
      }
    }
    // Track RF54 (Realm check 50): a double chest's halves by the block entities' pair: one container, read through one
    // half; the other is no container of its own (any record of its own is dropped: unread and unreachable, or a read of
    // the same window). On the Realm about 70 of the 92 `unreachable` of 182 (71 stood behind a double chest) were the
    // back halves of a storage wall two chests deep.
    const twins = this.pairHalves(found);
    halfKeys = new Set([...twins.values()].map((h) => chestKey(h.p)));
    for (const h of twins.values()) if (mem.get(h.p)) mem.delete(h.p); // (its contents are its twin's: never counted twice)
    let partners = partnerKeys(mem.all());
    for (const f of found) if (!mem.get(f.p) && !partners.has(chestKey(f.p)) && !halfKeys.has(chestKey(f.p))) mem.set(unreadRecord(f.p, f.kind));
    const now = this.now();
    const wanted = opts.only ? new Set(opts.only.map(chestKey)) : undefined;
    // Track RF56: where this scan's probes start (the bot at home, else home): a mark made elsewhere is probed again
    const pos0 = this.d.position();
    const start0 = pos0 && this.atHome() ? pos0 : { x: Math.floor(home.x) + 0.5, y: home.y, z: Math.floor(home.z) + 0.5 };
    rep.at = { x: Math.floor(start0.x), y: Math.floor(start0.y), z: Math.floor(start0.z) }; // (Track RF59: the lines name the places nearest it)
    /** Track RF58: the marks kept for their hour that were made from another cell, by that cell (a sample is probed). */
    const kept = new Map<string, FoundContainer[]>();
    const todo = found.filter((f) => {
      if (halfKeys.has(chestKey(f.p))) return false; // (Track RF54: its twin stands for both)
      if (wanted && !wanted.has(chestKey(f.p)) && !(twins.has(chestKey(f.p)) && wanted.has(chestKey(twins.get(chestKey(f.p))!.p)))) return false;
      if (partners.has(chestKey(f.p))) return false; // the other half of a remembered double chest
      const rec = mem.get(f.p);
      if (!opts.force && rec && rec.readAt > 0 && now - rec.readAt < (opts.session ? SESSION_FRESH_MS : READ_FRESH_MS) && !rec.unreachable) {
        rep.fresh++;
        return false;
      }
      if (!opts.retry && rec?.unreachable && now - (rec.unreachableAt ?? 0) < UNREACHABLE_RETRY_MS && !markedAway(rec, start0)) {
        rep.unreachable!.push({ p: f.p, kind: rec.kind, reason: rec.unreachable, ...(rec.unreachableFrom ? { from: rec.unreachableFrom } : {}) });
        if (markedElsewhere(rec, start0)) {
          const k = chestKey(rec.unreachableFrom!);
          kept.set(k, [...(kept.get(k) ?? []), f]);
        }
        return false;
      }
      if (rec?.unreachable && markedAway(rec, start0)) rep.reprobed = (rep.reprobed ?? 0) + 1;
      return true;
    });
    /** Track RF56: containers no walk from where the bot stands reaches and one from home does (offHome). */
    const homeOnly = new Set<string>();
    // Track AN: walking distance. Probe every candidate first (plans only), then read the nearest ones.
    const walk = this.walkLimit();
    let reach: { f: (typeof todo)[number]; blocks: number }[] = todo.map((f) => ({ f, blocks: 0 }));
    if (walk > 0 && this.d.probe && (todo.length > 0 || kept.size > 0)) { // (Track RF58: and the kept marks' samples)
      const pos = this.d.position();
      const homeFrom = { x: Math.floor(home.x) + 0.5, y: home.y, z: Math.floor(home.z) + 0.5 };
      const fromBot = !!pos && this.atHome();
      // (Track B16: a probe from home again only when the bot stands off home's block)
      const offHome = fromBot && (Math.floor(pos.x) !== Math.floor(home.x) || Math.floor(pos.z) !== Math.floor(home.z) || Math.abs(pos.y - home.y) > 1);
      const from = fromBot ? pos : homeFrom;
      const p0 = this.now();
      const out: typeof reach = [];
      let probes = 0;
      let blind = false;
      // Track RF60 (Realm check 56): the body's own start judged first: with the body out of the home area the probes start
      // from home while every walk starts from the body. On the Realm from a closed 7x7x2 room 4 below the demo home the
      // probes said `17 within 32 path blocks` and the scan walked to all 19 (15.6 s), each walk an exhaustive search of
      // the room's 49 places. A probe from the body that finds it shut in (nav/shut.ts) ends the scan before any walk.
      const shutExit = (sh: number): ScanReport => {
        const cell = { x: Math.floor(pos!.x), y: Math.floor(pos!.y), z: Math.floor(pos!.z) };
        const door = this.d.shutDoor?.(cell); // (Track RF61: an iron door that opens only from outside said as the goto says it)
        rep.shutIn = { at: cell, places: sh, ...(door ? { door } : {}) };
        for (const f of todo) rep.pending?.push({ ...f.p });
        rep.probes = probes;
        rep.probeMs = this.now() - p0;
        this.log.info(`chests: ${shutWords(cell, sh, door)} (probed from where I stand): ${plural(todo.length, 'container')} left for a scan from elsewhere, none marked by this scan${rep.unreachable!.length ? ` (${rep.unreachable!.length} kept from earlier)` : ''}`);
        return finish();
      };
      // (only with the body away from home's block: at home the probes from home are the body's)
      if (pos && !fromBot && todo.length > 0 && (Math.hypot(pos.x - homeFrom.x, pos.z - homeFrom.z) > 2 || Math.abs(pos.y - homeFrom.y) > 1)) {
        const byBody = (f: FoundContainer): number => Math.hypot(f.p.x + 0.5 - pos.x, f.p.z + 0.5 - pos.z);
        const first = [...todo].sort((a, b) => byBody(a) - byBody(b))[0]!;
        const rb = await this.d.probe(chestGoal(first.p), pos);
        if (lost()) return finish('connection lost');
        probes++;
        const sh = probeShut(rb);
        if (sh !== undefined) return shutExit(sh);
      }
      // Track RF58 (Realm check 54): the marks made from one cell, within MARK_MOVED of here and in their hour: the nearest
      // of them probed from here, and when a way reaches it now, every mark made from that cell is probed again (the body
      // walks where the marking walk could not). On the Realm a resume 2.5 blocks from the closed pocket the fetch had
      // marked 17 home chests from kept all 17 (`2 marked unreachable from elsewhere probed again`).
      for (const [cell, group] of kept) {
        if (cancelled()) return finish('interrupted');
        const near = [...group].sort((a, b) => Math.hypot(a.p.x - from.x, a.p.z - from.z) - Math.hypot(b.p.x - from.x, b.p.z - from.z))[0]!;
        const r = await this.d.probe(chestGoal(near.p), from);
        if (lost()) return finish('connection lost');
        probes++;
        if (!r || !verdict(r, walk).ok) continue;
        const keys = new Set(group.map((g) => chestKey(g.p)));
        rep.unreachable = rep.unreachable!.filter((u) => !keys.has(chestKey(u.p)));
        todo.push(...group);
        rep.reprobed = (rep.reprobed ?? 0) + group.length;
        this.log.info(`chests: the ${plural(group.length, 'container')} marked unreachable from ${cell.replace(/,/g, ' ')} probed again: a way from here reaches ${fmtPos(near.p)}`);
      }
      for (const f of todo) {
        if (cancelled()) return finish('interrupted');
        const r = await this.d.probe(chestGoal(f.p), from);
        if (lost()) return finish('connection lost'); // Track B16
        const st0 = standOf(r);
        if (st0) this.stands.set(chestKey(f.p), st0);
        if (!r) {
          blind = true; // no standable start: nothing to say about any container
          break;
        }
        probes++;
        let v = verdict(r, walk);
        let vFrom = from;
        let vShut = probeShut(r); // (Track RF58: the probe's start shut in)
        // Track B16 (decision 0145): the walk limit is a home's (homeChestWalk from home): a container past it from where
        // the bot stands now (beside home, at the far end of a row of chests) is probed again from home, and only a
        // container no path from home reaches within it is unreachable. On the Realm a start's scan from where the chore had
        // left the bot marked the chest of the build's red boxes `unreachable: path 33 blocks` (homeChestWalk 32), its
        // fresh record left out of the bill (`cannot get 6 red_shulker_box`); from beside the chests it started at once.
        if (!v.ok && offHome) {
          const r2 = await this.d.probe(chestGoal(f.p), homeFrom);
          if (lost()) return finish('connection lost');
          probes++;
          const v2 = r2 ? verdict(r2, walk) : undefined;
          if (v2) {
            v = v2; // (unreachable says the path from home)
            vFrom = homeFrom;
            vShut = probeShut(r2);
            if (v2.ok) homeOnly.add(chestKey(f.p));
          }
          const st2 = v2?.ok ? standOf(r2) : undefined;
          if (st2 && !st0) this.stands.set(chestKey(f.p), st2);
        }
        // Track RF54: a double chest is read through either half: the other half when no way reaches this one
        let via = f;
        const twin = twins.get(chestKey(f.p));
        if (!v.ok && twin) {
          const r3 = await this.d.probe(chestGoal(twin.p), from);
          if (lost()) return finish('connection lost');
          probes++;
          const v3 = r3 ? verdict(r3, walk) : undefined;
          if (v3?.ok) {
            v = v3;
            via = twin;
            const st3 = standOf(r3);
            if (st3) this.stands.set(chestKey(twin.p), st3);
            halfKeys.delete(chestKey(twin.p));
            halfKeys.add(chestKey(f.p));
            mem.delete(f.p);
            if (!mem.get(twin.p)) mem.set(unreadRecord(twin.p, twin.kind)); // (read through this half from now on)
          }
        }
        if (!v.ok) {
          this.markUnreachable(f.p, f.kind, v.reason, rep, vFrom, vShut);
          continue;
        }
        const rec = mem.get(via.p);
        if (rec?.unreachable) mem.set(reachableAgain(rec));
        out.push({ f: via, blocks: v.blocks });
      }
      rep.probes = probes;
      rep.probeMs = this.now() - p0;
      if (blind) {
        this.log.info(`chests: no standable start at ${fmtPos({ x: Math.floor(from.x), y: Math.floor(from.y), z: Math.floor(from.z) })} for the probes: radius only`);
      } else {
        rep.walk = walk;
        rep.reachable = out.length;
        reachKeys = out.map((x) => chestKey(x.f.p));
        reach = out.sort((a, b) => a.blocks - b.blocks);
        if (opts.probeOnly) {
          // Track RF59: a plan proved the way: the mark is cleared (above) and the last read stands; no walk, no read
          const read = reach.filter((x) => (mem.get(x.f.p)?.readAt ?? 0) > 0);
          rep.cleared = read.length;
          reach = reach.filter((x) => !read.includes(x));
        }
        this.log.info(`chests: probed ${plural(probes, 'container')} in ${((rep.probeMs ?? 0) / 1000).toFixed(1)} s (${probes ? ((rep.probeMs ?? 0) / probes).toFixed(1) : 0} ms each): ${out.length} within ${walk} path blocks, ${rep.unreachable!.length} unreachable`);
      }
    }
    // (Track RF59: plans only, and no plan judged them (no probes, no standable start): nothing walked to)
    if (opts.probeOnly && rep.cleared === undefined) reach = [];
    // the nearest MAX_READS_PER_SCAN by path length (straight line without probes), visited nearest-neighbour
    const take = reach.slice(0, MAX_READS_PER_SCAN).map((x) => x.f);
    const blocksOf = new Map(reach.map((x) => [chestKey(x.f.p), x.blocks]));
    rep.pending = reach.slice(MAX_READS_PER_SCAN).map((x) => ({ ...x.f.p }));
    // Visit order: at every step the walking-aware cost (height, path-length band from home: another room)
    // shortlists the NEXT_PROBES nearest remaining containers, a probe plan from where the bot stands measures
    // each one's real path, and the shortest path wins (a wall or a floor between two "close" chests no longer
    // fools the order). Without a probe, the cheap cost alone decides.
    const remaining = [...take];
    let here = this.d.position() ?? centre(home);
    while (remaining.length > 0) {
      if (cancelled()) return finish('interrupted');
      // the other half of a double chest read in this scan
      partners = partnerKeys(mem.all());
      const ranked = visitOrderBanded(remaining.filter((f) => !partners.has(chestKey(f.p))), here, (f) => blocksOf.get(chestKey(f.p)) ?? 0);
      if (ranked.length === 0) break;
      let f = ranked[0]!;
      if (this.d.probe && walk > 0 && ranked.length > 1) { // homeChestWalk 0: radius only, no probes at all
        let best = Infinity;
        for (const c of ranked.slice(0, NEXT_PROBES)) {
          const r = await this.d.probe(chestGoal(c.p), here);
          const st1 = standOf(r);
          if (st1) this.stands.set(chestKey(c.p), st1);
          const pv = r ? verdict(r, 0) : undefined;
          if (pv?.ok && pv.blocks < best) {
            best = pv.blocks;
            f = c;
          }
        }
      }
      remaining.splice(remaining.indexOf(f), 1);
      const before = here;
      const v = await this.visit(f.p, f.kind, cancelled);
      here = this.d.position() ?? centre(f.p);
      // Track B16: a visit across a drop is neither a read nor a failure (its chest keeps the record it had)
      if (lost()) {
        if (v.ok) await this.d.skills.closeContainer(v.view).catch(() => undefined);
        return finish('connection lost');
      }
      if (!v.ok) {
        if (v.reason === 'interrupted') return finish('interrupted');
        this.log.info(`chests: ${f.kind} at ${fmtPos(f.p)}: ${v.reason}`);
        // Track RF56 (Realm check 53): a walk from home gets there and none from where the bot stands did: the start is
        // the fault (a pit, a closed room), not the container: no mark; the others only home reaches wait for a scan
        // from somewhere else (pending) instead of a walk each that fails the same way
        if (v.reason.startsWith('goto:') && homeOnly.has(chestKey(f.p))) {
          const cell = fmtPos({ x: Math.floor(before.x), y: Math.floor(before.y), z: Math.floor(before.z) });
          rep.failed.push({ p: f.p, reason: `${v.reason} from ${cell} (a walk from home gets there)` });
          const left = remaining.filter((g) => homeOnly.has(chestKey(g.p)));
          if (left.length) {
            for (const g of left) {
              remaining.splice(remaining.indexOf(g), 1);
              rep.pending?.push({ ...g.p });
            }
            this.log.info(`chests: no walk from ${cell} where I stand to the containers a walk from home reaches: ${plural(left.length, 'container')} left for a scan from elsewhere`);
          }
          continue;
        }
        // Track RF58 (Realm check 54): the walk never left the bot's cell, shut in: no container is at fault and no other
        // walk from here gets anywhere; nothing marked, the rest left for a scan from elsewhere, said once. On the Realm
        // `!chests scan` from a pocket walked to all 19 containers one a second and marked each unreachable.
        if (v.shut) {
          const cell = { x: Math.floor(before.x), y: Math.floor(before.y), z: Math.floor(before.z) };
          rep.failed.push({ p: f.p, reason: `${v.reason} from ${fmtPos(cell)} (shut in)` });
          rep.shutIn = { at: cell, places: v.shut, ...(v.shutDoor ? { door: v.shutDoor } : {}) };
          for (const g of remaining) rep.pending?.push({ ...g.p });
          remaining.length = 0;
          // (Track RF60: `none marked` said of this scan; the marks kept from earlier are its unreachable count)
          this.log.info(`chests: ${shutWords(cell, v.shut, v.shutDoor)}: ${plural(rep.pending?.length ?? 0, 'container')} left for a scan from elsewhere, none marked by this scan${rep.unreachable!.length ? ` (${rep.unreachable!.length} kept from earlier)` : ''}`);
          break;
        }
        if (v.reason.startsWith('goto:')) this.markUnreachable(f.p, f.kind, v.reason, rep, before);
        else rep.failed.push({ p: f.p, reason: v.reason });
        continue;
      }
      await this.d.skills.closeContainer(v.view);
      rep.read.push(v.record);
    }
    return finish();
  }

  // ---- unload ------------------------------------------------------------------------------------

  private async doUnload(cancelled: () => boolean, opts: { all?: boolean }): Promise<UnloadReport> {
    const t0 = this.now();
    const r0 = this.requests();
    const rep: UnloadReport = { ok: false, moved: [], kept: [], left: [], boxes: 0, emptied: 0, chests: 0, requests: 0, shared: 0, ms: 0, boxed: [], filled: [], emptiedNamed: 0, namedKept: 0, blocked: [] };
    this.takeOwed(); // Track RF49: boxes owed from an earlier run serve this run's tidy step first
    let finish = (reason?: string): UnloadReport => {
      this.leaveOwed('unload'); // (Track RF49: a spare the tidy did not use is owed back to the chest of spares)
      const plan = this.plan(opts.all, undefined, { on: false });
      rep.kept = plan.kept.filter((k) => k.why !== 'named_box');
      rep.namedKept = plan.kept.filter((k) => k.why === 'named_box').reduce((a, k) => a + k.count, 0); // Track AV
      rep.keepName = this.keepName();
      // Track RF46 (Realm check 43): the moves still planned at the end were not made (the line said `kept 64 carrot`
      // with 127 carried)
      const unstored = new Map<string, number>();
      for (const m of plan.moves) unstored.set(m.name, (unstored.get(m.name) ?? 0) + m.count);
      if (unstored.size) rep.unstored = [...unstored].map(([name, count]) => ({ name, count }));
      else delete rep.unstored;
      rep.left = [];
      for (const o of plan.overflow) {
        const l = rep.left.find((x) => x.name === o.name);
        if (l) l.count += o.count;
        else rep.left.push({ name: o.name, count: o.count });
      }
      // Track AV: why a kind was left (its chest could not be boxed), from a plan with boxing on
      const why = this.plan(opts.all, undefined, { on: true }).blocked;
      rep.blocked = why.filter((b) => rep.left.some((l) => l.name === b.item));
      rep.ok = reason === undefined;
      if (reason) rep.reason = reason;
      rep.shared = this.requests() - r0;
      rep.ms = this.now() - t0;
      const gone = goneMeanwhile(planned, this.carriedKinds(), rep); // Track RF7 (W5)
      if (gone.length) rep.gone = gone;
      this.lastUnload = rep;
      const line = unloadLine(rep);
      this.log.info(`${line.startsWith('unload: ') ? line : `unload: ${line}`} (${plural(rep.requests, 'request')}, ${rep.shared} on the shared Containers, ${(rep.ms / 1000).toFixed(1)} s)`); // (Track RF7: no `unload: unload:`)
      return rep;
    };
    // Track RF7 (W5): what the unload means to move, by kind and count: a kind of it that leaves the inventory some other
    // way while it runs (the survival keeper throws junk when the inventory is full) is named in the end line
    const planned = new Map<string, number>();
    const plan0 = this.plan(opts.all);
    for (const m of plan0.moves) planned.set(m.name, (planned.get(m.name) ?? 0) + m.count);
    for (const c of plan0.compact ?? []) planned.delete(c.kind); // (crafted into blocks: they leave as other items)
    const carried0 = this.carriedKinds();
    for (const [k, n] of planned) planned.set(k, Math.min(n, carried0.get(k) ?? 0));
    if (!this.d.home()) return finish('no_home');
    if (this.records().filter((r) => r.readAt > 0).length === 0) return finish('no_chests');
    if (cancelled()) return finish('interrupted');
    // Track AV: the named boxes holding items now; those empty at the end were emptied
    const namedFull = () => carriedBoxes(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.()).filter((b) => b.named && !b.flightKit && b.used > 0).length;
    const fullBefore = namedFull();
    const finishAll = finish;
    finish = (reason?: string): UnloadReport => {
      rep.emptiedNamed = Math.max(0, fullBefore - namedFull());
      return finishAll(reason);
    };
    {
      if (opts.all) {
        const r = await this.emptyFullBoxes(rep, cancelled);
        if (r) return finish(r);
      }
      // Track AV/AW: the compact list (crafting into blocks) first, through the installed runner, if any
      // (Track AW's runner must not re-enter HomeLogistics: this job holds its serial lock)
      const runner = compactRunner;
      if (runner) {
        const list = this.plan(opts.all).compact;
        if (list?.length) {
          try {
            const frag = await runner(list, cancelled);
            if (frag) rep.compacted = frag;
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            this.log.warn(`unload: compact: ${msg}`);
            rep.compacted = `compact failed: ${msg}`;
          }
          if (cancelled()) return finish('interrupted');
        }
      }
      const failed = new Set<string>();
      // Track AV: fill and box steps first; a failed step's kind is planned without that kind of step afterwards
      const skip = new Set<string>();
      const skipFill = new Set<string>();
      let steps = 0;
      let fills = 0;
      let lastBox = false;
      // a fill the inventory has too little room for is put off once: the other items go first (its kind is held back)
      const deferFill = new Set<string>();
      let deferred = false;
      // what an interrupted box step left in the inventory goes back first
      if ((await this.settleDebts(rep, cancelled)) === 'interrupted') return finish('interrupted');
      // Track RF46: an empty box for a tidy step the deposits leave due at a far chest, taken here first
      if ((await this.spareFirst(rep, cancelled)) === 'interrupted') return finish('interrupted');
      for (let pass = 0; pass < MAX_UNLOAD_PASSES; pass++) {
        for (let round = 0; round < 40; round++) {
          if (cancelled()) return finish('interrupted');
          const plan = this.plan(opts.all, undefined, { on: steps < MAX_BOX_STEPS, fill: fills < MAX_FILL_STEPS, skip, skipFill: new Set([...skipFill, ...deferFill]), hold: deferFill });
          const step = plan.steps[0];
          if (step?.kind === 'fill') {
            const r = await this.fillStep(step, rep, cancelled, opts.all ?? false);
            if (r === 'interrupted') return finish('interrupted');
            if (r.startsWith('defer: ')) {
              this.log.info(`unload: fill a box of ${step.item}: ${r.slice(7)}${deferred ? '' : ' (after the other items)'}`);
              (deferred ? skipFill : deferFill).add(step.item);
              continue;
            }
            fills++;
            if (r !== 'ok') {
              this.log.info(`unload: fill a box of ${step.item}: ${r}`);
              skipFill.add(step.item);
            }
            continue;
          }
          if (step?.kind === 'box') {
            steps++;
            const r = await this.boxStep(step, rep, cancelled);
            if (r === 'interrupted') return finish('interrupted');
            if (r !== 'ok') {
              this.log.info(`unload: box ${step.item}: ${r}`);
              skip.add(step.item);
            }
            continue;
          }
          const targets = new Map<string, Vec3>();
          for (const m of plan.moves) if (!failed.has(m.to)) targets.set(m.to, planChests(this.records()).find((c) => c.key === m.to)!.pos);
          if (targets.size === 0) {
            if (deferFill.size === 0) break;
            // the other items are away: the put-off fills get their turn with the emptier inventory
            deferFill.clear();
            deferred = true;
            continue;
          }
          const here = this.d.position() ?? centre(this.d.home()!);
          const [next] = visitOrder([...targets].map(([key, p]) => ({ key, p })), here);
          const r = await this.depositAt(next!.p, rep, cancelled, opts.all ?? false, skip, deferFill);
          if (r === 'interrupted') return finish('interrupted');
          if (r !== 'ok') failed.add(next!.key);
        }
        if (lastBox) break;
        // Track AV: the named boxes' items next (with `all`, every full box's but the fireworks box's); they are unloaded in the next pass
        const e = await this.emptyNextBox(opts.all ?? false, rep, cancelled);
        if (e === 'interrupted') return finish('interrupted');
        if (e !== 'ok') {
          if (e !== 'none') this.log.info(`unload: emptying a box: ${e}`);
          // the box's items are in the inventory already (only its pickup failed): one more pass unloads them, no further box
          if (!e.startsWith('the box was not picked up')) break;
          lastBox = true;
        }
      }
      await this.boxes.fetchLeft(cancelled);
      if (cancelled()) return finish('interrupted');
      // overflow: spare shulker boxes from the box chest (a failed fill's or box step's kind included)
      for (let n = 0; n < MAX_BOXES_PER_RUN; n++) {
        if (cancelled()) return finish('interrupted');
        const plan = this.plan(opts.all, undefined, { skip, skipFill });
        if (!plan.overflow.some((o) => !isShulkerBox(o.name))) break;
        const r = await this.viaSpareBox(rep, cancelled, opts.all ?? false);
        if (r === 'interrupted') return finish('interrupted');
        if (r !== 'ok') {
          this.log.info(`unload: spare shulker box: ${r}`);
          break;
        }
      }
      // tidy: the home chests' own full boxes' worth, after the bot's items
      const t = await this.tidySteps(rep, cancelled, skip);
      if (t === 'interrupted') return finish('interrupted');
      // Track B12 (ADR 0137): the junk is thrown away last (never stored), the walk out of its reach ends the job
      if ((await this.dropPlannedJunk(rep, cancelled)) === 'interrupted') return finish('interrupted');
      return finish();
    }
  }

  /** Track B12: the plan's junk thrown away (HomeDeps.dropJunk), counted in the report. */
  private async dropPlannedJunk(rep: UnloadReport, cancelled: () => boolean): Promise<string | undefined> {
    const junk = this.plan(false, undefined, { on: false }).junk;
    if (junk.length === 0) return undefined;
    if (!this.d.dropJunk) {
      rep.junkWhy = `kept ${junkLine(junk)}: no way to drop it`;
      return undefined;
    }
    const r = await this.d.dropJunk(dropOrders(junk), cancelled);
    rep.dropped ??= [];
    for (const d of r.dropped) {
      const l = rep.dropped.find((x) => x.name === d.name);
      if (l) l.count += d.count;
      else rep.dropped.push({ ...d });
    }
    if (r.reason) rep.junkWhy = r.reason;
    this.log.info(`unload: threw away ${junkLine(r.dropped)} (junk)${r.reason ? `: ${r.reason}` : ''}`);
    return cancelled() ? 'interrupted' : undefined;
  }

  /** Track B12: the junk rule's view of the inventory (JunkItem per slot 0..35, shulker boxes left out). */
  private ownItems(): JunkItem[] {
    const out: JunkItem[] = [];
    this.d.inventory.slots.slice(0, 36).forEach((s, i) => {
      if (s && s.count > 0 && !isShulkerBox(s.name)) out.push({ slot: i, name: s.name, count: s.count, damage: s.damage, enchants: s.enchants });
    });
    return out;
  }

  /**
   * Track RF5 (decision 0137 addendum 2): what the junk rule counts as had beside the inventory, for a pickup away from the
   * unload (the collect after a fight, a build's pickups): the read home chests by name (`stored`) and what the carried
   * shulker boxes hold (`boxed`), as the unload's plan counts them. A bow carried through a whole round was thrown
   * only at the home unload, the home holding one.
   */
  junkHave(): { stored: Record<string, number>; boxed: Record<string, number> } {
    const boxed: Record<string, number> = {};
    for (const s of this.slots()) for (const [k, v] of Object.entries(s.boxItems ?? {})) boxed[k] = (boxed[k] ?? 0) + v;
    return { stored: this.storedCounts(), boxed };
  }

  /** Track B12: what the read home chests hold by name, loose and boxed (one chest left out: `but`). */
  private storedCounts(but?: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.records()) {
      if (r.readAt <= 0 || chestKey(r) === but) continue;
      for (const src of [r.contents, r.inBoxes ?? {}]) for (const [k, v] of Object.entries(src)) out[k] = (out[k] ?? 0) + v;
    }
    return out;
  }

  /** Track B12: the read home chests (no shulker box block) whose loose stacks may hold junk (junk.ts junkCandidate). */
  private junkChests(skip: ReadonlySet<string>): ChestRecord[] {
    const o = this.junkOpts();
    return this.records().filter((r) => r.readAt > 0 && !isShulkerBox(r.kind) && !skip.has(chestKey(r)) && Object.entries(r.contents).some(([k, v]) => v > 0 && junkCandidate(k, o)));
  }

  /**
   * Track B12 (ADR 0137, docs/home.md "Junk out of the chests"): `!unload junk`. The carried junk is thrown away first;
   * then, nearest first, each read home chest that may hold junk is opened, its junk stacks (junk.ts chestJunk: judged
   * against the inventory and what the other chests hold) are taken out while a slot stays free, the chest is closed and
   * the junk thrown away; a chest that gave nothing is not opened again in the run. Shulker boxes in the chests are not
   * opened. The report counts what was thrown away and the name junk still in the chests.
   */
  private async doCleanJunk(cancelled: () => boolean): Promise<UnloadReport> {
    const t0 = this.now();
    const r0 = this.requests();
    const rep: UnloadReport = { ok: false, moved: [], kept: [], left: [], boxes: 0, emptied: 0, chests: 0, requests: 0, shared: 0, ms: 0, dropped: [], cleaned: { chests: 0, left: [] } };
    const from = new Set<string>();
    const finish = (reason?: string): UnloadReport => {
      const o = this.junkOpts();
      const left = new Map<string, number>();
      for (const r of this.records()) for (const [k, v] of Object.entries(r.contents)) if (v > 0 && !isMobGear(k) && !CAPPED.includes(k) && junkCandidate(k, o)) left.set(k, (left.get(k) ?? 0) + v);
      rep.cleaned = { chests: from.size, left: [...left].map(([name, count]) => ({ name, count })) };
      rep.ok = reason === undefined;
      if (reason) rep.reason = reason;
      rep.shared = this.requests() - r0;
      rep.ms = this.now() - t0;
      this.lastUnload = rep;
      this.log.info(`unload junk: ${junkCleanLine(rep)} (${plural(rep.requests, 'request')}, ${(rep.ms / 1000).toFixed(1)} s)`);
      return rep;
    };
    if (!this.d.home()) return finish('no_home');
    if (this.records().filter((r) => r.readAt > 0).length === 0) return finish('no_chests');
    if (!this.d.dropJunk) return finish('no way to drop junk here');
    if ((await this.dropPlannedJunk(rep, cancelled)) === 'interrupted') return finish('interrupted');
    const done = new Set<string>();
    for (let round = 0; round < 64; round++) {
      if (cancelled()) return finish('interrupted');
      const here = this.d.position() ?? centre(this.d.home()!);
      const list = this.junkChests(done);
      if (list.length === 0) break;
      const [next] = visitOrder(list.map((r) => ({ key: chestKey(r), p: { x: r.x, y: r.y, z: r.z } })), here);
      const key = next!.key;
      if (this.boxes.freeSlots().length < 2) {
        if ((await this.dropPlannedJunk(rep, cancelled)) === 'interrupted') return finish('interrupted');
        if (this.boxes.freeSlots().length < 2) return finish('my inventory is full (2 free slots needed to take junk out)');
      }
      const v = await this.visit(next!.p, this.d.memory().get(next!.p)?.kind ?? 'chest', cancelled);
      if (!v.ok) {
        if (v.reason === 'interrupted') return finish('interrupted');
        this.log.info(`unload junk: ${fmtPos(next!.p)}: ${v.reason}`);
        done.add(key);
        continue;
      }
      rep.chests++;
      let took = 0;
      let full = false;
      try {
        const chest: JunkItem[] = v.view.slots.flatMap((st, i) => (st && st.count > 0 && !isShulkerBox(st.name) ? [{ slot: i, name: st.name, count: st.count, damage: st.damage, enchants: st.enchants }] : []));
        const picks = chestJunk(chest, this.ownItems(), { ...this.junkOpts(), worn: (this.d.inventory.window?.(120)?.slots ?? []).flatMap((x) => (x ? [x.name] : [])), stored: this.storedCounts(key) });
        for (const p of picks) {
          if (cancelled()) break;
          if (this.boxes.freeSlots().length < 2) {
            full = true;
            break;
          }
          const t = await this.d.skills.take(v.view, p.slot, p.count);
          if (t.moved > 0) {
            rep.requests++;
            took += t.moved;
          }
          if (!t.ok) {
            full = t.reason === 'inventory_full';
            break;
          }
        }
        this.remember(next!.p, v.record.kind, v.view);
      } finally {
        await this.d.skills.closeContainer(v.view);
      }
      if (took > 0) from.add(key);
      if (!full) done.add(key); // a chest emptied of its junk (or holding none the rule calls junk) is done
      if (cancelled()) return finish('interrupted');
      if ((await this.dropPlannedJunk(rep, cancelled)) === 'interrupted') return finish('interrupted');
      if (took === 0) done.add(key);
    }
    return finish();
  }

  private addMoved(rep: UnloadReport, moved: Record<string, number>, to: string): void {
    for (const [name, count] of Object.entries(moved)) {
      const l = rep.moved.find((x) => x.name === name && x.to === to);
      if (l) l.count += count;
      else rep.moved.push({ name, count, to });
    }
  }

  /** The spares job (see `returnSpares`): one trip a chest of spares while spares are left and one takes them. */
  private async doReturnSpares(cancelled: () => boolean): Promise<UnloadReport> {
    const t0 = this.now();
    const r0 = this.requests();
    const rep: UnloadReport = { ok: false, moved: [], kept: [], left: [], boxes: 0, emptied: 0, chests: 0, requests: 0, shared: 0, ms: 0, boxed: [], filled: [], emptiedNamed: 0, namedKept: 0, blocked: [] };
    const finish = (reason?: string): UnloadReport => {
      const plan = this.plan(false, undefined, { on: false, spares: true });
      rep.kept = plan.kept.filter((k) => k.why === 'stash_box'); // (the rest of the inventory was never this job's)
      rep.left = [];
      for (const o of plan.overflow) {
        const l = rep.left.find((x) => x.name === o.name);
        if (l) l.count += o.count;
        else rep.left.push({ name: o.name, count: o.count });
      }
      rep.ok = reason === undefined;
      if (reason) rep.reason = reason;
      rep.shared = this.requests() - r0;
      rep.ms = this.now() - t0;
      this.log.info(`unload (spare boxes): ${unloadLine(rep).replace(/^unload: /, '')} (${plural(rep.requests, 'request')}, ${rep.shared} on the shared Containers, ${(rep.ms / 1000).toFixed(1)} s)`);
      return rep;
    };
    if (!this.d.home()) return finish('no_home');
    if (this.records().filter((r) => r.readAt > 0).length === 0) return finish('no_chests');
    const failed = new Set<string>();
    // Track RF49: the owed boxes this job put back owe nothing more (counted after every trip: the next round's plan
    // returns only what is still owed, never the stash step's own box)
    const spareCount = (): number => carriedSpares(carriedBoxes(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.())).length;
    let spares = spareCount();
    const paid = (): void => {
      const now = spareCount();
      if (now < spares) this.sparesOwed = Math.max(0, this.sparesOwed - (spares - now));
      spares = now;
    };
    for (let round = 0; round < 8; round++) {
      if (cancelled()) return finish('interrupted');
      const plan = this.plan(false, undefined, { on: false, spares: true });
      const targets = new Map<string, Vec3>();
      for (const m of plan.moves) if (!failed.has(m.to)) targets.set(m.to, planChests(this.records()).find((c) => c.key === m.to)!.pos);
      if (targets.size === 0) break;
      const here = this.d.position() ?? centre(this.d.home()!);
      const [next] = visitOrder([...targets].map(([key, p]) => ({ key, p })), here);
      const r = await this.depositAt(next!.p, rep, cancelled, false, undefined, undefined, true);
      paid();
      if (r === 'interrupted') return finish('interrupted');
      if (r !== 'ok') failed.add(next!.key);
    }
    return finish();
  }

  /** One chest trip: walk, open (refresh), plan for this chest with what it holds, deposit, refresh, close. */
  private async depositAt(p: Vec3, rep: UnloadReport, cancelled: () => boolean, all: boolean, skip?: ReadonlySet<string>, hold?: ReadonlySet<string>, spares = false, only?: ReadonlySet<number>): Promise<string> {
    const rec = this.d.memory().get(p);
    const v = await this.visit(p, rec?.kind ?? 'chest', cancelled);
    if (!v.ok) return v.reason;
    rep.chests++;
    try {
      const key = chestKey(p);
      const plan = this.plan(all, undefined, { on: false, ...(spares ? { spares: true } : {}), ...(skip ? { skip } : {}), ...(hold ? { hold } : {}) });
      // Track K3: a room step deposits only the stacks it chose (`only`)
      const moves = plan.moves.filter((m) => m.to === key && (!only || only.has(m.slot))).map((m) => ({ slot: m.slot, count: m.count, name: m.name }));
      if (moves.length === 0) return 'nothing_fits';
      // Track RF37: a job that pre-empted this unload, or claimed a kind since the plan, keeps what is not stored yet
      const r = await this.d.skills.depositSlots(v.view, moves, { skip: (name) => cancelled() || (this.d.claimed?.().has(name.replace(/^minecraft:/, '')) ?? false) });
      rep.requests += r.requests;
      this.addMoved(rep, r.moved, chestName(this.remember(p, v.record.kind, v.view)));
      if (cancelled()) return 'interrupted';
      return r.total > 0 ? 'ok' : (r.reason ?? 'nothing_moved');
    } finally {
      await this.d.skills.closeContainer(v.view);
    }
  }

  /** The nearest read container holding an empty shulker box (not a box block itself). */
  private boxChest(): ChestRecord | undefined {
    const here = this.d.position();
    const list = this.records().filter((r) => r.readAt > 0 && r.boxes.empty > 0 && !isShulkerBox(r.kind));
    if (here) list.sort((a, b) => Math.hypot(a.x - here.x, a.z - here.z) - Math.hypot(b.x - here.x, b.z - here.z));
    return list[0];
  }


  /**
   * Track RF44 (Realm checks 40 and 41): a hotbar slot can be made free for a box: one is free, or the main inventory has
   * two free slots (one for the stack moved out, one for the box) and a hotbar stack is no shulker box. Asked before a
   * box or tidy step walks to the chest of spares: on the Realm the tidy walked 77 blocks to it and then gave up `no free
   * hotbar slot to place a shulker box from`, every hotbar slot holding what the bot keeps.
   */
  private hotbarRoom(): boolean {
    const inv = this.d.inventory.slots;
    if (inv.slice(0, 9).some((s) => !s || s.count <= 0)) return true;
    if (!this.d.containers?.move) return false;
    return this.boxes.freeSlots().filter((i) => i >= 9).length >= 2 && inv.slice(0, 9).some((s) => !!s && !isShulkerBox(s.name));
  }

  /**
   * Make a hotbar slot free while a window is open (a placed box must come from the hotbar): a stack the unload stores
   * first, else (Track RF44) one it keeps, the last hotbar slot first: it goes into the main inventory, still carried.
   */
  private async freeHotbarSlot(): Promise<void> {
    const inv = this.d.inventory.slots;
    if (inv.slice(0, 9).some((s) => !s || s.count <= 0)) return;
    const c = this.d.containers;
    if (!c?.move) return;
    const main = this.boxes.freeSlots().filter((i) => i >= 9);
    if (main.length < 2) return; // one for the stack moved out, one for the box
    const h = this.hotbarOut();
    if (h === undefined) return;
    await c.move({ window: 0, slot: h }, { window: 0, slot: main[0]! }, inv[h]!.count);
  }

  /** The hotbar stack to move out for a box: one the unload stores first, else the last kept one (no box). */
  private hotbarOut(): number | undefined {
    const inv = this.d.inventory.slots;
    const plan = this.plan(false, undefined, { on: false }); // without the steps: a stack a fill or box step takes is movable too
    const movable = new Set(plan.moves.map((m) => m.slot).concat(plan.overflow.map((o) => o.slot)));
    return [...Array(9).keys()].find((i) => movable.has(i) && !isShulkerBox(inv[i]?.name ?? '')) ?? [8, 7, 6, 5, 4, 3, 2, 1, 0].find((i) => !!inv[i] && !isShulkerBox(inv[i].name));
  }

  /** Take an empty box from the box chest, fill it next to the bot, break it, pick it up, store it. */
  private async viaSpareBox(rep: UnloadReport, cancelled: () => boolean, all: boolean): Promise<string> {
    const from = this.boxChest();
    if (!from) return 'no empty shulker box in any chest';
    if (this.boxes.freeSlots().length === 0) return 'no free inventory slot for a box';
    if (!this.hotbarRoom()) return NO_HOTBAR_SLOT; // (Track RF44: before the walk)
    // (the caller saw overflow with the box chest as it is; after the take its freed slot is kept for
    // the full box, so the box gets the same overflow)
    // 1. take one empty box
    const v = await this.visit(from, from.kind, cancelled);
    if (!v.ok) return v.reason;
    let boxSlot: number | undefined;
    const spares = this.emptyBoxSlots().length; // Track RF5
    try {
      const slot = v.view.slots.findIndex((s, i) => !!s && isShulkerBox(s.name) && this.d.inventory.rawItem?.(v.view.id, i) !== undefined && shulkerSlotsUsed(this.d.inventory.rawItem?.(v.view.id, i)) === 0 && !isKeptBox(s.name, this.d.inventory.rawItem?.(v.view.id, i), this.keepName())); // Track AV: never a named box
      if (slot < 0) {
        this.remember(from, v.record.kind, v.view);
        return 'the box chest holds no empty box any more';
      }
      await this.freeHotbarSlot();
      // Track RF5: no box taken that could not be placed (see takeSpare)
      if (this.d.inventory.slots.slice(0, 9).every((st) => !!st && st.count > 0)) {
        this.remember(from, v.record.kind, v.view);
        return NO_HOTBAR_SLOT;
      }
      // the last free hotbar slot: the survival keeper restocks throwaway blocks into the first ones
      const t = await this.d.skills.take(v.view, slot, 1, [8, 7, 6, 5, 4, 3, 2, 1, 0]);
      if (t.moved > 0) rep.requests++;
      this.remember(from, v.record.kind, v.view);
      if (!t.ok || t.to === undefined) return `take: ${t.reason ?? 'failed'}`;
      boxSlot = t.to;
    } finally {
      await this.d.skills.closeContainer(v.view);
    }
    if (cancelled()) return 'interrupted';
    // 2.-4. placed next to the bot, filled with what fits nowhere else, broken and picked up again, also after a failed
    // open (supply/boxes.ts putIn). The box chest's slot the box came from is kept for the full box.
    const put = await this.boxes.putIn(
      boxSlot,
      // (never the junk the stash drops first: rotten flesh, string, arrows ... are no reason to fill a box)
      () => this.plan(all, chestKey(from), { on: false }).overflow.filter((x) => !isShulkerBox(x.name) && !dropFirst(x.name)).map((x) => ({ slot: x.slot, count: x.count, name: x.name })),
      rep,
      cancelled,
      { onMoved: (r) => this.addMoved(rep, r.moved, `shulker box (into ${chestName(from)})`) },
    );
    // Track RF5: a spare left empty by a failure goes back into the box chest (none stays carried unsaid)
    const back = async (why: string): Promise<string> => {
      const debt: Debt = { chest: chestKey(from), item: 'the overflow', loose: 0, box: boxSlot, spareFrom: chestKey(from), spares };
      const r = await this.returnSpare(debt, rep, cancelled);
      if (r !== 'ok' && r !== 'interrupted') (rep.notes ??= []).push(`kept an empty shulker box from chest ${chestKey(from).replace(/,/g, ' ')}: it could not go back (${r})`);
      return why;
    };
    if ('reason' in put) return back(put.reason);
    if (typeof put.back === 'string') {
      this.noteStanding(rep, put.at, put.back); // Track RF49
      return put.back === 'interrupted' ? put.back : `the box was left on the ground${put.moved > 0 ? '' : ' unfilled'}: ${put.back}`;
    }
    if (cancelled()) return 'interrupted';
    const full = put.back;
    if (shulkerSlotsUsed(this.d.inventory.rawItem?.(0, full)) === 0) return back('the box was not filled');
    // 5. store the full box in the box chest (or the emptiest chest with a free slot)
    const store = this.memoryTargetForBox(from);
    if (!store) return 'no chest with a free slot for the full box';
    const w = await this.visit(store, store.kind, cancelled);
    if (!w.ok) return w.reason;
    rep.chests++;
    try {
      const r = await this.d.skills.depositSlots(w.view, [{ slot: full, count: 1 }]);
      rep.requests += r.requests;
      this.remember(store, w.record.kind, w.view);
      if (r.total <= 0) return `storing the full box: ${r.reason ?? 'failed'}`;
      rep.boxes++;
      return 'ok';
    } finally {
      await this.d.skills.closeContainer(w.view);
    }
  }

  private memoryTargetForBox(from: ChestRecord): ChestRecord | undefined {
    const fresh = this.d.memory().get(from);
    if (fresh && fresh.free > 0) return fresh;
    const list = this.records().filter((r) => r.readAt > 0 && r.free > 0 && !isShulkerBox(r.kind) && !partnerKeys(this.records()).has(chestKey(r)));
    list.sort((a, b) => b.free - a.free);
    return list[0];
  }

  /** `all`: empty the full boxes carried into the inventory (place, open, take, break, pick up). Returns a reason to stop. Track AV: not the named ones (emptied anyway, kept) and not the fireworks box. */
  private async emptyFullBoxes(rep: UnloadReport, cancelled: () => boolean): Promise<string | undefined> {
    for (let n = 0; n < MAX_BOXES_PER_RUN; n++) {
      if (cancelled()) return 'interrupted';
      const owed = this.owedSlots(); // Track BJ
      const full = carriedBoxes(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.()).find((b) => b.used > 0 && !b.named && !b.flightKit && !owed.has(b.slot))?.slot;
      if (full === undefined) return undefined;
      if (this.boxes.freeSlots().length < 2) return undefined; // nothing to take the items into: unload first
      const r = await this.boxes.takeOut(full, rep, cancelled);
      if (r === 'interrupted') return 'interrupted';
      if (r === 'emptied') rep.emptied++;
      else return undefined; // partly: the deposit passes make room, then emptyNextBox comes back for the rest
    }
    return undefined;
  }

  // ---- Track AV: named boxes, box steps ----------------------------------------------------------

  /**
   * Empty one carried box holding items into the inventory: a named (bot_loot) one, with `all` any unnamed one too
   * (never the fireworks box): 'ok', 'none' (no such box), or why not. The items are unloaded in the next pass, which
   * comes back here for the next box.
   */
  private async emptyNextBox(all: boolean, rep: UnloadReport, cancelled: () => boolean): Promise<string> {
    const box = carriedBoxes(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.()).find((b) => !b.flightKit && b.used > 0 && (b.named || all));
    if (!box) return 'none';
    if (this.boxes.freeSlots().length < 2) return 'no free inventory slot for its items';
    const r = await this.boxes.takeOut(box.slot, rep, cancelled);
    if (r === 'emptied' && !box.named) rep.emptied++; // the named ones are counted by emptiedNamed
    return r.startsWith('emptied') ? 'ok' : r;
  }

  /** While a window is open: move the box of `slot` (main inventory) into a free hotbar slot; its slot after that. */
  private async hotbarWhileOpen(slot: number): Promise<number> {
    if (slot < 9 || placesExactly(this.d.inventory.slots, slot)) return slot;
    const c = this.d.containers;
    if (!c?.move) return slot;
    const empty = () => [...Array(9).keys()].find((i) => (this.d.inventory.slots[i]?.count ?? 0) <= 0);
    if (empty() === undefined) await this.freeHotbarSlot();
    const to = empty();
    if (to === undefined) {
      // Track RF51: no free slot to move a hotbar stack into (the box taken before the walk filled the last one): the
      // box and a hotbar stack change places by one swap request (the survival kit's exchange, container/exchange.ts)
      const swap = exchangeFor(this.d.inventory);
      const h = swap ? this.hotbarOut() : undefined;
      if (!swap || h === undefined) return slot;
      const r = await swap(slot, h);
      if (r.ok) this.log.info(`unload: the box in slot ${slot} swapped with the hotbar's ${this.d.inventory.slots[slot]?.name ?? 'stack'} (slot ${h}): no free slot to move it through`);
      return r.ok ? h : slot;
    }
    const r = await c.move({ window: 0, slot }, { window: 0, slot: to }, 1);
    return r.ok ? to : slot;
  }

  /** A box the place skill would not pick by itself: open the nearest known chest and move it into the hotbar meanwhile. */
  private async boxToHotbar(slot: number, cancelled: () => boolean): Promise<number | string> {
    if (placesExactly(this.d.inventory.slots, slot)) return slot;
    const here = this.d.position();
    const near = planChests(this.records()).sort((a, b) => (here ? Math.hypot(a.pos.x - here.x, a.pos.z - here.z) - Math.hypot(b.pos.x - here.x, b.pos.z - here.z) : 0))[0];
    if (!near) return 'the box is not in the hotbar';
    const v = await this.visit(near.pos, near.kind, cancelled);
    if (!v.ok) return v.reason;
    try {
      const to = await this.hotbarWhileOpen(slot);
      return placesExactly(this.d.inventory.slots, to) ? to : 'the box is not in the hotbar';
    } finally {
      await this.d.skills.closeContainer(v.view);
    }
  }

  /** A carried spare: unnamed, empty, not the flight kit's, not the one kept for the stash step (no named box carried: the lowest slot). */
  private carriedSpare(): number | undefined {
    const boxes = carriedBoxes(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.());
    const own = new Set(this.d.build?.().boxes ?? []); // Track B15: a build's box is no spare
    const spares = carriedSpares(boxes).filter((b) => !own.has(b.name.replace(/^minecraft:/, ''))).sort((a, b) => a.slot - b.slot);
    // (Track RF46: a box taken for a tidy step to come serves it, as the planner has it: keepSpares)
    const usable = boxes.some((b) => b.named && !b.flightKit) || this.tidySpares > 0 ? spares : spares.slice(1);
    return usable.at(-1)?.slot;
  }

  /**
   * Take one empty unnamed box out of the chest at `from` into a free hotbar slot: its inventory slot, or why not. Track
   * RF49: `still`, asked with the chest open before the take: why the box is not wanted any more (the inventory of that
   * moment), then nothing is taken.
   */
  /**
   * Take one empty box from `from` (a slot of the inventory, or why not). Track RF51 `mainOk` (the box taken before a
   * deposit's walk, `spareFirst`): with the hotbar full the box goes into a free main slot; the deposit frees slots, and
   * the box step moves it into the hotbar at the chest before its takes (`hotbarWhileOpen`).
   */
  private async takeSpare(from: { pos: Vec3; kind: string }, rep: UnloadReport, cancelled: () => boolean, still?: () => string | undefined, mainOk = false): Promise<number | string> {
    if (this.boxes.freeSlots().length === 0) return 'no free inventory slot for a box';
    if (!mainOk && !this.hotbarRoom()) return NO_HOTBAR_SLOT; // (Track RF44: before the walk)
    const v = await this.visit(from.pos, from.kind, cancelled);
    if (!v.ok) return v.reason;
    rep.chests++;
    try {
      const unwanted = still?.();
      if (unwanted) {
        this.remember(from.pos, v.record.kind, v.view);
        return unwanted;
      }
      const keep = this.keepName();
      const raw = (i: number) => this.d.inventory.rawItem?.(v.view.id, i);
      const own = new Set(this.d.build?.().boxes ?? []); // Track B15: a box of a kind a build places is the build's, no spare
      const slot = v.view.slots.findIndex((s, i) => !!s && isShulkerBox(s.name) && raw(i) !== undefined && shulkerSlotsUsed(raw(i)) === 0 && !isKeptBox(s.name, raw(i), keep) && !own.has(s.name.replace(/^minecraft:/, ''))); // a box without its wire item is no spare
      if (slot < 0) {
        const rec = this.remember(from.pos, v.record.kind, v.view);
        if (rec.boxes.empty > 0) this.spareRefused.set(chestKey(from.pos), rec.readAt); // counted, but none usable
        return 'the chest holds no empty box any more';
      }
      await this.freeHotbarSlot();
      // Track RF5: a box is placed from the hotbar only (boxing.ts placesExactly): with every hotbar slot holding what
      // the bot keeps, a spare taken now could never be placed and stayed carried (the live unload took one so)
      if (!mainOk && this.d.inventory.slots.slice(0, 9).every((s) => !!s && s.count > 0)) {
        this.remember(from.pos, v.record.kind, v.view);
        return NO_HOTBAR_SLOT;
      }
      const t = await this.d.skills.take(v.view, slot, 1, [8, 7, 6, 5, 4, 3, 2, 1, 0]);
      if (t.moved > 0) rep.requests++;
      this.remember(from.pos, v.record.kind, v.view);
      if (!t.ok || t.to === undefined) return `take: ${t.reason ?? 'failed'}`;
      if (this.boxes.namedAt(t.to)) return 'took a bot_loot box for a spare'; // never: the take refuses named boxes
      return t.to;
    } finally {
      await this.d.skills.closeContainer(v.view);
    }
  }

  /** Track RF51: inventory slots the planned deposits empty (a stack moved whole). */
  private depositFrees(): number {
    const by = new Map<number, number>();
    for (const m of this.plan(false, undefined, { on: false }).moves) by.set(m.slot, (by.get(m.slot) ?? 0) + m.count);
    let n = 0;
    for (const [slot, count] of by) if (count >= (this.d.inventory.slots[slot]?.count ?? 0)) n++;
    return n;
  }

  /** Track RF46: `n` of `item` out of the inventory's loose stacks, the fullest first (a tidy step's take the box did not hold). */
  private restMoves(item: string, n: number): { slot: number; count: number; name: string }[] {
    const out: { slot: number; count: number; name: string }[] = [];
    let left = n;
    for (const s of this.slots().filter((x) => x.name === item).sort((a, b) => b.count - a.count || a.slot - b.slot)) {
      if (left <= 0) break;
      const c = Math.min(s.count, left);
      out.push({ slot: s.slot, count: c, name: item });
      left -= c;
    }
    return out;
  }

  /** The (slot, count) pairs of `item` for a box: at most `stacks` slots, fullest first, the throwaway reserve held back. */
  private boxMoves(item: string, stacks: number, hold: number, fullOnly = false): { slot: number; count: number; name: string }[] {
    const slots = this.slots();
    const have = slots.filter((s) => s.name === item && (!fullOnly || s.count >= maxStackOf(item)));
    let allowed = have.reduce((a, s) => a + s.count, 0) - hold;
    const out: { slot: number; count: number; name: string }[] = [];
    for (const s of [...have].sort((a, b) => b.count - a.count || a.slot - b.slot)) {
      if (out.length >= stacks || allowed <= 0) break;
      const n = Math.min(s.count, allowed);
      out.push({ slot: s.slot, count: n, name: item });
      allowed -= n;
    }
    return out;
  }

  /**
   * One `box` step: a spare box (carried, else out of `step.spare`), then in rounds: at the target chest its
   * loose stacks of the item into the inventory (as many as the box and the inventory take), the box placed
   * next to the bot, filled with the item's stacks, broken and picked up; the full box into the chest.
   * The reserve held back is the bot's own at the start (the chest's stacks never become the reserve). A tidy
   * step takes and boxes full stacks only, and none at all when the chest holds fewer than the box lacks.
   */
  private async boxStep(step: Extract<UnloadStep, { kind: 'box' }>, rep: UnloadReport, cancelled: () => boolean): Promise<string> {
    const before = this.looseCount(step.item);
    const spares = this.emptyBoxSlots().length;
    this.stepBox = undefined;
    this.stepSpare = undefined;
    const r = await this.boxStepRun(step, rep, cancelled, before);
    if (r === 'ok') return r;
    // what it took out of the chest (a tidy step: the loose stacks too) and a partly filled box go back into that chest;
    // Track RF5: a spare it took out of a chest and left empty goes back into the chest it came from
    const debt: Debt = { chest: step.chest, item: step.item, loose: step.tidy ? Math.max(0, this.looseCount(step.item) - before) : 0, box: this.stepBox, ...(this.stepSpare !== undefined ? { spareFrom: this.stepSpare, spares } : {}) };
    if (r === 'interrupted') {
      this.debts.push(debt);
      return r;
    }
    const back = await this.settle(debt, rep, cancelled);
    if (back !== 'ok') {
      this.log.info(`unload: box ${step.item}: ${r}; putting it back into ${step.chest}: ${back}`);
      // Track RF5: the end line says so when the empty box stays carried
      if (debt.spareFrom !== undefined) (rep.notes ??= []).push(`kept an empty shulker box from chest ${debt.spareFrom.replace(/,/g, ' ')}: it could not go back (${back})`);
    }
    return r;
  }

  /** The box a running box step fills (its inventory slot), for the put-back after a failure. */
  private stepBox: number | undefined;
  /** Track RF5: the chest (its key) a running box step took its spare out of, for the put-back after a failure. */
  private stepSpare: string | undefined;

  /** Track RF5: the empty unnamed boxes carried (never the flight kit's, never one without its wire item). */
  private emptyBoxSlots(): number[] {
    return carriedSpares(carriedBoxes(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.())).map((b) => b.slot);
  }
  /** What interrupted box steps left in the inventory: put back at the start of the next run. */
  private readonly debts: Debt[] = [];

  /** The debts of interrupted box steps first: 'ok', or 'interrupted'. */
  private async settleDebts(rep: { chests: number; requests: number; notes?: string[] }, cancelled: () => boolean): Promise<string> {
    await this.boxes.recover(cancelled); // Track BJ: a box left standing too
    // Track BJ: a debt that fails (the chest full, the box not found yet) is kept for the next run, MAX_DEBT_TRIES times
    const todo = this.debts.splice(0);
    const kept: Debt[] = [];
    try {
      while (todo.length > 0) {
        if (cancelled()) return 'interrupted';
        const d = todo.shift()!;
        const r = await this.settle(d, rep, cancelled);
        if (r === 'interrupted') {
          kept.push(d);
          return r;
        }
        if (r === 'ok') continue;
        d.tries = (d.tries ?? 0) + 1;
        const what = d.contents ? 'the shulker box' : d.item;
        const where = d.chest.replace(/,/g, ' ');
        this.log.info(`unload: putting ${what} back into ${where}: ${r} (try ${d.tries} of ${MAX_DEBT_TRIES})`);
        if (d.tries < MAX_DEBT_TRIES) {
          kept.push(d);
          (rep.notes ??= []).push(`${what} from chest ${where} could not go back yet (${r})`);
        } else (rep.notes ??= []).push(`gave up putting ${what} back into chest ${where} (${r}); it stays with me`);
      }
      return 'ok';
    } finally {
      this.debts.push(...kept, ...todo);
    }
  }

  /**
   * Put back what a failed box step took: `loose` items of `item` (fullest stacks first) and the partly filled box
   * (an unnamed box holding only `item`, in slot `box` or, the slot moved, any such box) into the chest `chest`; Track
   * RF5: then the spare it took out of the chest `spareFrom`, if it is still carried empty.
   */
  private async settle(d: Debt, rep: { chests: number; requests: number }, cancelled: () => boolean): Promise<string> {
    const a = await this.settleTaken(d, rep, cancelled);
    if (a === 'interrupted') return a;
    const b = await this.returnSpare(d, rep, cancelled);
    return a !== 'ok' ? a : b;
  }

  /**
   * Track RF5: the empty spare a failed box step took out of the chest `d.spareFrom` goes back there. The step's own
   * box when it is still empty, else any empty unnamed one, while more are carried than before the step (a box filled
   * and stored, or the spare given back already, leaves nothing to return). On the live world a tidy step took a
   * second empty box, failed (`the box is not in the hotbar`) and the put-back matched only a box holding the item.
   */
  private async returnSpare(d: Debt, rep: { chests: number; requests: number }, cancelled: () => boolean): Promise<string> {
    if (d.spareFrom === undefined || d.spares === undefined) return 'ok';
    const empty = this.emptyBoxSlots();
    if (empty.length <= d.spares) {
      delete d.spareFrom;
      return 'ok';
    }
    const slot = d.box !== undefined && empty.includes(d.box) ? d.box : empty.at(-1)!;
    const c = planChests(this.records()).find((x) => x.key === d.spareFrom);
    if (!c) return 'the chest it came from is not known any more';
    const v = await this.visit(c.pos, c.kind, cancelled);
    if (!v.ok) return v.reason;
    rep.chests++;
    try {
      const r = await this.d.skills.depositSlots(v.view, [{ slot, count: 1 }]);
      rep.requests += r.requests;
      const rec = this.remember(c.pos, v.record.kind, v.view);
      if (r.total <= 0) return r.reason ?? 'the chest took nothing';
      this.log.info(`unload: put the empty shulker box taken for ${d.item} back into ${chestName(rec)}`);
      delete d.spareFrom;
      return 'ok';
    } finally {
      await this.d.skills.closeContainer(v.view);
    }
  }

  /** What a failed box step took (the loose stacks, the partly filled box) back into its target chest. */
  private async settleTaken(d: Debt, rep: { chests: number; requests: number }, cancelled: () => boolean): Promise<string> {
    const only = (i: number) => this.settles(d, i);
    const box = d.box !== undefined && only(d.box) ? d.box : d.box !== undefined || d.contents ? [...this.boxes.boxKeys()].find(only) : undefined;
    const moves: { slot: number; count: number; name?: string }[] = [];
    let left = Math.min(d.loose, this.looseCount(d.item));
    for (const s of this.slots().filter((x) => x.name === d.item).sort((a, b) => b.count - a.count || a.slot - b.slot)) {
      if (left <= 0) break;
      const n = Math.min(s.count, left);
      moves.push({ slot: s.slot, count: n, name: d.item });
      left -= n;
    }
    if (box !== undefined) moves.push({ slot: box, count: 1 });
    if (d.contents && box === undefined) return this.boxes.leftBoxes.length > 0 ? 'the box is still on the ground' : 'the box is not with me (its contents changed, or it is gone)'; // never a silent ok
    if (moves.length === 0) return 'ok';
    const c = planChests(this.records()).find((x) => x.key === d.chest);
    if (!c) return 'the chest is not known any more';
    const v = await this.visit(c.pos, c.kind, cancelled);
    if (!v.ok) return v.reason;
    rep.chests++;
    try {
      const r = await this.d.skills.depositSlots(v.view, moves);
      rep.requests += r.requests;
      this.remember(c.pos, v.record.kind, v.view);
      return r.reason === undefined || r.ok ? 'ok' : r.reason;
    } finally {
      await this.d.skills.closeContainer(v.view);
    }
  }

  private async boxStepRun(step: Extract<UnloadStep, { kind: 'box' }>, rep: UnloadReport, cancelled: () => boolean, before: number): Promise<string> {
    const t0 = this.now();
    const hold = this.holdOf(step.item); // Track BJ: the crop and seed reserve too
    const fullOnly = step.tidy === true;
    const target = planChests(this.records()).find((c) => c.key === step.chest);
    if (!target) return 'the chest is not known any more';
    // 1. the spare box
    let box = step.spare === 'carried' ? this.carriedSpare() : undefined;
    let from = 'my inventory';
    if (box === undefined) {
      const src = planChests(this.records()).find((c) => c.key === step.spare && c.boxes.empty > 0) ?? (() => {
        const b = this.boxChest();
        return b ? { pos: { x: b.x, y: b.y, z: b.z }, kind: b.kind } : undefined;
      })();
      if (!src) return 'no spare shulker box';
      // Track RF60 (Realm check 56): with the hotbar full of what the bot keeps the spare goes into a main slot and the
      // swap at the chest (hotbarWhileOpen, RF51) brings it into the hotbar: the farm's unload ended `box carrot: no free
      // hotbar slot to place a shulker box from`
      const swapIn = !this.hotbarRoom() && exchangeFor(this.d.inventory) !== undefined;
      const r = await this.takeSpare(src, rep, cancelled, undefined, swapIn);
      if (typeof r === 'string') return r;
      box = r;
      this.stepSpare = chestKey(src.pos); // Track RF5: an empty spare left from a failure goes back there
      from = chestName(this.d.memory().get(src.pos) ?? unreadRecord(src.pos, src.kind));
    }
    this.stepBox = box;
    // 2. rounds: the chest's loose stacks out, the box filled next to it
    let took = 0;
    let rounds = 0;
    for (let round = 0; round < 4; round++) {
      if (cancelled()) return 'interrupted';
      const need = BOX_SLOTS - shulkerSlotsUsed(this.d.inventory.rawItem?.(0, box));
      if (need <= 0) break;
      const v = await this.visit(target.pos, target.kind, cancelled);
      if (!v.ok) return v.reason;
      rep.chests++;
      let room: number;
      let got = 0;
      try {
        // Track RF51: a box carried in the main inventory (taken before the walk with the hotbar full) goes into the
        // hotbar before the takes fill the room a hotbar stack needs to move out
        if (box >= 9) {
          box = await this.hotbarWhileOpen(box);
          this.stepBox = box;
        }
        room = this.boxes.freeSlots().length;
        const loose = v.view.slots
          .map((st, i) => ({ st, i }))
          .filter((x) => !!x.st && x.st.count > 0 && x.st.name === step.item && (!fullOnly || x.st.count >= maxStackOf(step.item)))
          .sort((a, b) => b.st!.count - a.st!.count || a.i - b.i);
        if (fullOnly && loose.length < need) {
          this.remember(target.pos, v.record.kind, v.view);
          return `the chest holds ${loose.length} full stacks of ${step.item}, the box lacks ${need}`;
        }
        for (const { i } of loose.slice(0, Math.min(need, room))) {
          if (cancelled()) break;
          const t = await this.d.skills.take(v.view, i);
          if (t.moved > 0) {
            rep.requests++;
            got++;
          }
          if (!t.ok) break;
        }
        box = await this.hotbarWhileOpen(box);
        this.stepBox = box;
        this.remember(target.pos, v.record.kind, v.view);
      } finally {
        await this.d.skills.closeContainer(v.view);
      }
      took += got;
      if (cancelled()) return 'interrupted';
      if (this.boxMoves(step.item, need, hold, fullOnly).length === 0) break;
      // filled next to the bot, broken and picked up again also after a cancel (never left standing; supply/boxes.ts)
      const put = await this.boxes.putIn(
        box,
        (view) => {
          const left = BOX_SLOTS - (this.d.skills.snapshot(view)?.stacks ?? 0);
          return left > 0 ? this.boxMoves(step.item, left, hold, fullOnly) : [];
        },
        rep,
        cancelled,
      );
      if ('reason' in put) return put.reason;
      rounds++;
      if (typeof put.back === 'string') {
        this.noteStanding(rep, put.at, put.back); // Track RF49
        return put.back;
      }
      box = put.back;
      this.stepBox = box;
      if (cancelled()) return 'interrupted';
      if (put.moved === 0) return put.open === undefined ? 'the box took nothing' : `open: ${put.open}`;
      // another round only when the inventory's room, not the chest, limited the take
      if (got < room || got === 0) break;
    }
    // 3. the full box into the chest
    const used = shulkerSlotsUsed(this.d.inventory.rawItem?.(0, box));
    if (used === 0) return 'the box stayed empty';
    const w = await this.visit(target.pos, target.kind, cancelled);
    if (!w.ok) return w.reason;
    rep.chests++;
    try {
      const r = await this.d.skills.depositSlots(w.view, [{ slot: box, count: 1 }]);
      rep.requests += r.requests;
      const rec = this.remember(target.pos, w.record.kind, w.view);
      if (r.total <= 0) return `storing the box: ${r.reason ?? 'failed'}`;
      (rep.boxed ??= []).push({ item: step.item, stacks: used, chest: chestName(rec), from, took, rounds, ms: this.now() - t0 });
      // Track RF46 (Realm check 43): a tidy step's take the box did not hold goes back with it (28 stacks of carrots were
      // taken for a box of 27 and the 28th walked off with the bot); never the bot's own stock (`before`)
      const rest = step.tidy ? this.restMoves(step.item, this.looseCount(step.item) - before) : [];
      let back = '';
      if (rest.length > 0) {
        const b = await this.d.skills.depositSlots(w.view, rest);
        rep.requests += b.requests;
        this.remember(target.pos, w.record.kind, w.view);
        back = b.total > 0 ? `; ${b.total} ${step.item} it did not hold back in` : `; the ${step.item} it did not hold stayed carried (${b.reason ?? 'nothing moved'})`;
      }
      this.log.info(`unload: boxed ${plural(used, 'stack')} of ${step.item} (${took} out of ${chestName(rec)}, ${rounds} round${rounds === 1 ? '' : 's'}) into a shulker box from ${from}, stored in ${chestName(rec)}${back} (${((this.now() - t0) / 1000).toFixed(1)} s)`);
      return 'ok';
    } finally {
      await this.d.skills.closeContainer(w.view);
    }
  }

  /**
   * Track RF49: a box step's box that did not come back and still stands with something in it goes into the report
   * (UnloadReport.standing: the end line says it with what it holds); `recover` and the next box job pick it up.
   */
  private noteStanding(rep: UnloadReport, at: Vec3 | undefined, why: string): void {
    if (!at || !this.boxes.standing.has(`${at.x},${at.y},${at.z}`)) return;
    const holds = this.boxes.heldAt(at);
    if (!holds) return;
    (rep.standing ??= []).push({ at: { ...at }, holds, why });
    this.log.info(`unload: a box of ${holds} left standing at ${at.x} ${at.y} ${at.z} (${why}): I break it and pick it up when I am near it again`);
  }

  // ---- tidy: the home chests' own full boxes' worth ----------------------------------------------

  /**
   * Track RF46 (Realm check 43): the first tidy step the plan's deposits would leave due at a chest whose spare is not
   * carried: each target's record with the moves added (a full stack moved is one full stack more there), the tidy
   * planned on those records. Undefined: none, or its spare is carried.
   */
  private tidyAfter(): { chest: string; item: string; spare: string; at: Vec3 } | undefined {
    const moves = this.plan(false, undefined, { on: false }).moves;
    if (moves.length === 0) return undefined;
    // Track RF50 (Realm check 46): the full stacks the deposit leaves there by its own way of laying items down
    // (depositFullStacks: the partial stacks there topped up first, then new stacks), counted as the tidy step counts them
    // (ChestRecord.fullStacks: partial stacks never count). Before, the moves' sum in whole stacks: a deposit that only
    // tops up the partial stacks there makes fewer new full stacks than that. And the record the tidy plans on after a
    // deposit read the window's slots as they were at its open (`remember`): on the Realm a forecast of 27 full stacks of
    // carrot found no tidy step after the deposit (1 816 loose there) and the box was carried out and back.
    const add = new Map<string, Map<string, number>>();
    for (const m of moves) {
      const a = add.get(m.to) ?? new Map<string, number>();
      a.set(m.name, (a.get(m.name) ?? 0) + m.count);
      add.set(m.to, a);
    }
    const records = this.records().map((r) => {
      const a = add.get(chestKey(r));
      if (!a) return r;
      const fullStacks = { ...(r.fullStacks ?? {}) };
      const contents = { ...r.contents };
      for (const [name, n] of a) {
        fullStacks[name] = depositFullStacks({ full: fullStacks[name] ?? 0, loose: contents[name] ?? 0, room: r.room[name] ?? 0 }, n, maxStackOf(name));
        contents[name] = (contents[name] ?? 0) + n;
      }
      return { ...r, fullStacks, contents };
    });
    const step = this.plan(false, undefined, { tidy: true, records }).steps.find((x) => x.kind === 'box' && x.spare !== 'carried' && add.has(x.chest));
    if (step?.kind !== 'box') return undefined;
    const at = planChests(records).find((c) => c.key === step.chest)?.pos;
    return at ? { chest: step.chest, item: step.item, spare: step.spare, at } : undefined;
  }

  /**
   * Track RF46 (Realm check 43), docs/dev/home.md "Boxing": before the walk to a far chest whose deposit leaves a tidy step
   * due there (27 full stacks of a kind: tidyAfter), the empty box for it is taken from the chest of spares while the bot
   * is near it, and kept for the tidy (`keepSpares`; carried, it serves the step). On the Realm a farm's trip home walked
   * from home out to the field's chest, back to the chest of spares at home for the tidy's box and out again. Only when
   * the chest of spares is nearer the bot than the far chest and SPARE_FIRST_FAR or more from it.
   */
  private async spareFirst(rep: UnloadReport, cancelled: () => boolean): Promise<'interrupted' | undefined> {
    if (this.d.building?.()) return undefined; // (no tidy while a build runs)
    for (let i = 0; i < 2; i++) {
      const due = this.tidyAfter(); // (its spare is carried once a box is taken: keepSpares)
      const here = this.d.position();
      if (!due || !here) return undefined;
      const src = planChests(this.records()).find((c) => c.key === due.spare && c.boxes.empty > 0);
      if (!src) return undefined;
      const far = Math.hypot(src.pos.x - due.at.x, src.pos.z - due.at.z);
      if (far < SPARE_FIRST_FAR || Math.hypot(src.pos.x - here.x, src.pos.z - here.z) >= Math.hypot(due.at.x - here.x, due.at.z - here.z)) return undefined;
      const at = `${due.at.x} ${due.at.y} ${due.at.z}`;
      // Track RF49 (Realm check 45): the reason worked out again at the chest, from the inventory of that moment (on the
      // Realm the carrots were gone by then and the line still said `its deposit leaves 27 full stacks of carrot to box`)
      let now = due;
      // Track RF51 (Realm check 47): a full hotbar takes the box into a main slot when the deposit frees 2 slots or more
      // (one for a hotbar stack moved out at the chest, one the box leaves); before, no box was taken (`no free hotbar
      // slot ...`) and after the deposit at the far chest the bot walked back to the chest of spares and out again
      const freed = this.depositFrees();
      const mainOk = !this.hotbarRoom() && freed >= 2;
      const r = await this.takeSpare(
        src,
        rep,
        cancelled,
        () => {
          const again = this.tidyAfter();
          if (again?.chest !== due.chest || again.item !== due.item) return `the deposit no longer leaves 27 full stacks of ${due.item} to box there`;
          now = again;
          return undefined;
        },
        mainOk,
      );
      if (cancelled()) return 'interrupted';
      if (typeof r === 'string') {
        this.log.info(`unload: no box taken before the walk to ${at}: ${r}`);
        return undefined;
      }
      this.tidySpares++;
      this.log.info(`unload: took an empty box from ${src.pos.x} ${src.pos.y} ${src.pos.z} before the walk to ${at} (${plural(Math.round(far), 'block')} on): its deposit leaves 27 full stacks of ${now.item} to box${r >= 9 ? `; into the main inventory (the hotbar is full; the deposit frees ${plural(freed, 'slot')})` : ''}`);
    }
    return undefined;
  }

  /**
   * Tidy steps (MAX_TIDY_STEPS at most; the planner stops when no spare is left): 'ok', or 'interrupted'. A failed
   * step's kind is not tidied again in this run; what it left in the inventory goes back into the chests.
   */
  private async tidySteps(rep: UnloadReport, cancelled: () => boolean, skip: Set<string>): Promise<string> {
    if (this.d.building?.()) return 'ok'; // decision 0166: stored stock never moves by itself while a build runs
    for (let n = 0; n < MAX_TIDY_STEPS; n++) {
      if (cancelled()) return 'interrupted';
      const step = this.plan(false, undefined, { tidy: true, skip }).steps.find((x) => x.kind === 'box');
      if (step?.kind !== 'box') break;
      const r = await this.boxStep(step, rep, cancelled); // a failure puts back what it took (boxStep)
      if (r === 'interrupted') return r;
      if (r === 'ok' && step.spare === 'carried' && this.tidySpares > 0) this.tidySpares--; // (Track RF46: used; RF49: the owed ones too)
      if (r !== 'ok') {
        this.log.info(`unload: tidy ${step.item} in ${step.chest}: ${r}`);
        skip.add(step.item);
        // not again until that chest is read anew (the chore would retry it every 10 minutes)
        const [x, y, z] = step.chest.split(',').map(Number);
        const at = this.d.memory().get({ x: x!, y: y!, z: z! })?.readAt;
        if (at !== undefined) this.tidyFailed.set(`${step.chest}|${step.item}`, at);
        await this.boxes.fetchLeft(cancelled);
      }
    }
    await this.boxes.fetchLeft(cancelled);
    return cancelled() ? 'interrupted' : 'ok';
  }

  private async doTidy(cancelled: () => boolean): Promise<UnloadReport> {
    const t0 = this.now();
    const r0 = this.requests();
    const rep: UnloadReport = { ok: false, moved: [], kept: [], left: [], boxes: 0, emptied: 0, chests: 0, requests: 0, shared: 0, ms: 0, boxed: [], filled: [] };
    this.takeOwed(); // Track RF49: an owed box serves the tidy step it was taken for
    const settled = this.d.home() ? await this.settleDebts(rep, cancelled) : 'no_home';
    const r = settled === 'ok' ? await this.tidySteps(rep, cancelled, new Set()) : settled;
    this.leaveOwed('tidy');
    rep.ok = r === 'ok';
    if (r !== 'ok') rep.reason = r;
    rep.shared = this.requests() - r0;
    rep.ms = this.now() - t0;
    // (Track RF49: a box left standing with something in it is said with what it holds, never `nothing boxed`)
    const stood = standingLine(rep);
    this.log.info(`tidy: ${rep.boxed?.length ? unloadLine(rep) : (stood ?? 'nothing boxed')}${rep.reason ? ` (${rep.reason})` : ''}`);
    return rep;
  }

  // ---- fill steps: full boxes out of what the bot carries ---------------------------------------

  /** Items of `item` loose in the inventory. */
  private looseCount(item: string): number {
    return this.d.inventory.slots.slice(0, 36).reduce((a, s) => a + (s?.name === item ? s.count : 0), 0);
  }

  /** The (slot, count) pairs of `item` for the spare: `want` items at most, fullest stacks first, the throwaway reserve held back. */
  private fillMoves(item: string, want: number): { slot: number; count: number; name: string }[] {
    const slots = this.slots();
    const have = slots.filter((s) => s.name === item);
    let allowed = Math.min(want, have.reduce((a, s) => a + s.count, 0) - this.holdOf(item)); // Track BJ: the crop and seed reserve too
    const out: { slot: number; count: number; name: string }[] = [];
    for (const s of [...have].sort((a, b) => b.count - a.count || a.slot - b.slot)) {
      if (allowed <= 0) break;
      const n = Math.min(s.count, allowed);
      out.push({ slot: s.slot, count: n, name: item });
      allowed -= n;
    }
    return out;
  }

  /** The carried box to take `item` out of: a bot_loot box (with `all` any full one; never the fireworks box, never `spare`), the most of it first. */
  private fillSource(item: string, spare: number, all: boolean): number | undefined {
    const owed = this.owedSlots(); // Track BJ
    const boxes = carriedBoxes(this.d.inventory, this.keepName(), this.d.flightBoxSlot?.()).filter((b) => b.slot !== spare && !owed.has(b.slot) && !b.flightKit && !b.unknown && b.used > 0 && (b.named || all) && (b.contents[item] ?? 0) > 0);
    return boxes.sort((a, b) => (b.contents[item] ?? 0) - (a.contents[item] ?? 0) || a.slot - b.slot)[0]?.slot;
  }

  /**
   * One `fill` step: a spare (carried, else out of `step.spare`), then rounds until it holds 27 full stacks of the item:
   * while the loose stacks (the reserve held back) do not cover what it lacks and a carried box holds more, that box is
   * placed and only that item taken out of it (two inventory slots stay free, as when emptying); else the spare is placed
   * next to the bot, filled, broken and picked up. Then the full box goes into `step.chest`. A failure before the store
   * takes the items back out of the spare (best effort: what stays in it makes it a full box like any other, stored in
   * the box chest or, with `all`, emptied); a spare that is not picked up again is walked to at once. A target found
   * full after all (an old memory) gets the box stored where the overflow's boxes go.
   */
  private async fillStep(step: Extract<UnloadStep, { kind: 'fill' }>, rep: UnloadReport, cancelled: () => boolean, all: boolean): Promise<string> {
    const t0 = this.now();
    const target = planChests(this.records()).find((c) => c.key === step.chest);
    if (!target) return 'the chest is not known any more';
    const max = maxStackOf(step.item);
    const full = BOX_SLOTS * max;
    // 0. can the rounds complete the box? a take keeps 2 slots free while the box stands (its own slot one of them):
    // (free - 1) stacks a take, then a fill; too little room: put off (the caller unloads the other items first)
    const free = this.boxes.freeSlots().length - (step.spare === 'carried' ? 0 : 1);
    const fromBoxes = full - this.fillMoves(step.item, full).reduce((a, m) => a + m.count, 0);
    if (fromBoxes > 0) {
      const per = (free - 1) * max;
      if (per <= 0 || 2 * Math.ceil(fromBoxes / per) + 1 > MAX_FILL_ROUNDS) return `defer: ${free} free inventory slots are too few to take ${fromBoxes} ${step.item} out of the boxes within ${MAX_FILL_ROUNDS} rounds`;
    }
    // 1. the spare box
    let box = step.spare === 'carried' ? this.carriedSpare() : undefined;
    let from = 'my inventory';
    if (box === undefined) {
      const src = planChests(this.records()).find((c) => c.key === step.spare && c.boxes.empty > 0) ?? (() => {
        const b = this.boxChest();
        return b ? { pos: { x: b.x, y: b.y, z: b.z }, kind: b.kind } : undefined;
      })();
      if (!src) return 'no spare shulker box';
      const r = await this.takeSpare(src, rep, cancelled);
      if (typeof r === 'string') return r;
      box = r;
      from = chestName(this.d.memory().get(src.pos) ?? unreadRecord(src.pos, src.kind));
    }
    let spare = box;
    const inBox = (): number => shulkerContents(this.d.inventory.rawItem?.(0, spare))[step.item] ?? 0;
    // a failure takes the items back out of the spare; what stays (no room) goes into the item's chest with the box,
    // never a partly filled box into the chest of spares
    const fail = async (why: string): Promise<string> => {
      if (why === 'interrupted' || cancelled() || shulkerSlotsUsed(this.d.inventory.rawItem?.(0, spare)) === 0) return why;
      const r = await this.boxes.takeOut(spare, rep, cancelled);
      this.log.info(`unload: fill a box of ${step.item}: ${why}; its items taken back out of the spare: ${r}`);
      if (r === 'interrupted') return r;
      const still = [...this.boxes.boxKeys()].find((i) => !this.boxes.namedAt(i) && Object.keys(shulkerContents(this.d.inventory.rawItem?.(0, i))).join() === step.item);
      if (still !== undefined && r !== 'emptied') {
        const st = await this.storeBox(target.pos, target.kind, still, cancelled, rep);
        if (typeof st === 'string') this.log.info(`unload: fill a box of ${step.item}: the partly filled box into ${step.chest}: ${st}`);
      }
      return why;
    };
    // the reserve of a throwaway kind may grow as items come out of the boxes: take that much more
    const r0 = this.reserve() ?? DEFAULT_THROWAWAY_MIN;
    const reserveGap = (): number => (THROWAWAY_BLOCKS.includes(step.item) ? Math.max(0, r0 - [...heldBack(this.slots(), { reserve: r0 }).throwaway.values()].reduce((a, n) => a + n, 0)) : 0);
    // 2. rounds
    let took = 0;
    let rounds = 0;
    for (let round = 0; round < MAX_FILL_ROUNDS; round++) {
      if (cancelled()) return 'interrupted';
      const need = full - inBox();
      if (need <= 0) break;
      const loose = this.fillMoves(step.item, need).reduce((a, m) => a + m.count, 0);
      const src = loose < need ? this.fillSource(step.item, spare, all) : undefined;
      if (src !== undefined && this.boxes.freeSlots().length >= 2) {
        const before = this.looseCount(step.item);
        const r = await this.boxes.takeOut(src, rep, cancelled, { item: step.item, want: need - loose + reserveGap() });
        if (r === 'interrupted') return r;
        const got = this.looseCount(step.item) - before;
        took += Math.max(0, got);
        if (got > 0) continue;
        if (loose === 0) return fail(`taking ${step.item} out of a box: ${r}`);
      }
      if (loose === 0) return fail(`not enough ${step.item}`);
      const hb = await this.boxToHotbar(spare, cancelled);
      if (typeof hb === 'string') return fail(hb);
      spare = hb;
      const stacksBefore = Math.floor(inBox() / max);
      // filled next to the bot, broken and picked up again also after a cancel: never left standing; not picked up: walk
      // to it at once (the spare's slot is free, the deposits freed more); never a bot_loot box lying there taken for it
      const put = await this.boxes.putIn(spare, (view) => this.fillMoves(step.item, full - (this.d.skills.snapshot(view)?.counts[step.item] ?? 0)), rep, cancelled);
      if ('reason' in put) return fail(put.reason);
      rounds++;
      if (typeof put.back === 'string') {
        this.noteStanding(rep, put.at, put.back); // Track RF49
        return put.back;
      }
      spare = put.back;
      if (cancelled()) return 'interrupted';
      if (put.moved === 0) return fail(put.open === undefined ? 'the box took nothing' : `open: ${put.open}`);
      if (Math.floor(inBox() / max) <= stacksBefore) return fail('a fill round added no full stack');
    }
    if (inBox() < full) return fail(`the box holds ${inBox()} of ${full} ${step.item}`);
    // 3. the full box into the chest; that chest full after all (the memory was older than the chest): the chest the
    // spare came from, else the emptiest one with a free slot (as the overflow's boxes); else it stays carried (a full
    // box like any other)
    const stored = await this.storeBox(target.pos, target.kind, spare, cancelled, rep);
    let at = stored;
    if (typeof stored === 'string' && stored !== 'interrupted') {
      const partners = partnerKeys(this.records());
      const alt = this.records()
        .filter((r) => r.readAt > 0 && !r.unreachable && r.free > 0 && !isShulkerBox(r.kind) && r.boxes.empty === 0 && !partners.has(chestKey(r)) && chestKey(r) !== chestKey(target.pos))
        .sort((a, b) => b.free - a.free)[0];
      if (alt) {
        this.log.info(`unload: fill a box of ${step.item}: ${chestName(this.d.memory().get(target.pos) ?? unreadRecord(target.pos, target.kind))}: ${stored}; storing it in ${chestName(alt)}`);
        at = await this.storeBox({ x: alt.x, y: alt.y, z: alt.z }, alt.kind, spare, cancelled, rep);
      }
    }
    if (typeof at === 'string') return at;
    (rep.filled ??= []).push({ item: step.item, chest: chestName(at), from, took, rounds, ms: this.now() - t0 });
    this.log.info(`unload: filled a box with ${full} ${step.item} (${took} out of the carried boxes, ${rounds} round${rounds === 1 ? '' : 's'}; the box from ${from}), stored in ${chestName(at)} (${((this.now() - t0) / 1000).toFixed(1)} s)`);
    return 'ok';
  }

  /** Walk to a chest, put the box of `slot` in, refresh its record: the record, or why not. */
  private async storeBox(p: Vec3, kind: string, slot: number, cancelled: () => boolean, rep: { chests: number; requests: number }): Promise<ChestRecord | string> {
    const w = await this.visit(p, kind, cancelled);
    if (!w.ok) return w.reason;
    rep.chests++;
    try {
      const r = await this.d.skills.depositSlots(w.view, [{ slot, count: 1 }]);
      rep.requests += r.requests;
      const rec = this.remember(p, w.record.kind, w.view);
      return r.total > 0 ? rec : `storing the box: ${r.reason ?? 'failed'}`;
    } finally {
      await this.d.skills.closeContainer(w.view);
    }
  }
}

/**
 * Track B12: the reply of `!unload junk`: `unload junk: threw away 320 rotten_flesh, 12 iron_sword from 3 chests; the chests
 * still hold 64 string` (or `no junk in the chests at home`).
 */
export function junkCleanLine(rep: UnloadReport): string {
  if (rep.reason === 'no_home') return 'unload junk: no home set (!home set)';
  if (rep.reason === 'no_chests') return 'unload junk: I know no chest near home yet (!chests scan)';
  const n = rep.cleaned?.chests ?? 0;
  const thrown = rep.dropped ?? [];
  const parts = [thrown.length ? `unload junk: threw away ${junkLine(thrown)}${n ? ` (from ${n} chest${n === 1 ? '' : 's'})` : ' (carried)'}` : 'unload junk: no junk in the chests at home or carried'];
  const total = thrown.reduce((a, x) => a + x.count, 0);
  if (thrown.length > 1) parts[0] += `, ${total} in all`;
  if (rep.cleaned?.left.length) parts.push(`the chests still hold ${junkLine(rep.cleaned.left)}`);
  if (rep.junkWhy) parts.push(`junk: ${rep.junkWhy}`);
  if (rep.reason) parts.push(rep.reason === 'interrupted' ? 'interrupted' : rep.reason);
  let line = parts.join('; ');
  if (line.length > 256) line = `unload junk: threw away ${plural(total, 'item')} of ${plural(thrown.length, 'kind')}${n ? ` from ${plural(n, 'chest')}` : ''}${rep.reason ? `; ${rep.reason}` : ''}`;
  return line;
}

/**
 * Track RF7 (W5): of the kinds the unload meant to move (`planned`: kind -> count carried at the start), how many left the
 * inventory neither into a chest (`moved`) nor by its own throw (`dropped`): `planned - carried now - moved - dropped`, when
 * over 0. A kind the unload's box or fill steps handled is left out (their items come and go through the inventory).
 */
export function goneMeanwhile(planned: ReadonlyMap<string, number>, now: ReadonlyMap<string, number>, rep: Pick<UnloadReport, 'moved' | 'dropped' | 'boxed' | 'filled'>): { name: string; count: number }[] {
  const out: { name: string; count: number }[] = [];
  const stepped = new Set([...(rep.boxed ?? []).map((b) => b.item), ...(rep.filled ?? []).map((f) => f.item)]);
  for (const [name, n] of planned) {
    if (stepped.has(name)) continue;
    const moved = rep.moved.filter((m) => m.name === name).reduce((a, m) => a + m.count, 0);
    const dropped = (rep.dropped ?? []).filter((x) => x.name === name).reduce((a, x) => a + x.count, 0);
    const gone = n - (now.get(name) ?? 0) - moved - dropped;
    if (gone > 0) out.push({ name, count: gone });
  }
  return out;
}

/** `unloaded: 64 coal -> chest 100 63 -48, ...; 1 shulker box filled; kept 16 cobblestone, 1 bread; left 5 dirt (no room)` */
/** Track RF49: the boxes a box step left standing with something in them (UnloadReport.standing), or undefined. */
export function standingLine(rep: Pick<UnloadReport, 'standing'>): string | undefined {
  if (!rep.standing?.length) return undefined;
  return rep.standing.map((b) => `a box of ${b.holds} left standing at ${b.at.x} ${b.at.y} ${b.at.z} (${b.why}); I pick it up when I am near it again`).join('; ');
}

export function unloadLine(rep: UnloadReport): string {
  if (rep.reason === 'no_home') return 'unload: no home set (!home set)';
  if (rep.reason === 'no_chests') return 'unload: I know no chest near home yet (!chests scan)';
  const moved = rep.moved.map((m) => `${m.count} ${m.name} -> ${m.to}`).join(', ');
  const parts = [moved ? `unloaded: ${moved}` : rep.boxed?.length || rep.filled?.length ? 'unloaded: nothing loose' : 'unload: nothing moved'];
  if (rep.compacted) parts.push(rep.compacted); // Track AV/AW
  if (rep.emptied) parts.push(`${rep.emptied} full shulker box${rep.emptied === 1 ? '' : 'es'} emptied`);
  if (rep.boxes) parts.push(`${rep.boxes} shulker box${rep.boxes === 1 ? '' : 'es'} filled and stored`);
  // the fill steps: `boxed 2 full boxes of cobbled_deepslate into chest 1 2 3`
  const fills = new Map<string, { item: string; chest: string; n: number }>();
  for (const f of rep.filled ?? []) {
    const g = fills.get(`${f.item}|${f.chest}`) ?? { item: f.item, chest: f.chest, n: 0 };
    g.n++;
    fills.set(`${f.item}|${f.chest}`, g);
  }
  for (const g of fills.values()) parts.push(`boxed ${g.n} full box${g.n === 1 ? '' : 'es'} of ${g.item} into ${g.chest}`);
  // Track AV: the box steps, the named boxes
  const groups = new Map<string, { item: string; chest: string; from: string; stacks: number; n: number }>();
  for (const b of rep.boxed ?? []) {
    const k = `${b.item}|${b.chest}|${b.from}`;
    const g = groups.get(k) ?? { item: b.item, chest: b.chest, from: b.from, stacks: 0, n: 0 };
    g.stacks += b.stacks;
    g.n++;
    groups.set(k, g);
  }
  for (const g of groups.values()) parts.push(g.n === 1 ? `boxed ${plural(g.stacks, 'stack')} of ${g.item} from ${g.chest} into a shulker (box from ${g.from})` : `boxed ${plural(g.stacks, 'stack')} of ${g.item} from ${g.chest} into ${plural(g.n, 'shulker')} (boxes from ${g.from})`);
  if (rep.emptiedNamed) parts.push(`emptied ${namedBoxesWord(rep.emptiedNamed, rep.keepName)}`);
  // (Track RF39: no zero counts; Track RF61: one kind once, its reasons summed: `kept 208 dirt`, not `16 dirt, 192 dirt`)
  const keptBy = new Map<string, number>();
  for (const k of rep.kept) if (k.count > 0) keptBy.set(k.name, (keptBy.get(k.name) ?? 0) + k.count);
  const kept = [...keptBy].map(([name, n]) => `${n} ${name}`);
  if (rep.namedKept) kept.unshift(namedBoxesWord(rep.namedKept, rep.keepName));
  if (kept.length) parts.push(`kept ${kept.join(', ')}`);
  if (rep.unstored?.length) parts.push(`not stored ${rep.unstored.map((u) => `${u.count} ${u.name}`).join(', ')} (still carried)`); // Track RF46
  if (rep.left.length) {
    const why = (name: string): string => {
      const b = rep.blocked?.find((x) => x.item === name);
      if (!b) return 'no room';
      const at = b.chest.replace(/,/g, ' ');
      return b.why === 'no_spare' ? `no room; chest ${at} is full and no spare shulker box is known` : `no room; chest ${at} is full of boxes`;
    };
    parts.push(`left ${rep.left.map((l) => `${l.count} ${l.name} (${why(l.name)})`).join(', ')}`);
  }
  if (rep.notes?.length) parts.push(...rep.notes); // Track BJ: owed boxes not back yet
  const stood = standingLine(rep); // Track RF49
  if (stood) parts.push(stood);
  if (rep.dropped?.length) parts.push(`threw away ${junkLine(rep.dropped)} (junk)`); // Track B12
  if (rep.gone?.length) parts.push(`${rep.gone.map((g) => `${g.count} ${g.name}`).join(', ')} left the inventory meanwhile (not into a chest)`); // Track RF7
  if (rep.junkWhy) parts.push(`junk: ${rep.junkWhy}`);
  if (rep.reason && rep.reason !== 'no_home' && rep.reason !== 'no_chests') parts.push(rep.reason === 'interrupted' ? 'interrupted' : rep.reason);
  // Track AV: a line past 256 characters (chat cuts there) says `unloaded: 14 stacks into 3 containers` instead of the list
  const line = parts.join('; ');
  if (line.length > 256 && moved) {
    const stacks = rep.moved.reduce((n, m) => n + Math.ceil(m.count / maxStackOf(m.name)), 0);
    const chests = new Set(rep.moved.map((m) => m.to)).size;
    parts[0] = `unloaded: ${plural(stacks, 'stack')} into ${chests} container${chests === 1 ? '' : 's'}`;
    return parts.join('; ');
  }
  return line;
}

/** Track RF46: the unload's line in the game chat at most this many bytes (the whole line goes to the panel and the log). */
export const UNLOAD_SHORT_BYTES = 160;

/**
 * Track RF46 (Realm check 43, docs/chat-style.md "Levels and channels"): the unload's end line for the game
 * chat: what went where in counts (`unloaded: 4 stacks into 1 container; boxed 27 stacks into 1 shulker`), what did not
 * go and why, junk thrown away, the reason of a stop; no kept list (the panel has the whole line). The whole line when it
 * fits UNLOAD_SHORT_BYTES. On the Realm the line in the game was 383 characters.
 */
export function unloadShort(rep: UnloadReport): string {
  const full = unloadLine(rep);
  if (wireSize(full) <= UNLOAD_SHORT_BYTES || rep.reason === 'no_home' || rep.reason === 'no_chests') return full;
  const stacks = rep.moved.reduce((n, m) => n + Math.ceil(m.count / maxStackOf(m.name)), 0);
  const chests = new Set(rep.moved.map((m) => m.to)).size;
  const parts = [stacks > 0 ? `unloaded: ${plural(stacks, 'stack')} into ${chests} container${chests === 1 ? '' : 's'}` : rep.boxed?.length || rep.filled?.length ? 'unloaded: nothing loose' : 'unload: nothing moved'];
  const boxed = (rep.boxed ?? []).reduce((n, b) => n + b.stacks, 0);
  if (boxed > 0) parts.push(`boxed ${plural(boxed, 'stack')} into ${plural(rep.boxed!.length, 'shulker')}`);
  const filled = (rep.filled?.length ?? 0) + rep.boxes;
  if (filled > 0) parts.push(`${plural(filled, 'full box', 'full boxes')} stored`);
  if (rep.unstored?.length) parts.push(`not stored ${rep.unstored.map((u) => `${u.count} ${u.name}`).join(', ')}`);
  if (rep.left.length) parts.push(`left ${rep.left.map((l) => `${l.count} ${l.name}`).join(', ')} (no room)`);
  if (rep.dropped?.some((d) => d.count > 0)) parts.push(`threw away ${junkLine(rep.dropped.filter((d) => d.count > 0))} (junk)`);
  if (rep.reason && rep.reason !== 'no_home' && rep.reason !== 'no_chests') parts.push(rep.reason === 'interrupted' ? 'interrupted' : rep.reason);
  return cutWords(parts.join('; '), UNLOAD_SHORT_BYTES, wireSize);
}
