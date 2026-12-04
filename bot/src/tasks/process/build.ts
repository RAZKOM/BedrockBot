// `!build` as a user process of the afk task (docs/build.md "Commands"). Pre-empted
// (guard, flee, night, a newer command, `!pause`) = the runner's running skill is cancelled and the
// step kept; resumed = the runner continues at the same step (walking again). It ends by itself
// (every step done or skipped, or out of a block) or with `!build stop` / `!stop`. A death drops it.
// decision 0128: the work is one runner, or a large build's job (skills/build/job.ts), which also ends
// `restock` when a fetch round should run (the controller runs it and starts the job again in a new process).
import type { BuildWork, RunnerEnd } from '../../skills/build/runner.ts';
import { etaText, progressLine } from '../../skills/build/runner.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { buildResult, stepLine, stopWhyOf, type JobResult } from './result.ts'; // decision 0150: the build's end as one result
import type { Progress } from './watchdog.ts'; // decision 0152

export type BuildEnd = RunnerEnd | { state: 'cancelled'; reason: StopReason };

export class BuildProcess extends BaseProcess {
  readonly name = 'build';
  readonly kind = 'user' as const;
  readonly runner: BuildWork;
  readonly result: Promise<BuildEnd>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (e: BuildEnd) => void;
  readonly startedAt = Date.now();

  constructor(runner: BuildWork, own?: () => string | undefined) {
    super();
    this.runner = runner;
    this.own = own;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.result.then((e) => buildResult(e, progressLine(this.runner), stopWhyOf(this)));
  }

  /** Decision 0152: the watchdog's signal: the runner's counts and its section (the body and the inventory count too). */
  stallSignal(): Progress {
    const s = this.runner.stats;
    return { value: `${s.placed} ${s.dug} ${s.replaced} ${s.scaffoldsPlaced} ${s.scaffoldsRemoved} ${s.skipped.length} ${s.processed} ${s.refills ?? 0} ${this.runner.detail?.() ?? ''}` };
  }
  workSignal(): number {
    const s = this.runner.stats; return s.placed + s.replaced;
  }

  get priority(): number {
    return PRIORITY.user;
  }

  protected run(t: number): void {
    // the runner of a pause may still be winding down (its skill was cancelled): start once it ended
    const go = (): void => {
      if (t !== this.token || this.done) return;
      if (this.runner.busy) {
        setTimeout(go, 50);
        return;
      }
      void this.runner.run().then(
        (end) => {
          if (t !== this.token || this.done || end.state === 'paused') return;
          this.finish();
          this.resolve(end);
        },
        (e: unknown) => {
          if (t !== this.token || this.done) return;
          this.finish();
          this.resolve({ state: 'stopped', reason: e instanceof Error ? e.message : String(e) });
        },
      );
    };
    go();
  }

  protected halt(): void {
    this.runner.pause();
  }

  protected override onStopped(reason: StopReason): void {
    this.runner.pause();
    this.resolve({ state: 'cancelled', reason });
  }

  behaviour(): string {
    return `building (${this.runner.plan.spec.label})`;
  }

  private more(): string {
    const d = this.runner.detail?.();
    return d ? `, ${d}` : '';
  }

  /**
   * Track B27: what the build's own work is doing while another process of the build holds the body (its trip to a
   * section, back to the build or home, a box step: chat/commands-build.ts BuildController.doingLine), undefined when
   * none runs. Without it, or with none running, a process that does not hold the body says `(paused)`: another command
   * (`!stop`, `!pause`, a user's `!goto`, a flee) has it.
   */
  own: (() => string | undefined) | undefined;

  /** ` (paused)` while another command holds the body, `: <what>` while the build's own work does, '' when it runs. */
  private held(): string {
    if (this.controlled) return '';
    const own = this.own?.();
    return own ? `: ${own}` : ' (paused)';
  }

  status(): ProcessStatus {
    const eta = this.runner.etaS();
    return { line: `build ${this.runner.plan.spec.label}: ${progressLine(this.runner)}${this.more()}${this.held()}`, etaS: eta };
  }

  /** `build: 212 / 640 placed, 3 skipped, eta 4 min` (`, section 3 of 12` for a large build) */
  statusText(): string {
    const eta = etaText(this.runner.etaS());
    return `build: ${progressLine(this.runner)}${this.more()}${eta ? `, eta ${eta}` : ''}${this.held()}`;
  }
}

/** per task, the items a running build needs (the build's, what its fetch brings and makes from). */
const keeps = new WeakMap<object, () => readonly string[]>();

/** register the build's items (chat/commands-build.ts). */
export function setBuildKeeps(task: object, fn: () => readonly string[]): void {
  keeps.set(task, fn);
}

/**
 * decision 0131: what a running build needs now (none without a build): a withdrawal's room for a take
 * (docs/dev/home.md "Making room for a take") never unloads them (it unloaded what the step before had brought).
 */
export function buildKeepsOf(task: object): readonly string[] {
  return keeps.get(task)?.() ?? [];
}

/** per task, the shulker box kinds a build places (running, or stopped with a resume). */
const boxKinds = new WeakMap<object, () => readonly string[]>();

/** register the build's box kinds (chat/commands-build.ts). */
export function setBuildBoxes(task: object, fn: () => readonly string[]): void {
  boxKinds.set(task, fn);
}

/**
 * decision 0134: the shulker box kinds the current build places, also while it is stopped: the room chore
 * never fills a carried box of them (after a stop it boxed 24 green_wool and 8 more kinds into a red box the house
 * places in a later section; placed, a box keeps what it holds).
 */
export function buildBoxesOf(task: object): readonly string[] {
  return boxKinds.get(task)?.() ?? [];
}

/** per task, the build that exists (running, stopped, resumable): its box kinds and its items. */
const buildKinds = new WeakMap<object, () => BuildKinds>();

/** register the build's kinds (chat/commands-build.ts). */
/** decision 0144: what a build that exists places (box kinds, items) and, with a box, the cells it covers. */
export interface BuildKinds {
  boxes: string[];
  items: string[];
  /**
   * decision 0145: the items it uses that count only while carried loose (skills/build/materials.ts
   * looseOnlyItems: a banner by colour, a water build's buckets): the unload never stores them while the build exists.
   */
  loose?: string[];
  box?: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
}

export function setBuildKinds(task: object, fn: () => BuildKinds): void {
  buildKinds.set(task, fn);
}

/**
 * decision 0144: the shulker box kinds a build that exists places and the items it uses (none without one):
 * the home logistics never takes such a box for a spare and never boxes those items (skills/home/logistics.ts
 * HomeDeps.build), also after a restart (the progress file keeps them).
 */
export function buildKindsOf(task: object): BuildKinds {
  return buildKinds.get(task)?.() ?? { boxes: [], items: [] };
}

/** per task, what a build that exists keeps from the home chores' throws (Track B29). */
const stocks = new WeakMap<object, () => readonly string[]>();

/** register the build's stock (chat/commands-build.ts). */
export function setBuildStock(task: object, fn: () => readonly string[]): void {
  stocks.set(task, fn);
}

/**
 * Track B29 (decision 0167 addendum 4): a build that exists (running, or stopped with cells left to do)'s items and
 * scaffold kinds (none without one, or once it is done): never junk, and never thrown as stone by the room chore (with
 * a map art stopped, the chore threw 473 of the cobblestone it places).
 */
export function buildStockOf(task: object): readonly string[] {
  return stocks.get(task)?.() ?? [];
}

/** per task, what the running build's cells still to place use, by item. */
const buildNeeds = new WeakMap<object, () => ReadonlyMap<string, number> | undefined>();

/** register the running build's need (chat/commands-build.ts). */
export function setBuildNeed(task: object, fn: () => ReadonlyMap<string, number> | undefined): void {
  buildNeeds.set(task, fn);
}

/**
 * decision 0144: how many of `name` the running build's cells still to place use (0 without one): a craft's
 * tag cell (any planks) takes another match first (skills/craft/recipes.ts PlanOptions.needed).
 */
export function buildNeedOf(task: object, name: string): number {
  return buildNeeds.get(task)?.()?.get(name) ?? 0;
}

/**
 * decision 0131: a user process that does nothing, there from a `!build` (or a resume) until the build, its
 * fetch and the boxes after it are over. The chores (home unload, mend, rockets, food, the room chore, ...) start only
 * with no user process at all, and a build's own processes come and go: between them (a fetch round starting, the plan
 * after a fetch, a step's process ending) the manager gave the body to a chore, which put the build's boxes and what
 * was just brought back into the chests. Ranked just over the chores and under every command (PRIORITY.chore + 1): it
 * holds the body only when nothing else of the build wants it. `!stop` stops it with the rest.
 */
export class BuildHoldProcess extends BaseProcess {
  readonly name = 'build-hold';
  readonly kind = 'user' as const;
  private readonly what: () => string;

  constructor(what: () => string) {
    super();
    this.what = what;
  }

  get priority(): number {
    return PRIORITY.chore + 1;
  }

  protected run(): void {}

  protected halt(): void {}

  /** The build is over: dropped from the manager. */
  end(): void {
    this.finish();
  }

  behaviour(): string {
    return `between the steps of a build (${this.what()})`;
  }

  status(): ProcessStatus {
    return { line: `build ${this.what()}: between steps (the home chores wait)` };
  }
}

/**
 * decision 0129: a build's work with the carried shulker boxes as a user process of its own (named apart from
 * `build`, so it pre-empts a fetch's process instead of replacing it): the handed-over boxes picked up, a fetch round's
 * take out of or stow into the boxes, the boxes a stop or a restart left recovered. `work(cancelled)` runs again from
 * the start after a pre-emption (it reads what is left to do itself); `cancel` stops the running skill. The result is
 * the work's own line, or `cancelled: <reason>`.
 */
export class BoxWorkProcess extends BaseProcess {
  readonly name = 'build-boxes';
  readonly kind = 'user' as const;
  readonly result: Promise<string>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (line: string) => void;
  private busy = false;
  private readonly what: string;
  private readonly work: (cancelled: () => boolean) => Promise<string>;
  private readonly cancel: () => void;

  constructor(what: string, work: (cancelled: () => boolean) => Promise<string>, cancel: () => void = () => {}) {
    super();
    this.what = what;
    this.work = work;
    this.cancel = cancel;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.result.then((l) => stepLine(l, stopWhyOf(this)));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  /** The work is still winding down (after a pause or a stop). */
  get running(): boolean {
    return this.busy;
  }

  protected run(t: number): void {
    const go = (): void => {
      if (t !== this.token || this.done) return;
      if (this.busy) {
        setTimeout(go, 50);
        return;
      }
      this.busy = true;
      void this.work(() => t !== this.token || this.done)
        .then(
          (line) => {
            if (t !== this.token || this.done) return;
            this.finish();
            this.resolve(line);
          },
          (e: unknown) => {
            if (t !== this.token || this.done) return;
            this.finish();
            this.resolve(`failed: ${e instanceof Error ? e.message : String(e)}`);
          },
        )
        .finally(() => {
          this.busy = false;
        });
    };
    go();
  }

  protected halt(): void {
    this.cancel();
  }

  protected override onStopped(reason: StopReason): void {
    this.resolve(`cancelled: ${reason}`);
  }

  behaviour(): string {
    return this.what;
  }

  status(): ProcessStatus {
    return { line: `build: ${this.what}${this.controlled ? '' : ' (paused)'}` };
  }
}
