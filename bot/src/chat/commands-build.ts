// `!build` (wave 9, Track AL; docs/build.md), owner-only like every command: the builder.
//
//   !build fill x1 y1 z1 x2 y2 z2 <block> [fetch]       building fill 5x3x5 cobblestone: 75 to place, ...
//   !build clear x1 y1 z1 x2 y2 z2                      building clear 5x3x5: 75 to dig
//   !build replace x1 y1 z1 x2 y2 z2 <from> <to> [fetch]
//   !build wall x1 y z1 x2 z2 <height> <block> [fetch] | floor x1 y z1 x2 z2 <block> [fetch] | pillar x y z <height> <block> [fetch]
//   !build file <name> [x y z] [0|90|180|270] [skip unknown] [fetch [skip missing]]
//   !build file <name> map [x z | x y z] [valley] [skip unknown] [fetch [skip missing]]   Track B7: a map art on the map grid (skills/build/mapart.ts); valley: Track B8
//                                                       a structure file (.mcstructure, the JSON layer format; Track B2:
//                                                       .schem, .schematic, .litematic, .nbt from Java)
//   !build materials [<build>]                          materials for wall 10x4 cobblestone: 40 cobblestone; need 40 more cobblestone
//                                                       (Track B2: then the bill: what it has, makes and gets, the unknowns)
//   !build files                                        Track B2: the structure files with their size and block count
//   !build status                                       build: 212 / 640 placed, 3 skipped, eta 4 min
//   !build stop                                         stopped build fill 5x3x5 cobblestone: 40 / 75 placed, 0 skipped
//   !build resume                                       Track B3: resuming build file castle at ...: 5120 of 20480 done
//
// A build runs as a user process (tasks/process/build.ts): guard, flee and night pre-empt it, `!pause`
// holds it, `!stop` ends it. Missing blocks refuse the build. Track B2 (ADR 0125): `fetch` works through the
// bill of materials (skills/build/bill.ts) one command at a time, as the owner, through the chat handler: what the
// home chests hold with `!bring ... home`, raw materials with `!get`, then `!craft` for what can be crafted from
// what is carried, `!furnace` when a smelt needs one, `!smelt`, and the crafts that wait on smelted items; the bill is
// made again after each command, and the build starts when nothing is missing.
// Track B3 (ADR 0128): a build over SECTION_CELLS cells, or one whose blocks do not fit in the inventory, is a job
// (skills/build/job.ts) planned and built a section at a time; with `fetch` the bill of the whole build is checked
// first and the blocks come in rounds (what fits), the bot going back to where it left after each. Every build keeps
// its progress (skills/build/progress.ts); `!build resume` goes on with the last one, and a build that was running
// when the bot went away goes on by itself once it is back (`buildResume`).
// Track B6 (ADR 0131): a fetch build runs by itself: a trip farther than flyMin (home for a step done there, back to the
// build) goes the way `!goto` goes (flown when autoFly and the kit allow) and lands off the build; a hold process keeps
// the home chores out from the command to the end, and a take's room never unloads what the build needs; what cannot be
// got reads the home chests again once; a full inventory stows what waits into the carried boxes (never into a box the
// build places) and says so when nothing makes room; `fetch skip missing` builds without what cannot be got.
import { resolve } from 'node:path';
import type { ChatLine } from '../core/text.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { BoxWorkProcess, BuildHoldProcess, BuildProcess, buildKeepsOf, setBuildBoxes, setBuildKeeps, setBuildKinds, setBuildNeed, setBuildStock, type BuildEnd, type BuildKinds } from '../tasks/process/build.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { BaseProcess, PRIORITY, type Process, type ProcessManager, type ProcessStatus, type StopReason } from '../tasks/process/manager.ts';
import { scopeMark } from '../core/scope.ts'; // Track B30
import { fillAtWorldWater } from '../skills/build/bucket.ts';
import { BILL_LINE_MAX, SNOW_ITEMS, billLines, billNeeds, billOf, billSteps, cannotText, carriesSilkTouch, FETCH_NOTHING_MAX, freeSlotsOf, HOME_OUT, HOME_TAKE_FREE, inventoryFullWhy, noRoomFor, UNBOX_FREE, nextFetchStep, packLines, stepTarget, stepWords, stowUndoes, type Bill, type FetchNow, type FetchStep } from '../skills/build/bill.ts';
import { withoutMissing } from '../skills/build/skip.ts'; // Track B6
import { buildDirs, designDir, bytesText, listStructures, loadStructure, placeStructure, type Rotation, type Structure, type StructureFile, type UnknownBlock } from '../skills/build/formats/index.ts';
import { hasDrain } from '../skills/build/drain.ts'; // Track B19
import { BuildJob, buildCells, changedNote, heldLine, heldNow, HELD_SHOWN, layersNote, sectionsOf, type JobDeps, type RoundAsk, type RoundLeft, type Survey, type HeldCell } from '../skills/build/job.ts';
import { columnsOf, comeDown, Keeper, STEP_DROP, waterDrop, WATER_DROP_HEALTH } from '../skills/build/descent.ts'; // Track B22
import { dimensionName, waterWorks } from '../world/dimension.ts'; // Track B22, RF33
import { melts } from '../skills/build/melt.ts'; // Track B17
import { BUILD_GEAR, bucketGear, bucketWanted, looseOnlyItems, materialsLine, materialsOf, reserveWithout, usable, type Materials } from '../skills/build/materials.ts';
import { cellFill, planBuildAsync, planLine, PlanError, refusedLine, type Plan, type PlanOptions } from '../skills/build/plan.ts';
import { cannotLine, endLine, fitEntries, fitLines, FULL_BYTES, FULL_MAX_LINES, materialsFullDense, materialsSummary, MISSING_KINDS, missingKinds, MORE, pageLines, REPLY_LINES, stepsLine, totalsLine, wrapAll, type EndPart } from '../skills/build/reply.ts'; // Track B5
import { BuildProgress, buildProgressFile, fileHash, loadProgress, type ProgressData } from '../skills/build/progress.ts';
import { BuildRunner, CENTRE_OK, etaText, progressLine, SCAFFOLD_PICK, timeLine, UNBOX_MIN, walkwayLine, type BuildWork, type RunnerDeps, type RunnerHooks } from '../skills/build/runner.ts';
import { clickable, type BlockReader } from '../skills/build/sim.ts';
import { BUILD_USAGE, DESIGN_BUILD_USAGE, parseSpec, presetPlace, type SpecContext } from '../skills/build/spec.ts';
import { designPlaces, designSite, type DesignFile } from '../skills/build/design/answer.ts'; // decision 0170
import { PRESETS_DIR, presetPath, presetStructure, shippedPresets, type Preset } from '../skills/build/design/presets.ts';
import { readLayers } from '../skills/build/formats/layers.ts';
import { designPath, loadDesign } from '../skills/build/design/store.ts';
import { undoCells, undoDigs, type UndoCell } from '../skills/build/design/versions.ts';
import { billWords, designBillOf, type DesignBill } from '../skills/build/design/bom.ts'; // Track DG6
import { designNeedNow, designParts, type DesignNeed } from '../skills/build/design/need.ts'; // Track PV1
import { asBlockInfo, siteCellOf } from '../skills/build/design/site.ts';
import { BuildPlannerClient, shapeKey, snapshotBox, snapshotWorld, SNAP_MAX } from '../skills/build/worker.ts';
import { blockId, MAX_BUILD_CELLS, SECTION_CELLS, type BuildBlock, type BuildSpec, type Cell } from '../skills/build/types.ts';
import { resolveBlocks, sameBlock } from '../skills/build/states.ts';
import type { BuildCells } from '../skills/operator/instant.ts';
import { instantAsk, operatorOf } from './commands-operator.ts';
import { roleAllows } from '../core/role.ts';
import { CREATIVE_FIRST_ID, CreativeTaker, type CreativeTake } from '../skills/build/creative.ts'; // Track B33
import { isCreativeMode } from '../world/creative.ts';
import { StackRequests, sureInventory, type ScreenContainers } from '../skills/survival/screen.ts';
import { isShulkerBox, maxStackOf, shulkerSlotsUsed } from '../skills/container/chest.ts';
import { BOX_FOODS, FOODS } from '../skills/survival/eat.ts'; // Track B9: the kit is never parked
import type { ChainOptions } from '../skills/craft/chain.ts';
import type { RecipeIndex } from '../skills/craft/recipes.ts';
import { craftLine } from '../skills/craft/crafter.ts'; // Track B43: a shaft's ladders crafted
import { furnacesCarried } from '../skills/food/furnace.ts';
import { sourceRecords } from '../skills/home/bring.ts';
import { marksFor, reprobeLine } from '../skills/home/logistics.ts';
import { planChests } from '../skills/home/memory.ts'; // Track B27: a park's first chest (parkFirst)
import type { ChestRecord } from '../world/cache/chests.ts';
import { keptItem, placeStacks } from '../skills/home/unloader.ts';
import { supplyOf } from '../skills/supply/supply.ts'; // Track BJ
import { THROWAWAY_BLOCKS } from '../skills/survival/keeper.ts';
import { canHarvestWith } from '../skills/items/obtain.ts'; // Track B3: the scaffold tool
import { isWorn, keptForMending, usableSlots } from '../skills/items/wear.ts';
import { survivalKitOf } from './commands-survival.ts';
import { junkPickup, type JunkItem, type JunkOptions } from '../skills/inventory/junk.ts';
import { ownedGearSlots } from '../skills/inventory/owned.ts';
import { DEFAULT_JUNK } from '../skills/survival/keeper.ts';
import { WINDOW_ARMOR } from '../skills/survival/armour.ts';
import type { ItemStack, Vec3 } from '../world/types.ts';
import { pointsOf, STOCK_HOME_NEAR } from '../skills/food/stock.ts'; // Track B21: a far build's food
import { buildFoodStep, FOOD_ROUND_RETRY_MS, homeFoodPoints, homeFoodTakes, STARVE_STOP_HEALTH, type BuildFoodStep } from '../skills/build/food.ts'; // decision 0154 addendum
import { DEFAULT_TOOL_WEAR_LIMIT, durabilityLeft } from '../skills/survival/tools.ts'; // Track B21
import type { Logger } from '../log.ts';
import { craftControlOf } from './commands-craft.ts';
import { farmerOf } from './commands-farm.ts';
import { homeControlOf } from './commands-home.ts';
import { flyControlOf } from './commands-fly.ts';
import { cellKey } from '../skills/nav/grid.ts'; // Track B15: a build's placed cells as the navigator's keys // Track B15: a trip's walk says the flight's recorded refusal
import { smeltControlOf } from './commands-smelt.ts';
import { groundTop, remadeText, resumeSupports, stableNote, standsAbove } from '../skills/build/mapart.ts'; // Track B7, B8, B30, B31
import { worldSource } from '../skills/terrain/query.ts'; // Track B7
import { keptCounts, keptNote, keptSet, keptSlots, type KeptSlot } from '../skills/build/kept.ts'; // Track F23
import { boxStacks, spareTools, wholeBoxes, wornTools, type RoomBox } from '../skills/build/room.ts'; // decision 0167
import { flightKitMemoryOf } from '../skills/fly/kit.ts'; // Track F23: the slot `!fly box` named
import { keepBoxNameOf } from '../skills/home/boxing.ts'; // Track F23: the bot's own named boxes
import { at as atLevel, type LineTag, type TagLike } from '../core/levels.ts'; // which line goes first (decision 0164)
import { upkeepFor } from './commands-repair.ts'; // Track K9: the upkeep decision at the start and the fetch rounds
import type { UpkeepDone, UpkeepUse } from '../tasks/process/repair.ts';
import { CHAT_END_BYTES, cutWords, moreList, plural, wireSize } from '../core/style.ts';
import { secondsWords } from '../tasks/xp-plan.ts';

/**
 * Track RF57 (Realm check 53): the start line's estimate: digs at about BUILD_DIG_PER_MIN, placings at about
 * BUILD_PLACE_PER_MIN (RC53 on the Realm: dig-outs at 38 and 45 a minute, a preset's 144 blocks at 221 a minute in its
 * section, with its fetch rounds besides). `then`: the blocks a dig-out's design or preset places after it.
 */
export const BUILD_DIG_PER_MIN = 40;
export const BUILD_PLACE_PER_MIN = 150;
export function buildEta(kind: string, work: number, then = 0, fetch = 0): string {
  const dig = kind === 'clear' ? work : 0;
  const place = (kind === 'clear' ? 0 : work) + then;
  return `about ${secondsWords((dig * 60) / BUILD_DIG_PER_MIN + (place * 60) / BUILD_PLACE_PER_MIN + fetch).replace(/^about /, '')}${then || fetch ? ' in all' : ''}`;
}

/**
 * Track RF58 (Realm check 54): a build's label in the game chat: a design copy's name without the place it carries
 * (`starter_house_west_of_oak_at_20225_m494` is `starter_house_west_of_oak`) and then without the place said again (`at
 * 20222 95 -497 (180)`); the panel and the log keep the whole label. Other labels as they are.
 */
export function chatLabel(label: string): string {
  const m = /^(.*?)_at_m?\d+(?:_m?\d+){1,2}(\b.*)$/.exec(label);
  if (!m) return label;
  return `${m[1]}${m[2]!.replace(/^ at -?\d+ -?\d+ -?\d+(?: \(\d+\))?/, '')}`;
}

/**
 * Track RF58: a done build's end line in the game chat (LineTag.end): the chat label, the count without `0 skipped`,
 * the time; the rate, the sections and the notes stay in the panel's whole line. On the Realm the lines were 97 to 179
 * bytes, the copy's name and its place said twice.
 */
export function buildDoneShort(label: string, progress: string, secs: number): string {
  return `build ${chatLabel(label)}: done, ${progress.replace(/, 0 skipped$/, '')} in ${secs.toFixed(0)} s`;
}

/** Track RF58: a fetch's own time: the home chests probed and read, the first walk (s). */
export const BUILD_FETCH_BASE_S = 10;
/** Track RF58: a fetch's time for each kind of block it gets (a take, a craft or a walk of its own, s). */
export const BUILD_FETCH_KIND_S = 5;

/** Track RF59: what a bill lacks: its blocks it makes or cannot get (`need`), the raw materials it gets or cannot (`inputs`). */
export interface BillLacks {
  need: Map<string, number>;
  inputs: Map<string, number>;
}

/**
 * Track RF59 (Realm check 55): what the bill lacks, for the probe of the home chests marked unreachable (reprobe): the
 * build's items it must make or cannot get, and the materials it gets or cannot (made of them). Empty when the carried
 * blocks, the boxes and the read home chests cover it.
 */
export function billLacks(bill: Pick<Bill, 'items' | 'get' | 'cannot'>): BillLacks {
  const need = new Map<string, number>();
  for (const i of bill.items) if (i.make + i.short > 0) need.set(i.item, i.make + i.short);
  const inputs = new Map<string, number>();
  for (const g of [...bill.get, ...bill.cannot]) if (!need.has(g.item)) inputs.set(g.item, (inputs.get(g.item) ?? 0) + g.n);
  return { need, inputs };
}

/**
 * Track RF58 (Realm check 54): the fetch's part of a build's estimate: the kinds of the blocks still to place that are
 * not carried in full (`need` by block name, `carried` the loose count of a name), BUILD_FETCH_BASE_S and
 * BUILD_FETCH_KIND_S each; 0 when everything is carried. On the Realm the house took 127 s against `about 80 s` (a fetch of
 * 35 s: 8 commands in 4 trips for 5 kinds) and the shed 168 s against `about 2 min` (34 s of fetch).
 */
export function fetchSeconds(need: ReadonlyMap<string, number>, carried: (name: string) => number): number {
  let kinds = 0;
  for (const [name, n] of need) if (carried(name) < n) kinds++;
  return kinds ? BUILD_FETCH_BASE_S + kinds * BUILD_FETCH_KIND_S : 0;
}
import { BuildUpkeep } from './build-upkeep.ts'; // Track K9
import { designCommandOf } from './commands-design.ts'; // Track BD2: `!build design <name> at <place>` (the copy made there)

/** A build's line that needs the owner (out of blocks, cut off, nothing fetched, a fetch stopped): before any reply (decision 0164). */
export const BUILD_ALERT: LineTag = { level: 'quiet', priority: 'alert' };

/** Track B27: the radius of the miner's scan (skills/mine/miner.ts, 32 by default): what a `!get` mines round the bot. */
export const GET_SCAN = 32;

/**
 * Track B27: the home chest a park of these stacks opens first when it starts from `here`, as the park chooses it
 * (logistics.ts doPark: the chests the unload's rules put the stacks in, decision 0166, the nearest first; no shulker
 * box block). Undefined when no read chest takes any. A park's trip home ends there, not at the home point.
 */
export function parkFirst(stacks: readonly { slot: number; name: string; count: number }[], records: readonly ChestRecord[], here: Vec3 | undefined): Cell | undefined {
  if (stacks.length === 0) return undefined;
  const chests = planChests(records).filter((c) => !isShulkerBox(c.kind));
  const placed = placeStacks(stacks, chests, here);
  const list = chests.filter((c) => placed.has(c.key));
  if (here) list.sort((a, b) => Math.hypot(a.pos.x - here.x, a.pos.z - here.z) - Math.hypot(b.pos.x - here.x, b.pos.z - here.z));
  const p = list[0]?.pos;
  return p && { x: p.x, y: p.y, z: p.z };
}
/** decision 0170: a design or a preset in the world, as the builder's parts see it. */
/** decision 0170: a dig-out or site work part that made progress runs again by itself, this many rounds at most. */
export const DESIGN_PART_ROUNDS = 8;

interface PlacedParts {
  kind: 'design' | 'preset';
  name: string;
  /** Its structure's blocks in the world. */
  places: BuildBlock[];
  /** The cells it may dig (partsLeft reads which still need it). */
  digs: Cell[];
  /** Its site work's blocks (a preset has none). */
  site: BuildBlock[];
  /** decision 0170 addendum: cells another version of the design built that this one does not want (dug when they hold that block). */
  undo?: UndoCell[];
  at: Cell;
  rotation: Rotation;
  /** Its structure's file (the design's or the preset's). */
  file: string;
  /** The command that builds it again (its next part). */
  command: string;
  /** Read again (its file, the world as it is then). */
  again: () => PlacedParts | undefined;
}

/**
 * Track B37: `!build status` and `!build stop` while an instant build runs and the builder's own build is idle (they
 * answered `build: idle` and `build: nothing to stop`): its progress line to say, `stop` (the owner's), or undefined
 * (the builder answers).
 */
export function instantBuildWord(args: readonly string[], job: { name: string; status(): { line: string } } | undefined, builderIdle: boolean, owner: boolean): { say: string } | 'stop' | undefined {
  const word = args.length === 1 ? args[0]!.toLowerCase() : '';
  if ((word !== 'status' && word !== 'stop') || job?.name !== 'build' || !builderIdle) return undefined;
  if (word === 'status') return { say: `build: ${job.status().line.replace(/^build /, '')}` };
  return owner ? 'stop' : undefined;
}

/**
 * Track RF13: `!build status` while nothing runs and an instant build stopped short waits for `!build resume` (the
 * builder's own build not newer, as the resume decides): its name, how far it got and what goes on; else undefined
 * (the builder's `build: idle (last: ...)` named the survival build before it).
 */
export function instantStoppedWord(rec: { what: string; at: number; stop?: string } | undefined, own: { state: string; at: string } | undefined): string | undefined {
  if (!rec || (own && own.state !== 'done' && Date.parse(own.at) > rec.at)) return undefined;
  return `build: idle; ${rec.what} instantly stopped${rec.stop ? ` at ${rec.stop}` : ''}: !build resume carries on, !undo puts back what changed`;
}

/** The build's start line: a reply, also for a build the queue started (decision 0164). */
export const BUILD_START: LineTag = { level: 'normal', priority: 'reply' };
/**
 * Track DG6: a build refused before it starts, said where the player sees it (the chat's quiet level) also when the
 * command was not typed (a design's next part, the queue): its first line; the rest is in the panel's build card.
 */
export const BUILD_REFUSED: LineTag = { level: 'quiet', priority: 'reply' };

export const BUILD_HELP = "fill|clear|replace|wall|floor|pillar|file|design|preset ... [fetch [skip missing]]; design|preset|file ... instant (op'd: the game's commands); materials, files, status, stop, resume, more [page] (builds walls, floors, boxes, saved structures)";
/** Track B3: after the bot is back, this long before a build that was running goes on (the chunks come in). */
const RESUME_DELAY_MS = 5000;
/** Track B3: a build that was running goes on by itself only while the bot is within this many blocks of its box (sideways). */
export const AUTO_RESUME_NEAR = 128;
/** Track B17 (decision 0146): snow this near the bot counts as known for `!get snowball` (the mine's scan radius). */
export const SNOW_NEAR = 32;
/** How long `fetch` works in all (ms). */
const FETCH_TIMEOUT_MS = 60 * 60_000;
/** How long one fetch command may run (a furnace smelts 64 items in 640 s). */
const FETCH_STEP_MS = 20 * 60_000;
/** Commands one fetch runs at most. */
const MAX_FETCH_STEPS = 40;
/** Track B15 (decision 0144): the take and stow pairs a round's share of the boxes' room is sized to (well within MAX_FETCH_STEPS). */
const ROUND_PAIRS = 12;
/** decision 0167: box visits a round that makes room at home spends on a full box's stacks at most (a stack or more each). */
export const ROOM_CYCLES = 6;
/** Track B15: what a job keeps carried for its own steps: the table its crafts use, the fuel its smelts burn. */
const JOB_CARRIED = ['crafting_table', 'coal', 'charcoal'];
/**
 * Track B16 (decision 0145): how long a fetch build refused after its plan stays the owner's build for the home chores
 * (buildKinds): an hour, the time to bring or make what was missing and run the command again; after it the chores
 * use the boxes and items again, so a build given up in chat does not hold them for good.
 */
export const REFUSED_KEEP_MS = 60 * 60_000;
/**
 * Track B16 (decision 0145): after a drop, how long a start or a fetch round waits for the bot to be back in the world
 * (BuildHost.ready) before it ends with the line that `!build resume` or the same command goes on: the reconnect's
 * first five tries come within 31 s (connection/backoff.ts: 1, 2, 4, 8, 16 s) and a spawn takes a few seconds more.
 */
export const READY_MS = 60_000;
/** Track B16: the wait after a spawn before the world counts as read again (chunks, the inventory, the boxes' contents). */
export const READY_SETTLE_MS = 5000;
/** Track B16: drops in a row while the home chests are read again before the start or round gives up. */
const BACK_TRIES = 3;
const FETCH_POLL_MS = 1000;
/** How long a dispatched command has to show its process. */
const FETCH_START_MS = 3000;
/** Processes a fetch command may start (commands-get GET_PROCESSES, !bring, !craft, !furnace, !smelt). */
const FETCH_PROCESSES = new Set(['gather', 'mine', 'food', 'kill', 'bring', 'craft', 'furnace', 'smelt']);
/** Unknown blocks `!build materials` names one a line. */
const MAX_UNKNOWN_LINES = 8;
/** Track B3: within this many blocks of home a fetch step is not tried again at home. */
const HOME_NEAR = 6;

/** Track B2: what the bill of materials reads besides the inventory (the task's crafter, smelter and chest memory). */
export interface BillContext {
  recipes?: Pick<RecipeIndex, 'byOutput'> & Partial<Pick<RecipeIndex, 'outputs2'>>;
  chain?: ChainOptions;
  /** A furnace stands where `!smelt` looks, or one is carried. */
  furnaceNear(): boolean;
  /** Items in the home chests (the chest memory). */
  home(): Map<string, number>;
  /**
   * Track B17 (decision 0146): a snow block or snow layer the bot knows near it that `!mine snow` may dig (the world
   * model, outside the base's protectRadius), not a cell `skip` names (the build's own).
   */
  snowNear?(skip: (c: Cell) => boolean): boolean;
  /** Track B20 (decision 0149): the dimension the bot is in (a block of another one is not mined: catalog.ts notGotIn). */
  dimension?(): number;
  /**
   * Track B27: the bot stands so deep in the base (protectRadius of home) that a `!get` mines nothing: every block of
   * the miner's scan round it (GET_SCAN) is protected (FetchNow.inBase).
   */
  inBase?(): boolean;
}

/** What the controller needs from the bot (faked in the unit tests). */
export interface BuildHost {
  world: BlockReader;
  position(): Cell | undefined;
  inventory: { count(name: string): number };
  /** Track B2: the inventory slots (the bill's pool, the fetch's craft checks); without it the bill reads only `inventory`. */
  slots?(): readonly (ItemStack | null | undefined)[];
  /** Track BJ: items of a kind inside the carried shulker boxes (the task's Supply); the materials count them. */
  boxed?(name: string): number;
  /** Track B2: recipes, the furnaces and the home chests for the bill. */
  bill?(): BillContext | undefined;
  /** Track B2: the structure files (`!build files`). */
  files?(): { files: StructureFile[]; more: number };
  throwawayMin(): number;
  scaffold(): boolean;
  /** Track B22 (decision 0160): JobDeps.keepMode, waterReady and comeDown (the `buildScaffoldKeep` setting, the water descent). */
  keepMode?(): 'map' | 'on' | 'off';
  waterReady?(): boolean;
  comeDown?: JobDeps['comeDown'];
  /** Track B28 (decision 0169): JobDeps.walkways (the buildWalkways setting). */
  walkways?(): boolean;
  /** Track B35 (decision 0171): the buildRise setting (0: off). */
  rise?(): number;
  /** Track B1: a block's collision boxes by name and states (the world registry), for the planner's stands. */
  shapeOf?: (name: string, states: Readonly<Record<string, unknown>> | undefined) => readonly (readonly number[])[] | undefined;
  processes: Pick<ProcessManager, 'add' | 'stop' | 'find' | 'userProcesses'>;
  /** A runner for a plan (wired to the bot's skills); Track B3: with a large build's hooks. */
  runner(plan: Plan, hooks?: RunnerHooks): BuildRunner;
  /** Run a chat command as the owner who typed `line` (no prefix). */
  dispatch(line: ChatLine, command: string): void;
  /** Load a structure file by name. */
  load(name: string): Structure & { file?: string };
  /** decision 0170: a design `!design` saved, by name, with its file (none: no such design, or no designs folder). */
  design?(name: string): (DesignFile & { file: string; undo?: UndoCell[] }) | undefined;
  /** decision 0170: a preset that ships with the bot, by name, with its file. */
  preset?(name: string): (Preset & { file: string }) | undefined;
  say(m: string, tag?: TagLike): void;
  log: Logger;
  /** Tests: the fetch's clock and wait. */
  now?(): number;
  sleep?(ms: number): Promise<void>;
  /** Track B3: plan one section of a large build (the planner worker); default planBuildAsync on `world`. */
  planSection?(spec: BuildSpec, o: PlanOptions): Promise<Plan>;
  /** Track B3: the `buildColumnMax` setting (default 6). */
  columnMax?(): number;
  /**
   * Track B3: walk near a cell (back to the build after a fetch round). Track B6 (decision 0131): a trip farther than
   * `flyMin` goes the way `!goto` goes (flown when autoFly, the kit and the distance allow), aimed at `land` when given
   * (off the build), then walked near the cell; `why` names the trip in the log.
   */
  approach?(c: Cell, o?: { land?: Cell; why?: string; r?: number; failed?: (why: string) => void }): Promise<boolean>;
  /** Track B6: the `flyMin` setting (a trip farther than this may fly; default: no trip flies). */
  flyMin?(): number;
  /**
   * Track B6: read the home chests again (forced, the "fresh" ones too) when they are in reach: what the bill says
   * cannot be got may be in a chest the memory read before it changed. The scan's line, or undefined (not in reach).
   */
  rescan?(): Promise<string | undefined>;
  /**
   * Track RF56: the home containers marked unreachable from somewhere else than where the bot stands now (markedAway)
   * probed again and read when a walk reaches them, when home is in reach. The scan's line, or undefined (none such,
   * or not in reach). Track RF59: only the marks whose last read holds what the bill lacks (`lacks`: billLacks), by
   * plans (a plan that proves the way clears the mark, the last read stands; no walk). `first`: called with the count
   * before any probe (none: nothing is probed), for the job's line said before it.
   */
  reprobe?(lacks: BillLacks, first?: (n: number) => void): Promise<string | undefined>;
  /**
   * Track B16 (decision 0145): the connection's session, a count of its closes: a start or a fetch round whose session
   * changed across an await read part of what it counts from the world before the drop and part after.
   */
  session?(): number;
  /**
   * Track B16: back in the world after a drop, within `ms`: spawned, alive, the inventory received again after the
   * close and still for a second, the chunks round the bot loaded, READY_SETTLE_MS after the spawn. False: not in time.
   */
  ready?(ms: number): Promise<boolean>;
  /** Track B3: the progress file (undefined: kept in memory only). */
  progressFile?(): string | undefined;
  /** Track B3: an item's stack size (default maxStackOf). */
  stack?(item: string): number;
  /** Track B3: the home (`!home set`): a fetch step that changed nothing away from it is tried once more there. */
  home?(): Cell | undefined;
  /** Track B4 (decision 0129): the carried shulker boxes as the build's source and store (the task's Supply). */
  boxes?(): BuildBoxes | undefined;
  /** Track B4: cancel the running skill (a box step or the walk to a left box pre-empted). */
  cancel?(): void;
  /** Track B7: a column's ground top (`!build file <name> map` without a y; skills/build/mapart.ts groundTop). */
  groundTop?(x: number, z: number): number | undefined;
  /** Track B8: what stands in or over a map art's cell (skills/build/mapart.ts standsAbove). */
  standsAbove?(x: number, z: number, y: number): { y: number; name: string } | undefined;
  /**
   * Track B9 (decision 0134): the loose stacks of these kinds into the home chests (a shulker box only when empty and not
   * owed or named; the kit never), as the caller stands (the fetch travels home first); what moved by item.
   */
  park?(items: readonly string[], cancelled: () => boolean, spareBoxes?: number): Promise<{ parked: Record<string, number>; reason?: string }>;
  /**
   * Track B13 (decision 0138): what the read home chests hold loose, by item, and a take of several kinds' loose stacks
   * out of them in one job (the home logistics' takeLoose: one visit a chest; `keepFree` inventory slots stay free).
   * With both, a fetch's takes from home name every kind that fits, not one `!bring` a kind. Park's `spareBoxes`: so
   * many carried empty shulker boxes that are no block of the build go into the chests too.
   */
  homeLoose?(): ReadonlyMap<string, number>;
  takeHome?(want: Readonly<Record<string, number>>, cancelled: () => boolean, keepFree: number): Promise<{ taken: Record<string, number>; chests: number; reason?: string }>;
  /** Track B27: where the read home containers holding loose stacks of these items stand (the take's chests). */
  takeFrom?(items: readonly string[]): Cell[];
  /** Track B27: the home chest a park of the carried stacks of these items opens first from here (parkFirst). */
  parkTo?(items: readonly string[]): Cell | undefined;
  /**
   * Track B21: the food points carried (loose and boxed, real food) and the `foodStock` setting; undefined: no food rule.
   * decision 0154 addendum: and `foodMin`, the food bar and the health (the build's food step, skills/build/food.ts).
   */
  food?(): { points: number; stock: number; min?: number; bar?: number; health?: number } | undefined;
  /** Track B9: free slots in the read home chests a park can use (0 or none: the fetch parks nothing). */
  parkRoom?(): number;
  /** Track B10: read home chests a park could use (no shulker box block): with parkRoom 0 they are full. */
  homeChests?(): number;
  /** Track B9: a kind of the bot's own kit (tools, armour, food, rockets): never parked. */
  kit?(name: string): boolean;
  /**
   * decision 0167: these inventory slots as they are into the home chests (the logistics' park: a full shulker box, a
   * spare tool), as the caller stands; what moved by item.
   */
  parkSlots?(slots: readonly number[], cancelled: () => boolean): Promise<{ parked: Record<string, number>; reason?: string }>;
  /** Track B25: a carried tool worn to the wear limit (the survival kit's rule: the digger takes it for an empty hand). */
  worn?: (s: Pick<ItemStack, 'name' | 'count'> & { damage?: number | undefined }) => boolean;
  /**
   * Track F23 (decision 0143): the inventory slots that are no material (skills/build/kept.ts: the fireworks box, a named
   * box, a box that holds items, the flight kit, the tools). `inventory` counts without them; the bill says them.
   */
  kept?(): readonly KeptSlot[];
  /**
   * Track K9 (decision 0121 addendum): the upkeep decision by time (chat/commands-repair.ts upkeepFor): the elytra for the
   * trips and the tools for the digs the build still expects, renewed at an anvil near the bot or home when that saves the
   * build time. What it did; undefined: nothing to ask (no repair controller).
   */
  upkeep?(use: UpkeepUse, cancelled: () => boolean): Promise<UpkeepDone | undefined>;
  /**
   * Track B33 (docs/build.md "Creative mode"): the bot is in creative now (the server's game mode for it), and the takes
   * from the creative inventory (skills/build/creative.ts). In creative a build takes its blocks from there: no materials
   * check, no fetch, gather or upkeep.
   */
  creative?(): boolean;
  creativeTake?(items: Readonly<Record<string, number>>, cancelled: () => boolean): Promise<CreativeTake>;
}

/** Track B4 (decision 0129): what a build does with the carried shulker boxes (skills/supply/supply.ts). */
export interface BuildBoxes {
  /** Everything the usable carried boxes hold, by item. */
  contents(): Map<string, number>;
  /** Free slots in the usable carried boxes (Track B6: not counting an empty box `notInto` names: a build block itself). */
  room(notInto?: (name: string) => boolean): number;
  /** Shulker boxes in the inventory (any). */
  carried(): number;
  /** Track B13: the usable carried boxes that hold nothing and that `notInto` does not name (the stow's spare room). */
  empty?(notInto?: (name: string) => boolean): number;
  take(want: Record<string, number>, o: { cancelled: () => boolean; avoid?: (c: Cell) => boolean }): Promise<{ taken: Record<string, number>; boxes: number; reason?: string }>;
  stow(keep: Record<string, number>, o: { cancelled: () => boolean; avoid?: (c: Cell) => boolean; notInto?: (name: string) => boolean }): Promise<{ stowed: Record<string, number>; boxes: number; reason?: string }>;
  /** Boxes out in the world now: standing (an interrupted break), on the ground. */
  outstanding(): { standing: Cell[]; left: Cell[] };
  recover(cancelled: () => boolean): Promise<void>;
  /** One watcher of `outstanding` (called before a box's place request goes); undefined clears it. */
  watch(fn: (() => void) | undefined): void;
  /** Boxes a session before left (a progress file): picked up by the next recover. */
  adopt(cells: { standing?: readonly Cell[]; left?: readonly Cell[] }): void;
  /** Shulker boxes lying on the ground within `r` of the bot picked up: how many came in. */
  pickUp(r: number, cancelled: () => boolean): Promise<number>;
  /** decision 0167: the usable carried boxes (slot, name, contents, slots used, named). */
  list?(): RoomBox[];
  /** decision 0167: `want` out of the box of `slot` (two inventory slots kept free; the box set down where `avoid` allows). */
  unbox?(slot: number, want: Readonly<Record<string, number>>, o: { cancelled: () => boolean; avoid?: (c: Cell) => boolean }): Promise<{ taken: Record<string, number>; why?: string }>;
  /** decision 0167: one listener of a box given up (not found where it fell), with what it held; undefined clears it. */
  onLost?(fn: ((at: Cell, held: Readonly<Record<string, number>> | undefined) => void) | undefined): void;
}

/** Track B4: `!build ... fetch` picks up the shulker boxes lying within this many blocks first (handed over). */
export const HANDED_RADIUS = 8;
/** Track B10: pickup passes for the boxes handed over (another while a pass picks one up). */
export const HANDED_PASSES = 3;

/**
 * Track B10 (decision 0135): the handed-over boxes picked up in passes, another while a pass brought one in (a box that
 * lands after the first pass planned its walks: 8 of 9 handed over were picked up, the ninth left lying and its blocks
 * `cannot get`). How many came in.
 */
export async function pickUpPasses(collect: () => Promise<unknown>, carried: () => number, cancelled: () => boolean): Promise<number> {
  const before = carried();
  for (let pass = 0; pass < HANDED_PASSES && !cancelled(); pass++) {
    const had = carried();
    await collect();
    if (carried() === had) break;
  }
  return Math.max(0, carried() - before);
}
/** Track B4: a box left in the world farther than this is walked to before the recovery. */
const BOX_NEAR = 12;

const itemsText = (m: Readonly<Record<string, number>>): string =>
  Object.entries(m)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k}`)
    .join(', ');

/** A fetch's step now in words: `!bring oak_log 4 home`, or (Track B4) a box step. */
function stepWords_(f: Pick<Fetching, 'command' | 'boxCommand'>): string {
  return f.boxCommand ?? (f.command ? `!${f.command}` : '');
}

/** Track B4: a fetch step as words (the log, the no-progress check, `fetched`). */
/**
 * Track B15 (decision 0144): a build trip's `walked (...)` words: the reason the automatic flight was refused (Track F23's
 * recorded refusal, FlyControl.walkWhy), else that none was recorded (no flight was asked: the trip was within flyMin by
 * the flight's own measure, or a flight was running). It said a list of every possible reason before.
 */
export function tripWalkWhy(why: string | undefined): string {
  return why ? `not flying: ${why}` : 'no flight refusal recorded: the flight was not asked for this trip';
}

/** Track B22 (decision 0160): of the scaffold cells a run before left, those the build hides under its keep rule. */
export function hiddenLeftovers(spec: BuildSpec, cells: readonly Cell[], mode: 'map' | 'on' | 'off'): number {
  if (mode === 'off' || (mode === 'map' && !spec.map) || spec.kind === 'clear' || spec.kind === 'replace' || !cells.length) return 0;
  const k = new Keeper({ map: spec.map === true, cols: [...columnsOf(spec)].map(([c, ys]) => [...c.split(',').map(Number), ...ys]), water: false });
  return cells.filter((c) => k.may(c)).length;
}

/** Track B22: faster than this over a trip not flown (a sprint is under 6), the body was moved by the server. */
export const TRIP_JUMP_SPEED = 30;

/**
 * Track B22 (decision 0160): what moved the bot on a build trip: `flew`, `walked (...)`, or, `moved` blocks in `secs`
 * faster than any walk or flight, `moved by the server (a teleport or a respawn: 203 blocks in 1 s)` (a trip line said
 * `203 blocks: walked ... in 1 s`).
 */
export function tripHow(flew: boolean, moved: number, secs: number, walkWhy: string | undefined): string {
  if (!flew && moved > 16 && moved / Math.max(secs, 0.5) > TRIP_JUMP_SPEED) return `moved by the server (a teleport or a respawn: ${Math.round(moved)} blocks in ${Math.max(0, Math.round(secs))} s)`;
  return flew ? 'flew' : `walked (${tripWalkWhy(walkWhy)})`;
}

/** Track B15 (decision 0144): a build's shulker box kinds and its other items, from its materials. */
export function kindsOf(materials: Readonly<Record<string, number>>): { boxes: string[]; items: string[]; loose: string[] } {
  const all = Object.keys(materials).filter((k) => (materials[k] ?? 0) > 0);
  // (Track B16: and the items that count only while carried loose: the unload never stores them)
  return { boxes: all.filter((k) => isShulkerBox(k)), items: all.filter((k) => !isShulkerBox(k)).map((k) => k.replace(/\/\d+$/, '')), loose: looseOnlyItems(materials) };
}

/** Track B29: what a bill is of: blocks and scaffold, and the scaffold's kind and the kinds that are none (a round's). */
type ScaffoldAsk = Pick<RoundAsk, 'materials' | 'scaffoldPeak' | 'scaffoldKind' | 'scaffoldOff'>;

/**
 * Track B29 (decision 0167 addendum 4): what a round's asks left for a later round to keep room free, for its log line
 * (empty when the room rule left nothing out): `; left 5 slots free for the kinds the next sections run out of (dirt,
 * oak_planks) and a take: 192 cobblestone, 64 light_gray_terracotta wait for a later round`.
 */
export function roundLeftText(l: RoundLeft | undefined): string {
  if (!l) return '';
  const parts = Object.entries(l.out).map(([k, v]) => `${v} ${k}`);
  if (l.scaffold > 0) parts.push(`${l.scaffold} scaffold blocks`);
  if (!parts.length) return '';
  const open = l.open.length > 6 ? `${l.open.slice(0, 6).join(', ')} and ${l.open.length - 6} more` : l.open.join(', ');
  return `; left ${plural(l.free, 'slot')} free for the kinds the next sections run out of${open ? ` (${open})` : ''} and a take: ${parts.join(', ')} wait for a later round`;
}

/** Track B28 (decision 0169 addendum 1): a build that exists keeps its gear, the water bucket, whatever made its kinds. */
export function withGear(k: BuildKinds): BuildKinds {
  return k.items.length || k.boxes.length ? { ...k, loose: [...new Set([...(k.loose ?? []), ...BUILD_GEAR])] } : k;
}

/**
 * Track B16 (decision 0145): a start or a fetch round that lost the connection and was not back in the world in time:
 * what it was doing, and how it goes on (`!build resume` for a build with a progress record, else the same command).
 */
export function lostLine(label: string, doing: string, resumable: boolean): string {
  return `build ${label}: the connection was lost while ${doing}, and I was not back in time to count again; ${resumable ? '!build resume goes on' : 'the same command starts it again'}`;
}

export function stepCommand(s: FetchStep): string {
  if (s.kind === 'run') return s.command;
  if (s.kind === 'unbox') return `take out of my boxes: ${itemsText(s.want)}`;
  if (s.kind === 'stow') return `stow into my boxes: ${Object.keys(s.keep).join(', ')}`;
  if (s.kind === 'park') return `park at home: ${[...s.items, ...(s.boxes ? [`${s.boxes} empty shulker box${s.boxes === 1 ? '' : 'es'}`] : [])].join(', ')}`; // Track B9, B13
  if (s.kind === 'home') return `take from home: ${itemsText(s.want)}`; // Track B13
  return s.kind;
}

interface Fetching {
  label: string;
  cancelled: boolean;
  step: number;
  command: string;
  t0: number;
  stepAt: number;
  proc?: FetchProcess;
  /** Track B3: a large build's round (its number). */
  round?: number;
  /** Track B4: the box step running (a take out of or a stow into the carried boxes), and its words. */
  box?: BoxWorkProcess;
  boxCommand?: string | undefined;
  /** Track B4: cells no box goes on in this fetch (the build's). */
  avoid?: (c: Cell) => boolean;
  /** Track B4: box steps run, items taken out and stowed (the round's line). */
  boxSteps?: number;
  taken?: number;
  stowed?: number;
  /** Track B18 (decision 0147): the kinds this fetch took out of the carried boxes (no stow or park of it puts them back). */
  unboxed?: Set<string>;
  /** Track B9: park steps run, items parked at home. */
  parks?: number;
  parked?: number;
  /** Track B13: takes of loose stacks from the home chests run, items taken; what the round was asked for. */
  homeTakes?: number;
  homeTaken?: number;
  asked?: readonly string[];
  /** Track B15 (decision 0144): a round the runner asked for room (RunnerEnd `room`): it parks the build's own items too. */
  room?: boolean;
  /** Track B15: what the round's first bill had of each item, carried or boxed (what it brought is counted against it). */
  had0?: Map<string, number>;
  /** Track B30: the round's upkeep step runs (K9: inline, under the round's process), and the user command that cut it short. */
  upkeep?: boolean;
  upkeepCut?: string;
}

/** Track B3: no stand of a build beside a drop deeper than this (a fall of more than 3 blocks costs health). */
export const SAFE_EDGE = 3;
/** Track B3: inventory slots a fetch round leaves free (the pickups, a tool, food). */
export const SLOT_MARGIN = 4;
/** Track B3: fetch rounds a build runs at most. */
export const MAX_ROUNDS = 100;
/** Track B25: fetch rounds in a row with nothing placed after any of them that stop the build (a loop). */
export const LOOP_ROUNDS = 3;
/** Track B3: a job no taller than this needs no scaffold blocks in its whole bill; a taller one JOB_SCAFFOLDS at once. */
export const JOB_LOW = 4;
export const JOB_SCAFFOLDS = 24;

/** Track B3: what a build was started with (kept in its progress). */
interface StartCtx {
  line: ChatLine;
  args: string[];
  feet: Cell;
  fetch: boolean;
  file?: { name: string; sha256: string };
  /** Track B6: `skip missing`: what the bill cannot get is left out (refused) and the rest built. */
  skipMissing?: boolean;
  /** Track B16: the connection's session when the command came (BuildHost.session). */
  session?: number;
}

/** Track B6: a trip back to the build aims this many blocks outside its box (the flight lands off the build). */
export const LAND_MARGIN = 4;
/**
 * Track B25: the landing on the side the bot comes from may lie this many blocks farther from the goal than the ring's
 * point nearest the goal; past that the trip lands by the goal.
 */
export const LAND_SLACK = 12;

/**
 * Track B6 (decision 0131): where a trip to `goal` aims its flight when the goal is at the build (within LAND_MARGIN + 8
 * of its box, sideways): the cell LAND_MARGIN outside the box nearest the bot (`from`), at the height of the ground
 * there when it is loaded (a solid block with two free cells over it, looked for from the box's top + 2 down to its
 * bottom - 6), else the box's bottom. Undefined for a goal away from the build (home): the goal itself.
 */
export function landOff(box: { min: Cell; max: Cell }, goal: Cell, from: Cell, world?: BlockReader): Cell | undefined {
  const gap = Math.max(0, box.min.x - goal.x, goal.x - box.max.x, box.min.z - goal.z, goal.z - box.max.z);
  if (gap > LAND_MARGIN + 8) return undefined;
  const lo = { x: box.min.x - LAND_MARGIN, z: box.min.z - LAND_MARGIN };
  const hi = { x: box.max.x + LAND_MARGIN, z: box.max.z + LAND_MARGIN };
  // the ring's point nearest `p`: clamped to the ring, and from inside it out to its nearest side (of sides as near,
  // the one nearer the bot)
  const ringNear = (p: { x: number; z: number }): { x: number; z: number } => {
    const x = Math.min(hi.x, Math.max(lo.x, Math.floor(p.x)));
    const z = Math.min(hi.z, Math.max(lo.z, Math.floor(p.z)));
    if (!(x > lo.x && x < hi.x && z > lo.z && z < hi.z)) return { x, z };
    const sides = [
      { x: lo.x, z, d: x - lo.x },
      { x: hi.x, z, d: hi.x - x },
      { x, z: lo.z, d: z - lo.z },
      { x, z: hi.z, d: hi.z - z },
    ];
    const far = (s: { x: number; z: number }) => Math.hypot(s.x - from.x, s.z - from.z);
    sides.sort((a, b) => a.d - b.d || far(a) - far(b));
    return sides[0]!;
  };
  // on the side the bot comes from (Track B6), unless that is more than LAND_SLACK farther from the goal than the ring's
  // point nearest the goal (Track B25: on a map art whose home lies a few blocks off its edge every trip back landed by
  // home, and the build then walked 130 blocks to its section)
  const fromSide = ringNear(from);
  const goalSide = ringNear(goal);
  const off = (s: { x: number; z: number }) => Math.hypot(s.x - goal.x, s.z - goal.z);
  const { x, z } = off(fromSide) <= off(goalSide) + LAND_SLACK ? fromSide : goalSide;
  const at = (y: number) => {
    const b = world?.blockAt({ x, y, z });
    return !b || b.name === 'unknown' ? undefined : b;
  };
  const free = (y: number): boolean => {
    const b = at(y);
    return !!b && b.boxes.length === 0 && !/water|lava/.test(b.name);
  };
  // (Track B25: never on a tree's crown: a floor of leaves or a log is passed over, down to the ground under it; the
  // ring is outside the box, so the build's cells and scaffold are never the floor)
  for (let y = box.max.y + 2; y >= box.min.y - 6; y--) {
    const below = at(y - 1);
    if (!below) break;
    if (below.boxes.length > 0 && !/leaves|_log$|_wood$|_stem$|_hyphae$/.test(below.name) && free(y) && free(y + 1)) return { x, y, z };
  }
  return { x, y: box.min.y, z };
}

/** Track B26: ticks a pillar's centring sneaks at most (about 0.065 a tick: the 0.8 a body may stand off a column's middle). */
export const CENTRE_TICKS = 30;

/** Track B9: how far past landOff's point offBuild looks for a stand with a cell for a box. */
export const BOX_OFF_MORE = 8;

/**
 * Track B21 (decision 0154): a carried `name` with more uses left than the default wear limit (DEFAULT_TOOL_WEAR_LIMIT):
 * a fetch round counts it as had (kept slots hold the tools, which the bill never counts).
 */
export function freshTool(s: ItemStack | null | undefined, name: string): boolean {
  if (s?.name !== name || s.count <= 0) return false;
  const left = durabilityLeft(s);
  return left === undefined || left > DEFAULT_TOOL_WEAR_LIMIT;
}

/**
 * decision 0154 addendum: a round takes food at home when the bot stands within this of home (the food rules' "near
 * home", STOCK_HOME_NEAR): a round that ran from the carried boxes alone makes no trip home for food (the food step does,
 * under foodMin).
 */
export const ROUND_FOOD_NEAR = STOCK_HOME_NEAR;

/**
 * decision 0154 addendum: a build resumed after a death waits for the bot to be within this of home (blocks): a respawn
 * farther away flies home or stays (tasks/registry.ts RESPAWN_WALK_MAX), and a walk there from the build is no better.
 */
export const RESUME_HOME_MAX = 1000;

/**
 * Track B9 (decision 0134): a fetch round asked for the scaffold tool (SCAFFOLD_PICK) that stopped: the build goes on and
 * digs the scaffold blocks by hand (once a job: `noTool` then keeps every later round from asking for it), instead of
 * stopping the build.
 */
export function toolRoundGoesOn(roundFor: readonly string[], stopped: string | undefined, noTool: boolean | undefined): boolean {
  return !!stopped && stopped !== 'cancelled' && roundFor.includes(SCAFFOLD_PICK) && !noTool;
}

/**
 * Track B9 (decision 0134): the stand at or out from `off` (a landOff point, away from the build's `box`, one cell at a
 * time, at most BOX_OFF_MORE) that is no cell `avoid` names and has one beside it (feet and head) a box may go on: the
 * planned stands of a wall's cells lie up to 4 outside the box (the Realm-sized house's second section: the stands
 * round the bot at LAND_MARGIN were all planned ones). `off` itself when none is (or nothing is avoided).
 */
export function boxFreeSpot(off: Cell, box: { min: Cell; max: Cell }, avoid?: (c: Cell) => boolean): Cell {
  if (!avoid) return off;
  const dx = off.x > box.max.x ? 1 : off.x < box.min.x ? -1 : 0;
  const dz = off.z > box.max.z ? 1 : off.z < box.min.z ? -1 : 0;
  const ok = (c: Cell) => !avoid(c) && !avoid({ ...c, y: c.y + 1 });
  for (let k = 0; k <= BOX_OFF_MORE; k++) {
    const s = { x: off.x + dx * k, y: off.y, z: off.z + dz * k };
    if (!ok(s)) continue;
    for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      if (ok({ x: s.x + ax, y: s.y, z: s.z + az })) return s;
    }
  }
  return off;
}

/** Track B3: a large build running: its job, its progress, the round in progress. */
interface JobRun {
  job: BuildJob;
  ctx: StartCtx;
  progress: BuildProgress;
  cancelled: boolean;
  reason?: StopReason;
  /** The scaffold tool could not be got: said once. */
  toolSaid?: boolean;
  /** Track B9: a fetch round for the scaffold tool got stuck: no round asks for it again in this job. */
  noTool?: boolean;
  /** Track B26: the scaffold tool cannot be had (none at home, none made): said plainly in the chat, once. */
  toolPlain?: boolean;
  /** decision 0154 addendum: when a food round last came back with less than foodMin (none is asked again for FOOD_ROUND_RETRY_MS). */
  foodEmptyAt?: number;
  /** decision 0154 addendum: the food alert said (once until the food carried is back over foodMin). */
  foodSaid?: boolean;
  /** decision 0154 addendum: the last food step and its reading (kept a second while the reading is the same: the runner asks between every two steps). */
  foodLast?: { at: number; key: string; step: BuildFoodStep | undefined };
  /** Track B25: the cells done when the last fetch round started, the rounds since with nothing placed, what they were for. */
  loop?: { count: number; idle: number; items: string[] };
}

/** decision 0154 addendum: what a run keeps of its food steps (a job's JobRun, a plain run's own). */
type FoodState = Pick<JobRun, 'foodEmptyAt' | 'foodSaid' | 'foodLast'>;

/** Track B3: the hash of a structure: its file's bytes, else its blocks (a structure made in code). */
export function structureHash(s: Structure & { file?: string }): string {
  return fileHash(s.file, () => JSON.stringify([s.size, s.blocks.map((b) => [b.pos.x, b.pos.y, b.pos.z, b.name, b.states ?? null])]));
}

/** Track B3: the line a saved build's fetch runs as (who started it). */
function lineOf(o: ProgressData['owner']): ChatLine | undefined {
  if (!o) return undefined;
  return { type: o.type as ChatLine['type'], source: o.source, message: '', body: '', xuid: o.xuid, truth: false };
}

/**
 * Track B2: the fetch as a user process (named build, like the build it starts): each command's own process pre-empts it
 * and it gets control back in between, so the home chore (idle only without a user process) does not unload what a step
 * brought before the next step uses it; `!stop` and a death end it. It does nothing with control: the controller runs the steps.
 */
export class FetchProcess extends BaseProcess {
  readonly name = 'build';
  readonly kind = 'user' as const;
  private readonly line: () => string;
  private readonly stopped: (reason: StopReason) => void;
  private readonly paused: (() => void) | undefined;

  /** `paused`: Track B30, another process took control (the round's own steps, or a user command). */
  constructor(line: () => string, stopped: (reason: StopReason) => void, paused?: () => void) {
    super();
    this.line = line;
    this.stopped = stopped;
    this.paused = paused;
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(): void {}

  protected halt(why: 'pause' | 'stop'): void {
    if (why === 'pause') this.paused?.();
  }

  protected override onStopped(reason: StopReason): void {
    this.stopped(reason);
  }

  /** The fetch is over (the build starts, or it stopped with its line said). */
  end(): void {
    this.finish();
  }

  behaviour(): string {
    return 'fetching build materials';
  }

  status(): ProcessStatus {
    return { line: this.line() };
  }
}

/** `create:gearbox x 4 (not a Bedrock block)` lines (at most `max`, then `unknown: K more kinds`). */
export function unknownLines(unknown: readonly UnknownBlock[], max = MAX_UNKNOWN_LINES): string[] {
  const out = unknown.slice(0, max).map((u) => `unknown: ${u.java} x ${u.count} (${u.reason})`);
  if (unknown.length > max) out.push(`unknown: ${unknown.length - max} more kinds (${unknown.slice(max).reduce((a, u) => a + u.count, 0)} blocks)`);
  return out;
}

/**
 * `!build files` entries: `house (schem, 7x5x7, 120 blocks, 4 unknown, 1.2 KB)`; a file that ships with the bot
 * `razkom (built in, schem, 128x1x128, 16384 blocks, 397 B)`.
 */
export function fileEntries(list: { files: readonly StructureFile[]; more: number }): string[] {
  const entries = list.files.map((f) => {
    const bi = f.builtin ? 'built in, ' : '';
    if (f.error) return `${f.name} (${bi}${f.format}, ${bytesText(f.bytes)}: ${f.error})`;
    const big = (f.blocks ?? 0) > MAX_BUILD_CELLS ? ': too big to build' : '';
    return `${f.name} (${bi}${f.format}, ${f.size!.x}x${f.size!.y}x${f.size!.z}, ${f.blocks} blocks${f.unknown ? `, ${f.unknown} unknown` : ''}, ${bytesText(f.bytes)}${big})`;
  });
  if (list.more) entries.push(`${list.more} more not read`);
  return entries;
}

/** `!build files` lines: `build files: house (schem, 7x5x7, 120 blocks, 4 unknown, 1.2 KB), ...`. */
export function filesLines(list: { files: readonly StructureFile[]; more: number }, max = BILL_LINE_MAX): string[] {
  if (list.files.length === 0) return ['build files: none in the build folders (.mcstructure, .json, .schem, .schematic, .litematic, .nbt)'];
  const entries = fileEntries(list);
  const out: string[] = [];
  let cur = 'build files:';
  for (const e of entries) {
    const next = `${cur}${cur.endsWith(':') ? ' ' : ', '}${e}`;
    if (Buffer.byteLength(next, 'utf8') > max && !cur.endsWith(':')) {
      out.push(cur);
      cur = `build files: ${e}`;
    } else cur = next;
  }
  out.push(cur);
  return out;
}

/**
 * Track B5: a trailing `more` or `page` with an optional page number (`!build materials file house more 2`): the words
 * before it and the page (1 for `more` alone). A file named `more` stays a name (`file more`).
 */
export function splitMore(args: readonly string[]): { args: string[]; page?: number } {
  const a = [...args];
  const w = (i: number) => a.at(i)?.toLowerCase();
  const isMore = (s: string | undefined) => s === 'more' || s === 'page';
  if (/^\d+$/.test(w(-1) ?? '') && isMore(w(-2)) && w(-3) !== 'file') return { args: a.slice(0, -2), page: Number(w(-1)) };
  if (isMore(w(-1)) && w(-2) !== 'file') return { args: a.slice(0, -1), page: 1 };
  return { args: a };
}

/** Track B5: the full text of a reply that left something out (`!build more` pages through it; the panel's GET /api/build). */
export interface BuildFullText {
  /** Which reply: materials, refused, fetch, files, plan, status, end, stop, resume. */
  topic: string;
  /** What it is (`materials for file house at 1 2 3`). */
  title: string;
  lines: string[];
  at: number;
}

/** Track B5: where the rest of a reply is. */
const ALL = ` (all: ${MORE})`;
/** Track B31: a materials summary's note of what the plan builds otherwise than the file (mapart.ts stableNote). */
const noteOf = (spec: BuildSpec): { note?: string } => {
  const n = stableNote(spec.stable);
  return n ? { note: n } : {};
};

export class BuildController {
  private readonly h: BuildHost;
  /** Track K9: the upkeep decision at the start and at each fetch round at home (chat/build-upkeep.ts). */
  private readonly upkeep: BuildUpkeep;
  /** The last plan (for `!build materials` without arguments). */
  last: Plan | undefined;
  /** Track B2: the unknown blocks of the last plan's file. */
  private lastUnknown: UnknownBlock[] = [];
  /** The process of the running build. */
  proc: BuildProcess | undefined;
  /** A `fetch` in progress. */
  private fetching: Fetching | undefined;
  /** Track B18 (decision 0147): the last bill's throwaway count (what a get of cobblestone is for), said with a get step. */
  private throwawayWhy: string | undefined;
  /**
   * Track B20 (decision 0149): the items a `!get` of the running fetch brought none of (no raw material of its crafts
   * for the rest of it: the bill's `failed`); emptied when a fetch begins.
   */
  private readonly failedGets = new Set<string>();
  /** Track B3: a large build running (between its processes and rounds too). */
  private jobRun: JobRun | undefined;
  /**
   * Track B26: a build starting or resuming before its job, its fetch or its process runs (`!build status` says it and
   * its step: the plan, the bill, the boxes left out, the home chests read, a trip home to read them). Before, the
   * status said `idle` all through a resume's trip home.
   */
  private starting: { label: string; resumed: boolean; step: string; t0: number; stepAt: number } | undefined;
  /**
   * Track B27: the build's own work that holds the body while its build process is paused (a trip through the host's
   * approach, which goes the way `!goto` goes: a walk or a flight process of its own), for the status: `walking to
   * section 6 of 72 (120 blocks to go, 34 s)`. Before, `!build status` said `(paused)` all through such a trip, as for a
   * build another command holds.
   */
  private doing: { what: string; to?: Cell; t0: number; before: ReadonlySet<unknown>; mine: number } | undefined;

  /**
   * Track B27: the line of the build's own work now (BuildProcess.own), undefined when none runs or when something else
   * holds the body meanwhile: `!pause`, or a user process added since the work began beyond the `mine` it adds itself
   * (a trip's walk: 1), such as an owner's `!goto` that pre-empts the trip. Then the build says `(paused)` as before.
   */
  doingLine(): string | undefined {
    const d = this.doing;
    if (!d) return undefined;
    if ((this.h.processes as Partial<Pick<ProcessManager, 'paused'>>).paused === true) return undefined;
    if (this.h.processes.userProcesses().filter((p) => !d.before.has(p)).length > d.mine) return undefined;
    const me = this.h.position();
    const left = d.to && me ? Math.round(Math.hypot(d.to.x + 0.5 - me.x, d.to.z + 0.5 - me.z)) : undefined;
    return `${d.what} (${left !== undefined ? `${left} blocks to go, ` : ''}${Math.round((this.now() - d.t0) / 1000)} s)`;
  }

  /**
   * Track B27: `fn` as the build's own work `what` (doingLine), adding `mine` user processes of its own (a trip through the
   * host's approach: 1; a box step whose process is already added: 0); the work before it is the line again after.
   */
  private async own<T>(what: string, to: Cell | undefined, fn: () => Promise<T>, mine = 0): Promise<T> {
    const before = this.doing;
    this.doing = { what, ...(to ? { to } : {}), t0: this.now(), before: new Set(this.h.processes.userProcesses()), mine };
    try {
      return await fn();
    } finally {
      this.doing = before;
    }
  }
  /**
   * Track B26: worn tools (no use left, no Mending) the build put into the home chests, by name. The chest memory counts
   * items, not their wear: a round for the scaffold pickaxe took back the worn ones it had parked and parked them again
   * (the B25 tall run, rounds 10 to 13). The home counts of the bill and the takes leave these out, so the round crafts one.
   */
  private readonly wornHome = new Map<string, number>();
  /** Every build's end line, newest last (tests, status). */
  readonly ends: string[] = [];
  /** Track B2: every fetch command run, oldest first (tests, e2e evidence). */
  readonly fetched: string[] = [];

  constructor(h: BuildHost) {
    this.h = h;
    this.upkeep = new BuildUpkeep(h, BUILD_ALERT); // Track K9
  }

  private now(): number {
    return this.h.now?.() ?? Date.now();
  }

  private sleep(ms: number): Promise<void> {
    return this.h.sleep?.(ms) ?? new Promise((r) => setTimeout(r, ms));
  }

  async run(line: ChatLine, args: readonly string[], reply: (m: string, tag?: TagLike) => void): Promise<void> {
    const a = (args[0] ?? '').toLowerCase();
    if (args.length === 0) return reply(`usage: !build ${BUILD_HELP}`);
    // Track B5: every reply fits the chat (skills/build/reply.ts); what one leaves out `!build more [page]` shows
    const say = (lines: readonly string[]) => {
      for (const l of lines) reply(l);
    };
    if ((a === 'more' || a === 'page') && args.length <= 2) return say(this.more(Number(args[1] ?? 1)));
    if (a === 'stop' && args.length === 1) return say(this.fit('stop', 'build stop', [this.stop()]));
    if (a === 'status' && args.length === 1) return say(this.fit('status', 'build status', [this.status()]));
    if (a === 'files') {
      const { args: rest, page } = splitMore(args.slice(1));
      if (rest.length === 0) return say(this.files(page));
    }
    if (a === 'materials') return say(await this.materials(args.slice(1)));
    if (a === 'resume' && args.length === 1) return this.resume(line, reply);
    if (this.fetching) return reply(`build: fetching materials for ${this.fetching.label} (!build stop ends it)`);
    if (this.jobRun) return reply(`build: ${this.jobRun.job.plan.spec.label} is running (!build stop ends it)`);
    if (this.boxProc && !this.boxProc.done) return reply(`build: ${this.boxProc.behaviour()} (!build stop ends it)`);
    // decision 0170: `!build design <name>` and `!build preset <name>`: what they dig, the site work, then the structure
    let todo = args;
    const part = (args[2] ?? '').toLowerCase();
    if ((a === 'design' && part !== 'dig' && part !== 'site') || (a === 'preset' && (args[6] ?? '').toLowerCase() !== 'dig')) {
      const t = a === 'design' ? this.designArgs(line, args) : this.presetArgs(line, args);
      if (typeof t === 'string') return reply(`build: ${t}`, BUILD_REFUSED);
      if (!Array.isArray(t)) return reply(t.said);
      todo = t;
    }
    // Track B6: no home chore from here until the build is over (the planning, the fetch's gaps, the boxes after it)
    this.refusedBuild = undefined; // Track B16: another build: the one refused before is no longer kept
    this.acquire();
    const st = { label: args.join(' '), resumed: false, step: 'reading the command', t0: this.now(), stepAt: this.now() };
    this.starting = st; // Track B26
    try {
      await this.runBuild(line, todo, reply);
    } finally {
      if (this.starting === st) this.starting = undefined;
      this.release();
    }
  }

  // ---- Track B6 (decision 0131): the hold that keeps the chores off while a build runs

  private holds = 0;
  private holdProc: BuildHoldProcess | undefined;
  /** Track B6: the items the running build needs (BuildHost keeps: never unloaded for a take's room). */
  private keepNow = new Set<string>(); // (reassigned per bill)

  /** A build phase begins: the hold process is there until the last phase ends (release). */
  private acquire(): void {
    // Track B30: a user command given from here on is the user's own (waitForUser)
    if (this.holds === 0) {
      this.scopeFloor = scopeMark();
      this.stepScopes = [];
    }
    this.holds++;
    if (!this.holdProc || this.holdProc.done) {
      const label = () => this.jobRun?.job.plan.spec.label ?? this.fetching?.label ?? this.last?.spec.label ?? 'build';
      this.holdProc = new BuildHoldProcess(label);
      this.h.processes.add(this.holdProc);
    }
  }

  private release(): void {
    this.holds = Math.max(0, this.holds - 1);
    if (this.holds > 0) return;
    this.holdProc?.end();
    this.holdProc = undefined;
    this.keepNow.clear();
    this.designThen(); // decision 0170: a design's next part after the one that ended
  }

  /**
   * Track B6: the items the running build's current fetch needs (none when no build runs): what its bill brings, takes
   * out, makes and makes from. Not the whole plan's materials: a take's room is made of what this round does not use (a
   * large build's round of planks unloads the glass left from the last one, as before).
   */
  keeps(): readonly string[] {
    return this.holds === 0 ? [] : [...this.keepNow, ...this.looseOnly()];
  }

  /**
   * Track B14 (decision 0140): the build's items that only count while they are carried loose, kept through every
   * round: a banner (its colour is the item's metadata, which no chest or box count keeps: the materials name it
   * `banner/15`) and the buckets of a build with water (a full one is another item). On a first run a round parked
   * the build's 11 banners in a home chest with the dead weight, and the bill could not count them by colour again.
   */
  private looseOnly(): string[] {
    const m = this.jobRun?.job.plan.materials ?? (this.proc && !this.proc.done ? this.proc.runner.plan.materials : undefined);
    return m ? [...new Set([...looseOnlyItems(m), ...BUILD_GEAR])] : []; // (Track B28: and its gear, the water bucket)
  }

  /**
   * Track B28 (decision 0169 addendum): the build that exists comes down off its columns by water (it keeps the scaffold
   * the build hides, or walks walkways): a round with no water bucket carried brings one (bucketGear).
   */
  private wantsBucket(billed?: BuildSpec, steps?: readonly { op: string; height?: number }[]): boolean {
    // (the build billed, else the one that runs or was planned last)
    const spec = billed ?? (this.jobRun?.job.plan ?? (this.proc && !this.proc.done ? this.proc.runner.plan : this.last))?.spec;
    // (Track RF35: not for a low build whose plan stands on no column over a harmless drop: Realm check 35 billed a wall
    // of 4 stone_bricks 1 high `water_bucket 1: have 1 at home`)
    return !!spec && bucketWanted(spec, steps, { scaffold: this.h.scaffold(), keepMode: this.h.keepMode?.() ?? 'off', walkways: this.h.walkways?.() ?? false, rise: this.h.rise?.() ?? 0, stepDrop: STEP_DROP });
  }

  /** Track B9: the shulker box kinds the build places, running or stopped (the room chore never fills one). */
  boxKinds(): string[] {
    const p = this.jobRun?.job.plan ?? (this.proc && !this.proc.done ? this.proc.runner.plan : this.last);
    const own = Object.keys(p?.materials ?? {}).filter((n) => isShulkerBox(n) && (p?.materials[n] ?? 0) > 0);
    // (Track B15: and a resumable build's from its progress file, after a restart)
    return [...new Set([...own, ...this.buildKinds().boxes])];
  }

  /** Track B15: the placed cells (cellKey) of the build that exists, by its progress and the count they were made at. */
  private keptCache: { p: BuildProgress; count: number; scaff: number; set: Set<number> } | undefined;
  /** Track B15: the progress file read after a restart (no build in memory yet), once a file. */
  private fileProgress: { file: string; p: BuildProgress | undefined } | undefined;

  /**
   * Track B15 (decision 0144): the cells a build that exists (running, paused, stopped or resumable: the progress in
   * memory, else its file after a restart) has placed, as nav cell keys: the navigator never breaks them (a goto's
   * noBreak, the direct digs' rules: Navigator.setBuildKept). On the Realm a build's own `!get cobblestone` mined 17
   * placed cells of the house's ground floor, outside the base sphere. Undefined without such a build.
   * decision 0167: and its scaffold blocks still standing (the columns the runner has not dug yet, the runs it left hidden
   * under the build): any other walk that digs, a `!get` the build starts or a direct dig planned round them, never through
   * a column the bot may still stand on. The runner's own walks never dig (allowBreak false) and it digs its scaffold with
   * the digger directly, so its own unscaffold and descend are not held back.
   */
  keptCells(): ReadonlySet<number> | undefined {
    const base = this.keptBuilt();
    // Track RF32: and the steps of a clear's kept stair still standing (the way out of its pit)
    if (!this.stair.size) return base;
    const c = this.stairCache;
    if (c && c.base === base && c.gen === this.stairGen) return c.set;
    const set = new Set<number>(base ?? []);
    for (const k of this.stair) set.add(k);
    this.stairCache = { base, gen: this.stairGen, set };
    return set;
  }

  /** Track RF32: the steps of a running clear's kept stair (cellKey), held from other walks and digs (RunnerDeps.stairAt). */
  private readonly stair = new Set<number>();
  private stairGen = 0;
  private stairCache: { base: ReadonlySet<number> | undefined; gen: number; set: Set<number> } | undefined;

  /**
   * Track RF32: a kept stair's step held (`held`) or let go. On the Realm a pickup walk (`no way without digging up to 12
   * natural blocks; planning with it`) dug a step of the stair a 30-deep clear kept, 2 runs of 2: the climb ended at the
   * gap with the bot 18 down. Held, no goto's plan digs it (its noBreak) and no direct dig's rules let it go.
   */
  holdStair(c: Cell, held: boolean): void {
    const k = cellKey(c.x, c.y, c.z);
    if (held === this.stair.has(k)) return;
    if (held) this.stair.add(k);
    else this.stair.delete(k);
    this.stairGen++;
  }

  /** The placed and scaffold cells of the build that exists (keptCells without the stair). */
  private keptBuilt(): ReadonlySet<number> | undefined {
    let p = this.progress;
    if (!p) {
      const file = this.h.progressFile?.();
      if (!file) return undefined;
      if (this.fileProgress?.file !== file) {
        const d = loadProgress(file, () => undefined);
        let fp: BuildProgress | undefined;
        try {
          fp = d && (d.state !== 'done' || d.count < d.total) ? new BuildProgress(undefined, d) : undefined;
        } catch {
          fp = undefined;
        }
        this.fileProgress = { file, p: fp };
      }
      p = this.fileProgress.p;
    }
    if (!p?.resumable()) return undefined;
    if (this.keptCache?.p === p && this.keptCache.count === p.data.count && this.keptCache.scaff === p.scaffoldGen) return this.keptCache.set;
    const set = new Set<number>();
    for (const c of p.cells()) set.add(cellKey(c.x, c.y, c.z));
    for (const c of p.scaffoldCells()) set.add(cellKey(c.x, c.y, c.z)); // the scaffold blocks still out
    for (const [x, y, z, n] of p.keptRunsOf()) for (let k = 0; k < (n ?? 0); k++) set.add(cellKey(x!, y! + k, z!)); // the ones left hidden
    this.keptCache = { p, count: p.data.count, scaff: p.scaffoldGen, set };
    return set;
  }

  /** Track B15: the progress file's kinds read after a restart (read once a file). */
  private fileKinds: { file: string; kinds: BuildKinds | undefined } | undefined;

  /**
   * Track B15 (decision 0144): the build that exists now: running or paused (its plan), else the last build while it is
   * resumable (stopped, or running when the bot stopped: the progress in memory, else its file after a restart). Its box
   * kinds and its items, for the home chores (tasks/process/build.ts buildKindsOf); none without such a build.
   */
  /**
   * Track B25: a block a running build places that is no scaffold kind of the build (THROWAWAY_BLOCKS): no walk's pillar
   * or scaffold places it (BotSkills.noPillar). The builder's scaffold kinds stay free to pillar with.
   */
  noPillar(name: string): boolean {
    if (THROWAWAY_BLOCKS.includes(name)) return false;
    const plan = this.jobRun?.job.plan ?? (this.proc && !this.proc.done ? this.proc.runner.plan : undefined);
    return !!plan && (plan.materials[name] ?? 0) > 0;
  }

  /**
   * A block the running build places, scaffold kinds too (BotSkills.buildPlaces): a mining job's walk pillars (a fetch
   * round's `!get cobblestone`) place it after the job's own blocks, so the art's dirt is not climbed on.
   */
  buildPlaces(name: string): boolean {
    const plan = this.jobRun?.job.plan ?? (this.proc && !this.proc.done ? this.proc.runner.plan : undefined);
    return !!plan && (plan.materials[name] ?? 0) > 0;
  }

  buildKinds(): BuildKinds {
    const k = withGear(this.storedKinds()); // (Track B28: and its gear)
    // Track B16 (decision 0145): a fetch build refused after its plan (`nothing fetched`, a fetch that stopped) is still
    // the owner's build until another build command or `!build stop`, or REFUSED_KEEP_MS (the owner brings what was
    // missing and runs it again): its boxes are no spares, its items never boxed, its loose-only items never stored
    const r = this.refusedBuild;
    if (!r || this.now() - r.at >= REFUSED_KEEP_MS) return k;
    const join = (x: readonly string[] | undefined, y: readonly string[] | undefined): string[] => [...new Set([...(x ?? []), ...(y ?? [])])];
    return { ...k, boxes: join(k.boxes, r.kinds.boxes), items: join(k.items, r.kinds.items), loose: join(k.loose, r.kinds.loose) };
  }

  /**
   * Track B29 (decision 0167 addendum 4): what a build that exists keeps from the home chores' throws (tasks/process/build.ts
   * buildStockOf): its items, and with the scaffold on the throwaway kinds its scaffold is made of. While it runs, while
   * it is stopped with cells left (a resume goes on with what is carried), while a refused fetch build is kept; none once
   * it is done or another build replaced it.
   */
  stockKinds(): string[] {
    const k = this.buildKinds();
    if (k.items.length === 0 && k.boxes.length === 0) return [];
    return [...new Set([...k.items, ...(this.h.scaffold() ? THROWAWAY_BLOCKS : [])])];
  }

  /** Track B16: a fetch build refused after its plan: its kinds and when (buildKinds). */
  private refusedBuild: { kinds: BuildKinds; at: number; label: string } | undefined;

  /** Track B16: a fetch build was refused after its plan: its kinds stay protected (buildKinds). */
  private refusedAfterPlan(plan: Pick<Plan, 'spec' | 'materials'>): void {
    this.refusedBuild = { kinds: kindsOf(plan.materials), at: this.now(), label: plan.spec.label };
    this.h.log.info(`build: ${plan.spec.label} refused after its plan: its boxes, items and loose-only items stay the build's for the home chores until another build, \`!build stop\` or ${Math.round(REFUSED_KEEP_MS / 60_000)} min`);
  }

  /** The build kept in memory or in its progress file (running, paused, stopped, resumable; Track B15). */
  private storedKinds(): BuildKinds {
    // (with the build's box: no container in it is a home container while the build exists)
    const withBox = (k: { boxes: string[]; items: string[] }, box: { min: Cell; max: Cell } | undefined): BuildKinds => (box ? { ...k, box } : k);
    const live = this.jobRun?.job.plan ?? (this.proc && !this.proc.done ? this.proc.runner.plan : undefined);
    if (live) return withBox(kindsOf(live.materials), this.progress?.data.box);
    const p = this.progress;
    if (p) return p.resumable() ? withBox(p.data.kinds ?? (this.last ? kindsOf(this.last.materials) : { boxes: [], items: [] }), p.data.box) : { boxes: [], items: [] };
    const file = this.h.progressFile?.();
    if (!file) return { boxes: [], items: [] };
    if (this.fileKinds?.file !== file) {
      const d = loadProgress(file, () => undefined);
      this.fileKinds = { file, kinds: d && (d.state !== 'done' || d.count < d.total) ? withBox(d.kinds ?? { boxes: [], items: [] }, d.box) : undefined };
    }
    return this.fileKinds.kinds ?? { boxes: [], items: [] };
  }

  private needCache: { job: object; at: number; need: Map<string, number> } | undefined;

  /**
   * Track B15 (decision 0144): what the running job's cells still to place use, by item (none without a job), at most
   * a second old: a craft's tag cell (any planks) takes another match first (tasks/process/build.ts buildNeedOf).
   */
  needAhead(): ReadonlyMap<string, number> | undefined {
    const job = this.jobRun?.job;
    if (!job) return undefined;
    const now = this.now();
    if (this.needCache?.job !== job || now - this.needCache.at > 1000) this.needCache = { job, at: now, need: job.needAhead() };
    return this.needCache.need;
  }

  /** Track B6: a shulker box kind the build places (an empty one is a build block, never stow room). */
  private ownBox(name: string): boolean {
    const p = this.jobRun?.job.plan ?? (this.proc && !this.proc.done ? this.proc.runner.plan : this.last);
    return isShulkerBox(name) && (p?.materials[name] ?? 0) > 0;
  }

  /** Track B6: the bill's items kept while the fetch works through it (what it brings, takes out, crafts and smelts from). */
  private keepBill(b: Bill): void {
    this.keepNow = new Set(); // (this bill's, not every bill's since the command)
    for (const i of b.items) this.keepNow.add(i.item);
    for (const x of [...b.bring, ...b.unbox]) this.keepNow.add(x.item);
    for (const s of b.smelts) this.keepNow.add(s.input);
    for (const f of b.fuel) {
      this.keepNow.add(f.item);
      if (f.from) this.keepNow.add(f.from.item);
    }
    for (const c of b.crafts) {
      this.keepNow.add(c.item);
      for (const part of (b.items.find((i) => i.item === c.item)?.from ?? '').split(', ')) if (part) this.keepNow.add(part.replace(/^\d+ /, ''));
    }
  }

  private async runBuild(line: ChatLine, args: readonly string[], reply: (m: string, tag?: TagLike) => void): Promise<void> {
    const session = this.h.session?.(); // Track B16: a drop from here on is seen by the bill
    const feet = this.h.position();
    let loaded: (Structure & { file?: string }) | undefined;
    const parsed = parseSpec(args, {
      feet,
      load: (n) => {
        loaded = this.h.load(n);
        return loaded;
      },
      ...(this.h.groundTop ? { ground: (x: number, z: number) => this.h.groundTop!(x, z) } : {}), // Track B7
      ...this.mapContext(), // Track B8
      design: (n) => this.designDigs(n), // decision 0170
      preset: (n, at, rot) => this.presetDigs(n, at, rot),
    });
    if (!parsed.ok) return reply(`build: ${parsed.error}${parsed.error.startsWith('unknown build') ? ` (usage: !build ${BUILD_HELP})` : ''}`, BUILD_REFUSED);
    this.lastUnknown = parsed.unknown ?? [];
    // Track B33: in creative the blocks come from the creative inventory: a build with or without `fetch` takes what it
    // lacks there, and as a job its rounds are takes (no materials refusal, no fetch, no gather, no upkeep)
    const creative = this.creativeOn();
    const ctx: StartCtx = { line, args: [...(parsed.args ?? args)], feet: feet ? { x: Math.floor(feet.x), y: Math.floor(feet.y), z: Math.floor(feet.z) } : { x: 0, y: 0, z: 0 }, fetch: parsed.fetch || creative, ...(loaded ? { file: { name: loaded.name, sha256: structureHash(loaded) } } : {}), ...(parsed.skipMissing ? { skipMissing: true } : {}), ...(session !== undefined ? { session } : {}) };
    // Track B4: the shulker boxes handed over (dropped near the bot) first, so the bill counts what they hold
    this.startStep('picking up the shulker boxes handed over', parsed.spec.label); // Track B26
    if (parsed.fetch && !creative && !(await this.pickUpHanded(reply))) return;
    if (!creative) await this.upkeep.start(parsed.spec, BuildController.boxOfSpec(parsed.spec), parsed.fetch, () => this.disposed, () => this.startStep('the tools first: an anvil renewal that saves the build time', parsed.spec.label)); // Track K9
    this.startStep('planning');
    // Track B3: over one section: a job, planned a section at a time
    if (buildCells(parsed.spec) > SECTION_CELLS) return this.startJob(ctx, parsed.spec, reply);
    // Track B17 (decision 0146): snow layers melt: a job, which reads them again before `done` (a plain run does not)
    if (parsed.spec.places.some((p) => melts(p.name))) return this.startJob(ctx, parsed.spec, reply);
    // Track B19 (decision 0148): water or lava in the cells a file leaves empty inside its box: a job, which drains it
    if (parsed.spec.kind === 'file' && hasDrain(this.h.world, parsed.spec.places)) return this.startJob(ctx, parsed.spec, reply);
    // Track B30 (decision 0160 addendum): a map art is a job, whose end check reads every cell and pixel before `done` (a
    // plain run reads none)
    if (parsed.spec.map) return this.startJob(ctx, parsed.spec, reply);
    const plan = await this.plan(parsed.spec, reply);
    if (!plan) return;
    // Track B30: cells past the loaded world: a job, which walks there, plans them and reads them before `done` (a plain
    // run left them out of its count: `done, 192 / 192 placed` for a strip of 512 whose plan skipped 320 not loaded)
    const unloaded = plan.skipped.filter((x) => x.reason === 'unloaded').length;
    if (unloaded > 0 && this.h.approach) {
      this.h.log.info(`build: ${unloaded} cell${unloaded === 1 ? '' : 's'} past the loaded world: run as a job (it walks there, plans ${unloaded === 1 ? 'it' : 'them'} and reads every cell before done)`);
      return this.startJob(ctx, parsed.spec, reply);
    }
    // Track B20 (decision 0149): cells no walk of the plan reaches from here: a job, which walks to them and plans again
    if (plan.unreached?.length && this.h.approach) {
      this.h.log.info(`build: ${plural(plan.unreached.length, 'cell')} no walk from here gets to: run as a job (it walks there and plans again)`);
      return this.startJob(ctx, parsed.spec, reply);
    }
    let m = this.materialsFor(plan);
    if (!m.ok && creative) {
      // Track B33: what the plan lacks from the creative inventory; what does not fit is taken in rounds by a job
      this.startStep('taking the blocks from the creative inventory', parsed.spec.label);
      const t = await this.creativeStock(m, parsed.spec.label);
      if (t?.failed && !Object.keys(t.took).length) return reply(`build: ${t.failed}`);
      m = this.materialsFor(plan);
      if (!m.ok) return this.startJob(ctx, parsed.spec, reply);
    }
    if (!m.ok) {
      if (!parsed.fetch) return this.sayRefused(`build ${plan.spec.label} refused`, this.refusedFor(plan, m, plan.scaffolds, 'first'), reply);
      // Track B3: more than the inventory holds: fetched in rounds as the build goes
      if (!this.fits(plan)) return this.startJob(ctx, parsed.spec, reply);
      return this.fetchThenBuild(line, plan, m, reply, ctx);
    }
    // Track B15 (decision 0144): all of it had but not all of it fits the free slots (the boxes hold it): a job, whose
    // rounds make room at home; a plain run stopped at its first block with 0 free slots (`my inventory is full (my
    // shulker boxes still hold 64 stone)`) beside home chests with room
    if (parsed.fetch && !this.fits(plan)) return this.startJob(ctx, parsed.spec, reply);
    this.start(plan, reply, ctx);
  }

  /**
   * Track B8 (decision 0133): what a map art's spec reads of the world: the blocks a support can click (a valley art's
   * supports) and, for a new build (`above`), what stands in or over its cells.
   */
  private mapContext(above = true): Pick<SpecContext, 'solid' | 'above'> {
    const solid = (x: number, y: number, z: number): boolean | undefined => {
      const b = this.h.world.blockAt({ x, y, z });
      return !b || b.name === 'unknown' ? undefined : clickable(b);
    };
    return { solid, ...(above && this.h.standsAbove ? { above: (x: number, z: number, y: number) => this.h.standsAbove!(x, z, y) } : {}) };
  }

  /** Track B3: the options every plan is made with. */
  private planOptions(job = false): Omit<PlanOptions, 'start'> {
    // (Track B28, decision 0169: a build not run as a job walks walkways too, with the setting on)
    const walkways = this.h.walkways?.() ? { walkways: { water: this.h.waterReady?.() ?? false } } : {};
    // (Track B35, decision 0171: the rising column with the setting on and a water bucket carried; a job checks the bucket at each section)
    const rise = this.h.rise?.() ?? 0;
    return { scaffold: this.h.scaffold(), shapeOf: this.h.shapeOf, maxColumn: this.h.columnMax?.() ?? 6, safeEdge: SAFE_EDGE, ...walkways, ...(rise > 0 && (job || (this.h.waterReady?.() ?? false)) ? { rise } : {}) };
  }

  private stackOf(item: string): number {
    return Math.max(1, this.h.stack?.(item) ?? maxStackOf(item));
  }

  /** Track B3: inventory slots the build's items may fill: the 36 less the slots of other items, less SLOT_MARGIN. */
  private freeSlots(items: Iterable<string>): number {
    const mine = new Set(items);
    for (const k of THROWAWAY_BLOCKS) mine.add(k);
    let other = 0;
    // (Track F23: a kept slot is another item's, whatever its name: the fireworks box of a kind the build places)
    const kept = this.keptNow();
    (this.h.slots?.().slice(0, 36) ?? []).forEach((s, i) => {
      if (s && s.count > 0 && (!mine.has(s.name) || kept.has(i))) other++;
    });
    return Math.max(1, 36 - other - SLOT_MARGIN);
  }

  /**
   * Track B29 (decision 0167 addendum 4): a fetch round's asks (BuildJob.roundNeed with RoundRoom). Its slots: the free
   * slots now, where every carried stack holds its slot (freeSlots counts the throwaway kinds' as free, and roundNeed counts
   * what is had of a kind as there already: a map art's carried cobblestone and dirt were counted twice), the slots it may
   * park and its share of the boxes' room, less the food's. The asks leave SLOT_MARGIN free, or a slot for each kind the
   * next sections need and the asks leave short and the take's (HOME_TAKE_FREE), and the scaffold's new stacks.
   */
  roundAsks(job: BuildJob, boxShare = 0): ReturnType<BuildJob['roundNeed']> {
    const slots = freeSlotsOf(this.h.slots?.() ?? []) + this.parkable([...Object.keys(job.plan.materials), ...this.looseOnly()]) + boxShare - this.foodSlots();
    return job.roundNeed(Math.max(0, slots), (it) => this.stackOf(it), { margin: SLOT_MARGIN, keepFree: HOME_TAKE_FREE });
  }

  /**
   * Track B9 (decision 0134): slots of other items (not the build's: freeSlots counts them as taken) that a fetch round
   * parks in the home chests when short of room: not the kit, the throwaway reserve or a shulker box; at most the home
   * chests' free slots.
   */
  private parkable(items: Iterable<string>): number {
    if (!this.h.park) return 0;
    const room = this.h.parkRoom?.() ?? 0;
    if (room <= 0) return 0;
    const mine = new Set(items);
    let n = 0;
    for (const s of this.h.slots?.().slice(0, 36) ?? []) if (s && s.count > 0 && !mine.has(s.name) && !THROWAWAY_BLOCKS.includes(s.name) && !isShulkerBox(s.name) && !(this.h.kit?.(s.name) ?? false)) n++;
    return Math.min(n, room);
  }

  /** Track B3: the plan's blocks (and its scaffold blocks) fit in the inventory at once (unknown without the slots: yes). */
  private fits(plan: Pick<Plan, 'materials' | 'scaffoldPeak'>): boolean {
    if (!this.h.slots) return true;
    const need = billNeeds(plan.materials);
    let stacks = Math.ceil((plan.scaffoldPeak + this.h.throwawayMin()) / 64);
    for (const [it, n] of need) stacks += Math.ceil(n / this.stackOf(it));
    return stacks <= this.freeSlots(need.keys());
  }

  private async plan(spec: BuildSpec, reply: (m: string) => void): Promise<Plan | undefined> {
    const start = this.h.position();
    if (!start) {
      reply('build: my position is unknown');
      return undefined;
    }
    try {
      const plan = await planBuildAsync(this.h.world, spec, { ...this.planOptions(), start });
      this.last = plan;
      this.h.log.info(`build: planned ${planLine(plan)} in ${plan.ms.toFixed(0)} ms (${plural(plan.steps.length, 'step')}${plan.stateful ? `, ${plan.stateful} with states, ${plan.turned ?? 0} with a turned view` : ''})${plan.notes?.length ? `; ${plan.notes.join('; ')}` : ''}`);
      if (plan.refused?.length) this.h.log.info(`build: refused ${plan.refused.map((r) => `${r.name} at ${r.pos.x} ${r.pos.y} ${r.pos.z} (${r.reason})`).join('; ')}`);
      return plan;
    } catch (e) {
      reply(`build: ${e instanceof PlanError || e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  }

  /**
   * Track NP1: a few blocks another job places with the builder (a portal's frame, skills/portal/job.ts): planned from
   * `start` with every build's options and run by the builder's runner in that job's own process (no fetch round, no
   * progress file, no hold: the job is a user process of its own).
   */
  async ownWork(spec: BuildSpec, start: Cell): Promise<{ plan: Plan; runner: BuildWork }> {
    const plan = await planBuildAsync(this.h.world, spec, { ...this.planOptions(), start });
    this.h.log.info(`build: ${spec.label}: planned ${planLine(plan)} in ${plan.ms.toFixed(0)} ms (${plural(plan.steps.length, 'step')})`);
    return { plan, runner: this.h.runner(plan) };
  }

  private materialsFor(plan: ScaffoldAsk): Materials {
    const boxed = this.h.boxed?.bind(this.h);
    // (Track B29: the reserve is held by the throwaway kinds the build is not short of)
    return materialsOf(plan, this.h.inventory, reserveWithout({ throwawayMin: this.h.throwawayMin() }, plan.scaffoldOff), boxed, plan.scaffoldOff);
  }

  /**
   * Track B32 (BuildJob.roundSame): of `n` of an item, how many the bot can have without a gather: carried (beyond the
   * reserve), boxed, loose in the read home chests and made from those (the bill with no `!get`).
   */
  stockedOf(item: string, n: number): number {
    const r = { throwawayMin: this.h.throwawayMin() };
    const loose = new Map<string, number>();
    for (const s of this.h.slots?.().slice(0, 36) ?? []) {
      if (!s || s.count <= 0 || loose.has(s.name)) continue;
      const u = usable(this.h.inventory, s.name, r);
      if (u > 0) loose.set(s.name, u);
    }
    const bx = this.h.boxes?.();
    const ctx = this.h.bill?.();
    const boxed = bx ? bx.contents() : new Map<string, number>();
    const home = this.lessWorn(ctx?.home() ?? new Map());
    const can = (m: number): boolean =>
      (billOf({
        need: new Map([[item, m]]),
        loose,
        boxed,
        home,
        ...(ctx?.recipes ? { recipes: ctx.recipes } : {}),
        ...(ctx?.chain ? { chain: ctx.chain } : {}),
        furnaceNear: ctx?.furnaceNear() ?? false,
        get: () => undefined,
      }).items.find((x) => x.item === item)?.short ?? m) === 0;
    // (a craft the pool cannot make whole is short whole: the most that can be had, searched)
    if (n <= 0 || can(n)) return Math.max(0, n);
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (can(mid)) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Track B2: the bill of materials of a plan against the inventory, the boxes and the home chests (Track B3: or of a round's need). */
  billFor(plan: ScaffoldAsk & { spec?: BuildSpec; steps?: readonly { op: string; height?: number }[] }, m: Materials = this.materialsFor(plan)): Bill {
    const own = billNeeds(plan.materials);
    const need = new Map(own);
    // (Track B29: under the kind the round asks its scaffold as, cobblestone unless the build is short of it)
    const scaffoldKind = plan.scaffoldKind ?? 'cobblestone';
    if (m.scaffoldShort > 0) need.set(scaffoldKind, (need.get(scaffoldKind) ?? 0) + m.scaffoldShort);
    // Track B28 (decision 0169 addendum): the water bucket is build gear: with none carried, one from the home chests
    const home0 = this.h.bill?.()?.home();
    for (const [k, n] of bucketGear({ wants: this.wantsBucket(plan.spec, plan.steps), carried: (i) => this.h.inventory.count(i), home: (i) => home0?.get(i) ?? 0 })) need.set(k, Math.max(need.get(k) ?? 0, n));
    const r = reserveWithout({ throwawayMin: this.h.throwawayMin() }, plan.scaffoldOff); // (Track B29)
    const loose = new Map<string, number>();
    const names = new Set<string>(need.keys());
    for (const s of this.h.slots?.().slice(0, 36) ?? []) if (s && s.count > 0) names.add(s.name);
    for (const n of names) {
      let u = usable(this.h.inventory, n, r);
      // Track B3: a scaffold short counts every carried throwaway block beyond the build's own already (the scaffold
      // takes the reserve too): only the build's own may cover a need, or the short is counted as carried twice
      if (m.scaffoldShort > 0 && THROWAWAY_BLOCKS.includes(n)) u = Math.min(u, own.get(n) ?? 0);
      if (u > 0) loose.set(n, u);
    }
    // Track B4: everything the carried boxes hold (the making draws on it too); without the box layer the build's own items
    const bx = this.h.boxes?.();
    const boxed = bx ? bx.contents() : new Map<string, number>();
    if (!bx) {
      for (const n of need.keys()) {
        const b = this.h.boxed?.(n) ?? 0;
        if (b > 0) boxed.set(n, b);
      }
    }
    const ctx = this.h.bill?.();
    const carriedThrowaway = THROWAWAY_BLOCKS.reduce((a, k) => a + this.h.inventory.count(k), 0);
    // Track B17 (decision 0146): snowballs are got only with a shovel and snow known near (never the build's own)
    const noSnow = [...need.keys()].some((k) => SNOW_ITEMS.has(k)) ? this.snowWhy(ctx) : undefined;
    // Track B18: what a get of a throwaway kind is for, said with the step
    // (Track B29: what the reserve's kinds carry: a kind the build is short of holds none of it, so a round that brings
    // the scaffold's kind brings the reserve's share too and the short kind's blocks stay the build's)
    const reserveKinds = r.throwaway ?? THROWAWAY_BLOCKS;
    const reserveShort = Math.max(0, r.throwawayMin - reserveKinds.reduce((a, k) => a + this.h.inventory.count(k), 0));
    this.throwawayWhy = m.scaffoldShort > 0 || reserveShort > 0 ? `throwaway blocks: ${carriedThrowaway} carried; ${m.scaffoldShort} short for ${plan.scaffoldPeak} scaffold blocks, ${reserveShort} short of the reserve ${r.throwawayMin}` : undefined;
    const bill = billOf({
      need,
      loose,
      boxed,
      home: this.lessWorn(ctx?.home() ?? new Map()), // (Track B26: not the worn tools the build parked there)
      ...((this.h.homeChests?.() ?? 0) > 0 ? { homeRead: true } : {}), // Track B26: `the home chests are out of it`
      ...(ctx?.recipes ? { recipes: ctx.recipes } : {}),
      ...(ctx?.chain ? { chain: ctx.chain } : {}),
      furnaceNear: ctx?.furnaceNear() ?? false,
      reserve: { kinds: reserveKinds, short: reserveShort },
      silk: carriesSilkTouch(this.h.slots?.().slice(0, 36) ?? []), // Track B11
      ...(noSnow ? { noSnow } : {}), // Track B17
      ...(ctx?.dimension ? { dimension: ctx.dimension() } : {}), // Track B20
      ...(this.failedGets.size ? { failed: this.failedGets } : {}), // Track B20
    });
    // Track F23: what is carried of a build item but kept (the fireworks box, a box that holds items) is said with it
    const kept = this.h.kept?.() ?? [];
    if (kept.length) {
      for (const it of bill.items) {
        const note = keptNote(kept, it.item);
        if (note) it.kept = note;
      }
    }
    // Track B27: the scaffold short (counted under cobblestone above): a round asked for a throwaway kind gets it
    // (Track B29: not the kinds the build is short of: an ask for one of them is the build's own)
    if (m.scaffoldShort > 0) bill.scaffold = { item: scaffoldKind, short: m.scaffoldShort, kinds: THROWAWAY_BLOCKS.filter((k) => !(plan.scaffoldOff ?? []).includes(k)) };
    return bill;
  }

  // ---- decision 0170: what `!design` reads of the builder (its stock, what it can get, a design's bill)

  /** What the bot carries (loose and in its boxes) and what the home chests hold (the chest memory), by item. */
  designStock(): { carried: Map<string, number>; home: Map<string, number> } {
    const carried = new Map<string, number>();
    for (const s of this.h.slots?.().slice(0, 36) ?? []) if (s && s.count > 0) carried.set(s.name, (carried.get(s.name) ?? 0) + s.count);
    const bx = this.h.boxes?.();
    for (const [k, n] of bx ? bx.contents() : []) carried.set(k, (carried.get(k) ?? 0) + n);
    return { carried, home: new Map(this.h.bill?.()?.home() ?? []) };
  }

  /** Of `items`, the ones the bot gets itself in any count with nothing in stock (gathered, mined, crafted, smelted). */
  canGet(items: readonly string[]): string[] {
    const ctx = this.h.bill?.();
    const dim = ctx?.dimension?.();
    return items.filter((item) => {
      const b = billOf({ need: new Map([[item, 64]]), loose: new Map(), ...(ctx?.recipes ? { recipes: ctx.recipes } : {}), ...(ctx?.chain ? { chain: ctx.chain } : {}), furnaceNear: true, ...(dim !== undefined ? { dimension: dim } : {}) });
      return b.cannot.length === 0;
    });
  }

  /** A design's bill: what the bot has, brings, makes and gets of its blocks (`materials`: item -> count; no scaffold). */
  designBill(materials: Record<string, number>): Bill {
    return this.billFor({ materials, scaffoldPeak: 0 });
  }

  /**
   * Track DG6 (decision 0170 addendum 4): a design's bill as a person reads it, from the builder's own bill: the need is
   * what `!build design` still places now (the site work's cells still free, the structure's cells not holding their
   * block; a cell not loaded counts), its rows and totals (skills/build/design/bom.ts). The one source of `!design`'s
   * reply, `!design bill`, `!build materials design` and the panel's table; the instant build reads it too.
   */
  designBillOf(d: DesignFile): DesignBill {
    return this.designBillOfNeed(designNeedNow(this.h.world, designParts(d)));
  }

  /** Track PV1: the bill of a design's need counted elsewhere (the panel's worker, on a snapshot of `designWorld`). */
  designBillOfNeed(n: DesignNeed): DesignBill {
    return designBillOf(n.need, this.designBill(Object.fromEntries(n.need)), n.blocksOf);
  }

  /** Track PV1: the world a design's need reads (designNeedNow). */
  designWorld(): BlockReader {
    return this.h.world;
  }

  /** decision 0170: a design as the builder's parts see it. */
  private designPlaced(d: DesignFile & { file: string; undo?: UndoCell[] }, flags: readonly string[]): PlacedParts {
    const places = designPlaces(d);
    return {
      kind: 'design',
      name: d.name,
      places,
      digs: d.digs.map(([x, y, z]) => ({ x, y, z })),
      site: designSite(d),
      ...(d.undo?.length ? { undo: d.undo } : {}),
      at: { x: d.at[0], y: d.at[1], z: d.at[2] },
      rotation: d.rotation,
      file: d.file,
      command: `build design ${d.name}${flags.length ? ` ${flags.join(' ')}` : ''}`,
      again: () => {
        const x = this.h.design?.(d.name);
        return x ? this.designPlaced(x, flags) : undefined;
      },
    };
  }

  /** decision 0170: a preset placed at `at` turned by `rot`: its clear cells and its own cells are the ones it may dig. */
  private presetPlaced(p: Preset & { file: string }, at: Cell, rot: Rotation, flags: readonly string[]): PlacedParts {
    const t = presetStructure(p);
    const s = readLayers(JSON.stringify({ name: p.name, layers: t.layers, legend: t.legend }), p.name);
    const places = placeStructure(s, at, rot);
    const clear: BuildBlock[] = [];
    for (const [x1, y1, z1, x2, y2, z2] of t.clear) {
      for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) clear.push({ pos: { x, y, z }, name: 'air' });
    }
    const digs = [...placeStructure({ size: s.size, blocks: clear }, at, rot).map((b) => b.pos), ...places.map((b) => b.pos)].sort((a, b) => b.y - a.y || a.x - b.x || a.z - b.z);
    return {
      kind: 'preset',
      name: p.name,
      places,
      digs,
      site: [],
      at,
      rotation: rot,
      file: p.file,
      command: `build preset ${p.name} ${at.x} ${at.y} ${at.z} ${rot}${flags.length ? ` ${flags.join(' ')}` : ''}`,
      again: () => {
        const x = this.h.preset?.(p.name);
        return x ? this.presetPlaced(x, at, rot, flags) : undefined;
      },
    };
  }

  /**
   * decision 0170: what is left of a design's or a preset's parts before its structure: the cells to dig (not free, not
   * water or lava, not holding the block the build puts there, not a block a player built: those are left as they are,
   * `built`; a cell not loaded is kept) and the site work's cells still free. decision 0170 addendum: a cell another
   * version of the design built (`undo`) is dug when it holds that version's block and this one wants another there or
   * none, so a version built over another takes the other's blocks down first (they are no player's).
   */
  partsLeft(p: Pick<PlacedParts, 'places' | 'digs' | 'site' | 'undo'>): { digs: Cell[]; site: BuildBlock[]; built: number } {
    const key = (c: Cell): string => `${c.x},${c.y},${c.z}`;
    const want = new Map([...p.places, ...p.site].map((b) => [key(b.pos), blockId(b.name)] as const));
    const cellAt = (c: Cell) => {
      const b = this.h.world.blockAt(c);
      return b ? siteCellOf(asBlockInfo(b)) : undefined;
    };
    const seen = new Set<string>();
    // another version's blocks first: a cell this version digs too is then dug, not left as a player's
    const digs: Cell[] = p.undo?.length ? undoDigs(p.undo, want, cellAt, seen) : [];
    let built = 0;
    for (const c of p.digs) {
      if (seen.has(key(c))) continue;
      seen.add(key(c));
      const cell = cellAt(c);
      if (!cell) {
        digs.push(c);
        continue;
      }
      if (cell.free || cell.liquid) continue;
      const w = want.get(key(c));
      if (w && sameBlock(w, cell.name)) continue;
      if (cell.built) built++;
      else digs.push(c);
    }
    if (p.undo?.length) digs.sort((a, b) => b.y - a.y || a.x - b.x || a.z - b.z);
    const site = p.site.filter((b) => {
      const cell = cellAt(b.pos);
      return !cell || (cell.free && !sameBlock(blockId(b.name), cell.name));
    });
    return { digs, site, built };
  }

  /**
   * decision 0170: the next part of `!build design <name>` or `!build preset <name> ...`: what it digs (`design <name>
   * dig`, `preset <name> x y z rot dig`), the site work's blocks (`design <name> site`), then its structure (`file <name>
   * x y z rot`, the design's or the preset's own file). decision 0170 addendum: a structure whose every block is there
   * already (a version built over another that only took blocks away) is no build: its done line instead (`{ said }`).
   */
  private nextPart(p: PlacedParts, line: ChatLine, flags: readonly string[]): string[] | string | { said: string } {
    const { digs, site, built } = this.partsLeft(p);
    if (built) this.h.log.info(`build: ${p.kind} ${p.name}: ${plural(built, 'cell')} it digs ${built === 1 ? 'holds' : 'hold'} a block a player built: left as ${built === 1 ? 'it is' : 'they are'}`);
    const at = [String(p.at.x), String(p.at.y), String(p.at.z), String(p.rotation)];
    if (digs.length) {
      const label = p.kind === 'design' ? `design ${p.name} [dig out]` : `preset ${p.name} at ${p.at.x} ${p.at.y} ${p.at.z}${p.rotation ? ` (${p.rotation})` : ''} [dig out]`;
      this.designNext = { label, part: 'dig', placed: p.again, command: p.command, line, left: digs.length, round: this.partRound(p, 'dig'), then: site.length + p.places.length, fetch: this.fetchOf([...site, ...p.places]) };
      this.h.log.info(`build: ${p.kind} ${p.name}: ${plural(digs.length, 'cell')} to dig first${site.length ? `, then ${plural(site.length, 'block')} of site work` : ''}, then its ${plural(p.places.length, 'block')}`);
      return p.kind === 'design' ? ['design', p.name, 'dig', ...flags] : ['preset', p.name, ...at, 'dig', ...flags];
    }
    if (site.length) {
      this.designNext = { label: `design ${p.name} [site work]`, part: 'site', placed: p.again, command: p.command, line, left: site.length, round: this.partRound(p, 'site') };
      this.h.log.info(`build: design ${p.name}: ${plural(site.length, 'block')} of site work, then its ${plural(p.places.length, 'block')}`);
      return ['design', p.name, 'site', ...flags];
    }
    this.designNext = undefined;
    this.lastPart = undefined;
    // (its structure is a file build of its own file: a structure file of the same name found first would be built)
    let found: string | undefined;
    try {
      found = this.h.load(p.name).file;
    } catch {
      found = undefined;
    }
    if (!found || resolve(found) !== resolve(p.file)) return found ? `the structure file ${found} has the ${p.kind}'s name: rename one of them` : `${p.kind} ${p.name}: its file is not in a build folder`;
    const there = this.structureThere(p);
    if (there) return { said: there };
    return ['file', p.name, ...at, ...flags];
  }

  /**
   * decision 0170 addendum: the done line of a design or preset whose structure has nothing left to place (each cell
   * holds its block, or another block the file build would leave too: the plan's `cellFill`), else undefined. A cell
   * not loaded is left to the build.
   */
  structureThere(p: Pick<PlacedParts, 'kind' | 'name' | 'places' | 'at'>): string | undefined {
    let already = 0;
    let other = 0;
    // (its block in other states: a door the bot walked through left open, measured on bds-build)
    const states = new Map<string, number>();
    for (const c of resolveBlocks(p.places).cells) {
      const b = this.h.world.blockAt(c.block.pos);
      const f = b ? cellFill(c.placement, b) : 'open';
      if (f === 'open') return undefined;
      if (f === 'already') already++;
      else if (b && sameBlock(c.placement.name, b.name)) states.set(c.placement.name, (states.get(c.placement.name) ?? 0) + 1);
      else other++;
    }
    const where = p.kind === 'preset' ? ` at ${p.at.x} ${p.at.y} ${p.at.z}` : '';
    const moved = [...states].map(([n, k]) => `${k} ${n}`).join(', ');
    return `build ${p.kind} ${p.name}${where}: done, its ${plural(already, 'block')} there already${moved ? `, ${moved} in other states (left)` : ''}${other ? `, ${plural(other, 'cell')} holding another block (left)` : ''}`;
  }

  /** `!build design <name> [flags]`. */
  private designArgs(line: ChatLine, args: readonly string[]): ReturnType<BuildController['nextPart']> {
    const name = (args[1] ?? '').toLowerCase();
    if (!name) return `usage: !build ${DESIGN_BUILD_USAGE}`;
    if (!this.h.design) return 'designs need the config folder (not with --no-config)';
    const d = this.h.design(name);
    if (!d) return `no design ${name} (!design list)`;
    const flags = withFetch(args.slice(2).map((f) => f.toLowerCase()));
    return this.nextPart(this.designPlaced(d, flags), line, flags);
  }

  /** `design <name>` or `preset <name> [x y z] [rot]` as its structure's file build (`file <name> x y z rot`). */
  private structureArgs(args: readonly string[]): string[] | string {
    let p: PlacedParts;
    if ((args[0] ?? '').toLowerCase() === 'design') {
      const name = (args[1] ?? '').toLowerCase();
      if (!name || args.length > 2) return `usage: !build materials design <name>`;
      const d = this.h.design?.(name);
      if (!d) return this.h.design ? `no design ${name} (!design list)` : 'designs need the config folder (not with --no-config)';
      p = this.designPlaced(d, []);
    } else {
      const pl = presetPlace(args, this.h.position());
      if (typeof pl === 'string') return pl;
      const pr = this.h.preset?.(pl.name);
      if (!pr) return `no preset ${pl.name} (!design presets)`;
      p = this.presetPlaced(pr, pl.at, pl.rot, []);
    }
    return ['file', p.name, String(p.at.x), String(p.at.y), String(p.at.z), String(p.rotation)];
  }

  /**
   * Track B33 (decision 0157 addendum "instant builds"): the cells `design <name>`, `preset <name> [x y z] [rot]` or
   * `file <name> ...` stands in when it is done (its blocks, its site work, what it digs), for an op'd bot's commands
   * (commands-operator.ts: `!build ... instant`); or why not. The rules are the builder's: the site work goes into the
   * cells it finds free (or digs), a block a player built is left (a block another version of the design put there is
   * not a player's), a buried preset needs a design. Track B38: `touched`, the cells a stopped run of the same build
   * changed: a site block there is still the build's (a box of the run over it is no ground).
   */
  instantCells(args: readonly string[], touched?: (p: Cell) => boolean): { what: string; again: string; instant: string; cells: BuildCells; args?: readonly string[]; note?: string } | string {
    const head = (args[0] ?? '').toLowerCase();
    const k3 = (c: Cell): string => `${c.x},${c.y},${c.z}`;
    if (head === 'design') {
      const name = (args[1] ?? '').toLowerCase();
      if (!name || args.length > 2) return 'usage: !build design <name> instant';
      if (!this.h.design) return 'designs need the config folder (not with --no-config)';
      const d = this.h.design(name);
      if (!d) return `no design ${name} (!design list)`;
      const p = this.designPlaced(d, []);
      const dug = new Set(p.digs.map(k3));
      const site = p.site.filter((b) => {
        const w = this.h.world.blockAt(b.pos);
        const c = w ? siteCellOf(asBlockInfo(w)) : undefined;
        return !c || c.free || dug.has(k3(b.pos)) || sameBlock(blockId(b.name), c.name) || (touched?.(b.pos) ?? false);
      });
      const undo = new Map((p.undo ?? []).map((u) => [k3(u.pos), u.names] as const));
      const mayReplace = (pos: Cell, now: { block: { name: string } }): boolean => (undo.get(k3(pos)) ?? []).some((n) => sameBlock(n, now.block.name));
      return { what: `design ${name}`, again: `!build design ${name}`, instant: `!build design ${name} instant`, cells: { blocks: [...p.places, ...site], digs: p.digs, ...(undo.size ? { mayReplace } : {}) } };
    }
    if (head === 'preset') {
      const pl = presetPlace(args, this.h.position());
      if (typeof pl === 'string') return pl;
      if (pl.flags.length) return 'usage: !build preset <name> [x y z] [rotation] instant';
      const pr = this.h.preset?.(pl.name);
      if (!pr) return `no preset ${pl.name} (!design presets)`;
      if (pr.ground === 'buried') return `preset ${pr.name} is dug into the ground and needs a way down to its door: ask for it with !design (it writes the way down for the place)`;
      const p = this.presetPlaced(pr, pl.at, pl.rot, []);
      const words = `preset ${pr.name} ${pl.at.x} ${pl.at.y} ${pl.at.z} ${pl.rot}`;
      return { what: `preset ${pr.name} at ${pl.at.x} ${pl.at.y} ${pl.at.z}${pl.rot ? ` (${pl.rot})` : ''}`, again: `!build ${words}`, instant: `!build ${words} instant`, cells: { blocks: p.places, digs: p.digs } };
    }
    if (head === 'file') {
      // (Track BD2: a map art instantly: flat at one level chosen from the ground, a noob line, what stands over it
      // cleared, its square and level said; its words with the level chosen, so a resume puts it at the same height)
      const map = (args[2] ?? '').toLowerCase() === 'map';
      const blockAt = (p: Cell): string | undefined => {
        const b = this.h.world.blockAt(p);
        return !b || b.name === 'unknown' ? undefined : b.name;
      };
      const parsed = parseSpec(args, { feet: this.h.position(), load: (n) => this.h.load(n), ...(this.h.groundTop ? { ground: (x: number, z: number) => this.h.groundTop!(x, z) } : {}), ...this.mapContext(), ...(map ? { instantMap: { blockAt } } : {}) });
      if (!parsed.ok) return parsed.error;
      const words = map && parsed.args ? parsed.args.join(' ') : args.join(' ');
      return { what: parsed.spec.label, again: `!build ${words}`, instant: `!build ${words} instant`, cells: { blocks: parsed.spec.places, digs: parsed.spec.digs ?? [] }, ...(map ? { args: parsed.args ?? [...args] } : {}), ...(map && parsed.spec.note ? { note: parsed.spec.note } : {}) };
    }
    return 'usage: !build design <name> instant, !build preset <name> [x y z] [rotation] instant or !build file <name> [x y z] [rotation] instant';
  }

  /** `!build preset <name> [x y z] [rot] [flags]`. */
  private presetArgs(line: ChatLine, args: readonly string[]): ReturnType<BuildController['nextPart']> {
    const pl = presetPlace(args, this.h.position());
    if (typeof pl === 'string') return pl;
    const p = this.h.preset?.(pl.name);
    if (!p) return `no preset ${pl.name} (!design presets)`;
    if (p.ground === 'buried') return `preset ${p.name} is dug into the ground and needs a way down to its door: ask for it with !design (it writes the way down for the place)`;
    const flags = withFetch(pl.flags);
    return this.nextPart(this.presetPlaced(p, pl.at, pl.rot, flags), line, flags);
  }

  /** The SpecContext hooks: a design's or a preset's parts left now. */
  private designDigs(name: string): { digs: Cell[]; site: BuildBlock[] } | string {
    const d = this.h.design?.(name);
    if (!d) return this.h.design ? `no design ${name} (!design list)` : 'designs need the config folder (not with --no-config)';
    const left = this.partsLeft(this.designPlaced(d, []));
    return { digs: left.digs, site: left.site };
  }

  private presetDigs(name: string, at: Cell, rot: Rotation): { digs: Cell[] } | string {
    const p = this.h.preset?.(name);
    if (!p) return `no preset ${name} (!design presets)`;
    return { digs: this.partsLeft(this.presetPlaced(p, at, rot, [])).digs };
  }

  /** The part of a design or a preset that runs (`ended`: it ended done): the next part goes in once the hold is over. */
  private designNext: { label: string; part: 'dig' | 'site'; placed: () => PlacedParts | undefined; command: string; line: ChatLine; ended?: boolean; left?: number; round?: number; then?: number; fetch?: number } | undefined;

  /** Track RF58: the fetch's seconds for these blocks by what is carried (fetchSeconds). */
  private fetchOf(blocks: readonly BuildBlock[]): number {
    const need = new Map<string, number>();
    for (const b of blocks) need.set(b.name, (need.get(b.name) ?? 0) + 1);
    const slots = this.h.slots?.() ?? [];
    return fetchSeconds(need, (n) => slots.reduce((a, x) => a + (x?.name.replace(/^minecraft:/, '') === n ? x.count : 0), 0));
  }
  /** The part dispatched last and its round (a part that made progress runs again: DESIGN_PART_ROUNDS). */
  private lastPart: { key: string; part: 'dig' | 'site'; round: number } | undefined;

  /** This part's round: the next one when the same part of the same design or preset ran last. */
  private partRound(p: PlacedParts, part: 'dig' | 'site'): number {
    const key = `${p.kind} ${p.name} ${p.at.x} ${p.at.y} ${p.at.z} ${p.rotation}`;
    const round = this.lastPart?.key === key && this.lastPart.part === part ? this.lastPart.round + 1 : 1;
    this.lastPart = { key, part, round };
    return round;
  }

  /** After a part ended done: the next one (the command again), or what is left of this one, said. */
  private designThen(): void {
    const n = this.designNext;
    if (!n?.ended) return;
    this.designNext = undefined;
    const p = this.disposed ? undefined : n.placed();
    if (!p) return;
    const left = this.partsLeft(p);
    const same = n.part === 'dig' ? left.digs.length : left.site.length;
    if (same && n.left !== undefined && same < n.left && (n.round ?? 1) < DESIGN_PART_ROUNDS) {
      // cells out of reach when the part was planned come in reach as a dig-out opens: the part again, while it gains
      this.h.log.info(`build: ${p.kind} ${p.name}: ${n.part === 'dig' ? 'dug' : 'built'} ${plural(n.left - same, 'cell')}, ${plural(same, 'cell')} left that were out of reach: the ${n.part === 'dig' ? 'dig-out' : 'site work'} again (round ${(n.round ?? 1) + 1} of ${DESIGN_PART_ROUNDS} at most)`);
      this.h.dispatch(n.line, n.command);
      return;
    }
    if (same) {
      this.lastPart = undefined;
      this.h.say(`build ${p.kind} ${p.name}: ${n.part === 'dig' ? 'dug out' : 'site work done'} but ${plural(same, 'cell')} left (out of reach or in the way): !build ${p.kind} ${p.name} tries again`, BUILD_ALERT);
      return;
    }
    this.h.log.info(`build: ${p.kind} ${p.name}: ${n.part === 'dig' ? 'dug out' : 'site work done'}; ${left.digs.length ? 'more to dig' : left.site.length ? 'its site work next' : 'its structure next'}`);
    this.h.dispatch(n.line, n.command);
  }

  /**
   * Track B17 (decision 0146): why `!get snowball` would get none now, or undefined: no shovel carried (snow drops
   * snowballs to a shovel only), no snow known near the bot that is not a cell of the running build.
   */
  private snowWhy(ctx: BillContext | undefined): string | undefined {
    const slots = this.h.slots?.().slice(0, 36);
    if (slots && !slots.some((x) => !!x && x.count > 0 && x.name.endsWith('_shovel'))) return 'no shovel carried: snow drops snowballs to a shovel only';
    const run = this.jobRun;
    const near = ctx?.snowNear?.((c) => run?.job.isBuildCell(c) ?? false);
    return near === false ? `no snow known within ${SNOW_NEAR} blocks of me outside the base` : undefined;
  }

  /** Track F23: the kept inventory slots now (none without the host's `kept`). */
  private keptNow(): Set<number> {
    return keptSet(this.h.kept?.() ?? []);
  }

  // ---- Track B5 (ADR 0130): replies that fit the chat, the full text kept

  /** The full texts kept, by topic, and the topic of the last one (what `!build more` shows). */
  private readonly full = new Map<string, BuildFullText>();
  private lastFull: string | undefined;

  /** The full texts kept, the newest first (the panel's GET /api/build). */
  texts(): BuildFullText[] {
    return [...this.full.values()].sort((a, b) => b.at - a.at);
  }

  /** Track B37: an instant build's end in full (the chat has its short line): the panel's build card, `!build more`. */
  keepFull(topic: string, title: string, lines: readonly string[]): void {
    this.keep(topic, title, lines);
  }

  /** Keep a reply's full text (wrapped to the page width) and log it once, an INFO line a line. */
  private keep(topic: string, title: string, lines: readonly string[]): void {
    const all = wrapAll(lines, FULL_BYTES);
    const kept = all.length > FULL_MAX_LINES ? [...all.slice(0, FULL_MAX_LINES - 1), `(${all.length - FULL_MAX_LINES + 1} more lines not kept)`] : all;
    const old = this.full.get(topic);
    this.full.set(topic, { topic, title, lines: kept, at: this.now() });
    this.lastFull = topic;
    if (old?.title === title && old.lines.join('\n') === kept.join('\n')) return;
    this.h.log.info(`build: ${title}: the full text, ${kept.length} line${kept.length === 1 ? '' : 's'} (${MORE} pages through it)`);
    kept.forEach((l, i) => this.h.log.info(`build: [${i + 1}/${kept.length}] ${l}`));
  }

  /**
   * A reply in at most REPLY_LINES lines: the full text when it fits, else `summary` (or the generic cut, fitLines), the
   * full text (or `kept`: the same facts, denser) kept for `!build more`.
   */
  fit(topic: string, title: string, full: readonly string[], summary?: () => string[], n = REPLY_LINES, kept?: () => string[]): string[] {
    const all = wrapAll(full);
    if (all.length <= n) return all;
    this.keep(topic, title, kept?.() ?? full);
    return summary ? summary().slice(0, n) : fitLines(full, n).lines;
  }

  /** `!build more [page]`: a page of the last full text kept. */
  more(page: number, topic = this.lastFull): string[] {
    const t = topic ? this.full.get(topic) : undefined;
    if (!t) return [`build: nothing more to show (a reply that leaves something out says +N more; ${MORE} then shows the rest)`];
    this.lastFull = t.topic;
    return pageLines(t.lines, page).lines;
  }

  /** `!build files [more [page]]`: the files, or a page of all of them. */
  files(page?: number): string[] {
    const list = this.h.files?.() ?? { files: [], more: 0 };
    const full = filesLines(list, FULL_BYTES);
    if (page !== undefined) {
      this.keep('files', 'build files', full);
      return this.more(page, 'files');
    }
    return this.fit('files', 'build files', filesLines(list), () => fitEntries(`build files: ${list.files.length} file${list.files.length === 1 ? '' : 's'}: `, fileEntries(list), ALL, REPLY_LINES), REPLY_LINES, () => full);
  }

  /** The materials reply's full text: the materials line, the refused blocks, the bill, every unknown block. */
  private materialsFull(plan: Pick<Plan, 'spec' | 'scaffolds' | 'refused'>, m: Materials, bill: Bill | undefined, unknown: readonly UnknownBlock[], prefix = 'materials for ', hint = '', width = BILL_LINE_MAX): string[] {
    const head = `${materialsLine(plan.spec.label, m, plan.scaffolds).replace(/^materials for /, prefix)}`;
    const lines = [hint ? `${head} ${hint}` : head];
    // Track B1: the blocks the builder refuses, with the reason (the rest is built); on its own line past the chat's length
    if (plan.refused?.length) {
      const r = refusedLine(plan.refused, Infinity, Infinity);
      if (lines[0]!.length + 2 + r.length <= BILL_LINE_MAX) lines[0] = `${lines[0]!}; ${r}`;
      else lines.push(`build: ${r}`);
    }
    // Track B31: a map art's pixels built as another block (coarse_dirt for dirt), said once
    const sn = stableNote(plan.spec.stable);
    if (sn) {
      if (lines[0]!.length + 2 + sn.length <= BILL_LINE_MAX) lines[0] = `${lines[0]!}; ${sn}`;
      else lines.push(`build: ${sn}`);
    }
    if (bill && !m.ok) lines.push(...billLines(plan.spec.label, bill, width));
    lines.push(...unknownLines(unknown, Infinity));
    return lines;
  }

  /** The materials' full text kept for `!build more`: with a bill, each fact once (materialsFullDense); else materialsFull. */
  private materialsKept(plan: Pick<Plan, 'spec' | 'scaffolds' | 'refused' | 'materials'>, m: Materials, bill: Bill | undefined, unknown: readonly UnknownBlock[], prefix = 'materials for ', hint = ''): string[] {
    if (!bill || m.ok) return this.materialsFull(plan, m, bill, unknown, prefix, hint, FULL_BYTES);
    const sn = stableNote(plan.spec.stable); // Track B31
    const dense = materialsFullDense({ prefix, label: plan.spec.label, materials: plan.materials, m, bill, unknown, tail: '', scaffolds: plan.scaffolds, ...(plan.refused?.length ? { refusedText: refusedLine(plan.refused, Infinity, Infinity) } : {}), ...(sn ? { note: sn } : {}) });
    if (hint) dense[0] = `${dense[0]!} ${hint}`;
    return dense;
  }

  /** A build refused for its blocks (no `fetch`): the materials, the bill, and how to fetch them. */
  private refusedFor(plan: Pick<Plan, 'spec' | 'scaffolds' | 'refused' | 'materials' | 'scaffoldPeak'>, m: Materials, scaffolds: number, when: 'first' | 'as it goes'): string[] {
    const bill = this.billFor(plan, m);
    const hint = `(add fetch to get, craft and smelt them ${when})`;
    const full = this.materialsFull({ ...plan, scaffolds }, m, bill, [], 'build: ', hint);
    return this.fit(
      'refused',
      `build ${plan.spec.label} refused`,
      full,
      () => materialsSummary({ prefix: 'build: ', label: plan.spec.label, materials: plan.materials, m, bill, ...(plan.refused ? { refused: plan.refused } : {}), ...noteOf(plan.spec), tail: ` ${hint.slice(0, -1)}; all: ${MORE})` }),
      REPLY_LINES,
      () => this.materialsKept({ ...plan, scaffolds }, m, bill, [], 'build: ', hint),
    );
  }

  /**
   * Track DG6: a refusal's lines: the first where the player sees it (BUILD_REFUSED), the rest as before; the whole of it
   * kept for the panel's build card and `!build more` (a refusal of a design's next part reached only the log before).
   */
  private sayRefused(title: string, lines: readonly string[], reply: (m: string, tag?: TagLike) => void): void {
    const kept = this.full.get('refused');
    if (kept?.title !== title || this.now() - kept.at > 1000) this.keep('refused', title, lines);
    lines.forEach((l, i) => (i === 0 ? reply(l, BUILD_REFUSED) : reply(l)));
  }

  /** A fetch refused before any command: what cannot be got, then the totals. */
  private cannotFor(plan: Pick<Plan, 'spec' | 'materials'>, m: Materials, bill: Bill): string[] {
    const full = (w: number) => [...packLines(['build: nothing fetched: cannot get', ...stepWords([cannotText(bill.cannot)])], w), materialsLine(plan.spec.label, m)];
    return this.fit('fetch', `build ${plan.spec.label}: nothing fetched`, full(BILL_LINE_MAX), () => [
      cannotLine('build: nothing fetched: ', bill.cannot),
      totalsLine({ prefix: 'materials for ', label: plan.spec.label, materials: plan.materials, m, bill, tail: '' }, 'none', ALL),
    ], REPLY_LINES, () => full(FULL_BYTES));
  }

  /**
   * The fetch's first reply: its steps, in two lines at most (the handed-over boxes' line may come before it: three in
   * all), else in one line of each step's biggest entry (stepsLine), the steps in full kept.
   */
  private fetchFirst(label: string, bill: Bill, eta?: string): string[] {
    const head = `build ${label}: fetching first: `;
    // (Track RF59, Realm check 55: the line ends with the whole job's estimate, the fetch's part in it)
    const words = stepWords(billSteps(bill));
    if (eta && words.length) words.push(`${words.pop()!};`, eta);
    const full = (w: number) => packLines([head.trimEnd(), ...words], w);
    return this.fit('fetch', `build ${label}: the fetch's steps`, full(BILL_LINE_MAX), () => [`${stepsLine(head, bill, ALL)}${eta ? `; ${eta}` : ''}`], REPLY_LINES - 1, () => full(FULL_BYTES));
  }

  /** `!build materials [<build>] [more [page]]`: the materials line, then (Track B2) the bill and the unknown blocks. */
  async materials(args0: readonly string[]): Promise<string[]> {
    const split = splitMore(args0);
    const page = split.page;
    let args = split.args;
    // decision 0170: a design's or a preset's materials are its structure's, at its place (the site work's few blocks
    // are in the `!design` reply's bill)
    const head = (args[0] ?? '').toLowerCase();
    // Track DG6: a design's materials are its bill (both parts, what is left to place now): the same rows as `!design bill`
    if (head === 'design' && args.length === 2 && this.h.design) {
      const d = this.h.design((args[1] ?? '').toLowerCase());
      if (!d) return [`build: no design ${(args[1] ?? '').toLowerCase()} (!design list)`];
      return wrapAll([billWords(`design ${d.name}`, this.designBillOf(d).rows)]).slice(0, REPLY_LINES);
    }
    if (head === 'design' || head === 'preset') {
      const t = this.structureArgs(args);
      if (typeof t === 'string') return [`build: ${t}`];
      args = t;
    }
    let plan: Plan | undefined = this.proc && !this.proc.done ? this.proc.runner.plan : this.last;
    let unknown = plan === this.last ? this.lastUnknown : [];
    if (args.length > 0) {
      const parsed = parseSpec(args, { feet: this.h.position(), load: (n) => this.h.load(n), allowUnknown: true });
      if (!parsed.ok) return [`build: ${parsed.error}`];
      let err = '';
      if (buildCells(parsed.spec) > SECTION_CELLS) {
        // Track B3: a large build's materials from its blocks (no plan: the scaffold blocks come as it goes)
        try {
          const s = sectionsOf(parsed.spec, this.h.position() ?? { x: 0, y: 0, z: 0 });
          plan = { spec: parsed.spec, steps: [], work: s.cells, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials: s.materials, ms: 0, ...(s.refused.length ? { refused: s.refused } : {}) };
        } catch (e) {
          return [`build: ${e instanceof Error ? e.message : String(e)}`];
        }
      } else {
        plan = await this.plan(parsed.spec, (m) => {
          err = m;
        });
      }
      if (!plan) return [err];
      unknown = parsed.unknown ?? [];
      this.lastUnknown = unknown;
    }
    if (!plan) return [`build: no build yet (usage: !build materials <${Object.values(BUILD_USAGE)[0]}|...>)`];
    if (plan.spec.kind === 'clear') return [`materials for ${plan.spec.label}: nothing (${plan.work} to dig)`];
    const m = this.materialsFor(plan);
    const bill = m.ok ? undefined : this.billFor(plan, m);
    const full = this.materialsFull(plan, m, bill, unknown);
    const title = `materials for ${plan.spec.label}`;
    // Track B5: `more`: the whole of it, a page at a time
    const p = plan;
    if (page !== undefined) {
      this.keep('materials', title, wrapAll(full).length <= REPLY_LINES ? this.materialsFull(p, m, bill, unknown, 'materials for ', '', FULL_BYTES) : this.materialsKept(p, m, bill, unknown));
      return this.more(page, 'materials');
    }
    return this.fit(
      'materials',
      title,
      full,
      () => materialsSummary({ prefix: 'materials for ', label: p.spec.label, materials: p.materials, m, ...(bill ? { bill } : {}), ...(p.refused ? { refused: p.refused } : {}), ...noteOf(p.spec), unknown, tail: ALL }),
      REPLY_LINES,
      () => this.materialsKept(p, m, bill, unknown),
    );
  }

  /** Track B3: a new progress record for a build (the file, or memory only). */
  // (Track B15: its kinds are set by the caller once the plan is known: BuildProgress.setKinds)
  private newProgress(ctx: StartCtx, spec: BuildSpec, box: { min: Cell; max: Cell }, total: number): BuildProgress {
    const file = this.h.progressFile?.();
    const dim = this.h.bill?.()?.dimension?.(); // Track RF33
    const p = new BuildProgress(
      file,
      { args: ctx.args, feet: ctx.feet, label: spec.label, kind: spec.kind, ...(ctx.file ? { file: ctx.file } : {}), box, total, fetch: ctx.fetch, owner: { type: ctx.line.type, source: ctx.line.source, xuid: ctx.line.xuid }, ...(dim !== undefined ? { dim } : {}) },
      { warn: (m) => this.h.log.warn(m), ...(this.h.now ? { now: () => this.h.now!() } : {}) },
    );
    // Track B30 (decision 0160 addendum): a valley art's supports are kept: its resumes build the same ones
    if (spec.map) p.setSupports(spec.places.filter((b) => b.support).map((b) => b.pos));
    this.progress = p;
    return p;
  }

  /** The targets' box of a one-plan build (its progress record's box). */
  private static boxOfSpec(spec: BuildSpec): { min: Cell; max: Cell } | undefined {
    if (spec.box) return spec.box;
    let min: Cell | undefined;
    let max: Cell | undefined;
    for (const b of spec.places) {
      min = min ? { x: Math.min(min.x, b.pos.x), y: Math.min(min.y, b.pos.y), z: Math.min(min.z, b.pos.z) } : { ...b.pos };
      max = max ? { x: Math.max(max.x, b.pos.x), y: Math.max(max.y, b.pos.y), z: Math.max(max.z, b.pos.z) } : { ...b.pos };
    }
    return min && max ? { min, max } : undefined;
  }

  private start(plan: Plan, reply: (m: string) => void, ctx?: StartCtx): void {
    const say = (l: string) => {
      for (const x of this.fit('plan', `build ${plan.spec.label}`, [l])) reply(x);
    };
    if (plan.steps.length === 0) {
      say(`build: nothing to do (${planLine(plan)})`);
      return;
    }
    // Track B3: its progress (a restart or !build resume goes on with it)
    const box = ctx ? BuildController.boxOfSpec(plan.spec) : undefined;
    let progress: BuildProgress | undefined;
    try {
      // (Track B33: with the cells holding another block: they are the build's, left as they are)
      progress = ctx && box ? this.newProgress(ctx, plan.spec, box, plan.work + plan.already + plan.occupied) : undefined;
    } catch (e) {
      this.h.log.warn(`build: no progress kept: ${e instanceof Error ? e.message : String(e)}`);
    }
    // decision 0154 addendum: a plain run (no rounds) says when food runs low and stops before starving to death
    const fed: FoodState = {};
    const food = this.h.food ? { food: () => this.foodStep(fed, plan.spec.label, false) } : {};
    const stairAt = { stairAt: (c: Cell, held: boolean) => this.holdStair(c, held) }; // Track RF32
    const p = new BuildProcess(this.h.runner(plan, progress ? { cellDone: (c) => progress.mark(c), scaffoldAt: (c, up) => progress.scaffold(c, up), ...stairAt, ...food } : { ...stairAt, ...food }), () => this.doingLine());
    this.proc = p;
    const then = this.designNext?.label === plan.spec.label ? this.designNext.then : undefined; // Track RF57: a design's or preset's time in its start line
    const fetch = this.designNext?.label === plan.spec.label ? (this.designNext.fetch ?? 0) : 0; // Track RF58: and its fetch
    // (Track RF59, Realm check 55: every build's start line has its estimate: a `!build fill` said none)
    atLevel(BUILD_START, () => say(`building ${planLine(plan)}; ${buildEta(plan.spec.kind, plan.work, then ?? 0, fetch)}`));
    if (progress) progress.setKinds(kindsOf(plan.materials)); // Track B15
    progress?.setState('running');
    if (progress) this.watchBoxes(progress); // Track B4
    this.acquire(); // Track B6: until the boxes after it are back
    void p.result.then(async (end) => {
      try {
        if (end.state === 'done') progress?.setHeld(this.heldOf(p.runner).length); // Track B33
        progress?.setState(end.state === 'done' ? 'done' : this.disposed || (end.state === 'cancelled' && end.reason === 'dispose') ? 'running' : 'stopped');
        this.ended(p, end);
        if (end.state !== 'cancelled' && !this.disposed) await this.boxesAfter('after the build'); // Track B4
      } finally {
        this.release();
      }
    });
    this.h.processes.add(p);
  }

  /**
   * Track B33 (decision 0160 addendum 4): the build's cells holding another block at its end, left as they are: a job's
   * end check's, a plain run's cells its plan found occupied that still are.
   */
  private heldOf(r: BuildWork): HeldCell[] {
    if (r instanceof BuildJob) return r.heldCells();
    return heldNow(this.h.world, r.plan.spec.places, r.plan.occupiedAt ?? []);
  }

  private ended(p: BuildProcess, end: BuildEnd): void {
    this.letStair(); // Track RF32: the build is over: no step of its stair held any more
    this.diedOut = end.state === 'cancelled' && end.reason === 'death'; // decision 0154 addendum: a resume waits for home
    const r = p.runner;
    const s = r.stats;
    const secs = s.activeMs / 1000;
    const rate = r.rate();
    // Track B5: the first 3 of a list and `+N more` (`!build more` has them all)
    const skips = s.skipped.map((x) => `${x.pos.x} ${x.pos.y} ${x.pos.z} (${x.reason})`);
    const skipped = s.skipped.length ? `; skipped: ${skips.slice(0, 3).join(', ')}${s.skipped.length > 3 ? `, +${s.skipped.length - 3} more` : ''}` : '';
    // (Track B22, decision 0160: and the ones left standing where the finished build hides them)
    // (Track B32: and those still out that no dig got to, said)
    const outLeft = r instanceof BuildJob && end.state === 'done' ? r.scaffoldLeft : 0;
    const scaff = s.scaffoldsPlaced ? `, ${s.scaffoldsPlaced} scaffold${s.scaffoldsPlaced === 1 ? '' : 's'} placed / ${s.scaffoldsRemoved} removed${s.scaffoldsKept ? ` / ${s.scaffoldsKept} left hidden` : ''}${outLeft ? ` / ${outLeft} still out (out of reach)` : ''}` : outLeft ? `, ${outLeft} scaffold${outLeft === 1 ? '' : 's'} still out (out of reach)` : '';
    // Track B43: what the run could not bring back, said: the kept stair's blocks fell to the pit's floor, what a shaft 1
    // wide was climbed on stays in it, and the drops no walk that digs nothing reaches (RF32's count, only logged before)
    const lostParts = [
      ...(s.stairLost ? [`${s.stairLost} stair block${s.stairLost === 1 ? '' : 's'} fell to the pit's floor`] : []),
      ...(s.shaftLeft ? [`${s.shaftLeft} left in a shaft it climbed`] : []),
      // (Track RF34: and the blocks a climb left that no walk got to at the end)
      ...(s.climbLeft ? [`${plural(s.climbLeft, 'scaffold block')} left where a climb put ${s.climbLeft === 1 ? 'it' : 'them'}`] : []),
      ...(s.dropsLeft ? [`${plural(s.dropsLeft, 'drop')} left out of reach`] : []),
      // (Track RF56: a run that could not climb out of a pit it dug says so: on the Realm the bot stood in its own trench
      // and every walk after the build ended `unreachable` with nothing said)
      ...(s.shutIn ? [`I stand in a pit I dug at ${s.shutIn.at.x} ${s.shutIn.at.y} ${s.shutIn.at.z} with no way out (at ${s.shutIn.why})`] : []),
    ];
    const lost = lostParts.length ? `; ${lostParts.join(', ')}` : '';
    // Track B1: blocks left with states other than the build's, and the refused ones
    const wrongs = (s.wrong ?? []).map((w) => `${w.name} ${w.pos.x} ${w.pos.y} ${w.pos.z} (${w.diff.slice(0, 2).join(', ')})`);
    const wrong = wrongs.length ? `; ${wrongs.length} with other states: ${wrongs.slice(0, 3).join(', ')}${wrongs.length > 3 ? `, +${wrongs.length - 3} more` : ''}` : '';
    const refused = r.plan.refused?.length ? `; ${refusedLine(r.plan.refused)}` : '';
    // Track B14 (decision 0140): what is missing by kind and count (the skipped cells and the refused ones together),
    // and the banners that came without their pattern
    const nameAt = new Map(r.plan.spec.places.map((b) => [`${b.pos.x},${b.pos.y},${b.pos.z}`, blockId(b.name)] as const));
    const out = new Set([...s.skipped, ...(r.plan.refused ?? [])].map((x) => `${x.pos.x},${x.pos.y},${x.pos.z}`));
    const kinds = missingKinds([...s.skipped.map((x) => nameAt.get(`${x.pos.x},${x.pos.y},${x.pos.z}`) ?? 'block'), ...(r.plan.refused ?? []).map((x) => x.name)]);
    // (Track RF35: a clear misses no block: its cells not dug are in `skipped`; it said `missing: 1 block`)
    const missing = kinds.length && r.plan.spec.kind !== 'clear' ? `; missing: ${kinds.slice(0, MISSING_KINDS).join(', ')}${kinds.length > MISSING_KINDS ? `, +${kinds.length - MISSING_KINDS} more kinds` : ''}` : '';
    const banners = r.plan.spec.places.filter((b) => /^(standing|wall)_banner$/.test(blockId(b.name)) && !out.has(`${b.pos.x},${b.pos.y},${b.pos.z}`)).length;
    const plain = banners ? `; ${banners} banner${banners === 1 ? '' : 's'} plain (a pattern is not placed)` : '';
    // Track B3: a large build's sections and fetch rounds
    const job = r instanceof BuildJob ? ` (${r.sections.length} section${r.sections.length === 1 ? '' : 's'}${r.rounds ? `, ${r.rounds} fetch round${r.rounds === 1 ? '' : 's'}` : ''})` : '';
    let line: string;
    const layers = layersNote(r); // Track B17
    // Track B19 (decision 0148): the counts first (the layers', the drain's and the undone cells' notes among them), the
    // lists after them, cut from the last when the line is too long (a list cut leaves its count): the chat's cut took
    // the melt count behind a long list. And a job's undone cells and drained liquid.
    let endCut = false;
    /** Track RF58: the done line's chat form (buildDoneShort), when the line has no notes or lists. */
    let chatEnd: string | undefined;
    // Track B33 (decision 0160 addendum 4): the cells left holding another block, said (a done build with wrong blocks
    // left by choice says so); before, they left the total and the line said nothing
    const held = end.state === 'done' ? this.heldOf(r) : [];
    if (end.state === 'done') {
      const head = `build ${r.plan.spec.label}: done, ${progressLine(r)} in ${secs.toFixed(0)} s${rate ? ` (${rate.toFixed(0)} blocks/min)` : ''}${job}${scaff}${lost}${plain}${layers}${changedNote(r)}`;
      const nw = wrongs.length;
      const nh = held.length;
      // (the lists in their order; the last is cut first: what was refused, the states, the skipped cells, the missing kinds,
      // the cells holding another block)
      const parts: EndPart[] = [
        ...(nh ? [{ full: `; ${heldLine(held)}`, short: `; ${nh} cell${nh === 1 ? ' holds' : 's hold'} another block (left as ${nh === 1 ? 'it is' : 'they are'})` }] : []),
        ...(missing ? [{ full: missing }] : []),
        ...(skipped ? [{ full: skipped }] : []),
        ...(nw ? [{ full: wrong, short: `; ${nw} with other states` }] : []),
        ...(refused ? [{ full: refused, short: `; ${r.plan.refused!.length} refused` }] : []),
      ];
      const e = endLine(head, parts);
      line = e.line;
      endCut = e.cut;
      if (!parts.length && !lost && !plain && !layers && !changedNote(r)) chatEnd = buildDoneShort(r.plan.spec.label, progressLine(r), secs); // (Track RF58)
    } else if (end.state === 'stopped' || end.state === 'paused') line = `build ${r.plan.spec.label}: stopped at ${progressLine(r)}: ${end.state === 'stopped' ? end.reason : 'paused'}${scaff}${lost}`;
    else if (end.state === 'restock') line = `build ${r.plan.spec.label}: stopped at ${progressLine(r)}: out of ${[...new Set(end.items)].join(', ')}${scaff}`;
    // (Track B11: `again` ends a section's runner inside a job, which plans the section again: never a build's end)
    else if (end.state === 'again') line = `build ${r.plan.spec.label}: stopped at ${progressLine(r)}: cut off from the build's stands${scaff}`;
    else line = `build ${r.plan.spec.label}: ${end.reason} at ${progressLine(r)}`;
    this.ends.push(line);
    this.h.log.info(line);
    // decision 0170: a design's or a preset's part ended: done, the next goes in once the hold is over (designThen)
    const dn = this.designNext;
    if (dn?.label === r.plan.spec.label) {
      if (end.state === 'done') dn.ended = true;
      else this.designNext = undefined;
    }
    this.h.log.info(`build: time ${timeLine(s.time) || 'under a second each'} (${s.walks} walks, ${s.retries} retries)${walkwayLine(s)}`); // Track B3 (Track B28: the walkways)
    // Track B5: the lists in full for `!build more` when the line names only some
    const said = fitLines([line]);
    if (said.cut || endCut || skips.length > 3 || wrongs.length > 3 || (r.plan.refused?.length ?? 0) > 3 || kinds.length > MISSING_KINDS || held.length > HELD_SHOWN) {
      this.keep('end', `build ${r.plan.spec.label}: the end`, [line, ...(held.length ? [heldLine(held, { all: true })] : []), ...(kinds.length ? [`missing by kind: ${kinds.join(', ')}`] : []), ...(skips.length ? [`skipped: ${skips.join(', ')}`] : []), ...(wrongs.length ? [`with other states: ${wrongs.join(', ')}`] : []), ...(r.plan.refused?.length ? [refusedLine(r.plan.refused, Infinity, Infinity)] : [])]);
    }
    // a !stop / !build stop / replacement answers for itself; a death is said (Track B5: in the lines it fits)
    // (decision 0164: the end is a reply; out of blocks or cut off from the stands needs the owner: an alert)
    // (Track B27: a stop because the bot seems stuck needs the owner too)
    if (chatEnd && said.lines.length === 1 && end.state === 'done') {
      // (Track RF58: the chat's short form)
      // Track RF59 (Realm check 55): every build's done line in the game chat is its short form, a line under the chat's
      // end bound too: a fill's 76-byte line kept `0 skipped` and the rate (the whole line at the verbose level first)
      if (chatEnd !== said.lines[0] && wireSize(said.lines[0]!) <= CHAT_END_BYTES) {
        this.h.say(said.lines[0]!, { level: 'verbose' });
        this.h.say(chatEnd, { level: 'quiet' });
      } else this.h.say(said.lines[0]!, { level: 'quiet', end: chatEnd });
    } else if (end.state !== 'cancelled' || end.reason === 'death') for (const l of said.lines) this.h.say(l, end.state === 'restock' || end.state === 'again' || (end.state === 'stopped' && end.alert) ? BUILD_ALERT : 'quiet');
  }

  stop(): string {
    // Track B16: a refused build's kinds are released by `!build stop` (said when nothing else stops)
    const refused = this.refusedBuild;
    this.refusedBuild = undefined;
    const run = this.jobRun;
    if (run) run.cancelled = true; // Track B3: a large build ends (between rounds too)
    // Track B4: the box work outside a build (the pickup at the start, a recovery) ends too
    const bp = this.boxProc;
    if (bp && !bp.done) this.h.processes.stop(bp, 'stopped');
    const f = this.fetching;
    if (f) {
      f.cancelled = true;
      this.fetching = undefined;
      if (f.proc && !f.proc.done) this.h.processes.stop(f.proc, 'stopped');
      // Track B4: a box step stopped mid-way may leave its box out: picked up once it has wound down
      const box = f.box;
      if (box && !box.done) this.h.processes.stop(box, 'stopped');
      void this.boxesAfter('after the stop', () => box?.running ?? false);
      const at = stepWords_(f);
      if (run) return `stopped build ${run.job.plan.spec.label}: ${progressLine(run.job)} (in fetch round ${f.round ?? 0}, at step ${f.step}${at ? `, ${at}` : ''})`;
      return `build: fetch for ${f.label} cancelled (at step ${f.step}${at ? `, ${at}` : ''})`;
    }
    const p = this.proc;
    if (!p || p.done) {
      if (bp && !bp.done) return `build: ${bp.behaviour()} stopped`;
      if (run) return `stopped build ${run.job.plan.spec.label}: ${progressLine(run.job)}`;
      return refused ? `build: nothing to stop (${refused.label}, refused before, is no longer kept for the chores)` : 'build: nothing to stop';
    }
    const line = `stopped build ${p.runner.plan.spec.label}: ${progressLine(p.runner)}`;
    this.h.processes.stop(p, 'stopped');
    // Track B3: scaffold blocks out (the bot may stand on a column): taken down in a process of its own
    const out = p.runner.scaffoldsOut?.() ?? 0;
    const boxesOut = this.h.boxes?.()?.outstanding();
    const nBoxes = boxesOut ? boxesOut.standing.length + boxesOut.left.length : 0;
    if (out > 0 && p.runner.cleaner) {
      this.cleanAfterStop(p);
      return `${line}; taking ${out} scaffold block${out === 1 ? '' : 's'} down`;
    }
    // Track RF56: a place in flight when the stop came lands after it and is booked then (runner.ts bookScaffold): on the
    // Realm a pillar's cobblestone landed 0.1 s after `!build stop` and stayed. Once the runner has wound down, a block it
    // booked late is taken down as any scaffold out; then (Track B4) the boxes a refill was using are picked up.
    void this.lateCleanAfterStop(p);
    return nBoxes ? `${line}; picking up ${nBoxes} shulker box${nBoxes === 1 ? '' : 'es'}` : line;
  }

  /** Track B3: the scaffold a stopped build left out, taken down in a process of its own (then the boxes, Track B4). */
  private cleanAfterStop(p: BuildProcess): void {
    const clean = new BuildProcess(p.runner.cleaner!('stopped'));
    this.proc = clean;
    this.h.processes.add(clean);
    void clean.result.then((end) => {
      this.h.log.info(`build: scaffold after the stop: ${end.state}${'reason' in end ? ` (${end.reason})` : ''}, ${p.runner.stats.scaffoldsRemoved} of ${p.runner.stats.scaffoldsPlaced} removed`);
      this.progress?.flush();
      // Track B4: then the boxes a refill left out
      if (end.state !== 'cancelled') void this.boxesAfter('after the stop', () => p.runner.busy);
    });
  }

  /** Track RF56: after a stop with no scaffold out, the runner wound down: a block that landed late is taken down. */
  private async lateCleanAfterStop(p: BuildProcess): Promise<void> {
    for (let i = 0; i < 600 && p.runner.busy; i++) await this.sleep(50);
    const late = p.runner.scaffoldsOut?.() ?? 0;
    // (only while nothing else took the builder meanwhile: a resume or a new build plans from what stands)
    if (late > 0 && p.runner.cleaner && this.proc === p) {
      this.h.log.info(`build: ${late} scaffold block${late === 1 ? '' : 's'} landed after the stop: taking ${late === 1 ? 'it' : 'them'} down`);
      this.cleanAfterStop(p);
      return;
    }
    await this.boxesAfter('after the stop', () => p.runner.busy);
  }

  /** Track B3: the bot stands on a column of the running build (paused too): Skills.perch. */
  perched(): boolean {
    const p = this.proc;
    return !!p && !p.done && (p.runner.perched?.() ?? false);
  }

  status(): string {
    const f = this.fetching;
    const run = this.jobRun;
    const of = run ? `; ${progressLine(run.job)}, ${run.job.detail()}` : '';
    if (f) return f.step ? `build: fetching materials for ${f.label}: step ${f.step}, ${stepWords_(f)} (${Math.round((this.now() - f.stepAt) / 1000)} s; ${Math.round((this.now() - f.t0) / 1000)} s in all)${of}` : `build: fetching materials for ${f.label}${of}`;
    // Track B26: a start or a resume before its job runs says so, with its step
    const s = this.starting;
    if (s && !run) return `build: ${s.resumed ? 'resuming' : 'starting'} ${s.label}: ${s.step} (${Math.round((this.now() - s.stepAt) / 1000)} s; ${Math.round((this.now() - s.t0) / 1000)} s in all)`;
    const p = this.proc;
    // Track B27: the build's own trip between its processes (the walk back after a first fetch, a job between two runs)
    const own = !p || p.done ? this.doingLine() : undefined;
    if (own) return run ? `build: ${progressLine(run.job)}, ${run.job.detail()}: ${own}` : `build: ${own}`;
    if (!p || p.done) return run ? `build: ${progressLine(run.job)}, ${run.job.detail()}` : `build: idle${this.ends.length ? ` (last: ${this.ends[this.ends.length - 1]})` : ''}`;
    return p.statusText();
  }

  /** Track B26: the home chests' counts less the worn tools the build put there (wornHome). */
  private lessWorn(m: ReadonlyMap<string, number>): Map<string, number> {
    const out = new Map(m);
    for (const [k, n] of this.wornHome) {
      const v = out.get(k);
      if (v === undefined) continue;
      if (v > n) out.set(k, v - n);
      else out.delete(k);
    }
    return out;
  }

  /** Track B26: the read home chests' loose stacks by item, the worn tools the build parked left out. */
  private homeLooseNow(): Map<string, number> {
    return this.lessWorn(this.h.homeLoose?.() ?? new Map<string, number>());
  }

  /** Track B26: worn tools parked at home (their names, one a tool): wornHome. */
  private noteWornHome(names: readonly string[]): void {
    for (const n of names) this.wornHome.set(n, (this.wornHome.get(n) ?? 0) + 1);
  }

  /**
   * Track B26: a round's stop when a kind it was asked for (the runner is out of it; not the scaffold tool, which has its
   * own rule) is one the read home chests are out of and nothing makes: the cannot line with what the build's cells left
   * still need of it beyond what is carried. Undefined when no asked kind is such a one.
   */
  private homeOutAsked(bill: Bill, f: Fetching): string | undefined {
    const asked = new Set((f.asked ?? []).filter((it) => it !== SCAFFOLD_PICK));
    const out = bill.cannot.filter((c) => asked.has(c.item) && c.why.startsWith(HOME_OUT));
    if (!out.length) return undefined;
    const ahead = this.jobRun?.job.needAhead();
    const more = out.map((c) => {
      const left = Math.max(c.n, (ahead?.get(c.item) ?? 0) - this.h.inventory.count(c.item) - (this.h.boxed?.(c.item) ?? 0));
      return `${left} ${c.item}`;
    });
    return `cannot get ${cannotText(bill.cannot)}; the build still needs ${more.join(', ')}: put ${out.length === 1 ? 'it' : 'them'} in a home chest and !build resume`;
  }

  /**
   * Track B27: the stop of a fetch in the base whose next step was a `!get` (FetchStep.base, bill.ts BASE_OUT): what the
   * build still needs of each kind beyond what is carried, for the owner to put in a home chest. On the Realm a round
   * ran `!get dirt 69` at home (dirt a colour of the art, the home chests out of it) and stopped `changed nothing`.
   */
  private baseOut(why: string, base: readonly { item: string; n: number }[]): string {
    const ahead = this.jobRun?.job.needAhead();
    const more = base.map((q) => `${Math.max(q.n, (ahead?.get(q.item) ?? 0) - this.h.inventory.count(q.item) - (this.h.boxed?.(q.item) ?? 0))} ${q.item}`);
    return `${why}; the build still needs ${more.join(', ')}: put ${base.length === 1 ? 'it' : 'them'} in a home chest and !build resume`;
  }

  /** Track B26: the step a start or a resume is at (status), logged when it is a trip or a read. */
  private startStep(step: string, label?: string): void {
    const s = this.starting;
    if (!s) return;
    if (label) s.label = label;
    if (s.step === step) return;
    s.step = step;
    s.stepAt = this.now();
  }

  private fetchNow(): FetchNow {
    const ctx = this.h.bill?.();
    const slots = this.h.slots?.() ?? [];
    // Track B4: the carried boxes (the making's materials come out of them, what it made goes into them)
    const bx = this.h.boxes?.();
    const boxes = bx ? { boxed: bx.contents(), boxRoom: bx.room((n) => this.ownBox(n)), never: THROWAWAY_BLOCKS, neverKeep: this.h.throwawayMin(), ...(bx.empty ? { emptyBoxes: bx.empty((n) => this.ownBox(n)) } : {}) } : {};
    // Track B9 (decision 0134): with room in the home chests, what the bill does not use is parked there when short of room
    const parkRoom = this.h.parkRoom?.();
    const park = this.h.park && (parkRoom ?? 0) > 0 ? { park: true, never: THROWAWAY_BLOCKS, kit: (n: string) => this.h.kit?.(n) ?? false, kitSpare: kitSpare(slots), ownBox: (n: string) => this.ownBox(n) } : {}; // (Track B16: kitSpare)
    // Track B10 (decision 0135): read home chests with no free slot are said, not `changed nothing`
    const homeFull = this.h.park && parkRoom === 0 && (this.h.homeChests?.() ?? 0) > 0 ? { homeFull: true } : {};
    // Track B13 (decision 0138): the home chests' loose stacks, for takes of several kinds; the whole build's items
    const loose = this.h.takeHome && this.h.homeLoose ? { homeLoose: this.homeLooseNow() } : {}; // (Track B26: less the worn tools parked)
    const all = this.jobRun?.job.plan.materials;
    // (Track B14: and the items the build carries loose only, a banner by its colour, a full bucket: never dead weight)
    const looseOnly = new Set(this.looseOnly());
    // (Track B15, decision 0144: and a carried crafting table and coal while the job lasts: parked, the next round's craft
    // made another table of the build's own planks, and a smelt burned them; on the Realm kit the coal was parked in the
    // first round, a smelt of 3 cobblestone burned 2 spruce planks no box held more of, and the house stopped
    // `!get spruce_log 1 changed nothing` at 8 266 of 9 573)
    const carryOnly = new Set([...looseOnly, ...JOB_CARRIED]);
    const build = all ? { buildItem: (n: string) => (all[n] ?? 0) > 0 || looseOnly.has(n), roomAhead: this.jobRun!.job.stacksAhead((it) => this.stackOf(it)), carryOnly } : {};
    const kept = this.keptNow(); // Track F23: never counted, planned on, parked or stowed (Track B21: a fresh scaffold pickaxe is no kept slot)
    const base = ctx?.inBase ? { inBase: ctx.inBase() } : {}; // Track B27: no get in the base, a round's gets first out of it
    return { slots, ...base, ...(kept.size ? { kept } : {}), ...(ctx?.recipes ? { recipes: ctx.recipes } : {}), ...(ctx?.chain ? { chain: ctx.chain } : {}), ...boxes, ...park, ...homeFull, ...loose, ...build, stack: (it: string) => this.stackOf(it) };
  }

  /** A signature of the inventory (the no-progress check). */
  private invSignature(): string {
    const by = new Map<string, number>();
    for (const s of this.h.slots?.().slice(0, 36) ?? []) if (s && s.count > 0) by.set(s.name, (by.get(s.name) ?? 0) + s.count);
    return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k}:${v}`).join(',');
  }

  /** Dispatch one fetch command and wait for the processes it starts. */
  private async runStep(line: ChatLine, command: string, f: Fetching): Promise<void> {
    const before = new Set(this.h.processes.userProcesses());
    this.fetched.push(command);
    // Track B18 (decision 0147): a get of a throwaway kind says what it is for (the scaffold short, the reserve's)
    const why = command.startsWith('get ') && this.throwawayWhy ? ` (${this.throwawayWhy})` : '';
    this.h.log.info(`build: fetch for ${f.label}: step ${f.step}: !${command}${why}`);
    // (Track B30: the scopes the dispatch makes are the build's step's, not a user command's)
    const lo = scopeMark();
    this.h.dispatch(line, command);
    const hi = scopeMark();
    if (hi > lo) this.stepScopes.push([lo, hi]);
    let t0 = this.now();
    let started = this.h.processes.userProcesses().filter((p) => !before.has(p) && FETCH_PROCESSES.has(p.name));
    while (!f.cancelled && started.length === 0 && this.now() - t0 < FETCH_START_MS) {
      await this.sleep(100);
      started = this.h.processes.userProcesses().filter((p) => !before.has(p) && FETCH_PROCESSES.has(p.name));
    }
    while (!f.cancelled && started.some((p) => !p.done) && this.now() - t0 < FETCH_STEP_MS && this.now() - f.t0 < FETCH_TIMEOUT_MS) {
      const a = this.now();
      await this.sleep(FETCH_POLL_MS);
      // (Track B30: while a user command holds the body the step waits for it: that time is not the step's)
      if (this.foreign().length) {
        const w = this.now() - a;
        t0 += w;
        f.t0 += w;
      }
    }
    // Track RF56: why a step that ended short ended so (its process's own result), for the fetch's stop line
    this.stepWhy = undefined;
    for (const p of started) {
      if (!p.done || !p.outcome) continue;
      const r = await Promise.race([p.outcome.catch(() => undefined), this.sleep(50).then(() => undefined)]);
      if (r && r.state !== 'done' && r.why) this.stepWhy = r.why;
    }
  }

  /** Track RF56: the last fetch step's own why, when it ended short (runStep). */
  private stepWhy: string | undefined;

  /**
   * The fetch as a user process (FetchProcess): started at once (no tick passes without a user process between a build
   * and its fetch, so the home chore cannot unload what was brought).
   */
  private beginFetch(label: string, round?: number): Fetching {
    const f: Fetching = { label, cancelled: false, step: 0, command: '', t0: this.now(), stepAt: this.now(), ...(round ? { round } : {}) };
    this.fetching = f;
    f.proc = new FetchProcess(
      () => this.status().replace(/^build: /, 'build '),
      (reason) => {
        if (this.fetching !== f) return;
        f.cancelled = true;
        this.fetching = undefined;
        if (this.jobRun) {
          this.jobRun.cancelled = true;
          this.jobRun.reason = reason;
        }
        const l = `build: fetch for ${label} ended at step ${f.step}: ${reason}`;
        this.ends.push(l);
        this.h.log.info(l);
        if (reason === 'death') this.h.say(l, BUILD_ALERT);
      },
      // Track B30: a user command that takes control from the round cuts its upkeep step short (K9 runs it inline, so the
      // command's own work waited behind it: `!repair` on RepairController.serial), the round waits for the command
      () => void this.cutUpkeep(f),
    );
    this.h.processes.add(f.proc);
    return f;
  }

  // ---- Track B30: a user command given while the build runs is the user's: the build's own steps wait for it

  /** The scope id the build began at (acquire): a command given after it is the user's own, not the build's. */
  private scopeFloor: number | undefined;
  /** The scope ids the build's step dispatches made (a build run in no command's scope: its steps get scopes of their own). */
  private stepScopes: [number, number][] = [];

  /** `!repair elytra`: the command a user process was added for. */
  private commandOf(p: Process): string {
    const s = (this.h.processes as Partial<Pick<ProcessManager, 'scopeOf'>>).scopeOf?.call(this.h.processes, p);
    const c = s?.command.trim();
    return c ? (c.startsWith('!') ? c : `!${c}`) : `!${p.name}`;
  }

  /**
   * The user processes of a command given after the build began (its scope newer than scopeFloor, made by none of the
   * build's dispatches): the user's own work, which the build's steps wait for (waitForUser). A process of the build's
   * own (its scope, or none) never is.
   */
  private foreign(): Process[] {
    const floor = this.scopeFloor;
    const scopeOf = (this.h.processes as Partial<Pick<ProcessManager, 'scopeOf'>>).scopeOf;
    if (floor === undefined || !scopeOf) return [];
    return this.h.processes.userProcesses().filter((p) => {
      if (p.done) return false;
      const s = scopeOf.call(this.h.processes, p);
      return s !== undefined && s.id >= floor && !this.stepScopes.some(([lo, hi]) => s.id >= lo && s.id < hi);
    });
  }

  /**
   * Track B30: while a user command given after the build began holds a process, the build's next step waits for it (a
   * step of its own added after it outranks it: the manager's newest user process has control, so a fetch round's box
   * steps took control from a `!repair` again and again, and the build's next process kept it paused for hours, `repair:
   * busy already`). Said once a command: `build X: waiting for !repair elytra to end; <what> goes on after it`. The time
   * waited does not count against the round's limits. True when it waited.
   */
  private async waitForUser(what: string, cancelled: () => boolean, f?: Fetching): Promise<boolean> {
    const label = this.jobRun?.job.plan.spec.label ?? f?.label ?? this.fetching?.label ?? 'build';
    const said = new Set<Process>();
    const t0 = this.now();
    let last: string | undefined;
    for (;;) {
      if (cancelled()) break;
      const fs = this.foreign();
      if (!fs.length) break;
      const u = fs[0]!;
      if (!said.has(u)) {
        said.add(u);
        last = this.commandOf(u);
        const l = `build ${label}: waiting for ${last} to end; ${what} goes on after it`;
        this.h.log.info(l);
        this.h.say(l);
      }
      await this.sleep(FETCH_POLL_MS);
    }
    if (!said.size) return false;
    const w = this.now() - t0;
    if (f) {
      f.t0 += w;
      f.stepAt += w;
    }
    this.h.log.info(`build ${label}: ${last} ended: ${what} goes on (waited ${Math.round(w / 1000)} s)`);
    return true;
  }

  /**
   * Track B30: the round's upkeep step (K9) stops for a user command given meanwhile: at once when the command takes
   * control from the round (FetchProcess pause), else at the step's next check of `cancelled`. True when cut.
   */
  private cutUpkeep(f: Fetching): boolean {
    if (f.upkeepCut !== undefined) return true;
    if (!f.upkeep) return false;
    const u = this.foreign()[0];
    if (!u) return false;
    f.upkeepCut = this.commandOf(u);
    this.h.log.info(`build: fetch for ${f.label}: ${f.upkeepCut} was given: the upkeep step stops (the round waits for it)`);
    this.h.cancel?.();
    return true;
  }

  /** Track RF59: the home chests marked unreachable that hold what `bill` lacks, probed by plans (reprobe); none when it lacks nothing. */
  private async reprobeFor(bill: Bill, first?: (n: number) => void): Promise<string | undefined> {
    const lacks = billLacks(bill);
    if (!this.h.reprobe || lacks.need.size + lacks.inputs.size === 0) return undefined;
    return this.h.reprobe(lacks, first);
  }

  /** Track B30: a step's process of the build's, added once no user command waits (waitForUser). */
  private async addStep(p: BoxWorkProcess, f?: Fetching): Promise<void> {
    await this.waitForUser(f ? 'the fetch round' : 'the build', () => (f ? f.cancelled : false) || this.disposed, f);
    this.h.processes.add(p);
  }

  /**
   * The bill's commands one after the other (bill.ts nextFetchStep: bring, get, craft, furnace, smelt), the bill made
   * again after each, until nothing is missing. `cancelled`, the reason it stopped, or undefined (done). `probed`: the
   * first bill came out of billChecked, which probed the marks from elsewhere already (Track RF56).
   */
  private async fetchLoop(line: ChatLine, f: Fetching, billNow: () => Bill, probed = false): Promise<string | undefined> {
    this.failedGets.clear(); // Track B20
    // Track RF56 (Realm check 53): home chests marked unreachable from where the bot stood before (a pit of its own
    // digging) are probed again from here before the bill counts the home stock without them
    const again = !probed && this.h.reprobe ? await this.reprobeFor(billNow()) : undefined;
    if (f.cancelled || this.fetching !== f) return 'cancelled';
    if (again) this.h.log.info(`build: fetch for ${f.label}${f.round ? ` (round ${f.round})` : ''}: ${again}`);
    let bill = billNow();
    if (f.round && !f.had0) f.had0 = new Map(bill.items.map((i) => [i.item, i.loose + i.boxed])); // Track B15
    const tries = new Map<string, number>();
    let stopped: string | undefined;
    let wentHome = false;
    let rescanned = false;
    /** Track B6: the free slots at which a stow moved nothing (no stow again until they change). */
    let noStowAt: number | undefined;
    /** Track B9: the free slots at which a park moved nothing. */
    let noParkAt: number | undefined;
    /**
     * Track B11 (decision 0136): commands that left the bot with no more of their item (`get copper_ore`: the ore drops
     * raw copper), by what they are for. The inventory differs after each (the raw copper), so the same-command check
     * above never saw it: 30 runs in one round on the Realm.
     */
    const nothing = new Map<string, number>();
    const hadOf = (item: string): number => this.h.inventory.count(item) + (this.h.boxes?.()?.contents().get(item) ?? 0);
    // Track B16 (decision 0145): a drop during a step: back in the world and the home chests read again before the next
    // bill (`back`), or the round stops (`lost`); never a bill from what was read across the drop
    let s0 = this.h.session?.();
    const dropped = async (): Promise<'back' | 'lost' | undefined> => {
      if (!this.lostSince(s0)) return undefined;
      const ok = await this.backInWorld(`in the fetch for ${f.label}${f.round ? ` (round ${f.round})` : ''}`);
      s0 = this.h.session?.();
      return ok ? 'back' : 'lost';
    };
    const lostWhy = (at: string): string => `the connection was lost ${at}, and I was not back in time to count again`;
    for (;;) {
      if (f.cancelled || this.fetching !== f) return 'cancelled';
      // Track B30: a user command given meanwhile runs first; the bill is made again after it (it may have moved items)
      if (await this.waitForUser('the fetch round', () => f.cancelled || this.fetching !== f, f)) {
        if (f.cancelled || this.fetching !== f) return 'cancelled';
        bill = billNow();
      }
      this.keepBill(bill); // Track B6: what this bill brings and makes from is not unloaded for a take's room
      const now = this.fetchNow();
      const free = freeSlotsOf(now.slots);
      const next = nextFetchStep(bill, { ...now, ...(noStowAt === free ? { noStow: true } : {}), ...(noParkAt === free ? { noPark: true } : {}), ...(f.round ? { round: true } : {}), ...(f.parks ? { parked: true } : {}), ...(f.asked ? { asked: f.asked } : {}), ...(f.room ? { room: true } : {}), ...(f.unboxed?.size ? { unboxed: f.unboxed } : {}) });
      if (next.kind === 'done') break;
      // Track B18 (decision 0147): a stow never puts back what this fetch took out of the boxes (checked before it runs:
      // the planner leaves those kinds out; this is the last check). One that would: no stow at this fill, planned again.
      const undo = stowUndoes(next, f.unboxed);
      if (undo.length) {
        this.h.log.info(`build: fetch for ${f.label}: ${stepCommand(next)}: not run, it would put back ${undo.join(', ')} taken out in this fetch`);
        noStowAt = free;
        continue;
      }
      if (next.kind === 'stuck') {
        // Track B6: what cannot be got may be in a home chest the memory read before it changed: read them again once
        // (Track B27: and a get a fetch in the base does not run: home may have been filled since it was read)
        if ((bill.cannot.length || next.base) && !rescanned && this.h.rescan) {
          rescanned = true;
          const r = await this.readHomeAgain(next.base ? next.base.map((q) => `${q.n} ${q.item}`).join(', ') : cannotText(bill.cannot)); // (Track B20: at home when out of reach)
          if (f.cancelled || this.fetching !== f) return 'cancelled';
          const drop = await dropped(); // Track B16
          if (f.cancelled || this.fetching !== f) return 'cancelled';
          if (drop === 'lost') {
            stopped = lostWhy('while the home chests were read again');
            break;
          }
          if (drop === 'back') {
            bill = billNow();
            continue;
          }
          if (r !== undefined) {
            this.h.log.info(`build: fetch for ${f.label}: ${cannotText(bill.cannot)}: the home chests read again (${r})`);
            bill = billNow();
            continue;
          }
        }
        // Track B26: a round for a kind the read home chests are out of (and nothing makes) stops at once and says so, with
        // what the build still needs of it; before, it went on without it while it brought another kind, and the rounds
        // after it ran empty until the loop guard
        const out = f.round ? this.homeOutAsked(bill, f) : undefined;
        if (out) {
          stopped = out;
          break;
        }
        // Track B15 (decision 0144): a round that brought what the coming cells place goes on with it, stuck or not
        // (only when this round brought something: one that brought nothing stops, as before)
        if (f.round && this.roundGoesOn(bill, f, true)) {
          this.h.log.info(`build: fetch for ${f.label}: ${next.why}: enough for the build to go on, the rest with the next round`);
          break;
        }
        // Track B27: a get the base gave no way to run (FetchStep.base) says what the build still needs of it, for home
        stopped = next.base ? this.baseOut(next.why, next.base) : next.why;
        break;
      }
      if (f.step >= MAX_FETCH_STEPS || this.now() - f.t0 > FETCH_TIMEOUT_MS) {
        // Track B13 (decision 0138): a round at its limit with what the build ran out of in hand is done (the build goes
        // on and the next round brings the rest); it stopped the build before (`40 commands in 646 s and still short`)
        if (f.round && this.roundGoesOn(bill, f)) {
          this.h.log.info(`build: fetch for ${f.label}: ${f.step} commands in ${Math.round((this.now() - f.t0) / 1000)} s: enough for the build to go on, the rest with the next round`);
          break;
        }
        stopped = `${f.step} commands in ${Math.round((this.now() - f.t0) / 1000)} s and still short`;
        break;
      }
      const command = stepCommand(next);
      const sig = `${command}|${this.invSignature()}`;
      if ((tries.get(sig) ?? 0) >= 1) {
        // Track B9: a park asked again with the same inventory (parked, brought back) is skipped, never a stop
        if (next.kind === 'park') {
          noParkAt = free;
          continue;
        }
        // Track B18 (decision 0147): so is a stow (its items came back out: a take undid it), once at this fill; the next
        // plan is made without a stow and says why when nothing else goes (on the Realm: `stow into my boxes: coal,
        // oak_log: nothing moved` stopped the build, the stow had moved them and a take had brought them back)
        if (next.kind === 'stow' && noStowAt !== free) {
          noStowAt = free;
          continue;
        }
        // Track B6: a take into a full inventory is no reason to go home: it says so
        const full = next.kind === 'run' && free === 0 && /^(bring|get) /.test(command);
        // Track B3: a step that changed nothing away from home (a craft with no free cell for its table: a round asked
        // at a column's foot inside the build) is tried once more at home. Track B6 (decision 0131): a box step never
        // (the boxes are the same there: a stow, a take out of them; main dd60f11c did it for the stow)
        let tripWhy: string | undefined;
        if (!wentHome && next.kind === 'run' && !full && (await this.toHome(`!${command}`, (w) => (tripWhy = w)))) {
          wentHome = true;
          tries.delete(sig);
          // Track B15: the try at home is a try of its own: the count of tries that brought nothing starts again (on
          // the Realm kit a craft with no cell for its table, tried twice inside the house, stopped at home before it
          // ran there: `!craft jungle_stairs 4 brought no jungle_stairs 2 times`)
          const t = stepTarget(bill, next.command);
          if (t) nothing.delete(`${command.split(' ')[0]} ${t}`);
          continue;
        }
        // (Track RF56: with the step's own why and the trip home's: on the Realm `!get gravel 2 changed nothing` said neither
        // the mine's `inside the protected area round home` nor the walk home that no way left the build's trench for)
        const stepWhy = next.kind === 'run' && this.stepWhy ? ` (${cutWords(this.stepWhy, 120)})` : '';
        const trip = tripWhy ? `; no walk home from here (${tripWhy})` : '';
        stopped = full ? inventoryFullWhy(command, !!this.h.boxes?.()) : next.kind === 'run' ? `!${command} changed nothing${stepWhy}${trip}` : `${command}: nothing moved`;
        // Track B15 (decision 0144): a round that brought what the coming cells place goes on with it (the step that
        // moved nothing is the next round's); on the Realm kit `take from home: 1 jungle_log: nothing moved` stopped the
        // house at 4 168 of 9 571 after its round had brought 5 kinds
        if (f.round && this.roundGoesOn(bill, f, true)) {
          this.h.log.info(`build: fetch for ${f.label}: ${stopped}: enough for the build to go on, the rest with the next round`);
          stopped = undefined;
        }
        break;
      }
      tries.set(sig, 1);
      // Track B11: a step that brought nothing twice never runs a third time (the inventory changed each time, or the
      // check above had stopped it)
      const target = next.kind === 'run' ? stepTarget(bill, next.command) : undefined;
      const forWhat = target ? `${command.split(' ')[0]} ${target}` : undefined;
      if (forWhat && (nothing.get(forWhat) ?? 0) >= FETCH_NOTHING_MAX) {
        stopped = `!${command} brought no ${target} ${FETCH_NOTHING_MAX} times`;
        break;
      }
      // Track B6 (decision 0131): a step done at home (a take from its chests, the furnace, a smelt) from farther than
      // flyMin: the trip there first, flown when it can be
      if (next.kind === 'run' && /^(bring .* home|furnace|smelt )/.test(next.command)) await this.toHomeFor(`!${command}`);
      // Track B9: the park is done at the home chests (Track B13: the take too; Track B27: a take's trip goes to the
      // nearest chest that holds what it takes, which the take opens first, a park's to the chest it opens first)
      if (next.kind === 'park' || next.kind === 'home') await this.toHomeFor(command, next.kind === 'home' ? this.takeChest(Object.keys(next.want)) : this.parkChest(next.items));
      if (f.cancelled || this.fetching !== f) return 'cancelled';
      f.step++;
      // (a chat command is said with its prefix, a box step in words)
      f.command = next.kind === 'run' ? command : '';
      f.boxCommand = next.kind === 'run' ? undefined : command;
      f.stepAt = this.now();
      const stowed0 = f.stowed ?? 0;
      const parked0 = f.parked ?? 0;
      const had0 = target ? hadOf(target) : 0;
      if (next.kind === 'run') await this.runStep(line, next.command, f);
      else if (next.kind === 'park') await this.parkStep(next, f);
      else if (next.kind === 'home') await this.homeStep(next, f); // Track B13
      else await this.boxStep(next, f);
      if (f.cancelled || this.fetching !== f) return 'cancelled';
      // Track B16: dropped during the step: it counts for nothing (no try, nothing brought), the bill made again once back
      const drop = await dropped();
      if (f.cancelled || this.fetching !== f) return 'cancelled';
      if (drop === 'lost') {
        stopped = lostWhy(`at step ${f.step} (${command})`);
        break;
      }
      if (drop === 'back') {
        tries.delete(sig);
        bill = billNow();
        continue;
      }
      // Track B6: a stow that moved nothing is not asked again at this fill (the fetch goes on with the next step)
      if (next.kind === 'stow' && (f.stowed ?? 0) === stowed0) noStowAt = freeSlotsOf(this.fetchNow().slots);
      if (next.kind === 'park' && (f.parked ?? 0) === parked0) noParkAt = freeSlotsOf(this.fetchNow().slots); // Track B9
      const none = !!forWhat && !!target && hadOf(target) <= had0;
      if (none) nothing.set(forWhat, (nothing.get(forWhat) ?? 0) + 1); // Track B11
      // Track B20 (decision 0149): a get that brought none is no raw material of a craft for the rest of this fetch (the
      // bill chooses a recipe whose raw can be got), and a get or a take from home that brought none reads the home
      // containers again once before anything says it cannot be got: a player may have put it in a chest since the scan
      if (none && next.kind === 'run' && next.command.startsWith('get ')) this.failedGets.add(target);
      const took = next.kind === 'home' || (next.kind === 'run' && /^(get|bring) /.test(next.command));
      if (took && !rescanned && this.h.rescan && (none || (next.kind === 'home' && this.invSignature() === sig.slice(command.length + 1)))) {
        rescanned = true;
        const r = await this.readHomeAgain(`${command} brought none`);
        if (f.cancelled || this.fetching !== f) return 'cancelled';
        if (this.lostSince(s0)) {
          const back = await dropped();
          if (f.cancelled || this.fetching !== f) return 'cancelled';
          if (back === 'lost') {
            stopped = lostWhy('while the home chests were read again');
            break;
          }
        } else if (r !== undefined) this.h.log.info(`build: fetch for ${f.label}: ${command} brought none: the home chests read again (${r})`);
      }
      bill = billNow();
    }
    this.fetching = undefined;
    this.failedGets.clear(); // Track B20
    return stopped;
  }

  /**
   * Track B4 (decision 0129): a fetch step with the carried boxes (bill.ts nextFetchStep `unbox` / `stow`) as a process
   * of its own (it pre-empts the fetch's process, which gets control back after it): the materials taken out, or what
   * the round made put in, each box set down off the build's cells and picked up again. A pre-emption runs it again
   * for what is left.
   */
  /**
   * Track B9 (decision 0134): a park step (bill.ts nextFetchStep `park`) as a process of its own, like a box step: the
   * loose stacks of its kinds into the home chests (BuildHost.park). A pre-emption runs it again for what is left.
   */
  /**
   * Track B13 (decision 0138): a round at its command limit: the build goes on when every kind it asked the round for
   * is carried or boxed now (with nothing asked by name: when some of the bill is).
   */
  private roundGoesOn(bill: Bill, f: Fetching, broughtOnly = false): boolean {
    const had = (it: string): number => {
      const row = bill.items.find((i) => i.item === it);
      return row ? row.loose + row.boxed : this.h.inventory.count(it) + (this.h.boxed?.(it) ?? 0);
    };
    const asked = f.asked ?? [];
    if (!broughtOnly && (asked.length ? asked.every((it) => had(it) > 0) : bill.items.some((i) => i.loose + i.boxed > 0))) return true;
    // Track B15 (decision 0144): or it brought anything the coming cells place (the cells of a kind it did not bring wait
    // for a later round: BuildJob.roundShort); a stop only when it brought nothing usable. On the Realm a round of 40
    // commands that had brought dozens of kinds stopped the build for want of the one it was asked for.
    return bill.items.some((i) => i.loose + i.boxed > (f.had0?.get(i.item) ?? 0));
  }

  /**
   * Track B13 (decision 0138): a take of several kinds' loose stacks out of the home chests (bill.ts nextFetchStep
   * `home`) as a process of its own, like a park: one visit a chest (BuildHost.takeHome). A pre-emption runs it again for
   * what is left.
   */
  private async homeStep(step: Extract<FetchStep, { kind: 'home' }>, f: Fetching): Promise<void> {
    if (!this.h.takeHome) return;
    const command = stepCommand(step);
    this.fetched.push(command);
    this.h.log.info(`build: fetch for ${f.label}: step ${f.step}: ${command}`);
    const done: Record<string, number> = {};
    const p = new BoxWorkProcess(
      'taking what this round places out of the chests at home',
      async (cancelled) => {
        const rest: Record<string, number> = {};
        for (const [k, n] of Object.entries(step.want)) if (n - (done[k] ?? 0) > 0) rest[k] = n - (done[k] ?? 0);
        if (Object.keys(rest).length === 0) return 'nothing left to take';
        const r = await this.h.takeHome!(rest, cancelled, step.keep ?? HOME_TAKE_FREE); // Track B15: what the build needs after it
        for (const [k, n] of Object.entries(r.taken)) done[k] = (done[k] ?? 0) + n;
        f.homeTaken = (f.homeTaken ?? 0) + Object.values(r.taken).reduce((a, b) => a + b, 0);
        return `took ${itemsText(r.taken) || 'nothing'} out of ${r.chests} chest${r.chests === 1 ? '' : 's'} at home${r.reason ? ` (${r.reason})` : ''}`;
      },
      () => this.h.cancel?.(),
    );
    f.box = p;
    f.homeTakes = (f.homeTakes ?? 0) + 1;
    await this.addStep(p, f); // Track B30: after a user command given meanwhile
    const line = await this.own(p.behaviour(), undefined, () => p.result); // (Track B27: the status says it)
    if (f.box === p) delete f.box;
    this.h.log.info(`build: fetch for ${f.label}: ${line}`);
  }

  private async parkStep(step: Extract<FetchStep, { kind: 'park' }>, f: Fetching): Promise<void> {
    if (!this.h.park) return;
    const command = stepCommand(step);
    this.fetched.push(command);
    this.h.log.info(`build: fetch for ${f.label}: step ${f.step}: ${command}`);
    const done: Record<string, number> = {};
    const p = new BoxWorkProcess(
      'putting what this round does not use into the chests at home',
      async (cancelled) => {
        const r = await this.h.park!(step.items, cancelled, step.boxes ?? 0);
        for (const [k, n] of Object.entries(r.parked)) done[k] = (done[k] ?? 0) + n;
        f.parked = (f.parked ?? 0) + Object.values(r.parked).reduce((a, b) => a + b, 0);
        return `parked ${itemsText(r.parked) || 'nothing'} at home${r.reason ? ` (${r.reason})` : ''}`;
      },
      () => this.h.cancel?.(),
    );
    f.box = p;
    f.parks = (f.parks ?? 0) + 1;
    await this.addStep(p, f); // Track B30: after a user command given meanwhile
    const line = await this.own(p.behaviour(), undefined, () => p.result); // (Track B27: the status says it)
    if (f.box === p) delete f.box;
    this.h.log.info(`build: fetch for ${f.label}: ${line}`);
  }

  private async boxStep(step: Extract<FetchStep, { kind: 'unbox' | 'stow' }>, f: Fetching): Promise<string> {
    const bx = this.h.boxes?.();
    if (!bx) return 'no shulker boxes';
    const command = stepCommand(step);
    this.fetched.push(command);
    this.h.log.info(`build: fetch for ${f.label}: step ${f.step}: ${command}`);
    const avoid = f.avoid ?? this.avoidNow();
    const done: Record<string, number> = {};
    let moved = false;
    const p = new BoxWorkProcess(
      step.kind === 'unbox' ? 'taking materials out of my shulker boxes' : 'putting what I made into my shulker boxes',
      async (cancelled) => {
        const line = await once(cancelled);
        // Track B9 (decision 0134): no cell for the box here (deep inside a wide build): once more off the build's box
        if (moved || cancelled() || !line.includes('no free cell for the box')) return line;
        moved = true;
        if (!(await this.offBuild())) return line;
        return cancelled() ? line : once(cancelled);
      },
      () => this.h.cancel?.(),
    );
    const once = async (cancelled: () => boolean): Promise<string> => {
      if (step.kind === 'unbox') {
        const rest: Record<string, number> = {};
        for (const [k, n] of Object.entries(step.want)) if (n - (done[k] ?? 0) > 0) rest[k] = n - (done[k] ?? 0);
        if (Object.keys(rest).length === 0) return 'nothing left to take';
        const r = await bx.take(rest, { cancelled, ...(avoid ? { avoid } : {}) });
        for (const [k, n] of Object.entries(r.taken)) done[k] = (done[k] ?? 0) + n;
        f.taken = (f.taken ?? 0) + Object.values(r.taken).reduce((a, b) => a + b, 0);
        for (const [k, n] of Object.entries(r.taken)) if (n > 0) (f.unboxed ??= new Set()).add(k); // Track B18
        return `took ${itemsText(r.taken) || 'nothing'} out of ${r.boxes} box${r.boxes === 1 ? '' : 'es'}${r.reason ? ` (${r.reason})` : ''}`;
      }
      const r = await bx.stow(step.keep, { cancelled, ...(avoid ? { avoid } : {}), notInto: (n) => this.ownBox(n) });
      f.stowed = (f.stowed ?? 0) + Object.values(r.stowed).reduce((a, b) => a + b, 0);
      return `put ${itemsText(r.stowed) || 'nothing'} into ${r.boxes} box${r.boxes === 1 ? '' : 'es'}${r.reason ? ` (${r.reason})` : ''}`;
    };
    f.box = p;
    f.boxSteps = (f.boxSteps ?? 0) + 1;
    await this.addStep(p, f); // Track B30: after a user command given meanwhile
    const line = await this.own(p.behaviour(), undefined, () => p.result); // (Track B27: the status says it)
    if (f.box === p) delete f.box;
    this.h.log.info(`build: fetch for ${f.label}: ${line}`);
    return line;
  }

  /**
   * Track B10 (decision 0135): a round asked for items the carried boxes hold (the runner found no cell for a box where
   * it stood) whose bill had nothing to do: a take out of the boxes is the round's step (it goes off the build's box for
   * a cell when there is none here). The round then counts; when nothing came out it stops the build with why, never
   * `out of` an item the boxes hold. Undefined when the boxes hold none of `items` (the round was for something else).
   */
  private async boxedRestock(items: readonly string[], need: Readonly<Record<string, number>>, f: Fetching): Promise<string | undefined> {
    const bx = this.h.boxes?.();
    if (!bx) return undefined;
    const boxed = bx.contents();
    const loose = (it: string) => (this.h.slots?.().slice(0, 36) ?? []).reduce((a, s) => a + (s?.name === it ? s.count : 0), 0);
    const want: Record<string, number> = {};
    for (const it of items) {
      const inBoxes = boxed.get(it) ?? 0;
      if (inBoxes <= 0) continue;
      const n = Math.min(inBoxes, Math.max(this.stackOf(it), (need[it] ?? 0) - loose(it)));
      if (n > 0) want[it] = n;
    }
    if (Object.keys(want).length === 0) return undefined;
    f.step++;
    f.stepAt = this.now();
    const taken0 = f.taken ?? 0;
    const line = await this.boxStep({ kind: 'unbox', want }, f);
    if (f.cancelled) return undefined;
    if ((f.taken ?? 0) > taken0) return undefined;
    return `my shulker boxes hold ${itemsText(Object.fromEntries(Object.keys(want).map((k) => [k, boxed.get(k) ?? 0])))}, but nothing came out of them (${line})`;
  }

  /**
   * Track B9 (decision 0134): out of the build's box to the nearest point LAND_MARGIN outside it (landOff, on the ground
   * there), for a box step that found no cell for its box: false when there is no build box or no way there.
   */
  private async offBuild(): Promise<boolean> {
    const box = this.buildBox();
    const me = this.h.position();
    if (!box || !me || !this.h.approach) return false;
    const c = { x: Math.floor(me.x), y: Math.floor(me.y), z: Math.floor(me.z) };
    const off = landOff(box, c, c, this.h.world);
    if (!off) return false;
    const spot = boxFreeSpot(off, box, this.avoidNow());
    this.h.log.info(`build: no cell for a shulker box here: to ${spot.x} ${spot.y} ${spot.z}, off the build`);
    return this.own('walking off the build for a shulker box', spot, () => this.h.approach!(spot, { why: 'off the build for a shulker box', r: 1 }), 1);
  }

  /** Track B4: the cells no box goes on now: the running job's build and its section's stands, else the last plan's cells. */
  private avoidNow(): ((c: Cell) => boolean) | undefined {
    const run = this.jobRun;
    if (run) return (c) => run.job.noBox(c);
    const plan = this.last;
    if (!plan) return undefined;
    const cells = new Set<string>();
    const k = (c: Cell) => `${c.x},${c.y},${c.z}`;
    for (const s of plan.steps) {
      if ('pos' in s) cells.add(k(s.pos));
      else for (let y = 0; y <= s.height; y++) cells.add(k({ ...s.base, y: s.base.y + y }));
      if ('stand' in s && s.stand) cells.add(k(s.stand));
    }
    for (const b of plan.spec.places) cells.add(k(b.pos));
    const box = plan.spec.kind === 'clear' || plan.spec.kind === 'replace' ? plan.spec.box : undefined;
    return (c) => cells.has(k(c)) || (!!box && c.x >= box.min.x && c.x <= box.max.x && c.y >= box.min.y && c.y <= box.max.y && c.z >= box.min.z && c.z <= box.max.z);
  }

  /** Track B4: the box work outside a fetch (the pickup at the start, the recovery after a stop) and its process. */
  private boxProc: BoxWorkProcess | undefined;
  /** Track B4: bumped by a resume: a recovery still waiting for the stopped work to wind down gives way. */
  private boxGen = 0;

  /**
   * Track B4: `!build ... fetch` first picks up the shulker boxes lying within HANDED_RADIUS (the owner dropped them for
   * the build) and says how many it took. False when it was stopped (the build does not start).
   */
  private async pickUpHanded(reply: (m: string) => void): Promise<boolean> {
    const bx = this.h.boxes?.();
    if (!bx) return true;
    let got = 0;
    const p = new BoxWorkProcess(
      'picking up the shulker boxes handed over',
      async (cancelled) => {
        got += await bx.pickUp(HANDED_RADIUS, cancelled);
        return `${got}`;
      },
      () => this.h.cancel?.(),
    );
    this.boxProc = p;
    await this.addStep(p); // Track B30: after a user command given meanwhile
    const end = await this.own(p.behaviour(), undefined, () => p.result); // (Track B27)
    if (this.boxProc === p) this.boxProc = undefined;
    if (got > 0) reply(`build: picked up ${got} shulker box${got === 1 ? '' : 'es'} lying near me (${bx.carried()} carried now)`);
    this.h.log.info(`build: handed-over boxes: ${got} picked up (${end})`);
    return !end.startsWith('cancelled');
  }

  /**
   * Track B4: the boxes a stop, a cancelled fetch or a build's end left in the world (`outstanding`), picked up in a
   * process of their own once `busy` (the work being stopped winding down) is over.
   */
  private async boxesAfter(why: string, busy: () => boolean = () => false): Promise<void> {
    const bx = this.h.boxes?.();
    if (!bx) return;
    const gen = this.boxGen;
    for (let i = 0; i < 600 && busy(); i++) await this.sleep(50);
    if (gen !== this.boxGen) return; // a resume came meanwhile: its job picks them up first
    const out = bx.outstanding();
    const n = out.standing.length + out.left.length;
    if (n === 0) return;
    this.h.log.info(`build: ${n} shulker box${n === 1 ? '' : 'es'} left out ${why}: picking ${n === 1 ? 'it' : 'them'} up`);
    const p = new BoxWorkProcess(
      'picking up my shulker boxes',
      async (cancelled) => {
        await this.recoverBoxes(bx, cancelled);
        const o = bx.outstanding();
        return `${o.standing.length + o.left.length} left`;
      },
      () => this.h.cancel?.(),
    );
    this.boxProc = p;
    await this.addStep(p); // Track B30: after a user command given meanwhile
    const end = await this.own(p.behaviour(), undefined, () => p.result); // (Track B27)
    if (this.boxProc === p) this.boxProc = undefined;
    this.h.log.info(`build: shulker boxes ${why}: ${end}`);
  }

  /** Track B4: every box out walked near (the nearest first) and recovered, a few passes. */
  private async recoverBoxes(bx: BuildBoxes, cancelled: () => boolean): Promise<void> {
    for (let pass = 0; pass < 4; pass++) {
      const o = bx.outstanding();
      const cells = [...o.standing, ...o.left];
      if (cells.length === 0 || cancelled()) return;
      const me = this.h.position();
      const near = me ? cells.sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0]! : cells[0]!;
      if (me && Math.hypot(near.x - me.x, near.y - me.y, near.z - me.z) > BOX_NEAR && this.h.approach) await this.travel(near, 'to a shulker box left out');
      if (cancelled()) return;
      await bx.recover(cancelled);
    }
  }

  /**
   * Track B4: while a build has a progress record, the boxes out are kept in it (saved before a box's place request
   * goes); the watcher stays until the boxes are back after the build.
   */
  private watchBoxes(progress: BuildProgress): void {
    const bx = this.h.boxes?.();
    if (!bx) return;
    const fn = (): void => {
      if (this.progress !== progress) return;
      progress.setBoxes(bx.outstanding());
    };
    bx.watch(fn);
    fn();
    // decision 0167: a box of the build given up (not found where it fell) is an alert with what it held; the next bill
    // counts what is carried now (it never counted the box again), and a shortage it leaves is said
    bx.onLost?.((at, held) => {
      // (while this build runs: a box a chore gives up after it is not the build's)
      if (this.progress !== progress || (!this.jobRun && !(this.proc && !this.proc.done))) return;
      const label = this.jobRun?.job.plan.spec.label ?? progress.data.label;
      const what = held && Object.keys(held).length ? `holding ${itemsText(held)}` : 'its contents unknown';
      const line = `build ${label}: lost a shulker box at ${at.x} ${at.y} ${at.z} (not found where it fell), ${what}: my materials are counted again without it`;
      this.h.log.warn(line);
      for (const l of this.fit('box', `build ${label}: lost a shulker box`, [line])) this.h.say(l, BUILD_ALERT);
      const job = this.jobRun?.job;
      if (job) this.sayShort(job);
    });
  }

  /** decision 0167: the kinds said short already, by job (each once). */
  private readonly shortSaid = new WeakMap<BuildJob, Set<string>>();

  /**
   * decision 0167: what the home chests and the bot hold together (loose, in the carried boxes, in the chests by the
   * memory) against what the cells still to place use (BuildJob.needAhead); a kind that falls short and that the bill
   * cannot get (no recipe, `!get` does not know it, its raw material short) is said once as an alert, when it is known (the
   * start or a resume, after each fetch round, a box lost). The build goes on: it stops when the kind runs out at the cells
   * that need it. On the Realm a map art learned it was short of a terracotta only at a resume, after a flight home of 219
   * blocks to read the chests again.
   */
  private sayShort(job: BuildJob): void {
    try {
      const need = job.needAhead();
      const home = this.h.bill?.()?.home?.() ?? new Map<string, number>();
      const short: Record<string, number> = {};
      for (const [k, n] of need) {
        if (n <= 0) continue;
        const have = this.h.inventory.count(k) + (this.h.boxed?.(k) ?? 0) + (home.get(k) ?? 0);
        if (have < n) short[k] = n;
      }
      if (!Object.keys(short).length) return;
      const said = this.shortSaid.get(job) ?? new Set<string>();
      this.shortSaid.set(job, said);
      const why = this.throwawayWhy; // (a check of its own: the next fetch line's note stays the round's)
      const cannot = this.billFor({ materials: short, scaffoldPeak: 0 }).cannot;
      this.throwawayWhy = why;
      const fresh = cannot.filter((c) => c.n > 0 && c.why !== 'no recipes yet' && !said.has(c.item));
      if (!fresh.length) return;
      for (const c of fresh) said.add(c.item);
      const line = `build ${job.plan.spec.label}: the build needs ${fresh.map((c) => `${c.n} more ${c.item}`).join(', ')} than home and I hold: it will stop when ${fresh.length === 1 ? 'those run' : 'they run'} out`;
      this.h.log.info(`${line} (${fresh.map((c) => `${c.item}: ${c.why}`).join('; ')})`);
      for (const l of this.fit('short', `build ${job.plan.spec.label}: short`, [line])) this.h.say(l, BUILD_ALERT);
    } catch (e) {
      this.h.log.warn(`build: the shortage check: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * decision 0167: a round at home short of inventory room after its park (fewer than UNBOX_MIN free slots) makes room
   * before it stops, one kind of step after the other until UNBOX_FREE slots are free (skills/build/room.ts): the stacks of
   * a full carried box the next sections do not place into the home chests (and the loose build items the stretch does not
   * place into the room that made), a whole carried box that holds nothing the next sections place, then a tool carried
   * twice or more that is worse than the best of its item and has no Mending. What it put away, or undefined.
   * Track B29 (decision 0167 addendum 4): last, with fewer than UNBOX_MIN free still, the build's own blocks placed latest
   * (laterSlots; what it parked of them added to `later`): before, such a round stopped with the inventory full of blocks
   * the build places later.
   */
  private async makeRoom(job: BuildJob, items: readonly string[], keep: Readonly<Record<string, number>>, cancelled: () => boolean, later?: Record<string, number>): Promise<string | undefined> {
    const bx = this.h.boxes?.();
    if (!this.h.parkSlots || (this.h.parkRoom?.() ?? 0) <= 0) return undefined;
    const free = (): number => freeSlotsOf(this.h.slots?.() ?? []);
    if (free() >= UNBOX_FREE) return undefined;
    // (decision 0167's steps 1 to 3 work with the carried boxes; Track B29's step 4 without them too)
    if (!bx?.list && (free() >= UNBOX_MIN || this.laterSlots(job, items).length === 0)) return undefined;
    await this.toHomeFor('making room', this.takeChest(items)); // (Track B27: to the chest of what the round is for)
    if (cancelled()) return undefined;
    const soon = job.needNext();
    for (const it of items) soon.add(it);
    const own = (n: string): boolean => this.ownBox(n);
    const avoid = (c: Cell): boolean => job.noBox(c);
    const done: string[] = [];
    const free0 = free();
    // (a pass of the three kinds after the other; another pass while one made room: a box's stacks need 2 free slots,
    // which a whole box put away may give)
    for (let pass = 0; bx?.list && pass < 3 && free() < UNBOX_FREE && !cancelled(); pass++) {
      const f0 = free();
      // 1. the stacks of a full box the next sections do not place (a stack or more a visit: two slots stay free)
      if (bx.unbox) {
        let moved = 0;
        for (let cycle = 0; cycle < ROOM_CYCLES && free() < UNBOX_FREE && !cancelled(); cycle++) {
          const pick = boxStacks(bx.list(), (k) => soon.has(k))[0];
          if (!pick || free() < 2) break;
          const want: Record<string, number> = {};
          let stacks = Math.max(1, free() - 1);
          for (const [k, n] of Object.entries(pick.items)) {
            if (stacks <= 0) break;
            const st = Math.max(1, this.stackOf(k));
            const take = Math.min(n, stacks * st);
            want[k] = take;
            stacks -= Math.ceil(take / st);
          }
          const r = await bx.unbox(pick.slot, want, { cancelled, avoid });
          const got = Object.values(r.taken).reduce((a, b) => a + b, 0);
          if (got <= 0) break;
          const slots = (this.h.slots?.() ?? []).slice(0, 36).flatMap((x, i) => (x && x.count > 0 && (r.taken[x.name] ?? 0) > 0 ? [i] : []));
          const p = await this.h.parkSlots(slots, cancelled);
          moved += Object.values(p.parked).reduce((a, b) => a + b, 0);
          if (Object.keys(p.parked).length === 0) break;
        }
        if (moved > 0) {
          done.push(`${moved} items out of a full shulker box`);
          // the room it made takes the loose build items the stretch does not place
          const loose: Record<string, number> = {};
          for (const k of this.ownItems()) if (this.h.inventory.count(k) > (keep[k] ?? 0) && !soon.has(k)) loose[k] = keep[k] ?? 0;
          if (Object.keys(loose).length && free() < UNBOX_FREE) {
            const st = await bx.stow(loose, { cancelled, avoid, notInto: own });
            const n = Object.values(st.stowed).reduce((a, b) => a + b, 0);
            if (n > 0) done.push(`${n} loose into the room made`);
          }
        }
      }
      // 2. a whole box that holds nothing the next sections place, the fullest first
      for (const slot of wholeBoxes(bx.list(), (k) => soon.has(k), own)) {
        if (free() >= UNBOX_FREE || cancelled()) break;
        const name = this.h.slots?.()[slot]?.name ?? 'shulker box';
        const p = await this.h.parkSlots([slot], cancelled);
        if (Object.keys(p.parked).length === 0) break;
        done.push(`a full ${name}`);
      }
      // 3. last: a tool carried twice that is worse than the best of its item and has no Mending, the most worn first
      if (free() < UNBOX_FREE && !cancelled()) {
        const slots = this.h.slots?.() ?? [];
        // (Track B25: a tool worn to the wear limit with no Mending first, the one the digger no longer takes)
        const worn = this.h.worn ? wornTools(slots, this.h.worn) : [];
        const spare = [...new Set([...worn, ...spareTools(slots)])].slice(0, Math.max(0, UNBOX_FREE - free()));
        if (spare.length) {
          const names = spare.map((i) => slots[i]?.name ?? '?');
          const p = await this.h.parkSlots(spare, cancelled);
          const n = Object.values(p.parked).reduce((a, b) => a + b, 0);
          // (Track B26: the worn ones are no tool a take may count; a better spare is)
          if (n > 0) this.noteWornHome(spare.filter((i) => worn.includes(i)).map((i) => slots[i]?.name ?? '?'));
          if (n > 0) done.push(`${n} worn ${[...new Set(names)].join(', ')} (${spare.some((i) => worn.includes(i)) ? 'no use left, or a better one kept' : 'a better one kept'})`);
        }
      }
      if (free() <= f0) break;
    }
    // 4. Track B29: still short of a take's room: the build's own blocks placed latest, as few slots as get UNBOX_MIN free
    if (free() < UNBOX_MIN && !cancelled()) {
      const pick = this.laterSlots(job, items).slice(0, UNBOX_MIN - free());
      if (pick.length) {
        const p = await this.h.parkSlots(pick, cancelled);
        const put = Object.entries(p.parked).filter(([, v]) => v > 0);
        for (const [k, v] of put) if (later) later[k] = (later[k] ?? 0) + v;
        if (put.length) done.push(`${put.map(([k, v]) => `${v} ${k}`).join(', ')} (placed later; a later round brings them back)`);
      }
    }
    if (!done.length) return undefined;
    return `made room at home: put ${done.join(', ')} into the chests (${free0} -> ${free()} free slots)`;
  }

  /**
   * Track B29 (decision 0167 addendum 4): the slots of the build's own blocks a round with no room may park, the blocks
   * placed latest first (BuildJob.nextUse; one placed no more before any): never a kind the round is for, the next cell's,
   * a loose-only item, a kept slot, a box or the kit; a throwaway kind last, and only what is carried of the throwaway
   * kinds beyond the running section's scaffold and the reserve.
   */
  laterSlots(job: BuildJob, items: readonly string[]): number[] {
    const slots = (this.h.slots?.() ?? []).slice(0, 36);
    const use = job.nextUse();
    const own = new Set(kindsOf(job.plan.materials).items);
    const skip = new Set<string>([...items, ...this.looseOnly()]);
    const next = job.nextItem();
    if (next) skip.add(next);
    const kept = this.keptNow();
    let spare = THROWAWAY_BLOCKS.reduce((n, k) => n + this.h.inventory.count(k), 0) - this.h.throwawayMin() - job.scaffoldsLeft();
    const cand = slots.flatMap((s, i) => (s && s.count > 0 && own.has(s.name) && !skip.has(s.name) && !kept.has(i) && !isShulkerBox(s.name) && !(this.h.kit?.(s.name) ?? false) ? [{ i, count: s.count, at: use.get(s.name) ?? Infinity, low: THROWAWAY_BLOCKS.includes(s.name) }] : []));
    cand.sort((a, b) => Number(a.low) - Number(b.low) || b.at - a.at || a.count - b.count);
    const out: number[] = [];
    for (const c of cand) {
      if (c.low) {
        if (c.count > spare) continue;
        spare -= c.count;
      }
      out.push(c.i);
    }
    return out;
  }

  /** decision 0167: the build's own items (every section's), loose ones of which a round may stow. */
  private ownItems(): string[] {
    const p = this.jobRun?.job.plan ?? this.last;
    return Object.keys(p?.materials ?? {}).filter((k) => !isShulkerBox(k));
  }

  /** Track B3: walk to home when it is set and farther than HOME_NEAR (true when the bot got there). */
  private async toHome(why: string, failed?: (why: string) => void): Promise<boolean> {
    const h = this.h.home?.();
    const p = this.h.position();
    if (!h || !p || !this.h.approach || Math.hypot(h.x - p.x, h.y - p.y, h.z - p.z) <= HOME_NEAR) return false;
    this.h.log.info(`build: ${why} changed nothing here: trying it at home`);
    return this.travel(h, `home (${why})`, undefined, failed);
  }

  /**
   * Track B20 (decision 0149): the home containers read again (BuildHost.rescan: forced, the nearest first), at home
   * first when they are out of reach. On the Realm a round short of an item a player had put in a home chest after the
   * last scan stopped `cannot get` while the bot stood at the build (the rescan read nothing out of reach). The scan's
   * line, or undefined (no home, or not there).
   */
  /**
   * Track B21 (decision 0154), decision 0154 addendum: a build keeps its food through its rounds: at home (within
   * ROUND_FOOD_NEAR) under `foodStock` points carried, the round takes food out of the home chests too (food.ts
   * homeFoodTakes), wherever the site is. B21 took it only for a site farther than STOCK_HOME_NEAR, measured from the
   * build's first cell when it had no box (a file build): on a live map art whose first cell lay 17 blocks from home and
   * whose middle lay 170 away, no round of two days took food, and the bot died starving. `force`: a food round, which
   * came home for it (the near check is not asked; it fills to foodMin at least). What was taken, by item.
   */
  /** decision 0154 addendum: the slots the food a round will take at home needs (1: under foodStock with food at home). */
  private foodSlots(): number {
    const food = this.h.food?.();
    if (!food || !this.h.takeHome || !this.h.homeLoose || !this.h.home?.()) return 0;
    return Object.keys(homeFoodTakes({ points: food.points, stock: food.stock > 0 ? Math.max(food.stock, food.min ?? 0) : 0, homeFood: this.h.homeLoose() })).length;
  }

  private async takeFood(why: string, cancelled: () => boolean, force = false): Promise<Record<string, number>> {
    const food = this.h.food?.();
    if (!food || !this.h.takeHome || !this.h.homeLoose) return {};
    const h = this.h.home?.();
    const me = this.h.position();
    if (!h || (!force && (!me || Math.hypot(me.x - (h.x + 0.5), me.z - (h.z + 0.5)) > ROUND_FOOD_NEAR))) return {};
    // (to twice the larger of foodStock and foodMin: a round that leaves the bot under foodMin would send it home again for
    // food at its first step back at the site; e2e build-food hungry, foodStock 5: a 77-block trip right after a round.
    // foodStock 0 (off): a fetch round takes none; a food round, which came for it, does)
    const want = homeFoodTakes({ points: food.points, stock: force || food.stock > 0 ? Math.max(food.stock, food.min ?? 0) : 0, homeFood: this.h.homeLoose() });
    if (!Object.keys(want).length) return {};
    const r = await this.h.takeHome(want, cancelled, HOME_TAKE_FREE);
    const got = Object.entries(r.taken).filter(([, v]) => v > 0);
    this.h.log.info(`build: food at home for ${why} (${food.points} food points carried, foodStock ${food.stock}): took ${got.length ? got.map(([k, v]) => `${v} ${k}`).join(', ') : 'none'} from home${r.reason ? ` (${r.reason})` : ''}`);
    return Object.fromEntries(got);
  }

  /**
   * decision 0154 addendum (skills/build/food.ts): the build's food step, asked by the runner between two steps. Read
   * at most once a second; the alert (no food at home, or a food round that brought none) is said once until the food
   * carried is back over foodMin. `rounds` false (a plain run, which makes no trip home): the alert and the stop.
   */
  private foodStep(run: FoodState, label: string, rounds = true): BuildFoodStep | undefined {
    const now = this.now();
    const f = this.h.food?.();
    // (the same reading within a second: the last answer; the home chests are not read again for it)
    const key = f ? `${f.points} ${f.bar ?? '?'} ${f.health ?? '?'}` : '';
    if (run.foodLast?.key === key && now - run.foodLast.at < 1000) return run.foodLast.step;
    let step: BuildFoodStep | undefined;
    // Track B33: a creative player neither starves nor tires: no food step, no alert
    if (f && !this.creativeOn()) {
      const min = f.min ?? 0;
      const starving = f.bar !== undefined && f.bar <= 0;
      // (the home chests are read only when the step may need them)
      const need = f.points < min || (starving && f.points <= 0);
      const homeFood = need && this.h.homeLoose && this.h.home?.() ? homeFoodPoints(this.h.homeLoose()) : 0;
      const roundOk = rounds && !!this.h.takeHome && !!this.h.home?.() && (run.foodEmptyAt === undefined || now - run.foodEmptyAt >= FOOD_ROUND_RETRY_MS);
      // (a plain run makes no trip home: the alert and the stop before starving to death)
      step = buildFoodStep({ points: f.points, min, stock: f.stock, bar: f.bar, health: f.health, homeFood, roundOk, ...(rounds ? {} : { noRounds: 'this build makes no trip home for food (one bigger than a section, or short of room, does)' }) });
      if (f.points >= min) run.foodSaid = false;
      if (step?.kind === 'alert' && !run.foodSaid) {
        run.foodSaid = true;
        // (not `build <label>: ...`: that is the form of the build's end and stop lines)
        // (home has food: what helps is food brought to the bot; none: food put at home)
        const line = `food while building ${label}: ${step.why}: ${homeFood > 0 ? 'bring me food' : 'put food in a home chest'} (the build goes on while my health is over ${STARVE_STOP_HEALTH})`;
        this.h.log.info(`build: food: ${line}`);
        this.h.say(line, BUILD_ALERT);
      }
    }
    run.foodLast = { at: now, key, step };
    return step;
  }

  /**
   * decision 0154 addendum: a food round, for food alone (the runner's food step): home (flown when farther than flyMin),
   * the food out of the home chests (to twice foodStock, at least foodMin), and back to the build as after a round.
   * One that leaves fewer than foodMin points carried asks no food round again for FOOD_ROUND_RETRY_MS (the alert says so).
   */
  private async foodRound(run: JobRun, cancelled: () => boolean): Promise<void> {
    const label = run.job.plan.spec.label;
    const f0 = this.h.food?.();
    this.h.log.info(`build: food round for ${label}: ${f0 ? `${f0.points} food points carried (foodMin ${f0.min ?? 0}), food bar ${f0.bar ?? '?'}, health ${f0.health?.toFixed(1) ?? '?'}` : 'no food reading'}: going home for food`);
    const t0 = this.now();
    await this.toHomeFor('food');
    if (cancelled()) return;
    let got = await this.takeFood('a food round', cancelled, true);
    // (a take another process interrupted, the food stock's own refill at home: once more, for what is still short; e2e
    // build-food hungry: the stock took its 2 cooked beef and the round's take ended with none)
    if (!Object.keys(got).length && !cancelled()) got = await this.takeFood('a food round, again', cancelled, true);
    run.foodLast = undefined;
    const f1 = this.h.food?.();
    const short = !f1 || f1.points < (f1.min ?? 0);
    if (short) run.foodEmptyAt = this.now();
    const took = Object.entries(got).map(([k, v]) => `${v} ${k}`).join(', ');
    this.h.log.info(`build: food round for ${label} done in ${Math.round((this.now() - t0) / 1000)} s: ${took ? `took ${took}` : 'took none'}; ${f1?.points ?? '?'} food points carried${short ? `: no food round again for ${FOOD_ROUND_RETRY_MS / 60_000} min` : ''}`);
  }

  private async readHomeAgain(why: string): Promise<string | undefined> {
    if (!this.h.rescan) return undefined;
    const r = await this.h.rescan();
    if (r !== undefined) return r;
    const h = this.h.home?.();
    if (!h || !this.h.approach) return undefined;
    this.h.log.info(`build: ${why}: the home chests are out of reach to read again: going home to read them`);
    this.startStep('a trip home to read the home chests again'); // Track B26
    await this.travel(h, 'home (to read the chests again)');
    this.startStep('reading the home chests');
    return this.h.rescan();
  }

  /**
   * Track B6: before a step done at home, the trip there when it is farther than flyMin (the step would walk it).
   * Track B27: `to`, a home chest the step opens first (takeChest), instead of the home point.
   */
  private async toHomeFor(why: string, to?: Cell): Promise<void> {
    const h = this.h.home?.();
    const p = this.h.position();
    const min = this.h.flyMin?.();
    if (!h || !p || !this.h.approach || min === undefined || Math.hypot(h.x - p.x, h.z - p.z) <= min) return;
    await this.travel(to ?? h, `home for ${why}`);
  }

  /**
   * Track B27: the home chest a take of these items opens first when it starts from here: the nearest one that holds a
   * loose stack of any (the take, logistics.ts takeLoose, opens the nearest such chest to where the bot stands, then the
   * next nearest). The trip home goes to it, never to the home point first: on the Realm every round's trip ended at the
   * home point and the take then walked 43 blocks back towards the build to the barrel that held the cobblestone.
   * Undefined without a home, a read chest that holds any, or the host's reader.
   */
  takeChest(items: readonly string[]): Cell | undefined {
    const me = this.h.position();
    const at = this.h.takeFrom?.(items) ?? [];
    if (!me || at.length === 0 || !this.h.home?.()) return undefined;
    return [...at].sort((a, b) => Math.hypot(a.x + 0.5 - me.x, a.z + 0.5 - me.z) - Math.hypot(b.x + 0.5 - me.x, b.z + 0.5 - me.z))[0];
  }

  /**
   * Track B27: the home chest a park of these items opens first (parkFirst): the park's trip home goes to it, as a
   * take's goes to takeChest. Undefined without a home, a chest that takes any, or the host's reader: the home point.
   */
  parkChest(items: readonly string[]): Cell | undefined {
    return this.h.home?.() ? this.h.parkTo?.(items) : undefined;
  }

  /** Track B6: the box of the build running (or planned last), for the landing off it. */
  private buildBox(): { min: Cell; max: Cell } | undefined {
    const run = this.jobRun;
    if (run) return run.job.box;
    const p = this.proc && !this.proc.done ? this.proc.runner.plan : this.last;
    return p ? BuildController.boxOfSpec(p.spec) : undefined;
  }

  /**
   * Track B6 (decision 0131): a trip of the build (home, back to the build, to a box left out) through the host's
   * approach, which flies a trip farther than flyMin when it can. A goal at the build is flown to a cell LAND_MARGIN
   * outside its box on the side the bot comes from, so the flight never lands on the build or a scaffold column.
   */
  private async travel(c: Cell, why: string, r?: number, failed?: (why: string) => void): Promise<boolean> {
    if (!this.h.approach) return false;
    // Track B30: a trip of a fetch round (or after the build) waits for a user command given meanwhile; the job's own trips
    // run under its process, which such a command pauses
    const f = this.fetching;
    if (f || !this.proc || this.proc.done) await this.waitForUser(f ? 'the fetch round' : 'the build', () => (f ? f.cancelled || this.fetching !== f : false) || this.disposed, f);
    const box = this.buildBox();
    const me = this.h.position();
    const land = box && me ? landOff(box, c, me, this.h.world) : undefined;
    // (Track B27: the status says the trip while it holds the body)
    return this.own(`walking ${why}`, c, () => this.h.approach!(c, { why, ...(land ? { land } : {}), ...(r !== undefined ? { r } : {}), ...(failed ? { failed } : {}) }), 1);
  }

  /**
   * Track B2 `fetch`: the bill's commands (fetchLoop), then plan and start the build.
   */
  private async fetchThenBuild(line: ChatLine, planIn: Plan, mIn: Materials, reply: (msg: string) => void, ctx?: StartCtx): Promise<void> {
    let plan0 = planIn;
    let m0 = mIn;
    // Track RF59 (Realm check 55): when home chests marked unreachable are probed before the bill, the job's line comes
    // first, with its estimate (a `!build fill` of 4 glass said nothing for 33 s while 17 were walked to)
    const eta0 = buildEta(plan0.spec.kind, plan0.work, 0, this.fetchOf(plan0.spec.places));
    const b0 = await this.billChecked(plan0, m0, ctx?.session, false, (n) => reply(`build ${plan0.spec.label}: ${plural(n, 'home chest')} marked unreachable ${n === 1 ? 'holds' : 'hold'} what it lacks: probing ${n === 1 ? 'it' : 'them'} before the fetch; ${eta0}`));
    if (b0 === 'lost') return reply(lostLine(plan0.spec.label, 'reading the home chests for the bill', false)); // Track B16
    let bill = b0;
    m0 = this.materialsFor(plan0); // (Track B16: as the bill counted it, after a drop too)
    // Track B6: `skip missing`: what cannot be got is left out (refused), the rest fetched and built
    if (bill.cannot.length && ctx?.skipMissing) {
      const skip = this.missingSkips(plan0);
      const cut = withoutMissing(plan0.spec, skip);
      if (cut.refused.length) {
        this.h.log.info(`build: skip missing: ${plural(cut.refused.length, 'cell')} left out (${[...cut.items].map(([k, n]) => `${n} ${k}`).join(', ')})`);
        const re = await this.plan(cut.spec, reply);
        if (!re) return;
        plan0 = re;
        m0 = this.materialsFor(plan0);
        if (m0.ok) return this.start(plan0, reply, ctx);
        bill = this.billFor(plan0, m0);
      }
    }
    const spec = plan0.spec;
    const say = (topic: string, l: string) => {
      for (const x of this.fit(topic, `build ${spec.label}: ${topic}`, [l])) reply(x);
    };
    if (bill.cannot.length) {
      // nothing is fetched: what nothing makes, then the materials line
      this.refusedAfterPlan(plan0); // Track B16
      atLevel(BUILD_ALERT, () => this.cannotFor(plan0, m0, bill).forEach((l) => reply(l)));
      return;
    }
    const f = this.beginFetch(spec.label);
    for (const l of this.fetchFirst(spec.label, bill, buildEta(spec.kind, plan0.work, 0, this.fetchOf(spec.places)))) reply(l);
    let first = true;
    const stopped = await this.fetchLoop(line, f, () => {
      if (first) {
        first = false;
        return bill;
      }
      return this.billFor(plan0);
    }, true); // (Track RF56: billChecked probed the marks from elsewhere before its bill)
    if (stopped === 'cancelled') return;
    // decision 0154 addendum: the fetch ends at home: food for the trip out too, under foodStock points carried
    if (!stopped) await this.takeFood('the start', () => f.cancelled);
    if (f.cancelled) return;
    f.proc!.end();
    if (stopped) {
      this.refusedAfterPlan(plan0); // Track B16
      atLevel(BUILD_ALERT, () => say('fetch', `build: fetch for ${spec.label} stopped after ${f.step} command${f.step === 1 ? '' : 's'}: ${stopped}`));
      return;
    }
    // Track B6: back to the build first when the fetch ended farther than flyMin from it (flown when it can be)
    const box = BuildController.boxOfSpec(spec);
    const me = this.h.position();
    const min = this.h.flyMin?.();
    if (box && me && min !== undefined && Math.max(0, box.min.x - me.x, me.x - box.max.x, box.min.z - me.z, me.z - box.max.z) > min) {
      const c = { x: Math.floor((box.min.x + box.max.x) / 2), y: box.min.y, z: box.min.z - 1 };
      await this.travel(c, 'back to the build');
    }
    const plan = await this.plan(spec, reply);
    if (!plan) return;
    const again = this.materialsFor(plan);
    if (!again.ok) {
      this.refusedAfterPlan(plan); // Track B16
      return say('fetch', `build: still short after fetching: ${materialsLine(spec.label, again, plan.scaffolds)}`);
    }
    this.h.log.info(`build: fetch for ${spec.label} done in ${f.step} commands, ${Math.round((this.now() - f.t0) / 1000)} s: ${this.fetched.slice(-f.step).join(' | ')}`);
    this.start(plan, reply, ctx);
  }

  // ---- Track B3 (ADR 0128): large builds, fetch rounds, resume

  /**
   * Track B6: the bill, and when it says something cannot be got, the home chests read again once (when in reach) and
   * the bill made again: the memory may be older than what a chest holds now.
   */
  private async billChecked(plan: Pick<Plan, 'materials' | 'scaffoldPeak'>, m: Materials, session?: number, resumed = false, first?: (n: number) => void): Promise<Bill | 'lost'> {
    // Track B16 (decision 0145): the connection dropped since the command (the box pickup, the plan): back in the world
    // and the chests read again first, else no bill from a half-read world
    if (this.lostSince(session)) return (await this.backInWorld('before the bill')) ? this.billFor(plan, this.materialsFor(plan)) : 'lost';
    // Track B16: a box a chore or an earlier session left out (standing or on the ground) is picked up before the count:
    // what it holds is counted and it stays out no longer (a refused build never reached the job's boxesFirst)
    const out = this.h.boxes?.()?.outstanding();
    if (out && out.standing.length + out.left.length > 0) {
      this.startStep('picking up the shulker boxes left out'); // Track B26
      await this.boxesFirst(() => false);
      m = this.materialsFor(plan);
    }
    // Track RF56 (Realm check 53): the home chests marked unreachable from somewhere else (a pit the build dug) probed
    // again before the bill counts the home stock without them (on bds-home a bill made before the probe said `!get 4
    // sand ... smelt 4 sand -> glass` with 64 glass in the chest the probe read next)
    if (this.h.reprobe) {
      const s1 = this.h.session?.();
      const again = await this.reprobeFor(this.billFor(plan, m), first);
      if (again) {
        this.h.log.info(`build: before the bill: ${again}`);
        if (this.lostSince(s1)) return (await this.backInWorld('while the home chests were probed again')) ? this.billFor(plan, this.materialsFor(plan)) : 'lost';
        m = this.materialsFor(plan);
      }
    }
    const s0 = this.h.session?.();
    const bill = this.billFor(plan, m);
    if (!bill.cannot.length || !this.h.rescan) return bill;
    // (Track B20, decision 0149: a resume goes home to read them when they are out of reach)
    this.startStep(`reading the home chests again (${cannotText(bill.cannot)})`); // Track B26
    const r = resumed ? await this.readHomeAgain(cannotText(bill.cannot)) : await this.h.rescan();
    // Track B16: dropped while the chests were read again: what the scan read after the close is no count
    if (this.lostSince(s0)) return (await this.backInWorld('while the home chests were read again')) ? this.billFor(plan, this.materialsFor(plan)) : 'lost';
    if (r === undefined) {
      this.h.log.info(`build: ${cannotText(bill.cannot)}: the home chests are not in reach to read again (!chests scan at home reads them)`);
      return bill;
    }
    this.h.log.info(`build: ${cannotText(bill.cannot)}: the home chests read again (${r})`);
    return this.billFor(plan, this.materialsFor(plan));
  }

  /** Track B16: the connection closed since `session` (undefined, or no session hook: no). */
  private lostSince(session: number | undefined): boolean {
    return session !== undefined && this.h.session !== undefined && this.h.session() !== session;
  }

  /**
   * Track B16 (decision 0145): after a drop, wait until the bot is back in the world (BuildHost.ready, READY_MS), then
   * read the home chests again (forced, when in reach): true when it is back, false when not in time.
   */
  private async backInWorld(when: string): Promise<boolean> {
    const t0 = this.now();
    // (a drop again while the chests are read: once more, BACK_TRIES in all)
    for (let i = 0; i < BACK_TRIES; i++) {
      const ok = (await this.h.ready?.(READY_MS)) ?? true;
      if (!ok) {
        this.h.log.info(`build: the connection was lost ${when}; not back in the world in ${Math.round(READY_MS / 1000)} s`);
        return false;
      }
      const s = this.h.session?.();
      const r = this.h.rescan ? await this.h.rescan() : undefined;
      if (this.lostSince(s)) continue;
      this.h.log.info(`build: the connection was lost ${when}; back in the world in ${Math.round((this.now() - t0) / 1000)} s, the home chests ${r === undefined ? 'not in reach to read again' : `read again (${r})`}`);
      return true;
    }
    this.h.log.info(`build: the connection was lost ${when}, and again ${BACK_TRIES} times while the home chests were read`);
    return false;
  }

  /**
   * Track B6 (decision 0131): what `skip missing` leaves out: of each build item, how many the bill cannot get. An item
   * short of a material nothing gets (logs for its planks) counts for what of it nothing else covers; passes until the
   * bill of what is left has no cannot (at most 4).
   */
  missingSkips(plan: Pick<Plan, 'materials' | 'scaffoldPeak'>): Map<string, number> {
    const out = new Map<string, number>();
    const left = (): Record<string, number> => {
      const m: Record<string, number> = {};
      for (const [k, v] of Object.entries(plan.materials)) {
        const n = v - (out.get(k) ?? 0);
        if (n > 0) m[k] = n;
      }
      return m;
    };
    for (let pass = 0; pass < 4; pass++) {
      const materials = left();
      const bill = this.billFor({ materials, scaffoldPeak: plan.scaffoldPeak });
      if (!bill.cannot.length) break;
      let added = false;
      const add = (item: string, n: number) => {
        if (n <= 0 || !(item in materials)) return;
        out.set(item, (out.get(item) ?? 0) + Math.min(n, materials[item]!));
        added = true;
      };
      for (const it of bill.items) if (it.short > 0) add(it.item, it.short);
      // a material that is no build item: each build item made with it, alone, shows what of it cannot be made
      if (bill.cannot.some((c) => !bill.items.some((i) => i.item === c.item))) {
        for (const it of bill.items) {
          if (it.make <= 0 || it.short > 0) continue;
          const solo = this.billFor({ materials: { [it.item]: it.need }, scaffoldPeak: 0 });
          const s = solo.items.find((i) => i.item === it.item);
          if (solo.cannot.length && s) add(it.item, s.need - s.loose - s.boxed - s.home);
        }
      }
      if (!added) break;
    }
    return out;
  }

  /** The scaffold tool (SCAFFOLD_PICK) only when the bill can make or get it; else the build goes on digging by hand (said once a job). */
  private toolGettable(): boolean {
    if (this.jobRun?.noTool) return false; // Track B9: a round for it got stuck: by hand for the rest of the job
    const bill = this.billFor({ materials: { [SCAFFOLD_PICK]: 1 }, scaffoldPeak: 0 });
    if (bill.cannot.length === 0) return true;
    const run = this.jobRun;
    if (run && !run.toolSaid) {
      run.toolSaid = true;
      this.h.log.info(`build: no tool for the scaffold blocks and ${SCAFFOLD_PICK} cannot be got (${bill.cannot.map((c) => `${c.n} ${c.item}: ${c.why}`).join(', ')}): digging them by hand`);
    }
    return false;
  }

  /** The deps a job is built with. */
  private jobDeps(ctx: StartCtx): JobDeps {
    const r = () => ({ throwawayMin: this.h.throwawayMin() });
    return {
      world: this.h.world,
      position: () => this.h.position(),
      plan: (spec, o) => (this.h.planSection ? this.h.planSection(spec, o) : planBuildAsync(this.h.world, spec, o)),
      runner: (plan, hooks) => this.h.runner(plan, hooks),
      options: this.planOptions(true),
      ...(ctx.fetch ? { canFetch: (items: readonly string[]) => (this.jobRun?.job.rounds ?? 0) < MAX_ROUNDS && (!items.includes(SCAFFOLD_PICK) || this.toolGettable()) } : {}),
      have: (item) => usable(this.h.inventory, item, r()) + (this.h.boxed?.(item) ?? 0),
      ...(ctx.fetch && this.h.takeHome && this.h.homeLoose ? { homeLoose: () => this.homeLooseNow() } : {}), // Track B21: rounds take ahead
      ...(ctx.fetch && this.h.takeHome && this.h.homeLoose ? { stocked: (item: string, n: number) => this.stockedOf(item, n) } : {}), // Track B32
      scaffoldHave: () => Math.max(0, THROWAWAY_BLOCKS.reduce((a, k) => a + this.h.inventory.count(k) + (this.h.boxed?.(k) ?? 0), 0) - this.h.throwawayMin()),
      // Track B6: flown when far (Track B20: `r`; Track B27: the job's own why, for the status and the trip's line)
      ...(this.h.approach ? { approach: (c: Cell, o?: { r?: number; why?: string }) => this.travel(c, o?.why ?? (o?.r !== undefined ? 'to the cells a plan could not reach' : 'back to the build'), o?.r) } : {}),
      // Track B4: the boxes a stop, a death or a restart left out, picked up before anything is built
      ...(this.h.boxes ? { boxesFirst: (cancelled: () => boolean) => this.boxesFirst(cancelled) } : {}),
      ...(this.h.cancel ? { cancel: () => this.h.cancel!() } : {}),
      // Track B22 (decision 0160): the scaffold the build hides stays; the way down before a walk
      ...(this.h.keepMode ? { keepMode: () => this.h.keepMode!() } : {}),
      ...(this.h.waterReady ? { waterReady: () => this.h.waterReady!() } : {}),
      ...(this.h.comeDown ? { comeDown: this.h.comeDown } : {}),
      ...(this.h.walkways ? { walkways: () => this.h.walkways!() } : {}), // Track B28
      // decision 0154 addendum: the food step between two steps (a food round, a stop before starving to death)
      ...(this.h.food ? { food: () => (this.jobRun ? this.foodStep(this.jobRun, this.jobRun.job.plan.spec.label) : undefined) } : {}),
      stairAt: (c, held) => this.holdStair(c, held), // Track RF32
      log: this.h.log,
    };
  }

  /** Track RF32: every held step let go (the build ended). */
  private letStair(): void {
    if (!this.stair.size) return;
    this.stair.clear();
    this.stairGen++;
  }

  /** Track B4: JobDeps.boxesFirst: the boxes out walked to and picked up (said once when there were any). */
  private async boxesFirst(cancelled: () => boolean): Promise<void> {
    const bx = this.h.boxes?.();
    if (!bx) return;
    const o = bx.outstanding();
    const n = o.standing.length + o.left.length;
    if (n === 0) return;
    this.h.log.info(`build: ${n} shulker box${n === 1 ? '' : 'es'} left out before (${[...o.standing, ...o.left].map((c) => `${c.x} ${c.y} ${c.z}`).join(', ')}): picking ${n === 1 ? 'it' : 'them'} up first`);
    await this.recoverBoxes(bx, cancelled);
    const after = bx.outstanding();
    const left = after.standing.length + after.left.length;
    this.h.log.info(`build: boxes left out before: ${n - left} of ${n} picked up`);
  }

  /**
   * A job: a large build, or one fetched in rounds, or a resumed one. Its whole bill first (with `fetch`: what cannot be
   * got refuses it before any command; without: what is missing refuses it, as for a small build), then it runs.
   */
  private async startJob(ctx: StartCtx, spec0: BuildSpec, reply: (m: string, tag?: TagLike) => void, resumed?: { survey: Survey; left: Cell[]; leftovers: Cell[]; progress: BuildProgress }): Promise<void> {
    const start = this.h.position();
    if (!start) return reply('build: my position is unknown');
    let spec = spec0;
    let job: BuildJob;
    const deps = this.jobDeps(ctx);
    const make = (s: BuildSpec): BuildJob => {
      // Track B6: a resumed job's cells left to do, without the ones `skip missing` leaves out
      const keys = s === spec0 ? undefined : new Set(s.places.map((b) => `${b.pos.x},${b.pos.y},${b.pos.z}`));
      const left = resumed && keys ? resumed.left.filter((c) => keys.has(`${c.x},${c.y},${c.z}`)) : resumed?.left;
      return new BuildJob(s, start, resumed ? { ...deps, progress: resumed.progress } : deps, resumed ? { survey: resumed.survey, left: left!, leftovers: resumed.leftovers } : {});
    };
    try {
      job = make(spec);
    } catch (e) {
      return reply(`build: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.last = job.plan;
    const label = spec.label;
    // the whole build's bill: the scaffold blocks of a tall section's worth at most at once (none for a build no taller
    // than the ground's reach; each section's plan asks for more at its start)
    let whole = { materials: job.plan.materials, scaffoldPeak: job.box.max.y - job.box.min.y + 1 > JOB_LOW ? JOB_SCAFFOLDS : 0 };
    let m = this.materialsFor(whole);
    // Track B33: in creative nothing is refused for its materials: the rounds take them from the creative inventory
    if (!m.ok && this.creativeOn()) this.h.log.info(`build: ${label}: in creative: what it lacks comes from the creative inventory as it goes`);
    else if (!m.ok) {
      // Track B5: in the lines that fit (refusedFor, cannotFor), the full text for `!build more`
      if (!ctx.fetch) {
        return this.sayRefused(`build ${job.plan.spec.label} refused`, this.refusedFor({ ...job.plan, ...whole }, m, 0, 'as it goes'), reply);
      }
      this.startStep('counting the materials against the inventory, the boxes and the home chests'); // Track B26
      const b0 = await this.billChecked(whole, m, ctx.session, !!resumed); // Track B6: the home chests read again before a cannot
      if (b0 === 'lost') return reply(lostLine(label, 'reading the home chests for the bill', !!resumed)); // Track B16
      let bill = b0;
      m = this.materialsFor(whole); // (Track B16: as the bill counted it, after a drop too)
      // Track B6: `skip missing`: what cannot be got is left out (refused), the rest fetched in rounds and built
      if (bill.cannot.length && ctx.skipMissing) {
        const cut = withoutMissing(spec, this.missingSkips(whole));
        if (cut.refused.length) {
          this.h.log.info(`build: skip missing: ${plural(cut.refused.length, 'cell')} left out (${[...cut.items].map(([k, n]) => `${n} ${k}`).join(', ')})`);
          try {
            spec = cut.spec;
            job = make(spec);
          } catch (e) {
            return reply(`build: ${e instanceof Error ? e.message : String(e)}`);
          }
          this.last = job.plan;
          whole = { materials: job.plan.materials, scaffoldPeak: whole.scaffoldPeak };
          m = this.materialsFor(whole);
          bill = m.ok ? bill : this.billFor(whole, m);
          if (m.ok) bill = { ...bill, cannot: [] };
        }
      }
      if (bill.cannot.length) {
        this.refusedAfterPlan(job.plan); // Track B16
        atLevel(BUILD_ALERT, () => this.cannotFor(job.plan, m, bill).forEach((l) => reply(l)));
        return;
      }
    }
    let progress = resumed?.progress;
    try {
      progress ??= this.newProgress(ctx, spec, job.box, job.plan.work);
    } catch (e) {
      return reply(`build: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!resumed) {
      // a progress record made after the job: its marks go through the job's hook from now
      deps.progress = progress;
    }
    const refused = job.plan.refused?.length ? `, ${refusedLine(job.plan.refused)}` : '';
    const verb = spec.kind === 'clear' ? 'to dig' : spec.kind === 'replace' ? 'to replace' : 'to place';
    const note = spec.note ? `; ${spec.note}` : ''; // Track B8: what a valley map art chose
    if (!resumed) for (const l of this.fit('plan', `build ${label}`, [`building ${label}: ${job.plan.work} ${verb} in ${job.sections.length} section${job.sections.length === 1 ? '' : 's'}${refused}${note}${!m.ok ? '; fetching in rounds as it goes' : ''}`])) reply(l);
    this.h.log.info(`build: job ${label}: ${plural(job.sections.length, 'section')} (${job.sections.map((s) => s.cells).join(', ')} cells)${resumed ? `, resumed at ${resumed.survey.done} done` : ''}`);
    void this.runJob(ctx, job, progress).catch((e: unknown) => this.h.log.warn(`build: job ${label}: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** Track B33: the bot is in creative and can take from the creative inventory. */
  private creativeOn(): boolean {
    return this.h.creative?.() === true && this.h.creativeTake !== undefined;
  }

  /** Track B33: what `m` lacks (the scaffold's and the reserve's as the first throwaway kind) taken from the creative inventory. */
  private async creativeStock(m: Materials, label: string, cancelled: () => boolean = () => this.disposed): Promise<CreativeTake | undefined> {
    const items: Record<string, number> = {};
    for (const l of m.lines) if (l.missing > 0) items[l.item] = l.missing;
    const scaff = m.scaffoldShort + m.reserveShort;
    if (scaff > 0) items[THROWAWAY_BLOCKS[0]!] = (items[THROWAWAY_BLOCKS[0]!] ?? 0) + scaff;
    return this.creativeTakeLogged(items, label, cancelled);
  }

  private async creativeTakeLogged(items: Record<string, number>, label: string, cancelled: () => boolean): Promise<CreativeTake | undefined> {
    if (!Object.keys(items).length || !this.h.creativeTake) return undefined;
    const t = await this.h.creativeTake(items, cancelled);
    this.h.log.info(`build: ${label}: from the creative inventory: ${Object.entries(t.took).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing'}${t.absent.length ? `; not in it: ${t.absent.join(', ')}` : ''}${t.full ? '; the inventory is full' : ''}${t.failed ? `; ${t.failed}` : ''}`);
    return t;
  }

  /**
   * Track B33: a job's round in creative: the next stretch's asks (roundAsks, what fits) taken from the creative
   * inventory. Undefined when it took some of what the runner is out of; else why the build stops.
   */
  private async creativeRound(job: BuildJob, out: readonly string[], cancelled: () => boolean): Promise<string | undefined> {
    const need = this.roundAsks(job);
    const items: Record<string, number> = { ...need.materials };
    for (const it of out) items[it] ??= this.stackOf(it); // (what the runner is out of, even when the asks left it out)
    if (need.scaffoldPeak > 0) items[THROWAWAY_BLOCKS[0]!] = (items[THROWAWAY_BLOCKS[0]!] ?? 0) + need.scaffoldPeak;
    const t = await this.creativeTakeLogged(items, `${job.plan.spec.label} round ${job.rounds + 1}`, cancelled);
    if (cancelled()) return undefined;
    if (!t) return `out of ${[...new Set(out)].join(', ')} and nothing to take from the creative inventory`;
    if (out.some((it) => (t.took[it] ?? 0) > 0)) return undefined;
    const absent = out.filter((it) => t.absent.includes(it));
    if (absent.length) return `out of ${absent.join(', ')}, which the creative inventory does not hold`;
    if (t.failed) return t.failed;
    if (t.full) return `out of ${[...new Set(out)].join(', ')} with no free inventory slot for it`;
    return `out of ${[...new Set(out)].join(', ')}`;
  }

  /** The job's processes, one after another, and a fetch round between them when it asks for one. */
  private async runJob(ctx: StartCtx, job: BuildJob, progress: BuildProgress): Promise<void> {
    const run: JobRun = { job, ctx, progress, cancelled: false };
    this.jobRun = run;
    this.acquire(); // Track B6: no chore between its processes and rounds
    try {
      await this.runJobHeld(run, job, progress);
    } finally {
      this.release();
    }
  }

  private async runJobHeld(run: JobRun, job: BuildJob, progress: BuildProgress): Promise<void> {
    progress.setKinds(kindsOf(job.plan.materials)); // Track B15: the home chores know them after a restart too
    progress.setState('running');
    this.watchBoxes(progress); // Track B4
    this.sayShort(job); // decision 0167: a shortage known at the start (or the resume) is said then, once
    let end: BuildEnd;
    let p: BuildProcess | undefined;
    try {
      for (;;) {
        // Track B30: a user command given during the round (or before the build's first process) runs first
        await this.waitForUser('the build', () => run.cancelled || this.disposed);
        if (run.cancelled) {
          end = { state: 'cancelled', reason: run.reason ?? 'stopped' };
          break;
        }
        p = new BuildProcess(job, () => this.doingLine()); // (Track B27: its own trips say what they do)
        this.proc = p;
        this.h.processes.add(p);
        end = await p.result;
        if (end.state !== 'restock') break;
        if (run.cancelled) {
          end = { state: 'cancelled', reason: run.reason ?? 'stopped' };
          break;
        }
        if (end.food) {
          // decision 0154 addendum: a food round, for food alone, as a fetch's user process (started before any await)
          const f = this.beginFetch(`${job.plan.spec.label} (food)`);
          await this.foodRound(run, () => run.cancelled || f.cancelled);
          if (this.fetching === f) this.fetching = undefined;
          if (run.cancelled) {
            end = { state: 'cancelled', reason: run.reason ?? 'stopped' };
            break;
          }
          f.proc!.end();
          job.foodDone();
          continue;
        }
        // Track B25: rounds in a row with nothing placed between them are a loop: the build stops with why, as an alert
        const loop = this.roundLoop(run, progress.data.count, end.items);
        if (!loop && this.creativeOn()) {
          // Track B33: in creative a round is a take from the creative inventory, where the bot stands
          const why = await this.creativeRound(job, end.items, () => run.cancelled);
          if (run.cancelled) {
            end = { state: 'cancelled', reason: run.reason ?? 'stopped' };
            break;
          }
          if (why) {
            for (const l of this.fit('fetch', `build ${job.plan.spec.label}: creative`, [`build ${job.plan.spec.label}: ${why}`])) this.h.say(l, BUILD_ALERT);
            end = { state: 'stopped', reason: why };
            const clean = new BuildProcess(job.cleaner(why));
            this.proc = clean;
            this.h.processes.add(clean);
            await clean.result;
            break;
          }
          job.roundDone();
          continue;
        }
        if (loop) {
          for (const l of this.fit('fetch', `build ${job.plan.spec.label}: fetch rounds`, [`build ${job.plan.spec.label}: ${loop}`])) this.h.say(l, BUILD_ALERT);
          end = { state: 'stopped', reason: loop };
          const clean = new BuildProcess(job.cleaner(loop));
          this.proc = clean;
          this.h.processes.add(clean);
          await clean.result;
          break;
        }
        // a fetch round: started before any await (FetchProcess replaces the build process at once)
        const n = job.rounds + 1;
        const f = this.beginFetch(`${job.plan.spec.label} (round ${n})`, n);
        f.avoid = (c) => job.noBox(c); // Track B4
        // Track B13: with these in hand the round gets nothing by !get, and is done at its limit: what the build ran out
        // of, or at a section's start (every kind it lacks is named) the kind its next cell places
        const next = job.nextItem();
        f.asked = end.items.length > 1 && next !== undefined ? end.items.filter((it) => it === next) : end.items;
        if (end.room) f.room = true; // Track B15: a round for room
        // Track B4: what a round brings fits in the free slots and the carried boxes' room (what it made goes there);
        // Track B10: the build items carried hold their slots (what is had costs no slot in roundNeed)
        // Track B25: out of a kind the home chests hold with fewer than UNBOX_MIN free slots: the trip home for it makes room
        // there first (decision 0167's order), so the take keeps the reserve a stack out of a box needs
        if (freeSlotsOf(this.h.slots?.() ?? []) < UNBOX_MIN && this.emptyRoundKind(f.asked)) {
          const made = await this.makeRoom(job, end.items, {}, () => run.cancelled || f.cancelled);
          if (made && !run.cancelled) {
            this.h.log.info(`build: fetch round ${n} for ${job.plan.spec.label}: ${made}`);
            this.h.say(`build ${job.plan.spec.label}: fetch round ${n}: ${made}`);
          }
          if (run.cancelled || f.cancelled) {
            if (this.fetching === f) this.fetching = undefined;
            end = { state: 'cancelled', reason: run.reason ?? 'stopped' };
            break;
          }
        }
        const boxRoom = this.h.boxes?.()?.room((n) => this.ownBox(n)) ?? 0;
        // (Track B15, decision 0144: with no room in the carried boxes the build's own loose items are parked when short of
        // room too, so their slots are the round's; a round for room counts only what is no build item: it frees slots)
        const free0 = freeSlotsOf(this.h.slots?.() ?? []);
        // (Track B15: of the boxes' room the round leaves the runner's evict and loads their UNBOX_FREE slots, and it fills
        // no more than ROUND_PAIRS take and stow pairs carry: on the Realm a round with 8 spare boxes, 216 slots of room,
        // named the whole section and ran out of its 40 commands before the build placed a block)
        const boxShare = Math.max(0, Math.min(boxRoom - UNBOX_FREE, ROUND_PAIRS * Math.max(1, free0 - HOME_TAKE_FREE)));
        // (Track B15: the build's own carried items are no parkable room: roundNeed counts what is had of a kind as taking
        // no slot already, so counted here too the round named twice the kinds it had room for; on the Realm kit with no
        // spare box the rounds ended at 1 free slot and the house stopped at 5 955 of 9 573. The ones the round does not
        // name are parked by deadWeight and give their slots to the next round.)
        // (decision 0154 addendum: a slot kept for the food the round takes at home, when it will take some)
        // (Track B29, decision 0167 addendum 4: the asks leave room for the kinds the next sections run out of: roundAsks)
        const need = this.roundAsks(job, boxShare);
        this.h.log.info(`build: fetch round ${n} for ${job.plan.spec.label} (out of ${[...new Set(end.items)].join(', ')}${end.room ? ', for room' : ''}): ${Object.entries(need.materials).map(([k, v]) => `${v} ${k}`).join(', ')}, scaffolds ${need.scaffoldPeak}${boxRoom ? ` (with ${boxRoom} free slots in my boxes)` : ''}; ${free0} free slots${roundLeftText(need.left)}`);
        let stopped = await this.fetchLoop(run.ctx.line, f, () => this.billFor(need));
        // Track B10 (decision 0135): a round with nothing to do for items the boxes hold takes them out itself
        // (Track B15: not a round for room that made none: no box opens with too few free slots, its stop says why below)
        if (!stopped && f.step === 0 && !run.cancelled && !(end.room && freeSlotsOf(this.h.slots?.() ?? []) < UNBOX_MIN)) stopped = await this.boxedRestock(end.items, need.materials, f);
        // Track B25: a round that did nothing while the runner is out of a kind the home chests hold has no room for it (the
        // bill's take found no slot, fewer than UNBOX_MIN free): a stop for room, never `went on without` it (on the Realm
        // 45 such rounds in 2.5 h)
        if (!stopped && f.step === 0 && !run.cancelled && freeSlotsOf(this.h.slots?.() ?? []) < UNBOX_MIN) {
          const held = this.emptyRoundKind(f.asked ?? []);
          if (held) stopped = noRoomFor(freeSlotsOf(this.h.slots?.() ?? []), held.item, held.home);
        }
        // decision 0167: at home and short of room after the park (a round for room, or a step that found the inventory
        // full): full boxes' stacks, a whole box, then a worn spare tool go into the home chests before any stop. Track B25:
        // a round that stopped for room goes on once more with the room made (before, the build went on without it)
        let free1 = freeSlotsOf(this.h.slots?.() ?? []);
        if (!run.cancelled && stopped !== 'cancelled' && free1 < UNBOX_MIN && ((!stopped && end.room) || stopped?.includes('inventory is full'))) {
          // (the round's process stays: a stop or a death during it ends the round as during its steps)
          if (!f.cancelled) this.fetching = f;
          const later: Record<string, number> = {};
          const made = await this.makeRoom(job, end.items, need.materials, () => run.cancelled || f.cancelled, later);
          // (Track B29: the build's blocks placed later it parked are not taken back by the round's once more)
          for (const [k, v] of Object.entries(later)) need.materials[k] = Math.max(0, (need.materials[k] ?? 0) - v);
          if (this.fetching === f) this.fetching = undefined;
          const free2 = freeSlotsOf(this.h.slots?.() ?? []);
          if (made && !run.cancelled) {
            this.h.log.info(`build: fetch round ${n} for ${job.plan.spec.label}: ${made}`);
            this.h.say(`build ${job.plan.spec.label}: fetch round ${n}: ${made}`);
          }
          if (made && free2 >= UNBOX_MIN && stopped && !run.cancelled && !f.cancelled) {
            this.h.log.info(`build: fetch round ${n} for ${job.plan.spec.label}: once more after it made room (it had stopped: ${stopped})`);
            this.fetching = f;
            const steps0 = f.step;
            stopped = await this.fetchLoop(run.ctx.line, f, () => this.billFor(need));
            const held = stopped || f.step > steps0 ? undefined : this.emptyRoundKind(f.asked ?? []);
            if (held) stopped = noRoomFor(freeSlotsOf(this.h.slots?.() ?? []), held.item, held.home);
          } else if (!made && stopped?.startsWith('my inventory is full') && stopped.includes('no slot for the')) stopped = `${stopped} and ${this.roomHome()}`;
          free1 = freeSlotsOf(this.h.slots?.() ?? []);
        }
        if (!run.cancelled && stopped !== 'cancelled') {
          await this.waitForUser('the fetch round', () => run.cancelled || f.cancelled, f); // Track B30
          await this.takeFood(`fetch round ${n}`, () => run.cancelled);
          await this.parkWornTools(`fetch round ${n}`, () => run.cancelled); // Track B25
          await this.waitForUser('the fetch round', () => run.cancelled || f.cancelled, f); // Track B30
          // Track K9: at home, before the trip back. Track B30: a user command that takes control from the round stops it
          // (FetchProcess pause), and the round waits for that command
          f.upkeep = true;
          try {
            await this.upkeep.round(job, `fetch round ${n}`, () => run.cancelled || f.cancelled || this.cutUpkeep(f));
          } finally {
            f.upkeep = false;
          }
          if (f.upkeepCut) await this.waitForUser('the fetch round', () => run.cancelled || f.cancelled, f);
        }
        // Track B26: a round for the scaffold tool that ended with no usable one carried makes one (its own bill: a stone
        // pickaxe of 3 cobblestone and 2 sticks), else says plainly that it cannot and how the scaffold is dug instead
        if (!run.cancelled && stopped !== 'cancelled' && end.items.includes(SCAFFOLD_PICK) && !run.noTool && !this.freshPick()) {
          const t = await this.toolStep(run, f, n);
          if (t === 'cancelled') stopped = 'cancelled';
          else if (t !== true) {
            // (a round that stopped goes on below as before, toolRoundGoesOn, which keeps later rounds from asking again)
            if (!stopped) run.noTool = true;
            f.asked = (f.asked ?? []).filter((it) => it !== SCAFFOLD_PICK);
            this.sayNoTool(job.plan.spec.label, t);
          }
        }
        if (stopped === 'cancelled' || run.cancelled) {
          end = { state: 'cancelled', reason: run.reason ?? 'stopped' };
          break;
        }
        f.proc!.end();
        if (toolRoundGoesOn(end.items, stopped, run.noTool)) {
          // Track B9: a round for the scaffold tool that cannot make it: the build goes on digging them by hand (the runner's
          // rule), not stopped (the house: `cannot craft 1 stone_pickaxe yet` stopped it at 3 685 of 9 219)
          // Track B21 (decision 0154): a round that brought one but not all it asked for got the tool: later rounds may ask
          // again (with none, the rest of the job asked for none, and the scaffold went by hand once the kept tool was down)
          const got = (this.h.slots?.() ?? []).slice(0, 36).some((s) => freshTool(s, SCAFFOLD_PICK));
          if (!got) run.noTool = true;
          this.h.log.info(`build: fetch round ${n} for ${job.plan.spec.label}: ${stopped}: ${got ? `going on with the ${SCAFFOLD_PICK} it brought` : 'going on without it (the scaffold blocks dug with a tool kept for mending, else by hand)'}`);
          job.roundDone();
          continue;
        }
        // Track B15 (decision 0144): a round for room that left no room to take the next block out of a box stops here with
        // why (the runner would stop on `my inventory is full` right after it)
        if (!stopped && end.room && free1 < UNBOX_MIN) stopped = this.noRoomWhy(end.items, free1);
        if (stopped) {
          // Track B19 (decision 0148): with the cells of these kinds a check found gone since placed (a blast, a player)
          const lost = job.undoneNote([...Object.keys(need.materials), ...end.items]);
          const why = `fetch round ${n}: ${stopped}${lost ? `; ${lost}` : ''}`;
          for (const l of this.fit('fetch', `build ${job.plan.spec.label}: fetch round ${n}`, [`build ${job.plan.spec.label}: ${why}`])) this.h.say(l, BUILD_ALERT); // the round's stop
          end = { state: 'stopped', reason: why };
          // the scaffold blocks of the section down again, in a process of its own
          const clean = new BuildProcess(job.cleaner(why));
          this.proc = clean;
          this.h.processes.add(clean);
          await clean.result;
          break;
        }
        // Track B15: a round that went on without some kind it was asked for: those cells wait for a later round
        const short = (f.asked ?? []).filter((it) => this.h.inventory.count(it) + (this.h.boxed?.(it) ?? 0) <= 0);
        if (short.length) {
          job.roundShort(short);
          this.h.log.info(`build: fetch round ${n} for ${job.plan.spec.label} went on without ${short.join(', ')}: those cells wait for a later round`);
        }
        const boxed = (f.boxSteps ? ` (${f.boxSteps} with my boxes: ${f.taken ?? 0} taken out, ${f.stowed ?? 0} put in)` : '') + (f.parks ? ` (${f.parks} parking ${f.parked ?? 0} at home)` : '') + (f.homeTakes ? ` (${f.homeTakes} taking ${f.homeTaken ?? 0} from home)` : ''); // Track B9, B13
        this.h.log.info(`build: fetch round ${n} for ${job.plan.spec.label} done in ${f.step} commands, ${Math.round((this.now() - f.t0) / 1000)} s${boxed}; ${free1} free slots after it`);
        job.roundDone();
        this.sayShort(job); // decision 0167: the chests it read may say the build runs short
      }
    } finally {
      if (this.jobRun === run) this.jobRun = undefined;
      this.letStair(); // Track RF32
    }
    // Track B4: a box the build left out (a stop: !build stop picks it up itself) is picked up after it
    const after = end.state !== 'cancelled' && !this.disposed ? this.boxesAfter('after the build') : undefined;
    // the task stopping (a restart) leaves it `running` whatever the process was stopped with (the task's other parts
    // stop their processes in their own order, before or after the manager's dispose)
    if (end.state === 'done') progress.setHeld(job.heldCells().length); // Track B33: done but for these (left as they are)
    progress.setState(end.state === 'done' ? 'done' : this.disposed || run.reason === 'dispose' || (end.state === 'cancelled' && end.reason === 'dispose') ? 'running' : 'stopped');
    if (p) this.ended(p, end);
    await after; // Track B6: the hold stays until the boxes are back
  }

  /** Track B26: a usable scaffold pickaxe is carried (over the wear limit: freshTool). */
  private freshPick(): boolean {
    return (this.h.slots?.() ?? []).slice(0, 36).some((s) => freshTool(s, SCAFFOLD_PICK));
  }

  /**
   * Track B26: after a round for the scaffold tool that brought no usable one (the home chests hold none, or only the worn
   * ones the build parked there: wornHome), one is made on its own bill (a stone pickaxe: 3 cobblestone and 2 sticks, the
   * table the crafter needs). True when one is carried after it, else why not (the bill's cannot, or the step's stop).
   */
  private async toolStep(run: JobRun, f: Fetching, n: number): Promise<true | string> {
    const need = { materials: { [SCAFFOLD_PICK]: 1 }, scaffoldPeak: 0 };
    const b = this.billFor(need);
    if (b.cannot.length) return `cannot make one: ${cannotText(b.cannot)}`;
    this.h.log.info(`build: fetch round ${n}: no usable ${SCAFFOLD_PICK} came (none in the home chests but worn ones): making one (${billSteps(b).join('; ') || 'nothing to do'})`);
    if (f.cancelled) return 'cancelled';
    this.fetching = f;
    f.asked = [SCAFFOLD_PICK];
    const s = await this.fetchLoop(run.ctx.line, f, () => this.billFor(need));
    if (this.fetching === f) this.fetching = undefined;
    if (s === 'cancelled' || run.cancelled || f.cancelled) return 'cancelled';
    if (this.freshPick()) {
      this.h.log.info(`build: fetch round ${n}: made a ${SCAFFOLD_PICK} for the scaffold blocks`);
      return true;
    }
    return s ?? 'the craft brought none';
  }

  /** Track B26: the scaffold tool cannot be had: said plainly, once a job, with how the scaffold blocks are dug instead. */
  private sayNoTool(label: string, why: string): void {
    const run = this.jobRun;
    if (run?.toolPlain) return;
    if (run) run.toolPlain = true;
    const made = why.startsWith('cannot make one') ? why : `making one stopped (${why})`;
    const line = `build ${label}: no ${SCAFFOLD_PICK} for the scaffold: none usable at home, ${made}; digging it with a Mending tool while one lasts, else by hand. Put a ${SCAFFOLD_PICK} in a home chest`;
    this.h.log.info(`build: ${line}`);
    for (const l of this.fit('fetch', `build ${label}: the scaffold tool`, [line])) this.h.say(l, BUILD_ALERT);
  }

  /**
   * Track B15 (decision 0144): why a round for room left too little (UNBOX_MIN free slots take one stack out of a box):
   * the home chests full, else nothing more to park (what is carried is the kit and the stretch ahead).
   */
  private noRoomWhy(items: readonly string[], free: number): string {
    const boxed = items.map((it) => `${this.h.boxed?.(it) ?? 0} ${it}`).join(', ');
    return `my inventory is full (${free} free slot${free === 1 ? '' : 's'}, my shulker boxes full, they hold ${boxed}) and ${this.roomHome()}: ${UNBOX_MIN} free slots take a stack out of a box (give me an empty shulker box, or room in a chest at home)`;
  }

  /**
   * Track B25: a fetch round about to start after LOOP_ROUNDS rounds in a row that each left the build placing nothing
   * before it asked again: why the build stops (undefined: the round goes on). `count`: the cells done now.
   */
  private roundLoop(run: JobRun, count: number, items: readonly string[]): string | undefined {
    const g = (run.loop ??= { count: -1, idle: 0, items: [] });
    if (g.count === count) g.idle++;
    else {
      g.idle = 0;
      g.items = [];
    }
    g.count = count;
    for (const it of items) if (!g.items.includes(it)) g.items.push(it);
    if (g.idle < LOOP_ROUNDS) return undefined;
    return `${LOOP_ROUNDS} fetch rounds in a row and nothing placed after any of them (out of ${g.items.join(', ') || 'room'}): stopped instead of going round again; !build resume tries again`;
  }

  /** Track B15, B25: why no more room was made at home (the chests full, else nothing more to put away). */
  private roomHome(): string {
    return this.h.park && (this.h.parkRoom?.() ?? 0) <= 0 && (this.h.homeChests?.() ?? 0) > 0 ? 'the home chests are full' : 'nothing more to park at home (the kit, the blocks placed next, no box or worn spare tool to put away)';
  }

  /**
   * Track B25: the first kind a round was asked for (the runner is out of it) that is neither carried nor boxed while the
   * home chests hold it loose, with what they hold; undefined when there is none (the round did what it could).
   */
  private emptyRoundKind(asked: readonly string[]): { item: string; home: number } | undefined {
    const home0 = this.h.takeHome && this.h.homeLoose ? this.h.homeLoose() : this.h.bill?.()?.home();
    const home = home0 ? this.lessWorn(home0) : undefined; // (Track B26)
    if (!home) return undefined;
    for (const it of asked) {
      const n = home.get(it) ?? 0;
      if (n > 0 && this.h.inventory.count(it) + (this.h.boxed?.(it) ?? 0) <= 0) return { item: it, home: n };
    }
    return undefined;
  }

  /**
   * Track B25: at home (within HOME_NEAR) a round puts the worn tools that are no use any more into the home chests: at or
   * under the wear limit (the digger takes them for an empty hand), no Mending, a kind of which a usable one is carried or
   * none is needed (skills/build/room.ts wornTools). On the Realm a map art carried 9 stone pickaxes, two worn to 0 and 10
   * uses, beside 1 or 2 free slots. What it put away, or undefined.
   */
  private async parkWornTools(why: string, cancelled: () => boolean): Promise<string | undefined> {
    const worn = this.h.worn;
    if (!worn || !this.h.parkSlots || (this.h.parkRoom?.() ?? 0) <= 0) return undefined;
    const h = this.h.home?.();
    const me = this.h.position();
    if (!h || !me || Math.hypot(me.x - (h.x + 0.5), me.y - h.y, me.z - (h.z + 0.5)) > HOME_NEAR + 2) return undefined;
    const slots = this.h.slots?.() ?? [];
    const pick = wornTools(slots, worn);
    if (!pick.length) return undefined;
    const names = pick.map((i) => slots[i]?.name ?? '?');
    const free0 = freeSlotsOf(slots);
    const p = await this.h.parkSlots(pick, cancelled);
    const n = Object.values(p.parked).reduce((a, b) => a + b, 0);
    if (n <= 0) return undefined;
    this.noteWornHome(Object.entries(p.parked).flatMap(([k, c]) => Array<string>(c).fill(k))); // Track B26
    const line = `build: ${why}: put ${n} worn ${[...new Set(names)].join(', ')} (no use left, no Mending) into the chests at home (${free0} -> ${freeSlotsOf(this.h.slots?.() ?? [])} free slots)`;
    this.h.log.info(line);
    return line;
  }

  /** Track B3: the progress kept in memory (no file: --no-config), the last build's. */
  private progress: BuildProgress | undefined;

  /** decision 0154 addendum: the last build ended by a death (a resume waits for the bot to be home: resumeAway). */
  private diedOut = false;

  /**
   * decision 0154 addendum: why a resume after a death does not start yet: the bot farther than RESUME_HOME_MAX from home
   * (a respawn it could not fly home from; tasks/registry.ts says why). Undefined: it may start.
   */
  private resumeAway(label: string): string | undefined {
    if (!this.diedOut) return undefined;
    const h = this.h.home?.();
    const me = this.h.position();
    if (!h || !me) return undefined;
    const far = Math.hypot(me.x - (h.x + 0.5), me.z - (h.z + 0.5));
    if (far <= RESUME_HOME_MAX) return undefined;
    return `build: ${label} waits until I am home: I am ${Math.round(far)} blocks from home after the death (more than ${RESUME_HOME_MAX}); !home go or bring me back, then !build resume`;
  }

  /** `!build resume`: the last build goes on where it stopped (its cells checked against the world first). */
  resume(line: ChatLine | undefined, reply: (m: string) => void): void {
    if (this.fetching || this.jobRun || (this.proc && !this.proc.done)) return reply('build: a build is running (!build stop ends it)');
    // Track B4: a recovery of boxes after a stop gives way (running or still waiting): the resumed job picks them up first (boxesFirst)
    this.boxGen++;
    if (this.boxProc && !this.boxProc.done) this.h.processes.stop(this.boxProc, 'stopped');
    const file = this.h.progressFile?.();
    const d = file ? loadProgress(file, (m) => this.h.log.warn(m)) : this.progress?.data;
    if (!d) return reply('build: nothing to resume');
    const away = this.resumeAway(d.label); // decision 0154 addendum
    if (away) return reply(away);
    // Track RF33: the build is in the dimension it began in (its cells and scaffold are someone else's here)
    const dimNow = this.h.bill?.()?.dimension?.();
    if (d.dim !== undefined && dimNow !== undefined && dimNow !== d.dim) return reply(`build: ${d.label} is in the ${dimensionName(d.dim).replace('the_end', 'End')}: !build resume there`);
    this.diedOut = false;
    // Track B13 (decision 0138): a build that ended `done` with cells left (skipped: out of reach from where the bot
    // stood, a block in the way) goes on: its skips are tried again
    // (Track B33: the cells it left holding another block are no cells left)
    const isDone = d.state === 'done' && d.count + (d.held ?? 0) >= d.total;
    // decision 0170: a design's or a preset's part (its dig out, its site work, its structure: one build each)
    const head = (d.args[0] ?? '').toLowerCase();
    const partOf = head === 'design' ? { args: ['design', (d.args[1] ?? '').toLowerCase()], flags: d.args.slice(3), part: (d.args[2] ?? '').toLowerCase() } : head === 'preset' ? { args: d.args.slice(0, 6), flags: d.args.slice(7), part: (d.args[6] ?? '').toLowerCase() } : undefined;
    // Track RF56: a design's or a preset's dig out that is done goes on with the next part not done (the build of the
    // design picks it: its site work, then its structure). On the Realm the dig out of a moved house was done, its site
    // work's fetch stopped before that part's progress began, and `!build resume` said `[dig out] is done (nothing to
    // resume)`.
    if (isDone && partOf && d.kind === 'clear') {
      const who = line ?? lineOf(d.owner);
      if (!who) return reply(`build: cannot resume ${d.label}: no owner to run it as`);
      void this.run(who, [...partOf.args, ...partOf.flags], reply);
      return;
    }
    // Track B22 (decision 0160): a done map art is resumed for its pixel check (each column's top against the file);
    // Track B33 (decision 0160 addendum 4): a done place build is read (below), a clear or a replace is done
    if (isDone && (d.kind === 'clear' || d.kind === 'replace')) return reply(`build: ${d.label} is done (nothing to resume)`);
    let loaded: (Structure & { file?: string }) | undefined;
    // (Track B30: the progress first: a valley art's supports are the ones it kept)
    let progress: BuildProgress;
    try {
      progress = file ? new BuildProgress(file, d, { warn: (m) => this.h.log.warn(m), ...(this.h.now ? { now: () => this.h.now!() } : {}) }) : this.progress!;
    } catch (e) {
      return reply(`build: cannot resume ${d.label}: ${e instanceof Error ? e.message : String(e)}`);
    }
    let found: number | undefined;
    const parsed = parseSpec(d.args, {
      feet: d.feet,
      load: (n) => {
        loaded = this.h.load(n);
        return loaded;
      },
      ...this.mapContext(false), // Track B8: the supports of a valley map art against the world as it is now
      design: (n) => this.designDigs(n), // decision 0170
      preset: (n, at, rot) => this.presetDigs(n, at, rot),
      // Track B30 (decision 0160 addendum): the supports it started with (a progress from before: found once, then kept)
      supports: (art, compute) => {
        const kept = progress.supportCells();
        const out = resumeSupports(art, kept, compute, () => progress.cells(), (c) => progress.has(c));
        if (!kept) {
          found = out.length;
          progress.setSupports(out);
        }
        return out;
      },
    });
    // decision 0170: a design's or a preset's part with nothing left goes on with the next part
    if (!parsed.ok && partOf && /digs nothing$|has no site work left$/.test(parsed.error)) {
      const who = line ?? lineOf(d.owner);
      if (!who) return reply(`build: cannot resume ${d.label}: no owner to run it as`);
      void this.run(who, [...partOf.args, ...partOf.flags], reply);
      return;
    }
    if (!parsed.ok) return reply(`build: cannot resume ${d.label}: ${parsed.error}`);
    if (d.file && loaded && structureHash(loaded) !== d.file.sha256) return reply(`build: cannot resume ${d.label}: ${d.file.name} changed since it started`);
    const by = line ?? lineOf(d.owner);
    if (!by) return reply(`build: cannot resume ${d.label}: no owner to run it as`);
    if (partOf && parsed.ok) {
      const again = head === 'design' ? (): PlacedParts | undefined => {
        const x = this.h.design?.(partOf.args[1]!);
        return x ? this.designPlaced(x, partOf.flags) : undefined;
      } : (): PlacedParts | undefined => {
        const x = this.h.preset?.(partOf.args[1]!);
        const r = Number(partOf.args[5]) as Rotation;
        return x ? this.presetPlaced(x, { x: Number(partOf.args[2]), y: Number(partOf.args[3]), z: Number(partOf.args[4]) }, r, partOf.flags) : undefined;
      };
      this.designNext = { label: parsed.spec.label, part: partOf.part === 'site' ? 'site' : 'dig', placed: again, command: `build ${[...partOf.args, ...partOf.flags].join(' ')}`, line: by };
    }
    if (found !== undefined) this.h.log.info(`build: ${d.label}: ${found} supports kept from now on (the progress had none kept: the ones it marks done and those under art blocks not placed yet)`);
    this.progress = progress;
    // Track B4: the boxes the run before left out are the Supply's to pick up (first: JobDeps.boxesFirst), then watched
    const bx = this.h.boxes?.();
    const boxCells = progress.boxCells();
    const nBoxes = boxCells.standing.length + boxCells.left.length;
    if (bx && nBoxes) bx.adopt(boxCells);
    this.watchBoxes(progress);
    const { survey, left, leftovers } = BuildJob.survey(parsed.spec, this.h.world, progress);
    // Track B30: the build's own count of cells (a total that held cells no longer in it said `118934 of 118730 done`)
    if (survey.cells !== undefined) progress.setTotal(survey.cells);
    const total = survey.cells ?? d.total;
    // Track B33 (decision 0160 addendum 4): a done build is read before it is said done: the survey read every cell it
    // marks done and every other cell of the build; with all of them known and nothing gone it is done (the cells left
    // holding another block said), else it goes on like any resume, its end check reading every cell again. Before, a
    // done file build answered `is done (nothing to resume)` unread, over 5 cells gone and 3 of another block.
    if (isDone && !parsed.spec.map && !survey.air && !survey.low && !survey.other && !survey.unknown && !survey.stale && survey.done + (survey.held ?? 0) >= total) {
      progress.setHeld(survey.held ?? 0);
      progress.flush();
      const ex = survey.examples.filter((e) => e.kind === 'held').map((e) => ({ pos: e.pos, name: e.name }));
      const held = survey.held ? `; ${heldLine(ex, { n: survey.held })}` : '';
      return reply(`build: ${d.label} is done (nothing to resume): its ${total} cells read, ${survey.done} in place${held}`);
    }
    const changed = survey.air + survey.other + (survey.low ?? 0);
    const verb = parsed.spec.kind === 'clear' ? 'dug' : parsed.spec.kind === 'replace' ? 'replaced' : 'placed';
    // Track B19 (decision 0148): each count with its own examples (the other block's list named an air cell placed again)
    const what = changed ? `; ${changed} changed since${resumeChanges(survey, parsed.spec.kind === 'clear' ? 'left' : `${verb} again`)}` : '';
    // (Track B22: those the build hides stay when its keep rule holds: the job leaves them)
    const hidden = survey.leftovers ? hiddenLeftovers(parsed.spec, leftovers, this.h.keepMode?.() ?? 'off') : 0;
    const dug = survey.leftovers - hidden;
    const scaff = survey.leftovers ? `; ${survey.leftovers} scaffold block${survey.leftovers === 1 ? '' : 's'} left from before (${hidden ? `${dug ? `${dug} dug first, ` : ''}${hidden} hidden under the build: left` : 'dug first'})` : '';
    const boxes = bx && nBoxes ? `; ${nBoxes} shulker box${nBoxes === 1 ? '' : 'es'} left out (picked up first)` : '';
    // (Track B15: cells whose chunk is not loaded yet are kept done, not read as air)
    // (Track B30: and read by the end check before the build says done)
    const unseen = survey.unknown ? `; ${survey.unknown} not loaded yet (kept done; read before the end)` : '';
    const stale = survey.stale ? `; ${survey.stale} marked done that are no cell of the build now (dropped)` : '';
    // (Track B31: a map art built before: its pixels of a block the game changes, built again as one of the same colour)
    const rt = remadeText(survey.remadeBy);
    const remade = rt ? `; ${rt}` : '';
    // (Track B33: the cells not marked that hold another block, left as they are)
    const heldEx = survey.examples.filter((e) => e.kind === 'held').map((e) => ({ pos: e.pos, name: e.name }));
    const held = survey.held ? `; ${heldLine(heldEx, { n: survey.held })}` : '';
    const again = isDone ? `; done before: every cell is read again${parsed.spec.map ? ' and its map pixels checked' : ''}` : '';
    for (const l of this.fit('resume', `resuming build ${d.label}`, [`resuming build ${d.label}: ${survey.done} of ${total} done${what}${held}${stale}${remade}${scaff}${boxes}${unseen}${again}`])) reply(l);
    this.lastUnknown = parsed.unknown ?? [];
    const ctx: StartCtx = { line: by, args: [...d.args], feet: d.feet, fetch: d.fetch, ...(d.file ? { file: d.file } : {}), ...(parsed.skipMissing ? { skipMissing: true } : {}) };
    // Track B6: held from here (a rescan before a cannot may wait) until the job's own hold has it
    this.acquire();
    // Track B26: the status says the resume and its step until the job runs (it said `idle` through a trip home)
    const st = { label: d.label, resumed: true, step: 'planning the sections', t0: this.now(), stepAt: this.now() };
    this.starting = st;
    void this.startJob(ctx, parsed.spec, reply, { survey, left, leftovers, progress })
      .catch((e: unknown) => reply(`build: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        if (this.starting === st) this.starting = undefined;
        this.release();
      });
  }

  /** Track B3: a build that was running when the bot went away (the file says `running`): resumed, said in the chat. */
  autoResume(): void {
    if (this.fetching || this.jobRun || (this.proc && !this.proc.done)) return;
    const file = this.h.progressFile?.();
    const d = loadProgress(file, (m) => this.h.log.warn(m));
    if (d?.state !== 'running') return;
    // not across the world unattended (a respawn at the world spawn, a server that kept no position): !build resume walks
    const at = this.h.position();
    const far = at ? Math.max(0, d.box.min.x - at.x, at.x - d.box.max.x, d.box.min.z - at.z, at.z - d.box.max.z) : Infinity;
    if (far > AUTO_RESUME_NEAR) {
      const why = `build: ${d.label} was running when I went away, but it is ${Number.isFinite(far) ? `${Math.round(far)} blocks` : 'too far'} away: !build resume goes on`;
      this.h.log.info(why);
      this.h.say(why, BUILD_ALERT);
      return;
    }
    this.h.log.info(`build: ${d.label} was running when I went away: resuming it`);
    try {
      this.resume(undefined, (m) => this.h.say(m));
    } catch (e) {
      this.h.log.warn(`build: resume: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Track B3: the task stopped (a restart or a quit): what runs now ends `running` in the progress. */
  private disposed = false;

  dispose(): void {
    this.disposed = true;
    if (this.fetching) this.fetching.cancelled = true;
    // Track B3: a build running when the task stops (a restart) stays `running`: it goes on when the bot is back
    if (this.jobRun) this.jobRun.reason = 'dispose';
    this.progress?.flush();
  }
}

/**
 * Track B19 (decision 0148): the resume's changed cells, each count with its examples: `, 2 air again (placed again): x y
 * z air, 1 another block (left): x y z stone`. An example with no kind (a survey made before) goes with `another block`.
 */
export function resumeChanges(survey: Survey, again: string): string {
  // (Track RF7: a count with more cells than its examples says how many more: `5 air again (...): a, b, c, +2 more`)
  const ex = (kind: 'air' | 'low' | 'other'): string => {
    const l = survey.examples.filter((e) => (e.kind ?? 'other') === kind).map((e) => `${e.pos.x} ${e.pos.y} ${e.pos.z} ${e.name}`);
    return l.length ? `: ${moreList(l, survey[kind] ?? l.length)}` : '';
  };
  const parts: string[] = [];
  if (survey.air) parts.push(`${survey.air} air again (${again})${ex('air')}`);
  if (survey.low) parts.push(`${survey.low} with fewer layers (topped up)${ex('low')}`);
  if (survey.other) parts.push(`${survey.other} another block (left as ${survey.other === 1 ? 'it is' : 'they are'})${ex('other')}`);
  return parts.map((x) => `, ${x}`).join('');
}

/** Every controller by task (tests). */
const controllers = new WeakMap<object, BuildController>();

export function buildControllerOf(task: object): BuildController | undefined {
  return controllers.get(task);
}

export interface BuildExtra {
  /** CLI / test values (`builds` folder, `designs` folder, `no-config`, `config`). */
  values?: Readonly<Record<string, unknown>>;
  logger?: Logger;
  /** Track B33: the shared containers (the inventory screen of the creative takes); without them no creative take. */
  containers?: ScreenContainers;
}

/**
 * Track B9 (decision 0134): a kind of the bot's own kit, never parked by a build's fetch: anything that does not stack
 * (tools, weapons, armour, the elytra, buckets, a totem) but a shulker box, food, rockets. Track B10: arrows too (a
 * Realm round parked the bow's arrows). Track RF56: and whatever the unload keeps (unloader.ts keptItem): the ender chest,
 * which stacks (two Realm builds of two parked the one the bot carries into a home chest), a totem.
 */
export function kitItem(name: string): boolean {
  return (maxStackOf(name) === 1 && !isShulkerBox(name)) || name in FOODS || name === 'firework_rocket' || /^(spectral_)?arrow$/.test(name) || keptItem(name);
}

/** Track B16: the food a kit keeps of its best kind before the other kinds are spare (two and a half bars of hunger). */
export const KIT_FOOD_KEEP = 50;

/**
 * Track B16 (decision 0145): kit kinds a build's round may park when it parks (bill.ts FetchNow.kitSpare): the food of
 * every kind but the one with the most nutrition carried, once that one alone holds KIT_FOOD_KEEP. On the Realm kit 5
 * food kinds held 5 slots, and the round for room parked the gunpowder only. (Tools and weapons stay: an item with
 * durability is the kit for good, decision 0143.)
 */
export function kitSpare(slots: readonly (ItemStack | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  const items = slots.slice(0, 36).filter((s): s is ItemStack => !!s && s.count > 0);
  const food = new Map<string, number>();
  for (const s of items) {
    const f = FOODS[s.name];
    if (f) food.set(s.name, (food.get(s.name) ?? 0) + s.count * f.nutrition);
  }
  const best = [...food].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (best && best[1] >= KIT_FOOD_KEEP) for (const k of food.keys()) if (k !== best[0]) out.add(k);
  return out;
}

/**
 * Track B12 follow-up (decision 0137): the builder's own pickups (the drops of a dug column or a wrong block) take
 * whatever lies within their radius, mob loot of the fight reflex too; this filter leaves the junk where it lies, by
 * the same rule as the collect after a fight. `protect` keeps the running build's own items (its bill) whatever they are;
 * `bowGear` (`mobBow` on, Track BK2) the bow's arrows up to ARROW_KEEP whatever the home chests hold, as that collect.
 */
export function buildPickupFilter(inventory: { slots: readonly (ItemStack | null | undefined)[]; window?(id: number): { slots: readonly (ItemStack | null | undefined)[] } | undefined }, opts: Pick<JunkOptions, 'junk' | 'keepMobGear' | 'protect' | 'stored' | 'boxed' | 'bowGear'>): (item: ItemStack) => boolean {
  const items: JunkItem[] = inventory.slots.slice(0, 36).flatMap((x, i) => (x && x.count > 0 && !isShulkerBox(x.name) ? [{ slot: i, name: x.name, count: x.count, damage: x.damage, enchants: x.enchants }] : []));
  const worn = (inventory.window?.(WINDOW_ARMOR)?.slots ?? []).flatMap((x) => (x ? [x.name] : []));
  const owned = ownedGearSlots(inventory); // Track RF36: the bot's own gear is what it has, never judged itself
  return (item) => !junkPickup(item, items, { ...opts, worn, ...(owned.size ? { keep: owned } : {}) });
}

/** Track B2: what the home chests hold by item (loose and in shulker boxes), from the chest memory. */
export function homeCounts(task: object): Map<string, number> {
  const out = new Map<string, number>();
  const records = homeControlOf(task)?.logistics.records() ?? [];
  for (const r of sourceRecords(records)) {
    for (const [k, v] of Object.entries(r.contents)) out.set(k, (out.get(k) ?? 0) + v);
    for (const [k, v] of Object.entries(r.inBoxes ?? {})) out.set(k, (out.get(k) ?? 0) + v);
  }
  return out;
}

/**
 * Register `!build` on the afk task (tasks/registry.ts, one line). Without walking it answers
 * `build needs a task that can walk`.
 */
export function registerBuildCommands(d: CommandDeps, extra: BuildExtra = {}): BuildController | undefined {
  const { processes, mobility: mob, skills } = d;
  if (!processes || !mob || !skills) {
    d.chat.register({ name: 'build', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('build')) });
    return undefined;
  }
  const log = extra.logger ?? d.log;
  const world = mob.world;
  const mover = settingsMover(skills, d.settings);
  // Track B33: the takes from the creative inventory (a request range of their own, the shared inventory screen)
  const creativeTaker = extra.containers
    ? new CreativeTaker({
        catalogue: world.creative,
        itemName: (id) => world.registry.itemName(id),
        inventory: world.inventory,
        requests: new StackRequests({ source: d.conn, containers: extra.containers, loop: mob.loop, runtimeId: () => world.self.runtimeId, ...sureInventory(world.inventory), firstId: CREATIVE_FIRST_ID }),
        stackOf: (it) => maxStackOf(it),
        log: (l) => log.info(`build: ${l}`),
      })
    : undefined;
  const dirs = buildDirs(extra.values ?? {});
  const designsAt = designDir(extra.values ?? {}); // decision 0170: the designs `!design` saved
  // Track F23 (decision 0143): the kit is never a material: the kept slots (skills/build/kept.ts), read again when the
  // inventory changes or the named fireworks box slot does
  let keptCache: { key: string; list: KeptSlot[]; set: Set<number> } | undefined;
  const offKept = typeof world.inventory.onChange === 'function' ? world.inventory.onChange(() => (keptCache = undefined)) : undefined;
  // Track B16 (decision 0145): the connection's closes (a build's session), the inventory's generation at the last one
  // (the stacks after it are the server's again once it grows), the last spawn
  const conn = { closes: 0, genAtClose: -1, spawnAt: 0 };
  const offClose = typeof d.conn.onClose === 'function'
    ? d.conn.onClose(() => {
        conn.closes++;
        conn.genAtClose = world.inventory.contentGeneration;
        conn.spawnAt = 0;
      })
    : undefined;
  const offSpawnB16 = typeof d.conn.onSpawn === 'function' ? d.conn.onSpawn(() => (conn.spawnAt = Date.now())) : undefined;
  const keptNow = (): { list: KeptSlot[]; set: Set<number> } => {
    const o = { keepName: keepBoxNameOf(d.task), flightBoxSlot: flightKitMemoryOf(d.task).namedBoxSlot };
    const key = `${o.keepName ?? ''}|${o.flightBoxSlot ?? ''}`;
    if (keptCache?.key !== key) {
      // (Track B21, decision 0154: a scaffold pickaxe over the wear limit is no kept tool, so a round counts it as had:
      // kept like every tool, a round for it took 4 from home and still asked to craft 2 (`cannot craft 2 stone_pickaxe
      // yet`), and the job went on without one for good)
      const list = keptSlots(world.inventory, o).filter((k) => !freshTool(world.inventory.slots[k.slot], SCAFFOLD_PICK));
      keptCache = { key, list, set: keptSet(list) };
    }
    return keptCache;
  };
  const buildInventory = keptCounts(world.inventory, () => keptNow().set);
  const skipKept = (slot: number): boolean => keptNow().set.has(slot);
  // Track B22 (decision 0160): the water descent off a column top (descent.ts waterDrop): the fall guard clutches the drop
  const falls = skills.falls;
  const bucketSlot = (): number => world.inventory.slots.findIndex((s, i) => i < 36 && s?.name === 'water_bucket' && s.count > 0);
  const waterReady = (): boolean => bucketSlot() >= 0 && d.settings.get('clutch') && waterWorks(world.self.dimension ?? 0);
  const canWaterDrop = (): string | undefined => {
    if (!falls) return 'no fall guard';
    if (!d.settings.get('clutch')) return 'clutch is off';
    if (!waterWorks(world.self.dimension ?? 0)) return 'water evaporates here';
    if (bucketSlot() < 0) return 'no water bucket';
    if (world.self.health < WATER_DROP_HEALTH) return `health ${world.self.health} (under ${WATER_DROP_HEALTH})`;
    if (skills.hostileNear(16)) return 'a hostile near';
    const home = falls.protect();
    const me = mob.position();
    if (home && me && Math.hypot(me.x - home.x, me.y - home.y, me.z - home.z) <= home.r + 2) return 'inside the base';
    return undefined;
  };
  const dropWater = async (land: Cell, cancelled: () => boolean) => {
    // Track B28 (decision 0169 addendum 2): the server's corrections while the body drops (no end on a stand it denies)
    let fix: { y: number; onGround: boolean; count: number } | undefined;
    const offFix = mob.loop.onEvent((e) => {
      if (e.kind === 'correction') fix = { y: e.server.y, onGround: e.onGround, count: e.count };
    });
    try {
      return await waterDrop(
      {
        position: () => mob.position(),
        onGround: () => mob.loop.state.onGround,
        inWater: () => mob.loop.state.inWater === true,
        waitTicks: (n) => mob.loop.waitTicks(n),
        move: (c) => mob.loop.setCommand(c),
        bucketReady: async () => {
          const i = bucketSlot();
          if (i < 0) return 'no water bucket';
          if (i >= 9 && (await survivalKitOf(d.task)?.hotbar(i)) === undefined) return 'the water bucket did not go into the hotbar';
          return falls.bucketSlot() >= 0 ? true : 'no water bucket in the hotbar';
        },
        want: (on, from) => {
          falls.wanted = on ? () => true : () => false;
          falls.wantedFrom = on && from !== undefined ? () => from : () => undefined; // (Track B28)
        },
        fix: () => fix,
        clutching: () => falls.busy,
        health: () => world.self.health,
        log,
      },
      land,
      cancelled,
      );
    } finally {
      offFix();
    }
  };
  const pickupsMissed = new Map<bigint, Vec3>(); // Track RF32: the drops the build's pickups gave up on (collect.ts missed)
  const runnerDeps: RunnerDeps = {
    dimension: () => world.self.dimension, // Track RF33: no scaffold of its own dug in another dimension
    blockAt: (p) => world.blockAt(p),
    blockUpdates: (fn) => world.onBlockUpdate((p, before, after) => fn(p, before, after)), // Track B32: a climb's blocks
    position: () => mob.position(),
    onGround: () => mob.loop.state.onGround,
    goto: (g, o) => mover.goto(g, o),
    place: (p, o) => skills.place(p, { ...o, skipSlot: skipKept }), // Track F23: never from a kept slot
    // Track B21: the kept tool's slot; Track DR2: a dig held on a ladder at the off-ground speed
    dig: (p, o) => skills.dig(p, o?.tool !== undefined || o?.offGround ? { ...(o.tool !== undefined ? { tool: o.tool } : {}), ...(o.offGround ? { conditions: { offGround: true } } : {}) } : undefined),
    eating: () => survivalKitOf(d.task)?.eater.busy === true, // Track DR2: a descend dig timed out by a bite
    // Track RF34: out of a pit, the walks' failures round the build forgotten (its cells are tried again)
    outOfWalks: (box, why) => skills.offWalks.mark(box, why), // Track RF34: the pickups leave a clear's pit alone
    forgetWalks: (box) => skills.nav.blacklist.forgetIn((p) => p.x >= box.min.x && p.x <= box.max.x && p.y >= box.min.y && p.y <= box.max.y && p.z >= box.min.z && p.z <= box.max.z),
    // Track B43: a shaft 1 wide's ladders crafted from the sticks carried (a table carried or standing near)
    craft: async (item, n, cancelled) => {
      const cc = craftControlOf(d.task);
      if (!cc) return 0;
      const r = await cc.crafter.craft(item, n, cancelled);
      log.info(`build: ${craftLine(r)}`);
      return r.crafted;
    },
    // Track B12 follow-up: junk lying with the drops stays on the ground (the build's own items are kept)
    // (Track RF5: judged against the home chests and the carried boxes too, as the unload judges it)
    // Track RF32: the pickups never dig a way (a clear's kept stair was dug for one); one given up stays given up (`missed`)
    collect: (r, t) => skills.collect(r, t, { digWay: false, missed: pickupsMissed, filter: buildPickupFilter(world.inventory, { junk: survivalKitOf(d.task)?.settings().junk ?? DEFAULT_JUNK, keepMobGear: d.settings.get('keepMobGear'), bowGear: d.settings.get('mobBow'), protect: buildKeepsOf(d.task), ...homeControlOf(d.task)?.logistics.junkHave() }) }),
    // Track B26: the drops that fell out of the pickup's reach, round where they lie, and how many lie round a cell now
    collectAt: (origin, r, t) => skills.collect(r, t, { origin, digWay: false, missed: pickupsMissed, filter: buildPickupFilter(world.inventory, { junk: survivalKitOf(d.task)?.settings().junk ?? DEFAULT_JUNK, keepMobGear: d.settings.get('keepMobGear'), bowGear: d.settings.get('mobBow'), protect: buildKeepsOf(d.task), ...homeControlOf(d.task)?.logistics.junkHave() }) }),
    dropsNear: (c, r) => {
      let n = 0;
      for (const e of world.entities.values()) if (e.type === 'minecraft:item' && Math.hypot(e.pos.x - (c.x + 0.5), e.pos.z - (c.z + 0.5)) <= r && Math.abs(e.pos.y - c.y) <= 3) n += e.item?.count ?? 1;
      return n;
    },
    waitTicks: (n) => mob.loop.waitTicks(n),
    inventory: buildInventory, // Track F23: the kept slots never count
    reserve: () => ({ throwawayMin: d.settings.get('throwawayMin') }),
    cancel: () => skills.cancel(),
    get supply() {
      return supplyOf(d.task); // Track BJ: registered by commands-home (Track B4: with takeMany, stowMany, contents, freeSlots)
    },
    tap: (p, view) => skills.tapBlock(p, view), // Track B1
    // Track B14 (decision 0140): the empty bucket on a water source (the farm's clicker), and a trip to the nearest
    // still water of the world while no source of the build comes back
    useOn: (p, item) => farmerOf(d.chat)?.clicker.useOn(p, item) ?? Promise.resolve({ ok: false, reason: 'no clicker' }),
    fetchWater: (cancelled, skip) =>
      fillAtWorldWater(
        {
          blockAt: (p) => world.blockAt(p),
          find: (pred, o) => world.find(pred, o),
          position: () => mob.position(),
          goto: (g, o) => mover.goto(g, o),
          useOn: (p, item) => farmerOf(d.chat)?.clicker.useOn(p, item) ?? Promise.resolve({ ok: false, reason: 'no clicker' }),
          count: (item) => world.inventory.count(item),
          waitTicks: (n) => mob.loop.waitTicks(n),
          log,
        },
        cancelled,
        skip,
      ),
    placeMany: (cells, o) => skills.placeMany(cells, { ...o, skipSlot: skipKept }), // Track B3; Track F23: never from a kept slot
    burst: () => d.settings.get('buildBurst'),
    // Track B3: a tool the kit keeps from wearing out (a few uses left) does not count, as for the digger
    harvests: (block) => canHarvestWith(usableSlots(world.inventory.slots, survivalKitOf(d.task)?.toolOk ?? (() => true)), block),
    // Track B21 (decision 0154): a hotbar tool only its Mending reserve keeps back digs the scaffold blocks when no
    // other can be got (down to the hard wear limit), never the hand
    keptTool: (block) => {
      const s = survivalKitOf(d.task)?.settings();
      return s ? keptForMending(world.inventory.slots, block, s.toolWearLimit, s.mendAt) : undefined;
    },
    waterDrop: dropWater, // Track B22
    canWaterDrop,
    // Track B28 (decision 0169): the body's keys on a walkway (whole keys, the sneak held: walkway.ts)
    walkMove: { position: () => mob.position(), onGround: () => mob.loop.state.onGround, waitTicks: (n) => mob.loop.waitTicks(n), move: (c) => mob.loop.setCommand(c), log },
    bucketUp: async () => {
      const i = bucketSlot();
      if (i >= 9 && waterReady()) await survivalKitOf(d.task)?.hotbar(i);
    },
    // Track B28 (decision 0169 addendum 3): on a walkway any fall is the clutch's (a knock off it)
    clutchWanted: (on) => {
      falls.wanted = on ? () => true : () => false;
      falls.wantedFrom = () => undefined;
    },
    // Track B26: onto the middle of the column, sneaking (on a column top a step past its edge is a fall)
    centre: async (cell) => {
      const within = (p: { x: number; z: number } | undefined, m: number): boolean => !!p && Math.abs(cell.x + 0.5 - p.x) <= m && Math.abs(cell.z + 0.5 - p.z) <= m;
      for (let i = 0; i < CENTRE_TICKS && !within(mob.position(), CENTRE_OK / 2); i++) {
        const p = mob.position();
        if (!p) break;
        const ax = cell.x + 0.5 - p.x;
        const az = cell.z + 0.5 - p.z;
        mob.loop.setCommand({ yaw: (Math.atan2(-ax, az) * 180) / Math.PI, pitch: 0, forward: 1, strafe: 0, sprint: false, jump: false, sneak: true });
        await mob.loop.waitTicks(1);
      }
      mob.loop.setCommand({ forward: 0, strafe: 0, sprint: false, jump: false, sneak: false });
      await mob.loop.waitTicks(2);
      return within(mob.position(), CENTRE_OK);
    },
    log,
  };
  // Track B3: a large build's sections planned in a worker on a snapshot of their area (the main thread on a failure)
  const reader: BlockReader = { blockAt: (p) => world.blockAt(p) };
  const shapeOf = (name: string, states: Readonly<Record<string, unknown>> | undefined): readonly (readonly number[])[] | undefined => {
    // Track B1: the registry's boxes for a planned block (a slab's top half, a stair), undefined when unknown
    try {
      const id = world.registry.stateIdOf(name, states);
      return id === undefined ? undefined : world.registry.blockInfo(id).boxes;
    } catch {
      return undefined;
    }
  };
  let planner: BuildPlannerClient | undefined;
  const planSection = async (spec: BuildSpec, o: PlanOptions): Promise<Plan> => {
    const area = o.area;
    const box = area ? snapshotBox(area) : undefined;
    if (!area || !box || box.size.x * box.size.y * box.size.z > SNAP_MAX) return planBuildAsync(reader, spec, o);
    const shapes = new Map<string, readonly (readonly number[])[] | undefined>();
    const byKey = new Map(spec.places.map((b) => [`${b.pos.x},${b.pos.y},${b.pos.z}`, b] as const));
    for (const r of resolveBlocks(spec.places).cells) {
      shapes.set(shapeKey(r.placement.name, r.block.states), shapeOf(r.placement.name, r.block.states));
      for (const e of r.placement.extra) {
        const b2 = byKey.get(`${r.block.pos.x + e.offset.x},${r.block.pos.y + e.offset.y},${r.block.pos.z + e.offset.z}`);
        shapes.set(shapeKey(e.name, b2?.states), shapeOf(e.name, b2?.states));
      }
    }
    const skipKeys: string[] = [];
    if (o.skip && spec.box) {
      const b = spec.box;
      for (let y = b.min.y; y <= b.max.y; y++) for (let x = b.min.x; x <= b.max.x; x++) for (let z = b.min.z; z <= b.max.z; z++) if (o.skip({ x, y, z })) skipKeys.push(`${x},${y},${z}`);
    }
    const { shapeOf: _shapes, skip: _skip, ...wire } = o;
    try {
      const snap = snapshotWorld(reader, box);
      planner ??= new BuildPlannerClient({ log });
      return await planner.plan(spec, { ...wire, ...(skipKeys.length ? { skipKeys } : {}) }, snap, [...shapes]);
    } catch (e) {
      log.warn(`build: plan worker: ${e instanceof Error ? e.message : String(e)}; planning on the main thread`);
      return planBuildAsync(reader, spec, o);
    }
  };
  // a runner with a large build's hooks (the supply looked up when it is used, as in runnerDeps)
  const withHooks = (hooks: RunnerHooks): RunnerDeps => {
    const o: RunnerDeps = { ...runnerDeps, ...hooks };
    // Track B29: in a job the reserve is held by the throwaway kinds the build is not short of (surplus under 0)
    const sur = hooks.scaffoldSurplus;
    if (sur) o.reserve = () => reserveWithout(runnerDeps.reserve(), THROWAWAY_BLOCKS.filter((k) => (sur(k) ?? 0) < 0));
    Object.defineProperty(o, 'supply', { get: () => runnerDeps.supply, enumerable: true });
    return o;
  };
  const progressFile = buildProgressFile(extra.values);
  const ground = worldSource(world); // Track B7: `!build file <name> map` without a y
  const c = new BuildController({
    world: { blockAt: (p) => world.blockAt(p) },
    position: () => mob.position(),
    inventory: buildInventory, // Track F23: the kept slots never count
    kept: () => keptNow().list, // Track F23
    slots: () => world.inventory.slots, // Track B2
    boxed: (name) => supplyOf(d.task)?.carried(name) ?? 0, // Track BJ
    // Track B2: the crafter, the smelter and the home logistics register after !build (tasks/registry.ts): looked up per call
    bill: () => {
      const craft = craftControlOf(d.task);
      return {
        ...(craft ? { recipes: craft.recipes, chain: craft.chainOptions() } : {}),
        furnaceNear: () => (smeltControlOf(d.task)?.furnaces().length ?? 0) > 0 || furnacesCarried(world.inventory.slots) > 0,
        home: () => homeCounts(d.task),
        dimension: () => world.self.dimension, // Track B20
        // Track B17: what `!mine snow` would dig (its scan radius round the bot; never in the base, protectRadius)
        snowNear: (skip: (c: Cell) => boolean) => {
          const me = mob.position();
          const area = skills.nav.breakRules().protectedArea;
          const inBase = (p: Cell): boolean => !!area && Math.hypot(p.x + 0.5 - area.x, p.y + 0.5 - area.y, p.z + 0.5 - area.z) <= area.r;
          return !!me && world.find((b, p) => (b.name === 'snow' || b.name === 'snow_layer') && !skip(p) && !inBase(p), { origin: me, radius: SNOW_NEAR, max: 1 }).length > 0;
        },
        // Track B27: the miner's scan round the bot wholly in the base (protectRadius round home): a `!get` there mines
        // nothing (in a base smaller than the scan it reaches past it)
        inBase: () => {
          const me = mob.position();
          const area = skills.nav.breakRules().protectedArea;
          return !!me && !!area && area.r > 0 && Math.hypot(me.x - area.x, me.y - area.y, me.z - area.z) + GET_SCAN <= area.r;
        },
      };
    },
    files: () => listStructures(dirs.filter((d) => d !== PRESETS_DIR)), // the presets: `!design presets` (decision 0170)
    groundTop: (x, z) => groundTop(ground, x, z), // Track B7
    standsAbove: (x, z, y) => standsAbove(ground, x, z, y), // Track B8
    throwawayMin: () => d.settings.get('throwawayMin'),
    scaffold: () => d.settings.get('buildScaffold'),
    shapeOf,
    processes,
    runner: (plan, hooks) => new BuildRunner(plan, hooks ? withHooks(hooks) : runnerDeps),
    dispatch: (line, command) => d.chat.handle({ ...line, body: `${d.chat.prefix}${command}`, message: `${d.chat.prefix}${command}` }),
    load: (name) => loadStructure(name, dirs),
    ...(designsAt ? { design: (name: string) => { const x = loadDesign(designsAt, name); return x ? { ...x, file: designPath(designsAt, name), undo: undoCells(designsAt, x) } : undefined; } } : {}), // decision 0170 (and its addendum: another version's blocks)
    preset: (name: string) => {
      const x = shippedPresets().get(name);
      const f = presetPath(name);
      return x && f ? { ...x, file: f } : undefined;
    },
    say: (m, tag) => d.chat.say(m, tag),
    log,
    // Track B3
    planSection,
    columnMax: () => d.settings.get('buildColumnMax'),
    // Track B22 (decision 0160): the scaffold the build hides stays (buildScaffoldKeep); the way down before a walk
    keepMode: () => d.settings.get('buildScaffoldKeep') as 'map' | 'on' | 'off',
    waterReady,
    walkways: () => d.settings.get('buildWalkways') === true, // Track B28 (decision 0169)
    rise: () => Number(d.settings.get('buildRise')), // Track B35 (decision 0171)
    comeDown: (o) =>
      comeDown(
        {
          blockAt: (p) => world.blockAt(p),
          position: () => mob.position(),
          onGround: () => mob.loop.state.onGround,
          waitTicks: (n) => mob.loop.waitTicks(n),
          goto: (g) => mover.goto(g, { timeoutTicks: 1200, allowBreak: false, allowPlace: false, digWay: false }),
          dig: (p) => skills.dig(p),
          waterDrop: dropWater,
          canWater: canWaterDrop,
          log,
        },
        o,
      ),
    approach: async (p, o = {}) => {
      // Track B6 (decision 0131): a trip farther than flyMin goes the way `!goto` goes (commands-fly.ts wraps pve.walk:
      // flown when autoFly, the kit and the distance allow), aimed off the build; the log says whether it flew and why not
      const me = mob.position();
      const pve = d.pve;
      const why = o.why ?? 'a build trip';
      const far = me ? Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z) : 0;
      if (pve && me && far > d.settings.get('flyMin')) {
        if (!d.settings.get('autoFly')) log.info(`build: trip ${why}: ${Math.round(far)} blocks: walked (no flight: autoFly is off)`);
        else {
          let flew = false;
          const off = processes.onControl((e) => {
            if (e.to === 'fly' || e.to === 'flight') flew = true;
          });
          const goal = o.land ?? p;
          const t0 = Date.now();
          let r: { ok: boolean; reason?: string };
          try {
            r = await pve.walk({ type: 'block', p: goal }, { timeoutTicks: 6000, beside: true }, why.startsWith('to ') ? `walking ${why}` : `walking to ${why}`); // (Track B27: a job's `to section 7 of 72`)
          } finally {
            off();
          }
          const at = mob.position();
          const left = at ? Math.round(Math.hypot(p.x + 0.5 - at.x, p.z + 0.5 - at.z)) : -1;
          const secs = (Date.now() - t0) / 1000;
          const moved = me && at ? Math.hypot(at.x - me.x, at.z - me.z) : 0;
          // (Track B25: with a landing off the build, its own distance and how far it lies from the goal)
          const toLand = me && o.land ? Math.round(Math.hypot(o.land.x + 0.5 - me.x, o.land.z + 0.5 - me.z)) : undefined;
          const landGoal = o.land ? Math.round(Math.hypot(o.land.x - p.x, o.land.z - p.z)) : undefined;
          log.info(`build: trip ${why}: ${Math.round(far)} blocks${toLand !== undefined ? ` (${toLand} to the landing off the build, ${landGoal} from the goal)` : ''}: ${tripHow(flew, moved, secs, flyControlOf(d.task)?.walkWhy?.(t0))} in ${((Date.now() - t0) / 1000).toFixed(0)} s to ${goal.x} ${goal.y} ${goal.z}${o.land ? ' (off the build)' : ''}, ${r.ok ? 'there' : `ended: ${r.reason ?? '?'}`}; ${left} blocks from the goal`);
        }
      }
      // (Track B11: never by the navigator's dig way: the build's own stone, dirt and leaves are terrain to it)
      const g = await mover.goto({ type: 'near', p, r: o.r ?? 4 }, { timeoutTicks: 6000, allowBreak: false, allowPlace: false, digWay: false });
      if (!g.ok) o.failed?.(`${g.reason ?? 'failed'}${g.note ? ` (${g.note})` : ''}`); // (Track RF56: the trip's why for the fetch's stop line)
      return g.ok;
    },
    flyMin: () => d.settings.get('flyMin'), // Track B6
    // Track RF56: the home chests marked unreachable from elsewhere probed again (not forced: the others stay as read)
    // Track RF58: every mark with its cell goes to the scan, which judges them from where its probes start (the bot at
    // home, else home): before, the marks were picked by the body's distance and then judged from home, so the 17 marks
    // made in a closed pocket 4 blocks off were never asked about
    // Track RF59 (Realm check 55): only the marks whose last read holds what the bill lacks, nearest first until the need
    // is met (marksFor), by plans (`probeOnly`: a plan that proves the way clears the mark and the last read stands): on the
    // Realm `!build fill` of 4 glass walked to and read all 17 marked chests (32.4 s) before its first line
    reprobe: async (lacks, first) => {
      const hc = homeControlOf(d.task);
      if (!hc?.logistics.inReach().inReach) return undefined;
      const only = marksFor(hc.logistics.records(), lacks.need, lacks.inputs, mob.position());
      if (!only.length) return undefined;
      first?.(only.length);
      const r = await hc.start({ kind: 'scan', only, probeOnly: true }).result;
      if (r?.kind !== 'scan') return 'the scan stopped';
      return reprobeLine(r.report);
    },
    // Track B6: the home chests read again (forced), only when they are in reach
    rescan: async () => {
      const hc = homeControlOf(d.task);
      if (!hc?.logistics.inReach().inReach) return undefined;
      const r = await hc.start({ kind: 'scan', force: true, retry: true }).result;
      return r?.kind === 'scan' ? `${r.report.read.length} read, ${r.report.failed.length} failed` : 'the scan stopped';
    },
    // Track B16 (decision 0145): the session (closes so far) and back in the world after a drop
    session: () => conn.closes,
    ready: async (ms) => {
      const t0 = Date.now();
      let sig = '';
      let still = 0;
      while (Date.now() - t0 < ms) {
        const me = mob.position();
        const inWorld = d.conn.state === 'spawned' && mob.loop.state.ready && d.task.alive?.() !== false && !!me;
        const inv = world.inventory.contentGeneration > conn.genAtClose;
        const settled = conn.spawnAt > 0 && Date.now() - conn.spawnAt >= READY_SETTLE_MS;
        const near = !!me && [-1, 0, 1].every((dx) => [-1, 0, 1].every((dz) => world.isLoaded((Math.floor(me.x) >> 4) + dx, (Math.floor(me.z) >> 4) + dz)));
        if (inWorld && inv && settled && near) {
          // the inventory still for a second (the contents of the boxes come with the stacks)
          const now = world.inventory.slots.map((s) => (s ? `${s.name}:${s.count}` : '')).join(',');
          if (now !== sig) {
            sig = now;
            still = Date.now();
          } else if (Date.now() - still >= 1000) return true;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      return false;
    },
    progressFile: () => progressFile,
    home: () => {
      const h = d.task.home?.get();
      return h ? { x: Math.floor(h.x), y: Math.floor(h.y), z: Math.floor(h.z) } : undefined;
    },
    // Track B4 (decision 0129): the carried boxes as the build's source and store (the Supply: registered by commands-home)
    boxes: () => {
      const s = supplyOf(d.task);
      if (!s) return undefined;
      const carried = () => world.inventory.slots.slice(0, 36).filter((x) => !!x && x.count > 0 && isShulkerBox(x.name)).length;
      return {
        contents: () => s.contents(),
        room: (notInto) => s.boxRoom(notInto),
        empty: (notInto) => s.emptyBoxes(notInto).length, // Track B13
        carried,
        take: (w, o) => s.takeMany(w, o),
        stow: (k, o) => s.stowMany(k, o),
        outstanding: () => s.outstanding(),
        recover: (c) => s.recover(c),
        watch: (fn) => s.watch(fn),
        adopt: (cells) => s.adopt(cells),
        pickUp: (r, cancelled) => pickUpPasses(() => skills.collect(r, 400, { filter: (i) => isShulkerBox(i.name) }), carried, cancelled),
        // decision 0167
        list: () => s.boxes().map((b) => ({ slot: b.slot, name: b.name, contents: b.contents, used: b.used, named: b.named })),
        unbox: (slot, want, o) => s.unbox(slot, want, o.cancelled, o.avoid),
        onLost: (fn) => s.onLost(fn),
      };
    },
    cancel: () => skills.cancel(),
    // Track B9 (decision 0134): parking in the home chests (the logistics' park job): an empty box only, none owed or named
    park: async (items, cancelled, spareBoxes = 0) => {
      const hc = homeControlOf(d.task);
      if (!hc) return { parked: {}, reason: 'no home logistics' };
      const inv = world.inventory;
      const want = new Set(items);
      const owed = hc.logistics.owedSlots();
      const slots: number[] = [];
      for (let i = 0; i < 36; i++) {
        const s = inv.slots[i];
        if (!s || s.count <= 0 || !want.has(s.name) || owed.has(i)) continue;
        if (isShulkerBox(s.name) && (shulkerSlotsUsed(inv.rawItem?.(0, i)) > 0 || hc.logistics.boxes.namedAt(i))) continue;
        slots.push(i);
      }
      // Track B13 (decision 0138): the spare empty boxes (the Supply's own list: usable, empty, no block of the build),
      // the last slots first
      if (spareBoxes > 0) {
        const spare = (supplyOf(d.task)?.emptyBoxes((n) => c.boxKinds().includes(n)) ?? []).filter((i) => !slots.includes(i) && !owed.has(i));
        slots.push(...spare.sort((a, b) => b - a).slice(0, spareBoxes));
      }
      const r = await hc.logistics.park(cancelled, slots);
      const parked: Record<string, number> = {};
      for (const m of r.moved) parked[m.name] = (parked[m.name] ?? 0) + m.count;
      return { parked, ...(r.reason ? { reason: r.reason } : {}) };
    },
    parkRoom: () => homeControlOf(d.task)?.logistics.parkRoom() ?? 0,
    // decision 0167: these slots as they are (a full box, a worn spare tool), none owed to a chest
    parkSlots: async (slots, cancelled) => {
      const hc = homeControlOf(d.task);
      if (!hc) return { parked: {}, reason: 'no home logistics' };
      const owed = hc.logistics.owedSlots();
      const r = await hc.logistics.park(cancelled, slots.filter((i) => !owed.has(i)));
      const parked: Record<string, number> = {};
      for (const m of r.moved) parked[m.name] = (parked[m.name] ?? 0) + m.count;
      return { parked, ...(r.reason ? { reason: r.reason } : {}) };
    },
    // Track B13 (decision 0138): several kinds' loose stacks out of the home chests in one job
    homeLoose: () => homeControlOf(d.task)?.logistics.looseCounts() ?? new Map<string, number>(),
    // Track B27: the read home containers that hold loose stacks of the items (the take's own choice: bring.ts sourceRecords)
    takeFrom: (items) => {
      const hc = homeControlOf(d.task);
      if (!hc) return [];
      const want = new Set(items.map((i) => i.replace(/^minecraft:/, '')));
      return sourceRecords(hc.logistics.records())
        .filter((r) => !isShulkerBox(r.kind) && Object.entries(r.contents).some(([k, v]) => v > 0 && want.has(k.replace(/^minecraft:/, ''))))
        .map((r) => ({ x: r.x, y: r.y, z: r.z }));
    },
    // Track B27: the chest the park opens first (the same stacks the park hook chooses, but for the boxes)
    parkTo: (items) => {
      const hc = homeControlOf(d.task);
      if (!hc) return undefined;
      const want = new Set(items);
      const stacks: { slot: number; name: string; count: number }[] = [];
      for (let i = 0; i < 36; i++) {
        const s = world.inventory.slots[i];
        if (s && s.count > 0 && want.has(s.name)) stacks.push({ slot: i, name: s.name, count: s.count });
      }
      return parkFirst(stacks, hc.logistics.records(), mob.position());
    },
    takeHome: async (want, cancelled, keepFree) => {
      const hc = homeControlOf(d.task);
      if (!hc) return { taken: {}, chests: 0, reason: 'no home logistics' };
      const r = await hc.logistics.takeLoose(cancelled, want, { keepFree });
      return { taken: r.taken, chests: r.chests, ...(r.reason ? { reason: r.reason } : {}) };
    },
    homeChests: () => homeControlOf(d.task)?.logistics.parkChests() ?? 0, // Track B10
    // Track B21 (decision 0154): the food carried, loose and boxed, against foodStock (a far build's rounds keep it)
    food: () => {
      const stock = d.settings.get('foodStock');
      let points = 0;
      for (const s of world.inventory.slots.slice(0, 36)) if (s) points += pointsOf(s.name, s.count);
      const sup = supplyOf(d.task);
      if (sup) for (const n of BOX_FOODS) points += pointsOf(n, sup.carried(n));
      // decision 0154 addendum: foodMin, the bar and the health for the build's food step (the health once the server said it)
      const self = world.self;
      return { points, stock, min: d.settings.get('autoFood') ? d.settings.get('foodMin') : 0, bar: self.food, ...(self.healthKnown !== false ? { health: self.health } : {}) };
    },
    kit: kitItem,
    worn: (s) => isWorn(s as ItemStack, survivalKitOf(d.task)?.toolOk ?? (() => true)), // Track B25
    upkeep: (use, cancelled) => upkeepFor(d.task, use, cancelled), // Track K9
    creative: () => isCreativeMode(world.self.gameMode), // Track B33
    ...(creativeTaker ? { creativeTake: (items: Readonly<Record<string, number>>, cancelled: () => boolean) => creativeTaker.take(items, cancelled) } : {}),
  });
  controllers.set(d.task, c);
  setBuildKeeps(d.task, () => c.keeps()); // Track B6: never unloaded for a take's room while the build runs
  setBuildBoxes(d.task, () => c.boxKinds()); // Track B9: the room chore never fills a box the build places
  setBuildKinds(d.task, () => c.buildKinds()); // Track B15: nor the home logistics, and a build's items stay loose
  setBuildStock(d.task, () => c.stockKinds()); // Track B29: nor junk, nor thrown as stone, while the build can go on
  setBuildNeed(d.task, () => c.needAhead()); // Track B15: a craft's planks are no planks the build still places
  skills.nav.setBuildKept(() => c.keptCells()); // Track B15: no walk, mine, farm or dig-out breaks a placed cell of the build
  skills.perch = () => c.perched(); // Track B3: on a build's column the guard strikes without a step (decision 0051's rule)
  skills.noPillar = (n) => c.noPillar(n); // Track B25: no walk pillars with the build's own blocks
  skills.buildPlaces = (n) => c.buildPlaces(n); // Track GC1: a mining job's walk pillars place the build's blocks last
  // Track B3: a build that was running when the bot went away goes on once it is back (buildResume), once a session:
  // RESUME_DELAY_MS after the spawn, alive, and with no command of its own running (a `!chests scan`, a `!goto`: after it);
  // with buildResume off it waits for the setting (turned on later in the session, the build goes on then)
  let resumeTried = false;
  let spawnAt = 0;
  const offSpawn = d.conn.onSpawn(() => {
    resumeTried = false;
    spawnAt = Date.now();
  });
  const resumeTimer = setInterval(() => {
    if (resumeTried || d.conn.state !== 'spawned' || !mob.loop.state.ready || d.task.alive?.() === false || !mob.position()) return;
    spawnAt ||= Date.now();
    if (Date.now() - spawnAt < RESUME_DELAY_MS || processes.userProcesses().length > 0) return;
    if (!d.settings.get('buildResume')) return; // turned on later in the session: it goes on then
    resumeTried = true;
    c.autoResume();
  }, 1000);
  resumeTimer.unref?.();
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    clearInterval(resumeTimer);
    offSpawn();
    offKept?.();
    offClose?.(); // Track B16
    offSpawnB16?.();
    c.dispose();
    void planner?.stop();
    stop();
  };
  d.chat.register({
    name: 'build',
    tier: 'front', group: 'work', example: '!build wall 100 64 -54 109 -54 4 cobblestone', // Track AM tiers (merge)
    help: BUILD_HELP,
    run: function run({ line, sender, args, role, reply }): void {
      // Track BD2 (decision 0170 addendum 7): `!build design <name> at <place> [turn] [...]`: the design as a copy there,
      // its site work fitted to the ground of the place (no call), then built as any design (instant too)
      const moved = designAtArgs(args);
      if (moved) {
        if (typeof moved === 'string') return reply(`build: ${moved}`, BUILD_REFUSED);
        const dc = designCommandOf(d.task);
        if (!dc) return reply('build: designs need the config folder (not with --no-config)', BUILD_REFUSED);
        void dc.placeAt(moved.name, moved.where, moved.turn, reply).then(
          (r) => (typeof r === 'string' ? reply(`build: ${r}`, BUILD_REFUSED) : run({ line, sender, args: ['design', r.name, ...moved.rest], ...(role ? { role } : {}), reply })),
          (e: unknown) => reply(`build: ${e instanceof Error ? e.message : String(e)}`, BUILD_REFUSED),
        );
        return;
      }
      // Track B33: `!build design|preset|file ... instant [yes]` and `!build yes|no`: the op'd world's commands
      const inst = instantAsk(args);
      if (inst) {
        const oc = operatorOf(d.task);
        if (!oc) return reply('build: instant builds need the operator commands (a walking bot)');
        return oc.build(inst, sender, reply);
      }
      // Track B37: `!build status` and `!build stop` of a running instant build
      const job = operatorOf(d.task)?.running();
      const w = instantBuildWord(args, job, c.status().startsWith('build: idle'), roleAllows(role ?? 'owner', 'owner'));
      if (w === 'stop') {
        if (job) d.processes?.stop(job, 'stopped');
        return;
      }
      if (w) return reply(w.say);
      // Track RF13: `!build status` after an instant build stopped names it (it said the last survival build)
      if (!job && args.length === 1 && args[0]!.toLowerCase() === 'status' && c.status().startsWith('build: idle')) {
        const said = instantStoppedWord(operatorOf(d.task)?.book.instantResume(), loadProgress(progressFile));
        if (said) return reply(said);
      }
      // Track B36: `!build resume` goes on with an instant build that did not finish (the owner's, as instant builds
      // are), unless the builder's own build stopped after it started
      if (args.length === 1 && args[0]!.toLowerCase() === 'resume' && roleAllows(role ?? 'owner', 'owner')) {
        const oc = operatorOf(d.task);
        const rec = oc?.book.instantResume();
        const own = loadProgress(progressFile);
        const newer = !!own && own.state !== 'done' && Date.parse(own.at) > (rec?.at ?? Infinity);
        if (oc && rec && !newer && oc.resume(sender, reply)) return;
      }
      void c.run(line, args, reply).catch((e: unknown) => {
        reply(`build: ${e instanceof Error ? e.message : String(e)}`);
      });
    },
  });
  log.info(`build: !build ready (structure folders: ${dirs.join(', ')})`);
  return c;
}

export { etaText };

/**
 * Track BD2: `design <name> at <x y z | waypoint | here> [0|90|180|270] [flags]`: the design, the place's words, the
 * turn added and the rest (`instant`, `yes`, `fetch` ...); undefined when the words are no such build, else why not.
 */
export function designAtArgs(args: readonly string[]): { name: string; where: string[]; turn: 0 | 90 | 180 | 270; rest: string[] } | string | undefined {
  if ((args[0] ?? '').toLowerCase() !== 'design' || (args[2] ?? '').toLowerCase() !== 'at') return undefined;
  const name = (args[1] ?? '').toLowerCase();
  const num = (s: string | undefined): boolean => s !== undefined && /^-?\d+(\.\d+)?$/.test(s);
  const n = num(args[3]) && num(args[4]) && num(args[5]) ? 3 : args[3] !== undefined && !num(args[3]) ? 1 : 0;
  if (!n) return `usage: !build ${DESIGN_AT_USAGE}`;
  const where = args.slice(3, 3 + n);
  let rest = args.slice(3 + n);
  let turn: 0 | 90 | 180 | 270 = 0;
  const t = rest[0];
  if (t !== undefined && /^(0|90|180|270)$/.test(t)) {
    turn = Number(t) as 0 | 90 | 180 | 270;
    rest = rest.slice(1);
  }
  return { name, where, turn, rest };
}

/** Track BD2: `!build design <name> at ...`'s usage. */
export const DESIGN_AT_USAGE = 'design <name> at <x y z|waypoint|here> [0|90|180|270] [instant] (a copy there, its ground work fitted again)';

/**
 * Track DG6: a design's or a preset's build fetches what its parts need by itself (the owner's `!build design <name>`
 * needs no `fetch`: a part refused for blocks at home left the bot idle between its parts on the Realm, 2026-12-10); a
 * build of what cannot be got is still refused by the fetch, with what it cannot get.
 */
export function withFetch(flags: readonly string[]): string[] {
  return flags.includes('fetch') ? [...flags] : ['fetch', ...flags];
}
