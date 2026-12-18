# Operator mode: `!fill`, `!empty`, `!clone`, `!structure`, `!undo`

On a world where the bot is an operator, the owner can change a whole box at once with the game's own commands: fill
it with a block, empty it, copy it elsewhere, or keep it under a name and put it down again. Each command shows first
what it would change, runs only when you say `yes`, and saves what was there so `!undo` can put it back.

How this differs from the builder: operator mode is instant, needs the bot op'd and cheats on, and costs nothing;
`!build` is the bot's survival work, placing and digging block by block with its own blocks and its own time
([build.md](build.md) "Commands").

## What to type

These are the owner's commands; a member is refused ([commands.md](commands.md) "Who may do what").

| Command | What it does |
|---|---|
| `!fill <box> <block>` | Every block in the box becomes `<block>`. Add `hollow` (the faces, the inside air), `outline` (the faces, the inside left as it is), `keep` (only air is filled) or `replace <block>` (only that block is replaced). |
| `!empty <box>` | Every block in the box becomes air (the same as `!fill <box> air`). It is not the game's `/clear`: no player's inventory is touched. |
| `!clone <box> to <x y z>` | A copy of the box with its lowest north-west corner at `x y z` (or a waypoint). Add `masked` (air in the box is not copied) and `move` (the box is emptied after the copy). |
| `!structure save <name> <box>` | Keeps the box under a name, up to 64 x 384 x 64. |
| `!structure load <name> <x y z>` | Puts it down from that corner. Add `rotate 90`, `180` or `270` and `mirror x`, `z` or `xz`. |
| `!structure list` / `!structure delete <name>` | The names kept, with their sizes; forget one. |
| `!undo` / `!undo yes` / `!undo list` | Shows what the last change replaced, puts it back, lists the changes kept (the last 10 saves and the last 10 instant `!light` torch lists). |

A box is written like a quarry's:

```
!fill 0 60 0 9 63 9 stone           two corners, in any order, both inside the box
!empty here 4 4 2                   4 wide, 4 forward from the block in front of the bot, 2 down from under its feet
!empty here 4 4 2 north             the same, facing north whatever way the bot looks
!fill hut_a hut_b glass hollow      the box between two waypoints
```

## Preview, then yes

The bot answers with what would change, counted from what it has seen of the world, and nothing changes yet:

```
!fill 0 60 0 4 62 4 cobblestone
fill: 5 x 3 x 5 (75 blocks) at 0 60 0 to 4 62 4: 75 air -> cobblestone
fill: !fill yes runs it (one command, after saving what is there for !undo); !fill no drops it
!fill yes
fill: running fill 5 x 3 x 5 at 0 60 0 to 4 62 4 with cobblestone
fill: done: 75 blocks in 0.4 s (1 command; saving for !undo took 0.2 s); !undo puts it back
```

The preview waits 5 minutes for `yes`. A `yes` at the end of the command (`!fill 0 60 0 4 62 4 cobblestone yes`)
shows the preview and runs it at once. Before it runs, the bot checks again that nobody has stepped into the box.

The preview warns you, in a `careful:` line, when the box holds chests, furnaces or anything else that holds items
(what they hold goes too), when it replaces blocks someone built (planks, glass, bricks and the like) and when it
covers a site the builder keeps. A clone counts what it would put where: `44 air -> the copy's 44 glass; 4 the same
already`.

## Large boxes

The game takes at most 32 768 blocks in one command, so a larger box goes in parts, and the preview says how many:
`4 parts of at most 32768 blocks, 8 commands with the saves for !undo`. One go takes at most 262 144 blocks; for more,
use several boxes. Air goes in from the top down, so nothing falls into a part that is already done.

The bot sends at most 60 game commands a minute. Many changes in a row wait for room, and the times in the end line
include the wait (`fill: done: 75 blocks in 18.2 s (1 command; saving for !undo took 17.2 s)`). A change that has to
wait more than 2 s for room says so once (`undo: waiting 37 s for the command rate`): an `!undo` right after an instant
build sent at its own, faster rate waits for that build's commands to leave the minute.

## Undo

Before every change the bot saves what is in the box as a game structure. `!undo` shows the last change, and
`!undo yes` puts the box back as it was, chests' contents included. Undo the changes one by one, newest first. The
last 10 changes with saves are kept; older saves are deleted from the world. An instant `!light` saves nothing: its
entry is the list of torches it set, and `!undo yes` takes those away ([light.md](light.md) "Instant"). The last 10
such torch lists are kept apart, so a torch job never pushes a build's or a fill's save out (and a save never pushes
out a torch list). When a job does push an older entry out, its end line says so
(`; !undo no longer keeps fill 12 x 4 x 9 at ... (it keeps the last 10 saves)`). The list is kept across restarts in
the bot's config folder.

`!undo` puts back the box and nothing outside it. Something the game changed next to the box while it was changed
stays changed: grass under a filled block can turn to dirt, sand or gravel above an emptied box falls in, and water
or lava flows in.

## The queue and the panel

`!queue add` takes these commands only with `yes` at the end, so the job runs without asking: see the preview first,
then queue it (`!queue add !fill 0 60 0 4 62 4 stone yes`). Each one is a job with a result: done, partly done (some
parts went through, `!undo` puts back what changed), failed or stopped. The panel shows the same preview as the chat
before Run now, and Run now sends the command with `yes`.

## Instant builds

A design, a preset or a structure file can be built at once too: add `instant` to the builder's command.

| Command | What it does |
|---|---|
| `!build design <name> instant` | The design `!design` made, where it was made: its dug cells air, its site work and its structure. |
| `!build design <name> at <x y z\|waypoint\|here> [rotation] instant` | The same design at another place: a copy there with its ground work fitted to the ground there, made with no call ([build.md](build.md) "A design built somewhere else"). |
| `!build preset <name> [x y z] [rotation] instant` | A preset, placed as `!build preset` places it. |
| `!build file <name> [x y z] [rotation] instant` | A structure file from the `builds` folder. |
| `!build file <name> map [x z \| x y z] instant` | A map art on its map square, flat at one level a block over the ground's most common height (or the y given), with what stands over it cleared and a noob line added when the file has none ([build.md](build.md) "Instant builds"). |
| `!build yes` / `!build no` | Runs the preview that waits, or drops it. |

```
!build preset large_house 120 64 -40 instant
build: preset large_house at 120 64 -40 instantly: 782 blocks to set in 125 commands, in 13 x 18 x 11 (2574 blocks) at 120 64 -40 to 132 81 -30; it replaces 782 air
build: !build yes runs it (125 commands after 1 save for !undo, about 2 min); !build no drops it
!build yes
build: preset large_house at 120 64 -40: done: 782 blocks in 125 commands, 121.0 s; saving for !undo took 0.2 s; read back: every cell as planned; !undo puts it back
```

The bot works out the fewest commands it can: a box of planks over the whole house, the inside emptied after it, the
windows and the door after that, and a copy of a part it built already where the build repeats (a bridge's spans).
Torches, doors, ladders and the like go in after the blocks they hang on, sand and gravel after what holds them up,
water and lava last, so nothing drops. It counts on what the world holds now: a cell that is already as planned
costs nothing.

The same rules as the other commands: the preview first, nobody in the box, not over a running build, only what the
bot can see, the whole box saved first so `!undo` puts it back. A block someone built that stands in a cell of the
build is left as it is and named in the preview (the design's own blocks from a version built before are replaced).
A chest or a sign that is the build's block already keeps what is in it.

After the commands the bot reads every cell back. A cell that is not as planned is set once more by itself (one
`/setblock` each, up to 512 cells; the two halves of a door or a bed are left to the command again), and the end line
says how many were (`(16 cells set a second time)`). When some are still not as planned the end line says how many
and where the first is, and what fixes them: the same command again (`instant` for commands, without it the bot
places them by hand).

How fast: the bot sends `buildInstantRate` commands a minute at most (60 by default, up to 240): a build of fewer
commands goes in one burst, about 0.15 s a command. A castle `!design` drew (1 695 blocks) took 183 commands: half a
minute at 240 a minute, about 3 minutes at 60. A test server took 240 a minute with every answer under a tenth of
a second; a Realm has not been measured, so the default stays 60. The preview says what 240 would make it:
`about 1 h 37 min at 60 a minute (!set buildInstantRate 240: about 24 min)`.
Much faster: `!set buildInstantInFlight 8` (1 by default) sends up to 8 commands before the first answer comes, and
then that count sets the pace instead of the minute: on a test server the castle above took under a minute with 8 and
14 s with 32, block for block the same as one at a time. A Realm has not been tried yet, so it stays at 1.

A large build goes in parts: a build more than 64 across (or of more than 65 536 cells in its box) is cut into tiles of
whole columns, up to 512 x 384 x 512 in all. The preview says how many (`in 20 parts of whole columns`). The bot
builds them one after the other: when a part is out of the server's reach it walks to beside the build (it never digs
or breaks its way there), and a part it could not see when you asked is planned when it gets there. A fight, the night
or a flight that takes the bot away on such a walk only holds the build up: the bot walks on when it is done, as it
sends the commands on after one. Each part is saved
just before it is changed, all into one `!undo`, which takes the whole build back, the last part first (walking to each
part again). A player standing where the next blocks go is never built over: those blocks wait while the rest go on,
and when only they are left the bot says it once and waits, going on by itself when the player steps out; after 5
minutes of waiting it stops. `!build status` says how far it is, in the stop line's words, and the part it walks to or
sends (`3082 of 4390 commands done (70%), 10 of 20 parts done, sending part 15`: a part is done once the parts round it
have their blocks too). If the build stops half way (`!build stop`, `!stop`, a
long wait, a refusal), what is built stays and the stop line says how far it got, in commands and in parts; a command
sent before the stop is counted once its answer is in. Until the build is resumed or undone `!build status` names it
(`build: idle; design castle instantly stopped at 57 of 131 commands done (43%), 1 of 3 parts done: !build resume
carries on, !undo puts back what changed`), and `!build resume` goes on from there. The preview's time counts the
read-back's wait after the last command and the walks to the parts from where the bot stands, at its walking pace
(`about 47 s with 16 in flight, 14 s of it walking`). After a resume the `!undo` preview counts each cell once, though a part saved
again by the resume is loaded twice (the newer save first, so the oldest state is what stays).

```
build: waiting for you to step out of where blocks go (near 405 118 -70)
build: going on
build stopped: you stood where blocks go for 5 min (near 405 118 -70). 2031 of 5816 commands done (34%), 7 of 20 parts done. !build resume carries on, !undo puts back what changed
!build resume
build: resuming design gothic_hill_castle instantly: 18200 blocks left to set, 3790 commands after 13 saves for !undo, about 1 h 4 min at 60 a minute (!set buildInstantRate 240: about 16 min)
```

## When it fails

| You see | What to do |
|---|---|
| `fill: failed: the server gives me member rights: operator commands need cheats on and me op'd (/op <my name> in the server console); nothing was changed` | Op the bot (`/op <bot>` in the server console) and turn cheats on for the world. |
| `fill: cannot run it: Alex is in or on the box (at 2 60 2): ask them to step off, then ask again` | Nobody may stand in or on a box that changes. An instant build and its `!undo` wait for them instead (`build: waiting for Alex to step out of where blocks go`). |
| `fill: cannot run it: I am in or on the box (...): move me off it first (!goto), then ask again` | Move the bot off the box. |
| `fill: cannot run it: the box is not loaded (...): !goto near it first, then ask again` | The bot only changes what it can see: bring it near. |
| `fill: cannot run it: I do not have that part of the world from the server yet (...): wait a moment, then ask again` | The bot is near, but that part of the world has not reached it yet. |
| `fill: cannot run it: 140 30 is out of the server's reach from me (134 blocks): move me to the box's middle (!goto 120 64 15), then ask again; nothing was changed` | The server only runs commands in the part of the world it keeps running round a player: on most servers 4 chunks (64 blocks or so) round the bot. Move the bot to the middle of the box, or (`split the box`) do it in smaller boxes. |
| `fill: cannot run it: the box overlaps the build running at ... (...): !build stop first, or pick another box` | The builder is working there: stop it or pick another box. |
| `fill: cannot run it: no block called "stoen" (a block id such as oak_planks, stone or glass)` | Use the block's id. |
| `fill: nothing to change (75 already as asked)` | The box is already like that. |
| `fill: cannot run it now: ...: wait for it to end, or !stop it` | One change at a time. |
| `fill: cannot run it: nothing waits for a yes (...)` | The preview was more than 5 minutes ago, or there was none: type the whole command again. |
| `fill: failed: <the server's words>` | The server refused it; its own words say why. |
| `!fill: only the bot's owner may change the world with the game's commands (...)` | Ask the owner. |
| `build: design castle: built, but 3 of 1696 cells are not as planned: !build design castle [instant] sets them again, !undo puts it all back (12 64 30 torch holds air)` | Something changed those cells (a torch that had nothing to hang on, sand that fell, a mob): the same command with `instant` sets them again, without it the bot places them by hand. |
| `build: cannot run it: its box is 600 x 40 x 300, more than an instant build takes (512 x 384 x 512): !build file art 0 -60 0 places it by hand` | Build it by hand, or in pieces. |
| `build: design castle: I could not get near part 9 (...): !goto 410 64 -80, then !build resume` | The bot could not walk to beside that part (a fight on the way is no such failure: it walks on after it): bring it there, then resume. |

## Scanning an area

`!scan` takes the bot over an area so the server sends it every chunk there: the map (the panel's map screen, the
world cache) then holds all of it, and the bot knows the land, ores and chests of it as if it had walked there. Only
the owner may start it, and only in the overworld.

| Words | Area |
|---|---|
| `!scan 512` | the disc of radius 512 round the bot (16 to 2048) |
| `!scan 512 1000 -200` / `!scan 512 home` | the same round a point or round home |
| `!scan x1 z1 x2 z2` | a box, at most 4096 blocks a side (the panel's map: drag a box, "Scan this area") |
| `... tp` / `... fly` / `... walk` | the way, when you want one (else the bot picks) |
| `... fresh` | every chunk again, seen before or not (the panel's map: "Scan fresh") |
| `!scan status` / `!scan stop` | how far it is and the time left, or stop it (`!stop` works too) |

The chunks the bot has seen already are left out: a scan of the same area again only visits the gaps, and one with
nothing left to see says so (`scan: nothing to do: all 1252 chunks of r=320 round 10 -40 are seen already`).

**Fresh.** The map fades what the bot saw long ago, so an area seen over weeks looks like a patchwork. `fresh` visits
the whole area again, whatever the cache holds, with the same stops as an area never seen: every chunk is seen anew
and the map draws it bright and current, as loaded ground, for the next hour (for pictures of the map). It counts the
chunks it refreshed; a teleport scan is the cheap way (a disc of 1024 is about 4 minutes of stops):

```
!scan 1024 home fresh
scanning r=1024 round 183 -85 by teleport, fresh: 12547 of 12864 chunks to refresh, 99 stops, about 4 min 12 s
scan: done: 12864 of 12864 chunks refreshed (0 new), no gaps; teleport, 99 stops, 4 min 20 s
```

**The way.** Without a way word the bot teleports when it is op'd with cheats on, else flies when its flight kit
(elytra wear and rockets) covers every leg, else walks; a way asked for that cannot go is refused with why. The start
line names the way and the time it expects:

```
!scan 512
scanning r=512 round 10 -40 by teleport: 3214 of 3214 chunks not seen, 28 stops, about 1 min
scan: done: 3214 of 3214 chunks seen (3214 new), no gaps; teleport, 28 stops, 49 s
```

- **Teleport.** The bot turns into a spectator for the scan (a spectator is never hurt: it cannot fall, drown or be
  hit), teleports from stop to stop high above each, waits there until the chunks round it have come, and at the end
  teleports back to where it started and takes its old game mode again. The same happens when the scan is stopped,
  paused by another job, or the bot dies; when the bot loses its connection or restarts in the middle, it does it as
  soon as it is back in the game (what it needs is kept next to the config file). It only ever changes its own game
  mode and position, never anyone else's. The largest teleport scan is 65 536 chunks (a disc of about 2300 blocks).
- **Flying.** Lanes across the area with the elytra, each leg a `!fly` trip with its usual rules (wear, rockets, the
  landing), then a flight back to where it started. At most 16 384 chunks.
- **Walking.** Lanes or a spiral (the shorter), each stop a walk with the usual rules (falls, lava, water). A stop it
  cannot walk to stays a gap. At most 4096 chunks.

The end line says how many of the area's chunks are seen (or refreshed), how many were new, the gaps left with why
(`12 unreachable on foot`, `3 over water`, `40 not reached before the stop`), the stops reached and the time. While it
runs, `!scan status` says the time left at the pace it measured so far (`scan teleport: 7469 of 9948 chunks seen, stop
4 of 30, about 1 min 10 s left`), and the next teleport scan's estimate takes the pace of the last one. The details
(each stop, each command) are in the log and the panel's activity.

| You see | What to do |
|---|---|
| `scan: cannot teleport: a teleport needs me op'd and cheats on (...)` | Op the bot, or say `fly` or `walk`. |
| `scan: cannot fly: the 9 flights need about 20 rockets and I have 4` | Give it rockets or a better elytra, or let it walk. |
| `scan: no way to scan it (...): scan a smaller area` | The area is over every way's size. |
| `scan: I could not leave spectator mode (...): op me again, or /gamemode survival <my name> in the console` | The server refused the way back (the bot lost op in the middle): op it again (it tries again at the next join) or set its game mode in the console. |

## How it works

[dev/operator.md](dev/operator.md) and decision [0157](decisions/0157-operator-mode.md); the scan:
[dev/operator.md](dev/operator.md) "The scan" and decision [0173](decisions/0173-scan-as-a-spectator.md).
