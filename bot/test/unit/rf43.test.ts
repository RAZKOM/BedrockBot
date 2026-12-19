// Track RF43 (Realm check 40), docs/dev/farming.md: the farm run on a large field.
//   1. a run never ended: the owner's terraced field (1 611 farmland) ripened about as fast as the bot worked it, and
//      `!farm 8` made 16 passes in 38 minutes (the later ones for the 9 to 46 cells ripened since the pass before), the
//      second run stopped by hand after 27; the first line said `about 7 min` and `about 3 min`. A run now harvests each
//      cell once: a crop that ripens after the run first saw its cell is the next run's; the estimate is the Realm's pace.
//   2. full chests stopped the run with the wrong words: the field's double chest answered `container_full` from both
//      halves, a third chest had no way to it, and the third failure in a row stopped the run (`I can't find a way of 93
//      blocks or less to the chest at ...`) though a home to unload at was set. A full chest is dropped with its other
//      half and said full; a dropped chest is no failure in a row (the next one, else the trip home).
//   3. farmland turned to dirt with no line: 11 of 17 cells a run tilled again, with drowned on the field. The farmland
//      watch says who stood over such a cell (a mob), or that empty dry farmland dried out; the run counts and mends them.
//   5. the late look's cell was counted `trampled during the run`; a run stopped or failed said nothing of the farmland
//      it left empty (381 72 -37).
import { describe, expect, it } from 'vitest';
import { FarmTask, tilledText } from '../../src/skills/farm/farmer.ts';
import { bodiesOf } from '../../src/skills/farm/index.ts';
import { routeSeconds, type StandOption } from '../../src/skills/farm/route.ts';
import { bodyOver, TrampleWatch, type OtherTrample } from '../../src/skills/farm/trample.ts';
import type { NavGoal } from '../../src/skills/nav/goals.ts';
import type { GotoOptions } from '../../src/skills/types.ts';
import type { ItemStack, Vec3 } from '../../src/world/types.ts';
import { farmSim, type Sim } from './skills/farm-sim.ts';
import { flatGen, rng, type GenWorld } from './skills/genworld.ts';

const SOIL = -61; // flatGen's grass level: the field's farmland
const FEET = -60.0625; // a body on farmland

/** A flat field of `wide` x `rows` farmland at SOIL (x 0.., z 0..), carrots of `growth(x, z)`; the chest at `chest`. */
function field(wide: number, rows: number, growth: (x: number, z: number) => number): GenWorld {
  const w = flatGen();
  w.fill({ x: 0, y: SOIL, z: 0 }, { x: wide - 1, y: SOIL, z: rows - 1 }, 'farmland', { moisturized_amount: 7 });
  for (let z = 0; z < rows; z++) for (let x = 0; x < wide; x++) w.put(x, SOIL + 1, z, 'carrots', { growth: growth(x, z) });
  return w;
}

function crops(w: GenWorld, wide: number, rows: number): { ripe: number; young: number; empty: number; dirt: number } {
  const out = { ripe: 0, young: 0, empty: 0, dirt: 0 };
  for (let z = 0; z < rows; z++)
    for (let x = 0; x < wide; x++) {
      if (w.blockAt(x, SOIL, z)?.name === 'dirt') out.dirt++;
      const c = w.blockAt(x, SOIL + 1, z);
      if (c?.name !== 'carrots') out.empty++;
      else if (Number(c.states.growth) >= 7) out.ripe++;
      else out.young++;
    }
  return out;
}

describe('RF43 1: a run harvests each cell once; what ripens during it is the next run\'s', () => {
  const WIDE = 40;
  const ROWS = 12;
  /** every other row ripe; every 20 harvests 15 young crops ripen (the Realm: the field ripened as fast as it was worked) */
  function ripening(): { w: GenWorld; s: Sim; digs: Map<string, number> } {
    const w = field(WIDE, ROWS, (_x, z) => (z % 2 === 0 ? 7 : 3));
    const chest = { x: 2, y: SOIL + 1, z: -4 };
    w.put(chest.x, chest.y, chest.z, 'chest');
    const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, true, false, chest);
    const next = rng(43);
    const digs = new Map<string, number>();
    const dig = s.deps.skills.dig.bind(s.deps.skills);
    let n = 0;
    s.deps.skills.dig = (p, o) => {
      const k = `${p.x},${p.z}`;
      if (w.blockAt(p.x, p.y, p.z)?.name === 'carrots' && Number(w.blockAt(p.x, p.y, p.z)!.states.growth) >= 7) digs.set(k, (digs.get(k) ?? 0) + 1);
      if (++n % 20 === 0) {
        const young: Vec3[] = [];
        for (let z = 0; z < ROWS; z++) for (let x = 0; x < WIDE; x++) if (w.blockAt(x, SOIL + 1, z)?.name === 'carrots' && Number(w.blockAt(x, SOIL + 1, z)!.states.growth) < 7) young.push({ x, y: SOIL + 1, z });
        for (let i = 0; i < 15 && young.length; i++) {
          const c = young.splice(Math.floor(next() * young.length), 1)[0]!;
          w.set(c.x, c.y, c.z, 'carrots', { growth: 7 });
        }
      }
      return dig(p, o);
    };
    return { w, s, digs };
  }

  it('a field that ripens as it is worked: the run ends `done` with every first-seen ripe crop harvested once and the rest said (before: passes until the round cap, cells harvested again)', async () => {
    const { w, s, digs } = ripening();
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 20.5, y: -60, z: 6.5 }, radius: 8, follow: true, route: true, maxRounds: 400, say: (m) => s.said.push(m) });
    const line = f.endLine();
    const now = crops(w, WIDE, ROWS);
    console.log(`RF43 1: ${end}; ${line}; passes ${f.stats.routePasses}, rounds ${f.stats.rounds}, harvested ${f.stats.harvested} (${digs.size} cells, most ${Math.max(...digs.values())} a cell); field ${JSON.stringify(now)}`);
    expect(end).toBe('done');
    expect(f.stats.harvested).toBe((WIDE * ROWS) / 2); // the 240 ripe at the start, each once
    expect(Math.max(...digs.values())).toBe(1);
    expect(f.stats.routePasses).toBeLessThanOrEqual(3);
    expect(now.empty).toBe(0);
    expect(now.ripe).toBeGreaterThan(0);
    expect(line).toMatch(new RegExp(`^farm: done, every cell worked once: 480 farmland, none empty; ${now.ripe} ripened during the run, left for the next one; 240 harvested`));
  });

  it('the first line says the time the Realm\'s pace gives (13 s a stand, 0.11 s a cell): 19 stands and 693 cells took 361 s, 26 and 322 took 423 s (before: 3.9 and 2.8 min short)', () => {
    for (const [stands, cells, took] of [
      [19, 693, 361],
      [26, 322, 423],
    ] as const) {
      const s = routeSeconds({ walk: 0, stands: Array.from({ length: stands }, () => ({}) as StandOption) }, cells);
      expect(s / took).toBeGreaterThan(0.8);
      expect(s / took).toBeLessThan(1.25);
    }
  });

  it('`!farm r wait` (no follow) harvests what ripens, as before', async () => {
    const { s, digs } = ripening();
    const f = new FarmTask(s.deps);
    await f.start({ center: { x: 20.5, y: -60, z: 6.5 }, radius: 8, maxRounds: 40, waitTicks: 1 });
    expect(Math.max(...digs.values())).toBeGreaterThanOrEqual(1);
    expect(f.stats.harvested).toBeGreaterThan(0);
  });
});

describe('RF43 2: a full chest is said full and dropped with its other half; no failure in a row', () => {
  // the field's double chest takes 64 carrots and is full; the next chest is walled in; home takes the rest
  function fullChests(home: boolean) {
    const w = field(20, 6, () => 7);
    const A = { x: 23, y: SOIL + 1, z: 0 };
    const A2 = { x: 23, y: SOIL + 1, z: 1 };
    w.put(A.x, A.y, A.z, 'chest');
    w.put(A2.x, A2.y, A2.z, 'chest');
    const C = { x: -6, y: SOIL + 1, z: 6 };
    w.fill({ x: C.x - 5, y: SOIL + 1, z: C.z - 5 }, { x: C.x + 4, y: SOIL + 5, z: C.z + 5 }, 'stone'); // (no stand within reach 4)
    w.put(C.x, C.y, C.z, 'chest');
    const s = farmSim(w, { x: 10.5, y: -60, z: -1.5 }, true, true, A);
    let opened: Vec3 | undefined;
    const opens: string[] = [];
    let room = 64;
    s.deps.skills.open = (p: Vec3) => {
      opened = p;
      opens.push(`${p.x} ${p.y} ${p.z}`);
      return Promise.resolve({ ok: true, view: { id: 2, slots: new Array<ItemStack | null>(54).fill(null) }, open: { id: 2, type: 'container', pos: p } as never });
    };
    const deposit = s.deps.skills.deposit.bind(s.deps.skills);
    s.deps.skills.deposit = (v, filter) => {
      if (opened?.x !== A.x) return deposit(v, filter);
      const moved: Record<string, number> = {};
      let total = 0;
      s.inv.slots.forEach((i, j) => {
        if (!i || !filter(i) || room < i.count) return;
        room -= i.count;
        moved[i.name] = (moved[i.name] ?? 0) + i.count;
        total += i.count;
        s.inv.slots[j] = null;
      });
      return Promise.resolve({ ok: false, reason: 'container_full', moved, total, requests: 1, errors: 0 });
    };
    let trips = 0;
    if (home)
      s.deps.tripHome = () => {
        trips++;
        const before = s.inv.freeSlots().length;
        const stored: Record<string, number> = {};
        s.inv.slots.forEach((i, j) => {
          if (i?.name !== 'carrot' || j === 1) return;
          stored[i.name] = (stored[i.name] ?? 0) + i.count;
          s.inv.slots[j] = null;
        });
        return Promise.resolve({ ok: true, stored, freeBefore: before, freeAfter: s.inv.freeSlots().length, back: true, ms: 1000 });
      };
    return { w, s, opens, trips: () => trips };
  }

  it('the double chest full, the next chest with no way: home to unload and the field done (before: `stopped: I can\'t find a way ... to the chest` after three failures in a row)', async () => {
    const { w, s, opens, trips } = fullChests(true);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 10.5, y: -60, z: 2.5 }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    console.log(`RF43 2: ${end}; ${f.endLine()}; opens ${opens.join(' | ')}; home trips ${trips()}; said ${JSON.stringify(s.said.filter((l) => /stored|full/.test(l)))}; ${s.log.filter((l) => l.includes('not the chest')).join(' | ')}`);
    expect(end).toBe('done');
    expect(trips()).toBeGreaterThanOrEqual(1);
    expect(opens.filter((o) => o.startsWith('23 '))).toHaveLength(1); // once, and never its other half
    expect(s.said.some((l) => /^farm: inventory full, stored 64 carrot in the chest at 23 -60 [01] first; it is full now \([\d ]+ carrot still carried\)$/.test(l))).toBe(true);
    expect(s.said.some((l) => /keeping .* to plant/.test(l))).toBe(false);
    expect(s.log.some((l) => /^farm: not the chest at 23 -60 ([01]) \(nor its other half at 23 -60 (?!\1)[01]\) \(full\): the next deposit goes to another one$/.test(l))).toBe(true);
    expect(crops(w, 20, 6).empty).toBe(0);
  });

  it('with no home to go to: the stop line says the chests are full and which has no way (before: the third chest\'s no-way line alone)', async () => {
    const { s } = fullChests(false);
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 10.5, y: -60, z: 2.5 }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    console.log(`RF43 2 no home: ${end}; ${f.endLine()}`);
    expect(end).toBe('failed');
    expect(f.endLine()).toMatch(/^farm: stopped: no chest near the field takes the harvest: the chest at 23 -60 [01] is full; the chest at -6 -60 6: no way to it; /);
  });
});

describe('RF43 3: farmland turned to dirt away from the body is said with its cause, counted and mended', () => {
  it('the watch: a zombie over the cell, empty dry farmland, nobody, the body with no walk (before: nothing)', () => {
    const w = flatGen();
    w.fill({ x: 0, y: SOIL, z: 0 }, { x: 9, y: SOIL, z: 0 }, 'farmland', { moisturized_amount: 7 });
    w.put(0, SOIL + 1, 0, 'carrots', { growth: 3 });
    w.put(3, SOIL, 0, 'farmland', { moisturized_amount: 0 });
    w.put(5, SOIL + 1, 0, 'carrots', { growth: 3 });
    w.put(7, SOIL + 1, 0, 'carrots', { growth: 3 });
    const seen: OtherTrample[] = [];
    let tick = 0;
    const body = { pos: { x: 20.5, y: -60, z: 20.5 }, onGround: true };
    const others = [{ type: 'minecraft:zombie', pos: { x: 0.9, y: FEET, z: 0.2 } }];
    const watch = new TrampleWatch({
      world: { blockAt: (p) => w.blockAt(p.x, p.y, p.z), onBlockUpdate: (fn) => w.onBlockUpdate(fn), inventory: { count: () => 0 } },
      body: () => body,
      walking: () => false,
      tick: () => tick,
      waitTicks: () => Promise.resolve(),
      till: () => Promise.resolve({ ok: false }),
      plant: () => Promise.resolve({ ok: false }),
      others: () => others,
    });
    watch.onOther((e) => seen.push(e));
    const trample = (x: number) => {
      tick += 5;
      w.set(x, SOIL, 0, 'dirt');
      w.set(x, SOIL + 1, 0, 'air');
    };
    trample(0);
    trample(3);
    trample(5);
    body.pos = { x: 7.5, y: FEET, z: 0.5 };
    trample(7);
    expect(seen.map((e) => [e.soil.x, e.cause, e.by ?? '', e.crop ?? ''])).toEqual([
      [0, 'mob', 'zombie', 'carrots'],
      [3, 'dried', '', ''],
      [5, 'unseen', '', 'carrots'],
      [7, 'self', '', 'carrots'],
    ]);
    expect(watch.stats.trampled).toBe(0); // (none of them the walk's)
  });

  it('bodyOver and bodiesOf: the nearest body within 1.2 of the cell with its feet over it; a player at its feet, the bot and drops left out', () => {
    expect(bodyOver([{ type: 'minecraft:drowned', pos: { x: 3.6, y: FEET, z: 4.4 } }], { x: 3, y: SOIL, z: 4 })).toEqual({ by: 'drowned', off: expect.closeTo(0.14, 2) as number });
    expect(bodyOver([{ type: 'minecraft:drowned', pos: { x: 5.2, y: FEET, z: 4.4 } }], { x: 3, y: SOIL, z: 4 })).toBeUndefined();
    expect(bodyOver([{ type: 'minecraft:drowned', pos: { x: 3.5, y: SOIL - 1, z: 4.5 } }], { x: 3, y: SOIL, z: 4 })).toBeUndefined();
    const all = [
      { runtimeId: 1n, type: 'minecraft:player', pos: { x: 1, y: 1.62, z: 1 } },
      { runtimeId: 2n, type: 'minecraft:player', pos: { x: 5, y: 1.62, z: 5 } },
      { runtimeId: 3n, type: 'minecraft:item', pos: { x: 2, y: 0, z: 2 } },
      { runtimeId: 4n, type: 'minecraft:zombie', pos: { x: 3, y: 0, z: 3 } },
    ];
    expect(bodiesOf(all, 1n)).toEqual([
      { type: 'minecraft:player', pos: { x: 5, y: 0, z: 5 } },
      { type: 'minecraft:zombie', pos: { x: 3, y: 0, z: 3 } },
    ]);
  });

  it('a run: a zombie drops onto a young crop away from the bot; the run says it, tills and plants it, and the end line counts it (before: no line, `1 trampled during the run`)', async () => {
    const w = field(20, 6, (_x, z) => (z < 3 ? 7 : 3));
    w.put(2, SOIL + 1, -4, 'chest');
    const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, true, false, { x: 2, y: SOIL + 1, z: -4 });
    const goto = s.deps.skills.goto.bind(s.deps.skills);
    let gotos = 0;
    const hit = { x: 17, y: SOIL, z: 5 };
    s.deps.skills.goto = (goal: NavGoal, opts?: GotoOptions) => {
      if (++gotos === 2) {
        s.others.push({ type: 'minecraft:zombie', pos: { x: hit.x + 0.4, y: FEET, z: hit.z + 0.6 } });
        w.set(hit.x, hit.y, hit.z, 'dirt');
        w.set(hit.x, hit.y + 1, hit.z, 'air');
        s.others.length = 0;
      }
      return goto(goal, opts);
    };
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 10.5, y: -60, z: 2.5 }, radius: 8, follow: true, route: true, say: (m) => s.said.push(m) });
    const line = f.endLine();
    console.log(`RF43 3: ${end}; ${line}; ${s.log.filter((l) => l.includes('turned to dirt')).join(' | ')}`);
    expect(end).toBe('done');
    expect(s.log).toContain('farm: the farmland at 17 -61 5 turned to dirt: trampled by a zombie; I till and plant it again');
    expect(w.blockAt(hit.x, hit.y, hit.z)?.name).toBe('farmland');
    expect(w.blockAt(hit.x, hit.y + 1, hit.z)?.name).toBe('carrots');
    expect(line).toMatch(/none empty \(1 trampled during the run, tilled and planted again: 1 by a mob\)/);
  });

  it('empty dry farmland that dried out: said so and counted (`trampled or dried out`)', async () => {
    const w = field(20, 6, (_x, z) => (z < 3 ? 7 : 3));
    w.put(2, SOIL + 1, -4, 'chest');
    const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, true, false, { x: 2, y: SOIL + 1, z: -4 });
    const goto = s.deps.skills.goto.bind(s.deps.skills);
    let gotos = 0;
    s.deps.skills.goto = (goal: NavGoal, opts?: GotoOptions) => {
      if (++gotos === 2) {
        w.put(18, SOIL + 1, 5, 'air'); // (its crop gone long before: no update the watch remembers)
        w.set(18, SOIL, 5, 'farmland', { moisturized_amount: 0 });
        w.set(18, SOIL, 5, 'dirt');
      }
      return goto(goal, opts);
    };
    const f = new FarmTask(s.deps);
    await f.start({ center: { x: 10.5, y: -60, z: 2.5 }, radius: 8, follow: true, route: true });
    expect(s.log).toContain('farm: the farmland at 18 -61 5 turned to dirt: dried out (no crop on it and no water near); I till and plant it again');
    expect(f.endLine()).toMatch(/\(1 trampled or dried out during the run, tilled and planted again: 1 dried out\)/);
  });
});

describe('RF43 5: the late look\'s cell and a stopped run\'s empty farmland', () => {
  it('tilledText: during the run, after the end check, both, and by cause', () => {
    expect(tilledText({ tilled: 0, tilledBy: {}, tilledLate: 0 })).toBe('');
    expect(tilledText({ tilled: 2, tilledBy: {}, tilledLate: 0 })).toBe(' (2 trampled during the run, tilled and planted again)');
    expect(tilledText({ tilled: 1, tilledBy: {}, tilledLate: 1 })).toBe(' (1 trampled after the end check, tilled and planted again)');
    expect(tilledText({ tilled: 4, tilledBy: { mob: 2, unseen: 1 }, tilledLate: 1 })).toBe(' (3 trampled during the run and 1 after the end check, tilled and planted again: 2 by mobs)');
  });

  it('a cell trampled on the walk to the chest after the end check: `1 trampled after the end check` (Realm check 40: `during the run`)', async () => {
    const w = flatGen();
    w.fill({ x: -2, y: SOIL, z: 1 }, { x: 2, y: SOIL, z: 3 }, 'farmland', { moisturized_amount: 7 });
    w.fill({ x: -2, y: SOIL + 1, z: 1 }, { x: 2, y: SOIL + 1, z: 3 }, 'carrots', { growth: 7 });
    w.set(0, SOIL + 1, 16, 'chest');
    const s = farmSim(w, { x: 0.5, y: -60, z: 0.5 }, true, false);
    s.inv.add('carrot', 128);
    const goto = s.deps.skills.goto.bind(s.deps.skills);
    let done = false;
    s.deps.skills.goto = (goal: NavGoal, opts?: GotoOptions) => {
      if (!done && (goal as { p?: Vec3 }).p?.z === 16) {
        done = true;
        w.set(-2, SOIL + 1, 3, 'air');
        w.set(-2, SOIL, 3, 'dirt');
      }
      return goto(goal, opts);
    };
    const f = new FarmTask(s.deps);
    const end = await f.start({ center: { x: 0.5, y: -60, z: 2.5 }, radius: 8, follow: true, route: true, stash: true });
    console.log(`RF43 5 late: ${f.endLine()}`);
    expect(end).toBe('done');
    expect(f.endLine()).toMatch(/none empty \(1 trampled after the end check, tilled and planted again\)/);
  });

  it('a run stopped mid-field says the farmland it leaves empty (before: `farm: stopped; ...` alone)', async () => {
    const w = field(20, 6, () => 7);
    w.put(2, SOIL + 1, -4, 'chest');
    const s = farmSim(w, { x: 2.5, y: -60, z: -1.5 }, true, false, { x: 2, y: SOIL + 1, z: -4 });
    const f = new FarmTask(s.deps);
    const dig = s.deps.skills.dig.bind(s.deps.skills);
    let n = 0;
    s.deps.skills.dig = (p, o) => {
      if (++n === 6) f.stop();
      return dig(p, o);
    };
    const end = await f.start({ center: { x: 10.5, y: -60, z: 2.5 }, radius: 8, follow: true, route: true });
    console.log(`RF43 5 stop: ${end}; ${f.endLine()}`);
    expect(f.state).toBe('stopped');
    expect(f.endLine()).toMatch(/^farm: stopped; [56] harvested, 0 planted, 0 bone meal, 0 deposit trips; 5 farmland left empty \(-?\d+ -61 -?\d+, -?\d+ -61 -?\d+, -?\d+ -61 -?\d+ and 2 more\)$/);
  });
});
