// e2e (tag @bds), Track RF45 (Realm check 42), docs/dev/farming.md "Farmland the farm knows": the farm tills a dirt
// cell of its field only when it saw farmland there. On the Realm RF44's rule (dirt with air over it and farmland on
// all four sides) tilled 8 of the owner's dirt cells on the terraced field, dirt for months (the terraces' steps). On
// bds-home (flat, truth pack, randomtickspeed 0):
//   run 1  a field of ripe carrots (FIELD_W x FIELD_D) with STEPS dirt cells inside it, each with farmland on all four
//          sides (the owner's steps), the bot carrying an iron hoe; `!farm`: the steps stay dirt and nothing names them
//          (on 73e081f2: tilled and planted, `3 dirt cells inside the field tilled and planted`).
//   lost   a cell inside the field and the field's corner (farmland on two sides only), both worked by run 1, set to
//          dirt with their crop gone: the ended run's listener says the next run tills them (on 73e081f2: `I till and
//          plant it again` with no job running).
//   run 2  `!farm`: both tilled, planted and named in the end line (`2 farmland lost since an earlier run tilled and
//          planted again (...)`), the steps still dirt (on 73e081f2: the corner never tilled, the steps tilled).
// The home bots have no world cache directory: the record is the farm task's own, kept between the two runs as the cache
// keeps it across restarts (the file round trip is the unit test's, rf45.test.ts).
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), RF45_BEFORE=1 (the old code's run: only
// notes, no expectations), RF45_NOTES=<file>.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { decodeBlocks } from './world-truth.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF45_BEFORE === '1';
const OUT = process.env.RF45_NOTES;
const FIELD_W = 11;
const FIELD_D = 9;

describe.skipIf(!E2E)('@bds Track RF45: the farm tills only the farmland it saw', () => {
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
    const b = await startHomeBot('Rf45Dirt');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await homeCmd('gamerule', 'randomtickspeed', '0');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z - 10.5 });
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await clearAreaHome(bot.truth, c, 20, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    process.stdout.write(`[rf45-farm-dirt e2e] BDS ${E2E_VERSION}, area cell ${area.cell}${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}\n`);
  }, 120_000);

  /** The server's block at p. */
  async function at(b: HomeBot, p: Vec3): Promise<string> {
    return decodeBlocks(await b.truth.ok('blocks', [p.x, p.y, p.z, p.x, p.y, p.z])).ids[0] ?? '?';
  }

  async function setBlock(b: HomeBot, p: Vec3, block: string): Promise<void> {
    await truthLoaded(b.truth, 'fill', [p.x, p.y, p.z, p.x, p.y, p.z, block]);
  }

  /** One `!farm` from where the bot stands: how it ended, its end line and its log lines. */
  async function farm(b: HomeBot, label: string): Promise<{ end: string; line: string; logs: string[] }> {
    const from = b.logs.length;
    const t0 = Date.now();
    await b.command('!farm');
    const proc = await until(() => (b.processes.find('farm') as FarmProcess[]).find((p) => !seen.has(p)), 10_000, 'farm process');
    seen.add(proc);
    const end = await Promise.race([proc.result.then((r) => String(r)), new Promise<string>((r) => setTimeout(() => r('timeout'), 300_000))]);
    if (end === 'timeout') await b.command('!stop');
    const line = proc.task.endLine();
    const logs = b.logs.slice(from).filter((l) => l.includes('farm: ')).map((l) => l.replace(/^\S+ \w+ /, ''));
    note(`${label}: ${end} in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${line}`);
    return { end, line, logs };
  }

  it("the owner's step cells stay dirt; farmland the farm saw and lost between runs is tilled, planted and named", async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const x0 = c.x - Math.floor(FIELD_W / 2);
    const z0 = c.z - Math.floor(FIELD_D / 2);
    const soil = (dx: number, dz: number): Vec3 => ({ x: x0 + dx, y: F - 1, z: z0 + dz });
    const steps = [soil(3, 4), soil(5, 4), soil(7, 4)];
    const lost = [soil(2, 2), soil(0, 0)];
    await clearAreaHome(b.truth, c, 20, 6);
    await truthLoaded(b.truth, 'field', [x0, F - 1, z0, FIELD_W, FIELD_D, 'carrots', 7]);
    for (const p of steps) {
      await setBlock(b, { ...p, y: p.y + 1 }, 'air');
      await setBlock(b, p, 'dirt');
    }
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_hoe', 1]);
    await until(() => (mob.world.inventory.count('iron_hoe') >= 1 ? true : undefined), 10_000, 'hoe');
    await teleport(b, { x: c.x + 0.5, y: F, z: z0 - 1.5 });
    await until(() => (mob.world.blockAt(soil(FIELD_W - 1, FIELD_D - 1))?.name === 'farmland' && mob.world.blockAt(steps[0]!)?.name === 'dirt' ? true : undefined), 15_000, 'the field in the world model');

    const r1 = await farm(b, 'run 1');
    const steps1 = await Promise.all(steps.map((p) => at(b, p)));
    const named1 = r1.logs.filter((l) => / is dirt inside the field| was farmland when I saw it last/.test(l));
    note(`run 1: steps ${steps1.join(', ')}; ${named1.length} dirt lines${named1.length ? `: ${named1.join(' | ')}` : ''}`);

    // between the runs: two cells run 1 worked lose their crop and turn to dirt
    const from = b.logs.length;
    for (const p of lost) {
      await setBlock(b, { ...p, y: p.y + 1 }, 'air');
      await setBlock(b, p, 'dirt');
    }
    await until(() => (lost.every((p) => mob.world.blockAt(p)?.name === 'dirt') ? true : undefined), 10_000, 'the lost cells in the world model');
    await new Promise((r) => setTimeout(r, 1500));
    const listener = b.logs.slice(from).filter((l) => l.includes('turned to dirt')).map((l) => l.replace(/^\S+ \w+ /, ''));
    note(`after run 1: ${listener.join(' | ') || 'no line'}`);

    const r2 = await farm(b, 'run 2');
    const lost2 = await Promise.all(lost.flatMap((p) => [at(b, p), at(b, { ...p, y: p.y + 1 })]));
    const steps2 = await Promise.all(steps.map((p) => at(b, p)));
    note(`run 2: lost cells ${lost2.join(', ')}; steps ${steps2.join(', ')}; ${r2.logs.filter((l) => l.includes('was farmland')).join(' | ')}`);
    if (BEFORE) return;

    expect(r1.end).toBe('done');
    expect(steps1).toEqual(['minecraft:dirt', 'minecraft:dirt', 'minecraft:dirt']);
    expect(named1).toEqual([]);
    expect(r1.line).not.toMatch(/dirt cell|lost since/);
    expect(listener.length).toBe(2);
    for (const l of listener) expect(l).toMatch(/no farm run now: the next one tills it$/);
    expect(r2.end).toBe('done');
    expect(lost2).toEqual(['minecraft:farmland', 'minecraft:carrots', 'minecraft:farmland', 'minecraft:carrots']);
    expect(steps2).toEqual(['minecraft:dirt', 'minecraft:dirt', 'minecraft:dirt']);
    expect(r2.line).toMatch(/2 farmland lost since an earlier run tilled and planted again \(/);
    for (const p of lost) expect(r2.line).toContain(`${p.x} ${p.y} ${p.z}`);
  }, 900_000);
});
