// docs/dev/pve.md "Dodging on real ground", decision 0079 addendum (Track M16): the dodge on a hillside and on a narrow
// ledge. What fell on bds-gaunt (gaunt-dodge, bare, mobDodge on):
//   - a hillside: the dodge took level cells only, so across a slope of 1 in 2 it had none and ran straight out along the
//     slope to its side edge; there arrows and the flight on foot put it over. Now it walks the hillside's steps (a step
//     down that does not hurt, a block up with a jump), and a push line counts the drops it crosses with the push's lift;
//   - a ledge 1 wide: with the shooter at its end and its end behind, no heading was safe and the body stood where the
//     arrows pushed it over the end; with the shooter to its side, every way along kept the edge on the push line. Now
//     the dodge walks to the nearest place where no arrow can push it over an edge (one out of sight a little farther).
import { describe, expect, it } from 'vitest';
import { dodgeStep, EDGE_MARGIN, groundAt, PUSH_LIFT, pushSafe, refuge, RUN_CARRY, safeHeading } from '../../../src/skills/combat/dodge.ts';
import { fallDamage } from '../../../src/skills/fall/damage.ts';
import { fallPolicy, HOSTILE_FALL_RESERVE } from '../../../src/skills/fall/policy.ts';
import type { TerrainClass } from '../../../src/skills/terrain/classify.ts';
import { DODGE_HIT_MS, PveController } from '../../../src/tasks/pve.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { EntityInfo, Vec3 } from '../../../src/world/types.ts';
import { FlatGrid } from './combat-fakes.ts';
import { HeightGrid } from './ground-fakes.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './pve-fakes.ts';

const F = -60;
const me: Vec3 = { x: 0.5, y: F, z: 0.5 };
const dirOf = (yaw: number) => ({ x: -Math.sin((yaw * Math.PI) / 180), z: Math.cos((yaw * Math.PI) / 180) });
const archer = (x: number, z: number, y = F) => ({ pos: { x, y, z }, kind: 'archer' as const });

describe('the hillside: the dodge walks its steps (dodge.ts groundAt)', () => {
  /** The ground rising a block every 2 towards +z (the feet at F on z 0 and 1). */
  const slope = new HeightGrid((_x, z) => F + Math.floor(z / 2));

  it('groundAt: the same level, a step down, a block up (with up), a wall, a drop too deep', () => {
    expect(groundAt(slope, 0.5, F, 1.5, false, 3)).toMatchObject({ y: F, drop: 0 });
    expect(groundAt(slope, 0.5, F, -0.5, false, 3)).toMatchObject({ y: F - 1, drop: 1 });
    expect(groundAt(slope, 0.5, F, 2.5, true, 3)).toMatchObject({ y: F + 1, drop: 0 });
    expect(groundAt(slope, 0.5, F, 2.5, false, 3)).toBe('wall');
    expect(groundAt(slope, 0.5, F, 4.5, true, 3)).toBe('wall'); // 2 up
    const cliff = new HeightGrid((x) => (x < -1 ? F - 4 : F));
    expect(groundAt(cliff, -1.5, F, 0.5, false, 3)).toBeUndefined();
    expect(groundAt(cliff, -1.5, F, 0.5, false, 4)).toMatchObject({ y: F - 4, drop: 4 });
  });

  it('an archer level with the bot along the slope: across it, up and down, not straight out along it', () => {
    const sh = [archer(12.5, 0.5)];
    const down = dodgeStep({ me, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: slope })!;
    const up = dodgeStep({ me, shooters: sh, dir: -1, inFlight: true, sinceFlip: 0, grid: slope })!;
    for (const s of [down, up]) expect(Math.abs(dirOf(s.yaw).z)).toBeGreaterThan(0.7);
    expect(Math.sign(dirOf(down.yaw).z)).toBe(-Math.sign(dirOf(up.yaw).z));
    // up the slope the block 1.6 ahead is jumped onto; down it nothing is
    expect(dirOf(up.yaw).z > 0 ? up.jump : down.jump).toBe(true);
    expect(dirOf(up.yaw).z > 0 ? down.jump : up.jump).toBe(false);
    for (const s of [down, up]) expect(s.refuge).toBeUndefined();
  });

  it('no room for the jump (a roof 2 over the feet): that way is shut', () => {
    class Roofed extends HeightGrid {
      override cls(x: number, y: number, z: number): TerrainClass | undefined {
        return y === F + 2 ? ({ name: 'stone', boxes: [[0, 0, 0, 1, 1, 1]], top: 1, floor: true } as unknown as TerrainClass) : super.cls(x, y, z);
      }
    }
    const roofed = new Roofed((_x, z) => F + Math.floor(z / 2));
    const s = dodgeStep({ me, shooters: [archer(12.5, 0.5)], dir: -1, inFlight: true, sinceFlip: 0, grid: roofed })!;
    expect(dirOf(s.yaw).z).toBeLessThan(0); // down, the way it can go
  });

  it('pushSafe counts the drops a push crosses, with its lift: a slope of 1 in 2 or 1 in 1 is safe, steps of 2 are not', () => {
    expect(PUSH_LIFT).toBeGreaterThan(0);
    // a push down a slope of 1 in 2 (before: any step down was an edge, and the dodge drifted off every hillside)
    expect(pushSafe(slope, me, 0, -1)).toBe(true);
    const steps1 = new HeightGrid((_x, z) => F + Math.min(0, z));
    expect(pushSafe(steps1, me, 0, -1)).toBe(true); // 2 blocks down within the margin, 3 with the lift: no harm
    const steps2 = new HeightGrid((_x, z) => F + 2 * Math.min(0, z));
    expect(pushSafe(steps2, me, 0, -1)).toBe(false); // 4 blocks down: a fall that hurts
    expect(fallDamage(4)).toBeGreaterThan(0);
    // a ditch 1 deep with ground past it (before: an edge)
    const ditch = new HeightGrid((x) => (x === -1 ? F - 1 : F));
    expect(pushSafe(ditch, me, -1, 0)).toBe(true);
    // a drop of 3 behind: harmless walked off, not with a push's lift (on bds-gaunt such a push cost 1 health)
    const three = new HeightGrid((x) => (x < -1 ? F - 3 : F));
    expect(pushSafe(three, me, -1, 0)).toBe(false);
    // a wall 2 high stops the push; a block 1 high does not (the push carries the body onto it), a drop of 4 past it
    const wall = new HeightGrid((x) => (x === -1 ? F + 2 : x < -1 ? F - 4 : F));
    expect(pushSafe(wall, me, -1, 0)).toBe(true);
    const kerb = new HeightGrid((x) => (x === -1 ? F + 1 : x < -1 ? F - 4 : F));
    expect(pushSafe(kerb, me, -1, 0)).toBe(false);
    expect(EDGE_MARGIN).toBe(2.5);
  });

  it('the flight\'s run by hand takes a step down that does not hurt (it turned off it before)', () => {
    const g = new HeightGrid((x) => (x < -1 ? F - 1 : F));
    expect(safeHeading(g, me, -1, 0)).toEqual({ x: -1, z: 0 });
    const cliff = new HeightGrid((x) => (x < -1 ? F - 4 : F));
    expect(Math.abs(safeHeading(cliff, me, -1, 0)!.z)).toBeGreaterThan(0.8);
  });
});

describe('the narrow ledge: to the nearest place no arrow pushes the body off (dodge.ts refuge)', () => {
  it('a ledge 1 wide along the line of fire, its end within the margin behind: back in along it (before: no dodge, the body stood at the end)', () => {
    const ledge = new HeightGrid((x, z) => (z === 0 && x >= -1 ? F : undefined));
    const sh = [archer(12.5, 0.5)];
    for (const dir of [1, -1] as const) {
      const s = dodgeStep({ me, shooters: sh, dir, inFlight: true, sinceFlip: 0, grid: ledge })!;
      expect(s).toBeDefined();
      expect(s.refuge).toBe(true);
      expect(dirOf(s.yaw).x).toBeGreaterThan(0.9);
    }
    // at the place (the end 3 behind): it stands, or runs out along the ledge while the margin holds
    const at = { x: 1.5, y: F, z: 0.5 };
    const r = refuge(ledge, at, sh)!;
    expect(r.stand).toBe(true);
    const s = dodgeStep({ me: { x: 2.5, y: F, z: 0.5 }, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: ledge })!;
    expect(dirOf(s.yaw).x).toBeLessThan(-0.9); // straight out, the end still 3.5 off
  });

  it('a ledge 1 wide off a plateau with the archer to its side: off the ledge onto the plateau, either way across (before: along the ledge, the push over its edge)', () => {
    // the ledge x 0..10 at z 0, the plateau x -12..-1
    const g = new HeightGrid((x, z) => (x <= -1 && x >= -12 && Math.abs(z) <= 10 ? F : z === 0 && x >= 0 && x <= 10 ? F : undefined));
    const at = { x: 5.5, y: F, z: 0.5 };
    const sh = [archer(5.5, 12.5)];
    for (const dir of [1, -1] as const) {
      const s = dodgeStep({ me: at, shooters: sh, dir, inFlight: true, sinceFlip: 0, grid: g })!;
      expect(s.refuge).toBe(true);
      expect(dirOf(s.yaw).x).toBeLessThan(-0.9);
    }
    expect(refuge(g, at, sh)!.to.x).toBeLessThan(0);
    // with ground 8 below and a budget for the drop: still the plateau (a way on without a fall comes first)
    const low = new HeightGrid((x, z) => (x <= -1 && x >= -12 && Math.abs(z) <= 10 ? F : z === 0 && x >= 0 && x <= 10 ? F : F - 8));
    const r = refuge(low, at, sh, { hp: 12, factor: 1 })!;
    expect(r.leave).toBe(false);
    expect(r.to.x).toBeLessThan(0);
  });

  it('a dead end 1 wide with the archer at its end: off the ledge when the fall policy budget pays the drop, else held back from the end', () => {
    // the ledge x >= -1 at z 0, the ground 8 below everywhere else
    const g = new HeightGrid((x, z) => (z === 0 && x >= -1 ? F : F - 8));
    const sh = [archer(12.5, 0.5)];
    const s = dodgeStep({ me, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: g, leave: { hp: 12, factor: 1 } })!;
    expect(s.refuge).toBe(true);
    expect(s.leave).toBe(true);
    expect(Math.abs(dirOf(s.yaw).z)).toBeGreaterThan(0.9); // off the side, down to where it can cross again
    expect(refuge(g, me, sh, { hp: 12, factor: 1 })!.to.y).toBe(F - 8);
    // a budget that does not pay for 8 blocks (or none): held back from the end, in the line of fire
    expect(fallDamage(8)).toBeGreaterThan(3);
    for (const leave of [{ hp: 3, factor: 1 }, undefined]) {
      const h = dodgeStep({ me, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: g, ...(leave ? { leave } : {}) })!;
      expect(h.leave).toBeUndefined();
      expect(dirOf(h.yaw).x).toBeGreaterThan(0.9);
    }
  });

  it('running out along a push line keeps the margin from RUN_CARRY on (the own speed of the run adds to the push)', () => {
    expect(RUN_CARRY).toBeGreaterThan(0.5);
    const g = new HeightGrid((x, z) => (z === 0 && x >= -2 ? F : undefined));
    const sh = [archer(12.5, 0.5)];
    // the margin holds where the body stands (the end 3.2 behind) but not a block on: no run out (before: straight out)
    const s = dodgeStep({ me: { x: 1.2, y: F, z: 0.5 }, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: g });
    expect(s === undefined || dirOf(s.yaw).x > -0.5).toBe(true);
    // the end 4.5 behind: out it runs
    expect(dirOf(dodgeStep({ me: { x: 2.5, y: F, z: 0.5 }, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: g })!.yaw).x).toBeLessThan(-0.9);
  });

  it('a place out of the archer\'s sight a few steps past the nearest that keeps the margin is taken instead', () => {
    // the ledge x -1..20 at z 0, a niche x 0..3 at z 1 behind a wall 2 high at x 4
    const g = new HeightGrid((x, z) => (z === 0 && x >= -1 ? F : z === 1 && x >= 0 && x <= 3 ? F : z === 1 && x === 4 ? F + 2 : undefined));
    const sh = [archer(12.5, 0.5)];
    const s = dodgeStep({ me, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: g })!;
    expect(s.refuge).toBe(true);
    const r = refuge(g, me, sh)!;
    expect(r.to.z).toBe(1);
    expect(r.to.x).toBeGreaterThanOrEqual(2);
  });

  it('no place that keeps the margin within reach: no dodge (the ordinary flight)', () => {
    const g = new HeightGrid((x, z) => (z === 0 && x >= -1 && x <= 0 ? F : undefined));
    expect(dodgeStep({ me, shooters: [archer(12.5, 0.5)], dir: 1, inFlight: true, sinceFlip: 0, grid: g })).toBeUndefined();
  });
});

describe('a shooter the map hides that hit the bot is dodged (PveController.dodgeShooters, DODGE_HIT_MS)', () => {
  it('a skeleton behind the ground the eye of the bot cannot see past: not dodged; one that hit it within 3 s: dodged', () => {
    const src = new FakeSource();
    const loop = new FakeLoop();
    loop.pos = { ...me };
    const ents = new Map<bigint, EntityInfo>();
    const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
    const g = new FlatGrid();
    for (let z = -3; z <= 3; z++) for (let y = F; y <= F + 3; y++) g.add(5, y, z); // a rise between
    Object.assign(mover.nav, { grid: g });
    const pve = new PveController({ source: src, world: { entities: ents, inventory: new Inventory(() => null, () => 1n), self: { runtimeId: 1n, health: 20 } }, loop, skills: mover, home: () => undefined, shelter: () => undefined, inactive: () => false, options: { guard: { on: false, radius: 16 } } });
    src.emit('start_game', { entity_id: -42n });
    src.emit('set_health', { health: 20 });
    pve.settings.set('mobDodge', true);
    ents.set(7n, mob(7n, 'minecraft:skeleton', { x: 10.5, y: F, z: 0.5 }));
    expect(pve.dodgeShooters(me)).toEqual([]);
    pve.mobs.hitAt.set(7n, performance.now() - 1000);
    expect(pve.dodgeShooters(me).map((s) => s.kind)).toEqual(['archer']);
    pve.mobs.hitAt.set(7n, performance.now() - DODGE_HIT_MS - 500);
    expect(pve.dodgeShooters(me)).toEqual([]);
    pve.dispose();
  });
});

describe('what a drop off a ledge may cost (PveController.dodgeLeave)', () => {
  it('the budget of the fall policy once no hostile is near, less its reserve for one: at full health the 8-block drop, at 11 none', () => {
    const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
    const pve = new PveController({ source: new FakeSource(), world: { entities: new Map(), inventory: new Inventory(() => null, () => 1n), self: { runtimeId: 1n, health: 20 } }, loop: new FakeLoop(), skills: mover, home: () => undefined, shelter: () => undefined, inactive: () => false, options: { guard: { on: false, radius: 16 } } });
    const at = (health: number): ReturnType<typeof fallPolicy> => fallPolicy({ enabled: true, health, healthKnown: true, absorption: 0, margin: 8, epf: 0, burning: false, hostileDistance: 12, bucket: false, clutchOn: false, waterWorks: true, clutchMax: 20 });
    let health = 20;
    Object.assign(mover.nav, { fallPolicy: () => at(health) });
    expect(pve.dodgeLeave()).toEqual({ hp: 20 - 8 - HOSTILE_FALL_RESERVE, factor: 1 });
    expect(fallDamage(8)).toBeLessThanOrEqual(pve.dodgeLeave()!.hp); // the ledge's drop at full health
    health = 11; // the cave mouth's drop at 11 health would have landed at 5
    expect(pve.dodgeLeave()).toBeUndefined();
    Object.assign(mover.nav, { fallPolicy: () => undefined }); // long falls off
    health = 20;
    expect(pve.dodgeLeave()).toBeUndefined();
    pve.dispose();
  });
});
