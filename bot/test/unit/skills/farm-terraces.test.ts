// Track FM1, docs/dev/farming.md "Terraced fields": a farm job on a terraced field never shuts itself out of its chest.
// The Realm (2026-12-11): `!farm` on a field of terraces one block apart (every row farmland, the only other way down
// round the field's far end) ended `farm: failed (deposit failed 3 times in a row)`: from the top terrace every walk to
// the chest found no way. The farm's walks price a fall onto farmland at 200 ticks and are cut at a near bound (the
// chest: 3 x the distance + 16 blocks); the price counted against the bound, so one terrace step used it up and the
// bounded search ran dry. Track FM1 then took one terrace down as a last resort; Track RF37 (the Realm, 2026-12-18:
// two planned drops of one terrace trampled 2 cells of the owner's field) takes none: the walks take the path or steps
// round the field, within the near bound and then FARM_WAY_LONG more, and with no such way the work is left and said.
// Here the real FarmTask and the real planner (findPath on a GenWorld) work such a field; the walks move the body along
// the planned path, and every fall of more than SAFE_FALL onto farmland tramples it (the worst case: measured 1 in 4
// for one terrace).
import { describe, expect, it } from 'vitest';
import { cropForSeed } from '../../../src/skills/farm/crops.ts';
import { FARM_WAY_LONG, FarmTask, farmlandDrop, floorOf, HOES, SAFE_FALL, type FarmDeps, type FarmPlan, type FarmPlanOptions } from '../../../src/skills/farm/farmer.ts';
import type { NavGoal } from '../../../src/skills/nav/goals.ts';
import { findPath, locateNode, NavGrid, TICKS, type PathOptions } from '../../../src/skills/nav/index.ts';
import type { ItemStack, Vec3 } from '../../../src/world/types.ts';
import { flatGen, type GenWorld } from './genworld.ts';

const GROUND = -61; // the grass of flatGen (feet -60)
const WIDE = 40; // the field's x 0..39
const ROWS = 3; // rows of each terrace (z)
const TERRACES = 4;
const CHEST = { x: 2, y: GROUND + 1, z: -3 };

class Inv {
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

/** The farmland y of terrace k (0 = the lowest, level with the grass). */
const soilY = (k: number, step: number) => GROUND + k * step;

/**
 * A field of TERRACES terraces of ROWS rows each, `step` blocks apart, every row farmland with ripe carrots, walled on the
 * west, north and east (too high to climb), open to the grass on the south (the chest there). With `stair`, a stone
 * stair beside the east end (x = WIDE) steps down from each terrace: the only way down that is not a fall onto farmland.
 * Terraces below `ripeFrom` are planted and growing (no work).
 */
function terraces(step: number, stair: boolean, ripeFrom = 0): GenWorld {
  const w = flatGen();
  const top = soilY(TERRACES - 1, step) + 6;
  for (let k = 0; k < TERRACES; k++) {
    const y = soilY(k, step);
    const z0 = k * ROWS;
    const z1 = z0 + ROWS - 1;
    if (y > GROUND) w.fill({ x: 0, y: GROUND, z: z0 }, { x: WIDE - 1, y: y - 1, z: z1 }, 'stone');
    w.fill({ x: 0, y, z: z0 }, { x: WIDE - 1, y, z: z1 }, 'farmland', { moisturized_amount: 7 });
    w.fill({ x: 0, y: y + 1, z: z0 }, { x: WIDE - 1, y: y + 1, z: z1 }, 'carrots', { growth: k >= ripeFrom ? 7 : 0 });
    if (stair && y > GROUND) w.fill({ x: WIDE, y: GROUND, z: z0 }, { x: WIDE, y, z: z1 }, 'stone');
  }
  const zEnd = TERRACES * ROWS;
  w.fill({ x: -1, y: GROUND, z: 0 }, { x: -1, y: top, z: zEnd }, 'stone'); // west
  w.fill({ x: -1, y: GROUND, z: zEnd }, { x: WIDE + 1, y: top, z: zEnd }, 'stone'); // north
  w.fill({ x: stair ? WIDE + 1 : WIDE, y: GROUND, z: 0 }, { x: stair ? WIDE + 1 : WIDE, y: top, z: zEnd }, 'stone'); // east
  w.put(CHEST.x, CHEST.y, CHEST.z, 'chest');
  return w;
}

interface Sim {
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
}

/** The planner as the navigator sets it for the farm's walks (navigator.ts planOptions: sprint, no fall onto farmland, the bound). */
function pathOptions(o: { maxWay?: number | undefined; drops?: boolean | undefined }): PathOptions {
  return { costs: { walk: TICKS.sprint }, ...(o.drops ? {} : { farmlandNoDrops: true }), ...(o.maxWay !== undefined ? { maxCost: o.maxWay * TICKS.sprint } : {}) };
}

function sim(w: GenWorld, start: Vec3, hoe: boolean, full = true): Sim {
  const inv = new Inv();
  if (hoe) inv.add(HOES[1], 1);
  if (full) while (inv.freeSlots().length > 1) inv.add('carrot', 64); // full: the job's first step is a deposit
  else inv.add('carrot', 64);
  const s: Sim = { w, inv, pos: { ...start }, chest: new Map(), trampled: [], said: [], log: [], deps: undefined as never };
  const at = (p: Vec3) => w.blockAt(p.x, p.y, p.z);
  const plan = (goal: NavGoal, o: { from?: Vec3 | undefined; maxWay?: number | undefined; drops?: boolean | undefined }): FarmPlan | undefined => {
    const node = locateNode(new NavGrid(w), o.from ?? s.pos);
    if (!node) return undefined;
    const r = findPath(new NavGrid(w), node, goal, { ...pathOptions(o), ...(node.perch ? { startFeet: node.feet } : {}) });
    return { status: r.status, path: r.path, blocks: r.cost / TICKS.sprint };
  };
  // the body moves along the planned way; a fall of more than SAFE_FALL onto farmland tramples it (dirt, the crop gone)
  const walk = (path: FarmPlan['path']): void => {
    for (let i = 1; i < path.length; i++) {
      const n = path[i]!;
      if (path[i - 1]!.feet - n.feet <= SAFE_FALL) continue;
      const f = floorOf(n.x, n.y, n.z, n.feet);
      if (at(f)?.name !== 'farmland') continue;
      w.set(f.x, f.y, f.z, 'dirt');
      if (at({ ...f, y: f.y + 1 })?.name === 'carrots') w.set(f.x, f.y + 1, f.z, 'air');
      s.trampled.push(`${f.x},${f.y},${f.z}`);
    }
    const end = path[path.length - 1];
    if (end) s.pos = { x: end.x + 0.5, y: end.feet, z: end.z + 0.5 };
  };
  const chestSlots = (): (ItemStack | null)[] => [...s.chest].map(([name, count]) => ({ name, networkId: 1, count, metadata: 0 }));
  s.deps = {
    skills: {
      goto: (goal, o) => {
        const r = plan(goal, { maxWay: o?.maxWay, drops: o?.avoidFarmlandDrops === false });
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
      open: () => Promise.resolve({ ok: true, view: { id: 2, slots: chestSlots() }, open: { id: 2, type: 'container', pos: CHEST } as never }),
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
    waitTicks: () => new Promise((r) => setTimeout(r, 0)),
    useBoneMeal: () => false,
    log: { debug: () => undefined, info: (m) => s.log.push(m), warn: (m) => s.log.push(m), error: (m) => s.log.push(m) },
  };
  return s;
}

/** Soil and crops of the field now. */
function fieldNow(w: GenWorld, step: number): { farmland: number; dirt: number; ripe: number; planted: number } {
  const out = { farmland: 0, dirt: 0, ripe: 0, planted: 0 };
  for (let k = 0; k < TERRACES; k++)
    for (let z = k * ROWS; z < (k + 1) * ROWS; z++)
      for (let x = 0; x < WIDE; x++) {
        const y = soilY(k, step);
        const soil = w.blockAt(x, y, z)?.name;
        if (soil === 'farmland') out.farmland++;
        if (soil === 'dirt') out.dirt++;
        const crop = w.blockAt(x, y + 1, z);
        if (crop?.name === 'carrots') {
          if (Number(crop.states.growth) >= 7) out.ripe++;
          else out.planted++;
        }
      }
  return out;
}

describe('Track FM1 and RF37: a farm job on a terraced field never shuts itself out of its chest, and never drops onto its farmland', () => {
  it('terraces one block apart, a hoe carried, the only other way down round the far end: every deposit gets to the chest round the field, nothing trampled (FM1: a step down each terrace)', async () => {
    const step = 1;
    const w = terraces(step, true);
    const top = TERRACES - 1;
    const s = sim(w, { x: 2.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, true);
    // the walk the base planner refused: from the top terrace to the chest within its near bound (3 x 16.2 + 16 blocks)
    const goal: NavGoal = { type: 'getToBlock', p: CHEST, reach: 4, face: false };
    const bound = { maxWay: 65 };
    expect(s.deps.plan!(goal, bound)?.status).toBe('none');
    const down = s.deps.plan!(goal, { ...bound, drops: true }); // (FM1's way: a step down each terrace)
    expect(down?.status).toBe('found');
    expect(down!.path.filter((n, i) => i > 0 && down!.path[i - 1]!.feet - n.feet > SAFE_FALL).length).toBe(top);
    const round = s.deps.plan!(goal, { maxWay: 65 + FARM_WAY_LONG }); // round the far end and down the stair
    expect(round?.status).toBe('found');
    expect(farmlandDrop(round!.path, (q) => w.blockAt(q.x, q.y, q.z))).toBe(0);

    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, chest: CHEST, say: (m) => s.said.push(m) });
    const st = f.stats;
    const now = fieldNow(w, step);
    const line = f.endLine();
    console.log([...s.log.filter((l) => /no walk|no stand now|drops onto/.test(l)), ''].join('\n') + `RF37 terraces: ${line}; trips ${st.trips}, stands ${st.stands}, walks refused ${st.walksRefused}, drop ways ${st.dropWays}, tilled ${st.tilled}, trampled ${s.trampled.length}; field ${JSON.stringify(now)}`);
    expect(end).toBe('done');
    expect(line).toMatch(/^farm: done/);
    expect(st.trips).toBeGreaterThanOrEqual(1);
    expect(s.chest.get('carrot') ?? 0).toBeGreaterThan(0);
    expect(s.trampled).toEqual([]); // (FM1: a cell or more trampled, then tilled again)
    expect(st.tilled).toBe(0);
    expect(now.dirt).toBe(0);
    expect(now.farmland).toBe(WIDE * ROWS * TERRACES);
    expect(now.ripe + now.planted).toBe(WIDE * ROWS * TERRACES);
  });

  it('work only on the top terrace, the bot at the chest, no stair: its stands are reached by jumping up the terraces (no stand refused)', async () => {
    const step = 1;
    const top = TERRACES - 1;
    const w = terraces(step, false, top);
    const s = sim(w, { x: 2.5, y: GROUND + 1, z: -1.5 }, false, false);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 20.5, y: soilY(top, step) + 1, z: top * ROWS + 1.5 }, radius: 8, follow: true, route: true, chest: CHEST, say: (m) => s.said.push(m) });
    const st = f.stats;
    const now = fieldNow(w, step);
    console.log([...s.log.filter((l) => /no walk|no stand now|drops onto/.test(l)), ''].join('\n') + `RF37 top terrace: ${f.endLine()}; stands ${st.stands}, walks refused ${st.walksRefused}, trampled ${s.trampled.length}; field ${JSON.stringify(now)}`);
    expect(end).toBe('done');
    expect(st.walksRefused).toBe(0); // the top terrace's stands: three jumps onto farmland up from the grass, no other way
    expect(st.harvested).toBe(WIDE * ROWS);
    expect(now.ripe).toBe(0);
    expect(now.dirt).toBe(0); // jumps up onto farmland trample nothing (measured 0 of 1; no fall)
    expect(s.trampled).toEqual([]);
  });

  it('terraces one block apart, no stair, the bot on the top terrace with a hoe: no drop onto farmland, the job stops saying so (FM1: stepped down and tilled again)', async () => {
    const step = 1;
    const w = terraces(step, false);
    const top = TERRACES - 1;
    const s = sim(w, { x: 2.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, true);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, chest: CHEST, say: (m) => s.said.push(m) });
    const line = f.endLine();
    expect(end).toBe('failed');
    expect(line).toMatch(/^farm: stopped: I can't get back to the chest at 2 -60 -3 from the field without a drop onto farmland \(it would trample it\)/);
    expect(s.trampled).toEqual([]);
    expect(fieldNow(w, step).dirt).toBe(0);
  });

  it('the field not full: no way down but drops, the top terrace is worked and the rest left and said; nothing trampled', async () => {
    const step = 1;
    const w = terraces(step, false);
    const top = TERRACES - 1;
    const s = sim(w, { x: 2.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, true, false);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    const line = f.endLine();
    const now = fieldNow(w, step);
    console.log(`RF37 no way down: ${line}; said ${JSON.stringify(s.said.filter((l) => l.includes('drops onto')))}; field ${JSON.stringify(now)}`);
    expect(end).toBe('done');
    expect(s.trampled).toEqual([]);
    expect(now.dirt).toBe(0);
    expect(f.stats.harvested).toBeGreaterThanOrEqual(WIDE * ROWS); // the top terrace
    expect(f.stats.dropWays).toBeGreaterThan(0);
    expect(line).toMatch(/farmland left: the only way to them drops onto farmland/);
    expect(s.said.some((l) => /the only way to .* drops onto farmland \(it would trample it\); leaving/.test(l))).toBe(true);
  });

  it('the sweep passes over the drops on a level no walk reaches: one walk tried, nothing trampled (before: one walk per drop, the Realm: 8 in 11 s)', async () => {
    const step = 1;
    const top = TERRACES - 1;
    const w = terraces(step, false, TERRACES); // every terrace planted and growing: no work
    const s = sim(w, { x: 6.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, false, false);
    const ents = new Map<bigint, { type: string; pos: Vec3; item?: ItemStack }>();
    const below = top - 1;
    for (let i = 0; i < 6; i++) ents.set(BigInt(i + 1), { type: 'minecraft:item', pos: { x: 2.5 + 2 * i, y: soilY(below, step) + 1, z: below * ROWS + 1.5 }, item: { name: 'carrot', networkId: 1, count: 1, metadata: 0 } });
    (s.deps.world as { entities?: typeof ents }).entities = ents;
    const goto0 = s.deps.skills.goto.bind(s.deps.skills);
    const lower: string[] = [];
    s.deps.skills.goto = (g, o) => {
      if (g.type === 'block' && g.p.y === soilY(below, step)) lower.push(`${g.p.x} ${g.p.z}`);
      return goto0(g, o);
    };
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    expect(end).toBe('done');
    expect(s.trampled).toEqual([]);
    expect(lower).toHaveLength(1);
    expect(s.log.some((l) => /farm: sweep of 6 drops: .*; 5 cells on a level no walk reached passed over/.test(l))).toBe(true);
  });

  it('terraces two blocks apart and no hoe: the job stops, saying in plain words it cannot get back without trampling, and tramples nothing', async () => {
    const step = 2;
    const w = terraces(step, false);
    const top = TERRACES - 1;
    const s = sim(w, { x: 2.5, y: soilY(top, step) + 0.9375, z: top * ROWS + 1.5 }, false);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...s.pos }, radius: 8, follow: true, route: true, chest: CHEST, say: (m) => s.said.push(m) });
    const line = f.endLine();
    expect(end).toBe('failed');
    expect(line).toMatch(/^farm: stopped: I can't get back to the chest at 2 -60 -3 from the field without a drop onto farmland \(it would trample it\)/);
    expect(s.trampled).toEqual([]);
    expect(fieldNow(w, step).dirt).toBe(0);
  });
});
