// Track SM2: a smelt split across the bot's own cookers (docs/build.md "A split smelt (Track SM2)", docs/dev/food.md "A split
// smelt"). One furnace smelts an item in 10 s (200 ticks), so `!smelt iron 64` stood more than 10 minutes by it; a
// smelt of more than 8 items now goes into up to 4 cookers the bot set down itself, each with its share and the fuel
// for it, and the bot collects each output as it is ready. The player opens one container at a time, so the cookers are
// filled one after another (a few seconds each: open, fuel, input, close) and smelt side by side.
//
// Pure here: which cooker a split uses (`splitKind`), how many (`splitCount`), the shares (`chooseShares`: weighted by
// each cooker's speed, fuel enough for every share or fewer cookers), which input goes where (`assignInputs`), where the
// cookers stand (`smelterSpot`: the nearest stand by walk from home whose cookers close no way, never by the owner's
// containers, machines or cookers, never in a build; Track RF37), and
// the run itself (`SplitSmelt`: fill, wait, collect, fill again) over the cooker's own `cook` (cook.ts `only`, `leave`,
// `emptyFuel`). Crafting, setting down and picking up are skills/food/smelter.ts.
import { silentLogger, type Logger } from '../../log.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { maxStackOf } from '../container/chest.ts';
import { tableSpots } from '../craft/table-spot.ts';
import { isInteractive } from '../place/place.ts';
import { isBuiltBlock } from '../terrain/classify.ts';
import { cookTicksOf, planFuel, type CookOptions, type CookReason, type CookResult } from './cook.ts';
import { cookerTakes } from './smelt.ts';
import { cookerBlock, reaches, WalkFlood, type FloodNode } from './walk-flood.ts';

/** A smelt of at least this many items is split (8 or fewer: one furnace, as before). */
export const SPLIT_MIN = 9;
/** At most this many cookers in a split (the `smeltCookers` setting's top). */
export const SPLIT_MAX = 4;
/** Items one coal smelts: a split gives each cooker at least this many (64 items: 4 cookers of 16). */
export const SHARE_ITEMS = 8;
/**
 * Track RF37: the cookers stand at most this many steps' walk from home (of the bot without one): a step a cell, up or
 * down a block counted as one (walk-flood.ts).
 */
export const SMELTER_WALK = 48;
/** Track RF37: a stand's cells are checked for the way out at most this many times in one look (the work's bound). */
export const SPOT_CHECKS = 64;
/** Track RF37: the stand reaches a cooker of the run when the eye is within this of the cooker's centre. */
export const COOKER_REACH = 4.5;
/** Track RF37: every cell the stand walks to within this many steps stays walked to with its cookers set down. */
export const SPOT_LOCAL = 8;
/**
 * No container, machine part or cooker that is not the bot's within this many blocks of a cooker's cell, on every axis
 * (Chebyshev: a 5 x 5 x 5 cube round the cell). Track RF39: it was 2 across but 1 up or down, so on the Realm a blast
 * furnace stood at 315 64 -59 with a barrel 2 off in x and y and 1 in z (317 66 -58, in the house wall).
 */
export const OWNER_CLEAR = 2;
/** The cooker kinds a split sets down, fastest first. */
export const SMELTER_KINDS = ['blast_furnace', 'smoker', 'furnace'] as const;
export type SmelterKind = (typeof SMELTER_KINDS)[number];

const bare = (n: string): string => n.replace(/^minecraft:/, '').replace(/^lit_/, '');

/** The fastest cooker kind that takes every input (raw metal and ore: a blast furnace; food: a smoker; else a furnace). */
export function splitKind(names: readonly string[]): SmelterKind {
  for (const k of SMELTER_KINDS) if (names.length > 0 && names.every((n) => cookerTakes(k, n))) return k;
  return 'furnace';
}

/** Cookers for a smelt of `n` items: one for 8 or fewer, else one per 8 items, at most `max`. */
export function splitCount(n: number, max: number): number {
  if (n < SPLIT_MIN) return 1;
  return Math.max(1, Math.min(max, SPLIT_MAX, Math.ceil(n / SHARE_ITEMS)));
}

/** A cooker's weight in a split: items an item-time of a furnace (a furnace 1, a blast furnace or smoker 2). */
export function cookerWeight(block: string): number {
  return 200 / cookTicksOf(bare(block));
}

/** `n` items in shares as the weights (largest remainder; earlier weights first on a tie). */
export function sharesOf(n: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || weights.length === 0) return [];
  const raw = weights.map((w) => (n * w) / sum);
  const out = raw.map((x) => Math.floor(x));
  let left = n - out.reduce((a, b) => a + b, 0);
  const order = raw.map((x, i) => ({ i, f: x - Math.floor(x) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) out[order[k]!.i]!++;
  return out;
}

/** The shares in whole coals (SHARE_ITEMS): the fuel of a share is not split across two cookers; the largest gives back the excess. */
export function alignedShares(n: number, weights: readonly number[]): number[] {
  const units = sharesOf(Math.ceil(n / SHARE_ITEMS), weights).map((u) => u * SHARE_ITEMS);
  let excess = units.reduce((a, b) => a + b, 0) - n;
  while (excess > 0) {
    const i = units.indexOf(Math.max(...units));
    const cut = Math.min(excess, units[i]!);
    units[i]! -= cut;
    excess -= cut;
  }
  return units;
}

/**
 * Does the carried fuel cover every share, each cooker fuelled as the cooker fuels it (planFuel on what the shares before
 * it left)? `uses`: the fuel each share takes, by name.
 */
export function fuelFor(shares: readonly number[], slots: readonly (ItemStack | null | undefined)[], needed?: (name: string) => number): { ok: boolean; uses: Record<string, number>[] } {
  const pool = slots.slice(0, 36).map((s) => (s ? { ...s } : null));
  const uses: Record<string, number>[] = [];
  for (const n of shares) {
    if (n <= 0) {
      uses.push({});
      continue;
    }
    const f = planFuel(n, pool, null, needed);
    if (!f || f.covers < n) return { ok: false, uses };
    for (const m of f.moves) {
      const s = pool[m.slot]!;
      pool[m.slot] = s.count > m.count ? { ...s, count: s.count - m.count } : null;
    }
    uses.push({ [f.name]: f.count });
  }
  return { ok: true, uses };
}

/**
 * The shares of a split over cookers of these weights (fastest first): the most cookers whose shares the carried fuel
 * covers, weighted by speed first, then in whole coals (a coal smelts 8 items: 40 items in 4 cookers of 10 take 8 coal, in
 * 16, 8, 8 and 8 five). `m`: the cookers used (the first m); 1 when no split fits the fuel.
 */
export function chooseShares(n: number, weights: readonly number[], slots: readonly (ItemStack | null | undefined)[], needed?: (name: string) => number): { shares: number[]; m: number } {
  for (let m = Math.min(weights.length, splitCount(n, SPLIT_MAX)); m >= 2; m--) {
    const w = weights.slice(0, m);
    for (const shares of [sharesOf(n, w), alignedShares(n, w)]) {
      if (shares.some((s) => s <= 0)) continue;
      if (fuelFor(shares, slots, needed).ok) return { shares, m };
    }
  }
  return { shares: [n], m: 1 };
}

/** One input slot's worth for a cooker: `count` of `name` (at most a stack). */
export interface Portion {
  name: string;
  count: number;
}

/** The inputs (in their order) dealt into the shares: each cooker's portions, one kind each, at most a stack each. */
export function assignInputs(inputs: readonly (readonly [string, number])[], shares: readonly number[]): Portion[][] {
  const left = inputs.map(([name, count]) => ({ name, count }));
  return shares.map((share) => {
    const out: Portion[] = [];
    let want = share;
    while (want > 0) {
      const src = left.find((x) => x.count > 0);
      if (!src) break;
      const n = Math.min(want, src.count, maxStackOf(src.name));
      out.push({ name: src.name, count: n });
      src.count -= n;
      want -= n;
    }
    return out;
  });
}

/** `16 each`, or the shares listed (`26, 13, 13, 12`). */
export function shareWords(shares: readonly number[]): string {
  return shares.every((s) => s === shares[0]) ? `${shares[0]} each` : shares.join(', ');
}

const KIND_PLURAL: Readonly<Record<string, string>> = { furnace: 'furnaces', smoker: 'smokers', blast_furnace: 'blast furnaces' };

/** `4 of my own furnaces`, `3 of my own cookers (2 blast furnaces, 1 furnace)`. */
export function cookersWords(blocks: readonly string[]): string {
  const by = new Map<string, number>();
  for (const b of blocks) by.set(bare(b), (by.get(bare(b)) ?? 0) + 1);
  const one = (k: string, n: number): string => (n === 1 ? k.replace(/_/g, ' ') : (KIND_PLURAL[k] ?? `${k}s`));
  if (by.size === 1) {
    const [k, n] = [...by][0]!;
    return `${n} of my own ${one(k, 2)}`;
  }
  return `${blocks.length} of my own cookers (${[...by].map(([k, n]) => `${n} ${one(k, n)}`).join(', ')})`;
}

/** Parts of a machine or a store: a cooker of the bot's is set down nowhere near one (OWNER_CLEAR). */
const MACHINE = /hopper|redstone|repeater|comparator|observer|piston|dispenser|dropper|rail$|_rail|lever|_button|pressure_plate|daylight_detector|^target$|tripwire|crafter|sculk_sensor|lectern|note_block|jukebox/;

/** A block of the owner's that a cooker of the bot's keeps OWNER_CLEAR from: a container, a cooker, a machine part. */
export function ownerThing(name: string): boolean {
  const n = bare(name);
  return MACHINE.test(n) || isInteractive(n) || n.endsWith('shulker_box') || n.endsWith('chest') || n === 'barrel' || n === 'beacon' || n === 'brewing_stand' || n === 'cauldron' || n === 'composter';
}

export interface SpotOptions {
  /** a build's box (a cell in it, or within OWNER_CLEAR of it, is no cooker's). */
  box?: { min: Vec3; max: Vec3 } | undefined;
  /** the bot's own cookers (they are no owner's things). */
  own?: (p: Vec3) => boolean;
  /** Track RF37: stands within this many steps' walk of the origin (default SMELTER_WALK). */
  walk?: number;
  /** Track RF37: the run's standing cookers: the stand walks to within reach of each with the new ones set down. */
  others?: readonly Vec3[];
}

/**
 * Track RF37: nothing of the owner's (a container, the ender chest too, a cooker, a machine part; `own` aside) within
 * OWNER_CLEAR of `p` on every axis (Track RF39: up and down too; before, one up or down only).
 */
export function ownerClear(blockAt: (p: Vec3) => BlockInfo | undefined, p: Vec3, own?: (p: Vec3) => boolean): boolean {
  for (let dx = -OWNER_CLEAR; dx <= OWNER_CLEAR; dx++)
    for (let dz = -OWNER_CLEAR; dz <= OWNER_CLEAR; dz++)
      for (let dy = -OWNER_CLEAR; dy <= OWNER_CLEAR; dy++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const q = { x: p.x + dx, y: p.y + dy, z: p.z + dz };
        const n = blockAt(q)?.name;
        if (n && n !== 'air' && ownerThing(n) && !own?.(q)) return false;
      }
  return true;
}

/** A cell the bot's cookers stand on: nothing of the owner's within OWNER_CLEAR, no built block beside or over it, not in a build. */
export function smelterCellOk(blockAt: (p: Vec3) => BlockInfo | undefined, p: Vec3, o: SpotOptions = {}): boolean {
  const b = o.box;
  if (b && p.x >= b.min.x - OWNER_CLEAR && p.x <= b.max.x + OWNER_CLEAR && p.y >= b.min.y - OWNER_CLEAR && p.y <= b.max.y + OWNER_CLEAR && p.z >= b.min.z - OWNER_CLEAR && p.z <= b.max.z + OWNER_CLEAR) return false;
  for (let dx = -OWNER_CLEAR; dx <= OWNER_CLEAR; dx++)
    for (let dz = -OWNER_CLEAR; dz <= OWNER_CLEAR; dz++)
      for (let dy = -OWNER_CLEAR; dy <= OWNER_CLEAR; dy++) {
        if (dx === 0 && dy === 0 && dz === 0) continue;
        const q = { x: p.x + dx, y: p.y + dy, z: p.z + dz };
        const n = blockAt(q)?.name;
        if (!n || n === 'air') continue;
        if (ownerThing(n) && !o.own?.(q)) return false;
        // a built block beside it (its walls), at its height or the one over it
        if (dy >= 0 && dy <= 1 && Math.abs(dx) <= 1 && Math.abs(dz) <= 1 && isBuiltBlock(n)) return false;
      }
  // under a built roof: inside a building
  for (let dy = 1; dy <= 4; dy++) {
    const n = blockAt({ x: p.x, y: p.y + dy, z: p.z })?.name;
    if (n && isBuiltBlock(n)) return false;
  }
  return true;
}

/** Ring cells round a stand a cooker may take, the bot never walled in: the diagonals and the cells two off, not the four beside the feet. */
const AROUND = new Set(['1,1', '1,-1', '-1,1', '-1,-1', '2,0', '-2,0', '0,2', '0,-2']);

/** Where the cookers stand: the stand and its cells, the stand's walk from the origin (steps). */
export interface SmelterSpot {
  stand: Vec3;
  cells: { p: Vec3; cover?: string }[];
  walk: number;
}

/**
 * Track RF37: where `k` cookers of the bot's go near `origin` (home). The stands are taken in the order of their walk
 * from the origin (walk-flood.ts: the navigator's stand rules, within `o.walk`, SMELTER_WALK steps), each with the ring
 * cells round it (the crafting table's cell rule, skills/craft/table-spot.ts: a free or cleared cell, a natural full top
 * under it; never one of the four cells beside the feet) that `smelterCellOk` allows. A cell is taken only when, with it
 * and the cells taken before set down, the stand still walks to every cell it walked to within SPOT_LOCAL steps before
 * (no way round it is cut), back to the origin, and to within reach of each of `o.others` (the run's standing
 * cookers): the cookers never shut the bot in, nor cut a way off. The stand nearest by walk with all `k`;
 * else the one with the most (at least 2; 1 for one). Undefined: none within the bound.
 */
export function smelterSpot(blockAt: (p: Vec3) => BlockInfo | undefined, origin: Vec3, k: number, o: SpotOptions = {}): SmelterSpot | undefined {
  const flood = new WalkFlood(blockAt);
  const start = flood.startOf(origin);
  if (!start || k <= 0) return undefined;
  const max = o.walk ?? SMELTER_WALK;
  const need = Math.min(k, 2);
  const others = o.others ?? [];
  const okCell = new Map<string, boolean>();
  const cellOk = (p: Vec3): boolean => {
    const key = `${p.x},${p.y},${p.z}`;
    let v = okCell.get(key);
    if (v === undefined) okCell.set(key, (v = smelterCellOk(blockAt, p, o)));
    return v;
  };
  const isStart = (n: FloodNode): boolean => n.x === start.x && n.y === start.y && n.z === start.z;
  const keyOf = (n: Vec3): string => `${n.x},${n.y},${n.z}`;
  /**
   * with the cookers laid down (`laid`), the stand still walks to every cell it walked to within SPOT_LOCAL steps
   * without them (the cookers' own cells aside: no way round it is cut), back to the origin, and to within reach of
   * every other cooker of the run.
   */
  const wayOut = (s: FloodNode, near: ReadonlySet<string>, laid: readonly Vec3[]): boolean => {
    const after = new Set<string>();
    for (const n of flood.walk({ ...s, d: 0 }, SPOT_LOCAL)) after.add(keyOf(n));
    const cut = new Set(laid.map(keyOf));
    for (const k of near) if (!after.has(k) && !cut.has(k)) return false;
    const left = others.filter((p) => !reaches(s, p, COOKER_REACH));
    let home = isStart(s);
    if (home && left.length === 0) return true;
    for (const n of flood.walk({ ...s, d: 0 }, Math.max(2 * s.d + 16, max))) {
      if (isStart(n)) home = true;
      for (let i = left.length - 1; i >= 0; i--) if (reaches(n, left[i]!, COOKER_REACH)) left.splice(i, 1);
      if (home && left.length === 0) return true;
    }
    return false;
  };
  let best: SmelterSpot | undefined;
  let checks = 0;
  for (const s of flood.walk(start, max)) {
    const cells = tableSpots(blockAt, { x: s.x + 0.5, y: s.y, z: s.z + 0.5 }, isBuiltBlock).filter((t) => !t.dig && AROUND.has(`${t.p.x - s.x},${t.p.z - s.z}`) && cellOk(t.p));
    if (cells.length < need || (best && cells.length <= best.cells.length)) continue;
    // the cells the stand walks to near it before any cooker is laid down
    const near = new Set<string>();
    for (const n of flood.walk({ ...s, d: 0 }, SPOT_LOCAL)) near.add(keyOf(n));
    const chosen: { p: Vec3; cover?: string }[] = [];
    for (const t of cells) {
      if (chosen.length >= k || checks >= SPOT_CHECKS) break;
      flood.set(t.p, cookerBlock());
      checks++;
      if (wayOut(s, near, [...chosen.map((c) => c.p), t.p])) chosen.push(t.cover ? { p: t.p, cover: t.cover } : { p: t.p });
      else flood.set(t.p, undefined);
    }
    for (const c of chosen) flood.set(c.p, undefined);
    const spot: SmelterSpot = { stand: { x: s.x, y: s.y, z: s.z }, cells: chosen, walk: s.d };
    if (chosen.length >= k) return spot;
    if (chosen.length >= need && (!best || chosen.length > best.cells.length)) best = spot;
    if (checks >= SPOT_CHECKS) break;
  }
  return best;
}

// ---- the run ---------------------------------------------------------------------------------------

/** A cooker of a split: where, what block. */
export interface SplitCooker {
  p: Vec3;
  block: string;
}

export interface SplitDeps {
  /** the cooker's run (cook.ts Cooker.cook). */
  cook(o: CookOptions, cancelled: () => boolean): Promise<CookResult>;
  slots(): readonly (ItemStack | null)[];
  /** ms (Date.now). */
  now(): number;
  log?: Logger;
}

interface CookerState {
  c: SplitCooker;
  queue: Portion[];
  /** filled and not collected yet. */
  filled: boolean;
  /** ms when its input is all smelted (the fill's ready ticks). */
  readyAt: number;
  /** out of the run (did not open, not reachable, no fuel...): why. */
  out?: string;
  /** the last collect left items in it (`leftIn`): never picked up. */
  holds?: string;
  /** Track RF37: items this cooker smelted (taken out of it). */
  smelted: number;
}

const countOf = (slots: readonly (ItemStack | null)[], name: string): number => slots.slice(0, 36).reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);

/**
 * The run of a split: every cooker that has a portion waiting and is empty is filled (fuel for the portion, then the
 * portion: cook.ts `leave`), then the one ready first is collected (the cooker waits out what is left in it and takes the
 * output; the last collect takes the fuel back), filled again when its share is not done, until every share is smelted.
 * A cooker that cannot be used hands its share on to the others. Resumable: a pre-emption leaves its state, and the next
 * `run` collects what is in the cookers first.
 */
export class SplitSmelt {
  readonly cookers: CookerState[];
  readonly cooked: Record<string, number> = {};
  readonly fuel: Record<string, number> = {};
  /** items put into the cookers. */
  put = 0;
  /** ms the run took (over resumes). */
  ms = 0;
  /** the first reason a cooker's work ended short (`done` when none did). */
  reason: CookReason | 'done' = 'done';
  phase = 'idle';

  constructor(cookers: readonly SplitCooker[], portions: readonly Portion[][]) {
    this.cookers = cookers.map((c, i) => ({ c, queue: (portions[i] ?? []).map((p) => ({ ...p })), filled: false, readyAt: 0, smelted: 0 }));
  }

  /** Track RF37: the cookers that smelted something (the end line counts these, not the ones out of the run first). */
  smelters(): SplitCooker[] {
    return this.cookers.filter((s) => s.smelted > 0).map((s) => s.c);
  }

  /** Track RF37: the cookers out of the run that smelted nothing, with why (`the furnace at x y z (unreachable)`). */
  dropped(): string[] {
    return this.cookers.filter((s) => s.out && s.smelted === 0).map((s) => `the ${bare(s.c.block).replace(/_/g, ' ')} at ${s.c.p.x} ${s.c.p.y} ${s.c.p.z} (${s.out})`);
  }

  /** a cooker this run filled and has not collected (a mend or a resume goes there). */
  held(): Vec3 | undefined {
    return this.cookers.find((s) => s.filled)?.c.p;
  }

  /** the cookers that still hold something (never picked up): where and what. */
  holding(): { p: Vec3; what: string }[] {
    return this.cookers.filter((s) => s.filled || s.holds).map((s) => ({ p: s.c.p, what: s.holds ?? 'its input' }));
  }

  private add(r: CookResult, s?: CookerState): void {
    for (const [k, v] of Object.entries(r.cooked)) {
      this.cooked[k] = (this.cooked[k] ?? 0) + v;
      if (s) s.smelted += v;
    }
    for (const [k, v] of Object.entries(r.fuel)) this.fuel[k] = (this.fuel[k] ?? 0) + v;
    for (const [k, v] of Object.entries(r.fuelBack ?? {})) {
      const left = (this.fuel[k] ?? 0) - v;
      if (left > 0) this.fuel[k] = left;
      else delete this.fuel[k];
    }
  }

  /** a cooker out of the run: its share goes to the others still in it (the least loaded first). */
  private drop(s: CookerState, why: string, log: Logger): void {
    s.out = why;
    const rest = this.cookers.filter((x) => !x.out);
    log.info(`smelter: the ${bare(s.c.block)} at ${s.c.p.x} ${s.c.p.y} ${s.c.p.z} is out of the run (${why})${s.queue.length && rest.length ? ': its share goes to the others' : ''}`);
    for (const p of s.queue) {
      const to = rest.sort((a, b) => a.queue.reduce((x, q) => x + q.count, 0) - b.queue.reduce((x, q) => x + q.count, 0))[0];
      if (to) to.queue.push(p);
    }
    s.queue = [];
  }

  /** Fill, wait, collect until done; `done`, `interrupted`, or the first cooker reason that ended work short. */
  async run(d: SplitDeps, cancelled: () => boolean): Promise<CookReason | 'done'> {
    const log = d.log ?? silentLogger;
    const t0 = d.now();
    try {
      return await this.loop(d, cancelled, log);
    } finally {
      this.ms += d.now() - t0;
      this.phase = 'idle';
    }
  }

  private async loop(d: SplitDeps, cancelled: () => boolean, log: Logger): Promise<CookReason | 'done'> {
    const any = (slots: readonly (ItemStack | null)[]): Map<string, number> => {
      const names = new Set(this.cookers.flatMap((s) => s.queue.map((q) => q.name)));
      const m = new Map<string, number>();
      for (const n of names) {
        const c = countOf(slots, n);
        if (c > 0) m.set(n, c);
      }
      return m;
    };
    for (;;) {
      if (cancelled()) return 'interrupted';
      // fill each empty cooker that has a portion waiting
      for (const s of this.cookers) {
        while (!s.out && !s.filled && s.queue.length > 0) {
          if (cancelled()) return 'interrupted';
          const q = s.queue[0]!;
          const n = Math.min(q.count, countOf(d.slots(), q.name), maxStackOf(q.name));
          if (n <= 0) {
            s.queue.shift(); // (no longer carried: a death, a throw)
            continue;
          }
          this.phase = `filling the ${bare(s.c.block)} at ${s.c.p.x} ${s.c.p.y} ${s.c.p.z} with ${n} ${q.name}`;
          const r = await d.cook({ only: s.c.p, leave: true, limit: n, inputs: (slots) => new Map([[q.name, countOf(slots, q.name)]]) }, cancelled);
          this.add(r, s);
          const put = r.put ?? 0;
          this.put += put;
          q.count -= put;
          if (q.count <= 0) s.queue.shift();
          if (put > 0) {
            s.filled = true;
            s.readyAt = d.now() + (r.readyTicks ?? put * cookTicksOf(bare(s.c.block))) * 50;
          }
          if (r.reason === 'interrupted' || cancelled()) return 'interrupted';
          if (r.reason !== 'left') {
            if (this.reason === 'done' && r.reason === 'no_fuel') this.reason = 'no_fuel';
            this.drop(s, r.reason.replace(/_/g, ' '), log);
            if (r.reason === 'no_fuel') for (const x of this.cookers) x.queue = []; // (the fuel is out for every share)
          }
        }
      }
      const waiting = this.cookers.filter((s) => s.filled && !s.out);
      if (waiting.length === 0) return this.reason;
      const s = waiting.sort((a, b) => a.readyAt - b.readyAt)[0]!;
      this.phase = `collecting the ${bare(s.c.block)} at ${s.c.p.x} ${s.c.p.y} ${s.c.p.z}`;
      const last = s.queue.length === 0;
      const r = await d.cook({ at: s.c.p, only: s.c.p, limit: 0, inputs: any, ...(last ? { emptyFuel: true } : {}) }, cancelled);
      this.add(r, s);
      if (r.reason === 'interrupted' || cancelled()) return 'interrupted';
      s.filled = false;
      const l = r.leftIn;
      if (l && (l.input || l.output)) s.holds = [l.input ? `${l.input.count} ${l.input.name}` : undefined, l.output ? `${l.output.count} ${l.output.name}` : undefined].filter(Boolean).join(', ');
      else if (r.reason !== 'done' && r.reason !== 'no_fuel') s.holds = 'what went in'; // (not opened: as it was)
      else delete s.holds;
      if (r.reason !== 'done') {
        if (this.reason === 'done') this.reason = r.reason;
        this.drop(s, r.reason.replace(/_/g, ' '), log);
        if (r.reason === 'no_fuel') for (const x of this.cookers) x.queue = [];
      }
    }
  }
}
