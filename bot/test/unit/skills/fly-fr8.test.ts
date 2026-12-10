/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track FR8 (the Realm check, round 12): a part flight reaches its stop (F2: the stop's way down is asked with the part,
// and a column the live model has only in part is no ground to count it from), a part's end for the elytra's wear is a step
// of its trip (F3), the walk flies no short hops (F4), the part is said once (W1), no trip mends first in danger (W9) and
// a near rest after a `!fly` landing is the navigator's walk, not a corridor plan (W12). On fakes.
import { describe, expect, it } from 'vitest';
import { MEND_FIRST_HEALTH, partSiteLine, registerFlyCommands } from '../../../src/chat/commands-fly.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import { silentLogger } from '../../../src/log.ts';
import { StubCorridorProvider } from '../../../src/skills/fly/corridor/coarse-port.ts';
import { CORRIDOR_MIN, setCorridorProvider } from '../../../src/skills/fly/corridor/registry.ts';
import { liveColumn } from '../../../src/skills/fly/terrain.ts';
import { cruiseKeep, groundRound, PART_LEAST, PART_SAVE_S, partLeast, ROCKET_RISE, stopShape, tripPart, tripUses, wornLimitAt } from '../../../src/skills/fly/wear.ts';
import { flySeconds, walkSeconds } from '../../../src/skills/items/upkeep.ts';
import type { Goal, SkillResult } from '../../../src/skills/types.ts';
import { parseBlockArgs, type CommandDeps } from '../../../src/tasks/process/deps.ts';
import { FlyProcess, flyResult, type FlyOutcome } from '../../../src/tasks/process/fly.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';

const FEET = -60;
const item = (name: string, count = 1, damage?: number): ItemStack => ({ name, count, networkId: 1, metadata: 0, ...(damage !== undefined ? { damage } : {}) });
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(f: () => T | undefined, n = 250): Promise<T | undefined> => {
  for (let i = 0; i < n; i++) {
    const v = f();
    if (v !== undefined) return v;
    await tick();
  }
  return undefined;
};

describe("F2: a column the live model has only in part is no ground (terrain.ts liveColumn)", () => {
  it('the subchunks over a solid not received and no cache: unknown (base: its top in the deepslate, the worn landing counted the way down from there)', () => {
    // the Realm: only the lowest subchunk of the column received; the rest errored (decision 0144: unknown, never air)
    const partial = (y: number) => (y >= -48 ? undefined : y <= -57);
    expect(liveColumn(partial, () => undefined)).toEqual({ top: undefined, src: 'unknown' });
    // with a cache top, the higher of the two (as before)
    expect(liveColumn(partial, () => 101)).toEqual({ top: 101, src: 'live' });
    // nothing received at all: unknown, or the cache's top (it read as void, -65, `live`)
    expect(liveColumn(() => undefined, () => undefined)).toEqual({ top: undefined, src: 'unknown' });
    expect(liveColumn(() => undefined, () => 70)).toEqual({ top: 70, src: 'cache' });
  });

  it('a whole column reads as before: its top; all air known: void', () => {
    expect(liveColumn((y) => y <= 63, () => undefined)).toEqual({ top: 63, src: 'live' });
    expect(liveColumn(() => false, () => undefined)).toEqual({ top: -65, src: 'live' });
  });
});

describe("F2: the part keeps what the worn limit asks as it comes in to the stop (wear.ts tripPart's keep, stopShape, groundRound)", () => {
  // the Realm's trip B: 102 uses, 30 kept, 1 321 blocks from feet 66; the stop's ground at 76; the cruise 149.7
  const left = 102;
  const limit = 30;
  const shapes: { name: string; ground: (x: number, z: number) => number | undefined }[] = [
    { name: 'flat', ground: () => 75 },
    { name: 'a valley 40 under it', ground: (x) => (x % 8 === 0 ? 35 : 75) },
    { name: 'a ravine 100 under it', ground: (x) => (x % 8 === 0 ? -25 : 75) },
    { name: 'nothing known round it', ground: () => undefined },
  ];

  for (const s of shapes) {
    it(`${s.name}: the uses left at the stop by the first ask are over the in-flight limit there`, () => {
      const g = groundRound(s.ground, 0, 0, 76);
      const sh = stopShape(149.7, 66, 76, g);
      const keep = cruiseKeep(sh.over, 1, sh.relief);
      const part = tripPart(left, limit, 1321, 0, 0, keep)!;
      expect(part).toBeGreaterThan(0);
      // the brain's worn limit as the flight comes in (wornAt: the way down from the cruise, a rocket's rise, over the lowest ground round the body)
      const inFlight = wornLimitAt(limit, sh.over + ROCKET_RISE, undefined, sh.relief);
      expect(left - tripUses(part, { hold: true })).toBeGreaterThanOrEqual(inFlight);
    });
  }

  it('the ravine: the part is priced shorter up front (base: tripPart ignored the keep and planned past the worn limit)', () => {
    const g = groundRound((x) => (x % 8 === 0 ? -25 : 75), 0, 0, 76);
    expect(g).toEqual({ low: -24, high: 76 });
    const sh = stopShape(149.7, 66, 76, g);
    expect(sh.over).toBeCloseTo(149.7 + 24, 5);
    expect(sh.relief).toBe(100);
    const keep = cruiseKeep(sh.over, 1, sh.relief);
    expect(keep).toBeGreaterThan(30); // the circle all the way down (the brain's 68 for 203 over the ground)
    expect(tripPart(left, limit, 1321, 0, 0, keep)!).toBeLessThan(tripPart(left, limit, 1321)! - 300);
    // 120 under it: no part at all (the walk), where the base flew 796 blocks toward a landing it could not make
    const deep = stopShape(149.7, 66, 76, groundRound((x) => (x % 8 === 0 ? -45 : 75), 0, 0, 76));
    expect(tripPart(left, limit, 1321, 0, 0, cruiseKeep(deep.over, 1, deep.relief))).toBeUndefined();
    // an unknown column raises the highest by the slack, as the brain reads it
    expect(groundRound(() => undefined, 0, 0, 76)).toEqual({ low: 76, high: 100 });
  });
});

/**
 * `!fly` on a fake world: ground under FEET where z < 2000 (`pit`: a column every 8 blocks of x 100 deeper from z 400),
 * nothing past z 2000 (the goal's ground not known), `roof`: a roof over the goal. Every walk is held until the
 * test ends it.
 */
function tripRig(o: { left?: number; rockets?: number; pit?: boolean; roofAt?: Vec3; health?: number; stocks?: unknown[] } = {}) {
  const block = (s: boolean) => ({ name: s ? 'stone' : 'air', stateId: 1, states: {}, hardness: s ? 1.5 : 0, solid: s, boxes: [] });
  const solid = (x: number, y: number, z: number): boolean | undefined => {
    if (z >= 2000) return undefined;
    if (o.roofAt && Math.abs(x - o.roofAt.x) <= 2 && Math.abs(z - o.roofAt.z) <= 2 && y === o.roofAt.y + 3) return true;
    const floor = o.pit && z >= 400 && ((x % 8) + 8) % 8 === 0 ? FEET - 101 : FEET - 1;
    return y <= floor;
  };
  const slots: (ItemStack | null)[] = [item('firework_rocket', o.rockets ?? 64), item('elytra', 1, 432 - (o.left ?? 432)), ...Array.from({ length: 34 }, () => null)];
  const inventory = { slots, selected: 0, rawItem: () => undefined, window: (id: number) => (id === 120 ? { slots: [null, null, null, null] } : undefined) };
  const world = {
    blockAt: (p: Vec3) => {
      const s = solid(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      return s === undefined ? undefined : block(s);
    },
    inventory,
    entityTracker: {},
    self: { health: o.health ?? 20, dimension: 0 },
    cache: undefined,
  };
  const loop = { state: { ready: true, pos: { x: 0.5, y: FEET, z: 0.5 }, vel: { x: 0, y: 0, z: 0 }, gliding: false, onGround: true }, waitTicks: () => Promise.resolve() };
  const added: unknown[] = [];
  const said: string[] = [];
  const walks: { goal: Goal; end: (r: SkillResult) => void }[] = [];
  const cmds = new Map<string, { name: string; run(ctx: unknown): void }>();
  const pve: Record<string, unknown> = {
    returnHome: () => Promise.resolve({ ok: true }),
    walk: (g: Goal) => new Promise<SkillResult>((res) => walks.push({ goal: g, end: res })),
    come: () => Promise.resolve({ ok: true }),
    playerFeet: () => undefined,
    mover: undefined,
    hotbar: undefined,
    tripStocks: o.stocks ?? [],
  };
  const task = { name: 'afk', stop: () => {} };
  const settings = new RuntimeSettings();
  const deps = {
    chat: { register: (c: { name: string; run(ctx: unknown): void }) => void cmds.set(c.name, c), say: (m: string) => said.push(m) },
    task,
    conn: { queue: () => {} },
    mobility: { loop },
    skills: { nav: {} },
    world,
    processes: { add: (p: unknown) => added.push(p), find: () => [], stop: () => true, userProcesses: () => [], active: undefined, own: () => () => undefined },
    settings,
    pve,
    log: silentLogger,
    parseBlock: parseBlockArgs,
    needsWalking: (c: string) => `${c} needs walking`,
  } as unknown as CommandDeps;
  registerFlyCommands(deps);
  const out: string[] = [];
  const fly = (args: string[]): string[] => {
    cmds.get('fly')!.run({ args, sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
    return out;
  };
  /** the flight ends as `r` with the body at `at` (the FlyProcess's own result). */
  const land = (p: FlyProcess, r: Partial<FlyOutcome>, at: Vec3) => {
    loop.state.pos = { ...at };
    (p as unknown as { resolve(o: FlyOutcome): void }).resolve({ ok: true, target: p.target, distance: 0, seconds: 1, notes: [], ...r });
  };
  const flights = () => added.filter((x): x is FlyProcess => x instanceof FlyProcess);
  return { pve: pve as { tripStop?: () => string[] }, said, out, walks, added, flights, fly, land, task, settings, slots, loop };
}

describe('F2: the part decided over a ground with deep pits round the stop (commands-fly.ts coverShort, the held ask)', () => {
  it('`!fly` 3000 on 150 uses: the stop is short of the one the base chose, shorter over pits', async () => {
    const flat = tripRig({ left: 150 });
    flat.fly(['0', String(FEET), '3000']);
    const pf = await waitFor(() => flat.flights()[0]);
    const pitted = tripRig({ left: 150, pit: true });
    pitted.fly(['0', String(FEET), '3000']);
    const pp = await waitFor(() => pitted.flights()[0]);
    expect(pf?.target.onward).toBe(true);
    expect(pp?.target.onward).toBe(true);
    const zFlat = pf!.target.z - 0.5;
    const zPit = pp!.target.z - 0.5;
    // the pits 100 under the stop: the way down from the cruise is counted from their floor, with their relief (base: the
    // same stop as the flat ground's, 1714, the way down not asked)
    expect(zFlat).toBeLessThan(1714);
    expect(zPit).toBeLessThan(zFlat - 20);
    const line = pitted.said.find((l) => l.startsWith('flying '));
    expect(line).toMatch(new RegExp(`^flying ${Math.round(zPit)} of the 3000 blocks`));
    for (const r of [flat, pitted]) for (const w of r.walks) w.end({ ok: false, reason: 'interrupted' });
  });
});

describe("F3: a part's landing for the elytra's wear is a step of the trip (tasks/process/fly.ts flyResult)", () => {
  it('elytra_worn and the cover line of a leg: failed, a step, onward (base: the job failed: `away: note job fly failed`, `goto: failed: elytra worn` after a stop)', () => {
    expect(flyResult({ ok: false, reason: 'elytra_worn' }, true, true)).toMatchObject({ state: 'failed', step: true, onward: true });
    const cover = 'fly: the elytra has 74 uses left (30 kept for the landing) and the trip of 229 blocks needs about 49: not flying';
    expect(flyResult({ ok: false, reason: cover }, true)).toMatchObject({ step: true, onward: true });
    // a flight that is no leg of a trip still ends its job
    expect(flyResult({ ok: false, reason: 'elytra_worn' }, false)).not.toHaveProperty('step');
  });

  it('`!fly` 3000 on 150 uses: the part comes down worn short of its stop, the trip walks on and the flight is no job\'s end', async () => {
    const r = tripRig({ left: 150 });
    r.fly(['0', String(FEET), '3000']);
    const p = await waitFor(() => r.flights()[0]);
    r.slots[1] = item('elytra', 1, 432 - 83);
    r.land(p!, { ok: false, reason: 'elytra_worn' }, { x: 0.5, y: FEET, z: 400.5 });
    const w = await waitFor(() => r.walks[0]);
    expect(w?.goal).toEqual({ type: 'block', p: { x: 0, y: FEET, z: 3000 } });
    expect(await p!.outcome).toMatchObject({ state: 'failed', step: true, onward: true });
    w!.end({ ok: false, reason: 'interrupted' });
  });
});

describe('F4: no hop: a part is worth a flight, one that came down at its start is not flown again from there', () => {
  it('partLeast: PART_LEAST blocks or more, saving PART_SAVE_S on the walk with the takeoff and the landing', () => {
    const least = partLeast(walkSeconds, flySeconds);
    expect(least).toBeGreaterThanOrEqual(PART_LEAST);
    expect(walkSeconds(least) - flySeconds(least)).toBeGreaterThanOrEqual(PART_SAVE_S);
    // the Realm's hops: 183, 60, 60 and 94 blocks: none is a part now
    for (const hop of [183, 60, 94]) expect(hop).toBeLessThan(least);
  });

  it('`!fly` 1000 blocks on an elytra whose part is about 150: refused with the cover line (base: a 150-block hop flown)', async () => {
    const r = tripRig({ left: 70 });
    r.settings.set('flyMin', 50); // (the Realm's: FR5's floor, flyMin + 1, flew the 121-block part and the hops)
    expect(tripPart(70, 30, 1000, 0, 51)).toBeGreaterThan(100);
    r.fly(['0', String(FEET), '1000']);
    await waitFor(() => (r.out.length ? true : undefined));
    expect(r.out[0]).toMatch(/not flying.*\(walk: !goto\)$/);
    expect(r.flights()).toEqual([]);
  });

  it('a part that came down 1 block from its start: walked on, not flown again from there (base: `flying again`, down there again)', async () => {
    const r = tripRig({ left: 150 });
    r.fly(['0', String(FEET), '3000']);
    const p = await waitFor(() => r.flights()[0]);
    r.land(p!, { ok: false, reason: 'landed_off' }, { x: 0.5, y: FEET, z: 1.5 });
    const w = await waitFor(() => r.walks[0]);
    expect(w).toBeDefined();
    expect(r.flights()).toHaveLength(1);
    expect(r.said.some((l) => l.includes('flying again'))).toBe(false);
    w!.end({ ok: false, reason: 'interrupted' });
  });
});

describe('W1: the part is said once, by the takeoff at the site', () => {
  it('the site line says `part of`, not the estimate\'s blocks', () => {
    expect(partSiteLine({ x: 176, feet: 66, z: -87, walk: 46.2 }, 1329, '1462 73 -390')).toBe('walking 46 blocks to take off from 176 66 -87, then flying part of the 1329 blocks to 1462 73 -390 and walking the rest');
  });
});

describe('W9: no trip mends the elytra first in danger (commands-fly.ts mendDanger)', () => {
  const stock = () => {
    const s = {
      runs: 0,
      asked: 0,
      name: 'mend' as const,
      needed: () => false,
      run: () => Promise.resolve(),
      tripMend: () => {
        s.asked++;
        const best = { kind: 'fish' as const, ppm: 14, setupS: 12, cap: 900, what: 'fishing at the water 6 blocks off', points: 80, seconds: 120, rate: 40 };
        return { need: { points: 80, piece: 'elytra', left: 150, max: 432, critical: true, why: 'trip' as const }, best, until: 310, part: 1714 };
      },
      mendFor: async () => {
        s.runs++;
        return { ok: false, reason: 'stopped' };
      },
    };
    return s;
  };

  it('`!fly` 3000 on 150 uses with a quick mend near: mended first at full health, not with the health under half (the part flown)', async () => {
    const ok = stock();
    const r = tripRig({ left: 150, stocks: [ok] });
    r.fly(['0', String(FEET), '3000']);
    await waitFor(() => (ok.runs > 0 ? true : undefined));
    expect(ok.runs).toBe(1);
    const hurt = stock();
    const h = tripRig({ left: 150, stocks: [hurt], health: MEND_FIRST_HEALTH - 1 });
    h.fly(['0', String(FEET), '3000']);
    const p = await waitFor(() => h.flights()[0]);
    expect(hurt.asked).toBe(0);
    expect(hurt.runs).toBe(0);
    expect(p?.target.onward).toBe(true);
    for (const x of [r, h]) for (const w of x.walks) w.end({ ok: false, reason: 'interrupted' });
  });
});

describe('W12: a near rest after a `!fly` landing is walked, no corridor planned (commands-fly.ts rest)', () => {
  it('the goal under a roof 12 blocks from the landing: the navigator\'s walk (base: a corridor plan, 4 s on the Realm)', async () => {
    const goal = { x: 0, y: FEET, z: 1000 };
    const r = tripRig({ roofAt: goal });
    r.settings.set('flyCave', 'on');
    r.settings.set('flyCorridor', 'off');
    const provider = new StubCorridorProvider({ corridors: [] });
    setCorridorProvider(r.task, provider);
    r.fly(['0', String(FEET), '1000']);
    const p = await waitFor(() => r.flights()[0]);
    expect(p).toBeDefined();
    r.land(p!, { ok: true }, { x: 0.5, y: FEET, z: 988.5 });
    const w = await waitFor(() => r.walks[0]);
    expect(w?.goal).toEqual({ type: 'block', p: goal });
    expect(provider.requests).toEqual([]);
    expect(12).toBeLessThan(CORRIDOR_MIN);
    w!.end({ ok: false, reason: 'interrupted' });
  });
});
