// e2e (tag @bds), Track RF32 (docs/get.md "Obsidian from lava"): Realm check 32's lava faults on bds-nether, one
// afk-task bot on a stone platform at y 150 of a random far overworld area, `obsidianFromLava` on:
//   base   a pool 3 x 1 inside the base round home (the navigator's protectRadius set round the pool): `!get obsidian 2`
//          is refused before any water is poured, in words, and the miner is asked for the rest (before: poured, the
//          obsidian made left for the dig rule, two pours on the Realm, no miner after)
//   strip  a strip of lava 1 x 10 in the open: `!get obsidian 1`: one pour, one block dug, and the end line says how many
//          made blocks were left on the lava (before: one 0.5 s pour made 15 on the Realm and the line said nothing of
//          them)
// Env: NETHER_BDS_HOST / NETHER_BDS_PORT / NETHER_BDS_CONTAINER (nether-truth.ts), NETHER_VERBOSE=1, RF32_LAVA_OUT (a
// file the notes are appended to).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/connection/types.ts';
import { dimTeleport, E2E, netherCmd, prepareServer, privateArea, sleep, startNetherBot, truthRetry, until, type NetherBot } from './nether-truth.ts';

interface TruthBlock {
  typeId: string;
}

describe.skipIf(!E2E)('@bds RF32: obsidian from lava asks the dig rules first and says what it left', () => {
  const notes: string[] = [];
  let bot: NetherBot | undefined;
  let area: { x: number; z: number };

  const block = async (b: NetherBot, p: Vec3): Promise<string> => (await truthRetry<TruthBlock>(b, 'block', [p.x, p.y, p.z])).typeId.replace(/^minecraft:/, '');
  const count = (b: NetherBot, item: string): number => b.built.mobility!.world.inventory.count(item);
  const kit = async (b: NetherBot): Promise<void> => {
    await netherCmd('clear', b.name);
    await netherCmd('give', b.name, 'water_bucket', '1');
    await netherCmd('give', b.name, 'diamond_pickaxe', '1');
    await until(() => (count(b, 'water_bucket') >= 1 && count(b, 'diamond_pickaxe') >= 1 ? true : undefined), 10_000, 'the lava kit');
    await sleep(1000);
  };

  beforeAll(async () => {
    await prepareServer();
    area = privateArea();
    bot = await startNetherBot('RF32L');
    const b = bot;
    await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: 152, z: area.z + 0.5 }, -90).catch(() => undefined);
    await truthRetry(b, 'fill', [area.x - 24, 150, area.z - 24, area.x + 24, 150, area.z + 24, 'stone']);
    await truthRetry(b, 'fill', [area.x - 24, 151, area.z - 24, area.x + 24, 158, area.z + 24, 'air']);
    await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: 151, z: area.z + 0.5 }, -90);
    b.settings.set('obsidianFromLava', true);
    notes.push(`area ${area.x} ${area.z}`);
  }, 180_000);

  afterAll(async () => {
    console.log(`[rf32-lava] ${notes.join('\n[rf32-lava] ')}`);
    if (process.env.RF32_LAVA_OUT) appendFileSync(process.env.RF32_LAVA_OUT, `${new Date().toISOString()} [rf32-lava] ${notes.join('\n[rf32-lava] ')}\n`);
    if (bot) bot.settings.set('obsidianFromLava', false);
    await bot?.stop();
  }, 60_000);

  it('base: lava inside protectRadius: no water poured, the reason said, the miner asked for the rest', async () => {
    const b = bot!;
    const pool = { x: area.x + 6, y: 150, z: area.z + 8 };
    // a stone bed under it (the platform is one block thick: lava over air is refused as deep)
    await truthRetry(b, 'fill', [pool.x - 1, 149, pool.z - 1, pool.x + 3, 149, pool.z + 1, 'stone']);
    await truthRetry(b, 'fill', [pool.x, 150, pool.z, pool.x + 2, 150, pool.z, 'lava']);
    await dimTeleport(b, 'overworld', { x: pool.x + 0.5, y: 151, z: pool.z - 4 + 0.5 }, 0);
    await kit(b);
    // the base round home: the navigator's protect area round the pool (as the registry sets it from home and protectRadius)
    const nav = b.built.mobility!.skills.nav;
    nav.setProtect(() => ({ x: pool.x + 0.5, y: pool.y, z: pool.z + 0.5, r: 16 }));
    const from = b.said.length;
    try {
      await b.command('!get obsidian 2');
      await b.reply((s) => s.startsWith('get obsidian:') || s.startsWith('getting 2 obsidian') || s.startsWith('get:'), from, 15_000);
      await sleep(8000);
    } finally {
      await b.command('!stop');
      nav.setProtect(() => undefined);
    }
    const said = b.said.slice(from);
    notes.push(`base: "${said.join(' | ')}"`);
    await sleep(2000);
    const cells = await Promise.all([0, 1, 2].map((dx) => block(b, { ...pool, x: pool.x + dx })));
    notes.push(`base: the pool after: ${cells.join(', ')}; water buckets ${count(b, 'water_bucket')}`);
    expect(said[0]).toMatch(/^get obsidian: no water poured: the obsidian it would make at -?\d+ 150 -?\d+ could not be dug \(inside the base round home \(protectRadius\)\); mining obsidian instead$/);
    expect(said.some((s) => s.startsWith('getting 2 obsidian: water poured'))).toBe(false);
    expect(cells).toEqual(['lava', 'lava', 'lava']);
    expect(count(b, 'water_bucket')).toBe(1);
    await truthRetry(b, 'fill', [pool.x - 1, 150, pool.z - 1, pool.x + 3, 151, pool.z + 1, 'air']);
    await truthRetry(b, 'fill', [pool.x - 1, 150, pool.z - 1, pool.x + 3, 150, pool.z + 1, 'stone']);
  }, 120_000);

  it('strip: lava 1 x 10 in the open: one block got, the made blocks left said in the end line', async () => {
    const b = bot!;
    const s0 = { x: area.x - 12, y: 150, z: area.z - 10 };
    await truthRetry(b, 'fill', [s0.x - 1, 149, s0.z - 1, s0.x + 10, 149, s0.z + 1, 'stone']);
    await truthRetry(b, 'fill', [s0.x, 150, s0.z, s0.x + 9, 150, s0.z, 'lava']);
    await dimTeleport(b, 'overworld', { x: s0.x - 3 + 0.5, y: 151, z: s0.z - 3 + 0.5 }, 0);
    await kit(b);
    const from = b.said.length;
    await b.command('!get obsidian 1');
    const end = await b.reply((s) => /^get obsidian: \d+\/1 got/.test(s) || s.startsWith('get obsidian: no'), from, 120_000);
    notes.push(`strip: "${b.said.slice(from).join(' | ')}"`);
    await sleep(2000);
    const cells: string[] = [];
    for (let dx = 0; dx < 10; dx++) cells.push(await block(b, { ...s0, x: s0.x + dx }));
    const obsidian = cells.filter((c) => c === 'obsidian').length;
    notes.push(`strip: after: ${cells.join(',')} (obsidian ${obsidian})`);
    expect(end).toMatch(/^get obsidian: 1\/1 got/);
    const left = Number(/; (\d+) made obsidian left on the lava$/.exec(end)?.[1] ?? NaN);
    expect(left).toBe(obsidian);
    expect(count(b, 'water_bucket')).toBe(1);
    await truthRetry(b, 'fill', [s0.x - 1, 150, s0.z - 1, s0.x + 10, 151, s0.z + 1, 'air']);
    await truthRetry(b, 'fill', [s0.x - 1, 150, s0.z - 1, s0.x + 10, 150, s0.z + 1, 'stone']);
  }, 180_000);
});
