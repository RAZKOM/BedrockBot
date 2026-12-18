// Track XP1: the bot earns experience by itself, from the fastest source near it, when its gear needs it (decision 0110
// addendum, docs/dev/survival.md "Choosing a source of experience", "Fishing for experience"). The planner
// (tasks/xp-plan.ts), the mend job's offers (tasks/process/mend.ts mendOffers, planMendSource), the chore and the trip's
// mend on fakes, the fishing spot finder and one cast on the wire (skills/fish/fisher.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findFishSpot, Fisher, FISH_ROD, hookInWater, rodSlot, type FishCells } from '../../src/skills/fish/fisher.ts';
import type { GearInventory, MendPiece } from '../../src/skills/survival/mend.ts';
import { ENCH_MENDING, maxDurability } from '../../src/skills/survival/tools.ts';
import { MendHand, type MendHandDeps } from '../../src/tasks/mend-hand.ts';
import { chooseMendSource, MendChore, MendJob, mendOffers, planMendSource, type MendChoreDeps, type MendJobDeps, type MendSourceState, type MendStep } from '../../src/tasks/process/mend.ts';
import { chooseOffer, fishPpm, priceOffer, tripNeed, tripPlan, upkeepNeed, XP_FISH, XP_WORTH_PPM, type XpOffer } from '../../src/tasks/xp-plan.ts';
import type { EntityInfo, ItemStack } from '../../src/world/types.ts';

const piece = (name: string, left: number, max: number, o: Partial<MendPiece> = {}): MendPiece => ({ name, where: 'worn', slot: 1, left, max, mending: true, aside: false, wornOut: false, ...o });

describe('Track XP1: the need', () => {
  it('a nearly full piece is never a reason (431/432); one at or under 75 % is, for every damaged Mending piece to full', () => {
    expect(upkeepNeed([piece('elytra', 431, 432)])).toBeUndefined();
    expect(upkeepNeed([piece('elytra', 325, 432)])).toBeUndefined();
    const n = upkeepNeed([piece('elytra', 300, 432), piece('diamond_pickaxe', 1500, 1561, { where: 'carried' })]);
    expect(n?.piece).toBe('elytra');
    expect(n?.points).toBe(66 + 31);
    expect(n?.critical).toBe(false);
    expect(upkeepNeed([piece('elytra', 40, 432, { aside: true })])?.critical).toBe(true);
    // a piece with no Mending is no need
    expect(upkeepNeed([piece('elytra', 40, 432, { mending: false })])).toBeUndefined();
  });

  it('a trip: the points the elytra lacks for it and a margin; none when it covers the trip, cannot be mended or no elytra could', () => {
    expect(tripNeed({ left: 200, max: 432, limit: 60, mending: true, need: 300, never: false })).toMatchObject({ points: 85, critical: true, why: 'trip' });
    expect(tripNeed({ left: 400, max: 432, limit: 60, mending: true, need: 300, never: false })).toBeUndefined();
    expect(tripNeed({ left: 200, max: 432, limit: 60, mending: false, need: 300, never: false })).toBeUndefined();
    expect(tripNeed({ left: 200, max: 432, limit: 60, mending: true, need: 900, never: true })).toBeUndefined();
    // the margin never goes past full
    expect(tripNeed({ left: 420, max: 432, limit: 60, mending: true, need: 362, never: false })?.points).toBe(6);
  });
});

describe('Track XP1: the price and the choice', () => {
  const smelt: XpOffer<string> = { kind: 'smelt', ppm: 4.2, setupS: 15, cap: 44.8, what: 'smelting 64 raw_iron', step: 'smelt' };
  const fish: XpOffer<string> = { kind: 'fish', ppm: fishPpm(3), setupS: 14, cap: 300, what: 'fishing', step: 'fish' };
  const cobble: XpOffer<string> = { kind: 'smelt', ppm: 0.6, setupS: 15, cap: 6.4, what: 'smelting cobblestone', step: 'cobble' };

  it('an offer is priced with its setup, for the points wanted or all it holds', () => {
    const p = priceOffer(smelt, 30);
    expect(p.points).toBe(30);
    expect(p.seconds).toBeCloseTo(15 + (30 / 4.2) * 60, 5);
    expect(priceOffer(smelt, 100).points).toBeCloseTo(44.8, 5);
    expect(priceOffer({ ...smelt, ppm: 0 }, 30).seconds).toBe(Infinity);
  });

  it('the fastest offer wins (fishing with Lure III over a smelt of raw iron); cobblestone is not worth an idle walk, any rate is when critical', () => {
    expect(chooseOffer({ points: 40, critical: false }, [smelt, fish], { trips: false }).best?.step).toBe('fish');
    const c = chooseOffer({ points: 40, critical: false }, [cobble], { trips: false });
    expect(c.best).toBeUndefined();
    expect(c.why).toMatch(/smelting cobblestone \(0\.\d points a minute: not worth the time\)/);
    expect(XP_WORTH_PPM).toBeGreaterThan(0.6);
    expect(chooseOffer({ points: 40, critical: true }, [cobble], { trips: false }).best?.step).toBe('cobble');
  });

  it('a risky offer (a dig away from home) only with mendTrips on; a last-resort one only when critical; a refused one says why', () => {
    const ore: XpOffer<string> = { kind: 'mine', ppm: 18, setupS: 5, cap: 50, risky: true, what: 'mining the lapis_ore near', step: 'ore' };
    expect(chooseOffer({ points: 20, critical: false }, [smelt, ore], { trips: false }).best?.step).toBe('smelt');
    expect(chooseOffer({ points: 20, critical: false }, [smelt, ore], { trips: true }).best?.step).toBe('ore');
    const logs: XpOffer<string> = { ...smelt, last: true, step: 'logs' };
    expect(chooseOffer({ points: 20, critical: false }, [logs], { trips: false }).why).toMatch(/only when the need is critical/);
    expect(chooseOffer({ points: 20, critical: true }, [logs], { trips: false }).best?.step).toBe('logs');
    expect(chooseOffer({ points: 20, critical: true }, [{ ...ore, refused: 'a zombie 6 blocks off' }], { trips: true }).why).toMatch(/a zombie 6 blocks off/);
  });

  it('the night at home is passive: chosen when it pays the most, with no step', () => {
    const night: XpOffer<string> = { kind: 'night', ppm: 2.25, setupS: 0, cap: Infinity, passive: true, what: "the night's fights at home" };
    const c = chooseOffer({ points: 40, critical: false }, [cobble, night], { trips: false });
    expect(c.best?.passive).toBe(true);
    // far from the night, fishing comes first
    expect(chooseOffer({ points: 40, critical: false }, [fish, { ...night, setupS: 600 }], { trips: false }).best?.kind).toBe('fish');
  });
});

describe('Track XP1: a trip the elytra does not cover', () => {
  const need = { points: 40, piece: 'elytra', left: 100, max: 432, limit: 60, critical: true, why: 'trip' as const };
  const walkS = (b: number): number => b / 3.8;
  const flyS = (b: number): number => b / 27 + 16;
  it('mending the shortfall and flying is taken when it beats walking; the part the elytra covers is priced and said', () => {
    const best = priceOffer({ kind: 'smelt', ppm: 4.2, setupS: 15, cap: 44.8, what: 'smelting 64 raw_iron from the chests at home' }, 40);
    const p = tripPlan({ distance: 3000, cover: 0, need, best, walkS, flyS });
    expect(p.take).toBe('mend');
    expect(p.line).toMatch(/^mending the elytra first \(40 points, smelting 64 raw_iron from the chests at home: about 10 min\) and flying \(about 2 min\) beats walking \(about 13 min\)$/);
    // (Track XP2: with the 400 blocks the elytra covers flown first, the part is quicker than this mend: tripPlan's part)
    expect(tripPlan({ distance: 3000, cover: 400, need, best, walkS, flyS }).take).toBe('part');
  });
  it('walked: no source, a source that holds too few points, or a mend no quicker than the walk', () => {
    expect(tripPlan({ distance: 3000, cover: 0, need, best: undefined, walkS, flyS }).line).toBe('walking: no source of experience near');
    const small = priceOffer({ kind: 'cook', ppm: 2.1, setupS: 15, cap: 5, what: 'cooking 14 raw food' }, 40);
    expect(tripPlan({ distance: 3000, cover: 0, need, best: small, walkS, flyS }).line).toMatch(/holds 5 of the 40 points/);
    const slow = priceOffer({ kind: 'smelt', ppm: 4.2, setupS: 15, cap: 44.8, what: 'smelting' }, 40);
    expect(tripPlan({ distance: 600, cover: 0, need, best: slow, walkS, flyS }).take).toBe('walk');
  });
});

describe('Track XP1: the mend job offers every source by time', () => {
  const base = (o: Partial<MendSourceState> = {}): MendSourceState => ({ points: 60, furnaces: [], carried: new Map(), rawFood: 0, fuelItems: 64, home: new Map(), tried: new Set(), ...o });
  const fish = { stand: { x: 5, y: 64, z: 0 }, water: { x: 9, y: 63, z: 0 }, walk: 6, rod: 'carried' as const, uses: 300, lure: 3 };

  it('the own furnace output first; then fishing over a smelt of raw iron from home; the ore near only with mendTrips', () => {
    expect(planMendSource(base({ furnaces: [{ x: 1, y: 64, z: 1 }], fish }), { trips: false, critical: false })).toMatchObject({ kind: 'collect' });
    const s = base({ home: new Map([['raw_iron', 64]]), fish });
    expect(planMendSource(s, { trips: false, critical: false })).toMatchObject({ kind: 'fish', n: Math.ceil(60 / XP_FISH.points) });
    // a plain rod still pays more than a furnace of raw iron (6.2 points a minute against 4.2); no rod: the smelt
    expect(planMendSource(base({ home: new Map([['raw_iron', 64]]), fish: { ...fish, lure: 0 } }), { trips: false, critical: false })).toMatchObject({ kind: 'fish' });
    expect(planMendSource(base({ home: new Map([['raw_iron', 64]]) }), { trips: false, critical: false })).toMatchObject({ kind: 'smelt', item: 'raw_iron', from: 'home' });
    const ore = base({ ore: { block: 'lapis_ore', count: 12 }, oreWalk: 8, home: new Map([['raw_iron', 64]]) });
    expect(planMendSource(ore, { trips: false, critical: false })).toMatchObject({ kind: 'smelt' });
    expect(planMendSource(ore, { trips: true, critical: false })).toMatchObject({ kind: 'mine', block: 'lapis_ore' });
  });

  it('nothing worth it: none, with why; the night paying the most: none with wait', () => {
    const none = planMendSource(base({ home: new Map([['cobblestone', 64]]) }), { trips: false, critical: false });
    expect(none).toMatchObject({ kind: 'none' });
    expect((none as { why: string }).why).toMatch(/^no source of experience: no source worth it now: smelting \d+ cobblestone/);
    const night = planMendSource(base({ home: new Map([['cobblestone', 64]]), nightInS: 0 }), { trips: false, critical: false });
    expect(night).toMatchObject({ kind: 'none', wait: true });
  });

  it('the offers carry their steps and prices: fishing priced by its walk and rod, a rod at home fetched', () => {
    const offers = mendOffers(base({ fish: { ...fish, rod: 'home', walk: 20 } }));
    const f = offers.find((o) => o.kind === 'fish')!;
    expect(f.setupS).toBeGreaterThan(20 / 3.8 + 12);
    expect(f.step).toMatchObject({ kind: 'fish', rodHome: true });
    expect(f.ppm).toBeCloseTo(fishPpm(3), 5);
  });

  it('a typed !mend keeps its order: fishing after the ore near, before the post', () => {
    const s = base({ fish, post: { ok: true, at: 'home' } });
    expect(chooseMendSource(s)).toMatchObject({ kind: 'fish' });
    expect(chooseMendSource({ ...s, ore: { block: 'coal_ore', count: 4 } })).toMatchObject({ kind: 'mine' });
    expect(chooseMendSource({ ...s, tried: new Set(['fish']) })).toMatchObject({ kind: 'post' });
  });
});

describe('Track XP1: the chore and the trip choose by time', () => {
  const elytra = (left: number): MendPiece => piece('elytra', left, 432);
  const rig = (o: { pieces: () => MendPiece[]; fish?: MendSourceState['fish']; home?: Map<string, number>; plan?: boolean; until?: number; trips?: boolean }) => {
    const steps: MendStep[] = [];
    const jobs: MendJob[] = [];
    const lines: string[] = [];
    const jd = (): MendJobDeps => ({
      pieces: o.pieces,
      hand: { want: undefined, job: false },
      furnaces: () => [],
      collect: () => Promise.resolve(0),
      carried: () => new Map(),
      rawFood: () => 0,
      fuelItems: () => 64,
      home: () => o.home ?? new Map(),
      withdraw: () => Promise.resolve(0),
      ore: () => undefined,
      run: () => Promise.resolve(undefined),
      now: () => 0,
      fishing: () => o.fish,
      fish: (step) => {
        steps.push(step);
        return Promise.resolve({ n: step.n, why: `${step.n} catches` });
      },
      log: { info: (m) => lines.push(m) },
    });
    const d: MendChoreDeps = {
      processes: { userProcesses: () => [] },
      settings: { get: () => true },
      isDay: () => true,
      home: () => ({ x: 0, y: 64, z: 0 }),
      position: () => ({ x: 3, y: 64, z: 0 }),
      threat: () => undefined,
      pieces: o.pieces,
      busy: () => false,
      job: (c) => {
        const j = new MendJob(jd(), undefined, 10, o.plan === false ? c : { ...c, plan: { trips: () => o.trips ?? false, critical: () => false } });
        jobs.push(j);
        return j;
      },
      cancel: () => undefined,
      now: () => 0,
      log: { info: (m) => lines.push(m), warn: (m) => lines.push(m) },
    };
    return { chore: new MendChore(d), jobs, lines, steps, jd };
  };
  const fish = { stand: { x: 5, y: 64, z: 0 }, water: { x: 9, y: 63, z: 0 }, walk: 6, rod: 'carried' as const, uses: 300, lure: 3 };

  it('the idle chore with no smelt at home fishes (before: no source of experience, the body not taken)', () => {
    const before = rig({ pieces: () => [elytra(200)], fish, plan: false });
    expect(before.chore.wants()).toBe(false);
    const r = rig({ pieces: () => [elytra(200)], fish });
    expect(r.chore.wants()).toBe(true);
    expect(r.lines.some((l) => /^mend chore: fishing at the water 6 blocks off \([\d.]+ points a minute; about \d+ min for 116 of 116 points\)/.test(l))).toBe(true);
  });

  it('the hour of 32 smelted items stops the smelts only: a chore that may fish still starts (before: it waited the hour out)', () => {
    const before = rig({ pieces: () => [elytra(200)], fish, plan: false, home: new Map([['raw_iron', 64]]) });
    before.chore.ledger.add(0, 32);
    expect(before.chore.wants()).toBe(false);
    expect(before.chore.lastWhy).toMatch(/the bound of 32 items/);
    const r = rig({ pieces: () => [elytra(200)], fish, home: new Map([['raw_iron', 64]]) });
    r.chore.ledger.add(0, 32);
    expect(r.chore.wants()).toBe(true);
    expect(r.lines.some((l) => l.startsWith('mend chore: fishing at the water'))).toBe(true);
  });

  it('a near-full elytra sends the chore nowhere', () => {
    expect(rig({ pieces: () => [elytra(431)], fish }).chore.wants()).toBe(false);
  });

  it('the job fishes until the need is met (a job that stops at a trip\'s uses ends there)', async () => {
    let left = 200;
    const r = rig({ pieces: () => [elytra(left)], fish });
    const job = new MendJob(
      {
        ...r.jd(),
        fish: (step) => {
          r.steps.push(step);
          left = Math.min(432, left + 120);
          return Promise.resolve({ n: 20, why: '20 catches' });
        },
      },
      'elytra',
      10,
      { cap: () => 64, spent: () => undefined, plan: { trips: () => false, critical: () => true }, until: 300 },
    );
    const rep = await job.run();
    expect(r.steps.length).toBe(1);
    expect(r.steps[0]).toMatchObject({ kind: 'fish' });
    expect(rep.why).toMatch(/has the uses it needs/);
  });
});

describe('Track XP1: a place to fish', () => {
  // a 7 x 7 pond at y 62 (surface), grass at y 63 round it, air above
  const pond = (o: { roof?: boolean; deep?: boolean } = {}): FishCells => (x, y, z) => {
    const inPond = x >= 4 && x <= 10 && z >= -3 && z <= 3;
    const solid = { liquid: undefined, floor: true, boxes: [{}] as never[], danger: false };
    const air = { liquid: undefined, floor: false, boxes: [] as never[], danger: false };
    const water = { liquid: 'water' as const, floor: false, boxes: [] as never[], danger: false };
    const surfaceY = o.deep ? 58 : 62;
    if (o.roof && y === 66) return solid;
    if (inPond) return y <= surfaceY && y >= surfaceY - 2 ? water : y < surfaceY - 2 ? solid : air;
    return y <= 62 ? solid : air;
  };

  it('a bank cell from which the cast floats in the pond, nearest the point asked about (Track RF27: where the hook floats, not a cell 2 to 5 off)', () => {
    const s = findFishSpot(pond(), { x: 0, y: 63, z: 0 }, 12);
    expect(s).toBeDefined();
    expect(s!.stand.y).toBe(63);
    expect(s!.stand.x).toBeLessThan(4);
    expect(s!.water.y).toBe(62);
    expect(s!.water.x).toBeGreaterThanOrEqual(4);
    expect(s!.water.x).toBeLessThanOrEqual(10);
    expect(Math.abs(s!.water.z)).toBeLessThanOrEqual(3);
    expect(s!.aim).toBeDefined();
  });

  it('a pond the hook would fly over is no place (the hook lands past the cell aimed at); the hook floats or lies dry', () => {
    // a 3 x 3 pond: open water at its centre only, 2 blocks off the bank, nothing past it for the hook
    const small: FishCells = (x, y, z) => {
      const inPond = x >= 4 && x <= 6 && z >= -1 && z <= 1;
      if (inPond && y === 62) return { liquid: 'water', floor: false, boxes: [], danger: false };
      return y <= 62 ? { liquid: undefined, floor: true, boxes: [{}] as never[], danger: false } : { liquid: undefined, floor: false, boxes: [], danger: false };
    };
    expect(findFishSpot(small, { x: 0, y: 63, z: 0 }, 12)).toBeUndefined();
    // the 7 x 7 pond: the hook floats with water round it
    const s = findFishSpot(pond(), { x: 0, y: 63, z: 0 }, 12)!;
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) expect(pond()(s.water.x + dx!, 62, s.water.z + dz!)?.liquid).toBe('water');
    expect(hookInWater(pond(), { x: 6.5, y: 62.8, z: 0.5 })).toBe(true);
    expect(hookInWater(pond(), { x: 1.5, y: 63, z: 0.5 })).toBe(false);
  });

  it('no water, or water too far under the feet: none', () => {
    const dry: FishCells = (_x, y) => (y <= 62 ? { liquid: undefined, floor: true, boxes: [{}] as never[], danger: false } : { liquid: undefined, floor: false, boxes: [], danger: false });
    expect(findFishSpot(dry, { x: 0, y: 63, z: 0 }, 12)).toBeUndefined();
    expect(findFishSpot(pond({ deep: true }), { x: 0, y: 63, z: 0 }, 12, 2)).toBeUndefined();
  });

  it('the rod with the most uses that is not worn out', () => {
    const rod = (damage: number): ItemStack => ({ name: FISH_ROD, count: 1, damage }) as ItemStack;
    const slots: (ItemStack | null)[] = [null, rod(300), null, rod(20), rod(380)];
    expect(rodSlot(slots, (s) => (s.damage ?? 0) < 370)).toBe(3);
    expect(rodSlot([null], () => true)).toBeUndefined();
  });
});

describe('Track XP1: the hold after a reel', () => {
  const tool = (name: string, left: number): ItemStack => ({ name, count: 1, damage: maxDurability(name)! - left, enchants: [{ id: ENCH_MENDING, lvl: 1 }] }) as ItemStack;
  /** A hand over an inventory that counts the client's selections; `server` moves the selection as a server packet does. */
  const rig = (server: (tick: number, inv: { selected: number }) => void, client?: (tick: number, sel: (n: number) => void) => void) => {
    const inv: GearInventory & { slots: (ItemStack | null)[]; selected: number; selects: number } = {
      slots: Array.from({ length: 36 }, (_, i) => (i === 1 ? tool('elytra', 132) : i === 2 ? ({ name: FISH_ROD, count: 1, damage: 3 } as ItemStack) : null)),
      selected: 2,
      selects: 0,
      window: () => undefined,
    };
    const log: string[] = [];
    const selects: number[] = [];
    let ticks = 0;
    const select = (n: number): void => {
      selects.push(n);
      inv.selected = n;
      inv.selects++;
    };
    const ents = new Map<bigint, EntityInfo>([[1n, { runtimeId: 1n, type: 'minecraft:xp_orb', pos: { x: 0.5, y: 0, z: 0 } } as EntityInfo]]);
    const d: MendHandDeps = {
      inventory: inv,
      select,
      swap: () => Promise.resolve({ ok: true }),
      entities: () => ents,
      position: () => ({ x: 0, y: 0, z: 0 }),
      threat: () => undefined,
      handFree: () => true,
      settings: () => ({ on: true, toolWearLimit: 10, mendAt: 10 }),
      waitTicks: (n) => {
        ticks += n;
        server(ticks, inv);
        client?.(ticks, select);
        if (ticks === 6) inv.slots[1] = tool('elytra', 140); // the orb's points
        if (ticks === 8) ents.clear();
        return Promise.resolve();
      },
      log: { info: (m: string) => log.push(m), warn: (m: string) => log.push(m), error: (m: string) => log.push(m), debug: () => undefined },
    };
    return { hand: new MendHand(d), inv, log, selects };
  };

  it('the server\'s equipment packet after the reel moves the selection back to the rod: the piece is selected again and held (before: `the hand was taken at once`, no hold)', async () => {
    const r = rig((t, inv) => {
      if (t === 1) inv.selected = 2; // the rod's wear: the server's packet names the rod's slot
    });
    const prep = await r.hand.prepare(true);
    const h = await r.hand.hold(prep!, 'fish');
    expect(h.hold).toMatchObject({ piece: 'elytra', before: 132, after: 140 });
    expect(r.selects.filter((n) => n === 1).length).toBe(2);
    expect(r.inv.selected).toBe(2);
    expect(r.log.some((l) => l.includes('the hand was taken'))).toBe(false);
  });

  it('a skill that selects another slot still takes the hand', async () => {
    const r = rig(
      () => undefined,
      (t, sel) => {
        if (t === 1) sel(4);
      },
    );
    const prep = await r.hand.prepare(true);
    const h = await r.hand.hold(prep!, 'fish');
    expect(h.hold.why).toBe('taken');
    expect(r.log.some((l) => l.includes('the hand was taken (hotbar slot 4: empty) at once'))).toBe(true);
  });
});

describe('Track XP1 (round 10, F6): the chore never takes the body from a process at work', () => {
  const elytra = (left: number): MendPiece => piece('elytra', left, 432, { where: 'carried', slot: 5 });
  const homeWalk = (o: { done?: boolean; idle?: boolean } = {}) => ({ name: 'home', kind: 'auto', priority: 20, done: o.done ?? false, idle: () => o.idle ?? false });
  const chore = (o: { active?: ReturnType<typeof homeWalk>; queued?: ReturnType<typeof homeWalk>[] }) => {
    const job = { phase: 'starting', aborted: undefined, chore: {}, noSource: () => undefined, planLine: () => undefined, run: () => Promise.resolve(undefined) };
    const d: MendChoreDeps = {
      processes: { userProcesses: () => [], active: o.active as never, find: ((name: string) => (name === 'home' ? (o.queued ?? []) : [])) as never },
      settings: { get: () => true },
      isDay: () => true,
      home: () => ({ x: 0, y: 64, z: 0 }),
      position: () => ({ x: 3, y: 64, z: 0 }),
      threat: () => undefined,
      pieces: () => [elytra(132)],
      busy: () => false,
      job: () => job as unknown as MendJob,
      cancel: () => undefined,
      now: () => 10_000,
    };
    return new MendChore(d);
  };

  it('the walk home after a fight (ranked under the chores) keeps the body until it ends (before: the chore took it 0.24 s in)', () => {
    expect(chore({ active: homeWalk() }).wants()).toBe(false);
    // a walk home waiting for its turn or its ground keeps it too
    expect(chore({ queued: [homeWalk()] }).wants()).toBe(false);
    // ended, or idle: the chore starts
    expect(chore({ queued: [homeWalk({ done: true })] }).wants()).toBe(true);
    expect(chore({ active: homeWalk({ idle: true }) }).wants()).toBe(true);
    expect(chore({}).wants()).toBe(true);
  });
});

describe('Track XP1 (round 10, W3): a hold that mended nothing is not a hold', () => {
  const tool = (name: string, left: number): ItemStack => ({ name, count: 1, damage: maxDurability(name)! - left, enchants: [{ id: ENCH_MENDING, lvl: 1 }] }) as ItemStack;
  /** The watcher over a fake inventory: an orb lies 1 block off and never mends anything; `onWait` runs each tick. */
  const rig = (onWait: (tick: number, s: { inv: { selected: number }; ents: Map<bigint, EntityInfo> }) => void) => {
    const inv: GearInventory & { slots: (ItemStack | null)[]; selected: number } = {
      slots: Array.from({ length: 36 }, (_, i) => (i === 0 ? ({ name: 'diamond_sword', count: 1, damage: 0 } as ItemStack) : i === 1 ? tool('netherite_pickaxe', 1308) : null)),
      selected: 0,
      window: () => undefined,
    };
    const ents = new Map<bigint, EntityInfo>([[1n, { runtimeId: 1n, type: 'minecraft:xp_orb', pos: { x: 1, y: 0, z: 0 } } as EntityInfo]]);
    const log: string[] = [];
    let ticks = 0;
    const d: MendHandDeps = {
      inventory: inv,
      select: (n) => {
        inv.selected = n;
      },
      swap: () => Promise.resolve({ ok: true }),
      entities: () => ents,
      position: () => ({ x: 0, y: 0, z: 0 }),
      threat: () => undefined,
      handFree: () => true,
      settings: () => ({ on: true, toolWearLimit: 10, mendAt: 10 }),
      waitTicks: (n) => {
        ticks += n;
        onWait(ticks, { inv, ents });
        return Promise.resolve();
      },
      log: { info: (m: string) => log.push(m), warn: (m: string) => log.push(m), error: (m: string) => log.push(m), debug: () => undefined },
    };
    return { hand: new MendHand(d), log, ents };
  };
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  it('the hand taken after 21 ticks, nothing mended: not counted, and the same orbs start the next hold (before: counted, quiet 200 ticks)', async () => {
    let taken = true;
    const r = rig((t, s) => {
      if (taken && t === 21) s.inv.selected = 0; // a skill takes the hand
    });
    r.hand.tick();
    await flush();
    expect(r.hand.stats.holds).toBe(0);
    expect(r.hand.stats.skipped.nothing).toBe(1);
    expect(r.log.some((l) => /^mend: the hold of the netherite_pickaxe for orbs mended nothing in \d+ ticks \(orbs near: 1; ended: the hand was taken \(hotbar slot 0: diamond_sword\)\): not counted$/.test(l))).toBe(true);
    taken = false;
    r.hand.tick();
    expect(r.hand.busy).toBe(true); // the same orb: a hold now
    await flush();
  });

  it('orbs that went elsewhere (19 to 53 ticks, 1308 -> 1308): not counted, not quiet; orbs still near at the time limit: quiet for those', async () => {
    const r = rig((t, s) => {
      if (t === 30) s.ents.clear(); // picked up by someone else
    });
    r.hand.tick();
    await flush();
    expect(r.hand.stats.holds).toBe(0);
    expect(r.hand.stats.skipped.nothing).toBe(1);
    r.ents.set(1n, { runtimeId: 1n, type: 'minecraft:xp_orb', pos: { x: 1, y: 0, z: 0 } } as EntityInfo);
    r.hand.tick();
    expect(r.hand.busy).toBe(true);
    await flush();
    // that hold ran to its limit with the orb still lying there: quiet for it
    expect(r.hand.stats.skipped.nothing).toBe(2);
    r.hand.tick();
    expect(r.hand.busy).toBe(false);
  });
});

describe('Track XP1: one cast on the wire', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const rig = (o: { hook: boolean; biteAfter?: number; cells?: FishCells; away?: [number, number]; takeIn?: boolean; selected?: number }) => {
    let clock = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const sent: unknown[] = [];
    const ents = new Map<bigint, EntityInfo>();
    let handler: ((p: Record<string, unknown>) => void) | undefined;
    let ticksSinceHook = -1;
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[2] = { name: FISH_ROD, count: 1, damage: 0 } as ItemStack;
    let selected = o.selected ?? 0;
    const selects: number[] = [];
    const looks: { yaw?: number; pitch?: number }[] = [];
    const fisher = new Fisher({
      loop: {
        state: { pos: { x: 0.5, y: 64, z: 0.5 } },
        setCommand: (c) => looks.push(c),
        waitTicks: (n) => {
          clock += n * 50;
          if (ticksSinceHook >= 0) ticksSinceHook += n;
          // a hold takes the hand for a while (it selects the piece's slot, then the rod's back)
          if (o.away?.[0] === ticksSinceHook) {
            selected = 1;
            if (o.takeIn) ents.delete(77n); // the server takes the hook in as the hand leaves the rod
          }
          if (o.away?.[1] === ticksSinceHook) selected = 2;
          if (o.biteAfter !== undefined && ticksSinceHook === o.biteAfter) handler?.({ runtime_entity_id: 77n, event_id: 'fish_hook_hook' });
          return Promise.resolve();
        },
      },
      source: {
        queue: (name, p) => {
          sent.push({ name, p });
          if (o.hook && sent.length === 1) {
            ents.set(77n, { runtimeId: 77n, type: 'minecraft:fishing_hook', pos: { x: 4.5, y: 63, z: 0.5 } } as EntityInfo);
            ticksSinceHook = 0;
          }
          if (sent.length === 2) ents.delete(77n);
        },
        on: (_name, fn) => {
          handler = fn;
          return () => {
            handler = undefined;
          };
        },
      },
      inventory: { slots, get selected() { return selected; }, rawItem: () => ({ network_id: 1, count: 1, metadata: 0, has_stack_id: false, block_runtime_id: 0 }) },
      select: (s) => {
        selects.push(s);
        selected = s;
      },
      entities: () => ents,
      ...(o.cells ? { cells: o.cells } : {}),
    });
    return { fisher, sent, looks, selects, get selected() { return selected; } };
  };

  it('cast, the bite on its own hook, the reel at once, then the hold (the tick after)', async () => {
    const r = rig({ hook: true, biteAfter: 40 });
    const order: string[] = [];
    const c = await r.fisher.cast(2, { x: 4, y: 62, z: 0 }, { cancelled: () => false, afterReel: () => Promise.resolve(void order.push(`hold after ${r.sent.length} uses`)) });
    expect(c.bite).toBe(true);
    expect(r.selected).toBe(2);
    expect(r.sent.length).toBe(2);
    expect(order).toEqual(['hold after 2 uses']);
    expect((r.sent[0] as { p: { transaction: { transaction_data: { action_type: string; hotbar_slot: number } } } }).p.transaction.transaction_data).toMatchObject({ action_type: 'click_air', hotbar_slot: 2 });
    expect(r.looks[0]!.pitch).toBeGreaterThan(0);
    expect(r.fisher.stats).toMatchObject({ casts: 1, bites: 1 });
  });

  it('no hook thrown: said so (the place is tried 3 times, then left)', async () => {
    const r = rig({ hook: false });
    const c = await r.fisher.cast(2, { x: 4, y: 62, z: 0 }, { cancelled: () => false });
    expect(c).toMatchObject({ bite: false, why: 'no hook' });
  });

  it('no bite in the bound: reeled in, said so', async () => {
    const r = rig({ hook: true });
    const c = await r.fisher.cast(2, { x: 4, y: 62, z: 0 }, { cancelled: () => false, maxMs: 5000 });
    expect(c).toMatchObject({ bite: false, why: 'no bite' });
    expect(r.sent.length).toBe(2);
  });

  it('a hook that landed on dry ground is reeled in 3 s after the cast (before: it lay there for the 60 s bound, every cast)', async () => {
    const dry: FishCells = (_x, y) => (y <= 62 ? { liquid: undefined, floor: true, boxes: [{}] as never[], danger: false } : { liquid: undefined, floor: false, boxes: [], danger: false });
    const r = rig({ hook: true, cells: dry });
    const c = await r.fisher.cast(2, { x: 4, y: 62, z: 0 }, { cancelled: () => false });
    expect(c).toMatchObject({ bite: false, why: 'not in the water' });
    expect(c.ms).toBeLessThan(4000);
    expect(r.sent.length).toBe(2);
    expect(r.fisher.stats.dry).toBe(1);
  });

  it('a hold that has the hand while the hook is out: a hook left out is reeled when the rod is back; one the server takes in is said so (no miss of the place)', async () => {
    const r = rig({ hook: true, biteAfter: 40, away: [30, 45] });
    const c = await r.fisher.cast(2, { x: 4, y: 62, z: 0 }, { cancelled: () => false });
    expect(c.bite).toBe(true);
    expect(r.sent.length).toBe(2);
    // a hold that keeps the hand while the server takes the hook in (as BDS does): said so, not the place's fault
    const taken = rig({ hook: true, away: [10, 60], takeIn: true });
    const t = await taken.fisher.cast(2, { x: 4, y: 62, z: 0 }, { cancelled: () => false });
    expect(t).toMatchObject({ bite: false, why: 'the hand left the rod' });
    // the rod's slot is announced before the cast even when the model has it selected
    const again = rig({ hook: false, selected: 2 });
    await again.fisher.cast(2, { x: 4, y: 62, z: 0 }, { cancelled: () => false });
    expect(again.selects).toEqual([2]);
  });
});
