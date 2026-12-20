// Track SM2: the bot's own cookers for a split smelt (docs/build.md "A split smelt (Track SM2)", docs/dev/food.md "A split
// smelt"): which to use and make (`plan`), crafting and setting them down near home (`setUp`), picking them up at the
// end (`pickUp`). The split itself is skills/food/split.ts.
//
// The rules:
// - Only cookers the bot set down itself: the ones it remembers (skills/items/placed.ts, within SMELTER_OWN_NEAR of
//   home, still standing, not part of a machine, never one the input left by itself) and the ones it sets down now. A
//   furnace, smoker or blast furnace someone else set down is never one of a split's (the one-furnace smelt of 8 or
//   fewer items still uses the cookers by home as before).
// - New ones: the fastest kind that takes every input (raw metal and ore: blast furnaces, food: smokers) when the
//   carried materials make all of them (a blast furnace: 5 iron ingots, 3 smooth stone and a furnace; a smoker: 4 logs
//   and a furnace), else furnaces (8 cobblestone each, the 16 the night shell keeps left over). Carried ones first.
// - Set down only with a tool that picks them up again carried (a pickaxe), or with `smelterKeep` on.
// - Where: smelterSpot (split.ts): the stand nearest home by walk (SMELTER_WALK), nothing of the owner's within
//   OWNER_CLEAR (a container, the ender chest too), not in a build, and no cooker on the stand's way out (Track RF37).
// - Track RF37: at home, the materials the carried ones lack come out of the home chests (`homeStock`, `fetch`:
//   cobblestone, logs, smooth stone and iron ingots; never a machine's chest or a box a build keeps).
// - Track RF37: a one-furnace `!smelt` with no furnace where the cooker looks sets one of its own down by the same
//   rules (`placeOne`), and the job picks it up after the smelt.
// - Track RF57: cookers the home chests hold (loose: `homeCookers`) are taken before any is crafted, the fastest kind
//   that takes every input first (on the Realm a split crafted 2 furnaces and 2 blast furnaces from home iron while a
//   chest held 2 blast furnaces and 14 furnaces); stocked furnaces come before blast furnaces still to be crafted. Only
//   the rest is crafted. A carried cooker counts before a stocked one.
// - At the end every cooker set down for this smelt is dug and picked up (the drop collected), unless `smelterKeep`
//   keeps them standing as the bot's smelter (used again by the next split); one that still holds something is left.
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { canHarvestCarried } from '../craft/table-spot.ts';
import type { DigResult } from '../dig/digger.ts';
import type { FurnaceResult } from './furnace.ts';
import type { PlacedBlocks } from '../items/placed.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { PlaceOptions, PlaceResult } from '../place/place.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { cookerTakes } from './smelt.ts';
import { chooseShares, cookersWords, cookerWeight, shareWords, smelterSpot, SMELTER_KINDS, SMELTER_WALK, splitCount, splitKind, SPLIT_MAX, SPLIT_MIN, type SmelterKind, type SplitCooker } from './split.ts';

/** The furnace block (a one-furnace smelt's own, Track RF37). */
const FURNACE_BLOCK = 'furnace';
/** The bot's own cookers this near home (of the bot without one) are used again by a split. */
export const SMELTER_OWN_NEAR = 16;

const bare = (n: string): string => n.replace(/^minecraft:/, '').replace(/^lit_/, '');
const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;
const carriedOf = (slots: readonly (ItemStack | null)[], name: string): number => slots.slice(0, 36).reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);

export interface SmelterDeps {
  blockAt(p: Vec3): BlockInfo | undefined;
  slots(): readonly (ItemStack | null)[];
  me(): Vec3;
  home(): Vec3 | undefined;
  /** the blocks the bot set down (skills/items/placed.ts). */
  placed: PlacedBlocks;
  /** why the bot's cooker at p is no cooker now (part of a machine, the input left it by itself), else undefined. */
  unusable(p: Vec3): string | undefined;
  /** can `n` of `item` be carried: carried, or crafted from what is (the craft chain, the night shell's cobblestone kept)? */
  canHave(item: string, n: number): boolean;
  /** craft until `n` of `item` are carried; false when it could not. */
  make(item: string, n: number, cancelled: () => boolean): Promise<boolean>;
  goto(goal: NavGoal, opts?: GotoOptions): Promise<SkillResult>;
  place(p: Vec3, opts?: PlaceOptions): Promise<PlaceResult>;
  dig(p: Vec3): Promise<DigResult>;
  collect(radius: number, ticks: number, opts: { filter: (it: ItemStack) => boolean; origin: Vec3 }): Promise<unknown>;
  waitTicks(n: number): Promise<void>;
  /** the build that exists: its box (no cooker in it). */
  buildBox(): { min: Vec3; max: Vec3 } | undefined;
  /** the `smeltCookers` setting (1: no split). */
  cookers(): number;
  /** the `smelterKeep` setting: the cookers stay standing at the end. */
  keep(): boolean;
  /** how many of an item a running build still places (its fuel burns last). */
  needed?(name: string): number;
  /**
   * Track RF37: the cooker materials the home chests hold that a take may have (cobblestone, logs, smooth stone, iron
   * ingots), when the bot is at home; else none.
   */
  homeStock?(): ReadonlyMap<string, number> | undefined;
  /** Track RF37: what crafting `n` of `item` takes of `extra` (materials besides the carried ones), or undefined: not craftable. */
  canHaveWith?(item: string, n: number, extra: ReadonlyMap<string, number>): Map<string, number> | undefined;
  /** Track RF37: `n` of `item` out of the home chests (true when they came). */
  fetch?(item: string, n: number, cancelled: () => boolean): Promise<boolean>;
  /**
   * Track RF57: the cookers themselves (furnaces, blast furnaces, smokers) the home chests hold loose that a take may have,
   * when the bot is at home; else none.
   */
  homeCookers?(): ReadonlyMap<string, number> | undefined;
  /**
   * Track RF63: `n` of `kind` put back into the home chests (the cookers a split took out of them, picked up after it); how
   * many went in. Realm check 59: the 2 furnaces a `!cook` took from the home stock stayed carried.
   */
  putBack?(kind: string, n: number, cancelled: () => boolean): Promise<number>;
  log?: Logger;
}

/** What a split uses: the standing cookers of the bot's, the ones to make and set down, and the shares. */
export interface SmelterPlan {
  /** items smelted. */
  n: number;
  /** the cookers' blocks, fastest first (the shares' order). */
  kinds: string[];
  /** standing cookers of the bot's used. */
  own: SplitCooker[];
  /** new ones to set down; `fetch`: the materials taken out of the home chests first (Track RF37). */
  make?: { kind: SmelterKind; n: number; fetch?: { item: string; n: number }[] };
  /**
   * Track RF57: cookers set down that are not crafted: `n` of the kind, `fetch` of them out of the home chests (the rest
   * carried). With `make` of the same kind, the craft makes `make.n` more than these.
   */
  stock?: SmelterStock[];
  shares: number[];
}

/** Track RF57: cookers of a kind set down without a craft: `n`, of them `fetch` out of the home chests. */
export interface SmelterStock {
  kind: SmelterKind;
  n: number;
  fetch: number;
}

/** Track RF57: the cookers a stock list sets down. */
function stockCount(stock: readonly SmelterStock[]): number {
  return stock.reduce((a, s) => a + s.n, 0);
}

/** Track RF57: the new cookers one by one, fastest first, the stocked ones before the crafted ones of a kind. */
function freshList(stock: readonly SmelterStock[], make: SmelterPlan['make']): { kind: SmelterKind; src: 'stock' | 'make' }[] {
  const out: { kind: SmelterKind; src: 'stock' | 'make' }[] = [];
  for (const s of stock) for (let i = 0; i < s.n; i++) out.push({ kind: s.kind, src: 'stock' });
  for (let i = 0; i < (make?.n ?? 0); i++) out.push({ kind: make!.kind, src: 'make' });
  return out.sort((a, b) => cookerWeight(b.kind) - cookerWeight(a.kind));
}

/**
 * Track RF57: the stock list cut to the stocked cookers used (`kinds`, one entry a cooker): of each kind the carried ones
 * are kept first, the ones out of the home chests cut first.
 */
function trimStock(stock: readonly SmelterStock[], kinds: readonly SmelterKind[]): SmelterStock[] {
  const out: SmelterStock[] = [];
  for (const s of stock) {
    const taken = out.filter((o) => o.kind === s.kind).reduce((a, o) => a + o.n, 0);
    const n = Math.min(s.n, kinds.filter((k) => k === s.kind).length - taken);
    if (n <= 0) continue;
    out.push({ kind: s.kind, n, fetch: Math.max(0, s.fetch - (s.n - n)) });
  }
  return out;
}

export interface SmelterPickUp {
  picked: number;
  /** Track RF63: of them put back into the home chests they came out of. */
  back?: number;
  /** kept standing (`smelterKeep`). */
  kept: number;
  /** left standing, with why. */
  left: string[];
}

/**
 * Track RF63: the carried slots with `fuel` added as stacks (the fuel a take out of the home chests will bring), for a plan
 * made before the take.
 */
export function withFuel(slots: readonly (ItemStack | null)[], fuel: ReadonlyMap<string, number> | undefined): readonly (ItemStack | null)[] {
  if (!fuel?.size) return slots;
  // (in the first 36: the fuel plan reads the main inventory only; a free slot first, else the last slot that is no fuel)
  const out = slots.slice(0, 36);
  while (out.length < 36) out.push(null);
  for (const [name, count] of fuel) {
    if (count <= 0) continue;
    let i = out.findIndex((x) => !x || x.count <= 0);
    if (i < 0) i = out.findLastIndex((x) => !/^(coal|charcoal|coal_block)$|_planks$|_log$/.test(x?.name ?? ''));
    if (i >= 0) out[i] = { name, count, networkId: 0, metadata: 0 };
  }
  return out;
}

/** `4 of my own furnaces (16 each)`. */
export function planWords(p: Pick<SmelterPlan, 'kinds' | 'shares'>): string {
  return `${cookersWords(p.kinds)} (${shareWords(p.shares)})`;
}

export class Smelter {
  private readonly d: SmelterDeps;
  private readonly log: Logger;
  /** the cookers a split set down and no split has picked up yet (a stopped one's: the next split picks them up). */
  private readonly setDown = new Map<string, SplitCooker>();
  /** Track RF63: the cookers of each kind taken out of the home chests for the split under way (put back after it). */
  private readonly fromHome = new Map<string, number>();

  constructor(d: SmelterDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
  }

  private origin(): Vec3 {
    return this.d.home() ?? this.d.me();
  }

  /** a cooker a split set down at p and no split picked up (a stopped split's). */
  splitLeft(p: Vec3): boolean {
    return this.setDown.has(fmt(p));
  }

  /** Track RF37: the cooker still stands where it was set down (its block there). */
  standing(c: SplitCooker): boolean {
    return bare(this.d.blockAt(c.p)?.name ?? '') === c.block;
  }

  /** a cooker of the bot's standing at p (remembered as set down by it). */
  isOwn(p: Vec3): boolean {
    return this.d.placed.all().some((b) => same(b.p, p) && (SMELTER_KINDS as readonly string[]).includes(b.name));
  }

  /** The bot's standing cookers near home that take every input, fastest first. */
  ownCookers(names: readonly string[]): SplitCooker[] {
    const out: SplitCooker[] = [];
    const o = this.origin();
    for (const kind of SMELTER_KINDS) {
      if (!names.every((n) => cookerTakes(kind, n))) continue;
      for (const p of this.d.placed.near(kind, o, SMELTER_OWN_NEAR, (q) => this.d.blockAt(q))) {
        const why = this.d.unusable(p);
        if (why) {
          this.log.info(`smelter: my ${kind.replace(/_/g, ' ')} at ${fmt(p)} is not used (${why})`);
          continue;
        }
        out.push({ p, block: kind });
      }
    }
    return out;
  }

  /**
   * The split for a smelt of `n` items of `inputs` (name -> carried), or undefined for one furnace: 8 or fewer items,
   * `smeltCookers` 1, fewer than 2 cookers to be had, or fuel for one share only.
   */
  plan(inputs: ReadonlyMap<string, number>, n: number): SmelterPlan | undefined {
    return this.planWhy(inputs, n).plan;
  }

  /**
   * Track RF37: the split, or why there is none (a few words for the start line; none for 8 items or fewer, where one
   * furnace is the rule).
   */
  planWhy(inputs: ReadonlyMap<string, number>, n: number, o: { fuel?: ReadonlyMap<string, number> } = {}): { plan?: SmelterPlan; why?: string } {
    const max = Math.min(this.d.cookers(), SPLIT_MAX);
    const names = [...inputs.keys()];
    if (n < SPLIT_MIN || names.length === 0) return {};
    if (max < 2) return { why: 'smeltCookers is 1' };
    const k = splitCount(n, max);
    if (k < 2) return {};
    const own = this.ownCookers(names).slice(0, k);
    let make: SmelterPlan['make'];
    let why: string | undefined;
    const need = k - own.length;
    const slots = this.d.slots();
    // Track RF57: the cookers carried and in the home chests first, only the rest crafted
    let stock: SmelterStock[] = [];
    if (need > 0 && !this.d.keep() && !canHarvestCarried(slots, 'furnace')) why = 'no pickaxe to pick my own furnaces up again';
    else if (need > 0) {
      stock = this.stockPlan(names, need);
      const rest = need - stockCount(stock);
      if (rest > 0) {
        make = this.makePlan(splitKind(names), rest, stock);
        if (!make && stock.length === 0) why = this.materialsWhy(need);
      }
    }
    let fresh = freshList(stock, make);
    if (fresh.length) {
      const spot = smelterSpot((q) => this.d.blockAt(q), this.origin(), fresh.length, { box: this.d.buildBox(), own: (q) => this.isOwn(q), others: own.map((c) => c.p) });
      if (!spot) {
        const first = fresh[0]!.kind;
        this.log.info(`smelter: no free spot within ${SMELTER_WALK} blocks' walk of ${this.d.home() ? 'home' : 'me'} for ${fresh.length} ${first.replace(/_/g, ' ')}${fresh.length === 1 ? '' : 's'}`);
        why = `no free spot for my furnaces within ${SMELTER_WALK} blocks' walk of ${this.d.home() ? 'home' : 'me'}`;
        fresh = [];
      } else if (spot.cells.length < fresh.length) fresh = fresh.slice(0, spot.cells.length);
    }
    // fastest first (on a tie the standing ones first, then the stocked ones), then as many as the fuel covers a share of each
    const all: { block: string; own: SplitCooker | undefined; src?: 'stock' | 'make' }[] = [...own.map((c) => ({ block: c.block, own: c })), ...fresh.map((f) => ({ block: f.kind, own: undefined, src: f.src }))];
    all.sort((a, b) => cookerWeight(b.block) - cookerWeight(a.block));
    if (all.length < 2) {
      if (!why && make && fresh.length < need) why = this.materialsWhy(need); // (materials for one only)
      if (why) this.log.info(`smelter: one furnace for ${n} items: ${why}`);
      return why ? { why } : { why: 'one cooker only' };
    }
    // (Track RF63: the fuel a take out of the home chests will bring counts: the `!cook` start line planned one furnace
    // before its fuel take, then split over 2)
    const { shares, m } = chooseShares(n, all.map((c) => cookerWeight(c.block)), withFuel(slots, o.fuel), (x) => this.d.needed?.(x) ?? 0);
    if (m < 2) {
      this.log.info(`smelter: the fuel carried covers no split of ${n} items: one furnace`);
      return { why: 'the fuel I carry covers one furnace only' };
    }
    const used = all.slice(0, m);
    const usedStock = trimStock(stock, used.filter((c) => c.src === 'stock').map((c) => c.block as SmelterKind));
    const madeN = used.filter((c) => c.src === 'make').length;
    const made = make && madeN > 0 ? (madeN < make.n ? (this.makePlan(make.kind, madeN, usedStock, make.kind) ?? { ...make, n: madeN }) : make) : undefined;
    return { plan: { n, kinds: used.map((c) => c.block), own: used.flatMap((c) => (c.own ? [c.own] : [])), ...(made ? { make: made } : {}), ...(usedStock.length ? { stock: usedStock } : {}), shares } };
  }

  /**
   * Track RF57: of `need` cookers, the ones had without a craft, the fastest kind that takes every input first: the
   * carried ones, then the home chests' (homeCookers). None when the home chests hold no cooker (the carried ones are
   * then the craft's, as before).
   */
  private stockPlan(names: readonly string[], need: number): SmelterStock[] {
    const home = this.d.homeCookers?.();
    if (!home || ![...home.values()].some((v) => v > 0)) return [];
    const slots = this.d.slots();
    const out: SmelterStock[] = [];
    let left = need;
    for (const kind of SMELTER_KINDS) {
      if (left <= 0) break;
      if (!names.every((x) => cookerTakes(kind, x))) continue;
      const carried = Math.min(left, carriedOf(slots, kind));
      left -= carried;
      const fetch = Math.min(left, home.get(kind) ?? 0);
      left -= fetch;
      if (carried + fetch > 0) out.push({ kind, n: carried + fetch, fetch });
    }
    return out;
  }

  /**
   * `need` new cookers: the fastest kind that takes every input when it can be had (carried, else crafted from what is
   * carried, else at home with the home chests' materials too), else furnaces the same way, else as many furnaces as the
   * carried materials make. `only`: that kind only (a smaller count of a kind chosen before). Undefined: none.
   * Track RF57: `stock`, the cookers had without a craft: the carried ones of a kind count first (the craft makes `need`
   * more than they).
   */
  private makePlan(kind: SmelterKind, need: number, stock: readonly SmelterStock[] = [], only?: SmelterKind): SmelterPlan['make'] | undefined {
    if (need <= 0) return undefined;
    const home = this.d.homeStock?.();
    const base = (kd: SmelterKind): number => stock.filter((s) => s.kind === kd).reduce((a, s) => a + s.n - s.fetch, 0);
    const withHome = (kd: SmelterKind, n: number): SmelterPlan['make'] | undefined => {
      if (this.d.canHave(kd, base(kd) + n)) return { kind: kd, n };
      if (!home?.size || !this.d.canHaveWith) return undefined;
      const uses = this.d.canHaveWith(kd, base(kd) + n, home);
      if (!uses) return undefined;
      const fetch = [...uses].filter(([, c]) => c > 0).map(([item, c]) => ({ item, n: c }));
      return fetch.length ? { kind: kd, n, fetch } : { kind: kd, n };
    };
    if (only) return withHome(only, need);
    if (kind !== 'furnace') {
      const fast = withHome(kind, need);
      if (fast) return fast;
    }
    const all = withHome('furnace', need);
    if (all) return all;
    for (let f = need - 1; f > 0; f--) {
      const some = withHome('furnace', f);
      if (some) return some;
    }
    return undefined;
  }

  /** Track RF37: why no cooker of the bot's can be made now (the start line's words). */
  private materialsWhy(need: number): string {
    const home = this.d.homeStock?.();
    const at = this.d.home() ? (home ? (home.size ? 'not enough in the chests at home' : 'none in the chests at home') : 'not at home to take more') : 'no home to take more from';
    return `too little cobblestone for ${need === 1 ? 'a furnace' : `${need} furnaces`} (8 each, the night shell's 16 kept; ${at})`;
  }

  /**
   * The plan's cookers ready: its own standing ones, and the new ones crafted (when not carried) and set down round a
   * stand near home. `into` gets each one set down (the job picks them up at the end, also after a pre-emption).
   */
  async setUp(plan: SmelterPlan, into: SplitCooker[], cancelled: () => boolean): Promise<SplitCooker[]> {
    const out = [...plan.own];
    const m = plan.make;
    const stock = plan.stock ?? [];
    if (!m && stock.length === 0) return out;
    // the count of each kind set down (Track RF57: the stocked ones and the crafted ones)
    const want = new Map<SmelterKind, number>();
    for (const st of stock) want.set(st.kind, (want.get(st.kind) ?? 0) + st.n);
    if (m) want.set(m.kind, (want.get(m.kind) ?? 0) + m.n);
    // Track RF57: the stocked cookers out of the home chests first
    for (const st of stock) {
      if (st.fetch <= 0) continue;
      if (cancelled()) return out;
      const had = carriedOf(this.d.slots(), st.kind);
      const got = await this.d.fetch?.(st.kind, st.fetch, cancelled);
      const took = Math.max(0, carriedOf(this.d.slots(), st.kind) - had);
      if (took > 0) this.fromHome.set(st.kind, (this.fromHome.get(st.kind) ?? 0) + took); // (Track RF63: put back after)
      this.log.info(`smelter: ${st.fetch} ${st.kind} out of the chests at home: ${got ? 'taken' : 'not all came'}`);
    }
    if (cancelled()) return out;
    if (m && carriedOf(this.d.slots(), m.kind) < want.get(m.kind)!) {
      // Track RF37: the materials the carried ones lack, out of the home chests first
      for (const f of m.fetch ?? []) {
        if (cancelled()) return out;
        const got = await this.d.fetch?.(f.item, f.n, cancelled);
        this.log.info(`smelter: ${f.n} ${f.item} out of the chests at home: ${got ? 'taken' : 'not all came'}`);
      }
      if (cancelled()) return out;
      await this.d.make(m.kind, want.get(m.kind)!, cancelled);
      if (cancelled()) return out;
    }
    // what is carried of each now, fastest first
    const list: SmelterKind[] = [];
    for (const kind of SMELTER_KINDS) {
      const w = want.get(kind) ?? 0;
      if (w <= 0) continue;
      const have = Math.min(w, carriedOf(this.d.slots(), kind));
      if (have < w) this.log.info(`smelter: ${have} of ${w} ${kind.replace(/_/g, ' ')}s carried${m?.kind === kind ? ' after the craft' : ''}`);
      for (let i = 0; i < have; i++) list.push(kind);
    }
    const have = list.length;
    if (have <= 0) return out;
    const spot = smelterSpot((q) => this.d.blockAt(q), this.origin(), have, { box: this.d.buildBox(), own: (q) => this.isOwn(q), others: plan.own.map((c) => c.p) });
    if (!spot) {
      this.log.info('smelter: no free spot near home any more');
      return out;
    }
    this.log.info(`smelter: the stand ${fmt(spot.stand)}, ${spot.walk} steps' walk from ${this.d.home() ? 'home' : 'me'}; cells ${spot.cells.map((c) => fmt(c.p)).join(', ')}`);
    const me = this.d.me();
    if (Math.floor(me.x) !== spot.stand.x || Math.floor(me.z) !== spot.stand.z || Math.abs(Math.floor(me.y + 1e-3) - spot.stand.y) > 0) {
      const far = Math.hypot(spot.stand.x + 0.5 - me.x, spot.stand.z + 0.5 - me.z);
      const w = await this.d.goto({ type: 'block', p: spot.stand }, { timeoutTicks: Math.max(400, Math.ceil(far * 30)) });
      if (cancelled()) return out;
      if (!w.ok) this.log.info(`smelter: the walk to ${fmt(spot.stand)} failed (${w.reason ?? '?'}): setting down from here`);
    }
    for (const [i, c] of spot.cells.slice(0, have).entries()) {
      if (cancelled()) return out;
      const kind = list[i]!;
      if (c.cover) {
        const g = await this.d.dig(c.p);
        if (!g.ok || this.d.blockAt(c.p)?.name !== 'air') continue;
      }
      const r = await this.d.place(c.p, { face: 'up', item: kind });
      const now = this.d.blockAt(c.p);
      if (!r.ok || !now || bare(now.name) !== kind) {
        this.log.info(`smelter: setting the ${kind.replace(/_/g, ' ')} down at ${fmt(c.p)}: ${r.ok ? `it is ${now?.name ?? 'unknown'}` : (r.reason ?? 'failed')}`);
        if (r.reason === 'interrupted') return out;
        continue;
      }
      this.d.placed.record(kind, c.p);
      const sc = { p: { ...c.p }, block: kind };
      this.setDown.set(fmt(c.p), sc);
      into.push(sc);
      out.push(sc);
      this.log.info(`smelter: placed ${kind} at ${fmt(c.p)}`);
    }
    return out;
  }

  /**
   * Track RF37: one furnace of the bot's own for a one-furnace `!smelt` when none stands where the cooker looks: the one
   * carried, else one crafted (at home with the home chests' cobblestone too; the night shell's 16 kept), set down by the
   * split's rules (smelterSpot for one: by walk from home, 2 off the owner's containers and machines, never on the way
   * out) and put in `into`: the job picks it up after the smelt. `no_furnace_item`: none carried and none made;
   * `no_spot`: no cell by those rules (the caller sets one down as before).
   */
  async placeOne(into: SplitCooker[], cancelled: () => boolean, names?: readonly string[]): Promise<{ r: FurnaceResult; crafted: boolean }> {
    // Track RF62: for food (`names` all taken by a smoker: the cook) a smoker carried or in the home chests first, never
    // crafted for one cook (it smokes in half a furnace's time)
    if (names?.length && names.every((n) => cookerTakes('smoker', n))) {
      const carried = carriedOf(this.d.slots(), 'smoker');
      const stocked = carried > 0 ? 0 : (this.d.homeCookers?.()?.get('smoker') ?? 0);
      if (carried > 0 || stocked > 0) {
        const n0 = into.length;
        const me = this.d.me();
        await this.setUp({ n: 1, kinds: ['smoker'], own: [], stock: [{ kind: 'smoker', n: 1, fetch: carried > 0 ? 0 : 1 }], shares: [1] }, into, cancelled);
        if (cancelled()) return { r: { ok: false, reason: 'interrupted' }, crafted: false };
        const c = into[n0];
        if (c) return { r: { ok: true, pos: { ...c.p }, walked: Math.hypot(c.p.x + 0.5 - me.x, c.p.z + 0.5 - me.z) > 4, already: false }, crafted: false };
        this.log.info('smelter: no smoker of mine set down: a furnace instead');
      }
    }
    const before = carriedOf(this.d.slots(), FURNACE_BLOCK);
    let crafted = false;
    let make: SmelterPlan['make'] = { kind: 'furnace', n: 1 };
    // Track RF57: a furnace of the home chests before a crafted one
    const stocked = before < 1 && (this.d.homeCookers?.()?.get(FURNACE_BLOCK) ?? 0) > 0;
    if (before < 1 && !stocked) {
      make = this.makePlan('furnace', 1, [], 'furnace');
      if (!make) return { r: { ok: false, reason: 'no_furnace_item' }, crafted };
    }
    const n0 = into.length;
    const me = this.d.me();
    await this.setUp({ n: 1, kinds: [FURNACE_BLOCK], own: [], ...(stocked ? { stock: [{ kind: 'furnace' as const, n: 1, fetch: 1 }] } : { make }), shares: [1] }, into, cancelled);
    crafted = !stocked && carriedOf(this.d.slots(), FURNACE_BLOCK) + (into.length - n0) > before;
    if (cancelled()) return { r: { ok: false, reason: 'interrupted' }, crafted };
    const c = into[n0];
    if (c) return { r: { ok: true, pos: { ...c.p }, walked: Math.hypot(c.p.x + 0.5 - me.x, c.p.z + 0.5 - me.z) > 4, already: false }, crafted };
    if (carriedOf(this.d.slots(), FURNACE_BLOCK) < 1) return { r: { ok: false, reason: 'no_furnace_item' }, crafted };
    return { r: { ok: false, reason: 'no_spot' }, crafted };
  }

  /**
   * The cookers set down for a split dug and picked up (the drop collected), unless `smelterKeep`; one that `holds`
   * something stays (said), as does one no carried tool picks up.
   */
  async pickUp(list: readonly SplitCooker[], holds: readonly { p: Vec3; what: string }[], cancelled: () => boolean): Promise<SmelterPickUp> {
    const res: SmelterPickUp = { picked: 0, kept: 0, left: [] };
    if (this.d.keep()) {
      this.fromHome.clear(); // (kept standing: the bot's smelter now)
      res.kept = list.filter((c) => bare(this.d.blockAt(c.p)?.name ?? '') === c.block).length;
      for (const c of list) this.setDown.delete(fmt(c.p)); // (the bot's smelter now: kept)
      return res;
    }
    for (const c of list) {
      if (cancelled()) break;
      const name = c.block;
      const words = `${name.replace(/_/g, ' ')} at ${fmt(c.p)}`;
      const h = holds.find((x) => same(x.p, c.p));
      if (h) {
        res.left.push(`the ${words} holds ${h.what}`);
        continue;
      }
      const b = this.d.blockAt(c.p);
      if (!b) {
        res.left.push(`the ${words} is not loaded`);
        continue;
      }
      if (bare(b.name) !== name) {
        this.d.placed.forget(c.p); // (gone: someone took it)
        this.setDown.delete(fmt(c.p));
        continue;
      }
      if (!canHarvestCarried(this.d.slots(), name)) {
        res.left.push(`the ${words}: no pickaxe`);
        continue;
      }
      const me = this.d.me();
      if (Math.hypot(c.p.x + 0.5 - me.x, c.p.y + 0.5 - (me.y + 1.6), c.p.z + 0.5 - me.z) > 4) {
        const w = await this.d.goto({ type: 'getToBlock', p: c.p, reach: 4 }, { timeoutTicks: 600 });
        if (cancelled()) break;
        if (!w.ok) {
          res.left.push(`the ${words}: not reached`);
          continue;
        }
      }
      const before = carriedOf(this.d.slots(), name);
      const g = await this.d.dig(c.p);
      if (cancelled()) break;
      if (!g.ok) {
        res.left.push(`the ${words}: ${g.reason ?? 'not dug'}`);
        continue;
      }
      for (let i = 0; i < 20 && carriedOf(this.d.slots(), name) <= before; i++) await this.d.waitTicks(1);
      if (carriedOf(this.d.slots(), name) <= before) await this.d.collect(4, 100, { filter: (it) => it.name === name, origin: { x: c.p.x + 0.5, y: c.p.y, z: c.p.z + 0.5 } });
      this.d.placed.forget(c.p);
      this.setDown.delete(fmt(c.p));
      if (carriedOf(this.d.slots(), name) > before) res.picked++;
      else res.left.push(`the ${words}: dug, the drop not picked up`);
    }
    if (res.picked || res.left.length) this.log.info(`smelter: picked up ${res.picked}${res.left.length ? `; left: ${res.left.join('; ')}` : ''}`);
    // Track RF63: the cookers taken out of the home chests for this split go back there (as many as are carried now)
    for (const [kind, n] of [...this.fromHome]) {
      if (cancelled()) break;
      const k = Math.min(n, carriedOf(this.d.slots(), kind));
      this.fromHome.delete(kind);
      if (k <= 0 || !this.d.putBack) continue;
      const put = await this.d.putBack(kind, k, cancelled);
      if (put > 0) res.back = (res.back ?? 0) + put;
      this.log.info(`smelter: ${put} of ${k} ${kind} put back into the chests at home`);
    }
    return res;
  }
}
