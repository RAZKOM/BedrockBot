// e2e (tag @bds), Track SM2: a smelt of more than 8 items split across up to 4 cookers of the bot's own, set down near
// home and picked up again, on a flat, peaceful server with the truth pack (bds-craft by default; the track measured on
// bds-home: CRAFT_BDS_PORT=19196 CRAFT_BDS_CONTAINER=bds-home). By home stand the owner's furnace (3 east), a chest
// beside it and a hopper (3 west): the bot never uses that furnace for a split smelt and sets nothing down within 2 of
// them.
//   iron   64 raw iron, 8 coal, cobblestone, 4 logs, a pickaxe: `!smelt iron 64` (4 furnaces crafted, 16 each)
//   beef   32 beef, 4 coal, cobblestone, 20 logs: `!smelt beef 32` (4 smokers, 8 each); before: `!cook`
//   blast  64 raw iron, 8 coal, 20 iron ingots, 12 smooth stone: 4 blast furnaces (after only)
//   small  8 raw iron, 1 coal: `!smelt iron 8` in one furnace, nothing set down
// SM2_BEFORE=1 only records (the base source, one furnace for everything, runs the same file for the before times).
// Env: CRAFT_BDS_HOST / CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER (craft-truth.ts), CRAFT_VERBOSE=1, SM2_OUT=<file> (the
// lines above), SM2_LOG=<file> (the bot's cooker lines of each case), SM2_ONLY=iron,blast (those cases only).
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/world/types.ts';
import { clearArea, E2E, FEET_Y, loadKit, prepareServer, privateArea, startCraftBot, teleport, truthLoaded, type CraftBot } from './craft-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.SM2_BEFORE === '1';
/** SM2_ONLY=iron,beef: only those cases (a diagnosis run). */
const skip = (k: string): boolean => process.env.SM2_ONLY !== undefined && !process.env.SM2_ONLY.split(',').includes(k);

interface FurnaceSlots {
  typeId: string;
  slots: ({ slot: number; typeId: string; amount: number } | null)[];
}

describe.skipIf(!E2E)('@bds smelt parallel: up to 4 cookers of the bot\'s own (Track SM2)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: CraftBot | undefined;
  const feet = { x: area.x + 0.5, y: F, z: area.z + 0.5 };
  // the owner's things by home
  const ownerFurnace = { x: area.x + 3, y: F, z: area.z };
  const ownerChest = { x: area.x + 3, y: F, z: area.z + 1 };
  const hopper = { x: area.x - 3, y: F, z: area.z };
  const owners = [ownerFurnace, ownerChest, hopper];
  const fill = (b: CraftBot, p: Vec3, block: string) => truthLoaded(b.truth, 'fill', [p.x, p.y, p.z, p.x, p.y, p.z, block]);
  const furnaceOf = (b: CraftBot, p: Vec3) => truthLoaded<FurnaceSlots>(b.truth, 'furnace', [p.x, p.y, p.z]);
  const words = (f: FurnaceSlots): string => f.slots.map((s) => (s ? `${s.amount} ${s.typeId.replace(/^minecraft:/, '')}` : '-')).join(' | ');

  /** the cells the bot set its cookers down on in this case (its log), and the cookers still standing round home. */
  const placedIn = (b: CraftBot, from: number): Vec3[] =>
    b.logs
      .slice(from)
      .map((l) => /smelter: placed \w+ at (-?\d+) (-?\d+) (-?\d+)/.exec(l))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) }));
  const standing = async (b: CraftBot): Promise<string[]> => {
    const out: string[] = [];
    for (let dx = -10; dx <= 10; dx++)
      for (let dz = -10; dz <= 10; dz++) {
        const p = { x: area.x + dx, y: F, z: area.z + dz };
        if (owners.some((q) => q.x === p.x && q.z === p.z)) continue;
        const t = (await truthLoaded<{ typeId: string }>(b.truth, 'block', [p.x, p.y, p.z])).typeId.replace(/^minecraft:/, '');
        if (/furnace|smoker/.test(t)) out.push(`${t} ${p.x} ${p.y} ${p.z}`);
      }
    return out;
  };

  beforeAll(async () => {
    await prepareServer();
    const b = await startCraftBot('SmeltPar');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, feet);
    await clearArea(b.truth, { x: area.x, z: area.z }, 20, 12);
    await fill(b, ownerFurnace, 'furnace');
    await fill(b, ownerChest, 'chest');
    await fill(b, hopper, 'hopper');
    b.task.home?.set({ x: feet.x, y: F, z: feet.z });
    await b.built.mobility!.loop.waitTicks(20);
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await clearArea(bot.truth, { x: area.x, z: area.z }, 20, 12).catch(() => undefined);
      await truthLoaded(bot.truth, 'fill', [area.x - 20, F - 1, area.z - 20, area.x + 20, F - 1, area.z + 20, 'grass_block']).catch(() => undefined);
      await bot.stop();
    }
    const out = `[smelt-parallel e2e${BEFORE ? ' before' : ''}] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`;
    console.log(out);
    if (process.env.SM2_OUT) appendFileSync(process.env.SM2_OUT, `${out}\n`);
  }, 120_000);

  /** one smelt: the kit, the command, its lines, the time, the inventory after, the owner's furnace, what stands. */
  async function run(b: CraftBot, label: string, kit: readonly (readonly [string, number])[], command: string, endWord: string, timeoutMs: number) {
    await loadKit(b, kit);
    // back home between the cases (the last pick-up may end a few blocks off)
    await teleport(b, feet);
    const from = b.said.length;
    const logFrom = b.logs.length;
    const t0 = Date.now();
    await b.command(command);
    const start = await b.reply((s) => s.startsWith('smelting') || s.startsWith('smelt:') || s.startsWith('cooking') || s.startsWith('cook:'), from, 20_000).catch(() => '(no start line)');
    const end = await b.reply((s) => s.startsWith(endWord) || s.startsWith('smelt:') || s.startsWith('cook:'), from, timeoutMs);
    const ms = Date.now() - t0;
    await b.built.mobility!.loop.waitTicks(20);
    const inv = (await b.truth.craftinv(b.name)).counts;
    const owner = await furnaceOf(b, ownerFurnace);
    const left = await standing(b);
    const cells = placedIn(b, logFrom);
    // SM2_LOG=<file>: the bot's cooker, smelter and container lines of the case
    if (process.env.SM2_LOG) appendFileSync(process.env.SM2_LOG, `--- ${label}\n${b.logs.slice(logFrom).filter((l) => /cook|smelt|container|furnace|window|place|dig/.test(l)).join('\n')}\n`);
    notes.push(`${label}: ${start} | ${end}; ${(ms / 1000).toFixed(1)} s; inventory ${JSON.stringify(inv)}; the owner's furnace ${words(owner)}; set down ${cells.map((p) => `${p.x} ${p.y} ${p.z}`).join(', ') || 'none'}; standing ${left.join(', ') || 'none'}`);
    return { start, end, ms, inv, owner, left, cells };
  }

  /** no cooker of the bot's within 2 blocks of the owner's furnace, chest or hopper. */
  const awayFromOwner = (cells: readonly Vec3[]): void => {
    for (const c of cells) for (const o of owners) expect(Math.max(Math.abs(c.x - o.x), Math.abs(c.y - o.y), Math.abs(c.z - o.z)), `${c.x} ${c.y} ${c.z} by ${o.x} ${o.y} ${o.z}`).toBeGreaterThan(2);
  };

  it.skipIf(skip('iron'))('iron: !smelt iron 64 in 4 furnaces of its own, picked up at the end', async () => {
    const b = bot!;
    const r = await run(
      b,
      'iron',
      [
        ['raw_iron', 64],
        ['coal', 8],
        ['cobblestone', 64],
        ['oak_log', 4],
        ['stone_pickaxe', 1],
      ],
      '!smelt iron 64',
      'smelted',
      900_000,
    );
    expect(r.inv.iron_ingot).toBe(64);
    expect(r.inv.raw_iron ?? 0).toBe(0);
    if (BEFORE) return;
    expect(r.start).toMatch(/^smelting 64 raw_iron in 4 of my own furnaces \(16 each\)/);
    expect(r.end).toMatch(/^smelted 64 iron_ingot in 4 of my own furnaces \(\d+ s, fuel 8 coal\); picked up 4$/);
    expect(r.inv.furnace).toBe(4);
    expect(r.cells).toHaveLength(4);
    awayFromOwner(r.cells);
    expect(r.left).toEqual([]);
    expect(r.owner.slots.every((s) => s === null)).toBe(true);
    // 16 items at 200 ticks (160 s) and the crafts, the walks and the takes; one furnace: 640 s
    expect(r.ms).toBeLessThan(300_000);
  }, 960_000);

  it.skipIf(skip('beef'))('beef: !smelt beef 32 in 4 smokers of its own (before: !cook)', async () => {
    const b = bot!;
    const r = await run(
      b,
      'beef',
      [
        ['beef', 32],
        ['coal', 4],
        ['cobblestone', 64],
        ['oak_log', 20],
        ['stone_pickaxe', 1],
      ],
      BEFORE ? '!cook' : '!smelt beef 32',
      BEFORE ? 'cooked' : 'smelted',
      600_000,
    );
    expect(r.inv.cooked_beef).toBe(32);
    expect(r.inv.beef ?? 0).toBe(0);
    if (BEFORE) return;
    expect(r.start).toMatch(/^smelting 32 beef in 4 of my own smokers \(8 each\)/);
    expect(r.end).toMatch(/^smelted 32 cooked_beef in 4 of my own smokers \(\d+ s, fuel 4 coal\); picked up 4$/);
    expect(r.inv.smoker).toBe(4);
    awayFromOwner(r.cells);
    expect(r.left).toEqual([]);
    // 8 items at 100 ticks (40 s) and the crafts; one furnace: 320 s
    expect(r.ms).toBeLessThan(150_000);
  }, 660_000);

  it.skipIf(BEFORE || skip('blast'))('blast: !smelt iron 64 with the blast furnaces made from 20 ingots and 12 smooth stone', async () => {
    const b = bot!;
    const r = await run(
      b,
      'blast',
      [
        ['raw_iron', 64],
        ['coal', 8],
        ['iron_ingot', 20],
        ['smooth_stone', 12],
        ['cobblestone', 64],
        ['oak_log', 4],
        ['stone_pickaxe', 1],
      ],
      '!smelt iron 64',
      'smelted',
      600_000,
    );
    expect(r.inv.iron_ingot).toBe(64);
    expect(r.inv.raw_iron ?? 0).toBe(0);
    expect(r.start).toMatch(/^smelting 64 raw_iron in 4 of my own blast furnaces \(16 each\)/);
    expect(r.end).toMatch(/^smelted 64 iron_ingot in 4 of my own blast furnaces \(\d+ s, fuel 8 coal\); picked up 4$/);
    expect(r.inv.blast_furnace).toBe(4);
    awayFromOwner(r.cells);
    expect(r.left).toEqual([]);
    expect(r.ms).toBeLessThan(200_000);
  }, 660_000);

  it.skipIf(skip('small'))('small: !smelt iron 8 stays in one furnace, nothing set down', async () => {
    const b = bot!;
    const r = await run(
      b,
      'small',
      [
        ['raw_iron', 8],
        ['coal', 1],
        ['cobblestone', 64],
        ['stone_pickaxe', 1],
      ],
      '!smelt iron 8',
      'smelted',
      300_000,
    );
    expect(r.inv.iron_ingot).toBe(8);
    if (BEFORE) return;
    expect(r.start).toBe(`smelting 8 raw_iron in the furnace at ${ownerFurnace.x} ${ownerFurnace.y} ${ownerFurnace.z}`);
    expect(r.cells).toEqual([]);
    expect(r.left).toEqual([]);
  }, 360_000);
});
