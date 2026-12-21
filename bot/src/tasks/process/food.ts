// Food gathering as processes (docs/food.md).
//
// - `!food [n]` is a user process (priority 40): hunt passive food mobs until n food items were
//   picked up or none is left (never below `foodLeave` adults of a kind within 48 blocks), then cook
//   the raw food when a furnace or smoker is within 16 blocks of home and fuel is carried. Guard,
//   flee and night pre-empt it; it resumes with the next target.
// - `!cook` is a user process: walk to the furnace near home, cook every raw food carried.
// - The chore (auto, PRIORITY.chore 30, between user commands and the home return): when `autoFood`
//   is on, no user process exists, it is day, and the food carried totals fewer than `foodMin`
//   hunger points, the same hunt (+ cook) runs by itself. When an attempt found nothing it waits 10
//   minutes before the next one; "nothing to hunt near" counts only for an area the bot has seen (world/seen.ts).
//   At night it pauses (wants() is false) and goes on the next day.
// After a job the bot walks home (the home-return process) when a home is set and nothing is queued.
//
// food v2, docs/food.md, decision 0027: 
// - remembered herds: when nothing is left within 48 blocks, the job walks to the nearest herd mark
//   within 200 blocks that offers something (skills/food/herds.ts) and hunts there; at most 4 trips.
// - pens: penned animals are taken only from the `chorePen` pen or with `!food n pen`, never below 2
//   adults of a kind; the leave rule counts wild animals only.
// - `!breed [type] [n]` (BreedProcess, user) and the breeding chore (BreedChore, auto, PRIORITY.chore,
//   below the food chore): with `autoBreed` on it breeds the `chorePen` pen once per 10 minutes when a
//   kind there has fewer than 8 adults and the bot carries its food.
//
// docs/dev/food.md "When a hunt may start", decision 0139; skills/food/stock.ts: the chore starts only by day with
// time to come back (huntWindow) and, with a home, within HUNT_HOME_START of it; its walks to remembered herds stay
// within HUNT_HOME_RADIUS of home and must be back by HUNT_BACK_BY (`FoodJob` opts.trip). A chore hunt still under way
// at the end of the chore's day (11500) stops and the bot walks home (it used to pause where it stood until dawn).
import type { RuntimeSettings } from '../../config/settings.ts';
import type { Vec3 } from '../../connection/types.ts';
import { silentLogger, type Logger } from '../../log.ts';
import type { CookResult, Cooker } from '../../skills/food/cook.ts';
import { inventoryFoodPoints, rawFoodCounts } from '../../skills/food/finder.ts';
import type { Hunter, HuntResult } from '../../skills/food/hunter.ts';
import { breedFoodOf, breedItemCount, type BreedArea, type Breeder, type BreedResult } from '../../skills/food/breed.ts';
import { foodKindOf } from '../../skills/food/finder.ts';
import { isPlayerEntity } from '../../skills/combat/hostiles.ts';
import { cellKey, HERD_RANGE, type HerdMemory } from '../../skills/food/herds.ts';
import type { Pen } from '../../skills/food/pen.ts';
import type { HerdMark } from '../../world/cache/herds.ts';
import type { EntityInfo, ItemStack } from '../../world/types.ts';
import { AreaWatch, type AreaLook, type ViewSource } from '../../world/seen.ts';
import { stashFor } from '../../skills/container/stash.ts';
import { fishWindow, herdTripOk, huntRefusal, HUNT_BACK_BY } from '../../skills/food/stock.ts';
import { BaseProcess, PRIORITY, type ProcessManager, type ProcessStatus, type StopReason } from './manager.ts';
import { counted, done, failed, isStopReason, partial, reasonWords, stopped, type JobResult } from './result.ts';
import { serviceKey } from '../../core/services.ts';
import { plural } from '../../core/style.ts';
import type { Progress } from './watchdog.ts'; // decision 0152

/** Decision 0150: how a food job ended: a hunt counts the food items of `want`; a cook what it cooked. */
export function foodResult(r: FoodJobResult, want: number, hunt: boolean): JobResult {
  if (r.reason === 'error') return failed(reasonWords('error'), hunt ? { got: r.gained, wanted: want } : {});
  if (hunt) return counted(r.gained, want, r.left ?? (r.reason === 'none_left' ? 'no animals left to hunt near: try where herds graze, or breed some' : reasonWords(r.reason)), 'food items');
  const cooked = Object.values(r.cook?.cooked ?? {}).reduce((a, b) => a + b, 0);
  if (r.ok) return done(`cooked ${cooked}`, { got: cooked });
  const why = reasonWords(r.reason);
  return cooked > 0 ? partial(`cooked ${cooked}, then: ${why}`, { got: cooked }) : failed(why);
}

/** Hunt radius around where the job started. */
export const FOOD_RADIUS = 48;
/** After an attempt that found nothing: next try (ms). */
export const NOTHING_FOUND_BACKOFF_MS = 10 * 60_000;
/** After an attempt that found something but not enough: next try (ms). */
export const RETRY_MS = 30_000;
/** The chore checks its trigger at most this often (ms). */
const CHECK_MS = 1000;
/** Default `!food` count. */
export const DEFAULT_FOOD_ITEMS = 8;
/** walks to remembered herds per job. */
export const MAX_TRIPS = 4;
/** the breeding chore's period (ms) and its target size (adults of a kind in the pen). */
export const BREED_PERIOD_MS = 10 * 60_000;
export const BREED_TARGET = 8;
/** The breeding chore looks at the pen's animals within this of the pen's point (blocks). */
const BREED_LOOK = 16;
/** Within this of the pen the chore does not walk there first (blocks). */
const BREED_NEAR = 8;
/** At the pen: looks (half a second apart) for the pen to be seen before the pass gives up for now. */
const BREED_LOOK_WAITS = 10;
/** The breeding chore's verdict on a pen it has seen with none of its animals in it. */
const NO_ANIMALS = 'no animals in the pen';
/** `!breed` looks for adults within this many blocks of the bot. */
export const BREED_RADIUS = 16;

/** the `chorePen` setting as a block position, or undefined for `none`. */
/** Why the chore finds no pen at `chorePen` (status and log). */
export function noPenLine(setting: string): string {
  return `no fenced pen at chorePen ${setting} (give a block inside the pen: where the animals stand, or the ground under them; !breed pen here)`;
}

export function parseChorePen(v: string): Vec3 | undefined {
  const n = v.trim().split(/\s+/).map(Number);
  if (n.length !== 3 || !n.every((x) => Number.isFinite(x))) return undefined;
  return { x: n[0]!, y: n[1]!, z: n[2]! };
}

export interface FoodDeps {
  /** Hunger points of the food inside the carried shulker boxes (Supply.carried): counted with the loose food by the chore. */
  boxedFoodPoints?(): number;
  processes: ProcessManager;
  settings: Pick<RuntimeSettings, 'get'>;
  hunter: Hunter;
  cooker: Cooker;
  /** Feet. */
  position(): Vec3;
  /** What the bot sees (world/seen.ts): "nothing to hunt" and "no animals in the pen" wait until the area is seen. */
  view: ViewSource;
  /** A line for the owner at the normal level (a chore's back-off on a real absence). */
  say?(line: string): void;
  inventory: { readonly slots: readonly (ItemStack | null)[] };
  /** Day (the chore runs by day only). */
  isDay(): boolean;
  /** Cancel the running skill (fight, walk) on a pause / stop. */
  cancel(): void;
  /** After a job: walk home if one is set and nothing is queued. */
  /** After a job: the home return. `from`: where a user's food job started (no walk home from a job started far away). */
  afterJob?(from?: Vec3): void;
  log?: Logger;
  now?: () => number;
  /** remembered herds (beyond 48 blocks). */
  herds?: HerdMemory | undefined;
  /** the pen of the `chorePen` setting when its chunk is loaded (pen.ts). */
  chorePen?(): Pen | undefined;
  /** wait n ticks (the tracker catches up after a walk). */
  waitTicks?(n: number): Promise<void>;
  /**
   * chat/commands-smelt.ts: no furnace where the cook step looks: set one down where the rule allows it (the
   * `cookFurnace` setting; carried, or crafted from cobblestone beyond what the night shell keeps; `typed`: the owner's
   * `!cook`, which may use any cobblestone). True when one stands there now.
   */
  ensureFurnace?: ((cancelled: () => boolean, typed: boolean) => Promise<boolean>) | undefined;
  /**
   * Track RF62 (Realm check 58): the cook near home by the smelter's cooker rules (chat/commands-smelt.ts): a cooker of
   * the bot's own (one standing near home, else a smoker or furnace carried or out of the home chests, else crafted, set
   * down by the split's spot rules and picked up after; past 8 items split over its own cookers, smokers first), the fuel
   * out of the home chests, others' cookers only when no own one can be had. Undefined: not near home (more than
   * HOME_RETURN_NEAR off) or nothing to cook: the cook near the bot as before. `typed`: the owner's `!cook`.
   */
  smeltCook?: ((o: { typed: boolean }) => SmeltCookRun | undefined) | undefined;
  /** Track RF62: coal or charcoal loose in the home chests and the bot by them (the cook near home takes it there). */
  fuelHome?(): boolean;
  /** Track RF62: the `!cook` start line's cookers and estimate (`in the smoker at x y z, about 20 s`), near home. */
  cookPlan?(): string | undefined;
  /** breeding (`!breed`, the breeding chore). */
  breeder?: Breeder | undefined;
  /** the entity tracker and the pen of a mob (the breeding chore counts the pen's adults). */
  entities?: () => ReadonlyMap<bigint, EntityInfo>;
  penOf?(e: EntityInfo): Pen | undefined;
  /**
   * skills/test/guard.ts SaveGuard.restoreFirst: the chore is about to start; true when a `!test inv`
   * save waits and its restore runs first (the saved inventory has the food: the chore asks again after it). The hunt
   * would leave the spot and walk home with the preset's items (the Realm, 2026-11-16).
   */
  restoreFirst?(why: string): boolean;
  /** wild adults of a kind the hunt keeps beyond foodLeave (the sheep a bed needs while the bot has none). */
  keep?(kind: string): number;
  /** the time of day (undefined before the first sync): the chore's hunt window (skills/food/stock.ts huntWindow). */
  timeOfDay?(): number | undefined;
  /** the home point: the chore's hunts start within HUNT_HOME_START of it and walk to herds within HUNT_HOME_RADIUS. */
  home?(): Vec3 | undefined;
}

/** Track RF62: one cook near home by the smelter's rules (FoodDeps.smeltCook), resumable after a pause. */
export interface SmeltCookRun {
  /** One step of the cook; true when it is over (false: paused, run it again on the resume). */
  run(cancelled: () => boolean): Promise<boolean>;
  /** What was cooked (the cooker's result; a cook that set nothing down for want of fuel: `no_fuel`) and the end line. */
  result(): { cook: CookResult; line: string };
  /** The status words while it runs. */
  line(): string;
}

/**
 * The food chore's fishing (features/fish/index.ts): with nothing to hunt near, a rod
 * carried and open water by the bot, the chore may fish instead.
 */
export interface FoodFisher {
  /** A rod carried and a place to fish near `at` now (the walk to it in blocks, the time the chore gives it), or why not. */
  ready(at: Vec3): { ok: true; walk: number; ms: number } | { ok: false; why: string };
  /** Fish until `want` raw fish or `ms` fished (a pause ends it early): the fish and catches got, the time fished, why it ended. */
  fish(want: number, ms: number, cancelled: () => boolean): Promise<{ fish: number; catches: number; ms: number; why: string; line: string }>;
}

/** the chore's (and the food stock's) rule for a walk to a remembered herd: near home and back in time. */
export function choreTrip(d: Pick<FoodDeps, 'home' | 'timeOfDay'>): (m: HerdMark, from: Vec3) => boolean {
  return (m, from) => herdTripOk(m, from, d.home?.(), d.timeOfDay?.());
}

/** may the hunt take penned animals of `pen`? `!food n pen` takes any pen, else only the chorePen pen. */
function penRule(d: FoodDeps, anyPen: boolean): (pen: Pen) => boolean {
  return (pen) => anyPen || pen.id === d.chorePen?.()?.id;
}

/** may penned animals of a herd mark be taken? (the mark's cell holds the chorePen, or `!food n pen`). */
function markPenRule(d: FoodDeps, anyPen: boolean): (m: HerdMark) => boolean {
  return (m) => {
    if (anyPen) return true;
    const p = parseChorePen(d.settings.get('chorePen'));
    return p !== undefined && Math.floor(p.x) >> 4 === m.cx && Math.floor(p.z) >> 4 === m.cz;
  };
}

export interface FoodJobResult {
  ok: boolean;
  reason: string;
  gained: number;
  killed: number;
  kinds: Record<string, number>;
  cook?: CookResult | undefined;
  /** walks to remembered herds (`x z: 120 blocks, reached in 31.2 s`). */
  trips?: string[];
  /** Track FD1: the fishing's end line, when the chore fished. */
  fished?: string;
  /** Track RF27: the raw fish the cook step left raw, and why (`no furnace or smoker within 32 blocks`). */
  kept?: string;
  /** Track RF30: what the hunt left (a kill's drops behind a crowded pen gate, the animals behind one). */
  left?: string;
  /** Track RF62: the cook near home's end line (the smelter's words: its cookers, set down and picked up), when it ran. */
  cookLine?: string;
}

/** Track RF27: the raw cod and salmon carried. */
export function rawFishCount(slots: readonly (ItemStack | null)[]): number {
  let n = 0;
  for (const [k, c] of rawFoodCounts(slots)) if (k === 'cod' || k === 'salmon') n += c;
  return n;
}

/**
 * Track RF27 (Realm check 27: no fish cooked and nothing said with no furnace near): why the raw fish carried after a
 * fishing's cook step stay raw, in a few words (`no fuel carried`, `no furnace or smoker within 32 blocks`); none when
 * no raw fish is left. `r`: the cook's result, none when it did not run.
 */
export function rawKeptWhy(d: Pick<FoodDeps, 'inventory' | 'cooker'>, r: CookResult | undefined): string | undefined {
  if (rawFishCount(d.inventory.slots) === 0) return undefined;
  if (r === undefined && !d.cooker.canCook()) return 'no fuel carried';
  if (r === undefined || r.reason === 'no_furnace_near' || r.reason === 'no_furnace') return `no furnace or smoker within ${COOK_NEAR} blocks`;
  if (r.reason === 'done' || r.reason === 'left') return undefined;
  if (r.reason === 'no_fuel') return 'no fuel carried or at home'; // (Track RF62: the cook near home takes the home chests' coal)
  return r.reason.replace(/_/g, ' ');
}

/** The promise a fishing's end line makes for the raw fish it kept (keptLine). */
export const COOK_PROMISE = 'I cook them at home';

/** Track RF27: `3 raw fish kept (no furnace or smoker within 32 blocks); I cook them at home` (the end of a fishing). */
export function keptLine(n: number, why: string): string {
  return `${plural(n, 'raw fish', 'raw fish')} kept (${why})${why.startsWith('no fuel') ? '' : `; ${COOK_PROMISE}`}`;
}

/**
 * Track RF28: the last fishing's end line as `!fish status` says it after `last: `: without its own `fish: ` head (the
 * status line has it: `fish: idle; ...; last: done: ...`), and once no raw fish is carried (the food chore cooked
 * them at home) without the promise to cook them: `; none left raw`. Track RF29: the kept count with it (`1 raw fish kept
 * (no fuel carried)` stayed after the fish left the inventory): none carried, the part is `none left raw`.
 */
export function fishStatusLast(line: string, rawNow: number): string {
  const l = line.replace(/^fish: /, '');
  return rawNow === 0 ? l.replace(/\d+ raw fish kept \([^)]*\)(?:; I cook them at home)?/, 'none left raw') : l;
}

/** One hunt-then-cook job (shared by `!food`, `!cook` and the chore); resumable after a pause. */
/** The food job cooks after its hunt only at a furnace or smoker within this many blocks of the bot. */
export const COOK_NEAR = 32;
/** A user's food job walks home afterwards only when it started within this many blocks of home. */
export const HOME_RETURN_NEAR = 64;

export class FoodJob {
  phase: 'hunt' | 'fish' | 'cook' | 'done' = 'hunt';
  gained = 0;
  killed = 0;
  readonly kinds: Record<string, number> = {};
  huntReason = '';
  cookResult: CookResult | undefined;
  center: Vec3 | undefined;
  /** Where the job started (the hunt's first centre; the herd trips move `center`). */
  startedAt: Vec3 | undefined;
  readonly want: number;
  /** `trip` vets a walk to a remembered herd (the chore's and the food stock's: near home, back in time); none: any. */
  /** `fish` (Track FD1): no hunt, fishing instead for `ms` at most (the chore with nothing to hunt near). */
  /** `later` (Track RF27): the chore's cook at home of the raw fish a fishing kept (the chore's cook rules, no hunt). */
  /** `away` (Track RF62): the owner's `!cook` with home farther than a walk home goes (JOB_HOME_MAX): near the bot only. */
  readonly opts: { hunt: boolean; cook: boolean; pens?: boolean; trip?: (m: HerdMark, from: Vec3) => boolean; fish?: { fisher: FoodFisher; ms: number }; later?: boolean; away?: boolean };
  /** Track FD1: the fishing's time spent (ms) and its last line. */
  fishedMs = 0;
  fishLine = '';
  /** the herd mark being walked to, cells already visited, trips made (log lines). */
  trip: HerdMark | undefined;
  readonly visited = new Set<string>();
  readonly trips: string[] = [];
  /** Track RF62: the cook near home by the smelter's rules (FoodDeps.smeltCook), kept across a pause; its end line. */
  smeltRun: SmeltCookRun | undefined;
  cookLine: string | undefined;

  /** Track RF27: why the raw fish a fishing caught stay raw (the cook step's end), if they do. */
  kept: string | undefined;
  /** Track RF30: what the hunt left (HuntResult.left). */
  left: string | undefined;

  constructor(want: number, opts: { hunt: boolean; cook: boolean; pens?: boolean; trip?: (m: HerdMark, from: Vec3) => boolean; fish?: { fisher: FoodFisher; ms: number }; later?: boolean; away?: boolean }) {
    this.want = want;
    this.opts = opts;
    if (!opts.hunt) this.phase = opts.fish ? 'fish' : 'cook';
  }

  /** the inventory stayed full after the stash step: the job is over. */
  private full(): boolean {
    this.huntReason = 'inventory_full';
    this.phase = 'done';
    return true;
  }

  /** Run (or go on) until done or cancelled. Returns true when the job is over. */
  async run(d: FoodDeps, cancelled: () => boolean): Promise<boolean> {
    if (this.phase === 'hunt') {
      this.center ??= d.position();
      this.startedAt ??= { ...this.center };
      const anyPen = this.opts.pens === true;
      for (;;) {
        if (!this.trip) {
          // the stash step (skills/container/stash.ts, docs/get.md); still full: the job ends
          if (!((await stashFor(d.processes)?.ifFull({ label: 'food' })) ?? true) && !cancelled()) return this.full();
          const r: HuntResult = await d.hunter.hunt(
            {
              want: this.want - this.gained,
              center: this.center,
              radius: FOOD_RADIUS,
              leave: () => d.settings.get('foodLeave'),
              penAllowed: penRule(d, anyPen),
              ...(d.keep ? { keep: (k: string) => d.keep!(k) } : {}),
            },
            cancelled,
          );
          this.gained += r.gained;
          this.killed += r.killed;
          if (r.left) this.left = r.left;
          for (const [k, v] of Object.entries(r.kinds)) this.kinds[k] = (this.kinds[k] ?? 0) + v;
          if (r.reason === 'interrupted') return false;
          this.huntReason = r.reason;
          // nothing left in range: the nearest remembered herd within 200 blocks
          if (r.reason !== 'none_left' || this.gained >= this.want || !d.herds || this.trips.length >= MAX_TRIPS) break;
          const here = d.position();
          this.visited.add(cellKey(Math.floor(here.x) >> 4, Math.floor(here.z) >> 4));
          let m = d.herds.next(here, { leave: d.settings.get('foodLeave'), skip: this.visited, penAllowed: markPenRule(d, anyPen) });
          // a walk the job's rule refuses (too far from home, not back in time) is not made; the next mark is asked
          for (let i = 0; m && this.opts.trip && !this.opts.trip(m, here) && i < 8; i++) {
            this.visited.add(cellKey(m.cx, m.cz));
            m = d.herds.next(here, { leave: d.settings.get('foodLeave'), skip: this.visited, penAllowed: markPenRule(d, anyPen) });
          }
          if (m && this.opts.trip && !this.opts.trip(m, here)) m = undefined;
          if (!m) break;
          this.trip = m;
          this.visited.add(cellKey(m.cx, m.cz));
          d.log?.info(`food: nothing left within ${FOOD_RADIUS} blocks; walking to the herd remembered at ${Math.round(m.x)} ${Math.round(m.y)} ${Math.round(m.z)} (${plural(Math.round(Math.hypot(m.x - here.x, m.z - here.z)), 'block')})`);
        }
        const m = this.trip;
        const from = d.position();
        const dist = Math.hypot(m.x - from.x, m.z - from.z);
        const t0 = performance.now();
        const w = await d.hunter.walkTo({ x: m.x, y: m.y, z: m.z }, 4, Math.max(600, Math.ceil(dist * 15)));
        if (cancelled()) return false; // paused or stopped: a resume walks on to the same mark
        this.trip = undefined;
        this.trips.push(`${Math.round(m.x)} ${Math.round(m.z)}: ${plural(Math.round(dist), 'block')}, ${w.ok ? 'reached' : w.reason} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
        this.center = { x: m.x, y: m.y, z: m.z };
        await d.waitTicks?.(20); // the entity tracker catches up after the walk
        if (cancelled()) return false;
      }
      this.phase = this.opts.cook ? 'cook' : 'done';
    }
    if (this.phase === 'fish' && this.opts.fish) {
      const f = this.opts.fish;
      const r = await f.fisher.fish(this.want - this.gained, Math.max(0, f.ms - this.fishedMs), cancelled);
      this.gained += r.fish;
      this.fishedMs += r.ms;
      this.fishLine = r.line;
      this.huntReason = r.why;
      if (cancelled() && this.gained < this.want && this.fishedMs < f.ms) return false; // paused: a resume fishes on
      this.phase = this.opts.cook ? 'cook' : 'done';
    }
    if (this.phase === 'cook') {
      // the chore's rules (after a hunt or a fishing, and its later cook at home): a furnace near the bot (COOK_NEAR)
      const chore = this.opts.hunt || !!this.opts.fish || this.opts.later === true;
      // (Track RF62: near home the chore's cook takes the fuel out of the home chests too)
      if (rawFoodCounts(d.inventory.slots).size > 0 && (d.cooker.canCook() || !chore || this.smeltRun !== undefined || (d.fuelHome?.() ?? false))) {
        // Track RF62 (Realm check 58): near home the smelter's cooker rules: on the Realm `!cook` set its furnace down by
        // the old ring rule inside the owner's house, left it standing, used none of the 14 furnaces in the home chests and
        // none of the 744 coal there, and the cook after a fishing opened 7 of the owner's kitchen furnaces one by one
        if (!this.opts.away) this.smeltRun ??= d.smeltCook?.({ typed: !chore });
        if (this.smeltRun) {
          const over = await this.smeltRun.run(cancelled);
          if (!over || cancelled()) return false;
          const s = this.smeltRun.result();
          this.cookResult = mergeCook(this.cookResult, s.cook);
          this.cookLine = s.line;
        } else {
          // no furnace where this cook looks: one set down first when the rule allows it
          const near = chore || this.opts.away === true;
          if (d.ensureFurnace && !this.opts.away && (chore ? d.cooker.furnaces(COOK_NEAR, true) : d.cooker.furnaces(16)).length === 0) {
            await d.ensureFurnace(cancelled, !chore);
            if (cancelled()) return false;
          }
          // after a hunt only a furnace near the bot (COOK_NEAR): far from home the raw food is kept, not carried home to cook
          // (Track RF62: a cooker seen holding another's things is not walked to again; near walks, no digging)
          const r = await d.cooker.cook(near ? { near: COOK_NEAR, skipForeign: true, nearWalk: true } : { skipForeign: true }, cancelled);
          if (r.reason === 'interrupted') {
            if (cancelled()) return false;
          }
          this.cookResult = mergeCook(this.cookResult, r);
        }
      }
      // Track RF27: the fish a fishing caught and the cook left raw: why (said by the chore, cooked at home later)
      if (this.opts.fish || this.opts.later) this.kept = rawKeptWhy(d, this.cookResult);
      this.phase = 'done';
    }
    return true;
  }

  result(): FoodJobResult {
    const cook = this.cookResult;
    const gathers = this.opts.hunt || !!this.opts.fish;
    const ok = gathers ? this.gained >= this.want : (cook?.ok ?? false);
    return { ok, reason: gathers ? this.huntReason || 'interrupted' : (cook?.reason ?? 'nothing_to_cook'), gained: this.gained, killed: this.killed, kinds: { ...this.kinds }, cook, trips: [...this.trips], ...(this.opts.fish ? { fished: this.fishLine } : {}), ...(this.kept ? { kept: this.kept } : {}), ...(this.left ? { left: this.left } : {}), ...(this.cookLine ? { cookLine: this.cookLine } : {}) };
  }

  line(d: FoodDeps): string {
    if (this.phase === 'cook' && this.smeltRun) return this.smeltRun.line();
    if (this.phase === 'cook') return d.cooker.phase === 'idle' ? 'cooking' : d.cooker.phase;
    if (this.phase === 'fish') return `food ${this.gained}/${this.want} items (fishing)`;
    if (!this.opts.hunt) return 'cook';
    const t = d.hunter.current;
    if (this.trip) return `food ${this.gained}/${this.want} items (walking to the herd at ${Math.round(this.trip.x)} ${Math.round(this.trip.z)})`;
    return `food ${this.gained}/${this.want} items${t ? ` (hunting ${t.kind})` : ''}`;
  }
}

function mergeCook(a: CookResult | undefined, b: CookResult): CookResult {
  if (!a) return b;
  const cooked = { ...a.cooked };
  for (const [k, v] of Object.entries(b.cooked)) cooked[k] = (cooked[k] ?? 0) + v;
  const fuel = { ...a.fuel };
  for (const [k, v] of Object.entries(b.fuel)) fuel[k] = (fuel[k] ?? 0) + v;
  return { ...b, cooked, fuel, ticks: a.ticks + b.ticks };
}

/** `!food [n]` and `!cook`: a user process around one FoodJob. */
export class FoodProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name: string;
  readonly result: Promise<FoodJobResult>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: FoodJobResult) => void;
  readonly job: FoodJob;
  private readonly d: FoodDeps;

  constructor(d: FoodDeps, job: FoodJob) {
    super();
    this.d = d;
    this.job = job;
    this.name = job.opts.hunt ? 'food' : 'cook';
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => foodResult(r, job.want, job.opts.hunt));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    void this.job.run(this.d, () => t !== this.token).then(
      (over) => {
        if (!over || t !== this.token) return;
        this.finish();
        this.resolve(this.job.result());
        this.d.afterJob?.(this.job.startedAt);
      },
      (err: unknown) => {
        this.d.log?.warn(`food: ${err instanceof Error ? err.message : String(err)}`);
        this.finish();
        this.resolve({ ...this.job.result(), ok: false, reason: 'error' });
      },
    );
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve({ ...this.job.result(), ok: false, reason: 'interrupted' });
  }

  behaviour(): string {
    return this.job.line(this.d);
  }

  /** Decision 0152: its line (the items got, the furnace's count going down); the body and the inventory count too. */
  stallSignal(): Progress {
    return { value: this.job.line(this.d) };
  }

  status(): ProcessStatus {
    return { line: this.job.line(this.d) };
  }
}

/** Track RF12 (W7): a reason without its numbers (`no hunt # blocks from home (within # only)`): its state. */
export function whyKind(why: string): string {
  return why.replace(/\d+(\.\d+)?/g, '#');
}

export const FOOD_CHORE = serviceKey<FoodChore>('food chore');

/** The automatic food chore (auto, PRIORITY.chore). Registered once; never done. */
export class FoodChore extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'food';
  private job: FoodJob | undefined;
  private lastCheck = -Infinity;
  /** the bot's own farm can feed it now (the farm chore, `farmFood`): no hunt is started meanwhile. */
  farmFirst: (() => boolean) | undefined;
  /** Track FD1: the fishing it may choose with nothing to hunt near (features/fish/index.ts; setting foodFish). */
  fisher: FoodFisher | undefined;
  /**
   * Track RF27: raw fish a fishing kept for want of a furnace near (the chore's or `!fish`'s): cooked by the chore the
   * next time the bot is at home (within COOK_NEAR of it) with fuel carried; a furnace is set down there first when
   * the cook rule allows (cookFurnace).
   */
  cookLater = false;
  private laterCheck = -Infinity;
  /** No new attempt before this time (ms, deps.now()). */
  nextTry = -Infinity;
  /** Attempts started / that found nothing, the last result. */
  readonly stats = { started: 0, nothingFound: 0, finished: 0 };
  last: FoodJobResult | undefined;
  private readonly now: () => number;
  private readonly d: FoodDeps;
  /** the hunt's area round the bot, seen before "nothing to hunt" counts. */
  private readonly watch: AreaWatch;

  constructor(d: FoodDeps) {
    super();
    this.d = d;
    this.persistent = true;
    this.now = d.now ?? (() => performance.now());
    this.watch = new AreaWatch(d.view, { now: this.now });
  }

  get priority(): number {
    return PRIORITY.chore;
  }

  get running(): boolean {
    return this.job !== undefined;
  }

  /** The trigger's view of things, for `!food status`. */
  check(): { auto: boolean; points: number; min: number; day: boolean; users: number; waitS: number } {
    const d = this.d;
    return {
      auto: d.settings.get('autoFood'),
      points: inventoryFoodPoints(d.inventory.slots) + (d.boxedFoodPoints?.() ?? 0),
      min: d.settings.get('foodMin'),
      day: d.isDay(),
      users: d.processes.userProcesses().length,
      waitS: Math.max(0, Math.ceil((this.nextTry - this.now()) / 1000)),
    };
  }

  /** why the last look did not start a hunt (the window, the home radius); `!food status`. */
  lastWhy = '';

  override wants(): boolean {
    if (this.job) {
      // the cook at the end goes on past the day's end (the raw food is in the furnace): the hunt does not
      if (this.d.isDay() || this.job.phase === 'cook') return true;
      this.duskEnd(this.job);
      return false;
    }
    const now = this.now();
    if (this.cookLater && now - this.laterCheck >= CHECK_MS) {
      this.laterCheck = now;
      if (this.laterCook()) return true;
    }
    if (now - this.lastCheck < CHECK_MS || now < this.nextTry) return false;
    this.lastCheck = now;
    const c = this.check();
    if (!c.auto || !c.day || c.users > 0 || c.points >= c.min) return false;
    if (this.farmFirst?.()) return false; // the farm's wheat first, the hunt when it has none
    const center = this.d.position();
    // by day with time to come back, and near home (skills/food/stock.ts)
    const refused = huntRefusal({ time: this.d.timeOfDay?.(), home: this.d.home?.(), at: center });
    if (refused) {
      // Track RF12 (W7): once a state, not once a number (the distance from home changed every second away from home)
      if (whyKind(refused) !== whyKind(this.lastWhy)) this.d.log?.info(`food chore: ${c.points} food points carried (< ${c.min}), ${refused}`);
      this.lastWhy = refused;
      return false;
    }
    this.lastWhy = '';
    // a preset's inventory goes back before the chore leaves (the food is in the saved inventory)
    if (this.d.restoreFirst?.(`the food chore: ${c.points} food points carried (< ${c.min})`)) return false;
    const leave = this.d.settings.get('foodLeave');
    const inRange = this.d.hunter.peek({ center, radius: FOOD_RADIUS, leave: () => leave, penAllowed: penRule(this.d, false) });
    // a remembered herd within 200 blocks counts too (one the trip rule allows)
    const trip = choreTrip(this.d);
    const found = inRange ? undefined : this.d.herds?.next(center, { leave, penAllowed: markPenRule(this.d, false) });
    const mark = found && trip(found, center) ? found : undefined;
    if (!inRange && !mark) {
      // a verdict only once the area round the bot has been seen (world/seen.ts): else the next check looks again
      const look = this.watch.look(center, FOOD_RADIUS, { id: 'round me' });
      if (!look.seen) {
        const why = `looking round before a hunt (${look.why})`;
        const line = this.watch.waitLine(why);
        if (line) this.d.log?.info(`food chore: ${line}`);
        this.lastWhy = why;
        return false;
      }
      // Track FD1: no animals and no crops near: fishing, when a rod is carried, water is near and the day has the time
      const fishing = this.fishChoice(c.points, c.min, center);
      if (fishing) return true;
      this.nextTry = now + NOTHING_FOUND_BACKOFF_MS;
      this.stats.nothingFound++;
      this.d.log?.info(`food chore: ${c.points} food points carried (< ${c.min}), nothing to hunt within ${FOOD_RADIUS} blocks (${this.d.hunter.herdLine(center, FOOD_RADIUS)}; keeping ${leave} of each) and no herd remembered within ${HERD_RANGE}; next look in 10 min`);
      this.d.say?.(`food: ${c.points} food points carried and nothing to hunt within ${FOOD_RADIUS} blocks; I look again in 10 min (put food in a home chest, or !breed in a pen)`);
      return false;
    }
    // aim at twice the minimum (raw beef is 3 points)
    const want = Math.max(4, Math.ceil((2 * c.min - c.points) / 3));
    this.job = new FoodJob(want, { hunt: true, cook: true, trip });
    this.job.center = center;
    this.stats.started++;
    this.d.log?.info(`food chore: ${c.points} food points carried (< ${c.min}), hunting ${plural(want, 'item')}`);
    return true;
  }

  /** Track FD1: why the chore did not fish the last time it could have (status, the log). */
  fishWhy = '';

  /** Track RF27: the cook at home of the raw fish a fishing kept (cookLater): started when the bot is at home with fuel. */
  private laterCook(): boolean {
    const d = this.d;
    if (rawFishCount(d.inventory.slots) === 0) {
      this.cookLater = false;
      return false;
    }
    const home = d.home?.();
    const me = d.position();
    if (!d.settings.get('autoFood') || !home || Math.hypot(home.x - me.x, home.z - me.z) > COOK_NEAR || Math.abs(home.y - me.y) > 16) return false;
    // (Track RF62: the fuel out of the home chests counts: the cook at home takes it there)
    if (d.processes.userProcesses().length > 0 || !(d.cooker.canCook() || (d.fuelHome?.() ?? false))) return false;
    this.cookLater = false;
    this.job = new FoodJob(0, { hunt: false, cook: true, later: true });
    this.stats.started++;
    d.log?.info(`food chore: at home with ${plural(rawFishCount(d.inventory.slots), 'raw fish', 'raw fish')} a fishing kept: cooking them`);
    return true;
  }

  /**
   * Track FD1, docs/food.md "Fishing": with nothing to hunt near (and no farm that feeds the bot: farmFirst came before),
   * the chore fishes when the fisher has a rod carried and open water near the bot, and the fishing is done and walked
   * back by HUNT_BACK_BY (skills/food/stock.ts fishWindow); it fishes until it has the fish it wants or that time is up.
   * Said once.
   */
  private fishChoice(points: number, min: number, center: Vec3): boolean {
    const f = this.fisher;
    if (!f) return false;
    const r = f.ready(center);
    if (!r.ok) {
      if (r.why !== this.fishWhy) this.d.log?.info(`food chore: no fishing instead (${r.why})`);
      this.fishWhy = r.why;
      return false;
    }
    const t = this.d.timeOfDay?.();
    if (!fishWindow(t, r.ms, r.walk)) {
      const why = t === undefined ? 'the time of day is not known yet' : `not done by time of day ${HUNT_BACK_BY} if started at ${Math.round(((t % 24000) + 24000) % 24000)}`;
      if (why !== this.fishWhy) this.d.log?.info(`food chore: no fishing instead (${why})`);
      this.fishWhy = why;
      return false;
    }
    this.fishWhy = '';
    // a raw cod or salmon is 2 points (5 or 6 cooked): aim at twice the minimum, a few fish at least
    const want = Math.max(3, Math.min(16, Math.ceil((2 * min - points) / 5)));
    this.job = new FoodJob(want, { hunt: false, cook: true, fish: { fisher: f, ms: r.ms } });
    this.job.center = center;
    this.stats.started++;
    const line = `food: ${points} food points carried and nothing to hunt within ${FOOD_RADIUS} blocks; fishing instead at the water ${r.walk >= 1 ? `${plural(r.walk, 'block')} off` : 'here'}, ${plural(want, 'fish', 'fish')} or ${Math.round(r.ms / 60_000)} min at most`;
    this.d.log?.info(`food chore: ${line}`);
    this.d.say?.(line);
    return true;
  }

  /**
   * the chore's day is over (11500) with its hunt under way: the hunt ends where it is (the food gathered is
   * kept; no cook) and the bot walks home. It used to pause where it stood until dawn, out in the open for the night.
   */
  private duskEnd(job: FoodJob): void {
    this.job = undefined;
    const r = { ...job.result(), ok: false, reason: 'dusk' };
    this.last = r;
    this.stats.finished++;
    this.nextTry = this.now() + RETRY_MS;
    this.d.log?.info(`food chore: the day is over, the hunt stops after ${plural(r.gained, 'item')} from ${plural(r.killed, 'kill')}; going home`);
    // after this arbitration (wants() runs inside it): the home return is a process of its own
    queueMicrotask(() => this.d.afterJob?.());
  }

  /**
   * The raw fish a `!fish` caught: cooked at home by the smelter's rules (a cooker of its own, the fuel out of the chests),
   * elsewhere in a cooker near that holds nobody's things. What came of it in words; what stays raw waits for the next
   * cook at home.
   */
  async cookCaught(cancelled: () => boolean): Promise<string | undefined> {
    const d = this.d;
    const smelt = d.cooker.canCook() || (d.fuelHome?.() ?? false) ? d.smeltCook?.({ typed: false }) : undefined;
    let r: CookResult | undefined;
    if (smelt) {
      if (!(await smelt.run(cancelled))) return undefined;
      r = smelt.result().cook;
    } else if (d.cooker.canCook()) r = await d.cooker.cook({ near: COOK_NEAR, skipForeign: true, nearWalk: true }, cancelled);
    if (cancelled()) return undefined;
    const cooked = Object.entries(r?.cooked ?? {}).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`);
    const why = rawKeptWhy(d, r);
    if (why) this.cookLater = true;
    return [cooked.length ? `cooked ${cooked.join(', ')}` : '', why ? keptLine(rawFishCount(d.inventory.slots), why) : ''].filter(Boolean).join('; ') || undefined;
  }

  /** Drop the current attempt (a `!food` / `!cook` from the owner replaces it). */
  drop(): void {
    if (!this.job) return;
    this.job = undefined;
    this.token++;
    if (this.controlled) this.d.cancel();
  }

  protected run(t: number): void {
    const job = this.job;
    if (!job) return;
    void job.run(this.d, () => t !== this.token || this.job !== job).then(
      (over) => {
        if (!over || this.job !== job) return;
        this.end(job);
      },
      (err: unknown) => {
        this.d.log?.warn(`food chore: ${err instanceof Error ? err.message : String(err)}`);
        if (this.job === job) this.end(job);
      },
    );
  }

  private end(job: FoodJob): void {
    this.job = undefined;
    const r = job.result();
    this.last = r;
    this.stats.finished++;
    if (job.opts.later) {
      // (no back-off: the cook found nothing to hunt for)
      const n = Object.values(r.cook?.cooked ?? {}).reduce((a, b) => a + b, 0);
      this.d.log?.info(`food chore: the later cook: ${n > 0 ? `cooked ${Object.entries(r.cook!.cooked).map(([k, v]) => `${v} ${k}`).join(', ')}` : `nothing cooked (${r.kept ?? r.cook?.reason ?? 'no cook'})`}`);
      this.d.afterJob?.();
      return;
    }
    // Track RF27: the fish kept raw said in one line, and cooked when the chore is next at home
    if (r.kept && job.opts.fish) {
      this.cookLater = true;
      this.d.say?.(`food: ${keptLine(rawFishCount(this.d.inventory.slots), r.kept)}`);
    }
    this.nextTry = this.now() + (r.gained === 0 ? NOTHING_FOUND_BACKOFF_MS : RETRY_MS);
    if (r.gained === 0) this.stats.nothingFound++;
    this.d.log?.info(`food chore: done, ${plural(r.gained, 'item')} from ${r.fished !== undefined ? `fishing (${r.fished})` : plural(r.killed, 'kill')} (${r.reason})${r.cook ? `, cook ${r.cook.reason}` : ''}`);
    this.d.afterJob?.();
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override reset(): void {
    this.job = undefined;
  }

  behaviour(): string {
    return this.job ? `${this.job.line(this.d)} (auto)` : 'food (auto)';
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}

/** Builds the chore and starts `!food` / `!cook` jobs. */
export class FoodController {
  readonly chore: FoodChore;
  private readonly log: Logger;
  readonly d: FoodDeps;

  /** the breeding chore (when a breeder is wired). */
  readonly breedChore: BreedChore | undefined;

  constructor(d: FoodDeps) {
    this.d = d;
    this.log = d.log ?? silentLogger;
    this.chore = d.processes.add(new FoodChore(d));
    this.breedChore = d.breeder ? d.processes.add(new BreedChore(d, this.chore)) : undefined;
  }

  /** `!food [n] [pen]` (`pens` lets the hunt take penned animals down to 2 adults of a kind). */
  food(n: number, pens = false): FoodProcess {
    this.chore.drop();
    this.breedChore?.drop();
    this.log.info(`food: gathering ${n} food items${pens ? ' (pens too)' : ''}`);
    return this.d.processes.add(new FoodProcess(this.d, new FoodJob(n, { hunt: true, cook: true, pens })));
  }

  /** `!breed [type] [n]`; `area`: where the command's check found the pairs (Track RF6: the known pen too). */
  breed(kind: string | undefined, pairs: number, area?: BreedArea): BreedProcess | undefined {
    if (!this.d.breeder) return undefined;
    this.chore.drop();
    this.breedChore?.drop();
    this.log.info(`breed: ${pairs} pair(s) of ${kind ?? 'any kind'}${area?.pen ? ` in the pen ${area.pen.id}` : ''}`);
    const where = area ? { center: area.center, radius: area.radius, ...(area.pen ? { pen: area.pen } : {}) } : { center: this.d.position(), radius: BREED_RADIUS };
    return this.d.processes.add(new BreedProcess(this.d, { kind, pairs, ...where }));
  }

  /** `!cook`. */
  /** `away` (Track RF62): home is too far to walk: the cook near the bot only (COOK_NEAR), no walk home for a furnace. */
  cook(away = false): FoodProcess {
    this.chore.drop();
    this.breedChore?.drop();
    return this.d.processes.add(new FoodProcess(this.d, new FoodJob(0, { hunt: false, cook: true, ...(away ? { away: true } : {}) })));
  }

  dispose(): void {
    this.d.processes.stop(this.chore);
    if (this.breedChore) this.d.processes.stop(this.breedChore);
  }
}

// ---- breeding ------------------------------------------------------------------------------

export interface BreedJobOptions {
  kind: string | undefined;
  pairs: number;
  center: Vec3;
  radius: number;
  pen?: Pen | undefined;
}

const NO_BREED: Omit<BreedResult, 'ok' | 'reason'> = { kind: undefined, fed: 0, pairs: 0, babies: 0, refused: 0, ms: 0 };

function mergeBreed(a: BreedResult | undefined, b: BreedResult): BreedResult {
  if (!a) return b;
  // the food used adds up over the parts of a job (the end line says the whole job's)
  const used = { ...a.used };
  for (const [k, n] of Object.entries(b.used ?? {})) used[k] = (used[k] ?? 0) + n;
  return { ...b, kind: b.kind ?? a.kind, fed: a.fed + b.fed, pairs: a.pairs + b.pairs, babies: a.babies + b.babies, refused: a.refused + b.refused, ms: a.ms + b.ms, ok: a.ok || b.ok, used };
}

/**
 * Decision 0150: a `!breed` job's result. Track RF31 (Realm check 31: `job breed failed` with the body `behind (fed 0,
 * pairs 0)` after `none fed this time: 2 sheep behind the crowded gate`): a run the crowded gate kept out is done (it
 * chose to keep the animals in), as docs/food.md says; the food it could not put in the hand is said as such. The rest
 * as the result's old shape read (events/jobs.ts outcomeOf).
 */
export function breedOutcome(r: BreedResult): JobResult {
  const counts = ` (fed ${r.fed}, pairs ${r.pairs})`;
  if (r.reason === 'behind') return done(`none fed this time: ${r.behind ?? 'the pen gate stayed crowded'}`, { got: r.pairs });
  if (r.reason === 'no_hand') return failed(`the ${breedFoodOf(r.kind ?? '')[0] ?? 'food'} could not be put in the hand (the hotbar move was refused)${counts}`);
  if (r.ok) return done(`${r.reason}${counts}`);
  if (r.reason === 'interrupted') return isStopReason(r.reason) ? stopped(r.reason) : { state: 'cancelled', why: r.reason };
  return failed(`${reasonWords(r.reason, 'failed')}${counts}`);
}

/** `!breed [type] [n]`: a user process around Breeder.breed; after a pause it goes on with the pairs left. */
export class BreedProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'breed';
  readonly result: Promise<BreedResult>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: BreedResult) => void;
  private sum: BreedResult | undefined;
  private readonly d: FoodDeps;
  readonly opts: BreedJobOptions;

  constructor(d: FoodDeps, opts: BreedJobOptions) {
    super();
    this.d = d;
    this.opts = opts;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, breedOutcome);
  }

  get priority(): number {
    return PRIORITY.user;
  }

  /** Track RF62: where the job first ran (no walk home after a breed started far from home: it was sent there). */
  private from: Vec3 | undefined;

  protected run(t: number): void {
    if (!this.from && this.d.position) this.from = { ...this.d.position() };
    const breeder = this.d.breeder;
    if (!breeder) {
      this.finish();
      this.resolve({ ...NO_BREED, ok: false, reason: 'no_pair', kind: this.opts.kind });
      return;
    }
    const left = this.opts.pairs - (this.sum?.pairs ?? 0);
    void breeder.breed({ ...this.opts, kind: this.opts.kind ?? this.sum?.kind, pairs: Math.max(1, left) }, () => t !== this.token).then(
      (r) => {
        if (t !== this.token) {
          if (r.fed > 0) this.sum = mergeBreed(this.sum, { ...r, babies: 0 });
          return;
        }
        this.sum = mergeBreed(this.sum, r);
        this.finish();
        this.resolve(this.sum);
        this.d.afterJob?.(this.from);
      },
      (err: unknown) => {
        this.d.log?.warn(`breed: ${err instanceof Error ? err.message : String(err)}`);
        this.finish();
        this.resolve({ ...NO_BREED, ...this.sum, ok: false, reason: 'interrupted' });
      },
    );
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve({ ...NO_BREED, kind: this.opts.kind, ...this.sum, ok: false, reason: 'interrupted' });
  }

  behaviour(): string {
    const c = this.d.breeder?.current;
    return `breed ${this.sum?.pairs ?? 0}/${this.opts.pairs} pairs${c ? ` (feeding ${c.kind})` : ''}`;
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}

export interface BreedPlan {
  kind: string;
  adults: number;
  breedable: number;
  pairs: number;
}

/**
 * The breeding chore (auto, PRIORITY.chore, after the food chore): with `autoBreed` on and a `chorePen`
 * within 200 blocks, by day, with no user process and the food chore idle, once per 10 minutes: walk to
 * the pen, then feed pairs of a kind that has fewer than 8 adults there (and 2+ breedable ones) and
 * whose food the bot carries, up to 8 adults. Registered once (persistent), never done.
 */
export class BreedChore extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'breed';
  private job: { pos: Vec3 } | undefined;
  private lastCheck = -Infinity;
  /** No new attempt before this time (ms, deps.now()). */
  nextTry = -Infinity;
  readonly stats = { checks: 0, started: 0, finished: 0, skipped: 0 };
  last: BreedResult | undefined;
  /** Why the last check did not start (status). */
  lastWhy = '';
  private readonly now: () => number;
  private readonly d: FoodDeps;
  private readonly food: FoodChore;
  /** the pen's area, seen before "no animals in the pen" counts. */
  private readonly watch: AreaWatch;
  /** the last pass ended without the pen seen (it looks again soon, not in 10 minutes). */
  private unseenEnd = false;

  constructor(d: FoodDeps, food: FoodChore) {
    super();
    this.d = d;
    this.food = food;
    this.persistent = true;
    this.now = d.now ?? (() => performance.now());
    this.watch = new AreaWatch(d.view, { now: this.now });
  }

  get priority(): number {
    return PRIORITY.chore;
  }

  get running(): boolean {
    return this.job !== undefined;
  }

  /** The pen's area as the bot sees it now (world/seen.ts). */
  lookAtPen(pos: Vec3): AreaLook {
    return this.watch.look(pos, BREED_LOOK);
  }

  /**
   * What the pen offers now (the pen seen: the tracker; else the herd mark of its cell), or why nothing; undefined:
   * the pen is not seen and no herd is remembered there, so nothing can be said before the bot looks.
   */
  plan(pos: Vec3, seen = true): BreedPlan | string | undefined {
    const d = this.d;
    const breeder = d.breeder;
    if (!breeder) return 'no breeder';
    const slots = d.inventory.slots;
    const pen = d.chorePen?.();
    const counts = new Map<string, { adults: number; breedable: number }>();
    if (pen && d.entities && seen) {
      for (const [k, list] of breeder.candidates({ center: pos, radius: 16, pen })) counts.set(k, { adults: 0, breedable: list.length });
      for (const e of d.entities().values()) {
        const k = foodKindOf(e.type);
        if (!k || isPlayerEntity(e) || d.hunter.isBaby(e.runtimeId)) continue;
        if (Math.hypot(e.pos.x - pos.x, e.pos.z - pos.z) > 16 || d.penOf?.(e)?.id !== pen.id) continue;
        const c = counts.get(k) ?? { adults: 0, breedable: 0 };
        c.adults++;
        counts.set(k, c);
      }
    } else {
      const m = d.herds?.store.get(Math.floor(pos.x) >> 4, Math.floor(pos.z) >> 4);
      if (!m) return seen ? 'the pen is not in view and no herd is remembered there' : undefined;
      for (const [k, c] of Object.entries(m.penned)) counts.set(k, { adults: c.adults, breedable: c.adults });
    }
    let best: BreedPlan | undefined;
    const why: string[] = [];
    for (const [kind, c] of counts) {
      const food = breedItemCount(slots, kind);
      if (c.adults >= BREED_TARGET) why.push(`${kind} ${c.adults} adults (${BREED_TARGET} wanted)`);
      else if (c.breedable < 2) why.push(`${kind} ${c.breedable} breedable`);
      else if (food < 2) why.push(`no ${breedFoodOf(kind).slice(0, 2).join(' or ')} for the ${kind}s`);
      else {
        const pairs = Math.max(1, Math.min(Math.floor(c.breedable / 2), BREED_TARGET - c.adults, Math.floor(food / 2)));
        if (!best || c.adults < best.adults) best = { kind, adults: c.adults, breedable: c.breedable, pairs };
      }
    }
    return best ?? (why.length ? why.join(', ') : NO_ANIMALS);
  }

  override wants(): boolean {
    if (this.job) return this.d.isDay();
    const now = this.now();
    if (now - this.lastCheck < CHECK_MS || now < this.nextTry) return false;
    this.lastCheck = now;
    const d = this.d;
    if (!d.settings.get('autoBreed') || !d.breeder) return false;
    const pos = parseChorePen(d.settings.get('chorePen'));
    if (!pos) return false;
    if (!d.isDay() || d.processes.userProcesses().length > 0 || this.food.running) return false;
    this.stats.checks++;
    const me = d.position();
    const far = Math.hypot(pos.x - me.x, pos.z - me.z);
    const skip = (why: string): boolean => {
      this.lastWhy = why;
      this.stats.skipped++;
      this.nextTry = now + BREED_PERIOD_MS;
      d.log?.info(`breed chore: ${why}; next look in 10 min`);
      return false;
    };
    if (far > HERD_RANGE) return skip(`the pen is ${plural(Math.round(far), 'block')} away (more than ${HERD_RANGE})`);
    const look = this.lookAtPen(pos);
    // "no animals in the pen" only for a pen the bot has seen (world/seen.ts); the herd mark of its cell else
    const p = this.plan(pos, look.seen);
    if (p === undefined || (typeof p === 'string' && !look.seen && look.settling)) {
      const why = look.seen ? '' : look.why;
      // in view and its animals still coming, or near: look again at the next check; away and nothing known: walk there
      if ((!look.seen && look.settling) || far <= BREED_NEAR) {
        const line = this.watch.waitLine(`looking at the pen (${why})`);
        if (line) d.log?.info(`breed chore: ${line}`);
        this.lastWhy = `looking at the pen (${why})`;
        return false;
      }
      this.job = { pos };
      this.stats.started++;
      this.lastWhy = '';
      d.log?.info(`breed chore: the pen is not seen (${why}) and no herd is remembered there: walking there to look`);
      return true;
    }
    if (typeof p === 'string') {
      if (p === NO_ANIMALS) d.say?.(`breed: no animals in the pen at ${d.settings.get('chorePen')}; I look again in 10 min (lead two of a kind into it)`);
      return skip(p);
    }
    this.job = { pos };
    this.stats.started++;
    this.lastWhy = '';
    d.log?.info(`breed chore: ${p.kind} ${p.adults} adults in the pen (fewer than ${BREED_TARGET}), feeding ${p.pairs} pair(s)`);
    return true;
  }

  /** Drop the current attempt (a command replaces it). */
  drop(): void {
    if (!this.job) return;
    this.job = undefined;
    this.token++;
    if (this.controlled) this.d.cancel();
  }

  protected run(t: number): void {
    const job = this.job;
    if (!job) return;
    const cancelled = (): boolean => t !== this.token || this.job !== job;
    this.unseenEnd = false;
    const go = async (): Promise<BreedResult | undefined> => {
      const d = this.d;
      const me = d.position();
      const far = Math.hypot(job.pos.x - me.x, job.pos.z - me.z);
      if (far > BREED_NEAR) {
        await d.hunter.walkTo(job.pos, 3, Math.max(600, Math.ceil(far * 15)));
        if (cancelled()) return undefined;
        await d.waitTicks?.(20);
        if (cancelled()) return undefined;
      }
      // the pen seen before its count says anything (the tracker catches up after the walk)
      let look = this.lookAtPen(job.pos);
      for (let i = 0; !look.seen && i < BREED_LOOK_WAITS && d.waitTicks; i++) {
        await d.waitTicks(10);
        if (cancelled()) return undefined;
        look = this.lookAtPen(job.pos);
      }
      // at the pen: only its own animals (a chorePen that finds no fenced pen breeds nothing: it used to feed
      // whatever stood near the point, wild animals included)
      const pen = d.chorePen?.();
      if (!pen) {
        this.lastWhy = noPenLine(d.settings.get('chorePen'));
        return { ...NO_BREED, ok: false, reason: 'no_pair' };
      }
      const p = this.plan(job.pos, look.seen);
      if (p === undefined || (typeof p === 'string' && !look.seen)) {
        this.unseenEnd = true;
        this.lastWhy = `the pen is not seen yet (${look.seen ? 'no herd remembered' : look.why})`;
        return { ...NO_BREED, ok: false, reason: 'no_pair' };
      }
      if (typeof p === 'string') {
        this.lastWhy = p;
        return { ...NO_BREED, ok: false, reason: 'no_pair' };
      }
      return d.breeder!.breed({ kind: p.kind, pairs: p.pairs, center: job.pos, radius: 16, pen }, cancelled);
    };
    void go().then(
      (r) => {
        if (!r || cancelled()) return;
        this.end(r);
      },
      (err: unknown) => {
        this.d.log?.warn(`breed chore: ${err instanceof Error ? err.message : String(err)}`);
        if (this.job === job) this.end(undefined);
      },
    );
  }

  private end(r: BreedResult | undefined): void {
    this.job = undefined;
    this.last = r;
    this.stats.finished++;
    // a pass that could not see the pen says nothing about it: the next look comes soon
    this.nextTry = this.now() + (this.unseenEnd ? RETRY_MS : BREED_PERIOD_MS);
    this.unseenEnd = false;
    this.d.log?.info(`breed chore: done, ${r ? `${r.pairs} pair(s), ${r.babies} baby(ies) (${r.reason})` : 'error'}`);
    this.d.afterJob?.();
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override reset(): void {
    this.job = undefined;
  }

  behaviour(): string {
    const c = this.d.breeder?.current;
    return this.job ? `breeding${c ? ` ${c.kind}` : ''} (auto)` : 'breed (auto)';
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}
