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
| `!undo` / `!undo yes` / `!undo list` | Shows what the last change replaced, puts it back, lists the changes kept (the last 10). |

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
include the wait (`fill: done: 75 blocks in 18.2 s (1 command; saving for !undo took 17.2 s)`).

## Undo

Before every change the bot saves what is in the box as a game structure. `!undo` shows the last change, and
`!undo yes` puts the box back as it was, chests' contents included. Undo the changes one by one, newest first. The
last 10 changes are kept; older saves are deleted from the world. The list is kept across restarts in the bot's config
folder.

`!undo` puts back the box and nothing outside it. Something the game changed next to the box while it was changed
stays changed: grass under a filled block can turn to dirt, sand or gravel above an emptied box falls in, and water
or lava flows in.

## The queue and the panel

`!queue add` takes these commands only with `yes` at the end, so the job runs without asking: see the preview first,
then queue it (`!queue add !fill 0 60 0 4 62 4 stone yes`). Each one is a job with a result: done, partly done (some
parts went through, `!undo` puts back what changed), failed or stopped. The panel shows the same preview as the chat
before Run now, and Run now sends the command with `yes`.

## When it fails

| You see | What to do |
|---|---|
| `fill: failed: the server gives me member rights: operator commands need cheats on and me op'd (/op <my name> in the server console); nothing was changed` | Op the bot (`/op <bot>` in the server console) and turn cheats on for the world. |
| `fill: cannot run it: Alex is in or on the box (at 2 60 2): ask them to step off, then ask again` | Nobody may stand in or on a box that changes. |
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

## How it works

[dev/operator.md](dev/operator.md) and decision [0157](decisions/0157-operator-mode.md).
