// Track RF46 (Realm check 43): the bites' corrections, the farm's end stash, the unload trip's route and words, the farm's
// start line. On the Realm a farm run with the food held off its slot had 33 of 34 corrections within 3 s of a bite, 15
// of them over 0.3, the server always ahead: the model slowed the body from the click for bites the server had not
// started (12 of 13 first clicks dropped, each a tick after the switch to the food's slot); the run ended 65 blocks from
// home with 206 carrots over the keep and no line (its chests stood 26 to 30 off the start); a trip home walked home, out
// to the field's chest, back to the chest of spares for a tidy's box and out again; `!unload` said `kept 64 carrot` with
// 127 carried in a 383-character line and left the bot 23 off home; run 2 said `0 to plant` with 3 lost cells due.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { unstashedWhy } from '../../src/chat/commands-farm.ts';
import { wireSize } from '../../src/core/style.ts';
import type { CorrectPlayerMovePredictionPacket, MovePlayerPacket, PlayerAuthInputPacket, RespawnPacket, Vec3 } from '../../src/connection/types.ts';
import { isShulkerBox } from '../../src/skills/container/chest.ts';
import { FarmTask, type FarmChestRecord } from '../../src/skills/farm/farmer.ts';
import { unloadLine, unloadShort, UNLOAD_SHORT_BYTES, type UnloadReport } from '../../src/skills/home/logistics.ts';
import { InputLoop, flatWorld, type InputConnection, type InputLoopEvent } from '../../src/skills/input/index.ts';
import { USE_CONFIRM_TICKS } from '../../src/skills/input/inputLoop.ts';
import { EatController } from '../../src/skills/survival/eat.ts';
import { FarmlandMemory } from '../../src/world/cache/farmland.ts';
import type { ItemStack } from '../../src/world/types.ts';
import { farmSim } from './skills/farm-sim.ts';
import { fakeHome, item } from './skills/home-fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';

// ---- 1: the bite's slowdown waits for the server's start ------------------------------------------------------------

/** A Connection stand-in driven by the test (as rf43-eat.test.ts). */
class FakeConnection implements InputConnection {
  runtimeId = 7n;
  spawnPosition: Vec3 | undefined = { x: 0.5, y: -58.38, z: 0.5 };
  sent: PlayerAuthInputPacket[] = [];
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
  queue(_name: 'player_auth_input', p: PlayerAuthInputPacket): void {
    this.sent.push(p);
  }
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

function setup(): { conn: FakeConnection; loop: InputLoop; events: InputLoopEvent[] } {
  const conn = new FakeConnection();
  const loop = new InputLoop(conn, { world: flatWorld() });
  const events: InputLoopEvent[] = [];
  loop.onEvent((e) => events.push(e));
  loop.start();
  conn.spawn();
  conn.tick(2); // settle on the ground
  loop.setCommand({ forward: 1 });
  conn.tick(10);
  return { conn, loop, events };
}

/** the own `action` flag (an item in use) on a packet of input `tick`. */
const action = (conn: FakeConnection, on: boolean, tick: bigint): void => conn.receive('set_entity_data', { runtime_entity_id: 7n, metadata: [{ key: 'flags', value: { action: on } }], tick });

/** z after each of `n` inputs of a walk with no bite. */
function plainZ(n: number): number[] {
  const { conn, loop } = setup();
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    conn.tick();
    out.push(loop.state.pos.z);
  }
  return out;
}

/** z after each of `n` inputs of a bite the server started at its click (the body slowed from the click on). */
function startedZ(n: number): { z: number[]; vel: Vec3[]; pos: Vec3[] } {
  const { conn, loop } = setup();
  const click = loop.state.tick + 1n;
  loop.setItemUse(true);
  action(conn, true, click);
  const z: number[] = [];
  const vel: Vec3[] = [];
  const pos: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    conn.tick();
    z.push(loop.state.pos.z);
    vel.push(loop.state.vel);
    pos.push(loop.state.pos);
  }
  return { z, vel, pos };
}

describe('RF46 1: the model slows the body for a bite only once the server started it', () => {
  it('pending: the body walks on at its pace (before: slowed from the click, 0.7 behind the server for a bite it dropped)', () => {
    const { conn, loop } = setup();
    const plain = plainZ(USE_CONFIRM_TICKS + 2);
    loop.setItemUse(true);
    for (let i = 0; i < USE_CONFIRM_TICKS + 2; i++) {
      conn.tick();
      expect(loop.state.pos.z, `input ${i}`).toBeCloseTo(plain[i]!, 6);
    }
    expect(loop.itemUseState).toBe('refused');
    expect(loop.state.corrections).toBe(0);
  });

  it('refused by its flag: nothing to take back (replayed 0), the walk as if no bite was clicked', () => {
    const { conn, loop, events } = setup();
    const click = loop.state.tick + 1n;
    loop.setItemUse(true);
    conn.tick(3);
    action(conn, false, click);
    expect(loop.itemUseState).toBe('refused');
    const ev = events.find((e) => e.kind === 'use');
    expect(ev?.kind === 'use' ? ev.replayed : undefined).toBe(0);
    conn.tick(5);
    expect(loop.state.pos.z).toBeCloseTo(plainZ(8)[7]!, 6);
  });

  it('started 2 inputs after the click: the inputs since the click re-simulated slowed, as if slowed from the click', () => {
    const { conn, loop, events } = setup();
    const click = loop.state.tick + 1n;
    loop.setItemUse(true);
    conn.tick(2);
    action(conn, true, click + 1n);
    expect(loop.itemUseState).toBe('using');
    const ev = events.find((e) => e.kind === 'use');
    expect(ev?.kind === 'use' ? ev.replayed : undefined).toBe(2);
    conn.tick(6);
    expect(loop.state.pos.z).toBeCloseTo(startedZ(8).z[7]!, 6);
    expect(loop.state.pos.z).toBeLessThan(plainZ(8)[7]! - 0.5);
  });

  it('a start that comes after the confirmation window ran out is the start all the same (before: ignored, the model ahead of the server)', () => {
    const { conn, loop } = setup();
    const click = loop.state.tick + 1n;
    loop.setItemUse(true);
    conn.tick(USE_CONFIRM_TICKS + 2);
    expect(loop.itemUseState).toBe('refused');
    action(conn, true, click + 2n);
    expect(loop.itemUseState).toBe('using');
    conn.tick(2);
    expect(loop.state.pos.z).toBeCloseTo(startedZ(USE_CONFIRM_TICKS + 4).z[USE_CONFIRM_TICKS + 3]!, 6);
  });

  it('a correction while the bite is pending is kept: the start re-simulates only the inputs after it (the server state holds its own use)', () => {
    const ref = startedZ(8);
    const { conn, loop } = setup();
    const click = loop.state.tick + 1n;
    loop.setItemUse(true);
    conn.tick(3); // inputs click, click+1, click+2
    // the server's state after click+1: 0.25 behind the slowed walk's, at its pace
    const s = ref.pos[1]!;
    conn.receive('correct_player_move_prediction', {
      prediction_type: 'player',
      position: { x: s.x, y: s.y + 1.62, z: s.z - 0.25 },
      delta: ref.vel[1]!,
      rotation: { x: 0, y: 0 },
      on_ground: true,
      tick: click + 1n,
    } satisfies CorrectPlayerMovePredictionPacket);
    action(conn, true, click + 1n);
    conn.tick(5);
    expect(loop.state.pos.z).toBeCloseTo(ref.z[7]! - 0.25, 5);
  });

  it('the eater lets the bite go before the server says it started: only the inputs it held are slowed', () => {
    const { conn, loop } = setup();
    const click = loop.state.tick + 1n;
    loop.setItemUse(true);
    conn.tick(3);
    loop.setItemUse(false);
    conn.tick(1);
    action(conn, true, click + 1n);
    conn.tick(4);
    // 3 inputs slowed, then the walk's pace again: behind a plain walk, ahead of one slowed throughout
    expect(loop.state.pos.z).toBeLessThan(plainZ(8)[7]! - 0.1);
    expect(loop.state.pos.z).toBeGreaterThan(startedZ(8).z[7]! + 0.1);
  });
});

describe('RF46 1: the eater clicks CLICK_AFTER_SWITCH inputs after a switch to the food', () => {
  function eater(selected: number) {
    let tick = 0;
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[0] = { name: 'wheat_seeds', networkId: 2, count: 10, metadata: 0 };
    slots[1] = { name: 'carrot', networkId: 1, count: 32, metadata: 0 };
    const self = { food: 10, health: 20 };
    const marks: string[] = [];
    let state: 'idle' | 'pending' | 'using' | 'refused' | 'ended' = 'idle';
    let clickAt = -1;
    const loop = {
      state: {
        pos: { x: 0, y: 0, z: 0 },
        ready: true,
        get tick() {
          return BigInt(tick);
        },
      },
      waitTicks: (n: number) => {
        tick += n;
        if (clickAt >= 0 && tick - clickAt >= 1 && state === 'pending') state = 'using';
        if (clickAt >= 0 && tick - clickAt >= 32 && state === 'using') {
          self.food = 13;
          slots[1] = { ...slots[1]!, count: 31 };
          state = 'ended';
        }
        return Promise.resolve();
      },
      setItemUse: (on: boolean) => {
        if (on) {
          clickAt = tick;
          state = 'pending';
        }
      },
      get itemUseState() {
        return state;
      },
    };
    const inventory = { slots, selected, rawItem: () => undefined };
    const e = new EatController({
      loop,
      inventory,
      self,
      hotbar: {
        select: (s) => {
          inventory.selected = s;
          return marks.push(`select ${s} at ${tick}`) > 0;
        },
        rawItem: () => undefined,
      },
      source: { queue: (name) => marks.push(`${name} at ${tick}`) },
    });
    return { e, marks };
  }

  it('a switch from another slot: the click 3 inputs after it (before: 1, dropped by the server now and then)', async () => {
    const { e, marks } = eater(0);
    const r = await e.eat({ force: true });
    expect(r.ok).toBe(true);
    const sel = marks.find((m) => m.startsWith('select 1'))!;
    const click = marks.find((m) => m.startsWith('inventory_transaction'))!;
    const at = (m: string): number => Number(/at (\d+)$/.exec(m)![1]);
    expect(at(click) - at(sel)).toBeGreaterThanOrEqual(3);
  });

  it('the food held already: the click at once', async () => {
    const { e, marks } = eater(1);
    const r = await e.eat({ force: true });
    expect(r.ok).toBe(true);
    expect(marks[0]).toBe('inventory_transaction at 0');
  });
});

// ---- 2: the farm's end stash ---------------------------------------------------------------------------------------

const SOIL = -61;

/** A flat field of `wide` x `rows` ripe carrots on farmland at SOIL (x 0.., z 0..). */
function field(wide: number, rows: number): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: SOIL, z: 0 }, { x: wide - 1, y: SOIL, z: rows - 1 }, 'farmland', { moisturized_amount: 7 });
  for (let z = 0; z < rows; z++) for (let x = 0; x < wide; x++) w.put(x, SOIL + 1, z, 'carrots', { growth: 7 });
  return w;
}

const record = (p: Vec3, o: Partial<FarmChestRecord> = {}): FarmChestRecord => ({ x: p.x, y: p.y, z: p.z, kind: 'chest', size: 27, free: 20, contents: { carrot: 64 }, room: {}, ...o });

/** a chest memory stand-in: the records within `radius` (level) of `origin`. */
const memoryOf = (records: FarmChestRecord[]) => ({ near: (o: Vec3, r: number) => records.filter((c) => Math.hypot(c.x + 0.5 - o.x, c.z + 0.5 - o.z) <= r) });

describe("RF46 2: the end's stash takes a chest near the field, or says why not and what comes next", () => {
  // the field 6 x 6 at x 0..5, z 0..5, scanned from its centre with radius 3: findChest looks 19 round the centre
  const CENTER = { x: 3, y: -60, z: 3 };
  const START = { x: 2.5, y: -60, z: -1.5 };
  // 16 and 16 off the field's corner (the box's own corner): out of findChest's look, within FIELD_CHEST_NEAR of the field
  const FAR = { x: 21, y: SOIL + 1, z: 21 };

  it('a chest the chest memory knows near the field: the seeds over the keep go there (before: no chest, nothing stored, nothing said)', async () => {
    const w = field(6, 6);
    w.put(FAR.x, FAR.y, FAR.z, 'chest');
    const s = farmSim(w, START, true, false, FAR);
    s.deps.chests = () => memoryOf([record(FAR), record({ x: 60, y: FAR.y, z: 60 })]);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: CENTER, radius: 3, follow: true, route: true, stash: true, maxRounds: 50, say: (m) => s.said.push(m) });
    console.log(`RF46 2 stash: ${end}; ${f.endLine()}; ${s.log.filter((l) => l.includes('using the chest')).join(' | ')}; chest ${JSON.stringify([...s.chest])}`);
    expect(end).toBe('done');
    expect(s.log).toContain(`farm: using the chest at ${FAR.x} ${FAR.y} ${FAR.z} for the seeds left (a known one near the field)`);
    expect(s.chest.get('carrot') ?? 0).toBeGreaterThan(0);
    expect(f.unstashed).toBeUndefined();
  });

  it("a chest the run's trip home stored in, near the field: the stash goes there", async () => {
    const w = field(6, 6);
    w.put(FAR.x, FAR.y, FAR.z, 'chest');
    const s = farmSim(w, START, true, true, FAR); // the inventory full: the first step is a trip home (no chest in view)
    s.deps.chests = () => memoryOf([]);
    let trips = 0;
    s.deps.tripHome = () => {
      trips++;
      const before = s.inv.freeSlots().length;
      const stored: Record<string, number> = {};
      s.inv.slots.forEach((i, j) => {
        if (i?.name !== 'carrot' || j === 1) return;
        stored.carrot = (stored.carrot ?? 0) + i.count;
        s.inv.slots[j] = null;
      });
      return Promise.resolve({ ok: true, stored, into: [{ name: 'carrot', to: `double chest ${FAR.x} ${FAR.y} ${FAR.z}` }], freeBefore: before, freeAfter: s.inv.freeSlots().length, back: true, ms: 1000 });
    };
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: CENTER, radius: 3, follow: true, route: true, stash: true, maxRounds: 50, say: (m) => s.said.push(m) });
    console.log(`RF46 2 stored in: ${end}; trips ${trips}; ${s.log.filter((l) => l.includes('using the chest')).join(' | ')}`);
    expect(end).toBe('done');
    expect(trips).toBeGreaterThanOrEqual(1);
    expect(s.log).toContain(`farm: using the chest at ${FAR.x} ${FAR.y} ${FAR.z} for the seeds left (stored in this run)`);
    expect(s.chest.get('carrot') ?? 0).toBeGreaterThan(0);
  });

  it('no chest near the field: said with what comes next; `walk` leaves the count for the caller (before: nothing said)', async () => {
    for (const [after, tail] of [
      ['walk', '; I take them home'],
      ['chore', '; the home chore stores them'],
      ['far', '; home is too far to walk them there (!home go)'],
      [undefined, ''],
    ] as const) {
      const w = field(6, 6);
      const s = farmSim(w, START, true, false, FAR);
      // one remembered far off, one full with no room for carrots: neither taken
      s.deps.chests = () => memoryOf([record({ x: 60, y: FAR.y, z: 60 }), record({ x: 8, y: FAR.y, z: 8 }, { free: 0, room: { wheat: 10 } })]);
      const f = new FarmTask(s.deps);
      const end = await f.start({ center: CENTER, radius: 3, follow: true, route: true, stash: true, maxRounds: 50, say: (m) => s.said.push(m), afterStash: () => after });
      expect(end).toBe('done');
      const line = s.said.find((l) => l.includes('over what I keep not stored'));
      expect(line, String(after)).toBe(`farm: ${f.unstashed!.carrot} carrot over what I keep not stored: no chest near the field${tail}`);
      expect(f.unstashed!.carrot).toBeGreaterThan(0);
    }
    expect(unstashedWhy({ carrot: 206, wheat_seeds: 12 })).toBe('farm: 206 carrot, 12 wheat_seeds to store at home');
  });
});

// ---- 4: run 2's start line counts the cells to till ----------------------------------------------------------------

describe('RF46 4: the start line counts the cells to till and plant again', () => {
  it('a run after cells were lost: `N to plant (N to till first)` (before: `0 to plant`)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf46-'));
    try {
      const w = field(7, 7);
      w.put(2, SOIL + 1, -4, 'chest');
      const known = new FarmlandMemory({ dir });
      const runOnce = async () => {
        const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, true, false, { x: 2, y: SOIL + 1, z: -4 });
        s.deps.known = () => known;
        const f = new FarmTask(s.deps);
        const end = await f.start({ center: { x: 3.5, y: -60, z: 3.5 }, radius: 8, follow: true, route: true, maxRounds: 80, say: (m) => s.said.push(m) });
        return { s, f, end };
      };
      expect((await runOnce()).end).toBe('done');
      for (const [x, z] of [
        [0, 0],
        [3, 3],
        [6, 2],
      ] as const) {
        w.set(x, SOIL + 1, z, 'air');
        w.set(x, SOIL, z, 'dirt');
      }
      const r2 = await runOnce();
      const head = r2.s.said.find((l) => l.startsWith('farm: field of '));
      console.log(`RF46 4: ${head}`);
      expect(r2.end).toBe('done');
      expect(head).toMatch(/: 3 to plant \(3 to till first\), /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---- 3: the unload ------------------------------------------------------------------------------------------------

const never = () => false;
const box = () => item('undyed_shulker_box', 1);

describe("RF46 3: the unload takes a tidy step's box before the walk, puts back what the box did not hold, says it short", () => {
  it('a deposit that leaves 27 full stacks at a far chest: the empty box is taken at home first, one walk out (before: out, back home for the box, out again)', async () => {
    const h = fakeHome({
      containers: {
        '-3,0,0': { kind: 'chest', items: [box(), box(), box()] }, // the chest of spares, by home
        '40,0,0': { kind: 'chest', items: Array.from({ length: 26 }, () => item('sand')) }, // the far chest of sand
      },
      inv: [item('iron_pickaxe', 1), item('sand')],
    });
    h.settings.set('throwawayMin', '0');
    h.settings.set('homeChestRadius', '48');
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    h.calls.length = 0;
    const r = await h.logistics.unload(never);
    const walks = h.calls.filter((c) => c.startsWith('goto '));
    console.log(`RF46 3 spare first: ${walks.join(', ')}; ${unloadLine(r)}`);
    expect(r.ok).toBe(true);
    expect(r.boxed).toEqual([expect.objectContaining({ item: 'sand', stacks: 27, chest: 'chest 40 0 0', from: 'my inventory' })]);
    expect(walks[0]).toBe('goto -3,0,0');
    expect(walks.slice(walks.indexOf('goto 40,0,0'))).not.toContain('goto -3,0,0');
    expect(h.boxes.get('-3,0,0')!.slots.filter((x) => x && isShulkerBox(x.name))).toHaveLength(2);
    expect(h.inv.some((x) => x && isShulkerBox(x.name))).toBe(false);
  });

  it('the spare chest as far from the bot as the far chest, or close to it: no box taken first', async () => {
    const h = fakeHome({
      containers: {
        '-3,0,0': { kind: 'chest', items: [box(), box(), box()] },
        '6,0,0': { kind: 'chest', items: Array.from({ length: 26 }, () => item('sand')) }, // 9 from the spares
      },
      inv: [item('iron_pickaxe', 1), item('sand')],
    });
    h.settings.set('throwawayMin', '0');
    await h.logistics.scan(never);
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    h.calls.length = 0;
    const r = await h.logistics.unload(never);
    expect(r.boxed).toEqual([expect.objectContaining({ item: 'sand', stacks: 27, from: 'chest -3 0 0' })]);
    expect(h.calls.find((c) => c.startsWith('goto '))).toBe('goto 6,0,0');
  });

  it("a tidy step's take the box did not hold goes back into the chest; the line's kept count is what is carried (before: 127 carried, `kept 64 cobblestone`)", async () => {
    const h = fakeHome({
      containers: {
        '3,0,0': { kind: 'chest', items: Array.from({ length: 30 }, () => item('cobblestone')), size: 54 },
        '-3,0,0': { kind: 'chest', items: [box(), box(), box()] },
      },
      inv: [item('iron_pickaxe', 1), item('cobblestone', 63)],
    });
    h.settings.set('throwawayMin', '64');
    await h.logistics.scan(never);
    const r = await h.logistics.unload(never);
    const carried = h.inv.reduce((a, x) => a + (x?.name === 'cobblestone' ? x.count : 0), 0);
    console.log(`RF46 3 tidy rest: carried ${carried}; ${unloadLine(r)}`);
    expect(r.boxed).toHaveLength(1);
    expect(carried).toBe(63);
    expect(r.unstored).toBeUndefined();
    expect(unloadLine(r)).toContain('kept 63 cobblestone');
  });

  it(`unloadShort: the whole line when it fits ${UNLOAD_SHORT_BYTES} bytes, else counts; the stored nothing named`, () => {
    const rep: UnloadReport = { ok: true, moved: [{ name: 'carrot', count: 64, to: 'double chest 350 66 -31' }], kept: [], left: [], boxes: 0, emptied: 0, chests: 1, requests: 2, shared: 2, ms: 1 };
    expect(unloadShort(rep)).toBe(unloadLine(rep));
    // the Realm's: 4 stacks, a tidy box, 17 kinds kept (383 characters in the game)
    const kinds = ['cobblestone', 'carrot', 'wheat_seeds', 'gunpowder', 'bow', 'diamond_pickaxe', 'iron_shovel', 'firework_rocket', 'elytra', 'arrow', 'golden_helmet', 'fishing_rod', 'diamond_hoe', 'netherite_axe', 'netherite_pickaxe', 'ender_chest'];
    const big: UnloadReport = {
      ...rep,
      moved: [
        { name: 'carrot', count: 192, to: 'double chest 350 66 -31' },
        { name: 'wheat_seeds', count: 64, to: 'double chest 350 66 -31' },
      ],
      boxed: [{ item: 'carrot', stacks: 27, chest: 'double chest 350 66 -31', from: 'double chest 334 57 -57', took: 28, rounds: 2, ms: 45_200 }],
      kept: kinds.map((name) => ({ name, count: 64, why: 'kit' as never })),
      unstored: [{ name: 'carrot', count: 63 }],
    };
    expect(wireSize(unloadLine(big))).toBeGreaterThan(300);
    expect(unloadLine(big)).toContain('not stored 63 carrot (still carried)');
    const short = unloadShort(big);
    console.log(`RF46 3 short: ${short}`);
    expect(wireSize(short)).toBeLessThanOrEqual(UNLOAD_SHORT_BYTES);
    expect(short).toBe('unloaded: 4 stacks into 1 container; boxed 27 stacks into 1 shulker; not stored 63 carrot');
  });
});
