// Track RF32: Realm check 32's faults outside the clear's stair (that is test/unit/skills/build-rf32.test.ts).
// 2, a fight never digs: the bow's walk to a place with a line and the sword's approach, step back and cover walks
// carry `digWay: false` (RC32: a bow walk for a skeleton went "shut in ... digging out, up to 128 natural blocks",
// 11 stone tunnelled, out through the grass); the builder's pickups the same (collect `digWay`).
// 3, obsidian from lava: every cell a pour may turn is asked of the dig rules that hold for any block there before the
// pour (RC32: a pool in the base round home got two pours, 12 obsidian, none dug), a pour whose blocks could not be dug
// is not made again, the site that turns the least lava goes first, and the end line says the made blocks left.
// 4, pens and portals: the wool said left in a pen is counted again at the end (RC32: `3 wool left in the pen` after
// the bot stepped in and picked them up), an egg is no wool, a pen job that can step over the fence does not wait at a
// crowded gate (RC32: two 5 s waits before the step), an egg on a pen's fence is not waited for at the gate, and the
// portal book says a portal gone once, then drops the far side's link to it (RC32: the line came on every status).
import { describe, expect, it } from 'vitest';
import { collectItems, type CollectDeps } from '../../src/skills/collect/collect.ts';
import { CombatController, FIGHT_WALK } from '../../src/skills/combat/combat.ts';
import { MobTracker } from '../../src/skills/combat/hostiles.ts';
import { EggPicker } from '../../src/skills/food/eggs.ts';
import { GATE_CROWDED, GatePast, type GatePastDeps, type Pen } from '../../src/skills/food/pen.ts';
import { Shearer, SheepTracker } from '../../src/skills/food/shear.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import { LavaObsidianJob, madeCells, pourSites, type LavaJobDeps } from '../../src/skills/portal/lava.ts';
import { blockInfoOf } from '../../src/skills/terrain/shapes.ts';
import type { GotoOptions, SkillResult } from '../../src/skills/types.ts';
import { PortalBook } from '../../src/tasks/portal-book.ts';
import { lavaObsidianLine } from '../../src/tasks/process/portal-build.ts';
import { PveController } from '../../src/tasks/pve.ts';
import { Inventory } from '../../src/world/inventory.ts';
import type { BlockInfo, EntityInfo, ItemStack, Vec3 } from '../../src/world/types.ts';
import { FakeLoop, FakeMover, FakeSource, mob } from './skills/pve-fakes.ts';

const at = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const k = (p: Vec3): string => `${p.x},${p.y},${p.z}`;
const item = (name: string, count = 1, extra: Partial<ItemStack> = {}): ItemStack => ({ name, networkId: 1, count, metadata: 0, ...extra });

// ---- 2: a fight never digs ------------------------------------------------------------------------------------------

describe('RF32 a fight never digs a way', () => {
  it('the sword\'s approach walk carries digWay false (no dig way, no dig-out)', () => {
    const ents = new Map<bigint, EntityInfo>([[7n, mob(7n, 'minecraft:zombie', { x: 0, y: -60, z: 10 })]]);
    const src = new FakeSource();
    const loop = new FakeLoop();
    const mover = new FakeMover();
    const inv = { slots: [null, null, item('iron_sword')] as (ItemStack | null)[], selected: 0 };
    const mobs = new MobTracker(src, { entities: () => ents, selfRuntimeId: () => 1n, selfPos: () => loop.state.pos });
    const combat = new CombatController({ loop, mover, entities: () => ents, mobs, inventory: inv, hotbar: { select: () => true, rawItem: () => undefined }, source: src, selfRuntimeId: () => 1n });
    void combat.fight(7n);
    loop.step();
    expect(mover.gotos[0]?.goal).toMatchObject({ type: 'near' });
    expect(mover.gotoOpts[0]?.digWay).toBe(false);
    expect(FIGHT_WALK).toEqual({ digWay: false });
  });

  it('the bow\'s walk to a place with a line carries digWay false (RC32: the walk dug out 11 stone through caves)', () => {
    const src = new FakeSource();
    const loop = new FakeLoop();
    const ents = new Map<bigint, EntityInfo>();
    const inv = new Inventory(() => null, () => 1n);
    const mover = Object.assign(new FakeMover(), { collect: () => Promise.resolve({ ok: true }) });
    const pve = new PveController({ source: src, world: { entities: ents, inventory: inv, self: { runtimeId: 1n, health: 20 } }, loop, skills: mover, home: () => undefined, shelter: () => undefined, inactive: () => false, options: { guard: { on: true, radius: 16 } } });
    const host = (pve as unknown as { bowProcess: { h: { walk(to: Vec3, ticks: number): Promise<SkillResult> } } }).bowProcess.h;
    void host.walk({ x: 4.5, y: -60, z: 8.5 }, 200);
    expect(mover.gotoOpts.at(-1)).toMatchObject({ allowBreak: false, digWay: false });
  });

  it('the builder\'s pickups: collect with digWay false passes it to every walk', async () => {
    const entities = new Map<bigint, EntityInfo>([[1n, { ...mob(1n, 'minecraft:item', { x: 3.5, y: -60, z: 0.5 }), item: item('dirt') }]]);
    const opts: (GotoOptions | undefined)[] = [];
    const state = { pos: { x: 0.5, y: -60, z: 0.5 }, corrections: 0, tick: 0n };
    const deps: CollectDeps = {
      entities: () => entities,
      state: () => state,
      waitTicks: (n) => {
        state.tick += BigInt(n);
        return Promise.resolve();
      },
      goto: (_g: NavGoal, o?: GotoOptions) => {
        opts.push(o);
        entities.clear();
        return Promise.resolve({ ok: true });
      },
      inventory: new Inventory(() => null, () => 1n),
      cancelled: () => false,
    };
    await collectItems(8, 100, deps, { digWay: false });
    expect(opts.length).toBeGreaterThan(0);
    expect(opts.every((o) => o?.digWay === false)).toBe(true);
  });
});

// ---- 3: obsidian from lava ------------------------------------------------------------------------------------------

/** Grass at y 63 over stone, air over it; cells set by hand win. */
class World {
  readonly cells = new Map<string, BlockInfo>();
  set(p: Vec3, name: string, states: Record<string, unknown> = {}): this {
    this.cells.set(k(p), blockInfoOf(name, states));
    return this;
  }
  read = (p: Vec3): BlockInfo | undefined => this.cells.get(k(p)) ?? blockInfoOf(p.y < 63 ? 'stone' : p.y === 63 ? 'grass_block' : 'air');
}
const LAVA = { liquid_depth: 0 };

function lavaDeps(w: World, sources: Vec3[], log: string[], o: { madeRule?: (p: Vec3) => string | undefined; digRule?: (p: Vec3) => string | undefined; from?: Vec3 } = {}): LavaJobDeps {
  const inv = new Map<string, number>([['water_bucket', 1]]);
  let pos: Vec3 = o.from ?? { x: 0.5, y: 64, z: -2.5 };
  return {
    blockAt: w.read,
    lavaNear: () => sources,
    position: () => pos,
    goto: (g) => {
      if (g.type === 'block') pos = { x: g.p.x + 0.5, y: g.p.y, z: g.p.z + 0.5 };
      return Promise.resolve({ ok: true });
    },
    // the water turns the still lava within 4 of where it falls (madeCells' reach)
    pour: (p) => {
      log.push(`pour ${k(p)}`);
      inv.set('water_bucket', 0);
      for (const c of sources) if (w.read(c)?.name === 'lava' && Math.abs(c.x - p.x) <= 4 && Math.abs(c.z - p.z) <= 4) w.set(c, 'obsidian');
      return Promise.resolve({ ok: true });
    },
    fill: () => {
      inv.set('water_bucket', 1);
      return Promise.resolve({ ok: true });
    },
    dig: (p) => {
      log.push(`dig ${k(p)}`);
      w.set(p, 'air');
      inv.set('obsidian', (inv.get('obsidian') ?? 0) + 1);
      return Promise.resolve({ ok: true });
    },
    digRule: (p) => o.digRule?.(p),
    ...(o.madeRule ? { madeRule: o.madeRule } : {}),
    collect: () => Promise.resolve(),
    count: (name) => inv.get(name) ?? 0,
    waitTicks: () => Promise.resolve(),
  };
}

describe('RF32 obsidian from lava: the dig rules before the pour, one pour that could not be dug, the least lava first', () => {
  it('lava inside the base round home (protectRadius): no water poured, said in words (RC32: two pours, 12 obsidian, none dug)', async () => {
    const w = new World().set(at(0, 63, 0), 'lava', LAVA).set(at(1, 63, 0), 'lava', LAVA);
    const log: string[] = [];
    const home = (p: Vec3): string | undefined => (Math.hypot(p.x, p.z) <= 32 ? 'protected_area' : undefined);
    expect(pourSites(w.read, [at(0, 63, 0), at(1, 63, 0)], at(0.5, 64, -2.5), home)).toEqual([]);
    const end = await new LavaObsidianJob(lavaDeps(w, [at(0, 63, 0), at(1, 63, 0)], log, { madeRule: home }), 2).run(() => false);
    expect(log).toEqual([]);
    expect(end).toMatchObject({ made: 0, got: 0 });
    expect(end.why).toMatch(/^no water poured: the obsidian it would make at -?\d+ 63 0 could not be dug \(inside the base round home \(protectRadius\)\)$/);
  });

  it('a pour whose obsidian a rule keeps from being dug is not made again; the end line says how many were left', async () => {
    // two pools 20 apart; the rule shows up only on the made blocks (no madeRule): the old job poured on the second too
    const w = new World().set(at(0, 63, 0), 'lava', LAVA).set(at(1, 63, 0), 'lava', LAVA).set(at(20, 63, 0), 'lava', LAVA);
    const sources = [at(0, 63, 0), at(1, 63, 0), at(20, 63, 0)];
    const log: string[] = [];
    const end = await new LavaObsidianJob(lavaDeps(w, sources, log, { digRule: () => 'protected_area' }), 3).run(() => false);
    expect(log.filter((l) => l.startsWith('pour'))).toHaveLength(1);
    expect(log.filter((l) => l.startsWith('dig'))).toEqual([]);
    expect(end).toMatchObject({ dug: 0, got: 0 });
    expect(end.left).toBe(end.made);
    expect(end.why).toBe('the obsidian made could not all be dug (inside the base round home (protectRadius))');
    expect(lavaObsidianLine({ ...end, ms: 18_000 }, 3)).toBe(`get obsidian: 0/3 got (${end.made} made from lava, 0 dug) in 18 s; the obsidian made could not all be dug (inside the base round home (protectRadius)); ${end.made} made obsidian left on the lava`);
  });

  it('the site whose pour turns the least lava goes first, a nearer wide pool after (RC32: one 0.5 s pour made 15)', () => {
    const w = new World();
    const pool: Vec3[] = [];
    for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) pool.push(at(x, 63, z));
    for (const c of pool) w.set(c, 'lava', LAVA);
    const lone = at(20, 63, 0);
    w.set(lone, 'lava', LAVA);
    expect(madeCells(w.read, at(0, 63, 0))).toHaveLength(16);
    expect(madeCells(w.read, lone)).toHaveLength(1);
    const sites = pourSites(w.read, [...pool, lone], at(0.5, 64, -3.5));
    expect(sites.length).toBeGreaterThan(1);
    expect(sites[0]!.lava).toEqual(lone);
  });
});

// ---- 4: pens and portals --------------------------------------------------------------------------------------------

const PEN: Pen = { id: '1,0,1', y: 0, min: { x: 1, z: 1 }, max: { x: 5, z: 5 }, cells: 25, fences: 23 };
const crowded: SkillResult = { ok: false, reason: GATE_CROWDED, note: 'the gate at 3 0 0 stayed crowded: a chicken 0.3 from it' };
const inPen = (p: Vec3): boolean => p.x >= 1 && p.x < 6 && p.z >= 1 && p.z < 6;

function ent(rid: number, type: string, x: number, z: number, extra: Partial<EntityInfo> = {}): EntityInfo {
  return { runtimeId: BigInt(rid), uniqueId: BigInt(rid), type: `minecraft:${type}`, pos: { x, y: 0, z }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0, ...extra };
}
function conn() {
  const fns = new Map<string, ((p: Record<string, unknown>) => void)[]>();
  return {
    on: (name: string, fn: (p: Record<string, unknown>) => void) => {
      fns.set(name, [...(fns.get(name) ?? []), fn]);
      return () => undefined;
    },
  };
}

describe('RF32 the shear: the wool left said only while it lies there; an egg is no wool; no gate wait with a step', () => {
  it('wool left behind the gate, then picked up from inside: not in the end line; `picked up N wool` counts the wool alone', async () => {
    const entities = new Map<bigint, EntityInfo>();
    entities.set(1n, ent(1, 'sheep', 2.5, 2.5));
    entities.set(2n, ent(2, 'sheep', 4.5, 4.5));
    const tracker = new SheepTracker(conn());
    tracker.apply(1n, [{ key: 'color', value: 0 }]);
    tracker.apply(2n, [{ key: 'color', value: 0 }]);
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    slots[1] = item('shears', 1, { damage: 4 });
    const inv = { slots, selected: 1 };
    const pos = { x: 2.5, y: 0, z: -1.5 };
    const lines: string[] = [];
    const gotos: (GotoOptions | undefined)[] = [];
    let wool = 100;
    const drop = (x: number, z: number): void => {
      wool++;
      entities.set(BigInt(wool), ent(wool, 'item', x, z, { item: item('white_wool', 2) }));
    };
    let entered = 0;
    const shearer = new Shearer({
      entities: () => entities,
      mover: {
        goto: (g, o) => {
          gotos.push(o);
          if (g.type !== 'near') return Promise.resolve({ ok: true });
          // from outside, into the pen: the gate is crowded (the step comes in enterPen)
          if (!inPen(pos) && inPen(g.p) && entered === 0 && g.p.x > 4) return Promise.resolve(crowded);
          if (inPen(pos) || !inPen(g.p)) Object.assign(pos, { x: g.p.x - 1, z: g.p.z });
          else Object.assign(pos, { x: g.p.x, z: 0.5 }); // over the fence from outside
          return Promise.resolve({ ok: true });
        },
      },
      loop: { state: { pos }, setCommand: () => undefined, waitTicks: () => Promise.resolve() },
      inventory: inv,
      hotbar: { select: (s) => ((inv.selected = s), true), rawItem: () => ({ network_id: 7, count: 1, metadata: 0, has_stack_id: false, block_runtime_id: 0 }) },
      puller: { pull: () => Promise.resolve({ ok: false }) },
      source: {
        queue: (name, params) => {
          if (name !== 'inventory_transaction') return;
          const rid = (params.transaction as { transaction_data: { entity_runtime_id: bigint } }).transaction_data.entity_runtime_id;
          tracker.apply(rid, [{ key: 'flags', value: { sheared: true } }]);
          const e = entities.get(rid)!;
          drop(e.pos.x, e.pos.z);
        },
      },
      isBaby: () => false,
      sheep: tracker,
      // the pickup takes what lies within 4 when the bot is on its side of the fence, and an egg lying by the pen
      pickUp: () => {
        const got: Record<string, number> = {};
        for (const [rid, e] of [...entities]) {
          if (e.type !== 'minecraft:item' || inPen(e.pos) !== inPen(pos)) continue;
          got[e.item!.name] = (got[e.item!.name] ?? 0) + e.item!.count;
          entities.delete(rid);
        }
        if (inPen(pos)) got.egg = 1;
        return Promise.resolve(got);
      },
      wearLimit: () => 10,
      penOf: (e) => (inPen(e.pos) ? PEN : undefined),
      penAt: (p) => (inPen(p) ? PEN : undefined),
      enterPen: () => {
        entered++;
        Object.assign(pos, { x: 3.5, z: 1.5 });
        return Promise.resolve({ ok: true });
      },
      canStep: () => true,
      leavePen: () => {
        Object.assign(pos, { x: 2.5, z: -1.5 });
        return Promise.resolve({ ok: true, closed: 1 });
      },
      closeGates: () => Promise.resolve(0),
      log: { info: (m: string) => void lines.push(m), warn: () => undefined, debug: () => undefined, error: () => undefined },
    });
    const res = await shearer.shear({ areas: [{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }] }, () => false);
    expect(res.sheared).toBe(2);
    expect(entered).toBe(1);
    // the first sheep's wool was said left (from outside), then picked up from inside with the second's
    expect(lines.some((l) => l.startsWith('shear: 2 wool left in the pen round'))).toBe(true);
    expect(res.woolLeft).toBeUndefined();
    expect(lines.some((l) => l.includes('picked up since'))).toBe(true);
    // the egg that came in with the wool is not counted as wool
    expect(lines.filter((l) => /^shear: picked up \d+ wool/.test(l)).at(-1)).toBe('shear: picked up 4 wool round #2');
    // the walks to a penned sheep from outside, a step possible: no wait at the crowded gate
    expect(gotos.filter((o) => o?.gateWait === 0).length).toBeGreaterThan(0);
  });

  it('GatePast: no gate wait into a pen not entered yet when a step is possible; the wait as before when it is not', async () => {
    const me = { x: 3.5, y: 0, z: -2 };
    const seen: (GotoOptions | undefined)[] = [];
    const o = { pen0: PEN, me: () => me, approach: (g?: GotoOptions) => (seen.push(g), Promise.resolve(crowded)), cancelled: () => false };
    const deps = (step: boolean): GatePastDeps => ({ enterPen: () => Promise.resolve({ ok: false }), canStep: () => step });
    await new GatePast().walk(o, deps(true));
    await new GatePast().walk(o, deps(false));
    expect(seen).toEqual([{ gateWait: 0 }, undefined]);
  });
});

describe('RF32 an egg on a pen\'s fence is not waited for at the gate', () => {
  it('the egg on the fence top (in no pen, the pen beside it): its pickup walk has no gate wait; an egg in the open keeps the default', async () => {
    const entities = new Map<bigint, EntityInfo>([
      [1n, { ...ent(1, 'item', 0.5, 3.5), pos: { x: 0.5, y: 1.5, z: 3.5 }, item: item('egg') }],
      [2n, { ...ent(2, 'item', -6.5, -6.5), item: item('egg') }],
    ]);
    const slots: (ItemStack | null)[] = Array.from({ length: 36 }, () => null);
    const pos = { x: -3, y: 0, z: 3.5 };
    const calls: { x: number; o: { gateWait?: number } | undefined }[] = [];
    const picker = new EggPicker({
      entities: () => entities,
      mover: { goto: () => Promise.resolve({ ok: true }) },
      position: () => pos,
      inventory: { slots },
      collect: (origin, _r, _c, o) => {
        calls.push({ x: Math.floor(origin.x), o });
        for (const [rid, e] of [...entities]) {
          if (Math.hypot(e.pos.x - origin.x, e.pos.z - origin.z) > 0.1) continue;
          const i = slots.findIndex((s) => s === null || s.name === 'egg');
          slots[i] = item('egg', (slots[i]?.count ?? 0) + 1);
          entities.delete(rid);
        }
        return Promise.resolve({ gained: {} });
      },
      penAt: (p) => (inPen(p) && Math.floor(p.y) === 0 ? PEN : undefined),
    });
    await picker.pick([{ center: { x: 0, y: 0, z: 0 }, radius: 16, dy: 4 }], () => false);
    expect(calls.find((c) => c.x === 0)?.o).toEqual({ gateWait: 0 });
    expect(calls.find((c) => c.x === -7)?.o).toBeUndefined();
  });
});

describe('RF32 the portal book says a portal gone once', () => {
  it('the gone line once, then the far side\'s link to it dropped: no `(gone)` on every status after (RC32)', () => {
    const book = new PortalBook();
    book.note(0, at(1, 64, 0), { built: true, axis: 'x' });
    book.trip({ dim: 0, x: 1, y: 64, z: 0 }, { dim: 1, x: 12, y: 70, z: -4 });
    // the frame taken away: no portal block round it, every cell loaded
    expect(book.check(0, () => ({ name: 'air' }))).toHaveLength(1);
    expect(book.lines(1)).toEqual(['nether 12 70 -4 -> overworld 1 64 0 (gone)']);
    expect(book.takeGone()).toEqual(['overworld 1 64 0']);
    expect(book.takeGone()).toEqual([]);
    expect(book.lines(1)).toEqual(['nether 12 70 -4']);
    expect(book.portals.find((r) => r.dim === 1)?.link).toBeUndefined();
  });
});
