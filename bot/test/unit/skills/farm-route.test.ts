// decision 0142, docs/dev/farming.md "The field and its route": the field found whole and worked along one
// planned route, a deposit that keeps the seeds the field wants, the seed taken back, stands a walk reaches cheaply
// (never a partial plan, never digging, never a hole in the field while a level stand reaches the cells), what the farm
// says, and the end line. A fake world and fake skills, as farm.test.ts.
import { describe, expect, it } from 'vitest';
import { farmOptions } from '../../../src/chat/commands-farm.ts';
import { cropForSeed } from '../../../src/skills/farm/crops.ts';
import { countText, depositPlan, FarmTask, seedStacks, fieldOf, foundLine, isSunk, wayBound, type FarmDeps, type FarmPlan, type FarmPlanOptions } from '../../../src/skills/farm/farmer.ts';
import { cellKey, floodField, planRoute, type ColumnKind, type StandOption } from '../../../src/skills/farm/route.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import { NEAR_WAY } from '../../../src/skills/nav/nearway.ts';
import { blockInfoOf } from '../../../src/skills/terrain/shapes.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';

const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
const SOIL = -61;
const FEET = -60;
const st = (name: string, count: number): ItemStack => ({ name, networkId: 1, count, metadata: 0 });

class FakeWorld {
  readonly blocks = new Map<string, BlockInfo>();
  /** Columns (x,z) not loaded: blockAt undefined there. */
  readonly unloaded = new Set<string>();
  set(p: Vec3, name: string, states: Record<string, unknown> = {}): void {
    this.blocks.set(key(p), blockInfoOf(name, states));
  }
  blockAt(p: Vec3): BlockInfo | undefined {
    if (this.unloaded.has(`${p.x},${p.z}`)) return undefined;
    return this.blocks.get(key(p)) ?? (p.y < SOIL ? blockInfoOf('dirt') : p.y === SOIL ? blockInfoOf('grass_block') : blockInfoOf('air'));
  }
  find(pred: (b: BlockInfo, p: Vec3) => boolean, o?: { origin: Vec3; radius: number }): Vec3[] {
    const out: Vec3[] = [];
    for (const [k, b] of this.blocks) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      if (this.unloaded.has(`${x},${z}`)) continue;
      if (o && Math.hypot(x - o.origin.x, z - o.origin.z) > o.radius + 2) continue;
      if (pred(b, { x, y, z })) out.push({ x, y, z });
    }
    return out;
  }
}

class FakeInv {
  readonly slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
  add(name: string, n: number): void {
    for (let left = n; left > 0; ) {
      let s = this.slots.findIndex((i) => i?.name === name && i.count < 64);
      if (s < 0) s = this.slots.findIndex((i) => !i);
      if (s < 0) return;
      const have = this.slots[s]?.count ?? 0;
      const put = Math.min(64 - have, left);
      this.slots[s] = { name, networkId: 1, count: have + put, metadata: 0 };
      left -= put;
    }
  }
  take(name: string): boolean {
    // the smallest stack first (a stack the deposit keeps is the largest)
    let s = -1;
    this.slots.forEach((i, j) => {
      if (i?.name === name && (s < 0 || i.count < this.slots[s]!.count)) s = j;
    });
    if (s < 0) return false;
    const i = this.slots[s]!;
    this.slots[s] = i.count > 1 ? { ...i, count: i.count - 1 } : null;
    return true;
  }
  freeSlots(): number[] {
    return this.slots.map((s, i) => (s ? -1 : i)).filter((i) => i >= 0);
  }
  count(name: string): number {
    return this.slots.reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);
  }
}

function field(w: FakeWorld, x0: number, z0: number, wd: number, d: number, crop: string | null, growth = 7): void {
  for (let x = x0; x < x0 + wd; x++)
    for (let z = z0; z < z0 + d; z++) {
      w.set({ x, y: SOIL, z }, 'farmland', { moisturized_amount: 7 });
      if (crop) w.set({ x, y: FEET, z }, crop, { growth });
    }
}

interface H {
  w: FakeWorld;
  inv: FakeInv;
  pos: Vec3;
  calls: string[];
  said: string[];
  chest: Map<string, number>;
  /** goto targets (x,y,z) whose plan comes back with this status (default found). */
  planStatus: Map<string, FarmPlan['status']>;
  /** goto targets the goto itself finds no way to. */
  unreachable: Set<string>;
  /** Plans asked, with their options. */
  plans: { goal: NavGoal; o: FarmPlanOptions | undefined }[];
  gotos: { goal: Parameters<FarmDeps['skills']['goto']>[0]; o: Record<string, unknown> | undefined }[];
  deps: FarmDeps;
  home: Map<string, number>;
}

function harness(): H {
  const w = new FakeWorld();
  const inv = new FakeInv();
  const h: H = { w, inv, pos: { x: -2.5, y: FEET, z: 0.5 }, calls: [], said: [], chest: new Map(), planStatus: new Map(), unreachable: new Set(), plans: [], gotos: [], deps: undefined as never, home: new Map() };
  const chestSlots = (): (ItemStack | null)[] => [...h.chest].map(([n, c]) => st(n, c));
  h.deps = {
    skills: {
      goto: (g, o) => {
        h.gotos.push({ goal: g, o: o as Record<string, unknown> | undefined });
        if ((g.type === 'block' || g.type === 'getToBlock') && h.unreachable.has(key(g.p))) return Promise.resolve({ ok: false, reason: 'unreachable' });
        const p = g.type === 'block' || g.type === 'getToBlock' ? { x: g.p.x + 0.5, y: g.type === 'block' ? h.deps.stand(g.p.x, g.p.y, g.p.z) ?? g.p.y : FEET, z: g.p.z + 0.5 } : g.type === 'near' ? { x: g.p.x, y: FEET, z: g.p.z } : { x: 0, y: FEET, z: 0 };
        h.calls.push(`goto ${Math.floor(p.x)} ${Math.floor(p.z)}`);
        h.pos = { x: p.x, y: Number.isFinite(p.y) ? p.y : FEET, z: p.z };
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        const b = w.blockAt(p);
        h.calls.push(`dig ${p.x} ${p.z}`);
        w.set(p, 'air');
        if (b?.name === 'carrots' && Number(b.states.growth) >= 7) inv.add('carrot', 2);
        return Promise.resolve({ ok: true, block: b?.name, ticks: 1 });
      },
      place: (p, o) => {
        const item = String(o?.item);
        h.calls.push(`place ${p.x} ${p.z} ${item}`);
        if (w.blockAt({ x: p.x, y: p.y - 1, z: p.z })?.name !== 'farmland') return Promise.resolve({ ok: false, reason: 'rejected' });
        if (!inv.take(item)) return Promise.resolve({ ok: false, reason: 'no_item' });
        w.set(p, cropForSeed(item)!.block, { growth: 0 });
        return Promise.resolve({ ok: true, ticks: 3 });
      },
      collect: () => Promise.resolve({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 0, corrections: 0 }),
      open: () => Promise.resolve({ ok: true, view: { id: 2, slots: chestSlots() }, open: { id: 2, type: 'container', pos: { x: 0, y: 0, z: 0 } } as never }),
      deposit: (_v, filter) => {
        const moved: Record<string, number> = {};
        let total = 0;
        for (let s = 0; s < 36; s++) {
          const i = inv.slots[s];
          if (i && filter(i)) {
            moved[i.name] = (moved[i.name] ?? 0) + i.count;
            h.chest.set(i.name, (h.chest.get(i.name) ?? 0) + i.count);
            total += i.count;
            inv.slots[s] = null;
          }
        }
        return Promise.resolve({ ok: true, moved, total, requests: 1, errors: 0 });
      },
      closeContainer: () => Promise.resolve(true),
      cancel: () => h.calls.push('cancel'),
    },
    take: (v, slot, n) => {
      const s = v.slots[slot];
      if (!s) return Promise.resolve({ ok: false, moved: 0 });
      const room = inv.freeSlots().length * 64;
      const m = Math.min(n, room);
      inv.add(s.name, m);
      h.chest.set(s.name, (h.chest.get(s.name) ?? 0) - m);
      return Promise.resolve({ ok: m > 0, moved: m });
    },
    takeHome: (want) => {
      const taken: Record<string, number> = {};
      for (const [k, n] of Object.entries(want)) {
        const m = Math.min(n, h.home.get(k) ?? 0);
        if (m > 0) {
          inv.add(k, m);
          h.home.set(k, (h.home.get(k) ?? 0) - m);
          taken[k] = m;
        }
      }
      return Promise.resolve(Object.keys(taken).length ? { taken } : { taken, reason: 'none' });
    },
    plan: (g, o) => {
      h.plans.push({ goal: g, o });
      const p = g.type === 'block' ? g.p : undefined;
      const status = (p && h.planStatus.get(key(p))) ?? 'found';
      const from = o?.from ?? h.pos;
      const blocks = p ? Math.hypot(p.x + 0.5 - from.x, p.z + 0.5 - from.z) : 1;
      return { status, path: [], blocks };
    },
    // grass round the field: feet -60; farmland: node -61, feet -60.0625; a pit: whatever the test sets
    stand: (x, y, z) => {
      const floor = w.blockAt({ x, y, z });
      if (!floor) return undefined;
      if (floor.name === 'farmland') return y + 0.9375;
      const below = w.blockAt({ x, y: y - 1, z });
      if (!below) return undefined;
      return floor.boxes.length === 0 && below.boxes.length > 0 && below.name !== 'farmland' && w.blockAt({ x, y: y + 1, z })?.boxes.length === 0 ? y : NaN;
    },
    world: { blockAt: (p) => w.blockAt(p), find: (pred, o) => w.find(pred, o), inventory: inv },
    click: () => Promise.resolve({ ok: false, reason: 'no_item' }),
    position: () => h.pos,
    ready: () => true,
    waitTicks: () => new Promise((r) => setTimeout(r, 0)),
    useBoneMeal: () => false,
  };
  return h;
}

const start = (h: H, o: Partial<Parameters<FarmTask['start']>[0]> = {}) => {
  const f = new FarmTask(h.deps);
  return { f, run: f.start({ center: { x: 4.5, y: FEET, z: 4.5 }, radius: 8, follow: true, say: (m) => h.said.push(m), ...o }) };
};

describe('the deposit keeps the seeds the field wants (depositPlan)', () => {
  it('stores produce that is no seed, every surplus seed stack (Track RF13), wanted ones only below minFree', () => {
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    for (let i = 0; i < 30; i++) slots[i] = st('carrot', 64);
    for (let i = 30; i < 34; i++) slots[i] = st('cobblestone', 64);
    slots[34] = st('wheat', 20);
    slots[35] = st('carrot', 10);
    // 5 000 empty cells want carrot: every carrot stack is wanted; no slot free: the wheat goes, then the smallest carrot stack
    const a = depositPlan(slots, new Map([['carrot', 5000]]), 2);
    expect(a.map((s) => `${s.name} ${s.count}`)).toEqual(['wheat 20', 'carrot 10']);
    // 100 cells: 2 stacks kept, the rest surplus and all of it stored (Track RF13: before, only enough to free minFree + 2
    // slots after the wheat, 3 stacks, and 1 216 carrots stayed carried on the Realm)
    const b = depositPlan(slots, new Map([['carrot', 100]]), 2);
    expect(b.map((s) => s.name)).toEqual(['wheat', ...new Array<string>(29).fill('carrot')]);
    expect(b[1]!.count).toBe(10); // the smallest surplus stack first
    expect(b.filter((s) => s.name === 'carrot').reduce((n, s) => n + s.count, 0)).toBe(28 * 64 + 10);
    // nothing wanted: the largest stack of each seed still stays (harvests are replanted)
    const c = depositPlan([st('carrot', 64), st('carrot', 30), null], new Map(), 2);
    expect(c.map((s) => s.count)).toEqual([30]);
    // never a tool or a block
    expect(depositPlan(slots, new Map([['carrot', 5000]]), 2).some((s) => s.name === 'cobblestone')).toBe(false);
  });

  it('Track RF13: every seed the same way: wheat seeds, beetroot seeds, potatoes and carrots keep what their empty cells want, the largest stack at least', () => {
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    for (let i = 0; i < 5; i++) slots[i] = st('wheat_seeds', 64);
    for (let i = 5; i < 8; i++) slots[i] = st('potato', 64);
    for (let i = 8; i < 12; i++) slots[i] = st('beetroot_seeds', 40);
    for (let i = 12; i < 14; i++) slots[i] = st('carrot', 64);
    const wants = new Map([
      ['wheat_seeds', 70],
      ['beetroot_seeds', 81],
    ]);
    const kept = (plan: ItemStack[], name: string) => slots.filter((x) => x?.name === name && !plan.includes(x)).reduce((n, x) => n + x!.count, 0);
    const plan = depositPlan(slots, wants, 2);
    expect([kept(plan, 'wheat_seeds'), kept(plan, 'potato'), kept(plan, 'beetroot_seeds'), kept(plan, 'carrot')]).toEqual([128, 64, 120, 64]);
    const { surplus, wanted } = seedStacks(slots, wants);
    expect(surplus.reduce((n, x) => n + x.count, 0)).toBe(3 * 64 + 2 * 64 + 40 + 64);
    expect(wanted.map((x) => x.name).sort()).toEqual(['beetroot_seeds', 'beetroot_seeds', 'wheat_seeds']);
  });

  it('a full inventory of carrots by a field larger than a stack: stores what its cells do not want, plants every cell', async () => {
    const h = harness();
    field(h.w, 0, 0, 9, 9, null);
    h.w.set({ x: -4, y: FEET, z: 4 }, 'chest');
    for (let i = 0; i < 36; i++) h.inv.add('carrot', 64);
    const { f, run } = start(h, { route: false });
    expect(await run).toBe('done');
    expect(f.stats.planted).toBe(81);
    expect(f.stats.trips).toBe(1);
    expect(h.chest.get('carrot')).toBe(34 * 64); // Track RF13: 81 cells want 2 stacks; before, 4 stacks (4 slots free)
    // the chest near the field is walked to by a near way only (nav/nearway.ts nearBlockBound), nothing dug
    const chestWalks = h.gotos.filter((g) => g.goal.type === 'getToBlock');
    expect(chestWalks).toHaveLength(1);
    expect(chestWalks[0]!.o).toMatchObject({ digWay: false, maxWay: expect.any(Number) as unknown });
    expect(chestWalks[0]!.o!.maxWay as number).toBeGreaterThanOrEqual(NEAR_WAY.min);
    // it said what it found first, then what the chest took, before the planting
    expect(h.said[0]).toMatch(/^farm: 81 farmland: 81 empty, 0 ripe, 0 growing; planting 81 with carrot$/);
    expect(h.said[1]).toMatch(/^farm: inventory full, stored 2 176 carrot in the chest at -4 -60 4 first \(keeping 128 carrot to plant\)$/);
    expect(f.endLine()).toMatch(/^farm: done, nothing left to harvest or plant: 81 farmland, none empty; 0 harvested, 81 planted/);
  });

  /** Track RF13: a ripe field of 81 carrots with few empty cells, the inventory full of carrots and 6 slots of stone. */
  const ripeFull = (stash: boolean | undefined) => {
    const h = harness();
    field(h.w, 0, 0, 9, 9, 'carrots');
    h.w.set({ x: -4, y: FEET, z: 4 }, 'chest');
    for (let i = 0; i < 30; i++) h.inv.add('carrot', 64);
    h.inv.add('cobblestone', 6 * 64);
    return { h, ...start(h, { route: false, ...(stash === undefined ? {} : { stash }) }) };
  };

  it('Track RF13 (F2): a field with nothing to plant keeps one stack, not 1 216; the run done puts the carrots it needs no more in the field\'s chest', async () => {
    const { h, f, run } = ripeFull(true);
    expect(await run).toBe('done');
    expect(f.stats.harvested).toBe(81);
    expect(f.stats.planted).toBe(81);
    // before: `stored 256 carrot ... (keeping 1 664 carrot to plant)` and the run ended carrying 1 745
    const deposit = h.said.find((x) => x.startsWith('farm: inventory full'));
    expect(deposit).toBe('farm: inventory full, stored 1 856 carrot in the chest at -4 -60 4 first (keeping 64 carrot to plant)');
    // the run's last trip: the 81 the harvests gave beyond their replanting, one stack kept
    expect(h.said).toContain('farm: stored 81 carrot the field needs no more in the chest at -4 -60 4 (keeping 64 carrot)');
    expect(h.inv.count('carrot')).toBe(64);
    expect(h.chest.get('carrot')).toBe(1856 + 81);
    expect(h.inv.count('cobblestone')).toBe(6 * 64); // nothing else is stored
    expect(f.endLine()).toMatch(/^farm: done, nothing left to harvest or plant: 81 farmland, none empty; 81 harvested, 81 planted, 0 bone meal, 2 deposit trips/);
  });

  it('Track RF13: without `stash` (a !get of the crop, the farm chore) the end keeps what it carries', async () => {
    const { h, run } = ripeFull(undefined);
    expect(await run).toBe('done');
    expect(h.said.some((x) => x.includes('the field needs no more'))).toBe(false);
    expect(h.inv.count('carrot')).toBe(64 + 81);
    expect(farmOptions({ x: 1, y: 2, z: 3 }, 8, {}, {})).toMatchObject({ stash: true });
  });
});

describe('the deposit stores what it planned and says what the chest took', () => {
  it('a planned stack the chest takes part of (onto a partial stack there) is stored whole; the line counts the chest', async () => {
    // the Realm (2026-12-03): `storing 160 wheat, 26 wheat_seeds`, then `deposited {"wheat":148,...}` with 17 wheat
    // still carried: the chest's move of part of a stack leaves a new stack object in the slot
    const h = harness();
    field(h.w, 0, 0, 9, 9, null);
    h.w.set({ x: -4, y: FEET, z: 4 }, 'chest');
    for (let i = 0; i < 36; i++) h.inv.add('carrot', 64);
    let partial = 47; // the chest's partial carrot stack has room for 47
    h.deps.skills.deposit = (_v, filter) => {
      // the chest's loop (container/chest.ts deposit): a slot while its stack passes the filter, a move at a time
      const moved: Record<string, number> = {};
      let total = 0;
      for (let s = 0; s < 36; s++)
        for (;;) {
          const i = h.inv.slots[s];
          if (!i || !filter(i)) break;
          const n = partial > 0 ? Math.min(i.count, partial) : i.count;
          partial -= Math.min(partial, n);
          moved[i.name] = (moved[i.name] ?? 0) + n;
          h.chest.set(i.name, (h.chest.get(i.name) ?? 0) + n);
          total += n;
          h.inv.slots[s] = i.count > n ? { ...i, count: i.count - n } : null;
        }
      return Promise.resolve({ ok: true, moved, total, requests: 1, errors: 0 });
    };
    const { f, run } = start(h, { route: false });
    expect(await run).toBe('done');
    expect(h.chest.get('carrot')).toBe(34 * 64); // before: the plan less 17, the rest of the first stack kept
    expect(f.stats.deposited.carrot).toBe(34 * 64);
    expect(h.said[1]).toMatch(/^farm: inventory full, stored 2 176 carrot in the chest at -4 -60 4 first \(keeping 128 carrot to plant\)$/);
  });

  it('the stacks change on the way (more picked up): the line says what the chest took, not the plan before the walk', async () => {
    const h = harness();
    field(h.w, 0, 0, 9, 9, null);
    h.w.set({ x: -4, y: FEET, z: 4 }, 'chest');
    for (let i = 0; i < 33; i++) h.inv.add('carrot', 64);
    h.inv.add('wheat', 160); // 64, 64, 32: no slot free
    const skills = h.deps.skills;
    const goto = skills.goto.bind(skills);
    let walks = 0;
    skills.goto = (g, o) => {
      if (g.type === 'getToBlock' && walks++ === 0) h.inv.add('wheat', 5); // drops picked up on the way
      return goto(g, o);
    };
    const { run } = start(h, { route: false });
    expect(await run).toBe('done');
    expect(h.chest.get('wheat')).toBe(165);
    const line = h.said.find((x) => x.startsWith('farm: inventory full'));
    expect(line).toMatch(/^farm: inventory full, stored ([\d ]+ carrot, )?165 wheat(, [\d ]+ carrot)? in the chest at -4 -60 4 first/); // before: 160 wheat, the plan before the walk
  });
});

describe('the seed taken back', () => {
  it('out of carrot with empty cells left: takes it from the chest, then the home chests, and plants every cell', async () => {
    const h = harness();
    field(h.w, 0, 0, 9, 9, null);
    h.w.set({ x: -4, y: FEET, z: 4 }, 'chest');
    h.inv.add('carrot', 20);
    h.chest.set('carrot', 40);
    h.home.set('carrot', 100);
    const { f, run } = start(h, { refill: true, route: false });
    expect(await run).toBe('done');
    expect(f.stats.planted).toBe(81);
    expect(f.stats.taken.carrot).toBe(61); // 40 from the chest, 21 from home
    expect(h.said.some((s) => /^farm: out of carrot with 61 empty farmland left: taking up to 61 from the chest at -4 -60 4$/.test(s))).toBe(true);
    expect(h.said).toContain('farm: none in the chest; taking up to 21 carrot from the home chests');
    expect(f.endLine()).toMatch(/^farm: done, nothing left to harvest or plant: 81 farmland, none empty; .*took 61 carrot in 3 trips/);
  });

  it('no seed to be had: ends saying what is left empty and why, never "nothing left to plant"', async () => {
    const h = harness();
    field(h.w, 0, 0, 9, 9, null);
    h.w.set({ x: -4, y: FEET, z: 4 }, 'chest');
    h.inv.add('carrot', 10);
    const { f, run } = start(h, { refill: true, route: false });
    expect(await run).toBe('done');
    expect(f.stats.planted).toBe(10);
    expect(f.endLine()).toMatch(/^farm: out of carrot: 71 empty farmland left \(none in the chest, none at home \(none\)\); 0 harvested, 10 planted/);
    expect(f.endLine()).not.toMatch(/nothing left/);
  });
});

describe('stands a walk reaches cheaply', () => {
  it('a partial plan is no way, every plan has a bound, and the walk never digs', async () => {
    const h = harness();
    field(h.w, 0, 0, 1, 1, 'carrots', 7);
    h.inv.add('carrot', 4);
    // every stand but the one east of the crop plans only partly (cut by its bound or unloaded world)
    for (let z = -4; z <= 4; z++) for (let x = -4; x <= 4; x++) if (!(x === 1 && z === 0)) h.planStatus.set(key({ x, y: FEET, z }), 'partial');
    h.pos = { x: 6.5, y: FEET, z: 0.5 };
    const { f, run } = start(h, { center: { x: 0.5, y: FEET, z: 0.5 }, radius: 0, follow: false, maxRounds: 1, route: false });
    await run;
    expect(f.stats.harvested).toBe(1);
    expect(h.calls.find((c) => c.startsWith('goto'))).toBe('goto 1 0');
    expect(h.plans.every((p) => p.o?.maxWay !== undefined)).toBe(true);
    expect(h.gotos.every((g) => g.o?.digWay === false)).toBe(true);
    expect(f.stats.walksRefused).toBeGreaterThan(0);
  });

  it('a stand the goto finds no way to without digging is left and said; the next one is taken', async () => {
    const h = harness();
    field(h.w, 0, 0, 1, 1, 'carrots', 7);
    h.inv.add('carrot', 4);
    h.pos = { x: 1.5, y: FEET, z: 3.5 };
    // the first stand chosen has no walk without digging
    const goto0 = h.deps.skills.goto.bind(h.deps.skills);
    let first: Vec3 | undefined;
    h.deps.skills.goto = (g, o) => {
      if (!first && g.type === 'block') {
        first = g.p;
        return Promise.resolve({ ok: false, reason: 'unreachable' });
      }
      return goto0(g, o);
    };
    const { f, run } = start(h, { center: { x: 0.5, y: FEET, z: 0.5 }, radius: 0, follow: false, maxRounds: 3, route: false });
    await run;
    expect(f.stats.harvested).toBe(1);
    expect(h.said).toContain(`farm: no walk to the stand at ${first!.x} ${first!.y} ${first!.z} without digging; trying the next one`);
    expect(h.calls.find((c) => c.startsWith('goto'))).not.toBe(`goto ${first!.x} ${first!.z}`);
  });

  it('isSunk and wayBound', () => {
    expect(isSunk(SOIL - 1, SOIL)).toBe(true); // feet 2 below the farmland's top
    expect(isSunk(SOIL + 0.9375, SOIL)).toBe(false); // on the farmland
    expect(isSunk(FEET, SOIL)).toBe(false); // the rim
    expect(isSunk(SOIL + 0.9375, SOIL + 1)).toBe(true); // a terrace below the only cells it serves counts as below them
    expect(wayBound(14)).toBe(44);
    expect(wayBound(14, true)).toBe(108);
  });

  it('never stands in a hole of the field while a level stand reaches the cells; in it only for cells nothing else reaches', async () => {
    for (const walled of [false, true]) {
      const h = harness();
      field(h.w, 0, 0, 9, 9, null);
      // the middle is a dry pit 2 deep (the Realm's water hole): standing there reaches every cell
      h.w.set({ x: 4, y: SOIL, z: 4 }, 'air');
      h.w.set({ x: 4, y: SOIL - 1, z: 4 }, 'air');
      h.w.set({ x: 4, y: SOIL - 2, z: 4 }, 'stone');
      if (walled) {
        // no level stand at all: stone over every cell round the field and the farmland is no floor either
        for (let x = -5; x <= 13; x++) for (let z = -5; z <= 13; z++) if (x < 0 || x > 8 || z < 0 || z > 8) for (let y = FEET; y <= FEET + 2; y++) h.w.set({ x, y, z }, 'stone');
        const stand0 = h.deps.stand;
        h.deps.stand = (x, y, z) => (h.w.blockAt({ x, y, z })?.name === 'farmland' ? NaN : stand0(x, y, z));
      }
      h.inv.add('carrot', 100);
      const { f, run } = start(h, { route: false, maxRounds: 6 });
      await run;
      if (!walled) {
        expect(f.stats.planted).toBe(80);
        expect(f.stats.sunkStands).toBe(0);
        expect(h.calls.filter((c) => c === 'goto 4 4')).toHaveLength(0);
      } else {
        // the pit is the only stand: taken (its way out is planned first)
        expect(f.stats.sunkStands).toBeGreaterThan(0);
        expect(h.plans.some((p) => p.o?.from !== undefined)).toBe(true);
      }
    }
  });

  it('far from the field the bot walks there first (no stand planned from afar)', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 3, null);
    h.inv.add('carrot', 9);
    h.pos = { x: 60.5, y: FEET, z: 0.5 };
    const { f, run } = start(h, { center: { x: 1.5, y: FEET, z: 1.5 }, radius: 2, route: false });
    expect(await run).toBe('done');
    expect(f.stats.planted).toBe(9);
    expect(h.gotos[0]!.goal.type).toBe('near');
  });
});

describe('what the farm says', () => {
  it('foundLine and countText', () => {
    expect(countText(1408)).toBe('1 408');
    expect(countText(1234567)).toBe('1 234 567');
    expect(countText(57)).toBe('57');
    const empty = { cells: [], mature: [], growing: [], empty: [] };
    expect(foundLine(empty, [], '8 of 1 2 3')).toBe('farm: no farmland within 8 of 1 2 3; nothing to do');
    const cell = { soil: { x: 0, y: SOIL, z: 0 }, crop: { x: 0, y: FEET, z: 0 }, state: 'empty' as const, kind: undefined, growth: undefined };
    expect(foundLine({ cells: [cell], mature: [], growing: [], empty: [cell] }, [], 'r')).toBe('farm: 1 farmland: 1 empty, 0 ripe, 0 growing; no seed carried for 1 empty');
  });

  it('following on: a stand in another field is said, with how far and the range rule', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 3, null);
    field(h.w, 8, 0, 3, 3, null); // 5 columns of grass between: another field
    h.inv.add('carrot', 18);
    const { f, run } = start(h, { center: { x: 1.5, y: FEET, z: 1.5 }, radius: 8, route: false });
    expect(await run).toBe('done');
    expect(f.stats.planted).toBe(18);
    expect(f.stats.fieldMoves).toBe(1);
    expect(h.said.find((s) => s.startsWith('farm: moving on'))).toMatch(/^farm: moving on to another field: 9 farmland, \d+ blocks away at .* \(following: farmland found at the edge of a scan, within 64 of the start\)$/);
  });

  it('along the route: the same, once, for two fields within the radius', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 3, null);
    field(h.w, 8, 0, 3, 3, null);
    h.inv.add('carrot', 18);
    const { f, run } = start(h, { center: { x: 1.5, y: FEET, z: 1.5 }, radius: 8, route: true });
    expect(await run).toBe('done');
    expect(f.stats.planted).toBe(18);
    expect(f.stats.fieldMoves).toBe(1);
    expect(h.said.filter((s) => s.startsWith('farm: moving on to another field: 9 farmland'))).toHaveLength(1);
  });

  it('fieldOf: a 1- or 2-wide path or water line joins, 3 parts', () => {
    const cells = [0, 1, 3, 6, 10].map((x) => ({ soil: { x, y: SOIL, z: 0 }, crop: { x, y: FEET, z: 0 }, state: 'empty' as const, kind: undefined, growth: undefined }));
    expect(fieldOf(cells, { x: 0, y: SOIL, z: 0 }).size).toBe(4); // 0 1 3 6 (gaps of 1 and 2), not 10 (gap of 3)
  });

  it('!farm: what the farm says while it starts comes after the start line', async () => {
    const { registerFarmChat } = await import('../../../src/chat/commands-farm.ts');
    let run: ((c: { args: string[]; reply: (m: string) => void }) => void) | undefined;
    const chat = { register: (d: { name: string; run: typeof run }) => d.name === 'farm' && (run = d.run) } as never;
    registerFarmChat(chat, {
      farm: (_r, o) => {
        o?.onNote?.('farm: field of 9 farmland');
        return 'farming r=8';
      },
      farmStop: () => '',
      farmStatus: () => '',
      mine: () => '',
      mineStop: () => '',
      mineStatus: () => '',
    });
    const out: string[] = [];
    run!({ args: [], reply: (m: string) => out.push(m), line: {}, sender: { kind: 'console' } } as never);
    expect(out).toEqual(['farming r=8', 'farm: field of 9 farmland']);
  });

  it('!farm options: the route and the take-back when following; wait keeps the old loop', () => {
    const say = () => undefined;
    expect(farmOptions({ x: 1, y: 2, z: 3 }, 8, { onNote: say }, {})).toMatchObject({ follow: true, route: true, refill: true, say });
    expect(farmOptions({ x: 1, y: 2, z: 3 }, 8, {}, { farmRoute: () => false }).route).toBeUndefined();
    expect(farmOptions({ x: 1, y: 2, z: 3 }, 8, { wait: true }, {})).toMatchObject({ follow: false });
    expect(farmOptions({ x: 1, y: 2, z: 3 }, 8, { wait: true }, {}).route).toBeUndefined();
  });
});

// ---- the field and its route (route.ts) -------------------------------------------------------------------------

/** A grid of columns from a picture: F farmland, . grass (gap), ~ water (gap), = path (gap), # fence (stop), ? unknown. */
function grid(rows: string[]): (x: number, z: number, y: number) => ColumnKind {
  return (x, z) => {
    const ch = rows[z]?.[x];
    if (ch === undefined || ch === ' ') return { kind: 'stop' };
    if (ch === 'F') return { kind: 'field', y: SOIL };
    if (ch === '#') return { kind: 'stop' };
    if (ch === '?') return { kind: 'unknown' };
    return { kind: 'gap', y: SOIL };
  };
}

describe('floodField', () => {
  const find = (rows: string[], range = 64) => ({ classify: grid(rows), origin: { x: 0.5, y: FEET, z: 0.5 }, maxRange: range });
  it('joins across a path or a water line of 1 or 2, stops at a fence and at 3 columns of other ground', () => {
    const rows = ['FF~FF==FF...FF#FF'];
    const f = floodField([{ x: 0, y: SOIL, z: 0 }], find(rows));
    expect([...f.cells.values()].map((c) => c.x).sort((a, b) => a - b)).toEqual([0, 1, 3, 4, 7, 8]);
    const g = floodField([{ x: 12, y: SOIL, z: 0 }], find(rows));
    expect([...g.cells.values()].map((c) => c.x).sort((a, b) => a - b)).toEqual([12, 13]); // the fence at 14 stops it
    expect(g.stops).toBeGreaterThan(0);
  });

  it('finds the whole field past the radius, keeps unknown columns as its frontier and grows when they are known', () => {
    const rows = ['FFFFFFFFFF?FFFF'];
    const f = floodField([{ x: 0, y: SOIL, z: 0 }], find(rows));
    expect(f.cells.size).toBe(10);
    expect([...f.frontier.keys()]).toContain('10,0');
    rows[0] = 'FFFFFFFFFFFFFFF';
    floodField([], find(rows), f);
    expect(f.cells.size).toBe(15);
    expect(f.frontier.size).toBe(0);
  });

  it('stops at the range from the start', () => {
    const f = floodField([{ x: 0, y: SOIL, z: 0 }], find(['F'.repeat(40)], 20));
    expect(f.cells.size).toBe(21); // x 0..20: within 20 of the start's centre
    expect(f.capped).toBe(true);
  });
});

describe('planRoute', () => {
  /** Options on a grid of stands every column of a w x d field's rim and its rows, each reaching cells within r. */
  function setup(w: number, d: number, r = 4) {
    const cells = new Map<string, Vec3>();
    for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) cells.set(cellKey({ x, y: SOIL, z }), { x, y: SOIL, z });
    const options: StandOption[] = [];
    for (let x = -1; x <= w; x++)
      for (let z = -1; z <= d; z++) {
        const onFarmland = x >= 0 && x < w && z >= 0 && z < d;
        const reach = [...cells].filter(([, p]) => Math.hypot(p.x - x, p.z - z) <= r && !(p.x === x && p.z === z)).map(([k]) => k);
        options.push({ x, y: onFarmland ? SOIL : FEET, z, feet: onFarmland ? SOIL + 0.9375 : FEET, onFarmland, sunk: false, reach });
      }
    return { cells, options };
  }

  it('covers every cell, sweeps strip by strip along the long side in a serpentine, from the corner nearest the bot', () => {
    const { cells, options } = setup(40, 20);
    const plan = planRoute(cells, options, { x: -1, y: FEET, z: -1 });
    expect(plan.axis).toBe('x');
    // a stand's own cell is left to the next stand: every cell still covered
    expect(plan.uncovered).toHaveLength(0);
    const covered = new Set(plan.stands.flatMap((s) => s.reach));
    for (const k of cells.keys()) expect(covered.has(k)).toBe(true);
    // the first stand is at the bot's corner; along each strip x only goes one way (no back-and-forth)
    expect(plan.stands[0]!.x).toBeLessThanOrEqual(4);
    expect(plan.stands[0]!.z).toBeLessThanOrEqual(4);
    let turns = 0;
    for (let i = 2; i < plan.stands.length; i++) {
      const a = Math.sign(plan.stands[i - 1]!.x - plan.stands[i - 2]!.x);
      const b = Math.sign(plan.stands[i]!.x - plan.stands[i - 1]!.x);
      if (a !== 0 && b !== 0 && a !== b) turns++;
    }
    expect(turns).toBeLessThanOrEqual(Math.ceil(20 / 7)); // one turn per strip at most
    // far fewer stands than cells, and the walk about the strips' length
    expect(plan.stands.length).toBeLessThan(cells.size / 10);
    expect(plan.walk).toBeLessThan(40 * 4);
  });

  it('prefers stands off the farmland; a sunk stand only for cells nothing else reaches; no option: uncovered', () => {
    const { cells, options } = setup(5, 3);
    const plan = planRoute(cells, options, { x: -1, y: FEET, z: 1 });
    expect(plan.stands.filter((s) => s.onFarmland)).toHaveLength(0);
    const one = new Map([[cellKey({ x: 0, y: SOIL, z: 0 }), { x: 0, y: SOIL, z: 0 }]]);
    const k = cellKey({ x: 0, y: SOIL, z: 0 });
    const level: StandOption = { x: -1, y: FEET, z: 0, feet: FEET, onFarmland: false, sunk: false, reach: [k] };
    const hole: StandOption = { x: 1, y: SOIL - 1, z: 0, feet: SOIL - 1, onFarmland: false, sunk: true, reach: [k] };
    expect(planRoute(one, [hole, level]).stands).toEqual([level]);
    expect(planRoute(one, [hole]).stands).toEqual([hole]);
    expect(planRoute(one, []).uncovered).toEqual([k]);
  });
});

describe('FarmTask along the route', () => {
  it('a field with a water line and a path: plans it whole, says the plan, plants every cell from stands off the farmland', async () => {
    const h = harness();
    // 30 x 11, a water line along z = 5 and a path across at x = 15
    for (let x = 0; x < 30; x++)
      for (let z = 0; z < 11; z++) {
        if (z === 5) h.w.set({ x, y: SOIL, z }, 'water');
        else if (x === 15) h.w.set({ x, y: SOIL, z }, 'grass_path');
        else h.w.set({ x, y: SOIL, z }, 'farmland', { moisturized_amount: 7 });
      }
    h.inv.add('carrot', 400);
    h.pos = { x: -1.5, y: FEET, z: -1.5 };
    const { f, run } = start(h, { center: { x: 1.5, y: FEET, z: 1.5 }, radius: 4, route: true, refill: true });
    expect(await run).toBe('done');
    expect(f.stats.planted).toBe(29 * 10);
    expect(f.field.cells.size).toBe(290); // past the radius of 4: the whole field
    expect(h.said[0]).toMatch(/^farm: field of 290 farmland \(30 x 11\): 290 to plant, 0 to harvest, 0 growing; route of \d+ stands, about \d+ (s|min); needs 290 carrot, carrying 400$/);
    expect(f.stats.routePasses).toBe(1);
    expect(f.stats.stands).toBe(f.route!.stands.length);
    expect(f.stats.fieldMoves).toBe(0); // one field: no stand says it moved to another
    expect(h.said.filter((m) => m.includes('another field'))).toEqual([]);
    expect(f.endLine()).toMatch(/^farm: done, nothing left to harvest or plant: 290 farmland, none empty/);
    // a stand on the farmland only where it covers more: the rows by the water line no rim or path stand reaches
    const on = f.route!.stands.filter((s) => s.onFarmland);
    expect(on.length).toBeLessThan(f.route!.stands.length);
    expect(f.route!.stands.length).toBeLessThan(20);
  });

  it('a 9 x 9 round a water hole: a few stands, none in the hole, every cell planted', async () => {
    const h = harness();
    field(h.w, 0, 0, 9, 9, null);
    h.w.set({ x: 4, y: SOIL, z: 4 }, 'water');
    h.inv.add('carrot', 100);
    const { f, run } = start(h, { route: true });
    expect(await run).toBe('done');
    expect(f.stats.planted).toBe(80);
    expect(f.stats.sunkStands).toBe(0);
    expect(f.route!.stands.some((s) => s.sunk || (s.x === 4 && s.z === 4))).toBe(false);
    expect(f.route!.stands.length).toBeLessThanOrEqual(4);
  });

  it('a cell that changes after its stand (a crop broken) is put back: the next pass plants it', async () => {
    const h = harness();
    field(h.w, 0, 0, 20, 5, null);
    h.inv.add('carrot', 200);
    h.pos = { x: -1.5, y: FEET, z: 2.5 };
    const place0 = h.deps.skills.place.bind(h.deps.skills);
    let broken = false;
    h.deps.skills.place = async (p, o) => {
      const r = await place0(p, o);
      // once the bot works the far end, something breaks the crop at 0 0
      if (!broken && p.x >= 15 && h.w.blockAt({ x: 0, y: FEET, z: 0 })?.name === 'carrots') {
        broken = true;
        h.w.set({ x: 0, y: FEET, z: 0 }, 'air');
      }
      return r;
    };
    const { f, run } = start(h, { center: { x: 1.5, y: FEET, z: 2.5 }, radius: 4, route: true });
    expect(await run).toBe('done');
    expect(broken).toBe(true);
    expect(f.stats.planted).toBe(101);
    expect(f.stats.routePasses).toBe(2);
    expect(h.w.blockAt({ x: 0, y: FEET, z: 0 })?.name).toBe('carrots');
  });

  it('grows the route as more of the field loads', async () => {
    const h = harness();
    field(h.w, 0, 0, 30, 5, null);
    for (let x = 20; x < 30; x++) for (let z = -1; z <= 6; z++) h.w.unloaded.add(`${x},${z}`);
    h.inv.add('carrot', 200);
    h.pos = { x: -1.5, y: FEET, z: 2.5 };
    // the far end loads once the bot has stood near x 12
    const goto0 = h.deps.skills.goto.bind(h.deps.skills);
    h.deps.skills.goto = async (g, o) => {
      const r = await goto0(g, o);
      if (h.pos.x > 12) h.w.unloaded.clear();
      return r;
    };
    const { f, run } = start(h, { center: { x: 1.5, y: FEET, z: 2.5 }, radius: 4, route: true });
    expect(await run).toBe('done');
    expect(h.said[0]).toMatch(/^farm: field of 100 farmland \(20 x 5\): 100 to plant, 0 to harvest, 0 growing; it goes on out of view; route of/);
    expect(f.stats.planted).toBe(150);
    expect(f.stats.routePasses).toBe(1); // appended to the first route, not a second pass
    expect(f.stats.fieldMoves).toBe(0); // the same field, grown: no move said
  });

  it('a field longer than FIELD_RANGE (128): worked to 128 from the start, the end line says it goes on', async () => {
    const h = harness();
    field(h.w, 0, 0, 140, 1, null);
    h.inv.add('carrot', 200);
    h.pos = { x: -1.5, y: FEET, z: 0.5 };
    const { f, run } = start(h, { center: { x: 0.5, y: FEET, z: 0.5 }, radius: 4, route: true });
    expect(await run).toBe('done');
    expect(f.stats.planted).toBe(129); // x 0..128: within 128 of the start's centre (64 was the greedy loop's range)
    expect(f.endLine()).toMatch(/^farm: done, nothing left to harvest or plant: 129 farmland, none empty; the field goes on past what one run takes \(128 from the start, 16 641 cells\)/);
  });

  it('a field partly unloaded but remembered (the world cache surface) is known whole from the start', async () => {
    const h = harness();
    field(h.w, 0, 0, 30, 5, null);
    for (let x = 20; x < 30; x++) for (let z = -1; z <= 6; z++) h.w.unloaded.add(`${x},${z}`);
    // the cache remembers the far end: farmland, and a crop over some of it
    h.deps.surfaceAt = (x, z) => (x >= 20 && x < 30 && z >= 0 && z < 5 ? (z === 0 ? { name: 'carrots', y: FEET } : { name: 'farmland', y: SOIL }) : undefined);
    h.inv.add('carrot', 200);
    h.pos = { x: -1.5, y: FEET, z: 2.5 };
    const goto0 = h.deps.skills.goto.bind(h.deps.skills);
    h.deps.skills.goto = async (g, o) => {
      const r = await goto0(g, o);
      if (h.pos.x > 12) h.w.unloaded.clear();
      return r;
    };
    const { f, run } = start(h, { center: { x: 1.5, y: FEET, z: 2.5 }, radius: 4, route: true });
    expect(await run).toBe('done');
    expect(h.said[0]).toMatch(/^farm: field of 150 farmland \(30 x 5\): 100 to plant, 0 to harvest, 0 growing, 50 not in view/);
    expect(f.stats.planted).toBe(150);
  });
});
