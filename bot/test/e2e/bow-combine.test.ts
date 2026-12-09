// e2e (tag @bds), Track RF11 (docs/dev/inventory.md "Bows of one kind combine"): the game's grid repair of two worn
// bows, checked on the server before the junk rule relies on it. One afk-task bot on bds-core (the craft harness pointed
// at it: CRAFT_BDS_PORT=19180 CRAFT_BDS_CONTAINER=bds-core) in its own random area.
//   rule   the server sends the multi recipe REPAIR_ITEM_UUID; two worn bows put in the 2 x 2 grid and crafted with it
//          come out as one bow whose wear the truth pack reads: both bows' uses left and the bonus (combinedDamage)
//   model  the inventory model holds one bow in the first bow's slot, with the wear the truth reads
// Env: CRAFT_BDS_HOST / CRAFT_BDS_PORT / CRAFT_BDS_CONTAINER (craft-truth.ts), CRAFT_VERBOSE=1.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { combinedDamage } from '../../src/skills/craft/crafter.ts';
import { REPAIR_ITEM_UUID } from '../../src/skills/craft/recipes.ts';
import { E2E, FEET_Y, prepareServer, privateArea, startCraftBot, teleport, until, type CraftBot } from './craft-truth.ts';

describe.skipIf(!E2E)('@bds bow combine: two worn bows joined in the crafting grid (Track RF11)', () => {
  const area = privateArea();
  const notes: string[] = [];
  let bot: CraftBot | undefined;

  beforeAll(async () => {
    await prepareServer();
    const b = await startCraftBot('Bow');
    bot = b;
    b.settings.set('autoUnload', 'off');
    await teleport(b, { x: area.x + 0.5, y: FEET_Y, z: area.z + 0.5 });
  }, 180_000);

  afterAll(async () => {
    if (bot) {
      await bot.truth.ok('clear', [bot.name]).catch(() => undefined);
      await bot.stop();
    }
    console.log(`[bow-combine e2e] area cell ${area.cell} (${area.x}, ${area.z})\n  ${notes.join('\n  ')}`);
  }, 120_000);

  const bows = async (b: CraftBot): Promise<{ slot: number; damage: number; maxDurability: number }[]> => {
    const d = await b.truth.ok<{ slots: { slot: number; typeId: string; damage: number; maxDurability: number }[] }>('durability', [b.name]);
    return d.slots.filter((s) => s.typeId === 'minecraft:bow');
  };

  /** the network id of the join: the one the server sends under REPAIR_ITEM_UUID, else the multi recipe that took it */
  let joinId: number | undefined;
  const twoBows = async (b: CraftBot, wa: number, wb: number): Promise<[number, number]> => {
    const inv = b.built.mobility!.world.inventory;
    await b.truth.ok('clear', [b.name]);
    await until(() => (inv.count('bow') === 0 ? true : undefined), 10_000, 'an empty inventory');
    await b.truth.ok('givedamaged', [b.name, 'bow', wa, 1]);
    await b.truth.ok('givedamaged', [b.name, 'bow', wb, 1]);
    const slots = await until(() => {
      const s = inv.slots.flatMap((x, i) => (x?.name === 'bow' && x.damage !== undefined ? [i] : []));
      return s.length === 2 ? s : undefined;
    }, 10_000, 'two worn bows in the model');
    return slots as [number, number];
  };

  it('the server sends the join as a multi recipe (the one under REPAIR_ITEM_UUID, else the one it takes)', async () => {
    const b = bot!;
    const ids = [...b.craft.recipes.multiIds].sort((x, y) => x[1] - y[1]);
    notes.push(`multi recipes (${ids.length}): ${ids.map(([u, n]) => `${u}=${n}`).join(', ')}`);
    joinId = b.craft.recipes.repairId();
    if (joinId !== undefined) return;
    for (const [uuid, id] of ids) {
      const [a, c] = await twoBows(b, 300, 250);
      const r = await b.craft.crafter.combine(a, c, id);
      const after = await bows(b);
      notes.push(`  try ${uuid} (${id}): ${JSON.stringify(r)}; truth bows ${JSON.stringify(after.map((x) => x.damage))}`);
      if (r.ok && after.length === 1) {
        joinId = id;
        notes.push(`  the join is ${uuid}`);
        break;
      }
    }
    expect(joinId).toBeTypeOf('number');
  }, 600_000);

  it.each([
    [300, 250],
    [100, 380],
    [383, 383],
  ])('bows worn %i and %i come out as one bow with both uses and the bonus', async (wa, wb) => {
    const b = bot!;
    const inv = b.built.mobility!.world.inventory;
    expect(joinId).toBeTypeOf('number');
    const [a, c] = await twoBows(b, wa, wb);
    expect([inv.slots[a]!.damage ?? -1, inv.slots[c]!.damage ?? -1].sort((x, y) => x - y)).toEqual([wa, wb].sort((x, y) => x - y));
    const t0 = Date.now();
    const r = await b.craft.crafter.combine(a, c, joinId);
    notes.push(`combine ${wa} + ${wb}: ${JSON.stringify(r)} in ${Date.now() - t0} ms`);
    expect(r.ok).toBe(true);
    const after = await bows(b);
    notes.push(`  truth: ${JSON.stringify(after)}; predicted damage ${combinedDamage('bow', wa, wb)}`);
    expect(after).toHaveLength(1);
    expect(after[0]!.damage).toBe(combinedDamage('bow', wa, wb));
    notes.push(`  REPAIR_ITEM_UUID ${REPAIR_ITEM_UUID} sent: ${String(b.craft.recipes.repairId() !== undefined)}`);
    await until(() => (inv.count('bow') === 1 ? true : undefined), 5_000, 'one bow in the model');
    expect(inv.slots[a]?.name).toBe('bow');
    expect(inv.slots[a]?.damage).toBe(after[0]!.damage);
  }, 60_000);
});
