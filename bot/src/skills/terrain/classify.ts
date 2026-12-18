// Block classification for movement and pathfinding: collision shape, how high its top is, whether
// the player can stand on it, liquids, hazards, leaves, climbables, ground friction, doors / gates /
// trapdoors (open or closed), fence-like blocks that connect to their neighbours, and what the
// planner may break (gravity blocks, protected blocks). Cached per state id. See docs/pathfinding.md.
import type { BlockInfo, Box } from '../../world/types.ts';
import { boxesOf, CONNECT_EAST, CONNECT_NORTH, CONNECT_SOUTH, CONNECT_WEST, connectedBoxes, connectKindOf, GENERATED_CONNECT_BASE, isDoorName, resolveNewerState, type ConnectKind } from './shapes.ts';

export type Liquid = 'water' | 'lava';
/** Blocks with an open / closed state the body interacts with. */
export type Openable = 'door' | 'trapdoor' | 'gate';

export interface TerrainClass {
  name: string;
  /** Block states (plain values). */
  states: Readonly<Record<string, unknown>>;
  /** Collision boxes, block-local (fences and walls reach y 1.5). Empty = the body passes through. */
  boxes: readonly Box[];
  /** Highest box top (0 without boxes). */
  top: number;
  /**
   * The body can stand on the top: some box with that top covers the block's centre column and
   * the top is at most 1 (fences, walls and closed gates are 1.5 high and count as obstacles), and
   * not a hazard (magma, cactus ...). The shared rule is nav/baritone/helper.ts `canWalkOn`.
   */
  floor: boolean;
  /** the shape half of `floor` alone (a box top covering the centre, at most 1 high), hazards included. */
  floorShape: boolean;
  liquid: Liquid | undefined;
  /** Liquid surface height inside the block (source 8/9, falling 1); 0 without liquid. */
  liquidHeight: number;
  /** Hurts, traps or slows the body: never path through or onto it. */
  danger: boolean;
  leaves: boolean;
  climbable: boolean;
  /** Ground slipperiness when standing on it (vanilla default 0.6). */
  friction: number;
  /** Extra path cost, in blocks of walking, for standing on it (leaves, soul sand, honey, ice ...). */
  penalty: number;
  /** Multiplier on the tick cost of a move that ends standing on it: 1 + penalty. */
  costFactor: number;
  /** The world model did not know the block (newer than the registry data): a solid cube. */
  unknown: boolean;
  /** Door, trapdoor or fence gate. */
  openable: Openable | undefined;
  /** Its `open_bit` (doors: meaningful on the lower half, see `doorUpper`). */
  open: boolean;
  /** The upper half of a door (Bedrock keeps direction and open state on the lower half). */
  doorUpper: boolean;
  /** Fence / pane / bars: collision arms towards the neighbours (terrain/query.ts adds them). */
  connect: ConnectKind | undefined;
  /**
   * the arms (CONNECT_* bits) the server put in the `minecraft:connection_*` states (BDS 1.26.60
   * palette); `boxes` then already carry them and terrain/query.ts does not look at the neighbours.
   * Undefined without those states (generated-world fences, `blockInfoOf` without connection states; decision
   * 0094): arms from the neighbours.
   */
  arms: number | undefined;
  /** A full solid cube (fences and panes connect to it). */
  fullCube: boolean;
  /** Falls when the block under it is removed (sand, gravel, concrete powder, anvils ...). */
  gravity: boolean;
  /** Never broken by the planner: containers, beds, spawners and the like. */
  protect: boolean;
  /** Blocks the sky for the planner's surface preference: any block with a box except leaves, and liquids. */
  roof: boolean;
}

const WATER_NAMES = new Set(['water', 'flowing_water', 'seagrass', 'kelp', 'bubble_column']);
const LAVA_NAMES = new Set(['lava', 'flowing_lava']);
const DANGER_NAMES = new Set([
  'fire',
  'soul_fire',
  'magma',
  'cactus',
  'campfire',
  'soul_campfire',
  'sweet_berry_bush',
  'wither_rose',
  'web',
  'powder_snow',
  'pointed_dripstone',
  'end_portal',
  'portal',
  'end_gateway',
  'lava_cauldron',
]);
/** Bedrock ground friction (vanilla values; blue ice per bedboo's measurements). */
const FRICTION: Record<string, number> = { ice: 0.98, packed_ice: 0.98, frosted_ice: 0.98, blue_ice: 0.989, slime: 0.8 };
/** Blocks that slow or bounce the body (not modelled by the physics yet): avoid standing on them. */
/** Blocks a player walks through although the block data gives them a box: item frames (hung on chest fronts as labels; the Realm bot stood "in frame" and the planner saw a wall). */
const NO_COLLISION_NAMES = new Set(['frame', 'glow_frame']);
const SLOW_NAMES = new Set(['soul_sand', 'honey_block', 'slime', 'mud', 'ice', 'packed_ice', 'frosted_ice', 'blue_ice']);
const CLIMB_NAMES = new Set(['ladder', 'vine', 'twisting_vines', 'weeping_vines', 'cave_vines', 'cave_vines_body_with_berries', 'cave_vines_head_with_berries', 'scaffolding']);
const GRAVITY_NAMES = new Set(['sand', 'red_sand', 'gravel', 'suspicious_sand', 'suspicious_gravel', 'anvil', 'chipped_anvil', 'damaged_anvil', 'dragon_egg', 'scaffolding', 'pointed_dripstone']);
const PROTECT_NAMES = new Set([
  'chest',
  'trapped_chest',
  'ender_chest',
  'barrel',
  'furnace',
  'lit_furnace',
  'blast_furnace',
  'lit_blast_furnace',
  'smoker',
  'lit_smoker',
  'hopper',
  'dispenser',
  'dropper',
  'crafter',
  'brewing_stand',
  'lectern',
  'jukebox',
  'beacon',
  'beehive',
  'bee_nest',
  'decorated_pot',
  'chiseled_bookshelf',
  'mob_spawner',
  'trial_spawner',
  'vault',
  'end_portal_frame',
  'respawn_anchor',
  'enchanting_table',
  'bed',
]);

const UNKNOWN_BOXES: readonly Box[] = Object.freeze([Object.freeze([0, 0, 0, 1, 1.5, 1] as const)]);

/** Track NP1: a block that falls when nothing holds it (sand, gravel, concrete powder, an anvil, ...). */
export function isGravityName(name: string): boolean {
  return GRAVITY_NAMES.has(name) || name.endsWith('concrete_powder');
}

export const LEAVES_PENALTY = 4;
export const SLOW_PENALTY = 4;

/**
 * Blocks a player built rather than the world generator (2026-10-30: `!mine` dug through the owner's bookshelves,
 * stone bricks and brick stairs to reach an ore): crafted building blocks by name. Natural blocks that only
 * occur in generated structures (stone bricks in strongholds, nether bricks in fortresses) count as built too:
 * digging through a structure is never what the owner meant. Cobblestone, sandstone, terracotta without a
 * colour, logs, planks' raw logs and all ores / stone / dirt / sand / gravel stay natural.
 */
const BUILT_SUFFIXES = ['_planks', '_bricks', '_tiles', '_stairs', '_slab', '_double_slab', '_wall', '_fence', '_fence_gate', '_door', '_trapdoor', '_glass', '_glass_pane', '_wool', '_carpet', '_concrete', '_concrete_powder', '_glazed_terracotta', '_stained_hardened_clay', '_pressure_plate', '_button', '_sign', '_hanging_sign', '_banner', '_lantern', '_candle', '_candle_cake', '_shelf', '_table', '_copper', '_copper_grate', '_copper_bulb', '_pillar'];
const BUILT_PREFIXES = ['polished_', 'smooth_', 'cut_', 'chiseled_', 'cracked_', 'waxed_', 'quartz_', 'purpur_', 'prismarine_', 'nether_brick', 'red_nether_brick', 'end_brick', 'mud_brick', 'brick_', 'stonebrick', 'stone_brick', 'deepslate_brick', 'deepslate_tile', 'tube_coral_block', 'copper_'];
const BUILT_NAMES = new Set(['planks', 'wool', 'concrete', 'glass', 'glass_pane', 'tinted_glass', 'stained_glass', 'stained_glass_pane', 'bookshelf', 'crafting_table', 'lantern', 'soul_lantern', 'sea_lantern', 'glowstone', 'iron_bars', 'chain', 'bell', 'anvil', 'chipped_anvil', 'damaged_anvil', 'grindstone', 'stonecutter_block', 'loom', 'cartography_table', 'smithing_table', 'fletching_table', 'composter', 'tnt', 'jack_o_lantern', 'carved_pumpkin', 'hay_block', 'bone_block', 'ladder', 'scaffolding', 'lever', 'redstone_wire', 'redstone_block', 'unpowered_repeater', 'powered_repeater', 'unpowered_comparator', 'powered_comparator', 'observer', 'piston', 'sticky_piston', 'rail', 'golden_rail', 'detector_rail', 'activator_rail', 'noteblock', 'target', 'lightning_rod', 'frame', 'glow_frame', 'flower_pot', 'cake', 'end_rod', 'conduit', 'lodestone', 'quartz_block', 'brick_block', 'stone_bricks', 'mossy_stone_bricks', 'cracked_stone_bricks', 'chiseled_stone_bricks', 'nether_brick', 'red_nether_brick', 'end_bricks', 'purpur_block', 'prismarine', 'dark_prismarine', 'cobblestone_wall', 'mossy_cobblestone', 'sponge', 'wet_sponge', 'slime', 'honey_block', 'honeycomb_block', 'dried_kelp_block', 'iron_block', 'gold_block', 'diamond_block', 'emerald_block', 'netherite_block', 'lapis_block', 'coal_block', 'copper_block', 'raw_iron_block', 'raw_gold_block', 'raw_copper_block', 'amethyst_block', 'glowstone', 'shroomlight', 'crimson_planks', 'warped_planks', 'torch', 'soul_torch', 'redstone_torch', 'campfire', 'soul_campfire', 'cauldron', 'hopper', 'enchanting_table', 'bed', 'white_wool']);
export function isBuiltBlock(name: string): boolean {
  if (name.endsWith('_ore')) return false; // copper_ore, quartz_ore under the copper_ / quartz_ prefixes (Realm 2026-10-31: every copper ore skipped as protected)
  if (BUILT_NAMES.has(name)) return true;
  for (const sfx of BUILT_SUFFIXES) if (name.endsWith(sfx)) return true;
  for (const pfx of BUILT_PREFIXES) if (name.startsWith(pfx)) return true;
  return false;
}

/** Track NP1: a block no job digs or builds into (containers, beds, spawners, a player's built blocks). */
export function isProtected(name: string): boolean {
  return PROTECT_NAMES.has(name) || name.endsWith('_bed') || name.endsWith('shulker_box') || name.endsWith('_chest') || isBuiltBlock(name);
}

function make(info: BlockInfo): TerrainClass {
  const name = info.name;
  // Unknown runtime ids (block data older than the server) are 1.5-high obstacles: on BDS 1.26.60
  // with the 1.26.30 data and no palette every fence, glass pane and iron bars block was unknown, and a
  // 1-high cube would let the planner jump onto a fence.
  const connect = connectKindOf(name);
  const arms = connect ? armsOf(info.states) : undefined;
  const boxes = NO_COLLISION_NAMES.has(name) ? [] : info.stateId < 0 && info.solid ? UNKNOWN_BOXES : connect && arms !== undefined ? connectedBoxes(connect, arms) : boxesOf(info);
  let top = 0;
  for (const b of boxes) top = Math.max(top, b[4]);
  const covers = boxes.some((b) => b[4] === top && b[0] <= 0.5 && b[3] >= 0.5 && b[2] <= 0.5 && b[5] >= 0.5);
  const liquid: Liquid | undefined = WATER_NAMES.has(name) ? 'water' : LAVA_NAMES.has(name) ? 'lava' : undefined;
  let liquidHeight = 0;
  if (liquid) {
    const depth = Number(info.states.liquid_depth ?? 0);
    liquidHeight = depth >= 8 ? 1 : (8 - depth) / 9;
  }
  const leaves = name.endsWith('_leaves') || name === 'leaves' || name === 'leaves2';
  // Campfires only burn while lit: an extinguished one (`extinguished` 1, e.g. after a water bottle
  // or shovel) is a harmless 7/16-high block the body walks over.
  const extinguished = name.endsWith('campfire') && Number(info.states.extinguished ?? 0) === 1;
  const danger = (DANGER_NAMES.has(name) && !extinguished) || liquid === 'lava';
  const openable: Openable | undefined = isDoorName(name) ? 'door' : name.endsWith('trapdoor') ? 'trapdoor' : name.endsWith('fence_gate') ? 'gate' : undefined;
  const penalty = leaves ? LEAVES_PENALTY : SLOW_NAMES.has(name) ? SLOW_PENALTY : 0;
  const b0 = boxes[0];
  const fullCube = boxes.length === 1 && b0?.[0] === 0 && b0[1] === 0 && b0[2] === 0 && b0[3] === 1 && b0[4] === 1 && b0[5] === 1;
  const floorShape = boxes.length > 0 && covers && top <= 1;
  return {
    name,
    states: info.states,
    boxes,
    top,
    floor: floorShape && !danger, // nav/baritone/helper.ts canWalkOn
    floorShape,
    liquid,
    liquidHeight,
    danger,
    leaves,
    climbable: CLIMB_NAMES.has(name),
    friction: FRICTION[name] ?? 0.6,
    penalty,
    costFactor: 1 + penalty,
    unknown: info.stateId < 0,
    openable,
    open: Number(info.states.open_bit ?? 0) === 1,
    doorUpper: openable === 'door' && Number(info.states.upper_block_bit ?? 0) === 1,
    connect,
    arms,
    fullCube,
    gravity: GRAVITY_NAMES.has(name) || name.endsWith('concrete_powder'),
    protect: isProtected(name),
    roof: (boxes.length > 0 && !leaves) || liquid !== undefined,
  };
}

const CONNECTION_BITS: readonly (readonly [string, number])[] = [
  ['minecraft:connection_north', CONNECT_NORTH],
  ['minecraft:connection_south', CONNECT_SOUTH],
  ['minecraft:connection_west', CONNECT_WEST],
  ['minecraft:connection_east', CONNECT_EAST],
];

/** CONNECT_* bits from the `minecraft:connection_*` states (1 / true = an arm), undefined when the block has none of them. */
export function armsOf(states: Readonly<Record<string, unknown>>): number | undefined {
  let mask = 0;
  let any = false;
  for (const [k, bit] of CONNECTION_BITS) {
    const v = states[k];
    if (v === undefined) continue;
    any = true;
    if (v === true || Number(v) === 1) mask |= bit;
  }
  return any ? mask : undefined;
}

/**
 * Highest box top within the half of the block towards (dx, dz) (one of the 4 cardinal directions):
 * dx 1 = the east half (x 0.5..1), dz -1 = the north half. Stairs: 0.5 on the low half, 1 on the
 * high half; a full block, slab or upside-down stairs: the same on both halves.
 */
export function halfTop(c: TerrainClass, dx: number, dz: number): number {
  const EPS = 1e-6;
  let top = 0;
  for (const b of c.boxes) {
    const lo = dx !== 0 ? b[0] : b[2];
    const hi = dx !== 0 ? b[3] : b[5];
    const inHalf = dx + dz > 0 ? hi > 0.5 + EPS : lo < 0.5 - EPS;
    if (inHalf && b[4] > top) top = b[4];
  }
  return top;
}

const byState: (TerrainClass | undefined)[] = [];
/** Generated-world fences and panes without connection states (shapes.ts GENERATED_CONNECT_BASE): kept out of the dense array. */
const byGenerated = new Map<number, TerrainClass>();
const byName = new Map<string, TerrainClass>();

const byRuntimeId = new Map<number, TerrainClass>();

/**
 * The (cached) classification of a block. Unknown runtime ids whose state the terrain layer knows
 * (1.26.60 stairs with `minecraft:corner`: shapes.ts `resolveNewerState`) are classified as that block.
 */
export function classify(info: BlockInfo): TerrainClass {
  if (info.stateId >= 0) {
    if (info.stateId >= GENERATED_CONNECT_BASE) {
      let g = byGenerated.get(info.stateId);
      if (!g) byGenerated.set(info.stateId, (g = make(info)));
      return g;
    }
    let c = byState[info.stateId];
    if (!c) byState[info.stateId] = c = make(info);
    return c;
  }
  const rid = info.states.runtime_id;
  if (typeof rid === 'number') {
    let c = byRuntimeId.get(rid);
    if (!c) {
      const known = resolveNewerState(info);
      if (known) byRuntimeId.set(rid, (c = make(known)));
    }
    if (c) return c;
  }
  let c = byName.get(info.name);
  if (!c) byName.set(info.name, (c = make(info)));
  return c;
}
