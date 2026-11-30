# 0024: Block registry from a BDS palette dump

Date: 2026-10-29. Status: accepted (PLAN.md Phase 7 wave 8, Track AC; follows
[0022](0022-stairs-and-partial-blocks.md)). Server: BDS 1.26.60.6 (`bds-reg`, udp/19192). Details and
numbers: [../versions.md](../versions.md) "Block states", [../world-model.md](../world-model.md) "Decode path".

## Context

The Realm bot logs `unknown block runtime id ... (registry data is from 1.26.30); treated as a solid
"unknown" block`. Block runtime ids on 1.26.x are FNV-1a hashes of the NBT {name, states}; the registry
resolved them through minecraft-data, whose bedrock block states stop at 1.26.30. On 1.26.60 that left
every stairs block (new `minecraft:corner`), every fence, glass pane, bars, fire, chorus plant and
redstone wire (new connection states) and 124 new block types (poplar wood, wool and concrete stairs
and slabs, icicle, ...) unresolved. Unknown ids are solid cubes to the planner (1.5 high in the terrain
layer), so these blocks were invisible walls or floors that are not there. Track AA special-cased stairs
in the terrain layer (0022); everything else stayed unknown. Waiting for minecraft-data to ship newer
block data would leave the bot blind after every game update.

Measured while building the dump: the Script API (`BlockPermutation.getAllStates`) does not report the
states the network hash uses. It also reports flattened-away legacy states (`color` on every stained
glass pane, `top_slot_bit` on slabs next to `minecraft:vertical_half`, `direction` on doors next to
`minecraft:cardinal_direction`, `wall_block_type` on walls; 39 names, 66 053 permutations instead of
23 941). Hashing the Script API states as they come gives the wrong id for 494 of 1488 placed blocks.
BDS sends `minecraft:unknown` as runtime id -2, not as its hash.

## Decisions

1. **Dump the palette from BDS itself, through the truth pack, and check it in.** `truth:palette`
   enumerates every block type and every resolvable combination of its states; the dumper
   (`tools/bump-version/dump-palette.mjs`) also places the default permutation of every type
   (`truth:palettestrip`), reads the runtime ids the server sends, and per type drops the smallest
   state subset that makes the hash match (1473 of 1480 types verified; the 7 that cannot be held in
   place drop the states the others mostly drop). The result is `bot/data/block-palette/<version>.json`,
   keyed by game version (95 kB, compact, one block per line), with the BDS build and the probe
   statistics in the file. One command per BDS build; 1.26.61 is a re-dump.
2. **The registry's runtime-id table comes from the palette when the shim names one** (`blockPalette`
   in `version-shims/1.26.60.ts`), from minecraft-data otherwise (1.26.51, or a version without a
   file). Palette states equal to a minecraft-data state keep its state id, so everything indexed by
   state id (terrain classes, shapes.ts, the world cache's state table) is unchanged for those blocks;
   the others get ids after minecraft-data's (16 913 up).
3. **Palette-only states borrow hardness and collision boxes** from the closest minecraft-data state of
   the same block, or of a shape donor chosen by name suffix for new blocks (`_stairs` → oak_stairs,
   `_slab` → oak_slab, `_door` → wooden_door, ...). Blocks with no relative stay full solid cubes (the
   safe default the unknown fallback already had) but carry their real names. The boxes come from
   minecraft-data's blockCollisionShapes, as the terrain layer reads them for known states.
4. **Hash with an own FNV over the NBT bytes** (`fastBlockHash`, 26 ms for 23 941 states, about 4x
   faster than building the NBT with prismarine-nbt), checked equal to `blockHash` on every state in a
   unit test. Hashes are computed once per process.
5. **Keep the `unknown` fallback** (solid cube, warning once per id, `unknownRuntimeIds`) for ids still
   missing, e.g. a server newer than the dump; map runtime id -2 to the unknown block.
6. **Leave Track AA's stairs special case in place.** It is redundant on 1.26.60 (no stairs id is
   unknown); a unit test checks both paths give the same boxes. It still helps a 1.26.60+ server
   without a dump.

## Consequences

- 0 unknown runtime ids for one of every block type on BDS 1.26.60.6 and for the recorded fixture
  world; the world-registry e2e matches name and states against the truth pack for stairs (4 kinds,
  4 facings, corners, upside-down), slabs, doors, trapdoors, walls, fences, panes, bars, candles,
  copper and new 1.26 blocks, 0 mismatches.
- Fences, panes, bars and redstone wire are now known blocks to the terrain layer (fences: the 1.5-high
  post with arms from their neighbours, as for known fences; before: 1.5-high unknown cubes). nav-fence,
  nav-stairs, world-chunks and world-updates pass unchanged.
- Registry build cost is unchanged warm (about 50 ms, prismarine dominates); the first build in a
  process adds about 40 ms (13 ms file load, 26 ms hashing). The data file adds 95 kB to the repo per
  game version.
- Every BDS update needs a re-dump (one command, about 30 s on a local container) and a shim line;
  without it the bot falls back to the old behaviour for changed blocks, with the warning naming the
  data source.
- Shapes of palette-only states are borrowed, not measured: new door types use minecraft-data's single
  door shape (the terrain layer's state-dependent door panel applies to minecraft-data door ids only),
  and the new connection states are not used for collision yet (the terrain layer still derives fence
  and pane arms from the neighbours). Both are terrain-layer follow-ups (skills/terrain/shapes.ts
  `boxesOf`, Track AA's file).

## Measured

The world-registry e2e on bds-reg (BDS 1.26.60.6, 2026-10-29): one of every block type placed (1488 cells incl. door
halves) resolved to the truth name with 0 unknown runtime ids. The strip: one row per group, adjacent cells, so stairs
corners and connections are the server's own; identical rows merged; "palette" = a state minecraft-data 1.26.30 did
not have; every row: model name and states = truth. State ids are those of the 1.26.30 tables (decision 0094 moved
the block data since).

| block | states | runtime id | state id |
|---|---|---|---|
| oak_stairs | corner=none upside_down_bit=0 weirdo_direction=0 | -122484237 | 20175 (palette) |
| oak_stairs | corner=inner_left upside_down_bit=0 weirdo_direction=1 | 766941358 | 20177 (palette) |
| oak_stairs | corner=none upside_down_bit=0 weirdo_direction=2 | 465409 | 20193 (palette) |
| oak_stairs | corner=none upside_down_bit=0 weirdo_direction=3 | 61940232 | 20194 (palette) |
| oak_stairs | corner=inner_left upside_down_bit=0 weirdo_direction=0 | 705466535 | 20176 (palette) |
| oak_stairs | corner=outer_right upside_down_bit=0 weirdo_direction=0 | 357105324 | 20207 (palette) |
| stone_brick_stairs | corner=none upside_down_bit=0 weirdo_direction=0 | 965355805 | 23511 (palette) |
| stone_brick_stairs | corner=inner_left upside_down_bit=0 weirdo_direction=1 | -1339212908 | 23513 (palette) |
| stone_brick_stairs | corner=none upside_down_bit=0 weirdo_direction=2 | 842406159 | 23529 (palette) |
| stone_brick_stairs | corner=none upside_down_bit=0 weirdo_direction=3 | 903880982 | 23530 (palette) |
| stone_brick_stairs | corner=inner_left upside_down_bit=0 weirdo_direction=0 | -1400687731 | 23512 (palette) |
| cut_copper_stairs | corner=none upside_down_bit=0 weirdo_direction=0 | -374636541 | 17865 (palette) |
| cut_copper_stairs | corner=inner_left upside_down_bit=0 weirdo_direction=1 | -544235170 | 17867 (palette) |
| cut_copper_stairs | corner=none upside_down_bit=0 weirdo_direction=2 | -251686895 | 17883 (palette) |
| cut_copper_stairs | corner=none upside_down_bit=0 weirdo_direction=3 | -190212072 | 17884 (palette) |
| cut_copper_stairs | corner=inner_left upside_down_bit=0 weirdo_direction=0 | -605709993 | 17866 (palette) |
| cut_copper_stairs | corner=none upside_down_bit=1 weirdo_direction=3 | 384954925 | 17888 (palette) |
| white_wool_stairs | corner=none upside_down_bit=0 weirdo_direction=0 | 1191707346 | 24429 (palette) |
| white_wool_stairs | corner=inner_left upside_down_bit=0 weirdo_direction=1 | 733564343 | 24431 (palette) |
| white_wool_stairs | corner=none upside_down_bit=0 weirdo_direction=2 | 1314656992 | 24447 (palette) |
| white_wool_stairs | corner=none upside_down_bit=0 weirdo_direction=3 | 1253182169 | 24448 (palette) |
| white_wool_stairs | corner=inner_left upside_down_bit=0 weirdo_direction=0 | 795039166 | 24430 (palette) |
| white_concrete_stairs | corner=inner_right upside_down_bit=1 weirdo_direction=1 | 1162845150 | 24383 (palette) |
| oak_slab | vertical_half=bottom | -1547796892 | 6722 |
| oak_slab | vertical_half=top | 1728771929 | 6723 |
| oak_double_slab | vertical_half=bottom | 173263259 | 5345 |
| white_wool_slab | vertical_half=bottom | 1990068687 | 24427 (palette) |
| white_wool_slab | vertical_half=top | -311756528 | 24428 (palette) |
| white_wool_double_slab | vertical_half=bottom | -1221361390 | 24425 (palette) |
| poplar_slab | vertical_half=top | -1960025921 | 21416 (palette) |
| black_wool_slab | vertical_half=bottom | -496896735 | 17223 (palette) |
| cut_copper_slab | vertical_half=top | -99196711 | 9067 |
| wooden_door (lower / upper) | door_hinge_bit=0 cardinal_direction=south open_bit=0 upper_block_bit=0 / 1 | 650702320 / 1706008891 | 5492 / 5500 |
| poplar_door (lower / upper) | door_hinge_bit=1 cardinal_direction=east open_bit=1 upper_block_bit=0 / 1 | -1089404795 / -2144711366 | 20929 / 20930 (palette) |
| iron_door (lower / upper) | door_hinge_bit=0 cardinal_direction=north open_bit=0 upper_block_bit=0 / 1 | 1609016616 / -1630644109 | 6997 / 7005 |
| copper_door (lower / upper) | door_hinge_bit=1 cardinal_direction=west open_bit=0 upper_block_bit=0 / 1 | -1374303423 / 1865357302 | 11684 / 11692 |
| trapdoor | direction=0 open_bit=1 upside_down_bit=0 | -1673099720 | 1290 |
| poplar_trapdoor | direction=2 open_bit=0 upside_down_bit=0 | -1829628697 | 21481 (palette) |
| iron_trapdoor | direction=0 open_bit=0 upside_down_bit=1 | 1081251492 | 1894 |
| copper_trapdoor | direction=0 open_bit=0 upside_down_bit=0 | 826714304 | 11032 |
| fence_gate | in_wall_bit=0 cardinal_direction=south open_bit=0 | -1873042880 | 286 |
| poplar_fence_gate | in_wall_bit=0 cardinal_direction=south open_bit=1 | 2010117891 | 20966 (palette) |
| cobblestone_wall | east=short north=none south=none west=none post=1 | 1604075163 | 3997 |
| cobblestone_wall (x2) | east=short north=none south=none west=short post=0 | 1146933355 | 4050 |
| blackstone_wall | east=none north=none south=none west=short post=1 | -746116502 | 6200 |
| oak_fence | connection_east=1, others 0 | -574604076 | 20167 (palette) |
| oak_fence | connection_east=1 connection_west=1 | 480702495 | 20168 (palette) |
| oak_fence | connection_west=1, others 0 | -629848190 | 20160 (palette) |
| nether_brick_fence | all connections 0 | 446961403 | 20063 (palette) |
| poplar_fence | all connections 0 | -535511961 | 20945 (palette) |
| glass_pane | connection_east=1, others 0 | 723880213 | 18845 (palette) |
| glass_pane (x2) | connection_east=1 connection_west=1 | -331426358 | 18846 (palette) |
| red_stained_glass_pane | connection_east=1 connection_west=1 | 1769262805 | 21900 (palette) |
| iron_bars | connection_east=1 connection_west=1 | 686455481 | 19408 (palette) |
| copper_bars | connection_west=1, others 0 | -1822166287 | 17794 (palette) |
| redstone_wire (x2) | redstone_east=side redstone_west=side north=none south=none signal=0 | -161133073 | 22384 (palette) |
| redstone_wire | all none, signal=0 | 1399972871 | 21951 (palette) |
| candle | candles=2 lit=1 | -857350126 | 14956 |
| white_candle | candles=0 lit=0 | 1754953123 | 9173 |
| candle_cake | lit=0 | -281139171 | 15161 |
| copper_block | | -593390456 | 7826 |
| exposed_copper | | 600140015 | 2222 |
| waxed_oxidized_copper | | -1317255528 | 15119 |
| copper_bulb | lit=1 powered_bit=0 | 1229100855 | 6893 |
| copper_grate | | 596285486 | 1963 |
| copper_chest | cardinal_direction=north | -327497521 | 5485 |
| copper_lantern | hanging=0 | 639828303 | 16872 |
| lightning_rod | facing_direction=0 powered_bit=0 | 1504023697 | 3973 |
| poplar_planks | | 1414931100 | 21364 (palette) |
| poplar_log | pillar_axis=x | -663707234 | 21362 (palette) |
| stripped_poplar_wood | pillar_axis=y | 303175278 | 23610 (palette) |
| orange_poplar_leaves | persistent_bit=0 update_bit=0 | -1018857853 | 20259 (palette) |
| poplar_sapling | age_bit=0 | -67767387 | 21381 (palette) |
| red_shrub | | 1319997426 | 21890 (palette) |
| disc_press | cardinal_direction=south | -1559215611 | 18225 (palette) |
| ice_crystal | block_face=up | 1179756793 | 19373 (palette) |
| icicle | attached_bit=0 dripstone_thickness=tip hanging=1 | -1905243028 | 19379 (palette) |
| poplar_shelf | cardinal_direction=south powered_bit=0 powered_shelf_type=0 | 1343894540 | 21383 (palette) |

95 placements, 98 non-air cells (4 upper door halves; shelf_mushroom popped off the grass), 69 of them
palette-only states. Explicitly set stairs corners are reshaped by the server from the neighbours (an
isolated staircase is `none`); the strip still shows inner_left, inner_right and outer_right, and the
unit test covers all 5 corners of every stairs block by hash.
