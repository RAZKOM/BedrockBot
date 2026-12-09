// Track FR1, docs/dev/flight-kit.md "Long trips with no box"; decision 0097 addendum: long trips on crafted rockets with
// no fireworks box to refill from.
//   - a flight short of its need crafts from what is carried where the bot stands (RocketsController.craftFor), up to the
//     need even past fireworksKeep, never from the chests at home and never with fireworksKeep 0
//   - the trip readiness crafts for the trip's need past fireworksKeep (a long trip with an Unbreaking elytra)
//   - a walk for want of rockets says what would help (kit.ts rocketsShortLine)
//   - a long flight's first line says what it will cost (kit.ts tripPriceLine)
import { describe, expect, it } from 'vitest';
import { rocketNeed, rocketsShortLine, tripPriceLine } from '../../../src/skills/fly/kit.ts';
import { estimateRockets, flightSeconds, LONG_BURN_PER } from '../../../src/skills/fly/plan.ts';
import { flyTrip } from './fly-trip.ts';
import { rocketCounts, type RocketStockInput } from '../../../src/skills/fly/rockets.ts';
import { ProcessManager } from '../../../src/tasks/process/manager.ts';
import { RocketsController, type RocketDeps, type RocketSource } from '../../../src/tasks/process/rockets.ts';

const none = { loose: 0, boxed: 0, home: 0 };

/** a source of loose rockets and materials; crafting consumes them (1 paper + 1 gunpowder: 3 rockets). */
function source(o: { loose?: number; paper?: number; gunpowder?: number; homePaper?: number; homePowder?: number }) {
  const s = { loose: o.loose ?? 0, paper: o.paper ?? 0, gunpowder: o.gunpowder ?? 0 };
  const calls: string[] = [];
  const src: RocketSource = {
    input: (keep): RocketStockInput => ({
      keep,
      rockets: rocketCounts(s.loose, 0, 0),
      homeRockets: 0,
      paper: { ...none, loose: s.paper, home: o.homePaper ?? 0 },
      gunpowder: { ...none, loose: s.gunpowder, home: o.homePowder ?? 0 },
      cane: none,
      atHome: true,
      table: false,
      recipe: true,
    }),
    counts: () => rocketCounts(s.loose, 0, 0),
    fromBoxes: () => Promise.resolve({ got: 0 }),
    fromHome: (item, n) => {
      calls.push(`home ${n} ${item}`);
      return Promise.resolve({ got: 0 });
    },
    craft: (item, n) => {
      calls.push(`craft ${n} ${item}`);
      const crafts = Math.min(Math.ceil(n / 3), s.paper, s.gunpowder);
      s.paper -= crafts;
      s.gunpowder -= crafts;
      s.loose += crafts * 3;
      return Promise.resolve({ made: crafts * 3, line: `crafted ${crafts * 3} firework_rocket` });
    },
    stow: (n) => {
      calls.push(`stow ${n}`);
      return Promise.resolve({ moved: 0, why: 'no fireworks box carried' });
    },
  };
  return { s, calls, src };
}

const flyEstimate = (d: number): number => estimateRockets(d, Math.min(120, d / 10 + 12));

function deps(src: RocketSource, settings: Record<string, unknown> = {}): RocketDeps {
  const values: Record<string, unknown> = { fireworksKeep: 64, autoRockets: false, autoFly: true, fireworksMin: 16, flyMin: 200, ...settings };
  return {
    processes: new ProcessManager(),
    settings: { get: ((k: string) => values[k]) as never },
    source: src,
    position: () => ({ x: 0, y: 64, z: 0 }),
    home: () => ({ x: 0, y: 64, z: 0 }),
    isDay: () => true,
    threat: () => undefined,
    canFly: () => true,
    estimate: flyEstimate,
    cancel: () => {},
  };
}

describe('a flight short of its need crafts from what is carried (RocketsController.craftFor)', () => {
  it('4 rockets, 22 paper and 22 gunpowder, a flight that wants 26: crafted where it stands to fireworksKeep, kept loose, no chest at home', async () => {
    const f = source({ loose: 4, paper: 22, gunpowder: 22, homePaper: 30, homePowder: 30 });
    const c = new RocketsController(deps(f.src));
    const r = await c.craftFor(26, () => true);
    expect(r).toMatchObject({ before: 4, after: 64, crafted: 60, stowed: 0 });
    expect(f.calls).toEqual(['craft 60 firework_rocket']); // nothing from home, nothing into a box
    c.dispose();
  });

  it('a need past fireworksKeep (a long trip): crafted up to the need from what is carried', async () => {
    const f = source({ loose: 10, paper: 40, gunpowder: 40 });
    const c = new RocketsController(deps(f.src));
    const r = await c.craftFor(100, () => true);
    expect(r?.after).toBe(100);
    expect(f.s).toMatchObject({ paper: 10, gunpowder: 10 });
    c.dispose();
  });

  it('nothing crafted: enough at hand, nothing to craft from, fireworksKeep 0 (the stock rule off)', async () => {
    const enough = new RocketsController(deps(source({ loose: 30, paper: 9, gunpowder: 9 }).src));
    expect(await enough.craftFor(26, () => true)).toBeUndefined();
    enough.dispose();
    const empty = new RocketsController(deps(source({ loose: 4, paper: 9 }).src));
    expect(await empty.craftFor(26, () => true)).toBeUndefined();
    empty.dispose();
    const off = source({ loose: 4, paper: 9, gunpowder: 9 });
    const offC = new RocketsController(deps(off.src, { fireworksKeep: 0 }));
    expect(await offC.craftFor(26, () => true)).toBeUndefined();
    expect(off.calls).toEqual([]);
    offC.dispose();
  });
});

describe('the trip readiness crafts for the trip it is for', () => {
  it('a trip whose need is past fireworksKeep: the readiness crafts to the need (it used to stop at fireworksKeep and the trip walked)', async () => {
    const f = source({ loose: 0, paper: 40, gunpowder: 40 });
    const c = new RocketsController(deps(f.src));
    const to = { x: 9600, y: 64, z: 0 };
    const need = rocketNeed(flyEstimate(9600));
    expect(need).toBeGreaterThan(64);
    expect(c.tripNeed(to)).toBe(need);
    expect(c.tripNeeded(to)).toBe(true);
    const r = await c.tripRun(() => true, to);
    expect(r.after).toBeGreaterThanOrEqual(need);
    c.dispose();
  });

  it('a trip under fireworksKeep: as before (to fireworksKeep)', async () => {
    const f = source({ loose: 4, paper: 22, gunpowder: 22 });
    const c = new RocketsController(deps(f.src));
    const to = { x: 3000, y: 64, z: 0 };
    expect(c.tripNeed(to)).toBe(26);
    const r = await c.tripRun(() => true, to);
    expect(r.after).toBe(64);
    c.dispose();
  });
});

describe('the lines', () => {
  it('a walk for want of rockets says what would help', () => {
    expect(rocketsShortLine(16, 26, 3000)).toBe('16 rockets at hand (loose, in the boxes) and the flight of 3000 blocks needs about 26: give me 10 more, or 4 paper and 4 gunpowder');
    expect(rocketsShortLine(1, 6, 300)).toBe('1 rocket at hand (loose, in the boxes) and the flight of 300 blocks needs about 6: give me 5 more, or 2 paper and 2 gunpowder');
  });

  it('a long flight says what it costs up front: the rockets and the elytra uses', () => {
    expect(tripPriceLine(9, 45, 119)).toBe("about 9 rockets of the 45 at hand and 119 of the elytra's uses");
    expect(tripPriceLine(9, 64, 119, 60)).toBe("about 9 rockets of the 64 at hand (60 crafted from what I carry) and 119 of the elytra's uses");
    expect(tripPriceLine(1, 4, 27)).toBe("about 1 rocket of the 4 at hand and 27 of the elytra's uses");
  });
});

describe('the price of a flight on crafted rockets (plan.ts LONG_BURN_PER)', () => {
  it('prices the flights measured on bds-fly2 (crafted rockets, flyKitBurn off, flat ground): 500 -> 2, 1000 -> 3, 3000 -> 9', () => {
    const crafted = (d: number) => estimateRockets(d, Math.min(120, d / 10 + 12), LONG_BURN_PER);
    // measured 2 (2 climb), 3 (3 climb), 9 (4 climb, 5 cruise); the plain model says 4, 7 and 13
    expect([500, 1000, 3000].map(crafted)).toEqual([2, 4, 9]);
    expect([500, 1000, 3000].map(flyEstimate)).toEqual([4, 7, 13]);
    // the elytra's uses: measured 29, 44 and 113 against the flight's seconds 27, 45 and 119
    expect([500, 1000, 3000].map(flightSeconds)).toEqual([27, 45, 119]);
  });
});

describe('a flight out of rockets says so', () => {
  it('gliding down out of rockets over open ground: the flight ends `no_rockets` on the ground (it ended `roof`, said as "no open sky ahead: a roof; walk outside first")', () => {
    const notes: string[] = [];
    const r = flyTrip({ dist: 1500, up: 0, half: 2, rockets: 1, notes });
    expect(r.body.onGround).toBe(true);
    expect(r.end.ok).toBe(false);
    if (!r.end.ok) expect(r.end.reason).toBe('no_rockets');
    expect(notes.some((n) => n.includes('no rocket left to climb out on'))).toBe(true);
  });

  it('with rockets left, a solid nothing clears is still a roof', () => {
    const r = flyTrip({ dist: 300, up: 0, half: 1, roof: true });
    if (!r.end.ok) expect(r.end.reason).toBe('roof');
  });
});
