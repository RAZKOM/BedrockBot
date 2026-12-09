// Track FR3 (docs/dev/flight.md "The goal's cell", "Fly, then walk: the flight's own price"; Realm check round 8): the
// rules behind the round's flight faults, each general:
//   - F1: the corridor keeps a walk leg's end on a partial block (a slab, a carpet, an enchanting table) where the walk
//     stands (CorridorPorts.stand, the navigator's rule): the cell view calls that cell solid and lifted the end to the
//     cell over it, which no walk reaches (`unreachable`, 4.4 blocks from home, 4 trips of 4)
//   - the corridor's end line counts in the singular where it is one (W14)
//   - F2: under Slow Falling a flight's way down is slow wherever it lands: the price says so (flightPrice `slowS`) and a
//     trip a walk does sooner walks (it flew 50 to 62 s home, priced 14 to 18 s)
//   - F3: a probe that found no walk within its own rules prices the walk at the straight line's lower bound
//   - the lines: a failed `!fly` trip's note names the `!fly` (W1), a landing moved in the air says so (W3), a trip's
//     rockets said once (W4), the chores wait between a trip's steps (W6), a walk's `left` is its way (W7)
// (every case uses what the base source has too, so each fails there for its own rule, not an import)
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { events } from '../../../src/events/bus.ts';
import type { BotEvent } from '../../../src/events/registry.ts';
import { silentLogger } from '../../../src/log.ts';
import { CorridorExecutor, type CorridorPorts, type StepOutcome } from '../../../src/skills/fly/corridor/executor.ts';
import { standable, standableNear } from '../../../src/skills/fly/corridor/stretches.ts';
import { SupplyWatch, type FlightKit } from '../../../src/skills/fly/kit.ts';
import { flightPrice, flyThenWalkDecide, flyThenWalkWhy, walkAllOf } from '../../../src/skills/fly/landprice.ts';
import { landingLine, type FlyTarget } from '../../../src/tasks/process/fly.ts';
import { GotoProcess } from '../../../src/tasks/process/goto.ts';
import { BaseProcess, PRIORITY, ProcessManager, type ProcessKind, type ProcessStatus } from '../../../src/tasks/process/manager.ts';
import type { Vec3 } from '../../../src/world/types.ts';
import { corridorWorld } from './fly-corridor-world.ts';

const same = (a: Vec3, b: Vec3): boolean => a.x === b.x && a.y === b.y && a.z === b.z;

describe('F1: a walk leg ending on a partial block keeps its cell (executor.ts legEnd, CorridorPorts.stand)', () => {
  const origin = { x: 1000, z: 2000 };
  /**
   * the corridor's last walk leg to the goal, the goal's cell holding a block 0.75 high (an enchanting table: solid in
   * the corridor's cell view, the walk stands on it inside its cell). The walk reaches that cell only; a walk to any other
   * cell of the goal's column ends `unreachable` (the navigator: no node there).
   */
  const rig = (o: { stand: boolean; partial?: boolean; lines?: string[] }) => {
    const w = corridorWorld(origin);
    const g = w.goal;
    const partial = o.partial ?? true;
    const walkLeg = { ...w.corridor.legs.at(-1)!, from: w.flyEnd, to: { ...g }, portals: [] };
    const provider = w.stub([{ ...w.corridor, status: 'found' as const, legs: [walkLeg] }]);
    let pos: Vec3 = { x: w.flyEnd.x + 0.5, y: w.flyEnd.y, z: w.flyEnd.z + 0.5 };
    const walks: Vec3[] = [];
    const solid = (x: number, y: number, z: number): boolean => (partial && same({ x, y, z }, g)) || w.solidAt(x, y, z);
    const ports: CorridorPorts = {
      provider,
      position: () => ({ ...pos }),
      dim: () => 0,
      solid,
      loaded: () => true,
      waitLoaded: () => Promise.resolve(true),
      flySky: () => Promise.resolve({ ok: false, reason: 'unused' }),
      flyUnder: () => Promise.resolve({ ok: false, reason: 'unused' }),
      // the navigator's rule: the table's own cell (feet 0.75 up in it), or a cell the cell view stands a body in
      ...(o.stand ? { stand: (x: number, y: number, z: number) => (partial && same({ x, y, z }, g)) || standable(solid, x, y, z) } : {}),
      walk: (cell) => {
        walks.push(cell);
        if (cell.x === g.x && cell.z === g.z && cell.y !== g.y) return Promise.resolve<StepOutcome>({ ok: false, reason: 'unreachable', at: { ...pos } });
        pos = { x: cell.x + 0.5, y: cell.y + (partial && same(cell, g) ? 0.75 : 0), z: cell.z + 0.5 };
        return Promise.resolve<StepOutcome>({ ok: true, at: { ...pos } });
      },
      stopped: () => false,
      ...(o.lines ? { log: { ...silentLogger, info: (m: string) => o.lines!.push(m) } } : {}),
    };
    return { w, g, walks, ex: new CorridorExecutor(ports, { underFly: false }) };
  };

  it("with the walk's rule the leg ends in the block's own cell and the trip arrives (it walked to the cell over it and gave up)", async () => {
    const t = rig({ stand: true });
    const r = await t.ex.run(t.g, 'home');
    expect(t.walks).toEqual([t.g]);
    expect(r.ok).toBe(true);
    expect(r.replans).toBe(0);
  });

  it('without the rule (a port that has none) the cell view alone decides, as before: the cell over the block', async () => {
    const t = rig({ stand: false });
    const r = await t.ex.run(t.g, 'home');
    expect(t.walks[0]).toEqual({ ...t.g, y: t.g.y + 1 });
    expect(r.ok).toBe(false);
  });

  it('a goal on a full floor is the same cell either way', async () => {
    for (const stand of [true, false]) {
      const t = rig({ stand, partial: false });
      const r = await t.ex.run(t.g, 'home');
      expect(t.walks).toEqual([t.g]);
      expect(r.ok).toBe(true);
    }
  });

  it("the trip's end line counts one plan, one re-plan and one route re-plan in the singular (W14)", async () => {
    const lines: string[] = [];
    const t = rig({ stand: true, lines });
    await t.ex.run(t.g, 'home');
    const end = lines.find((l) => l.startsWith('corridor: arrived at'))!;
    expect(end).toMatch(/: 1 corridor plan \(0 re-plans\), 0 cruises, 0 windows underground, 1 walk, 0 rockets, 0 corrections, 0 route re-plans, 0 held, /);
  });
});

describe('F1: the nearest standable cell takes the walk\'s rule (stretches.ts standableNear)', () => {
  it("a partial block's own cell before the cell over it; without the rule the cell over it", () => {
    // a floor at y 63, a slab in the cell 0 64 0 (solid in the cell view)
    const solid = (x: number, y: number, z: number): boolean => y <= 63 || (x === 0 && y === 64 && z === 0);
    const stand = (x: number, y: number, z: number): boolean => (x === 0 && y === 64 && z === 0) || standable(solid, x, y, z);
    expect(standableNear(solid, { x: 0.5, y: 64, z: 0.5 })).toEqual({ x: 0, y: 65, z: 0 });
    expect(standableNear(solid, { x: 0.5, y: 64, z: 0.5 }, 2, solid, stand)).toEqual({ x: 0, y: 64, z: 0 });
  });
});

describe('F2: the way down under Slow Falling (landprice.ts flightPrice `slowS`)', () => {
  // the Realm, round 8: `!goto home` from 79 blocks, the climb's top at y 125 over a floor at 57, a Slow Falling of 60 s
  // given 15 s before the takeoff: priced 17.8 s, flown in 51 s; `!fly home` from 172: said about 14 s, flown in 50 to 62 s
  const home = { distance: 79, fromY: 75, floorY: 57, cruiseY: 100, gain: 50 };
  const far = { distance: 172, fromY: 64, floorY: 57, cruiseY: 110, gain: 72 };

  it('a flight under Slow Falling is priced near what it took; without the effect as before', () => {
    const plain = flightPrice(home).s;
    const slow = flightPrice({ ...home, slowS: 45 }).s;
    expect(plain).toBeLessThan(20);
    expect(slow).toBeGreaterThan(45);
    expect(slow).toBeLessThan(65);
    const farSlow = flightPrice({ ...far, slowS: 45 }).s;
    expect(farSlow).toBeGreaterThan(50);
    expect(farSlow).toBeLessThan(70);
    // the effect running out early prices the rest of the way down at the plain sink: between the two
    const short = flightPrice({ ...home, slowS: 10 }).s;
    expect(short).toBeGreaterThan(plain);
    expect(short).toBeLessThan(slow);
    // an effect with no end known holds to the touchdown
    expect(flightPrice({ ...home, slowS: Infinity }).s).toBeGreaterThan(slow);
  });

  it('a trip a walk does in about 20 s walks under Slow Falling, flies without it', async () => {
    // (a 10-block flight to a landing on the goal against a 79-block walk: the straight line's bound proves it without the effect)
    const ask = (slowS?: number) => flyThenWalkDecide({ straight: 79, flight: { ...home, distance: 10, ...(slowS !== undefined ? { slowS } : {}) }, landWalkS: 0, probe: () => Promise.resolve(undefined) });
    const plain = await ask();
    const slow = await ask(45);
    expect(plain.fly).toBe(true);
    expect(slow.fly).toBe(false);
    expect(slow.line).toMatch(/under Slow Falling/);
    expect(plain.line).not.toMatch(/Slow Falling/);
  });

  it('the refusal for a landing on the goal names the slow way down, not a walk of 0 blocks', () => {
    const why = flyThenWalkWhy;
    expect(why('no time', 0, true)).toBe('a flight would save no time (under Slow Falling its way down is slow)');
    expect(why('only 4 s', 12, true)).toBe('a flight would save only 4 s (the landing would leave 12 blocks to walk; under Slow Falling its way down is slow)');
  });
});

describe('F3: a probe that found no walk within its own rules is no proof of none (walkAllOf)', () => {
  it('priced at the straight line, a lower bound, not as no walk at all', () => {
    const none = walkAllOf(67, { status: 'none' } as never);
    expect(Number.isFinite(none.s)).toBe(true);
    expect(none.s).toBe(walkAllOf(67, undefined).s);
  });
});

describe('W1: a failed last walk of a `!fly` trip is told as the `!fly` (GotoProcess `trip`, events/jobs.ts)', () => {
  let seen: BotEvent[];
  beforeEach(() => {
    events.reset();
    seen = [];
    events.subscribe((e) => seen.push(e));
  });
  afterEach(() => events.reset());

  it('its job.failed names `fly`, not `goto` (the away note said `job goto failed` for a `!fly home`)', async () => {
    let end: ((r: { ok: boolean; reason?: string }) => void) | undefined;
    const mover = { goto: () => new Promise((r) => (end = r)), cancel: () => undefined, nav: { busy: false } };
    const pm = new ProcessManager();
    const p = pm.add(new GotoProcess({ goal: { type: 'block', p: { x: 5, y: -60, z: 5 } }, mover: mover as never, position: () => ({ x: 0, y: -60, z: 0 }), trip: 'fly' } as never));
    pm.tick();
    end?.({ ok: false, reason: 'unreachable' });
    await p.outcome;
    await new Promise((r) => setTimeout(r, 0));
    const failed = seen.find((e) => e.kind === 'job.failed');
    expect((failed?.data as { job?: string } | undefined)?.job).toBe('fly');
    pm.dispose();
  });
});

describe('W3: a landing moved in the air says it moved (tasks/process/fly.ts landingLine)', () => {
  const t = { label: '183 80 -540', cell: { kind: 'near', x: 205, feet: 80, z: -535 } } as unknown as FlyTarget;
  const line = landingLine;
  it('the second landing line says why it moved; a landing by the goal is not `0 blocks from`', () => {
    expect(line(t, 22, 'a hostile by the first spot')).toBe('fly: the landing moved (a hostile by the first spot): landing 22 blocks from 183 80 -540, then walking');
    expect(line(t, 0.3)).toBe('fly: landing by 183 80 -540, then walking');
    expect(line(t, 1)).toBe('fly: landing 1 block from 183 80 -540, then walking');
  });
});

describe('W4: a trip says its rockets once (kit.ts SupplyWatch `rocketsSaid`)', () => {
  const kit = (rockets: number) => ({ rockets, rocketsHotbar: rockets, boxRockets: 0, boxSlot: -1, elytraWorn: true, elytraSlot: -1, elytraLeft: 400 }) as unknown as FlightKit;
  it('a count another line of the trip said is not said again as `fireworks low`, nor later for the same count', () => {
    const w = new SupplyWatch();
    const check = (k: FlightKit, said?: boolean) => w.check(k, 16, 10, said ? { rocketsSaid: true } : {});
    expect(check(kit(4), true)).toEqual([]);
    expect(check(kit(4))).toEqual([]);
    // a new count is said
    expect(check(kit(3))).toEqual(['fireworks low: 3 rockets left and no fireworks box; give me more (drop them or !bring firework_rocket 64)']);
    // the landing out of rockets: its walk line says them
    expect(check(kit(0), true)).toEqual([]);
  });
});

describe("W6: the chores wait between a trip's steps (ProcessManager.bridge)", () => {
  class P extends BaseProcess {
    want = true;
    readonly name: string;
    readonly kind: ProcessKind;
    private readonly prio: number;
    constructor(name: string, kind: ProcessKind, prio: number) {
      super();
      this.name = name;
      this.kind = kind;
      this.prio = prio;
    }
    get priority(): number {
      return this.prio;
    }
    override wants(): boolean {
      return !this.done && this.want;
    }
    protected run(): void {}
    protected halt(): void {}
    status(): ProcessStatus {
      return { line: this.name };
    }
  }
  const bridge = (pm: ProcessManager, ms: number): void => (pm as unknown as { bridge?: (ms: number) => void }).bridge?.(ms);

  it('a chore does not take the body in the gap; the next step, the walk home and the time end the wait', () => {
    let now = 1000;
    const pm = new ProcessManager({ now: () => now });
    const mend = pm.add(new P('mend', 'auto', PRIORITY.chore));
    mend.want = false;
    pm.tick();
    // the walk to the takeoff site ended; the trip decides its flight
    bridge(pm, 5000);
    mend.want = true;
    pm.tick();
    expect(pm.active).toBeUndefined();
    // the flight: a user process takes the body, the wait is over
    const fly = pm.add(new P('fly', 'user', PRIORITY.user));
    pm.tick();
    expect(pm.active).toBe(fly);
    fly.want = false;
    pm.tick();
    expect(pm.active).toBe(mend);
    // a trip that ends there: the walk home is no chore and goes; the chore runs after the wait
    const pm2 = new ProcessManager({ now: () => now });
    const chore = pm2.add(new P('mend', 'auto', PRIORITY.chore));
    bridge(pm2, 5000);
    pm2.tick();
    expect(pm2.active).toBeUndefined();
    const home = pm2.add(new P('home', 'auto', PRIORITY.home));
    pm2.tick();
    expect(pm2.active).toBe(home);
    home.want = false;
    now += 5001;
    pm2.tick();
    expect(pm2.active).toBe(chore);
    pm.dispose();
    pm2.dispose();
  });
});

describe("W7: a walk's `left` is its way, a landing's `short of` the straight line (GotoProcess status)", () => {
  it('the status says the blocks of walk left', () => {
    const active = { path: [{ x: 0, feet: -60, z: 0 }, { x: 0, feet: -60, z: 100 }], passedAbs: -1, status: 'found' };
    const mover = { goto: () => new Promise(() => undefined), cancel: () => undefined, nav: { busy: true, lastReport: undefined, active } };
    const p = new GotoProcess({ goal: { type: 'block', p: { x: 0, y: -60, z: 100 } }, mover: mover as never, position: () => ({ x: 0.5, y: -60, z: 0.5 }), label: 'walking to rc2' });
    (p as unknown as { controlled: boolean }).controlled = true;
    expect(p.status().line).toBe('walking to rc2, 100 blocks of walk left');
  });
});
