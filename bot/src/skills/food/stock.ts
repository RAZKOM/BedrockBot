// docs/dev/food.md "A job's food stock" and "When a hunt may start", decision 0139: the pure rules of the food a long
// job keeps and of when a hunt for food may start. The process that uses them is tasks/process/food-stock.ts; the food
// chore (tasks/process/food.ts) takes the hunt window and the home radius from here too.
//
// On the Realm a build held the chores for hours: the food chore never ran, the bot ate its last beef, and when the build
// stopped the chore went hunting at dusk; the night that followed took it to health 1 on rotten flesh. The rules:
//
//   stock     a job that has run for LONG_JOB_MS keeps `foodStock` hunger points carried (loose and in the carried boxes).
//             Below it the job lets the bot refill, the cheapest source first: the chests at home (by the chest memory,
//             the best food first, to STOCK_FILL times the stock), the raw food carried cooked at a furnace near the bot,
//             and only then a hunt, by day with time to come back and near home.
//   window    a hunt starts only by day with time to come back before HUNT_BACK_BY: a minute of hunting (HUNT_TICKS) and
//             the walk out and back to a remembered herd (WALK_TICKS_PER_BLOCK both ways) must fit. A hunt under way
//             stops at the chore's end of the day (11500) and the bot walks home.
//   radius    with a home, the automatic hunts start only within HUNT_HOME_START of it and walk to remembered herds only
//             within HUNT_HOME_RADIUS of it.
import type { Vec3 } from '../../world/types.ts';
import { BOX_FOODS, foodInfo } from '../survival/eat.ts';

/**
 * The default stock (hunger points) a long job keeps: a night's worth. Healing costs 6 exhaustion a health point, 1.5
 * hunger points: from 1 to 20 health that is 28.5 points; the bar itself from foodMin (10) back to 20 is 10 more. 40 is
 * 5 cooked beef or 8 bread.
 */
export const FOOD_STOCK_DEFAULT = 40;
/** A refill from the chests at home takes the food carried to this many times the stock (two nights: fewer trips). */
export const STOCK_FILL = 2;
/** A job counts as long once user processes have run for this long without a break (ms): a short command is never held up. */
export const LONG_JOB_MS = 60_000;
/** With a home, the chest and the hunt steps only within this of it (blocks, level); farther, the stock waits. */
export const STOCK_HOME_NEAR = 64;
/** A refill that could not reach the stock looks again after this long (ms). */
export const STOCK_RETRY_MS = 10 * 60_000;
/** After a refill that reached the stock: the next look (ms). */
export const STOCK_AGAIN_MS = 30_000;
/** Food kinds a chest refill takes at most. */
export const STOCK_KINDS = 4;

/** Dusk: hostile mobs spawn on the surface from here on (time of day; 13000 in the dark, 12000 the light starts going). */
export const DUSK = 12000;
/** Dawn: the chore's day starts again. */
export const DAWN = 23000;
/** A hunt started now must be done and walked back by this time of day. */
export const HUNT_BACK_BY = 11000;
/** The ticks a hunt takes at the herd (a minute: the walks, the kills, the pickups of the food-gather e2e took 10 to 35 s). */
export const HUNT_TICKS = 1200;
/** Ticks a block of walking takes (4.3 blocks a second). */
export const WALK_TICKS_PER_BLOCK = 20 / 4.3;
/** With a home, the automatic hunts start only within this of it (blocks, level). */
export const HUNT_HOME_START = 64;
/** With a home, the automatic hunts walk to remembered herds only within this of it (blocks, level). */
export const HUNT_HOME_RADIUS = 128;

const mod = (t: number): number => ((t % 24000) + 24000) % 24000;

/**
 * A hunt may start now: by day, with HUNT_TICKS at the herd and a walk of `tripBlocks` out and back done by HUNT_BACK_BY.
 * An unknown clock counts as day (as the chore always did).
 */
export function huntWindow(time: number | undefined, tripBlocks = 0): boolean {
  if (time === undefined) return true;
  const t = mod(time);
  const day = t >= DAWN ? t - 24000 : t; // dawn counts as the start of the day (negative)
  if (day >= DUSK) return false;
  return day + HUNT_TICKS + 2 * Math.max(0, tripBlocks) * WALK_TICKS_PER_BLOCK <= HUNT_BACK_BY;
}

/**
 * Track FD1: the food chore's fishing (`ms` at most, from a bank `walk` blocks off) may start now: by day, done and walked
 * back by HUNT_BACK_BY. An unknown clock does not count as day here: the fishing is the chore's last choice, kept to
 * a known day.
 */
export function fishWindow(time: number | undefined, ms: number, walk: number): boolean {
  if (time === undefined) return false;
  const t = mod(time);
  const day = t >= DAWN ? t - 24000 : t;
  if (day >= DUSK) return false;
  return day + Math.ceil(ms / 50) + 2 * Math.max(0, walk) * WALK_TICKS_PER_BLOCK <= HUNT_BACK_BY;
}

/** Why a hunt may not start (the window and the home radius), or undefined when it may. */
export function huntRefusal(i: { time: number | undefined; home: Vec3 | undefined; at: Vec3 }): string | undefined {
  if (!huntWindow(i.time)) return `no hunt at time of day ${Math.round(mod(i.time ?? 0))} (a hunt starts by day with time to come back by ${HUNT_BACK_BY})`;
  if (i.home && Math.hypot(i.at.x - i.home.x, i.at.z - i.home.z) > HUNT_HOME_START) return `no hunt ${Math.round(Math.hypot(i.at.x - i.home.x, i.at.z - i.home.z))} blocks from home (within ${HUNT_HOME_START} only)`;
  return undefined;
}

/** A walk to a remembered herd at `mark` from `from` is allowed: within HUNT_HOME_RADIUS of home and back by HUNT_BACK_BY. */
export function herdTripOk(mark: { x: number; z: number }, from: { x: number; z: number }, home: Vec3 | undefined, time: number | undefined): boolean {
  if (home && Math.hypot(mark.x - home.x, mark.z - home.z) > HUNT_HOME_RADIUS) return false;
  return huntWindow(time, Math.hypot(mark.x - from.x, mark.z - from.z));
}

/** A food kind and how many of it a chest refill takes. */
export interface StockTake {
  name: string;
  n: number;
}

/**
 * What a refill takes out of the chests at home: from `home` (food name -> count the chest memory holds), the most
 * nutritious kinds first (the bad, risky and precious ones never), until the food carried (`points`) reaches
 * STOCK_FILL x `stock`; at most STOCK_KINDS kinds. Nothing when the stock is met.
 */
export function stockTakes(points: number, stock: number, home: ReadonlyMap<string, number>): StockTake[] {
  let need = stock * STOCK_FILL - points;
  if (points >= stock || need <= 0) return [];
  const kinds = [...home]
    .filter(([n, c]) => c > 0 && BOX_FOODS.includes(n))
    .sort((a, b) => (foodInfo(b[0])?.nutrition ?? 0) - (foodInfo(a[0])?.nutrition ?? 0) || b[1] - a[1]);
  const out: StockTake[] = [];
  for (const [name, count] of kinds) {
    if (need <= 0 || out.length >= STOCK_KINDS) break;
    const nut = foodInfo(name)?.nutrition ?? 0;
    if (nut <= 0) continue;
    const n = Math.min(count, Math.ceil(need / nut));
    out.push({ name, n });
    need -= n * nut;
  }
  return out;
}

/** Hunger points of `n` items of `name` (0 for what is no real food). */
export function pointsOf(name: string, n: number): number {
  const f = foodInfo(name);
  return f && !f.bad ? f.nutrition * n : 0;
}
