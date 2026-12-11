# Farming

The bot harvests ripe crops, replants them and keeps going over the whole field, storing the harvest in a chest. It
can also make a small farm from nothing (`!farm new`) and, if you let it, keep that farm and bake bread by itself.

## What to type

| Command | What it does |
|---|---|
| `!farm [radius]` | farms the field around the bot: harvests ripe wheat, carrots, potatoes and beetroot, replants, uses bone meal, stores the harvest. The radius (1 to 64, default 8) is where it looks for the field; the whole field joined to it is worked. `!farm 8` |
| `!farm [radius] wait` | stays and looks again every minute until you stop it, instead of ending when nothing is ripe |
| `!farm status` | what it is doing: `farm: waiting, 25 harvested, 25 planted, 0 bone meal, 0 trips, 3 rounds` |
| `!farm stop` | stops it (`!stop` does too): `stopped; farm: stopped, 81 harvested, 81 planted, ...` |
| `!farm new [n]` | makes an n x n plot near home (n odd, 3 to 9, default 9): tills, waters, plants and fences it |
| `!get wheat` | runs the same `!farm` and gives its end line (docs/get.md) |

`!farm` stops a running `!mine`, and `!mine` stops `!farm`. Guard, flee and the night shelter take over when they
must; the farm goes on afterwards, also after a death. `!pause` holds it, `!resume` lets it go on. Breeding animals is
`!breed` (docs/food.md).

## What you see

```
!farm
farming r=8 around 10 -60 3, following the field
farm: field of 1 678 farmland (62 x 31): 1 128 to plant, 0 to harvest, 550 growing; route of 41 stands, about 3 min; needs 1 128 carrot, carrying 346
farm: 412 planted, 0 harvested; stand 12 of 41, about 2 min left
farm: done, nothing left to harvest or plant: 1 678 farmland, none empty; 0 harvested, 1 128 planted, 0 bone meal, 1 deposit trip, took 782 carrot in 2 trips
```

Progress comes at most once a minute. Along the way it may say:

- `farm: inventory full, stored 1 408 carrot in the chest at x y z first (keeping 346 carrot to plant)`, said once
  the chest took them: the counts are what it holds now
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

It never digs a way to the crops and never jumps or drops onto farmland, so it does not trample the field; a farmland
block trampled anyway is tilled again when the bot carries a hoe. On a field of terraces where the only way back to the
chest (or to a part of the field) is a step down onto the crops, it takes that step, one terrace at a time (more with a
hoe), and tills the cell again when it carries a hoe. When even that way is too deep, the job stops and says so:
`farm: stopped: I can't get back to the chest at x y z from the field without trampling it; 752 harvested, ...`. `!set farmRoute off` works the field the older way:
the best place to work from each time, without a plan for the whole field.

## Seeds and the chest

- When the inventory is full it stores the harvest in the nearest chest or barrel near the field, but keeps the seeds
  the empty farmland still needs. Tools and blocks stay with the bot.
- With no chest near, it goes home to unload (`inventory full: unloading at home, back in about 2 min`) and comes
  back; it keeps its bone meal and `seedReserve` (32) of each seed.
- When it runs out of a seed with empty farmland left, it takes more from its chest, then from the home chests.
- An empty cell gets the crop that grew there, or the field's most common crop; when that seed is gone, it plants
  whatever seed it carries most.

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
the trees nearby; walks home. Run again, it only does what is left. The plot never touches your builds: when blocks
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
| `usage: !farm [radius 1..64] [wait] \| stop \| status` | check the radius |
| `farm: ... no farmland within 8 of x y z; nothing to do` | walk it to the field, or give a larger radius |
| `farm: ... no seed carried for 57 empty` | give it seeds, or put some in its chest |
| `farm: out of carrot: 1 128 empty farmland left (none in the chest, none at home)` | bring more seeds |
| `farming stopped after 120 harvested: inventory full and no home chest has room: put a chest at home, or !home set` | put a chest near the field or at home |
| `farm: inventory full and no chest within 24 to store the harvest in; waiting` | (the farm on its own, without home) put a chest near the field |
| `farm: ... N empty farmland not planted after 3 tries` | those cells could not be reached or planted: look at them |
| `no 9x9 site of flat grass or dirt within 24 of home (...); try a smaller n` | try a smaller n, or flatten some ground near home |
| `farm new: no hoe carried and no way to get one (the obtain job is off)` | give it a hoe |
| `farm new: already running (...); !farm stop` | wait, or stop it first |
| `usage: !farm new [n: odd, 3 to 9; default 9]` | n must be odd |

## What it does not do

- It does not farm sweet berries, melons, pumpkins or sugar cane.
- `!farm` does not till new farmland or bring water; only `!farm new` does (it does re-till a trampled block).
- While `!farm ... wait` waits for crops it keeps its place as your job: a later command runs first and the farm goes
  on after it.

How it works: [dev/farming.md](dev/farming.md). Decisions 0016, 0021, 0102, 0105, 0142.
