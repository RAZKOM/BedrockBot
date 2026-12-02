// docs/dev/home.md "Item families": the small catalog `!stock` and the storage view group items by (ores, wood,
// food, blocks, junk, tools, misc). Where a stack is stored follows the item families (families.ts, decision 0166),
// not these. The categories reuse the stash step's junk list and the survival kit's food and durability tables, so the
// three stay in agreement.
import { foodInfo } from '../survival/eat.ts';
import { armourSlotOf } from '../survival/armour.ts';
import { maxDurability } from '../survival/tools.ts';
import { isStashJunk } from '../container/stash.ts';

export type Category = 'ores' | 'wood' | 'food' | 'blocks' | 'junk' | 'tools' | 'misc';

export const CATEGORIES: readonly Category[] = ['ores', 'wood', 'food', 'blocks', 'junk', 'tools', 'misc'];

const ORES = new Set([
  'coal', 'charcoal', 'raw_iron', 'raw_gold', 'raw_copper', 'iron_ingot', 'gold_ingot', 'copper_ingot', 'netherite_ingot', 'netherite_scrap', 'ancient_debris',
  'diamond', 'emerald', 'lapis_lazuli', 'redstone', 'quartz', 'amethyst_shard', 'iron_nugget', 'gold_nugget',
  'coal_block', 'iron_block', 'gold_block', 'copper_block', 'diamond_block', 'emerald_block', 'lapis_block', 'redstone_block', 'raw_iron_block', 'raw_gold_block', 'raw_copper_block',
]);

const BLOCKS = new Set([
  'cobblestone', 'cobbled_deepslate', 'stone', 'deepslate', 'dirt', 'coarse_dirt', 'grass_block', 'sand', 'red_sand', 'gravel', 'clay', 'andesite', 'diorite', 'granite', 'tuff', 'calcite',
  'netherrack', 'blackstone', 'basalt', 'obsidian', 'sandstone', 'red_sandstone', 'bricks', 'stone_bricks', 'mossy_cobblestone', 'smooth_stone', 'glass', 'terracotta', 'mud', 'packed_mud', 'snow_block', 'ice',
]);

const short = (name: string): string => (name.startsWith('minecraft:') ? name.slice(10) : name);
const isRealFood = (n: string): boolean => {
  const f = foodInfo(n);
  return f !== undefined && !f.bad;
};

/** The category of an item. */
export function categoryOf(name: string): Category {
  const n = short(name);
  if (ORES.has(n) || n.endsWith('_ore')) return 'ores';
  if (n.endsWith('_log') || n.endsWith('_wood') || n.endsWith('_planks') || n.endsWith('_stem') || n.endsWith('_hyphae') || n.endsWith('_sapling') || n === 'stick') return 'wood';
  if (maxDurability(n) !== undefined || armourSlotOf(n) !== undefined) return 'tools';
  if (isRealFood(n) || ['wheat', 'wheat_seeds', 'carrot', 'potato', 'beetroot', 'beetroot_seeds', 'sugar_cane', 'egg', 'melon_slice', 'pumpkin'].includes(n)) return 'food';
  if (BLOCKS.has(n) || n.endsWith('_bricks') || n.endsWith('_concrete') || n.endsWith('_terracotta') || n.endsWith('_wool')) return 'blocks';
  if (isStashJunk(n)) return 'junk';
  return 'misc';
}
