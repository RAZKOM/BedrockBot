# 0154: A tall valley build plans from the ground, digs with a tool, and keeps its food far from home

Date: 2026-11-30. Status: accepted. It builds on [0133](0133-valley-map-art.md) (valley map art), [0136](0136-upper-floor-with-a-real-kit.md)
(columns climbed again) and [0139](0139-food-through-a-long-job.md) (a job's food stock). No new setting, no new dependency.
Details are in [../build.md](../build.md) "Tall valley builds".

## Context

A valley map art of 2 x 2 maps (strips up to 106 high) built on a live server 230 to 280 blocks from home went at
about 700 cells an hour. Its log showed four general faults: columns skipped after `walk to the column: unreachable`
three times, columns climbed again for cells that did not wait for an item, the scaffold dug by hand (199 ticks a
block) while a Mending pickaxe worn into its reserve was in the hotbar, and the food stock refusing to refill because
home was farther than 64 (the bot died at the site). An offline measure of the whole art (every section planned and
applied, every walk checked by a flood from where the bot stands) found 129 walks no flood gets to, 68 of them to a
column's base.

## Decision

1. **A `free` (map art) plan takes only the ground of its area's faces as reached from outside**: the lowest stand of
   each face column, within 4 of the lowest of the ring. A face that cuts through a tall build already standing no
   longer gives its tops as reached. Other builds keep every face stand (their faces are terrain).
2. **A column the bot is no longer on is dug and put up again** from its base, instead of a walk to a base its own
   block fills.
3. **A column is climbed again only for cells that waited for their item.**
4. **The scaffold is dug with a tool, never by hand, when one is carried**: when no other tool can be got, the runner
   uses a hotbar tool that only its Mending reserve keeps back, down to the hard wear limit, and says so once.
5. **A round for the scaffold pickaxe counts the fresh ones it brought** (the kit's tools are otherwise never counted),
   and a round that stopped short after bringing one goes on with it rather than giving the tool up for the job.
6. **A tool is crafted of what is carried, the build's own blocks too**, when the bill's chain that spares the
   build's blocks misses what no carried box holds (a stone pickaxe of the art's planks and cobblestone rather than a
   `!get` for another wood and cobbled deepslate that never came).
7. **A descend dig that times out waits past the hotbar's pause after a refused pull (11 s) and digs once more**,
   instead of three tries within 1.5 s with the wrong tool and a column left standing under the bot.
8. **A box taken out of the main inventory swaps with a tool when no other hotbar slot can be given**: a tool kept
   back for wear first, then a second tool of a kind, then any tool but a weapon; never the selected slot.
9. **A round whose running section fits takes for the sections after it**, in their order, up to the free room, of the
   kinds the home chests hold loose (never a craft ahead: Track B9's reason for one section a round).
10. **A build farther from home than the food chore reaches takes food from home in its fetch rounds** while fewer than
   `foodStock` points are carried.

## Consequences

The offline measure of the art goes from 129 walks out of reach to 5 (none to a column's base). The column cost stays
(0.57 column blocks a placed cell, about 26 of 40 hours at the live rates): standing on the art or bridging along a
strip, which would cut it, is not done (the drops beside a 1-wide strip are deeper than the stand rules allow). A kept
tool wears towards the hard limit when nothing else digs; the owner's `mendAt` still keeps it from breaking.
