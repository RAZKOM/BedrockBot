// `!smelt` and `!furnace` as user processes (docs/dev/early-game.md "The iron age", decision 0099).
//
// - `!furnace`: a furnace set down where the cooker looks (skills/food/furnace.ts): within 16 blocks of home (the bot
//   walks home first), or next to the bot without a home; one is crafted first when none is carried (8 cobblestone and
//   the table's chain: skills/craft/chain.ts). Nothing is placed when one stands there already.
// - `!smelt [item] [n]`: the smeltable items carried (raw iron, raw gold, raw copper, sand; or the one named, n of it)
//   go into that furnace with the fuel the cooker picks (charcoal and coal first, then planks, then logs); the bot
//   waits by it (the window open) and takes every ingot out. No furnace there: it places one as `!furnace` does.
// - Track SM2: a `!smelt` of more than 8 items is split across up to 4 cookers of the bot's own (`smeltCookers`), set
//   down near home and picked up at the end (skills/food/smelter.ts, skills/food/split.ts): no furnace is placed first.
// Both are user processes (priority 40): guard, flee and night pre-empt them; a resume goes on with what is left.
import { plural } from '../../chat/style.ts';
import type { Logger } from '../../log.ts';
import type { CookOptions, CookResult } from '../../skills/food/cook.ts';
import type { FurnaceResult } from '../../skills/food/furnace.ts';
import { cookersWords, SplitSmelt, assignInputs, chooseShares, cookerWeight, type SplitCooker } from '../../skills/food/split.ts';
import type { Smelter, SmelterPickUp, SmelterPlan } from '../../skills/food/smelter.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import type { SmeltShell } from '../smelt-shell.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { done, failed, partial, reasonWords, type JobResult } from './result.ts';
import type { Progress } from './watchdog.ts'; // decision 0152

/** Decision 0150: how a smelt (or a furnace set down) ended: what it smelted, and why it stopped short. */
export function smeltResult(r: SmeltJobResult): JobResult {
  const n = Object.values(r.cook?.cooked ?? {}).reduce((a, b) => a + b, 0);
  if (r.ok) return done(n > 0 ? `smelted ${n}` : undefined, n > 0 ? { got: n } : {});
  const why = reasonWords(r.reason);
  return n > 0 ? partial(`smelted ${n}, then: ${why}`, { got: n }) : failed(why);
}

export interface SmeltDeps {
  cooker: { cook(o: CookOptions, cancelled: () => boolean): Promise<CookResult>; readonly phase: string };
  /** A furnace where the cooker looks (placed when none stands there; `already` when one did). */
  placeFurnace(cancelled: () => boolean): Promise<FurnaceResult>;
  /** Craft one furnace from what is carried (its chain: planks, the table); false when it cannot. */
  makeFurnace?(cancelled: () => boolean): Promise<boolean>;
  /** Furnaces carried. */
  furnacesCarried(): number;
  slots(): readonly (ItemStack | null)[];
  /** Cancel the running skill (a pause or a stop). */
  cancel(): void;
  /** the smelt shell (tasks/smelt-shell.ts, `smeltShell`): one per job, kept across a pause. */
  makeShell?(): SmeltShell;
  /** Track SM2: the bot's own cookers for a split smelt (`SmeltRequest.split`). */
  smelter?: Smelter;
  /** Track SM2: ms (Date.now), the split's own clock. */
  now?(): number;
  /** Track SM2: how many of an item a running build still places (its fuel burns last). */
  needed?(name: string): number;
  log?: Logger;
}

export interface SmeltRequest {
  /** `furnace`: place one only; `smelt`: place when needed, then smelt. */
  kind: 'furnace' | 'smelt';
  /** The inputs smelted: name -> count carried (smelt only). */
  inputs?: (slots: readonly (ItemStack | null)[]) => Map<string, number>;
  /** At most this many items (smelt only). */
  limit?: number;
  /**
   * the furnace an earlier smelt left its input in (a death): no furnace is placed; the bot goes there,
   * waits out what is in it and takes the output (then smelts what is carried, as any smelt).
   */
  at?: Vec3;
  /** Track RF12 (W3): put the input in and go (CookOptions.leave): the job ends `left`, the output is taken later. */
  leave?: boolean;
  /** Track SM2: more than 8 items may be split across the bot's own cookers (`!smelt`, the steps that run it). */
  split?: boolean;
}

/** Track SM2: how a split smelt went: its cookers in words, its time, what was picked up. */
export interface SplitOutcome {
  /** `4 of my own furnaces` */
  label: string;
  /** cookers in the run. */
  cookers: number;
  seconds: number;
  pickUp?: SmelterPickUp;
}

export interface SmeltJobResult {
  ok: boolean;
  /** done | the furnace's reason (no_furnace_item, walk_failed, no_spot, place_failed) | the cooker's (no_fuel, ...) | interrupted */
  reason: string;
  furnace?: FurnaceResult;
  /** A furnace was crafted for this job. */
  crafted: boolean;
  cook?: CookResult;
  /** Track RF8 (W8): a collect (`at`, limit 0): the output already in that furnace taken, nothing smelted by this job. */
  take?: true;
  /** Track SM2: the smelt was split across the bot's own cookers. */
  split?: SplitOutcome;
}

function mergeCook(a: CookResult | undefined, b: CookResult): CookResult {
  if (!a) return b;
  const cooked = { ...a.cooked };
  for (const [k, v] of Object.entries(b.cooked)) cooked[k] = (cooked[k] ?? 0) + v;
  const fuel = { ...a.fuel };
  for (const [k, v] of Object.entries(b.fuel)) fuel[k] = (fuel[k] ?? 0) + v;
  return { ...b, cooked, fuel, ticks: a.ticks + b.ticks };
}

/** One furnace-then-smelt job; resumable after a pause (a placed furnace is found again, a smelt goes on with what is left). */
export class SmeltJob {
  phase: 'furnace' | 'smelt' | 'open' | 'done' | 'split' | 'splitRun' | 'pickUp' = 'furnace';
  /** Track SM2: the split looked at (once: a resume of a one-furnace smelt stays one). */
  private splitLooked = false;
  private splitPlan: SmelterPlan | undefined;
  /** Track SM2: the cookers set down for this smelt (picked up at the end, also after a pre-emption). */
  readonly splitPlaced: SplitCooker[] = [];
  /** Track SM2: the split's run. */
  splitRun: SplitSmelt | undefined;
  private splitLabel = '';
  private splitPick: SmelterPickUp | undefined;
  /** the shell the smelt waits in (built when the rule says so). */
  shell: SmeltShell | undefined;
  furnace: FurnaceResult | undefined;
  crafted = false;
  cook: CookResult | undefined;
  reason = 'done';
  /** Items smelted so far (the limit counts across resumes). */
  private smelted = 0;
  /** Items put in so far (the limit counts across resumes: a paused run's input is still in the furnace). */
  private put = 0;
  /** the furnace a paused smelt left its input in. */
  private inFurnace: Vec3 | undefined;
  readonly req: SmeltRequest;

  constructor(req: SmeltRequest) {
    this.req = req;
    if (req.kind === 'smelt' && req.at) {
      this.phase = 'smelt';
      this.inFurnace = { ...req.at };
    }
  }

  /** the job is over (done, or ended with a reason). */
  get over(): boolean {
    return this.phase === 'done';
  }

  /** the furnace holding this job's input after an interruption (undefined: none known, or nothing went in). */
  get heldAt(): Vec3 | undefined {
    if (this.phase === 'done') return undefined;
    if (this.splitRun) return this.splitRun.held();
    return this.inFurnace ?? (this.put > 0 ? this.cook?.furnace : undefined);
  }

  /** Run (or go on) until done or cancelled; true when the job is over. */
  async run(d: SmeltDeps, cancelled: () => boolean): Promise<boolean> {
    // Track SM2: more than 8 items into the bot's own cookers, side by side (no furnace placed first)
    if (this.phase === 'furnace' && this.req.kind === 'smelt' && this.req.split && d.smelter && !this.splitLooked && !this.req.at && !this.req.leave) {
      this.splitLooked = true;
      const have = this.req.inputs!(d.slots());
      const total = [...have.values()].reduce((a, b) => a + b, 0);
      const plan = d.smelter.plan(have, Math.min(total, this.req.limit ?? Infinity));
      if (plan) {
        this.splitPlan = plan;
        this.phase = 'split';
      }
    }
    if (this.phase === 'split' || this.phase === 'splitRun' || this.phase === 'pickUp') return this.runSplit(d, cancelled);
    if (this.phase === 'furnace') {
      let r = await d.placeFurnace(cancelled);
      if (cancelled()) return false;
      if (!r.ok && r.reason === 'no_furnace_item' && d.makeFurnace && !this.crafted) {
        const made = await d.makeFurnace(cancelled);
        if (cancelled()) return false;
        if (made && d.furnacesCarried() > 0) {
          this.crafted = true;
          r = await d.placeFurnace(cancelled);
          if (cancelled()) return false;
        }
      }
      this.furnace = r;
      if (!r.ok) {
        this.reason = r.reason;
        this.phase = 'done';
        return true;
      }
      this.phase = this.req.kind === 'smelt' ? 'smelt' : 'done';
    }
    if (this.phase === 'smelt') {
      const o: CookOptions = { inputs: this.req.inputs!, ...(this.req.leave ? { leave: true } : {}) };
      if (this.req.limit !== undefined) o.limit = Math.max(0, this.req.limit - this.put);
      // after a pause the furnace still holds what went in: back there first, even with nothing left to put in
      if (this.inFurnace) o.at = this.inFurnace;
      // the furnace this job set down or found (one the bot placed may stand beyond the cooker's 16) first
      else if (this.furnace?.ok) o.prefer = this.furnace.pos;
      // a smelt that outlasts the day, or one by night, waits in a shell next to the furnace
      const at = this.inFurnace ?? (this.furnace?.ok ? this.furnace.pos : undefined);
      if (d.makeShell && at && !this.req.leave) {
        this.shell ??= d.makeShell();
        const total = [...this.req.inputs!(d.slots()).values()].reduce((a, b) => a + b, 0);
        await this.shell.close(at, Math.min(total, o.limit ?? Infinity), cancelled);
        if (cancelled()) return false;
      }
      const r = await d.cooker.cook(o, cancelled);
      this.smelted += Object.values(r.cooked).reduce((a, b) => a + b, 0);
      this.put += r.put ?? Object.values(r.cooked).reduce((a, b) => a + b, 0);
      this.cook = mergeCook(this.cook, r);
      if (cancelled()) {
        // a flee or a guard fight closed the window (measured on a fresh world: a skeleton by night, the flee after 78 s)
        if (r.furnace) this.inFurnace = r.furnace;
        return false;
      }
      this.inFurnace = undefined;
      this.reason = r.reason;
      this.phase = 'open';
    }
    if (this.phase === 'open') {
      // out of the shell (by night at dawn); a pre-emption leaves it standing for the resume
      if (this.shell?.closed) {
        await this.shell.open(cancelled);
        if (cancelled()) return false;
      }
      this.phase = 'done';
    }
    return true;
  }

  /**
   * Track SM2: the split: the cookers set up (crafted and set down when the plan needs new ones; again after a
   * pre-emption, the ones already set down then standing as the bot's own), the shares fitted to the cookers there and
   * the fuel carried, the run, then the cookers set down picked up.
   */
  private async runSplit(d: SmeltDeps, cancelled: () => boolean): Promise<boolean> {
    const smelter = d.smelter!;
    const now = (): number => (d.now ? d.now() : Date.now());
    if (this.phase === 'split') {
      const have = this.req.inputs!(d.slots());
      const total = [...have.values()].reduce((a, b) => a + b, 0);
      const n = Math.min(total, this.req.limit ?? Infinity);
      // (after a pre-emption the plan is made again: what was set down stands as the bot's own now)
      const plan = this.splitPlaced.length ? (smelter.plan(have, n) ?? this.splitPlan!) : this.splitPlan!;
      const cookers = await smelter.setUp(plan, this.splitPlaced, cancelled);
      if (cancelled()) return false;
      if (cookers.length === 0) {
        // nothing to smelt in: the one-furnace smelt
        d.log?.info('smelt: no cooker of my own to split into: one furnace');
        this.phase = 'furnace';
        return this.run(d, cancelled);
      }
      const sorted = [...cookers].sort((a, b) => cookerWeight(b.block) - cookerWeight(a.block));
      const { shares, m } = chooseShares(n, sorted.map((c) => cookerWeight(c.block)), d.slots(), (x) => d.needed?.(x) ?? 0);
      const used = sorted.slice(0, m);
      // (a stopped split's cookers used again are picked up with this one's)
      for (const c of used) if (smelter.splitLeft(c.p) && !this.splitPlaced.some((q) => q.p.x === c.p.x && q.p.y === c.p.y && q.p.z === c.p.z)) this.splitPlaced.push(c);
      const portions = assignInputs([...have.entries()], shares);
      this.splitRun = new SplitSmelt(used, portions);
      this.splitLabel = cookersWords(used.map((c) => c.block));
      d.log?.info(`smelt: split ${plural(n, 'item')} into ${this.splitLabel}: ${portions.map((ps, i) => `${used[i]!.block} ${used[i]!.p.x} ${used[i]!.p.y} ${used[i]!.p.z} ${ps.map((p) => `${p.count} ${p.name}`).join(' + ')}`).join('; ')}`);
      this.phase = 'splitRun';
    }
    if (this.phase === 'splitRun') {
      const run = this.splitRun!;
      const reason = await run.run({ cook: (o, c) => d.cooker.cook(o, c), slots: () => d.slots(), now, ...(d.log ? { log: d.log } : {}) }, cancelled);
      if (cancelled()) return false;
      this.reason = reason;
      this.cook = { ok: reason === 'done', reason, cooked: { ...run.cooked }, fuel: { ...run.fuel }, put: run.put, ticks: Math.round(run.ms / 50) };
      this.phase = 'pickUp';
    }
    if (this.phase === 'pickUp') {
      this.splitPick = await smelter.pickUp(this.splitPlaced, this.splitRun?.holding() ?? [], cancelled);
      if (cancelled()) return false;
      this.phase = 'done';
    }
    return true;
  }

  result(): SmeltJobResult {
    const split: SplitOutcome | undefined = this.splitRun ? { label: this.splitLabel, cookers: this.splitRun.cookers.length, seconds: Math.round(this.splitRun.ms / 1000), ...(this.splitPick ? { pickUp: this.splitPick } : {}) } : undefined;
    return { ok: this.reason === 'done' || this.reason === 'left', reason: this.reason, ...(this.furnace ? { furnace: this.furnace } : {}), crafted: this.crafted, ...(this.cook ? { cook: this.cook } : {}), ...(this.req.at && this.req.limit === 0 ? { take: true as const } : {}), ...(split ? { split } : {}) };
  }

  line(d: SmeltDeps): string {
    if (this.phase === 'split') return 'smelt: setting my furnaces down';
    if (this.phase === 'splitRun') return `smelt in ${this.splitLabel}: ${d.cooker.phase === 'idle' ? (this.splitRun?.phase ?? 'smelting') : d.cooker.phase}`;
    if (this.phase === 'pickUp') return 'smelt: picking my furnaces up';
    if (this.phase === 'furnace') return this.req.kind === 'furnace' ? 'placing a furnace' : 'smelt: placing a furnace';
    if (this.phase === 'smelt') return d.cooker.phase === 'idle' ? (this.shell?.closed ? 'smelting (in a shell)' : 'smelting') : `${d.cooker.phase}${this.shell?.closed ? ' (in a shell)' : ''}`;
    if (this.phase === 'open') return 'smelt: in the shell until it is safe to open';
    return this.req.kind;
  }
}

export class SmeltProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name: string;
  readonly result: Promise<SmeltJobResult>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: SmeltJobResult) => void;
  readonly job: SmeltJob;
  private readonly d: SmeltDeps;

  constructor(d: SmeltDeps, job: SmeltJob) {
    super();
    this.d = d;
    this.job = job;
    this.name = job.req.kind;
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, smeltResult);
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
      },
      (err: unknown) => {
        this.d.log?.warn(`${this.name}: ${err instanceof Error ? err.message : String(err)}`);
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

  /** Decision 0152: the furnace's count going down (the cooker's line), the body and the inventory count too. */
  stallSignal(): Progress {
    return { value: `${this.job.phase} ${this.d.cooker.phase} ${this.job.splitRun?.phase ?? ''}` };
  }

  /** In the shell by night until it is safe to open: waiting on purpose. */
  waitingFor(): string | undefined {
    return this.job.phase === 'open' ? 'in the shell until it is safe to open' : undefined;
  }

  status(): ProcessStatus {
    return { line: this.job.line(this.d) };
  }
}
