// Track RF41 (Realm check 39 and earlier): the leftovers.
//   1. a trampled cell nobody noticed: the farmland watch judged a trample by where the body stood when the server's
//      update came, a round trip after the landing; by then the walk had moved the body on (five cells on the Realm, each
//      beside the cell its step landed on, found and tilled later by the farmer), and one cell trampled on the walk to
//      the chest after the end check was left as dirt while the end line said `none empty`. The watch keeps the body's
//      recent positions; the run reads the field again after that walk and goes back to it once.
//   2. the chest memory after a farm deposit: the chest the farm stored 2 060 carrots in stayed never read and
//      `unreachable: path 65 blocks`. A container any job opens is read as it closes.
//   3. enchantment names: the anvil's line said `enchantment 15 II`; one table names every Bedrock id (Lunge, 41, on
//      the owner's books).
//   5. the pen lure: measured on BDS (e2e rf41-pen `measure`) a chicken, a sheep and a cow come from 13 blocks every
//      time and stop about 2 short of the bot, and behind a fence walk to the fence in line with it; the place is chosen
//      by where the animals end up, within that reach, and the walk through the gate after it waits 1 s at most.
import { describe, expect, it } from 'vitest';
import type { Logger } from '../../src/log.ts';
import { canStepOver, enterPen, leavePen, LURE_GATE_WAIT, LURE_REACH, lureEnd, lurePlaces, type PenCrossDeps } from '../../src/skills/food/cross.ts';
import { GATE_CLEAR } from '../../src/skills/food/gate.ts';
import { GATE_CROWDED, type Pen } from '../../src/skills/food/pen.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import type { Goal } from '../../src/skills/nav/goals.ts';
import { cropOf } from '../../src/skills/farm/crops.ts';
import { FarmTask } from '../../src/skills/farm/farmer.ts';
import { TrampleWatch, type TrampleDeps } from '../../src/skills/farm/trample.ts';
import { stockLine } from '../../src/skills/home/memory.ts';
import { unreadRecord } from '../../src/skills/home/memory.ts';
import { ENCHANTMENTS, enchantText } from '../../src/skills/enchant/table.ts';
import { enchantName, pieceOf } from '../../src/skills/items/anvil.ts';
import { enchantWords } from '../../src/skills/trade/offers.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import type { GotoOptions } from '../../src/skills/types.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { farmSim } from './skills/farm-sim.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { fakeHome, item } from './skills/home-fakes.ts';

const blockAtOf = (w: GenWorld) => (p: Vec3) => w.blockAt(p.x, p.y, p.z);

/**
 * A TrampleWatch on a row of ripe carrots on farmland x -2..6, z -2..2 (soil -61), a hoe and carrots carried, a walk
 * under way; `move` sets the body and steps the watch a tick (as the loop does), `trample` sends the server's update.
 */
function watchRig() {
  const w = flatGen();
  w.fill({ x: -2, y: -61, z: -2 }, { x: 6, y: -61, z: 2 }, 'farmland', { moisturized_amount: 7 });
  w.fill({ x: -2, y: -60, z: -2 }, { x: 6, y: -60, z: 2 }, 'carrots', { growth: 7 });
  let tick = 0;
  let pos: Vec3 = { x: 0.5, y: -60.0625, z: 0.5 };
  const calls: string[] = [];
  const lines: string[] = [];
  const counts = new Map<string, number>([['iron_hoe', 1], ['carrot', 5]]);
  const deps: TrampleDeps = {
    world: { blockAt: blockAtOf(w), onBlockUpdate: (fn) => w.onBlockUpdate(fn), inventory: { count: (n) => counts.get(n) ?? 0 } },
    body: () => ({ pos, onGround: true }),
    walking: () => true,
    tick: () => tick,
    waitTicks: (n) => {
      tick += n;
      return Promise.resolve();
    },
    till: (p, hoe) => {
      calls.push(`till ${p.x} ${p.y} ${p.z} ${hoe}`);
      w.set(p.x, p.y, p.z, 'farmland', { moisturized_amount: 7 });
      return Promise.resolve({ ok: true });
    },
    plant: (p, seed) => {
      calls.push(`plant ${p.x} ${p.y} ${p.z} ${seed}`);
      w.set(p.x, p.y, p.z, cropOf('carrots')!.block, { growth: 0 });
      return Promise.resolve({ ok: true });
    },
    logger: { debug() {}, info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) } satisfies Logger,
  };
  const watch = new TrampleWatch(deps);
  const move = (p: Vec3): void => {
    pos = p;
    tick++;
    watch.step();
  };
  const trample = (x: number, z: number): void => {
    w.set(x, -60, z, 'air');
    w.set(x, -61, z, 'dirt');
  };
  return { w, watch, move, trample, calls, lines };
}

describe('RF41 1: the farmland watch sees a trample whose update comes after the body moved on', () => {
  it('a landing on 0 -61 0, the body walked on 1.1 blocks at a sprint before the update: tilled and planted (before: not the walk\'s, left)', async () => {
    const r = watchRig();
    // the landing at the cell's centre, then 4 ticks at 0.28 a tick east (a round trip of 200 ms)
    for (let i = 0; i <= 4; i++) r.move({ x: 0.5 + 0.28 * i, y: -60.0625, z: 0.5 });
    r.trample(0, 0);
    expect(await r.watch.settle({ x: 0, y: -61, z: 0 }, 0)).toBe('planted');
    expect(r.calls).toEqual(['till 0 -61 0 iron_hoe', 'plant 0 -60 0 carrot']);
    expect(r.watch.stats).toMatchObject({ trampled: 1, planted: 1 });
  });

  it('a step down whose body touched the cell beside its own (z 0.75 over 0 -61 0, box to 1.05) and was set back on its centre: that cell is the walk\'s too (the Realm: 392 72 -22 beside the step onto 392 72 -23)', async () => {
    const r = watchRig();
    r.move({ x: 0.5, y: -60.0625, z: 0.75 });
    r.move({ x: 0.5, y: -60.0625, z: 0.62 });
    r.move({ x: 0.5, y: -60.0625, z: 0.5 });
    r.trample(0, 1);
    expect(await r.watch.settle({ x: 0, y: -61, z: 1 }, 0)).toBe('planted');
    expect(r.w.blockAt(0, -61, 1)?.name).toBe('farmland');
    expect(r.lines.some((l) => l.includes('walk: trampled the farmland at 0 -61 1'))).toBe(true);
  });

  it('a cell the body never stood over, or stood over longer ago than the gap, is not the walk\'s', async () => {
    const r = watchRig();
    r.move({ x: 0.5, y: -60.0625, z: 0.5 });
    r.trample(0, 2); // two cells off
    for (let i = 0; i < 25; i++) r.move({ x: 4.5, y: -60.0625, z: 0.5 }); // 25 ticks later, far off
    r.trample(0, 0);
    await r.watch.settle({ x: 0, y: -61, z: 0 }, 0, 2);
    expect(r.watch.stats.trampled).toBe(0);
    expect(r.calls).toEqual([]);
  });
});

/** A 5 x 3 field of ripe carrots at z 1..3 and one chest 14 off (0 -60 16); the bot by the field with 3 stacks of carrots. */
function stashField(hoe: boolean) {
  const w = flatGen();
  w.fill({ x: -2, y: -61, z: 1 }, { x: 2, y: -61, z: 3 }, 'farmland', { moisturized_amount: 7 });
  w.fill({ x: -2, y: -60, z: 1 }, { x: 2, y: -60, z: 3 }, 'carrots', { growth: 7 });
  w.set(0, -60, 16, 'chest');
  const s = farmSim(w, { x: 0.5, y: -60, z: 0.5 }, hoe, false);
  s.inv.add('carrot', 128);
  // the walk to the chest after the end check tramples the field's far corner (an update the watch does not take: away from the body)
  const goto = s.deps.skills.goto.bind(s.deps.skills);
  let trampled: Vec3 | undefined;
  s.deps.skills.goto = (goal: NavGoal, opts?: GotoOptions) => {
    const p = (goal as { p?: Vec3 }).p;
    if (!trampled && p?.z === 16) {
      const far = [{ x: -2, z: 3 }, { x: 2, z: 3 }, { x: -2, z: 1 }, { x: 2, z: 1 }].sort((a, b) => Math.hypot(b.x + 0.5 - s.pos.x, b.z + 0.5 - s.pos.z) - Math.hypot(a.x + 0.5 - s.pos.x, a.z + 0.5 - s.pos.z))[0]!;
      trampled = { x: far.x, y: -61, z: far.z };
      w.set(far.x, -60, far.z, 'air');
      w.set(far.x, -61, far.z, 'dirt');
    }
    return goto(goal, opts);
  };
  return { w, s, cell: () => trampled };
}

describe('RF41 1: the end check reads the field again after the walk to the chest', () => {
  it('a cell trampled on that walk: the run goes back, tills and plants it, and the end line is true (before: `none empty` with it dirt)', async () => {
    const { w, s, cell } = stashField(true);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 0.5, y: -60, z: 2.5 }, radius: 8, follow: true, route: true, stash: true, say: (m) => s.said.push(m) });
    const c = cell();
    console.log(`RF41 1 late: ${f.endLine()}; ${s.log.filter((l) => /end check|back to it/.test(l)).join(' | ')}`);
    expect(end).toBe('done');
    expect(c).toBeDefined();
    expect(w.blockAt(c!.x, c!.y, c!.z)?.name).toBe('farmland');
    expect(w.blockAt(c!.x, c!.y + 1, c!.z)?.name).toBe('carrots');
    expect(s.log.some((l) => l.includes(`since the end check (${c!.x} ${c!.y} ${c!.z}): back to it`))).toBe(true);
    expect(f.endLine()).toMatch(/none empty/);
  });

  it('no hoe to till it: the end line says it (before: `none empty`)', async () => {
    const { w, s, cell } = stashField(false);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 0.5, y: -60, z: 2.5 }, radius: 8, follow: true, stash: true, say: (m) => s.said.push(m) });
    const c = cell()!;
    console.log(`RF41 1 late, no hoe: ${f.endLine()}`);
    expect(end).toBe('done');
    expect(w.blockAt(c.x, c.y, c.z)?.name).toBe('dirt');
    expect(f.endLine()).not.toMatch(/none empty/);
    expect(f.endLine()).toMatch(/1 farmland trampled during the run and left as dirt \(no hoe carried to till it again\)/);
  });
});

describe('RF41 2: a container another job opened is read into the chest memory as it closes', () => {
  it('the farm\'s chest, never read and marked `unreachable: path 65 blocks` by a scan: read at the deposit, the mark gone, `!stock` counts it', () => {
    const lines: string[] = [];
    const log: Logger = { debug() {}, info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) };
    const h = fakeHome({ containers: { '3,0,4': { kind: 'chest', items: [item('carrot', 64), item('carrot', 64), item('wheat_seeds', 12)] } }, inv: [], log });
    const p = { x: 3, y: 0, z: 4 };
    h.memory.set({ ...unreadRecord(p, 'chest'), unreachable: 'path 65 blocks', unreachableAt: 1 });
    expect(stockLine(h.memory, 'carrot')).toMatch(/no chest read yet|no carrot/);
    const view = { id: 5, slots: h.boxes.get('3,0,4')!.slots };
    const r = h.logistics.noteRead(p, 'chest', view);
    expect(r).toBeDefined();
    const rec = h.memory.get(p)!;
    expect(rec.readAt).toBeGreaterThan(0);
    expect(rec.unreachable).toBeUndefined();
    expect(rec.contents).toMatchObject({ carrot: 128, wheat_seeds: 12 });
    expect(stockLine(h.memory, 'carrot')).toBe('carrot: 128 in chest 3 0 4');
    expect(lines.some((l) => l.includes('chests: read the chest at 3 0 4 as it closed (3 stacks); no longer unreachable (path 65 blocks)'))).toBe(true);
  });

  it('not a container of home (a chest far off it, a shulker box set down, an ender chest), nor while a home job reads its own: nothing remembered', () => {
    const h = fakeHome({ containers: { '90,0,4': { kind: 'chest', items: [item('carrot', 64)] }, '2,0,2': { kind: 'white_shulker_box' }, '1,0,1': { kind: 'ender_chest' } }, inv: [] });
    const view = (k: string) => ({ id: 5, slots: h.boxes.get(k)!.slots });
    expect(h.logistics.noteRead({ x: 90, y: 0, z: 4 }, 'chest', view('90,0,4'))).toBeUndefined();
    expect(h.logistics.noteRead({ x: 2, y: 0, z: 2 }, 'white_shulker_box', view('2,0,2'))).toBeUndefined();
    expect(h.logistics.noteRead({ x: 1, y: 0, z: 1 }, 'ender_chest', view('1,0,1'))).toBeUndefined();
    expect(h.memory.all()).toEqual([]);
  });
});

describe('RF41 3: one table names every enchantment', () => {
  it('the anvil\'s line names Efficiency (before `enchantment 15 II`), Lunge (41) is known, the trade words and the anvil agree with the table', () => {
    expect(enchantName({ id: 15, lvl: 2 })).toBe('Efficiency II');
    expect(enchantText({ id: 41, lvl: 3 })).toBe('Lunge III');
    expect(enchantWords({ id: 26, lvl: 1 })).toBe('Mending');
    expect(enchantWords({ id: 17, lvl: 3 })).toBe('Unbreaking III');
    const pick = pieceOf({ name: 'diamond_pickaxe', count: 1, networkId: 1, metadata: 0, damage: 0, enchants: [{ id: 17, lvl: 2 }, { id: 15, lvl: 2 }] } as never);
    expect(pick?.enchants.map((e) => enchantName(e)).join(', ')).toBe('Unbreaking II, Efficiency II');
    for (let id = 0; id <= 41; id++) expect(ENCHANTMENTS[id], `id ${id}`).toBeDefined();
  });
});

/** A 7 x 7 oak fence ring at x 0..6, z 0..6 (interior 1..5), its gate at 3 0 0; `walls`: stone 2 high at these cells. */
function penWorld(walls: Vec3[] = []) {
  const blocks = new Map<string, BlockInfo>();
  for (let x = 0; x < 7; x++) for (let z = 0; z < 7; z++) if (x === 0 || x === 6 || z === 0 || z === 6) blocks.set(`${x},0,${z}`, blockInfoOf('oak_fence'));
  blocks.set('3,0,0', blockInfoOf('fence_gate', { open_bit: 0 }));
  for (const w of walls) for (const y of [0, 1]) blocks.set(`${w.x},${y},${w.z}`, blockInfoOf('stone'));
  return { blockAt: (p: Vec3): BlockInfo => blocks.get(`${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`) ?? (p.y < 0 ? blockInfoOf('grass_block') : blockInfoOf('air')) };
}
const PEN5: Pen = { id: '1,0,1', y: 0, min: { x: 1, z: 1 }, max: { x: 5, z: 5 }, cells: 25, fences: 23 };
const GATE = { x: 3, y: 0, z: 0 };
const fromGate = (p: { x: number; z: number }): number => Math.hypot(p.x - 3.5, p.z - 0.5);
const chicken = (x: number, z: number): EntityInfo => ({ runtimeId: 9n, uniqueId: 9n, type: 'minecraft:chicken', pos: { x, y: 0, z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 });
const stack = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });

/**
 * leavePen / enterPen on fakes: a chicken resting against the gate (3.5 0.8); with the food held it walks at 0.35 s a
 * block (7 ticks) to where the measured rule says it ends (`lureEnd`) and stays there; the walks it asks for.
 */
function lureRig(o: { me: Vec3; walls?: Vec3[] }) {
  const world = penWorld(o.walls);
  let me = { ...o.me };
  let ticks = 0;
  let held = false;
  let lured: { at: number; place: Vec3; side: 'in' | 'out' } | undefined;
  const start = { x: 3.5, z: 0.8 };
  const walks: { goal: Goal; opts: Record<string, unknown> | undefined }[] = [];
  const lines: string[] = [];
  const where = (): { x: number; z: number } => {
    if (!lured) return start;
    const end = lureEnd(PEN5, lured.place, lured.side, { x: start.x, y: 0, z: start.z });
    const d = Math.hypot(end.x - start.x, end.z - start.z);
    const f = Math.min(1, (ticks - lured.at) / 7 / Math.max(d, 0.01));
    return { x: start.x + (end.x - start.x) * f, z: start.z + (end.z - start.z) * f };
  };
  const slots: (ItemStack | null)[] = [stack('wheat_seeds', 4), ...Array.from({ length: 35 }, () => null)];
  const d: PenCrossDeps = {
    world,
    mover: {
      goto: (goal, opts) => {
        walks.push({ goal, opts: opts as Record<string, unknown> | undefined });
        if (goal.type === 'block') me = { x: goal.p.x + 0.5, y: goal.p.y, z: goal.p.z + 0.5 };
        // the walk to the lure's place (the food held): the chicken starts its way there
        if (goal.type === 'block' && held && !lured) lured = { at: ticks, place: goal.p, side: me.x > 1 && me.x < 6 && me.z > 1 && me.z < 6 ? 'in' : 'out' };
        if (goal.type === 'near') me = { x: goal.p.x, y: goal.p.y, z: goal.p.z };
        return Promise.resolve({ ok: true });
      },
    },
    position: () => me,
    entities: () => {
      const w = where();
      return [chicken(w.x, w.z)];
    },
    hold: () => {
      held = true;
      return Promise.resolve(true);
    },
    stow: () => {
      held = false;
    },
    log: { debug() {}, info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) },
    step: {
      place: () => Promise.resolve({ ok: false, reason: 'no' }),
      dig: () => Promise.resolve({ ok: false, reason: 'no' }),
      loop: { state: { pos: me, onGround: true }, setCommand: () => undefined, release: () => undefined, waitTicks: (n: number) => ((ticks += n), Promise.resolve()) },
      inventory: { slots, count: (n: string) => slots.reduce((a, s) => a + (s?.name === n ? s.count : 0), 0) } as never,
    },
    probe: () => Promise.resolve(true),
  };
  return { d, walks, lines, ticks: () => ticks, where };
}
const crowded = { ok: false as const, reason: GATE_CROWDED, note: 'the gate at 3 0 0 stayed crowded: a chicken 0.3 from it' };

describe('RF41 5: the lure by where the animals end up', () => {
  it('lureEnd: from outside the pen cell nearest the place (the fence holds them); from inside 2.5 short of the place', () => {
    expect(lureEnd(PEN5, { x: 7, y: 0, z: 3 }, 'out', { x: 3.5, y: 0, z: 0.8 })).toEqual({ x: 5.7, z: 3.5 });
    expect(lureEnd(PEN5, { x: 7, y: 0, z: -1 }, 'out', { x: 3.5, y: 0, z: 0.8 })).toEqual({ x: 5.7, z: 1.3 }); // the gate's own corner
    const e = lureEnd(PEN5, { x: 3, y: 0, z: 5 }, 'in', { x: 3.5, y: 0, z: 0.5 });
    expect(e.x).toBeCloseTo(3.5);
    expect(e.z).toBeCloseTo(3);
  });

  it('RC32: a place on the gate\'s own row draws the chicken to the corner by the gate (2.3 off it): a place on the side is held first; none farther than the reach', () => {
    const w = penWorld();
    const places = lurePlaces(w, PEN5, GATE, 'out', { x: 3.5, y: 0, z: -2.5 }, [{ x: 3.5, y: 0, z: 0.8 }]);
    const first = places[0]!;
    expect(first.end).toBeGreaterThan(3.5);
    expect(first.p.x === -1 || first.p.x === 7).toBe(true);
    expect(places.every((x) => x.far <= LURE_REACH && x.end > GATE_CLEAR)).toBe(true);
    const corner = places.find((x) => x.p.x === 7 && x.p.z === -1);
    expect(corner?.end).toBeCloseTo(Math.hypot(2.2, 0.8));
    expect(places.indexOf(corner!)).toBeGreaterThan(places.findLastIndex((x) => x.end > 3.5));
  });

  it('from outside with every place 4 to 6 from the gate walled: the lure is held farther, within the reach, and the walk in waits 1 s at most (before: `no place 4 to 6 from the gate`)', async () => {
    const walls: Vec3[] = [];
    for (let z = -1; z <= 4; z++) walls.push({ x: -1, y: 0, z }, { x: 7, y: 0, z });
    const r = lureRig({ me: { x: 3.5, y: 0, z: -2.5 }, walls });
    const out = await enterPen(r.d, PEN5, crowded, () => false);
    console.log(`RF41 5 walled: ${r.lines.join(' | ')}`);
    expect(out).toMatchObject({ ok: true, how: 'the lure (wheat_seeds)' });
    const lure = r.walks[0]!.goal as { p: Vec3 };
    expect(Math.hypot(lure.p.x - 3, lure.p.z)).toBeGreaterThan(6);
    expect(Math.hypot(lure.p.x + 0.5 - 3.5, lure.p.z + 0.5 - 0.8)).toBeLessThanOrEqual(LURE_REACH);
    expect(r.walks.at(-1)!.opts).toMatchObject({ closeDoors: true, gateWait: LURE_GATE_WAIT });
    expect(fromGate(r.where())).toBeGreaterThan(3.5);
  });

  it('a pen job with seeds and no step block: no stand at the gate a chicken crowds (the lure comes at once); with a sheep at it too, no one food: the stand as before', () => {
    const r = lureRig({ me: { x: 3.5, y: 0, z: -2.5 } });
    expect(canStepOver(r.d, PEN5)).toBe(true);
    expect(canStepOver(r.d)).toBe(false);
    const sheep: EntityInfo = { ...chicken(2.5, 1.5), runtimeId: 10n, uniqueId: 10n, type: 'minecraft:sheep' };
    const both: PenCrossDeps = { ...r.d, entities: () => [...r.d.entities!(), sheep] };
    expect(canStepOver(both, PEN5)).toBe(false);
    const far: PenCrossDeps = { ...r.d, entities: () => [...r.d.entities!(), { ...sheep, pos: { x: 3.5, y: 0, z: 5.5 } }] }; // the sheep far from the gate
    expect(canStepOver(far, PEN5)).toBe(true);
  });

  it('from inside a 5 x 5 pen (no place draws the chicken 3.5 off): the lure ends when the chicken is as far as it comes, not after 100 ticks; the walk out waits 1 s at most', async () => {
    const r = lureRig({ me: { x: 3.5, y: 0, z: 3.5 } });
    const out = await leavePen(r.d, PEN5, () => false);
    console.log(`RF41 5 inside: ${r.ticks()} ticks; ${r.lines.join(' | ')}`);
    expect(out).toMatchObject({ ok: true, how: 'the lure (wheat_seeds)' });
    expect(r.lines.some((l) => /pen: the lure \(wheat_seeds\) at .* clear after/.test(l))).toBe(true);
    expect(r.ticks()).toBeLessThan(40 + 60); // the start's 40 and the chicken's way, not 40 + 100
    expect(fromGate(r.where())).toBeGreaterThan(GATE_CLEAR);
    expect(r.walks.at(-1)!.opts).toMatchObject({ closeDoors: true, gateWait: LURE_GATE_WAIT });
  });
});
