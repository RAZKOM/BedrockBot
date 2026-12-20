// Track LT1 (docs/light.md): `!light` in survival. Plan the torches from the blocks the bot knows (plan.ts), get them
// (carried, crafted from the coal or charcoal and sticks carried, then the carried boxes and the home chests:
// `getTorches`), then walk to each torch's cell and place it, the nearest next. A resume plans again from the world as
// it is (the torches placed so far light their part). Up to ROUNDS rounds: a torch the walk or the click could not
// place is planned again from another cell when one lights the same spots. It ends with the spots still dark (the ones
// no torch lit) and why.
//
// Track RF26 (Realm check 27):
//   seen      a cell the bot has not loaded is neither taken nor lit: a torch over one is walked to (the walk loads it)
//             and read then, and every plan is made over the area loaded: the job walks into range of a part not
//             loaded first (SEE_WALKS walks at most), else it ends partly done with the columns it did not see. It never
//             says "no dark spawn spot left" over cells it has not read (the castle: every torch "taken", 0 dark after
//             a walk home for torches, `done` with nothing placed)
//   no dig    every walk of the job digs nothing, places nothing (allowBreak, allowPlace and digWay off): the area is
//             someone's build (the castle's west side lost 24 blocks to the dig way's walks to its tower tops)
//   reach     a torch's walk is probed first (reach.ts probePath, no dig, bounded): none means out of reach at once, and
//             each walk is capped in time and way; a cell out of reach, and the cells round it, are not planned again
//             this job (`out of reach`)
//   refused   a torch the server refused: its cell, and that support's block for that kind of torch, are not planned
//             again this job (the planner takes a neighbour); the end line says how many and why spots stay dark
//
// Track RF28 (Realm check 28):
//   bound     the probe is the walk's own: the walk's bound (`spotBound`, as GotoOptions.maxWay) and no fall that hurts
//             (the walks take none either, LIGHT_WALK). Unbounded, the probe searched the castle's hill to its 40 000
//             nodes and said `partial` for 34 of 34 spots in its tower tops; the walks then planned with the falls that
//             hurt and 3 of them walked 99 to 193 blocks in 19 to 38 s. Bounded it is exhaustive within the bound: `none`
//             in well under a second. And each walk is capped in blocks walked (`maxWalk`), not only per plan
//   craft     the torches the preview counted are crafted from the coal or charcoal and sticks carried before the first
//             walk (the castle's 16 were crafted after its 487-block walk); a fetch from home still waits for the plan
import type { Vec3 } from '../../world/types.ts';
import type { PlaceOptions } from '../place/place.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { GotoOptions } from '../types.ts';
import { computeLight, type BlockAt } from './model.ts';
import { planLight, type LightPlan, type PlanInput, type TorchSpot } from './plan.ts';

/** Plan, get, place: at most this many times (each round's leftovers planned again). */
export const ROUNDS = 3;
/** How near the bot must stand to place a torch (blocks, eye to the cell). */
export const TORCH_REACH = 4;
/** Walks into range of the part of the area not loaded, before a plan (each to the nearest column not loaded). */
export const SEE_WALKS = 4;
/** A walk into range ends this near the column not loaded (feet to the point; the chunks round it load). */
export const SEE_RANGE = 8;
/** A cell this near (each axis) to a cell out of reach is not planned again this job: its stands are as far. */
export const OUT_NEAR = 2;
/** A torch's walk: at most this many ticks (5 min: a walk back to an area left for the torches). */
export const SPOT_TICKS_MAX = 6000;
/** A torch's walk with a probed way: this many ticks over the way's own at a walk's pace. */
export const SPOT_TICKS_SLACK = 200;
/** Ticks a block of a walk (walking 4.3 blocks a second, round corners and up stairs: 8). */
export const SPOT_TICKS_A_BLOCK = 8;
/** A walk with no probed way: its bound (decision 0127 maxWay) is the straight line times this, plus SPOT_WAY_SLACK. */
export const SPOT_WAY_FACTOR = 3;
export const SPOT_WAY_SLACK = 24;

/** The light walks' rule: nothing dug, nothing placed, whatever the settings say (Track RF26, F2); no fall that hurts (Track RF28). */
export const LIGHT_WALK: Readonly<GotoOptions> = Object.freeze({ allowBreak: false, allowPlace: false, digWay: false, hurtFalls: false });
/**
 * Track RF29: a torch's walk ends at once when its plan does not reach the spot and ends more than this under it
 * (GotoOptions.partialUnder), and a probe's `partial` whose nearest end is that far under is `none`: the reach of the
 * hand (TORCH_REACH). Realm check 29: a tower top's walk went 110 blocks in 20 s and ended on the floor 15 under it.
 */
export const SPOT_UNDER = TORCH_REACH;
/** Track RF28: a walk is capped at this many times its bound in blocks walked (GotoOptions.maxWalk). */
export const SPOT_WALK_FACTOR = 1.25;

export interface LightArea { min: Vec3; max: Vec3 }

/** A bounded walking plan to a goal: found (its length), none (no way: an exhaustive search), or partial (cut, unloaded). */
export type ProbeVerdict = { status: 'found'; blocks: number } | { status: 'none' } | { status: 'partial' };

export interface LightJobDeps {
  blockAt: BlockAt;
  /** World chunks' topY (a roof over the area). */
  columnTop(x: number, z: number): number | undefined;
  position(): Vec3 | undefined;
  /** Cells a torch must not go now (a player stands there, a build site), with why. */
  avoid?(p: Vec3): string | undefined;
  /**
   * The columns of `area` not loaded now (the bot has not got them, or dropped them walking away), and the one nearest
   * the bot; none: the area is loaded.
   */
  unloaded?(area: LightArea): { columns: number; at: { x: number; z: number } } | undefined;
  /**
   * A walking plan from `from` (no dig, no place, no fall that hurts) within `maxWay` blocks of flat walking (the walk's
   * bound, Track RF28); undefined: none tried (the walk is capped all the same).
   */
  probe?(goal: NavGoal, from: Vec3, maxWay: number): Promise<ProbeVerdict>;
  goto(goal: NavGoal, opts: GotoOptions): Promise<{ ok: boolean; reason?: string }>;
  place(p: Vec3, opts: PlaceOptions): Promise<{ ok: boolean; reason?: string }>;
  /** Torches in the inventory. */
  carried(): number;
  /** Get torches until `n` are carried (craft from what is carried, then boxes, home); why not, when short. */
  getTorches(n: number, cancelled: () => boolean): Promise<string | undefined>;
  /** Track RF28: craft torches up to `n` carried from the materials carried only (no walk); why not, when it failed. */
  craftCarried?(n: number, cancelled: () => boolean): Promise<string | undefined>;
  log?: { info(m: string): void };
}

export interface LightEnd {
  placed: number;
  /** Torches the first plan wanted. */
  planned: number;
  /** Spots dark at night at the start and at the end (of the area seen). */
  darkBefore: number;
  darkAfter: number;
  /** Columns of the area not loaded at the end: nothing is said lit or dark there. */
  unseen?: number;
  /** Torch cells skipped as out of reach on foot (no way without digging or placing, or the walk's cap). */
  outOfReach?: number;
  /** Torch clicks the server refused. */
  refused?: number;
  /** Why it ended short (no torches, the walk failed, ...). */
  why?: string;
  ms: number;
}

const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);
const AIR = /^(minecraft:)?(air|cave_air)$/;
const plural = (n: number, w: string, ws = `${w}s`): string => `${n} ${n === 1 ? w : ws}`;

/** The plan of an area from the world as the deps show it. */
export function planArea(deps: Pick<LightJobDeps, 'blockAt' | 'columnTop'> & { avoid?: PlanInput['avoid'] }, area: LightArea): LightPlan {
  const grid = computeLight(deps.blockAt, area, { columnTop: (x, z) => deps.columnTop(x, z) });
  return planLight({ blockAt: deps.blockAt, box: area, grid, ...(deps.avoid ? { avoid: deps.avoid } : {}) });
}

/** The torches in walking order: the nearest first from `from` (each next from the last). */
export function walkOrder(spots: readonly TorchSpot[], from: Vec3 | undefined): TorchSpot[] {
  const left = [...spots];
  const out: TorchSpot[] = [];
  let at = from ?? left[0]?.p;
  while (left.length && at) {
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < left.length; i++) {
      const p = left[i]!.p;
      const dd = (p.x - at.x) ** 2 + (p.y - at.y) ** 2 * 4 + (p.z - at.z) ** 2; // a floor up or down costs more
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    }
    const s = left.splice(best, 1)[0]!;
    out.push(s);
    at = s.p;
  }
  return out;
}

/** The bound of a walk to `p` with no probed way (blocks of flat walking): the straight line times SPOT_WAY_FACTOR, plus SPOT_WAY_SLACK. */
export function spotBound(from: Vec3 | undefined, p: Vec3): number {
  const straight = from ? Math.hypot(p.x + 0.5 - from.x, p.y - from.y, p.z + 0.5 - from.z) : 64;
  return Math.ceil(straight * SPOT_WAY_FACTOR + SPOT_WAY_SLACK);
}

/**
 * How a torch's walk is capped: by its probed way, else by the straight line (Track RF26, F2); in blocks walked too
 * (Track RF28: `maxWalk`, the bound times SPOT_WALK_FACTOR).
 */
export function spotWalk(from: Vec3 | undefined, p: Vec3, probe: ProbeVerdict | undefined): GotoOptions {
  if (probe?.status === 'found') {
    const way = Math.ceil(probe.blocks * 1.5 + SPOT_WAY_SLACK);
    return { ...LIGHT_WALK, timeoutTicks: Math.min(SPOT_TICKS_MAX, SPOT_TICKS_SLACK + Math.ceil(probe.blocks * SPOT_TICKS_A_BLOCK)), maxWay: way, maxWalk: Math.ceil(way * SPOT_WALK_FACTOR), partialUnder: SPOT_UNDER };
  }
  const way = spotBound(from, p);
  return { ...LIGHT_WALK, timeoutTicks: Math.min(SPOT_TICKS_MAX, SPOT_TICKS_SLACK + way * SPOT_TICKS_A_BLOCK), maxWay: way, maxWalk: Math.ceil(way * SPOT_WALK_FACTOR), partialUnder: SPOT_UNDER };
}

/**
 * Track RF63: of the cells a torch was clicked into, those holding one now (a torch or a wall torch); a cell not loaded
 * counts as its click said.
 */
export function placedByWorld(tried: readonly { p: Vec3; ok: boolean }[], nameAt: (p: Vec3) => string | undefined): number {
  let n = 0;
  for (const t of tried) {
    const name = nameAt(t.p);
    if (name === undefined ? t.ok : /^(minecraft:)?(wall_)?torch$/.test(name)) n++;
  }
  return n;
}

export class LightJob {
  /** Torches placed by this job (all rounds, all resumes). */
  placed = 0;
  /**
   * Track RF63: every cell a torch was clicked into, and whether the click said so; the end counts them by the world
   * (Realm check 59: a place the bow interrupted went in on the server and the line said 2 of 3).
   */
  private readonly tried = new Map<string, { p: Vec3; ok: boolean }>();
  planned: number | undefined;
  darkBefore: number | undefined;
  /** The last plan's numbers (for status). */
  last: { torches: number; dark: number } | undefined;
  /** Columns not loaded at the last plan. */
  unseen = 0;
  /** Cells the server refused a torch in, and the supports (`kind block`) it refused one on (Track RF26, F3). */
  readonly refusedCells = new Set<string>();
  readonly refusedOn = new Set<string>();
  refused = 0;
  /** Cells out of reach on foot (Track RF26, F2). */
  readonly outCells: Vec3[] = [];
  /** Torch cells that stayed unread after a walk to them. */
  unreadSpots = 0;
  /** The walks to see the area gave up (it stayed not loaded). */
  private seeGaveUp = false;
  private t0: number | undefined;
  private readonly deps: LightJobDeps;
  readonly area: LightArea;
  private readonly now: () => number;
  /** Track RF28: the torches the preview counted (crafted from what is carried before the first walk). */
  private readonly expect: number | undefined;
  private craftedFirst = false;

  constructor(deps: LightJobDeps, area: LightArea, now: () => number = Date.now, expect?: number) {
    this.deps = deps;
    this.area = area;
    this.now = now;
    this.expect = expect;
  }

  /** `3 of 12 torches placed` */
  progress(): string {
    return `${this.placed} of ${this.planned ?? '?'} torch${this.planned === 1 ? '' : 'es'} placed`;
  }

  /** Where a torch must not go this job: the deps' cells, a refused cell or support, a cell by one out of reach. */
  private readonly avoid = (p: Vec3, spot?: Pick<TorchSpot, 'kind' | 'support'>): string | undefined => {
    if (this.refusedCells.has(key(p))) return 'refused by the server';
    if (spot) {
      const b = this.deps.blockAt(spot.support);
      if (b && this.refusedOn.has(`${spot.kind} ${bare(b.name)}`)) return 'refused by the server';
    }
    if (this.outCells.some((o) => Math.abs(o.x - p.x) <= OUT_NEAR && Math.abs(o.y - p.y) <= OUT_NEAR && Math.abs(o.z - p.z) <= OUT_NEAR)) return 'out of reach';
    return this.deps.avoid?.(p);
  };

  /**
   * The plan of the area, from the area loaded: a part not loaded is walked near first (SEE_WALKS walks at most); what
   * stays not loaded is counted (`unseen`), never taken for lit.
   */
  private async planSeen(cancelled: () => boolean): Promise<LightPlan> {
    const d = this.deps;
    for (let walks = 0; ; walks++) {
      const u = d.unloaded?.(this.area);
      if (!u || u.columns === 0 || walks >= SEE_WALKS || this.seeGaveUp || cancelled()) {
        this.unseen = u?.columns ?? 0;
        // (walked near it SEE_WALKS times and still not loaded: not walked for again this job)
        if (u?.columns && walks >= SEE_WALKS) this.seeGaveUp = true;
        return planArea({ blockAt: d.blockAt, columnTop: (x, z) => d.columnTop(x, z), avoid: this.avoid }, this.area);
      }
      const me = d.position();
      const y = Math.max(this.area.min.y, Math.min(this.area.max.y, Math.floor(me?.y ?? this.area.min.y)));
      const p = { x: u.at.x + 0.5, y, z: u.at.z + 0.5 };
      d.log?.info(`light: ${plural(u.columns, 'column')} of the area not loaded: walking near ${u.at.x} ${y} ${u.at.z} to see them`);
      const g = await d.goto({ type: 'near', p, r: SEE_RANGE }, spotWalk(me, { x: u.at.x, y, z: u.at.z }, undefined));
      if (cancelled()) continue;
      if (!g.ok) {
        d.log?.info(`light: the walk to see ${u.at.x} ${y} ${u.at.z} failed (${g.reason ?? 'no way'})`);
        walks = SEE_WALKS - 1; // the last look, no other walk
      }
    }
  }

  /** Walk into reach of a torch's cell; 'out' when no walk without digging gets there (probed, or the capped walk failed). */
  private async reach(s: TorchSpot, cancelled: () => boolean): Promise<'ok' | 'out' | 'cancelled'> {
    const d = this.deps;
    const goal: NavGoal = { type: 'getToBlock', p: s.p, reach: TORCH_REACH };
    const from = d.position();
    // a cell not loaded is not probed: the walk loads it. Track RF28: within the walk's own bound
    const bound = spotBound(from, s.p);
    const pr = from && d.probe && d.blockAt(s.p) ? await d.probe(goal, from, bound) : undefined;
    if (cancelled()) return 'cancelled';
    if (pr?.status === 'none') {
      d.log?.info(`light: ${s.p.x} ${s.p.y} ${s.p.z} is out of reach on foot (no way within ${bound} blocks without digging, placing or a fall that hurts)`);
      return 'out';
    }
    const g = await d.goto(goal, spotWalk(from, s.p, pr));
    if (cancelled()) return 'cancelled';
    if (g.ok) return 'ok';
    d.log?.info(`light: could not get to ${s.p.x} ${s.p.y} ${s.p.z} (${g.reason ?? 'no way'})`);
    return 'out';
  }

  /** Plan, get the torches, place them; again for what is left. Safe to run again after a pause. */
  async run(cancelled: () => boolean): Promise<LightEnd> {
    this.t0 ??= this.now();
    const d = this.deps;
    let why: string | undefined;
    // Track RF28: the preview's torches crafted from what is carried before any walk (the walk to see the area first)
    if (!this.craftedFirst && this.expect && d.craftCarried && d.carried() < this.expect) {
      this.craftedFirst = true;
      const short = await d.craftCarried(this.expect, cancelled);
      if (short) d.log?.info(`light: ${short}`);
    }
    let plan = await this.planSeen(cancelled);
    this.planned ??= plan.torches.length;
    this.darkBefore ??= plan.dark.length;
    for (let round = 0; round < ROUNDS && plan.torches.length && !cancelled(); round++) {
      this.last = { torches: plan.torches.length, dark: plan.dark.length };
      const need = plan.torches.length;
      if (d.carried() < need) {
        const short = await d.getTorches(need, cancelled);
        if (cancelled()) break;
        if (d.carried() === 0) {
          why = short ?? 'no torches';
          break;
        }
        if (short) why = short;
      }
      // short of torches: the ones that light the most first
      const have = Math.min(need, d.carried());
      const take = have < need ? [...plan.torches].sort((a, b) => b.lights - a.lights).slice(0, have) : plan.torches;
      let placedNow = 0;
      let newlyLeft = 0;
      let lastFail: string | undefined;
      for (const s of walkOrder(take, d.position())) {
        if (cancelled()) break;
        const here = d.blockAt(s.p);
        if (here && !AIR.test(here.name)) continue; // taken since the plan (a cell not loaded is walked to and read)
        const r = await this.reach(s, cancelled);
        if (r === 'cancelled') break;
        if (r === 'out') {
          this.outCells.push(s.p);
          newlyLeft++;
          lastFail = `${s.p.x} ${s.p.y} ${s.p.z} is out of reach on foot`;
          continue;
        }
        const now = d.blockAt(s.p);
        if (!now) {
          this.unreadSpots++;
          continue;
        }
        if (!AIR.test(now.name)) continue; // taken (read now that it is loaded)
        const sup = d.blockAt(s.support);
        if (!sup || AIR.test(sup.name)) continue; // its support gone: planned again from the world as it is
        const res = await d.place(s.p, { item: 'torch', face: s.face, jump: false, sneak: true });
        this.tried.set(key(s.p), { p: s.p, ok: res.ok || this.tried.get(key(s.p))?.ok === true });
        if (cancelled()) break;
        if (res.ok) {
          placedNow++;
          this.placed++;
        } else {
          this.refused++;
          this.refusedCells.add(key(s.p));
          this.refusedOn.add(`${s.kind} ${bare(sup.name)}`);
          newlyLeft++;
          lastFail = `the torch at ${s.p.x} ${s.p.y} ${s.p.z} did not go in (${res.reason ?? 'refused'})`;
          d.log?.info(`light: ${lastFail}: no ${s.kind} torch on ${bare(sup.name)} again this job`);
        }
      }
      if (cancelled()) break;
      plan = await this.planSeen(cancelled);
      // nothing placed and nothing new to leave out: another round plans the same
      if (placedNow === 0 && newlyLeft === 0) {
        why ??= lastFail;
        break;
      }
    }
    const after = cancelled() ? undefined : await this.planSeen(cancelled);
    this.placed = placedByWorld([...this.tried.values()], (q) => d.blockAt(q)?.name); // (Track RF63)
    const end: LightEnd = {
      placed: this.placed,
      planned: this.planned,
      darkBefore: this.darkBefore,
      darkAfter: after ? after.dark.length : (this.last?.dark ?? 0),
      ms: this.now() - this.t0,
    };
    if (this.unseen) end.unseen = this.unseen;
    const out = this.outCells.length;
    if (out) end.outOfReach = out;
    if (this.refused) end.refused = this.refused;
    // why spots stay dark, every cause the job knows (Track RF26: the Realm's end line gave none)
    const whys: string[] = [];
    if (why && !/out of reach on foot$|did not go in/.test(why)) whys.push(why);
    if (out) whys.push(`${out} out of reach on foot: \`instant\` places ${out === 1 ? 'it' : 'them'} if I am op'd`);
    if (this.refused) whys.push(`${this.refused} refused by the server (${[...this.refusedOn].join(', ')})`);
    if (after?.unlit.length) {
      const sk = Object.entries(after.skipped)
        .filter(([w]) => w !== 'taken' && w !== 'out of reach' && w !== 'refused by the server') // (said above)
        .map(([w, n]) => `${n} ${w}`)
        .join(', ');
      whys.push(`${plural(after.unlit.length, 'spot')} no torch may light${sk ? ` (${sk})` : ''}`);
    }
    if (this.unreadSpots) whys.push(`${plural(this.unreadSpots, 'torch cell')} not loaded after the walk to ${this.unreadSpots === 1 ? 'it' : 'them'}`);
    if (after?.torches.length && !whys.length) whys.push(`${plural(after.torches.length, 'more torch', 'more torches')} wanted`);
    if (whys.length && (end.darkAfter > 0 || this.unseen > 0)) end.why = whys.join('; ');
    return end;
  }
}
