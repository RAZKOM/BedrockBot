// Track FD2, docs/food.md "Eggs": the eggs on the ground picked up (skills/food/eggs.ts EggPicker), as processes:
//
// - EggsProcess (user, `!eggs [radius]`): one pass over the eggs round the bot and within EGG_HOME_R of home; guard, night
//   and flee pre-empt it and it goes on afterwards.
// - EggsChore (auto, PRIORITY.chore, `autoEggs`, default off): by day, no user process, the bot in the home area (Track
//   RF23: tasks/home-area.ts) and no hostile that can reach it (Track CT1), with eggs lying within EGG_HOME_R of home and
//   room for them: the same pass round home. A pass that picked some up waits EGG_RETRY_MS; one that got none (no
//   room, none reached) EGG_BACKOFF_MS. After it the home return walks home. Eggs despawn 5 minutes after they are
//   laid, so the chore looks every second while it is on.
import type { RuntimeSettings } from '../../config/settings.ts';
import type { Logger } from '../../log.ts';
import { EGG_DY, EGG_HOME_R, EGG_KINDS, eggCounts, eggLine, eggRoom, type EggArea, type EggPickOptions, type EggResult } from '../../skills/food/eggs.ts';
import { ThreatHold } from '../../skills/food/pen.ts';
import type { HomeAreaLook } from '../../skills/home/reach.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../world/types.ts';
import { choreArea, choreHere, NOT_HERE } from '../home-area.ts';
import { choreStart, cutsPass, NOT_NOW, type ChoreThreatLine } from '../mend-threat.ts';
import { BaseProcess, PRIORITY, type ProcessManager, type ProcessStatus, type StopReason } from './manager.ts';
import { done, failed, partial, type JobResult } from './result.ts';
import type { Progress } from './watchdog.ts';

/** The chore checks once a second. */
const CHECK_MS = 1000;
/** After a pass that picked eggs up (ms). */
export const EGG_RETRY_MS = 30_000;
/** After a pass that got none (ms). */
export const EGG_BACKOFF_MS = 10 * 60_000;

export interface EggsDeps {
  processes: ProcessManager;
  settings: Pick<RuntimeSettings, 'get'>;
  picker: { pick(areas: readonly EggArea[], cancelled: () => boolean, o?: EggPickOptions): Promise<EggResult>; targets(areas: readonly EggArea[], all?: boolean): EntityInfo[] };
  inventory: { readonly slots: readonly (ItemStack | null)[] };
  position(): Vec3;
  home(): Vec3 | undefined;
  homeArea?(): HomeAreaLook | undefined;
  isDay(): boolean;
  threat(): ChoreThreatLine;
  cancel(): void;
  /** After a job: the home return. `from` (Track RF62): where a user's `!eggs` started (none for the chore). */
  afterJob?(from?: Vec3): void;
  idle?(): boolean;
  log?: Logger;
  now?: () => number;
}

/** The areas of a pass: round the bot (`radius`; none for the chore) and within EGG_HOME_R of home. */
export function eggAreas(me: Vec3 | undefined, radius: number, home: Vec3 | undefined): EggArea[] {
  const out: EggArea[] = [];
  if (me && radius > 0) out.push({ center: me, radius, dy: EGG_DY });
  if (home) out.push({ center: { x: home.x + 0.5, y: home.y, z: home.z + 0.5 }, radius: EGG_HOME_R, dy: EGG_DY });
  return out;
}

/** `eggs: 5 eggs picked up (4 egg, 1 brown egg) in 12 s, 2.4 s an egg; 21 carried`. */
export function eggsReply(r: EggResult, carried: number): string {
  const got = Object.values(r.picked).reduce((a, b) => a + b, 0);
  const tail: string[] = [];
  if (r.reason === 'hostile') tail.push(`stopped for ${r.threat ?? 'a hostile'}`);
  if (r.reason === 'interrupted') tail.push('stopped');
  // Track RF30: the eggs behind a crowded pen gate are said as such (out of reach over the fence)
  const behind = r.behind ? (/^(\d+)/.exec(r.behind)?.[1] ? Number(/^(\d+)/.exec(r.behind)![1]) : 0) : 0;
  if (r.behind) tail.push(`${r.behind} (out of reach over the fence)`);
  const lying = Math.max(0, r.left - behind);
  // Track RF64: an egg laid (or come into view) after the job's last look is said as new, not as one it failed to reach
  const fresh = Math.min(lying, r.fresh ?? 0);
  const fresher = fresh > 0 ? (fresh === lying ? ', new since I looked' : `, ${fresh} of them new since I looked`) : '';
  if (lying > 0) tail.push(`${lying} ${r.behind ? 'more ' : ''}left lying${fresher}${r.reason === 'full' ? ' (no room: eggs stack to 16)' : ''}`);
  if (got === 0) return r.seen === 0 ? 'eggs: no eggs on the ground near me or by home' : `eggs: none picked up of ${r.seen} seen${tail.length ? `; ${tail.join('; ')}` : ''}`;
  const per = r.ms / 1000 / got;
  return `eggs: ${eggLine(r.picked)} picked up in ${Math.round(r.ms / 1000)} s, ${per.toFixed(1)} s an egg; ${carried} carried${tail.length ? `; ${tail.join('; ')}` : ''}`;
}

/**
 * Track RF29: the last pass's end line as `!eggs status` says it after `last: `: without its own `eggs: ` head and
 * without the eggs carried (the status line says both).
 */
export function eggsStatusLast(line: string): string {
  return line.replace(/^eggs: /, '').replace(/; \d+ carried/, '');
}

export function eggsResult(r: EggResult, stoppedWhy?: string): JobResult {
  const got = Object.values(r.picked).reduce((a, b) => a + b, 0);
  if (stoppedWhy) return partial(stoppedWhy, { got });
  // Track RF30: eggs left only behind a crowded pen gate (kept shut for the animals in it): done, said
  const behind = r.behind ? Number(/^(\d+)/.exec(r.behind)?.[1] ?? 0) : 0;
  if (r.behind && r.left <= behind && r.reason !== 'hostile') return done(got > 0 ? `${got} picked up; ${r.behind}` : r.behind, { got });
  if (got > 0) return r.left > 0 ? partial(`${got} picked up, ${r.left} left lying`, { got }) : done(`${got} picked up`, { got });
  return r.seen === 0 ? done('no eggs on the ground', { got: 0 }) : failed(`none of ${r.seen} picked up${r.reason === 'full' ? ': no room' : ''}`, { got: 0 });
}

/** `!eggs`: one pass as a user process. */
export class EggsProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'eggs';
  readonly result: Promise<EggResult>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: EggResult) => void;
  private readonly d: EggsDeps;
  private readonly radius: number;
  phase = 'starting';
  private last: EggResult | undefined;
  /** Track RF64: what the job keeps over its passes: the stands for a hostile, the eggs seen, the eggs carried at its start, what the passes picked up. */
  private readonly hold = new ThreatHold();
  private readonly seen = new Map<bigint, number>();
  private readonly eggs0: Record<string, number>;
  private readonly picked: Record<string, number> = {};
  private readonly t0: number;

  constructor(d: EggsDeps, radius: number) {
    super();
    this.d = d;
    this.radius = radius;
    this.eggs0 = eggCounts(d.inventory.slots).by;
    this.t0 = (d.now ?? (() => performance.now()))();
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => eggsResult(r));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  /** Track RF62: where the job first ran (no walk home after an `!eggs` started far from home). */
  private from: Vec3 | undefined;

  protected run(t: number): void {
    this.phase = 'picking up eggs';
    this.from ??= { ...this.d.position() };
    const areas = eggAreas(this.d.position(), this.radius, this.d.home());
    void this.d.picker.pick(areas, () => t !== this.token, { hold: this.hold, seen: this.seen }).then(
      (r) => {
        for (const [k, n] of Object.entries(r.picked)) this.picked[k] = (this.picked[k] ?? 0) + n;
        this.last = r;
        if (t !== this.token) return;
        this.phase = 'done';
        this.finish();
        this.resolve(this.final(r));
        this.d.afterJob?.(this.from);
      },
      (err: unknown) => {
        this.d.log?.warn(`eggs: ${err instanceof Error ? err.message : String(err)}`);
        this.finish();
        this.resolve({ ok: false, reason: 'interrupted', picked: {}, seen: 0, left: 0, pens: 0, ms: 0 });
      },
    );
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve(this.final(this.last ? { ...this.last, reason: 'interrupted' } : { ok: false, reason: 'interrupted', picked: {}, seen: 0, left: 0, pens: 0, ms: 0 }));
  }

  /**
   * Track RF64 (Realm check 60: `eggs: none picked up of 1 seen` for an `!eggs` whose first pass took 2 before the guard's
   * fight): the job's whole by the world: the eggs that came into the inventory since the command (never fewer than the
   * passes counted), every egg seen once, the time since the command; what is left lying, the end and its why from the
   * last pass.
   */
  private final(last: EggResult): EggResult {
    const now = eggCounts(this.d.inventory.slots).by;
    const picked: Record<string, number> = {};
    for (const k of EGG_KINDS) {
      const n = Math.max(this.picked[k] ?? 0, (now[k] ?? 0) - (this.eggs0[k] ?? 0));
      if (n > 0) picked[k] = n;
    }
    const got = Object.values(picked).reduce((a, b) => a + b, 0);
    const seen = Math.max(last.seen, [...this.seen.values()].reduce((a, b) => a + b, 0), got);
    return { ...last, picked, seen, ok: got > 0, ms: (this.d.now ?? (() => performance.now()))() - this.t0 };
  }

  behaviour(): string {
    return `eggs (${this.phase})`;
  }

  stallSignal(): Progress {
    return { value: this.phase };
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}

/** The background pickup (auto, PRIORITY.chore; see the file comment). Registered once; never done. */
export class EggsChore extends BaseProcess {
  readonly kind = 'auto' as const;
  readonly name = 'eggs';
  private running_ = false;
  private lastCheck = -Infinity;
  nextTry = -Infinity;
  readonly stats = { checks: 0, started: 0, finished: 0, picked: 0 };
  last: EggResult | undefined;
  lastWhy = '';
  private readonly now: () => number;
  private readonly d: EggsDeps;

  constructor(d: EggsDeps) {
    super();
    this.d = d;
    this.persistent = true;
    this.now = d.now ?? (() => performance.now());
  }

  get priority(): number {
    return PRIORITY.chore;
  }

  get running(): boolean {
    return this.running_;
  }

  override wants(): boolean {
    if (this.running_) return this.d.isDay() && !cutsPass(this.d.threat());
    const now = this.now();
    if (now - this.lastCheck < CHECK_MS || now < this.nextTry) return false;
    this.lastCheck = now;
    const d = this.d;
    if (!d.settings.get('autoEggs')) return false;
    if (!d.isDay() || d.processes.userProcesses().length > 0 || !(d.idle?.() ?? true)) return false;
    const home = d.home();
    if (!home) {
      this.lastWhy = 'no home set';
      return false;
    }
    const eggs = d.picker.targets(eggAreas(undefined, 0, home)).filter((e) => eggRoom(d.inventory.slots, e.item?.name ?? 'egg') > 0);
    const due = eggs.length > 0;
    if (!due && (this.lastWhy.startsWith(NOT_NOW) || this.lastWhy.startsWith(NOT_HERE))) this.lastWhy = '';
    const here = choreHere(choreArea(d.homeArea?.(), home, d.position(), d.settings), this.lastWhy, due);
    this.lastWhy = here.why;
    if (here.said) d.log?.info(`eggs chore: ${here.said}`);
    if (!here.here || !due) return false;
    const hold = choreStart(d.threat(), this.lastWhy);
    this.lastWhy = hold.why;
    if (hold.said) d.log?.info(`eggs chore: ${hold.said}`);
    if (!hold.start) return false;
    this.stats.checks++;
    this.stats.started++;
    this.running_ = true;
    this.lastWhy = '';
    d.log?.info(`eggs chore: ${eggs.length} egg item(s) lying by home: picking them up`);
    return true;
  }

  /** Drop the current pass (a command replaces it). */
  drop(): void {
    if (!this.running_) return;
    this.running_ = false;
    this.token++;
    if (this.controlled) this.d.cancel();
  }

  protected run(t: number): void {
    const home = this.d.home();
    if (!home) {
      this.running_ = false;
      return;
    }
    void this.d.picker.pick(eggAreas(undefined, 0, home), () => t !== this.token || !this.running_).then(
      (r) => {
        if (t !== this.token || r.reason === 'interrupted') return;
        this.end(r);
      },
      (err: unknown) => {
        this.d.log?.warn(`eggs chore: ${err instanceof Error ? err.message : String(err)}`);
        if (t === this.token) this.end(undefined);
      },
    );
  }

  private end(r: EggResult | undefined): void {
    this.running_ = false;
    this.last = r;
    this.stats.finished++;
    const got = r ? Object.values(r.picked).reduce((a, b) => a + b, 0) : 0;
    this.stats.picked += got;
    this.nextTry = this.now() + (got > 0 ? EGG_RETRY_MS : EGG_BACKOFF_MS);
    if (got === 0) this.lastWhy = r?.reason === 'full' ? 'no room for the eggs' : 'the eggs were not reached';
    this.d.log?.info(`eggs chore: done, ${r ? eggsReply(r, eggCounts(this.d.inventory.slots).total) : 'error'}`);
    this.d.afterJob?.();
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override reset(): void {
    this.running_ = false;
  }

  behaviour(): string {
    return 'eggs (auto)';
  }

  status(): ProcessStatus {
    return { line: this.behaviour() };
  }
}
