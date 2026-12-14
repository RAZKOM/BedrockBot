// e2e (tag @bds), Track SB1: a blast furnace and a smoker by the home furnace, on a flat, peaceful server with the truth
// pack (bds-craft by default; the track measured on bds-home: CRAFT_BDS_PORT=19196 CRAFT_BDS_CONTAINER=bds-home).
//   smelt  32 raw iron and 4 coal carried: `!smelt` uses the blast furnace (100 ticks an item) and takes 32 ingots out
//   cook   16 beef and 2 coal carried: `!cook` uses the smoker (100 ticks an item)
//   mend   the mend's offer for 32 raw iron, priced with the cookers the bot finds at home (points a minute)
// SB1_BEFORE=1 only records (the base source, which used the furnace for both, runs the same file for the before times).
// Env: CRAFT_BDS_HOST / CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER (craft-truth.ts), CRAFT_VERBOSE=1, SB1_OUT=<file>.
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { smeltControlOf } from '../../src/chat/commands-smelt.ts';
import { mendOffers, type MendSourceState } from '../../src/tasks/process/mend.ts';
import { clearArea, E2E, FEET_Y, loadKit, prepareServer, privateArea, startCraftBot, teleport, truthLoaded, type CraftBot } from './craft-truth.ts';

const F = FEET_Y;
const BEFORE = process.env.SB1_BEFORE === '1';

describe.skipIf(!E2E)('@bds smelt fast: the blast furnace and the smoker by the home furnace (Track SB1)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: CraftBot | undefined;
  const feet = { x: area.x + 0.5, y: F, z: area.z + 0.5 };
  // the home furnace two blocks east of the home point, the blast furnace and the smoker on either side of it
  const furnace = { x: area.x + 2, y: F, z: area.z };
  const blast = { x: area.x + 2, y: F, z: area.z + 1 };
  const smoker = { x: area.x + 2, y: F, z: area.z - 1 };

  beforeAll(async () => {
    await prepareServer();
    const b = await startCraftBot('SmeltFast');
    bot = b;
    b.settings.set('autoUnload', 'off');
    b.settings.set('autoFood', 'off');
    await teleport(b, feet);
    await clearArea(b.truth, { x: area.x, z: area.z }, 20, 12);
    for (const [p, block] of [
      [furnace, 'furnace'],
      [blast, 'blast_furnace'],
      [smoker, 'smoker'],
    ] as const)
      await truthLoaded(b.truth, 'fill', [p.x, p.y, p.z, p.x, p.y, p.z, block]);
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
    const out = `[smelt-fast e2e${BEFORE ? ' before' : ''}] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`;
    console.log(out);
    if (process.env.SB1_OUT) appendFileSync(process.env.SB1_OUT, `${out}\n`);
  }, 120_000);

  it('smelt: !smelt of 32 raw iron in the blast furnace, 32 ingots out', async () => {
    const b = bot!;
    await loadKit(b, [
      ['raw_iron', 32],
      ['coal', 4],
    ]);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!smelt');
    const start = await b.reply((s) => s.startsWith('smelting') || s.startsWith('smelt:'), from);
    const end = await b.reply((s) => s.startsWith('smelted') || s.startsWith('smelt:'), from, 420_000);
    const ms = Date.now() - t0;
    const inv = (await b.truth.craftinv(b.name)).counts;
    notes.push(`smelt: ${start} | ${end}; ${(ms / 1000).toFixed(1)} s; inventory ${JSON.stringify(inv)}`);
    expect(inv.iron_ingot).toBe(32);
    expect(inv.raw_iron ?? 0).toBe(0);
    if (BEFORE) return;
    expect(start).toBe(`smelting 32 raw_iron in the blast furnace at ${blast.x} ${blast.y} ${blast.z}`);
    expect(end).toMatch(new RegExp(`^smelted 32 iron_ingot in the blast_furnace at ${blast.x} ${blast.y} ${blast.z} \\(\\d+ s, fuel 4 coal\\)$`));
    // 32 items at 100 ticks: 160 s and the walk, the open and the takes (a furnace: 320 s)
    expect(ms).toBeGreaterThan(32 * 5_000 - 2_000);
    expect(ms).toBeLessThan(32 * 5_000 + 30_000);
  }, 480_000);

  it('cook: !cook of 16 beef in the smoker', async () => {
    const b = bot!;
    await loadKit(b, [
      ['beef', 16],
      ['coal', 2],
    ]);
    const from = b.said.length;
    const t0 = Date.now();
    await b.command('!cook');
    const end = await b.reply((s) => s.startsWith('cooked') || s.startsWith('cook:'), from, 300_000);
    const ms = Date.now() - t0;
    const inv = (await b.truth.craftinv(b.name)).counts;
    notes.push(`cook: ${end}; ${(ms / 1000).toFixed(1)} s; inventory ${JSON.stringify(inv)}`);
    expect(inv.cooked_beef).toBe(16);
    expect(inv.beef ?? 0).toBe(0);
    if (BEFORE) return;
    expect(end).toMatch(new RegExp(`^cooked 16 cooked_beef in the (lit_)?smoker at ${smoker.x} ${smoker.y} ${smoker.z} `));
    expect(ms).toBeGreaterThan(16 * 5_000 - 2_000);
    expect(ms).toBeLessThan(16 * 5_000 + 30_000);
  }, 360_000);

  it("mend: the offer for 32 raw iron, priced with the cookers found at home", () => {
    const b = bot!;
    const fast = smeltControlOf(b.task)?.fastCookers?.();
    const s: MendSourceState = { points: 200, furnaces: [], carried: new Map([['raw_iron', 32]]), rawFood: 0, fuelItems: 64, home: new Map(), tried: new Set(), ...(fast ? { fast } : {}) };
    const offer = mendOffers(s).find((x) => x.kind === 'smelt');
    notes.push(`mend: cookers ${JSON.stringify(fast ?? 'not read')}; offer ${offer?.what}: ${offer?.ppm.toFixed(1)} points a minute`);
    expect(offer?.ppm).toBeGreaterThan(0);
    if (BEFORE) return;
    expect(fast).toEqual({ ores: true, food: true });
    expect(offer!.ppm).toBeCloseTo(8.4, 5);
  });
});
