// e2e (tag @bds): a body whose box reaches 0 to 0.01 into a block's face (float32 positions set by a teleport), against
// bds-hard (udp/19154, flat world, truth pack; docker/compose.hard.yml; HARD_BDS_HOST / HARD_BDS_PORT /
// HARD_BDS_CONTAINER), near the origin (x and z 40 to 110: a float32 step of 2^-18 to 2^-17) and far out (x 9560 to
// 9630, z -620 to -560: x in steps of 2^-10, z of 2^-14). Decision 0003 "Addendum: a face the body only touches".
//   fall    a fall of 2.5 beside a 6-high column, the box d into the column across the fall (x or z, either side):
//           held on a cell top of the column, or down to the ground
//   press   the same fall with the key held into the column from 0.2 off (the move stops at the face and the float32
//           position rounds past it, as on a live drop beside a pillar)
//   wall    a walk along a 3-high wall, the box d into it: stopped at the next cell, or along it
//   corner  a walk of 25 ticks at a lone 2-high block whose side the box overlaps by d: stopped at its face, or past it
//   sneak   a sneaking walk off a 1 x 1 pillar's top (four ways and a diagonal): where the server stops the body
// Each case keeps the server's end position (truth:pos), the model's, the corrections that moved the body and the
// first one's numbers; FACE_OUT=<file> writes them as JSON. Run it before and after a change to the model to count the
// corrections each rule costs.
import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CorrectionEvent } from '../../src/skills/input/index.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { bdsTarget } from './env.ts';
import { fillAt } from './fall-truth.ts';
import { connectBot, disconnectBot, sleep, waitForBlock, type MoveBot } from './move-truth.ts';

const E2E = process.env.BDS_E2E === '1';
const HOST = process.env.HARD_BDS_HOST ?? '127.0.0.1';
const PORT = Number(process.env.HARD_BDS_PORT ?? 19154);
const CONTAINER = process.env.HARD_BDS_CONTAINER ?? 'bds-hard';
const FEET_Y = -60;
const f32 = Math.fround;
const HALF = f32(0.3);

/** the float32 step at v. */
const ulp = (v: number): number => 2 ** (Math.floor(Math.log2(Math.abs(v))) - 23);

type Area = 'near' | 'far';
type Axis = 'x' | 'z';
/** min: the block is on the body's low side (the box's min face reaches into it); max: on its high side. */
type Side = 'min' | 'max';

interface CaseRecord {
  kind: 'fall' | 'press' | 'wall' | 'corner' | 'sneak';
  area: Area;
  axis: Axis;
  side: Side;
  /** how far the box reaches into the face, from the double position and from the float32 box (f32(p -/+ 0.3)). */
  depth: number;
  depthF32: number;
  start: Vec3;
  server: Vec3;
  model: Vec3;
  /** the case's outcome by the server's end position. */
  outcome: string;
  corrections: number;
  first?: { local?: Vec3; server: Vec3; error?: number };
  extra?: Record<string, number | string>;
}

describe.skipIf(!E2E)('@bds a body that touches a face: falls, walks and the sneak edge (bds-hard)', () => {
  let bot: MoveBot;
  const out: CaseRecord[] = [];
  const AREAS = { near: { x: 40, z: 40 }, far: { x: 9560, z: -620 } } as const;
  const next = { near: 0, far: 0 };
  /** a spot of its own per case: 16 a row, 4 apart in x, rows 14 apart in z. */
  const spot = (area: Area): { x: number; z: number } => {
    const i = next[area]++;
    return { x: AREAS[area].x + 4 * (i % 16), z: AREAS[area].z + 14 * Math.floor(i / 16) };
  };

  beforeAll(async () => {
    bot = await connectBot('Face', { target: bdsTarget(HOST, PORT), container: CONTAINER });
  }, 240_000);

  afterAll(async () => {
    const v = (p: Vec3, n = 5) => `(${p.x.toFixed(n)}, ${p.y.toFixed(4)}, ${p.z.toFixed(n)})`;
    const lines = out.map(
      (r) =>
        `${r.kind} ${r.area} ${r.axis}-${r.side} depth ${r.depth.toExponential(3)} (f32 box ${r.depthF32.toExponential(3)}): ${r.outcome}; ` +
        `start ${v(r.start, 7)} server ${v(r.server)} model ${v(r.model)}, ${r.corrections} correction(s)` +
        `${r.first ? ` (first: local ${r.first.local ? v(r.first.local, 4) : '?'} server ${v(r.first.server, 4)})` : ''}${r.extra ? ` ${JSON.stringify(r.extra)}` : ''}`,
    );
    const total = (k: CaseRecord['kind']) => out.filter((r) => r.kind === k).reduce((a, r) => a + r.corrections, 0);
    lines.push(`corrections: fall ${total('fall')}, press ${total('press')}, wall ${total('wall')}, corner ${total('corner')}, sneak ${total('sneak')}`);
    console.log(`[move-face e2e]\n  ${lines.join('\n  ')}`);
    if (process.env.FACE_OUT) writeFileSync(process.env.FACE_OUT, JSON.stringify(out, null, 1));
    await disconnectBot(bot);
  });

  /** Teleport to `feet` facing `yaw`; resolves with the feet the loop adopted (no settling). */
  async function tp(feet: Vec3, yaw = 0): Promise<Vec3> {
    let off = (): void => undefined;
    const seen = new Promise<Vec3>((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`no teleport to ${feet.x} ${feet.y} ${feet.z}`));
      }, 10_000);
      off = bot.loop.onEvent((e) => {
        if (e.kind === 'teleport' && Math.hypot(e.to.x - feet.x, e.to.y - feet.y, e.to.z - feet.z) < 0.05) {
          clearTimeout(timer);
          off();
          resolve({ ...e.to });
        }
      });
    });
    bot.loop.release();
    bot.loop.setCommand({ yaw, pitch: 0 });
    await bot.truth.tp(bot.name, feet, yaw, 0);
    return seen;
  }

  let at: Area | undefined;
  /** Clears the spot's room (x -1..+2, z -3..+10, feet up 7) and fills `cells` with stone; waits for the model. */
  async function build(area: Area, s: { x: number; z: number }, cells: [Vec3, Vec3][]): Promise<void> {
    if (at !== area) {
      // the spots of an area lie within 64 blocks of its first one
      await tp({ x: s.x + 0.5, y: FEET_Y, z: s.z - 1.5 });
      await bot.world.waitForChunks(4, { center: { x: s.x + 0.5, y: FEET_Y, z: s.z }, timeoutMs: 60_000 });
      await bot.loop.waitTicks(10);
      at = area;
    }
    await fillAt(bot, { x: s.x - 1, y: FEET_Y, z: s.z - 3 }, { x: s.x + 2, y: FEET_Y + 7, z: s.z + 10 }, 'air');
    await waitForBlock(bot, { x: s.x + 2, y: FEET_Y + 7, z: s.z + 10 }, 'air');
    for (const [a, b] of cells) await fillAt(bot, a, b, 'stone');
    const last = cells.at(-1);
    if (last) await waitForBlock(bot, last[1], 'stone');
    await bot.loop.waitTicks(2);
  }

  /** The feet coordinate whose box reaches `d` into the face at `face` from `side`; far out, `steps` float32 steps past touching. */
  function across(face: number, side: Side, d: number, steps?: number): number {
    if (steps !== undefined) {
      const base = f32(side === 'min' ? face + 0.3 : face - 0.3);
      return f32(base + (side === 'min' ? -1 : 1) * steps * ulp(base));
    }
    return f32(side === 'min' ? face + 0.3 - d : face - 0.3 + d);
  }

  function depthOf(face: number, side: Side, p: number): { depth: number; depthF32: number } {
    return side === 'min' ? { depth: face - (p - 0.3), depthF32: face - f32(p - HALF) } : { depth: p + 0.3 - face, depthF32: f32(p + HALF) - face };
  }

  /** Counts the corrections that moved the body while `fn` runs. */
  async function counted(fn: () => Promise<void>): Promise<{ n: number; first?: CorrectionEvent }> {
    const got: CorrectionEvent[] = [];
    const off = bot.loop.onEvent((e) => {
      if (e.kind === 'correction' && (e.error ?? 1) > 1e-3) got.push(e);
    });
    try {
      await fn();
    } finally {
      off();
    }
    return { n: got.length, ...(got[0] ? { first: got[0] } : {}) };
  }

  async function serverPos(): Promise<Vec3> {
    return (await bot.truth.pos(bot.name)).location;
  }

  function record(r: Omit<CaseRecord, 'model' | 'first' | 'corrections'> & { model?: Vec3 }, c: { n: number; first?: CorrectionEvent }): CaseRecord {
    const rec: CaseRecord = {
      ...r,
      model: r.model ?? { ...bot.loop.state.pos },
      corrections: c.n,
      ...(c.first ? { first: { ...(c.first.local ? { local: c.first.local } : {}), server: c.first.server, ...(c.first.error !== undefined ? { error: c.first.error } : {}) } } : {}),
    };
    out.push(rec);
    return rec;
  }

  /**
   * A fall of 2.5 from feet -57.5 beside a column of 6 (y -60..-55) whose face is `d` (far out: `steps` float32 steps) into the
   * box. `press`: the key held into the column from 0.2 off instead.
   */
  async function fall(area: Area, axis: Axis, side: Side, d: number, o: { steps?: number; press?: boolean } = {}): Promise<CaseRecord> {
    const s = spot(area);
    // the column's cell: on the low side of the body at (s.x, s.z), on its high side one further
    const col = axis === 'x' ? { x: side === 'min' ? s.x : s.x + 1, z: s.z } : { x: s.x, z: side === 'min' ? s.z : s.z + 1 };
    await build(area, s, [[{ x: col.x, y: FEET_Y, z: col.z }, { x: col.x, y: FEET_Y + 5, z: col.z }]]);
    const face = axis === 'x' ? s.x + 1 : s.z + 1;
    const a = o.press ? f32(side === 'min' ? face + 0.5 : face - 0.5) : across(face, side, d, o.steps);
    const start: Vec3 = axis === 'x' ? { x: a, y: FEET_Y + 2.5, z: s.z + 0.5 } : { x: s.x + 0.5, y: FEET_Y + 2.5, z: a };
    // yaw 0 faces +z, 90 -x, 180 -z, -90 +x: the key into the column
    const yaw = axis === 'x' ? (side === 'min' ? 90 : -90) : side === 'min' ? 180 : 0;
    const got = await tp(start, yaw);
    if (o.press) bot.loop.setCommand({ yaw, forward: 1 });
    const c = await counted(async () => {
      await bot.loop.waitTicks(30);
      bot.loop.release();
      await bot.loop.waitTicks(4);
      await sleep(100);
    });
    const server = await serverPos();
    const p = axis === 'x' ? server.x : server.z;
    const dd = depthOf(face, side, o.press ? p : a);
    const outcome = server.y > FEET_Y + 0.5 ? `held at feet ${server.y.toFixed(4)}` : `fell to ${server.y.toFixed(4)}`;
    return record({ kind: o.press ? 'press' : 'fall', area, axis, side, ...dd, start, server, outcome, extra: { across: p - a, adopted: (axis === 'x' ? got.x : got.z) - a } }, c);
  }

  /**
   * A walk along a 3-high wall on the low side of the body, its box `d` into it. Axis x: the wall at x = s.x along z (11 cells),
   * the walk +z for 25 ticks; axis z: the wall at z = s.z along x within the room (4 cells), the walk +x for 12 ticks.
   */
  async function wall(area: Area, axis: Axis, d: number, steps?: number): Promise<CaseRecord> {
    const s = spot(area);
    const cells: [Vec3, Vec3][] = axis === 'x' ? [[{ x: s.x, y: FEET_Y, z: s.z - 2 }, { x: s.x, y: FEET_Y + 2, z: s.z + 8 }]] : [[{ x: s.x - 1, y: FEET_Y, z: s.z }, { x: s.x + 2, y: FEET_Y + 2, z: s.z }]];
    await build(area, s, cells);
    const face = axis === 'x' ? s.x + 1 : s.z + 1;
    const a = across(face, 'min', d, steps);
    const start: Vec3 = axis === 'x' ? { x: a, y: FEET_Y, z: s.z + 0.5 } : { x: s.x - 0.5, y: FEET_Y, z: a };
    const yaw = axis === 'x' ? 0 : -90;
    await tp(start, yaw);
    const c = await counted(async () => {
      await bot.loop.waitTicks(5);
      bot.loop.setCommand({ yaw, forward: 1 });
      await bot.loop.waitTicks(axis === 'x' ? 25 : 12);
      bot.loop.release();
      await bot.loop.waitTicks(10);
      await sleep(100);
    });
    const server = await serverPos();
    const along = axis === 'x' ? server.z - start.z : server.x - start.x;
    const outcome = along < 0.5 ? `stopped after ${along.toFixed(4)}` : `walked ${along.toFixed(3)}`;
    return record({ kind: 'wall', area, axis, side: 'min', ...depthOf(face, 'min', a), start, server, outcome, extra: { across: (axis === 'x' ? server.x : server.z) - a } }, c);
  }

  /** A walk of 25 ticks (+z) at a lone 2-high block at (s.x + 1, s.z + 2) whose x side the box overlaps by `d`. */
  async function corner(area: Area, d: number, steps?: number): Promise<CaseRecord> {
    const s = spot(area);
    await build(area, s, [[{ x: s.x + 1, y: FEET_Y, z: s.z + 2 }, { x: s.x + 1, y: FEET_Y + 1, z: s.z + 2 }]]);
    const face = s.x + 1;
    const a = across(face, 'max', d, steps);
    const start: Vec3 = { x: a, y: FEET_Y, z: s.z + 0.5 };
    await tp(start, 0);
    const c = await counted(async () => {
      await bot.loop.waitTicks(5);
      bot.loop.setCommand({ yaw: 0, forward: 1 });
      await bot.loop.waitTicks(25);
      bot.loop.release();
      await bot.loop.waitTicks(10);
      await sleep(100);
    });
    const server = await serverPos();
    const stopAt = s.z + 2 - 0.3;
    const outcome = server.z < stopAt + 0.01 ? `stopped at the block (box ${(server.z + 0.3 - (s.z + 2)).toExponential(2)} from its face)` : `past it, ${(server.z - stopAt).toFixed(3)} beyond the face`;
    return record({ kind: 'corner', area, axis: 'x', side: 'max', ...depthOf(face, 'max', a), start, server, outcome, extra: { across: server.x - a } }, c);
  }

  /** A sneaking walk (40 ticks) at `yaw` off the top of a 1 x 1 pillar 3 high; the server's stop, read while still sneaking. */
  async function sneak(area: Area, yaw: number): Promise<CaseRecord> {
    const s = spot(area);
    await build(area, s, [[{ x: s.x, y: FEET_Y, z: s.z }, { x: s.x, y: FEET_Y + 2, z: s.z }]]);
    const start: Vec3 = { x: s.x + 0.5, y: FEET_Y + 3, z: s.z + 0.5 };
    let server: Vec3 = start;
    let model: Vec3 = start;
    await tp(start, yaw);
    const c = await counted(async () => {
      await bot.loop.waitTicks(10);
      bot.loop.setCommand({ yaw, forward: 1, sneak: true });
      await bot.loop.waitTicks(40);
      bot.loop.setCommand({ yaw, forward: 0, sneak: true });
      await bot.loop.waitTicks(5);
      await sleep(100);
      server = await serverPos();
      model = { ...bot.loop.state.pos };
    });
    bot.loop.release();
    // how far the box still reaches over the pillar's top on each axis (negative: off it)
    const over = (p: Vec3, k: Axis) => Math.min(p[k] + 0.3, s[k] + 1) - Math.max(p[k] - 0.3, s[k]);
    const held = server.y > FEET_Y + 2.5;
    return record(
      {
        kind: 'sneak',
        area,
        axis: 'x',
        side: 'min',
        depth: 0,
        depthF32: 0,
        start,
        server,
        model,
        outcome: held ? `held, the box over the top by x ${over(server, 'x').toFixed(5)} z ${over(server, 'z').toFixed(5)}` : `fell to ${server.y.toFixed(3)}`,
        extra: { yaw, overX: over(server, 'x'), overZ: over(server, 'z'), modelOverX: over(model, 'x'), modelOverZ: over(model, 'z'), modelY: model.y },
      },
      c,
    );
  }

  const NEAR_D = [0, 5e-6, 1e-5, 2e-5, 5e-5, 1e-4, 2e-4, 5e-4, 1e-3, 2e-3, 5e-3, 1e-2];
  const FAR_STEPS = [0, 1, 2, 3, 4, 5, 6];
  const FAR_Z_D = [0, 1e-4, 2e-4, 5e-4, 1e-3, 2e-3, 5e-3];
  const only = process.env.FACE_CASES?.split(',');
  const runs = (k: CaseRecord['kind']) => !only || only.includes(k);

  it.runIf(runs('fall'))('fall: beside a column, the box 0 to 0.01 into it across the fall', async () => {
    for (const side of ['min', 'max'] as const) for (const d of NEAR_D) await fall('near', 'x', side, d);
    for (const d of NEAR_D) await fall('near', 'z', 'min', d);
    for (const side of ['min', 'max'] as const) for (const k of FAR_STEPS) await fall('far', 'x', side, 0, { steps: k });
    for (const side of ['min', 'max'] as const) for (const d of FAR_Z_D) await fall('far', 'z', side, d);
    expect(out.filter((r) => r.kind === 'fall').length).toBeGreaterThan(0);
  }, 900_000);

  it.runIf(runs('press'))('press: the key held into the column while falling', async () => {
    for (const area of ['near', 'far'] as const)
      for (const [axis, side] of [['x', 'min'], ['x', 'max'], ['z', 'min'], ['z', 'max']] as const) for (let i = 0; i < 2; i++) await fall(area, axis, side, 0, { press: true });
    expect(out.filter((r) => r.kind === 'press').length).toBeGreaterThan(0);
  }, 600_000);

  it.runIf(runs('wall'))('wall: a walk along a wall the box reaches into', async () => {
    for (const d of [0, 5e-5, 1e-4, 2e-4, 5e-4, 1e-3, 5e-3]) await wall('near', 'x', d);
    for (const k of [0, 1, 2, 3, 5]) await wall('far', 'x', 0, k);
    for (const d of [0, 2e-4, 1e-3, 5e-3]) await wall('far', 'z', d);
    expect(out.filter((r) => r.kind === 'wall').length).toBeGreaterThan(0);
  }, 600_000);

  it.runIf(runs('corner'))("corner: a walk at a lone block's side the box overlaps", async () => {
    for (const d of [1e-6, 1e-5, 5e-5, 1e-4, 2e-4, 5e-4, 1e-3, 3e-3, 5e-3]) await corner('near', d);
    for (const k of [0, 1, 2, 3, 5]) await corner('far', 0, k);
    expect(out.filter((r) => r.kind === 'corner').length).toBeGreaterThan(0);
  }, 600_000);

  it.runIf(runs('sneak'))("sneak: the stop at a pillar top's edge", async () => {
    for (const area of ['near', 'far'] as const) for (const yaw of [-90, 90, 0, 180, -45]) await sneak(area, yaw);
    const recs = out.filter((r) => r.kind === 'sneak');
    expect(recs.every((r) => r.server.y > FEET_Y + 2.5)).toBe(true);
  }, 600_000);
});
