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
// - Track RF37: a one-furnace `!smelt` with no furnace where the cooker looks sets one of its own down by the split's
//   rules (Smelter.placeOne) and picks it up after the smelt (`pickOne`); the end line counts the cookers that smelted;
//   a smelt whose input left the inventory before it went in says so.
// Both are user processes (priority 40): guard, flee and night pre-empt them; a resume goes on with what is left.
import { plural } from '../../core/style.ts';
import type { Logger } from '../../log.ts';
import type { CookOptions, CookResult } from '../../skills/food/cook.ts';
import type { FurnaceResult } from '../../skills/food/furnace.ts';
import { cookersWords, SplitSmelt, assignInputs, chooseShares, cookerWeight, type SplitCooker } from '../../skills/food/split.ts';
import type { Smelter, SmelterPickUp, SmelterPlan } from '../../skills/food/smelter.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import type { SmeltShell } from '../smelt-shell.ts';
import { fuelValue } from '../../skills/food/finder.ts';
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
  /** Track RF37: the furnace where the cooker looks (the one a one-furnace smelt uses), if one stands there. */
  furnaceThere?(): Vec3 | undefined;
  /**
   * Track RF57: the inputs `names` out of the home chests until `want` of them are carried, and the fuel for them (loose
   * stacks, never a machine's chest); what is carried of them after.
   */
  fetchInputs?(names: readonly string[], want: number, cancelled: () => boolean): Promise<number>;
  /**
   * Track RF60 (Realm check 56): the fuel for `items` out of the home chests (coal, else charcoal; loose stacks, never a
   * machine's chest) when what is carried smelts fewer; the smelt value of the fuel loose at home before the take
   * (undefined: away from home). On the Realm `!smelt raw_iron 8` with no fuel carried took a furnace out of the home
   * chests and set it down but no coal (746 at home): RF57's take brought fuel only with an input it fetched.
   */
  fetchFuel?(items: number, cancelled: () => boolean): Promise<number | undefined>;
  /** Track RF62: a cooker of the bot's own standing near home that takes every one of `names` (the fastest), if any. */
  ownCooker?(names: readonly string[]): Vec3 | undefined;
  log?: Logger;
}

/** Track RF62: the items the carried fuel smelts (coal 8, a plank 1.5, ...). */
export function fuelCarried(slots: readonly (ItemStack | null)[]): number {
  return slots.slice(0, 36).reduce((a, s) => a + (s && s.count > 0 ? s.count * fuelValue(s.name) : 0), 0);
}

/**
 * Track RF62: why a cook has no cooker of its own, in words (`none carried, none in the chests at home and too little
 * cobblestone to craft one`), from the set-down's result.
 */
export function ownWhyWords(r: FurnaceResult): string {
  if (r.ok) return '';
  if (r.detail === 'cookFurnace is off') return 'no furnace or smoker of mine standing near home, and cookFurnace is off';
  switch (r.reason) {
    case 'no_furnace_item':
      return 'no furnace or smoker of mine: none carried or in the chests at home, and too little cobblestone to craft one';
    case 'no_spot':
      return 'no free spot for one of mine by home (2 off the owner\'s things, outside every build, a way out kept)';
    case 'walk_failed':
      return `the walk to a spot for one of mine failed${r.detail ? ` (${r.detail})` : ''}`;
    default:
      return `none of mine set down (${r.detail ?? r.reason.replace(/_/g, ' ')})`;
  }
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
  /**
   * Track RF37: the inputs carried when the job was asked for (`!smelt`): a smelt that put nothing in says which of them
   * left the inventory before it ran (on the Realm the home chore's unload stored the 8 raw iron of a `!smelt raw_iron 8`
   * asked as it finished). Default: what is carried when the job first runs.
   */
  have?: ReadonlyMap<string, number>;
  /**
   * Track RF57: the input is in the home chests, not carried (on the Realm the idle unload had stored the 12 raw iron just
   * mined and `!smelt raw_iron 12` said `nothing to smelt`): `names` taken out of them first until `want` are carried,
   * with the fuel for them (SmeltDeps.fetchInputs); then the smelt as any.
   */
  fetch?: { names: readonly string[]; want: number };
  /**
   * Track RF62 (Realm check 58): the cook (`!cook`, the food chore's cook at home: chat/commands-smelt.ts `smeltCook`). Its
   * cooker is one of the bot's own: one standing near home (SmeltDeps.ownCooker), else one set down by the split's rules
   * (a smoker carried or at home before a furnace, a furnace out of the home chests before a crafted one) and picked up
   * after; never one set down by the old ring rule (`placeFurnace`: on the Realm it stood between the owner's enchanting
   * table and its bookshelves). Others' cookers near home only when no own one can be had, never one seen holding another's
   * things, walks bounded. `place` false (the chore with `cookFurnace` off): no cooker set down.
   */
  cook?: { place: boolean };
}

/** Track SM2: how a split smelt went: its cookers in words, its time, what was picked up. */
export interface SplitOutcome {
  /** `4 of my own furnaces` (Track RF37: the ones that smelted) */
  label: string;
  /** cookers in the run. */
  cookers: number;
  seconds: number;
  pickUp?: SmelterPickUp;
  /** Track RF37: the cookers out of the run that smelted nothing, with why. */
  out?: string[];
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
  /** Track RF37: the furnace a one-furnace smelt set down of its own, picked up after (or left, with why). */
  pickUp?: SmelterPickUp;
  /** Track RF37: nothing went in: the inputs carried when the job started and gone since (name, count). */
  gone?: { name: string; n: number }[];
  /** Track RF57: the input to take out of the home chests: its names, the count asked carried, the count carried after. */
  fetch?: { names: readonly string[]; want: number; got: number };
  /**
   * Track RF60: a smelt that ended `no_fuel`: the items it had to smelt and the fuel loose at home before its take (smelt
   * value; undefined: away from home): the line names the fuel missing, not the furnace.
   */
  noFuel?: { items: number; name: string; home: number | undefined };
  /** Track RF62: the cook had no cooker of its own and went to others' (or found none): why, in words. */
  ownWhy?: string;
}

/** Track RF60: the fuel `items` take, in words: `1 coal or charcoal (or 6 planks or logs)`. */
export function fuelNeedWords(items: number): string {
  return `${Math.ceil(items / 8)} coal or charcoal (or ${Math.ceil(items / 1.5)} planks or logs)`;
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
  phase: 'furnace' | 'smelt' | 'open' | 'done' | 'split' | 'splitRun' | 'pickUp' | 'pickOne' = 'furnace';
  /** Track RF37: the inputs carried when the job was asked for, else first ran (a smelt that put nothing in says which are gone). */
  private startHave: ReadonlyMap<string, number> | undefined;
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
    if (!this.startHave && this.req.kind === 'smelt' && this.req.inputs) this.startHave = this.req.have ?? this.req.inputs(d.slots());
    try {
      return await this.step(d, cancelled);
    } finally {
      this.lastSlots = d.slots().map((x) => (x ? { ...x } : null));
    }
  }

  /** Track RF37: the inventory as the last run left it (a smelt that put nothing in reads what is gone from it). */
  private lastSlots: (ItemStack | null)[] | undefined;

  /** Track RF57: the input taken out of the home chests (once; a pre-empted take goes on at the resume). */
  private fetched = false;
  /** Track RF57: of the inputs to take out of the home chests, how many were carried after the take. */
  fetchedHave: number | undefined;
  /** Track RF60: the fuel taken out of the home chests (once); the fuel loose at home before it (smelt value). */
  private fuelLooked = false;
  private fuelHome: number | undefined;
  /** Track RF60: every cooker there held another's things: the smelt's own furnace was set down instead (once). */
  private ownTried = false;
  /** Track RF60: that furnace, the only one the cook then uses. */
  private ownOnly: Vec3 | undefined;
  private noFuel: SmeltJobResult['noFuel'];
  /** Track RF62: why the cook had no cooker of its own (it went to others' near home). */
  private ownWhy: string | undefined;

  /**
   * Track RF62: the cook's cooker of its own: one this job set down still standing, one standing near home
   * (SmeltDeps.ownCooker), else one set down by the split's rules (`placeOne`: a smoker for food when one is carried or
   * at home) when the request allows it, never with no fuel to burn in it (`no_fuel`: nothing set down).
   */
  private async cookCooker(d: SmeltDeps, cancelled: () => boolean): Promise<FurnaceResult | 'no_fuel'> {
    const names = [...this.req.inputs!(d.slots()).keys()];
    const mine = this.splitPlaced.find((c) => d.smelter!.standing(c));
    if (mine) return { ok: true, pos: { ...mine.p }, walked: false, already: true };
    const own = d.ownCooker?.(names);
    if (own) return { ok: true, pos: { ...own }, walked: false, already: true };
    if (!this.req.cook?.place) return { ok: false, reason: 'no_spot', detail: 'cookFurnace is off' };
    if (fuelCarried(d.slots()) <= 0) {
      const items = Math.min([...this.req.inputs!(d.slots()).values()].reduce((a, b) => a + b, 0), this.req.limit ?? Infinity);
      this.noFuel = { items, name: names[0] ?? 'items', home: this.fuelHome };
      d.log?.info(`cook: no fuel carried for ${items} ${names[0] ?? 'items'}${this.fuelHome !== undefined ? ` and ${this.fuelHome > 0 ? 'the coal at home did not come out' : 'none loose at home'}` : ' (the chests at home are not in reach)'}: no cooker set down`);
      return 'no_fuel';
    }
    const o = await d.smelter!.placeOne(this.splitPlaced, cancelled, names);
    if (o.crafted) this.crafted = true;
    return o.r;
  }

  private async step(d: SmeltDeps, cancelled: () => boolean): Promise<boolean> {
    // Track RF57: the input (and its fuel) out of the home chests first
    if (this.phase === 'furnace' && this.req.fetch && !this.fetched && d.fetchInputs) {
      const f = this.req.fetch;
      const got = await d.fetchInputs(f.names, f.want, cancelled);
      if (cancelled()) return false;
      this.fetched = true;
      this.fetchedHave = got;
      this.startHave = this.req.inputs!(d.slots());
      d.log?.info(`smelt: ${got} of ${f.want} ${f.names[0]} carried after the take from the chests at home`);
      if (got <= 0) {
        this.reason = 'not_fetched';
        this.phase = 'done';
        return true;
      }
    }
    // Track RF60 (Realm check 56): the fuel out of the home chests whenever the carried fuel smelts fewer than the input
    // (RF57 took it only with an input it fetched), before the split plans its cookers by the carried fuel
    if (this.phase === 'furnace' && this.req.kind === 'smelt' && !this.fuelLooked && d.fetchFuel && !this.req.at) {
      this.fuelLooked = true;
      const total = Math.min([...this.req.inputs!(d.slots()).values()].reduce((a, b) => a + b, 0), this.req.limit ?? Infinity);
      if (total > 0) {
        this.fuelHome = await d.fetchFuel(total, cancelled);
        if (cancelled()) return false;
      }
    }
    // Track SM2: more than 8 items into the bot's own cookers, side by side (no furnace placed first)
    // (Track RF62: a cook that may set nothing down splits into nothing new: one cooker of its own or another's)
    if (this.phase === 'furnace' && this.req.kind === 'smelt' && this.req.split && d.smelter && !this.splitLooked && !this.req.at && !this.req.leave && (this.req.cook?.place ?? true)) {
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
    if (this.phase === 'furnace' && this.req.cook && d.smelter && !this.req.at) {
      // Track RF62: the cook's own cooker (standing, else set down by the split's rules), else others' near home
      const r = await this.cookCooker(d, cancelled);
      if (cancelled()) return false;
      if (r === 'no_fuel') {
        this.reason = 'no_fuel';
        this.phase = 'done';
        return true;
      }
      this.ownTried = true; // (RF60's own furnace after a busy one: the cook looked for its own already)
      if (r.ok) {
        this.furnace = r;
        this.ownOnly = { ...r.pos };
      } else {
        this.ownWhy = ownWhyWords(r);
        d.log?.info(`cook: ${this.ownWhy}: a free cooker near home instead`);
      }
      this.phase = 'smelt';
    }
    if (this.phase === 'furnace') {
      // Track RF37: a `!smelt`'s own furnace by the split's rules (picked up after), else one set down as before
      const own = this.req.kind === 'smelt' && this.req.split === true && d.smelter !== undefined && !this.req.at && !this.req.leave;
      const place = async (): Promise<FurnaceResult> => {
        if (!own) return d.placeFurnace(cancelled);
        const mine = this.splitPlaced.find((c) => d.smelter!.standing(c));
        if (mine) return { ok: true, pos: { ...mine.p }, walked: false, already: true };
        const there = d.furnaceThere?.();
        if (there) return { ok: true, pos: there, walked: false, already: true };
        const o = await d.smelter!.placeOne(this.splitPlaced, cancelled);
        if (o.crafted) this.crafted = true;
        // no cell by the split's rules: set down where the cooker looks, as before (left standing)
        return !o.r.ok && o.r.reason === 'no_spot' ? d.placeFurnace(cancelled) : o.r;
      };
      let r = await place();
      if (cancelled()) return false;
      if (!r.ok && r.reason === 'no_furnace_item' && d.makeFurnace && !this.crafted) {
        // (`!smelt` may craft its furnace from the night shell's 16 cobblestone too, as before)
        const made = await d.makeFurnace(cancelled);
        if (cancelled()) return false;
        if (made && d.furnacesCarried() > 0) {
          this.crafted = true;
          r = await place();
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
      if (this.ownOnly && !this.inFurnace) o.only = this.ownOnly; // (Track RF60: the smelt's own furnace, the others held another's)
      // (Track RF62: a cook with no cooker of its own: others' near home, never one seen holding another's things, near walks)
      if (this.req.cook && !o.only) {
        o.skipForeign = true;
        o.nearWalk = true;
      }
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
      // Track RF60 (Realm check 56): every cooker there held another's things and nothing went in (the demo furnace with 1
      // coal not the bot's: `!smelt sand 4 changed nothing (furnace busy)` and the build refused): the smelt's own furnace
      // set down (one from the home chests, else crafted; picked up after) and the smelt in it
      if (r.reason === 'furnace_busy' && (r.put ?? 0) === 0 && Object.keys(r.cooked).length === 0 && !this.ownTried && this.req.kind === 'smelt' && this.req.split === true && d.smelter && !this.req.at && !this.req.leave) {
        this.ownTried = true;
        d.log?.info('smelt: the furnaces there hold things that are not mine: setting my own down');
        if (this.shell?.closed) {
          await this.shell.open(cancelled); // (closed round the other's furnace: the new one gets its own)
          if (cancelled()) return false;
        }
        const o2 = await d.smelter.placeOne(this.splitPlaced, cancelled);
        if (cancelled()) return false;
        if (o2.crafted) this.crafted = true;
        if (o2.r.ok) {
          this.furnace = o2.r;
          this.ownOnly = { ...o2.r.pos };
          return this.step(d, cancelled);
        }
        d.log?.info(`smelt: no furnace of my own (${o2.r.reason})`);
      }
      if (r.reason === 'no_fuel') {
        const left = [...this.req.inputs!(d.slots())];
        const items = Math.min(left.reduce((a, [, n]) => a + n, 0), this.req.limit !== undefined ? this.req.limit - this.put : Infinity);
        this.noFuel = { items, name: left[0]?.[0] ?? 'items', home: this.fuelHome };
      }
      this.reason = r.reason;
      this.phase = 'open';
    }
    if (this.phase === 'open') {
      // out of the shell (by night at dawn); a pre-emption leaves it standing for the resume
      if (this.shell?.closed) {
        await this.shell.open(cancelled);
        if (cancelled()) return false;
      }
      this.phase = this.splitPlaced.length && d.smelter ? 'pickOne' : 'done';
    }
    if (this.phase === 'pickOne') {
      // Track RF37: the furnace this smelt set down of its own, picked up (one that still holds something stays)
      const l = this.cook?.leftIn;
      const at = this.furnace?.ok ? this.furnace.pos : undefined;
      const what = l ? [l.input ? `${l.input.count} ${l.input.name}` : undefined, l.output ? `${l.output.count} ${l.output.name}` : undefined].filter(Boolean).join(', ') : '';
      this.splitPick = await d.smelter!.pickUp(this.splitPlaced, at && what ? [{ p: at, what }] : [], cancelled);
      if (cancelled()) return false;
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
    // (Track RF37: the cookers that smelted, not the ones out of the run before they did)
    const run = this.splitRun;
    const smelters = run?.smelters() ?? [];
    const out = run?.dropped() ?? [];
    const split: SplitOutcome | undefined = run ? { label: smelters.length ? cookersWords(smelters.map((c) => c.block)) : this.splitLabel, cookers: smelters.length || run.cookers.length, seconds: Math.round(run.ms / 1000), ...(this.splitPick ? { pickUp: this.splitPick } : {}), ...(out.length ? { out } : {}) } : undefined;
    const one = !run && this.splitPick ? { pickUp: this.splitPick } : {};
    return { ok: this.reason === 'done' || this.reason === 'left', reason: this.reason, ...(this.furnace ? { furnace: this.furnace } : {}), crafted: this.crafted, ...(this.cook ? { cook: this.cook } : {}), ...(this.req.at && this.req.limit === 0 ? { take: true as const } : {}), ...(split ? { split } : {}), ...one, ...this.goneOf(), ...(this.req.fetch && this.fetchedHave !== undefined ? { fetch: { ...this.req.fetch, got: this.fetchedHave } } : {}), ...(this.noFuel && this.reason === 'no_fuel' ? { noFuel: this.noFuel } : {}), ...(this.ownWhy ? { ownWhy: this.ownWhy } : {}) };
  }

  /** Track RF37: a smelt that put nothing in: the inputs it started with that are not carried any more. */
  private goneOf(): { gone?: { name: string; n: number }[] } {
    if (this.req.kind !== 'smelt' || this.req.at || this.put > 0 || this.smelted > 0 || (this.splitRun?.put ?? 0) > 0 || !this.startHave || !this.lastSlots) return {};
    const now = this.req.inputs!(this.lastSlots);
    const gone = [...this.startHave].filter(([name, n]) => (now.get(name) ?? 0) < n).map(([name, n]) => ({ name, n: n - (now.get(name) ?? 0) }));
    return gone.length ? { gone } : {};
  }

  line(d: SmeltDeps): string {
    if (this.phase === 'split') return 'smelt: setting my furnaces down';
    if (this.phase === 'splitRun') return `smelt in ${this.splitLabel}: ${d.cooker.phase === 'idle' ? (this.splitRun?.phase ?? 'smelting') : d.cooker.phase}`;
    if (this.phase === 'pickUp') return 'smelt: picking my furnaces up';
    if (this.phase === 'pickOne') return 'smelt: picking my furnace up';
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
