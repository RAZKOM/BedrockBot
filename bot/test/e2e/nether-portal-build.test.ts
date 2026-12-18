// e2e (tag @bds), docs/nether.md "Building a portal", docs/get.md "Obsidian from lava" (Track NP1): on bds-nether, one
// afk-task bot on a stone platform at y 150 of a random far overworld area (nothing of the generated terrain near):
//   build      the bot carries 10 obsidian, a flint and steel and some cobblestone; `!portal build` says the preview,
//              `!portal yes` builds the 4x5 frame without corners and lights it: the server holds portal blocks in
//              its 2 x 3 inside (truth:block), the `portal` waypoint is it, the book says it was built by the bot
//   trip       `!nether` through the new portal and `!overworld` back: both ends in the book, linked
//   refused    `!portal build` inside a closed room of planks wider than the search: refused, said why, nothing placed
//   lava       a 2 x 1 pool of still lava in the platform (a test world only), the bot with a water bucket and a
//              diamond pickaxe, `obsidianFromLava` on: `!get obsidian 2` pours, takes the water back, digs 2
// Env: NETHER_BDS_HOST / NETHER_BDS_PORT / NETHER_BDS_CONTAINER (nether-truth.ts), NETHER_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { waypointStoreOf } from '../../src/chat/commands-nav.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { portalBookOf } from '../../src/tasks/portal-book.ts';
import { dimTeleport, E2E, hdist, netherCmd, prepareServer, privateArea, sleep, startNetherBot, truthDimension, truthRetry, until, type NetherBot } from './nether-truth.ts';

interface TruthBlock {
  typeId: string;
  states: Record<string, unknown>;
}

describe.skipIf(!E2E)('@bds nether: a portal built and lit, obsidian from lava (Track NP1)', () => {
  const notes: string[] = [];
  let bot: NetherBot | undefined;
  let area: { x: number; z: number };
  let base: Vec3 | undefined;

  const block = async (b: NetherBot, p: Vec3): Promise<string> => (await truthRetry<TruthBlock>(b, 'block', [p.x, p.y, p.z])).typeId.replace(/^minecraft:/, '');
  const count = (b: NetherBot, item: string): number => b.built.mobility!.world.inventory.count(item);

  beforeAll(async () => {
    await prepareServer();
    area = privateArea();
    bot = await startNetherBot('PortalB');
    const b = bot;
    await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: 152, z: area.z + 0.5 }, -90).catch(() => undefined);
    await truthRetry(b, 'fill', [area.x - 12, 150, area.z - 12, area.x + 12, 150, area.z + 12, 'stone']);
    await truthRetry(b, 'fill', [area.x - 12, 151, area.z - 12, area.x + 12, 158, area.z + 12, 'air']);
    await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: 151, z: area.z + 0.5 }, -90);
    await netherCmd('clear', b.name);
    await netherCmd('give', b.name, 'obsidian', '10');
    await netherCmd('give', b.name, 'flint_and_steel', '1');
    await netherCmd('give', b.name, 'cobblestone', '16');
    await until(() => (count(b, 'obsidian') >= 10 && count(b, 'flint_and_steel') >= 1 ? true : undefined), 10_000, 'the kit');
    notes.push(`area ${area.x} ${area.z}`);
  }, 180_000);

  afterAll(async () => {
    console.log(`[nether-portal-build] ${notes.join('\n[nether-portal-build] ')}`);
    await bot?.stop();
  }, 60_000);

  it('!portal build: the preview, then yes: the frame built and lit, the waypoint and the book', async () => {
    const b = bot!;
    let from = b.said.length;
    await b.command('!portal build');
    const pre = await b.reply((s) => s.startsWith('portal: !portal yes') || s.startsWith('portal: no place') || s.startsWith('portal: short'), from, 15_000);
    notes.push(`preview: ${b.said.slice(from).join(' | ')}`);
    expect(pre).toBe('portal: !portal yes builds it; !portal no drops it');
    expect(b.said.slice(from).join(' ')).toMatch(/a 4x5 frame at -?\d+ \d+ -?\d+ spanning [xz] .*: 10 obsidian \(10 carried\); flint_and_steel carried/);
    from = b.said.length;
    const t0 = Date.now();
    await b.command('!portal yes');
    const end = await b.reply((s) => s.startsWith('portal: built and lit') || s.startsWith('portal: not built'), from, 180_000);
    notes.push(`!portal yes: "${end}" after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    expect(end).toMatch(/^portal: built and lit at -?\d+ \d+ -?\d+ \(10 obsidian placed, \d+ dug\) in \d+ s; the portal waypoint is this one/);
    const m = /at (-?\d+) (\d+) (-?\d+)/.exec(end)!;
    base = { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) };
    // the server's blocks: portal in the inside, obsidian under it
    expect(await block(b, base)).toBe('portal');
    expect(await block(b, { ...base, y: base.y + 2 })).toBe('portal');
    expect(await block(b, { ...base, y: base.y - 1 })).toBe('obsidian');
    expect(await block(b, { ...base, y: base.y + 3 })).toBe('obsidian');
    expect(count(b, 'obsidian')).toBe(0);
    const wp = waypointStoreOf(b.task)!.get('portal');
    expect(wp && hdist(wp, base) <= 1.5 && wp.y === base.y).toBe(true);
    expect(portalBookOf(b.task)?.find(0, base)?.built).toBe(true);
  }, 240_000);

  it('!nether through the new portal and !overworld back: both ends in the book, linked', async () => {
    const b = bot!;
    let from = b.said.length;
    await b.command('!nether');
    const there = await b.reply((s) => s.startsWith('in the nether') || s.startsWith('nether:'), from, 120_000);
    notes.push(`!nether: "${there}"`);
    expect(there).toMatch(/^in the nether at the portal /);
    expect((await truthDimension(b)).dimension).toBe('nether');
    await sleep(2000);
    from = b.said.length;
    await b.command('!overworld');
    const back = await b.reply((s) => s.startsWith('in the overworld') || s.startsWith('overworld:'), from, 120_000);
    notes.push(`!overworld: "${back}"`);
    expect(back).toMatch(/^in the overworld at the portal /);
    const t = await truthDimension(b);
    expect(t.dimension).toBe('overworld');
    // the server links the Nether's portal to the nearest overworld portal round (x * 8, z * 8): in a test world with
    // portals of earlier runs that may be another one (seen: 319 blocks off); the book has whichever it was
    const off = hdist(t.location, { x: base!.x + 0.5, z: base!.z + 0.5 });
    notes.push(`back ${off.toFixed(1)} blocks from the portal built${off > 5 ? ' (linked to an older portal of this world)' : ''}`);
    const book = portalBookOf(b.task)!;
    expect(book.find(0, { x: Math.floor(t.location.x), y: Math.floor(t.location.y), z: Math.floor(t.location.z) })).toBeDefined();
    const ow = book.find(0, base!);
    expect(ow?.built).toBe(true);
    expect(ow?.link?.dim).toBe(1);
    from = b.said.length;
    await b.command('!portal status');
    const known = await b.reply((s) => s.startsWith('portals I know'), from, 10_000);
    notes.push(`status: "${known}"`);
    // `<->` when the way back came to it, `->` when the Nether's portal led to an older one
    expect(known).toMatch(/overworld -?\d+ \d+ -?\d+ \(built by me\) <?-> nether /);
    if (off > 5) await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: 151, z: area.z + 0.5 }, -90);
  }, 300_000);

  it('!portal build inside a closed room of planks: refused with the reason, nothing placed', async () => {
    const b = bot!;
    const c = { x: area.x - 40, z: area.z - 40 };
    await dimTeleport(b, 'overworld', { x: c.x + 0.5, y: 152, z: c.z + 0.5 }, 0).catch(() => undefined);
    // a closed room 23 x 23 x 4 inside, on its own floor away from the portal: wider than the search (8 blocks round
    // the place named; a smaller room got a frame outside it, 3 off its wall), too low for the frame, its walls a build
    await truthRetry(b, 'fill', [c.x - 16, 150, c.z - 16, c.x + 16, 150, c.z + 16, 'stone']);
    await truthRetry(b, 'fill', [c.x - 16, 151, c.z - 16, c.x + 16, 158, c.z + 16, 'air']);
    await truthRetry(b, 'fill', [c.x - 12, 150, c.z - 12, c.x + 12, 156, c.z + 12, 'oak_planks']);
    await truthRetry(b, 'fill', [c.x - 11, 151, c.z - 11, c.x + 11, 154, c.z + 11, 'air']);
    await dimTeleport(b, 'overworld', { x: c.x + 0.5, y: 151, z: c.z + 0.5 }, 0);
    await netherCmd('give', b.name, 'obsidian', '10');
    const from = b.said.length;
    await b.command('!portal build');
    const r = await b.reply((s) => s.startsWith('portal:'), from, 15_000);
    notes.push(`in a build: "${r}"`);
    // Track RF31: a target under a built roof is refused as inside a build before any search
    expect(r).toMatch(/^portal: -?\d+ \d+ -?\d+ is inside a build \(a built roof over it\): no frame there/);
    await sleep(1000);
    expect(count(b, 'obsidian')).toBe(10);
    await truthRetry(b, 'fill', [c.x - 12, 151, c.z - 12, c.x + 12, 156, c.z + 12, 'air']);
  }, 120_000);

  it('!get obsidian 2 with obsidianFromLava on: water poured on still lava, taken back, the obsidian dug', async () => {
    const b = bot!;
    // a pool of still lava 2 x 1 sunk into the platform, a stone wall under it; the bot 4 off on the stone
    const pool = { x: area.x + 6, y: 150, z: area.z + 8 };
    await dimTeleport(b, 'overworld', { x: pool.x + 0.5, y: 152, z: pool.z - 4 + 0.5 }, 0).catch(() => undefined);
    await truthRetry(b, 'fill', [pool.x - 1, 149, pool.z - 1, pool.x + 2, 149, pool.z + 1, 'stone']);
    await truthRetry(b, 'fill', [pool.x, 150, pool.z, pool.x + 1, 150, pool.z, 'lava']);
    await dimTeleport(b, 'overworld', { x: pool.x + 0.5, y: 151, z: pool.z - 4 + 0.5 }, 0);
    await netherCmd('clear', b.name);
    await netherCmd('give', b.name, 'water_bucket', '1');
    await netherCmd('give', b.name, 'diamond_pickaxe', '1');
    await until(() => (count(b, 'water_bucket') >= 1 && count(b, 'diamond_pickaxe') >= 1 ? true : undefined), 10_000, 'the lava kit');
    await sleep(1000);
    // off (the default): the miner, never the pour
    expect(b.settings.get('obsidianFromLava')).toBe(false);
    b.settings.set('obsidianFromLava', true);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!get obsidian 2');
    const start = await b.reply((s) => s.startsWith('getting 2 obsidian'), from, 15_000);
    notes.push(`start: "${start}"`);
    const end = await b.reply((s) => s.startsWith('get obsidian:'), from, 240_000);
    notes.push(`!get obsidian 2: "${end}" after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    expect(end).toMatch(/^get obsidian: 2\/2 got \(2 made from lava, 2 dug\)/);
    expect(count(b, 'obsidian')).toBeGreaterThanOrEqual(2);
    expect(count(b, 'water_bucket')).toBe(1);
    // nothing of the pool is left as lava, and no water stands where it was poured
    expect(await block(b, pool)).not.toBe('lava');
    expect(await block(b, { ...pool, x: pool.x + 1 })).not.toBe('lava');
    const hurt = b.logs.filter((l) => /hurt by lava|on fire|died/.test(l));
    expect(hurt).toEqual([]);
    b.settings.set('obsidianFromLava', false);
  }, 300_000);
});
