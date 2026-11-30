// e2e (tag @bds), Track E14 (docs/farming.md "The field and its route", ADR 0142): `!farm` finds the whole field, plans
// one route and says so, keeps the seeds the field wants when it deposits, takes the seed back when it runs out, and
// never digs, tramples or stands in the field's water hole. The real afk task on a flat test world (craft-truth.ts).
//   rim     a 9 x 9 field round a water hole 2 deep, a fence along two sides, a chest 3 off; a full inventory (30 stacks
//           of carrots, 6 of cobblestone): it says the field and the deposit, stores a few stacks, walks to its first
//           stand, plants all 80 cells; farmland 80, no stand in the hole, the ring round the field unchanged (nothing dug).
//   big     a field larger than a chunk (100 x 15) with a water line along it and a path across, its far end out of view
//           at the start (the server sends 5 chunks round the bot); the inventory full with 18 stacks of carrots and 6
//           more in the chest (the field wants 1 386): worked once along the route
//           (setting farmRoute on) and once the greedy way (off) on the same field: time, blocks walked, stands,
//           planted, trampled, dug, deposits and takes for each.
//   take    a 9 x 9 field, 16 carrots carried and 128 in the chest: the seed taken back, every cell planted.
//   none    a 9 x 9 field, 10 carrots and none in the chest: `farm: out of carrot: 70 empty farmland left (...)`.
// Gate: BDS_E2E=1 FARM_ROUTE=1. Env: CRAFT_BDS_HOST / CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER (a flat world), CRAFT_VERBOSE=1,
// FARM_ROUTE_CASES (comma list, default all), FARM_ROUTE_OUT (a file the measured lines are appended to),
// FARM_ROUTE_RADIUS (`!farm <radius>`, default none: 8; up to 64).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { farmerOf } from '../../src/chat/commands-farm.ts';
import type { FarmTask } from '../../src/skills/farm/farmer.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { craftCmd, E2E, FEET_Y, hdist, loadKit, prepareServer, privateArea, sleep, startCraftBot, truthLoaded, until, type CraftBot } from './craft-truth.ts';

const ON = E2E && process.env.FARM_ROUTE === '1';
const CASES = new Set((process.env.FARM_ROUTE_CASES ?? 'rim,big,take,none').split(','));
const RADIUS = process.env.FARM_ROUTE_RADIUS;
const F = FEET_Y;
const SOIL = F - 1;

function note(line: string): void {
  console.log(line);
  if (process.env.FARM_ROUTE_OUT) appendFileSync(process.env.FARM_ROUTE_OUT, `${line}\n`);
}

interface Crops {
  soilCounts: Record<string, number>;
  cropCounts: Record<string, number>;
}

/** truth:fill split into slabs along x (the server's fill limit). */
async function fill(b: CraftBot, a: Vec3, c: Vec3, block: string): Promise<void> {
  const x0 = Math.min(a.x, c.x);
  const x1 = Math.max(a.x, c.x);
  const per = Math.max(1, Math.floor(30_000 / ((Math.abs(c.y - a.y) + 1) * (Math.abs(c.z - a.z) + 1))));
  for (let x = x0; x <= x1; x += per) await truthLoaded(b.truth, 'fill', [x, a.y, a.z, Math.min(x1, x + per - 1), c.y, c.z, block]);
}

/** Flat ground round `c` (radius r): dirt, grass on top, air above (h high). */
async function flat(b: CraftBot, c: { x: number; z: number }, r: number, h = 4): Promise<void> {
  await fill(b, { x: c.x - r, y: F - 3, z: c.z - r }, { x: c.x + r, y: F - 2, z: c.z + r }, 'dirt');
  await fill(b, { x: c.x - r, y: SOIL, z: c.z - r }, { x: c.x + r, y: SOIL, z: c.z + r }, 'grass_block');
  await fill(b, { x: c.x - r, y: F, z: c.z - r }, { x: c.x + r, y: F + h, z: c.z + r }, 'air');
}

/** truth:field in pieces of at most 1 024 cells: empty farmland (moist) on x0..x0+w-1, z0..z0+d-1. */
async function farmland(b: CraftBot, x0: number, z0: number, w: number, d: number): Promise<void> {
  const rows = Math.max(1, Math.floor(1024 / w));
  for (let z = z0; z < z0 + d; z += rows) await truthLoaded(b.truth, 'field', [x0, SOIL, z, w, Math.min(rows, z0 + d - z), 'none', 0, 7]);
}

/** Soil and crop counts of a w x d field (pieces of at most 1 024 cells). */
async function crops(b: CraftBot, x0: number, z0: number, w: number, d: number): Promise<Crops> {
  const out: Crops = { soilCounts: {}, cropCounts: {} };
  const rows = Math.max(1, Math.floor(1024 / w));
  for (let z = z0; z < z0 + d; z += rows) {
    const r = await truthLoaded<Crops>(b.truth, 'crops', [x0, SOIL, z, w, Math.min(rows, z0 + d - z)]);
    for (const [k, v] of Object.entries(r.soilCounts)) out.soilCounts[k] = (out.soilCounts[k] ?? 0) + v;
    for (const [k, v] of Object.entries(r.cropCounts)) out.cropCounts[k] = (out.cropCounts[k] ?? 0) + v;
  }
  return out;
}

/** Hashes of the four strips round a field (rim out to 5, soil - 2 up to feet + 3): changed = something dug or built. */
async function ring(b: CraftBot, x0: number, z0: number, w: number, d: number): Promise<string[]> {
  const boxes: [Vec3, Vec3][] = [
    [{ x: x0 - 5, y: SOIL - 2, z: z0 - 5 }, { x: x0 + w + 4, y: F + 3, z: z0 - 1 }],
    [{ x: x0 - 5, y: SOIL - 2, z: z0 + d }, { x: x0 + w + 4, y: F + 3, z: z0 + d + 4 }],
    [{ x: x0 - 5, y: SOIL - 2, z: z0 }, { x: x0 - 1, y: F + 3, z: z0 + d - 1 }],
    [{ x: x0 + w, y: SOIL - 2, z: z0 }, { x: x0 + w + 4, y: F + 3, z: z0 + d - 1 }],
  ];
  const out: string[] = [];
  for (const [a, c] of boxes) out.push((await truthLoaded<{ hash: string }>(b.truth, 'checksum', [a.x, a.y, a.z, c.x, c.y, c.z])).hash);
  return out;
}

/** Teleport and wait for the chunks round the feet (a radius the view holds). */
async function tp(b: CraftBot, feet: Vec3, chunks = 1): Promise<void> {
  const mob = b.built.mobility!;
  await b.truth.tp(b.name, feet, 0, 0);
  await until(() => {
    const p = b.task.position();
    return p && hdist(p, feet) < 0.05 ? true : undefined;
  }, 10_000, 'the teleport', 50);
  await mob.loop.waitTicks(20);
  await mob.world.waitForChunks(chunks, { center: feet, timeoutMs: 20_000 });
}

interface Run {
  line: string;
  said: string[];
  s: number;
  firstPlantS: number | undefined;
  walked: number;
  farm: FarmTask;
  /** Farmland seen turning to dirt under or next to the bot: where, the bot's place and the farm's state then. */
  trampled: string[];
}

/** `!farm`, then until its end line: the lines it said, the time, the first planting, the blocks walked (sampled). */
async function farmRun(b: CraftBot, timeoutMs: number): Promise<Run> {
  const from = b.said.length;
  const farm = farmerOf(b.chat)!.farm;
  const t0 = Date.now();
  let firstPlantS: number | undefined;
  let walked = 0;
  let last = b.task.position();
  let done = false;
  const soil = new Set<string>();
  const trampled: string[] = [];
  const sampler = (async () => {
    while (!done) {
      const p = b.task.position();
      if (p && last) walked += hdist(p, last);
      // a trample: farmland round the feet turned to dirt (the bot's own view of the blocks)
      if (p) {
        const w = b.built.mobility!.world;
        for (let dx = -1; dx <= 1; dx++)
          for (let dz = -1; dz <= 1; dz++) {
            const q = { x: Math.floor(p.x) + dx, y: SOIL, z: Math.floor(p.z) + dz };
            const k = `${q.x},${q.z}`;
            const n = w.blockAt(q)?.name;
            if (n === 'farmland') soil.add(k);
            else if (n === 'dirt' && soil.has(k)) {
              soil.delete(k);
              trampled.push(`${q.x} ${q.z} (bot at ${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)}, ${farm.state}, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
            }
          }
      }
      last = p;
      if (firstPlantS === undefined && (farm.stats.startedAt ?? 0) >= t0 && farm.stats.planted > 0) firstPlantS = (Date.now() - t0) / 1000; // this run's stats (reset at its start)
      await sleep(100);
    }
  })();
  await b.command(RADIUS ? `!farm ${RADIUS}` : '!farm');
  let line: string;
  try {
    line = await b.reply((s) => /^farm: (done|out of \S+: |no seed|failed|stopped|\d+ empty farmland not planted)/.test(s), from, timeoutMs);
  } finally {
    done = true;
    await sampler;
  }
  return { line, said: b.said.slice(from), s: (Date.now() - t0) / 1000, firstPlantS, walked, farm, trampled };
}

function statsLine(r: Run): string {
  const s = r.farm.stats;
  return `${r.s.toFixed(1)} s, first planting ${r.firstPlantS?.toFixed(1) ?? '-'} s, walked ${r.walked.toFixed(0)} blocks, ${s.stands} stands (${s.routeStands} planned in ${s.routePasses} passes), ${s.planted} planted, ${s.harvested} harvested, ${s.trips} deposits (${JSON.stringify(s.deposited)}), takes ${JSON.stringify(s.taken)} in ${s.takeTrips} trips, ${s.walksRefused} walks refused, ${s.sunkStands} sunk stands, ${s.trampleRoutesRefused} trample routes refused, ${s.plantRejected} rejected`;
}

describe.skipIf(!ON)('@bds farm route: the field found whole, planned once, worked along its route (Track E14)', () => {
  const area = privateArea();
  let bot: CraftBot | undefined;

  beforeAll(async () => {
    await prepareServer();
    await craftCmd('gamerule', 'randomtickspeed', '0');
    bot = await startCraftBot('FarmRt', {}, { viewDistance: 3 });
    bot.settings.set('autoUnload', false);
  }, 120_000);

  afterAll(async () => {
    await craftCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
    if (bot) {
      await flat(bot, area, 60).catch(() => undefined);
      await bot.stop();
    }
    note(`[farm-route e2e] area cell ${area.cell}`);
  }, 180_000);

  it.skipIf(!CASES.has('rim'))('rim: a full inventory by a 9 x 9 round a water hole: says the deposit, stands off the field, plants all, digs and tramples nothing', async () => {
    const b = bot!;
    const x0 = area.x - 40;
    const z0 = area.z - 40;
    await tp(b, { x: x0 - 3.5, y: F, z: z0 + 4.5 });
    await flat(b, { x: x0 + 4, z: z0 + 4 }, 14);
    await farmland(b, x0, z0, 9, 9);
    // the water hole: 2 deep in the middle
    await fill(b, { x: x0 + 4, y: SOIL - 1, z: z0 + 4 }, { x: x0 + 4, y: SOIL, z: z0 + 4 }, 'water');
    // a fence along the west and north rims, a gap left at the north-west corner; the chest 3 west of the fence
    await fill(b, { x: x0 - 1, y: F, z: z0 }, { x: x0 - 1, y: F, z: z0 + 9 }, 'oak_fence');
    await fill(b, { x: x0, y: F, z: z0 - 1 }, { x: x0 + 9, y: F, z: z0 - 1 }, 'oak_fence');
    const chest = { x: x0 - 4, y: F, z: z0 + 4 };
    await truthLoaded(b.truth, 'fill', [chest.x, chest.y, chest.z, chest.x, chest.y, chest.z, 'chest']);
    await loadKit(b, [['carrot', 30 * 64], ['cobblestone', 6 * 64]]);
    await tp(b, { x: chest.x + 1.5, y: F, z: chest.z + 0.5 });
    const before = await ring(b, x0, z0, 9, 9);
    const r = await farmRun(b, 300_000);
    const c = await crops(b, x0, z0, 9, 9);
    const after = await ring(b, x0, z0, 9, 9);
    const box = await b.truth.box(chest);
    const first = r.farm.route?.stands[0];
    note(`rim: ${statsLine(r)}; first stand ${first ? `${first.x - x0} ${first.feet} ${first.z - z0} (field 0..8)` : '-'}; soil ${JSON.stringify(c.soilCounts)} crops ${JSON.stringify(c.cropCounts)}; chest ${JSON.stringify(box.counts)}; ring ${before.every((h, i) => h === after[i]) ? 'unchanged' : 'CHANGED'}\n  ${r.said.join('\n  ')}`);
    expect(r.said.some((s) => /^farm: inventory full, storing [\d ]+ carrot in the chest at .* first \(keeping [\d ]+ carrot to plant\)$/.test(s))).toBe(true);
    expect(r.said.some((s) => s.startsWith('farm: field of 80 farmland (9 x 9)'))).toBe(true);
    // the field before the deposit, the route after it (not the field again)
    expect(r.said.some((s) => /^farm: route of \d+ stands?, about \d+ (s|min); needs 80 carrot/.test(s))).toBe(true);
    expect(c.soilCounts.farmland).toBe(80);
    expect(c.cropCounts.carrots).toBe(80);
    expect(r.farm.stats.sunkStands).toBe(0);
    expect(before).toEqual(after);
    expect(r.line).toMatch(/^farm: done, nothing left to harvest or plant: 80 farmland, none empty/);
    expect(r.firstPlantS).toBeLessThan(30);
  }, 360_000);

  it.skipIf(!CASES.has('big'))('big: a 100 x 15 field with a water line and a path, partly out of view: the route against the greedy way', async () => {
    const b = bot!;
    const W = 100;
    const D = 15;
    const x0 = area.x - 50;
    const z0 = area.z + 8;
    const chest = { x: x0 - 3, y: F, z: z0 + 2 };
    const build = async (): Promise<void> => {
      await tp(b, { x: x0 + W / 2, y: F, z: z0 + D / 2 }, 1);
      await flat(b, { x: x0 + W / 2, z: z0 + D / 2 }, 56);
      await farmland(b, x0, z0, W, D);
      await fill(b, { x: x0, y: SOIL, z: z0 + 7 }, { x: x0 + W - 1, y: SOIL, z: z0 + 7 }, 'water');
      await fill(b, { x: x0 + 50, y: SOIL, z: z0 }, { x: x0 + 50, y: SOIL, z: z0 + D - 1 }, 'grass_path');
      // a fresh chest with 6 stacks of carrots: the field (1 386 cells) wants more than the 18 stacks carried
      await truthLoaded(b.truth, 'fill', [chest.x, chest.y, chest.z, chest.x, chest.y, chest.z, 'air']);
      await truthLoaded(b.truth, 'fill', [chest.x, chest.y, chest.z, chest.x, chest.y, chest.z, 'chest']);
      await b.truth.chestPut(chest, 'minecraft:carrot', 64, 6);
      await loadKit(b, [['carrot', 18 * 64], ['cobblestone', 18 * 64]]);
      // the bot by the chest at the west end; the east end 100 off (out of view: the server's radius was 5 chunks, not
      // the 3 asked for): far away first, so
      // the bot's own chunk store drops the field (it unloads past the server's publisher radius + 2 chunks), then back
      await tp(b, { x: x0 - 420, y: F, z: chest.z + 0.5 }, 1);
      await sleep(1500);
      await tp(b, { x: chest.x + 1.5, y: F, z: chest.z + 0.5 }, 1);
      await sleep(2000);
    };
    const cells = (W - 1) * (D - 1);
    const results: Record<string, Run & { c: Crops; dug: boolean }> = {};
    const modes = (process.env.FARM_ROUTE_MODES ?? 'route,greedy').split(',') as ('route' | 'greedy')[];
    for (const mode of modes) {
      await build();
      b.settings.set('farmRoute', mode === 'route');
      const unseen = (() => {
        const w = b.built.mobility!.world;
        let n = 0;
        for (let x = x0; x < x0 + W; x++) for (let z = z0; z < z0 + D; z++) if (!w.blockAt({ x, y: SOIL, z })) n++;
        return n;
      })();
      const before = await ring(b, x0, z0, W, D);
      const r = await farmRun(b, 1_200_000);
      await tp(b, { x: x0 + W / 2, y: F, z: z0 + D / 2 }, 1);
      const c = await crops(b, x0, z0, W, D);
      const after = await ring(b, x0, z0, W, D);
      results[mode] = { ...r, c, dug: !before.every((h, i) => h === after[i]) };
      note(`big ${mode}: ${unseen} of ${W * D} columns not in view at the start (the server's chunk radius ${b.built.mobility!.world.chunks.unloadDistance - 2}); ${statsLine(r)}; soil ${JSON.stringify(c.soilCounts)} crops ${JSON.stringify(c.cropCounts)}; trampled ${c.soilCounts.dirt ?? 0}${r.trampled.length ? ` [${r.trampled.join('; ')}]` : ''}; ring ${results[mode].dug ? 'CHANGED' : 'unchanged'}; end "${r.line}"\n  ${r.said.slice(0, 12).join('\n  ')}`);
      // stop the walker before the next build
      await b.command('!farm stop');
      await sleep(1000);
    }
    b.settings.set('farmRoute', true);
    const route = results.route!;
    expect(route.c.cropCounts.carrots).toBe(cells);
    expect(route.c.soilCounts.farmland).toBe(cells);
    expect(route.dug).toBe(false);
    expect(route.c.soilCounts.dirt ?? 0).toBe(0); // nothing trampled
    expect(route.farm.stats.fieldMoves).toBe(0);
    // the field as far as it is known at the start (its far end may be out of view), the route of what it knows
    expect(route.said.some((s) => /^farm: field of [\d ]+ farmland \(\d+ x \d+\)/.test(s))).toBe(true);
    expect(route.said.some((s) => /(^farm: |; )route of \d+ stands/.test(s))).toBe(true);
    expect(route.line).toMatch(/^farm: done, nothing left to harvest or plant/);
  }, 2_700_000);

  it.skipIf(!CASES.has('take'))('take: 16 carrots carried, 128 in the chest: the seed taken back, every cell planted', async () => {
    const b = bot!;
    const x0 = area.x + 24;
    const z0 = area.z - 40;
    await tp(b, { x: x0 - 3.5, y: F, z: z0 + 4.5 });
    await flat(b, { x: x0 + 4, z: z0 + 4 }, 14);
    await farmland(b, x0, z0, 9, 9);
    await fill(b, { x: x0 + 4, y: SOIL, z: z0 + 4 }, { x: x0 + 4, y: SOIL, z: z0 + 4 }, 'water');
    const chest = { x: x0 - 4, y: F, z: z0 + 4 };
    await truthLoaded(b.truth, 'fill', [chest.x, chest.y, chest.z, chest.x, chest.y, chest.z, 'chest']);
    await b.truth.chestPut(chest, 'minecraft:carrot', 64, 2);
    await loadKit(b, [['carrot', 16]]);
    await tp(b, { x: chest.x + 1.5, y: F, z: chest.z + 0.5 });
    const r = await farmRun(b, 300_000);
    const c = await crops(b, x0, z0, 9, 9);
    note(`take: ${statsLine(r)}; crops ${JSON.stringify(c.cropCounts)}\n  ${r.said.join('\n  ')}`);
    expect(c.cropCounts.carrots).toBe(80);
    expect(r.farm.stats.taken.carrot).toBeGreaterThanOrEqual(64);
    expect(r.line).toMatch(/^farm: done, nothing left to harvest or plant: 80 farmland, none empty; .*took [\d ]+ carrot/);
  }, 360_000);

  it.skipIf(!CASES.has('none'))('none: 10 carrots and none to take: the end line says what is left empty and why', async () => {
    const b = bot!;
    const x0 = area.x + 24;
    const z0 = area.z + 40;
    await tp(b, { x: x0 - 3.5, y: F, z: z0 + 4.5 });
    await flat(b, { x: x0 + 4, z: z0 + 4 }, 14);
    await farmland(b, x0, z0, 9, 9);
    await fill(b, { x: x0 + 4, y: SOIL, z: z0 + 4 }, { x: x0 + 4, y: SOIL, z: z0 + 4 }, 'water');
    const chest = { x: x0 - 4, y: F, z: z0 + 4 };
    await truthLoaded(b.truth, 'fill', [chest.x, chest.y, chest.z, chest.x, chest.y, chest.z, 'chest']);
    await loadKit(b, [['carrot', 10]]);
    await tp(b, { x: chest.x + 1.5, y: F, z: chest.z + 0.5 });
    const r = await farmRun(b, 300_000);
    note(`none: ${statsLine(r)}\n  ${r.said.join('\n  ')}`);
    expect(r.farm.stats.planted).toBe(10);
    expect(r.line).toMatch(/^farm: out of carrot: 70 empty farmland left \(none in the chest, (no home set|none at home.*)\)/);
  }, 360_000);
});
