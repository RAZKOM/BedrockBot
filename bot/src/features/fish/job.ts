// One fishing: a stand by the water, the rod in the hand, casts until the count or the time is reached, then the raw fish
// cooked. `!fish`, the food chore and mending all run this job; it goes on where it was after a pause.
//
// A catch is what came into the inventory after the reel. A rod is used down to `toolWearLimit` uses left; the one with the
// most Lure is taken first (it bites sooner), then one with Mending: the catches' orbs mend it while it is held.
import type { Logger } from '../../log.ts';
import { plural } from '../../core/style.ts';
import { counted, done, failed, partial, type JobResult } from '../../tasks/process/result.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { fmtPos, FISH_ROD, type CastAim, type CastResult, type FishSpot } from './cast.ts';

const FISH: ReadonlySet<string> = new Set(['cod', 'salmon', 'tropical_fish', 'pufferfish']);
const TREASURE: ReadonlySet<string> = new Set(['enchanted_book', 'bow', 'saddle', 'name_tag', 'nautilus_shell']);
/** A catch is in the inventory within this many ticks of the reel. */
export const CATCH_TICKS = 40;
/** The body this far (blocks) off its stand is walked back before the next cast. */
const STAND_OFF = 1.2;
/** Casts in a row with no bite before the stand is given up, and stands given up before the job is. */
export const FISH_MISSES = 3;
export const FISH_STANDS = 3;
export const ROD_USES = 384;
/** `!fish` with no count, and its bounds (catches, minutes). */
export const FISH_DEFAULT_N = 10;
export const FISH_MAX_N = 256;
export const FISH_MAX_MIN = 120;
/** An end line longer than this (characters) leaves out its lesser parts. */
export const FISH_LINE_MAX = 180;
const ENCH_LURE = 24;
const ENCH_MENDING = 26;

export type CatchKind = 'fish' | 'treasure' | 'junk';

/** What a caught item is (an enchanted rod or bow is treasure). */
export function catchKind(it: Pick<ItemStack, 'name' | 'enchants'>): CatchKind {
  const n = it.name.replace(/^minecraft:/, '');
  if (FISH.has(n)) return 'fish';
  if (TREASURE.has(n) || (n === FISH_ROD && (it.enchants?.length ?? 0) > 0)) return 'treasure';
  return 'junk';
}

/** The uses a rod has left over `limit`. */
export const rodLeft = (s: Pick<ItemStack, 'damage'>, limit: number): number => ROD_USES - (s.damage ?? 0) - limit;

export const rodLure = (s: Pick<ItemStack, 'enchants'>): number => s.enchants?.find((e) => e.id === ENCH_LURE)?.lvl ?? 0;

/** How good a rod is to fish with: Lure, then Mending, then the uses left. */
export const rodRank = (s: Pick<ItemStack, 'damage' | 'enchants'>): number => 10_000 * rodLure(s) + (s.enchants?.some((e) => e.id === ENCH_MENDING) ? 1000 : 0) - (s.damage ?? 0);

/** The slot of the best rod carried with uses over `limit`. */
export function bestRod(slots: readonly (ItemStack | null)[], limit: number): number | undefined {
  let best: { i: number; rank: number } | undefined;
  slots.slice(0, 36).forEach((s, i) => {
    if (s?.name === FISH_ROD && rodLeft(s, limit) > 0 && (!best || rodRank(s) > best.rank)) best = { i, rank: rodRank(s) };
  });
  return best?.i;
}

/** `!fish` arguments: a count of catches (`16`), minutes (`5m`, `5 min`), or nothing. */
export function parseFishArgs(args: readonly string[]): { n: number } | { ms: number } | { error: string } {
  const w = args.join(' ').trim().toLowerCase();
  if (w === '') return { n: FISH_DEFAULT_N };
  const min = /^(\d+)\s*(m|min|mins|minute|minutes)$/.exec(w);
  if (min) {
    const m = Number(min[1]);
    return m >= 1 && m <= FISH_MAX_MIN ? { ms: m * 60_000 } : { error: `minutes 1..${FISH_MAX_MIN}` };
  }
  if (!/^\d+$/.test(w)) return { error: `"${w}" is no count or minutes` };
  const n = Number(w);
  return n >= 1 && n <= FISH_MAX_N ? { n } : { error: `catches 1..${FISH_MAX_N}` };
}

/**
 * Of the stands `cands` the one with the shortest walk by `probe` (its blocks, undefined: no way). Probed nearest first, and
 * no further than one that is nearer in a straight line than the best walk. `none`: the stands with no way to them.
 */
export async function rankStands(cands: readonly FishSpot[], me: Vec3, probe: (stand: Vec3) => Promise<number | undefined>, cancelled: () => boolean): Promise<{ best: FishSpot | undefined; none: Vec3[] }> {
  const line = (p: Vec3): number => Math.hypot(p.x + 0.5 - me.x, p.y - me.y, p.z + 0.5 - me.z);
  let best: (FishSpot & { walk: number }) | undefined;
  const none: Vec3[] = [];
  for (const c of [...cands].sort((a, b) => line(a.stand) - line(b.stand))) {
    if (cancelled() || (best && line(c.stand) >= best.walk)) break;
    const walk = await probe(c.stand);
    if (walk === undefined) none.push({ ...c.stand });
    else if (!best || walk < best.walk) best = { ...c, walk };
  }
  return { best, none };
}

/** What a fishing needs of the bot (fishing.ts). */
export interface FishBody {
  cast(slot: number, aim: CastAim, o: { cancelled: () => boolean; afterReel?: () => Promise<void> }): Promise<CastResult>;
  readonly inventory: { readonly slots: readonly (ItemStack | null)[] };
  /** The nearest place to fish on foot within `within` of `around`, without the stands of `skip`, or why there is none. */
  spot(around: Vec3, within: number, skip: (stand: Vec3) => boolean, cancelled: () => boolean): Promise<FishSpot | string>;
  /** A stand given up: its casts miss the water (`dry`), or no walk reaches it. */
  giveUp(stand: Vec3, why: 'dry' | 'unreached'): void;
  /** Walks to the stand: undefined when there, else why not. */
  walkTo(stand: Vec3): Promise<string | undefined>;
  /** The best rod into a hotbar slot, from the chests at home if none is carried: the slot, or why not. */
  rodInHand(cancelled: () => boolean): Promise<number | string>;
  position(): Vec3;
  waitTicks(n: number): Promise<void>;
  /** Cooks the raw fish carried: what came of it, in words. */
  cook(cancelled: () => boolean): Promise<string | undefined>;
  readonly log?: Logger;
}

export interface FishWant {
  /** Where to look for water, and how far round it (blocks). */
  around: Vec3;
  within: number;
  /** Stop after this many: of anything caught, of fish only, or of bites (whatever became of the catch). */
  n?: number;
  of?: 'catches' | 'fish' | 'bites';
  /** Stop after fishing this long (ms). */
  ms?: number;
  /** Cook the raw fish after. */
  cook?: boolean;
  /** Fish here first. */
  first?: FishSpot;
  /** Told the first stand, before the walk to it. */
  onStart?: (spot: FishSpot) => void;
  /** Why to stop now, asked all the time (mending: a hostile that can reach the bot, nothing left to mend). */
  until?: () => string | undefined;
  /** Waited for before each cast (mending: the hand is free again), and run the tick after a reel. */
  beforeCast?: () => Promise<void>;
  afterReel?: () => Promise<void>;
}

const cellWords = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
const beside = (a: Vec3, b: Vec3): boolean => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.z - b.z) <= 1;
const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;

/** What is carried, by name. */
function carried(slots: readonly (ItemStack | null)[]): Map<string, { n: number; s: ItemStack }> {
  const m = new Map<string, { n: number; s: ItemStack }>();
  for (const s of slots.slice(0, 36)) if (s && s.count > 0) m.set(s.name, { n: (m.get(s.name)?.n ?? 0) + s.count, s: m.get(s.name)?.s ?? s });
  return m;
}

export class FishJob {
  readonly want: FishWant;
  phase: 'fish' | 'cook' | 'done' = 'fish';
  /** Why the fishing ended. */
  why = '';
  spot: FishSpot | undefined;
  readonly stats = {
    casts: 0,
    bites: 0,
    /** Items caught by name, and by kind. */
    caught: {} as Record<string, number>,
    kinds: { fish: 0, treasure: 0, junk: 0 } as Record<CatchKind, number>,
    /** From each cast to its bite, and to the catch in the inventory (ms). */
    biteMs: [] as number[],
    catchMs: [] as number[],
    /** Rod uses got back by Mending. */
    mended: 0,
    /** The stands given up: their casts missed the water, or no walk reached them. */
    dry: [] as Vec3[],
    unreached: [] as { at: Vec3; why: string }[],
  };
  /** Time spent casting, walking and looking for stands, and cooking (ms). */
  readonly spent = { fish: 0, walk: 0, cook: 0 };
  private cooked: string | undefined;
  private first: FishSpot | undefined;
  private said = false;

  constructor(want: FishWant) {
    this.want = want;
    this.first = want.first;
  }

  get fish(): number {
    return this.stats.kinds.fish;
  }

  get catches(): number {
    return this.fish + this.stats.kinds.treasure + this.stats.kinds.junk;
  }

  private count(): number {
    return this.want.of === 'fish' ? this.fish : this.want.of === 'bites' ? this.stats.bites : this.catches;
  }

  private enough(): string | undefined {
    if (this.want.n !== undefined && this.count() >= this.want.n) return 'done';
    if (this.want.ms !== undefined && this.spent.fish >= this.want.ms) return `${Math.round(this.want.ms / 60_000)} min up`;
    return this.want.until?.();
  }

  /** Runs, or goes on, until it is over (true) or cancelled (false). */
  async run(d: FishBody, cancelled: () => boolean): Promise<boolean> {
    if (this.phase === 'fish') {
      const why = await this.casts(d, cancelled);
      if (why === undefined) return false;
      this.why = why;
      this.phase = this.want.cook ? 'cook' : 'done';
    }
    if (this.phase === 'cook') {
      if (['cod', 'salmon'].some((n) => carried(d.inventory.slots).has(n))) {
        this.cooked = await this.timed('cook', () => d.cook(cancelled));
        if (cancelled()) return false;
      }
      this.phase = 'done';
    }
    return true;
  }

  private async timed<T>(what: 'fish' | 'walk' | 'cook', act: () => Promise<T>): Promise<T> {
    const t0 = Date.now();
    try {
      return await act();
    } finally {
      this.spent[what] += Date.now() - t0;
    }
  }

  /** Another stand is taken from here on. */
  private leave(d: FishBody, stand: Vec3, why: 'dry' | 'unreached', words = ''): void {
    if (why === 'dry') this.stats.dry.push({ ...stand });
    else this.stats.unreached.push({ at: { ...stand }, why: words });
    d.giveUp(stand, why);
    d.log?.info(`fish: the stand at ${cellWords(stand)} is given up: ${why === 'dry' ? 'its casts do not reach the water' : `no walk to it (${words})`}`);
    this.spot = undefined;
  }

  /** The next stand: the one named by who asked, then what the water offers without those given up; or why there is none. */
  private async nextSpot(d: FishBody, cancelled: () => boolean): Promise<FishSpot | string> {
    const { dry, unreached } = this.stats;
    const gone = (p: Vec3): boolean => dry.some((q) => beside(p, q)) || unreached.some((u) => same(u.at, p));
    const given = [unreached.length ? `no stand by the water I could walk to (${unreached.map((u) => `${cellWords(u.at)}: ${u.why}`).join('; ')})` : '', dry.length ? this.dryWords() : ''].filter(Boolean).join('; ');
    if (dry.length + unreached.length >= FISH_STANDS) return given;
    const first = this.first;
    this.first = undefined;
    const next = first && !gone(first.stand) ? first : await this.timed('walk', () => d.spot(this.want.around, this.want.within, gone, cancelled));
    return typeof next === 'string' && given ? `${given}; ${next}` : next;
  }

  /** The casts; undefined when cancelled, else why they ended. */
  private async casts(d: FishBody, cancelled: () => boolean): Promise<string | undefined> {
    let misses = 0;
    let useless = 0;
    for (;;) {
      if (cancelled()) return undefined;
      const over = this.enough();
      if (over) return over;
      if (this.spot && misses >= FISH_MISSES) this.leave(d, this.spot.stand, 'dry');
      if (!this.spot) {
        const next = await this.nextSpot(d, cancelled);
        if (cancelled()) return undefined;
        if (typeof next === 'string') return next;
        this.spot = next;
        misses = 0;
        if (!this.said) this.want.onStart?.(next);
        this.said = true;
      }
      const spot = this.spot;
      const me = d.position();
      if (Math.hypot(me.x - (spot.stand.x + 0.5), me.z - (spot.stand.z + 0.5)) > STAND_OFF || Math.abs(me.y - spot.stand.y) >= 1) {
        const no = await this.timed('walk', () => d.walkTo(spot.stand));
        if (cancelled()) return undefined;
        if (no) {
          this.leave(d, spot.stand, 'unreached', no);
          continue;
        }
      }
      await this.want.beforeCast?.();
      const slot = await d.rodInHand(cancelled);
      if (cancelled()) return undefined;
      if (typeof slot === 'string') return slot;
      const c = await this.timed('fish', () => this.castOnce(d, slot, spot, cancelled));
      if (c.bite) misses = useless = 0;
      else if (c.why === 'the rod is gone') {
        if (++useless >= FISH_MISSES) return 'the fishing rod could not be used';
        await d.waitTicks(10);
      } else if (c.why !== 'cancelled' && c.why !== 'the hand left the rod') misses++; // (those say nothing of the stand)
    }
  }

  private async castOnce(d: FishBody, slot: number, spot: FishSpot, cancelled: () => boolean): Promise<CastResult> {
    const s = this.stats;
    const before = carried(d.inventory.slots);
    const gained = (): { name: string; n: number; s: ItemStack }[] =>
      [...carried(d.inventory.slots)].map(([name, a]) => ({ name, n: a.n - (before.get(name)?.n ?? 0), s: a.s })).filter((g) => g.n > 0);
    const uses = d.inventory.slots[slot]?.damage ?? 0;
    const t0 = Date.now();
    let got: ReturnType<typeof gained> = [];
    const c = await d.cast(slot, spot.aim, {
      cancelled: () => cancelled() || this.want.until?.() !== undefined,
      afterReel: async () => {
        await this.want.afterReel?.();
        for (let i = 0; i < CATCH_TICKS && !cancelled(); i++) {
          got = gained();
          if (got.length) return;
          await d.waitTicks(1);
        }
      },
    });
    s.casts++;
    if (!c.bite) {
      if (c.why !== 'cancelled') {
        const where = [c.land ? `it came down at ${fmtPos(c.land)}` : '', c.settle ? `was at ${fmtPos(c.settle)}${c.on ? ` (${c.on})` : ''} after 3 s` : ''].filter(Boolean).join(', ');
        d.log?.info(`fish: ${c.why === 'no bite' ? `no bite in ${Math.round(c.ms / 1000)} s` : c.why} from ${cellWords(spot.stand)} (yaw ${spot.aim.yaw}, pitch ${spot.aim.pitch}, to float at ${cellWords(spot.water)}${where ? `; ${where}` : ''})`);
      }
      return c;
    }
    s.bites++;
    s.biteMs.push(c.ms);
    if (got.length) s.catchMs.push(Date.now() - t0);
    for (const g of got) {
      s.caught[g.name] = (s.caught[g.name] ?? 0) + g.n;
      s.kinds[catchKind(g.s)] += g.n;
    }
    // the reel takes one use: with fewer gone, Mending took the orbs
    const rod = d.inventory.slots[slot];
    if (rod?.name === FISH_ROD) s.mended += Math.max(0, uses + 1 - (rod.damage ?? 0));
    return c;
  }

  /** How it ended. */
  result(): JobResult {
    const n = this.count();
    if (this.want.n !== undefined) return counted(n, this.want.n, this.why, 'catches');
    if (this.why.endsWith('min up')) return done(plural(n, 'catch', 'catches'), { got: n });
    return n > 0 ? partial(this.why, { got: n }) : failed(this.why || 'no catch', { got: 0 });
  }

  /** `4/10 catches (3 cod, 1 bowl)`, `3 of 5 min: 2 catches`. */
  progress(): string {
    const { n, ms = 0 } = this.want;
    const what = this.caughtText();
    const head = n !== undefined ? `${this.count()}/${n} catches` : `${Math.floor(this.spent.fish / 60_000)} of ${Math.round(ms / 60_000)} min: ${plural(this.catches, 'catch', 'catches')}`;
    return `${head}${what ? ` (${what})` : ''}${this.phase === 'cook' ? ', cooking' : ''}`;
  }

  private dryWords(): string {
    const l = this.stats.dry.map(cellWords);
    return `the casts from ${l.length <= 1 ? l[0] : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}`} do not reach the water`;
  }

  /** `3 cod, 1 saddle, 1 bowl`: fish, then treasure, then junk. */
  caughtText(): string {
    const order: CatchKind[] = ['fish', 'treasure', 'junk'];
    const rank = (name: string): number => order.indexOf(catchKind({ name }));
    return Object.entries(this.stats.caught)
      .sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1])
      .map(([k, n]) => `${n} ${k}`)
      .join(', ');
  }

  /**
   * `fish: done: 10 catches in 6.2 min (7 cod, 2 salmon, 1 saddle); of them 1 treasure; a catch every 31 s; the rod got 12
   * uses back by Mending; cooked 9 cod`. Past FISH_LINE_MAX the rate goes first, then the Mending, then the kinds; never the
   * catches or what became of the raw fish.
   */
  endLine(): string {
    const s = this.stats;
    if (s.casts + s.dry.length + s.unreached.length === 0) return `fish: ${this.why || 'stopped'}`;
    const span = (ms: number): string => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 60_000).toFixed(1)} min`);
    const what = this.caughtText();
    const kinds = (['treasure', 'junk'] as const).filter((k) => s.kinds[k] > 0).map((k) => `${s.kinds[k]} ${k}`);
    const every = s.catchMs.reduce((a, b) => a + b, 0) / s.catchMs.length / 1000;
    // [text, when it is left out: 0 never]
    let parts: [string, number][] = [[`${plural(this.catches, 'catch', 'catches')} in ${span(this.spent.fish + this.spent.walk + this.spent.cook)}${what ? ` (${what})` : ''}`, 0]];
    if (kinds.length) parts.push([`of them ${kinds.join(', ')}`, 3]);
    if (s.catchMs.length) parts.push([`a catch every ${Math.round(every)} s`, 1]);
    if (s.mended > 0) parts.push([`the rod got ${plural(s.mended, 'use')} back by Mending`, 2]);
    if (this.cooked) parts.push([`${this.cooked}${this.spent.cook >= 1000 ? ` (${Math.round(this.spent.cook / 1000)} s of it)` : ''}`, 0]);
    const line = (): string => `fish: ${this.why || 'stopped'}: ${parts.map(([t]) => t).join('; ')}`;
    for (let drop = 1; drop <= 3 && line().length > FISH_LINE_MAX; drop++) parts = parts.filter(([, d]) => d !== drop);
    return line();
  }
}
