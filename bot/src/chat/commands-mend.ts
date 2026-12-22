// decision 0110, docs/dev/survival.md "Mending": the bot mends what it can, owner-only like every command:
//   !mend [status]       which pieces have Mending and their wear, which do not (a worn-out piece without it cannot be mended)
//   !mend [<piece>] [min] experience gathered on purpose until every damaged Mending piece is mended (worst first) or the
//                        one piece named is, the time bound (default 15 min) or no source left (tasks/process/mend.ts)
//   !mend stop           the job and its step
// Also wired here: the hand (tasks/mend-hand.ts) that holds a carried damaged Mending piece at each furnace take (the
// cooker's hook) and while orbs near come with the hand free (setting mendOnTheWay, default on), and after each ore of a
// `!mend` mine step (the miner's hook). Registered by the afk task after the smelt commands (the cooker, the furnaces).
import { wireNetherTrip } from './commands-nether-trip.ts'; // Track NQ1
import { owedFileOf, tripsFileOf } from '../tasks/process/nether-owed.ts'; // Track RF19, PF1
import { queueFileOf } from './commands-queue.ts';
import { NETHER_STAY_MAX, NETHER_STAY_MIN, type NetherStep } from '../tasks/nether-trip.ts';
import type { TagLike } from '../core/levels.ts';
import { canHarvestCarried } from '../skills/craft/table-spot.ts';
import { fuelValue, rawFoodCounts } from '../skills/food/finder.ts';
import { fuelItems } from '../skills/food/smelt.ts';
import { setAfterOre } from '../skills/mine/wire.ts';
import { isExposed } from '../skills/mine/seen.ts';
import { elytraMax, elytraWornLimit, flightKitMemoryOf, readKit } from '../skills/fly/kit.ts';
import { tripCover, tripPart } from '../skills/fly/wear.ts';
import { tripNeed, XP_TRIP_NEAR } from '../tasks/xp-plan.ts';
import type { TripMend, TripStock } from '../tasks/process/readiness.ts';
import { elytraControlOf } from './commands-elytra.ts';
import { supplyOf } from '../skills/supply/supply.ts';
import { gearPieces, mendStatusLine, USES_PER_XP } from '../skills/survival/mend.ts';
import { HOLD_MAX_TICKS, MEND_THREAT, MendHand } from '../tasks/mend-hand.ts';
import { ledgerLine, LEDGER_KEEP_MS, MendLedger, xpTotal, type LedgerState } from '../tasks/mend-ledger.ts';
import { choreThreat, dropsThreat, fightThreatDeps, holdThreat, nearHostile, walkThreat, type HoldThreatDeps } from '../tasks/mend-threat.ts';
import { DAWN, DAY_TICKS, DUSK, isNight, timeOfDay } from '../tasks/night.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import type { Process } from '../tasks/process/manager.ts';
import type { SmeltJobResult } from '../tasks/process/smelt.ts';
import { registerGoal } from '../tasks/goals.ts';
import { MEND_STOP_HOLD_MS, MEND_CHORE_HOME, MEND_CHORE_ITEMS_HOUR, MEND_HOME_FUEL, MEND_CHORE_MINUTES, MEND_SMELT_MAX, MEND_CHORE_SHARE, MendChore, MendJob, ORE_XP, parseMendArgs, postCheck, postWithinGround, SMELT_XP, TripMendProcess, type MendJobDeps, type MendReport, type MendSourceState, type MendStep, type PostInput, type PostResult } from '../tasks/process/mend.ts';
import { dimensionName } from '../world/dimension.ts';
import type { ItemStack, Vec3 } from '../world/types.ts';
import { isChoreTime } from './commands-food.ts';
import { plural } from '../core/style.ts';
import { respawnClaimed } from '../skills/test/recovery.ts';
import { heldBySave } from '../skills/test/guard.ts';
import type { ChatLine } from '../core/text.ts';
import { OBTAIN_ABORT_ON } from './commands-kit.ts';
import { foodControllerOf } from './commands-food.ts';
import { homeAreaOf, homeControlOf } from './commands-home.ts';
import { choreArea } from '../tasks/home-area.ts'; // Track RF23
import { smeltControlOf, smeltLine } from './commands-smelt.ts';
import { survivalKitOf } from './commands-survival.ts';
import { repairControlOf } from './commands-repair.ts'; // Track K9: the pieces the build's upkeep parked at home
import { enchantLevel, hasMending, maxDurability } from '../skills/survival/tools.ts';
import { throwSpots } from '../skills/inventory/thrown.ts';
import { findFishSpot, Fisher, FISH_ROD, rodSlot, type FishCells, type FishSpot } from '../skills/fish/fisher.ts';
import { classAt, worldSource } from '../skills/terrain/query.ts';
import { PenGateGuard } from '../skills/food/gate.ts';
import { END_LINE } from '../core/levels.ts'; // Track RF53: job end lines

/** Ores within this many blocks of the bot are a `!mend` source. */
export const MEND_ORE_NEAR = 24;
/** The walk to orbs that lie: this many ticks at most (5 s). */
export const WALK_TICKS = 100;
/** the post ends when the bot has been farther than POST_HOME_NEAR from home this long (a fight's chase). */
const POST_AWAY_MS = 30_000;
/** A step's process must appear within this long of its command. */
const START_MS = 5000;
const POLL_MS = 250;
/** Track RF10 (W5): the guard's walk to a fight's drops is judged over this many ticks (the collect's own bound). */
const DROPS_TICKS = 200;
/** Track XP1: water within this many blocks of home (or of the bot with no home) is a place to fish. */
export const MEND_FISH_NEAR = 24;
/** Track XP1: with `mendTrips` on, water this far off is a place to fish too (out of the home's reach: `far`). */
export const MEND_FISH_FAR = 64;
/** Track XP1: the Lure enchantment's id (Bedrock). */
const LURE = 24;
/** Track XP1: a trip's mend runs this many minutes at most. */
const MEND_TRIP_MINUTES = 15;
/** Track XP1: a place to fish found is kept this long before it is looked for again (ms). */
const FISH_SPOT_MS = 60_000;
/** Track XP1: a cast that threw no hook, lost it, landed it on dry ground or had no bite this many times running: the place does not work. */
const FISH_MISSES = 3;
/** The body this far (blocks) off its bank cell is walked back before the next cast. */
const FISH_STAND_OFF = 1.2;
/** Track XP1: a rod in the chests at home is priced with this many uses (its wear is read at the chest). */
const ROD_HOME_USES = 64;

export interface MendControl {
  hand: MendHand;
  job(): MendJob | undefined;
  /** the autoMend chore. */
  chore: MendChore;
  status(): string;
  /** Where the points the bot picked up went (tasks/mend-ledger.ts). */
  ledger: MendLedger;
  /** The hold rule now (tasks/mend-threat.ts): what would stop a hold, or undefined (tests, the log). */
  threat(): { why: string; pending: boolean } | undefined;
}

const controls = new WeakMap<object, MendControl>();

/** The mend control of a task (tests, `!status`). */
export function mendControlOf(task: object): MendControl | undefined {
  return controls.get(task);
}

/** Track RF19: the CLI values (the config file locates the note of what trips left at home, beside the queue's). */
export interface MendExtra {
  values?: Readonly<Record<string, unknown>>;
  /** A file of its own for the note (tests). */
  owedFile?: string;
  /** Track PF1: a file of its own for the trips' memory (tests; with `owedFile` alone: memory only). */
  tripsFile?: string;
}

export function registerMendCommands(d: CommandDeps, extra: MendExtra = {}): MendControl | undefined {
  const { pve, world, mobility, processes } = d;
  if (!pve || !world || !mobility || !processes) {
    d.chat.register({ name: 'mend', help: '(needs walking)', run: ({ reply }) => reply(d.needsWalking('mend')) });
    return undefined;
  }
  const task = d.task;
  const log = d.log;
  const inv = world.inventory;
  const limits = (): { toolWearLimit: number; mendAt: number } => ({ toolWearLimit: d.settings.get('toolWearLimit'), mendAt: d.settings.get('mendAt') });
  const pieces = () => {
    const s = limits();
    return gearPieces(inv, s.toolWearLimit, s.mendAt);
  };
  // the hold rule (tasks/mend-threat.ts): a hostile that can hurt the bot during a hold, by the fight's own tests (its
  // mob tracker, the planner's grid for lines of sight, the guard's path probes); the strict rule where the body walks away
  const threatDeps: HoldThreatDeps = fightThreatDeps(world, pve);
  const threat = () => holdThreat(threatDeps, mobility.loop.state.pos, HOLD_MAX_TICKS);
  const near = (): string | undefined => nearHostile(threatDeps, mobility.loop.state.pos, MEND_THREAT);
  // Track RF12 (F2): a step that stands at its source (the bank, the ore) stops for a hostile within 16 that can reach
  // the bot or hurt it from where it is (choreThreat), not for drowned in water they cannot leave; a walker whose way
  // is not known yet stops it only near (the rule's own `pending`)
  const reaches = (): string | undefined => {
    const t = choreThreat(threatDeps, mobility.loop.state.pos, MEND_THREAT);
    return t === undefined || t.pending ? undefined : t.why;
  };
  // the walk to orbs that lie: with no hostile within 16 as before; with some, only when the hold rule's tests
  // over the hold and the walk (walkThreat) find none of them able to reach or shoot the bot or the orbs
  const walkBlocked = (to: Vec3): { why: string; pending?: boolean } | undefined => {
    // Track RF31: not into a pen past its crowded gate (the walk waited there 5 s after each pen job on the Realm)
    const guard = mobility.skills.nav.gateGuard;
    // Track RF64: nor into or out of a pen at all (RC60: the walk to orbs left a pen by its gate and a sheep went out)
    const across = guard instanceof PenGateGuard ? guard.across(mobility.loop.state.pos, to) : undefined;
    if (across) return { why: across };
    const penned = guard instanceof PenGateGuard ? guard.behindCrowded(to, mobility.loop.state.pos) : undefined;
    if (penned) return { why: penned };
    // Track RF34: nor into a place no walk climbs out of (a clear's pit once its stair is gone)
    const trap = mobility.skills.noWayBack(mobility.loop.state.pos, to);
    if (trap) return { why: trap };
    const n = near();
    if (!n) return undefined;
    const t = walkThreat(threatDeps, mobility.loop.state.pos, to, HOLD_MAX_TICKS + WALK_TICKS, MEND_THREAT);
    if (t) return { why: t.why, ...(t.pending ? { pending: true } : {}) };
    log.info(`mend: the walk to the orbs with ${n}: none within ${MEND_THREAT} can reach me or the orbs`);
    return undefined;
  };
  // Track RF10 (F2): a walk home under way (the home process in control, also while it plans or waits for the world
  // round home: the navigator is idle then)
  const homeRuns = (): boolean => {
    const p = processes.active;
    return p?.name === 'home' && !p.done;
  };
  // Track RF10 (W5): the guard's walk to a fight's drops by the one rule of the walk to a kill's orbs (walkThreat over
  // the collect's time, from the bot to where the kill fell): a drowned in a lake within 16 that cannot reach the bot or
  // the drops no longer keeps the collect (and its junk throw) from running while the watcher's walk goes there
  pve.dropsBlocked = (killed) => {
    const t = dropsThreat(threatDeps, mobility.loop.state.pos, killed, DROPS_TICKS, MEND_THREAT);
    if (t) log.info(`guard: no walk to the drops: ${t.why}`);
    return t !== undefined; // (a probe still running: no walk)
  };
  // Track RF10 (W5): what the inventory held before the watcher's walk to orbs (the junk it picks up goes after)
  let orbWalkFrom: Map<string, number> | undefined;
  // Track FR7 (W2): who took the body from the watcher (a trip that owns it, RF11's own(); a user process): its hold
  // ends and its walk to the orbs stops (the Realm: a walk begun 0.1 s before `!fly` went on through the takeoff)
  const bodyTaken = (): string | undefined => {
    const trip = processes.ownedBy;
    if (trip) return `a trip took the body (${trip})`;
    // Track M15 (F1): every survival step (the flight on foot, the shell: walled in, stayed in, taken down) as a trip
    const step = pve.survivalHolds();
    if (step) return `${step} took the body`;
    const job = processes.userProcesses()[0];
    return job ? `a job took the body (${job.name})` : undefined;
  };
  const hand = new MendHand({
    inventory: inv,
    select: (slot) => void pve.hotbar.select(slot),
    swap: (a, b) => survivalKitOf(task)?.swapSlots(a, b) ?? Promise.resolve({ ok: false, reason: 'no survival kit' }),
    move: (a, b) => survivalKitOf(task)?.moveSlot(a, b) ?? Promise.resolve({ ok: false, reason: 'no survival kit' }),
    entities: () => world.entities,
    position: () => mobility.loop.state.pos,
    walkTo: async (p) => {
      orbWalkFrom = pve.junkSnapshot();
      // (Track FR7, W2: stopped the tick a trip or a job takes the body; a walk of theirs started since replaced it already)
      let off: (() => void) | undefined;
      off = mobility.loop.onBeforeStep(() => {
        const why = bodyTaken();
        if (!why || !off) return;
        off();
        off = undefined;
        log.info(`mend: the walk to the orbs stopped: ${why}`);
        mobility.skills.nav.cancel();
      });
      try {
        return (await mobility.skills.goto({ type: 'near', p, r: 0.8 }, { allowBreak: false, timeoutTicks: WALK_TICKS })).ok;
      } finally {
        off?.();
      }
    },
    afterWalk: async () => {
      const from = orbWalkFrom;
      orbWalkFrom = undefined;
      if (from) await pve.throwPickedJunk(from, 'on the walk to the orbs');
    },
    throws: () => throwSpots(survivalKitOf(task)?.thrown, world.entities), // Track RF9 (F5): no walk onto the bot's own throws
    threat,
    near,
    walkBlocked,
    handFree: () => {
      const s = mobility.loop.state;
      // no user process (a job's own steps hold at their takes; a mine or a walk keeps its hand), no fight, no walk, the
      // kit idle; Track RF10 (F2): no walk home either, also while it plans or waits for the world round home (homeWalk)
      // (Track FR7, W2: nor a trip that owns the body between its steps)
      return s.ready && !s.gliding && world.self.health > 0 && bodyTaken() === undefined && !pve.combat.busy && !mobility.skills.nav.busy && !(survivalKitOf(task)?.busy ?? false) && !homeRuns();
    },
    taken: bodyTaken,
    // Track K12 (`fightOrbs`): the walk home after a fight waits for the fight's orbs; the walk to its drops holds the piece
    homeWalk: () => {
      if (!d.settings.get('fightOrbs')) return false;
      const s = mobility.loop.state;
      const p = processes.active;
      return p?.name === 'home' && !p.done && s.ready && !s.gliding && world.self.health > 0 && processes.userProcesses().length === 0 && !pve.combat.busy && !(survivalKitOf(task)?.busy ?? false);
    },
    pauseHome: () => {
      for (const p of processes.find('home')) processes.stop(p, 'replaced');
    },
    resumeHome: () => void pve.returnHome('mend: the orbs taken', { timeoutTicks: 2400, ifIdle: true }),
    dropWalk: () => {
      const s = mobility.loop.state;
      return d.settings.get('fightOrbs') && pve.collecting && s.ready && !s.gliding && world.self.health > 0 && processes.userProcesses().length === 0 && !pve.combat.busy && !(survivalKitOf(task)?.busy ?? false);
    },
    settings: () => ({ on: d.settings.get('mendOnTheWay'), ...limits() }),
    waitTicks: (n) => mobility.loop.waitTicks(n),
    log,
  });
  // the furnace's takes (the cooker of the food commands)
  const cooker = foodControllerOf(task)?.d.cooker;
  cooker?.setMend({
    before: () => hand.prepare(),
    take: async (h, act) => {
      const prep = h as Awaited<ReturnType<MendHand['prepare']>>;
      if (!prep) return act();
      const r = await hand.hold(prep, 'furnace', act);
      return r.value as Awaited<ReturnType<typeof act>>;
    },
    after: (h) => hand.finish(h as Awaited<ReturnType<MendHand['prepare']>>),
  });
  // after each ore of a `!mend` mine step
  setAfterOre(world, () => hand.afterOre());
  // the piece in the hand as the ore's break goes out (its orbs come before the dig's answer is back)
  mobility.skills.digPredict = (block) => {
    if (ORE_XP[block] !== undefined) hand.preselect();
  };
  // Track K12: where the points the bot picks up go (`!mend status`, the job's end line)
  const ledger = new MendLedger();
  const ledgerState = (): LedgerState => {
    if (hand.busy) return 'held';
    if (pve.combat.busy) return 'fight';
    if (mobility.skills.nav.busy) return 'walk';
    if (processes.userProcesses().length > 0) return 'job';
    return threat() ? 'refused' : 'idle';
  };
  const offGone = world.entityTracker.onRemove((e) => {
    if (e.type.endsWith('xp_orb')) ledger.orbGone(e.runtimeId, e.pos, mobility.loop.state.pos, Date.now());
  });
  const offTick = mobility.loop.onBeforeStep(() => {
    hand.tick();
    const orbs: { id: bigint; pos: Vec3 }[] = [];
    for (const e of world.entities.values()) if (e.type.endsWith('xp_orb')) orbs.push({ id: e.runtimeId, pos: e.pos });
    const self = world.self;
    ledger.tick({ now: Date.now(), xp: self.level === undefined ? undefined : xpTotal(self.level, self.xpProgress ?? 0), pieces: pieces().filter((p) => p.mending), orbs, me: mobility.loop.state.pos, state: ledgerState });
  });

  // ---- Track XP1: fishing for experience (skills/fish/fisher.ts) ----------------------------------------------------------
  const cells: FishCells = (() => {
    const src = worldSource(world);
    return (x, y, z) => classAt(src, x, y, z);
  })();
  const fisher = new Fisher({ loop: mobility.loop, source: d.conn, inventory: inv, select: (slot) => void pve.hotbar.select(slot), entities: () => world.entities, cells, log });
  /** The places found (or none) by where they were looked for and how far, kept FISH_SPOT_MS. */
  const spotMemo = new Map<string, { at: number; spot: FishSpot | undefined }>();
  /** A place to fish within `r` of `around` (kept FISH_SPOT_MS; a place that did not work is not offered again for an hour). */
  const fishSpot = (around: Vec3, r: number): FishSpot | undefined => {
    const key = `${Math.floor(around.x)},${Math.floor(around.y)},${Math.floor(around.z)},${r}`;
    const now = Date.now();
    const kept = spotMemo.get(key);
    if (kept && now - kept.at < FISH_SPOT_MS) return kept.spot;
    // (Track RF27: a stand whose casts did not reach the water, and the cells beside it, left for the hour: the next stand
    // of the same water is offered)
    const spot = findFishSpot(cells, around, r, 8, (p) => {
      for (const [k, b] of badSpots) {
        if (b.until <= now) badSpots.delete(k);
        else if (Math.abs(b.at.x - p.x) <= 1 && Math.abs(b.at.z - p.z) <= 1 && Math.abs(b.at.y - p.y) <= 1) return true;
      }
      return false;
    });
    spotMemo.set(key, { at: now, spot });
    return spot;
  };
  /** Stands whose casts did not reach the water, until when (ms). */
  const badSpots = new Map<string, { at: Vec3; until: number }>();
  const rodOk = (s: ItemStack): boolean => survivalKitOf(task)?.toolOk(s) ?? true;
  const fishing = (): MendSourceState['fish'] => {
    const home = task.home?.get();
    const me = mobility.loop.state.pos;
    // (Track XP2: farther than MEND_FISH_FAR from home, the water near the bot: a trip mends first only near its start;
    // a place out of the home's reach is `far`, a mendTrips source)
    const awayFromHome = home !== undefined && Math.hypot(me.x - (home.x + 0.5), me.z - (home.z + 0.5)) > MEND_FISH_FAR;
    const around = home && !awayFromHome ? { x: home.x + 0.5, y: home.y, z: home.z + 0.5 } : me;
    const trips = d.settings.get('mendTrips');
    const spot = fishSpot(around, MEND_FISH_NEAR) ?? (trips ? fishSpot(around, MEND_FISH_FAR) : undefined);
    if (!spot) return undefined;
    const slot = rodSlot(inv.slots, rodOk);
    const rod = slot === undefined ? undefined : inv.slots[slot];
    const s = supplyOf(task);
    const homeRod = !rod && s && (homeControlOf(task)?.logistics.inReach().inReach ?? false) && s.available(FISH_ROD).home > 0;
    if (!rod && !homeRod) return undefined;
    const uses = rod ? Math.max(0, (maxDurability(FISH_ROD) ?? 384) - (rod.damage ?? 0) - d.settings.get('toolWearLimit')) : ROD_HOME_USES;
    const stand = { x: spot.stand.x + 0.5, z: spot.stand.z + 0.5 };
    const far = home ? Math.hypot(stand.x - (home.x + 0.5), stand.z - (home.z + 0.5)) > MEND_FISH_NEAR : false;
    // Track RF12 (W4): a rod at home is priced by its Lure as the chest memory read it (a Lure III rod was priced plain)
    return { stand: spot.stand, water: spot.water, ...(spot.aim ? { aim: spot.aim } : {}), walk: Math.hypot(stand.x - me.x, stand.z - me.z), rod: rod ? 'carried' : 'home', uses, lure: rod ? enchantLevel(rod, LURE) : homeRodLure(), ...(far ? { far } : {}) };
  };
  /** Track RF12 (W4): the best Lure of the rods in the chests at home (ChestRecord.lure, the chest memory's last read). */
  const homeRodLure = (): number => Math.max(0, ...(homeControlOf(task)?.logistics.records() ?? []).filter((r) => (r.contents[FISH_ROD] ?? 0) > 0).map((r) => r.lure ?? 0));
  /** The rod into a hotbar slot that is not the job's piece's (a move into an empty one, else a swap). */
  const rodInHand = async (): Promise<number | undefined> => {
    const slot = rodSlot(inv.slots, rodOk);
    if (slot === undefined || slot < 9) return slot;
    const kit = survivalKitOf(task);
    if (!kit) return undefined;
    for (let i = 0; i < 9; i++) if (!inv.slots[i]) return (await kit.moveSlot(slot, i)).ok ? i : undefined;
    for (let i = 0; i < 9; i++) {
      const it = inv.slots[i];
      if (i !== inv.selected && it && maxDurability(it.name) === undefined && it.name !== 'firework_rocket') return (await kit.swapSlots(i, slot)).ok ? i : undefined;
    }
    return undefined;
  };
  /** Fish a step's catches: the rod (carried, or out of the chests at home), the walk to the bank, the casts. */
  const fish = async (step: Extract<MendStep, { kind: 'fish' }>, stop: () => boolean): Promise<{ n: number; why: string }> => {
    const cancelled = (): boolean => stop() || (job ?? tripJob ?? chore.current)?.aborted !== undefined;
    if (rodSlot(inv.slots, rodOk) === undefined && step.rodHome) {
      const s = supplyOf(task);
      // (Track RF12, W4: the rod with the most Lure first, then the least worn)
      if (s) await s.ensure(FISH_ROD, s.loose(FISH_ROD) + 1, { home: true, boxes: false, cancelled, pick: { accept: (st) => rodOk(st), rank: (st) => 1000 * enchantLevel(st, LURE) - (st.damage ?? 0) } });
      if (cancelled()) return { n: 0, why: 'stopped' };
    }
    if (rodSlot(inv.slots, rodOk) === undefined) return { n: 0, why: 'no fishing rod (carried or in the chests at home)' };
    const at = `${step.stand.x} ${step.stand.y} ${step.stand.z}`;
    /** The body on the bank cell (a hold's walk or a push can move it off): walked back to when off it. */
    const onStand = (): boolean => {
      const me = mobility.loop.state.pos;
      return Math.hypot(me.x - (step.stand.x + 0.5), me.z - (step.stand.z + 0.5)) <= FISH_STAND_OFF && Math.abs(me.y - step.stand.y) < 1;
    };
    const toStand = async (): Promise<string | undefined> => {
      const walk = await mobility.skills.goto({ type: 'block', p: step.stand }, { allowBreak: false, timeoutTicks: 1200 });
      return walk.ok ? undefined : `could not walk to the water at ${at} (${walk.reason ?? 'no way'})`;
    };
    const first = await toStand();
    if (cancelled()) return { n: 0, why: 'stopped' };
    if (first) return { n: 0, why: first };
    let hot = await rodInHand();
    if (hot === undefined) return { n: 0, why: 'no hotbar slot for the fishing rod' };
    let n = 0;
    let misses = 0;
    let rodMiss = 0;
    while (n < step.n && !cancelled()) {
      if (inv.slots[hot]?.name !== FISH_ROD) {
        // (a hold or a fight moved it, or it broke)
        if (rodSlot(inv.slots, rodOk) === undefined) return { n, why: 'the fishing rod is worn out or gone' };
        hot = await rodInHand();
        if (hot === undefined) return { n, why: 'no hotbar slot for the fishing rod' };
      }
      const t = reaches();
      if (t) return { n, why: `a hostile (${t})` };
      if (hand.busy) {
        await mobility.loop.waitTicks(5);
        continue;
      }
      if (!onStand()) {
        const back = await toStand();
        if (cancelled()) break;
        if (back) return { n, why: back };
      }
      const c = await fisher.cast(hot, step.aim ?? step.water, {
        cancelled: () => cancelled() || reaches() !== undefined,
        // the piece into the hand the tick after the reel, held while the catch's orbs come
        afterReel: async () => {
          hand.preselect();
          await hand.catchOrbs('fish', true);
        },
      });
      if (c.bite) {
        n++;
        misses = 0;
        log.debug(`fish: a bite after ${(c.ms / 1000).toFixed(1)} s (catch ${n} of ${step.n})`);
        continue;
      }
      if (c.why === 'cancelled') break;
      const hook = c.hook ? ` (the hook at ${c.hook.x.toFixed(1)} ${c.hook.y.toFixed(1)} ${c.hook.z.toFixed(1)})` : '';
      log.info(`fish: ${c.why === 'no bite' ? `no bite in ${Math.round(c.ms / 1000)} s` : c.why} from ${at}${hook}`);
      // (a hook a hold took in, the hand leaving the rod, says nothing of the place: no miss)
      if (c.why === 'no hook' || c.why === 'the hook is gone' || c.why === 'not in the water' || c.why === 'no bite') {
        misses++;
        if (misses >= FISH_MISSES) {
          badSpots.set(`${step.stand.x},${step.stand.y},${step.stand.z}`, { at: { ...step.stand }, until: Date.now() + 3_600_000 });
          spotMemo.clear();
          return { n, why: `the casts do not reach the water from ${step.stand.x} ${step.stand.y} ${step.stand.z}` };
        }
      } else if (c.why === 'the rod is gone') {
        rodMiss++;
        if (rodMiss >= FISH_MISSES) return { n, why: 'the fishing rod could not be used' };
        await mobility.loop.waitTicks(10);
      }
    }
    return { n, why: n >= step.n ? plural(n, 'catch', 'catches') : cancelled() ? 'mended or stopped' : 'stopped' };
  };
  /** Track RF23: the home area (HomeLogistics.area: the home point's reach and its containers' and anvil's), every chore's rule. */
  const area = homeAreaOf(task);
  /** Seconds until the night at home (0: night now), by the server's clock; undefined: not known or not at home. */
  const nightIn = (): number | undefined => {
    const t = pve.timeOfDay();
    const home = task.home?.get();
    if (t === undefined || !home || dimensionName(world.self.dimension) !== 'overworld') return undefined;
    const me = mobility.loop.state.pos;
    if (!choreArea(area(), home, me, d.settings).inside) return undefined;
    const tod = timeOfDay(t);
    if (tod >= DUSK && tod < DAWN) return 0;
    return ((DUSK - tod + DAY_TICKS) % DAY_TICKS) / 20;
  };
  /** The trip readiness's job (Track XP1), while it runs. */
  let tripJob: MendJob | undefined;
  /**
   * Track XP1: the chore's and the trip's ore step (no user command to dispatch): the nearest exposed ores of `block`
   * near, walked to and dug one by one with the piece in the hand at each break (digPredict, afterOre), `n` at most.
   */
  const mineInline = async (block: string, n: number, cancelled: () => boolean): Promise<string> => {
    const blockAt = (p: Vec3): ReturnType<typeof world.blockAt> => world.blockAt(p);
    const area = mobility.skills.nav.breakRules().protectedArea;
    const inBase = (p: Vec3): boolean => !!area && Math.hypot(p.x + 0.5 - area.x, p.y + 0.5 - area.y, p.z + 0.5 - area.z) <= area.r;
    const failed = new Set<string>();
    let got = 0;
    let why = '';
    while (got < n && !cancelled()) {
      const t = reaches();
      if (t) {
        why = `a hostile (${t})`;
        break;
      }
      const me = mobility.loop.state.pos;
      const cands = world.find((b, q) => b.name === block && !inBase(q) && !failed.has(`${q.x},${q.y},${q.z}`) && isExposed(blockAt, q), { origin: me, radius: MEND_ORE_NEAR, max: 16 });
      const at = [...cands].sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z) - Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z))[0];
      if (!at) {
        why = `no more ${block} in sight near`;
        break;
      }
      const w = await mobility.skills.goto({ type: 'getToBlock', p: at }, { timeoutTicks: 600 });
      if (cancelled()) break;
      if (!w.ok) {
        failed.add(`${at.x},${at.y},${at.z}`);
        continue;
      }
      const r = await mobility.skills.dig(at, { requireHarvest: true });
      if (!r.ok) {
        failed.add(`${at.x},${at.y},${at.z}`);
        continue;
      }
      got++;
      await hand.afterOre();
      await mobility.skills.collect(4, 60);
    }
    log.info(`mend: mined ${got} ${block}${why ? ` (${why})` : ''}`);
    return got > 0 ? `mined ${got} ${block}` : `mine: ${why || 'none mined'}`;
  };

  // ---- Track NQ1: the trip to the Nether for quartz (chat/commands-nether-trip.ts; `mendNether`, `!mend nether`) ---------
  // (Track RF19: the trip's return chore: idle as the mend chore is, and never while a `!mend` job holds the body)
  const nether = wireNetherTrip(d, hand, pieces, {
    file: extra.owedFile ?? owedFileOf(queueFileOf(extra.values)),
    tripsFile: extra.tripsFile ?? (extra.owedFile ? undefined : tripsFileOf(queueFileOf(extra.values))), // Track PF1
    idle: () => job === undefined && tripJob === undefined && !chore.running && !respawnClaimed(task) && !heldBySave(task, 'the return of what a trip left at home') && !pve.combat.busy && !(survivalKitOf(task)?.busy ?? false),
    threat: () => {
      const t = choreThreat(threatDeps, mobility.loop.state.pos, MEND_CHORE_HOME);
      return t === undefined || t.pending ? undefined : t.why;
    },
  });
  /** the mend job's `nether` step: a typed job waits for the trip (its end asks it back); the chore hands the body to it. */
  const netherStep = async (line: ChatLine | undefined, step: NetherStep, stop: () => boolean): Promise<{ n: number; why: string; own?: boolean; uses?: number; usesLine?: string; left?: string }> => {
    const running = nether?.current();
    // Track RF19: a typed job adopts the trip under way (the chore's): it waits for it and counts it (RC19: it said `a
    // trip to the Nether runs already`, counted +0, and its next step's walk cut the trip short)
    if (running && line) log.info(`mend: the trip to the Nether under way is this job's step: waiting for it (for the ${running.mending ?? 'piece'})`);
    else if (!nether || running) return { n: 0, why: nether ? 'a trip to the Nether runs already' : 'no trip' };
    let p = running;
    if (!p) {
      const no = nether!.refusal({ want: hand.want, minutes: step.minutes }); // (RC16 fault 4: no failed job for a refusal)
      if (no) return { n: 0, why: `the trip to the Nether: ${no}` };
      p = nether!.start({ want: hand.want, minutes: step.minutes });
    }
    if (!line) return { n: 0, why: 'the trip to the Nether for quartz runs as its own job', own: true };
    while (!p.done) {
      if (stop()) p.wrapUp('the mend job ended');
      await mobility.loop.waitTicks(10);
    }
    const r = await p.result;
    // (Track RF18, F4: the trip's own count of the uses gained, every piece's: one count with its line)
    // (Track RF21: and what it left at home, for the job's end line)
    return { n: r.quartz, why: r.line, ...(r.refused ? {} : { uses: r.usesAll, usesLine: r.usesLine }), ...(r.left ? { left: r.left } : {}) };
  };

  // ---- the job ----------------------------------------------------------------------------------------------------------
  let job: MendJob | undefined;
  let stepProcess: Process | undefined;
  let dispatching = false;
  let lastReply: ((m: string) => void) | undefined;
  const say = d.chat.say.bind(d.chat);
  d.chat.say = (m, tag) => {
    if (!m.startsWith('mend')) lastReply?.(m);
    return say(m, tag);
  };
  const offCommand = d.chat.onCommand((e) => {
    if (e.kind !== 'run' || dispatching || !job || job.aborted) return;
    if (e.name === 'mend' || !OBTAIN_ABORT_ON.has(e.name)) return;
    job.aborted = `!${e.name}`;
    if (stepProcess && !stepProcess.done) processes.stop(stepProcess, 'stopped');
  });
  const carried = (): Map<string, number> => {
    const m = new Map<string, number>();
    for (const s of inv.slots.slice(0, 36)) if (s && s.count > 0) m.set(s.name, (m.get(s.name) ?? 0) + s.count);
    return m;
  };
  // ---- the post (mendPost) -------------------------------------------------------------------------------------
  const night = (): boolean | undefined => {
    const t = pve.timeOfDay();
    return t === undefined ? undefined : isNight(t);
  };
  const nightProcess = () => processes.find('night')[0];
  const postInput = (): PostInput => {
    const home = task.home?.get();
    const me = mobility.loop.state.pos;
    const chest = inv.window(120)?.slots[1]?.name ?? '';
    const np = nightProcess();
    const nightRules = pve.d.night?.wantsShelter() ? 'the night shelter' : np && processes.active === np ? 'the bed' : undefined;
    return {
      dimension: dimensionName(world.self.dimension),
      night: night(),
      guard: pve.guard.on,
      blade: pve.carriesBlade(),
      chestplate: chest.endsWith('chestplate'),
      health: pve.health(),
      food: pve.food(),
      nightRules,
      ...(home ? { home: Math.hypot(me.x - (home.x + 0.5), me.z - (home.z + 0.5)) } : {}),
    };
  };
  const post = (): ReturnType<typeof postCheck> | undefined => {
    if (!d.settings.get('mendPost')) return night() ? { ok: false, why: 'mendPost is off' } : undefined;
    return postCheck(postInput());
  };
  const stand = async (stop: () => string | undefined): Promise<PostResult> => {
    const t0 = Date.now();
    const k0 = pve.stats.kills;
    const f0 = pve.stats.flees;
    const res = (why: string): PostResult => ({ kills: pve.stats.kills - k0, why, ms: Date.now() - t0 });
    log.info(`mend: at the post by night (${postInput().home !== undefined ? 'home' : 'here'}): guard and the reflex kill what comes`);
    // (a guard fight takes the bot off home and walks it back: away from home ends the post only after POST_AWAY_MS)
    let away: number | undefined;
    for (;;) {
      await new Promise((r) => setTimeout(r, POLL_MS * 2));
      const s = stop();
      if (s) return res(s);
      if (world.self.health <= 0) return res('a death');
      if (pve.stats.flees > f0) return res('a flight on foot (the post is not safe tonight)');
      const input = postInput();
      const c = postCheck(input);
      if (c.ok) away = undefined;
      else if (c.why.startsWith('home is')) {
        // within the guard's ground (its radius round home + 8) the bot is fighting for the post; farther, 30 s
        if (postWithinGround(input.home, pve.guard.radius)) away = undefined;
        else {
          away ??= Date.now();
          if (Date.now() - away > POST_AWAY_MS) return res(c.why);
        }
      } else return res(c.why);
    }
  };

  /** Track XP1: the ore near's distance when `ore` last found it (blocks). */
  let oreNear: number | undefined;
  /** A damaged Mending piece set aside (not used until mended): the need is critical. */
  const critical = (): boolean => pieces().some((p) => p.mending && p.aside);
  /** Track XP1: the home's fuel a job may burn: a typed job all of it; the chore and the trip the coal, the wood when critical. */
  const fuelGroups = (line: ChatLine | undefined): readonly (readonly string[])[] => (line || critical() || tripJob ? MEND_HOME_FUEL : MEND_HOME_FUEL.slice(0, 1));
  const jobDeps = (line: ChatLine | undefined, nearR?: number): MendJobDeps => ({
    pieces,
    hand,
    // the bot's own output first: the furnace a smelt left its input in (the chore: only that one)
    // (Track XP2: a trip's mend only near its start: a furnace farther than `nearR` is no source of it)
    furnaces: () => {
      const h = smeltControlOf(task)?.held();
      const me = mobility.loop.state.pos;
      return h && (nearR === undefined || Math.hypot(h.x + 0.5 - me.x, h.z + 0.5 - me.z) <= nearR) ? [h] : [];
    },
    furnaceReadyIn: (at) => smeltControlOf(task)?.readyIn?.(at), // Track RF12 (W3)
    // Track FR8 (W10): the experience its output pays (a trip's mend offer)
    furnaceXp: (at) => {
      const o = smeltControlOf(task)?.leftOutput?.(at);
      const xp = o ? SMELT_XP[o.item.replace(/^minecraft:/, '')] : undefined;
      return o && xp !== undefined ? xp * o.n : undefined;
    },
    homeWalk: () => {
      const h = task.home?.get();
      const me = mobility.loop.state.pos;
      return h ? Math.hypot(h.x + 0.5 - me.x, h.z + 0.5 - me.z) : undefined;
    },
    // (Track RF11: no other furnace: what lies in one the bot did not fill is never taken)
    collect: async (at) => {
      const s = smeltControlOf(task);
      if (!s) return 0;
      const taken = (r: SmeltJobResult): { n: number; what: string } => {
        const c = Object.entries(r.cook?.cooked ?? {});
        return { n: c.reduce((a, [, v]) => a + v, 0), what: c.map(([k, v]) => `${v} ${k}`).join(', ') };
      };
      // the chore's job runs inside its own process (a process of the collect's would pre-empt it)
      if (!line) {
        const r = await s.inline({ at }, choreCancelled);
        log.info(`mend chore: ${smeltLine(r)}`);
        return taken(r);
      }
      const p = s.collect(at);
      stepProcess = p;
      const r = await p.result;
      log.info(`mend: ${smeltLine(r)}`);
      return taken(r);
    },
    post,
    stand,
    carried,
    throwawayMin: () => d.settings.get('throwawayMin'), // Track RF16
    rawFood: () => [...rawFoodCounts(inv.slots).values()].reduce((a, b) => a + b, 0),
    fuelItems: () => fuelItems(inv.slots),
    home: () => {
      const s = supplyOf(task);
      const inReach = homeControlOf(task)?.logistics.inReach().inReach ?? false;
      const m = new Map<string, number>();
      if (!s || !inReach) return m;
      // the chore smelts on a furnace already standing where the cooker looks (it never crafts or sets one down)
      if (!line && (smeltControlOf(task)?.furnaces().length ?? 0) === 0) return m;
      for (const k of Object.keys(SMELT_XP)) {
        const n = s.available(k).home;
        if (n > 0) m.set(k, n);
      }
      return m;
    },
    // Track RF9 (W10): a typed job's fuel may come out of the chests at home in reach; Track XP1: the chore's and the
    // trip's too, the coal and charcoal only, the logs and planks when the need is critical (a piece set aside, a trip)
    homeFuel: () => {
      const s = supplyOf(task);
      if (!s || !(homeControlOf(task)?.logistics.inReach().inReach ?? false)) return 0;
      return fuelGroups(line).reduce((a, names) => a + s.available(names).home * fuelValue(names[0]!), 0);
    },
    withdrawFuel: async (items) => {
      const s = supplyOf(task);
      if (!s) return fuelItems(inv.slots);
      const cancelled = (): boolean => (line ? job : (tripJob ?? chore.current))?.aborted !== undefined;
      for (const names of fuelGroups(line)) {
        const left = items - fuelItems(inv.slots);
        if (left <= 0 || cancelled()) break;
        if (s.available(names).home <= 0) continue;
        const want = Math.ceil(left / fuelValue(names[0]!));
        const r = await s.ensure(names, s.loose(names) + want, { home: true, boxes: false, cancelled });
        log.info(`mend: fuel out of the chests at home: ${r.fromHome} ${names[0]}${names.length > 1 ? ' (or the like)' : ''}${r.reason ? ` (${r.reason})` : ''}`);
      }
      return fuelItems(inv.slots);
    },
    withdraw: async (item, n) => {
      const s = supplyOf(task);
      if (!s) return 0;
      const before = s.loose(item);
      const r = await s.ensure(item, before + n, { home: true, cancelled: () => (line ? job : (tripJob ?? chore.current))?.aborted !== undefined });
      return Math.max(0, r.loose - before);
    },
    ore: () => {
      const me = mobility.loop.state.pos;
      const area = mobility.skills.nav.breakRules().protectedArea;
      const inBase = (p: Vec3): boolean => !!area && Math.hypot(p.x + 0.5 - area.x, p.y + 0.5 - area.y, p.z + 0.5 - area.z) <= area.r;
      const kit = survivalKitOf(task);
      const tools = inv.slots.slice(0, 36).map((s) => (s && (kit?.toolOk(s) ?? true) ? s : null));
      const by = new Map<string, number>();
      const nearest = new Map<string, number>();
      for (const p of world.find((b, q) => ORE_XP[b.name] !== undefined && !inBase(q), { origin: me, radius: MEND_ORE_NEAR, max: 64 })) {
        const name = world.blockAt(p)?.name;
        if (!name || !canHarvestCarried(tools, name)) continue;
        by.set(name, (by.get(name) ?? 0) + 1);
        const dist = Math.hypot(p.x + 0.5 - me.x, p.y + 0.5 - me.y, p.z + 0.5 - me.z);
        nearest.set(name, Math.min(nearest.get(name) ?? Infinity, dist));
      }
      const best = [...by].sort((a, b) => b[1] * ORE_XP[b[0]]! - a[1] * ORE_XP[a[0]]!)[0];
      oreNear = best ? nearest.get(best[0]) : undefined;
      return best ? { block: best[0], count: best[1] } : undefined;
    },
    netherSource: () => nether?.source(), // Track NQ1
    nether: (step, stop) => netherStep(line, step, stop),
    netherRunning: () => nether?.current() !== undefined, // Track RF19
    fastCookers: () => smeltControlOf(task)?.fastCookers?.(), // Track SB1: a blast furnace or smoker smelts at twice the rate
    // Track XP1: the planner's sources and their prices
    oreWalk: () => oreNear,
    fishing,
    fish,
    nightIn,
    // the mine source walks and digs away from where the bot stands: the strict rule (no hostile within MEND_THREAT)
    oreBlocked: near,
    run: async (command, name, ms, aborted) => {
      // the chore: a smelt run inline; Track XP1: the ore near too (mendTrips on), dug inline
      if (!line) {
        const mm = /^mine (\S+) (\d+)$/.exec(command);
        if (mm) return mineInline(mm[1]!, Number(mm[2]), () => aborted() || choreCancelled());
        const s = smeltControlOf(task);
        const m = /^smelt (\S+) (\d+)$/.exec(command);
        if (!s || !m) return undefined;
        // Track RF12 (W3): the idle chore fills the furnace and goes; it comes back for the output when it is ready (a trip's
        // mend waits it out: the trip is priced on it)
        const r = await s.inline({ names: [m[1]!], n: Number(m[2]), ...(tripJob ? {} : { leave: true }) }, () => aborted() || choreCancelled());
        return smeltLine(r);
      }
      const before = new Set(processes.userProcesses());
      let last: string | undefined;
      const seen = (m: string): void => {
        last = m;
      };
      lastReply = seen;
      try {
        dispatching = true;
        try {
          d.chat.handle({ ...line, body: `${d.chat.prefix}${command}`, message: `${d.chat.prefix}${command}` });
        } finally {
          dispatching = false;
        }
        const t0 = Date.now();
        let p: Process | undefined;
        while (!p && Date.now() - t0 < START_MS && !aborted()) {
          p = processes.userProcesses().find((x) => !before.has(x) && x.name === name);
          if (!p) await new Promise((r) => setTimeout(r, 100));
        }
        if (!p) return last;
        stepProcess = p;
        while (!p.done && !aborted() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, POLL_MS));
        if (!p.done) processes.stop(p, 'stopped');
        await new Promise((r) => setTimeout(r, 300));
        return last;
      } finally {
        stepProcess = undefined;
        if (lastReply === seen) lastReply = undefined;
      }
    },
    now: () => Date.now(),
    went: (from) => ledgerLine(ledger.summary(from)),
    log,
  });

  // ---- the chore (autoMend) ------------------------------------------------------------------------------------
  const chore: MendChore = processes.add(
    new MendChore({
      processes,
      settings: { get: (k) => d.settings.get(k) },
      isDay: () => isChoreTime(pve.timeOfDay()),
      home: () => task.home?.get(),
      homeArea: area, // Track RF23: the home area, every home chore's rule (Track M15, F5: round its containers too)
      position: () => mobility.loop.state.pos,
      // Track RF12 (F2): a hostile that can reach the bot or shoot it (the drowned in the water by home that cannot: none)
      threat: () => choreThreat(threatDeps, mobility.loop.state.pos, MEND_CHORE_HOME),
      idle: () => !respawnClaimed(task) && !heldBySave(task, 'the mend chore') && !pve.combat.busy && !(survivalKitOf(task)?.busy ?? false),
      pieces,
      busy: () => job !== undefined,
      // Track XP1: the chore chooses its source by time (tasks/xp-plan.ts): fishing, the night, the ore near (mendTrips)
      job: (c) => new MendJob(jobDeps(undefined), undefined, MEND_CHORE_MINUTES, { ...c, plan: { trips: () => d.settings.get('mendTrips'), critical } }),
      cancel: () => {
        if (pve.mover.nav.busy) pve.mover.cancel();
        d.skills?.cancel();
      },
      // Track K9 (decision 0121 addendum, carry or park): a set-aside Mending piece a build's upkeep put into the home
      // chests is taken back by the chore at home (the chest memory says a Mending one of that name is there)
      parked: () => {
        const rc = repairControlOf(task);
        const records = homeControlOf(task)?.logistics.records() ?? [];
        for (const name of [...(rc?.parked.keys() ?? [])]) {
          if (records.some((r) => (r.mending?.[name] ?? 0) > 0)) return name;
          rc?.unpark(name); // none there any more (taken out by hand): forgotten
        }
        return undefined;
      },
      bringBack: async (name, cancelled) => {
        const s = supplyOf(task);
        if (!s) return false;
        const before = s.loose(name);
        const r = await s.ensure(name, before + 1, { home: true, boxes: false, cancelled, pick: { accept: (st) => hasMending(st) && (st.damage ?? 0) > 0, rank: (st) => st.damage ?? 0 } });
        const ok = r.loose > before;
        if (ok || !cancelled()) repairControlOf(task)?.unpark(name);
        return ok;
      },
      log,
    }),
  );
  // the standing goals (tasks/goals.ts): the chore is listed with the others in `!goals` and the panel's Settings.
  registerGoal(task, { id: 'mend', label: 'mending', setting: 'autoMend', process: chore.name, target: () => `a Mending piece at or under ${Math.round(MEND_CHORE_SHARE * 100)} % of its uses; at most ${MEND_CHORE_ITEMS_HOUR} items an hour` });
  /** The chore's pass (or the trip readiness's job) is over or pre-empted (its inline smelt stops). */
  const choreCancelled = (): boolean => {
    const j = tripJob ?? chore.current;
    return !j || j.aborted !== undefined;
  };

  // ---- Track XP1, XP2: the trip's own mend before its flight (chat/commands-fly.ts coverShort, tasks/pve.ts tripStocks) ---
  /** A trip's mend job: the trip's sources (the planner's, near the start), to `until` uses of the elytra. */
  const tripChore = (until: number) => ({ cap: () => MEND_SMELT_MAX, spent: () => undefined, plan: { trips: () => d.settings.get('mendTrips'), critical: () => true, near: XP_TRIP_NEAR }, until });
  /** A trip's mend runs this many minutes at most: half again its price, MEND_TRIP_MINUTES at most. */
  const tripMinutes = (mendS: number | undefined): number => Math.min(MEND_TRIP_MINUTES, Math.max(1, Math.ceil(((mendS ?? 60) * 1.5) / 60)));
  /**
   * Track XP2: what mending the elytra first takes for a trip of `distance` blocks from where the body stands: its
   * shortfall (tasks/xp-plan.ts tripNeed), the fastest source near the start for it (XP_TRIP_NEAR), and the part the
   * elytra flies now (wear.ts tripPart: Track FR5's flight to a stop on the way). Undefined: no mend for this trip.
   * `asked`: the flight's own ask for the trip's uses (bds-farm: the first ask wanted 176 for 3 000 blocks, the flight
   * with its cruise known 203, and a mend to the first stopped 11 short; the trip flew a part and walked).
   */
  const tripMend = (distance: number, asked?: number): TripMend | undefined => {
    if (!d.settings.get('autoMend') || distance <= d.settings.get('flyMin')) return undefined;
    // a better elytra carried goes on first (the elytra's own step, Track K4): no mend for this one
    if (elytraControlOf(task)?.tripNeeded(distance) ?? false) return undefined;
    const k = readKit(inv, flightKitMemoryOf(task));
    if (!k.elytraWorn && k.elytraSlot < 0) return undefined;
    const limit = elytraWornLimit(d.settings.get('toolWearLimit'), k);
    const cover = tripCover(k.elytraLeft, limit, distance, {}, k.elytraUnbreaking ?? 0);
    // (Track FR8: covered by the first ask but not by the flight's own (`asked`, the held ask): still short; bds-farm, 225
    // uses for 3 000 blocks: the first ask 176 covered, the held one 210 did not, and no mend was weighed: the part flew)
    if (cover.ok && (asked === undefined || asked <= cover.left - limit)) return undefined;
    const need = tripNeed({ left: cover.left, max: elytraMax(), limit, mending: k.elytraMending === true, need: Math.max(cover.need, asked ?? 0), never: cover.never });
    if (!need) return undefined;
    const until = cover.left + need.points * USES_PER_XP;
    const probe = new MendJob(jobDeps(undefined, XP_TRIP_NEAR), 'elytra', MEND_TRIP_MINUTES, tripChore(until));
    const part = tripPart(k.elytraLeft, limit, distance, k.elytraUnbreaking ?? 0, d.settings.get('flyMin') + 1) ?? 0;
    return { need, best: probe.bestOffer(need.points), until, part };
  };
  /** The elytra's uses now (a trip's mend: the watchdog's progress). */
  const elytraUses = (): number | undefined => readKit(inv, flightKitMemoryOf(task)).elytraLeft;
  /** One run of a trip's mend job, `alive` polled every 10 ticks (false: the job stops). */
  const runTripJob = async (j: MendJob, alive: () => boolean): Promise<MendReport> => {
    tripJob = j;
    try {
      const r = j.run();
      let done = false;
      void r.finally(() => {
        done = true;
      });
      while (!done) {
        if (!alive() && !j.aborted) j.aborted = 'stopped';
        await mobility.loop.waitTicks(10);
      }
      return await r;
    } finally {
      if (tripJob === j) tripJob = undefined;
    }
  };
  const tripStock: TripStock = {
    name: 'mend',
    // Track XP2: the readiness mends nothing by itself: the trip's flight weighs mending first against flying the part
    // the elytra covers and walking (coverShort), says the choice and runs the mend as its own step (mendFor)
    needed: () => false,
    run: () => Promise.resolve(),
    tripMend,
    // Track XP2: the trip's own mend before its flight (chat/commands-fly.ts coverShort chose it): a step of the trip,
    // TripMendProcess; the trip's stop (`alive` false) ends it
    mendFor: async (m, alive, label) => {
      if (job || tripJob) return { ok: false, reason: `a mend runs already (${(job ?? tripJob)!.phase})` };
      const minutes = tripMinutes(m.best?.seconds);
      let cur: MendJob | undefined;
      const p = processes.add(
        new TripMendProcess({
          label,
          begin: (ok) => {
            const j = new MendJob(jobDeps(undefined, XP_TRIP_NEAR), 'elytra', minutes, tripChore(m.until));
            cur = j;
            return runTripJob(j, ok);
          },
          cancel: () => {
            if (cur && !cur.aborted) cur.aborted = 'stopped';
            if (pve.mover.nav.busy) pve.mover.cancel();
            d.skills?.cancel();
          },
          uses: () => elytraUses() ?? 0,
        }),
      );
      let ended = false;
      void p.result.finally(() => {
        ended = true;
      });
      // (polled here, in the trip's own chain: the process runs outside it)
      while (!ended) {
        if (!alive()) processes.stop(p, 'stopped');
        await mobility.loop.waitTicks(10);
      }
      const end = await p.result;
      log.info(`trip: the mend before the flight: ${end.report?.line ?? end.reason ?? '?'}`);
      return end;
    },
  };
  pve.addTripStock(tripStock);

  const control: MendControl = {
    hand,
    job: () => job,
    chore,
    status: () => mendStatusLine(pieces()),
    ledger,
    threat: () => threat(),
  };
  controls.set(task, control);
  const stop = task.stop.bind(task);
  task.stop = () => {
    offTick();
    offGone();
    offCommand();
    setAfterOre(world, undefined);
    mobility.skills.digPredict = undefined;
    cooker?.setMend(undefined);
    if (job) job.aborted = 'stopped';
    chore.drop();
    if (tripJob) tripJob.aborted = 'stopped';
    pve.removeTripStock(tripStock);
    controls.delete(task);
    stop();
  };

  /** Track NQ1: `!mend nether [<piece>] [minutes]`: the trip now (the stay at most NETHER_STAY_MAX minutes). */
  const netherCommand = (args: readonly string[], reply: (m: string, tag?: TagLike) => void): void => {
    if (!d.settings.get('mendNether')) return reply('mend: the trip to the Nether is off (!set mendNether on turns it on)');
    if (!nether) return reply('mend: the trip to the Nether needs a task that can walk');
    const words = args.map((w) => w.toLowerCase()).filter((w) => w !== '');
    const last = words[words.length - 1];
    const minutes = last !== undefined && /^\d+$/.test(last) ? Number(words.pop()) : NETHER_STAY_MIN;
    if (minutes < 1 || minutes > NETHER_STAY_MAX || words.length > 1) return reply(`mend: !mend nether [<piece>] [minutes 1..${NETHER_STAY_MAX}]`);
    if (job || nether.current()) return reply(`mend: busy already (${job?.phase ?? 'the trip to the Nether'}; !mend stop ends it)`);
    // RC16 fault 4: a refusal said alone, before any job starts (no `going` line, no failed job left as an away note)
    const no = nether.refusal({ want: words[0], minutes });
    if (no) return reply(`mend nether: ${no}`);
    chore.drop();
    chore.unhold(); // (Track RF19: a typed `!mend` ends a `!mend stop`'s hold)
    const p = nether.start({ want: words[0], minutes });
    reply(`mend: to the Nether for quartz, a stay of up to ${minutes} min`);
    void p.result.then((r) => reply(r.line, r.refused ? undefined : END_LINE));
  };

  d.chat.register({
    name: 'mend',
    help: '[<piece>] [minutes] | status | stop (gather experience until the damaged Mending pieces are mended, worst first: furnace outputs, smelting what is carried or in the chests at home in reach, ores near, fishing with a rod by water near home; status: which pieces have Mending and their wear; nether [<piece>] [minutes]: quartz in the Nether through the known portal, with mendNether on)',
    tier: 'more',
    group: 'home',
    example: '!mend elytra',
    auto: 'a Mending piece only carried (an elytra, a spare tool) is held in the hand at each furnace take and while orbs near come with no hostile able to reach the bot (mendOnTheWay); a Mending piece is set aside at mendAt % instead of being worn down to breaking',
    run: ({ reply, args, line }) => {
      if (args[0]?.toLowerCase() === 'nether') return void netherCommand(args.slice(1), reply); // Track NQ1
      const a = parseMendArgs(args);
      if (a.kind === 'error') {
        reply(`mend: ${a.why} (usage: !mend [<piece>] [minutes] | status | stop)`);
        return;
      }
      if (a.kind === 'status') {
        reply(`${mendStatusLine(pieces())}${job ? `; running: ${job.phase}` : ''}; ${chore.line()}`);
        // (its own line: the status can be cut at the chat's limit)
        const went = ledgerLine(ledger.summary(Date.now() - LEDGER_KEEP_MS));
        reply(went ? `mend: the last hour: ${went}` : 'mend: the last hour: no experience picked up');
        return;
      }
      if (a.kind === 'stop') {
        const trip = nether?.current(); // Track NQ1: a trip to the Nether ends its stay and comes back
        const pass = chore.running;
        // Track RF19: the chore is held off for MEND_STOP_HOLD_MS or until the next typed `!mend` (RC19: 8 s after a
        // `!mend stop` the chore started a trip again); its pass under way ends too
        chore.holdOff(MEND_STOP_HOLD_MS);
        const held = d.settings.get('autoMend') ? `; autoMend waits ${Math.round(MEND_STOP_HOLD_MS / 60_000)} min (!mend starts it again)` : '';
        if (trip && !job) {
          // (Track RF20, F6: before the crossing the walk to the portal ends at once, and the reply says which)
          const how = trip.wrapUp('!mend stop');
          // (Track RF22, F5: and the walk home for the elytra it parked, when the chests are out of reach)
          const walk = how === 'before' ? trip.homeWalkNote() : undefined;
          reply(`mend: the trip to the Nether ends${how === 'before' ? ' before the crossing' : ': coming back'}${walk ? `; ${walk}` : ''}${held}`);
        } else if (!job) reply(`mend: ${pass ? "stopping the chore's pass" : 'nothing running'}${held}`);
        else {
          job.aborted = '!mend stop';
          if (stepProcess && !stepProcess.done) processes.stop(stepProcess, 'stopped');
          reply(`mend: stopping${held}`);
        }
        return;
      }
      if (job) {
        reply(`mend: busy already (${job.phase}; !mend stop ends it)`);
        return;
      }
      // a typed `!mend` ends the chore's pass (the user process pre-empts it too); Track RF19: and a `!mend stop`'s hold
      chore.drop();
      chore.unhold();
      const j = new MendJob(jobDeps(line), a.want, a.minutes);
      job = j;
      reply(`mend: ${a.want ? `the ${a.want}` : 'every damaged Mending piece'} for up to ${a.minutes} min (${mendStatusLine(pieces()).replace(/^mend: /, '')})`);
      // (Track RF19: its own line: the one above can be cut at the chat's limit)
      if (nether?.current()) reply('mend: the trip to the Nether under way is part of this job');
      void j
        .run()
        .then((r) => {
          // the whole line in the log (the reply may be cut at the chat's limit: the post's reason comes last)
          log.info(`mend: the job's end: ${r.line}${r.went ? `; where the points went: ${r.went}` : ''}`);
          reply(r.line, END_LINE);
          // (its own line: the end line can be cut at the chat's limit)
          if (r.went) reply(`mend: where the points went: ${r.went}`, END_LINE);
        })
        .catch((err: unknown) => reply(`mend: failed (${err instanceof Error ? err.message : String(err)})`, END_LINE))
        .finally(() => {
          if (job === j) job = undefined;
        });
    },
  });
  return control;
}
