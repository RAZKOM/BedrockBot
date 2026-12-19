// e2e (tag @bds), Track RF43 (Realm check 40), docs/dev/farming.md "Following the field" and "Trampling": a farm run on a field
// that ripens as it is worked, a full chest, and farmland trampled by a mob. On the Realm `!farm 8` on a field of 1 611
// farmland made 16 passes in 38 minutes and never ended (each pass harvested the crops ripened since the one before),
// a run stopped after three deposit failures in a row (the field's double chest full, half by half, then a chest with no
// way to it: `I can't find a way of 93 blocks or less to the chest at ...`), and 11 of 17 cells tilled again had no
// `walk: trampled` line. On bds-home (flat, peaceful, truth pack):
//   ripen  an 8 x 16 field of carrots, every other row ripe, the others at growth 3, water under glass along both long
//          sides, randomtickspeed 60 (crops ripen during the run): `!farm` ends `done` in one pass, each ripe crop
//          harvested once, the end line says how many ripened during the run. On 9435b5cc the run goes on pass after
//          pass and is stopped at 300 s.
//   full   a 9 x 5 field of ripe carrots, 34 stacks of carrots carried; a double chest 8 off with room for 63 carrots,
//          a chest 10 off in a stone room with no door, an open chest 16 off: the double chest is said full and dropped
//          with its other half, the walled one dropped, the harvest goes to the open one, the run `done`. On 9435b5cc the
//          run fails `deposit failed 3 times in a row` with the walled chest's no-way line.
//   mob    an 8 x 8 field, every other row ripe, the others young, randomtickspeed 0: once the run has harvested, a pig
//          is summoned 3 over a young crop away from the bot, until one lands and tramples its cell (up to 8 tries): the
//          run logs `trampled by a pig`, tills and plants the cell, and the end line counts it `by a mob`. On 9435b5cc no
//          line names the pig and the end line says `trampled during the run` alone.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1, RF43_CASES=ripen,full,mob,
// RF43_BEFORE=1 (the old code's run: the expectations of 9435b5cc), RF43_NOTES=<file>.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF43_BEFORE === '1';
const OUT = process.env.RF43_NOTES;
const CASES = (process.env.RF43_CASES ?? 'ripen,full,mob').split(',');
const want = (c: string): boolean => CASES.includes(c);

interface Crops {
  soil: string[];
  crop: (string | null)[];
  growth: number[];
  soilCounts: Record<string, number>;
}

describe.skipIf(!E2E)('@bds Track RF43: a farm run on a field that ripens, a full chest, a mob\'s trample', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const notes: string[] = [];
  const note = (s: string): void => {
    notes.push(s);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${s}\n`);
  };
  let bot: HomeBot | undefined;
  const seen = new Set<unknown>();

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf43Farm');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z - 6.5 });
    await b.truth.setHealth(b.name, 20);
  }, 180_000);

  afterAll(async () => {
    await homeCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
    if (bot) {
      await homeCmd('kill', `@e[type=pig,x=${c.x},y=${F},z=${c.z},r=40]`).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 26, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf43-farm e2e] area cell ${area.cell} (${area.x}, ${area.z})${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}`);
  }, 120_000);

  /** `!farm` and its process (a new one). */
  async function farm(b: HomeBot): Promise<FarmProcess> {
    await b.command('!farm');
    const proc = await until(() => (b.processes.find('farm') as FarmProcess[]).find((p) => !seen.has(p)), 10_000, 'farm process');
    seen.add(proc);
    return proc;
  }

  const farmLines = (b: HomeBot, from: number, re: RegExp): string[] => b.logs.slice(from).filter((l) => re.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));

  it.skipIf(!want('ripen'))('ripen: a field that ripens as it is worked: one pass, `done`, each ripe crop harvested once (before: pass after pass)', async () => {
    const b = bot!;
    const x0 = c.x - 4;
    const z0 = c.z - 8;
    await clearAreaHome(b.truth, c, 26, 6);
    await homeCmd('gamerule', 'randomtickspeed', '0');
    // the field: 8 x 16, rows by z, even rows ripe; water under glass on both long sides (every cell within 4 of it)
    for (let r = 0; r < 16; r++) await truthLoaded(b.truth, 'field', [x0, F - 1, z0 + r, 8, 1, 'carrots', r % 2 === 0 ? 7 : 3]);
    for (const x of [x0 - 1, x0 + 8]) {
      await truthLoaded(b.truth, 'fill', [x, F - 1, z0, x, F - 1, z0 + 15, 'water']);
      await truthLoaded(b.truth, 'fill', [x, F, z0, x, F, z0 + 15, 'glass']);
    }
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
    await teleport(b, { x: c.x + 0.5, y: F, z: z0 - 1.5 });
    const w = b.built.mobility!.world;
    await until(() => (w.blockAt({ x: x0 + 7, y: F, z: z0 + 15 })?.name === 'carrots' ? true : undefined), 15_000, 'the field in the world model');
    const start = await truthLoaded<Crops>(b.truth, 'crops', [x0, F - 1, z0, 8, 16]);
    const ripe = start.growth.filter((g) => g >= 7).length;
    await homeCmd('gamerule', 'randomtickspeed', '60');
    const n = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    const proc = await farm(b);
    const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 300_000))]);
    if (end === 'timeout') await b.command('!stop');
    await homeCmd('gamerule', 'randomtickspeed', '0');
    const s = proc.task.stats;
    const line = proc.task.endLine();
    const after = await truthLoaded<Crops>(b.truth, 'crops', [x0, F - 1, z0, 8, 16]);
    note(`ripen: ${end} in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${ripe} ripe at the start; passes ${s.routePasses}, harvested ${s.harvested}, planted ${s.planted}: ${line}; the field after ${JSON.stringify(after.soilCounts)}, ${after.growth.filter((g) => g >= 7).length} ripe, ${after.crop.filter((x) => !x).length} empty; first reply: ${b.said.slice(n, n + 1).join('')}; ${farmLines(b, logFrom, /farm: (route|pass|done|turned to dirt)/).slice(-6).join(' | ')}`);
    if (BEFORE) {
      expect(end).toBe('timeout');
      return;
    }
    expect(end).toBe('done');
    expect(s.routePasses).toBeLessThanOrEqual(3);
    expect(s.harvested).toBeGreaterThanOrEqual(ripe);
    expect(s.harvested).toBeLessThan(ripe + 20); // (what ripened between the truth's read and the run's first look)
    expect(line).toMatch(/^farm: done, every cell worked once: 128 farmland, none empty(?: \([^)]*\))?; \d+ ripened during the run, left for the next one; /);
    expect(after.crop.filter((x) => !x)).toHaveLength(0);
  }, 400_000);

  it.skipIf(!want('full'))('full: a full double chest is said full and dropped with its other half, the walled chest dropped, the open one takes the harvest (before: stopped after 3 failures)', async () => {
    const b = bot!;
    const A = { x: c.x + 8, y: F, z: c.z };
    const A2 = { x: c.x + 8, y: F, z: c.z + 1 };
    const C = { x: c.x - 10, y: F, z: c.z };
    const D = { x: c.x, y: F, z: c.z + 16 };
    await clearAreaHome(b.truth, c, 26, 6);
    await homeCmd('gamerule', 'randomtickspeed', '0');
    await truthLoaded(b.truth, 'field', [c.x - 4, F - 1, c.z - 2, 9, 5, 'carrots', 7]);
    // chest C in a room with no door (11 x 11, walls 5 high), chest D in the open
    await truthLoaded(b.truth, 'fill', [C.x - 5, F, C.z - 5, C.x + 5, F + 4, C.z + 5, 'stone']);
    await truthLoaded(b.truth, 'fill', [C.x - 4, F, C.z - 4, C.x + 4, F + 4, C.z + 4, 'air']);
    await truthLoaded(b.truth, 'set', [C.x, C.y, C.z, 'chest']);
    await truthLoaded(b.truth, 'set', [D.x, D.y, D.z, 'chest']);
    // the double chest: two halves placed by the bot from the same side (they pair), then filled but for 63 carrots
    await b.truth.ok('clear', [b.name]);
    await teleport(b, { x: A.x - 2.5, y: F, z: A.z + 0.5 });
    await b.truth.ok('give', [b.name, 'chest', 2]);
    const mob = b.built.mobility!;
    await until(() => (mob.world.inventory.count('chest') >= 2 ? true : undefined), 10_000, '2 chests in the inventory');
    for (const p of [A, A2]) {
      const r = await mob.skills.place(p, { item: 'chest', face: 'up' });
      if (!r.ok) throw new Error(`placing the double chest half at ${p.x} ${p.y} ${p.z}: ${r.reason}`);
    }
    await b.truth.chestPut(A, 'carrot', 1);
    await b.truth.chestPut(A, 'stone', 64, 'all');
    const a0 = await b.truth.box(A);
    expect(a0.size).toBe(54);
    expect(a0.free).toBe(0);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'carrot', 34 * 64]);
    await teleport(b, { x: c.x + 5.5, y: F, z: c.z + 0.5 });
    await until(() => (mob.world.inventory.freeSlots().length <= 2 && mob.world.blockAt(D)?.name === 'chest' && mob.world.blockAt(C)?.name === 'chest' ? true : undefined), 15_000, 'the carrots carried and the chests in the world model');
    const n = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    const proc = await farm(b);
    const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 240_000))]);
    if (end === 'timeout') await b.command('!stop');
    const line = proc.task.endLine();
    const a = await b.truth.box(A);
    const cc = await b.truth.box(C);
    const d = await b.truth.box(D);
    const lines = farmLines(b, logFrom, /farm: (using the chest|not the chest|goto chest|deposited|inventory full|stopped|failed|done)/);
    note(`full: ${end} in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${line}; the double chest ${JSON.stringify(a.counts)}, walled ${JSON.stringify(cc.counts)}, open ${JSON.stringify(d.counts)}; said: ${b.said.slice(n).join(' | ')}`);
    notes.push(...lines.map((l) => `  ${l}`));
    if (BEFORE) {
      expect(end).toBe('failed');
      expect(d.counts.carrot ?? 0).toBe(0);
      return;
    }
    expect(end).toBe('done');
    expect(a.counts.carrot).toBe(64);
    expect(d.counts.carrot ?? 0).toBeGreaterThanOrEqual(20 * 64);
    expect(cc.total).toBe(0);
    expect(b.said.slice(n).some((l) => /^farm: inventory full, stored 63 carrot in the chest at .* it is full now \([\d ]+ carrot still carried\)$/.test(l))).toBe(true);
    expect(lines.some((l) => new RegExp(`^farm: not the chest at ${A.x} ${A.y} (${A.z}|${A2.z}) \\(nor its other half at ${A.x} ${A.y} (${A.z}|${A2.z})\\) \\(full\\)`).test(l))).toBe(true);
    expect(lines).toContain(`farm: not the chest at ${C.x} ${C.y} ${C.z} (no way to it): the next deposit goes to another one`);
  }, 300_000);

  it.skipIf(!want('mob'))('mob: a pig drops onto a young crop away from the bot: the run says it, tills and plants the cell, the end line counts it by a mob (before: no line)', async () => {
    const b = bot!;
    const x0 = c.x - 4;
    const z0 = c.z - 4;
    await clearAreaHome(b.truth, c, 26, 6);
    await homeCmd('gamerule', 'randomtickspeed', '0');
    for (let r = 0; r < 8; r++) await truthLoaded(b.truth, 'field', [x0, F - 1, z0 + r, 8, 1, 'carrots', r % 2 === 0 ? 7 : 2]);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
    await b.truth.ok('give', [b.name, 'carrot', 16]);
    await teleport(b, { x: x0 - 1.5, y: F, z: z0 + 0.5 });
    const w = b.built.mobility!.world;
    await until(() => (w.blockAt({ x: x0 + 7, y: F, z: z0 + 7 })?.name === 'carrots' ? true : undefined), 15_000, 'the field in the world model');
    const logFrom = b.logs.length;
    const t0 = Date.now();
    const proc = await farm(b);
    await until(() => (proc.task.stats.harvested >= 4 ? true : undefined), 60_000, 'the first harvests', 100);
    // young cells (odd rows) farthest from the bot first
    const body = (): { x: number; z: number } => w.self.pos;
    const young: { x: number; z: number }[] = [];
    for (let r = 1; r < 8; r += 2) for (let x = 0; x < 8; x++) young.push({ x: x0 + x, z: z0 + r });
    const hit: { x: number; z: number }[] = [];
    for (let i = 0; i < 8 && !hit.length; i++) {
      const p = body();
      const far = young.filter((q) => w.blockAt({ x: q.x, y: F, z: q.z })?.name === 'carrots').sort((q, u) => Math.hypot(u.x - p.x, u.z - p.z) - Math.hypot(q.x - p.x, q.z - p.z))[0];
      if (!far) break;
      young.splice(young.indexOf(far), 1);
      await homeCmd('summon', 'pig', `${far.x + 0.5}`, `${F + 3}`, `${far.z + 0.5}`);
      await new Promise((r) => setTimeout(r, 2_500));
      const s = await truthLoaded<Crops>(b.truth, 'crops', [far.x, F - 1, far.z, 1, 1]);
      if (s.soil[0] !== 'farmland') hit.push(far);
      await homeCmd('kill', `@e[type=pig,x=${c.x},y=${F},z=${c.z},r=40]`);
    }
    const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 180_000))]);
    if (end === 'timeout') await b.command('!stop');
    const line = proc.task.endLine();
    const lines = farmLines(b, logFrom, /turned to dirt|walk: trampled|back to it/);
    const cells = await Promise.all(hit.map((q) => truthLoaded<Crops>(b.truth, 'crops', [q.x, F - 1, q.z, 1, 1])));
    note(`mob: ${end} in ${((Date.now() - t0) / 1000).toFixed(1)} s, ${hit.length ? `trampled ${hit.map((q) => `${q.x} ${F - 1} ${q.z}`).join(', ')}` : 'no pig trampled'}: ${line}; the cells after ${cells.map((x) => `${x.soil[0]} ${x.crop[0]}`).join(', ')}; ${lines.join(' | ')}`);
    expect(hit.length, 'a pig trampled a cell').toBe(1);
    const q = hit[0]!;
    expect(end).toBe('done');
    expect(cells[0]!.soil[0]).toBe('farmland');
    expect(cells[0]!.crop[0]).toBe('carrots');
    if (BEFORE) {
      expect(lines.some((l) => l.includes('pig'))).toBe(false);
      return;
    }
    expect(lines.some((l) => l.startsWith(`farm: the farmland at ${q.x} ${F - 1} ${q.z} turned to dirt: trampled by a pig; I till and plant it again`))).toBe(true);
    expect(line).toMatch(/\(1 trampled during the run, tilled and planted again: 1 by a mob\)/);
  }, 300_000);
});
