// decision 0154 addendum and decision 0168: a build never starves. The pure rules: the food a round takes at home
// (wherever the site is), the build's food step between two steps (a food round, an alert, a stop before starving to
// death), the takeoff's health floor, and the line a respawn too far to walk home says. The controller's side is in
// build-commands.test.ts "food through a build", the flight's in fly.test.ts "the takeoff's health floor".
import { describe, expect, it } from 'vitest';
import { buildFoodStep, homeFoodPoints, homeFoodTakes, STARVE_STOP_WHY, type BuildFoodNow } from '../../../src/skills/build/food.ts';
import { TAKEOFF_HEALTH_MIN, takeoffHealthFloor, takeoffHealthWhy } from '../../../src/skills/fly/health.ts';
import { RESPAWN_WALK_MAX, respawnFarLine } from '../../../src/tasks/respawn.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import type { FlightController } from '../../../src/skills/fly/controller.ts';
import type { FlightKitOps } from '../../../src/skills/fly/kitops.ts';
import { FlyProcess, type FlyDeps } from '../../../src/tasks/process/fly.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';

const now = (o: Partial<BuildFoodNow> = {}): BuildFoodNow => ({ points: 40, min: 10, stock: 40, bar: 20, health: 20, homeFood: 240, roundOk: true, ...o });

describe('the food a round takes at home (decision 0154 addendum)', () => {
  it('under foodStock: the best food first, to twice the stock; the bad and the precious kinds never', () => {
    const home = new Map([
      ['golden_carrot', 160],
      ['bread', 64],
      ['rotten_flesh', 64],
      ['golden_apple', 3],
    ]);
    expect(homeFoodTakes({ points: 0, stock: 40, homeFood: home })).toEqual({ golden_carrot: 14 });
    expect(homeFoodPoints(home)).toBe(160 * 6 + 64 * 5);
    expect(homeFoodPoints(new Map([['rotten_flesh', 64]]))).toBe(0);
  });
});

describe('the build`s food step (decision 0154 addendum)', () => {
  it('enough carried (loose and boxed alike): nothing', () => {
    expect(buildFoodStep(now())).toBeUndefined();
    expect(buildFoodStep(now({ points: 10 }))).toBeUndefined();
  });

  it('under foodMin with food at home: a food round; with none at home or a round that came back empty: an alert', () => {
    expect(buildFoodStep(now({ points: 6 }))).toEqual({ kind: 'round', why: '6 food points carried (under foodMin 10)' });
    expect(buildFoodStep(now({ points: 6, homeFood: 0 }))).toEqual({ kind: 'alert', why: '6 food points carried (under foodMin 10), and the home chests hold no food' });
    expect(buildFoodStep(now({ points: 6, roundOk: false }))).toEqual({ kind: 'alert', why: '6 food points carried (under foodMin 10), and the last trip home for food brought none' });
    // a plain run makes no trip home: the alert says so
    expect(buildFoodStep(now({ points: 6, roundOk: false, noRounds: 'this build makes no trip home for food' }))).toEqual({ kind: 'alert', why: '6 food points carried (under foodMin 10), and this build makes no trip home for food' });
  });

  it('foodMin 0 or foodStock 0: no food step (a job never stops for food)', () => {
    expect(buildFoodStep(now({ points: 0, min: 0 }))).toBeUndefined();
    expect(buildFoodStep(now({ points: 0, stock: 0 }))).toBeUndefined();
  });

  it('starving at critical health with no food carried: a food round when home has food, else the stop; foodStock 0 too', () => {
    const starving = { points: 0, bar: 0, health: 5 };
    expect(buildFoodStep(now(starving))).toEqual({ kind: 'round', why: 'starving at health 5.0 with no food carried' });
    expect(buildFoodStep(now({ ...starving, homeFood: 0 }))).toEqual({ kind: 'stop', why: STARVE_STOP_WHY });
    expect(buildFoodStep(now({ ...starving, roundOk: false, stock: 0, min: 0 }))).toEqual({ kind: 'stop', why: STARVE_STOP_WHY });
    expect(STARVE_STOP_WHY).toBe('starving with no food at home or carried: put food in a home chest and !build resume');
  });

  it('starving over critical health, or at critical health with food carried or the bar not empty: no stop', () => {
    expect(buildFoodStep(now({ points: 0, bar: 0, health: 7, homeFood: 0, min: 0 }))).toBeUndefined();
    expect(buildFoodStep(now({ points: 8, bar: 0, health: 5, homeFood: 0, min: 0 }))).toBeUndefined();
    expect(buildFoodStep(now({ points: 0, bar: 3, health: 5, homeFood: 0, min: 0 }))).toBeUndefined();
    // the health or the bar unknown: no stop
    expect(buildFoodStep(now({ points: 0, bar: undefined, health: 5, homeFood: 0, min: 0 }))).toBeUndefined();
    expect(buildFoodStep(now({ points: 0, bar: 0, health: undefined, homeFood: 0, min: 0 }))).toBeUndefined();
  });
});

describe('the takeoff`s health floor (decision 0168)', () => {
  it('the floor is fleeHealth, never under the critical health', () => {
    expect(TAKEOFF_HEALTH_MIN).toBe(6);
    expect(takeoffHealthFloor(8)).toBe(8);
    expect(takeoffHealthFloor(12)).toBe(12);
    expect(takeoffHealthFloor(0)).toBe(6);
  });

  it('under it: refused with why; at it, over it or unknown: none', () => {
    expect(takeoffHealthWhy(0.78, 8)).toBe('health 0.8 is under 8: no takeoff (a knock at the takeoff or the landing would kill)');
    expect(takeoffHealthWhy(3, 0)).toBe('health 3.0 is under 6: no takeoff (a knock at the takeoff or the landing would kill)');
    expect(takeoffHealthWhy(8, 8)).toBeUndefined();
    expect(takeoffHealthWhy(20, 8)).toBeUndefined();
    expect(takeoffHealthWhy(undefined, 8)).toBeUndefined();
  });
});

describe('a FlyProcess under the floor ends before anything is moved (decision 0168)', () => {
  /** A flight on the ground with no kit at all: past the health, it ends on the kit. */
  const deps = (health: number | undefined, moved: string[]): FlyDeps => ({
    controller: { active: false, flight: undefined } as unknown as FlightController,
    kitOps: new Proxy({}, { get: (_t, k) => () => (moved.push(String(k)), Promise.resolve({ ok: true, taken: 0 })) }) as unknown as FlightKitOps,
    inventory: { slots: [], selected: 0, window: () => undefined } as unknown as FlyDeps['inventory'],
    memory: () => ({}),
    settings: new RuntimeSettings(),
    position: () => ({ x: 0.5, y: -60, z: 0.5 }),
    skyTop: () => -61,
    cell: () => false,
    say: () => undefined,
    health: () => health,
    waitTicks: () => Promise.resolve(),
  });
  const run = async (health: number | undefined, flee = false) => {
    const moved: string[] = [];
    const pm = new ProcessManager();
    const p = new FlyProcess({ x: 300.5, z: 0.5, top: -60, half: 1, label: 'home' }, deps(health, moved), flee ? { flee: true } : {});
    pm.add(p);
    for (let i = 0; i < 5; i++) pm.tick();
    return { r: await p.result, moved };
  };

  it('at 3 health: `fly: health 3.0 is under 8 ...`, nothing moved; at 20 or unknown: on to the kit; a flee: never for health', async () => {
    const low = await run(3);
    expect(low.r.ok).toBe(false);
    expect(low.r.reason).toBe('fly: health 3.0 is under 8: no takeoff (a knock at the takeoff or the landing would kill)');
    expect(low.moved).toEqual([]);
    for (const h of [20, undefined]) expect((await run(h)).r.reason).not.toMatch(/^fly: health /);
    expect((await run(3, true)).r.reason).not.toMatch(/^fly: health /);
  });
});

describe('a respawn far from home (decision 0168)', () => {
  it('the walk bound and the line', () => {
    expect(RESPAWN_WALK_MAX).toBe(1000);
    expect(respawnFarLine(9512.4, 'no elytra (I need one in the inventory or on my back)')).toBe('I respawned 9512 blocks from home and cannot fly: no elytra (I need one in the inventory or on my back); I stay here (bring me an elytra and rockets, or !home go to walk)');
  });
});
