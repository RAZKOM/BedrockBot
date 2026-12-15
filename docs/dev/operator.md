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
| `bot/src/skills/operator/instant.ts` | Track B33, instant builds: the build's cells as targets, the grid, the command plan, the simulation, the read-back (all pure) |
| `bot/src/chat/commands-build.ts` | `BuildController.instantCells`: a design's, a preset's or a file's cells by the builder's rules; `!build ... instant` and `!build yes|no` go to `operatorOf(task).build` |

## The commands sent

Only these leave the bot, through `send()`, which refuses anything `sendable()` does not match
(`^/(fill|setblock|clone|structure|testforblock) `, one line; `/setblock` for an instant build's single cells,
`/testforblock` only asks). The game's `/clear` is never sent, whatever the words; a unit test holds this.

| Use | Command |
|---|---|
| fill a part | `/fill x1 y1 z1 x2 y2 z2 <block>[ hollow\| outline\| keep\| replace <from>]` |
| an instant build's box, cell | `/fill x1 y1 z1 x2 y2 z2 <block> [<states>][ hollow]`, `/setblock x y z <block> [<states>]` (states as `["key"=value,...]`: strings quoted, numbers bare, bits `true`/`false`) |
| an instant build's copy | `/clone x1 y1 z1 x2 y2 z2 x y z replace normal` |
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
4. the parts, each after a check that no player stands over it (Track B37, `sendAround`: one a player stands in waits
   for them while the rest go on, as for an instant build below); a fill part the world model says is already as
   asked is skipped (the game refuses a fill with nothing to change);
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
the saves it knew stay in the world, and new saves reuse their names. An instant build in parts (Track B36) adds its
parts' saves to its one entry as it goes, each with its stage `g`, and keeps `instant` (what `!build resume` goes on
with) until it is done; `instant.touched` (Track B38) holds the boxes its commands changed so far (`[x1, y1, z1, x2,
y2, z2]`, a box inside one kept left out), written at each part's save, every 100 commands and at a stop.

## Instant builds

Track B33, decision [0157](../decisions/0157-operator-mode.md) addendum "instant builds". `!build design|preset|file
... instant` is an operator plan of kind `build`: the same preview, checks, `yes`, saves, undo book and job as `!fill`;
its steps are a command plan of the build's final grid.

**The cells** (`instantTargets`). The builder's own cells (`BuildController.instantCells`: the design's structure, site
work and digs; a preset's places and digs; a file's places) resolved by the builder's placement rules
(`skills/build/states.ts`): each cell's block with the states its command gives (`commandStates`: the states the
game's palette has for the block, bits as booleans; Track B37 `targetStates`: leaves always `persistent_bit=true`, which
the builder's rules leave out as a state it never chooses: a bare command's leaves decay away from a log, 25 of a
castle's on the Realm, and leaves there already that would decay are set again and never copied), air for a dug cell. A
cell holding a block someone built that is
not the build's block is left and named (`left`; a version change's `mayReplace` lets the design replace its own old
blocks); a container or sign that is the build's block already keeps its contents (`kept`); flowing water and liquids
in dug cells are left; a refused block (the builder's refusals) is named in the `careful:` line. A cell the world model
lacks refuses the build (`notLoadedWords`).

**What the game does** (measured on BDS 1.26.65, `bot/test/e2e/build-instant.test.ts` probe):

| Command | What happened |
|---|---|
| `/setblock` a door's lower half | both halves set; a `/setblock` of the upper half after it: `commands.setblock.failed` |
| `/setblock` a bed (`direction` only) | the cell named is the head, the foot is set behind it; a `/setblock` of the other half after it: `commands.setblock.failed` |
| `/setblock` a block already so | `commands.setblock.noChange`, count 0 |
| `/fill` of blocks already so | `commands.fill.success [0]`, count 0 (the runner's `none`) |
| `/clone` onto what it holds already | `commands.clone.success` with its count |
| `/fill` with states (stairs, logs) | every cell with the states given |
| `/setblock` a torch on a wall not there | set, then dropped within 2 s |
| `/fill` of sand over air | set, then fell to the ground |
| `/fill` of fences in a row | each joined to its neighbours (`connection_*` set by the game) |

So a door is one `/setblock` of its lower half and a bed one of its head (`setWithHolder`, `setAsHead`: the other half
is air until then and is read back after, `also`), a command that changes nothing is no refusal
(`commands.setblock.noChange` and `none`), and the order below keeps torches and sand from dropping.

**The grid** (`gridOf`): every cell of the targets' box: a target (its kind and class) or fixed (a cell the build
leaves, or one the box holds that no target names and that is not air: the ground under the build stays). Classes:
plain (0), blocks that fall (1: sand, gravel, concrete powder, anvils), blocks that hang on another (2: whatever the
builder's placement needs a real support, soil or one face for, plus doors, beds, carpets, plants and the like) and
liquids (3). A build larger than one part has a grid per part ("Parts of a build" below).

**The plan** (`planInstant`, `planInstantAsync` in slices of 8 ms so the bot keeps its ticks). For each class in turn
(each from the state the classes before left): a backward peel. The last command is chosen first: a box of one kind
whose cells are all either that kind's targets not yet settled, or targets that a later command (already chosen) sets
(overpainting), with no fixed cell and at most 32 768 cells; the box grows from a seed cell along an axis order as far
as it stays valid, then its faces that gain nothing are trimmed. Its cells are settled, and so on until every target is
settled. In class 0, targets of a later class count as overpaintable too (a wall of planks may cover the door's cell:
the door is set after). A `/clone` is a box whose every cell equals the target one offset away (`cloneOffsets`: offsets
of the build's rarer kinds' repeats, at least 8 cells alike), whose source is settled before it, and whose source and
destination do not meet, and that sets no container (`keepsContents`: on BDS a `/clone` over a row of chests left
those cells as they were, three of the gothic castle's in Track B36; a `/fill` or `/setblock` sets them). The plan is then pruned (a command whose cells all end overwritten goes), single cells become
`/setblock`, a box whose inside is all a later air box becomes one `hollow` fill. Strategies: the largest box each step,
air first then the rarest kinds, the rarest kinds first, and one box set per kind with no overpainting; then random
restarts of the first three (a near-best pick at random, clones on and off) while `PLAN_BUDGET_MS` (1.5 s) lasts. No
further first pass starts once `PLAN_MAX_MS` (20 s) has gone (the best plan so far is taken). Each plan is
simulated on the grid (`wrongCells`: every target as planned, no fixed cell touched; `opsFit`: every box within
the game's limit) and only a plan that passes is used; the naive plan (one `/setblock` a cell) always passes.
The commands go in class order (all class 0, then 1, 2, 3), each class in its planned order.

**The read-back** (`wrongAfter`): `READ_BACK_MS` (1.5 s) after the last command, every target cell and every `also`
cell is read from the world model (the name, and the states given). The end line is `done ... read back: every cell as
planned`, or `built, but N of M cells are not as planned: <the build> [instant] sets them again, !undo puts it all back
(<the first one>)`; the log names the first 12.

**The rate.** The commands go through the runner's window (`run(cmd, { pace: true, perMinute })`), whose `perMinute` is
the setting `buildInstantRate` (60) for these only: a minute's worth goes one after the other (150 ms apart, each
waiting for its answer), the rest waits for room. The preview's time is `commandSeconds` (0.2 s a command, a minute for
each full window). Past `buildInstantRate` 60 the preview says what the most it takes (240) would make it:
`about 1 h 37 min at 60 a minute (!set buildInstantRate 240: about 24 min)` (`rateWords`, when it saves over 30 s).

**Commands in flight** (Track CB1, decision [0157](../decisions/0157-operator-mode.md) addendum "commands in
flight"). One at a time, a command waits for the bot's next tick to go out and the server's next tick to answer (91 ms
on BDS, 45 to 60 ms on a Realm), and the runner adds its 150 ms gap: the bot waits, the server is idle. With the
setting `buildInstantInFlight` over 1 (1 by default: everything above as it was) a pass's commands go through
`run(cmd, { overlap: true })`: the runner sends the next as soon as this one is out (no gap; its order of sending
kept), and `sendAround` keeps at most that many unanswered, sending the next as each is
answered. The server runs one connection's commands in the order they come (its ordered channel), so the result is
the result of one at a time. The count, not the minute, sets the pace: the job's window is `IN_FLIGHT_PER_MINUTE`
(100 000, never reached), and its saves for `!undo` and the reach questions of its walks go one at a time at that rate
too, so none waits behind the burst for room. The first refusal stops the sending; the commands already out (at most
the count less one) are waited for, they ran; the end line names the refused command as before and `!build resume`
plans the rest from the world. The preview says `about 30 s with 16 in flight` (`inFlightSeconds`: the 91 ms answer
shared by the count, at least 0.6 ms a command, and the saves one at a time). Commands sent in flight are not counted in
the runner's minute window (their count paces them), so an `!undo` or `!run` right after such a build does not wait
for room (the large house's `!undo` right after its 2.4 s build: 51 s before that change, 0.1 s after). The window lives in B37's `sendAround`, as
its `inFlight`. A command a player stands in is put aside by `nextStep` with every command that may not pass it, and
it is sent after all of them, so the server still runs them in the plan's order. The window is emptied before the job
waits for a player, before a walk, and at the end of a pass. Functions: `CommandRunner.run` (`overlap`), and in
`chat/commands-operator.ts` `send`, `sendAround` (its `inFlight`), `pass` (in `buildJob`), `walkNear` (its
`perMinute`) and the plan's `inFlight`.

### Parts of a build

Track B36, decision [0157](../decisions/0157-operator-mode.md) addendum "instant builds in parts". One grid does not
scale: the gothic hill castle (70 x 53 x 78, 289 380 cells) as one grid held the bot 122 ms a planning step and over
380 MB, and its box was over one change's limit (262 144). So a build whose box holds more than `ONE_PART_CELLS`
(65 536) cells or is more than `ONE_PART_SIDE` (64) across goes in parts; anything smaller is one part, planned and
sent exactly as before.

**The cut** (`cutParts`): tiles of whole columns (every height of the build), `partSide(height)` a side: the most whose
columns hold at most `PART_CELLS` (20 000, the size at which the planner looks for every kind's box again after each
step), at least 8 and at most 32 (from beside a tile of 32 the bot reaches its far side), in even runs, row by row with
every other row turned back so each part is next to the one before. Whole columns keep what falls and what hangs under
a ceiling in its own part. The build's steps (`instantActions`: digs, blocks, a bed by its head, a door's upper half
with its lower; no world in them) are split by column (`splitActions`); a part holding a cell set by another part's
command (a bed's foot across the cut) is marked `holds` and saved for `!undo` too. Each part's targets are read from
the world only for its own steps (`targetsOf(..., only)`), so a part not loaded is planned when the bot gets there.
The largest build is `INSTANT_MAX`, 512 x 384 x 512 (the world's whole height): a part's grid, plan and save stay the
same size whatever the box; what grows is the job's time, its walks and the saves the world keeps for `!undo`. A larger
box is refused before anything is read, with the survival build named.

**The order** (`stageOrder`): the parts in the cut's order, each part's plain and falling blocks (pass 0) as it comes;
its hanging blocks (pass 1) and liquids (pass 2) once every part touching it (a side or a corner) has had its pass 0,
so a torch on a wall of the next part or a bed whose head is next door is set after what holds it.

**The plan.** At the preview every loaded part is planned (`planPart`, in slices: each part's strategies' first passes,
no random runs in a build in parts), and the preview says the parts (`in 20 parts of whole columns`), the commands
(with `about N more for K parts I plan when I get there` for the parts not loaded) and the time at the rate. On the
castle fixture the parts took 14.6 to 29.6 s together on the Mac (as loaded) and a 10 ms timer's longest wait was 28 to
47 ms (`operator-instant.test.ts`); on the PC, at the preview, 12.3 s.

**The job** (`buildJob`, one user process): for each stage, the bot within the server's reach of the part and off it
(`walkNear`: its four corners within the command reach of the bot, else the server asked for the far corners, else a
walk to beside it: to a place beside the whole build first so no wall it puts up shuts the bot in, else beside the
part; `goto` with no digging, no breaking, no placing and no hurting fall); a part not planned yet is planned there
(its chunks waited for up to 15 s); the part saved for `!undo` (`partSaves`: y slabs of at most 32 768 cells) into the
build's one undo entry, just before its first command; then its commands, each checked for a player in its box. A
command a player stands over is put aside with every later one that may not go before it (`nextStep`/`mayOvertake`:
the same cells, a `/clone` of them, a later phase) and the rest of the pass go on; when every command left waits, the
job waits (`waitingFor`: the watchdog's clock stands still), says so once a minute at most as an alert, goes on by
itself, and ends after `PLAYER_WAIT_MS` (5 min) with the resume line (Track B37). A player in the box at the start is
a `careful:` line, not a refusal, for a build and the undo of one in parts. The
parts are read back once they and every part round them are finished, and before each walk (the cells there drop out
of the bot's sight after it). Every undo part carries its stage `g`: `!undo` loads them last part first, and the undo
of a build in parts walks to each part as the build did (no box limit, no reach asked first, `undoInParts`).

**Stop and resume.** A stop, a refusal or a walk that fails ends the job with the cause first, cut to fit, then the
commands done, the parts done (a build in parts) and what goes on (`build stopped: <cause>. 2031 of 5816 commands
done (34%), 7 of 20 parts done. !build resume carries on, !undo puts back what changed`; a job's why is cut at 200
characters), said as an alert (`OPERATOR_ALERT`, the
survival builder's level for a stop); the parts, saves and the whole cause go to the log and the panel's build card
(`keepFull`). The job's counts and status line are in commands (`0 of 20 parts done` read as nothing built while the
first parts' plain blocks were still going in); `!build status` and `!build stop` reach it while the builder is idle
(`instantBuildWord`). An owner's stop (`!build stop`, `!stop`) ends with the same line (no cause), not the process
manager's `stopped by the owner (56 of 131 by then)`: `OperatorProcess` keeps the job's own words with the stop's state
(`cancelled`, by the owner) and waits for the work to end, at most `STOP_END_WAIT_MS` (8 s), so the command sent before
the stop is counted once answered (Track RF13: the line was one short). The book keeps the build's words and its undo
entry (`instant`: `args`, `what`, `n`, `at`, `touched`, and `stop`, how far it got) until the build is done or its entry
is dropped; while nothing runs `!build status` names it (`instantStoppedWord`, the same newer-than rule as the resume).
A job whose command waits for room in the runner's minute says it once (`onWait`, `RATE_WAIT_SAY_MS` 2 s). The undo
preview counts a cell in several saves once (`eachCellOnce`, `cellsOnce`), and the build preview's time adds the
read-back's wait (`READ_BACK_S`) and the walks to the parts (Track RF14: `InstantInfo.walkS`, `walkBlocks` over the
parts' boxes in the job's stage order from where the bot stands, a walk for each box out of `boxInReach` to the places
`walkNear` walks to (`nearStands`), at `WALK_BLOCKS_PER_S` 4.3 along the way; said as `, 14 s of it walking`; on the
Realm the walk to the first part was 13.3 s of a build previewed at 28 s). Track RF15: each walk is planned by the
navigator over the known world (`probeLeg`: skills/home/reach.ts `probePath` with the walk's own rules, no digging,
breaking, placing or long fall; the build's ring, its footprint a block out, priced `RING_STEP_TICKS` a step for a walk
that starts off it, as its walls come up while it goes; at most `WALK_PROBE_NODES` and `WALK_PROBE_MS` a walk,
`WALK_PROBES_MS` a preview), the walk ending where its plan ends; a walk it cannot plan (no node at the start, unloaded
ground, the time spent) goes round the ring (`detourBlocks`: the straight line when it passes the ring by or starts on
it, else round its corners) to the nearest place by it, one inside the ring only from inside it or when none is
outside, times `UNPLANNED_DETOUR` 1.5 for the ground's own detours. The castle on hills by water (20 parts, 16 with
commands) said 30 s of walking by the straight lines (126 blocks) and the bot walked 311 blocks in about 79 s (legs of
82.9, 62.8 and 54.9 blocks went 1.46 to 1.66 times their way round the ring); round the ring alone it is 212 blocks,
with the detour 318 blocks, 74 s. Track RF16: a box the server takes commands in from where the walk stands needs no
walk, and the preview now counts that reach, not only the minimum every server has: `walkNear` asks the server at a
box's far corners before it walks, and the preview asks the same way (`reachProbes`: one far corner a chunk distance,
the nearest first, past what earlier answers settle, at most `REACH_PROBES` 3, stopping at the first refusal). Every
answer the session gets is kept (`reachSeen`, from `walkNear` and `reachCheck` too), and `serverReach` takes the farthest
chunk distance taken nearer than every one refused (never under `COMMAND_REACH_CHUNKS`); `walkBlocks` skips a box within
it. A Realm took commands at a chunk distance of 4.1 (17 squared) and refused them at 4.2 (18), 4.5 and 5: the bot sent
castle parts 4.1 chunks off with no walk, which the preview had counted as walks (RC16: `77 s of it walking` and `68 s`,
13 s and 78 s walked; the rest of the gap is which place beside the build a walk ends at). Track RF17: a walk is priced
round the parts sent before it (the ring of their bounds, `WalkLeg`'s `built`), not the whole build's: the job walks
while only those stand, and the ring of the whole build sent the preview's walks round a site the bot walked across.
A walk the navigator cannot plan goes round the same ring (straight when nothing is built yet). The preview's log
names each walk (`(to X Z: N blocks)`, `(not planned)` for one priced round the ring). On a Realm's castle the
preview said `77 s of it walking` (about 333 blocks) where the job sent part 4 from where it stood, walked once to
send part 6 (60.8 blocks in 13.2 s) and had every other part in reach from there; the same build over flat ground
in the unit case now previews that one walk, 10 to 16 s. Track RF18: a walk goes to the job's own goal, the same in
the job and in the preview (`walkGoals`): of the places `nearStands` gives, those within `AHEAD_SLACK` (1.25) times
the nearest's straight line plus `AHEAD_BLOCKS` (8) from which the most of the parts sent after it are within the
server's reach (`walkNear`'s `later`, the job's stages after this one; `walkBlocks` the boxes after it); the job walks
to the rest of the places only when no way to those is found. On a Realm the same castle previewed `about 290 blocks
... 68 s of it walking` in four walks (the first to the west side, 67.9 blocks) while the job's walk went east and,
cut short by a fight after 27.7 blocks, had every part in reach from there but the one it stood on (5.4 blocks more):
the places west and east of the site were 55 and 54 blocks off, and the job's navigator and the preview's plan took
different ones; from the east every later part is in reach, from the west three more walks were needed. With the job's
goal the preview makes the one walk east (the unit case: 60.8 blocks over ground where the west is the cheaper plan,
202 blocks in four walks before). The
preview logs its walking and the reach it took (`operator: build ...: about 55 blocks of walking to the parts, the
server's reach 4.12 chunks`). The status line counts the parts done as the stop line does and
names the part walked to or sent (`10 of 20 parts done, sending part 15`; it said `part 15 of 20`).

**A walk cut short by another process** (Track RF14). `walkNear`'s walk is the job's own goto: a guard fight, the
night or a flight that takes the body pauses the process (`OperatorProcess.halt('pause')` counts it, `Gate.lost`) and
cuts the walk (`interrupted`). A walk that ends out of reach after such a loss waits at `gate.go()` for the job's turn
and walks again from where the bot then stands (the reach asked again first); only a walk the job kept the body through
ends the job with `I could not get near part N`, and a stop while waiting ends it as a stop. On the Realm a zombie's
fight during an undo's walk to part 4 ended it `3 of 22 parts put back, then I could not get near part 4
(interrupted)`, while the same pre-emption in the command phase was a pause (`undo resumed (was guard)`).

`!build resume` (the
owner's) plans the build again from its words when that record is newer than the survival builder's own progress: the
parts done plan to nothing, and while the build's undo entry is the newest the new saves go into it (`extendUndo`), so
one `!undo` takes the whole build back; a run that changed nothing takes its own saves out again (`dropUndoParts`).

**What a stopped run left is the build's, not the ground** (Track B38). The plan overpaints: a box of one block over a
whole tower, its inside emptied by a later command. A stop between the two leaves the box's block in cells no target
names, and a plan of the world as it is then took those as ground: fixed, never covered, left. On the Realm a castle
stopped after 968 of 5 926 commands kept 1 437 such cells after its resume (cobblestone filling round towers' insides
and the corners of the square boxes outside them), read back as done because the read-back checks only targets. Every
command's box goes into the book's `touched` (`Touched`, instant.ts), and a plan of the same words again (`!build
resume`, or the same `!build ... instant` while the record is kept) reads a touched cell as the build's own: with no
target it is a target of air (`gridOf`: no command covers a fixed cell, so it was air before), a block there is never a
player's left as it is (`targetsOf`), and a site block there stays the build's (`BuildController.instantCells`' free
cell filter). The targets of a resume are then those of the plan that was never stopped.

### Measured

The planner on the shipped presets (as redrawn by decision 0170 addendum 5), the design tests' scenes
(bot/test/unit/skills/design-scenes.ts; the stone recording with the presets before the redraw), two DG3 bridges, two
castles and two structure files, from flat ground (`instantTargets`, `gridOf`, `planInstant` on the PC):

| Build | Blocks to set (= naive commands) | One box per kind | Planner | Of them copies | Blocks a command | Seconds at 60 a minute | Plan, s |
|---|---|---|---|---|---|---|---|
| preset animal_pen | 174 | 60 | 47 | 2 | 3.7 | 9 | 1.5 |
| preset bridge_segment, 8 copies | 168 | 41 | 16 | 4 | 10.5 | 3 | 1.5 |
| preset farm_shed | 144 | 40 | 29 | 0 | 5.0 | 6 | 1.5 |
| preset large_house | 782 | 170 | 130 | 14 | 6.0 | 122 | 1.6 |
| preset starter_house | 313 | 69 | 50 | 0 | 6.3 | 10 | 1.5 |
| preset storage_room | 243 | 42 | 28 | 0 | 8.7 | 6 | 1.5 |
| preset underground_house | 206 | 46 | 34 | 0 | 6.1 | 7 | 1.5 |
| preset watch_tower | 286 | 90 | 65 | 7 | 4.4 | 61 | 1.5 |
| design: the flat-ground recording (own cottage, site work, digs) | 260 | 71 | 47 | 0 | 5.5 | 9 | 1.5 |
| design: the stone recording (underground house, 426 dug) | 426 | 59 | 29 | 0 | 14.7 | 6 | 1.5 |
| design: the gap recording (own bridge) | 91 | 21 | 13 | 0 | 7.0 | 3 | 1.5 |
| `!design bridge` across a gap, 24 long | 180 | 44 | 23 | 6 | 7.8 | 5 | 1.5 |
| `!design bridge` over flat ground, 96 long | 219 | 123 | 39 | 7 | 5.6 | 8 | 1.5 |
| a real `!design` castle (25 x 11 x 25, its digs) | 1 695 | 303 | 183 | 13 | 9.3 | 181 | 1.7 |
| the drawn castle (44 x 19 x 44) | 3 617 | 301 | 192 | 26 | 18.8 | 182 | 1.9 |
| file mountain_house | 9 573 | 1 418 | 1 133 | 245 | 8.4 | 1 091 (18 min) | 9.9 |
| file mapart laid flat (2 x 2 maps, 27 kinds; staircased its box is too large) | 65 792 | 12 665 | 8 005 (7 531 with all four passes) | 561 | 8.2 | 7 985 (2 h 13 min; 33 min at 240) | 52 (199 with all four passes) |

The planner beats one box per kind by a quarter on the houses and by two thirds on a long bridge (its copies), and the
naive plan 4 to 18 times; houses come to 4 to 7 blocks a command (the redrawn presets' trim and windows break up their
boxes), a castle 9 to 19. The time is the rate's: under
60 commands a build goes at once (about 0.15 s a command), so a house takes seconds and the mountain house 18
minutes at the default rate. The plan time is the strategies' first passes and 1.5 s of tries after; on a grid of
many small parts of many kinds (a map art) one pass takes most of a minute, so no further pass starts after
`PLAN_MAX_MS` (20 s).

On bds-build (BDS 1.26.65, flat, peaceful, the bot op'd), `bot/test/e2e/build-instant.test.ts`:

| Case | Blocks | Commands (plan alternatives) | Time | Read back | `!undo` |
|---|---|---|---|---|---|
| preset large_house (as redrawn, decision 0170 addendum 5) | 782 (and the door's upper half, which its lower half's command sets) | 125 (largest 125, air-first 143, rarest 130, per-kind 170; naive 782), planned in 1.6 s | 121.0 s at 60 a minute: 60 a minute; the preview said about 2 min (before the redraw: 576 blocks, 70 commands, 61.8 s) | 783 of 783 cells as planned (the door's upper half too) | 2 574 blocks back in 0.1 s, the area as before |
| recorded design (site work, 68 dug) | 260 | 47 (largest 50, air-first 47, rarest 56, per-kind 71) | 38.4 s (the probe's commands shared the minute) | 261 of 261 | 936 blocks back in 0.1 s, as before |
| DG3 bridge, 24 long, 7 copies | 126 | 19 with 3 `/clone` (per-kind 40) | 7.8 s | 126 of 126 | 450 blocks back in 0.1 s, as before |
| a real `!design` castle ("a big beautiful castle", replayed: 25 x 11 x 25, 134 dug), at `buildInstantRate` 240 | 1 695 | 183 with 13 `/clone` (per-kind 303) | 28.3 s (the survival builder's estimate: about 30 min) | 1 696 of 1 696 | 8 250 blocks back in 40.7 s, as before |
| the drawn castle (44 x 19 x 44), at 240 | 3 617 | 192 with 26 `/clone` (per-kind 301) | 29.7 s (the survival estimate: about 60 min) | 3 618 of 3 618 | 36 784 blocks back in 29.3 s, as before |
| Track B36: the gothic hill castle (DG5, 70 x 53 x 78 with its site work), on a hill of stone made for it (2 409 cells dug), from 90 blocks west, at 240 | 27 161 | 5 843 in 20 parts with 648 `/clone`, 16 saves; planned at the preview in 12.3 s | 1 863.7 s (31 min; 188 commands a minute: the answers, not the window, set the pace at 240; the preview said about 24 min, at 60 about 1 h 37 min); one walk to beside the build, every part loaded at the preview | 27 286 of 27 286 (the server); the bot read back 27 288 | 114 346 blocks back in 30.2 s, as before |

An `!undo` right after a build at 240 a minute waits for room at the operator commands' 60: the runner waits until
enough of the build's commands have left the minute (before Track B33 it waited for the oldest one only, 100 times,
and then refused: `too many commands this minute`). At 60 a minute each castle would take about 3 minutes.

The rate case: 120 `/setblock` of new blocks through the runner at `perMinute` 60, 120 and 240 after an empty minute
each: at 60, 69.2 s (60 at once, then a wait); at 120 and 240, about 18 s (390 a minute: the 150 ms gap and the
answer), every answer within 113 ms, all set, the connection spawned throughout.

Commands in flight (Track CB1, bds-build). The castle's 5 821 commands (planned offline as the fixture test plans them,
in the job's stage order) were replayed into flat areas by one bot:

| Sending | Castle | Commands a minute | Answer (p50 / max) |
|---|---|---|---|
| the runner at `buildInstantRate` 240 (first 400, extrapolated) | about 20.5 min | 284 | 77 / 109 ms |
| one at a time without the gap | 461 s | 758 | 91 / 121 ms |
| 2 / 4 / 8 in flight | 231 / 115 / 58 s | 1 510 / 3 052 / 6 056 | 91 / 109 ms |
| 16 / 32 in flight | 29.0 / 14.4 s | 12 025 / 24 321 | 91 / 109 ms |
| 64 / 128 in flight | 7.4 / 3.6 s | 47 471 / 97 059 | 92 / 138 ms |

At every count there were no refusals, no timeouts, no answer out of order, and no chat line; the connection stayed
spawned. The castle at 32 and at one at a time, read back from the bot's world model, matched in all 351 944 cells but
96 that the game changes by itself: 74 grass and dirt under blocks, and 22 spruce leaves (set without `persistent_bit` then,
so they decayed; Track B37 sets them persistent since). A random sequence of 1 500 overwriting `/fill`, `/setblock` and `/clone` in
inert blocks gave the same answers, ids and counts, command by command, at 1, 4, 32 and 128 in flight, and the same
2 048 cells (`/testforblocks`).

Through the job (`build-instant.test.ts` with `BUILD_INSTANT_IN_FLIGHT=16`):

- **The large house:** 782 blocks in 125 commands in 2.4 s (the preview: about 1 s), read back exact, undone.
- **The gothic hill castle:** 27 161 blocks in 5 843 commands over 20 parts in 66.3 s, against 31 min at 240 a
  minute. The preview said about 35 s; the rest is the one walk, the 16 saves (2.4 s) and the read-back waits.
- **The castle's checks:** the server read back 27 286 of 27 286 cells, the bot 27 288 with none wrong. `!undo` put
  back 114 346 blocks in 30.2 s, the area as before.

## The scan

`!scan` (Track SC1, decision [0173](../decisions/0173-scan-as-a-spectator.md); the user's side in
[../operator.md](../operator.md) "Scanning an area") takes the bot over an area until the world cache holds every
chunk of it. Code: `skills/scan/plan.ts` (pure: the words, the area's chunks, the stops, the order, the choice of a
way, the allowed commands), `skills/scan/scanner.ts` (the run and `ModeKeeper`, the game mode and the way back),
`skills/scan/state.ts` (the save on disk), `chat/commands-scan.ts` (the command, the job, the join hook).

**Seen.** A chunk is seen when `WorldCache.known(cx, cz)` holds it (live, decoded or in the region map). A disc counts
the chunks whose centre is within the radius; a box every chunk it touches. Only the unseen chunks are planned, so a
second scan of the same area visits the gaps only, and a scan with none says `nothing to do` without moving.

**Fresh** (`!scan ... fresh`, Track RF25; the panel's "Scan fresh" box action). A chunk counts only once it has been
loaded since the scan began (`ChunkStore.onColumnLoaded`, after the cache summarized it, so its tile is new), or is
loaded at its start (`World.isLoaded`: those are current). Every other chunk of the area is planned with the same
cover and lattice as an area never seen, whatever the cache holds, so the map draws the whole area bright instead of a
patchwork of age-faded memory. The start line says `fresh: 12547 of 12864 chunks to refresh`, the end line `chunks
refreshed (N new)`, new being the chunks the cache did not hold before. The caps are the same (by the chunks to
refresh).

**The stops.** One stop sees the chunks within its cover: the server's publisher radius
(`network_chunk_publisher_update`, `ChunkStore.publisherRadius`) less one, 8 before it is known, at most 12. A
teleport plan lays a square lattice of side `floor(cover * sqrt 2)` chunks (the square inside the cover's circle, so
every chunk of a cell is within the cover of its stop); a walk or a flight sees the chunks along the way too, so its
lanes are `2 * cover - 1` apart. Each stop is moved to the middle of the unseen chunks of its cell (a teleport stop only
while it still covers the whole cell), stops whose chunks the others cover are dropped (fewest first), and the order is
the shortest of four boustrophedons (rows or columns, from either end), a spiral and a nearest-first walk with 2-opt,
from where the bot stands. A run plans again after each round from the chunks still unseen (at most 4 rounds; a round
that showed nothing new ends it); a stop whose chunks all came on the way is skipped.

**The way.** Asked for (`tp`, `fly`, `walk`), or chosen: a teleport when `OpDetector.ensure()` says op'd, else a flight
when the kit covers it, else a walk. The kit covers it when it has an elytra and rockets, the elytra's uses left above
the wear limit pay for every leg (`tripUses` with hold), and the rockets for about one plus one every 200 blocks a leg.
Caps by chunks to see: 65 536 for a teleport, 16 384 for a flight, 4096 for a walk; over a cap the way is refused with
why, and with none left the scan is. The estimate: 2.5 s a teleport stop and 4 s more (BDS 1.1 to 1.5 s a stop, the
Realm 2.6 to 2.7: the Realm's figure a little short of it, so neither ends long after it said; 2 s before Track RF25 was
1.3 times short on the Realm), or the pace the last teleport scan on this connection measured over 3 stops or more; a
walk at 4.3 blocks a second over 1.5 times the straight way, 2 s a stop; a flight 25 s a leg and 23 blocks a second.

**The pace.** Every stop reached or failed is timed. `!scan status` says the time left at the pace measured so far
(the start estimate's before the first stop ends): the stops left in the round at that pace, and half the fixed part
for the way back. The end line counts the stops reached, the one under way at a stop too (`3 stops` after 4 teleports
before Track RF25), and the log gives the pace (`scan: 2.71 s a stop measured over 42 stops`).

**Teleport.** `ModeKeeper.enter` writes the save (`<config dir>/scan/<server>.json`: where the bot stood, its game mode)
and sends `/gamemode spectator @s`; each stop is `/tp @s x 200 z` and a wait until its chunks are in the cache (10 s
at most: `the server sent nothing there`). The way back (`restore`, one at a time) waits for the bot to be in the game
and alive, sends `/tp @s` to the start, waits for the position and the start's chunk, 10 ticks more, then
`/gamemode <old mode> @s`, and removes the save once the bot is out of spectator. It runs at the end, on a stop, when
another job pauses the scan (the resume enters spectator again), after a death (the job is removed at the death; the
way back waits for the respawn), and at every join while a save is on disk and no scan runs (a lost connection or a
restart). A refused way back keeps the save and alerts the owner. `scanSendable` lets through only `/tp @s x y z`,
`/gamemode <mode> @s` and `/effect @s slow_falling ...`.

While a spectator the input loop holds the body (`InputLoop` option `hover`: no keys, no gravity) and the automatic
processes rest as in creative (`ProcessManager` option `creative`).

**Fly and walk.** A flight stop is a `!fly x y z` trip through the chat (its own rules, lines and landing), to the
cached ground of the stop or, unknown, at the bot's height; the scan waits until the trip's job is gone. At the end
it flies back to the start. A walk stop is a goto to near the cached ground (an xz goal when unknown); water and lava
stops are gaps (`over water`), a walk that fails is a gap unless the way showed the chunks (`unreachable on foot`).
After 5 failed stops in a row the scan ends `failed`.

**Measured** on bds-explore (BDS 1.26.65.1, publisher radius 10, `bot/test/e2e/scan.test.ts` with `SCAN_CASE=probe`):
`/gamemode spectator @s` answered in 83 ms; a `/tp` 600 blocks out in 153 ms; at 1 s no chunk had come, at 2 s 125
of the 317 in the radius, at 3 s all of them (381 loaded). Without `hover` the bot's walking model fell 1.15 blocks
below the server's position and was corrected every 6 ticks (32 corrections in 12 s); held inside the ground at y 20
no damage; back at the start and survival: health 20, on the ground. `/effect @s slow_falling 0` removes the effect;
`/effect @s clear slow_falling` is refused.

On a Realm (game 1.26.70, publisher radius 10, Realm check 26): `/gamemode` and `/tp` answered in 21 to 223 ms; a
stop's chunks took 2.3 s at the median, 2.8 s on average, 0.6 to 7.8 s (the slow ones on far ground never seen, the
first stop of each scan 3.5 to 6.8 s); the disc of 1024 round home, 4085 of 12864 chunks unseen, 44 stops planned and
42 reached (2 skipped: their chunks came with the others), 1 min 58 s against an estimate of 1 min 32 s.

Through the job (the same file, `SCAN_CASE=tp,gaps,walk`, a fresh area each run): `!scan 256 <x z> tp` 1200 blocks
from the bot, 812 chunks none seen before, 9 stops, all seen in 13.6 s (the estimate said 22 s), back at the start to
the block, survival, health 20 all along, the save gone; `!scan 384` round the same point then planned only the ring
left: 427 of 1806 chunks, 11 stops, all 309 to 374 blocks from the middle, 20.6 s; a walk scan of a 129 x 81 box 176
blocks off: 1 stop, done in 36 s with the walk ended once the chunks had come, 147 blocks from the start (before that
rule, the walk went on to the stop at the cell's far edge: 5 min 50 s). A rescan started 0.3 s after a scan's way
back found the bot not yet on the ground: a teleport scan now waits up to 3 s for it to stand.

## Tests

- `bot/test/unit/skills/scan.test.ts` (Track SC1): the planner (every chunk within its stop's cover, the order, gaps
  only, the lanes of a walk), the words, the choice and its refusals, the kit's cover, `scanSendable`, the save on
  disk; on a fake server a teleport scan back at the start in its mode, a creative bot, a stop, a pause and resume, a
  death through the process manager, a lost connection and a restart, the way back waiting for the bot and a refused
  one, a refused spectator; a walk with unreachable stops. Track RF25: `fresh` in the words, a fresh scan of an area
  the cache holds whole (every stop again, `refreshed`, back at the start), the chunks loaded at its start and the new
  ones, the time left at the measured pace, a measured pace in the start estimate, the stop under way counted at a
  stop, the idle line without the doubled `scan:`.
- `bot/test/e2e/scan.test.ts`: a teleport scan of a fresh area, a gap-only rescan, a walk scan (above).
- `bot/test/unit/skills/operator.test.ts`: the words, the parts (a partition of the box, each fits a command and a
  structure, air top first), the commands and `sendable`, the server's words, the preview's counts, warnings and
  refusals, a clone's count, the undo lines, the book on disk.
- `bot/test/unit/chat/operator-commands.test.ts`: on a fake world and a fake server: preview, yes, undo; a box in
  parts; the refusals (a player, the bot, not loaded, not op'd, the server's own, past the reach: asked first, refused
  before any save, done from the middle); partly done; clone and structure;
  the end line before the deletes; the queue's rule; the panel's preview; one job at a time.
- `bot/test/unit/skills/operator-instant.test.ts` (Track B33): the command texts and states, the classes, the plan
  (exact by simulation on random builds for every strategy, a hollow box, a wall with a window, boxes within the
  limit), the order rules (a torch after its wall, sand after its support, water last, a door's lower half alone, a
  bed by its head, a lantern under a roof), the build's cells (left, kept, held, the design's own old blocks, not
  loaded, the read-back) and the presets' commands against the naive and one-box-per-kind plans.
- `bot/test/unit/chat/operator-commands.test.ts` "Track B33": the words, the roles and the queue's rule; the preview
  with nothing sent, `yes`, the save, the end line read back as planned, `!undo`; a cell the server did not set named
  in the end line; refusals before anything is sent.
- `operator-instant.test.ts` "Track B36": the cut (whole columns, every column once, each part next to the one
  before, the saves within the limits), the stages (a part's hanging blocks and liquids after every part round it), a
  part's targets the whole build's and a bed's foot across the cut holding its part, the stands beside a part, and the
  gothic hill castle fixture planned offline in parts (its parts, commands, time and the longest wait of a timer).
- `operator-commands.test.ts` "Track B36": a wall 181 long in 6 parts: the preview's parts and time, one save per part
  before its commands, one undo entry undone last part first; a refusal half way, the line with the parts done,
  `!build resume` into the same entry, `!undo` of all of it; the bot walking to parts out of the server's reach (and
  back for the undo); a box over `INSTANT_MAX` refused.
- `operator.test.ts` and `operator-commands.test.ts` "Track B37": `nextStep`'s order with a player in some steps; a
  player on one row of a build: the other row first, one waiting line (an alert, `you` to the asker), `going on`, done;
  a long wait's stop line and `!build resume`; the undo of a build in parts putting the other parts back first.
- `operator-commands.test.ts` "Track B38": a tower of planks with glass windows on a slope stopped by the server's
  first air or glass command (its inside and a window still planks): `!build resume`, and the same words asked again,
  end cell for cell as the build never stopped, and `!undo` gives back the slope as it was.
- `operator-commands.test.ts` "Track CB1": the wall at `buildInstantInFlight` 4 on a server that answers late: the
  preview's time with 4 in flight, at most 4 unanswered, every build command overlapped, the saves alone, the same
  wall and undo; a refusal with 4 in flight stops the sending (at most 3 more out), then `!build resume` finishes.
  `test-command.test.ts` "Track CB1": overlapped commands go in order before any answer, with no gap, each with its
  own answer, a failed one never holds the next, a plain one after them keeps the gap.
- `bot/test/e2e/build-instant.test.ts` (`BUILD_INSTANT=1`, bds-build): the probe above, the rate, the large house, the
  recorded design with site work, a DG3 bridge with copies, each read back and undone; the builder in creative; the
  gothic hill castle in parts from beside it (`gothic`).
- `roles.test.ts`, `panel-shell.test.ts`, `panel-server.test.ts`, `ux.test.ts`: the owner's rows, the page's preview,
  the route's roles, the help tiers.
- `bot/test/e2e/operator.test.ts` on a core-style server (`BDS_E2E=1`, the core harness's `CORE_BDS_*`): fill (into
  the ground too), empty, a chest emptied and put back with its items, clone, structure save, load rotated and delete,
  boxes of 35 200 and 96 000 blocks in parts, the refusals, the queue. Each run takes one of 64 cells of a 256-block
  grid around x, z = -28 672 (`O1_CELL` picks one), undoes everything, compares the cell with the flat ground at the
  end and puts back grass that turned to dirt under a box. `O1_CASE` runs a subset, `O1_OUT` appends the measured
  lines to a file.
