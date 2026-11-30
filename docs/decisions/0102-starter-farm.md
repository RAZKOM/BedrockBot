# 0102: A starter farm, the farm chore and bread (Track E6)

Date: 2026-11-18. Status: accepted. `!farm new` is a typed command (on); the farm chore that harvests, replants and
bakes by itself (`farmFood`) is off by default, since it digs crops and places seeds. Details and numbers:
[../farming.md](../farming.md) "A starter farm" and [../early-game.md](../early-game.md) "A farm".

## Context

Track E1's first kit run found the hunt running out near home, and E2's and E3's left "a farm" as the last early-game
gap: `!farm` works a field that exists, nothing makes one. On a fresh world with the iron kit and no farm, `!get
bread` answered `no way to get bread yet: it needs wheat, which is not gathered, mined, hunted or crafted from
those`, `!get wheat` and `!farm` ran one round of a field that was not there and said `farm: done, nothing left to
harvest or plant`, and the food chore could only hunt. Over 3 game days left alone the hunt still kept the bot fed
(see the tables in early-game.md): food is not short on day 3 near a fresh spawn, but each hunt takes the animals
near home and nothing grows them back.

## Decision

1. **`!farm new [n]`, under `!farm`.** The name: the field it makes is the field `!farm` works and `!farm stop` /
   `!farm status` cover both, so it is a word of the same command rather than a new one (`!plot`, `!till`), and `new`
   reads as what it does (a new farm) next to `!farm`'s radius and `wait`. n is odd, 3 to 9 (default 9): one water
   source moistens farmland up to 4 cells away, so 9 x 9 round one water cell is the largest plot one bucket waters.
2. **The site (skills/farm/plot.ts, pure).** The nearest n x n of grass or dirt (a path, or farmland already) at one
   height round the anchor (home, else the bot) within 24, with air or a plant a hand clears over every cell and the
   cell over that, a full block under the middle (the water stays a source in a one-deep hole), and a floor under
   every rim cell (the fence line). No plot cell, rim included, within 3 of the anchor (the walk home and the bed stay
   clear), never a built block.
3. **The owner's builds are never touched.** The plot may lie inside `protectRadius` of home only when the base is the
   bot's own: no built block (terrain/classify.ts isBuiltBlock) within protectRadius of home but a bed, a crafting
   table, a furnace (what the bot sets down by home) and the fence of its own farm. Otherwise every plot cell lies more
   than protectRadius + 2 from home, and the start line names the count and the nearest block. Built blocks more than
   8 under home do not count: a surface farm touches no cellar, and large ore veins generate raw copper and raw iron
   blocks, which are "built" kinds.
4. **The work (skills/farm/setup.ts), phases a pause stops and a resume goes on with:** grass broken for seeds round
   the plot (the bot walks there first when more than 24 off; within 24, until a seed for every cell without a crop,
   none left or 150 s); the bucket filled at the nearest still water within 48, else 96, when only an empty one is
   carried, the middle dug and the water poured (with no bucket or water the plot stays dry: crops grow, slower); the
   plants on the soil dug (the hoe refuses a covered cell); each cell tilled with the best hoe carried, on a dry plot
   only as many as there are seeds (bare dry farmland turns back to dirt); the farmer's own loop (`!farm`, following
   the field) plants the farmland; a fence on every free rim cell and a gate in the side facing home; the walk home.
   A missing hoe (stone, else wooden) and the fences and gate come from the obtain job (ADR 0098), the hoe before the
   work and the fences after the planting so a short wood trip does not hold the crops back. The fence wood is a kind
   carried that covers the fence, else the commonest logs round the plot, else the kind carried most, else oak; a try
   that ends short gets one more from the wood then carried, mixed when no one kind covers it (posts of different
   woods join; the obtain job's gather counts logs of any kind, so asking it for more of one kind gets nothing). The
   `farm` waypoint marks the middle; the plot's size is read back off the field. Run again it does what is left (1 s
   on a plot set up).
5. **The farm chore (`farmFood`, off; tasks/process/farm-new.ts, PRIORITY.chore).** By day, with no user process and
   the food chore idle, at the bot's own farm within 64: when 16 crops (or a quarter of the crops) are ripe, or the
   food carried is under `foodMin` and the ripe crops and the wheat carried make a loaf, it harvests and replants (the
   farmer's loop), picks up from the cells beside the middle what fell into the water (the farmer's pickup walks for
   the hole and times out) and plants those seeds, and crafts all the wheat into bread, out of the plot first (inside it every cell round the feet is a
   crop or a fence: no cell for a crafting table). 5 minutes before the next look after a run that got nothing.
6. **The food chore prefers the farm.** While the farm can feed the bot now (`canFeed`: the ripe crops and the wheat
   carried make a loaf, or a farm run going) the food chore starts no hunt; it hunts when the farm has nothing to give.
7. **A farmer fix (skills/farm/farmer.ts).** A stand where nothing got done counts as a failed stand (two and it is
   left): a dry 3 x 3 plot's middle reached every cell, the body stood next to the last one and its planting was
   refused before any click, and the loop chose the same stand for ever (`!farm new` stayed in the plant step; the e2e
   case timed out at 300 s).
8. **The plot job's loops always end or yield.** A place refused before any click (`in_body`) resolves at once, and
   the fence step asked for the same cell for ever without yielding (19 minutes of one core on the test server; the
   test's own timeout could not fire). The bot now steps off the line after such a refusal, leaves a cell refused 3
   times, and caps the step at 3 rounds per line cell. A fence or a gate on the line is never a free cell (an open
   gate has no collision box) and holds the line in the site check (a post is not a full block). The middle cell is
   dug up to 3 times (one timed-out dig left a fresh-world plot dry). A pour that does not show at once is looked at
   again for up to 2 s (one read `rejected` went in a second later, and the end line called a wet plot dry). The chore
   is named `farmchore`: `farm` is `!farm`'s process, which other code finds by name.

## Consequences

- Measured on a flat test world (e2e early-farm, 5 cases): a 5 x 5 by home with the kit given 43 to 50 s, 24 of 24
  tilled and planted, the pond 8 off emptied into the middle, 23 fences and the gate; the chore on that plot all
  ripe: 24 harvested and replanted, 8 bread in 34 s (before the walk-out rule: `craft: no free cell next to the bot
  for a crafting table`, 0 bread); a 3 x 3 with no hoe or fences and 40 planks: the stone hoe 3 s, 15 fences and the
  gate 4 s, 19 s in all; planks 3 from home and protectRadius 12: the plot past 14; no seeds: 40 grass broken gave 8.
- On a fresh world (seed 7, the iron kit, 6 setups) `!farm new` 9 took 270 to 321 s: the hoe 35 to 50 s (a log
  trip for the sticks), 150 s of grass for 14 to 29 seeds, the fence 30 to 35 posts and the gate. There was no still
  water within 96, so a plot made with the kit's empty bucket was dry.
- A farm feeds the early bot late. Dry, nothing was ripe after 3 game days; watered, the first wheat came on day 3
  or 4 and then about a loaf a day (BDS grows crops by day only, as the night is slept through). Deaths and hunger
  were the same with and without it: 0 deaths, lowest hunger 15 to 17. The hunt still feeds the bot in the first
  days, and `farmFood` stays off by default. The tables are in 0102-starter-farm.md "Measured".

Not decided here: an animal pen (optional in the brief, not built), carrots or potatoes, a farm away from home,
bone meal for the first crop, and turning `farmFood` on by default.

## Measured

The rules: [../farming.md](../farming.md) "A starter farm"; [../dev/early-game.md](../dev/early-game.md) "The starter
farm".

**Left alone, before.** A fresh normal survival world (seed 7, reset per trial), the bot given the iron kit (the state
`!get kit iron` ends in, 6 cooked beef), home set where it stood and `!bed` set a bed down. Then left alone, one
process a game day, with Hunger II on it all the time (so a day eats about what three days would). The night process
slept through each night. With no farm the commands said:

| Command | Reply |
|---|---|
| `!farm status` | `farm: idle, 0 harvested, 0 planted, 0 bone meal, 0 trips, 0 rounds (no farm process)` |
| `!get bread` | `get bread: no way to get bread yet: it needs wheat, which is not gathered, mined, hunted or crafted from those` |
| `!get wheat`, `!farm` | one pass over a field that is not there: `farm: done, nothing left to harvest or plant` |

3 game days, the hunt only (food points carried at the start and end of each day, the food chore's hunts and kills):

| Trial | Day 1 | Day 2 | Day 3 | Deaths | Lowest hunger |
|---|---|---|---|---|---|
| b1 | 48 -> 24, no hunt | 24 -> 10, 1 hunt, 3 kills | 10 -> 15, 2 hunts, 9 kills | 0 | 15 |
| b3 | 48 -> 24, no hunt | 24 -> 11, 1 hunt, 2 kills | 11 -> 13, 2 hunts, 7 kills | 0 | 16 |

No hunger deaths and no other deaths, and the lowest health was 19. Near a fresh spawn the animals are enough for three
days, so food was not short. The cost was the herd: 12 and 9 animals killed near home, with nothing growing back, and
the hunt walks further each time. (b1 ran on the tree before this decision, b3 on its tree with `farmFood` off; a third
trial was cut on day 2 and is not counted.)

**Setting up on the fresh world.** `!farm new` right after the setup above, the same world each time:

| Run | Time | Site | Seeds | Tilled, planted | Water | Fence |
|---|---|---|---|---|---|---|
| f1 (before the fixes) | 289 s | 60 from home (8 raw copper blocks in a vein 21 to 35 under home made the base "not the bot's own") | 18 from 166 grass | `92 of 80 tilled` (bare dry farmland turned back to dirt and was tilled again), 18 planted | dry: no still water within 48 | none: the oak fence's log trip brought birch, `!gather 8 got nothing` |
| f2 | 310 s | 25 from home | 29 from 180 grass | 29, 29 | dry: none within 96 | none: 12 birch and 5 oak logs, too few of one kind for 35 posts |
| f3 | 315 s | 25 from home | 21 from 176 grass | 21, 21 | dry: none within 96 | none: the same |
| f4 (the fence fix; the kit's bucket full) | 321 s | 25 from home | 21 from 169 grass | 80 (moist farmland stays), 21 | poured | 33 of 35 posts and the gate: the second try `1 fence_gate, 18 oak_fence, 15 birch_fence` |
| f5 (the same) | 270 s | 20 from home | 14 from 207 grass | 14, 14 | dry: the one dig of the middle timed out, `not poured (occupied)` (now tried 3 times) | 30 of 39 and the gate (`1 fence_gate, 30 oak_fence`) |
| f6 (the dig fix; the bucket full) | 321 s | 25 from home | 21 from 164 grass | 79, 21 | poured, but the end line said `water dry`: the place read `rejected` and the water showed a second later (now looked at again for 2 s) | 33 of 35 and the gate (`1 fence_gate, 18 oak_fence, 15 birch_fence`) |

The hoe (a stone one) took 35 to 50 s each time, most of it a log trip for the sticks (the iron kit carries no wood).
The seed step took 150 s, its cap: 1 seed in 8 grass, 14 to 29 seeds for the 80 cells. On this world there is no still
water within 96 blocks of the plot, so every plot with the kit's empty bucket was dry; f4 to f6 were given the bucket
full (as if filled on an earlier trip) to measure a watered plot. The site differs between runs because home does: the
trial sets home where the bot stands after it joins.

**3 days with the farm, dry.** f2 and f3 then ran the three days with `farmFood` on:

| Trial | Day 1 | Day 2 | Day 3 | The crops at the end (stages 0 to 7) |
|---|---|---|---|---|
| f2 | 48 -> 32 | 32 -> 8 | 8 -> 12, 2 hunts, 6 kills | 29: none ripe, the highest at stage 4 |
| f3 | 48 -> 32 | 32 -> 8 | 8 -> 13, 2 hunts, 5 kills | 21: none ripe, one at stage 6 |

(Day 1 was shorter: the setup used part of it. A hunt started at the end of day 2 was cut by the day's end and done on
day 3.) No deaths. After three days most of the wheat was at stage 0 to 2 of 7. The farm chore saw the crops
(`0 of 29 ripe (food short: any start a harvest)`) and left the food to the hunt.

**6 days with the farm, watered.** f4 and f6 ran six days each on their watered plots, `farmFood` on (food points at
the start and end of each day; the hunts; the farm chore's runs, crops harvested and loaves):

| Trial | Day 1 | Day 2 | Day 3 | Day 4 | Day 5 | Day 6 |
|---|---|---|---|---|---|---|
| f4 (one ripe crop started a run when food was short) | 52 -> 36 | 36 -> 12 | 12 -> 17, 2 hunts; none ripe | 17 -> 8, 1 hunt; 3 runs, 3 harvested, 1 loaf | 8 -> 8, 2 hunts; 2 runs, 3 harvested, 1 loaf | 8 -> 17, 2 hunts; 2 runs, 5 harvested, 1 loaf |
| f6 (from day 3: a loaf's worth starts it) | 48 -> 32 | 32 -> 8 | 8 -> 10, 2 hunts; 1 ripe at the end | 10 -> 12, 2 hunts; 2 ripe, no run | 12 -> 12, 2 hunts; 1 run, 6 harvested, 2 loaves | 12 -> 8, 3 hunts; 2 ripe, no run |

No deaths, lowest hunger 16, lowest health 20. The first ripe wheat came on day 3 (f6) or day 4 (f4): after three days
f4's 21 crops stood at stages `[1, 6, 2, 2, 3, 6, 1, 0]` (stage 0 to 7) and after six f6's at
`[1, 1, 1, 2, 4, 5, 5, 2]`. A watered plot gave about one loaf a day from day 4. The hunt still fed the bot: 1 to 3 hunts a day on both sides
of the farm, as without one. The seeds from each harvest go back in, so the field grows (f4: 21 crops to 29 in six
days). With one ripe crop enough while food was short, f4 walked out 7 times in days 4 to 6 for 11 wheat (1 or 2 a run,
`done, 1 harvested, 1 wheat and the bread baked (0 loaves so far)`), and while one crop stood ripe the food chore
waited for it; with a loaf's worth (3) as the start, f6's days 4 to 6 had 1 run, 6 harvested, 2 loaves.

## Open points

- A watered plot still gives its first wheat on day 3 and about a loaf a day on days 4 to 6, so the hunt still feeds
  the early bot; seeds at the set-up (1 in 8 plants, 11 to 28 for 80 cells); a plot site on steep ground (2 of 3
  mountain spawns had no 9 x 9 within 24 of home); bone meal; a pen and breeding; carrots and potatoes; `farmFood` on
  by default. Water and seeds: decision 0105.
- Not proven: `!farm new` on other seeds and biomes (one world, seed 7, with 5 setups on it), on slopes, near water that
  is not still, or with the kit's empty bucket and water within 96 on a fresh world (the far water is unit-tested only);
  the drop pick-up beside the middle on a fresh world; the farm chore over more than three days, replanting the bare
  cells over time, and with a home far from the farm; the mixed fence with three kinds.

## Measured: e2e early-farm

A flat test world (env `CRAFT_BDS_*`). The rules: docs/dev/farming.md "A starter farm".

| Case | Result |
|---|---|
| 5 x 5 by home, a stone hoe, 30 seeds, an empty bucket, 23 fences and a gate carried, a one-block pond 8 off, short grass over the ground | 43 to 50 s: the bucket filled and poured into the middle, 24 of 24 tilled and planted, 23 fences and the gate; again: 1 s, nothing to do |
| the farm chore on that plot, every crop ripe, `farmFood` on | 24 harvested and replanted, 8 bread in 34 s |
| 3 x 3, no hoe and no fences, 40 oak planks and 2 cobblestone | the stone hoe crafted in 3 s, the plot dry (no water near), 15 fences and the gate crafted in 4 s and placed, 19 s in all |
| a planks block 3 from home (not the bot's own), protectRadius 12 | every plot cell more than 14 from home, the planks untouched |
| no seeds carried | 40 grass broken gave 8 seeds, the 8 cells planted, 52 s |

Faults the tests found, each now a rule of docs/dev/farming.md:

- The bread craft inside the fenced plot: `craft: no free cell next to the bot for a crafting table`, 24 wheat and 0
  bread.
- A dry 3 x 3 plot: the loop chose the middle stand for ever; the e2e case hung in the plant step for 300 s.
- On the fresh world: the fence's log trip in a mixed wood brought 12 birch and 5 oak logs, too few of either kind for
  35 posts (16 logs of one kind), and the job ended `!gather 8 got nothing (gather done: 17/8 logs)`; 8
  `raw_copper_block` 21 to 35 under home made the base foreign and pushed the plot 65 blocks out; the hoe's obtain job
  walked 120 blocks for logs, and the seed step then searched the plot's unloaded chunks (`0 grass broken`, the job
  stopped on no seeds); after `!farm new` the bot stood at the plot, 60 blocks from home, until the next chore; one dig
  of the middle cell timed out (`timeout after 19 ticks`), the water was refused (`not poured (occupied)`).
- On a second test server: `!farm new` run again read the plot set up as a new site (the fence posts refused as `rim`)
  and laid out a second plot next to the first (154 s; the chore case then ran on the second plot: 24 harvested, 2
  bread); the fence step spun for 19 minutes of one core; wheat broken next to the middle water fell into it and the
  pickup timed out (`collect r=6: timeout`): 12 wheat and 10 seeds left floating, 13 of 24 cells replanted and 4 bread
  where 8 were due; an open gate read as a free cell made a wood trip for a gate (`!gather 2 got nothing`, 22 s in
  place of 1); the chore first named `farm` was found by the farm-process e2e in place of `!farm`'s process.
