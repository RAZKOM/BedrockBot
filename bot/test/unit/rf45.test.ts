// Track RF45 (Realm check 42): the farm never tills the owner's dirt; the farm's loose ends; `!get` and `!stock` words;
// the idle chores.
//   1. RF44's dirt-cell rule (dirt with farmland on all four sides) tilled 8 of the owner's dirt cells on the terraced
//      field, dirt for months (the terraces' steps). A dirt cell is now tilled only when the farmland record
//      (world/cache/farmland.ts) saw farmland there: a cell trampled or broken between runs is mended and named, a cell
//      never seen as farmland is never tilled. The record is kept in the world cache's directory (`farm.json`).
//   2. a trample on the walk off to an unload trip was lined but not counted; the ended run's listener promised `I till
//      and plant it again` with no job running; a chest with no way to it was tried and dropped by every run and named in
//      the end detail; `moving on to another field` said twice for the same field.
//   3. `!get bowl 1` started with `first !gather 1` and took planks from home; `!stock torch` said `(all in boxes)` after
//      the last chest as if all were boxed.
//   4. the tidy left the bot standing 18 off home; the kit's hotbar swap went out under another job's chest window
//      (refused 49).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { slotsWith, ObtainController } from '../../src/chat/commands-kit.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../src/skills/craft/recipes.ts';
import { cropForSeed } from '../../src/skills/farm/crops.ts';
import { FarmTask, type FarmDeps, type FarmPlan, type FarmPlanOptions } from '../../src/skills/farm/farmer.ts';
import { TrampleWatch, type TrampleOutcome } from '../../src/skills/farm/trample.ts';
import { stockLine } from '../../src/skills/home/memory.ts';
import { nextAction, type ObtainTarget } from '../../src/skills/items/obtain.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import { findPath, locateNode, NavGrid, TICKS } from '../../src/skills/nav/index.ts';
import { OTHERS_WINDOW_MS, othersWindow } from '../../src/skills/survival/index.ts';
import { CHORE_HOME_BACK, HomeChore, type HomeRunner } from '../../src/tasks/process/unload.ts';
import { ChestMemory } from '../../src/world/cache/chests.ts';
import { CHEST_REFUSED_MS, FARM_FILE, FARMLAND_KEEP_MS, FarmlandMemory } from '../../src/world/cache/farmland.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { farmSim } from './skills/farm-sim.ts';
import { flatGen, type GenWorld } from './skills/genworld.ts';

const SOIL = -61;

/** A field of ripe carrots `wide` x `rows` (farmland at SOIL), a chest north of it; `dirt`: cells of dirt in it. */
function field(wide: number, rows: number, dirt: [number, number][] = []): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: SOIL, z: 0 }, { x: wide - 1, y: SOIL, z: rows - 1 }, 'farmland', { moisturized_amount: 7 });
  for (let z = 0; z < rows; z++) for (let x = 0; x < wide; x++) w.put(x, SOIL + 1, z, 'carrots', { growth: 7 });
  for (const [x, z] of dirt) {
    w.put(x, SOIL, z, 'dirt');
    w.put(x, SOIL + 1, z, 'air');
  }
  w.put(2, SOIL + 1, -4, 'chest');
  return w;
}
const START = { x: 2.5, y: -60, z: -1.5 };
const CHEST = { x: 2, y: SOIL + 1, z: -4 };

/** One farm run on `w` with the record `known`: the task, its sim and how it ended. */
async function run(w: GenWorld, known: FarmlandMemory, wide: number, rows: number) {
  const s = farmSim(w, START, true, false, CHEST);
  s.deps.known = () => known;
  const f = new FarmTask(s.deps);
  const end = await f.start({ center: { x: wide / 2, y: -60, z: rows / 2 }, radius: 8, follow: true, route: true, maxRounds: 80, say: (m) => s.said.push(m) });
  return { s, f, end };
}

// ---- 1 ------------------------------------------------------------------------------------------------------------

describe('RF45 1: a dirt cell is tilled only when the farmland record saw farmland there', () => {
  it('the record: seen, get, within, forget; kept FARMLAND_KEEP_MS; a refused chest kept CHEST_REFUSED_MS; written to farm.json and read after a restart; per dimension', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf45-'));
    try {
      let now = 1_000_000;
      let dim = 0;
      const m = new FarmlandMemory({ dir, now: () => now, dimension: () => dim });
      m.seen({ x: 1, y: SOIL, z: 2 }, 'carrots');
      m.seen({ x: 2, y: SOIL, z: 2 });
      expect(m.get({ x: 1, y: SOIL, z: 2 })).toEqual({ x: 1, y: SOIL, z: 2, crop: 'carrots', at: now });
      expect(m.get({ x: 3, y: SOIL, z: 2 })).toBeUndefined();
      expect(m.within({ x: 0, y: SOIL - 1, z: 0 }, { x: 1, y: SOIL + 1, z: 3 }).map((c) => c.x)).toEqual([1]);
      m.refuseChest({ x: 8, y: -60, z: -9 }, 'no way to it');
      m.flushSync();
      expect(existsSync(join(dir, FARM_FILE))).toBe(true);
      // a restart: a new record over the same directory
      const r = new FarmlandMemory({ dir, now: () => now });
      expect(r.get({ x: 1, y: SOIL, z: 2 })?.crop).toBe('carrots');
      expect(r.get({ x: 2, y: SOIL, z: 2 })).toBeDefined();
      expect(r.chestRefused({ x: 8, y: -60, z: -9 })?.why).toBe('no way to it');
      now += CHEST_REFUSED_MS + 1;
      expect(r.chestRefused({ x: 8, y: -60, z: -9 })).toBeUndefined();
      r.forget({ x: 2, y: SOIL, z: 2 });
      expect(r.get({ x: 2, y: SOIL, z: 2 })).toBeUndefined();
      now += FARMLAND_KEEP_MS;
      expect(r.get({ x: 1, y: SOIL, z: 2 })).toBeUndefined();
      // another dimension: its own file
      dim = 1;
      m.seen({ x: 5, y: 30, z: 5 });
      expect(m.get({ x: 1, y: SOIL, z: 2 })).toBeUndefined();
      m.flushSync();
      expect(existsSync(join(dir, 'dim1', FARM_FILE))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Realm check 42: the owner's step cells (dirt, farmland on all four sides) stay dirt over two runs, nothing said (before: tilled and planted, `8 dirt cells inside the field tilled and planted`)", async () => {
    const steps: [number, number][] = [
      [2, 3],
      [4, 3],
      [6, 3],
    ];
    const w = field(9, 7, steps);
    const known = new FarmlandMemory();
    for (let i = 0; i < 2; i++) {
      const { s, f, end } = await run(w, known, 9, 7);
      console.log(`RF45 1 steps, run ${i + 1}: ${end}; ${f.endLine()}`);
      expect(end).toBe('done');
      for (const [x, z] of steps) expect(w.blockAt(x, SOIL, z)?.name, `${x} ${z}`).toBe('dirt');
      expect(f.stats.holes).toBe(0);
      expect(s.log.filter((l) => / is dirt inside the field| was farmland when I saw it last/.test(l))).toEqual([]);
      expect(f.endLine()).not.toMatch(/dirt cell|lost since/);
    }
    for (const [x, z] of steps) expect(known.get({ x, y: SOIL, z })).toBeUndefined();
  });

  it('a cell seen as farmland by an earlier run and dirt now (after a restart) is tilled, planted, counted and named; one the owner made stone is forgotten; the ended run\'s listener promises nothing (before: the edge cell never tilled, the listener said `I till and plant it again`)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf45-'));
    try {
      const w = field(7, 7);
      const first = new FarmlandMemory({ dir });
      const r1 = await run(w, first, 7, 7);
      expect(r1.end).toBe('done');
      expect(first.get({ x: 0, y: SOIL, z: 0 })).toBeDefined();
      // between runs: a corner cell (two sides farmland) and an inner one trampled, another made stone by the owner
      const lose = (x: number, z: number, to: string): void => {
        w.set(x, SOIL + 1, z, 'air');
        w.set(x, SOIL, z, to);
      };
      lose(0, 0, 'dirt');
      lose(3, 3, 'dirt');
      lose(5, 5, 'stone');
      const promised = r1.s.log.filter((l) => l.includes('turned to dirt'));
      console.log(`RF45 1 after the run: ${promised.join(' | ')}`);
      expect(promised.length).toBe(2);
      for (const l of promised) {
        expect(l).toMatch(/; no farm run now: the next one tills it$/);
        expect(l).not.toMatch(/I till and plant it again/);
      }
      first.flushSync();
      // a restart: the record read back from its file
      const second = new FarmlandMemory({ dir });
      const r2 = await run(w, second, 7, 7);
      const line = r2.f.endLine();
      console.log(`RF45 1 second run: ${r2.end}; ${line}; ${r2.s.log.filter((l) => l.includes('was farmland')).join(' | ')}`);
      expect(r2.end).toBe('done');
      for (const [x, z] of [
        [0, 0],
        [3, 3],
      ] as const) {
        expect(w.blockAt(x, SOIL, z)?.name, `${x} ${z}`).toBe('farmland');
        expect(w.blockAt(x, SOIL + 1, z)?.name, `${x} ${z}`).toBe('carrots');
        expect(r2.s.log.some((l) => l.startsWith(`farm: ${x} ${SOIL} ${z} was farmland when I saw it last (`) && l.endsWith(', dirt now: I till and plant it again'))).toBe(true);
      }
      expect(w.blockAt(5, SOIL, 5)?.name).toBe('stone');
      expect(second.get({ x: 5, y: SOIL, z: 5 })).toBeUndefined();
      expect(r2.f.stats.holes).toBe(2);
      expect(line).toMatch(/; 2 farmland lost since an earlier run tilled and planted again \((0 -61 0, 3 -61 3|3 -61 3, 0 -61 0)\)/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('with no hoe a lost cell is named in the end line, not tilled', async () => {
    const w = field(7, 7);
    const known = new FarmlandMemory();
    await run(w, known, 7, 7);
    w.set(0, SOIL + 1, 0, 'air');
    w.set(0, SOIL, 0, 'dirt');
    const s = farmSim(w, START, false, false, CHEST);
    s.deps.known = () => known;
    const f = new FarmTask(s.deps);
    await f.start({ center: { x: 3.5, y: -60, z: 3.5 }, radius: 8, follow: true, route: true, maxRounds: 80 });
    expect(w.blockAt(0, SOIL, 0)?.name).toBe('dirt');
    expect(s.log).toContain('farm: 0 -61 0 was farmland when I saw it last (0 min ago), dirt now: no hoe carried to till it');
    expect(f.endLine()).toMatch(/1 farmland lost since an earlier run left as dirt \(0 -61 0\)/);
  });
});

// ---- 2 ------------------------------------------------------------------------------------------------------------

describe("RF45 2: the farm's loose ends", () => {
  it('the watch says each trample it dealt with (onMended): tilled and planted under a walk', async () => {
    const w = flatGen();
    w.fill({ x: 0, y: SOIL, z: 0 }, { x: 3, y: SOIL, z: 0 }, 'farmland', { moisturized_amount: 7 });
    w.put(1, SOIL + 1, 0, 'carrots', { growth: 3 });
    let tick = 0;
    const watch = new TrampleWatch({
      world: { blockAt: (p) => w.blockAt(p.x, p.y, p.z), onBlockUpdate: (fn) => w.onBlockUpdate(fn), inventory: { count: (n) => (n === 'iron_hoe' || n === 'carrot' ? 4 : 0) } },
      body: () => ({ pos: { x: 1.5, y: SOIL + 1, z: 0.5 }, onGround: true }),
      walking: () => true,
      tick: () => tick,
      waitTicks: () => Promise.resolve(),
      till: (p) => {
        w.set(p.x, p.y, p.z, 'farmland', { moisturized_amount: 7 });
        return Promise.resolve({ ok: true });
      },
      plant: (p) => {
        w.set(p.x, p.y, p.z, 'carrots', { growth: 0 });
        return Promise.resolve({ ok: true });
      },
    });
    const got: { soil: Vec3; outcome: TrampleOutcome }[] = [];
    watch.onMended((e) => got.push({ soil: e.soil, outcome: e.outcome }));
    tick = 5;
    w.set(1, SOIL + 1, 0, 'air');
    w.set(1, SOIL, 0, 'dirt');
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(got).toEqual([{ soil: { x: 1, y: SOIL, z: 0 }, outcome: 'planted' }]);
  });

  it('a trample of a walk during the run (the walk off to an unload trip) that the watch mended is counted in the end line (before: lined, not counted)', async () => {
    const w = field(8, 6);
    const s = farmSim(w, START, true, false, CHEST);
    let mended: ((e: { soil: Vec3; outcome: TrampleOutcome; tick: number }) => void) | undefined;
    const watch = s.watch;
    s.deps.landing = {
      expect: (soil, seed) => watch.expect(soil, seed),
      settle: (soil, since, ticks) => watch.settle(soil, since, ticks),
      onOther: (fn) => watch.onOther(fn),
      onMended: (fn) => {
        mended = fn;
        return () => undefined;
      },
    };
    const goto = s.deps.skills.goto.bind(s.deps.skills);
    let gotos = 0;
    s.deps.skills.goto = (goal, o) => {
      if (++gotos === 1) mended?.({ soil: { x: 4, y: SOIL, z: 4 }, outcome: 'planted', tick: 1 }); // (the cell stays farmland: mended)
      return goto(goal, o);
    };
    const f = new FarmTask(s.deps);
    expect(await f.start({ center: { x: 4, y: -60, z: 3 }, radius: 8, follow: true, route: true, maxRounds: 80 })).toBe('done');
    expect(f.endLine()).toMatch(/none empty \(1 trampled during the run, tilled and planted again\)/);
    // a mend after the run is no part of it
    mended?.({ soil: { x: 5, y: SOIL, z: 4 }, outcome: 'planted', tick: 2 });
    expect(f.stats.tilled).toBe(1);
  });

  it('a chest a run found no way to is kept out of the next runs (after a restart too) and out of the end detail (before: tried and dropped every run, `goto chest: ...` in the end detail)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf45-'));
    try {
      const r1 = chestSim(chestField(), { x: 8.5, y: -60, z: 9.5 });
      const known1 = new FarmlandMemory({ dir });
      r1.deps.known = () => known1;
      const f1 = new FarmTask(r1.deps);
      expect(await f1.start({ center: { x: 8, y: -60, z: 4 }, radius: 8, follow: true, route: true, say: () => undefined })).toBe('done');
      // (Track RF55: with another chest a short walk off, the walled-in one is passed over by the weighing and never walked
      // to; walkToChest's refusal, kept for the next runs, comes only when it is the one chosen)
      expect(r1.log.some((l) => /^farm: chests by walk from .*8 -60 -9 \d+ off, no short way/.test(l))).toBe(true);
      expect(r1.log.some((l) => l.includes('goto chest'))).toBe(false);
      expect(f1.lastError).toBeUndefined();
      known1.flushSync();
      const r2 = chestSim(chestField(), { x: 8.5, y: -60, z: 9.5 });
      const known2 = new FarmlandMemory({ dir });
      r2.deps.known = () => known2;
      const f2 = new FarmTask(r2.deps);
      expect(await f2.start({ center: { x: 8, y: -60, z: 4 }, radius: 8, follow: true, route: true, say: () => undefined })).toBe('done');
      console.log(`RF45 2 chest: ${r2.log.filter((l) => l.includes('chest')).join(' | ')}`);
      expect(r2.log.some((l) => l.includes('goto chest'))).toBe(false);
      expect(r2.stored.get('8,-60,22')?.get('carrot') ?? 0).toBeGreaterThan(2000);
      expect(f2.lastError).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('`moving on to another field`: never for a work cell in no known field, nor for a field worked before (before: `0 farmland`, then the same field again)', () => {
    const w = field(6, 3);
    const s = farmSim(w, START, true, false, CHEST);
    const f = new FarmTask(s.deps);
    const said: string[] = [];
    const o = { center: { x: 3, y: -60, z: 1 }, follow: true, say: (m: string) => said.push(m) };
    (f as unknown as { opts: unknown }).opts = o;
    const move = (f as unknown as { noteFieldMove(scan: unknown, stand: unknown, o: unknown, known?: ReadonlyMap<string, Vec3>): void }).noteFieldMove.bind(f);
    const cells = (x0: number, x1: number): [string, Vec3][] => {
      const out: [string, Vec3][] = [];
      for (let x = x0; x <= x1; x++) for (let z = 0; z < 3; z++) out.push([`${x},${SOIL},${z}`, { x, y: SOIL, z }]);
      return out;
    };
    const stand = (x: number, z: number) => ({ x, y: SOIL + 1, z, work: [{ cell: { soil: { x, y: SOIL, z } } }] });
    const a = new Map(cells(0, 5));
    move({ cells: [] }, stand(1, 1), o, a);
    move({ cells: [] }, stand(12, 1), o, a); // a lost cell being tilled: in no known field
    move({ cells: [] }, stand(4, 1), o, a);
    expect(said).toEqual([]);
    const ab = new Map([...cells(0, 5), ...cells(20, 25)]);
    move({ cells: [] }, stand(22, 1), o, ab);
    move({ cells: [] }, stand(2, 1), o, ab); // back to the first: no move
    expect(said.length).toBe(1);
    expect(said[0]).toMatch(/^farm: moving on to another field: 18 farmland, /);
  });
});

// ---- 3 ------------------------------------------------------------------------------------------------------------

describe('RF45 3: `!get` and `!stock` words', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/crafting-data-iron-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
  const index = (): RecipeIndex => {
    const i = new RecipeIndex((id) => fixture.items[String(id)]);
    i.handle(fixture);
    return i;
  };

  it('slotsWith: the items in free slots, by stacks of 64', () => {
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[0] = { name: 'stick', count: 2, networkId: 1, metadata: 0 };
    const out = slotsWith(slots, new Map([['oak_planks', 70]]));
    expect(out.filter((x) => x?.name === 'oak_planks').map((x) => x!.count)).toEqual([64, 6]);
    expect(out[0]?.name).toBe('stick');
  });

  it('`!get bowl 1` with planks at home: the start line says the take from home and the craft (before: `first !gather 1`)', () => {
    const idx = index();
    const targets: ObtainTarget[] = [{ item: 'bowl', n: 1 }];
    const slots: (ItemStack | null)[] = new Array<ItemStack | null>(36).fill(null);
    slots[0] = { name: 'crafting_table', count: 1, networkId: 1, metadata: 0 }; // (a table at hand, as at home on the Realm)
    let stock = new Map([['birch_planks', 40]]);
    const host = {
      recipes: idx,
      slots: () => slots,
      options: () => ({}),
      onCommand: () => () => undefined,
      fromHome: { stock: () => stock, take: () => Promise.resolve({ got: new Map<string, number>() }) },
    };
    const c = new ObtainController(host as never);
    const first = nextAction(idx, targets, slots, {});
    expect(first.kind).toBe('gather');
    const text = (c as unknown as { firstText(t: readonly ObtainTarget[], a: unknown): string }).firstText(targets, first);
    expect(text).toMatch(/^first 3 birch_planks from the chests at home, then !craft bowl/);
    // with no table the chain takes the table's planks too
    slots[0] = null;
    expect((c as unknown as { firstText(t: readonly ObtainTarget[], a: unknown): string }).firstText(targets, nextAction(idx, targets, slots, {}))).toMatch(/^first 7 birch_planks from the chests at home, then !craft /);
    slots[0] = { name: 'crafting_table', count: 1, networkId: 1, metadata: 0 };
    // none at home: the gather, as before
    stock = new Map();
    expect((c as unknown as { firstText(t: readonly ObtainTarget[], a: unknown): string }).firstText(targets, first)).toBe(`first !${(first as { command: string }).command}`);
  });

  it('`!stock torch`: the boxes said with their chest (before: `10 in double chest ... (all in boxes)` read as all 488 boxed)', () => {
    const m = new ChestMemory();
    m.set({ x: 331, y: 58, z: -57, kind: 'chest', size: 54, free: 40, stacks: 8, contents: { torch: 478 }, room: {}, boxes: { empty: 0, full: 0 }, double: true, readAt: 1 });
    m.set({ x: 334, y: 57, z: -57, kind: 'chest', size: 54, free: 50, stacks: 1, contents: { undyed_shulker_box: 1 }, room: {}, boxes: { empty: 0, full: 1 }, inBoxes: { torch: 10 }, double: true, readAt: 1 });
    expect(stockLine(m, 'torch')).toBe('torch: 478 in double chest 331 58 -57, 10 in boxes in double chest 334 57 -57 (488 in all)');
  });
});

// ---- 4 ------------------------------------------------------------------------------------------------------------

describe('RF45 4: the idle chores', () => {
  it(`a home chore job that ends more than ${CHORE_HOME_BACK} from home walks home once nothing else is due; a hostile that can come waits it, said once (before: left standing 18 off home)`, async () => {
    let t = 0;
    let far = 18;
    let due = true;
    let block: string | undefined = 'a hostile within 24';
    const walks: string[] = [];
    const logs: string[] = [];
    const runner: HomeRunner = {
      unload: () => new Promise(() => undefined),
      scan: () => new Promise(() => undefined),
      tidy: () => Promise.resolve({ ok: true, moved: [], left: [], boxes: 0, boxed: [{ item: 'carrot', stacks: 26 }] } as never),
      cancel: () => undefined,
    };
    const c = new HomeChore({
      runner,
      atHome: () => true,
      homeSeen: () => ({ seen: true }),
      idle: () => true,
      autoUnload: () => true,
      load: () => ({ stacks: 0, fullBoxes: 0 }),
      known: () => 3,
      tidyDue: () => due,
      homeFar: () => far,
      walkHome: (why) => {
        walks.push(why);
        return block;
      },
      now: () => t,
      log: { info: (m) => logs.push(m) },
    });
    c.sessionScan = false;
    t += 2000;
    expect(c.wants()).toBe(true);
    c.start();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    due = false;
    t += 2000;
    expect(c.wants()).toBe(false);
    expect(walks).toEqual(['home chore: tidy done 18 blocks from home']);
    t += 2000;
    c.wants();
    expect(logs.filter((l) => l.includes('not home yet'))).toEqual(['home chore: tidy done 18 blocks from home: not home yet: a hostile within 24']);
    block = undefined;
    t += 2000;
    c.wants();
    expect(walks.length).toBe(3);
    t += 2000;
    c.wants();
    expect(walks.length).toBe(3); // (walked: not again)
    // a job that ends within CHORE_HOME_BACK: no walk
    far = CHORE_HOME_BACK - 1;
    due = true;
    t += 2000;
    expect(c.wants()).toBe(true);
    c.start();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    due = false;
    t += 2000;
    c.wants();
    expect(walks.length).toBe(3);
  });

  it("othersWindow: another job's chest window holds the kit's passes (its own inventory screen does not), at most OTHERS_WINDOW_MS; the kit's step asks it", () => {
    expect(othersWindow(undefined, 0)).toBe(false);
    expect(othersWindow({ type: 'inventory', openedAt: 0 }, 10)).toBe(false);
    expect(othersWindow({ type: 'container', openedAt: 1000 }, 1500)).toBe(true);
    expect(othersWindow({ type: 'container', openedAt: 1000 }, 1000 + OTHERS_WINDOW_MS + 1)).toBe(false);
    expect(othersWindow({ type: 'container' }, 5)).toBe(true);
    const src = readFileSync(new URL('../../src/skills/survival/index.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/const busy = handsBusy\(sk, this\.d\.world\.inventory\) \|\| othersWindow\(this\.d\.containers\.open, performance\.now\(\)\)/);
  });
});

// ---- the chest sim (PF1's F3: the real FarmTask and planner, a chest walled in) ---------------------------------------

const A = { x: 8, y: -60, z: -9 };
const B = { x: 8, y: -60, z: 22 };
function chestField(): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: -61, z: 0 }, { x: 15, y: -61, z: 7 }, 'farmland', { moisturized_amount: 7 });
  w.fill({ x: 0, y: -60, z: 0 }, { x: 15, y: -60, z: 7 }, 'carrots', { growth: 7 });
  w.fill({ x: A.x - 5, y: -60, z: A.z - 5 }, { x: A.x + 5, y: -56, z: A.z + 5 }, 'stone');
  w.fill({ x: A.x - 4, y: -60, z: A.z - 4 }, { x: A.x + 4, y: -56, z: A.z + 4 }, 'air');
  w.put(A.x, A.y, A.z, 'chest');
  w.put(B.x, B.y, B.z, 'chest');
  return w;
}

interface ChestSim {
  stored: Map<string, Map<string, number>>;
  log: string[];
  deps: FarmDeps;
}

function chestSim(w: GenWorld, start: Vec3): ChestSim {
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
  for (let i = 0; i < 35; i++) add('carrot', 64);
  const s: ChestSim = { stored: new Map(), log: [], deps: undefined as never };
  let pos = { ...start };
  let opened: string | undefined;
  const at = (p: Vec3) => w.blockAt(p.x, p.y, p.z);
  const plan = (goal: NavGoal, o: FarmPlanOptions & { from?: Vec3 | undefined }): FarmPlan | undefined => {
    const node = locateNode(new NavGrid(w), o.from ?? pos);
    if (!node) return undefined;
    const r = findPath(new NavGrid(w), node, goal, { costs: { walk: TICKS.sprint }, ...(o.drops ? {} : { farmlandNoDrops: true }), ...(o.maxWay !== undefined ? { maxCost: o.maxWay * TICKS.sprint } : {}), ...(node.perch ? { startFeet: node.feet } : {}) });
    return { status: r.status, path: r.path, blocks: r.cost / TICKS.sprint };
  };
  s.deps = {
    skills: {
      goto: (goal, o) => {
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
        const item = String(o?.item);
        if (at({ ...p, y: p.y - 1 })?.name !== 'farmland' || at(p)?.name !== 'air') return Promise.resolve({ ok: false, reason: 'rejected' });
        const i = inv.findIndex((x) => x?.name === item);
        if (i < 0) return Promise.resolve({ ok: false, reason: 'no_item' });
        inv[i] = inv[i]!.count > 1 ? { ...inv[i]!, count: inv[i]!.count - 1 } : null;
        w.set(p.x, p.y, p.z, cropForSeed(item)!.block, { growth: 0 });
        return Promise.resolve({ ok: true, ticks: 3 });
      },
      collect: () => Promise.resolve({ ok: true, gained: {}, pickedUp: 0, skipped: 0, ticks: 0, corrections: 0 }),
      open: (p) => {
        opened = `${p.x},${p.y},${p.z}`;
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
