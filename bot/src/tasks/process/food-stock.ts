// docs/dev/food.md "A job's food stock", decision 0139: a long job never runs the bot out of food.
//
// The food chore starts only with no user process at all, and a long job (a build and its build-hold, a quarry, a
// loop of jobs) holds the chores for hours: on the Realm the bot ate its last beef while it built, and the chore ran
// only when the build stopped, at dusk. This process is the job's own refill. It is auto, ranked just over the user
// commands (PRIORITY.user + 2): when it wants the body the job is paused like any pre-emption (guard, night) and goes on
// afterwards. It wants it when
//   - `autoFood` is on and `foodStock` is over 0;
//   - user processes have run for LONG_JOB_MS without a break (a short command is never held up), and the one in
//     control is no flight, follow, come or portal (NEVER_PAUSES);
//   - the food carried (loose and in the carried boxes; the bad foods do not count) is under `foodStock`;
//   - the body stands on dry ground and no flight is in the air (`bodyBusy`);
//   - one of the steps can do something now.
// The steps, the cheapest first, each read the state again (a pre-emption runs them again from the start):
//   chests  with a home within STOCK_HOME_NEAR: the food the chest memory holds there, the most nutritious first, up to
//           STOCK_FILL x foodStock (skills/food/stock.ts stockTakes; the home logistics' withdrawal, which walks there);
//   cook    raw food carried and a furnace or smoker within COOK_NEAR of the bot (no furnace is set down for it);
//   hunt    still under the stock: a hunt by day with time to come back, from home within HUNT_HOME_START and with
//           walks to herds within HUNT_HOME_RADIUS of home (the chore's rules), then a cook where it can.
// A refill that leaves the stock short (nothing at home, night, nothing to hunt) is not tried again for STOCK_RETRY_MS;
// the job goes on, and the eater eats what is carried. "Nothing to hunt" near home counts only for an area the bot has
// seen (world/seen.ts): with home's area not seen the stock looks again at its next check instead. A hunt still under
// way at the end of the chore's day stops.
import { silentLogger, type Logger } from '../../log.ts';
import { rawFoodCounts } from '../../skills/food/finder.ts';
import { huntRefusal, LONG_JOB_MS, STOCK_AGAIN_MS, STOCK_FILL, STOCK_HOME_NEAR, STOCK_RETRY_MS, stockTakes, type StockTake } from '../../skills/food/stock.ts';
import { AreaWatch } from '../../world/seen.ts';
import { choreTrip, COOK_NEAR, FOOD_RADIUS, FoodJob, type FoodDeps } from './food.ts';
import { BaseProcess, PRIORITY, type ProcessStatus } from './manager.ts';

import { plural } from '../../chat/style.ts';
/** The user processes the stock never pauses (a flight in the air, the owner's own follow and come, a portal trip). */
export const NEVER_PAUSES: readonly string[] = ['fly', 'flight', 'follow', 'come', 'portal', 'fleefly'];
/** The stock looks at most this often (ms). */
const CHECK_MS = 1000;

export interface FoodStockDeps {
  /** The food commands' ports (hunter, cooker, inventory, position, processes, settings, the clock, home). */
  food: FoodDeps;
  /** Hunger points of the real food carried, loose and in the carried boxes. */
  points(): number;
  /** Food by name in the chests at home as the chest memory has it (loose and boxed). */
  homeFood(): ReadonlyMap<string, number>;
  /** Take `n` more of `name` out of the chests at home (the withdrawal walks there): how many came, and why fewer. */
  fromHome(name: string, n: number, cancelled: () => boolean): Promise<{ got: number; reason?: string }>;
  /** Why the body cannot be taken now (in the air, in water, a flight), or undefined. */
  bodyBusy(): string | undefined;
  log?: Logger;
  now?: () => number;
}

/** What one refill did (the log line, `!food status`). */
export interface StockRun {
  before: number;
  after: number;
  steps: string[];
}

interface StockJob {
  takes: StockTake[];
  cook: boolean;
  hunt: boolean;
  hunting?: FoodJob;
  /** The hunt is over: raw food left is cooked at home (a furnace within COOK_NEAR of home). */
  homeCook?: boolean;
  before: number;
  steps: string[];
}

export class FoodStockProcess extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'food-stock';
  private job: StockJob | undefined;
  private lastCheck = -Infinity;
  /** No new refill before this time (ms). */
  nextTry = -Infinity;
  /** Since when user processes have run without a break (ms), undefined: none runs. */
  private jobSince: number | undefined;
  /** Why the last look started nothing (status), and the last refill. */
  lastWhy = '';
  last: StockRun | undefined;
  readonly stats = { started: 0, short: 0, full: 0 };
  private readonly d: FoodStockDeps;
  private readonly log: Logger;
  private readonly now: () => number;
  /** the hunt's area (home's, or round the bot), seen before "nothing to hunt" counts. */
  private readonly watch: AreaWatch;

  constructor(d: FoodStockDeps) {
    super();
    this.d = d;
    this.persistent = true;
    this.log = d.log ?? d.food.log ?? silentLogger;
    this.now = d.now ?? d.food.now ?? (() => performance.now());
    this.watch = new AreaWatch(d.food.view, { now: this.now });
  }

  get priority(): number {
    return PRIORITY.user + 2;
  }

  get running(): boolean {
    return this.job !== undefined;
  }

  /** The stock the setting asks for (hunger points; 0: off). */
  stock(): number {
    return this.d.food.settings.get('foodStock');
  }

  /**
   * Why no refill can start now (`short`: the stock is short and no source can give anything: the next look waits
   * STOCK_RETRY_MS), or the job it would run.
   */
  plan(now: number): StockJob | { why: string; short?: true } {
    const f = this.d.food;
    const stock = this.stock();
    if (stock <= 0) return { why: 'foodStock 0' };
    if (!f.settings.get('autoFood')) return { why: 'autoFood off' };
    const users = f.processes.userProcesses();
    if (users.length === 0) {
      this.jobSince = undefined;
      return { why: 'no job runs (the food chore looks after the idle bot)' };
    }
    this.jobSince ??= now;
    if (now - this.jobSince < LONG_JOB_MS) return { why: `the job is ${Math.round((now - this.jobSince) / 1000)} s old (a refill holds up jobs of ${LONG_JOB_MS / 1000} s or more)` };
    const points = this.d.points();
    if (points >= stock) return { why: `${points} food points carried (foodStock ${stock})` };
    const active = f.processes.active;
    if (active && NEVER_PAUSES.includes(active.name)) return { why: `the ${active.name} is not paused for food` };
    const busy = this.d.bodyBusy();
    if (busy) return { why: busy };
    const me = f.position();
    const home = f.home?.();
    const nearHome = !home || Math.hypot(me.x - home.x, me.z - home.z) <= STOCK_HOME_NEAR;
    const takes = home && nearHome ? stockTakes(points, stock, this.d.homeFood()) : [];
    const cook = rawFoodCounts(f.inventory.slots).size > 0 && f.cooker.furnaces(COOK_NEAR, true).length > 0;
    const refused = huntRefusal({ time: f.timeOfDay?.(), home, at: me });
    const leave = f.settings.get('foodLeave');
    const centre = home ?? me;
    const hunt = !refused && (f.hunter.peek({ center: centre, radius: FOOD_RADIUS, leave: () => leave }) !== undefined || ((m) => m !== undefined && choreTrip(f)(m, me))(f.herds?.next(me, { leave })));
    if (takes.length === 0 && !cook && !hunt) {
      // nothing in view to hunt: a verdict only for an area seen (the bot at work far from home has not seen home's)
      const look = refused ? undefined : this.watch.look(centre, FOOD_RADIUS, { id: home ? 'home' : 'round me' });
      if (look && !look.seen) return { why: `${points} food points carried (< foodStock ${stock}): nothing at home or to cook, and ${home ? 'home' : 'the area round me'} not seen yet for a hunt (${look.why})` };
      const parts = [home ? (nearHome ? 'the chests at home hold no food (by the chest memory)' : `home is farther than ${STOCK_HOME_NEAR}`) : 'no home', 'no raw food with a furnace near', refused ?? `nothing to hunt within ${FOOD_RADIUS} of ${home ? 'home' : 'me'}`];
      return { why: `${points} food points carried (< foodStock ${stock}) and nothing to refill from: ${parts.join('; ')}`, short: true };
    }
    return { takes, cook, hunt, before: points, steps: [] };
  }

  override wants(): boolean {
    const now = this.now();
    if (this.job) {
      // the job it serves is over (`!stop`, the build ended): so is the refill (the idle bot has the food chore)
      if (this.d.food.processes.userProcesses().length === 0) {
        this.endJob(this.job, 'the job ended');
        return false;
      }
      // the hunt stops at the end of the chore's day (it does not start without time to come back)
      if (this.job.hunting?.phase === 'hunt' && !this.d.food.isDay()) {
        this.endJob(this.job, 'the day is over');
        return false;
      }
      return true;
    }
    // the job's age is kept on every arbitration, also between looks and while waiting out a retry
    if (this.d.food.processes.userProcesses().length === 0) this.jobSince = undefined;
    else this.jobSince ??= now;
    if (now - this.lastCheck < CHECK_MS) return false;
    this.lastCheck = now;
    if (now < this.nextTry) return false;
    const p = this.plan(now);
    if ('why' in p) {
      if (p.short) {
        this.log.info(`food stock: ${p.why}; next look in ${STOCK_RETRY_MS / 60_000} min`);
        this.d.food.say?.(`food stock: ${p.why}; I look again in ${STOCK_RETRY_MS / 60_000} min`);
        this.nextTry = now + STOCK_RETRY_MS;
        this.stats.short++;
      }
      this.lastWhy = p.why;
      return false;
    }
    this.lastWhy = '';
    this.job = p;
    this.stats.started++;
    this.log.info(`food stock: ${p.before} food points carried (< foodStock ${this.stock()}): ${[p.takes.length ? `the chests at home (${p.takes.map((t) => `${t.n} ${t.name}`).join(', ')})` : '', p.cook ? 'a cook' : '', p.hunt ? 'a hunt' : ''].filter(Boolean).join(', then ')}`);
    return true;
  }

  protected run(t: number): void {
    const job = this.job;
    if (!job) return;
    const cancelled = (): boolean => t !== this.token || this.job !== job;
    void this.steps(job, cancelled).then(
      (over) => {
        if (over && this.job === job) this.endJob(job);
      },
      (err: unknown) => {
        this.log.warn(`food stock: ${err instanceof Error ? err.message : String(err)}`);
        if (this.job === job) this.endJob(job, 'error');
      },
    );
  }

  /** The steps (each reads the state again: a resume runs them again). True when the refill is over. */
  private async steps(job: StockJob, cancelled: () => boolean): Promise<boolean> {
    const f = this.d.food;
    const stock = this.stock();
    // the chests at home
    for (const take of job.takes) {
      if (take.n <= 0) continue;
      if (this.d.points() >= stock * STOCK_FILL) break;
      const r = await this.d.fromHome(take.name, take.n, cancelled);
      if (cancelled()) return false;
      job.steps.push(`${r.got} ${take.name} from home${r.reason && r.got < take.n ? ` (${r.reason})` : ''}`);
      take.n = 0; // asked once: a resume does not ask the chests again for what they did not give
    }
    // raw food at a furnace near the bot
    if (job.cook && rawFoodCounts(f.inventory.slots).size > 0) {
      const r = await f.cooker.cook({ near: COOK_NEAR }, cancelled);
      if (cancelled()) return false;
      const n = Object.values(r.cooked).reduce((a, b) => a + b, 0);
      job.steps.push(n > 0 ? `cooked ${Object.entries(r.cooked).map(([k, v]) => `${v} ${k}`).join(', ')}` : `cook: ${r.reason}`);
      job.cook = false;
    }
    // a hunt, by day and near home (the chore's rules), still under the stock
    const points = this.d.points();
    if (job.hunt && points < stock) {
      const home = f.home?.();
      if (!job.hunting) {
        const refused = huntRefusal({ time: f.timeOfDay?.(), home, at: f.position() });
        if (refused) {
          job.steps.push(refused);
          return true;
        }
        const want = Math.max(4, Math.ceil((stock - points) / 3)); // raw beef is 3 points
        job.hunting = new FoodJob(want, { hunt: true, cook: true, trip: choreTrip(f) });
        job.hunting.center = home ? { ...home } : f.position();
      }
      const over = await job.hunting.run(f, cancelled);
      if (!over || cancelled()) return false;
      const r = job.hunting.result();
      job.steps.push(`hunted ${plural(r.gained, 'item')} (${r.reason})${r.cook && Object.keys(r.cook.cooked).length ? `, cooked ${Object.entries(r.cook.cooked).map(([k, v]) => `${v} ${k}`).join(', ')}` : ''}`);
      job.hunt = false;
      job.homeCook = home !== undefined;
    }
    // the hunt ended away from the furnace (its own cook looks only near the bot): back home, the cook there. On a test
    // server the hunt's raw beef was eaten raw through the night (3 points a piece instead of 8) for want of this.
    const home = f.home?.();
    if (job.homeCook && home && rawFoodCounts(f.inventory.slots).size > 0) {
      await f.hunter.walkTo(home, 2, 1200);
      if (cancelled()) return false;
      const r = await f.cooker.cook({ near: COOK_NEAR }, cancelled);
      if (cancelled()) return false;
      const n = Object.values(r.cooked).reduce((a, b) => a + b, 0);
      job.steps.push(n > 0 ? `cooked at home ${Object.entries(r.cooked).map(([k, v]) => `${v} ${k}`).join(', ')}` : `cook at home: ${r.reason}`);
    }
    job.homeCook = false;
    return true;
  }

  private endJob(job: StockJob, why?: string): void {
    this.job = undefined;
    const after = this.d.points();
    const stock = this.stock();
    if (why && job.hunting) job.steps.push(`the hunt stopped after ${plural(job.hunting.gained, 'item')} (${why})`);
    this.last = { before: job.before, after, steps: [...job.steps] };
    const short = after < stock;
    if (short) this.stats.short++;
    else this.stats.full++;
    this.nextTry = this.now() + (short ? STOCK_RETRY_MS : STOCK_AGAIN_MS);
    this.log.info(`food stock: ${job.before} -> ${after} food points (foodStock ${stock})${job.steps.length ? `: ${job.steps.join('; ')}` : ''}${short ? `; short: next look in ${STOCK_RETRY_MS / 60_000} min` : ''}; the job goes on`);
  }

  /** The owner's `!stop`: a refill under way ends (the job it held is stopped anyway). */
  drop(): void {
    if (!this.job) return;
    this.job = undefined;
    this.token++;
    if (this.controlled) this.d.food.cancel();
  }

  protected halt(): void {
    this.d.food.cancel();
  }

  protected override reset(): void {
    this.job = undefined;
  }

  /** `!food status`: the stock's line. */
  statusLine(): string {
    const stock = this.stock();
    if (stock <= 0) return 'foodStock 0 (no refill in a job)';
    const parts = [`foodStock ${stock}`];
    if (this.job) parts.push('refilling now');
    else if (this.lastWhy) parts.push(this.lastWhy);
    if (this.last) parts.push(`last refill ${this.last.before} -> ${this.last.after}${this.last.steps.length ? ` (${this.last.steps.join('; ')})` : ''}`);
    return parts.join(', ');
  }

  behaviour(): string {
    const h = this.job?.hunting;
    return h ? `${h.line(this.d.food)} (food stock)` : 'food stock (refilling)';
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}

/** per task, the food stock process (status, tests). */
const stocks = new WeakMap<object, FoodStockProcess>();
export function setFoodStock(task: object, p: FoodStockProcess): void {
  stocks.set(task, p);
}
export function foodStockOf(task: object): FoodStockProcess | undefined {
  return stocks.get(task);
}
