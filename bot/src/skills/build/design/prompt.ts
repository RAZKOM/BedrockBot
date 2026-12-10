// What a design call sends (docs/dev/design.md "The prompt", decision 0170): one fixed system block (the rules, the
// answer's schema, the presets, two worked examples), cached; then the user turn: the materials (cached: the same for a
// repair round), the site and the request (after the last cache breakpoint). A repair round adds the answer as the
// assistant's turn and the checks' errors as a user turn.
//
// The answer text is data: it is parsed and checked, and only the checked structure is ever built.
import { presetsText, type Preset } from './presets.ts';

/** The rules and the answer's schema (the system block before the presets and the examples). */
export const DESIGN_RULES = `You design builds for a Minecraft Bedrock Edition 1.26 bot. The bot builds your design in survival, block by block like a player: it walks to each cell, places the block against a neighbour, and digs what has to go. Your design must fit the real terrain of the site you are given and use only materials the bot can get.

A design has two parts. The STRUCTURE is the build itself, drawn in its own frame without the terrain: one of the PRESETS below (ready, checked and built before: you write only its place) or a new one you draw. The SITE WORK fits it into the real terrain, in the site's frame: levelling or filling the footprint, a footing down to solid ground where the ground falls away, digging out trees, boulders or a slope in the way, a stairway down to a buried door, a path and steps to the door, a retaining wall where a slope is cut. The bot digs everything dug first, then builds the site work, then the structure. Prefer the closest preset when it suits the request (cheaper and proven); draw a new structure when none does.

ANSWER
Answer with exactly one JSON object and nothing else (a \`\`\`json fence around it is fine):
{
  "name": "short_name",              // lower case letters, digits and _, at most 40
  "about": "one line on what it is",  // at most 160 characters
  "structure": { "preset": "starter_house" },          // a preset (a repeating one takes "repeat": N copies), or a new one:
  "structure": { "layers": [ [ "row z 0", "row z 1", ... ], ... ],   // layers[0] is the lowest; one string per row (z 0, 1, ...), one character per column (x 0, 1, ...)
                 "legend": { "c": "cobblestone", "D": { "name": "wooden_door", "states": { ... } } },
                 "clear": [ [x1, y1, z1, x2, y2, z2], ... ] },        // optional: its own cells dug to air (a buried room's inside)
  "origin": [x, y, z],                // where the structure's min corner goes, in the site's frame
  "rotation": 0,                      // 0, 90, 180 or 270: turns the structure clockwise seen from above
  "site": {                           // optional, the site's frame (not turned); boxes [x1, y1, z1, x2, y2, z2], corners inclusive
    "dig":  [ [x1, y1, z1, x2, y2, z2], ... ],                        // every cell dug to air
    "fill": [ { "box": [x1, y1, z1, x2, y2, z2], "block": "cobblestone" }, ... ],   // only the free cells (air, plants, snow) get the block: a footing, a filled hollow; the ground's own blocks in the box stay
    "set":  [ { "box": [x1, y1, z1, x2, y2, z2], "block": "gravel" }, ... ]         // every cell becomes the block (what is there is dug first): a path in the grass, steps cut into a slope, a retaining wall
  }
}
In "layers", "." and " " mean no block: nothing is placed there and the world's block stays as it is. Every other character must be in "legend" (one character a key; a block id, or an object with "name" and "states"; a site box's "block" is the same). Rows may be shorter than others.
The structure's frame: column = x, row = z, layer = y, all from 0. With rotation 0 its cell (x, y, z) goes to the site's (origin x + x, origin y + y, origin z + z); with 90 its x runs south and its z west (a cell (x, z) of a frame sx by sz goes to (sz - 1 - z, x)); prefer 0 for a new structure and draw it facing the right way. Natural blocks (stone, dirt, grass, sand, leaves, ...) in the structure's cells and in "set" boxes are dug by themselves.
The site work never goes in the structure's own cells (its blocks and clear boxes). Later boxes win over earlier ones, "set" over "fill".

THE SITE'S FRAME
x runs west to east, z north to south, y up; y 0 is the site's feet level. The site text gives per column the ground height (the y of the first free cell over the ground: a block placed on flat ground at the owner's level is at y 0; the top block is at the ground height - 1) and the top block, and for a dig-out every layer under the ground cell by cell. "#" marks blocks a player built: never dig, replace or build into those cells.

BLOCK IDS AND STATES
Use Bedrock 1.26 block ids without "minecraft:" (oak_planks, cobblestone, stone_bricks, glass, glass_pane, oak_log, spruce_stairs, white_wool). Where Bedrock differs from Java: the oak door is wooden_door, the oak trapdoor trapdoor, the oak fence gate fence_gate, every bed bed, bricks brick_block, terracotta hardened_clay, cobblestone stairs stone_stairs, stone stairs normal_stone_stairs, the stone slab normal_stone_slab, a wall torch is torch with a side torch_facing_direction, the oak sign standing_sign or wall_sign, the dirt path grass_path.
Give only these states, and leave out every other (the game sets connections of fences, panes, walls and stairs' corners by itself):
- stairs: "weirdo_direction": the way you walk up them, 0 east, 1 west, 2 south, 3 north; "upside_down_bit": 0 or 1.
- slabs: "minecraft:vertical_half": "bottom" or "top". A full block of two slabs is <kind>_double_slab (oak_double_slab).
- logs and pillars: "pillar_axis": "x", "y" or "z".
- doors (wooden_door, spruce_door, birch_door, iron_door, ...): give the lower cell only, with { "minecraft:cardinal_direction": d, "door_hinge_bit": 0, "open_bit": 0, "upper_block_bit": 0 }; leave the cell above it "." and free (the upper half comes with the door). In a wall that runs east-west d is "east" or "west"; in a wall that runs north-south d is "north" or "south".
- beds (bed): the foot cell only, { "direction": d, "head_piece_bit": 0 }, d the way the head lies from the foot: 0 south, 1 west, 2 north, 3 east. Leave the head cell "." and free with a block under it.
- torches (torch, soul_torch): "torch_facing_direction": "top" stands on the block under it; "north", "south", "east" or "west" hangs on a wall, the side its wall block is on.
- lanterns (lantern, soul_lantern): "hanging": 0 stands on the block under it, 1 hangs under the block above.
- ladders: "facing_direction": 2 north, 3 south, 4 west, 5 east, pointing away from the wall block it is on.
- furnaces, chests, smokers, blast furnaces: "minecraft:cardinal_direction": the way their front faces. Barrels: "facing_direction" (1 up).
- fence gates (fence_gate, spruce_fence_gate, ...): "minecraft:cardinal_direction", "open_bit": 0, "in_wall_bit": 0.
- trapdoors (trapdoor, spruce_trapdoor, ...): "direction" 0 to 3, "upside_down_bit", "open_bit": 0.
- leaves: "persistent_bit": 1 (placed leaves never decay).

WHAT THE BOT CAN BUILD
- Support: the bot places each block against a neighbour. Every part (the structure and the site work) must touch the ground or a block of the world that stays; nothing floats. Overhangs and roofs are fine when they join walls that stand on the ground. A block whose states fix the face it is clicked onto (a log on its side, a stair, a slab, a torch) needs a block at one of those faces before it: a beam of logs along x needs a block at its east or west end, a row of stairs or slabs one under or beside its first block.
- Sand, gravel, concrete powder and anvils fall: they need a block under them.
- No water or lava, nothing built into water or lava, no redstone whose working depends on the order blocks are placed (pistons, observers, repeater circuits), no command blocks, no mobs or entities (paintings, item frames' items, armour stands), no chest contents, sign text, banner patterns or bed colours.
- The bot walks: every part must be reachable on foot, with steps at most 1 block high, spaces 2 high, doors it can open. A dig-out needs its own way in from the open air: a stairway dug with 1-block steps, each step's cells 3 high (feet, head and the cell the body passes through stepping down).
- The bot never digs beside water or lava, and never under sand or gravel: keep a dig-out a block away from them.
- Keep to the site: x and z 0..side-1 and the y range the site gives. A structure is at most 48 x 32 x 48 cells (x, y, z); both parts at most 20000 blocks; a size that suits the request (a small house is about 7 x 6 x 7 to 11 x 8 x 11).
- Materials: use the block kinds the materials list; prefer what the bot carries and what the home chests hold (they are fastest), then the kinds it can get itself. When the owner asks for only what the bot carries, use only those kinds and at most the count of each, the site work's blocks included. A preset's bill is in its line.

A GOOD DESIGN
Follow the terrain: a floor on the ground, a footing down to the ground where it falls away, no cell left hanging, no more digging and filling than the place needs. A house has walls, a roof, windows, a door facing the owner, a floor and torches or lanterns inside (no dark corner where mobs could spawn), and a way to its door. Choose kinds that look well together.`;

/** The two worked examples (the system block's end). */
export const DESIGN_EXAMPLES = `EXAMPLE 1
Site (shortened): a 16 x 16 slice; the owner stands at x 8, z 2, y 0, facing south; ground height 0 for z 0 to 7 and -1 for z 8 to 15 (the ground falls away by one), grass on top. Request: a small hut (no preset suits it).
{"name":"cobble_hut","about":"a 5 x 5 cobblestone hut with an oak plank roof, glass windows, a torch, a door facing the owner, a footing where the ground falls and a gravel path","structure":{"layers":[["ccDcc","c...c","c.t.c","c...c","ccccc"],["cc.cc","g...g","c...c","g...g","ccgcc"],["ccccc","c...c","c...c","c...c","ccccc"],["ppppp","ppppp","ppppp","ppppp","ppppp"]],"legend":{"c":"cobblestone","p":"oak_planks","g":"glass_pane","D":{"name":"wooden_door","states":{"minecraft:cardinal_direction":"west","door_hinge_bit":0,"open_bit":0,"upper_block_bit":0}},"t":{"name":"torch","states":{"torch_facing_direction":"top"}}}},"origin":[6,0,5],"rotation":0,"site":{"fill":[{"box":[6,-1,8,10,-1,9],"block":"cobblestone"}],"set":[{"box":[8,-1,2,8,-1,4],"block":"gravel"}]}}

EXAMPLE 2
Site (shortened): a 16 x 16 slice; the owner stands at x 6, z 2, y 0, facing south; ground height 0 everywhere; under the grass dirt to y -3, stone from y -4 down. Request: a small cellar under the ground.
{"name":"small_cellar","about":"a 3 x 3 cellar four blocks down with a crafting table and a torch, a stairway from the surface in front of the owner","structure":{"layers":[["","","kt"]],"legend":{"k":"crafting_table","t":{"name":"torch","states":{"torch_facing_direction":"top"}}},"clear":[[0,0,0,2,2,2]]},"origin":[5,-4,7],"rotation":0,"site":{"dig":[[6,-1,4,6,0,4],[6,-2,5,6,0,5],[6,-3,6,6,-1,6]]}}`;

/** The system block: the rules, the presets, the examples (the same for every call while the presets are: cached). */
export function designSystem(presets: ReadonlyMap<string, Preset>): string {
  return `${DESIGN_RULES}\n\nPRESETS\n${presetsText(presets)}\n\n${DESIGN_EXAMPLES}`;
}

export interface MaterialsView {
  /** Items the bot carries (inventory and carried boxes) that place blocks: item -> count. */
  carried: ReadonlyMap<string, number>;
  /** What the home chests hold (chest memory): item -> count. */
  home: ReadonlyMap<string, number>;
  /** Block ids the bot gets itself (gather, mine, craft, smelt), in any count. */
  canGet: readonly string[];
  /** The owner asked for only what the bot carries. */
  carriedOnly: boolean;
}

const counts = (m: ReadonlyMap<string, number>): string =>
  [...m]
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([item, n]) => `${item} ${n}`)
    .join(', ');

/** The materials block (cached: the same for a repair round). */
export function materialsText(m: MaterialsView): string {
  if (m.carriedOnly) {
    return `MATERIALS: the owner asked for only what the bot carries. Use only these blocks, each at most the count given (no crafting, nothing from the home chests):\n${counts(m.carried) || 'nothing that places a block'}`;
  }
  const lines = ['MATERIALS (the blocks the bot has now, with counts):'];
  lines.push(`Carried: ${counts(m.carried) || 'nothing that places a block'}`);
  lines.push(`Home chests: ${counts(m.home) || 'nothing known'}`);
  lines.push(`Block kinds it can also get itself in any count (mined, chopped, crafted or smelted; slower the more it must get): ${m.canGet.join(', ') || 'none'}`);
  lines.push('A kind not listed here is one it cannot get: never use it.');
  return lines.join('\n');
}

/** The site and the request (after the last cache breakpoint). */
export function requestText(site: string, words: string): string {
  return `${site}\n\nREQUEST from the owner: ${words}\n\nAnswer with the design's JSON object only.`;
}

/**
 * decision 0170 addendum: a change to a design (`!design change <name> <words>`): the site (as it was read for the
 * design), the current version in the answer's schema (a preset drawn out as layers, so it can be changed), and the
 * owner's words. The answer is the whole design again; what the words do not touch stays as it is.
 */
export function changeText(site: string, current: string, o: { name: string; rev: number; about: string; words: string }): string {
  return `${site}

THE CURRENT DESIGN: version ${o.rev} of "${o.name}" (${o.about}), in the answer's schema, at this site:
${current}

CHANGE asked by the owner: ${o.words}

Answer with the whole changed design's JSON object only (the same schema, "name": "${o.name}"). Change what the owner asked for and what it needs (a footing, a way in, the site work round it); keep everything else exactly as it is: the same layers and legend, the same origin and rotation, the same site work. A structure drawn from a preset may stay that preset when the change does not touch it; otherwise give it as layers and legend.`;
}

/**
 * decision 0170 addendum: a design started from a preset (`!design from <preset> <words>`): the preset's structure drawn
 * out as layers, placed at the site and changed as the words say. The shipped preset never changes: the design is a copy.
 */
export function fromPresetText(site: string, preset: string, structure: string, o: { about: string; words: string }): string {
  const asked = o.words.trim() ? `CHANGE asked by the owner: ${o.words.trim()}` : 'CHANGE asked by the owner: none: the preset as it is';
  return `${site}

START FROM THE PRESET "${preset}" (${o.about}), its structure in its own frame:
${structure}

${asked}

Place it at the site as for any design (its "origin", "rotation" and the site work that fits it into the ground) and change it as the owner asks. Give the structure as "layers", "legend" and "clear" (the preset's, changed), not by the preset's name; keep what the change does not touch as it is. Answer with the design's JSON object only.`;
}

/**
 * decision 0170 addendum 2: a bridge with more than the plain plan (`!design bridge ... with lamps every 8`): the strip
 * along the line, the segment it copies, the plan the bot drew (deck, steps, supports, ends) in the answer's schema, and
 * the owner's words. The answer is the whole bridge again, changed as the words say and walkable from end to end.
 */
export function bridgeText(site: string, o: { segment: string; segmentJson: string; plan: string; words: string; long: number }): string {
  return `${site}

A BRIDGE between the two ends above, from copies of the segment "${o.segment}" (its structure in its own frame, its run along +z, rotation 0):
${o.segmentJson}

THE PLAN the bot drew for it (the deck along the line, a stair where it rises, pillars to the ground under its posts, the landings at both ends as site work), in the answer's schema, at this site:
${o.plan}

ASKED by the owner: ${o.words}

Answer with the whole bridge's JSON object only (the same schema, rotation 0, the layers in the site's axes). Add or change what the owner asked for; keep the rest of the plan as it is. The bridge is ${o.long} blocks long: its structure may be that long (the 48 x 32 x 48 bound of a design does not hold for it). The bot must still walk the deck from one end to the other: every floor cell on the way has two free cells over it, each step at most one up or down, the two ends where they are.`;
}

/** A repair round's user turn: the checks' errors. */
export function repairText(errors: readonly string[]): string {
  return `The bot checked your design and it cannot be built as it is:\n${errors.map((e) => `- ${e}`).join('\n')}\nFix every one, keep what was right, and answer with the whole corrected JSON object (the same schema) only.`;
}

/** Woods and what Bedrock calls each wood's blocks (the oak's gate, door and trapdoor have no wood in their names). */
const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak'];
const woodKinds = (w: string): string[] => [
  `${w}_planks`, `${w}_log`, `stripped_${w}_log`, `${w}_stairs`, `${w}_slab`, `${w}_fence`,
  w === 'oak' ? 'fence_gate' : `${w}_fence_gate`, w === 'oak' ? 'wooden_door' : `${w}_door`, w === 'oak' ? 'trapdoor' : `${w}_trapdoor`,
];

/**
 * The building blocks the materials offer beyond what is carried or at home: each one kept when the bot can get it
 * itself (BuildController.canGet: the `!get` catalogue, the recipes, the smelts) and the palette has it.
 */
export const DESIGN_KINDS: readonly string[] = [
  'cobblestone', 'stone', 'smooth_stone', 'stone_bricks', 'mossy_cobblestone', 'mossy_stone_bricks', 'cracked_stone_bricks', 'chiseled_stone_bricks',
  'andesite', 'polished_andesite', 'diorite', 'polished_diorite', 'granite', 'polished_granite', 'calcite', 'tuff', 'polished_tuff', 'tuff_bricks',
  'cobbled_deepslate', 'polished_deepslate', 'deepslate_bricks', 'deepslate_tiles', 'brick_block', 'mud_bricks', 'packed_mud',
  'sandstone', 'cut_sandstone', 'smooth_sandstone', 'chiseled_sandstone', 'red_sandstone', 'hardened_clay', 'quartz_block',
  'stone_stairs', 'normal_stone_stairs', 'stone_brick_stairs', 'mossy_cobblestone_stairs', 'brick_stairs', 'sandstone_stairs', 'cobbled_deepslate_stairs', 'deepslate_brick_stairs', 'polished_deepslate_stairs', 'mud_brick_stairs',
  'cobblestone_slab', 'normal_stone_slab', 'smooth_stone_slab', 'stone_brick_slab', 'brick_slab', 'sandstone_slab', 'cobbled_deepslate_slab', 'deepslate_brick_slab', 'mud_brick_slab',
  'cobblestone_wall', 'mossy_cobblestone_wall', 'stone_brick_wall', 'brick_wall', 'cobbled_deepslate_wall', 'deepslate_brick_wall', 'mud_brick_wall',
  ...WOODS.flatMap(woodKinds),
  'glass', 'glass_pane', 'white_wool', 'torch', 'lantern', 'ladder', 'crafting_table', 'furnace', 'chest', 'barrel', 'bookshelf', 'hay_block', 'iron_bars',
  'dirt', 'coarse_dirt', 'gravel', 'sand', 'clay', 'white_carpet', 'campfire', 'smoker', 'iron_door', 'iron_trapdoor', 'stone_button', 'lever', 'flower_pot',
];
