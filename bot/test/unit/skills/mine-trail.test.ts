// skills/mine/trail.ts: the cells a mining job stood in, and the walk back along them a leg at a time (docs/dev/mining.md
// "The way back walks the mine's own way").
import { describe, expect, it } from 'vitest';
import { feetCell, legs, LEG_CELLS, NO_STAND_PRICE, noteStanding, Trail, TRAIL_DETOUR, TRAIL_ENTRY_R, TRAIL_MIN_DIST, trailGoto, walkTrail, type TrailIO } from '../../../src/skills/mine/trail.ts';
import type { Goal } from '../../../src/skills/nav/goals.ts';
import type { GotoOptions, SkillResult } from '../../../src/skills/types.ts';
import type { Vec3 } from '../../../src/world/types.ts';

const at = (x: number, y: number, z: number): Vec3 => ({ x: x + 0.5, y, z: z + 0.5 });
const k = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

/** A staircase down east from (0, 64, 0) for n steps, then a tunnel east for t blocks: the feet positions in order. */
function staircase(n: number, t: number): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i <= n; i++) out.push(at(i, 64 - i, 0));
  for (let i = 1; i <= t; i++) out.push(at(n + i, 64 - n, 0));
  return out;
}

/** A goto that teleports the body to the goal's cell and records each call (or fails at the chosen calls, 1-based). */
function fakeIO(start: Vec3, o: { fail?: number[]; reason?: string; dug?: number } = {}): TrailIO & { calls: { goal: Goal; opts: GotoOptions | undefined }[]; body: Vec3 } {
  const io = {
    body: { ...start },
    calls: [] as { goal: Goal; opts: GotoOptions | undefined }[],
    goto: (goal: Goal, opts?: GotoOptions): Promise<SkillResult> => {
      io.calls.push({ goal, opts });
      if (o.fail?.includes(io.calls.length)) return Promise.resolve({ ok: false, reason: o.reason ?? 'unreachable' });
      if (goal.type === 'block') io.body = at(goal.p.x, goal.p.y, goal.p.z);
      return Promise.resolve({ ok: true });
    },
    position: () => io.body,
    lastDug: () => o.dug ?? 0,
  };
  return io;
}
describe('Trail: the cells a mining job stood in', () => {
  it('notes each new feet cell once, in order, and links the steps', () => {
    const t = new Trail();
    for (const p of staircase(3, 2)) {
      t.note(p);
      t.note({ ...p, x: p.x + 0.2 }); // the same cell again: nothing new
    }
    expect(t.size).toBe(6);
    expect(t.has({ x: 3, y: 61, z: 0 })).toBe(true);
    expect(t.way({ x: 5, y: 61, z: 0 }, { x: 0, y: 64, z: 0 })?.map(k)).toEqual(['5,61,0', '4,61,0', '3,61,0', '2,62,0', '1,63,0', '0,64,0']);
  });

  it('the way skips a dead end the body walked into and out of (a branch)', () => {
    const t = new Trail();
    // main tunnel east 0..4, a branch north 4 long from x 2, back, then on east to 6
    const walked: Vec3[] = [];
    for (let x = 0; x <= 2; x++) walked.push(at(x, 10, 0));
    for (let z = 1; z <= 4; z++) walked.push(at(2, 10, z));
    for (let z = 3; z >= 0; z--) walked.push(at(2, 10, z));
    for (let x = 3; x <= 6; x++) walked.push(at(x, 10, 0));
    for (const p of walked) t.note(p);
    const w = t.way({ x: 6, y: 10, z: 0 }, { x: 0, y: 10, z: 0 })!;
    expect(w.map(k)).toEqual(['6,10,0', '5,10,0', '4,10,0', '3,10,0', '2,10,0', '1,10,0', '0,10,0']);
  });

  it('a drop the body took is in the way back (climbed by the leg), a teleport is not linked', () => {
    const t = new Trail();
    for (const p of [at(0, 10, 0), at(1, 10, 0), at(2, 6, 0), at(3, 6, 0)]) t.note(p); // fell 4 off the edge
    expect(t.way({ x: 3, y: 6, z: 0 }, { x: 0, y: 10, z: 0 })?.map(k)).toEqual(['3,6,0', '2,6,0', '1,10,0', '0,10,0']);
    const u = new Trail();
    for (const p of [at(0, 10, 0), at(1, 10, 0), at(40, 10, 0), at(41, 10, 0)]) u.note(p);
    expect(u.way({ x: 41, y: 10, z: 0 }, { x: 0, y: 10, z: 0 })).toBeUndefined();
  });

  it(`a body off the trail by up to ${TRAIL_ENTRY_R} blocks enters it at the nearest cell; farther: no way`, () => {
    const t = new Trail();
    for (const p of staircase(4, 4)) t.note(p);
    expect(t.way({ x: 8, y: 57, z: 2 }, { x: 0, y: 64, z: 0 })?.[0]).toEqual({ x: 8, y: 60, z: 0 });
    expect(t.way({ x: 8, y: 50, z: 0 }, { x: 0, y: 64, z: 0 })).toBeUndefined();
    expect(t.way({ x: 8, y: 60, z: 0 }, { x: 0, y: 80, z: 0 })).toBeUndefined();
  });

  it('noteStanding: a cell joins only while the body stands (on the ground or in water) and the loop is ready', () => {
    const t = new Trail();
    noteStanding(t, { ready: true, onGround: false, inWater: false, pos: at(0, 70, 0) }); // falling
    noteStanding(t, { ready: false, onGround: true, pos: at(1, 64, 0) });
    expect(t.size).toBe(0);
    noteStanding(t, { ready: true, onGround: true, pos: at(2, 64, 0) });
    noteStanding(t, { ready: true, onGround: false, inWater: true, pos: at(3, 62, 0) });
    expect(t.size).toBe(2);
  });

  it('clear() forgets the trail; feetCell floors the feet', () => {
    const t = new Trail();
    t.note(at(0, 1, 0));
    t.clear();
    expect(t.size).toBe(0);
    expect(feetCell({ x: -0.5, y: 63.99999999, z: 2.7 })).toEqual({ x: -1, y: 64, z: 2 });
  });
});

describe('legs: the waypoints of a way', () => {
  const way = Array.from({ length: 40 }, (_, i) => ({ x: i, y: 0, z: 0 }));
  it(`every ${LEG_CELLS}-th cell and the last`, () => {
    expect(legs(way).map((p) => p.x)).toEqual([16, 32, 39]);
    expect(legs(way.slice(0, 5)).map((p) => p.x)).toEqual([4]);
  });
  it('a waypoint a body cannot stand in now goes on along the way to the first cell after it one can', () => {
    expect(legs(way, 16, (p) => p.x !== 16 && p.x !== 17).map((p) => p.x)).toEqual([18, 34, 39]);
    // none to stand in up to the end: the last cell (the goal)
    expect(legs(way, 16, (p) => p.x < 20).map((p) => p.x)).toEqual([16, 39]);
  });
});

describe('walkTrail: the walk back a leg at a time', () => {
  const trail = (): Trail => {
    const t = new Trail();
    for (const p of staircase(30, 10)) t.note(p);
    return t;
  };
  const cells = (io: { calls: { goal: Goal }[] }): string[] => io.calls.map((c) => (c.goal.type === 'block' ? k(c.goal.p) : '?'));

  it('each leg a walk that digs nothing, bounded as a climb, its own timeout, no resume; ends on the goal', async () => {
    const io = fakeIO(at(40, 34, 0), { dug: 1 });
    const r = await walkTrail(io, trail(), { x: 0, y: 64, z: 0 }, { allowBreak: true, timeoutTicks: 6000, resume: true });
    expect(r).toMatchObject({ ok: true, cells: 41, legs: 3, walked: 3, climbs: 0, dug: 3 });
    expect(cells(io)).toEqual(['24,40,0', '8,56,0', '0,64,0']);
    for (const c of io.calls) expect(c.opts).toMatchObject({ allowBreak: false, allowPlace: false, digWay: false, timeoutTicks: 1200 });
    expect(io.calls.every((c) => c.opts?.resume === undefined && (c.opts?.maxWay ?? 0) > 0)).toBe(true);
  });

  it("a leg no plain walk does: a goto with the walk's own options (default climb), or the caller's climb", async () => {
    const io = fakeIO(at(40, 34, 0), { fail: [2] });
    const r = await walkTrail(io, trail(), { x: 0, y: 64, z: 0 }, { allowBreak: true });
    expect(r).toMatchObject({ ok: true, walked: 3, climbs: 1 });
    expect(cells(io)).toEqual(['24,40,0', '8,56,0', '8,56,0', '0,64,0']);
    expect(io.calls[2]!.opts).toMatchObject({ allowBreak: true, timeoutTicks: 1200 });
    expect(io.calls[2]!.opts?.maxWay).toBeUndefined();
    const io2 = fakeIO(at(40, 34, 0), { fail: [1] });
    const climbed: string[] = [];
    const r2 = await walkTrail(
      {
        ...io2,
        climb: (p) => {
          climbed.push(k(p));
          io2.body = at(p.x, p.y, p.z);
          return Promise.resolve({ ok: true, dug: 5 });
        },
      },
      trail(),
      { x: 0, y: 64, z: 0 },
    );
    expect(r2).toMatchObject({ ok: true, climbs: 1, dug: 5 });
    expect(climbed).toEqual(['24,40,0']);
  });

  it('a shaft dug straight down (each cell of it lost its floor): no waypoint in it, its leg is climbed to the cell past its top', async () => {
    // stairs down east to (10, 54, 0), a shaft dug down from (11, 54, 0) to (11, 34, 0), a tunnel east to (21, 34, 0)
    const t = new Trail();
    for (const p of staircase(10, 0)) t.note(p);
    for (let y = 54; y >= 34; y--) t.note(at(11, y, 0));
    for (let x = 12; x <= 21; x++) t.note(at(x, 34, 0));
    const stand = (p: Vec3): boolean => !(p.x === 11 && p.y > 34);
    const io = fakeIO(at(21, 34, 0), { fail: [1] });
    const climbed: string[] = [];
    const climb = (p: Vec3): Promise<SkillResult & { dug?: number }> => {
      climbed.push(k(p));
      io.body = at(p.x, p.y, p.z);
      return Promise.resolve({ ok: true, dug: 0 });
    };
    const r = await walkTrail({ ...io, stand, climb }, t, { x: 0, y: 64, z: 0 });
    expect(r).toMatchObject({ ok: true, legs: 2, walked: 2, climbs: 1 });
    expect(climbed).toEqual(['10,54,0']);
    expect(cells(io)).toEqual(['10,54,0', '0,64,0']);
    // without the stand rule a waypoint is a cell in the shaft's air
    const io2 = fakeIO(at(21, 34, 0));
    await walkTrail(io2, t, { x: 0, y: 64, z: 0 });
    expect(cells(io2)[0]).toMatch(/^11,\d+,0$/);
  });

  it("the body also stood at each step's edge, over the step below: the way goes down the steps, the waypoints are steps", async () => {
    // stairs down east from (0, 64, 0): on each step the body stood at its edge too, in the cell over the next step
    const t = new Trail();
    for (let i = 0; i <= 40; i++) {
      t.note(at(i, 64 - i, 0));
      if (i < 40) t.note(at(i + 1, 64 - i, 0));
    }
    const step = (p: Vec3): boolean => p.y === 64 - p.x;
    expect(t.way({ x: 40, y: 24, z: 0 }, { x: 0, y: 64, z: 0 }, step)!.every(step)).toBe(true);
    const io = fakeIO(at(40, 24, 0));
    const r = await walkTrail({ ...io, stand: step }, t, { x: 0, y: 64, z: 0 });
    expect(r).toMatchObject({ ok: true, legs: 3 });
    expect(io.calls.every((c) => c.goal.type === 'block' && step(c.goal.p))).toBe(true);
  });

  it(`a cell no body stands in costs ${NO_STAND_PRICE} more: a way a little longer over cells a body stands in is taken`, () => {
    // two tunnels 30 long, 2 apart, joined at both ends; the straight one has lost its floor (stand false)
    const t = new Trail();
    for (let x = 0; x <= 30; x++) t.note(at(x, 10, 0));
    for (const z of [1, 2]) t.note(at(30, 10, z));
    for (let x = 30; x >= 0; x--) t.note(at(x, 10, 2));
    t.note(at(0, 10, 1));
    const stand = (p: Vec3): boolean => !(p.z === 0 && p.x > 0 && p.x < 30);
    const zs = (w: Vec3[] | undefined): number[] => [...new Set((w ?? []).map((p) => p.z))];
    expect(zs(t.way({ x: 30, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }))).toEqual([0]);
    expect(zs(t.way({ x: 30, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }, stand))).toEqual([0, 1, 2]);
    expect(t.way({ x: 30, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }, stand)!.filter((p) => !stand(p))).toEqual([]);
  });

  it('a goal the trail does not reach, or no trail: undefined (the caller walks as before), and the log says why', async () => {
    const said: string[] = [];
    const io = (): TrailIO => ({ ...fakeIO(at(40, 34, 0)), log: (m) => said.push(m) });
    expect(await walkTrail(io(), trail(), { x: 0, y: 90, z: 0 })).toBeUndefined();
    expect(await walkTrail(io(), new Trail(), { x: 0, y: 64, z: 0 })).toBeUndefined();
    // two tunnels that never touch: the goal's end is on the trail, no way joins it to the body's
    const t = new Trail();
    for (let x = 0; x <= 30; x++) t.note(at(x, 10, 0));
    for (let x = 0; x <= 30; x++) t.note(at(x, 10, 9));
    expect(await walkTrail({ ...fakeIO(at(30, 10, 9)), log: (m) => said.push(m) }, t, { x: 0, y: 10, z: 0 })).toBeUndefined();
    expect(said).toEqual([
      "the way back: not along the mine's own way (41 cells): the goal 0 90 0 is not within 4 of it",
      "the way back: not along the mine's own way (0 cells): too few cells",
      "the way back: not along the mine's own way (62 cells): no way joins them: 31 cells joined to the body's end, the nearest the goal at 0 10 9",
    ]);
  });

  it(`a goal nearer than ${TRAIL_MIN_DIST}, or a way over ${TRAIL_DETOUR} x the straight line: undefined, nothing walked`, async () => {
    const near = fakeIO(at(15, 49, 0));
    expect(await walkTrail(near, trail(), { x: 0, y: 64, z: 0 })).toBeUndefined(); // 21 blocks
    expect(near.calls).toHaveLength(0);
    // a tunnel 30 east, back 30 west one row over (3 off: the rows never touch), on 30 more west
    const t = new Trail();
    for (let x = 0; x <= 30; x++) t.note(at(x, 10, 0));
    for (let x = 30; x >= 0; x--) t.note(at(x, 10, 3));
    for (let x = 0; x >= -30; x--) t.note(at(x, 10, 3));
    const io = fakeIO(at(-30, 10, 3));
    expect(await walkTrail(io, t, { x: 30, y: 10, z: 0 })).toMatchObject({ ok: true }); // 63 blocks along it for 60 straight
    const io2 = fakeIO(at(-30, 10, 3));
    expect(await walkTrail(io2, t, { x: 0, y: 10, z: 0 })).toBeUndefined(); // 93 along it for 30 straight
    expect(io2.calls).toHaveLength(0);
  });

  it('a leg that fails both ways ends the walk with its reason; an interrupted one says so and climbs nothing', async () => {
    const r = await walkTrail(fakeIO(at(40, 34, 0), { fail: [2, 3] }), trail(), { x: 0, y: 64, z: 0 });
    expect(r).toMatchObject({ ok: false, reason: 'unreachable', walked: 1, climbs: 1 });
    expect(r?.interrupted).toBeUndefined();
    const io = fakeIO(at(40, 34, 0), { fail: [1], reason: 'interrupted' });
    const i = await walkTrail(io, trail(), { x: 0, y: 64, z: 0 });
    expect(i).toMatchObject({ ok: false, interrupted: true, walked: 0, climbs: 0 });
    expect(io.calls).toHaveLength(1);
  });

  it('trailGoto: the trail first, as before after a failed leg or with no way, interrupted passed on', async () => {
    const t = trail();
    const io = fakeIO(at(40, 34, 0), { fail: [2, 3] });
    const goto = trailGoto((g, o) => io.goto(g, o), t, { position: () => io.body });
    expect(await goto({ type: 'block', p: { x: 0, y: 64, z: 0 } }, { allowBreak: true })).toEqual({ ok: true });
    // leg 1, leg 2 failed (walk and goto), then the goal as before with the caller's options
    expect(cells(io)).toEqual(['24,40,0', '8,56,0', '8,56,0', '0,64,0']);
    expect(io.calls[3]!.opts).toEqual({ allowBreak: true });
    const io2 = fakeIO(at(40, 34, 0), { fail: [1], reason: 'interrupted' });
    expect(await trailGoto((g, o) => io2.goto(g, o), t, { position: () => io2.body })({ type: 'block', p: { x: 0, y: 64, z: 0 } })).toEqual({ ok: false, reason: 'interrupted' });
    expect(io2.calls).toHaveLength(1);
    // a goal that is no cell: as before
    const io3 = fakeIO(at(40, 34, 0));
    await trailGoto((g, o) => io3.goto(g, o), t, { position: () => io3.body })({ type: 'near', p: { x: 0, y: 64, z: 0 }, r: 2 });
    expect(io3.calls).toHaveLength(1);
  });
});
