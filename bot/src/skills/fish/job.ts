// Track FD1, docs/food.md "Fishing": `!fish [n | minutes]`, and the food chore's fishing when nothing is near to hunt.
// One job: a place to fish (fisher.ts findFishSpot: dry ground by open water), a rod in the hand, casts until n catches
// or the time is up, the catch counted as it comes. The wire of a cast is fisher.ts's (measured on BDS 1.26.60):
//
//   cast   the rod's use (inventory_transaction item_use click_air): the server throws a `fishing_hook` entity
//   bite   entity_event `fish_hook_hook` on that hook (the server's own word for the bite: no reading of the bobber's
//          motion or of a sound is needed; `fish_hook_bubble`, `fish_hook_tease` and `fish_hook_position` come before it)
//   reel   the same use again at once: the catch flies to the body (an item entity, picked up about a second later),
//          its orbs spawn, the rod takes one use
//
// The catch is what came into the inventory after the reel (CATCH_TICKS at most). Its kinds follow the game's
// fishing loot: fish (cod, salmon, tropical fish, pufferfish), treasure (an enchanted book, a bow, a saddle, a name
// tag, a nautilus shell, an enchanted rod) and junk (the rest: a bowl, leather, a stick, string, a bottle ...).
//
// The rod's wear: a rod is used down to `toolWearLimit` uses left and no further (the survival kit's rule); a rod with
// Mending is held when the catch's orbs come, so they mend it (2 uses a point; a catch pays 1 to 6 points for 1 use):
// the job counts the uses it got back. The rod with Lure first (it bites sooner), then Mending, then the least worn.
import { silentLogger, type Logger } from '../../log.ts';
import { plural } from '../../chat/style.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { fmtPos, FISH_ROD, type CastAim, type CastResult, type FishSpot } from './fisher.ts';

/** The fish a catch can be (raw; cod and salmon cook). */
export const CATCH_FISH: ReadonlySet<string> = new Set(['cod', 'salmon', 'tropical_fish', 'pufferfish']);
/** The treasure a catch can be (an enchanted rod or bow too). */
export const CATCH_TREASURE: ReadonlySet<string> = new Set(['enchanted_book', 'bow', 'saddle', 'name_tag', 'nautilus_shell']);
/** A catch is in the inventory within this many ticks of the reel (it flies about a second). */
export const CATCH_TICKS = 40;
/** The body this far (blocks) off its bank cell is walked back before the next cast. */
export const FISH_STAND_OFF = 1.2;
/** Casts in a row with no catch (no hook, no bite, on dry ground) before the place is given up. */
export const FISH_MISSES = 3;
/**
 * Track RF27: a job tries this many stands at most: a stand whose casts did not reach the water is left for the next
 * stand or bank of the same water (not one beside it), before the job gives up.
 */
export const FISH_STANDS = 3;
/** Fishing rods: uses when new. */
export const ROD_USES = 384;
/** Default catches of `!fish` and its bounds (catches, minutes). */
export const FISH_DEFAULT_N = 10;
export const FISH_MAX_N = 256;
export const FISH_MAX_MIN = 120;
/** Track RF28: an end line is at most about this long (characters): parts of less weight are left out past it. */
export const FISH_LINE_MAX = 180;
const ENCH_LURE = 24;
const ENCH_MENDING = 26;

export type CatchKind = 'fish' | 'treasure' | 'junk';

/** What a caught item is: fish, treasure (an enchanted rod or bow too) or junk. */
export function catchKind(it: Pick<ItemStack, 'name' | 'enchants'>): CatchKind {
  const n = it.name.replace(/^minecraft:/, '');
  if (CATCH_FISH.has(n)) return 'fish';
  if (CATCH_TREASURE.has(n)) return 'treasure';
  if ((n === FISH_ROD || n === 'bow') && (it.enchants?.length ?? 0) > 0) return 'treasure';
  return 'junk';
}

/** The uses a rod has left over `limit` (none: under it). */
export function rodLeft(s: Pick<ItemStack, 'damage'>, limit: number): number {
  return ROD_USES - (s.damage ?? 0) - limit;
}

/** The rod to fish with: carried, over `limit` uses left; the most Lure, then Mending, then the most uses (its slot). */
export function bestRod(slots: readonly (ItemStack | null)[], limit: number): number | undefined {
  let best: { i: number; rank: number } | undefined;
  slots.slice(0, 36).forEach((s, i) => {
    if (s?.name !== FISH_ROD || rodLeft(s, limit) <= 0) return;
    const lure = s.enchants?.find((e) => e.id === ENCH_LURE)?.lvl ?? 0;
    const mending = s.enchants?.some((e) => e.id === ENCH_MENDING) ? 1 : 0;
    const rank = 10_000 * lure + 1000 * mending - (s.damage ?? 0);
    if (!best || rank > best.rank) best = { i, rank };
  });
  return best?.i;
}

/** `!fish` arguments: a count of catches (`!fish 16`), minutes (`!fish 5m`, `!fish 5 min`), or nothing (FISH_DEFAULT_N). */
export function parseFishArgs(args: readonly string[]): { n?: number; minutes?: number } | { error: string } {
  const w = args.map((a) => a.toLowerCase()).join(' ').trim();
  if (w === '') return { n: FISH_DEFAULT_N };
  const min = /^(\d+)\s*(m|min|mins|minute|minutes)$/.exec(w);
  if (min) {
    const m = Number(min[1]);
    return m >= 1 && m <= FISH_MAX_MIN ? { minutes: m } : { error: `minutes 1..${FISH_MAX_MIN}` };
  }
  if (/^\d+$/.test(w)) {
    const n = Number(w);
    return n >= 1 && n <= FISH_MAX_N ? { n } : { error: `catches 1..${FISH_MAX_N}` };
  }
  return { error: `"${w}" is no count or minutes` };
}

/** One cast to the reel (fisher.ts Fisher.cast; `aim`: the spot's look, or a cell to look at). */
export type CastFn = (slot: number, aim: Vec3 | CastAim, o: { cancelled: () => boolean; afterReel?: () => Promise<void> }) => Promise<CastResult>;

/** Track RF62: candidate stands a job's choice probes by a walk plan at most (nearest first). */
export const FISH_PROBE_STANDS = 8;

/**
 * Track RF62 (Realm check 58): of the places to fish `cands` (fisher.ts findFishSpots), the one with the shortest walk from
 * `me` by `probe` (a bounded plan with no digging: its blocks, undefined when no such way is found). The candidates are
 * probed nearest first and the look stops once none left can be nearer by walk than the best (a walk is never shorter
 * than the straight line). `none`: the stands probed with no way to them. On the Realm the nearest stand was the bush on a
 * planter inside the owner's open trapdoors, 14 from the water: 33 s of searches, then the job ended.
 */
export async function rankStands(cands: readonly FishSpot[], me: Vec3, probe: (stand: Vec3) => Promise<number | undefined>, cancelled: () => boolean = () => false): Promise<{ best: FishSpot | undefined; none: Vec3[] }> {
  const line = (p: Vec3): number => Math.hypot(p.x + 0.5 - me.x, p.y - me.y, p.z + 0.5 - me.z);
  const order = [...cands].sort((a, b) => line(a.stand) - line(b.stand));
  let best: FishSpot | undefined;
  const none: Vec3[] = [];
  for (const c of order) {
    if (cancelled()) break;
    if (best && line(c.stand) >= (best.walk ?? 0)) break;
    const w = await probe(c.stand);
    if (w === undefined) {
      none.push({ ...c.stand });
      continue;
    }
    if (!best || w < (best.walk ?? Infinity)) best = { ...c, walk: w };
  }
  return { best, none };
}

export interface FishJobDeps {
  cast: CastFn;
  inventory: { readonly slots: readonly (ItemStack | null)[] };
  /**
   * A place to fish near where the job started (none: why); `skip`: stands not to offer (Track RF27: those whose casts
   * missed; Track RF62: those no walk reached). Track RF62: may be a promise (the stands ranked by a bounded walk plan).
   */
  spot(skip?: (stand: Vec3) => boolean): FishSpot | string | Promise<FishSpot | string>;
  /** Track RF27: a stand whose casts did not reach the water (kept out of the next jobs' choice for a while). */
  dry?(stand: Vec3): void;
  /** Track RF62: a stand no walk reached (kept out of the choice for the session). */
  unreached?(stand: Vec3): void;
  /** Walk to the bank cell: undefined when there, else why not. */
  walkTo(stand: Vec3): Promise<string | undefined>;
  /** The rod `bestRod` picks in a hotbar slot (moved there if needed, or out of the chests at home): its slot, or why not. */
  rodInHand(cancelled: () => boolean): Promise<number | string>;
  /** Uses kept on a tool (setting toolWearLimit). */
  wearLimit(): number;
  position(): Vec3;
  waitTicks(n: number): Promise<void>;
  /** The raw fish cooked after the job (a furnace near: the food job's cook); none: kept raw. */
  cook?(cancelled: () => boolean): Promise<string | undefined>;
  log?: Logger;
  now?: () => number;
}

export interface FishStats {
  casts: number;
  bites: number;
  /** Items caught by name, and by kind. */
  caught: Record<string, number>;
  kinds: Record<CatchKind, number>;
  /** Ms from each cast to its bite, and from each cast to the catch in the inventory. */
  biteMs: number[];
  catchMs: number[];
  /** Rod uses got back by Mending while fishing (the orbs of the catches). */
  mended: number;
  /** Places given up (the casts did not reach the water). */
  badSpots: number;
  /** Track RF27: the stands given up, in order. */
  dryStands: Vec3[];
  /** Track RF62: the stands no walk reached, in order, with the walk's why. */
  unreached: { at: Vec3; why: string }[];
}

const newStats = (): FishStats => ({ casts: 0, bites: 0, caught: {}, kinds: { fish: 0, treasure: 0, junk: 0 }, biteMs: [], catchMs: [], mended: 0, badSpots: 0, dryStands: [], unreached: [] });

/** How many items are carried, by name (the rods not counted: a catch is never one of the job's own). */
function counts(slots: readonly (ItemStack | null)[]): Map<string, { n: number; s: ItemStack }> {
  const m = new Map<string, { n: number; s: ItemStack }>();
  for (const s of slots.slice(0, 36)) {
    if (!s || s.count <= 0) continue;
    const e = m.get(s.name);
    if (e) e.n += s.count;
    else m.set(s.name, { n: s.count, s });
  }
  return m;
}

/** Catches a run of the job, or minutes; one job a `!fish`, or a food chore's fishing. */
export class FishJob {
  readonly stats: FishStats = newStats();
  phase: 'fish' | 'cook' | 'done' = 'fish';
  /** Why the fishing ended (the end line). */
  why = '';
  /** The place fished from. */
  spot: FishSpot | undefined;
  /** The cook's line, when it ran. */
  cooked: string | undefined;
  readonly want: number | undefined;
  readonly ms: number | undefined;
  /** Time fished so far (ms; a pause stops the clock). */
  fishedMs = 0;
  /**
   * Track RF62: time spent walking to stands and looking for them (ms): the end line says the job's whole time (on the
   * Realm a job that searched 33 s for a way to its stand ended `0 catches in 0 s`).
   */
  walkMs = 0;
  /** Track RF63: the cook after the casts (ms): the end line's time has it (Realm check 59: 1.1 min said, 1 min 55 s taken). */
  cookMs = 0;
  private readonly cookAfter: boolean;
  /** `n` counts the fish only (the food chore: junk and treasure do not feed). */
  private readonly fishOnly: boolean;

  constructor(o: { n?: number; ms?: number; cook?: boolean; fishOnly?: boolean }) {
    this.want = o.n;
    this.ms = o.ms;
    this.cookAfter = o.cook ?? true;
    this.fishOnly = o.fishOnly ?? false;
  }

  /** Catches so far (any kind). */
  get catches(): number {
    return this.stats.kinds.fish + this.stats.kinds.treasure + this.stats.kinds.junk;
  }

  /** Raw fish caught (cod, salmon, tropical fish, pufferfish). */
  get fish(): number {
    return this.stats.kinds.fish;
  }

  private enough(): string | undefined {
    if (this.want !== undefined && (this.fishOnly ? this.fish : this.catches) >= this.want) return 'done';
    if (this.ms !== undefined && this.fishedMs >= this.ms) return `${Math.round(this.ms / 60_000)} min up`;
    return undefined;
  }

  /** Run (or go on) until done or cancelled. True when the job is over. */
  async run(d: FishJobDeps, cancelled: () => boolean): Promise<boolean> {
    const log = d.log ?? silentLogger;
    const now = d.now ?? (() => Date.now());
    if (this.phase === 'fish') {
      const why = await this.fishRun(d, cancelled, log, now);
      if (why === undefined) return false; // paused: a resume goes on
      this.why = why;
      this.phase = this.cookAfter ? 'cook' : 'done';
    }
    if (this.phase === 'cook') {
      if (d.cook && [...counts(d.inventory.slots).keys()].some((n) => n === 'cod' || n === 'salmon')) {
        const t0 = now();
        this.cooked = await d.cook(cancelled);
        this.cookMs += now() - t0;
        if (cancelled()) return false;
      }
      this.phase = 'done';
    }
    return true;
  }

  /** The casts; undefined when cancelled (paused or stopped), else why they ended. */
  private async fishRun(d: FishJobDeps, cancelled: () => boolean, log: Logger, now: () => number): Promise<string | undefined> {
    const s = this.stats;
    // Track RF27: the stands given up this job, and the cells beside them, are not offered again; Track RF62: nor the
    // stands no walk reached (that cell only: the lane beside a planter is a stand of its own)
    const near = (p: Vec3): boolean =>
      s.dryStands.some((q) => Math.abs(q.x - p.x) <= 1 && Math.abs(q.z - p.z) <= 1 && Math.abs(q.y - p.y) <= 1) || s.unreached.some((u) => u.at.x === p.x && u.at.y === p.y && u.at.z === p.z);
    const look = async (): Promise<FishSpot | string> => {
      const t0 = now();
      try {
        return await d.spot(near);
      } finally {
        this.walkMs += now() - t0;
      }
    };
    const found = await look();
    if (cancelled()) return undefined;
    if (typeof found === 'string') return s.dryStands.length ? `${this.dryWords()}; ${found}` : found;
    this.spot = found;
    let spot = found;
    let at = `${spot.stand.x} ${spot.stand.y} ${spot.stand.z}`;
    const onStand = (): boolean => {
      const me = d.position();
      return Math.hypot(me.x - (spot.stand.x + 0.5), me.z - (spot.stand.z + 0.5)) <= FISH_STAND_OFF && Math.abs(me.y - spot.stand.y) < 1;
    };
    let misses = 0;
    for (;;) {
      const done = this.enough();
      if (done) return done;
      if (cancelled()) return undefined;
      if (!onStand()) {
        const t0 = now();
        const w = await d.walkTo(spot.stand);
        this.walkMs += now() - t0;
        if (cancelled()) return undefined;
        if (w) {
          // Track RF62 (Realm check 58): a stand no walk reached is left for the session and the next one tried (the first
          // failed walk ended the job: `could not walk to the water at 316 65 -54 (unreachable): 0 catches in 0 s`, twice)
          s.unreached.push({ at: { ...spot.stand }, why: w });
          d.unreached?.(spot.stand);
          if (s.unreached.length + s.dryStands.length >= FISH_STANDS) return this.unreachedWords();
          const next = await look();
          if (cancelled()) return undefined;
          if (typeof next === 'string' || near(next.stand)) return `${this.unreachedWords()}${typeof next === 'string' ? `; ${next}` : ''}`;
          log.info(`fish: no walk to the stand at ${at} (${w}): on to the stand at ${next.stand.x} ${next.stand.y} ${next.stand.z}`);
          this.spot = next;
          spot = next;
          at = `${spot.stand.x} ${spot.stand.y} ${spot.stand.z}`;
          misses = 0;
          continue;
        }
      }
      const hot = await d.rodInHand(cancelled);
      if (cancelled()) return undefined;
      if (typeof hot === 'string') return hot;
      const rod = d.inventory.slots[hot];
      const before = counts(d.inventory.slots);
      const usesBefore = rod ? ROD_USES - (rod.damage ?? 0) : 0;
      const t0 = now();
      let got: { name: string; n: number; s: ItemStack }[] = [];
      const c = await d.cast(hot, spot.aim ?? spot.water, {
        cancelled,
        // the catch comes into the inventory about a second after the reel, the rod held (its Mending takes the orbs)
        afterReel: async () => {
          for (let i = 0; i < CATCH_TICKS && !cancelled(); i++) {
            got = gained(before, counts(d.inventory.slots));
            if (got.length) break;
            await d.waitTicks(1);
          }
        },
      });
      this.fishedMs += now() - t0;
      s.casts++;
      if (c.bite) {
        s.bites++;
        s.biteMs.push(c.ms);
        misses = 0;
        if (!got.length) got = gained(before, counts(d.inventory.slots));
        if (got.length) s.catchMs.push(now() - t0);
        for (const g of got) {
          s.caught[g.name] = (s.caught[g.name] ?? 0) + g.n;
          s.kinds[catchKind(g.s)] += g.n;
        }
        const after = d.inventory.slots[hot];
        // a use for the reel; more back than that: Mending took the orbs
        if (after?.name === FISH_ROD) s.mended += Math.max(0, ROD_USES - (after.damage ?? 0) - (usesBefore - 1));
        log.debug(`fish: a bite after ${(c.ms / 1000).toFixed(1)} s from ${at}: ${got.map((g) => `${g.n} ${g.name}`).join(', ') || 'nothing came'}`);
        continue;
      }
      if (c.why === 'cancelled') return undefined;
      // Track RF27: where the hook came down and floated (Realm check 27: 9 dry casts and no word of where they went)
      const where = [c.land ? `it came down at ${fmtPos(c.land)}` : '', c.settle ? `was at ${fmtPos(c.settle)}${c.on ? ` (${c.on})` : ''} at the look` : ''].filter(Boolean).join(', ');
      const aimed = spot.aim ? `aimed yaw ${spot.aim.yaw} pitch ${spot.aim.pitch} to float at ${spot.water.x} ${spot.water.y} ${spot.water.z}` : `aimed at ${spot.water.x} ${spot.water.y} ${spot.water.z}`;
      log.info(`fish: ${c.why === 'no bite' ? `no bite in ${Math.round(c.ms / 1000)} s` : c.why} from ${at} (${aimed}${where ? `; ${where}` : ''})`);
      if (c.why === 'no hook' || c.why === 'the hook is gone' || c.why === 'not in the water' || c.why === 'no bite') {
        if (++misses >= FISH_MISSES) {
          s.badSpots++;
          s.dryStands.push({ ...spot.stand });
          d.dry?.(spot.stand);
          if (s.dryStands.length + s.unreached.length >= FISH_STANDS) return this.dryWords();
          const next = await look();
          if (cancelled()) return undefined;
          // (a stand by one given up is none: the place's finder may not know the skip)
          if (typeof next === 'string' || near(next.stand)) return this.dryWords();
          log.info(`fish: the casts from ${at} did not reach the water: on to the stand at ${next.stand.x} ${next.stand.y} ${next.stand.z}`);
          this.spot = next;
          spot = next;
          at = `${spot.stand.x} ${spot.stand.y} ${spot.stand.z}`;
          misses = 0;
        }
      } else if (c.why === 'the rod is gone') await d.waitTicks(10);
    }
  }

  /** `4/10 catches (3 cod, 1 bowl)`; `3 of 5 min: 2 catches` (`!fish status` puts `fish: ` before it). */
  progress(): string {
    const what = this.caughtText();
    const head = this.want !== undefined ? `${this.catches}/${this.want} catches` : `${Math.floor(this.fishedMs / 60_000)} of ${Math.round((this.ms ?? 0) / 60_000)} min: ${plural(this.catches, 'catch', 'catches')}`;
    return `${head}${what ? ` (${what})` : ''}${this.phase === 'cook' ? ', cooking' : ''}`;
  }

  /** The process line: `fish 4/10 catches (3 cod, 1 bowl)`. */
  line(): string {
    return `fish ${this.progress()}`;
  }

  /**
   * Track RF62: `no stand by the water I could walk to (316 65 -54: unreachable; 318 64 -48: timeout)` (the stands no walk
   * reached, with the walk's why), and the dry ones after it when there were some.
   */
  private unreachedWords(): string {
    const l = this.stats.unreached.map((u) => `${u.at.x} ${u.at.y} ${u.at.z}: ${u.why}`);
    return `no stand by the water I could walk to (${l.join('; ')})${this.stats.dryStands.length ? `; ${this.dryWords()}` : ''}`;
  }

  /** Track RF27: `the casts from 1 64 2 and 4 64 2 do not reach the water` (the stands given up). */
  private dryWords(): string {
    const l = this.stats.dryStands.map((p) => `${p.x} ${p.y} ${p.z}`);
    const list = l.length <= 1 ? (l[0] ?? '') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`;
    return `the casts from ${list} do not reach the water`;
  }

  /** `3 cod, 1 salmon, 1 bowl` (fish first, then treasure, then junk). */
  caughtText(): string {
    const order: CatchKind[] = ['fish', 'treasure', 'junk'];
    return Object.entries(this.stats.caught)
      .sort((a, b) => order.indexOf(catchKind({ name: a[0] })) - order.indexOf(catchKind({ name: b[0] })) || b[1] - a[1])
      .map(([k, n]) => `${n} ${k}`)
      .join(', ');
  }

  /**
   * The end line: `fish: done: 10 catches in 6.2 min (7 cod, 2 salmon, 1 enchanted_book); of them 1 treasure; a catch
   * every 31 s; the rod got 12 uses back by Mending`. Track RF28: at most about FISH_LINE_MAX characters (the Realm's
   * lake line was 204): over it, the catch rate goes first, then the Mending part, then the kinds; never the catches or
   * what became of the raw fish.
   */
  endLine(): string {
    const s = this.stats;
    // Track RF62: the job's own time, the walks to its stands with the casts (`0 catches in 0 s` after 33 s of walking)
    // (Track RF63: and the cook after them, its share said with what it cooked)
    const ms = this.fishedMs + this.walkMs + this.cookMs;
    const min = ms / 60_000;
    const avg = s.catchMs.length ? s.catchMs.reduce((a, b) => a + b, 0) / s.catchMs.length / 1000 : undefined;
    const kinds = (['treasure', 'junk'] as const).filter((k) => s.kinds[k] > 0).map((k) => `${s.kinds[k]} ${k}`);
    // [text, the order it is dropped in when the line is too long (0: never)]
    const parts: [string, number][] = [[`${plural(this.catches, 'catch', 'catches')} in ${min < 1 ? `${Math.round(ms / 1000)} s` : `${min.toFixed(1)} min`}${this.caughtText() ? ` (${this.caughtText()})` : ''}`, 0]];
    if (kinds.length) parts.push([`of them ${kinds.join(', ')}`, 3]);
    if (avg !== undefined) parts.push([`a catch every ${Math.round(avg)} s`, 1]);
    if (s.mended > 0) parts.push([`the rod got ${plural(s.mended, 'use')} back by Mending`, 2]);
    if (this.cooked) parts.push([`${this.cooked}${this.cookMs >= 1000 ? ` (${Math.round(this.cookMs / 1000)} s of it)` : ''}`, 0]);
    const head = `fish: ${this.why || 'stopped'}: `;
    const line = (): string => head + parts.map(([t]) => t).join('; ');
    for (let drop = 1; drop <= 3 && line().length > FISH_LINE_MAX; drop++) {
      const i = parts.findIndex(([, d]) => d === drop);
      if (i >= 0) parts.splice(i, 1);
    }
    return line();
  }
}

/** What came in between two counts (new names or more of a name). */
function gained(before: Map<string, { n: number; s: ItemStack }>, after: Map<string, { n: number; s: ItemStack }>): { name: string; n: number; s: ItemStack }[] {
  const out: { name: string; n: number; s: ItemStack }[] = [];
  for (const [name, a] of after) {
    const n = a.n - (before.get(name)?.n ?? 0);
    if (n > 0) out.push({ name, n, s: a.s });
  }
  return out;
}
