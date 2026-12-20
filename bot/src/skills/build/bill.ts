// The bill of materials (Track B2, docs/build.md "Bill of materials", ADR 0125): for each item a build places,
// what the bot has (the usable inventory, the carried shulker boxes, the chests at home as its chest memory
// knows them), what it can make and from what (the server's grid recipes through the craft chain, and the
// furnace recipes the smelter knows, down to raw materials `!get` gets), and what it cannot get. Pure: the counts,
// the recipe index and the rules in, the bill out; `!build materials` says it and `fetch` works through it
// (chat/commands-build.ts).
//
// The order the bill takes things in: an item the build places comes out of the inventory, then out of the
// carried boxes (the runner takes it out of a box itself, Track BJ), then out of the home chests (`!bring`).
// What is still short is made: the craft chain plans every short item at once on one pool (what is left in the
// inventory, in the carried boxes and in the home chests: Track B4, one shared pool), so two items that need the same
// planks are counted once; what the making uses comes out of the inventory first, then out of the carried boxes
// (`unbox`: fetch takes it out on the spot), then out of the home chests (`bring`). What the chain cannot craft is smelted when the furnace makes it (glass from sand, stone from
// cobblestone, smooth stone from stone, bricks from clay balls), its input taken from the pool or itself smelted,
// crafted or got; a raw material comes from the pool, else `!get`. Smelting needs a furnace (crafted from 8
// cobblestone and set down by `!furnace` when none stands where `!smelt` looks and none is carried) and fuel: a
// furnace item burns 8 smelts a coal or charcoal and 1.5 a plank or log; what the pool holds is burned in that
// order, and logs are got for the rest.
import { planChain, TAG_DEFAULT, type ChainOptions, type ChainStep } from '../craft/chain.ts';
import { TAGS, usablePool, type RecipeIndex } from '../craft/recipes.ts';
import { fuelRank, fuelValue } from '../food/finder.ts';
import { maxDurability } from '../survival/tools.ts'; // Track B21: a tool's craft
import { PLANNED_SMELTS, SMELTS } from '../food/smelt.ts';
import { lookup, notGotIn } from '../items/catalog.ts';
import { maxStackOf } from '../container/chest.ts';
import type { ItemStack } from '../../world/types.ts';

type Counts = ReadonlyMap<string, number>;
type Index = Pick<RecipeIndex, 'byOutput'> & Partial<Pick<RecipeIndex, 'outputs2'>>;

/** Smelt output -> its inputs (best first), from the smelter's table. */
export const SMELT_INPUTS: ReadonlyMap<string, readonly string[]> = (() => {
  const m = new Map<string, string[]>();
  for (const [i, o] of Object.entries(SMELTS)) m.set(o, [...(m.get(o) ?? []), i]);
  return m;
})();

/** How `!get` gets a raw material: the command and how many of the item one counted unit gives. */
export interface GetHow {
  /** The `!get` item (`clay` for clay balls: a clay block drops 4). */
  item: string;
  per: number;
}

/** Raw materials `!get` gets under another name. */
const GET_ALIASES: Readonly<Record<string, GetHow>> = {
  clay_ball: { item: 'clay', per: 4 },
  // Track B17 (decision 0146): `!get snowball n` digs n snow blocks or layers (a snow block drops 4 snowballs)
  snowball: { item: 'snowball', per: 4 },
};

/**
 * Track B17 (decision 0146): the items made from snowballs (a snow block: 4 snowballs; 6 snow layers: 3 snow blocks,
 * the server's recipes): what `noSnow` explains when the bill cannot get them.
 */
export const SNOW_ITEMS: ReadonlySet<string> = new Set(['snowball', 'snow', 'snow_layer']);

/** Track B11: the Silk Touch enchantment's id (a block dug with it drops itself). */
export const ENCH_SILK_TOUCH = 16;

/** Track B11: a digging tool with Silk Touch is among `slots` (the inventory). */
export function carriesSilkTouch(slots: readonly (Pick<ItemStack, 'name' | 'count' | 'enchants'> | null | undefined)[]): boolean {
  return slots.some((s) => !!s && s.count > 0 && /_(pickaxe|shovel|axe|hoe)$/.test(s.name) && (s.enchants ?? []).some((e) => e.id === ENCH_SILK_TOUCH && e.lvl > 0));
}

/**
 * `!get` can get `item` (a gather, mine or hunt in the catalog; farming never ends by itself and is not used).
 * Track B11 (decision 0136): only when the get brings the item itself. A mined block whose drop is something else (an
 * ore drops its raw metal or gem, stone cobblestone, deepslate cobbled deepslate) is not got unless a Silk Touch tool is
 * carried (`silk`): `!get copper_ore 2` mined raw copper 30 times in one round of a build that places copper ore. An
 * ingot stays (`!get` mines and smelts it itself).
 */
export function getHow(item: string, o: { silk?: boolean } = {}): GetHow | undefined {
  const a = GET_ALIASES[item];
  if (a) return a;
  const l = lookup(item);
  // Track B9 (decision 0134): a gather chops natural logs; `!get stripped_pale_oak_log` (a word the catalog takes for
  // the logs) brought none of the stripped ones the bill asked for and the build stopped at its third section
  if (l.strategy === 'gather' && l.item !== item) return undefined;
  if (l.strategy === 'mine' && l.item !== item && !PLANNED_SMELTS[item] && !o.silk) return undefined;
  return l.strategy === 'gather' || l.strategy === 'mine' || l.strategy === 'hunt' ? { item, per: 1 } : undefined;
}

/** Track B11: why `!get` does not get a mined block whose drop is something else (getHow), or undefined. */
export function otherDrop(item: string): string | undefined {
  const l = lookup(item);
  return l.strategy === 'mine' && l.item !== item && !PLANNED_SMELTS[item] ? `!get brings ${l.item}: the block itself needs a Silk Touch tool` : undefined;
}

/** The items a block needs (a double slab is two slabs; Track B2). */
export function itemsOfBlock(item: string): { item: string; n: number } {
  const m = /^(?:(.+)_double_slab|double_(cut_copper)_slab|(.+)_double_(cut_copper)_slab)$/.exec(item);
  if (!m) return { item, n: 1 };
  const base = m[1] ?? m[2] ?? `${m[3]}_${m[4]}`;
  return { item: `${base}_slab`, n: 2 };
}

/** A plan's materials (item -> count) with double slabs as their slabs. */
export function billNeeds(materials: Readonly<Record<string, number>>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, v] of Object.entries(materials)) {
    const { item, n } = itemsOfBlock(k);
    out.set(item, (out.get(item) ?? 0) + v * n);
  }
  return out;
}

export interface BillItem {
  item: string;
  need: number;
  /** Taken from the usable inventory, the carried boxes, the home chests. */
  loose: number;
  boxed: number;
  home: number;
  /** Made: crafted or smelted (`how`), `from` its direct inputs (`12 oak_planks`). */
  make: number;
  how?: 'craft' | 'smelt';
  from?: string;
  /** Still short after everything: cannot get. */
  short: number;
  /** Track F23: carried of this item but kept (the kit, a box that holds items): `1 more is the fireworks box, kept`. */
  kept?: string;
}

export interface BillSmelt {
  input: string;
  output: string;
  n: number;
  /** Smelt chains: 0 for a smelt the build needs, 1 for its input's smelt (stone for smooth stone), ... */
  depth: number;
}

/** Fuel burned for the smelts; planks crafted `from` logs first when it says so. */
export interface BillFuel {
  item: string;
  n: number;
  from?: { item: string; n: number };
}

export interface Bill {
  items: BillItem[];
  /** Taken out of the home chests (`!bring <item> <n> home`): build items and materials. */
  bring: { item: string; n: number }[];
  /**
   * Track B4 (decision 0129): materials the making takes out of the carried boxes (logs for planks, sand for glass,
   * cobblestone for a furnace); the build's own blocks in the boxes are not here (the runner takes them out on site).
   */
  unbox: { item: string; n: number }[];
  /** The craft chain (ingredients first; the furnace left out: `!furnace` crafts it). */
  crafts: ChainStep[];
  /**
   * Track RF58: every kind a step of the craft chain uses (its `uses`), the made-first crafts' too: a take of what the
   * crafts use brings them (nextFetchStep's craft class), so the crafts are made of what the bill line names.
   */
  craftUses?: string[];
  /** Deepest first. */
  smelts: BillSmelt[];
  /** A furnace to craft and set down (none stands where `!smelt` looks and none is carried). */
  furnace: boolean;
  /** Burned for the smelts. */
  fuel: BillFuel[];
  /** Raw materials `!get` gets (`n` of `item`, `count` for the command). */
  get: { item: string; n: number; command: string; count: number }[];
  cannot: { item: string; n: number; why: string }[];
  /** Nothing to bring, make or get: the inventory and the boxes hold the build. */
  ok: boolean;
  /**
   * Track B27: the scaffold blocks the need is short of (the throwaway kinds carried, less what the build's own cells
   * use, against the scaffold peak) and the kind the bill counts them under (BuildController.billFor). A fetch round asked
   * for a throwaway kind is not done while some are short: a column climbs on all of its blocks at once.
   */
  scaffold?: { item: string; short: number; kinds: readonly string[] };
}

export interface BillInput {
  /** What the build places, by item (billNeeds). */
  need: ReadonlyMap<string, number>;
  /** The usable inventory (the throwaway reserve held back). */
  loose: Counts;
  /** In the carried shulker boxes (Track B4: everything they hold, the making's materials too). */
  boxed?: Counts;
  /** In the home chests (the chest memory). */
  home?: Counts;
  recipes?: Index;
  /** The crafter's plan options (kept items, the craft reserve, a table near). */
  chain?: ChainOptions;
  /** A furnace stands where `!smelt` looks, or one is carried. */
  furnaceNear?: boolean;
  /** How `!get` gets a raw material (default getHow). */
  get?: (item: string) => GetHow | undefined;
  /** Track B11: a Silk Touch tool is carried (getHow: a block whose drop is not itself is got only with one). */
  silk?: boolean;
  /**
   * The throwaway reserve: the kinds and how many the inventory lacks of it now (`throwawayMin` less every throwaway block
   * carried). A throwaway kind brought from home brings that many more, or the reserve would keep what was brought.
   */
  reserve?: { kinds: readonly string[]; short: number };
  /**
   * Track B17 (decision 0146): why `!get snowball` gets none now (`no snow known`, `no shovel carried`): snowballs are
   * then no raw material and a short snow item says this. Undefined: snow can be got.
   */
  noSnow?: string;
  /**
   * Track B20 (decision 0149): the dimension the bot is in (catalog.ts OVERWORLD, NETHER, THE_END): an item whose mined
   * block is generated in another one only (quartz in the overworld) is no raw material, and a short one says so.
   */
  dimension?: number;
  /**
   * Track B20: items a `!get` of this round brought none of: no raw material of a craft for the rest of the round, so the
   * chain picks a recipe whose raw can be got (andesite mined, not made from diorite made from quartz). An item the
   * build places itself is still got (the fetch's own checks stop a get that brings none again).
   */
  failed?: ReadonlySet<string>;
  /**
   * Track B26: the home chests have been read (`home` is what they hold): a build item that cannot be got says first
   * that the home chests are out of it (HOME_OUT), so the owner knows to put more there.
   */
  homeRead?: boolean;
}

/** Track B26: why a build item cannot be got, when the home chests were read and hold none of it (more than they had). */
export const HOME_OUT = 'the home chests are out of it';

const add = (m: Map<string, number>, k: string, n: number): void => {
  if (n) m.set(k, (m.get(k) ?? 0) + n);
};
const take = (m: Map<string, number>, k: string, n: number): number => {
  const h = m.get(k) ?? 0;
  const t = Math.max(0, Math.min(h, n));
  if (t) m.set(k, h - t);
  return t;
};

/** The pool as slots for the craft chain: one stack per item (the chain reads at most 36). */
function poolSlots(pool: Counts, relevant: (name: string) => boolean): ItemStack[] {
  const rows = [...pool.entries()].filter(([, n]) => n > 0);
  rows.sort((a, b) => Number(relevant(b[0])) - Number(relevant(a[0])) || b[1] - a[1]);
  return rows.slice(0, 36).map(([name, count]) => ({ name, count, networkId: 0, metadata: 0 }));
}

/** Every item a recipe, tag member or smelt input could bring into making `targets` (for the 36-slot pool). */
function closure(index: Index | undefined, targets: Iterable<string>, pool: Counts): Set<string> {
  const out = new Set<string>(['crafting_table', 'cobblestone', 'coal', 'charcoal']);
  const tags = new Set<string>();
  const todo = [...targets];
  const seen = new Set<string>();
  for (let i = 0; i < todo.length && seen.size < 400; i++) {
    const t = todo[i]!;
    if (seen.has(t)) continue;
    seen.add(t);
    out.add(t);
    for (const s of SMELT_INPUTS.get(t) ?? []) if (!out.has(s)) todo.push(s);
    for (const r of index?.byOutput(t) ?? []) {
      for (const ing of r.input) {
        if (!ing) continue;
        if (ing.name !== undefined && !out.has(ing.name)) todo.push(ing.name);
        if (ing.tag !== undefined) tags.add(ing.tag);
      }
    }
  }
  for (const tag of tags) {
    const pred = TAGS[tag];
    if (!pred) continue;
    for (const n of pool.keys()) if (pred(n)) out.add(n);
    const def = TAG_DEFAULT[tag];
    if (def) out.add(def);
  }
  for (const n of pool.keys()) if (/(_log|_wood|_planks)$/.test(n)) out.add(n); // fuel and planks
  return out;
}

/** The direct inputs of the first recipe of `item` (`12 oak_planks`), for the bill's "from". */
function directInputs(index: Index | undefined, item: string, n: number, pool: Counts): string | undefined {
  const r = index?.byOutput(item).slice().sort((a, b) => a.priority - b.priority)[0];
  const per = r?.output[0]?.count;
  if (!r || !per) return undefined;
  const crafts = Math.ceil(n / per);
  const by = new Map<string, number>();
  for (const ing of r.input) {
    if (!ing) continue;
    let name = ing.name;
    if (name === undefined && ing.tag !== undefined) {
      const pred = TAGS[ing.tag];
      name = [...pool.entries()].filter(([k, c]) => c > 0 && pred?.(k)).sort((a, b) => b[1] - a[1])[0]?.[0] ?? TAG_DEFAULT[ing.tag] ?? ing.tag;
    }
    if (name === undefined) continue;
    add(by, name, (r.shaped ? 1 : ing.count) * crafts);
  }
  return [...by.entries()].map(([k, v]) => `${v} ${k}`).join(', ');
}

const FUEL_LOG = 'oak_log';

/** The planks a log makes (`stripped_spruce_log` -> `spruce_planks`), or undefined. */
export function planksOf(log: string): string | undefined {
  const m = /^(?:stripped_)?(.+)_(log|wood)$/.exec(log);
  return m ? `${m[1]}_planks` : undefined;
}

/** The bill of materials (see the header). */
export function billOf(input: BillInput): Bill {
  const base = input.get ?? ((item: string) => getHow(item, { silk: input.silk ?? false }));
  // (Track B17: no snowball without snow; Track B20: none of a block of another dimension)
  const getOf = (item: string): GetHow | undefined => (notGot(input, item) !== undefined ? undefined : base(item));
  const pass = (inp: BillInput, withFurnace: boolean) => planBill(inp, getOf, withFurnace);
  const bill = (inp: BillInput) => {
    const first = pass(inp, false);
    return first.smeltCount > 0 && !inp.furnaceNear ? pass(inp, true).bill : first.bill;
  };
  const b = bill(input);
  if (!input.failed?.size) return b;
  // Track B20: a failed get only steers the choice of recipe; it never makes an item one the bill cannot get (the
  // fetch's own checks stop a get that brings none again): with no other way, the bill as if no get had failed (e2e
  // build-layers: a table's oak log brought none, and the craft of the snow layers it was for went ahead without it)
  const plain = bill({ ...input, failed: undefined });
  const known = new Set(plain.cannot.map((c) => c.item));
  return b.cannot.some((c) => !known.has(c.item)) ? plain : b;
}

/** Track RF56: the raw wood a chain may ask a gather for (ChainOptions.far: by kind, whether a source is near). */
const WOOD_RAW = /_(log|stem)$/;

/** Track B20: how `!get` gets an item (`mine:andesite`, `gather:` for any log kind), the items a failed get rules out. */
function getWay(item: string): string {
  const l = lookup(item);
  return l.strategy === 'unknown' ? `item:${item}` : `${l.strategy}:${l.strategy === 'gather' ? '' : (l.target ?? l.item)}`;
}

/** Track B17 / B20: why `!get <item>` gets none now though it knows the item (no snow, another dimension), or undefined. */
function notGot(input: BillInput, item: string): string | undefined {
  if (item === 'snowball' && input.noSnow) return input.noSnow;
  return notGotIn(item, input.dimension);
}

function planBill(input: BillInput, getOf: (item: string) => GetHow | undefined, withFurnace: boolean): { bill: Bill; smeltCount: number } {
  const loose = new Map(input.loose);
  const boxed = new Map(input.boxed ?? []);
  const home = new Map(input.home ?? []);
  const homeUse = new Map<string, number>();
  const items: BillItem[] = [];
  const short: { item: string; n: number }[] = [];
  const needs = [...input.need.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [item, need] of needs) {
    const l = take(loose, item, need);
    const b = take(boxed, item, need - l);
    const h = take(home, item, need - l - b);
    add(homeUse, item, h);
    items.push({ item, need, loose: l, boxed: b, home: h, make: 0, short: 0 });
    if (need - l - b - h > 0) short.push({ item, n: need - l - b - h });
  }
  // the pool the making draws on: what is left loose, in the carried boxes (Track B4) and at home
  const pool0 = new Map<string, number>();
  for (const [k, v] of loose) add(pool0, k, v);
  for (const [k, v] of boxed) add(pool0, k, v);
  for (const [k, v] of home) add(pool0, k, v);
  const targets = [...short];
  if (withFurnace) targets.push({ item: 'furnace', n: 1 });
  const smeltable = (i: string) => SMELT_INPUTS.has(i);
  // (Track B20: a get that brought none this round is no raw material of a craft, nor is any item got the same way: a
  // gather of oak logs that found no tree is a gather of acacia logs too)
  const failedWays = new Set([...(input.failed ?? [])].map(getWay));
  const rawOf = new Map<string, boolean>(); // (Track PV1: asked thousands of times a plan)
  const raw = (i: string): boolean => {
    let v = rawOf.get(i);
    if (v === undefined) rawOf.set(i, (v = (getOf(i) !== undefined && !failedWays.has(getWay(i))) || smeltable(i)));
    return v;
  };
  let crafts: ChainStep[] = [];
  const craftUses = new Set<string>();
  let pool = new Map(pool0);
  const missing: { item: string; n: number }[] = [];
  const crafted = new Set<string>();
  if (targets.length && input.recipes) {
    const rel = closure(input.recipes, targets.map((t) => t.item), pool0);
    const slots = poolSlots(pool0, (n) => rel.has(n));
    // the chain counts a target already carried: none is (the build items were taken out above), but the furnace may be
    // (Track B20: a block the mine digs as it is is got, not crafted from raw materials that must be got too)
    const got = (i: string): boolean => raw(i) && lookup(i).strategy === 'mine';
    // (Track RF56: a log of a kind with no source near: none carried, boxed or at home, none placed by the build)
    const far = (i: string): boolean => WOOD_RAW.test(i) && (pool0.get(i) ?? 0) <= 0 && !input.need.has(i) && (input.chain?.needed?.(i) ?? 0) <= 0;
    const plan = planChain(input.recipes, targets.map((t) => ({ item: t.item, n: t.n })), slots, { ...input.chain, raw, got, far });
    crafts = plan.steps.filter((s) => s.item !== 'furnace');
    for (const s of plan.steps) crafted.add(s.item);
    for (const s of crafts) for (const k of plan.uses?.get(s.item)?.keys() ?? []) craftUses.add(k); // (Track RF58)
    // the pool after the crafts: only what the chain was given can have been used (Track B4: an item it keeps, such as
    // a shulker box in a home chest, or one past its 36 slots, stays in the pool; before, it counted as used and the
    // fetch brought it home: `!bring orange_shulker_box 1 home`)
    if (plan.left) {
      const start = usablePool(slots, input.chain);
      const after = new Map(pool0);
      for (const k of new Set([...start.keys(), ...plan.left.keys()])) {
        const v = (pool0.get(k) ?? 0) - (start.get(k) ?? 0) + (plan.left.get(k) ?? 0);
        if (v > 0) after.set(k, v);
        else after.delete(k);
      }
      pool = after;
    }
    for (const m of plan.missing) missing.push(m);
    // a target the chain left wholly missing was not crafted
    for (const t of targets) if (plan.missing.some((m) => m.item === t.item && m.n >= t.n)) crafted.delete(t.item);
  } else {
    missing.push(...targets);
  }
  // what the chain could not craft: smelted, got, or nothing
  const smelts = new Map<string, BillSmelt>();
  const gets = new Map<string, number>();
  const cannot = new Map<string, { n: number; why: string }>();
  const resolve = (item: string, n: number, depth: number): void => {
    const t = take(pool, item, n);
    n -= t;
    if (n <= 0) return;
    const inputs = SMELT_INPUTS.get(item);
    if (inputs && depth < 4) {
      let rest = n;
      for (const i of inputs) {
        const got = take(pool, i, rest);
        if (got) addSmelt(i, item, got, depth);
        rest -= got;
      }
      if (rest <= 0) return;
      // an ingot `!get` plans itself (mine, then smelt)
      if (PLANNED_SMELTS[item] && item !== 'glass' && getOf(item)) {
        add(gets, item, rest);
        return;
      }
      const i = inputs[0]!;
      addSmelt(i, item, rest, depth);
      resolve(i, rest, depth + 1);
      return;
    }
    if (item.startsWith('minecraft:')) {
      // a tag the chain found no item for: its usual item
      const def = TAG_DEFAULT[item];
      if (def && getOf(def)) add(gets, def, n);
      else cannot.set(item, { n: (cannot.get(item)?.n ?? 0) + n, why: 'no item for this tag' });
      return;
    }
    if (getOf(item)) {
      add(gets, item, n);
      return;
    }
    // (Track B17: snow, snow layers and snowballs say why no snowball can be got)
    const snow = SNOW_ITEMS.has(item) && input.noSnow ? input.noSnow : undefined;
    const why = snow ?? notGot(input, item) ?? (input.recipes ? (input.get ? undefined : otherDrop(item)) ?? 'no recipe and !get does not know it' : 'no recipes yet');
    // Track B26: a build item the read home chests hold no more of says so first (the Realm art's resume stopped on
    // `cannot get 63 light_gray_terracotta (no recipe and !get does not know it)` with the barrels empty of it)
    const out = depth === 0 && input.homeRead && input.need.has(item) ? `${HOME_OUT}; ` : '';
    cannot.set(item, { n: (cannot.get(item)?.n ?? 0) + n, why: `${out}${why}` });
  };
  const addSmelt = (i: string, o: string, n: number, depth: number): void => {
    const k = `${i}>${o}`;
    const s = smelts.get(k);
    if (s) {
      s.n += n;
      s.depth = Math.max(s.depth, depth);
    } else smelts.set(k, { input: i, output: o, n, depth });
  };
  for (const m of missing) resolve(m.item, m.n, 0);
  // fuel: what the pool holds, best first (coal and the like, then planks), then logs crafted into planks (a log
  // burned as it is smelts 1.5 items, as four planks 6)
  const smeltCount = [...smelts.values()].reduce((a, s) => a + s.n, 0);
  const fuel: BillFuel[] = [];
  if (smeltCount > 0) {
    let units = 0;
    const isLog = (k: string) => /(_log|_wood)$/.test(k);
    const kinds = [...pool.entries()].filter(([k, c]) => c > 0 && fuelValue(k) > 0 && !isLog(k) && !input.chain?.keep?.(k)).sort((a, b) => fuelRank(a[0]) - fuelRank(b[0]) || b[1] - a[1]);
    for (const [k] of kinds) {
      if (units >= smeltCount) break;
      const v = fuelValue(k);
      const t = take(pool, k, Math.ceil((smeltCount - units) / v));
      if (t) fuel.push({ item: k, n: t });
      units += t * v;
    }
    if (units < smeltCount) {
      const left = smeltCount - units;
      const logKind = [...pool.entries()].filter(([k, c]) => c > 0 && k.endsWith('_log') && fuelValue(k) > 0 && !input.chain?.keep?.(k)).sort((a, b) => b[1] - a[1])[0]?.[0] ?? FUEL_LOG;
      const planks = planksOf(logKind);
      const asPlanks = planks !== undefined && (input.recipes?.byOutput(planks).length ?? 0) > 0;
      const per = asPlanks ? 4 * fuelValue(planks) : fuelValue(logKind);
      const logs = Math.ceil(left / per);
      const t = take(pool, logKind, logs);
      if (t < logs) add(gets, getOf(logKind) ? logKind : FUEL_LOG, logs - t);
      fuel.push(asPlanks ? { item: planks, n: logs * 4, from: { item: logKind, n: logs } } : { item: logKind, n: logs });
    }
  }
  // what the making used, out of the inventory first, then out of the carried boxes (Track B4), the rest out of the
  // home chests
  const boxUse = new Map<string, number>();
  for (const [k, v] of pool0) {
    const used = v - (pool.get(k) ?? 0);
    if (used <= 0) continue;
    let rest = Math.max(0, used - (loose.get(k) ?? 0));
    const fromBox = Math.min(rest, boxed.get(k) ?? 0);
    add(boxUse, k, fromBox);
    rest -= fromBox;
    add(homeUse, k, Math.min(rest, home.get(k) ?? 0));
  }
  // Track B10 (decision 0135): the table the furnace or a craft needs, when one is in a box or at home and none is
  // carried: the chain counts it as had and puts it back (it is not used up), so nothing brought it (on the test server
  // the table had been parked in an earlier round and `!furnace` said `none craftable`: `!furnace changed nothing`)
  if ((withFurnace || crafts.some((c) => c.table)) && !crafted.has('crafting_table') && (loose.get('crafting_table') ?? 0) <= 0 && !input.chain?.tableNear && (boxUse.get('crafting_table') ?? 0) + (homeUse.get('crafting_table') ?? 0) <= 0) {
    if ((boxed.get('crafting_table') ?? 0) > 0) add(boxUse, 'crafting_table', 1);
    else if ((home.get('crafting_table') ?? 0) > 0) add(homeUse, 'crafting_table', 1);
  }
  // the build items' lines: made or short
  for (const it of items) {
    const s = it.need - it.loose - it.boxed - it.home;
    if (s <= 0) continue;
    const sm = [...smelts.values()].find((x) => x.output === it.item && x.depth === 0);
    const c = cannot.get(it.item);
    if (c) {
      it.short = Math.min(s, c.n);
      it.make = s - it.short;
    } else it.make = s;
    if (sm) {
      it.how = 'smelt';
      it.from = `${sm.n} ${sm.input}`;
    } else if (it.make > 0 && crafted.has(it.item)) {
      it.how = 'craft';
      const f = directInputs(input.recipes, it.item, it.make, pool0);
      if (f) it.from = f;
    } else if (it.make > 0 && gets.has(it.item)) {
      it.from = '!get';
    }
  }
  // the reserve: a throwaway kind brought or got brings or gets the reserve's shortfall too (the reserve would keep it)
  const r = input.reserve;
  if (r && r.short > 0) {
    let left = r.short;
    // Track B4: a throwaway kind taken out of a box (cobblestone for a furnace) takes the shortfall out too
    const unboxed = [...boxUse.entries()].filter(([k, n]) => n > 0 && r.kinds.includes(k)).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (unboxed) {
      const extra = Math.min(left, Math.max(0, (boxed.get(unboxed) ?? 0) - (boxUse.get(unboxed) ?? 0)));
      add(boxUse, unboxed, extra);
      left -= extra;
    }
    const brought = [...homeUse.entries()].filter(([k, n]) => n > 0 && r.kinds.includes(k)).sort((a, b) => b[1] - a[1])[0]?.[0];
    if (brought) {
      const extra = Math.min(left, Math.max(0, (input.home?.get(brought) ?? 0) - (homeUse.get(brought) ?? 0)));
      add(homeUse, brought, extra);
      left -= extra;
    }
    const got = [...gets.keys()].find((k) => r.kinds.includes(k)) ?? (brought && getOf(brought) ? brought : undefined);
    if (left > 0 && got) add(gets, got, left);
  }
  const get = [...gets.entries()].map(([item, n]) => {
    const how = getOf(item) ?? { item, per: 1 };
    return { item, n, command: how.item, count: Math.ceil(n / how.per) };
  });
  const bring = [...homeUse.entries()].filter(([, n]) => n > 0).map(([item, n]) => ({ item, n }));
  const unbox = [...boxUse.entries()].filter(([, n]) => n > 0).map(([item, n]) => ({ item, n }));
  const bill: Bill = {
    items,
    bring,
    unbox,
    crafts,
    ...(craftUses.size ? { craftUses: [...craftUses] } : {}),
    smelts: [...smelts.values()].sort((a, b) => b.depth - a.depth),
    furnace: withFurnace,
    fuel,
    get,
    cannot: [...cannot.entries()].map(([item, c]) => ({ item, ...c })),
    ok: false,
  };
  bill.ok = bring.length === 0 && unbox.length === 0 && crafts.length === 0 && smelts.size === 0 && get.length === 0 && cannot.size === 0 && items.every((i) => i.loose + i.boxed >= i.need);
  return { bill, smeltCount };
}

// ---- the bill as chat lines -----------------------------------------------------------------------------

const stockText = (it: BillItem): string => {
  const parts: string[] = [];
  if (it.loose) parts.push(`${it.loose} carried`);
  if (it.boxed) parts.push(`${it.boxed} in my boxes`);
  if (it.home) parts.push(`${it.home} at home`);
  return parts.length ? parts.join(', ') : 'none';
};

/** One entry a build item: `oak_stairs 8: have none; craft 8 from 12 oak_planks`. */
export function billItemText(it: BillItem): string {
  const parts = [`have ${stockText(it)}${it.kept ? ` (${it.kept})` : ''}`];
  if (it.make > 0) parts.push(it.how === 'smelt' ? `smelt ${it.make} from ${it.from ?? '?'}` : it.how === 'craft' ? `craft ${it.make}${it.from ? ` from ${it.from}` : ''}` : `get ${it.make} with !get`);
  if (it.short > 0) parts.push(`cannot get ${it.short}`);
  return `${it.item} ${it.need}: ${parts.join('; ')}`;
}

/** The bill's steps in the order `fetch` takes them (`from home: 15 oak_log, 4 sand`, `smelt 4 sand -> glass`). */
export function billSteps(b: Bill): string[] {
  const steps: string[] = [];
  if (b.unbox.length) steps.push(`from my boxes: ${b.unbox.map((x) => `${x.n} ${x.item}`).join(', ')}`); // Track B4
  if (b.bring.length) steps.push(`from home: ${b.bring.map((x) => `${x.n} ${x.item}`).join(', ')}`);
  if (b.get.length) steps.push(`!get ${b.get.map((x) => `${x.item === x.command ? '' : `${x.command} for `}${x.n} ${x.item}`).join(', ')}`);
  const madeFirst = b.crafts.filter((c) => !b.items.some((i) => i.item === c.item));
  if (madeFirst.length) steps.push(`craft first ${madeFirst.map((c) => `${c.n} ${c.item}`).join(', ')}`);
  if (b.furnace) steps.push('a furnace (8 cobblestone)');
  if (b.smelts.length) steps.push(`smelt ${b.smelts.map((s) => `${s.n} ${s.input} -> ${s.output}`).join(', ')}`);
  if (b.fuel.length) steps.push(`fuel ${b.fuel.map((f) => `${f.n} ${f.item}${f.from ? ` (from ${f.from.n} ${f.from.item})` : ''}`).join(', ')}`);
  if (b.cannot.length) steps.push(`cannot get ${cannotText(b.cannot)}`);
  return steps;
}

/** Track B5: what cannot be got, the items one reason covers together and the reason once (`2297 smooth_quartz, 364 moss_block (why)`). */
export function cannotText(cannot: readonly { item: string; n: number; why: string }[]): string {
  const by = new Map<string, string[]>();
  for (const c of cannot) by.set(c.why, [...(by.get(c.why) ?? []), `${c.n} ${c.item}`]);
  return [...by].map(([why, xs]) => `${xs.join(', ')} (${why})`).join(', ');
}

/** A chat line of the bill at most (the chat cuts a reply at 256 characters: Chat's maxReplyLength). */
export const BILL_LINE_MAX = 250;

/** Steps as words for packLines: each split at its commas, `;` after every step but the last. */
export function stepWords(steps: readonly string[]): string[] {
  return steps.flatMap((s, k) => {
    const parts = s.split(', ');
    return parts.map((p, i) => (i < parts.length - 1 ? `${p},` : k < steps.length - 1 ? `${p};` : p));
  });
}

/** The bill's chat lines (after the materials line), each within `max` bytes; empty when the bill is ok. */
export function billLines(label: string, b: Bill, max = BILL_LINE_MAX): string[] {
  if (b.ok) return [];
  const entries = b.items.map(billItemText);
  const steps = billSteps(b);
  return packLines([`bill for ${label}:`, ...entries.map((e, i) => (i < entries.length - 1 ? `${e} |` : e))], max).concat(steps.length ? packLines(['bill:', ...stepWords(steps)], max) : []);
}

/** Words into lines of at most `max` bytes, joined by spaces (a word longer than that is cut). */
export function packLines(words: readonly string[], max = BILL_LINE_MAX): string[] {
  const out: string[] = [];
  let cur = '';
  const size = (s: string) => Buffer.byteLength(s, 'utf8');
  for (const w0 of words) {
    const w = size(w0) > max ? w0.slice(0, max - 3) + '...' : w0;
    if (!cur) cur = w;
    else if (size(`${cur} ${w}`) <= max) cur = `${cur} ${w}`;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// ---- fetch: the next command ----------------------------------------------------------------------------

/** What the fetch's next command depends on besides the bill: the inventory and the crafter. */
export interface FetchNow {
  slots: readonly (ItemStack | null | undefined)[];
  recipes?: Index;
  chain?: ChainOptions;
  /**
   * Track B4 (decision 0129): what the carried boxes hold now and how many free slots they have. With them the fetch
   * takes the making's materials out of the boxes a chunk at a time (what the inventory holds with what is made of it)
   * and puts what it made into the boxes when the inventory fills up; without them it works from the inventory alone.
   */
  boxed?: ReadonlyMap<string, number>;
  boxRoom?: number;
  /** An item's stack size (default maxStackOf). */
  stack?: (item: string) => number;
  /** Kinds never put into a box by `stow` (the throwaway reserve's blocks). */
  never?: readonly string[];
  /**
   * Track B16 (decision 0145): the throwaway reserve (`throwawayMin`): a `never` kind the build places that is carried
   * past it by a stack or more goes into a box all but this many (undefined: never kinds are never stowed, as before).
   */
  neverKeep?: number;
  /** Track B6 (decision 0131): a stow this fetch tried moved nothing at this free-slot count: no stow again until it changes. */
  noStow?: boolean;
  /**
   * Track B9 (decision 0134): the home chests have free slots to park in (known, read). With it, a fetch short of room
   * parks the loose items the bill does not use there first (`park`); a later bill brings them back from home.
   */
  park?: boolean;
  /** Track B9: a park this fetch tried moved nothing at this free-slot count: no park again until it changes. */
  noPark?: boolean;
  /** Track B9: kinds never parked: the bot's own kit (tools, armour, food, rockets). */
  kit?: (name: string) => boolean;
  /** Track B16 (decision 0145): kit kinds a park may move all the same (commands-build.ts kitSpare: the spare food kinds). */
  kitSpare?: ReadonlySet<string>;
  /** Track B9: a shulker box kind the build places (an empty one of them is parked when this bill does not place it; other boxes are room). */
  ownBox?: (name: string) => boolean;
  /**
   * Track B10 (decision 0135): a job's fetch round: when nothing more fits (no stow, no park) and some of the bill is
   * carried, the round is done with what came (the build goes on; the next round brings the rest).
   */
  round?: boolean;
  /** Track B10: the home chests are known and read, and none has a free slot (no park, no room for a take's unload). */
  homeFull?: boolean;
  /**
   * Track B13 (decision 0138): what the read home chests hold loose, by item (not what is in their shulker boxes). With
   * it the kinds a bill brings come out of the chests several at a time (`home`: one visit a chest, as many kinds as
   * fit); without it each kind is a `!bring` of its own, as before.
   */
  homeLoose?: ReadonlyMap<string, number>;
  /**
   * Track B13: carried empty shulker boxes that are no block of the build, how many. They are the stow's room; the ones a
   * round does not need for that are parked with its dead weight (`spareBoxes`).
   */
  emptyBoxes?: number;
  /**
   * Track B13: the stacks the build's cells still to place would add to what is carried and boxed (the job's count):
   * the room the carried boxes should keep. Empty boxes are spare only beyond it: a round that parked them by its own
   * bill alone (a first round of a few kinds) left the next, of 75 kinds, a quarter of the room.
   */
  roomAhead?: number;
  /** Track B13: an item of the whole build (its plan's materials): never parked as dead weight (a box takes it). */
  buildItem?: (name: string) => boolean;
  /** Track B13: this fetch has parked once already: no park again unless a take finds no room any other way. */
  parked?: boolean;
  /** Track B13: what the round was asked for (the kinds the build ran out of): had, the round gets nothing by `!get`. */
  asked?: readonly string[];
  /**
   * Track B27: where the bot stands now: in the base (true: so deep within protectRadius of home that every block a
   * `!get` would scan is protected) or out of it (false). No get runs in the base; out of it a round's get of the scaffold's throwaway blocks
   * or of a kind the runner ran out of runs before anything else (undefined: the bill's order as before).
   */
  inBase?: boolean;
  /**
   * Track F23 (decision 0143): the inventory slots that are no material (skills/build/kept.ts: the fireworks box, a named
   * box, a box that holds items, the flight kit and the tools): never counted as carried, planned on, parked or stowed;
   * they still take their slots.
   */
  kept?: ReadonlySet<number>;
  /**
   * Track B14 (decision 0140): the items the build counts only while they are carried loose (materials.ts
   * looseOnlyItems: a banner by its colour, the buckets of a build with water): never parked, by any park step (a
   * Realm round parked 11 banners and 2 buckets when short of room, and the resume could not count them at home).
   */
  carryOnly?: ReadonlySet<string>;
  /**
   * Track B15 (decision 0144): a round the runner asked for room: its next block is in a carried box, the inventory has
   * no slot for it and no carried box takes anything (`my inventory is full (my shulker boxes still hold 45 stone)` on the
   * Realm, with the home chests 12 blocks away and room in them). Its first step parks at home what its bill (the next
   * stretch) does not use, the build's own items included (a later round brings them back); with nothing to park, or no
   * room at home, it stops and says so.
   */
  room?: boolean;
  /**
   * Track B18 (decision 0147): the kinds this round took out of the carried boxes. No stow or park of the round puts them
   * back: on the Realm a round for 2 campfires took their logs out, stowed them again, took them out again and stopped
   * the build on the same stow (`stow into my boxes: coal, oak_log: nothing moved`) without crafting.
   */
  unboxed?: ReadonlySet<string>;
}

/**
 * Track B18 (decision 0147): a stow that would put back what the round took out of the boxes (`unboxed`): the kinds it
 * would undo, none when it undoes nothing. The fetch checks every stow before it runs (commands-build.ts fetchLoop).
 */
export function stowUndoes(step: FetchStep, unboxed: ReadonlySet<string> | undefined): string[] {
  if (step.kind !== 'stow' || !unboxed?.size) return [];
  return Object.keys(step.keep).filter((k) => unboxed.has(k));
}

/**
 * Track B15 (decision 0144): free inventory slots the runner needs to take one stack out of a carried box (runner.ts
 * LOAD_MARGIN, Supply's ROOM_MARGIN, kept free while a box is down: the box, its pickup, drops; and the stack's own).
 */
export const UNBOX_FREE = 5;

/**
 * Track B15 (decision 0144): the free slots a round's takes leave for the build right after it (`base` otherwise). A
 * round whose bill counts some of its blocks in the carried boxes, with less room in the boxes than those stacks (no
 * stow makes room for them at the build), leaves UNBOX_FREE: the runner takes them out next. On the Realm a round took
 * 53 items of 5 kinds into its last 3 free slots, and back at the build nothing came out of the boxes (`no room in my
 * inventory: 0 free slots`; with 1 to 4 it is the same: a stack needs UNBOX_FREE).
 */
export function takeFree(b: Bill, now: Pick<FetchNow, 'round' | 'boxRoom' | 'stack'>, base: number): number {
  if (!now.round) return base;
  let stacks = 0;
  for (const i of b.items) {
    if (i.boxed <= 0 || i.loose >= i.need || i.item.endsWith('shulker_box')) continue;
    stacks += Math.ceil(Math.min(i.boxed, i.need - i.loose) / Math.max(1, now.stack?.(i.item) ?? maxStackOf(i.item)));
  }
  return stacks > 0 && (now.boxRoom ?? 0) < stacks ? Math.max(base, UNBOX_FREE) : base;
}

/**
 * Track B6 (decision 0131): a `bring` or `get` step needs a free slot; with none (and nothing the stow could put into the
 * boxes) the fetch stops with this reason instead of `changed nothing`.
 */
/**
 * Track B10 (decision 0135): a take that does not fit with nowhere to make room: the free slots, the boxes' room and
 * the home chests (full), and what the take needs.
 */
function fullWhy(free: number, command: string, slots: number, now: FetchNow): string {
  const boxes = now.boxed !== undefined ? ((now.boxRoom ?? 0) > 0 ? ', nothing of this round to put into my boxes' : ', my shulker boxes are full') : '';
  return `my inventory is full (${free} free slot${free === 1 ? '' : 's'}${boxes}) and the home chests are full: ${command} needs ${slots + FETCH_FREE_MIN - 1} (give me an empty shulker box, or room in a chest at home)`;
}

/**
 * Track B25: a round's stop when the kind the runner is out of is loose in the home chests and no slot takes it (nothing
 * to stow or park): the words `my inventory is full` make the round make room at home (decision 0167) and try again.
 */
export function noRoomFor(free: number, item: string, home: number): string {
  return `my inventory is full (${free} free slot${free === 1 ? '' : 's'}): no slot for the ${item} the build is out of (the home chests hold ${home})`;
}

export function inventoryFullWhy(command: string, boxes: boolean): string {
  return `my inventory is full (0 free slots${boxes ? ', and nothing finished goes into my boxes' : ''}): !${command} needs room (give me an empty shulker box or take some items)`;
}

/**
 * Track B4: `unbox`: take these out of the carried boxes (on a cell off the build); `stow`: put the loose items of these
 * kinds beyond the count given into the carried boxes (what a round made and the inventory cannot hold). Track B9:
 * `park`: every loose stack of these kinds into the home chests (what the bill does not use, out of the way). Track B13:
 * `boxes` empty shulker boxes that are no block of the build go with them (the spare ones); `home`: so many more of each
 * of these kinds out of the home chests, their loose stacks, in one visit a chest.
 */
export type FetchStep =
  | { kind: 'run'; command: string }
  | { kind: 'unbox'; want: Record<string, number> }
  | { kind: 'stow'; keep: Record<string, number> }
  | { kind: 'park'; items: string[]; boxes?: number }
  | { kind: 'home'; want: Record<string, number>; keep?: number }
  | { kind: 'done' }
  /** (Track B27: `base`, the gets a fetch in the base did not run: what the build still needs of each, BASE_OUT) */
  | { kind: 'stuck'; why: string; base?: { item: string; n: number }[] };

/** Track B27: why a fetch in the base runs no `!get` (FetchNow.inBase). */
export const BASE_OUT = 'a !get mines nothing this deep in the base';

/**
 * Track B11 (decision 0136): the item a fetch command is run for (what a bring, a get, a craft or a smelt must leave the
 * bot with more of), or undefined (the furnace). The fetch counts it before and after: a step that brought none of it
 * twice is not run a third time (FETCH_NOTHING_MAX).
 */
export function stepTarget(b: Bill, command: string): string | undefined {
  const w = command.split(' ');
  if (w[0] === 'bring' || w[0] === 'craft') return w[1];
  if (w[0] === 'get') return b.get.find((g) => g.command === w[1])?.item ?? w[1];
  if (w[0] === 'smelt') return b.smelts.find((x) => x.input === w[1])?.output;
  return undefined;
}

/** Track B11: a fetch command that brought none of its item this many times stops the fetch when it comes up again. */
export const FETCH_NOTHING_MAX = 2;

/** Track B4: inventory slots a fetch step leaves free (a craft's table, the box's own slot and its pickup, a drop). */
export const FETCH_FREE_MIN = 3;
/**
 * Track B13 (decision 0138): inventory slots a take of loose stacks out of the home chests leaves free. Such a take
 * needs no slot beside its stacks, and the stow after it none either (the box set down frees its own); FETCH_FREE_MIN
 * is what a box taken out of a chest needs. With a kit that leaves 4 or 5 slots free, 3 kept free made every take one
 * kind and every second step a stow.
 */
export const HOME_TAKE_FREE = 1;
/** Track B13: slots in the carried boxes a round keeps beyond what its own bill may stow, when it parks the spare empty boxes. */
export const SPARE_BOX_ROOM = 27;
/**
 * Track B18 (decision 0147): free slots a craft of what is carried leaves beyond the slots its chain takes at its fullest
 * (a pickup while the table stands); a chunk taken out of a box first leaves FETCH_FREE_MIN.
 */
export const CRAFT_FREE_MIN = 1;
/** Track B4: below this many free slots the fetch puts what it finished into the carried boxes first. */
export const STOW_FREE = 8;

const carriedOf = (slots: readonly (ItemStack | null | undefined)[], name: string, kept?: ReadonlySet<number>): number => {
  let n = 0;
  for (let i = 0; i < Math.min(slots.length, 36); i++) if (slots[i]?.name === name && !kept?.has(i)) n += slots[i]!.count;
  return n;
};
/** Track F23: what the build counts as carried of `name`: the slots less the kept ones (skills/build/kept.ts). */
const held = (now: Pick<FetchNow, 'slots' | 'kept'>, name: string): number => carriedOf(now.slots, name, now.kept);
/** Track F23: the slots the craft chain plans on: the kept ones left out (the kit is no craft input). */
const chainSlots = (now: Pick<FetchNow, 'slots' | 'kept'>): readonly (ItemStack | null | undefined)[] => (now.kept?.size ? now.slots.map((s, i) => (now.kept!.has(i) ? null : s)) : now.slots);

/** Free inventory slots (0..35). */
export function freeSlotsOf(slots: readonly (ItemStack | null | undefined)[]): number {
  let n = 0;
  for (let i = 0; i < 36; i++) if (!slots[i] || slots[i]!.count <= 0) n++;
  return n;
}

const stackOf = (now: FetchNow, item: string): number => Math.max(1, now.stack?.(item) ?? maxStackOf(item));

/** Every kind a bill uses: its build items, what it brings, takes out of the boxes, crafts, smelts and burns. */
export function billKinds(b: Bill): Set<string> {
  const kinds = new Set<string>([...b.items.map((i) => i.item), ...b.unbox.map((u) => u.item), ...b.bring.map((x) => x.item), ...b.crafts.map((c) => c.item)]);
  for (const i of b.items) for (const s of (i.from ?? '').split(', ')) if (s && s !== '!get') kinds.add(s.replace(/^\d+ /, ''));
  for (const s of b.smelts) {
    kinds.add(s.input);
    kinds.add(s.output);
  }
  for (const f of b.fuel) {
    kinds.add(f.item);
    if (f.from) kinds.add(f.from.item);
  }
  return kinds;
}

/**
 * Track B9 (decision 0134): the loose kinds a fetch parks in the home chests: carried, not used by this bill (billKinds),
 * not the kit (`now.kit`), not the throwaway reserve (`now.never`, the scaffold), and no shulker box but an empty one of
 * the kinds the build places (`now.ownBox`; the host parks only empty ones): any other box is the carried boxes' room.
 */
export function parkKinds(b: Bill, now: FetchNow): string[] {
  const used = billKinds(b);
  for (const g of b.get) used.add(g.item);
  for (const k of now.unboxed ?? []) used.add(k); // Track B18: never parked in the round that took it out
  if (b.furnace) used.add('cobblestone');
  // the table a craft needs, the furnace a smelt needs (made by the chain, they are no bill item: e2e build-far parked
  // the table its iron bars were crafted on, and the stairs after them could not be crafted)
  // (a furnace still to make is crafted on the table too)
  if (b.furnace || b.crafts.some((c) => c.table)) used.add('crafting_table');
  if (b.smelts.length || b.furnace) used.add('furnace');
  // what the bill's crafts use of what is carried (a craft's own inputs are no bill item when they are carried: the
  // logs for planks; parked, the next bill brought them back and the park ran again: e2e build-far)
  if (now.recipes && b.crafts.length) {
    const p = planChain(now.recipes, b.crafts.map((c) => ({ item: c.item, n: held(now, c.item) + c.n })), chainSlots(now), now.chain ?? {});
    for (let i = 0; i < Math.min(now.slots.length, 36); i++) {
      const s = now.slots[i];
      if (s && s.count > 0 && !now.kept?.has(i) && (p.left?.get(s.name) ?? Infinity) < held(now, s.name)) used.add(s.name);
    }
  }
  const out = new Set<string>();
  for (let i = 0; i < Math.min(now.slots.length, 36); i++) {
    const s = now.slots[i];
    if (!s || s.count <= 0 || used.has(s.name) || out.has(s.name) || now.kept?.has(i)) continue;
    if ((now.never ?? []).includes(s.name) || (now.kit?.(s.name) && !now.kitSpare?.has(s.name)) || now.carryOnly?.has(s.name)) continue; // (Track B16: but a spare of the kit)
    if (s.name.endsWith('shulker_box') && !now.ownBox?.(s.name)) continue;
    out.add(s.name);
  }
  return [...out];
}

/** Slots of a shulker box. */
const BOX = 27;

/**
 * Track B13 (decision 0138): what a round puts into the home chests before its first take there (it goes there anyway):
 * the loose kinds neither this bill nor the build uses (parkKinds less the build's own items: a box takes those), the
 * empty boxes the build places (parkKinds: no box takes them, their round brings them back), and `boxes` of the carried
 * empty shulker boxes that are no block of the build: the ones neither the round nor the rest of the build needs as
 * room. The stacks its bill may put into the boxes (or, when more, the stacks the build's cells still to place would
 * add: `roomAhead`) and SPARE_BOX_ROOM more slots stay in the boxes that hold something and the empty ones kept.
 */
export function deadWeight(b: Bill, now: FetchNow): { items: string[]; boxes: number } {
  const kinds = parkKinds(b, now);
  // Track B15 (decision 0144): the build's own items this bill does not use are dead weight too when no carried box
  // takes them (a kit with no spare storage box, or boxes that are full) or the runner asked for room: loose stacks only,
  // parked and brought back by a later round. B13's rule (a box takes them) holds only while one can.
  const own = kinds.filter((k) => !k.endsWith('shulker_box') && !!now.buildItem?.(k));
  const ownStacks = own.reduce((a, k) => a + now.slots.slice(0, 36).filter((s, i) => s?.name === k && s.count > 0 && !now.kept?.has(i)).length, 0);
  const bringStacks = b.bring.reduce((a, x) => a + Math.ceil(x.n / stackOf(now, x.item)), 0);
  const short = freeSlotsOf(now.slots) - FETCH_FREE_MIN < bringStacks;
  const parkOwn = own.length > 0 && (now.room === true || ((now.boxRoom ?? 0) < ownStacks && short));
  const items = kinds.filter((k) => k.endsWith('shulker_box') || !now.buildItem?.(k) || parkOwn);
  const empty = Math.max(0, now.emptyBoxes ?? 0);
  if (empty === 0 || now.boxRoom === undefined) return { items, boxes: 0 };
  let stacks = 0;
  for (const i of b.items) if (!i.item.endsWith('shulker_box')) stacks += Math.ceil(Math.max(0, i.need - i.boxed) / stackOf(now, i.item));
  const inUse = Math.max(0, now.boxRoom - empty * BOX);
  const keep = Math.min(empty, Math.max(0, Math.ceil((Math.max(stacks, now.roomAhead ?? 0) + SPARE_BOX_ROOM - inUse) / BOX)));
  return { items, boxes: empty - keep };
}

/** `!craft item n` would craft now from what is carried (the craft chain finds nothing missing). */
export function canCraftNow(now: FetchNow, item: string, n: number): boolean {
  if (!now.recipes || now.recipes.byOutput(item).length === 0) return false;
  return craftChain(now, item, n).missing.length === 0;
}

/**
 * The craft chain for `n` more of `item` from what is carried. Track B21 (decision 0154): a tool is made of what is
 * carried, the build's own planks and cobblestone too, when the chain that spares them (`needed`) lacks what no box
 * holds: a round for a stone pickaxe took 6 oak planks and 6 cobblestone from home, then planned the table of mangrove
 * planks and the head of cobbled deepslate (`!get` brought none of either) and stopped on `cannot craft 2 stone_pickaxe
 * yet`; the scaffold went by hand. Track RF56: any item, when the chain that uses the build's own lacks less: on the
 * Realm a round that had planned its crafting table of the oak planks it carried (the bill's chain, which reads the home
 * chests) found the step's chain wanting mangrove planks and stopped `nothing to do from what I carry (cannot craft 1
 * crafting_table yet)`; the next bill takes back what the craft used of the build's own.
 */
function craftChain(now: FetchNow, item: string, n: number): ReturnType<typeof planChain> {
  const p = planChain(now.recipes!, [{ item, n: held(now, item) + n }], chainSlots(now), now.chain ?? {});
  const lack = (q: ReturnType<typeof planChain>): number => q.missing.filter((m) => (now.boxed?.get(m.item) ?? 0) < m.n).length;
  if (!lack(p) || !now.chain?.needed) return p;
  const { needed: _spare, ...plain } = now.chain;
  const q = planChain(now.recipes!, [{ item, n: held(now, item) + n }], chainSlots(now), plain);
  return maxDurability(item) !== undefined || lack(q) < lack(p) ? q : p;
}

/**
 * Track B4: `n` of `item` crafted from what is carried and what the carried boxes hold: the chain for them, what of
 * its raw materials the boxes give (`unbox`), and the slots it may take at most (the materials taken out and every
 * craft's output, counted as if nothing were used up). Undefined when the chain misses something the boxes lack.
 */
function chunkOf(now: FetchNow, item: string, n: number): { unbox: Record<string, number>; slots: number } | undefined {
  if (!now.recipes || now.recipes.byOutput(item).length === 0) return undefined;
  const p = craftChain(now, item, n); // (Track B21)
  const unbox: Record<string, number> = {};
  for (const m of p.missing) {
    if ((now.boxed?.get(m.item) ?? 0) < m.n) return undefined;
    unbox[m.item] = m.n;
  }
  return { unbox, slots: chainSlotsPeak(now, p, unbox) };
}

/**
 * Track B18 (decision 0147): the slots a craft chain takes beyond what is carried at its fullest: the materials taken out
 * of the boxes first, then each step's output added and what it uses up taken off (a kind used up frees its slots). Each
 * output used to count as a slot of its own with nothing used up, so 2 campfires (sticks, a table, logs and coal) asked
 * for 5 free slots beyond the 3 kept free where 3 do, and a round with 6 free slots never crafted them.
 */
function chainSlotsPeak(now: FetchNow, p: { steps: readonly { item: string; n: number }[]; uses?: ReadonlyMap<string, ReadonlyMap<string, number>> }, unbox: Readonly<Record<string, number>>): number {
  const inv = new Map<string, number>();
  const touch = (k: string) => {
    if (!inv.has(k)) inv.set(k, held(now, k));
  };
  for (const k of Object.keys(unbox)) touch(k);
  for (const s of p.steps) {
    touch(s.item);
    for (const k of p.uses?.get(s.item)?.keys() ?? []) touch(k);
  }
  const slotsNow = (): number => [...inv].reduce((a, [k, c]) => a + Math.ceil(Math.max(0, c) / stackOf(now, k)), 0);
  const base = slotsNow();
  for (const [k, c] of Object.entries(unbox)) inv.set(k, (inv.get(k) ?? 0) + c);
  let peak = slotsNow() - base;
  for (const s of p.steps) {
    // without the step's uses (a chain from elsewhere) nothing is taken off: the old count
    for (const [k, c] of p.uses?.get(s.item) ?? []) inv.set(k, Math.max(0, (inv.get(k) ?? 0) - c));
    inv.set(s.item, (inv.get(s.item) ?? 0) + s.n);
    peak = Math.max(peak, slotsNow() - base);
  }
  return Math.max(0, peak);
}

/**
 * Track B18 (decision 0147): why `n` of `item` cannot be crafted from what is carried and boxed now, or undefined when it
 * can: what the chain misses that no carried box holds, or the free slots it needs (FETCH_FREE_MIN kept free) and has.
 */
export function craftWhy(now: FetchNow, item: string, n: number): string | undefined {
  if (!now.recipes || now.recipes.byOutput(item).length === 0) return `no recipe for ${item}`;
  const p = craftChain(now, item, n); // (Track RF56: the chain the craft step uses)
  const lack = p.missing.filter((m) => (now.boxed?.get(m.item) ?? 0) < m.n);
  if (lack.length) return `it needs ${lack.map((m) => `${m.n - (now.boxed?.get(m.item) ?? 0)} more ${m.item}`).join(', ')}`;
  const unbox: Record<string, number> = {};
  for (const m of p.missing) unbox[m.item] = m.n;
  const need = chainSlotsPeak(now, p, unbox) + (Object.keys(unbox).length ? FETCH_FREE_MIN : CRAFT_FREE_MIN);
  const free = freeSlotsOf(now.slots);
  return need > free ? `it needs ${need} free slots and I have ${free}` : undefined;
}

/**
 * Track B4: the most of `item` (at most `n`) whose chunk fits in `room` slots (chunkOf), with its unbox; undefined when
 * not one fits or the chain misses what the boxes lack. Without box counts (`now.boxed`): `n` when it can be crafted now.
 */
function fitCraft(now: FetchNow, item: string, n: number, room: number): { n: number; unbox: Record<string, number> } | undefined {
  if (!now.boxed) return canCraftNow(now, item, n) ? { n, unbox: {} } : undefined;
  const full = chunkOf(now, item, n);
  // Track B13 (decision 0138): a round short of what the whole craft uses makes the part the stock gives (its `!get`
  // waits: nextFetchStep); a fetch that is no round has got it by now
  if (!full && !now.round) return undefined;
  // Track B18 (decision 0147): a craft of what is carried (nothing taken out of a box) leaves CRAFT_FREE_MIN free, not
  // FETCH_FREE_MIN (its table is counted in its slots; no box is set down)
  const fits = (c: { unbox: Record<string, number>; slots: number }): boolean => c.slots <= (Object.keys(c.unbox).length ? room : Math.max(room, freeSlotsOf(now.slots) - CRAFT_FREE_MIN));
  if (full && fits(full)) return { n, unbox: full.unbox };
  // the largest chunk that fits (fewer is never more slots)
  let lo = 0;
  let hi = n;
  let best: { n: number; unbox: Record<string, number> } | undefined;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const c = chunkOf(now, item, mid);
    if (c && fits(c)) {
      best = { n: mid, unbox: c.unbox };
      lo = mid;
    } else hi = mid - 1;
  }
  return best;
}

/** Track B4: `want` in at most `room` slots, in the order given (a partial last item). */
function capToSlots(now: FetchNow, want: readonly { item: string; n: number }[], room: number): Record<string, number> {
  const out: Record<string, number> = {};
  let left = room;
  for (const w of want) {
    if (left <= 0) break;
    const st = stackOf(now, w.item);
    const n = Math.min(w.n, left * st);
    if (n <= 0) continue;
    out[w.item] = (out[w.item] ?? 0) + n;
    left -= Math.ceil(n / st);
  }
  return out;
}

/**
 * The fetch's next command for a bill made just now (docs/build.md "Fetch"): what cannot be got stops it; then each
 * take from the home chests (`bring <item> <n> home`), each raw material (`get`), a craft of a build item that can be
 * crafted from what is carried (an item another one is made from last: planks after the stairs that use them), the
 * fuel's planks, the furnace, a smelt whose input is carried (the deepest first); done when the bill is ok.
 * Track B4 (with `now.boxed`): a craft is cut to what the inventory holds and its materials are taken out of the boxes
 * first (`unbox`); so are the furnace's cobblestone, the fuel and the smelts' inputs; below STOW_FREE free slots the
 * build items the fetch has finished go into the boxes (`stow`) before anything else.
 */
export function nextFetchStep(b: Bill, now: FetchNow): FetchStep {
  if (b.cannot.length) return { kind: 'stuck', why: `cannot get ${b.cannot.map((c) => `${c.n} ${c.item} (${c.why})`).join(', ')}` };
  // Track B27: no `!get` runs in the base (protectRadius of home), where every block it could mine is protected, and a
  // round mines where it starts, out of the base, before its trip home. The scaffold's throwaway blocks are the bot's
  // own to get (the owner gives the build's materials, and the bot crafts what is made of them; the scaffold is in none
  // of those counts); a kind the runner ran out of that home holds none of is got there first too. On the Realm a round
  // walked home first and ran `!get cobblestone 366` there (`skipped 48643 blocks: protected_area`, 0 mined), another
  // `!get dirt 69` (dirt is a colour of the art), and the build stopped `changed nothing` each time; at the site a round
  // had mined 50 cobblestone in 40 s
  if (now.inBase !== undefined && b.get.length) {
    const sc0 = b.scaffold && b.scaffold.short > 0 ? b.scaffold : undefined;
    const ofScaffold = (q: { item: string }): boolean => !!sc0 && (q.item === sc0.item || sc0.kinds.includes(q.item));
    const as = { ...now, inBase: undefined };
    if (now.inBase) {
      const r = nextFetchStep(b, as);
      if (r.kind !== 'run' || !r.command.startsWith('get ')) return r;
      // the round's next step is a get: what else it does here first (takes, crafts, a park), then the scaffold's share
      // is left to the next round at the site, and a build material (or what makes one) stops it: home is out of it
      const nb = { ...b, get: [] };
      const r2 = nextFetchStep(nb, as);
      if (r2.kind !== 'stuck' && r2.kind !== 'done') return r2;
      const base = b.get.map((q) => ({ item: q.item, n: ofScaffold(q) ? q.n - sc0!.short : q.n })).filter((q) => q.n > 0);
      if (base.length) return { kind: 'stuck', why: `cannot get ${base.map((q) => `${q.n} ${q.item}`).join(', ')} (${HOME_OUT}; ${BASE_OUT})`, base };
      return r2.kind === 'done' || billSteps(nb).length === 0 ? { kind: 'done' } : r2;
    }
    if (now.round && freeSlotsOf(now.slots) > FETCH_FREE_MIN) {
      // (an asked kind's own get, none of it carried, boxed or in a home chest: the take of home's comes first)
      const out = (it: string): boolean => {
        const row = b.items.find((i) => i.item === it);
        return !!row && row.loose + row.boxed <= 0 && !b.bring.some((x) => x.item === it);
      };
      const asked = new Set(now.asked ?? []);
      const g = b.get.find((q) => ofScaffold(q)) ?? b.get.find((q) => asked.has(q.item) && out(q.item));
      if (g) return { kind: 'run', command: `get ${g.command} ${g.count}` };
    }
  }
  const crafts = b.items.filter((i) => i.how === 'craft' && i.make > 0);
  const inputs = new Set(crafts.flatMap((i) => (i.from ?? '').split(', ').map((s) => s.replace(/^\d+ /, ''))));
  // Track RF58 (Realm check 54): what the made-first crafts use is the crafts' class too: the bill said `1 spruce_log;
  // craft first 4 spruce_planks` (for the chest), the first take brought the oak logs only and the chest was made of the
  // oak planks the build places
  for (const k of b.craftUses ?? []) if (b.bring.some((x) => x.item === k)) inputs.add(k);
  const boxes = now.boxed !== undefined;
  const free = freeSlotsOf(now.slots);
  const room = Math.max(0, free - FETCH_FREE_MIN);
  // Track B13 (decision 0138): a round that goes to the home chests leaves its dead weight there first, whatever the
  // free slots: what neither the bill nor the build uses, the build's own empty boxes, the spare empty boxes. Each slot
  // it frees is a kind more a take, and with 4 or 5 free slots every take was one kind and a stow
  // Track B15 (decision 0144): a round for room parks first whatever it brings (its point is the slots it frees)
  if (now.round && now.park && !now.noPark && !now.parked && (b.bring.length > 0 || now.room)) {
    const d = deadWeight(b, now);
    if (d.items.length || d.boxes > 0) return { kind: 'park', items: d.items, ...(d.boxes > 0 ? { boxes: d.boxes } : {}) };
  }
  // Track B9 (decision 0134): short of room, what this bill does not use goes into the home chests first (a kit handed
  // over with the boxes filled the 36 slots: nothing could be crafted and nothing was the bill's to stow).
  // Track B13: once a round (what the bot picks up while the round runs, mob loot, was a park step each: `park at home:
  // gunpowder`); a take that finds no room any other way still parks (below)
  if (now.park && !now.noPark && free < STOW_FREE && !(now.round && now.parked)) {
    const items = parkKinds(b, now);
    if (items.length) return { kind: 'park', items };
  }
  // Track B4: the inventory filling up: what is finished goes into the boxes (no build item the making still uses).
  // Track B11 (decision 0136): only for a step that needs the room: with nothing left to bring, get, make or take out, a
  // stow is undone by the build's next load (57 rounds of the house were that one stow)
  const more = b.bring.length > 0 || b.get.length > 0 || crafts.length > 0 || b.smelts.length > 0 || !!b.furnace || b.fuel.some((f) => !!f.from) || b.unbox.length > 0;
  // Track B13 (decision 0138): nor when all that is left is takes of loose stacks at home that fit as the inventory is
  // (the last takes of a round stay loose: the build places them next)
  const newSlots = (item: string, n: number): number => {
    const stx = stackOf(now, item);
    const had = held(now, item);
    return Math.ceil(Math.max(0, n - (had % stx === 0 ? 0 : stx - (had % stx))) / stx);
  };
  const onlyTakes = !!now.homeLoose && b.get.length === 0 && crafts.length === 0 && b.smelts.length === 0 && !b.furnace && !b.fuel.some((f) => !!f.from) && b.unbox.length === 0 && b.bring.every((x) => (now.homeLoose!.get(x.item) ?? 0) >= x.n);
  // Track B16 (decision 0145): a throwaway kind (`never`) the build places, carried past the reserve by a stack or more:
  // a stow takes all but the reserve's share (`neverKeep`). On the Realm kit a round's 355 dirt stayed loose in 6 slots.
  const neverSurplus = (k: string): boolean => now.neverKeep !== undefined && (now.never ?? []).includes(k) && b.items.some((i) => i.item === k) && held(now, k) - now.neverKeep >= stackOf(now, k);
  // (Track B15: the takes leave what the runner needs right after the round: takeFree)
  const keepFree = takeFree(b, now, HOME_TAKE_FREE);
  const takesFit = onlyTakes && b.bring.reduce((a, x) => a + newSlots(x.item, x.n), 0) <= free - keepFree;
  if (boxes && more && !takesFit && free < STOW_FREE && (now.boxRoom ?? 0) > 0 && !now.noStow) {
    const used = new Set<string>([...inputs, ...b.unbox.map((u) => u.item), ...b.smelts.map((s) => s.input), ...b.fuel.flatMap((f) => [f.item, ...(f.from ? [f.from.item] : [])])]);
    if (b.furnace) used.add('cobblestone');
    for (const k of now.never ?? []) if (!neverSurplus(k)) used.add(k); // (Track B16: past the reserve, a box takes it)
    for (const k of now.unboxed ?? []) used.add(k); // Track B18: what this round took out stays out
    const keep: Record<string, number> = {};
    // a shulker box never goes into another one (the game refuses it): a build's own boxes stay loose
    for (const i of b.items) if (!used.has(i.item) && !i.item.endsWith('shulker_box') && i.make === 0 && held(now, i.item) > 0) keep[i.item] = neverSurplus(i.item) ? (now.neverKeep ?? 0) : 0;
    if (Object.keys(keep).length) return { kind: 'stow', keep };
  }
  // Track B6 (decision 0131): the stow that makes room for a take or a craft: every loose item of the bill, finished or
  // an input (each later step takes what it needs out of the boxes just in time: chunkOf, fromBoxes), but `except`
  const roomStow = (except?: string, uses?: ReadonlyMap<string, number>): FetchStep | undefined => {
    if (!boxes || (now.boxRoom ?? 0) <= 0 || now.noStow) return undefined;
    const kinds = billKinds(b);
    for (const k of inputs) kinds.add(k);
    for (const k of now.unboxed ?? []) kinds.delete(k); // Track B18: what this round took out stays out
    const keep: Record<string, number> = {};
    for (const k of kinds) {
      if (k === except || k.endsWith('shulker_box') || ((now.never ?? []).includes(k) && !neverSurplus(k)) || held(now, k) <= 0) continue;
      // Track B18 (decision 0147): what the crafts waiting use stays loose (`uses`): only what is beyond it goes in
      const n = Math.max(neverSurplus(k) ? (now.neverKeep ?? 0) : 0, uses?.get(k) ?? 0);
      if (held(now, k) > n || !uses) keep[k] = n;
    }
    return Object.keys(keep).length ? { kind: 'stow', keep } : undefined;
  };
  const order = [...crafts].sort((x, y) => Number(inputs.has(x.item)) - Number(inputs.has(y.item)));
  const unboxOr = (c: { n: number; unbox: Record<string, number> }, command: string): FetchStep => (Object.keys(c.unbox).length ? { kind: 'unbox', want: c.unbox } : { kind: 'run', command });
  // Track B15 (decision 0144): a round gathers what the runner ran out of before anything else (`asked`, when neither
  // carried nor boxed): its take, else its making (the get, the furnace, the smelt, the craft) first. On the Realm a round
  // `(out of stone)` with no stone loose at home took and stowed 3 kinds at a time for 40 commands and never got to the
  // `!get cobblestone` and the smelt the stone needed (they come after every take), and the build stopped.
  // Track B27: a throwaway kind asked while the bill is short of scaffold blocks is not had, carried or not (it is asked
  // as the kind the bill counts the scaffold under): one block is no column. On the Realm 4 of 13 rounds for the
  // cobblestone a kept column had used up ended `done in 0 commands` with some carried, and the loop guard stopped the build
  const sc = b.scaffold && b.scaffold.short > 0 ? b.scaffold : undefined;
  const scaffoldAsked = (it: string): boolean => !!sc && (it === sc.item || sc.kinds.includes(it));
  const missing = now.round ? [...new Set((now.asked ?? []).map((it) => (scaffoldAsked(it) ? sc!.item : it)))].filter((it) => {
    const row = b.items.find((i) => i.item === it);
    return !!row && row.need > 0 && (row.loose + row.boxed <= 0 || scaffoldAsked(it));
  }) : [];
  // Track B13 (decision 0138): with the home chests' loose stacks known, every kind of this class (what the crafts
  // use, or finished blocks) they hold comes in one step, in the bill's order, as many as fit (Track B15: `first` first)
  const homeTake = (forCraft: boolean, first?: string): FetchStep | undefined => {
    const homeLoose = now.homeLoose;
    if (!homeLoose) return undefined;
    const making = forCraft ? 0 : crafts.reduce((a, i) => a + Math.ceil(i.make / stackOf(now, i.item)), 0);
    // Track B15 (decision 0144): a take that a stow follows (more of the class than fits, room in the boxes) fills every
    // free slot: the stow sets its box down in the slot the box held, and each take/stow pair carries one kind more
    // (on the Realm a round of 75 kinds with 4 free slots was 3 kinds a pair until its 40 commands ran out)
    const classSlots = b.bring.filter((x) => inputs.has(x.item) === forCraft && (homeLoose.get(x.item) ?? 0) > 0).reduce((a, x) => a + newSlots(x.item, Math.min(x.n, homeLoose.get(x.item) ?? 0)), 0);
    const stowAfter = !forCraft && boxes && !now.noStow && keepFree === HOME_TAKE_FREE && (now.boxRoom ?? 0) > 0 && (now.boxRoom ?? 0) >= free && classSlots > free - keepFree - making;
    let keep = forCraft ? Math.max(FETCH_FREE_MIN, keepFree) : stowAfter ? 0 : keepFree;
    let left = Math.max(0, free - keep - making);
    // (Track B15: the asked kind gets a slot before what the crafts will make: on the Realm kit a section's first round
    // with 3 free slots kept them for 1 jungle_slab, took no stone and ended stuck)
    // (Track B25: and before the slots kept for a box's stack (takeFree's UNBOX_FREE): the runner is out of the asked
    // kind now, so it gets one slot while HOME_TAKE_FREE stay free. On the Realm a map art's rounds at the site with 2
    // free slots and a boxed kind in the bill took nothing (`done in 0 commands`) 45 times in 2.5 h)
    if (first && left <= 0 && free - Math.min(keep, HOME_TAKE_FREE) > 0) {
      left = 1;
      keep = Math.min(keep, HOME_TAKE_FREE);
    }
    const want: Record<string, number> = {};
    const list = first ? [...b.bring.filter((x) => x.item === first), ...b.bring.filter((x) => x.item !== first)] : b.bring;
    for (const x of list) {
      if (x.item !== first && inputs.has(x.item) !== forCraft) continue;
      const loose = Math.min(x.n, homeLoose.get(x.item) ?? 0);
      if (loose <= 0) continue;
      const stx = stackOf(now, x.item);
      const had = held(now, x.item);
      const top = had % stx === 0 ? 0 : stx - (had % stx);
      const n = Math.min(loose, top + left * stx);
      if (n <= 0) continue;
      want[x.item] = n;
      left -= Math.ceil(Math.max(0, n - top) / stx);
    }
    if (Object.keys(want).length) return { kind: 'home', want, ...(keep !== HOME_TAKE_FREE ? { keep } : {}) };
    return undefined;
  };
  const firstFor = (it: string, depth: number): FetchStep | undefined => {
    if (depth > 4) return undefined;
    const x = b.bring.find((q) => q.item === it);
    if (x) {
      const st = stackOf(now, it);
      const fit = Math.max(1, free - keepFree);
      const atHome = Math.min(x.n, now.homeLoose?.get(it) ?? 0);
      // (the take of its class with it first: the other kinds ride along, no command of its own)
      if (atHome > 0) {
        const t = homeTake(inputs.has(it), it);
        if (t) return t;
        // Track B25: no slot for it (HOME_TAKE_FREE or fewer free): room first, by the boxes, the park of what the bill
        // does not use (the build's own items too), else a stop that says the inventory is full, for the round to make
        // room at home (decision 0167) and take it then. Before, the round fell through to `done` with nothing taken,
        // the build `went on without` the kind home held and asked again a column later.
        const s0 = roomStow(it);
        if (s0) return s0;
        if (now.park && !now.noPark) {
          const items = deadWeight(b, { ...now, room: true }).items.filter((k) => k !== it);
          if (items.length) return { kind: 'park', items };
        }
        return { kind: 'stuck', why: noRoomFor(free, it, now.homeLoose?.get(it) ?? 0) };
      }
      return { kind: 'run', command: `bring ${it} ${held(now, it) + Math.min(x.n, fit * st)} home` };
    }
    const g = b.get.find((q) => q.item === it);
    if (g) {
      if (free <= FETCH_FREE_MIN) {
        const s0 = roomStow(it);
        if (s0) return s0;
      }
      return { kind: 'run', command: `get ${g.command} ${g.count}` };
    }
    const sm = b.smelts.find((q) => q.output === it);
    if (sm) {
      if (b.furnace) {
        if (held(now, 'cobblestone') >= 8) return { kind: 'run', command: 'furnace' };
        if (boxes && (now.boxed?.get('cobblestone') ?? 0) >= 8) return { kind: 'unbox', want: { cobblestone: Math.min(now.boxed!.get('cobblestone')!, 64) } };
        return firstFor('cobblestone', depth + 1);
      }
      for (const f of b.fuel) {
        if (held(now, f.item) >= f.n) continue;
        if (f.from) {
          const c = fitCraft(now, f.item, f.n, room);
          if (c) return unboxOr(c, `craft ${f.item} ${c.n}`);
        }
        if (boxes && (now.boxed?.get(f.item) ?? 0) > 0) return { kind: 'unbox', want: capToSlots(now, [{ item: f.item, n: Math.min(f.n - held(now, f.item), now.boxed!.get(f.item)!) }], Math.max(1, room)) };
        const w = firstFor(f.from?.item ?? f.item, depth + 1);
        if (w) return w;
      }
      const have = held(now, sm.input);
      if (have > 0) return { kind: 'run', command: `smelt ${sm.input} ${Math.min(sm.n, have, 64)}` };
      if (boxes && (now.boxed?.get(sm.input) ?? 0) > 0) return { kind: 'unbox', want: capToSlots(now, [{ item: sm.input, n: Math.min(sm.n, 64, now.boxed!.get(sm.input)!) }], Math.max(1, room)) };
      return firstFor(sm.input, depth + 1);
    }
    const row = b.items.find((i) => i.item === it);
    if (row?.how === 'craft' && row.make > 0) {
      const c = fitCraft(now, it, row.make, room);
      if (c) return unboxOr(c, `craft ${it} ${c.n}`);
      for (const part of (row.from ?? '').split(', ')) {
        const input = part.replace(/^\d+ /, '');
        if (!input || held(now, input) > 0) continue;
        const w = firstFor(input, depth + 1);
        if (w) return w;
      }
    }
    return undefined;
  };
  for (const it of missing) {
    const s0 = firstFor(it, 0);
    if (s0) return s0;
  }
  // `!bring <item> <n>` brings what makes n in all (what is carried loose counts first): the carried ones and the home part
  // Track B10 (decision 0135): what the crafts use comes first, and a craft that can be made now is made before the
  // finished blocks come (they filled the inventory before `!craft jungle_planks 64`: `cannot craft ... yet; my
  // inventory is full`)
  // Track B10: the table out of a box before the crafts and the furnace that need it
  if (boxes && room > 0 && b.unbox.some((u) => u.item === 'crafting_table') && held(now, 'crafting_table') <= 0) return { kind: 'unbox', want: { crafting_table: 1 } };
  const bring = b.bring.find((x) => inputs.has(x.item)) ?? b.bring[0];
  if (bring) {
    const forCraft = inputs.has(bring.item);
    if (!forCraft) {
      for (const i of order) {
        const c = fitCraft(now, i.item, i.make, room);
        if (c) return unboxOr(c, `craft ${i.item} ${c.n}`);
      }
    }
    // Track B6: what the take fits in now: room made first by a stow into the boxes, else a part of it (the rest comes
    // after the crafts that use it). Track B10: the take leaves FETCH_FREE_MIN slots (a box taken out of a home chest to
    // take from it needs its own slot and 2 more: `!bring azalea_leaves 128 home changed nothing` twice with 3 free),
    // and a finished block leaves the slots of what the crafts still make; short of that a park makes room too.
    const making = forCraft ? 0 : crafts.reduce((a, i) => a + Math.ceil(i.make / stackOf(now, i.item)), 0);
    // Track B13 (decision 0138): with the home chests' loose stacks known, every kind of this class (what the crafts
    // use, or finished blocks) they hold comes in one step, in the bill's order, as many as fit: one visit a chest for a
    // dozen kinds of a few blocks each (a `!bring` a kind before, each with its walk to the chest and back to the home
    // point). The stow rules above and below put all of it into the boxes in one go when the next take needs the room.
    const t = homeTake(forCraft);
    if (t) return t;
    const st = stackOf(now, bring.item);
    const carried = held(now, bring.item);
    const part = carried % st === 0 ? 0 : st - (carried % st);
    const slots = Math.ceil(Math.max(0, bring.n - part) / st);
    const takeRoom = Math.max(0, free - Math.max(FETCH_FREE_MIN, keepFree) - making);
    if (slots > takeRoom) {
      const s = roomStow(bring.item);
      if (s) return s;
      if (now.park && !now.noPark) {
        const items = parkKinds(b, now);
        if (items.length) return { kind: 'park', items };
      }
      if (takeRoom > 0) return { kind: 'run', command: `bring ${bring.item} ${carried + Math.min(bring.n, part + takeRoom * st)} home` };
      // a job's round: what fits came, the build goes on with it and the next round brings the rest
      // (Track B15: or in the carried boxes, when the slots left are the runner's to take them out: takeFree)
      if (now.round && b.items.some((i) => i.loose > 0 || (keepFree > FETCH_FREE_MIN && i.boxed > 0))) return { kind: 'done' };
      // nowhere to make room: said as it is (a round ran `!bring ... changed nothing` twice with the home chests full)
      if (now.homeFull) return { kind: 'stuck', why: fullWhy(free, `!bring ${bring.item} ${carried + bring.n} home`, slots, now) };
      // (as before: one slot kept free; with none the withdrawal at home may unload loot itself)
      const last = Math.max(0, free - 1);
      if (last > 0 && slots > last) return { kind: 'run', command: `bring ${bring.item} ${carried + Math.min(bring.n, part + last * st)} home` };
    }
    return { kind: 'run', command: `bring ${bring.item} ${carried + bring.n} home` };
  }
  const getStep = (): FetchStep | undefined => {
    const get = b.get[0];
    if (!get) return undefined;
    if (free <= FETCH_FREE_MIN) {
      const s = roomStow(get.item);
      if (s) return s;
    }
    return { kind: 'run', command: `get ${get.command} ${get.count}` };
  };
  // Track B13 (decision 0138): a round's `!get` (trees cut, ore mined) comes after everything the stock makes, and only
  // while the build cannot go on without it (below): a round short 16 logs of 187 went to cut trees with the planks for
  // the next 700 blocks in reach
  if (!now.round) {
    const g = getStep();
    if (g) return g;
  }
  for (const i of order) {
    const c = fitCraft(now, i.item, i.make, room);
    if (c) return unboxOr(c, `craft ${i.item} ${c.n}`);
  }
  for (const f of b.fuel) {
    if (!f.from) continue;
    const c = fitCraft(now, f.item, f.n, room);
    if (c) return unboxOr(c, `craft ${f.item} ${c.n}`);
  }
  // Track B13: the round's gets, after the takes and the crafts the stock gives: none while the build has what it asked
  // for (every kind it ran out of is carried or boxed now: the round is done, and the next one gets the rest when the
  // stock is used up); before the furnace and the smelts, which may wait for what is got
  if (now.round && b.get.length) {
    const hadOf = (it: string): number => {
      const row = b.items.find((i) => i.item === it);
      return row ? row.loose + row.boxed : held(now, it) + (now.boxed?.get(it) ?? 0);
    };
    const asked = now.asked ?? [];
    if (asked.length ? asked.every((it) => hadOf(it) > 0 && !scaffoldAsked(it)) : b.items.some((i) => i.loose + i.boxed > 0)) return { kind: 'done' };
    const g = getStep();
    if (g) return g;
  }
  const fromBoxes = (item: string, n: number): FetchStep | undefined => {
    const has = Math.min(n, now.boxed?.get(item) ?? 0);
    const want = capToSlots(now, [{ item, n: has }], room);
    return want[item] ? { kind: 'unbox', want } : undefined;
  };
  if (b.furnace) {
    // Track B4: `!furnace` crafts it from carried cobblestone (the reserve's share comes out with it: the bill's unbox)
    const cob = b.unbox.find((u) => u.item === 'cobblestone');
    if (boxes && cob && held(now, 'cobblestone') < 8) {
      const s = fromBoxes('cobblestone', cob.n);
      if (s) return s;
    }
    return { kind: 'run', command: 'furnace' };
  }
  // Track B4: the fuel the smelts burn, carried before they start
  if (boxes && b.smelts.length) {
    for (const f of b.fuel) {
      if (f.from) continue;
      const short = f.n - held(now, f.item);
      const s = short > 0 ? fromBoxes(f.item, short) : undefined;
      if (s) return s;
    }
  }
  for (const s of b.smelts) {
    const have = held(now, s.input);
    if (have > 0) return { kind: 'run', command: `smelt ${s.input} ${Math.min(s.n, have, 64)}` };
    const u = boxes ? fromBoxes(s.input, Math.min(s.n, 64)) : undefined;
    if (u) return u;
  }
  // Track B4: what else the making takes out of the boxes
  if (boxes && b.unbox.length) {
    const want = capToSlots(now, b.unbox.filter((u) => (now.boxed?.get(u.item) ?? 0) > 0).map((u) => ({ item: u.item, n: Math.min(u.n, now.boxed?.get(u.item) ?? 0) })), room);
    if (Object.keys(want).length) return { kind: 'unbox', want };
  }
  if (b.ok) return { kind: 'done' };
  // Track B6: nothing fits a full inventory: what is loose goes into the boxes, and the crafts take their inputs out of
  // them a chunk at a time
  if (room < STOW_FREE) {
    // Track B18 (decision 0147): never what the crafts that wait for the room craft with (a stow of a campfire's coal and
    // logs was undone by the take of them right after it, and the round stopped)
    const uses = new Map<string, number>();
    if (now.recipes) {
      for (const c of order) {
        const p = planChain(now.recipes, [{ item: c.item, n: held(now, c.item) + c.make }], chainSlots(now), now.chain ?? {});
        for (const u of p.uses?.values() ?? []) for (const [k, n] of u) uses.set(k, (uses.get(k) ?? 0) + n);
      }
    }
    const s = roomStow(undefined, uses);
    if (s) return s;
    // Track B15 (decision 0144): no box takes it: the park at home makes the room, what this bill does not use first
    // (the build's own items too). On the Realm kit a section's first round ended `nothing to do from what I carry
    // (cannot craft 1 jungle_slab yet); my inventory is full, my shulker boxes too` beside home chests with room.
    if (now.park && !now.noPark) {
      const items = parkKinds(b, { ...now, room: true });
      if (items.length) return { kind: 'park', items };
    }
  }
  const left = billSteps(b);
  // Track B18 (decision 0147): the first waiting craft says why (the slots it needs, what it lacks)
  const why0 = order.length ? craftWhy(now, order[0]!.item, order[0]!.make) : undefined;
  const waiting = order.map((i) => `${i.make} ${i.item}`);
  // (Track RF56: what it lacks too: on the Realm `cannot craft 1 crafting_table yet` said nothing of the mangrove planks)
  const slotsWhy = why0 ? `: ${order[0]!.make} ${order[0]!.item} ${why0.replace(/^it /, '')}` : '';
  const full = boxes && room <= 0 ? `; my inventory is full${(now.boxRoom ?? 0) <= 0 ? ', my shulker boxes too' : ''}${now.homeFull ? ' and the home chests are full' : ''}` : '';
  return { kind: 'stuck', why: `nothing to do from what I carry${waiting.length ? ` (cannot craft ${waiting.join(', ')} yet${slotsWhy})` : ''}${full}${left.length ? `; left: ${left.join('; ')}` : ''}` };
}
