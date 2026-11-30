// Track B11 (ADR 0136, docs/build.md "Cells that wait (Track B11)"): a column's load sized to the room and the rest
// placed on a climb after a refill, cells that wait for the cell under or beside them, the reach proof (sim.ts walkReach)
// that spares a walk no goto can make, [again] sections that try their own skips while they place something, the room
// made for a block by the kinds placed last, and no stow in a round that has nothing left needing the room.
import { describe, expect, it } from 'vitest';
import { THROWAWAY_BLOCKS } from '../../../src/skills/survival/keeper.ts';
import type { ItemStack } from '../../../src/world/types.ts';
import { billOf, carriesSilkTouch, ENCH_SILK_TOUCH, getHow, nextFetchStep, stepTarget, type Bill, type FetchNow } from '../../../src/skills/build/bill.ts';
import { BuildJob, type JobDeps } from '../../../src/skills/build/job.ts';
import { OURS_IN_IT, planBuild, type Plan, type PlanOptions, type Step } from '../../../src/skills/build/plan.ts';
import { BuildProgress } from '../../../src/skills/build/progress.ts';
import { BuildRunner, DIG_COST, outRadius, type RunnerDeps, type RunnerSupply } from '../../../src/skills/build/runner.ts';
import { canStand, digWayOut, feetFree, supportsOf, walkReach, wayOut, type Area } from '../../../src/skills/build/sim.ts';
import { neverClicked, unheld, withoutUnheld } from '../../../src/skills/build/hang.ts';
import { isInteractive, sneakClickable } from '../../../src/skills/place/place.ts';
import { mapJavaState } from '../../../src/skills/build/formats/java.ts';
import { isNaturalTerrain } from '../../../src/skills/place/scaffold.ts';
import { add, key, type BuildSpec, type Cell } from '../../../src/skills/build/types.ts';
import { FakeBot, FakeInventory, FlatWorld } from './build-fakes.ts';

const F = -60;
const START: Cell = { x: 0, y: F, z: 0 };
const box = (r: number, top = 12): Area => ({ min: { x: -r, y: F - 3, z: -r }, max: { x: r, y: F + top, z: r } });

describe('walkReach: a walk no goto can make is proved (Track B11)', () => {
  it('open ground: reached; a room closed on every side: proved, the set holds the room only', () => {
    const w = new FlatWorld();
    expect(walkReach(w, START, [{ x: 6, y: F, z: 3 }], box(10))).toBe(true);
    // a closed stone room 5 x 5 inside, walls 3 high, a roof
    for (let x = -3; x <= 3; x++) {
      for (let z = -3; z <= 3; z++) {
        const wall = Math.max(Math.abs(x), Math.abs(z)) === 3;
        for (let y = F; y < F + 3; y++) if (wall) w.set({ x, y, z }, 'stone');
        w.set({ x, y: F + 3, z }, 'stone');
      }
    }
    const r = walkReach(w, START, [{ x: 6, y: F, z: 0 }], box(10));
    expect(r).toBeInstanceOf(Set);
    expect([...(r as Set<string>)].every((k) => k.split(',').map(Number).every((v, i) => (i === 1 ? true : Math.abs(v) <= 2)))).toBe(true);
    // from outside the room the inside is proved the same way (the roof's top is reached, its inside is not)
    expect(walkReach(w, { x: 6, y: F, z: 0 }, [START], box(10))).toBeInstanceOf(Set);
    // a door in the wall: reached
    w.set({ x: 3, y: F, z: 0 }, 'oak_door');
    w.set({ x: 3, y: F + 1, z: 0 }, 'oak_door');
    expect(walkReach(w, START, [{ x: 6, y: F, z: 0 }], box(10))).toBe(true);
  });

  it('an upper floor on posts 4 up: no stair, proved; a ladder, stairs, or a step of slabs: reached', () => {
    const make = () => {
      const w = new FlatWorld();
      for (let x = 2; x <= 6; x++) for (let z = -2; z <= 2; z++) w.set({ x, y: F + 3, z }, 'oak_planks');
      for (const [x, z] of [[2, -2], [6, -2], [2, 2], [6, 2]] as const) for (let y = F; y < F + 3; y++) w.set({ x, y, z }, 'oak_log');
      return w;
    };
    const goal = { x: 4, y: F + 4, z: 0 };
    expect(walkReach(make(), START, [goal], box(10))).toBeInstanceOf(Set);
    // a ladder up the side
    const lad = make();
    for (let y = F; y <= F + 3; y++) lad.cells.set(key({ x: 1, y, z: 0 }), { name: 'ladder', boxes: [[0.8, 0, 0, 1, 1, 1]] });
    expect(walkReach(lad, START, [goal], box(10))).toBe(true);
    // a stair of full blocks, one up a step
    const st = make();
    for (let k = 0; k < 4; k++) for (let y = F; y <= F + k; y++) st.set({ x: -2 + k - 2, y, z: 0 }, 'stone');
    for (let k = 0; k < 4; k++) for (let y = F; y <= F + 2; y++) st.set({ x: 1, y, z: 0 }, 'stone');
    expect(walkReach(st, START, [goal], box(10))).toBe(true);
  });

  it('a gap of three in a walkway is jumped; natural blocks in the way are dug, the build’s are not', () => {
    const w = new FlatWorld();
    // a walkway 3 up from the floor of a pit: only across the gap
    for (let x = -6; x <= 6; x++) {
      for (let z = -1; z <= 1; z++) {
        for (let y = F - 3; y < F; y++) w.set({ x, y, z }, 'air');
        if (x <= -3 || x >= 1) w.set({ x, y: F - 1, z }, 'stone');
      }
    }
    expect(walkReach(w, { x: -4, y: F, z: 0 }, [{ x: 4, y: F, z: 0 }], box(10))).toBe(true);
    // a wall of dirt round the bot: dug with the natural rule, a wall of stone bricks is not
    const d = new FlatWorld();
    const s = new FlatWorld();
    for (let x = -2; x <= 2; x++) {
      for (let z = -2; z <= 2; z++) {
        if (Math.max(Math.abs(x), Math.abs(z)) !== 2) continue;
        for (let y = F; y < F + 4; y++) {
          d.set({ x, y, z }, 'dirt');
          s.set({ x, y, z }, 'stone_bricks');
        }
      }
    }
    for (const w2 of [d, s]) for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) for (let y = F - 3; y < F; y++) w2.set({ x, y, z }, 'bedrock');
    expect(walkReach(d, START, [{ x: 6, y: F, z: 0 }], box(10), { natural: isNaturalTerrain })).toBe(true);
    expect(walkReach(s, START, [{ x: 6, y: F, z: 0 }], box(10), { natural: isNaturalTerrain })).toBeInstanceOf(Set);
  });
});

/** A plan of place steps in this order with their stands, no columns. */
function placePlan(cells: { pos: Cell; item: string; stand?: Cell }[], label = 'cells'): Plan {
  const steps: Step[] = cells.map((c) => ({ op: 'place', pos: c.pos, name: c.item, item: c.item, ...(c.stand ? { stand: c.stand } : {}) }));
  const materials: Record<string, number> = {};
  for (const c of cells) materials[c.item] = (materials[c.item] ?? 0) + 1;
  return { spec: { kind: 'file', label, places: cells.map((c) => ({ pos: c.pos, name: c.item })) }, steps, work: steps.length, already: 0, occupied: 0, skipped: [], scaffolds: 0, scaffoldPeak: 0, materials, ms: 0 };
}

describe('the runner: cells that wait (Track B11)', () => {
  it('a cell on an upper floor no walk gets to: no walk planned, the cell waits and is skipped at the end (the job tries it again)', async () => {
    const w = new FlatWorld();
    // a block 3 high, 15 x 9: its top is out of reach from the ground and no walk climbs its sides (a drop off them is
    // a way out: the stands on it pass the way-out rule)
    for (let x = 2; x <= 16; x++) for (let z = -4; z <= 4; z++) for (let y = F; y < F + 3; y++) w.set({ x, y, z }, 'stone_bricks');
    const t = { x: 9, y: F + 3, z: 0 };
    const p = placePlan([{ pos: t, item: 'stone', stand: { x: 9, y: F + 3, z: 1 } }]);
    // the block is the build's (placed before): the proof looks over the whole build
    for (const [k, b] of w.cells) {
      const [x, y, z] = k.split(',').map(Number);
      p.spec.places.push({ pos: { x: x!, y: y!, z: z! }, name: b.name });
    }
    const bot = new FakeBot(w, new FakeInventory({ stone: 4, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(p, bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    // before: a goto planned for every attempt (on the house 28 s each, three a cell)
    expect(bot.gotos).toBe(0);
    expect(r.stats.proved).toBe(1);
    expect(r.stats.skipped).toEqual([{ pos: t, reason: 'place: waited: no walk gets to a stand in reach' }]);
  });

  it('a cell whose only support was skipped waits for it, untried', async () => {
    const w = new FlatWorld();
    const a = { x: 3, y: F, z: 3 };
    const b = { x: 3, y: F + 1, z: 3 };
    const p = placePlan([{ pos: a, item: 'stone' }, { pos: b, item: 'stone' }]);
    // every click on a is refused (three tries), b hangs on a alone
    const bot = new FakeBot(w, new FakeInventory({ stone: 4, dirt: 16 }), { x: 0.5, y: F, z: 0.5 }, { rejectFirst: 3 });
    const r = new BuildRunner(p, bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    expect(bot.places).toBe(3);
    expect(r.stats.waited).toBe(1);
    expect(r.stats.skipped.map((s) => s.reason)).toEqual(['place: place: rejected', `place: waited: waits for ${a.x} ${a.y} ${a.z} (nothing else to click)`]);
  });
});

/** Track B4's box supply over the fake bot with a room that knows the slots (ROOM_MARGIN 4). */
class SlotSupply implements RunnerSupply {
  readonly boxed = new Map<string, number>();
  readonly calls: string[] = [];
  slots = 36;
  private readonly bot: FakeBot;
  constructor(bot: FakeBot, init: Record<string, number>) {
    this.bot = bot;
    for (const [k, v] of Object.entries(init)) this.boxed.set(k, v);
  }
  private names(n: string | readonly string[]): string[] {
    return typeof n === 'string' ? [n] : [...n];
  }
  freeSlots(): number {
    let used = 0;
    for (const [, n] of this.bot.inv.items) if (n > 0) used += Math.ceil(n / 64);
    return this.slots - used;
  }
  room(): number {
    return Math.max(0, this.freeSlots() - 4) * 64;
  }
  carried(n: string | readonly string[]): number {
    return this.names(n).reduce((a, k) => a + (this.boxed.get(k) ?? 0), 0);
  }
  contents(): Map<string, number> {
    return new Map([...this.boxed].filter(([, n]) => n > 0));
  }
  ensure(n: string | readonly string[], target: number) {
    const ns = this.names(n);
    let loose = ns.reduce((a, k) => a + this.bot.inv.count(k), 0);
    let from = 0;
    for (const k of ns) {
      const take = Math.min(Math.max(0, target - loose), this.boxed.get(k) ?? 0);
      if (take <= 0) continue;
      this.boxed.set(k, (this.boxed.get(k) ?? 0) - take);
      this.bot.inv.add(k, take);
      loose += take;
      from += take;
    }
    if (from) this.calls.push(`ensure ${ns.join('/')} ${from}`);
    return Promise.resolve({ ok: loose >= target, loose, fromBoxes: from });
  }
  stow(n: string | readonly string[], keep: number) {
    const ns = this.names(n);
    let extra = Math.max(0, ns.reduce((a, k) => a + this.bot.inv.count(k), 0) - keep);
    let stowed = 0;
    for (const k of [...ns].reverse()) {
      const m = Math.min(extra, this.bot.inv.count(k));
      this.bot.inv.add(k, -m);
      this.boxed.set(k, (this.boxed.get(k) ?? 0) + m);
      stowed += m;
      extra -= m;
    }
    return Promise.resolve({ stowed });
  }
  takeMany(want: Record<string, number>) {
    const taken: Record<string, number> = {};
    for (const [k, n] of Object.entries(want)) {
      // the box's take keeps two slots free
      const t = Math.min(n, this.boxed.get(k) ?? 0, Math.max(0, this.freeSlots() - 2) * 64);
      if (t <= 0) continue;
      this.boxed.set(k, (this.boxed.get(k) ?? 0) - t);
      this.bot.inv.add(k, t);
      taken[k] = t;
    }
    this.calls.push(`take ${Object.entries(taken).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    return Promise.resolve({ taken, boxes: 1 });
  }
  stowMany(keep: Record<string, number>) {
    const stowed: Record<string, number> = {};
    for (const [k, n] of Object.entries(keep)) {
      const m = Math.max(0, this.bot.inv.count(k) - n);
      if (m <= 0) continue;
      this.bot.inv.add(k, -m);
      this.boxed.set(k, (this.boxed.get(k) ?? 0) + m);
      stowed[k] = m;
    }
    this.calls.push(`stowMany ${Object.entries(stowed).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    return Promise.resolve({ stowed, boxes: 1 });
  }
}

describe('a column never starts with a load it cannot carry (Track B11)', () => {
  /** A column 3 high at 5, F, 5 whose top places four kinds round it, each on a post of stone. */
  function columnPlan(): { plan: Plan; cells: Cell[]; kinds: string[] } {
    const base = { x: 5, y: F, z: 5 };
    const top = add(base, 0, 3, 0);
    const kinds = ['smooth_quartz', 'brown_carpet', 'spruce_slab', 'green_wool'];
    const cells = [add(top, 1, 0, 0), add(top, -1, 0, 0), add(top, 0, 0, 1), add(top, 0, 0, -1)];
    const steps: Step[] = [{ op: 'pillar', base, height: 3 }, ...cells.map((pos, i): Step => ({ op: 'place', pos, name: kinds[i]!, item: kinds[i]!, top })), { op: 'descend', base, height: 3 }];
    const materials = Object.fromEntries(kinds.map((k) => [k, 1]));
    return { plan: { spec: { kind: 'file', label: 'column', places: cells.map((pos, i) => ({ pos, name: kinds[i]! })) }, steps, work: 4, already: 0, occupied: 0, skipped: [], scaffolds: 3, scaffoldPeak: 3, materials, ms: 0 }, cells, kinds };
  }
  const posts = (w: FlatWorld, cells: Cell[]) => {
    for (const c of cells) for (let y = F; y < c.y; y++) w.set({ x: c.x, y, z: c.z }, 'stone');
  };

  it('four kinds, room for three: three go up, the fourth waits on the top, a refill on the ground and a second climb place it', async () => {
    const { plan, cells, kinds } = columnPlan();
    const w = new FlatWorld();
    posts(w, cells);
    const bot = new FakeBot(w, new FakeInventory({ dirt: 32, bread: 1, arrow: 1 }), { x: 0.5, y: F, z: 0.5 });
    const sup = new SlotSupply(bot, Object.fromEntries(kinds.map((k) => [k, 64])));
    // 10 slots: dirt, bread, arrow, 7 free; 4 kept: 3 for the column
    sup.slots = 10;
    const r = new BuildRunner(plan, { ...bot.deps(), supply: sup });
    expect(await r.run()).toEqual({ state: 'done' });
    for (const [i, c] of cells.entries()) expect(w.name(c)).toBe(kinds[i]);
    // before: `out of green_wool on the column (placed later)`, skipped
    expect(r.stats.skipped).toEqual([]);
    expect(r.stats.placed).toBe(4);
    expect(r.stats).toMatchObject({ waited: 1, climbs: 1 });
    expect(sup.calls.filter((c) => c.startsWith('take'))).toEqual(['take 1 smooth_quartz, 1 brown_carpet, 1 spruce_slab', 'take 1 green_wool']);
    // the column dug both times, the bot on the ground
    expect(bot.feet.y).toBe(F);
    for (let y = F; y < F + 3; y++) expect(w.name({ x: 5, y, z: 5 })).toBe('air');
  });

  it('room is made first: the build’s kinds placed later go into a box, the column climbs once with all four', async () => {
    const { plan, cells, kinds } = columnPlan();
    // a later step places oak planks and stone bricks far off: they are carried loose
    plan.steps.push({ op: 'place', pos: { x: 12, y: F, z: 0 }, name: 'stone_bricks', item: 'stone_bricks' }, { op: 'place', pos: { x: 12, y: F, z: 2 }, name: 'oak_planks', item: 'oak_planks' });
    plan.spec.places.push({ pos: { x: 12, y: F, z: 0 }, name: 'stone_bricks' }, { pos: { x: 12, y: F, z: 2 }, name: 'oak_planks' });
    const w = new FlatWorld();
    posts(w, cells);
    const bot = new FakeBot(w, new FakeInventory({ dirt: 32, stone_bricks: 64, oak_planks: 64 }), { x: 0.5, y: F, z: 0.5 });
    const sup = new SlotSupply(bot, Object.fromEntries(kinds.map((k) => [k, 64])));
    sup.slots = 10; // dirt, bricks, planks: 7 free, 3 for the column, 4 wanted
    const r = new BuildRunner(plan, { ...bot.deps(), supply: sup });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.skipped).toEqual([]);
    expect(r.stats.climbs ?? 0).toBe(0);
    // the later kinds went into a box before the column's take, never the column's own
    expect(sup.calls[0]).toMatch(/^stowMany (?!.*(smooth_quartz|brown_carpet|spruce_slab|green_wool)).*oak_planks/);
    expect(sup.calls[1]).toBe('take 1 smooth_quartz, 1 brown_carpet, 1 spruce_slab, 1 green_wool');
    expect(w.name({ x: 12, y: F, z: 2 })).toBe('oak_planks');
  });

  it('Track B16: a throwaway kind the build places, carried past the reserve, goes into a box all but the reserve', async () => {
    const { plan, cells, kinds } = columnPlan();
    // a later step places dirt far off: the bot carries 208 dirt (4 slots), the reserve is 16 of them
    plan.steps.push({ op: 'place', pos: { x: 12, y: F, z: 0 }, name: 'dirt', item: 'dirt' });
    plan.spec.places.push({ pos: { x: 12, y: F, z: 0 }, name: 'dirt' });
    plan.materials.dirt = 1;
    const w = new FlatWorld();
    posts(w, cells);
    const bot = new FakeBot(w, new FakeInventory({ dirt: 208 }), { x: 0.5, y: F, z: 0.5 });
    const sup = new SlotSupply(bot, Object.fromEntries(kinds.map((k) => [k, 64])));
    sup.slots = 10; // 4 of dirt: 6 free, 2 for the column, 4 wanted
    const r = new BuildRunner(plan, { ...bot.deps(), supply: sup });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.skipped).toEqual([]);
    // before: dirt was never stowable (a throwaway kind), the column climbed twice
    expect(sup.calls[0]).toBe('stowMany 191 dirt'); // (the reserve's 16 and the 1 the stretch places stay)
    expect(sup.calls[1]).toBe('take 1 smooth_quartz, 1 brown_carpet, 1 spruce_slab, 1 green_wool');
    expect(r.stats.climbs ?? 0).toBe(0);
  });

  it('two throwaway kinds the build places, both past the reserve: the stow keeps the reserve loose across them (before: each kind counted the other as the reserve and both went)', async () => {
    const { plan, cells, kinds } = columnPlan();
    plan.steps.push({ op: 'place', pos: { x: 12, y: F, z: 0 }, name: 'dirt', item: 'dirt' }, { op: 'place', pos: { x: 12, y: F, z: 2 }, name: 'cobblestone', item: 'cobblestone' });
    plan.spec.places.push({ pos: { x: 12, y: F, z: 0 }, name: 'dirt' }, { pos: { x: 12, y: F, z: 2 }, name: 'cobblestone' });
    plan.materials.dirt = 1;
    plan.materials.cobblestone = 1;
    const w = new FlatWorld();
    posts(w, cells);
    // the Realm's stop: 39 dirt and 29 cobblestone loose, no room for the column's take without a stow
    const bot = new FakeBot(w, new FakeInventory({ dirt: 39, cobblestone: 29, oak_planks: 64, stone_bricks: 64, bread: 64, arrow: 64 }), { x: 0.5, y: F, z: 0.5 });
    const sup = new SlotSupply(bot, Object.fromEntries(kinds.map((k) => [k, 64])));
    sup.slots = 10; // 6 used: 4 free, 4 wanted (and the margin)
    let lowest = Number.MAX_SAFE_INTEGER;
    const stowMany = sup.stowMany.bind(sup);
    sup.stowMany = (keep: Record<string, number>) => {
      const r = stowMany(keep);
      lowest = Math.min(lowest, bot.inv.count('dirt') + bot.inv.count('cobblestone'));
      return r;
    };
    const r = new BuildRunner(plan, { ...bot.deps(), supply: sup });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.skipped).toEqual([]);
    // never fewer loose than the reserve (16) after a stow; before: `29 cobblestone, 39 dirt into my shulker boxes`, 0 loose
    expect(lowest).toBeGreaterThanOrEqual(16);
  });

  it('the scaffold blocks only in a box and no room under the box margin: room is made for them first (before: `out of throwaway blocks for scaffolding`)', async () => {
    const { plan, cells, kinds } = columnPlan();
    plan.steps.push({ op: 'place', pos: { x: 12, y: F, z: 0 }, name: 'stone_bricks', item: 'stone_bricks' }, { op: 'place', pos: { x: 12, y: F, z: 2 }, name: 'oak_planks', item: 'oak_planks' });
    plan.spec.places.push({ pos: { x: 12, y: F, z: 0 }, name: 'stone_bricks' }, { pos: { x: 12, y: F, z: 2 }, name: 'oak_planks' });
    const w = new FlatWorld();
    posts(w, cells);
    // the column's kinds loose, two later kinds loose, no scaffold block loose: 6 used of 10, 4 free (room 0)
    const bot = new FakeBot(w, new FakeInventory({ ...Object.fromEntries(kinds.map((k) => [k, 1])), oak_planks: 64, stone_bricks: 64 }), { x: 0.5, y: F, z: 0.5 });
    const sup = new SlotSupply(bot, { dirt: 64 });
    sup.slots = 10;
    const r = new BuildRunner(plan, { ...bot.deps(), supply: sup });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.skipped).toEqual([]);
    const i = sup.calls.findIndex((c) => c.startsWith('ensure dirt'));
    expect(i).toBeGreaterThan(0);
    expect(sup.calls.slice(0, i).some((c) => /^stowMany .*(oak_planks|stone_bricks)/.test(c))).toBe(true);
    for (const [j, c] of cells.entries()) expect(w.name(c)).toBe(kinds[j]);
  });

  it('makeRoomFor: the kinds placed last go first, only as many as the block needs', async () => {
    // out of the coral on the ground with a full inventory: the room for it comes from the kind placed last
    const w = new FlatWorld();
    const items = ['dead_fire_coral_block', 'green_wool', 'moss_block', 'azalea_leaves'];
    const p = placePlan(items.map((item, i) => ({ pos: { x: 2 + 2 * i, y: F, z: 2 }, item })));
    const bot = new FakeBot(w, new FakeInventory({ dirt: 16, green_wool: 64, moss_block: 64, azalea_leaves: 64 }), { x: 0.5, y: F, z: 0.5 });
    // no multi-kind take: the refill of the coral alone, after the room is made
    const sup = new SlotSupply(bot, { dead_fire_coral_block: 10 });
    sup.slots = 8; // dirt and three kinds: 4 free, room 0
    const plain: RunnerSupply = { carried: (n) => sup.carried(n), ensure: (n, k) => sup.ensure(n, k), stow: (n, k) => sup.stow(n, k), room: () => sup.room(), stowMany: (k) => sup.stowMany(k), freeSlots: () => sup.freeSlots() };
    const r = new BuildRunner(p, { ...bot.deps(), supply: plain });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.placed).toBe(4);
    // before: every other kind (192 blocks) into the boxes; now the leaves, placed last, alone
    expect(sup.calls.slice(0, 2)).toEqual(['stowMany 64 azalea_leaves', 'ensure dead_fire_coral_block 1']);
  });
});

describe('the job: an [again] that places something tries its own skips again (Track B11)', () => {
  it('a floor cell refused six times: placed in the second [again], the cell on it in the same one, no sweep', async () => {
    const w = new FlatWorld();
    const a = { x: 3, y: F, z: 3 };
    const b = { x: 3, y: F + 1, z: 3 };
    const c = { x: 6, y: F, z: 6 };
    const d = { x: 6, y: F + 1, z: 6 };
    const s: BuildSpec = { kind: 'file', label: 'two posts', places: [a, b, c, d].map((pos) => ({ pos, name: 'stone' })) };
    const bot = new FakeBot(w, new FakeInventory({ stone: 16, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    // a is refused three times (its first run), c six times (its first run and the first [again])
    const refuse = new Map([[key(a), 3], [key(c), 6]]);
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(w, sp, o)),
      runner: (plan, hooks) => {
        const base = bot.deps();
        return new BuildRunner(plan, {
          ...base,
          ...hooks,
          place: (p, o) => {
            const n = refuse.get(key(p)) ?? 0;
            if (n > 0) {
              refuse.set(key(p), n - 1);
              return Promise.resolve({ ok: false, reason: 'rejected' });
            }
            return base.place(p, o);
          },
        });
      },
      options: { scaffold: true, maxColumn: 6 },
    };
    const job = new BuildJob(s, START, deps, { max: 64 });
    expect(await job.run()).toEqual({ state: 'done' });
    for (const p of [a, b, c, d]) expect(w.name(p)).toBe('stone');
    expect(job.sections.filter((x) => x.again).map((x) => x.depth ?? 0)).toEqual([0, 1]);
    expect(job.sections.some((x) => x.sweep)).toBe(false);
  });
});

describe('the job: the cells a sweep’s plan gave up on are planned again while a round places something (Track B11)', () => {
  it('two cells the plans skip: the sweep places one, an [again] after it the other; the runners get the build’s items', async () => {
    const w = new FlatWorld();
    const cells = [{ x: 3, y: F, z: 3 }, { x: 6, y: F, z: 6 }, { x: 9, y: F, z: 9 }];
    const s: BuildSpec = { kind: 'file', label: 'three', places: cells.map((pos, i) => ({ pos, name: ['stone', 'oak_planks', 'moss_block'][i]! })) };
    const bot = new FakeBot(w, new FakeInventory({ stone: 4, oak_planks: 4, moss_block: 4, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    // the plans give up on cells as a planner does (no support yet): the first on the second and third cell, the sweep's
    // on the third
    const giveUp = (p: Plan, drop: readonly Cell[]): Plan => {
      const keys = new Set(drop.map(key));
      const steps = p.steps.filter((st) => !('pos' in st && keys.has(key(st.pos))));
      const out = p.steps.length - steps.length;
      return { ...p, steps, work: p.work - out, skipped: [...p.skipped, ...drop.filter((c) => p.steps.some((st) => 'pos' in st && key(st.pos) === key(c))).map((pos) => ({ pos, reason: 'no support' }))] };
    };
    const labels: string[] = [];
    const items: string[][] = [];
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => {
        labels.push(sp.label);
        const p = planBuild(w, sp, o);
        if (labels.length === 1) return Promise.resolve(giveUp(p, [cells[1]!, cells[2]!]));
        if (sp.label.endsWith('[sweep]')) return Promise.resolve(giveUp(p, [cells[2]!]));
        return Promise.resolve(p);
      },
      runner: (plan, hooks) => {
        items.push([...(hooks.buildItems?.() ?? [])]);
        return new BuildRunner(plan, { ...bot.deps(), ...hooks });
      },
      options: { scaffold: true, maxColumn: 6 },
    };
    const job = new BuildJob(s, START, deps, { max: 64 });
    expect(await job.run()).toEqual({ state: 'done' });
    // before: the third cell stayed skipped (a sweep's own plan skips were never planned again)
    for (const [i, c] of cells.entries()) expect(w.name(c)).toBe(['stone', 'oak_planks', 'moss_block'][i]);
    expect(labels).toEqual(['three [1]', 'three [sweep]', 'three [again]']);
    // a retried section is planned over the whole build's area (its side faces are outside the build: the planner takes
    // the stands on them as reachable), not one cut close round its own cells
    for (const sec of job.sections.filter((x) => x.sweep === true || x.again === true)) expect({ min: sec.area.min.x, max: sec.area.max.x }).toEqual({ min: 3 - 6, max: 9 + 6 });
    expect(job.stats.skipped).toEqual([]);
    expect(job.stats.placed).toBe(3);
    expect(items[0]!.sort()).toEqual(['moss_block', 'oak_planks', 'stone']);
  });
});

describe('the round: a block no box takes comes when its cell is next (Track B11)', () => {
  it('shulker boxes the section places near its end are not in its first round, nor asked at its start; out of them, the round brings them', async () => {
    // a floor of stone, then two red boxes on it
    const places: { pos: Cell; name: string }[] = [];
    for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) places.push({ pos: { x: x + 2, y: F, z: z + 2 }, name: 'stone' });
    places.push({ pos: { x: 3, y: F + 1, z: 3 }, name: 'red_shulker_box' }, { pos: { x: 5, y: F + 1, z: 5 }, name: 'red_shulker_box' });
    const s: BuildSpec = { kind: 'file', label: 'boxes on a floor', places };
    const bot = new FakeBot(new FlatWorld(), new FakeInventory({ dirt: 16, stone: 36 }), { x: 0.5, y: F, z: 0.5 });
    const deps: JobDeps = {
      world: bot.world,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => Promise.resolve(planBuild(bot.world, sp, o)),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6, safeEdge: 3 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
    };
    const job = new BuildJob(s, START, deps, { max: 64 });
    // nothing short at the start but the boxes: no round is asked for them there (before: `restock` for red_shulker_box)
    const end = await job.run();
    expect(end).toEqual({ state: 'restock', items: ['red_shulker_box'] });
    expect(job.stats.placed).toBeGreaterThan(0);
    // the runner is out of one at its cell: now the round brings them, both (one trip)
    expect(job.roundNeed(40, () => 1).materials).toMatchObject({ red_shulker_box: 2 });
    bot.inv.add('red_shulker_box', 2);
    job.roundDone();
    expect(await job.run()).toEqual({ state: 'done' });
    // while other cells come first, a round leaves them out
    const bot2 = new FakeBot(new FlatWorld(), new FakeInventory({ dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const job2 = new BuildJob(s, START, { ...deps, world: bot2.world, position: () => bot2.feet, plan: (sp, o) => Promise.resolve(planBuild(bot2.world, sp, o)), runner: (plan, hooks) => new BuildRunner(plan, { ...bot2.deps(), ...hooks }), have: (it) => bot2.inv.count(it) }, { max: 64 });
    expect(await job2.run()).toEqual({ state: 'restock', items: ['stone'] });
    expect(job2.roundNeed(40, () => 64).materials).toEqual({ stone: 36 });
  });
});

describe('a dig-out picks up every block it dug (Track B11)', () => {
  it('the pickup reaches the farthest block dug, 4 to 16', () => {
    const f = { x: 0, y: F, z: 0 };
    // the house: shut in 5 from the two smooth_quartz dug, a pickup of 4 left them lying (2 of the 6 short)
    expect(outRadius(f, [{ x: -5, y: F + 1, z: 1 }, { x: -5, y: F, z: 1 }])).toBeGreaterThanOrEqual(7);
    expect(outRadius(f, [{ x: 1, y: F, z: 0 }])).toBe(4);
    expect(outRadius(f, [{ x: 40, y: F, z: 0 }])).toBe(16);
    expect(outRadius(undefined, [{ x: 9, y: F, z: 0 }])).toBe(4);
  });
});

describe('the round: no stow with nothing left that needs the room (Track B11)', () => {
  const st = (name: string, count = 64): ItemStack => ({ name, count, networkId: 0, metadata: 0 });
  const item = (i: string, need: number, o: Partial<Bill['items'][number]> = {}): Bill['items'][number] => ({ item: i, need, loose: 0, boxed: 0, home: 0, make: 0, short: 0, ...o });
  const bill = (o: Partial<Bill> = {}): Bill => ({ items: [], bring: [], unbox: [], crafts: [], smelts: [], furnace: false, fuel: [], get: [], cannot: [], ok: true, ...o });
  const now = (slots: ItemStack[], o: Partial<FetchNow> = {}): FetchNow => ({ slots, boxed: new Map([['smooth_stone_slab', 23]]), boxRoom: 20, never: THROWAWAY_BLOCKS, round: true, ...o });

  it('everything had (the boxes hold the block the build is out of): done, the loose items stay; with a bring left: the stow first', () => {
    const slots = [...Array.from({ length: 30 }, (_, i) => st(i % 2 ? 'smooth_quartz' : 'green_wool'))];
    const items = [item('smooth_stone_slab', 23, { boxed: 23 }), item('smooth_quartz', 960, { loose: 960 }), item('green_wool', 960, { loose: 960 })];
    // before: `stow into my boxes: smooth_quartz, green_wool`, taken out again by the build's next load
    expect(nextFetchStep(bill({ items }), now(slots))).toEqual({ kind: 'done' });
    const more = bill({ items: [...items, item('moss_block', 64, { home: 64 })], bring: [{ item: 'moss_block', n: 64 }], ok: false });
    expect(nextFetchStep(more, now(slots)).kind).toBe('stow');
  });
});

describe('a get must bring the item itself: ores and other blocks whose drop is something else (Track B11)', () => {
  it('getHow: an ore, stone and deepslate are not got without Silk Touch; their drops, ingots and plain blocks are', () => {
    for (const k of ['copper_ore', 'deepslate_copper_ore', 'coal_ore', 'iron_ore', 'diamond_ore', 'stone', 'deepslate']) expect(getHow(k), k).toBeUndefined();
    for (const k of ['raw_copper', 'coal', 'diamond', 'cobblestone', 'cobbled_deepslate', 'dirt', 'sand', 'iron_ingot', 'copper_ingot', 'oak_log']) expect(getHow(k), k).toBeDefined();
    expect(getHow('clay_ball')).toEqual({ item: 'clay', per: 4 });
    // with a Silk Touch tool carried the block itself drops
    expect(getHow('copper_ore', { silk: true })).toEqual({ item: 'copper_ore', per: 1 });
  });

  it('carriesSilkTouch: a digging tool with the enchantment, not a sword, not a plain pickaxe', () => {
    const st = (name: string, id?: number): ItemStack => ({ name, count: 1, networkId: 0, metadata: 0, ...(id !== undefined ? { enchants: [{ id, lvl: 1 }] } : {}) });
    expect(carriesSilkTouch([st('netherite_pickaxe'), null, st('diamond_sword', ENCH_SILK_TOUCH)])).toBe(false);
    expect(carriesSilkTouch([st('netherite_pickaxe', 15)])).toBe(false);
    expect(carriesSilkTouch([undefined, st('diamond_pickaxe', ENCH_SILK_TOUCH)])).toBe(true);
  });

  it('the bill: copper ore the build places is `cannot get` up front with its reason; with Silk Touch it is a get', () => {
    const recipes = { byOutput: () => [] };
    const none = billOf({ need: new Map([['copper_ore', 2]]), loose: new Map(), recipes });
    expect(none.get).toEqual([]);
    expect(none.cannot).toEqual([{ item: 'copper_ore', n: 2, why: '!get brings raw_copper: the block itself needs a Silk Touch tool' }]);
    expect(nextFetchStep(none, { slots: [] }).kind).toBe('stuck');
    const silk = billOf({ need: new Map([['copper_ore', 2]]), loose: new Map(), recipes, silk: true });
    expect(silk.cannot).toEqual([]);
    expect(silk.get).toEqual([{ item: 'copper_ore', n: 2, command: 'copper_ore', count: 2 }]);
    // what the boxes or the home chests hold is brought as ever
    const home = billOf({ need: new Map([['copper_ore', 2]]), loose: new Map(), home: new Map([['copper_ore', 9]]), recipes });
    expect(home.cannot).toEqual([]);
    expect(home.bring).toEqual([{ item: 'copper_ore', n: 2 }]);
  });

  it('stepTarget: what each fetch command must bring more of', () => {
    const b: Bill = { items: [], bring: [], unbox: [], crafts: [], smelts: [{ input: 'sand', output: 'glass', n: 3, depth: 0 }], furnace: false, fuel: [], get: [{ item: 'clay_ball', n: 8, command: 'clay', count: 2 }], cannot: [], ok: false };
    expect(stepTarget(b, 'get clay 2')).toBe('clay_ball');
    expect(stepTarget(b, 'get copper_ore 2')).toBe('copper_ore');
    expect(stepTarget(b, 'bring moss_block 64 home')).toBe('moss_block');
    expect(stepTarget(b, 'craft oak_planks 8')).toBe('oak_planks');
    expect(stepTarget(b, 'smelt sand 3')).toBe('glass');
    expect(stepTarget(b, 'furnace')).toBeUndefined();
  });
});

describe('the inventory as the boxes’ cache: one load rule (Track B11)', () => {
  /** A row of cells two apart on the ground, one a kind in `kinds`' order. */
  const row = (kinds: readonly string[]): Plan => placePlan(kinds.map((item, i) => ({ pos: { x: 2 + 2 * i, y: F, z: 2 }, item })));
  const run = async (plan: Plan, loose: Record<string, number>, boxed: Record<string, number>, slots: number, extra: Partial<RunnerDeps> = {}) => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory(loose), { x: 0.5, y: F, z: 0.5 });
    const sup = new SlotSupply(bot, boxed);
    sup.slots = slots;
    const r = new BuildRunner(plan, { ...bot.deps(), supply: sup, ...extra });
    const end = await r.run();
    return { end, r, sup, bot, w };
  };

  it('a load takes what its stretch places, every kind of it in one go', async () => {
    // 70 green wool and 3 moss, all within the stretch
    const kinds = [...Array.from({ length: 5 }, () => 'green_wool'), 'moss_block', 'moss_block', 'moss_block', ...Array.from({ length: 65 }, () => 'green_wool')];
    const { end, r, sup } = await run(row(kinds), { dirt: 16 }, { green_wool: 500, moss_block: 500 }, 10);
    expect(end).toEqual({ state: 'done' });
    expect(r.stats.placed).toBe(73);
    expect(sup.calls).toEqual(['take 70 green_wool, 3 moss_block']);
    expect(r.stats.refills).toBe(1);
  });

  it('a kind placed a few times now and again much later comes as the stretch places it, not as a stack', async () => {
    // 3 coral, then 300 wool, then 96 coral: the stretch (2 slots: the coral and a stack of wool) places 3 coral
    const kinds = ['dead_fire_coral_block', 'dead_fire_coral_block', 'dead_fire_coral_block', ...Array.from({ length: 300 }, () => 'green_wool'), ...Array.from({ length: 96 }, () => 'dead_fire_coral_block')];
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const sup = new SlotSupply(bot, { dead_fire_coral_block: 99, green_wool: 300 });
    // 7 slots: dirt, 6 free, 2 for a load: the coral and a stack of wool
    sup.slots = 7;
    const r = new BuildRunner(row(kinds), { ...bot.deps(), supply: sup });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(r.stats.placed).toBe(399);
    // (whole stacks: `take 64 dead_fire_coral_block, ...`, and 61 of them put away again when the wool needed the slot)
    expect(sup.calls[0]).toBe('take 3 dead_fire_coral_block, 64 green_wool');
    expect(sup.calls.filter((c) => c.startsWith('stowMany') && c.includes('coral'))).toEqual([]);
  });

  it('more kinds than slots: the kinds placed last make room, a kind of the stretch is never put away, no load undoes the one before', async () => {
    // four kinds in turn for 40 cells, then two more kinds; the two late kinds are carried loose at the start
    const early = ['smooth_quartz', 'jungle_planks', 'moss_block', 'green_wool'];
    const kinds = [...Array.from({ length: 40 }, (_, i) => early[i % 4]!), ...Array.from({ length: 6 }, (_, i) => (i % 2 ? 'oak_planks' : 'stone_bricks'))];
    // 9 slots: dirt, bricks, planks: 6 free, 2 for a load (LOAD_MARGIN 4) and the 2 the late kinds hold
    const { end, r, sup } = await run(row(kinds), { dirt: 16, stone_bricks: 3, oak_planks: 3 }, Object.fromEntries(early.map((k) => [k, 64])), 9);
    expect(end).toEqual({ state: 'done' });
    expect(r.stats.placed).toBe(46);
    expect(r.stats.skipped).toEqual([]);
    // the late kinds go into a box first (the one placed last before the other), then the four early kinds come out,
    // each once; at the end the late kinds come back, once
    expect(sup.calls[0]).toBe('stowMany 3 oak_planks, 3 stone_bricks');
    expect(sup.calls[1]).toBe('take 10 smooth_quartz, 10 jungle_planks, 10 moss_block, 10 green_wool');
    const takes = sup.calls.filter((c) => c.startsWith('take '));
    const stows = sup.calls.filter((c) => c.startsWith('stowMany ') && c !== 'stowMany ');
    expect(takes).toHaveLength(2);
    expect(takes[1]).toBe('take 3 stone_bricks, 3 oak_planks');
    // nothing an early take brought was put away before it was placed
    expect(stows).toEqual(['stowMany 3 oak_planks, 3 stone_bricks']);
  });

  it('the items of the build’s other sections (RunnerDeps.buildItems) make room before any of this plan’s', async () => {
    const kinds = ['smooth_quartz', 'jungle_planks', 'moss_block', 'smooth_quartz', 'jungle_planks', 'moss_block'];
    // 8 slots: dirt, stone (a section before this one left it), moss: 5 free, 1 for a load
    const { end, sup } = await run(row(kinds), { dirt: 16, stone: 20, moss_block: 2 }, { smooth_quartz: 64, jungle_planks: 64 }, 8, { buildItems: () => ['stone', 'smooth_quartz', 'jungle_planks', 'moss_block'] });
    expect(end).toEqual({ state: 'done' });
    // the stone goes (no step places it), the moss the stretch places stays
    expect(sup.calls[0]).toBe('stowMany 20 stone');
    expect(sup.calls[1]).toBe('take 2 smooth_quartz, 2 jungle_planks');
  });

  it('the stretch: the steps in order as far as their kinds fit, the first step’s kind always, finished steps left out', () => {
    const w = new FlatWorld();
    const bot = new FakeBot(w, new FakeInventory({ dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(row(['a_block', 'b_block', 'a_block', 'c_block', 'b_block', 'd_block']), bot.deps());
    const stretch = (from: number, cap: number) => (r as unknown as { stretch(f: number, c: number): { need: Map<string, number>; rest: Map<string, number>; next: Map<string, number> } }).stretch(from, cap);
    expect([...stretch(0, 2).need]).toEqual([['a_block', 2], ['b_block', 1]]);
    expect([...stretch(0, 0).need]).toEqual([['a_block', 1]]);
    expect([...stretch(0, 3).need]).toEqual([['a_block', 2], ['b_block', 2], ['c_block', 1]]);
    expect([...stretch(0, 2).rest]).toEqual([['a_block', 2], ['b_block', 2], ['c_block', 1], ['d_block', 1]]);
    expect([...stretch(1, 9).next]).toEqual([['b_block', 1], ['a_block', 2], ['c_block', 3], ['d_block', 5]]);
  });
});

describe('the planner’s last tries for a cell out of reach (Track B11)', () => {
  it('a column’s base farther than 2 from the cell when nothing nearer is free: placed from its top', () => {
    const w = new FlatWorld();
    // a wall 7 high along z = 0, the cell on its top row; the ground within 2 of it on both sides is taken (rows of
    // fences: no stand, no free run), the ground 3 off is free
    for (let x = -4; x <= 4; x++) for (let y = F; y < F + 6; y++) w.set({ x, y, z: 0 }, 'stone_bricks');
    for (let x = -6; x <= 6; x++) for (const z of [-2, -1, 1, 2]) w.cells.set(key({ x, y: F, z }), { name: 'oak_fence', boxes: [[0.375, 0, 0.375, 0.625, 1.5, 0.625]] });
    const t = { x: 0, y: F + 6, z: 0 };
    const plan = planBuild(w, { kind: 'file', label: 'top', places: [{ pos: t, name: 'stone_bricks' }] }, { start: { x: 0, y: F, z: 8 }, scaffold: true, maxColumn: 8 });
    // before: `out of reach` (no base within 2)
    expect(plan.skipped).toEqual([]);
    const pillar = plan.steps.find((s) => s.op === 'pillar');
    expect(pillar?.op === 'pillar' && Math.max(Math.abs(pillar.base.x - t.x), Math.abs(pillar.base.z - t.z))).toBe(3);
    expect(plan.steps.some((s) => s.op === 'place' && key(s.pos) === key(t) && s.top !== undefined)).toBe(true);
  });

  it('a column never starts in a cell that holds a button, a torch or a plate (no collision box, but no block goes there)', () => {
    const w = new FlatWorld();
    // a post 8 high; the ground round it within 2 holds floor buttons but for one cell
    for (let y = F; y < F + 8; y++) w.set({ x: 0, y, z: 0 }, 'stone_bricks');
    for (let x = -4; x <= 4; x++) {
      for (let z = -4; z <= 4; z++) {
        if ((x === 0 && z === 0) || (x === 2 && z === 1)) continue;
        w.cells.set(key({ x, y: F, z }), { name: 'stone_button', boxes: [], states: { facing_direction: 1 } });
      }
    }
    const t = { x: 0, y: F + 8, z: 0 };
    const plan = planBuild(w, { kind: 'file', label: 'top', places: [{ pos: t, name: 'stone_bricks' }] }, { start: { x: 0, y: F, z: 8 }, scaffold: true, maxColumn: 10 });
    expect(plan.skipped).toEqual([]);
    const pillar = plan.steps.find((s) => s.op === 'pillar');
    // before: a base on a button (the nearest), and the runner's `pillar: occupied`
    expect(pillar?.op === 'pillar' && w.name(pillar.base)).toBe('air');
    expect(pillar?.op === 'pillar' && `${pillar.base.x},${pillar.base.z}`).toBe('2,1');
  });

  it('a stand in cells the build fills in a later layer: the step says `over`, and the runner stands there', async () => {
    const w = new FlatWorld();
    // a floor of 13 x 13 one over the ground, already there but for its middle cell; over it the build fills every
    // cell (furniture): no stand on the floor that is not a cell filled later, none on the ground in reach
    const places: { pos: Cell; name: string }[] = [];
    for (let x = 0; x <= 12; x++) {
      for (let z = 0; z <= 12; z++) {
        if (x !== 6 || z !== 6) w.set({ x, y: F, z }, 'stone');
        places.push({ pos: { x, y: F + 1, z }, name: 'oak_planks' });
      }
    }
    const t = { x: 6, y: F, z: 6 };
    places.unshift({ pos: t, name: 'stone' });
    const spec: BuildSpec = { kind: 'file', label: 'floor', places };
    const plan = planBuild(w, spec, { start: { x: -3, y: F, z: 6 }, scaffold: true, maxColumn: 6 });
    const step = plan.steps.find((s) => s.op === 'place' && key(s.pos) === key(t));
    // before: `out of reach`, and the cell stayed open under the furniture for good
    expect(plan.skipped.filter((s) => key(s.pos) === key(t))).toEqual([]);
    expect(step?.op === 'place' && step.over).toBe(true);
    expect(step?.op === 'place' && step.stand?.y).toBe(F + 1);
    // the runner places it from that stand (a cell of the layer over it, still air)
    const bot = new FakeBot(w, new FakeInventory({ stone: 4, oak_planks: 200, dirt: 32 }), { x: -3.5, y: F, z: 6.5 });
    const r = new BuildRunner(plan, bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    expect(w.name(t)).toBe('stone');
    expect(r.stats.skipped).toEqual([]);
  });
});

describe('the stand over the layer, for a block with states (Track B11)', () => {
  it('a double slab of a floor’s second layer under furniture: planned from a stand in the furniture’s cells, the step says `over`', () => {
    const w = new FlatWorld();
    const places: { pos: Cell; name: string }[] = [];
    for (let x = 0; x <= 12; x++) {
      for (let z = 0; z <= 12; z++) {
        if (x !== 6 || z !== 6) w.set({ x, y: F, z }, 'stone');
        places.push({ pos: { x, y: F + 1, z }, name: 'oak_planks' });
      }
    }
    const t = { x: 6, y: F, z: 6 };
    places.unshift({ pos: t, name: 'smooth_stone_double_slab' });
    const plan = planBuild(w, { kind: 'file', label: 'floor', places }, { start: { x: -3, y: F, z: 6 }, scaffold: true, maxColumn: 6 });
    // before: `double slab: no stand that gives its states`
    expect(plan.skipped.filter((k) => key(k.pos) === key(t))).toEqual([]);
    const step = plan.steps.find((st) => st.op === 'place' && key(st.pos) === key(t));
    expect(step?.op === 'place' && step.pl?.family).toBe('double slab');
    expect(step?.op === 'place' && step.over).toBe(true);
    expect(step?.op === 'place' && step.stand?.y).toBe(F + 1);
  });
});

describe('a block with states with no stand at its turn (Track B11)', () => {
  it('stairs in the middle of a raised floor, from any start: placed (after the rest of the layer, or from a stand over it), never skipped', () => {
    for (const start of [{ x: -3, y: F, z: 6 }, { x: 6, y: F, z: -3 }, { x: 15, y: F, z: 15 }, { x: 6, y: F, z: 16 }, { x: 16, y: F, z: 2 }]) {
      const w = new FlatWorld();
      const places: { pos: Cell; name: string; states?: Record<string, unknown> }[] = [];
      for (let x = 0; x <= 12; x++) {
        for (let z = 0; z <= 12; z++) {
          w.set({ x, y: F, z }, 'stone');
          const mid = x >= 5 && x <= 7 && z >= 5 && z <= 7;
          places.push(mid ? { pos: { x, y: F + 1, z }, name: 'oak_stairs', states: { weirdo_direction: (x + z) % 4, upside_down_bit: 0 } } : { pos: { x, y: F + 1, z }, name: 'oak_planks' });
        }
      }
      const plan = planBuild(w, { kind: 'file', label: 'floor', places }, { start, scaffold: true, maxColumn: 6 });
      expect(plan.skipped, `from ${start.x} ${start.z}`).toEqual([]);
      expect(plan.steps.filter((st) => st.op === 'place' && st.name === 'oak_stairs')).toHaveLength(9);
    }
  });
});

describe('blocks nothing holds are refused up front (Track B11, hang.ts)', () => {
  const at = (x: number, y: number, z: number, name: string, states?: Record<string, unknown>) => ({ pos: { x, y, z }, name, ...(states ? { states } : {}) });
  const why = (blocks: ReturnType<typeof at>[]) => unheld(blocks).map((u) => `${u.block.pos.x},${u.block.pos.y},${u.block.pos.z} ${u.block.name}: ${u.reason}`).sort();

  it('a holder the builder never clicks, a holder the file leaves out, two blocks that hold each other', () => {
    const blocks = [
      // a floor to stand the rest on, 5 x 1 x 5 (the file's box)
      ...Array.from({ length: 25 }, (_, i) => at(i % 5, 0, Math.floor(i / 5), 'stone')),
      at(0, 3, 4, 'stone'),
      // a sign on a cauldron, a carpet on a crafter, an end rod on a button
      at(1, 1, 1, 'cauldron'),
      at(2, 1, 1, 'oak_wall_sign', { facing_direction: 5 }),
      at(3, 1, 3, 'crafter'),
      at(3, 2, 3, 'gray_carpet'),
      at(0, 1, 3, 'cherry_button', { facing_direction: 1 }),
      at(0, 2, 3, 'end_rod', { facing_direction: 1 }),
      // two end rods end to end
      at(2, 2, 0, 'end_rod', { facing_direction: 3 }),
      at(2, 2, 1, 'end_rod', { facing_direction: 2 }),
      // a button on nothing, inside the file's box
      at(4, 2, 2, 'stone_button', { facing_direction: 2 }),
      // held: a sign on stone, a carpet on stone, a button on the floor, an end rod on a pane, a torch on the floor
      at(4, 1, 0, 'stone'),
      at(3, 1, 0, 'oak_wall_sign', { facing_direction: 4 }),
      at(4, 2, 0, 'gray_carpet'),
      at(0, 1, 0, 'stone_button', { facing_direction: 1 }),
      at(1, 1, 4, 'glass_pane'),
      at(1, 2, 4, 'end_rod', { facing_direction: 1 }),
      at(4, 1, 4, 'torch', { torch_facing_direction: 'top' }),
    ];
    // Track B14 (decision 0140): the sign on the cauldron, the carpet on the crafter and the rod on the button are
    // clicked with the sneak key, and the two rods need no holder: only the button on nothing is left
    expect(why(blocks)).toEqual(['4,2,2 stone_button: it hangs on nothing in the file']);
    // two blocks that do fall without their holder and hold each other are still refused
    expect(why([at(0, 0, 0, 'stone'), at(2, 2, 0, 'lever', { lever_direction: 'north' }), at(2, 2, 1, 'lever', { lever_direction: 'south' }), at(4, 3, 4, 'stone')])).toEqual([
      '2,2,0 lever: it hangs on lever, which hangs on it',
      '2,2,1 lever: it hangs on lever, which hangs on it',
    ]);
  });

  it('what hangs on a refused block is refused too; a holder outside the file’s box is the world’s; a block that only needs a face is left to a scaffold', () => {
    // a torch on the floor under the file (outside its box): the planner looks at the world
    expect(why([at(0, 0, 0, 'torch', { torch_facing_direction: 'top' }), at(1, 0, 0, 'stone')])).toEqual([]);
    // a lantern on a sign on a wall: a sign has no face to click, so the lantern on it is refused; a lantern on a sign
    // that hangs on nothing is refused with it
    const chain = [at(0, 0, 0, 'cauldron'), at(1, 0, 0, 'oak_wall_sign', { facing_direction: 5 }), at(1, 1, 0, 'lantern', { hanging: 0 }), at(2, 2, 0, 'stone')];
    expect(why(chain)).toEqual(['1,1,0 lantern: on oak_wall_sign, which the builder never clicks']);
    const loose = [at(0, 0, 0, 'stone'), at(1, 1, 0, 'stone_button', { facing_direction: 5 }), at(2, 1, 0, 'stone_button', { facing_direction: 5 }), at(3, 2, 0, 'stone')];
    expect(why(loose)).toEqual(['1,1,0 stone_button: it hangs on nothing in the file', '2,1,0 stone_button: it hangs on stone_button, which is refused']);
    // a carpet over air inside the box: no realSupport, the planner scaffolds
    expect(why([at(0, 0, 0, 'stone'), at(2, 1, 0, 'gray_carpet'), at(2, 2, 0, 'stone')])).toEqual([]);
    // Track B14: a block whose click opens or uses it is clicked with the sneak key; a tripwire hook, string, a button
    // and a lever take a click without a box (measured)
    expect(neverClicked('minecraft:chest')).toBe(false);
    for (const n of ['tripwire_hook', 'trip_wire', 'lever', 'stone_button']) expect(neverClicked(n), n).toBe(false);
    // every name the list calls boxless has no collision box in the block registry, and the usual thin holders have one
    for (const n of ['torch', 'redstone_torch', 'redstone_wire', 'rail', 'golden_rail', 'stone_pressure_plate', 'wall_sign', 'spruce_standing_sign', 'standing_banner', 'oak_sapling', 'vine', 'ladder', 'short_grass', 'poppy']) expect(neverClicked(n), n).toBe(true);
    for (const n of ['oak_hanging_sign', 'end_rod', 'glass_pane', 'iron_bars', 'lantern', 'oak_fence', 'cobblestone_wall', 'white_carpet', 'candle']) expect(neverClicked(n), n).toBe(false);
    expect(neverClicked('smooth_quartz')).toBe(false);
  });

  it('withoutUnheld: the blocks leave the spec and are listed with its refusals; a file build’s spec has them out', () => {
    // (Track B14: a sign on a cauldron is placed; one on a torch has no face to click)
    const blocks = [at(0, 0, 0, 'stone'), at(1, 0, 0, 'torch', { torch_facing_direction: 'west' }), at(2, 0, 0, 'oak_wall_sign', { facing_direction: 5 }), at(2, 1, 0, 'stone')];
    const spec = withoutUnheld({ kind: 'file', label: 'f', places: blocks });
    expect(spec.places.map((b) => b.name)).toEqual(['stone', 'torch', 'stone']);
    expect(spec.refused).toEqual([{ pos: { x: 2, y: 0, z: 0 }, name: 'oak_wall_sign', reason: 'on torch, which the builder never clicks' }]);
    // nothing unheld: the same spec
    const plain: BuildSpec = { kind: 'file', label: 'f', places: [at(0, 0, 0, 'stone')] };
    expect(withoutUnheld(plain)).toBe(plain);
    // the plan line says it with the builder's other refusals
    const w = new FlatWorld();
    const plan = planBuild(w, { ...spec, places: spec.places.map((b) => ({ ...b, pos: { ...b.pos, y: F } })) }, { start: START, scaffold: true });
    expect(plan.refused?.map((r) => `${r.name}: ${r.reason}`)).toEqual(['oak_wall_sign: on torch, which the builder never clicks']);
  });
});

describe('a Java button on a floor or under a ceiling (Track B11)', () => {
  it('`face` decides before `facing`, whatever order the file gives them in', () => {
    expect(mapJavaState('minecraft:stone_button[face=floor,facing=north,powered=false]')).toMatchObject({ ok: true, name: 'stone_button', states: { facing_direction: 1 } });
    expect(mapJavaState('minecraft:stone_button[facing=north,face=floor,powered=false]')).toMatchObject({ ok: true, states: { facing_direction: 1 } });
    expect(mapJavaState('minecraft:oak_button[face=ceiling,facing=east,powered=false]')).toMatchObject({ ok: true, name: 'wooden_button', states: { facing_direction: 0 } });
    // on a wall: its facing, as before
    expect(mapJavaState('minecraft:oak_button[face=wall,facing=east,powered=false]')).toMatchObject({ ok: true, states: { facing_direction: 5 } });
    expect(mapJavaState('minecraft:end_rod[facing=south]')).toMatchObject({ ok: true, states: { facing_direction: 3 } });
  });
});

describe('a body stands on a carpet (Track B11)', () => {
  const carpet = (w: FlatWorld, p: Cell, name = 'white_carpet', top = 0.0625) => w.cells.set(key(p), { name, boxes: [[0, 0, 0, 1, top, 1]] });

  it('canStand, feetFree: a carpet or a layer of snow in the feet cell on a full block; not a slab, a candle or a carpet in the head cell', () => {
    const w = new FlatWorld();
    const f = { x: 3, y: F, z: 3 };
    expect(canStand(w, f)).toBe(true);
    carpet(w, f);
    expect(canStand(w, f)).toBe(true);
    carpet(w, f, 'snow_layer', 0.125);
    expect(canStand(w, f)).toBe(true);
    carpet(w, f, 'oak_slab', 0.5);
    expect(canStand(w, f)).toBe(false);
    w.cells.set(key(f), { name: 'candle', boxes: [[0.4375, 0, 0.4375, 0.5625, 0.375, 0.5625]] });
    expect(canStand(w, f)).toBe(false);
    w.set(f, 'air');
    carpet(w, { x: 3, y: F + 1, z: 3 });
    expect(canStand(w, f)).toBe(false);
    expect(feetFree({ name: 'white_carpet', boxes: [[0, 0, 0, 1, 0.0625, 1]] })).toBe(true);
    expect(feetFree({ name: 'air', boxes: [] })).toBe(true);
    expect(feetFree({ name: 'stone', boxes: [[0, 0, 0, 1, 1, 1]] })).toBe(false);
    expect(feetFree(undefined)).toBe(false);
  });

  it('the way out of a carpeted room is a walk over the carpet: nothing to dig (strict or not)', () => {
    const w = new FlatWorld();
    for (let x = -8; x <= 8; x++) for (let z = -8; z <= 8; z++) if (x !== 0 || z !== 0) carpet(w, { x, y: F, z });
    const cost = () => 6;
    for (const strict of [false, true]) {
      const way = digWayOut(w, { x: 0, y: F, z: 0 }, { minX: -2, maxX: 2, minZ: -2, maxZ: 2 }, cost, { strict });
      // before: `digging 3 blocks to get out (light_gray_carpet, light_gray_carpet, white_carpet)`
      expect(way?.digs, `strict ${strict}`).toEqual([]);
    }
    expect(wayOut(w, { x: 0, y: F, z: 0 }, undefined, { minX: -2, maxX: 2, minZ: -2, maxZ: 2 })).toBe(true);
  });

  it('a room whose floor is all carpet: a block on its wall 3 up is placed from the carpet, no column (a column never starts on one)', async () => {
    const w = new FlatWorld();
    // a floor of planks one up, carpeted, 9 x 9, a wall along its north side
    for (let x = 0; x <= 8; x++) {
      for (let z = 0; z <= 8; z++) {
        w.set({ x, y: F, z }, 'oak_planks');
        if (z > 0) carpet(w, { x, y: F + 1, z });
      }
      for (let y = F + 1; y <= F + 4; y++) if (!(x === 4 && y === F + 4)) w.set({ x, y, z: 0 }, 'stone_bricks');
    }
    const t = { x: 4, y: F + 4, z: 0 };
    const plan = planBuild(w, { kind: 'file', label: 'wall', places: [{ pos: t, name: 'stone_bricks' }] }, { start: { x: 4, y: F, z: 12 }, scaffold: true, maxColumn: 6 });
    expect(plan.skipped).toEqual([]);
    expect(plan.steps.map((s) => s.op)).toEqual(['place']);
    const step = plan.steps[0]!;
    expect(step.op === 'place' && step.stand && w.name(step.stand)).toBe('white_carpet');
    const bot = new FakeBot(w, new FakeInventory({ stone_bricks: 2, dirt: 16 }), { x: 4.5, y: F, z: 12.5 });
    const r = new BuildRunner(plan, bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    expect(w.name(t)).toBe('stone_bricks');
    expect(bot.pillarJumps).toBe(0);
  });
});

describe('cut off from the plan’s stands: planned again from where the bot stands (Track B11)', () => {
  /** A platform 2 high (x 4..24, z -12..12): no walk climbs it from the ground. */
  const PX = [4, 24] as const;
  const PZ = [-12, 12] as const;
  const platformCells = (): Cell[] => {
    const out: Cell[] = [];
    for (let x = PX[0]; x <= PX[1]; x++) for (let z = PZ[0]; z <= PZ[1]; z++) for (let y = F; y < F + 2; y++) out.push({ x, y, z });
    return out;
  };
  const platform = (w: FlatWorld): void => {
    for (const c of platformCells()) w.set(c, 'stone_bricks');
  };
  const whole = { min: { x: PX[0], y: F, z: PZ[0] }, max: { x: PX[1], y: F + 4, z: PZ[1] } };
  /** Posts in the platform's middle (out of reach from the ground), each placed from the stand south of it. */
  const posts = (n: number, z = 0): { pos: Cell; item: string; stand: Cell }[] => Array.from({ length: n }, (_, i) => ({ pos: { x: 10 + i, y: F + 2, z }, item: 'stone', stand: { x: 10 + i, y: F + 2, z: z + 1 } }));
  /**
   * goto: no way up onto the platform from the ground while no scaffold block stands on the ground as a step (a Set
   * whose `has` looks at where the bot stands and at the world).
   */
  const fromTheGround = (bot: () => FakeBot): Set<string> => {
    const s = new Set<string>();
    const step = () => [...bot().world.cells].some(([k, b]) => Number(k.split(',')[1]) === F && (b.name === 'dirt' || b.name === 'cobblestone'));
    s.has = (k: string) => Number(k.split(',')[1]) - Math.floor(bot().feet.y) >= 2 && !step();
    return s;
  };

  it('on the ground beside a raised floor: proved twice with no walk, then the caller is asked and the run ends `again`', async () => {
    const w = new FlatWorld();
    platform(w);
    const p = placePlan(posts(6));
    const bot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const asked: Cell[] = [];
    const r = new BuildRunner(p, { ...bot.deps(), buildBox: () => whole, planAgain: (at) => (asked.push(at), true) });
    expect(await r.run()).toEqual({ state: 'again' });
    expect(asked).toEqual([{ x: 0, y: F, z: 0 }]);
    expect(bot.gotos).toBe(0); // before: a walk search of 28 s a cell, for every cell of the section
    expect(r.stats.proved).toBe(2);
    expect(r.stats.placed).toBe(0);
    expect(r.stats.skipped).toEqual([]);
  });

  it('the proof looks over the whole build (buildBox): with the plan’s own cells alone the floor below lies on its box’s faces and nothing is proved', async () => {
    const w = new FlatWorld();
    platform(w);
    // posts in the platform's middle: a box round them (3 more) ends over the platform
    const cells = posts(3);
    const bot: FakeBot = new FakeBot(w, new FakeInventory({ stone: 8, dirt: 16 }), { x: 0.5, y: F, z: 0.5 }, { unreachable: fromTheGround(() => bot) });
    const r = new BuildRunner(placePlan(cells), { ...bot.deps(), planAgain: () => true });
    // not proved, so walked: two walks that find no way, then the same question
    expect(await r.run()).toEqual({ state: 'again' });
    expect(r.stats.proved ?? 0).toBe(0);
    expect(bot.gotos).toBeGreaterThanOrEqual(2);
    expect(bot.gotos).toBeLessThanOrEqual(4); // (each failed walk once more after the shut-in check)
  });

  it('nobody plans again: after 4 walks with no way and 2 more to stands farther on, every cell that needs a walk waits at once', async () => {
    const w = new FlatWorld();
    platform(w);
    // a row of 6 posts in the north, 4 more far in the south (their stands 10 away from the first row's)
    const cells = [...posts(6, -5), ...posts(4, 5)];
    const bot: FakeBot = new FakeBot(w, new FakeInventory({ stone: 16, dirt: 16 }), { x: 0.5, y: F, z: 0.5 }, { unreachable: fromTheGround(() => bot) });
    const said: boolean[] = [];
    const r = new BuildRunner(placePlan(cells), { ...bot.deps(), planAgain: () => (said.push(false), false) });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(said).toEqual([false, false]); // asked at the second walk, and once more before every cell waits (Track B13)
    expect(r.stats.placed).toBe(0);
    expect(r.stats.skipped).toHaveLength(10);
    // 4 cells walked for, 2 probes; the other 6 cells cost no walk (before: a search each)
    const walked = bot.gotos;
    expect(walked).toBeLessThanOrEqual(2 * 4 + 2);
    expect(r.stats.skipped.filter((k) => k.reason.includes('cut off: no walk from 0 -60 0 gets to'))).toHaveLength(6);
  });

  it('a pocket, not the bot: a stand farther on is reached, the cells behind the pocket wait and the rest is placed', async () => {
    const w = new FlatWorld();
    // six posts whose stands no walk gets to (a pocket), then four far away on open ground
    const pocket = Array.from({ length: 6 }, (_, i) => ({ pos: { x: 5 + i, y: F, z: -4 }, item: 'stone', stand: { x: 5 + i, y: F, z: -3 } }));
    const open = Array.from({ length: 4 }, (_, i) => ({ pos: { x: 5 + i, y: F, z: 12 }, item: 'stone', stand: { x: 5 + i, y: F, z: 13 } }));
    const no = new Set<string>();
    for (let x = 0; x <= 14; x++) for (let z = -8; z <= 2; z++) no.add(key({ x, y: F, z }));
    no.delete(key({ x: 0, y: F, z: 0 }));
    const bot = new FakeBot(w, new FakeInventory({ stone: 16, dirt: 16 }), { x: 0.5, y: F, z: 0.5 }, { unreachable: no });
    const r = new BuildRunner(placePlan([...pocket, ...open]), bot.deps());
    expect(await r.run()).toEqual({ state: 'done' });
    for (const c of open) expect(w.name(c.pos)).toBe('stone');
    expect(r.stats.placed).toBe(4);
    expect(r.stats.skipped).toHaveLength(6);
    expect(r.stats.skipped.every((k) => k.reason.includes('walk: unreachable'))).toBe(true);
  });

  it('the job: a section planned from the raised floor, the bot then on the ground: planned again from there, built, counted once', async () => {
    const w = new FlatWorld();
    platform(w);
    const places = posts(6).map((c) => ({ pos: c.pos, name: 'stone' }));
    // (the platform is the build's too: there already)
    for (const pos of platformCells()) places.push({ pos, name: 'stone_bricks' });
    const s: BuildSpec = { kind: 'file', label: 'posts', places };
    const up = { x: 12.5, y: F + 2, z: 3.5 };
    const bot = new FakeBot(w, new FakeInventory({ stone: 16, dirt: 32, cobblestone: 32 }), up);
    const starts: number[] = [];
    const areas: { min: { x: number; z: number }; max: { x: number; z: number } }[] = [];
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => {
        const plan = planBuild(w, sp, o);
        if (plan.work === 0) return Promise.resolve(plan); // (the floor's section: there already)
        starts.push(o.start.y);
        areas.push({ min: { x: o.area!.min.x, z: o.area!.min.z }, max: { x: o.area!.max.x, z: o.area!.max.z } });
        // the plan holds from the floor; something takes the bot down to the ground beside the build (a fall, a trip)
        if (starts.length === 1) bot.feet = { x: 0.5, y: F, z: 0.5 };
        return Promise.resolve(plan);
      },
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
    };
    // (two sections: the floor, then the posts)
    const job = new BuildJob(s, { x: 12, y: F + 2, z: 3 }, deps, { max: 1050 });
    expect(await job.run()).toEqual({ state: 'done' });
    for (const c of posts(6)) expect(w.name(c.pos)).toBe('stone');
    expect(job.agains).toBe(1);
    expect(starts).toEqual([F + 2, F]); // the second plan starts on the ground
    // and it is planned over the whole build's area: with the section's own (the posts and 6 round them, its faces over
    // the floor) the planner took the floor's stands as reached from outside, and the cells went to an [again] section
    expect(areas[1]).toEqual({ min: { x: 4 - 6, z: -12 - 6 }, max: { x: 24 + 6, z: 12 + 6 } });
    expect(areas[0]).toEqual({ min: { x: 10 - 6, z: -6 }, max: { x: 15 + 6, z: 6 } });
    expect(job.sections.filter((x) => x.again === true || x.sweep === true)).toEqual([]);
    expect(job.stats.waited ?? 0).toBe(1); // (the first cell proved out of reach; the second ended the runner)
    expect(job.stats.placed).toBe(6);
    expect(job.total).toBe(6);
    expect(job.stats.skipped).toEqual([]);
    // the way up was a scaffold of the second plan, taken down again
    expect(job.stats.scaffoldsPlaced).toBeGreaterThan(0);
    expect(job.stats.scaffoldsRemoved).toBe(job.stats.scaffoldsPlaced);
  });

  it('the job: back from a fetch round with no walk to the stand it left: planned again at once, from the ground', async () => {
    const w = new FlatWorld();
    platform(w);
    const places = posts(6).map((c) => ({ pos: c.pos, name: 'stone' }));
    for (const pos of platformCells()) places.push({ pos, name: 'stone_bricks' });
    const s: BuildSpec = { kind: 'file', label: 'posts', places };
    const bot: FakeBot = new FakeBot(w, new FakeInventory({ dirt: 32, cobblestone: 32 }), { x: 12.5, y: F + 2, z: 3.5 }, { unreachable: fromTheGround(() => bot) });
    const starts: number[] = [];
    const lines: string[] = [];
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => (starts.push(o.start.y), Promise.resolve(planBuild(w, sp, o))),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
      log: { info: (m: string) => void lines.push(m), warn: () => {}, error: () => {}, debug: () => {} },
    };
    const job = new BuildJob(s, { x: 12, y: F + 2, z: 3 }, deps, { max: 4096 });
    // no stone: a round before the section starts
    expect(await job.run()).toEqual({ state: 'restock', items: ['stone'] });
    // the round: the stone is there, and the bot comes back to the ground beside the raised floor
    bot.inv.add('stone', 16);
    bot.feet = { x: 0.5, y: F, z: 0.5 };
    job.roundDone();
    expect(await job.run()).toEqual({ state: 'done' });
    expect(lines.filter((l) => l.includes('no walk back to 12 -58 3, where the bot stood before the round: planned again from here'))).toHaveLength(1);
    expect(job.agains).toBe(1);
    expect(starts).toEqual([F + 2, F]);
    for (const c of posts(6)) expect(w.name(c.pos)).toBe('stone');
    expect(job.stats.placed).toBe(6);
    expect(job.stats.skipped).toEqual([]);
  });

  it('the job: a round begun far from the build (the bot had just come): no walk back there, the plan stands', async () => {
    const w = new FlatWorld();
    platform(w);
    const places = posts(6).map((c) => ({ pos: c.pos, name: 'stone' }));
    for (const pos of platformCells()) places.push({ pos, name: 'stone_bricks' });
    const s: BuildSpec = { kind: 'file', label: 'posts', places };
    // 60 blocks from the build when the command comes
    const far = { x: -60.5, y: F, z: 0.5 };
    const bot = new FakeBot(w, new FakeInventory({ dirt: 32, cobblestone: 32 }), far);
    let plans = 0;
    const lines: string[] = [];
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => (plans++, Promise.resolve(planBuild(w, sp, o))),
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      have: (it) => bot.inv.count(it),
      canFetch: () => true,
      log: { info: (m: string) => void lines.push(m), warn: () => {}, error: () => {}, debug: () => {} },
    };
    const job = new BuildJob(s, { x: -61, y: F, z: 0 }, deps, { max: 4096 });
    expect(await job.run()).toEqual({ state: 'restock', items: ['stone'] });
    // the round brings the stone and ends beside the build
    bot.inv.add('stone', 16);
    bot.feet = { x: 0.5, y: F, z: 0.5 };
    job.roundDone();
    expect(await job.run()).toEqual({ state: 'done' });
    // before: `no walk back to -61 -60 0 ...: planned again from here` (the proof says nothing of a cell outside its box)
    expect(lines.filter((l) => l.includes('no walk back'))).toEqual([]);
    expect(job.agains).toBe(0);
    expect(plans).toBe(1);
    for (const c of posts(6)) expect(w.name(c.pos)).toBe('stone');
  });
});

describe('a scaffold block of an earlier plan in a target cell (Track B11)', () => {
  it('the planner: counted `occupied` and left for good without `ours`; with it the cell is skipped with its reason', () => {
    const w = new FlatWorld();
    const a = { x: 3, y: F, z: 3 };
    const b = { x: 4, y: F, z: 3 };
    w.set(a, 'dirt');
    const spec: BuildSpec = { kind: 'file', label: 'two', places: [a, b].map((pos) => ({ pos, name: 'stone' })) };
    const plain = planBuild(w, spec, { start: START, scaffold: true, maxColumn: 6 });
    expect([plain.occupied, plain.skipped]).toEqual([1, []]);
    const known = planBuild(w, spec, { start: START, scaffold: true, maxColumn: 6, ours: new Set([key(a)]) });
    expect([known.occupied, known.skipped]).toEqual([0, [{ pos: a, reason: OURS_IN_IT }]]);
    expect(known.work).toBe(1);
  });

  it('the job: after a plan made again, such a block still out at the end is dug before the sweep, which places its cell', async () => {
    const w = new FlatWorld();
    // a floor 2 up (the build's, there already), six posts on it; in the fourth post's cell a scaffold block of the
    // plan before (the progress has it out), which the sections dug `first` never get (the runner before had lost it)
    const floor: Cell[] = [];
    for (let x = 4; x <= 24; x++) for (let z = -12; z <= 12; z++) for (let y = F; y < F + 2; y++) floor.push({ x, y, z });
    for (const c of floor) w.set(c, 'stone_bricks');
    const posts = Array.from({ length: 6 }, (_, i) => ({ x: 10 + i, y: F + 2, z: 0 }));
    const s: BuildSpec = { kind: 'file', label: 'posts', places: [...posts.map((pos) => ({ pos, name: 'stone' })), ...floor.map((pos) => ({ pos, name: 'stone_bricks' }))] };
    const progress = new BuildProgress(undefined, { args: [], feet: START, label: s.label, kind: s.kind, box: { min: { x: 4, y: F, z: -12 }, max: { x: 24, y: F + 2, z: 12 } }, total: 6, fetch: false });
    w.set(posts[3]!, 'dirt');
    progress.scaffold(posts[3]!, true);
    const bot = new FakeBot(w, new FakeInventory({ stone: 16, dirt: 32, cobblestone: 32 }), { x: 12.5, y: F + 2, z: 3.5 });
    let plans = 0;
    const lines: string[] = [];
    const deps: JobDeps = {
      world: w,
      position: () => bot.feet,
      plan: (sp: BuildSpec, o: PlanOptions) => {
        const plan = planBuild(w, sp, o);
        // the first plan holds from the floor; the bot is then on the ground beside the build
        if (++plans === 1) bot.feet = { x: 0.5, y: F, z: 0.5 };
        return Promise.resolve(plan);
      },
      runner: (plan, hooks) => new BuildRunner(plan, { ...bot.deps(), ...hooks }),
      options: { scaffold: true, maxColumn: 6 },
      progress,
      log: { info: (m: string) => void lines.push(m), warn: () => {}, error: () => {}, debug: () => {} },
    };
    const job = new BuildJob(s, { x: 12, y: F + 2, z: 3 }, deps, { max: 4096 });
    expect(await job.run()).toEqual({ state: 'done' });
    expect(job.agains).toBe(1);
    expect(lines.filter((l) => l.includes('scaffold block of a plan made again still out: dug before the last tries'))).toHaveLength(1);
    for (const c of posts) expect(w.name(c), key(c)).toBe('stone');
    expect(job.stats.skipped).toEqual([]);
    expect(progress.scaffoldCells()).toEqual([]);
  });
});

describe('a shelf takes the stack in the hand: clicked with the sneak key only (Track B11, Track B14)', () => {
  it('a shelf is a block a plain click uses (place.ts isInteractive) and the sneak key places against (sneakClickable)', () => {
    // Track B11 measured a plain click: the 14 blocks of the stack went into the shelf. Track B14 measured the sneak key
    // on every face of a shelf, a chiseled bookshelf and a decorated pot: the block was placed and nothing was taken.
    for (const n of ['pale_oak_shelf', 'jungle_shelf', 'dark_oak_shelf', 'oak_shelf', 'chiseled_bookshelf']) {
      expect(isInteractive(n), n).toBe(true);
      expect(sneakClickable({ name: n, boxes: [[0, 0, 0, 1, 1, 1]] }), n).toBe(true);
      expect(neverClicked(n), n).toBe(false);
    }
    expect(isInteractive('bookshelf')).toBe(false);
  });

  it('with the shelf alone to click, the runner asks for the sneak key; no scaffold block is needed', async () => {
    const w = new FlatWorld();
    const shelf = { x: 4, y: F, z: 0 };
    w.set(shelf, 'pale_oak_shelf');
    const beside = { x: 5, y: F, z: 0 };
    // over the shelf: nothing else to click
    const over = { x: 4, y: F + 1, z: 0 };
    const plan = planBuild(w, { kind: 'file', label: 'by a shelf', places: [beside, over].map((pos) => ({ pos, name: 'smooth_quartz' })) }, { start: START, scaffold: true, maxColumn: 6 });
    expect(plan.skipped).toEqual([]);
    expect(plan.scaffolds).toBe(0);
    const bot = new FakeBot(w, new FakeInventory({ smooth_quartz: 14, dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    expect(supportsOf(w, over).map((c) => w.name(c))).toEqual(['pale_oak_shelf']);
    const deps = bot.deps();
    const sneaks: boolean[] = [];
    const r = new BuildRunner(plan, {
      ...deps,
      place: (p, o) => {
        sneaks.push(o.sneak === true);
        return deps.place(p, o);
      },
    });
    expect(await r.run()).toEqual({ state: 'done' });
    expect(w.name(beside)).toBe('smooth_quartz');
    expect(w.name(over)).toBe('smooth_quartz');
    expect(bot.inv.count('smooth_quartz')).toBe(12);
    // every placement of the build may sneak (the PlaceSkill takes a face that needs no key first)
    expect(sneaks.length).toBeGreaterThan(0);
    expect(sneaks.every(Boolean)).toBe(true);
  });
});

describe('a dig-out of a bot that is not shut in never takes a block the build cannot place again (Track B11)', () => {
  it('after two failed walks (strict) a build block that drops nothing has no cost: not dug; shut in, it is the last resort', () => {
    const w = new FlatWorld();
    const hedge = { x: 3, y: F, z: 0 };
    const wall = { x: 3, y: F, z: 1 };
    const pane = { x: 3, y: F, z: 2 };
    const tree = { x: 9, y: F, z: 9 };
    w.set(hedge, 'azalea_leaves');
    w.set(wall, 'smooth_quartz');
    w.set(pane, 'glass_pane');
    w.set(tree, 'oak_leaves');
    const p = placePlan([hedge, wall, pane].map((pos) => ({ pos, item: w.name(pos) })));
    const bot = new FakeBot(w, new FakeInventory({ dirt: 16 }), { x: 0.5, y: F, z: 0.5 });
    const r = new BuildRunner(p, bot.deps()) as unknown as { digCost(c: Cell, b: unknown, strict?: boolean): number | undefined };
    const cost = (c: Cell, strict: boolean) => r.digCost(c, w.blockAt(c), strict);
    // shut in: the hedge and the pane are the last resort (30), the wall is placed again (6)
    expect([cost(hedge, false), cost(wall, false), cost(pane, false)]).toEqual([DIG_COST.lost, DIG_COST.build, DIG_COST.lost]);
    // not shut in (two walks failed: on a house the bot was stuck beside furniture, the way out went through a hedge of
    // the build, and `cannot get 1 azalea_leaves` stopped the build)
    expect([cost(hedge, true), cost(wall, true), cost(pane, true)]).toEqual([undefined, DIG_COST.build, undefined]);
    // a block of the world that drops nothing is the world's either way
    expect([cost(tree, false), cost(tree, true)]).toEqual([DIG_COST.world, DIG_COST.world]);
  });
});
