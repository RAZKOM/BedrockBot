// What a design call sends (docs/dev/design.md "The prompt", decision 0170): one fixed system block (the rules, the
// answer's schema, the program of shapes a large structure is drawn in (decision 0170 addendum 5), the presets, three
// worked examples), cached; then the user turn: the materials (cached: the same for a
// repair round), the site and the request (after the last cache breakpoint). A repair round adds the answer as the
// assistant's turn and the checks' errors as a user turn.
//
// The answer text is data: it is parsed and checked, and only the checked structure is ever built.
import { presetsText, type Preset } from './presets.ts';

/** The rules and the answer's schema (the system block before the presets and the examples). */
export const DESIGN_RULES = `You design builds for a Minecraft Bedrock Edition 1.26 bot. The bot builds your design in survival, block by block like a player: it walks to each cell, places the block against a neighbour, and digs what has to go. Your design must fit the real terrain of the site you are given and use only materials the bot can get.

A design has two parts. The STRUCTURE is the build itself, drawn without the terrain: one of the PRESETS below (ready, checked and built before: you write only its place), a new one drawn cell by cell in layers, or a new one drawn as a PROGRAM of shapes (below: walls, towers, roofs, arches; for anything large). The SITE WORK fits it into the real terrain, in the site's frame: levelling or filling the footprint, a footing down to solid ground where the ground falls away, digging out trees, boulders or a slope in the way, a stairway down to a buried door, a path and steps to the door, a retaining wall where a slope is cut. The bot digs everything dug first, then builds the site work, then the structure. Prefer the closest preset when it suits the request (cheaper and proven); draw a new structure when none does.

ANSWER
Answer with exactly one JSON object and nothing else (a \`\`\`json fence around it is fine):
{
  "name": "short_name",              // lower case letters, digits and _, at most 40
  "about": "one line on what it is",  // at most 160 characters
  "structure": { "preset": "starter_house" },          // a preset (a repeating one takes "repeat": N copies), or a new one:
  "structure": { "layers": [ [ "row z 0", "row z 1", ... ], ... ],   // layers[0] is the lowest; one string per row (z 0, 1, ...), one character per column (x 0, 1, ...)
                 "legend": { "c": "cobblestone", "D": { "name": "wooden_door", "states": { ... } } },
                 "clear": [ [x1, y1, z1, x2, y2, z2], ... ] },        // optional: its own cells dug to air (a buried room's inside)
  "structure": { "program": { "materials": {...}, "parts": {...}, "shapes": [...] } },   // or a program of shapes (see PROGRAM)
  "origin": [x, y, z],                // where the structure's min corner goes, in the site's frame
  "rotation": 0,                      // 0, 90, 180 or 270: turns the structure clockwise seen from above
  "site": {                           // optional, the site's frame (not turned); boxes [x1, y1, z1, x2, y2, z2], corners inclusive
    "dig":  [ [x1, y1, z1, x2, y2, z2], ... ],                        // every cell dug to air
    "fill": [ { "box": [x1, y1, z1, x2, y2, z2], "block": "cobblestone" }, ... ],   // only the free cells (air, plants, snow) get the block: a footing, a filled hollow; the ground's own blocks in the box stay
    "set":  [ { "box": [x1, y1, z1, x2, y2, z2], "block": "gravel" }, ... ],        // every cell becomes the block (what is there is dug first): a path in the grass, steps cut into a slope, a retaining wall
    "level": [ { "area": [x1, z1, x2, z2], "y": 0, "block": "dirt" }, ... ],   // the ground made level at y (see THE GROUND UNDER A LARGE BUILD)
    "footing": [ { "block": "cobblestone", "upTo": 0 }, ... ]                                         // the free cells under the structure filled down to the ground
  }
}
In "layers", "." and " " mean no block: nothing is placed there and the world's block stays as it is. Every other character must be in "legend" (one character a key; a block id, or an object with "name" and "states"; a site box's "block" is the same). Rows may be shorter than others.
The structure's frame: column = x, row = z, layer = y, all from 0. With rotation 0 its cell (x, y, z) goes to the site's (origin x + x, origin y + y, origin z + z); with 90 its x runs south and its z west (a cell (x, z) of a frame sx by sz goes to (sz - 1 - z, x)); prefer 0 for a new structure and draw it facing the right way. Natural blocks (stone, dirt, grass, sand, leaves, ...) in the structure's cells and in "set" boxes are dug by themselves.
The site work never goes in the structure's own cells (its blocks and clear boxes). Later boxes win over earlier ones, "set" over "fill".

THE SITE'S FRAME
x runs west to east, z north to south, y up; y 0 is the site's feet level. The site text gives per column the ground height (the y of the first free cell over the ground: a block placed on flat ground at the owner's level is at y 0; the top block is at the ground height - 1) and the top block, and for a dig-out every layer under the ground cell by cell. A large site (over 64 a side) is given as a summary of blocks of columns: the mean ground height, how uneven each block is and what covers it. "#" marks blocks a player built: never dig, replace or build into those cells.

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
- Keep to the site: x and z 0..side-1 and the y range the site gives. A structure is at most 256 x 128 x 256 cells (x, y, z) and 262144 blocks, the site work and the cells dug each at most 262144; a size that suits the request (a small house is about 7 x 6 x 7 to 11 x 8 x 11; a castle 80 to 180 across; a walled town most of a large site).
- Materials: use the block kinds the materials list; prefer what the bot carries and what the home chests hold (they are fastest), then the kinds it can get itself. When the owner asks for only what the bot carries, use only those kinds and at most the count of each, the site work's blocks included. A preset's bill is in its line.

A GOOD DESIGN
Follow the terrain: a floor on the ground, a footing down to the ground where it falls away, no cell left hanging, no more digging and filling than the place needs. A house has walls, a roof, windows, a door facing the owner, a floor and torches or lanterns inside (no dark corner where mobs could spawn: the checks light every floor under a roof, an attic or the hollow of a spire over a floor too), and a way to its door that the owner walks from where they stand. Choose kinds that look well together.
A large build is many parts that read as one: a castle has curtain walls 2 or 3 thick and 10 to 16 high with a walkway on top behind merlons (a block every other cell along the outer edge: repeat), towers at the corners and along the walls rising over them with cone or pyramid roofs, a gatehouse with an arched gate and the way in, a keep of several floors with stairs between them, windows, doors and rooms, a courtyard, and light everywhere inside (a lantern or torch at least every 10 blocks along every floor: repeat). Give the walls texture: a mix of weathered kinds, a plinth, string courses of a darker kind, trims of stairs, slabs and walls, buttresses, window frames. A town has streets, houses of a few sizes turned to face them (parts with a turn), a square, a church or hall, a wall and gates; a harbour has quays, piers, warehouses and a lighthouse. Use the site: put the build where the ground suits it and level or footing only what it stands on. The site was read as large as the words ask: a big castle, a palace or a cathedral is at least 80 across and a town at least 120 (unless the words give a size), spanning most of the site; uneven ground is no reason to make it smaller: level its courtyard and streets, put its walls on a footing where the ground falls.

PROGRAM (a structure drawn as shapes)
A program is a list of shapes the bot expands into cells. Use it for a structure larger than about 24 x 24 or taller than 16, and wherever it is shorter than layers. Plan a large build in a few lines (the footprint, where each part stands, its heights and floors), then write the program: do not work out cells one by one or test every shape in your head; the bot expands the shapes, checks every cell and sends back what is wrong, with the cells. Draw it in the site's frame: give "origin": [0, 0, 0] and "rotation": 0, and the site's x, y, z in every shape (with another origin the program's 0, 0, 0 goes there, turned by rotation about it).
"structure": { "program": {
  "materials": { "wall": { "mix": [["stone_bricks", 7], ["mossy_stone_bricks", 2], ["cracked_stone_bricks", 1]] }, "roof": "dark_oak_stairs" },   // optional names: "$wall", "$roof"
  "parts": { "tower": [ ...shapes ] },   // optional: shapes drawn once, in their own coordinates, placed many times
  "shapes": [ ...shapes ] } }
Shapes run in order and a later one writes over an earlier one in every cell it covers: draw the masses first, then cut openings and add details. "air" empties a cell (a doorway, a window, a room carved out of the ground: dug when the world holds a block there); a cell no shape writes is left as the world has it. A box is [x1, y1, z1, x2, y2, z2], corners inclusive. Each shape takes "block": an id, { "name", "states" }, "$material", "air", or { "mix": [[block, weight], ...] } (chosen per cell, the same every time).
- { "box": [box], "fill": "solid" } fill solid (the default), hollow (its six faces, air inside), outline (its faces, the inside left as it is), walls (its four sides only), frame (its 12 edges); "thick": how deep the faces are (1 to 16).
- { "cylinder": [box], "fill": "walls", "thick": 2 } the round column inscribed in the box, solid, hollow (closed at both ends) or walls (a tube); "axis": "x" or "z" lays it down.
- { "cone": [box], "fill": "hollow" } narrows from the box's base to a point at its top (a tower's spire); { "pyramid": [box] } the same square. Hollow ones are open under them, to sit on walls.
- { "dome": [box], "fill": "hollow", "thick": 1 } half an ellipsoid standing on the box's base, open under it when hollow; { "sphere": [box] }.
- { "roof": [x1, y, z1, x2, z2], "style": "gable", "block": "spruce_stairs" } stairs over the footprint x1..x2, z1..z2, the eaves at y, each row one up and one in, each stair facing up its slope by itself. "style": gable (two slopes, the ridge along "ridge": "x" or "z", default the longer side), hip (four slopes), shed (one slope rising "toward": north, south, east or west) or flat (one layer of "block"). "overhang": 0 to 4 cells over the walls; "gable": a block filling the two gable ends under the slopes (the walls' kind); "cap": the top row of an odd span (default the stairs' slab); "under": fills the whole inside under the slopes (else a full block of the stairs' kind goes under each row, which rests on the row below).
- { "arch": [box], "block": "air", "style": "round" } the box's cells inside an arch: straight sides, a round or "pointed" top, its width along the longer of x and z ("axis" to choose), through the box's depth: with "air" a gateway, a door or a window cut through a wall; with a block, an arch's solid shape.
- { "line": [x1, y1, z1, x2, y2, z2] } one block wide between two cells (a beam, a rope of chain, a buttress's slope).
- { "stairs": [box], "dir": "north", "block": "oak_stairs" } a staircase walking up "dir" from the box's low end, one up per step, as wide as the box; a full block under each step, or "under" fills under it.
- { "cells": [[x, y, z], ...] } single cells: doors, beds, torches, lanterns, furniture.
- { "part": "tower", "at": [x, y, z], "turn": 90, "flip": "x" } a part's cells moved so its 0, 0, 0 lands on "at"; "turn" (0, 90, 180, 270 clockwise from above) and "flip" (x: east and west swap; z: north and south) turn it inside its own box, which keeps its corner; its stairs, doors and torches turn with it.
- { "group": [ ...shapes ] } several shapes under one repeat, ring or mirror.
Any shape may also take:
- "repeat": [n, dx, dy, dz]: n copies, each moved by the step (windows along a wall, merlons, pillars, floors, lanterns, houses along a street).
- "ring": { "around": [x1, z1, x2, z2], "count": 4 }: four copies turned a quarter round the middle of that footprint (corner towers, the four sides of a wall; its x and z lengths both odd or both even), or 2: a half turn.
- "mirror": { "x": [a, b] }: adds the image across the middle of a..b (x becomes a + b - x), "z" likewise, both: four. Stairs, doors and torches are mirrored too.
- "keep": true writes only cells no earlier shape wrote; "only": "stone_bricks" (or a list) writes only over cells holding those blocks.
At most 1500 shapes and 64 parts. The expanded cells go through every check above (support, ids, materials, the site).

THE GROUND UNDER A LARGE BUILD
Two site entries read the real ground cell by cell when the design is placed, so they are right where a large site's summary is rough:
- "level": [ { "area": [x1, z1, x2, z2], "y": 0, "block": "dirt" } ]: the area's ground made level at y: every block of the world at y and over it is dug (a hill's top, trees), every free cell under y is filled down to the ground with "block" (default dirt; "top" another block for the top cell, a paving: the bot cannot get grass blocks, and grass grows onto dirt by itself). Water and lava are left as they are (nothing is built in them): keep the build off a lake or a river, or bridge it.
- "footing": [ { "block": "cobblestone", "upTo": 0, "area": [x1, z1, x2, z2], "depth": 48 } ]: under each column's lowest structure block at y "upTo" or lower, the free cells are filled down to the ground (area optional: all the structure; depth at most 128).
Level a courtyard or a town's streets where they stand, give the walls and towers a footing where the ground falls away, and leave the ground as it is elsewhere.`;

/** The three worked examples (the system block's end). */
export const DESIGN_EXAMPLES = `EXAMPLE 1
Site (shortened): a 16 x 16 slice; the owner stands at x 8, z 2, y 0, facing south; ground height 0 for z 0 to 7 and -1 for z 8 to 15 (the ground falls away by one), grass on top. Request: a small hut (no preset suits it).
{"name":"cobble_hut","about":"a 5 x 5 cobblestone hut with an oak plank roof, glass windows, a torch, a door facing the owner, a footing where the ground falls and a gravel path","structure":{"layers":[["ccDcc","c...c","c.t.c","c...c","ccccc"],["cc.cc","g...g","c...c","g...g","ccgcc"],["ccccc","c...c","c...c","c...c","ccccc"],["ppppp","ppppp","ppppp","ppppp","ppppp"]],"legend":{"c":"cobblestone","p":"oak_planks","g":"glass_pane","D":{"name":"wooden_door","states":{"minecraft:cardinal_direction":"west","door_hinge_bit":0,"open_bit":0,"upper_block_bit":0}},"t":{"name":"torch","states":{"torch_facing_direction":"top"}}}},"origin":[6,0,5],"rotation":0,"site":{"fill":[{"box":[6,-1,8,10,-1,9],"block":"cobblestone"}],"set":[{"box":[8,-1,2,8,-1,4],"block":"gravel"}]}}

EXAMPLE 2
Site (shortened): a 16 x 16 slice; the owner stands at x 6, z 2, y 0, facing south; ground height 0 everywhere; under the grass dirt to y -3, stone from y -4 down. Request: a small cellar under the ground.
{"name":"small_cellar","about":"a 3 x 3 cellar four blocks down with a crafting table and a torch, a stairway from the surface in front of the owner","structure":{"layers":[["","","kt"]],"legend":{"k":"crafting_table","t":{"name":"torch","states":{"torch_facing_direction":"top"}}},"clear":[[0,0,0,2,2,2]]},"origin":[5,-4,7],"rotation":0,"site":{"dig":[[6,-1,4,6,0,4],[6,-2,5,6,0,5],[6,-3,6,6,-1,6]]}}

EXAMPLE 3
Site (shortened): a 128 x 128 slice given as a summary; the owner stands at x 64, z 2, y 0, facing south; the ground near 0, uneven by 2 to 4 to the south-east. Request: a small stone fort. (A shortened answer: a real castle has many more shapes: a keep, a gatehouse, rooms, details.)
{"name":"stone_fort","about":"a square stone fort 41 across: walls 12 high with a walkway and merlons, four round corner towers with spires, an arched gate facing the owner, a lit courtyard","structure":{"program":{"materials":{"wall":{"mix":[["stone_bricks",7],["cobblestone",2],["andesite",1]]}},"parts":{"tower":[{"cylinder":[0,0,0,10,17,10],"block":"$wall","fill":"walls","thick":2},{"cylinder":[2,1,2,8,17,8],"block":"air"},{"cylinder":[2,0,2,8,0,8],"block":"spruce_planks","repeat":[2,0,8,0]},{"cylinder":[-1,18,-1,11,18,11],"block":"stone_bricks"},{"cone":[-1,19,-1,11,29,11],"block":"spruce_planks","fill":"hollow"},{"box":[5,3,0,5,5,1],"block":"air","repeat":[2,0,8,0]},{"cells":[[5,1,5],[5,9,5],[5,19,5]],"block":{"name":"torch","states":{"torch_facing_direction":"top"}}}]},"shapes":[{"box":[44,0,30,84,0,70],"block":"cobblestone"},{"box":[44,1,30,84,12,70],"block":"$wall","fill":"walls","thick":3},{"box":[44,13,30,84,13,70],"block":"stone_bricks","fill":"walls","thick":3},{"cells":[[44,14,30]],"block":"stone_bricks","repeat":[21,2,0,0],"mirror":{"z":[30,70]}},{"cells":[[44,14,32]],"block":"stone_bricks","repeat":[19,0,0,2],"mirror":{"x":[44,84]}},{"part":"tower","at":[39,0,25],"ring":{"around":[39,25,89,75],"count":4}},{"arch":[61,1,30,67,8,32],"block":"air","style":"round"},{"cells":[[60,4,33],[68,4,33]],"block":{"name":"torch","states":{"torch_facing_direction":"north"}}},{"cells":[[50,1,36]],"block":{"name":"torch","states":{"torch_facing_direction":"top"}},"repeat":[4,9,0,0],"mirror":{"z":[36,64]}}]}},"origin":[0,0,0],"rotation":0,"site":{"level":[{"area":[47,33,81,67],"y":1}],"footing":[{"block":"cobblestone","upTo":0}],"set":[{"box":[62,-1,4,66,-1,29],"block":"gravel"}]}}`;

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

Answer with the whole changed design's JSON object only (the same schema, "name": "${o.name}"). Change what the owner asked for and what it needs (a footing, a way in, the site work round it); keep everything else exactly as it is: the same layers and legend (or the same program: its materials, parts and shapes, with shapes added, changed or taken out only where the change is), the same origin and rotation, the same site work. A structure drawn from a preset may stay that preset when the change does not touch it; otherwise give it as layers and legend, or as a program when it is one.`;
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

Place it at the site as for any design (its "origin", "rotation" and the site work that fits it into the ground) and change it as the owner asks. Give the structure as the preset gives it ("layers", "legend" and "clear", or its "program"), changed, not by the preset's name; keep what the change does not touch as it is. Answer with the design's JSON object only.`;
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

Answer with the whole bridge's JSON object only (the same schema, rotation 0, the layers in the site's axes). Add or change what the owner asked for; keep the rest of the plan as it is. The bridge is ${o.long} blocks long: its structure may be that long. The bot must still walk the deck from one end to the other: every floor cell on the way has two free cells over it, each step at most one up or down, the two ends where they are.`;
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
