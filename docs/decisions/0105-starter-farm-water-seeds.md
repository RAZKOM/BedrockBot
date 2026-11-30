# 0105: Water and seeds for the starter farm (Track E8)

Date: 2026-11-19. Status: accepted. `!farm new` (a typed command, on) now finds surface water past 96 and plants
more of its cells; the farm chore's seed top-up digs grass and plants by itself, so it runs only under `farmFood`
(off by default). No new settings. Details and numbers: [../farming.md](../farming.md) "Water for the plot" and "Seeds",
[../early-game.md](../early-game.md) "A farm: water and seeds".

## Context

Track E6 left the plot dry whenever the kit's bucket was empty: on its fresh world every such plot was dry, and the
reply said `no still water within 96`. Measured again from the iron kit with home set, on one normal world with the
spawn moved so that surface water lay at different distances (n3 a spawn): every plot was dry, 9 of 9 that got a site,
393 to 732 s. The cause was not distance. The search took the 6 nearest still sources in a sphere round the bot and
tried them 3 times; on the first spawn those 6 were a cave pool 9 under the plot while the sea lay 17 off, and they
were never reached. On a mountain spawn one try filled the bucket in a cave 45 down, the bot was left 88 off the
middle, the middle's digs were `out of reach` and the end line read `not poured (occupied)`. And 14 to 28 of the 80
cells were planted: the 150 s of grass round the plot gives about 1 seed in 8 (146 to 216 plants broken).

## Decision

1. **Surface water only (skills/farm/water.ts).** A still source counts when nothing over it is water and the cells
   above it are open (air, plants, leaves) for 24 and up to the plot's height plus 8. A cave can be more than 24 high:
   with only the 24 rule a mountain plot at y 85 tried six pools at y 19 to 59 for 9 minutes.
2. **Pools, not cells.** The sources are grouped (within 4 on x and z, 2 on y) and tried nearest first, one try a pool,
   at most 4 before a search and 4 more during it.
3. **Seen water.** With the world cache, a column its map layer remembers with water on top is a candidate up to 256
   from the plot (not loaded now: the walk there decides). The loaded blocks within 160 of the bot are read first-hand.
4. **A bounded search walk.** With nothing known within 256, the bot walks out 96 from the plot along +x, +z, -x, -z,
   32 at a time, and looks again after each step (the server loads the chunks round it). At most 300 s.
5. **Back at the plot, or say so.** The walk back to the middle is tried a second time with a looser goal and twice
   the time when it ends out of reach; still out of reach, the plot is left dry with the water kept, and the reply
   says `water carried, not back at the plot (reason)`. A rerun pours.
6. **The reply says why.** `water poured (filled 17 off)`, `(filled 161 off, seen before)`, `(..., walked N
   looking)`, `water dry (none seen within 256, walked N looking)`, `(K tried, none reached, nearest D off, walked
   N)`, `(no bucket)`, `(not poured (reason))`. A pour answered `rejected` while the water shows within 2 s counts as
   poured and is logged `the pour read rejected; the water showed within N ms`.
7. **Seeds.** Ferns and large ferns count as seed plants (they drop wheat seeds as grass does). From each stand every
   plant in reach is broken before the next walk. With the plants within 24 gone and time left, the step looks out to
   48 (a mountain plot had 11 plants within 24 and planted 2 cells).
8. **The seed top-up (tasks/process/farm-new.ts, under `farmFood`).** With nothing to harvest and 8 or more
   farmland cells bare, the farm chore breaks plants within 40 of the plot for up to 60 s, at most once every 10
   minutes, and the farmer plants them. Seeds carried go in first; no plant is broken then.

## Dropped

- **Filling the bucket when any job passes water.** It touches every walk in the bot for one bucket; the world
  cache already remembers the water those walks saw, and rule 3 uses it.
- **Siting the plot by the water.** The site rules (near home, the owner's builds) stay as they are; the fetch costs
  1 to 3 minutes once.
- **An endless water source at home.** One plot needs one bucket; a second bucket and a second fetch double the trip.
- **A longer seed step.** The rate is about 1.2 plants a second either way; more time on the set-up delays the
  planting the farm needs most, and the top-up spreads the rest over later days.

## Consequences

- The set-up, n3 a side a spawn (0105-starter-farm-water-seeds.md "Measured"): water 36 from the spawn, dry 3 of 3 ->
  wet 3 of 3 (`filled 17 off`, 373 to 459 s against 393 to 431); 145, dry 3 of 3 -> wet 3 of 3 (`filled 161 off`,
  473 and 499 s with the plot-height rule, 886 s before it); 125, wet 2 of 3 from a cave pocket -> wet 3 of 3 from the
  sea 83 off (about 130 s more: the cave pocket is passed over on purpose). A mountain spawn had a site in 1 of 5 runs
  (the site rules are unchanged).
- On a flat test world (e2e, 3 of 3): a pond 117 off filled (dry before), one 222 off remembered and one 236 off
  searched for; none within 256 dry in about 157 s with the reply saying so.
- Six days with the water fetched, n2: every one of the 80 cells planted by day 6 (21 and 29 before, a full bucket
  given and no top-up), the first wheat on day 3 as before, 3 and 5 loaves on days 4 to 6 (2 and 3 before), 0
  deaths, the hunt still on most days. The farm feeds the bot from its second week, not its first; `farmFood` stays
  off.
- The set-up's seeds did not change much: one stand for every plant in reach broke 372 to 394 plants in dense grass
  against 321 (n1 before), and 146 to 216 either way on the fresh world.

## Measured

The rules: [../farming.md](../farming.md) "Water for the plot" and "Seeds"; [../dev/early-game.md](../dev/early-game.md)
"The starter farm".

**Setting up, before and after.** One normal world, a fresh copy per run, the world spawn moved so that the nearest
surface water lies at different distances from it (the bot joins near the spawn and sets home where it stands, so the
plot and its water vary a little within a spawn). The iron kit with its empty bucket, home set, a bed, then `!farm new`
(9 x 9). Three runs a side a spawn; the distance in the first column is from the spawn to the nearest grassy chunk's
water, as surveyed.

| Spawn | Before (the rules of decision 0102) | After |
|---|---|---|
| water 36 off (the sea; a cave pool under the plot) | 3 of 3 dry, `no still water within 96`; 393 to 431 s; 19 to 25 planted | 3 of 3 wet, `filled 17 off`; 373 to 459 s; 25 to 28 planted |
| water 145 off (a plateau at 85 over caves) | 3 of 3 dry: once the bucket filled in a cave 45 under the plot, the bot was left 88 off the middle (3 digs `out of reach`, `not poured (occupied)`); twice `no still water within 96`; 543 to 732 s; 14 to 20 planted | 3 of 3 wet, `filled 161 off`: the first run tried 8 cave pools at 19 to 59 that counted as open (24 cells of air over them) and took 886 s (`seen before, walked 1008 looking`); with the plot-height rule 473 and 499 s; 21 to 27 planted |
| water 125 off (a plot pushed 77 out by a ruin's blocks) | 2 of 3 wet from a pool in a cave pocket 25 off under 15 blocks of rock (one run's pour then failed `occupied`: dry); 561 to 703 s; 17 to 22 planted | 3 of 3 wet, `filled 83 off` at the sea (the cave pocket is left out); 689 to 695 s; 11 to 21 planted |
| water 182 off (a mountain) | 1 of 3 had a site: dry, `no still water within 96`, 2 planted (11 plants within 24), 440 s; 2 of 3 `no 9x9 site ... within 24 of home` | 0 of 2 had a site (the site rules are unchanged) |

No world surveyed had grassy ground farther than about 200 from surface water within 1 400 of its spawn, so the far
cases come from a flat test world (e2e early-farm-water): a pond 236 off found by the search walk in 122 s, none within
256 left dry in 157 s with `none seen within 256, walked 529 looking`. The water step costs 1 to 3 minutes where the
water is near or seen, and the plot is wet. Seeds stayed the limit: 11 to 28 of 80 cells planted at the set-up on either
side (146 to 216 plants broken in the 150 s).

**6 days with the water fetched.** The first spawn above, the bucket filled by the bot (`filled 17 off`), `farmFood`
on, one process a game day as in decision 0102's watered days (whose f4 and f6, given a full bucket and with no seed
top-up, are the before side). Crops on the plot at the end of days 1, 3 and 6 (of 80 cells), and the farm chore's
harvests and loaves on days 4 to 6:

| Trial | Planted at set-up | Day 1 | Day 3 | Day 6 | Days 4 to 6 | Hunts a day | Deaths, lowest hunger |
|---|---|---|---|---|---|---|---|
| f4 (before) | 21 | 21 | 21 | 29 | 7 runs, 11 harvested, 3 loaves | 0 to 2 | 0, 16 |
| f6 (before) | 21 | 21 | 21 | 21 | 1 run, 6 harvested, 2 loaves | 0 to 3 | 0, 16 |
| d1 | 26 | 32 | 50 | 80 | 7 runs, 23 harvested, 5 loaves | 0 to 2 | 0, 14 |
| d2 | 21 | 23 | 50 | 80 | 4 runs, 10 harvested, 3 loaves | 0 to 2 | 0, 13 |

The seed top-up ran once a game day (each day's process is a fresh start, so the 10-minute spacing never bound): 36 to
114 plants broken in its 54 to 65 s for 2 to 13 seeds, and the harvests' seeds went back in, so every cell was planted
by day 6 against 21 to 29 before. The first ripe wheat still came on day 3, and bread stayed about a loaf a day on days
4 to 6 (3 and 5 loaves): the crops planted late were still at stages 0 to 3 on day 6 (`[22, 13, 8, 10, 7, 13, 5, 2]`
and `[6, 12, 10, 15, 14, 9, 9, 5]`). The hunt still ran most days.

## Open points

- Not proven: the water rules on one normal world (four spawns, n3 a side) and a flat test world; water farther than
  about 200 on a real world (none was found within 1 400 of a spawn); the search walk over rough ground; a water trip
  cut by the night and resumed (the rule is the night process's own pre-emption, not run here); the plot-height rule
  where the plot stands below the water; the seed top-up on other worlds (two 6-day trials on one spawn) and with a
  `farmFood` day longer than one process; anything on the Realm.

## Measured: e2e early-farm-water

A flat test world (env `CRAFT_BDS_*`, `E8_CASES`). A 5 x 5 by home, a stone hoe and 30 seeds unless said, an empty
bucket. Before: the rules of decision 0102, recorded with `E8_BEFORE=1` on the tree before this decision (n1). The
rules: docs/dev/farming.md "Water for the plot", "Seeds for the plot".

| Case | Before | After (3 runs) |
|---|---|---|
| a sealed water layer under the plot, a pond 20 off | poured (40 s) | poured, `filled 12 off`, 43 to 44 s |
| one pond 117 off, loaded | dry (38 s) | poured, `filled 117 off`, 80 to 81 s |
| one pond 222 off, remembered by the world cache, not loaded | not run | poured, `filled 222 off, seen before`, 117 to 119 s |
| one pond 236 off, never seen | not run | poured, `filled 236 off, walked 227 looking`, 123 to 124 s |
| no water within 256 | not run | dry, `none seen within 256, walked 530 looking`, 157 to 159 s |
| the pour answered `rejected`, the water in a moment later | poured, nothing logged | poured, `the pour read rejected; the water showed within 500 ms` |
| no seeds, ferns round home, a water bucket | `stopped after 0 s in the seeds step` (no seeds) | 24 of 24 planted, 24 to 27 seeds from 198 to 243 ferns |
| 9 x 9, no seeds, dense short grass, a water bucket | 39 seeds from 321 plants, 53 planted | 42 to 49 seeds from 372 to 394 plants, 50 to 58 planted |
| the farm chore, a watered 5 x 5 with 4 crops and 20 cells bare, grass round it | not run (no top-up before) | 18 to 22 seeds, 18 to 20 planted, the run 80 to 88 s |

On the fresh world of decision 0102 the bucket first looked within 48 and found no water; it then looked within 96
(still none), and this decision's rules replaced both.
