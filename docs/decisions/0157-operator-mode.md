# 0157: Operator mode: the owner's box changes with the game's commands, previewed first and undone from saves

Date: 2026-11-30. Status: accepted. It uses the test bench's command runner and op check of
[0075](0075-test-harness.md), the box words of [0053](0053-quarry-and-tunnel.md) (the quarry), a job's result of
[0150](0150-how-a-job-ended.md), the roles of [0155](0155-roles-and-panel-sign-in.md) and the panel's one preview of
[0156](0156-panel-by-the-owners-questions.md). No new setting, no new dependency. Details are in
[../operator.md](../operator.md) and [../dev/operator.md](../dev/operator.md).

## Context

On a world where the bot is op'd, the owner could already send one slash command through it (`!run`, `!test cmd`), and
the builder places and digs boxes by hand. Neither answers "make this box glass" or "empty this room" for a box larger
than one command takes: the game caps `/fill` and `/clone` at 32 768 blocks, a hand-written command shows nothing
before it changes the world, and nothing puts back what it replaced. A wrong corner or a box over a chest is lost for
good, and one command that matches more than meant (a `/clear` by item kind once deleted a shulker box full of rockets) is
not taken back.

## Decision

1. **Five owner commands**: `!fill <box> <block> [hollow|outline|keep|replace <block>]`, `!empty <box>` (the same as
   `!fill <box> air`; named so it is never confused with the game's `/clear`, which empties inventories),
   `!clone <box> to <corner> [masked] [move]`, `!structure save|load|list|delete` and `!undo`. A box is the quarry's
   words (two corners or `here <w> <d> <depth> [direction]`) or two waypoints. A member and everyone else are refused
   (`COMMAND_ROLES`, owner).
2. **The preview first, always.** Each command answers with the box, its size and what it replaces by kind, counted
   from the world model, plus a `careful:` line for containers, blocks someone built and a builder's site. Nothing is
   sent until `!<command> yes` (within 5 minutes) or a trailing `yes`; the panel's Run now shows the same lines
   (`GET /api/preview`) and sends the trailing `yes`; the queue takes the commands only with it.
3. **Refused outright**: a player or the bot in or on a box that changes, a box over a running build's site, a box not
   loaded (the bot only changes what it can see and count), outside the world, over 262 144 blocks, a clone onto its
   own box.
4. **Parts**: a box over 32 768 blocks goes in parts, the quarry's tiles of at most 64 a side in slabs that fit one
   command and one structure; air top first. The preview says how many.
5. **Undo from saves**: before a change, every part is saved with `/structure save bbundo_<n>[_<k>]` (blocks with their
   contents, no entities). `!undo` shows the newest change, `!undo yes` loads its saves back and deletes them. The last
   10 are kept in a book per server in the config folder; older saves are deleted from the world.
6. **Only `/fill`, `/clone` and `/structure` leave**, through one guard (`sendable`); never `/clear` and never anything
   on `!run`'s refusal list. Each command is a job with a result: done, partly done (with what `!undo` does), failed
   with the server's words (not op'd, cheats off), stopped. Saves nobody needs any more are deleted after the end line.

## Consequences

- An owner can change a box of any size up to 262 144 blocks in about a second and take it back; the builder stays the
  bot's survival way, with its own blocks and time, and each side's guide points at the other.
- The world keeps up to 10 changes' saves (one structure a part) in its file until they are undone or pushed out.
- `!undo` puts back the box only: the game's own changes next to it (grass under a filled block turning to dirt, sand
  falling, water flowing) stay.
- The commands share the test bench's runner and its limit of 60 commands a minute; a busy minute makes a job wait.
- The builder's files are read, never changed: a running build's box from its controller, a kept site from its
  progress file.

## Measured

On bds-dig (BDS in Docker on the PC, a flat world; `bot/test/e2e/operator.test.ts`, each run in a fresh area with the
bot op'd; n = 9 runs of the 75-block fill, 8 of the large boxes):

| Change | Parts | Whole job | Of it the saves for undo | Post to end line | Its undo (post to end line) |
|---|---|---|---|---|---|
| fill 5 x 3 x 5 (75 blocks) | 1 | 0.4 s | 152 to 213 ms | 428 to 478 ms | 0.1 s (438 to 659 ms) |
| fill 40 x 22 x 40 (35 200) | 2 | 0.5 to 0.6 s | 198 to 261 ms | 888 to 1 042 ms | 0.2 to 0.4 s (434 to 892 ms) |
| fill 40 x 60 x 40 (96 000) | 3 | 1.1 to 1.3 s | 365 to 399 ms | 1 413 to 1 754 ms | 0.7 to 0.9 s (1 032 to 1 721 ms) |
| empty, clone, structure load | 1 | 0.2 s | about 0.1 s | | |

So the save adds about a third of the time of a change, and an undo costs about as much as the change. In every run
`!undo` left the box as the ground was, and at the end the area matched the flat ground block for block. A chest with
5 bread and 64 cobblestone emptied by `!empty` dropped nothing (0 item entities near it) and came back from `!undo`
with the same stacks in the same slots (5 of 5). The preview's counts matched the ground (`50 dirt, 25 air,
25 grass_block` for a fill into it); a hollow glass box cloned counted `44 air -> the copy's 44 glass; 4 the same
already`; a structure loaded turned 90 had x and z swapped and the same blocks. Refused as designed: a member in the
game, a player standing in the box, a box 3 000 blocks away (not loaded), the bot deop'd (failed: `the server gives me
member rights`, nothing changed, nothing kept for undo), `!queue add` without `yes`; with it the job ran and ended
done. The member's whispered refusal reached them 9.9 and 10.2 s after their whisper in two full runs: the chat sends
at most 8 lines a 10 s, and the end lines of the cases before had filled it (3 of 5 full runs failed on it while the
test waited 10 s); alone it came at once.

Grass that turned to dirt under a filled box while it was there: 0 to 4 blocks a run (`randomTickSpeed` 1). It is
outside the box, so `!undo` does not put it back. At the runner's limit of 60 commands a minute, a full run's queued
75-block fill took 18.2 to 18.7 s in 4 of 6 runs, waiting to send its op check (twice) or its save (17.2 and 17.7 s). An
undo of 3 parts said its end line 39 to 40 s after its blocks were back (2 runs), waiting to delete its 3 saves. Since
the deletes moved after the end line, it says it 1.3 s after the post. ux-core 6 of 6 and panel-actions 8 of 8 passed
on the same server.

## Addendum: the command reach

On a Realm a `!structure save` of a box whose far corner was about 5 chunks from the bot failed with
`commands.generic.outOfWorld`, and the job said `that place is not loaded: !goto near it` with the bot standing next to
the box. The server runs commands only in the chunks it ticks: a disc of chunks round a player, its simulation
distance. Measured on the Realm with `/testforblock` from the bot: chunk offset (0, 4) took it, (0, 5) and (3, 4) did
not, so a disc of 4 chunks (the Realm's setting), whatever the bot's view distance.

1. **Asked, not assumed.** Every server ticks at least 4 chunks round a player (the game's lowest simulation
   distance), so a box within 4 chunks of the bot is sent as before. For the corners of a box farther out, the server
   is asked first with one `/testforblock <corner> air` each (it changes nothing; `sendable` takes it), before any
   save. A bound of 4 chunks alone would have needed no question, but would refuse boxes a server set to a larger
   simulation distance (BDS's `tick-distance` goes up to 12) runs without trouble; the question costs one command a
   far corner (at most 4 a box, 8 for a clone) and only for a box past 4 chunks. The chat's preview asks the same
   question before it offers `yes` (2026-12-01: on the Realm a preview offered `!fill yes` for a box the run then
   refused), and asks again when it runs (the bot may have moved). The panel's preview stays synchronous: a box past
   4 chunks is asked when it runs, and refused with nothing changed.
2. **What to do, plainly.** `out of the server's reach from me` with the corner and its distance, then: move the bot to
   the box's middle (`!goto x y z`) when the box fits within 4 chunks of the middle, split the box when the bot is at
   the middle already, both otherwise. `!goto near it` is said only for a box the world model lacks and that lies
   beyond 4 chunks of the bot; nearer, `wait a moment`.

Measured on bds-dig (BDS 1.26.65.1; its server.properties sets no `tick-distance`, so the default 4), the e2e's reach
case, twice: `/testforblock` from the bot took 3 and 4 chunks west (`commands.testforblock.success`) and refused 5, 6
and 8 (`commands.testforblock.outOfWorld`): the same disc of 4 as the Realm. A `!fill` of 33 blocks whose far corner
was 6 chunks out: one question, refused 213 ms after the post with the middle to go to, no save, no undo entry; the
same fill 4 chunks out: asked nothing, done in 0.2 s, undone. The truth pack cannot read the far box either (its
chunks are not running). The whole operator e2e 8 of 8 after it.

## Addendum: instant builds

Track B33, 2026-12-09.

On an op'd world a design, a preset or a structure file can be built with the game's commands instead of by hand:
`!build design|preset|file <name> ... instant`. It is an operator plan of a new kind (`build`), so everything above
holds for it: the owner's only, the preview first with nothing sent before `!build yes` (or a trailing `yes`; the
queue only with it), the same refusals (a player or the bot in the box, a running build's site, a box not loaded or
past the command reach), the box saved for `!undo` before any change, one job with its end line.

1. **The plan is the fewest commands the shape allows, found by a greedy and proved by simulation.** The build's final
   grid (each cell its block with the states its command gives, or air for a dug cell, or fixed: a cell the build
   leaves) becomes a list of `/fill` (with `hollow` where it fits), `/setblock` and `/clone`, planned backwards: the
   last command first, a box of one block over cells that are that block or that a later command sets
   (overpainting: a box of planks over a whole house, the inside air after it), at most 32 768 cells a box, never over
   a fixed cell. A box equal to the cells one offset away is a `/clone` of cells built before it. A few strategies and
   random restarts run for 1.5 s at most, and the plan with the fewest commands wins; every plan is simulated on the
   grid first (every target as planned, no fixed cell touched, every box within the limit) and only one that passes
   is used. An optimal cover is NP-hard; the greedy is measured instead (below). The naive plan (one `/setblock` a
   cell) was the alternative: 5 to 26 times the commands on the shipped presets.
2. **Order by what the game does, measured.** The plain blocks first, then what falls, then what hangs, then liquids,
   each class from the state the ones before left: a torch set before its wall drops at once, sand over air falls (both
   seen on BDS). A door is one `/setblock` of its lower half and a bed one of its head: the game sets the other half
   with it and refuses a command for it after (`commands.setblock.failed`). A command that changes nothing
   (`commands.setblock.noChange`, a `/fill` of count 0) is no failure.
3. **`/setblock` joins the sendable commands** (`^/(fill|setblock|clone|structure|testforblock) `): an instant build's
   single cells. Still never `/clear`, never anything of `!run`'s refusals.
4. **Read back, not trusted.** `READ_BACK_MS` after the last command every planned cell is read from the world model
   (name and the states given). The end line says `read back: every cell as planned`, or how many are not, the first
   one, and what fixes them (the same command again, `instant` or by hand) beside `!undo`.
5. **The rate is a setting, the default unchanged.** `buildInstantRate` (60 a minute, 10 to 240) is the runner's
   window for these commands only; the other operator commands keep 60. On BDS 120 `/setblock` through the runner at
   120 and 240 a minute went at about 390 a minute (the runner's 150 ms gap and the answer), every answer within
   110 ms, the connection never dropped. A Realm was not measured, so the default stays the one every operator command
   has used there without trouble.
6. **One box limit.** An instant build's box is at most the limit of one operator change (262 144 blocks), saved whole
   for `!undo`; a larger one is refused before it is planned, with the survival build named. A staircased map art
   (65 792 blocks in a box 256 x 145 x 257) is over it. The planner stops starting first passes after 20 s: a flat
   2 x 2 map art took 199 s for all four (52 s for one, 6 % more commands).
7. **The minute is shared.** A command at the operator commands' 60 a minute after a burst at a higher rate waits until
   enough of the burst has left the minute (the runner waited for the oldest send only, and refused after 100 waits).

Measured (BDS 1.26.65 on the PC, `bot/test/e2e/build-instant.test.ts`, the bot op'd): the large house preset 576
blocks in 70 commands (the per-kind plan 105, naive 576), 61.8 s at 60 a minute (60 at once, then a wait for the
minute), read back 577 of 577 cells as planned, `!undo` gave the area back block for block; a design with site work and
68 dug cells 260 blocks in 47 commands, 38.4 s, read back exact, undone; a DG3 bridge of 7 copies 126 blocks in 19
commands with 3 `/clone`, 7.8 s, read back exact, undone; at 240 a minute a real `!design` castle 1 695 blocks in 183
commands, 28.3 s, and a drawn castle 44 x 19 x 44 of 3 617 blocks in 192 commands, 29.7 s, each read back exact and
undone (the survival builder's estimates: 30 and 60 minutes). The planner on every preset and test design:
[../dev/operator.md](../dev/operator.md) "Instant builds".

Open: a Realm run (the rate and the answers there); a build larger than the command reach is refused, not moved
through; entities (item frames, armour stands, paintings) are not part of a build's grid; a castle that fills a
design's site is not drawn by `!design` at its defaults (cut at 64 000 tokens and 600 s: [../dev/design.md](../dev/design.md)
"How large a design gets").

## Addendum: instant builds in parts

Track B36, 2026-12-10.

The owner's `!build design gothic_hill_castle instant` (DG5's castle on a hill: 70 x 53 x 78 with its site work,
27 165 blocks) was refused: its box was over one change's 262 144 cells. As one grid it was also too heavy for the
bot: 122 ms a planning step and over 380 MB. A build larger than one part now goes in parts, in one job.

1. **Parts of whole columns.** A box of more than 65 536 cells or more than 64 across is cut into tiles of whole
   columns, as large as hold 20 000 cells (8 to 32 a side), row by row with every other row turned back. Whole columns
   keep what falls and what hangs under a ceiling in its part. Each part is its own grid, plan and save, so the
   memory, a planning slice and a save do not grow with the box. The limit is now 512 x 384 x 512 (the world's height);
   past it the survival build is named. Cutting by height too was the alternative: sand and a ceiling's lanterns would
   then lean on a part not built yet.
2. **Stages across parts.** Each part's plain and falling blocks go as the bot comes to it. Its hanging blocks and
   liquids wait until every part touching it has its plain blocks, so a torch on the next part's wall or a bed across
   the cut has its holder. A part holding a cell that another part's command sets (a bed's foot) is saved too.
3. **One undo, saved as it goes.** Each part is saved just before its first command, into the build's one undo entry,
   with its stage. `!undo` puts the parts back last first, walking to each as the build did. The undo of a build in
   parts has no box limit and asks no reach first. Saving the whole box before the first command was the alternative:
   it took a walk round the whole build before anything changed, and saved parts that are never built.
4. **The bot goes to the parts.** A part out of the server's reach (its corners past the command reach and the server
   not taking the far ones) is reached by a walk to beside the whole build, else beside the part. The walk never digs,
   breaks, places or takes a hurting fall. A part the bot did not have when the build was shown is planned when it
   gets there; the preview guesses its commands from the others.
5. **Stop and resume.** A stop, a refusal or a walk that fails ends the job with the parts done and `!build resume`
   first. The book keeps the build's words until it is done. `!build resume` plans the build again (the parts done
   plan to nothing) and adds to the same undo entry while it is the newest. The owner's `!build resume` goes to the
   instant build when it stopped after the survival builder's own build did.
6. **The preview says the faster rate.** At the default 60 a minute the castle is about 1 h 37 min, so the preview adds
   what 240 would make it (`!set buildInstantRate 240: about 24 min`). The default is unchanged: a Realm's rate is not
   measured.

7. **No container by a clone.** On BDS a `/clone` over a row of chests left those cells as they were (3 of the
   castle's 27 288 cells, the bot's read-back and the server's agreeing); a container is now set by `/fill` or
   `/setblock` only (5 more commands on the castle).

Measured: the castle fixture planned offline (the Mac, `operator-instant.test.ts`): 20 parts of 18 x 16 columns,
27 165 blocks in 5 821 commands (320 copies), 16 saves, 14.6 to 29.6 s of planning, a 10 ms timer's longest wait 28 to
47 ms. On bds-build (`build-instant.test.ts` gothic: the castle on a hill of stone made for it, the bot 90 blocks west,
at 240 a minute): 27 161 blocks in 5 843 commands over 20 parts (648 copies), planned at the preview in 12.3 s, built
in 31 min (188 commands a minute: the answers set the pace; the preview said about 24 min, and 1 h 37 min at 60), one
walk, read back by the server 27 286 of 27 286 cells, `!undo` put the 114 346 blocks of its 16 saves back in 30.2 s,
the area as before ([../dev/operator.md](../dev/operator.md) "Parts of a build" and "Measured").

## Addendum: a player in the way waits

Track B37, 2026-12-11.

On the Realm the owner walked round their castle while it went up at 240 a minute; after 968 of 5 926 commands the
job ended (`0 of 20 parts done ...; <owner> stepped into the box`), the bot went idle, and the owner did not know
why. A build is long, and the person watching it is the one most likely to stand in it.

1. **Wait, never build over.** A command whose box a player stands over (`playerOver`, as before) is put aside, with
   every later command that may not go before it: one over the same cells, a `/clone` of its cells or of cells it
   changes, one of a later phase (a falling block before its support). The rest of the part's pass go on; the put-aside
   ones go, in their own order, as soon as nobody stands in them, so the world ends as the plan's order leaves it.
   Only when every command left waits does the job wait. It goes on by itself and ends after 5 minutes of waiting with
   the resume line. The same holds for the plain operator jobs once running and for the undo of a build in parts; a
   player in the box at the start of a build or of that undo is a `careful:` line, not a refusal (a `!fill`, `!clone`
   or `!structure load` still refuses it: one box the owner chose, said in one line).
2. **Said where the player sees it.** The waiting is said once (at most once a minute), and a job's stop or failure is
   an alert (the quiet level, ahead of other replies), as the survival builder's stops are. The stop line is plain:
   the cause, the commands done with the percentage, `!build resume carries on`; the parts and saves go to the log and
   the panel's build card. Counts are in commands: parts done count only parts whose last stage is in.

Measured: unit cases only (the PC and the Mac); no Realm or BDS run yet.

## Addendum: commands in flight

Track CB1, 2026-12-11. The castle above took 31 min, and the server was idle for nearly all of it. One at a time, a
command waits for the bot's next tick to go out and for the server's next tick to answer: 91 ms on BDS, 45 to 60 ms on
a Realm. The runner then adds its 150 ms gap, and the minute window caps it at 240.

**Ways measured** (on bds-build, the castle's 5 821 commands replayed in flat areas; the numbers are in
[../dev/operator.md](../dev/operator.md) "Measured"):

- **Today's sending** (the runner at 240 a minute): about 24 min for the castle.
- **One at a time without the gap:** 7.7 min.
- **Commands in flight:** each answer still came in 91 ms, and the castle's time fell with the count. At 2 in flight
  it took 231 s, at 8 it took 58 s, at 32 it took 14 s, and at 128 it took 3.6 s. There were no refusals, no
  timeouts, no answer out of order, and the connection stayed up.
  - With 32 in flight the castle came out cell for cell as with one at a time (351 944 cells read from the bot's
    world model). The only exceptions were 96 cells the game changes by itself: grass under a block turning to dirt,
    and leaves placed without `persistent_bit` decaying (measured before B37 set them persistent).
  - A random sequence of 1 500 overwriting fills, setblocks and clones gave the same answers, command by command, at
    1, 4, 32 and 128 in flight, and the same blocks.
- **Command blocks:**
  - The bot writes a chain's commands with the `command_block_update` packet, one packet a block and no answer.
  - The server takes the packet only from a creative op within about 14 blocks of the block. In survival, or at 16
    blocks and more, nothing was taken.
  - A chain of chain blocks behind an impulse head runs when a redstone block is set beside the head. Chains of 32,
    128 and 512 ran in 5 to 6 ticks, plus 90 ms of writes.
  - The castle through one chain of 512 ran 10 of its 12 batches, about 3.6 s of chain time (as fast as 128 in
    flight). Then a batch never finished, and with no answer per command nothing said which command stopped it.
  - With `commandblockoutput` on (the default), every chain block sends the ops a chat line.
  - This needs the bot in creative, `commandblocksenabled` on, a chain kept within 14 blocks of the bot, and a
    clean-up.
  - A written chain saved by `/structure save` and loaded elsewhere keeps its commands and runs. A command block
    cannot write another block's command, so each distinct command is still one packet.
  - Java's one-command `/summon` of command block minecarts with NBT has no Bedrock form: `/summon` and `/setblock`
    take no NBT.
- **`/structure load`:** one load set 229 376 cells in 229 ms, where seven `/clone` took 1 288 ms. This only helps a
  part that is already built somewhere (repeats).

**Decision:** an instant build may send its commands in flight, with the setting `buildInstantInFlight`:

1. **The setting.** It counts the commands sent before the first is answered, 1 to 32. The default is 1, today's
   sending: a Realm is not measured, and risky features ship off.
2. **Above 1, the count sets the pace.** The minute window no longer applies, and the commands sent in flight are not
   counted in it, so an `!undo` right after the build does not wait for room. The job's saves for `!undo` and its
   walks' reach questions go one at a time at the same rate, so none of them waits behind the burst.
3. **What the server needs:** nothing new. It is the same op and cheats as one at a time, and the same answers. The
   job keeps its undo saves before each part, the stage order and the walks to the parts. It also keeps B37's wait for
   a player in the way: a command a player stands in is held back with every command that may not pass it, and the
   others go on, in flight up to the count. The window is emptied before the job waits.
4. **The first refusal stops the sending.** The commands already sent (at most the count less one) have run. The end
   line names the refused one, and `!build resume` plans the rest from the world.
5. **Command blocks are not used.** They are about as fast as 128 in flight, but they need the bot in creative near
   its chain, send the ops a chat line a command, and give no answer per command. A failed command shows only in
   the read-back, as the castle's stopped batch did.

**Measured through the job** (the castle as above, at 16 in flight): 5 843 commands over 20 parts in 66.3 s instead
of 31 min. It made one walk, read back exact (27 286 of 27 286 cells by the server), and `!undo` put it back in
30.2 s.

**For the Realm check (RC):**

- Run with `buildInstantInFlight` 8, then 32.
- Watch for `timeout` answers, a `rate_limited`, a disconnect or kick (a packet limit), and answers out of order.
- Read the build back.
- For command blocks, `/gamerule commandblocksenabled` says whether the Realm runs them at all.

## Addendum: the preview counts the reach the server shows (Track RF16)

A Realm's answers to the reach question in one castle run: a corner at a chunk distance of 4.1 (offset 4, 1; 17
squared) was taken, 4.2 (18), 4.5 (20) and 5 were refused. The job walks only when the server refuses a far corner, but
the instant build's preview counted a walk for every box past the minimum of 4 chunks, and said `77 s of it walking` for
a castle whose bot walked 13 s.

1. **The answers are kept.** Each answer of the session (the job's walks, the chat previews' reach check) is kept with
   its chunk distance; the reach is the farthest distance taken nearer than every one refused, never under 4 chunks. A
   corner taken past a refused one (another player's chunks) does not count.
2. **The preview asks too.** Before it counts the walks, the preview asks at most 3 far corners of the parts, one a
   chunk distance, the nearest first, past what the kept answers settle, and stops at the first refusal. Each question
   is one `/testforblock` that changes nothing.
3. **Only the walks.** The job still asks before each box it sends; the kept reach only prices the preview.

## Addendum: the preview walks as the job does (Track RF17)

On a Realm the castle's preview said `77 s of it walking` (about 333 blocks, reach 4.12 chunks) and the job walked
once, 60.8 blocks in 13.2 s: the preview priced each walk round the whole build's ring, while the job walks with only
the parts sent before it standing, across the rest of the site. Decided: a walk in the preview is priced round the
parts sent before it, by the navigator and in the fallback alike, and the preview's log names each walk. Measured: unit
rf17.test.ts, the castle's boxes and order over flat ground at that reach: one walk, 10 to 16 s (the whole build's
ring: more than 10 blocks longer). Details in [../dev/operator.md](../dev/operator.md).

## Addendum: the walk's goal, the job's and the preview's (Track RF18)

On a Realm the same castle previewed `about 290 blocks ... 68 s of it walking` (four walks, the first to the west side)
while the job's walk went east and had every part but one in reach after 27.7 blocks: two places 54 and 55 blocks off,
and the job's navigator and the preview's plan took different ones. Decided: a walk to a part goes to the places beside
it from which the most of the parts sent after it are in the server's reach, among those within 1.25 times the
nearest's straight line and 8 blocks more, in the job and the preview alike; the job walks to the other places only
when no way to those is found. Measured: unit rf18.test.ts, the castle's boxes over ground where the west is the
cheaper plan: one walk of 60.8 blocks (four walks of 202 before), within 2x of both Realm walks (33.1 cut short, 60.8).
Details in [../dev/operator.md](../dev/operator.md).

## Open points

- No Realm run and no real-player run; the timings are a local server's.
- A lost book (no config folder, or the file deleted) starts its names again at 1; whether a save over a name left in
  the world by the lost book replaces it was not measured.
- Entities (an armour stand, a mob, a dropped item) are not part of a change: a fill leaves them where they are, a
  filled block can suffocate a mob, a clone or a load does not copy them, the saves leave them out, and the preview
  neither counts nor warns about them.
- A job waiting for room in the runner says nothing until its end line.
- The game's changes next to a box (grass, falling blocks, flowing liquids) are not put back.
