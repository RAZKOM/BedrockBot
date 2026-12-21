// Home logistics chat commands (docs/home.md), owner-only like every command:
//
//   !unload [all|junk]                 put what the bot carries into the chests at home (a user process):
//                                      `unloading 12 stacks into 5 known containers`, then
//                                      `unloaded: 64 coal -> chest 100 63 -48, 27 cobblestone -> barrel ...; kept ...`
//                                      `junk`: the junk out of the home chests, thrown away (junkCleanLine)
//   !stock [item]                      from memory: `coal: 128 in chest 100 63 -48 (ores), 64 in barrel ...`
//   !chests                            the remembered containers around home (counts by kind, labels, then each)
//   !chests scan                       walk to every container within homeChestRadius of home that was not
//                                      read in the last 10 minutes and look inside (a user process); 
//                                      only those within homeChestWalk path blocks (probe plans first), at
//                                      most 64 per scan, and the unreachable ones are probed again
//   !chests unreachable                the containers the bot could not get to, with the reasons
//   !chests clear [all|unreachable]    bare: what `all` would forget, nothing forgotten (Track RF60); `all`: forget
//                                      every container (read and unreachable); `unreachable`: the marks only
//   !chests label x y z <text>|none    give a container a label (a family word: `ores`, `wood`, `stone`, `food` ...)
//   !chests sort                       move stored stacks so each chest holds one family (decision 0166; refused while a build runs)
//   !boxes                             the spare empty shulker boxes known (carried, in the chests) and
//                                      the boxes named keepBoxName (bot_loot) carried
//
// The automatic part (tasks/process/unload.ts HomeChore, PRIORITY.chore): the first scan of a session
// when the bot first stands within 8 blocks of home, reading containers that appear within the radius
// (forgetting those that disappear), and with `autoUnload` on unloading when idle at home with more
// than 8 stacks of unloadable items or a full shulker box, or right after a `!get` job ended at home
// (the line `unloaded: ...` then follows the job's own reply). Registered by the afk task
// (tasks/registry.ts, one line, after !get); without walking every command answers `needs a task that can walk`.
import { guardedNames, ownedGearSlots } from '../skills/inventory/owned.ts';
import type { Vec3 } from '../connection/types.ts';
import { claimedItems } from '../skills/inventory/claims.ts';
import type { Logger } from '../log.ts';
import { ChestMemory, type ChestMemoryStore, type ChestRecord } from '../world/cache/chests.ts';
import type { Containers } from '../world/containers.ts';
import type { ItemStack } from '../world/types.ts'; // Track B27
import { blocksSeen } from '../world/seen.ts';
import { HOME_CHESTS, HomeLogistics, junkCleanLine, reachableAgain, putLine, putPick, putShort, type ScanReport, shutWords, unreachableFrom, unloadLine, unloadShort, type UnloadReport } from '../skills/home/logistics.ts';
import { isHomeContainer } from '../skills/home/discovery.ts';
import { chestKey, chestName, chestsLine, familyLines, fmtPos, stockLine, unreachableLines, unreadRecord } from '../skills/home/memory.ts';
import { cookFuelKeep } from '../skills/food/finder.ts'; // Track RF62: the cook's fuel kept from the unload
import { toolKind } from '../skills/items/wear.ts';
import { probePath, type HomeAreaLook } from '../skills/home/reach.ts';
import { doorWords, startDoorBar } from '../skills/nav/reach.ts';
import { stashFor } from '../skills/container/stash.ts';
import { boxesLine, carriedBoxes, keepNameOf, setKeepBoxName } from '../skills/home/boxing.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { buildBoxesOf, buildKeepsOf, buildKindsOf, buildStockOf } from '../tasks/process/build.ts';
import { HomeChore, HomeJobProcess, type HomeJob, type HomeRunner } from '../tasks/process/unload.ts';
import { respawnClaimed } from '../skills/test/recovery.ts'; // no home chore while a test series runs
import { heldBySave } from '../skills/test/guard.ts'; // no unload while a !test inv save waits
import { GET_HOME_NEAR, gearPick, getControllerOf, homeGearCounts, homeLooseCounts, wornWhy, type WornSeen } from './commands-get.ts';
import { makeToolOk, maxDurability } from '../skills/survival/tools.ts';
import { armourSlotOf } from '../skills/survival/armour.ts';
import { survivalKitOf } from './commands-survival.ts';
import { BoxOps, type BoxBite } from '../skills/supply/boxes.ts';
import { setSupply, Supply, supplyOf } from '../skills/supply/supply.ts';
import { arrowPick, bestCarriedBow, BowKit, bowWords, stockBows, type BowKitDeps, type BowStock } from '../skills/supply/bow.ts'; // Track BK1: the bow's kit from home
import { WorkProcess } from '../tasks/process/recover.ts'; // Track BK1: `!get bow` from the stock
import { classify } from '../skills/combat/hostiles.ts'; // the room chore
import { bowGearSlots } from '../skills/combat/bow.ts'; // decision 0172: `mobBow` keeps its bow and arrows
import { TABLE_REACH } from '../skills/craft/crafter.ts';
import { elytraAtHand, flightKitMemoryOf, readKit } from '../skills/fly/kit.ts';
import { unsafeBoxCell } from '../skills/fly/kitops.ts';
import { compactRunner, sortLine, unloadStartLine } from '../skills/home/unloader.ts';
import { roomAskLine, roomSlotsOf } from '../skills/inventory/room.ts';
import { HOME_STATION, HOME_WALK_DY, leftInventory, lessReturned, OUTDOOR_STEPS, outdoorSpot, returnedSince, THROW_NEAR_R, throwAway, throwSpots, underBuiltRoof, withReturned, type ThrownItems } from '../skills/inventory/thrown.ts';
import { DEFAULT_JUNK } from '../skills/survival/keeper.ts';
import { bowJoins, junkLine } from '../skills/inventory/junk.ts'; // Track RF9 (F5): the throw's log line counts what left
import { craftControlOf } from './commands-craft.ts'; // Track RF11: plain bows joined in the grid before a throw
import { ROOM_MOB_RANGE, RoomChore } from '../tasks/process/room.ts';
import { elytraPieces, elytraToStore } from '../skills/supply/elytra.ts';
import { HomeTrip, setHomeTrip } from '../skills/home/trip.ts';
import { isAnvil } from '../skills/items/anvil.ts';
import { homeAnvil } from '../tasks/process/repair.ts'; // Track RF23: the anvil by home, in the home area
import { provide } from '../core/services.ts';
import { CHAT_END_BYTES, plural, wireSize } from '../core/style.ts';
import type { TagLike } from '../core/levels.ts'; // Track EC1
import { isItemName } from '../skills/container/chest.ts'; // Track RF33: `!put`
import { resolveItemWord, splitItemCount } from '../skills/items/catalog.ts';
import { ENDER_CHEST, ENDER_EYE, ENDER_RECIPE, EnderMemory, EnderOps, enderRefusal, enderStatusLine, sessionWords, watchEnder } from '../skills/home/ender.ts'; // Track EC1
import { boxSpots } from '../skills/container/stash.ts'; // Track EC1: where the carried ender chest is set down
import { answerLater } from '../core/scope.ts'; // Track RF35: `!put`'s end line is the panel's answer
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

/**
 * decision 0166: a build runs: one of its processes (a section, a hold, its box work) is in the manager, whoever started
 * it (a command, the queue, or the auto-resume of `buildResume` with no command at all), or its controller holds a job
 * (`buildKeepsOf`). Stored stock then stays where it is and `!chests sort` is refused.
 */
export function buildRuns(processes: { userProcesses(): readonly { name: string }[] }, task: object): boolean {
  return processes.userProcesses().some((p) => p.name === 'build' || p.name === 'build-hold' || p.name === 'build-boxes') || buildKeepsOf(task).length > 0;
}

export const HOME_COMMANDS = ['unload', 'put', 'stock', 'chests', 'boxes'] as const; // boxes; put (Track RF33)
/** Track RF33: `!put` walks to a container at most this far (blocks, level). */
export const PUT_RANGE = 64;
/** Track EC1 (RC34): a `!put` says a start line only before a walk longer than this (blocks); else only its end line. */
export const PUT_SAY_WALK = 16;

const PUT_USAGE = 'usage: !put <item> [n] in x y z | !put <item> [n] in ender | !put slot <0..35> in x y z|ender';

/**
 * Track RF33: `!put <item> [n] in x y z` (the count before or after the item, a plural names the item: docs/commands.md
 * "Items and counts"; 1 by default) or `!put slot <0..35> in x y z`.
 */
export function parsePutArgs(args: readonly string[], known: (name: string) => boolean): { at: Vec3 | 'ender'; slot: number } | { at: Vec3 | 'ender'; item: string; n: number } | { error: string } {
  const i = args.findIndex((a) => a.toLowerCase() === 'in');
  // Track EC1: `in ender` (`ender_chest`, `my ender chest`): the bot's own ender chest
  const tail = i >= 0 ? args.slice(i + 1).map((a) => a.toLowerCase()).join(' ') : '';
  const toEnder = /^(my )?ender( chest|_chest)?$/.test(tail);
  const xyz = i >= 0 && !toEnder ? args.slice(i + 1).map(Number) : [];
  if (i < 1 || (!toEnder && (xyz.length !== 3 || !xyz.every(Number.isInteger)))) return { error: PUT_USAGE };
  const at: Vec3 | 'ender' = toEnder ? 'ender' : { x: xyz[0]!, y: xyz[1]!, z: xyz[2]! };
  const head = args.slice(0, i);
  if (head[0]!.toLowerCase() === 'slot') {
    const s = Number(head[1]);
    return head.length === 2 && Number.isInteger(s) && s >= 0 && s <= 35 ? { at, slot: s } : { error: PUT_USAGE };
  }
  const w = splitItemCount(head);
  if ('error' in w) return { error: `put: ${w.error}` };
  if (w.words.length === 0 || (w.count !== undefined && w.count < 1)) return { error: PUT_USAGE };
  return { at, item: resolveItemWord(w.words.join('_'), known), n: w.count ?? 1 };
}

/** Track RF23: the anvil by home is looked up at most this often for the home area (ms). */
export const ANVIL_LOOK_MS = 10_000;

/**
 * Track RF23, docs/dev/home.md "The home area": where the body stands against the home area (HomeLogistics.area), the
 * rule every home chore starts by; undefined without the home logistics (the chore then reads the home point's reach).
 */
export function homeAreaOf(task: object): () => HomeAreaLook | undefined {
  return () => controls.get(task)?.logistics.area();
}

export interface HomeExtra {
  /** The afk task's shared Containers (deposits are counted on it; inventory moves while a window is open). */
  containers?: Containers | undefined;
  logger?: Logger | undefined;
}

export interface HomeControl {
  logistics: HomeLogistics;
  chore: HomeChore;
  memory(): ChestMemoryStore;
  /** Start a job as a user process; the reply line when it ends. */
  start(job: HomeJob): HomeJobProcess;
  /** the room chore (`!test inv status` reads its passes). */
  room?: RoomChore;
  /** Track EC1: the bot's ender chest (`!put ... in ender`, `!bring ... from ender`, the stash step, the Nether spares). */
  ender?: EnderOps;
  /** Track EC1: the ender chest's memory (the world cache's, else an in-memory one). */
  enderMemory?(): EnderMemory;
  /**
   * Track RF42: the home chore's Silk Touch pickaxe fetch (chat/commands-vault.ts sets it): `due` while the bot carries an
   * ender chest and no Silk Touch pickaxe and the chests at home hold one; `fetch` takes it (tasks/process/silk.ts).
   */
  silk?: { due(): boolean; fetch(cancelled: () => boolean): Promise<{ took: boolean; line: string } | undefined> };
}

/**
 * Track RF35: a command whose line comes when its job ends (`!put`) has that line as its answer: the panel's POST
 * /api/cmd waits for it (core/scope.ts answerLater, Track MP2) instead of returning no reply after its first 3 s (Realm
 * check 35: `!put` said its end line 3.4 s later and the panel's reply list was empty).
 */
export function endAnswer(end: Promise<unknown>): void {
  answerLater(end);
}

/** Track RF35: `!stock ender` lists the ender chest; `!stock ender_chest` counts ender chests as any item. */
export function enderListing(arg: string | undefined): boolean {
  return /^ender$/i.test(arg ?? '');
}

const controls = new WeakMap<object, HomeControl>();

/** The home logistics of a task (tests, status). */
export function homeControlOf(task: object): HomeControl | undefined {
  return controls.get(task);
}

/** Track RF60: how long what a `!get` brought at home stays out of the chore's unloads (ms). */
export const GET_KEEP_MS = 5 * 60_000;

/**
 * Track RF60 (Realm check 56): `!chests clear`. Bare (`ask`): nothing forgotten, the line says what `all` would forget
 * (on the Realm the bare word forgot all 288 containers, read over weeks, with no question; the coordinator put them
 * back from a backup). `all`: every container forgotten (read and unreachable), as the bare word did. `unreachable`: the
 * unreachable marks only (reachableAgain): what was read stays, the next scan or walk judges the way again.
 */
export function clearChests(mem: { all(): ChestRecord[]; delete(p: Vec3): boolean; set(r: ChestRecord): void }, what: 'ask' | 'all' | 'unreachable'): string {
  const all = mem.all();
  const bad = all.filter((r) => r.unreachable);
  const read = all.filter((r) => r.readAt > 0).length;
  if (what === 'unreachable') {
    for (const r of bad) mem.set(reachableAgain(r));
    return bad.length ? `chests: took the unreachable mark off ${plural(bad.length, 'container')}; what I read of them stays (the next scan or walk tries the way again)` : 'chests: no container is marked unreachable';
  }
  if (what === 'all') {
    for (const r of all) mem.delete(r);
    return `chests: forgot ${plural(all.length, 'container')} (${bad.length} unreachable); I read them again the next time I stand near home (or !chests scan)`;
  }
  if (!all.length) return 'chests: I know no container; nothing to forget';
  return `chests: that would forget all ${plural(all.length, 'container')} I know (${read} read, ${bad.length} marked unreachable): !chests clear all to forget them, !chests clear unreachable for the marks only`;
}

/**
 * Track RF60 (Realm check 56): a scan from a start shut in marks nothing; the unreachable it counts are marks kept from
 * earlier scans and walks (the log said `none marked` and the chat `3 unreachable from ...`): said as such.
 */
function unreachableWord(r: ScanReport): string {
  return r.shutIn ? 'marked unreachable earlier' : 'unreachable';
}

/** `chests: 181 within 16 blocks, 140 reachable within 32 path blocks, read 64 (76 pending), 41 unreachable, in 95 s` */
export function scanLine(r: ScanReport): string {
  if (r.reason === 'no_home') return 'chests: no home set (!home set)';
  const parts = [`chests: ${r.found} within ${r.radius ?? '?'} blocks`];
  if (r.walk !== undefined) parts.push(`${r.reachable ?? 0} reachable within ${r.walk} path blocks`);
  // (Track RF63: shut in, the rest wait for a scan from elsewhere: the chore reads none from here)
  parts.push(`read ${r.read.length}${r.pending?.length ? ` (${r.pending.length} pending: ${r.shutIn ? 'left for a scan from elsewhere' : 'the home chore reads them next'})` : ''}`);
  if (r.unreachable?.length) parts.push(`${r.unreachable.length} ${unreachableWord(r)}${unreachableFrom(r.unreachable, r.at)}`); // (Track RF58: from where; Track RF59: the nearest two named)
  if (r.fresh) parts.push(`${r.fresh} read less than 10 min ago`);
  if (r.forgotten) parts.push(`${r.forgotten} forgotten`);
  // Track RF58: a scan whose walks found the bot shut in says so once (no walk to each container, none marked)
  const open = r.shutIn ? r.failed.filter((f) => !f.reason.endsWith('(shut in)')) : r.failed;
  if (r.shutIn) parts.push(shutWords(r.shutIn.at, r.shutIn.places, r.shutIn.door));
  if (open.length) parts.push(`could not open ${open.map((f) => `${fmtPos(f.p)} (${f.reason})`).join(', ')}`);
  if (r.reason) parts.push(r.reason === 'interrupted' ? 'interrupted' : r.reason);
  const s = r.ms / 1000;
  parts.push(`in ${s >= 10 ? Math.round(s) : s.toFixed(1)} s`);
  return parts.join(', ');
}

/**
 * Track RF53 (Realm check 49: `!chests scan`'s end line was 96 bytes): the scan's end in the game chat's few words, the
 * whole `scanLine` in the panel and the log (LineTag.end): `chests: read 17 of 19 within 24 blocks, 2 unreachable, in 25 s`.
 * Track RF54 (Realm check 50: `read 64 of 182 ..., 92 unreachable`, 26 not said): the ones left for the home chore too
 * (`26 read later`).
 */
export function scanShort(r: ScanReport): string {
  if (r.reason === 'no_home') return scanLine(r);
  if (r.shutIn) return scanShutShort(r);
  const parts = [`chests: read ${r.read.length} of ${r.found} within ${r.radius ?? '?'} blocks`];
  if (r.pending?.length) parts.push(`${r.pending.length} read later`); // (Track RF54: past MAX_READS_PER_SCAN, the chore's next)
  if (r.unreachable?.length) parts.push(`${r.unreachable.length} ${unreachableWord(r)}${unreachableFrom(r.unreachable, r.at, 1)}`); // (Track RF59: the nearest one named)
  const open = r.shutIn ? r.failed.filter((f) => !f.reason.endsWith('(shut in)')) : r.failed;
  if (open.length) parts.push(`${open.length} did not open`);
  if (r.reason) parts.push(r.reason === 'interrupted' ? 'interrupted' : r.reason);
  const s = r.ms / 1000;
  parts.push(`in ${s >= 10 ? Math.round(s) : s.toFixed(1)} s`);
  return parts.join(', ');
}

/**
 * Track RF63 (Realm check 59: `chests: read 0 of 19 within 24 blocks, I am shut in at x y z: the...`): a scan shut in says
 * the why first, by RF61's forms (shutGetShort): `chests: shut in by the iron door at x y z: read 0 of 19, 19 left, in 1.2
 * s`, then the cell alone, then the bare words, the counts dropped first; the first that fits CHAT_END_BYTES.
 */
export function scanShutShort(r: ScanReport): string {
  const sh = r.shutIn!;
  const s = r.ms / 1000;
  const time = `in ${s >= 10 ? Math.round(s) : s.toFixed(1)} s`;
  const at = `${Math.floor(sh.at.x)} ${Math.floor(sh.at.y)} ${Math.floor(sh.at.z)}`;
  const door = sh.door ? /the iron door at (-?\d+ -?\d+ -?\d+)/.exec(sh.door)?.[1] : undefined;
  const whys = [shutWords(sh.at, 1, sh.door), ...(door ? [`shut in by the iron door at ${door}`] : []), `shut in at ${at}`, 'shut in'];
  // the counts the whole line has, fewest first when it is long: the ones left, the marks kept from earlier
  const left = r.pending?.length ? `${r.pending.length} left` : '';
  const marks = r.unreachable?.length ? `${r.unreachable.length} marked earlier` : '';
  const counts = [[left, marks], [left], []].map((c) => c.filter(Boolean));
  const forms: string[] = [];
  for (const w of whys) for (const c of counts) forms.push(`chests: ${w}: ${[`read ${r.read.length} of ${r.found}`, ...c, time].join(', ')}`);
  return forms.find((f) => wireSize(f) <= CHAT_END_BYTES) ?? forms[forms.length - 1]!;
}

export function registerHomeCommands(d: CommandDeps, extra: HomeExtra = {}): HomeControl | undefined {
  const { processes, mobility: mob, world } = d;
  if (!processes || !mob || !world) {
    for (const name of HOME_COMMANDS) d.chat.register({ name, help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking(name)) });
    return undefined;
  }
  const log = extra.logger ?? d.log;
  // Track RF9 (W15): a pickup during a job is logged at debug (the job counts it), one with none running at info
  const kit0 = survivalKitOf(d.task);
  if (kit0) kit0.jobNow = () => processes.userProcesses()[0]?.name;
  const mover = settingsMover(mob.skills, d.settings);
  const local = new ChestMemory();
  const memory = (): ChestMemoryStore => world.cache?.chests ?? local;
  const home = (): Vec3 | undefined => d.task.home?.get();
  const chest = () => mob.skills.chest;
  const containers = extra.containers;
  // what the owner asked for with `!get` is never junk nor dropped for room, whichever way it came: the item of a mine,
  // gather or farm job of the last hour (stone gives cobblestone), and what a get brought within GET_KEEP_MS (gotKept)
  const getProduce = (): Set<string> => {
    const job = getControllerOf(d.task)?.job;
    const n = job && Date.now() - job.startedAt <= 60 * 60_000 ? job.item.item : undefined;
    return new Set([...(n ? [n] : []), ...(n === 'stone' ? ['cobblestone'] : n === 'deepslate' ? ['cobbled_deepslate'] : []), ...gotKept().keys()]);
  };
  // decision 0137: the junk rule's settings (the kit's junk list, keepMobGear) and what a running job wants (a
  // build's bill, a `!get`'s item: never junk)
  const junkSettings = (): { junk: readonly string[]; keepMobGear: boolean; protect: string[]; bowGear: boolean } => {
    // (Track B29: and what a build that can still go on keeps, stopped too: buildStockOf; the room chore's stone step too)
    // (Track BK2: with `mobBow` on no arrow is junk, a bow carried or not: junk.ts bowGear)
    return { junk: survivalKitOf(d.task)?.settings().junk ?? DEFAULT_JUNK, keepMobGear: d.settings.get('keepMobGear'), protect: [...new Set([...buildKeepsOf(d.task), ...buildStockOf(d.task), ...getProduce()])], bowGear: d.settings.get('mobBow') };
  };
  /**
   * Track RF11 (docs/dev/inventory.md "Bows of one kind combine"): the spare plain bows in `slots` (the junk rule's bow
   * picks) joined in the crafting grid into the plain bow it keeps while that one is worn (junk.ts bowJoins,
   * Crafter.combine): the spare slots joined. The rest is thrown as before; an enchanted bow is never joined this way.
   */
  const joinBows = async (slots: readonly number[]): Promise<number[]> => {
    const crafter = craftControlOf(d.task)?.crafter;
    if (!crafter || slots.length === 0) return [];
    const items = world.inventory.slots.slice(0, 36).flatMap((s, i) => (s && s.count > 0 ? [{ slot: i, name: s.name, count: s.count, damage: s.damage, enchants: s.enchants }] : []));
    const joined: number[] = [];
    for (const p of bowJoins(items, slots)) {
      const was = world.inventory.slots[p.keep]?.damage ?? 0;
      const r = await crafter.combine(p.keep, p.spare);
      if (!r.ok) {
        log.info(`inventory: the bow in slot ${p.spare} not joined into the one in slot ${p.keep}: ${r.reason}; it is thrown away`);
        break;
      }
      joined.push(p.spare);
      log.info(`inventory: joined a spare bow into the one in slot ${p.keep}: worn ${was} -> ${r.damage}`);
    }
    return joined;
  };
  // Track RF12 (F3): the places the home chores walk to besides the containers (home, a bed, a furnace, a table, an
  // anvil): a home throw keeps off the ways between them (skills/inventory/thrown.ts walkCells)
  const homeWalks = (): Vec3[] => {
    const h = home();
    if (!h) return [];
    const hx = Math.floor(h.x);
    const hy = Math.floor(h.y);
    const hz = Math.floor(h.z);
    const out: Vec3[] = [{ x: hx, y: hy, z: hz }];
    for (let x = -THROW_NEAR_R; x <= THROW_NEAR_R; x++)
      for (let z = -THROW_NEAR_R; z <= THROW_NEAR_R; z++)
        for (let y = -HOME_WALK_DY - 1; y <= HOME_WALK_DY + 1; y++) {
          const p = { x: hx + x, y: hy + y, z: hz + z };
          const b = world.blockAt(p);
          if (b && HOME_STATION.test(b.name)) out.push(p);
        }
    return out;
  };
  // Track M15 (W4): the orbs and the items lying within THROW_NEAR_R that are not the bot's own throws (where the watcher's
  // walk to the orbs and a collect go next): a throw lands away from them, at home or not
  const lyingNear = (t: ThrownItems | undefined): Vec3[] => {
    const me = mob.position();
    if (!me) return [];
    const out: Vec3[] = [];
    for (const e of world.entities.values()) {
      if (!e.type.endsWith('xp_orb') && !(e.type === 'minecraft:item' && !t?.has(e.runtimeId))) continue;
      if (Math.hypot(e.pos.x - me.x, e.pos.z - me.z) <= THROW_NEAR_R && Math.abs(e.pos.y - me.y) <= HOME_WALK_DY) out.push(e.pos);
    }
    return out;
  };
  // throw junk away (each order: `slots` limits a piece of mob gear to its own stacks), towards a free
  // direction, then walk out of its reach (skills/inventory/thrown.ts); one throw for all orders
  // (Track RF21: `joined`, the spare bows joined into the kept one, not thrown: the field junk line says it)
  const throwJunk = async (all0: readonly { name: string; count: number; slots?: readonly number[] }[]): Promise<{ dropped: { name: string; count: number }[]; joined?: number; reason?: string }> => {
    const k = survivalKitOf(d.task);
    if (!k) return { dropped: [], reason: 'no survival kit' };
    // Track RF11: spare plain bows joined into the kept one first; the ones joined are no longer thrown
    const bows = all0.find((o) => o.name === 'bow' && o.slots);
    const joined = bows ? await joinBows(bows.slots!) : [];
    const j = joined.length ? { joined: joined.length } : {};
    const all = joined.length === 0 ? all0 : all0.flatMap((o) => (o !== bows ? [o] : o.slots!.length > joined.length ? [{ ...o, count: o.count - joined.length, slots: o.slots!.filter((s) => !joined.includes(s)) }] : []));
    if (all.length === 0) return { dropped: [], ...j };
    // picked back up after a throw near here that walked away (Track RF6: not after a drop at the feet): not thrown again here
    const orders = all.filter((o) => !k.thrown?.cameBack(o.name, undefined, { away: true }));
    if (orders.length === 0) return { dropped: [], ...j, reason: 'it came back after the last throw here' };
    const stayed = all.filter((o) => !orders.includes(o));
    // Track RF62 (Realm check 58): never a throw inside a building (the home point in the owner's house: a spider eye on its
    // floor): under a built roof the bot walks out to the open first, else keeps the junk for a throw from elsewhere
    const feet0 = mob.position();
    if (feet0 && underBuiltRoof((q) => world.blockAt(q), feet0)) {
      const spot = outdoorSpot((q) => world.blockAt(q), feet0);
      if (!spot) return { dropped: [], ...j, reason: `indoors: no open sky within ${OUTDOOR_STEPS} steps to throw from` };
      const g = await mob.skills.goto({ type: 'block', p: spot }, { timeoutTicks: 400, allowBreak: false, allowPlace: false, digWay: false });
      if (!g.ok) return { dropped: [], ...j, reason: `indoors: the walk out to ${spot.x} ${spot.y} ${spot.z} to throw from failed (${g.reason ?? 'failed'})` };
      log.info(`home: out of the building to ${spot.x} ${spot.y} ${spot.z} to throw the junk`);
    }
    k.avoidance.throws ??= () => throwSpots(k.thrown, world.entities); // every walk keeps off the bot's own throws while they lie
    const dropped: { name: string; count: number }[] = [];
    let why: string | undefined;
    const kept = stayed.length ? `kept ${stayed.map((o) => `${o.count} ${o.name}`).join(', ')}: it came back after the last throw here` : undefined;
    const before = new Map(orders.map((o) => [o.name, world.inventory.count(o.name)])); // Track RF6: what really leaves
    const others0 = k.thrown?.others(); // Track RF12 (W10): what else of these kinds is picked up meanwhile
    const r = await throwAway({
      position: () => mob.position(),
      solidAt: (p) => {
        const b = world.blockAt(p);
        return b && b.name !== 'unknown' ? b.boxes.length > 0 : undefined;
      },
      lookAt: (p) => mob.skills.lookAt(p),
      waitTicks: (n) => mob.loop.waitTicks(n),
      drop: async () => {
        let n = 0;
        for (const o of orders) {
          const skip = o.slots ? new Set(Array.from({ length: 36 }, (_, i) => i).filter((i) => !o.slots!.includes(i))) : undefined;
          const x = await k.drop(o.name, o.count, skip);
          if (x.dropped > 0) dropped.push({ name: o.name, count: x.dropped });
          n += x.dropped;
          if (!x.ok && x.reason !== 'none') why = `${o.name}: ${x.reason ?? 'refused'}`;
        }
        return { ok: why === undefined, dropped: n, ...(why ? { reason: why } : {}) };
      },
      thrown: () => k.thrown,
      entities: () => world.entities,
      goto: (g, o) => mob.skills.goto(g, o),
      clearOf: () => logistics.records(), // the home's containers: the next walk goes there, the throw lands away from them
      // Track RF10 (F4): and where the bot walks next, however far: the walk does not lead back over the throw. Track RF11:
      // the walk a fight or the orbs paused (a `!goto`'s goal, a job's next work), else home
      goesTo: () => processes.nextWalk?.() ?? home(),
      walksTo: homeWalks, // Track RF12 (F3): and off the ways the home chores walk
      keepOff: () => lyingNear(k.thrown), // Track M15 (W4): and off the orbs and the other items lying near (the next walks go there)
    });
    // Track RF6: the line counts what left the inventory, not the drop requests (the live unload said it threw a spider
    // eye and 3 arrows the bot still carried); Track RF9 (F5): the log line too
    // Track RF12 (W10): an item of the kind the bot did not throw, picked up on the walk out of reach (the next kill's
    // rotten flesh), is no throw that came back: it is taken off the count after
    const others1 = k.thrown?.others();
    const picked = (n: string): number => Math.max(0, (others1?.get(n) ?? 0) - (others0?.get(n) ?? 0));
    const real = leftInventory(dropped, (n) => before.get(n) ?? 0, (n) => world.inventory.count(n) - picked(n));
    if (r.dropped > 0) log.info(`inventory: threw away ${junkLine(real.dropped)} (junk)${r.from ? ` from ${r.from.x} ${r.from.y} ${r.from.z} (off the home's walks)` : ''}: ${r.seen} item${r.seen === 1 ? '' : 's'} seen thrown${r.away ? `, walked out of reach: ${r.away}` : ''}`);
    const back = real.back.length > 0 ? `${real.back.map((b) => `${b.count} ${b.name}`).join(', ')} came back to me` : undefined;
    if (back) log.info(`inventory: ${back} after the throw`);
    const reason = [why, kept, back].filter(Boolean).join('; ');
    return { dropped: real.dropped, ...j, ...(reason ? { reason } : {}) };
  };
  // what of the bot's own throws it picked back up from now on and still carries (skills/inventory/thrown.ts returnedSince)
  const backFrom = (): (() => { name: string; count: number }[]) => {
    const t = survivalKitOf(d.task)?.thrown;
    const before = t?.returned();
    return () => returnedSince(t, before, (n) => world.inventory.count(n));
  };
  let closes = 0; // decision 0145: the connection's closes so far (a scan's session)
  const building = (): boolean => buildRuns(processes, d.task); // decision 0166
  // Track RF23: the anvil by home (tasks/process/repair.ts homeAnvil) for the home area, looked up at most every
  // ANVIL_LOOK_MS (a scan of the sections round home; the chores ask the area every second)
  let anvilLook: { at: number; home: string; p: Vec3 | undefined } | undefined;
  const homeAnvilNow = (): Vec3 | undefined => {
    const h = home();
    if (!h) return undefined;
    const now = Date.now();
    const key = `${h.x},${h.y},${h.z}`;
    if (anvilLook?.home === key && now - anvilLook.at < ANVIL_LOOK_MS) return anvilLook.p;
    const p = homeAnvil({ anvils: (o, r) => world.find((b) => isAnvil(b.name), { origin: o, radius: r, max: 8 }).map((q) => ({ x: q.x, y: q.y, z: q.z })), settings: d.settings }, h);
    anvilLook = { at: now, home: key, p };
    return p;
  };
  // Track RF49: the box steps wait for a bite under way and hold the automatic bite off (supply/boxes.ts BoxBite)
  const bite: BoxBite = {
    busy: () => survivalKitOf(d.task)?.biting ?? false,
    hold: () => survivalKitOf(d.task)?.holdEat() ?? (() => undefined),
    waitTicks: (n) => mob.loop.waitTicks(n),
  };
  // Track RF60 (Realm check 56): what a `!get` brought at home is the owner's for a while: the chore's unload right after
  // the get (and the idle ones) leaves it carried for GET_KEEP_MS; the owner's `!unload` stores it (it lets it go first)
  // Track RF61 (Realm check 57): kept by count, not by kind, and set where the take from home ends too: on the Realm `!get
  // dirt 192` (a take from home, no `job`) set no keep at all, and with 11 of the bot's own dirt and its coal due the
  // chore's unload 0.7 s after stored all 203 dirt; a kind kept whole would also keep the bot's own surplus of it
  const gotKeep = new Map<string, { n: number; until: number }>();
  const gotKept = (): ReadonlyMap<string, number> => {
    const now = Date.now();
    const out = new Map<string, number>();
    for (const [k, v] of gotKeep) {
      if (v.until <= now) gotKeep.delete(k);
      else out.set(k, v.n);
    }
    return out;
  };
  /** Track RF61: `n` more of `item` (a bare name) kept for GET_KEEP_MS from now (a keep of the same kind still running adds up). */
  const keepGot = (item: string, n: number): void => {
    if (n <= 0) return;
    const k = item.replace(/^minecraft:/, '');
    const was = gotKept().get(k) ?? 0;
    gotKeep.set(k, { n: was + n, until: Date.now() + GET_KEEP_MS });
  };
  const logistics = new HomeLogistics({
    skills: {
      goto: (g, o) => mover.goto(g, o),
      open: (p) => mob.skills.open(p),
      closeContainer: (v) => mob.skills.closeContainer(v),
      snapshot: (v) => chest()?.snapshot(v),
      depositSlots: (v, m, o) => chest()?.depositSlots(v, m, o) ?? Promise.resolve({ ok: false, reason: 'no_containers', moved: {}, total: 0, requests: 0, errors: 0 }),
      take: (v, s, n, prefer) => chest()?.take(v, s, n, prefer) ?? Promise.resolve({ ok: false, reason: 'no_containers', moved: 0 }),
      place: (p, o) => mob.skills.place(p, o),
      dig: (p, o) => mob.skills.dig(p, o),
      collect: (r, t, o) => mob.skills.collect(r, t, o),
      cancel: () => mob.skills.cancel(),
    },
    inventory: world.inventory,
    world: { find: (pred, o) => world.find(pred, o), blockAt: (p) => world.blockAt(p), entities: world.entities }, // Track RF59: entities for the machine rule
    position: () => mob.position(),
    home,
    memory,
    settings: d.settings,
    ...(containers ? { containers } : {}),
    ...(d.pve ? { selectHotbar: (slot: number) => void d.pve!.hotbar.select(slot) } : {}),
    probe: (goal, from) => probePath(mob.skills.nav, goal, from), // walking distance
    shutDoor: (cell) => { const b = startDoorBar(mob.skills.nav.grid, cell); return b ? doorWords(b) : undefined; }, // Track RF61: the iron door that shuts the body in
    notify: (line) => d.chat.say(line), // where a box was left
    held: () => heldBySave(d.task, 'the deposits into the chests at home'),
    keep: () => buildKeepsOf(d.task), // a running build's items are never unloaded for a take's room
    build: () => buildKindsOf(d.task), // a build's boxes are no spares, its items never boxed
    session: () => closes, // a drop ends a scan, nothing across it counts
    stored: () => (d.settings.get('elytraSpare') ? elytraToStore(elytraPieces(world.inventory, [], undefined, flightKitMemoryOf(d.task).lastElytra), d.settings.get('toolWearLimit')) : new Set<number>()), // the low spare elytra (elytraSpare off: every elytra stays, as before)
    junkOptions: () => junkSettings(), // decision 0137: the junk rule
    dropJunk: (orders) => throwJunk(orders), // junk is thrown away, never stored
    building, // decision 0166
    anvil: homeAnvilNow, // Track RF23: the home area reaches round the anvil by home too
    blockEntityAt: (p) => world.blockEntityAt(p), // a chest's own name, a sign on it
    // decision 0166: while a build runs, the digging tools it carries are its own (it fetches and crafts several): never spare
    claimed: () => claimedItems(d.task), // Track RF37: a running user job's input (a `!smelt`'s) is never stored
    gotKept, // Track RF60, RF61: nor the count a `!get` just brought
    cookFuelKept: () => cookFuelKeep(world.inventory.slots), // Track RF62: a few coal for the raw food carried
    bite, // Track RF49
    gearKeep: () => new Set([...(building() ? world.inventory.slots.slice(0, 36).flatMap((st, i) => (st && st.count > 0 && (toolKind(st.name) ?? 'sword') !== 'sword' ? [i] : [])) : []), ...(d.settings.get('mobBow') ? bowGearSlots(world.inventory.slots) : [])]), // decision 0172: `mobBow`, the best bow and the arrows stay
    log,
  });
  // Track RF41: a container another job opened (the farm's deposit) is read into the chest memory as it closes
  mob.skills.onContainerClosing((c) => {
    logistics.noteRead(c.pos, c.block, c.view);
  });
  // the junk a collect after a fight picked up with the drops is thrown away again at once (pve.ts collectAfterFight)
  if (d.task.pve) d.task.pve.junkThrow = (orders) => throwJunk(orders);
  if (d.task.pve) d.task.pve.junkHave = () => logistics.junkHave(); // Track RF5: judged against the home chests and the carried boxes too
  // a long job's full inventory is a trip home and back (skills/home/trip.ts); a pre-emption stops it like the stash step
  const trip = new HomeTrip({ home, position: () => mob.position(), goto: (g, o) => mover.goto(g, o), logistics, free: () => world.inventory.freeSlots().length, held: () => heldBySave(d.task, 'the trip home'), cancel: () => mob.skills.cancel(), say: (m, t) => d.chat.say(m, t), log });
  setHomeTrip(processes, trip);
  if (d.task.gather?.task) d.task.gather.task.trip = (job) => trip.run(job);
  processes.onHandover(() => trip.cancel()); // Track RF7: before the new holder starts (its walk is not this trip's)
  // Track BK1 (decision 0172 addendum): with `mobBow` on, the bow's kit out of the home chests (skills/supply/bow.ts):
  // the home chore's `bow` job; the task's Supply (set below) is asked when the job runs
  const bowKit = new BowKit();
  const bowHome = (): BowStock => {
    const s = supplyOf(d.task);
    return { bows: s?.available('bow').home ?? 0, arrows: s?.available('arrow').home ?? 0 };
  };
  const bowDeps: BowKitDeps = {
    slots: () => world.inventory.slots,
    home: bowHome,
    ensure: (name, n, o) => supplyOf(d.task)?.ensure(name, n, { cancelled: o.cancelled, home: true, boxes: false, pick: o.pick }) ?? Promise.resolve({ loose: 0, reason: 'no supply layer' }),
    join: (spares) => joinBows(spares), // RF11's grid join (bowJoins, Crafter.combine): a worn plain bow mended from home
    park: (c, slots) => logistics.park(c, slots),
    log,
  };
  const runner: HomeRunner = {
    unload: (c, o) => logistics.unload(c, o),
    scan: (c, o) => logistics.scan(c, o),
    tidy: (c) => logistics.tidy(c),
    returnSpares: (c) => logistics.returnSpares(c), // the spares job
    bowKit: (c) => bowKit.pass(bowDeps, c), // Track BK1
    silk: (c) => controls.get(d.task)?.silk?.fetch(c) ?? Promise.resolve(undefined), // Track RF42 (the vault's wiring sets it)
    sort: (c) => logistics.sort(c), // decision 0166: `!chests sort`
    put: (c, at, pick) => logistics.put(c, at, pick), // Track RF33: `!put`
    cancel: () => mob.skills.cancel(),
  };
  // the !get job the chore has seen end (once per job)
  let seenJob: object | undefined;
  const chore = processes.add(
    new HomeChore({
      runner,
      // Track RF23: the home area (HomeLogistics.area), the rule every home chore starts by (before, within 8 of home; Track
      // BK2's bow kit where the chests were in reach)
      atHome: () => logistics.area().inside,
      position: () => mob.position(), // Track RF59: the shut start's cell
      away: () => logistics.area().away,
      homeSeen: () => blocksSeen({ position: () => mob.position(), isLoaded: (cx, cz) => world.isLoaded(cx, cz) }, home(), d.settings.get('homeChestRadius')),
      // (not while a !test series runs: between its runs the chore took over a trip started at home on the Realm, 2026-11-09)
      idle: () => processes.userProcesses().length === 0 && !respawnClaimed(d.task),
      autoUnload: () => d.settings.get('autoUnload'),
      load: () => logistics.load(),
      known: () => logistics.records().filter((r) => r.readAt > 0).length,
      tidyDue: () => logistics.tidyDue(),
      spareChest: () => logistics.spareChest(),
      bowKitDue: () => d.settings.get('mobBow') && bowKit.need(world.inventory.slots, bowHome()) !== undefined, // Track BK1
      silkDue: () => controls.get(d.task)?.silk?.due() ?? false, // Track RF42
      held: () => heldBySave(d.task, "the home chore's unload, spares and tidy jobs"),
      say: (line) => d.chat.say(line),
      getEnded: () => {
        const job = getControllerOf(d.task)?.job;
        if (!job || job === seenJob || !job.process?.done) return false;
        seenJob = job;
        // (Track RF60: kept from the unload that follows; Track RF61: the count asked, at most what is carried, else all
        // of it carried: a mine or gather brings what it finds)
        const carried = world.inventory.count(job.item.item);
        keepGot(job.item.item, job.item.count > 0 ? Math.min(job.item.count, carried) : carried);
        return true;
      },
      onGetUnload: (r: UnloadReport) => {
        if (!(r.moved.length > 0 || r.boxes > 0 || (r.boxed?.length ?? 0) > 0)) return; // boxed
        // Track RF46: the game gets the short line, the panel and the log the whole one too
        const short = unloadShort(r);
        const full = unloadLine(r);
        d.chat.say(short);
        if (full !== short) d.chat.say(full, 'verbose');
      },
      // Track RF45: a job that ended away from home walks the bot home after it (the PvE home return), unless a hostile can
      // come to the bot (the idle walk home's gate)
      homeFar: () => {
        const h = home();
        const p = mob.position();
        return h && p ? Math.hypot(h.x + 0.5 - p.x, h.z + 0.5 - p.z) : undefined;
      },
      ...(d.task.pve
        ? {
            walkHome: (why: string) => {
              const pve = d.task.pve!;
              const h = home();
              const p = mob.position();
              const not = h && p ? pve.homeWayBlock(p, h, { reach: true }) : undefined;
              if (not) return not;
              queueMicrotask(() => void pve.returnHome(why, { timeoutTicks: 6000, ifIdle: true }));
              return undefined;
            },
          }
        : {}),
      log,
    }),
  );
  // containers appearing / disappearing within the radius of home (not the bot's own box placing)
  const offBlocks = world.onBlockUpdate((p, before, after) => {
    if (logistics.busy) return;
    const st = stashFor(processes); // the stash step's own box (placed, filled, broken) is no container of home
    if (st?.busy && st.boxAt?.x === p.x && st.boxAt.y === p.y && st.boxAt.z === p.z) return;
    if (logistics.boxes.standing.has(`${p.x},${p.y},${p.z}`)) return; // a box of the logistics or the Supply (a build next to home)
    const h = home();
    if (!h) return;
    const was = !!before && isHomeContainer(before.name);
    const is = isHomeContainer(after.name);
    if (was === is) return;
    if (Math.hypot(p.x + 0.5 - (h.x + 0.5), p.y - h.y, p.z + 0.5 - (h.z + 0.5)) > d.settings.get('homeChestRadius')) return;
    if (is) chore.appeared(p);
    else if (memory().delete(p)) log.info(`chests: ${before?.name ?? 'container'} at ${fmtPos(p)} is gone, forgotten`);
  });
  const offSpawn = d.conn.onSpawn(() => chore.newSession());
  const offClose = typeof d.conn.onClose === 'function' ? d.conn.onClose(() => closes++) : undefined;
  const offs: (() => void)[] = []; // the room chore's inventory hook
  // Track RF7 (W2): a teleport far from where the bot stood ends the chest job running then (no walk back)
  if (typeof mob.loop.onEvent === 'function') offs.push(mob.loop.onEvent((e) => {
    if (e.kind === 'teleport') logistics.teleported(e.from, e.to);
  }));
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    offBlocks();
    offSpawn();
    offClose?.();
    for (const off of offs.splice(0)) off();
    stop();
  };

  setKeepBoxName(d.task, () => d.settings.get('keepBoxName')); // !drop all / items keep the named boxes
  const start = (job: HomeJob): HomeJobProcess => processes.add(new HomeJobProcess(runner, job));
  // Track EC1 (decision 0175): the bot's ender chest: its contents read on every open (any job), the ender chests it
  // knows by place, and the ender skill (`!put ... in ender`, `!bring ... from ender`, the stash step, the Nether spares)
  const localEnder = new EnderMemory();
  const enderMemory = (): EnderMemory => world.cache?.ender ?? localEnder;
  const dimension = (): number => world.self.dimension ?? 0;
  const ender = new EnderOps({
    skills: {
      goto: (g, o) => mover.goto(g, o),
      open: (p) => mob.skills.open(p),
      closeContainer: (v) => mob.skills.closeContainer(v),
      depositSlots: (v, m) => chest()?.depositSlots(v, m) ?? Promise.resolve({ ok: false, reason: 'no_containers', moved: {}, total: 0, requests: 0, errors: 0 }),
      take: (v, s, n, prefer) => chest()?.take(v, s, n, prefer) ?? Promise.resolve({ ok: false, reason: 'no_containers', moved: 0 }),
      place: (p, o) => mob.skills.place(p, o),
      dig: (p, o) => mob.skills.dig(p, o),
      collect: (r, t, o) => mob.skills.collect(r, t, o),
    },
    inventory: world.inventory,
    blockAt: (p) => world.blockAt(p),
    find: (origin, radius) => world.find((b) => b.name === ENDER_CHEST, { origin, radius, max: 16 }).map((q) => ({ x: q.x, y: q.y, z: q.z })),
    position: () => mob.position(),
    dimension,
    home,
    homeRadius: () => d.settings.get('homeChestRadius'),
    memory: enderMemory,
    spots: (feet) => boxSpots((q) => world.blockAt(q), feet),
    toHotbar: async (slot) => (await survivalKitOf(d.task)?.hotbarWhy(slot)) ?? 'no survival kit to move it',
    log,
  });
  if (containers) offs.push(watchEnder({ containers, inventory: world.inventory, blockAt: (p) => world.blockAt(p), dimension, memory: enderMemory }));
  // an ender chest that appears is remembered, one that is gone forgotten (the ender skill's own set down and pick-up say it themselves)
  offs.push(
    world.onBlockUpdate((p, before, after) => {
      if (ender.busy) return;
      const was = before?.name === ENDER_CHEST;
      const is = after.name === ENDER_CHEST;
      if (was && !is) enderMemory().forget(p, dimension());
      else if (is && !was) enderMemory().remember(p, dimension(), 'seen');
    }),
  );
  // the stash step's ender step (skills/container/stash.ts viaEnder, the `stashEnder` setting): an ender chest standing within
  // reach of where the job is, or the carried one with a Silk Touch pickaxe (never left behind); no walk to a remembered one
  const stashEnderAt = { needSilk: true, findR: 6, walkR: 0 } as const;
  const stashNow = stashFor(processes);
  if (stashNow)
    stashNow.ender = {
      ready: () => ender.why(stashEnderAt) === undefined && (ender.pick(stashEnderAt).near !== undefined || ender.silk()),
      room: () => enderMemory().free(),
      put: async (moves, cancelled) => {
        const pick = (): { slot: number; count: number; name: string }[] => moves.filter((m) => world.inventory.slots[m.slot]?.name === m.name).map((m) => ({ ...m, count: Math.min(m.count, world.inventory.slots[m.slot]!.count) }));
        const r = await ender.put(cancelled, pick, stashEnderAt);
        const why = r.value?.reason ?? r.reason;
        return { ok: r.ok && (r.value?.left ?? 1) === 0, ...(why ? { reason: why } : {}), moved: r.value?.moved ?? {}, ...(r.at ? { where: r.at } : {}), ...(r.pickedUp ? { pickedUp: true } : {}), ...(r.left ? { left: r.left } : {}) };
      },
    };
  const control: HomeControl = { logistics, chore, memory, start, ender, enderMemory };
  controls.set(d.task, control);
  provide(d.task, HOME_CHESTS, logistics);
  // decision 0052: the task's supply layer: carried boxes first (placed wherever the bot is: the box goes into
  // the hotbar with the survival kit, never by a walk to a home chest), then the chests at home through `!bring`'s withdrawal.
  // It shares the logistics' box state (left and standing boxes) and serial lock.
  const ops = new BoxOps({
    state: logistics.boxes.state,
    skills: logistics.skillsForBoxes(),
    inventory: world.inventory,
    blockAt: (p) => world.blockAt(p),
    position: () => mob.position(),
    keepName: () => logistics.keepName(),
    ...(d.pve ? { selectHotbar: (slot: number) => void d.pve!.hotbar.select(slot) } : {}),
    // the kit's reason when the box does not come in (the Realm said only `the box is not in the hotbar`)
    toHotbar: async (slot) => {
      const k = survivalKitOf(d.task);
      if (!k) return 'the box is not in the hotbar (no survival kit to move it)';
      const r = await k.hotbarWhy(slot);
      return typeof r === 'number' ? r : `the box is not in the hotbar: ${r}`;
    },
    log,
    label: 'supply',
    notify: (line: string) => d.chat.say(line),
    toolOk: (it) => mob.skills.digger?.toolOk(it as ItemStack) ?? true, // Track B27: a box is dug by the digger's tool rule
    bite, // Track RF49: a box step waits for a bite and holds it off
    // decision 0167: a box dug and not picked up is looked for where its item lies (off a column, on the ground below)
    boxDrops: () => [...world.entities.values()].filter((e) => e.type === 'minecraft:item' && (e.item?.name ?? '').endsWith('shulker_box')).map((e) => ({ ...e.pos })),
  });
  const supply = new Supply({ ops, inventory: world.inventory, keepName: () => logistics.keepName(), records: () => logistics.records(), withdraw: (c, req) => logistics.withdraw(c, req), owed: () => logistics.owedSlots(), serial: (fn) => logistics.exclusive(fn), log });
  setSupply(d.task, supply);
  // Track BK1: `!get bow` / `!get arrow` take from the carried boxes and the home chests before a craft (commands-get.ts)
  const getC = getControllerOf(d.task);
  // Track EC1 (decision 0175): `!get ender_chest [n]`: 8 obsidian and an eye of ender each, from the inventory, the carried
  // boxes or the chests at home (never mined or crafted for it here: the reply says what is short), then the craft
  if (getC)
    getC.enderChest = (n) => {
      const need: Record<string, number> = Object.fromEntries(Object.entries(ENDER_RECIPE).map(([k, v]) => [k, v * n]));
      const have = (item: string): { total: number; home: number; boxes: number } => {
        const a = supply.available(item);
        return { total: a.total, home: a.home, boxes: a.carried };
      };
      const short = Object.entries(need).flatMap(([k, v]) => (have(k).total < v ? [`${v - have(k).total} ${k === ENDER_EYE ? 'eye of ender' : k}`] : []));
      if (short.length) {
        const eyes = have(ENDER_EYE).total < need[ENDER_EYE]!;
        const obs = have('obsidian').total < need.obsidian!;
        const hint = [obs ? `!get obsidian ${need.obsidian! - have('obsidian').total}` : '', eyes ? 'eyes of ender I do not make: put one in a chest at home' : ''].filter(Boolean).join('; ');
        return { error: `get ender_chest: ${plural(n, 'ender chest')} take${n === 1 ? 's' : ''} ${need.obsidian} obsidian and ${plural(need[ENDER_EYE]!, 'eye')} of ender; ${short.join(' and ')} short (carried and at home): ${hint}` };
      }
      const from = [...new Set(Object.keys(need).flatMap((k) => { const h = have(k); const loose = supply.loose(k); return [...(loose > 0 ? ['what I carry'] : []), ...(h.boxes > 0 && loose < need[k]! ? ['a carried box'] : []), ...(h.home > 0 && loose + h.boxes < need[k]! ? ['the chests at home'] : [])]; }))].join(', ') || 'what I carry';
      const proc = processes.add(
        new WorkProcess(
          'get',
          `get ${n} ender_chest: crafting`,
          async (cancelled) => {
            for (const [item, v] of Object.entries(need)) {
              if (supply.loose(item) >= v) continue;
              const r = await supply.ensure(item, v, { cancelled, home: true });
              if (cancelled()) return { got: 0 };
              if (supply.loose(item) < v) return { got: 0, why: `only ${supply.loose(item)} ${item} came out${r.reason ? `: ${r.reason}` : ''}` };
            }
            const crafter = craftControlOf(d.task)?.crafter;
            if (!crafter) return { got: 0, why: 'no crafting here' };
            const before = world.inventory.count(ENDER_CHEST);
            const r = await crafter.craft(ENDER_CHEST, n, cancelled);
            const got = Math.max(0, world.inventory.count(ENDER_CHEST) - before);
            return { got, ...(got < n ? { why: r.reason === 'done' ? 'the craft made fewer' : r.reason.replace(/_/g, ' ') } : {}) };
          },
          () => mob.skills.cancel(),
        ),
      );
      return { process: proc, from, done: proc.result };
    };
  // Track RF42 (decision 0040 addendum): any one item `!get` names comes from the chests at home first near home. Gear
  // (a tool, a weapon, armour) is taken plain and loose only: an enchanted piece at home is the owner's (`!bring` takes
  // it); the boxes give no gear (a box's memory has no enchantments). A kind a build keeps is never taken (the build's
  // own `get` steps make it, as before).
  const getGear = (item: string): boolean => maxDurability(item) !== undefined || armourSlotOf(item) !== undefined;
  const getNear = (): boolean => {
    const h = home();
    const p = mob.position();
    return !!h && !!p && Math.hypot(p.x - (h.x + 0.5), p.z - (h.z + 0.5)) <= GET_HOME_NEAR;
  };
  /** Track RF58: the survival kit's wear rule (toolWearLimit, a Mending piece's reserve) for a `!get` of gear. */
  const gearOk = (): ((st: ItemStack) => boolean) => kit()?.toolOk ?? makeToolOk(() => d.settings.get('toolWearLimit'), () => d.settings.get('mendAt'));
  const getKept = (item: string): boolean => buildKeepsOf(d.task).includes(item) || buildStockOf(d.task).includes(item);
  if (getC) {
    getC.stock = {
      have: (item) => {
        const a = supply.available(item);
        if (item === 'bow' || item === 'arrow') return { loose: a.loose, boxes: a.carried, home: a.home }; // (Track BK1: from anywhere)
        if (getKept(item)) return { loose: a.loose, boxes: 0, home: 0, ...(getNear() && a.home > 0 ? { kept: a.home } : {}) }; // (Track RF58: said by the get)
        const near = getNear();
        if (!getGear(item)) return { loose: a.loose, boxes: a.carried, home: near ? a.home : 0, ...(near && a.homeBoxed ? { homeBoxed: a.homeBoxed } : {}) };
        // (Track RF59: the pieces the wear rule calls worn by their last read are not counted, and said)
        const limit = Number(d.settings.get('toolWearLimit'));
        const g = near ? homeGearCounts(logistics.records(), item, (left) => left > limit) : { plain: 0, enchanted: 0, worn: [] };
        const worn = (kit()?.armour.worn() ?? []).filter((x) => x?.name.replace(/^minecraft:/, '') === item).length;
        const homeWorn = g.worn.length ? wornWhy(item, g.worn, limit) : undefined;
        return { loose: a.loose, boxes: 0, home: g.plain, enchanted: g.enchanted, worn, ...(homeWorn ? { homeWorn } : {}) };
      },
      homeLoose: () => (getNear() ? homeLooseCounts(logistics.records(), getKept, getGear) : new Map()),
      take: (item, n) => {
        const proc = processes.add(
          new WorkProcess(
            'get',
            `get ${n} ${item}: from the stock`,
            async (cancelled) => {
              const before = world.inventory.slots.slice(0, 36).map((x) => (x && x.count > 0 ? { name: x.name, count: x.count, damage: x.damage } : undefined));
              const loose = supply.loose(item);
              // Track BK2: a bow that is not worn from the chests at home first (a carried box gives any bow, worn too)
              // (Track RF42: gear plain and loose, the most uses left first; any other item as `!bring` takes it)
              // (Track RF58: and never a piece the survival kit's wear rule calls worn: the end line says the worn ones)
              const worn: WornSeen[] = [];
              const gear = item !== 'bow' && item !== 'arrow' && getGear(item) ? { boxes: false, pick: gearPick(item, gearOk(), worn) } : undefined;
              const r = item === 'bow' ? await stockBows((o) => supply.ensure(item, loose + n, { cancelled, home: true, ...o }), supply.available(item).home, cancelled) : gear ? await supply.ensure(item, loose + n, { cancelled, home: true, ...gear }) : await supply.ensure(item, loose + n, { cancelled, home: item === 'arrow' || getNear(), extract: true, ...(item === 'arrow' ? { pick: arrowPick } : {}) }); // (far from home a carried box only: never a walk home; Track RF50: a box at home is taken out of at its chest and goes back)
              const got = Math.max(0, supply.loose(item) - loose);
              // Track RF61: what the take brought stays out of the chore's unloads for GET_KEEP_MS (set before the process
              // ends: the chore starts the moment no user process runs)
              keepGot(item, got);
              // the bow taken: one in a slot that held no bow (or another) before; else the best carried
              const slots = world.inventory.slots;
              const fresh = slots.slice(0, 36).flatMap((x, i) => (x?.name === 'bow' && (before[i]?.name !== 'bow' || before[i]?.damage !== x.damage) ? [x] : []));
              const bow = item === 'bow' && got > 0 ? (fresh[0] ?? bestCarriedBow(slots)?.item) : undefined;
              const why = got < n ? (wornWhy(item, worn, d.settings.get('toolWearLimit')) ?? r.reason) : undefined;
              // (Track RF59: the walk to the chests found the start shut in: the get ends with the words, no other step)
              const shutWhy = r.reason ?? why;
              const shut = got < n && 'shutIn' in r && r.shutIn ? { shut: true as const, ...(shutWhy ? { why: shutWhy } : {}) } : {};
              return { got, ...(bow ? { what: bowWords(bow) } : {}), ...(why ? { why } : {}), ...shut };
            },
            () => mob.skills.cancel(),
          ),
        );
        return { process: proc, done: proc.result };
      },
    };
  }

  // decision 0090, docs/inventory.md: the room chore keeps 4 inventory slots free when idle (tasks/process/room.ts)
  const kit = () => survivalKitOf(d.task);
  const numberSetting = (k: 'throwawayMin' | 'foodReserve' | 'seedReserve' | 'dropStone' | 'milkKeep' | 'fireworksKeep'): number | undefined => {
    const v = Number(d.settings.get(k));
    return Number.isFinite(v) && v >= 0 ? v : undefined;
  };
  const hostileNear = (): boolean => {
    const at = mob.position();
    if (!at) return false;
    for (const e of world.entities.values()) if (classify(e.type) === 'hostile' && Math.hypot(e.pos.x - at.x, e.pos.y - at.y, e.pos.z - at.z) <= ROOM_MOB_RANGE) return true;
    return false;
  };
  const tableNear = (): boolean => {
    const at = mob.position();
    if (!at) return false;
    const eye = { x: at.x, y: at.y + 1.62, z: at.z };
    for (let dx = -5; dx <= 5; dx++)
      for (let dy = -2; dy <= 3; dy++)
        for (let dz = -5; dz <= 5; dz++) {
          const p = { x: Math.floor(at.x) + dx, y: Math.floor(at.y) + dy, z: Math.floor(at.z) + dz };
          if (world.blockAt(p)?.name !== 'crafting_table') continue;
          const gap = (e: number, lo: number) => Math.max(lo - e, 0, e - (lo + 1));
          if (Math.hypot(gap(eye.x, p.x), gap(eye.y, p.y), gap(eye.z, p.z)) <= TABLE_REACH) return true;
        }
    return false;
  };
  let invChanged = Date.now();
  offs.push(world.inventory.onChange(() => (invChanged = Date.now())));
  const atHomeWithChests = (): boolean => !!home() && logistics.area().inside && d.settings.get('autoUnload') && logistics.records().some((r) => r.readAt > 0); // (Track RF23: the home area, where the unload starts)
  const room: RoomChore = new RoomChore({
    slots: () => roomSlotsOf(world.inventory, { keepName: logistics.keepName(), owed: logistics.owedSlots(), keepKinds: buildBoxesOf(d.task) }), // never a box the build places
    options: () => {
      const k = readKit(world.inventory);
      const reserve = numberSetting('throwawayMin');
      const food = numberSetting('foodReserve');
      const seeds = numberSetting('seedReserve');
      const milk = numberSetting('milkKeep');
      const rockets = numberSetting('fireworksKeep'); // the rocket materials of one craft round
      return {
        junk: kit()?.settings().junk ?? DEFAULT_JUNK,
        ...(k.boxSlot >= 0 ? { kitBox: k.boxSlot } : {}),
        home: atHomeWithChests(),
        stoneKeep: numberSetting('dropStone') ?? 0,
        protect: getProduce(),
        table: !!compactRunner && tableNear(),
        boxing: d.settings.get('stashShulker'),
        ...(reserve !== undefined ? { reserve } : {}),
        ...(food !== undefined ? { foodReserve: food } : {}),
        ...(seeds !== undefined ? { seedReserve: seeds } : {}),
        ...(milk !== undefined ? { milkKeep: milk } : {}),
        ...(rockets !== undefined ? { fireworksKeep: rockets } : {}),
        worn: (kit()?.armour.worn() ?? []).flatMap((x) => (x ? [x.name] : [])),
        keepMobGear: d.settings.get('keepMobGear'), // the junk rule (skills/inventory/junk.ts)
        bowGear: d.settings.get('mobBow'), // Track BK2: no arrow is junk while the bow is on
        wanted: new Set([...junkSettings().protect, ...guardedNames(world.inventory)]), // Track RF36: and what the vault's emergency box is short of
        ownedGear: ownedGearSlots(world.inventory), // Track RF36: the bot's own gear is never mob junk
      };
    },
    // the owner's commands and trips first (a user process, held or paused, keeps it off); not while a test series runs
    idle: () => processes.userProcesses().length === 0 && !respawnClaimed(d.task),
    busy: () => {
      const a = processes.active;
      // (a skill a command runs with no process of its own, `!drop` or `!place`, counts too: skills.status().busy)
      return (a !== undefined && a !== room) || (kit()?.busy ?? false) || (stashFor(processes)?.busy ?? false) || logistics.busy || mob.skills.status().busy || hostileNear();
    },
    homeFirst: () => chore.unloadDue(),
    changedAt: () => invChanged,
    merge: (from, to, count) => kit()?.merge(from, to, count) ?? Promise.resolve({ ok: false, reason: 'no survival kit' }),
    // thrown towards a free direction and walked away from (skills/inventory/thrown.ts), so the
    // stacks are not handed back when their pickup delay ends (the Realm 2026-11-16: 434 cobblestone dropped 3 times in 12 s)
    drop: async (name, count, slots) => {
      const k = kit();
      if (!k) return { ok: false, dropped: 0, reason: 'no survival kit' };
      // picked back up after a throw near here (the Realm 2026-12-01: the same cobblestone 5 times in 18 s): not again here
      if (k.thrown?.cameBack(name)) return { ok: false, dropped: 0, reason: 'it came back after the last throw here' };
      // Track RF11: spare plain bows joined into the kept one first (joinBows); the rest thrown
      const joined = name === 'bow' && slots ? await joinBows(slots) : [];
      if (joined.length > 0 && joined.length >= count) return { ok: true, dropped: 0, joined: joined.length };
      if (joined.length > 0) {
        slots = slots!.filter((s) => !joined.includes(s));
        count -= joined.length;
      }
      const r = await throwAway({
        position: () => mob.position(),
        solidAt: (p) => {
          const b = world.blockAt(p);
          return b && b.name !== 'unknown' ? b.boxes.length > 0 : undefined;
        },
        lookAt: (p) => mob.skills.lookAt(p),
        waitTicks: (n) => mob.loop.waitTicks(n),
        drop: () => k.drop(name, count, slots ? new Set(Array.from({ length: 36 }, (_, i) => i).filter((i) => !slots.includes(i))) : undefined), // a piece of mob gear from its own slot
        thrown: () => k.thrown,
        entities: () => world.entities,
        goto: (g, o) => mob.skills.goto(g, o),
        goesTo: () => processes.nextWalk?.() ?? home(), // Track RF11: away from where the bot walks next (the walk home when nothing else)
        clearOf: () => logistics.records(), // Track RF11: and away from the home's containers and the cells the chores read them from
        walksTo: homeWalks, // Track RF12 (F3): and off the ways the home chores walk between them
      });
      if (r.dropped > 0) log.info(`inventory: threw ${r.dropped} ${name}: ${r.seen} item${r.seen === 1 ? '' : 's'} seen thrown${r.away ? `, walked out of reach: ${r.away}` : ''}`);
      return joined.length > 0 ? { ...r, joined: joined.length } : r;
    },
    // the box goes down only on a cell that keeps its drop (no ledge, no water or lava, nothing falls in: kitops.ts unsafeBoxCell)
    putIn: (box, moves, cancelled) => {
      const at = mob.position();
      const f = at ? { x: Math.floor(at.x), y: Math.floor(at.y + 1e-6), z: Math.floor(at.z) } : undefined;
      const avoid = (p: Vec3): boolean => !!f && p.y === f.y && unsafeBoxCell((q) => world.blockAt(q), f, p) !== undefined;
      return supply.putInto(box, moves, { cancelled, avoid });
    },
    compact: async (item, count, cancelled) => (compactRunner ? compactRunner([{ kind: item, count }], cancelled) : undefined),
    cancel: () => mob.skills.cancel(),
    say: (line) => d.chat.say(line),
    ask: (plan) => roomAskLine(plan, { home: !!home(), chests: logistics.records().some((r) => r.readAt > 0), radius: d.settings.get('homeChestRadius'), atHome: logistics.area().inside }),
    log,
  });
  control.room = room;
  processes.add(room); // (after the construction: the manager asks wants() at once, and busy() reads `room`)

  d.chat.register({
    name: 'unload',
    tier: 'front', group: 'home', example: '!unload', auto: 'the autoUnload chore: idle at home with more than 8 stacks to put away, a full shulker box, or under 4 free slots',
    help: '[all|junk] (put my stuff into the chests at home)',
    run: ({ args, reply }) => {
      const a = (args[0] ?? '').toLowerCase();
      if (args.length > 1 || (a !== '' && a !== 'all' && a !== 'junk')) return reply('usage: !unload [all|junk]');
      if (!home()) return reply('unload: no home set (!home set)');
      const known = logistics.records().filter((r) => r.readAt > 0).length;
      if (known === 0) return reply('unload: I know no chest near home yet (!chests scan)');
      // a preset's made-up items never go into the chests
      const held = heldBySave(d.task, '!unload');
      if (held) {
        log.info(`unload: refused: ${held}`);
        return reply(`unload: not now: ${held} (!test inv restore first)`);
      }
      if (a === 'junk') {
        // decision 0137: the junk out of the home chests and thrown away
        reply(`unload junk: taking the junk out of ${known} known container${known === 1 ? '' : 's'} and throwing it away${processes.paused ? ' (held: !resume)' : ''}`);
        const p = start({ kind: 'unload', junk: true });
        const back = backFrom(); // a throw picked back up on the way is said, not counted as gone
        void p.result.then((r) => reply(r?.kind === 'unload' ? withReturned(junkCleanLine(lessReturned(r.report, back())), back()) : 'unload junk: stopped', END_LINE));
        return;
      }
      gotKeep.clear(); // (Track RF60: the owner's unload stores what a `!get` brought too)
      // Track RF8 (W12): the count includes what the unload empties out of the carried boxes first; Track RF60: counted as
      // the end line counts (the plan's items by kind over a stack), unless boxes are emptied first
      const emptied = logistics.emptied(a === 'all');
      const load = logistics.load();
      reply(unloadStartLine(emptied.boxes > 0 ? load : { ...load, stacks: logistics.planStacks(a === 'all') }, emptied, known, processes.paused));
      const p = start({ kind: 'unload', all: a === 'all' });
      const back = backFrom();
      void p.result.then((r) => {
        if (r?.kind !== 'unload') return reply('unload: stopped', END_LINE);
        // Track RF46 (Realm check 43): the game gets the short line, the panel and the log the whole one too (it was 383
        // characters in the game)
        const rep = lessReturned(r.report, back());
        const short = withReturned(unloadShort(rep), back());
        const full = withReturned(unloadLine(rep), back());
        reply(full, { ...END_LINE, end: short }); // Track RF53: the end-line rule of every job (LineTag.end)
      });
    },
  });

  d.chat.register({
    name: 'put',
    tier: 'more', group: 'home', example: '!put bundle 1 in 322 64 -56',
    help: '<item> [n] in x y z | <item> [n] in ender | slot <0..35> in x y z|ender (put carried items into that chest or barrel, or into my ender chest; nothing else moved; an elytra put is a spare, never the one I fly with)',
    run: ({ args, reply }) => {
      const inv = world.inventory;
      const a = parsePutArgs(args, (n) => inv.slots.some((st) => st?.name.replace(/^minecraft:/, '') === n) || isItemName(n));
      if ('error' in a) return reply(a.error);
      const held = heldBySave(d.task, '!put');
      if (held) return reply(`put: not now: ${held} (!test inv restore first)`);
      if (a.at === 'ender') return putEnder(a, reply); // Track EC1
      const at = a.at;
      const b = world.blockAt(at);
      if (b?.name.replace(/^minecraft:/, '') === ENDER_CHEST) return reply(`put: that is an ender chest: !put ${'slot' in a ? `slot ${a.slot}` : `${a.item} ${a.n}`} in ender`); // Track EC1
      // Track EC1 (RC34): the range first: a chest far off is not loaded, and is not said to be no chest
      const me = mob.position();
      const off = me ? Math.hypot(at.x + 0.5 - me.x, at.z + 0.5 - me.z) : 0;
      if (off > PUT_RANGE) return reply(`put: ${fmtPos(at)} is more than ${PUT_RANGE} blocks off: come nearer first`);
      if (!b) return reply(`put: ${fmtPos(at)} is not loaded for me (out of view): come nearer first`);
      if (!isHomeContainer(b.name)) return reply(`put: the ${b.name.replace(/^minecraft:/, '')} at ${fmtPos(at)} is no chest or barrel`);
      let what: string;
      let pick: () => { slot: number; count: number; name: string }[];
      if ('slot' in a) {
        const s = a.slot;
        const st = inv.slots[s];
        if (!st || st.count <= 0) return reply(`put: slot ${s} is empty`);
        what = `slot ${s} (${st.count} ${st.name})`;
        const name = st.name;
        pick = () => {
          const now = inv.slots[s];
          return now?.name === name && now.count > 0 ? [{ slot: s, count: now.count, name }] : [];
        };
      } else {
        const { item, n } = a;
        // an elytra put away is a spare: the one the flight kit puts on stays (`!put slot` names any)
        const keep = (): Set<number> => (item === 'elytra' ? new Set([elytraAtHand(inv.slots, flightKitMemoryOf(d.task).lastElytra)].filter((x) => x >= 0)) : new Set<number>());
        const first = putPick(inv.slots, item, n, keep());
        if (!first.length) {
          const any = putPick(inv.slots, item, 1);
          return reply(any.length ? `put: the only ${item} I carry is the one I fly with (slot ${any[0]!.slot}): !put slot ${any[0]!.slot} in ${fmtPos(at)} puts it all the same` : `put: I carry no ${item}`);
        }
        what = `${first.reduce((a, m) => a + m.count, 0)} ${item}`;
        pick = () => putPick(inv.slots, item, n, keep());
      }
      // Track EC1 (RC34): one line, at the end; a short start line only before a long walk or when held
      if (off > PUT_SAY_WALK || processes.paused) reply(`putting ${what} into the ${b.name.replace(/^minecraft:/, '')} at ${fmtPos(at)}${processes.paused ? ' (held: !resume)' : ` (${Math.round(off)} blocks off)`}`, 'quiet');
      const p = start({ kind: 'put', at, what, pick });
      // Track RF35: the panel's POST /api/cmd waits for it; Track RF54: nothing went in, the why first in chat (putShort)
      endAnswer(
        p.result.then((r) => {
          if (r?.kind !== 'put') return reply('put: stopped', END_LINE);
          const short = putShort(r.report, what);
          reply(putLine(r.report, what), short ? { ...END_LINE, end: short } : END_LINE);
        }),
      );
    },
  });

  /**
   * Track EC1: `!put <item> [n] in ender` / `!put slot <n> in ender`: into the bot's own ender chest (EnderOps.session: one
   * at home when in the home area, else one near, else the carried one set down and picked up again). A Mending elytra and
   * the elytra the flight kit puts on never go in (enderRefusal).
   */
  const putEnder = (a: { slot: number } | { item: string; n: number }, reply: (m: string, tag?: TagLike) => void): void => {
    const inv = world.inventory;
    const flown = (): number => elytraAtHand(inv.slots, flightKitMemoryOf(d.task).lastElytra);
    const refused = (i: number): string | undefined => {
      const st = inv.slots[i];
      return st ? enderRefusal(st, i === flown()) : undefined;
    };
    let what: string;
    let want: number;
    let done = 0; // a pre-empted put runs again for the rest only
    let pick: () => { slot: number; count: number; name: string }[];
    if ('slot' in a) {
      const s = a.slot;
      const st = inv.slots[s];
      if (!st || st.count <= 0) return reply(`put: slot ${s} is empty`);
      const no = refused(s);
      if (no) return reply(`put: ${no}`);
      what = `slot ${s} (${st.count} ${st.name})`;
      want = st.count;
      const name = st.name;
      pick = () => {
        const now = inv.slots[s];
        return now?.name === name && now.count > 0 && !refused(s) ? [{ slot: s, count: Math.min(now.count, want - done), name }] : [];
      };
    } else {
      const { item, n } = a;
      const keep = (): Set<number> => new Set(inv.slots.slice(0, 36).flatMap((st, i) => (st?.name.replace(/^minecraft:/, '') === item && refused(i) ? [i] : [])));
      const first = putPick(inv.slots, item, n, keep());
      if (!first.length) {
        const any = putPick(inv.slots, item, 1);
        return reply(any.length ? `put: ${refused(any[0]!.slot) ?? `no ${item} may go in`}` : `put: I carry no ${item}`);
      }
      want = first.reduce((x, m) => x + m.count, 0);
      what = `${want} ${item}`;
      pick = () => putPick(inv.slots, item, Math.max(0, want - done), keep());
    }
    const no = ender.why();
    if (no) return reply(`put: ${no}`);
    // one line, at the end; a short start line only before a long walk to a standing one or when held
    const use = ender.pick();
    const me = mob.position();
    const far = use.near ?? (ender.carried() > 0 ? undefined : use.far);
    const off = far && me ? Math.hypot(far.x + 0.5 - me.x, far.z + 0.5 - me.z) : 0;
    if (off > PUT_SAY_WALK || processes.paused) reply(`putting ${what} into my ender chest${processes.paused ? ' (held: !resume)' : ` (${Math.round(off)} blocks off)`}`, 'quiet');
    const moved: Record<string, number> = {};
    const p = processes.add(
      new WorkProcess(
        'put',
        `put ${what} into my ender chest`,
        async (cancelled) => {
          const r = await ender.put(cancelled, pick);
          for (const [k, v] of Object.entries(r.value?.moved ?? {})) {
            moved[k] = (moved[k] ?? 0) + v;
            done += v;
          }
          return r;
        },
        () => mob.skills.cancel(),
      ),
    );
    // (Track RF35: the end line is the command's answer: the panel's POST /api/cmd waits for it, not only 3 s)
    endAnswer(p.result.then((r) => {
      if (!r) return reply('put: stopped', END_LINE);
      const got = Object.entries(moved).filter(([, v]) => v > 0).map(([k, v]) => `${v} ${k}`);
      const where = sessionWords(r);
      const short = want - done;
      const why = r.value?.reason ?? r.reason;
      if (!got.length) return reply(`put: nothing went into ${where}${why ? `: ${why}` : ''}`, { level: 'normal', priority: 'alert' });
      reply(`put: ${got.join(', ')} into ${where}${short > 0 ? `; ${short} did not go in${why ? ` (${why})` : ''}` : ''}`, END_LINE);
    }));
  };

  d.chat.register({
    name: 'stock',
    tier: 'more', group: 'home', example: '!stock coal',
    help: '[item] | ender (what the chests at home and my ender chest hold, from memory; `!stock shulker` counts shulker boxes; `!stock ender`: my ender chest and where the ender chests I know are)',
    run: ({ args, reply }) => {
      if (args.length > 1) return reply('usage: !stock [item] | !stock ender');
      // Track EC1: `!stock ender` lists it (Track RF35: `!stock ender_chest` counts the ender chest items, as any item)
      if (enderListing(args[0])) return reply(enderStatusLine(enderMemory()));
      const h = home();
      // (Track RF60: the plain pieces the wear rule calls worn are said with their chest, as `!get` says them)
      const limit = d.settings.get('toolWearLimit');
      reply(stockLine(memory(), args[0], h ? { x: h.x + 0.5, y: h.y, z: h.z + 0.5 } : undefined, h ? d.settings.get('homeChestRadius') + 1 : Infinity, enderMemory(), (_item, left) => left <= Number(limit)));
    },
  });

  d.chat.register({
    name: 'chests',
    tier: 'more', group: 'home', example: '!chests scan', auto: 'the first time each session the bot stands near home it reads every container within homeChestRadius',
    help: '[scan | sort | unreachable | clear [all | unreachable] | label x y z <text>|none] (the containers at home by family; scan: look inside again; sort: move stacks so each chest holds one family; unreachable: the ones I cannot walk to; clear all: forget them all; clear unreachable: forget the marks only)',
    run: ({ args, reply }) => {
      const a = (args[0] ?? '').toLowerCase();
      const h = home();
      if (a === '') {
        const at = h ? { x: h.x + 0.5, y: h.y, z: h.z + 0.5 } : mob.position();
        const recs = at ? memory().near(at, d.settings.get('homeChestRadius') + 1) : memory().all();
        reply(chestsLine(recs));
        for (const line of familyLines(recs, at)) reply(line); // decision 0166: one line per family
        return;
      }
      if (a === 'scan') {
        if (args.length > 1) return reply('usage: !chests scan');
        if (!h) return reply('chests: no home set (!home set)');
        const walk = d.settings.get('homeChestWalk');
        reply(`chests: reading the containers within ${d.settings.get('homeChestRadius')} blocks of home${walk > 0 ? ` (walks of up to ${walk} blocks)` : ''}${processes.paused ? ' (held: !resume)' : ''}`);
        // the unreachable ones are probed again; every one read again (a chest read a minute ago may
        // have changed since: the owner's /replaceitem, a hopper), as the help says
        const p = start({ kind: 'scan', force: true, retry: true });
        void p.result.then((r) => {
          if (r?.kind !== 'scan') return reply('chests: scan stopped', END_LINE);
          for (const q of r.report.pending ?? []) chore.appeared(q); // read by the chore at the next idle moment
          chore.shutAt(r.report.shutIn?.at); // Track RF59: no chore scan from the same shut cell
          reply(scanLine(r.report), { ...END_LINE, end: scanShort(r.report) });
        });
        return;
      }
      if (a === 'sort') {
        // decision 0166: never while a build runs (it takes its blocks from these chests)
        if (args.length > 1) return reply('usage: !chests sort');
        if (!h) return reply('chests: no home set (!home set)');
        if (building()) return reply(sortLine({ ok: false, reason: 'building', moved: [], left: [], chests: 0, requests: 0, ms: 0 }));
        reply(`chests sort: moving stored stacks so each chest holds one family${processes.paused ? ' (held: !resume)' : ''}`);
        const p = start({ kind: 'sort' });
        void p.result.then((r) => reply(r?.kind === 'sort' ? sortLine(r.report) : 'chests sort: stopped', END_LINE));
        return;
      }
      if (a === 'unreachable') {
        // the containers the bot could not get to (at most 3 lines)
        const at = h ? { x: h.x + 0.5, y: h.y, z: h.z + 0.5 } : mob.position();
        // (Track RF61: every mark, as `!chests clear` counts them; those past the home's radius said and listed last)
        for (const line of unreachableLines(memory().all(), Date.now(), at, 3, 256, h ? d.settings.get('homeChestRadius') + 1 : undefined)) reply(line);
        return;
      }
      if (a === 'clear') {
        // Track RF60 (Realm check 56): the bare word forgot all 288 containers with no question; it now says what it would
        // forget and asks for `all`; `unreachable` takes the marks off and keeps what was read
        const what = (args[1] ?? '').toLowerCase();
        if (args.length > 2 || !['', 'all', 'unreachable'].includes(what)) return reply('usage: !chests clear [all | unreachable]');
        const r = clearChests(memory(), what === '' ? 'ask' : (what as 'all' | 'unreachable'));
        if (what === 'all') {
          chore.pending.clear();
          chore.newSession(); // the first scan of the session is due again
        }
        return reply(r);
      }
      if (a === 'label') {
        const pos = d.parseBlock(args.slice(1, 4));
        const text = args.slice(4).join(' ').trim();
        if (!pos || !text || text.length > 32) return reply('usage: !chests label x y z <text, up to 32 characters>|none');
        const mem = memory();
        let rec = mem.get(pos);
        if (!rec) {
          const b = world.blockAt(pos);
          if (!b || !isHomeContainer(b.name)) return reply(`chests: no container known at ${fmtPos(pos)}`);
          rec = unreadRecord(pos, b.name);
        }
        const next = { ...rec };
        if (text.toLowerCase() === 'none') delete next.label;
        else next.label = text.toLowerCase();
        mem.set(next);
        reply(next.label ? `chests: ${chestName(next)} labelled` : `chests: label of ${chestName(next)} removed`);
        return;
      }
      reply('usage: !chests [scan | sort | unreachable | clear [all | unreachable] | label x y z <text>|none]');
    },
  });
  d.chat.register({
    name: 'boxes',
    tier: 'more', group: 'home', example: '!boxes', auto: 'unloading at home boxes the stacks of a full chest into spare boxes and empties the bot_loot boxes',
    help: '(the spare empty shulker boxes I know, carried and in the chests, and my bot_loot boxes)',
    run: ({ args, reply }) => {
      if (args.length > 0) return reply('usage: !boxes');
      const keep = keepNameOf(d.settings.get('keepBoxName'));
      reply(boxesLine(carriedBoxes(world.inventory, keep), logistics.records(), keep));
    },
  });
  log.info(`home: !unload, !stock, !chests, !boxes ready (memory ${world.cache?.chests ? 'in the world cache' : 'in the world cache once it opens, else in memory'}, ${memory().size} remembered: ${memory().all().slice(0, 3).map((r) => chestKey(r)).join(' ')})`);
  return control;
}
