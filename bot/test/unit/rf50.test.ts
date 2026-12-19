// Track RF50 (Realm check 46): the farm's end stash after a partial store, the spare-first forecast, the chest memory of a
// box put back, a bite the server ends after the eater let it go, the server's pace in a bite. On the Realm a run ended by the field's east end, findChest chose a hut's chest 21 off as the crow flies
// (a 118.7-block walk round the field's wall), it took 85 carrots and was full, and the stash stopped there: 850 over the
// keep stayed carried with no line and no walk home, while the run's own field chest (350 66 -31, stored in by the trip
// home) had room.
import { describe, expect, it } from 'vitest';
import type { CorrectPlayerMovePredictionPacket, MovePlayerPacket, PlayerAuthInputPacket, RespawnPacket, Vec3 } from '../../src/connection/types.ts';
import { isShulkerBox } from '../../src/skills/container/chest.ts';
import { FarmTask, type FarmChestRecord } from '../../src/skills/farm/farmer.ts';
import { planBring, resolveBringItem, wholeOk } from '../../src/skills/home/bring.ts';
import * as logistics from '../../src/skills/home/logistics.ts';
import { unloadLine, type WithdrawRequest } from '../../src/skills/home/logistics.ts';
import { InputLoop, flatWorld, type InputConnection } from '../../src/skills/input/index.ts';
import { PHYSICS, stepBody } from '../../src/skills/input/physics.ts';
import { IDLE_COMMAND, initialBody, type BlockQuery, type MoveCommand } from '../../src/skills/input/types.ts';
import { Supply } from '../../src/skills/supply/supply.ts';
import { BoxOps } from '../../src/skills/supply/boxes.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import type { ItemStack } from '../../src/world/types.ts';
import { farmSim, type Sim } from './skills/farm-sim.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { fakeHome, item, nbt } from './skills/home-fakes.ts';

// (by name: the file also loads on the base, where it is missing, to show the cases failing there)
const depositFullStacks = (at: { full: number; loose: number; room: number }, n: number, max: number): number => logistics.depositFullStacks(at, n, max);

// ---- 1: the end stash goes on after a partial store ----------------------------------------------------------------

const SOIL = -61;

/** A flat field of `wide` x `rows` ripe carrots on farmland at SOIL (x 0.., z 0..). */
function field(wide: number, rows: number): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: SOIL, z: 0 }, { x: wide - 1, y: SOIL, z: rows - 1 }, 'farmland', { moisturized_amount: 7 });
  for (let z = 0; z < rows; z++) for (let x = 0; x < wide; x++) w.put(x, SOIL + 1, z, 'carrots', { growth: 7 });
  return w;
}

const record = (p: Vec3, o: Partial<FarmChestRecord> = {}): FarmChestRecord => ({ x: p.x, y: p.y, z: p.z, kind: 'chest', size: 27, free: 20, contents: { carrot: 64 }, room: {}, ...o });
const memoryOf = (records: FarmChestRecord[]) => ({ near: (o: Vec3, r: number) => records.filter((c) => Math.hypot(c.x + 0.5 - o.x, c.z + 0.5 - o.z) <= r) });
const key = (p: Vec3): string => `${p.x},${p.y},${p.z}`;

/**
 * Chests by position, each with room for `cap` items: the sim's open and deposit act on the chest opened (a deposit that
 * runs out of room stops with `container_full`, as the skill does).
 */
function chests(s: Sim, caps: Record<string, number>): { held: Map<string, number>; opened: string[] } {
  const held = new Map<string, number>();
  const opened: string[] = [];
  let at = '';
  s.deps.skills.open = (p: Vec3) => {
    at = key(p);
    opened.push(at);
    return Promise.resolve({ ok: true, view: { id: 2, slots: [] as (ItemStack | null)[] }, open: { id: 2, type: 'container', pos: p } as never });
  };
  s.deps.skills.deposit = (_v, filter) => {
    const moved: Record<string, number> = {};
    let total = 0;
    let full = false;
    s.inv.slots.forEach((i, j) => {
      if (!i || !filter(i) || full) return;
      const room = (caps[at] ?? 1e9) - (held.get(at) ?? 0);
      const put = Math.min(room, i.count);
      if (put < i.count) full = true;
      if (put <= 0) return;
      moved[i.name] = (moved[i.name] ?? 0) + put;
      held.set(at, (held.get(at) ?? 0) + put);
      total += put;
      s.inv.slots[j] = put === i.count ? null : { ...i, count: i.count - put };
    });
    return Promise.resolve({ ok: !full, moved, total, requests: 1, errors: 0, ...(full ? { reason: 'container_full' } : {}) });
  };
  return { held, opened };
}

describe('RF50 1: the end stash goes on after a chest that took only part, the run\'s own chest first', () => {
  // the field 6 x 6 at x 0..5, z 0..5, scanned from its centre with radius 3: findChest looks 19 round the centre
  const CENTER = { x: 3, y: -60, z: 3 };
  const START = { x: 2.5, y: -60, z: -1.5 };
  const HUT = { x: 3, y: SOIL + 1, z: 12 }; // in findChest's view
  const FAR = { x: 21, y: SOIL + 1, z: 21 }; // out of view, within FIELD_CHEST_NEAR of the field
  const RUN = { x: 21, y: SOIL + 1, z: 12 }; // out of view (20.8 off the centre), near the field

  it('a chest in view took part and was full: the rest goes to the next chest (before: stopped after the first, the rest carried, nothing said)', async () => {
    const w = field(6, 6);
    w.put(HUT.x, HUT.y, HUT.z, 'chest');
    w.put(FAR.x, FAR.y, FAR.z, 'chest');
    const s = farmSim(w, START, true, false);
    const c = chests(s, { [key(HUT)]: 10 });
    s.deps.chests = () => memoryOf([record(FAR)]);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: CENTER, radius: 3, follow: true, route: true, stash: true, maxRounds: 50, say: (m) => s.said.push(m), afterStash: () => 'walk' });
    console.log(`RF50 1 partial: ${end}; opened ${c.opened.join(' | ')}; held ${JSON.stringify([...c.held])}; ${s.said.filter((l) => l.includes('stor')).join(' | ')}; ${f.endLine()}`);
    expect(end).toBe('done');
    expect(c.opened).toEqual([key(HUT), key(FAR)]);
    expect(c.held.get(key(HUT))).toBe(10);
    expect(c.held.get(key(FAR)) ?? 0).toBeGreaterThan(0);
    expect(s.said).toContain(`farm: stored 10 carrot in the chest at ${HUT.x} ${HUT.y} ${HUT.z}; ${c.held.get(key(FAR))} carrot more to store`);
    expect(f.unstashed).toBeUndefined();
    expect(f.endLine()).not.toContain('container_full');
  });

  it('no next chest: what stays carried is said and left for the walk home (before: no line, no walk)', async () => {
    const w = field(6, 6);
    w.put(HUT.x, HUT.y, HUT.z, 'chest');
    const s = farmSim(w, START, true, false);
    chests(s, { [key(HUT)]: 10 });
    s.deps.chests = () => memoryOf([]);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: CENTER, radius: 3, follow: true, route: true, stash: true, maxRounds: 50, say: (m) => s.said.push(m), afterStash: () => 'walk' });
    expect(end).toBe('done');
    expect(f.unstashed?.carrot ?? 0).toBeGreaterThan(0);
    expect(s.said).toContain(`farm: ${f.unstashed!.carrot} carrot over what I keep not stored: the chest at ${HUT.x} ${HUT.y} ${HUT.z} is full; I take them home`);
  });

  it("the run's own chest (stored in by its trip home) comes before a chest findChest sees (before: the chest in view, a long walk)", async () => {
    const w = field(6, 6);
    w.put(RUN.x, RUN.y, RUN.z, 'chest');
    const s = farmSim(w, START, true, true); // full: the first step is a trip home (no chest in view)
    const c = chests(s, {});
    s.deps.chests = () => memoryOf([]);
    s.deps.tripHome = () => {
      const before = s.inv.freeSlots().length;
      const stored: Record<string, number> = {};
      s.inv.slots.forEach((i, j) => {
        if (i?.name !== 'carrot' || j === 1) return;
        stored.carrot = (stored.carrot ?? 0) + i.count;
        s.inv.slots[j] = null;
      });
      w.put(HUT.x, HUT.y, HUT.z, 'chest'); // (a chest comes into view after the trip: the hut by the field's end)
      return Promise.resolve({ ok: true, stored, into: [{ name: 'carrot', to: `double chest ${RUN.x} ${RUN.y} ${RUN.z}` }], freeBefore: before, freeAfter: s.inv.freeSlots().length, back: true, ms: 1000 });
    };
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: CENTER, radius: 3, follow: true, route: true, stash: true, maxRounds: 50, say: (m) => s.said.push(m) });
    console.log(`RF50 1 run chest: ${end}; opened ${c.opened.join(' | ')}; ${s.log.filter((l) => l.includes('using the chest')).join(' | ')}`);
    expect(end).toBe('done');
    expect(s.log).toContain(`farm: using the chest at ${RUN.x} ${RUN.y} ${RUN.z} for the seeds left (stored in this run)`);
    expect(c.opened).toEqual([key(RUN)]);
    expect(c.held.get(key(RUN)) ?? 0).toBeGreaterThan(0);
  });
});

// ---- 4: the spare-first forecast ----------------------------------------------------------------------------------

const never = () => false;
const box = () => item('undyed_shulker_box', 1);

describe('RF50 4: the forecast of a deposit\'s full stacks, and the record the tidy plans on after it', () => {
  it('depositFullStacks: the partial stacks there topped up first, then whole stacks; short of their room at least n / 63 of them', () => {
    // 14 full, nothing partial: 13 stacks' worth more makes 27
    expect(depositFullStacks({ full: 14, loose: 896, room: 0 }, 832, 64)).toBe(27);
    // 12 full and 4 partial stacks of 48 (room 64): 851 more fills the 4 and makes 12 whole stacks (before: 12 + 13 = 25)
    expect(depositFullStacks({ full: 12, loose: 960, room: 64 }, 851, 64)).toBe(28);
    // 14 full and 15 partial stacks of 4 (room 900): 851 more fills at least 13 of them
    expect(depositFullStacks({ full: 14, loose: 956, room: 900 }, 851, 64)).toBe(27);
    expect(depositFullStacks({ full: 14, loose: 956, room: 900 }, 800, 64)).toBe(26);
    expect(depositFullStacks({ full: 3, loose: 192, room: 0 }, 0, 64)).toBe(3);
    expect(depositFullStacks({ full: 0, loose: 0, room: 0 }, 5, 1)).toBe(0);
  });

  it('a deposit that leaves 27 full stacks of carrot at a far chest: the box is taken first and the tidy step uses it (before: the record after the deposit was the window as it opened, no step, the box carried back)', async () => {
    const h = fakeHome({
      containers: {
        '-3,0,0': { kind: 'chest', items: [box(), box(), box()] }, // the chest of spares, by home
        '40,0,0': { kind: 'chest', items: Array.from({ length: 14 }, () => item('carrot')) }, // the far chest of carrots
      },
      inv: [item('iron_pickaxe', 1), ...Array.from({ length: 14 }, () => item('carrot'))],
      freshWindow: true, // (the server's inventory_content replaces the open window's list after each move)
    });
    h.settings.set('throwawayMin', '0');
    h.settings.set('homeChestRadius', '48');
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    h.calls.length = 0;
    const r = await h.logistics.unload(never);
    const walks = h.calls.filter((c) => c.startsWith('goto '));
    console.log(`RF50 4 forecast: ${walks.join(', ')}; ${unloadLine(r)}; record ${JSON.stringify(h.memory.get({ x: 40, y: 0, z: 0 })?.fullStacks)}`);
    expect(r.boxed).toEqual([expect.objectContaining({ item: 'carrot', stacks: 27, chest: 'chest 40 0 0', from: 'my inventory' })]);
    expect(walks[0]).toBe('goto -3,0,0');
    expect(walks.slice(walks.indexOf('goto 40,0,0'))).not.toContain('goto -3,0,0');
    expect(h.boxes.get('-3,0,0')!.slots.filter((x) => x && isShulkerBox(x.name))).toHaveLength(2);
    expect(h.inv.some((x) => x && isShulkerBox(x.name))).toBe(false);
  });
});

// ---- 5: a box `!get` takes from, and the record of a box put back ------------------------------------------------------

const carrots = (n: number) => Array.from({ length: Math.ceil(n / 64) }, (_, i) => ({ name: 'carrot', count: Math.min(64, n - i * 64) }));
const boxRecord = (x: number, boxList: Record<string, number>[]): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 27 - boxList.length, stacks: boxList.length, contents: { undyed_shulker_box: boxList.length }, room: {}, boxes: { empty: 0, full: boxList.length }, double: false, readAt: 1, boxList, inBoxes: { carrot: boxList.reduce((a, b) => a + (b.carrot ?? 0), 0) } });

describe('RF50 5: `!get` takes out of a box at its chest; the record of a box put back holds its contents', () => {
  const carrot = resolveBringItem('carrot', ['carrot']);

  it('planBring `extract`: a box of 1 728 for 900 is taken out of, not taken whole (before: whole, `!bring`\'s half-box rule); one the take empties still comes whole', () => {
    const r = [boxRecord(4, [{ carrot: 1728 }])];
    expect(planBring(r, carrot, 900, 0).sources.map((s) => [s.take, s.box, !!s.extract])).toEqual([[900, true, false]]);
    expect(planBring(r, carrot, 900, 0, undefined, undefined, true).sources.map((s) => [s.take, s.box, !!s.extract])).toEqual([[900, false, true]]);
    expect(planBring(r, carrot, 1728, 0, undefined, undefined, true).sources.map((s) => [s.take, s.box, !!s.extract])).toEqual([[1728, true, false]]);
    expect(wholeOk(1728, 1728, 900, 864, true)).toBe(false);
    expect(wholeOk(1728, 1728, 900, 864)).toBe(true);
  });

  it('a take with `extract` from a chest of one full box: 900 out of it there, the box back in that chest, its 828 in the record (before: the box carried away whole)', async () => {
    const h = fakeHome({
      containers: {
        '3,0,0': { kind: 'chest', items: [box()], raws: [nbt(carrots(1728))] },
        '0,0,-3': { kind: 'chest', items: [item('carrot'), item('carrot')] }, // (loose carrots: where an unload would file a box of carrots)
      },
      inv: [item('iron_pickaxe', 1)],
      freshWindow: true,
    });
    await h.logistics.scan(never);
    // (the loose ones taken first: only the box is left to take from)
    const r = await h.logistics.withdraw(never, { item: carrot, want: 128 + 900, extract: true });
    const carried = h.inv.reduce((a, x) => a + (x?.name === 'carrot' ? x.count : 0), 0);
    const rec = h.memory.get({ x: 3, y: 0, z: 0 })!;
    console.log(`RF50 5 extract: ${JSON.stringify({ taken: r.taken, boxes: r.boxes, extracted: r.extracted })}; record ${JSON.stringify({ boxes: rec.boxes, inBoxes: rec.inBoxes, boxList: rec.boxList })}`);
    expect(carried).toBe(1028);
    expect(r.boxes).toEqual([]);
    expect(h.inv.some((x) => x && isShulkerBox(x.name))).toBe(false);
    const there = h.boxes.get('3,0,0')!;
    expect(there.slots.filter((x) => x && isShulkerBox(x.name))).toHaveLength(1);
    expect(rec.boxes).toEqual({ empty: 0, full: 1 });
    expect(rec.inBoxes).toEqual({ carrot: 828 });
    expect(rec.boxList).toEqual([{ carrot: 828 }]);
  });

  it('Supply.ensure `extract` asks the home route for it', async () => {
    const asked: WithdrawRequest[] = [];
    const h = fakeHome({ containers: {}, inv: [] });
    const supply = new Supply({
      ops: new BoxOps({ skills: h.logistics.skillsForBoxes(), inventory: h.inventory, world: { blockAt: h.blockAt }, position: h.position, selectHotbar: h.select, keepName: () => 'bot_loot' } as never),
      inventory: h.inventory,
      keepName: () => 'bot_loot',
      withdraw: (_c, req) => {
        asked.push(req);
        return Promise.resolve({ ok: true, taken: {}, carried: 0, chests: 0, requests: 0, ms: 0, from: [], boxes: [] } as never);
      },
    });
    await supply.ensure('carrot', 10, { home: true, extract: true });
    await supply.ensure('carrot', 10, { home: true });
    expect(asked.map((q) => q.extract)).toEqual([true, undefined]);
  });

  it('a box put into a chest after the server sent the window anew: its contents are in the record (a guard: here a later open reads the chest again on the base too; the stale read itself is the forecast case above)', async () => {
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: [box()], raws: [nbt(carrots(1728))] } },
      inv: [item('iron_pickaxe', 1), box()],
      invRaws: [undefined, nbt(carrots(828))],
      freshWindow: true,
    });
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never);
    const rec = h.memory.get({ x: 3, y: 0, z: 0 })!;
    console.log(`RF50 5 put back: ${unloadLine(r)}; record ${JSON.stringify({ boxes: rec.boxes, inBoxes: rec.inBoxes, boxList: rec.boxList })}`);
    expect(h.boxes.get('3,0,0')!.slots.filter((x) => x && isShulkerBox(x.name))).toHaveLength(2);
    expect(rec.boxes).toEqual({ empty: 0, full: 2 });
    expect(rec.inBoxes).toEqual({ carrot: 1728 + 828 });
    expect(rec.boxList).toHaveLength(2);
  });

  it('a spare taken out after the server sent the window anew: the rest counted empty, none counted neither (a guard, as the case above)', async () => {
    const h = fakeHome({
      containers: {
        '-3,0,0': { kind: 'chest', items: [box(), box(), box()] }, // the chest of spares
        '40,0,0': { kind: 'chest', items: Array.from({ length: 26 }, () => item('sand')) },
      },
      inv: [item('iron_pickaxe', 1), item('sand')],
      freshWindow: true,
    });
    h.settings.set('throwawayMin', '0');
    h.settings.set('homeChestRadius', '48');
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    const r = await h.logistics.unload(never);
    expect(r.boxed).toEqual([expect.objectContaining({ item: 'sand', stacks: 27, from: 'my inventory' })]);
    const spares = h.memory.get({ x: -3, y: 0, z: 0 })!;
    expect(h.boxes.get('-3,0,0')!.slots.filter((x) => x && isShulkerBox(x.name))).toHaveLength(2);
    expect(spares.boxes).toEqual({ empty: 2, full: 0 });
  });
});

// ---- 2 and 3: the bite's end and pace ------------------------------------------------------------------------------

/** A Connection stand-in driven by the test (as rf46.test.ts). */
class FakeConnection implements InputConnection {
  runtimeId = 7n;
  spawnPosition: Vec3 | undefined = { x: 0.5, y: -58.38, z: 0.5 };
  private n = 0n;
  private readonly handlers = new Map<string, Set<(p: never) => void>>();
  private readonly tickFns = new Set<(t: bigint) => void>();
  private readonly spawnFns = new Set<() => void>();

  on(name: 'move_player', fn: (p: MovePlayerPacket) => void): () => void;
  on(name: 'correct_player_move_prediction', fn: (p: CorrectPlayerMovePredictionPacket) => void): () => void;
  on(name: 'respawn', fn: (p: RespawnPacket) => void): () => void;
  on(name: string, fn: (p: never) => void): () => void {
    let set = this.handlers.get(name);
    if (!set) this.handlers.set(name, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }
  queue(_name: 'player_auth_input', _p: PlayerAuthInputPacket): void {}
  onTick(fn: (t: bigint) => void): () => void {
    this.tickFns.add(fn);
    return () => this.tickFns.delete(fn);
  }
  onSpawn(fn: () => void): () => void {
    this.spawnFns.add(fn);
    return () => this.spawnFns.delete(fn);
  }
  spawn(): void {
    this.n = 0n;
    for (const fn of this.spawnFns) fn();
  }
  tick(count = 1): void {
    for (let i = 0; i < count; i++) {
      this.n++;
      for (const fn of this.tickFns) fn(this.n);
    }
  }
  receive(name: string, p: object): void {
    for (const fn of this.handlers.get(name) ?? []) (fn as (p: object) => void)(p);
  }
}

/** a loop walking forward with the sprint key held, sprinting by the 12th input. */
function walker(): { conn: FakeConnection; loop: InputLoop; lines: string[] } {
  const conn = new FakeConnection();
  const lines: string[] = [];
  const log = { debug: () => {}, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m), child: () => log } as never;
  const loop = new InputLoop(conn, { world: flatWorld(), logger: log });
  loop.start();
  conn.spawn();
  conn.tick(2);
  loop.setCommand({ forward: 1, sprint: true });
  conn.tick(12);
  return { conn, loop, lines };
}

const action = (conn: FakeConnection, on: boolean, tick: bigint): void => conn.receive('set_entity_data', { runtime_entity_id: 7n, metadata: [{ key: 'flags', value: { action: on } }], tick });

/** a bite clicked and started at once; the eater lets go after `held` inputs; the server's `off` stamped `end` inputs after the click. */
function bite(held: number, end: number, after: number): { z: number; vel: number; sprinting: boolean } {
  const { conn, loop } = walker();
  const click = loop.state.tick + 1n;
  loop.setItemUse(true);
  action(conn, true, click - 1n);
  conn.tick(held);
  loop.setItemUse(false);
  const ended = click + BigInt(end);
  // (the off comes a tick after its input: the round trip)
  while (loop.state.tick < ended + 1n) conn.tick();
  action(conn, false, ended);
  while (loop.state.tick < click + BigInt(after)) conn.tick();
  return { z: loop.state.pos.z, vel: Math.hypot(loop.state.vel.x, loop.state.vel.z), sprinting: loop.state.sprinting === true };
}

describe('RF50 2: a bite the server ends after the eater let it go', () => {
  it('the inputs from the let-go to the server\'s end are re-simulated slowed: as if the eater had held it to the end (before: the model sprinted ahead, 0.15 to 0.2 on the Realm)', () => {
    const held = bite(34, 33, 50); // the eater holds it through the server's end
    const early = bite(32, 33, 50); // the eater lets go by its count, the server ends 2 inputs later
    console.log(`RF50 2: held z ${held.z.toFixed(4)}, early z ${early.z.toFixed(4)} (${(early.z - held.z).toFixed(4)})`);
    expect(early.z).toBeCloseTo(held.z, 6);
    expect(early.sprinting).toBe(true);
  });

  it('an end before the let-go (a cut bite): the inputs after it are not slowed, the sprint only from the let-go (as before: no sprint start went out while the eater held it)', () => {
    const cut = bite(32, 20, 50);
    const whole = bite(32, 31, 50);
    const at20 = bite(21, 20, 50);
    expect(cut.z).toBeGreaterThan(whole.z + 0.5);
    expect(cut.z).toBeLessThan(at20.z - 0.5);
  });
});

/** the walk of `walker()`, a bite started at once, `n` inputs into it; a correction at the input `at` into it with the server's velocity `scale` of the model's. */
function correctedBite(n: number, at: number, scale: number, turn = 0): { loop: InputLoop; lines: string[]; vel: number } {
  const { conn, loop, lines } = walker();
  const click = loop.state.tick + 1n;
  loop.setItemUse(true);
  action(conn, true, click - 1n);
  const states: InputLoop['state'][] = [];
  for (let i = 0; i <= at; i++) {
    conn.tick();
    states.push(loop.state);
  }
  const s = states[at]!;
  const c = Math.cos(turn);
  const sn = Math.sin(turn);
  const vel = { x: (s.vel.x * c - s.vel.z * sn) * scale, y: s.vel.y, z: (s.vel.x * sn + s.vel.z * c) * scale };
  conn.receive('correct_player_move_prediction', {
    prediction_type: 'player',
    position: { x: s.pos.x, y: s.pos.y + 1.62, z: s.pos.z },
    delta: vel,
    rotation: { x: 0, y: 0 },
    on_ground: true,
    tick: click + BigInt(at),
  } satisfies CorrectPlayerMovePredictionPacket);
  conn.tick(n - at - 1);
  return { loop, lines, vel: Math.hypot(loop.state.vel.x, loop.state.vel.z) };
}

describe('RF50 3: the server\'s pace in a bite is learnt from a correction in a steady one', () => {
  it('a correction 20 inputs into a bite with the server at 0.944 of the model\'s pace: the bite goes on at the server\'s (before: 0.0216, 0.02 to 0.05 ahead at each correction, a step reached early)', () => {
    const { lines, vel } = correctedBite(32, 20, 0.0204 / 0.0216);
    console.log(`RF50 3: ${lines.filter((l) => l.includes('item use scale')).join('; ')}; vel ${vel.toFixed(5)}`);
    expect(lines.some((l) => /item use scale 0\.17\d\d from now on/.test(l))).toBe(true);
    expect(vel).toBeCloseTo(0.0204, 4);
  });

  it('the next bite starts at the learnt scale', () => {
    const { loop } = correctedBite(32, 20, 0.0204 / 0.0216);
    const conn = (loop as unknown as { conn: FakeConnection }).conn;
    loop.setItemUse(false);
    conn.tick(30);
    const click = loop.state.tick + 1n;
    loop.setItemUse(true);
    action(conn, true, click - 1n);
    conn.tick(25);
    expect(Math.hypot(loop.state.vel.x, loop.state.vel.z)).toBeCloseTo(0.0204, 4);
  });

  it('no lesson from a correction early in a bite, one turned by a wall, one within 1 % or out of the bounds', () => {
    for (const [at, scale, turn] of [
      [6, 0.944, 0],
      [20, 0.944, 0.3],
      [20, 0.995, 0],
      [20, 0.7, 0],
    ] as const) {
      const { lines, vel } = correctedBite(32, at, scale, turn);
      expect(lines.some((l) => l.includes('item use scale')), `${at} ${scale} ${turn}`).toBe(false);
      expect(vel, `${at} ${scale} ${turn}`).toBeCloseTo(0.0216, 4);
    }
  });

  it('the use changes nothing in the step-up: a body in a bite steps onto a half block as a walking one does, later only by its pace (a guard)', () => {
    const step: BlockQuery = {
      solidAt: (_x, y, z) => y < 0 || (y === 0 && z <= -3),
      boxesAt: (_x, y, z) => (y < 0 ? [[0, 0, 0, 1, 1, 1]] : y === 0 && z <= -3 ? [[0, 0, 0, 1, 0.5, 1]] : []),
    };
    const walk = (c: Partial<MoveCommand>): { ticks: number; y: number } => {
      let b = initialBody({ x: 0.5, y: 0, z: 0.5 });
      for (let i = 0; i < 400; i++) {
        b = stepBody(b, { ...IDLE_COMMAND, yaw: 180, forward: 1, ...c }, step).state;
        if (b.pos.y >= 0.5) return { ticks: i + 1, y: b.pos.y };
      }
      return { ticks: -1, y: b.pos.y };
    };
    const plain = walk({});
    const using = walk({ useItem: true });
    const slower = walk({ useItem: true, useScale: PHYSICS.itemUseScale * 0.944 });
    expect(plain.y).toBe(0.5);
    expect(using.y).toBe(0.5);
    expect(slower.y).toBe(0.5);
    expect(using.ticks).toBeGreaterThan(plain.ticks);
    expect(slower.ticks).toBeGreaterThanOrEqual(using.ticks);
  });
});
