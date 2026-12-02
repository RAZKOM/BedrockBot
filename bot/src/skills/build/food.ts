// decision 0154 addendum (2026-12-02), docs/build.md "Food through a build": what a running build does about food. Pure:
// the controller (chat/commands-build.ts) reads the food carried, the food bar, the health and the home chests' food,
// the runner (runner.ts) asks between two steps and carries the answer out.
//
//   rounds    a fetch round at home takes food from the home chests whenever fewer than `foodStock` points are carried
//             (loose and in the carried boxes), wherever the site is (homeFoodTakes). The far-site rule before it measured
//             the site from the build's first cell: a file build has no box, and a map art's first cell lay 17 blocks
//             from home while its middle was 170 away, so no round of a two-day build ever took food.
//   step      between two steps, under `foodMin` points carried, the build's next step is a food step: a trip home for
//             food alone (a food round), when the home chests hold food and no food round came back empty in the last
//             FOOD_ROUND_RETRY_MS; else it says so once and goes on (the eater eats what the boxes hold by itself, so
//             boxed food counts as carried).
//   stop      starving (the bar at 0) at critical health (chat/vitals.ts HEALTH_CRITICAL, 6 or less) with no food
//             carried and no food round to be had: the build stops, its scaffold taken down, instead of working on until
//             a knock kills it. On a live server the bar was at 0 for 25 minutes and the build placed on to 0.78 health.
import { HEALTH_CRITICAL } from '../../chat/vitals.ts';
import { stockTakes } from '../food/stock.ts';
import { BOX_FOODS, foodInfo } from '../survival/eat.ts';

/** A food round that brought none: none is asked again for this long (ms), the food stock's own wait. */
export const FOOD_ROUND_RETRY_MS = 10 * 60_000;
/** The health (of 20) at or under which a starving build with no food to be had stops: the danger line's "critical". */
export const STARVE_STOP_HEALTH = HEALTH_CRITICAL;
/** The stop's reason (the build's end line says it after `stopped at ...: `). */
export const STARVE_STOP_WHY = 'starving with no food at home or carried: put food in a home chest and !build resume';

/**
 * The food a build's round takes out of the home chests: under `stock` points carried, the home chests' loose food, the
 * most nourishing first, up to twice the stock (skills/food/stock.ts stockTakes). `stock` 0: none (the owner turned the
 * food stock off). Empty: none to take.
 */
export function homeFoodTakes(o: { points: number; stock: number; homeFood: ReadonlyMap<string, number> }): Record<string, number> {
  if (o.stock <= 0 || o.points >= o.stock) return {};
  const out: Record<string, number> = {};
  for (const t of stockTakes(o.points, o.stock, o.homeFood)) if (t.n > 0) out[t.name] = t.n;
  return out;
}

/** The hunger points the home chests hold loose (real food: what a refill may take). */
export function homeFoodPoints(homeFood: ReadonlyMap<string, number>): number {
  let points = 0;
  for (const [name, n] of homeFood) if (n > 0 && BOX_FOODS.includes(name)) points += n * (foodInfo(name)?.nutrition ?? 0);
  return points;
}

/** What the build reads for its food step. */
export interface BuildFoodNow {
  /** Food points carried, loose and in the carried boxes (real food only). */
  points: number;
  /** `foodMin`: under this many points carried the build makes a food step (0: none). */
  min: number;
  /** `foodStock`: 0 means a job never stops for food (no food step; the starving stop stays). */
  stock: number;
  /** The food bar (0 to 20); undefined: not known. */
  bar?: number | undefined;
  /** The health (0 to 20); undefined: not known. */
  health?: number | undefined;
  /** Hunger points the home chests hold loose (by the chest memory); 0 with no home. */
  homeFood: number;
  /** A food round may be asked now: a home and a way to take from it, and none came back empty within FOOD_ROUND_RETRY_MS. */
  roundOk: boolean;
  /** No food round at all (a plain run makes no trip home): the alert says this instead. */
  noRounds?: string | undefined;
}

export type BuildFoodStep = { kind: 'round'; why: string } | { kind: 'alert'; why: string } | { kind: 'stop'; why: string };

/** The build's food step now (see the file comment), or undefined: go on. */
export function buildFoodStep(n: BuildFoodNow): BuildFoodStep | undefined {
  const round = n.homeFood > 0 && n.roundOk;
  const starving = n.bar !== undefined && n.bar <= 0 && n.health !== undefined && n.health > 0 && n.health <= STARVE_STOP_HEALTH;
  if (starving && n.points <= 0) {
    if (round) return { kind: 'round', why: `starving at health ${n.health!.toFixed(1)} with no food carried` };
    return { kind: 'stop', why: STARVE_STOP_WHY };
  }
  if (n.stock <= 0 || n.min <= 0 || n.points >= n.min) return undefined;
  const carried = `${n.points} food points carried (under foodMin ${n.min})`;
  if (round) return { kind: 'round', why: carried };
  if (n.homeFood <= 0) return { kind: 'alert', why: `${carried}, and the home chests hold no food` };
  return { kind: 'alert', why: `${carried}, and ${n.noRounds ?? 'the last trip home for food brought none'}` };
}
