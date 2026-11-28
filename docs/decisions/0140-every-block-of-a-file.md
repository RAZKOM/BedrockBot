# 0140: Every block of a file gets placed (Track B14)

Date: 2026-11-28. Status: accepted. No new setting. Details: [../build.md](../build.md) "Every block of a file (Track
B14)"; the refusals this replaces are [0124](0124-block-states.md)'s and [0136](0136-upper-floor-with-a-real-kit.md)'s
("blocks nothing holds"), the column limit [0128](0128-builder-at-full-size.md)'s.

## Context

A house of 9 573 blocks ended `done` on a real world with 185 cells refused before anything was planned and 40
skipped. Refused: 98 water, 30 coral fans, 13 vines, 11 banners, 12 end rods, 7 string, 6 bubble columns, 3 signs on
cauldrons, 2 carpets on a crafter and a smithing table, a flower pot on a trapdoor, a candle cake, a grindstone.
Skipped: 35 cells of the outer edge of a roof 15 over the ground (`no support`, then `out of reach`) and 5 in a
furnished room. A second `!build resume` ended at once with the same cells skipped.

The refusals said "not measured" or "the builder never clicks". The skips had one cause: `buildColumnMax` is 6 where
the test runs had used 16. Built offline with 6, the same file skipped the same 35 cells: no column of 6 reached the
roof's edge from the floor 7 under it, and none from outside.

## Decision

Each kind is measured on a server (e2e `build-measure-b14`, raw clicks) and placed the way the measurement allows, or
refused with what was measured.

1. **The sneak key.** A block whose click opens or uses it takes a placement when the sneak key is held: 51 kinds
   measured (containers, tables, furnaces, trapdoors, gates, buttons, levers, repeaters, a cake, a bed, pots, shelves on
   every face), every one took the block and none was used or fed the stack. `PlaceOptions.sneak`: the PlaceSkill takes
   a face that needs no key first, holds the key 6 ticks before the click otherwise, and releases it after. The
   builder's `clickable` is `sneakClickable`. A tripwire hook, string, a button and a lever are clicked without a box.
2. **A block for the click.** An end rod needs no holder (it stays when the block it was clicked on goes, on all six
   faces). Where its face is a cell the build fills later (two rods that point at each other), a scaffold block goes
   into that cell for the click and is dug at once (`clickTemp`).
3. **Vines.** One face a click: the side face of a full block (a second click adds none, a click under a block or on
   a vine places none). A vine under a vine on the same side stays without a block of its own: it is placed after the
   vine over it, on a block set into its holder's cell and dug at once, and a block of the build in that cell comes
   after it (`hang.ts hung`).
4. **Coral fans, candle cakes, grindstones, string.** A dead fan on the top of a full block or on a side
   (`coral_direction` by the face); a living one is placed dead out of water and is refused. A candle cake is a cake
   and a click with the candle, without the sneak key. A grindstone's `attachment` comes from a Java file's `face`.
   String is `trip_wire`, on any face, on another string too.
5. **Banners** are placed plain in the colour a Java file's block name gives (kept as a `colour` state by the mapping;
   the item is `banner` with the colour as metadata, written `banner/15`). The pattern is never placed; the end line
   says how many came plain.
6. **Water last, from buckets** (`water.ts`). A source is `water` with `liquid_depth` 0 (Java `level=0`); other depths
   are no cell of the build. Water is planned after every other block and lies in sections of its own. A cell with two
   sources beside it over a floor becomes a source by itself (measured), so each pour is the cell in reach that makes
   the most cells fill, and the cells that fill are steps that wait. The bucket is filled again from a source of the
   build that comes back, else at the nearest water of the world. The bill asks for two buckets when a source of the
   file comes back, else one a cell up to four. A bubble column is a source poured over soul sand or magma.
7. **The last tries.** A cell that would be skipped as out of reach gets, in this order: a stand up to 5.5 from its
   centre when the block it is clicked on is within the click reach less 0.4 (`LAST_REACH`: the server measures the
   clicked block, 4.5 to the cell is the builder's own margin); a column from whose top that holds; a column higher than
   `buildColumnMax`, up to 16 (`COLUMN_LAST`). A cell beside one that still waits waits too instead of being skipped
   as `no support`. Coral fans are placed with the last blocks: a rug of them left no cell for a column under a roof.
8. **The end line** names what is missing by kind and count (`missing: 98 water, 35 dark_oak_planks, ...`).

## Why

- A refusal that says "not measured" is a measurement not made. Every one of these took a short probe.
- The sneak key is what a player uses; it also ends Track B11's rule that a shelf is never clicked (a plain click fed
  it the stack; with the key nothing was taken, measured on every face).
- Pouring every cell of a pool needs a stand in reach of each: a pool 12 by 8 inside a rim has a middle no stand
  reaches. The game's own rule fills it from 11 pours.
- `buildColumnMax` keeps the columns the plan chooses freely low. A hole in a roof is worse than one column of 12,
  and 16 is what the long test builds have used since Track B9 with no fall. The limit is not raised: only a cell with
  no other way gets the taller column.

## Consequences

- A file's water needs buckets (empty or full) and, for the first two pours, still water within 256 blocks. Buckets
  and banners are carried loose: no box counts a full bucket or a banner's colour.
- A waterlogged block of a Java file is placed dry, a filled cauldron empty: the mapping drops both.
- Still refused, with the reason measured: a vine on more than one face or held from above only, a living coral fan,
  a banner in a Bedrock structure file (its colour is block entity data), what lies on a trapdoor that is open or in
  the lower half, lava.
- A cell more than 16 over every stand, with a floor under it that takes no column, is still skipped.
