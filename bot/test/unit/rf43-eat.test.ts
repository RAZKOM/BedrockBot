// Track RF43 (Realm check 40), docs/movement.md "Using an item": a bite while walking the server did not start. On the
// Realm 3 bursts of 15 corrections, each from `eat: carrot from slot 1` to `eat: carrot timeout` (food unchanged), the
// server 0.71 to 0.76 ahead every ~6 ticks: the model slowed the body for a bite (Track RF40) the server ignored. On BDS
// 1.26.60 (e2e rf43-eat) a click whose held item's count is not the server's (a pickup into the stack still on its way)
// starts nothing; the own `action` flag answers every click 1 to 3 inputs later, on or off. And a bite the farm's planting
// cut (a click on the same stack) said `done after 4 ticks, food 17 -> 17`.
import { describe, expect, it } from 'vitest';
import type { CorrectPlayerMovePredictionPacket, MovePlayerPacket, PlayerAuthInputPacket, RespawnPacket, Vec3 } from '../../src/connection/types.ts';
import { InputLoop, flatWorld, type InputConnection, type InputLoopEvent } from '../../src/skills/input/index.ts';
import { USE_CONFIRM_TICKS } from '../../src/skills/input/inputLoop.ts';
import { EatController, type EatLoop } from '../../src/skills/survival/eat.ts';
import type { ItemStack } from '../../src/world/types.ts';

/** A Connection stand-in driven by the test (as test/unit/skills/inputLoop.test.ts). */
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

/** where a walk of 10 + n ticks forward ends with no bite at all. */
function plainWalk(n: number): number {
  const { conn, loop } = setup();
  conn.tick(n);
  return loop.state.pos.z;
}

describe('RF43: the model slows the body only for a bite the server started', () => {
  it('the server answers the click with its `action` flag off (stamped with the click\'s input): refused, the walk at its pace (before: slowed until the eater gave up, 0.7 behind the server; RF46: never slowed before the start, nothing replayed)', () => {
    const { conn, loop, events } = setup();
    const click = loop.state.tick + 1n;
    loop.setItemUse(true);
    conn.tick(3);
    expect(loop.itemUseState).toBe('pending');
    action(conn, false, click - 1n); // (may be older than the click)
    expect(loop.itemUseState).toBe('pending');
    action(conn, false, click); // (sent after the click was handled: BDS stamps the answer so)
    expect(loop.itemUseState).toBe('refused');
    const ev = events.find((e) => e.kind === 'use');
    expect(ev?.kind === 'use' ? ev.replayed : undefined).toBe(0); // (Track RF46: the slowdown waits for the start)
    conn.tick(5);
    // as if no bite had been clicked: the server's walk
    expect(loop.state.pos.z).toBeCloseTo(plainWalk(8), 6);
  });

  it('an `off` of an input before the click is no answer (the state before it); an `on` starts the bite, the body slowed as RF40', () => {
    const { conn, loop } = setup();
    const click = loop.state.tick + 1n;
    loop.setItemUse(true);
    conn.tick(2);
    action(conn, false, click - 1n);
    expect(loop.itemUseState).toBe('pending');
    action(conn, true, click + 1n);
    expect(loop.itemUseState).toBe('using');
    conn.tick(6);
    expect(loop.state.pos.z).toBeLessThan(plainWalk(8) - 0.5);
    action(conn, false, loop.state.tick);
    expect(loop.itemUseState).toBe('ended');
  });

  it(`no answer within USE_CONFIRM_TICKS (${USE_CONFIRM_TICKS}) inputs: refused and replayed`, () => {
    const { conn, loop } = setup();
    loop.setItemUse(true);
    conn.tick(USE_CONFIRM_TICKS - 1);
    expect(loop.itemUseState).toBe('pending');
    conn.tick(3); // (judged at the start of an input, USE_CONFIRM_TICKS after the click's)
    expect(loop.itemUseState).toBe('refused');
    expect(loop.state.pos.z).toBeCloseTo(plainWalk(USE_CONFIRM_TICKS + 2), 6);
  });
});

/** an eater with a fake loop whose `itemUseState` the script sets by tick (the click's own tick is 0). */
function eaterWith(script: (tick: number, at: { slots: (ItemStack | null)[]; self: { food: number }; state: { v: EatLoop['itemUseState'] }; clicks: number }) => void) {
  let tick = 0;
  let clickAt = 0;
  const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
  slots[1] = { name: 'carrot', networkId: 1, count: 32, metadata: 0 };
  const self = { food: 10, health: 20 };
  const state: { v: EatLoop['itemUseState'] } = { v: 'idle' };
  const sent: string[] = [];
  let clicks = 0;
  const loop = {
    state: { pos: { x: 0, y: 0, z: 0 }, ready: true },
    waitTicks: (n: number) => {
      tick += n;
      script(tick - clickAt, { slots, self, state, clicks });
      return Promise.resolve();
    },
    setItemUse: (on: boolean) => {
      if (on) {
        clicks++;
        clickAt = tick;
        state.v = 'pending';
      }
    },
    get itemUseState() {
      return state.v;
    },
  };
  const eater = new EatController({
    loop,
    inventory: { slots, selected: 1, rawItem: () => undefined },
    self,
    hotbar: { select: (s) => sent.push(`select ${s}`) > 0, rawItem: () => undefined },
    source: { queue: (name) => sent.push(name) },
  });
  return { eater, sent, slots, self };
}

describe('RF43: the eater clicks again at once for a bite the server did not start, and eats by the food', () => {
  it('the first click refused (a pickup raced it): the slot again, the second click eaten (before: 47 ticks to `timeout`)', async () => {
    const { eater, sent } = eaterWith((t, at) => {
      if (at.clicks === 1 && t === 2) at.state.v = 'refused';
      if (at.clicks === 2 && t === 2) at.state.v = 'using';
      if (at.clicks === 2 && t === 33) {
        at.slots[1] = { ...at.slots[1]!, count: 31 };
        at.self.food = 13;
      }
    });
    const r = await eater.eat({ force: true });
    expect(r.ok).toBe(true);
    expect(r.retries).toBe(1);
    expect(sent).toEqual(['inventory_transaction', 'select 1', 'inventory_transaction']);
  });

  it('refused every time: at most USE_RETRIES clicks more, then `not_started` (no 47-tick waits)', async () => {
    const { eater, sent } = eaterWith((t, at) => {
      if (t === 2) at.state.v = 'refused';
    });
    const r = await eater.eat({ force: true });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('not_started');
    expect(sent.filter((s) => s === 'inventory_transaction')).toHaveLength(3);
    expect(r.ticks).toBeLessThan(5);
  });

  it('a plant from the same stack cuts the bite: the count drops, the food does not: no bite (before: `done after 4 ticks, food 17 -> 17`)', async () => {
    const { eater, sent } = eaterWith((t, at) => {
      if (t === 2) at.state.v = 'using';
      if (t === 8) at.slots[1] = { ...at.slots[1]!, count: 31 };
      if (t === 9) at.state.v = 'ended';
    });
    const r = await eater.eat({ force: true });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('interrupted');
    expect(r.foodAfter).toBe(10);
    expect(sent).toEqual(['inventory_transaction']);
  });

  it('the server stops the use as it starts it (its slot holds another item): the slot again, the bite eaten (before: 47 ticks to `timeout`)', async () => {
    const { eater, sent } = eaterWith((t, at) => {
      if (at.clicks === 1 && t === 1) at.state.v = 'using';
      if (at.clicks === 1 && t === 2) at.state.v = 'ended';
      if (at.clicks === 2 && t === 2) at.state.v = 'using';
      if (at.clicks === 2 && t === 33) at.self.food = 13;
    });
    const r = await eater.eat({ force: true });
    expect(r.ok).toBe(true);
    expect(r.retries).toBe(1);
    expect(sent).toEqual(['inventory_transaction', 'select 1', 'inventory_transaction']);
  });

  it('a loop that knows no answer (no itemUseState): a shrunk stack is the bite done, as before', async () => {
    let tick = 0;
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[0] = { name: 'carrot', networkId: 1, count: 8, metadata: 0 };
    const self = { food: 10, health: 20 };
    const eater = new EatController({
      loop: {
        state: { pos: { x: 0, y: 0, z: 0 }, ready: true },
        waitTicks: (n) => {
          tick += n;
          if (tick === 33) slots[0] = { ...slots[0]!, count: 7 };
          if (tick === 34) self.food = 13;
          return Promise.resolve();
        },
      },
      inventory: { slots, selected: 0, rawItem: () => undefined },
      self,
      hotbar: { select: () => true, rawItem: () => undefined },
      source: { queue: () => undefined },
    });
    const r = await eater.eat({ force: true });
    expect(r.ok).toBe(true);
  });
});
