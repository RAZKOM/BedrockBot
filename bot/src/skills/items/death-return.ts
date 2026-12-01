// docs/dev/early-game.md "Wear and setbacks", decision 0101: after a death in an obtain job, whether to walk back to
// the death spot for the drops, and what came back. Pure: the death, the respawn and the clock in, the answer out.
//
// Behind `deathReturn` (default off: it walks back into where the bot died). The rules, all of them:
//   - the spot is known (the last feet position before the death) and not in the void (under y -64);
//   - the cause did not drop them out of the world (`dropsLost`). Lava and fire burn only what falls in them: what was
//     thrown clear survives (measured: 3 of 7 stacks beside a small pool), so the bot goes for the rest;
//   - by day, with a minute of daylight left at least (the night rule would take the bot to its shelter);
//   - within DEATH_RETURN_RANGE of where the bot respawned (blocks, horizontally);
//   - the drops are still there when it arrives: items despawn 5 minutes after they fall, but that clock only runs
//     while a player is near enough for the spot to be active (`dropClockMs`: measured, a player 6 blocks off ran it,
//     250 blocks off or nobody near did not). So the walk counts only once within DROP_ACTIVE_RANGE of the spot, and
//     the time since the death only when the bot respawned that near; walk plus collect must fit in what is left;
//   - at most DEATH_RETURN_MAX returns a job (a death on the way back, or a second death in the same place, ends it);
//   - the world does not keep inventories (the game rule keepInventory): with it on nothing dropped, so there is no
//     walk back and the job goes on from where the bot respawned (`kept`).
// A player's things fetched with `!recover` (tasks/recover-player.ts) use the same two rules.
// The walk is the normal nav (its lava, fall and protect rules), a user process: the flee and a guard fight pre-empt
// it as any command. Nothing here loosens a survival rule.
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { isNight } from '../../tasks/night.ts';

/** Items on the ground despawn this long after they fell (ms; 6000 ticks). */
export const DROP_DESPAWN_MS = 300_000;
/** The death spot is walked back to within this many blocks (horizontal) of the respawn point. */
export const DEATH_RETURN_RANGE = 160;
/** Blocks a second the walk-back estimate uses (a walk with turns and climbs, under the sprint's 5.6). */
export const DEATH_RETURN_SPEED = 3;
/** Ms the collect at the spot is given (in the despawn budget). */
export const DEATH_COLLECT_MS = 20_000;
/** Returns a job makes at most. */
export const DEATH_RETURN_MAX = 2;
/** Daylight that must be left (ticks) when the walk starts. */
export const DEATH_RETURN_DAYLIGHT = 1200;
/** Items within this many blocks of the spot are collected. */
export const DEATH_COLLECT_RADIUS = 8;

/**
 * The despawn clock of a spot runs while a player is within this many blocks of it (blocks, horizontally). The game
 * ticks the chunks round each player; a player 6 blocks off ran the clock and one 250 blocks off did not (BDS 1.26.60,
 * tick distance 4 chunks). Taken larger than the measured ticking range, so a guess errs on the clock running.
 */
export const DROP_ACTIVE_RANGE = 128;

/** Causes whose drops are all gone: out of the world (Bedrock `death_info.cause` keys and `death.*` message keys). */
const LOST = /outofworld|void/i;
/** Causes that burn what falls in them: what lies beside is left. */
const BURNED = /lava|fire|onfire|infire/i;

/** What a death does to the drops: `gone` (the void), `partly` (lava, fire: what was thrown clear is left), `kept`. */
export function dropsLost(cause: string): 'gone' | 'partly' | 'kept' {
  if (LOST.test(cause)) return 'gone';
  if (BURNED.test(cause)) return 'partly';
  return 'kept';
}

/**
 * Ms of the 5-minute despawn clock a trip to the spot uses up: the time since the death when someone was near the
 * spot all along (`near`: the bot respawned within DROP_ACTIVE_RANGE), plus the walk's last DROP_ACTIVE_RANGE blocks
 * at `speed` blocks a second (the clock starts when the walker comes near).
 */
export function dropClockMs(o: { distance: number; sinceMs: number; near: boolean; speed?: number }): number {
  const speed = o.speed ?? DEATH_RETURN_SPEED;
  return (o.near ? o.sinceMs : 0) + (Math.min(o.distance, DROP_ACTIVE_RANGE) / speed) * 1000;
}

export interface DeathReturnInput {
  /** The death spot (DeathRecord.at). */
  at: Vec3 | undefined;
  /** DeathRecord.cause. */
  cause: string;
  /** Where the bot respawned. */
  feet: Vec3;
  /** Ms since the death. */
  sinceMs: number;
  /** The world clock (undefined: unknown, counts as day). */
  time: number | undefined;
  /** Returns this job made already. */
  returns: number;
  /** The world's keepInventory game rule (world/game-rules.ts; undefined: not known, the drops are assumed). */
  kept?: boolean | undefined;
}

/** `partly`: lava or fire burned what fell in them; only what was thrown clear is left. */
export type DeathReturnPlan = { go: true; distance: number; walkTicks: number; collectTicks: number; partly?: true } | { go: false; why: string; kept?: true };

/** The words for a death in a world that keeps inventories: the bot has all its things. */
export const KEPT_WORDS = 'I kept my things (the world keeps inventories)';

/** Whether to walk back for the drops, and with what budget. `kept`: no walk, the job goes on. */
export function deathReturnPlan(i: DeathReturnInput): DeathReturnPlan {
  if (i.kept === true) return { go: false, why: KEPT_WORDS, kept: true };
  if (i.returns >= DEATH_RETURN_MAX) return { go: false, why: `${i.returns} returns in this job already` };
  const at = i.at;
  if (!at) return { go: false, why: 'the death spot is not known' };
  if (at.y < -64) return { go: false, why: 'it died in the void' };
  if (dropsLost(i.cause) === 'gone') return { go: false, why: `the drops are gone (${i.cause.replace(/^death\.attack\./, '')})` };
  if (i.time !== undefined && (isNight(i.time) || isNight(i.time + DEATH_RETURN_DAYLIGHT))) return { go: false, why: 'it is night or near dusk (deathReturn walks back by day only)' };
  const distance = Math.hypot(at.x - i.feet.x, at.z - i.feet.z);
  if (distance > DEATH_RETURN_RANGE) return { go: false, why: `the death spot is ${Math.round(distance)} blocks away (deathReturn walks back within ${DEATH_RETURN_RANGE})` };
  // the clock ran since the death only when the bot respawned near the spot; the walk counts from DROP_ACTIVE_RANGE on
  const near = distance <= DROP_ACTIVE_RANGE;
  const ranMs = near ? i.sinceMs : 0;
  const left = DROP_DESPAWN_MS - ranMs - DEATH_COLLECT_MS;
  if (dropClockMs({ distance, sinceMs: i.sinceMs, near }) + DEATH_COLLECT_MS > DROP_DESPAWN_MS) return { go: false, why: `the drops despawn before I get there (${Math.round(distance)} blocks, ${Math.max(0, Math.round((DROP_DESPAWN_MS - ranMs) / 1000))} s left)` };
  // the walk may take what is left of the despawn time (a slow way still finds the drops), plus the part of the walk
  // outside the active range, at least 30 s
  const outsideMs = (Math.max(0, distance - DROP_ACTIVE_RANGE) / DEATH_RETURN_SPEED) * 1000;
  const walkTicks = Math.max(600, Math.floor((left + outsideMs) / 50));
  return { go: true, distance, walkTicks, collectTicks: Math.floor(DEATH_COLLECT_MS / 50), ...(dropsLost(i.cause) === 'partly' ? { partly: true } : {}) };
}

/**
 * Stacks recovered: each stack the bot had at the death (main inventory, armour, offhand) counts when what is carried
 * now (the same places) still holds that many of its item after the stacks before it took theirs. `of`: stacks then.
 */
export function stacksRecovered(then: readonly (ItemStack | null | undefined)[], now: readonly (ItemStack | null | undefined)[]): { got: number; of: number; lost: Record<string, number> } {
  const pool = new Map<string, number>();
  for (const s of now) if (s && s.count > 0) pool.set(s.name, (pool.get(s.name) ?? 0) + s.count);
  let got = 0;
  let of = 0;
  const lost: Record<string, number> = {};
  for (const s of then) {
    if (!s || s.count <= 0) continue;
    of++;
    const have = pool.get(s.name) ?? 0;
    if (have >= s.count) {
      got++;
      pool.set(s.name, have - s.count);
    } else {
      pool.set(s.name, 0);
      lost[s.name] = (lost[s.name] ?? 0) + s.count - have;
    }
  }
  return { got, of, lost };
}
