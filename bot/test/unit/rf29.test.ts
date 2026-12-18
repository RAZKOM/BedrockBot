// Track RF29 (docs/dev/food.md "Pens"), on fakes: the pen gate rule. The guard (skills/food/gate.ts): the pen's
// animal at the gate keeps it shut, a food that tempts animals leaves the hand, one out after the gate shut is said;
// the navigator's door step (nav/navigator.ts): the wait at a crowded gate, the end `gate_crowded`, gateForce, the
// close as soon as the body is through; leavePen's step aside and its last walk out; the chores skip a crowded gate.
import { describe, expect, it } from 'vitest';
import { BotSkills } from '../../src/skills/index.ts';
import { GATE_THROUGH, GATE_WAIT, type GateGuard } from '../../src/skills/nav/navigator.ts';
import type { NavActions } from '../../src/skills/nav/index.ts';
import type { Goal } from '../../src/skills/nav/goals.ts';
import { GATE_CHECK_TICKS, GATE_CLEAR, GATE_LEFT_MAX, GATE_LEFT_TICKS, PenGateGuard, TEMPT_ITEMS, THREAT_DY, THREAT_RANGE } from '../../src/skills/food/gate.ts';
import { GATE_CROWDED, leavePen, LEAVE_TRIES, penAside, walkSkips, type Pen } from '../../src/skills/food/pen.ts';
import { eggsStatusLast } from '../../src/tasks/process/eggs.ts';
import { fishStatusLast } from '../../src/tasks/process/food.ts';
import { shearReply, shearResult, shearStatusLast } from '../../src/tasks/process/shear.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import type { GotoOptions, SkillResult } from '../../src/skills/types.ts';
import type { InputLoop } from '../../src/skills/input/inputLoop.ts';
import type { BlockInfo, EntityInfo, Vec3 } from '../../src/world/types.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { lightProbe, LIGHT_PROBE_MS, LIGHT_PROBE_NODES } from '../../src/chat/commands-light.ts';
import { NavGrid } from '../../src/skills/nav/grid.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import { probePath, type ProbeNav } from '../../src/skills/home/reach.ts';
import { spotBound, spotWalk, SPOT_UNDER, TORCH_REACH } from '../../src/skills/light/job.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

function ent(rid: number, type: string, x: number, z: number, y = 0, extra: Partial<EntityInfo> = {}): EntityInfo {
  return { runtimeId: BigInt(rid), uniqueId: BigInt(rid), type: `minecraft:${type}`, pos: { x, y, z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0, ...extra };
}

/** A flat world (grass at y -1), a 7 x 7 oak-fence pen at x 0..6, z 0..6, y 0 with its gate at (3, 0, 0). */
class PenWorld {
  readonly blocks = new Map<string, BlockInfo>();
  set(x: number, y: number, z: number, name: string, states: Record<string, unknown> = {}): void {
    this.blocks.set(`${x},${y},${z}`, blockInfoOf(name, states));
  }
  blockAt(p: Vec3): BlockInfo | undefined {
    const x = Math.floor(p.x);
    const y = Math.floor(p.y);
    const z = Math.floor(p.z);
    if (Math.abs(x) > 64 || Math.abs(z) > 64) return undefined;
    return this.blocks.get(`${x},${y},${z}`) ?? (y < 0 ? blockInfoOf('grass_block') : blockInfoOf('air'));
  }
  pen(): Vec3 {
    for (let x = 0; x < 7; x++) for (let z = 0; z < 7; z++) if (x === 0 || x === 6 || z === 0 || z === 6) this.set(x, 0, z, 'oak_fence');
    this.set(3, 0, 0, 'fence_gate', { open_bit: 0 });
    return { x: 3, y: 0, z: 0 };
  }
}

function guardOn(w: PenWorld, mobs: EntityInfo[], extra: { hand?: { slots: ({ name: string } | null)[]; selected: number }; ticks?: (() => void)[] } = {}) {
  const told: string[] = [];
  const selects: number[] = [];
  const waits: (() => void)[] = extra.ticks ?? [];
  const hand = extra.hand;
  const g = new PenGateGuard({
    entities: () => mobs,
    blockAt: (p) => w.blockAt(p),
    ...(hand ? { hand: { get slots() { return hand.slots; }, get selected() { return hand.selected; }, select: (i: number) => { selects.push(i); hand.selected = i; } } } : {}),
    waitTicks: () => new Promise<void>((r) => waits.push(r)),
    tell: (m) => told.push(m),
  });
  return { g, told, selects, waits };
}

describe('RF29 the guard: no pen gate opens with an animal of the pen at it', () => {
  it(`the pen's animal within ${GATE_CLEAR} of the gate keeps it shut; one farther, outside the pen, a player, a lone gate: not`, () => {
    const w = new PenWorld();
    const gate = w.pen();
    const mobs = [ent(1, 'sheep', 3.5, 4.5)];
    const { g } = guardOn(w, mobs);
    expect(g.pensOf(gate).map((p) => p.id)).toEqual(['1,0,1']);
    expect(g.crowd(gate)).toBeUndefined(); // 4 from the gate's middle
    mobs.push(ent(2, 'chicken', 4.2, 1.6));
    expect(g.crowd(gate)).toBe('a chicken 1.3 from it');
    mobs.splice(1, 1, ent(3, 'cow', 3.5, -1.5)); // outside the pen, 2 from the gate: not the pen's
    expect(g.crowd(gate)).toBeUndefined();
    mobs.push(ent(4, 'player', 3.5, 1.5, 1.62, { username: 'Owner' }));
    expect(g.crowd(gate)).toBeUndefined();
    mobs.push(ent(5, 'zombie', 3.5, 1.5));
    expect(g.crowd(gate)).toBeUndefined(); // a hostile is no farm animal
    mobs.push(ent(6, 'sheep', 1.5, 2.2)); // a lamb counts as much: hypot(2, 1.7) = 2.6 is out of reach
    expect(g.crowd(gate)).toBeUndefined();
    mobs.push(ent(7, 'sheep', 2.4, 2.1)); // hypot(1.1, 1.6) = 1.9
    expect(g.crowd(gate)).toBe('a sheep 1.9 from it');
    // pressed against the shut gate from inside: in the gate's own cell, still the pen's (RC29: a chicken sat there)
    mobs.push(ent(8, 'chicken', 3.5, 0.9));
    expect(g.crowd(gate)).toBe('a chicken 0.4 from it');
    expect(g.pen(gate)).toBe(true);
    // a hostile within THREAT_RANGE of the gate (and THREAT_DY up or down): the walk does not wait (the zombie above)
    expect(THREAT_RANGE).toBe(16);
    expect(g.threat(gate)).toBe('a zombie 1.0 off');
    mobs.splice(mobs.findIndex((m) => m.type.endsWith('zombie')), 1);
    expect(g.threat(gate)).toBeUndefined(); // sheep, chickens, a cow, a player: none
    mobs.push(ent(10, 'creeper', 3.5, -30), ent(11, 'zombie', 3.5, 10.5, THREAT_DY + 2));
    expect(g.threat(gate)).toBeUndefined(); // 30 off; 10 off but too far up
    mobs.push(ent(9, 'skeleton', 3.5, 15.5));
    expect(g.threat(gate)).toBe('a skeleton 15.0 off');
    // a gate with no pen behind it (a garden gate in a wall of air)
    w.set(20, 0, 20, 'fence_gate');
    expect(g.crowd({ x: 20, y: 0, z: 20 })).toBeUndefined();
  });

  it('at the gate a food that tempts animals leaves the hand: an empty slot first, else one with no such food', () => {
    const w = new PenWorld();
    const gate = w.pen();
    expect(TEMPT_ITEMS.has('wheat') && TEMPT_ITEMS.has('wheat_seeds') && TEMPT_ITEMS.has('carrot')).toBe(true);
    const hand = { slots: [{ name: 'minecraft:wheat' }, { name: 'shears' }, null, { name: 'bucket' }] as ({ name: string } | null)[], selected: 0 };
    const a = guardOn(w, [], { hand });
    a.g.arrive(gate);
    expect(a.selects).toEqual([2]);
    a.g.arrive(gate); // empty hand now: nothing
    expect(a.selects).toEqual([2]);
    const full = { slots: [{ name: 'wheat_seeds' }, { name: 'wheat' }, { name: 'shears' }, ...Array.from({ length: 6 }, () => ({ name: 'carrot' }))], selected: 1 };
    const b = guardOn(w, [], { hand: full });
    b.g.arrive(gate);
    expect(b.selects).toEqual([2]);
    const shears = { slots: [{ name: 'shears' }], selected: 0 };
    const c = guardOn(w, [], { hand: shears });
    c.g.arrive(gate);
    expect(c.selects).toEqual([]);
    const lone = { slots: [{ name: 'wheat' }], selected: 0 };
    const d = guardOn(w, [], { hand: lone });
    w.set(20, 0, 20, 'fence_gate');
    d.g.arrive({ x: 20, y: 0, z: 20 }); // no pen: the hand as it is
    expect(d.selects).toEqual([]);
  });

  it(`${GATE_CHECK_TICKS} ticks after the gate shut an animal of the pen outside it is said in one line; none out, nothing said`, async () => {
    const w = new PenWorld();
    const gate = w.pen();
    const mobs = [ent(1, 'chicken', 3.5, 1.5), ent(2, 'sheep', 2.5, 4.5), ent(3, 'cow', 10.5, 10.5)];
    const { g, told, waits } = guardOn(w, mobs);
    g.opened(gate);
    mobs[0] = ent(1, 'chicken', 3.5, -1.8); // walked out while it was open
    g.closed(gate, 12);
    expect(waits).toHaveLength(1);
    expect(told).toEqual([]);
    waits.shift()!();
    await flush();
    expect(told).toEqual(['pen: a chicken got out by the gate at 3 0 0; not chased']);
    expect(g.totals.out).toBe(1);
    // two out
    g.opened(gate);
    mobs[0] = ent(1, 'chicken', 3.5, 1.5);
    g.opened(gate);
    mobs[0] = ent(1, 'chicken', 3.5, -2);
    mobs[1] = ent(2, 'sheep', 4.5, -1);
    g.closed(gate, 9);
    waits.shift()!();
    await flush();
    expect(told[1]).toBe('pen: 2 animals (chicken, sheep) got out by the gate at 3 0 0; not chased');
    // pressed against the gate from inside after it shut: in, nothing said
    mobs.splice(0, 2, ent(1, 'chicken', 3.5, 1.5), ent(2, 'sheep', 2.5, 4.5));
    g.opened(gate);
    mobs[0] = ent(1, 'chicken', 3.6, 0.85);
    g.closed(gate, 11);
    waits.shift()!();
    await flush();
    expect(told).toHaveLength(2);
    // all in: nothing; one gone from view: nothing
    mobs.splice(0, 3, ent(2, 'sheep', 2.5, 4.5), ent(4, 'chicken', 4.5, 4.5));
    g.opened(gate);
    mobs.splice(1, 1);
    g.closed(gate, 10);
    waits.shift()!();
    await flush();
    expect(told).toHaveLength(2);
  });

  it('a gate the walk gave up on is said once a minute', () => {
    const w = new PenWorld();
    const gate = w.pen();
    let now = 0;
    const told: string[] = [];
    const g = new PenGateGuard({ entities: () => [], blockAt: (p) => w.blockAt(p), waitTicks: () => Promise.resolve(), tell: (m) => told.push(m), now: () => now });
    g.gaveUp(gate, 'a sheep 1.0 from it');
    now = 30_000;
    g.gaveUp(gate, 'a sheep 1.0 from it');
    now = 61_000;
    g.gaveUp(gate, 'a chicken 0.8 from it');
    expect(told).toEqual(['pen: the gate at 3 0 0 stays shut, a sheep 1.0 from it', 'pen: the gate at 3 0 0 stays shut, a chicken 0.8 from it']);
  });
});

// ---- the navigator's door step ---------------------------------------------------------------------------------------

/** A closed room x -4..4, z -4..5 (3-high walls) with a fence gate in the wall at (0, -60, 5): the pen's gate. */
function room(): GenWorld {
  const gen = flatGen({ x: -16, y: -64, z: -16 }, { x: 32, y: 24, z: 32 });
  const wall = (x1: number, z1: number, x2: number, z2: number) => gen.fill({ x: x1, y: -60, z: z1 }, { x: x2, y: -58, z: z2 }, 'stone');
  wall(-4, -4, 4, -4);
  wall(-4, 5, 4, 5);
  wall(-4, -4, -4, 5);
  wall(4, -4, 4, 5);
  gen.put(0, -60, 5, 'fence_gate', { 'minecraft:cardinal_direction': 'south' });
  gen.put(0, -59, 5, 'air');
  return gen;
}

/** The UseSkill on a GenWorld: toggles at once; every click with the tick, the body's z and the look option. */
function actions(gen: GenWorld, log: { what: string; t: number; z: number; look: boolean }[], loop: InputLoop): NavActions {
  return {
    useBlock: (p, o) => {
      const b = gen.blockAt(p.x, p.y, p.z)!;
      const open = Number(b.states.open_bit ?? 0) === 1 ? 0 : 1;
      log.push({ what: open ? 'open' : 'close', t: Number(loop.state.tick), z: loop.state.pos.z, look: o?.look !== false });
      gen.set(p.x, p.y, p.z, b.name, { ...b.states, open_bit: open });
      return Promise.resolve({ ok: true });
    },
  };
}

async function walk(o: { guard?: GateGuard; goto?: GotoOptions; goal?: Goal; start?: Vec3 } = {}) {
  const gen = room();
  const clicks: { what: string; t: number; z: number; look: boolean }[] = [];
  const h = harness(o.start ?? { x: 0.5, y: -60, z: 0.5 });
  const lines: string[] = [];
  const keep = (m: string): void => void lines.push(m);
  const skills = new BotSkills({ loop: h.loop, world: fakeWorld(gen), actions: actions(gen, clicks, h.loop), logger: { debug: () => undefined, info: keep, warn: keep, error: keep } });
  if (o.guard) skills.nav.gateGuard = o.guard;
  h.conn.tick(3);
  let result: SkillResult | undefined;
  const p = skills.goto(o.goal ?? { type: 'block', p: { x: 0, y: -60, z: 9 } }, { closeDoors: true, ...o.goto }).then((r) => (result = r));
  let t = 0;
  while (skills.nav.busy && t < 2000) {
    h.conn.tick();
    await flush();
    t++;
  }
  skills.cancel();
  await p;
  return { result, clicks, lines, gen, ticks: t };
}

function fakeGuard(crowdedTicks: number) {
  const calls: string[] = [];
  let asked = 0;
  const g: GateGuard = {
    crowd: () => (asked++ < crowdedTicks ? 'a sheep 1.0 from it' : undefined),
    arrive: () => void calls.push('arrive'),
    gaveUp: (_p, who) => void calls.push(`gaveUp ${who}`),
    opened: () => void calls.push('opened'),
    closed: (_p, ticks) => void calls.push(`closed ${ticks}`),
  };
  return { g, calls, asked: () => asked };
}

describe('RF29 the guard closes a gate a walk left open', () => {
  it(`after ${GATE_LEFT_TICKS} ticks open, with the body out of the gateway and within reach: closed with no walk; the escape check follows; out of reach: said once`, async () => {
    const w = new PenWorld();
    const gate = w.pen();
    const mobs = [ent(1, 'chicken', 3.5, 2.5)];
    let me: Vec3 = { x: 3.5, y: 0, z: 0.5 }; // in the gateway
    const closes: Vec3[] = [];
    const told: string[] = [];
    let tick = 0;
    const g = new PenGateGuard({
      entities: () => mobs,
      blockAt: (p) => w.blockAt(p),
      waitTicks: (n) => {
        tick += n;
        return flush();
      },
      me: () => me,
      close: (p) => {
        closes.push(p);
        w.set(3, 0, 0, 'fence_gate', { open_bit: 0 });
        return Promise.resolve({ ok: true });
      },
      tell: (m) => told.push(m),
    });
    // a fight's chase opened it and was cancelled in the gateway; the chicken walks out while the body stands there
    w.set(3, 0, 0, 'fence_gate', { open_bit: 1 });
    g.opened(gate);
    mobs[0] = ent(1, 'chicken', 3.5, -2.5);
    for (let i = 0; i < 40 && closes.length === 0; i++) await flush();
    expect(closes).toEqual([]); // the body in the gateway: no close
    me = { x: 3.5, y: 0, z: 2.5 }; // back in the pen, 2 from the gate
    for (let i = 0; i < 40 && closes.length === 0; i++) await flush();
    expect(closes).toEqual([gate]);
    expect(tick).toBeGreaterThanOrEqual(GATE_LEFT_TICKS);
    for (let i = 0; i < 20 && told.length === 0; i++) await flush();
    expect(told).toEqual(['pen: a chicken got out by the gate at 3 0 0; not chased']);
    expect(g.totals.leftOpen).toBe(1);
    // left open with the body out of reach the whole time: one line, no close
    told.length = 0;
    closes.length = 0;
    me = { x: 3.5, y: 0, z: 30.5 };
    w.set(3, 0, 0, 'fence_gate', { open_bit: 1 });
    g.opened(gate);
    for (let i = 0; i < GATE_LEFT_MAX && told.length === 0; i++) await flush();
    expect(closes).toEqual([]);
    expect(told).toEqual([`pen: the gate at 3 0 0 was left open (out of reach for ${GATE_LEFT_MAX / 20} s)`]);
  });

  it('a gate the walk closes itself is not closed again', async () => {
    const w = new PenWorld();
    const gate = w.pen();
    const closes: Vec3[] = [];
    const g = new PenGateGuard({ entities: () => [], blockAt: (p) => w.blockAt(p), waitTicks: () => flush(), me: () => ({ x: 3.5, y: 0, z: -2.5 }), close: (p) => (closes.push(p), Promise.resolve({ ok: true })) });
    w.set(3, 0, 0, 'fence_gate', { open_bit: 1 });
    g.opened(gate);
    w.set(3, 0, 0, 'fence_gate', { open_bit: 0 });
    g.closed(gate, 14);
    for (let i = 0; i < 60; i++) await flush();
    expect(closes).toEqual([]);
    expect(g.totals.leftOpen).toBe(0);
  });
});

describe('RF29 the navigator at a pen gate', () => {
  it('a crowded gate is waited out at the gate (no click), then opened, walked through and shut; the guard told each step', async () => {
    const f = fakeGuard(30);
    const r = await walk({ guard: f.g });
    expect(r.result).toEqual({ ok: true });
    expect(r.clicks.map((c) => c.what)).toEqual(['open', 'close']);
    expect(f.asked()).toBeGreaterThanOrEqual(31);
    expect(f.calls[0]).toBe('arrive');
    expect(f.calls.filter((c) => c === 'arrive')).toHaveLength(1);
    expect(f.calls.slice(1)).toEqual(['opened', expect.stringMatching(/^closed \d+$/)]);
    expect(r.lines.some((l) => l === 'goto: waiting at the gate (0, -60, 5): a sheep 1.0 from it')).toBe(true);
    expect(r.lines.some((l) => /^goto: the gate \(0, -60, 5\) is clear after 3\d ticks$/.test(l))).toBe(true);
    expect(r.gen.blockAt(0, -60, 5)?.states.open_bit).toBe(0);
  });

  it(`still crowded after ${GATE_WAIT} ticks: the walk ends gate_crowded with what stood there, the gate never opened; with gateForce it opens`, async () => {
    const f = fakeGuard(Infinity);
    const r = await walk({ guard: f.g });
    expect(r.result).toEqual({ ok: false, reason: GATE_CROWDED, note: 'the gate at 0 -60 5 stayed crowded: a sheep 1.0 from it' });
    expect(r.clicks).toEqual([]);
    expect(f.calls).toEqual(['arrive', 'gaveUp a sheep 1.0 from it']);
    expect(f.asked()).toBeGreaterThanOrEqual(GATE_WAIT);
    expect(r.gen.blockAt(0, -60, 5)?.states.open_bit ?? 0).toBe(0);
    const forced = fakeGuard(Infinity);
    const r2 = await walk({ guard: forced.g, goto: { gateForce: true } });
    expect(r2.result).toEqual({ ok: true });
    expect(r2.clicks.map((c) => c.what)).toEqual(['open', 'close']);
    expect(r2.lines.some((l) => l.includes('stayed crowded (a sheep 1.0 from it); opened all the same'))).toBe(true);
  });

  it('an urgent walk (the flee, a shelter run) or a hostile near opens a crowded pen gate at once: no wait, no hand swapped; closed behind, the guard told', async () => {
    for (const how of ['urgent', 'threat'] as const) {
      const f = fakeGuard(Infinity);
      const g: GateGuard = how === 'threat' ? { ...f.g, threat: () => 'a zombie 3.0 off' } : f.g;
      const r = await walk({ guard: g, goto: how === 'urgent' ? { urgent: true } : {} });
      expect(r.result).toEqual({ ok: true });
      expect(r.clicks.map((c) => c.what)).toEqual(['open', 'close']);
      expect(f.calls[0]).toBe('opened'); // no arrive: the hand as it is
      expect(f.calls.slice(1)).toEqual([expect.stringMatching(/^closed \d+$/)]);
      expect(r.lines.some((l) => l === `goto: the gate (0, -60, 5) opened at once (${how === 'urgent' ? 'an urgent walk' : 'a zombie 3.0 off'}), a sheep 1.0 from it`)).toBe(true);
      expect(r.lines.some((l) => l.startsWith('goto: waiting at the gate'))).toBe(false);
      expect(r.gen.blockAt(0, -60, 5)?.states.open_bit).toBe(0);
      // and through in about the time of an uncrowded gate: no 5 s wait
      const clear = await walk({ guard: fakeGuard(0).g });
      expect(r.ticks).toBeLessThan(clear.ticks + 10);
    }
  });

  it(`the gate is shut as soon as the body is ${GATE_THROUGH} past its middle, with the view as it is: fewer ticks open than a stop on the next cell`, async () => {
    const before = await walk(); // no guard: the walk stops on the next cell's centre, then looks and clicks
    const after = await walk({ guard: fakeGuard(0).g });
    expect(before.result).toEqual({ ok: true });
    expect(after.result).toEqual({ ok: true });
    const spell = (c: { what: string; t: number }[]) => c[1]!.t - c[0]!.t;
    const close = after.clicks[1]!;
    expect(close.look).toBe(false);
    expect(close.z - 5.5).toBeGreaterThanOrEqual(GATE_THROUGH);
    expect(close.z - 5.5).toBeLessThan(1.2);
    expect(before.clicks[1]!.look).toBe(true);
    expect(spell(after.clicks)).toBeLessThan(spell(before.clicks));
    console.log(`[rf29] ticks from the open click to the close click: ${spell(before.clicks)} before, ${spell(after.clicks)} with the guard; the close at ${(close.z - 5.5).toFixed(2)} past the middle`);
  });

  it('a walk without closeDoors waits at a pen\'s gate and closes it behind all the same; at another gate it does neither', async () => {
    const f = fakeGuard(20);
    const r = await walk({ guard: { ...f.g, pen: () => true }, goto: { closeDoors: false } });
    expect(r.result).toEqual({ ok: true });
    expect(r.clicks.map((c) => c.what)).toEqual(['open', 'close']);
    expect(f.asked()).toBeGreaterThanOrEqual(21);
    const other = fakeGuard(Infinity);
    const r2 = await walk({ guard: { ...other.g, pen: () => false }, goto: { closeDoors: false } });
    expect(r2.result).toEqual({ ok: true });
    expect(r2.clicks.map((c) => c.what)).toEqual(['open']);
    expect(other.asked()).toBe(0);
  });
});

// ---- leavePen and the chores ------------------------------------------------------------------------------------------

describe('RF29 out of a pen whose gate stays crowded', () => {
  const pen: Pen = { id: '1,0,1', y: 0, min: { x: 1, z: 1 }, max: { x: 5, z: 5 }, cells: 25, fences: 23 };

  it(`steps aside to the far side and tries again ${LEAVE_TRIES} times; the last walk opens the gate all the same`, async () => {
    const w = new PenWorld();
    w.pen();
    const calls: { goal: Goal; opts: GotoOptions | undefined }[] = [];
    const answers: SkillResult[] = [{ ok: false, reason: GATE_CROWDED }, { ok: true }, { ok: false, reason: GATE_CROWDED }, { ok: true }, { ok: true }];
    const d = { world: w, mover: { goto: (goal: Goal, opts?: GotoOptions) => (calls.push({ goal, opts }), Promise.resolve(answers.shift()!)) }, position: () => ({ x: 3.5, y: 0, z: 3.5 }) };
    const r = await leavePen(d, pen, () => false);
    expect(r).toMatchObject({ ok: true, walked: true });
    expect(penAside(pen, { x: 3, y: 0, z: 0 })).toEqual({ x: 3.5, y: 0, z: 5.5 });
    expect(calls.map((c) => [(c.goal as { p: Vec3 }).p, c.opts?.closeDoors ?? false, c.opts?.gateForce ?? false])).toEqual([
      [{ x: 3.5, y: 0, z: -2.5 }, true, false],
      [{ x: 3.5, y: 0, z: 5.5 }, false, false],
      [{ x: 3.5, y: 0, z: -2.5 }, true, false],
      [{ x: 3.5, y: 0, z: 5.5 }, false, false],
      [{ x: 3.5, y: 0, z: -2.5 }, true, true],
    ]);
  });

  it('a walk ended at a crowded gate or with no way skips its target; another failure does not', () => {
    expect(walkSkips({ ok: false, reason: GATE_CROWDED })).toBe(true);
    expect(walkSkips({ ok: false, reason: 'unreachable' })).toBe(true);
    expect(walkSkips({ ok: false, reason: 'timeout' })).toBe(false);
    expect(walkSkips({ ok: true })).toBe(false);
  });
});

// ---- the wording of Realm check 29 --------------------------------------------------------------------------------------

describe('RF29 wording', () => {
  it('`!shear status` and `!eggs status` say the last pass without its doubled head, and the eggs carried once', () => {
    expect(shearStatusLast('shear: no sheep sheared; no shears (carried, in my boxes or at home) and no 2 iron ingots to make some')).toBe('no sheep sheared; no shears (carried, in my boxes or at home) and no 2 iron ingots to make some');
    expect(eggsStatusLast('eggs: 3 eggs picked up in 7 s, 2.4 s an egg; 3 carried')).toBe('3 eggs picked up in 7 s, 2.4 s an egg');
    expect(eggsStatusLast('eggs: 3 eggs picked up in 7 s, 2.4 s an egg; 3 carried; 1 left lying')).toBe('3 eggs picked up in 7 s, 2.4 s an egg; 1 left lying');
  });

  it('the fish status drops the raw fish kept once none is carried', () => {
    const line = 'fish: done: 2 catches in 48 s (1 cod, 1 bone); of them 1 junk; a catch every 24 s; the rod got 2 uses back by Mending; 1 raw fish kept (no fuel carried)';
    expect(fishStatusLast(line, 1)).toBe(line.slice('fish: '.length));
    expect(fishStatusLast(line, 0)).toBe('done: 2 catches in 48 s (1 cod, 1 bone); of them 1 junk; a catch every 24 s; the rod got 2 uses back by Mending; none left raw');
    expect(fishStatusLast('fish: done: 3 catches in 60 s (3 cod); 3 raw fish kept (no furnace or smoker within 32 blocks); I cook them at home', 0)).toBe('done: 3 catches in 60 s (3 cod); none left raw');
  });

  it('a shearing with nothing to do is done, not failed; sheep the server refused are named in the end line', () => {
    const none = { ok: false, sheared: 0, sheep: {}, wool: {}, refused: 0, perSheep: [], reason: 'no_sheep' as const, ms: 5, short: 'no sheep to shear within 16 blocks or in the pen at home (1 lamb, 4 sheared)' };
    expect(shearResult(none, undefined)).toEqual({ state: 'done', why: none.short, got: 0 });
    expect(shearResult({ ...none, reason: 'no_shears', short: 'no shears' }, undefined).state).toBe('failed');
    expect(shearResult(none, 1).state).toBe('failed'); // asked for one (a `!get` step): none came
    const line = shearReply({ ok: true, sheared: 3, sheep: { white: 3 }, wool: { white: 8 }, refused: 2, perSheep: [2900, 2900, 2900], reason: 'done', ms: 19_000, seen: { targets: [], lambs: 1, sheared: 2, other: 0, woolly: {} } });
    expect(line).toMatch(/^shear: 3 sheep sheared \(3 white\), 8 wool picked up \(8 white\) in 19 s, 2\.9 s a sheep; 2 not sheared \(the server refused\); left: 1 lamb, 2 sheared; /);
  });
});

// ---- `!light`: a spot over a floor the walk reaches ---------------------------------------------------------------------

/**
 * A stone tower 9 x 9 with a room at its foot (a doorway on its north side) and a sealed room 15 blocks over that
 * room's floor, the bot 30 blocks off, in a world loaded only 20 to 40 blocks round it: the walk's bound reaches past its edge, so the bounded
 * search is cut (`partial`) and its nearest end is the foot room's floor, 15 under the spot (Realm check 29: the castle's
 * NW tower, 19913 161 -400).
 */
const FEET = -60;

function towerOverRoom(): { gen: GenWorld; spot: Vec3; from: Vec3 } {
  const gen = flatGen({ x: -20, y: -64, z: -40 }, { x: 40, y: 48, z: 64 });
  const x0 = -4;
  const z0 = 0;
  const top = FEET + 15;
  gen.fill({ x: x0, y: FEET, z: z0 }, { x: x0 + 8, y: top + 4, z: z0 + 8 }, 'stone');
  gen.fill({ x: x0 + 1, y: FEET, z: z0 + 1 }, { x: x0 + 7, y: FEET + 2, z: z0 + 7 }, 'air');
  gen.fill({ x: x0 + 4, y: FEET, z: z0 }, { x: x0 + 4, y: FEET + 1, z: z0 }, 'air');
  gen.fill({ x: x0 + 1, y: top, z: z0 + 1 }, { x: x0 + 7, y: top + 2, z: z0 + 7 }, 'air');
  return { gen, spot: { x: x0 + 4, y: top, z: z0 + 4 }, from: { x: x0 + 4.5, y: FEET, z: z0 - 29.5 } };
}

describe('RF29 3: `!light` skips a spot whose nearest plan ends on a floor under it', () => {
  const navOf = (grid: NavGrid): ProbeNav => ({ grid, planOptions: () => ({}) });

  it('the probe says `none` where its cut search ends more than the hand\'s reach under the spot (5e3a4ddf: `partial`, then a walk)', async () => {
    const { gen, spot, from } = towerOverRoom();
    const goal: NavGoal = { type: 'getToBlock', p: spot, reach: TORCH_REACH };
    const bound = spotBound(from, spot);
    // the search as the probe makes it: cut at the loaded world's edge, its nearest end the foot room's floor
    const raw = await probePath(navOf(new NavGrid(gen)), goal, from, { nodes: LIGHT_PROBE_NODES, ms: LIGHT_PROBE_MS, body: true, maxWay: bound, noHurtFalls: true });
    expect(raw?.status).not.toBe('found');
    expect(raw!.unknown || raw!.limited).toBe(true);
    expect(raw!.path.at(-1)!.y).toBeLessThan(spot.y - SPOT_UNDER);
    const t0 = performance.now();
    expect(await lightProbe(navOf(new NavGrid(gen)))(goal, from, bound)).toEqual({ status: 'none' });
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it('a torch\'s walk ends `unreachable` at its first plan when that plan ends more than SPOT_UNDER under the spot; it walks nothing', async () => {
    const { gen, spot, from } = towerOverRoom();
    const h = harness(from);
    const skills = new BotSkills({ loop: h.loop, world: fakeWorld(gen) });
    h.conn.tick(3);
    let result: SkillResult | undefined;
    const o = spotWalk(from, spot, { status: 'partial' });
    expect(o.partialUnder).toBe(SPOT_UNDER);
    void skills.goto({ type: 'getToBlock', p: spot, reach: TORCH_REACH }, o).then((r) => {
      result = r;
    });
    let t = 0;
    for (; result === undefined && t < 2000; t++) {
      h.conn.tick();
      await flush();
    }
    skills.cancel();
    expect(result).toMatchObject({ ok: false, reason: 'unreachable' });
    expect((result as { note?: string }).note).toMatch(/^the nearest a plan gets is 15 blocks under the goal/);
    expect(skills.status().lastGoto!.distance).toBeLessThan(1);
    expect(t).toBeLessThan(60);
    // the same walk without it (5e3a4ddf): it walks to the tower's foot, 15 under the spot, as on the Realm
    const { gen: gen2 } = towerOverRoom();
    const h2 = harness(from);
    const s2 = new BotSkills({ loop: h2.loop, world: fakeWorld(gen2) });
    h2.conn.tick(3);
    const loose: GotoOptions = { ...o };
    delete loose.partialUnder;
    let r2: SkillResult | undefined;
    void s2.goto({ type: 'getToBlock', p: spot, reach: TORCH_REACH }, loose).then((r) => {
      r2 = r;
    });
    for (let i = 0; r2 === undefined && i < 1500; i++) {
      h2.conn.tick();
      await flush();
    }
    s2.cancel();
    expect(r2?.ok).not.toBe(true);
    expect(s2.status().lastGoto!.distance).toBeGreaterThan(15);
    expect(h2.loop.state.pos.y).toBeLessThan(spot.y - SPOT_UNDER);
  });
});
