// e2e (tag @bds), Track RF55 (Realm check 51): the farm's chest by its walk, and a container open during a bite. On
// bds-home (flat, peaceful, truth pack), one bot in its own random area.
//   chest: a 9 x 5 field of ripe wheat; chest A 9 blocks north of the field's middle inside a stone yard (walls 3 high)
//     whose only gate is on its far side, chest B (a double chest) 15 blocks south in the open; the bot beside the field
//     (A 10.3 off in a line, B 15.8: A the nearer), carrying 34 stacks of wheat. `!farm`:
//     the deposits go to B and A stays empty; before, A (the nearer in a line from every cell of the field, the walk round
//     the yard). The first deposit's time and walk are noted (on the Realm: 21 blocks in a line, a 115-block walk, 28 s).
//   bite: home with a chest 3 east, the bot carrying 3 stacks of redstone and 16 carrots at food 19 (no bite of the kit's
//     own); `!unload`, and as the unload's first container open starts, a bite is forced (`eater.eat({ force: true })`),
//     as on the Realm where the unload's open went out 0.5 s into a bite and its click cut it (`eat: carrot interrupted`,
//     twice in one trip). Now the open waits for the bite: the window opens after it, the bite is eaten and the redstone
//     stored. Before, the window opened during the bite here too, but BDS 1.26.60 let the bite finish (a Realm cut it).
//     RUNS (3).
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), RF55_ONLY=chest,bite, RF55_BEFORE=1 (the old
// code's run: notes and the old outcome's expectations), RF55_RUNS (3), RF55_LOG=1 (the job's log lines).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { survivalKitOf } from '../../src/chat/commands-survival.ts';
import type { EatResult } from '../../src/skills/survival/eat.ts';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF55_BEFORE === '1';
const RUNS = Number(process.env.RF55_RUNS ?? 3);
const LOG = process.env.RF55_LOG === '1';
const want = (k: string): boolean => process.env.RF55_ONLY === undefined || process.env.RF55_ONLY.split(',').includes(k);
const strip = (l: string): string => l.replace(/^\S+ \w+ /, '');

describe.skipIf(!E2E)('@bds Track RF55: the farm chest by its walk; a container open waits for a bite', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf55');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    b.settings.set('throwawayMin', '0');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 28, 8);
    await b.truth.setHealth(b.name, 20);
  }, 180_000);

  afterAll(async () => {
    await homeCmd('difficulty', 'peaceful').catch(() => undefined);
    process.stdout.write(`[rf55 e2e] BDS ${E2E_VERSION}, area cell ${area.cell} (${area.x}, ${area.z})${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}\n`);
    if (bot) {
      await clearAreaHome(bot.truth, c, 28, 8).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
  }, 120_000);

  it.skipIf(!want('chest'))('chest: `!farm` with a chest nearer in a line behind a long way round: the deposits go to the short walk', async () => {
    const b = bot!;
    const w = b.built.mobility!.world;
    const A = { x: c.x, y: F, z: c.z - 9 };
    const B = { x: c.x, y: F, z: c.z + 15 };
    const B2 = { x: c.x + 1, y: F, z: c.z + 15 };
    await clearAreaHome(b.truth, c, 28, 8);
    await truthLoaded(b.truth, 'field', [c.x - 4, F - 1, c.z - 2, 9, 5, 'wheat', 7]);
    // the yard round A: stone 11 x 11, 3 high, hollow, its gate on the north (far) side
    await truthLoaded(b.truth, 'fill', [A.x - 5, F, A.z - 5, A.x + 5, F + 2, A.z + 5, 'stone']);
    await truthLoaded(b.truth, 'fill', [A.x - 4, F, A.z - 4, A.x + 4, F + 2, A.z + 4, 'air']);
    await truthLoaded(b.truth, 'fill', [A.x, F, A.z - 5, A.x, F + 2, A.z - 5, 'air']);
    await truthLoaded(b.truth, 'set', [A.x, A.y, A.z, 'chest']);
    await truthLoaded(b.truth, 'set', [B.x, B.y, B.z, 'chest']);
    await truthLoaded(b.truth, 'set', [B2.x, B2.y, B2.z, 'chest']);
    await teleport(b, { x: c.x + 5.5, y: F, z: c.z + 0.5 });
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'wheat', 34 * 64]);
    await until(() => (w.blockAt(A)?.name === 'chest' && w.blockAt(B2)?.name === 'chest' && w.blockAt({ x: c.x + 4, y: F, z: c.z + 2 })?.name === 'wheat' ? true : undefined), 15_000, 'the field and the chests in the world model');
    await until(() => (w.inventory.freeSlots().length <= 2 ? true : undefined), 10_000, 'the wheat in the inventory');
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!farm');
    const proc = await until(() => b.processes.find('farm')[0] as FarmProcess | undefined, 10_000, 'farm process');
    const firstDeposit = await until(() => (b.logs.slice(logFrom).some((l) => l.includes('farm: deposited')) ? Date.now() - t0 : undefined), 120_000, 'the first deposit', 50);
    const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 240_000))]);
    const ms = Date.now() - t0;
    const a = await b.truth.box(A);
    const bb = await b.truth.box(B);
    const lines = b.logs.slice(logFrom).map(strip);
    const chosen = lines.filter((l) => /farm: (using the chest|chests by walk|not the chest|deposited)/.test(l));
    const walks = lines.filter((l) => l.includes('goto {"type":"getToBlock"')).map((l) => l.replace(/^.*?: (ok|\w+) after/, '$1 after').replace(/, \d+ plan.*$/, ''));
    notes.push(`chest ${BEFORE ? 'before' : 'now'}: ${JSON.stringify(end)} in ${(ms / 1000).toFixed(1)} s, first deposit at ${(firstDeposit / 1000).toFixed(1)} s; chest A ${JSON.stringify(a.counts)}, chest B ${JSON.stringify(bb.counts)}; chest walks: ${walks.join('; ')}`, ...chosen.slice(0, LOG ? 40 : 8).map((l) => `    ${l}`));
    for (const p of [A, B]) await truthLoaded(b.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
    if (BEFORE) {
      expect(chosen).toContain(`farm: using the chest at ${A.x} ${A.y} ${A.z}`);
      return;
    }
    expect(end).toBe('done');
    const weigh = chosen.find((l) => l.startsWith('farm: chests by walk')) ?? '';
    const of = (p: Vec3, k: 1 | 2): number => Number(new RegExp(`${p.x} ${p.y} ${p.z} (\\d+) off, a walk of (\\d+)`).exec(weigh)?.[k] ?? NaN);
    // A the nearer in a line (where the body stands at the choice varies), its walk round the yard the longer
    expect(of(A, 1)).toBeLessThan(of(B, 1));
    expect(of(A, 2)).toBeGreaterThan(of(B, 2));
    expect(weigh).not.toContain(`${B2.x} ${B2.y} ${B2.z}`); // (B's other half not planned again)
    expect(chosen).toContain(`farm: using the chest at ${B.x} ${B.y} ${B.z}`);
    expect(a.total).toBe(0);
    expect(bb.counts.wheat ?? 0).toBeGreaterThanOrEqual(20 * 64);
  }, 400_000);

  it.skipIf(!want('bite'))(`bite: \`!unload\` with a bite forced as its first container open starts: the bite is eaten, the items stored (${RUNS} runs)`, async () => {
    const b = bot!;
    const mob = b.built.mobility!;
    const kit = survivalKitOf(b.task)!;
    const home: Vec3 = { x: c.x, y: F, z: c.z };
    const T = { x: c.x + 3, y: F, z: c.z };
    b.task.home!.set(home);
    const skills = mob.skills as unknown as { open: (p: Vec3, o?: unknown) => Promise<{ ok: boolean; reason?: string }> };
    const realOpen = skills.open.bind(mob.skills);
    let force = 0;
    const bites: Promise<EatResult>[] = [];
    skills.open = (p, o) => {
      if (force > 0) {
        force--;
        bites.push(kit.eater.eat({ force: true })); // a bite that begins as the open starts (its `running` is set at once)
      }
      return realOpen(p, o);
    };
    const results: { eaten: boolean; stored: number; waited: boolean; openAfterBite: boolean }[] = [];
    try {
      for (let run = 1; run <= RUNS; run++) {
        await clearAreaHome(b.truth, c, 10, 4);
        await teleport(b, { x: home.x + 0.5, y: F, z: home.z + 0.5 });
        await truthLoaded(b.truth, 'set', [T.x, T.y, T.z, 'chest']);
        await b.truth.chestPut(T, 'redstone', 64, 1); // (a chest that holds redstone: the unload's first choice for it)
        await b.truth.ok('clear', [b.name]);
        await b.truth.ok('give', [b.name, 'redstone', 3 * 64]);
        await b.truth.ok('give', [b.name, 'carrot', 16]);
        await until(() => (mob.world.inventory.count('redstone') >= 192 && mob.world.inventory.count('carrot') >= 16 ? true : undefined), 10_000, 'the items');
        await homeCmd('difficulty', 'easy');
        await b.truth.ok('setfood', [b.name, 19, 20, 0]);
        await until(() => (mob.world.self.food === 19 ? true : undefined), 5_000, 'food 19 in the model');
        let from = b.said.length;
        await b.command('!chests scan');
        await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
        await until(() => (b.home.logistics.busy ? undefined : true), 60_000, 'the chore idle');
        force = 1;
        bites.length = 0;
        const logFrom = b.logs.length;
        from = b.said.length;
        await b.command('!unload');
        const end = await b.reply((s) => s.startsWith('unloaded') || s.startsWith('unload: '), from, 300_000);
        const eats = await Promise.all(bites);
        await mob.loop.waitTicks(10);
        const box = await b.truth.box(T);
        const lines = b.logs.slice(logFrom).map(strip).filter((l) => /eat: |opened |open \d|container open waited/.test(l));
        const eaten = eats.length === 1 && eats[0]!.ok;
        const waited = lines.some((l) => l.includes('container open waited'));
        const done = lines.findIndex((l) => /^eat: carrot (done|interrupted)/.test(l));
        const openAfterBite = done >= 0 && lines.findIndex((l) => l.startsWith('opened chest')) > done;
        notes.push(`bite ${run}: \`${end}\`; bite ${eats.map((e) => (e.ok ? 'eaten' : e.reason)).join(',') || 'none'}; redstone in the chest ${box.counts.redstone ?? 0}`, ...lines.slice(0, LOG ? 40 : 8).map((l) => `    ${l}`));
        results.push({ eaten, stored: box.counts.redstone ?? 0, waited, openAfterBite });
        await homeCmd('difficulty', 'peaceful');
      }
    } finally {
      skills.open = realOpen;
      force = 0;
      await homeCmd('difficulty', 'peaceful');
    }
    // (before: the open went out during the bite on bds-home as well, but this server let the bite finish: the Realm cut it)
    if (BEFORE) for (const r of results) expect(r.openAfterBite).toBe(false);
    else
      for (const r of results) {
        expect(r.openAfterBite).toBe(true);
        expect(r.eaten).toBe(true);
        expect(r.waited).toBe(true);
        expect(r.stored).toBe(4 * 64);
      }
  }, 900_000);
});
