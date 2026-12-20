// e2e (tag @bds), Track RF51 (Realm check 47), docs/dev/farming.md "Terraced fields": the farm's walks that end
// `unreachable` without a segment. On the Realm a run on the terraced carrot field logged 35 `goto unreachable without
// a segment`, 33 of them a walk to the drops one terrace down (every way down a drop onto farmland): the drop sweep's
// walk, then the collect's to the same level, each memory its own, each walk planned two or three times (plain, digging
// the terrace up to 12 blocks, the falls that hurt).
// On bds-home (flat, peaceful, truth pack, random ticks off): Track RF38's field (terrace-field.ts: two terraces of the
// Realm check's field rebuilt block for block, every way down a drop onto farmland), both terraces ripe, `!farm` from
// T2 with a hoe and 16 carrots, RF51_RUNS runs (3): the walks that ended `unreachable`, the walks planned again with
// digging or a fall that hurts, the run's time, the end and that both terraces are harvested and planted.
// RF51_BEFORE=1: a run of the base source (the notes say `before`). Env: HOME_* (home-truth.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, homeCmd, prepareServer, privateArea, startHomeBot, teleport, until, type HomeBot } from './home-truth.ts';
import { FMIN, TerraceField } from './terrace-field.ts';

const BEFORE = process.env.RF51_BEFORE === '1';
const RUNS = Number(process.env.RF51_RUNS ?? 3);

describe.skipIf(!E2E)('@bds Track RF51: the farm\'s walks that end unreachable on a terraced field (bds-home)', () => {
  const area = privateArea();
  const tf = new TerraceField({ x: area.x - 8 - FMIN.x, y: -63 - FMIN.y, z: area.z - 10 - FMIN.z });
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  beforeAll(async () => {
    await prepareServer();
    await homeCmd('gamerule', 'randomtickspeed', '0');
    const b = await startHomeBot('Rf51Field');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    const { lo } = tf.box();
    await teleport(b, { x: lo.x + 8.5, y: -60, z: lo.z - 4.5 });
    await clearAreaHome(b.truth, { x: area.x, z: area.z }, 20, 16);
    await tf.sendAll(b, tf.buildLines());
    await teleport(b, tf.at(369.5, 69.9375, -38.5));
    await b.built.mobility!.loop.waitTicks(20);
    let bad = tf.differing(b);
    for (let round = 0; bad.length && round < 2; round++) {
      await tf.sendAll(b, bad.map((x) => x.line));
      await b.built.mobility!.loop.waitTicks(20);
      bad = tf.differing(b);
    }
    expect(bad.slice(0, 10).map((x) => x.text), `${bad.length} cells differ`).toEqual([]);
    await b.truth.setHealth(b.name, 20);
  }, 600_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await clearAreaHome(bot.truth, { x: area.x, z: area.z }, 20, 16).catch(() => undefined);
      await bot.stop();
    }
    await homeCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
    process.stdout.write(`[rf51-terrace e2e${BEFORE ? ' before' : ''}] BDS ${E2E_VERSION}, area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}\n`);
  }, 300_000);

  it('farm: `!farm` on both terraces ripe: the walks that end unreachable (before: the sweep\'s and the collect\'s to each level, two or three plans each)', async () => {
    const b = bot!;
    const ripe = (): string[] =>
      tf.farmland.flatMap((k) => {
        const [x, y, z] = k.split(',').map(Number) as [number, number, number];
        const p = tf.at(x, y, z);
        return [`setblock ${p.x} ${p.y} ${p.z} farmland ["moisturized_amount"=7]`, `setblock ${p.x} ${p.y + 1} ${p.z} carrots ["growth"=7]`];
      });
    const runs: { end: string; s: number; unreachable: number; planned: number; harvested: number; left: number }[] = [];
    for (let run = 0; run < RUNS; run++) {
      await b.truth.ok('clear', [b.name]);
      await b.truth.ok('kill', ['@e[type=item]']).catch(() => undefined);
      await tf.sendAll(b, ripe());
      await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
      await b.truth.ok('give', [b.name, 'carrot', 16]);
      await teleport(b, tf.at(369.5, 69.9375, -38.5));
      await b.built.mobility!.loop.waitTicks(20);
      const logFrom = b.logs.length;
      const t0 = Date.now();
      await b.command('!farm');
      const proc = await until(() => b.processes.find('farm')[0] as FarmProcess | undefined, 20_000, 'farm process');
      const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 400_000))]);
      if (end === 'timeout') await b.command('!stop');
      const s = (Date.now() - t0) / 1000;
      await b.built.mobility!.loop.waitTicks(20);
      const logs = b.logs.slice(logFrom).map((l) => l.replace(/^\S+ \w+ /, ''));
      const un = logs.filter((l) => l.includes('goto unreachable without a segment'));
      const planned = logs.filter((l) => /no way without digging|no way without a fall that hurts/.test(l)).length;
      const after = await tf.terraces(b);
      const left = after.filter((c) => tf.farmland.includes(`${c.p.x},${c.p.y},${c.p.z}`) && (c.soil !== 'farmland' || c.crop !== 'carrots' || c.growth >= 7)).length;
      const r = { end: String(end), s, unreachable: un.length, planned, harvested: proc.task.stats.harvested, left };
      runs.push(r);
      notes.push(`farm${BEFORE ? ' (before)' : ''} run ${run + 1}: ${r.end} in ${s.toFixed(1)} s; unreachable ${r.unreachable}, plans with digging or a hurting fall ${r.planned}; harvested ${r.harvested}, cells not done ${r.left}; ${proc.task.endLine()}`);
      notes.push(...un.slice(0, 6).map((l) => `  ${l.slice(0, 220)}`));
      notes.push(...logs.filter((l) => /passed over|reaches its cells|sweep of/.test(l)).slice(0, 6).map((l) => `  ${l.slice(0, 220)}`));
    }
    const sum = (k: 'unreachable' | 's' | 'planned') => runs.reduce((a, r) => a + r[k], 0);
    notes.push(`farm${BEFORE ? ' (before)' : ''}: ${runs.length} runs, unreachable ${sum('unreachable')} (${(sum('unreachable') / runs.length).toFixed(1)} a run), plans with digging or a hurting fall ${sum('planned')}, ${(sum('s') / runs.length).toFixed(1)} s a run`);
    for (const r of runs) {
      expect(r.end).toBe('done');
      expect(r.left).toBe(0);
    }
  }, 1_800_000);
});
