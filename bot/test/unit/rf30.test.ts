// Track RF30 (docs/food.md "The pen gate", docs/dev/food.md "Pens"), on fakes: a penned animal never leaves its pen and
// is never killed by a job that did not ask for that pen's animals. The walk out of a pen past an animal resting at its
// gate (skills/food/cross.ts: no walk up to the crowded gate, the lure, the step over the fence, the step aside to a
// place the probe reaches, the forced open only with a need); the kill's pen rule (`!kill`, `!get`); the hunt picks a
// kill's drops up before any new kill; the end lines of a job kept out by a crowded gate; the guard's sooner close of a
// gate a walk left open; the hotbar put back after a job's pull; the Realm check 30 wording.
import { describe, expect, it } from 'vitest';
import { AT_START_TICKS, enterPen, gateCrowd, leavePen, LURE_FROM_GATE, lureFood, sideCells, STEP_CLEAR, stepBlock, stepOver, stepSpots, type PenCrossDeps } from '../../src/skills/food/cross.ts';
import { crowdedGate, GATE_LEFT_CLEAR, GATE_LEFT_TICKS, GateMisses, PenGateGuard } from '../../src/skills/food/gate.ts';
import { GATE_CROWDED, PenDetector, type Pen } from '../../src/skills/food/pen.ts';
import { killPenRule, penAround } from '../../src/chat/commands-food.ts';
import { killPenWords } from '../../src/chat/commands-pve.ts';
import { Hunter } from '../../src/skills/food/hunter.ts';
import { eggsReply, eggsResult } from '../../src/tasks/process/eggs.ts';
import { milkReply, type MilkReport } from '../../src/tasks/process/milk.ts';
import { shearReply, shearResult, type ShearReport } from '../../src/tasks/process/shear.ts';
import { breedReply } from '../../src/chat/commands-food.ts';
import { GotoProcess } from '../../src/tasks/process/goto.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { HotbarPuller } from '../../src/skills/container/hotbar-moves.ts';
import { PullUndo } from '../../src/skills/food/breed.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import type { FightResult } from '../../src/skills/combat/combat.ts';
import type { Goal } from '../../src/skills/nav/goals.ts';
import type { GotoOptions, SkillResult } from '../../src/skills/types.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const item = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });

function ent(rid: number, type: string, x: number, z: number, y = 0, extra: Partial<EntityInfo> = {}): EntityInfo {
  return { runtimeId: BigInt(rid), uniqueId: BigInt(rid), type: `minecraft:${type}`, pos: { x, y, z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0, ...extra };
}

/** A flat world (floor y -1) with a 7 x 7 oak fence pen at x 0..6, z 0..6 and its gate at 3 0 0 (north side). */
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

const PEN: Pen = { id: '1,0,1', y: 0, min: { x: 1, z: 1 }, max: { x: 5, z: 5 }, cells: 25, fences: 23 };
/** the resting chicken: in the gate's cell, pressed against the shut gate from inside (RC30: 0.3 from its middle) */
const resting = (): EntityInfo => ent(9, 'chicken', 3.5, 0.8);

/** leavePen / enterPen on fakes: the walks it asks for, the hand, the loop's ticks, the lines; the walk answers in order */
function crossRig(o: { me: Vec3; mobs: EntityInfo[]; slots?: (ItemStack | null)[]; answers?: ((goal: Goal, opts?: GotoOptions) => SkillResult)[]; probe?: (g: Goal) => boolean; need?: string; step?: boolean }) {
  const w = new PenWorld();
  w.pen();
  let me = { ...o.me };
  const walks: { goal: Goal; opts: GotoOptions | undefined }[] = [];
  const told: string[] = [];
  const held: string[] = [];
  const placed: Vec3[] = [];
  const dug: Vec3[] = [];
  let tick = 0;
  let cmd: { forward?: number; jump?: boolean } = {};
  const slots = o.slots ?? Array.from({ length: 36 }, () => null);
  /** the jump over the fence: the body moves 0.25 a tick away from the block, over the fence, and lands past it */
  const hop = { axis: 'x' as 'x' | 'z', sign: 0, fence: 0 };
  const loop = {
    get state() {
      return { pos: me, onGround: true };
    },
    setCommand: (c: { forward?: number; jump?: boolean; yaw?: number }) => {
      cmd = c;
    },
    release: () => {
      cmd = {};
    },
    waitTicks: (n: number) => {
      tick += n;
      if (cmd.forward && hop.sign !== 0) {
        const v = me[hop.axis] + hop.sign * 0.25 * n;
        const past = (v - (hop.fence + 0.5)) * hop.sign > 0.6;
        me = { ...me, [hop.axis]: v, y: past ? 0 : me.y };
      }
      return flush();
    },
  };
  const d: PenCrossDeps = {
    world: w,
    mover: {
      goto: (goal, opts) => {
        walks.push({ goal, opts });
        const a = o.answers?.shift();
        const r = a ? a(goal, opts) : { ok: true as const };
        if (r.ok && goal.type === 'block') me = { x: goal.p.x + 0.5, y: goal.p.y, z: goal.p.z + 0.5 };
        if (r.ok && goal.type === 'near') me = { x: goal.p.x, y: goal.p.y, z: goal.p.z };
        return Promise.resolve(r);
      },
    },
    position: () => me,
    entities: () => o.mobs,
    hold: (it) => {
      held.push(it);
      // the chicken follows the seeds away from the gate
      for (let i = 0; i < o.mobs.length; i++) if (o.mobs[i]!.type === 'minecraft:chicken') o.mobs[i] = ent(Number(o.mobs[i]!.runtimeId), 'chicken', 3.5, 4.5);
      return Promise.resolve(true);
    },
    stow: () => void held.push('(away)'),
    ...(o.probe ? { probe: (g: Goal) => Promise.resolve(o.probe!(g)) } : {}),
    need: () => o.need,
    tell: (l) => told.push(l),
  };
  if (o.step !== false) {
    d.step = {
      place: (p) => {
        placed.push(p);
        w.set(p.x, p.y, p.z, 'dirt');
        // the pillar: the body stands on the block; the fence next to it is the one jumped
        me = { ...me, y: p.y + 1 };
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          if (w.blockAt({ x: p.x + dx, y: p.y, z: p.z + dz })?.name !== 'oak_fence') continue;
          hop.axis = dx !== 0 ? 'x' : 'z';
          hop.sign = dx !== 0 ? dx : dz;
          hop.fence = dx !== 0 ? p.x + dx : p.z + dz;
          break;
        }
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        dug.push(p);
        w.set(p.x, p.y, p.z, 'air');
        return Promise.resolve({ ok: true });
      },
      loop,
      inventory: { slots },
    };
  }
  return { w, d, walks, told, held, placed, dug, me: () => me, ticks: () => tick };
}

describe('RF30 the step over the fence and the lure: what they use', () => {
  it('the step takes dirt-like blocks, stone ones only with a pickaxe carried (dug by hand they stand for seconds)', () => {
    const s = (names: [string, number][]): (ItemStack | null)[] => names.map(([n, c]) => item(n, c));
    expect(stepBlock(s([['cobblestone', 32]]))).toBeUndefined();
    expect(stepBlock(s([['cobblestone', 32], ['stone_pickaxe', 1]]))).toBe('cobblestone');
    expect(stepBlock(s([['cobblestone', 32], ['dirt', 3], ['iron_pickaxe', 1]]))).toBe('dirt');
    expect(stepBlock(s([['oak_planks', 64]]))).toBeUndefined();
  });

  it('the lure is a food every kind at the gate follows, carried', () => {
    const slots = [item('wheat_seeds', 4), item('wheat', 2)];
    expect(lureFood(slots, ['chicken'])).toBe('wheat_seeds');
    expect(lureFood(slots, ['sheep'])).toBe('wheat');
    expect(lureFood(slots, ['chicken', 'sheep'])).toBeUndefined();
    expect(lureFood([item('carrot', 1)], ['chicken'])).toBeUndefined();
  });

  it(`a place to step over the fence: not by the gate, no animal of the pen within ${STEP_CLEAR} of the block`, () => {
    const w = new PenWorld();
    w.pen();
    const all = stepSpots(w, PEN, [], { x: 3.5, y: 0, z: 3.5 }, 'out');
    expect(all.length).toBeGreaterThan(8);
    expect(all.every((s) => Math.hypot(s.fence.x - 3, s.fence.z) >= 2)).toBe(true); // the gate's neighbours are not used
    expect(all.some((s) => s.fence.x === 3 && s.fence.z === 0)).toBe(false);
    const near = stepSpots(w, PEN, [{ x: 1.5, y: 0, z: 2.5 }], { x: 3.5, y: 0, z: 3.5 }, 'out');
    expect(near.some((s) => s.inside.x === 1 && s.inside.z === 2)).toBe(false);
    expect(near.length).toBeLessThan(all.length);
    // the crowd at the gate: counted from the pen's animals within 2 of the gate's middle
    expect(gateCrowd([resting(), ent(2, 'sheep', 3.5, 4.5)], PEN, { x: 3, y: 0, z: 0 })).toEqual({ kinds: ['chicken'], n: 1 });
  });
});

describe('RF30 out of a pen with a chicken resting at its gate', () => {
  it(`does not walk up to the crowded gate: waits ${AT_START_TICKS} ticks where it stands, lures the chicken off with seeds, then goes out by the gate`, async () => {
    const r = crossRig({ me: { x: 3.5, y: 0, z: 3.5 }, mobs: [resting(), ent(2, 'sheep', 2.5, 5.5)], slots: [item('wheat_seeds', 3)] });
    const out = await leavePen(r.d, PEN, () => false);
    expect(out).toMatchObject({ ok: true, walked: true, how: 'the lure (wheat_seeds)' });
    expect(r.held).toEqual(['wheat_seeds', '(away)']);
    // the first walk is the lure's, to a cell at least LURE_FROM_GATE from the gate; then the walk out (no force)
    const first = r.walks[0]!.goal as { p: Vec3 };
    expect(Math.hypot(first.p.x - 3, first.p.z)).toBeGreaterThanOrEqual(LURE_FROM_GATE);
    expect(r.walks.map((x) => x.opts?.gateForce ?? false)).toEqual([false, false]);
    expect(r.walks[1]!.opts?.closeDoors).toBe(true);
    expect(r.ticks()).toBeGreaterThanOrEqual(AT_START_TICKS);
    expect(r.told).toEqual([]);
  });

  it('with no food the chicken follows: steps over the fence away from the gate, the block dug again at once; the gate never opens', async () => {
    const r = crossRig({ me: { x: 3.5, y: 0, z: 3.5 }, mobs: [resting(), ent(2, 'sheep', 5.5, 5.5)], slots: [item('dirt', 4)] });
    const out = await leavePen(r.d, PEN, () => false);
    expect(out.ok).toBe(true);
    expect(out.how).toMatch(/^over the fence at /);
    expect(r.placed).toHaveLength(1);
    expect(r.dug).toEqual(r.placed);
    expect(r.walks.every((x) => !x.opts?.closeDoors)).toBe(true); // no walk through the gate
    expect(r.walks.every((x) => !x.opts?.gateForce)).toBe(true);
  });

  it('with neither food nor a block: steps aside to a place the probe reaches (not a shelter cell it does not), and with the chicken still there stays in, saying so; with a need it opens the gate', async () => {
    const asked: Vec3[] = [];
    // the probe: the far row is a closed shelter (RC30: the step aside aimed into it and spent 12 s a try)
    const probe = (g: Goal): boolean => {
      const p = (g as { p: Vec3 }).p;
      asked.push(p);
      return p.z < 5;
    };
    const r = crossRig({ me: { x: 3.5, y: 0, z: 3.5 }, mobs: [resting()], slots: [], probe, step: true });
    const out = await leavePen(r.d, PEN, () => false);
    expect(out.ok).toBe(false);
    const aside = r.walks.find((x) => x.goal.type === 'block')!.goal as { p: Vec3 };
    expect(aside.p.z).toBeLessThan(5);
    expect(Math.hypot(aside.p.x - 3, aside.p.z)).toBeGreaterThanOrEqual(3);
    expect(r.walks.find((x) => x.goal.type === 'block')!.opts?.maxWay).toBeDefined();
    expect(r.walks.some((x) => x.opts?.gateForce)).toBe(false);
    expect(r.told).toHaveLength(1);
    expect(r.told[0]).toMatch(/^pen: I stay in the pen at \d+ 0 \d+: a chicken 0\.3 from it at its gate; no wheat_seeds to lure chicken; no dirt/);

    const n = crossRig({ me: { x: 3.5, y: 0, z: 3.5 }, mobs: [resting()], slots: [], need: 'hungry with no food carried, food 4', step: true, answers: [] });
    const out2 = await leavePen(n.d, PEN, () => false);
    expect(out2).toMatchObject({ ok: true, how: 'forced (hungry with no food carried, food 4)' });
    expect(n.walks.at(-1)!.opts?.gateForce).toBe(true);
    expect(n.told).toEqual(['pen: I opened the gate at 3 0 0 with a chicken 0.3 from it (hungry with no food carried, food 4)']);
  });

  it('a step over the fence jumps from the block and digs it from the far side; a jump that does not clear it digs it from where it started', async () => {
    const r = crossRig({ me: { x: 1.5, y: 0, z: 2.5 }, mobs: [], slots: [item('dirt', 1)] });
    const s = stepSpots(r.w, PEN, [], r.me(), 'out')[0]!;
    const out = await stepOver({ world: r.w, mover: r.d.mover, ...r.d.step! }, s, 'out', () => false);
    expect(out.ok).toBe(true);
    expect(r.dug).toEqual([s.inside]);
    expect(r.w.blockAt(s.inside)?.name).toBe('air');
  });

  it('into a pen past a crowded gate from outside: the lure from outside, then in by the gate', async () => {
    const r = crossRig({ me: { x: 3.5, y: 0, z: -2.5 }, mobs: [resting()], slots: [item('wheat_seeds', 2)] });
    const crowded: SkillResult = { ok: false, reason: GATE_CROWDED, note: 'the gate at 3 0 0 stayed crowded: a chicken 0.3 from it' };
    const out = await enterPen(r.d, PEN, crowded, () => false);
    expect(out).toMatchObject({ ok: true, how: 'the lure (wheat_seeds)' });
    expect(r.walks.at(-1)).toMatchObject({ goal: { type: 'block', p: { x: 3, y: 0, z: 1 } }, opts: { closeDoors: true } });
    // the lure's place: outside the pen, LURE_FROM_GATE or more from the gate
    const lure = r.walks[0]!.goal as { p: Vec3 };
    expect(lure.p.x < 0 || lure.p.x > 6 || lure.p.z < 0 || lure.p.z > 6).toBe(true);
    expect(sideCells(r.w, PEN, 'out', r.me(), LURE_FROM_GATE).every((c) => Math.hypot(c.x - 3, c.z) >= LURE_FROM_GATE)).toBe(true);
  });
});

describe('RF30 the kill leaves the pens alone', () => {
  const w = new PenWorld();
  w.pen();
  const pens = new PenDetector({ blockAt: (p) => w.blockAt(p) });
  const penOf = (f: Vec3): Pen | undefined => penAround(pens, f);

  it('an animal in a pen (or pressed against its fence or gate) is not killed without `pen`; with it, only while its pen keeps 2 adults of the kind', () => {
    const sheep = [ent(1, 'sheep', 2.5, 2.5), ent(2, 'sheep', 4.5, 4.5), ent(3, 'sheep', 3.5, 0.8)];
    const all = [...sheep, ent(4, 'sheep', 20.5, 20.5), ent(5, 'zombie', 2.5, 3.5)];
    const baby = (): boolean => false;
    expect(penOf({ x: 3.5, y: 0, z: 0.8 })?.id).toBe('1,0,1'); // in the gate's cell, inside its line
    expect(killPenRule(sheep[0]!, false, penOf, all, baby)).toBe('penned');
    expect(killPenRule(sheep[2]!, false, penOf, all, baby)).toBe('penned');
    expect(killPenRule(all[3]!, false, penOf, all, baby)).toBeUndefined(); // a wild sheep
    expect(killPenRule(all[4]!, false, penOf, all, baby)).toBeUndefined(); // a zombie in a pen is no pen animal
    expect(killPenRule(sheep[0]!, true, penOf, all, baby)).toBeUndefined(); // 3 adults: one may go
    expect(killPenRule(sheep[0]!, true, penOf, all.slice(1), baby)).toBe('keep'); // 2 left
  });

  it('`!kill` says why it killed none: the animals near are in pens', () => {
    expect(killPenWords('sheep', { penned: 4, keep: 0 })).toBe('the 4 sheep near are in pens (!kill sheep <n> pen takes from a pen down to 2)');
    expect(killPenWords('cow', { penned: 0, keep: 1 })).toBe('the cow near is in pens kept at 2 adults a pen');
    expect(killPenWords('cow', undefined)).toBeUndefined();
  });

  it('a hunt picks a kill\'s drops up before any new kill: with the drops behind a crowded gate it ends after one kill, saying where they lie', async () => {
    const entities = new Map<bigint, EntityInfo>();
    for (const [i, x] of [[1, 2.5], [2, 3.5], [3, 4.5], [4, 5.5]] as const) entities.set(BigInt(i), ent(i, 'sheep', x, 1.5));
    const pos = { x: 3.5, y: 0, z: -1.5 }; // outside the north fence, by the crowd
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    let kills = 0;
    const hunter = new Hunter({
      entities: () => entities,
      position: () => pos,
      isBaby: () => false,
      inventory: { slots },
      penOf: (e) => penOf({ x: e.pos.x, y: e.pos.y, z: e.pos.z }),
      penAt: (f) => penOf(f),
      mover: {
        // into the pen: the gate stays crowded
        goto: () => Promise.resolve({ ok: false, reason: GATE_CROWDED, note: 'the gate at 3 0 0 stayed crowded: a sheep 1.0 from it' }),
        // the drops lie behind the crowd: the collect walk does not reach them
        collect: () => Promise.resolve({ ok: false }),
      },
      combat: {
        fight: (rid) => {
          const e = entities.get(rid)!;
          entities.delete(rid);
          kills++;
          entities.set(100n + rid, ent(100 + Number(rid), 'item', e.pos.x, e.pos.z + 0.5, 0, { item: item('mutton', 2) }));
          return Promise.resolve({ ok: true, reason: 'killed', runtimeId: rid, type: 'minecraft:sheep', ticks: 20, attacks: 2, landed: 2, damageTaken: 0, weapon: 'iron_sword' } as FightResult);
        },
      },
    });
    const r = await hunter.hunt({ want: 1, center: pos, radius: 48, leave: () => 0, penAllowed: () => true }, () => false);
    expect(kills).toBe(1);
    expect(r).toMatchObject({ ok: false, reason: 'drops_left', killed: 1, gained: 0 });
    expect(r.left).toMatch(/^the drops of the sheep \(2 food\) lie at \d+ 0 \d+, in the pen behind its crowded gate: no other animal killed for them$/);
  });

  it('a penned animal out of reach over the fence: in past the gate once and fought again, one kill as asked', async () => {
    const entities = new Map<bigint, EntityInfo>([[1n, ent(1, 'sheep', 3.5, 1.5)], [2n, ent(2, 'sheep', 4.5, 2.5)], [3n, ent(3, 'sheep', 2.5, 3.5)]]);
    const pos = { x: 3.5, y: 0, z: -1.5 };
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    let inside = false;
    const fights: bigint[] = [];
    const entered: string[] = [];
    const hunter = new Hunter({
      entities: () => entities,
      position: () => (inside ? { x: 3.5, y: 0, z: 2.5 } : pos),
      isBaby: () => false,
      inventory: { slots },
      penOf: (e) => penOf({ x: e.pos.x, y: e.pos.y, z: e.pos.z }),
      penAt: (f) => penOf(f),
      enterPen: (pen) => {
        entered.push(pen.id);
        inside = true;
        return Promise.resolve({ ok: true });
      },
      mover: {
        goto: () => Promise.resolve({ ok: true }),
        collect: () => {
          for (const [k, e] of entities) {
            if (!e.item) continue;
            entities.delete(k);
            slots[0] = item('mutton', e.item.count);
          }
          return Promise.resolve({ ok: true });
        },
      },
      combat: {
        fight: (rid) => {
          fights.push(rid);
          const base = { runtimeId: rid, type: 'minecraft:sheep', ticks: 20, attacks: 1, landed: 1, damageTaken: 0, weapon: 'iron_sword' };
          // over the fence: out of reach until the bot is in the pen
          if (!inside) return Promise.resolve({ ...base, ok: false, reason: 'unreachable' } as FightResult);
          const e = entities.get(rid)!;
          entities.delete(rid);
          entities.set(100n + rid, ent(100 + Number(rid), 'item', e.pos.x, e.pos.z, 0, { item: item('mutton', 1) }));
          return Promise.resolve({ ...base, ok: true, reason: 'killed' } as FightResult);
        },
      },
    });
    const r = await hunter.hunt({ want: 1, center: pos, radius: 48, leave: () => 0, penAllowed: () => true }, () => false);
    expect(entered).toEqual(['1,0,1']);
    expect(fights).toHaveLength(2);
    expect(fights[0]).toBe(fights[1]); // the same sheep again, not skipped for 30 s
    expect(r).toMatchObject({ ok: true, killed: 1, gained: 1 });
  });
});

describe('RF30 the end lines of a job the crowded gate kept out', () => {
  const crowded: SkillResult = { ok: false, reason: GATE_CROWDED, note: 'the gate at 20264 95 -462 stayed crowded: a chicken 0.3 from it' };

  it('the gate is read from the walk\'s note; the misses are counted once a target and said by kind', () => {
    expect(crowdedGate(crowded)).toEqual({ x: 20264, y: 95, z: -462 });
    expect(crowdedGate({ ok: false, reason: 'unreachable' })).toBeUndefined();
    const m = new GateMisses();
    expect(m.add({ ok: false, reason: 'unreachable' }, 'sheep', 1n)).toBe(false);
    m.add(crowded, 'sheep', 1n);
    m.add(crowded, 'sheep', 1n);
    m.add(crowded, 'sheep', 2n);
    m.add(crowded, 'cow', 3n);
    expect(m.line()).toBe('2 sheep and 1 cow behind the crowded gate at 20264 95 -462');
  });

  it('shear: the sheep behind the gate said, the run done; `left:` counts only the sheep sheared before', () => {
    const r: ShearReport = { ok: false, sheared: 0, sheep: {}, wool: {}, refused: 0, perSheep: [], reason: 'no_sheep', ms: 5000, behind: '4 sheep behind the crowded gate at 1 2 3' };
    expect(shearReply(r)).toBe('shear: no sheep sheared; 4 sheep behind the crowded gate at 1 2 3');
    expect(shearResult(r, undefined)).toMatchObject({ state: 'done' });
    const five: ShearReport = { ok: true, sheared: 5, sheep: { white: 5 }, wool: { white: 9 }, refused: 0, perSheep: [1000, 1000, 1000, 1000, 1000], reason: 'done', ms: 31_000, seen: { targets: [], lambs: 0, sheared: 4, other: 0 } as unknown as ShearReport['seen'] };
    expect(shearReply(five)).not.toMatch(/left: 4 sheared/);
    const before: ShearReport = { ...five, seen: { targets: [], lambs: 0, sheared: 7, other: 0 } as unknown as ShearReport['seen'] };
    expect(shearReply(before)).toMatch(/left: 2 sheared before/);
    const wool: ShearReport = { ...five, sheared: 1, sheep: { white: 1 }, wool: {}, woolLeft: { n: 2, at: { x: 1, y: 2, z: 3 } } };
    expect(shearReply(wool)).toMatch(/2 wool left in the pen at 1 2 3 \(its gate crowded\)/);
    expect(shearResult(wool, undefined)).toMatchObject({ state: 'done' });
  });

  it('milk, breed and eggs: the cause is the crowded gate, not "no cow near" or "no two sheep ready"', () => {
    const m: MilkReport = { ok: true, keep: 2, before: 0, after: 1, empty: 1, fromBoxes: 0, fromHome: 0, crafted: 0, milked: 1, kinds: { cow: 1 }, reason: 'short', behind: '1 cow behind the crowded gate at 1 2 3' };
    expect(milkReply(m)).toBe('milk: 1 milk bucket carried (1 from a cow); the other 1 not milked: 1 cow behind the crowded gate at 1 2 3; 1 empty bucket left');
    expect(milkReply(m)).not.toMatch(/short of/);
    expect(breedReply({ ok: false, reason: 'behind', kind: 'sheep', fed: 0, pairs: 0, babies: 0, refused: 0, ms: 9000, behind: '2 sheep behind the crowded gate at 1 2 3' }, 1)).toBe('breed: none fed this time: 2 sheep behind the crowded gate at 1 2 3 (kept shut for the animals in it)');
    const e = { ok: false, reason: 'done' as const, picked: {}, seen: 2, left: 2, pens: 1, ms: 9000, behind: '2 eggs behind the crowded gate at 1 2 3' };
    expect(eggsReply(e, 0)).toBe('eggs: none picked up of 2 seen; 2 eggs behind the crowded gate at 1 2 3 (out of reach over the fence)');
    expect(eggsResult(e)).toMatchObject({ state: 'done' });
  });
});

describe('RF30 the guard closes a gate a walk left open sooner', () => {
  it(`once open ${GATE_LEFT_TICKS} ticks with the body clear of the gateway ${GATE_LEFT_CLEAR} ticks (RC30: a collect walk ended past the gate and a chicken walked out in its 42 ticks open)`, async () => {
    const w = new PenWorld();
    const gate = w.pen();
    let tick = 0;
    const closes: number[] = [];
    const g = new PenGateGuard({
      entities: () => [ent(1, 'chicken', 3.5, 2.5)],
      blockAt: (p) => w.blockAt(p),
      waitTicks: (n) => {
        tick += n;
        return flush();
      },
      me: () => ({ x: 3.5, y: 0, z: -1.5 }), // just past the gate, outside
      close: () => {
        closes.push(tick);
        w.set(3, 0, 0, 'fence_gate', { open_bit: 0 });
        return Promise.resolve({ ok: true });
      },
    });
    w.set(3, 0, 0, 'fence_gate', { open_bit: 1 });
    g.opened(gate);
    for (let i = 0; i < 60 && closes.length === 0; i++) await flush();
    expect(closes).toHaveLength(1);
    expect(closes[0]).toBeLessThanOrEqual(GATE_LEFT_TICKS + 2);
    expect(closes[0]).toBeLessThan(40);
  });
});

describe('RF30 the hotbar put back after a job pulled an item into it', () => {
  it('the parked item returns to its hotbar slot, the pulled one to the main inventory (RC30: wheat took slot 0 from the cobblestone)', async () => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const tools = ['cobblestone', 'iron_pickaxe', 'iron_axe', 'iron_shovel', 'iron_sword', 'shears', 'bow', 'fishing_rod', 'flint_and_steel'];
    for (let i = 0; i < 9; i++) slots[i] = item(tools[i]!, 1);
    slots[10] = item('wheat', 6);
    const moves: [number, number][] = [];
    const containers = {
      open: undefined as { id: number; type: string } | undefined,
      move: (src: { slot: number }, dst: { slot: number }) => {
        moves.push([src.slot, dst.slot]);
        slots[dst.slot] = slots[src.slot]!;
        slots[src.slot] = null;
        return Promise.resolve({ ok: true });
      },
      onOpen: (fn: (c: { id: number; type: string }) => void) => {
        setImmediate(() => fn({ id: 1, type: 'inventory' }));
        return () => undefined;
      },
      onClose: (fn: (id: number, byServer: boolean) => void) => {
        setImmediate(() => fn(1, false));
        return () => undefined;
      },
      close: () => undefined,
    };
    const inv = { slots, selected: 3 };
    const puller = new HotbarPuller({ containers: () => containers, hotbar: () => ({ select: (i: number) => ((inv.selected = i), true) }), inventory: () => inv, toolOk: () => () => true, queue: () => undefined, runtimeId: () => 1n, waitTicks: () => flush() });
    const undo = new PullUndo();
    const r = await puller.pull('breed sheep', (it) => (it.name === 'wheat' ? 10 : 0), { select: true });
    undo.note(r, slots);
    expect(slots[0]?.name).toBe('wheat'); // cobblestone parked (the least useful, no durability)
    slots[0] = item('wheat', 4); // 2 fed
    await undo.undo(puller);
    expect(slots[0]?.name).toBe('cobblestone');
    expect(slots.slice(9).some((s) => s?.name === 'wheat' && s.count === 4)).toBe(true);
  });
});

describe('RF30 a walk crosses a crowded pen gate another way', () => {
  it('`!goto` and the walk home: a walk that ends gate_crowded crosses once (the lure, the step) and walks on; a second crowded end ends it', async () => {
    const answers: SkillResult[] = [{ ok: false, reason: GATE_CROWDED, note: 'the gate at 3 0 0 stayed crowded: a chicken 0.8 from it' }, { ok: true }];
    const crossed: SkillResult[] = [];
    const mover = { goto: () => Promise.resolve(answers.shift() ?? { ok: false as const, reason: GATE_CROWDED }), cancel: () => undefined, nav: { busy: false } };
    const pm = new ProcessManager();
    const p = new GotoProcess({ goal: { type: 'block', p: { x: 3, y: 0, z: 8 } }, mover: mover, position: () => ({ x: 3.5, y: 0, z: 3.5 }), cross: (r) => (crossed.push(r), Promise.resolve(true)) });
    pm.add(p);
    expect(await p.result).toEqual({ ok: true });
    expect(crossed).toHaveLength(1);
    const q = new GotoProcess({ goal: { type: 'block', p: { x: 3, y: 0, z: 8 } }, mover: mover, position: () => ({ x: 3.5, y: 0, z: 3.5 }), cross: () => Promise.resolve(true) });
    pm.add(q);
    expect(await q.result).toMatchObject({ ok: false, reason: GATE_CROWDED });
  });
});
