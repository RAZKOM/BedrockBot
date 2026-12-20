// e2e (tag @bds), Track RF57 (Realm check 53), docs/build.md "A split smelt": a smelt from the home chests on bds-home.
// A flat home with two chests 4 blocks off the home point: STOCK (12 raw iron, 8 coal) and COOKERS (2 blast furnaces,
// 14 furnaces), as on the Realm, where the idle unload stored the 12 raw iron just mined and a chest held 2 blast
// furnaces and 14 furnaces.
//   input    the bot carries a stone pickaxe only: `!smelt raw_iron 12` takes the 12 raw iron and 2 coal out of STOCK and
//            the 2 blast furnaces out of COOKERS, crafts none, smelts in them and picks them up (before: `smelt:
//            nothing to smelt (no raw_iron ... carried)`).
//   stocked  16 raw iron and 4 coal carried, no cooker material: `!smelt raw_iron 16` in the 2 blast furnaces out of
//            COOKERS (before: one furnace, `too little cobblestone`, the furnace crafted from the chest's cobblestone
//            or none at all).
// RF57_BEFORE=1: a run of the base source (the notes say `before`). Env: HOME_BDS_HOST / HOME_BDS_PORT /
// HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1, RF57_LOG=<file> (the bot's smelter lines of each case),
// RF57_ONLY=input,stocked (those cases only).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { clearAreaHome, E2E, FEET_Y, prepareServer, privateArea, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const BEFORE = process.env.RF57_BEFORE === '1';
const skip = (k: string): boolean => process.env.RF57_ONLY !== undefined && !process.env.RF57_ONLY.split(',').includes(k);

describe.skipIf(!E2E)('@bds Track RF57: a smelt from the home chests (bds-home)', () => {
  const notes: string[] = [];
  let bot: HomeBot | undefined;
  const c = privateArea();
  const HOME = { x: c.x, y: FEET_Y, z: c.z };
  const STOCK = { x: c.x + 4, y: FEET_Y, z: c.z - 3 };
  const COOKERS = { x: c.x + 4, y: FEET_Y, z: c.z + 3 };

  /** the cells the bot set its cookers down on (its log). */
  const placedIn = (b: HomeBot, from: number): Vec3[] =>
    b.logs
      .slice(from)
      .map((l) => /smelter: placed \w+ at (-?\d+) (-?\d+) (-?\d+)/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) }));

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf57Smelt');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, { x: HOME.x + 0.5, y: HOME.y, z: HOME.z + 0.5 });
    await clearAreaHome(b.truth, c, 20, 6);
    for (const p of [STOCK, COOKERS]) await truthLoaded(b.truth, 'set', [p.x, p.y, p.z, 'chest']);
    b.task.home?.set({ x: HOME.x + 0.5, y: HOME.y, z: HOME.z + 0.5 });
    await b.built.mobility!.loop.waitTicks(10);
  }, 300_000);

  afterAll(async () => {
    if (bot) {
      for (const p of [STOCK, COOKERS]) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 20, 6).catch(() => undefined);
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    const text = `[rf57-smelt-home e2e${BEFORE ? ' before' : ''}]\n  ${notes.join('\n  ')}`;
    console.log(text);
    if (process.env.RF57_LOG) appendFileSync(process.env.RF57_LOG, `${text}\n`);
  }, 300_000);

  /** one smelt: the kit carried, the two chests filled and read, the command, its lines, what was set down and crafted. */
  async function run(b: HomeBot, label: string, kit: readonly (readonly [string, number])[], stock: readonly (readonly [string, number])[], command: string) {
    await b.truth.ok('clear', [b.name]);
    for (const [item, n] of kit) await b.truth.ok('give', [b.name, item, n]);
    for (const p of [STOCK, COOKERS]) await truthLoaded(b.truth, 'container', [p.x, p.y, p.z, 'clear']);
    for (const [item, n] of stock) await b.truth.chestPut(STOCK, item, n);
    await b.truth.chestPut(COOKERS, 'blast_furnace', 2);
    await b.truth.chestPut(COOKERS, 'furnace', 14);
    await teleport(b, { x: HOME.x + 0.5, y: HOME.y, z: HOME.z + 0.5 });
    await until(() => (b.built.mobility!.world.inventory.count('stone_pickaxe') > 0 ? true : undefined), 10_000, 'the kit');
    await b.home.logistics.scan(() => false, { force: true, only: [STOCK, COOKERS] });
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(command);
    const start = await b.reply((s) => s.startsWith('smelting') || s.startsWith('smelt:'), from, 20_000).catch(() => '(no start line)');
    const end = start.startsWith('smelt:') ? start : await b.reply((s) => s.startsWith('smelted') || s.startsWith('smelt:'), from + 1, 300_000).catch(() => '(no end line)');
    if (end === '(no end line)') await b.command('!stop');
    const ms = Date.now() - t0;
    await b.built.mobility!.loop.waitTicks(20);
    const cells = placedIn(b, logFrom);
    const crafted = b.logs.slice(logFrom).filter((l) => /craft (blast_furnace|furnace)/.test(l));
    const stockAfter = await b.truth.box(STOCK);
    const cookersAfter = await b.truth.box(COOKERS);
    const inv = b.built.mobility!.world.inventory;
    if (process.env.RF57_LOG) appendFileSync(process.env.RF57_LOG, `--- ${label}\n${b.logs.slice(logFrom).filter((l) => /cook|smelt|supply|craft|furnace|place|dig|goto|bring|withdraw/.test(l)).join('\n')}\n`);
    notes.push(
      `${label}: ${start} | ${end}; ${(ms / 1000).toFixed(1)} s; set down ${cells.map((p) => `${p.x} ${p.y} ${p.z}`).join(', ') || 'none'}; crafted ${crafted.length}; STOCK ${JSON.stringify(stockAfter.counts)}; COOKERS ${JSON.stringify(cookersAfter.counts)}; carried ${inv.count('iron_ingot')} iron_ingot, ${inv.count('blast_furnace')} blast_furnace`,
    );
    return { start, end, ms, cells, crafted, stockAfter, cookersAfter, ingots: inv.count('iron_ingot') };
  }

  it.skipIf(skip('input'))('input: the 12 raw iron, 2 coal and the 2 blast furnaces out of the home chests, none crafted (before: `nothing to smelt`)', async () => {
    const r = await run(
      bot!,
      'input',
      [['stone_pickaxe', 1]],
      [
        ['raw_iron', 12],
        ['coal', 8],
      ],
      '!smelt raw_iron 12',
    );
    expect(r.start).toMatch(/^smelting 12 raw_iron: 12 out of the chests at home first, about \d+ (s|min)$/); // (Track RF58: the estimate)
    expect(r.end).toMatch(/^smelted 12 iron_ingot in 2 of my own blast furnaces .*; picked up 2$/);
    expect(r.ingots).toBe(12);
    expect(r.stockAfter.counts.raw_iron ?? 0).toBe(0);
    expect(r.cookersAfter.counts.blast_furnace ?? 0).toBe(0);
    expect(r.cookersAfter.counts.furnace ?? 0).toBe(14);
    expect(r.crafted).toEqual([]);
  }, 600_000);

  it.skipIf(skip('stocked'))('stocked: 16 raw iron carried, the 2 blast furnaces of the chest used, none crafted (before: one furnace)', async () => {
    const r = await run(
      bot!,
      'stocked',
      [
        ['stone_pickaxe', 1],
        ['raw_iron', 16],
        ['coal', 4],
      ],
      [],
      '!smelt raw_iron 16',
    );
    expect(r.start).toMatch(/^smelting 16 raw_iron in 2 of my own blast furnaces \(8 each\), about \d+ s; 2 cookers out of the chests at home$/);
    expect(r.end).toMatch(/^smelted 16 iron_ingot in 2 of my own blast furnaces .*; picked up 2$/);
    expect(r.cookersAfter.counts.blast_furnace ?? 0).toBe(0);
    expect(r.crafted).toEqual([]);
  }, 600_000);
});
