// Track NP1 (docs/nether.md "Building a portal"): `!portal build` as one job, after its preview's `yes`:
//
//   check    the site again on the world as it is (a resume after a fight goes on with the obsidian placed so far)
//   get      the obsidian the frame still lacks and flint and steel (or a fire charge): carried, else out of the carried
//            boxes and the chests at home (the supply's route); short: it ends saying what to get
//   walk     to a cell in front of the frame
//   dig      the floor under the bottom row (it is sunk, level with the ground) and any plant in the way
//   build    the frame by the builder's own planning and placing (skills/build: its stands, its scaffold for the top
//            row of a frame without corners, dug again after)
//   light    flint and steel (else a fire charge) on the top of a bottom obsidian block inside the frame, from a cell in
//            front of it; then the portal blocks are waited for (every cell inside the frame a `portal`)
import type { Vec3 } from '../../world/types.ts';
import type { NavGoal } from '../nav/goals.ts';
import type { GotoOptions } from '../types.ts';
import { checkSite, frameCell, frameCells, insideCells, isLit, type Frame, type FrameRead, type Site } from './frame.ts';

/** The items that light a frame, the first carried is used. */
export const IGNITERS = ['flint_and_steel', 'fire_charge'] as const;
/** Ticks the portal blocks are waited for after a click. */
export const LIGHT_WAIT_TICKS = 40;
/** Rounds of the builder's runner (a plan made again after its `again`). */
export const BUILD_ROUNDS = 3;

export interface PortalBuildDeps {
  blockAt: FrameRead;
  position(): Vec3 | undefined;
  goto(goal: NavGoal, opts?: GotoOptions): Promise<{ ok: boolean; reason?: string }>;
  dig(p: Vec3): Promise<{ ok: boolean; reason?: string }>;
  /** The builder places these obsidian cells (planned from where the bot stands); why not, else undefined. */
  build(cells: readonly Vec3[], cancelled: () => boolean): Promise<string | undefined>;
  /** Use `item` on the block at `p`, its top face clicked (skills/farm/click.ts useOn). */
  useOn(p: Vec3, item: string): Promise<{ ok: boolean; reason?: string }>;
  count(item: string): number;
  /** Make `n` of `item` loose: the carried boxes, then the chests at home; the count loose after. */
  fetch?(item: string, n: number, cancelled: () => boolean): Promise<number>;
  waitTicks(n: number): Promise<void>;
  log?: { info(m: string): void };
  now?: () => number;
}

export interface PortalBuildEnd {
  lit: boolean;
  /** Obsidian placed, blocks dug, by this job. */
  placed: number;
  dug: number;
  /** The portal's lowest block (the frame's first inside cell) and its axis. */
  base: Vec3;
  axis: 'x' | 'z';
  why?: string;
  ms: number;
}

const fmt = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;

export class PortalBuildJob {
  readonly frame: Frame;
  private readonly d: PortalBuildDeps;
  placed = 0;
  dug = 0;
  step = 'starting';
  private readonly t0: number;

  constructor(d: PortalBuildDeps, frame: Frame) {
    this.d = d;
    this.frame = frame;
    this.t0 = (d.now ?? Date.now)();
  }

  /** The portal's lowest block. */
  get base(): Vec3 {
    return frameCell(this.frame, 1, 1);
  }

  progress(): string {
    return `${this.step} (${this.placed} obsidian placed)`;
  }

  private end(lit: boolean, why?: string): PortalBuildEnd {
    return { lit, placed: this.placed, dug: this.dug, base: this.base, axis: this.frame.axis, ...(why ? { why } : {}), ms: (this.d.now ?? Date.now)() - this.t0 };
  }

  /** Obsidian the frame still lacks in the world. */
  lacking(): Vec3[] {
    return frameCells(this.frame).filter((c) => this.d.blockAt(c)?.name !== 'obsidian');
  }

  async run(cancelled: () => boolean): Promise<PortalBuildEnd> {
    const d = this.d;
    if (isLit(d.blockAt, this.frame)) return this.end(true);
    this.step = 'checking the place';
    const site = checkSite(d.blockAt, this.frame);
    if ('why' in site) return this.end(false, `the place at ${fmt(this.frame.origin)} will not do now: ${site.why}`);
    // the obsidian and the fire
    const need = this.lacking().length;
    if (d.count('obsidian') < need && d.fetch) {
      this.step = `getting ${need - d.count('obsidian')} obsidian`;
      await d.fetch('obsidian', need, cancelled);
      if (cancelled()) return this.end(false, 'stopped');
    }
    if (d.count('obsidian') < need) {
      const short = need - d.count('obsidian');
      return this.end(false, `short ${short} obsidian (!get obsidian ${short} mines it with a diamond pickaxe)`);
    }
    if (!IGNITERS.some((i) => d.count(i) > 0) && d.fetch) {
      this.step = 'getting flint and steel';
      for (const i of IGNITERS) {
        if ((await d.fetch(i, 1, cancelled)) > 0 || cancelled()) break;
      }
      if (cancelled()) return this.end(false, 'stopped');
    }
    if (!IGNITERS.some((i) => d.count(i) > 0)) return this.end(false, 'no flint and steel or fire charge to light it (!get flint_and_steel makes one)');
    // there
    const at = await this.toFront(site, cancelled);
    if (at) return this.end(false, at);
    // the floor under the bottom row, the plants in the way
    for (const c of site.digs) {
      if (cancelled()) return this.end(false, 'stopped');
      const b = d.blockAt(c);
      if (!b || b.name === 'air' || b.name === 'obsidian') continue;
      this.step = `digging ${b.name} at ${fmt(c)}`;
      const r = await d.dig(c);
      if (cancelled()) return this.end(false, 'stopped');
      if (!r.ok && d.blockAt(c)?.name === b.name) return this.end(false, `could not dig ${b.name} at ${fmt(c)} (${r.reason ?? 'failed'})`);
      this.dug++;
    }
    // the frame, by the builder
    for (let round = 0; round < BUILD_ROUNDS; round++) {
      const left = this.lacking();
      if (!left.length) break;
      this.step = `building the frame (${left.length} obsidian to place)`;
      const before = left.length;
      const why = await d.build(left, cancelled);
      if (cancelled()) return this.end(false, 'stopped');
      this.placed += before - this.lacking().length;
      if (why && this.lacking().length) return this.end(false, `the frame: ${why}`);
    }
    const missing = this.lacking();
    if (missing.length) return this.end(false, `the frame lacks ${missing.length} obsidian (first at ${fmt(missing[0]!)})`);
    const blocked = insideCells(this.frame).find((c) => {
      const b = d.blockAt(c);
      return !b || (b.name !== 'air' && b.name !== 'portal');
    });
    if (blocked) return this.end(false, `the inside of the frame is not clear at ${fmt(blocked)} (${d.blockAt(blocked)?.name ?? 'not loaded'})`);
    // light it
    const lit = await this.light(site, cancelled);
    if (cancelled()) return this.end(false, 'stopped');
    return lit === true ? this.end(true) : this.end(false, lit);
  }

  /** Walk to a cell in front of the frame (the nearest of the site's); why not. */
  private async toFront(site: Site, cancelled: () => boolean): Promise<string | undefined> {
    const me = this.d.position();
    if (me && site.stands.some((s) => Math.floor(me.x) === s.x && Math.floor(me.y + 1e-3) === s.y && Math.floor(me.z) === s.z)) return undefined;
    this.step = `walking to the frame at ${fmt(this.frame.origin)}`;
    const goal: NavGoal = site.stands.length === 1 ? { type: 'block', p: site.stands[0]! } : { type: 'any', goals: site.stands.map((p) => ({ type: 'block' as const, p })) };
    const r = await this.d.goto(goal, { timeoutTicks: 6000 });
    if (cancelled()) return 'stopped';
    if (!r.ok) return `could not walk to the frame at ${fmt(this.frame.origin)} (${r.reason ?? 'failed'})`;
    return undefined;
  }

  /** Flint and steel (else a fire charge) on the bottom inside the frame; true once every inside cell is a portal. */
  private async light(site: Site, cancelled: () => boolean): Promise<true | string> {
    const d = this.d;
    const at = await this.toFront(site, cancelled);
    if (at) return at;
    let why = 'no portal formed';
    for (const item of IGNITERS) {
      if (d.count(item) <= 0) continue;
      for (let i = 1; i < this.frame.w - 1; i++) {
        const floor = frameCell(this.frame, i, 0);
        this.step = `lighting it with ${item}`;
        const r = await d.useOn(floor, item);
        if (cancelled()) return 'stopped';
        for (let t = 0; t < LIGHT_WAIT_TICKS && !isLit(d.blockAt, this.frame); t += 2) await d.waitTicks(2);
        if (isLit(d.blockAt, this.frame)) {
          d.log?.info(`portal build: lit with ${item} at ${fmt(floor)}`);
          return true;
        }
        why = r.ok ? 'the click made no portal' : `the click was refused (${r.reason ?? 'failed'})`;
        // a fire that made no portal is put out (it would burn on)
        const over = frameCell(this.frame, i, 1);
        if (d.blockAt(over)?.name === 'fire') await d.dig(over);
      }
    }
    return `not lit: ${why}`;
  }
}
