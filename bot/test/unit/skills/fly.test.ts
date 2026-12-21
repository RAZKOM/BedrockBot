// Elytra flight on the physics engine and on fakes (docs/flight.md):
// the planning geometry, the approach planner and the brain flying whole trips offline through
// stepBody (the same engine the input loop runs), the kit rules (keeper, !drop, stash, unloader,
// armour) and the owner's supply lines.
import { describe, expect, it } from 'vitest';
import { keepOnDropItems } from '../../../src/chat/commands-survival.ts';
import { flyEndLine, registerFlyCommands } from '../../../src/chat/commands-fly.ts';
import { inScope, newScope } from '../../../src/core/scope.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import { silentLogger } from '../../../src/log.ts';
import type { Goal, SkillResult } from '../../../src/skills/types.ts';
import { parseBlockArgs, type CommandDeps } from '../../../src/tasks/process/deps.ts';
import { FlightBrain, climbMomentum } from '../../../src/skills/fly/brain.ts';
import { tripCover } from '../../../src/skills/fly/wear.ts';
import { skyQuery } from '../../../src/skills/fly/controller.ts';
import { elytraWornLimit, fireworksLowLine, flightKitSlots, isFireworksBox, isFlightKitItem, keptKitLine, kitLine, kitReady, readKit, SupplyWatch } from '../../../src/skills/fly/kit.ts';
import {
  ApproachPlanner,
  approachHopeless,
  approachYaw,
  circleYaw,
  columnsAlong,
  cruiseHeight,
  estimateRockets,
  glideLine,
  glideMargin,
  pathAhead,
  profilePitch,
  PROFILE_START,
  rocketPitchFor,
  simulateProfile,
  spiralFit,
  takeoffSky,
  touchdownCost,
  turnTowards,
  walkMinutes,
  yawDiff,
  yawTo,
  type FlightBody,
  type LandingTarget,
} from '../../../src/skills/fly/plan.ts';
import { glideVelocity } from '../../../src/skills/input/index.ts';
import { flyTrip } from './fly-trip.ts';
import { neverDrop } from '../../../src/skills/survival/keeper.ts';
import { planArmour } from '../../../src/skills/survival/armour.ts';
import { planUnload } from '../../../src/skills/home/unloader.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { FLIGHT_PRIORITY, FlyProcess } from '../../../src/tasks/process/fly.ts';
import { PRIORITY } from '../../../src/tasks/process/manager.ts';
import { homeTooFarLine } from '../../../src/tasks/pve.ts';

const FEET = -60;
const item = (name: string, count = 1, damage?: number): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...(damage !== undefined ? { damage } : {}) });
/** A shulker box wire item with NBT Items. */
const boxRaw = (items: { name: string; count: number }[]) => ({ extra: { nbt: { nbt: { value: { Items: { value: { value: items.map((i) => ({ Name: { value: `minecraft:${i.name}` }, Count: { value: i.count } })) } } } } } } });

describe('fly: geometry', () => {
  it('yawTo / yawDiff / turnTowards follow the Bedrock yaw convention and turn by at most the step', () => {
    expect(yawTo({ x: 0, z: 0 }, { x: 0, z: 10 })).toBeCloseTo(0, 6);
    expect(yawTo({ x: 0, z: 0 }, { x: -10, z: 0 })).toBeCloseTo(90, 6);
    expect(yawDiff(170, -170)).toBe(20);
    expect(yawDiff(-170, 170)).toBe(-20);
    expect(turnTowards(0, 40)).toBe(15);
    expect(turnTowards(0, 10)).toBe(10);
    expect(approachYaw(0, { x: 0, z: 0 }, { x: 0.5, z: 0.5 })).toBe(0); // frozen within YAW_FREEZE
  });

  it('columnsAlong covers both ends and every column of a straight line', () => {
    const cols = columnsAlong({ x: 0.5, z: 0.5 }, { x: 10.5, z: 3.5 });
    expect(cols[0]).toEqual({ x: 0, z: 0 });
    expect(cols.at(-1)).toEqual({ x: 10, z: 3 });
    expect(cols.length).toBeGreaterThanOrEqual(11);
  });

  it('cruiseHeight clears every known column by the clearance, treats unknown columns as the highest known plus 24 (Track BL: unknown is not air), and never flies higher than the glide down needs', () => {
    const t: LandingTarget = { x: 150.5, z: 0.5, top: -20, half: 1 };
    const flat = cruiseHeight({ x: 0.5, y: FEET, z: 0.5 }, t, () => -61);
    expect(flat.y).toBeGreaterThanOrEqual(t.top + 12);
    expect(flat.y).toBeLessThan(t.top + 25);
    const hill = cruiseHeight({ x: 0.5, y: FEET, z: 0.5 }, t, (x) => (x > 60 && x < 70 ? 10 : -61), { clearance: 12 });
    expect(hill.y).toBe(10 + 1 + 12);
    expect(hill.highest).toBe(10);
    const unknown = cruiseHeight({ x: 0.5, y: FEET, z: 0.5 }, t, (x) => (x > 60 && x < 70 ? 10 : undefined));
    expect(unknown.unknown).toBeGreaterThan(100);
    expect(unknown.y).toBe(hill.y + 24);

  });

  it('estimateRockets (Track AU2: the climb, then a top-up per 310 blocks of glide the climb does not cover) and walkMinutes: a 420-block walk is about 1 minute', () => {
    expect(estimateRockets(300, 36)).toBe(2); // 36 up: 2 rockets, the glide covers (36 - 10) x 10 + 45 + 56 = 361 blocks
    expect(estimateRockets(1200, 120)).toBe(7 + 0); // 120 up covers 1100 + 150 + 56
    expect(estimateRockets(1490, 120)).toBe(7 + 1);
    expect(estimateRockets(100, 0)).toBe(1);
    expect(Math.round(walkMinutes(420))).toBe(1);
    expect(climbMomentum(1.06)).toBeCloseTo(14.0, 1);
    expect(climbMomentum(-0.2)).toBe(0);
  });

  it('Track AU2, the energy model: cruiseHeight climbs to what the glide needs (capped by flyMaxClimb), the margin grows with the distance, the glide line and the rocket pitch table', () => {
    const ground: LandingTarget = { x: 0.5, z: 1200.5, top: FEET, half: 1 };
    const long = cruiseHeight({ x: 0.5, y: FEET, z: 0.5 }, ground, () => FEET - 1);
    expect(long.needed).toBeGreaterThan(FEET + 120);
    expect(long.y).toBe(FEET + 120); // the cap
    expect(cruiseHeight({ x: 0.5, y: FEET, z: 0.5 }, ground, () => FEET - 1, { maxClimb: 200 }).y).toBeCloseTo(long.needed, 6);
    const short = cruiseHeight({ x: 0.5, y: FEET, z: 0.5 }, { ...ground, z: 300.5 }, () => FEET - 1);
    expect(short.y).toBeGreaterThan(FEET + 30);
    expect(short.y).toBeLessThan(FEET + 42); // about 36 up: 2 rockets
    expect(glideMargin(15, 100)).toBe(0);
    expect(glideMargin(15, 300)).toBe(5);
    expect(glideMargin(15, 1000)).toBe(15);
    expect(glideLine(ground, 56)).toBe(FEET + 10);
    expect(glideLine(ground, 1056)).toBe(FEET + 110);
    expect(rocketPitchFor(31)).toBe(-38);
    expect(rocketPitchFor(14)).toBe(-20);
    expect(rocketPitchFor(3)).toBe(-10);
    expect(rocketPitchFor(19)).toBe(-25);
  });

  it('Track AU2, takeoffSky: a roof over the start refuses with the owner line, a tree in the run picks another heading, open sky keeps the bearing; unknown cells count as a roof', () => {
    const from = { x: 0.5, y: FEET, z: 0.5 };
    const target = { x: 0.5, z: 300.5 };
    const open = takeoffSky(from, target, FEET + 40, 12, () => false);
    expect(open).toEqual({ ok: true, yaw: 0 });
    const roof = takeoffSky(from, target, FEET + 40, 12, (_x, y) => y === FEET + 4);
    expect(roof.ok).toBe(false);
    if (!roof.ok) expect(roof.line).toBe(`fly: no open sky here (roof at y ${FEET + 4}, 4 blocks up); walk outside first`);
    const unknown = takeoffSky(from, target, FEET + 40, 12, (_x, y) => (y > FEET + 20 ? undefined : false));
    expect(unknown.ok).toBe(false);
    // a tree 3 wide, 8 high, 10 blocks ahead on the bearing: the start is clear, the run turns 30 degrees
    const tree = takeoffSky(from, target, FEET + 40, 12, (x, y, z) => Math.abs(x) <= 1 && z >= 9 && z <= 11 && y <= FEET + 7);
    expect(tree.ok).toBe(true);
    if (tree.ok) expect(Math.abs(tree.yaw)).toBe(30);
    // the climb cone (review item 7): a one-block bump 10 out and a trunk beside the start allow the takeoff on the bearing; a roof 3 above still refuses
    const bump = takeoffSky(from, target, FEET + 40, 12, (x, y, z) => x === 0 && z === 10 && y <= FEET);
    expect(bump).toEqual({ ok: true, yaw: 0 });
    const trunk = takeoffSky(from, target, FEET + 40, 12, (x, y, z) => x === 1 && z === 0 && y <= FEET + 1);
    expect(trunk).toEqual({ ok: true, yaw: 0 });
    const low = takeoffSky(from, target, FEET + 40, 12, (_x, y) => y === FEET + 3);
    expect(low.ok).toBe(false);
    // a wall right across the run on every heading: refused, with the distance ahead
    const walled = takeoffSky(from, target, FEET + 40, 12, (x, y, z) => Math.max(Math.abs(x), Math.abs(z)) === 6 && y <= FEET + 30);
    expect(walled.ok).toBe(false);
    if (!walled.ok) expect(walled.line).toMatch(/^fly: no open sky here \(roof at y -59, 1 block up, \d ahead\); walk outside first$/);
  });

  it('Track AU2, pathAhead, spiralFit and circleYaw: a solid within 20 ticks of the glide is seen, a circle fits only where every column within radius + 4 is lower, the yaw follows the circle', () => {
    const body: FlightBody = { pos: { x: 0.5, y: 0, z: 0.5 }, vel: { x: 0, y: -0.15, z: 1.3 }, onGround: false, gliding: true, boostTicks: 0 };
    expect(pathAhead(body, 0, 0, 20, () => false)).toBeUndefined();
    const wall = pathAhead(body, 0, 0, 20, (_x, y, z) => z === 12 && y >= -5 && y <= 5);
    expect(wall).toBeGreaterThan(5);
    expect(wall).toBeLessThan(12);
    expect(pathAhead(body, 90, 0, 20, (_x, y, z) => z === 12 && y >= -5 && y <= 5)).toBeUndefined(); // turned away
    const flat = spiralFit({ x: 0.5, z: 0.5 }, 20, () => 0);
    expect(flat).toEqual({ centre: { x: 0.5, z: 0.5 }, radius: 24 });
    // walls 10 out on three sides, 20 high: nothing fits (6 + 4 reaches them)
    const walls = spiralFit({ x: 0.5, z: 0.5 }, 20, (x, z) => (Math.abs(x) === 10 && Math.abs(z) <= 10) || (z === 10 && Math.abs(x) <= 10) ? 30 : 0);
    expect(walls).toBeUndefined();
    // a wall 19 out: a radius of 14 fits
    expect(spiralFit({ x: 0.5, z: 0.5 }, 20, (x) => (x === 19 ? 30 : 0))?.radius).toBe(14);
    expect(spiralFit({ x: 0.5, z: 0.5 }, 20, (x) => (x === 19 ? undefined : 0))).toBeDefined(); // unknown counts as high
    expect(spiralFit({ x: 0.5, z: 0.5 }, 20, (x) => (x === 19 ? undefined : 0))?.radius).toBe(14);
    // on the circle heading along it the yaw barely changes; well outside it turns towards the circle
    const on = circleYaw(0, { x: 24.5, z: 0.5 }, { x: 0.5, z: 0.5 }, 24, 1); // at +x of the centre, dir +1 moves towards +z = yaw 0
    expect(Math.abs(yawDiff(on, 0))).toBeLessThanOrEqual(30);
    const far = circleYaw(0, { x: 60.5, z: 0.5 }, { x: 0.5, z: 0.5 }, 24, 1);
    expect(far).toBe(15); // turning towards the circle at -x (about yaw 84), 15 degrees a tick
  });
});

describe('fly: the approach planner (glide formula)', () => {
  const target: LandingTarget = { x: 0.5, z: 150.5, top: -20, half: 1 };
  const body = (y: number, z: number, h: number, vy = -0.15): FlightBody => ({ pos: { x: 0.5, y, z }, vel: { x: 0, y: vy, z: h }, onGround: false, gliding: true, boostTicks: 0 });

  it('the glide formula: level flight sinks about 0.15 blocks a tick; a hard flare from 1.2 blocks/tick climbs several blocks and bleeds the speed to about 0.3', () => {
    let v = { x: 0, y: -0.15, z: 1.2 };
    let dy = 0;
    for (let i = 0; i < 60; i++) {
      v = glideVelocity(v, 0, 0, false);
      dy += v.y;
    }
    expect(dy / 60).toBeGreaterThan(-0.17);
    expect(dy / 60).toBeLessThan(-0.13);
    v = { x: 0, y: -0.15, z: 1.2 };
    dy = 0;
    let rose = false;
    let ticks = 0;
    for (; ticks < 100; ticks++) {
      v = glideVelocity(v, 0, -60, false);
      dy += v.y;
      if (v.y > 0) rose = true;
      if (rose && v.y <= 0) break;
    }
    expect(dy).toBeGreaterThan(4);
    expect(dy).toBeLessThan(10);
    expect(Math.hypot(v.x, v.z)).toBeLessThan(0.4);
  });

  it('profilePitch walks the segments A1 -> A2 -> B (flare) -> C (settle) and only ahead of the flown phase the parameters are free', () => {
    const prof = { pitchA1: 10, ticksA1: 2, pitchA2: 20, flareAt: 12, pitchB: -60, pitchC: -10 };
    let st = { ...PROFILE_START };
    const far = { x: 0.5, y: 0, z: 100 };
    const near = { x: 0.5, y: 0, z: 140 };
    let r = profilePitch(prof, st, far, { x: 0, y: -0.1, z: 1 }, target);
    expect(r.pitch).toBe(10);
    st = r.next;
    r = profilePitch(prof, st, far, { x: 0, y: -0.1, z: 1 }, target);
    expect(r.pitch).toBe(10);
    st = r.next;
    r = profilePitch(prof, st, far, { x: 0, y: -0.1, z: 1 }, target);
    expect(r.pitch).toBe(20);
    expect(r.next.phase).toBe('A2');
    r = profilePitch(prof, r.next, near, { x: 0, y: -0.1, z: 1 }, target);
    expect(r.pitch).toBe(-60);
    expect(r.next.phase).toBe('B');
    r = profilePitch(prof, r.next, near, { x: 0, y: 0.2, z: 0.6 }, target);
    expect(r.next.rose).toBe(true);
    r = profilePitch(prof, r.next, near, { x: 0, y: -0.01, z: 0.5 }, target);
    expect(r.pitch).toBe(-10);
    expect(r.next.phase).toBe('C');
  });

  it('simulateProfile classifies a touchdown on the platform, a miss beside it, the ground and an overshoot; the cost prefers the soft centre', () => {
    const landed = simulateProfile(body(-19.5, 149.3, 0.3, -0.1), 0, target, { pitchA1: 0, ticksA1: 0, pitchA2: 0, flareAt: 0, pitchB: -60, pitchC: 0 });
    expect(landed.kind).toBe('landed');
    expect(landed.off).toBeLessThan(1.5);
    const over = simulateProfile(body(-10, 148, 1.2), 0, target, { pitchA1: 0, ticksA1: 0, pitchA2: 0, flareAt: 0, pitchB: -60, pitchC: 0 });
    expect(over.kind).toBe('over');
    const ground = simulateProfile(body(-50, 100, 1.2), 0, target, { pitchA1: 45, ticksA1: 0, pitchA2: 45, flareAt: 0, pitchB: -60, pitchC: 0 });
    expect(ground.kind).toBe('short');
    const wall = simulateProfile(body(-24, 146, 1.2, -0.1), 0, target, { pitchA1: 0, ticksA1: 0, pitchA2: 0, flareAt: 0, pitchB: -60, pitchC: 0 });
    expect(['wall', 'short']).toContain(wall.kind);
    const soft = touchdownCost({ kind: 'landed', pos: { x: 0.5, y: -20, z: 150.5 }, vel: { x: 0, y: -0.1, z: 0.3 }, ticks: 10, off: 0 }, target);
    const fast = touchdownCost({ kind: 'landed', pos: { x: 0.5, y: -20, z: 150.5 }, vel: { x: 0, y: -0.1, z: 1.3 }, ticks: 10, off: 0 }, target);
    const hard = touchdownCost({ kind: 'landed', pos: { x: 0.5, y: -20, z: 150.5 }, vel: { x: 0, y: -0.9, z: 0.3 }, ticks: 10, off: 0 }, target);
    expect(soft).toBeLessThan(1);
    expect(fast).toBeGreaterThan(30);
    expect(hard).toBeGreaterThan(20);
    expect(touchdownCost(over, target)).toBeGreaterThan(fast);
  });

  it('an obstacle along the way makes every plan a wall hit (the brain then goes around)', () => {
    const wall = (x: number, y: number, z: number) => z === 140 && Math.abs(x) <= 3 && y >= -21 && y <= -14;
    const planner = new ApproachPlanner(7, wall);
    const c = planner.step(body(-10, 94.5, 1.1), 0, target);
    expect(c.touchdown.kind).not.toBe('landed');
    expect(approachHopeless(c, 6, 56)).toBe(false); // patience: not yet within 45 blocks for 6 ticks
    expect(approachHopeless(c, 6, 40)).toBe(true);
  });

  it('from the approach entry (10 above, 56 out, 1.2 blocks/tick) the planner finds a landing that touches down under 0.5 blocks/tick within a block of the centre', () => {
    const planner = new ApproachPlanner(3);
    const c = planner.step(body(-10, 94.5, 1.2), 0, target);
    expect(c.touchdown.kind).toBe('landed');
    expect(c.sims).toBeGreaterThan(50);
    // fly the plan tick by tick with the planner re-planning (the controller's loop) on the pure formula
    let b = body(-10, 94.5, 1.2);
    let yaw = 0;
    for (let t = 0; t < 400 && b.pos.y > target.top; t++) {
      yaw = approachYaw(yaw, b.pos, target);
      const step = planner.step(b, yaw, target);
      const v = glideVelocity(b.vel, yaw, step.pitch, false);
      b = { ...b, pos: { x: b.pos.x + v.x, y: b.pos.y + v.y, z: b.pos.z + v.z }, vel: v };
    }
    expect(b.pos.y).toBeLessThanOrEqual(target.top + 0.01);
    expect(Math.hypot(b.pos.x - target.x, b.pos.z - target.z)).toBeLessThan(1.5);
    expect(Math.hypot(b.vel.x, b.vel.z)).toBeLessThan(0.6);
    expect(b.vel.y).toBeGreaterThan(-0.5);
  });
});

/** The brain flying a whole trip on stepBody over a synthetic world (the offline simulator of the track). */
describe('fly: the brain flies whole trips on stepBody', () => {
  it('150 blocks to a 3x3 platform 40 up: lands on it with a soft touchdown and few rockets', () => {
    const r = flyTrip({ dist: 150, up: 40, half: 1 });
    expect(r.end.ok, JSON.stringify(r.end)).toBe(true);
    expect(r.end.off).toBeLessThanOrEqual(1.5);
    expect(r.lastAir.vy).toBeGreaterThan(-0.5);
    expect(r.rockets).toBeLessThanOrEqual(6);
    expect(r.goArounds).toBeLessThanOrEqual(2);
  });

  it('100 blocks to flat ground: one rocket, lands within a block and a half of the aim', () => {
    const r = flyTrip({ dist: 100, up: 0, half: 40 });
    expect(r.end.ok).toBe(true);
    expect(r.end.off).toBeLessThan(1.5);
    expect(r.rockets).toBeLessThanOrEqual(2);
  });

  it('from 60 blocks above the platform level, 100 blocks away: a circle of radius 24 around the platform (the descent geometry), no go-around', () => {
    const r = flyTrip({ dist: 100, up: 40, half: 1, startUp: 100 });
    expect(r.end.ok).toBe(true);
    expect(r.goArounds).toBe(0);
    expect(r.rockets).toBeLessThanOrEqual(2);
    expect(r.descents[0]).toMatch(/^spiral r24 at 0 out/);
    expect(r.hits).toBe(0);
  });

  it('Track AU2: the same with 20-high walls 10 blocks out on three sides: no circle fits there, one tangent to the approach line 30 blocks out does; a landing without a hit', () => {
    const r = flyTrip({ dist: 100, up: 40, half: 1, startUp: 100, walls: true });
    expect(r.end.ok, JSON.stringify(r.end)).toBe(true);
    expect(r.descents[0]).toMatch(/^spiral r\d+ at 3\d out/);
    expect(r.hits).toBe(0);
    expect(r.goArounds).toBeLessThanOrEqual(2);
  });

  it('a wall 12 high 10 blocks before the platform: the planner sees it (a go-around or a circle first), then a landing without a hit', () => {
    const r = flyTrip({ dist: 150, up: 40, half: 1, wall: true });
    expect(r.end.ok).toBe(true);
    expect(r.hits).toBe(0);
    expect(r.goArounds + r.descents.length).toBeGreaterThanOrEqual(1);
  });

  it('300 blocks to a 5x5 platform 20 up: at most 4 rockets (Track AU2: the climb to the glide line, no cruise boost)', () => {
    const r = flyTrip({ dist: 300, up: 20, half: 2 });
    expect(r.end.ok).toBe(true);
    expect(r.rockets).toBeLessThanOrEqual(4);
    expect(r.by.cruise).toBe(0);
  });

  it('Track AU2, the rocket economy on the flat: 300 blocks at most 2 rockets, 600 at most 4, 1200 at most 7 (before: 1 / 5 / 13 on bds-fly), the climb then the glide, at most one top-up per 300 blocks of glide beyond it', () => {
    const r300 = flyTrip({ dist: 300, up: 0, half: 1 });
    const r600 = flyTrip({ dist: 600, up: 0, half: 1 });
    const r1200 = flyTrip({ dist: 1200, up: 0, half: 1 });
    for (const r of [r300, r600, r1200]) expect(r.end.ok, JSON.stringify(r.end)).toBe(true);
    expect(r300.rockets).toBeLessThanOrEqual(2);
    expect(r600.rockets).toBeLessThanOrEqual(4);
    expect(r1200.rockets).toBeLessThanOrEqual(7);
    expect(r1200.maxY).toBeLessThanOrEqual(FEET + 120 + 31); // the cap of the climb plus one rocket's run-out
    for (const [r, d] of [[r600, 600], [r1200, 1200]] as const) {
      const cruise = Math.max(0, d - 56 - (r.maxY - FEET) * 1.25);
      expect(r.by.cruise).toBeLessThanOrEqual(Math.max(1, Math.ceil(cruise / 300)));
    }
    // the Realm's 1490-block flight (17 rockets on 2026-10-30): the model takes 9 to 10
    const realm = flyTrip({ dist: 1490, up: 0, half: 1 });
    expect(realm.end.ok).toBe(true);
    expect(realm.rockets).toBeLessThanOrEqual(10);
  });

  it('Track AU2, the path ahead: a tree 10 blocks ahead on the climb line is steered around (the sky check turns the takeoff 30 degrees, the climb looks 20 ticks ahead): no hit, landed', () => {
    const r = flyTrip({ dist: 300, up: 0, half: 1, tree: true, takeoffYaw: 30 });
    expect(r.end.ok, JSON.stringify(r.end)).toBe(true);
    expect(r.hits).toBe(0);
    const straight = flyTrip({ dist: 300, up: 0, half: 1, tree: true });
    expect(straight.end.ok, JSON.stringify(straight.end)).toBe(true);
    expect(straight.hits).toBe(0);
    expect(straight.steered).toBeGreaterThan(0);
  });

  it('Track AU2 review: a roof 12 above a cruising body that is under the glide line: no rocket goes (the boosted path is checked before firing)', () => {
    const target: LandingTarget = { x: 0.5, z: 600.5, top: FEET, half: 1, ground: FEET };
    const roofY = FEET + 40 + 12;
    const brain = new FlightBrain(target, { cruiseY: FEET + 70, groundAt: () => FEET, obstacle: (_x, y) => y === roofY, seed: 3 });
    // a body in the cruise, 40 up at 400 blocks out: the glide line there is about 54 up, so it wants a rocket
    const body: FlightBody = { pos: { x: 0.5, y: FEET + 40, z: 200.5 }, vel: { x: 0, y: -0.15, z: 1.4 }, onGround: false, gliding: true, boostTicks: 0 };
    brain.phase = 'cruise';
    let fired = false;
    for (let t = 1; t <= 10; t++) {
      const out = brain.step({ tick: t, body, yaw: 0, pitch: 0, rockets: 10, canFire: true, health: 20, elytraLeft: 400 });
      if (out.control.fire) fired = true;
    }
    expect(fired).toBe(false);
    expect(brain.stats.steered).toBeGreaterThan(0);
    // the same without the roof: the rocket goes
    const open = new FlightBrain(target, { cruiseY: FEET + 70, groundAt: () => FEET, obstacle: () => false, seed: 3 });
    open.phase = 'cruise';
    const out = open.step({ tick: 1, body, yaw: 0, pitch: 0, rockets: 10, canFire: true, health: 20, elytraLeft: 400 });
    expect(out.control.fire).toBe(true);
  });

  it('Track AU2 review: the fly-walk house: retargeted to the cell 2 blocks before its door wall while the body circles beyond the house: the go-around comes back from the open side and lands (before: 4 go-arounds, landed 30 off)', () => {
    // the landable cell before the door: as flown when its ground is known at the takeoff
    const direct = flyTrip({ dist: 295, up: 0, half: 1, house: 5 });
    expect(direct.end.ok, JSON.stringify(direct.end)).toBe(true);
    expect(direct.hits).toBe(0);
    // the goal inside the house first, the retarget once the body is 10 beyond its centre (the far side of the circle)
    for (const seed of [1, 2]) {
      const r = flyTrip({ dist: 300, up: 0, half: 1, house: 0, seed, retargetFrom: { x: 0.5, z: 295.5, top: FEET, half: 1, ground: FEET }, retargetWithin: 60, retargetBeyond: 10 });
      expect(r.retargeted).toBeGreaterThan(0);
      expect(r.end.ok, JSON.stringify(r.end)).toBe(true);
      expect(r.goArounds).toBeLessThanOrEqual(1);
      expect(r.hits).toBe(0);
    }
  });

  it('Track AU2, a roof 6 above the start the sky check did not see: the climb never flies into it; the flight ends on the ground under it as `roof`, not by health', () => {
    const r = flyTrip({ dist: 300, up: 0, half: 1, roof: true });
    expect(r.end.ok).toBe(false);
    if (!r.end.ok) expect(r.end.reason).toBe('roof');
    expect(r.body.onGround).toBe(true);
    expect(r.maxY).toBeLessThan(FEET + 6 - 0.6); // never into the roof's cells
    expect(r.steered).toBeGreaterThan(0);
  });

  it('out of rockets early: the flight ends on the ground (no_rockets or landed short), never in the air', () => {
    const r = flyTrip({ dist: 300, up: 20, half: 2, rockets: 1 });
    expect(r.body.onGround).toBe(true);
    expect(r.end.ok || r.end.reason === 'no_rockets' || r.end.reason === 'landed_off').toBe(true);
  });

  it('landNow in the air ends on the ground; landNow on the ground before the takeoff is done at once', () => {
    const target: LandingTarget = { x: 0.5, z: 150.5, top: -20, half: 1, ground: FEET };
    const brain = new FlightBrain(target, { cruiseY: -5, groundAt: () => FEET });
    brain.landNow('stopped', { pos: { x: 0.5, y: FEET, z: 0.5 }, vel: { x: 0, y: 0, z: 0 }, onGround: true, gliding: false, boostTicks: 0 });
    expect(brain.phase).toBe('done');
    const flying = new FlightBrain(target, { cruiseY: -5, groundAt: () => FEET });
    flying.step({ tick: 1, body: { pos: { x: 0.5, y: -30, z: 40 }, vel: { x: 0, y: -0.15, z: 1.2 }, onGround: false, gliding: true, boostTicks: 0 }, yaw: 0, pitch: 0, rockets: 10, canFire: true, health: 20, elytraLeft: 400 });
    flying.landNow('stopped', { pos: { x: 0.5, y: -30, z: 40 }, vel: { x: 0, y: -0.15, z: 1.2 }, onGround: false, gliding: true, boostTicks: 0 });
    expect(flying.phase).toBe('land');
    expect(flying.aim.top).toBe(FEET);
  });

  it('skyQuery treats unknown cells as air and keeps known ones', () => {
    const q = skyQuery({ solidAt: (x, y) => (y === 0 ? true : y === 1 ? false : undefined) });
    expect(q.solidAt(0, 0, 0)).toBe(true);
    expect(q.solidAt(0, 1, 0)).toBe(false);
    expect(q.solidAt(0, 5, 0)).toBe(false);
  });

  it('the in-air process outranks flee', () => {
    expect(FLIGHT_PRIORITY).toBeGreaterThan(PRIORITY.flee);
  });
});

describe('fly: the kit rules', () => {
  const raw64 = boxRaw([{ name: 'firework_rocket', count: 64 }]);
  const inv = (slots: (ItemStack | null)[], worn: ItemStack | null = null, raws: Record<number, unknown> = {}) => ({
    slots: [...slots, ...Array.from({ length: 36 - slots.length }, () => null)],
    rawItem: (_w: number, i: number) => raws[i],
    window: (id: number) => (id === 120 ? { slots: [null, worn, null, null] } : undefined),
  });

  it('a fireworks box is a shulker box holding rockets only; readKit counts the elytra, the rockets (hotbar and all) and the box', () => {
    expect(isFireworksBox('undyed_shulker_box', raw64)).toBe(true);
    expect(isFireworksBox('red_shulker_box', boxRaw([{ name: 'firework_rocket', count: 10 }, { name: 'cobblestone', count: 3 }]))).toBe(false);
    expect(isFireworksBox('undyed_shulker_box', boxRaw([]))).toBe(false);
    expect(isFireworksBox('chest', raw64)).toBe(false);
    const k = readKit(inv([item('firework_rocket', 16), null, null, null, null, null, null, null, null, item('elytra', 1, 32), item('firework_rocket', 7), item('undyed_shulker_box')], null, { 11: raw64 }));
    expect(k.elytraSlot).toBe(9);
    expect(k.elytraWorn).toBe(false);
    expect(k.elytraLeft).toBe(400);
    expect(k.rocketsHotbar).toBe(16);
    expect(k.rockets).toBe(23);
    expect(k.boxSlot).toBe(11);
    expect(k.boxRockets).toBe(64);
    expect(kitLine(k)).toBe('elytra 400/432, 23 rockets (16 in the hotbar), box 64');
    expect(keptKitLine(k)).toBe('kept the flight kit (elytra, 23 rockets, the fireworks box); !drop flightkit drops it');
    const named = readKit(inv([null, item('undyed_shulker_box')], item('elytra'), { 1: boxRaw([]) }), { namedBoxSlot: 1 });
    expect(named.boxSlot).toBe(1);
    expect(named.elytraWorn).toBe(true);
  });

  it('kitReady refuses without an elytra, with a worn one (toolWearLimit + 20) and without any rockets', () => {
    expect(kitReady(readKit(inv([item('firework_rocket', 5)])), 10)).toMatchObject({ ok: false, reason: 'no_elytra' });
    const worn = kitReady(readKit(inv([item('firework_rocket', 5), item('elytra', 1, 432 - 25)])), 10);
    expect(worn).toMatchObject({ ok: false, reason: 'elytra_worn', line: 'elytra worn: 25 uses left; I will not fly until it is mended or replaced' });
    expect(elytraWornLimit(10)).toBe(30);
    expect(kitReady(readKit(inv([item('elytra')])), 10)).toMatchObject({ ok: false, reason: 'no_rockets' });
    // rockets in another carried box (a bot_loot or mixed box) count: they come out before the takeoff
    expect(kitReady(readKit(inv([item('elytra')])), 10, 32)).toMatchObject({ ok: true });
    expect(kitReady(readKit(inv([item('elytra'), item('undyed_shulker_box')], null, { 1: raw64 })), 10)).toEqual({ ok: true });
  });

  it('the keeper never drops the kit, !drop items keeps the rockets, flightKitSlots names every kit slot', () => {
    expect(isFlightKitItem('firework_rocket')).toBe(true);
    expect(isFlightKitItem('minecraft:elytra')).toBe(true);
    expect(neverDrop('firework_rocket')).toBe(true);
    expect(neverDrop('elytra')).toBe(true);
    expect(keepOnDropItems('firework_rocket')).toBe(true);
    expect(keepOnDropItems('undyed_shulker_box')).toBe(true);
    const slots = flightKitSlots(inv([item('firework_rocket', 16), item('cobblestone', 64), item('elytra'), item('undyed_shulker_box'), item('purple_shulker_box')], null, { 3: raw64, 4: boxRaw([{ name: 'cobblestone', count: 64 }]) }), undefined);
    expect([...slots].sort()).toEqual([0, 2, 3]);
  });

  it('the unloader keeps a flight-kit box, the armour pass leaves a worn elytra alone', () => {
    const plan = planUnload(
      [
        { slot: 0, name: 'undyed_shulker_box', count: 1, boxUsed: 1, flightKit: true },
        { slot: 1, name: 'cobblestone', count: 64 },
      ],
      [{ key: 'c', pos: { x: 0, y: 0, z: 0 }, kind: 'chest', free: 27, contents: {}, room: {}, boxes: { empty: 0, full: 0 } }],
      { reserve: 0 },
    );
    expect(plan.kept).toContainEqual({ name: 'undyed_shulker_box', count: 1, why: 'flight_kit' });
    expect(plan.moves.some((m) => m.name === 'undyed_shulker_box')).toBe(false);
    expect(plan.moves.some((m) => m.name === 'cobblestone')).toBe(true);
    const moves = planArmour([item('iron_chestplate')], [null, item('elytra'), null, null]);
    expect(moves).toEqual([]);
    const plain = planArmour([item('iron_chestplate')], [null, null, null, null]);
    expect(plain).toHaveLength(1);
  });

  it('SupplyWatch says the low-fireworks line once per count and the worn-elytra line once per use count', () => {
    const w = new SupplyWatch();
    const low = readKit(inv([item('firework_rocket', 9), item('elytra')]));
    expect(w.check(low, 16, 10)).toEqual([fireworksLowLine(9, false)]);
    // (W5, Track FR2: no box carried is not `the box is empty`; the item is firework_rocket)
    expect(fireworksLowLine(9, false)).toBe('fireworks low: 9 rockets left and no fireworks box; give me more (drop them or !bring firework_rocket 64)');
    expect(fireworksLowLine(9)).toBe('fireworks low: 9 rockets left and the box is empty; give me more (drop them or !bring firework_rocket 64)');
    expect(w.check(low, 16, 10)).toEqual([]);
    const lower = readKit(inv([item('firework_rocket', 7), item('elytra')]));
    expect(w.check(lower, 16, 10)).toEqual([fireworksLowLine(7, false)]);
    const boxed = readKit(inv([item('firework_rocket', 7), item('elytra'), item('undyed_shulker_box')], null, { 2: raw64 }));
    expect(w.check(boxed, 16, 10)).toEqual([]);
    const worn = readKit(inv([item('firework_rocket', 40), item('elytra', 1, 432 - 25)]));
    expect(w.check(worn, 16, 10)).toEqual(['elytra worn: 25 uses left; I will not fly until it is mended or replaced']);
    expect(w.check(worn, 16, 10)).toEqual([]);
  });

  it('flyEndLine words the outcomes', () => {
    const target = { x: 0.5, z: 0.5, top: -20, half: 1, label: 'home' };
    const report = { ok: true, landedAt: { x: 0.7, y: -20, z: 0.2 }, off: 0.4, onTarget: true, rockets: 3, rocketsBy: { climb: 2, cruise: 0, goaround: 1, land: 0 }, descents: [], steered: 0, goArounds: 1, ticks: 200, corrections: 4, glideEnds: 1, touchdown: { vy: -0.1, h: 0.3 }, maxY: 0 };
    expect(flyEndLine({ ok: true, target, distance: 150, report, seconds: 12, notes: [] })).toBe('landed at 0.7 -20 0.2, 0.4 from the aim (home); 3 rockets, 1 go-around, 12 s');
    expect(flyEndLine({ ok: false, reason: 'stopped', target, distance: 150, report: { ...report, ok: false }, seconds: 5, notes: [] })).toMatch(/^landed \(stopped\) at /);
    expect(flyEndLine({ ok: false, reason: 'no_glide', target, distance: 150, seconds: 5, notes: [] })).toMatch(/^fly: the server did not let me glide/);
    expect(flyEndLine({ ok: false, reason: 'roof', target, distance: 150, report: { ...report, ok: false }, seconds: 5, notes: [] })).toMatch(/^landed \(no open sky ahead: a roof\) at .*; walk outside first/);
    expect(flyEndLine({ ok: false, reason: 'fly: no open sky here (roof at y 72, 3 blocks up); walk outside first', target, distance: 150, seconds: 0, notes: [] })).toBe('fly: no open sky here (roof at y 72, 3 blocks up); walk outside first');
  });
});

/**
 * the automatic flight of `!come` / `!goto` (commands-fly.ts wraps pve.come / pve.walk)
 * on a fake world: flat ground (the top block at FEET - 1), optionally a stone slab FEET .. FEET + 6 over
 * |x|, |z| <= 10 with a 2-high tunnel at x = 0 (the bot underground), optionally a mountain plateau
 * 100 high around the player (its top more than 80 above the bot: skyTop's scan starts inside it).
 */
function comeRig(o: { tunnel?: boolean; mountain?: boolean; home?: { x: number; y: number; z: number }; users?: number; slots?: (ItemStack | null)[]; health?: number; stocks?: unknown[]; busy?: boolean; moves?: boolean } = {}) {
  const solid = (x: number, y: number, z: number): boolean => {
    if (y < -64 || y > 319) return false;
    if (y <= FEET - 1) return true;
    if (o.tunnel && Math.abs(x) <= 10 && Math.abs(z) <= 10 && y <= FEET + 6) return !(x === 0 && z >= -2 && z <= 2 && y <= FEET + 1);
    if (o.mountain && Math.abs(x) <= 30 && z >= 270 && z <= 330 && y <= FEET + 100) return true;
    return false;
  };
  const block = (s: boolean) => ({ name: s ? 'stone' : 'air', stateId: 1, states: {}, hardness: s ? 1.5 : 0, solid: s, boxes: [] });
  const slots: (ItemStack | null)[] = o.slots ? [...o.slots, ...Array.from({ length: 36 - o.slots.length }, () => null)] : [item('firework_rocket', 64), item('elytra', 1, 0), ...Array.from({ length: 34 }, () => null)];
  const inventory = { slots, selected: 0, rawItem: () => undefined, window: (id: number) => (id === 120 ? { slots: [null, null, null, null] } : undefined) };
  const world = { blockAt: (p: { x: number; y: number; z: number }) => block(solid(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))), inventory, entityTracker: {}, self: { health: o.health ?? 20, dimension: 0 }, cache: undefined };
  const loop = { state: { ready: true, pos: { x: 0.5, y: FEET, z: 0.5 }, vel: { x: 0, y: 0, z: 0 }, gliding: false, onGround: true }, waitTicks: () => Promise.resolve() };
  const added: unknown[] = [];
  const said: string[] = [];
  const tags: unknown[] = []; // (the level each said line was given, in order)
  const walks: Goal[] = [];
  const comes: string[] = [];
  const playerAt = { x: 0.5, y: o.mountain ? FEET + 101 : FEET, z: 300.5 };
  const homes: string[] = [];
  const cmds = new Map<string, { name: string; run(ctx: unknown): void }>();
  const pve = {
    returnHome: (why: string) => (homes.push(why), Promise.resolve({ ok: true })),
    // (Track RF62: a trip home past its bound not made, said as the controller says it)
    homeTooFar: (_why: string, far: number, max: number, flight?: string) => void said.push(homeTooFarLine(far, max, flight)),
    // (`moves`, Track FR4: a walk to a block stands the body on it, ok; else the walk is interrupted at once)
    walk: (g: Goal) => (walks.push(g), o.moves && g.type === 'block' ? ((loop.state.pos = { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 }), Promise.resolve({ ok: true })) : Promise.resolve({ ok: false, reason: 'interrupted' })),
    come: (n: string) => (comes.push(n), Promise.resolve({ ok: true })),
    playerFeet: (n: string) => (n === 'Steve' ? playerAt : undefined),
    mover: undefined,
    hotbar: undefined,
    tripStocks: o.stocks ?? [],
  };
  const settings = new RuntimeSettings();
  const task = { name: 'afk', stop: () => {}, ...(o.home ? { home: { get: () => o.home } } : {}) };
  const deps = {
    chat: { register: (c: { name: string; run(ctx: unknown): void }) => void cmds.set(c.name, c), say: (m: string, t?: unknown) => (said.push(m), tags.push(t)) },
    task,
    conn: { queue: () => {} },
    mobility: { loop },
    skills: { nav: {} },
    world,
    // (`busy`: another process holds the body, a chore)
    processes: { add: (p: unknown) => added.push(p), find: () => [], stop: () => true, userProcesses: () => Array.from({ length: o.users ?? 0 }, () => ({})), active: o.busy ? { name: 'chore' } : undefined },
    settings,
    pve,
    log: silentLogger,
    parseBlock: parseBlockArgs,
    needsWalking: (c: string) => `${c} needs walking`,
  } as unknown as CommandDeps;
  registerFlyCommands(deps);
  return { pve: pve as unknown as { come(n: string): Promise<SkillResult>; returnHome(why: string, o?: { ifIdle?: boolean; walkMax?: number }): Promise<SkillResult> }, said, tags, walks, comes, added, settings, homes, slots, cmds };
}
// (the takeoff is simulated before the reply now: wait for the first line, up to 5 s)
const settle = async (rig?: { said: string[] }): Promise<void> => {
  for (let i = 0; i < 250 && rig?.said.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
  await new Promise((r) => setTimeout(r, 20));
};

describe('fly: the trips home the bot makes by itself fly too (pve.returnHome)', () => {
  it('home 300 blocks away: a flight as the home return (named home, auto, the home priority); near home: the walk', async () => {
    const r = comeRig({ home: { x: 0, y: FEET, z: 300 } });
    void r.pve.returnHome('dawn');
    for (let i = 0; i < 250 && !r.added.some((p) => p instanceof FlyProcess); i++) await new Promise((res) => setTimeout(res, 20));
    const fly = r.added.find((p): p is FlyProcess => p instanceof FlyProcess);
    expect(fly).toBeDefined();
    expect(fly).toMatchObject({ name: 'home', kind: 'auto' });
    expect(fly!.priority).toBe(PRIORITY.home);
    expect(fly!.target).toMatchObject({ x: 0.5, z: 300.5, label: 'home' });
    expect(r.homes).toEqual([]); // not walked
    const near = comeRig({ home: { x: 0, y: FEET, z: 20 } });
    expect(await near.pve.returnHome('dawn')).toMatchObject({ ok: true });
    expect(near.homes).toEqual(['dawn']);
    expect(near.added.some((p) => p instanceof FlyProcess)).toBe(false);
  });

  it('ifIdle with a command running: nothing (busy), as the walk home did', async () => {
    const r = comeRig({ home: { x: 0, y: FEET, z: 300 }, users: 1 });
    expect(await r.pve.returnHome('food', { ifIdle: true })).toMatchObject({ ok: false, reason: 'busy' });
    expect(r.added.some((p) => p instanceof FlyProcess)).toBe(false);
    expect(r.homes).toEqual([]);
  });
});

describe('fly: the automatic flight of !come (commands-fly.ts)', () => {
  it('!come to a player 300 blocks away under open sky flies to the player (half 2); with autoFly off it walks', async () => {
    const r = comeRig();
    void r.pve.come('Steve');
    await settle(r);
    expect(r.said).toEqual(['flying (300 blocks; walking would be ~55 s)']);
    const fly = r.added.find((p): p is FlyProcess => p instanceof FlyProcess);
    // a landable goal is a walk landing: any of its flat dry neighbourhood (an off-centre touchdown is no go-around)
    expect(fly?.target).toMatchObject({ x: 0.5, z: 300.5, top: FEET, walk: true, label: 'Steve', cell: { kind: 'goal' } });
    expect(fly?.target.cells?.size).toBeGreaterThan(9);
    expect(r.comes).toEqual([]);
    const off = comeRig();
    off.settings.set('autoFly', false);
    await off.pve.come('Steve');
    expect(off.comes).toEqual(['Steve']);
    expect(off.said).toEqual([]);
  });

  it('review item 1: underground (a tunnel 7 under the surface) !come walks to an open-sky cell on the surface first, not along the tunnel', async () => {
    const r = comeRig({ tunnel: true });
    void r.pve.come('Steve');
    await settle(r);
    expect(r.said[0]).toBe(`fly: no open sky here (roof at y ${FEET + 2}, 2 blocks up); walking towards Steve and taking off outside`);
    expect(r.walks[0]).toEqual({ type: 'block', p: { x: 0, y: FEET + 7, z: 4 } });
    expect(r.added.some((p) => p instanceof FlyProcess)).toBe(false);
  });

  it('review item 4: a player on a plateau more than 80 above the bot: its top is the plateau top, not the cell skyTop started in, so the player is landed on', async () => {
    const r = comeRig({ mountain: true });
    void r.pve.come('Steve');
    await settle(r);
    expect(r.said).toEqual(['flying (300 blocks; walking would be ~55 s)']);
    const fly = r.added.find((p): p is FlyProcess => p instanceof FlyProcess);
    expect(fly?.target).toMatchObject({ top: FEET + 101, walk: true, cell: { kind: 'goal' } });
  });
});

describe('fly: rockets by need and no silent walk (Track F23)', () => {
  const waitFly = async (r: { added: unknown[] }): Promise<FlyProcess | undefined> => {
    for (let i = 0; i < 250 && !r.added.some((p) => p instanceof FlyProcess); i++) await new Promise((res) => setTimeout(res, 20));
    return r.added.find((p): p is FlyProcess => p instanceof FlyProcess);
  };

  it('20 rockets loose, no box and fireworksMin 32: a !come 300 blocks off flies (the rockets cover it), the owner asked once for more', async () => {
    const r = comeRig({ slots: [item('firework_rocket', 20), item('elytra', 1, 0)] });
    r.settings.set('fireworksMin', 32);
    void r.pve.come('Steve');
    const fly = await waitFly(r);
    expect(fly).toBeDefined();
    expect(r.comes).toEqual([]);
    expect(r.said).toContain('flying (300 blocks; walking would be ~55 s)');
    expect(r.said.filter((l) => l.startsWith('fireworks low: 20 rockets left'))).toHaveLength(1);
  });

  it('no elytra: the !come walks and says why once, in chat and in the log; again at once: not said twice', async () => {
    const r = comeRig({ slots: [item('firework_rocket', 64)] });
    await r.pve.come('Steve');
    expect(r.comes).toEqual(['Steve']);
    expect(r.said).toEqual(['walking to Steve (300 blocks), not flying: no elytra (I need one in the inventory or on my back)']);
    await r.pve.come('Steve');
    expect(r.comes).toEqual(['Steve', 'Steve']);
    expect(r.said).toHaveLength(1);
    expect(r.added.some((p) => p instanceof FlyProcess)).toBe(false);
  });

  it('too few rockets for the way: walked, with the rockets at hand and the need; a goal nearer than flyMin says nothing', async () => {
    const r = comeRig({ slots: [item('firework_rocket', 1), item('elytra', 1, 0)] });
    await r.pve.come('Steve');
    expect(r.comes).toEqual(['Steve']);
    expect(r.said).toEqual([expect.stringMatching(/^walking to Steve \(300 blocks\), not flying: 1 rocket at hand \(loose, in the boxes\) and the flight of 300 blocks needs about (\d+): give me \d+ more, or \d+ paper and \d+ gunpowder$/)]); // (Track FR1: what would help)
    const near = comeRig({ slots: [item('firework_rocket', 64)] });
    near.settings.set('flyMin', 400);
    await near.pve.come('Steve');
    expect(near.said).toEqual([]);
  });

  it('an elytra that does not cover the trip and too few rockets: the elytra is said (it is asked first)', async () => {
    const r = comeRig({ slots: [item('firework_rocket', 1), item('elytra', 1, 432 - 40)] });
    await r.pve.come('Steve');
    expect(r.comes).toEqual(['Steve']);
    expect(r.said).toEqual([expect.stringMatching(/^walking to Steve \(300 blocks\), not flying: the elytra has 40 uses left \(30 kept for the landing\) and the trip of 300 blocks needs about \d+$/)]);
  });

  it('the trip home with no elytra: walked home and said why (Track RF62: within JOB_HOME_MAX); past it: not walked, said once', async () => {
    const r = comeRig({ home: { x: 0, y: FEET, z: 250 }, slots: [item('firework_rocket', 64)] });
    expect(await r.pve.returnHome('dawn')).toMatchObject({ ok: true });
    expect(r.homes).toEqual(['dawn']);
    expect(r.said).toEqual(['walking to home (250 blocks), not flying: no elytra (I need one in the inventory or on my back)']);
    const far = comeRig({ home: { x: 0, y: FEET, z: 300 }, slots: [item('firework_rocket', 64)] });
    expect(await far.pve.returnHome('dawn')).toMatchObject({ ok: false });
    expect(far.homes).toEqual([]);
    expect(far.said).toEqual([expect.stringMatching(/^home is 300 blocks off, too far to walk \(more than 256\); no flight \(.*elytra.*\): staying here; !home go walks there$/)]);
  });
});

// Track FR1 (docs/dev/flight-kit.md "Long trips with no box"): a flight out of rockets is a step of its trip, and
// `!fly` crafts what it is short of from what it carries before the takeoff
describe('fly: long trips with no box (Track FR1)', () => {
  const waitFor = async <T>(f: () => T | undefined): Promise<T | undefined> => {
    for (let i = 0; i < 250; i++) {
      const v = f();
      if (v !== undefined) return v;
      await new Promise((res) => setTimeout(res, 20));
    }
    return undefined;
  };
  const endFlight = (p: FlyProcess, reason: string): void => (p as unknown as { end(r: SkillResult): void }).end({ ok: false, reason });

  it('a !come whose flight came down out of rockets walks the rest and says why (the trip used to end there)', async () => {
    const r = comeRig({ slots: [item('firework_rocket', 20), item('elytra', 1, 0)] });
    void r.pve.come('Steve');
    const fly = await waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess));
    expect(fly).toBeDefined();
    r.slots[0] = null; // every rocket burnt
    endFlight(fly!, 'no_rockets');
    await waitFor(() => (r.comes.length ? true : undefined));
    expect(r.comes).toEqual(['Steve']);
    expect(r.said.find((l) => l.startsWith('landed (out of rockets)'))).toBeDefined();
    expect(r.said).toContain('fly: walking the rest (no rockets left and nothing to craft them from: give me rockets, or paper and gunpowder)');
  });

  it('... with paper and gunpowder carried: rockets crafted where it stands for the rest of the way, then on', async () => {
    const needs: number[] = [];
    const slots0: (ItemStack | null)[] = [item('firework_rocket', 20), item('elytra', 1, 0)];
    const stock = {
      name: 'rockets',
      needed: () => false,
      run: () => Promise.resolve(),
      craftFor: (need: number) => {
        needs.push(need);
        r.slots[0] = item('firework_rocket', 30);
        return Promise.resolve(30);
      },
    };
    const r = comeRig({ slots: slots0, stocks: [stock] });
    void r.pve.come('Steve');
    const fly = await waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess));
    r.slots[0] = null;
    endFlight(fly!, 'no_rockets');
    await waitFor(() => (r.comes.length ? true : undefined));
    expect(needs).toEqual([6]); // the rest of the way (300 blocks) wants 6 at hand
    expect(r.comes).toEqual(['Steve']);
    expect(r.said.find((l) => l.startsWith('landed (out of rockets)'))).toBeDefined();
    expect(r.said).toContain('fly: crafted 30 rockets from the paper and gunpowder I carry; going on');
  });

  it('!fly 3000 blocks off on 4 rockets with paper and gunpowder carried: crafted before the takeoff, then flown, the price said', async () => {
    const needs: number[] = [];
    const stock = {
      name: 'rockets',
      needed: () => false,
      run: () => Promise.resolve(),
      craftFor: (need: number) => {
        needs.push(need);
        r.slots[0] = item('firework_rocket', 64);
        return Promise.resolve(60);
      },
    };
    const r = comeRig({ slots: [item('firework_rocket', 4), item('elytra', 1, 0)], stocks: [stock] });
    const out: string[] = [];
    r.cmds.get('fly')!.run({ args: ['0', String(FEET), '3000'], sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
    const fly = await waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess));
    expect(fly).toBeDefined();
    expect(needs).toEqual([26]);
    const first = await waitFor(() => out.find((l) => l.startsWith('flying to')));
    // (Track FR7, W14: the price's uses and seconds as long as the Realm's trips take: wear.ts priceUses, 119 x 1.15)
    expect(first).toMatch(/^flying to 0 -60 3000 \(3000 blocks, about 137 s; .*, no box; about \d+ rockets of the 64 at hand \(60 crafted from what I carry\) and 137 of the elytra's uses\)$/);
  });

  it('!fly on fewer rockets than its need and nothing to craft from: flown, saying it may come down short and walk', async () => {
    const r = comeRig({ slots: [item('firework_rocket', 4), item('elytra', 1, 0)] });
    const out: string[] = [];
    r.cmds.get('fly')!.run({ args: ['0', String(FEET), '3000'], sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
    expect(await waitFor(() => out.find((l) => l.startsWith('flying to')))).toBeDefined();
    expect(out).toContain('fly: 4 rockets at hand, under the 26 I want for this flight: if they run out I come down and walk the rest');
    // (W6, Track FR2: the price does not say the rockets at hand again beside the warning)
    expect(out.find((l) => l.startsWith('flying to'))).toMatch(/; about \d+ rockets and \d+ of the elytra's uses\)$/);
  });
});

// Track FR2 (docs/dev/flight-kit.md "Long trips with no box"): `!fly` keeps its own rocket rule under a roof, a trip
// that crafts its rockets first decides after them, and the walk after an out-of-rockets landing is said once
describe('fly: !fly under a roof, rockets crafted before the decision, one walk line (Track FR2)', () => {
  const waitFor = async <T>(f: () => T | undefined): Promise<T | undefined> => {
    for (let i = 0; i < 250; i++) {
      const v = f();
      if (v !== undefined) return v;
      await new Promise((res) => setTimeout(res, 20));
    }
    return undefined;
  };
  interface Walker {
    walk(g: Goal, o?: unknown, label?: string): Promise<SkillResult>;
  }

  it('!fly from under a roof on 2 rockets (under the automatic need): walks out to take off, saying so (it walked the whole way unsaid)', async () => {
    const r = comeRig({ tunnel: true, slots: [item('firework_rocket', 2), item('elytra', 1, 0)] });
    const out: string[] = [];
    r.cmds.get('fly')!.run({ args: ['0', String(FEET), '300'], sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
    await waitFor(() => (r.walks.length ? true : undefined));
    expect(out[0]).toMatch(/: walking to a takeoff site for /);
    // the walk out to open sky, not the walk to the goal
    expect(r.walks[0]).toEqual({ type: 'block', p: { x: 0, y: FEET + 7, z: 4 } });
    expect(r.said.some((l) => l.startsWith('fly: no open sky here'))).toBe(true);
  });

  it('a !goto whose trip crafts its rockets first: crafted, then flown (it said `not flying: no firework rockets` and crafted after)', async () => {
    let made = false;
    const stock = {
      name: 'rockets',
      needed: () => !made,
      run: () => {
        made = true;
        r.slots[0] = item('firework_rocket', 64);
        return Promise.resolve();
      },
    };
    const r = comeRig({ slots: [null, item('elytra', 1, 0)], stocks: [stock] });
    void (r.pve as unknown as Walker).walk({ type: 'block', p: { x: 0, y: FEET, z: 300 } });
    const fly = await waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess));
    expect(made).toBe(true);
    expect(fly).toBeDefined();
    expect(r.said.some((l) => l.includes('not flying'))).toBe(false);
  });

  it('... while a chore holds the body (the readiness crafts them in the walk): the reason names what it will craft', async () => {
    const stock = { name: 'rockets', needed: () => true, run: () => Promise.resolve() };
    const r = comeRig({ slots: [null, item('elytra', 1, 0)], stocks: [stock], busy: true });
    await (r.pve as unknown as Walker).walk({ type: 'block', p: { x: 0, y: FEET, z: 300 } });
    expect(r.said[0]).toMatch(/^walking to 0 -60 300 \(300 blocks\), not flying: I craft rockets from the paper and gunpowder I carry first \(none at hand\), then fly if they cover the way$/);
  });

  it('!fly that came down out of rockets with nothing to craft from: one line says it walks the rest, not two', async () => {
    const r = comeRig({ slots: [item('firework_rocket', 4), item('elytra', 1, 0)] });
    const out: string[] = [];
    r.cmds.get('fly')!.run({ args: ['0', String(FEET), '3000'], sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
    const fly = await waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess));
    r.slots[0] = null; // every rocket burnt
    (fly as unknown as { end(r: SkillResult): void }).end({ ok: false, reason: 'no_rockets' });
    await waitFor(() => (r.walks.length ? true : undefined));
    await new Promise((res) => setTimeout(res, 50));
    const walkLines = [...out, ...r.said].filter((l) => /^(fly: )?walking/.test(l));
    expect(walkLines).toHaveLength(1);
    expect(walkLines[0]).toMatch(/^fly: walking the rest/);
  });
});

// Track FR3 (W2, W5): a trip that flies says so at the level of its walk line; a roofed `!fly` says the rockets it crafted
describe('fly: the lines of a trip that flies (Track FR3)', () => {
  const waitFor = async <T>(f: () => T | undefined): Promise<T | undefined> => {
    for (let i = 0; i < 250; i++) {
      const v = f();
      if (v !== undefined) return v;
      await new Promise((res) => setTimeout(res, 20));
    }
    return undefined;
  };

  it('a !goto that flies says `flying` at the normal level, as its `walking to` (only the verbose level said it)', async () => {
    const r = comeRig();
    // (in the command's scope, as `!goto` runs it)
    inScope(newScope('chat', '!goto 0 -60 300'), () => void (r.pve as unknown as { walk(g: Goal): Promise<SkillResult> }).walk({ type: 'block', p: { x: 0, y: FEET, z: 300 } }));
    await waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess));
    const i = r.said.findIndex((l) => l.startsWith('flying'));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(r.tags[i]).toBe('normal');
  });

  it('a !fly from under a roof that crafted its rockets first says how many it crafted (it said nothing of them)', async () => {
    const r = comeRig({
      tunnel: true,
      slots: [item('firework_rocket', 2), item('elytra', 1, 0)],
      stocks: [
        {
          name: 'rockets',
          needed: () => false,
          run: () => Promise.resolve(),
          craftFor: () => {
            r.slots[0] = item('firework_rocket', 26);
            return Promise.resolve(24);
          },
        },
      ],
    });
    const out: string[] = [];
    r.cmds.get('fly')!.run({ args: ['0', String(FEET), '300'], sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
    await waitFor(() => (out.some((l) => l.includes('takeoff site')) ? true : undefined));
    expect(out.find((l) => l.includes('takeoff site'))).toMatch(/: walking to a takeoff site for .+ \(crafted 24 rockets from the paper and gunpowder I carry\)$/);
  });
});

// Track FR4 (W3): a trip says the rockets at hand once and at one level: the roofed `!fly`'s warning at the flight
// line's level, as the open one's, and the landing after a warned flight says no `fireworks low`
describe('fly: the rockets said once a trip, at one level (Track FR4)', () => {
  const waitFor = async <T>(f: () => T | undefined): Promise<T | undefined> => {
    for (let i = 0; i < 250; i++) {
      const v = f();
      if (v !== undefined) return v;
      await new Promise((res) => setTimeout(res, 20));
    }
    return undefined;
  };

  it('a !fly from under a roof on 2 rockets walks out and flies: the warning at the flight line`s level (it was verbose), the flight takes it as said', async () => {
    const r = comeRig({ tunnel: true, moves: true, slots: [item('firework_rocket', 2), item('elytra', 1, 0)] });
    const out: string[] = [];
    inScope(newScope('chat', '!fly 0 -60 300'), () => r.cmds.get('fly')!.run({ args: ['0', String(FEET), '300'], sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} }));
    const fly = await waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess));
    expect(fly).toBeDefined();
    const i = r.said.findIndex((l) => /^fly: 2 rockets at hand, under the \d+ I want for this flight/.test(l));
    expect(i).toBeGreaterThanOrEqual(0);
    expect(r.tags[i]).toBe('normal');
    expect(fly!.rocketsSaid).toBe(true);
  });

  it('the open !fly on fewer rockets than its need: the flight takes them as said; on enough: not', async () => {
    const r = comeRig({ slots: [item('firework_rocket', 4), item('elytra', 1, 0)] });
    r.cmds.get('fly')!.run({ args: ['0', String(FEET), '3000'], sender: { kind: 'console' }, reply: () => undefined, line: {} });
    const fly = await waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess && p.rocketsSaid));
    expect(fly?.rocketsSaid).toBe(true);
    const full = comeRig();
    full.cmds.get('fly')!.run({ args: ['0', String(FEET), '300'], sender: { kind: 'console' }, reply: () => undefined, line: {} });
    const plain = await waitFor(() => full.added.find((p): p is FlyProcess => p instanceof FlyProcess));
    expect(plain?.rocketsSaid).toBe(false);
  });
});

// decision 0168: no takeoff that a knock kills; a respawn too far to walk home flies or stays
describe('fly: the takeoff`s health floor and the trip home from far away (decision 0168)', () => {
  const waitFly = async (r: { added: unknown[] }): Promise<FlyProcess | undefined> => {
    for (let i = 0; i < 250 && !r.added.some((p) => p instanceof FlyProcess); i++) await new Promise((res) => setTimeout(res, 20));
    return r.added.find((p): p is FlyProcess => p instanceof FlyProcess);
  };

  it('!come 300 blocks off at 3 health: walked, said why (fleeHealth 8 is the floor); at 20: flown', async () => {
    const r = comeRig({ health: 3 });
    await r.pve.come('Steve');
    expect(r.comes).toEqual(['Steve']);
    expect(r.said).toEqual(['walking to Steve (300 blocks), not flying: health 3.0 is under 8: no takeoff (a knock at the takeoff or the landing would kill)']);
    expect(r.added.some((p) => p instanceof FlyProcess)).toBe(false);
    const ok = comeRig({ health: 20 });
    void ok.pve.come('Steve');
    expect(await waitFly(ok)).toBeDefined();
  });

  it('fleeHealth 0 (never flee): the floor is still the critical health 6', async () => {
    const r = comeRig({ health: 5 });
    r.settings.set('fleeHealth', 0);
    await r.pve.come('Steve');
    expect(r.comes).toEqual(['Steve']);
    expect(r.said[0]).toMatch(/not flying: health 5\.0 is under 6: no takeoff/);
  });

  it('the trip home from farther than walkMax with no elytra: not walked, not said as a walk; `cannot fly` and why', async () => {
    const r = comeRig({ home: { x: 0, y: FEET, z: 9500 }, slots: [item('firework_rocket', 64)] });
    const res = await r.pve.returnHome('respawn', { walkMax: 1000 });
    expect(res).toEqual({ ok: false, reason: 'cannot fly: no elytra (I need one in the inventory or on my back)' });
    expect(r.homes).toEqual([]);
    expect(r.said).toEqual([]);
  });

  it('the trip home from farther than walkMax with the kit: flown as the home return; nearer than walkMax: walked as before', async () => {
    const r = comeRig({ home: { x: 0, y: FEET, z: 1500 } });
    void r.pve.returnHome('respawn', { walkMax: 1000 });
    const fly = await waitFly(r);
    expect(fly).toMatchObject({ name: 'home', kind: 'auto' });
    expect(r.homes).toEqual([]);
    const near = comeRig({ home: { x: 0, y: FEET, z: 300 }, slots: [item('firework_rocket', 64)] });
    expect(await near.pve.returnHome('respawn', { walkMax: 1000 })).toMatchObject({ ok: true });
    expect(near.homes).toEqual(['respawn']);
  });
});

// Track FR5 (docs/dev/flight-kit.md "Part of a trip the elytra does not cover", "Rockets by need"; decisions 0107 and 0083
// addenda): a trip past the elytra's range flies as far as it safely covers and walks the rest, said in one line; the
// flight plans on the burn of the rockets it carries by default
describe('fly: part of a trip the elytra does not cover, the burn of the rockets carried (Track FR5)', () => {
  const waitFor = async <T>(f: () => T | undefined): Promise<T | undefined> => {
    for (let i = 0; i < 400; i++) {
      const v = f();
      if (v !== undefined) return v;
      await new Promise((res) => setTimeout(res, 20));
    }
    return undefined;
  };
  const flyOf = (r: { added: unknown[] }) => waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess));
  const PART_LINE = /^flying (\d+) of the 3000 blocks to (.+) and walking the rest \((\d+) blocks; the elytra has 150 uses left, 30 kept for the landing: enough for about \1; about \d+ rockets of the 64 at hand and \d+ of the elytra's uses\)$/;

  it('!fly 3000 blocks on an elytra with 150 uses: flown to a stop on the straight way (it was refused: `not flying (walk: !goto)`), the split said in one line', async () => {
    const r = comeRig({ slots: [item('firework_rocket', 64), item('elytra', 1, 432 - 150)] });
    const out: string[] = [];
    r.cmds.get('fly')!.run({ args: ['0', String(FEET), '3000'], sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
    const fly = await flyOf(r);
    expect(out.find((l) => l.includes('not flying'))).toBeUndefined();
    expect(fly).toBeDefined();
    // the stop: on the straight way, as far as the elytra covers with its landing and cruise asked again (1 714 at most)
    expect(fly!.target.x).toBeCloseTo(0.5, 5);
    expect(fly!.target.z).toBeGreaterThan(800);
    expect(fly!.target.z).toBeLessThanOrEqual(1714.5);
    expect(fly!.target.label).toBe(`a stop on the way to 0 ${FEET} 3000`);
    const line = r.said.find((l) => l.startsWith('flying '));
    expect(line, String(r.said)).toMatch(PART_LINE);
    const m = PART_LINE.exec(line!)!;
    expect(Number(m[1]) + Number(m[3])).toBe(3000);
    expect(Math.abs(Number(m[1]) - (fly!.target.z - 0.5))).toBeLessThanOrEqual(1);
  });

  it('the trip home the bot makes by itself: a part flight that leaves more than JOB_HOME_MAX to walk is no trip (Track RF62: it stays and says so); the elytra covering the whole trip flies it whole as before', async () => {
    const r = comeRig({ home: { x: 0, y: FEET, z: 3000 }, slots: [item('firework_rocket', 64), item('elytra', 1, 432 - 150)] });
    const res = await r.pve.returnHome('dawn');
    expect(res.ok).toBe(false);
    expect(r.homes).toEqual([]); // not walked
    expect(r.added.some((p) => p instanceof FlyProcess)).toBe(false);
    expect(r.said).toEqual([expect.stringMatching(/^home is 3000 blocks off, too far to walk \(more than 256\); no flight \(the elytra covers about \d+ blocks of the way, and the rest is \d+ blocks of walk\): staying here; !home go walks there$/)]);
    const whole = comeRig({ home: { x: 0, y: FEET, z: 3000 } });
    void whole.pve.returnHome('dawn');
    expect((await flyOf(whole))!.target).toMatchObject({ x: 0.5, z: 3000.5, label: 'home' });
  });

  it('no part worth a flight (30 uses over the limit): refused and, past JOB_HOME_MAX, not walked (Track RF62); a part that leaves more than walkMax to walk after a respawn: not flown', async () => {
    const r = comeRig({ home: { x: 0, y: FEET, z: 3000 }, slots: [item('firework_rocket', 64), item('elytra', 1, 432 - 60)] });
    await r.pve.returnHome('dawn');
    expect(r.homes).toEqual([]);
    expect(r.said).toEqual([expect.stringMatching(/^home is 3000 blocks off, too far to walk \(more than 256\); no flight \(.+\): staying here; !home go walks there$/)]);
    const far = comeRig({ home: { x: 0, y: FEET, z: 3000 }, slots: [item('firework_rocket', 64), item('elytra', 1, 432 - 150)] });
    const res = await far.pve.returnHome('respawn', { walkMax: 1000 });
    expect(res.ok).toBe(false);
    expect((res as { reason?: string }).reason).toMatch(/^cannot fly: the elytra covers about \d+ blocks of the way, and the rest is \d+ blocks of walk$/);
    expect(far.added.some((p) => p instanceof FlyProcess)).toBe(false);
  });

  it('crafted rockets (flight duration 1): the flight plans on their burn, 19 to 31 ticks, with nothing set (it planned on 9 to 21 unless flyKitBurn was set); off on the setting, plain rockets: nothing told', async () => {
    const crafted = { ...item('firework_rocket', 64), flight: 1 };
    const burnOf = (p: FlyProcess | undefined) => (p as unknown as { d: { burn?: () => unknown } } | undefined)?.d.burn?.();
    const r = comeRig({ slots: [crafted, item('elytra', 1, 0)] });
    void r.pve.come('Steve');
    expect(burnOf(await flyOf(r))).toEqual({ min: 19, max: 31, nominal: 25 });
    const off = comeRig({ slots: [crafted, item('elytra', 1, 0)] });
    off.settings.set('flyKitBurn', false);
    void off.pve.come('Steve');
    expect(burnOf(await flyOf(off))).toBeUndefined();
    const plain = comeRig();
    void plain.pve.come('Steve');
    expect(burnOf(await flyOf(plain))).toBeUndefined();
  });
});

// Track XP2 (docs/dev/flight-kit.md "Mending first"; decision 0110, Track XP2 addendum): a trip the elytra does not cover weighs
// flying the part it covers and walking the rest, mending it first at a source near the start and flying it whole, and
// walking; the fastest wins (the mend by 30 s). The mend step is the trip readiness's (a fake here: its price, its run)
describe('fly: mending the elytra first when that beats flying part of the way (Track XP2)', () => {
  const waitFor = async <T>(f: () => T | undefined, n = 400): Promise<T | undefined> => {
    for (let i = 0; i < n; i++) {
      const v = f();
      if (v !== undefined) return v;
      await new Promise((res) => setTimeout(res, 20));
    }
    return undefined;
  };
  const flyOf = (r: { added: unknown[] }) => waitFor(() => r.added.find((p): p is FlyProcess => p instanceof FlyProcess));
  /**
   * The mend step's fake: a mend of 80 points (160 uses) priced at `seconds`; its run mends the elytra in slot 1 to full,
   * or (`hold`) waits until the trip is stopped.
   */
  const mendStock = (seconds: number, o: { hold?: boolean; part?: number } = {}) => {
    const s = {
      asked: [] as number[],
      uses: [] as (number | undefined)[],
      runs: 0,
      slots: undefined as (ItemStack | null)[] | undefined,
      name: 'mend' as const,
      needed: () => false,
      run: () => Promise.resolve(),
      tripMend: (distance: number, uses?: number) => {
        s.asked.push(Math.round(distance));
        s.uses.push(uses);
        const best = { kind: 'fish' as const, ppm: 14, setupS: 12, cap: 900, what: 'fishing at the water 6 blocks off', points: 80, seconds, rate: (80 / seconds) * 60 };
        return { need: { points: 80, piece: 'elytra', left: 150, max: 432, critical: true, why: 'trip' as const }, best, until: 310, part: o.part ?? 1714 };
      },
      mendFor: async (_m: unknown, alive: () => boolean) => {
        s.runs++;
        if (o.hold) {
          while (alive()) await new Promise((res) => setTimeout(res, 10));
          return { ok: false, reason: 'stopped' };
        }
        s.slots![1] = item('elytra', 1, 0);
        return { ok: true };
      },
    };
    return s;
  };
  const rigWith = (stock: ReturnType<typeof mendStock>, uses = 150, home?: { x: number; y: number; z: number }) => {
    const r = comeRig({ slots: [item('firework_rocket', 64), item('elytra', 1, 432 - uses)], stocks: [stock], ...(home ? { home } : {}) });
    stock.slots = r.slots;
    return r;
  };
  const flyCmd = (r: ReturnType<typeof comeRig>, out: string[]) => r.cmds.get('fly')!.run({ args: ['0', String(FEET), '3000'], sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
  const MEND_LINE = /^mending the elytra first \(about 2 min of fishing for 160 uses\), then flying the 3000 blocks: about 4 min against \d+ min flying \d+ and walking the rest$/; // (Track FR8: the part is priced with its stop's way down)

  it('!fly 3000 blocks on 150 uses, a mend near that beats the part by minutes: mended first (said up front), then flown whole (it flew 1714 and walked the rest)', async () => {
    const stock = mendStock(120);
    const r = rigWith(stock);
    const out: string[] = [];
    flyCmd(r, out);
    const fly = await flyOf(r);
    expect(stock.runs).toBe(1);
    expect(r.said.find((l) => l.startsWith('mending the elytra first')), String(r.said)).toMatch(MEND_LINE);
    expect(fly!.target).toMatchObject({ x: 0.5, z: 3000.5 }); // the whole trip, not a stop on the way
    expect(r.said.some((l) => /^flying \d+ of the 3000 blocks/.test(l))).toBe(false);
    // the mend is sized to the whole flight's ask (the goal held over, the cruise planned), not the first ask's: a mend to
    // the first stopped short of the takeoff's ask on bds-farm (176 against 203) and the trip flew a part
    expect(stock.uses[0]).toBeGreaterThan(tripCover(150, 30, 3000).need);
  });

  it('the same trip with mending far slower: the part is flown as before and nothing is mended (the mend was priced)', async () => {
    const stock = mendStock(400);
    const r = rigWith(stock);
    flyCmd(r, []);
    const fly = await flyOf(r);
    expect(stock.asked).toContain(3000);
    expect(stock.runs).toBe(0);
    expect(fly!.target.z).toBeLessThanOrEqual(1714.5);
    expect(r.said.find((l) => l.startsWith('flying '))).toMatch(/^flying \d+ of the 3000 blocks to .+ and walking the rest/);
  });

  it('no part worth a flight (60 uses): a quick mend near is taken (`!fly` said `(walk: !goto)`), a slow one is not', async () => {
    const quick = mendStock(120, { part: 0 });
    const r = rigWith(quick, 60);
    flyCmd(r, []);
    expect((await flyOf(r))!.target).toMatchObject({ z: 3000.5 });
    expect(r.said.find((l) => l.startsWith('mending the elytra first'))).toMatch(/against \d+ min walking$/);
    const slow = mendStock(900, { part: 0 });
    const s = rigWith(slow, 60);
    const out: string[] = [];
    flyCmd(s, out);
    await waitFor(() => (out.length ? true : undefined));
    expect(out[0]).toMatch(/\(walk: !goto\)$/);
    expect(slow.runs).toBe(0);
  });

  it('a walk (the !goto trip) mends first the same way', async () => {
    const stock = mendStock(120);
    const r = rigWith(stock);
    void (r.pve as unknown as { walk(g: Goal, o: object, l: string): Promise<SkillResult> }).walk({ type: 'block', p: { x: 0, y: FEET, z: 3000 } }, {}, 'walking to 0 -60 3000');
    const fly = await flyOf(r);
    expect(stock.runs).toBe(1);
    expect(r.said.some((l) => MEND_LINE.test(l))).toBe(true);
    expect(fly!.target).toMatchObject({ z: 3000.5 });
  });

  it('a stop during the mend ends the trip: no flight after it, no walk', async () => {
    const stock = mendStock(120, { hold: true });
    const r = rigWith(stock);
    flyCmd(r, []);
    await waitFor(() => (stock.runs > 0 ? true : undefined));
    expect(stock.runs).toBe(1);
    const lines = (r.pve as unknown as { tripStop(): string[] }).tripStop();
    expect(lines).toEqual(['the trip to 0 -60 3000 (mending the elytra first)']);
    await new Promise((res) => setTimeout(res, 300));
    expect(r.added.some((p) => p instanceof FlyProcess)).toBe(false);
    expect(r.walks).toEqual([]);
  });

  it('the trips home never mend first: after a respawn (it may be in danger) nor at dawn', async () => {
    const stock = mendStock(120);
    const far = rigWith(stock, 150, { x: 0, y: FEET, z: 3000 });
    await far.pve.returnHome('respawn', { walkMax: 1000 });
    const dawn = rigWith(stock, 150, { x: 0, y: FEET, z: 3000 });
    void dawn.pve.returnHome('dawn');
    await flyOf(dawn);
    expect(stock.asked).toEqual([]);
    expect(stock.runs).toBe(0);
  });
});
