// Getting crafted items from scratch (docs/early-game.md, decision 0098): `!get stone_pickaxe`, `!get bed`,
// `!get kit`. The planner (skills/items/obtain.ts) names the next command from what is carried; this controller runs
// it as the owner (`!gather 12`, `!mine stone 3`, `!kill sheep 3`, `!food 6`, `!craft stone_pickaxe 1`), waits for
// the process it started to end, and asks again, until every target is carried, a step gets nothing, or the owner
// moves the bot with another command. Each command answers for itself as usual; the job adds a start line and an
// end line:
//
//   !get stone_pickaxe    getting 1 stone_pickaxe: first !gather 9 (then the commands it takes)
//   !get bowl             getting bowl: first 3 birch_planks from the chests at home, then !craft bowl 1 (Track RF45)
//   !get kit              getting the kit (crafting_table, stone_sword, stone_pickaxe, stone_axe, 6 food): ...
//   (end)                 get kit: done in 212 s, 7 steps (gather 15, craft wooden_pickaxe 1, mine stone 8, ...)
//   (a step got nothing)  get kit: stopped after 4 steps: !mine stone 8 got nothing (mine stone: stopped at 0/8, ...)
//   !get stop             stops the job and the process of its step
//
// It only runs commands the owner could type; their rules (allowBreak, the walk's limits, guard and night
// pre-empting them) are unchanged.
//
// docs/dev/early-game.md "Wear and setbacks", decision 0101, each in its own method:
//   - worn tools: the plan counts a worn tool as not carried (skills/items/wear.ts), so a step that needs one makes a
//     fresh one first; a mine step cut short by its pickaxe wearing out does not cap the material (`replaced the
//     stone_pickaxe (worn)` in the end line);
//   - the crafting table: held standing between the job's crafts (the crafter's holdTables) and counted as carried,
//     picked up before a step that walks off and at the end (`picked up the crafting table`), left by home (`the
//     crafting table stays by home`); the furnace it set down is used again (`used the furnace at x y z again`);
//   - a death (`deathReturn`, off): by day and within reach, back to the death spot for the drops, the furnace's output
//     taken, the job goes on (`recovered 31 of 34 stacks`); off, the job ends `stopped by a death` with what is left.
import type { Vec3 } from '../connection/types.ts';
import { silentLogger, type Logger } from '../log.ts';
import { DEATH_COLLECT_RADIUS, deathReturnPlan, KEPT_WORDS, stacksRecovered } from '../skills/items/death-return.ts';
import { slotsWithoutRecovered } from '../skills/items/recovered.ts';
import { affordable, canHarvestWith, COAL_NEAR, EARLY_KIT, foodCarried, haveCount, homeIngredients, IRON_KIT, itemAlias, nextAction, type ObtainAction, type ObtainOptions, type ObtainTarget } from '../skills/items/obtain.ts';
import { replacedBy, usableSlots, type ToolOk } from '../skills/items/wear.ts';
import { claimRespawn, respawnClaimed } from '../skills/test/recovery.ts';
import { settingsMover } from '../tasks/process/goto.ts';
import { RecoverProcess, WorkProcess, type RecoverRequest, type RecoverResult } from '../tasks/process/recover.ts';
import type { DeathRecord, RespawnHook } from '../tasks/respawn.ts';
import { keepsInventory } from '../world/game-rules.ts';
import { WINDOW_ARMOR, WINDOW_OFFHAND } from '../world/inventory.ts';
import { survivalKitOf } from './commands-survival.ts';
import { smeltControlOf, smeltLine } from './commands-smelt.ts';
import { bedControlOf } from './commands-bed.ts';
import { foodControllerOf, foodExtrasOf } from './commands-food.ts'; // the herd memory
import { cellKey } from '../skills/food/herds.ts';
import type { CommandDeps } from '../tasks/process/deps.ts';
import type { Process, ProcessManager } from '../tasks/process/manager.ts';
import { craftControlOf } from './commands-craft.ts';
import { smeltInputsOf } from '../skills/food/smelt.ts';
import { getControllerOf } from './commands-get.ts';
import type { ItemStack } from '../world/types.ts';
import type { CommandEvent } from './chat.ts';
import type { ChatLine } from '../core/text.ts';
import { beforeDusk, DUSK_STOPS, herePlan, NIGHT_POLL_MS, nightNow, shelterPlan, stepProgress, type ObtainBlocks, type ObtainNight } from './kit-night.ts';
import { DAWN, DUSK, type NightSafety } from '../tasks/night.ts';
import { enclosedSpot, underOpenSky } from '../tasks/night-shell.ts';
import { BURNING_MS, censusText, MORNING_CENSUS, MORNING_MAX, MORNING_NEAR, MORNING_WAY_MS, morningBlock, morningWayRadius, nearestHolding, type MorningMob } from './kit-morning.ts'; // the way out
import { BlocksChore, refillDeps, startRefill } from '../tasks/shell-refill.ts';
import { refillBlocks, SHELL_BLOCKS, shellShort } from '../skills/survival/shell-blocks.ts';
import { entityFeet } from '../skills/combat/hostiles.ts';
import { choreThreatOf, fightThreatDeps } from '../tasks/mend-threat.ts';
import { heldBySave } from '../skills/test/guard.ts';
import { isChoreTime } from './commands-food.ts';
import { shearControlOf } from './commands-shear.ts'; // Track FD2
import { flightLine, preemptPort, StepFlights, type Preempt } from './kit-flights.ts';
import { HUNT_SEARCH_OUT, huntSearch, searchPorts } from './kit-search.ts';
import { at as atLevel, type TagLike } from '../core/levels.ts'; // a line's level (decision 0151)
import { cutWords, endLines, plural } from '../core/style.ts';

/** The job's phases while it waits out a night (`!get status`). */
const PHASE_NIGHT = 'paused for the night';
const PHASE_MORNING = 'waiting for the morning to clear';
const PHASE_HEAL = 'waiting for health';
const sameCell = (a: Vec3, b: Vec3): boolean => Math.floor(a.x) === Math.floor(b.x) && Math.floor(a.y) === Math.floor(b.y) && Math.floor(a.z) === Math.floor(b.z);

/** the blocks chore waits while a hostile this near can reach the bot or shoot it (tasks/mend-threat.ts choreThreat, Track CT1). */
export const BLOCKS_THREAT = 16;

/**
 * Steps a job may take (the early kit takes 6 to 9, the iron kit from a full early kit 12 to 14). 40, was 24.
 * An iron kit on a fresh world over two nights was cut at 24 with every iron piece made and worn, and the bed's wool
 * and the cooked food under way (two pickaxes worn out and replaced, the furnace's stone mined, a craft tried again).
 * A step the job cuts itself at dusk does not count.
 */
export const OBTAIN_MAX_STEPS = 40;
/** One step's process may run this long before it is stopped and the job ends (ms). */
export const OBTAIN_STEP_MS = 10 * 60_000;
/** How long a command may take to start its process (ms): a refusal starts none. */
export const OBTAIN_START_MS = 1500;
/** walks to a remembered herd a job makes when a hunt for a material found none within 32. */
export const OBTAIN_HERD_WALKS = 2;
/** craft steps a job tries again after no cell for a table, a table that did not open or a refused request (`no_table`, `open_failed`, `request_failed`). */
export const OBTAIN_CRAFT_RETRIES = 2;
/**
 * cook and smelt steps a job tries again after the furnace's own `timeout` or a refused request with nothing
 * gained (the cooker takes what cooked and the input back first, so the step starts clean at the same furnace).
 */
export const OBTAIN_COOK_RETRIES = 1;
/** the health a job waits for after a mine step that stopped `health low` (the trip readiness's number). */
export const OBTAIN_HEAL_HEALTH = 14;
/** how long it waits for it (a witch's poison holds the health at 1 for up to 45 s; then about 4 s a point). */
export const OBTAIN_HEAL_MS = 180_000;
/** such waits a job. */
export const OBTAIN_HEAL_WAITS = 2;
/** Poll period while a step runs (ms). */
const POLL_MS = 500;
/** after a death the job waits this long for the respawn (ms). */
export const OBTAIN_DEATH_WAIT_MS = 120_000;
/** a table the job left standing is walked back to within this many blocks when the job leaves. */
export const TABLE_SWEEP = 24;
/** a table within this many blocks of home stays standing (the home's table). */
export const TABLE_HOME_KEEP = 16;
/** the steps that walk off (the tables are picked up before them). */
const WALKS: ReadonlySet<ObtainAction['kind']> = new Set(['gather', 'mine', 'hunt', 'shear', 'food']);
/** Track RF44: the steps that get a raw material: before the first, the chain's ingredients come out of the chests at home. */
const RAW_STEPS: ReadonlySet<ObtainAction['kind']> = new Set(['gather', 'mine', 'hunt', 'shear', 'smelt']);

/** The process each step command starts. */
const STEP_PROCESS: Readonly<Record<string, string>> = { goto: 'goto', gather: 'gather', mine: 'mine', kill: 'kill', shear: 'shear', food: 'food', craft: 'craft', smelt: 'smelt', furnace: 'furnace', cook: 'cook', bed: 'bed' };
/** Owner commands that end the job (they move the bot or start other work); `!get` replaces it itself. */
export const OBTAIN_ABORT_ON: ReadonlySet<string> = new Set(['stop', 'goto', 'come', 'follow', 'kill', 'gather', 'mine', 'farm', 'food', 'shear', 'eggs', 'sleep', 'home', 'top', 'fly', 'land', 'nether', 'overworld', 'craft', 'explore', 'quarry', 'tunnel', 'build', 'light', 'bring', 'unload', 'milk', 'rockets', 'smelt', 'furnace', 'cook', 'bed']);

type Slots = readonly (ItemStack | null | undefined)[];

export interface ObtainHost {
  /** Run a command as the owner who typed `line` (`mine stone 3`, no prefix). */
  dispatch(line: ChatLine, command: string): void;
  processes: Pick<ProcessManager, 'userProcesses' | 'stop'>;
  slots(): Slots;
  recipes: Parameters<typeof nextAction>[0];
  /** The crafter's plan options (kept items, reserves), whether a table stands near; a furnace, coal, the worn items. */
  options(): ObtainOptions;
  onCommand(fn: (e: CommandEvent) => void): () => void;
  wait(ms: number): Promise<void>;
  now?(): number;
  /**
   * the nearest remembered herd (food/herds.ts, within 200) with wild adults of `kind`, its cells in `skip`
   * left out: where a hunt that found none within 32 walks next.
   */
  herd?(kind: string, skip: ReadonlySet<string>): { x: number; y: number; z: number; key: string } | undefined;
  log?: Logger;
  /** the crafter's tables (held between the job's crafts, picked up when it leaves). */
  tables?: ObtainTables;
  /** the furnace the smelts use now (to tell a reuse). */
  furnace?(): Vec3 | undefined;
  /** what a death needs (`deathReturn`). */
  deaths?: ObtainDeaths;
  /** the dusk rule (`jobDusk`, chat/kit-night.ts). */
  night?: ObtainNight;
  /** the shell's blocks (`shellBlocks`). */
  blocks?: ObtainBlocks;
  /** the end line, sent past the chat rate limit (Chat.sayKept); default the start line's reply. */
  sayEnd?(m: string, tag?: TagLike): void;
  /** what holds the body instead of the step now (the flee process) and the hostile kinds near. */
  preempt?(): Preempt | undefined;
  /** the hunt's search (chat/kit-search.ts): the nearest mob of `kind` the server sent, the feet, a standing cell. */
  seen?(kind: string): Vec3 | undefined;
  position?(): Vec3 | undefined;
  standY?(x: number, z: number, near: number): number | undefined;
  /** the bot's health (a mine step that stopped `health low` is waited out). */
  health?(): number;
  /** home, where a craft that found no place for its table is tried again. */
  home?(): { x: number; y: number; z: number } | undefined;
  /**
   * Track RF44: the chests at home for a craft's ingredients (GetStock): `stock` the loose stock there by item (empty far
   * from home), `take` these items out (a `!get` stock take each), with what came.
   */
  fromHome?: { stock(): ReadonlyMap<string, number>; take(want: ReadonlyMap<string, number>): Promise<{ got: Map<string, number>; why?: string }> };
}

/** the crafting tables of a job. */
export interface ObtainTables {
  hold(on: boolean): void;
  /** Tables this job's crafter left standing (they count as carried for the plan). */
  standing(): number;
  /** Pick the standing tables up (walking back within TABLE_SWEEP; one within TABLE_HOME_KEEP of home stays). */
  sweep(): { process?: Process; result: Promise<{ picked: number; kept: number; left: Vec3[] } | undefined> };
}

/** a death in a job. */
export interface ObtainDeaths {
  /** The `deathReturn` setting. */
  enabled(): boolean;
  /** The world's keepInventory game rule (undefined: not known): with it on nothing dropped. */
  kept?(): boolean | undefined;
  /** The world clock (undefined: unknown). */
  time(): number | undefined;
  /** Every slot that drops at a death: the main inventory, the armour, the offhand. */
  allSlots(): readonly (ItemStack | null | undefined)[];
  /** Walk back to the spot and pick the drops up (a user process). */
  recover(req: RecoverRequest): { process?: Process; result: Promise<RecoverResult> };
  /** The furnace a smelt left its input in, if any. */
  heldFurnace(): Vec3 | undefined;
  /** Take what that furnace holds (a smelt process): the reply line and the items taken. */
  collectFurnace(at: Vec3): { process?: Process; result: Promise<{ line: string; taken: number }> };
  /** The walk home the respawn would have made (the job does not go back). */
  goHome(): void;
}

/** a death seen while the job ran. */
interface JobDeath {
  record: DeathRecord;
  ms: number;
  /** The slots at the death (the last snapshot taken while alive). */
  slots: (ItemStack | null)[];
  /** The step it died in. */
  step: string | undefined;
  /** Set by the respawn hook (after the settle): where the bot came back. */
  feet?: Vec3;
}

/**
 * Track RF57: a job done in one craft or smelt step: that command's own end line (`crafted 1 shield ...`, `smelted ...`)
 * told the owner; the job's end line adds nothing they need.
 */
export function oneStepEnd(steps: readonly Pick<ObtainStepRecord, 'command' | 'gained'>[]): boolean {
  return steps.length === 1 && steps[0]!.gained > 0 && /^(craft|smelt) /.test(steps[0]!.command);
}

export interface ObtainStepRecord {
  command: string;
  ms: number;
  /** The last reply seen while the step ran. */
  reply: string | undefined;
  gained: number;
}

export interface ObtainJob {
  /** It stopped where the owner has to act (something it cannot get, a step that got nothing at all): its end line is an alert (decision 0164). */
  needsOwner?: boolean;
  label: string;
  targets: readonly ObtainTarget[];
  startedAt: number;
  steps: ObtainStepRecord[];
  step: ObtainAction | undefined;
  process: Process | undefined;
  aborted: string | undefined;
  /** Stopped by `stop()` (its caller replies): no end line. */
  silent?: boolean;
  /**
   * Track RF57 (Realm check 53): done in one craft or smelt step, whose own end line said it (`crafted 1 shield (...) in
   * 0.4 s`): the job's end line goes to the panel and the log only (it said `get shield: done in 3 s, 1 step` after it).
   */
  echo?: boolean;
  /** raw materials a mine step came back short of (`raw_iron`: `!mine iron_ore 33 got 14`): the soft targets they no longer cover are dropped. */
  capped: Map<string, string>;
  /** remembered herds walked to (cell keys). */
  herds: Set<string>;
  /** Track RF44: the chain's ingredients were asked of the chests at home (once a job). */
  homeTried?: boolean;
  /** Resolves with the end line. */
  result: Promise<string>;
  /** what happened on the way (`replaced the stone_pickaxe (worn)`), in the end line. */
  notes: string[];
  /** a death not handled yet. */
  death?: JobDeath | undefined;
  /** walks back to a death spot so far. */
  returns: number;
  /** the furnaces this job set down and the step count then (a smelt there after a walk is a reuse). */
  furnaces: { p: Vec3; step: number }[];
  /** what the job does between steps (status). */
  phase?: string | undefined;
  /** now() of the morning rule's first answer in this pause (morningHeld's wall-clock bound). */
  morningSince?: number | undefined;
  /** craft steps tried again so far (OBTAIN_CRAFT_RETRIES). */
  craftRetries?: number;
  /** cook and smelt steps tried again so far (OBTAIN_COOK_RETRIES). */
  cookRetries?: number;
  /** waits for health so far (OBTAIN_HEAL_WAITS). */
  healWaits?: number;
  /** the job has seen day since its last night (a dusk then pauses it; a job started by night runs on). */
  sawDay?: boolean;
  /** nights the job was paused for. */
  nights?: number;
  /** the step a dusk ended, for the pause line. */
  paused?: { step: number; command: string; progress: string } | undefined;
  /** the running step was ended by the job itself (dusk, the shell's blocks before dusk): no dead end. */
  cut?: 'dusk' | 'refill' | undefined;
  /** the day (time / 24000) of the last refill before dusk; a refill due after a death the job goes on from. */
  refillDay?: number;
  refillNow?: boolean;
  /** the flights of the step that just ran (6 flights took 141 s (skeleton)) and its seconds. */
  flights?: { text: string; seconds: number; mostly: boolean } | undefined;
  /** the mob kinds the job's hunts have searched for (once a job; a search cut by dusk goes again). */
  searched?: Set<string>;
  /** Track FD2: wool colours whose shear step got none: their wool is hunted from then on. */
  noShear?: Set<string>;
}

/** Item counts of the main inventory (0 to 35). */
function counts(slots: Slots, worn: Slots = []): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < Math.min(slots.length, 36); i++) {
    const s = slots[i];
    if (s && s.count > 0) m.set(s.name, (m.get(s.name) ?? 0) + s.count);
  }
  // armour put on and a shield moved to the offhand right after the craft are still the step's gain
  for (const s of worn) if (s && s.count > 0) m.set(s.name, (m.get(s.name) ?? 0) + s.count);
  return m;
}

/** Items gained between two counts (what was crafted away is not a loss here: any new item counts). */
/** a usable pickaxe harvested `block` in `before` and none does now (the rest are past the worn-tool limit). */
function pickaxeWore(before: Slots, now: Slots, block: string, toolOk: ToolOk): boolean {
  return canHarvestWith(usableSlots(before, toolOk), block) && !canHarvestWith(usableSlots(now, toolOk), block);
}

function gained(a: Map<string, number>, b: Map<string, number>): number {
  let n = 0;
  for (const [k, v] of b) if (v > (a.get(k) ?? 0)) n += v - (a.get(k) ?? 0);
  return n;
}

/** `crafting_table, stone_sword, 6 food` */
export function targetsText(targets: readonly ObtainTarget[]): string {
  return targets.map((t) => (t.more !== undefined && t.more < t.n ? `${t.more} more ${t.item} (${t.n} in all)` : t.n === 1 && t.item !== 'food' ? t.item : `${t.n} ${t.item}`)).join(', ');
}

/** Track RF45: the slots with these items added in free slots (stacks of 64), for a plan after a take from home. */
export function slotsWith(slots: Slots, add: ReadonlyMap<string, number>): Slots {
  const out = slots.slice(0, 36).map((s) => s ?? null);
  while (out.length < 36) out.push(null);
  for (const [name, n] of add) {
    for (let left = n; left > 0; ) {
      const i = out.indexOf(null);
      if (i < 0) return out;
      const c = Math.min(64, left);
      out[i] = { name, count: c, networkId: 0, metadata: 0 };
      left -= c;
    }
  }
  return out;
}

export class ObtainController {
  private readonly h: ObtainHost;
  private readonly log: Logger;
  job: ObtainJob | undefined;
  /** The last finished job (status). */
  last: { label: string; line: string; at: number } | undefined;
  private dispatching = false;
  private readonly offCommand: () => void;

  constructor(h: ObtainHost) {
    this.h = h;
    this.log = h.log ?? silentLogger;
    this.offCommand = h.onCommand((e) => {
      const j = this.job;
      if (e.kind !== 'run' || this.dispatching || !j || j.aborted || !OBTAIN_ABORT_ON.has(e.name)) return;
      j.aborted = `!${e.name}`;
      this.log.info(`get ${j.label}: dropped by !${e.name}`);
    });
  }

  private now(): number {
    return this.h.now?.() ?? Date.now();
  }

  get busy(): boolean {
    return this.job !== undefined;
  }

  /** The kit's targets, or the item's. */
  static targetsFor(name: string, n: number | undefined, have = 0): { label: string; targets: ObtainTarget[] } {
    if (name === 'kit') return { label: 'kit', targets: EARLY_KIT.map((t) => ({ ...t })) };
    if (name === 'kit_iron') return { label: 'kit iron', targets: IRON_KIT.map((t) => ({ ...t })) };
    // Track RF4: a count is that many more than are carried (`!get iron_ingot 8` with 3 carried: 11 to carry); with
    // none, one carried is enough
    if (n !== undefined && have > 0) return { label: name, targets: [{ item: name, n: n + have, more: n }] };
    return { label: name, targets: [{ item: name, n: n ?? 1 }] };
  }

  /**
   * Track RF4: how many of `item` are carried (worn included), as the plan counts them. Track RF57 (Realm check 53): a
   * tool past the worn-tool limit is not counted (the plan counts it as not carried: wear.ts), so `n more` makes n:
   * `!get iron_shovel 2` with a worn shovel carried took one fresh one from a chest, then `1 more iron_shovel (3 in all)`
   * crafted 2, the worn one not meeting the 3.
   */
  carried(item: string): number {
    const o = this.h.options();
    const slots = this.planSlots();
    return haveCount(o.toolOk ? usableSlots(slots, o.toolOk) : slots, item, o.worn);
  }

  /**
   * The first step for `targets`, without running it: undefined when it can start, else the refusal (`no recipe`,
   * done already, no rule for a material).
   */
  check(targets: readonly ObtainTarget[]): ObtainAction {
    return nextAction(this.h.recipes, targets, this.planSlots(), this.h.options());
  }

  /**
   * the slots the planner sees: what is carried, with the tables this job left standing counted as carried
   * (one stands for the next craft; before, the kit's table target crafted a second one).
   */
  private planSlots(): Slots {
    const n = this.h.tables?.standing() ?? 0;
    const slots = this.h.slots();
    if (n <= 0) return slots;
    const out = slots.slice(0, 36).map((s) => s ?? null);
    while (out.length < 36) out.push(null);
    const i = out.indexOf(null);
    if (i < 0) return slots;
    out[i] = { name: 'crafting_table', count: n, networkId: 0, metadata: 0 };
    return out;
  }

  /** The plan options with the job's capped materials. */
  private opts(job: ObtainJob): ObtainOptions {
    return { ...this.h.options(), capped: new Set(job.capped.keys()), ...(job.noShear ? { shearOff: job.noShear } : {}) };
  }

  /** Start a job; `reply` gets the start line now and the end line later. */
  start(line: ChatLine, label: string, targets: readonly ObtainTarget[], reply: (m: string, tag?: TagLike) => void): ObtainJob | undefined {
    if (this.job) this.stop('replaced');
    const first = this.check(targets);
    if (first.kind === 'done') {
      reply(`get ${label}: already carried (${targetsText(targets)})`);
      return undefined;
    }
    if (first.kind === 'stuck') {
      reply(`get ${label}: ${first.reason}`, { level: 'normal', priority: 'alert' }); // cannot get it: an alert (decision 0164)
      return undefined;
    }
    const worn = this.h.options().worn;
    const carried = (t: ObtainTarget) => t.item !== 'food' && haveCount(this.h.slots(), t.item, worn) >= t.n;
    // (Track RF59, Realm check 55: a carried piece the plan replaces as worn counts as carried here: then every target is
    // named; `!get iron_shovel 1` said `getting : first 1 iron_ingot ...`)
    const left = targets.filter((t) => !carried(t));
    const want = left.length ? left : targets;
    reply(`getting ${label.startsWith('kit') ? `the ${label} (${targetsText(want)})` : targetsText(want)}: ${this.firstText(targets, first)}`);
    let resolve!: (s: string) => void;
    const job: ObtainJob = { label, targets, startedAt: this.now(), steps: [], step: undefined, process: undefined, aborted: undefined, capped: new Map(), herds: new Set(), result: new Promise((r) => (resolve = r)), notes: [], returns: 0, furnaces: [], nights: 0 };
    this.job = job;
    this.reply = reply;
    this.alive = [];
    this.h.tables?.hold(true);
    // the end line goes past the chat rate limit (seen dropped once: the owner never saw how the job ended)
    // Track RF52 (Realm check 48: `!get diamond_pickaxe`'s end 130 bytes in chat): past CHAT_END_BYTES the chat gets the
    // short form (the line up to its first `; `), the panel and the log the whole line first
    const sayEnd = (m: string, tag: TagLike = 'quiet'): void => {
      const e = endLines(m);
      if (e.full !== undefined) reply(e.full, 'verbose');
      if (this.h.sayEnd) this.h.sayEnd(e.chat, tag);
      else reply(e.chat, tag);
    };
    void this.run(line, job).then(
      (end) => {
        if (this.job === job) this.job = undefined;
        if (!this.job) this.h.tables?.hold(false);
        this.last = { label, line: end, at: Date.now() };
        this.log.info(end);
        if (job.echo && !job.silent) reply(end, 'verbose'); // Track RF57: the step's own end line said it
        else if (!job.silent) sayEnd(end, job.needsOwner ? { level: 'quiet', priority: 'alert' } : 'quiet');
        resolve(end);
      },
      (e: unknown) => {
        if (this.job === job) this.job = undefined;
        if (!this.job) this.h.tables?.hold(false);
        const end = `get ${label}: failed (${e instanceof Error ? e.message : String(e)})`;
        this.last = { label, line: end, at: Date.now() };
        sayEnd(end);
        resolve(end);
      },
    );
    return job;
  }

  /**
   * Track RF45 (Realm check 42): the start line's first step. A job whose first step gets a raw material takes the
   * chain's ingredients from the loose stock at home before it (fromHome): `first 3 birch_planks from the chests at home,
   * then !craft bowl 1`; before, `!get bowl 1` said `first !gather 1` and gathered nothing.
   */
  private firstText(targets: readonly ObtainTarget[], first: Exclude<ObtainAction, { kind: 'done' } | { kind: 'stuck' }>): string {
    if (!RAW_STEPS.has(first.kind) || !this.h.fromHome) return `first !${first.command}`;
    const want = homeIngredients(this.h.recipes, targets, this.planSlots(), this.h.fromHome.stock(), this.h.options());
    if (want.size === 0) return `first !${first.command}`;
    const after = nextAction(this.h.recipes, targets, slotsWith(this.planSlots(), want), this.h.options());
    const then = after.kind !== 'done' && after.kind !== 'stuck' ? `, then !${after.command}` : '';
    return `first ${[...want].map(([k, n]) => `${n} ${k}`).join(', ')} from the chests at home${then}`;
  }

  private async run(line: ChatLine, job: ObtainJob): Promise<string> {
    const head = (): string => `get ${job.label}`;
    const took = (): string => `${Math.round((this.now() - job.startedAt) / 1000)} s, ${job.steps.length} step${job.steps.length === 1 ? '' : 's'}`;
    const list = (): string => job.steps.map((s) => s.command).join(', ');
    // the soft targets dropped (the material came back short) and why
    const short = (): string => {
      const d = affordable(this.h.recipes, job.targets, this.h.slots(), this.opts(job)).dropped;
      return d.length ? `; short: ${d.map((t) => t.item).join(', ')} (${[...job.capped.values()].join('; ')})` : '';
    };
    // what happened on the way goes before the step list too
    const notes = (): string => (job.notes.length ? `; ${job.notes.join('; ')}` : '');
    const tail = (): string => short() + notes();
    // the job leaves: the tables it left standing are picked up first (not when the owner took over)
    const leave = async (end: () => string): Promise<string> => {
      if (!job.aborted) await this.sweep(job);
      // a job leaves the shell's blocks with the bot (not by night: the night rule has the bot then)
      if (!job.aborted && !job.death && this.h.blocks?.enabled() && this.h.blocks.short() > 0 && !(this.h.night && nightNow(this.h.night))) await this.refill(job);
      return end();
    };
    for (let i = 0; i < OBTAIN_MAX_STEPS; i++) {
      if (job.aborted) return `${head()}: stopped by ${job.aborted} after ${took()}${notes()}`;
      if (!job.death) this.snapshot();
      // a death between or in the steps: back for the drops (deathReturn), or the end
      if (job.death) {
        const end = await this.afterDeath(job, head, took);
        if (end) return `${end}${notes()}`;
        job.refillNow = true; // the shell's blocks first (what the walk back did not pick up)
        continue;
      }
      // dusk: the job waits out the night where the bot shelters and goes on at dawn by itself
      if (this.duskDue(job)) {
        await this.nightPause(job, head);
        i--;
        continue;
      }
      // before dusk, and first after a death the job goes on from: the shell's blocks
      if (this.refillDue(job)) {
        await this.refill(job);
        i--;
        continue;
      }
      const a = nextAction(this.h.recipes, job.targets, this.planSlots(), this.opts(job));
      // what fell short goes before the step list (a long list is cut by the chat line's limit)
      if (a.kind === 'done') {
        job.echo = oneStepEnd(job.steps) && short() === '';
        return leave(() => `${head()}: done in ${took()}${tail()}${tail() ? `; steps: ${list()}` : ` (${list()})`}`);
      }
      if (a.kind === 'stuck') {
        job.needsOwner = true; // something it cannot get (decision 0164: the end line is an alert)
        return leave(() => `${head()}: stopped after ${took()}: ${a.reason}${tail()}`);
      }
      // Track RF44: before the first step that gets a raw material, what the chain uses of the loose stock at home
      if (RAW_STEPS.has(a.kind) && !job.homeTried && this.h.fromHome && (await this.fromHome(job))) {
        i--;
        continue;
      }
      job.step = a;
      // a step that walks off takes the tables with it
      if (WALKS.has(a.kind)) await this.sweep(job);
      if (job.aborted || job.death) continue;
      const toolOk = this.h.options().toolOk;
      const slotsBefore = this.h.slots().map((s) => (s ? { ...s } : null));
      const before = counts(this.h.slots(), this.h.options().worn);
      const furnaceBefore = this.h.options().furnaceNear === true;
      const bedBefore = this.h.options().bedNear === true;
      const t0 = this.now();
      const soft = job.targets.some((t) => t.soft);
      const reply = await this.step(line, job, a.command, soft && (a.kind === 'mine' || a.kind === 'hunt'), a.kind === 'mine' && toolOk ? { block: a.block, toolOk } : undefined, a.kind);
      // a death in the step: its gain does not count (the inventory is on the ground)
      if (job.death) continue;
      const after = counts(this.h.slots(), this.h.options().worn);
      // a furnace set down is progress though no item was gained (one fewer carried)
      // so is a bed set down where the night rule sleeps
      const g = gained(before, after) + (a.kind === 'furnace' && !furnaceBefore && this.h.options().furnaceNear === true ? 1 : 0) + (a.kind === 'bed' && !bedBefore && this.h.options().bedNear === true ? 1 : 0);
      job.steps.push({ command: a.command, ms: this.now() - t0, reply, gained: g });
      this.log.info(`${head()}: !${a.command} -> ${g} items gained in ${Math.round((this.now() - t0) / 100) / 10} s${reply ? ` (${reply})` : ''}`);
      this.noteStep(job, a, slotsBefore, toolOk);
      // the step's flights go into the end line; a step that was mostly flight ends the job with them
      if (job.flights) {
        const fl = flightLine(a.command, a.kind === 'gather' ? `${g} of ${plural(a.n, 'log')}` : stepProgress(a, before, after, g), job.flights.seconds, job.flights.text);
        if (job.flights.mostly) return leave(() => `${head()}: stopped after ${took()}: ${fl}; the step was mostly flight${notes()}`);
        this.note(job, fl);
      }
      // a step the job ended itself (dusk, the shell's blocks before dusk) caps nothing and is no dead end: the
      // job plans again (after the night)
      if (job.cut) {
        if (job.cut === 'dusk') job.paused = { step: job.steps.length, command: a.command, progress: stepProgress(a, before, after, g) };
        job.cut = undefined;
        // nor does it count against the step limit
        i--;
        continue;
      }
      // a mine step the miner ended for low health (under 8; the branch mine under 10) is no dead end and caps
      // nothing: the job waits for the health to come back (the kit eats, the flee rule runs as ever) and plans again.
      // Measured on a fresh desert: a witch at the shelter's door in the morning, the reflex killed her and her poison
      // left 1 health; `!mine iron_ore 33` stopped `health low` after 35 s, the next plan's `!mine iron_ore 9` at once,
      // and the job ended there with the bot alive.
      if (a.kind === 'mine' && reply?.includes('health low') && this.h.health && (job.healWaits ?? 0) < OBTAIN_HEAL_WAITS) {
        job.healWaits = (job.healWaits ?? 0) + 1;
        if (await this.healWait(job, head, a.command)) continue;
        if (job.aborted || job.death) continue;
      }
      // Track FD2: a shear step that got none of its wool (the sheep wandered off, the server refused, no shears after
      // all) is no dead end: that colour's wool is hunted from now on
      if (a.kind === 'shear' && (after.get(a.item) ?? 0) <= (before.get(a.item) ?? 0)) {
        // Track RF30: the sheep (or their wool) behind a crowded pen gate: no sheep is killed for it; the job ends saying so
        // (RC30: the wool lay in the pen behind the crowd, and the hunt that followed killed a pen sheep over the fence)
        const gate = reply ? /[^;]*(behind the crowded gate|wool left in the pen)[^;]*/.exec(reply)?.[0]?.trim() : undefined;
        if (gate) {
          job.needsOwner = true;
          return leave(() => `${head()}: stopped after ${took()}: ${gate}; no penned sheep killed for it${notes()}`);
        }
        (job.noShear ??= new Set()).add(a.colour);
        this.log.info(`${head()}: !${a.command} got no ${a.item}: hunting it instead`);
        this.note(job, `no ${a.colour.replace(/_/g, ' ')} sheep sheared: hunted`);
        continue;
      }
      // a mine step whose pickaxe wore out caps nothing (the next plan makes a fresh one and mines the rest)
      const wornOut = a.kind === 'mine' && toolOk !== undefined && pickaxeWore(slotsBefore, this.h.slots(), a.block, toolOk);
      // a mine step that came back short caps its material (the soft targets it no longer covers are dropped)
      // a hunt that found none within 32 walks to the nearest remembered herd of the kind (twice at most),
      // then hunts again (measured on a fresh world: no sheep within 32 of home, `!get bed` stopped there)
      if (a.kind === 'hunt' && (after.get(a.item) ?? 0) <= (before.get(a.item) ?? 0) && job.herds.size < OBTAIN_HERD_WALKS) {
        const m = this.h.herd?.(a.mob, job.herds);
        if (m) {
          job.herds.add(m.key);
          const walk = `goto ${Math.round(m.x)} ${Math.round(m.y)} ${Math.round(m.z)}`;
          const t1 = this.now();
          const wr = await this.step(line, job, walk, false, undefined, 'goto');
          job.cut = undefined; // (a walk cut by dusk is planned again at dawn)
          job.steps.push({ command: walk, ms: this.now() - t1, reply: wr, gained: 0 });
          this.log.info(`${head()}: no ${a.mob} within 32: walked to the herd remembered at ${walk.slice(5)}${wr ? ` (${wr})` : ''}`);
          if (job.aborted) return `${head()}: stopped by ${job.aborted} after ${took()}${notes()}`;
          continue;
        }
      }
      // no herd left to walk to: the search walk (kit-search.ts), once a job, then the hunt again
      if (a.kind === 'hunt' && (after.get(a.item) ?? 0) <= (before.get(a.item) ?? 0) && this.h.seen && this.h.position && !job.searched?.has(a.mob)) {
        (job.searched ??= new Set()).add(a.mob);
        const again = await this.search(line, job, a.mob);
        if (job.aborted) return `${head()}: stopped by ${job.aborted} after ${took()}${notes()}`;
        if (again || job.death) continue;
      }
      // so does a hunt (the bed's wool: `!kill sheep 3` with fewer sheep near)
      let capped = false;
      if ((a.kind === 'mine' || a.kind === 'hunt') && soft) {
        const got = (after.get(a.item) ?? 0) - (before.get(a.item) ?? 0);
        // a hunt caps only when it got none: sheep of another colour leave the wool short, and the next hunt takes more
        if (a.kind === 'mine' ? got < a.n && !wornOut : got <= 0) {
          job.capped.set(a.item, `!${a.command} got ${Math.max(0, got)}${a.kind === 'hunt' ? ` ${a.item}` : ''}`);
          capped = true;
        }
      }
      if (job.aborted) return `${head()}: stopped by ${job.aborted} after ${took()}${notes()}`;
      const why = reply ? ` (${cutWords(reply, 120)})` : '';
      // food is the last step and some is carried: done, with what is short (no animals left near is common by day one);
      // in a kit with soft targets (the iron kit) also with none carried: everything else is made, and the
      // kit's food was eaten during the mine and the smelt (measured on a fresh world: 14 minutes, 0 of 6 at the end)
      if (g === 0 && a.kind === 'food' && (foodCarried(this.h.slots()) > 0 || soft)) return leave(() => `${head()}: done in ${took()}${tail()}; food ${foodCarried(this.h.slots())} of ${job.targets.find((t) => t.item === 'food')?.n ?? 0}: !${a.command} got nothing${why}; steps: ${list()}`);
      // a hunt for a soft target's material that got nothing drops that target and the job goes on
      if (g === 0 && capped && a.kind === 'hunt' && affordable(this.h.recipes, job.targets, this.h.slots(), this.opts(job)).dropped.length > 0) continue;
      // a craft that found no cell for its table, whose table did not open, or whose request the server
      // refused, is tried again. Measured on fresh worlds, each time the end of an iron kit with its ore mined, the bot
      // in the mine's last cut, one cell wide: `made no furnace (no_table)` (`no free cell next to the bot for a
      // crafting table`), `made no furnace (open_failed)` at a table set down under the cut's floor, `made no furnace
      // (request_failed status 49)`. The job's table is picked up first, so the next try sets one down afresh; when
      // the place is the fault (no cell, a table that did not open) the bot walks home first, where the next steps
      // (the furnace by home, the smelt) are anyway.
      const flake = g === 0 && a.kind === 'craft' && reply !== undefined ? /open_failed|request_failed|no_table/.exec(reply)?.[0] : undefined;
      if (flake && (job.craftRetries ?? 0) < OBTAIN_CRAFT_RETRIES) {
        job.craftRetries = (job.craftRetries ?? 0) + 1;
        const hm = flake === 'request_failed' ? undefined : this.h.home?.();
        this.log.info(`${head()}: !${a.command} made nothing (${flake}): picking the table up${hm ? ', walking home' : ''} and crafting once more (${job.craftRetries} of ${OBTAIN_CRAFT_RETRIES})`);
        this.note(job, `crafted again${hm ? ' at home' : ''} after ${flake === 'open_failed' ? 'a table that did not open' : flake === 'no_table' ? 'no room for a table' : 'a refused request'}`);
        await this.sweep(job);
        if (hm && !job.aborted && !job.death) {
          const walk = `goto ${Math.floor(hm.x)} ${Math.floor(hm.y)} ${Math.floor(hm.z)}`;
          const t1 = this.now();
          const wr = await this.step(line, job, walk, false, undefined, 'goto');
          job.cut = undefined; // (a walk cut by dusk: the night pause is next, the craft after it)
          job.steps.push({ command: walk, ms: this.now() - t1, reply: wr, gained: 0 });
          this.log.info(`${head()}: !${walk}${wr ? ` (${wr})` : ''}`);
        }
        continue;
      }
      // a cook or smelt step that ran out on a cause that clears is tried once more, as the craft is. Measured
      // on a fresh world: the iron kit's last step `!cook got nothing (cook: timeout in the furnace ...)` with the whole
      // kit made (that one was the fuel running out, `no fuel` now); a timeout with the furnace still lit and a refused
      // request are the causes left, and the cooker hands the raw input back before it says either
      const cookFlake = g === 0 && (a.kind === 'cook' || a.kind === 'smelt') && reply !== undefined ? /timeout in the \w+|request failed/.exec(reply)?.[0] : undefined;
      if (cookFlake && (job.cookRetries ?? 0) < OBTAIN_COOK_RETRIES) {
        job.cookRetries = (job.cookRetries ?? 0) + 1;
        this.log.info(`${head()}: !${a.command} got nothing (${cookFlake}): trying once more (${job.cookRetries} of ${OBTAIN_COOK_RETRIES})`);
        this.note(job, `${a.kind === 'cook' ? 'cooked' : 'smelted'} again after ${cookFlake === 'request failed' ? 'a refused request' : 'a furnace timeout'}`);
        continue;
      }
      // a pickaxe worn out before the first ore is no dead end (the next plan replaces it)
      if (g === 0 && !wornOut) {
        job.needsOwner = true; // a step that got nothing at all (decision 0164: an alert; a short done stays a reply)
        return leave(() => `${head()}: stopped after ${took()}: !${a.command} got nothing${why}${notes()}`);
      }
    }
    return leave(() => `${head()}: stopped after ${took()}: ${OBTAIN_MAX_STEPS} steps and not done${notes()}`);
  }

  /**
   * the hunt's search walk (kit-search.ts huntSearch) through the job's own `!goto` steps. True: hunt again (one
   * seen and walked to, or dusk cut the walk: the job plans again after the night and searches again).
   */
  private async search(line: ChatLine, job: ObtainJob, mob: string): Promise<boolean> {
    this.log.info(`get ${job.label}: no ${mob} within 32 and no herd to walk to: looking ${HUNT_SEARCH_OUT} out along the axes`);
    const r = await huntSearch(
      {
        position: () => this.h.position!(),
        seen: () => this.h.seen!(mob),
        standY: (x, z, y) => this.h.standY?.(x, z, y),
        walk: async (p) => {
          await this.step(line, job, `goto ${Math.round(p.x)} ${Math.round(p.y)} ${Math.round(p.z)}`, false, undefined, 'goto');
        },
        cut: () => {
          const c = job.cut !== undefined;
          job.cut = undefined;
          return c;
        },
        stopped: () => job.aborted !== undefined || job.death !== undefined,
        now: () => this.now(),
      },
      mob,
    );
    if (r.note) this.note(job, r.note);
    if (r.cut) job.searched?.delete(mob); // dusk: searched again by day
    return r.found || r.cut;
  }

  /**
   * after a step ended for low health: wait until the health is back at OBTAIN_HEAL_HEALTH (true: plan again;
   * also when dusk comes first: the night pause is next). False: it did not come back within OBTAIN_HEAL_MS, the owner
   * took over, or the bot died.
   */
  private async healWait(job: ObtainJob, head: () => string, command: string): Promise<boolean> {
    const health = (): number => this.h.health?.() ?? 20;
    const from = health();
    const t0 = this.now();
    this.log.info(`${head()}: !${command} stopped at health ${from}: waiting for ${OBTAIN_HEAL_HEALTH}, up to ${Math.round(OBTAIN_HEAL_MS / 1000)} s`);
    job.phase = PHASE_HEAL;
    try {
      while (!job.aborted && !job.death && health() < OBTAIN_HEAL_HEALTH && this.now() - t0 < OBTAIN_HEAL_MS && !this.duskDue(job)) await this.h.wait(POLL_MS);
    } finally {
      job.phase = undefined;
    }
    if (job.aborted || job.death) return false;
    const s = Math.round((this.now() - t0) / 1000);
    if (health() < OBTAIN_HEAL_HEALTH && !this.duskDue(job)) {
      this.log.info(`${head()}: health ${health()} after ${s} s: not back at ${OBTAIN_HEAL_HEALTH}`);
      return false;
    }
    this.log.info(`${head()}: health ${health()} after ${s} s: going on`);
    this.note(job, 'waited for health after a step that stopped for it');
    return true;
  }

  /** add a note once. */
  private note(job: ObtainJob, s: string): void {
    if (!job.notes.includes(s)) job.notes.push(s);
  }

  /**
   * `jobDusk`: the night task's dusk has come since the job last saw day, and there is somewhere to spend the
   * night (kit-night.ts shelterPlan). With nowhere, the job works on tonight as it did before the rule (said once).
   */
  private duskDue(job: ObtainJob): boolean {
    const n = this.h.night;
    if (!n?.enabled()) return false;
    if (!nightNow(n)) {
      if (n.time() !== undefined) job.sawDay = true;
      return false;
    }
    if (job.sawDay !== true) return false;
    const plan = n.plan();
    if (plan.kind !== 'none') return true;
    job.sawDay = false;
    this.log.info(`get ${job.label}: dusk: ${plan.text}: working on`);
    this.note(job, 'worked through a night (nowhere to shelter)');
    return false;
  }

  /**
   * wait out the night where the bot shelters (chat/kit-night.ts shelterPlan; the night rule's shelter is set
   * for tonight when the plan names one), then go on: a smelt the dusk stopped has its output taken first. When the night
   * rule gives its walk up (the shelter unreachable from a mine), the plan is made once more from where the bot stands;
   * with nowhere there either the pause ends and the job works on. A death or the owner ends the wait (the loop handles
   * both).
   */
  private async nightPause(job: ObtainJob, head: () => string): Promise<void> {
    const n = this.h.night!;
    job.sawDay = false;
    const plan = n.plan();
    if (plan.kind === 'none') return; // (the place went between the check and here: the job works on tonight)
    job.nights = (job.nights ?? 0) + 1;
    n.enter(plan);
    const p = job.paused;
    const at = p ? ` at step ${p.step} (${p.command}: ${p.progress})` : ` after ${job.steps.length} step${job.steps.length === 1 ? '' : 's'}`;
    const pauseLine = `${head()}: paused for the night${at}, ${plan.text}; resuming at dawn`;
    this.log.info(pauseLine);
    atLevel('normal', () => this.reply?.(pauseLine));
    job.phase = PHASE_NIGHT;
    job.morningSince = undefined;
    let fellBack = false;
    let workOn = false;
    // `jobMorning`, kit-morning.ts: after the night the job waits on while the morning rule holds it (the
    // sun not up, the undead burning, a hostile near); the night rule keeps the bot in its shelter for the same reason
    // (NightSafety.hold: the shell stays shut, nothing walks the body off)
    let waitedSince: number | undefined;
    let dawnSeen = false;
    try {
      for (;;) {
        if (job.aborted || job.death) break;
        const night = nightNow(n);
        if (night && n.gaveUp()) {
          const fb = fellBack ? undefined : n.fallback();
          fellBack = true;
          if (!fb || fb.kind === 'none') {
            workOn = true;
            break;
          }
          this.log.info(`${head()}: the night's shelter is out of reach: ${fb.text}`);
          n.enter(fb);
        }
        if (!night) {
          if (!dawnSeen) {
            dawnSeen = true;
            if (n.census) this.log.info(`${head()}: morning: near at dawn: ${n.census()}`);
          }
          const why = this.morningHeld();
          if (why && waitedSince === undefined) {
            waitedSince = this.now();
            const line = `${head()}: morning: waiting (${why})`;
            this.log.info(line);
            this.reply?.(line);
            job.phase = PHASE_MORNING;
          }
          if (!why && !n.busy()) break;
        }
        await this.h.wait(NIGHT_POLL_MS);
      }
    } finally {
      job.phase = undefined;
      n.release();
    }
    if (job.aborted || job.death) return;
    // a morning waited for says how long, and what was still near when the wait ended at its cap
    const still = waitedSince !== undefined ? n.holding?.() : undefined;
    const waited = waitedSince !== undefined ? ` after ${Math.round((this.now() - waitedSince) / 1000)} s${still ? ` (the morning did not clear: ${still})` : ''}` : '';
    if (n.census && dawnSeen) this.log.info(`${head()}: morning: near when going on: ${n.census()}`);
    if (workOn) {
      // nowhere to stand tonight: the job works on (as before the rule) and pauses at the next dusk
      job.nights--;
      this.note(job, 'worked through a night (the shelter out of reach)');
      const line = `${head()}: the shelter is out of reach and no roofed spot is near: going on tonight`;
      this.log.info(line);
      this.reply?.(line);
      job.paused = undefined;
      return;
    }
    job.sawDay = true;
    // the smelt the dusk stopped: its input smelted on in the furnace overnight; the output first
    const held = this.h.deaths?.heldFurnace();
    let furnace = '';
    if (held && this.h.deaths) {
      job.phase = 'taking the smelt out of the furnace';
      const f = this.h.deaths.collectFurnace(held);
      job.process = f.process;
      try {
        furnace = `; ${(await f.result).line}`;
      } finally {
        job.process = undefined;
        job.phase = undefined;
      }
    }
    job.notes = job.notes.filter((x) => !/^paused for \d+ nights?$/.test(x));
    this.note(job, `paused for ${job.nights} night${job.nights === 1 ? '' : 's'}`);
    // `morningWay`: the walk back out plans wide of what is still near
    const way = n.wayOut?.();
    if (way) {
      this.log.info(`${head()}: morning: ${way}`);
      this.note(job, 'walked out wide of the hostiles after a night');
    }
    const dawnLine = `${head()}: dawn: going on${waited}${p ? ` (paused at !${p.command})` : ''}${furnace}`;
    this.log.info(dawnLine);
    atLevel('normal', () => this.reply?.(dawnLine));
    job.paused = undefined;
  }

  /** `shellBlocks`: short of the shell's blocks before dusk (once a day), or first after a death the job goes on from. */
  private refillDue(job: ObtainJob): boolean {
    const b = this.h.blocks;
    if (!b?.enabled()) return false;
    if (job.refillNow) return b.short() > 0;
    const n = this.h.night;
    if (!n || !beforeDusk(n)) return false;
    if (job.refillDay === Math.floor((n.time() ?? 0) / 24000)) return false;
    return b.short() > 0;
  }

  /** dig the shell's blocks (the `blocks` process); dusk or the owner ends it. */
  private async refill(job: ObtainJob): Promise<void> {
    const b = this.h.blocks!;
    job.refillNow = false;
    const t = this.h.night?.time();
    if (t !== undefined) job.refillDay = Math.floor(t / 24000);
    const short = b.short();
    job.phase = 'digging blocks for the night shell';
    const r = b.refill();
    job.process = r.process;
    let res: Awaited<typeof r.result> | undefined;
    let done = false;
    void r.result.then((x) => {
      res = x;
      done = true;
    });
    try {
      const t0 = this.now();
      while (!done && !job.aborted && !job.death && this.now() - t0 < OBTAIN_STEP_MS) {
        if (this.h.night && nightNow(this.h.night) && this.h.night.enabled()) break;
        await this.h.wait(POLL_MS);
      }
      if (!done && r.process && !r.process.done) this.h.processes.stop(r.process, 'stopped');
      await this.h.wait(100);
    } finally {
      job.process = undefined;
      job.phase = undefined;
    }
    const got = res ? res.after - res.before : 0;
    const left = b.short();
    this.log.info(`get ${job.label}: the night shell was ${short} blocks short; dug ${got}${left ? `, still ${left} short${res?.reason ? ` (${res.reason})` : ''}` : ''}`);
    job.notes = job.notes.filter((x) => !/^the night shell \d+ blocks short$/.test(x));
    this.note(job, left ? `the night shell ${left} blocks short` : 'dug the night shell\'s blocks');
  }

  /** what a step did that the end line tells: a worn tool replaced, a furnace used again. */
  private noteStep(job: ObtainJob, a: ObtainAction, before: Slots, toolOk: ToolOk | undefined): void {
    if (a.kind === 'craft' && toolOk) {
      const w = replacedBy(before, a.item, toolOk);
      if (w && haveCount(this.h.slots(), a.item) > haveCount(before, a.item)) {
        this.note(job, `replaced the ${w} (worn)`);
        this.log.info(`get ${job.label}: replaced the worn ${w} with a ${a.item}`);
      }
    }
    const f = this.h.furnace?.();
    if (!f) return;
    const mine = job.furnaces.find((x) => x.p.x === f.x && x.p.y === f.y && x.p.z === f.z);
    if (a.kind === 'furnace' && !mine) job.furnaces.push({ p: { ...f }, step: job.steps.length });
    // a smelt at the furnace this job set down after a step walked it off (before: no home, a second furnace crafted)
    else if ((a.kind === 'smelt' || a.kind === 'cook') && mine && job.steps.slice(mine.step).some((s) => /^(mine|gather|food|kill) /.test(s.command))) this.note(job, `used the furnace at ${f.x} ${f.y} ${f.z} again`);
  }

  /** pick up the tables this job left standing (before a step that walks off, and at the end). */
  private async sweep(job: ObtainJob): Promise<void> {
    const t = this.h.tables;
    if (!t || t.standing() <= 0) return;
    job.phase = 'picking up the crafting table';
    const s = t.sweep();
    job.process = s.process;
    try {
      const r = await s.result;
      if (!r) return;
      if (r.picked > 0) this.note(job, r.picked === 1 ? 'picked up the crafting table' : `picked up ${r.picked} crafting tables`);
      if (r.kept > 0) this.note(job, 'the crafting table stays by home');
      for (const p of r.left) this.note(job, `a crafting table left at ${p.x} ${p.y} ${p.z}`);
    } finally {
      job.process = undefined;
      job.phase = undefined;
    }
  }

  /**
   * after a death in the job. Off (`deathReturn`): the end line. On: wait for the respawn, then by the rules
   * (skills/items/death-return.ts) walk back for the drops, take what the furnace holds, and go on (undefined); or the
   * end line with the reason.
   */
  private async afterDeath(job: ObtainJob, head: () => string, took: () => string): Promise<string | undefined> {
    const dd = this.h.deaths;
    const death = job.death!;
    const at = death.step ? ` (at !${death.step})` : '';
    const cause = death.record.cause.replace(/^death\.attack\./, '');
    let held = dd?.heldFurnace();
    let heldText = held ? `; the furnace at ${held.x} ${held.y} ${held.z} holds the smelt` : '';
    if (!dd?.enabled()) {
      job.death = undefined;
      return `${head()}: stopped by a death (${cause}) after ${took()}${at}${heldText}; ${dd?.kept?.() === true ? `${KEPT_WORDS}; !set deathReturn on goes on with the job after a death` : '!set deathReturn on walks back for the drops'}`;
    }
    job.phase = 'waiting for the respawn';
    const t0 = this.now();
    while (!death.feet && !job.aborted && this.now() - t0 < OBTAIN_DEATH_WAIT_MS) await this.h.wait(POLL_MS);
    job.phase = undefined;
    if (job.aborted) return `${head()}: stopped by ${job.aborted} after ${took()}`;
    if (!death.feet) {
      job.death = undefined;
      return `${head()}: stopped by a death (${cause}) after ${took()}${at}: no respawn seen`;
    }
    // (the stopped smelt has told by now where its input is)
    held = dd.heldFurnace();
    heldText = held ? `; the furnace at ${held.x} ${held.y} ${held.z} holds the smelt` : '';
    const plan = deathReturnPlan({ at: death.record.at, cause: death.record.cause, feet: death.feet, sinceMs: this.now() - death.ms, time: dd.time(), returns: job.returns, kept: dd.kept?.() });
    if (!plan.go && plan.kept) {
      job.death = undefined; // nothing dropped (keepInventory): no walk back, the job goes on from the respawn
      atLevel({ level: 'quiet', priority: 'alert' }, () => this.reply?.(`${head()}: died${at} (${cause}); ${plan.why}: going on with the job${heldText}`));
      return undefined;
    }
    if (!plan.go) {
      job.death = undefined;
      dd.goHome();
      return `${head()}: stopped by a death (${cause}) after ${took()}${at}: not going back: ${plan.why}${heldText}`;
    }
    job.returns++;
    const spot = death.record.at!;
    const fmt = (p: Vec3) => `${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)}`;
    atLevel({ level: 'quiet', priority: 'alert' }, () => this.reply?.(`${head()}: died${at} (${cause}); walking back ${Math.round(plan.distance)} blocks to ${fmt(spot)} for the drops${plan.partly ? ' (what fell in the fire or lava burned; only what landed beside it may be left)' : ''}`)); // an alert: a death
    job.phase = 'walking back for the drops';
    const r0 = this.now();
    const rec = dd.recover({ spot, walkTicks: plan.walkTicks, collectTicks: plan.collectTicks, radius: DEATH_COLLECT_RADIUS });
    job.process = rec.process;
    let r: RecoverResult;
    try {
      r = await rec.result;
    } finally {
      job.process = undefined;
      job.phase = undefined;
    }
    if (job.aborted) return `${head()}: stopped by ${job.aborted} after ${took()}`;
    // a second death on the way back is the next loop's (its own return, at most DEATH_RETURN_MAX a job)
    if (job.death !== death) return undefined;
    const got = stacksRecovered(death.slots, dd.allSlots());
    let furnace = '';
    let taken = 0;
    if (held) {
      job.phase = 'taking the smelt out of the furnace';
      const f = dd.collectFurnace(held);
      job.process = f.process;
      try {
        const fr = await f.result;
        taken = fr.taken;
        furnace = `; ${fr.line}`;
      } finally {
        job.process = undefined;
        job.phase = undefined;
      }
      if (job.aborted) return `${head()}: stopped by ${job.aborted} after ${took()}`;
      if (job.death !== death) return undefined;
    }
    job.death = undefined;
    const secs = Math.round((this.now() - r0) / 1000);
    const lost = Object.entries(got.lost).map(([k, v]) => `${v} ${k}`);
    const line = `recovered ${got.got} of ${got.of} stacks`;
    this.note(job, line);
    job.steps.push({ command: `recover ${got.got}/${got.of}`, ms: this.now() - r0, reply: r.reason, gained: got.got });
    this.log.info(`${head()}: after the death: ${line} in ${secs} s (${r.arrived ? 'arrived' : r.reason})${lost.length ? `; lost ${lost.join(', ')}` : ''}${furnace}`);
    if (got.got === 0 && taken === 0) return `${head()}: stopped by a death (${cause}) after ${took()}${at}: nothing recovered (${r.arrived ? 'no drops left at the spot' : r.reason})${heldText}`;
    this.reply?.(`${head()}: ${line} in ${secs} s${lost.length ? ` (lost ${lost.slice(0, 4).join(', ')})` : ''}${furnace}; going on with the job`);
    return undefined;
  }

  /** The job's reply (the start line's): the live lines after a death. */
  private reply: ((m: string) => void) | undefined;

  /** the slots a death drops, kept while the job runs (the death event may come after the clear). */
  private alive: (ItemStack | null)[] = [];

  private snapshot(): void {
    const all = this.h.deaths?.allSlots();
    if (!all) return;
    const s = all.map((x) => (x && x.count > 0 ? { ...x } : null));
    if (s.some((x) => x)) this.alive = s;
  }

  /** the bot died (tasks/respawn.ts event): the job notes it; the step's process was stopped by the death. */
  onDeath(record: DeathRecord): void {
    const j = this.job;
    if (!j || j.aborted) return;
    const now = (this.h.deaths?.allSlots() ?? []).map((x) => (x && x.count > 0 ? { ...x } : null));
    const slots = now.filter((x) => x).length >= this.alive.filter((x) => x).length ? now : this.alive;
    j.death = { record, ms: this.now(), slots, step: j.step && j.step.kind !== 'done' && j.step.kind !== 'stuck' ? j.step.command : undefined };
    this.log.info(`get ${j.label}: died (${record.cause}) at ${j.death.step ? `!${j.death.step}` : 'a plan'}; ${slots.filter((x) => x).length} stacks dropped`);
  }

  /** the respawn settled (tasks/respawn.ts afterRespawn): the job may walk back now. */
  readonly afterRespawn: RespawnHook = (feet) => {
    const d = this.job?.death;
    if (d && !d.feet) d.feet = { ...feet };
  };

  /** a job runs. */
  get running(): boolean {
    return this.job !== undefined;
  }

  /** a job waits out a night or its morning (the night rule holds the dawn for the morning rule only then). */
  get nightPaused(): boolean {
    return this.job?.phase === PHASE_NIGHT || this.job?.phase === PHASE_MORNING;
  }

  /**
   * `jobMorning`: why the paused job's morning is held now: the rule's answer (kit-morning.ts morningBlock),
   * and never longer than MORNING_MAX ticks of wall clock from its first answer (on a server whose clock stands still
   * the rule's own bound, counted in ticks since dawn, never comes).
   */
  morningHeld(): string | undefined {
    const j = this.job;
    const n = this.h.night;
    if (!j || !n?.morning || !this.nightPaused) return undefined;
    const why = n.morning();
    if (!why) return undefined;
    j.morningSince ??= this.now();
    return this.now() - j.morningSince >= MORNING_MAX * 50 ? undefined : why;
  }

  /** the job takes the respawn (the afk task's walk home is skipped) while it goes back for the drops. */
  claimsRespawn(): boolean {
    return this.job?.death !== undefined && (this.h.deaths?.enabled() ?? false);
  }

  /** Dispatch one command, wait for its process to end; the last reply seen meanwhile. */
  /**
   * Track RF44 (Realm check 41): the chain's ingredients out of the chests at home (homeIngredients), once a job. True when
   * something came (the job plans again); a note says what (`took 2 oak_log and 3 diamond from the chests at home`).
   */
  private async fromHome(job: ObtainJob): Promise<boolean> {
    job.homeTried = true;
    const src = this.h.fromHome!;
    const want = homeIngredients(this.h.recipes, job.targets, this.planSlots(), src.stock(), this.opts(job));
    if (want.size === 0) return false;
    const asked = [...want].map(([k, n]) => `${n} ${k}`).join(', ');
    job.phase = `taking ${asked} from the chests at home`;
    this.log.info(`get ${job.label}: the chain uses ${asked} of the chests at home: taking ${want.size === 1 ? 'it' : 'them'} first`);
    const r = await src.take(want);
    job.phase = undefined;
    const got = [...r.got].filter(([, n]) => n > 0);
    if (got.length) job.notes.push(`took ${got.map(([k, n]) => `${n} ${k}`).join(' and ')} from the chests at home`);
    if (r.why) this.log.info(`get ${job.label}: from home: ${r.why}`);
    return got.length > 0 && !job.aborted;
  }

  private async step(line: ChatLine, job: ObtainJob, command: string, soft = false, wear?: { block: string; toolOk: ToolOk }, kind?: string): Promise<string | undefined> {
    const name = STEP_PROCESS[command.split(' ')[0]!];
    const before = new Set(this.h.processes.userProcesses());
    const startSlots = wear ? this.h.slots().map((s) => (s ? { ...s } : null)) : [];
    let last: string | undefined;
    const seen = (m: string): void => {
      last = m;
    };
    this.replies = seen;
    try {
      this.dispatching = true;
      try {
        this.h.dispatch(line, command);
      } finally {
        this.dispatching = false;
      }
      const t0 = this.now();
      let p: Process | undefined;
      while (!p && this.now() - t0 < OBTAIN_START_MS && !job.aborted) {
        p = this.h.processes.userProcesses().find((x) => !before.has(x) && x.name === name);
        if (!p) await this.h.wait(100);
      }
      job.process = p;
      job.flights = undefined;
      if (!p) return last;
      // the flights while the step runs (kit-flights.ts); a step that is mostly flight ends early
      const flights = new StepFlights();
      const fin = (mostly: boolean): void => {
        const text = flights.text(this.now());
        job.flights = text ? { text, seconds: (this.now() - t0) / 1000, mostly } : undefined;
      };
      const total = (): number => this.h.slots().reduce((n, s) => n + (s?.count ?? 0), 0);
      const first = total();
      let most = first;
      while (!p.done && !job.aborted && this.now() - t0 < OBTAIN_STEP_MS) {
        flights.observe(this.h.preempt?.(), this.now());
        most = Math.max(most, total());
        if (flights.mostly(this.now() - t0, this.now(), most - first)) {
          this.log.info(`get ${job.label}: !${command} was mostly flight (${flights.text(this.now())} in ${Math.round((this.now() - t0) / 1000)} s): ending the step`);
          this.h.processes.stop(p, 'stopped');
          fin(true);
          await this.h.wait(300);
          return last;
        }
        if (!job.death) this.snapshot(); // what a death would drop
        // the worn-tool limit mid-step: the miner (and the digger with the worn pickaxe already in hand) digs
        // on until it breaks; the job ends the step at the limit and the next plan crafts a fresh pickaxe
        if (wear && pickaxeWore(startSlots, this.h.slots(), wear.block, wear.toolOk)) {
          this.log.info(`get ${job.label}: the pickaxe reached the worn-tool limit during !${command}: ending the step to replace it`);
          this.h.processes.stop(p, 'stopped');
          await this.h.wait(300);
          return 'the pickaxe reached the worn-tool limit';
        }
        // dusk ends a step that walks or waits (the job waits out the night where the bot shelters), and so does
        // the shell's blocks' window before it when they are short
        if (kind && DUSK_STOPS.has(kind)) {
          const cut = this.duskDue(job) ? 'dusk' : this.refillDue(job) ? 'refill' : undefined;
          if (cut) {
            this.log.info(`get ${job.label}: ${cut === 'dusk' ? 'dusk' : 'the night shell is short of blocks before dusk'}: ending !${command}`);
            job.cut = cut;
            this.h.processes.stop(p, 'stopped');
            await this.h.wait(300);
            return last;
          }
        }
        await this.h.wait(POLL_MS);
      }
      fin(false);
      if (!p.done) {
        this.h.processes.stop(p, 'stopped');
        // a mine step for soft targets ends at the limit with what it got (the job goes on)
        if (soft) last = `the step's ${Math.round(OBTAIN_STEP_MS / 60_000)}-minute limit`;
        else job.aborted ??= `the step's ${Math.round(OBTAIN_STEP_MS / 60_000)}-minute limit (!${command})`;
      }
      // the process's own end reply comes after its result: a moment for it
      await this.h.wait(300);
      return last;
    } finally {
      job.process = undefined;
      if (this.replies === seen) this.replies = undefined;
    }
  }

  /** Every reply the bot sends (wired over chat.say): the running step keeps the last one. */
  replies: ((m: string) => void) | undefined;
  observeReply(m: string): void {
    if (!m.startsWith('get') && !m.startsWith('getting')) this.replies?.(m);
  }

  /** `!get stop` (or a replacing `!get`): the job and its step's process. */
  stop(why = 'stopped'): string | undefined {
    const j = this.job;
    if (!j) return undefined;
    j.aborted = why === 'stopped' ? '!get stop' : why;
    j.silent = true;
    const p = j.process;
    if (p && !p.done) this.h.processes.stop(p, 'stopped');
    this.job = undefined;
    return `stopped get ${j.label} after ${j.steps.length} step${j.steps.length === 1 ? '' : 's'}${j.step && j.step.kind !== 'done' && j.step.kind !== 'stuck' ? ` (at !${j.step.command})` : ''}`;
  }

  status(): string | undefined {
    const j = this.job;
    if (!j) return undefined;
    const s = j.phase ?? (j.step && j.step.kind !== 'done' && j.step.kind !== 'stuck' ? `!${j.step.command}` : 'planning');
    return `get ${j.label}: step ${j.steps.length + 1} ${s}${j.process ? `: ${j.process.status().line}` : ''} (${Math.round((this.now() - j.startedAt) / 1000)} s)`;
  }

  dispose(): void {
    this.stop('dispose');
    this.offCommand();
  }
}

const kits = new WeakMap<object, ObtainController>();

/** The obtain controller of a task (tests). */
export function obtainControlOf(task: object): ObtainController | undefined {
  return kits.get(task);
}

/**
 * Register the obtain job on `!get` (tasks/registry.ts, after the crafter): `!get <craftable>` and `!get kit`.
 * Needs `!get` (walking) and `!craft`; without them `!get` keeps the catalog's reply.
 */
/** what the afk task hands the obtain job for a death (tasks/registry.ts). */
export interface KitExtra {
  respawn?: { onEvent(fn: (e: { kind: string; death?: DeathRecord }) => void): () => void; afterRespawn(hook: RespawnHook): void };
  clock?: { readonly time: number | undefined };
  /** The afk task's walk home after a respawn (skipped while the job claims the respawn). */
  goHome?: () => void;
  /** the night rule and the night process (the dusk rule's shelter, its bed, its hold on the bot). */
  night?: { safety: NightSafety; process: { wants(): boolean; beds(): Vec3[] } };
}

export function registerKitCommands(d: CommandDeps, extra: KitExtra = {}): ObtainController | undefined {
  const get = getControllerOf(d.task);
  const craft = craftControlOf(d.task);
  const world = d.mobility?.world;
  if (!get || !craft || !world || !d.processes) return undefined;
  const processes = d.processes;
  const { skills, pve } = d;
  const home = (): Vec3 | undefined => d.task.home?.get();
  /** Every slot a death drops (the main inventory, the armour, the offhand). */
  const allSlots = (): (ItemStack | null)[] => [...world.inventory.slots.slice(0, 36), ...(world.inventory.window(WINDOW_ARMOR)?.slots ?? []), ...(world.inventory.window(WINDOW_OFFHAND)?.slots ?? [])];
  const cancelSkills = (): void => {
    if (pve?.mover.nav.busy) pve.mover.cancel();
    skills?.cancel();
  };
  const crafter = craft.crafter;
  const tables: ObtainTables = {
    hold: (on) => {
      crafter.holdTables = on;
    },
    standing: () => crafter.pendingTables.filter((p) => world.blockAt(p)?.name === 'crafting_table').length,
    sweep: () => {
      const keep = (p: Vec3): boolean => {
        const h = home();
        return !!h && Math.hypot(p.x - h.x, p.y - h.y, p.z - h.z) <= TABLE_HOME_KEEP;
      };
      const p = processes.add(
        new WorkProcess(
          'tables',
          'picking up the crafting table',
          async (cancelled) => {
            const r = await crafter.sweepTables({ radius: TABLE_SWEEP, keep, cancelled });
            return { picked: r.picked.length, kept: r.kept.length, left: r.left };
          },
          cancelSkills,
        ),
      );
      return { process: p, result: p.result };
    },
  };
  const deaths: ObtainDeaths | undefined =
    skills && pve
      ? {
          enabled: () => d.settings.get('deathReturn'),
          kept: () => keepsInventory(d.conn),
          time: () => extra.clock?.time,
          allSlots,
          recover: (req) => {
            const mover = settingsMover(skills, d.settings);
            const p = processes.add(new RecoverProcess({ goto: (g, o) => mover.goto(g, o), collect: (r, t, o) => skills.collect(r, t, o), cancel: cancelSkills, log: d.log }, req));
            return { process: p, result: p.result };
          },
          heldFurnace: () => smeltControlOf(d.task)?.held(),
          collectFurnace: (at) => {
            const s = smeltControlOf(d.task);
            if (!s) return { result: Promise.resolve({ line: 'no smelter', taken: 0 }) };
            const p = s.collect(at);
            return { process: p, result: p.result.then((r) => ({ line: smeltLine(r), taken: Object.values(r.cook?.cooked ?? {}).reduce((a, b) => a + b, 0) })) };
          },
          goHome: () => extra.goHome?.(),
        }
      : undefined;
  // the shell's blocks (`shellBlocks`): dug near the bot, never in the base, with the tools the worn rule allows
  const refillPorts =
    skills && pve
      ? refillDeps({
          blockAt: (p) => world.blockAt(p),
          position: () => d.position() ?? { x: 0, y: 0, z: 0 },
          slots: () => world.inventory.slots,
          usable: () => {
            const ok = survivalKitOf(d.task)?.toolOk;
            return ok ? world.inventory.slots.map((x) => (x && ok(x) ? x : null)) : world.inventory.slots;
          },
          base: () => d.mobility?.skills.nav.breakRules().protectedArea,
          keep: () => [extra.night?.safety.shelter],
          goto: (p, r) => settingsMover(skills, d.settings).goto({ type: 'near', p, r }, { timeoutTicks: 600 }),
          gotoColumn: (x, z) => settingsMover(skills, d.settings).goto({ type: 'xz', x, z }, { timeoutTicks: 2400 }),
          dig: (p) => skills.dig(p),
          collect: () => skills.collect(4, 60),
          log: d.log,
        })
      : undefined;
  const blocks: ObtainBlocks | undefined = refillPorts
    ? {
        enabled: () => d.settings.get('shellBlocks'),
        short: () => shellShort(world.inventory.slots),
        refill: () => startRefill(processes, refillPorts, SHELL_BLOCKS, cancelSkills, d.log),
      }
    : undefined;
  // the dusk rule's night (`jobDusk`): the shelter for tonight when the owner's does not fit, put back at dawn
  const nx = extra.night;
  let saved: { was: Vec3 | undefined; set: Vec3 } | undefined;
  const planInputs = () => {
    const sd = pve?.sealDeps();
    const solid = sd?.solid ?? (() => undefined);
    const name = sd?.block;
    return {
      feet: d.position(),
      // the night shell walls in tonight: `nightShell` on and its blocks carried
      shellOn: d.settings.get('nightShell') && shellShort(world.inventory.slots) === 0,
      openSky: (p: Vec3) => underOpenSky({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 }, solid, name),
      enclosed: (p: Vec3) => enclosedSpot(p, solid, name),
    };
  };
  // the hostiles the morning rule looks at (the pve layer's threats, alive; burning, for the census: a fire hurt just seen)
  const morningMobs = (r = MORNING_NEAR): MorningMob[] => {
    const at = d.position();
    const out: MorningMob[] = [];
    if (!at || !pve) return out;
    const now = performance.now();
    for (const e of world.entities.values()) {
      if (!pve.isThreat(e)) continue;
      const st = pve.mobs.get(e.runtimeId);
      if (st?.dead) continue;
      const f = entityFeet(e);
      const dist = Math.hypot(f.x - at.x, f.y - at.y, f.z - at.z);
      if (dist > r) continue;
      out.push({ type: e.type.replace(/^minecraft:/, ''), dist, burning: st?.lastHurtData === 7 && st.lastHurtAt !== undefined && now - st.lastHurtAt <= BURNING_MS });
    }
    return out;
  };
  /** the end of the walk out's wide avoidance (`morningWay`). */
  let wayTimer: ReturnType<typeof setTimeout> | undefined;
  const night: ObtainNight | undefined =
    nx && pve
      ? {
          enabled: () => d.settings.get('jobDusk'),
          time: () => extra.clock?.time,
          dusk: DUSK,
          dawn: DAWN,
          plan: () => shelterPlan({ ...planInputs(), bed: d.settings.get('autoSleep') ? nx.process.beds()[0] : undefined, shelter: saved ? saved.was : nx.safety.shelter, home: home() }),
          fallback: () => herePlan(planInputs()),
          enter: (plan) => {
            d.log.info(`obtain: the night ${plan.text} (${plan.kind})`);
            if (!plan.set || (nx.safety.shelter && sameCell(nx.safety.shelter, plan.set))) {
              // the step the job just ended cancelled the walk the night rule had begun: that try does not count
              if (plan.kind !== 'none') nx.safety.retryNow();
              return;
            }
            saved = { was: saved ? saved.was : nx.safety.shelter, set: { ...plan.set } };
            nx.safety.setShelter(plan.set);
          },
          gaveUp: () => nx.safety.state === 'gave_up',
          release: () => {
            // the owner's shelter back (not when the owner set another one meanwhile)
            if (saved && nx.safety.shelter && sameCell(nx.safety.shelter, saved.set)) nx.safety.setShelter(saved.was);
            saved = undefined;
          },
          busy: () => nx.process.wants() || nx.safety.wantsControl(),
          // `jobMorning`, kit-morning.ts
          morning: () => (d.settings.get('jobMorning') ? morningBlock({ time: extra.clock?.time, dawn: DAWN, dusk: DUSK, mobs: morningMobs() }) : undefined),
          holding: () => {
            const m = nearestHolding(morningMobs());
            return m ? `${m.type} ${Math.round(m.dist)} blocks off` : undefined;
          },
          census: () => censusText(morningMobs(MORNING_CENSUS)),
          // `morningWay`, kit-morning.ts: the navigator's mob avoidance out to MORNING_WAY_RADIUS for a while
          wayOut: () => {
            const kit = survivalKitOf(d.task);
            const near = morningMobs(MORNING_CENSUS);
            const r = kit ? morningWayRadius({ on: d.settings.get('morningWay'), base: kit.settings().avoidMobRadius }) : undefined;
            if (!kit || r === undefined) return undefined;
            kit.overrides.avoidMobRadius = r;
            if (wayTimer) clearTimeout(wayTimer);
            wayTimer = setTimeout(() => {
              wayTimer = undefined;
              if (kit.overrides.avoidMobRadius === r) delete kit.overrides.avoidMobRadius;
              d.log.info(`obtain: the walk out's avoidance radius is back at ${kit.settings().avoidMobRadius}`);
            }, MORNING_WAY_MS);
            wayTimer.unref?.();
            return `the walk out keeps ${r} blocks from hostiles for ${Math.round(MORNING_WAY_MS / 1000)} s (near: ${censusText(near, 4)})`;
          },
        }
      : undefined;
  const c = new ObtainController({
    dispatch: (line, command) => d.chat.handle({ ...line, body: `${d.chat.prefix}${command}`, message: `${d.chat.prefix}${command}` }),
    processes,
    slots: () => slotsWithoutRecovered(world.inventory), // a player's things fetched by !recover are not the kit's (decision 0165 addendum)
    recipes: craft.recipes,
    options: () => {
      // a furnace where the cooker looks, a coal ore near, the worn armour and the offhand
      const me = d.mobility?.loop.state.pos;
      const coal = me ? coalNearOutsideBase(world, me, d.mobility?.skills.nav.breakRules().protectedArea) : false;
      const worn = [...(world.inventory.window(WINDOW_ARMOR)?.slots ?? []), ...(world.inventory.window(WINDOW_OFFHAND)?.slots ?? [])];
      // a bed where the night rule sleeps; the worn-tool rule (a worn pickaxe harvests nothing for the plan)
      const toolOk = survivalKitOf(d.task)?.toolOk;
      // Track FD2: wool sheared before a sheep is killed (chat/commands-shear.ts)
      const shear = (colour: string): boolean => shearControlOf(d.task)?.canShear(colour) ?? false;
      return { ...craft.chainOptions(), furnaceNear: (smeltControlOf(d.task)?.furnaces().length ?? 0) > 0, coalNear: coal, worn, bedNear: (bedControlOf(d.task)?.beds().length ?? 0) > 0, ...(toolOk ? { toolOk } : {}), shear };
    },
    onCommand: (fn) => d.chat.onCommand(fn),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    herd: (kind, skip) => {
      // the food commands' herd memory
      const food = foodControllerOf(d.task);
      const herds = food ? foodExtrasOf(food)?.herds : undefined;
      const me = d.mobility?.loop.state.pos;
      if (!herds || !me) return undefined;
      const m = herds.next(me, { leave: d.settings.get('foodLeave'), kinds: [kind], skip });
      return m ? { x: m.x, y: m.y, z: m.z, key: cellKey(m.cx, m.cz) } : undefined;
    },
    log: d.log,
    tables,
    furnace: () => smeltControlOf(d.task)?.furnaces()[0],
    ...(deaths ? { deaths } : {}),
    ...(night ? { night } : {}),
    ...(blocks ? { blocks } : {}),
    sayEnd: (m, tag) => void d.chat.sayKept(m, tag), // the end line past the rate limit
    // the flights in a step (kit-flights.ts) and the hunt's search walk (kit-search.ts)
    preempt: preemptPort({ active: () => processes.active, position: () => d.position(), entities: () => world.entities.values(), dead: (id) => pve?.mobs.get(id)?.dead === true }),
    ...searchPorts({
      position: () => d.position(),
      // Track RF30: an animal in a pen is no hunt's (the kill leaves it alone): not one the search walk has found
      entities: () => [...world.entities.values()].filter((e) => !pve?.killPen?.(e, false)),
      dead: (id) => pve?.mobs.get(id)?.dead === true,
      solid: (x, y, z) => {
        const b = world.blockAt({ x, y, z });
        if (!b) return undefined;
        const c = d.mobility?.skills.nav.grid?.cls(x, y, z);
        return c ? c.boxes.length > 0 && !c.liquid : b.name !== 'air' && !b.name.endsWith(':air');
      },
    }),
    position: () => d.position(),
    health: () => world.self.health,
    home,
    // Track RF44: a craft's ingredients from the chests at home first (the `!get` stock's rules: loose, plain gear)
    fromHome: {
      stock: () => getControllerOf(d.task)?.stock?.homeLoose?.() ?? new Map(),
      take: async (want) => {
        const got = new Map<string, number>();
        const st = getControllerOf(d.task)?.stock;
        if (!st) return { got, why: 'no home stock' };
        for (const [item, n] of want) {
          const r = await st.take(item, n).done;
          if (!r) return { got, why: 'stopped' };
          got.set(item, r.got);
          if (r.got < n && r.why) return { got, why: `${item}: ${r.why}` };
        }
        return { got };
      },
    },
  });
  // the night rule keeps the bot in its shelter past dawn (the shell shut, no walk home) while the morning
  // rule holds a job that waited out the night there
  if (nx && night) nx.safety.hold = () => c.morningHeld();
  // the blocks chore (`shellBlocks`): by day, nothing else running, no hostile within BLOCKS_THREAT that can reach the
  // bot or shoot it: the shell's blocks back (after a respawn before the walk home, the morning after a death in the
  // night). Track CT1: the mend chore's rule (tasks/mend-threat.ts choreThreat, by the fight's own tests); before, any
  // hostile within 16: drowned penned in water under the home floor held the chore off for good.
  let chore: BlocksChore | undefined;
  if (refillPorts && blocks && pve) {
    const near = choreThreatOf(fightThreatDeps(world, pve), () => d.position() ?? { x: 0, y: 0, z: 0 }, BLOCKS_THREAT);
    const threat = (): ReturnType<typeof near> => (d.position() ? near() : undefined);
    chore = processes.add(
      new BlocksChore({
        enabled: () => blocks.enabled(),
        short: () => blocks.short(),
        isDay: () => extra.clock?.time !== undefined && isChoreTime(extra.clock.time),
        threat,
        busy: () => c.running || processes.userProcesses().length > 0 || (processes.active !== undefined && processes.active.name !== 'home') || respawnClaimed(d.task) || heldBySave(d.task, 'the blocks chore') !== undefined,
        refill: (cancelled) => refillBlocks(refillPorts, SHELL_BLOCKS, cancelled),
        cancel: cancelSkills,
        log: d.log,
      }),
    );
  }
  // deaths in a job; the job's walk back holds the afk task's walk home (respawnClaimed)
  extra.respawn?.onEvent((e) => {
    if (e.kind === 'death' && e.death) c.onDeath(e.death);
  });
  extra.respawn?.afterRespawn(c.afterRespawn);
  claimRespawn(d.task, () => c.claimsRespawn(), 'obtain');
  // every reply goes through chat.say: the running step keeps the last one for the end line
  const say = d.chat.say.bind(d.chat);
  d.chat.say = (m, tag) => {
    c.observeReply(m);
    return say(m, tag);
  };
  get.obtain = {
    run: (line, name, n, reply) => {
      if (craft.recipes.size === 0) return false;
      const item = itemAlias(name);
      const isKit = name === 'kit' || kitWords(name.split('_'));
      const iron = ironKitWords(name.split('_'));
      // a smelted item (`iron_ingot`) is the obtain job's too (mined, then smelted)
      if (!isKit && !iron && craft.recipes.byOutput(item).length === 0 && !smeltInputsOf(item)) return false;
      const kitName = iron ? 'kit_iron' : isKit ? 'kit' : undefined;
      const { label, targets } = ObtainController.targetsFor(kitName ?? item, n, kitName || n === undefined ? 0 : c.carried(item));
      get.stop();
      c.start(line, label, targets, reply);
      return true;
    },
    stop: () => c.stop(),
    status: () => c.status(),
    last: () => c.last, // `!get status` names the last job
  };
  kits.set(d.task, c);
  const stop = d.task.stop.bind(d.task);
  d.task.stop = () => {
    if (chore) processes.stop(chore, 'dispose');
    if (wayTimer) clearTimeout(wayTimer);
    c.dispose();
    get.obtain = undefined;
    stop();
  };
  return c;
}

/** words of `!get` that name the iron kit (`kit iron`, `iron kit`). */
export function ironKitWords(args: readonly string[]): boolean {
  const w = args.map((a) => a.toLowerCase());
  return w.length === 2 && ((w[0] === 'kit' && w[1] === 'iron') || (w[0] === 'iron' && w[1] === 'kit'));
}

/**
 * a coal ore known within COAL_NEAR of `me` and outside the base round home (`area`, the break rules'
 * protectRadius sphere). The miner refuses ore inside the base (`protected_area`); measured on a fresh mountain world
 * with home set, the fuel step `!mine coal_ore 4` refused 816 known coal ores and got nothing. With none outside the
 * base the fuel is planks or logs.
 */
export function coalNearOutsideBase(world: { find(pred: (b: { name: string }, p: Vec3) => boolean, opts: { origin: Vec3; radius: number; max: number }): unknown[] }, me: Vec3, area: { x: number; y: number; z: number; r: number } | undefined): boolean {
  const inBase = (p: Vec3): boolean => !!area && Math.hypot(p.x + 0.5 - area.x, p.y + 0.5 - area.y, p.z + 0.5 - area.z) <= area.r;
  return world.find((b, p) => (b.name === 'coal_ore' || b.name === 'deepslate_coal_ore') && !inBase(p), { origin: me, radius: COAL_NEAR, max: 1 }).length > 0;
}

/** Words of `!get` that name the early kit. */
export function kitWords(args: readonly string[]): boolean {
  const w = args.map((a) => a.toLowerCase());
  return w[0] === 'kit' && (w.length === 1 || (w.length === 2 && (w[1] === 'early' || w[1] === 'starter')));
}