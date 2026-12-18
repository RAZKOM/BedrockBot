// e2e (tag @bds), Track PF1 (F3), docs/dev/farming.md "The greedy loop": `!farm` with no chest named stores the harvest in the
// nearest chest; when that one has no way to it, the next deposit goes to the nearest other one. On the Realm the
// nearest chest to the owner's field was in a house the walk's bound did not reach: the job tried it three times and
// stopped `farm: failed ... deposit failed 3 times in a row` after 909 carrots.
// On bds-home (flat, peaceful, truth pack): a 9 x 5 field of ripe wheat; chest A 9 blocks north in a stone room with no
// door (walls 5 high), chest B 15 blocks south in the open, the bot beside the field (A the nearer); the bot carries 34
// stacks of wheat (the first step is a deposit). `!farm` ends done, the wheat in chest B (a single chest: 27 stacks),
// none in chest A.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1, PF1_BEFORE=1 (the old code's
// run: the job is expected to fail).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FarmProcess } from '../../src/tasks/process/farm.ts';
import { clearAreaHome, E2E, FEET_Y, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.PF1_BEFORE === '1';

describe.skipIf(!E2E)('@bds Track PF1: a farm job whose nearest chest has no way to it stores the harvest in the next one', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const A = { x: c.x, y: F, z: c.z - 9 };
  const B = { x: c.x, y: F, z: c.z + 15 };
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Pf1Farm');
    bot = b;
    b.settings.set('autoUnload', 'off');
    // beside the field's middle (the farm's centre): chest A 10.3 off, chest B 15.8
    await teleport(b, { x: c.x + 5.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 24, 8);
    // the field: 9 x 5 ripe wheat, the soil at F - 1
    await truthLoaded(b.truth, 'field', [c.x - 4, F - 1, c.z - 2, 9, 5, 'wheat', 7]);
    // chest A in a room with no door (11 x 11, walls 5 high), chest B in the open
    await truthLoaded(b.truth, 'fill', [A.x - 5, F, A.z - 5, A.x + 5, F + 4, A.z + 5, 'stone']);
    await truthLoaded(b.truth, 'fill', [A.x - 4, F, A.z - 4, A.x + 4, F + 4, A.z + 4, 'air']);
    await truthLoaded(b.truth, 'set', [A.x, A.y, A.z, 'chest']);
    await truthLoaded(b.truth, 'set', [B.x, B.y, B.z, 'chest']);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'wheat', 34 * 64]);
    await b.truth.setHealth(b.name, 20);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      for (const p of [A, B]) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 24, 8).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[pf1-farm-chest e2e] area cell ${area.cell} (${area.x}, ${area.z})${BEFORE ? ' (before)' : ''}\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('`!farm`: the walled-in chest is tried once, the open one takes the wheat, the field is done', async () => {
    const b = bot!;
    const w = b.built.mobility!.world;
    await until(() => (w.blockAt(A)?.name === 'chest' && w.blockAt(B)?.name === 'chest' && w.blockAt({ x: c.x + 4, y: F, z: c.z + 2 })?.name === 'wheat' ? true : undefined), 15_000, 'the field and the chests in the world model');
    await until(() => (w.inventory.freeSlots().length <= 2 ? true : undefined), 10_000, 'the wheat in the inventory');
    const t0 = Date.now();
    const n = b.said.length;
    await b.command('!farm');
    const proc = await until(() => b.processes.find('farm')[0] as FarmProcess | undefined, 10_000, 'farm process');
    const end = await Promise.race([proc.result, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 240_000))]);
    const ms = Date.now() - t0;
    const f = proc.task;
    const a = await b.truth.box(A);
    const bb = await b.truth.box(B);
    const lines = b.logs.filter((l) => /farm: (using the chest|not the chest|goto chest|deposited|failed|done)/.test(l)).map((l) => l.replace(/^\S+ \w+ /, ''));
    notes.push(`${BEFORE ? 'before' : 'now'}: ${end} in ${(ms / 1000).toFixed(1)} s: ${f.endLine()}; chest A ${JSON.stringify(a.counts)}, chest B ${JSON.stringify(bb.counts)}; replies: ${b.said.slice(n).join(' | ')}`);
    notes.push(...lines);
    if (BEFORE) {
      expect(end).toBe('failed');
      expect(bb.counts.wheat ?? 0).toBe(0);
      return;
    }
    expect(end).toBe('done');
    expect(f.endLine()).toMatch(/^farm: done/);
    expect(lines.filter((l) => l.startsWith('farm: goto chest'))).toHaveLength(1);
    expect(lines).toContain(`farm: not the chest at ${A.x} ${A.y} ${A.z} (no way to it): the next deposit goes to another one`);
    expect(bb.counts.wheat ?? 0).toBeGreaterThanOrEqual(20 * 64);
    expect(a.total).toBe(0);
  }, 300_000);
});
