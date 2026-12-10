// Track FR8 (the Realm check, round 12), the trip's mend: the bot's own furnace output, ready or due, is an offer of a
// trip's mend (W10), and fishing with Lure is priced at the rate measured (W11). The flights: skills/fly-fr8.test.ts.
import { describe, expect, it } from 'vitest';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import { MendJob, mendOffers, type MendJobDeps, type MendSourceState } from '../../src/tasks/process/mend.ts';
import { fishPpm, tripMendLine, tripPlan, XP_FISH, XP_TRIP_NEAR, type XpNeed } from '../../src/tasks/xp-plan.ts';
import type { Vec3 } from '../../src/world/types.ts';

const piece = (left: number): MendPiece => ({ name: 'elytra', where: 'worn', slot: 1, left, max: 432, mending: true, aside: false, wornOut: false });
const jd = (o: Partial<MendJobDeps>): MendJobDeps => ({
  pieces: () => [piece(132)],
  hand: { want: undefined, job: false },
  furnaces: () => [],
  collect: () => Promise.resolve(0),
  carried: () => new Map(),
  rawFood: () => 0,
  fuelItems: () => 0,
  home: () => new Map(),
  withdraw: () => Promise.resolve(0),
  ore: () => undefined,
  run: () => Promise.resolve(undefined),
  now: () => 0,
  ...o,
});
const trip = { cap: () => 64, spent: () => undefined, plan: { trips: () => false, critical: () => true, near: XP_TRIP_NEAR }, until: 180 };
const furnace: Vec3 = { x: 181, y: 57, z: -86 };

describe("W10: the bot's own furnace output is a trip's mend offer (tasks/process/mend.ts)", () => {
  it('32 raw iron left smelting, ready in 60 s: an offer of 22.4 points priced with its wait (base: no offer, `no source of experience near`)', () => {
    const job = new MendJob(jd({ furnaces: () => [furnace], furnaceReadyIn: () => 60_000, furnaceXp: () => 32 * 0.7 }), 'elytra', 10, trip);
    const best = job.bestOffer(15);
    expect(best).toMatchObject({ kind: 'furnace', points: 15, step: { kind: 'collect', at: furnace } });
    expect(best!.seconds).toBeGreaterThan(60);
    expect(best!.seconds).toBeLessThan(90);
    expect(best!.what).toBe('the output of my furnace at 181 57 -86 (ready in 60 s)');
  });

  it('ready now: an offer too; a furnace whose input is not known, none; the idle chore (no trip) keeps coming back for it as before', () => {
    expect(new MendJob(jd({ furnaces: () => [furnace], furnaceReadyIn: () => 0, furnaceXp: () => 22.4 }), 'elytra', 10, trip).bestOffer(15)).toMatchObject({ kind: 'furnace' });
    expect(new MendJob(jd({ furnaces: () => [furnace], furnaceReadyIn: () => 0 }), 'elytra', 10, trip).bestOffer(15)).toBeUndefined();
    const idle = { cap: () => 64, spent: () => undefined, plan: { trips: () => false, critical: () => false } };
    expect(new MendJob(jd({ furnaces: () => [furnace], furnaceReadyIn: () => 60_000, furnaceXp: () => 22.4 }), undefined, 10, idle).bestOffer(15)).toBeUndefined();
  });

  it('the offer in the planner: taken once it beats the part, said as the furnace', () => {
    const s: MendSourceState = { points: 15, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 0, home: new Map(), tried: new Set(), output: [{ at: furnace, points: 22.4, readyS: 30 }] };
    const offer = mendOffers(s).find((o) => o.kind === 'furnace')!;
    expect(offer.cap).toBeCloseTo(22.4, 5);
    const need: XpNeed = { points: 15, piece: 'elytra', left: 132, max: 432, critical: true, why: 'trip' };
    const job = new MendJob(jd({ furnaces: () => [furnace], furnaceReadyIn: () => 30_000, furnaceXp: () => 22.4 }), 'elytra', 10, trip);
    const p = tripPlan({ distance: 1323, cover: 0, need, best: job.bestOffer(15), walkS: (b) => b / 3.8, flyS: (b) => b / 27 + 16 });
    expect(p.take).toBe('mend');
    expect(tripMendLine(p, 1323)).toMatch(/^mending the elytra first \(about \d+ s of my furnace's output for 30 uses\), then flying the 1323 blocks/);
  });
});

describe('W11: fishing with Lure priced at the rate measured (tasks/xp-plan.ts XP_FISH)', () => {
  it('Lure III: a catch every 9 s, about 19 points (37 uses) a minute (base: 12 s, 14 points; measured 16 to 21)', () => {
    expect(XP_FISH.castS[3]).toBe(9);
    expect(fishPpm(3)).toBeGreaterThan(18);
    expect(fishPpm(3)).toBeLessThan(21.5);
    // the plain rod as measured; Lure I and II between, each level faster
    expect(XP_FISH.castS[0]).toBe(27);
    expect(fishPpm(0)).toBeLessThan(fishPpm(1));
    expect(fishPpm(1)).toBeLessThan(fishPpm(2));
    expect(fishPpm(2)).toBeLessThan(fishPpm(3));
  });
});
