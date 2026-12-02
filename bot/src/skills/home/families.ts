// docs/dev/home.md "Item families", decision 0166: every item the game has belongs to one family, and the home chests
// are sorted by family: a chest holds one family (judged by what it holds, or by a family word in its label, its own
// name or a sign on it), a stack goes to its family's chest. Rules first (`_log`, `_planks`, `_ore`, `raw_`, `_ingot`,
// `_sword` ...), a table for what no rule reaches; `misc` only with a reason (MISC). The unit test runs every item of
// the block data (data/blockData.ts) through `familyOf`.
import { foodInfo } from '../survival/eat.ts';
import { isShulkerBox, maxStackOf } from '../container/chest.ts';

export type Family =
  | 'ores'
  | 'wood'
  | 'stone'
  | 'dirt'
  | 'food'
  | 'farming'
  | 'redstone'
  | 'tools'
  | 'combat'
  | 'drops'
  | 'brewing'
  | 'enchanting'
  | 'decoration'
  | 'transport'
  | 'nether'
  | 'end'
  | 'misc';

export const FAMILIES: readonly Family[] = ['ores', 'wood', 'stone', 'dirt', 'food', 'farming', 'redstone', 'tools', 'combat', 'drops', 'brewing', 'enchanting', 'decoration', 'transport', 'nether', 'end', 'misc'];

/** What a player calls a family (the `!chests` lines). */
export const FAMILY_NAMES: Readonly<Record<Family, string>> = {
  ores: 'ores and ingots',
  wood: 'wood and logs',
  stone: 'stone and building blocks',
  dirt: 'dirt and sand',
  food: 'food',
  farming: 'farming and seeds',
  redstone: 'redstone',
  tools: 'tools',
  combat: 'weapons and armour',
  drops: 'mob drops',
  brewing: 'potions and brewing',
  enchanting: 'enchanting and books',
  decoration: 'decoration',
  transport: 'transport',
  nether: 'nether',
  end: 'end',
  misc: 'misc',
};

/** Words on a chest (its label, its own name, a sign on it) that name a family; singular and plural. */
const WORDS: Readonly<Record<Family, readonly string[]>> = {
  ores: ['ore', 'ores', 'ingot', 'ingots', 'metal', 'metals', 'mineral', 'minerals', 'gem', 'gems', 'coal', 'iron', 'gold', 'diamond', 'diamonds', 'copper', 'emerald', 'emeralds', 'lapis', 'netherite'],
  wood: ['wood', 'woods', 'log', 'logs', 'plank', 'planks', 'timber', 'lumber'],
  stone: ['stone', 'stones', 'cobble', 'cobblestone', 'block', 'blocks', 'building', 'build', 'brick', 'bricks', 'deepslate'],
  dirt: ['dirt', 'sand', 'gravel', 'soil', 'clay', 'mud'],
  food: ['food', 'foods', 'meat', 'meats', 'cooked'],
  farming: ['farm', 'farming', 'crop', 'crops', 'seed', 'seeds', 'plant', 'plants', 'wheat'],
  redstone: ['redstone', 'mechanism', 'mechanisms', 'circuit', 'circuits'],
  tools: ['tool', 'tools', 'utility', 'utilities'],
  combat: ['weapon', 'weapons', 'armour', 'armor', 'armours', 'armors', 'gear', 'combat'],
  drops: ['drop', 'drops', 'mob', 'mobs', 'loot'],
  brewing: ['potion', 'potions', 'brewing', 'brew', 'alchemy'],
  enchanting: ['enchanting', 'enchant', 'enchants', 'enchanted', 'book', 'books', 'library'],
  decoration: ['decoration', 'decorations', 'deco', 'decor', 'flower', 'flowers', 'dye', 'dyes', 'wool', 'colour', 'colours', 'color', 'colors'],
  transport: ['transport', 'travel', 'rail', 'rails', 'boat', 'boats', 'minecart', 'minecarts'],
  nether: ['nether'],
  end: ['end', 'ender'],
  misc: ['misc', 'other', 'others', 'stuff', 'junk', 'trash'],
};

/** The family a text names (a label, a chest's own name, a sign): its first word that is a family word. */
export function familyOfWords(text: string | undefined): Family | undefined {
  if (!text) return undefined;
  for (const w of text.toLowerCase().split(/[^a-z]+/).filter(Boolean)) for (const f of FAMILIES) if (WORDS[f].includes(w)) return f;
  return undefined;
}

/** The reasons an item belongs to no family (misc): by name, then by rule. */
const MISC_NAMES: Readonly<Record<string, string>> = {
  air: 'not an item', water: 'not an item', lava: 'not an item', flowing_water: 'not an item', flowing_lava: 'not an item', fire: 'not an item', soul_fire: 'not an item',
  portal: 'not an item', end_portal: 'not an item', end_gateway: 'not an item', bubble_column: 'not an item', moving_block: 'not an item', piston_arm_collision: 'not an item',
  sticky_piston_arm_collision: 'not an item', unknown: 'not an item', info_update: 'not an item', info_update2: 'not an item', reserved6: 'not an item',
  client_request_placeholder_block: 'not an item', invisible_bedrock: 'not an item', camera: 'not an item', board: 'Education Edition', chalkboard: 'Education Edition', slate: 'Education Edition', poster: 'Education Edition',
  bedrock: 'creative only', barrier: 'creative only', structure_block: 'creative only', structure_void: 'creative only', jigsaw: 'creative only', command_block: 'creative only',
  chain_command_block: 'creative only', repeating_command_block: 'creative only', command_block_minecart: 'creative only', light_block: 'creative only', allow: 'Education Edition', deny: 'Education Edition',
  border_block: 'Education Edition', debug_stick: 'creative only', knowledge_book: 'creative only', spawner: 'creative only', trial_spawner: 'creative only', vault: 'creative only', mob_spawner: 'creative only',
  end_portal_frame: 'creative only', reinforced_deepslate: 'creative only', glow_stick: 'Education Edition', balloon: 'Education Edition', bleach: 'Education Edition', ice_bomb: 'Education Edition',
  medicine: 'Education Edition', sparkler: 'Education Edition', rapid_fertilizer: 'Education Edition', photo: 'Education Edition', portfolio: 'Education Edition', agent_spawn_egg: 'Education Edition', npc_spawn_egg: 'creative only',
  chest: 'storage', trapped_chest: 'storage', barrel: 'storage', ender_chest: 'storage', bundle: 'storage', shulker_box: 'storage', undyed_shulker_box: 'storage',
  lodestone: 'storage', // (a compass point, no family of its own)
  trial_key: 'trial chamber key', ominous_trial_key: 'trial chamber key', ominous_bottle: 'trial chamber key',
  netherreactor: 'creative only', deprecated_anvil: 'not an item', deprecated_purpur_block_1: 'not an item', deprecated_purpur_block_2: 'not an item', monster_egg: 'creative only', spawn_egg: 'creative only',
  disc_press: 'not an item', ice_crystal: 'not an item', icicle: 'not an item', trip_wire: 'not an item', frosted_ice: 'not an item', photo_item: 'Education Edition', candle_cake: 'not an item', powder_snow: 'not an item', cave_vines: 'not an item',
  // the old names of a group of items (their own names are in the families)
  fence: 'an old name', coral: 'an old name', coral_block: 'an old name', coral_fan: 'an old name', coral_fan_dead: 'an old name', sapling: 'an old name', planks: 'an old name', wood: 'an old name', dye: 'an old name', stained_hardened_clay: 'an old name', red_shrub: 'an old name',
};
const MISC_RULES: readonly [RegExp, string][] = [
  [/_spawn_egg$/, 'creative only'],
  [/^element_\d+$|^(compound|chemical_heat|chemistry_table|compound_creator|element_constructor|lab_table|material_reducer|underwater_tnt|underwater_torch|colored_torch_|hard_|lit_hard_)/, 'Education Edition'],
  [/_shulker_box$|_bundle$/, 'storage'],
  [/^light_block_\d+$/, 'creative only'],
  [/^(lit_|unlit_|powered_|unpowered_|daylight_detector_inverted$|lit$)/, 'not an item'],
  [/_cauldron$|^(redstone_wire|tripwire|pumpkin_stem|melon_stem|attached_|tall_seagrass|kelp_plant|bamboo_sapling|item\.|cave_vines_|weeping_vines_plant|twisting_vines_plant)/, 'not an item'],
];

/** Exact names no rule below reaches (or one would put elsewhere). */
const TABLE: Readonly<Record<string, Family>> = {
  // ores and ingots
  coal: 'ores', charcoal: 'ores', diamond: 'ores', emerald: 'ores', lapis_lazuli: 'ores', quartz: 'ores', amethyst_shard: 'ores', netherite_scrap: 'ores', ancient_debris: 'ores',
  coal_block: 'ores', iron_block: 'ores', gold_block: 'ores', diamond_block: 'ores', emerald_block: 'ores', lapis_block: 'ores', copper_block: 'ores', netherite_block: 'ores', resin_clump: 'ores', resin_block: 'ores',
  // wood
  stick: 'wood', ladder: 'wood', bamboo_block: 'wood', stripped_bamboo_block: 'wood', bamboo_planks: 'wood', bamboo_mosaic: 'wood', wooden_door: 'wood', trapdoor: 'wood', fence_gate: 'wood', wooden_button: 'redstone', wooden_pressure_plate: 'redstone', wooden_slab: 'wood', double_wooden_slab: 'wood', standing_sign: 'wood', wall_sign: 'wood', oak_sign: 'wood',
  // stone and building
  stone: 'stone', cobblestone: 'stone', mossy_cobblestone: 'stone', smooth_stone: 'stone', obsidian: 'stone', glass: 'stone', glass_pane: 'stone', iron_bars: 'stone', scaffolding: 'stone', bricks: 'stone', brick: 'stone', brick_block: 'stone',
  packed_ice: 'stone', ice: 'stone', blue_ice: 'stone', snow: 'stone', snow_layer: 'stone', snowball: 'stone', calcite: 'stone', tuff: 'stone', dripstone_block: 'stone', pointed_dripstone: 'stone', amethyst_block: 'stone', budding_amethyst: 'stone',
  amethyst_cluster: 'decoration', small_amethyst_bud: 'decoration', medium_amethyst_bud: 'decoration', large_amethyst_bud: 'decoration', sponge: 'decoration', wet_sponge: 'decoration', shelf_mushroom: 'decoration', golden_dandelion: 'decoration', iron_chain: 'stone', chain: 'stone', tinted_glass: 'stone', hardened_clay: 'stone', terracotta: 'stone', sandstone: 'stone', red_sandstone: 'stone', clay: 'dirt', clay_ball: 'dirt', iron_door: 'redstone', iron_trapdoor: 'redstone',
  stone_button: 'redstone', stone_pressure_plate: 'redstone', heavy_weighted_pressure_plate: 'redstone', light_weighted_pressure_plate: 'redstone', polished_blackstone_button: 'redstone', polished_blackstone_pressure_plate: 'redstone',
  // dirt and sand
  dirt: 'dirt', coarse_dirt: 'dirt', grass_block: 'dirt', grass: 'dirt', podzol: 'dirt', mycelium: 'dirt', mud: 'dirt', rooted_dirt: 'dirt', dirt_with_roots: 'dirt', sand: 'dirt', red_sand: 'dirt', gravel: 'dirt', dirt_path: 'dirt', grass_path: 'dirt', farmland: 'dirt', suspicious_sand: 'dirt', suspicious_gravel: 'dirt', moss_block: 'dirt', pale_moss_block: 'dirt', muddy_mangrove_roots: 'dirt', mangrove_roots: 'wood',
  // food
  pufferfish: 'food', enchanted_golden_apple: 'food', suspicious_stew: 'food', dried_kelp_block: 'farming', cake: 'food', milk_bucket: 'food', honey_bottle: 'food', sugar: 'food', bowl: 'food', egg: 'food', brown_egg: 'food', blue_egg: 'food',
  // farming and seeds
  wheat: 'farming', wheat_seeds: 'farming', seeds: 'farming', beetroot_seeds: 'farming', melon_seeds: 'farming', pumpkin_seeds: 'farming', torchflower_seeds: 'farming', pitcher_pod: 'farming', sugar_cane: 'farming', reeds: 'farming', cactus: 'farming', bamboo: 'farming',
  cocoa_beans: 'farming', cocoa: 'farming', pumpkin: 'farming', carved_pumpkin: 'farming', melon_block: 'farming', melon: 'farming', hay_block: 'farming', bone_meal: 'farming', composter: 'farming', kelp: 'farming', brown_mushroom: 'farming', red_mushroom: 'farming',
  beehive: 'farming', bee_nest: 'farming', honeycomb: 'farming', honeycomb_block: 'farming', sweet_berry_bush: 'farming', carrots: 'farming', potatoes: 'farming', beetroot: 'food', torchflower_crop: 'farming', pitcher_crop: 'farming', sniffer_egg: 'farming', turtle_egg: 'farming', frog_spawn: 'farming',
  // redstone
  redstone: 'redstone', redstone_block: 'redstone', redstone_torch: 'redstone', repeater: 'redstone', comparator: 'redstone', piston: 'redstone', sticky_piston: 'redstone', observer: 'redstone', dispenser: 'redstone', dropper: 'redstone', hopper: 'redstone',
  lever: 'redstone', daylight_detector: 'redstone', tripwire_hook: 'redstone', target: 'redstone', noteblock: 'redstone', note_block: 'redstone', redstone_lamp: 'redstone', tnt: 'redstone', slime: 'redstone', slime_block: 'redstone', honey_block: 'redstone', crafter: 'redstone',
  lightning_rod: 'redstone', sculk_sensor: 'redstone', calibrated_sculk_sensor: 'redstone', redstone_ore: 'ores', deepslate_redstone_ore: 'ores',
  // tools
  shears: 'tools', flint_and_steel: 'tools', fishing_rod: 'tools', brush: 'tools', spyglass: 'tools', compass: 'tools', recovery_compass: 'tools', lodestone_compass: 'tools', clock: 'tools', bucket: 'tools', water_bucket: 'tools', lava_bucket: 'tools', powder_snow_bucket: 'tools',
  map: 'tools', empty_map: 'tools', filled_map: 'tools', name_tag: 'tools', flint: 'tools', echo_shard: 'tools', crafting_table: 'tools', furnace: 'tools', blast_furnace: 'tools', smoker: 'tools', stonecutter_block: 'tools', stonecutter: 'tools', loom: 'tools',
  cartography_table: 'tools', fletching_table: 'tools', smithing_table: 'tools', torch: 'tools', soul_torch: 'tools', copper_torch: 'tools', wind_charge: 'combat',
  // weapons and armour
  fire_charge: 'combat', bow: 'combat', crossbow: 'combat', arrow: 'combat', trident: 'combat', mace: 'combat', shield: 'combat', totem_of_undying: 'combat', heavy_core: 'combat', turtle_helmet: 'combat', wolf_armor: 'combat',
  // mob drops
  rotten_flesh: 'drops', bone: 'drops', string: 'drops', spider_eye: 'drops', gunpowder: 'drops', ender_pearl: 'drops', slime_ball: 'drops', leather: 'drops', feather: 'drops', ink_sac: 'drops', glow_ink_sac: 'drops', phantom_membrane: 'drops',
  nether_star: 'drops', rabbit_hide: 'drops', scute: 'drops', turtle_scute: 'drops', armadillo_scute: 'drops', nautilus_shell: 'drops', prismarine_shard: 'drops', prismarine_crystals: 'drops', heart_of_the_sea: 'drops', breeze_rod: 'drops', goat_horn: 'drops', web: 'drops', cobweb: 'drops', poisonous_potato: 'drops', bone_block: 'drops',
  // potions and brewing
  potion: 'brewing', splash_potion: 'brewing', lingering_potion: 'brewing', glass_bottle: 'brewing', brewing_stand: 'brewing', cauldron: 'brewing', blaze_rod: 'brewing', blaze_powder: 'brewing', ghast_tear: 'brewing', magma_cream: 'brewing', fermented_spider_eye: 'brewing',
  glistering_melon_slice: 'brewing', speckled_melon: 'brewing', rabbit_foot: 'brewing', nether_wart: 'brewing', dragon_breath: 'brewing',
  // enchanting and books
  book: 'enchanting', enchanted_book: 'enchanting', writable_book: 'enchanting', written_book: 'enchanting', paper: 'enchanting', bookshelf: 'enchanting', chiseled_bookshelf: 'enchanting', enchanting_table: 'enchanting', lectern: 'enchanting',
  experience_bottle: 'enchanting', anvil: 'enchanting', chipped_anvil: 'enchanting', damaged_anvil: 'enchanting', grindstone: 'enchanting',
  // decoration
  painting: 'decoration', frame: 'decoration', item_frame: 'decoration', glow_frame: 'decoration', glow_item_frame: 'decoration', flower_pot: 'decoration', decorated_pot: 'decoration', armor_stand: 'decoration', lantern: 'decoration', soul_lantern: 'decoration', copper_lantern: 'decoration',
  campfire: 'decoration', soul_campfire: 'decoration', sea_lantern: 'decoration', bell: 'decoration', jukebox: 'decoration', banner: 'decoration', banner_pattern: 'decoration', bed: 'decoration', candle: 'decoration', carpet: 'decoration', wool: 'decoration', glowstone: 'nether',
  vine: 'decoration', vines: 'decoration', lily_pad: 'decoration', waterlily: 'decoration', sea_pickle: 'decoration', seagrass: 'decoration', glow_lichen: 'decoration', spore_blossom: 'decoration', hanging_roots: 'decoration', deadbush: 'decoration', dead_bush: 'decoration',
  short_grass: 'decoration', tall_grass: 'decoration', fern: 'decoration', large_fern: 'decoration', tallgrass: 'decoration', double_plant: 'decoration', bush: 'decoration', firefly_bush: 'decoration', short_dry_grass: 'decoration', tall_dry_grass: 'decoration', leaf_litter: 'decoration',
  azalea: 'decoration', flowering_azalea: 'decoration', big_dripleaf: 'decoration', small_dripleaf_block: 'decoration', moss_carpet: 'decoration', pale_moss_carpet: 'decoration', pale_hanging_moss: 'decoration', cactus_flower: 'decoration',
  sculk: 'decoration', sculk_vein: 'decoration', sculk_catalyst: 'decoration', sculk_shrieker: 'decoration', conduit: 'decoration', beacon: 'decoration', end_rod: 'end', skull: 'decoration', creaking_heart: 'decoration', mushroom_stem: 'decoration',
  brown_mushroom_block: 'decoration', red_mushroom_block: 'decoration', disc_fragment_5: 'decoration', ink: 'decoration', firefly: 'decoration', head: 'decoration',
  // transport
  minecart: 'transport', chest_minecart: 'transport', hopper_minecart: 'transport', tnt_minecart: 'transport', rail: 'transport', golden_rail: 'transport', powered_rail: 'transport', detector_rail: 'transport', activator_rail: 'transport', saddle: 'transport', elytra: 'transport',
  firework_rocket: 'transport', firework_star: 'transport', lead: 'transport', carrot_on_a_stick: 'transport', warped_fungus_on_a_stick: 'transport', boat: 'transport', chest_boat: 'transport',
  // nether
  netherrack: 'nether', nether_brick: 'nether', nether_wart_block: 'nether', warped_wart_block: 'nether', soul_sand: 'nether', soul_soil: 'nether', basalt: 'nether', polished_basalt: 'nether', smooth_basalt: 'nether', glowstone_dust: 'nether', magma: 'nether',
  shroomlight: 'nether', crimson_fungus: 'nether', warped_fungus: 'nether', crimson_roots: 'nether', warped_roots: 'nether', weeping_vines: 'nether', twisting_vines: 'nether', nether_sprouts: 'nether', crying_obsidian: 'nether', respawn_anchor: 'nether',
  crimson_nylium: 'nether', warped_nylium: 'nether', gilded_blackstone: 'nether', ghast_head: 'decoration', dried_ghast: 'nether', quartz_ore: 'ores',
  // end
  end_stone: 'end', end_bricks: 'end', end_crystal: 'end', ender_eye: 'end', chorus_fruit: 'end', popped_chorus_fruit: 'end', chorus_flower: 'end', chorus_plant: 'end', shulker_shell: 'end', dragon_egg: 'end', dragon_head: 'end', purpur_block: 'end', purpur_pillar: 'end',
  purpur_slab: 'end', purpur_stairs: 'end', purpur_double_slab: 'end', end_stone_brick_slab: 'end', end_stone_brick_stairs: 'end', end_stone_brick_wall: 'end', end_stone_brick_double_slab: 'end',
};

const WOOD = '(darkoak|poplar|oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)';
const COLOURS = '(white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|silver|cyan|purple|blue|brown|green|red|black)';

/** Rules in order: the first that matches names the family. */
const RULES: readonly [RegExp, Family][] = [
  // weapons, armour and tools first: `wooden_pickaxe`, `golden_sword`, `diamond_helmet`
  [/_(sword|helmet|chestplate|leggings|boots|horse_armor|nautilus_armor|spear)$|_smithing_template$|^netherite_upgrade/, 'combat'],
  [/_(pickaxe|axe|shovel|hoe)$/, 'tools'],
  [/_(boat|chest_boat|raft|chest_raft)$|_minecart$/, 'transport'],
  [/_harness$/, 'transport'],
  [/_bucket$/, 'tools'],
  [/_potion$|^potion_/, 'brewing'],
  // ores, raw metals, ingots and their blocks
  [/_ore$|^raw_|_ingot$|_nugget$/, 'ores'],
  // copper as a building block (weathered, waxed, cut), its bulbs and doors as the redstone they are
  [/copper_(bulb|door|trapdoor)$|lightning_rod$/, 'redstone'],
  [/copper|cinnabar|sulfur/, 'stone'],
  // redstone parts of any material
  [/_(button|pressure_plate)$/, 'redstone'],
  // wood of every tree and fungus: logs, stems, planks and what they make
  [new RegExp(`^(stripped_)?${WOOD}_`), 'wood'],
  [/_(log|wood|stem|hyphae|planks|sapling|leaves|shelf)$|^leaves2?$|^log2?$|^azalea_leaves/, 'wood'],
  // the nether's and the end's blocks
  [/^(blackstone|polished_blackstone|chiseled_polished_blackstone|cracked_polished_blackstone|nether_brick|red_nether_brick|chiseled_nether_brick|cracked_nether_brick|quartz_bricks)/, 'nether'],
  [/^(end_stone|purpur)/, 'end'],
  // decoration by colour and by kind
  [/_(dye|carpet|wool|banner|bed|candle|candle_cake|stained_glass|stained_glass_pane|glazed_terracotta|pottery_sherd|coral|coral_block|coral_fan|coral_wall_fan|cushion|head|skull|wool_slab|wool_double_slab|wool_stairs)$|^(music_disc|banner_pattern|.*_banner_pattern$)/, 'decoration'],
  [new RegExp(`^${COLOURS}_(concrete_powder)$`), 'stone'],
  [/_(tulip|orchid)$|^(dandelion|poppy|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|wither_rose|sunflower|lilac|rose_bush|peony|torchflower|pitcher_plant|pink_petals|wildflowers|open_eyeblossom|closed_eyeblossom|red_flower|yellow_flower)$/, 'decoration'],
  // stone-like building blocks and what they make (slabs, stairs, walls)
  [/(stone|deepslate|andesite|diorite|granite|tuff|brick|bricks|sandstone|prismarine|quartz|concrete|terracotta|mud_brick|calcite|resin_brick|dripstone|basalt|obsidian|smooth_stone|cobblestone|packed_mud|bricks_slab)/, 'stone'],
  [/_(slab|double_slab|stairs|wall|fence)$/, 'stone'],
  [/^(packed_mud|mud_bricks|stone_bricks|mossy_stone_bricks|cracked_stone_bricks|chiseled_stone_bricks|infested_)/, 'stone'],
  [/_froglight$|^froglight/, 'decoration'],
  [/_glass$|_glass_pane$/, 'stone'],
];

const bare = (n: string): string => (n.startsWith('minecraft:') ? n.slice(10) : n);

/** Why an item is in no family, or undefined when it is in one (the unit test: no item lands in misc without one). */
export function miscReason(name: string): string | undefined {
  const n = bare(name);
  if (MISC_NAMES[n]) return MISC_NAMES[n];
  for (const [re, why] of MISC_RULES) if (re.test(n)) return why;
  return undefined;
}

const cache = new Map<string, Family>();

/** The family of an item (`minecraft:` or not; a metadata suffix `banner/15` counts as its item). */
export function familyOf(name: string): Family {
  const n = bare(name).split('/')[0]!;
  let f = cache.get(n);
  if (f) return f;
  f = familyUncached(n);
  cache.set(n, f);
  return f;
}

/** A container as the family rules see it (a chest record or the unloader's PlanChest). */
export interface FamilyChest {
  label?: string | undefined;
  sign?: string | undefined;
  contents: Readonly<Record<string, number>>;
  inBoxes?: Readonly<Record<string, number>> | undefined;
}

/** The family a container names: a family word in the owner's label first, then in its own name or a sign on it. */
export function declaredFamily(c: Pick<FamilyChest, 'label' | 'sign'>): Family | undefined {
  return familyOfWords(c.label) ?? familyOfWords(c.sign);
}

/** The slots each family takes in a container (its stacks, the items in its full boxes counted as stacks too; the boxes themselves are no family's). */
export function familyStacks(contents: Readonly<Record<string, number>>, inBoxes?: Readonly<Record<string, number>>): Map<Family, number> {
  const out = new Map<Family, number>();
  for (const src of [contents, inBoxes ?? {}])
    for (const [k, v] of Object.entries(src)) {
      if (v <= 0 || isShulkerBox(k)) continue;
      const f = familyOf(k);
      out.set(f, (out.get(f) ?? 0) + Math.ceil(v / maxStackOf(bare(k))));
    }
  return out;
}

/** The family a container holds most of (by stacks; a tie goes to the one listed first in FAMILIES); undefined when it holds nothing but boxes. */
export function judgedFamily(contents: Readonly<Record<string, number>>, inBoxes?: Readonly<Record<string, number>>): Family | undefined {
  let best: Family | undefined;
  let most = 0;
  const by = familyStacks(contents, inBoxes);
  for (const f of FAMILIES) {
    const n = by.get(f) ?? 0;
    if (n > most) {
      best = f;
      most = n;
    }
  }
  return best;
}

/** A container's family: the one it names (label, name, sign), else the one it holds most of. */
export function chestFamily(c: FamilyChest): Family | undefined {
  return declaredFamily(c) ?? judgedFamily(c.contents, c.inBoxes);
}

function familyUncached(n: string): Family {
  if (TABLE[n]) return TABLE[n];
  if (miscReason(n) !== undefined) return 'misc';
  for (const [re, fam] of RULES.slice(0, 6)) if (re.test(n)) return fam;
  // food: what the eater counts as food (the poisonous and the bad ones are mob drops)
  const food = foodInfo(n);
  if (food) return food.bad ? 'drops' : 'food';
  for (const [re, fam] of RULES.slice(6)) if (re.test(n)) return fam;
  return 'misc';
}
