// Track RF31 (docs/food.md "The pen gate", docs/dev/food.md "Pens"), on fakes: the faults of Realm check 31 in the pen
// jobs. The step over the fence under a roof's eave (head room for the whole jump; the next place after a failed one),
// the lure held within the animals' follow range and every lure not tried said in the log, the step block's drop
// picked up on that side later, the shear line with no false "no sheep" clause, the breed run the crowded gate kept out
// done (not failed), the hotbar pull that the survival keeper raced (slot 8 held a milk bucket), the breed never going
// on without the food in the hand, the put back after a milking and after the lure, a wild sheep never counted "behind
// the crowded gate", a pen not got into skipped after, the walk to the orbs not into a pen behind its crowded gate,
// and no walk to stand clear of a pair fed over the fence.
import { describe, expect, it } from 'vitest';
import { enterPen, leavePen, LURE_FROM_GATE, LURE_REACH, STEP_HEAD, STEP_TRIES, stepLitter, stepOver, stepSpots, type PenCrossDeps } from '../../src/skills/food/cross.ts';
import { PenGateGuard } from '../../src/skills/food/gate.ts';
import { GATE_CROWDED, GatePast, type GatePastDeps, type Pen } from '../../src/skills/food/pen.ts';
import { HotbarPuller } from '../../src/skills/container/hotbar-moves.ts';
import { Breeder, PullUndo, type BreederDeps } from '../../src/skills/food/breed.ts';
import { breedReply } from '../../src/chat/commands-food.ts';
import { breedOutcome } from '../../src/tasks/process/food.ts';
import { ShearJob, shearReply, shearResult, type ShearDeps } from '../../src/tasks/process/shear.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import type { Logger } from '../../src/log.ts';
import type { Goal } from '../../src/skills/nav/goals.ts';
import type { GotoOptions, SkillResult } from '../../src/skills/types.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
const item = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });

function ent(rid: number, type: string, x: number, z: number, y = 0, extra: Partial<EntityInfo> = {}): EntityInfo {
  return { runtimeId: BigInt(rid), uniqueId: BigInt(rid), type: `minecraft:${type}`, pos: { x, y, z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0, ...extra };
}

function logger(lines: string[]): Logger {
  const push = (m: string): void => void lines.push(m);
  const l: unknown = { info: push, warn: push, debug: () => undefined, error: push };
  return l as Logger;
}

/** A flat world (floor y -1) with a 7 x 7 oak fence pen at x 0..6, z 0..6 and its gate at 3 0 0 (north side). */
class World {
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
const resting = (): EntityInfo => ent(9, 'chicken', 3.5, 0.8);
const crowded: SkillResult = { ok: false, reason: GATE_CROWDED, note: 'the gate at 3 0 0 stayed crowded: a chicken 0.3 from it' };

/** leavePen / enterPen on fakes (as rf30's rig), with the place refused at the first `failPlaces`, a log and a pickup. */
function rig(o: { me: Vec3; mobs: EntityInfo[]; slots?: (ItemStack | null)[]; failPlaces?: number; follows?: (at: Vec3) => boolean; pickup?: boolean; world?: World }) {
  const w = o.world ?? new World();
  if (!o.world) w.pen();
  let me = { ...o.me };
  const walks: { goal: Goal; opts: GotoOptions | undefined }[] = [];
  const told: string[] = [];
  const lines: string[] = [];
  const placed: Vec3[] = [];
  const dug: Vec3[] = [];
  const picked: { at: Vec3; item: string }[] = [];
  let fails = o.failPlaces ?? 0;
  let cmd: { forward?: number } = {};
  const slots = o.slots ?? Array.from({ length: 36 }, () => null);
  // the jump: along every fence beside the block (a block in a corner has two; the step picks one of them)
  let hops: { axis: 'x' | 'z'; sign: number; fence: number }[] = [];
  const loop = {
    get state() {
      return { pos: me, onGround: true };
    },
    setCommand: (c: { forward?: number }) => {
      cmd = c;
    },
    release: () => {
      cmd = {};
    },
    waitTicks: (n: number) => {
      if (cmd.forward && hops.length > 0) {
        let past = false;
        for (const hop of hops) {
          const v = me[hop.axis] + hop.sign * 0.25 * n;
          if ((v - (hop.fence + 0.5)) * hop.sign > 0.6) past = true;
          me = { ...me, [hop.axis]: v };
        }
        if (past) me = { ...me, y: 0 };
      }
      return flush();
    },
  };
  const d: PenCrossDeps = {
    world: w,
    mover: {
      goto: (goal, opts) => {
        walks.push({ goal, opts });
        if (goal.type === 'block') me = { x: goal.p.x + 0.5, y: goal.p.y, z: goal.p.z + 0.5 };
        if (goal.type === 'near') me = { x: goal.p.x, y: goal.p.y, z: goal.p.z };
        return Promise.resolve({ ok: true });
      },
    },
    position: () => me,
    entities: () => o.mobs,
    hold: () => {
      const at = me;
      if (!o.follows || o.follows(at)) for (let i = 0; i < o.mobs.length; i++) if (o.mobs[i]!.type === 'minecraft:chicken') o.mobs[i] = ent(Number(o.mobs[i]!.runtimeId), 'chicken', 3.5, 4.5);
      return Promise.resolve(true);
    },
    stow: () => undefined,
    tell: (l) => void told.push(l),
    log: logger(lines),
    step: {
      place: (p) => {
        placed.push(p);
        if (fails > 0) {
          fails--;
          return Promise.resolve({ ok: false, reason: 'no_headroom' });
        }
        w.set(p.x, p.y, p.z, 'dirt');
        me = { ...me, y: p.y + 1 };
        hops = [];
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          if (w.blockAt({ x: p.x + dx, y: p.y, z: p.z + dz })?.name !== 'oak_fence') continue;
          hops.push({ axis: dx !== 0 ? 'x' : 'z', sign: dx !== 0 ? dx : dz, fence: dx !== 0 ? p.x + dx : p.z + dz });
        }
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        dug.push(p);
        w.set(p.x, p.y, p.z, 'air');
        // the drop lies in the dug cell, across the fence
        o.mobs.push(ent(500 + dug.length, 'item', p.x + 0.5, p.z + 0.5, 0, { item: item('dirt', 1) }));
        return Promise.resolve({ ok: true });
      },
      loop,
      inventory: { slots },
    },
  };
  if (o.pickup) {
    d.pickup = (at, it) => {
      picked.push({ at, item: it });
      return Promise.resolve(1);
    };
  }
  return { w, d, walks, told, lines, placed, dug, picked, me: () => me };
}

describe('RF31 the step over the fence: head room for the whole jump, the next place after a failed one', () => {
  it(`a place under a roof's eave ${STEP_HEAD} over the floor is not taken (RC31: spruce stairs over the fence, the jump hit them 3 times)`, () => {
    const w = new World();
    w.pen();
    const me = { x: 9.5, y: 0, z: 3.5 }; // outside the east fence's middle
    const before = stepSpots(w, PEN, [], me, 'in');
    expect(before[0]!.fence).toEqual({ x: 6, y: 0, z: 3 });
    // the shelter's eave: stairs at y 3 over the fence cell and the cell inside it
    for (const x of [4, 5, 6]) w.set(x, 3, 3, 'spruce_stairs');
    const after = stepSpots(w, PEN, [], me, 'in');
    expect(after.some((s) => s.fence.x === 6 && s.fence.z === 3)).toBe(false);
    expect(after.length).toBeGreaterThan(0);
    // an eave over the outside cell (the block's, where the body stands before the jump) too
    const w2 = new World();
    w2.pen();
    w2.set(7, 3, 3, 'oak_slab');
    expect(stepSpots(w2, PEN, [], me, 'in').some((s) => s.fence.x === 6 && s.fence.z === 3)).toBe(false);
    // a block 4 over the floor only shaves the jump: the place stays
    const w3 = new World();
    w3.pen();
    w3.set(6, 4, 3, 'stone');
    expect(stepSpots(w3, PEN, [], me, 'in')[0]!.fence).toEqual({ x: 6, y: 0, z: 3 });
  });

  it(`a failed step tries the next place not tried, up to ${STEP_TRIES} (RC31: it gave up after the one under the eave)`, async () => {
    const r = rig({ me: { x: 3.5, y: 0, z: 3.5 }, mobs: [resting()], slots: [item('dirt', 4)], failPlaces: 2 });
    const out = await leavePen(r.d, PEN, () => false);
    expect(out.ok).toBe(true);
    expect(out.how).toMatch(/^over the fence at /);
    expect(r.placed).toHaveLength(3);
    const keys = r.placed.map((p) => `${p.x} ${p.z}`);
    expect(new Set(keys).size).toBe(3);
    // all fail: said with each place's cause
    const r2 = rig({ me: { x: 3.5, y: 0, z: 3.5 }, mobs: [resting()], slots: [item('dirt', 4)], failPlaces: 9 });
    const out2 = await leavePen(r2.d, PEN, () => false);
    expect(out2.ok).toBe(false);
    expect(r2.placed).toHaveLength(STEP_TRIES);
    expect(r2.told.at(-1)).toMatch(/the step over the fence failed at 3 places \(place, place, place\)/);
  });

  it('the block dug from the far side leaves its drop there: picked up the next time the bot is on that side', async () => {
    // in over the fence (no food: no lure), the drop outside; then out by the clear gate: the drop picked up
    const mobs = [resting()];
    const r = rig({ me: { x: 3.5, y: 0, z: -2.5 }, mobs, slots: [item('dirt', 4)], pickup: true });
    const e = await enterPen(r.d, PEN, crowded, () => false);
    expect(e.ok).toBe(true);
    const block = r.dug[0]!;
    expect(block.z < 1 || block.z > 5 || block.x < 1 || block.x > 5).toBe(true); // outside the pen
    expect(stepLitter(r.w).some((l) => l.cell.x === block.x && l.cell.z === block.z)).toBe(true);
    expect(r.picked).toEqual([]); // not from inside
    mobs.splice(0, 1); // the chicken walks off: the gate is clear
    const out = await leavePen(r.d, PEN, () => false);
    expect(out.ok).toBe(true);
    expect(r.picked).toEqual([{ at: { x: block.x + 0.5, y: block.y, z: block.z + 0.5 }, item: 'dirt' }]);
    expect(r.lines.some((l) => /pen: the dirt of the step at .* picked up/.test(l))).toBe(true);
    expect(stepLitter(r.w).some((l) => l.cell.x === block.x && l.cell.z === block.z)).toBe(false);
  });

  it('stepOver itself: the jump from the block and the dig from the far side (unchanged)', async () => {
    const r = rig({ me: { x: 1.5, y: 0, z: 2.5 }, mobs: [], slots: [item('dirt', 1)] });
    const s = stepSpots(r.w, PEN, [], r.me(), 'out')[0]!;
    const out = await stepOver({ world: r.w, mover: r.d.mover, ...r.d.step! }, s, 'out', () => false);
    expect(out.ok).toBe(true);
  });
});

describe('RF31 the lure: held within the follow range, and every lure not tried said', () => {
  it(`from outside the lure is held ${LURE_FROM_GATE} or more from the gate and within ${LURE_REACH} of the chicken (Track RF41: was 4 to 6 from the gate)`, async () => {
    const r = rig({ me: { x: 3.5, y: 0, z: -2.5 }, mobs: [resting()], slots: [item('wheat_seeds', 2)], follows: (at) => Math.hypot(at.x - 3.5, at.z - 0.5) <= 7 });
    const out = await enterPen(r.d, PEN, crowded, () => false);
    expect(out).toMatchObject({ ok: true, how: 'the lure (wheat_seeds)' });
    const lure = r.walks[0]!.goal as { p: Vec3 };
    const dGate = Math.hypot(lure.p.x - 3, lure.p.z);
    expect(dGate).toBeGreaterThanOrEqual(LURE_FROM_GATE);
    expect(Math.hypot(lure.p.x + 0.5 - 3.5, lure.p.z + 0.5 - 0.8)).toBeLessThanOrEqual(LURE_REACH);
  });

  it('a lure not tried says why in the log (RC31: 3 of 6 were skipped with no line)', async () => {
    const r = rig({ me: { x: 3.5, y: 0, z: 3.5 }, mobs: [resting(), ent(2, 'sheep', 3.5, 1.5)], slots: [item('dirt', 2)] });
    await leavePen(r.d, PEN, () => false);
    expect(r.lines).toContain('pen: no lure at the gate 3 0 0: no one food lures chicken and sheep');
    const r2 = rig({ me: { x: 3.5, y: 0, z: 3.5 }, mobs: [resting()], slots: [item('dirt', 2)] });
    await leavePen(r2.d, PEN, () => false);
    expect(r2.lines).toContain('pen: no lure at the gate 3 0 0: no wheat_seeds to lure chicken');
  });
});

describe('RF31 the end lines and results', () => {
  it('the crowded shear: no "no sheep to shear within 16 blocks" clause before the sheep behind the gate', async () => {
    let n = 0;
    const d = {
      shearer: {
        shearsSlot: () => 0,
        count: () => ({ targets: n++ === 0 ? [ent(1, 'sheep', 3.5, 3.5)] : [], lambs: 0, sheared: 0, other: 0 }),
        shear: () => Promise.resolve({ ok: false, reason: 'no_sheep', sheared: 0, sheep: {}, wool: {}, refused: 0, perSheep: [], ms: 30_000, behind: '5 sheep behind the crowded gate at 20264 95 -462' }),
      },
      source: { fromStore: () => Promise.resolve({ got: 0 }), stored: () => false, iron: () => 0, craft: () => Promise.resolve({ ok: false, line: '' }) },
      areas: () => [],
      inventory: { slots: [] },
      cancel: () => undefined,
    } as unknown as ShearDeps;
    const rep = await new ShearJob({ radius: 16 }).run(d, () => false);
    expect(shearReply(rep)).toBe('shear: no sheep sheared; 5 sheep behind the crowded gate at 20264 95 -462');
    expect(shearResult(rep, undefined)).toMatchObject({ state: 'done' });
  });

  it('a breed run the crowded gate kept out ends done, not failed (RC31: the away note "job breed failed")', () => {
    const r = { ok: false, reason: 'behind' as const, kind: 'sheep', fed: 0, pairs: 0, babies: 0, refused: 0, ms: 10_000, behind: '2 sheep behind the crowded gate at 20264 95 -462' };
    expect(breedOutcome(r)).toMatchObject({ state: 'done', why: 'none fed this time: 2 sheep behind the crowded gate at 20264 95 -462' });
    expect(breedOutcome({ ...r, ok: true, reason: 'done', fed: 2, pairs: 1 })).toMatchObject({ state: 'done' });
    expect(breedOutcome({ ...r, reason: 'no_pair' })).toMatchObject({ state: 'failed' });
  });
});

describe('RF31 the hotbar pull with slot 8 holding a milk bucket', () => {
  /** a full hotbar, slot 8 a milk bucket (the least useful); the main inventory with wheat and the keeper's cobblestone */
  function hotbarRig(o: { keeperRaces: boolean; takeAfterPark?: boolean }) {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const tools = ['iron_sword', 'iron_pickaxe', 'iron_axe', 'iron_shovel', 'shears', 'bow', 'fishing_rod', 'flint_and_steel', 'milk_bucket'];
    for (let i = 0; i < 9; i++) slots[i] = item(tools[i]!, 1);
    slots[17] = item('wheat', 8);
    slots[19] = item('cobblestone', 12);
    let owners = 0;
    const inv = {
      slots,
      selected: 0,
      get owned() {
        return owners > 0;
      },
      own() {
        owners++;
        return () => void owners--;
      },
    };
    const keeper: string[] = [];
    const containers = {
      open: undefined as { id: number; type: string } | undefined,
      move: async (src: { slot: number }, dst: { slot: number }) => {
        await flush();
        const t = slots[dst.slot];
        if (t && t.name !== slots[src.slot]?.name) return { ok: false, reason: 'bad_destination' };
        slots[dst.slot] = slots[src.slot]!;
        slots[src.slot] = null;
        // the survival kit's step between the pull's park and its move (RC31: `keeper: stocked 2` 60 ms before the
        // refused move): with the inventory not owned it stocks the throwaway into the empty hotbar slot
        if (o.takeAfterPark && src.slot === 8 && keeper.length === 0) {
          keeper.push('slot 8 taken');
          slots[8] = item('cobblestone', 2);
        }
        if (o.keeperRaces && !inv.owned && src.slot < 9 && !slots[src.slot] && slots[19]) {
          keeper.push(`stock cobblestone 19 -> ${src.slot}`);
          slots[src.slot] = slots[19];
          slots[19] = null;
        }
        return { ok: true };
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
    const puller = new HotbarPuller({ containers: () => containers, hotbar: () => ({ select: (i: number) => ((inv.selected = i), true) }), inventory: () => inv, toolOk: () => () => true, queue: () => undefined, runtimeId: () => 1n, waitTicks: () => flush() });
    return { slots, inv, puller, keeper };
  }

  it('the keeper starts no stock while a pull owns the slots: the wheat comes into slot 8 (RC31: `bad_destination`, the breed went on with no wheat)', async () => {
    const h = hotbarRig({ keeperRaces: true });
    const r = await h.puller.pull('breed sheep', (it) => (it.name === 'wheat' ? 10 : 0), { select: true });
    expect(r).toMatchObject({ ok: true, slot: 8, item: 'wheat' });
    expect(h.keeper).toEqual([]);
    expect(h.inv.owned).toBe(false); // given back
  });

  it('a slot taken under the pull all the same is picked again once', async () => {
    const h = hotbarRig({ keeperRaces: false, takeAfterPark: true });
    const r = await h.puller.pull('lure', (it) => (it.name === 'wheat' ? 10 : 0), { select: true });
    expect(h.keeper).toEqual(['slot 8 taken']);
    expect(r).toMatchObject({ ok: true, item: 'wheat' });
    expect(h.slots[r?.ok ? r.slot : 0]?.name).toBe('wheat');
    expect(h.slots.slice(9).some((x) => x?.name === 'milk_bucket')).toBe(true);
  });

  it('after a milking the bucket pulled is a milk bucket: the parked item still goes back (RC31: slot 8 not put back)', async () => {
    const h = hotbarRig({ keeperRaces: false });
    h.slots[8] = item('cobblestone', 16);
    h.slots[17] = item('bucket', 1);
    const undo = new PullUndo();
    const r = await h.puller.pull('milk', (it) => (it.name === 'bucket' ? 100 : 0), { select: true });
    undo.note(r, h.slots);
    expect(h.slots[8]?.name).toBe('bucket');
    h.slots[8] = item('milk_bucket', 1); // milked
    await undo.undo(h.puller);
    expect(h.slots[8]?.name).toBe('cobblestone');
    expect(h.slots.slice(9).some((s) => s?.name === 'milk_bucket')).toBe(true);
  });
});

describe('RF31 the breed never goes on without the food in the hand', () => {
  it('a refused pull ends the run `no_hand` before any walk or click, said as such', async () => {
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    for (let i = 0; i < 9; i++) slots[i] = item(`tool${i}`, 1);
    slots[17] = item('wheat', 8);
    const entities = new Map<bigint, EntityInfo>([[1n, ent(1, 'sheep', 5, 0)], [2n, ent(2, 'sheep', 6, 0)]]);
    const walks: Goal[] = [];
    const sent: string[] = [];
    const b = new Breeder({
      entities: () => entities,
      mover: { goto: (g: Goal) => (walks.push(g), Promise.resolve({ ok: true })) },
      loop: { state: { pos: { x: 0, y: 0, z: 0 } }, setCommand: () => undefined, waitTicks: () => Promise.resolve() },
      inventory: { slots, selected: 0 },
      hotbar: { select: () => true, rawItem: () => undefined },
      puller: { pull: () => Promise.resolve({ ok: false, reason: 'move_failed' }) },
      source: { queue: (n: string) => void sent.push(n) },
      isBaby: () => false,
    } as unknown as BreederDeps);
    const r = await b.breed({ kind: 'sheep', pairs: 1, center: { x: 0, y: 0, z: 0 }, radius: 16, waitTicks: 0 }, () => false);
    expect(r.reason).toBe('no_hand');
    expect(walks).toEqual([]);
    expect(sent).toEqual([]);
    expect(breedReply(r, 1)).toBe('breed: the wheat I carry could not be put in my hand (the hotbar move was refused): none fed');
    expect(breedOutcome(r)).toMatchObject({ state: 'failed' });
  });

  it('fed over the fence (the pair in a pen, the bot out of it): no walk to stand clear afterwards (RC31: 5 s on a walk with no way)', async () => {
    const w = new World();
    w.pen();
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[0] = item('wheat', 4);
    const entities = new Map<bigint, EntityInfo>([[1n, ent(1, 'sheep', 2.5, 1.5)], [2n, ent(2, 'sheep', 3.5, 1.5)]]);
    const pos = { x: 3, y: 0, z: -0.5 }; // outside the north fence, both within reach over it
    const walks: Goal[] = [];
    const love = new Set<bigint>();
    const b = new Breeder({
      entities: () => entities,
      mover: { goto: (g: Goal) => (walks.push(g), Promise.resolve({ ok: true })) },
      loop: { state: { pos }, setCommand: () => undefined, waitTicks: () => Promise.resolve() },
      inventory: { slots, selected: 0 },
      hotbar: { select: () => true, rawItem: () => undefined },
      source: {
        queue: (n: string, p: Record<string, unknown>) => {
          if (n !== 'inventory_transaction') return;
          const td = (p.transaction as { transaction_data: { entity_runtime_id: bigint } }).transaction_data;
          love.add(td.entity_runtime_id);
          slots[0] = item('wheat', slots[0]!.count - 1);
        },
      },
      isBaby: () => false,
      isInLove: (r: bigint) => love.has(r),
      penOf: () => PEN,
      penAt: (f: Vec3) => (f.x > 1 && f.x < 6 && f.z > 1 && f.z < 6 ? PEN : undefined),
    } as unknown as BreederDeps);
    const r = await b.breed({ kind: 'sheep', pairs: 1, center: pos, radius: 16, waitTicks: 0 }, () => false);
    expect(r.pairs).toBe(1);
    expect(walks).toEqual([]);
  });
});

describe('RF31 a walk past a crowded gate once a run a pen', () => {
  it('a wild sheep out of the pen, the bot in it: out first, never "behind the crowded gate"; a pen not got into is skipped after', async () => {
    const past = new GatePast();
    let me = { x: 3.5, y: 0, z: 3.5 };
    const left: string[] = [];
    let answers: SkillResult[] = [crowded, { ok: true }];
    const deps: GatePastDeps = {
      leavePen: (pen) => {
        left.push(pen.id);
        me = { x: 3.5, y: 0, z: -3 };
        return Promise.resolve({ ok: true });
      },
      penAt: (f) => (f.x > 1 && f.x < 6 && f.z > 1 && f.z < 6 ? PEN : undefined),
    };
    const r = await past.walk({ pen0: undefined, me: () => me, approach: () => Promise.resolve(answers.shift() ?? { ok: true }), cancelled: () => false }, deps);
    expect(r).toEqual({ ok: true });
    expect(left).toEqual(['1,0,1']);
    // from outside, into the pen: the entry fails once; the next target in that pen walks no more
    let approaches = 0;
    answers = [crowded, crowded];
    const enter: string[] = [];
    const o = { pen0: PEN, me: () => me, approach: () => (approaches++, Promise.resolve(answers.shift() ?? crowded)), cancelled: () => false };
    const into: GatePastDeps = { enterPen: (pen: Pen) => (enter.push(pen.id), Promise.resolve({ ok: false })) };
    expect(await past.walk(o, into)).toMatchObject({ reason: GATE_CROWDED });
    expect(await past.walk(o, into)).toMatchObject({ reason: GATE_CROWDED });
    expect(enter).toEqual(['1,0,1']);
    expect(approaches).toBe(1);
  });
});

describe('RF31 the walk to the orbs is not into a pen behind its crowded gate', () => {
  it('orbs in a pen whose every gate is crowded, the bot outside: refused with the gate; the bot inside, or the gate clear: may walk', () => {
    const w = new World();
    w.pen();
    let mobs = [resting()];
    const g = new PenGateGuard({ entities: () => mobs, blockAt: (p) => w.blockAt(p), waitTicks: () => flush() });
    expect(g.behindCrowded({ x: 4.7, y: 0.1, z: 4.1 }, { x: 3.5, y: 0, z: -3 })).toBe('they lie in the pen behind its crowded gate at 3 0 0 (a chicken 0.3 from it)');
    expect(g.behindCrowded({ x: 4.7, y: 0.1, z: 4.1 }, { x: 3.5, y: 0, z: 3.5 })).toBeUndefined();
    expect(g.behindCrowded({ x: 10.5, y: 0.1, z: 4.1 }, { x: 3.5, y: 0, z: -3 })).toBeUndefined();
    mobs = [];
    expect(g.behindCrowded({ x: 4.7, y: 0.1, z: 4.1 }, { x: 3.5, y: 0, z: -3 })).toBeUndefined();
  });
});
