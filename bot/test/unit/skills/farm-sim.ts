// Track RF38: the farm job's sim for the unit tests on terraced fields (farm-terraces.test.ts, rf38.test.ts): the real
// FarmTask's deps on a GenWorld, the real planner (findPath, priced as the navigator prices the walks) and the real
// TrampleWatch. A walk moves the body along the planned path and picks up the drops within reach of it; every fall of
// more than SAFE_FALL onto farmland tramples it (the worst case: measured 1 in 4 for one terrace on BDS).
import { cropForSeed } from '../../../src/skills/farm/crops.ts';
import { floorOf, HOES, SAFE_FALL, type FarmDeps, type FarmPlan, type FarmPlanOptions } from '../../../src/skills/farm/farmer.ts';
import { TrampleWatch } from '../../../src/skills/farm/trample.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import { FARMLAND_DROP_COST } from '../../../src/skills/nav/navigator.ts';
import { findPath, locateNode, NavGrid, TICKS, type PathOptions } from '../../../src/skills/nav/index.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';
import type { GenWorld } from './genworld.ts';

export class Inv {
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

export interface Sim {
  w: GenWorld;
  inv: Inv;
  pos: Vec3;
  chest: Map<string, number>;
  /** farmland cells a walk fell onto (x,y,z), in order. */
  trampled: string[];
  said: string[];
  /** the farm's log lines (info and warn). */
  log: string[];
  deps: FarmDeps;
  watch: TrampleWatch;
  /** Track RF43: other bodies in view (a mob over a cell the test turns to dirt), as the watch's `others`. */
  others: { type: string; pos: Vec3 }[];
  /**
   * Track RF40: a walk's last move that falls onto farmland lands a cell past its node, in the move's direction, when
   * that cell is farmland at the same height (a walk at full pace off a terrace on BDS: 1.11 past the edge).
   */
  overshoot?: boolean;
}

/**
 * The planner as the navigator sets it (navigator.ts planOptions: sprint, the bound; the farmer's walks no fall onto
 * farmland, every other walk such a landing priced: Track RF38).
 */
export function pathOptions(o: { maxWay?: number | undefined; drops?: boolean | undefined }): PathOptions {
  return { costs: { walk: TICKS.sprint }, ...(o.drops ? { farmlandDropCost: FARMLAND_DROP_COST } : { farmlandNoDrops: true }), ...(o.maxWay !== undefined ? { maxCost: o.maxWay * TICKS.sprint } : {}) };
}

/** The sim of a farm job on `w`, the body at `start`; a hoe carried, the inventory full of carrots or 64; the chest at `chest`. */
export function farmSim(w: GenWorld, start: Vec3, hoe: boolean, full = true, chest: Vec3 = { x: 0, y: 0, z: 0 }): Sim {
  const inv = new Inv();
  if (hoe) inv.add(HOES[1], 1);
  if (full) while (inv.freeSlots().length > 1) inv.add('carrot', 64); // full: the job's first step is a deposit
  else inv.add('carrot', 64);
  const s: Sim = { w, inv, pos: { ...start }, chest: new Map(), trampled: [], said: [], log: [], deps: undefined as never, watch: undefined as never, others: [] };
  let tick = 0;
  let walking = false;
  const at = (p: Vec3) => w.blockAt(p.x, p.y, p.z);
  const plan = (goal: NavGoal, o: { from?: Vec3 | undefined; maxWay?: number | undefined; drops?: boolean | undefined }): FarmPlan | undefined => {
    const node = locateNode(new NavGrid(w), o.from ?? s.pos);
    if (!node) return undefined;
    const r = findPath(new NavGrid(w), node, goal, { ...pathOptions(o), ...(node.perch ? { startFeet: node.feet } : {}) });
    return { status: r.status, path: r.path, blocks: r.cost / TICKS.sprint };
  };
  // the body moves along the planned way; a fall of more than SAFE_FALL onto farmland tramples it (the crop pops, picked
  // up at once; then the soil turns to dirt, as the server sends them); the drops within reach of the path are picked up
  const walk = (path: FarmPlan['path']): void => {
    walking = true;
    for (let i = 1; i < path.length; i++) {
      let n = path[i]!;
      if (s.overshoot && i === path.length - 1 && path[i - 1]!.feet - n.feet > SAFE_FALL) {
        const p0 = path[i - 1]!;
        const o = { ...n, x: n.x + Math.sign(n.x - p0.x), z: n.z + Math.sign(n.z - p0.z) };
        const f0 = floorOf(n.x, n.y, n.z, n.feet);
        if (at(floorOf(o.x, o.y, o.z, o.feet))?.name === 'farmland' && at(f0)?.name === 'farmland') n = o;
      }
      s.pos = { x: n.x + 0.5, y: n.feet, z: n.z + 0.5 };
      const ents = (s.deps.world as { entities?: Map<bigint, { pos: Vec3; item?: ItemStack }> }).entities;
      for (const [id, e] of ents ?? []) {
        if (Math.abs(e.pos.x - s.pos.x) > 1.3 || Math.abs(e.pos.z - s.pos.z) > 1.3 || Math.abs(e.pos.y - s.pos.y) > 1.5) continue;
        ents!.delete(id);
        if (e.item) inv.add(e.item.name, e.item.count);
      }
      if (path[i - 1]!.feet - n.feet <= SAFE_FALL) continue;
      const f = floorOf(n.x, n.y, n.z, n.feet);
      if (at(f)?.name !== 'farmland') continue;
      const crop = at({ ...f, y: f.y + 1 });
      if (crop?.name === 'carrots') {
        w.set(f.x, f.y + 1, f.z, 'air');
        inv.add('carrot', Number(crop.states.growth) >= 7 ? 3 : 1);
      }
      w.set(f.x, f.y, f.z, 'dirt');
      s.trampled.push(`${f.x},${f.y},${f.z}`);
    }
    walking = false;
  };
  const chestSlots = (): (ItemStack | null)[] => [...s.chest].map(([name, count]) => ({ name, networkId: 1, count, metadata: 0 }));
  s.deps = {
    skills: {
      goto: (goal, o) => {
        const r = plan(goal, { maxWay: o?.maxWay, drops: o?.avoidFarmlandDrops !== true });
        if (r?.status !== 'found') return Promise.resolve({ ok: false, reason: 'unreachable' });
        walk(r.path);
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        const b = at(p);
        w.set(p.x, p.y, p.z, 'air');
        if (b?.name === 'carrots' && Number(b.states.growth) >= 7) inv.add('carrot', 3);
        return Promise.resolve({ ok: true, block: b?.name, ticks: 1 });
      },
      place: (p, o) => {
        const item = String(o?.item);
        if (at({ ...p, y: p.y - 1 })?.name !== 'farmland' || at(p)?.name !== 'air') return Promise.resolve({ ok: false, reason: 'rejected' });
        if (!inv.take(item)) return Promise.resolve({ ok: false, reason: 'no_item' });
        w.set(p.x, p.y, p.z, cropForSeed(item)!.block, { growth: 0 });
        return Promise.resolve({ ok: true, ticks: 3 });
      },
      collect: () => Promise.resolve({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 0, corrections: 0 }),
      open: () => Promise.resolve({ ok: true, view: { id: 2, slots: chestSlots() }, open: { id: 2, type: 'container', pos: chest } as never }),
      deposit: (_v, filter) => {
        const moved: Record<string, number> = {};
        let total = 0;
        inv.slots.forEach((i, j) => {
          if (!i || !filter(i)) return;
          moved[i.name] = (moved[i.name] ?? 0) + i.count;
          s.chest.set(i.name, (s.chest.get(i.name) ?? 0) + i.count);
          total += i.count;
          inv.slots[j] = null;
        });
        return Promise.resolve({ ok: true, moved, total, requests: 1, errors: 0 });
      },
      closeContainer: () => Promise.resolve(true),
      cancel: () => undefined,
    },
    plan: (goal, o?: FarmPlanOptions) => plan(goal, o ?? {}),
    stand: (x, y, z) => new NavGrid(w).stand(x, y, z),
    world: {
      blockAt: at,
      // the blocks within `radius` of `origin` that match, nearest first, at most `max`
      find: (pred, o) => {
        const out: { p: Vec3; d: number }[] = [];
        const r = Math.ceil(o.radius);
        const [cx, cy, cz] = [Math.floor(o.origin.x), Math.floor(o.origin.y), Math.floor(o.origin.z)];
        for (let y = Math.max(cy - r, w.minY); y <= Math.min(cy + r, w.maxY); y++)
          for (let z = cz - r; z <= cz + r; z++)
            for (let x = cx - r; x <= cx + r; x++) {
              const d = Math.hypot(x + 0.5 - o.origin.x, y + 0.5 - o.origin.y, z + 0.5 - o.origin.z);
              const b = d <= o.radius ? w.blockAt(x, y, z) : undefined;
              if (b && b.name !== 'air' && pred(b, { x, y, z })) out.push({ p: { x, y, z }, d });
            }
        return out.sort((a, b) => a.d - b.d).slice(0, o.max).map((e) => e.p);
      },
      inventory: inv,
    },
    // a hoe on trampled farmland (dirt) tills it again
    click: (p, item) => {
      if (!item || !(HOES as readonly string[]).includes(item) || at(p)?.name !== 'dirt') return Promise.resolve({ ok: false, reason: 'no_effect' });
      w.set(p.x, p.y, p.z, 'farmland', { moisturized_amount: 7 });
      return Promise.resolve({ ok: true });
    },
    position: () => s.pos,
    ready: () => true,
    waitTicks: (n) => {
      tick += n;
      return new Promise((r) => setTimeout(r, 0));
    },
    tick: () => tick,
    useBoneMeal: () => false,
    log: { debug: () => undefined, info: (m) => s.log.push(m), warn: (m) => s.log.push(m), error: (m) => s.log.push(m) },
  };
  // Track RF38: the farmland watch as createFarmer wires it (its till and plant are the sim's click and place)
  s.watch = new TrampleWatch({
    world: { blockAt: at, onBlockUpdate: (fn) => w.onBlockUpdate(fn), inventory: inv },
    body: () => ({ pos: s.pos, onGround: true }),
    walking: () => walking,
    tick: () => tick,
    waitTicks: (n) => s.deps.waitTicks(n),
    till: (p, hoe) => s.deps.click(p, hoe),
    plant: (p, seed) => s.deps.skills.place(p, { face: 'up', item: seed, box: [] }),
    others: () => s.others,
    logger: s.deps.log!,
  });
  s.deps.landing = s.watch;
  return s;
}
