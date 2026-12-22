// Track FD1: more crops and food.
//   - 0: the farm's own chest trip keeps to the unload chore's rules (MED3 on the Realm: `!farm 16` by a wheat field put
//     61 of the bot's carrots and its wheat seeds in the shed chest with autoUnload off): with autoUnload off nothing is
//     stored unless the inventory is full, and the food and seeds the unload keeps are never stored
//   - 1: `!farm` harvests and keeps up melons, pumpkins, sugar cane, sweet berries, cocoa and nether wart near its field
//     (skills/farm/extra.ts), counts them by crop, and `!get` knows them
//   - 2: `!fish` (skills/fish/job.ts): the catch counted by kind, the rod's wear and Mending, the place given up; the food
//     chore fishes with nothing to hunt near (tasks/process/food.ts FoodJob's fish phase, stock.ts fishWindow)
import { describe, expect, it } from 'vitest';
import { farmOptions } from '../../src/chat/commands-farm.ts';
import { cropForSeed } from '../../src/skills/farm/crops.ts';
import { cocoaLog, ExtraCrops, extraKindOf, extraLine, extraWorkAt, fruitOnStem, scanExtra, EXTRA_ITEMS } from '../../src/skills/farm/extra.ts';
import { depositPlan, FarmTask, type FarmDeps, type FarmKeepRules } from '../../src/skills/farm/farmer.ts';
import { bestRod, catchKind, FishJob, parseFishArgs, type FishJobDeps } from '../../src/skills/fish/job.ts';
import { fishWindow } from '../../src/skills/food/stock.ts';
import { heldBack, type UnloadSlot } from '../../src/skills/home/unloader.ts';
import { lookup } from '../../src/skills/items/catalog.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import { FoodJob, type FoodDeps, type FoodFisher } from '../../src/tasks/process/food.ts';
import { fishResult } from '../../src/tasks/process/fish.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../src/world/types.ts';

const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
const SOIL = -61;
const FEET = -60;
const st = (name: string, count: number, extra: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...extra });

class FakeWorld {
  readonly blocks = new Map<string, BlockInfo>();
  set(p: Vec3, name: string, states: Record<string, unknown> = {}): void {
    this.blocks.set(key(p), blockInfoOf(name, states));
  }
  blockAt(p: Vec3): BlockInfo | undefined {
    return this.blocks.get(key(p)) ?? (p.y < SOIL ? blockInfoOf('dirt') : p.y === SOIL ? blockInfoOf('grass_block') : blockInfoOf('air'));
  }
  find(pred: (b: BlockInfo, p: Vec3) => boolean, o?: { origin: Vec3; radius: number }): Vec3[] {
    const out: Vec3[] = [];
    for (const [k, b] of this.blocks) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      if (o && Math.hypot(x - o.origin.x, z - o.origin.z) > o.radius + 2) continue;
      if (pred(b, { x, y, z })) out.push({ x, y, z });
    }
    return out;
  }
}

class FakeInv {
  readonly slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
  selected = 0;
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
  /** One stack of exactly n (a second stack of the same item). */
  stack(name: string, n: number): void {
    const s = this.slots.findIndex((i) => !i);
    this.slots[s] = st(name, n);
  }
  take(name: string): boolean {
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

/** What each harvest gives in the fakes (a melon 5 slices, a cane block 1, a bush 3 berries, a pod 3 beans, wart 3). */
const DROPS: Record<string, [string, number][]> = {
  wheat: [
    ['wheat', 1],
    ['wheat_seeds', 1],
  ],
  melon_block: [['melon_slice', 5]],
  pumpkin: [['pumpkin', 1]],
  reeds: [['sugar_cane', 1]],
  cocoa: [['cocoa_beans', 3]],
  nether_wart: [['nether_wart', 3]],
};

interface H {
  w: FakeWorld;
  inv: FakeInv;
  pos: Vec3;
  calls: string[];
  said: string[];
  chest: Map<string, number>;
  /** Items dropped by harvests, picked up by the next collect. */
  lying: [string, number][];
  gotos: unknown[];
  deps: FarmDeps;
}

function harness(rules?: FarmKeepRules): H {
  const w = new FakeWorld();
  const inv = new FakeInv();
  const h: H = { w, inv, pos: { x: -2.5, y: FEET, z: 0.5 }, calls: [], said: [], chest: new Map(), lying: [], gotos: [], deps: undefined as never };
  const chestSlots = (): (ItemStack | null)[] => [...h.chest].map(([n, c]) => st(n, c));
  h.deps = {
    skills: {
      goto: (g) => {
        h.gotos.push(g);
        if (g.type === 'getToBlock') {
          // beside the block, never in it: the cell west of it at feet height
          h.pos = { x: g.p.x - 0.5, y: FEET, z: g.p.z + 0.5 };
          h.calls.push(`walk ${g.p.x} ${g.p.y} ${g.p.z}`);
        } else if (g.type === 'block') h.pos = { x: g.p.x + 0.5, y: h.deps.stand(g.p.x, g.p.y, g.p.z) ?? FEET, z: g.p.z + 0.5 };
        if (!Number.isFinite(h.pos.y)) h.pos.y = FEET;
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        const b = w.blockAt(p);
        h.calls.push(`dig ${b?.name} ${p.x} ${p.y} ${p.z}`);
        w.set(p, 'air');
        // a cane cut: the blocks over it pop too
        if (b?.name === 'reeds') for (let y = p.y + 1; w.blockAt({ x: p.x, y, z: p.z })?.name === 'reeds'; y++) {
          w.set({ x: p.x, y, z: p.z }, 'air');
          h.lying.push(['sugar_cane', 1]);
        }
        // (the field's drops straight into the inventory, as farm-route.test.ts's fake: the farm's own pickups are tested there)
        if (b?.name === 'wheat') {
          if (Number(b.states.growth) >= 7) for (const [n, c] of DROPS.wheat!) inv.add(n, c);
        } else if (b) for (const d of DROPS[b.name] ?? []) h.lying.push(d);
        return Promise.resolve({ ok: true, block: b?.name, ticks: 1 });
      },
      place: (p, o) => {
        const item = String(o?.item);
        h.calls.push(`place ${item} ${p.x} ${p.y} ${p.z}${o?.face ? ` ${o.face}` : ''}`);
        if (!inv.take(item)) return Promise.resolve({ ok: false, reason: 'no_item' });
        if (item === 'cocoa_beans') w.set(p, 'cocoa', { age: 0, direction: 0 });
        else if (item === 'nether_wart') w.set(p, 'nether_wart', { age: 0 });
        else {
          if (w.blockAt({ x: p.x, y: p.y - 1, z: p.z })?.name !== 'farmland') return Promise.resolve({ ok: false, reason: 'rejected' });
          w.set(p, cropForSeed(item)!.block, { growth: 0 });
        }
        return Promise.resolve({ ok: true, ticks: 3 });
      },
      collect: (_r, _t, o) => {
        const gained: Record<string, number> = {};
        let n = 0;
        for (const [name, c] of h.lying.splice(0)) {
          if (o?.filter && !o.filter(st(name, c))) {
            h.lying.push([name, c]);
            continue;
          }
          inv.add(name, c);
          gained[name] = (gained[name] ?? 0) + c;
          n += c;
        }
        return Promise.resolve({ ok: true, gained, pickedUp: n, skipped: 0, ticks: 0, corrections: 0 });
      },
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
    plan: (g, o) => {
      const p = g.type === 'block' ? g.p : undefined;
      const from = o?.from ?? h.pos;
      return { status: 'found', path: [], blocks: p ? Math.hypot(p.x + 0.5 - from.x, p.z + 0.5 - from.z) : 1 };
    },
    stand: (x, y, z) => {
      const floor = w.blockAt({ x, y, z });
      if (!floor) return undefined;
      if (floor.name === 'farmland') return y + 0.9375;
      const below = w.blockAt({ x, y: y - 1, z });
      if (!below) return undefined;
      return floor.boxes.length === 0 && below.boxes.length > 0 && below.name !== 'farmland' && w.blockAt({ x, y: y + 1, z })?.boxes.length === 0 ? y : NaN;
    },
    world: { blockAt: (p) => w.blockAt(p), find: (pred, o) => w.find(pred, o), inventory: inv },
    click: (p, item, o) => {
      const b = w.blockAt(p);
      h.calls.push(`use ${b?.name} ${p.x} ${p.y} ${p.z} ${item ?? `hand (not ${(o?.avoid ?? []).join(' ')})`}`);
      if (b?.name === 'sweet_berry_bush' && Number(b.states.growth) >= 2) {
        const after = blockInfoOf('sweet_berry_bush', { growth: 1 });
        w.blocks.set(key(p), after);
        h.lying.push(['sweet_berries', 3]);
        return Promise.resolve({ ok: true, before: b, after });
      }
      return Promise.resolve({ ok: false, reason: 'rejected' });
    },
    position: () => h.pos,
    ready: () => true,
    waitTicks: () => new Promise((r) => setTimeout(r, 0)),
    useBoneMeal: () => false,
    ...(rules ? { keepRules: () => rules } : {}),
  };
  return h;
}

function wheatField(w: FakeWorld, x0: number, z0: number, n: number, growth = 7): void {
  for (let x = x0; x < x0 + n; x++)
    for (let z = z0; z < z0 + n; z++) {
      w.set({ x, y: SOIL, z }, 'farmland', { moisturized_amount: 7 });
      w.set({ x, y: FEET, z }, 'wheat', { growth });
    }
}

const start = (h: H, o: Partial<Parameters<FarmTask['start']>[0]> = {}) => {
  const f = new FarmTask(h.deps);
  return { f, run: f.start({ center: { x: 2.5, y: FEET, z: 2.5 }, radius: 8, follow: true, say: (m) => h.said.push(m), ...o }) };
};

const RULES_OFF: FarmKeepRules = { autoUnload: false, foodReserve: 64, seedReserve: 32, fireworksKeep: 64, milkKeep: 2 };
const RULES_ON: FarmKeepRules = { ...RULES_OFF, autoUnload: true };

describe('FD1 0: the farm deposit keeps to the unload chore (MED3)', () => {
  /** MED3's case: a ripe wheat field, a chest by it, the bot carrying its own food: 64 + 61 carrots, 3 wheat seeds. */
  const med3 = (rules?: FarmKeepRules) => {
    const h = harness(rules);
    wheatField(h.w, 0, 0, 5);
    h.w.set({ x: -4, y: FEET, z: 2 }, 'chest');
    h.inv.add('carrot', 64);
    h.inv.stack('carrot', 61);
    h.inv.add('wheat_seeds', 3);
    return { h, ...start(h, { route: false, stash: true }) };
  };

  it('before the fix (no rules: the bare FarmTask): the end of the run stored the 61-carrot stack as surplus seed', async () => {
    const { h, run } = med3();
    expect(await run).toBe('done');
    expect(h.chest.get('carrot')).toBe(61); // the Realm's 61 carrots in the shed chest
  });

  it('autoUnload off: the run ends with everything carried, nothing in the chest (the harvest kept: the inventory is not full)', async () => {
    const { h, f, run } = med3(RULES_OFF);
    expect(await run).toBe('done');
    expect(f.stats.harvested).toBe(25);
    expect(f.stats.planted).toBe(25);
    expect([...h.chest.values()].reduce((a, b) => a + b, 0)).toBe(0);
    expect(h.inv.count('carrot')).toBe(125);
    expect(h.inv.count('wheat')).toBe(25);
    expect(h.inv.count('wheat_seeds')).toBe(3);
    expect(h.calls.some((c) => c.startsWith('walk -4'))).toBe(false); // no chest trip at all
  });

  it('autoUnload on: the stash keeps what the unload keeps (64 carrots of food, the seed reserve)', async () => {
    const { h, run } = med3(RULES_ON);
    expect(await run).toBe('done');
    // the unload would keep 64 carrots too (the food reserve with no other food carried): the 61 beyond it go, as !unload's
    expect(h.inv.count('carrot')).toBe(64);
    expect(h.inv.count('wheat_seeds')).toBe(3); // under the seed reserve: kept
  });

  it('a full inventory with autoUnload off: the harvest goes into the chest, the food and seeds the unload keeps stay', async () => {
    const h = harness(RULES_OFF);
    wheatField(h.w, 0, 0, 5);
    h.w.set({ x: -4, y: FEET, z: 2 }, 'chest');
    h.inv.add('carrot', 40);
    h.inv.add('potato', 20);
    h.inv.add('wheat_seeds', 10);
    h.inv.add('wheat', 64 * 4);
    for (let i = h.inv.freeSlots().length; i > 1; i--) h.inv.stack('cobblestone', 64);
    const { f, run } = start(h, { route: false, stash: true });
    expect(await run).toBe('done');
    expect(f.stats.trips).toBeGreaterThanOrEqual(1);
    expect(h.chest.get('wheat')).toBeGreaterThanOrEqual(64 * 4); // the produce
    expect(h.chest.get('carrot') ?? 0).toBe(0); // food the reserve keeps
    expect(h.chest.get('potato') ?? 0).toBe(0);
    expect(h.chest.get('cobblestone') ?? 0).toBe(0);
  });

  it('depositPlan with the unload reserve: the largest stacks up to the reserve stay; with no reserve the old plan', () => {
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[0] = st('carrot', 64);
    slots[1] = st('carrot', 61);
    slots[2] = st('wheat', 64);
    slots[3] = st('sweet_berries', 20);
    slots[4] = st('sugar_cane', 40);
    slots[5] = st('cooked_beef', 64);
    const unload: UnloadSlot[] = slots.flatMap((s, slot) => (s ? [{ slot, name: s.name, count: s.count }] : []));
    const keep = heldBack(unload, { foodReserve: 64, seedReserve: 32, fireworksKeep: 64 }).all;
    // 64 cooked beef fill the food reserve: the crops keep their seed reserve only (32 carrots), the berries none;
    // the sugar cane of one rocket round (fireworksKeep 64) stays
    expect(keep.get('carrot')).toBe(32);
    expect(keep.get('sweet_berries') ?? 0).toBe(0);
    expect(keep.get('sugar_cane')).toBe(24);
    const plan = depositPlan(slots, new Map(), 2, keep).map((s) => `${s.name} ${s.count}`);
    expect(plan).toEqual(['wheat 64', 'sweet_berries 20', 'carrot 61']); // the cane stack (40 >= 22) stays whole
    expect(depositPlan(slots, new Map(), 2).map((s) => `${s.name} ${s.count}`)).toEqual(['wheat 64', 'sweet_berries 20', 'sugar_cane 40', 'carrot 61']);
  });
});

describe('FD1 1: the other crops (skills/farm/extra.ts)', () => {
  it('a fruit counts only on a stem of its kind that grew it; a stem is never work', () => {
    const w = new FakeWorld();
    w.set({ x: 0, y: FEET, z: 0 }, 'melon_stem', { growth: 7, facing_direction: 5 }); // points east, at 1 0
    w.set({ x: 1, y: FEET, z: 0 }, 'melon_block');
    w.set({ x: 0, y: FEET, z: 1 }, 'melon_block'); // beside the stem but not the one it points at
    w.set({ x: 5, y: FEET, z: 0 }, 'pumpkin_stem', { growth: 7, facing_direction: 0 }); // grown, points nowhere
    w.set({ x: 6, y: FEET, z: 0 }, 'pumpkin');
    w.set({ x: 9, y: FEET, z: 9 }, 'pumpkin'); // a pumpkin in a build: no stem
    w.set({ x: 10, y: FEET, z: 0 }, 'melon_stem', { growth: 3, facing_direction: 0 });
    w.set({ x: 11, y: FEET, z: 0 }, 'melon_block'); // a stem not grown and pointing nowhere did not grow it
    const at = (p: Vec3) => w.blockAt(p);
    expect(fruitOnStem(at, { x: 1, y: FEET, z: 0 }, 'melon')).toBe(true);
    expect(fruitOnStem(at, { x: 0, y: FEET, z: 1 }, 'melon')).toBe(false);
    expect(fruitOnStem(at, { x: 6, y: FEET, z: 0 }, 'pumpkin')).toBe(true);
    expect(fruitOnStem(at, { x: 9, y: FEET, z: 9 }, 'pumpkin')).toBe(false);
    expect(fruitOnStem(at, { x: 11, y: FEET, z: 0 }, 'melon')).toBe(false);
    const s = scanExtra(at, (p, o) => w.find(p, o), [{ x: 5, y: FEET, z: 4 }], 12);
    expect(s.work.map((x) => `${x.kind} ${x.at.x}`).sort()).toEqual(['melon 1', 'pumpkin 6']);
    expect(s.work.every((x) => x.action === 'dig')).toBe(true);
  });

  it('sugar cane: the second block of a column of 2 or more, the bottom one stays; 1 tall is growing', () => {
    const w = new FakeWorld();
    for (let y = FEET; y < FEET + 3; y++) w.set({ x: 0, y, z: 0 }, 'reeds', { age: 0 });
    w.set({ x: 2, y: FEET, z: 0 }, 'reeds', { age: 5 });
    const at = (p: Vec3) => w.blockAt(p);
    expect(extraWorkAt(at, { x: 0, y: FEET, z: 0 }, at({ x: 0, y: FEET, z: 0 })!)).toEqual({ work: { kind: 'sugar_cane', at: { x: 0, y: FEET + 1, z: 0 }, action: 'dig' } });
    expect(extraWorkAt(at, { x: 0, y: FEET + 1, z: 0 }, at({ x: 0, y: FEET + 1, z: 0 })!)).toBeUndefined(); // an upper block is no column
    expect(extraWorkAt(at, { x: 2, y: FEET, z: 0 }, at({ x: 2, y: FEET, z: 0 })!)).toBe('growing');
  });

  it('berries are used at growth 3 and more; cocoa at age 2, planted again on its log face; nether wart at age 3 on soul sand', () => {
    const w = new FakeWorld();
    const at = (p: Vec3) => w.blockAt(p);
    w.set({ x: 0, y: FEET, z: 0 }, 'sweet_berry_bush', { growth: 3 });
    w.set({ x: 1, y: FEET, z: 0 }, 'sweet_berry_bush', { growth: 2 });
    expect(extraWorkAt(at, { x: 0, y: FEET, z: 0 }, at({ x: 0, y: FEET, z: 0 })!)).toEqual({ work: { kind: 'sweet_berries', at: { x: 0, y: FEET, z: 0 }, action: 'use' } });
    expect(extraWorkAt(at, { x: 1, y: FEET, z: 0 }, at({ x: 1, y: FEET, z: 0 })!)).toBe('growing');
    // a pod north of its log (the log at z + 1): the beans go on the log's north face
    w.set({ x: 5, y: FEET + 2, z: 1 }, 'jungle_log');
    w.set({ x: 5, y: FEET + 2, z: 0 }, 'cocoa', { age: 2, direction: 0 });
    expect(cocoaLog(at, { x: 5, y: FEET + 2, z: 0 }, at({ x: 5, y: FEET + 2, z: 0 }))).toEqual({ log: { x: 5, y: FEET + 2, z: 1 }, face: 'north' });
    expect(extraWorkAt(at, { x: 5, y: FEET + 2, z: 0 }, at({ x: 5, y: FEET + 2, z: 0 })!)).toEqual({ work: { kind: 'cocoa', at: { x: 5, y: FEET + 2, z: 0 }, action: 'dig', replant: { item: 'cocoa_beans', cell: { x: 5, y: FEET + 2, z: 0 }, face: 'north' } } });
    w.set({ x: 6, y: FEET + 2, z: 0 }, 'cocoa', { age: 1, direction: 0 });
    expect(extraWorkAt(at, { x: 6, y: FEET + 2, z: 0 }, at({ x: 6, y: FEET + 2, z: 0 })!)).toBe('growing');
    w.set({ x: 8, y: SOIL, z: 0 }, 'soul_sand');
    w.set({ x: 8, y: FEET, z: 0 }, 'nether_wart', { age: 3 });
    expect(extraWorkAt(at, { x: 8, y: FEET, z: 0 }, at({ x: 8, y: FEET, z: 0 })!)).toEqual({ work: { kind: 'nether_wart', at: { x: 8, y: FEET, z: 0 }, action: 'dig', replant: { item: 'nether_wart', cell: { x: 8, y: FEET, z: 0 }, face: 'up' } } });
    w.set({ x: 9, y: FEET, z: 0 }, 'nether_wart', { age: 2 });
    expect(extraWorkAt(at, { x: 9, y: FEET, z: 0 }, at({ x: 9, y: FEET, z: 0 })!)).toBe('growing');
    expect(extraLine(scanExtra(at, (p, o) => w.find(p, o), [{ x: 4, y: FEET, z: 0 }], 8))).toBe('farm: other crops: 1 sweet berries, 1 cocoa, 1 nether wart to harvest; 1 sweet berries, 1 cocoa, 1 nether wart growing');
  });

  /** A garden by a wheat field: two melons, a pumpkin, three cane columns, two ripe bushes, a ripe pod, two ripe warts. */
  const garden = (h: H): void => {
    wheatField(h.w, 0, 0, 3);
    h.w.set({ x: 6, y: FEET, z: 0 }, 'melon_stem', { growth: 7, facing_direction: 5 });
    h.w.set({ x: 7, y: FEET, z: 0 }, 'melon_block');
    h.w.set({ x: 6, y: FEET, z: 2 }, 'melon_stem', { growth: 7, facing_direction: 4 });
    h.w.set({ x: 5, y: FEET, z: 2 }, 'melon_block');
    h.w.set({ x: 6, y: FEET, z: 4 }, 'pumpkin_stem', { growth: 7, facing_direction: 3 });
    h.w.set({ x: 6, y: FEET, z: 5 }, 'pumpkin');
    for (const x of [-3, -4, -5]) for (let y = FEET; y < FEET + (x === -5 ? 1 : 3); y++) h.w.set({ x, y, z: 0 }, 'reeds', { age: 0 });
    h.w.set({ x: 0, y: FEET, z: -4 }, 'sweet_berry_bush', { growth: 3 });
    h.w.set({ x: 1, y: FEET, z: -4 }, 'sweet_berry_bush', { growth: 3 });
    h.w.set({ x: 3, y: FEET + 1, z: -6 }, 'jungle_log');
    h.w.set({ x: 3, y: FEET + 1, z: -5 }, 'cocoa', { age: 2, direction: 2 });
    h.w.set({ x: -2, y: SOIL, z: 5 }, 'soul_sand');
    h.w.set({ x: -2, y: FEET, z: 5 }, 'nether_wart', { age: 3 });
    h.w.set({ x: -1, y: SOIL, z: 5 }, 'soul_sand');
    h.w.set({ x: -1, y: FEET, z: 5 }, 'nether_wart', { age: 3 });
  };

  it('!farm: the field first, then every other crop near: harvested, the pod and the warts planted again, the stems and the cane bottoms kept', async () => {
    const h = harness(RULES_ON);
    garden(h);
    const { f, run } = start(h, { route: false });
    expect(await run).toBe('done');
    expect(f.stats.harvestedByCrop).toEqual({ wheat: 9, melon: 2, pumpkin: 1, sugar_cane: 2, sweet_berries: 2, cocoa: 1, nether_wart: 2 });
    expect(f.extra.stats.items).toEqual({ melon_slice: 10, pumpkin: 1, sugar_cane: 4, sweet_berries: 6, cocoa_beans: 3, nether_wart: 6 }); // picked up (1 bean and 2 warts went back in)
    expect(h.inv.count('cocoa_beans')).toBe(2);
    expect(h.inv.count('nether_wart')).toBe(4);
    expect(f.extra.stats.replanted).toBe(3);
    // the stems and the bottom cane blocks stand; the bushes are back to growth 1, the pod and warts planted
    expect(h.w.blockAt({ x: 6, y: FEET, z: 0 })!.name).toBe('melon_stem');
    expect(h.w.blockAt({ x: 6, y: FEET, z: 4 })!.name).toBe('pumpkin_stem');
    for (const x of [-3, -4, -5]) expect(h.w.blockAt({ x, y: FEET, z: 0 })!.name).toBe('reeds');
    expect(h.w.blockAt({ x: 0, y: FEET, z: -4 })!.states.growth).toBe(1);
    expect(h.w.blockAt({ x: 3, y: FEET + 1, z: -5 })!.name).toBe('cocoa');
    expect(h.calls).toContain(`place cocoa_beans 3 ${FEET + 1} -5 south`); // on the log's south face (the log is north of the pod)
    expect(h.calls).toContain(`place nether_wart -2 ${FEET} 5 up`);
    // never a stem dug, never a bush walked into (the walks end beside it), the bush used with no bone meal held
    expect(h.calls.filter((c) => c.startsWith('dig ') && c.includes('stem'))).toEqual([]);
    expect(h.calls.filter((c) => c.startsWith('use ')).sort()).toEqual([`use sweet_berry_bush 0 ${FEET} -4 hand (not bone_meal)`, `use sweet_berry_bush 1 ${FEET} -4 hand (not bone_meal)`]);
    expect(h.said).toContain('farm: other crops: 2 melon, 1 pumpkin, 2 sugar cane, 2 sweet berries, 1 cocoa, 2 nether wart to harvest; 1 sugar cane growing');
    expect(f.summary()).toMatch(/^farm: done, 19 harvested \(9 wheat, 2 melon, 1 pumpkin, 2 sugar cane, 2 sweet berries, 1 cocoa, 2 nether wart\), 12 planted/);
    expect(f.endLine()).toMatch(/; other crops: 2 melon, 1 pumpkin, 2 sugar cane, 2 sweet berries, 1 cocoa, 2 nether wart; planted again 1 of 1 cocoa, 2 of 2 nether wart; 30 items picked up \(/); // Track RF27: by crop
  });

  it('the route mode too; `only` (`!farm melon`, a `!get`) leaves the field and the other kinds alone', async () => {
    const h = harness(RULES_ON);
    garden(h);
    const { f, run } = start(h, { route: true, only: 'melon' });
    expect(await run).toBe('done');
    expect(f.stats.harvestedByCrop).toEqual({ melon: 2 });
    expect(h.w.blockAt({ x: 0, y: FEET, z: 0 })!.states.growth).toBe(7); // the wheat left ripe
    expect(f.endLine()).toBe('farm: done, 2 melon harvested; 10 melon_slice picked up'); // (Track RF28: the harvest said once)
    expect(h.said.some((s) => s.includes('farmland'))).toBe(false);
    const h2 = harness(RULES_ON);
    garden(h2);
    const r2 = start(h2, { route: true });
    expect(await r2.run).toBe('done');
    expect(r2.f.stats.harvested).toBe(19);
  });

  it('a pass stops when the inventory is full; nothing to store: it says so once and ends', async () => {
    const h = harness(RULES_ON);
    garden(h);
    for (let i = h.inv.freeSlots().length; i > 0; i--) h.inv.stack('cobblestone', 64);
    const { run } = start(h, { route: false, minFreeSlots: 1 });
    expect(await run).toBe('done');
    expect(h.said.filter((s) => s.startsWith('farm: inventory full and nothing the deposit may store'))).toHaveLength(1);
  });

  it('ExtraCrops alone: a work item whose walk fails is tried twice, then left', async () => {
    const h = harness();
    h.w.set({ x: 0, y: FEET, z: 0 }, 'sweet_berry_bush', { growth: 3 });
    let walks = 0;
    const x = new ExtraCrops({
      ...h.deps,
      skills: { ...h.deps.skills, goto: () => (walks++, Promise.resolve({ ok: false, reason: 'unreachable' })) },
      click: (p, i, o) => h.deps.click(p, i, o),
    });
    h.pos = { x: 20, y: FEET, z: 20 };
    expect(await x.pass({ centers: [{ x: 0, y: FEET, z: 0 }], radius: 8, go: () => true, minFree: 1 })).toBe('done');
    expect(walks).toBe(2);
    expect(x.stats.failed).toBe(2);
    expect(EXTRA_ITEMS.has('sweet_berries')).toBe(true);
  });

  it('the words and !get: melon slices, pumpkins, sugar cane, sweet berries, cocoa beans, nether wart', () => {
    expect(extraKindOf('Melons')).toBe('melon');
    expect(extraKindOf('sugar cane')).toBe('sugar_cane');
    expect(extraKindOf('minecraft:cocoa_beans')).toBe('cocoa');
    expect(extraKindOf('wheat')).toBeUndefined();
    const g = (w: string, n?: number) => {
      const f = lookup(w, n);
      return f.strategy === 'unknown' ? 'unknown' : `${f.item} <- !${f.command}`;
    };
    expect(g('melon', 20)).toBe('melon_slice <- !farm 16 melon');
    expect(g('melon_slices', 5)).toBe('melon_slice <- !farm 16 melon');
    expect(g('pumpkins')).toBe('pumpkin <- !farm 16 pumpkin');
    expect(g('sugar_cane', 30)).toBe('sugar_cane <- !farm 16 sugar_cane');
    expect(g('sweet_berries')).toBe('sweet_berries <- !farm 16 sweet_berries');
    expect(g('cocoa_beans')).toBe('cocoa_beans <- !farm 16 cocoa');
    expect(g('nether_wart')).toBe('nether_wart <- !farm 16 nether_wart');
    expect(g('wheat')).toBe('wheat <- !farm'); // the field's crops as before
    expect(farmOptions({ x: 0, y: 0, z: 0 }, 16, { only: 'melon' }, {})).toMatchObject({ only: 'melon', radius: 16 });
  });
});

// ---- fishing ------------------------------------------------------------------------------------------------------

describe('FD1 2: !fish', () => {
  it('the arguments, the catch kinds, the rod', () => {
    expect(parseFishArgs([])).toEqual({ n: 10 });
    expect(parseFishArgs(['16'])).toEqual({ n: 16 });
    expect(parseFishArgs(['5m'])).toEqual({ minutes: 5 });
    expect(parseFishArgs(['5', 'min'])).toEqual({ minutes: 5 });
    expect(parseFishArgs(['0'])).toEqual({ error: 'catches 1..256' });
    expect(parseFishArgs(['salmon'])).toEqual({ error: '"salmon" is no count or minutes' });
    expect(catchKind({ name: 'cod' })).toBe('fish');
    expect(catchKind({ name: 'saddle' })).toBe('treasure');
    expect(catchKind({ name: 'bow', enchants: [{ id: 19, lvl: 2 }] })).toBe('treasure');
    expect(catchKind({ name: 'fishing_rod' })).toBe('junk'); // a worn plain rod
    expect(catchKind({ name: 'bowl' })).toBe('junk');
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[3] = st('fishing_rod', 1, { damage: 10 });
    slots[4] = st('fishing_rod', 1, { damage: 200, enchants: [{ id: 26, lvl: 1 }] }); // Mending
    slots[5] = st('fishing_rod', 1, { damage: 379, enchants: [{ id: 24, lvl: 3 }] }); // Lure III but at the wear limit
    expect(bestRod(slots, 5)).toBe(4); // Mending first, the worn-out Lure rod never
    expect(bestRod(slots, 2)).toBe(5); // with 2 kept the Lure rod has 3 uses: it bites sooner
  });

  /** A fake cast: every `every`-th cast bites after `ms`, its catch (the next of `loot`) arrives two ticks after the reel. */
  const fishRig = (o: { loot: string[]; every?: number; mendBack?: number; spot?: string; clockStep?: number }) => {
    const inv = new FakeInv();
    inv.slots[0] = st('fishing_rod', 1, { damage: 50, enchants: [{ id: 26, lvl: 1 }] });
    let now = 0;
    let casts = 0;
    let pendingCatch: string | undefined;
    let wait = 0;
    const deps: FishJobDeps = {
      cast: async (slot, _water, c) => {
        casts++;
        now += o.clockStep ?? 20_000;
        if (casts % (o.every ?? 1) !== 0) return { bite: false, why: 'no bite', ms: 60_000 };
        const rod = inv.slots[slot]!;
        inv.slots[slot] = { ...rod, damage: Math.max(0, (rod.damage ?? 0) + 1 - (o.mendBack ?? 0)) };
        pendingCatch = o.loot.shift();
        wait = 2;
        await c.afterReel?.();
        return { bite: true, ms: 15_000 };
      },
      inventory: inv,
      spot: () => o.spot ?? { stand: { x: 0, y: FEET, z: 0 }, water: { x: 3, y: FEET - 1, z: 0 } },
      walkTo: () => Promise.resolve(undefined),
      rodInHand: () => Promise.resolve(0),
      wearLimit: () => 5,
      position: () => ({ x: 0.5, y: FEET, z: 0.5 }),
      waitTicks: () => {
        if (pendingCatch && --wait <= 0) {
          inv.add(pendingCatch, 1);
          pendingCatch = undefined;
        }
        return Promise.resolve();
      },
      cook: () => Promise.resolve('cooked 2 cooked_cod'),
      now: () => now,
    };
    return { inv, deps, casts: () => casts };
  };

  it('n catches: counted by kind as they come, the Mending rod\'s uses back, the raw fish cooked after', async () => {
    const r = fishRig({ loot: ['cod', 'cod', 'bowl', 'enchanted_book', 'salmon'], mendBack: 4 });
    const job = new FishJob({ n: 5 });
    expect(await job.run(r.deps, () => false)).toBe(true);
    expect(job.stats.caught).toEqual({ cod: 2, bowl: 1, enchanted_book: 1, salmon: 1 });
    expect(job.stats.kinds).toEqual({ fish: 3, treasure: 1, junk: 1 });
    expect(job.stats.mended).toBe(20); // 4 back a catch (the reel's own use spent and 3 more), 5 catches
    expect(job.fish).toBe(3);
    // (Track RF28: at most about 180 characters: the catch rate left out of this one's 187)
    expect(job.endLine()).toBe('fish: done: 5 catches in 1.7 min (2 cod, 1 salmon, 1 enchanted_book, 1 bowl); of them 1 treasure, 1 junk; the rod got 20 uses back by Mending; cooked 2 cooked_cod');
    expect(fishResult(job)).toMatchObject({ state: 'done', got: 5 });
  });

  it('minutes: the casts go on until the time fished is up; three casts in a row with no bite give the place up', async () => {
    const r = fishRig({ loot: ['cod', 'cod', 'cod', 'cod'], clockStep: 60_000 });
    const job = new FishJob({ ms: 3 * 60_000, cook: false });
    await job.run(r.deps, () => false);
    expect(job.why).toBe('3 min up');
    expect(job.catches).toBe(3);
    const bad = fishRig({ loot: [], every: 100 });
    const j2 = new FishJob({ n: 4 });
    await j2.run(bad.deps, () => false);
    expect(j2.why).toBe(`the casts from 0 ${FEET} 0 do not reach the water`);
    expect(j2.stats.badSpots).toBe(1);
    expect(fishResult(j2)).toMatchObject({ state: 'failed', got: 0 });
    const none = fishRig({ loot: [], spot: 'no open water within 32 blocks' });
    const j3 = new FishJob({ n: 4 });
    await j3.run(none.deps, () => false);
    expect(j3.why).toBe('no open water within 32 blocks');
    expect(none.casts()).toBe(0);
  });

  it('the food chore: a fish phase (no hunt) gains the fish the fisher brings, goes on after a pause, then cooks; the window', async () => {
    const calls: { want: number; ms: number }[] = [];
    let paused = true;
    const fisher: FoodFisher = {
      ready: () => ({ ok: true, walk: 4, ms: 300_000 }),
      fish: (want, ms) => {
        calls.push({ want, ms });
        if (paused) return Promise.resolve({ fish: 1, catches: 2, ms: 60_000, why: 'stopped', line: 'fish: stopped: 2 catches' });
        return Promise.resolve({ fish: want, catches: want, ms: 90_000, why: 'done', line: `fish: done: ${want} catches` });
      },
    };
    const cooked: string[] = [];
    const d = { inventory: { slots: [st('cod', 4)] }, cooker: { canCook: () => true, furnaces: () => [{ x: 0, y: 0, z: 0 }], phase: 'idle', cook: () => (cooked.push('cook'), Promise.resolve({ ok: true, reason: 'done', cooked: { cooked_cod: 4 }, fuel: {}, ticks: 1 })) } } as unknown as FoodDeps;
    const job = new FoodJob(5, { hunt: false, cook: true, fish: { fisher, ms: 300_000 } });
    expect(job.phase).toBe('fish');
    let cancel = true;
    expect(await job.run(d, () => cancel)).toBe(false); // paused mid-fishing
    paused = false;
    cancel = false;
    expect(await job.run(d, () => cancel)).toBe(true);
    expect(calls).toEqual([
      { want: 5, ms: 300_000 },
      { want: 4, ms: 240_000 },
    ]);
    expect(job.result()).toMatchObject({ ok: true, gained: 5, fished: 'fish: done: 4 catches' });
    expect(cooked).toEqual(['cook']);
    // a fishing of 5 min from a bank 4 blocks off: by day with the time to be back by 11000; not with the clock unknown
    expect(fishWindow(1000, 300_000, 4)).toBe(true);
    expect(fishWindow(4900, 300_000, 4)).toBe(true); // 4900 + 6000 + 37 of walking
    expect(fishWindow(5000, 300_000, 4)).toBe(false);
    expect(fishWindow(13000, 300_000, 4)).toBe(false);
    expect(fishWindow(undefined, 300_000, 4)).toBe(false);
  });
});
