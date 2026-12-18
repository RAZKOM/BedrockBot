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

/** The sites to pour from, for the lava sources `sources`: the safe ones first, then the nearest `from`. */
export function pourSites(read: FrameRead, sources: readonly Vec3[], from: Vec3): PourSite[] {
  const out: PourSite[] = [];
  const lavaAt = (p: Vec3): boolean => isLavaName(read(p)?.name ?? '');
  for (const lava of sources) {
    if (!isLavaSource(read(lava))) continue;
    if (deepCause(read, lava)) continue; // Track RF31: no lid over lava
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
  return out.sort((a, b) => Number(a.risky) - Number(b.risky) || d(a) - d(b));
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
    return { made: this.made, dug: this.dug, got: this.got, ...(why ? { why } : {}), ms: (this.d.now ?? Date.now)() - this.t0 };
  }

  async run(cancelled: () => boolean): Promise<LavaEnd> {
    const d = this.d;
    if (d.count('water_bucket') <= 0) return this.end('no water bucket carried');
    for (let n = 0; n < POUR_TRIES && this.got < this.want; n++) {
      const me = d.position();
      if (!me) return this.end('my position is unknown');
      const sources = d.lavaNear(me, LAVA_SEARCH);
      const sites = pourSites(d.blockAt, sources, me).filter((s) => !this.tried.has(fmt(s.lava)));
      const site = sites[0];
      if (!site) {
        if (this.leftWhy()) return this.end(this.leftWhy());
        if (this.made) return this.end('no more still lava with a safe place to pour from');
        const deep = deepLava(d.blockAt, sources, me);
        return this.end(deep ? `no water poured: ${deepWords(deep)}` : `no still lava within ${LAVA_SEARCH} blocks with a safe place to pour from`);
      }
      this.tried.add(fmt(site.lava));
      const why = await this.pourAt(site, cancelled);
      if (cancelled()) return this.end('stopped');
      if (why) d.log?.info(`obsidian from lava at ${fmt(site.lava)}: ${why}`);
    }
    return this.end(this.got >= this.want ? undefined : (this.leftWhy() ?? (this.made ? 'the obsidian made could not all be dug' : 'no lava turned to obsidian')));
  }

  /** Track RF31: the cause when made obsidian was left undug (`the obsidian made could not all be dug (lava beside it)`). */
  private leftWhy(): string | undefined {
    if (!this.left.length) return undefined;
    const words = [...new Set(this.left.map((r) => (r === 'next_to_liquid' ? 'lava beside it' : r.replace(/_/g, ' '))))];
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
    if (!made.length) return 'no obsidian made';
    // dig what is safe to dig, the nearest first
    const me = d.position() ?? s.stand;
    made.sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z));
    for (const p of made) {
      if (this.got >= this.want) break;
      const rule = d.digRule(p);
      if (rule) {
        d.log?.info(`obsidian at ${fmt(p)} left: ${rule}`);
        this.left.push(rule);
        continue;
      }
      this.step = `digging the obsidian at ${fmt(p)}`;
      const at = d.position();
      if (at && Math.hypot(p.x + 0.5 - at.x, p.y + 0.5 - at.y - 1.62, p.z + 0.5 - at.z) > DIG_REACH) {
        await d.goto({ type: 'near', p: { x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 }, r: 3 }, { timeoutTicks: 600, allowBreak: false, allowPlace: false, digWay: false });
        if (cancelled()) return 'stopped';
      }
      const g = await d.dig(p);
      if (cancelled()) return 'stopped';
      if (g.ok) this.dug++;
      await d.collect();
      if (cancelled()) return 'stopped';
    }
    return undefined;
  }
}
