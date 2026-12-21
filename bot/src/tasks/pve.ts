// PvE behaviours on the AFK task (docs/pve.md): guard, flee, follow, come,
// kill, and a resumable goto. PvE ONLY: nothing here ever targets a player (the combat skill refuses
// players itself, and every target list below skips them).
//
// Every behaviour is a process of the ProcessManager
// (tasks/process/manager.ts, docs/processes.md), which gives control to one of them at a time:
//   flee (100) > guard fighting in place (85) > night shelter (80) > guard fight (60)
//   > the owner's command: goto / follow / come / kill / gather (40, newest on top) > home return (20)
// A pre-empted process is paused and resumed when the higher one ends (follow starts again, the goto
// is planned again, a kill job looks for its next target). The settings (guardRadius, fleeHealth,
// followDistance, sprint, allowBreak, ...) are read live from RuntimeSettings (config/settings.ts).
//
// Rules (evaluated every tick by the manager through the processes' wants()):
// - flee (v2, docs/dev/pve.md "The flight on foot"): health below `fleeHealth` (default 8) with a
//   hostile alive within 16 blocks, or a creeper within 6 with health below 10 -> first the runAway
//   goal to 12 blocks from every threat; then the shelter (else home) only when no threat is between
//   (its bearing more than 60 degrees off the home bearing, or it is farther than home); otherwise on
//   running away (up to 40 blocks), re-planned every 2 s. While fleeing and 8 blocks clear of every
//   hostile it eats below health 10. While the health stays low the bot only defends in place. Not
//   while night safety is already walking to the shelter (same place; interrupting would count as a
//   failed retreat). A kill job does not survive a flight.
// - trip readiness (tasks/process/readiness.ts): come / follow / kill / a walk of more
//   than 16 blocks first eats and puts on armour when food or health is below 14.
// - guard (when on): the hostile closest to the bot (or the one that hit it in the last 10 s, or one
//   that targets it) within `guardRadius` of the home point (of the bot when no home is set or while
//   a command runs) is fought. Neutral mobs only when they hit or target the bot. Players never. Not
//   while a kill job is the active process (it is fighting already). a mob not within reach
//   needs a probe path of at most `guardReach` blocks (else ignored 30 s); during a user walk only mobs
//   within reach or melee threats within 6 path blocks (`guardWhileWalking`; docs/pve.md).
// - night: while night safety wants the shelter, inside it the bot only defends in place (85, above
//   the night process); on the way there guard does not interrupt (60 < 80).
// - after a guard fight (not in place) the drops within 8 blocks are picked up; with no command
//   running and a home set, the bot walks home (the home-return process, dropped by any new command).
import type { Metrics } from '../connection/metrics.ts';
import { RuntimeSettings } from '../config/settings.ts';
import { silentLogger, type Logger } from '../log.ts';
import { events } from '../events/bus.ts'; // decision 0059: combat.flee
import { bladeScore, CombatController, FIGHT_WALK, strikeDamage, type CombatLoop, type CombatMover, type FightOptions, type FightResult } from '../skills/combat/combat.ts';
import { ARCHER_TYPES, bareType, bodyHitNote, classify, damageCauseWords, entityFeet, isFlying, isPlayerEntity, MobTracker, poisonLeft, RANGED_TYPES, typeMatches, type MobState } from '../skills/combat/hostiles.ts';
import * as targeting from '../skills/combat/targeting.ts'; // reachability-aware targeting, creeper rank
import { MOVED, PathReach, probeNavOf } from '../skills/combat/pathReach.ts'; // path-reachable guard targets
import { HOME_WAY_PROBING, PENDING_NEAR, WAIT_MAX_MS } from './mend-threat.ts'; // Track RF45: the chore gate's probe rules (Track RF59: the quiet wait)
import { Reflex, REFLEX_REACH } from '../skills/combat/reflex.ts'; // the always-on strike layer
import { dodgeStep, POTION_STEP_TICKS, potionSideStep, safeHeading, type DodgeShooter, type LeaveBudget } from '../skills/combat/dodge.ts'; // across the line of fire
import { HOSTILE_FALL_RESERVE, type FallPolicy } from '../skills/fall/policy.ts';
import { canSealHere, openCellsText, ownShellBlock, seal, shellLeftBehind, sealCells, sealItems, openSide, shellGaps, SEAL_BLOCKS, wildPlant, type SealDeps } from '../skills/survival/seal.ts'; // the last floor
import { clickableName } from '../skills/place/place.ts'; // the seal's faces
import { FollowController, type FollowLoop, type FollowTarget } from '../skills/follow/follow.ts';
import type { Goal, NavGoal } from '../skills/nav/goals.ts';
import { nearWay } from '../skills/nav/nearway.ts'; // Track PF2: the bow's walk to a place with a line
import type { GotoOptions, SkillResult } from '../skills/types.ts';
import { headInWater } from '../skills/survival/surface.ts';
import { boundedBite, chooseFood, foodInfo, regenMark } from '../skills/survival/eat.ts'; // the eat floor; Track RF24: the recovery mark natural regeneration reaches
import { EAT_BEFORE_SPRINT_LOST } from '../skills/survival/index.ts';
import { BladeProcess, type BladeSmith } from './process/blade.ts';
import { RiseProcess, type RiseView } from './creeper-rise.ts'; // `creeperRise`
import { HEAL_FAR, HealHomeProcess } from './heal-home.ts'; // `healHome`
/** `healHome`: a far leg of the flight on foot keeps within this of home (or of the flight's start if farther). */
export const FLEE_TETHER = 64;
import { throwawayCount } from '../skills/mine/wire.ts'; // the rise's blocks
import { ArchersProcess, ARCHERS_MIN, ARCHERS_RANGE, type ArcherSeen, type ArchersView } from './work-archers.ts'; // `workArchers`
import { arrowsCarried, bestBowSlot, BOW_HIT_MS, bowChoice, bowGearSlots, BowShooter, bowTarget, hasInfinity, hitterFirst, isPhantom, lineStand, meleeClose, PHANTOM_MISSES, phantomLeft, rangedScore, TargetTrack, type BowInLine, type BowPick, type BowView, type ShootOptions } from '../skills/combat/bow.ts'; // `mobBow`, decision 0172
import { BOW_FIRST_LOOK_MS, BOW_HANDOVER_MS, BOW_LOOK_GAP_MS, BowProcess, type BowStand } from './bow-guard.ts'; // `mobBow`
import { Hotbar } from '../world/hotbar.ts';
import { notInView } from '../world/seen.ts';
import type { Inventory } from '../world/inventory.ts';
import { armourScore, WINDOW_ARMOR } from '../skills/survival/armour.ts';
import type { EntityInfo, ItemStack, PacketSource, Vec3 } from '../world/types.ts';
import { dropOrders, junkOf, junkPickup, type JunkItem, type JunkOptions } from '../skills/inventory/junk.ts';
import { guardedNames, ownedGearSlots } from '../skills/inventory/owned.ts';
import { recoveredSlots } from '../skills/items/recovered.ts'; // Track RF5: a player's things are never junk
import { etaFor, GotoProcess, navRemaining, settingsMover, type GotoProcessOptions, type ProcessMover } from './process/goto.ts';
import { BaseProcess, PRIORITY, ProcessManager, type Process, type ProcessStatus, type StopReason } from './process/manager.ts';
import { failed as failedResult, skillResult, type JobResult } from './process/result.ts'; // decision 0150
import type { Progress } from './process/watchdog.ts'; // decision 0152
import { checkTrip, longTrip, needsPrep, prepareTrip, type PrepPhase, type TripCheck, type TripKit, type TripStock } from './process/readiness.ts';
import { PlayerLocator } from './process/locator.ts';
import { plural } from '../core/style.ts';
import { tripOwn } from '../core/trip-stop.ts';
import { durationText } from '../events/registry.ts'; // Track M13: the shell's lines
import { isNight } from './night.ts'; // Track M12: the bare night's shell

export interface GuardSettings {
  on: boolean;
  radius: number;
}

export interface PveOptions {
  guard?: Partial<GuardSettings>;
  /** Flee below this health. Default 8. */
  fleeHealth?: number;
  /** Pick up drops within this radius after a kill. Default 8. */
  collectRadius?: number;
}

export interface PveNight {
  wantsShelter(): boolean;
  inside(): boolean;
  readonly state: string;
  /** NightSafety.status() (`timeOfDay` for the trip rules). */
  status?(): Record<string, unknown>;
}

/** The world model as PvE reads it (`World` satisfies it). */
export interface PveWorld {
  readonly entities: ReadonlyMap<bigint, EntityInfo>;
  readonly inventory: Inventory;
  /** (Track RF33: `dimension`, the shell's own: a shell is left behind on a dimension change) */
  readonly self: { readonly runtimeId: bigint; readonly health: number; readonly food?: number; readonly dimension?: number };
  /** drowning attribution (the eyes in water); optional. */
  blockAt?(p: Vec3): { name: string } | undefined;
  /** a chunk column in the world model (the walk home waits for the columns round home); optional. */
  isLoaded?(cx: number, cz: number): boolean;
}

/** The InputLoop as PvE drives it (`InputLoop` satisfies it). */
export type PveLoop = CombatLoop & FollowLoop & { waitTicks?(n: number): Promise<void> };

/** BotSkills as PvE uses it (`BotSkills` satisfies it). */
export interface PveSkills extends CombatMover {
  collect(radius: number, timeoutTicks: number, opts?: { filter?: (item: ItemStack) => boolean; across?: (from: Vec3, to: Vec3) => string | undefined }): Promise<unknown>; // the filter (the junk stays on the ground); Track RF64: no walk across a pen's fence
  /** the seal-in floor places and digs (BotSkills has both). */
  place?(p: Vec3, opts?: { item?: string | string[]; look?: boolean; jump?: boolean; timeoutTicks?: number }): Promise<{ ok: boolean; reason?: string }>;
  /** (`requireHarvest`: Track M13's take-down: no block broken that drops nothing with the tools carried) */
  dig?(p: Vec3, opts?: { requireHarvest?: boolean }): Promise<{ ok: boolean; reason?: string }>;
  /** Track RF14 (W5): the server's cause of the bot's hurts for the movement log's health line (BotSkills has it). */
  setHurtCause?(fn: (() => string | undefined) | undefined): void;
}

export interface PveDeps {
  source: PacketSource;
  world: PveWorld;
  loop: PveLoop;
  skills: PveSkills;
  home: () => Vec3 | undefined;
  shelter: () => Vec3 | undefined;
  night?: PveNight;
  /** Dead or not spawned: do nothing. */
  inactive: () => boolean;
  log?: Logger;
  metrics?: Metrics;
  options?: PveOptions;
  /** The task's process manager. Default: an own one driven by the loop. */
  processes?: ProcessManager;
  /** Live settings. Default: in memory, with `options` applied as start-up values. */
  settings?: RuntimeSettings;
  /** Track RF62: a line for the owner (the game chat, quiet): a walk home past JOB_HOME_MAX not made, said once. */
  say?: (line: string) => void;
}

export interface KillResult {
  ok: boolean;
  type: string;
  killed: number;
  want: number;
  reason: 'done' | 'none_left' | 'interrupted' | (string & {});
  fights: FightResult[];
  /** Track RF30: mobs of the type within the search left for the pen rule at the last search (in pens; pens kept at PEN_KEEP). */
  penned?: { penned: number; keep: number };
}

const CHASE_EXTRA = 16;

/**
 * Track RF5 (decision 0011 addendum): after a guard fight an idle bot with a home walks back when the fight started in
 * the home area (within `area`: guardRadius + CHASE_EXTRA of home) or ended in it; farther than 1.5 from home. A fight
 * that started far from home (an idle bot left out there) does not send it home. Before, only where the fight ended
 * counted: a chase that ended past the home area left the bot there (on the live world it idled 57 blocks out).
 */
export function guardWalksHome(i: { startedHome: boolean; homeDist: number; area: number }): boolean {
  return i.homeDist > 1.5 && (i.startedHome || i.homeDist <= i.area);
}
const KILL_SEARCH = 32;
const FLEE_SCAN = 16;
/** the rounds of throwing away the junk a collect after a fight picked up, and the ticks the inventory settles first. */
const JUNK_ROUNDS = 3;
const JUNK_SETTLE_TICKS = 10;
const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/**
 * Track RF21 (F6): what a field junk throw did, from its result (chat/commands-home.ts throwJunk: `joined` spare bows joined
 * into the kept one, `dropped` what left the inventory): `joined 1 bow into the bow kept`, `threw away 2 rotten_flesh`,
 * both, or `kept (why)`. RC21 said `throwing it away` for a skeleton's bow it then joined.
 */
export function junkDone(r: unknown): string {
  const o = (typeof r === 'object' && r !== null ? r : {}) as { joined?: unknown; dropped?: unknown; reason?: unknown };
  const joined = typeof o.joined === 'number' && o.joined > 0 ? o.joined : 0;
  const dropped = Array.isArray(o.dropped) ? (o.dropped as { name: string; count: number }[]).filter((x) => x.count > 0) : [];
  const parts = [joined ? `joined ${plural(joined, 'bow')} into the bow kept` : '', dropped.length ? `threw away ${dropped.map((x) => `${x.count} ${x.name}`).join(', ')}` : ''].filter(Boolean);
  if (parts.length) return parts.join('; ');
  return `kept${typeof o.reason === 'string' && o.reason ? ` (${o.reason})` : ''}`;
}
// ---- flee v2 ----
/** First leg: at least this far from every threat. */
export const FLEE_AWAY = 12;
/** When home is blocked (or there is none): run on up to this far. */
export const FLEE_FAR = 40;
/** Re-plan the run-away every 2 s. */
export const FLEE_REPLAN_MS = 2000;
/**
 * Track RF16: a shelter or home farther than this (blocks, level) is no flight's goal: the flight runs away and ends when
 * safe. A minute's flight sprints about 330 blocks on open ground and a way round hills and water is half again its line;
 * on a Realm each flee after a dodge ran for a home 3 800 blocks off, gave up after 60 s, and once went into a lake.
 */
export const FLEE_DEST_MAX = 200;
/** Home is clear when every threat's bearing is more than this off the home bearing (or it is farther than home). */
export const FLEE_HOME_ANGLE = 60;
/** Eat while fleeing below this health ... */
export const FLEE_EAT_BELOW = 10;
/** ... when every hostile is at least this far. */
export const FLEE_EAT_CLEAR = 8;
/** A creeper this close with health below FLEE_CREEPER_HEALTH: flee whatever fleeHealth says. */
export const FLEE_CREEPER_RANGE = 8; // merge: same radius as targeting.wantsFlee (CREEPER_AVOID_RANGE)
export const FLEE_CREEPER_HEALTH = 10;
/**
 * `creeperReach`, docs/dev/pve.md "A creeper in reach": a creeper's blast hurts within this of the feet (3D):
 * measured 8.6 at 4 blocks and 2.0 at 5.5, no armour.
 */
export const CREEPER_BLAST_REACH = 6;
/**
 * a fuse seen lit this many ticks, the creeper within CREEPER_BLAST_REACH: the body leaves. The fuse runs 31
 * ticks (every measured case). In the tunnel replica the reflex's strikes cut the fuse 9 times of 9 and the longest it
 * burned was 21 to 23 ticks: a strike that comes late leaves no time. From 12 the body has 19 ticks to run.
 */
export const CREEPER_LIT_BACKOFF = 12;
/**
 * strikes that keep a creeper off: with these or fewer needed to kill it (a stone pickaxe or better on a full
 * creeper: 5), the reflex's strikes from reach killed it in 13 of 13 replica runs, no blast. A fist or a block (20) does
 * not keep it off (2 strikes, lit, 4.1 damage).
 */
export const CREEPER_STRIKES_MAX = 5;
/** with strikes that do not keep it off, a creeper this close (feet, 3D) starts the back-off. */
export const CREEPER_BACKOFF_RANGE = 5;

/** the strikes needed for this creeper (health unknown or 0: a full 20) are few enough to keep it off. */
export function creeperStrikesEnough(health: number | undefined, damage: number): boolean {
  if (!(damage > 0)) return false;
  const hp = health !== undefined && health > 0 ? health : 20;
  return Math.ceil(hp / damage - 1e-9) <= CREEPER_STRIKES_MAX;
}
/** A hard trigger with the threat this close ignores the cooldown after a flight (immediate danger). */
export const FLEE_URGENT = 6;
/**
 * After a flight, keep away from hostiles until the health is back to fleeHealth + this (for up to FLEE_RECOVER_MS); Track
 * RF24: at most MAX_HEALTH - 1 (eat.ts regenMark: natural regeneration stops up to a point short of 20).
 */
export const FLEE_RECOVER = 6;
const FLEE_RECOVER_MS = 60_000;
/** While recovering, a melee hostile this close starts a flight. */
const FLEE_RECOVER_SCAN = 12;
/**
 * Ranged mobs: running from them in a line only gives them targets; not a reason for a recovery flight. hostiles.ts
 * RANGED_TYPES itself (this list had no parched, breeze or shulker, and an `evoker` id the game does not have).
 */
export const FLEE_RANGED: ReadonlySet<string> = RANGED_TYPES;
/** A flight ends after this long, or this long without a threat within 16. */
const FLEE_MAX_MS = 60_000;
const FLEE_SAFE_MS = 2000;
/**
 * Caught: a threat within FLEE_CAUGHT_RANGE (horizontal) that keeps hitting the bot for FLEE_CAUGHT_MS of a
 * flight ends it `cornered` (guard then defends in place). On the Realm 2026-11-05 a drowned as fast as the
 * bot by the water kept hitting it through 11 s of running away (7 to 0 health) without a blow back.
 */
export const FLEE_CAUGHT_RANGE = 2.5;
export const FLEE_CAUGHT_MS = 3000;

// ---- the floors (docs/dev/pve.md "Never die to common mobs", decision 0079) ----
/** Health at or below this with a melee mob within FLOOR_CRITICAL_RANGE: running is not working; the next floor. */
export const FLOOR_CRITICAL = 4;
export const FLOOR_CRITICAL_RANGE = 3;
/** Health at or below this with a hit taken in the last 3 s (an archer, a witch) is critical too. */
export const FLOOR_CRITICAL_HIT = 8;
/** with SEAL_CROWD shooters in sight and the shell possible, critical from this health (hit in the last 3 s). */
export const FLOOR_CRITICAL_CROWD = 14;
export const SEAL_CROWD = 3;
/** A flight that ended caught or cornered this recently (ms) counts as failed (the next floor). */
export const FLOOR_FAILED_MS = 20_000;
/** The elytra flee and the seal-in are tried at most once in this long (ms) each. */
export const FLOOR_RETRY_MS = 30_000;
/**
 * with `fleeFly` on and a takeoff possible, the elytra flee is the first answer to a flee trigger with no blade
 * in the hotbar (a fist does not end a fight: every bare-handed death in the mob tests was a bot running on foot at
 * low health), and with a blade once the health is at most this (the flight on foot first: a blade wins most fights, and
 * a takeoff costs the chestplate for the flight).
 */
export const FLY_FIRST_HEALTH = 6;
/**
 * docs/dev/flight-landing.md "Hostile mobs at the landing": the reflex's reach (eye to box) while a flight comes down
 * onto its landing. The server takes a hit up to 6.2 (docs/dev/pve.md "Server rules"); on the ground the reflex strikes at 3.9
 * because a strike there pushes the mob away. A body that sinks onto a mob pushes nothing aside (the knockback goes along
 * the line from the body, here straight down): what counts is the strikes that land before the mob can reach up, and a
 * zombie hit a body whose feet were 2 to 3 blocks over its own. From 5.5 a body sinking a fifth of a block a tick strikes
 * twice before that.
 */
export const FLIGHT_STRIKE_REACH = 5.5;
/** with no blade and the elytra flee able, a shooter in sight within FLEE_SCAN starts it below this health (as WITCH_FLEE_HEALTH for the flight on foot). */
export const FLY_SHOOTER_HEALTH = 14;
/**
 * Track M13 (decision 0079 addendum, docs/dev/pve.md "The seal-in"): the shell's watch, the hostiles that keep it shut.
 * A live hostile within SHELL_WATCH (level) of the feet and SHELL_WATCH_DY up or down, and an archer, a witch or any
 * hostile that targets the bot within SHELL_WATCH_SHOOTER: what can reach the body once it is out (a melee mob walks up,
 * an archer shoots from 15, a witch walks in and throws; on bds-gaunt a shell opened with no mob within 16 met the witch
 * again, Track M12). Nothing else keeps it shut: not the night, not the clock.
 */
export const SHELL_WATCH = 16;
export const SHELL_WATCH_SHOOTER = 24;
export const SHELL_WATCH_DY = 8;
/** the watch has been clear this long (ms) before the shell opens (a mob a moment out of the server's list is not gone). */
export const SHELL_CLEAR_MS = 2000;
/** a player this near (level) with the watch clear: out at once, whatever the health (the rescue). */
export const SHELL_PLAYER_NEAR = 16;
/**
 * with a hostile still in the watch the shell holds at most this long (ms), then opens once the health is at the carry-on
 * mark (fleeHealth + FLEE_RECOVER); below the mark it never opens while one is in the watch.
 */
export const SHELL_HOLD_MAX_MS = 600_000;
/** a shell found open in the watch (a blast, a cell that came open) with a hit in the last 1.5 s is built again this often at most. */
export const SHELL_REPAIRS = 2;
/** the shell's blocks are picked up within this of the feet once it is taken down, for at most this many ticks. */
const SHELL_PICKUP_R = 3;
const SHELL_PICKUP_TICKS = 100;
/** Track M14: after the take-down, the count of blocks picked up waits this many ticks at most for the drops still coming. */
const SHELL_PICKUP_WAIT_TICKS = 30;
/**
 * Track M15 (F1): a take-down dig that failed for a moment (a timeout, a busy digger, the hand taken) is tried this many
 * times in all before its block counts as left (on the Realm a dig that timed out once was left, and the line said `0 left`).
 */
export const TAKEDOWN_TRIES = 3;
/** ... each try after waiting at most this many ticks for a bite under way to end (a bite holds the hand: the dig times out). */
const TAKEDOWN_BITE_WAIT_TICKS = 40;
/** ... and stopped by a health drop of more than this since it began (something hurts the bot: the rest of the shell stays). */
const TAKEDOWN_HURT = 0.5;
/** Track M15 (W5): foods the shell keeps uneaten for the way home. */
export const SHELL_KEEP_FOOD = 1;
/** a health for a player's line: `7`, `7.5`. */
function hpText(h: number): string {
  return String(Math.round(h * 2) / 2);
}
/** the shell's blocks in the line out: what came back, what stands and why. */
function shellBlocksText(got: number, left: number, stopped: string | undefined): string {
  const why = stopped ?? 'still standing';
  if (!left) return got ? `; picked up ${plural(got, 'block')}` : '';
  return got ? `; picked up ${plural(got, 'block')}, left ${left} standing (${why})` : `; left its ${plural(left, 'block')} standing (${why})`;
}
/** with the food at this or under the body cannot sprint (the input loop's rule): melee mobs keep up with a run. */
export const SPRINT_LOST_FOOD = 6;
/** A potion's level motion within this angle's cosine of the line to the bot is coming at it (about 50 degrees: she aims where the bot was). */
const POTION_AIM_COS = 0.65;
/** Builds of a surface shell before the bot settles in it as it is (the second from where the body is then). */
const SEAL_TRIES = 2;
/**
 * Archers a lone duel closes in on: running in the open from one keeps the bot in its range. hostiles.ts
 * ARCHER_TYPES itself, the one archer list (this copy had no parched). By type only: a drowned with a trident is an archer for
 * the fight's sprint-in (isArcher) and a melee mob for these rules, as before (the duel, the work fight and the shooter
 * memory were measured on skeletons and pillagers; a drowned walks in and strikes as well as it throws).
 */
export const DUEL_ARCHERS: ReadonlySet<string> = ARCHER_TYPES;
/** A duel with a lone archer gives up after this much health lost in 6 s (a melee duel: 4). */
export const DUEL_ARCHER_LOST = 8;
/** Archers alone up to this many are a duel (more: run, then the floors). */
export const DUEL_ARCHERS_MAX = 2;
/** Below this health a witch within FLEE_SCAN starts a flight (its harming potion is 6 at once). */
export const WITCH_FLEE_HEALTH = 14;
/** With a blade at this health or more a witch within WITCH_FIRST_RANGE is fought first (firstTarget). */
export const WITCH_ENGAGE_HEALTH = 8;
export const WITCH_FIRST_RANGE = 12;
/** ... and within this (her throw range) at any health. */
export const WITCH_CLOSE = 8;
/** The way to her: no other melee mob within this of the line (blocks), beyond WITCH_WAY_OWN from the bot (the reflex's). */
export const WITCH_WAY_CLEAR = 2;
export const WITCH_WAY_OWN = 3;
/** A splash potion first seen within this of a witch (blocks, her hand at about 1.5 up) is hers. */
export const WITCH_THROW_NEAR = 2.5;
/** After her throw the next is 61 ticks (3 s) away: she is fought first at any health within WITCH_FIRST_RANGE for this (ms). */
export const WITCH_WINDOW_MS = 2000;
/**
 * `workGuard`, docs/dev/early-game.md "The mine's dangers", decision 0119: with guard off, an archer within
 * this (feet, 3D) with a line on a bot at work that aims at it or hit it in the last 10 s is fought by guard's fight.
 */
export const WORK_ARCHER_RANGE = 16;
/** the user processes that are not work for `workGuard` (a kill job fights already; a walk the owner sent goes on). */
export const WORK_GUARD_SKIP: ReadonlySet<string> = new Set(['kill', 'follow', 'come', 'goto']);
/**
 * an archer is fought for the work only while it is the only one in WORK_ARCHER_RANGE with a line on the bot,
 * aiming or not (two: the fight on one left the other shooting, and a second fight begun at 12 health ended in a death).
 */
export const WORK_ARCHERS_MAX = 1;
/** a fight for the work on an archer starts only at this health or more (an approach from 16 costs 4 to 8). */
export const WORK_ARCHER_HEALTH = 14;
/**
 * `workGuard`, docs/dev/pve.md "Shooters at the work": a witch a fight for the work went for and did not kill is held: the work
 * waits and she is fought again (not ignored for the fight's 30 s) while she is alive and within this (feet, 3D) or aiming
 * at the bot. On the Realm (2026-11-22) the fight's approach failed at once, she was ignored 30 s, and the job walked off
 * exploring with her following and throwing (13 damage).
 */
export const WORK_WITCH_HOLD_RANGE = 16;
/** a hold lasts at most this from the first fight (a witch no fight reaches, behind a wall or over a ravine), ms. */
export const WORK_WITCH_HOLD_MS = 60_000;
/** a held witch is fought again this long after a fight on her ended, ms (the hold stands still in between). */
export const WORK_WITCH_REFIGHT_MS = 1000;
/**
 * fights in a row on the held witch that ended `unreachable` end the hold (she stands where no fight gets to,
 * on a pillar or over a gap: standing still in her throw range is worse than the job going on; the fight's 30 s ignore
 * then applies as before). The Realm's first fight was unreachable only because the body was inside a block.
 */
export const WORK_WITCH_UNREACHABLE_MAX = 2;
/** The dodge (mobDodge, no blade): shooters within this (and in sight) are dodged; a melee mob within DODGE_MELEE ends it. */
export const DODGE_RANGE = 16;
export const DODGE_MELEE = 6;
/** Track M16: a shooter that hit the bot this recently (ms) is dodged though the bot's map shows no line to it. */
export const DODGE_HIT_MS = 3000;

// ---- hold the ground against what a fist keeps out (docs/dev/pve.md "Judging the reflex on real ground") ----
/** At most this many melee mobs within HOLD_RANGE are held off by the reflex (it strikes 3 a tick, each every 10 ticks). */
export const HOLD_MAX = 3;
export const HOLD_RANGE = 8;
/** Two melee hits within this long (ms) while it holds: the fist is not keeping them out, run. */
export const HOLD_HITS_MS = 3000;
/** Eat in a flight from this food down (the survival kit's urgent bite, too): below 7 the body cannot sprint. */
export const FOOD_SPRINT_EAT = EAT_BEFORE_SPRINT_LOST;

export interface HoldInput {
  /** The reflex is on and able (mobReflex, on the ground, not flying). */
  reflex: boolean;
  /** Melee mobs (not creepers) within HOLD_RANGE. */
  melee: number;
  /** A creeper within FLEE_CREEPER_RANGE, or a ranged mob (an archer, a witch) within FLEE_SCAN with a line on the bot. */
  other: boolean;
  /** Melee hits taken within HOLD_HITS_MS. */
  meleeHits: number;
}

/**
 * stand and let the reflex strike instead of running with the back turned. The bare idle nights and the
 * bare `mixed-8` runs with the reflex off died the same way: a bot at 1 to 4 health ran 40 blocks with a zombie at 2 to 4
 * behind it, hit every few seconds, until it was dead (a zombie is as fast as a running bot, and at food 6 or less the bot
 * cannot sprint). A fist strike every 10 ticks from 3.9 keeps one zombie out of its own reach (pve-rules `kite`: 16 to 23
 * strikes and no hit in 20 s), and the reflex strikes 3 in a tick. So with the reflex able, up to HOLD_MAX melee mobs near and
 * nothing that a stand does not answer (a creeper's blast, an archer's or a witch's line), the low-health flight does not
 * start, and a running one ends; two melee hits within HOLD_HITS_MS say the fist is not holding them, and the bot runs.
 */
export function holdGround(i: HoldInput): boolean {
  return i.reflex && i.melee >= 1 && i.melee <= HOLD_MAX && !i.other && i.meleeHits < 2;
}

// ---- early-game kits (docs/dev/pve.md "Early-game kits", decision 0079 addendum) ----
/**
 * the early-kit rules, each a switch the gauntlet can turn off to measure it (test/e2e/gaunt-mobs.test.ts
 * MOBS_RULES, MOBS_AB_RULE). Not settings: they only change choices the guard and the flight on foot already make.
 */
export interface PveRules {
  /** A leg of the flight on foot is kept FLEE_LEG_HOLD_MS, and left for `away` only with a threat inside FLEE_AWAY - FLEE_LEG_BAND (fleeLeg). */
  legHold: boolean;
  /** With a blade at low health near home, archers alone are closed in on instead of stood in front of (archerDuelTarget). */
  archerDuel: boolean;
  /** The away and far legs run FLEE_LONG farther than they need, so the walk sprints (fleeRadius). */
  fleeLong: boolean;
  /**
   * The bot's own poison (mob_effect): a tick of it is not a mob's hit (MobTracker `poison` cause: no attacker guess, no
   * duel input), and low health and the duel's margin count the health the poison will leave (healthAfterPoison).
   */
  poison: boolean;
  /** Home is no place to flee to while an archer or a witch stands within SHOOTER_HOME of it (fleeLeg `homeShot`). */
  shooterHome: boolean;
  /**
   * at low health the way home has to be clear of archers and witches too, not only home (shooterOnWay): no live
   * one within SHOOTER_WAY of the line from the bot to home, seen or not. The danger being over (nothing within FLEE_SCAN
   * for 2 s) no longer makes home clear on its own then.
   */
  shooterWay: boolean;
  /**
   * no bite in the flight on foot while the bot is poisoned and a witch or an archer is within FLEE_SCAN + 8, seen
   * or not (poisonBite), unless the food is down to FOOD_SPRINT_EAT. A bite slows the body for 1.6 s and heals nothing while
   * the poison holds the health down.
   */
  poisonBite: boolean;
  /**
   * the witch is not the first target at WITCH_CROWD_HEALTH or under while an archer with a line on the bot is
   * within FLEE_SCAN (firstTarget): her harming (6) and one arrow (4) are the health. The floors decide as for any mob.
   */
  witchCrowd: boolean;
  /**
   * the flight on foot also starts at fleeHealth or over when the health is at most one round of the shooters
   * in sight (volleyLow): VOLLEY_MIN_SHOOTERS or more archers within FLEE_SCAN and a witch within VOLLEY_WITCH_RANGE, each
   * counted at its own last hit on the bot (before one: VOLLEY_ARROW less the armour worn, VOLLEY_HARMING). Only when the
   * flee starts.
   */
  volley: boolean;
  /**
   * with no blade in the hotbar an archer with a line on the bot within FLEE_SCAN is run from at any health
   * (bareArcher), not fought with a fist: a pillager hits every 47 ticks from 2 to 5 blocks while a fist chases it, and
   * about every 26 s from 8 to 10 once the flight on foot keeps it there.
   */
  bareArcher: boolean;
  /**
   * with a diamond or netherite sword and the reflex on, guard's fight on a witch it fights first is a rush
   * (FightOptions.rush): the approach sprints, the shield stays down, no re-pick within reach, a creeper in between only lit
   * or within RUSH_CREEPER_NEAR. The witch's poison was the live kit's lowest health (witchRushes).
   */
  witchRush: boolean;
  /**
   * a carried milk bucket is drunk when the poison would still take more than CURE_MIN_LOSS, with no witch within
   * CURE_WITCH_CLEAR (she poisons again a bot that is not poisoned) and every mob FLEE_EAT_CLEAR away (milkCure). The live
   * kit carries no milk: without it nothing changes.
   */
  milkCure: boolean;
  /**
   * with no blade carried, a `far` leg with an archer within FLEE_SCAN + 8 (followingArcher) runs FOLLOW_RUN past it (followRunRadius,
   * no FLEE_FAR cap), so the walk is long and straight enough to sprint the whole way: a pillager runs about as fast as a
   * sprint and stops to shoot only within 8, while the short legs before sprinted a third of the time and let it close in.
   * A long leg the planner cannot find falls back to fleeRadius for the rest of the flight. No home leg while that archer
   * is within FLEE_SCAN + 8 (the way home turns the body back towards it). A flight that gives up (60 s) with the archer
   * still within FLEE_SCAN + 8 (seen or not) ends with no cooldown, so the next one starts as soon as it is seen, not
   * after the 2 s in which guard chased it with a fist. On by default (no kit `pillager-1`, 10 a side: 6 deaths to 0;
   * a bot with a blade is untouched).
   */
  followRun: boolean;
  /**
   * with no blade carried, a `far` leg from an archer that follows (followingArcher) jumps while it sprints on straight level runs
   * (GotoOptions.sprintJump, follower.ts sprintJumpOk) while the food is over SPRINT_JUMP_FOOD. A new way of moving the
   * body: off by default.
   */
  sprintJump: boolean;
  /**
   * no blade carried, a lone archer in sight (no other hostile within BLADE_LONE), health BLADE_CRAFT_HEALTH or
   * over and the materials for a sword: craft one where the bot stands (tasks/process/blade.ts) instead of running, then
   * guard fights with it. Places a crafting table and leaves it standing: off by default.
   */
  craftBlade: boolean;
  /**
   * with no blade carried, a flight on foot that started within BACK_HOME_ARM of home leaves the bot armed to go
   * back; once nothing runs and the way is clear (backHomeBlock: no melee threat within FLEE_SCAN + 8 of the bot and no
   * archer or witch within FLEE_SCAN of it, seen or not; none within SHOOTER_HOME of home or SHOOTER_WAY of the way there)
   * it walks home as the home return (returnHome). In the flight the home leg is not taken past an archer or a witch on the
   * way (shooterWay at any health). Before it nothing took a bot home after a flight that gave up: the long case's skeleton
   * row stood 55 to 100 out until the run ended, and the flight's own home leg flipped back to `far` within 0.5 s.
   */
  backHome: boolean;
  /**
   * with no blade carried and an archer following, the flight on foot may take its home leg while home lies ahead
   * (homeAhead: every archer and witch known is farther from home than the bot by FOLLOW_HOME_LEAD and none is on the way),
   * and that leg closes the doors and gates it opens behind it, so a home with walls and a door shuts the follower out. Guard
   * does not chase an archer out of reach with a fist (it backs off and shoots from 2 to 5 blocks). Off by default (a home
   * leg with the archer behind, and a door closed by the flight).
   */
  followHome: boolean;
  /**
   * docs/dev/pve.md "The blade strike": the reflex strikes with the hotbar's blade when the hand holds a block, a
   * digging tool between digs or nothing, and the hand goes back in the same tick (combat.ts swapHandOk). A pillar holds
   * its block: 0.9 a strike against a stone sword's 5.
   */
  bladeStrike: boolean;
  /**
   * docs/dev/pve.md "A creeper in reach", decision 0079 decisions 70 and 71, decision 0104: with guard off (nothing fights
   * the creeper: guard's own hit and run does when it is on), the body leaves a creeper that the reflex's strikes do not
   * deal with (the flight on foot, `creeper`, whatever the health): one within CREEPER_BLAST_REACH whose fuse has burned
   * CREEPER_LIT_BACKOFF ticks, or one within CREEPER_BACKOFF_RANGE while the strike in hand is too weak to keep it off
   * (creeperStrikesEnough). The reflex strikes on as before: its strikes are what cut the fuse. On a fresh world a mine
   * step's walk had a creeper and a spider on it, the reflex struck, the fuse burned out and the blast took the bot from
   * 18 to 0. **Off**: in the tunnel replica (test/e2e/early-creeper.test.ts, 5 runs a side a cell) it was better in no
   * cell: the strikes alone killed 14 of 15 creepers with one far blast (2.8 damage), and the back-off left 4 creepers
   * alive and took its one blast at 15.4 (the flight starts in the pocket the mine dug: 2 blocks in 3 s).
   */
  creeperReach: boolean;
  /**
   * docs/dev/pve.md "Healing at home after a flee", decision 0139: after a flee (on foot or by elytra), while the health is
   * under fleeHealth + FLEE_RECOVER, the body goes to the nearer of the shelter and home within HEAL_FAR (400) when
   * backHomeBlock is clear and holds there to heal (tasks/heal-home.ts); jobs and chores wait, a command after the flee
   * disarms it. The flee also eats under that mark with food under 18 (a bite's clearance holding).
   */
  healHome: boolean;
  /**
   * Track RF5 (decision 0011 addendum): a job that started in the home area (guardRadius + CHASE_EXTRA of home) and left
   * the bot farther than JOB_HOME_AT from home walks it home once it has been idle JOB_HOME_IDLE_MS, as the home return
   * (returnHome), when backHomeBlock is clear. Not after the owner's placing commands (PLACING_JOBS: a goto, come,
   * follow, a flight): the owner put the bot there. On the live world the idle bot was found guarding 57 blocks from home.
   */
  jobHome: boolean;
  /**
   * Track M12 (decision 0079 addendum): every leg of the flight on foot is a goto that takes no fall that costs health
   * (GotoOptions.hurtFalls false), and its sprint by hand (no plan) keeps to safe cells. With no hostile within 16 the fall
   * rules gave the walk the health above fallMargin: on the dodge's built ground (gaunt-dodge) the run away took a drop of
   * 4 to 8 (1 to 5 health) in 7 of 21 runs. A choice of way only: on by default.
   */
  fleeNoFall: boolean;
}
export const PVE_RULES_DEFAULT: Readonly<PveRules> = { legHold: true, archerDuel: true, fleeLong: true, poison: true, shooterHome: true, shooterWay: true, poisonBite: true, witchCrowd: true, volley: true, bareArcher: true, witchRush: true, milkCure: true, followRun: true, sprintJump: false, craftBlade: false, backHome: true, followHome: false, bladeStrike: true, creeperReach: false, healHome: true, jobHome: true, fleeNoFall: true };
/** `jobHome`: the commands that put the bot where the owner wants it: the idle after them stays there. */
export const PLACING_JOBS: ReadonlySet<string> = new Set(['goto', 'come', 'follow', 'fly', 'tripmend']); // (tripmend: a trip's own mend, Track XP2)
/**
 * Track RF7 (W12): the jobs that work the home chests (`!chests`): the chests are part of home, so after them the bot is
 * home within homeChestRadius (not JOB_HOME_AT). Track RF46 (Realm check 43): not `!unload` any more: it ends at the last
 * chest it used, and an owner's `!unload` that ended 23 off home at a field chest left the bot there (a `!put` to the same
 * chest walked it home); it walks home as `!put` does, as the unload chore does (CHORE_HOME_BACK).
 */
export const HOME_CHEST_JOBS: ReadonlySet<string> = new Set(['chests']);
/** Track RF7: how far from home (blocks, level) jobHome counts the bot home after the jobs `names`. */
export function jobHomeAt(names: readonly string[], chestRadius: number): number {
  return names.length > 0 && names.every((n) => HOME_CHEST_JOBS.has(n)) ? Math.max(JOB_HOME_AT, chestRadius) : JOB_HOME_AT;
}
/** `jobHome`: idle this long after the last job ended before the walk home (ms): a next command usually comes sooner. */
export const JOB_HOME_IDLE_MS = 60_000;
/** Track RF60: how long a cell a walk judged shut in keeps the bow from walking off it for a line (ms). */
export const BOW_SHUT_MS = 60_000;

/** `jobHome`: farther than this from home (blocks, level) the idle bot walks home (the chores at home run within 8). */
export const JOB_HOME_AT = 8;
/**
 * `jobHome`: farther than this (blocks, level) it stays where the job ended (no long walk: a far site is left to the owner).
 * Track RF62: every walk home the bot makes by itself (`returnHome`: after a job, at dawn, after a guard fight, a brake)
 * keeps the same bound unless its caller gives its own (`walkMax`: the trip home after a respawn).
 */
export const JOB_HOME_MAX = 256;

/**
 * Track RF62 (Realm check 58): the line said once when a walk home is not made because home is farther than `max`:
 * `home is 20230 blocks off, too far to walk (more than 256): staying here; !home go walks there`. `flight`: why it did
 * not fly instead (the trip home's flight wrapper), if it looked.
 */
export function homeTooFarLine(far: number, max: number, flight?: string): string {
  return `home is ${plural(Math.round(far), 'block')} off, too far to walk (more than ${max})${flight ? `; no flight (${flight})` : ''}: staying here; !home go walks there`;
}

/** Track RF63: an animal's death this far from the bot (blocks) or nearer has a line. */
export const ANIMAL_DEATH_R = 48;
/** Track RF63: a hurt, a shot or a strike this recent (ms) is named in an animal's death line. */
export const ANIMAL_DEATH_MS = 6000;
/** Track RF63: the hostiles within this of a dead animal (blocks) are named in its line. */
export const ANIMAL_DEATH_NEAR = 24;
/**
 * Track RF64 (Realm check 60: `animal: zombie_horse ... died ... burning` at dawn): the passive mobs that are undead (they
 * burn in daylight, nobody pens them): no animal death line.
 */
export const UNDEAD_ANIMALS: ReadonlySet<string> = new Set(['zombie_horse', 'skeleton_horse']);

/** Track RF63: what the bot knows of an animal's death (noteAnimalDeath). */
export interface AnimalDeath {
  type: string;
  rid: bigint;
  at: Vec3;
  /** ms since its last hurt, and the server's cause of it (entity_event hurt_animation data). */
  hurtAgo?: number;
  cause?: number;
  /** the nearest hostile (blocks from the animal). */
  nearest?: { type: string; rid: bigint; d: number };
  /** the bot's own act in the seconds before, in words (`my fight's target`, `my arrow at phantom #12 1.2 s before`). */
  mine?: string;
}

/**
 * Track RF63 (Realm check 59: a pen chicken died at night and no line said how): `animal: chicken #139630 died at 20261
 * 95 -455 (hurt 0.4 s before: projectile; skeleton #139742 9.1 off; my arrow at phantom #139698 1.2 s before)`.
 */
export function animalDeathLine(a: AnimalDeath): string {
  const parts: string[] = [];
  if (a.hurtAgo !== undefined) parts.push(`hurt ${(a.hurtAgo / 1000).toFixed(1)} s before${a.cause !== undefined ? `: ${damageCauseWords(a.cause)}` : ''}`);
  parts.push(a.nearest ? `${bareType(a.nearest.type)} #${a.nearest.rid} ${a.nearest.d.toFixed(1)} off` : `no hostile within ${ANIMAL_DEATH_NEAR}`);
  parts.push(a.mine ?? 'no strike or arrow of mine');
  return `animal: ${bareType(a.type)} #${a.rid} died at ${Math.floor(a.at.x)} ${Math.floor(a.at.y)} ${Math.floor(a.at.z)} (${parts.join('; ')})`;
}
/** `jobHome`: looked at every this many ticks. */
const JOB_HOME_EVERY = 20;
/** `followHome`: home is ahead when every archer and witch is this much farther from it than the bot (blocks, level). */
export const FOLLOW_HOME_LEAD = 4;
/** `backHome`: a flight on foot that starts within this of home (blocks, level) arms the way back. */
export const BACK_HOME_ARM = 48;
/** `backHome`: armed this long after the last flight at most (ms); a bot still out then guards itself where it is. */
export const BACK_HOME_MS = 10 * 60_000;
/** `backHome`: within this of home (blocks, level) the bot is home: disarmed. */
export const BACK_HOME_AT = 3;
/** `backHome`: looked at every this many ticks. */
const BACK_HOME_EVERY = 10;
/** The walk home: within this of the home point (blocks, level; and 1.5 of height) the bot is home and does not walk. */
export const HOME_AT = 2;
/** The walk home waits at most this long (ms) for the columns round home and the bot when home is near (HOME_LOAD_NEAR). */
export const HOME_LOAD_MS = 10_000;
/** Home within this of the bot (blocks, level): the walk home waits for its columns first (farther: the walk loads them). */
export const HOME_LOAD_NEAR = 96;
/** The columns this far round home and the bot (blocks) must be loaded. */
const HOME_LOAD_R = 8;

/**
 * `backHome`: why the bot may not walk home yet, or undefined when it may. `melee`: threats other than archers
 * and witches within FLEE_SCAN + 8 of the bot; `shooter`: an archer or a witch within FLEE_SCAN of the bot (seen or not);
 * `homeShot`: one within SHOOTER_HOME of home; `wayShot`: one within SHOOTER_WAY of the way there (shooterOnWay, the
 * remembered ones too). An archer 16 to 24 off to the side does not hold the walk: the way does not pass within its range.
 */
export function backHomeBlock(i: { melee: number; shooter: boolean; homeShot: boolean; wayShot: boolean }): string | undefined {
  if (i.melee > 0) return `a hostile within ${FLEE_SCAN + 8}`;
  if (i.shooter) return `an archer or a witch within ${FLEE_SCAN}`;
  if (i.homeShot) return `an archer or a witch within ${SHOOTER_HOME} of home`;
  if (i.wayShot) return `an archer or a witch within ${SHOOTER_WAY} of the way home`;
  return undefined;
}
/**
 * Track RF7: a walk home (backHome, jobHome) held by an archer or a witch at home or on the way waits at most this long
 * (ms); then it says what is in the way, once, and stays (the guard or a player clears it; `!home go` walks anyway).
 */
export const HOME_SHOT_WAIT_MS = 2 * 60_000;
/** Track RF7: the backHomeBlock reasons that a shooter at home or on the way gives (the ones HOME_SHOT_WAIT_MS caps). */
export function homeShooterWait(why: string): boolean {
  return why.startsWith('an archer or a witch within') && (why.endsWith(' of home') || why.endsWith(' of the way home'));
}
/** `followRun`: a far leg from an archer that follows ends this far beyond the archer's distance (blocks). */
export const FOLLOW_RUN = 32;
/** `followRun`: the radius of such a leg (from every threat). */
export function followRunRadius(nearest: number): number {
  return (Number.isFinite(nearest) ? nearest : FLEE_AWAY) + FOLLOW_RUN;
}
/** `sprintJump`: the sprint-jump only while the food is over this (EAT_BEFORE_SPRINT_LOST: the flight eats from there down). */
export const SPRINT_JUMP_FOOD = EAT_BEFORE_SPRINT_LOST;
/** `milkCure`: milk is drunk only when the poison would still take more than this (health). */
export const CURE_MIN_LOSS = 3;
/** `milkCure`: no milk with a live witch this close (blocks): she throws poison at a bot that is not poisoned. */
export const CURE_WITCH_CLEAR = 16;
/** `milkCure`: what is drunk. */
export const CURE_ITEM = 'milk_bucket';
/** `milkCure`: checked every this many ticks. */
const CURE_EVERY = 5;
/** `volley`: an archer that has not hit the bot yet counts this much (an arrow or a bolt with no armour is 3 to 5). */
export const VOLLEY_ARROW = 4;
/** `volley`: a witch that has not hit the bot yet counts her harming potion (6 through any armour). */
export const VOLLEY_HARMING = 6;
/** `volley`: one shooter's last hit counts at most this (an arrow or a bolt on normal is 3 to 5, her harming 6). */
export const VOLLEY_SHOT_MAX = 6;
/** `volley`: a witch counts within this (blocks): she throws from 8, not from 12. */
export const VOLLEY_WITCH_RANGE = 10;
/** `volley`: the rule is for a group: at least this many shooters in sight (one archer is the duel's). */
export const VOLLEY_MIN_SHOOTERS = 2;

/**
 * `volley`: one round of the shooters in sight: the sum of what each one did with its last hit, else its default.
 * An archer's default is VOLLEY_ARROW less the bot's own armour (`armour`: points worn, 0 to 20; each point takes 4 % off, as
 * the game's armour does), so a group of skeletons that has not hit yet is not taken for 4 a shot against the netherite set
 * (1.5 an arrow measured through it). Her harming is magic: no armour takes from it.
 */
export function volleyRound(shots: readonly { kind: 'archer' | 'witch'; last?: number }[], armour = 0): number {
  const arrow = VOLLEY_ARROW * (1 - Math.min(20, Math.max(0, armour)) / 25);
  return shots.reduce((s, x) => s + (x.last ?? (x.kind === 'witch' ? VOLLEY_HARMING : arrow)), 0);
}
/** `witchCrowd`: at this health or under, a witch with an archer shooting is not fought first (harming 6 + an arrow 4). */
export const WITCH_CROWD_HEALTH = 10;
/** `witchCrowd`: only with a blade below this score (combat.ts bladeScore: a diamond sword's): stone and iron. */
export const WITCH_CROWD_BLADE = 207;
/** `shooterWay`: an archer or a witch this close to the way home (blocks, level) keeps a bot at low health from it: a skeleton's range. */
export const SHOOTER_WAY = 16;
/**
 * an archer or a witch the server stopped sending this far from the bot or more (blocks) is out of range, not
 * dead: remembered. bds-pve sent skeletons 24, 40 and 56 off and not 72, 88 or 104 (pve-m5 `range`, 2026-11-16).
 */
export const SHOOTER_LOST_FAR = 48;
/** how long such an archer or witch is remembered at its last place (ms). */
export const SHOOTER_MEMORY_MS = 60_000;

/** the level distance from `p` to the segment a-b (blocks). */
export function segmentDistance(p: { x: number; z: number }, a: { x: number; z: number }, b: { x: number; z: number }): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  const t = len2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz));
}
/** an archer or a witch this close to home (blocks, level) keeps the flight on foot from going home. */
export const SHOOTER_HOME = 16;
/**
 * the extra length of an away or far leg (blocks). The walk sprints only while more than 8 blocks of straight path
 * are left (follower.ts runLength: 5 plus the 3 it keeps to stop in), and a leg was about as long as that: in the traces of
 * the early-kit screen the flight on foot had the sprint in 13 % of its away ticks and 0 % of its far ticks and covered
 * 0.18 to 0.20 blocks a tick, under a walk's 0.216 (a sprint is 0.281).
 */
export const FLEE_LONG = 8;

/** The radius of a runAway leg of the flight on foot: away FLEE_AWAY + 4; far nearest + 6 within [FLEE_AWAY + 4, FLEE_FAR]; `long` FLEE_LONG more. */
export function fleeRadius(phase: 'away' | 'far', nearest: number, long: boolean): number {
  const base = phase === 'far' ? Math.min(FLEE_FAR, Math.max(FLEE_AWAY + 4, nearest + 6)) : FLEE_AWAY + 4;
  return long ? Math.min(FLEE_FAR, base + FLEE_LONG) : base;
}
/** the archer duel at home holds within this of home (blocks, level): the duel's own walk takes it this far out. */
export const ARCHER_DUEL_HOME = 16;
/**
 * no archer duel at this health or under (after the poison): an arrow is 3 to 5 with no armour. With the duel at
 * any health and the poison rule on, the stone kit's `seal-5` fought two skeletons at 2 to 5 health and died in 4 of 5.
 */
export const ARCHER_DUEL_MIN = 5;
/** a new leg of the flight on foot holds this long (ms) unless a threat comes within FLEE_URGENT. */
export const FLEE_LEG_HOLD_MS = 2000;
/** home or far is left for away only when the nearest threat is this much inside FLEE_AWAY. */
export const FLEE_LEG_BAND = 3;

export type FleeLeg = 'away' | 'home' | 'far';
/**
 * Why a flight starts (fleeReason). `cause` (Track BW2) names the rule for the start line where the health does not say it:
 * the crowd rule, a witch with no blade, shooters with no blade under FLY_SHOOTER_HEALTH, the dodge (RC17: a dodge at full
 * health was logged `recovering (health 20.0 < 14)`).
 */
export interface FleeReason {
  why: 'low' | 'creeper';
  threat: EntityInfo;
  foot?: true;
  cause?: 'crowd' | 'witch' | 'shooters' | 'dodge';
}

/** Track BW2: a dodge under way ends for the bow only with no other hostile this near (blocks: BOW_RANGE). */
export const BOW_LONE_END = 24;

/** Track BW2: the flight's start line for a FleeReason `cause`. */
function causeLine(cause: NonNullable<FleeReason['cause']>, health: number): string {
  const hp = health.toFixed(1);
  if (cause === 'crowd') return `a crowd in reach (health ${hp})`;
  if (cause === 'witch') return `no blade with a witch near (health ${hp} < ${WITCH_FLEE_HEALTH})`;
  if (cause === 'shooters') return `no blade with a shooter in sight (health ${hp} < ${FLY_SHOOTER_HEALTH})`;
  return `no blade with a shooter in sight (health ${hp}): dodging`;
}
export interface FleeLegInput {
  phase: FleeLeg | 'seal' | 'sealed' | 'unseal' | 'dodge';
  /** A shelter or home to go to. */
  dest: boolean;
  /** The nearest threat (blocks, level; Infinity with none). */
  nearest: number;
  /** Home lies clear of the threats (homeClear), or the flight was cornered, or the danger is over (2 s). */
  homeOk: boolean;
  /** Run FLEE_FAR from the start with the nearest threat FLEE_AWAY off: home around the threat. */
  farEnough: boolean;
  /** Since the current leg began (ms). */
  sinceLeg: number;
  /** How long `homeOk` has held without a break (ms; undefined: not known, no wait). */
  homeOkMs?: number;
  /** `shooterHome`: an archer or a witch within SHOOTER_HOME of home: no home leg, not even far enough out. */
  homeShot?: boolean;
  /** The legHold rule (PveRules). */
  hold: boolean;
}

/**
 * The leg of the flight on foot. Without `hold` the rule of home once FLEE_AWAY clear and home clear (or cornered,
 * or safe), else far once FLEE_AWAY clear, else away. `hold`: on the gauntlet a bot at 1 to 3 health (a witch's
 * poison stops at 1) changed leg every 10 to 20 ticks while a husk walked after it at 10 to 12 and a skeleton came in and out
 * of view at 15; every change is a new walk, and a new walk stops the body, so it ran at a walk and the next arrow killed it
 * (iron and no-kit `mixed-8`). So a leg holds FLEE_LEG_HOLD_MS unless a threat comes within FLEE_URGENT, and home or far
 * goes back to away only with the nearest threat inside FLEE_AWAY - FLEE_LEG_BAND (far when home is not clear then).
 */
export function fleeLeg(i: FleeLegInput): FleeLeg {
  if (i.homeShot) i = { ...i, homeOk: false, farEnough: false };
  let base: FleeLeg;
  if (i.dest && (i.nearest >= FLEE_AWAY || i.phase === 'home') && i.homeOk) base = 'home';
  else if (i.nearest >= FLEE_AWAY || i.phase === 'far') base = 'far';
  else base = 'away';
  if (base === 'far' && i.dest && i.farEnough && i.nearest >= FLEE_AWAY) base = 'home';
  if (!i.hold || base === i.phase || (i.phase !== 'away' && i.phase !== 'home' && i.phase !== 'far')) return base;
  // never on towards a home that is no longer clear: out to far (or away with the threat close)
  const notHome: FleeLeg = i.nearest >= FLEE_AWAY - FLEE_LEG_BAND ? 'far' : 'away';
  if (i.sinceLeg < FLEE_LEG_HOLD_MS && i.nearest > FLEE_URGENT) return i.phase === 'home' && !i.homeOk ? notHome : i.phase;
  // home again only once it has stayed clear for the hold (a skeleton at the edge of view made it clear every other look)
  if (base === 'home' && i.phase !== 'home' && (i.homeOkMs ?? Infinity) < FLEE_LEG_HOLD_MS) return i.phase;
  if (base === 'away' && i.nearest >= FLEE_AWAY - FLEE_LEG_BAND) return i.phase === 'home' && !i.homeOk ? 'far' : i.phase;
  return base;
}

/** The floors against mobs, in order (the health rule): see `pveFloor`. */
export type Floor = 'fight' | 'eat' | 'backoff' | 'fly' | 'seal' | 'defend';

export interface FloorInput {
  /** A flee trigger holds (low health with a hostile near, a creeper at low health, the crowd rule). */
  danger: boolean;
  /** One melee mob and the health for 3 more of its hits (fight it instead of running). */
  canDuel: boolean;
  /** The nearest threat (blocks, level). */
  nearest: number;
  health: number;
  food: number;
  hasFood: boolean;
  /** A flight ended caught or cornered within FLOOR_FAILED_MS. */
  failed: boolean;
  /** Health at most FLOOR_CRITICAL with a melee mob within FLOOR_CRITICAL_RANGE, or at most FLOOR_CRITICAL_HIT and hit in the last 3 s. */
  critical: boolean;
  /** The elytra flee can go now (setting on, the kit at hand, open sky over the body, not tried within FLOOR_RETRY_MS). */
  fly: boolean;
  /** the elytra flee comes before the flight on foot (no blade in the hotbar, or the health at most FLY_FIRST_HEALTH). */
  flyFirst?: boolean;
  /** The seal-in can go now (setting on, enough blocks, a placer, not tried within FLOOR_RETRY_MS). */
  seal: boolean;
}

/**
 * The health rule, in order: no danger (or a duel that is worth it): fight on; clear of every mob by FLEE_EAT_CLEAR with
 * food to eat: eat; else back off (the flight on foot, the reflex striking behind) unless running has failed (caught,
 * cornered) or the health is critical next to a melee mob; then the elytra flee, then the seal-in, then defend in place.
 * where the elytra flee can go and `flyFirst` holds, it comes before the flight on foot.
 */
export function pveFloor(i: FloorInput): Floor {
  if (!i.danger || i.canDuel) return 'fight';
  if (i.nearest >= FLEE_EAT_CLEAR && i.hasFood && i.food < 20 && i.health < 20) return 'eat';
  if (i.fly && i.flyFirst) return 'fly';
  if (!i.failed && !i.critical) return 'backoff';
  if (i.fly) return 'fly';
  if (i.seal) return 'seal';
  return 'defend';
}

/**
 * Track M13: why the shell opens now (undefined: it stays shut). `player`: the watch clear and a player near (the rescue);
 * `clear`: the watch clear and the health at the carry-on mark; `noheal`: the watch clear and nothing would bring the
 * health back in there (no food to eat and the food under 18, so no regeneration); `held`: hostiles still in the watch
 * after SHELL_HOLD_MAX_MS with the health at the mark. Never below the mark while a hostile is in the watch, and never by
 * the clock alone (not "until day").
 */
export type ShellExit = 'player' | 'clear' | 'noheal' | 'held';
export function shellExit(i: { clearMs: number | undefined; heldMs: number; health: number; mark: number; player: boolean; canHeal: boolean }): ShellExit | undefined {
  if (i.clearMs !== undefined) {
    if (i.clearMs < SHELL_CLEAR_MS) return undefined;
    if (i.player) return 'player';
    if (i.health >= i.mark) return 'clear';
    return i.canHeal ? undefined : 'noheal';
  }
  return i.heldMs >= SHELL_HOLD_MAX_MS && i.health >= i.mark ? 'held' : undefined;
}

/** what an elytra flee came to, as the guard reads it (skills/fly/flee.ts FleeFlight). */
export interface FleeFlightResult {
  /** The body stands on ground again after a flight. */
  ok: boolean;
  /** A takeoff was made. */
  flew: boolean;
  reason?: string;
  line: string;
}

/** Track BW4: flyers this near (blocks) have their motion noted while `mobBow` is on (a phantom's dive: bow.ts phantomDiving). */
const FLYER_NOTE_R = 40;
/**
 * Track BW4: guard's next mob stays the sword's this long after a fight ends (ms) while guard has not picked it yet (its
 * path probe under way): RC19's bow took the body 38 ms after `guard: no walk to the drops: a zombie 9 blocks off`.
 */
export const GUARD_NEXT_MS = 3_000;

export class PveController {
  readonly mobs: MobTracker;
  readonly combat: CombatController;
  readonly follower: FollowController;
  readonly hotbar: Hotbar;
  readonly processes: ProcessManager;
  readonly settings: RuntimeSettings;
  /** The skills with the live settings applied to every walk. */
  readonly mover: PveSkills & ProcessMover;
  private guardOn: boolean;
  readonly collectRadius: number;
  readonly d: PveDeps;
  readonly log: Logger;
  private readonly ownManager: boolean;
  readonly guardProcess: GuardProcess;
  readonly fleeProcess: FleeProcess;
  /** Mobs not to pick again until the time (performance.now()). */
  readonly ignore = new Map<bigint, number>();
  /**
   * Track RF30: the pen rule of `!kill` (set by the food commands, chat/commands-food.ts killPenRule): for an animal in a
   * pen, why it is not killed (`penned`: a kill that did not ask for pens; `keep`: its pen would keep under PEN_KEEP
   * adults of its kind); undefined: it may be. Without it every mob may be.
   */
  killPen: ((e: EntityInfo, pens: boolean) => 'penned' | 'keep' | undefined) | undefined;
  /** Track RF30: a walk's crowded pen gate crossed another way (set by the food commands: food/cross.ts crossAfter). */
  penCross: ((r: SkillResult, cancelled: () => boolean) => Promise<boolean>) | undefined;
  /**
   * Track RF64 (registry: skills/food/gate.ts PenGateGuard.closeLeft): the pen gates a walk left open shut before the
   * guard's fight takes the body away (RC60: a gate stood open 64 ticks while the guard fought in its gateway).
   */
  gateLeft: ((cancelled: () => boolean) => Promise<number> | undefined) | undefined;
  /**
   * Track RF64 (registry: PenGateGuard.across): why a chore's walk from `from` to `to` would go into or out of a pen, or
   * undefined. The guard's walk to a fight's drops leaves such a drop where it lies (RC60: it walked into a pen for wool).
   */
  penAcross: ((from: Vec3, to: Vec3) => string | undefined) | undefined;
  /**
   * `workGuard`: the witch a fight for the work went for and has not killed: since (the first fight's end), the
   * last fight's end, the fights, the fights in a row that ended unreachable (performance.now() ms). Cleared at her death,
   * out of WORK_WITCH_HOLD_RANGE and not aiming, WORK_WITCH_HOLD_MS, WORK_WITCH_UNREACHABLE_MAX, or no job at work.
   */
  workWitch: { rid: bigint; since: number; endedAt: number; fights: number; unreachable: number } | undefined;
  /** why and since when each ignored mob is ignored (status, the hit rule). */
  readonly ignoreWhy = new Map<bigint, targeting.IgnoreNote>();
  /** bounded probe plans to guard candidates (cached per mob for 5 s). */
  readonly pathReach: PathReach;
  private readonly unsubs: (() => void)[] = [];
  readonly stats = { fights: 0, kills: 0, flees: 0, guardTriggers: 0 };
  /** The survival kit (eat, equip) for flee eating and trip readiness; wired by chat/commands-pve.ts. */
  kit: (() => TripKit | undefined) | undefined;
  /**
   * Track M13: one line to the players in the game (the shell's two lines: walled in, out again), wired by
   * chat/commands-pve.ts at the quiet level; unset (the unit tests, a bare controller): the log only.
   */
  tell: ((line: string) => void) | undefined;
  /**
   * The stock steps of the trip readiness, in order (`addTripStock`): milk (chat/commands-milk.ts, decision 0096), the milk
   * buckets missing to `milkKeep` out of the carried boxes and (at home) the home chests; rockets (chat/commands-rockets.ts,
   * decision 0097) rockets crafted from what is carried before a long trip that may fly. `needed(to)`: the trip's goal, if known.
   */
  readonly tripStocks: TripStock[] = [];
  /** The last hit the bot took (how many more it can take). */
  lastHit: { damage: number; at: number } | undefined;
  private readonly recentHits: { damage: number; at: number }[] = [];
  /** `volley`: the last hit each mob (by the hit guess) and each type did to the bot. */
  private readonly lastDamageBy = new Map<bigint, number>();
  private readonly lastDamageByType = new Map<string, number>();
  /** when the last melee hits came (performance.now ms; the hit guess blamed a melee mob). */
  private readonly meleeHitTimes: number[] = [];
  /** Far players from the locator bar: `!come` beyond the entity range. */
  readonly locator: PlayerLocator;
  /** strikes every hostile within reach under every activity (the `mobReflex` setting). */
  readonly reflex: Reflex;
  /** hits taken by mob type (the attacker guess; `unknown` without one), for !pve and the counters. */
  readonly taken: Record<string, number> = {};
  /** the floors taken (backoff, eat, fly, seal, defend), for the counters. */
  readonly floors: Record<string, number> = {};
  /** this track's rules (PveRules), all on; the gauntlet turns one off to measure it. */
  readonly rules: PveRules = { ...PVE_RULES_DEFAULT };
  /**
   * docs/dev/pve.md "The elytra flee": the elytra flee as a flight mode, wired by chat/commands-pve.ts from the
   * flight's own entry point (chat/commands-fly.ts `flee`). `ready`: a flee can take off where the body stands now (the
   * elytra and the rockets at hand, open sky over it, no flight in the air); `go`: take off and land on safe ground far
   * from the hostiles, resolving with what happened (at once when no takeoff was made); `cancel`: drop it on the ground,
   * land it in the air; `active`: from the ask until its flight has ended.
   */
  fleeFlight: { ready(): boolean; go(why: string): Promise<FleeFlightResult>; cancel(): boolean; active(): boolean } | undefined;
  /** what the last elytra flee came to (the status, the tests). */
  lastFleeFlight: FleeFlightResult | undefined;
  /** `craftBlade`: the crafter's side of the blade craft, wired by chat/commands-craft.ts. */
  bladeSmith: BladeSmith | undefined;
  /** `craftBlade`: the blade craft (tasks/process/blade.ts). */
  readonly bladeProcess: BladeProcess;
  /** `creeperRise`: up from a creeper whose fuse burns under the feet (tasks/creeper-rise.ts). */
  readonly riseProcess: RiseProcess;
  /** `workArchers`: two archers or more shooting at a job at work (tasks/work-archers.ts). */
  readonly archersProcess: ArchersProcess;
  /** `mobBow`: the bow (skills/combat/bow.ts) and its turn in a fight (tasks/bow-guard.ts), decision 0172. */
  readonly bow: BowShooter;
  readonly bowProcess: BowProcess;
  private readonly bowIgnore = new Map<bigint, number>();
  /** Track BW4: the flyers' motion (a phantom's dive), noted each tick while `mobBow` is on. */
  private readonly flyerTrack = new TargetTrack();
  /** `healHome`: home or the shelter to heal after a flee (tasks/heal-home.ts). */
  readonly healProcess: HealHomeProcess;
  /** an elytra flee was asked for and has not answered yet. */
  flyAsked = false;
  /**
   * docs/dev/flight-landing.md "Hostile mobs at the landing": the reflex may strike under a flight right now (the
   * body is coming down onto its landing, or settling on it; wired by chat/commands-fly.ts with `flyLandMobs` on).
   */
  flightStrike: (() => boolean) | undefined;
  /**
   * Track FR6 (decision 0012 addendum): the trips (`!fly`, `!goto`, `!come`: core/trip-stop.ts) stopped, wired by
   * chat/commands-fly.ts: between two of a trip's steps no process holds the body, and its next step started after a
   * `!stop`. Returns the lines of the trips stopped (`the trip to home (walking out to open sky to take off)`).
   */
  tripStop: (() => string[]) | undefined;

  /**
   * The elytra flee has the body: from the ask until its flight has ended. Why this is needed: the flee
   * and guard outrank a trip on the ground and took the body straight back in 4 runs of 4 on bds-gaunt, and the takeoff
   * never ran. Now the flee's trip holds the body itself (a process over the flight on foot); this keeps the
   * flight on foot and guard from asking for it meanwhile.
   */
  flyHandover(): boolean {
    return this.flyAsked || this.fleeFlight?.active() === true;
  }

  constructor(deps: PveDeps) {
    this.d = deps;
    this.log = deps.log ?? silentLogger;
    const o = deps.options ?? {};
    this.settings = deps.settings ?? new RuntimeSettings();
    if (!deps.settings) {
      if (o.guard?.radius !== undefined) this.settings.applyStartup('guardRadius', o.guard.radius);
      if (o.fleeHealth !== undefined) this.settings.applyStartup('fleeHealth', o.fleeHealth);
    }
    this.guardOn = o.guard?.on ?? false;
    this.collectRadius = o.collectRadius ?? 8;
    this.log.info(`pve: guard ${this.guardOn ? `on, radius ${this.guardRadius}` : 'off'}, flee below health ${this.fleeHealth}`);
    const { world, loop, source } = deps;
    this.mover = settingsMover(deps.skills as PveSkills & ProcessMover, this.settings);
    this.mobs = new MobTracker(source, {
      entities: () => world.entities,
      selfRuntimeId: () => world.self.runtimeId,
      selfPos: () => (loop.state.ready ? loop.state.pos : undefined),
      headInWater: () => world.blockAt !== undefined && loop.state.ready && headInWater((p) => world.blockAt!(p), loop.state.pos),
      poisonCause: () => this.rules.poison,
      // (Track FR7, W11: a drop no mob is guessed for names what the body was doing)
      bodyCause: () => {
        const st = loop.state as { gliding?: boolean; inLava?: boolean };
        return bodyHitNote({ fall: (deps.skills as { recentFall?: () => number | undefined }).recentFall?.(), gliding: st.gliding === true, inLava: st.inLava === true });
      },
    });
    this.hotbar = new Hotbar(source, { inventory: world.inventory, runtimeId: () => world.self.runtimeId });
    this.combat = new CombatController({
      loop,
      mover: this.mover,
      entities: () => world.entities,
      mobs: this.mobs,
      inventory: world.inventory,
      hotbar: this.hotbar,
      source,
      selfRuntimeId: () => world.self.runtimeId,
      logger: this.log,
    });
    this.follower = new FollowController({ loop, mover: this.mover, entities: () => world.entities, logger: this.log });
    // (Track RF42: a mob gone from the world or dead leaves the probe queue)
    this.pathReach = new PathReach({ nav: () => probeNavOf(this.mover), log: this.log, gone: (rid) => !world.entities.has(rid) || this.mobs.get(rid)?.dead === true });
    this.locator = new PlayerLocator(source);
    this.reflex = new Reflex({
      loop,
      entities: () => world.entities,
      mobs: this.mobs,
      attack: (rid, o) => this.combat.attack(rid, o),
      blade: () => this.rules.bladeStrike && !this.fleeProcess?.building, // Track M13: no swap to the blade while the shell's blocks are dug or placed
      // (under a flight only while the body comes down onto its landing: flightStrike; from farther there)
      enabled: () => this.settings.get('mobReflex') && !deps.inactive() && (this.processes.active?.name !== 'flight' || this.flightStrike?.() === true),
      reach: () => (this.processes.active?.name === 'flight' ? FLIGHT_STRIKE_REACH : REFLEX_REACH),
      grid: () => targeting.gridOf(this.mover),
      world,
      // raised, or about to be (an archer's shot due, an arrow flying at us): a strike lowers it (reflex.ts SHIELD_DOWN_TICKS)
      shieldUp: () => this.combat.shield.equipped() && (loop.command.sneak === true || this.combat.shield.threat(loop.state.pos) !== undefined),
      log: this.log,
      ...(deps.metrics ? { metrics: deps.metrics } : {}),
    });
    this.ownManager = deps.processes === undefined;
    this.processes =
      deps.processes ??
      new ProcessManager({
        inactive: () => deps.inactive() || !loop.state.ready,
        onTick: (fn) => loop.onBeforeStep(() => fn()),
        log: this.log,
        metrics: deps.metrics,
      });
    this.fleeProcess = this.processes.add(new FleeProcess(this));
    this.guardProcess = this.processes.add(new GuardProcess(this));
    this.bladeProcess = this.processes.add(new BladeProcess(this)); // `craftBlade`, off by default
    // `creeperRise`, off by default: added after the flee, so a tie (both at the flee's priority) is the rise's
    this.riseProcess = this.processes.add(
      new RiseProcess({
        on: () => this.settings.get('creeperRise'),
        view: () => this.riseView(),
        goto: (p, timeoutTicks) => this.mover.goto({ type: 'block', p }, { allowBreak: false, allowPlace: true, timeoutTicks, urgent: true }),
        cancel: () => {
          if (this.mover.nav.busy) this.mover.cancel();
        },
        alive: (id) => this.d.world.entities.has(id) && !this.mobs.get(id)?.dead,
        log: this.log,
      }),
    );
    // `workArchers`, on by default; decision 0120: added after the flee and the rise, so a tie at the flee's
    // priority is this rule's (walled in, no flight runs out of the shell)
    this.archersProcess = this.processes.add(
      new ArchersProcess({
        enabled: () => this.settings.get('workArchers'),
        dimension: () => this.d.world.self.dimension, // Track RF33
        view: () => this.archersView(),
        archersNear: (p, r) => this.archersNear(p, r),
        health: () => this.health(),
        food: () => this.food(),
        eat: () => {
          const kit = this.kit?.();
          if (!kit || (kit as { busy?: boolean }).busy || !this.hasFood()) return undefined;
          return kit.eat().then((r) => {
            if (r.ok) this.floorUsed('eat');
            return r.ok;
          });
        },
        sealDeps: () => this.sealDeps(),
        stopJob: (job, why) => {
          this.log.warn(`archers: ${why}: stopping ${(job as Process).name}`);
          this.processes.stop(job as Process, 'stopped');
        },
        cancel: () => {
          if (this.mover.nav.busy) this.mover.cancel();
          if (this.combat.busy) this.combat.cancel();
        },
        stand: () => this.d.loop.setCommand({ forward: 0, strafe: 0, sprint: false, jump: false, sneak: false }),
        log: this.log,
      }),
    );
    // `mobBow`, off by default (decision 0172): the bow's turn, just over guard
    this.bow = new BowShooter({
      loop,
      queue: (n, p) => source.queue(n, p),
      inventory: world.inventory,
      hotbar: this.hotbar,
      equip: () => this.equipBow(),
      unequip: () => void this.combat.selectWeapon(),
      entities: () => world.entities,
      mobs: this.mobs,
      grid: () => targeting.gridOf(this.mover),
      threat: (e) => targeting.isThreat(this, e),
      self: () => world.self.runtimeId,
      log: this.log,
    });
    this.bowProcess = this.processes.add(
      new BowProcess({
        enabled: () => this.bowReady(),
        pick: () => this.bowPick(),
        stopWhy: (target) => {
          const v = this.bowView();
          const m = v ? meleeClose(v) : undefined;
          if (m) {
            // Track BW3: the mob shot came close: it is the sword's for BOW_HANDOVER_MS, not the bow's again the next
            // time the map has no way to it (RC18: a spider 4.4 off on a wall went from one to the other 4 times in 1.5 s)
            if (target?.runtimeId === m.runtimeId) this.bowIgnore.set(m.runtimeId, performance.now() + BOW_HANDOVER_MS);
            return `${bareType(m.type)} close by`;
          }
          // Track BW2: a mob nearer than the target hit the bot: it comes first (bowChoice, or the sword's turn)
          const h = v && target ? hitterFirst(v, target) : undefined;
          return h ? `${bareType(h.type)} #${h.runtimeId} hit me` : undefined;
        },
        stand: () => this.bowStand(),
        standRefused: (to, ms) => this.bowStandRefuse(to, ms), // Track RF33
        inLine: () => this.bowInLine(),
        // Track RF32: no dig, no dig-out. Track PF2: a near walk's bound (decision 0127): a place a short way does not
        // reach ends `unreachable` in a few ticks (Realm: 9 searches of 234 000 nodes for a place 6 blocks off, 15 s)
        walk: (to, timeoutTicks) => this.mover.goto({ type: 'block', p: { x: Math.floor(to.x), y: Math.floor(to.y + 1e-3), z: Math.floor(to.z) } }, { allowBreak: false, allowPlace: false, timeoutTicks, sprint: true, maxWay: nearWay(this.position(), to), ...FIGHT_WALK }),
        shooter: this.bow,
        weapon: () => void this.combat.selectWeapon(),
        cancel: () => {
          if (this.mover.nav.busy) this.mover.cancel();
          if (this.combat.busy) this.combat.cancel();
        },
        giveUp: (id, ms) => this.bowIgnore.set(id, performance.now() + ms),
        options: (pick) => this.bowOptions(pick), // Track BW4: a phantom's shot
        arrows: () => arrowsCarried(world.inventory.slots),
        log: this.log,
        metrics: deps.metrics,
      }),
    );
    // `healHome`: home or the shelter to heal after a flee, just over the user commands
    this.healProcess = this.processes.add(
      new HealHomeProcess({
        on: () => this.rules.healHome,
        view: () => (deps.inactive() || !loop.state.ready || this.health() <= 0 ? undefined : { me: this.position(), health: this.health(), mark: regenMark(this.fleeHealth + FLEE_RECOVER), shelter: this.d.shelter(), home: this.d.home() }),
        blocked: (me, to) => this.homeWayBlock(me, to),
        fleeing: () => this.flyHandover() || this.processes.active === this.fleeProcess,
        userIds: () => this.processes.userProcesses(),
        goto: (p, timeoutTicks) => this.mover.goto({ type: 'block', p }, { timeoutTicks, urgent: true }),
        cancel: () => {
          if (this.mover.nav.busy) this.mover.cancel();
        },
        log: this.log,
      }),
    );
    // (Track RF14, W5: the movement log's health line says the server's cause of a hurt when it gave one)
    deps.skills.setHurtCause?.(() => this.mobs.takeSelfHurt());
    this.unsubs.push(() => deps.skills.setHurtCause?.(undefined));
    // Track RF63 (Realm check 59): an animal's death near the bot has a line with what the bot knows of its cause (a pen
    // chicken died and nothing in the log said how)
    this.unsubs.push(this.mobs.onDeath((rid, st) => this.noteAnimalDeath(rid, st)));
    this.unsubs.push(loop.onBeforeStep(() => this.noteFlyers())); // Track BW4: a phantom's dive
    this.unsubs.push(loop.onBeforeStep(() => this.fleeProcess.shellGuard())); // Track RF33: a shell the body left is left behind
    this.unsubs.push(loop.onBeforeStep(() => this.idleBlock())); // the shield while idle
    this.unsubs.push(loop.onBeforeStep(() => this.noteWitchThrows())); // the witch's throw window
    this.unsubs.push(loop.onBeforeStep(() => this.potionStep())); // out from under her potion
    this.unsubs.push(loop.onBeforeStep(() => this.cureStep())); // milk against the poison
    this.unsubs.push(loop.onBeforeStep(() => this.backHomeStep())); // home again after a flight
    this.unsubs.push(loop.onBeforeStep(() => this.jobHomeStep())); // Track RF5: home again after a job from home
    this.unsubs.push(this.processes.onAdded((p) => this.jobHomeSee(p))); // Track RF48: armed at the job's start, however short
    this.unsubs.push(
      this.mobs.onHit((g, damage, cause, note, server) => {
        if (cause === 'drowning') {
          // not a fight (no duel rule, no flee from a mob); the air came from the server's `air` value when it sent one
          const air = this.mobs.selfAir;
          this.log.info(`pve: took ${damage.toFixed(1)} damage (drowning: head under water${air !== undefined ? `, air ${air}` : ''}), health ${this.health().toFixed(1)}`);
          return;
        }
        if (cause === 'poison') {
          // not a hit by a mob: no duel input (a tick of 1 made 2 x the last hit 2, and the duel went on at 3
          // health), counted apart
          this.taken.poison = (this.taken.poison ?? 0) + 1;
          this.d.metrics?.inc('pve.taken.poison');
          this.log.info(`pve: took ${damage.toFixed(1)} damage (poison, ${(((this.mobs.selfPoison?.until ?? 0) - performance.now()) / 1000).toFixed(0)} s left), health ${this.health().toFixed(1)}, ${this.healthAfterPoison().toFixed(1)} once it ends`);
          return;
        }
        if (damage > 0) {
          // hits taken by type (the owner's counters)
          const k = g ? bareType(g.type) : 'unknown';
          this.taken[k] = (this.taken[k] ?? 0) + 1;
          this.d.metrics?.inc(`pve.taken.${k}`);
          // the duel rule
          this.lastHit = { damage, at: performance.now() };
          // `volley`: what each shooter did with its last hit
          if (g) {
            this.lastDamageBy.set(g.runtimeId, damage);
            if (this.lastDamageBy.size > 64) this.lastDamageBy.delete(this.lastDamageBy.keys().next().value!);
            this.lastDamageByType.set(bareType(g.type), damage);
          }
          this.recentHits.push(this.lastHit);
          if (this.recentHits.length > 20) this.recentHits.shift();
          const ge = g ? this.d.world.entities.get(g.runtimeId) : undefined;
          if (ge && targeting.isMelee(ge, this.mobs)) {
            this.meleeHitTimes.push(this.lastHit.at);
            if (this.meleeHitTimes.length > 10) this.meleeHitTimes.shift();
          }
        }
        this.log.info(`pve: took ${damage.toFixed(1)} damage${g ? ` (${server ? `${server}: ` : ''}probably ${bareType(g.type)} #${g.runtimeId}, ${g.why})` : note ? ` (${note})` : ''}, health ${this.health().toFixed(1)}`);
      }),
    );
  }

  /**
   * `creeperRise`: what the rise reads: the live creepers within 8 with their fuse, the throwaway blocks, the
   * two cells over the head (free: not solid in the planner's grid, or not known). undefined while inactive or dead.
   */
  /** `mobBow` (decision 0172): on, alive, a bow and an arrow carried, no flight or kill job holding the fight. */
  bowReady(): boolean {
    if (!this.settings.get('mobBow') || this.d.inactive() || !this.d.loop.state.ready || this.health() <= 0 || this.flyHandover()) return false;
    if (!this.processes.paused && this.processes.find('kill').length > 0) return false;
    const slots = this.d.world.inventory.slots;
    return bestBowSlot(slots) !== undefined && arrowsCarried(slots) > 0;
  }

  /**
   * `mobBow`: what the bow's rule reads (skills/combat/bow.ts bowTarget). Guard on: its threats within its chase area;
   * guard off: only a mob that targets the bot or hit it in the last 10 s. Out of the sword's reach: no cell to stand
   * by it, or guard left it as unreachable or its path too long.
   */
  bowView(): BowView | undefined {
    if (!this.d.loop.state.ready) return undefined;
    const me = this.position();
    const now = performance.now();
    const grid = targeting.gridOf(this.mover);
    const hit = this.mobs.lastHitBy;
    const guardOn = this.guard.on;
    return {
      me,
      entities: [...this.d.world.entities.values()],
      self: this.d.world.self.runtimeId,
      threat: (e) => targeting.isThreat(this, e) && (guardOn || this.mobs.targetsUs(e.runtimeId) || (hit?.runtimeId === e.runtimeId && now - hit.at < 10_000)),
      unreachable: (e) => targeting.reachability(grid, me, e) === false || /unreachable|no path|path \d+ blocks/.test(this.ignoreWhy.get(e.runtimeId)?.reason ?? ''),
      ignored: (e) => (this.bowIgnore.get(e.runtimeId) ?? 0) > now,
      vel: () => ({ x: 0, y: 0, z: 0 }),
      grid,
      blade: this.carriesBlade(),
      range: guardOn ? this.guardRadius + targeting.CHASE_EXTRA : Infinity,
      hitUs: (e) => this.mobs.hitUsWithin(e.runtimeId, BOW_HIT_MS), // Track BW2
      // Track BW3: the sword's turn (guard's fight or its pick this round), a job's walk, a far melee mob (bowMay)
      sword: this.guardProcess.sword,
      job: this.bowJob(),
      targetsUs: (e) => this.mobs.targetsUs(e.runtimeId),
      meleeRange: this.guardRadius,
      // Track BW4: a phantom's dive, its health, the arrow reserve
      motion: (e) => (isFlying(e.type) ? this.flyerTrack.vel(e.runtimeId) : undefined),
      health: (e) => this.mobs.get(e.runtimeId)?.health,
      arrows: this.bowArrows(),
      hurtWithin: (e, ms) => this.mobs.inHurtTime(e.runtimeId, ms),
    };
  }

  /** Track BW4: the arrows the bow has (Infinity with a bow of Infinity: it takes none). */
  private bowArrows(): number {
    const slots = this.d.world.inventory.slots;
    const b = bestBowSlot(slots);
    const bow = b !== undefined ? slots[b] : undefined;
    return bow && bow.name.endsWith('bow') && !bow.name.endsWith('crossbow') && hasInfinity(bow) ? Infinity : arrowsCarried(slots);
  }

  /** Track BW4: the flyers within reach of an arrow, noted each tick while `mobBow` is on (their motion: a phantom's dive). */
  private noteFlyers(): void {
    if (!this.settings.get('mobBow') || !this.d.loop.state.ready) return;
    const me = this.d.loop.state.pos;
    const near: EntityInfo[] = [];
    for (const e of this.d.world.entities.values()) {
      if (!isFlying(e.type)) continue;
      const f = entityFeet(e);
      if (Math.hypot(f.x - me.x, f.y - me.y, f.z - me.z) <= FLYER_NOTE_R) near.push(e);
    }
    if (near.length) this.flyerTrack.note(near);
  }

  /**
   * Track BW4: a phantom's shot (RC19: 33 shots and 5 kills in a night, most episodes `out of range` after 2 hits): one
   * miss ends it (PHANTOM_MISSES), and so does the phantom no longer one to shoot (phantomLeft: it flew off, the arrows
   * down to the reserve, at once rather than after 2 s of no aim; a dive into reach before the release, the sword's).
   */
  private bowOptions(pick: BowPick): ShootOptions {
    if (!isPhantom(pick.e)) return {};
    const id = pick.e.runtimeId;
    return {
      missLimit: PHANTOM_MISSES,
      left: (drawn) => {
        const v = this.bowView();
        const e = this.d.world.entities.get(id);
        return v && e ? phantomLeft(v, e, drawn) : undefined;
      },
    };
  }

  /**
   * Track BW3: a job has the body or waits for it (bowMay's `job`): a command, a chore or the walk home holds it, or the bow
   * holds it with a command waiting. RC18: the bow cut the instant build's walk for a creeper 22 off (3 misses).
   */
  private bowJob(): boolean {
    const a = this.processes.active;
    if (a && a !== this.bowProcess && a.priority < PRIORITY.guard) return true;
    // Track BW4: a job waits for the body while guard (or the bow) has it: a command, a chore or the walk home guard took
    // it from (RC19: a `!goto` paused by guard's fight, then `bow started (was guard)` on a phantom 22.8 off, 0 shots)
    if (!this.processes.paused && this.processes.userProcesses().some((p) => !p.done)) return true;
    return this.processes.waiting().some((p) => p !== this.bowProcess && p.priority < PRIORITY.guard);
  }

  /** `mobBow`: the rule's last choice (the pick the bow process asked for; its blocked mob for bowStand). */
  private bowLast: ReturnType<typeof bowChoice> | undefined;

  /** `mobBow`: the rule's pick (bowChoice), kept for bowStand. */
  private bowPick(): BowPick | undefined {
    const v = this.bowView();
    this.bowLast = v ? bowChoice(v) : undefined;
    this.bowHeld = this.bowLast?.inLine;
    return this.bowLast?.pick;
  }

  /** Track BW3: the rule's mob held back by a bystander in the line, this round (said by the bow process). */
  private bowHeld: BowInLine | undefined;

  /** Track BW3: the mob a bystander keeps the bow off, this round (once: wants() asks every tick). */
  private bowInLine(): BowInLine | undefined {
    const l = this.bowHeld;
    this.bowHeld = undefined;
    return l;
  }

  /**
   * Track BW2: with no pick, the mob a block keeps out of the line and the nearest place a short walk off with a line on
   * it (lineStand), within the guard's area while guard is on (its chase reach round its centre: home while the bot is
   * there, else the bot).
   */
  private bowStand(): BowStand | undefined {
    const b = this.bowLast?.blocked;
    this.bowLast = undefined;
    const v = b ? this.bowView() : undefined;
    if (!b || !v) return undefined;
    // the search is kept a second while neither the bot nor the mob changes cell (wants() asks every tick)
    // Track RF60 (Realm check 56): a walk judged the body's cell shut in (navigator.ts shutCell) within BOW_SHUT_MS: no
    // place a walk off is offered (shut in a pocket the bow chose one 5 times in 25 s, each walk failing at once)
    const sc = this.mover.nav.shutCell;
    if (sc && Date.now() - sc.at < BOW_SHUT_MS && sc.x === Math.floor(v.me.x) && sc.y === Math.floor(v.me.y + 1e-3) && sc.z === Math.floor(v.me.z)) return { e: b.e, why: b.why, dist: b.dist, at: undefined, from: v.me };
    const key = `${b.e.runtimeId}:${Math.floor(v.me.x)},${Math.floor(v.me.y)},${Math.floor(v.me.z)}:${Math.floor(b.e.pos.x)},${Math.floor(b.e.pos.y)},${Math.floor(b.e.pos.z)}`;
    const now = performance.now();
    let at: Vec3 | undefined;
    if (this.bowStandSeen?.key === key && now - this.bowStandSeen.t < 1000) at = this.bowStandSeen.at;
    else {
      const home = this.d.home();
      const hc = home ? { x: home.x + 0.5, y: home.y, z: home.z + 0.5 } : undefined;
      const center = hc && dist(v.me, hc) <= this.guardRadius ? hc : v.me;
      const reach = this.guardRadius + targeting.CHASE_EXTRA;
      // (Track RF33: a place the walk failed to reach is not offered again for a while)
      for (const [k, until] of this.bowStandRefused) if (until <= now) this.bowStandRefused.delete(k);
      const refused = (p: Vec3): boolean => this.bowStandRefused.has(`${Math.floor(p.x)},${Math.floor(p.y + 1e-3)},${Math.floor(p.z)}`);
      const inArea = this.guard.on ? (p: Vec3) => dist(p, center) <= reach : undefined;
      at = lineStand(v, b.e, (p) => !refused(p) && (inArea?.(p) ?? true), b.why);
      this.bowStandSeen = { key, t: now, at };
    }
    return { e: b.e, why: b.why, dist: b.dist, at, from: v.me };
  }
  private bowStandSeen: { key: string; t: number; at: Vec3 | undefined } | undefined;
  /** Track RF33: the places with a line whose walk failed (cell key: until, performance.now() ms). */
  private readonly bowStandRefused = new Map<string, number>();

  private bowStandRefuse(to: Vec3, ms: number): void {
    this.bowStandRefused.set(`${Math.floor(to.x)},${Math.floor(to.y + 1e-3)},${Math.floor(to.z)}`, performance.now() + ms);
    if (this.bowStandRefused.size > 64) this.bowStandRefused.delete(this.bowStandRefused.keys().next().value!);
    this.bowStandSeen = undefined;
  }

  /** `mobBow`: the best bow into the hand (pulled from the main inventory when it beats the hotbar's). */
  private async equipBow(): Promise<boolean> {
    const inv = this.d.world.inventory;
    const p = this.combat.puller.pull('bow', rangedScore, { select: true });
    if (p) await p;
    const best = bestBowSlot(inv.slots.slice(0, 9));
    if (best === undefined) return false;
    if (inv.selected !== best) this.hotbar.select(best);
    await (this.d.loop.waitTicks ? this.d.loop.waitTicks(2) : new Promise<void>((r) => setTimeout(r, 100)));
    return rangedScore(inv.slots[inv.selected]) > 0;
  }

  riseView(): RiseView | undefined {
    if (this.d.inactive() || !this.d.loop.state.ready || this.health() <= 0) return undefined;
    const me = this.position();
    const creepers: { id: bigint; feet: Vec3; lit: boolean }[] = [];
    for (const e of this.d.world.entities.values()) {
      if (bareType(e.type) !== 'creeper' || this.mobs.get(e.runtimeId)?.dead) continue;
      const f = entityFeet(e);
      if (dist(f, me) > 8) continue;
      creepers.push({ id: e.runtimeId, feet: f, lit: this.mobs.get(e.runtimeId)?.ignited === true });
    }
    if (creepers.length === 0) return { me, creepers, blocks: 0, room: false };
    const grid = targeting.gridOf(this.mover);
    const x = Math.floor(me.x);
    const y = Math.floor(me.y + 0.01);
    const z = Math.floor(me.z);
    const free = (dy: number): boolean => {
      const c = grid?.cls(x, y + dy, z);
      return !c || c.boxes.length === 0;
    };
    return { me, creepers, blocks: throwawayCount(this.d.world.inventory.slots), room: free(2) && free(3) };
  }

  /** `workArchers`: the rule's counts (shells, cleared, jobs stopped, shells left open), for the e2e rows. */
  get archerCounts(): Readonly<Record<string, number>> {
    return this.archersProcess.counts;
  }

  /**
   * `workArchers`: the job at work for the archers rule: the active process is a user job that is work for
   * `workGuard` (not a walk the owner sent, no kill job), guard off, not held by !pause.
   */
  workJob(): Process | undefined {
    if (this.guardOn || this.processes.paused) return undefined;
    const a = this.processes.active;
    if (a?.kind !== 'user' || WORK_GUARD_SKIP.has(a.name)) return undefined;
    if (this.processes.userProcesses().some((p) => p.name === 'kill')) return undefined;
    return a;
  }

  /**
   * the live archers within ARCHERS_RANGE and MAX_DY of `me`, seen or not; `shooting`: it aims at the bot with
   * a line on its eye, or hit it in the last 10 s (`workGuard`'s own test).
   */
  archersSeen(me: Vec3): ArcherSeen[] {
    const out: ArcherSeen[] = [];
    let grid: targeting.GridLike | undefined | null = null;
    for (const e of this.d.world.entities.values()) {
      if (!DUEL_ARCHERS.has(bareType(e.type)) || !this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const f = entityFeet(e);
      const d = dist(f, me);
      if (d > ARCHERS_RANGE || Math.abs(f.y - me.y) > targeting.MAX_DY) continue;
      let shooting = this.mobs.hitUsWithin(e.runtimeId, 10_000);
      if (!shooting && this.mobs.targetsUs(e.runtimeId)) {
        if (grid === null) grid = targeting.gridOf(this.mover);
        shooting = !grid || targeting.lineOfSight(grid, { x: me.x, y: me.y + 1.62, z: me.z }, e);
      }
      out.push({ id: e.runtimeId, feet: f, d, shooting });
    }
    return out;
  }

  /** the live archers within r (feet, 3D) of p, seen or not. */
  archersNear(p: Vec3, r: number): Vec3[] {
    const out: Vec3[] = [];
    for (const e of this.d.world.entities.values()) {
      if (!DUEL_ARCHERS.has(bareType(e.type)) || !this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const f = entityFeet(e);
      if (dist(f, p) <= r) out.push(f);
    }
    return out;
  }

  /** `workArchers`: what the rule reads; the costly parts only with a job at work and two archers in range, one shooting. */
  archersView(): ArchersView | undefined {
    if (this.d.inactive() || !this.d.loop.state.ready || this.health() <= 0) return undefined;
    const me = this.position();
    const job = this.workJob();
    const archers = job ? this.archersSeen(me) : [];
    if (!job || archers.length < ARCHERS_MIN || !archers.some((a) => a.shooting)) return { me, job, archers, close: false, canCover: false };
    // a melee mob within 6 or a creeper within 8: the flee's and the reflex's, not this rule's
    const close = this.meleeWithin(me, 6) || this.nearestOfKind(me, 8, (t) => t === 'creeper') !== undefined;
    const deps = this.d.loop.state.onGround ? this.sealDeps() : undefined;
    return { me, job, archers, close, canCover: deps !== undefined && canSealHere(deps) };
  }

  dispose(): void {
    this.stop();
    this.processes.stop(this.fleeProcess);
    this.processes.stop(this.guardProcess);
    this.processes.stop(this.riseProcess);
    this.processes.stop(this.archersProcess);
    this.processes.stop(this.healProcess);
    if (this.ownManager) this.processes.dispose();
    for (const u of this.unsubs.splice(0)) u();
    this.reflex.dispose();
    this.combat.dispose();
    this.follower.dispose();
    this.mobs.dispose();
    this.hotbar.dispose();
    this.locator.dispose();
  }

  // ---- state -----------------------------------------------------------------------------------

  get guard(): GuardSettings {
    return { on: this.guardOn, radius: this.guardRadius };
  }

  get guardRadius(): number {
    return this.settings.get('guardRadius');
  }

  get fleeHealth(): number {
    return this.settings.get('fleeHealth');
  }

  /** max path blocks to a guard target not within reach (0 = terrain rule only). */
  get guardReach(): number {
    return this.settings.get('guardReach');
  }

  /** who guard engages while a user process walks. */
  get guardWhileWalking(): targeting.WalkRule {
    const v = this.settings.get('guardWhileWalking');
    return v === 'reach' || v === 'all' ? v : 'near';
  }

  /** the mobs ignored now, with the reason and the seconds left (status, tests). */
  ignored(): { runtimeId: string; type: string; reason: string; leftS: number }[] {
    const now = performance.now();
    const out: { runtimeId: string; type: string; reason: string; leftS: number }[] = [];
    for (const [rid, until] of this.ignore) {
      if (until <= now) {
        this.ignore.delete(rid);
        this.ignoreWhy.delete(rid);
        continue;
      }
      const n = this.ignoreWhy.get(rid);
      out.push({ runtimeId: String(rid), type: bareType(n?.type ?? this.d.world.entities.get(rid)?.type ?? '?'), reason: n?.reason ?? '?', leftS: Math.round((until - now) / 100) / 10 });
    }
    return out;
  }

  /** A process moves the bot (kept for tests; the AFK nudge uses the manager's busy()). */
  ownsMovement(): boolean {
    return this.processes.busy();
  }

  /** One line for !status: idle / guarding r=16 / following Steve / fighting zombie / fleeing / ... */
  behaviour(): string {
    const a = this.processes.active;
    if (a) return a.behaviour?.() ?? a.status().line;
    const users = this.processes.userProcesses();
    if (this.processes.paused && users.length > 0) return `paused (${users.map((p) => p.behaviour?.() ?? p.name).join(', ')})`;
    return this.guardOn ? `guarding r=${this.guardRadius}` : 'idle';
  }

  status(): Record<string, unknown> {
    return {
      behaviour: this.behaviour(),
      guard: this.guard,
      fleeHealth: this.fleeHealth,
      health: this.health(),
      target: this.combat.target ? { runtimeId: String(this.combat.target.runtimeId), type: this.combat.target.type } : null,
      follow: this.follower.status(),
      lastHitBy: this.mobs.lastHitBy ? { type: this.mobs.lastHitBy.type, why: this.mobs.lastHitBy.why, runtimeId: String(this.mobs.lastHitBy.runtimeId) } : null,
      stats: { ...this.stats, ...this.combat.totals },
      reflex: { hits: this.reflex.totals.hits, landed: this.reflex.totals.landed, kills: this.reflex.totals.kills, potionSteps: this.potionSteps }, // potionSteps: round 2
      taken: { ...this.taken },
      ignored: this.ignored(),
      probes: { ...this.pathReach.stats },
    };
  }

  health(): number {
    return this.mobs.selfHealth ?? this.d.world.self.health;
  }

  position(): Vec3 {
    return this.d.loop.state.pos;
  }

  // ---- commands --------------------------------------------------------------------------------

  /** `!guard`: on/off stays in memory; a radius is the `guardRadius` setting (persisted like !set). */
  setGuard(g: Partial<GuardSettings>): GuardSettings {
    if (g.on !== undefined) this.guardOn = g.on;
    if (g.radius !== undefined && g.radius !== this.guardRadius) this.settings.set('guardRadius', g.radius);
    this.log.info(`guard ${this.guardOn ? `on, radius ${this.guardRadius}` : 'off'}`);
    if (!this.guardOn) this.guardProcess.cancelEpisode();
    return this.guard;
  }

  /**
   * Cancel everything: every command (follow, come, walk, kill, gather), a pending home return, a
   * guard fight and a flight. Returns what was running. (`!stop` keeps guard and flee running: it
   * uses `stopCommands()`.)
   */
  stop(): string {
    const was = this.behaviour();
    this.backHomeArmed = undefined;
    this.processes.stopUser(['home']);
    this.guardProcess.cancelEpisode();
    this.fleeProcess.cancelEpisode();
    return was;
  }

  /**
   * `!stop`: every command and what it pre-empted, plus a pending home return; then the quiet (decision 0012 addendum
   * 2026-12-09): the chore in control loses the body, and for STOP_QUIET_MS (or until a command gives work, `!resume`, a
   * death) no chore and no walk home starts; the walks home armed by a flight on foot (`backHome`) or a job (`jobHome`)
   * are disarmed. Guard, flee and night keep running. Returns what was running (every command, then the chore).
   */
  stopCommands(): string {
    this.fleeFlight?.cancel(); // the owner's !stop ends an elytra flee too (in the air it lands)
    this.backHomeArmed = undefined;
    this.jobHomeArmed = undefined;
    // Track FR6: the trips first (between two steps none of their processes runs: the line is the trip's)
    const trips = this.tripStop?.() ?? [];
    const lines = this.processes.stopUser(['home']);
    if (lines.length === 0) lines.push(...trips);
    const chore = this.processes.quiet();
    if (chore && !lines.includes(chore)) lines.push(chore);
    return lines.length ? lines.join(', ') : this.behaviour();
  }

  /** On death: drop the commands that do not survive it (gather does), the episodes and a home return (guard settings stay). */
  onDeath(): void {
    this.processes.onDeath(['home']);
    this.backHomeArmed = undefined;
    this.guardProcess.cancelEpisode();
    this.fleeProcess.cancelEpisode();
  }

  /** Follow a player (by name) or an entity (by runtime id) until stopped. */
  follow(target: FollowTarget, o: { urgent?: boolean } = {}): string {
    const label = 'playerName' in target ? target.playerName : `${bareType(this.d.world.entities.get(target.runtimeId)?.type ?? 'entity')} #${target.runtimeId}`;
    this.processes.add(new FollowProcess(this, target, label, o.urgent ?? false));
    return label;
  }

  /** Walk to within 2 blocks of the player's current position (eating first when the trip is long and food or health is low). */
  come(name: string, o: { urgent?: boolean } = {}): Promise<SkillResult> {
    const p = this.processes.add(new ComeProcess(this, name, o.urgent ?? false));
    tripOwn(() => this.processes.stop(p, 'stopped'), p.result); // (Track FR6: a step of a trip ends with its stop)
    return p.result;
  }

  /** goto as a user process: survives pre-emption (planned again afterwards); a walk of more than 16 blocks prepares first. */
  // (`onward`: a step of a larger trip, GotoProcessOptions.onward: its failure notifies nobody when the trip went on)
  walk(goal: Goal, opts: GotoOptions = {}, label?: string, onward?: Promise<boolean>, trip?: string): Promise<SkillResult> {
    const p = this.processes.add(new TripGotoProcess(this, { goal, opts, ...(label ? { label } : {}), ...(onward ? { onward } : {}), ...(trip ? { trip } : {}), mover: this.mover, position: () => this.position(), sprint: () => this.settings.get('sprint'), ...(this.penCross ? { cross: this.penCross } : {}) }));
    tripOwn(() => this.processes.stop(p, 'stopped'), p.result); // (Track FR6: a step of a trip ends with its stop)
    return p.result;
  }

  // ---- trip readiness (tasks/process/readiness.ts) ---------------------------------------

  /** Food from the world model (20 when the model has none). */
  food(): number {
    return this.d.world.self.food ?? 20;
  }

  /** Time of day from the night clock, when known. */
  timeOfDay(): number | undefined {
    const t = this.d.night?.status?.().timeOfDay;
    return typeof t === 'number' ? t : undefined;
  }

  /** Feet of a player by name: the tracked entity, else the locator bar's position (far players). */
  playerFeet(name: string): Vec3 | undefined {
    return this.trackedPlayerFeet(name) ?? this.locator.find(name)?.feet;
  }

  /**
   * Feet of a player tracked as an entity (within about 75 blocks), unless the locator bar has a newer
   * position (an entity the server stopped updating after a teleport stays in the model).
   */
  trackedPlayerFeet(name: string): Vec3 | undefined {
    const n = name.toLowerCase();
    const far = this.locator.find(name);
    for (const e of this.d.world.entities.values()) {
      if (e.username?.replace(/§./g, '').toLowerCase() !== n) continue;
      if (far && far.at > e.updatedAt && dist(far.feet, entityFeet(e)) > 4) return undefined;
      return entityFeet(e);
    }
    return undefined;
  }

  /** The command-time check: refuse at night without a chestplate (unless `now`), and whether it will eat first. */
  tripCheck(cmd: string, to: Vec3 | undefined, now: boolean): TripCheck {
    const inv = this.d.world.inventory;
    const worn = this.kit?.()?.armour.worn() ?? inv.window(120)?.slots ?? [];
    return checkTrip({ cmd, self: { food: this.food(), health: this.health() }, timeOfDay: this.timeOfDay(), worn, slots: inv.slots, long: longTrip(this.position(), to), now });
  }

  /** Food or health is below 14 and the kit is there to fix it. */
  prepNeeded(to: Vec3 | undefined): boolean {
    if (!longTrip(this.position(), to)) return false;
    return (this.kit?.() !== undefined && needsPrep({ food: this.food(), health: this.health() })) || this.tripStocks.some((s) => s.needed(to)); // milk; rockets
  }

  /** Add a stock step to the trip readiness (milk, rockets); `removeTripStock` takes it out again. */
  addTripStock(s: TripStock): void {
    if (!this.tripStocks.includes(s)) this.tripStocks.push(s);
  }

  removeTripStock(s: TripStock): void {
    const i = this.tripStocks.indexOf(s);
    if (i >= 0) this.tripStocks.splice(i, 1);
  }

  /**
   * Eat to full and put on armour (see readiness.ts), then the stock steps (milk, rockets; `to`: the
   * trip's goal); resolves at once when there is nothing to do.
   */
  async prepare(alive: () => boolean, phase: (p: PrepPhase) => void, to?: Vec3): Promise<void> {
    const kit = this.kit?.();
    if (kit && needsPrep({ food: this.food(), health: this.health() })) {
      const self = { food: this.food(), health: this.health() };
      Object.defineProperties(self, { food: { get: () => this.food() }, health: { get: () => this.health() } });
      const loop = this.d.loop;
      const r = await prepareTrip(kit, self, { alive, phase, wait: (n) => (loop.waitTicks ? loop.waitTicks(n) : new Promise((res) => setTimeout(res, n * 50))) });
      this.log.info(`trip: prepared (${r.bites} bites, food ${r.foodBefore} -> ${r.foodAfter}${r.equipped.length ? `, wearing ${r.equipped.join(', ')}` : ''}; ${r.stop})`);
    }
    // the milk buckets missing to milkKeep, out of the carried boxes and the chests at home; rockets
    for (const stock of [...this.tripStocks]) {
      if (!alive() || !stock.needed(to)) continue;
      phase(stock.name);
      await stock.run(alive, to);
    }
  }

  /** A goto process (not added) with this controller's mover and position. */
  gotoProcess(goal: Goal, opts: GotoOptions = {}, label?: string): GotoProcess {
    const cross = this.penCross;
    return new GotoProcess({ goal, opts, ...(label ? { label } : {}), mover: this.mover, position: () => this.position(), sprint: () => this.settings.get('sprint'), ...(cross ? { cross } : {}) });
  }

  /**
   * Walk home as the low-priority home-return process (after a guard fight, at dawn, after a
   * respawn). `ifIdle`: only when no command is queued. Resolves `no_home` without a home point.
   * `walkMax` (decision 0168, the trip home after a respawn): no walk from farther than this (blocks, level): resolves
   * `far: ...` instead (the caller says why; a flight home is the wrapper's, chat/commands-fly.ts). Track RF62: without
   * `walkMax` the bound is JOB_HOME_MAX, and the bot says once why it stays (`homeTooFar`).
   */
  returnHome(why: string, opts: { timeoutTicks?: number; ifIdle?: boolean; walkMax?: number } = {}): Promise<SkillResult> {
    const home = this.d.home();
    if (!home) return Promise.resolve({ ok: false, reason: 'no_home' });
    if (opts.ifIdle && this.processes.userProcesses().length > 0) return Promise.resolve({ ok: false, reason: 'busy' });
    const me = this.position();
    const far = me ? Math.hypot(home.x + 0.5 - me.x, home.z + 0.5 - me.z) : 0;
    // Track RF62 (Realm check 58): no walk home farther than JOB_HOME_MAX unless the caller gives its own bound (the
    // trip home after a respawn): at the demo base 20 000 blocks out `!breed` and `!eggs` set off home at once
    const max = opts.walkMax ?? JOB_HOME_MAX;
    if (far > max) {
      if (opts.walkMax === undefined) this.homeTooFar(why, far, max);
      return Promise.resolve({ ok: false, reason: `far: ${plural(Math.round(far), 'block')} from home, more than ${max} to walk` });
    }
    this.farSaid = undefined;
    for (const p of this.processes.find('home')) this.processes.stop(p, 'replaced');
    this.log.info(`${why}: returning home to ${home.x} ${home.y} ${home.z}`);
    const p = new GotoProcess({
      goal: { type: 'block', p: home },
      opts: { timeoutTicks: opts.timeoutTicks ?? 6000 },
      label: 'returning home',
      name: 'home',
      kind: 'auto',
      priority: PRIORITY.home,
      mover: this.mover,
      position: () => this.position(),
      sprint: () => this.settings.get('sprint'),
      skipWithin: HOME_AT,
      ready: () => this.homeLoaded(home),
      ...(this.penCross ? { cross: this.penCross } : {}),
    });
    return this.processes.add(p).result;
  }

  /** Track RF62: the home point the `homeTooFar` line was said for (said once until the bot is within the bound again). */
  private farSaid: string | undefined;
  /** Track RF62: lines `homeTooFar` said (tests, the status). */
  homeTooFarSaid = 0;

  /**
   * Track RF62 (Realm check 58): a walk home past `max` not made: logged each time, said to the owner once (until a walk
   * home within the bound, or another home point). `flight`: why the trip home did not fly instead (the wrapper's).
   */
  homeTooFar(why: string, far: number, max: number, flight?: string): void {
    const home = this.d.home();
    const key = home ? `${home.x},${home.y},${home.z}` : '';
    this.log.info(`${why}: not walking home (${plural(Math.round(far), 'block')} off, more than ${max})${flight ? `; no flight: ${flight}` : ''}; staying here`);
    if (this.farSaid === key) return;
    this.farSaid = key;
    this.homeTooFarSaid++;
    this.d.say?.(homeTooFarLine(far, max, flight));
  }

  /**
   * Before the walk home (decision 0115's seen rule, for blocks): with home within HOME_LOAD_NEAR, wait up to
   * HOME_LOAD_MS for the columns round home and round the bot. Right after a spawn, a respawn or a teleport they are
   * still being sent, and a walk planned then can find no way to a home 1.5 blocks off; once they are in, a bot that
   * is home already (HOME_AT) does not walk. Undefined: nothing to wait for (the walk starts at once).
   */
  homeLoaded(home: Vec3): Promise<void> | undefined {
    const w = this.d.world;
    if (!w.isLoaded) return undefined;
    const src = { position: () => this.position(), isLoaded: (cx: number, cz: number) => w.isLoaded!(cx, cz) };
    const missing = (): string | undefined => {
      const me = this.position();
      if (Math.hypot(home.x + 0.5 - me.x, home.z + 0.5 - me.z) > HOME_LOAD_NEAR) return undefined;
      return notInView(src, me, HOME_LOAD_R, Infinity, 'blocks') ?? notInView(src, { x: home.x + 0.5, y: home.y, z: home.z + 0.5 }, HOME_LOAD_R, Infinity, 'blocks');
    };
    const first = missing();
    if (!first) return undefined;
    return this.waitLoaded(first, missing);
  }

  private async waitLoaded(first: string, missing: () => string | undefined): Promise<void> {
    const t0 = performance.now();
    let why: string | undefined = first;
    this.log.info(`home: waiting for the world round home (${why})`);
    while (why && performance.now() - t0 < HOME_LOAD_MS) {
      await (this.d.loop.waitTicks ? this.d.loop.waitTicks(5) : new Promise<void>((r) => setTimeout(r, 250)));
      why = missing();
    }
    if (why) this.log.info(`home: walking with the world round home not loaded after ${HOME_LOAD_MS / 1000} s (${why})`);
  }

  /** Kill up to `n` mobs of `type` within 32 blocks, nearest first. Refuses players. */
  kill(type: string, n: number, o: { urgent?: boolean; pens?: boolean } = {}): Promise<KillResult> {
    if (refusedKillType(type, this.d.world.entities)) {
      return Promise.resolve({ ok: false, type, killed: 0, want: n, reason: 'refused_player', fights: [] });
    }
    const p = this.processes.add(new KillProcess(this, type, n, o.urgent ?? false, o.pens ?? false));
    this.guardProcess.cancelEpisode(); // an explicit kill replaces a guard fight (guard waits while a kill job exists)
    return p.result;
  }

  // ---- rules -----------------------------------------------------------------------------------

  /**
   * Low health: below fleeHealth (and alive). The health itself, not what the poison will leave: with the poison
   * counted here and a witch fled from at home, the stone kit fled from the witch who poisoned it in 4 of 5 `mixed-8` runs
   * (1 of 5 before), she walked after it at 12 to 15, and her harming killed it at 1 health 100 blocks out in 2 of 5 (0 of 5
   * before). The poison stops at 1; the duel's margin still counts it (canDuel).
   */
  low(): boolean {
    return this.health() > 0 && this.health() < this.fleeHealth;
  }

  /**
   * `poison`: the health once the poison on the bot has done what it still will (it stops at 1); the health
   * itself without poison or with the rule off. On the gauntlet a witch's potion took the stone kit from 16 to 1 in 20 s
   * while it fought on (the duel rule judged 9 health enough for two skeletons), and the next arrow killed it.
   */
  healthAfterPoison(): number {
    const h = this.health();
    if (!this.rules.poison) return h;
    return h - poisonLeft(this.mobs.selfPoison, performance.now(), h);
  }

  nearestHostile(me: Vec3, r: number): EntityInfo | undefined { return targeting.nearestHostile(this, me, r); } // skills/combat/targeting.ts

  /** Hostiles, plus neutral mobs that hit or target the bot. Never players, items or passive mobs. */
  isThreat(e: EntityInfo): boolean { return targeting.isThreat(this, e); }

  /** The guard target, if any: reachability-aware, creepers first (skills/combat/targeting.ts). */
  pickThreat(me: Vec3, low: boolean): { e: EntityInfo; inPlace: boolean } | undefined { return targeting.pickThreat(this, me, low); }

  /** the flee hook: a creeper within 8 blocks below health 10 wants a flight (the bot does not engage it). */
  wantsFlee(threat: EntityInfo): boolean { return targeting.wantsFlee(this, threat); }

  /**
   * Where a flight may end: the shelter, else home, unless the bot is already there (within
   * 2 blocks). `kind` is 'shelter' or 'home'. undefined = nowhere to go (run away only).
   */
  fleeTarget(me: Vec3): { to: Vec3; kind: string } | undefined {
    // (Track RF16: within FLEE_DEST_MAX only)
    const near = (p: Vec3 | undefined): Vec3 | undefined => (p && Math.hypot(p.x + 0.5 - me.x, p.z + 0.5 - me.z) <= FLEE_DEST_MAX ? p : undefined);
    const shelter = near(this.d.shelter());
    const home = near(this.d.home());
    const dest = shelter ?? home;
    if (!dest) return undefined;
    const c = { x: dest.x + 0.5, y: dest.y, z: dest.z + 0.5 };
    return Math.hypot(c.x - me.x, c.z - me.z) > 2 ? { to: dest, kind: shelter ? 'shelter' : 'home' } : undefined;
  }

  /** At the shelter / home already (within 2 blocks). */
  atFleeDest(me: Vec3): boolean {
    const dest = this.d.shelter() ?? this.d.home();
    return dest !== undefined && Math.hypot(dest.x + 0.5 - me.x, dest.z + 0.5 - me.z) <= 2 && Math.abs(dest.y - me.y) < 2;
  }

  /**
   * `archerDuel`: the archer to close in on instead of standing still at home, if any. With a blade, below
   * fleeHealth, within ARCHER_DUEL_HOME of home (no shelter: a shelter's walls stop arrows), only archers within FLEE_SCAN
   * (DUEL_ARCHERS_MAX at most, no melee mob, no creeper, no witch) and one of them with a line on the bot. The case: the stone
   * kit's `skeleton-4` at night killed three and stood at home at 6 to 7 health while the last one shot it dead from 10 to 15
   * (no flee: the threat was farther than 6 from home; no duel: 2 x the last hit was more than the health; guard in place at
   * low health does not walk to an archer). Standing still in an archer's line is the one choice that is sure to lose.
   */
  archerDuelTarget(me: Vec3): EntityInfo | undefined {
    if (!this.rules.archerDuel || !this.low() || !this.hasBlade() || this.d.shelter()) return undefined;
    // not with one arrow left (or the poison's 1): then the flight on foot, which `shooterHome` keeps from home
    if (this.healthAfterPoison() <= ARCHER_DUEL_MIN) return undefined;
    const home = this.d.home();
    if (!home || Math.hypot(home.x + 0.5 - me.x, home.z + 0.5 - me.z) > ARCHER_DUEL_HOME) return undefined;
    const grid = targeting.gridOf(this.mover);
    const eye = { x: me.x, y: me.y + 1.62, z: me.z };
    let best: EntityInfo | undefined;
    let bd = Infinity;
    let archers = 0;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const d = dist(entityFeet(e), me);
      if (d > FLEE_SCAN) continue;
      if (!DUEL_ARCHERS.has(bareType(e.type))) return undefined; // anything else near: the floors as they were
      if (++archers > DUEL_ARCHERS_MAX) return undefined;
      if (grid && !targeting.lineOfSight(grid, eye, e)) continue;
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  /**
   * decision 0137, docs/dev/inventory.md "The junk rule": the collect after a fight leaves on the ground what it would only throw
   * away again (skills/inventory/junk.ts junkPickup: rotten flesh, mob gear no better than what the bot has, arrows over
   * the cap), judged against the inventory and the armour worn when the collect starts, and (Track RF5) what the home
   * chests and the carried boxes hold, as the unload judges it: a bow when the home keeps one is junk here already.
   */
  pickupFilter(): { filter: (item: ItemStack) => boolean } {
    const { items, ...opts } = this.junkView();
    return { filter: (item) => !junkPickup(item, items, opts) };
  }

  /**
   * Track RF5: what the home chests and the carried shulker boxes hold by name (commands-home wires the home logistics'
   * junkHave). Unset: the junk rule sees the inventory and the armour only.
   */
  junkHave: (() => Pick<JunkOptions, 'stored' | 'boxed'>) | undefined;

  /**
   * the inventory (shulker boxes left out), the worn armour, keepMobGear, a player's things kept (decision 0165
   * addendum: never junk) and what the home chests and carried boxes hold, as the junk rule reads them.
   */
  private junkView(): { items: JunkItem[] } & Pick<JunkOptions, 'worn' | 'keepMobGear' | 'keep' | 'stored' | 'boxed' | 'bowGear' | 'protect'> {
    const inv = this.d.world.inventory;
    const items = inv.slots.slice(0, 36).flatMap((s, i) => (s && s.count > 0 && !s.name.endsWith('shulker_box') ? [{ slot: i, name: s.name, count: s.count, damage: s.damage, enchants: s.enchants }] : []));
    const worn = (inv.window(WINDOW_ARMOR)?.slots ?? []).flatMap((x) => (x ? [x.name] : []));
    // `mobBow`: the best bow carried and its arrows are the bot's own gear (decision 0172), whatever home holds (Track BW2:
    // RC17's 1064 arrows at home made the bow's 57 junk at a fight's pickup); a pickup tops them up to ARROW_KEEP. Track
    // BK2: no arrow is junk while the setting is on, a bow carried or not (a spent bow is no gear: RC20's unload threw 72
    // away), and the best bow is one that is not worn (bowScore)
    const on = this.settings.get('mobBow');
    const bow = on ? bowGearSlots(inv.slots) : new Set<number>();
    // Track RF36 (skills/inventory/owned.ts): the bot's own gear (not picked up as loot) is never mob junk, nor what the
    // vault's emergency box is short of
    const theirs = new Set([...recoveredSlots(inv), ...bow, ...ownedGearSlots(inv)]);
    const wants = guardedNames(inv);
    return { items, worn, keepMobGear: this.settings.get('keepMobGear'), ...(theirs.size ? { keep: theirs } : {}), ...(this.junkHave?.() ?? {}), ...(on ? { bowGear: true } : {}), ...(wants.length ? { protect: wants } : {}) };
  }

  /**
   * throws junk away (commands-home wires the survival kit's drop through throwAway: the bot walks clear and
   * never picks its own throw up again). Unset, the collect after a fight only leaves the junk where it lies.
   */
  junkThrow: ((orders: { name: string; count: number; slots?: number[] }[]) => Promise<unknown>) | undefined;

  /** what the inventory holds by name (slots 0..35), taken before a fight for collectAfterFight. */
  junkSnapshot(): Map<string, number> {
    const m = new Map<string, number>();
    for (const s of this.d.world.inventory.slots.slice(0, 36)) if (s && s.count > 0) m.set(bare(s.name), (m.get(bare(s.name)) ?? 0) + s.count);
    return m;
  }

  /**
   * the collect after a fight. The filter keeps the walk off the junk, but the server hands over every drop
   * within reach of the bot (the loot of one kill lies in a heap, measured: a plain iron sword and rotten flesh came
   * with the coal beside them), also during the fight itself (the bot stands on the kill) and on the walk out of reach
   * of a throw. So the junk of every kind the inventory gained since `before` (the snapshot taken when the fight
   * started; without one, the collect's start) is thrown away, after the inventory settled (the last pickup's slot
   * update comes a few ticks after the walk), and once more while a throw's walk picked up more (at most 3 rounds).
   */
  async collectAfterFight(before?: ReadonlyMap<string, number>): Promise<void> {
    const start = before ?? this.junkSnapshot();
    // (Track K12: the walk to the drops crosses the kill's orbs: the Mending watcher holds its piece meanwhile)
    this.collecting = true;
    try {
      await this.mover.collect(this.collectRadius, 200, { ...this.pickupFilter(), ...(this.penAcross ? { across: this.penAcross } : {}) });
    } finally {
      this.collecting = false;
    }
    await this.throwPickedJunk(start);
  }

  /**
   * Track RF10 (W5): the junk of every kind the inventory gained since `start` thrown away (collectAfterFight, the walk to
   * a kill's orbs). Track M15 (W4): a round whose throw left nothing of it ends the rounds, said once with why (on the
   * Realm `picked up junk on the walk to the orbs (2 rotten_flesh): throwing it away` came three times in 1 s and nothing
   * was thrown: the throw had refused it, the same kind came back after the last throw there).
   */
  async throwPickedJunk(start: ReadonlyMap<string, number>, where = 'with the drops'): Promise<void> {
    if (!this.junkThrow) return;
    for (let round = 0; round < JUNK_ROUNDS; round++) {
      await this.settle(JUNK_SETTLE_TICKS);
      const now = this.junkSnapshot();
      const gained = new Set([...now].filter(([n, c]) => c > (start.get(n) ?? 0)).map(([n]) => n));
      if (gained.size === 0) return;
      const { items, ...opts } = this.junkView();
      const picks = junkOf(items, opts).filter((p) => gained.has(bare(p.name)));
      if (picks.length === 0) return;
      const had = picks.reduce((n, p) => n + (now.get(bare(p.name)) ?? 0), 0);
      const what = picks.map((p) => `${p.count} ${p.name}`).join(', ');
      // (Track RF21: a spare bow may be joined into the kept one, not thrown: then the line comes after, with what was done;
      // RC21 said `throwing it away` for a bow it then joined)
      const bows = picks.some((p) => bare(p.name) === 'bow');
      if (!bows) this.log.info(`pve: picked up junk ${where} (${what}): throwing it away`);
      const r = await this.junkThrow(dropOrders(picks));
      if (bows) this.log.info(`pve: picked up junk ${where} (${what}): ${junkDone(r)}`);
      const after = this.junkSnapshot();
      if (picks.reduce((n, p) => n + (after.get(bare(p.name)) ?? 0), 0) >= had) {
        const why = typeof r === 'object' && r !== null && typeof (r as { reason?: unknown }).reason === 'string' ? (r as { reason: string }).reason : undefined;
        this.log.info(`pve: the junk ${where} stays carried${why ? ` (${why})` : ''}`);
        return;
      }
    }
  }

  private settle(n: number): Promise<void> {
    const loop = this.d.loop;
    return loop.waitTicks ? loop.waitTicks(n) : new Promise((res) => setTimeout(res, n * 50));
  }

  /** Track RF10 (W5): the walk to a fight's drops blocked by the walk rule of the orbs (chat/commands-mend.ts); unset: any other threat within 16. */
  dropsBlocked: ((killed: EntityInfo) => boolean) | undefined;

  /**
   * Track BW4: guard's next mob between two kills (the bow's `sword`, bowMay): the nearest threat within guard's radius of
   * the bot (not `except`, the one just killed) that the sword can get at (reachability not false) and that guard does not
   * leave alone; bowMay says whether it is a mob the bow is for. RC19: right after guard's kills the bow took a skeleton
   * 20.8 off and a phantom 14.9 off with the next zombie 9 off (`bow started (was guard)`).
   */
  guardNext(except?: bigint): EntityInfo | undefined {
    if (!this.guard.on) return undefined;
    const me = this.position();
    const grid = targeting.gridOf(this.mover);
    const now = performance.now();
    let best: EntityInfo | undefined;
    let bd = Infinity;
    for (const e of this.d.world.entities.values()) {
      if (e.runtimeId === except || !this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      if (isFlying(e.type) || (this.ignore.get(e.runtimeId) ?? 0) > now) continue;
      const d = dist(entityFeet(e), me);
      if (d > this.guardRadius || d >= bd || targeting.reachability(grid, me, e) === false) continue;
      best = e;
      bd = d;
    }
    return best;
  }

  /**
   * Track RF63: a passive animal's death within ANIMAL_DEATH_R logged with what the bot knows of it (animalDeathLine): its
   * last hurt and the cause the server gave, the nearest hostile, and the bot's own fight, strike or arrow in the seconds
   * before. One of the bot's own kills (a `!kill`, a food hunt: its fight's target) at debug.
   */
  private noteAnimalDeath(rid: bigint, st: MobState): void {
    const e = this.d.world.entities.get(rid);
    if (!e || classify(e.type) !== 'passive') return;
    if (UNDEAD_ANIMALS.has(bareType(e.type))) return;
    const at = entityFeet(e);
    const me = this.position();
    if (dist(at, me) > ANIMAL_DEATH_R) return;
    const now = performance.now();
    let nearest: AnimalDeath['nearest'];
    for (const m of this.d.world.entities.values()) {
      if (m.runtimeId === rid || !this.isThreat(m) || this.mobs.get(m.runtimeId)?.dead) continue;
      const d = dist(entityFeet(m), at);
      if (d <= ANIMAL_DEATH_NEAR && (!nearest || d < nearest.d)) nearest = { type: m.type, rid: m.runtimeId, d };
    }
    const target = this.combat.target?.runtimeId === rid;
    const shot = this.bow.lastShot && now - this.bow.lastShot.at <= ANIMAL_DEATH_MS ? this.bow.lastShot : undefined;
    const shotAt = shot ? this.d.world.entities.get(shot.target) : undefined;
    const mine = target ? "my fight's target" : shot ? `my arrow at ${shotAt ? `${bareType(shotAt.type)} ` : ''}#${shot.target} ${((now - shot.at) / 1000).toFixed(1)} s before` : undefined;
    const hurtAgo = st.lastHurtAt !== undefined && now - st.lastHurtAt <= ANIMAL_DEATH_MS ? now - st.lastHurtAt : undefined;
    const line = animalDeathLine({ type: e.type, rid, at, ...(hurtAgo !== undefined ? { hurtAgo, ...(st.lastHurtData !== undefined ? { cause: st.lastHurtData } : {}) } : {}), ...(nearest ? { nearest } : {}), ...(mine ? { mine } : {}) });
    if (target) this.log.debug(line);
    else this.log.info(line);
  }

  /** a live threat within r other than `except` (the one just killed: it is listed for its death animation). */
  otherThreatWithin(me: Vec3, r: number, except: bigint): boolean {
    for (const e of this.d.world.entities.values()) {
      if (e.runtimeId === except || !this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      if (dist(entityFeet(e), me) <= r) return true;
    }
    return false;
  }

  /** Feet of every threat within r of `me`. */
  threatsNear(me: Vec3, r: number): Vec3[] {
    const out: Vec3[] = [];
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e)) continue;
      const f = entityFeet(e);
      if (dist(f, me) <= r) out.push(f);
    }
    return out;
  }

  /**
   * the distance that counts for "clear to eat": the nearest threat, and 0 while a ranged mob is within
   * FLEE_SCAN (an archer or a witch hits from 8 to 15: a bite in its range is a free target; the bare gauntlet's
   * skeletons and witch hit the bot through the eat floor's bites). Only for a bot with no blade: in the kit the bites
   * are worth an arrow (the live kit's mixed 8 died once with no bite while a witch was near).
   */
  eatClearance(me: Vec3, nearest: number): number {
    if (this.hasBlade()) return nearest;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || !FLEE_RANGED.has(bareType(e.type))) continue;
      if (dist(entityFeet(e), me) <= FLEE_SCAN) return 0;
    }
    return nearest;
  }

  private idleBlocking = false;
  /**
   * the shield while nothing runs. Two of the live kit's mixed 8 deaths (round 2) were a bot at home at 1
   * health (the witch's poison stops there), no process running (guard in place does not chase an archer at 10, a flight does
   * not start at home for a threat farther than 6), shot by a skeleton for 10 s with the shield in the offhand and never
   * raised (the fight raises it, nothing else did). So with the reflex on, nothing running, nothing walking or fighting: when
   * an archer's shot is due or an arrow flies at the bot (ShieldController.threat), face it and raise the shield (sneak);
   * lower it once that is over. The shield blocked 8 of 8 arrows from a skeleton at 8 (pve-rules `strike`).
   */
  private potionStepping: { ticks: number; id: bigint } | undefined;
  private readonly potionsStepped = new Set<bigint>();
  private potionPos = new Map<bigint, Vec3>();
  /** Side steps from a witch's potion so far (the PvE status). */
  potionSteps = 0;
  /**
   * out from under a witch's potion. With the reflex killing the melee mobs where they stand, the bot stood
   * still while she threw: her poison (it takes the health down to 1) landed in 9 of 13 live-kit mixed 8 runs against 6 of 15
   * with the reflex off (round 2). A side step at each throw puts the potion 3.7 blocks off and halves it (measured). With
   * `mobReflex` on, on the ground, no walk and no process but guard (a guard fight is overridden for the step), a splash or
   * lingering potion within 12 (level) whose flight points at the bot gets a sprint at right angles to it, on safe cells only
   * (dodge.ts potionSideStep), for POTION_STEP_TICKS at most; it stops at once when a walk or another process starts.
   */
  private potionStep(): void {
    const loop = this.d.loop;
    // a fight's own steering and guard's approach walk run earlier in the tick (the combat skill's and the navigator's
    // handlers are older), so the step's command wins for its 12 ticks and they take over again after (the navigator
    // re-plans from where the body is); a walk of any other process keeps the keys (a user's goto is never pushed off)
    const keysFree = (): boolean => {
      const p = this.processes.active;
      return p ? p === this.guardProcess : !this.mover.nav.busy;
    };
    const on = this.settings.get('mobReflex') && !this.d.inactive() && loop.state.ready && this.health() > 0;
    if (this.potionStepping) {
      const s = this.potionStepping;
      if (!on || !keysFree() || --s.ticks <= 0 || !this.d.world.entities.has(s.id)) {
        this.potionStepping = undefined;
        if (keysFree()) loop.release();
      }
      return;
    }
    const me = loop.state.pos;
    // where each potion was last tick: its motion (the entity's own velocity is not kept up for a projectile)
    const last = this.potionPos;
    this.potionPos = new Map();
    for (const e of this.d.world.entities.values()) {
      const t = bareType(e.type);
      if (t === 'splash_potion' || t === 'lingering_potion') this.potionPos.set(e.runtimeId, { x: e.pos.x, y: e.pos.y, z: e.pos.z });
    }
    if (!on || !loop.state.onGround || !keysFree()) return;
    // no step while guard fights the witch: the step takes the keys from the approach for 12 ticks a throw and she
    // lives longer. Live kit, mixed 8, 20 runs a side: potions within 4 of the bot 43 of 48 with the reflex (and the step) on,
    // 20 of 52 off; the witch's damage 22.7 a run on, 15.0 off
    if (this.processes.active === this.guardProcess && this.guardProcess.fighting === 'witch') return;
    for (const e of this.d.world.entities.values()) {
      const t = bareType(e.type);
      if ((t !== 'splash_potion' && t !== 'lingering_potion') || this.potionsStepped.has(e.runtimeId)) continue;
      const prev = last.get(e.runtimeId);
      const vx = prev ? e.pos.x - prev.x : e.vel.x;
      const vz = prev ? e.pos.z - prev.z : e.vel.z;
      // level only: a thrown potion first flies up (in 3D it points at the bot only in its last ticks)
      const dx = me.x - e.pos.x;
      const dz = me.z - e.pos.z;
      const d = Math.hypot(dx, dz);
      const sp = Math.hypot(vx, vz);
      if (d > 12 || d < 1 || sp < 0.05 || (vx * dx + vz * dz) / (sp * d) <= POTION_AIM_COS) continue;
      const vel = { x: vx, y: 0, z: vz };
      this.potionsStepped.add(e.runtimeId);
      if (this.potionsStepped.size > 64) this.potionsStepped.clear();
      const melee = this.nearestOfKind(me, 6, (tt) => tt !== 'witch' && !DUEL_ARCHERS.has(tt));
      const step = potionSideStep({ me, potion: e.pos, vel, avoid: melee ? entityFeet(melee) : undefined, grid: targeting.gridOf(this.mover) });
      if (!step) continue;
      this.potionStepping = { ticks: POTION_STEP_TICKS, id: e.runtimeId };
      this.potionSteps++;
      this.d.metrics?.inc('pve.reflex.potionSteps');
      if (this.idleBlocking) this.idleBlocking = false;
      loop.setCommand({ yaw: step.yaw, pitch: 0, forward: 1, strafe: 0, sprint: true, jump: false, sneak: false });
      this.log.info(`reflex: side step from a potion (${d.toFixed(1)} away)`);
      return;
    }
  }

  /**
   * `backHome`, `healHome`: why a walk from `me` to `to` (home, the shelter) may not start now (backHomeBlock), or
   * undefined. `reach` (Track RF45, the idle walk home `jobHome`): a walker within FLEE_SCAN + 8 counts only when it can
   * come to the bot (walkerWay); on the Realm `idle after get, 13 blocks from home: not home yet: a hostile within 24`
   * held the walk for a zombie 23 off with no way to the bot.
   */
  homeWayBlock(me: Vec3, to: Vec3, o: { reach?: boolean } = {}): string | undefined {
    let melee = 0;
    let shooter = false;
    // Track RF58 (Realm check 54): with `reach` (the idle and the chores' walks home) CT1's rule (tasks/mend-threat.ts
    // choreThreat): an archer or a witch counts with a line on the bot, a walker whose probe never answered only near
    // and in sight. On the Realm `unload done 10 blocks from home: not home yet: a hostile within 24`, then `an archer or
    // a witch within 16`, while every hostile was in the caves under home (y 14 to 48)
    const seen = o.reach ? this.seesMe(me) : () => true;
    // Track RF59 (Realm check 55): walkers counted only while their probe has not answered (out of sight, not near): the
    // walk waits for the answer (HOME_WAY_PROBING, said by no line); on the Realm they were cave mobs under home
    let probing = 0;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const t = bareType(e.type);
      const d = dist(entityFeet(e), me);
      if (DUEL_ARCHERS.has(t) || t === 'witch') shooter ||= d <= FLEE_SCAN && seen(e);
      else if (d <= FLEE_SCAN + 8) {
        const w = o.reach ? this.walkerWay(e, me, d, seen) : 'yes';
        if (w === 'yes') melee++;
        else if (w === 'probing') probing++;
      }
    }
    const why = backHomeBlock({ melee, shooter, homeShot: this.shooterSeesHome(to, SHOOTER_HOME), wayShot: this.shooterOnWay(me, to, SHOOTER_WAY, true) });
    return why ?? (probing > 0 ? HOME_WAY_PROBING : undefined);
  }

  /**
   * Track RF45: a walking hostile `d` blocks off can come to the bot at `me`, by the home chores' tests (tasks/mend-threat.ts
   * choreThreat, Track RF42): it hit the bot lately, it flies, its way is not known (no probe; one asked about counts
   * until WAIT_MAX_MS, then only within PENDING_NEAR), or the guard's path probe (PathReach) found a way of at most
   * FLEE_SCAN + 8 blocks. A mob whose probe found no way (water it cannot leave, a wall, a pit) does not count.
   */
  private walkerWay(e: EntityInfo, me: Vec3, d: number, seen: (e: EntityInfo) => boolean = () => true): 'yes' | 'probing' | 'no' {
    if (this.mobs.hitUsWithin(e.runtimeId, targeting.HIT_MEMORY_MS) || isFlying(e.type)) return 'yes';
    const v = this.pathReach.lookup(e, me);
    if (v === 'none') return 'yes';
    if (v === 'pending') {
      const old = this.pathReach.peek(e.runtimeId);
      if (old) return old.ok ? 'yes' : 'no';
      // (Track RF58: no answer within WAIT_MAX_MS: near and in sight only, as choreThreat)
      if (d <= PENDING_NEAR && seen(e)) return 'yes';
      // (Track RF59: still waiting for the answer: the walk waits, no line; in sight it counts as before)
      return this.pathReach.waiting(e.runtimeId) < WAIT_MAX_MS ? (seen(e) ? 'yes' : 'probing') : 'no';
    }
    return v.ok && Math.max(d, v.blocks - MOVED) <= FLEE_SCAN + 8 ? 'yes' : 'no';
  }

  /** Track RF58: whether a mob has a line on the bot's eye standing at `me` (no grid: every mob does). */
  private seesMe(me: Vec3): (e: EntityInfo) => boolean {
    const grid = targeting.gridOf(this.mover);
    const eye = { x: me.x, y: me.y + 1.62, z: me.z };
    return (e) => !grid || targeting.lineOfSight(grid, eye, e);
  }

  /**
   * Track RF7: a live archer or witch within r of `p` (level) that could shoot a body standing there: in sight of its eye
   * (skills/combat/targeting.ts lineOfSight). One shut in a room of the house above or beside home (walls or a floor
   * between) holds no walk home: on the Realm two skeletons inside the building held one for 7.5 min.
   */
  shooterSeesHome(p: Vec3, r: number): boolean {
    const grid = targeting.gridOf(this.mover);
    const eye = { x: p.x + 0.5, y: p.y + 1.62, z: p.z + 0.5 };
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const t = bareType(e.type);
      if (!DUEL_ARCHERS.has(t) && t !== 'witch') continue;
      const f = entityFeet(e);
      if (Math.hypot(f.x - eye.x, f.z - eye.z) > r) continue;
      if (!grid || targeting.lineOfSight(grid, eye, e)) return true;
    }
    return false;
  }

  /**
   * Track RF7: a wait for a shooter at home or on the way (homeShooterWait) that lasts HOME_SHOT_WAIT_MS ends the walk
   * home's wait: true = give up now (the caller says so once and disarms). `since` (the armed rule) keeps when it began.
   */
  private homeShotCapped(why: string, since: { shotAt?: number }): boolean {
    if (!homeShooterWait(why)) {
      delete since.shotAt;
      return false;
    }
    const now = performance.now();
    since.shotAt ??= now;
    return now - since.shotAt >= HOME_SHOT_WAIT_MS;
  }

  /** `backHome`: armed by a flight on foot from near home (when the last one started), undefined when not. */
  backHomeArmed: { at: number; shotAt?: number } | undefined;
  /** The walk to a fight's drops runs (collectAfterFight; Track K12: the Mending watcher holds its piece meanwhile). */
  collecting = false;
  private backHomeTick = 0;
  private backHomeSaid: string | undefined;
  /** walks home started by `backHome` so far (the PvE status, the gauntlet). */
  backHomes = 0;

  /** `backHome`: a flight on foot starts at `me`: arm the way back when it starts near home with no blade carried. */
  noteFlightStart(me: Vec3): void {
    if (!this.rules.backHome || this.carriesBlade()) return;
    const home = this.d.home();
    if (!home) return;
    if (this.backHomeArmed || Math.hypot(home.x + 0.5 - me.x, home.z + 0.5 - me.z) <= BACK_HOME_ARM) this.backHomeArmed = { at: performance.now() };
  }

  /**
   * `backHome`: every BACK_HOME_EVERY ticks while armed: home reached, a death or a command disarm it; with
   * nothing running and backHomeBlock clear, the home return walks the bot back (a flight that pre-empts it arms again).
   */
  private backHomeStep(): void {
    if (++this.backHomeTick % BACK_HOME_EVERY !== 0) return;
    const armed = this.backHomeArmed;
    if (!armed) return;
    const home = this.d.home();
    if (!this.rules.backHome || !home || this.health() <= 0 || performance.now() - armed.at > BACK_HOME_MS || this.processes.userProcesses().length > 0) {
      if (this.rules.backHome && home && this.health() > 0) this.log.info(`flee: not home: ${this.processes.userProcesses().length > 0 ? 'a command runs' : `${BACK_HOME_MS / 60_000} min since the flight`}`);
      this.backHomeArmed = undefined;
      this.backHomeSaid = undefined;
      return;
    }
    if (this.d.inactive() || !this.d.loop.state.ready) return;
    // a flight, a fight, a job: looked at again once it ends (and the flight that armed it starts at home: not "home again")
    if (this.processes.active) return;
    const me = this.position();
    if (Math.hypot(home.x + 0.5 - me.x, home.z + 0.5 - me.z) <= BACK_HOME_AT) {
      this.backHomeArmed = undefined;
      this.backHomeSaid = undefined;
      return;
    }
    const wait = this.processes.find('home').length > 0 ? 'a walk home already queued' : this.flyHandover() ? 'the elytra flee' : this.d.night?.wantsShelter() ? 'the night shelter' : undefined;
    if (wait) {
      if (wait !== this.backHomeSaid) this.log.info(`flee: not home yet: ${wait}`);
      this.backHomeSaid = wait;
      return;
    }
    const why = this.homeWayBlock(me, home);
    if (why && this.homeShotCapped(why, armed)) {
      this.log.info(`flee: not home: ${why} for ${HOME_SHOT_WAIT_MS / 60_000} min; staying here (the guard or a player can clear it; !home go walks anyway)`);
      this.backHomeArmed = undefined;
      this.backHomeSaid = undefined;
      return;
    }
    if (why) {
      if (why !== this.backHomeSaid) this.log.info(`flee: not home yet: ${why}`);
      this.backHomeSaid = why;
      return;
    }
    this.backHomeArmed = undefined;
    this.backHomeSaid = undefined;
    this.backHomes++;
    this.d.metrics?.inc('pve.backHome');
    void this.returnHome('flee: nothing near', { timeoutTicks: 6000, ifIdle: true });
  }

  /** `jobHome`: armed by a job that started in the home area (its names), and when the last job ended (ms). */
  jobHomeArmed: { names: string[]; endedAt: number | undefined; shotAt?: number } | undefined;
  private jobHomeTick = 0;
  private jobHomeSaid: string | undefined;
  /** Track RF58: the jobs whose idle walk home is under way (jobHomeStep's returnHome, until it ends). */
  private jobHomeWalk: string[] | undefined;
  private readonly jobsSeen = new WeakSet<object>();

  /**
   * `jobHome`: a user process seen for the first time arms it when it is no placing command and the bot is in the home
   * area then (`far` from home, blocks, level); a placing command disarms it. Track RF48 (Realm check 44): seen when it
   * is added (ProcessManager.onAdded), where the body stands at its start: the 20-tick poll alone missed a job that
   * started and ended between two looks (an owner's `!unload` of 0.5 s at a chest at hand 22.5 off home, and the bot
   * stood there 5 min). The poll still sees one added while the bot was inactive.
   */
  private jobHomeSee(p: Process, far?: number): void {
    if (p.kind !== 'user' || this.jobsSeen.has(p)) return;
    const home = this.d.home();
    if (!this.rules.jobHome || !home || this.health() <= 0 || this.d.inactive() || !this.d.loop.state.ready) return;
    this.jobsSeen.add(p);
    if (PLACING_JOBS.has(p.name)) {
      this.jobHomeArmed = undefined;
      return;
    }
    if (far === undefined) {
      const me = this.position();
      far = Math.hypot(home.x + 0.5 - me.x, home.z + 0.5 - me.z);
    }
    // Track RF58 (Realm check 54): a job that cuts the idle walk home arms it again, wherever it starts (within
    // JOB_HOME_MAX, jobHomeStep's rule): on the Realm `!gather birch_log 8` cut the walk home 84 blocks out and the bot
    // stood where the gather ended for 133 s until the owner's `!home go`
    const cut = this.jobHomeWalk;
    if (far > this.guardRadius + CHASE_EXTRA && !cut) return;
    const names = this.jobHomeArmed?.names ?? cut ?? [];
    this.jobHomeArmed = { names: names.includes(p.name) ? names : [...names, p.name], endedAt: undefined };
  }

  /**
   * `jobHome` (Track RF5): every JOB_HOME_EVERY ticks. A user process not seen yet is seen (jobHomeSee). Once no user
   * process is left and nothing runs for JOB_HOME_IDLE_MS, a bot farther than JOB_HOME_AT from home walks home (the home
   * return) when the way is clear (backHomeBlock), the night shelter does not want it and no walk home is queued.
   */
  private jobHomeStep(): void {
    if (++this.jobHomeTick % JOB_HOME_EVERY !== 0) return;
    const home = this.d.home();
    if (!this.rules.jobHome || !home || this.health() <= 0) {
      this.jobHomeArmed = undefined;
      return;
    }
    if (this.d.inactive() || !this.d.loop.state.ready) return;
    const me = this.position();
    const far = Math.hypot(home.x + 0.5 - me.x, home.z + 0.5 - me.z);
    const users = this.processes.userProcesses();
    for (const p of users) this.jobHomeSee(p, far);
    const armed = this.jobHomeArmed;
    if (!armed) return;
    if (users.length > 0) {
      armed.endedAt = undefined;
      return;
    }
    const now = performance.now();
    armed.endedAt ??= now;
    if (far <= jobHomeAt(armed.names, this.settings.get('homeChestRadius'))) {
      this.jobHomeArmed = undefined;
      this.jobHomeSaid = undefined;
      return;
    }
    // a fight, a flight, a chore: looked at again once it ends
    if (this.processes.active || now - armed.endedAt < JOB_HOME_IDLE_MS) return;
    if (far > JOB_HOME_MAX) {
      this.log.info(`idle after ${armed.names.join(', ')}, ${plural(Math.round(far), 'block')} from home: staying here (more than ${JOB_HOME_MAX} to walk)`);
      this.jobHomeArmed = undefined;
      this.jobHomeSaid = undefined;
      return;
    }
    const wait = this.processes.find('home').length > 0 ? 'a walk home already queued' : this.flyHandover() ? 'the elytra flee' : this.d.night?.wantsShelter() ? 'the night shelter' : this.homeWayBlock(me, home, { reach: true });
    if (wait && this.homeShotCapped(wait, armed)) {
      this.log.info(`idle after ${armed.names.join(', ')}, ${plural(Math.round(far), 'block')} from home: staying here: ${wait} for ${HOME_SHOT_WAIT_MS / 60_000} min (the guard or a player can clear it; !home go walks anyway)`);
      this.jobHomeArmed = undefined;
      this.jobHomeSaid = undefined;
      return;
    }
    if (wait) {
      if (wait !== this.jobHomeSaid && wait !== HOME_WAY_PROBING) this.log.info(`idle after ${armed.names.join(', ')}, ${plural(Math.round(far), 'block')} from home: not home yet: ${wait}`);
      this.jobHomeSaid = wait;
      return;
    }
    this.jobHomeArmed = undefined;
    this.jobHomeSaid = undefined;
    this.d.metrics?.inc('pve.jobHome');
    const walk = (this.jobHomeWalk = [...armed.names]);
    void this.returnHome(`idle after ${armed.names.join(', ')}, ${plural(Math.round(far), 'block')} from home`, { timeoutTicks: 6000, ifIdle: true }).then(() => {
      if (this.jobHomeWalk === walk) this.jobHomeWalk = undefined;
    });
  }

  /** `milkCure`: a drink is under way, and the tick count (checked every CURE_EVERY ticks). */
  private curing = false;
  private cureTick = 0;
  /** milk drunk against the poison so far (the PvE status). */
  cures = 0;
  /**
   * `milkCure`: the witch's poison is 1 health every 25 ticks for up to 45 s and stops at 1, whatever the armour:
   * on the live kit's night `mixed-8` it was 17.4 of the 21.6 damage a run, and the health went under 6 in 10 of 15 runs, 7 of
   * them standing at home after the last fight with the poison still on (2026-11-16). A milk bucket clears every effect in
   * one drink (32 ticks). So with milk carried: drink once the poison would still take more than CURE_MIN_LOSS, no live
   * witch within CURE_WITCH_CLEAR (she throws poison at a bot that is not poisoned), every mob FLEE_EAT_CLEAR away (the eat
   * floor's rule: a drink slows the body like a bite), not in a fight or a flight. Without milk nothing happens.
   */
  wantsCure(me: Vec3): boolean {
    if (!this.rules.milkCure || this.health() <= 0) return false;
    const p = this.mobs.selfPoison;
    if (!p || performance.now() >= p.until) return false;
    if (this.health() - this.healthAfterPoisonAlways() <= CURE_MIN_LOSS) return false;
    if (!this.d.world.inventory.slots.slice(0, 36).some((it) => it?.name === CURE_ITEM && it.count > 0)) return false;
    if (this.nearestOfKind(me, CURE_WITCH_CLEAR, (t) => t === 'witch')) return false;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      if (dist(entityFeet(e), me) < FLEE_EAT_CLEAR) return false;
    }
    return true;
  }

  /** the health the poison will leave, counted whatever the `poison` rule (the cure's own reading). */
  private healthAfterPoisonAlways(): number {
    const h = this.health();
    return h - poisonLeft(this.mobs.selfPoison, performance.now(), h);
  }

  private cureStep(): void {
    if (this.curing || ++this.cureTick % CURE_EVERY !== 0) return;
    const kit = this.kit?.();
    // not in a fight (its strikes reselect the blade and the drink stops) nor in an elytra flight
    if (!kit?.drink || !this.d.loop.state.ready || this.d.inactive() || this.combat.busy || this.processes.active?.name === 'flight' || this.fleeFlight?.active() === true) return;
    const me = this.position();
    if (!this.wantsCure(me)) return;
    const h = this.health();
    const left = ((this.mobs.selfPoison?.until ?? 0) - performance.now()) / 1000;
    this.curing = true;
    this.log.info(`pve: drinking milk against the poison (${left.toFixed(0)} s left, health ${h.toFixed(1)}, ${this.healthAfterPoisonAlways().toFixed(1)} once it ends)`);
    void kit
      .drink(CURE_ITEM)
      .then((r) => {
        if (r.ok) {
          this.cures++;
          this.d.metrics?.inc('pve.cure');
          this.mobs.selfPoison = undefined; // the server's mob_effect remove follows; the cure is not drunk twice meanwhile
        }
        this.log.info(`pve: milk ${r.ok ? 'drunk: the poison is gone' : `not drunk (${r.reason ?? '?'})`}, health ${this.health().toFixed(1)}`);
      })
      .catch(() => undefined)
      .finally(() => {
        this.curing = false;
      });
  }

  private idleBlock(): void {
    if (this.potionStepping) return;
    const loop = this.d.loop;
    const idle = this.settings.get('mobReflex') && !this.d.inactive() && loop.state.ready && !this.processes.active && !this.mover.nav.busy && !this.combat.busy && this.health() > 0;
    const t = idle && this.combat.shield.equipped() ? this.combat.shield.threat(loop.state.pos) : undefined;
    if (t) {
      const me = loop.state.pos;
      loop.setCommand({ yaw: (Math.atan2(-(t.from.x - me.x), t.from.z - me.z) * 180) / Math.PI, pitch: 0, forward: 0, strafe: 0, sprint: false, jump: false, sneak: true });
      if (!this.idleBlocking) this.log.info(`shield: raised while idle (${t.why === 'arrow' ? 'an arrow coming' : `${t.e ? bareType(t.e.type) : 'an archer'}'s shot due`})`);
      this.idleBlocking = true;
    } else if (this.idleBlocking) {
      this.idleBlocking = false;
      loop.setCommand({ sneak: false });
    }
  }

  /**
   * hold the ground (holdGround): the reflex able, 1 to HOLD_MAX melee mobs within HOLD_RANGE, no creeper within
   * FLEE_CREEPER_RANGE and no archer or witch within FLEE_SCAN in sight, fewer than 2 melee hits in HOLD_HITS_MS.
   */
  /** The reflex is on and able: `mobReflex`, the bot active and in the world, not in a flight. */
  reflexOn(): boolean {
    return this.settings.get('mobReflex') && !this.d.inactive() && this.d.loop.state.ready && this.processes.active?.name !== 'flight';
  }

  holds(me: Vec3): boolean {
    if (!this.reflexOn()) return false;
    const grid = targeting.gridOf(this.mover);
    const eye = { x: me.x, y: me.y + 1.62, z: me.z };
    let melee = 0;
    let other = false;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const d = dist(entityFeet(e), me);
      if (bareType(e.type) === 'creeper') {
        if (d <= FLEE_CREEPER_RANGE) other = true;
      } else if (targeting.isMelee(e, this.mobs)) {
        if (d <= HOLD_RANGE) melee++;
      } else if (d <= FLEE_SCAN && (!grid || targeting.lineOfSight(grid, eye, e))) other = true;
    }
    const now = performance.now();
    const meleeHits = this.meleeHitTimes.filter((t) => now - t < HOLD_HITS_MS).length;
    return holdGround({ reflex: true, melee, other, meleeHits });
  }

  /** a sword or an axe in the hotbar. */
  hasBlade(): boolean {
    return this.d.world.inventory.slots.slice(0, 9).some((it) => !!it && it.count > 0 && bladeScore(it) > 0);
  }

  /**
   * A blade anywhere in the inventory, the hotbar or the main slots (`bareArcher`): the fight fetches a blade from the
   * main slots before its first strike, so a sword out of the hotbar is not "no blade". On the Realm
   * (2026-11-17, `!test mobs skeleton 5 bare`, the sword in a main slot, netherite worn) the hotbar-only check fled from
   * one skeleton at 20 health and cleared 0 of 5, where the same series cleared 5 of 5 before.
   */
  carriesBlade(): boolean {
    return this.d.world.inventory.slots.some((it) => !!it && it.count > 0 && bladeScore(it) > 0);
  }

  /** `witchCrowd`: when its line was last said (at most every 30 s). */
  private crowdSaidAt = -Infinity;

  /** the best blade's score in the hotbar (combat.ts bladeScore; 0 with none). */
  bestBlade(): number {
    let best = 0;
    for (const it of this.d.world.inventory.slots.slice(0, 9)) if (it && it.count > 0) best = Math.max(best, bladeScore(it));
    return best;
  }

  /**
   * the witch goes first (guard's rank, targeting.ts firstTarget). Measured on BDS (decision 0079): her harming potion is
   * 6 whatever the armour, her poison 1 every 25 ticks for 45 s, a throw every 61 ticks from 8 blocks (none from 12, held in
   * place), and the netherite sword kills her in 3 hits, 1.7 s from 5 blocks (sprint hits the same, critical hits 2.1 s). So
   * with a blade, at WITCH_ENGAGE_HEALTH or more (one potion on the way still leaves health), within WITCH_FIRST_RANGE, in
   * sight, and the way to her clear of other melee mobs (none within WITCH_WAY_CLEAR of the line beyond the bot's own reach).
   */
  firstTarget(e: EntityInfo, me: Vec3): boolean {
    // the archer at home is fought with the approach, also at low health (archerDuelTarget)
    if (DUEL_ARCHERS.has(bareType(e.type))) return this.rules.archerDuel && this.archerDuelTarget(me)?.runtimeId === e.runtimeId;
    if (bareType(e.type) !== 'witch' || this.mobs.get(e.runtimeId)?.dead || !this.hasBlade()) return false;
    const f = entityFeet(e);
    const d = dist(f, me);
    if (d > WITCH_FIRST_RANGE) return false;
    // `witchCrowd`: not with an archer shooting and one throw and one arrow from dead. In the stone kit's seal-5
    // deaths at home (2 of 4 on main, 2026-11-16) guard fought her at 7 to 10 health with two skeletons at 8 to 12 in sight;
    // her harming took it to 1 to 4 and the next arrow killed it
    // (a diamond or netherite sword kills her in 3 hits, under 2 s: on the live kit's mixed-8 the rule took the lowest
    // health's median from 5.3 to 1.4, 5 runs a side)
    if (this.rules.witchCrowd && this.health() <= WITCH_CROWD_HEALTH && this.bestBlade() < WITCH_CROWD_BLADE && this.shootersWithin(me, FLEE_SCAN, false) > 0) {
      if (performance.now() - this.crowdSaidAt > 30_000) {
        this.crowdSaidAt = performance.now();
        this.log.info(`guard: the witch is not first at health ${this.health().toFixed(1)} with an archer shooting (her harming and one arrow are the health)`);
      }
      return false;
    }
    // Within WITCH_CLOSE (her throw range) at any health: a run does not get out of her range before her next throw (she
    // follows; three round-2 mixed-8 deaths ran from her at 6 to 7 blocks and 3 to 7 health, her one hit from dead, and her
    // harming came from 9 to 11). Farther, at low health, only just after a throw: she cannot throw again for about 3 s
    if (d > WITCH_CLOSE && this.health() < WITCH_ENGAGE_HEALTH && !this.witchJustThrew(e.runtimeId)) return false;
    const grid = targeting.gridOf(this.mover);
    if (grid && !targeting.lineOfSight(grid, { x: me.x, y: me.y + 1.62, z: me.z }, e)) return false;
    const len = Math.hypot(f.x - me.x, f.z - me.z);
    if (len < 1e-3) return true;
    // with the reflex on, the melee mobs on the way are struck in passing, so the way need not be clear. With the
    // way rule the reflex kept the bot at home killing the ring while she threw at a still body: live mixed-8, 30 runs a side,
    // potions within 4 of the bot 54 of 62 on against 26 of 72 off, the witch's damage 20.5 against 14.9
    if (this.reflexOn()) return true;
    const ux = (f.x - me.x) / len;
    const uz = (f.z - me.z) / len;
    for (const o of this.d.world.entities.values()) {
      if (o.runtimeId === e.runtimeId || !this.isThreat(o) || !targeting.isMelee(o, this.mobs)) continue;
      const g = entityFeet(o);
      const rx = g.x - me.x;
      const rz = g.z - me.z;
      const along = rx * ux + rz * uz;
      if (along < 0 || along > len || Math.hypot(rx, rz) <= WITCH_WAY_OWN) continue;
      if (Math.abs(rx * uz - rz * ux) <= WITCH_WAY_CLEAR) return false;
    }
    return true;
  }

  /**
   * `witchRush`: guard's fight on `e` rushes her (FightOptions.rush): a witch it fights first (firstTarget), a
   * diamond or netherite sword in the hotbar (WITCH_CROWD_BLADE: three hits, under 2 s), the reflex on (it strikes the mobs
   * in reach while the fight does not re-pick them). On the live kit's night `mixed-8` (2026-11-16, 15 runs) the fight had
   * her from tick 0 to 14 and she threw first at tick 57 to 80, but she died at tick 195 to 430: the creeper in between
   * (60 to 135 ticks of hit and run), a re-pick to a spider in reach, and the shield raised for the skeleton (a sneak: the
   * body crept at 4 to 5 from her) let her throw, and her poison was 17.4 of the 21.6 damage a run.
   */
  witchRushes(e: EntityInfo, me: Vec3): boolean {
    if (!this.rules.witchRush || bareType(e.type) !== 'witch' || !this.reflexOn()) return false;
    if (this.bestBlade() < WITCH_CROWD_BLADE) return false;
    return this.firstTarget(e, me);
  }

  /**
   * `workGuard`: with guard off and a job at work (a user process not in WORK_GUARD_SKIP, no kill job, not
   * held by !pause), the shooter for guard's fight, if any. A witch the bot fights first (firstTarget: a blade, her range,
   * the health, a line on her; within FIRST_MAX_DY): with guard off the flee leaves her alone for that same rule, so
   * nobody fought her and she threw at the work (the witch scene: 26 to 29 damage, lowest 1, 0 fights). Else, at
   * WORK_ARCHER_HEALTH or more, the nearest archer within WORK_ARCHER_RANGE and MAX_DY with a line on the bot that aims
   * at it or hit it in the last 10 s, while it is the only archer there (WORK_ARCHERS_MAX). Mobs guard ignores stay
   * ignored, but for the held witch (heldWorkWitch): she is fought again WORK_WITCH_REFIGHT_MS after a fight on
   * her ended.
   */
  workThreat(me: Vec3): EntityInfo | undefined {
    if (!this.workGuardOn()) return undefined;
    const now = performance.now();
    const held = this.workWitch;
    const grid = targeting.gridOf(this.mover);
    const eye = { x: me.x, y: me.y + 1.62, z: me.z };
    let best: EntityInfo | undefined;
    let bs = Infinity;
    const archers = this.workArchers(me);
    for (const e of this.d.world.entities.values()) {
      const isHeld = held?.rid === e.runtimeId;
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      if (isHeld ? now - held.endedAt < WORK_WITCH_REFIGHT_MS : (this.ignore.get(e.runtimeId) ?? 0) > now) continue;
      const t = bareType(e.type);
      const f = entityFeet(e);
      const d = dist(f, me);
      let score: number;
      if (t === 'witch') {
        if (Math.abs(f.y - me.y) > targeting.FIRST_MAX_DY || !this.firstTarget(e, me)) continue;
        score = d - 500; // her first, as guard ranks her
      } else if (DUEL_ARCHERS.has(t)) {
        // Two archers or more: the fight on one left the other shooting (the archers scene: the same damage and lowest
        // health as with no fight, nothing mined, and a death once); the work and its flee rules go on as before.
        if (archers > WORK_ARCHERS_MAX || this.low() || this.health() < WORK_ARCHER_HEALTH) continue;
        if (d > WORK_ARCHER_RANGE || Math.abs(f.y - me.y) > targeting.MAX_DY) continue;
        const hitUs = this.mobs.hitUsWithin(e.runtimeId, 10_000);
        if (!hitUs && !this.mobs.targetsUs(e.runtimeId)) continue;
        if (grid && !targeting.lineOfSight(grid, eye, e)) continue;
        if (!targeting.reachability(grid, me, e)) continue;
        score = d - (hitUs ? 100 : 0);
      } else continue;
      if (score < bs) {
        bs = score;
        best = e;
      }
    }
    return best;
  }

  /** workGuard can act: guard off, the setting on, not paused, a blade, a job at work and no kill job. */
  workGuardOn(): boolean {
    if (this.guardOn || !this.settings.get('workGuard') || this.processes.paused || !this.hasBlade()) return false;
    const users = this.processes.userProcesses();
    return !users.some((p) => p.name === 'kill') && users.some((p) => !WORK_GUARD_SKIP.has(p.name));
  }

  /**
   * `workGuard`: the held witch (workWitch) while the hold goes on: she is alive, within WORK_WITCH_HOLD_RANGE
   * or aiming at the bot, the first fight on her ended under WORK_WITCH_HOLD_MS ago, and workGuard can act. Otherwise the
   * hold ends (with a line) and undefined. Guard stands the work still while she is held and not fought (GuardProcess).
   */
  heldWorkWitch(me: Vec3): EntityInfo | undefined {
    const h = this.workWitch;
    if (!h) return undefined;
    const end = (why: string): undefined => {
      this.log.info(`guard: the hold on witch #${h.rid} ends: ${why} (workGuard, ${h.fights} fight(s), ${((performance.now() - h.since) / 1000).toFixed(1)} s)`);
      this.workWitch = undefined;
      return undefined;
    };
    if (!this.workGuardOn()) return end('no work to hold');
    const e = this.d.world.entities.get(h.rid);
    if (!e || this.mobs.get(h.rid)?.dead) return end('dead or gone');
    if (performance.now() - h.since > WORK_WITCH_HOLD_MS) return end(`held ${WORK_WITCH_HOLD_MS / 1000} s`);
    const d = dist(entityFeet(e), me);
    if (d > WORK_WITCH_HOLD_RANGE && !this.mobs.targetsUs(h.rid)) return end(`${d.toFixed(1)} off and not aiming`);
    return e;
  }

  /** a fight for the work on witch `e` ended with `r`: killed ends the hold, anything else starts or keeps it. */
  workWitchFought(e: EntityInfo, r: FightResult): void {
    const now = performance.now();
    if (r.reason === 'killed' || this.mobs.get(e.runtimeId)?.dead) {
      this.workWitch = undefined;
      return;
    }
    const h = this.workWitch?.rid === e.runtimeId ? this.workWitch : { rid: e.runtimeId, since: now, endedAt: now, fights: 0, unreachable: 0 };
    h.endedAt = now;
    h.fights++;
    h.unreachable = r.reason === 'unreachable' ? h.unreachable + 1 : 0;
    if (h.unreachable >= WORK_WITCH_UNREACHABLE_MAX) {
      this.log.info(`guard: the fight for the work on witch #${e.runtimeId} ended unreachable ${h.unreachable} times in a row; no hold (workGuard, ${h.fights} fight(s))`);
      this.workWitch = undefined;
      return;
    }
    this.workWitch = h;
    this.log.info(`guard: the fight for the work on witch #${e.runtimeId} ended ${r.reason}; the work waits while she is within ${WORK_WITCH_HOLD_RANGE} (workGuard, fight ${h.fights})`);
  }

  /**
   * `workGuard`: the live archers within WORK_ARCHER_RANGE and MAX_DY of the bot, seen or not, aiming or not
   * (one in a hole the bot dug, or summoned a moment later, shoots as soon as the fight walks out).
   */
  workArchers(me: Vec3): number {
    let n = 0;
    for (const e of this.d.world.entities.values()) {
      if (!DUEL_ARCHERS.has(bareType(e.type)) || !this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const f = entityFeet(e);
      if (dist(f, me) <= WORK_ARCHER_RANGE && Math.abs(f.y - me.y) <= targeting.MAX_DY) n++;
    }
    return n;
  }

  /** targeting.ts pickThreat: while the probe of a witch to rush runs, guard starts no fight on a mob in reach. */
  firstWaits(e: EntityInfo, me: Vec3): boolean {
    return this.witchRushes(e, me);
  }

  /**
   * the archers and witches within DODGE_RANGE with a line on the bot (skills/combat/dodge.ts), when the
   * dodge is for this bot now: `mobDodge` on, no blade carried (hotbar or main slots), no melee mob within DODGE_MELEE. Empty otherwise.
   */
  dodgeShooters(me: Vec3): DodgeShooter[] {
    // (Track BW3: a blade anywhere carried is a blade: it is pulled to the hand, as bareArcher counts it; RC18 dodged with
    // a sword in a main slot)
    if (!this.settings.get('mobDodge') || this.carriesBlade() || this.meleeWithin(me, DODGE_MELEE)) return [];
    const grid = targeting.gridOf(this.mover);
    const eye = { x: me.x, y: me.y + 1.62, z: me.z };
    const out: DodgeShooter[] = [];
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const t = bareType(e.type);
      const kind = DUEL_ARCHERS.has(t) ? 'archer' : t === 'witch' ? 'witch' : undefined;
      if (!kind) continue;
      const f = entityFeet(e);
      if (dist(f, me) > DODGE_RANGE) continue;
      // (Track M16: one that hit the bot within DODGE_HIT_MS has a line, whatever the map says: on a hillside the ground
      // between hid a skeleton from the bot's eye while its arrows pushed the body off the slope's side, 4 runs of 5)
      if (grid && !targeting.lineOfSight(grid, eye, e) && !this.mobs.hitUsWithin(e.runtimeId, DODGE_HIT_MS)) continue;
      out.push({ pos: f, kind });
    }
    return out;
  }

  /**
   * Track M16: what a drop off a ledge may cost the dodge when no place on it is out of the line of fire (dodge.ts refuge):
   * the fall policy's own budget once no hostile is near (`afterBlock`: health and absorption above `fallMargin`) less its
   * reserve for a hostile near (`HOSTILE_FALL_RESERVE`: one more hit after the landing still leaves the margin), its
   * armour factor. None with long falls off. The cap `hostileFallHp` is not applied: the drop takes the body out of the
   * shooter's line, which staying cannot (on bds-gaunt, a cave mouth's plateau: a drop at 11 health with only the margin
   * kept landed at 5).
   */
  dodgeLeave(): LeaveBudget | undefined {
    const p = (this.mover.nav as { fallPolicy?: () => FallPolicy | undefined }).fallPolicy?.();
    if (!p) return undefined;
    const hp = (p.afterBlock ?? p.hpBudget) - HOSTILE_FALL_RESERVE;
    return hp > 0 ? { hp, factor: p.factor } : undefined;
  }

  /** when each witch last threw (performance.now ms), from the splash potions seen next to her. */
  private readonly witchThrow = new Map<bigint, number>();
  private readonly potionsSeen = new Set<bigint>();
  private noteWitchThrows(): void {
    let potions = 0;
    for (const p of this.d.world.entities.values()) {
      const t = bareType(p.type);
      if (t !== 'splash_potion' && t !== 'lingering_potion') continue;
      potions++;
      if (this.potionsSeen.has(p.runtimeId)) continue;
      this.potionsSeen.add(p.runtimeId);
      // a new potion: the witch within WITCH_THROW_NEAR of it threw it
      for (const w of this.d.world.entities.values()) {
        if (bareType(w.type) !== 'witch') continue;
        const f = entityFeet(w);
        if (Math.hypot(f.x - p.pos.x, f.y + 1.5 - p.pos.y, f.z - p.pos.z) <= WITCH_THROW_NEAR) this.witchThrow.set(w.runtimeId, performance.now());
      }
    }
    if (potions === 0 && this.potionsSeen.size > 0) this.potionsSeen.clear();
    if (this.witchThrow.size > 16) this.witchThrow.clear();
    if (++this.shooterTick % 10 === 0) this.noteShooters();
  }

  /**
   * `shooterWay`: the archers and witches the server stopped sending while they stood SHOOTER_LOST_FAR or more
   * from the bot (out of the range it sends entities in, not killed: a kill is near), kept SHOOTER_MEMORY_MS at their last
   * place. In a stone-kit `seal-5` death the bot waited 53 blocks out at 1 health, then walked home into a skeleton it had
   * no entity for (2026-11-16).
   */
  private readonly shooterSeen = new Map<bigint, { pos: Vec3; at: number; dist: number }>();
  private shooterTick = 0;
  private noteShooters(): void {
    const now = performance.now();
    const me = this.position();
    for (const e of this.d.world.entities.values()) {
      const t = bareType(e.type);
      if (!DUEL_ARCHERS.has(t) && t !== 'witch') continue;
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) {
        this.shooterSeen.delete(e.runtimeId);
        continue;
      }
      const f = entityFeet(e);
      this.shooterSeen.set(e.runtimeId, { pos: { ...f }, at: now, dist: dist(f, me) });
    }
    for (const [id, r] of this.shooterSeen) {
      if (this.d.world.entities.has(id)) continue;
      if (r.dist < SHOOTER_LOST_FAR || now - r.at > SHOOTER_MEMORY_MS) this.shooterSeen.delete(id);
    }
  }

  /** where the archers and witches out of the server's range were last (shooterSeen). */
  rememberedShooters(): Vec3[] {
    const out: Vec3[] = [];
    const now = performance.now();
    for (const [id, r] of this.shooterSeen) if (!this.d.world.entities.has(id) && now - r.at <= SHOOTER_MEMORY_MS) out.push(r.pos);
    return out;
  }

  /** this witch threw within WITCH_WINDOW_MS (her next throw is 61 ticks after the last). */
  witchJustThrew(id: bigint): boolean {
    const at = this.witchThrow.get(id);
    return at !== undefined && performance.now() - at <= WITCH_WINDOW_MS;
  }

  /** an arrow or a splash potion in the air towards the bot (within 16, coming at it). */
  shotInFlight(me: Vec3): { any: boolean; ids: bigint[] } {
    const ids: bigint[] = [];
    let any = false;
    for (const e of this.d.world.entities.values()) {
      const t = bareType(e.type);
      if (t !== 'arrow' && t !== 'splash_potion' && t !== 'lingering_potion' && t !== 'thrown_trident') continue;
      const dx = me.x - e.pos.x;
      const dy = me.y + 1 - e.pos.y;
      const dz = me.z - e.pos.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > 16) continue;
      ids.push(e.runtimeId);
      const v = e.vel;
      const sp = Math.hypot(v.x, v.y, v.z);
      if (sp > 0.2 && (v.x * dx + v.y * dy + v.z * dz) / (sp * Math.max(d, 1e-3)) > 0.5) any = true;
    }
    return { any, ids };
  }

  /** the nearest threat within r whose bare type passes `kind`. */
  nearestOfKind(me: Vec3, r: number, kind: (type: string) => boolean): EntityInfo | undefined {
    let best: EntityInfo | undefined;
    let bd = r;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || !kind(bareType(e.type))) continue;
      const d = dist(entityFeet(e), me);
      if (d <= bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  /** A live creeper within FLEE_CREEPER_RANGE. */
  creeperNear(_me: Vec3): EntityInfo | undefined {
    for (const e of this.d.world.entities.values()) {
      if (bareType(e.type) !== 'creeper' || this.mobs.get(e.runtimeId)?.dead) continue;
      if (targeting.wantsFlee(this, e)) return e; // the creeper rule (within 8, health below 10): one rule for both sides
    }
    return undefined;
  }

  /**
   * `creeperReach`: the strike a reflex would make now (the blade strike's blade, else the held item: combat.ts
   * strikeDamage) is too weak to keep this creeper off (creeperStrikesEnough).
   */
  creeperStrikeWeak(e: EntityInfo): boolean {
    return !creeperStrikesEnough(this.mobs.get(e.runtimeId)?.health, strikeDamage(this.combat.strikeItem(this.rules.bladeStrike)));
  }

  /** the creeper a back-off runs from (it holds until that creeper is FLEE_CREEPER_RANGE away or gone). */
  private creeperBackingFrom: bigint | undefined;

  /**
   * `creeperReach`: with guard off, the creeper to back off from now, if any: one within CREEPER_BLAST_REACH
   * whose fuse has burned CREEPER_LIT_BACKOFF ticks, or one within CREEPER_BACKOFF_RANGE while the strike is too weak.
   * Once backing off, until that creeper is FLEE_CREEPER_RANGE away (its fuse goes out at about 7) or gone. Not while
   * walled in (a night or smelt shell, a seal: running would dig out).
   */
  creeperBackOff(me: Vec3): EntityInfo | undefined {
    if (!this.rules.creeperReach || this.guardOn) {
      this.creeperBackingFrom = undefined;
      return undefined;
    }
    const alive = (e: EntityInfo | undefined): e is EntityInfo => e !== undefined && bareType(e.type) === 'creeper' && !this.mobs.get(e.runtimeId)?.dead;
    let best: EntityInfo | undefined;
    const from = this.creeperBackingFrom === undefined ? undefined : this.d.world.entities.get(this.creeperBackingFrom);
    if (alive(from) && dist(entityFeet(from), me) <= FLEE_CREEPER_RANGE) best = from;
    else {
      let bd = Infinity;
      for (const e of this.d.world.entities.values()) {
        if (!alive(e)) continue;
        const d = dist(entityFeet(e), me);
        if (d >= bd) continue;
        const lit = d <= CREEPER_BLAST_REACH && this.mobs.ticksLit(e.runtimeId) >= CREEPER_LIT_BACKOFF;
        const weak = d <= CREEPER_BACKOFF_RANGE && this.creeperStrikeWeak(e);
        if (!lit && !weak) continue;
        bd = d;
        best = e;
      }
    }
    // walled in: every cell round the feet and the head is solid; nothing walks up to the body
    if (best && walledIn(me, targeting.gridOf(this.mover))) best = undefined;
    this.creeperBackingFrom = best?.runtimeId;
    return best;
  }

  /**
   * Why the bot must flee now, if it must: `low` (health below fleeHealth with a hostile within 16) or
   * `creeper` (a creeper within 6 and health below 10, whatever fleeHealth says). At the shelter /
   * home a flight starts only when the threat is within 6 (inside, guard defends in place).
   */
  fleeReason(me: Vec3): FleeReason | undefined {
    const h = this.health();
    if (h <= 0) return undefined;
    let out: FleeReason | undefined;
    if (h < FLEE_CREEPER_HEALTH) {
      const cr = this.creeperNear(me);
      if (cr) out = { why: 'creeper', threat: cr };
    }
    // `creeperReach`: guard off, a creeper whose fuse burns on or that the strike in hand does not keep off: back off at any health
    if (!out) {
      const cr = this.creeperBackOff(me);
      if (cr) out = { why: 'creeper', threat: cr };
    }
    out ??= ((t) => (t ? { why: 'low' as const, threat: t, cause: 'crowd' as const } : undefined))(targeting.crowdThreat(this, me)); // crowd rule (3+ melee within 4, health < 12), like a creeper
    // up to HOLD_MAX melee mobs the reflex keeps out: stand and strike, do not run with the back turned
    if (out?.why === 'low' && this.holds(me)) out = undefined;
    // a witch the bot fights first (firstTarget) is not run from at low health (she follows and throws)
    const witchFirst = !out && this.hasBlade() ? this.nearestOfKind(me, WITCH_FIRST_RANGE, (t) => t === 'witch') : undefined;
    if (witchFirst && this.firstTarget(witchFirst, me)) return undefined;
    // (`volley`: also at fleeHealth or over when one round of the shooters in sight is the health)
    if (!out && (this.low() || this.volleyLow(me)) && !this.canDuel(me) && !this.holds(me)) {
      const t = this.nearestHostile(me, FLEE_SCAN);
      if (t) out = { why: 'low', threat: t };
    }
    // `bareArcher`: no blade and an archer with a line on the bot: the flight on foot at any health. At
    // FLY_SHOOTER_HEALTH or over it stays on foot (`foot`): the elytra flee's rule for shooters starts below it
    // and is not moved up (a takeoff costs rockets the Realm has to craft); below it the floors choose as before
    // (`craftBlade`: not while a blade is crafted for it, or is about to be)
    if (!out && !(this.rules.craftBlade && (this.bladeProcess.busy() || this.bladeProcess.wants()))) {
      const a = this.bareArcher(me);
      if (a) out = h >= FLY_SHOOTER_HEALTH ? { why: 'low', threat: a, foot: true } : { why: 'low', threat: a };
    }
    // a witch's harming potion is 6 at once on top of its poison: below WITCH_FLEE_HEALTH a bot with no blade
    // runs from a witch within FLEE_SCAN (the bare gauntlet's witch killed the bot from 8 health through one flight; with
    // a sword the fight is better: the live kit's mixed 8 died once running from it through the crowd, decision 0079)
    if (!out && h < WITCH_FLEE_HEALTH && !this.hasBlade()) {
      const w = this.nearestOfKind(me, FLEE_SCAN, (t) => t === 'witch');
      if (w) out = { why: 'low', threat: w, cause: 'witch' };
    }
    // (`shooterHome`: not from an archer with a line on the bot: it shoots at home too. Not for a witch: she walks
    // after a bot that runs, and guard at home kills her)
    if (out && this.atFleeDest(me) && dist(entityFeet(out.threat), me) > 6 && !(this.rules.shooterHome && this.shootersWithin(me, FLEE_SCAN, false) > 0)) out = undefined;
    // with the elytra flee able and no blade, an archer or a witch with a line on the bot is fled from the air
    // below FLY_SHOOTER_HEALTH: a fist does not reach them, a run in the open stays in their range, and the takeoff takes
    // up to a second, which at fleeHealth is one arrow too late with two of them shooting (also at home: they shoot there too)
    if (!out && h < FLY_SHOOTER_HEALTH && !this.hasBlade() && this.settings.get('fleeFly') && this.fleeFlight?.ready() === true && this.shootersWithin(me, FLEE_SCAN) >= 1) {
      const n = this.nearestOfKind(me, FLEE_SCAN, (t) => DUEL_ARCHERS.has(t) || t === 'witch');
      if (n) out = { why: 'low', threat: n, cause: 'shooters' };
    }
    // no blade and an archer or a witch with a line on the bot: the dodge (also at home: they shoot there too). Track
    // BW2: not from a lone archer the bow takes on (bowTakesArcher, as bareArcher)
    if (!out && !this.bowTakesArcher(me)) {
      const s = this.dodgeShooters(me);
      if (s.length) {
        const n = this.nearestOfKind(me, DODGE_RANGE, (t) => DUEL_ARCHERS.has(t) || t === 'witch');
        if (n) out = { why: 'low', threat: n, cause: 'dodge' };
      }
    }
    return out;
  }

  /**
   * One melee mob alone and the health for 3 more of its hits (the last hit taken, else 3; within the
   * last minute): fight it instead of running. A zombie chases as fast as the bot runs (measured: a
   * 60 s flight over 260 blocks with a zombie on its heels the whole way), so running from one only
   * trades hits for distance; running is for crowds, archers at low health, creepers.
   */
  canDuel(me: Vec3): boolean {
    if (!this.guardOn) return false; // nobody fights it
    if (this.archerDuelTarget(me)) return true; // at home the archer is closed in on whatever the health
    const now = performance.now();
    let lost = 0;
    for (const h of this.recentHits) if (now - h.at < 6000) lost += h.damage;
    let n = 0;
    let ranged = false;
    let archers = 0;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || dist(entityFeet(e), me) > FLEE_SCAN) continue;
      n++;
      const t = bareType(e.type);
      if (DUEL_ARCHERS.has(t)) archers++;
      else if (FLEE_RANGED.has(t) || t === 'creeper') ranged = true;
      if ((this.ignore.get(e.runtimeId) ?? 0) > now) return false; // guard will not pick it
    }
    // a lone archer is closed in on only with a blade (a fist needs about 20 hits; bare, every such duel
    // in the gauntlet died: the dodge or the flight instead)
    const archer = archers > 0 && archers === n && this.hasBlade();
    if (archers > 0 && !archer) ranged = true;
    if (ranged || n === 0 || n > (archer ? DUEL_ARCHERS_MAX : 1)) return false;
    // losing: 4 or more health in the last 6 s (the fight is not going our way, or not happening). archers
    // alone (up to two) are closed in on to 8 in 6 s (an arrow is 3 to 5; running in the open keeps the bot in their
    // range: the bare gauntlet's lone skeleton killed the bot through two flights, decision 0079)
    if (lost >= (archer ? DUEL_ARCHER_LOST : 4)) return false;
    const hit = this.lastHit && performance.now() - this.lastHit.at < 60_000 ? this.lastHit.damage : 3;
    return this.healthAfterPoison() > (archer ? 2 : 3) * Math.max(hit, 1); // what the poison will leave
  }

  /**
   * The nearest mob of `type` within KILL_SEARCH. Track RF30: an animal in a pen only with `o.pens` (and while its pen
   * keeps PEN_KEEP adults of its kind: `killPen`); the ones left for the pen rule are counted in `o.skipped`.
   */
  nearestOfType(type: string, o: { pens?: boolean; skipped?: { penned: number; keep: number } } = {}): EntityInfo | undefined {
    const me = this.d.loop.state.pos;
    let best: EntityInfo | undefined;
    let bd = Infinity;
    const now = performance.now();
    for (const e of this.d.world.entities.values()) {
      if (isPlayerEntity(e) || classify(e.type) === 'item' || !typeMatches(e.type, type)) continue;
      if ((this.ignore.get(e.runtimeId) ?? 0) > now || this.mobs.get(e.runtimeId)?.dead) continue;
      const d = dist(entityFeet(e), me);
      if (d > KILL_SEARCH) continue;
      const pen = this.killPen?.(e, o.pens === true);
      if (pen) {
        if (o.skipped) o.skipped[pen]++;
        continue;
      }
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  /** count a floor taken (metrics `pve.floor.<name>`). */
  floorUsed(f: Floor): void {
    this.floors[f] = (this.floors[f] ?? 0) + 1;
    this.d.metrics?.inc(`pve.floor.${f}`);
  }

  /** a melee threat within `r` (feet, 3D). */
  /**
   * the health at most FLOOR_CRITICAL with a melee mob within FLOOR_CRITICAL_RANGE, or at most FLOOR_CRITICAL_HIT
   * with a hit taken in the last 3 s (an archer that keeps hitting a body that runs in the open): running is not working.
   */
  critical(me: Vec3): boolean {
    const h = this.health();
    const now = performance.now();
    const hit = this.recentHits.some((x) => now - x.at < 3000);
    // under SEAL_CROWD shooters or more the shell has to go up while there is health to build it (9
    // blocks take about 2 s; round 2's seal-5 cell sealed at 7, 3 and 2 health and two of them died building it). Only
    // where the shell can go up (sealIn on), so the defaults (run) do not change.
    if (h <= FLOOR_CRITICAL_CROWD && hit && this.shootersWithin(me, 16) >= SEAL_CROWD && this.canSeal()) return true;
    if (this.shellFirst(me, hit)) return true; // Tracks M12, M13: walling in before a run has failed
    if (h > FLOOR_CRITICAL_HIT) return false;
    if (hit) return true; // still being hit at 8: two arrows from death, a dig-in takes about 3 s
    return h <= FLOOR_CRITICAL && this.meleeWithin(me, FLOOR_CRITICAL_RANGE);
  }

  /** a hit taken within the last `ms`. */
  hitWithin(ms: number): boolean {
    const now = performance.now();
    return this.recentHits.some((x) => now - x.at < ms);
  }

  /**
   * Track M13 (decision 0079 addendum): the cases where the shell is the best move before a run has failed, with the
   * shell possible where the body stands (sealIn on), in plain words; undefined: none.
   *   - no blade, an archer or a witch in sight within FLEE_SCAN and a hit in the last 3 s: at night at any health
   *     (Track M12, the bare night: a fist does not end what shoots it, a witch follows a run and throws across it, and
   *     the run meets the night's other mobs), by day below FLY_SHOOTER_HEALTH (where the elytra flee takes shooters on
   *     too: a run on foot is not enough there);
   *   - no sprint left (food SPRINT_LOST_FOOD or under) below fleeHealth with a melee mob within DODGE_MELEE: the mobs
   *     keep up with a run at a walk (decision 0079 decision 17: 3 zombies kept 2 to 3 blocks behind a bot at food 6).
   * Any time of day, with or without a blade; the other critical cases (a hit at 8 or under, a melee mob at 4 or under,
   * three shooters at 14) and a failed run ask for the shell as before.
   */
  shellFirst(me: Vec3, hit: boolean): string | undefined {
    if (!this.settings.get('sealIn')) return undefined;
    const h = this.health();
    let why: string | undefined;
    if (hit && !this.hasBlade() && this.shootersWithin(me, FLEE_SCAN) > 0) {
      const tod = this.timeOfDay();
      const night = tod !== undefined && isNight(tod);
      if (night || h < FLY_SHOOTER_HEALTH) why = night ? 'shot at night with no sword' : 'shot with no sword';
    }
    if (!why && this.food() <= SPRINT_LOST_FOOD && this.low() && this.meleeWithin(me, DODGE_MELEE)) why = 'too hungry to outrun them';
    return why !== undefined && this.canSeal() ? why : undefined;
  }

  /**
   * Track M13: the hostiles that keep a shell shut (SHELL_WATCH), nearest first: within SHELL_WATCH level of the feet
   * and SHELL_WATCH_DY up or down; what hurts from afar (archers, witches, blazes: RANGED_TYPES) and whatever targets
   * the bot within SHELL_WATCH_SHOOTER.
   */
  shellWatch(me: Vec3): { e: EntityInfo; d: number }[] {
    const out: { e: EntityInfo; d: number }[] = [];
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e)) continue;
      const f = entityFeet(e);
      if (Math.abs(f.y - me.y) > SHELL_WATCH_DY) continue;
      const d = Math.hypot(f.x - me.x, f.z - me.z);
      const t = bareType(e.type);
      const far = RANGED_TYPES.has(t) || this.mobs.targetsUs(e.runtimeId);
      if (d <= (far ? SHELL_WATCH_SHOOTER : SHELL_WATCH)) out.push({ e, d });
    }
    return out.sort((a, b) => a.d - b.d);
  }

  /**
   * Track M13: why the shell goes up now, in plain words for the walled-in line (shellFirst's case, else the critical
   * case that holds, else the run that failed).
   */
  shellWhy(me: Vec3): string {
    const hit = this.hitWithin(3000);
    const first = this.shellFirst(me, hit);
    if (first) return first;
    const h = this.health();
    if (hit && h <= FLOOR_CRITICAL_CROWD && this.shootersWithin(me, 16) >= SEAL_CROWD) return 'shot at by too many';
    if (hit && h <= FLOOR_CRITICAL_HIT) return 'still being hit at low health';
    if (h <= FLOOR_CRITICAL && this.meleeWithin(me, FLOOR_CRITICAL_RANGE)) return 'a mob on me at low health';
    return 'could not get away';
  }

  /**
   * Track M13: the shell's blocks picked up after its take-down, within SHELL_PICKUP_R. Only the shell's own kinds: no
   * junk comes with them, so this is no collect after a fight (collectAfterFight).
   */
  collectShell(): Promise<unknown> {
    return this.mover.collect(SHELL_PICKUP_R, SHELL_PICKUP_TICKS, { filter: (it) => SEAL_BLOCKS.includes(it.name.replace(/^minecraft:/, '')) });
  }

  /** Track M13: a player (not the bot) within r (level) of `me`. */
  playerNear(me: Vec3, r: number): boolean {
    const self = this.d.world.self.runtimeId;
    for (const e of this.d.world.entities.values()) {
      if (e.runtimeId === self || !isPlayerEntity(e)) continue;
      const f = entityFeet(e);
      if (Math.hypot(f.x - me.x, f.z - me.z) <= r && Math.abs(f.y - me.y) <= SHELL_WATCH_DY) return true;
    }
    return false;
  }

  /** Track M13: the health to carry on at once the threat is gone (the flight's recovery mark, fleeHealth + FLEE_RECOVER). */
  carryOnHealth(): number {
    return regenMark(this.fleeHealth + FLEE_RECOVER);
  }

  /**
   * Track M13: the health comes back by waiting: the food at 18 or more (regeneration), or something to eat. Track M15
   * (W5): in the shell the food kept for the way home (SHELL_KEEP_FOOD) is not eaten there: it does not count.
   */
  canHeal(): boolean {
    if (this.food() >= 18) return true;
    if (!this.hasFood()) return false;
    let n = 0;
    for (const s of this.d.world.inventory.slots.slice(0, 36)) if (s && s.count > 0 && foodInfo(s.name) && !foodInfo(s.name)!.bad) n += s.count;
    return n > SHELL_KEEP_FOOD || n === 0; // (only bad food: hasFood said it is eaten now)
  }

  /**
   * `shooterHome`: a live archer or witch within r of `p` (level), seen or not. In 17 of 26 deaths of the stone
   * kit's `seal-5` the flight on foot had a leg home in its last 10 s, at 1 to 6 health: home was "clear" by the angle rule
   * (no threat nearer than home in its direction) while the skeletons stood 12 to 15 from it, beside it or beyond it.
   */
  shooterNear(p: Vec3, r: number): boolean {
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const t = bareType(e.type);
      if (!DUEL_ARCHERS.has(t) && t !== 'witch') continue;
      const f = entityFeet(e);
      if (Math.hypot(f.x - (p.x + 0.5), f.z - (p.z + 0.5)) <= r) return true;
    }
    return false;
  }

  /**
   * `shooterWay`: a live archer or witch within r (level) of the way from `me` to the block `to`, seen or not.
   * In the stone kit's night `mixed-8` and `seal-5` deaths the bot stood at 1 to 2 health 30 to 50 blocks out, poisoned,
   * with nothing within 16; the danger was over, so home counted as clear, and each leg home walked back into the
   * skeleton that had followed it out (seen again at 11 to 15, the next arrow the last).
   */
  shooterOnWay(me: Vec3, to: Vec3, r: number, sight = false): boolean {
    const b = { x: to.x + 0.5, z: to.z + 0.5 };
    // behind the bot (away from home): the way home runs from it, not past it
    const onWay = (f: Vec3): boolean => (f.x - me.x) * (b.x - me.x) + (f.z - me.z) * (b.z - me.z) >= 0 && segmentDistance(f, me, b) <= r;
    // Track RF7 (`sight`, the walks home): a live one counts only when it sees the way at its nearest point (a skeleton shut
    // in a room of the house beside the way shoots nobody on it)
    const grid = sight ? targeting.gridOf(this.mover) : undefined;
    const seesWay = (e: EntityInfo, f: Vec3): boolean => {
      if (!grid) return true;
      const dx = b.x - me.x;
      const dz = b.z - me.z;
      const len = dx * dx + dz * dz;
      const t = len > 0 ? Math.max(0, Math.min(1, ((f.x - me.x) * dx + (f.z - me.z) * dz) / len)) : 0;
      return targeting.lineOfSight(grid, { x: me.x + t * dx, y: me.y + t * (to.y - me.y) + 1.62, z: me.z + t * dz }, e);
    };
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const t = bareType(e.type);
      if (!DUEL_ARCHERS.has(t) && t !== 'witch') continue;
      const f = entityFeet(e);
      if (onWay(f) && seesWay(e, f)) return true;
    }
    return this.rememberedShooters().some(onWay); // and the ones out of the server's range
  }

  /**
   * `poisonBite`: the flight on foot holds its bites. On the gauntlet a bot with no blade fled a witch at 1 to 2
   * health, poisoned, with her walking after it at 13 to 16; each bite slowed the body (an item in use) and she came to 10 to
   * 12 and threw (both witch deaths of `none` witch-2, 2026-11-16: `eating` in the last 3 s before the harming).
   */
  biteHeld(me: Vec3): boolean {
    if (!this.rules.poisonBite || this.food() <= FOOD_SPRINT_EAT) return false;
    const p = this.mobs.selfPoison;
    if (!p || performance.now() >= p.until) return false;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const t = bareType(e.type);
      if (!DUEL_ARCHERS.has(t) && t !== 'witch') continue;
      if (dist(entityFeet(e), me) <= FLEE_SCAN + 8) return true;
    }
    return false;
  }

  /**
   * `followHome`: home lies ahead of the bot: at least one archer or witch known (seen or not, the remembered
   * ones too), every one of them FOLLOW_HOME_LEAD farther from home than the bot, and none within SHOOTER_WAY of the way.
   */
  homeAhead(me: Vec3, home: Vec3): boolean {
    const hc = { x: home.x + 0.5, z: home.z + 0.5 };
    const mine = Math.hypot(me.x - hc.x, me.z - hc.z);
    const all: Vec3[] = [...this.rememberedShooters()];
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const t = bareType(e.type);
      if (DUEL_ARCHERS.has(t) || t === 'witch') all.push(entityFeet(e));
    }
    if (all.length === 0) return false;
    if (all.some((f) => Math.hypot(f.x - hc.x, f.z - hc.z) < mine + FOLLOW_HOME_LEAD)) return false;
    return !this.shooterOnWay(me, home, SHOOTER_WAY);
  }

  /** archers and witches within r (feet) with a line on the bot (`witches` false, archers only). */
  /** `mobBow`: the live hostiles within `r` (level distance from the feet), with a line or not. */
  hostilesWithin(me: Vec3, r: number): number {
    let n = 0;
    for (const e of this.d.world.entities.values()) if (this.isThreat(e) && !this.mobs.get(e.runtimeId)?.dead && dist(entityFeet(e), me) <= r) n++;
    return n;
  }

  shootersWithin(me: Vec3, r: number, witches = true): number {
    const grid = targeting.gridOf(this.mover);
    const eye = { x: me.x, y: me.y + 1.62, z: me.z };
    let n = 0;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const t = bareType(e.type);
      if (!DUEL_ARCHERS.has(t) && !(witches && t === 'witch')) continue;
      if (dist(entityFeet(e), me) > r || (grid && !targeting.lineOfSight(grid, eye, e))) continue;
      n++;
    }
    return n;
  }

  /**
   * `volley`: the shooters in sight and one round of their damage: archers within FLEE_SCAN and witches within
   * VOLLEY_WITCH_RANGE with a line on the bot, each at its own last hit on the bot (else the last hit of its type, else
   * VOLLEY_ARROW or VOLLEY_HARMING).
   */
  volleyNow(me: Vec3): { shooters: number; damage: number } {
    const grid = targeting.gridOf(this.mover);
    const eye = { x: me.x, y: me.y + 1.62, z: me.z };
    const shots: { kind: 'archer' | 'witch'; last?: number }[] = [];
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead) continue;
      const t = bareType(e.type);
      const kind = DUEL_ARCHERS.has(t) ? 'archer' : t === 'witch' ? 'witch' : undefined;
      if (!kind) continue;
      if (dist(entityFeet(e), me) > (kind === 'witch' ? VOLLEY_WITCH_RANGE : FLEE_SCAN) || (grid && !targeting.lineOfSight(grid, eye, e))) continue;
      // a drop is blamed on a guess (the hit guess): a creeper's blast or two hits in one health packet beside a skeleton
      // would make one shot of 9 or 20 (a health set by command did, in pve-m6), so a last hit counts at most VOLLEY_SHOT_MAX
      const seen = this.lastDamageBy.get(e.runtimeId) ?? this.lastDamageByType.get(t);
      const last = seen === undefined ? undefined : Math.min(seen, VOLLEY_SHOT_MAX);
      shots.push(last !== undefined ? { kind, last } : { kind });
    }
    return { shooters: shots.length, damage: volleyRound(shots, this.armourPoints()) };
  }

  /** the armour points the bot wears (0 to 20; the armour window, skills/survival/armour.ts armourScore). */
  armourPoints(): number {
    const worn = this.d.world.inventory.window(WINDOW_ARMOR)?.slots ?? [];
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const s = worn[i];
      if (s && s.count > 0) n += Math.floor(armourScore(s.name) / 10);
    }
    return n;
  }

  /**
   * `volley`: at fleeHealth or over, the health is at most one round of the shooters in sight (VOLLEY_MIN_SHOOTERS
   * or more). The case: the stone kit's night `seal-5` fought at home at 8 to 13 health with three skeletons and a witch in
   * sight; one throw (6) and one arrow (4) are more than the margin over fleeHealth 8, and the flight on foot started after
   * the round that killed (from the traces).
   */
  volleyLow(me: Vec3): boolean {
    if (!this.rules.volley) return false;
    const h = this.health();
    if (h <= 0 || h < this.fleeHealth) return false; // already low: the ordinary rule
    const v = this.volleyNow(me);
    return v.shooters >= VOLLEY_MIN_SHOOTERS && h <= v.damage;
  }

  /**
   * `mobBow` (decision 0172): with a bow and arrows a lone archer (the only hostile within FLEE_SCAN) is shot, not run
   * from (bareArcher) nor dodged (Track BW2: the dodge's branch of fleeReason): while the bow is shooting (down to
   * fleeHealth: the low rule), or at FLY_SHOOTER_HEALTH or over when the bow's rule has a shot now. The gauntlet's bare kit
   * ran from one skeleton at 20 health with the bow carried and never drew it; a bow fight cut at 13 health ran from a
   * pillager 2 hits down and died to its bolts in the back; on the Realm with `mobDodge` on the dodge ran from one skeleton
   * 15 off for 36 to 41 s at full health before the bow killed it in about 3 s (RC17). Any other hostile near, or no shot:
   * run or dodge as before (4 skeletons killed the bare kit that stood to shoot in 2 runs of 2, and the mixed sets of 4
   * and 8 killed it in 4 runs of 6 where it lived through all 4 by running). `within`: the lone archer's radius; a dodge
   * under way ends only with no other hostile within BOW_RANGE (BOW_LONE_END): with 4 skeletons at 14 to 17 the count
   * within 16 went to 1 for a moment, the dodge ended, the next tick's count started it again, and the bot died in that
   * run (bds-gaunt, `skeleton-4`, bare with `mobDodge` and `mobBow` on).
   */
  bowTakesArcher(me: Vec3, within = FLEE_SCAN): boolean {
    if (!this.bowReady() || this.hostilesWithin(me, within) > 1) return false;
    if (this.bow.busy) return true;
    if (this.health() < FLY_SHOOTER_HEALTH) return false;
    const v = this.bowView();
    if (v !== undefined && bowTarget(v) !== undefined) return true;
    // Track BW3: the bow's first look: a lone shooter met BOW_FIRST_LOOK_MS ago or less is the bow's while it has no shot
    // yet (RC18: a skeleton summoned 15 off, the dodge 85 ms later, before the bow had looked; alone at the same spot the
    // bow started 25 to 86 ms after the summon)
    const a = this.nearestOfKind(me, within, (t) => DUEL_ARCHERS.has(t) || t === 'witch');
    return a !== undefined && this.firstLook(a.runtimeId);
  }

  /** Track BW3: when each lone shooter was first asked about (bowTakesArcher), and when last; an entry older than a minute is dropped. */
  private readonly bowLooks = new Map<bigint, { first: number; last: number }>();

  /** Track BW3: the mob's first look is not over: first asked about BOW_FIRST_LOOK_MS ago or less (a gap of BOW_LOOK_GAP_MS starts it again). */
  private firstLook(id: bigint): boolean {
    const now = performance.now();
    const was = this.bowLooks.get(id);
    const l = was && now - was.last <= BOW_LOOK_GAP_MS ? { first: was.first, last: now } : { first: now, last: now };
    this.bowLooks.set(id, l);
    if (this.bowLooks.size > 32) for (const [k, x] of this.bowLooks) if (now - x.last > 60_000) this.bowLooks.delete(k);
    return now - l.first <= BOW_FIRST_LOOK_MS;
  }

  /**
   * `bareArcher`: with no blade carried (carriesBlade: the hotbar or the main slots), the nearest archer (skeleton, stray, bogged, pillager) within
   * FLEE_SCAN with a line on the bot, to run from at any health. The case: the no-kit `pillager-1` cell (6 runs, whole-run
   * traces, 2026-11-16): guard chased the pillager with a fist from 20 health, and it hit every 47 ticks from 2 to 5 blocks
   * (17 hits in 1 245 ticks of the fight: 20 to 9 in 7 s); the flight on foot started at 5 to 7 with the fourth bolt, and
   * from then on one bolt about every 26 s (8.3 to 9.6 blocks: its reach ends there) was what killed at 1 to 6 health.
   */
  bareArcher(me: Vec3): EntityInfo | undefined {
    if (!this.rules.bareArcher || this.carriesBlade()) return undefined;
    if (this.bowTakesArcher(me)) return undefined;
    const grid = targeting.gridOf(this.mover);
    const eye = { x: me.x, y: me.y + 1.62, z: me.z };
    let best: EntityInfo | undefined;
    let bd = Infinity;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead || !DUEL_ARCHERS.has(bareType(e.type))) continue;
      const d = dist(entityFeet(e), me);
      if (d > FLEE_SCAN || d >= bd || (grid && !targeting.lineOfSight(grid, eye, e))) continue;
      bd = d;
      best = e;
    }
    return best;
  }

  /**
   * the nearest live archer (skeleton, stray, bogged, pillager) within FLEE_SCAN + 8 of the bot, seen or not: the
   * one a flight on foot has following it (`followRun`, `sprintJump`).
   */
  followingArcher(me: Vec3): EntityInfo | undefined {
    let best: EntityInfo | undefined;
    let bd = Infinity;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead || !DUEL_ARCHERS.has(bareType(e.type))) continue;
      const d = dist(entityFeet(e), me);
      if (d > FLEE_SCAN + 8 || d >= bd) continue;
      bd = d;
      best = e;
    }
    return best;
  }

  /**
   * the archer `followRun` keeps the home leg shut for: the one following (followingArcher), else the nearest live
   * archer within FLEE_SCAN + 8 (level) of the way from `me` to the block `to`. With the bot alone checked, an archer
   * 24 to 26 off that stood towards home let the leg go home, and the first blocks of it walked back within 24 (pve-m9's
   * `home-leg samples with the pillager within 24`); in the long case 117 of 120 `home -> far` flips came that way.
   */
  archerNearWay(me: Vec3, to: Vec3): EntityInfo | undefined {
    const near = this.followingArcher(me);
    if (near) return near;
    const b = { x: to.x + 0.5, z: to.z + 0.5 };
    let best: EntityInfo | undefined;
    let bd = Infinity;
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || this.mobs.get(e.runtimeId)?.dead || !DUEL_ARCHERS.has(bareType(e.type))) continue;
      const d = segmentDistance(entityFeet(e), me, b);
      if (d > FLEE_SCAN + 8 || d >= bd) continue;
      bd = d;
      best = e;
    }
    return best;
  }

  meleeWithin(me: Vec3, r: number): boolean {
    for (const e of this.d.world.entities.values()) {
      if (!this.isThreat(e) || !targeting.isMelee(e, this.mobs)) continue;
      if (dist(entityFeet(e), me) <= r) return true;
    }
    return false;
  }

  /**
   * Track M15 (W5): the bite a body that waits takes now (in the shell, `keep` SHELL_KEEP_FOOD for the way home; fleeing
   * at low health): skills/survival/eat.ts boundedBite, the health under the carry-on mark counting as low. undefined:
   * none now.
   */
  waitBite(keep = 0): string | undefined {
    const slots = this.d.world.inventory.slots;
    return boundedBite(slots, { food: this.food(), health: this.health() }, { low: this.health() < this.carryOnHealth(), keep })?.name;
  }

  /**
   * Track M15 (F1): what of the survival steps holds the body now (the flight on foot, the dodge, the shell walled in,
   * stayed in and taken down, the walled-in work from archers), or undefined. The mend watcher's holds end and start
   * not while one does (chat/commands-mend.ts bodyTaken), as for a trip. Track BK2: the bow's episode holds the hand
   * the same way (RC20: the watcher selected the Mending pickaxe for a guard kill's orbs 3 times in 0.3 s as the bow was
   * pulled, and the episode ended `no bow to hold (the hand was taken 3 times)`; the survival kit waits for it already:
   * SurvivalDeps.shooting).
   */
  survivalHolds(): string | undefined {
    const f = this.fleeProcess.holds;
    if (f) return f;
    if (this.bow.busy) return 'the bow';
    return this.archersProcess.phase !== undefined ? 'walled in from archers' : undefined;
  }

  /** something the eat skill would eat now (skills/survival/eat.ts chooseFood). */
  hasFood(): boolean {
    return chooseFood(this.d.world.inventory.slots.slice(0, 36), { food: Math.min(this.food(), 19), health: this.health() }) !== undefined;
  }

  /** the seal-in's ports (undefined without a placer). */
  sealDeps(): SealDeps | undefined {
    const m = this.mover;
    if (!m.place || !m.dig) return undefined;
    const grid = targeting.gridOf(m);
    return {
      place: (p, o) => m.place!(p, o),
      dig: (p) => m.dig!(p),
      solid: (x, y, z) => {
        const c = grid?.cls(x, y, z);
        return c === undefined ? undefined : c.boxes.length > 0 && c.top >= 1;
      },
      // what a click places against (a crafting table or a furnace opens instead)
      face: (x, y, z) => {
        const c = grid?.cls(x, y, z);
        const n = this.d.world.blockAt?.({ x, y, z })?.name;
        return c === undefined || n === undefined ? undefined : clickableName(n.replace(/^minecraft:/, ''), c.boxes.length > 0);
      },
      position: () => this.position(),
      threats: () => this.threatsNear(this.position(), 16),
      slots: () => this.d.world.inventory.slots,
      block: (x, y, z) => this.d.world.blockAt?.({ x, y, z })?.name,
      // Track M14: a wild plant with no box in a cell (a flower, leaf litter): dug before the cell's block
      plant: (x, y, z) => {
        const c = grid?.cls(x, y, z);
        const n = this.d.world.blockAt?.({ x, y, z })?.name;
        return c === undefined || n === undefined ? undefined : c.boxes.length === 0 && wildPlant(n);
      },
      settle: (n) => {
        const loop = this.d.loop;
        return loop.waitTicks ? loop.waitTicks(n) : new Promise((res) => setTimeout(res, n * 50));
      },
      centre: async (cell, o) => {
        // onto the cell's centre (a body on the cell's edge stands on its neighbour too and never falls in): walking while
        // farther than 0.5, sneaking the rest (no overshoot); into a dug hole (fall) never sneaking (a sneaking body stops at
        // the edge). 30 ticks at most (sneaking covers about 0.04 a tick).
        const loop = this.d.loop;
        for (let i = 0; i < 30; i++) {
          const p = this.position();
          const ax = cell.x + 0.5 - p.x;
          const az = cell.z + 0.5 - p.z;
          const d = Math.hypot(ax, az);
          if (d < 0.15 || (o?.fall && p.y < cell.y + 0.5)) break;
          loop.setCommand({ yaw: (Math.atan2(-ax, az) * 180) / Math.PI, pitch: 0, forward: 1, strafe: 0, sprint: false, jump: false, sneak: !o?.fall && d < 0.5 });
          await (loop.waitTicks ? loop.waitTicks(1) : new Promise((res) => setTimeout(res, 50)));
        }
        loop.setCommand({ forward: 0, strafe: 0, sprint: false, jump: false, sneak: false });
        const p = this.position();
        return Math.hypot(cell.x + 0.5 - p.x, cell.z + 0.5 - p.z) < 0.25;
      },
      log: this.log,
    };
  }

  /** blocks enough for the shell where the bot stands, or ground to dig in (skills/survival/seal.ts). */
  canSeal(): boolean {
    if (!this.settings.get('sealIn')) return false;
    const d = this.sealDeps();
    return d !== undefined && canSealHere(d);
  }

  countFight(r: FightResult): void {
    this.stats.fights++;
    this.d.metrics?.inc('pve.fights');
    this.d.metrics?.inc(`pve.fight.${r.reason}`);
    if (r.ok) {
      this.stats.kills++;
      this.d.metrics?.inc('pve.kills');
    }
  }
}

// ---- processes ------------------------------------------------------------------------------------

/** Track M13: a shell's own record (the walled-in line, the watch, the blocks to take down). */
interface Shell {
  /** why it walled in, in plain words, and the nearest hostile then (`a witch 9 blocks off`). */
  why: string;
  near: string;
  /** the health when it walled in (when the shell was asked for, then when it was up). */
  healthIn: number;
  /**
   * every cell the shell placed (the take-down digs these and nothing else), with the block it put there (Track RF33: a
   * cell is dug only while that block still stands in it; an entry with no name, made before, takes any shell block).
   */
  placed: ShellCell[];
  /**
   * Track RF33: where the shell stands, the body's feet cell in it (set when it is up), and its dimension. The shell is
   * left behind (its record dropped, nothing of it dug) when the body is in another dimension or more than SHELL_STRAY
   * from that cell: a teleport, a respawn, a portal (RC33: the shell sealed in the Nether opened 14 s after a teleport
   * home and dug the owner's barrel there).
   */
  feet?: Vec3;
  dim?: number | undefined;
  /** since when the watch has been clear (performance.now() ms). */
  clearSince?: number;
  /** builds again after a hit in an opened shell (SHELL_REPAIRS). */
  repairs: number;
  /** the walled-in line was said. */
  said?: boolean;
}

/** Track RF33: a cell the shell placed and the block it put there (bare name; undefined: not known, any shell block). */
interface ShellCell extends Vec3 {
  name?: string | undefined;
}

/**
 * Track RF33: the cell is the shell's own block, still standing: a cell it placed (in its dimension, the body at it) whose
 * block now is the one placed (an entry with no name: any shell block). Nothing else is ever dug by the opening or the
 * take-down.
 */
export function shellOwns(shell: { placed: readonly ShellCell[] }, p: Vec3, block: string | undefined, solid: boolean | undefined): boolean {
  if (solid !== true || block === undefined) return false;
  return shell.placed.some((c) => c.x === p.x && c.y === p.y && c.z === p.z && ownShellBlock(c.name, block));
}

const NOTHING_NEAR = 'nothing near';
/** Track M13: `a witch 9 blocks off` (the nearest of the watch), or `nothing near`. */
function nearText(w: readonly { e: EntityInfo; d: number }[]): string {
  const n = w[0];
  if (!n) return NOTHING_NEAR;
  const t = bareType(n.e.type).replace(/_/g, ' ');
  return `${/^[aeiou]/.test(t) ? 'an' : 'a'} ${t} ${plural(Math.max(1, Math.round(n.d)), 'block')} off${w.length > 1 ? ` and ${w.length - 1} more` : ''}`;
}

/**
 * Flee v2 (priority 100, docs/dev/pve.md "The flight on foot"). Every 5 ticks while active:
 *   away  runAway to FLEE_AWAY (12) from every threat within 24
 *   home  the shelter (else home) once 12 clear and no threat is between (bearing > 60 degrees off the
 *         home bearing, or farther than home)
 *   far   home blocked or none: runAway on to FLEE_FAR (40), re-planned every 2 s
 * Ends: arrived at the shelter / home; 2 s out of danger (no threat within 16, or health back to
 * fleeHealth + 6 and no creeper rule) when there is no home to go to or a command waits; cornered (no
 * way away with a threat within 4: guard defends in place); or 60 s. After a flight the bot keeps
 * recovering for up to 2 min: a hostile within 16 starts a flight again until the health is back to
 * fleeHealth + 6 (no yo-yo between fleeing at 7.9 and fighting again at 8.1). While fleeing and 8
 * clear of every hostile it eats below health 10 (the kit's own automatic eating is held during the
 * flight so it never starts a bite next to a mob).
 */
class FleeProcess extends BaseProcess {
  readonly name = 'flee';
  readonly kind = 'auto' as const;
  protected override persistent = true;
  private ep: { why: 'low' | 'creeper'; from: string; start: Vec3; startAt: number; phase: 'away' | 'home' | 'far' | 'seal' | 'sealed' | 'unseal' | 'dodge'; dest: { to: Vec3; kind: string } | undefined; safeSince: number | undefined; planAt: number; goalKey: string; bites: number; stallUntil: number; cornered: boolean; planNearest: number; panics: number; caughtSince: number | undefined; legAt?: number; untethered?: boolean; homeOkAt?: number; homeShotSaid?: boolean; wayShotSaid?: boolean; biteHeldSaid?: boolean; runShort?: boolean; longSaid?: boolean; followSaid?: boolean; aheadSaid?: boolean; sealedAt?: number; dugIn?: boolean; shell?: Shell; seal?: { placed: number; open: number; reason?: string; tries: number; openCells?: Vec3[] }; dodge?: { dir: 1 | -1; sinceFlip: number; seen: Set<bigint>; lastShot: number; t: number; clearSince: number | undefined; refugeSaid?: boolean; leaveSaid?: boolean } } | undefined;
  private plan: FleeReason | undefined;
  private cooldownUntil = 0;
  /** Track RF16: the episode whose far legs may end in water (a dry one was found nowhere). */
  private wetEp: object | undefined;
  /** The last flight ended cornered (no way away): the cooldown then holds even for a hard trigger. */
  private cornered = false;
  private n = 0;
  private gotoId = 0;
  private walking = false;
  private heldAutoEat: { had: boolean; value: boolean | undefined } | undefined;
  /** After a flight: health to get back to before fighting again, and until when that holds. */
  private recoverTo = 0;
  /** Ticks left of a hand-steered run (the planner could not start). */
  private panic = 0;
  private recoverUntil = 0;
  /** the floors: when a flight last ended caught / cornered, the last elytra flee and seal-in, the floor asked for. */
  private failedAt = -Infinity;
  private flyAt = -Infinity;
  private sealAt = -Infinity;
  private mode: 'fly' | 'seal' | undefined;
  private sealing: Promise<void> | undefined;
  private readonly c: PveController;

  constructor(c: PveController) {
    super();
    this.c = c;
  }

  get priority(): number {
    return PRIORITY.flee;
  }

  /**
   * Track M15 (F1): what of the flight holds the body now, or undefined (no episode). Every step of it owns the body and
   * the hand as a trip does: on the Realm the mend watcher held the elytra between the take-down's digs (4 digs timed
   * out, one ran with the elytra in the hand) and its walk to orbs took the body out of a dug-in shell through its side.
   */
  get holds(): string | undefined {
    const ep = this.ep;
    if (!ep) return undefined;
    switch (ep.phase) {
      case 'seal':
        return 'walling in';
      case 'sealed':
        return this.sealing ? 'taking the shell down' : 'walled in';
      case 'unseal':
        return 'taking the shell down';
      case 'dodge':
        return 'dodging';
      default:
        return 'fleeing';
    }
  }

  /** the floor now (pveFloor with what the controller knows). */
  floorFor(me: Vec3, danger: boolean): Floor {
    const c = this.c;
    const now = performance.now();
    const threats = c.threatsNear(me, FLEE_SCAN + 8);
    const nearest = threats.reduce((m, f) => Math.min(m, Math.hypot(f.x - me.x, f.z - me.z)), Infinity);
    const failed = now - this.failedAt < FLOOR_FAILED_MS;
    const critical = c.critical(me);
    const late = failed || critical; // the seal-in is looked at only then (an inventory scan)
    const clear = c.eatClearance(me, nearest);
    // the elytra flee, asked whenever there is danger (the kit and the sky over the body: a hotbar scan and a column)
    const fly = danger && c.settings.get('fleeFly') && now - this.flyAt > FLOOR_RETRY_MS && (c.fleeFlight?.ready() ?? false);
    return pveFloor({
      danger,
      canDuel: c.canDuel(me),
      nearest: clear,
      health: c.health(),
      food: c.food(),
      hasFood: clear >= FLEE_EAT_CLEAR ? c.hasFood() : false,
      failed,
      critical,
      fly,
      flyFirst: fly && (!c.hasBlade() || c.health() <= FLY_FIRST_HEALTH),
      seal: late && now - this.sealAt > FLOOR_RETRY_MS && c.canSeal(),
    });
  }

  /**
   * the elytra flee, through the flight's own entry point (chat/commands-fly.ts `flee`). Its trip holds the body
   * from here until the flight has ended (flyHandover); a flee that made no takeoff answers at once and the other floors
   * go on (it is not asked again for FLOOR_RETRY_MS).
   */
  private flyNow(why: string): void {
    const c = this.c;
    this.flyAt = performance.now();
    c.floorUsed('fly');
    c.log.warn(`floor: elytra flee (${why}, health ${c.health().toFixed(1)})`);
    for (const k of c.processes.find('kill')) c.processes.stop(k, 'stopped');
    // a walk home that waits its turn is dropped: it would take the body straight back to what it flies from (on bds-pve a
    // flee that landed 96 blocks off at 7 health was walked home by it within 13 s, to the witch, and died there)
    for (const h of c.processes.find('home')) c.processes.stop(h, 'dropped');
    c.guardProcess.cancelEpisode();
    const flight = c.fleeFlight;
    if (!flight) return;
    c.flyAsked = true;
    void flight
      .go(why)
      .catch((e: unknown): FleeFlightResult => ({ ok: false, flew: false, reason: e instanceof Error ? e.message : String(e), line: `no elytra flee: ${e instanceof Error ? e.message : String(e)}` }))
      .then((r) => {
        c.flyAsked = false;
        c.lastFleeFlight = r;
        c.d.metrics?.inc(r.flew ? (r.ok ? 'pve.fleefly.landed' : 'pve.fleefly.ended') : 'pve.fleefly.refused');
        c.log.warn(`floor: ${r.line}`);
        if (r.flew) c.healProcess.arm(); // `healHome`: down somewhere else, at low health
        if (r.flew) {
          // down somewhere else: the flight on foot's recovery rule holds from here (no fight below fleeHealth + 6)
          this.recoverTo = regenMark(c.fleeHealth + FLEE_RECOVER);
          this.recoverUntil = performance.now() + FLEE_RECOVER_MS;
        }
      });
  }

  override wants(): boolean {
    if (this.ep) return true;
    this.plan = undefined;
    const c = this.c;
    if (c.d.night?.state === 'going') return false;
    if (c.flyHandover()) return false; // the elytra flee's takeoff has the body
    const me = c.position();
    // A hard trigger (health below fleeHealth, a creeper near at low health) with the threat within 6 blocks,
    // away from home / the shelter, ignores the cooldown after a flight: a zombie that catches up with the bot
    // at 7 health must not get 10 s of "defending in place" in the open (gaunt-flee ring 2). At the destination,
    // with the threat farther off, and after a cornered end, the cooldown holds and guard defends in place;
    // recovery flights always wait it out.
    let r = c.fleeReason(me);
    // running has failed (caught, cornered) or the health is critical next to a melee mob: the elytra flee or the
    // seal-in when they can go (whatever the cooldown says), else guard defends in place as before
    // (with `fleeFly` on the floor is asked at every flee trigger: the elytra flee may come before the run)
    if (r && !r.foot && (performance.now() - this.failedAt < FLOOR_FAILED_MS || c.critical(me) || c.settings.get('fleeFly'))) {
      const f = this.floorFor(me, true);
      if (f === 'fly' || f === 'seal') {
        this.plan = r;
        this.mode = f;
        return true;
      }
    }
    const urgent = r !== undefined && !this.cornered && !c.atFleeDest(me) && dist(entityFeet(r.threat), me) <= FLEE_URGENT;
    if (performance.now() < this.cooldownUntil && !urgent) return false;
    if (!r && this.recovering()) {
      // recovering: run from what chases (melee mobs within 12); archers are better closed in on
      const t = c.nearestHostile(me, FLEE_RECOVER_SCAN);
      if (t && !FLEE_RANGED.has(bareType(t.type)) && !c.canDuel(me) && !c.holds(me) && !(c.atFleeDest(me) && dist(entityFeet(t), me) > 6)) r = { why: 'low', threat: t };
    }
    if (!r) return false;
    this.plan = r;
    return true;
  }

  /** A melee hostile within FLEE_SCAN (recovery flights do not run from archers). */
  private meleeNear(me: Vec3): boolean {
    const c = this.c;
    for (const e of c.d.world.entities.values()) {
      if (!c.isThreat(e) || FLEE_RANGED.has(bareType(e.type))) continue;
      if (dist(entityFeet(e), me) <= FLEE_SCAN) return true;
    }
    return false;
  }

  /** Still recovering from a flight: health below fleeHealth + 6, within 1 min of it. */
  recovering(): boolean {
    const h = this.c.health();
    return h > 0 && h < this.recoverTo && performance.now() < this.recoverUntil;
  }

  protected run(t: number, resumed: boolean): void {
    const c = this.c;
    if (!this.ep) {
      const plan = this.plan;
      if (!plan) return;
      const me = c.position();
      const mode = this.mode;
      this.mode = undefined;
      if (mode === 'fly') {
        this.flyNow(`${performance.now() - this.failedAt < FLOOR_FAILED_MS ? 'running failed' : c.critical(me) ? 'health critical' : !c.hasBlade() ? 'no blade' : 'health low'} with ${bareType(plan.threat.type)} at ${dist(entityFeet(plan.threat), me).toFixed(1)}`);
        this.yieldControl();
        return;
      }
      this.ep = { why: plan.why, from: plan.threat.type, start: { ...me }, startAt: performance.now(), phase: mode === 'seal' ? 'seal' : 'away', dest: c.fleeTarget(me), safeSince: undefined, planAt: 0, goalKey: '', bites: 0, stallUntil: 0, cornered: false, planNearest: Infinity, panics: 0, caughtSince: undefined };
      c.stats.flees++;
      c.d.metrics?.inc('pve.flees');
      c.noteFlightStart(me); // `backHome`
      c.healProcess.arm(); // `healHome`
      c.floorUsed(mode === 'seal' ? 'seal' : 'backoff');
      events.emit('combat.flee', { why: plan.why, from: bareType(plan.threat.type), health: Math.round(c.health() * 10) / 10 }); // decision 0059
      this.cornered = false;
      this.recoverTo = regenMark(c.fleeHealth + FLEE_RECOVER);
      this.recoverUntil = performance.now() + FLEE_RECOVER_MS;
      c.log.warn(
        `flee: ${plan.why === 'creeper' ? (c.health() >= FLEE_CREEPER_HEALTH ? `${c.mobs.ticksLit(plan.threat.runtimeId) >= CREEPER_LIT_BACKOFF ? `a creeper's fuse lit ${Math.round(c.mobs.ticksLit(plan.threat.runtimeId))} ticks` : `creeper within ${CREEPER_BACKOFF_RANGE} and the strike in hand does not keep it off`} (health ${c.health().toFixed(1)}): backing off` : `creeper within ${FLEE_CREEPER_RANGE}`) : plan.cause ? causeLine(plan.cause, c.health()) : c.low() ? `health ${c.health().toFixed(1)} < ${c.fleeHealth}` : c.volleyLow(me) ? ((v) => `health ${c.health().toFixed(1)} at most one round of ${v.shooters} shooters in sight (${v.damage.toFixed(1)})`)(c.volleyNow(me)) : c.bareArcher(me) ? `no blade with an archer in sight (health ${c.health().toFixed(1)})` : `recovering (health ${c.health().toFixed(1)} < ${this.recoverTo})`} with ${bareType(plan.threat.type)} at ${dist(entityFeet(plan.threat), me).toFixed(1)}; running away${this.ep.dest ? `, then to ${this.ep.dest.kind} ${this.ep.dest.to.x} ${this.ep.dest.to.y} ${this.ep.dest.to.z} when clear` : ''}`,
      );
      // a kill job does not survive a flight; a guard fight ends
      for (const k of c.processes.find('kill')) c.processes.stop(k, 'stopped');
      c.guardProcess.cancelEpisode();
      this.holdAutoEat();
      // a threat in reach: sprint away by hand at once (planning takes a moment; a zombie hits every second)
      if (mode !== 'seal' && c.threatsNear(me, 4).length > 0) this.panic = 10;
      if (mode === 'seal') {
        this.shellFor(this.ep, me);
        c.log.warn(`floor: seal in (health ${c.health().toFixed(1)}, ${bareType(plan.threat.type)} at ${dist(entityFeet(plan.threat), me).toFixed(1)}; ${this.ep.shell!.why})`);
      }
    } else if (resumed) {
      c.log.info(`flee: resuming (${this.ep.phase})`);
    }
    this.ep.goalKey = ''; // plan again
    this.n = 0;
    this.step(t);
  }

  tick(): void {
    const dep = this.ep;
    if (dep?.phase === 'dodge' && dep.dodge && this.controlled) {
      this.dodgeTick(dep);
      if (++this.n % 5 === 0) this.step(this.token);
      return;
    }
    if (this.panic > 0) {
      // the planner could not start (knocked into the air, no standable node): run straight away by hand
      const c = this.c;
      const me = c.position();
      const threats = c.threatsNear(me, FLEE_SCAN);
      let ax = 0;
      let az = 0;
      for (const t of threats) {
        const d = Math.max(0.5, Math.hypot(me.x - t.x, me.z - t.z));
        ax += (me.x - t.x) / (d * d);
        az += (me.z - t.z) / (d * d);
      }
      if (c.mover.onScaffold?.()) {
        // decision 0051: on a felling pillar: come down first (sneaking, block by block), no sprint off the top
        c.d.loop.setCommand({ forward: 0, strafe: 0, sprint: false, jump: false, sneak: true });
        void c.mover.descendFirst?.();
      } else if (ax !== 0 || az !== 0) {
        // `fleeNoFall`: the run by hand keeps to safe cells (else the body stands: on a ledge it ran off the end, 8 blocks)
        const h = c.rules.fleeNoFall ? safeHeading(targeting.gridOf(c.mover), me, ax, az) : { x: ax, z: az };
        if (h) c.d.loop.setCommand({ yaw: (Math.atan2(-h.x, h.z) * 180) / Math.PI, pitch: 0, forward: 1, strafe: 0, sprint: true, jump: false });
        else c.d.loop.setCommand({ forward: 0, strafe: 0, sprint: false, jump: false });
      }
      if (--this.panic === 0) {
        c.d.loop.release();
        if (this.ep) this.ep.goalKey = '';
      }
      return;
    }
    if (++this.n % 5 === 0) this.step(this.token);
  }

  /** one tick of the dodge (skills/combat/dodge.ts): steer across the nearest shooter's line; eat between shots. */
  private dodgeTick(ep: NonNullable<FleeProcess['ep']>): void {
    const c = this.c;
    const dz = ep.dodge!;
    dz.t++;
    dz.sinceFlip++;
    const me = c.position();
    const shot = c.shotInFlight(me);
    for (const id of shot.ids) {
      if (!dz.seen.has(id)) {
        dz.seen.add(id);
        dz.lastShot = dz.t;
      }
    }
    if (dz.seen.size > 64) dz.seen = new Set(shot.ids);
    const leave = c.dodgeLeave();
    const step = dodgeStep({ me, shooters: c.dodgeShooters(me), dir: dz.dir, inFlight: shot.any, sinceFlip: dz.sinceFlip, grid: targeting.gridOf(c.mover), ...(leave ? { leave } : {}) });
    if (!step) {
      // no safe way across or out (or nobody in sight any more): the ordinary flight plans from here
      c.d.loop.release();
      ep.dodge = undefined;
      ep.phase = 'away';
      ep.goalKey = '';
      return;
    }
    if (step.flipped) dz.sinceFlip = 0;
    dz.dir = step.dir;
    if (step.refuge && !dz.refugeSaid) {
      dz.refugeSaid = true; // Track M16: said once a dodge (the drop off a ledge once more)
      c.log.info(`flee: dodge: no way across here that an arrow cannot push me off; to safer ground`);
    }
    if (step.leave && !dz.leaveSaid) {
      dz.leaveSaid = true;
      c.log.warn(`flee: dodge: no place on this ledge out of the line of fire; dropping off it (health ${c.health().toFixed(1)})`);
    }
    // (Track M16: a hillside's block up is jumped onto)
    c.d.loop.setCommand({ yaw: step.yaw, pitch: 0, forward: 1, strafe: 0, sprint: true, jump: step.jump, sneak: false });
    // eat right after a shot (the next one is 40 ticks or more away), with no shot in the air, the nearest shooter 8 or more off
    const kit = c.kit?.();
    // (Track M15, W5: the bite that keeps every point, eat.ts boundedBite)
    const bite = kit && !(kit as { busy?: boolean }).busy && !shot.any && dz.t - dz.lastShot <= 20 && step.d >= 8 && (c.food() < 18 || c.health() < 14) ? c.waitBite() : undefined;
    if (kit && bite) {
      void kit.eat({ item: bite }).then((r) => {
        if (r.ok && this.ep === ep) {
          ep.bites++;
          c.floorUsed('eat');
        }
      });
    }
  }

  private end(why: string, cooldownMs: number): void {
    const ep = this.ep;
    if (!ep) return;
    this.c.log.info(`flee: ${why} after ${((performance.now() - ep.startAt) / 1000).toFixed(1)} s (${plural(Math.round(dist(ep.start, this.c.position())), 'block')}${ep.bites ? `, ate ${ep.bites}` : ''})`);
    this.token++;
    if (this.walking && this.c.mover.nav.busy) this.c.mover.cancel();
    this.walking = false;
    if (this.panic > 0 || ep.phase === 'dodge') {
      this.panic = 0;
      this.c.d.loop.release();
    }
    this.ep = undefined;
    this.cooldownUntil = performance.now() + cooldownMs;
    this.releaseAutoEat();
    this.yieldControl();
  }

  /** Evaluate the flight (every 5 ticks and at every (re)start). */
  private step(t: number): void {
    const ep = this.ep;
    const c = this.c;
    if (!ep || t !== this.token || !this.controlled) return;
    const now = performance.now();
    const me = c.position();
    if (ep.phase === 'seal' || ep.phase === 'sealed' || ep.phase === 'unseal') {
      this.sealStep(ep, t, now, me);
      return;
    }
    // the dodge (no blade, only shooters near): across their line by hand
    const shooters = c.dodgeShooters(me);
    if (ep.phase === 'dodge') {
      if (now - ep.startAt > FLEE_MAX_MS) {
        this.end('gave up (60 s)', 2000);
        return;
      }
      // Track BW2: a lone archer the bow has a shot on is shot, not dodged (RC17: dodged 36 to 41 s at full health, then
      // shot dead in about 3 s)
      if (c.bowTakesArcher(me, BOW_LONE_END)) {
        this.end(`dodge over: the bow has a shot (health ${c.health().toFixed(1)})`, 0);
        return;
      }
      if (shooters.length > 0) {
        if (ep.dodge) ep.dodge.clearSince = undefined;
        // Track M13: the dodge is a way to run too; when running is not working the shell is chosen here as well
        if (c.critical(me) && this.floorFor(me, true) === 'seal') this.intoShell(ep, t, now, me, 'while dodging');
        return;
      }
      const melee = c.meleeWithin(me, DODGE_MELEE);
      if (ep.dodge && !melee) {
        ep.dodge.clearSince ??= now;
        if (now - ep.dodge.clearSince < FLEE_SAFE_MS) return;
      }
      c.log.info(`flee: dodge over (${melee ? 'a melee mob near' : 'no shooter in sight'})`);
      c.d.loop.release();
      ep.dodge = undefined;
      ep.phase = 'away';
      ep.goalKey = '';
      if (!melee && !c.fleeReason(me)) {
        this.end('out of the line of fire', 2000);
        return;
      }
    } else if (shooters.length > 0 && ep.phase !== 'home') {
      if (this.walking && c.mover.nav.busy) c.mover.cancel();
      this.walking = false;
      this.panic = 0;
      ep.phase = 'dodge';
      ep.dodge = { dir: 1, sinceFlip: 0, seen: new Set(), lastShot: -100, t: 0, clearSince: undefined };
      c.log.warn(`flee: dodge (${shooters.length} shooter(s) in sight, nearest ${Math.min(...shooters.map((s) => dist(s.pos, me))).toFixed(1)}, health ${c.health().toFixed(1)}): across the line of fire`);
      return;
    }
    const threats = c.threatsNear(me, FLEE_SCAN + 8);
    const nearest = threats.reduce((m, f) => Math.min(m, Math.hypot(f.x - me.x, f.z - me.z)), Infinity);
    // running is not working (the health critical next to a melee mob): the next floor when it can go
    if (c.critical(me)) {
      const f = this.floorFor(me, true);
      if (f === 'fly') {
        this.end('health critical next to a melee mob: the elytra flee', 0);
        // (ending the episode lets the manager ask the floors again at once, and that look asks for the flee
        // itself: on bds-pve every flee from a running episode was asked twice in the same tick, the second answered
        // `a flee is on its way`)
        if (!c.flyHandover()) this.flyNow('health critical while running');
        return;
      }
      if (f === 'seal') {
        this.intoShell(ep, t, now, me, 'while running');
        return;
      }
    }
    // still in danger?
    const reason = c.fleeReason(me);
    this.recoverUntil = Math.max(this.recoverUntil, now + 1000); // a flight in progress keeps the recovery open
    const danger = reason !== undefined || (!c.canDuel(me) && !c.holds(me) && ((c.low() && nearest <= FLEE_SCAN) || (this.recovering() && this.meleeNear(me))));
    ep.dest = c.fleeTarget(me) ?? (ep.dest && c.atFleeDest(me) ? undefined : ep.dest);
    const dest = ep.dest;
    // danger over (2 s): end, unless nothing waits and home is still to reach (then go on, around the threat)
    const commanded = c.processes.userProcesses().length > 0;
    if (!danger) {
      ep.safeSince ??= now;
      if (now - ep.safeSince >= FLEE_SAFE_MS && (!dest || commanded)) {
        this.end(c.low() ? 'no threat within 16' : this.recovering() ? 'no threat within 16 (recovering)' : 'out of danger', this.recovering() ? 0 : 2000); // recovering: the next hostile within 16 starts a flight again, not a fight
        return;
      }
    } else {
      ep.safeSince = undefined;
    }
    if (fleeCaught(ep, now, nearest, c.mobs.lastHitBy?.at)) {
      this.cornered = true;
      this.failedAt = now; // the next floor
      this.end(`caught (a threat within ${FLEE_CAUGHT_RANGE} hitting us for ${FLEE_CAUGHT_MS / 1000} s): defending`, 3000);
      return;
    }
    if (now - ep.startAt > FLEE_MAX_MS) {
      const follower = c.rules.followRun && !c.carriesBlade() ? c.followingArcher(me) : undefined;
      // `followRun`: with no blade and the archer still following (within FLEE_SCAN + 8, seen or not: at the
      // minute's end it is often just out of sight, 16 to 18 behind) the next flight starts as soon as it is seen again,
      // with no cooldown (the 2 s cooldown was guard's fist chase: a bolt from 2 to 5 blocks each time, the long case's minute two)
      this.end('gave up (60 s)', follower ? 0 : 2000);
      return;
    }
    this.maybeEat(c.eatClearance(me, nearest));
    // choose the leg
    if (!dest && c.atFleeDest(me) && ep.phase === 'home') {
      this.end(`arrived (${nearest === Infinity ? 'no threat near' : `nearest threat ${nearest.toFixed(1)}`})`, 10_000);
      return;
    }
    // home when clear; also when there is no farther place to run to (cornered: the planner's mob
    // avoidance takes the way around), or when the danger is over and nothing else waits
    const safeNow = ep.safeSince !== undefined && now - ep.safeSince >= FLEE_SAFE_MS;
    // the leg (fleeLeg; held against flapping)
    const homeOk = dest !== undefined && (homeClear(me, dest.to, threats) || ep.cornered || safeNow);
    if (!homeOk) ep.homeOkAt = undefined;
    else ep.homeOkAt ??= now;
    // `shooterWay`: at low health not home past an archer or a witch, seen or not
    // `backHome`: with no blade carried, at any health (the way home past a skeleton that stands between: in the
    // long case the leg went home whenever it stood just past 24 and back to far as soon as it was 23.8, every 3 s)
    const wayShot = dest !== undefined && ((c.rules.shooterWay && c.low()) || (c.rules.backHome && !c.carriesBlade())) && c.shooterOnWay(me, dest.to, SHOOTER_WAY);
    if (wayShot && !ep.wayShotSaid) {
      ep.wayShotSaid = true; // said once an episode
      c.log.info(`flee: an archer or a witch within ${SHOOTER_WAY} of the way to ${dest.kind}: staying out at health ${c.health().toFixed(1)}`);
    }
    // `followRun`: with no blade, not home while an archer follows within FLEE_SCAN + 8: the way home turns the
    // body back towards it (in the A/B traces 34 `home` legs in 17 runs, the pillager a median 13 behind, each turned back
    // to `far` after about 15 ticks), and home is where it would follow the bot to. nor while the way home passes
    // within 24 of one (archerNearWay: one 24 to 26 off towards home let the leg start and walk back within 24 of it)
    const follows = dest !== undefined && c.rules.followRun && !c.carriesBlade() ? c.archerNearWay(me, dest.to) : undefined;
    // `followHome`: with home ahead (every archer behind the bot), the home leg is open, its doors closed behind
    const ahead = dest !== undefined && c.rules.followHome && !c.carriesBlade() && c.homeAhead(me, dest.to);
    if (ahead && !ep.aheadSaid) {
      ep.aheadSaid = true; // said once an episode
      c.log.info(`flee: ${dest.kind} ahead of every archer (health ${c.health().toFixed(1)}): home, closing the doors behind`);
    }
    if (follows && !ep.followSaid) {
      ep.followSaid = true; // said once an episode
      c.log.info(`flee: ${bareType(follows.type)} following at ${dist(entityFeet(follows), me).toFixed(1)}: not to ${dest!.kind} while it is within ${FLEE_SCAN + 8} of the way`);
    }
    const phase = fleeLeg({
      phase: ep.phase,
      dest: dest !== undefined,
      nearest,
      homeOk,
      farEnough: dist(ep.start, me) >= FLEE_FAR, // far enough: home around the threat
      sinceLeg: now - (ep.legAt ?? 0),
      homeOkMs: ep.homeOkAt === undefined ? 0 : now - ep.homeOkAt,
      hold: c.rules.legHold,
      homeShot: !ahead && ((dest !== undefined && c.rules.shooterHome && c.shooterNear(dest.to, SHOOTER_HOME)) || wayShot || follows !== undefined),
    });
    if (phase !== ep.phase) ep.legAt = now;
    if (c.rules.shooterHome && dest && !ep.homeShotSaid && c.shooterNear(dest.to, SHOOTER_HOME)) {
      ep.homeShotSaid = true; // said once an episode
      c.log.info(`flee: an archer or a witch within ${SHOOTER_HOME} of ${dest.kind}: not running there while it stays`);
    }
    if (phase !== ep.phase) c.log.info(`flee: ${ep.phase} -> ${phase}${phase === 'home' && dest ? ` (${dest.kind} clear)` : ''}, nearest threat ${nearest === Infinity ? '-' : nearest.toFixed(1)}`);
    ep.phase = phase;
    // (re)plan: a new leg, the last walk ended, or (checked every 2 s while running away) the nearest
    // threat gained on us since the plan. A plan that still works is kept: every new goto stops the body
    // for a moment, and a chasing zombie is almost as fast as a sprinting bot.
    // from an archer that follows a bot with no blade, a long far leg (`followRun`), the
    // sprint-jump (a bot with a blade, the live kit among them, flees as before: none of it measured on its rows)
    const archer = phase !== 'home' && (c.rules.followRun || c.rules.sprintJump) && !c.carriesBlade() ? c.followingArcher(me) : undefined;
    const longLeg = phase === 'far' && archer !== undefined && c.rules.followRun && !ep.runShort;
    const key = phase === 'home' && dest ? `home:${dest.to.x},${dest.to.y},${dest.to.z}` : `${phase}${longLeg ? ':long' : ''}`;
    if (key === ep.goalKey && this.walking && (phase === 'home' || now - ep.planAt < FLEE_REPLAN_MS || nearest >= ep.planNearest - 1)) {
      if (phase !== 'home' && now - ep.planAt >= FLEE_REPLAN_MS) {
        ep.planAt = now; // checked: keep the plan, look again in 2 s
        ep.planNearest = Math.min(ep.planNearest, nearest);
      }
      return;
    }
    if (now < ep.stallUntil) return; // the last leg found no way: stand (guard defends in place), plan again shortly
    ep.goalKey = key;
    ep.planAt = now;
    ep.planNearest = nearest;
    // `healHome`: a far leg keeps within FLEE_TETHER of home, or of where the flight began if that was farther
    // (sideways or nearer, never farther out); a tethered leg that finds no way drops the tether for the episode
    const home = c.d.home();
    const tether = phase === 'far' && c.rules.healHome && home && !ep.untethered && Math.hypot(home.x + 0.5 - ep.start.x, home.z + 0.5 - ep.start.z) <= HEAL_FAR ? { x: home.x + 0.5, z: home.z + 0.5, r: Math.max(FLEE_TETHER, Math.hypot(home.x + 0.5 - ep.start.x, home.z + 0.5 - ep.start.z)) } : undefined;
    const goal: NavGoal =
      phase === 'home' && dest
        ? { type: 'block', p: dest.to }
        : { type: 'runAway', from: () => c.threatsNear(c.position(), FLEE_SCAN + 8), r: longLeg ? followRunRadius(nearest) : fleeRadius(phase === 'far' ? 'far' : 'away', nearest, c.rules.fleeLong), ...(tether ? { tether } : {}), ...(this.wetEp !== ep ? { dry: true } : {}) };
    const dry = goal.type === 'runAway' && goal.dry === true; // Track RF16: on land while there is land

    if (longLeg && !ep.longSaid) {
      ep.longSaid = true; // said once an episode
      c.log.info(`flee: a long leg from ${bareType(archer.type)} at ${dist(entityFeet(archer), me).toFixed(1)} (to ${followRunRadius(nearest).toFixed(0)} from it)`);
    }
    const jump = phase === 'far' && archer !== undefined && c.rules.sprintJump && c.food() > SPRINT_JUMP_FOOD;
    const legOpts: GotoOptions = { timeoutTicks: 1200, sprint: true, urgent: true, ...(jump ? { sprintJump: true } : {}), ...(phase === 'home' && ahead ? { closeDoors: true } : {}) }; // urgent: no wait at a clear pen gate (a crowded one: navigator.ts gateWait)
    if (c.rules.fleeNoFall) legOpts.hurtFalls = false; // Track M12: no fall that costs health on the run
    const id = ++this.gotoId;
    this.walking = true;
    void c.mover.goto(goal as Goal, legOpts).then((r) => {
      if (id !== this.gotoId || t !== this.token) return;
      this.walking = false;
      const e = this.ep;
      if (!e) return;
      if (r.ok) e.panics = 0;
      if (e.phase === 'home' && r.ok) {
        this.end('arrived', 10_000);
        return;
      }
      if (!r.ok && r.reason !== 'interrupted') {
        c.log.info(`flee: ${e.phase} leg ${r.reason}`);
        if (dry && r.reason === 'unreachable') {
          // (Track RF16: no dry place that far: the legs of this flight may end in water)
          this.wetEp = e;
          e.goalKey = '';
          return;
        }
        e.stallUntil = performance.now() + 1000;
        // a long leg not found: the usual legs for the rest of the flight

        if (e.phase === 'far' && r.reason === 'unreachable' && tether) {
          e.untethered = true; // no way within the tether: the leg as before
          c.log.info(`flee: no far leg within ${Math.round(tether.r)} of home: untethered for this flight`);
        } else if (e.phase === 'far' && r.reason === 'unreachable' && longLeg) e.runShort = true;
        else if (e.phase === 'far' && r.reason === 'unreachable') e.cornered = true; // no farther place: home around the threat next
        if (e.phase !== 'home' && c.threatsNear(c.position(), 8).length > 0) {
          if (++e.panics > 3 && c.threatsNear(c.position(), 4).length > 0) {
            this.cornered = true;
            this.failedAt = performance.now(); // the next floor
            this.end('cornered (no way away, a threat within 4): defending', 3000);
            return;
          }
          // no plan from here (often: knocked into the air): 15 ticks straight away by hand, then plan again
          e.stallUntil = 0;
          this.panic = 15;
          return;
        }
      }
      e.goalKey = ''; // the next step plans again
    });
  }

  /** Track M13: the shell's blocks are being placed or dug (the reflex keeps the hand as it is meanwhile). */
  get building(): boolean {
    return this.sealing !== undefined;
  }

  /** Track M13: the episode's shell record, made the first time (why it walls in, the nearest hostile, the health then). */
  private shellFor(ep: NonNullable<FleeProcess['ep']>, me: Vec3): Shell {
    const c = this.c;
    return (ep.shell ??= { why: c.shellWhy(me), near: nearText(c.shellWatch(me)), healthIn: c.health(), placed: [], repairs: 0, feet: { x: Math.floor(me.x), y: Math.floor(me.y + 1e-3), z: Math.floor(me.z) }, dim: c.d.world.self.dimension });
  }

  /**
   * Track RF33 (every tick, controlled or not): a shell whose body is no longer at it (shellLeftBehind: a teleport, a
   * respawn, a portal) is left behind: the episode ends, its record dropped, nothing of it dug. RC33: the shell sealed in
   * the Nether opened 14 s after a teleport home and dug the owner's barrel beside the body there.
   */
  shellGuard(): void {
    const ep = this.ep;
    const shell = ep?.shell;
    if (!ep || !shell || (ep.phase !== 'seal' && ep.phase !== 'sealed' && ep.phase !== 'unseal')) return;
    const c = this.c;
    const why = shellLeftBehind(shell, c.position(), c.d.world.self.dimension);
    if (!why) return;
    c.log.warn(`floor: the shell is left behind (${why}): its record dropped, nothing of it dug`);
    c.d.metrics?.inc('pve.seal.leftBehind');
    if (shell.said) c.tell?.(`left my shell behind (${why}): its blocks stay there`);
    this.end(`the shell left behind (${why})`, 0);
  }

  /** Track M13: into the shell from a run or a dodge (running is not working, or the shell is the better move). */
  private intoShell(ep: NonNullable<FleeProcess['ep']>, t: number, now: number, me: Vec3, how: string): void {
    const c = this.c;
    const shell = this.shellFor(ep, me);
    c.log.warn(`floor: seal in (health ${c.health().toFixed(1)} ${how}, ${shell.why})`);
    c.floorUsed('seal');
    if (this.walking && c.mover.nav.busy) c.mover.cancel();
    this.walking = false;
    this.panic = 0;
    c.d.loop.release();
    ep.dodge = undefined;
    ep.phase = 'seal';
    this.sealStep(ep, t, now, me);
  }

  /**
   * the seal-in (Track M13, docs/dev/pve.md "The seal-in"). `seal`: place the shell (skills/survival/seal.ts), standing
   * still; `sealed`: eat and watch (shellWatch), built again after a hit through a cell that came open (SHELL_REPAIRS),
   * opened once shellExit says so: the side away from the mobs (a dug-in shell through its roof); `unseal`: the rest of
   * the shell dug (only blocks a carried tool harvests) and its blocks picked up while the watch stays clear, then one
   * line: why it came out, how long it was in, the health before and after, the blocks picked up.
   */
  private sealStep(ep: NonNullable<FleeProcess['ep']>, t: number, now: number, me: Vec3): void {
    const c = this.c;
    if (ep.phase === 'seal') {
      if (this.sealing) return;
      const deps = c.sealDeps();
      if (!deps) {
        this.end('seal: no placer', 3000);
        return;
      }
      this.sealAt = now;
      this.shellFor(ep, me);
      // stand still where the shell goes: no walk, no fight moving the body (a debug run on bds-gaunt dug the first two
      // cells of a dig-in and was 3 blocks off it for the third: guard's fight was still walking)
      if (c.mover.nav.busy) c.mover.cancel();
      this.walking = false;
      this.panic = 0;
      c.combat.cancel();
      c.d.loop.setCommand({ forward: 0, strafe: 0, sprint: false, jump: false, sneak: false });
      const at = { ...me };
      const off = (): boolean => Math.hypot(c.position().x - at.x, c.position().z - at.z) > 1.5; // knocked off the spot (an arrow moves it about half a block)
      this.sealing = seal(deps, () => t !== this.token || this.ep !== ep || off()).then(
        (r) => {
          this.sealing = undefined;
          if (t !== this.token || this.ep !== ep) return;
          const shell = this.shellFor(ep, c.position());
          // Track RF33: each cell with the block it now holds (the one placed), and where the shell stands
          for (const p of r.placed) shell.placed.push({ ...p, name: deps.block?.(p.x, p.y, p.z)?.replace(/^minecraft:/, '') });
          const at = c.position();
          shell.feet = { x: Math.floor(at.x), y: Math.floor(at.y + 1e-3), z: Math.floor(at.z) };
          shell.dim = c.d.world.self.dimension;
          const tries = (ep.seal?.tries ?? 0) + 1;
          ep.seal = { placed: (ep.seal?.placed ?? 0) + r.placed.length, open: r.open, reason: r.reason, tries, openCells: r.openCells };
          // a shell left open (the body knocked off its cell, a cell that would not take a block, a dig-in that stopped)
          // is built again from where the body is, once; an open shell is no shelter from arrows
          if (!r.ok && tries < SEAL_TRIES) {
            c.log.warn(`floor: the shell is open (${r.open} cell(s)${r.reason ? `, ${r.reason}` : ''}), building it again`);
            return;
          }
          // Track M13: a dig-in whose digging stopped is still no hole after that, no shelter: the episode ends and the other
          // floors act (on bds-gaunt three stone-kit bots stood 6 to 9 s in a `sealed` dig-in whose first dig had timed out
          // and died there to the arrows). A hole dug to its depth whose roof is open stays (a shot from straight over it only).
          if (!r.ok && r.dugIn && r.reason) {
            this.end(`the shell did not go up (${r.reason})`, 0);
            return;
          }
          // Track M14: a surface shell with a wall cell open is no shell either: the episode ends and the other floors act
          // (run, the elytra flee, fight), and nothing says it walled in (on the Realm the walled-in line was said with 9 of
          // its 11 cells open, and the bot stood 71 s in the open as if walled in). Only the roof may stay open (what comes
          // over the walls: a spider, an arrow from high up), and the line says so.
          const grid = targeting.gridOf(c.mover);
          const gaps = r.dugIn
            ? undefined
            : shellGaps(c.position(), deps.solid, (x, y, z) => {
                const b = grid?.cls(x, y, z);
                return b === undefined ? undefined : b.boxes.length > 0 && b.top >= 0.5;
              });
          if (gaps && gaps.walls.length > 0) {
            const open = openCellsText(r) || gaps.walls.map((p) => `${p.x} ${p.y} ${p.z}`).join(', ');
            c.log.warn(`floor: the shell did not close (${gaps.walls.length} of 8 wall cell(s) open: ${open}), health ${c.health().toFixed(1)}: the other floors`);
            c.d.metrics?.inc('pve.seal.open');
            this.end('the shell did not close', 0);
            return;
          }
          ep.phase = 'sealed';
          ep.sealedAt ??= performance.now();
          ep.dugIn = r.dugIn;
          c.log.warn(`floor: sealed in (${r.placed.length} placed${r.open ? `, ${r.open} cell(s) open` : ''}${r.reason ? `, ${r.reason}` : ''}), health ${c.health().toFixed(1)}`);
          if (!shell.said) {
            shell.said = true;
            shell.healthIn = c.health(); // (the health once it is up: a shell built under fire is entered lower)
            c.tell?.(`walled myself in at health ${hpText(shell.healthIn)} of 20 (${shell.why}${shell.near === NOTHING_NEAR ? '' : `; ${shell.near}`})${gaps?.roof ? ', the roof open' : ''}: I come out once they are gone`);
          }
        },
        (e: unknown) => {
          this.sealing = undefined;
          c.log.warn(`floor: seal failed: ${e instanceof Error ? e.message : String(e)}`);
          if (this.ep === ep) this.end('seal failed', 3000);
        },
      );
      return;
    }
    if (this.sealing || ep.phase !== 'sealed') return;
    const shell = this.shellFor(ep, me);
    // sealed: eat (whatever is near: the shell is between), stay still. Track M15 (W5): a bite only when it keeps every
    // point (or brings the regeneration back at low health), one food kept for the way home; and not in the step that
    // opens the shell (on the Realm a bite fetched into the hotbar as the first dig began: the dig timed out)
    const bite = (): void => {
      const kit = c.kit?.();
      const item = kit && !(kit as { busy?: boolean }).busy ? c.waitBite(SHELL_KEEP_FOOD) : undefined;
      if (!kit || !item) return;
      void kit.eat({ item }).then((r) => {
        if (r.ok && this.ep === ep) {
          ep.bites++;
          c.floorUsed('eat');
        }
      });
    };
    const at = ep.sealedAt ?? now;
    const watch = c.shellWatch(me);
    if (watch.length > 0) shell.clearSince = undefined;
    else shell.clearSince ??= now;
    const deps = c.sealDeps();
    // a hit through a cell that came open (a blast, a block a mob stood in) with a hostile in the watch: built again
    if (deps && !ep.dugIn && watch.length > 0 && shell.repairs < SHELL_REPAIRS && c.hitWithin(1500) && sealCells(me, deps.solid).length > 0) {
      shell.repairs++;
      c.log.warn(`floor: hit in the shell (health ${c.health().toFixed(1)}, ${nearText(watch)}): building it again`);
      if (ep.seal) ep.seal.tries = 0;
      ep.phase = 'seal';
      return;
    }
    const exit = shellExit({
      clearMs: shell.clearSince === undefined ? undefined : now - shell.clearSince,
      heldMs: now - at,
      health: c.health(),
      mark: c.carryOnHealth(),
      player: watch.length === 0 && c.playerNear(me, SHELL_PLAYER_NEAR),
      canHeal: c.canHeal(),
    });
    if (!exit) {
      bite();
      return;
    }
    // a dug-in shell opens through its roof (the cell over the head); the walk out is the next goto's. Track RF33: only
    // the shell's own blocks (shellOwns: the cell it placed, the block it put there still standing); a side with anything
    // else in it is never the one opened (none such: the take-down below digs what is its own)
    const own = (p: Vec3): boolean => deps !== undefined && shellOwns(shell, p, deps.block?.(p.x, p.y, p.z), deps.solid(p.x, p.y, p.z));
    const free = (p: Vec3): boolean => deps?.solid(p.x, p.y, p.z) === false && !deps.block?.(p.x, p.y, p.z)?.match(/(^|:)(lava|fire|soul_fire)$/);
    const side = (ep.dugIn ? [{ x: Math.floor(me.x), y: Math.floor(me.y + 1e-3) + 2, z: Math.floor(me.z) }] : openSide(me, watch.map((w) => entityFeet(w.e)), (p) => own(p) || free(p))).filter(own);
    const healthIn = shell.healthIn;
    const inS = (now - at) / 1000;
    const why =
      exit === 'player'
        ? 'the mobs are gone and a player is here'
        : exit === 'clear'
          ? 'the mobs are gone'
          : exit === 'noheal'
            ? 'the mobs are gone (nothing left to eat, so no more healing in there)'
            : `${nearText(watch)} still about after ${durationText(inS)}, with the health to carry on`;
    c.log.info(`floor: opening the shell (${exit}, health ${c.health().toFixed(1)}, after ${inS.toFixed(0)} s${watch.length ? `, ${nearText(watch)}` : ''})`);
    const before = sealItems(c.d.world.inventory.slots).total;
    this.sealing = (async () => {
      let opened = 0;
      for (const p of side) {
        // (Track RF33: asked again before each dig: the episode may have ended, the body moved, the block changed)
        if (this.ep !== ep || !own(p) || shellLeftBehind(shell, c.position(), c.d.world.self.dimension)) break;
        if ((await deps!.dig(p).catch(() => undefined))?.ok) opened++;
      }
      if (this.ep !== ep) return;
      const healthOut = c.health();
      // out: the take-down (the rest of the shell, while nothing is in the watch), then the line. Track M15 (F1): a dug-in
      // shell's roof and every block the episode placed are in its list (the doorway whose dig failed too: tried again)
      ep.phase = 'unseal';
      const down = exit === 'held' || !deps ? { stopped: undefined, dug: 0 } : await this.takeDown(ep, shell, deps);
      // Track M14: the drops of every block dug out (the doorway's too) picked up, and the count waits for them: a pickup
      // comes a moment after its dig (on the Realm `0 block(s) picked up` was said and the doorway's cobblestone came 1 s later)
      const dug = opened + down.dug;
      if (dug > 0 && exit !== 'held') {
        if (this.ep === ep && c.shellWatch(c.position()).length === 0) await c.collectShell().catch(() => undefined);
        const loop = c.d.loop;
        for (let i = 0; i < SHELL_PICKUP_WAIT_TICKS && sealItems(c.d.world.inventory.slots).total - before < dug; i += 5) await (loop.waitTicks ? loop.waitTicks(5) : new Promise((res) => setTimeout(res, 250)));
      }
      const got = Math.max(0, sealItems(c.d.world.inventory.slots).total - before);
      // Track M15 (F1): what stands is read from the world after (the Realm said `0 left` with a cobblestone standing)
      const left = exit === 'held' || !deps ? 0 : this.shellLeft(shell, deps).length;
      const stopped = left > 0 ? (down.stopped ?? 'still standing') : undefined;
      const blocks = exit === 'held' ? '; the rest of the shell stays up' : shellBlocksText(got, left, stopped);
      c.log.info(`floor: out of the shell (${exit}): ${got} block(s) picked up, ${left} left${stopped ? ` (${stopped})` : ''}`);
      c.tell?.(`out of my shell after ${durationText(inS)}: ${why}; health ${hpText(healthIn)} -> ${hpText(healthOut)} of 20${blocks}`);
    })().finally(() => {
      this.sealing = undefined;
      if (this.ep === ep) this.end('unsealed', 2000);
    });
  }

  /** Track M15 (F1): the cells the shell placed that hold a shell block now (the world's word), the column under the feet too. */
  private shellLeft(shell: Shell, deps: SealDeps): Vec3[] {
    const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
    const seen = new Set<string>();
    if (shellLeftBehind(shell, this.c.position(), this.c.d.world.self.dimension)) return []; // (Track RF33: not here)
    return shell.placed
      .filter((p) => {
        if (seen.has(key(p))) return false;
        seen.add(key(p));
        return shellOwns(shell, p, deps.block?.(p.x, p.y, p.z), deps.solid(p.x, p.y, p.z));
      })
      .map((p) => ({ x: p.x, y: p.y, z: p.z }));
  }

  /**
   * Track M13: the shell's blocks dug (the cells it placed that still hold a shell block, the column under the feet left
   * alone), nearest first, each only with a carried tool that harvests it (`requireHarvest`: no stone broken by hand for
   * nothing), stopped by a hostile in the watch or a hit (the shell stays round the body then); the drops picked up within
   * SHELL_PICKUP_R. Track M15 (F1): every cell the episode placed (a dug-in shell's roof, a doorway whose dig failed); a dig
   * that failed for a moment (a timeout, the digger busy) is tried again, TAKEDOWN_TRIES in all, each after a bite under
   * way has ended; `stopped` names why blocks stay: a mob came, the bot was hurt, no tool digs them, a dig failed N times.
   */
  private async takeDown(ep: NonNullable<FleeProcess['ep']>, shell: Shell, deps: SealDeps): Promise<{ stopped: string | undefined; dug: number }> {
    const c = this.c;
    const me = c.position();
    const fx = Math.floor(me.x);
    const fy = Math.floor(me.y + 1e-3);
    const fz = Math.floor(me.z);
    const under = (p: Vec3): boolean => p.x === fx && p.z === fz && p.y < fy;
    const cells = this.shellLeft(shell, deps);
    const far = (p: Vec3): number => Math.hypot(p.x + 0.5 - me.x, p.y - fy, p.z + 0.5 - me.z);
    cells.sort((a, b) => far(a) - far(b));
    // (Track RF33: the shell's own block still standing, the body still at the shell, before each dig)
    const ours = (p: Vec3): boolean => shellOwns(shell, p, deps.block?.(p.x, p.y, p.z), deps.solid(p.x, p.y, p.z)) && !shellLeftBehind(shell, c.position(), c.d.world.self.dimension);
    const health0 = c.health();
    const loop = c.d.loop;
    const wait = (n: number): Promise<void> => (loop.waitTicks ? loop.waitTicks(n) : new Promise((res) => setTimeout(res, n * 50)));
    let dug = 0;
    let noTool = 0;
    let failed = 0;
    let unreachable = 0;
    let underFeet = 0;
    for (const p of cells) {
      if (under(p)) {
        underFeet++; // the ground the body stands on
        continue;
      }
      for (let k = 0; k < TAKEDOWN_TRIES && ours(p); k++) {
        if (this.ep !== ep) return { stopped: 'stopped', dug };
        const w = c.shellWatch(c.position());
        if (w.length > 0) return { stopped: `${nearText(w)} came`, dug };
        if (c.health() < health0 - TAKEDOWN_HURT) return { stopped: 'I was hurt', dug };
        // a bite under way holds the hand (the dig would run with the food in it and time out)
        for (let i = 0; i < TAKEDOWN_BITE_WAIT_TICKS && ((c.kit?.() as { busy?: boolean } | undefined)?.busy ?? false); i += 2) await wait(2);
        const r: { ok: boolean; reason?: string } = c.mover.dig ? await c.mover.dig(p, { requireHarvest: true }).catch((e: unknown) => ({ ok: false, reason: e instanceof Error ? e.message : String(e) })) : { ok: false, reason: 'no digger' };
        if (r.ok) {
          dug++;
          break;
        }
        if (r.reason === 'no_tool') {
          noTool++;
          break;
        }
        if (r.reason === 'unreachable' || r.reason === 'unbreakable' || r.reason === 'unloaded') {
          unreachable++;
          break;
        }
        if (r.reason === 'no_block') break;
        c.log.info(`floor: take-down dig ${p.x} ${p.y} ${p.z} failed (${r.reason ?? '?'}), try ${k + 1} of ${TAKEDOWN_TRIES}`);
        if (k + 1 >= TAKEDOWN_TRIES) failed++;
        else await wait(4);
      }
    }
    const stopped = noTool ? 'no tool of mine digs them up' : failed ? `a dig failed ${TAKEDOWN_TRIES} times` : unreachable ? 'out of my reach' : underFeet ? 'the ground under my feet' : undefined;
    return { stopped, dug };
  }

  /** Eat below health 10 when every hostile is at least 8 blocks away (the kit's eat; one at a time). */
  private maybeEat(nearest: number): void {
    const c = this.c;
    const kit = c.kit?.();
    const ep = this.ep;
    // below 10; or while recovering with food under 18 (no natural regeneration without it: the bot stayed at 12 health for minutes)
    // `healHome`: under the recovery mark with food under 18 too (no regeneration at food 17 or less)
    const healBite = c.rules.healHome && c.health() < regenMark(c.fleeHealth + FLEE_RECOVER) && c.food() < 18;
    const hungry = c.health() < FLEE_EAT_BELOW || (this.recovering() && c.food() < 18) || healBite || c.food() <= FOOD_SPRINT_EAT; // before the food stops the sprint
    if (!kit || !ep || !hungry || nearest < FLEE_EAT_CLEAR || c.food() >= 20) return;
    if ((kit as { busy?: boolean }).busy) return;
    if (c.biteHeld(c.position())) {
      // `poisonBite`, said once an episode
      if (!ep.biteHeldSaid) c.log.info(`flee: no bite while poisoned with an archer or a witch within ${FLEE_SCAN + 8} (health ${c.health().toFixed(1)}, food ${c.food()})`);
      ep.biteHeldSaid = true;
      return;
    }
    // Track M15 (W5): the bite that keeps every point (eat.ts boundedBite); at food FOOD_SPRINT_EAT or under, the best
    // one (the sprint first)
    const item = c.food() <= FOOD_SPRINT_EAT ? undefined : c.waitBite();
    if (c.food() > FOOD_SPRINT_EAT && !item) return;
    void kit.eat(item ? { item } : {}).then((r) => {
      if (r.ok && this.ep === ep) {
        ep.bites++;
        c.floorUsed('eat');
      }
    });
  }

  private holdAutoEat(): void {
    const kit = this.c.kit?.();
    if (!kit || this.heldAutoEat) return;
    this.heldAutoEat = { had: 'autoEat' in kit.overrides, value: kit.overrides.autoEat };
    kit.overrides.autoEat = false;
  }

  private releaseAutoEat(): void {
    const kit = this.c.kit?.();
    const h = this.heldAutoEat;
    this.heldAutoEat = undefined;
    if (!kit || !h) return;
    if (h.had) kit.overrides.autoEat = h.value;
    else delete kit.overrides.autoEat;
  }

  protected halt(): void {
    this.gotoId++;
    this.walking = false;
    if (this.panic > 0 || this.ep?.phase === 'dodge') {
      this.panic = 0;
      this.c.d.loop.release();
    }
    if (this.ep?.phase === 'dodge') {
      this.ep.dodge = undefined;
      this.ep.phase = 'away'; // a resume plans again (the dodge comes back in the next step when it still holds)
    }
    if (this.c.mover.nav.busy) this.c.mover.cancel();
  }

  cancelEpisode(): void {
    if (!this.ep) return;
    this.token++;
    if (this.controlled && this.c.mover.nav.busy) this.c.mover.cancel();
    this.walking = false;
    this.ep = undefined;
    this.releaseAutoEat();
    this.yieldControl();
  }

  protected override reset(): void {
    this.ep = undefined;
    this.walking = false;
    this.releaseAutoEat();
  }

  behaviour(): string {
    return 'fleeing';
  }

  status(): ProcessStatus {
    const ep = this.ep;
    if (!ep) return { line: 'flee: watching' };
    const left = this.controlled ? navRemaining(this.c.mover.nav, this.c.position()) : undefined;
    if (ep.phase === 'seal') return { line: 'walling myself in (mobs)' };
    if (ep.phase === 'unseal') return { line: 'taking my shell down' };
    if (ep.phase === 'sealed') {
      // Track M13: what it waits for in there, in plain words
      const w = this.c.shellWatch(this.c.position());
      const mark = this.c.carryOnHealth();
      return { line: w.length ? `walled in, waiting for the mobs to go (${nearText(w)})` : this.c.health() < mark ? `walled in, healing to health ${mark} before I come out` : 'walled in, coming out' };
    }
    const where = ep.phase === 'home' && ep.dest ? `to ${ep.dest.kind} ${ep.dest.to.x} ${ep.dest.to.y} ${ep.dest.to.z}` : ep.phase === 'far' ? `away (up to ${FLEE_FAR})` : `away (${FLEE_AWAY})`;
    return { line: `fleeing ${where}${left !== undefined && ep.phase === 'home' ? `, ${plural(Math.round(left), 'block')} left` : ''}`, etaS: ep.phase === 'home' ? etaFor(left, this.c.mover.nav.lastReport, true) : undefined };
  }
}

/**
 * The caught rule (FLEE_CAUGHT_RANGE / FLEE_CAUGHT_MS): updates `ep.caughtSince` with the nearest threat's
 * distance; true once one has stayed that close for FLEE_CAUGHT_MS and hit the bot within that time.
 */
export function fleeCaught(ep: { caughtSince: number | undefined }, now: number, nearest: number, lastHitAt: number | undefined): boolean {
  if (nearest > FLEE_CAUGHT_RANGE) {
    ep.caughtSince = undefined;
    return false;
  }
  ep.caughtSince ??= now;
  return now - ep.caughtSince >= FLEE_CAUGHT_MS && lastHitAt !== undefined && lastHitAt >= ep.caughtSince;
}

/**
 * Home is clear of the threats: each one's bearing from the bot is more than FLEE_HOME_ANGLE degrees
 * off the bearing to home, or it is farther away than home.
 */
export function homeClear(me: Vec3, home: Vec3, threats: readonly Vec3[]): boolean {
  const hx = home.x + 0.5 - me.x;
  const hz = home.z + 0.5 - me.z;
  const hd = Math.hypot(hx, hz);
  if (hd < 1e-3) return true;
  for (const t of threats) {
    const tx = t.x - me.x;
    const tz = t.z - me.z;
    const td = Math.hypot(tx, tz);
    if (td > hd) continue;
    if (td < 1e-3) return false;
    const cos = (hx * tx + hz * tz) / (hd * td);
    const deg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    if (deg <= FLEE_HOME_ANGLE) return false;
  }
  return true;
}

/** Guard fight (60, or 85 when defending in place): fight, pick up the drops, then maybe walk home. */
class GuardProcess extends BaseProcess {
  readonly name = 'guard';
  readonly kind = 'auto' as const;
  protected override persistent = true;
  private ep: { e: EntityInfo; type: string; inPlace: boolean; phase: 'fight' | 'collect' | 'hold'; work?: boolean; since?: number } | undefined;
  private pick: { e: EntityInfo; inPlace: boolean; work?: boolean; hold?: boolean } | undefined;
  /** `workGuard`: fights started for a job at work with guard off. */
  workFights = 0;
  /** `workGuard`: holds begun (the work stood still for a witch fought and not dead). */
  workHolds = 0;
  /** the witch the last hold line was said for (one line a hold, not one a step). */
  private heldSaid: bigint | undefined;
  private readonly c: PveController;

  constructor(c: PveController) {
    super();
    this.c = c;
  }

  get priority(): number {
    return (this.ep?.inPlace ?? this.pick?.inPlace) ? PRIORITY.defend : PRIORITY.guard;
  }

  /** the mob type the guard fight went for (no namespace), undefined when not fighting. */
  get fighting(): string | undefined {
    return this.ep?.phase === 'fight' ? bareType(this.ep.type) : undefined;
  }

  /**
   * Track BW3: the sword's mob for the bow's rule (bowMay): the fight under way (`fighting`), else the mob picked this round
   * (not a work hold); where the world has it now.
   */
  get sword(): { e: EntityInfo; fighting: boolean } | undefined {
    const now = (e: EntityInfo): EntityInfo => this.c.d.world.entities.get(e.runtimeId) ?? e;
    if (this.ep) {
      if (this.ep.phase === 'fight') return { e: now(this.ep.e), fighting: true };
      // Track BW4: the walk to a kill's drops: guard's next mob is still the sword's (between two kills)
      const n = this.ep.phase === 'collect' ? this.c.guardNext(this.ep.e.runtimeId) : undefined;
      return n ? { e: n, fighting: false } : undefined;
    }
    if (this.pick && !this.pick.hold) return { e: now(this.pick.e), fighting: false };
    // Track BW4: a fight just ended and guard has not picked its next mob yet (a path probe under way): still the sword's
    const n = performance.now() - this.endedAt < GUARD_NEXT_MS ? this.c.guardNext() : undefined;
    return n ? { e: n, fighting: false } : undefined;
  }
  /** Track BW4: when guard's last fight ended (performance.now()). */
  private endedAt = -Infinity;

  override wants(): boolean {
    if (this.ep) return true;
    this.pick = undefined;
    const c = this.c;
    if (!c.guard.on) {
      // `workGuard`: guard off, a job at work: the archer that shoots at it or the witch near it, by this fight
      if (c.flyHandover()) return false;
      const me = c.position();
      const w = c.workThreat(me);
      if (w) this.pick = { e: w, inPlace: false, work: true };
      else {
        // a witch fought for the work and not dead: the work stands still while she is held (heldWorkWitch)
        const h = c.heldWorkWitch(me);
        if (h) this.pick = { e: h, inPlace: false, work: true, hold: true };
        else this.heldSaid = undefined;
      }
      return this.pick !== undefined;
    }
    // a kill job fights already (unless !pause holds it)
    if (!c.processes.paused && c.processes.find('kill').length > 0) return false;
    if (c.flyHandover()) return false; // the elytra flee's takeoff has the body
    c.pathReach.prune(); // drop stale probe verdicts
    this.pick = c.pickThreat(c.position(), c.low());
    // `followHome`: no fist chase of an archer (it backs off and shoots from 2 to 5 blocks); in place it is struck
    if (this.pick && !this.pick.inPlace && c.rules.followHome && !c.carriesBlade() && DUEL_ARCHERS.has(bareType(this.pick.e.type))) this.pick = undefined;
    return this.pick !== undefined;
  }

  protected run(t: number): void {
    const c = this.c;
    const pick = this.pick;
    if (!pick) return;
    const { e, inPlace } = pick;
    const work = pick.work === true;
    if (pick.hold) {
      // stand the work still a moment (the reflex still strikes in reach), then ask again: a fight, the hold, or the work
      this.ep = { e, type: e.type, inPlace: false, phase: 'hold', work: true };
      if (c.mover.nav.busy) c.mover.cancel();
      if (this.heldSaid !== e.runtimeId) {
        this.heldSaid = e.runtimeId;
        this.workHolds++;
        c.d.metrics?.inc('pve.workHold');
        c.log.info(`guard: holds the work: witch #${e.runtimeId} ${dist(entityFeet(e), c.position()).toFixed(1)} off was fought and is not dead (workGuard)`);
      }
      setTimeout(() => {
        if (t !== this.token) return;
        this.ep = undefined;
        this.yieldControl();
      }, 250);
      return;
    }
    const ep = { e, type: e.type, inPlace, phase: 'fight' as 'fight' | 'collect' | 'hold', work };
    this.ep = ep;
    c.stats.guardTriggers++;
    c.d.metrics?.inc('pve.guard');
    if (work) {
      this.workFights++;
      c.d.metrics?.inc('pve.workGuard');
    }
    const archerAtHome = c.low() && c.archerDuelTarget(c.position())?.runtimeId === e.runtimeId;
    const rush = !inPlace && c.witchRushes(e, c.position());
    if (rush) c.d.metrics?.inc('pve.witchRush');
    const d = dist(entityFeet(e), c.position());
    c.log.info(`guard: ${bareType(e.type)} #${e.runtimeId} ${work ? `${d.toFixed(1)} off ${bareType(e.type) === 'witch' ? 'near the work' : 'shooting at the work'} (workGuard)` : inPlace ? 'within reach (defending in place)' : `within ${c.guardRadius} blocks`}, fighting${archerAtHome ? ` (the archer at home, health ${c.health().toFixed(1)}: not standing in its line)` : ''}${rush ? ' (a rush: before her next throw)' : ''}`);
    const opts: FightOptions = inPlace ? { approach: false, maxRange: 5, outOfRangeTicks: 20, timeoutTicks: 600 } : { maxRange: c.guardRadius + CHASE_EXTRA, ...(rush ? { rush: true } : {}) };
    // Track RF5: where the fight started decides the walk home after it (guardWalksHome): a chase out of the home area
    // that ended past it left the idle bot there, and the next fights from there took it farther (57 blocks out, live)
    const home0 = c.d.home();
    const start = c.position();
    const startedHome = home0 !== undefined && dist(start, { x: home0.x + 0.5, y: home0.y, z: home0.z + 0.5 }) <= c.guardRadius + CHASE_EXTRA;
    const held = c.junkSnapshot(); // what the fight and its collect pick up is judged against this
    // Track RF64 (Realm check 60: a pen gate stood open 64 ticks while the guard fought in its gateway): a gate a walk
    // left open (the job's walk this fight took over) is shut first; none open: the fight starts at once as before
    const shut = c.gateLeft?.(() => t !== this.token);
    const fight: Promise<FightResult | undefined> = shut ? shut.catch(() => 0).then(() => (t === this.token ? c.combat.fight(e.runtimeId, opts) : undefined)) : c.combat.fight(e.runtimeId, opts);
    void fight.then(async (r) => {
      if (t !== this.token || !r) return;
      this.endedAt = performance.now();
      c.countFight(r);
      targeting.afterFight(c, e, r); // 10 s for out_of_range, none for creeper_avoided / interrupted; 30 s for unreachable, with the reason
      if (r.reason === 'unreachable') c.pathReach.forget(e.runtimeId); // probe it afresh after the ignore
      if (work && bareType(e.type) === 'witch') c.workWitchFought(e, r); // not killed: held (the ignore does not apply to her)
      // the drops only with no other hostile within 16 (the collect walk ran 11 s next to a witch at 4.5
      // and a spider at 2 with no fight, a live-kit mixed-8 death with the reflex off)
      if (r.ok && !inPlace && !(c.dropsBlocked?.(e) ?? c.otherThreatWithin(c.position(), 16, e.runtimeId))) { // Track RF10 (W5): the orb walk's rule when wired
        ep.phase = 'collect';
        (ep as { since?: number }).since = c.processes.lastSeq; // (Track RF63: a command given from now on goes first)
        await c.collectAfterFight(held); // not the junk (and the junk the fight and the walk picked up thrown away again)
        if (t !== this.token) return;
      }
      this.ep = undefined;
      // back home when nothing else is queued (and no night shelter wanted); another threat goes first (60 > 20). Track
      // E12: not after a fight for a job at work (the job goes on from where the fight ended)
      if (!inPlace && !work && !c.d.night?.wantsShelter()) {
        const home = c.d.home();
        const me = c.position();
        // only a fight in the home area walks back (an idle bot far away now guards itself: it is not sent 1400 blocks home);
        // Track RF5: a fight that started in it walks back from wherever the chase ended
        const hd = home ? dist(me, { x: home.x + 0.5, y: home.y, z: home.z + 0.5 }) : 0;
        if (home && guardWalksHome({ startedHome, homeDist: hd, area: c.guardRadius + CHASE_EXTRA })) void c.returnHome('guard', { timeoutTicks: 2400, ifIdle: true });
      }
    });
  }

  protected halt(): void {
    const c = this.c;
    if (c.combat.busy) c.combat.cancel();
    if (c.mover.nav.busy) c.mover.cancel();
    this.ep = undefined;
  }

  /** `workGuard`: a fight for the work on an archer ends when a second archer comes within range. */
  tick(): void {
    const ep = this.ep;
    // Track RF63 (Realm check 59: `!breed` began 10.5 s after it was said, the guard's walk to a kill's drops held it):
    // an owner command given while the guard collects a fight's drops goes first (the drops are no fight)
    if (ep?.phase === 'collect' && ep.since !== undefined && !this.c.processes.paused) {
      const cmd = this.c.processes.userSince(ep.since)[0];
      if (cmd) {
        this.c.log.info(`guard: the walk to the drops of ${bareType(ep.type)} #${ep.e.runtimeId} ends: ${cmd.name} was asked for`);
        this.cancelEpisode();
        return;
      }
    }
    if (!ep?.work || ep.phase !== 'fight' || !DUEL_ARCHERS.has(bareType(ep.type))) return;
    const n = this.c.workArchers(this.c.position());
    if (n <= WORK_ARCHERS_MAX) return;
    this.c.log.info(`guard: ${plural(n, 'archer')} within ${WORK_ARCHER_RANGE}: the fight for the work on ${bareType(ep.type)} #${ep.e.runtimeId} ends (workGuard)`);
    this.cancelEpisode();
  }

  /** Drop the current fight (stop, guard off, an explicit kill, a flight, a death). */
  cancelEpisode(): void {
    if (!this.ep) return;
    this.token++;
    if (this.controlled) this.halt();
    this.ep = undefined;
    this.yieldControl();
  }

  protected override reset(): void {
    this.ep = undefined;
  }

  behaviour(): string {
    const ep = this.ep;
    if (!ep) return `guarding r=${this.c.guardRadius}`;
    if (ep.phase === 'hold') return `holding the work: ${bareType(ep.type)} fought and not dead`;
    return ep.phase === 'collect' ? 'collecting drops' : `fighting ${bareType(ep.type)}${ep.inPlace ? ' (in place)' : ''}`;
  }

  status(): ProcessStatus {
    return { line: this.ep ? `guard: ${this.behaviour()}` : `guard ${this.c.guard.on ? `on r=${this.c.guardRadius}` : 'off'}` };
  }
}

/**
 * Trip readiness for the user processes (tasks/process/readiness.ts): at every (re)start a
 * trip of more than 16 blocks first eats to full and puts on armour when food or health is below 14
 * (`preparing: eating` in the status line), then the real work starts.
 */
class TripPrep {
  /** The current preparation phase (undefined when not preparing). */
  phase: PrepPhase | undefined;
  /** Preparations run (for tests and the status). */
  runs = 0;
  private readonly c: PveController;

  constructor(c: PveController) {
    this.c = c;
  }

  /** Start `go` now, or after the preparation when the trip to `to` needs one; `alive` = still the same run. */
  start(to: Vec3 | undefined, alive: () => boolean, go: () => void): void {
    if (!this.c.prepNeeded(to)) {
      go();
      return;
    }
    this.runs++;
    this.phase = 'eating';
    void this.c
      .prepare(
        alive,
        (p) => {
          this.phase = p;
        },
        to,
      )
      .catch((e: unknown) => {
        this.c.log.warn(`trip: preparing failed: ${e instanceof Error ? e.message : String(e)}`);
      })
      .then(() => {
        this.phase = undefined;
        if (alive()) go();
      });
  }

  line(): string | undefined {
    return this.phase ? `preparing: ${this.phase}` : undefined;
  }
}

/** !follow: until stopped; pre-empted = the follower stops, resumed = it starts again. */
class FollowProcess extends BaseProcess {
  readonly name = 'follow';
  readonly kind = 'user' as const;
  private readonly c: PveController;
  private readonly target: FollowTarget;
  readonly label: string;
  /** `!follow ... now`: the night process yields to it. */
  readonly urgent: boolean;
  private readonly prep: TripPrep;
  private started = false;
  private readonly off: () => void;

  constructor(c: PveController, target: FollowTarget, label: string, urgent = false) {
    super();
    this.c = c;
    this.target = target;
    this.label = label;
    this.urgent = urgent;
    this.prep = new TripPrep(c);
    // followDistance / sprint changed: start following again with the new values
    this.off = c.settings.onChange((key) => {
      if ((key === 'followDistance' || key === 'sprint') && this.controlled && !this.prep.phase) this.follow();
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  private targetFeet(): Vec3 | undefined {
    if ('playerName' in this.target) return this.c.playerFeet(this.target.playerName);
    const e = this.c.d.world.entities.get(this.target.runtimeId);
    return e ? entityFeet(e) : undefined;
  }

  protected run(t: number): void {
    // only the start of a follow is a trip (later legs are short by nature)
    if (this.started) {
      this.follow();
      return;
    }
    this.prep.start(this.targetFeet(), () => t === this.token, () => {
      this.started = true;
      this.follow();
    });
  }

  private follow(): void {
    const s = this.c.settings;
    void this.c.follower.follow(this.target, { stopDistance: s.get('followDistance'), sprintDistance: s.get('sprint') ? 8 : Infinity });
  }

  protected halt(): void {
    this.c.follower.stop();
  }

  protected override onStopped(): void {
    this.off();
  }

  behaviour(): string {
    return this.prep.line() ?? `following ${this.label}`;
  }

  /** Decision 0152: close to the one it follows (or waiting for them to move): standing by on purpose, not stalled. */
  waitingFor(): string | undefined {
    if (this.prep.line()) return undefined;
    const st = this.c.follower.status().state;
    return st === 'close' || st === 'waiting' ? `standing by ${this.label}` : undefined;
  }

  status(): ProcessStatus {
    const p = this.prep.line();
    if (p) return { line: `${p} (then following ${this.label})` };
    const st = this.c.follower.status();
    return { line: `following ${this.label}${this.controlled && st.distance !== null ? `, ${st.distance.toFixed(1)} blocks away (${st.state})` : ''}` };
  }
}

/** !come: one walk to within 2 blocks of the player's position when it (re)starts. */
class ComeProcess extends BaseProcess {
  readonly name = 'come';
  readonly kind = 'user' as const;
  readonly result: Promise<SkillResult>;
  readonly outcome: Promise<JobResult>;
  /** `!come now`: the night process yields to it. */
  readonly urgent: boolean;
  private resolve!: (r: SkillResult) => void;
  private readonly c: PveController;
  private readonly who: string;
  private readonly prep: TripPrep;
  /** Where the player was last tracked or reported. */
  private lastKnown: Vec3 | undefined;

  constructor(c: PveController, who: string, urgent = false) {
    super();
    this.c = c;
    this.who = who;
    this.urgent = urgent;
    this.prep = new TripPrep(c);
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => (!r.ok && r.reason === 'not_found' ? failedResult(`I cannot see ${who}: they may be too far off, or offline`) : skillResult(r)));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    this.prep.start(this.c.playerFeet(this.who), () => t === this.token, () => {
      this.leg(t, 0);
    });
  }

  /**
   * One leg: to the tracked player (the follower's come), or, beyond the entity range, towards the
   * locator bar's position and then on to the tracked player once it is in range.
   */
  private leg(t: number, n: number): void {
    const c = this.c;
    const done = (r: SkillResult) => {
      if (t !== this.token) return;
      this.finish();
      this.resolve(r);
    };
    const tracked = c.trackedPlayerFeet(this.who);
    if (tracked) {
      this.lastKnown = tracked;
      void c.follower.come(this.who).then(done);
      return;
    }
    // beyond the entity range: the locator bar, else where the player was last seen (a flight may take
    // the bot out of range of a player standing still, whom the bar then does not report again)
    const far = c.locator.find(this.who)?.feet ?? this.lastKnown;
    if (!far || n >= 4) {
      done({ ok: false, reason: 'not_found' });
      return;
    }
    this.lastKnown = far;
    c.log.info(`come: ${this.who} is beyond the entity range; walking to the last known position ${far.x.toFixed(1)} ${far.y.toFixed(1)} ${far.z.toFixed(1)}`);
    void c.mover.goto({ type: 'near', p: { x: far.x, y: Math.round(far.y), z: far.z }, r: 2 }, { timeoutTicks: 2400, sprint: true }).then((r) => {
      if (t !== this.token) return;
      if (!r.ok && !c.trackedPlayerFeet(this.who)) {
        done(r);
        return;
      }
      this.leg(t, n + 1); // tracked now (or there): the last stretch to where the player really is
    });
  }

  protected halt(): void {
    this.c.follower.stop();
    if (this.c.mover.nav.busy) this.c.mover.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve({ ok: false, reason: 'interrupted' });
  }

  behaviour(): string {
    return this.prep.line() ?? `coming to ${this.who}`;
  }

  status(): ProcessStatus {
    const p = this.prep.line();
    if (p) return { line: `${p} (then coming to ${this.who})` };
    const left = this.controlled ? navRemaining(this.c.mover.nav, this.c.position()) : undefined;
    return { line: `coming to ${this.who}${left !== undefined ? `, ${plural(Math.round(left), 'block')} left` : ''}`, etaS: etaFor(left, this.c.mover.nav.lastReport, this.c.settings.get('sprint')) };
  }
}

/** A goto through the PvE layer (`!goto`, `!home go`, `!top`) that prepares for a trip of more than 16 blocks first. */
class TripGotoProcess extends GotoProcess {
  private readonly prep: TripPrep;
  private readonly to: Vec3 | undefined;

  constructor(c: PveController, o: GotoProcessOptions) {
    super(o);
    this.prep = new TripPrep(c);
    const g = o.goal as Goal | NavGoal;
    // goals without a place (surface, runAway, ...) are short by nature: no preparation
    this.to = g.type === 'block' || g.type === 'near' ? g.p : g.type === 'xz' ? { x: g.x, y: 0, z: g.z } : g.type === 'getToBlock' ? g.p : undefined;
  }

  protected override run(t: number, resumed: boolean): void {
    if (!this.to) {
      super.run(t, resumed);
      return;
    }
    this.prep.start(this.to, () => t === this.token, () => {
      super.run(t, resumed);
    });
  }

  override behaviour(): string {
    return this.prep.line() ?? super.behaviour();
  }

  /** Decision 0152: while it gets ready for the trip, the preparation's line, the body and the inventory are the signal. */
  override stallSignal(): Progress | undefined {
    const p = this.prep.line();
    return p ? { value: p } : super.stallSignal();
  }

  override status(): ProcessStatus {
    const p = this.prep.line();
    return p ? { line: `${p} (then ${this.label})` } : super.status();
  }
}

/** !kill <type> [n]: nearest first, picking up drops after each; pre-empted = the fight is cancelled, resumed = next target. */
class KillProcess extends BaseProcess {
  readonly name = 'kill';
  readonly kind = 'user' as const;
  readonly result: Promise<KillResult>;
  private resolve!: (r: KillResult) => void;
  private readonly c: PveController;
  readonly type: string;
  readonly want: number;
  killed = 0;
  private readonly fights: FightResult[] = [];
  /** `!kill ... now`: the night process yields to it. */
  readonly urgent: boolean;
  private readonly prep: TripPrep;
  /** Track RF30: `!kill <animal> n pen`: animals in pens may be killed (down to PEN_KEEP adults a pen). */
  readonly pens: boolean;
  private skipped = { penned: 0, keep: 0 };

  constructor(c: PveController, type: string, want: number, urgent = false, pens = false) {
    super();
    this.c = c;
    this.type = type;
    this.want = want;
    this.urgent = urgent;
    this.pens = pens;
    this.prep = new TripPrep(c);
    this.result = new Promise((r) => {
      this.resolve = r;
    });
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    // a target beyond 16 blocks is a trip: prepare first
    const first = this.c.nearestOfType(this.type, { pens: this.pens });
    this.prep.start(first ? entityFeet(first) : this.c.position(), () => t === this.token, () => {
      void this.loop(t);
    });
  }

  private async loop(t: number): Promise<void> {
    const c = this.c;
    let reason: KillResult['reason'] = 'done';
    while (this.killed < this.want) {
      if (t !== this.token) return;
      this.skipped = { penned: 0, keep: 0 };
      const target = c.nearestOfType(this.type, { pens: this.pens, skipped: this.skipped });
      if (!target) {
        reason = 'none_left';
        break;
      }
      const held = c.junkSnapshot(); // what the fight and its collect pick up is judged against this
      const r = await c.combat.fight(target.runtimeId);
      if (t !== this.token) return;
      this.fights.push(r);
      c.countFight(r);
      if (r.ok) {
        this.killed++;
        await c.collectAfterFight(held); // not the junk (and the junk the fight and the walk picked up thrown away again)
        if (t !== this.token) return;
      } else if (r.reason === 'interrupted') {
        return;
      } else {
        c.ignore.set(target.runtimeId, performance.now() + 30_000);
      }
    }
    this.finish();
    const penned = this.skipped.penned + this.skipped.keep > 0 ? { penned: { ...this.skipped } } : {};
    this.resolve({ ok: this.killed >= this.want, type: this.type, killed: this.killed, want: this.want, reason, fights: [...this.fights], ...penned });
  }

  protected halt(): void {
    const c = this.c;
    if (c.combat.busy) c.combat.cancel();
    if (c.mover.nav.busy) c.mover.cancel();
  }

  protected override onStopped(): void {
    this.resolve({ ok: false, type: this.type, killed: this.killed, want: this.want, reason: 'interrupted', fights: [...this.fights] });
  }

  behaviour(): string {
    const p = this.prep.line();
    if (p) return `${p} (kill ${this.type} ${this.killed}/${this.want})`;
    const tg = this.c.combat.target;
    return `${tg && this.controlled ? `fighting ${bareType(tg.type)}` : 'looking for'} (kill ${this.type} ${this.killed}/${this.want})`;
  }

  status(): ProcessStatus {
    return { line: `kill ${this.type} ${this.killed}/${this.want}` };
  }
}

/**
 * PvE options from the afk task's CLI values (`--guard <radius|on|off>`, `--flee-health <h>`) and its
 * config block (`tasks.afk.guard`: radius, true/false or `{ on, radius }`; `tasks.afk.fleeHealth`).
 * The CLI wins. Throws on nonsense so a typo does not silently leave guard off.
 */
export function pveOptionsFrom(values: Readonly<Record<string, unknown>>, config: Readonly<Record<string, unknown>>): PveOptions {
  const out: PveOptions = {};
  const guard = parseGuard(values.guard ?? config.guard);
  if (guard) out.guard = guard;
  const flee = values['flee-health'] ?? config.fleeHealth;
  if (flee !== undefined) {
    const h = Number(flee);
    if (!Number.isFinite(h) || h < 0 || h > 20) throw new Error(`flee health must be 0..20, got ${show(flee)}`);
    out.fleeHealth = h;
  }
  return out;
}

function parseGuard(v: unknown): Partial<GuardSettings> | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'boolean') return { on: v };
  if (typeof v === 'object') {
    const o = v as { on?: unknown; radius?: unknown };
    return { on: o.on === undefined ? true : o.on === true, ...(o.radius !== undefined ? { radius: guardRadius(o.radius) } : {}) };
  }
  const s = show(v).trim().toLowerCase();
  if (s === 'on' || s === 'true') return { on: true };
  if (s === 'off' || s === 'false') return { on: false };
  return { on: true, radius: guardRadius(s) };
}

function guardRadius(v: unknown): number {
  const r = Number(v);
  if (!Number.isFinite(r) || r < 2 || r > 64) throw new Error(`guard radius must be 2..64, got ${show(v)}`);
  return Math.round(r);
}

function show(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v) ?? 'undefined';
}

/**
 * `!kill` targets that are refused: `player(s)`, selectors, and the name of any tracked player.
 * The combat skill refuses players on its own as well; this gives the owner a clear reply.
 */
export function refusedKillType(type: string, entities: ReadonlyMap<bigint, EntityInfo>): boolean {
  const t = bareType(type);
  if (t === 'player' || t === 'players' || t.startsWith('@')) return true;
  for (const e of entities.values()) {
    if (e.username?.replace(/§./g, '').toLowerCase() === t) return true;
  }
  return false;
}

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** every cell round the feet and the head is known solid (a shell, a seal): nothing walks up to the body. */
export function walledIn(me: Vec3, grid: targeting.GridLike | undefined): boolean {
  if (!grid) return false;
  const solid = (x: number, y: number, z: number): boolean | undefined => {
    const c = grid.cls(x, y, z);
    return c === undefined ? undefined : c.boxes.length > 0 && c.top >= 1;
  };
  const head = Math.floor(me.y + 1e-3) + 2;
  return sealCells(me, solid).every((c) => c.y >= head);
}
