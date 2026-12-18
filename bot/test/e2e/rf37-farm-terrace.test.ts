// e2e (tag @bds), Track RF37 (Realm check 36), docs/dev/farming.md "Trampling": the farm's walks never drop onto
// farmland. On the Realm one `!farm` run on the owner's terraced carrot field trampled 2 cells by planned drops of one
// terrace (a sweep's walk to a cell one terrace down: the drop's price put the goal past the walk's bound, but the goal
// was tested first), and the end line said `1 613 farmland, none empty` (one of the cells read grass_block after).
// On bds-home (flat, peaceful, truth pack, random ticks off): three terraces of farmland with ripe carrots, each 4 wide
// (x) and 12 deep (z), one block apart (T1 at the ground, T2 one up, T3 two up), walled on the west, east and north so
// that from T3 the short way down is a drop onto T2's farmland.
//   path     the south side open: the way down round the field's end (a drop onto the stone and the grass there) is
//            the long way. `!farm` from T3's north end: every cell harvested and planted, no farmland lost.
//   walled   the south side walled too: no way down but drops onto farmland. `!farm` works T3, leaves T1 and T2 and says
//            so; no farmland lost.
//   grass    one flat field, a hoe carried: a cell set to grass_block (a trampled cell as the Realm read it) once the
//            farm has seen the field: tilled and planted again, and the end line says so (before: missed).
// RF37_BEFORE=1: a run of the base source (the notes say `before`): walled and grass fail there; path may pass (a drop
// onto farmland tramples 1 in 4).
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF37_BEFORE === '1';
const W = 4;
const D = 12;

interface Soil {
  soil: string[];
  soilCounts: Record<string, number>;
}

describe.skipIf(!E2E)('@bds Track RF37: no drop onto farmland, the trampled cell tilled again', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const x0 = c.x - 6;
  const z0 = c.z - 6;
  /** each terrace's farmland layer (its soil y) and first x. */
  const T = [
    { x: x0, y: F - 1 },
    { x: x0 + W, y: F },
    { x: x0 + 2 * W, y: F + 1 },
  ] as const;
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  const soil = async (b: HomeBot, t: { x: number; y: number }, z = z0, d = D, w = W): Promise<Soil> => truthLoaded<Soil>(b.truth, 'crops', [t.x, t.y, z, w, d]);
  const lost = (s: Soil): number => s.soil.filter((n) => n !== 'farmland').length;

  /** the terraces with ripe carrots, walled; `path`: the south side open. */
  async function terraces(b: HomeBot, path: boolean): Promise<void> {
    await clearAreaHome(b.truth, c, 14, 6);
    await truthLoaded(b.truth, 'fill', [T[2].x, F, z0, T[2].x + W - 1, F, z0 + D - 1, 'dirt']);
    for (const t of T) await truthLoaded(b.truth, 'field', [t.x, t.y, z0, W, D, 'carrots', 7]);
    // walls 4 high: west of T1, east of T3, north; the south one only when walled
    await truthLoaded(b.truth, 'fill', [x0 - 1, F, z0 - 1, x0 - 1, F + 3, z0 + D, 'stone']);
    await truthLoaded(b.truth, 'fill', [x0 + 3 * W, F, z0 - 1, x0 + 3 * W, F + 3, z0 + D, 'stone']);
    await truthLoaded(b.truth, 'fill', [x0 - 1, F, z0 + D, x0 + 3 * W, F + 3, z0 + D, 'stone']);
    if (!path) await truthLoaded(b.truth, 'fill', [x0 - 1, F, z0 - 1, x0 + 3 * W, F + 3, z0 - 1, 'stone']);
    else {
      // the path round the field's end: stone level with T3 less one at its end, the grass beyond
      await truthLoaded(b.truth, 'fill', [T[2].x, F, z0 - 1, T[2].x + W - 1, F, z0 - 1, 'stone']);
      await truthLoaded(b.truth, 'fill', [x0, F, z0 - 2, x0 + 3 * W - 1, F + 3, z0 - 2, 'stone']); // (closed past the path)
    }
  }

  /** `!farm` from T3's north end; its end, its line, the soil after. */
  async function farm(b: HomeBot, label: string, timeoutMs: number) {
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'carrot', 16]);
    await teleport(b, { x: T[2].x + 1.5, y: T[2].y + 0.9375, z: z0 + D - 1.5 }); // on T3's farmland (its top: y + 0.9375)
    const w = b.built.mobility!.world;
    await until(() => (w.blockAt({ x: T[0].x + 1, y: T[0].y + 1, z: z0 + 1 })?.name === 'carrots' && w.blockAt({ x: T[2].x + 1, y: T[2].y, z: z0 + 1 })?.name === 'farmland' ? true : undefined), 15_000, 'the terraces in the world model');
    const n = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!farm');
    const proc = await until(() => b.processes.find('farm')[0] as FarmProcess | undefined, 20_000, 'farm process').catch((e: unknown) => {
      throw new Error(`${e instanceof Error ? e.message : String(e)}; said: ${b.said.slice(n).join(' | ')}`);
    });
    const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), timeoutMs))]);
    if (end === 'timeout') await b.command('!stop');
    const ms = Date.now() - t0;
    const line = proc.task.endLine();
    const soils = [];
    for (const t of T) soils.push(await soil(b, t));
    const drops = b.logs.slice(logFrom).filter((l) => /drops onto farmland|no walk to the stand|sweep of|passed over/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    notes.push(`${label}${BEFORE ? ' (before)' : ''}: ${end} in ${(ms / 1000).toFixed(1)} s: ${line}; farmland lost T1 ${lost(soils[0]!)}, T2 ${lost(soils[1]!)}, T3 ${lost(soils[2]!)} (of ${W * D} each); said: ${b.said.slice(n).join(' | ')}`);
    notes.push(...drops.slice(0, 12).map((l) => `  ${l}`));
    return { end, line, soils, said: b.said.slice(n), stats: proc.task.stats };
  }

  beforeAll(async () => {
    await prepareServer();
    await homeCmd('gamerule', 'randomtickspeed', '0');
    const b = await startHomeBot('Rf37Farm');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: x0 + 1.5, y: F, z: z0 - 3.5 });
    await b.truth.setHealth(b.name, 20);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearAreaHome(bot.truth, c, 14, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    await homeCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
    console.log(`[rf37-farm-terrace e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('path: the short way down is a drop onto farmland, the long one round the field\'s end: every cell worked, no farmland lost', async () => {
    const b = bot!;
    await terraces(b, true);
    const r = await farm(b, 'path', 420_000);
    expect(r.soils.map(lost)).toEqual([0, 0, 0]);
    expect(r.end).toBe('done');
    expect(r.stats.harvested).toBe(3 * W * D);
  }, 600_000);

  it('walled: no way down but drops onto farmland: T3 worked, T1 and T2 left and said, no farmland lost', async () => {
    const b = bot!;
    await terraces(b, false);
    const r = await farm(b, 'walled', 300_000);
    expect(r.soils.map(lost)).toEqual([0, 0, 0]);
    expect(r.end).toBe('done');
    expect(r.stats.harvested).toBeGreaterThanOrEqual(W * D);
    expect(r.line).toMatch(/farmland left: the only way to them drops onto farmland/);
    expect(r.said.some((l) => /the only way to the stand at .* drops onto farmland \(it would trample it\)/.test(l))).toBe(true);
  }, 600_000);

  it('grass: a cell of the field turned to grass during the run is tilled and planted again, and said (before: `none empty`)', async () => {
    const b = bot!;
    await clearAreaHome(b.truth, c, 14, 6);
    await truthLoaded(b.truth, 'field', [x0, F - 1, z0, 6, 6, 'carrots', 7]);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'carrot', 16]);
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
    await teleport(b, { x: x0 - 1.5, y: F, z: z0 + 2.5 });
    const w = b.built.mobility!.world;
    await until(() => (w.blockAt({ x: x0 + 5, y: F, z: z0 + 5 })?.name === 'carrots' ? true : undefined), 15_000, 'the field in the world model');
    const n = b.said.length;
    const logFrom = b.logs.length;
    await b.command('!farm');
    const proc = await until(() => b.processes.find('farm')[0] as FarmProcess | undefined, 10_000, 'farm process');
    // once the field is seen and a cell harvested: the far corner's cell trampled (grass, the crop gone)
    await until(() => (b.logs.slice(logFrom).some((l) => /farm: field of|harvest/.test(l)) && proc.task.stats.harvested > 0 ? true : undefined), 60_000, 'the field seen');
    const cell = { x: x0 + 5, y: F - 1, z: z0 + 5 };
    await truthLoaded(b.truth, 'fill', [cell.x, cell.y + 1, cell.z, cell.x, cell.y + 1, cell.z, 'air']);
    await truthLoaded(b.truth, 'fill', [cell.x, cell.y, cell.z, cell.x, cell.y, cell.z, 'grass_block']);
    const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 180_000))]);
    const line = proc.task.endLine();
    const s = await truthLoaded<Soil>(b.truth, 'crops', [cell.x, cell.y, cell.z, 1, 1]);
    notes.push(`grass${BEFORE ? ' (before)' : ''}: ${end}: ${line}; the cell ${s.soil[0]}; said: ${b.said.slice(n).join(' | ')}`);
    expect(end).not.toBe('timeout');
    expect(s.soil[0]).toBe('farmland');
    expect(line).toMatch(/\(1 trampled during the run, tilled and planted again\)/);
  }, 300_000);
});
