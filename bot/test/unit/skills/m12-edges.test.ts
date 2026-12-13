// docs/dev/pve.md "Dodging on real ground", decision 0079 addendum (Track M12): the falls that cost health while a bot
// with no blade gets out of an archer's line. Two causes were left: an arrow's push on a body near an edge (the dodge kept
// 1.3 blocks of safe ground behind it, along the sum of the ways away from the shooters only), and the flight on foot's
// own walk, which took a fall that costs health once no hostile was within 16 (the fall policy's budget then is the
// health above fallMargin).
//   - the dodge keeps EDGE_MARGIN (2.5) of safe ground on every shooter's push line, every cell on the way, and never
//     heads towards such an edge;
//   - GotoOptions.hurtFalls false: the goto's fall policy is the one a hostile near gives with hostileFallHp 0 (no fall
//     that costs health, no clutch, no hold for a block to pass), whatever the health; the flight on foot asks for it
//     (PveRules.fleeNoFall, on).
import { describe, expect, it, vi } from 'vitest';
import type { Logger } from '../../../src/log.ts';
import { dodgeStep, EDGE_MARGIN, safeHeading } from '../../../src/skills/combat/dodge.ts';
import { DEFAULT_FALL_SETTINGS } from '../../../src/skills/fall/clutch.ts';
import { fallPolicy, noHurtFalls, type FallPolicyInputs } from '../../../src/skills/fall/policy.ts';
import { BotSkills } from '../../../src/skills/index.ts';
import type { TerrainClass } from '../../../src/skills/terrain/classify.ts';
import { PveController, PVE_RULES_DEFAULT } from '../../../src/tasks/pve.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { EntityInfo, Vec3 } from '../../../src/world/types.ts';
import { FlatGrid } from './combat-fakes.ts';
import { fakeWorld, harness } from './fakes.ts';
import { flatGen, type GenWorld } from './genworld.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './pve-fakes.ts';

const F = -60;
const me: Vec3 = { x: 0.5, y: F, z: 0.5 };
const dirOf = (yaw: number) => ({ x: -Math.sin((yaw * Math.PI) / 180), z: Math.cos((yaw * Math.PI) / 180) });

/** A flat grid with holes (no floor all the way down: an edge; Track M16: a hole 1 deep is a step the body walks) where `holes` says. */
class HoleGrid extends FlatGrid {
  readonly holes = new Set<string>();
  override cls(x: number, y: number, z: number): TerrainClass | undefined {
    if (y <= F - 1 && this.holes.has(`${x},${z}`)) return { boxes: [], top: 0, floor: false } as unknown as TerrainClass;
    return super.cls(x, y, z);
  }
}

describe('the dodge keeps 2.5 blocks of safe ground on every push line (dodge.ts EDGE_MARGIN)', () => {
  it('EDGE_MARGIN is 2 to 2.5 blocks (an arrow pushes a bare body 1.5 to 2.1 blocks)', () => {
    expect(EDGE_MARGIN).toBeGreaterThanOrEqual(1.9);
    expect(EDGE_MARGIN).toBeLessThanOrEqual(2.5);
  });

  it('an edge 1.5 to 2.5 behind (past the old 1.3): the dodge drifts back in, across the line still', () => {
    const sh = [{ pos: { x: 12.5, y: F, z: 0.5 }, kind: 'archer' as const }];
    const g = new HoleGrid();
    for (let z = -8; z <= 8; z++) g.holes.add(`-2,${z}`);
    for (const dir of [1, -1] as const) {
      const s = dodgeStep({ me, shooters: sh, dir, inFlight: true, sinceFlip: 0, grid: g })!;
      const h = dirOf(s.yaw);
      expect(h.x).toBeGreaterThan(0.2); // in, away from the edge
      expect(Math.abs(h.z)).toBeGreaterThan(0.8);
    }
  });

  it('a ditch 1 behind with ground past it: every cell up to the margin counts, not only the last', () => {
    const sh = [{ pos: { x: 12.5, y: F, z: 0.5 }, kind: 'archer' as const }];
    const g = new HoleGrid();
    for (let z = -8; z <= 8; z++) g.holes.add(`-1,${z}`);
    const s = dodgeStep({ me, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: g })!;
    expect(dirOf(s.yaw).x).toBeGreaterThan(0.2);
  });

  it('two shooters at right angles: the edge on the second one\'s push line (not on the sum of the ways out) is kept off, either way across', () => {
    const sh = [
      { pos: { x: 12.5, y: F, z: 0.5 }, kind: 'archer' as const }, // pushes -x
      { pos: { x: 0.5, y: F, z: -11.5 }, kind: 'archer' as const }, // pushes +z
    ];
    const g = new HoleGrid();
    for (let x = -8; x <= 8; x++) g.holes.add(`${x},2`); // the drop 1.5 to 2.5 out on +z
    for (const dir of [1, -1] as const) {
      const s = dodgeStep({ me, shooters: sh, dir, inFlight: true, sinceFlip: 0, grid: g })!;
      expect(s).toBeDefined();
      expect(dirOf(s.yaw).z).toBeLessThanOrEqual(1e-6); // never towards the edge
    }
  });

  it('the edge on the way out: never towards it; that side shut too, the other way', () => {
    const sh = [{ pos: { x: 4.5, y: F, z: 0.5 }, kind: 'archer' as const }]; // within DODGE_CLOSE: mostly out (-x)
    const g = new HoleGrid();
    for (let z = -6; z <= 6; z++) g.holes.add(`-2,${z}`);
    const s = dodgeStep({ me, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: g })!;
    const h = dirOf(s.yaw);
    expect(h.x).toBeGreaterThanOrEqual(-1e-6);
    for (let x = -3; x <= 3; x++) g.add(x, F, Math.sign(h.z) * 2).add(x, F + 1, Math.sign(h.z) * 2);
    const t = dodgeStep({ me, shooters: sh, dir: s.dir, inFlight: true, sinceFlip: 0, grid: g })!;
    expect(Math.sign(dirOf(t.yaw).z)).toBe(-Math.sign(h.z));
    expect(dirOf(t.yaw).x).toBeGreaterThanOrEqual(-1e-6);
  });

  it('a ledge 1 wide along the line of fire, its end 1.5 behind: no way across; Track M16: back in to where the end is out of the push (the refuge), not the ordinary flight that stood there', () => {
    const sh = [{ pos: { x: 12.5, y: F, z: 0.5 }, kind: 'archer' as const }];
    const g = new HoleGrid();
    for (let x = -20; x <= 20; x++) for (let z = -8; z <= 8; z++) if (z !== 0 || x <= -2) g.holes.add(`${x},${z}`);
    const s = dodgeStep({ me, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: g })!;
    expect(s.refuge).toBe(true);
    expect(dirOf(s.yaw).x).toBeGreaterThan(0.9);
  });

  it('open ground 3 out: the dodge drifts out as before (no edge within the margin)', () => {
    const sh = [{ pos: { x: 12.5, y: F, z: 0.5 }, kind: 'archer' as const }];
    const g = new HoleGrid();
    for (let z = -8; z <= 8; z++) g.holes.add(`-4,${z}`);
    const s = dodgeStep({ me, shooters: sh, dir: 1, inFlight: true, sinceFlip: 0, grid: g })!;
    expect(dirOf(s.yaw).x).toBeLessThan(0); // out (away from the archer at 12, inside its band)
  });
});

describe('the flight\'s run by hand keeps to safe cells (dodge.ts safeHeading)', () => {
  it('open ground: the heading as it is; an edge ahead: the nearest safe turn; a ledge\'s end: none (the body stands)', () => {
    const g = new HoleGrid();
    expect(dirOf(0).z).toBeCloseTo(1);
    const open = safeHeading(g, me, -1, 0)!;
    expect(open.x).toBeCloseTo(-1);
    // the drop 2 out on -x: a turn of 60 degrees or more, never straight on
    for (let z = -8; z <= 8; z++) g.holes.add(`-2,${z}`);
    const turned = safeHeading(g, me, -1, 0)!;
    expect(turned).toBeDefined();
    expect(Math.abs(turned.z)).toBeGreaterThan(0.8);
    // a ledge 1 wide along x ending 2 out: no safe heading at all
    const ledge = new HoleGrid();
    for (let x = -8; x <= 8; x++) for (let z = -8; z <= 8; z++) if (z !== 0 || x <= -2) ledge.holes.add(`${x},${z}`);
    expect(safeHeading(ledge, me, -1, 0)).toBeUndefined();
    expect(safeHeading(undefined, me, -2, 0)).toEqual({ x: -1, z: 0 });
  });
});

describe('a goto that takes no fall that costs health (GotoOptions.hurtFalls false)', () => {
  const live = (o: Partial<FallPolicyInputs> = {}): FallPolicyInputs => ({ enabled: true, health: 20, healthKnown: true, absorption: 0, margin: 8, epf: 0, burning: false, hostileDistance: Infinity, bucket: true, clutchOn: true, waterWorks: true, clutchMax: 40, detourFallHp: 2, ...o });

  it('noHurtFalls: the policy a hostile near gives with hostileFallHp 0 (no budget, no clutch, no fall to save a walk, nothing that passes by itself)', () => {
    const p = noHurtFalls(fallPolicy(live()))!;
    expect(p).toMatchObject({ hpBudget: 0, clutch: false });
    expect(p.walkHp).toBeUndefined();
    expect(p.afterBlock).toBeUndefined();
    expect(p.hostileCap).toBeUndefined();
    expect(p.blocked).toBeDefined();
    // the hostile rule's own block word is kept
    expect(noHurtFalls(fallPolicy(live({ hostileDistance: 9 })))!.blocked).toBe('a hostile 9 blocks away');
    expect(noHurtFalls(undefined)).toBeUndefined(); // long falls off: the 3 harmless blocks, as before
  });

  /** A strip 31 long, 5 wide and 5 high (feet -55 on it), its only way down without a fall a staircase at the east end. */
  function ledge(stairs: boolean): GenWorld {
    const g = flatGen({ x: -32, y: -64, z: -32 }, { x: 96, y: 40, z: 64 });
    g.fill({ x: 0, y: -60, z: 0 }, { x: 30, y: -56, z: 4 }, 'stone');
    if (stairs) for (let i = 0; i < 4; i++) g.fill({ x: 31 + i, y: -60, z: 2 }, { x: 31 + i, y: -57 - i, z: 2 }, 'stone');
    return g;
  }
  const START: Vec3 = { x: 2, y: -55, z: 2 };
  const GOAL = { type: 'block' as const, p: { x: -3, y: -60, z: 2 } };
  const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

  async function run(stairs: boolean, hurtFalls: boolean | undefined): Promise<{ res: { ok: boolean; reason?: string } | undefined; ticks: number; bigDrop: number; lines: string[] }> {
    const lines: string[] = [];
    const logger: Logger = { debug() {}, info: (m: string) => lines.push(m), warn() {}, error() {} };
    const h = harness(START);
    const world = { ...fakeWorld(ledge(stairs)), self: { health: 20, food: 20, healthKnown: true } };
    const skills = new BotSkills({ loop: h.loop, world, logger });
    skills.falls.settings = () => ({ ...DEFAULT_FALL_SETTINGS, detourFallHp: 2 });
    h.conn.tick(3);
    // the planner's options for such a goto: no budget
    expect(skills.nav.planOptions(hurtFalls === undefined ? {} : { hurtFalls }).falls?.hpBudget ?? 0).toBe(hurtFalls === false ? 0 : 12);
    let res: { ok: boolean; reason?: string } | undefined;
    void skills.goto(GOAL, hurtFalls === undefined ? {} : { hurtFalls }).then((r) => (res = r));
    let ticks = 0;
    let onGround = h.loop.state.pos.y;
    let bigDrop = 0;
    for (; ticks < 2500 && res === undefined; ticks++) {
      h.conn.tick();
      await flush();
      const y = h.loop.state.pos.y;
      if (h.loop.state.onGround) {
        bigDrop = Math.max(bigDrop, onGround - y);
        onGround = y;
      }
    }
    skills.dispose();
    return { res, ticks, bigDrop, lines };
  }

  it('the 5-block drop (2 HP) that saves 70 blocks: taken by default, walked round by the stairs with hurtFalls false', async () => {
    const plain = await run(true, undefined);
    expect(plain.res).toEqual({ ok: true });
    expect(plain.bigDrop).toBeGreaterThan(3.5);
    const safe = await run(true, false);
    expect(safe.res).toEqual({ ok: true });
    expect(safe.bigDrop).toBeLessThanOrEqual(1.1); // the stairs, a block at a time
  });

  it('no stairs: with hurtFalls false the goto ends unreachable on the strip, holds for nothing, never drops', async () => {
    const safe = await run(false, false);
    expect(safe.res?.ok).toBe(false);
    expect(safe.res?.reason).toBe('unreachable');
    expect(safe.bigDrop).toBeLessThanOrEqual(1.1);
    expect(safe.lines.some((l) => l.includes('holding up to'))).toBe(false);
  });
});

describe('the flight on foot asks for no fall that costs health (PveRules.fleeNoFall)', () => {
  function controller(health: number) {
    const src = new FakeSource();
    const loop = new FakeLoop();
    const ents = new Map<bigint, EntityInfo>();
    const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
    const self = { runtimeId: 1n, health, food: 20 };
    const pve = new PveController({ source: src, world: { entities: ents, inventory: new Inventory(() => null, () => 1n), self }, loop, skills: mover, home: () => ({ x: 0, y: F, z: 0 }), shelter: () => undefined, inactive: () => false, options: { guard: { on: true, radius: 16 } } });
    src.emit('start_game', { entity_id: -42n });
    src.emit('set_health', { health });
    pve.settings.set('mobReflex', false);
    return { src, loop, ents, pve, mover, self };
  }

  it('on by default: every leg of a flight (away, then far) is a goto with hurtFalls false; off: as before', () => {
    expect(PVE_RULES_DEFAULT.fleeNoFall).toBe(true);
    for (const on of [true, false]) {
      const s = controller(5);
      s.pve.rules.fleeNoFall = on;
      const at = { x: 30.5, y: F, z: 0.5 };
      s.loop.pos = at;
      s.ents.set(8n, mob(8n, 'minecraft:zombie', { x: at.x - 5, y: F, z: at.z }));
      s.pve.setGuard({ on: true, radius: 16 });
      s.loop.step(30);
      s.ents.set(8n, mob(8n, 'minecraft:zombie', { x: at.x - 13, y: F, z: at.z }));
      const t = performance.now();
      const spy = vi.spyOn(performance, 'now').mockReturnValue(t + 3000);
      s.mover.finish({ ok: true });
      s.loop.step(30);
      spy.mockRestore();
      const legs = s.mover.gotos.map((g, i) => ({ type: String(g.goal.type), opts: s.mover.gotoOpts[i] })).filter((l) => l.type === 'runAway' || l.type === 'block');
      expect(legs.length).toBeGreaterThan(0);
      for (const l of legs) expect(l.opts?.hurtFalls).toBe(on ? false : undefined);
      s.pve.dispose();
    }
  });
});

describe('Track M12: the bare night (no blade at night, shot by what it cannot reach)', () => {
  const stack = (name: string, count: number) => ({ name, networkId: 1, count, metadata: 0 });
  function night(tod: number, opts: { blade?: boolean; health?: number } = {}) {
    const src = new FakeSource();
    const loop = new FakeLoop();
    loop.pos = { ...me };
    const ents = new Map<bigint, EntityInfo>();
    const inventory = new Inventory(() => null, () => 1n);
    inventory.setItem(0, 0, stack('cobblestone', 32));
    if (opts.blade) inventory.setItem(0, 1, stack('iron_sword', 1));
    const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }), place: () => Promise.resolve({ ok: true }), dig: () => Promise.resolve({ ok: true }) });
    Object.assign(mover.nav, { grid: new FlatGrid() });
    const clock = { tod };
    const health = opts.health ?? 18;
    const pve = new PveController({
      source: src,
      world: { entities: ents, inventory, self: { runtimeId: 1n, health } },
      loop,
      skills: mover,
      home: () => undefined,
      shelter: () => undefined,
      night: { wantsShelter: () => false, inside: () => false, state: 'idle', status: () => ({ timeOfDay: clock.tod }) },
      inactive: () => false,
      options: { guard: { on: false, radius: 16 } },
    });
    src.emit('start_game', { entity_id: -42n });
    src.emit('set_health', { health });
    const hit = () => (pve as unknown as { recentHits: { damage: number; at: number }[] }).recentHits.push({ damage: 6, at: performance.now() });
    return { pve, ents, clock, hit };
  }

  it('sealIn on, night, no blade, a shooter in sight and a hit: critical at 18 health; not by day, with a blade, with sealIn off, unhit or with no shooter', () => {
    const s = night(18_000);
    s.ents.set(7n, mob(7n, 'minecraft:witch', { x: 10.5, y: F, z: 0.5 }));
    s.hit();
    expect(s.pve.critical(me)).toBe(false); // sealIn off (the default): as before (18 > 8)
    s.pve.settings.set('sealIn', true);
    expect(s.pve.shellFirst(me, true)).toBe('shot at night with no sword');
    expect(s.pve.critical(me)).toBe(true);
    s.clock.tod = 6_000;
    expect(s.pve.critical(me)).toBe(false); // day
    s.clock.tod = 18_000;
    s.ents.delete(7n);
    s.ents.set(8n, mob(8n, 'minecraft:zombie', { x: 10.5, y: F, z: 0.5 }));
    expect(s.pve.critical(me)).toBe(false); // no shooter
    s.ents.set(9n, mob(9n, 'minecraft:skeleton', { x: 0.5, y: F, z: 12.5 }));
    expect(s.pve.critical(me)).toBe(true); // an archer counts too
    s.pve.dispose();
    const b = night(18_000, { blade: true });
    b.pve.settings.set('sealIn', true);
    b.ents.set(7n, mob(7n, 'minecraft:witch', { x: 10.5, y: F, z: 0.5 }));
    b.hit();
    expect(b.pve.critical(me)).toBe(false); // a blade: the rules as before
    b.pve.dispose();
    const u = night(18_000);
    u.pve.settings.set('sealIn', true);
    u.ents.set(7n, mob(7n, 'minecraft:witch', { x: 10.5, y: F, z: 0.5 }));
    expect(u.pve.critical(me)).toBe(false); // not hit in the last 3 s
    u.pve.dispose();
  });

  it('a shell put up for the bare night opens once nothing is in its watch, not at day (Track M13: never "until day")', () => {
    type Ep = Record<string, unknown>;
    interface Flee { ep: Ep | undefined; sealing: Promise<void> | undefined; sealStep(ep: Ep, t: number, now: number, me: Vec3): void; token: number }
    for (const witch of [false, true]) {
      const s = night(18_000, { health: 20 });
      s.pve.settings.set('sealIn', true);
      if (witch) s.ents.set(7n, mob(7n, 'minecraft:witch', { x: 20.5, y: F, z: 0.5 })); // out of 16, in the watch (24)
      const f = s.pve.fleeProcess as unknown as Flee;
      const now = performance.now();
      const ep: Ep = { phase: 'sealed', sealedAt: now - 60_000, bites: 0, start: { ...me }, startAt: now - 60_000 };
      f.ep = ep;
      f.sealStep(ep, f.token, now, me);
      f.sealStep(ep, f.token, now + 2001, me); // (2 s and a little: a sum less its start is not always 2000 in floating point)
      expect(f.sealing !== undefined).toBe(!witch); // full health, nothing in the watch for 2 s: out at night
      s.pve.dispose();
    }
  });
});
