// Farming: crop model, field scan, reach and trampling rules, and the
// FarmTask loop against a fake world and fake skills; plus the !farm / !mine chat parsing.
import { describe, expect, it } from 'vitest';
import type { Chat, CommandDef } from '../../../src/chat/chat.ts';
import { DEFAULT_FARM_RADIUS, registerFarmChat, type FarmController } from '../../../src/chat/commands-farm.ts';
import { CROPS, cropForSeed, fieldCell, growthOf, isMature, scanField } from '../../../src/skills/farm/crops.ts';
import { addArea, FarmTask, FARM_FOLLOW_AREAS, eyeAt, farmlandDrop, floorOf, routeTramples, sweepCells, sweepRows, shortenWalk, walkLength, SWEEP_COVER, workInReach, type FarmDeps, type FarmPlan } from '../../../src/skills/farm/farmer.ts';
import { hotbarRoom } from '../../../src/skills/place/place.ts';
import { blockInfoOf } from '../../../src/skills/terrain/shapes.ts';
import type { BlockInfo, ItemStack, Vec3 } from '../../../src/world/types.ts';

const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
const SOIL = -61;
const FEET = -60;

class FakeWorld {
  readonly blocks = new Map<string, BlockInfo>();
  set(p: Vec3, name: string, states: Record<string, unknown> = {}): void {
    this.blocks.set(key(p), blockInfoOf(name, states));
  }
  blockAt(p: Vec3): BlockInfo {
    return this.blocks.get(key(p)) ?? (p.y < SOIL ? blockInfoOf('dirt') : p.y === SOIL ? blockInfoOf('grass_block') : blockInfoOf('air'));
  }
  find(pred: (b: BlockInfo, p: Vec3) => boolean): Vec3[] {
    const out: Vec3[] = [];
    for (const [k, b] of this.blocks) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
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
  take(name: string, n = 1): boolean {
    const s = this.slots.findIndex((i) => i?.name === name);
    if (s < 0) return false;
    const i = this.slots[s]!;
    this.slots[s] = i.count > n ? { ...i, count: i.count - n } : null;
    return true;
  }
  freeSlots(): number[] {
    return this.slots.map((s, i) => (s ? -1 : i)).filter((i) => i >= 0);
  }
  count(name: string): number {
    return this.slots.reduce((a, s) => a + (s?.name === name ? s.count : 0), 0);
  }
}

/** A field of w x d farmland at (x0, SOIL, z0) with `crop` at `growth` (null = empty). */
function field(w: FakeWorld, x0: number, z0: number, wd: number, d: number, crop: string | null, growth = 7): void {
  for (let x = x0; x < x0 + wd; x++) {
    for (let z = z0; z < z0 + d; z++) {
      w.set({ x, y: SOIL, z }, 'farmland', { moisturized_amount: 7 });
      if (crop) w.set({ x, y: FEET, z }, crop, { growth });
    }
  }
}

describe('crops', () => {
  it('knows the four crops, their seeds and growth', () => {
    expect(Object.keys(CROPS).sort()).toEqual(['beetroot', 'carrots', 'potatoes', 'wheat']);
    expect(cropForSeed('carrot')?.block).toBe('carrots');
    expect(cropForSeed('wheat_seeds')?.produce).toBe('wheat');
    expect(growthOf(blockInfoOf('wheat', { growth: 5 }))).toBe(5);
    expect(growthOf(blockInfoOf('dirt'))).toBeUndefined();
    expect(isMature(blockInfoOf('potatoes', { growth: 7 }))).toBe(true);
    expect(isMature(blockInfoOf('beetroot', { growth: 6 }))).toBe(false);
  });

  it('classifies field cells and remembers the crop for empty ones', () => {
    const w = new FakeWorld();
    field(w, 0, 0, 3, 1, 'wheat', 7);
    w.set({ x: 1, y: FEET, z: 0 }, 'carrots', { growth: 2 });
    w.set({ x: 2, y: FEET, z: 0 }, 'air');
    w.set({ x: 3, y: SOIL, z: 0 }, 'farmland');
    w.set({ x: 3, y: FEET, z: 0 }, 'stone');
    const at = (p: Vec3) => w.blockAt(p);
    expect(fieldCell(at, { x: 0, y: SOIL, z: 0 }).state).toBe('mature');
    expect(fieldCell(at, { x: 1, y: SOIL, z: 0 })).toMatchObject({ state: 'growing', growth: 2, kind: CROPS.carrots });
    expect(fieldCell(at, { x: 3, y: SOIL, z: 0 }).state).toBe('blocked');
    const scan = scanField(at, (pred) => w.find(pred), { x: 1.5, y: FEET, z: 0.5 }, 4);
    expect(scan.cells).toHaveLength(4);
    expect(scan.mature).toHaveLength(1);
    expect(scan.growing).toHaveLength(1);
    // the empty cell takes the most common crop of the field (a tie: the first)
    expect(scan.empty).toHaveLength(1);
    expect(scan.empty[0]!.kind).toBeDefined();
    const mem = new Map([['2,-61,0', CROPS.beetroot!]]);
    expect(scanField(at, (pred) => w.find(pred), { x: 1.5, y: FEET, z: 0.5 }, 4, mem).empty[0]!.kind).toBe(CROPS.beetroot);
    // outside the radius
    expect(scanField(at, (pred) => w.find(pred), { x: 10.5, y: FEET, z: 0.5 }, 4).cells).toHaveLength(0);
  });
});

describe('reach and trampling rules', () => {
  const cell = (x: number, z: number) => fieldCell((p) => (p.y === SOIL ? blockInfoOf('farmland') : blockInfoOf('wheat', { growth: 7 })), { x, y: SOIL, z });

  it('reaches the middle of a 9-wide field from its edge for harvest and planting, with the planning margin only for harvest', () => {
    // field x 0..8; the bot stands on the grass at x = -1 (feet -60)
    const eye = eyeAt(-1, FEET, 4);
    expect(workInReach(eye, 'harvest', cell(4, 4), 0)).toBe(true);
    expect(workInReach(eye, 'plant', cell(4, 4), 0)).toBe(true);
    expect(workInReach(eye, 'plant', cell(4, 4), 0.35)).toBe(false); // 4.78 + margin > 5
    expect(workInReach(eye, 'harvest', cell(5, 4), 0)).toBe(false);
  });

  it('farmlandDrop: the deepest fall onto farmland of a route', () => {
    const at = (p: Vec3) => (p.y === SOIL && p.x >= 2 ? blockInfoOf('farmland') : p.y < FEET ? blockInfoOf('grass_block') : blockInfoOf('air'));
    const route = (feet0: number, x: number) => [{ x: 0, y: FEET, z: 0, feet: feet0, move: 'start' }, { x, y: SOIL, z: 0, feet: SOIL + 0.9375, move: 'drop' }];
    expect(farmlandDrop(route(SOIL + 0.9375 + 1, 2), at)).toBeCloseTo(1, 6);
    expect(farmlandDrop(route(SOIL + 0.9375 + 0.5, 2), at)).toBe(0);
    expect(farmlandDrop(route(SOIL + 0.9375 + 2, 1), at)).toBe(0); // onto grass
    // a jump landing on farmland counts as a fall of 1 (parkour over a water line, a jump out of the water)
    const hop = (move: string, x: number) => [{ x: 0, y: SOIL, z: 0, feet: SOIL + 0.9375, move: 'start' }, { x, y: SOIL, z: 0, feet: SOIL + 0.9375, move }];
    expect(farmlandDrop(hop('parkour', 2), at)).toBe(1);
    expect(farmlandDrop(hop('swimOut', 2), at)).toBe(1);
    expect(farmlandDrop(hop('jump', 2), at)).toBe(1);
    expect(farmlandDrop(hop('walk', 2), at)).toBe(0); // walking never tramples
    expect(farmlandDrop(hop('parkour', 1), at)).toBe(0); // onto grass
    expect(routeTramples(hop('parkour', 2), at)).toBe(true);
  });

  it('hotbarRoom: an empty hotbar slot, else parks the least useful item (not a tool, not the selected one)', () => {
    const st = (name: string): ItemStack => ({ name, networkId: 1, count: 1, metadata: 0 });
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[3] = st('cobblestone');
    expect(hotbarRoom(slots, 0, 20, () => false)).toEqual({ dst: 0 });
    for (let s = 0; s < 9; s++) slots[s] = st(s === 4 ? 'dirt' : 'iron_pickaxe');
    slots[20] = st('carrot');
    expect(hotbarRoom(slots, 4, 20, (i) => i.name === 'carrot')).toEqual({ dst: 4, park: 9 }); // dirt, even selected, before a tool
    slots[4] = st('iron_sword');
    expect(hotbarRoom(slots, 0, 20, (i) => i.name === 'carrot')).toEqual({ dst: 8, park: 9 }); // all tools: the highest unselected
    for (let s = 9; s < 36; s++) slots[s] = st('stone');
    expect(hotbarRoom(slots, 0, 20, () => false)).toBeUndefined(); // no free main slot to park in
  });

  it('finds the floor block of a node and refuses drops onto farmland', () => {
    expect(floorOf(0, SOIL, 0, SOIL + 0.9375)).toEqual({ x: 0, y: SOIL, z: 0 }); // standing on farmland
    expect(floorOf(0, FEET, 0, FEET)).toEqual({ x: 0, y: SOIL, z: 0 });
    const w = new FakeWorld();
    w.set({ x: 2, y: SOIL, z: 0 }, 'farmland');
    const at = (p: Vec3) => w.blockAt(p);
    const path = (move: string, x: number, y: number, feet: number) => [{ x: 0, y: FEET + 1, z: 0, feet: FEET + 1, move: 'start' }, { x, y, z: 0, feet, move }];
    expect(routeTramples(path('drop', 2, SOIL, SOIL + 0.9375), at)).toBe(true);
    expect(routeTramples(path('climb', 2, SOIL, SOIL + 0.9375), at)).toBe(false); // down a ladder: no fall
    expect(routeTramples(path('drop', 3, FEET, FEET), at)).toBe(false); // onto grass
    // the 0.0625 step from grass onto farmland is a 'drop' for the planner, not a fall
    expect(routeTramples([{ x: 1, y: FEET, z: 0, feet: FEET, move: 'start' }, { x: 2, y: SOIL, z: 0, feet: SOIL + 0.9375, move: 'drop' }], at)).toBe(false);
  });
});

// ---- the loop ---------------------------------------------------------------------------------------

interface Harness {
  w: FakeWorld;
  inv: FakeInv;
  pos: Vec3;
  calls: string[];
  chest: Map<string, number>;
  deps: FarmDeps;
  boneMeal: boolean;
  /** goto targets whose route "drops onto farmland" (plan). */
  trampleAt: Set<string>;
  /** How far those routes fall onto the farmland (default 1.0625: one terrace). */
  fall: number;
  /** Runs after each dig (tests that trample a cell). */
  afterDig?: () => void;
}

function harness(): Harness {
  const w = new FakeWorld();
  const inv = new FakeInv();
  const h: Harness = { w, inv, pos: { x: -2.5, y: FEET, z: 0.5 }, calls: [], chest: new Map(), deps: undefined as never, boneMeal: true, trampleAt: new Set(), fall: 1.0625 };
  const skills: FarmDeps['skills'] = {
    goto: (g) => {
      const p = g.type === 'block' || g.type === 'getToBlock' ? { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 } : g.type === 'near' ? { x: g.p.x, y: FEET, z: g.p.z } : g.type === 'xz' ? { x: g.x, y: FEET, z: g.z } : { x: 0, y: FEET, z: 0 };
      h.calls.push(`goto ${Math.floor(p.x)} ${Math.floor(p.z)}`);
      h.pos = p;
      return Promise.resolve({ ok: true });
    },
    dig: (p) => {
      const b = w.blockAt(p);
      h.calls.push(`dig ${p.x} ${p.z}`);
      w.set(p, 'air');
      if (b?.name === 'wheat' && Number(b.states.growth) >= 7) {
        inv.add('wheat', 1);
        inv.add('wheat_seeds', 2);
      }
      h.afterDig?.();
      return Promise.resolve({ ok: true, block: b?.name, ticks: 1 });
    },
    place: (p, o) => {
      const item = String(o?.item);
      h.calls.push(`place ${p.x} ${p.z} ${item}`);
      if (w.blockAt({ x: p.x, y: p.y - 1, z: p.z }).name !== 'farmland') return Promise.resolve({ ok: false, reason: 'rejected' });
      if (!inv.take(item)) return Promise.resolve({ ok: false, reason: 'no_item' });
      w.set(p, cropForSeed(item)!.block, { growth: 0 });
      return Promise.resolve({ ok: true, ticks: 3 });
    },
    collect: () => Promise.resolve({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 0, corrections: 0 }),
    open: () => Promise.resolve({ ok: true, view: { id: 2, slots: [] }, open: { id: 2, type: 'container', pos: { x: 0, y: 0, z: 0 } } as never }),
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
  };
  h.deps = {
    skills,
    plan: (g): FarmPlan => {
      const p = g.type === 'block' ? g.p : { x: 0, y: 0, z: 0 };
      return h.trampleAt.has(key(p)) ? { status: 'found', path: [{ x: -1, y: FEET + 1, z: 0, feet: SOIL + 0.9375 + h.fall, move: 'start' }, { x: 0, y: SOIL, z: 0, feet: SOIL + 0.9375, move: 'drop' }] } : { status: 'found', path: [] };
    },
    // the grass around the field is standable at feet -60, farmland at -60.0625 (node y -61)
    stand: (x, y, z) => {
      const floor = w.blockAt({ x, y, z });
      if (floor.name === 'farmland') return y + 0.9375;
      const below = w.blockAt({ x, y: y - 1, z });
      return y === FEET && floor.boxes.length === 0 && below.name !== 'farmland' ? y : NaN;
    },
    world: {
      blockAt: (p) => w.blockAt(p),
      find: (pred) => w.find(pred),
      inventory: inv,
    },
    click: (p, item) => {
      h.calls.push(`click ${p.x} ${p.z} ${item}`);
      const b = w.blockAt(p);
      if (item?.endsWith('_hoe') && inv.count(item) > 0 && (b.name === 'dirt' || b.name === 'grass_block')) {
        w.set(p, 'farmland', { moisturized_amount: 7 });
        return Promise.resolve({ ok: true });
      }
      if (item !== 'bone_meal' || !inv.take('bone_meal')) return Promise.resolve({ ok: false, reason: 'no_item' });
      w.set(p, b.name, { growth: Math.min(7, Number(b.states.growth) + 3) });
      return Promise.resolve({ ok: true });
    },
    position: () => h.pos,
    ready: () => true,
    waitTicks: () => {
      return new Promise((r) => setTimeout(r, 0));
    },
    useBoneMeal: () => h.boneMeal,
  };
  return h;
}

describe('FarmTask: following the field', () => {
  it('a strip 30 long with radius 3: works its way along it (the field beyond the radius comes into view), then ends done', async () => {
    const h = harness();
    field(h.w, 0, 0, 30, 1, 'wheat', 7);
    h.inv.add('wheat_seeds', 2);
    const f = new FarmTask(h.deps);
    expect(await f.start({ center: { x: 0.5, y: FEET, z: 0.5 }, radius: 3, follow: true })).toBe('done');
    expect(f.stats.harvested).toBe(30);
    expect(f.stats.planted).toBe(30);
    expect(f.stats.waits).toBe(0);
    expect(f.areas.length).toBeGreaterThan(1);
    for (let x = 0; x < 30; x++) expect(h.w.blockAt({ x, y: FEET, z: 0 })).toMatchObject({ name: 'wheat', states: { growth: 0 } });
  });

  it('empty farmland with no crop known: plants the seed carried most, then ends done when the seeds run out', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 3, null);
    h.inv.add('potato', 5);
    h.inv.add('wheat_seeds', 2);
    const f = new FarmTask(h.deps);
    expect(await f.start({ center: { x: 1.5, y: FEET, z: 1.5 }, radius: 2, follow: true })).toBe('done');
    expect(f.stats.planted).toBe(7);
    expect(h.inv.count('potato')).toBe(0);
    expect(h.inv.count('wheat_seeds')).toBe(0);
    const crops = [...h.w.blocks.values()].filter((b) => b.name === 'potatoes' || b.name === 'wheat');
    expect(crops.filter((b) => b.name === 'potatoes')).toHaveLength(5);
  });

  it('Track E6: a stand where nothing gets done is left (a dry 3 x 3 plot: the middle reached every cell, the body next to one)', async () => {
    const h = harness();
    h.pos = { x: 1.5, y: FEET, z: 1.5 };
    field(h.w, 0, 0, 3, 3, null);
    h.w.set({ x: 1, y: SOIL, z: 1 }, 'grass_block');
    // walls round it out to 5: the middle is the only stand off the farmland in reach of every cell
    for (let x = -6; x <= 8; x++) for (let z = -6; z <= 8; z++) if (x < 0 || x > 2 || z < 0 || z > 2) h.w.set({ x, y: FEET, z }, 'stone');
    h.inv.add('wheat_seeds', 8);
    // the body stops 0.3 off the middle's centre, next to the cell at 1 2: the server would refuse that planting
    const skills = h.deps.skills;
    const goto = skills.goto.bind(skills);
    skills.goto = async (g, o) => {
      const r = await goto(g, o);
      if (g.type === 'block' && g.p.x === 1 && g.p.z === 1) h.pos = { x: 1.5, y: FEET, z: 1.8 };
      return r;
    };
    const f = new FarmTask(h.deps);
    expect(await f.start({ center: { x: 1.5, y: FEET, z: 1.5 }, radius: 2, follow: true })).toBe('done');
    expect(f.stats.planted).toBe(8);
    expect(h.calls.filter((c) => c === 'goto 1 1').length).toBeLessThanOrEqual(3);
  });

  it('the scan centres: not near another one, not beyond the range, at most FARM_FOLLOW_AREAS', () => {
    const start = { x: 0, y: FEET, z: 0 };
    const areas = [start];
    expect(addArea(areas, { x: 2, y: FEET, z: 0 }, start, 8, 64)).toBe(false); // within half the radius
    expect(addArea(areas, { x: 10, y: FEET, z: 0 }, start, 8, 64)).toBe(true);
    expect(addArea(areas, { x: 70, y: FEET, z: 0 }, start, 8, 64)).toBe(false); // beyond the range
    for (let i = 0; i < 200; i++) addArea(areas, { x: 20 + i * 5, y: FEET, z: 20 }, start, 8, 1000);
    expect(areas.length).toBe(FARM_FOLLOW_AREAS);
  });
});

describe('FarmTask', () => {
  it('harvests a mature 3 x 3 field from off-field cells and replants every crop', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 3, 'wheat', 7);
    h.inv.add('wheat_seeds', 2);
    const f = new FarmTask(h.deps);
    const done = f.start({ center: { x: 1.5, y: FEET, z: 1.5 }, radius: 1, maxRounds: 3, waitTicks: 20 });
    expect(await done).toBe('idle');
    expect(f.stats.harvested).toBe(9);
    expect(f.stats.planted).toBe(9);
    for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) expect(h.w.blockAt({ x, y: FEET, z })).toMatchObject({ name: 'wheat', states: { growth: 0 } });
    // never stood on the farmland: every goto target is off the 3 x 3
    for (const c of h.calls.filter((c) => c.startsWith('goto'))) {
      const [, x, z] = c.split(' ').map(Number) as [number, number, number];
      expect(x >= 0 && x <= 2 && z >= 0 && z <= 2, c).toBe(false);
    }
    expect(h.inv.count('wheat')).toBe(9);
  });

  it('bone meals growing crops until mature, then harvests and replants; not with useBoneMeal() false', async () => {
    const h = harness();
    field(h.w, 0, 0, 1, 1, 'wheat', 0);
    h.inv.add('bone_meal', 5);
    h.boneMeal = false;
    const f = new FarmTask(h.deps);
    await f.start({ center: { x: 0.5, y: FEET, z: 0.5 }, radius: 0, maxRounds: 2, waitTicks: 20 });
    expect(f.stats.boneMealUsed).toBe(0);
    expect(f.stats.waits).toBe(2);
    h.boneMeal = true;
    await f.start({ center: { x: 0.5, y: FEET, z: 0.5 }, radius: 0, maxRounds: 4, waitTicks: 20 });
    // 0 -> 3 -> 6 -> 7 (3 bone meal), harvest, replant; then 2 more: 0 -> 3 -> 6, out of bone meal
    expect(f.stats.boneMealUsed).toBe(5);
    expect(f.stats.boneMealGrown).toBe(1);
    expect(f.stats.harvested).toBe(1);
    expect(f.stats.planted).toBe(1);
    expect(h.w.blockAt({ x: 0, y: FEET, z: 0 })).toMatchObject({ name: 'wheat', states: { growth: 6 } });
  });

  it('deposits crops and surplus seeds into the nearest chest when the inventory is full, keeping one seed stack', async () => {
    const h = harness();
    field(h.w, 0, 0, 2, 1, 'wheat', 7);
    h.w.set({ x: -4, y: FEET, z: 0 }, 'chest');
    for (let i = 0; i < 31; i++) h.inv.add('cobblestone', 64);
    h.inv.slots[31] = { name: 'wheat_seeds', networkId: 1, count: 64, metadata: 0 };
    h.inv.slots[32] = { name: 'wheat_seeds', networkId: 1, count: 10, metadata: 0 };
    h.inv.slots[33] = { name: 'wheat', networkId: 1, count: 5, metadata: 0 };
    const f = new FarmTask(h.deps);
    await f.start({ center: { x: 0.5, y: FEET, z: 0.5 }, radius: 2, maxRounds: 2, waitTicks: 20, minFreeSlots: 3 });
    expect(f.stats.trips).toBeGreaterThanOrEqual(1);
    expect(h.chest.get('wheat')).toBeGreaterThanOrEqual(5);
    expect(h.chest.get('wheat_seeds')).toBeGreaterThanOrEqual(10); // the 10-stack, and later surplus
    expect(h.chest.get('cobblestone')).toBeUndefined();
    expect(h.inv.count('wheat_seeds')).toBeGreaterThanOrEqual(62);
  });

  it('refuses a standing cell whose route drops onto farmland', async () => {
    const h = harness();
    field(h.w, 0, 0, 1, 1, 'wheat', 7);
    const f = new FarmTask(h.deps);
    // every standing cell but the one east of the crop has a route that drops onto farmland
    h.pos = { x: 2.5, y: FEET, z: 0.5 };
    for (let z = -4; z <= 4; z++) for (let x = -4; x <= 4; x++) if (!(x === 1 && z === 0)) h.trampleAt.add(key({ x, y: FEET, z }));
    await f.start({ center: { x: 0.5, y: FEET, z: 0.5 }, radius: 0, maxRounds: 1, waitTicks: 20 });
    expect(f.stats.trampleRoutesRefused).toBeGreaterThan(0);
    expect(f.stats.harvested).toBe(1);
    const g = h.calls.find((c) => c.startsWith('goto'))!;
    expect(g).toBe('goto 1 0');
  });

  it('a terraced field: no step onto farmland even when every route needs one; the work is left and said (Track RF37; FM1 stepped down one terrace)', async () => {
    for (const fall of [1.0625, 2]) {
      const step = harness();
      step.fall = fall;
      field(step.w, 0, 0, 1, 1, 'wheat', 7);
      for (let z = -6; z <= 6; z++) for (let x = -6; x <= 6; x++) step.trampleAt.add(key({ x, y: FEET, z }));
      for (let z = -6; z <= 6; z++) for (let x = -6; x <= 6; x++) step.trampleAt.add(key({ x, y: SOIL, z }));
      const said: string[] = [];
      const f = new FarmTask(step.deps);
      await f.start({ center: { x: 0.5, y: FEET, z: 0.5 }, radius: 0, maxRounds: 1, waitTicks: 20, say: (m) => said.push(m) });
      expect(f.stats.harvested).toBe(0);
      expect(f.stats.dropWays).toBeGreaterThan(0);
      expect(step.calls.filter((c) => c.startsWith('goto'))).toEqual([]);
      expect(said.some((l) => /the only way to the stand at .* drops onto farmland \(it would trample it\); leaving 1 cell there/.test(l))).toBe(true);
    }
  });

  it('no standing cell for some of the work: only that work is set aside, the rest of a big field is still worked', async () => {
    const h = harness();
    h.fall = 2;
    field(h.w, 0, 0, 1, 1, 'wheat', 7); // unreachable: every cell around it falls 2 onto farmland
    field(h.w, 20, 0, 1, 1, 'wheat', 7); // reachable
    for (let z = -6; z <= 6; z++) for (let x = -6; x <= 6; x++) for (const y of [FEET, SOIL]) h.trampleAt.add(key({ x, y, z }));
    h.pos = { x: 0.5, y: FEET, z: -3.5 };
    const f = new FarmTask(h.deps);
    // the near crop scores best every round; once set aside (3 failures) the far one is harvested
    await f.start({ center: { x: 10.5, y: FEET, z: 0.5 }, radius: 12, maxRounds: 6, waitTicks: 20 });
    expect(f.stats.harvested).toBe(1);
    expect(h.w.blockAt({ x: 20, y: FEET, z: 0 }).name).toBe('wheat'); // replanted
    expect(h.w.blockAt({ x: 0, y: FEET, z: 0 }).states.growth).toBe(7); // left alone
  });

  it('re-tills trampled farmland (dirt, or grass as on the Realm) with a hoe and replants it, and says so; without a hoe it is left and said (Track RF37: before, grass was missed and the line said none empty)', async () => {
    for (const soil of ['dirt', 'grass_block'])
      for (const withHoe of [true, false]) {
        const h = harness();
        field(h.w, 0, 0, 3, 1, 'wheat', 7);
        if (withHoe) h.inv.add('stone_hoe', 1);
        // the first harvest "tramples" the middle cell (the body landed on it)
        h.afterDig = () => {
          h.afterDig = undefined;
          h.w.set({ x: 1, y: SOIL, z: 0 }, soil);
          h.w.set({ x: 1, y: FEET, z: 0 }, 'air');
        };
        const f = new FarmTask(h.deps);
        await f.start({ center: { x: 1.5, y: FEET, z: 0.5 }, radius: 2, follow: true, maxRounds: 8 });
        expect(f.stats.tilled).toBe(withHoe ? 1 : 0);
        expect(h.w.blockAt({ x: 1, y: SOIL, z: 0 }).name).toBe(withHoe ? 'farmland' : soil);
        expect(h.w.blockAt({ x: 1, y: FEET, z: 0 }).name).toBe(withHoe ? 'wheat' : 'air');
        expect(h.w.blockAt({ x: 0, y: FEET, z: 0 }).name).toBe('wheat');
        const line = f.endLine();
        if (withHoe) expect(line).toMatch(/^farm: done, nothing left to harvest or plant: 3 farmland, none empty \(1 trampled during the run, tilled and planted again\)/);
        else expect(line).toMatch(new RegExp(`^farm: 1 farmland trampled during the run and left as ${soil === 'dirt' ? 'dirt' : 'dirt or grass'} \\(no hoe carried to till it again\\)`));
      }
  });

  it('stop() ends the loop and cancels the skills', async () => {
    const h = harness();
    field(h.w, 0, 0, 1, 1, 'wheat', 2);
    h.boneMeal = false;
    const f = new FarmTask(h.deps);
    const run = f.start({ center: { x: 0.5, y: FEET, z: 0.5 }, radius: 0, waitTicks: 1_000_000 });
    await new Promise((r) => setTimeout(r, 5));
    expect(f.state).toBe('waiting');
    f.stop();
    expect(await run).toBe('stopped');
    expect(h.calls).toContain('cancel');
  });

  // ---- ore memory and probe plans ----

  it('harvests everything in reach first and waits for a fresh seed drop next to the body before planting', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 1, 'wheat', 7);
    h.inv.add('wheat_seeds', 4);
    const ents = new Map<bigint, { type: string; pos: Vec3; item?: ItemStack }>();
    (h.deps.world as { entities?: typeof ents }).entities = ents;
    const dig0 = h.deps.skills.dig.bind(h.deps.skills);
    let n = 0n;
    h.deps.skills.dig = async (p, o) => {
      const r = await dig0(p, o);
      // the drop lands on the body: picked up after a few ticks
      const id = ++n;
      ents.set(id, { type: 'minecraft:item', pos: { ...h.pos }, item: { name: 'wheat_seeds', networkId: 1, count: 1, metadata: 0 } });
      setTimeout(() => ents.delete(id), 15);
      return r;
    };
    const f = new FarmTask(h.deps);
    expect(await f.start({ center: { x: 1.5, y: FEET, z: 0.5 }, radius: 1, maxRounds: 2, waitTicks: 20 })).toBe('idle');
    expect(f.stats.planted).toBe(3);
    expect(f.stats.settleTicks).toBeGreaterThan(0);
    const order = h.calls.filter((c) => c.startsWith('dig') || c.startsWith('place')).map((c) => c.split(' ')[0]);
    expect(order.indexOf('place')).toBeGreaterThan(order.lastIndexOf('dig'));
  });

  it('pause() cancels the running skill and holds the loop; resume() goes on', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 3, 'wheat', 7);
    h.inv.add('wheat_seeds', 2);
    const f = new FarmTask(h.deps);
    const run = f.start({ center: { x: 1.5, y: FEET, z: 1.5 }, radius: 1, maxRounds: 3, waitTicks: 20 });
    f.pause();
    expect(f.state).toBe('paused');
    expect(h.calls).toContain('cancel');
    await new Promise((r) => setTimeout(r, 20));
    const harvested = f.stats.harvested;
    await new Promise((r) => setTimeout(r, 20));
    expect(f.stats.harvested).toBe(harvested);
    expect(f.state).toBe('paused');
    f.resume();
    expect(await run).toBe('idle');
    expect(f.stats.harvested).toBe(9);
    expect(f.stats.planted).toBe(9);
    expect(f.stats.pauses).toBe(1);
  });
});

describe('FarmTask: harvest and planting several a tick, the drops on one walk', () => {
  /** The batch skills on the harness: what each call was given. */
  function batch(h: Harness): { breaks: Vec3[][]; plants: { cells: Vec3[]; item: string; face?: string }[] } {
    const out = { breaks: [] as Vec3[][], plants: [] as { cells: Vec3[]; item: string; face?: string }[] };
    h.deps.skills.breakMany = (cells) => {
      out.breaks.push([...cells]);
      const broken: Vec3[] = [];
      for (const p of cells) {
        const b = h.w.blockAt(p);
        h.w.set(p, 'air');
        broken.push(p);
        if (b.name === 'wheat' && Number(b.states.growth) >= 7) {
          h.inv.add('wheat', 1);
          h.inv.add('wheat_seeds', 2);
        }
      }
      return Promise.resolve({ ok: true, broken, failed: [], ticks: Math.ceil(cells.length / 8) });
    };
    h.deps.skills.placeMany = (cells, o) => {
      out.plants.push({ cells: [...cells], item: o.item, ...(o.face ? { face: o.face } : {}) });
      const placed: Vec3[] = [];
      const failed: { pos: Vec3; reason: string }[] = [];
      for (const p of cells) {
        if (h.w.blockAt({ x: p.x, y: p.y - 1, z: p.z }).name !== 'farmland') failed.push({ pos: p, reason: 'rejected' });
        else if (!h.inv.take(o.item)) failed.push({ pos: p, reason: 'no_item' });
        else {
          h.w.set(p, cropForSeed(o.item)!.block, { growth: 0 });
          placed.push(p);
        }
      }
      return Promise.resolve({ ok: failed.length === 0, placed, failed, ticks: 2 });
    };
    return out;
  }

  it('harvests every ripe crop in reach in one call and replants them in one, onto the farmland; never an unripe crop', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 3, 'wheat', 7);
    h.w.set({ x: 1, y: FEET, z: 1 }, 'wheat', { growth: 3 }); // growing: left alone
    h.boneMeal = false;
    const b = batch(h);
    const f = new FarmTask(h.deps);
    expect(await f.start({ center: { x: 1.5, y: FEET, z: 1.5 }, radius: 1, maxRounds: 3, waitTicks: 20 })).toBe('idle');
    expect(f.stats.harvested).toBe(8);
    expect(f.stats.planted).toBe(8);
    expect(h.calls.filter((c) => c.startsWith('dig') || c.startsWith('place'))).toEqual([]); // nothing one by one
    expect(b.breaks.flat()).toHaveLength(8);
    for (const p of b.breaks.flat()) expect(p).not.toEqual({ x: 1, y: FEET, z: 1 });
    expect(b.plants.every((x) => x.item === 'wheat_seeds' && x.face === 'up')).toBe(true);
    expect(h.w.blockAt({ x: 1, y: FEET, z: 1 })).toMatchObject({ name: 'wheat', states: { growth: 3 } });
    for (let x = 0; x < 3; x++) for (let z = 0; z < 3; z++) if (x !== 1 || z !== 1) expect(h.w.blockAt({ x, y: FEET, z })).toMatchObject({ name: 'wheat', states: { growth: 0 } });
    expect(h.inv.count('wheat')).toBe(8);
    expect(h.inv.count('wheat_seeds')).toBe(8); // 16 dropped, 8 planted
  });

  it('keeps the counts true when the server refuses some: a refused break or planting is not counted and is tried again', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 1, 'wheat', 7);
    h.inv.add('wheat_seeds', 1);
    const b = batch(h);
    const brk = h.deps.skills.breakMany!.bind(h.deps.skills);
    let first = true;
    h.deps.skills.breakMany = async (cells, o) => {
      if (!first) return brk(cells, o);
      first = false;
      // the first crop refused (put back), the others broken
      const r = await brk(cells.slice(1), o);
      return { ...r, ok: false, failed: [{ pos: cells[0]!, reason: 'restored' }] };
    };
    const f = new FarmTask(h.deps);
    expect(await f.start({ center: { x: 1.5, y: FEET, z: 0.5 }, radius: 1, maxRounds: 4, waitTicks: 20 })).toBe('idle');
    expect(f.stats.harvested).toBe(3);
    expect(f.stats.planted).toBe(3);
    expect(h.inv.count('wheat')).toBe(3);
    // the refused crop was broken again (alone: one crop is a plain dig)
    expect(b.breaks.flat()).toHaveLength(2);
    expect(h.calls.filter((c) => c.startsWith('dig '))).toHaveLength(1);
  });

  it('a cell the batch planting finds no face for is planted on its own', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 1, null);
    h.inv.add('wheat_seeds', 3);
    const b = batch(h);
    const many = h.deps.skills.placeMany!.bind(h.deps.skills);
    h.deps.skills.placeMany = async (cells, o) => {
      const r = await many(cells.slice(1), o);
      return { ...r, ok: false, failed: [...r.failed, { pos: cells[0]!, reason: 'no_face' }] };
    };
    const f = new FarmTask(h.deps);
    expect(await f.start({ center: { x: 1.5, y: FEET, z: 0.5 }, radius: 1, follow: true })).toBe('done');
    expect(f.stats.planted).toBe(3);
    expect(b.plants.flatMap((x) => x.cells)).toHaveLength(2);
    expect(h.calls.filter((c) => c.startsWith('place '))).toHaveLength(1);
    expect(f.stats.plantRejected).toBe(0);
  });

  it('Track RF48 (Realm check 44): plantings the server refused (and those not clicked after it) go into one more batch from the same stand, said in one line, the end line says they were planted again', async () => {
    const h = harness();
    field(h.w, 0, 0, 3, 2, null);
    h.inv.add('wheat_seeds', 6);
    const b = batch(h);
    const many = h.deps.skills.placeMany!.bind(h.deps.skills);
    const opts: unknown[] = [];
    const at: number[] = [];
    const sizes: number[] = [];
    let first = true;
    h.deps.skills.placeMany = async (cells, o) => {
      opts.push(o);
      at.push(h.calls.length);
      sizes.push(cells.length);
      if (!first) return many(cells, o);
      first = false;
      // the first tick's 2 planted, the 3rd refused (a pickup changed the held stack), the rest not clicked after it
      const r = await many(cells.slice(0, 2), o);
      return { ...r, ok: false, failed: [{ pos: cells[2]!, reason: 'rejected' }, ...cells.slice(3).map((pos) => ({ pos, reason: 'halted' }))] };
    };
    const lines: string[] = [];
    const log = { info: (s: string) => lines.push(s), warn: (s: string) => lines.push(s), debug: () => undefined, error: (s: string) => lines.push(s) };
    h.deps.log = log;
    const f = new FarmTask(h.deps);
    expect(await f.start({ center: { x: 1.5, y: FEET, z: 0.5 }, radius: 1, follow: true })).toBe('done');
    expect(f.stats.planted).toBe(6);
    expect(f.stats.plantRejected).toBe(1);
    expect(f.stats.plantAgain).toBe(4);
    expect(opts.every((o) => (o as { haltOnReject?: boolean }).haltOnReject === true)).toBe(true);
    // the second batch is the 4 cells, from the same stand: no walk between the two batches
    expect(sizes).toEqual([6, 4]);
    expect(b.plants.flatMap((x) => x.cells)).toHaveLength(6);
    expect(h.calls.slice(at[0], at[1]).filter((c) => c.startsWith('goto'))).toEqual([]);
    expect(lines.filter((l) => /farm: plant wheat_seeds at .*: (rejected|halted)/.test(l))).toEqual([]);
    expect(lines).toContain('farm: 1 wheat_seeds planting refused by the server, 3 not clicked after it (the held stack changed under the clicks: a pickup); planting 4 again from here');
    expect(lines.find((l) => l.includes('plantings rejected'))).toContain('1 plantings rejected (4 planted again at once)');
  });

  it('sweepCells: the fewest cells whose 3 x 3 covers every drop, walked nearest first; drops no stand covers are left out', () => {
    // 9 x 9 drops at every cell centre of a field 0..8 (a body stands anywhere on it)
    const drops: Vec3[] = [];
    for (let x = 0; x < 9; x++) for (let z = 0; z < 9; z++) drops.push({ x: x + 0.5, y: FEET + 0.1, z: z + 0.5 });
    const stand = (x: number, y: number, z: number) => (y === FEET && x >= 0 && x < 9 && z >= 0 && z < 9 ? FEET : NaN);
    const cells = sweepCells(drops, stand, { x: -2, y: FEET, z: 0 });
    expect(cells).toHaveLength(9);
    const covered = new Set(cells.flatMap((c) => c.drops));
    expect(covered.size).toBe(81);
    for (const c of cells) for (const i of c.drops) expect(Math.max(Math.abs(c.x + 0.5 - drops[i]!.x), Math.abs(c.z + 0.5 - drops[i]!.z))).toBeLessThanOrEqual(SWEEP_COVER);
    // the first is the nearest to the start, and the walk goes along the field in rows: 8 legs of 3 at most
    expect(cells[0]!.x).toBeLessThanOrEqual(1);
    expect(walkLength(cells, { x: -2, z: 0 })).toBeLessThanOrEqual(walkLength([cells[0]!], { x: -2, z: 0 }) + 8 * 3 + 1e-9);
    // a drop over water (no stand within the cover) is left out
    const wet = sweepCells([{ x: 20.5, y: FEET, z: 20.5 }, { x: 1.5, y: FEET, z: 1.5 }], stand, { x: 0, y: FEET, z: 0 });
    expect(wet.flatMap((c) => c.drops)).toEqual([1]);
  });

  it('sweepRows: bands 3 wide along the longer side, walked to and fro from the nearer end; a band end with no cell gives no walk', () => {
    // drops on a field 0..8 x 0..4 (longer along x), the body west of it
    const drops: Vec3[] = [];
    for (let x = 0; x < 9; x++) for (let z = 0; z < 5; z++) drops.push({ x: x + 0.5, y: FEET + 0.1, z: z + 0.5 });
    const stand = (x: number, y: number, z: number) => (y === FEET && x >= 0 && x < 9 && z >= 0 && z < 5 ? FEET : NaN);
    const from = { x: -2, y: FEET, z: 0.5 };
    const rows = sweepRows(drops, stand, from);
    // band z 0..2 (middle 1) then z 3..5 (middle 4, the field ends at 4): west to east, then back
    expect(rows.map((c) => [c.x, c.z])).toEqual([
      [0, 1],
      [8, 1],
      [8, 4],
      [0, 4],
    ]);
    expect(rows[0]!.drops).toHaveLength(27);
    expect(rows[2]!.drops).toHaveLength(18);
    // every drop is within 1 of its band's middle line
    for (const c of rows) for (const i of c.drops) expect(Math.abs(drops[i]!.z - (c.z + 0.5))).toBeLessThanOrEqual(1);
    // the east end of the first band is water (no stand within 2 inward): that band gives no walk
    const wet = (x: number, y: number, z: number) => (z <= 2 && x >= 6 ? NaN : stand(x, y, z));
    expect(sweepRows(drops, wet, from).map((c) => [c.x, c.z])).toEqual([
      [0, 4],
      [8, 4],
    ]);
    expect(sweepRows([], stand, from)).toEqual([]);
    // a 9 x 9 field and one drop on its rim (z -1): laid across x from the rim's edge that is four bands of 8; the
    // layout chosen is three along z, the middle one a block longer for the rim drop
    const field9: Vec3[] = [{ x: 4.5, y: FEET + 0.1, z: -0.5 }];
    for (let x = 0; x < 9; x++) for (let z = 0; z < 9; z++) field9.push({ x: x + 0.5, y: FEET + 0.1, z: z + 0.5 });
    const all = (x: number, y: number) => (y === FEET ? FEET : NaN);
    const r9 = sweepRows(field9, all, { x: -2, y: FEET, z: 4.5 });
    const len = (cells: { x: number; z: number }[]) => walkLength(cells, { x: -2, z: 4.5 });
    expect(r9.map((c) => [c.x, c.z])).toEqual([
      [1, 0],
      [1, 8],
      [4, 8],
      [4, -1],
      [7, 0],
      [7, 8],
    ]);
    expect(new Set(r9.flatMap((c) => c.drops)).size).toBe(82);
    expect(len(r9)).toBeLessThan(40);
  });

  it('shortenWalk: a nearest-first walk that zigzags is made shorter, never longer, the start kept', () => {
    // nearest first from the left end takes the near row's cells, crosses over and comes back
    const cells = [
      { x: 1, z: 0 },
      { x: 2, z: 3 },
      { x: 3, z: 0 },
      { x: 4, z: 3 },
      { x: 5, z: 0 },
      { x: 6, z: 3 },
    ];
    const from = { x: 0.5, z: 0.5 };
    const w = shortenWalk(cells, from);
    expect(w).toHaveLength(6);
    expect(new Set(w)).toEqual(new Set(cells));
    expect(walkLength(w, from)).toBeLessThan(walkLength(cells, from));
    // a walk already in a row stays as it is
    const row = [1, 2, 3, 4].map((x) => ({ x, z: 0 }));
    expect(shortenWalk(row, from)).toEqual(row);
    expect(shortenWalk([], from)).toEqual([]);
  });

  it('the drops round a stand are picked up on one walk through the cells that cover them, then the rest planted from the stand', async () => {
    const h = harness();
    field(h.w, 0, 0, 7, 7, 'wheat', 7);
    h.boneMeal = false;
    batch(h);
    const ents = new Map<bigint, { type: string; pos: Vec3; item?: ItemStack }>();
    (h.deps.world as { entities?: typeof ents }).entities = ents;
    // the drops lie in the crop cells; the seeds come only by picking them up (a body within 1.3 picks a drop up)
    let id = 0n;
    h.deps.skills.breakMany = (cells) => {
      for (const p of cells) {
        expect(h.w.blockAt(p)).toMatchObject({ name: 'wheat', states: { growth: 7 } });
        h.w.set(p, 'air');
        ents.set(++id, { type: 'minecraft:item', pos: { x: p.x + 0.5, y: p.y + 0.1, z: p.z + 0.5 }, item: { name: 'wheat', networkId: 1, count: 1, metadata: 0 } });
        ents.set(++id, { type: 'minecraft:item', pos: { x: p.x + 0.5, y: p.y + 0.1, z: p.z + 0.5 }, item: { name: 'wheat_seeds', networkId: 1, count: 2, metadata: 0 } });
      }
      return Promise.resolve({ ok: true, broken: [...cells], failed: [], ticks: 2 });
    };
    const pickUp = () => {
      for (const [k, e] of ents) {
        if (Math.abs(e.pos.x - h.pos.x) <= 1.3 && Math.abs(e.pos.z - h.pos.z) <= 1.3) {
          h.inv.add(e.item!.name, e.item!.count);
          ents.delete(k);
        }
      }
    };
    const goto = h.deps.skills.goto.bind(h.deps.skills);
    const walks: string[] = [];
    h.deps.skills.goto = async (g, o) => {
      const r = await goto(g, o);
      walks.push(`${Math.floor(h.pos.x)} ${Math.floor(h.pos.z)}`);
      pickUp();
      return r;
    };
    let collects = 0;
    h.deps.skills.collect = () => {
      collects++;
      return Promise.resolve({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 0, corrections: 0 });
    };
    const f = new FarmTask(h.deps);
    expect(await f.start({ center: { x: 3.5, y: FEET, z: 3.5 }, radius: 4, follow: true, route: true })).toBe('done');
    expect(f.stats.harvested).toBe(49);
    expect(f.stats.planted).toBe(49);
    expect(ents.size).toBe(0);
    expect(collects).toBe(0); // nothing left for a walk to each drop
    expect(f.stats.sweeps).toBeGreaterThan(0);
    expect(h.inv.count('wheat')).toBe(49);
    expect(h.inv.count('wheat_seeds')).toBe(49);
    // a walk to each covering cell: far fewer than one a drop
    expect(walks.length).toBeLessThan(30);
  });
});

describe('!farm as a process (Track Z)', () => {
  it('is pre-empted by a higher process, resumed afterwards, and !stop-able', async () => {
    const { ProcessManager, BaseProcess, PRIORITY } = await import('../../../src/tasks/process/manager.ts');
    const { FarmProcess } = await import('../../../src/tasks/process/farm.ts');
    class Guard extends BaseProcess {
      readonly name = 'guard';
      readonly kind = 'auto' as const;
      on = false;
      get priority(): number {
        return PRIORITY.guard;
      }
      override wants(): boolean {
        return this.on;
      }
      protected run(): void {}
      protected halt(): void {}
      status() {
        return { line: 'guard' };
      }
    }
    const pm = new ProcessManager();
    const g = pm.add(new Guard());
    const h = harness();
    field(h.w, 0, 0, 3, 3, 'wheat', 7);
    h.inv.add('wheat_seeds', 2);
    const f = new FarmTask(h.deps);
    const p = pm.add(new FarmProcess(f, { center: { x: 1.5, y: FEET, z: 1.5 }, radius: 1, waitTicks: 20 }));
    expect(pm.stack().map((e) => `${e.name}:${e.state}`)).toEqual(['farm:active']);
    g.on = true;
    pm.tick();
    expect(pm.stack().map((e) => `${e.name}:${e.state}`)).toEqual(['guard:active', 'farm:paused']);
    expect(f.state).toBe('paused');
    g.on = false;
    pm.tick();
    expect(pm.stack()[0]).toMatchObject({ name: 'farm', state: 'active' });
    for (let i = 0; i < 200 && f.stats.planted < 9; i++) await new Promise((r) => setTimeout(r, 2));
    expect(f.stats.harvested).toBe(9);
    expect(f.stats.planted).toBe(9);
    expect(p.status().line).toMatch(/^farm r=1 at 1 -60 1: 9 harvested, 9 planted/);
    expect(pm.stopUser()).toHaveLength(1);
    expect(await p.result).toBe('stopped');
    expect(f.state).toBe('stopped');
  });
});

describe('!farm and !mine', () => {
  function fakeChat() {
    const defs = new Map<string, CommandDef>();
    const chat = { register: (d: CommandDef) => defs.set(d.name, d) } as unknown as Chat;
    const run = (name: string, args: string[]) => {
      const out: string[] = [];
      defs.get(name)!.run({ line: {} as never, sender: { kind: 'console' }, args, reply: (m) => out.push(m) });
      return out;
    };
    return { chat, run, defs };
  }

  it('without walking both say so', () => {
    const c = fakeChat();
    registerFarmChat(c.chat, undefined);
    expect([...c.defs.keys()].sort()).toEqual(['farm', 'mine']);
    expect(c.run('mine', ['coal'])[0]).toMatch(/^mine needs a task that can walk/);
  });

  it('parses radius, counts and the stop / status words', () => {
    const calls: string[] = [];
    let end: ((m: string) => void) | undefined;
    const ctl: FarmController = {
      farm: (r) => (calls.push(`farm ${r}`), `farming r=${r}`),
      farmStop: () => (calls.push('farm stop'), 'stopped'),
      farmStatus: () => 'farm: idle',
      mine: (b, n, onEnd) => {
        calls.push(`mine ${b} ${n}`);
        end = onEnd;
        return `mining ${n} ${b}`;
      },
      mineStop: () => (calls.push('mine stop'), 'mine stopped'),
      mineStatus: () => 'mine: idle',
    };
    const c = fakeChat();
    registerFarmChat(c.chat, ctl);
    expect(c.run('farm', [])).toEqual([`farming r=${DEFAULT_FARM_RADIUS}`]);
    expect(c.run('farm', ['12'])).toEqual(['farming r=12']);
    expect(c.run('farm', ['0'])[0]).toMatch(/^usage/);
    expect(c.run('farm', ['x'])[0]).toMatch(/^usage/);
    expect(c.run('farm', ['stop'])).toEqual(['stopped']);
    expect(c.run('farm', ['status'])).toEqual(['farm: idle']);
    expect(c.run('mine', [])[0]).toMatch(/^usage/);
    expect(c.run('mine', ['coal_ore', '0'])[0]).toMatch(/^usage/);
    expect(c.run('mine', ['coal_ore', '8'])).toEqual(['mining 8 coal_ore']);
    expect(c.run('mine', ['iron'])).toEqual(['mining 1 iron']);
    expect(c.run('mine', ['STOP'])).toEqual(['mine stopped']);
    expect(c.run('mine', ['status'])).toEqual(['mine: idle']);
    expect(calls).toEqual(['farm 8', 'farm 12', 'farm stop', 'mine coal_ore 8', 'mine iron 1', 'mine stop']);
    expect(end).toBeDefined();
  });
});
