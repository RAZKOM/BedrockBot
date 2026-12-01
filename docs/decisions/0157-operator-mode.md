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

## Open points

- No Realm run and no real-player run; the timings are a local server's.
- A lost book (no config folder, or the file deleted) starts its names again at 1; whether a save over a name left in
  the world by the lost book replaces it was not measured.
- Entities (an armour stand, a mob, a dropped item) are not part of a change: a fill leaves them where they are, a
  filled block can suffocate a mob, a clone or a load does not copy them, the saves leave them out, and the preview
  neither counts nor warns about them.
- A job waiting for room in the runner says nothing until its end line.
- The game's changes next to a box (grass, falling blocks, flowing liquids) are not put back.
