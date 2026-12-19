// e2e (tag @bds), Track ST1, docs/home.md "The Silk Touch pickaxe", decision 0163 addendum: `!get silk_touch_pickaxe`
// with no Silk Touch book at home makes one at an enchanting table, on bds-home (flat, peaceful, truth pack), one afk-task
// bot in its own random area, home set where it stands.
//   corner    a chest at home holds 128 books, 32 oak logs, 8 obsidian, a diamond block, 64 lapis and a plain diamond
//             pickaxe; an anvil stands by home; no table anywhere near; the bot at level 100 with silkRollLevels 60:
//             the plan line first, then the enchanting table and 15 bookshelves crafted and set down 3 off the chest and
//             the anvil (power 15, the `enchanting` waypoint at the table), books rolled until Silk Touch, and a diamond
//             pickaxe with Silk Touch at the end (from the table, or a Silk Touch book on it at the anvil); the books made
//             back in a chest at home with their enchantments in the chest memory, the diamonds left over back too
//   offers    the same book read twice at that table gets the same three offers (the seed changes only with an enchant)
//   standing  the Silk Touch pickaxe taken away, a plain one in the chest: a second `!get silk_touch_pickaxe` uses the
//             standing table (its plan line says so) and sets nothing down
//   measure   ST1_RUNS (default 2) more runs on the standing table: the levels, lapis and rolls each took (the notes);
//             the books made go home every time, spread over the two chests once neither has room for all
// On f2e90edf `!get silk_touch_pickaxe` says `get silk_touch_pickaxe: no Silk Touch book at home (an enchanting table or a
// librarian makes one; I do neither)` in 1 s and moves nothing: 0 of 4 pass there.
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1, ST1_RUNS.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enchantControlOf } from '../../src/chat/commands-enchant.ts';
import { waypointStoreOf } from '../../src/chat/commands-nav.ts';
import { isSilkPickaxe } from '../../src/skills/home/ender.ts';
import { tablePower, type Offer } from '../../src/skills/enchant/table.ts';
import { SETTING_DEFS } from '../../src/config/settings.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;
const RUNS = Number(process.env.ST1_RUNS ?? 2);
const END = /^get silk_touch_pickaxe: (made one|a Silk Touch book from|no Silk Touch at|making|setting|the walk|stopped|no place)/;
const MADE = /^get silk_touch_pickaxe: made one(?: at the enchanting table at -?\d+ -?\d+ -?\d+)?: a diamond pickaxe with Silk Touch/;
const cheb = (a: Vec3, b: Vec3): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z));

describe.skipIf(!E2E)('@bds home: Silk Touch at an enchanting table (Track ST1)', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const at = (dx: number, dz: number, dy = 0): Vec3 => ({ x: c.x + dx, y: F + dy, z: c.z + dz });
  const MATS = at(-3, 0);
  const ANVIL = at(0, 4);
  const notes: string[] = [];
  const runs: { run: string; ok: boolean; rolls: number; levels: number; lapis: number; s: number; got: string }[] = [];
  let bot: HomeBot | undefined;
  let table: Vec3 | undefined;

  const set = (p: Vec3, block: string): Promise<void> => homeCmd('setblock', String(p.x), String(p.y), String(p.z), block);
  const world = (b: HomeBot) => b.built.mobility!.world;
  const blocksNear = (b: HomeBot, name: string, o: Vec3, r: number): Vec3[] => world(b).find((x) => x.name === name, { origin: o, radius: r, max: 64 }).map((p) => ({ x: p.x, y: p.y, z: p.z }));

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Silk');
    bot = b;
    b.settings.set('autoUnload', 'off');
    // (a tree before Track ST1 has no such setting: the run on the base goes on to show what it says)
    if ('silkRollLevels' in SETTING_DEFS) b.settings.set('silkRollLevels', '60');
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await clearAreaHome(b.truth, c, 24, 6);
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    b.task.home!.set({ x: c.x, y: F, z: c.z });
    await set(MATS, 'chest');
    await set(at(-3, 1), 'chest'); // a double chest: room for the books made
    await set(ANVIL, 'anvil');
    for (const [id, n, stacks] of [['book', 64, 2], ['oak_log', 32, 1], ['obsidian', 8, 1], ['diamond_block', 1, 1], ['lapis_lazuli', 64, 1], ['diamond_pickaxe', 1, 1]] as const) await b.truth.chestPut(MATS, id, n, stacks);
    await homeCmd('xp', '-30000L', b.name);
    await homeCmd('xp', '100L', b.name);
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      await truthLoaded(bot.truth, 'container', [MATS.x, MATS.y, MATS.z, 'clear']).catch(() => undefined);
      await clearAreaHome(bot.truth, c, 24, 6).catch(() => undefined);
      await homeCmd('xp', '-30000L', bot.name).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[home-silk-table e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}\n  runs:\n    ${runs.map((r) => JSON.stringify(r)).join('\n    ')}`);
  }, 120_000);

  /** One `!get silk_touch_pickaxe`: its start line and its end line, the levels and lapis it took. */
  const silk = async (b: HomeBot, run: string): Promise<{ start: string; end: string }> => {
    const self = world(b).self;
    const lv0 = self.level ?? 0;
    const lapis0 = (await b.truth.counts(b.name)).lapis_lazuli ?? 0;
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!get silk_touch_pickaxe');
    const start = await b.reply((s) => s.startsWith('get silk_touch_pickaxe:'), from, 30_000);
    const end = start.includes(': no Silk Touch book at home:') ? await b.reply((s) => END.test(s), from, 900_000) : start;
    await sleep(500);
    const s = (Date.now() - t0) / 1000;
    notes.push(`${run}: ${b.said.slice(from).join(' | ')} (${s.toFixed(0)} s)`);
    const m = /after (?:(\d+) rolls? \()?(\d+) levels?, (\d+) lapis/.exec(end);
    runs.push({ run, ok: MADE.test(end), rolls: Number(m?.[1] ?? 0), levels: Number(m?.[2] ?? -1), lapis: Number(m?.[3] ?? -1), s: Math.round(s), got: !MADE.test(end) ? 'none' : end.includes(', its book from ') ? 'book, then the anvil' : 'pickaxe from the table' });
    notes.push(`${run}: level ${lv0} -> ${self.level ?? '?'}, lapis carried ${lapis0} -> ${(await b.truth.counts(b.name)).lapis_lazuli ?? 0}`);
    expect(end).not.toMatch(/stay with me/); // the books made go home, over more than one chest when one has no room for all
    return { start, end };
  };

  it('corner: the plan said first, the table and 15 bookshelves set down apart from the chest and the anvil, rolls until Silk Touch, a Silk Touch pickaxe', async () => {
    const b = bot!;
    const inv = world(b).inventory;
    await until(() => ((world(b).self.level ?? 0) >= 100 ? true : undefined), 10_000, 'level 100 in the model');
    const from = b.said.length;
    await b.command('!chests scan');
    expect(await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000)).toMatch(/read [1-9]/);
    expect(blocksNear(b, 'enchanting_table', at(0, 0), 48)).toEqual([]);
    const { start, end } = await silk(b, 'corner');
    expect(start).toBe('get silk_touch_pickaxe: no Silk Touch book at home: I make an enchanting table and 15 bookshelves (needs 46 books: have 128), then roll books for Silk Touch (up to 60 levels: I have 100)');
    notes.push(`silk log:\n    ${b.logs.filter((x) => /silk|enchant|corner/.test(x)).slice(-80).join('\n    ')}`);
    expect(end).toMatch(MADE);
    expect(inv.slots.slice(0, 36).some((s) => isSilkPickaxe(s))).toBe(true);
    // the corner: one table, its power 15 by the table's rule, 15 bookshelves round it, 3 off the chest and the anvil
    const tables = blocksNear(b, 'enchanting_table', at(0, 0), 48);
    expect(tables).toHaveLength(1);
    table = tables[0]!;
    expect(tablePower((p) => world(b).blockAt(p), table).power).toBe(15);
    const shelves = blocksNear(b, 'bookshelf', table, 4);
    expect(shelves).toHaveLength(15);
    for (const p of [table, ...shelves]) {
      expect(cheb(p, MATS)).toBeGreaterThan(2);
      expect(cheb(p, at(-3, 1))).toBeGreaterThan(2);
      expect(cheb(p, ANVIL)).toBeGreaterThan(2);
    }
    expect(waypointStoreOf(b.task)?.get('enchanting')).toMatchObject({ x: table.x, y: table.y, z: table.z, auto: true });
    // the books made at home, noted by their enchantments; the diamonds left over back in the chests
    const recs = b.home.memory().all().filter((r) => Math.abs(r.x - MATS.x) <= 1 && Math.abs(r.z - MATS.z) <= 1);
    const noted = recs.reduce((a, r) => a + Object.values(r.books ?? {}).reduce((x, n) => x + n, 0), 0);
    notes.push(`the chest memory's books: ${JSON.stringify(recs.map((r) => r.books ?? {}))}`);
    const rolls = runs[0]!.rolls;
    expect(noted).toBe(rolls);
    const box = await b.truth.box(MATS);
    const other = await b.truth.box(at(-3, 1));
    notes.push(`the chests after: ${JSON.stringify(box.counts)} / ${JSON.stringify(other.counts)}`);
    expect((box.counts.diamond ?? 0) + (box.size > 27 ? 0 : (other.counts.diamond ?? 0))).toBe(7);
    expect((await b.truth.counts(b.name)).enchanted_book ?? 0).toBe(0);
  }, 1_200_000);

  it('offers: the same book read twice at the table gets the same three offers', async () => {
    const b = bot!;
    const e = enchantControlOf(b.task)!;
    const mob = b.built.mobility!;
    await homeCmd('give', b.name, 'book', '1');
    await homeCmd('give', b.name, 'lapis_lazuli', '3');
    await until(() => (mob.world.inventory.count('book') >= 1 ? true : undefined), 10_000, 'a book carried');
    const g = await mob.skills.goto({ type: 'getToBlock', p: table!, reach: 4 }, { timeoutTicks: 1200 });
    expect(g.ok).toBe(true);
    const slot = mob.world.inventory.slots.findIndex((s) => s?.name === 'book');
    const read = async (): Promise<Offer[]> => (await e.serial(() => e.enchanter.enchant(table!, slot, { kind: 'by', choose: () => ({ ok: false, why: 'read only' }) }))).offers;
    const a = await read();
    const b2 = await read();
    notes.push(`the book's offers read twice: ${JSON.stringify(a.map((o) => [o.cost, o.enchants]))} / ${JSON.stringify(b2.map((o) => [o.cost, o.enchants]))}`);
    expect(a).toHaveLength(3);
    expect(b2.map((o) => [o.cost, o.enchants])).toEqual(a.map((o) => [o.cost, o.enchants]));
    expect(a[2]!.cost).toBe(30);
  }, 120_000);

  it('standing: a second run uses the table that stands and sets nothing down', async () => {
    const b = bot!;
    await homeCmd('clear', b.name, 'diamond_pickaxe');
    await b.truth.chestPut(MATS, 'diamond_pickaxe', 1);
    await homeCmd('xp', '-30000L', b.name);
    await homeCmd('xp', '100L', b.name);
    await until(() => ((world(b).self.level ?? 0) === 100 ? true : undefined), 10_000, 'level 100 in the model');
    await until(() => (world(b).inventory.slots.slice(0, 36).some((s) => isSilkPickaxe(s)) ? undefined : true), 10_000, 'no Silk Touch pickaxe carried');
    const shelves0 = blocksNear(b, 'bookshelf', table!, 4).length;
    const { start, end } = await silk(b, 'standing');
    expect(start).toMatch(new RegExp(`^get silk_touch_pickaxe: no Silk Touch book at home: I roll books for Silk Touch at my enchanting table at ${table!.x} ${table!.y} ${table!.z} \\(15 bookshelves; up to 60 levels: I have \\d+\\)$`));
    expect(end).toMatch(MADE);
    expect(blocksNear(b, 'enchanting_table', at(0, 0), 48)).toEqual([table]);
    expect(blocksNear(b, 'bookshelf', table!, 4)).toHaveLength(shelves0);
  }, 1_200_000);

  it('measure: the levels and lapis more runs take', async () => {
    const b = bot!;
    for (let i = 0; i < RUNS; i++) {
      await homeCmd('clear', b.name, 'diamond_pickaxe');
      // both chests emptied once the first is short of room for the next run's stock (the books made fill them)
      if ((await b.truth.box(MATS)).free < 8) {
        for (const p of [MATS, at(-3, 1)]) await truthLoaded(b.truth, 'container', [p.x, p.y, p.z, 'clear']);
        notes.push(`measure ${i + 1}: the chests emptied first`);
      }
      await b.truth.chestPut(MATS, 'diamond_pickaxe', 1);
      await b.truth.chestPut(MATS, 'book', 64);
      await b.truth.chestPut(MATS, 'lapis_lazuli', 64);
      await homeCmd('xp', '-30000L', b.name);
      await homeCmd('xp', '100L', b.name);
      await until(() => ((world(b).self.level ?? 0) >= 100 ? true : undefined), 10_000, 'level 100 in the model');
      const from = b.said.length;
      await b.command('!chests scan');
      await b.reply((s) => /^chests: \d+ within /.test(s), from, 120_000);
      const { end } = await silk(b, `measure ${i + 1}`);
      expect(end).toMatch(/^get silk_touch_pickaxe: (made one|no Silk Touch at)/);
    }
    const ok = runs.filter((r) => r.ok);
    notes.push(`runs with Silk Touch: ${ok.length} of ${runs.length}; levels ${runs.map((r) => r.levels).join(', ')}; lapis ${runs.map((r) => r.lapis).join(', ')}; rolls ${runs.map((r) => r.rolls).join(', ')}`);
    expect(ok.length).toBeGreaterThanOrEqual(runs.length - 1);
  }, 3_600_000);
});
