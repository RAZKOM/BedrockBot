/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track NP1 (docs/nether.md "Building a portal", docs/dev/nether.md "Building a portal"): the frame and its site on
// flat ground, a slope and in a cave, the site refused in a build, by liquid and lava; the arrival's place to stand;
// the build job on a fake world (built, lit, short of obsidian, nothing to light it with, a resume); obsidian from
// lava (the pour sites and the job); the portal book; a lit portal's frame never dug.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseBuildArgs, previewLines } from '../../src/chat/commands-portal-build.ts';
import { avoidBreaking, type CellReader } from '../../src/skills/nav/baritone/helper.ts';
import { arrivalFix, checkSite, chooseSite, frameCell, frameCells, insideCells, isLit, obsidianFor, parseFrameSize, type Frame } from '../../src/skills/portal/frame.ts';
import { PortalBuildJob, type PortalBuildDeps } from '../../src/skills/portal/job.ts';
import { LavaObsidianJob, pourSites, type LavaJobDeps } from '../../src/skills/portal/lava.ts';
import { classify } from '../../src/skills/terrain/classify.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { portalBuildLine } from '../../src/tasks/process/portal-build.ts';
import { loadPortalBook, PortalBook, portalBookFileOf, savePortalBook } from '../../src/tasks/portal-book.ts';
import type { BlockInfo, Vec3 } from '../../src/world/types.ts';

const k = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

/** A voxel world: `ground(x, z)` the top solid y of each column (stone), air over it; cells set by hand win. */
class World {
  readonly cells = new Map<string, BlockInfo>();
  private readonly ground: (x: number, z: number) => number;
  constructor(ground: (x: number, z: number) => number = () => 63) {
    this.ground = ground;
  }
  set(p: Vec3, name: string, states: Record<string, unknown> = {}): this {
    this.cells.set(k(p), blockInfoOf(name, states));
    return this;
  }
  fill(a: Vec3, b: Vec3, name: string, states: Record<string, unknown> = {}): this {
    for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++)
      for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++) for (let z = Math.min(a.z, b.z); z <= Math.max(a.z, b.z); z++) this.set({ x, y, z }, name, states);
    return this;
  }
  read = (p: Vec3): BlockInfo | undefined => {
    if (Math.abs(p.x) > 200 || Math.abs(p.z) > 200) return undefined; // not loaded
    return this.cells.get(k(p)) ?? blockInfoOf(p.y <= this.ground(p.x, p.z) ? 'stone' : 'air');
  };
}

const at = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

describe('Track NP1: the frame', () => {
  it('a 4x5 frame takes 10 obsidian without corners, 14 with; 2 x 3 inside', () => {
    const f: Frame = { origin: at(0, 63, 0), axis: 'x', w: 4, h: 5, corners: false };
    expect(frameCells(f)).toHaveLength(10);
    expect(frameCells({ ...f, corners: true })).toHaveLength(14);
    expect(obsidianFor(4, 5, false)).toBe(10);
    expect(obsidianFor(4, 5, true)).toBe(14);
    expect(obsidianFor(5, 6, false)).toBe(14);
    expect(insideCells(f)).toHaveLength(6);
    // the bottom row is at the floor's level, the inside starts one up; a `z` frame spans z
    expect(frameCells(f)[0]).toEqual(at(1, 63, 0));
    expect(frameCell({ origin: at(0, 63, 0), axis: 'z' }, 2, 1, -1)).toEqual(at(-1, 64, 2));
    expect(parseFrameSize('5x6')).toEqual({ w: 5, h: 6 });
    expect(parseFrameSize('3x5')).toHaveProperty('error');
    expect(parseFrameSize('24x5')).toHaveProperty('error');
  });

  it('the command words: here, x y z, at a waypoint, a size, corners, yes', () => {
    const wp = (n: string): Vec3 | undefined => (n === 'base' ? at(5, 64, 5) : undefined);
    expect(parseBuildArgs([], wp)).toMatchObject({ target: undefined, w: 4, h: 5, corners: false, yes: false });
    expect(parseBuildArgs(['10', '64', '-3', '5x6', 'corners', 'yes'], wp)).toMatchObject({ target: at(10, 64, -3), w: 5, h: 6, corners: true, yes: true });
    expect(parseBuildArgs(['at', 'base'], wp)).toMatchObject({ target: at(5, 64, 5), label: 'at base' });
    expect(parseBuildArgs(['at', 'nowhere'], wp)).toHaveProperty('error');
    expect(parseBuildArgs(['sideways'], wp)).toHaveProperty('error');
  });
});

describe('Track NP1: where a frame may stand', () => {
  it('flat ground: the nearest frame, its bottom row dug into the floor, a step in from both sides', () => {
    const w = new World();
    const c = chooseSite(w.read, at(0, 64, 0), { w: 4, h: 5, corners: false });
    expect('site' in c).toBe(true);
    if (!('site' in c)) return;
    const s = c.site;
    expect(s.frame.origin.y).toBe(63);
    expect(s.sides).toEqual([-1, 1]);
    expect(s.digs).toHaveLength(2); // the bottom row's two cells, nothing else
    for (const d of s.digs) expect(d.y).toBe(63);
    const centre = frameCell(s.frame, 1.5, 1);
    expect(Math.hypot(centre.x - 0, centre.z - 0)).toBeLessThanOrEqual(1);
    // a body steps in from in front: feet level with the portal's floor
    for (const st of s.stands) expect(st.y).toBe(64);
  });

  it('a slope of steps three wide: the frame stands along a step, level, both sides', () => {
    const w = new World((x) => 63 + Math.floor(x / 3));
    const c = chooseSite(w.read, at(4, 65, 0), { w: 4, h: 5, corners: false });
    expect('site' in c).toBe(true);
    if (!('site' in c)) return;
    const f = c.site.frame;
    expect(f.axis).toBe('z'); // along the contour; across it the floor is not level
    for (let i = 0; i < f.w; i++) expect(w.read(frameCell(f, i, 0))!.name).toBe('stone');
    expect(c.site.sides).toHaveLength(2);
  });

  it('a slope rising every block: one side, stepped down into from the high side', () => {
    const w = new World((x) => 63 + x);
    const c = chooseSite(w.read, at(0, 64, 0), { w: 4, h: 5, corners: false });
    expect('site' in c).toBe(true);
    if (!('site' in c)) return;
    expect(c.site.frame.axis).toBe('z');
    expect(c.site.sides).toHaveLength(1);
    expect(c.site.stands.every((s) => s.y === c.site.frame.origin.y + 2)).toBe(true); // one up: a step down in
  });

  it('a cave lower than the frame: no site, said as a roof; a chamber high enough: built inside', () => {
    // solid rock from y 40 to 80, a cave 3 high (floor 50, air 51..53)
    const rock = (lowRoof: boolean) => {
      const w = new World(() => 80);
      w.fill(at(-12, 51, -12), at(12, lowRoof ? 53 : 57, 12), 'air');
      return w;
    };
    const low = chooseSite(rock(true).read, at(0, 51, 0), { w: 4, h: 5, corners: false });
    expect('why' in low).toBe(true);
    if ('why' in low) expect(low.why).toMatch(/a roof or a wall lower than 5 blocks/);
    const high = chooseSite(rock(false).read, at(0, 51, 0), { w: 4, h: 5, corners: false });
    expect('site' in high).toBe(true);
    if ('site' in high) expect(high.site.frame.origin.y).toBe(50);
  });

  it('inside a build: refused; a chest near the target: the frame stands clear of it', () => {
    // a planks house round the target: walls and a roof
    const w = new World();
    w.fill(at(-10, 64, -10), at(10, 70, 10), 'oak_planks');
    w.fill(at(-9, 64, -9), at(9, 69, 9), 'air');
    const c = chooseSite(w.read, at(0, 64, 0), { w: 4, h: 5, corners: false });
    expect('why' in c).toBe(true);
    if ('why' in c) expect(c.why).toMatch(/inside a build/);
    // a chest: the frame's box keeps BUILD_NEAR + 1 off it
    const w2 = new World().set(at(0, 64, 0), 'chest');
    const c2 = chooseSite(w2.read, at(0, 64, 0), { w: 4, h: 5, corners: false });
    expect('site' in c2).toBe(true);
    if (!('site' in c2)) return;
    const box = [...frameCells(c2.site.frame), ...insideCells(c2.site.frame)];
    const near = Math.min(...box.map((p) => Math.max(Math.abs(p.x), Math.abs(p.z))));
    expect(near).toBeGreaterThan(2);
    // a planks floor is never dug
    const w3 = new World().fill(at(-30, 63, -30), at(30, 63, 30), 'oak_planks');
    const c3 = chooseSite(w3.read, at(0, 64, 0), { w: 4, h: 5, corners: false });
    expect('why' in c3 && c3.why).toMatch(/^inside a build/);
  });

  it('water beside it or lava within 3: refused', () => {
    const f: Frame = { origin: at(0, 63, 0), axis: 'x', w: 4, h: 5, corners: false };
    expect(checkSite(new World().read, f)).toHaveProperty('frame');
    expect(checkSite(new World().set(at(1, 64, 1), 'water').read, f)).toEqual({ why: 'water or lava beside it' });
    expect(checkSite(new World().set(at(5, 63, 0), 'lava', { liquid_depth: 0 }).read, f)).toEqual({ why: 'lava within 3 blocks' });
    // a player standing in the frame
    expect(checkSite(new World().read, f, { avoid: (p) => (p.x === 1 && p.y === 64 && p.z === 0 ? 'a player stands there' : undefined) })).toEqual({ why: 'a player stands there' });
    // a lit portal already there
    const lit = new World();
    for (const c of insideCells(f)) lit.set(c, 'portal', { portal_axis: 'x' });
    expect(checkSite(lit.read, f)).toEqual({ why: 'a portal stands there' });
  });
});

describe('Track NP1: the arrival portal with nothing to stand on', () => {
  /** A 2-wide portal along x at y 64, its frame of obsidian. */
  const portal = (w: World, axis: 'x' | 'z' = 'x'): Vec3 => {
    const f: Frame = { origin: at(0, 63, 0), axis, w: 4, h: 5, corners: true };
    for (const c of frameCells(f)) w.set(c, 'obsidian');
    for (const c of insideCells(f)) w.set(c, 'portal', { portal_axis: axis });
    return frameCell(f, 1, 1);
  };

  it('over lava: blocks into the floor in front of each column, on one side; never the frame', () => {
    const w = new World(() => 40);
    const base = portal(w);
    w.fill(at(-3, 63, -3), at(6, 63, -1), 'lava', { liquid_depth: 0 });
    w.fill(at(-3, 63, 1), at(6, 63, 3), 'lava', { liquid_depth: 0 });
    const fix = arrivalFix(w.read, base);
    expect(fix).toBeDefined();
    expect(fix!.digs).toEqual([]);
    expect(fix!.places).toHaveLength(2);
    for (const p of fix!.places) expect(p.y).toBe(63);
  });

  it('in a wall of netherrack: the cells in front dug, the obsidian never; a dig with lava beside it refused', () => {
    const w = new World(() => 40);
    w.fill(at(-3, 60, -3), at(6, 70, 3), 'netherrack');
    const base = portal(w);
    const fix = arrivalFix(w.read, base)!;
    expect(fix.places).toEqual([]);
    expect(fix.digs).toHaveLength(4); // feet and head, two columns
    for (const p of fix.digs) expect(w.read(p)!.name).toBe('netherrack');
    // lava behind the front cells of the side chosen: that side is unfit, the other dug
    w.set(at(1, 64, -2), 'lava', { liquid_depth: 0 });
    const fix2 = arrivalFix(w.read, base)!;
    expect(fix2.side).toBe(1);
    // both sides beside lava: none
    w.set(at(1, 64, 2), 'lava', { liquid_depth: 0 });
    expect(arrivalFix(w.read, base)).toBeUndefined();
  });

  it('a lit portal frame is never dug by a walk or the miner (protected)', () => {
    const w = new World();
    const base = portal(w);
    const reader: CellReader = { cls: (x, y, z) => classify(w.read({ x, y, z })!) };
    expect(avoidBreaking(reader, base.x, base.y - 1, base.z)).toBe('protected'); // the bottom obsidian under the portal
    expect(avoidBreaking(reader, 0, 63, 0)).toBeUndefined(); // a corner touches no portal block
  });
});

/** The build job's fake deps on a World: build places obsidian, a click with flint and steel lights a whole frame. */
function jobWorld(o: { obsidian?: number; igniter?: boolean; home?: number } = {}) {
  const w = new World();
  const inv = new Map<string, number>([
    ['obsidian', o.obsidian ?? 10],
    ['flint_and_steel', o.igniter === false ? 0 : 1],
  ]);
  const log: string[] = [];
  let pos: Vec3 = { x: 0.5, y: 64, z: -3.5 };
  let frame: Frame | undefined;
  const deps: PortalBuildDeps = {
    blockAt: w.read,
    position: () => pos,
    goto: async (g) => {
      const t = g.type === 'block' ? g.p : g.type === 'any' && g.goals[0]?.type === 'block' ? g.goals[0].p : undefined;
      if (t) pos = { x: t.x + 0.5, y: t.y, z: t.z + 0.5 };
      log.push(`goto ${t ? k(t) : '?'}`);
      return { ok: true };
    },
    dig: async (p) => {
      log.push(`dig ${k(p)}`);
      w.set(p, 'air');
      return { ok: true };
    },
    build: async (cells) => {
      for (const c of cells) {
        if ((inv.get('obsidian') ?? 0) <= 0) return 'out of obsidian';
        w.set(c, 'obsidian');
        inv.set('obsidian', (inv.get('obsidian') ?? 0) - 1);
      }
      return undefined;
    },
    useOn: async (p, item) => {
      log.push(`use ${item} on ${k(p)}`);
      if (frame && frameCells(frame).every((c) => w.read(c)!.name === 'obsidian')) for (const c of insideCells(frame)) w.set(c, 'portal', { portal_axis: frame.axis });
      return { ok: true };
    },
    count: (item) => inv.get(item) ?? 0,
    fetch: async (item, n) => {
      const got = Math.min(o.home ?? 0, Math.max(0, n - (inv.get(item) ?? 0)));
      inv.set(item, (inv.get(item) ?? 0) + got);
      log.push(`fetch ${item} ${n}`);
      return inv.get(item) ?? 0;
    },
    waitTicks: async () => undefined,
  };
  return { w, deps, log, inv, setFrame: (f: Frame) => (frame = f) };
}

describe('Track NP1: the build job', () => {
  const site = (w: World) => {
    const c = chooseSite(w.read, at(0, 64, 0), { w: 4, h: 5, corners: false });
    if (!('site' in c)) throw new Error(c.why);
    return c.site;
  };

  it('digs the floor, builds the frame by the builder, lights it with flint and steel: the portal blocks there', async () => {
    const j = jobWorld();
    const s = site(j.w);
    j.setFrame(s.frame);
    const end = await new PortalBuildJob(j.deps, s.frame).run(() => false);
    expect(end.lit).toBe(true);
    expect(end.placed).toBe(10);
    expect(end.dug).toBe(2);
    expect(isLit(j.w.read, s.frame)).toBe(true);
    expect(end.base).toEqual(frameCell(s.frame, 1, 1));
    expect(j.log.filter((l) => l.startsWith('use flint_and_steel'))).toHaveLength(1);
    expect(portalBuildLine(end)).toMatch(/^portal: built and lit at .* \(10 obsidian placed, 2 dug\) in \d+ s$/);
  });

  it('short of obsidian with none at home: it ends at once naming !get obsidian; with it at home it fetches first', async () => {
    const j = jobWorld({ obsidian: 6 });
    const s = site(j.w);
    const end = await new PortalBuildJob(j.deps, s.frame).run(() => false);
    expect(end.lit).toBe(false);
    expect(end.why).toBe('short 4 obsidian (!get obsidian 4 mines it with a diamond pickaxe)');
    expect(j.log.some((l) => l.startsWith('dig'))).toBe(false); // nothing changed in the world
    const j2 = jobWorld({ obsidian: 6, home: 8 });
    j2.setFrame(s.frame);
    const end2 = await new PortalBuildJob(j2.deps, site(j2.w).frame).run(() => false);
    expect(j2.log[0]).toBe('fetch obsidian 10');
    expect(end2.lit).toBe(true);
  });

  it('nothing to light it with: it ends before anything is dug', async () => {
    const j = jobWorld({ igniter: false });
    const end = await new PortalBuildJob(j.deps, site(j.w).frame).run(() => false);
    expect(end.why).toMatch(/no flint and steel or fire charge/);
    expect(j.log.some((l) => l.startsWith('dig'))).toBe(false);
  });

  it('a resume after a pause: the obsidian placed stays, only the rest is placed', async () => {
    const j = jobWorld();
    const s = site(j.w);
    j.setFrame(s.frame);
    // the first run was stopped after the digs and four blocks
    for (const c of s.digs) j.w.set(c, 'air');
    for (const c of frameCells(s.frame).slice(0, 4)) j.w.set(c, 'obsidian');
    j.inv.set('obsidian', 6);
    const end = await new PortalBuildJob(j.deps, s.frame).run(() => false);
    expect(end.lit).toBe(true);
    expect(end.placed).toBe(6);
    expect(end.dug).toBe(0);
  });

  it('the preview lines: the place, the obsidian against the stock, the fire, then yes or what to get', () => {
    const s = site(new World());
    const base = { site: s, need: 10, carried: 6, boxed: 0, home: 4, igniter: { item: 'flint_and_steel', from: 'carried' as const }, throwaways: 16, seconds: 40 };
    const ok = previewLines(base, { w: 4, h: 5, corners: false });
    expect(ok[0]).toMatch(/^portal: a 4x5 frame at .* spanning [xz] \(steps in from both sides; 2 blocks dug first\): 10 obsidian \(6 carried, 4 at home\); flint_and_steel carried; about 40 s$/);
    expect(ok.at(-1)).toBe('portal: !portal yes builds it; !portal no drops it');
    const short = previewLines({ ...base, home: 0 }, { w: 4, h: 5, corners: false });
    expect(short.at(-1)).toBe('portal: short 4 obsidian: !get obsidian 4 first (a diamond pickaxe mines it), then ask again');
    const dark = previewLines({ ...base, igniter: undefined }, { w: 4, h: 5, corners: false });
    expect(dark.at(-1)).toMatch(/!get flint_and_steel first/);
  });
});

describe('Track NP1: obsidian from lava', () => {
  /** A pool of still lava 2 x 1 at y 63 in a stone shore, the bot two cells off it. */
  const pool = () => new World().fill(at(0, 63, 0), at(1, 63, 0), 'lava', { liquid_depth: 0 });

  it('pour sites: the water beside the air over the lava, the bot a cell further, never with lava at its feet', () => {
    const w = pool();
    const sites = pourSites(w.read, [at(0, 63, 0), at(1, 63, 0)], { x: 0.5, y: 64, z: -3 });
    expect(sites.length).toBeGreaterThan(0);
    const s = sites[0]!;
    expect(Math.abs(s.pour.x - s.lava.x) + Math.abs(s.pour.z - s.lava.z)).toBe(1);
    expect(s.pour.y).toBe(64);
    expect(Math.abs(s.stand.x - s.lava.x) + Math.abs(s.stand.z - s.lava.z)).toBe(2);
    expect(s.risky).toBe(false);
    // lava at the stand's feet height near it: no site there
    const w2 = pool().set(at(0, 64, -3), 'lava', { liquid_depth: 0 });
    expect(pourSites(w2.read, [at(0, 63, 0)], { x: 0.5, y: 64, z: -3 }).some((x) => x.stand.z === -2 && x.stand.x === 0)).toBe(false);
    // flowing lava is no source
    const w3 = new World().set(at(0, 63, 0), 'flowing_lava', { liquid_depth: 3 });
    expect(pourSites(w3.read, [at(0, 63, 0)], { x: 0.5, y: 64, z: -3 })).toEqual([]);
  });

  it('the job: pours, the lava turns, the water taken back, the obsidian dug until n are carried', async () => {
    const w = pool();
    const inv = new Map<string, number>([['water_bucket', 1]]);
    const log: string[] = [];
    let pos: Vec3 = { x: 0.5, y: 64, z: -3.5 };
    const deps: LavaJobDeps = {
      blockAt: w.read,
      lavaNear: () => [at(0, 63, 0), at(1, 63, 0)],
      position: () => pos,
      goto: async (g) => {
        if (g.type === 'block') pos = { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 };
        return { ok: true };
      },
      pour: async (p) => {
        log.push(`pour ${k(p)}`);
        inv.set('water_bucket', 0);
        inv.set('bucket', 1);
        // the water runs over the pool: every source under it turns
        for (const c of [at(0, 63, 0), at(1, 63, 0)]) w.set(c, 'obsidian');
        w.set(p, 'water', { liquid_depth: 0 });
        return { ok: true };
      },
      fill: async (p) => {
        log.push(`fill ${k(p)}`);
        w.set(p, 'air');
        inv.set('water_bucket', 1);
        inv.set('bucket', 0);
        return { ok: true };
      },
      dig: async (p) => {
        log.push(`dig ${k(p)}`);
        w.set(p, 'air');
        inv.set('obsidian', (inv.get('obsidian') ?? 0) + 1);
        return { ok: true };
      },
      digRule: () => undefined,
      collect: async () => undefined,
      count: (item) => inv.get(item) ?? 0,
      waitTicks: async () => undefined,
    };
    const end = await new LavaObsidianJob(deps, 2).run(() => false);
    expect(end).toMatchObject({ made: 2, dug: 2, got: 2 });
    expect(end.why).toBeUndefined();
    expect(log[0]).toMatch(/^pour /);
    expect(log[1]).toMatch(/^fill /); // the water back before any dig
    expect(inv.get('water_bucket')).toBe(1);
    // no water bucket: nothing
    const none = await new LavaObsidianJob({ ...deps, count: (item) => (item === 'water_bucket' ? 0 : 0) }, 2).run(() => false);
    expect(none.why).toBe('no water bucket carried');
  });
});

describe('Track NP1: the portal book', () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it('a trip links both sides; a built portal is marked; the same portal within 8 blocks is one record; kept in a file', () => {
    dir = mkdtempSync(join(tmpdir(), 'np1-book-'));
    const file = portalBookFileOf(join(dir, 'queue', 'realm.json'))!;
    expect(file).toBe(join(dir, 'queue', 'realm.portals.json'));
    let t = 1000;
    const book = new PortalBook({ save: (p) => savePortalBook(file, p), now: () => t });
    book.note(0, at(100, 64, -30), { built: true, axis: 'x' });
    t = 2000;
    book.trip({ dim: 0, x: 101, y: 64, z: -30 }, { dim: 1, x: 12, y: 70, z: -4 });
    expect(book.portals).toHaveLength(2);
    expect(book.find(0, at(101, 65, -30))?.built).toBe(true);
    expect(book.find(1, at(12, 70, -4))?.link).toEqual({ dim: 0, x: 100, y: 64, z: -30 });
    expect(book.lines(0)).toEqual(['overworld 100 64 -30 (built by me) <-> nether 12 70 -4']);
    book.note(1, at(12, 70, -4), { platform: true });
    expect(book.lines(1)).toEqual(['nether 12 70 -4 (platform made) <-> overworld 100 64 -30 (built by me)']);
    const again = new PortalBook({ portals: loadPortalBook(file) });
    expect(again.portals).toEqual(book.portals);
    expect(loadPortalBook(join(dir, 'none.json'))).toEqual([]);
    // the way back led to another overworld portal (the server's link): that pair is mutual, the built one one-way
    t = 3000;
    book.trip({ dim: 1, x: 12, y: 70, z: -4 }, { dim: 0, x: 400, y: 70, z: 10 });
    expect(book.lines(0)).toEqual(['overworld 400 70 10 <-> nether 12 70 -4 (platform made)', 'overworld 100 64 -30 (built by me) -> nether 12 70 -4']);
  });
});
