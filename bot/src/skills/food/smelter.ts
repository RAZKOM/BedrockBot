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
// - Where: smelterSpot (split.ts): near home, nothing of the owner's within OWNER_CLEAR, not in a build.
// - At the end every cooker set down for this smelt is dug and picked up (the drop collected), unless `smelterKeep`
//   keeps them standing as the bot's smelter (used again by the next split); one that still holds something is left.
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { canHarvestCarried } from '../craft/table-spot.ts';
import type { DigResult } from '../dig/digger.ts';
import type { PlacedBlocks } from '../items/placed.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { PlaceOptions, PlaceResult } from '../place/place.ts';
import type { GotoOptions, SkillResult } from '../types.ts';
import { cookerTakes } from './smelt.ts';
import { chooseShares, cookersWords, cookerWeight, shareWords, smelterSpot, SMELTER_KINDS, splitCount, splitKind, SPLIT_MAX, SPLIT_MIN, type SmelterKind, type SplitCooker } from './split.ts';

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
  /** new ones to set down. */
  make?: { kind: SmelterKind; n: number };
  shares: number[];
}

export interface SmelterPickUp {
  picked: number;
  /** kept standing (`smelterKeep`). */
  kept: number;
  /** left standing, with why. */
  left: string[];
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
    const max = Math.min(this.d.cookers(), SPLIT_MAX);
    const names = [...inputs.keys()];
    if (n < SPLIT_MIN || max < 2 || names.length === 0) return undefined;
    const k = splitCount(n, max);
    if (k < 2) return undefined;
    const own = this.ownCookers(names).slice(0, k);
    let make: { kind: SmelterKind; n: number } | undefined;
    const need = k - own.length;
    const slots = this.d.slots();
    if (need > 0 && (this.d.keep() || canHarvestCarried(slots, 'furnace'))) {
      const kind = splitKind(names);
      if (kind !== 'furnace' && this.d.canHave(kind, need)) make = { kind, n: need };
      else {
        let f = need;
        while (f > 0 && !this.d.canHave('furnace', f)) f--;
        if (f > 0) make = { kind: 'furnace', n: f };
      }
    }
    if (make) {
      const spot = smelterSpot((q) => this.d.blockAt(q), this.origin(), make.n, { box: this.d.buildBox(), own: (q) => this.isOwn(q) });
      if (!spot) {
        this.log.info(`smelter: no free spot near ${this.d.home() ? 'home' : 'me'} for ${make.n} ${make.kind.replace(/_/g, ' ')}${make.n === 1 ? '' : 's'}`);
        make = undefined;
      } else if (spot.cells.length < make.n) make = { ...make, n: spot.cells.length };
    }
    // fastest first (on a tie the standing ones first), then as many as the fuel covers a share of each
    const all: { block: string; own: SplitCooker | undefined }[] = [...own.map((c) => ({ block: c.block, own: c })), ...Array.from({ length: make?.n ?? 0 }, () => ({ block: make!.kind, own: undefined }))];
    all.sort((a, b) => cookerWeight(b.block) - cookerWeight(a.block));
    if (all.length < 2) return undefined;
    const { shares, m } = chooseShares(n, all.map((c) => cookerWeight(c.block)), slots, (x) => this.d.needed?.(x) ?? 0);
    if (m < 2) {
      this.log.info(`smelter: the fuel carried covers no split of ${n} items: one furnace`);
      return undefined;
    }
    const used = all.slice(0, m);
    const fresh = used.filter((c) => !c.own).length;
    return { n, kinds: used.map((c) => c.block), own: used.flatMap((c) => (c.own ? [c.own] : [])), ...(make && fresh > 0 ? { make: { kind: make.kind, n: fresh } } : {}), shares };
  }

  /**
   * The plan's cookers ready: its own standing ones, and the new ones crafted (when not carried) and set down round a
   * stand near home. `into` gets each one set down (the job picks them up at the end, also after a pre-emption).
   */
  async setUp(plan: SmelterPlan, into: SplitCooker[], cancelled: () => boolean): Promise<SplitCooker[]> {
    const out = [...plan.own];
    const m = plan.make;
    if (!m) return out;
    if (carriedOf(this.d.slots(), m.kind) < m.n) {
      await this.d.make(m.kind, m.n, cancelled);
      if (cancelled()) return out;
    }
    const have = Math.min(m.n, carriedOf(this.d.slots(), m.kind));
    if (have < m.n) this.log.info(`smelter: ${have} of ${m.n} ${m.kind.replace(/_/g, ' ')}s carried after the craft`);
    if (have <= 0) return out;
    const spot = smelterSpot((q) => this.d.blockAt(q), this.origin(), have, { box: this.d.buildBox(), own: (q) => this.isOwn(q) });
    if (!spot) {
      this.log.info('smelter: no free spot near home any more');
      return out;
    }
    const me = this.d.me();
    if (Math.floor(me.x) !== spot.stand.x || Math.floor(me.z) !== spot.stand.z || Math.abs(Math.floor(me.y + 1e-3) - spot.stand.y) > 0) {
      const far = Math.hypot(spot.stand.x + 0.5 - me.x, spot.stand.z + 0.5 - me.z);
      const w = await this.d.goto({ type: 'block', p: spot.stand }, { timeoutTicks: Math.max(400, Math.ceil(far * 30)) });
      if (cancelled()) return out;
      if (!w.ok) this.log.info(`smelter: the walk to ${fmt(spot.stand)} failed (${w.reason ?? '?'}): setting down from here`);
    }
    for (const c of spot.cells.slice(0, have)) {
      if (cancelled()) return out;
      if (c.cover) {
        const g = await this.d.dig(c.p);
        if (!g.ok || this.d.blockAt(c.p)?.name !== 'air') continue;
      }
      const r = await this.d.place(c.p, { face: 'up', item: m.kind });
      const now = this.d.blockAt(c.p);
      if (!r.ok || !now || bare(now.name) !== m.kind) {
        this.log.info(`smelter: setting the ${m.kind.replace(/_/g, ' ')} down at ${fmt(c.p)}: ${r.ok ? `it is ${now?.name ?? 'unknown'}` : (r.reason ?? 'failed')}`);
        if (r.reason === 'interrupted') return out;
        continue;
      }
      this.d.placed.record(m.kind, c.p);
      const sc = { p: { ...c.p }, block: m.kind };
      this.setDown.set(fmt(c.p), sc);
      into.push(sc);
      out.push(sc);
      this.log.info(`smelter: placed ${m.kind} at ${fmt(c.p)}`);
    }
    return out;
  }

  /**
   * The cookers set down for a split dug and picked up (the drop collected), unless `smelterKeep`; one that `holds`
   * something stays (said), as does one no carried tool picks up.
   */
  async pickUp(list: readonly SplitCooker[], holds: readonly { p: Vec3; what: string }[], cancelled: () => boolean): Promise<SmelterPickUp> {
    const res: SmelterPickUp = { picked: 0, kept: 0, left: [] };
    if (this.d.keep()) {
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
    return res;
  }
}
