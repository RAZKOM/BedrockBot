import { describe, expect, it } from 'vitest';
import { IDLE_COMMAND, flatWorld, initialBody, moveVectorOf, playerBox, stepBody, withBoxes, type BlockQuery, type BodyState, type MoveCommand } from '../../../src/skills/input/index.ts';

const FEET = { x: 0.5, y: -60, z: 0.5 };
const flat = flatWorld();

function run(world: BlockQuery, start: BodyState, cmds: MoveCommand[]): { states: BodyState[]; jumps: number[] } {
  const states: BodyState[] = [];
  const jumps: number[] = [];
  let s = start;
  cmds.forEach((c, i) => {
    const r = stepBody(s, c, world);
    expect(r.simulated).toBe(true);
    if (r.jumped) jumps.push(i);
    s = r.state;
    states.push(s);
  });
  return { states, jumps };
}

const cmd = (c: Partial<MoveCommand>): MoveCommand => ({ ...IDLE_COMMAND, ...c });
const repeat = (n: number, c: MoveCommand): MoveCommand[] => Array.from({ length: n }, () => c);
const grounded = (p = FEET): BodyState => initialBody(p, true);

describe('stepBody: ground', () => {
  it('standing still keeps the position; the end-of-tick velocity is (0, -0.0784, 0)', () => {
    const { states } = run(flat, grounded(), repeat(5, cmd({})));
    const last = states.at(-1)!;
    expect(last.pos).toEqual(FEET);
    expect(last.onGround).toBe(true);
    expect(last.collidedVertically).toBe(true);
    expect(last.vel.x).toBe(0);
    expect(last.vel.z).toBe(0);
    expect(last.vel.y).toBeCloseTo(-0.0784, 6);
  });

  it('walking forward at yaw 0 follows v += 0.098; z += v; v *= 0.546 (verify.mjs model)', () => {
    const { states } = run(flat, grounded(), repeat(30, cmd({ forward: 1 })));
    let v = 0;
    let z = FEET.z;
    for (const s of states) {
      v += 0.098;
      z += v;
      v *= 0.546;
      expect(s.pos.z).toBeCloseTo(z, 4);
      expect(s.pos.x).toBe(FEET.x);
      expect(s.pos.y).toBe(-60);
    }
    // terminal walking speed 0.098 / (1 - 0.546) = 0.2159 blocks/tick
    expect(states.at(-1)!.pos.z - states.at(-2)!.pos.z).toBeCloseTo(0.2159, 3);
  });

  it('yaw 90 walks towards -x, yaw -90 towards +x, strafe right at yaw 0 goes -x', () => {
    const west = run(flat, grounded(), repeat(10, cmd({ forward: 1, yaw: 90 }))).states.at(-1)!;
    expect(west.pos.x).toBeLessThan(FEET.x - 1);
    expect(west.pos.z).toBeCloseTo(FEET.z, 5);
    const east = run(flat, grounded(), repeat(10, cmd({ forward: 1, yaw: -90 }))).states.at(-1)!;
    expect(east.pos.x).toBeGreaterThan(FEET.x + 1);
    const right = run(flat, grounded(), repeat(10, cmd({ strafe: 1 }))).states.at(-1)!;
    expect(right.pos.x).toBeLessThan(FEET.x - 1);
    expect(right.pos.z).toBeCloseTo(FEET.z, 5);
  });

  it('sprinting is 1.3 x faster on the ground; sneaking 0.3 x', () => {
    const walk = run(flat, grounded(), repeat(40, cmd({ forward: 1 }))).states.at(-1)!.pos.z;
    const sprint = run(flat, grounded(), repeat(40, cmd({ forward: 1, sprint: true }))).states.at(-1)!.pos.z;
    const sneak = run(flat, grounded(), repeat(40, cmd({ forward: 1, sneak: true }))).states.at(-1)!.pos.z;
    expect((sprint - FEET.z) / (walk - FEET.z)).toBeCloseTo(1.3, 2);
    expect((sneak - FEET.z) / (walk - FEET.z)).toBeCloseTo(0.3, 2);
  });

  it('coasts to a stop after the key is released', () => {
    const { states } = run(flat, grounded(), [...repeat(20, cmd({ forward: 1 })), ...repeat(30, cmd({}))]);
    const last = states.at(-1)!;
    expect(Math.abs(last.vel.z)).toBeLessThan(1e-6);
    expect(last.pos.z - states[19]!.pos.z).toBeCloseTo(0.2159 * 0.546 / (1 - 0.546), 2);
  });
});

describe('stepBody: jumping and falling', () => {
  it('a jump leaves the ground once, peaks about 1.2522 above and lands after 12 ticks', () => {
    const { states, jumps } = run(flat, grounded(), [...repeat(3, cmd({ jump: true })), ...repeat(20, cmd({}))]);
    expect(jumps).toEqual([0]);
    expect(states[0]!.vel.y).toBeCloseTo((0.42 - 0.08) * 0.98, 5);
    const peak = Math.max(...states.map((s) => s.pos.y)) - FEET.y;
    expect(peak).toBeCloseTo(1.2522, 3);
    const landed = states.findIndex((s, i) => i > 0 && s.onGround);
    expect(landed).toBe(11);
    expect(states.at(-1)!.pos.y).toBe(-60);
  });

  it('holding jump re-jumps only after landing and the 10-tick cooldown', () => {
    const { jumps } = run(flat, grounded(), repeat(40, cmd({ jump: true })));
    expect(jumps.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < jumps.length; i++) expect(jumps[i]! - jumps[i - 1]!).toBeGreaterThanOrEqual(10);
  });

  it('falls with gravity 0.08 and drag 0.98 and lands on the first solid block below', () => {
    const start = initialBody({ x: 0.5, y: -57, z: 0.5 }, false);
    const { states } = run(flat, start, repeat(30, cmd({})));
    expect(states[0]!.pos.y).toBe(-57); // velocity 0 at the start of the first tick
    expect(states[0]!.vel.y).toBeCloseTo(-0.0784, 6);
    expect(states[1]!.pos.y).toBeCloseTo(-57.0784, 5);
    const landed = states.findIndex((s) => s.onGround);
    expect(landed).toBeGreaterThan(5);
    expect(states[landed]!.pos.y).toBe(-60);
    expect(states.at(-1)!.pos.y).toBe(-60);
  });

  it('walks off a 3-block ledge and lands', () => {
    const world = withBoxes(flat, [{ from: { x: 0, y: -60, z: 0 }, to: { x: 0, y: -58, z: 2 }, solid: true }]);
    const { states } = run(world, grounded({ x: 0.5, y: -57, z: 0.5 }), [...repeat(25, cmd({ forward: 1 })), ...repeat(20, cmd({}))]);
    const last = states.at(-1)!;
    expect(last.pos.y).toBe(-60);
    expect(last.pos.z).toBeGreaterThan(3.3);
    expect(last.onGround).toBe(true);
  });
});

describe('stepBody: collisions', () => {
  // a wall at z = 3 (blocks y -60 and -59)
  const wall = withBoxes(flat, [{ from: { x: -2, y: -60, z: 3 }, to: { x: 2, y: -59, z: 3 }, solid: true }]);

  it('stops at a wall with horizontal_collision and zero velocity into it', () => {
    const { states } = run(wall, grounded(), repeat(30, cmd({ forward: 1 })));
    const last = states.at(-1)!;
    expect(last.pos.z).toBeCloseTo(3 - 0.3, 5);
    expect(last.collidedHorizontally).toBe(true);
    expect(last.vel.z).toBe(0);
    expect(last.pos.y).toBe(-60);
  });

  it('auto-steps up 0.5625 but not a full block; a jump climbs a 1-block step', () => {
    const step = withBoxes(flat, [{ from: { x: -2, y: -60, z: 3 }, to: { x: 2, y: -60, z: 6 }, solid: true }]);
    const walk = run(step, grounded(), repeat(30, cmd({ forward: 1 }))).states.at(-1)!;
    expect(walk.pos.y).toBe(-60);
    expect(walk.pos.z).toBeCloseTo(2.7, 5);
    const jump = run(step, grounded(), repeat(30, cmd({ forward: 1, jump: true }))).states;
    expect(jump.some((s) => s.onGround && s.pos.y === -59)).toBe(true);
  });

  it('does not simulate when the world around is unknown', () => {
    const unknown: BlockQuery = { solidAt: () => undefined };
    const s = grounded();
    const r = stepBody(s, cmd({ forward: 1 }), unknown);
    expect(r.simulated).toBe(false);
    expect(r.state).toEqual(s);
  });
});

describe('moveVectorOf', () => {
  it('maps forward/strafe to Bedrock move_vector (x = left, z = forward), normalized, sneak x 0.3', () => {
    expect(moveVectorOf({ forward: 1, strafe: 0, sneak: false })).toEqual({ x: 0, z: 1 });
    expect(moveVectorOf({ forward: 0, strafe: 1, sneak: false })).toEqual({ x: -1, z: 0 });
    const diag = moveVectorOf({ forward: 1, strafe: -1, sneak: false });
    expect(diag.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(diag.z).toBeCloseTo(Math.SQRT1_2, 6);
    expect(moveVectorOf({ forward: 1, strafe: 0, sneak: true }).z).toBeCloseTo(0.3, 6);
  });
});

describe('a face the body only touches: the box across is float32 (decision 0003 "Addendum: a face the body only touches")', () => {
  const f32 = Math.fround;
  // a live drop beside a pillar of placed blocks at x 9571 (y 63..80, the ground top at 62): the server held the feet at
  // x 9572.2998046875, the float32 nearest 9572.3 (the float32 step there is 1/1024); the box reaches 0.0002 into the
  // pillar in doubles and only touches it in float32
  const PILLAR = withBoxes(flatWorld(62, 50), [{ from: { x: 9571, y: 63, z: -610 }, to: { x: 9571, y: 80, z: -610 }, solid: true }]);
  const X = 9572.2998046875;
  const Z = f32(-609.499);
  const grounds = (states: BodyState[]) => [...new Set(states.filter((s) => s.onGround).map((s) => s.pos.y))];

  it("the box's edges across are the feet -/+ 0.3 in float32; its height is not rounded", () => {
    expect(X).toBe(f32(9572.3));
    expect(X - 0.3).toBeLessThan(9572);
    const b = playerBox({ x: X, y: 79, z: Z });
    expect(b[0]).toBe(9572);
    expect(b[3]).toBe(f32(X + f32(0.3)));
    expect(b[2]).toBe(f32(Z - f32(0.3)));
    expect(b[5]).toBe(f32(Z + f32(0.3)));
    expect(b[1]).toBe(79);
    expect(b[4]).toBe(79 + 1.8);
  });

  it('the live drop: a fall from y 79 beside the pillar goes past its cell tops to the ground', () => {
    for (const y of [79, 79.5, 75.25]) {
      const { states } = run(PILLAR, initialBody({ x: X, y, z: Z }, false), repeat(40, cmd({})));
      // (the box in doubles stood on the pillar's cell under the feet: 79, 79 and 75)
      expect(grounds(states), `from ${y}`).toEqual([63]);
      expect(states.at(-1)!.pos.x).toBe(X);
    }
  });

  it('a fall with the key held into the pillar: the move stops at its face, the feet round to 9572.2998 and the fall goes on', () => {
    const { states } = run(PILLAR, initialBody({ x: f32(9572.5), y: 79.5, z: Z }, false), repeat(40, cmd({ forward: 1, yaw: 90 })));
    expect(states.some((s) => s.pos.x === X && s.collidedHorizontally)).toBe(true);
    expect(grounds(states)).toEqual([63]);
    expect(states.at(-1)!.pos.x).toBe(X);
  });

  it('a jump beside the pillar rises its whole height (a pillar climbed beside another)', () => {
    const { states } = run(PILLAR, initialBody({ x: X, y: 63, z: Z }, true), repeat(14, cmd({ jump: true })));
    // (the box in doubles hit the bottom of the pillar's cell over its head: a rise of 0.2)
    expect(Math.max(...states.map((s) => s.pos.y))).toBeCloseTo(63 + 1.2522, 3);
    expect(states.every((s) => s.pos.x === X)).toBe(true);
  });

  it('a walk along a wall the box only touches goes on along it', () => {
    const wall = withBoxes(flatWorld(62, 50), [{ from: { x: 9571, y: 63, z: -620 }, to: { x: 9571, y: 65, z: -600 }, solid: true }]);
    const { states } = run(wall, initialBody({ x: X, y: 63, z: -609.5 }, true), repeat(25, cmd({ forward: 1 })));
    // (the box in doubles stopped at the wall's next cell, 0.2 on)
    expect(states.at(-1)!.pos.z).toBeGreaterThan(-605);
    expect(states.at(-1)!.pos.x).toBe(X);
    expect(states.every((s) => !s.collidedHorizontally)).toBe(true);
  });

  it('a box one float32 step or more into a block across the move is stopped at its face: no slip past a corner', () => {
    // x 9600: a step of 1/1024; 4 steps (0.0039) is still under the move axis' tolerance there (2^-21 x 9601 = 0.0046)
    const block = withBoxes(flatWorld(62, 50), [{ from: { x: 9601, y: 63, z: -606 }, to: { x: 9601, y: 64, z: -606 }, solid: true }]);
    const touching = f32(9601 - 0.3);
    for (const k of [1, 2, 3, 4]) {
      const x = f32(touching + k / 1024);
      const { states } = run(block, initialBody({ x, y: 63, z: -607.5 }, true), repeat(25, cmd({ forward: 1 })));
      expect(states.at(-1)!.pos.z, `${k} steps in`).toBeCloseTo(-606.3, 4);
      expect(states.at(-1)!.pos.x).toBe(x);
    }
    // touching (its box 0.0002 into the block in doubles) it walks on past the block
    const { states } = run(block, initialBody({ x: touching, y: 63, z: -607.5 }, true), repeat(25, cmd({ forward: 1 })));
    expect(states.at(-1)!.pos.z).toBeGreaterThan(-604);
  });

  it("a sneaking body stops at a pillar top's edge where BDS stopped it, near the origin and at x 9600 (four ways and a diagonal)", () => {
    // the server's end positions (BDS 1.26.60, test/e2e/move-face.test.ts `sneak`): a 1 x 1 pillar 3 high, the feet on its
    // top at the middle, 10 ticks still, 40 ticks sneaking forward, 5 sneaking still
    const cases: { at: [number, number]; yaw: number; end: [number, number] }[] = [
      { at: [76, 82], yaw: -90, end: [77.264007568359375, 82.5] },
      { at: [80, 82], yaw: 90, end: [79.735992431640625, 82.5] },
      { at: [84, 82], yaw: 0, end: [84.5, 83.264007568359375] },
      { at: [88, 82], yaw: 180, end: [88.5, 81.735992431640625] },
      { at: [92, 82], yaw: -45, end: [93.26917266845703125, 83.26917266845703125] },
      { at: [9568, -578], yaw: -90, end: [9569.263671875, -577.5] },
      { at: [9572, -578], yaw: 90, end: [9571.736328125, -577.5] },
      { at: [9576, -578], yaw: 0, end: [9576.5, -576.73590087890625] },
      { at: [9580, -578], yaw: 180, end: [9580.5, -578.26409912109375] },
      { at: [9584, -578], yaw: -45, end: [9585.271484375, -576.73089599609375] },
    ];
    for (const c of cases) {
      const [x, z] = c.at;
      const top = withBoxes(flat, [{ from: { x, y: -60, z }, to: { x, y: -58, z }, solid: true }]);
      const { states } = run(top, grounded({ x: x + 0.5, y: -57, z: z + 0.5 }), [
        ...repeat(10, cmd({ yaw: c.yaw })),
        ...repeat(40, cmd({ yaw: c.yaw, forward: 1, sneak: true })),
        ...repeat(5, cmd({ yaw: c.yaw, sneak: true })),
      ]);
      const end = states.at(-1)!;
      expect([end.pos.x, end.pos.y, end.pos.z], `${x} ${z} yaw ${c.yaw}`).toEqual([c.end[0], -57, c.end[1]]);
    }
  });
});
