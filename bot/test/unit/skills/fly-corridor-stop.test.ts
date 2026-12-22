// A window under a roof that is stopped, or runs out of time, in the air: the driver brakes, sinks to the floor and keeps the body
// until it is down. The whole of flyStretch, flown on stepBody in a closed hall with a wall ahead.
import { describe, expect, it } from 'vitest';
import type { FlightLoop } from '../../../src/skills/fly/controller.ts';
import { flyStretch, type StretchReport } from '../../../src/skills/fly/corridor/drive.ts';
import { gridOf } from '../../../src/skills/fly/route/grid.ts';
import { stepBody, wallImpactDamage } from '../../../src/skills/input/physics.ts';
import { IDLE_COMMAND, initialBody, type BodyState, type MoveCommand } from '../../../src/skills/input/types.ts';

const FLOOR = 60;
const WALL = 40;
const hall = { solidAt: (x: number, y: number, z: number): boolean => x < 0 || x >= WALL || Math.abs(z) > 6 || y < FLOOR || y > FLOOR + 14 };

/** A body gliding at the wall, no plan found yet: `act` at the tick it is to happen, then ticks until `ticks`. */
async function glide(o: { stopAt?: number; maxTicks?: number; ticks?: number }) {
  let body: BodyState = { ...initialBody({ x: 5.5, y: FLOOR + 9, z: 0.5 }, false), vel: { x: 1.2, y: 0, z: 0 }, gliding: true };
  let cmd: MoveCommand = { ...IDLE_COMMAND, yaw: -90, pitch: 0, glide: true };
  let step: ((tick: bigint, s: never) => void) | undefined;
  const loop = {
    get state() {
      return { ...body, inWater: false, boostTicks: 0 };
    },
    world: hall,
    get command() {
      return cmd;
    },
    setCommand: (c: Partial<MoveCommand>) => void (cmd = { ...cmd, ...c }),
    onBeforeStep: (fn: typeof step) => {
      step = fn;
      return () => void (step = undefined);
    },
    onEvent: () => () => undefined,
    boost: () => undefined,
    endBoost: () => undefined,
    waitTicks: () => Promise.resolve(),
  } as unknown as FlightLoop;
  const none = { onAdd: () => () => undefined, onRemove: () => () => undefined };
  const flight = flyStretch(
    { loop, queue: () => undefined, inventory: { slots: [], selected: 0, rawItem: () => undefined }, hotbar: { select: () => false, rawItem: () => undefined }, entities: none, grid: gridOf(hall), plan: () => new Promise(() => undefined) },
    { goals: [{ kind: 'landing', cell: { x: 35, z: 0 }, top: FLOOR }], margin: 0.3, ...(o.maxTicks ? { maxTicks: o.maxTicks } : {}) },
  );
  let report: StretchReport | undefined;
  void flight.done.then((r) => (report = r));
  let damage = 0;
  let letGo: { y: number; onGround: boolean } | undefined;
  for (let t = 1; t <= (o.ticks ?? 400) && !letGo; t++) {
    if (t === o.stopAt) flight.stop();
    step?.(BigInt(t), loop.state as never);
    await Promise.resolve();
    if (!step) letGo = { y: body.pos.y, onGround: body.onGround };
    const before = body;
    body = stepBody(body, cmd, hall).state;
    if (body.collidedHorizontally) damage += wallImpactDamage(Math.hypot(before.vel.x, before.vel.z), Math.hypot(body.vel.x, body.vel.z));
  }
  return { report, letGo, damage, x: body.pos.x };
}

describe('a window that ends in the air', () => {
  it('stopped, it sinks to the floor before the wall and is let go standing', async () => {
    const r = await glide({ stopAt: 5 });
    expect(r.letGo).toEqual({ y: FLOOR, onGround: true });
    expect(r.report?.end).toBe('stopped');
    expect(r.report?.bailed).toBe(true);
    expect(r.damage).toBe(0);
    expect(r.x).toBeLessThan(WALL - 5);
  });

  it('out of time, it comes down the same way', async () => {
    const r = await glide({ maxTicks: 5 });
    expect(r.letGo).toEqual({ y: FLOOR, onGround: true });
    expect(r.report?.end).toBe('timeout');
    expect(r.damage).toBe(0);
  });
});
