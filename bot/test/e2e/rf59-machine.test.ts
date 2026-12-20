// e2e (tag @bds), Track RF59 (Realm check 55): no automatic deposit into a machine's chest. On bds-home (flat, peaceful,
// truth pack), one bot in its own random area: a 9 x 5 field of ripe wheat; chest M 6 north of the field's middle with
// a hopper on the field's side pointing into it (facing_direction 2, as the owner's smelter on the Realm: its hopper
// beside the output chest), the plain chest P 12 south; the bot at the field's north edge (M the nearer by far).
//   deposit: the bot carries 34 stacks of wheat; `!farm`: the deposits go to P (a double chest), M stays empty. Before:
//     M, the nearer.
//   stash: the bot carries 8 stacks of wheat seeds (more than the field keeps), autoUnload on; `!farm`: the end's stash
//     of the seeds left goes to P, M stays empty. Before: M.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), RF59_ONLY=deposit,stash, RF59_BEFORE=1 (the
// old code's run: its outcome noted and expected), RF59_LOG=1 (the job's log lines).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import { E2E_VERSION } from './env.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.RF59_BEFORE === '1';
const LOG = process.env.RF59_LOG === '1';
const want = (k: string): boolean => process.env.RF59_ONLY === undefined || process.env.RF59_ONLY.split(',').includes(k);
const strip = (l: string): string => l.replace(/^\S+ \w+ /, '');

describe.skipIf(!E2E)("@bds Track RF59: the farm never stores into a machine's chest", () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const M = { x: c.x, y: F, z: c.z - 6 };
  const HOPPER = { x: c.x, y: F, z: c.z - 5 };
  const P = { x: c.x, y: F, z: c.z + 12 };
  const P2 = { x: c.x + 1, y: F, z: c.z + 12 }; // (P a double chest: the harvest fits)
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf59');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    b.settings.set('throwawayMin', '0');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 20, 6);
    await b.truth.setHealth(b.name, 20);
  }, 180_000);

  afterAll(async () => {
    process.stdout.write(`[rf59 e2e] BDS ${E2E_VERSION}, area cell ${area.cell} (${area.x}, ${area.z})${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}\n`);
    if (bot) {
      await clearAreaHome(bot.truth, c, 20, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
  }, 120_000);

  /** The field, the machine's chest with its hopper and the plain chest, the bot at the field's north edge with `give`. */
  async function scene(b: HomeBot, give: [string, number]): Promise<void> {
    const w = b.built.mobility!.world;
    await clearAreaHome(b.truth, c, 20, 6);
    await truthLoaded(b.truth, 'field', [c.x - 4, F - 1, c.z - 2, 9, 5, 'wheat', 7]);
    await truthLoaded(b.truth, 'set', [M.x, M.y, M.z, 'chest']);
    await homeCmd('setblock', String(HOPPER.x), String(HOPPER.y), String(HOPPER.z), 'hopper', '["facing_direction"=2]');
    await truthLoaded(b.truth, 'set', [P.x, P.y, P.z, 'chest']);
    await truthLoaded(b.truth, 'set', [P2.x, P2.y, P2.z, 'chest']);
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z - 3.5 });
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, give[0], give[1]]);
    await until(() => (w.blockAt(M)?.name === 'chest' && w.blockAt(HOPPER)?.name === 'hopper' && w.blockAt(P)?.name === 'chest' && w.blockAt({ x: c.x + 4, y: F, z: c.z + 2 })?.name === 'wheat' ? true : undefined), 15_000, 'the field, the hopper and the chests in the world model');
    await until(() => (w.inventory.count(give[0]) >= give[1] ? true : undefined), 10_000, 'the items in the inventory');
    expect(Number(w.blockAt(HOPPER)?.states.facing_direction)).toBe(2);
  }

  async function farm(b: HomeBot, label: string): Promise<{ end: unknown; m: Awaited<ReturnType<HomeBot['truth']['box']>>; p: Awaited<ReturnType<HomeBot['truth']['box']>>; lines: string[] }> {
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command('!farm');
    const proc = await until(() => b.processes.find('farm')[0] as FarmProcess | undefined, 10_000, 'farm process');
    const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 240_000))]);
    const m = await b.truth.box(M);
    const p = await b.truth.box(P);
    const lines = b.logs.slice(logFrom).map(strip);
    const chosen = lines.filter((l) => /farm: (using the chest|chests by walk|not the chest|deposited|stored)/.test(l));
    notes.push(`${label} ${BEFORE ? 'before' : 'now'}: ${JSON.stringify(end)} in ${((Date.now() - t0) / 1000).toFixed(1)} s; M ${JSON.stringify(m.counts)}, P ${JSON.stringify(p.counts)}`, ...chosen.slice(0, LOG ? 40 : 8).map((l) => `    ${l}`));
    for (const q of [M, P]) await truthLoaded(b.truth, 'container', [q.x, q.y, q.z, 'clear']).catch(() => undefined);
    return { end, m, p, lines };
  }

  it.skipIf(!want('deposit'))("deposit: a full inventory's harvest goes to the plain chest, never the machine's nearer one", async () => {
    const b = bot!;
    await scene(b, ['wheat', 34 * 64]);
    const r = await farm(b, 'deposit');
    if (BEFORE) {
      expect(r.m.total).toBeGreaterThan(0);
      return;
    }
    expect(r.end).toBe('done');
    expect(r.m.total).toBe(0);
    expect(r.p.counts.wheat ?? 0).toBeGreaterThanOrEqual(30 * 64);
    expect(r.lines).toContain(`farm: not the chest at ${M.x} ${M.y} ${M.z} (part of a machine: a hopper beside it pointing into it)`);
  }, 400_000);

  it.skipIf(!want('stash'))("stash: the end's seeds left go to the plain chest, never the machine's nearer one", async () => {
    const b = bot!;
    await scene(b, ['wheat_seeds', 8 * 64]);
    b.settings.set('autoUnload', 'on'); // (the stash keeps to autoUnload: off keeps the seeds carried; no home is set)
    const r = await farm(b, 'stash').finally(() => b.settings.set('autoUnload', 'off'));
    if (BEFORE) {
      expect(r.m.total).toBeGreaterThan(0);
      return;
    }
    expect(r.end).toBe('done');
    expect(r.m.total).toBe(0);
    expect(r.p.counts.wheat_seeds ?? 0).toBeGreaterThan(0);
  }, 400_000);
});
