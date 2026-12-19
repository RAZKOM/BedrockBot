// Track RF38 (Realm check 37), docs/dev/farming.md "Trampling" and "Terraced fields", docs/dev/pathfinding.md
// "Farmland": the terraced field again, and farmland on every walk.
//   1. `!farm 8` on the owner's terraced carrot field worked 1 terrace of 7 (`1 086 farmland left: the only way to them
//      drops onto farmland`): every terrace steps down 1 block straight onto farmland, the walkways stand 1.5 to 2.5
//      over the field. The farm now steps down a terrace at a time with the landing prepared, only with a hoe carried.
//      The field's part in test/unit/fixtures/terrace-field.json (two terraces and the walkway, from the map cache).
//   2. a plain walk (`!home go`) trampled 370 69 -36: since Track RF37 no walk but the farmer's had a farmland rule. Every
//      walk prices such a landing (out of the bound: the goal cell weighs it too), and the farmland watch tills and
//      plants a cell its walk trampled.
//   3. 10 cells harvested and never planted again, said nowhere: the end line counts every empty cell left.
//   4. 114 walks `unreachable` in 88 s to drops one terrace down: a collect gives up the rest of a level no walk reached.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Logger } from '../../src/log.ts';
import { collectItems, type CollectDeps } from '../../src/skills/collect/collect.ts';
import { cropOf, fieldCell, type FieldScan } from '../../src/skills/farm/crops.ts';
import { FarmTask, farmlandDrop, firstLanding, landingChoices } from '../../src/skills/farm/farmer.ts';
import { TrampleWatch, type TrampleDeps } from '../../src/skills/farm/trample.ts';
import { BotSkills } from '../../src/skills/index.ts';
import { FARMLAND_DROP_COST } from '../../src/skills/nav/navigator.ts';
import { findPath, NavGrid, type PathOptions } from '../../src/skills/nav/index.ts';
import type { BlockInfo, EntityInfo, Vec3 } from '../../src/world/types.ts';
import { farmSim, pathOptions } from './skills/farm-sim.ts';
import { fakeWorld, harness } from './skills/fakes.ts';
import { flatGen, GenWorld } from './skills/genworld.ts';

const PRICE: PathOptions = { farmlandDropCost: FARMLAND_DROP_COST };
const blockAtOf = (w: GenWorld) => (p: Vec3) => w.blockAt(p.x, p.y, p.z);

/**
 * A stone ledge 1 high (feet -59) x -L..L, z -2..0, walled behind (z -3); the field below it in front, farmland x -L..L,
 * z 1..3 (its top -60.0625: a fall of 1.06 off the ledge); grass round it. The way down onto no farmland: off the ledge's
 * end onto the grass (x L+1), round the field's end.
 */
function ledgeField(L: number): GenWorld {
  const w = flatGen();
  w.fill({ x: -L, y: -60, z: -2 }, { x: L, y: -60, z: 0 }, 'stone');
  w.fill({ x: -L - 2, y: -60, z: -3 }, { x: L + 2, y: -55, z: -3 }, 'stone');
  w.fill({ x: -L, y: -61, z: 1 }, { x: L, y: -61, z: 3 }, 'farmland', { moisturized_amount: 7 });
  w.fill({ x: -L, y: -60, z: 1 }, { x: L, y: -60, z: 3 }, 'carrots', { growth: 7 });
  return w;
}
const ON_LEDGE = { x: 0, y: -59, z: -1 };
const landings = (w: GenWorld, path: Parameters<typeof farmlandDrop>[0]) => path.filter((_, i) => i > 0 && firstLanding(path.slice(i - 1, i + 1), blockAtOf(w)) === 1).length;

describe('RF38 2: every walk prices a landing on farmland, out of the bound', () => {
  it('a way round within the price is taken; a goal on the landing cell and one past it choose alike (before: the drop)', () => {
    const w = ledgeField(12); // round the field's end: about 24 blocks more
    for (const goal of [{ x: 0, y: -61, z: 1 }, { x: 0, y: -61, z: 2 }, { x: 0, y: -60, z: 5 }]) {
      const plain = findPath(new NavGrid(w), ON_LEDGE, { type: 'block', p: goal });
      expect(plain.status).toBe('found');
      expect(farmlandDrop(plain.path, blockAtOf(w))).toBeGreaterThan(0.75); // no price: straight off the ledge
      const priced = findPath(new NavGrid(w), ON_LEDGE, { type: 'block', p: goal }, PRICE);
      expect(priced.status).toBe('found');
      expect(farmlandDrop(priced.path, blockAtOf(w))).toBe(0);
    }
  });

  it('with no way round within the price, or a bound under it, the walk lands (the price is no bound: goal or not)', () => {
    const far = ledgeField(60); // round the end: about 120 blocks more, over 200 ticks
    for (const goal of [{ x: 0, y: -61, z: 1 }, { x: 0, y: -61, z: 2 }]) {
      const r = findPath(new NavGrid(far), ON_LEDGE, { type: 'block', p: goal }, PRICE);
      expect(r.status).toBe('found');
      expect(landings(far, r.path)).toBe(1);
    }
    const near = ledgeField(12);
    for (const goal of [{ x: 0, y: -61, z: 1 }, { x: 0, y: -61, z: 2 }]) {
      const r = findPath(new NavGrid(near), ON_LEDGE, { type: 'block', p: goal }, { ...PRICE, maxCost: 8 * 3.564 });
      expect(r.status).toBe('found'); // (the way round is past the bound; the landing's price is not counted against it)
      expect(landings(near, r.path)).toBe(1);
    }
    // the farmer's walks: none at all
    expect(findPath(new NavGrid(far), ON_LEDGE, { type: 'block', p: { x: 0, y: -61, z: 2 } }, { farmlandNoDrops: true, maxCost: 40 * 3.564 }).status).toBe('none');
  });

  it('the navigator sets the price on every walk but the farmer\'s, and plans with it', () => {
    const h = harness({ x: 0.5, y: -59, z: -0.5 });
    const world = { ...fakeWorld(ledgeField(12)), self: { health: 20, food: 20, healthKnown: true } };
    const skills = new BotSkills({ loop: h.loop, world });
    h.conn.tick(3);
    expect(skills.nav.planOptions({}).farmlandDropCost).toBe(FARMLAND_DROP_COST);
    expect(skills.nav.planOptions({}).farmlandNoDrops).toBeUndefined();
    expect(skills.nav.planOptions({ avoidFarmlandDrops: true }).farmlandNoDrops).toBe(true);
    expect(skills.nav.planOptions({ avoidFarmlandDrops: true }).farmlandDropCost).toBeUndefined();
    const r = skills.nav.plan({ type: 'block', p: { x: 0, y: -60, z: 5 } }, { x: 0.5, y: -59, z: -0.5 });
    expect(r?.status).toBe('found');
    expect(farmlandDrop(r!.path, blockAtOf(world.gen))).toBe(0);
    skills.dispose();
  });
});

/** A TrampleWatch on fakes: a field cell at (0, -61, 0) with ripe carrots, the body over it, a walk under way. */
function watchOn(o: { hoe?: boolean; seeds?: number; walking?: boolean; body?: Vec3 } = {}) {
  const w = flatGen();
  w.fill({ x: -2, y: -61, z: -2 }, { x: 2, y: -61, z: 2 }, 'farmland', { moisturized_amount: 7 });
  w.fill({ x: -2, y: -60, z: -2 }, { x: 2, y: -60, z: 2 }, 'carrots', { growth: 7 });
  const counts = new Map<string, number>([...(o.hoe === false ? [] : [['iron_hoe', 1] as const]), ['carrot', o.seeds ?? 5]]);
  let tick = 0;
  const lines: string[] = [];
  const calls: string[] = [];
  const state = { walking: o.walking ?? true, busySeen: false };
  const box: { watch?: TrampleWatch } = {};
  const deps: TrampleDeps = {
    world: { blockAt: blockAtOf(w), onBlockUpdate: (fn) => w.onBlockUpdate(fn), inventory: { count: (n) => counts.get(n) ?? 0 } },
    body: () => ({ pos: o.body ?? { x: 0.5, y: -60.0625, z: 0.5 }, onGround: true }),
    walking: () => state.walking,
    tick: () => tick,
    waitTicks: (n) => {
      tick += n;
      if (box.watch?.busy) state.busySeen = true;
      return Promise.resolve();
    },
    till: (p, hoe) => {
      calls.push(`till ${p.x} ${p.y} ${p.z} ${hoe}`);
      tick += 3;
      w.set(p.x, p.y, p.z, 'farmland', { moisturized_amount: 7 });
      return Promise.resolve({ ok: true });
    },
    plant: (p, seed) => {
      calls.push(`plant ${p.x} ${p.y} ${p.z} ${seed}`);
      tick += 3;
      counts.set(seed, (counts.get(seed) ?? 0) - 1);
      w.set(p.x, p.y, p.z, cropOf(seed === 'carrot' ? 'carrots' : seed)?.block ?? 'carrots', { growth: 0 });
      return Promise.resolve({ ok: true });
    },
    logger: { debug() {}, info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) } satisfies Logger,
  };
  const watch = new TrampleWatch(deps);
  box.watch = watch;
  /** the landing tramples (0, -61, 0): the crop pops, then the soil turns to dirt (as the server sends them). */
  const trample = (x = 0, z = 0, crop = true) => {
    if (crop) w.set(x, -60, z, 'air');
    w.set(x, -61, z, 'dirt');
  };
  return { w, watch, trample, calls, lines, state, counts, tickNow: () => tick };
}

describe('RF38 2: the farmland watch tills and plants again a cell the bot\'s walk trampled', () => {
  it('with a hoe and the seed of the crop that stood there: tilled, planted, the walk held meanwhile; settle says so', async () => {
    const f = watchOn();
    const since = f.tickNow();
    f.trample();
    expect(f.watch.busy).toBe(true); // the follower is held from the next tick (BotSkills.holdWalk)
    const out = await f.watch.settle({ x: 0, y: -61, z: 0 }, since);
    expect(out).toBe('planted');
    expect(f.calls).toEqual(['till 0 -61 0 iron_hoe', 'plant 0 -60 0 carrot']);
    expect(f.w.blockAt(0, -61, 0)?.name).toBe('farmland');
    expect(f.w.blockAt(0, -60, 0)?.name).toBe('carrots');
    expect(f.watch.busy).toBe(false);
    expect(f.watch.stats).toMatchObject({ trampled: 1, planted: 1, left: 0 });
    expect(f.lines.some((l) => l.includes('walk: trampled the farmland at 0 -61 0 (carrots stood there); tilled and planted carrot again'))).toBe(true);
  });

  it('no hoe, or no seed: the cell said once in the log and left; nothing clicked', async () => {
    const a = watchOn({ hoe: false });
    a.trample();
    expect(await a.watch.settle({ x: 0, y: -61, z: 0 }, 0)).toBe('left');
    a.w.set(0, -61, 0, 'farmland', { moisturized_amount: 7 });
    a.trample(0, 0, false); // the same cell again: not said again
    await a.watch.settle({ x: 0, y: -61, z: 0 }, 0);
    expect(a.calls).toEqual([]);
    expect(a.lines.filter((l) => /0 -61 0.*no hoe carried to till it again/.test(l))).toHaveLength(1);
    const b = watchOn({ seeds: 0 });
    b.trample();
    expect(await b.watch.settle({ x: 0, y: -61, z: 0 }, 0)).toBe('left');
    expect(b.calls).toEqual([]);
    expect(b.lines.some((l) => l.includes('no carrot carried to plant it again'))).toBe(true);
  });

  it('a trample away from the body, or long after a walk, is not the walk\'s; a farm landing names its seed (the crop harvested first)', async () => {
    const away = watchOn({ body: { x: 3.5, y: -60.0625, z: 0.5 } });
    away.trample();
    expect(await away.watch.settle({ x: 0, y: -61, z: 0 }, 0)).toBe('kept');
    expect(away.watch.stats.trampled).toBe(0);
    const idle = watchOn({ walking: false });
    idle.trample();
    expect(idle.watch.stats.trampled).toBe(0);
    const farm = watchOn();
    farm.w.set(0, -60, 0, 'air'); // harvested before the landing
    farm.watch.expect({ x: 0, y: -61, z: 0 }, 'carrot');
    farm.trample(0, 0, false);
    expect(await farm.watch.settle({ x: 0, y: -61, z: 0 }, 0)).toBe('planted');
    expect(farm.calls).toEqual(['till 0 -61 0 iron_hoe', 'plant 0 -60 0 carrot']);
  });

  it('a real goto in the harness: the watch holds the follower (BotSkills.holdWalk) while it tills and plants, then the walk goes on', async () => {
    const h = harness({ x: 0.5, y: -59, z: -0.5 });
    const gen = ledgeField(60); // no way round: the walk lands on the field
    const world = { ...fakeWorld(gen), self: { health: 20, food: 20, healthKnown: true } };
    const skills = new BotSkills({ loop: h.loop, world });
    h.conn.tick(3);
    const flush = (): Promise<void> => new Promise((r) => setImmediate(r));
    const calls: string[] = [];
    const held: Vec3[] = [];
    let walkTicks = 0;
    const watch = new TrampleWatch({
      world: { blockAt: blockAtOf(gen), onBlockUpdate: (fn) => gen.onBlockUpdate(fn), inventory: { count: () => 1 } },
      body: () => ({ pos: h.loop.state.pos, onGround: h.loop.state.onGround }),
      walking: () => skills.nav.busy,
      tick: () => walkTicks,
      waitTicks: (n) => h.loop.waitTicks(n),
      till: async (p) => {
        calls.push('till');
        for (let i = 0; i < 6; i++) {
          held.push({ ...h.loop.state.pos });
          await h.loop.waitTicks(1);
        }
        gen.set(p.x, p.y, p.z, 'farmland', { moisturized_amount: 7 });
        return { ok: true };
      },
      plant: (p, seed) => {
        calls.push(`plant ${seed}`);
        gen.set(p.x, p.y, p.z, 'carrots', { growth: 0 });
        return Promise.resolve({ ok: true });
      },
    });
    skills.holdWalk(() => watch.busy);
    const off = h.loop.onBeforeStep(() => {
      walkTicks++;
      watch.step();
    });
    let res: { ok: boolean; reason?: string } | undefined;
    void skills.goto({ type: 'block', p: { x: 0, y: -60, z: 5 } }).then((r) => (res = r));
    let trampled = false;
    for (let t = 0; t < 600 && res === undefined; t++) {
      h.conn.tick();
      await flush();
      const p = h.loop.state.pos;
      // the server's trample on the landing (one in four on BDS; here every landing)
      if (!trampled && h.loop.state.onGround && p.z > 1 && p.y < -59.5) {
        trampled = true;
        const c = { x: Math.floor(p.x), z: Math.floor(p.z) };
        gen.set(c.x, -60, c.z, 'air');
        gen.set(c.x, -61, c.z, 'dirt');
      }
    }
    off();
    skills.dispose();
    expect(trampled).toBe(true);
    expect(res).toEqual({ ok: true });
    expect(calls).toEqual(['till', 'plant carrot']);
    // held still while the hoe worked (the follower released the keys: the body settles where it stands)
    expect(held).toHaveLength(6);
    expect(Math.hypot(held.at(-1)!.x - held[1]!.x, held.at(-1)!.z - held[1]!.z)).toBeLessThan(0.4); // (walking on: 0.2 a tick and more)
    expect(watch.stats).toMatchObject({ trampled: 1, planted: 1 });
  });
});

describe('RF38 1: the step down a terrace the farm prepares', () => {
  it('landingChoices: the planned landing or one beside it along the edge, a ripe crop first, a young crop last', () => {
    const w = flatGen();
    w.fill({ x: -4, y: -61, z: 0 }, { x: 4, y: -61, z: 2 }, 'stone');
    w.fill({ x: -4, y: -60, z: 0 }, { x: 4, y: -60, z: 2 }, 'farmland', { moisturized_amount: 7 }); // the upper terrace (feet -58.0625)
    w.fill({ x: -4, y: -61, z: 3 }, { x: 4, y: -61, z: 5 }, 'farmland', { moisturized_amount: 7 }); // the lower one (feet -59.0625)
    w.fill({ x: -4, y: -60, z: 3 }, { x: 4, y: -60, z: 5 }, 'carrots', { growth: 2 });
    w.set(1, -60, 3, 'carrots', { growth: 7 }); // one ripe crop one cell along the edge
    const grid = new NavGrid(w);
    const from = { x: 0, y: -60, z: 2, feet: -59.0625 };
    const to = { x: 0, y: -61, z: 3, feet: -60.0625 };
    const state = (soil: Vec3) => {
      const c = fieldCell(blockAtOf(w), soil);
      return c.state === 'mature' ? 0 : c.state === 'empty' ? 1 : 4;
    };
    const c = landingChoices(from, to, (x, y, z) => grid.stand(x, y, z), blockAtOf(w), state);
    expect(c[0]).toMatchObject({ off: { x: 1, y: -60, z: 2 }, land: { x: 1, y: -61, z: 3 }, soil: { x: 1, y: -61, z: 3 } });
    expect(c[0]!.score).toBeCloseTo(0.75, 6);
    expect(c[1]!.land).toEqual({ x: 0, y: -61, z: 3 }); // the planned one, a young crop
    expect(c.length).toBe(5);
  });
});

interface Slice {
  size: Vec3;
  palette: [name: string, states: string][];
  rows: number[][];
}
/** test/unit/fixtures/terrace-field.json: box min 357 65 -50 (see .note): T1 farmland y 68 x 358..364, T2 y 69 x 365..371. */
const FIELD_MIN = { x: 357, y: 65, z: -50 };
function statesOf(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of text.matchAll(/"([^"]+)"=("?)([^,"\]]+)\2/g)) out[m[1]!] = m[2] ? m[3] : m[3] === 'true' ? 1 : m[3] === 'false' ? 0 : Number(m[3]);
  return out;
}
function terraceField(): GenWorld {
  const c = JSON.parse(readFileSync(new URL('./fixtures/terrace-field.json', import.meta.url), 'utf8')) as Slice;
  const w = new GenWorld(FIELD_MIN, c.size);
  let r = 0;
  for (let y = 0; y < c.size.y; y++)
    for (let z = 0; z < c.size.z; z++) {
      const row = c.rows[r++]!;
      let x = 0;
      for (let i = 0; i < row.length; i += 2) {
        const [name, states] = c.palette[row[i]!]!;
        for (let k = 0; k < row[i + 1]!; k++, x++) w.put(FIELD_MIN.x + x, FIELD_MIN.y + y, FIELD_MIN.z + z, name, states ? statesOf(states) : undefined);
      }
    }
  return w;
}
/**
 * The field as its owner keeps it: on the Realm 45 cells of the field's surface were dirt, nearly all on a lower
 * terrace's last column under the step up (here x 364 and 371): the landings of earlier walks down a terrace, trampled
 * and never tilled again (a farm tills only farmland it saw this run). A landing on dirt tramples nothing, so those cells
 * are ways down; tilled and planted here, every way down is a landing on farmland.
 */
function tilled(w: GenWorld): GenWorld {
  for (let x = 358; x <= 371; x++)
    for (let z = -48; z <= -31; z++) {
      const y = x <= 364 ? 68 : 69;
      if (w.blockAt(x, y, z)?.name !== 'dirt' || w.blockAt(x, y + 1, z)?.name !== 'air') continue;
      w.put(x, y, z, 'farmland', { moisturized_amount: 7 });
      w.put(x, y + 1, z, 'carrots', { growth: 7 });
    }
  return w;
}
/** the field's farmland cells (soil) and what stands on them. */
function fieldCells(w: GenWorld): { soil: Vec3; crop: BlockInfo | undefined }[] {
  const out: { soil: Vec3; crop: BlockInfo | undefined }[] = [];
  for (let x = 358; x <= 371; x++)
    for (let z = -48; z <= -31; z++)
      for (const y of [68, 69]) if (w.blockAt(x, y, z)?.name === 'farmland') out.push({ soil: { x, y, z }, crop: w.blockAt(x, y + 1, z) });
  return out;
}

describe("RF38 1: the Realm check's terraced field (two terraces, the walkway 1.5 to 2 over them)", () => {
  const ON_T2 = { x: 369.5, y: 69.9375, z: -38.5 };

  it('a plain walk from the upper terrace to the lower one lands (the only way); the farmer\'s rule finds none', () => {
    const w = tilled(terraceField());
    const goal = { type: 'block' as const, p: { x: 360, y: 68, z: -40 } };
    const priced = findPath(new NavGrid(w), { x: 369, y: 69, z: -39 }, goal, pathOptions({ drops: true }));
    expect(priced.status).toBe('found');
    expect(landings(w, priced.path)).toBe(1);
    expect(findPath(new NavGrid(w), { x: 369, y: 69, z: -39 }, goal, pathOptions({})).status).not.toBe('found');
  });

  it('as on the Realm here: the dirt cells under the steps (old landings) are ways down, no landing on farmland at all (the upper terraces had none)', async () => {
    const w = terraceField();
    const before = fieldCells(w);
    const s = farmSim(w, ON_T2, false, false);
    const f = new FarmTask(s.deps);
    expect(await f.start({ center: { ...ON_T2 }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) })).toBe('done');
    expect(f.stats.harvested).toBe(before.length);
    expect(f.stats.landings).toBe(0);
    expect(s.trampled).toEqual([]);
  });

  it('`!farm` from the upper terrace with a hoe: both terraces harvested and planted, no farmland lost (Realm check 37: one terrace of seven)', async () => {
    const w = tilled(terraceField());
    const before = fieldCells(w);
    const ripe = before.filter((c) => c.crop?.name === 'carrots' && Number(c.crop.states.growth) >= 7).length;
    const s = farmSim(w, ON_T2, true, false);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...ON_T2 }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    const after = fieldCells(w);
    const line = f.endLine();
    console.log(`RF38 terrace field: ${line}; landings ${f.stats.landings} (trampled ${f.stats.landingsTrampled}), watch ${JSON.stringify(s.watch.stats)}; farmland ${before.length} -> ${after.length}`);
    expect(end).toBe('done');
    expect(before.length).toBeGreaterThan(200);
    expect(f.stats.harvested).toBe(ripe);
    expect(f.stats.landings).toBeGreaterThanOrEqual(1);
    expect(s.trampled.length).toBe(f.stats.landingsTrampled);
    expect(after.length).toBe(before.length);
    expect(after.filter((c) => c.crop?.name !== 'carrots')).toEqual([]);
    expect(line).toMatch(/^farm: done, nothing left to harvest or plant/);
  });

  it('no hoe: the upper terrace worked, the lower one left and said; nothing trampled', async () => {
    const w = tilled(terraceField());
    const before = fieldCells(w);
    const s = farmSim(w, ON_T2, false, false);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { ...ON_T2 }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    expect(end).toBe('done');
    expect(f.stats.landings).toBe(0);
    expect(s.trampled).toEqual([]);
    expect(fieldCells(w).length).toBe(before.length);
    expect(f.endLine()).toMatch(/farmland left( \(\d+ of them empty\))?: the only way to them drops onto farmland/);
  });
});

describe('RF38 3: the end line counts every empty cell left', () => {
  it('empty farmland with its seed carried and never failed is said with a count (before: `none empty`)', () => {
    const w = flatGen();
    w.fill({ x: 0, y: -61, z: 0 }, { x: 2, y: -61, z: 0 }, 'farmland', { moisturized_amount: 7 });
    const s = farmSim(w, { x: 0.5, y: -60, z: -2.5 }, false, false);
    const f = new FarmTask(s.deps);
    const cells = [0, 1, 2].map((x) => ({ ...fieldCell(blockAtOf(w), { x, y: -61, z: 0 }), kind: cropOf('carrots') }));
    const scan: FieldScan = { cells, mature: [], growing: [], empty: cells };
    const line = (f as unknown as { leftLine(s: FieldScan): string }).leftLine(scan);
    expect(line).toBe('3 empty farmland left (not reached this run)');
  });
});

describe('RF38 4: a collect gives up the rest of a level no walk reached', () => {
  it('items one terrace down, every walk unreachable: one walk, the other items passed over (before: one walk each)', async () => {
    const entities = new Map<bigint, EntityInfo>();
    for (let i = 1; i <= 5; i++)
      entities.set(BigInt(i), { runtimeId: BigInt(i), uniqueId: BigInt(i), type: 'minecraft:item', item: { name: 'carrot', networkId: 0, count: 1, metadata: 0 }, pos: { x: 0.5 + i, y: -59.9375, z: 2.5 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, headYaw: 0, onGround: true, updatedAt: 0 });
    const state = { pos: { x: 0.5, y: -59.0625, z: 0.5 }, corrections: 0, tick: 0n }; // on farmland one terrace up
    let walks = 0;
    const deps: CollectDeps = {
      entities: () => entities,
      state: () => state,
      waitTicks: (n) => {
        state.tick += BigInt(n);
        return Promise.resolve();
      },
      goto: () => {
        walks++;
        state.tick += 4n;
        return Promise.resolve({ ok: false, reason: 'unreachable' });
      },
      inventory: { slots: [], room: () => 64, count: () => 0 },
      cancelled: () => false,
    };
    const missed = new Map<bigint, Vec3>();
    const r = await collectItems(8, 400, deps, { levelSkip: true, missed });
    expect(walks).toBe(1);
    expect(r.skipped).toBe(5);
    expect(missed.size).toBe(5);
    // the same items from the body on their level again: walked to (the farm clears its `missed` on a level change)
    walks = 0;
    state.pos = { x: 0.5, y: -60.0625, z: 2.5 };
    await collectItems(8, 400, deps, { levelSkip: true });
    expect(walks).toBe(5);
  });
});
