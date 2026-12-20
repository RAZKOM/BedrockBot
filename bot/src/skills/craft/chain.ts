// Craft chains (Track E1, docs/early-game.md "Craft chains"): what a player crafts first to craft an item from
// what is carried. `!craft wooden_pickaxe` with logs only needs planks (from the logs), sticks (from the planks)
// and a crafting table (from the planks) first; the crafter itself only crafts a table on its own (docs/crafting.md
// "The crafter"). Pure: the recipe index and the inventory in, an ordered list of crafts out, plus the raw
// materials the chain cannot craft (logs, cobblestone, wool, ...), which `!get` goes and gets (skills/items/obtain.ts).
//
// The search: the targets one after another on one simulated pool (the usable inventory: kept items such as tools
// are never ingredients, the reserve is held back). An item short in the pool is crafted when a grid recipe makes it:
// each recipe is tried on a copy of the pool (lower priority number first, then the one with the least missing raw
// material, then the one using the preferred plain materials: oak planks, cobblestone, white wool), recursing into its
// ingredients up to MAX_DEPTH, never through an item already on the path (no cycles: an iron block from ingots from an
// iron block). A tag ingredient (`#planks`) tries the matching items the pool holds first, then the preferred one.
// A recipe that needs a table and no table stands near or is carried makes the table its first ingredient (it is not
// consumed: the crafter places it and picks it up again).
import type { ItemStack } from '../../world/types.ts';
import { needsTable, TAGS, usablePool, type PlanOptions, type Recipe, type RecipeIndex } from './recipes.ts';

/** Recursion depth: log -> planks -> sticks -> pickaxe is 3; a bed (planks, wool) is 2. */
export const MAX_DEPTH = 5;
/** Tag members tried per tag ingredient. */
const MAX_TAG_TRIES = 6;
/** Plain materials a tie goes to (the one a fresh world has most of). */
export const PREFERRED: readonly string[] = ['oak_planks', 'oak_log', 'cobblestone', 'white_wool', 'coal', 'stick'];
/** The item a tag ingredient stands for when nothing carried matches it. */
export const TAG_DEFAULT: Readonly<Record<string, string>> = {
  'minecraft:planks': 'oak_planks',
  'minecraft:logs': 'oak_log',
  'minecraft:logs_that_burn': 'oak_log',
  'minecraft:coals': 'coal',
  'minecraft:stone_crafting_materials': 'cobblestone',
  'minecraft:stone_tool_materials': 'cobblestone',
  'minecraft:wool': 'white_wool',
  'minecraft:sand': 'sand',
  'minecraft:wooden_slabs': 'oak_slab',
};

export interface ChainStep {
  /** The item crafted (`!craft <item> <n>`). */
  item: string;
  /** Items made by this step (crafts x output count). */
  n: number;
  /** The recipe needs a crafting table. */
  table: boolean;
}

export interface ChainLeaf {
  /** A raw material no grid recipe makes from what is carried (`oak_log`, `cobblestone`, `white_wool`). */
  item: string;
  n: number;
}

export interface ChainPlan {
  /** Crafts in order (ingredients before what they make), targets last. */
  steps: ChainStep[];
  /** Raw materials still missing (empty: every target can be crafted now). */
  missing: ChainLeaf[];
  /** Track E2: the usable pool the crafts leave (the fuel the smelts may burn). */
  left?: Map<string, number>;
  /**
   * Track B18 (decision 0147): what each step uses up, by the step's item (a step merged from two needs: both), so a
   * caller can follow the inventory through the chain (bill.ts chunkOf: the slots a craft takes at its fullest).
   */
  uses?: Map<string, Map<string, number>>;
}

export interface ChainOptions extends PlanOptions {
  /** A crafting table stands where the crafter uses or walks to one (no table needs crafting). */
  tableNear?: boolean;
  maxDepth?: number;
  /**
   * Raw materials the caller can get (`!get` gathers logs, mines stone, hunts sheep). A recipe whose missing materials are
   * not all raw is not taken: the item itself is then what is missing (an iron ingot, not the iron block it unpacks from).
   * Default: every material counts.
   */
  raw?: (item: string) => boolean;
  /**
   * Track B20 (decision 0149): items the caller gets as they are (a block the mine digs that drops itself: andesite,
   * diorite). Such an item is got, not crafted, when its recipe needs raw materials that must be got too (andesite from
   * diorite and cobblestone, diorite from quartz). Default none.
   */
  got?: (item: string) => boolean;
  /**
   * Track RF44: items counted as carried that are not, added to the pool (the loose stock at home a `!get` takes before it
   * gathers: obtain.ts homeIngredients). The targets themselves never come from it.
   */
  extra?: ReadonlyMap<string, number>;
  /**
   * Track RF56: raw materials with no source near (a build's bill: a log of a kind neither carried, boxed, at home nor
   * placed by the build). A recipe that needs one comes after one that eats what is needed elsewhere (`needed`), and a
   * tag's candidate that needs one after one that does not. On the Realm a build's round planned its chest and its table
   * of mangrove planks (Bedrock's own recipes for them) with 128 oak, 64 spruce and 44 cherry logs at home: a gather of 139
   * s found no mangrove tree, and the build stopped `cannot craft 1 crafting_table yet`. Default none.
   */
  far?: (item: string) => boolean;
}

type Index = Pick<RecipeIndex, 'byOutput'> & Partial<Pick<RecipeIndex, 'outputs2'>>;

interface State {
  pool: Map<string, number>;
  steps: ChainStep[];
  missing: Map<string, number>;
  table: boolean;
  /** Track B18: what each step uses up (ChainPlan.uses). */
  uses: Map<string, Map<string, number>>;
}

// (Track PV1: a step and a step's uses are replaced, never changed in place, so a copy shares them)
const clone = (s: State): State => ({ pool: new Map(s.pool), steps: s.steps.slice(), missing: new Map(s.missing), table: s.table, uses: new Map(s.uses) });
const missingTotal = (s: State): number => [...s.missing.values()].reduce((a, b) => a + b, 0);
const prefScore = (names: readonly string[]): number => names.reduce((a, n) => a + (PREFERRED.includes(n) ? 1 : 0), 0);
/** Materials missing in `t` that were not missing in `s` and that the caller cannot get. */
const badMissing = (t: State, s: State, o: ChainOptions): number => {
  if (!o.raw) return 0;
  let n = 0;
  for (const [k, v] of t.missing) if (v > (s.missing.get(k) ?? 0) && !o.raw(k)) n++;
  return n;
};
/** Track RF56: materials missing in `t` that were not missing in `s` and have no source near (ChainOptions.far). */
const farMissing = (t: State, s: State, o: ChainOptions): number => {
  if (!o.far) return 0;
  let n = 0;
  for (const [k, v] of t.missing) if (v > (s.missing.get(k) ?? 0) && o.far(k)) n++;
  return n;
};
/**
 * What `t` took out of the pool that is needed elsewhere (`needed`: a build's cells still to place), at any depth of
 * its chain. On the Realm a round crafted oak planks from the house's stripped oak logs (by way of stripped oak wood)
 * with oak logs to get, and the house then stopped short of them. A recipe that eats none comes before one with a raw
 * missing that can be got; with nothing else it is still used.
 */
const eaten = (t: State, s: State, o: ChainOptions): number => {
  if (!o.needed) return 0;
  let n = 0;
  for (const [k, v] of s.pool) {
    if (v <= 0) continue;
    const need = o.needed(k);
    if (need > 0) n += Math.max(0, Math.min(v, need) - Math.min(t.pool.get(k) ?? 0, need));
  }
  return n;
};
const less = (a: readonly number[], b: readonly number[]): boolean => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
};

/**
 * The concrete items a tag can stand for, best first: carried ones (most first), then (Track E5) the ones a recipe makes
 * from a carried item (spruce planks with spruce logs carried; most of that item first), the default, then the rest
 * known. Measured on a fresh snowy taiga: 6 spruce logs carried, the table's planks tried oak and the first five other
 * kinds of the server's twelve and never spruce, so the kit asked for logs again (`!gather 4 got nothing (gather done:
 * 6/4 logs)`).
 */
function tagCandidates(tag: string, s: State, index: Index, o: ChainOptions = {}): string[] {
  const pred = TAGS[tag];
  if (!pred) return [];
  // (Track B15, decision 0144: with `needed`, the carried ones with the most over what is needed elsewhere first)
  const over = (n: string, c: number): number => (o.needed ? Math.max(0, c - o.needed(n)) : 0);
  const carried = [...s.pool.entries()]
    .filter(([n, c]) => c > 0 && pred(n))
    .sort((a, b) => over(b[0], b[1]) - over(a[0], a[1]) || b[1] - a[1])
    .map(([n]) => n);
  const out = [...carried];
  const def = TAG_DEFAULT[tag];
  const known = [...new Set([...(def ? [def] : []), ...(index.outputs2?.() ?? [])])].filter((n) => pred(n) && !out.includes(n));
  const fromPool = (n: string): number => {
    let best = 0;
    for (const r of index.byOutput(n)) for (const i of r.input) if (i?.name !== undefined && i.name !== n) best = Math.max(best, s.pool.get(i.name) ?? 0);
    return best;
  };
  const made = known
    .map((n) => [n, fromPool(n)] as const)
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([n]) => n);
  out.push(...made);
  if (def && !out.includes(def)) out.push(def);
  for (const n of known) if (!out.includes(n)) out.push(n);
  return out.slice(0, MAX_TAG_TRIES);
}

/** The items a recipe's cells consume per craft: [ingredient name or tag, count]. */
function cellsOf(r: Recipe): { name?: string; tag?: string; per: number }[] {
  const by = new Map<string, { name?: string; tag?: string; per: number }>();
  for (const ing of r.input) {
    if (!ing) continue;
    const key = ing.name !== undefined ? `n:${ing.name}` : `t:${ing.tag}`;
    const per = r.shaped ? 1 : ing.count;
    const e = by.get(key);
    if (e) e.per += per;
    else by.set(key, { ...(ing.name !== undefined ? { name: ing.name } : { tag: ing.tag! }), per });
  }
  return [...by.values()];
}

function addStep(s: State, step: ChainStep): void {
  const i = s.steps.findIndex((x) => x.item === step.item);
  if (i >= 0) s.steps[i] = { ...s.steps[i]!, n: s.steps[i]!.n + step.n };
  else s.steps.push(step);
}

/** The 16 dye colours, the two-word ones first (an item's colour is the first that prefixes it). */
const COLOURS = ['light_blue', 'light_gray', 'white', 'orange', 'magenta', 'yellow', 'lime', 'pink', 'gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
/** An item without its colour (`red_wool` -> `wool`, `wool` -> `wool`). */
export const uncoloured = (n: string): string => {
  for (const c of COLOURS) if (n.startsWith(`${c}_`)) return n.slice(c.length + 1);
  return n;
};
/**
 * Track PV1: a recolouring recipe (`white_wool` from bone meal and `black_wool`): an ingredient is the item in another
 * colour (or a tag the item itself is a member of).
 */
export function recolours(r: Recipe, item: string): boolean {
  let by = RECOLOURS.get(r);
  if (!by) RECOLOURS.set(r, (by = new Map<string, boolean>()));
  let v = by.get(item);
  if (v === undefined) by.set(item, (v = recoloursOf(r, item)));
  return v;
}
const RECOLOURS = new WeakMap<Recipe, Map<string, boolean>>();
function recoloursOf(r: Recipe, item: string): boolean {
  const base = uncoloured(item);
  return r.input.some((i) => !!i && ((i.name !== undefined && i.name !== item && uncoloured(i.name) === base) || (i.tag !== undefined && (TAGS[i.tag]?.(item) ?? false))));
}

/**
 * Track PV1: one planChain's search: what each call of `need` left, by everything it reads (memo), and how many calls
 * ran (calls). A colour ingredient of a recolouring recipe is made without recolouring again (`dyed`): before, white
 * wool tried its 30 dye recipes, each the other 15 wools' 30, five deep (the Realm's whole recipe set: 6 s for a
 * design's white wool, 13 s for a bed, the panel's bill and `!craft` alike). A wool made from another made from a
 * third never needs less than the one made from the third at once, which the first level tries itself.
 */
interface Search {
  memo: Map<string, State>;
  calls: number;
}
/** Results a search keeps at most (a fresh call past it is computed, not kept). */
const MEMO_MAX = 50_000;
/** A call is kept only for an item of 2 recipes or more, and only when it made 4 calls or more (else as cheap as a key). */
const MEMO_FROM = 2;
const MEMO_CALLS = 4;

const stateKey = (s: State): string => {
  let k = s.table ? 'T' : 'F';
  for (const [n, v] of s.pool) k += `|${n}=${v}`;
  k += '#';
  for (const x of s.steps) k += `|${x.item}=${x.n}${x.table ? 't' : ''}`;
  k += '#';
  for (const [n, v] of s.missing) k += `|${n}=${v}`;
  k += '#';
  for (const [n, u] of s.uses) {
    k += `|${n}:`;
    for (const [m, v] of u) k += `${m}=${v},`;
  }
  return k;
};

/** Take `count` of `item` from the pool, crafting what is short. Records what cannot be had in `s.missing`. */
function need(index: Index, s: State, item: string, count: number, depth: number, path: ReadonlySet<string>, o: ChainOptions, w: Search, dyed: boolean): void {
  w.calls++;
  const have = s.pool.get(item) ?? 0;
  const take = Math.min(have, count);
  if (take > 0) s.pool.set(item, have - take);
  const short = count - take;
  if (short <= 0) return;
  // (Track PV1: an item with one recipe or none is not worth a key over the whole state)
  if (depth >= (o.maxDepth ?? MAX_DEPTH) || path.has(item) || index.byOutput(item).length < MEMO_FROM) {
    needFresh(index, s, item, short, depth, path, o, w, dyed);
    return;
  }
  // (Track PV1: the same call on the same state leaves the same state: every choice below reads only these)
  const key = `${item}/${short}/${depth}/${dyed ? 1 : 0}/${[...path].sort().join(',')}/${stateKey(s)}`;
  const hit = w.memo.get(key);
  if (hit) {
    Object.assign(s, clone(hit));
    return;
  }
  const calls = w.calls;
  needFresh(index, s, item, short, depth, path, o, w, dyed);
  if (w.calls - calls >= MEMO_CALLS && w.memo.size < MEMO_MAX) w.memo.set(key, clone(s));
}

function needFresh(index: Index, s: State, item: string, short: number, depth: number, path: ReadonlySet<string>, o: ChainOptions, w: Search, dyed: boolean): void {
  const recipes = depth >= (o.maxDepth ?? MAX_DEPTH) || path.has(item) ? [] : index.byOutput(item).filter((r) => (o.recipe?.(r) ?? true) && !r.input.some((i) => i && (i.name === item || (i.name !== undefined && path.has(i.name)))) && !(dyed && recolours(r, item)));
  let best: State | undefined;
  let bestKey: [number, number, number, number, number, number] | undefined;
  const next = new Set(path).add(item);
  for (const r of recipes) {
    const out = r.output[0];
    if (!out || out.count <= 0) continue;
    const dye = dyed || recolours(r, item);
    const t = clone(s);
    const crafts = Math.ceil(short / out.count);
    const used: string[] = [];
    const uses = new Map<string, number>(); // Track B18
    if (needsTable(r) && !t.table) {
      need(index, t, 'crafting_table', 1, depth + 1, next, o, w, dye);
      t.pool.set('crafting_table', (t.pool.get('crafting_table') ?? 0) + 1); // not consumed: placed and picked up again
      t.table = true;
    }
    for (const c of cellsOf(r)) {
      const want = c.per * crafts;
      if (c.name !== undefined) {
        used.push(c.name);
        uses.set(c.name, (uses.get(c.name) ?? 0) + want);
        need(index, t, c.name, want, depth + 1, next, o, w, dye);
        continue;
      }
      // a tag: the first candidate that resolves with nothing missing, else the first one tried (the least bad).
      // Track RF56: by [missing it cannot get, missing with no source near, anything missing, eaten from what is needed
      // elsewhere]: with `needed` a candidate that eats the build's own (its oak planks) comes after one that eats none
      // and misses nothing (spare spruce logs carried); with neither option the first with nothing missing, as before
      let chosen: State | undefined;
      let chosenName: string | undefined;
      let chosenKey: number[] | undefined;
      for (const cand of tagCandidates(c.tag!, t, index, o)) {
        if (next.has(cand)) continue;
        const tt = clone(t);
        need(index, tt, cand, want, depth + 1, next, o, w, dye);
        const k = [badMissing(tt, t, o), farMissing(tt, t, o), missingTotal(tt) === missingTotal(t) ? 0 : 1, eaten(tt, t, o)];
        if (!chosenKey || less(k, chosenKey)) {
          chosen = tt;
          chosenName = cand;
          chosenKey = k;
        }
        if (k.every((x) => x === 0)) break;
      }
      if (!chosen) {
        t.missing.set(c.tag!, (t.missing.get(c.tag!) ?? 0) + want);
        continue;
      }
      Object.assign(t, chosen);
      used.push(chosenName!);
      uses.set(chosenName!, (uses.get(chosenName!) ?? 0) + want);
    }
    addStep(t, { item, n: crafts * out.count, table: needsTable(r) });
    const u = new Map(t.uses.get(item) ?? []);
    for (const [k, v] of uses) u.set(k, (u.get(k) ?? 0) + v);
    t.uses.set(item, u);
    t.pool.set(item, (t.pool.get(item) ?? 0) + crafts * out.count - short);
    // (Track RF56: a raw with no source near after eating what is needed elsewhere, before anything else missing)
    const key: [number, number, number, number, number, number] = [badMissing(t, s, o), farMissing(t, s, o), eaten(t, s, o), missingTotal(t), r.priority, -prefScore(used)];
    if (!bestKey || less(key, bestKey)) {
      best = t;
      bestKey = key;
    }
    if (key[0] === 0 && key[1] === 0 && key[2] === 0 && key[3] === missingTotal(s) && key[4] <= 0) break; // a clean plain recipe: good enough
  }
  // Track B20 (decision 0149): an item the caller gets itself (raw) is got, not crafted from raw materials that must be
  // got too: on the Realm a round crafted andesite stairs' andesite from diorite and the diorite from quartz, and in the
  // overworld `!get quartz` brought none, twice, with andesite in the ground round the bot
  if (best && bestKey?.[0] === 0 && !(o.got?.(item) && missingTotal(best) > missingTotal(s))) {
    Object.assign(s, best);
    return;
  }
  s.missing.set(item, (s.missing.get(item) ?? 0) + short);
}

/** Carried count of an item (every slot, kept items too). */
export function carried(slots: readonly (ItemStack | null | undefined)[], name: string): number {
  let n = 0;
  for (let i = 0; i < Math.min(slots.length, 36); i++) {
    const s = slots[i];
    if (s?.name === name) n += s.count;
  }
  return n;
}

/**
 * The crafts that make `targets` (`n` of each in all: what is carried counts) from the inventory, and the raw
 * materials missing. A target already carried in full adds nothing; carried targets are never ingredients.
 */
export function planChain(index: Index, targets: readonly { item: string; n: number }[], slots: readonly (ItemStack | null | undefined)[], o: ChainOptions = {}): ChainPlan {
  const s: State = { pool: usablePool(slots, o), steps: [], missing: new Map(), table: o.tableNear === true || carried(slots, 'crafting_table') > 0, uses: new Map() };
  for (const [k, v] of o.extra ?? []) if (v > 0) s.pool.set(k, (s.pool.get(k) ?? 0) + v);
  const w: Search = { memo: new Map(), calls: 0 };
  for (const t of targets) {
    const short = t.n - carried(slots, t.item);
    if (short <= 0) continue;
    // the carried targets stay targets (a tool is not in the pool anyway)
    s.pool.set(t.item, 0);
    need(index, s, t.item, short, 0, new Set(), o, w, false);
  }
  chainStats.calls += w.calls;
  chainStats.plans++;
  return { steps: s.steps, missing: [...s.missing.entries()].map(([item, n]) => ({ item, n })), left: s.pool, uses: s.uses };
}

/**
 * Track RF52 (Realm check 48: the enchanting corner said `I lack 1 diamond block, 90 sugar cane and 168 rabbit hide`
 * where the owner brings `2 diamonds and 42 books`): what `targets` lack, named at the level the caller plans with.
 * `level(item)` names the items a player brings (the corner's books, diamonds, obsidian, planks): no recipe is followed
 * below them (the chain's `raw` rule), so the lack is said as those items; each count is then cut by what the stock
 * still makes of the item (paper and leather that make 10 of 42 books: `32 books`). Empty: nothing lacks.
 */
export function lackAt(index: Index, targets: readonly { item: string; n: number }[], slots: readonly (ItemStack | null | undefined)[], o: ChainOptions, level: (item: string) => boolean): ChainLeaf[] {
  const p = planChain(index, targets, slots, { ...o, raw: level });
  const out: ChainLeaf[] = [];
  for (const m of p.missing) {
    // (a tag, `planks`, is said as it is: no one recipe makes it)
    if (index.byOutput(m.item).length === 0) {
      out.push(m);
      continue;
    }
    // the most of the item the stock makes over what is carried (bisected: whole crafts with nothing missing)
    const have = carried(slots, m.item);
    const makes = (k: number): boolean => k <= 0 || planChain(index, [{ item: m.item, n: have + k }], slots, o).missing.length === 0;
    let lo = 0;
    let hi = m.n;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (makes(mid)) lo = mid;
      else hi = mid - 1;
    }
    if (m.n - lo > 0) out.push({ item: m.item, n: m.n - lo });
  }
  return out;
}

/** Track PV1: planChain's work since the start (its `need` calls and plans), for the tests and the benches. */
export const chainStats = { calls: 0, plans: 0 };

/** `8 oak_planks, 4 stick, 1 crafting_table` */
export function chainText(steps: readonly ChainStep[]): string {
  return steps.map((s) => `${s.n} ${s.item}`).join(', ');
}
