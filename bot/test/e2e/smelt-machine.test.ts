// e2e (tag @bds), Track SB2: the owner's machines by the home furnace are left alone (RC24: the bot used the owner's
// automatic smelter), on a flat, peaceful server with the truth pack (bds-craft by default; the track measured on
// bds-home: CRAFT_BDS_PORT=19196 CRAFT_BDS_CONTAINER=bds-home).
//   hopper  a blast furnace with a hopper under it (and one over it) and the plain furnace: `!smelt` of 8 raw iron
//   lava    a blast furnace with the owner's lava bucket in its fuel slot and the plain furnace: the same
//   mend    the mend's fast cookers with the hopper-fed blast furnace by home
// SB2_BEFORE=1 only records (the SB1 source runs the same file: the blast furnaces were used).
// Env: CRAFT_BDS_HOST / CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER (craft-truth.ts), CRAFT_VERBOSE=1, SB2_OUT=<file>.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { smeltControlOf } from '../../src/chat/commands-smelt.ts';
import type { Vec3 } from '../../src/world/types.ts';
import { clearArea, E2E, FEET_Y, loadKit, prepareServer, privateArea, startCraftBot, teleport, truthLoaded, type CraftBot } from './craft-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.SB2_BEFORE === '1';

interface FurnaceSlots {
  typeId: string;
  slots: ({ slot: number; typeId: string; amount: number } | null)[];
}
const slotsWords = (f: FurnaceSlots): string => f.slots.map((s) => (s ? `${s.amount} ${s.typeId.replace(/^minecraft:/, '')}` : '-')).join(' | ');

describe.skipIf(!E2E)('@bds smelt machine: the owner\'s hopper-fed or lava-fuelled blast furnace is left alone (Track SB2)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: CraftBot | undefined;
  const feet = { x: area.x + 0.5, y: F, z: area.z + 0.5 };
  // the plain furnace two blocks east of the home point; the blast furnaces three blocks either side of it
  const furnace = { x: area.x + 2, y: F, z: area.z };
  const fed = { x: area.x + 2, y: F, z: area.z + 3 };
  const under = { x: fed.x, y: F - 1, z: fed.z };
  const over = { x: fed.x, y: F + 1, z: fed.z };
  const lava = { x: area.x + 2, y: F, z: area.z - 3 };
  const at = (p: Vec3): string => `${p.x} ${p.y} ${p.z}`;
  const fill = (b: CraftBot, p: Vec3, block: string) => truthLoaded(b.truth, 'fill', [p.x, p.y, p.z, p.x, p.y, p.z, block]);
  const furnaceOf = (b: CraftBot, p: Vec3) => truthLoaded<FurnaceSlots>(b.truth, 'furnace', [p.x, p.y, p.z]);

  beforeAll(async () => {
    await prepareServer();
    const b = await startCraftBot('SmeltMachine');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, feet);
    await clearArea(b.truth, { x: area.x, z: area.z }, 20, 12);
    await fill(b, furnace, 'furnace');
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
    const out = `[smelt-machine e2e${BEFORE ? ' before' : ''}] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`;
    console.log(out);
    if (process.env.SB2_OUT) appendFileSync(process.env.SB2_OUT, `${out}\n`);
  }, 120_000);

  /** `!smelt` of 8 raw iron with 1 coal: the start line, the end line, the time, the inventory. */
  const smelt = async (b: CraftBot) => {
    await loadKit(b, [
      ['raw_iron', 8],
      ['coal', 1],
    ]);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!smelt');
    const start = await b.reply((s) => s.startsWith('smelting') || s.startsWith('smelt:'), from);
    const end = await b.reply((s) => s.startsWith('smelted') || s.startsWith('smelt:'), from, 300_000);
    const ms = Date.now() - t0;
    const inv = (await b.truth.craftinv(b.name)).counts;
    return { start, end, ms, inv };
  };

  it('hopper: a blast furnace a hopper empties is not used; the plain furnace smelts the 8 raw iron, nothing lost', async () => {
    const b = bot!;
    await fill(b, under, 'hopper');
    await fill(b, fed, 'blast_furnace');
    await fill(b, over, 'hopper');
    await b.built.mobility!.loop.waitTicks(20);
    const r = await smelt(b);
    const hop = await b.truth.box(under);
    const blast = await furnaceOf(b, fed);
    notes.push(`hopper: ${r.start} | ${r.end}; ${(r.ms / 1000).toFixed(1)} s; inventory ${JSON.stringify(r.inv)}; the hopper under it ${JSON.stringify(hop.counts)}; the blast furnace ${slotsWords(blast)}`);
    // mend: the fast cookers by home with only this blast furnace
    const fast = smeltControlOf(b.task)?.fastCookers?.();
    notes.push(`mend: fast cookers ${JSON.stringify(fast ?? 'not read')}`);
    if (BEFORE) return;
    expect(r.start).toBe(`smelting 8 raw_iron in the furnace at ${at(furnace)}`);
    expect(r.end).toMatch(new RegExp(`^smelted 8 iron_ingot in the furnace at ${at(furnace)} \\(\\d+ s, fuel 1 coal\\)$`));
    expect(r.inv.iron_ingot).toBe(8);
    expect(hop.total).toBe(0);
    expect(blast.slots.every((s) => s === null)).toBe(true);
    expect(fast).toEqual({ ores: false, food: false });
  }, 360_000);

  it('lava: the owner\'s lava bucket in a blast furnace\'s fuel slot: the plain furnace smelts, the lava stays', async () => {
    const b = bot!;
    for (const p of [over, fed]) await fill(b, p, 'air');
    await fill(b, under, 'grass_block');
    await fill(b, lava, 'blast_furnace');
    await truthLoaded(b.truth, 'setfurnace', [lava.x, lava.y, lava.z, 1, 'lava_bucket', 1]);
    await b.built.mobility!.loop.waitTicks(20);
    const r = await smelt(b);
    const blast = await furnaceOf(b, lava);
    notes.push(`lava: ${r.start} | ${r.end}; ${(r.ms / 1000).toFixed(1)} s; inventory ${JSON.stringify(r.inv)}; the blast furnace ${slotsWords(blast)}`);
    if (BEFORE) return;
    expect(r.start).toBe(`smelting 8 raw_iron in the blast furnace at ${at(lava)}`);
    expect(r.end).toMatch(new RegExp(`^smelted 8 iron_ingot in the furnace at ${at(furnace)} \\(\\d+ s, fuel 1 coal\\)$`));
    expect(r.inv.iron_ingot).toBe(8);
    expect(slotsWords(blast)).toBe('- | 1 lava_bucket | -');
  }, 360_000);
});
