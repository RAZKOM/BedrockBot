// e2e (tag @bds), Track RF52 (Realm check 48), docs/crafting.md "The crafter", docs/home.md "The Silk Touch
// pickaxe": on bds-home (flat, peaceful, truth pack), one afk-task bot in its own random area, home set where it stands,
// autoUnload off.
//   room     a room floored with oak planks 9 round home; a crafting table 1 east and 1 north of the feet with a furnace
//            on its top (the face toward the eye) and a chest on its west side, its south face clear; the bot carries
//            9 iron ingots and no table or planks: `!craft iron_block 1` uses the room's table (on b1fac629: `not
//            visible`, no table to set down, `made no iron_block (no_table)`)
//   near     the planks 2 round home, the bot carrying a crafting table: it is set down on the grass past the planks
//            and picked up again (on b1fac629: `no free cell next to the bot`, no_table)
//   floor    the planks 9 round home: no natural ground within 6, the table set down on the planks by the feet and
//            picked up again (on b1fac629: no_table)
//   machine  the bot's Silk Touch pickaxe put into a chest with a hopper over it (a machine's chest by cookerMachine):
//            `!vault status` counts it and `!get silk_touch_pickaxe` takes it back out of that chest (on b1fac629: none
//            seen, `Silk Touch pickaxe: none`, the job looks for a book)
// Env: HOME_BDS_HOST / HOME_BDS_PORT / HOME_BDS_CONTAINER (home-truth.ts), HOME_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isSilkPickaxe } from '../../src/skills/home/ender.ts';
import type { Hotbar } from '../../src/world/hotbar.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { clearAreaHome, E2E, FEET_Y, homeCmd, prepareServer, privateArea, sleep, startHomeBot, teleport, truthLoaded, until, type HomeBot } from './home-truth.ts';

const F = FEET_Y;

describe.skipIf(!E2E)('@bds home: Realm check 48 (Track RF52)', () => {
  const area = privateArea();
  const c = { x: area.x, z: area.z };
  const at = (dx: number, dz: number, dy = 0): Vec3 => ({ x: c.x + dx, y: F + dy, z: c.z + dz });
  const TABLE = at(1, -1);
  const MACHINE = at(-4, 4);
  const notes: string[] = [];
  let bot: HomeBot | undefined;

  const set = (p: Vec3, block: string): Promise<void> => homeCmd('setblock', String(p.x), String(p.y), String(p.z), block);
  const where = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
  const planks = (r: number): Promise<void> => truthLoaded(bot!.truth, 'fill', [c.x - r, F - 1, c.z - r, c.x + r, F - 1, c.z + r, 'oak_planks']);
  const grass = (): Promise<void> => truthLoaded(bot!.truth, 'fill', [c.x - 12, F - 1, c.z - 12, c.x + 12, F - 1, c.z + 12, 'grass_block']);
  const home = async (b: HomeBot): Promise<void> => {
    await teleport(b, { x: c.x + 0.5, y: F, z: c.z + 0.5 });
    await b.built.mobility!.loop.waitTicks(10);
  };
  const inv = (b: HomeBot) => b.built.mobility!.world.inventory;
  const tables = (r = 9): Vec3[] => {
    const out: Vec3[] = [];
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (const dy of [-1, 0, 1]) {
      const p = at(dx, dz, dy);
      if (bot!.built.mobility!.world.blockAt(p)?.name === 'crafting_table') out.push(p);
    }
    return out;
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startHomeBot('Rf52');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await home(b);
    await clearAreaHome(b.truth, c, 14, 5);
    await home(b);
    b.task.home!.set({ x: c.x, y: F, z: c.z });
    await homeCmd('time', 'set', 'noon');
  }, 240_000);

  afterAll(async () => {
    if (bot) {
      for (const p of [MACHINE, at(-1, -1)]) await truthLoaded(bot.truth, 'container', [p.x, p.y, p.z, 'clear']).catch(() => undefined);
      await bot.truth.cleanup().catch(() => undefined);
      await clearAreaHome(bot.truth, c, 14, 5).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[rf52-home e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  const run = async (b: HomeBot, cmd: string, end: (s: string) => boolean, ms = 180_000): Promise<string> => {
    const from = b.said.length;
    const t0 = Date.now();
    await b.command(cmd);
    const line = await b.reply(end, from, ms);
    await sleep(300);
    notes.push(`${cmd} -> ${b.said.slice(from).join(' | ')} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return line;
  };
  const craftEnd = (s: string): boolean => /^crafted |^craft: (made no|stopped)/.test(s);
  const kit = async (b: HomeBot, items: [string, number][]): Promise<void> => {
    await b.truth.ok('clear', [b.name]);
    for (const [name, n] of items) await b.truth.ok('give', [b.name, name, n]);
    await until(() => (items.every(([name, n]) => inv(b).count(name) === n) && inv(b).slots.slice(0, 36).filter(Boolean).length === items.length ? true : undefined), 10_000, 'the kit in the model');
  };

  it('room: a table under a furnace with a chest beside it, on a plank floor: used by its clear south face', async () => {
    const b = bot!;
    await planks(9);
    await set(TABLE, 'crafting_table');
    await set(at(1, -1, 1), 'furnace');
    await set(at(0, -1), 'chest');
    await home(b);
    await kit(b, [['iron_ingot', 9]]);
    const logFrom = b.logs.length;
    const end = await run(b, '!craft iron_block 1', craftEnd, 90_000);
    notes.push(`room log: ${b.logs.slice(logFrom).filter((l) => l.includes('craft')).slice(-4).join(' | ')}`);
    expect(end).toMatch(/^crafted 1 iron_block \(9 iron_ingot used\) in [\d.]+ s$/);
    expect(inv(b).count('iron_block')).toBe(1);
    expect(tables()).toEqual([TABLE]); // no table of its own set down
    for (const p of [TABLE, at(1, -1, 1), at(0, -1)]) await set(p, 'air');
  }, 180_000);

  it('near: a plank floor 2 round home, a table carried: set down on the grass past the planks, then picked up', async () => {
    const b = bot!;
    await grass();
    await planks(2);
    await home(b);
    await kit(b, [['iron_ingot', 9], ['crafting_table', 1]]);
    const logFrom = b.logs.length;
    const end = await run(b, '!craft iron_block 1', craftEnd, 90_000);
    const why = b.logs.slice(logFrom).filter((l) => /natural ground|free cell|crafting table/.test(l));
    notes.push(`near log: ${why.join(' | ')}`);
    expect(end).toMatch(/^crafted 1 iron_block \(9 iron_ingot used\) in [\d.]+ s; crafting table placed and picked up$/);
    expect(why.some((l) => l.includes('no free cell next to the bot on natural ground: the table went'))).toBe(true);
    expect(inv(b).count('crafting_table')).toBe(1);
    expect(tables()).toEqual([]);
  }, 180_000);

  it('floor: the planks 9 round home: the table set down on the built floor by the feet, then picked up', async () => {
    const b = bot!;
    await planks(9);
    await home(b);
    await kit(b, [['iron_ingot', 9], ['crafting_table', 1]]);
    const logFrom = b.logs.length;
    const end = await run(b, '!craft iron_block 1', craftEnd, 90_000);
    const why = b.logs.slice(logFrom).filter((l) => /natural ground|free cell|built floor/.test(l));
    notes.push(`floor log: ${why.join(' | ')}`);
    expect(end).toMatch(/^crafted 1 iron_block \(9 iron_ingot used\) in [\d.]+ s; crafting table placed and picked up$/);
    expect(why.some((l) => l.includes('no natural ground near for a crafting table: set down on the built floor'))).toBe(true);
    expect(inv(b).count('crafting_table')).toBe(1);
    expect(tables()).toEqual([]);
    await grass();
  }, 180_000);

  it("machine: the bot's Silk Touch pickaxe in a chest under a hopper: counted by `!vault status`, taken back by `!get silk_touch_pickaxe`", async () => {
    const b = bot!;
    await home(b);
    await kit(b, [['cobblestone', 1]]);
    await b.truth.ok('setslot', [b.name, 8, 'diamond_pickaxe', 1, 0]);
    await until(() => (inv(b).slots[8]?.name === 'diamond_pickaxe' ? true : undefined), 5000, 'the pickaxe in slot 8');
    const mob = b.built.mobility!;
    const hotbar = b.task.pve?.hotbar ?? (mob.skills as unknown as { parts: { hotbar?: Hotbar } }).parts.hotbar;
    hotbar?.select(8);
    await mob.loop.waitTicks(10);
    await homeCmd('enchant', b.name, 'silk_touch', '1');
    await until(() => (isSilkPickaxe(inv(b).slots[8]) ? true : undefined), 5000, 'Silk Touch on the pickaxe');
    hotbar?.select(0);
    await mob.loop.waitTicks(5);
    await set(MACHINE, 'chest');
    const put = await run(b, `!put diamond_pickaxe in ${where(MACHINE)}`, (s) => /^put\b/.test(s) && !s.startsWith('put: putting'), 120_000);
    notes.push(`put: ${put}`);
    await until(() => (!inv(b).slots.slice(0, 36).some((s) => isSilkPickaxe(s)) ? true : undefined), 10_000, 'the pickaxe put away');
    // a hopper over the chest, pointing down into it: the chest is a machine's now (cookerMachine)
    await set(at(-4, 4, 1), 'hopper');
    await home(b);
    await run(b, '!chests scan', (s) => /^chests: \d+ within /.test(s), 120_000);
    const rec = b.home.memory().all().find((r) => r.x === MACHINE.x && r.z === MACHINE.z);
    notes.push(`the chest's record: ${JSON.stringify({ contents: rec?.contents, silk: rec?.silk })}`);
    expect(rec?.silk).toMatchObject({ diamond_pickaxe: 1 });
    const from = b.said.length;
    await b.command('!vault status');
    await b.reply((s) => s.startsWith('vault: Silk Touch pickaxe:'), from, 30_000);
    const status = b.said.slice(from).find((s) => s.startsWith('vault: Silk Touch pickaxe:'));
    notes.push(`!vault status: ${b.said.slice(from).join(' | ')}`);
    expect(status).toBe('vault: Silk Touch pickaxe: none carried; 1 in the chests at home (!get silk_touch_pickaxe takes it)');
    const got = await run(b, '!get silk_touch_pickaxe', (s) => s.startsWith('get silk_touch_pickaxe:'), 180_000);
    expect(got).toMatch(/^get silk_touch_pickaxe: took the diamond pickaxe with Silk Touch out of the chests at home \(slot \d+\); it picks my ender chest up again$/);
    expect(inv(b).slots.slice(0, 36).some((s) => isSilkPickaxe(s))).toBe(true);
    expect((await b.truth.box(MACHINE)).counts.diamond_pickaxe ?? 0).toBe(0);
    // the chat's form after the whole line (over 80 bytes)
    const short = b.said.slice(from).find((s) => /^get silk_touch_pickaxe: took mine back from the chests at home \(slot \d+\)$/.test(s));
    expect(short).toBeDefined();
    await set(at(-4, 4, 1), 'air');
  }, 420_000);
});
