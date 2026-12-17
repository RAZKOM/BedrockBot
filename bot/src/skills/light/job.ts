// Track LT1 (docs/light.md): `!light` in survival. Plan the torches from the blocks the bot knows (plan.ts), get them
// (carried, from the carried boxes and the home chests, crafted from coal or charcoal and sticks: `getTorches`), then
// walk to each torch's cell and place it, the nearest next. A resume plans again from the world as it is (the torches
// placed so far light their part). Up to ROUNDS rounds: a torch the walk or the click could not place is planned again
// from another cell when one lights the same spots. It ends with the spots still dark (the ones no torch lit).
import type { Vec3 } from '../../world/types.ts';
import type { PlaceOptions } from '../place/place.ts';
import type { NavGoal } from '../nav/goals.ts';
import { computeLight, type BlockAt } from './model.ts';
import { planLight, type LightPlan, type TorchSpot } from './plan.ts';

/** Plan, get, place: at most this many times (each round's leftovers planned again). */
export const ROUNDS = 3;
/** How near the bot must stand to place a torch (blocks, eye to the cell). */
export const TORCH_REACH = 4;

export interface LightArea { min: Vec3; max: Vec3 }

export interface LightJobDeps {
  blockAt: BlockAt;
  /** World chunks' topY (a roof over the area). */
  columnTop(x: number, z: number): number | undefined;
  position(): Vec3 | undefined;
  /** Cells a torch must not go now (a player stands there, a build site), with why. */
  avoid?(p: Vec3): string | undefined;
  goto(goal: NavGoal): Promise<{ ok: boolean; reason?: string }>;
  place(p: Vec3, opts: PlaceOptions): Promise<{ ok: boolean; reason?: string }>;
  /** Torches in the inventory. */
  carried(): number;
  /** Get torches until `n` are carried (boxes, home, the crafter); why not, when short. */
  getTorches(n: number, cancelled: () => boolean): Promise<string | undefined>;
  log?: { info(m: string): void };
}

export interface LightEnd {
  placed: number;
  /** Torches the first plan wanted. */
  planned: number;
  /** Spots dark at night at the start and at the end. */
  darkBefore: number;
  darkAfter: number;
  /** Why it ended short (no torches, the walk failed, ...). */
  why?: string;
  ms: number;
}

/** The plan of an area from the world as the deps show it. */
export function planArea(deps: Pick<LightJobDeps, 'blockAt' | 'columnTop' | 'avoid'>, area: LightArea): LightPlan {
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

export class LightJob {
  /** Torches placed by this job (all rounds, all resumes). */
  placed = 0;
  planned: number | undefined;
  darkBefore: number | undefined;
  /** The last plan's numbers (for status). */
  last: { torches: number; dark: number } | undefined;
  private t0: number | undefined;
  private readonly deps: LightJobDeps;
  readonly area: LightArea;
  private readonly now: () => number;

  constructor(deps: LightJobDeps, area: LightArea, now: () => number = Date.now) {
    this.deps = deps;
    this.area = area;
    this.now = now;
  }

  /** `3 of 12 torches placed` */
  progress(): string {
    return `${this.placed} of ${this.planned ?? '?'} torch${this.planned === 1 ? '' : 'es'} placed`;
  }

  /** Plan, get the torches, place them; again for what is left. Safe to run again after a pause. */
  async run(cancelled: () => boolean): Promise<LightEnd> {
    this.t0 ??= this.now();
    const d = this.deps;
    let why: string | undefined;
    let plan = planArea(d, this.area);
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
      let lastFail: string | undefined;
      for (const s of walkOrder(take, d.position())) {
        if (cancelled()) break;
        const here = d.blockAt(s.p);
        if (!here || !/^(minecraft:)?(air|cave_air)$/.test(here.name)) continue; // taken since the plan
        const g = await d.goto({ type: 'getToBlock', p: s.p, reach: TORCH_REACH });
        if (cancelled()) break;
        if (!g.ok) {
          lastFail = `could not get to ${s.p.x} ${s.p.y} ${s.p.z} (${g.reason ?? 'no way'})`;
          d.log?.info(`light: ${lastFail}`);
          continue;
        }
        const r = await d.place(s.p, { item: 'torch', face: s.face, jump: false });
        if (cancelled()) break;
        if (r.ok) {
          placedNow++;
          this.placed++;
        } else {
          lastFail = `the torch at ${s.p.x} ${s.p.y} ${s.p.z} did not go in (${r.reason ?? 'refused'})`;
          d.log?.info(`light: ${lastFail}`);
        }
      }
      if (cancelled()) break;
      plan = planArea(d, this.area);
      if (placedNow === 0) {
        why ??= lastFail;
        break;
      }
    }
    const after = cancelled() ? undefined : planArea(d, this.area);
    const end: LightEnd = {
      placed: this.placed,
      planned: this.planned,
      darkBefore: this.darkBefore,
      darkAfter: after ? after.dark.length : (this.last?.dark ?? 0),
      ms: this.now() - this.t0,
    };
    if (after?.torches.length && !why) why = `${after.torches.length} more torch${after.torches.length === 1 ? '' : 'es'} wanted`;
    if (why && end.darkAfter > 0) end.why = why;
    return end;
  }
}
