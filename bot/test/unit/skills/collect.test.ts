// collect() against fakes: nearest item first, pickup on arrival, inventory-full
// detection, unreachable items, filter, cancel and timeout.
import { describe, expect, it } from 'vitest';
import { collectItems, type CollectDeps } from '../../../src/skills/collect/collect.ts';
import { isWoodDrop, sweepItems } from '../../../src/skills/collect/sweep.ts';
import { THROWN_REMEMBER_MS, ThrownItems } from '../../../src/skills/inventory/thrown.ts';
import type { Goal, NavGoal } from '../../../src/skills/nav/goals.ts';
import { Inventory } from '../../../src/world/inventory.ts';
import type { ItemV4 } from '../../../src/world/packets.ts';
import type { EntityInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';

const NAMES: Record<number, string> = { 17: 'oak_log', 6: 'oak_sapling', 3: 'dirt', 300: 'stone_axe' };
const toItem = (i: ItemV4): ItemStack | null => (i.network_id === 0 ? null : { name: NAMES[i.network_id] ?? `unknown:${i.network_id}`, networkId: i.network_id, count: i.count, metadata: 0 });
const v4 = (id: number, count: number): ItemV4 => ({ network_id: id, count, metadata: 0, has_stack_id: false, block_runtime_id: 0 });

function item(id: bigint, name: string, count: number, pos: Vec3): EntityInfo {
  return { runtimeId: id, uniqueId: id, type: 'minecraft:item', item: { name, networkId: 0, count, metadata: 0 }, pos, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 };
}

function fake(opts: { unreachable?: Set<bigint>; pickup?: boolean } = {}) {
  const entities = new Map<bigint, EntityInfo>();
  const inv = new Inventory(toItem, () => 1n);
  const state = { pos: { x: 0.5, y: -60, z: 0.5 }, corrections: 0, tick: 0n };
  const gotos: Goal[] = []; // the `near` member of each approach (the collector sends `any` of near + getToBlock since 2026-10-30)
  let cancelled = false;
  const deps: CollectDeps = {
    entities: () => entities,
    state: () => state,
    waitTicks: (n) => {
      state.tick += BigInt(n);
      return Promise.resolve();
    },
    goto: (g0: NavGoal) => {
      const g = g0.type === 'any' ? g0.goals.find((x): x is Extract<Goal, { type: 'near' }> => x.type === 'near') : g0.type === 'near' ? g0 : undefined;
      if (!g) return Promise.resolve({ ok: false, reason: 'bad' });
      gotos.push(g);
      state.tick += 20n;
      const e = [...entities.values()].find((x) => Math.hypot(x.pos.x - g.p.x, x.pos.z - g.p.z) < 0.01);
      if (e && opts.unreachable?.has(e.runtimeId)) return Promise.resolve({ ok: false, reason: 'unreachable' });
      state.pos = { x: g.p.x, y: -60, z: g.p.z };
      // the server hands over everything within 1.3 blocks that fits
      if (opts.pickup !== false) {
        for (const x of [...entities.values()]) {
          if (Math.hypot(x.pos.x - state.pos.x, x.pos.z - state.pos.z) > 1.3) continue;
          if (inv.room(x.item!.name) <= 0) continue;
          entities.delete(x.runtimeId);
          const id = Number(Object.entries(NAMES).find(([, n]) => n === x.item!.name)![0]);
          const slot = inv.slots.findIndex((s) => s?.name === x.item!.name && s.count + x.item!.count <= 64);
          const free = slot >= 0 ? slot : inv.slots.findIndex((s) => !s);
          inv.handleInventorySlot({ window_id: 0, slot: free, item: v4(id, (inv.slots[free]?.count ?? 0) + x.item!.count) });
        }
      }
      return Promise.resolve(cancelled ? { ok: false, reason: 'interrupted' } : { ok: true });
    },
    inventory: inv,
    cancelled: () => cancelled,
  };
  return { entities, inv, state, gotos, deps, cancel: () => (cancelled = true) };
}

describe('collectItems', () => {
  it('walks to the nearest drop first and picks everything up', async () => {
    const f = fake();
    f.entities.set(1n, item(1n, 'oak_log', 1, { x: 6.2, y: -59.875, z: 0.4 }));
    f.entities.set(2n, item(2n, 'oak_log', 2, { x: 2.1, y: -59.875, z: 1.0 }));
    f.entities.set(3n, item(3n, 'oak_sapling', 1, { x: 3.0, y: -59.875, z: 5.0 }));
    f.entities.set(9n, item(9n, 'oak_log', 5, { x: 40, y: -59.875, z: 0 })); // outside the radius
    const r = await collectItems(8, 400, f.deps);
    expect(r.ok).toBe(true);
    expect(r.gained).toEqual({ oak_log: 3, oak_sapling: 1 });
    expect(r.pickedUp).toBe(3);
    const first = f.gotos[0]!;
    expect(first.type === 'near' && first.p.x).toBe(2.1);
    expect(f.entities.has(9n)).toBe(true);
  });

  it('reports inventory_full when only items that do not fit are left', async () => {
    const f = fake();
    for (let s = 0; s < 36; s++) f.inv.handleInventorySlot({ window_id: 0, slot: s, item: v4(300, 1) });
    f.entities.set(1n, item(1n, 'oak_log', 1, { x: 2, y: -59.875, z: 0 }));
    const r = await collectItems(8, 400, f.deps);
    expect(r).toMatchObject({ ok: false, reason: 'inventory_full' });
    expect(f.gotos).toEqual([]);
  });

  it('an item that fits a partial stack is still collected with a full inventory', async () => {
    const f = fake();
    for (let s = 0; s < 35; s++) f.inv.handleInventorySlot({ window_id: 0, slot: s, item: v4(300, 1) });
    f.inv.handleInventorySlot({ window_id: 0, slot: 35, item: v4(17, 10) });
    f.entities.set(1n, item(1n, 'oak_log', 1, { x: 2, y: -59.875, z: 0 }));
    f.entities.set(2n, item(2n, 'dirt', 1, { x: 3, y: -59.875, z: 3 }));
    const r = await collectItems(8, 400, f.deps);
    expect(r).toMatchObject({ ok: false, reason: 'inventory_full', gained: { oak_log: 1 } });
  });

  it('skips unreachable items and items that are never picked up', async () => {
    const f = fake({ unreachable: new Set([1n]) });
    f.entities.set(1n, item(1n, 'oak_log', 1, { x: 2, y: -59.875, z: 0 }));
    expect((await collectItems(8, 400, f.deps)).skipped).toBe(1);
    const g = fake({ pickup: false });
    g.entities.set(1n, item(1n, 'oak_log', 1, { x: 2, y: -59.875, z: 0 }));
    const r = await collectItems(8, 400, g.deps, { attemptsPerItem: 2 });
    expect(r.ok).toBe(true);
    expect(r.skipped).toBe(1);
    expect(g.gotos.length).toBe(2);
  });

  it('honours the filter, cancel and the timeout', async () => {
    const f = fake();
    f.entities.set(1n, item(1n, 'dirt', 1, { x: 2, y: -59.875, z: 0 }));
    const r = await collectItems(8, 400, f.deps, { filter: (i) => i.name.endsWith('_log') });
    expect(r).toMatchObject({ ok: true, pickedUp: 0 });
    const c = fake();
    c.entities.set(1n, item(1n, 'oak_log', 1, { x: 2, y: -59.875, z: 0 }));
    c.cancel();
    expect(await collectItems(8, 400, c.deps)).toMatchObject({ ok: false, reason: 'interrupted' });
    const t = fake({ pickup: false });
    for (let i = 1n; i < 30n; i++) t.entities.set(i, item(i, 'oak_log', 1, { x: Number(i) * 0.2, y: -59.875, z: 0 }));
    expect(await collectItems(8, 100, t.deps, { attemptsPerItem: 99 })).toMatchObject({ ok: false, reason: 'timeout' });
  });
});

describe('collectItems: the bot\'s own throws (Track V1 follow-up 3)', () => {
  it('a collect after a fight walks to the zombie\'s drop and a dig\'s, never to the dirt the bot just threw', async () => {
    const f = fake();
    let t = 0;
    const thrown = new ThrownItems({ position: () => f.state.pos, now: () => t });
    f.deps.ignore = (id) => thrown.has(id);
    // the room chore drops 64 dirt: announced, then the item actor spawns at the body (eye height)
    thrown.expect('dirt', 64);
    const own = item(5n, 'dirt', 64, { x: 0.6, y: -58.4, z: 0.5 });
    f.entities.set(5n, own);
    thrown.added(own);
    own.pos = { x: -3.4, y: -59.875, z: 0.5 }; // where it landed
    // 3 s later: a dig's dirt next to the bot, a zombie killed 4 blocks out drops a log
    t = 3000;
    const dug = item(7n, 'dirt', 1, { x: 2.5, y: -59.875, z: 0.5 });
    f.entities.set(7n, dug);
    thrown.added(dug);
    f.entities.set(6n, item(6n, 'oak_log', 1, { x: 4.5, y: -59.875, z: 2.5 }));
    const r = await collectItems(8, 400, f.deps);
    expect(r).toMatchObject({ ok: true, gained: { dirt: 1, oak_log: 1 } });
    expect(f.entities.has(5n)).toBe(true);
    expect(f.gotos.some((g) => g.type === 'near' && g.p.x < 0)).toBe(false);
    // after THROWN_REMEMBER_MS it is an item like any other (Track RF12: an item ages only while its chunk ticks)
    t = 3000 + THROWN_REMEMBER_MS;
    expect(thrown.has(5n)).toBe(false);
  });
});

describe('collectItems: falling drops', () => {
  it('waits for a drop that is still moving before planning a path to it', async () => {
    const f = fake();
    const e = item(1n, 'oak_log', 1, { x: 2, y: -59.875, z: 0 });
    e.updatedAt = 1000; // moved just now
    f.entities.set(1n, e);
    let waits = 0;
    const wait = f.deps.waitTicks;
    f.deps.waitTicks = (n) => {
      waits++;
      if (waits === 3) e.updatedAt = 0; // landed
      return wait(n);
    };
    f.deps.now = () => 1100;
    const r = await collectItems(8, 400, f.deps);
    expect(r).toMatchObject({ ok: true, pickedUp: 1 });
    expect(waits).toBeGreaterThanOrEqual(3);
    expect(f.gotos.length).toBe(1);
  });
});

describe('collectItems: late drops', () => {
  it('waits a few ticks for a drop that is announced after the dig finished', async () => {
    const f = fake();
    const wait = f.deps.waitTicks;
    f.deps.waitTicks = (n) => {
      if (f.state.tick >= 4n && !f.entities.has(1n)) f.entities.set(1n, item(1n, 'oak_log', 1, { x: 2, y: -59.875, z: 0 }));
      return wait(n);
    };
    const r = await collectItems(8, 400, f.deps);
    expect(r).toMatchObject({ ok: true, pickedUp: 1, gained: { oak_log: 1 } });
    const none = fake();
    const r2 = await collectItems(8, 400, none.deps, { graceTicks: 6 });
    expect(r2).toMatchObject({ ok: true, pickedUp: 0 });
    expect(r2.ticks).toBeGreaterThanOrEqual(6);
  });
});

describe('collectItems: drops given up on (decision 0006 "Addendum: wood at a player\'s pace")', () => {
  it('an item no way reaches is given up at the first answer: one search, no wait, no second approach', async () => {
    const f = fake({ unreachable: new Set([1n]) });
    f.entities.set(1n, item(1n, 'oak_sapling', 1, { x: 2, y: -59.875, z: 0 }));
    f.deps.now = () => 1e6; // the drop lies still (no settle wait)
    const r = await collectItems(8, 400, f.deps);
    expect(r).toMatchObject({ ok: true, skipped: 1, pickedUp: 0 });
    expect(f.gotos.length).toBe(1); // was 2: the same search again 10 ticks later
    expect(r.ticks).toBeLessThan(30); // was 20 + 10 + 20 + 10 (two approaches and two waits)
  });

  it('a goal the navigator blacklisted is no way there either', async () => {
    const f = fake();
    f.entities.set(1n, item(1n, 'oak_sapling', 1, { x: 2, y: -59.875, z: 0 }));
    const goto = f.deps.goto;
    let calls = 0;
    f.deps.goto = (g, o) => {
      calls++;
      return calls === 1 ? Promise.resolve({ ok: false, reason: 'blacklisted' }) : goto(g, o);
    };
    const r = await collectItems(8, 400, f.deps);
    expect(r).toMatchObject({ ok: true, skipped: 1, pickedUp: 0 });
    expect(calls).toBe(1);
  });

  it('with `missed` kept across calls, an item still lying where it was given up on is not walked to again; once it moved it is', async () => {
    const f = fake({ unreachable: new Set([1n]) });
    const on = item(1n, 'oak_sapling', 1, { x: 2.3, y: -56.875, z: 0.4 }); // on the leaves
    f.entities.set(1n, on);
    f.entities.set(2n, item(2n, 'oak_log', 1, { x: -3, y: -59.875, z: 0 }));
    const missed = new Map<bigint, Vec3>();
    const r1 = await collectItems(8, 400, f.deps, { missed });
    expect(r1).toMatchObject({ gained: { oak_log: 1 }, skipped: 1 });
    expect(missed.has(1n)).toBe(true);
    const before = f.gotos.length;
    // the next call (after the next tree, a sweep): nothing to walk to, no search
    const r2 = await collectItems(8, 400, f.deps, { missed });
    expect(f.gotos.length).toBe(before);
    expect(r2).toMatchObject({ ok: true, skipped: 0 });
    // the leaves decayed: the sapling fell to the ground and a walk reaches it
    const g = fake();
    on.pos = { x: 2.3, y: -59.875, z: 0.4 };
    g.entities.set(1n, on);
    const r3 = await collectItems(8, 400, g.deps, { missed });
    expect(r3).toMatchObject({ ok: true, pickedUp: 1, gained: { oak_sapling: 1 } });
    expect(missed.has(1n)).toBe(false);
  });

  it('without `missed` every call tries again (the callers that keep no memory are unchanged)', async () => {
    const f = fake({ unreachable: new Set([1n]) });
    f.entities.set(1n, item(1n, 'oak_sapling', 1, { x: 2, y: -56.875, z: 0 }));
    await collectItems(8, 400, f.deps);
    await collectItems(8, 400, f.deps);
    expect(f.gotos.length).toBe(2);
  });

  it('sweepItems: no collect at all when the only drops near are ones given up on where they lie', async () => {
    const entities = new Map<bigint, EntityInfo>([[1n, item(1n, 'oak_sapling', 1, { x: 2, y: -56.875, z: 0 })]]);
    const missed = new Map<bigint, Vec3>([[1n, { x: 2, y: -56.875, z: 0 }]]);
    let calls = 0;
    const collect = () => {
      calls++;
      return Promise.resolve(undefined);
    };
    const at = () => ({ x: 0.5, y: -60, z: 0.5 });
    expect(await sweepItems(collect, isWoodDrop, { entities: () => entities, position: at, missed })).toBeUndefined();
    expect(calls).toBe(0);
    entities.get(1n)!.pos = { x: 2, y: -59.875, z: 0 }; // it fell
    await sweepItems(collect, isWoodDrop, { entities: () => entities, position: at, missed });
    expect(calls).toBe(1);
  });
});
