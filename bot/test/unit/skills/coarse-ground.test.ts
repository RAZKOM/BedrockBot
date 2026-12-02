// decision 0066 "Addendum: a walk's corridor on the ground", docs/coarse.md "The ground corridor": the ground search
// on generated worlds. A plateau whose sides are cliffs is left by its ramp, never down the cliff the volume graph's
// corridor takes; a failed waypoint re-routes by the other ramp; never-seen chunks are crossed at their price; water is
// swum where the way round is long; a body walled in has no way.
import { describe, expect, it } from 'vitest';
import { CoarseLayerImpl, terrainSource, type Corridor } from '../../../src/skills/coarse/index.ts';
import { planGround, groundCell, WAYPOINT_SPACING } from '../../../src/skills/coarse/ground.ts';
import { BotSkills } from '../../../src/skills/index.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { fakeWorld, harness } from './fakes.ts';
import { GenWorld } from './genworld.ts';

const F = -60; // feet on the ground
const TOP = F + 20; // feet on the plateau

const wps = (c: Corridor): Vec3[] => c.legs.flatMap((l) => l.waypoints);

/**
 * Ground at F over x -64..127, z -64..127; a stone plateau x 0..40, z -40..40 with its top at TOP and sheer sides;
 * ramps 3 wide down from its edge, one step a block: `north` along -z from z -40 at x 18..20, `south` along +z from z 40.
 */
function plateau(ramps: { north?: boolean; south?: boolean } = { south: true }): GenWorld {
  const gen = new GenWorld({ x: -64, y: -64, z: -64 }, { x: 192, y: 48, z: 192 });
  gen.fill({ x: -64, y: -64, z: -64 }, { x: 127, y: -64, z: 127 }, 'bedrock');
  gen.fill({ x: -64, y: -63, z: -64 }, { x: 127, y: F - 1, z: 127 }, 'stone');
  gen.fill({ x: 0, y: F, z: -40 }, { x: 40, y: TOP - 1, z: 40 }, 'stone');
  for (let k = 1; k < 20; k++) {
    if (ramps.south) gen.fill({ x: 18, y: F, z: 40 + k }, { x: 20, y: TOP - 1 - k, z: 40 + k }, 'stone');
    if (ramps.north) gen.fill({ x: 18, y: F, z: -40 - k }, { x: 20, y: TOP - 1 - k, z: -40 - k }, 'stone');
  }
  return gen;
}

/** Every step between two waypoints climbs or falls no more than the walk does over its length (one a block, plus a 3-block drop). */
function onTheGround(c: Corridor): boolean {
  const w = wps(c);
  for (let i = 1; i < w.length; i++) {
    const a = w[i - 1]!;
    const b = w[i]!;
    if (Math.abs(b.y - a.y) > Math.hypot(b.x - a.x, b.z - a.z) + 3) return false;
  }
  return true;
}

describe('coarse layer: the ground corridor', () => {
  it('leaves a plateau by its ramp: every waypoint on the ground, none down the cliff', async () => {
    const layer = new CoarseLayerImpl(terrainSource(plateau()));
    const req = { start: { x: 20.5, y: TOP, z: 0.5 }, goal: { x: -30.5, y: F, z: 0.5 }, modes: ['walk'] as const };
    const g = await layer.planGround({ ...req, modes: [...req.modes] });
    expect(g.status, g.reason).toBe('found');
    expect(g.legs).toHaveLength(1);
    expect(g.legs[0]!.mode).toBe('walk');
    expect(onTheGround(g)).toBe(true);
    expect(Math.max(...wps(g).map((w) => w.z))).toBeGreaterThan(40); // down the south ramp
    // the waypoints are spaced along the way, each on a feet cell with its synthetic portal
    const leg = g.legs[0]!;
    expect(leg.portals).toHaveLength(leg.waypoints.length - 1);
    for (const p of leg.portals) expect(groundCell(p.id)).toEqual(p.min);
    expect(g.blocks / (leg.waypoints.length - 1)).toBeLessThanOrEqual(WAYPOINT_SPACING + 2);
    expect(g.blocks).toBeGreaterThan(90);
  });

  it('a goal close by whose only way leaves the ellipse is found in the wider one', async () => {
    // from the plateau's north edge to the foot of its north cliff, 15 blocks off: the ellipse (2 x 15 + 96) holds no
    // way down; the south ramp's foot is 206 blocks of distances away, inside the wider one (2 x that)
    const layer = new CoarseLayerImpl(terrainSource(plateau({ south: true })));
    const g = await layer.planGround({ start: { x: 20.5, y: TOP, z: -35.5 }, goal: { x: 20.5, y: F, z: -50.5 }, modes: ['walk'] });
    expect(g.status, g.reason).toBe('found');
    expect(onTheGround(g)).toBe(true);
    expect(Math.max(...wps(g).map((w) => w.z))).toBeGreaterThan(40); // down the south ramp and round
    // walled in, the wider search ends with no way too
    const shut = plateau({});
    const none = await new CoarseLayerImpl(terrainSource(shut)).planGround({ start: { x: 20.5, y: TOP, z: -35.5 }, goal: { x: 20.5, y: F, z: -50.5 }, modes: ['walk'] });
    expect(none.status).toBe('none');
  });

  it('a failed waypoint re-routes by the other ramp; the failure decays', async () => {
    let now = 0;
    const layer = new CoarseLayerImpl(terrainSource(plateau({ north: true, south: true })), { now: () => now });
    const req = { start: { x: 20.5, y: TOP, z: 25.5 }, goal: { x: -30.5, y: F, z: 30.5 }, modes: ['walk' as const] };
    const first = await layer.planGround(req);
    expect(first.status, first.reason).toBe('found');
    expect(Math.max(...wps(first).map((w) => w.z))).toBeGreaterThan(40); // the near ramp
    // the walk could not reach the waypoint on the ramp
    const leg = first.legs[0]!;
    const k = leg.waypoints.findIndex((w) => w.z > 42 && w.y < TOP && w.y > F);
    expect(k).toBeGreaterThan(0);
    layer.markPortal(leg.portals[k - 1]!.id, 'walk', 'failed');
    const second = await layer.planGround(req);
    expect(second.status, second.reason).toBe('found');
    expect(Math.min(...wps(second).map((w) => w.z))).toBeLessThan(-40); // the far ramp
    expect(onTheGround(second)).toBe(true);
    now += 31 * 60_000;
    const third = await layer.planGround(req);
    expect(Math.max(...wps(third).map((w) => w.z))).toBeGreaterThan(40);
  });

  it('crosses never-seen chunks at their price and says how much is unknown', async () => {
    const gen = plateau({});
    const src = terrainSource(gen, { known: (cx) => cx < 0 });
    const c = await planGround(src, { start: { x: -40.5, y: F, z: -50.5 }, goal: { x: 100.5, y: F, z: -50.5 }, dim: 0, revision: 0 });
    expect(c.status, c.reason).toBe('found');
    expect(c.unknownFraction).toBeGreaterThan(0.5);
    expect(c.legs[0]!.portals.some((p) => p.known === 'unknown')).toBe(true);
  });

  it('swims a strip of water when the way round is long', async () => {
    const gen = new GenWorld({ x: -64, y: -64, z: -64 }, { x: 128, y: 24, z: 192 });
    gen.fill({ x: -64, y: -64, z: -64 }, { x: 63, y: -64, z: 127 }, 'bedrock');
    gen.fill({ x: -64, y: -63, z: -64 }, { x: 63, y: F - 1, z: 127 }, 'stone');
    // a channel 6 wide across the whole width, open at z 120 only
    gen.fill({ x: 10, y: F - 3, z: -64 }, { x: 15, y: F - 1, z: 119 }, 'water');
    const c = await planGround(terrainSource(gen), { start: { x: 0.5, y: F, z: 0.5 }, goal: { x: 30.5, y: F, z: 0.5 }, dim: 0, revision: 0 });
    expect(c.status, c.reason).toBe('found');
    expect(c.blocks).toBeLessThan(60);
  });

  it('a body walled in has no way: none, with the reason', async () => {
    const gen = plateau({});
    gen.fill({ x: -20, y: F, z: -20 }, { x: -10, y: F + 4, z: -10 }, 'stone');
    gen.fill({ x: -16, y: F, z: -16 }, { x: -14, y: F + 2, z: -14 }, 'air');
    const c = await planGround(terrainSource(gen), { start: { x: -14.5, y: F, z: -14.5 }, goal: { x: -40.5, y: F, z: -40.5 }, dim: 0, revision: 0 });
    expect(c.status).toBe('none');
    expect(c.reason).toMatch(/no way on the ground/);
    expect(c.legs).toHaveLength(0);
  });
});

/** A goto on the plateau world with the coarse layer (minBlocks 48), the ground corridor on or off. */
async function walk(gen: GenWorld, start: Vec3, goal: Vec3, ground: boolean, ticks = 4000) {
  const { conn, loop } = harness(start);
  const skills = new BotSkills({ loop, world: fakeWorld(gen), path: { maxNodes: 3000 } });
  skills.nav.groundCorridors = ground;
  const layer = new CoarseLayerImpl(terrainSource(gen));
  skills.nav.attachCoarse(layer, { minBlocks: () => 48 });
  conn.tick(5);
  const p = skills.goto({ type: 'block', p: goal });
  let dist = 0;
  let prev = { ...loop.state.pos };
  for (let t = 0; t < ticks && skills.nav.busy; t++) {
    conn.tick();
    const q = loop.state.pos;
    dist += Math.hypot(q.x - prev.x, q.z - prev.z);
    prev = { ...q };
    await new Promise((r) => setImmediate(r)); // the corridor searches run in slices between ticks
  }
  skills.cancel();
  const result = await p;
  const rep = skills.status().lastGoto!;
  skills.dispose();
  return { result, rep, dist, pos: loop.state.pos };
}

describe('the ground corridor in a goto', () => {
  it('off a plateau to a goal beyond its cliff: down the ramp, no waypoint failed', async () => {
    const start = { x: 20.5, y: TOP, z: 0.5 };
    const goal = { x: -40, y: F, z: 0 };
    const on = await walk(plateau(), start, goal, true);
    const off = await walk(plateau(), start, goal, false);
    const line = (r: typeof on): string => `${JSON.stringify(r.result)} ${r.rep.ticks} ticks, ${r.dist.toFixed(0)} blocks, corridor ${JSON.stringify(r.rep.corridor)}`;
    console.log(`ground corridor: ${line(on)}; volume corridor: ${line(off)}`);
    expect(on.result).toEqual({ ok: true });
    expect(on.rep.corridor?.status).toBe('found');
    expect(on.rep.corridor?.failed).toBe(0);
    expect(on.rep.corridor?.passed).toBeGreaterThanOrEqual(3);
  }, 60_000);
});
