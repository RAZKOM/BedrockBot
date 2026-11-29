# 0146: Layered blocks counted by layer, topped up, got and kept (Track B17)

Date: 2026-11-29. Status: accepted. It builds on [0124](0124-block-states.md), [0131](0131-fetch-builds-that-run-by-themselves.md)
and [0144](0144-room-near-home.md). There is no new setting and no new dependency. Details are in
[../build.md](../build.md) "Layered blocks", [../crafting.md](../crafting.md) and [../get.md](../get.md).

## Context

A layered block is one cell that takes several items, one click each: snow layers (`height`, 0 to 7: 1 to 8 layers),
sea pickles (`cluster_count`, 1 to 4) and candles (`candles`, 1 to 4). On the Realm a house had snow layer cells of 4
layers next to its lights, and the lights melted some of them (snow melts at a block light over 11).

- The bill counted a part-melted cell as a whole cell: it asked 16 layers where 8 were missing.
- Nothing could get snow: `cannot get 16 snow_layer (no recipe and !get does not know it)`.
- A resume called a part-melted cell `another block`. When the runner did try such a cell, it clicked from where the
  bot stood (`add to it: out_of_reach`): the walk to a stand is part of the first click, and a cell that already holds
  a block skipped the first click.
- Melted snow never stayed done: the build had no second look.

## Decision

1. **A layered cell counts what it lacks.** With the file's count H and h in the world (the same block), the cell needs
   H - h items, and none when h is H or more (`states.ts` `layerFill`, `itemsLeft`). The plan, the job's materials and
   sections, a round's want and the runner's takes all count this way.
2. **A lower cell is topped up.** The plan places onto it; the resume's survey unmarks it (`topped up`); the runner
   walks to a stand that reaches the cell (`canDigFrom`) and clicks only the merges left. A higher cell is `another
   block` and is left, and the end line says so (`N with more layers than the file (left)`).
3. **Snow can be got.** The server's recipes make snow (4 snowballs to 1 snow block, in the hand's grid; 3 snow blocks to
   6 layers, at a table). `!get snowball` mines snow (`!mine snow`, which takes snow blocks and snow layers, never a
   cell of the running build), and the bill gets snowballs per 4 a snow block dug. Without a shovel carried, or with
   no snow within 32 blocks that the mine may dig (outside the base's `protectRadius`), the bill says why instead.
4. **Melting is handled, the world is not changed.** A build with snow layers runs as a job whatever its size, and its
   snow layers go in its last stretch. Before `done`, the job
   reads its snow cells again and tops up what melted, at most `MELT_ROUNDS` (2) rounds. The end line says what melted,
   what was left, and how many cells stand by an estimated block light over 11 (from the block data's light levels;
   the server sends no light). No game rule is changed.

## Consequences

- A build over part-filled layered cells asks and places fewer items. A cell with more than the file stays as it is.
- A snow build near strong light ends with a count of cells that will melt again, instead of looping.
- The snowball count is blocks dug times 4: snow layers dug give fewer, so a round can come short and the next bill asks
  again.
- Not covered: pink petals (one item a cell), turtle eggs of more than one egg (refused), double slabs and candle cakes
  as partial fills, ice and snow blocks melting, powder snow, getting a shovel, and `!get snow` giving snow blocks.
