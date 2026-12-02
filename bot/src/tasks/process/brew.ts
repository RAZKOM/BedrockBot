// Decision 0163, docs/enchanting-brewing.md: `!brew` as a user process. The job: the plan (skills/brew/recipes.ts:
// the steps, the rounds of 3 bottles, what each takes), the stand (a waypoint's, else the nearest seen), what is short
// said in one line before anything moves, the ingredients and glass bottles out of the carried boxes or the chests at
// home, water bottles filled at water, the walk, the rounds at the stand (skills/brew/brewer.ts), staying there until
// every step has brewed, and the bottles taken back.
import type { Logger } from '../../log.ts';
import type { RoundOutcome } from '../../skills/brew/brewer.ts';
import { BLAZE_POWDER, BREWING_STAND, BREW_TICKS, brewSteps, GLASS_BOTTLE, missingLine, planBrew, POTION, potionText, requestText, shortOf, STAND_BOTTLES, WATER, type BrewRequest, type BrewStep } from '../../skills/brew/recipes.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import type { NearWalk } from '../../skills/nav/nearway.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { counted, failed, type JobResult } from './result.ts';
import type { Progress } from './watchdog.ts';

/** Stands this near the bot (or 8 of a waypoint) are found. */
export const STAND_NEAR = 48;
export const WAYPOINT_NEAR = 8;

export interface BrewJobRequest extends BrewRequest {
  /** A waypoint by the stand. */
  at?: string;
}

export interface BrewDeps {
  inventory: { readonly slots: readonly (ItemStack | null)[] };
  position(): Vec3;
  find(name: string, origin: Vec3, radius: number): Vec3[];
  waypoint(name: string): Vec3 | undefined;
  available(name: string): { loose: number; boxes: number; home: number; homeInReach: boolean };
  fetch(name: string, n: number, o: { cancelled: () => boolean; home: boolean }): Promise<{ loose: number; why?: string | undefined }>;
  /** Fill `n` glass bottles at the nearest water (walks there): how many it filled, and why not more. */
  fillBottles(n: number, cancelled: () => boolean): Promise<{ filled: number; why?: string | undefined }>;
  /** A walk to within `reach` of `p` (bounded when `p` is near: nav/nearway.ts nearBlockBound): arrived, or why not. */
  walkTo(p: Vec3, reach: number): Promise<NearWalk>;
  inReach(p: Vec3, reach: number): boolean;
  brewer: {
    fuelKnown(at: Vec3): number | undefined;
    round(at: Vec3, steps: readonly BrewStep[], bottles: number, cancelled: () => boolean, onStep?: (done: number) => void): Promise<RoundOutcome>;
    readonly phase: string;
  };
  reach: number;
  cancel(): void;
  log?: Logger;
}

export interface BrewReport {
  ok: boolean;
  line: string;
  result: JobResult;
  made: number;
}

const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
const plural = (n: number, text: string): string => (n === 1 ? text : text.replace(/potion$/, 'potions').replace(/bottle$/, 'bottles'));

/** Plain stacks (never an enchanted one) of `item:aux`. */
export function carriedPotions(slots: readonly (ItemStack | null)[], item: string, aux: number): number {
  let n = 0;
  for (let i = 0; i < Math.min(36, slots.length); i++) {
    const s = slots[i];
    if (s?.name === item && s.metadata === aux && (s.enchants?.length ?? 0) === 0) n += s.count;
  }
  return n;
}

export class BrewJob {
  readonly req: BrewJobRequest;
  phase = 'starting';
  made = 0;
  steps = 0;
  brewer?: BrewDeps['brewer'];

  constructor(req: BrewJobRequest) {
    this.req = req;
  }

  line(): string {
    const at = this.brewer && this.brewer.phase !== 'idle' ? this.brewer.phase : this.phase;
    return `brew ${this.req.n} ${plural(this.req.n, requestText(this.req))}: ${at} (${this.made} made)`;
  }

  async run(d: BrewDeps, cancelled: () => boolean): Promise<BrewReport> {
    this.brewer = d.brewer;
    const t0 = Date.now();
    const what = plural(this.req.n, requestText(this.req));
    const steps = brewSteps(this.req);
    const product = steps[steps.length - 1]!.to;
    const before = carriedPotions(d.inventory.slots, product.item, product.aux);
    const madeNow = (): number => Math.max(0, carriedPotions(d.inventory.slots, product.item, product.aux) - before);
    const end = (why: string): BrewReport => {
      this.made = madeNow();
      const result = counted(this.made, this.req.n, why, what);
      return { ok: false, line: `brew: ${this.made > 0 ? `made ${this.made} of ${this.req.n} ${what}; ` : ''}${why}`, result, made: this.made };
    };
    // the stand
    this.phase = 'finding the brewing stand';
    let stand: Vec3 | undefined;
    if (this.req.at) {
      const wp = d.waypoint(this.req.at);
      if (!wp) return end(`no waypoint ${this.req.at} (!wp list shows them)`);
      stand = d.find(BREWING_STAND, wp, WAYPOINT_NEAR)[0];
      if (!stand) {
        this.phase = `walking to ${this.req.at}`;
        const w = await d.walkTo(wp, 3);
        if (!w.ok) return end(`could not get to the waypoint ${this.req.at}: ${w.why}`);
        if (cancelled()) return end('stopped');
        stand = d.find(BREWING_STAND, wp, WAYPOINT_NEAR)[0];
      }
      if (!stand) return end(`no brewing stand within ${WAYPOINT_NEAR} blocks of ${this.req.at}`);
    } else {
      stand = d.find(BREWING_STAND, d.position(), STAND_NEAR)[0];
      if (!stand) return end(`no brewing stand within ${STAND_NEAR} blocks that I can see: go near one, or name a waypoint by it (!brew ${this.req.potion.name.replace(/ /g, '_')} at <waypoint>)`);
    }
    // the plan, and what is short of it, before anything moves
    const carried = (item: string, aux: number): number => carriedPotions(d.inventory.slots, item, aux);
    const plan = planBrew(this.req, carried);
    const fuel = (d.brewer.fuelKnown(stand) ?? 0) >= plan.brews ? 0 : 1;
    const needs = new Map(plan.ingredients);
    if (fuel > 0) needs.set(BLAZE_POWDER, (needs.get(BLAZE_POWDER) ?? 0) + fuel);
    const have = (name: string): number => {
      const a = d.available(name);
      return a.loose + a.boxes + (a.homeInReach ? a.home : 0);
    };
    const short = shortOf({ ...plan, ingredients: needs }, have);
    const missing = missingLine(this.req, short);
    if (missing) {
      d.log?.info(`${missing}${fuel > 0 ? ' (one blaze powder is the stand\'s fuel)' : ''}`);
      return { ok: false, line: `${missing}${fuel > 0 && short.has(BLAZE_POWDER) ? '; one blaze powder is the fuel' : ''}`, result: failed(missing.replace(/^brew: /, '')), made: 0 };
    }
    // fetch what is not carried loose
    const fetchList: [string, number][] = [...needs];
    if (plan.fill > 0) fetchList.push([GLASS_BOTTLE, plan.fill]);
    for (const [name, n] of fetchList) {
      if ((d.available(name).loose ?? 0) >= n) continue;
      this.phase = `fetching ${n} ${name}`;
      const r = await d.fetch(name, n, { cancelled, home: d.available(name).homeInReach });
      if (cancelled()) return end('stopped');
      if (r.loose < n) return end(`could not get ${n} ${name} (${r.loose} carried)${r.why ? `: ${r.why}` : ''}`);
    }
    // water bottles
    if (plan.start === 0) {
      const want = this.req.n - carried(POTION, WATER);
      if (want > 0) {
        this.phase = `filling ${want} water bottle${want === 1 ? '' : 's'}`;
        const f = await d.fillBottles(want, cancelled);
        if (cancelled()) return end('stopped');
        if (f.filled < want) return end(`filled ${f.filled} of ${want} water bottles${f.why ? `: ${f.why}` : ''}`);
      }
    }
    // the stand
    if (!d.inReach(stand, d.reach)) {
      this.phase = `walking to the brewing stand at ${fmt(stand)}`;
      const w = await d.walkTo(stand, d.reach - 0.5);
      if (!w.ok) return end(`could not get to the brewing stand at ${fmt(stand)}: ${w.why}`);
      if (cancelled()) return end('stopped');
    }
    const run = steps.slice(plan.start);
    for (let r = 0; r < plan.rounds; r++) {
      const k = Math.min(STAND_BOTTLES, this.req.n - madeNow());
      if (k <= 0) break;
      this.phase = `bottles ${this.made + 1} to ${this.made + k} of ${this.req.n} at the brewing stand at ${fmt(stand)}`;
      const o = await d.brewer.round(stand, run, k, cancelled, (n) => {
        this.steps++;
        d.log?.info(`brew: step ${n} of ${run.length} done (${potionText(run[n - 1]!.to)})`);
      });
      this.made = madeNow();
      if (cancelled()) return end('stopped');
      if (!o.ok) {
        const why = o.why ?? (o.reason === 'open_failed' ? 'the brewing stand did not open: try again next to it' : o.reason === 'out_of_reach' ? 'the brewing stand is out of my reach' : `the brewing stand: ${o.reason ?? 'failed'}`);
        return end(`${why}${o.left ? `; the brewing stand kept ${o.left}` : ''}`);
      }
    }
    this.made = madeNow();
    if (this.made < this.req.n) return end(`the brewing stand gave fewer than asked (${this.made})`);
    const s = (Date.now() - t0) / 1000;
    const brews = run.length * plan.rounds;
    const fuelLeft = d.brewer.fuelKnown(stand);
    const line = `brew: ${this.made} ${what} in ${s.toFixed(0)} s (${brews} brew${brews === 1 ? '' : 's'} of ${BREW_TICKS / 20} s at the brewing stand at ${fmt(stand)}${fuelLeft !== undefined ? `; fuel left for ${fuelLeft}` : ''})`;
    return { ok: true, line, result: counted(this.made, this.req.n, '', what), made: this.made };
  }
}

export class BrewProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'brew';
  readonly result: Promise<BrewReport>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: BrewReport) => void;
  readonly job: BrewJob;
  private readonly d: BrewDeps;
  private readonly serial: <T>(fn: () => Promise<T>) => Promise<T>;

  constructor(d: BrewDeps, req: BrewJobRequest, serial: <T>(fn: () => Promise<T>) => Promise<T>) {
    super();
    this.d = d;
    this.serial = serial;
    this.job = new BrewJob(req);
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => r.result);
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    void this.serial(() => this.job.run(this.d, () => t !== this.token)).then(
      (r) => {
        if (t !== this.token) return;
        this.finish();
        this.resolve(r);
      },
      (err: unknown) => {
        const why = err instanceof Error ? err.message : String(err);
        this.d.log?.warn(`brew: ${why}`);
        this.finish();
        this.resolve({ ok: false, line: `brew: failed: ${why}`, result: failed(why), made: this.job.made });
      },
    );
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve({ ok: false, line: `brew: stopped (${this.job.made} made)`, result: failed('stopped', { got: this.job.made, wanted: this.job.req.n }), made: this.job.made });
  }

  behaviour(): string {
    return this.job.line();
  }

  /** Each brewed step and each bottle made is progress; a step's 20 s at the stand is the bot waiting on purpose. */
  stallSignal(): Progress {
    return { value: `${this.job.phase} ${this.job.steps} ${this.job.made}` };
  }

  waitingFor(): string | undefined {
    return this.d.brewer.phase.startsWith('brewing ') ? 'the brewing stand' : undefined;
  }

  status(): ProcessStatus {
    return { line: this.job.line() };
  }
}
