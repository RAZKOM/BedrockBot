// Decision 0163, docs/dev/enchanting-brewing.md "The stand": what `!brew` makes and the steps there. Pure.
//
// A potion is the item `potion` (or `splash_potion`) with the potion's id as its aux value (the item's metadata): water
// 0, awkward 4, healing 21 (measured on BDS 1.26.60.6: a water bottle is potion:0, nether wart made it potion:4 in 20 s).
// Every potion here starts as water bottles, nether wart makes them awkward, the main ingredient makes the potion, and
// one more ingredient makes the long one (redstone), the strong one (glowstone dust) or the splash one (gunpowder).
// The stand holds 3 bottles: a round is up to 3 bottles through every step, one ingredient a step whatever the
// bottles, and a step brews 20 s (400 ticks). Blaze powder is the fuel: one gives 20 steps.

export const POTION = 'potion';
export const SPLASH_POTION = 'splash_potion';
export const GLASS_BOTTLE = 'glass_bottle';
export const NETHER_WART = 'nether_wart';
export const BLAZE_POWDER = 'blaze_powder';
export const REDSTONE = 'redstone';
export const GLOWSTONE = 'glowstone_dust';
export const GUNPOWDER = 'gunpowder';
export const BREWING_STAND = 'brewing_stand';
export const WATER = 0;
export const AWKWARD = 4;
/** Bottles the stand holds. */
export const STAND_BOTTLES = 3;
/** Ticks a step brews (measured: the stand's brew time 400 counted down to 0). */
export const BREW_TICKS = 400;
/** Steps one blaze powder fuels. */
export const FUEL_STEPS = 20;
/** Most bottles one `!brew` makes: 4 rounds of 3 (a round of 4 steps is 80 s at the stand). */
export const MAX_BREW = 12;

export type Modifier = 'long' | 'strong';

export interface PotionDef {
  /** The name a player reads (`fire resistance`). */
  name: string;
  /** Words that name it (`fire_resistance`, `fire res`). */
  words: readonly string[];
  /** What turns an awkward potion into it. */
  ingredient: string;
  aux: number;
  /** The aux of the long one (redstone), the strong one (glowstone dust). */
  long?: number;
  strong?: number;
}

export const POTIONS: readonly PotionDef[] = [
  { name: 'healing', words: ['healing', 'heal', 'health', 'instant_health'], ingredient: 'glistering_melon_slice', aux: 21, strong: 22 },
  { name: 'regeneration', words: ['regeneration', 'regen'], ingredient: 'ghast_tear', aux: 28, long: 29, strong: 30 },
  { name: 'fire resistance', words: ['fire_resistance', 'fire_res', 'fireres'], ingredient: 'magma_cream', aux: 12, long: 13 },
  { name: 'night vision', words: ['night_vision'], ingredient: 'golden_carrot', aux: 5, long: 6 },
  { name: 'swiftness', words: ['swiftness', 'swift', 'speed'], ingredient: 'sugar', aux: 14, long: 15, strong: 16 },
  { name: 'strength', words: ['strength'], ingredient: BLAZE_POWDER, aux: 31, long: 32, strong: 33 },
  { name: 'slow falling', words: ['slow_falling', 'slowfall', 'slowfalling'], ingredient: 'phantom_membrane', aux: 40, long: 41 },
  { name: 'water breathing', words: ['water_breathing', 'breathing'], ingredient: 'pufferfish', aux: 19, long: 20 },
];

/** A potion as an item: `potion` or `splash_potion` with its aux. */
export interface PotionItem {
  item: string;
  aux: number;
}

export interface BrewStep {
  ingredient: string;
  from: PotionItem;
  to: PotionItem;
}

export interface BrewRequest {
  potion: PotionDef;
  modifier?: Modifier;
  splash: boolean;
  n: number;
}

const potionOf = (aux: number): PotionDef | undefined => POTIONS.find((p) => p.aux === aux || p.long === aux || p.strong === aux);

/** `healing potion`, `long swiftness potion`, `strong healing splash potion`, `water bottle`, `awkward potion`. */
export function potionText(p: PotionItem): string {
  const splash = p.item === SPLASH_POTION ? ' splash' : '';
  if (p.aux === WATER) return p.item === SPLASH_POTION ? 'splash water bottle' : 'water bottle';
  if (p.aux === AWKWARD) return `awkward${splash} potion`;
  const d = potionOf(p.aux);
  if (!d) return `potion ${p.aux}${splash}`;
  const mod = p.aux === d.long ? 'long ' : p.aux === d.strong ? 'strong ' : '';
  return `${mod}${d.name}${splash} potion`;
}

/** The steps from water bottles to the asked potion. */
export function brewSteps(r: Pick<BrewRequest, 'potion' | 'modifier' | 'splash'>): BrewStep[] {
  const steps: BrewStep[] = [];
  const water: PotionItem = { item: POTION, aux: WATER };
  const awkward: PotionItem = { item: POTION, aux: AWKWARD };
  steps.push({ ingredient: NETHER_WART, from: water, to: awkward });
  let cur: PotionItem = { item: POTION, aux: r.potion.aux };
  steps.push({ ingredient: r.potion.ingredient, from: awkward, to: cur });
  if (r.modifier) {
    const aux = r.modifier === 'long' ? r.potion.long : r.potion.strong;
    if (aux !== undefined) {
      const next = { item: POTION, aux };
      steps.push({ ingredient: r.modifier === 'long' ? REDSTONE : GLOWSTONE, from: cur, to: next });
      cur = next;
    }
  }
  if (r.splash) steps.push({ ingredient: GUNPOWDER, from: cur, to: { item: SPLASH_POTION, aux: cur.aux } });
  return steps;
}

const MOD_WORDS: Readonly<Record<string, Modifier | 'splash'>> = {
  long: 'long',
  extended: 'long',
  longer: 'long',
  strong: 'strong',
  ii: 'strong',
  splash: 'splash',
};

/** The potions `!brew` knows, for the usage line. */
export const POTION_LIST = POTIONS.map((p) => p.name.replace(/ /g, '_')).join(', ');

/** `!brew <potion> [long|strong] [splash] [n]` -> the request, or the reply that says what is wrong. */
export function parseBrewArgs(args: readonly string[]): BrewRequest | { error: string } {
  const words = args.map((a) => a.toLowerCase().replace(/^minecraft:/, ''));
  let n: number | undefined;
  let modifier: Modifier | undefined;
  let splash = false;
  const rest: string[] = [];
  for (const w of words) {
    if (/^\d+$/.test(w)) {
      if (n !== undefined) return { error: 'one count only' };
      n = Number(w);
      continue;
    }
    const m = MOD_WORDS[w];
    if (m === 'splash') splash = true;
    else if (m) {
      if (modifier && modifier !== m) return { error: 'long or strong, not both' };
      modifier = m;
    } else if (w !== 'potion' && w !== 'potions' && w !== 'of') rest.push(w);
  }
  if (rest.length === 0) return { error: `which potion? ${POTION_LIST}` };
  const key = rest.join('_');
  const potion = POTIONS.find((p) => p.words.includes(key) || p.words.includes(key.replace(/s$/, '')));
  if (!potion) return { error: `I brew ${POTION_LIST} (each also long or strong where the game has one, and splash)` };
  if (modifier === 'long' && potion.long === undefined) return { error: `${potion.name} has no long form${potion.strong !== undefined ? ' (strong: glowstone dust)' : ''}` };
  if (modifier === 'strong' && potion.strong === undefined) return { error: `${potion.name} has no strong form${potion.long !== undefined ? ' (long: redstone)' : ''}` };
  const count = n ?? STAND_BOTTLES;
  if (count < 1 || count > MAX_BREW) return { error: `n is 1..${MAX_BREW}` };
  return { potion, ...(modifier ? { modifier } : {}), splash, n: count };
}

/** `healing potion`, `strong healing splash potion` (the request's end product). */
export function requestText(r: Pick<BrewRequest, 'potion' | 'modifier' | 'splash'>): string {
  const s = brewSteps(r);
  return potionText(s[s.length - 1]!.to);
}

/** What a request takes: the rounds, the steps each, the ingredients and the bottles, from what is carried. */
export interface BrewPlan {
  steps: BrewStep[];
  /** The first step to run (bottles carried that are on the way already start later). */
  start: number;
  /** The bottles the rounds start with: of steps[start].from. */
  bottles: number;
  rounds: number;
  /** Ingredients by name for every round (one a step a round). */
  ingredients: Map<string, number>;
  /** Water bottles to fill from glass bottles at water (start 0 only). */
  fill: number;
  /** Brews (steps x rounds): the fuel they burn. */
  brews: number;
}

/** Potions carried, `potion:21` -> count (an enchanted stack never counts: it never goes into the stand). */
export type Carried = (item: string, aux: number) => number;

/**
 * The plan for `n` bottles: the latest step whose input the bot carries `n` of (awkward potions skip the nether wart),
 * else water bottles, the ones short filled from glass bottles.
 */
export function planBrew(r: BrewRequest, carried: Carried): BrewPlan {
  const steps = brewSteps(r);
  let start = 0;
  for (let i = steps.length - 1; i > 0; i--) {
    if (carried(steps[i]!.from.item, steps[i]!.from.aux) >= r.n) {
      start = i;
      break;
    }
  }
  const rounds = Math.ceil(r.n / STAND_BOTTLES);
  const ingredients = new Map<string, number>();
  for (const s of steps.slice(start)) ingredients.set(s.ingredient, (ingredients.get(s.ingredient) ?? 0) + rounds);
  const water = start === 0 ? carried(POTION, WATER) : r.n;
  return { steps, start, bottles: r.n, rounds, ingredients, fill: Math.max(0, r.n - water), brews: (steps.length - start) * rounds };
}

/** What is short for a plan, by name (ingredients, glass bottles to fill), from what the bot can get. */
export function shortOf(p: BrewPlan, have: (name: string) => number): Map<string, number> {
  const out = new Map<string, number>();
  for (const [name, n] of p.ingredients) {
    const h = have(name);
    if (h < n) out.set(name, n - h);
  }
  if (p.fill > 0) {
    const h = have(GLASS_BOTTLE);
    if (h < p.fill) out.set(GLASS_BOTTLE, p.fill - h);
  }
  return out;
}

/**
 * The one line that says what is missing: `brew: missing 1 glistering_melon_slice, 2 glass_bottle for 3 healing
 * potions (I looked in my inventory, my boxes and the chests at home)`, or undefined when nothing is.
 */
export function missingLine(r: BrewRequest, short: ReadonlyMap<string, number>): string | undefined {
  if (short.size === 0) return undefined;
  const parts = [...short].map(([name, n]) => `${n} ${name}${name === GLASS_BOTTLE ? ' (or water bottles)' : ''}`);
  return `brew: missing ${parts.join(', ')} for ${r.n} ${requestText(r).replace(/potion$/, r.n === 1 ? 'potion' : 'potions')} (I looked in my inventory, my boxes and the chests at home I know)`;
}
