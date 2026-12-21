// Track RF51 (Realm check 47): the farm's walks that end `unreachable` without a segment, the use scale learnt over and
// over, the mid-run unload's walk back for a box, the farm's end line in the game chat. On the Realm a run on the
// terraced carrot field logged 35 `goto unreachable without a segment`: each drop sweep's walk one terrace down (every
// way down drops onto farmland), the collect right after it walking to a drop on that terrace again (its own memory,
// another level key), each walk planned two or three times; and a route stand on a redstone machine's wall reached by a
// 139-block walk for one cell, from which no walk led back onto the field.
import { describe, expect, it } from 'vitest';
import type { CorrectPlayerMovePredictionPacket, MovePlayerPacket, PlayerAuthInputPacket, RespawnPacket, Vec3 } from '../../src/connection/types.ts';
import { wireSize } from '../../src/core/style.ts';
import * as collect from '../../src/skills/collect/collect.ts';
import { collectItems, type CollectDeps } from '../../src/skills/collect/collect.ts';
import { isShulkerBox } from '../../src/skills/container/chest.ts';
import * as farmer from '../../src/skills/farm/farmer.ts';
import { FarmTask } from '../../src/skills/farm/farmer.ts';
import { unloadLine } from '../../src/skills/home/logistics.ts';
import { InputLoop, flatWorld, type InputConnection } from '../../src/skills/input/index.ts';
import { PHYSICS } from '../../src/skills/input/physics.ts';
import type { EntityInfo } from '../../src/world/types.ts';
import { farmSim } from './skills/farm-sim.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { fakeHome, item } from './skills/home-fakes.ts';

// (by name: the file also loads on the base, where they are missing, to show the cases failing there)
const LevelWays = (collect as unknown as { LevelWays: new (near?: number) => { note(from: Vec3, to: number): void; shut(from: Vec3, to: number): boolean; size: number } }).LevelWays;

// ---- 1: the farm's walks to another level ---------------------------------------------------------------------------

const carrotAt = (id: number, pos: Vec3): EntityInfo => ({ runtimeId: BigInt(id), uniqueId: BigInt(id), type: 'minecraft:item', item: { name: 'carrot', networkId: 0, count: 1, metadata: 0 }, pos, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 });

/** collect deps with `items` lying round a body at `body`; every walk ends `unreachable` (4 ticks); the walks' options. */
function lower(items: Vec3[], body: Vec3) {
  const entities = new Map<bigint, EntityInfo>();
  items.forEach((p, i) => entities.set(BigInt(i + 1), carrotAt(i + 1, p)));
  const state = { pos: { ...body }, corrections: 0, tick: 0n };
  const walks: object[] = [];
  const deps: CollectDeps = {
    entities: () => entities,
    state: () => state,
    waitTicks: (n) => {
      state.tick += BigInt(n);
      return Promise.resolve();
    },
    goto: (_g, o) => {
      walks.push(o ?? {});
      state.tick += 4n;
      return Promise.resolve({ ok: false, reason: 'unreachable' });
    },
    inventory: { slots: [], room: () => 64, count: () => 0 },
    cancelled: () => false,
  };
  return { deps, walks, state };
}

/** On farmland one terrace up (farmland at -60, its top -59.0625). */
const ON_T2 = { x: 0.5, y: -59.0625, z: 0.5 };

describe('RF51 1: a walk to another level is not made again near where one ended `unreachable`', () => {
  it('levels by height: farmland one terrace up, a drop on farmland and one on a full block one terrace down are one level each (before: the full block\'s drop had the body\'s level, two walks)', async () => {
    expect(collect.floorLevel?.(-59.0625)).toBe(-59);
    expect(collect.floorLevel?.(-60)).toBe(-60);
    expect(collect.itemLevel?.(-59.9375)).toBe(-60); // on farmland at -61 (its top -60.0625)
    expect(collect.itemLevel?.(-59.875)).toBe(-60); // on a full block at -61 (its top -60)
    // (the Realm's two walks at 22:43:25: `above` 0.5625 and 0.625, the drops 0.0625 apart in height)
    const { deps, walks } = lower([{ x: 2.5, y: -59.875, z: 2.5 }, { x: 3.5, y: -59.9375, z: 2.5 }], ON_T2);
    const r = await collectItems(8, 400, deps, { levelSkip: true });
    console.log(`RF51 1 levels: ${walks.length} walks, ${r.skipped} skipped`);
    expect(walks.length).toBe(1);
    expect(r.skipped).toBe(2);
  });

  it('the farm\'s memory: a level an earlier sweep found no walk to is passed over by the collect after it, near where it was learnt (before: one walk, 6 ticks, each collect)', async () => {
    const ways = new LevelWays();
    ways.note({ x: 3.5, y: -59.0625, z: 1.5 }, -60); // the sweep's walk from 3 blocks off
    const near = lower([1, 2, 3].map((i) => ({ x: 0.5 + i, y: -59.9375, z: 2.5 })), ON_T2);
    const r = await collectItems(8, 400, near.deps, { levelSkip: ways as never });
    expect(near.walks.length).toBe(0);
    expect(r.skipped).toBe(3);
    // learnt 20 blocks along the terrace: a way down may be within reach from here, so one walk again (and learnt here)
    const far = new LevelWays();
    far.note({ x: 20.5, y: -59.0625, z: 0.5 }, -60);
    const there = lower([1, 2, 3].map((i) => ({ x: 0.5 + i, y: -59.9375, z: 2.5 })), ON_T2);
    await collectItems(8, 400, there.deps, { levelSkip: far as never });
    expect(there.walks.length).toBe(1);
    expect(far.shut(ON_T2, -60)).toBe(true);
    // the body's own level is never shut
    far.note(ON_T2, -59);
    expect(far.shut(ON_T2, -59)).toBe(false);
  });

  it('the farm\'s pickups neither dig nor take a fall that hurts, and share the sweeps\' memory (before: three plans a walk: plain, digging the terraces up to 12 blocks, the falls that hurt)', () => {
    const s = farmSim(flatGen(), { x: 0.5, y: -60, z: 0.5 }, true, false);
    const f = new FarmTask(s.deps);
    const o = (f as unknown as { pickups(): Record<string, unknown> }).pickups();
    expect(o.digWay).toBe(false);
    expect(o.hurtFalls).toBe(false);
    expect(o.levelSkip).toBeInstanceOf(LevelWays);
    // the collect passes it on to each walk
    return (async () => {
      const { deps, walks } = lower([{ x: 2.5, y: -59.9375, z: 2.5 }], ON_T2);
      await collectItems(8, 400, deps, { levelSkip: true, digWay: false, hurtFalls: false } as never);
      expect(walks[0]).toMatchObject({ digWay: false, hurtFalls: false });
    })();
  });

  it('a drop sweep from a terrace no walk leaves without a drop onto farmland: one walk, no fall that hurts, and the collect after it passes the level over (before: the collect walked again)', async () => {
    // T1 farmland at -61 x -6..9, z -6..9; T2 one up at -60 on x 0..3, z 0..3 inside it: every way down lands on
    // farmland
    const w = flatGen();
    w.fill({ x: -6, y: -61, z: -6 }, { x: 9, y: -61, z: 9 }, 'farmland', { moisturized_amount: 7 });
    w.fill({ x: 0, y: -60, z: 0 }, { x: 3, y: -60, z: 3 }, 'farmland', { moisturized_amount: 7 });
    const s = farmSim(w, { x: 1.5, y: -59.0625, z: 1.5 }, true, false);
    const ents = new Map<bigint, EntityInfo>();
    for (let i = 1; i <= 4; i++) ents.set(BigInt(i), carrotAt(i, { x: 5.5, y: -59.9375, z: i - 0.5 }));
    (s.deps.world as { entities?: Map<bigint, EntityInfo> }).entities = ents;
    const opts: object[] = [];
    const goto = s.deps.skills.goto.bind(s.deps.skills);
    let failed = 0;
    s.deps.skills.goto = async (g, o) => {
      opts.push(o ?? {});
      const r = await goto(g, o);
      if (!r.ok) failed++;
      return r;
    };
    const f = new FarmTask(s.deps);
    const t = f as unknown as { gen: number; sweepDrops(gen: number, origin: Vec3, r: number): Promise<number>; pickups(): { levelSkip: { shut(from: Vec3, to: number): boolean } } };
    await t.sweepDrops(t.gen, { x: 1.5, y: -59.0625, z: 1.5 }, 8);
    console.log(`RF51 1 sweep: ${opts.length} walks, ${failed} unreachable; ${s.log.filter((l) => l.includes('sweep of')).join('; ')}`);
    expect(failed).toBe(1);
    expect(opts[0]).toMatchObject({ avoidFarmlandDrops: true, digWay: false, hurtFalls: false });
    expect(t.pickups().levelSkip.shut?.(s.pos, -60)).toBe(true);
  });

  it('a route stand only the long bound reaches gives way to a stand on the farmland within the cheap one (before: a walk of about 80 blocks round a wall for one cell, as the Realm\'s 139 to a machine\'s wall)', async () => {
    // a field of young carrots, x 0..4, z -2..10; its east column under a row of logs at head height (no stand there,
    // as the Realm's x 239), one ripe carrot in it; a wall 3 high east of it (x 5) along z -30..40 and a ledge one up
    // east of the wall (x 6): stands there reach the ripe cell and cost no farmland in the route's score, but the walk
    // to them goes round the wall's end
    const w = flatGen();
    w.fill({ x: 0, y: -61, z: -2 }, { x: 4, y: -61, z: 10 }, 'farmland', { moisturized_amount: 7 });
    w.fill({ x: 0, y: -60, z: -2 }, { x: 4, y: -60, z: 10 }, 'carrots', { growth: 3 });
    w.fill({ x: 4, y: -59, z: -30 }, { x: 4, y: -59, z: 40 }, 'oak_log');
    w.fill({ x: 5, y: -60, z: -30 }, { x: 5, y: -58, z: 40 }, 'stone');
    w.fill({ x: 6, y: -60, z: -30 }, { x: 6, y: -60, z: 40 }, 'stone');
    w.put(4, -60, 4, 'carrots', { growth: 7 });
    const s = farmSim(w, { x: -3.5, y: -60, z: 4.5 }, true, false);
    let east = -Infinity;
    const goto = s.deps.skills.goto.bind(s.deps.skills);
    s.deps.skills.goto = async (g, o) => {
      const r = await goto(g, o);
      east = Math.max(east, s.pos.x);
      return r;
    };
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 2.5, y: -60, z: 4.5 }, radius: 8, follow: true, route: true, maxRounds: 20, say: (m) => s.said.push(m) });
    const st = f.stats as unknown as Record<string, number>;
    console.log(`RF51 1 stand: ${end}, harvested ${st.harvested}, walked ${Math.round(st.walked ?? 0)} blocks, east-most ${east}, other stands ${st.otherStands}; ${s.log.filter((l) => l.includes('reaches its cells')).join('; ')}`);
    expect(end).toBe('done');
    expect(st.harvested).toBe(1);
    expect(east).toBeLessThan(5);
    expect(st.walked).toBeLessThan(30);
    expect(st.otherStands).toBe(1);
  });
});

// ---- 2: the use scale settles -------------------------------------------------------------------------------------

/** A Connection stand-in driven by the test (as rf50.test.ts). */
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

const action = (conn: FakeConnection, on: boolean, tick: bigint): void => conn.receive('set_entity_data', { runtime_entity_id: 7n, metadata: [{ key: 'flags', value: { action: on } }], tick });

/**
 * One session walking forward (the sprint key held), a bite per reading: a correction 20 inputs into it shows the server
 * at the reading's scale (the server's pace over the model's, as the model moves at its scale then). The lesson lines.
 */
function bites(readings: number[]): { lines: string[]; scale: number | undefined; vel: number } {
  const conn = new FakeConnection();
  const lines: string[] = [];
  const log = { debug: () => {}, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m), child: () => log } as never;
  const loop = new InputLoop(conn, { world: flatWorld(), logger: log });
  loop.start();
  conn.spawn();
  conn.tick(2);
  loop.setCommand({ forward: 1, sprint: true });
  conn.tick(12);
  const now = (): number => (loop as unknown as { useScale?: number }).useScale ?? PHYSICS.itemUseScale;
  let vel = 0;
  for (const reading of readings) {
    const click = loop.state.tick + 1n;
    loop.setItemUse(true);
    action(conn, true, click - 1n);
    let s = loop.state;
    for (let i = 0; i <= 20; i++) {
      conn.tick();
      s = loop.state;
    }
    const k = reading / now();
    conn.receive('correct_player_move_prediction', {
      prediction_type: 'player',
      position: { x: s.pos.x, y: s.pos.y + 1.62, z: s.pos.z },
      delta: { x: s.vel.x * k, y: s.vel.y, z: s.vel.z * k },
      rotation: { x: 0, y: 0 },
      on_ground: true,
      tick: click + 20n,
    } satisfies CorrectPlayerMovePredictionPacket);
    conn.tick(8);
    vel = Math.hypot(loop.state.vel.x, loop.state.vel.z);
    loop.setItemUse(false);
    conn.tick(2);
    action(conn, false, loop.state.tick - 1n);
    conn.tick(30);
  }
  loop.stop?.();
  return { lines: lines.filter((l) => l.includes('item use scale')), scale: (loop as unknown as { useScale?: number }).useScale, vel };
}

describe('RF51 2: the item use scale settles on the readings\' mean', () => {
  it('the Realm\'s three readings in 4 minutes (0.1735, 0.1708, 0.1734): one lesson line, the scale their mean (before: three lines, the last reading alone)', () => {
    const r = bites([0.1735, 0.1708, 0.1734]);
    console.log(`RF51 2 settle: ${r.lines.join('; ')}; scale ${r.scale?.toFixed(5)}`);
    expect(r.lines).toHaveLength(1);
    expect(r.lines[0]).toMatch(/item use scale 0\.1735 from now on \(was 0\.1833\)/);
    expect(r.scale).toBeCloseTo((0.1735 + 0.1708 + 0.1734) / 3, 4);
  });

  it('a reading that moves the mean 1 % or more is said (the mean of 2 readings)', () => {
    const r = bites([0.1735, 0.165]);
    expect(r.lines).toHaveLength(2);
    expect(r.lines[1]).toMatch(/item use scale 0\.169\d from now on \(was 0\.1735, the mean of 2 readings\)/);
  });

  it('no lesson from a first reading within 1 % of the model\'s (as before)', () => {
    const r = bites([0.1825]);
    expect(r.lines).toHaveLength(0);
    expect(r.scale).toBeUndefined();
  });
});

// ---- 3: the box before the walk with a full hotbar ------------------------------------------------------------------

const never = () => false;
const box = () => item('undyed_shulker_box', 1);

describe('RF51 3: a full hotbar takes the box before the walk into the main inventory', () => {
  it('a mid-run unload with one slot free and a full hotbar: the box from the chest of spares first, no walk back to it after the deposit (before: `no free hotbar slot`, out to the far chest, back for the box and out again)', async () => {
    const h = fakeHome({
      containers: {
        '-3,0,0': { kind: 'chest', items: [box(), box(), box()] }, // the chest of spares, by home
        '40,0,0': { kind: 'chest', items: Array.from({ length: 14 }, () => item('carrot')), size: 54 }, // the field's chest
      },
      // the hotbar full (a pickaxe and carrots), one main slot free: the farm's trip home with a full inventory
      inv: [item('iron_pickaxe', 1), ...Array.from({ length: 34 }, () => item('carrot'))],
      freshWindow: true,
    });
    h.settings.set('throwawayMin', '0');
    h.settings.set('homeChestRadius', '48');
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    h.calls.length = 0;
    const r = await h.logistics.unload(never);
    const walks = h.calls.filter((c) => c.startsWith('goto '));
    const blocks = walks.reduce((a, c, i) => a + Math.abs(Number(c.slice(5).split(',')[0]) - (i === 0 ? 0 : Number(walks[i - 1]!.slice(5).split(',')[0]))), 0);
    console.log(`RF51 3: ${walks.join(', ')} (${blocks} blocks along x); ${h.calls.filter((c) => c.startsWith('move ')).join(', ')}; ${unloadLine(r)}`);
    expect(r.boxed).toEqual([expect.objectContaining({ item: 'carrot', stacks: 27, chest: 'double chest 40 0 0', from: 'my inventory' })]);
    expect(walks[0]).toBe('goto -3,0,0');
    expect(walks.slice(walks.indexOf('goto 40,0,0'))).not.toContain('goto -3,0,0');
    // the box moved into the hotbar at the chest (a hotbar stack out first) before its takes
    expect(h.calls.filter((c) => c.startsWith('move '))).toEqual([expect.stringMatching(/^move [0-8] -> (9|[1-3]\d)$/), expect.stringMatching(/^move (9|[1-3]\d) -> [0-8]$/)]);
    expect(h.boxes.get('-3,0,0')!.slots.filter((x) => x && isShulkerBox(x.name))).toHaveLength(2);
    expect(h.inv.some((x) => x && isShulkerBox(x.name))).toBe(false);
  });

  it('as on bds-home: a single far chest with room for 13 stacks, the chest of spares taking the rest; the box swapped into the full hotbar by one request (before the swap: `the box is not in the hotbar`, the box carried back)', async () => {
    const h = fakeHome({
      containers: {
        '-3,0,0': { kind: 'chest', items: [box(), box(), box()] },
        '40,0,0': { kind: 'chest', items: Array.from({ length: 14 }, () => item('carrot')) },
      },
      inv: [item('iron_pickaxe', 1), ...Array.from({ length: 34 }, () => item('carrot'))],
      freshWindow: true,
      swap: true,
    });
    h.settings.set('throwawayMin', '0');
    h.settings.set('homeChestRadius', '48');
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    h.calls.length = 0;
    const r = await h.logistics.unload(never);
    const walks = h.calls.filter((c) => c.startsWith('goto '));
    console.log(`RF51 3 single: ${walks.join(', ')}; ${h.calls.filter((c) => /^(move|swap) /.test(c)).join(', ')}; ${unloadLine(r)}`);
    expect(walks[0]).toBe('goto -3,0,0');
    expect(h.calls.some((c) => /^swap \d+ <-> [0-8]$/.test(c))).toBe(true);
    // a fill step (27 carried stacks into the box) stores it in the far chest; no walk back to the chest of spares
    expect(unloadLine(r)).toMatch(/boxed 1 full box of carrot into chest 40 0 0/);
    expect(h.boxes.get('40,0,0')!.slots.filter((x) => x && isShulkerBox(x.name))).toHaveLength(1);
    expect(walks.slice(walks.indexOf('goto 40,0,0'))).not.toContain('goto -3,0,0');
    expect(h.inv.some((x) => x && isShulkerBox(x.name))).toBe(false);
  });

  it('with no slot free nothing is taken before the walk (as before)', async () => {
    const h = fakeHome({
      containers: {
        '-3,0,0': { kind: 'chest', items: [box(), box(), box()] },
        '40,0,0': { kind: 'chest', items: Array.from({ length: 14 }, () => item('carrot')), size: 54 },
      },
      inv: [item('iron_pickaxe', 1), ...Array.from({ length: 35 }, () => item('carrot'))],
      freshWindow: true,
    });
    h.settings.set('throwawayMin', '0');
    h.settings.set('homeChestRadius', '48');
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    h.calls.length = 0;
    await h.logistics.unload(never);
    expect(h.calls.find((c) => c.startsWith('goto '))).toBe('goto 40,0,0');
  });
});

// ---- 4: the farm's end line in the game chat ------------------------------------------------------------------------

const SOIL = -61;

/** A flat field of `wide` x `rows` ripe carrots on farmland at SOIL (x 0.., z 0..). */
function field(wide: number, rows: number): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: SOIL, z: 0 }, { x: wide - 1, y: SOIL, z: rows - 1 }, 'farmland', { moisturized_amount: 7 });
  for (let z = 0; z < rows; z++) for (let x = 0; x < wide; x++) w.put(x, SOIL + 1, z, 'carrots', { growth: 7 });
  return w;
}

describe('RF51 4: the farm\'s end line in the game chat stays short', () => {
  it('a done line of 120 bytes or so: its head and the counts in chat, the whole line for the panel and the log (before: the whole line, 124 bytes on the Realm\'s demo field)', async () => {
    const w = field(6, 6);
    const chest = { x: 2, y: SOIL + 1, z: -4 };
    w.put(chest.x, chest.y, chest.z, 'chest');
    const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, true, false, chest);
    const f = new FarmTask(s.deps);
    expect(await f.start({ center: { x: 3.5, y: -60, z: 3.5 }, radius: 5, follow: true, route: true, maxRounds: 50, say: (m) => s.said.push(m) })).toBe('done');
    const full = f.endLine();
    const short = f.endShort();
    console.log(`RF51 4: ${wireSize(full)} bytes \`${full}\` -> ${wireSize(short)} bytes \`${short}\``);
    expect(full).toMatch(/^farm: done, nothing left to harvest or plant: 36 farmland, none empty; 36 harvested, 36 planted, 0 bone meal, \d+ deposit trips?/);
    expect(short).toBe('farm: done: 36 farmland, none empty; 36 harvested, 36 planted');
    expect(wireSize(short)).toBeLessThanOrEqual(80);
    // the Realm's demo line
    f.endLine = () => 'farm: done, nothing left to harvest or plant: 360 farmland, none empty; 4 harvested, 4 planted, 0 bone meal, 2 deposit trips';
    expect(wireSize(f.endLine())).toBe(124);
    expect(f.endShort()).toBe('farm: done: 36 farmland, none empty; 36 harvested, 36 planted');
  });

  it('a line that fits is said whole; a stop\'s reason is kept within 160 bytes (as before)', () => {
    const w = field(2, 2);
    const s = farmSim(w, { x: 0.5, y: -60, z: -1.5 }, true, false);
    const f = new FarmTask(s.deps);
    f.endLine = () => 'farm: stopped; 2 harvested, 2 planted, 0 bone meal, 0 deposit trips';
    expect(f.endShort()).toBe('farm: stopped; 2 harvested, 2 planted, 0 bone meal, 0 deposit trips');
    expect((farmer as unknown as { FARM_CHAT_BYTES?: number }).FARM_CHAT_BYTES).toBe(80);
  });
});
