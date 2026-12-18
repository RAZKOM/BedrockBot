/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF31 (docs/nether.md "Building a portal", "Portals the bot knows"; docs/get.md "Obsidian from lava"): Realm
// check 31's portal and lava faults. 6, a target inside a build is refused with the nearest site outside it as a hint
// (the search moved the frame into the alley or the yard beside the house); a target on natural ground searches as
// before. 7, a portal removed after the fact is dropped from the book once its place is seen with no portal block, and
// said as gone. 8, the build line's "lists both" is true (the waypoint before goes into the book), and the time is
// priced by the digs' break times (Realm 6.8 s against an estimate of 25 s; BDS with no pickaxe 28 s). 9, lava with more
// lava (or air) under it is refused before the pour, and an obsidian left undug is the end line's cause.
import { describe, expect, it } from 'vitest';
import { buildSeconds, carriedBreakTicks, insideBuildLine } from '../../src/chat/commands-portal-build.ts';
import { chooseSite, frameCell, HINT_RADIUS, insideBuild, insideCells, siteTarget } from '../../src/skills/portal/frame.ts';
import { deepCause, deepLava, LavaObsidianJob, pourSites, type LavaJobDeps } from '../../src/skills/portal/lava.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { PortalBook, portalGone } from '../../src/tasks/portal-book.ts';
import type { BlockInfo, Vec3 } from '../../src/world/types.ts';

const k = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const at = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

/** A voxel world: grass at y 63 over stone, air over it; cells set by hand win; |x| or |z| over 200 not loaded. */
class World {
  readonly cells = new Map<string, BlockInfo>();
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
    if (Math.abs(p.x) > 200 || Math.abs(p.z) > 200) return undefined;
    return this.cells.get(k(p)) ?? blockInfoOf(p.y < 63 ? 'stone' : p.y === 63 ? 'grass_block' : 'air');
  };
}

/** The check's demo house: stone brick walls x -5..5, z -4..4 (inside x -4..4, z -3..3), a spruce floor at y 63, a roof at y 68. */
const house = (roof = true): World => {
  const w = new World();
  w.fill(at(-5, 63, -4), at(5, roof ? 68 : 67, 4), 'stone_bricks');
  w.fill(at(-4, 63, -3), at(4, 63, 3), 'spruce_planks');
  w.fill(at(-4, 64, -3), at(4, 67, 3), 'air');
  w.set(at(0, 64, -4), 'air').set(at(0, 65, -4), 'air'); // the door way
  return w;
};

describe('Track RF31: a portal asked for inside a build', () => {
  it('inside the house: refused in words, the nearest site outside it as the hint (before: the frame moved outside)', () => {
    const w = house();
    const target = at(2, 64, 0);
    // the 8-block search alone finds ground beside the house: the old preview built there without a word
    const old = chooseSite(w.read, target, { w: 4, h: 5, corners: false });
    expect('site' in old).toBe(true);
    expect(insideBuild(w.read, target)).toBe('a built roof over it');
    const hint = chooseSite(w.read, target, { w: 4, h: 5, corners: false, radius: HINT_RADIUS });
    expect('site' in hint).toBe(true);
    if (!('site' in hint)) return;
    const t = siteTarget(hint.site.frame);
    // the hint is outside the house, on open ground, and naming it previews the same frame
    expect(t.x < -5 || t.x > 5 || t.z < -4 || t.z > 4).toBe(true);
    expect(insideBuild(w.read, t)).toBeUndefined();
    const again = chooseSite(w.read, t, { w: 4, h: 5, corners: false });
    expect('site' in again).toBe(true);
    if ('site' in again) expect(Math.hypot(siteTarget(again.site.frame).x - t.x, siteTarget(again.site.frame).z - t.z)).toBeLessThanOrEqual(1.5);
    const line = insideBuildLine(target, 'a built roof over it', hint.site, { w: 4, h: 5 });
    expect(line).toBe(`portal: 2 64 0 is inside a build (a built roof over it): no frame there; the nearest place outside it: !portal build ${t.x} ${t.y} ${t.z}`);
    expect(insideBuildLine(target, 'a built roof over it', undefined, { w: 5, h: 6 })).toBe(
      'portal: 2 64 0 is inside a build (a built roof over it): no frame there; no place for a 5x6 frame outside it within 12 blocks either: name one on open ground (!portal build x y z)',
    );
  });

  it('a room with no roof on a built floor walled round: inside; a built floor open on one side: not', () => {
    expect(insideBuild(house(false).read, at(2, 64, 0))).toBe('a built floor with built walls round it');
    const open = house(false).fill(at(5, 64, -3), at(5, 67, 3), 'air'); // the east wall gone
    expect(insideBuild(open.read, at(2, 64, 0))).toBeUndefined();
  });

  it('natural ground: not inside a build, even beside a house or in a fence ring; the 8-block search as before', () => {
    const w = house();
    expect(insideBuild(w.read, at(12, 64, 0))).toBeUndefined();
    const ring = new World();
    ring.fill(at(-6, 64, -6), at(6, 64, 6), 'oak_fence').fill(at(-5, 64, -5), at(5, 64, 5), 'air');
    expect(insideBuild(ring.read, at(0, 64, 0))).toBeUndefined();
    const c = chooseSite(new World().read, at(0, 64, 0), { w: 4, h: 5, corners: false });
    expect('site' in c).toBe(true);
  });
});

describe('Track RF31: the portal book drops a portal removed after the fact', () => {
  /** A lit 4x5 frame at origin (0, 63, 0) along x: its portal blocks at x 1..2, y 64..66. */
  const lit = (w: World): World => {
    for (const c of insideCells({ origin: at(0, 63, 0), axis: 'x', w: 4, h: 5 })) w.set(c, 'portal', { portal_axis: 'x' });
    return w;
  };

  it('seen with no portal block: dropped, saved, said as gone; the far side says its link is gone', () => {
    const saved: number[] = [];
    let t = 1000;
    const book = new PortalBook({ save: (p) => saved.push(p.length), now: () => t });
    book.note(0, at(1, 64, 0), { built: true, axis: 'x' });
    book.trip({ dim: 0, x: 1, y: 64, z: 0 }, { dim: 1, x: 12, y: 70, z: -4 });
    const w = lit(new World());
    expect(portalGone(w.read, at(1, 64, 0))).toBe(false);
    expect(book.check(0, w.read)).toEqual([]);
    expect(book.portals).toHaveLength(2);
    // the frame taken away (the check's /fill): the portal blocks are air
    const bare = new World();
    t = 5000;
    const dropped = book.check(0, bare.read);
    expect(dropped.map((r) => `${r.x} ${r.y} ${r.z}`)).toEqual(['1 64 0']);
    expect(book.portals).toHaveLength(1);
    expect(saved.at(-1)).toBe(1);
    expect(book.goneLines()).toEqual(['overworld 1 64 0']);
    expect(book.lines(1)).toEqual(['nether 12 70 -4 -> overworld 1 64 0 (gone)']);
  });

  it('not loaded, or a cell of its box not loaded: kept (only what is seen counts); seen again: no longer gone', () => {
    const book = new PortalBook();
    book.note(0, at(199, 64, 0), { built: true });
    expect(book.check(0, new World().read)).toEqual([]); // its box reaches x 201: not loaded
    book.note(0, at(300, 64, 0));
    expect(book.check(0, new World().read)).toHaveLength(0);
    book.note(0, at(50, 64, 50));
    expect(book.check(0, new World().read)).toHaveLength(1);
    expect(book.goneLines()).toEqual(['overworld 50 64 50']);
    book.note(0, at(50, 64, 50));
    expect(book.goneLines()).toEqual([]);
  });

  it('the build line says the waypoint before is listed too: the book lists both', () => {
    const book = new PortalBook();
    book.note(0, at(20319, 90, -465), { built: true, axis: 'x' });
    book.note(0, at(329, 63, 63), { waypoint: true });
    expect(book.lines(0)).toEqual(expect.arrayContaining(['overworld 329 63 63 (the portal waypoint before)', 'overworld 20319 90 -465 (built by me) (not gone through yet)']));
    expect(book.lines(0)).toHaveLength(2);
  });
});

describe('Track RF31: the build time priced by what is dug', () => {
  it('the break ticks with the best carried item, the hand counted', () => {
    expect(carriedBreakTicks('grass_block', ['milk_bucket', 'netherite_pickaxe'])).toBe(18); // a pickaxe is no help on grass
    expect(carriedBreakTicks('stone', [])).toBe(150); // by hand
    expect(carriedBreakTicks('cobblestone', [])).toBe(200);
    expect(carriedBreakTicks('cobblestone', ['netherite_pickaxe'])!).toBeLessThanOrEqual(7);
  });

  it('the Realm frame (2 grass by hand, a cobblestone scaffold with a netherite pickaxe): about 7 s, was 25 s; BDS by hand about 30 s', () => {
    const realm = buildSeconds({ walk: 0.3, fetch: 0, digTicks: [18, 18], place: 10, scaffoldTicks: carriedBreakTicks('cobblestone', ['netherite_pickaxe']) });
    expect(realm).toBeGreaterThanOrEqual(5);
    expect(realm).toBeLessThanOrEqual(8); // 6.8 s on the Realm
    const bds = buildSeconds({ walk: 0.3, fetch: 0, digTicks: [150, 150], place: 10, scaffoldTicks: 200 });
    expect(bds).toBeGreaterThanOrEqual(25);
    expect(bds).toBeLessThanOrEqual(35); // 27.8 and 27.9 s on BDS
    expect(buildSeconds({ walk: 0.3, fetch: 0, digTicks: [18, 18], place: 14, scaffoldTicks: undefined })).toBeLessThan(realm);
  });
});

describe('Track RF31: obsidian from a deep lava pool', () => {
  const deep = (): World => new World().fill(at(0, 62, 0), at(0, 63, 0), 'lava', { liquid_depth: 0 });
  const from = { x: 0.5, y: 64, z: -2.5 };

  it('lava with more lava or air under it: no pour site, the reason in words', () => {
    expect(pourSites(deep().read, [at(0, 63, 0)], from)).toEqual([]);
    expect(deepLava(deep().read, [at(0, 63, 0)], from)).toMatchObject({ lava: at(0, 63, 0), at: at(0, 63, 0), why: 'more lava under it' });
    const hanging = new World().set(at(0, 63, 0), 'lava', { liquid_depth: 0 }).set(at(0, 62, 0), 'air');
    expect(deepCause(hanging.read, at(0, 63, 0))?.why).toBe('air under it');
    // a shallow cell beside a deep one within the water's reach: refused too (the flow turns both)
    const edge = deep().set(at(2, 63, 0), 'lava', { liquid_depth: 0 });
    expect(pourSites(edge.read, [at(2, 63, 0)], { x: 2.5, y: 64, z: -2.5 })).toEqual([]);
    // a shallow pool on stone: as before
    const shallow = new World().set(at(0, 63, 0), 'lava', { liquid_depth: 0 });
    expect(pourSites(shallow.read, [at(0, 63, 0)], from).length).toBeGreaterThan(0);
    expect(deepLava(shallow.read, [at(0, 63, 0)], from)).toBeUndefined();
  });

  const deps = (w: World, sources: Vec3[], log: string[], rule?: string): LavaJobDeps => {
    const inv = new Map<string, number>([['water_bucket', 1]]);
    let pos: Vec3 = { x: 0.5, y: 64, z: -2.5 };
    return {
      blockAt: w.read,
      lavaNear: () => sources,
      position: () => pos,
      goto: async (g) => {
        if (g.type === 'block') pos = { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 };
        return { ok: true };
      },
      pour: async (p) => {
        log.push(`pour ${k(p)}`);
        inv.set('water_bucket', 0);
        for (const c of sources) if (w.read(c)?.name === 'lava') w.set(c, 'obsidian');
        return { ok: true };
      },
      fill: async () => {
        inv.set('water_bucket', 1);
        return { ok: true };
      },
      dig: async (p) => {
        log.push(`dig ${k(p)}`);
        w.set(p, 'air');
        inv.set('obsidian', (inv.get('obsidian') ?? 0) + 1);
        return { ok: true };
      },
      digRule: () => rule,
      collect: async () => undefined,
      count: (item) => inv.get(item) ?? 0,
      waitTicks: async () => undefined,
    };
  };

  it('the job on a deep pool: no water poured, no lid made, the cause said', async () => {
    const w = deep();
    const log: string[] = [];
    const end = await new LavaObsidianJob(deps(w, [at(0, 63, 0)], log), 1).run(() => false);
    expect(log).toEqual([]);
    expect(w.read(at(0, 63, 0))!.name).toBe('lava');
    expect(end).toMatchObject({ made: 0, dug: 0, got: 0 });
    expect(end.why).toBe('no water poured: the lava at 0 63 0 has more lava under it: obsidian made on it could not be dug (its drop would fall into the lava)');
  });

  it('obsidian made and left undug (lava beside it): that is the end line cause, not "no more still lava"', async () => {
    const w = new World().set(at(0, 63, 0), 'lava', { liquid_depth: 0 });
    const log: string[] = [];
    const end = await new LavaObsidianJob(deps(w, [at(0, 63, 0)], log, 'next_to_liquid'), 1).run(() => false);
    expect(log[0]).toMatch(/^pour /);
    expect(end).toMatchObject({ made: 1, dug: 0, got: 0 });
    expect(end.why).toBe('the obsidian made could not all be dug (lava beside it)');
  });
});

describe('Track RF31: the hint names a frame cell the search finds again', () => {
  it('siteTarget is the middle column one up from the sunk bottom row', () => {
    expect(siteTarget({ origin: at(10, 63, 5), axis: 'x', w: 4 })).toEqual(frameCell({ origin: at(10, 63, 5), axis: 'x' }, 1, 1));
    expect(siteTarget({ origin: at(10, 63, 5), axis: 'z', w: 5 })).toEqual(at(10, 64, 7));
  });
});
