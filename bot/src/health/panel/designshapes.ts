// The Designs screen's blocks (docs/dev/design.md "The 3D view", decision 0170 addendum): the simple shape and the
// colour each block of a design is drawn with. A shape is a few boxes in sixteenths of a cell (the game's model units):
// a full cube for most blocks, a half for a slab, a step for stairs, thin panels for panes, doors and trapdoors, a post
// for a torch, a flat plate for a carpet. The colour is the map art's (skills/build/mapart.ts MAP_COLOURS) where it has
// the block, else the panel map's average of the block's art (icons/colours.ts, when the package is installed), else a
// small table by the block's words (a dye, a wood, a stone), else grey. Pure; the page gets the boxes and the colour.
import { MAP_COLOURS } from '../../skills/build/mapart.ts';
import { blockId } from '../../skills/build/types.ts';

/** One box: x1 y1 z1 x2 y2 z2 in sixteenths of the cell. */
export type Box16 = [number, number, number, number, number, number];

/** A block's shape: its boxes, and whether it is drawn see-through (glass, ice, water). */
export interface BlockShape {
  boxes: Box16[];
  see: boolean;
}

const CUBE: Box16 = [0, 0, 0, 16, 16, 16];
const DYES = ['light_blue', 'light_gray', 'white', 'orange', 'magenta', 'yellow', 'lime', 'pink', 'gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
const WOODS = ['dark_oak', 'pale_oak', 'oak', 'spruce', 'birch', 'jungle', 'acacia', 'mangrove', 'cherry', 'bamboo', 'crimson', 'warped'];

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');
const on = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';

/** Turn boxes about the cell's centre by quarter turns (east = 0, south 1, west 2, north 3: the +x side goes there). */
function turn(boxes: Box16[], quarter: number): Box16[] {
  const q = ((quarter % 4) + 4) % 4;
  return boxes.map(([x1, y1, z1, x2, y2, z2]) => {
    let a: Box16 = [x1, y1, z1, x2, y2, z2];
    for (let i = 0; i < q; i++) a = [16 - a[5], a[1], a[0], 16 - a[2], a[4], a[3]]; // (x, z) -> (16 - z, x): east -> south
    return [Math.min(a[0], a[3]), a[1], Math.min(a[2], a[5]), Math.max(a[0], a[3]), a[4], Math.max(a[2], a[5])];
  });
}

/** Mirror boxes top to bottom (an upside-down stair or a top slab). */
const flip = (boxes: Box16[]): Box16[] => boxes.map(([x1, y1, z1, x2, y2, z2]) => [x1, 16 - y2, z1, x2, 16 - y1, z2]);

/** Quarter turns from east of a facing word or Bedrock number. */
function quarterOf(s: Readonly<Record<string, unknown>>): number | undefined {
  const card = str(s['minecraft:cardinal_direction'] ?? s['minecraft:facing_direction']);
  const byWord: Record<string, number> = { east: 0, south: 1, west: 2, north: 3 };
  if (card in byWord) return byWord[card];
  const wd = s.weirdo_direction;
  if (typeof wd === 'number') return [0, 2, 1, 3][wd] ?? 0; // stairs: 0 east, 1 west, 2 south, 3 north
  const d = s.direction;
  if (typeof d === 'number') return [1, 2, 3, 0][d] ?? 0; // doors, gates, trapdoors: 0 south, 1 west, 2 north, 3 east
  const f = s.facing_direction;
  if (typeof f === 'number') return [undefined, undefined, 3, 1, 2, 0][f]; // 2 north, 3 south, 4 west, 5 east
  return undefined;
}

/** The shape of a block (name and Bedrock states). */
export function shapeOf(name: string, states: Readonly<Record<string, unknown>> = {}): BlockShape {
  const n = blockId(name);
  const see = /glass|ice$|^water$|^flowing_water$|^lava$|^flowing_lava$|^barrier$|^light_block/.test(n) && n !== 'packed_ice' && n !== 'blue_ice';
  const q = quarterOf(states) ?? 0;
  const shape = (boxes: Box16[], s = see): BlockShape => ({ boxes, see: s });
  if (/double_slab|_double_slab$/.test(n)) return shape([CUBE]);
  if (n.endsWith('_slab') || n === 'slab') {
    const top = str(states['minecraft:vertical_half']) === 'top' || on(states.top_slot_bit);
    return shape([top ? [0, 8, 0, 16, 16, 16] : [0, 0, 0, 16, 8, 16]]);
  }
  if (n.endsWith('_stairs')) {
    const boxes = turn([[0, 0, 0, 16, 8, 16], [8, 8, 0, 16, 16, 16]], q);
    return shape(on(states.upside_down_bit) ? flip(boxes) : boxes);
  }
  if (n.endsWith('_door')) {
    if (on(states.upper_block_bit)) return shape([]); // drawn by its lower half, two cells tall
    const d = states.direction;
    const dq = typeof d === 'number' && !('minecraft:cardinal_direction' in states) ? d : q; // a door's own numbers: 0 east, 1 south, 2 west, 3 north
    return shape(turn([[0, 0, 6.5, 16, 16, 9.5], [0, 16, 6.5, 16, 32, 9.5]], dq + 1)); // two boxes: each half has its own texture
  }
  if (n.endsWith('_trapdoor')) {
    if (on(states.open_bit)) return shape(turn([[0, 0, 13, 16, 16, 16]], q));
    return shape([on(states.upside_down_bit) ? [0, 13, 0, 16, 16, 16] : [0, 0, 0, 16, 3, 16]]);
  }
  if (n.endsWith('_pane') || n === 'glass_pane' || n === 'iron_bars') return shape([[7, 0, 0, 9, 16, 16], [0, 0, 7, 16, 16, 9]]);
  if (n.endsWith('_fence_gate')) return shape(turn([[0, 5, 7, 16, 15, 9]], q + 1));
  if (n.endsWith('_fence')) return shape([[6, 0, 6, 10, 16, 10], [0, 6, 7, 16, 9, 9], [7, 6, 0, 9, 9, 16], [0, 12, 7, 16, 15, 9], [7, 12, 0, 9, 15, 16]]);
  if (n.endsWith('_wall') && !n.endsWith('_wall_sign') && !n.endsWith('_wall_banner')) return shape([[4, 0, 4, 12, 16, 12], [0, 0, 5, 16, 13, 11], [5, 0, 0, 11, 13, 16]]);
  if (n.endsWith('_carpet') || n === 'carpet' || n === 'moss_carpet') return shape([[0, 0, 0, 16, 1, 16]]);
  if (n.endsWith('pressure_plate')) return shape([[1, 0, 1, 15, 1, 15]]);
  if (n.endsWith('rail')) return shape([[0, 0, 0, 16, 2, 16]]);
  if (n === 'snow_layer') return shape([[0, 0, 0, 16, 2 * Math.max(1, Number(states.height ?? 0) + 1), 16]]);
  if (n.endsWith('torch')) return shape([[7, 0, 7, 9, 10, 9]]);
  if (n.endsWith('lantern')) return shape([on(states.hanging) ? [5, 7, 5, 11, 16, 11] : [5, 0, 5, 11, 9, 11]]);
  if (n.endsWith('candle')) return shape([[7, 0, 7, 9, 6, 9]]);
  if (n === 'ladder' || n === 'vine') return shape(turn([[0, 0, 13, 16, 16, 16]], quarterOf(states) ?? 1));
  if (n.endsWith('_bed') || n === 'bed') return shape([[0, 0, 0, 16, 9, 16]]);
  if (n.endsWith('chest') && !n.includes('ender_')) return shape([[1, 0, 1, 15, 14, 15]]);
  if (n === 'ender_chest') return shape([[1, 0, 1, 15, 14, 15]]);
  if (n.endsWith('_sign') || n.endsWith('_banner')) return shape(turn([[0, 0, 7, 16, 12, 9]], q + 1));
  if (n.endsWith('_button') || n === 'lever') return shape([[6, 0, 6, 10, 2, 10]]);
  if (n === 'flower_pot') return shape([[5, 0, 5, 11, 6, 11]]);
  if (/sapling|flower|tulip|poppy|dandelion|orchid|allium|bluet|daisy|cornflower|lily_of|rose|fern|short_grass|tall_grass|^grass$|mushroom$|wheat|carrots|potatoes|beetroot|sweet_berry|dead_bush/.test(n) && !n.endsWith('_block')) return shape([[3, 0, 3, 13, 12, 13]]);
  return shape([CUBE]);
}

// ---- colours -----------------------------------------------------------------------------------------------------

/** The rest: a few common building blocks the map art table does not hold. */
const MORE: Readonly<Record<string, readonly [number, number, number]>> = {
  cobblestone: [122, 122, 122],
  mossy_cobblestone: [110, 126, 98],
  stone_bricks: [122, 121, 122],
  stone_brick: [122, 121, 122],
  mossy_stone_bricks: [115, 121, 105],
  cracked_stone_bricks: [118, 117, 118],
  smooth_stone: [158, 158, 158],
  bricks: [150, 97, 83],
  brick: [150, 97, 83],
  brick_block: [150, 97, 83],
  mud_bricks: [137, 103, 79],
  mud_brick: [137, 103, 79],
  deepslate_bricks: [70, 70, 72],
  deepslate_brick: [70, 70, 72],
  deepslate_tiles: [54, 54, 55],
  cobbled_deepslate: [77, 77, 80],
  polished_deepslate: [72, 72, 73],
  andesite: [136, 136, 137],
  polished_andesite: [132, 135, 134],
  granite: [149, 103, 85],
  polished_granite: [154, 106, 89],
  polished_diorite: [192, 193, 194],
  blackstone: [42, 36, 41],
  polished_blackstone: [53, 48, 56],
  polished_blackstone_bricks: [48, 42, 49],
  nether_bricks: [44, 21, 26],
  nether_brick: [44, 21, 26],
  red_nether_bricks: [69, 7, 9],
  quartz: [235, 229, 222],
  smooth_quartz: [235, 229, 222],
  smooth_sandstone: [223, 214, 170],
  cut_sandstone: [217, 206, 159],
  red_sandstone: [186, 99, 29],
  sand: [219, 207, 163],
  red_sand: [190, 102, 33],
  gravel: [131, 127, 126],
  dirt_path: [148, 122, 65],
  grass_path: [148, 122, 65],
  farmland: [143, 102, 70],
  mud: [60, 57, 60],
  terracotta: [152, 94, 67],
  glass: [200, 225, 235],
  tinted_glass: [44, 38, 46],
  water: [63, 118, 228],
  flowing_water: [63, 118, 228],
  lava: [207, 92, 20],
  flowing_lava: [207, 92, 20],
  ice: [145, 183, 253],
  blue_ice: [116, 167, 253],
  torch: [255, 200, 80],
  soul_torch: [110, 220, 230],
  lantern: [255, 190, 90],
  soul_lantern: [110, 220, 230],
  redstone_torch: [210, 40, 30],
  iron_bars: [160, 160, 160],
  iron_door: [195, 195, 195],
  iron_trapdoor: [195, 195, 195],
  ladder: [150, 115, 65],
  chest: [160, 112, 48],
  trapped_chest: [160, 112, 48],
  barrel: [130, 95, 55],
  crafting_table: [120, 80, 45],
  furnace: [110, 110, 110],
  bookshelf: [120, 90, 55],
  hay_block: [180, 150, 30],
  copper_block: [192, 107, 79],
  cut_copper: [191, 106, 80],
  oxidized_copper: [82, 162, 132],
  sea_lantern: [172, 199, 190],
  stone: [125, 125, 125],
  deepslate: [80, 80, 82],
  bedrock: [85, 85, 85],
  coal_ore: [105, 105, 105],
  iron_ore: [136, 129, 122],
  grass_block: [110, 160, 60],
  dirt: [134, 96, 67],
  leaves: [60, 130, 40],
  short_grass: [110, 160, 60],
  tall_grass: [110, 160, 60],
  snow: [245, 250, 250],
};

const SUFFIX = /_(stairs|slab|double_slab|wall|fence_gate|fence|door|trapdoor|pressure_plate|button|sign|wall_sign|hanging_sign|carpet|pane|bed|candle|banner)$/;

const rgb = (c: readonly [number, number, number]): number => (c[0] << 16) | (c[1] << 8) | c[2];
const darker = (c: number, f: number): number => (Math.round(((c >> 16) & 255) * f) << 16) | (Math.round(((c >> 8) & 255) * f) << 8) | Math.round((c & 255) * f);

/**
 * The colour of a block, `0xRRGGBB`. `art` is the panel map's colour of a name (icons/colours.ts BlockColours.peek,
 * null or undefined when it has none).
 */
export function colourOf(name: string, art?: (name: string) => number | null | undefined): number {
  const n = blockId(name);
  const table = (k: string): number | undefined => {
    const c = MAP_COLOURS[k];
    if (c) return rgb(c);
    const a = art?.(k);
    if (typeof a === 'number') return a;
    const m = MORE[k];
    return m ? rgb(m) : undefined;
  };
  const exact = table(n);
  if (exact !== undefined) return exact;
  const base = n.replace(SUFFIX, '');
  for (const k of [base, `${base}s`, `${base}_planks`, `${base}_block`, base.replace(/^(polished|smooth|cut|chiseled|cracked|mossy)_/, '')]) {
    const c = table(k);
    if (c !== undefined) return c;
  }
  const dye = DYES.find((d) => n.startsWith(`${d}_`));
  if (dye) {
    const c = table(`${dye}_concrete`);
    if (c !== undefined) return c;
  }
  const wood = WOODS.find((w) => n.startsWith(`${w}_`) || n.startsWith(`stripped_${w}_`));
  if (wood) {
    const c = table(`${wood}_planks`);
    if (c !== undefined) return /_(log|wood|stem|hyphae)$/.test(n) && !n.startsWith('stripped_') ? darker(c, 0.7) : n.includes('leaves') ? rgb(MORE.leaves!) : c;
  }
  if (n.includes('leaves')) return rgb(MORE.leaves!);
  if (n.endsWith('_ore')) return rgb(MORE.coal_ore!);
  if (/log|wood|stem/.test(n)) return 0x6d5532;
  if (n.includes('copper')) return rgb(MORE.copper_block!);
  if (n.includes('glass')) return rgb(MORE.glass!);
  if (/stone|brick|tile/.test(n)) return rgb(MORE.stone!);
  return 0x8a8a80;
}
