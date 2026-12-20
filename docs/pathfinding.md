# Walking: !goto and getting places

The bot walks to a place you name the way a player would, finds its own way around what is in the way, and says plainly
when it cannot get there and why. `!come`, `!follow`, `!top` and every job that walks use the same walking.

## What the bot can walk

- Around walls, up stairs and slabs without jumping, through doors and gates (it opens them; `closeDoors` closes them
  behind).
- Through iron doors that have their own button, lever or pressure plate on the bot's side (`ironDoors`): it presses the
  button and walks straight through, steps on the plate, or flips the lever and flips it back once through. An iron
  trapdoor over a ladder opens with its own lever. A door whose button is only on the other side stays a wall; nothing
  that does not touch the door is ever pressed. When such a door is the only way, `!goto` says so at once:
  `goto: the iron door at x y z opens only from the other side`.
- Up and down ladders and vines, and through trapdoors over ladder shafts (`closeTrapdoors` closes them behind).
- Over gaps of 1 and 2 blocks, and down drops of up to 3 blocks. A longer drop only when it leaves enough health
  (`longFalls`, `fallMargin`), or with a water bucket in the hotbar to land in (`clutch`).
- Across and under water, holding its breath as long as its air lasts, and out of water up a bank (digging a step when
  the bank is 2 blocks high or more).
- When no plain walk gets there: a short way dug through natural blocks, at most 12 (`digWay`). Built blocks and the base
  around home are never dug.
- On a long trip (a goal more than 96 blocks away, `coarseMin`) it first looks at every chunk it has ever seen for the
  way around: a cave entrance far back, the way around a ravine ([coarse.md](coarse.md)).

## What to type

| Command | What it does |
|---|---|
| `!goto base` | walk to the waypoint `base` ([waypoints.md](waypoints.md): `!wp set base` saves one where the bot stands) |
| `!goto 120 64 -30` | walk to these coordinates (the block the feet are in) |
| `!goto base now` | the same, before the night shelter: the walk goes on after dark |
| `!top` | walk up to the surface, out of a cave or a pit; it may build a pillar with throwaway blocks it carries (cobblestone, dirt) |
| `!come` / `!come Steve` | walk to you (or Steve), once ([pve.md](pve.md) "Following and coming") |
| `!follow` / `!follow Steve` | follow you (or Steve) until `!stop` |
| `!stop` | stop the walk and every other command (guard and the night rules keep going): `stopped (was ...); ...` |
| `!status` | among the rest, `blacklist <n>`: work goals (logs, chests, ores) skipped for now |

In the Nether or the End a waypoint name means that dimension's waypoint (`!goto portal` walks to that dimension's portal
there). "The surface" for `!top` means open sky over the head with the feet no lower than the ground around: the floor
of a small pit or a ravine is not the surface, the foot of a cliff or a tree is. `!top` never builds a pillar inside the
base (within `protectRadius` of home).

These commands need a bot that can walk (started with `--walk`, `--home`, or on a Realm). Without that each answers
`goto needs a task that can walk (start with --walk, --home or --target realm)`.

For testing, with `testMode` on and the bot an operator, `!test goto <x y z | waypoint> from <x y z | waypoint> [n]`
puts the bot at the start and times `n` walks to the goal ([testing.md](testing.md)).

## What you see

- `!goto base` -> `walking to base (10 -60 20)` (`walking to 120 64 -30 now` with `now`), then `arrived at base (10 -60 20)`.
- `!top` -> `going up to the surface`, then `on the surface at 12.5 70.0 -3.5`.
- `!come` -> `coming to Steve` (`coming to Steve (eating first)` when it eats before a long trip), then `here (Steve)`.
- `!follow` -> `following Steve`. In water it treads water at the surface and keeps about a block more room (it bobs).

The answer to a goal it cannot reach may take a few seconds: the bot checks why before it replies.

### Stopped next to the spot

When the spot itself is not a place a body can be (inside a block, in the air, on a fence top nothing leads onto), the
bot walks as near as it can, never answering `arrived at`:

- **Next to it** (its feet within 2.5 blocks of the spot: beside a chest, a tree, a fence, under a spot 1 or 2 over the
  floor): `arrived next to <spot> (its cell cannot be stood on: <why>; stopped <distance> blocks from it)`. The walk is
  **done**: people set waypoints on things, and a player would stand there too.
- **Only near it** (under a spot high in the air, or within reach of a spot it could not get onto): `stopped near <spot>:
  <note>`. The walk is **partly done** in the queue, the panel's Activity and the Discord notes, with the note as
  its why.

The note always ends `stopped <distance> blocks from it` (`1 block` for one):

| The note says | The spot is |
|---|---|
| `the goal's cell 4,65,9 (oak_planks) cannot be stood on: inside oak_planks; stopped 0.91 blocks from it` | inside a block, built or natural (stone, sand, an ore): the bot stops next to it and digs nothing out of the spot (`!mine` digs) |
| `... (spruce_fence) cannot be stood on: inside spruce_fence, no room for a body in it; ...` | the fence block itself |
| `... cannot be stood on: no head room: <block> over it; ...` | a spot with a block right over it |
| `... cannot be stood on: in the air: the walk ends under it; ...` | in the air 1 to 5 blocks over a floor; the bot stops under it, within reach |
| `... (on spruce_fence) cannot be stood on: no step or jump leads onto it; ...` | the top of a fence, wall or closed gate with nothing beside it to step or jump up from |
| `... (on spruce_fence) cannot be stood on: under 1.8 of head room: a body gets onto it only crouching; ...` | a fence top under a low roof |
| `... (on cauldron) cannot be stood on: no move goes onto it; ...` | inside a cauldron or composter, or on a dangerous top |
| `... (nether_portal) cannot be stood on: nether_portal: a cell the walk never enters; ...` | a portal, fire, cobweb, berry bush, powder snow or wither rose: never walked into |
| `... (air, 3 over the floor) cannot be reached: the rest needs a block placed, and a goto places none; stopped 3.35 blocks from it` | the bot got within reach of the spot (its eyes within about 4 blocks) but not onto it. A spot only a placed block reaches (a treetop, a post or ledge one block over any walk) gets this answer as soon as the first search finds no way: the bot does not search on |

A fence top with a block beside it is stepped or jumped onto and is a plain `arrived at ...`. So is a spot just over a
low block (a path block, farmland, soul sand, a chest). Only `!goto` (and `!test goto`) ends next to a spot like this;
`!home go` and the jobs that walk keep the strict answer.

## Settings

Change them with `!set <name> <value>`.

| Setting | Default | What it changes |
|---|---|---|
| `digWay` | on | a walk with no way digs one through natural blocks (at most 12) before it takes a fall that hurts. Off: no dug way, and no digging out of a pit or a block |
| `allowBreak` | off | walks may dig through blocks in the way; with it almost every spot is reachable |
| `allowPlace` | off | walks may build a pillar with throwaway blocks (`!goto` itself never places blocks) |
| `digPenalty` | 60 | how much the bot dislikes digging: 60 means a walk of about 13 extra blocks beats one dug block. A `!goto` that would otherwise fail still digs |
| `protectRadius` | 48 | the base: nothing is dug or broken by a walk within this many blocks of home, and no pillar is built there (0 = off; built blocks are never dug anywhere) |
| `longFalls` | on | walks may drop more than 3 blocks where no other way is found, when the fall leaves `fallMargin` health (not burning, no hostile near) |
| `fallMargin` | 8 | the health a planned fall must leave |
| `clutch` | on | a big fall is landed in water from a bucket in the hotbar; the water is picked up again |
| `clutchMaxDrop` | 40 | the deepest drop a walk plans with a water landing |
| `hostileFallHp` | 0 | health a planned fall may cost with a hostile within 16 blocks (0 = none; 6 at most). The fall must then also leave `fallMargin` + 7 and is never a water landing. 2 is the value to try: the bot drops away instead of waiting for the hostile |
| `detourFallHp` | 2 | health one fall may cost to save a walk round it (0 = a fall that hurts only where no other way is found; 6 at most). Within `fallMargin` and `hostileFallHp`. At 2 a 5-block drop is taken instead of a long walk round (on the Realm in full netherite: 0.4 HP, 1.7 s against 11 s round) |
| `closeDoors` | off | close doors and gates behind after walking through |
| `closeTrapdoors` | on | close a trapdoor in a floor or ceiling behind after climbing or dropping through it (when it was closed before) |
| `ironDoors` | on | walk through a closed iron door with its own button, lever or pressure plate on the bot's side (a lever is flipped back behind), and through an iron trapdoor with its own lever |
| `sprint` | on | sprint on long straight runs (walks, `!follow`) |
| `coarseMin` | 96 | a goal farther than this first gets a long-range route from every chunk ever seen ([coarse.md](coarse.md); 0 = off) |
| `plannerThreads` | 1 | work out the way in a separate thread, so longer searches fit and the bot never pauses; 0 = in the main thread |

## When it fails

A failed `!goto` answers `goto: <reason>`, with what it knows in brackets. `!come` answers the same way as
`come: <reason> (<note>)`.

### `goto: unreachable`

No walk, swim or dig gets there. The brackets name one of four causes:

- `world: no walk, swim or dig gets there`: the world closes it (sealed in bedrock, a goal in lava, in the air with no
  floor within 5 blocks). Pick another spot.
- `unloaded: the goal is in unloaded world, walk closer`: the spot is farther than the world the bot has loaded. Walk or
  fly closer and ask again.
- `budget: the searches or the walk ran out before the goal`: the bot could not tell in time, or got stuck on a way that
  exists. Ask again from closer or from elsewhere. This answer should not happen: report it.
- what a rule forbids (`no digging in the base (protectRadius)`): one of your settings closes the way; changing it would
  open it. Several rules that only open the way together are joined with `;`. In the game chat a long answer keeps the
  rules' words and drops the setting names in brackets (`goto: unreachable (no digging in the base; no breaking built
  blocks)`); the web panel has the whole line:

| The rule | What to do |
|---|---|
| `no digging in the base (protectRadius)` | the way digs within `protectRadius` of home: walk the bot closer yourself, or lower `protectRadius` |
| `no breaking built blocks` | the way breaks a block a player placed; the bot never does: open a door or a way yourself |
| `no digging beside water or lava` | the way digs next to water or lava; open it yourself |
| `no digging under sand or gravel` | the way digs under sand or gravel; open it yourself |
| `a 20-block fall (16 HP) over the fall budget of 12 HP` | the only way is a fall that hurts too much: heal (the budget is the health above `fallMargin`), carry a water bucket in the hotbar, or build a way down. Other forms: `..., no fall that hurts now: a hostile 10 blocks away` (or `on fire`, `health unknown`), `..., its landing refused at the step-off lately`, `..., no fall that hurts allowed (fallMargin / health)`, `no fall below fallMargin` |
| `at most 12 dug blocks a goto (128 out of a pit), none slow` | the way digs more than the bot may, or a slow block such as obsidian: turn `allowBreak` on, or go part of the way first |
| `a goto places no blocks` | the way needs a pillar or a bridge; `!goto` never places blocks |

### A fall closed only for a moment

When the only way is a fall that hurts and a hostile within 16 blocks or burning is all that stops it, the bot holds
still (it fights what comes within reach) and goes on 1 s after the hostile leaves. After 30 s it gives up with the
fall answer above plus `; held 30 s for a hostile 13 blocks away`. With `hostileFallHp` above 0 it drops away
instead when the fall is small enough.

A walk that goes the long way round a drop (twice as long as the straight line and more) says why in the log once:
`goto: a way of 78 blocks to a goal 7 away and 5 down, with no fall that hurts: a fall that hurts is planned only
where no other way is found (detourFallHp 0)` (or `a hostile 9 blocks away`, `long falls are off (longFalls)`, `no fall
within 2 HP shortens it`). `detourFallHp` (2) lets the bot take a drop that costs up to 2 HP instead; `!set detourFallHp
0` keeps it to the long way round.

A walk that fails at a long drop says what the drop would do: `the way down is a 12-block drop (8 HP), refused: it would
leave 4 HP, the margin is 8` (or `refused: on fire`, `refused: a hostile 10 blocks away`, `refused: health unknown`, or
`; long falls are off (!set longFalls on)`). Heal, lower `fallMargin`, carry a water bucket in the hotbar, or wait: fire
and hostiles pass.

### `goto: stopped short`

`goto: stopped short (6.1 blocks from the goal's cell 4,70,9 (air): the rest needs a block placed, and a goto places
none)`: the bot is within 8 blocks of the spot, as near as it can get, and says what the rest of the way needs:

- `the rest needs a block placed, and a goto places none`, `a built block broken, and a goto breaks no built block`,
  `digging in the base, within protectRadius`, `digging beside water or lava`, `digging under sand or gravel`, `a fall below
  fallMargin` (or the fall itself), `more than 12 dug blocks or a slow one`: the same rules as above, and the same
  remedies;
- `no walk, swim or dig gets nearer`: nothing more to do from here;
- `the world past here is not loaded`: walk closer and ask again;
- `no way nearer found within the searches' budget`: ask again from elsewhere.

### Other answers

| You see | What it means, and what to do |
|---|---|
| `goto: timeout` | the bot got no nearer for too long: 1 hour for `!goto`, 5 minutes for a walk with no time of its own. The clock starts again each time it gets a block nearer (up to 20 times in all). The supervisor's watchdog ends a walk that gets nowhere sooner. Walk it part of the way, or pick a nearer spot |
| `goto: corrected (the server held me at X,Y,Z: 20 corrections in a row ...)` | the server kept putting the bot back on one spot: the bot asks the server for the blocks round it and plans again on them first; this answer means that did not free it. After 3 such walks from one spot the next ones end at once (`every walk from X,Y,Z has failed the same way ...`) for a minute, or until a block near it changes: free it (dig or place round it), or move it with `/tp` |
| `goto: blacklisted` | a work goal (a log, a chest, an ore) that failed 3 times is skipped for 5 minutes. `!goto`, going home and the night shelter are never skipped this way |
| `trapped in water: no swim exit and no step to dig (stone: no tool breaks it in time ...)` | a pool whose rim is too high to swim out of and too hard to dig by hand: give the bot a pickaxe (a wooden one digs stone out of water), or dig a step for it. It never digs built blocks (`stone_bricks: protected or built`) or in the base |
| `no waypoint "x" (!wp list)` | no waypoint by that name: `!wp list` shows them |
| `waypoint base is in the overworld, not in the Nether (!overworld first)` | the waypoint is in another dimension: go there first |
| `usage: !goto <waypoint> \| x y z` | give one waypoint name or three numbers |
| `top: there is no surface in the Nether (a bedrock ceiling at y 127); use !overworld to leave` | `!top` does not work in the Nether |
| `come: I cannot see Steve` | the bot never had your position: see [pve.md](pve.md) "When it fails" |

Stuck in a block (a block placed or filled into the bot's feet): with `digWay` on it digs itself out (natural blocks
only, at most 2); a built block holds it until the server pushes it out. Shut in after its own digging: a walk with no
way out digs a stair up through natural blocks, up to 128 blocks (about a second a block, and pickaxe wear); never in
the base, never through built blocks.

## What it does not do

- No bridging across gaps with blocks, no jumps across gaps wider than 2 blocks, no jump upwards across a gap.
- No scaffolding, no jump off a ladder, no side step from one ladder to another.
- No swimming against a current on the surface, no sprint-swimming; bubble columns are avoided.
- A plain walk places no blocks: only `!top` and walks with `allowPlace` build pillars.
- The dug way digs at most 12 natural blocks a walk (128 to get out of a pit it is shut in); stone by hand takes about
  7.5 s a block; obsidian never.
- Out of water over a bank 2 blocks high or more only by digging a step (from the surface, not under water); never a
  step of sand or gravel 2 high.
- A trapdoor in a ceiling whose ladder ends under it is a way down only.
- Over open ground the dug way waits for the plain search to finish first (up to about 20 s).
- The bot avoids soul sand and honey where it can: they slow it.
- Long trips that must dig tens of blocks dig about twice what is strictly needed; a goal far past a maze of cliffs in
  unloaded world can still time out.
- A walk starts from wherever the bot is, a fence top or a low spot under a roof included, and waits up to 2 s to land
  if it was still in the air.

How it works: [dev/pathfinding.md](dev/pathfinding.md). Decisions: 0072 (why a goal is unreachable), 0049 (long falls
and the water landing), 0070 (water and the dug way), 0088 (a walk keeps to its way), 0066 (long trips).
