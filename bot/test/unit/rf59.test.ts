/* eslint-disable @typescript-eslint/require-await -- the fakes answer like the async skills they stand for */
// Track RF59 (Realm check 55), the leftovers:
//   1 no automatic deposit goes into a chest that is part of a machine (a hopper feeds it, or it feeds a hopper or a
//     cooker): the farm's mid-run deposit and end stash, the home unload; a chest the owner names still works.
//   2 a walk to the farm's chest cut by a fight is walked again after it and never writes the chest off.
//   3 a build's probe of the home chests marked unreachable asks only those holding what the bill lacks, by plans (no
//     walk), and the job's line with its estimate comes before it.
//   4 lines: the walk home waits for a probe under way with no line, a take from a start shut in says so, the chore
//     scans not again from the shut cell, a worn tool at home is not counted, a cut never lands inside coordinates, the
//     scan names its places, a resumed build's rate is over its own cells.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { billLacks, BuildController, type BillLacks, type BuildHost } from '../../src/chat/commands-build.ts';
import { homeGearCounts, shutGetLine } from '../../src/chat/commands-get.ts';
import { scanShort } from '../../src/chat/commands-home.ts';
import { cutWords } from '../../src/core/style.ts';
import type { ChatLine } from '../../src/core/text.ts';
import { silentLogger } from '../../src/log.ts';
import { BuildJob } from '../../src/skills/build/job.ts';
import { BuildRunner } from '../../src/skills/build/runner.ts';
import { chestMachine, machineWords } from '../../src/skills/container/machine.ts';
import { cropForSeed } from '../../src/skills/farm/crops.ts';
import { CHEST_WALK_CUTS, FarmTask, type FarmChestRecord, type FarmDeps, type FarmPlan, type FarmPlanOptions } from '../../src/skills/farm/farmer.ts';
import { marksFor, reprobeLine, unreachableFrom, type ScanReport } from '../../src/skills/home/logistics.ts';
import type { PathResult } from '../../src/skills/nav/astar.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import { findPath, locateNode, NavGrid, TICKS } from '../../src/skills/nav/index.ts';
import { HOME_WAY_PROBING } from '../../src/tasks/mend-threat.ts';
import { ProcessManager } from '../../src/tasks/process/manager.ts';
import { HomeChore, type HomeRunner } from '../../src/tasks/process/unload.ts';
import { PveController } from '../../src/tasks/pve.ts';
import type { ChestRecord } from '../../src/world/cache/chests.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeBot, FakeInventory, FlatWorld } from './skills/build-fakes.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';
import { block, fakeHome, item } from './skills/home-fakes.ts';
import { FakeLoop, FakeMover, FakeSource } from './skills/pve-fakes.ts';

const never = () => false;
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), 'utf8');
const capture = (lines: string[]) => ({ debug() {}, info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) });

// ---- the farm on a field (PF1's sim: the real FarmTask, the real planner, a deposit per chest) ------------------------

const SOIL = -61;
const F = -60;

/** A field of ripe carrots x 0..15, z 0..7 (farmland at SOIL). */
function field(): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: SOIL, z: 0 }, { x: 15, y: SOIL, z: 7 }, 'farmland', { moisturized_amount: 7 });
  w.fill({ x: 0, y: F, z: 0 }, { x: 15, y: F, z: 7 }, 'carrots', { growth: 7 });
  return w;
}

interface FarmSim {
  stored: Map<string, Map<string, number>>;
  log: string[];
  gotos: string[];
  deps: FarmDeps;
  /** a walk's answer instead of the planner's (undefined: walk). */
  onGoto?: (goal: NavGoal) => { ok: false; reason: string } | undefined;
}

function farmSim(w: GenWorld, start: Vec3, stacks: number): FarmSim {
  const inv: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
  const add = (name: string, n: number): void => {
    for (let left = n; left > 0; ) {
      let i = inv.findIndex((x) => x?.name === name && x.count < 64);
      if (i < 0) i = inv.findIndex((x) => !x);
      if (i < 0) return;
      const have = inv[i]?.count ?? 0;
      const put = Math.min(64 - have, left);
      inv[i] = { name, networkId: 1, count: have + put, metadata: 0 };
      left -= put;
    }
  };
  for (let i = 0; i < stacks; i++) add('carrot', 64);
  const s: FarmSim = { stored: new Map(), log: [], gotos: [], deps: undefined as never };
  let pos = { ...start };
  let opened: string | undefined;
  const at = (p: Vec3) => w.blockAt(p.x, p.y, p.z);
  const plan = (goal: NavGoal, o: FarmPlanOptions & { from?: Vec3 | undefined }): FarmPlan | undefined => {
    const node = locateNode(new NavGrid(w), o.from ?? pos);
    if (!node) return undefined;
    const r = findPath(new NavGrid(w), node, goal, { costs: { walk: TICKS.sprint }, ...(o.drops ? {} : { farmlandNoDrops: true }), ...(o.maxWay !== undefined ? { maxCost: o.maxWay * TICKS.sprint } : {}), ...(node.perch ? { startFeet: node.feet } : {}) });
    return { status: r.status, path: r.path, blocks: r.cost / TICKS.sprint };
  };
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  s.deps = {
    skills: {
      goto: (goal, o) => {
        const g = goal as { p?: Vec3 };
        if (g.p) s.gotos.push(key(g.p));
        const cut = s.onGoto?.(goal);
        if (cut) return Promise.resolve(cut);
        const r = plan(goal, { maxWay: o?.maxWay, drops: o?.avoidFarmlandDrops === false });
        if (r?.status !== 'found') return Promise.resolve({ ok: false, reason: 'unreachable' });
        const end = r.path[r.path.length - 1];
        if (end) pos = { x: end.x + 0.5, y: end.feet, z: end.z + 0.5 };
        return Promise.resolve({ ok: true });
      },
      dig: (p) => {
        const b = at(p);
        w.set(p.x, p.y, p.z, 'air');
        if (b?.name === 'carrots' && Number(b.states.growth) >= 7) add('carrot', 3);
        return Promise.resolve({ ok: true, block: b?.name, ticks: 1 });
      },
      place: (p, o) => {
        const it = String(o?.item);
        if (at({ ...p, y: p.y - 1 })?.name !== 'farmland' || at(p)?.name !== 'air') return Promise.resolve({ ok: false, reason: 'rejected' });
        const i = inv.findIndex((x) => x?.name === it);
        if (i < 0) return Promise.resolve({ ok: false, reason: 'no_item' });
        inv[i] = inv[i]!.count > 1 ? { ...inv[i]!, count: inv[i]!.count - 1 } : null;
        w.set(p.x, p.y, p.z, cropForSeed(it)!.block, { growth: 0 });
        return Promise.resolve({ ok: true, ticks: 3 });
      },
      collect: () => Promise.resolve({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 0, corrections: 0 }),
      open: (p) => {
        opened = key(p);
        return Promise.resolve({ ok: true, view: { id: 2, slots: [] }, open: { id: 2, type: 'container', pos: p } as never });
      },
      deposit: (_v, filter) => {
        const moved: Record<string, number> = {};
        let total = 0;
        const into = s.stored.get(opened!) ?? new Map<string, number>();
        s.stored.set(opened!, into);
        inv.forEach((i, j) => {
          if (!i || !filter(i)) return;
          moved[i.name] = (moved[i.name] ?? 0) + i.count;
          into.set(i.name, (into.get(i.name) ?? 0) + i.count);
          total += i.count;
          inv[j] = null;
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
      inventory: { slots: inv, freeSlots: () => inv.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0), count: (n: string) => inv.reduce((a, x) => a + (x?.name === n ? x.count : 0), 0) },
    },
    click: () => Promise.resolve({ ok: false, reason: 'no_effect' }),
    position: () => pos,
    ready: () => true,
    waitTicks: () => new Promise((r) => setTimeout(r, 0)),
    useBoneMeal: () => false,
    log: { debug: () => undefined, info: (m) => s.log.push(m), warn: (m) => s.log.push(m), error: (m) => s.log.push(m) },
  };
  return s;
}

// the machine's chest M 3 north of the field, its hopper on the field's side pointing into it (facing_direction 2: -z),
// as the owner's smelter on the Realm (hopper 340 66 -44 into the chest 340 66 -45); the plain chest P 7 south
const M = { x: 8, y: F, z: -4 };
const HOPPER = { x: 8, y: F, z: -3 };
const P = { x: 8, y: F, z: 14 };
const NORTH = { x: 8.5, y: F, z: -1.5 };
const CENTER = { x: 8, y: F, z: 4 };
const k = (p: Vec3) => `${p.x},${p.y},${p.z}`;
const FAR_M = { x: 21, y: F, z: 21 };
const FAR_P = { x: -16, y: F, z: -16 };

function machineField(): GenWorld {
  const w = field();
  w.put(M.x, M.y, M.z, 'chest');
  w.put(HOPPER.x, HOPPER.y, HOPPER.z, 'hopper', { facing_direction: 2 });
  w.put(P.x, P.y, P.z, 'chest');
  return w;
}

describe("Track RF59 (1): a machine's chest is never a deposit's choice", () => {
  const view = (blocks: Record<string, BlockInfo>, be?: Record<string, Record<string, unknown>>) => ({ blockAt: (p: Vec3) => blocks[k(p)] ?? block('air', false), ...(be ? { blockEntityAt: (p: Vec3) => be[k(p)] } : {}) });
  const hopper = (facing: number): BlockInfo => ({ ...block('hopper'), states: { facing_direction: facing } });

  it('chestMachine: a hopper over it, under it, beside it pointing in; one beside pointing away is none; a double chest by its other half', () => {
    const c = { x: 0, y: 0, z: 0 };
    expect(chestMachine(view({ '0,0,0': block('chest'), '0,1,0': block('hopper') }), c)).toBe('a hopper over it');
    expect(chestMachine(view({ '0,0,0': block('chest'), '0,-1,0': block('hopper') }), c)).toBe('a hopper under it');
    expect(chestMachine(view({ '0,0,0': block('chest'), '0,0,1': hopper(2) }), c)).toBe('a hopper beside it pointing into it');
    expect(chestMachine(view({ '0,0,0': block('chest'), '0,0,1': hopper(3) }), c)).toBeUndefined();
    expect(chestMachine(view({ '0,0,0': block('chest') }), c)).toBeUndefined();
    // the other half fed: by its block entity's pair, else by the chest beside it
    expect(chestMachine(view({ '0,0,0': block('chest'), '1,0,0': block('chest'), '1,1,0': block('hopper') }), c)).toBe('a hopper over it (at its other half 1 0 0)');
    expect(chestMachine(view({ '0,0,0': block('chest'), '1,0,0': block('chest'), '1,1,0': block('hopper') }, { '0,0,0': { pairx: 1, pairz: 0 } }), c)).toBe('a hopper over it (at its other half 1 0 0)');
    expect(machineWords('a hopper over it')).toBe('part of a machine: a hopper over it');
  });

  it("Realm 2026-12-20: the farm's mid-run deposits go to the plain chest, never into the machine's nearer one (before: the chest the hopper feeds)", async () => {
    const s = farmSim(machineField(), NORTH, 35);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: CENTER, radius: 8, follow: true, route: true, say: () => undefined });
    console.log(`RF59 1 farm: ${end}; ${f.endLine()}; ${s.log.filter((l) => l.includes('chest')).slice(0, 4).join(' | ')}`);
    expect(end).toBe('done');
    expect(s.stored.has(k(M))).toBe(false);
    expect(s.gotos).not.toContain(k(M));
    expect(s.stored.get(k(P))?.get('carrot') ?? 0).toBeGreaterThan(2000);
    expect(s.log.filter((l) => l.startsWith(`farm: not the chest at ${M.x} ${M.y} ${M.z}`))).toEqual([`farm: not the chest at ${M.x} ${M.y} ${M.z} (part of a machine: a hopper beside it pointing into it)`]);
  });

  it("the end stash: a remembered machine's chest near the field is passed over for the plain one (before: chosen)", async () => {
    // (RF46's field 6 x 6: the chests 16 off its corners, out of the run's own look, within FIELD_CHEST_NEAR of the field)
    const small = (): GenWorld => {
      const w = flatGen();
      w.fill({ x: 0, y: SOIL, z: 0 }, { x: 5, y: SOIL, z: 5 }, 'farmland', { moisturized_amount: 7 });
      w.fill({ x: 0, y: F, z: 0 }, { x: 5, y: F, z: 5 }, 'carrots', { growth: 7 });
      w.put(FAR_M.x, F, FAR_M.z, 'chest');
      w.put(FAR_M.x, F, FAR_M.z + 1, 'hopper', { facing_direction: 2 });
      w.put(FAR_P.x, F, FAR_P.z, 'chest');
      return w;
    };
    const rec = (p: Vec3): FarmChestRecord => ({ x: p.x, y: p.y, z: p.z, kind: 'chest', size: 27, free: 20, contents: { carrot: 64 }, room: {} });
    const run = async (known: Vec3[]) => {
      const s = farmSim(small(), { x: 2.5, y: F, z: -1.5 }, 0);
      s.deps.chests = () => ({ near: () => known.map(rec) });
      const f = new FarmTask(s.deps);
      const end = await f.start({ center: { x: 3, y: F, z: 3 }, radius: 3, follow: true, route: true, stash: true, maxRounds: 50, say: () => undefined });
      console.log(`RF59 1 stash: ${end}; ${s.log.filter((l) => l.includes('seeds left') || l.includes('machine')).join(' | ')}`);
      return s;
    };
    const only = await run([FAR_M]);
    expect(only.stored.has(k(FAR_M))).toBe(false);
    expect(only.log.some((l) => l.startsWith('farm: no chest near the field for the seeds left') && l.includes(`${FAR_M.x} ${F} ${FAR_M.z} part of a machine`))).toBe(true);
    const both = await run([FAR_M, FAR_P]);
    expect(both.stored.has(k(FAR_M))).toBe(false);
    expect(both.log).toContain(`farm: using the chest at ${FAR_P.x} ${F} ${FAR_P.z} for the seeds left (a known one near the field)`);
    expect(both.stored.get(k(FAR_P))?.get('carrot') ?? 0).toBeGreaterThan(0);
  });

  it('the home unload stores nothing in a chest a hopper feeds, says it once; `!put ... in` that chest still puts', async () => {
    const lines: string[] = [];
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest' }, '-5,0,0': { kind: 'chest' } }, blocks: { '3,1,0': block('hopper') }, inv: [item('cobblestone'), item('dirt', 32)], log: capture(lines) });
    await h.logistics.scan(never);
    await h.logistics.unload(never);
    expect(h.boxes.get('3,0,0')!.slots.some(Boolean)).toBe(false);
    expect(h.boxes.get('-5,0,0')!.slots.filter(Boolean).map((s) => s!.name).sort()).toEqual(['cobblestone', 'dirt']);
    expect(lines.filter((l) => l.includes('for a deposit'))).toEqual(['home: not the chest 3 0 0 for a deposit (part of a machine: a hopper over it)']);
    // the owner's own chest named: as asked
    h.inv[0] = item('cobblestone', 16);
    const put = await h.logistics.put(never, { x: 3, y: 0, z: 0 }, () => [{ slot: 0, count: 16, name: 'cobblestone' }]);
    expect(put.ok).toBe(true);
    expect(h.boxes.get('3,0,0')!.slots.some((s) => s?.name === 'cobblestone')).toBe(true);
  });

  it("the smelt's and the vault's machine rule reads a double chest's other half too; the build's park plans over the deposit records", () => {
    expect(src('chat/commands-smelt.ts')).toMatch(/chestMachine\(/);
    expect(src('chat/commands-vault.ts')).toMatch(/chestMachine\(/);
    const l = src('skills/home/logistics.ts');
    expect(l).toMatch(/planChests\(this\.storeRecords\(box\.records \?\? this\.records\(\)\)\)/);
    expect(l.match(/planChests\(this\.storeRecords\(\)\)/g)?.length).toBeGreaterThanOrEqual(6);
  });
});

// ---- 2: a walk to the chest cut by a fight ---------------------------------------------------------------------------

describe('Track RF59 (2): a walk to the farm chest cut by a fight is walked again after it', () => {
  function cutSim(cuts: number) {
    const w = field();
    w.put(P.x, P.y, P.z, 'chest');
    const s = farmSim(w, { x: 8.5, y: F, z: 9.5 }, 35);
    const f = new FarmTask(s.deps);
    let left = cuts;
    s.onGoto = (goal) => {
      const p = (goal as { p?: Vec3 }).p;
      if (!p || k(p) !== k(P) || left <= 0) return undefined;
      left--;
      // the guard takes the body: the farm pauses, the walk ends interrupted, the fight lasts a moment
      f.pause();
      setTimeout(() => f.resume(), 5);
      return { ok: false, reason: 'interrupted' };
    };
    return { s, f };
  }

  it('Realm 2026-12-20: one cut walk: walked again after the fight, the chest kept and stored in (before: `not the chest ... (no way to it)`)', async () => {
    const { s, f } = cutSim(1);
    const end = await f.start({ center: CENTER, radius: 8, follow: true, route: true, say: () => undefined });
    console.log(`RF59 2 cut: ${end}; ${f.endLine()}; ${s.log.filter((l) => l.includes('chest')).slice(0, 5).join(' | ')}`);
    expect(end).toBe('done');
    expect(s.log).toContain(`farm: the walk to the chest at ${P.x} ${P.y} ${P.z} was cut: walking there again`);
    expect(s.log.some((l) => l.startsWith(`farm: not the chest at ${P.x} ${P.y} ${P.z}`))).toBe(false);
    expect(f.endLine()).not.toMatch(/interrupted/);
    expect(s.stored.get(k(P))?.get('carrot') ?? 0).toBeGreaterThan(2000);
  });

  it('cut again: the chest stays a choice (never written off), the next trip walks there', async () => {
    expect(CHEST_WALK_CUTS).toBe(1);
    const { s, f } = cutSim(2);
    const end = await f.start({ center: CENTER, radius: 8, follow: true, route: true, say: () => undefined });
    expect(end).toBe('done');
    expect(s.log).toContain(`farm: the walk to the chest at ${P.x} ${P.y} ${P.z} was cut 2 times; the chest stays a choice`);
    expect(s.log.some((l) => l.startsWith(`farm: not the chest at ${P.x} ${P.y} ${P.z}`))).toBe(false);
    expect(s.stored.get(k(P))?.get('carrot') ?? 0).toBeGreaterThan(2000);
  });
});

// ---- 3: the build's probe of marked chests ---------------------------------------------------------------------------

const rec = (x: number, o: Partial<ChestRecord> = {}): ChestRecord => ({ x, y: 0, z: 0, kind: 'chest', size: 27, free: 27, stacks: 0, contents: {}, room: {}, boxes: { empty: 0, full: 0 }, double: false, readAt: 1, ...o });
const found = (blocks: number, at: Vec3): PathResult => ({ status: 'found', path: Array.from({ length: blocks + 1 }, (_, i) => ({ x: at.x - (blocks - i), y: at.y, z: at.z, feet: at.y, move: 'walk' as const, cost: 1 })), cost: blocks, expanded: blocks, ms: 1, unknown: false, limited: false });
const MARK = { unreachable: 'goto: unreachable', unreachableAt: 1_000_000 - 60_000, unreachableFrom: { x: -4, y: -2, z: 0 } };

describe("Track RF59 (3): a build's probe asks only the marked chests holding what the bill lacks, by plans", () => {
  it('marksFor: nearest first, only those holding a lacked item, until the need is met; the inputs while it is not', () => {
    const recs = [rec(2, { ...MARK, contents: { dirt: 64 } }), rec(3, { ...MARK, contents: { glass: 2 } }), rec(6, { ...MARK, contents: { glass: 64 } }), rec(9, { ...MARK, contents: { glass: 64 } }), rec(4, { contents: { glass: 64 } }), rec(5, { ...MARK, readAt: 0, contents: { glass: 64 } })];
    const at = (ps: Vec3[]) => ps.map((p) => p.x);
    expect(at(marksFor(recs, new Map([['glass', 4]]), new Map(), { x: 0.5, y: 0, z: 0.5 }))).toEqual([3, 6]);
    expect(at(marksFor(recs, new Map([['glass', 1]]), new Map(), { x: 0.5, y: 0, z: 0.5 }))).toEqual([3]);
    // the glass not stocked: the sand it is made of
    const sand = [rec(2, { ...MARK, contents: { sand: 2 } }), rec(7, { ...MARK, contents: { sand: 64 } }), rec(8, { ...MARK, contents: { sand: 64 } })];
    expect(at(marksFor(sand, new Map([['glass', 4]]), new Map([['sand', 4]]), { x: 0.5, y: 0, z: 0.5 }))).toEqual([2, 7]);
    expect(marksFor(recs, new Map(), new Map(), undefined)).toEqual([]);
    expect(billLacks({ items: [{ item: 'glass', make: 4, short: 0 } as never, { item: 'stone', make: 0, short: 0 } as never], get: [{ item: 'sand', n: 4 } as never], cannot: [] })).toEqual({ need: new Map([['glass', 4]]), inputs: new Map([['sand', 4]]) });
  });

  it('Realm 2026-12-20: a probe-only scan walks to none: a plan that finds the way clears the mark, the last read stands (before: 17 walks, 32.4 s)', async () => {
    const h = fakeHome({
      containers: { '3,0,0': { kind: 'chest', items: [item('glass')] }, '5,0,0': { kind: 'chest', items: [item('glass')] }, '7,0,0': { kind: 'chest' } },
      inv: [],
      probe: async (g, from) => found(Math.ceil(Math.abs((g as { p: Vec3 }).p.x - from.x)), (g as { p: Vec3 }).p),
    });
    for (const x of [3, 5, 7]) h.memory.set(rec(x, { ...MARK, readAt: 1_000_000 - 120_000, contents: x === 7 ? {} : { glass: 64 } }));
    h.setPos({ x: 0.5, y: 0, z: 0.5 });
    const r = await h.logistics.scan(never, { only: [{ x: 3, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }], probeOnly: true });
    expect(h.calls.filter((c) => c.startsWith('goto '))).toEqual([]);
    expect(r.read).toEqual([]);
    expect(r.cleared).toBe(2);
    expect(h.memory.get({ x: 3, y: 0, z: 0 })?.unreachable).toBeUndefined();
    expect(h.memory.get({ x: 3, y: 0, z: 0 })?.contents.glass).toBe(64);
    expect(h.memory.get({ x: 7, y: 0, z: 0 })?.unreachable).toBe('goto: unreachable'); // (not asked)
    expect(reprobeLine(r)).toBe('2 marked unreachable from elsewhere probed again: 2 reachable by plan, 0 read, 0 unreachable');
  });

  it("the job's line with its estimate comes before the probe; the probe is handed what the bill lacks", async () => {
    const world = new FlatWorld();
    const bot = new FakeBot(world, new FakeInventory({ dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const order: string[] = [];
    const h: BuildHost = {
      world,
      position: () => bot.feet,
      inventory: bot.inv,
      throwawayMin: () => 16,
      scaffold: () => true,
      processes: new ProcessManager(),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      dispatch: (_l, c) => void order.push(`dispatch ${c}`),
      load: () => {
        throw new Error('no files');
      },
      say: () => undefined,
      log: silentLogger,
    };
    let asked: ReturnType<typeof billLacks> | undefined;
    h.reprobe = vi.fn(async (lacks: BillLacks, first?: (n: number) => void) => {
      asked = lacks;
      first?.(2);
      order.push('probe');
      return '2 marked unreachable from elsewhere probed again: 2 reachable by plan, 0 read, 0 unreachable';
    });
    const LINE: ChatLine = { type: 'chat', source: 'Owner', message: '!build', body: '!build', xuid: '', truth: false };
    await new BuildController(h).run(LINE, `wall 0 ${F} 5 9 5 4 cobblestone fetch`.split(' '), (m) => order.push(`reply ${m}`));
    expect(order[0]).toMatch(/^reply build wall 10x4 cobblestone: 2 home chests marked unreachable hold what it lacks: probing them before the fetch; about \d+ s in all$/);
    expect(order[1]).toBe('probe');
    expect(asked?.need.get('cobblestone')).toBe(40);
  });
});

// ---- 4: the lines ----------------------------------------------------------------------------------------------------

const F2 = -60;
const HOME: Vec3 = { x: 0, y: F2, z: 0 };

function pve(grid: { stand: () => number | undefined; cls: (x: number, y: number, z: number) => unknown }) {
  const source = new FakeSource();
  const loop = new FakeLoop();
  const ents = new Map<bigint, EntityInfo>();
  const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
  Object.defineProperty(mover, 'nav', { value: { busy: false, grid, planOptions: () => ({}) } }); // (the guard's path probe asked: pending)
  const self = { runtimeId: 1n, health: 20, food: 20 };
  const c = new PveController({ source, world: { entities: ents, inventory: new Inventory(() => null, () => 1n), self }, loop, skills: mover, home: () => HOME, shelter: () => undefined, inactive: () => false, options: { guard: { on: false, radius: 16 } } });
  source.emit('start_game', { entity_id: -42n });
  source.emit('set_health', { health: 20 });
  c.settings.set('mobReflex', false);
  return { ents, pve: c };
}

describe('Track RF59 (4): the lines', () => {
  it('Realm 2026-12-20: a zombie in the caves under the bot whose way is not known yet holds the walk home with no line (before: `not home yet: a hostile within 24` 9 times)', () => {
    const solid = { boxes: [[0, 0, 0, 1, 1, 1]], top: 1, leaves: false };
    const air = { boxes: [], top: 0, leaves: false };
    const s = pve({ stand: () => undefined, cls: (_x: number, y: number) => (y === -62 || y === -63 ? solid : air) });
    const me = { x: 10.5, y: -61, z: 0.5 };
    const zombie = (id: bigint, pos: Vec3): EntityInfo => ({ runtimeId: id, uniqueId: id, type: 'minecraft:zombie', pos, vel: { x: 0, y: 0, z: 0 } }) as EntityInfo;
    s.ents.set(7n, zombie(7n, { x: 12.5, y: -72, z: 0.5 }));
    expect(s.pve.homeWayBlock(me, HOME, { reach: true })).toBe(HOME_WAY_PROBING);
    s.ents.set(8n, zombie(8n, { x: 18.5, y: -61, z: 0.5 }));
    expect(s.pve.homeWayBlock(me, HOME, { reach: true })).toBe('a hostile within 24');
    s.pve.dispose();
    for (const f of ['tasks/pve.ts', 'tasks/process/unload.ts']) expect(src(f)).toMatch(/!== HOME_WAY_PROBING/);
  });

  it("a take from a start shut in ends with the shut-in why (before: `no chest with oak log reached`)", () => {
    expect(shutGetLine('oak_log', 0, 4, 'I am shut in at 20216 91 -488: no way out without digging')).toBe('get oak_log: I am shut in at 20216 91 -488: no way out without digging; 4 short');
    expect(shutGetLine('glass', 1, 1, undefined)).toBe('get glass: I am shut in: no way out without digging; took 1; 1 short');
  });

  it('a cut never lands inside coordinates (before: `I am shut in at 20216 91...`)', () => {
    const t = 'get oak_log: I am shut in at 20216 91 -488: no way out without digging';
    expect(cutWords(t, 41)).toBe('get oak_log: I am shut in at...');
    expect(cutWords('chests: 3 left at 1 2 3 and more words here', 30)).toBe('chests: 3 left at 1 2 3 and...');
  });

  it("the chore scans not again from the cell a scan found shut in; once the body moves it does (before: 1 s after `!chests scan`)", async () => {
    const asked: unknown[] = [];
    const cell = { x: 40, y: -3, z: 0 };
    const rep = { ok: true, found: 4, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 1, pending: [{ x: 3, y: 0, z: 0 }], shutIn: { at: cell, places: 1 } };
    const runner = { scan: (_c: () => boolean, o?: unknown) => (asked.push({ ...(o as object) }), Promise.resolve(rep)), unload: () => Promise.reject(new Error('no')), cancel: () => undefined } as unknown as HomeRunner;
    let t = 0;
    let pos: Vec3 = { x: 40.5, y: -3, z: 0.5 };
    const c = new HomeChore({ runner, atHome: () => true, homeSeen: () => ({ seen: true }), idle: () => true, autoUnload: () => true, load: () => ({ stacks: 0, fullBoxes: 0 }), known: () => 2, getEnded: () => false, now: () => t, position: () => pos });
    const pm = new ProcessManager();
    pm.add(c);
    const step = async () => {
      t += 2000;
      pm.tick();
      await new Promise((r) => setTimeout(r, 0));
    };
    await step();
    expect(asked).toEqual([{ session: true }]);
    await step();
    await step();
    expect(asked).toHaveLength(1);
    pos = { x: 38.5, y: -3, z: 0.5 };
    await step();
    expect(asked).toHaveLength(2);
    expect(asked[1]).toMatchObject({ force: true, only: [{ x: 3, y: 0, z: 0 }] });
  });

  it("`!get <tool>`'s start counts no piece at home whose last read was worn; the read keeps each piece's uses left (before: `(1 there)` for a 10/250 shovel)", async () => {
    const recs = [rec(3, { contents: { iron_shovel: 2 }, gearLeft: { iron_shovel: [10, 200] } }), rec(5, { contents: { iron_shovel: 1 } })];
    const g = homeGearCounts(recs, 'iron_shovel', (left) => left > 10);
    expect(g).toEqual({ plain: 2, enchanted: 0, worn: [{ left: 10, max: 250 }] });
    expect(homeGearCounts(recs, 'iron_shovel').plain).toBe(3);
    const h = fakeHome({ containers: { '3,0,0': { kind: 'chest', items: [{ ...item('iron_shovel', 1), damage: 240 }, item('dirt')] } }, inv: [] });
    await h.logistics.scan(never);
    expect(h.memory.get({ x: 3, y: 0, z: 0 })?.gearLeft).toEqual({ iron_shovel: [10] });
    // the start line names the item when the only one carried is worn (before: `getting : first 1 iron_ingot`)
    expect(src('chat/commands-kit.ts')).toMatch(/const want = left\.length \? left : targets;/);
  });

  it("the scan's unreachable line names the nearest one or two places (before: `from 2 places`)", () => {
    const a = { x: 1, y: 2, z: 3 };
    const b = { x: 9, y: 2, z: 3 };
    const c = { x: 30, y: 2, z: 3 };
    expect(unreachableFrom([{ from: a }, { from: b }])).toBe(' from 1 2 3 and 9 2 3');
    expect(unreachableFrom([{ from: c }, { from: a }, { from: b }], { x: 0, y: 2, z: 3 })).toBe(' from 1 2 3, 9 2 3 and 1 more place');
    expect(unreachableFrom([{ from: c }, { from: a }], { x: 31, y: 2, z: 3 }, 1)).toBe(' from 30 2 3 and 1 more place');
    const r: ScanReport = { ok: true, found: 19, read: [], fresh: 0, forgotten: 0, failed: [], requests: 0, ms: 2000, radius: 24, at: { x: 0, y: 2, z: 3 }, unreachable: [{ p: { x: 1, y: 0, z: 0 }, kind: 'chest', reason: 'goto: unreachable', from: a }, { p: { x: 2, y: 0, z: 0 }, kind: 'chest', reason: 'goto: unreachable', from: c }] };
    expect(scanShort(r)).toBe('chests: read 0 of 19 within 24 blocks, 2 unreachable from 1 2 3 and 1 more place, in 2.0 s');
  });

  it("a resumed build's rate is over the cells this run placed (before: `in 7 s (1154 blocks/min)` with the resumed part's cells in)", () => {
    const job = Object.create(BuildJob.prototype) as BuildJob;
    Object.defineProperty(job, 'stats', { value: { placed: 144, dug: 0, replaced: 0, activeMs: 7000 } });
    Object.assign(job, { plan: { spec: { kind: 'fill' } }, base: 118, baseGone: 0 });
    expect(job.rate()).toBeCloseTo((26 * 60_000) / 7000);
    Object.assign(job, { base: 0 });
    expect(job.rate()).toBeCloseTo((144 * 60_000) / 7000);
  });

  it("a build's done line under the chat's bound goes to the chat in its short form too (before: a fill's 76 bytes kept `0 skipped` and the rate)", () => {
    expect(src('chat/commands-build.ts')).toMatch(/chatEnd !== said\.lines\[0\] && wireSize\(said\.lines\[0\]!\) <= CHAT_END_BYTES/);
  });
});
