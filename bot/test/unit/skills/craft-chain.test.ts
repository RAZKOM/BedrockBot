// docs/dev/early-game.md "Craft chains": the chain planner on the early-game recipes recorded from BDS
// 1.26.60.6: what is crafted first (planks, sticks, the table) and which raw materials are missing.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { billOf } from '../../../src/skills/build/bill.ts';
import { chainStats, chainText, planChain, recolours, uncoloured } from '../../../src/skills/craft/chain.ts';
import { RecipeIndex, type CraftingDataPacket } from '../../../src/skills/craft/recipes.ts';
import { keepOnDropItems } from '../../../src/chat/commands-survival.ts';
import type { ItemStack } from '../../../src/world/types.ts';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-early-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
function index(): RecipeIndex {
  const idx = new RecipeIndex((id) => fixture.items[String(id)]);
  idx.handle(fixture);
  return idx;
}
const item = (name: string, count = 1): ItemStack => ({ name, count, networkId: name.length, metadata: 0 });
const inv = (...items: ItemStack[]): (ItemStack | null)[] => [...items, ...Array.from({ length: 36 - items.length }, () => null)];
const keep = { keep: keepOnDropItems };

describe('craft chains (Track E1)', () => {
  it('Track B15: a tag ingredient takes the carried planks with the most over what a build still places', () => {
    const slots = inv(item('spruce_planks', 8), item('oak_planks', 6));
    const plain = planChain(index(), [{ item: 'stick', n: 4 }], slots, keep);
    expect(plain.left?.get('spruce_planks')).toBe(6);
    const p = planChain(index(), [{ item: 'stick', n: 4 }], slots, { ...keep, needed: (n) => (n === 'spruce_planks' ? 8 : 0) });
    expect(p.missing).toEqual([]);
    expect(p.left?.get('spruce_planks')).toBe(8);
    expect(p.left?.get('oak_planks')).toBe(4);
  });

  it('a recipe whose named input a build still places comes after one that takes none (before: planks from the house’s stripped logs)', () => {
    const fx = JSON.parse(readFileSync(new URL('../fixtures/crafting-data-build-1.26.60.json', import.meta.url), 'utf8')) as CraftingDataPacket & { items: Record<string, string> };
    const idx = new RecipeIndex((id) => fx.items[String(id)]);
    idx.handle(fx);
    const needed = (n: string) => (n === 'stripped_oak_log' ? 4 : 0);
    // 12 planks (3 logs) with 2 oak logs and the build's 4 stripped ones: the oak logs and one got, the stripped kept
    // (before: the stripped recipe had nothing missing and took 3 of the build's)
    const slots = inv(item('stripped_oak_log', 4), item('oak_log', 2));
    const p = planChain(idx, [{ item: 'oak_planks', n: 12 }], slots, { ...keep, needed, raw: () => true });
    expect(p.missing).toEqual([{ item: 'oak_log', n: 1 }]);
    expect(p.left?.get('stripped_oak_log')).toBe(4);
    // stripped logs past what the build needs are spare: used
    const spare = planChain(idx, [{ item: 'oak_planks', n: 4 }], inv(item('stripped_oak_log', 6)), { ...keep, needed, raw: () => true });
    expect(spare.missing).toEqual([]);
    expect(spare.left?.get('stripped_oak_log')).toBe(5);
    // an oak log that cannot be got: the build's stripped logs are used rather than nothing made
    const only = planChain(idx, [{ item: 'oak_planks', n: 4 }], inv(item('stripped_oak_log', 4)), { ...keep, needed, raw: () => false });
    expect(only.missing).toEqual([]);
    expect(only.left?.get('stripped_oak_log')).toBe(3);
  });

  it('a wooden pickaxe from logs: planks, then a table and sticks, then the pickaxe', () => {
    const p = planChain(index(), [{ item: 'wooden_pickaxe', n: 1 }], inv(item('oak_log', 6)), keep);
    expect(p.missing).toEqual([]);
    expect(p.steps.at(-1)).toMatchObject({ item: 'wooden_pickaxe', n: 1, table: true });
    const names = p.steps.map((s) => s.item);
    expect(names.indexOf('oak_planks')).toBeLessThan(names.indexOf('crafting_table'));
    expect(names.indexOf('oak_planks')).toBeLessThan(names.indexOf('stick'));
    expect(names).toContain('crafting_table');
    // 4 planks for the table, 3 for the head, 2 for the sticks: 9 -> 12 planks from 3 logs
    expect(p.steps.find((s) => s.item === 'oak_planks')!.n).toBe(12);
    expect(chainText(p.steps)).toMatch(/oak_planks.*stick|stick.*oak_planks/);
  });

  it('a carried table is used as it is; birch logs make birch planks', () => {
    const p = planChain(index(), [{ item: 'wooden_pickaxe', n: 1 }], inv(item('birch_log', 2), item('crafting_table')), keep);
    expect(p.missing).toEqual([]);
    expect(p.steps.map((s) => s.item)).not.toContain('crafting_table');
    expect(p.steps[0]).toMatchObject({ item: 'birch_planks', n: 8 });
  });

  // measured on a fresh snowy taiga: the server knows twelve planks kinds; with 6 spruce logs carried the
  // table's planks tried oak and five other kinds (the first six), never spruce, and the kit asked for logs again
  it('with every planks kind the server has, the carried logs pick their own planks (spruce logs: spruce planks)', () => {
    const woods = ['acacia', 'bamboo', 'cherry', 'crimson', 'dark_oak', 'jungle', 'mangrove', 'pale_oak', 'warped'];
    const spruce = fixture.shaped_recipes!.find((r) => r.recipe_id === 'minecraft:spruce_planks')!;
    const items: Record<string, string> = { ...fixture.items };
    const extra = woods.map((w, i) => {
      items[String(90_001 + i)] = `${w}_planks`;
      return { ...spruce, recipe_id: `minecraft:${w}_planks`, input: [{ ...spruce.input[0]!, name: `minecraft:${w}_log` }], output: [{ ...spruce.output[0]!, network_id: 90_001 + i }], network_id: 95_001 + i };
    });
    const idx = new RecipeIndex((id) => items[String(id)]);
    idx.handle({ ...fixture, shaped_recipes: [...extra, ...fixture.shaped_recipes!] });
    const p = planChain(idx, [{ item: 'crafting_table', n: 1 }], inv(item('spruce_log', 6)), keep);
    expect(p.missing).toEqual([]);
    expect(p.steps[0]).toMatchObject({ item: 'spruce_planks' });
    // nothing carried that makes planks: oak stays the default
    expect(planChain(idx, [{ item: 'crafting_table', n: 1 }], inv(), keep).missing).toEqual([{ item: 'oak_log', n: 1 }]);
  });

  it('no logs: the missing raw material is named, nothing else', () => {
    const p = planChain(index(), [{ item: 'crafting_table', n: 1 }], inv(), keep);
    expect(p.missing).toEqual([{ item: 'oak_log', n: 1 }]);
  });

  it('a stone pickaxe with planks only: cobblestone missing (the tag stands for cobblestone)', () => {
    const p = planChain(index(), [{ item: 'stone_pickaxe', n: 1 }], inv(item('oak_planks', 8)), keep);
    expect(p.missing).toEqual([{ item: 'cobblestone', n: 3 }]);
  });

  it('the early kit at once: sticks and planks summed, one table, the cobblestone counted for all three', () => {
    const targets = [
      { item: 'stone_pickaxe', n: 1 },
      { item: 'stone_sword', n: 1 },
      { item: 'stone_axe', n: 1 },
    ];
    const p = planChain(index(), targets, inv(item('oak_log', 3), item('cobblestone', 8), item('crafting_table')), keep);
    expect(p.missing).toEqual([]);
    expect(p.steps.filter((s) => s.item === 'stick')).toHaveLength(1);
    expect(p.steps.find((s) => s.item === 'stick')!.n).toBeGreaterThanOrEqual(5);
    expect(p.steps.slice(-3).map((s) => s.item)).toEqual(['stone_pickaxe', 'stone_sword', 'stone_axe']);
    const short = planChain(index(), targets, inv(item('oak_log', 3), item('cobblestone', 5)), keep);
    expect(short.missing).toEqual([{ item: 'cobblestone', n: 3 }]);
  });

  it('a bed (a 3 x 2 recipe: a table first): three wool of one colour and planks; white is preferred when nothing is carried', () => {
    const none = planChain(index(), [{ item: 'bed', n: 1 }], inv(item('oak_log', 2)), keep);
    expect(none.missing).toEqual([{ item: 'white_wool', n: 3 }]);
    const red = planChain(index(), [{ item: 'bed', n: 1 }], inv(item('oak_log', 2), item('red_wool', 3)), keep);
    expect(red.missing).toEqual([]);
    const mixed = planChain(index(), [{ item: 'bed', n: 1 }], inv(item('oak_log', 2), item('white_wool', 2), item('black_wool', 1)), keep);
    expect(mixed.missing).toEqual([{ item: 'white_wool', n: 1 }]);
  });

  it('carried targets count; kept tools are never ingredients', () => {
    const have = planChain(index(), [{ item: 'wooden_pickaxe', n: 1 }], inv(item('wooden_pickaxe')), keep);
    expect(have).toMatchObject({ steps: [], missing: [] });
    // sticks carried are used, the pickaxe in hand is not an ingredient of anything
    const p = planChain(index(), [{ item: 'stone_sword', n: 1 }], inv(item('stick', 1), item('cobblestone', 2), item('wooden_pickaxe'), item('crafting_table')), keep);
    expect(p.missing).toEqual([]);
    expect(p.steps.map((s) => s.item)).toEqual(['stone_sword']);
  });
});

describe('Track PV1: the search on the server\'s whole wool, dye and bed recipes', () => {
  // every recipe of white wool, a bed and a crafting table and of their ingredients, recursively (787 of BDS 1.26.60's
  // 3287): before PV1 each bill below took 5 to 22 s (white wool tried its 30 dye recipes, each the other wools' 30,
  // five deep); the Realm dropped the bot while the panel's bill of a house with beds and white wool ran 20 s
  const wool = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/crafting-wool-bed-1.26.60.json.gz', import.meta.url))).toString('utf8')) as CraftingDataPacket & { items: Record<string, string> };
  const idx = new RecipeIndex((id) => wool.items[String(id)]);
  idx.handle(wool);
  const bill = (need: Record<string, number>, home: Record<string, number>) => {
    const b = billOf({ need: new Map(Object.entries(need)), loose: new Map(), home: new Map(Object.entries(home)), recipes: idx, furnaceNear: true });
    return { crafts: b.crafts.map((c) => `${c.n} ${c.item}${c.table ? ' (table)' : ''}`), get: b.get.map((g) => `${g.n} ${g.item}`), cannot: b.cannot.map((c) => `${c.n} ${c.item}`) };
  };

  it('the same bills as the whole search made (recorded from it), in a few thousand calls', () => {
    const calls0 = chainStats.calls;
    expect(bill({ white_wool: 261 }, {})).toEqual({ crafts: ['261 white_wool'], get: ['1044 string'], cannot: [] });
    expect(bill({ bed: 2, white_wool: 255 }, { white_wool: 47, oak_planks: 30 })).toEqual({ crafts: ['214 white_wool', '1 crafting_table', '2 bed (table)'], get: ['856 string'], cannot: [] });
    expect(bill({ red_wool: 29, white_wool: 15, bed: 2 }, {})).toEqual({ crafts: ['21 white_wool', '12 oak_planks', '1 crafting_table', '2 bed (table)'], get: ['84 string', '3 oak_log'], cannot: ['29 red_wool'] });
    expect(bill({ blue_wool: 61 }, { white_wool: 10, lapis_lazuli: 5 })).toEqual({ crafts: ['61 blue_dye', '51 white_wool', '61 blue_wool'], get: ['56 lapis_lazuli', '204 string'], cannot: [] });
    expect(bill({ bed: 4 }, { red_wool: 6, oak_log: 3 })).toEqual({ crafts: ['16 oak_planks', '1 crafting_table', '12 white_wool', '4 bed (table)'], get: ['48 string', '1 oak_log'], cannot: [] });
    // (measured: 4010 calls for the five; the whole search made millions)
    expect(chainStats.calls - calls0).toBeLessThan(20_000);
  });

  it('a recolouring recipe is one whose ingredient is the item in another colour; a wool recoloured from a held wool is still planned', () => {
    expect(uncoloured('light_blue_wool')).toBe('wool');
    expect(uncoloured('blue_wool')).toBe('wool');
    expect(uncoloured('bed')).toBe('bed');
    const red = idx.byOutput('white_wool').find((r) => r.input.some((i) => i?.name === 'red_wool'))!;
    const str = idx.byOutput('white_wool').find((r) => r.input.some((i) => i?.name === 'string'))!;
    expect([recolours(red, 'white_wool'), recolours(str, 'white_wool')]).toEqual([true, false]);
    const p = planChain(idx, [{ item: 'white_wool', n: 4 }], inv(item('red_wool', 4), item('bone_meal', 4)), {});
    expect(p.steps.map((s) => `${s.n} ${s.item}`)).toEqual(['4 white_wool']);
    expect(p.missing).toEqual([]);
  });
});
