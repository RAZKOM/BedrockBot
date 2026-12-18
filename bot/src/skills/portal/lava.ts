// Track NP1 (docs/get.md "Obsidian from lava", docs/dev/nether.md "Building a portal (Track NP1)"): obsidian made by water on
// still lava, the route of `!get obsidian` with the setting `obsidianFromLava` on (off by default until a Realm check).
//
//   site     a still lava block (a source) with air over it; beside that air a cell `pour` whose floor is a whole block
//            (the shore) and one more cell out the bot's `stand`, on a whole block, its feet and head open. The water
//            poured into `pour` (a click on its floor's top) runs over the lava and down onto it. Never a stand with
//            lava at its feet's or head's height within 2 blocks, or any above it: the bot is never in a flow's way
//            (lava runs sideways and down, never up). `risky`: lava within a block of the stand at all (below the feet):
//            a fire resistance potion carried is drunk first
//   job      walk to the stand, pour, wait for the obsidian, take the water back up with the empty bucket, wait for the
//            flows to dry, then dig every obsidian block the water made that has no liquid beside it (with lava beside
//            it the drop would burn) and pick the drops up; again at the next site until n are got or none is left
//   deep     Track RF31: never a pour over lava with more lava (or air) under it, nor with such lava within the water's
//            reach (DEEP_REACH): the obsidian made there is a lid over lava that can never be dug (its drop would fall
//            in). On the Realm (check 31) a pool two deep got a lid and the end line blamed the lack of a place to pour
//            from; now it is refused before the pour, in words (`deepLava`), and an obsidian left undug is the cause
//   rules    Track RF32: never a pour whose obsidian a dig rule that holds for any block there refuses (the base round
//            home, `protectRadius`; a build's cell): every lava cell the water may reach (madeCells) is asked first
//            (`madeRule`, madeRefusal). After a pour that left any of its obsidian for such a rule, or dug none of it, no
//            pour again: the miner gets the rest. On the Realm (check 32) a pool 28 from home got two pours, 12 obsidian
//            none of which could be dug, and no miner after. A pour turns what the water reaches (one 0.5 s pour made
//            15 of a pool): the site whose lava has the fewest lava cells round it goes first, and the end line says
//            how many made blocks were left
import type { Vec3 } from '../../world/types.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { GotoOptions } from '../types.ts';
import type { FrameRead } from './frame.ts';

/** Lava sources are looked for this far round the bot (blocks). */
export const LAVA_SEARCH = 16;
/** Sites tried in one job at most. */
export const POUR_TRIES = 6;
/** Ticks the obsidian is waited for after the pour, and the flows after the water is taken back. */
export const POUR_WAIT = 40;
export const DRY_WAIT = 40;
/** A block farther than this from the eye is walked nearer before it is dug (blocks). */
export const DIG_REACH = 4;
/** Track RF31: lava this near the poured-on block (blocks, each way across, at its height) must have a floor under it. */
export const DEEP_REACH = 4;

export interface PourSite {
  /** The still lava block the water falls onto. */
  lava: Vec3;
  /** The cell the water goes into, and the block whose top is clicked for it. */
  pour: Vec3;
  click: Vec3;
  /** The bot's feet cell. */
  stand: Vec3;
  risky: boolean;
}

const H = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
] as const;

const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
const isLavaName = (n: string): boolean => n === 'lava' || n === 'flowing_lava';
const isLiquid = (n: string): boolean => isLavaName(n) || n === 'water' || n === 'flowing_water';
/** A still lava block (a source: liquid_depth 0). */
export const isLavaSource = (b: { name: string; states?: Readonly<Record<string, unknown>> } | undefined): boolean => !!b && isLavaName(b.name) && Number(b.states?.liquid_depth ?? 0) === 0;
const air = (b: { name: string; boxes: readonly unknown[] } | undefined): boolean => !!b && b.boxes.length === 0 && !isLiquid(b.name) && b.name !== 'unknown' && b.name !== 'fire' && b.name !== 'soul_fire' && b.name !== 'portal';
const whole = (b: { name: string; boxes: readonly (readonly number[])[] } | undefined): boolean => {
  if (b?.boxes.length !== 1 || isLiquid(b.name)) return false;
  const x = b.boxes[0]!;
  return (x[0] ?? 0) <= 0 && (x[1] ?? 0) <= 0 && (x[2] ?? 0) <= 0 && (x[3] ?? 1) >= 1 && (x[4] ?? 1) >= 1 && (x[5] ?? 1) >= 1;
};

/**
 * Track RF31: why the water may not go on the lava at `lava`, else undefined: a lava block at its height within
 * DEEP_REACH (itself first) with more lava under it, or no whole block (air, water, a plant); `at` is that block.
 */
export function deepCause(read: FrameRead, lava: Vec3): { at: Vec3; why: string } | undefined {
  const cells: Vec3[] = [];
  for (let dx = -DEEP_REACH; dx <= DEEP_REACH; dx++) for (let dz = -DEEP_REACH; dz <= DEEP_REACH; dz++) cells.push({ x: lava.x + dx, y: lava.y, z: lava.z + dz });
  cells.sort((a, b) => Math.hypot(a.x - lava.x, a.z - lava.z) - Math.hypot(b.x - lava.x, b.z - lava.z));
  for (const c of cells) {
    if (!isLavaName(read(c)?.name ?? '')) continue;
    const under = read({ x: c.x, y: c.y - 1, z: c.z });
    if (!under) return { at: c, why: 'nothing known under it (not loaded)' };
    if (isLavaName(under.name)) return { at: c, why: 'more lava under it' };
    if (!whole(under)) return { at: c, why: `${under.boxes.length === 0 && !isLiquid(under.name) ? 'air' : under.name} under it` };
  }
  return undefined;
}

/** Track RF31: the nearest of `sources` (from `from`) the water may not go on (`deepCause`), with why; undefined: none. */
export function deepLava(read: FrameRead, sources: readonly Vec3[], from: Vec3): { lava: Vec3; at: Vec3; why: string } | undefined {
  const d = (p: Vec3): number => Math.hypot(p.x + 0.5 - from.x, p.y - from.y, p.z + 0.5 - from.z);
  for (const lava of [...sources].sort((a, b) => d(a) - d(b))) {
    if (!isLavaSource(read(lava))) continue;
    const c = deepCause(read, lava);
    if (c) return { lava, ...c };
  }
  return undefined;
}

/** Track RF31: the refusal of the pour in words (`the lava at 3 63 0 has more lava under it`). */
export function deepWords(x: { at: Vec3; why: string }): string {
  return `the lava at ${fmt(x.at)} has ${x.why}: obsidian made on it could not be dug (its drop would fall into the lava)`;
}

/**
 * Track RF32: the still lava a pour onto `lava` may turn to obsidian: the lava sources at its height within DEEP_REACH
 * (the water's reach on a flat pool), itself first.
 */
export function madeCells(read: FrameRead, lava: Vec3): Vec3[] {
  const out: Vec3[] = [];
  for (let dx = -DEEP_REACH; dx <= DEEP_REACH; dx++)
    for (let dz = -DEEP_REACH; dz <= DEEP_REACH; dz++) {
      const c = { x: lava.x + dx, y: lava.y, z: lava.z + dz };
      if (isLavaSource(read(c))) out.push(c);
    }
  return out.sort((a, b) => Math.hypot(a.x - lava.x, a.z - lava.z) - Math.hypot(b.x - lava.x, b.z - lava.z));
}

/**
 * Track RF32: why the obsidian a pour onto `lava` makes could not be dug whatever lies there (`rule`: the dig rules that
 * hold for any block, the base round home, a build's cell), and where; undefined: none of madeCells is refused.
 */
export function madeCause(read: FrameRead, lava: Vec3, rule: ((p: Vec3) => string | undefined) | undefined): { at: Vec3; why: string } | undefined {
  if (!rule) return undefined;
  for (const c of madeCells(read, lava)) {
    const why = rule(c);
    if (why) return { at: c, why };
  }
  return undefined;
}

/** Track RF32: the nearest of `sources` whose pour is refused by `rule` (madeCause), with why; undefined: none. */
export function madeRefusal(read: FrameRead, sources: readonly Vec3[], from: Vec3, rule: ((p: Vec3) => string | undefined) | undefined): { lava: Vec3; at: Vec3; why: string } | undefined {
  if (!rule) return undefined;
  const d = (p: Vec3): number => Math.hypot(p.x + 0.5 - from.x, p.y - from.y, p.z + 0.5 - from.z);
  for (const lava of [...sources].sort((a, b) => d(a) - d(b))) {
    if (!isLavaSource(read(lava)) || deepCause(read, lava)) continue;
    const c = madeCause(read, lava, rule);
    if (c) return { lava, ...c };
  }
  return undefined;
}

/** Track RF32: a dig rule's reason in words (`protected_area`: inside the base round home). */
export function ruleWords(why: string): string {
  if (why === 'next_to_liquid') return 'lava beside it';
  if (why === 'protected_area') return 'inside the base round home (protectRadius)';
  if (why === 'protected') return "a build's or a player's block";
  return why.replace(/_/g, ' ');
}

/** Track RF32: the refusal of a pour by a dig rule in words. */
export function madeWords(x: { at: Vec3; why: string }): string {
  return `the obsidian it would make at ${fmt(x.at)} could not be dug (${ruleWords(x.why)})`;
}

/**
 * Track RF33: why no water is poured on any of `sources`, in words (undefined: no refusal known): a rule that refuses the
 * obsidian of a pour onto shallow lava first (the base round home, a build's block: the rule that decided, which the
 * owner may change), else deep lava. RC33: inside the base the line named the deep lava 28 off and not protectRadius,
 * which refused the shallow cells by the bot.
 */
export function pourRefusal(read: FrameRead, sources: readonly Vec3[], from: Vec3, rule: ((p: Vec3) => string | undefined) | undefined): string | undefined {
  const refused = madeRefusal(read, sources, from, rule);
  if (refused) return madeWords(refused);
  const deep = deepLava(read, sources, from);
  return deep ? deepWords(deep) : undefined;
}

/**
 * The sites to pour from, for the lava sources `sources`: the safe ones first, then (Track RF32) the ones whose pour
 * turns the least lava, then the nearest `from`. Track RF32: none whose obsidian `rule` refuses (madeCause).
 */
export function pourSites(read: FrameRead, sources: readonly Vec3[], from: Vec3, rule?: (p: Vec3) => string | undefined): PourSite[] {
  const out: PourSite[] = [];
  const lavaAt = (p: Vec3): boolean => isLavaName(read(p)?.name ?? '');
  const turns = new Map<string, number>();
  for (const lava of sources) {
    if (!isLavaSource(read(lava))) continue;
    if (deepCause(read, lava)) continue; // Track RF31: no lid over lava
    if (madeCause(read, lava, rule)) continue; // Track RF32: no obsidian a rule keeps from being dug
    turns.set(fmt(lava), madeCells(read, lava).length);
    const over = { x: lava.x, y: lava.y + 1, z: lava.z };
    if (!air(read(over))) continue;
    for (const [dx, dz] of H) {
      const pour = { x: over.x + dx, y: over.y, z: over.z + dz };
      const click = { x: lava.x + dx, y: lava.y, z: lava.z + dz };
      const stand = { x: pour.x + dx, y: pour.y, z: pour.z + dz };
      if (!air(read(pour)) || !air(read({ ...pour, y: pour.y + 1 })) || !whole(read(click))) continue;
      if (!air(read(stand)) || !air(read({ ...stand, y: stand.y + 1 })) || !whole(read({ ...stand, y: stand.y - 1 }))) continue;
      // never in a flow's way: no lava at the feet's or the head's height within 2, none above the stand
      let flow = false;
      let near = false;
      for (let x = -2; x <= 2 && !flow; x++)
        for (let z = -2; z <= 2 && !flow; z++) {
          for (let y = 0; y <= 1; y++) if (lavaAt({ x: stand.x + x, y: stand.y + y, z: stand.z + z })) flow = true;
          if (Math.abs(x) <= 1 && Math.abs(z) <= 1 && lavaAt({ x: stand.x + x, y: stand.y - 1, z: stand.z + z })) near = true;
        }
      for (let y = 2; y <= 6 && !flow; y++) if (lavaAt({ x: stand.x, y: stand.y + y, z: stand.z })) flow = true;
      if (flow) continue;
      out.push({ lava, pour, click, stand, risky: near });
    }
  }
  const d = (s: PourSite): number => Math.hypot(s.stand.x + 0.5 - from.x, s.stand.y - from.y, s.stand.z + 0.5 - from.z);
  const t = (s: PourSite): number => turns.get(fmt(s.lava)) ?? 0;
  return out.sort((a, b) => Number(a.risky) - Number(b.risky) || t(a) - t(b) || d(a) - d(b));
}

export interface LavaJobDeps {
  blockAt: FrameRead;
  /** Still lava sources round `origin` within `radius` (the loaded world). */
  lavaNear(origin: Vec3, radius: number): Vec3[];
  position(): Vec3 | undefined;
  goto(goal: NavGoal, opts?: GotoOptions): Promise<{ ok: boolean; reason?: string }>;
  /** Pour the water bucket into `p` (the placer, its floor's top clicked). */
  pour(p: Vec3): Promise<{ ok: boolean; reason?: string }>;
  /** The empty bucket on the water at `p`. */
  fill(p: Vec3): Promise<{ ok: boolean; reason?: string }>;
  dig(p: Vec3): Promise<{ ok: boolean; reason?: string }>;
  /** Why the block at `p` may not be dug (the navigator's break rules: a liquid beside it), else undefined. */
  digRule(p: Vec3): string | undefined;
  /**
   * Track RF32: why no block at `p` may be dug whatever it is (the rules that do not ask the block: the base round home,
   * a build's cell), else undefined: asked of every cell a pour may turn before it is poured.
   */
  madeRule?(p: Vec3): string | undefined;
  /** Pick up the drops round the bot. */
  collect(): Promise<void>;
  count(item: string): number;
  /** Drink a fire resistance potion when one is carried: true when drunk. */
  fireResistance?(): Promise<boolean>;
  waitTicks(n: number): Promise<void>;
  log?: { info(m: string): void };
  now?: () => number;
}

export interface LavaEnd {
  /** Obsidian made (lava turned), dug and got (carried more than at the start). */
  made: number;
  dug: number;
  got: number;
  why?: string;
  ms: number;
  /** Track RF32: obsidian the pours made still standing at the end (left on the lava). */
  left?: number;
}

export class LavaObsidianJob {
  private readonly d: LavaJobDeps;
  readonly want: number;
  made = 0;
  dug = 0;
  step = 'starting';
  private readonly start: number;
  private readonly t0: number;
  private readonly tried = new Set<string>();
  /** Track RF31: why made obsidian was left undug (the dig rule's words). */
  private readonly left: string[] = [];
  /** Track RF32: every obsidian block the pours made (the end counts those still standing). */
  private readonly madeAt: Vec3[] = [];
  /** Track RF32: a pour left obsidian a rule keeps from being dug, or dug none of what it made: no pour again. */
  private noMore: string | undefined;

  constructor(d: LavaJobDeps, want: number) {
    this.d = d;
    this.want = want;
    this.start = d.count('obsidian');
    this.t0 = (d.now ?? Date.now)();
  }

  get got(): number {
    return Math.max(0, this.d.count('obsidian') - this.start);
  }

  progress(): string {
    return `${this.step} (${this.got}/${this.want} got, ${this.made} made)`;
  }

  private end(why?: string): LavaEnd {
    const left = this.madeAt.filter((p) => this.d.blockAt(p)?.name === 'obsidian').length;
    return { made: this.made, dug: this.dug, got: this.got, ...(why ? { why } : {}), ms: (this.d.now ?? Date.now)() - this.t0, ...(left ? { left } : {}) };
  }

  async run(cancelled: () => boolean): Promise<LavaEnd> {
    const d = this.d;
    if (d.count('water_bucket') <= 0) return this.end('no water bucket carried');
    for (let n = 0; n < POUR_TRIES && this.got < this.want; n++) {
      const me = d.position();
      if (!me) return this.end('my position is unknown');
      const sources = d.lavaNear(me, LAVA_SEARCH);
      const rule = d.madeRule?.bind(d);
      const sites = pourSites(d.blockAt, sources, me, rule).filter((s) => !this.tried.has(fmt(s.lava)));
      const site = sites[0];
      if (!site) {
        if (this.leftWhy()) return this.end(this.leftWhy());
        if (this.made) return this.end('no more still lava with a safe place to pour from');
        const no = pourRefusal(d.blockAt, sources, me, rule); // (Track RF33: the rule that decided first)
        return this.end(no ? `no water poured: ${no}` : `no still lava within ${LAVA_SEARCH} blocks with a safe place to pour from`);
      }
      this.tried.add(fmt(site.lava));
      const why = await this.pourAt(site, cancelled);
      if (cancelled()) return this.end('stopped');
      if (why) d.log?.info(`obsidian from lava at ${fmt(site.lava)}: ${why}`);
      // Track RF32: a pour whose obsidian could not be dug is not made again
      if (this.noMore && this.got < this.want) {
        d.log?.info(`obsidian from lava: no more pours (${this.noMore})`);
        return this.end(this.leftWhy() ?? this.noMore);
      }
    }
    return this.end(this.got >= this.want ? undefined : (this.leftWhy() ?? (this.made ? 'the obsidian made could not all be dug' : 'no lava turned to obsidian')));
  }

  /** Track RF31: the cause when made obsidian was left undug (`the obsidian made could not all be dug (lava beside it)`). */
  private leftWhy(): string | undefined {
    if (!this.left.length) return undefined;
    const words = [...new Set(this.left.map((r) => ruleWords(r)))];
    return `the obsidian made could not all be dug (${words.join(', ')})`;
  }

  /** One pour at `s`: why it made nothing, else undefined. */
  private async pourAt(s: PourSite, cancelled: () => boolean): Promise<string | undefined> {
    const d = this.d;
    this.step = `walking to the lava at ${fmt(s.lava)}`;
    const w = await d.goto({ type: 'block', p: s.stand }, { timeoutTicks: 2400 });
    if (cancelled()) return 'stopped';
    if (!w.ok) return `the stand ${fmt(s.stand)} not reached (${w.reason ?? 'failed'})`;
    // the lava round the pour before it: what turns is counted against it
    const before: Vec3[] = [];
    for (let x = -4; x <= 4; x++) for (let y = -2; y <= 0; y++) for (let z = -4; z <= 4; z++) {
      const p = { x: s.lava.x + x, y: s.lava.y + y, z: s.lava.z + z };
      if (isLavaSource(d.blockAt(p))) before.push(p);
    }
    if (s.risky && d.fireResistance) await d.fireResistance();
    this.step = `pouring water over the lava at ${fmt(s.lava)}`;
    const r = await d.pour(s.pour);
    if (cancelled()) return 'stopped';
    if (!r.ok && d.count('water_bucket') > 0) return `the water was not poured (${r.reason ?? 'failed'})`;
    for (let t = 0; t < POUR_WAIT && d.blockAt(s.lava)?.name !== 'obsidian'; t += 2) await d.waitTicks(2);
    // the water taken back (the bucket is the route's, and the water would run on)
    this.step = 'taking the water back';
    for (let i = 0; i < 3 && d.count('water_bucket') === 0; i++) {
      await d.fill(s.pour);
      await d.waitTicks(4);
      if (cancelled()) return 'stopped';
    }
    for (let t = 0; t < DRY_WAIT; t += 4) await d.waitTicks(4);
    const made = before.filter((p) => d.blockAt(p)?.name === 'obsidian');
    this.made += made.length;
    this.madeAt.push(...made);
    if (!made.length) return 'no obsidian made';
    const dug0 = this.dug;
    let digs = 0; // (Track PF2: digs tried this pour)
    // dig what is safe to dig, the nearest first
    const me = d.position() ?? s.stand;
    made.sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
    for (const p of made) {
      if (this.got >= this.want) break;
      const rule = d.digRule(p);
      if (rule) {
        d.log?.info(`obsidian at ${fmt(p)} left: ${rule}`);
        this.left.push(rule);
        // Track RF32: a rule that holds for any block there (not the lava beside it): never poured near it again
        if (rule !== 'next_to_liquid') this.noMore ??= `the obsidian made could not be dug (${ruleWords(rule)})`;
        continue;
      }
      this.step = `digging the obsidian at ${fmt(p)}`;
      const at = d.position();
      if (at && Math.hypot(p.x + 0.5 - at.x, p.y + 0.5 - at.y - 1.62, p.z + 0.5 - at.z) > DIG_REACH) {
        await d.goto({ type: 'near', p: { x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 }, r: 3 }, { timeoutTicks: 600, allowBreak: false, allowPlace: false, digWay: false });
        if (cancelled()) return 'stopped';
      }
      const g = await d.dig(p);
      digs++;
      if (cancelled()) return 'stopped';
      if (g.ok) this.dug++;
      await d.collect();
      if (cancelled()) return 'stopped';
    }
    // (Track PF2: only when a dig was tried and failed: obsidian left only for the lava beside it is no reason to stop, as
    // above: the next site is poured. Realm: `no more pours (none of the 1 obsidian made could be dug)` after one block
    // left `next_to_liquid`; the same command 22 s later poured at the next site and got 2 of 2)
    if (this.dug === dug0 && digs > 0 && this.got < this.want) this.noMore ??= `none of the ${made.length} obsidian made could be dug`;
    return undefined;
  }
}
