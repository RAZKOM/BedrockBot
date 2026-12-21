// Track FD2, docs/food.md "Shearing": `!shear` as a user process around ShearJobs (skills/food/shear.ts Shearer).
//
// - ShearJob: the shears first (the best usable pair carried; else out of the carried boxes and the chests at home when
//   home is in reach, Supply.ensure; else a pair crafted from 2 iron ingots carried, the crafter's 2 x 2 grid), then the
//   Shearer over the sheep of the areas (round the bot, and penned at home), the wool picked up as it goes.
// - ShearProcess (user, `!shear`): guard, night and flee pre-empt it like any command; it goes on afterwards with the
//   sheep it has not sheared yet (the count asked is kept across the passes).
import type { Logger } from '../../log.ts';
import { ThreatHold } from '../../skills/food/pen.ts';
import { colourLine, SHEARS, shearsLine, woolCounts, type SheepCount, type ShearArea, type ShearResult } from '../../skills/food/shear.ts';
import type { ItemStack, Vec3 } from '../../world/types.ts';
import { plural } from '../../chat/style.ts';
import { BaseProcess, PRIORITY, type ProcessStatus, type StopReason } from './manager.ts';
import { counted, done, failed, partial, type JobResult } from './result.ts';
import type { Progress } from './watchdog.ts';

/** The storage and craft side (chat/commands-shear.ts wires Supply and the crafter). */
export interface ShearsSource {
  /** Shears out of the carried boxes, then the chests at home (when in reach); how many came and why none. */
  fromStore(cancelled: () => boolean): Promise<{ got: number; why?: string | undefined }>;
  /** Shears are in a carried box or the chests at home (in reach). */
  stored(): boolean;
  /** Loose iron ingots. */
  iron(): number;
  /** One pair from 2 iron ingots (the crafter's reply line). */
  craft(cancelled: () => boolean): Promise<{ ok: boolean; line: string }>;
  /** Track RF62: shears in the chests at home while the bot is not by them (none: 0). */
  farHome?(): number;
}

/**
 * Track RF62 (Realm check 58): why there are no shears, in words: with shears in the chests at home and the bot away from
 * them, said so (it said `none at home` with a pair in a chest at home, out of reach from the demo base).
 */
export function noShearsWords(worn: boolean, farHome = 0): string {
  const far = farHome > 0 ? ` (${farHome} in the chests at home, out of reach from here: !get shears there)` : '';
  return worn ? `my shears are worn down to toolWearLimit${far}, and no 2 iron ingots to make new ones` : `no shears ${farHome > 0 ? 'carried or in my boxes' : '(carried, in my boxes or at home)'}${far} and no 2 iron ingots to make some`;
}

export interface ShearDeps {
  shearer: {
    shear(o: { areas: readonly ShearArea[]; max?: number | undefined; colour?: string | undefined; hold?: ThreatHold | undefined }, cancelled: () => boolean): Promise<ShearResult>;
    shearsSlot(): number | undefined;
    count(o: { areas: readonly ShearArea[]; colour?: string | undefined }): SheepCount;
  };
  source: ShearsSource;
  /** The areas now (the bot's radius, the pen at home). */
  areas(radius: number): ShearArea[];
  inventory: { readonly slots: readonly (ItemStack | null)[] };
  /** Cancel the running skill (walk, withdrawal, craft) on a pause / stop. */
  cancel(): void;
  /** After a pass: walk home when nothing is queued (only for a pass that started at home). */
  afterJob?(): void;
  log?: Logger;
  now?: () => number;
}

export interface ShearJobOptions {
  radius: number;
  /** Sheep at most (undefined: every one of the areas). */
  max?: number | undefined;
  colour?: string | undefined;
  /** Track RF64: the stands for a hostile over the job's passes (ShearProcess makes one). */
  hold?: ThreatHold | undefined;
}

export interface ShearReport {
  ok: boolean;
  sheared: number;
  sheep: Record<string, number>;
  wool: Record<string, number>;
  refused: number;
  /** How the shears came: `from the chests at home`, `crafted from 2 iron ingots`. */
  shears?: string;
  /** Why it stopped short (no shears, no sheep, a hostile). */
  short?: string;
  /** The sheep left at the end: lambs, sheared, other colours. */
  seen?: SheepCount;
  perSheep: number[];
  reason: ShearResult['reason'] | 'interrupted';
  ms: number;
  /** Track RF30: the sheep behind a crowded pen gate (`3 sheep behind the crowded gate at x y z`). */
  behind?: string;
  /** Track RF30: wool dropped in a pen behind its crowded gate and left there. */
  woolLeft?: { n: number; at: Vec3 };
}

const blank = (): ShearReport => ({ ok: false, sheared: 0, sheep: {}, wool: {}, refused: 0, perSheep: [], reason: 'done', ms: 0 });

/** Why a shearing found nothing to do, in words. */
export function noSheepWhy(c: SheepCount | undefined, radius: number, colour: string | undefined): string {
  const what = colour ? `${colour.replace(/_/g, ' ')} sheep` : 'sheep';
  const parts: string[] = [];
  if (c?.lambs) parts.push(plural(c.lambs, 'lamb'));
  if (c?.sheared) parts.push(`${c.sheared} sheared`);
  if (c?.other) parts.push(`${c.other} of another colour`);
  return `no ${what} to shear within ${radius} blocks or in the pen at home${parts.length ? ` (${parts.join(', ')})` : ''}`;
}

/** One pass: the shears, then the sheep. */
export class ShearJob {
  readonly opts: ShearJobOptions;
  phase = 'starting';
  constructor(opts: ShearJobOptions) {
    this.opts = opts;
  }

  /** The best usable shears carried, or got: undefined when there are; else why none. */
  private async shears(d: ShearDeps, rep: ShearReport, cancelled: () => boolean): Promise<string | undefined> {
    if (d.shearer.shearsSlot() !== undefined) return undefined;
    const worn = d.inventory.slots.slice(0, 36).some((s) => s?.name === SHEARS);
    if (d.source.stored()) {
      this.phase = 'shears out of the chests';
      const r = await d.source.fromStore(cancelled);
      if (cancelled()) return 'stopped';
      if (r.got > 0 && d.shearer.shearsSlot() !== undefined) {
        rep.shears = 'shears from my boxes or the chests at home';
        return undefined;
      }
      d.log?.info(`shear: shears out of the chests: ${r.why ?? 'none came'}`);
    }
    if (d.source.iron() >= 2) {
      this.phase = 'crafting shears';
      const r = await d.source.craft(cancelled);
      if (cancelled()) return 'stopped';
      if (r.ok && d.shearer.shearsSlot() !== undefined) {
        rep.shears = 'shears crafted from 2 iron ingots';
        return undefined;
      }
      return `no shears: ${r.line}`;
    }
    return noShearsWords(worn, d.source.farHome?.() ?? 0);
  }

  async run(d: ShearDeps, cancelled: () => boolean): Promise<ShearReport> {
    const rep = blank();
    const t0 = (d.now ?? (() => performance.now()))();
    const end = (reason: ShearReport['reason']): ShearReport => {
      rep.reason = reason;
      rep.ok = rep.sheared > 0;
      rep.ms = (d.now ?? (() => performance.now()))() - t0;
      this.phase = 'done';
      return rep;
    };
    const o = this.opts;
    const before = d.shearer.count({ areas: d.areas(o.radius), colour: o.colour });
    if (before.targets.length === 0) {
      rep.seen = before;
      rep.short = noSheepWhy(before, o.radius, o.colour);
      return end('no_sheep');
    }
    const no = await this.shears(d, rep, cancelled);
    if (cancelled()) return end('interrupted');
    if (no) {
      rep.short = no;
      return end('no_shears');
    }
    this.phase = 'shearing';
    const r = await d.shearer.shear({ areas: d.areas(o.radius), max: o.max, colour: o.colour, ...(o.hold ? { hold: o.hold } : {}) }, cancelled);
    rep.sheared = r.sheared;
    rep.sheep = r.sheep;
    rep.wool = r.wool;
    rep.refused = r.refused;
    rep.perSheep = r.perSheep;
    if (r.behind) rep.behind = r.behind;
    if (r.woolLeft) rep.woolLeft = r.woolLeft;
    if (r.reason === 'interrupted') return end('interrupted');
    rep.seen = d.shearer.count({ areas: d.areas(o.radius), colour: o.colour });
    if (r.reason === 'hostile') rep.short = `stopped for ${r.threat ?? 'a hostile'}`;
    else if (r.reason === 'no_shears') rep.short = 'the shears wore down to toolWearLimit';
    else if (r.reason === 'refused') rep.short = 'the sheep near were not sheared (the server refused)';
    // Track RF31 (Realm check 31): the sheep left are the ones behind a crowded gate: not `no sheep to shear within 16 blocks`
    else if (r.reason === 'no_sheep' && !r.behind && !r.woolLeft) rep.short = noSheepWhy(rep.seen, o.radius, o.colour);
    return end(r.reason);
  }

  line(): string {
    return `shear (${this.phase})`;
  }
}

/** `shear: 3 sheep sheared (2 white, 1 red), 7 wool picked up (5 white, 2 red) in 31 s, 8.2 s a sheep; ...`. */
export function shearReply(r: ShearReport, shearsNow?: ItemStack | null): string {
  const head = r.sheared > 0 ? `shear: ${plural(r.sheared, 'sheep', 'sheep')} sheared (${colourLine(r.sheep)})` : 'shear: no sheep sheared';
  const woolN = Object.values(r.wool).reduce((a, b) => a + b, 0);
  const avg = r.perSheep.length ? r.perSheep.reduce((a, b) => a + b, 0) / r.perSheep.length / 1000 : 0;
  const body = r.sheared > 0 ? `, ${woolN} wool picked up${woolN ? ` (${colourLine(r.wool)})` : ''} in ${Math.round(r.ms / 1000)} s, ${avg.toFixed(1)} s a sheep` : '';
  const tail: string[] = [];
  if (r.reason === 'interrupted') tail.push('stopped');
  if (r.short && (r.sheared === 0 || r.reason !== 'no_sheep')) tail.push(r.short);
  // Track RF29 (Realm check 29): sheep a click was refused on (the server did not shear them) are said too
  if (r.refused > 0 && r.reason !== 'refused') tail.push(`${r.refused} not sheared (the server refused)`);
  // Track RF30: the sheep behind a crowded pen gate, and wool left in a pen, said as such (not as `no sheep`)
  if (r.behind) tail.push(r.behind);
  if (r.woolLeft) tail.push(`${r.woolLeft.n} wool left in the pen at ${r.woolLeft.at.x} ${r.woolLeft.at.y} ${r.woolLeft.at.z} (its gate crowded)`);
  const left: string[] = [];
  if (r.seen?.lambs) left.push(plural(r.seen.lambs, 'lamb'));
  // Track RF30: the sheep already sheared before this run (the count at the end holds this run's too: `left: 4 sheared` after 5)
  const before = Math.max(0, (r.seen?.sheared ?? 0) - r.sheared);
  if (before) left.push(`${before} sheared before`);
  if (r.sheared > 0 && left.length) tail.push(`left: ${left.join(', ')}`);
  if (r.shears) tail.push(r.shears);
  if (r.sheared > 0) tail.push(shearsLine(shearsNow));
  return `${head}${body}${tail.length ? `; ${tail.join('; ')}` : ''}`;
}

/**
 * Track RF29: the last shearing's end line as `!shear status` says it after `last: `, without its own `shear: ` head
 * (the status line has it), as RF28 did for the fish.
 */
export function shearStatusLast(line: string): string {
  return line.replace(/^shear: /, '');
}

/** Decision 0150: the sheep asked for (or every one near), what came. */
export function shearResult(r: ShearReport, want: number | undefined, stoppedWhy?: string): JobResult {
  if (stoppedWhy) return partial(stoppedWhy, { got: r.sheared });
  // Track RF30: a shearing whose only shortfall is a crowded pen gate (it chose to keep the animals in) is done, said
  const gate = [r.behind, r.woolLeft ? `${r.woolLeft.n} wool left in the pen` : undefined].filter((x): x is string => !!x).join('; ');
  if (gate && r.reason !== 'hostile' && r.reason !== 'no_shears' && r.refused === 0) return done(r.sheared > 0 ? `${plural(r.sheared, 'sheep', 'sheep')} sheared; ${gate}` : gate, { got: r.sheared });
  if (want !== undefined) return counted(r.sheared, want, r.short ?? 'no more sheep to shear near', 'sheep');
  if (r.sheared > 0) return r.short && r.reason !== 'no_sheep' && r.reason !== 'done' ? partial(r.short, { got: r.sheared }) : done(`${plural(r.sheared, 'sheep', 'sheep')} sheared`, { got: r.sheared });
  // Track RF29: nothing to shear is nothing to do, not a failure (it left the away note `job shear failed`)
  if (r.reason === 'no_sheep' && r.refused === 0) return done(r.short ?? 'no sheep to shear', { got: 0 });
  return failed(r.short ?? 'no sheep sheared', { got: 0 });
}

/**
 * Track RF64 (Realm check 60: wool picked up by the guard's walk after a fight cut a pass came in uncounted): the wool of a
 * job by colour, by the world: what came into the inventory since the command (`now` against `before`), and never less
 * than its passes counted (wool stored meanwhile).
 */
export function shearWool(passes: Readonly<Record<string, number>>, before: Readonly<Record<string, number>>, now: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of new Set([...Object.keys(passes), ...Object.keys(now)])) {
    const n = Math.max(passes[k] ?? 0, (now[k] ?? 0) - (before[k] ?? 0));
    if (n > 0) out[k] = n;
  }
  return out;
}

/** `!shear`: a user process around ShearJobs; after a pause it goes on with what is left. */
export class ShearProcess extends BaseProcess {
  readonly kind = 'user' as const;
  readonly name = 'shear';
  readonly result: Promise<ShearReport>;
  readonly outcome: Promise<JobResult>;
  private resolve!: (r: ShearReport) => void;
  private readonly d: ShearDeps;
  private job: ShearJob;
  readonly opts: ShearJobOptions;
  private readonly sum: ShearReport = blank();
  private readonly t0: number;
  /** Track RF64: the wool carried when the command came (the end line counts what came in during the job). */
  private readonly wool0: Record<string, number>;

  constructor(d: ShearDeps, opts: ShearJobOptions) {
    super();
    this.d = d;
    this.opts = { ...opts, hold: opts.hold ?? new ThreatHold() }; // Track RF64: one hold over every pass
    this.job = new ShearJob(this.opts);
    this.t0 = (d.now ?? (() => performance.now()))();
    this.wool0 = woolCounts(d.inventory.slots);
    this.result = new Promise((r) => {
      this.resolve = r;
    });
    this.outcome = this.outcomeFrom(this.result, (r) => shearResult(r, opts.max));
  }

  get priority(): number {
    return PRIORITY.user;
  }

  /** Sheep sheared so far (every pass). */
  get sheared(): number {
    return this.sum.sheared;
  }

  private add(r: ShearReport): void {
    const s = this.sum;
    s.sheared += r.sheared;
    s.refused += r.refused;
    s.perSheep.push(...r.perSheep);
    for (const [k, v] of Object.entries(r.sheep)) s.sheep[k] = (s.sheep[k] ?? 0) + v;
    for (const [k, v] of Object.entries(r.wool)) s.wool[k] = (s.wool[k] ?? 0) + v;
    if (r.shears) s.shears = r.shears;
    if (r.behind) s.behind = r.behind;
    if (r.woolLeft) s.woolLeft = { n: (s.woolLeft?.n ?? 0) + r.woolLeft.n, at: s.woolLeft?.at ?? r.woolLeft.at };
  }

  protected run(t: number): void {
    const left = this.opts.max === undefined ? undefined : this.opts.max - this.sum.sheared;
    const job = new ShearJob({ ...this.opts, max: left });
    this.job = job;
    void job.run(this.d, () => t !== this.token).then(
      (r) => {
        this.add(r);
        if (t !== this.token) return;
        this.finish();
        this.resolve(this.final(r));
        this.d.afterJob?.();
      },
      (err: unknown) => {
        this.d.log?.warn(`shear: ${err instanceof Error ? err.message : String(err)}`);
        this.finish();
        this.resolve(this.final({ ...blank(), short: 'an error (the log has it)' }));
      },
    );
  }

  private final(last: ShearReport): ShearReport {
    const s = this.sum;
    return { ...s, sheep: { ...s.sheep }, wool: shearWool(s.wool, this.wool0, woolCounts(this.d.inventory.slots)), perSheep: [...s.perSheep], ok: s.sheared > 0, reason: last.reason, ms: (this.d.now ?? (() => performance.now()))() - this.t0, ...(last.short ? { short: last.short } : {}), ...(last.seen ? { seen: last.seen } : {}) };
  }

  protected halt(): void {
    this.d.cancel();
  }

  protected override onStopped(_reason: StopReason): void {
    this.resolve(this.final({ ...blank(), reason: 'interrupted' }));
  }

  behaviour(): string {
    return this.job.line();
  }

  /** Decision 0152: the sheep sheared. */
  stallSignal(): Progress {
    return { value: `${this.sum.sheared} ${this.job.phase}` };
  }

  status(): ProcessStatus {
    // Track RF30: `!shear status` heads its line with `shear: ` (was `shear: shear 0 sheep (shearing)`)
    return { line: `${this.sum.sheared}${this.opts.max !== undefined ? `/${this.opts.max}` : ''} sheep sheared (${this.job.phase})` };
  }
}
