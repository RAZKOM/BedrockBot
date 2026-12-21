// e2e (tag @bds), Track RF62 (Realm check 58). On bds-home through the build harness (build-truth.ts:
// BUILD_BDS_PORT=19196 BUILD_BDS_CONTAINER=bds-home; flat, peaceful, the truth pack, the bot op'd by prepareServer), one
// bot in its own area, autoFly off.
//   far: the bot 400 blocks from home. `!eggs` (no chicken near) ends and a food trip home is asked
//     (pve.returnHome('food'), as the food chore and `!breed` ask it): no walk home, the line that home is too far said
//     once. Before: `eggs: returning home` and a walk of 400 blocks (on the Realm `!breed` and `!eggs` set off home from
//     the demo base 20 000 blocks out).
//   cook: home inside a house of oak planks 7 x 7 (its door east), the bot by home carrying 8 raw beef, 4 coal, a
//     furnace and a stone pickaxe. `!cook`: the beef cooked in a cooker of its own set down outside the house by the
//     split's rules and picked up after; no furnace or smoker stands within 16 of home after it. Before: the furnace set
//     down by the old ring rule by home (inside the house on the Realm) and left standing.
//   fish: a pond whose water stands 2 under its bank (no way out of it on foot), the nearest stand a cell on its bank
//     walled in by glass 2 high on its three land sides (the Realm's planter inside the owner's trapdoors), the bot 3
//     north of it. `!fish 1`: that stand ranked out by its walk plan, the catch made from a stand the bot walks to, the
//     end line's time with the walk. Before: the walk to the walled cell failed and the job ended `0 catches in 0 s`.
// Env: BUILD_BDS_HOST / BUILD_BDS_PORT / BUILD_BDS_CONTAINER (build-truth.ts), RF62_ONLY=far,cook,fish,
// RF62_NOTES=<file> (the notes written there too: vitest keeps a passed test's console to itself).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { service } from '../../src/core/services.ts';
import { FISHING } from '../../src/features/fish/fishing.ts';
import type { FishJob } from '../../src/features/fish/job.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startBuildBot, teleport, truthLoaded, until, type BuildBot } from './build-truth.ts';

/** The fishing that ended last. */
const fished = (task: object): FishJob | undefined => {
  const f = service(task, FISHING);
  return f?.busy ? undefined : f?.job;
};

const F = FEET_Y;
const want = (k: string): boolean => process.env.RF62_ONLY === undefined || process.env.RF62_ONLY.split(',').includes(k);
const centre = (p: Vec3): Vec3 => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const plain = (s: string): string => s.replace(/§./g, '');
const COOKERS = /^(lit_)?(furnace|smoker|blast_furnace)$/;

describe.skipIf(!E2E)('@bds Track RF62: no far walk home, the cook by its own cooker outside a build, the fishing stand by walk', () => {
  const area = privateArea();
  const home = { x: area.x, y: F, z: area.z };
  const tmp = mkdtempSync(join(tmpdir(), 'rf62-e2e-'));
  const notes: string[] = [];
  const say = (m: string): void => {
    notes.push(m);
    console.log(`rf62: ${m}`);
  };
  let bot: BuildBot | undefined;

  const world = (b: BuildBot) => b.built.mobility!.world;
  const idle = (b: BuildBot, what: string, ms = 300_000): Promise<true> => until(() => (b.processes.userProcesses().length === 0 ? true : undefined), ms, what, 500);
  /** the cookers standing within `r` of home (the bot's model of the world), with their names. */
  const cookersNear = (b: BuildBot, r: number): string[] => {
    const out: string[] = [];
    for (let x = home.x - r; x <= home.x + r; x++)
      for (let z = home.z - r; z <= home.z + r; z++)
        for (let y = F - 1; y <= F + 4; y++) {
          const n = (world(b).blockAt({ x, y, z })?.name ?? '').replace(/^minecraft:/, '');
          if (COOKERS.test(n)) out.push(`${n} ${x} ${y} ${z}`);
        }
    return out;
  };

  beforeAll(async () => {
    await prepareServer();
    bot = await startBuildBot('Rf62', join(tmp, 'builds'), { home }, { settings: { autoUnload: false, autoMend: false, autoFly: false, autoFood: false, buildResume: false, protectRadius: 8 } });
    await teleport(bot, centre(home));
    await clearArea(bot.truth, home, 24, 12);
    await sleep(1500);
  }, 600_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await clearArea(bot.truth, home, 24, 12).catch(() => undefined);
      await bot.stop();
    }
    rmSync(tmp, { recursive: true, force: true });
    for (const n of notes) console.log(`rf62 note: ${n}`);
    if (process.env.RF62_NOTES) writeFileSync(process.env.RF62_NOTES, notes.map((n) => `${n}\n`).join(''));
  }, 120_000);

  it.skipIf(!want('far'))('far: 400 blocks from home, `!eggs` and a food trip home walk nowhere; the too-far line said once', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    const away = { x: home.x + 400, y: F, z: home.z };
    await teleport(b, centre(away));
    try {
      await sleep(3000);
      const at0 = { ...b.built.mobility!.loop.state.pos };
      const from = b.said.length;
      const logFrom = b.logs.length;
      await b.command('!eggs');
      const end = await b.reply((x) => plain(x).startsWith('eggs: '), from, 120_000);
      say(`far: eggs: ${plain(end)}`);
      // the food chore's and `!breed`'s trip home (not awaited: on the old source it is a walk of 400 blocks)
      let res: { ok: boolean; reason?: string } | undefined;
      void b.task.pve!.returnHome('food').then((r) => (res = r as typeof res));
      await sleep(500);
      void b.task.pve!.returnHome('food');
      await sleep(15_000);
      const at1 = b.built.mobility!.loop.state.pos;
      const moved = Math.hypot(at1.x - at0.x, at1.z - at0.z);
      const lines = b.said.slice(from).map(plain);
      say(`far: ${moved.toFixed(1)} blocks moved in 15 s; trip home ${JSON.stringify(res)}; said ${lines.join(' || ')}`);
      say(`far: log ${b.logs.slice(logFrom).filter((l) => /home|eggs/.test(l)).slice(0, 12).join(' || ')}`);
      expect(moved).toBeLessThan(4);
      expect(b.processes.find('home')).toHaveLength(0);
      expect(res).toMatchObject({ ok: false });
      expect(lines.filter((l) => /^home is 40\d blocks off, too far to walk \(more than 256\)/.test(l))).toHaveLength(1);
      expect(lines.filter((l) => l.includes('returning home'))).toEqual([]);
    } finally {
      // (back home whatever came of it: the next cases build round home; a walk home under way stopped first)
      for (const p of b.processes.find('home')) b.processes.stop(p, 'stopped');
      await teleport(b, centre(home));
      await sleep(2000);
    }
  }, 300_000);

  it.skipIf(!want('cook'))('cook: home inside a planks house: the beef cooked in a cooker of its own set down outside it and picked up; none left standing', async () => {
    const b = bot!;
    // the house: walls 7 x 7 three high round home, a roof over it, its door east
    await teleport(b, centre(home));
    await sleep(1500);
    const [x0, x1, z0, z1] = [home.x - 3, home.x + 3, home.z - 3, home.z + 3];
    await truthLoaded(b.truth, 'fill', [x0, F, z0, x1, F + 2, z1, 'oak_planks']);
    await truthLoaded(b.truth, 'fill', [x0 + 1, F, z0 + 1, x1 - 1, F + 2, z1 - 1, 'air']);
    await truthLoaded(b.truth, 'fill', [x0, F + 3, z0, x1, F + 3, z1, 'oak_planks']);
    await truthLoaded(b.truth, 'fill', [x1, F, home.z, x1, F + 1, home.z, 'air']);
    await b.truth.ok('clear', [b.name]);
    for (const [item, n] of [['beef', 8], ['coal', 4], ['furnace', 1], ['stone_pickaxe', 1]] as const) await b.truth.ok('give', [b.name, item, n]);
    await teleport(b, centre(home));
    const inv = world(b).inventory;
    await until(() => (inv.count('beef') === 8 && inv.count('furnace') === 1 ? true : undefined), 10_000, 'the kit');
    await sleep(1500);
    expect(cookersNear(b, 16)).toEqual([]);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!cook');
    const start = await b.reply((x) => /^(cooking|cook:)/.test(plain(x)), from, 20_000);
    say(`cook: start: ${plain(start)}`);
    const end = await b.reply((x) => /^(cooked|cook:)/.test(plain(x)) && x !== start, from, 300_000);
    await idle(b, 'the cook over');
    await sleep(2000);
    const left = cookersNear(b, 16);
    say(`cook: ${((Date.now() - t0) / 1000).toFixed(1)} s: ${plain(end)}; cooked_beef ${inv.count('cooked_beef')}, beef ${inv.count('beef')}, furnace ${inv.count('furnace')}, smoker ${inv.count('smoker')}; standing ${JSON.stringify(left)}`);
    say(`cook: log ${b.logs.slice(logFrom).filter((l) => /cook|smelt|furnace|smoker/.test(l)).slice(0, 20).join(' || ')}`);
    expect(inv.count('cooked_beef')).toBe(8);
    expect(left).toEqual([]);
    expect(inv.count('furnace') + inv.count('smoker')).toBeGreaterThanOrEqual(1);
    expect(plain(end)).toMatch(/placed at .* and picked up again/);
    // where it stood: outside the house's walls
    const placed = /placed at (-?\d+) (-?\d+) (-?\d+)/.exec(plain(end));
    if (placed) {
      const [px, pz] = [Number(placed[1]), Number(placed[3])];
      expect(px < x0 || px > x1 || pz < z0 || pz > z1, `the cooker at ${px} ${pz} stood outside the house`).toBe(true);
    }
    await truthLoaded(b.truth, 'fill', [x0, F, z0, x1, F + 3, z1, 'air']);
  }, 600_000);

  it.skipIf(!want('fish'))('fish: the nearest stand walled in on its land sides is ranked out by its walk plan; the catch from a stand the bot walks to', async () => {
    const b = bot!;
    // the pond south of home: water 2 deep standing 2 under its bank (no climb out of it), 7 wide, 5 long
    await teleport(b, centre(home));
    await sleep(1500);
    const p0 = { x: home.x - 3, z: home.z + 8 };
    const p1 = { x: home.x + 3, z: home.z + 12 };
    await truthLoaded(b.truth, 'fill', [p0.x, F - 4, p0.z, p1.x, F - 1, p1.z, 'air']);
    await truthLoaded(b.truth, 'fill', [p0.x, F - 4, p0.z, p1.x, F - 3, p1.z, 'water']);
    // the walled stand on the bank at the pond's middle: glass 2 high west, east and north of it
    const P = { x: home.x, y: F, z: home.z + 7 };
    for (const w of [{ x: P.x - 1, z: P.z }, { x: P.x + 1, z: P.z }, { x: P.x, z: P.z - 1 }]) await truthLoaded(b.truth, 'fill', [w.x, F, w.z, w.x, F + 1, w.z, 'glass']);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'fishing_rod', 1]);
    const me = { x: home.x, y: F, z: home.z + 4 };
    await teleport(b, centre(me));
    await until(() => (world(b).blockAt({ x: P.x, y: F - 3, z: P.z + 2 })?.name.includes('water') && world(b).blockAt({ x: P.x, y: F + 1, z: P.z - 1 })?.name.includes('glass') ? true : undefined), 15_000, 'the pond in the model');
    await sleep(1500);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const lastBefore = fished(b.task);
    const t0 = Date.now();
    await b.command('!fish 1');
    const start = await b.reply((x) => /^(fishing|fish:)/.test(plain(x)), from, 60_000);
    say(`fish: start: ${plain(start)}`);
    let end = plain(start);
    if (end.startsWith('fishing')) {
      await until(() => (fished(b.task) !== lastBefore && fished(b.task) ? true : undefined), 300_000, 'the fishing to end').catch(async (err: unknown) => {
        await b.command('!fish stop').catch(() => undefined);
        throw err;
      });
      end = fished(b.task)!.endLine();
    }
    const job = fished(b.task);
    const fishLog = b.logs.slice(logFrom).filter((l) => l.includes('fish')).map((l) => l.replace(/^\S+ \w+ /, ''));
    say(`fish: ${((Date.now() - t0) / 1000).toFixed(1)} s: ${end}; stand ${JSON.stringify(job?.spot?.stand)}`);
    say(`fish: log ${fishLog.slice(0, 16).join(' || ')}`);
    expect(end).toMatch(/^fish: done: 1 catch in /);
    expect(job?.spot?.stand).toBeDefined();
    expect(job!.spot!.stand).not.toEqual(P);
    const secs = /in (\d+) s/.exec(end);
    if (secs) expect(Number(secs[1])).toBeGreaterThan(0);
    await truthLoaded(b.truth, 'fill', [p0.x - 1, F - 4, p0.z - 2, p1.x + 1, F + 2, p1.z, 'air']);
    await truthLoaded(b.truth, 'fill', [p0.x - 1, F - 4, p0.z - 2, p1.x + 1, F - 2, p1.z, 'dirt']);
    await truthLoaded(b.truth, 'fill', [p0.x - 1, F - 1, p0.z - 2, p1.x + 1, F - 1, p1.z, 'grass_block']);
  }, 600_000);
});
