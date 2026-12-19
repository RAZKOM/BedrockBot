// e2e (tag @bds), Track RF41 (Realm check 39), docs/dev/farming.md "Trampling": a cell trampled after the farm's end
// check. On the Realm one `!farm` run left 385 71 -28 as dirt with its carrot gone: the walk to the chest with the seeds
// left over (after the end line was made) stepped down a terrace onto the cell beside it, and the end line said
// `1 611 farmland, none empty`. On bds-home (flat, peaceful, truth pack, random ticks off): a 6 x 6 field of ripe carrots,
// a chest 9 blocks east of it, a hoe and 160 carrots carried, autoUnload on (the stash of the seeds left goes there).
//   late   once the run is on its way to the chest after the field is done, the field's far corner cell is set to dirt
//          with its crop gone (the Realm's trample stood in for): the run goes back, tills and plants it, and the end
//          line is true. On e27ca631 the cell stays dirt and the end line says `none empty`.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1, RF41_RUNS (1),
// RF41_NOTES=<file>.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const RUNS = Number(process.env.RF41_RUNS ?? 1);
const OUT = process.env.RF41_NOTES;

interface Soil {
  soil: string[];
}

describe.skipIf(!E2E)('@bds Track RF41: a cell trampled after the farm\'s end check', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const x0 = c.x - 3;
  const z0 = c.z - 3;
  const chest = { x: x0 + 14, y: F, z: z0 + 2 };
  const notes: string[] = [];
  const note = (s: string): void => {
    notes.push(s);
    if (OUT) appendFileSync(OUT, `${new Date().toISOString()} ${s}\n`);
  };
  let bot: HomeBot | undefined;
  const seen = new Set<unknown>();

  beforeAll(async () => {
    await prepareServer();
    await homeCmd('gamerule', 'randomtickspeed', '0');
    const b = await startHomeBot('Rf41Farm');
    bot = b;
    await teleport(b, { x: x0 - 1.5, y: F, z: z0 + 2.5 });
    await b.truth.setHealth(b.name, 20);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearAreaHome(bot.truth, c, 20, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    await homeCmd('gamerule', 'randomtickspeed', '1').catch(() => undefined);
    console.log(`[rf41-farm e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('late: a cell trampled on the walk to the chest after the end check is tilled and planted again, the end line true (before: dirt and `none empty`)', async () => {
    const b = bot!;
    for (let run = 1; run <= RUNS; run++) {
      await clearAreaHome(b.truth, c, 20, 6);
      await truthLoaded(b.truth, 'field', [x0, F - 1, z0, 6, 6, 'carrots', 7]);
      await homeCmd('setblock', String(chest.x), String(chest.y), String(chest.z), 'chest');
      await b.truth.ok('clear', [b.name]);
      // (three stacks of carrots: the run ends with more than the field wants, and stores the rest)
      await b.truth.ok('give', [b.name, 'carrot', 160]);
      await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
      await teleport(b, { x: x0 - 1.5, y: F, z: z0 + 2.5 });
      const w = b.built.mobility!.world;
      await until(() => (w.blockAt({ x: x0 + 5, y: F, z: z0 + 5 })?.name === 'carrots' && w.blockAt(chest)?.name === 'chest' ? true : undefined), 15_000, 'the field and the chest in the world model');
      const n = b.said.length;
      const logFrom = b.logs.length;
      const t0 = Date.now();
      await b.command('!farm');
      const proc = await until(() => (b.processes.find('farm') as FarmProcess[]).find((p) => !seen.has(p)), 10_000, 'farm process');
      seen.add(proc);
      // the field done (every cell harvested and planted) and the run on its way to the chest: the farthest corner from
      // the chest trampled (dirt, the crop gone)
      let ended = false;
      void proc.result.then(() => (ended = true));
      const states: string[] = [];
      try {
        await until(() => {
          const st = `${proc.task.state} ${proc.task.stats.harvested}/${proc.task.stats.planted}`;
          if (states.at(-1) !== st) states.push(st);
          return (proc.task.stats.planted >= 36 && proc.task.state === 'to_chest') || ended ? true : undefined;
        }, 150_000, 'the walk to the chest after the field', 50);
      } finally {
        if (ended || proc.task.state !== 'to_chest') note(`late ${run}: no walk to the chest seen (${ended ? 'the run ended' : 'timeout'}); states ${states.join(', ')}; ${b.logs.slice(logFrom).filter((l) => l.includes('farm')).slice(-25).map((l) => l.replace(/^\S+ \w+ /, '')).join(' | ')}`);
      }
      expect(ended, 'the run went on to the chest').toBe(false);
      const cell = { x: x0, y: F - 1, z: z0 + 5 };
      const tTrample = Date.now();
      await truthLoaded(b.truth, 'fill', [cell.x, cell.y + 1, cell.z, cell.x, cell.y + 1, cell.z, 'air']);
      await truthLoaded(b.truth, 'fill', [cell.x, cell.y, cell.z, cell.x, cell.y, cell.z, 'dirt']);
      const set = (await truthLoaded<Soil>(b.truth, 'crops', [cell.x, cell.y, cell.z, 1, 1])).soil[0];
      const stateAt = `${proc.task.state} ${proc.task.stats.harvested}/${proc.task.stats.planted}`;
      const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 120_000))]);
      if (end === 'timeout') await b.command('!stop');
      const line = proc.task.endLine();
      const s = await truthLoaded<Soil>(b.truth, 'crops', [cell.x, cell.y, cell.z, 1, 1]);
      const above = w.blockAt({ x: cell.x, y: cell.y + 1, z: cell.z })?.name;
      const lines = b.logs.slice(logFrom).filter((l) => /end check|back to it|stash|seeds left|using the chest/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
      note(`late ${run}: ${end} in ${((Date.now() - t0) / 1000).toFixed(1)} s (the trample ${((tTrample - t0) / 1000).toFixed(1)} s in, the farm ${stateAt}, the cell read back ${set}): ${line}; the cell ${s.soil[0]} with ${above}; ${lines.join(' | ')}; said: ${b.said.slice(n).join(' | ')}`);
      expect(end).not.toBe('timeout');
      expect(s.soil[0]).toBe('farmland');
      expect(above).toBe('carrots');
      expect(line).toMatch(/none empty/);
      expect(b.logs.slice(logFrom).some((l) => l.includes(`since the end check (${cell.x} ${cell.y} ${cell.z}): back to it`))).toBe(true);
    }
  }, 600_000);
});
