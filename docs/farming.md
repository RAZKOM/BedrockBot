# Farming

The bot harvests ripe crops, replants them and keeps going over the whole field, storing the harvest in a chest. Near
the field it also harvests melons, pumpkins, sugar cane, sweet berries, cocoa and nether wart. It can also make a small
farm from nothing (`!farm new`) and, if you let it, keep that farm and bake bread by itself.

## What to type

| Command | What it does |
|---|---|
| `!farm [radius]` | farms the field around the bot: harvests ripe wheat, carrots, potatoes and beetroot, replants, uses bone meal, stores the harvest. The radius (1 to 64, default 8) is where it looks for the field; the whole field joined to it is worked. `!farm 8` |
| `!farm [radius] wait` | stays and looks again every minute until you stop it, instead of ending when nothing is ripe |
| `!farm [radius] <crop>` | only that one of the other crops (`melon`, `pumpkin`, `sugar_cane`, `sweet_berries`, `cocoa`, `nether_wart`), the field left alone: `!farm 16 sugar_cane` |
| `!farm status` | what it is doing: `farm: waiting, 25 harvested, 25 planted, 0 bone meal, 0 trips, 3 rounds` |
| `!farm stop` | stops it (`!stop` does too): `stopped; farm: stopped, 81 harvested, 81 planted, ...` |
| `!farm new [n]` | makes an n x n plot near home (n odd, 3 to 9, default 9): tills, waters, plants and fences it |
| `!get wheat` | runs the same `!farm` and gives its end line (docs/get.md); `!get melon_slice`, `!get pumpkin`, `!get sugar_cane`, `!get sweet_berries`, `!get cocoa_beans` and `!get nether_wart` run `!farm 16 <crop>` |

`!farm` stops a running `!mine`, and `!mine` stops `!farm`. Guard, flee and the night shelter take over when they
must; the farm goes on afterwards, also after a death. `!pause` holds it, `!resume` lets it go on. Breeding animals is
`!breed`, shearing `!shear` and the eggs `!eggs` (docs/food.md).

## What you see

```
!farm
farming r=8 around 10 -60 3, following the field
farm: field of 1 678 farmland (62 x 31): 1 128 to plant, 0 to harvest, 550 growing; route of 41 stands, about 10 min; needs 1 128 carrot, carrying 346
farm: 412 planted, 0 harvested; stand 12 of 41, about 7 min left
farm: done, nothing left to harvest or plant: 1 678 farmland, none empty; 0 harvested, 1 128 planted, 0 bone meal, 1 deposit trip, took 782 carrot in 2 trips
```

Progress comes at most once a minute. The end line in the game chat is kept short: when the whole line is longer than
80 bytes, chat gets its head and the counts (`farm: done: 1 610 farmland, none empty; 1 367 harvested, 1 370
planted`) and the web panel and the log the whole line. Along the way it may say:

- `farm: inventory full, stored 1 408 carrot in the chest at x y z first (keeping 346 carrot to plant)`, said once
  the chest took them: the counts are what it holds now; when the chest filled up before it took them all,
  `farm: inventory full, stored 64 carrot in the chest at x y z; it is full now (2 241 carrot still carried)`
- `farm: out of carrot with 1 128 empty farmland left: taking up to 1 088 from the chest at x y z`, then
  `farm: took 576 carrot; planting on`; with none in the chest it tries the home chests
- `farm: moving on to another field: 81 farmland, 30 blocks away at x y z (...)`
- `farm: no walk to the stand at x y z without digging; trying the next one`

## The field and its route

`!farm` first finds the whole field: all farmland joined to the farmland within the radius, across paths, water lines
and gaps of up to 2 blocks, up to fences, walls and banks, up to 128 blocks from the start. It then plans one route
over the field, strip by strip, back and forth, and works it from start to end; the first line says how big the field
is, how long the route takes and how many seeds it needs. When more of the field comes into view as the bot walks, the
new part is added. A field that goes on past what one run takes says `the field goes on past what one run takes`.
The time is the pace measured on a large terraced field (about 13 s a stand and a tenth of a second a cell, walking
included); a flat field goes faster.

A run works each cell once: a crop that ripens after the run first saw its cell is left for the next run, so a large
field that ripens about as fast as the bot works it still ends. The end line says how many: `farm: done, every cell
worked once: 1 611 farmland, none empty; 212 ripened during the run, left for the next one`. `!farm 8 wait` keeps
harvesting what ripens until stopped.

It never digs a way to the crops and never jumps or drops onto farmland while another way exists, so it does not
trample the field; a farmland block trampled anyway is tilled and planted again when the bot carries a hoe. On a field
of terraces where the only way down to a part of the field (or back to the chest) is a step down onto the crops, it
takes that step only with a hoe, one terrace at a time: it picks the landing cell along the edge (a ripe crop first, a
young one last), harvests a ripe crop there first, steps down slowly so it lands on that cell, and when the landing
trampled the cell (about 1 in 3) tills it and plants the seed back at once; a trampled landing is a step made like any
other. A cell trampled on the walk to the chest after the field is done is found too: the bot reads the field again
after that walk and goes back once to till and plant it, or says it in the end line (`1 trampled after the end
check`). Farmland that turns to dirt while the bot is elsewhere is said in the log with what stood over it (`farm: the
farmland at x y z turned to dirt: trampled by a zombie; I till and plant it again`), or `dried out` for empty farmland
with no water near, and is tilled and planted again in the run (with no run working, the log says the next run tills
it); the end line counts them (`(3 trampled during the run,
tilled and planted again: 2 by mobs)`). The end line counts the steps and the landings it mended (`stepped down a terrace onto farmland 11 times (the
only way), 5 landings trampled and tilled again`); a part of the field no step reached is said with why. Without a hoe those cells are left and said
(`farm: 48 farmland left: the only way to them drops onto farmland (a path or steps down the terraces lets me reach
them, or a hoe: I step down and till what the landing tramples)`), and when the chest is the one only reached that way
the job stops and says so. Empty farmland the run did not plant is counted at the end (`10 empty farmland left (not
reached this run)`); a run that is stopped or fails says the farmland it leaves empty (`farm: stopped; ...; 3
farmland left empty (x y z, ...)`). `!set farmRoute off` works the field the older way: the best place to work from each time, without
a plan for the whole field.

Any other walk (`!goto`, `!home go`, a chore's walk) lands on farmland only when no other way is within about 50
blocks more; when it does and the cell turns to dirt, the bot tills it and plants it again if it carries a hoe and the
seed of the crop that stood there (else it notes the cell once in the log).

## Seeds and the chest

- When the inventory is full it stores the harvest in the chest or barrel near the field that is the shortest walk away
  (not the nearest in a line: one behind a wall with its door on the far side is a long walk round), but keeps the seeds
  the empty farmland still needs. Tools and blocks stay with the bot. When it has no way to that chest (or it does not
  open, is full, or takes nothing), it uses the next nearest one (`farm: not the chest at x y z (no way to it): the next
  deposit goes to another one`; a chest it found no way to is passed over by the runs of the next 24 hours, said in the
  log: `farm: not the chest at x y z (no way to it on an earlier run; tried again in 24 h)`; a double chest is passed over with its other half, said once for both: `not the chest at x y z (nor
  its other half at x y z) (full)`); with none left it goes home to unload. A chest a run found full is passed over by
  the next runs for the items it had no room for, until the home memory reads it again with room, or for 24 hours
  (`farm: not the chest at x y z (full when a run opened it 2 h ago, no room for carrot; skipped until it is read with
  room, or in 22 h)`), and so is a chest the home memory holds full with no room for them (`farm: not the chest at x y
  z (remembered full when read 3 h ago, no room for carrot)`), each said once a run; a chest found full with no room
  for carrots is still tried for potatoes.
- It never stores into a chest that is part of a machine: one a hopper feeds (over it, or beside it pointing in), one
  that feeds a hopper under it, one with redstone touching it or a hopper minecart by it, by either half of a double
  chest (`farm: not the chest at x y z (part of a machine: a hopper beside it pointing into it)`). The end's stash of
  the seeds left keeps the same rule. A chest you name (`!farm ... <chest>`, `stashChest`) is used as named.
- A walk to the chest cut by a fight (or anything that pauses the farm) is no failure: after the fight it walks there
  again (`farm: the walk to the chest at x y z was cut: walking there again`); cut again, the chest stays a choice for
  the next trip, and the end stash says the fights cut it. The chest is never written off for it.
- With no chest near, it goes home to unload (`inventory full: unloading at home, back in about 2 min`) and comes
  back; it keeps its bone meal and `seedReserve` (32) of each seed.
- When it runs out of a seed with empty farmland left, it takes more from its chest, then from the home chests.
- An empty cell gets the crop that grew there, or the field's most common crop; when that seed is gone, it plants
  whatever seed it carries most.
- The chest near the field follows the unload rules ([home.md](home.md)): with `autoUnload` off it stores nothing
  unless the inventory is full, and it never stores the food (`foodReserve`) or the seeds (`seedReserve`) the unload
  would keep. With `autoUnload` on, the end of a run also stores the seeds beyond what the field and the reserve want,
  to the item (96 carrots carried in two stacks against a reserve of 64 store 32, out of the smaller stack). It uses the
  chest it used during the run, else a chest it stored the field's produce in during the run, else one it sees near the
  start, else a chest it remembers within 16 blocks of the field. A chest that takes only part is said (`farm: stored 85
  carrot in the chest at x y z; 850 carrot more to store`) and the rest goes to the next chest, until all of it is
  stored or no chest is left. What is left is said with what comes next: `farm: 206 carrot over what I keep not stored:
  no chest near the field; I take them home` (it walks home with them; `the chest at x y z is full`, `2 chests tried,
  ...` when chests took part), `; the home chore stores them` (it is in the home area) or `; home is too far to walk
  them there (!home go)`.
- The bot remembers the farmland it has seen, across runs and restarts (for 30 days after it last saw it). A cell it
  saw as farmland that is dirt now (trampled or broken between runs) is tilled and planted again and said (`farm: x y z
  was farmland when I saw it last (3 h ago), dirt now: I till and plant it again`); the end line counts it (`2 farmland
  lost since an earlier run tilled and planted again (x y z, x y z)`), or names it when it is left (with no hoe
  carried). A dirt cell it never saw as farmland is never tilled, wherever it lies: paths and the steps of a terraced
  field stay as they are. A cell the owner turned into something else (stone, a path block) is forgotten.
- The bot eats as it farms: while it takes a bite, the farm's next harvest, planting or tilling waits for it.

## Other crops

When the field has nothing left to do, `!farm` looks round it (the same radius) for the other crops and harvests what
is ripe, nearest first:

| Crop | Ripe | What the bot does |
|---|---|---|
| melon, pumpkin | the fruit block beside its stem | breaks the fruit that its stem grew (a melon or pumpkin with no stem pointing at it is a build and stays), never the stem, and picks up the slices or the pumpkin |
| sugar cane | 2 blocks tall or more | cuts the second block; the bottom one stays and grows again |
| sweet berries | a bush with berries (growth 3) | uses the bush with an empty hand (never with bone meal), picks up the berries; it never walks through a bush (it hurts) |
| cocoa | a full pod (stage 2) | breaks the pod and plants a bean on the same jungle log face |
| nether wart | stage 3, on soul sand | breaks it and plants one back |

The first line names them: `farm: other crops: 2 melon, 6 sugar cane, 3 sweet berries to harvest; 4 sweet berries
growing`, and the end line says each count once: the farmland's, then the other crops' by crop: `farm: done, ...; 9
harvested, 9 planted, 0 bone meal, 1 deposit trip; other crops: 2 melon, 6 sugar cane, 3 cocoa, 2 nether wart; planted
again 3 of 3 cocoa, 2 of 2 nether wart; 31 items picked up (...)`. The cocoa and the wart are planted again after the
drops are picked up; when the pickup walk took the bot out of reach of the log or the soul sand, or left it standing in
the cell to plant, it steps beside the cell first. A drop that fell into a hole is picked up from the hole's floor
(the server hands an item over only within half a block under the feet). A planting that still fails is counted and
named: `planted again 1 of 3 cocoa (2 not: out of reach)`. With no farmland near, `!farm` still harvests the other
crops (the farmland's counts are then left out). `!farm 16 melon` does only the melons; the field is left alone, and
the end line does not say the harvest twice: `farm: done, 3 cocoa harvested (3 growing); planted again 3 of 3 cocoa; 8
cocoa_beans picked up`.

When the inventory fills, it stores what the chest rules allow and goes on; with nothing it may store it says
`farm: inventory full and nothing the deposit may store; 4 other crops left` and ends.

## A starter farm (`!farm new`)

`!farm new 5` makes a 5 x 5 plot of farmland around one water block, on flat grass or dirt within 24 blocks of home
(or of the bot when no home is set), and then works it like `!farm`:

```
!farm new 5
farm new: a 5x5 plot round 13 -61 2 (7 from home; 0 of 24 tilled already, no water yet)
farm new: done in 43 s: 24 of 24 tilled, 24 planted (0 seeds from 0 grass), water poured; 23 of 23 fences and the gate; !farm harvests it (farmFood off: no farm chore)
```

In order it: gets a hoe when it has none (a stone one, else wooden); breaks grass and ferns around the plot for seeds
(one seed from about 8 plants, for at most 150 s); fills its bucket at water nearby and pours it into the middle;
tills and plants; puts a fence and a gate around the plot (the gate facing home), crafting them from the wood it has or
the trees nearby; walks home. A fenced field with animals in it is a pen: its gate follows the pen gate rule in
[food.md](food.md#the-pen-gate). Run again, it only does what is left. The plot never touches your builds: when blocks
someone built are within `protectRadius` of home, the plot goes outside that area. The middle water cell is the
`farm` waypoint.

A 9 x 9 plot is the largest one bucket keeps wet. With no bucket or no water found, the plot stays dry: crops still
grow, slower, and it tills only as many cells as it has seeds. The end line says why: `water dry (no bucket)`,
`water dry (none seen within 256, walked 529 looking)`; a pool it found says `water poured (filled 236 off, walked 227
looking)`. It looks for water up to 256 blocks from the plot, also water it saw earlier.

### The farm chore and bread (`farmFood`)

With `!set farmFood on` the bot keeps its own `!farm new` farm by day: when 16 crops are ripe (fewer on a small plot)
or its food runs short and the ripe wheat makes a loaf, it harvests and replants, picks up what fell into the water,
steps out of the plot, bakes all the wheat into bread (3 wheat a loaf) and walks home. It also breaks grass for seeds
when 8 or more cells stay bare (at most once every 10 minutes). While the farm can feed it, it does not hunt. Off by
default, because it digs crops and plants by itself.

## Settings

| Setting | Default | What it changes |
|---|---|---|
| `farmRoute` | on | `!farm` plans one route over the whole field; off: the best place each time |
| `useBoneMeal` | on | bone meal on growing crops when it carries some |
| `farmFood` | off | the farm chore: keep the `!farm new` farm and bake bread |
| `seedReserve` | 32 | of each seed, this many stay with the bot when it unloads at home |
| `foodMin` | 10 | with `farmFood` on, food under this starts a harvest for bread |
| `protectRadius` | 48 | `!farm new` builds its plot outside this area when someone else built there |

## When it fails

| You see | What to do |
|---|---|
| `farm needs a task that can walk (start with --walk, --home or --target realm)` | start the bot with walking |
| `usage: !farm [radius 1..64] [wait] [crop] \| stop \| status` | check the radius |
| `farm: ... no farmland within 8 of x y z; nothing to do` | walk it to the field, or give a larger radius |
| `usage: !farm [radius 1..64] [wait] [crop: melon, ...] \| stop \| status ("<word>" is no crop I farm alone)` | the crop words are melon, pumpkin, sugar_cane, sweet_berries, cocoa, nether_wart |
| `farm: no ripe melon within 16` | (`!farm 16 melon`) nothing ripe of that crop near; it says how many are growing |
| `farm: ... no seed carried for 57 empty` | give it seeds, or put some in its chest |
| `farm: out of carrot: 1 128 empty farmland left (none in the chest, none at home)` | bring more seeds |
| `farming stopped after 120 harvested: inventory full and no home chest has room: put a chest at home, or !home set` | put a chest near the field or at home |
| `farm: stopped: no chest near the field takes the harvest: the chests at x y z, x y z are full; the chest at x y z: no way to it; ...` | (no home set) empty a chest near the field or put a new one there, or `!home set` |
| `farm: inventory full and no chest within 24 to store the harvest in; waiting` | (the farm on its own, without home) put a chest near the field |
| `farm: ... N empty farmland not planted after 3 tries` | those cells could not be reached or planted: look at them |
| `no 9x9 site of flat grass or dirt within 24 of home (...); try a smaller n` | try a smaller n, or flatten some ground near home |
| `farm new: no hoe carried and no way to get one (the obtain job is off)` | give it a hoe |
| `farm new: already running (...); !farm stop` | wait, or stop it first |
| `usage: !farm new [n: odd, 3 to 9; default 9]` | n must be odd |

## What it does not do

- It does not plant melon or pumpkin stems, sugar cane or berry bushes where there were none, and does not till for
  them; a crop it harvests is planted again only where it must be (cocoa, nether wart).
- It does not grow bamboo, cactus, kelp, chorus fruit, torchflowers or pitcher plants.
- `!farm` does not till new farmland or bring water; only `!farm new` does (it does re-till a trampled block).
- While `!farm ... wait` waits for crops it keeps its place as your job: a later command runs first and the farm goes
  on after it.

How it works: [dev/farming.md](dev/farming.md). Decisions 0016, 0021, 0102, 0105, 0142.
