/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track FR4 (the Realm check, round 9): a glide out of rockets that came down on ground the flight did not see is an
// out-of-rockets end (F3), no automatic eat during a takeoff or a glide (F5), the walk's time under a minute in
// seconds (W1), `!status` names the trip a flight in the air is for (W2), a trip says its rockets once (W3, fly.test.ts
// "Track FR4"), the elytra swapped in after the flight's line is said (W4), the walk out under open sky asks the
// takeoff-site search once and walks half a step or more a leg (W10).
import { describe, expect, it } from 'vitest';
import { statusNow } from '../../../src/chat/commands-nav.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import type { FlightController } from '../../../src/skills/fly/controller.ts';
import { spareOnLine } from '../../../src/skills/fly/kit.ts';
import { walkTimeSaid } from '../../../src/skills/fly/plan.ts';
import { legScan } from '../../../src/skills/fly/sites.ts';
import { autoEatBlocked } from '../../../src/skills/survival/index.ts';
import { FlightProcess, FlyProcess, type FlyDeps, type FlyTarget } from '../../../src/tasks/process/fly.ts';
import { ProcessManager, type Process } from '../../../src/tasks/process/manager.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { FEET, flyTrip } from './fly-trip.ts';

describe('F3: a glide out of rockets that came down short is an out-of-rockets end (brain.ts outcome)', () => {
  // ground 6 high from z 150 on that the flight does not see (columns not loaded in its model, as the ledge under an
  // eave the Realm's model put 8 blocks under its column's top): the glide out of rockets sets down on it gently,
  // nothing in the flight ended it (base: `landed_off`, told as `fly: missed ...`, its 1 200-block walk unsaid)
  const blind = (rockets: number) =>
    flyTrip({ dist: 1500, up: 0, half: 2, rockets, extra: [{ from: { x: -300, y: FEET, z: 150 }, to: { x: 300, y: FEET + 5, z: 1400 }, solid: true }], unknown: (_x, z) => z >= 150 && z <= 1400 });

  it('1 rocket, 1 500 blocks: down 1 200 short with none left: `no_rockets`, where it stands and why kept', () => {
    const r = blind(1);
    expect(r.rockets).toBe(1);
    expect(r.hits).toBe(0);
    expect(r.end).toMatchObject({ ok: false, reason: 'no_rockets' });
    expect((r.end as { off: number }).off).toBeGreaterThan(1000);
    expect((r.end as { landedAt: { y: number } }).landedAt.y).toBe(FEET + 6);
  });

  it('2 rockets: the same', () => {
    expect(blind(2).end).toMatchObject({ ok: false, reason: 'no_rockets' });
  });

  it('controls: rockets enough flies there; a flight on the plain out of rockets ended by the cruise stays `no_rockets`', () => {
    expect(blind(64).end).toMatchObject({ ok: true });
    expect(flyTrip({ dist: 1500, up: 0, half: 2, rockets: 1 }).end).toMatchObject({ ok: false, reason: 'no_rockets' });
  });
});

describe('F5: no automatic eat during a takeoff or a glide', () => {
  const base = { fighting: false, health: 20, busy: false, walking: false, urgent: false };
  it('in the air: never, urgent or not; readied: only an urgent one; no flight: as before', () => {
    expect(autoEatBlocked({ ...base, flight: 'air' })).toBe(true);
    expect(autoEatBlocked({ ...base, urgent: true, flight: 'air' })).toBe(true);
    expect(autoEatBlocked({ ...base, flight: 'prepare' })).toBe(true);
    expect(autoEatBlocked({ ...base, urgent: true, flight: 'prepare' })).toBe(false);
    expect(autoEatBlocked(base)).toBe(false);
    expect(autoEatBlocked({ ...base, walking: true })).toBe(true);
    expect(autoEatBlocked({ ...base, walking: true, urgent: true })).toBe(false);
    expect(autoEatBlocked({ ...base, fighting: true })).toBe(true);
    expect(autoEatBlocked({ ...base, fighting: true, health: 5 })).toBe(false);
  });

  /** A FlyProcess with the elytra and 64 rockets on flat open ground: the takeoff is the controller's flyTo. */
  function rig(eatingTicks: number) {
    const item = (name: string, count = 1): ItemStack => ({ name, count, networkId: 1, metadata: 0 });
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[0] = item('firework_rocket', 64);
    const armour: (ItemStack | null)[] = [null, item('elytra'), null, null];
    const inv = { slots, selected: 0, rawItem: () => undefined, window: (id: number) => (id === 120 ? { slots: armour } : undefined), freeSlots: () => [] };
    const calls: string[] = [];
    let eating = eatingTicks;
    const controller = { active: false, flyTo: () => (calls.push('flyTo'), new Promise(() => undefined)), status: () => ({ active: false }) };
    const deps: FlyDeps = {
      controller: controller as unknown as FlightController,
      kitOps: {
        rocketsToHotbar: async () => ({ ok: true }),
        wearElytra: async () => ({ ok: true }),
        wearChestplate: async () => ({ ok: true }),
      } as unknown as FlyDeps['kitOps'],
      inventory: inv,
      memory: () => ({}),
      settings: new RuntimeSettings(),
      position: () => ({ x: 0.5, y: FEET, z: 0.5 }),
      skyTop: () => FEET - 1,
      cell: (_x, y) => y < FEET,
      say: () => undefined,
      eating: () => {
        const now = eating > 0;
        calls.push(now ? 'eating' : 'not eating');
        return now;
      },
      waitTicks: async (n) => {
        eating -= n;
      },
    };
    const target: FlyTarget = { x: 0.5, z: 300.5, top: FEET, half: 1, label: 'the goal' };
    const p = new FlyProcess(target, deps);
    const pm = new ProcessManager();
    pm.add(p);
    pm.tick();
    return { calls };
  }
  const flown = async (calls: string[]): Promise<void> => {
    for (let i = 0; i < 300 && !calls.includes('flyTo'); i++) await new Promise((r) => setTimeout(r, 10));
  };

  it('a bite under way: the takeoff waits for it to end (base: the takeoff went on beside it)', async () => {
    const { calls } = rig(3);
    await flown(calls);
    expect(calls.slice(-5)).toEqual(['eating', 'eating', 'eating', 'not eating', 'flyTo']);
  });

  it('no bite: the takeoff at once', async () => {
    const { calls } = rig(0);
    await flown(calls);
    expect(calls).toEqual(['not eating', 'flyTo']);
  });
});

describe('W1: the walk`s time a flight line says', () => {
  it('seconds under a minute (to 5 s), minutes from one up', () => {
    expect(walkTimeSaid(65)).toBe('~10 s'); // (base: `~0 min`)
    expect(walkTimeSaid(10)).toBe('~5 s');
    expect(walkTimeSaid(300)).toBe('~55 s');
    expect(walkTimeSaid(420)).toBe('~1 min');
    expect(walkTimeSaid(4031)).toBe('~12 min');
  });
});

describe('W2: `!status` while a trip flies names the trip (commands-nav.ts statusNow)', () => {
  const tripLine = 'flying to rc2: cruise, 3000 blocks left, 40 rockets';
  const trip = { name: 'fly', kind: 'user', status: () => ({ line: tripLine }) } as unknown as Process;
  const pmOf = (active: Process) => ({ active, paused: false, stack: () => [{ name: 'fly', kind: 'user' as const, priority: 50, state: 'paused' as const, held: false, line: tripLine, etaS: undefined }] });

  it('the flight in the air for a `!goto`: the trip`s line, by who typed it, and not again as next', () => {
    const c = { active: true, status: () => ({ active: true, phase: 'cruise', distance: 3000, rockets: 40 }) } as unknown as FlightController;
    const flight = new FlightProcess(c, () => trip);
    const s = statusNow({ processes: pmOf(flight), by: (p) => (p === trip ? 'Steve' : undefined), position: () => undefined, waypoints: () => [] });
    expect(s.doing).toEqual({ line: tripLine, by: 'Steve' });
    expect(s.next).toBeUndefined();
  });

  it('control: a flight with no trip known (or on the ground) stays `by itself`', () => {
    const c = { active: true, status: () => ({ active: true, phase: 'cruise', distance: 3000, rockets: 40 }) } as unknown as FlightController;
    const s = statusNow({ processes: pmOf(new FlightProcess(c)), position: () => undefined, waypoints: () => [] });
    expect(s.doing).toMatchObject({ byItself: true });
    expect(s.doing?.line).toMatch(/^in the air: cruise/);
  });
});

describe('W4: an elytra swapped in after the flight`s line is said', () => {
  it('the line names both', () => {
    expect(spareOnLine(263, 432)).toBe('fly: the elytra I wore (263/432) does not cover this trip: flying on another (432/432)');
  });
});

describe('W10: the walk out`s legs (sites.ts legScan)', () => {
  it('under a roof: the nearest first (the way out); under open sky: from half the step on, then the nearer', () => {
    expect(legScan(8, false)).toEqual([4, 5, 6, 7, 8]);
    const open = legScan(32, true);
    expect(open[0]).toBe(16);
    expect(open.slice(0, 17)).toEqual([16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]);
    expect(open.slice(17)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(legScan(6, true)).toEqual([4, 5, 6]);
  });
});
