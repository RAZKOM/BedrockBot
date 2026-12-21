// e2e (tag @bds), Track RF61 (Realm check 57). On bds-home through the build harness (build-truth.ts:
// BUILD_BDS_PORT=19196 BUILD_BDS_CONTAINER=bds-home; flat, peaceful, the truth pack, the bot op'd by prepareServer), one
// bot in its own area, autoUnload on (the home chore's unload runs as on the Realm).
//   keep: a chest of 256 dirt 3 south of home, a chest of coal and one of oak logs by it. The bot carries 51 dirt of its
//     own and 7 other stacks: 8 stacks due, under the chore's bar (more than AUTO_UNLOAD_STACKS 8), as on the Realm
//     before the get. `!get dirt 192` takes from home: on ac057358 the take set no keep (a take from home is no `!get`
//     job), the 192 made the unload due and it stored every stack and all the dirt but the reserve within seconds (Realm
//     17:57: 203 dirt); now the 192 count for no unload and stay. Then 2 more stacks make an unload due while the keep
//     runs: the chore stores the other stacks and the bot's own dirt over its reserve, the 192 stay carried.
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), RF61_NOTES=<file> (the notes written
// there too: vitest keeps a passed test's console to itself).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { homeControlOf } from '../../src/chat/commands-home.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { buildCmd, clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

const F = FEET_Y;
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
/** the bot's other stacks before the get: with its own dirt over the reserve, 8 stacks due (the bar is more than 8). */
const OTHERS = [['coal', 7], ['oak_log', 3], ['iron_ingot', 5], ['gold_ingot', 4], ['redstone', 9], ['lapis_lazuli', 6], ['quartz', 12]] as const;
/** given while the keep runs: 10 stacks, an unload due. */
const MORE = [['flint', 2], ['string', 4]] as const;

describe.skipIf(!E2E)("@bds Track RF61: a `!get`'s count stays carried through the chore's unload", () => {
  const area = privateArea();
  const home = { x: area.x, y: F, z: area.z };
  const DIRT = { x: home.x + 2, y: F, z: home.z + 3 };
  const COAL = { x: home.x - 2, y: F, z: home.z + 3 };
  const LOGS = { x: home.x, y: F, z: home.z + 4 };
  const tmp = mkdtempSync(join(tmpdir(), 'rf61-e2e-'));
  const notes: string[] = [];
  const say = (m: string): void => {
    notes.push(m);
    console.log(`rf61: ${m}`);
  };
  let bot: BuildBot | undefined;

  const slot = (p: Vec3, i: number, item: string, n: number): Promise<void> => buildCmd('replaceitem', 'block', String(p.x), String(p.y), String(p.z), 'slot.container', String(i), item, String(n));

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Rf61', join(tmp, 'builds'), { home }, { settings: { autoUnload: true, autoMend: false, autoFly: false, buildResume: false, protectRadius: 8 } });
    await teleport(bot, centre(home));
    await clearArea(bot.truth, home, 24, 12);
    await sleep(1500);
    for (const p of [DIRT, COAL, LOGS]) {
      await truthLoaded(bot.truth, 'set', [p.x, p.y, p.z, 'chest']);
      await sleep(300);
    }
    for (let i = 0; i < 4; i++) await slot(DIRT, i, 'dirt', 64);
    await slot(COAL, 0, 'coal', 10);
    await slot(LOGS, 0, 'oak_log', 10);
    await sleep(1000);
  }, 600_000);

  afterAll(async () => {
    await bot?.stop();
    rmSync(tmp, { recursive: true, force: true });
    for (const n of notes) console.log(`rf61 note: ${n}`);
    if (process.env.RF61_NOTES) writeFileSync(process.env.RF61_NOTES, notes.map((n) => `${n}\n`).join(''));
  });

  it("keep: `!get dirt 192` makes no unload due and the 192 stay; with more stacks due the chore stores them and the bot's own dirt, not the 192", async () => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    const logs = (from: number): string[] => b.logs.slice(from).filter((l) => /unload: unloaded|home chore: unload|process: home-chore/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    await b.truth.ok('clear', [b.name]);
    for (const [item, n] of [['dirt', 51], ...OTHERS] as const) await b.truth.ok('give', [b.name, item, n]);
    await teleport(b, centre(home));
    await until(() => (inv.count('dirt') === 51 && OTHERS.every(([n, c]) => inv.count(n) === c) ? true : undefined), 10_000, 'the items');
    await homeControlOf(b.task)!.logistics.scan(() => false, { force: true, only: [DIRT, COAL, LOGS] });
    await sleep(5000);
    const load0 = homeControlOf(b.task)!.logistics.load();
    say(`keep: before the get ${JSON.stringify(load0)}, dirt ${inv.count('dirt')}, others ${OTHERS.map(([n]) => inv.count(n)).reduce((a, x) => a + x, 0)}`);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!get dirt 192');
    const took = await b.reply((x) => x.startsWith('get dirt: '), from, 120_000);
    say(`keep: ${((Date.now() - t0) / 1000).toFixed(1)} s: ${b.said.slice(from).join(' || ')}`);
    expect(took).toMatch(/took 192 dirt/);
    // the chore's look after the get (on the Realm its unload ran 0.7 s after the take)
    await sleep(20_000);
    const dirt1 = inv.count('dirt');
    say(`keep: 20 s after the take: dirt ${dirt1}, others ${OTHERS.map(([n]) => inv.count(n)).reduce((a, x) => a + x, 0)}, load ${JSON.stringify(homeControlOf(b.task)!.logistics.load())}; ${logs(logFrom).join(' || ')}`);
    expect(dirt1).toBeGreaterThanOrEqual(192);
    // more stacks: an unload due while the keep runs
    const moreFrom = b.logs.length;
    for (const [item, n] of MORE) await b.truth.ok('give', [b.name, item, n]);
    const stored = await until(() => ([...OTHERS, ...MORE].every(([n]) => inv.count(n) === 0) ? true : undefined), 60_000, 'the unload of the other stacks').catch(() => false);
    await sleep(3000);
    const dirt2 = inv.count('dirt');
    say(`keep: after the unload due (${((Date.now() - t0) / 1000).toFixed(1)} s): dirt ${dirt2}, others ${[...OTHERS, ...MORE].map(([n]) => inv.count(n)).reduce((a, x) => a + x, 0)}; ${logs(moreFrom).join(' || ')}`);
    expect(stored, 'the chore unloaded the other stacks').toBe(true);
    expect(dirt2).toBeGreaterThanOrEqual(192);
    expect(dirt2).toBeLessThan(243); // the bot's own surplus over the throwaway reserve stored
    const chest = await truthLoaded<{ counts?: Record<string, number> }>(b.truth, 'container', [DIRT.x, DIRT.y, DIRT.z]).catch(() => undefined);
    say(`keep: the dirt chest holds ${JSON.stringify(chest?.counts)}`);
  }, 600_000);
});
