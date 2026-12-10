// A design's bill of materials a person can read (Track DG6, decision 0170 addendum 4, docs/build.md "The bill and
// swapping block kinds"): for each item its blocks take, what it needs, what the bot carries of it, what the home
// chests give, what is missing and how the bot would get the missing part (craft, smelt, mine, gather, or not by
// itself), with the minutes where the builder knows its pace. One source of truth: the numbers are the builder's own
// bill (bill.ts billOf through BuildController.designBillOf), read here into rows; `!design`, `!design bill`, `!build
// materials design` and the panel's Designs screen all say these rows.
//
// The need is the cells still to build now (designNeed): the structure's cells that do not hold their block yet and the
// site work's cells still free, so a design half built asks for its other half. Pure: the cells and the world reader in,
// the need out; the bill in, the rows out.
import { plural } from '../../../chat/style.ts';
import { lookup } from '../../items/catalog.ts';
import { billNeeds, type Bill, type BillItem } from '../bill.ts';
import { itemsUsed, resolveBlocks, type Placement } from '../states.ts';
import { blockId, type BuildBlock } from '../types.ts';

/** How the missing part of a row is got. */
export type HowKind = 'have' | 'craft' | 'smelt' | 'mine' | 'gather' | 'hunt' | 'get' | 'cannot';

/** One item of a design's bill. */
export interface BillRow {
  item: string;
  /** The item in plain words (`cobbled deepslate stairs`). */
  name: string;
  need: number;
  /** Of the need: what the bot carries (loose and in its boxes), what the home chests give, what is missing. */
  carried: number;
  home: number;
  missing: number;
  /** Of the missing: what the bot cannot get by itself. */
  cannot: number;
  how: HowKind;
  /** How the missing part is got, in words (`craft from 372 cobbled deepslate, which I would mine`); '' when none is missing. */
  words: string;
  /** Minutes the getting takes at the builder's measured pace; absent when it does not know (or nothing is missing). */
  mins?: number;
  /** The block kinds of the design that take this item (a highlight on the screen, a swap's `from`). */
  blocks: string[];
}

/** A bill's totals. */
export interface BillTotal {
  kinds: number;
  /** Kinds carried or at home in full. */
  ready: number;
  /** Kinds with a missing part, and of them the ones the bot cannot get in full by itself. */
  missing: number;
  cannot: number;
  /** Minutes to get the missing parts, when the pace of every one is known. */
  mins?: number;
  /** `all 20 kinds at home or carried` / `missing 2 kinds, about 15 min to get them`. */
  text: string;
}

/** A design's bill: the need, the builder's bill, its rows (missing first) and the totals. */
export interface DesignBill {
  need: Map<string, number>;
  bill: Bill;
  rows: BillRow[];
  total: BillTotal;
}

/**
 * Blocks a minute the bot mines of stone-like blocks: the direct tunnel's measured pace is 73 to 74 a minute with an iron
 * pickaxe on stone, the walk into each cell included (docs/dev/mining.md); the trips to and from the ground are on top.
 */
export const MINE_PER_MIN = 60;
/** Seconds a furnace takes for one item (the game's smelt time); the bot runs one furnace. */
export const SMELT_S = 10;
/** Mined blocks the pace holds for (a stone-like block a pickaxe breaks at stone's pace or near it). */
const PACED_MINE = new Set(['cobblestone', 'cobbled_deepslate', 'stone', 'deepslate', 'andesite', 'diorite', 'granite', 'tuff', 'calcite', 'dirt', 'coarse_dirt', 'sand', 'red_sand', 'gravel', 'netherrack', 'blackstone', 'basalt', 'clay', 'end_stone', 'sandstone', 'red_sandstone']);

/** Bedrock ids whose words are not the game's name for them (the name a player knows). */
export const GAME_NAMES: Readonly<Record<string, string>> = {
  stone_stairs: 'cobblestone stairs',
  normal_stone_stairs: 'stone stairs',
  normal_stone_slab: 'stone slab',
  wooden_door: 'oak door',
  trapdoor: 'oak trapdoor',
  wooden_button: 'oak button',
  wooden_pressure_plate: 'oak pressure plate',
  fence_gate: 'oak fence gate',
  end_bricks: 'end stone bricks',
  end_brick_stairs: 'end stone brick stairs',
  prismarine_bricks_stairs: 'prismarine brick stairs',
  web: 'cobweb',
  snow_layer: 'snow',
  snow: 'snow block',
};

/** An item in plain words: `cobbled_deepslate_stairs` -> `cobbled deepslate stairs` (`stone_stairs` -> `cobblestone stairs`). */
export function plainName(item: string): string {
  const id = blockId(item);
  return GAME_NAMES[id] ?? id.replace(/_/g, ' ');
}

/**
 * The last words of names counted one by one (`11 cobblestone slabs`, `2 oak doors`); any other name is said as it is
 * (a stuff: `8 cobblestone`, `24 glass`; or plural already: `72 oak stairs`, `297 oak planks`).
 */
const COUNTED = new Set(['slab', 'door', 'trapdoor', 'log', 'pane', 'fence', 'gate', 'wall', 'lantern', 'torch', 'button', 'plate', 'table', 'chest', 'furnace', 'carpet', 'bed', 'sign', 'ladder', 'block', 'pillar', 'rod', 'chain', 'candle', 'campfire', 'barrel', 'bookshelf', 'shelf', 'lectern', 'anvil', 'cauldron', 'hopper', 'pot', 'banner', 'bell', 'head', 'skull', 'lamp', 'rail', 'lever', 'stem', 'hyphae', 'frame', 'stand', 'loom', 'smoker', 'grindstone', 'stonecutter', 'composter', 'beehive', 'nest', 'pickle', 'cobweb', 'mushroom', 'flower', 'sapling', 'brick', 'stick', 'ingot', 'nugget', 'shard', 'piston', 'observer', 'dispenser', 'dropper', 'repeater', 'comparator', 'target']);

/** The item's plain name as said after a count of n: `cobblestone slabs` for 11, `cobblestone slab` for 1. */
export function countedName(n: number, item: string): string {
  const name = plainName(item);
  if (n === 1) return name;
  const words = name.split(' ');
  const last = words[words.length - 1] ?? '';
  if (!COUNTED.has(last)) return name;
  words[words.length - 1] = last.endsWith('shelf') ? `${last.slice(0, -5)}shelves` : /(ch|sh|s|x)$/.test(last) ? `${last}es` : `${last}s`;
  return words.join(' ');
}

/** `11 cobblestone slabs`, `1 oak door`, `8 cobblestone`, `72 oak stairs`: a count and the item's plain name with it. */
export function countName(n: number, item: string): string {
  return `${num(n)} ${countedName(n, item)}`;
}

/** A count with its thousands apart, the house style: 1448 -> `1 448`, 12000 -> `12 000`. */
export function num(n: number): string {
  const s = String(Math.round(n));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** `about 12 min` (under a minute: `under a minute`). */
export function minsText(m: number): string {
  return m < 1 ? 'under a minute' : `about ${Math.round(m)} min`;
}

/**
 * What a design's blocks still take: each cell's items (states.ts itemsUsed: a double slab is two slabs, candles their
 * count), the cells `holds` says hold their block already left out. Also the block kinds each item is for.
 */
export function designNeed(blocks: readonly BuildBlock[], holds?: (b: BuildBlock, p: Placement) => boolean): { need: Map<string, number>; blocksOf: Map<string, string[]> } {
  const materials: Record<string, number> = {};
  const blocksOf = new Map<string, Set<string>>();
  for (const c of resolveBlocks(blocks).cells) {
    if (holds?.(c.block, c.placement)) continue;
    for (const [item, n] of itemsUsed(c.placement)) {
      materials[item] = (materials[item] ?? 0) + n;
      const k = blockId(c.block.name);
      const set = blocksOf.get(item) ?? new Set<string>();
      set.add(k);
      blocksOf.set(item, set);
    }
  }
  const need = billNeeds(materials);
  // (a double slab's item is its slab: billNeeds renamed it, so its kinds follow)
  const out = new Map<string, string[]>();
  for (const [item, set] of blocksOf) {
    const m = /^(?:(.+)_double_slab|double_(cut_copper)_slab|(.+)_double_(cut_copper)_slab)$/.exec(item);
    const key = m ? `${m[1] ?? m[2] ?? `${m[3]}_${m[4]}`}_slab` : item;
    out.set(key, [...new Set([...(out.get(key) ?? []), ...set])]);
  }
  return { need, blocksOf: out };
}

/** `372 cobbled_deepslate, 4 stick` -> pairs. */
function parsePairs(text: string | undefined): { n: number; item: string }[] {
  if (!text) return [];
  return text
    .split(', ')
    .map((p) => /^(\d+) (.+)$/.exec(p.trim()))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ n: Number(m[1]), item: m[2]! }));
}

/** How `!get` gets an item, as a verb (none: not a get). */
function getVerb(item: string): 'mine' | 'gather' | 'hunt' | undefined {
  const s = lookup(item).strategy;
  return s === 'mine' || s === 'gather' || s === 'hunt' ? s : undefined;
}

const VERB_WORDS: Readonly<Record<'mine' | 'gather' | 'hunt', string>> = { mine: 'mine', gather: 'gather', hunt: 'hunt for' };

/** The rows of a builder's bill (missing first, the largest gap first), with the block kinds of each item. */
export function billRows(b: Bill, blocksOf: ReadonlyMap<string, readonly string[]> = new Map()): BillRow[] {
  // what the bill gets with `!get`, shared out to the rows whose making uses it (each unit counted once)
  const getsLeft = new Map(b.get.map((g) => [g.item, g.n]));
  const takeGet = (item: string, n: number): number => {
    const left = getsLeft.get(item) ?? 0;
    const t = Math.min(left, n);
    if (t > 0) getsLeft.set(item, left - t);
    return t;
  };
  const cannotWhy = new Map(b.cannot.map((c) => [c.item, c.why]));
  const rows = b.items.map((it) => rowOf(it, takeGet, cannotWhy, blocksOf));
  return rows.sort((x, y) => Number(y.missing > 0) - Number(x.missing > 0) || Number(y.cannot > 0) - Number(x.cannot > 0) || y.missing - x.missing || y.need - x.need || x.item.localeCompare(y.item));
}

function rowOf(it: BillItem, takeGet: (item: string, n: number) => number, cannotWhy: ReadonlyMap<string, string>, blocksOf: ReadonlyMap<string, readonly string[]>): BillRow {
  const carried = Math.min(it.need, it.loose + it.boxed);
  const home = Math.min(it.need - carried, it.home);
  const missing = Math.max(0, it.need - carried - home);
  const base = { item: it.item, name: plainName(it.item), need: it.need, carried, home, missing, cannot: Math.min(missing, it.short), blocks: [...(blocksOf.get(it.item) ?? [it.item])] };
  if (missing === 0) return { ...base, how: 'have', words: '' };
  if (it.make <= 0) {
    const why = cannotWhy.get(it.item);
    return { ...base, how: 'cannot', words: `I cannot get ${missing === 1 ? 'it' : 'them'} by myself${why ? ` (${why})` : ''}` };
  }
  let mins: number | undefined = 0;
  const got: string[] = [];
  /** The minutes of an item got with `!get` (unknown pace: undefined from then on). */
  const paced = (item: string, n: number): void => {
    const t = takeGet(item, n);
    if (t <= 0) return;
    const v = getVerb(item);
    if (v) got.push(v);
    if (mins !== undefined) mins = v === 'mine' && PACED_MINE.has(item) ? mins + t / MINE_PER_MIN : undefined;
  };
  let how: HowKind;
  let words: string;
  if (it.how === 'craft' || it.how === 'smelt') {
    how = it.how;
    const inputs = parsePairs(it.from);
    for (const x of inputs) paced(x.item, x.n);
    if (it.how === 'smelt' && mins !== undefined) mins += (it.make * SMELT_S) / 60;
    const verbs = [...new Set(got)].map((v) => VERB_WORDS[v as 'mine' | 'gather' | 'hunt']);
    words = `${it.how} ${it.make < missing ? `${num(it.make)} ` : ''}from ${inputs.map((x) => countName(x.n, x.item)).join(', ') || 'what I have'}${verbs.length ? `, which I would ${verbs.join(' and ')}` : ''}`;
  } else {
    paced(it.item, it.make);
    const v = getVerb(it.item);
    how = v ?? 'get';
    words = v ? `I would ${VERB_WORDS[v]} ${it.make < missing ? num(it.make) : missing === 1 ? 'it' : 'them'}` : `I would get ${missing === 1 ? 'it' : 'them'}`;
  }
  if (base.cannot > 0) words += `; ${num(base.cannot)} I cannot get by myself${cannotWhy.get(it.item) ? ` (${cannotWhy.get(it.item)})` : ''}`;
  return { ...base, how, words, ...(mins !== undefined ? { mins } : {}) };
}

/** The totals of a bill's rows. */
export function billTotal(rows: readonly BillRow[]): BillTotal {
  const short = rows.filter((r) => r.missing > 0);
  const cannot = short.filter((r) => r.cannot > 0).length;
  const known = short.every((r) => r.mins !== undefined);
  const mins = known ? short.reduce((a, r) => a + (r.mins ?? 0), 0) : undefined;
  const ready = rows.length - short.length;
  let text: string;
  if (!short.length) text = rows.every((r) => r.home === 0) ? `all ${plural(rows.length, 'kind')} carried` : `all ${plural(rows.length, 'kind')} at home or carried`;
  else {
    text = `missing ${plural(short.length, 'kind')}`;
    if (cannot) text += `, ${cannot === short.length ? (cannot === 1 ? 'which' : 'all of which') : cannot} I cannot get by myself`;
    else if (mins !== undefined) text += `, ${minsText(mins)} to get ${short.length === 1 ? 'it' : 'them'}`;
  }
  return { kinds: rows.length, ready, missing: short.length, cannot, ...(mins !== undefined ? { mins } : {}), text };
}

/** A design's bill from the need, the builder's bill of it and the kinds of each item. */
export function designBillOf(need: Map<string, number>, bill: Bill, blocksOf: ReadonlyMap<string, readonly string[]> = new Map()): DesignBill {
  const rows = billRows(bill, blocksOf);
  return { need, bill, rows, total: billTotal(rows) };
}

/**
 * The one materials fact a short reply says: `all materials at home`, `all materials carried`, `missing 248 cobbled
 * deepslate stairs (I can get them)`, `missing 248 cobbled deepslate stairs and 2 more kinds, 1 I cannot get by myself`.
 */
export function materialsFact(rows: readonly BillRow[]): string {
  const short = rows.filter((r) => r.missing > 0);
  if (!short.length) return rows.length === 0 ? 'no materials' : rows.some((r) => r.home > 0) ? 'all materials at home' : 'all materials carried';
  const first = short[0]!;
  const more = short.length - 1;
  const cannot = short.filter((r) => r.cannot > 0).length;
  const head = `missing ${countName(first.missing, first.item)}${more ? ` and ${plural(more, 'more kind')}` : ''}`;
  if (cannot === 0) return `${head} (I can get ${short.length === 1 && first.missing === 1 ? 'it' : 'them'})`;
  if (cannot === short.length) return `${head}, which I cannot get by myself`;
  return `${head}, ${cannot} of them I cannot get by myself`;
}

/** A missing row in a chat list: `248 cobbled deepslate stairs (craft from 372 cobbled deepslate, which I would mine: about 6 min)`. */
export function missingText(r: BillRow): string {
  return `${countName(r.missing, r.item)} (${r.words}${r.mins !== undefined && r.mins > 0 ? `: ${minsText(r.mins)}` : ''})`;
}

/**
 * `!design bill <name>` and `!build materials design <name>`: brief, missing kinds first, then how many kinds are at
 * home or carried: `bill for hut: missing 248 cobbled deepslate stairs (...), 12 lantern (...); 18 kinds at home or
 * carried (the table: the panel's Designs)`. Words; the caller fits them to the chat.
 */
export function billWords(label: string, rows: readonly BillRow[], max = BILL_WORDS_MAX): string {
  const short = rows.filter((r) => r.missing > 0);
  const ready = rows.length - short.length;
  const tail = ' (the table and swaps: the panel, Designs)';
  if (!rows.length) return `bill for ${label}: nothing to build (every cell holds its block)`;
  if (!short.length) return `bill for ${label}: ${billTotal(rows).text}${tail}`;
  const total = billTotal(rows);
  const time = total.mins !== undefined && total.mins >= 1 ? `; ${minsText(total.mins)} to get it all` : '';
  const end = `${ready ? `; and ${plural(ready, 'kind')} at home or carried` : ''}${time}${tail}`;
  const head = `bill for ${label}: missing `;
  // whole entries while they fit, the rest counted (chat-style rule 7)
  const shown: string[] = [];
  for (let i = 0; i < short.length; i++) {
    const rest = short.length - i - 1;
    const next = [...shown, missingText(short[i]!)].join(', ');
    const more = rest ? `, and ${plural(rest, 'more missing kind')}` : '';
    if (shown.length && Buffer.byteLength(`${head}${next}${more}${end}`, 'utf8') > max) break;
    shown.push(missingText(short[i]!));
  }
  const left = short.length - shown.length;
  return `${head}${shown.join(', ')}${left ? `, and ${plural(left, 'more missing kind')}` : ''}${end}`;
}

/** The bytes `billWords` keeps to: three chat lines of 250 with room for their breaks (skills/build/reply.ts). */
export const BILL_WORDS_MAX = 680;
