// The bot's own effects (skills/input/effects.ts) and the movement model with them (physics.ts EFFECTS), against
// what BDS 1.26.60.6 sent and simulated (bds-hard, test/e2e/fall-effects.test.ts; docs/movement.md "Effects").
import { describe, expect, it } from 'vitest';
import { EFFECT, EffectTracker, sameMoveEffects, walkFactor, type MobEffectPacket, type MoveEffects } from '../../../src/skills/input/effects.ts';
import { airVertical, EFFECTS, glideGravity, jumpVelocityOf, stepBody, walkSpeedOf } from '../../../src/skills/input/physics.ts';
import { flatWorld } from '../../../src/skills/input/world.ts';
import { initialBody, type BlockQuery, type BodyState, type MoveCommand } from '../../../src/skills/input/types.ts';

/** mob_effect packets for the bot as the server sent them (runtime id 1, the e2e's ticks). */
const CAPTURED: Record<string, MobEffectPacket[]> = {
  // a 2 s Slow Falling given on the ground, ended by the server in the air
  expiry: [
    { runtime_entity_id: 1n, event_id: 'add', effect_id: 27, amplifier: 0, duration: 40, tick: 615n },
    { runtime_entity_id: 1n, event_id: 'remove', effect_id: 27, amplifier: 0, duration: 0, tick: 655n },
  ],
  // Levitation III for 2 s
  levitate3: [
    { runtime_entity_id: 1n, event_id: 'add', effect_id: 24, amplifier: 2, duration: 40, tick: 993n },
    { runtime_entity_id: 1n, event_id: 'remove', effect_id: 24, amplifier: 2, duration: 0, tick: 1033n },
  ],
  // Resistance V from the console before the bot's first input after it: tick 0
  resistance: [{ runtime_entity_id: 1n, event_id: 'add', effect_id: 11, amplifier: 4, duration: 600, tick: 0n }],
};

describe('EffectTracker (captured mob_effect packets)', () => {
  it('an effect moves the inputs after the packet tick through tick + duration; the remove comes at that tick', () => {
    const fx = new EffectTracker();
    const [add, remove] = CAPTURED.expiry!;
    expect(fx.apply(add!, 600n)).toBe(615n);
    expect(fx.moveAt(615n)).toBeUndefined();
    expect(fx.moveAt(616n)).toEqual({ slowFalling: 0 });
    expect(fx.moveAt(655n)).toEqual({ slowFalling: 0 });
    expect(fx.moveAt(656n)).toBeUndefined(); // the duration ends it before the remove arrives
    expect(fx.ticksLeft(EFFECT.slowFalling, 650n)).toBe(6);
    expect(fx.apply(remove!, 656n)).toBe(655n);
    expect(fx.moveAt(655n)).toEqual({ slowFalling: 0 }); // the remove at the end changes nothing
    expect(fx.moveAt(656n)).toBeUndefined();
  });

  it('a remove before the end ends it at its tick; the level is the amplifier', () => {
    const fx = new EffectTracker();
    const [add] = CAPTURED.levitate3!;
    fx.apply(add!, 990n);
    expect(fx.moveAt(1000n)).toEqual({ levitation: 2 });
    fx.apply({ ...CAPTURED.levitate3![1]!, tick: 1010n }, 1012n);
    expect(fx.moveAt(1010n)).toEqual({ levitation: 2 });
    expect(fx.moveAt(1011n)).toBeUndefined();
    expect(fx.get(EFFECT.levitation, 1011n)).toBeUndefined();
  });

  it('tick 0 follows the last input; other effects are tracked but move nothing', () => {
    const fx = new EffectTracker();
    expect(fx.apply(CAPTURED.resistance![0]!, 77n)).toBe(77n);
    expect(fx.activeAt(78n).map((s) => [s.id, s.amplifier, s.from, s.until])).toEqual([[11, 4, 78n, 677n]]);
    expect(fx.moveAt(78n)).toBeUndefined();
  });

  it('an update replaces the level from its tick on; clear and prune', () => {
    const fx = new EffectTracker();
    fx.apply({ runtime_entity_id: 1n, event_id: 'add', effect_id: 8, amplifier: 0, duration: 1200, tick: 100n }, 100n);
    fx.apply({ runtime_entity_id: 1n, event_id: 2, effect_id: 8, amplifier: 1, duration: 1200, tick: 120n }, 121n);
    expect(fx.moveAt(120n)).toEqual({ jumpBoost: 0 });
    expect(fx.moveAt(121n)).toEqual({ jumpBoost: 1 });
    fx.prune(200n);
    expect(fx.moveAt(120n)).toBeUndefined(); // the first span ended at 120: gone
    expect(fx.moveAt(300n)).toEqual({ jumpBoost: 1 });
    fx.clear();
    expect(fx.moveAt(300n)).toBeUndefined();
  });

  it('several effects at once; sameMoveEffects', () => {
    const fx = new EffectTracker();
    fx.apply({ runtime_entity_id: 1n, event_id: 'add', effect_id: 1, amplifier: 1, duration: 100, tick: 10n }, 10n);
    fx.apply({ runtime_entity_id: 1n, event_id: 'add', effect_id: 27, amplifier: 0, duration: 100, tick: 10n }, 10n);
    const m = fx.moveAt(11n);
    expect(m).toEqual({ speed: 1, slowFalling: 0 });
    expect(sameMoveEffects(m, { slowFalling: 0, speed: 1 })).toBe(true);
    expect(sameMoveEffects(m, { slowFalling: 0 })).toBe(false);
    expect(sameMoveEffects(undefined, undefined)).toBe(true);
  });
});

describe('movement effects: the numbers the server showed', () => {
  it('walking speed: the movement attribute (Speed II 0.14, Slowness II 0.07, Speed II sprinting 0.182)', () => {
    expect(walkSpeedOf(false, { speed: 1 })).toBeCloseTo(0.14, 6);
    expect(walkSpeedOf(false, { slowness: 1 })).toBeCloseTo(0.07, 6);
    expect(walkSpeedOf(true, { speed: 1 })).toBeCloseTo(0.182, 6);
    expect(walkSpeedOf(true)).toBe(Math.fround(0.1 * 1.3));
    expect(walkFactor({ slowness: 6 })).toBe(0); // never below 0
  });

  it('jump boost: 0.52 (I), 0.62 (II); slow falling and levitation in the air', () => {
    expect(jumpVelocityOf({ jumpBoost: 0 })).toBeCloseTo(0.52, 6);
    expect(jumpVelocityOf({ jumpBoost: 1 })).toBeCloseTo(0.62, 6);
    expect(jumpVelocityOf()).toBe(Math.fround(0.42));
    expect(airVertical(0, { slowFalling: 0 })).toBeCloseTo(-0.0784, 6); // at rest: the plain gravity
    expect(airVertical(-0.0784, { slowFalling: 0 })).toBeCloseTo(-0.086632, 6);
    expect(airVertical(0, { levitation: 0 })).toBeCloseTo(0.0098, 6);
    expect(glideGravity(-0.1, { slowFalling: 0 })).toBe(EFFECTS.slowFallGravity);
    expect(glideGravity(0.1, { slowFalling: 0 })).toBe(0.08);
  });
});

/** The world of the e2e: the flat world's floor (feet at -60) and air above it. */
const WORLD: BlockQuery = flatWorld();

/**
 * Steps the model from `body` with `cmd` (the jump key only on the first tick) and checks each server sample [y, vy]
 * (vy: that tick's move, the Script API's velocity) against the model's tick that ends at the same height.
 */
function followCurve(body: BodyState, cmd: MoveCommand, samples: readonly (readonly [number, number])[], ticks: number): number {
  const ys: number[] = [body.pos.y];
  const moves: number[] = [0];
  let b = body;
  for (let t = 0; t < ticks; t++) {
    b = stepBody(b, t === 0 ? cmd : { ...cmd, jump: false }, WORLD).state;
    ys.push(b.pos.y);
    moves.push(b.pos.y - ys[ys.length - 2]!);
  }
  let worst = 0;
  let from = 0;
  for (const [y, vy] of samples) {
    let best = Infinity;
    let at = from;
    for (let k = from; k < ys.length; k++) {
      const e = Math.abs(ys[k]! - y) + Math.abs(moves[k]! - vy);
      if (e < best) {
        best = e;
        at = k;
      }
    }
    from = at;
    worst = Math.max(worst, best);
  }
  return worst;
}

const idle = (effects?: MoveEffects): MoveCommand => ({ forward: 0, strafe: 0, yaw: 0, pitch: 0, jump: false, sneak: false, sprint: false, ...(effects ? { effects } : {}) });

// The server's own per-tick curve (truth:glidelog, the base run: the bot's prediction was off, so these are the
// server's numbers, not ours taken back): feet y and that tick's move, from a teleport 60 up (feet y 0).
const SLOW_CURVE: readonly (readonly [number, number])[] = [
  [-0.0784, -0.0784], [-0.165032, -0.086632], [-0.259731, -0.094699], [-0.362337, -0.102605], [-0.47269, -0.110353], [-0.590636, -0.117946],
  [-0.716023, -0.125387], [-0.848703, -0.13268], [-0.988529, -0.139826], [-1.135358, -0.146829], [-1.289051, -0.153693], [-1.44947, -0.160419],
  [-1.616481, -0.167011], [-1.789951, -0.17347], [-1.969752, -0.179801], [-2.155757, -0.186005], [-2.347842, -0.192085], [-2.545886, -0.198043],
  [-2.749768, -0.203882], [-2.959373, -0.209605], [-3.174586, -0.215213], [-3.395294, -0.220708], [-3.621388, -0.226094], [-3.85276, -0.231372],
  [-4.089305, -0.236545], [-4.330919, -0.241614], [-4.577501, -0.246582], [-4.828951, -0.25145], [-5.085173, -0.256221], [-5.346069, -0.260897],
  [-5.611548, -0.265479], [-5.881517, -0.269969], [-6.155887, -0.27437], [-6.434569, -0.278682], [-6.717478, -0.282909], [-7.004529, -0.287051],
  [-7.295638, -0.29111], [-7.590725, -0.295087], [-7.889711, -0.298985], [-8.192516, -0.302805],
];
const PLAIN_CURVE: readonly (readonly [number, number])[] = [
  [-0.0784, -0.0784], [-0.233632, -0.155232], [-0.464159, -0.230527], [-0.768476, -0.304317], [-1.145107, -0.37663], [-1.592605, -0.447498],
  [-2.109552, -0.516948], [-2.694561, -0.585009], [-3.34627, -0.651709], [-4.063345, -0.717075], [-4.844478, -0.781133], [-5.688389, -0.843911],
  [-6.593821, -0.905432], [-7.559544, -0.965723], [-8.584352, -1.024809], [-10.806526, -1.139461], [-12.001596, -1.19507], [-13.251163, -1.249567],
  [-14.554138, -1.302975], [-15.909454, -1.355316], [-17.316067, -1.406612], [-18.772947, -1.456881], [-20.279089, -1.506142],
];
// Levitation I from the ground (feet -60), from its 6th tick
const LEVITATE_CURVE: readonly (readonly [number, number])[] = [
  [-59.654274, 0.042252], [-59.611351, 0.042923], [-59.567898, 0.043453], [-59.524033, 0.043865], [-59.479839, 0.044193], [-59.435394, 0.044445],
  [-59.390747, 0.044647], [-59.345943, 0.044804], [-59.301018, 0.044926], [-59.255997, 0.045021], [-59.210899, 0.045097], [-59.165745, 0.045155],
  [-59.120544, 0.0452], [-59.075306, 0.045238], [-59.030041, 0.045265], [-58.984753, 0.045288], [-58.939445, 0.045307], [-58.894123, 0.045322],
];
// a jump in place from the ground with Jump Boost II, and with Slow Falling (the rise keeps the plain gravity)
const BOOST2_CURVE: readonly (readonly [number, number])[] = [
  [-59.380001, 0.619999], [-58.8508, 0.529202], [-58.410583, 0.440216], [-58.057571, 0.353012], [-57.79002, 0.267551], [-57.60622, 0.1838],
  [-57.504498, 0.101723], [-57.483208, 0.02129], [-57.540745, -0.057537], [-57.675529, -0.134785], [-57.886021, -0.210491], [-58.1707, -0.284679],
  [-58.528088, -0.357388], [-58.956726, -0.428638], [-59.455193, -0.498466],
];
const JUMP_SLOW_CURVE: readonly (readonly [number, number])[] = [
  [-59.580002, 0.419998], [-59.246803, 0.333199], [-58.998669, 0.248135], [-58.833897, 0.164772], [-58.75082, 0.083076], [-58.747803, 0.003017],
  [-58.823246, -0.075443], [-58.906982, -0.083736], [-58.998844, -0.091862], [-59.098667, -0.099823],
];

describe('the fall curve against the server curve (BDS 1.26.60.6)', () => {
  it('Slow Falling from a teleport: every tick within 1e-5 of the server; the plain model is 1.6 blocks off by tick 40', () => {
    expect(followCurve(initialBody({ x: 0.5, y: 0, z: 0.5 }), idle({ slowFalling: 0 }), SLOW_CURVE, 60)).toBeLessThan(1e-5);
    expect(followCurve(initialBody({ x: 0.5, y: 0, z: 0.5 }), idle(), SLOW_CURVE, 60)).toBeGreaterThan(1);
  });

  it('a plain fall from a teleport: the model without effects', () => {
    expect(followCurve(initialBody({ x: 0.5, y: 0, z: 0.5 }), idle(), PLAIN_CURVE, 30)).toBeLessThan(1e-5);
    expect(followCurve(initialBody({ x: 0.5, y: 0, z: 0.5 }), idle({ slowFalling: 0 }), PLAIN_CURVE, 30)).toBeGreaterThan(1);
  });

  it('Levitation I, Jump Boost II, and a jump with Slow Falling', () => {
    expect(followCurve(initialBody({ x: 0.5, y: -60, z: 0.5 }, true), idle({ levitation: 0 }), LEVITATE_CURVE, 40)).toBeLessThan(1e-5);
    expect(followCurve(initialBody({ x: 0.5, y: -60, z: 0.5 }, true), { ...idle({ jumpBoost: 1 }), jump: true }, BOOST2_CURVE, 20)).toBeLessThan(1e-5);
    expect(followCurve(initialBody({ x: 0.5, y: -60, z: 0.5 }, true), { ...idle({ slowFalling: 0 }), jump: true }, JUMP_SLOW_CURVE, 15)).toBeLessThan(1e-5);
    expect(followCurve(initialBody({ x: 0.5, y: -60, z: 0.5 }, true), { ...idle(), jump: true }, BOOST2_CURVE, 20)).toBeGreaterThan(0.1);
  });

  it("the Realm's corrections during a Slow Falling fall (every 6 ticks): the model keeps to them", () => {
    // feet y (relative to the first) and the delta (the velocity after the tick) of 5 corrections 6 inputs apart
    const realm: [number, number][] = [
      [0, -0.1254],
      [-0.8589, -0.167],
      [-1.9554, -0.2039],
      [-3.2623, -0.2366],
      [-4.7557, -0.2655],
    ];
    let b: BodyState = { ...initialBody({ x: 0.5, y: 100, z: 0.5 }), vel: { x: 0, y: realm[0]![1], z: 0 } };
    for (let i = 1; i < realm.length; i++) {
      for (let k = 0; k < 6; k++) b = stepBody(b, idle({ slowFalling: 0 }), { solidAt: () => false }).state;
      expect(b.pos.y - 100).toBeCloseTo(realm[i]![0], 3);
      expect(b.vel.y).toBeCloseTo(realm[i]![1], 4);
    }
  });
});
