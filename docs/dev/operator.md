# Operator mode: how it works

`!fill`, `!empty`, `!clone`, `!structure` and `!undo`: the owner's box changes done with the game's own commands. What
the player types and sees is in the user guide, [../operator.md](../operator.md). The decision, with its measurements:
[0157](../decisions/0157-operator-mode.md). It builds on [0150](../decisions/0150-how-a-job-ended.md) (a job's
result), [0155](../decisions/0155-roles-and-panel-sign-in.md) (roles) and the test bench's command runner
(`bot/src/skills/test/command.ts`, `ops.ts`).

| File | What it holds |
|---|---|
| `bot/src/skills/operator/operator.ts` | everything pure but the book's file: the words, the plans and their parts, the count from the world model, the checks, the lines, the commands, the undo book |
| `bot/src/chat/commands-operator.ts` | the five commands, the waiting previews, the job (`OperatorProcess`), running a plan, the panel's preview (`operatorOf(task).preview`) |
| `bot/src/skills/mine/quarry.ts` | `parseBoxWords`: the box words `!quarry` and these commands share |
| `bot/src/chat/roles.ts` | the five rows of `COMMAND_ROLES` (owner) and `WORLD_COMMANDS` for the refusal |
| `bot/src/tasks/queue.ts` | `operatorRefusal`: the queue takes them only with a trailing `yes` |
| `bot/src/health/panel/routes.ts`, `client/preview.ts` | `GET /api/preview?cmd=` and the page's use of it (`asksBot`) |

## The commands sent

Only these leave the bot, through `send()`, which refuses anything `sendable()` does not match (`^/(fill|clone|structure) `,
one line). The game's `/clear` is never sent, whatever the words; a unit test holds this.

| Use | Command |
|---|---|
| fill a part | `/fill x1 y1 z1 x2 y2 z2 <block>[ hollow\| outline\| keep\| replace <from>]` |
| copy a part | `/clone x1 y1 z1 x2 y2 z2 x y z <masked\|replace> <normal\|move>` |
| save for undo, `!structure save` | `/structure save <name> x1 y1 z1 x2 y2 z2 false disk true` (no entities, to the world's file, with blocks) |
| put back, `!structure load` | `/structure load <name> x y z <0\|90\|180\|270>_degrees <none\|x\|z\|xz> false true` (no entities, with blocks) |
| forget | `/structure delete <name>` |

They go through the test bench's `CommandRunner` with `pace: true`: one at a time, 150 ms apart, at most 60 a minute
(waiting for room at the limit), each answered within 5 s or failed as `timeout`. Before a job sends anything,
`OpDetector.ensure()` says whether the bot is op'd (the server's permission packets, else a `/testfor @s` probe); not
op'd ends the job failed with nothing sent.

## Parts

The game takes at most 32 768 blocks a `/fill` or `/clone`, and one structure is at most 64 x 384 x 64. `splitBox`
cuts a box into the quarry's tiles (`layerParts`: at most 64 a side, runs of even length) and each tile into slabs of
`floor(32768 / tile area)` layers (at most 384), so every part fits one command and one structure. Air goes top first
(nothing falls into a part already done), any other block bottom first. `hollow` and `outline` over several parts
become fills of the six faces (for `hollow`, after the inside as air), because the game's `hollow` on each part would
leave walls between them. A clone's parts carry their offset into the copy. One go is at most `OPERATOR_MAX_BLOCKS`
(262 144, the builder's size limit).

## The preview

`tallyPlan` walks every cell of the plan against `world.blockAt`: what each cell is now and what it becomes, counted
by kind (`into`), with `same` (already as asked) and `kept` (`keep`, `replace`, `masked` leave it). A clone reads its
source from the world model too, so its count is `the copy's <kind>`. A structure load counts the box it covers. A
cell the world model has not got means the box is not loaded (`unloadedIn` samples one cell per chunk column first,
so a far box is refused before any count).

`checkPlan` refuses, in this order: a box below or above the world, over `OPERATOR_MAX_BLOCKS`, not loaded, a player
(by the entity list) or the bot in or on a changed box (`playerOver`, the quarry's test: the body in the box, or the
feet up to 2 blocks over its top),
a clone onto its own box, a box over a running build's site; after the count, a fill with nothing to change. It warns
(`careful:`) about what holds items (`holdsItems`: chests, barrels, furnaces, hoppers and the like), about blocks
someone built (`isBuiltBlock`, the same test the quarry and the builder use; not for an undo, which replaces what the
change put there) and about a site the builder keeps but is not running. The builder's files are read only:
`buildControllerOf(task)` (running unless its status reads `build: idle`; its box from the running plan's spec) and
the progress file (`loadProgress(buildProgressFile(values))`).

## Confirmation

A preview waits per sender and command for `PREVIEW_TTL_MS` (5 minutes); `!<command> yes` runs it after a quick
recheck (players, sites, loaded; the count is not redone), `!<command> no` drops it. A trailing `yes` runs at once:
that is how the panel's Run now and a queued job run, after the panel showed the same preview. `GET /api/preview?cmd=`
(owner only, 403 otherwise) answers `{ok, lines}`: the preview's lines and a line saying what is saved first and how
many parts, with `ok` false when it is refused; the page keeps Run now off until `ok`. `asksBot` on the page decides
which typed commands ask the bot for a preview (fill, empty, clone, undo and a structure load, without a trailing yes,
no or list).

## Running

One operator job at a time (`busyLine`); it is the user process (`OperatorProcess`), so `!stop`, `!pause` and a new
command reach it through its gate between commands. `execute()`:

1. the op check;
1. the reach: the corners of every box beyond `COMMAND_REACH_CHUNKS` (4) of the bot's chunk (`farCorners`, one a chunk,
   the farthest first) are asked with one `/testforblock <corner> air` each; `outOfWorld` refuses the job before any
   save with what to do (`outOfReachWords`), a passed or failed block test means the server takes commands there, any
   other answer is no answer (the job goes on, and a save the server refuses says why). A box within 4 chunks asks
   nothing ("The command reach" below);
2. the saves: `book.takeNumber()`, one `/structure save` per part (`bbundo_<n>`, or `bbundo_<n>_<k>` in parts); a
   refused save deletes the ones made and ends failed with nothing changed;
3. the entry goes in the book (the ones pushed out beyond `UNDO_KEEP` lose their structures);
4. the parts, each after a check that no player stepped into it; a fill part the world model says is already as asked
   is skipped (the game refuses a fill with nothing to change);
5. the end line and the result (decision 0150): `done` (`got`/`wanted` in parts), `partial` (some parts went through:
   `!undo` puts back what changed), `failed` with the server's words (`serverWords`: its message in plain words with
   the message id), or stopped. When nothing changed, the entry and its saves are dropped.

An undo loads its parts, then drops its entry; the confirmation checks the entry is still the newest. Structures
nobody needs any more (an undone entry's, one pushed out of the book, the saves of a change that changed nothing) are
deleted after the end line: at the runner's limit the deletes wait for room, and the end line should not.

## The command reach

Decision [0157](../decisions/0157-operator-mode.md) "Addendum: the command reach". A command changes or saves blocks
only where the server ticks the world: the chunks within its simulation distance of a player, a disc of chunks round
the player's chunk (`inCommandReach`: dx² + dz² <= r², in chunks). Elsewhere `/fill`, `/clone` and `/structure` answer
`commands.generic.outOfWorld` (`/testforblock`: `commands.testforblock.outOfWorld`, measured on BDS), whether the bot's world model has the chunk or not (the bot gets
chunks out to its view distance, which is farther). Every server ticks at least 4 chunks round a player (the game's
lowest simulation distance; a Realm's default and BDS's `tick-distance` default), so a box within 4 chunks of the bot
asks nothing; a corner farther out is asked first, because a server set farther runs commands there too. The chat's
preview (`offer` without `yes`) of a box with a corner past 4 chunks runs the same `reachCheck` before it shows the
box and keeps it for `yes`: a box out of reach is refused there and nothing waits for a `yes`; the run asks again. A
box within 4 chunks is shown at once, in the same call (the panel's and Discord's replies are the lines said during
it). A preview whose question gets no answer is shown as before (the run decides). A box's
farthest chunk is one of its corners' (the chunk distance only grows outwards), so the corners answer for the box.
The refusal names the corner and how far it is, then what to do: the box's middle (`!goto`) when the whole box is
within 4 chunks of it, splitting the box when the bot is at the middle already, both otherwise. A refusal from the
server later on (a player who kept a chunk running walked off) says the same in `serverWords`. The world model's
own gap (`notLoadedWords`) says `!goto near it` only when the cell is beyond 4 chunks of the bot; nearer, the chunk is
still to come.

## The undo book

`OperatorBook`, one per server: `BEDROCKBOT_OPERATOR_DIR/<server>.json`, else `<config dir>/operator/<server>.json`,
else only in memory (a bot started without a config folder). JSON `{v: 1, next, undo: [...], structures: [...]}`,
written atomically (a temporary file, then a rename). `undo` holds the newest `UNDO_KEEP` (10) entries, each with its
label, time and parts (name and box); `structures` the names `!structure save` made, with their sizes. The `bbundo_`
prefix is reserved: `!structure save` refuses it. A lost book (memory only, or the file deleted) starts again at 1:
the saves it knew stay in the world, and new saves reuse their names.

## Tests

- `bot/test/unit/skills/operator.test.ts`: the words, the parts (a partition of the box, each fits a command and a
  structure, air top first), the commands and `sendable`, the server's words, the preview's counts, warnings and
  refusals, a clone's count, the undo lines, the book on disk.
- `bot/test/unit/chat/operator-commands.test.ts`: on a fake world and a fake server: preview, yes, undo; a box in
  parts; the refusals (a player, the bot, not loaded, not op'd, the server's own, past the reach: asked first, refused
  before any save, done from the middle); partly done; clone and structure;
  the end line before the deletes; the queue's rule; the panel's preview; one job at a time.
- `roles.test.ts`, `panel-shell.test.ts`, `panel-server.test.ts`, `ux.test.ts`: the owner's rows, the page's preview,
  the route's roles, the help tiers.
- `bot/test/e2e/operator.test.ts` on a core-style server (`BDS_E2E=1`, the core harness's `CORE_BDS_*`): fill (into
  the ground too), empty, a chest emptied and put back with its items, clone, structure save, load rotated and delete,
  boxes of 35 200 and 96 000 blocks in parts, the refusals, the queue. Each run takes one of 64 cells of a 256-block
  grid around x, z = -28 672 (`O1_CELL` picks one), undoes everything, compares the cell with the flat ground at the
  end and puts back grass that turned to dirt under a box. `O1_CASE` runs a subset, `O1_OUT` appends the measured
  lines to a file.
