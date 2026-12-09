/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track FR7 (the Realm check, round 11): the rest of a `!fly` part is walked (F1: the corridor's cruise the elytra
// refuses is walked, a part's rest is never a corridor, its landing ends no job), a stop in the walk after an
// out-of-rockets landing names that walk (W8), the cruise keeps room under the build limit (W9), and the price of a long
// flight's uses is not low against the measured flights (W14). On fakes.
import { describe, expect, it } from 'vitest';
import { registerFlyCommands } from '../../../src/chat/commands-fly.ts';
import { RuntimeSettings } from '../../../src/config/settings.ts';
import { silentLogger } from '../../../src/log.ts';
import { corridorOf, legOf, StubCorridorProvider, volumeOf } from '../../../src/skills/fly/corridor/coarse-port.ts';
import { CorridorExecutor, type CorridorPorts, type StepOutcome } from '../../../src/skills/fly/corridor/executor.ts';
import { setCorridorProvider } from '../../../src/skills/fly/corridor/registry.ts';
import { CRUISE_CEILING, CRUISE_TOP_ROOM, cruiseHeight, flightSeconds } from '../../../src/skills/fly/plan.ts';
import { BUILD_TOP } from '../../../src/skills/fly/terrain.ts';
import { priceSeconds, priceUses, tripUses } from '../../../src/skills/fly/wear.ts';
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

describe('F1: a cruise the elytra does not cover is walked (corridor/executor.ts)', () => {
  // a corridor whose one leg is a cruise over open ground to the goal (the Realm: `1 leg (fly 404)`, the cruise to the goal)
  const rig = (o: { walk?: (cell: Vec3) => StepOutcome } = {}) => {
    const start = { x: 0, y: FEET, z: 0 };
    const goal = { x: 0, y: FEET, z: 1265 };
    const sky = volumeOf('0:sky:flat', 'sky', { x: -100, y: FEET, z: -100 }, { x: 100, y: 319, z: 2000 });
    const corridor = corridorOf([legOf('fly', start, goal, [], [sky.id])]);
    const provider = new StubCorridorProvider({ corridors: [corridor], volumes: [sky] });
    let pos: Vec3 = { x: 0.5, y: FEET, z: 0.5 };
    const skies: Vec3[] = [];
    const walks: Vec3[] = [];
    const ports: CorridorPorts = {
      provider,
      position: () => ({ ...pos }),
      dim: () => 0,
      solid: (_x, y) => y < FEET,
      loaded: () => true,
      waitLoaded: async () => true,
      // the elytra's ask refuses every cruise: the body never leaves the ground
      flySky: async (cell) => {
        skies.push(cell);
        return { ok: false, reason: 'fly: the elytra has 92 uses left (30 kept for the landing) and the trip of 1265 blocks needs about 97: not flying', at: { ...pos }, refused: 'elytra' };
      },
      flyUnder: async () => ({ ok: false, reason: 'unused' }),
      walk: async (cell) => {
        walks.push(cell);
        const s = o.walk?.(cell) ?? { ok: true, at: { x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5 } };
        if (s.at) pos = { ...s.at };
        return s;
      },
      stopped: () => false,
    };
    return { ex: new CorridorExecutor(ports, { underFly: false, joinMs: 0 }), skies, walks, goal, provider };
  };

  it('the refused cruise is walked to its cell and the trip goes on from there (base: the cruise asked again on each of 5 plans, the trip given up after them)', async () => {
    const t = rig();
    const r = await t.ex.run(t.goal, '3180 80 -420');
    expect(t.skies).toEqual([t.goal]);
    expect(t.walks).toEqual([t.goal]);
    expect(r.ok).toBe(true);
    expect(r.legs[0]).toMatchObject({ mode: 'fly', how: 'walk (elytra)', ok: true });
    expect(r.cruises).toBe(0);
  });

  it('a walk instead of a refused cruise that gets nowhere: the next plan with the same first leg from there ends the trip (one re-plan, not five)', async () => {
    const t = rig({ walk: () => ({ ok: false, reason: 'timeout' }) });
    const r = await t.ex.run(t.goal, '3180 80 -420');
    expect(r.ok).toBe(false);
    expect(r.plans).toBe(2);
    expect(t.walks).toHaveLength(1);
    expect(r.reason).toMatch(/does not cover failed \(timeout\), and the plan from here is the same way$/);
  });
});

/**
 * `!fly` on a fake world: flat ground (the top block at FEET - 1) where z < 2000, nothing loaded past it (the goal's
 * ground is not known: the Realm's 3180 80 -420). Every walk is held until the test ends it.
 */
function tripRig(o: { left?: number; rockets?: number } = {}) {
  const block = (s: boolean) => ({ name: s ? 'stone' : 'air', stateId: 1, states: {}, hardness: s ? 1.5 : 0, solid: s, boxes: [] });
  const slots: (ItemStack | null)[] = [item('firework_rocket', o.rockets ?? 64), item('elytra', 1, 432 - (o.left ?? 432)), ...Array.from({ length: 34 }, () => null)];
  const inventory = { slots, selected: 0, rawItem: () => undefined, window: (id: number) => (id === 120 ? { slots: [null, null, null, null] } : undefined) };
  const world = { blockAt: (p: Vec3) => (p.z >= 2000 ? undefined : block(Math.floor(p.y) <= FEET - 1)), inventory, entityTracker: {}, self: { health: 20, dimension: 0 }, cache: undefined };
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
    tripStocks: [],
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
  const fly = (args: string[]): string[] => {
    const out: string[] = [];
    cmds.get('fly')!.run({ args, sender: { kind: 'console' }, reply: (m: string) => out.push(m), line: {} });
    return out;
  };
  /** the flight ends as `r` with the body at `at` (the FlyProcess's own result). */
  const land = (p: FlyProcess, r: Partial<FlyOutcome>, at: Vec3) => {
    loop.state.pos = { ...at };
    (p as unknown as { resolve(o: FlyOutcome): void }).resolve({ ok: true, target: p.target, distance: 0, seconds: 1, notes: [], ...r });
  };
  return { pve: pve as { tripStop?: () => string[] }, said, walks, added, fly, land, task, settings, slots };
}

describe('F1: the rest of a `!fly` part is walked, its landing ends no job (commands-fly.ts)', () => {
  it('`!fly` 3000 blocks on 150 uses with flyCave on and a corridor layer: after the part the rest is the walk to the goal, no corridor asked (base: the corridor, its cruise refused five times)', async () => {
    const r = tripRig({ left: 150 });
    r.settings.set('flyCave', 'on');
    const provider = new StubCorridorProvider({ corridors: [] });
    setCorridorProvider(r.task, provider);
    r.fly(['0', String(FEET), '3000']);
    const p = await waitFor(() => r.added.find((x): x is FlyProcess => x instanceof FlyProcess));
    expect(p?.target.label).toBe(`a stop on the way to 0 ${FEET} 3000`);
    expect(p?.target.onward).toBe(true);
    // landed on the stop, the elytra worn down by the flight to 92 uses (the rest it no longer covers)
    r.slots[1] = item('elytra', 1, 432 - 92);
    r.land(p!, { ok: true }, { x: 0.5, y: FEET, z: Math.floor(p!.target.z) + 0.5 });
    const w = await waitFor(() => r.walks[0]);
    expect(w?.goal).toEqual({ type: 'block', p: { x: 0, y: FEET, z: 3000 } });
    expect(provider.requests).toEqual([]);
    // the part's landing is a step of the trip: no `fly: done` while the trip walks on (base: the job's end line)
    expect(await p!.outcome).toMatchObject({ state: 'done', step: true, onward: true });
    expect(r.pve.tripStop?.()).toEqual([`the trip to 0 ${FEET} 3000 (walking the rest)`]);
    w!.end({ ok: false, reason: 'interrupted' });
  });

  it('a whole flight (not a part) still ends its job when it lands: flyResult', () => {
    expect(flyResult({ ok: true }, false)).toMatchObject({ state: 'done' });
    expect(flyResult({ ok: true }, false)).not.toHaveProperty('step');
    expect(flyResult({ ok: true }, true, true)).toMatchObject({ state: 'done', step: true, onward: true });
  });
});

describe('W8: a stop in the walk after an out-of-rockets landing names the walk (commands-fly.ts)', () => {
  it('`!fly` 1000 blocks, down out of rockets: `!stop` says `(walking the rest)` (base: `(flying)`)', async () => {
    const r = tripRig();
    r.fly(['0', String(FEET), '1000']);
    const p = await waitFor(() => r.added.find((x): x is FlyProcess => x instanceof FlyProcess));
    expect(p).toBeDefined();
    r.slots[0] = null; // (the rockets are gone)
    r.land(p!, { ok: false, reason: 'no_rockets' }, { x: 0.5, y: FEET, z: 600.5 });
    const w = await waitFor(() => r.walks[0]);
    expect(w).toBeDefined();
    expect(r.pve.tripStop?.()).toEqual([`the trip to 0 ${FEET} 1000 (walking the rest)`]);
    w!.end({ ok: false, reason: 'interrupted' });
  });
});

describe('W9: the cruise keeps room under the build limit for the climb (plan.ts cruiseHeight)', () => {
  it('the Realm part: 1 716 blocks from y 183 over ground at 142 wanted 302.8 and climbed to 319.8; now at CRUISE_CEILING', () => {
    expect(CRUISE_CEILING).toBe(BUILD_TOP - CRUISE_TOP_ROOM);
    const sky = () => 141;
    const cz = cruiseHeight({ x: 183.5, y: 183, z: -420.5 }, { x: 1904.5, z: -421.5, top: 142, half: 1 }, sky, { maxClimb: 120 });
    expect(cz.needed).toBeGreaterThan(CRUISE_CEILING);
    expect(cz.y).toBe(CRUISE_CEILING);
    // a shorter trip is planned as before; the terrain and a start over the ceiling still win
    expect(cruiseHeight({ x: 0, y: 70, z: 0 }, { x: 0.5, z: 700.5, top: 70, half: 1 }, () => 69).y).toBeLessThan(CRUISE_CEILING);
    expect(cruiseHeight({ x: 0, y: 310, z: 0 }, { x: 0.5, z: 3000.5, top: 70, half: 1 }, () => 69).y).toBe(310);
    expect(cruiseHeight({ x: 0, y: 200, z: 0 }, { x: 0.5, z: 3000.5, top: 70, half: 1 }, (_x, z) => (z === 1500 ? 300 : 69)).y).toBeGreaterThan(300);
  });
});

describe("W14: a long flight's price of the elytra's uses against the flights measured (wear.ts priceUses)", () => {
  // the Realm, round 11 (crafted rockets, the flight's ticks: one use a second): 296, 328, 343, 697, 735, 1 716 blocks
  const realm: [number, number][] = [
    [296, 21.5],
    [328, 22.9],
    [343, 23.6],
    [697, 41.7],
    [735, 36.4],
    [1716, 80.8],
  ];
  // FR5 on bds-fly2 (flat, crafted rockets, the elytra's uses read): 500, 1 000, 3 000 blocks
  const flat: [number, number][] = [
    [500, 34],
    [500, 29],
    [1000, 46],
    [1000, 44],
    [3000, 116],
    [3000, 107],
  ];

  it('flightSeconds alone was low on every Realm trip (base: the part priced 72 and used 80); the price is not low on the Realm and within 5 over', () => {
    for (const [d, s] of realm) expect(flightSeconds(d)).toBeLessThan(s);
    const err = realm.map(([d, s]) => priceUses(d) - s);
    for (const e of err) expect(e).toBeGreaterThanOrEqual(-2);
    for (const e of err) expect(e).toBeLessThanOrEqual(5);
    expect(err.reduce((a, b) => a + b, 0) / err.length).toBeGreaterThanOrEqual(0);
    expect(priceUses(1716)).toBe(83);
    expect(Math.round(priceSeconds(3000))).toBe(priceUses(3000));
    // an Unbreaking III elytra wears its share
    expect(priceUses(3000, 3)).toBe(Math.ceil(priceSeconds(3000) * 0.26));
  });

  it("the part's margin holds: the takeoff's ask (a held landing) covers every flight measured", () => {
    for (const [d, s] of [...realm, ...flat]) expect(tripUses(d, { hold: true })).toBeGreaterThan(s);
    for (const [d, s] of flat) expect(priceUses(d)).toBeGreaterThanOrEqual(s - 3);
  });
});
