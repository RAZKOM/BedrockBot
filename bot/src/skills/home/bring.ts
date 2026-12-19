// docs/dev/home.md "Bring", decision 0040: `!bring <item> [n] [to <player>|home]` takes
// stored items out of the chests at home (by the chest memory) and carries them to the owner. `!get`
// makes new things and ends at home; `!bring` moves things that are already stored. This file is the
// pure part: what the owner's word means, how much is where, and which chests to visit.
//
//   resolve   the word -> the item names that count: the names the chest memory (or the inventory)
//             knows that match it (`torches` -> torch, `shulker` -> any shulker box), then the `!get`
//             catalog's (`iron` -> iron_ingot, raw_iron; `wood` -> any log)
//   plan      what the bot carries counts first; then loose stacks, nearest chest first, by the
//             memory's counts; only when the loose stacks are not enough, full shulker boxes holding
//             the item (the whole box is taken: the box is then the only source, the reply says so)
//             decision 0052, docs/dev/home.md "Bring": the shulker boxes by what one box holds
//             (ChestRecord.boxList), with one threshold, half a full box of the item (HALF: 27 stacks / 2,
//             864 dirt, 216 ender pearls):
//               still needed >= HALF   whole boxes (one inventory slot each) mostly full of the item (>= HALF of
//                                      it), the fullest first, before the loose stacks: `!bring dirt 1000` brings
//                                      a full box, not 16 stacks
//               after the loose stacks a box holding nothing but the item is taken whole when what is still
//                                      needed is at least what it holds (it would be emptied anyway)
//               else                   the bot takes the box out, places it next to itself, takes just what is
//                                      needed, picks the box up and puts it back into its chest (`extract`: a
//                                      mixed box, or a need smaller than the box; the box holding enough with
//                                      the least in it, else the fullest; never a bot_loot box); `!bring dirt
//                                      10` from a chest of dirt boxes brings 10 dirt. An extract never empties
//                                      a box, so no box goes back empty (it would count as a spare)
//
// The logistics (logistics.ts `withdraw`) plans again before every chest trip with the memory as
// that trip left it, so a chest that held less than remembered only sends the bot on to the next one.
import type { ChestRecord } from '../../world/cache/chests.ts';
import type { Vec3 } from '../../world/types.ts';
import { isShulkerBox, maxStackOf } from '../container/chest.ts';
import { BOX_SLOTS } from './boxing.ts';
import { entryFor, normaliseName, splitItemCount } from '../items/catalog.ts';
import { chestKey, itemMatches, itemQuery, partnerKeys } from './memory.ts';

/** What `!bring` looks for. */
export interface BringItem {
  /** The owner's word, normalised (`torch`, `iron`, `shulker_box`). */
  word: string;
  /** Item names that count, the preferred first (loose stacks of the first name are taken first). */
  names: string[];
  /** Any shulker box counts (`!bring shulker`): empty boxes are taken before full ones. */
  boxes: boolean;
}

/** Whether an item name counts for the request. */
export function bringMatches(item: BringItem, name: string): boolean {
  const n = name.replace(/^minecraft:/, '');
  return item.boxes ? isShulkerBox(n) : item.names.includes(n);
}

/** Sum of the counts that match. */
export function countOf(item: BringItem, counts: Readonly<Record<string, number>> | undefined): number {
  let n = 0;
  for (const [k, v] of Object.entries(counts ?? {})) if (bringMatches(item, k)) n += v;
  return n;
}

/**
 * The owner's word -> the item names that count. `known`: item names the chest memory and the
 * inventory hold (exact names win over the catalog's: `!bring torches` is torch, `!bring shulker` any box).
 */
export function resolveBringItem(raw: string, known: Iterable<string> = []): BringItem {
  const word = itemQuery(normaliseName(raw));
  if (word === 'shulker_box') return { word, names: ['shulker_box'], boxes: true };
  const names: string[] = [];
  const add = (n: string) => {
    if (!names.includes(n)) names.push(n);
  };
  const knownList = [...new Set([...known].map((k) => k.replace(/^minecraft:/, '')))];
  // an exact item name the memory or the inventory holds is that item only (`!bring stone 192` from a build's fetch is
  // stone, not the cobblestone the catalog's `stone` entry mines; `raw_iron` is not iron ingots)
  if (knownList.includes(word)) return { word, names: [word], boxes: false };
  const e = entryFor(word);
  // ores: the ingot first (what an owner who says "iron" usually wants), then the raw ore item, then the rest
  if (e?.strategy === 'mine' && e.item.startsWith('raw_')) {
    const base = e.item.slice(4);
    add(`${base}_ingot`);
    add(e.item);
  }
  for (const k of knownList) if (!isShulkerBox(k) && itemMatches(word, k)) add(k);
  if (e) {
    if (e.strategy === 'gather' && e.item === 'logs') for (const k of knownList) if (k.endsWith('_log') || k.endsWith('_stem')) add(k);
    add(e.item);
  }
  if (names.length === 0) add(word); // nothing knows it: the reply names the word
  return { word, names, boxes: false };
}

/** The default amount: one stack of the first name (a shulker box: one). */
export function defaultCount(item: BringItem): number {
  return item.boxes ? 1 : maxStackOf(item.names[0] ?? item.word);
}

/** Records the bring may take from: read, reachable, not the other half of a double chest. */
export function sourceRecords(records: readonly ChestRecord[]): ChestRecord[] {
  const partners = partnerKeys(records);
  return records.filter((r) => r.readAt > 0 && r.size > 0 && !r.unreachable && !partners.has(chestKey(r)));
}

/** Loose items and items inside full shulker boxes the memory knows, in all. */
export function stockOf(records: readonly ChestRecord[], item: BringItem): { loose: number; boxed: number; chests: number } {
  let loose = 0;
  let boxed = 0;
  let chests = 0;
  for (const r of sourceRecords(records)) {
    const l = countOf(item, r.contents);
    const b = item.boxes ? 0 : countOf(item, r.inBoxes);
    loose += l;
    boxed += b;
    if (l + b > 0) chests++;
  }
  return { loose, boxed, chests };
}

/** One chest trip of a plan. */
export interface BringSource {
  key: string;
  pos: Vec3;
  kind: string;
  /** Items planned from this chest (a box source: the items inside its boxes, up to what is needed). */
  take: number;
  /** Take whole shulker boxes holding the item (the loose stacks are not enough). */
  box: boolean;
  /** take `take` items out of one shulker box of this chest; the box goes back. */
  extract?: true;
  /** whole boxes planned (a `box` source). */
  boxes?: number;
}

/** half a full shulker box of the item: a need this big takes boxes whole, a smaller one takes items out of a box. */
export function halfBox(item: BringItem): number {
  return Math.floor((BOX_SLOTS * maxStackOf(item.names[0] ?? item.word)) / 2);
}

/** what each full box of a record holds (older records without the per-box list: their boxes as one). */
export function boxesOf(r: ChestRecord): Record<string, number>[] {
  return r.boxList ?? (r.inBoxes && Object.keys(r.inBoxes).length ? [r.inBoxes] : []);
}

/** whole boxes while at least `half` is still needed (see the file comment). */
export function takesWhole(left: number, half: number): boolean {
  return left >= half;
}

/**
 * a box holding `inside` of the item (`total` items in all) is taken whole with `left` still needed: mostly
 * full of it for a big need, or nothing but the item and no more than is needed (see the file comment).
 */
export function wholeOk(inside: number, total: number, left: number, half: number, extract = false): boolean {
  if (inside <= 0) return false;
  return (!extract && takesWhole(left, half) && inside >= half) || (inside === total && inside <= left);
}

/** the box to take items out of: the one holding enough with the least of it, else the fullest (indices into `counts`). */
export function extractChoice(counts: readonly number[], left: number): number | undefined {
  let best: number | undefined;
  for (let i = 0; i < counts.length; i++) {
    const n = counts[i]!;
    if (n <= 0) continue;
    if (best === undefined) {
      best = i;
      continue;
    }
    const b = counts[best]!;
    const enough = n >= left;
    if (enough && (b < left || n < b)) best = i;
    else if (!enough && b < left && n > b) best = i;
  }
  return best;
}

export interface BringPlan {
  want: number;
  /** Carried already (counts first). */
  carried: number;
  /** Still to take from the chests. */
  need: number;
  sources: BringSource[];
  /** Loose items and box contents the memory knows of. */
  loose: number;
  boxed: number;
  /** What the chests cannot give (need beyond loose + boxed). */
  short: number;
}

const dist = (r: Vec3, o: Vec3 | undefined): number => (o ? Math.hypot(r.x + 0.5 - o.x, r.y + 0.5 - o.y, r.z + 0.5 - o.z) : 0);

/**
 * The plan (see the file comment): nearest chests first; big needs take full boxes first, small ones take items out of a box.
 * `extract` (Track RF50, a `!get` take: Realm check 46): no box is taken whole unless the take empties it; the items come
 * out of it at the chest and the box goes back (on the Realm `!get carrot 900` took a box of 1 728 whole, emptied it
 * partly where the bot stood and the next unload filed the box of 828 in another chest).
 */
export function planBring(records: readonly ChestRecord[], item: BringItem, want: number, carried: number, origin?: Vec3, rank?: (r: ChestRecord) => number, extract = false): BringPlan {
  const need = Math.max(0, want - carried);
  // (Track RF21, F4: `rank`, a chest ranked higher first, then the nearest: the best bow across the home chests)
  const list = sourceRecords(records).sort((a, b) => (rank ? rank(b) - rank(a) : 0) || dist(a, origin) - dist(b, origin));
  const stock = stockOf(list, item);
  const plan: BringPlan = { want, carried, need, sources: [], loose: stock.loose, boxed: stock.boxed, short: 0 };
  let left = need;
  const half = halfBox(item);
  // every box holding the item, by chest (nearest chest first)
  const boxes = item.boxes ? [] : list.flatMap((r, ri) => boxesOf(r).map((b) => ({ r, ri, n: countOf(item, b), total: Object.values(b).reduce((a, x) => a + x, 0), used: false }))).filter((b) => b.n > 0);
  const src = (r: ChestRecord, take: number, box: boolean, extract = false): void => {
    const key = chestKey(r);
    const last = plan.sources.at(-1);
    if (last?.key === key && last.box === box && !extract && !last.extract) {
      last.take += take;
      if (box) last.boxes = (last.boxes ?? 0) + 1;
    } else plan.sources.push({ key, pos: { x: r.x, y: r.y, z: r.z }, kind: r.kind, take, box, ...(box ? { boxes: 1 } : {}), ...(extract ? { extract: true as const } : {}) });
  };
  const whole = (minimum: number): void => {
    for (const b of [...boxes].sort((x, y) => y.n - x.n || x.ri - y.ri)) {
      if (!takesWhole(left, half)) break;
      if (b.used || b.n < minimum) continue;
      b.used = true;
      src(b.r, Math.min(left, b.n), true);
      left -= b.n;
    }
  };
  // a big need: boxes mostly full of the item before the loose stacks
  if (!extract) whole(half);
  for (const r of list) {
    if (left <= 0) break;
    const n = Math.min(left, countOf(item, r.contents));
    if (n <= 0) continue;
    src(r, n, false);
    left -= n;
  }
  // the loose stacks were not enough: a box of nothing but the item whole when it would be emptied anyway, else items
  // out of one box at a time
  while (left > 0) {
    for (const b of [...boxes].sort((x, y) => y.n - x.n || x.ri - y.ri)) {
      if (b.used || !wholeOk(b.n, b.total, left, half, extract)) continue;
      b.used = true;
      src(b.r, b.n, true);
      left -= b.n;
    }
    if (left <= 0) break;
    const rest = boxes.filter((b) => !b.used);
    const i = extractChoice(rest.map((b) => b.n), left);
    if (i === undefined) break;
    const b = rest[i]!;
    b.used = true;
    const n = Math.min(left, b.n);
    src(b.r, n, false, true);
    left -= n;
  }
  plan.short = Math.max(0, left);
  return plan;
}

/** `!bring` arguments: `<item words> [n] [to <player>|home]`, `[n] <item>`. */
export function parseBringArgs(args: readonly string[]): { name: string; count: number | undefined; to: string | undefined; ender?: true } | { error: string } {
  const words = [...args];
  let to: string | undefined;
  // Track EC1: `from ender` (`from my ender chest`, before or after `to ...`): out of the bot's ender chest
  let ender = false;
  const fi = words.findIndex((w) => w.toLowerCase() === 'from');
  if (fi >= 0) {
    let k = fi + 1;
    if (words[k]?.toLowerCase() === 'my') k++;
    const w = words[k]?.toLowerCase();
    if (w === 'ender_chest' || w === 'ender') {
      k++;
      if (w === 'ender' && words[k]?.toLowerCase() === 'chest') k++;
    } else return { error: 'from ender' };
    words.splice(fi, k - fi);
    ender = true;
  }
  const ti = words.findIndex((w) => w.toLowerCase() === 'to');
  if (ti >= 0) {
    const rest = words.slice(ti + 1);
    if (rest.length !== 1 || !/^[A-Za-z0-9_]{1,16}$/.test(rest[0]!)) return { error: 'to <player> or to home' };
    to = rest[0]!.toLowerCase() === 'home' ? 'home' : rest[0]!;
    words.splice(ti);
  } else if (words.length > 1 && words[words.length - 1]!.toLowerCase() === 'home') {
    to = 'home';
    words.pop();
  }
  // `me` = the sender (`!bring me 64 torches`, `!bring torches to me`)
  if (to?.toLowerCase() === 'me') to = undefined;
  if (words[0]?.toLowerCase() === 'me') words.shift();
  const s = splitItemCount(words); // either order, like every command that takes an item and a count (catalog.ts)
  if ('error' in s) return s;
  if (s.words.length === 0) return { error: 'no item' };
  if (s.count !== undefined && (s.count < 1 || s.count > 2304)) return { error: 'count must be 1 to 2304' };
  return { name: s.words.join('_'), count: s.count, to, ...(ender ? { ender: true as const } : {}) };
}

const MASS = new Set(['coal', 'charcoal', 'redstone', 'dirt', 'sand', 'red_sand', 'gravel', 'cobblestone', 'stone', 'cobbled_deepslate', 'netherrack', 'clay', 'glass', 'wheat', 'string', 'gunpowder', 'sugar', 'lapis_lazuli', 'quartz', 'bread', 'leather', 'iron', 'gold', 'copper', 'obsidian', 'tuff', 'deepslate', 'andesite', 'diorite', 'granite', 'calcite', 'flint', 'beef', 'mutton', 'chicken', 'rabbit', 'wood', 'logs']);

/** `64 torches`, `1 torch`, `20 coal`, `2 shulker boxes` (item names as the bot knows them). */
export function itemsText(n: number, name: string): string {
  const w = name.replace(/^minecraft:/, '');
  if (n === 1 || MASS.has(w) || w.endsWith('s')) return `${n} ${isShulkerBox(name) ? 'shulker box' : w}`;
  if (isShulkerBox(name)) return `${n} shulker boxes`;
  if (/(ch|sh|x)$/.test(w)) return `${n} ${w}es`;
  return `${n} ${w}s`;
}
