// Health and food in words (docs/survival.md "Health and food in words"): the one place that rounds the two bars the way
// a player reads them and names their state. `!health`, `!status`, the panel's Now strip and the danger alert
// (tasks/danger.ts) all say them through vitalsOf, so they cannot disagree.
//
//   health (of 20): critical at HEALTH_CRITICAL (6, three hearts) or less, hurt under HEALTH_HURT (14, seven hearts),
//                   else healthy; dead while the death screen shows
//   food (of 20):   starving at 0, hungry at FOOD_HUNGRY (6) or less (the body cannot sprint), else fed
//
// The words come from the numbers as they are shown (one decimal for health, whole points for food), so a reader never
// sees "6" next to "hurt". A live body never shows health 0: under 0.05 it shows 0.1.

export const HEALTH_CRITICAL = 6;
export const HEALTH_HURT = 14;
export const FOOD_HUNGRY = 6;

export type HealthWord = 'dead' | 'critical' | 'hurt' | 'healthy';
export type FoodWord = 'starving' | 'hungry' | 'fed';

export interface VitalsInput {
  health?: number | null | undefined;
  food?: number | null | undefined;
  /** The death screen shows. */
  dead?: boolean | undefined;
  /** Something carried it may eat now (skills/survival/eat.ts chooseFood); undefined: not known. */
  canEat?: boolean | undefined;
}

export interface Vitals {
  /** Health as shown (one decimal), null when not known. */
  health: number | null;
  /** Food as shown (whole points), null when not known. */
  food: number | null;
  healthWord: HealthWord | null;
  foodWord: FoodWord | null;
  /** Hungry or starving with nothing carried it may eat. */
  noFood: boolean;
  /** The state in words: `critical, starving, nothing to eat`, `healthy`, `dead`, `unknown`. */
  words: string;
  /** `health 0.6 of 20 (critical), food 0 of 20 (starving, nothing to eat)`. */
  line: string;
}

const finite = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** Health as a player reads it: one decimal, never 0 for a live body (0.1), clamped to 0..20. */
export function roundHealth(h: number): number {
  const r = Math.round(Math.min(20, Math.max(0, h)) * 10) / 10;
  return r === 0 && h > 0 ? 0.1 : r;
}

/** Food in whole points, 0..20. */
export function roundFood(f: number): number {
  return Math.round(Math.min(20, Math.max(0, f)));
}

export function healthWordOf(shown: number): HealthWord {
  if (shown <= 0) return 'dead';
  if (shown <= HEALTH_CRITICAL) return 'critical';
  return shown < HEALTH_HURT ? 'hurt' : 'healthy';
}

export function foodWordOf(shown: number): FoodWord {
  if (shown <= 0) return 'starving';
  return shown <= FOOD_HUNGRY ? 'hungry' : 'fed';
}

/** `13.5`, `20`, `0.6`. */
const fmt = (n: number): string => String(n);

/** The two bars rounded and in words (see the file comment). */
export function vitalsOf(i: VitalsInput): Vitals {
  const health = finite(i.health) ? roundHealth(i.health) : null;
  const food = finite(i.food) ? roundFood(i.food) : null;
  if (i.dead) {
    return { health: health === null ? null : 0, food, healthWord: 'dead', foodWord: null, noFood: false, words: 'dead', line: 'health 0 of 20 (dead)' };
  }
  const healthWord = health === null ? null : healthWordOf(health);
  const foodWord = food === null ? null : foodWordOf(food);
  const noFood = i.canEat === false && (foodWord === 'starving' || foodWord === 'hungry');
  const words = [healthWord, foodWord === 'fed' ? null : foodWord, noFood ? 'nothing to eat' : null].filter((w): w is string => w !== null);
  const parts: string[] = [];
  if (health !== null) parts.push(`health ${fmt(health)} of 20 (${healthWord!})`);
  if (food !== null) parts.push(`food ${fmt(food)} of 20 (${foodWord!}${noFood ? ', nothing to eat' : ''})`);
  return { health, food, healthWord, foodWord, noFood, words: words.length ? words.join(', ') : 'unknown', line: parts.length ? parts.join(', ') : 'health unknown' };
}

/** A state worth saying when it is not asked for (`!status`): health hurt or worse, food hungry or worse. */
export function healthLow(v: Pick<Vitals, 'healthWord'>): boolean {
  return v.healthWord === 'critical' || v.healthWord === 'hurt' || v.healthWord === 'dead';
}

export function foodLow(v: Pick<Vitals, 'foodWord'>): boolean {
  return v.foodWord === 'starving' || v.foodWord === 'hungry';
}
