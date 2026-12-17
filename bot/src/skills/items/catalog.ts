// Item catalog for `!get <item> [n]` (wave 8, Track AD; docs/get.md "Catalog"): what the owner asks
// for -> how the bot gets it. One front door instead of choosing between !gather, !mine, !food and
// !farm. Pure data and parsing (no bot state), so the unit tests cover it completely.
//
//   gather   trees: the gather-wood process (`!gather n`; any log kind counts)
//   mine     an ore (by its drop, ore or raw name) or a plain block: the mine process (`!mine <block> n`),
//            which digs for it (plain blocks: the nearest one, tunnelling under the mining rules)
//   hunt     food mobs: the food process (`!food n`); string: spiders (`!kill spider n`)
//   farm     a crop: the farm process (`!farm`) for one round of the field around the bot, or until n
//            of that crop were harvested
//   unknown  everything else: the reply lists the categories
import { NETHER, OVERWORLD, THE_END } from '../../world/dimension.ts';

export type Strategy = 'gather' | 'mine' | 'hunt' | 'farm' | 'unknown';

export interface CatalogEntry {
  strategy: Exclude<Strategy, 'unknown'>;
  /** The item the owner gets (reply: `getting 16 oak_log`). */
  item: string;
  /** mine: the block to dig; farm: the crop block; hunt: the mob for `!kill` (else `!food`); gather: the wood kind (else any). */
  target?: string;
  /** What the reply says the bot does (`gathering wood`, `mining coal_ore`). */
  doing: string;
  /** Extra note for the reply (flint comes from gravel, any log counts). */
  note?: string;
  /** Track FD1: farm: a crop off farmland, farmed alone (`!farm 16 melon`); the job counts the items picked up. */
  alone?: true;
}

export type Lookup = (CatalogEntry & { count: number; command: string; name: string }) | { strategy: 'unknown'; name: string };

/** Default counts per strategy (farm: 0 = one round of the field). */
export const DEFAULT_COUNTS: Record<CatalogEntry['strategy'], number> = { gather: 16, mine: 8, hunt: 6, farm: 0 };
/** Upper bounds: the commands' own (`!gather` 2304, `!mine` 9216 = MAX_MINE in chat/commands-farm.ts, `!food` 64, `!kill` 64). */
export const MAX_COUNTS: Record<CatalogEntry['strategy'], number> = { gather: 2304, mine: 9216, hunt: 64, farm: 2304 };

const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak'];
/** Track RF11: the wood kinds a gather can be asked for by name (`!get oak_log`, `!gather 8 more oak`). */
export const WOOD_KINDS: readonly string[] = WOODS;

/** Track RF11: the wood kind a word names (`oak`, `oak_log`, `oak_wood`, `minecraft:dark_oak_log`), or undefined. */
export function woodKindOf(word: string): string | undefined {
  const n = word.toLowerCase().replace(/^minecraft:/, '');
  return WOODS.find((k) => n === k || n === `${k}_log` || n === `${k}_wood` || n === `${k}_logs`);
}

const ORES: Record<string, { item: string; ore: string }> = {
  coal: { item: 'coal', ore: 'coal_ore' },
  iron: { item: 'raw_iron', ore: 'iron_ore' },
  gold: { item: 'raw_gold', ore: 'gold_ore' },
  copper: { item: 'raw_copper', ore: 'copper_ore' },
  diamond: { item: 'diamond', ore: 'diamond_ore' },
  redstone: { item: 'redstone', ore: 'redstone_ore' },
  lapis: { item: 'lapis_lazuli', ore: 'lapis_ore' },
  emerald: { item: 'emerald', ore: 'emerald_ore' },
  quartz: { item: 'quartz', ore: 'quartz_ore' },
};

/** Plain blocks: what is dug -> what drops. */
const BLOCKS: Record<string, { item: string; block: string; note?: string }> = {
  stone: { item: 'cobblestone', block: 'stone' },
  cobblestone: { item: 'cobblestone', block: 'stone' },
  cobble: { item: 'cobblestone', block: 'stone' },
  dirt: { item: 'dirt', block: 'dirt' },
  sand: { item: 'sand', block: 'sand' },
  red_sand: { item: 'red_sand', block: 'red_sand' },
  gravel: { item: 'gravel', block: 'gravel' },
  flint: { item: 'flint', block: 'gravel', note: 'flint drops from about 1 in 10 gravel: counting gravel dug' },
  clay: { item: 'clay_ball', block: 'clay' },
  deepslate: { item: 'cobbled_deepslate', block: 'deepslate' },
  cobbled_deepslate: { item: 'cobbled_deepslate', block: 'deepslate' },
  andesite: { item: 'andesite', block: 'andesite' },
  diorite: { item: 'diorite', block: 'diorite' },
  granite: { item: 'granite', block: 'granite' },
  tuff: { item: 'tuff', block: 'tuff' },
  calcite: { item: 'calcite', block: 'calcite' },
  netherrack: { item: 'netherrack', block: 'netherrack' },
  obsidian: { item: 'obsidian', block: 'obsidian' },
  // Track B17 (decision 0146): snow blocks and snow layers dug with a shovel (the mine counts blocks: a snow block drops
  // 4 snowballs, a layer fewer); snow blocks and layers themselves are crafted from the snowballs (the server's recipes)
  snowball: { item: 'snowball', block: 'snow', note: 'snow blocks and layers dug with a shovel: counting blocks dug (a snow block drops 4)' },
  snow: { item: 'snowball', block: 'snow', note: 'snow blocks and layers dug with a shovel: counting blocks dug (a snow block drops 4)' },
};

/**
 * Crops by word. `alone` (Track FD1, skills/farm/extra.ts): a crop off farmland: `!farm <radius> <crop>` takes that one
 * only, within EXTRA_GET_RADIUS, and the job counts the items picked up (a melon gives 3 to 7 slices).
 */
const CROPS: Record<string, { item: string; crop: string; alone?: true }> = {
  wheat: { item: 'wheat', crop: 'wheat' },
  seeds: { item: 'wheat_seeds', crop: 'wheat' },
  wheat_seeds: { item: 'wheat_seeds', crop: 'wheat' },
  carrot: { item: 'carrot', crop: 'carrots' },
  carrots: { item: 'carrot', crop: 'carrots' },
  potato: { item: 'potato', crop: 'potatoes' },
  potatoes: { item: 'potato', crop: 'potatoes' },
  beetroot: { item: 'beetroot', crop: 'beetroot' },
  beetroots: { item: 'beetroot', crop: 'beetroot' },
  beetroot_seeds: { item: 'beetroot_seeds', crop: 'beetroot' },
  melon: { item: 'melon_slice', crop: 'melon', alone: true },
  melon_slice: { item: 'melon_slice', crop: 'melon', alone: true },
  pumpkin: { item: 'pumpkin', crop: 'pumpkin', alone: true },
  sugar_cane: { item: 'sugar_cane', crop: 'sugar_cane', alone: true },
  sugarcane: { item: 'sugar_cane', crop: 'sugar_cane', alone: true },
  cane: { item: 'sugar_cane', crop: 'sugar_cane', alone: true },
  reeds: { item: 'sugar_cane', crop: 'sugar_cane', alone: true },
  sweet_berries: { item: 'sweet_berries', crop: 'sweet_berries', alone: true },
  sweet_berry: { item: 'sweet_berries', crop: 'sweet_berries', alone: true },
  berries: { item: 'sweet_berries', crop: 'sweet_berries', alone: true },
  berry: { item: 'sweet_berries', crop: 'sweet_berries', alone: true },
  cocoa: { item: 'cocoa_beans', crop: 'cocoa', alone: true },
  cocoa_beans: { item: 'cocoa_beans', crop: 'cocoa', alone: true },
  cocoa_bean: { item: 'cocoa_beans', crop: 'cocoa', alone: true },
  nether_wart: { item: 'nether_wart', crop: 'nether_wart', alone: true },
  wart: { item: 'nether_wart', crop: 'nether_wart', alone: true },
};
/** Track FD1: `!get` of a crop off farmland looks this far round the bot (`!farm 16 melon`). */
export const EXTRA_GET_RADIUS = 16;

/** Words for "food from animals" and the item each one names. */
const FOOD: Record<string, string> = {
  food: 'food',
  meat: 'food',
  beef: 'beef',
  steak: 'beef',
  pork: 'porkchop',
  porkchop: 'porkchop',
  mutton: 'mutton',
  chicken: 'chicken',
  rabbit: 'rabbit',
};

/** `minecraft:Oak_Logs` -> `oak_logs`; plural `-s` / `-es` handled by the lookup. */
export function normaliseName(input: string): string {
  return input.trim().toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_');
}

/** Singular candidates of a word: itself, without `s`, without `es`. */
function forms(n: string): string[] {
  const out = [n];
  if (n.endsWith('es')) out.push(n.slice(0, -2));
  if (n.endsWith('s')) out.push(n.slice(0, -1));
  return out;
}

// ---- the argument grammar of the commands that take an item and a count (docs/commands.md "Items and counts") ----
//
// !get, !bring, !mine, !craft, !smelt, !drop, !kill and !breed read their item and count here, so `!mine 8 coal_ore` and
// `!mine coal_ore 8` are the same command everywhere, an item of several words (`oak planks`) is one item, and a plural
// (`torches`, `zombies`) means the thing the command knows by its singular name.

const isCount = (s: string | undefined): boolean => s !== undefined && /^\d+$/.test(s);

/**
 * Item words and at most one count, in either order (`oak_log 20`, `20 oak_log`, `iron ore 4`): the words in their order
 * and the count (undefined: none given). A count between the words, or two counts, is `one count only`.
 */
export function splitItemCount(args: readonly string[]): { words: string[]; count: number | undefined } | { error: string } {
  const words = args.filter((w) => w !== '');
  let count: number | undefined;
  if (isCount(words[words.length - 1])) count = Number(words.pop());
  else if (isCount(words[0])) count = Number(words.shift());
  if (words.some((w) => isCount(w))) return { error: 'one count only' };
  return { words, count };
}

/**
 * Several items with a count each, the count after each item (`iron 8 coal 16`) or before it (`8 iron 16 coal`); `and`
 * and commas between them are skipped. undefined with fewer than two counts (one item: splitItemCount); an error when
 * the counts do not pair up with the items.
 */
export function itemCountPairs(args: readonly string[]): { name: string; count: number }[] | { error: string } | undefined {
  const words = args.filter((w) => w !== '' && w.toLowerCase() !== 'and' && w !== ',' && w !== '&').map((w) => (isCount(w) ? w : w.replace(/,$/, '')));
  if (words.filter((w) => isCount(w)).length < 2) return undefined;
  const after = isCount(words[words.length - 1]);
  if (!after && !isCount(words[0])) return { error: 'a count after every item, or before every item' };
  const pairs: { name: string; count: number }[] = [];
  let name: string[] = [];
  let count: number | undefined;
  for (const w of words) {
    if (!isCount(w)) {
      name.push(w);
      continue;
    }
    if (after) {
      if (name.length === 0) return { error: 'a count without an item' };
      pairs.push({ name: name.join('_'), count: Number(w) });
      name = [];
    } else {
      if (count !== undefined) {
        if (name.length === 0) return { error: 'a count without an item' };
        pairs.push({ name: name.join('_'), count });
        name = [];
      }
      count = Number(w);
    }
  }
  if (!after) {
    if (name.length === 0) return { error: 'a count without an item' };
    pairs.push({ name: name.join('_'), count: count! });
  }
  return pairs;
}

/**
 * A typed item word as the command knows it: normalised (`minecraft:Oak Planks` -> `oak_planks`), and when `known` does
 * not know it, the first singular form it knows (`torches` -> `torch`, `zombies` -> `zombie`, `berries` -> `berry`). A word
 * nothing knows comes back normalised, so the command's own reply names it. A word `known` accepts is never changed.
 */
export function resolveItemWord(raw: string, known: (name: string) => boolean): string {
  const n = normaliseName(raw);
  if (n === '' || known(n)) return n;
  const more = n.endsWith('ies') ? [`${n.slice(0, -3)}y`] : [];
  for (const f of [...forms(n).slice(1), ...more]) if (known(f)) return f;
  return n;
}

/** The catalog entry for an item name, or undefined. */
export function entryFor(input: string): CatalogEntry | undefined {
  const raw = normaliseName(input);
  for (const n of forms(raw)) {
    // wood
    if (n === 'wood' || n === 'log' || n === 'tree' || n === 'timber') return { strategy: 'gather', item: 'logs', doing: 'gathering wood', note: 'any log kind counts' };
    const w = WOODS.find((k) => n === k || n === `${k}_log` || n === `${k}_wood` || n === `stripped_${k}_log`);
    // Track RF11: a kind named is the kind counted (Track RF8 counted every kind: 5 oak and 5 birch ended `10/8 logs` for
    // `!get oak_log 8`); the gather fells that kind's trees only. `!get log` (above) still takes any kind
    if (w) return { strategy: 'gather', item: `${w}_log`, target: w, doing: `gathering ${w} wood` };
    // Track AQ: every ore kind in one trip (`!get ores 32`: n blocks in all, no quota per kind)
    if (n === 'ores' || n === 'ore' || n === 'all_ores' || n === 'every_ore') return { strategy: 'mine', item: 'ores', target: 'ores', doing: 'mining every ore kind in one trip', note: 'n blocks of any ore' };
    // ores: coal, coal_ore, deepslate_coal_ore, raw_iron, iron_ingot, diamonds ...
    const base = n.replace(/^deepslate_/, '').replace(/^raw_/, '').replace(/_ore$/, '').replace(/_ingot$/, '').replace(/_lazuli$/, '').replace(/^nether_/, '');
    const ore = ORES[base] ?? (base === 'redstone_dust' ? ORES.redstone : undefined);
    if (ore && (n === base || n.endsWith('_ore') || n.startsWith('raw_') || n.endsWith('_ingot') || n.endsWith('_lazuli') || n === 'redstone_dust')) {
      return { strategy: 'mine', item: ore.item, target: ore.ore, doing: `mining ${ore.ore}` };
    }
    const b = BLOCKS[n];
    if (b) return { strategy: 'mine', item: b.item, target: b.block, doing: `mining ${b.block}`, ...(b.note ? { note: b.note } : {}) };
    const c = CROPS[n];
    if (c) return { strategy: 'farm', item: c.item, target: c.crop, doing: c.alone ? `harvesting ${c.crop.replace(/_/g, ' ')} near` : `farming ${c.crop}`, ...(c.alone ? { alone: true as const } : {}) };
    const f = FOOD[n];
    if (f) return { strategy: 'hunt', item: f, doing: 'hunting food mobs', ...(f === 'food' ? {} : { note: 'any food mob counts' }) };
    if (n === 'string' || n === 'cobweb') return { strategy: 'hunt', item: 'string', target: 'spider', doing: 'hunting spiders', note: 'counting spiders killed' };
  }
  return undefined;
}

/** The chat command (without `!`) that runs the strategy. */
export function commandFor(e: CatalogEntry, count: number): string {
  switch (e.strategy) {
    case 'gather':
      // Track RF4: n logs more than are carried (a bare `!gather n` stops once n are carried); Track RF11: of the kind named
      return `gather ${count} more${e.target ? ` ${e.target}` : ''}`;
    case 'mine':
      return `mine ${e.target!} ${count}`;
    case 'hunt':
      return e.target ? `kill ${e.target} ${count}` : `food ${count}`;
    case 'farm':
      return e.alone && e.target ? `farm ${EXTRA_GET_RADIUS} ${e.target}` : 'farm';
  }
}

/** `!get` arguments (`oak_log 20`, `20 oak_log`, `iron ore 4`) -> the item words and the count (undefined: default). */
export function parseGetArgs(args: readonly string[]): { name: string; count: number | undefined } | { error: string } {
  const s = splitItemCount(args);
  if ('error' in s) return s;
  if (s.words.length === 0) return { error: 'no item' };
  if (s.count !== undefined && s.count < 1) return { error: 'count must be 1 or more' };
  return { name: s.words.join('_'), count: s.count };
}

/**
 * Track AQ: several mined items with a count each (`iron 8 coal 16`, `8 iron 16 coal`): one `!mine` with
 * every kind and its quota, one trip. undefined when the words are not that form (one item: the plain
 * lookup); an error when they are but an item is unknown or not mined.
 */
export function lookupMulti(args: readonly string[]): { items: Extract<Lookup, { command: string }>[]; command: string } | { error: string } | undefined {
  // count after the name (`iron 8 coal 16`) or before it (`8 iron 16 coal`)
  const pairs = itemCountPairs(args);
  if (!pairs || 'error' in pairs) return pairs;
  const items: Extract<Lookup, { command: string }>[] = [];
  for (const p of pairs) {
    if (p.count < 1) return { error: 'count must be 1 or more' };
    const f = lookup(p.name, p.count);
    if (f.strategy === 'unknown') return { error: `I do not know how to get ${f.name}` };
    if (f.strategy !== 'mine') return { error: `several items in one !get are ores and mined blocks only (${f.name} is ${f.doing})` };
    if (items.some((x) => x.target === f.target)) return { error: `${f.name} named twice` };
    items.push(f);
  }
  if (items.length < 2) return undefined;
  return { items, command: `mine ${items.map((f) => `${f.target!} ${f.count}`).join(' ')}` };
}

/** Look an item up with a count (default per strategy, bounded by the command's own maximum). */
export function lookup(name: string, count?: number): Lookup {
  const e = entryFor(name);
  const n = normaliseName(name);
  if (!e) return { strategy: 'unknown', name: n };
  const c = Math.min(count ?? DEFAULT_COUNTS[e.strategy], MAX_COUNTS[e.strategy]);
  return { ...e, count: c, command: commandFor(e, c), name: n };
}

/** The categories for the unknown reply, one item each. */
export const CATEGORY_ITEMS: readonly string[] = [
  'wood',
  'ores (coal, iron, gold, copper, diamond, redstone, lapis, emerald, `ores`)',
  'stone',
  'dirt',
  'sand',
  'gravel',
  'clay',
  'flint',
  'snow',
  'food (beef, pork, mutton)',
  'string',
  'crops (wheat, carrots, potatoes, beetroot)',
];

/** The categories for the unknown reply, all of them. */
export function categories(): string {
  return CATEGORY_ITEMS.join(', ');
}

/** The longest unknown name the reply repeats whole (a longer one is cut, so the list keeps its room). */
const UNKNOWN_NAME_MAX = 40;

/**
 * Track SM1: `get: I do not know how to get <name>; I can get: <categories>`, at most `max` UTF-8 bytes (the chat reply
 * limit) by itself: the list ends at a whole item, the rest as `and N more`, so the chat layer never cuts it mid-word
 * (`!get dragon_egg` was 258 bytes and the chat cut its last item mid-word).
 */
export function unknownReply(name: string, max = 256): string {
  const shown = name.length > UNKNOWN_NAME_MAX ? `${name.slice(0, UNKNOWN_NAME_MAX - 3)}...` : name;
  const head = `get: I do not know how to get ${shown}; I can get: `;
  const size = (s: string): number => Buffer.byteLength(s, 'utf8');
  const all = head + categories();
  if (size(all) <= max) return all;
  for (let n = CATEGORY_ITEMS.length - 1; n > 0; n--) {
    const out = `${head}${CATEGORY_ITEMS.slice(0, n).join(', ')} and ${CATEGORY_ITEMS.length - n} more`;
    if (size(out) <= max) return out;
  }
  return `get: I do not know how to get ${shown}`;
}

/**
 * Track B20 (decision 0149): the blocks the mine digs that the game generates in one dimension only (the server's world
 * generation: nether quartz ore and netherrack only in the nether, end stone only in the end). A block missing here is
 * taken as found in the overworld. On the Realm a round of a build in the overworld planned andesite stairs from andesite
 * from diorite from quartz and stopped `!get quartz 4 changed nothing` twice, with stone and andesite round the bot.
 */
const ONLY_IN: Readonly<Record<string, number>> = {
  quartz_ore: NETHER,
  nether_quartz_ore: NETHER,
  nether_gold_ore: NETHER,
  ancient_debris: NETHER,
  netherrack: NETHER,
  soul_sand: NETHER,
  soul_soil: NETHER,
  basalt: NETHER,
  blackstone: NETHER,
  glowstone: NETHER,
  end_stone: THE_END,
};

/** `the nether`, `the overworld`, `the end` (a reply's words). */
const inWords = (d: number): string => (d === NETHER ? 'the nether' : d === THE_END ? 'the end' : d === OVERWORLD ? 'the overworld' : `dimension ${d}`);

/**
 * Track B20: the dimension `!get <item>` must be in to mine it (an item whose mined block is generated in one dimension
 * only), or undefined (gathered, hunted, or a block of the overworld).
 */
export function minedOnlyIn(item: string): number | undefined {
  const e = entryFor(item);
  if (e?.strategy !== 'mine' || !e.target) return undefined;
  return ONLY_IN[e.target];
}

/**
 * Track B20: why `!get <item>` gets none in dimension `d` (`quartz is mined in the nether only, and I am in the
 * overworld`), or undefined when it may (any other item: the mine itself says when none is found).
 */
export function notGotIn(item: string, d: number | undefined): string | undefined {
  const only = minedOnlyIn(item);
  if (d === undefined || only === undefined || only === d) return undefined;
  return `${item} is mined in ${inWords(only)} only, and I am in ${inWords(d)}`;
}

/** The item a mined block drops (`coal_ore` / `deepslate_coal_ore` -> coal, `stone` -> cobblestone); the block itself otherwise. */
export function minedItem(block: string): string {
  const b = normaliseName(block).replace(/^lit_/, '');
  const base = b.replace(/^deepslate_/, '').replace(/_ore$/, '');
  const ore = ORES[base];
  if (b.endsWith('_ore') && ore) return ore.item;
  if (b === 'deepslate') return 'cobbled_deepslate';
  return BLOCKS[b]?.item ?? b;
}
