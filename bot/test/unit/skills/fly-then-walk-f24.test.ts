// Track F24 (the Realm, round 5, 2026-12-09): four `!goto home` trips of 52 to 70 blocks to a home under a roof. One
// walked with the right line; three flew and were no faster than walking:
//   north  70 straight, flew 81 blocks (a vertical takeoff 6 up), 528 ticks (451 braking), then walked 52: 39.5 s; walked
//          on another try 30.7 s. Priced `walking the whole way 46.5 s unconfirmed; flying 11.0 s, then walking 12.1 s`
//   south  70 straight, flew 71 blocks, 341 ticks (287 braking), then walked 52: 31.0 s; walked 29.1 s. Priced the same
//          46.5 s unconfirmed against `flying 11.0 s, then walking 13.3 s`
//   east   52 straight, took off heading -61 (the run towards home blocked), `ended (roof)` after 20 ticks 15 blocks
//          farther out, walked 165 blocks: 38.8 s. Priced `38.4 s unconfirmed; flying 11.0 s, then walking 11.5 s`
//   west   68 straight, walked: `17.7 s by its path; flying 10.0 s, then walking 12.1 s: saves -4.4 s` (15.9 s)
// The causes: the walk probe (6 000 nodes) was cut, and a cut walk was priced blocks x 1.5 x 0.3 + 15 s; the flight was
// priced flightSeconds (distance / 27 + 8 s) with nothing for the way down from the first rocket's climb (both climbed to
// y 118 over a floor at 64); and a takeoff heading away from the landing was taken for a short trip.
// (skills/fly/landprice.ts flightPrice, walkAllOf, flyThenWalkDecide, flyThenWalkWhy; chat/commands-fly.ts flyThenWalk;
// docs/dev/flight.md "Fly, then walk: the flight's own price")
import { describe, expect, it } from 'vitest';
import { WALK_ALL_PROBE_NODES } from '../../../src/chat/commands-fly.ts';
import { burnRange, BURN_PLAIN, wholeGain } from '../../../src/skills/fly/burn.ts';
import type { ProbeOutcome } from '../../../src/skills/fly/landing.ts';
import { flightPrice, flyThenWalkDecide, flyThenWalkWhy, flyThenWalkWorth, PATH_PACE, takeoffTurn, TAKEOFF_TURN_MAX, walkAllOf, walkSeconds, type FlightShape } from '../../../src/skills/fly/landprice.ts';
import { flightSeconds, hdist } from '../../../src/skills/fly/plan.ts';

/** the Realm's rockets are crafted (flight duration 1): the first rocket's whole rise at the climb pitch. */
const CRAFTED = wholeGain(burnRange(1));
const HOME = { x: 183.5, z: -84.5 };

interface RealmCase {
  from: { x: number; y: number; z: number };
  /** the landing's centre and floor */
  land: { x: number; y: number; z: number };
  cruiseY: number;
  landWalkS: number;
  vertical?: number;
  /** a jump takeoff's heading */
  yaw?: number;
  /** the landing's rim (plan.ts landingRim; the log's `what stands within 14 blocks of the landing reaches N over its floor`) */
  rim?: number;
}
const NORTH: RealmCase = { from: { x: 183.5, y: 69, z: -154.5 }, land: { x: 164.5, y: 64, z: -75.5 }, cruiseY: 89, landWalkS: 12.1, vertical: 6, rim: 74 };
const SOUTH: RealmCase = { from: { x: 183.5, y: 70, z: -14.5 }, land: { x: 171.5, y: 64, z: -84.5 }, cruiseY: 82, landWalkS: 13.3, yaw: -180, rim: 76 };
const EAST: RealmCase = { from: { x: 235.5, y: 72, z: -85.5 }, land: { x: 161.5, y: 64, z: -74.5 }, cruiseY: 90, landWalkS: 11.5, yaw: -61, rim: 74 };
const WEST: RealmCase = { from: { x: 115.5, y: 63, z: -84.5 }, land: { x: 164.5, y: 64, z: -75.5 }, cruiseY: 80, landWalkS: 12.1 };

const shape = (c: RealmCase, gain = CRAFTED): FlightShape => ({ distance: hdist(c.from, c.land), fromY: c.from.y, floorY: c.land.y, cruiseY: c.cruiseY, gain, ...(c.vertical !== undefined ? { vertical: c.vertical } : {}), ...(c.rim !== undefined ? { rim: c.rim } : {}) });
const decide = (c: RealmCase, probe: ProbeOutcome | undefined) => {
  let probed = 0;
  const answer = flyThenWalkDecide({
    straight: hdist(c.from, HOME),
    flight: shape(c),
    landWalkS: c.landWalkS,
    ...(c.yaw !== undefined ? { turn: takeoffTurn(c.yaw, c.from, c.land) } : {}),
    probe: () => {
      probed++;
      return Promise.resolve(probe);
    },
  });
  return answer.then((a) => ({ ...a, probed }));
};
/** a probe cut by its budget (the Realm's three flown trips). */
const CUT: ProbeOutcome = { status: 'limited' };

describe('the flight is priced with the way down from its climb', () => {
  it('north and south (flown in over a rim 10 and 12 high): the first crafted rocket climbs about 42 over the takeoff, and that height is lost over the landing', () => {
    expect(CRAFTED).toBe(42);
    const n = flightPrice(shape(NORTH));
    const s = flightPrice(shape(SOUTH));
    // the base price was flightSeconds alone: 11 and 11 s; flown, 26.4 and 17.0 s (528 and 341 ticks)
    expect(flightSeconds(hdist(NORTH.from, NORTH.land))).toBe(11);
    expect(flightSeconds(hdist(SOUTH.from, SOUTH.land))).toBe(11);
    expect(n.s).toBeCloseTo(17.7, 1);
    expect(s.s).toBeCloseTo(16.4, 1);
    expect(n.downS).toBeGreaterThan(5);
  });

  it('a 70-block flight on a flat test server to a landing with a rim 11 high (the e2e realm case): flown in 7.6 to 10.4 s, still flies', () => {
    const r = flightPrice({ distance: 70, fromY: -60, floorY: -60, cruiseY: -40, gain: CRAFTED, rim: -49 });
    expect(r.downS).toBeGreaterThan(0);
    expect(r.s).toBeLessThan(15);
    const a = flyThenWalkWorth({ walkAllS: 29.0, walkAllBy: 'path', flyS: r.s, landWalkS: 2.2, ...(r.downS > 0 ? { downS: r.downS } : {}) });
    expect(a.fly, a.line).toBe(true);
  });

  it('no rim (an approach along the ground), a landing within the climb handover, a long trip: about flightSeconds', () => {
    // the e2e's open case (fly-gain.test.ts): 67 blocks, no rim, flown in 154 to 181 ticks
    const open = flightPrice({ distance: 67, fromY: -60, floorY: -60, cruiseY: -40, gain: CRAFTED });
    expect(open.downS).toBe(0);
    expect(open.s).toBe(flightSeconds(67));
    // F23's e2e: 34 blocks flown on flat ground to land 22 blocks of walk from the goal, even with a rim
    const flat = flightPrice({ distance: 34, fromY: -60, floorY: -60, cruiseY: -40, gain: wholeGain(BURN_PLAIN), rim: -50 });
    expect(flat.downS).toBe(0);
    expect(flat.s).toBe(flightSeconds(34));
    // 400 blocks: the glide loses the climb's top on the way (a few seconds at most)
    const far = flightPrice({ distance: 400, fromY: 64, floorY: 64, cruiseY: 100, gain: CRAFTED, rim: 74 });
    expect(far.s - flightSeconds(400)).toBeLessThan(3);
  });
});

describe('the walk the whole way: what no probe confirmed is never longer than its straight line at the path pace', () => {
  it('a cut probe, no start, no probe, a probe that found no walk: the lower bound; found: its path', () => {
    const cut = walkAllOf(70, CUT);
    expect(cut.by).toBe('cut');
    expect(cut.s).toBeCloseTo(17.3, 1);
    expect(walkAllOf(70, { status: 'nostart' }).by).toBe('cut');
    expect(walkAllOf(70, undefined).by).toBe('line');
    // the base priced the same cut walk at 46.5 s (blocks x 1.5 x 0.3 + 15)
    expect(walkSeconds({ blocks: 70, known: false })).toBeCloseTo(46.5, 6);
    const ticks = (17.7 / PATH_PACE) * 20;
    const found = walkAllOf(68, { status: 'found', blocks: 74, ticks });
    expect(found.by).toBe('path');
    expect(found.s).toBeCloseTo(17.7, 1);
    // (Track FR3: a probe's `none` is no proof of no walk: the same lower bound)
    expect(walkAllOf(68, { status: 'none' })).toEqual({ s: walkAllOf(68, undefined).s, by: 'nowalk' });
  });

  it('the probe of the walk the whole way fits the Realm trips (the navigator planned them in 9 674 to 16 629 nodes)', () => {
    expect(WALK_ALL_PROBE_NODES).toBeGreaterThan(16_629);
  });
});

describe("the Realm's four trips home", () => {
  it('the base prices flew north and south (the cut walk at 46.5 s against an 11 s flight)', () => {
    for (const landWalkS of [12.1, 13.3]) expect(flyThenWalkWorth({ walkAllS: 46.5, walkAllBy: 'unknown', flyS: 11, landWalkS }).fly).toBe(true);
  });

  it('north: walked (flown 39.5 s against 30.7 s walking)', async () => {
    const a = await decide(NORTH, CUT);
    expect(a.probed).toBe(1);
    expect(a.fly).toBe(false);
    expect(a.why).toBe('no time');
    expect(a.line).toMatch(/^walking the whole way 17\.\d s at least, by the straight line \(the probe confirmed no walk in its budget\); flying 17\.7 s \(6\.7 s of it the way down from the climb's top\), then walking 12\.1 s: saves -\d+\.\d s .*: walking$/);
    // and with the walk found as the navigator planned it (120 blocks, about 30 s): still walked
    expect((await decide(NORTH, { status: 'found', blocks: 120, ticks: (30 / PATH_PACE) * 20 })).fly).toBe(false);
  });

  it('south: walked (flown 31.0 s against 29.1 s walking)', async () => {
    const a = await decide(SOUTH, CUT);
    expect(a.fly).toBe(false);
    expect(Math.abs(takeoffTurn(-180, SOUTH.from, SOUTH.land))).toBeLessThan(15); // its takeoff headed for the landing
  });

  it('east: the only clear jump heads 143 degrees off the landing: not taken, without a probe', async () => {
    const turn = takeoffTurn(-61, EAST.from, EAST.land);
    expect(Math.abs(turn)).toBeGreaterThan(TAKEOFF_TURN_MAX);
    expect(Math.round(Math.abs(turn))).toBe(143);
    const a = await decide(EAST, CUT);
    expect(a.fly).toBe(false);
    expect(a.why).toBe('heads away');
    expect(a.probed).toBe(0);
    expect(a.line).toMatch(/the takeoff heads 143 degrees off the landing \(at most 90\): walking$/);
  });

  it('west: walked as before (17.7 s by its path)', async () => {
    const a = await decide(WEST, { status: 'found', blocks: 74, ticks: (17.7 / PATH_PACE) * 20 });
    expect(a.fly).toBe(false);
  });

  it('a long trip still flies, proven by the straight line alone (no probe)', async () => {
    const from = { x: 183.5, y: 63, z: -444.5 };
    const land = { x: 183.5, y: 64, z: -104.5 }; // 20 blocks of walk from home
    const a = await flyThenWalkDecide({
      straight: hdist(from, HOME),
      flight: { distance: hdist(from, land), fromY: from.y, floorY: land.y, cruiseY: 110, gain: CRAFTED },
      landWalkS: 6,
      turn: takeoffTurn(0, from, land),
      probe: () => Promise.reject(new Error('not probed')),
    });
    expect(a.fly).toBe(true);
    expect(a.saveS).toBeGreaterThan(40);
  });
});

describe('W14: the walk line names the goal once and says the walk the landing leaves', () => {
  it('the refusals', () => {
    expect(flyThenWalkWhy('no time', 50)).toBe('a flight would save no time (the landing would leave 50 blocks to walk)');
    expect(flyThenWalkWhy('only 6 s', 22)).toBe('a flight would save only 6 s (the landing would leave 22 blocks to walk)');
    expect(flyThenWalkWhy('most of the walk', 1)).toBe('a flight would save little: most of the way would still be walked (the landing would leave 1 block to walk)');
    expect(flyThenWalkWhy('heads away', 48)).toBe('the only clear takeoff here heads away from it');
    // as the trip says it (commands-fly.ts sayWalk): the goal once
    const line = `walking to home (183 57 -85) (68 blocks), not flying: ${flyThenWalkWhy('no time', 50)}`;
    expect(line.match(/home/g)).toHaveLength(1);
  });
});
