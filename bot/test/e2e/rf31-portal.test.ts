// e2e (tag @bds), Track RF31 (docs/nether.md "Building a portal", "Portals the bot knows"; docs/get.md "Obsidian from
// lava"): Realm check 31's portal and lava faults on bds-nether, one afk-task bot on a stone platform at y 150 of a
// random far overworld area:
//   house      `!portal build` inside a small closed house (stone bricks, a spruce floor, a roof): refused in words with
//              the nearest site outside it (before: a frame previewed outside the house, 3 off its wall, no word);
//              the hint previews there; nothing placed
//   book       the portal built on the open platform (the preview's time against the build's, logged), the `portal`
//              waypoint before it far off: the build line's "lists both" and the status agree; then the frame taken
//              away by /fill: `!portal status` says it is gone and the book drops it (before: still listed)
//   deep lava  a pool two deep, `obsidianFromLava` on: `!get obsidian 1` is refused before any water is poured, with the
//              reason (before: poured, left an obsidian lid over the lava, blamed "no more still lava")
// Env: NETHER_BDS_HOST / NETHER_BDS_PORT / NETHER_BDS_CONTAINER (nether-truth.ts), NETHER_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { waypointStoreOf } from '../../src/chat/commands-nav.ts';
import type { Vec3 } from '../../src/connection/types.ts';
import { portalBookOf } from '../../src/tasks/portal-book.ts';
import { dimTeleport, E2E, netherCmd, prepareServer, privateArea, sleep, startNetherBot, truthRetry, until, type NetherBot } from './nether-truth.ts';

interface TruthBlock {
  typeId: string;
  states: Record<string, unknown>;
}

describe.skipIf(!E2E)('@bds RF31: portal refused in a build, the book drops a removed portal, deep lava refused', () => {
  const notes: string[] = [];
  let bot: NetherBot | undefined;
  let area: { x: number; z: number };

  const block = async (b: NetherBot, p: Vec3): Promise<string> => (await truthRetry<TruthBlock>(b, 'block', [p.x, p.y, p.z])).typeId.replace(/^minecraft:/, '');
  const count = (b: NetherBot, item: string): number => b.built.mobility!.world.inventory.count(item);

  beforeAll(async () => {
    await prepareServer();
    area = privateArea();
    bot = await startNetherBot('RF31P');
    const b = bot;
    await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: 152, z: area.z + 0.5 }, -90).catch(() => undefined);
    await truthRetry(b, 'fill', [area.x - 24, 150, area.z - 24, area.x + 24, 150, area.z + 24, 'stone']);
    await truthRetry(b, 'fill', [area.x - 24, 151, area.z - 24, area.x + 24, 158, area.z + 24, 'air']);
    await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: 151, z: area.z + 0.5 }, -90);
    await netherCmd('clear', b.name);
    await netherCmd('give', b.name, 'obsidian', '10');
    await netherCmd('give', b.name, 'flint_and_steel', '1');
    await netherCmd('give', b.name, 'cobblestone', '16');
    await until(() => (count(b, 'obsidian') >= 10 && count(b, 'flint_and_steel') >= 1 ? true : undefined), 10_000, 'the kit');
    notes.push(`area ${area.x} ${area.z}`);
  }, 180_000);

  afterAll(async () => {
    console.log(`[rf31-portal] ${notes.join('\n[rf31-portal] ')}`);
    await bot?.stop();
  }, 60_000);

  it('!portal build inside a small house: refused with the nearest site outside it; the hint previews; nothing placed', async () => {
    const b = bot!;
    // the house: walls x -5..5, z -4..4 round its middle (inside 9 x 7, 4 high), a spruce floor sunk in the platform,
    // a roof; the platform round it open (the search finds ground 3 off its walls, as the Realm's did)
    const h = { x: area.x - 14, z: area.z };
    await truthRetry(b, 'fill', [h.x - 5, 150, h.z - 4, h.x + 5, 155, h.z + 4, 'stone_bricks']);
    await truthRetry(b, 'fill', [h.x - 4, 150, h.z - 3, h.x + 4, 150, h.z + 3, 'spruce_planks']);
    await truthRetry(b, 'fill', [h.x - 4, 151, h.z - 3, h.x + 4, 154, h.z + 3, 'air']);
    await dimTeleport(b, 'overworld', { x: h.x + 2.5, y: 151, z: h.z + 0.5 }, 0);
    await sleep(1500);
    let from = b.said.length;
    await b.command('!portal build');
    const r = await b.reply((s) => s.startsWith('portal:'), from, 15_000);
    notes.push(`in the house: "${b.said.slice(from).join(' | ')}"`);
    const m = /^portal: -?\d+ \d+ -?\d+ is inside a build \(a built roof over it\): no frame there; the nearest place outside it: !portal build (-?\d+) (\d+) (-?\d+)$/.exec(r);
    expect(m, r).not.toBeNull();
    const hint = { x: Number(m![1]), y: Number(m![2]), z: Number(m![3]) };
    expect(hint.x < h.x - 5 || hint.x > h.x + 5 || hint.z < h.z - 4 || hint.z > h.z + 4).toBe(true);
    // no preview kept for a yes
    from = b.said.length;
    await b.command('!portal yes');
    expect(await b.reply((s) => s.startsWith('portal:'), from, 10_000)).toMatch(/^portal: nothing waits for a yes/);
    // the hint previews a frame there
    from = b.said.length;
    await b.command(`!portal build ${hint.x} ${hint.y} ${hint.z}`);
    const pre = await b.reply((s) => s.startsWith('portal: !portal yes') || s.startsWith('portal: no place') || s.includes('inside a build'), from, 15_000);
    notes.push(`the hint: "${b.said.slice(from).join(' | ')}"`);
    expect(pre).toBe('portal: !portal yes builds it; !portal no drops it');
    from = b.said.length;
    await b.command('!portal no');
    await b.reply((s) => s.startsWith('portal:'), from, 10_000);
    expect(count(b, 'obsidian')).toBe(10);
    await truthRetry(b, 'fill', [h.x - 5, 150, h.z - 4, h.x + 5, 155, h.z + 4, 'air']);
    await truthRetry(b, 'fill', [h.x - 5, 150, h.z - 4, h.x + 5, 150, h.z + 4, 'stone']);
  }, 120_000);

  it('built on open ground (the time logged), the waypoint before listed; taken away: said gone and dropped from the book', async () => {
    const b = bot!;
    await dimTeleport(b, 'overworld', { x: area.x + 0.5, y: 151, z: area.z + 0.5 }, -90);
    // the `portal` waypoint before: far off (not loaded), as the Realm's was
    const old = { x: area.x + 3000, y: 70, z: area.z + 3000 };
    waypointStoreOf(b.task)!.set('portal', old);
    let from = b.said.length;
    await b.command('!portal build');
    await b.reply((s) => s.startsWith('portal: !portal yes') || s.startsWith('portal: no place') || s.startsWith('portal: short'), from, 15_000);
    const preview = b.said.slice(from).join(' | ');
    const est = Number(/about (\d+) s/.exec(preview)?.[1] ?? NaN);
    from = b.said.length;
    const t0 = Date.now();
    await b.command('!portal yes');
    const end = await b.reply((s) => s.startsWith('portal: built and lit') || s.startsWith('portal: not built'), from, 180_000);
    const took = (Date.now() - t0) / 1000;
    notes.push(`preview: ${preview}`);
    notes.push(`!portal yes: "${end}" after ${took.toFixed(1)} s (estimate ${est} s)`);
    expect(end).toMatch(new RegExp(`^portal: built and lit at -?\\d+ \\d+ -?\\d+ \\(10 obsidian placed, \\d+ dug\\) in \\d+ s; the portal waypoint is this one \\(it was ${old.x} ${old.y} ${old.z}: !portal status lists both\\)$`));
    // the estimate within 40 % of the build's time (no pickaxe here: the stone floor and the scaffold by hand)
    expect(Math.abs(est - took)).toBeLessThanOrEqual(0.4 * took);
    const mm = /at (-?\d+) (\d+) (-?\d+)/.exec(end)!;
    const base = { x: Number(mm[1]), y: Number(mm[2]), z: Number(mm[3]) };
    expect(await block(b, base)).toBe('portal');
    from = b.said.length;
    await b.command('!portal status');
    const known = await b.reply((s) => s.startsWith('portals I know'), from, 10_000);
    notes.push(`status after the build: "${known}"`);
    expect(known).toContain(`overworld ${base.x} ${base.y} ${base.z} (built by me)`);
    expect(known).toContain(`overworld ${old.x} ${old.y} ${old.z} (the portal waypoint before)`);
    // the frame and its portal taken away after the fact (the bot stands off it, the place still loaded)
    await dimTeleport(b, 'overworld', { x: base.x - 7.5, y: 151, z: base.z + 0.5 }, -90);
    await truthRetry(b, 'fill', [base.x - 2, base.y - 1, base.z - 2, base.x + 3, base.y + 4, base.z + 2, 'air']);
    await truthRetry(b, 'fill', [base.x - 2, base.y - 1, base.z - 2, base.x + 3, base.y - 1, base.z + 2, 'stone']);
    expect(await block(b, base)).toBe('air');
    await sleep(1500);
    from = b.said.length;
    await b.command('!portal status');
    const gone = await b.reply((s) => s.startsWith('gone ('), from, 10_000);
    notes.push(`status after the removal: "${b.said.slice(from).join(' | ')}"`);
    expect(gone).toBe(`gone (no portal block there now, dropped from the book): overworld ${base.x} ${base.y} ${base.z}`);
    expect(b.said.slice(from).join(' ')).not.toContain(`${base.x} ${base.y} ${base.z} (built by me)`);
    expect(portalBookOf(b.task)!.find(0, base)).toBeUndefined();
  }, 300_000);

  it('!get obsidian 1 by a pool two deep, obsidianFromLava on: refused before any water is poured, the reason said', async () => {
    const b = bot!;
    // a 2 x 1 pool two deep sunk into the platform on a stone bed; the bot 4 off on the stone
    const pool = { x: area.x + 6, y: 150, z: area.z + 8 };
    await dimTeleport(b, 'overworld', { x: pool.x + 0.5, y: 152, z: pool.z - 4 + 0.5 }, 0).catch(() => undefined);
    await truthRetry(b, 'fill', [pool.x - 1, 148, pool.z - 1, pool.x + 2, 149, pool.z + 1, 'stone']);
    await truthRetry(b, 'fill', [pool.x, 149, pool.z, pool.x + 1, 150, pool.z, 'lava']);
    await dimTeleport(b, 'overworld', { x: pool.x + 0.5, y: 151, z: pool.z - 4 + 0.5 }, 0);
    await netherCmd('clear', b.name);
    await netherCmd('give', b.name, 'water_bucket', '1');
    await netherCmd('give', b.name, 'diamond_pickaxe', '1');
    await until(() => (count(b, 'water_bucket') >= 1 && count(b, 'diamond_pickaxe') >= 1 ? true : undefined), 10_000, 'the lava kit');
    await sleep(1000);
    b.settings.set('obsidianFromLava', true);
    const from = b.said.length;
    await b.command('!get obsidian 1');
    const r = await b.reply((s) => s.startsWith('get obsidian:') || s.startsWith('getting 1 obsidian'), from, 15_000);
    await b.command('!stop');
    notes.push(`deep pool: "${b.said.slice(from).join(' | ')}"`);
    expect(r).toMatch(/^get obsidian: no water poured: the lava at -?\d+ 150 -?\d+ has more lava under it: obsidian made on it could not be dug/);
    await sleep(3000);
    expect(count(b, 'water_bucket')).toBe(1);
    expect(await block(b, pool)).toBe('lava');
    expect(await block(b, { ...pool, x: pool.x + 1 })).toBe('lava');
    b.settings.set('obsidianFromLava', false);
    await truthRetry(b, 'fill', [pool.x - 1, 149, pool.z - 1, pool.x + 2, 150, pool.z + 1, 'stone']);
  }, 120_000);
});
