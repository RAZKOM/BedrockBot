// e2e (tag @bds), docs/get.md: `!get` as the one front door, on bds-get (flat,
// peaceful, truth pack). One afk-task bot (walking, the CLI's wiring) in its own random area:
//   wood     an oak stand of 4 persistent trees (truth:tree), `!get 20 oak_log`: the reply names the
//            gather process, the gather ends `gather done: N/20 oak logs` (Track RF11: the kind asked for), truth:inv counts >= 20 logs
//   more     Track RF4: 2 more oaks and 10 logs carried, `!get 8 oak_log`: `gathering 8 logs more than the 10 I carry`,
//            the gather ends `gather done: N/8 oak logs gathered, M carried`, truth:inv counts >= 18 logs
//   coal     4 coal ore buried 3 blocks under the floor 2 blocks from the bot (dirt above, no face
//            open), `!get coal 4`: `getting 4 coal: mining coal_ore`, the mine process digs down to
//            them (mineSeenOnly off, the default) and ends `mine coal: 4/4 done` (the item asked for), truth: 4 coal
//   unknown  `!get dragon_egg`: `get: I do not know how to get dragon_egg; I can get: ...`, no process started (bread
//            was the case until craftable items went to the obtain job)
// Env: GET_BDS_HOST / GET_BDS_PORT / GET_BDS_CONTAINER (get-truth.ts), GET_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { CATEGORY_ITEMS } from '../../src/skills/items/catalog.ts';
import { clearArea, E2E, FEET_Y, prepareServer, privateArea, sleep, startGetBot, teleport, truthLoaded, until, type GetBot } from './get-truth.ts';

const F = FEET_Y;

describe.skipIf(!E2E)('@bds get: one front door (Track AD)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: GetBot | undefined;
  const home: Vec3 = { x: area.x + 0.5, y: F, z: area.z + 0.5 };

  beforeAll(async () => {
    await prepareServer();
    bot = await startGetBot('Get');
    await teleport(bot, home);
    await clearArea(bot.truth, area, 24, 12);
  }, 120_000);

  afterAll(async () => {
    if (bot) {
      await clearArea(bot.truth, area, 24, 12).catch(() => undefined);
      await bot.truth.clearAround(home, 40).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[get-front e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  it('!get 20 oak_log fells an oak stand through the gather process', async () => {
    const b = bot!;
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_axe', 1]);
    const bases = [
      { x: area.x + 6, z: area.z - 4 },
      { x: area.x + 6, z: area.z + 4 },
      { x: area.x + 10, z: area.z },
      { x: area.x + 11, z: area.z + 7 },
    ];
    let logs = 0;
    for (const t of bases) {
      const r = await truthLoaded<{ logs: number[][] }>(b.truth, 'tree', [t.x, F, t.z, 6, 'oak', 1]);
      logs += r.logs.length;
    }
    await sleep(1000);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!get 20 oak_log');
    const first = await b.reply((s) => s.startsWith('getting '), from);
    expect(first).toBe('getting 20 oak_log: gathering oak wood');
    const end = await b.reply((s) => s.startsWith('gather '), from, 240_000);
    const ms = Date.now() - t0;
    const counts = await b.truth.counts(b.name);
    notes.push(`wood: ${logs} logs planted in 4 trees; replies: ${b.said.slice(from).join(' | ')}; ${(ms / 1000).toFixed(1)} s; inventory ${JSON.stringify(counts)}`);
    expect(end).toMatch(/^gather done: (2\d)\/20 oak logs/);
    expect(counts.oak_log ?? 0).toBeGreaterThanOrEqual(20);
  }, 300_000);

  it('!get 8 oak_log with 10 logs carried gathers 8 more (Track RF4: before, it ended at once with none gathered)', async () => {
    const b = bot!;
    await teleport(b, home);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'iron_axe', 1]);
    await b.truth.ok('give', [b.name, 'oak_log', 10]);
    await until(async () => (((await b.truth.counts(b.name)).oak_log ?? 0) === 10 ? true : undefined), 10_000, '10 logs carried', 250);
    let logs = 0;
    for (const t of [{ x: area.x + 6, z: area.z - 4 }, { x: area.x + 6, z: area.z + 4 }]) {
      const r = await truthLoaded<{ logs: number[][] }>(b.truth, 'tree', [t.x, F, t.z, 6, 'oak', 1]);
      logs += r.logs.length;
    }
    await sleep(1000);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!get 8 oak_log');
    const end = await b.reply((s) => s.startsWith('gather '), from, 240_000);
    const ms = Date.now() - t0;
    const counts = await b.truth.counts(b.name);
    notes.push(`more: ${logs} logs planted in 2 trees, 10 carried; replies: ${b.said.slice(from).join(' | ')}; ${(ms / 1000).toFixed(1)} s; inventory ${JSON.stringify(counts)}`);
    expect(b.said.slice(from)).toContain('gathering 8 oak logs more than the 10 I carry (no chest: keeping them)');
    expect(end).toMatch(/^gather done: \d+\/8 oak logs gathered, \d+ carried$/);
    expect(counts.oak_log ?? 0).toBeGreaterThanOrEqual(18);
  }, 300_000);

  it('!get coal 4 mines 4 coal ore buried 3 blocks under the floor', async () => {
    const b = bot!;
    await teleport(b, home);
    await b.truth.ok('clear', [b.name]);
    await b.truth.ok('give', [b.name, 'stone_pickaxe', 1]);
    await b.truth.clearAround(home, 30);
    const ores: Vec3[] = [
      { x: area.x + 2, y: F - 3, z: area.z },
      { x: area.x + 3, y: F - 3, z: area.z },
      { x: area.x + 2, y: F - 3, z: area.z + 1 },
      { x: area.x + 3, y: F - 3, z: area.z + 1 },
    ];
    await truthLoaded(b.truth, 'fill', [area.x - 6, F - 3, area.z - 6, area.x + 8, F - 2, area.z + 6, 'stone']);
    for (const p of ores) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'coal_ore']);
    await sleep(1000);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!get coal 4');
    const first = await b.reply((s) => s.startsWith('getting '), from);
    expect(first).toBe('getting 4 coal: mining coal_ore');
    const end = await b.reply((s) => s.startsWith('mine '), from, 240_000);
    const ms = Date.now() - t0;
    const counts = await until(async () => {
      const c = await b.truth.counts(b.name);
      return (c.coal ?? 0) >= 4 || Date.now() - t0 > ms + 15_000 ? c : undefined;
    }, 30_000, 'coal in the inventory', 500);
    const left = await Promise.all(ores.map(async (p) => String((await truthLoaded<{ typeId: string }>(b.truth, 'block', [p.x, p.y, p.z])).typeId).replace('minecraft:', '')));
    notes.push(`coal: replies ${b.said.slice(from).join(' | ')}; ${(ms / 1000).toFixed(1)} s; inventory ${JSON.stringify(counts)}; ores now ${left.join(',')}`);
    expect(end).toBe('mine coal: 4/4 done'); // Track RF4: the item asked for
    expect(counts.coal ?? 0).toBe(4);
    expect(left.every((n) => n !== 'coal_ore')).toBe(true);
  }, 300_000);

  it('!get dragon_egg (no recipe, not in the catalog) answers with the catalog and starts nothing', async () => {
    const b = bot!;
    const from = b.said.length;
    await b.command('!get dragon_egg');
    const r = await b.reply((s) => s.startsWith('get: '), from);
    notes.push(`unknown: ${r}`);
    // Track SM1: the rule, not one string: fits the 256-byte reply by itself, the right words first, whole items, the
    // rest as `and N more` (it was 258 bytes and the chat cut its last item mid-word)
    const head = 'get: I do not know how to get dragon_egg; I can get: ';
    expect(Buffer.byteLength(r, 'utf8')).toBeLessThanOrEqual(256);
    expect(r.startsWith(head)).toBe(true);
    const list = r.slice(head.length);
    const m = / and (\d+) more$/.exec(list);
    const shown = m ? list.slice(0, m.index) : list;
    const k = CATEGORY_ITEMS.findIndex((_, i) => CATEGORY_ITEMS.slice(0, i + 1).join(', ') === shown) + 1;
    expect(k).toBeGreaterThan(0); // ends at a whole item
    expect(k + (m ? Number(m[1]) : 0)).toBe(CATEGORY_ITEMS.length);
    expect(r).not.toMatch(/\.\.\.$/);
    await sleep(500);
    expect(b.processes.userProcesses()).toHaveLength(0);
  }, 60_000);
});
