// Track XP2 (decision 0110, Track XP2 addendum, docs/dev/flight-kit.md "Mending first"): a trip the elytra does not cover takes
// the fastest of flying the part it covers and walking the rest, mending it first at a source near the start and flying
// it whole, and walking it (tasks/xp-plan.ts tripPlan, tripMendLine); the mend's sources are those near the start
// (nearOffers, the job's `near`); the mend runs as a step of the trip (tasks/process/mend.ts TripMendProcess). The trips
// themselves on the flight's fakes: skills/fly.test.ts "Track XP2".
import { describe, expect, it } from 'vitest';
import type { MendPiece } from '../../src/skills/survival/mend.ts';
import { MendJob, mendOffers, planMendSource, TripMendProcess, type MendJobDeps, type MendReport, type MendSourceState } from '../../src/tasks/process/mend.ts';
import { PLACING_JOBS } from '../../src/tasks/pve.ts';
import { nearOffers, priceOffer, tripMendLine, tripPlan, XP_TRIP_NEAR, type XpNeed } from '../../src/tasks/xp-plan.ts';

const need: XpNeed = { points: 80, piece: 'elytra', left: 120, max: 432, critical: true, why: 'trip' };
// (the planner's own prices: upkeep.ts walkSeconds and flySeconds' shape)
const walkS = (b: number): number => b / 3.8;
const flyS = (b: number): number => b / 27 + 16;
const fishing = (seconds: number) => ({ ...priceOffer({ kind: 'fish' as const, ppm: 14, setupS: 12, cap: 900, what: 'fishing at the water 6 blocks off' }, 80), seconds });

describe('Track XP2: the fastest of the part, the mend and the walk', () => {
  it('mending first wins over the part decided and the walk: one line with the time up front', () => {
    const p = tripPlan({ distance: 3000, cover: 0, need, best: fishing(360), walkS, flyS, part: { blocks: 733, seconds: 700 } });
    expect(p.take).toBe('mend');
    expect(tripMendLine(p, 3000)).toBe('mending the elytra first (about 6 min of fishing for 160 uses), then flying the 3000 blocks: about 8 min against 12 min flying 733 and walking the rest');
    expect(p.line).toMatch(/^mending the elytra first \(80 points, fishing at the water 6 blocks off: about 6 min\) and flying \(about 2 min\) beats flying 733 blocks and walking the rest \(about 12 min\) and walking \(about 13 min\)$/);
  });

  it('the part wins when the mend beats walking but not the part (before: the mend, weighed against the walk alone)', () => {
    // 360 s of mending and 127 s of flight against 789 s of walking: the mend was taken; the part flown takes 500 s
    const p = tripPlan({ distance: 3000, cover: 0, need, best: fishing(360), walkS, flyS, part: { blocks: 1714, seconds: 500 } });
    expect(p.take).toBe('part');
    expect(p.line).toMatch(/^flying 1714 blocks and walking the rest \(about 8 min\) beats walking \(about 13 min\); not mending first: mending \(about 6 min\) and flying \(about 2 min\) is no quicker than flying 1714 blocks/);
    // the estimate from the blocks the elytra covers, when no part was decided: the same choice
    expect(tripPlan({ distance: 3000, cover: 1714, need, best: fishing(360), walkS, flyS }).take).toBe('part');
    // the 30 s margin: a mend that saves 20 s on the part is not taken
    expect(tripPlan({ distance: 3000, cover: 0, need, best: fishing(360), walkS, flyS, part: { blocks: 1714, seconds: 360 + flyS(3000) + 20 } }).take).toBe('part');
  });

  it('walked: no part flies and the mend saves under 30 s on the walk; the line says against the walk when a mend wins without a part', () => {
    const walk = walkS(3000);
    expect(tripPlan({ distance: 3000, cover: 0, need, best: fishing(walk - flyS(3000) - 20), walkS, flyS }).take).toBe('walk');
    const p = tripPlan({ distance: 3000, cover: 0, need, best: fishing(120), walkS, flyS });
    expect(p.take).toBe('mend');
    expect(tripMendLine(p, 3000)).toMatch(/: about 4 min against 13 min walking$/);
  });
});

describe('Track XP2: a trip mends only at a source near its start', () => {
  const base = (o: Partial<MendSourceState> = {}): MendSourceState => ({ points: 80, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 64, home: new Map(), tried: new Set(), ...o });
  const fish = (walk: number) => ({ spot: { stand: { x: walk, y: 64, z: 0 }, water: { x: walk + 4, y: 63, z: 0 }, aim: { yaw: -90, pitch: 20 } }, walk, rod: 'carried' as const, uses: 300, lure: 3 });
  const piece = (left: number): MendPiece => ({ name: 'elytra', where: 'worn', slot: 1, left, max: 432, mending: true, aside: false, wornOut: false });
  const jd = (o: Partial<MendJobDeps>): MendJobDeps => ({
    pieces: () => [piece(120)],
    hand: { want: undefined, job: false },
    furnaces: () => [],
    collect: () => Promise.resolve(0),
    carried: () => new Map(),
    rawFood: () => 0,
    fuelItems: () => 64,
    home: () => new Map(),
    withdraw: () => Promise.resolve(0),
    ore: () => undefined,
    run: () => Promise.resolve(undefined),
    now: () => 0,
    ...o,
  });
  const trip = { cap: () => 64, spent: () => undefined, plan: { trips: () => false, critical: () => true, near: XP_TRIP_NEAR }, until: 300 };

  it('each offer says where it pays: the bank, the ore, the home stock', () => {
    const offers = mendOffers(base({ fish: fish(40), ore: { block: 'lapis_ore', count: 4 }, oreWalk: 9, home: new Map([['raw_iron', 64]]), homeWalk: 30 }), { oreRisky: true });
    expect(offers.find((o) => o.kind === 'fish')?.walk).toBe(40);
    expect(offers.find((o) => o.kind === 'mine')?.walk).toBe(9);
    expect(offers.find((o) => o.kind === 'smelt')?.walk).toBe(30);
    expect(nearOffers(offers, 35).map((o) => o.kind).sort()).toEqual(['mine', 'smelt']);
  });

  it('water 300 blocks off is no source of a trip\'s mend (before: priced with its walk and taken), water near is', () => {
    const far = new MendJob(jd({ fishing: () => fish(300) }), 'elytra', 10, trip);
    expect(far.bestOffer(80)).toBeUndefined();
    expect(planMendSource(base({ fish: fish(300) }), { trips: false, critical: true, near: XP_TRIP_NEAR })).toMatchObject({ kind: 'none' });
    const near = new MendJob(jd({ fishing: () => fish(20) }), 'elytra', 10, trip);
    expect(near.bestOffer(80)).toMatchObject({ kind: 'fish', points: 80 });
    // the chore and a typed !mend keep their sources (no near rule)
    expect(planMendSource(base({ fish: fish(300) }), { trips: false, critical: true })).toMatchObject({ kind: 'fish' });
  });

  it('the home\'s stock is a trip\'s source only when home is near the start', () => {
    const at = (homeWalk: number) => new MendJob(jd({ home: () => new Map([['raw_iron', 64]]), homeWalk: () => homeWalk }), 'elytra', 10, trip).bestOffer(40);
    expect(at(20)).toMatchObject({ kind: 'smelt' });
    expect(at(500)).toBeUndefined();
  });
});

describe('Track XP2: the mend is a step of the trip (TripMendProcess)', () => {
  const report = (uses: number): MendReport => ({ line: `mend: ${uses}`, uses, steps: [], why: 'the elytra has the uses it needs' });
  const proc = () => {
    const runs: { alive: () => boolean; end: (r: MendReport) => void }[] = [];
    let cancels = 0;
    const p = new TripMendProcess({
      label: 'mending the elytra first, then flying to x',
      begin: (alive) => new Promise<MendReport>((end) => runs.push({ alive, end })),
      cancel: () => void cancels++,
      uses: () => 200,
    });
    return { p, runs, cancels: () => cancels };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('runs the mend and ends with its report', async () => {
    const { p, runs } = proc();
    p.start();
    await tick();
    expect(runs).toHaveLength(1);
    runs[0]!.end(report(160));
    expect(await p.result).toEqual({ ok: true, report: report(160) });
    expect(p.done).toBe(true);
    expect(p.stallSignal()).toEqual({ value: 200 });
    expect(p.status().line).toBe('mending the elytra first, then flying to x');
    // a step of the owner's trip: the idle after it does not walk the bot home (jobHome)
    expect(PLACING_JOBS.has(p.name)).toBe(true);
  });

  it('survival takes the body: the run stops, and runs again when the body comes back', async () => {
    const { p, runs, cancels } = proc();
    p.start();
    await tick();
    p.pause();
    expect(runs[0]!.alive()).toBe(false);
    expect(cancels()).toBe(1);
    p.resume();
    runs[0]!.end(report(40)); // (the paused run ends: the resume runs it again)
    await tick();
    await tick();
    expect(runs).toHaveLength(2);
    expect(p.done).toBe(false);
    runs[1]!.end(report(120));
    expect(await p.result).toMatchObject({ ok: true, report: { uses: 120 } });
  });

  it('a stop ends it: not ok, with the stop\'s reason', async () => {
    const { p, runs } = proc();
    p.start();
    await tick();
    p.stop('stopped');
    expect(runs[0]!.alive()).toBe(false);
    expect(await p.result).toEqual({ ok: false, reason: 'stopped' });
  });
});
