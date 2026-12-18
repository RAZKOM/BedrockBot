# 0099: The iron age from the stone kit (Track E2)

Date: 2026-11-17. Status: accepted. `!furnace`, `!smelt`, `!get iron_ingot`, the iron items through `!get` and `!get
kit iron` are on (commands); `cookFurnace` (a furnace made for the cook step) is on. Details and numbers:
[../early-game.md](../early-game.md) "The iron age".

## Context

After ADR 0098 the bot gets the stone kit from nothing, but nothing past it: `!get iron_pickaxe` was refused (`it
needs iron_ingot`), all food stayed raw (`cook: no furnace or smoker within 32 blocks`), and `!craft furnace` with 8
cobblestone and logs but no table carried ended `craft: made no furnace (no_table)`. Iron gates the bucket (milk, ADR
0096), the shield, iron tools and armour. The cooker (`skills/food/cook.ts`) already drove a furnace's window
(ingredient, fuel, output) for food.

## Decision

1. **The cooker smelts (`skills/food/smelt.ts`).** One table of what a furnace makes of what (raw ores, sand,
   cobblestone, clay, logs to charcoal; food as before), which block takes what (a smoker food only, a blast furnace
   ores only, a furnace both), 200 ticks an item in a furnace. `Cooker.cook` takes the inputs to put in, a limit and
   the furnace kind the input needs; the fuel rule is the cooker's (`planFuel`: coal 8 items, planks and logs 1.5).
2. **A furnace goes where the cooker looks (`skills/food/furnace.ts`).** With a home: the bot walks within 3 of it and
   sets the furnace down next to its feet (the crafting table's spot rule, ADR 0098); without one, next to the bot.
   One that stands there already is used, never a second. `!furnace` does this (crafting it from 8 cobblestone when
   none is carried), `!smelt` first when none stands there.
3. **The bot waits by the furnace.** `!smelt` keeps the window open while the items smelt and takes the output as it
   comes (10 s an item: 33 raw iron is 5.5 minutes). The other choice, walking off to the next step and coming back,
   needs a second trip and a furnace that is not lit by someone else in between; it is not built.
4. **The obtain job smelts (`skills/items/obtain.ts`).** A smelted material is its raw input mined (one `!mine` step
   for all of it), then the furnace (a target of its own: crafted, then `!furnace`), then the fuel, then `!smelt input
   n`. The fuel is the cheapest that is near: what the crafts leave of the fuel carried (no more than is carried now:
   planks the crafts would make from a log are not counted, the furnace may burn that log); then coal when a coal ore
   is known within 24 and a carried pickaxe harvests it (`!mine coal_ore n`); then planks from the logs left (`!craft oak_planks n`: a log is 6 items as
   planks, 1.5 as a log; charcoal is not made: 8 items a log but 10 s in the furnace each); then logs. The fuel for the
   raw food carried comes in the same step; once a furnace stands, raw food is cooked (`!cook`) before the job counts
   its food.
5. **`!get` routes the smelted items to the job.** `!get iron_ingot [n]` (and `gold_ingot`, `copper_ingot`, `glass`)
   is the obtain job's; `!get iron` still mines raw iron. Iron items (`!get iron_pickaxe`, `bucket`, `shield`,
   `iron_sword`, the armour) chain through it; a pickaxe tier needs the one below (an iron pickaxe from nothing:
   wooden, stone, iron).
6. **`!get kit iron` (`iron kit`).** An iron pickaxe, an iron sword, a shield, a bucket (9 ingots), the four armour
   pieces (24 more) as soft targets, 16 cobblestone kept, 6 food. The job asks for the ore of every target in one mine
   step; when that step comes back short, each soft target the iron carried no longer covers is dropped and the end
   line says which and why (`; short: iron_chestplate, iron_leggings, iron_helmet (!mine iron_ore 33 got 13)`). A mine
   step for soft targets that reaches the 10-minute step limit ends with what it got instead of stopping the job. A
   food step that gets nothing ends the iron kit done with the food short even with none carried (the stone kit's food
   is eaten during the mine and the smelt).
7. **Worn counts as carried.** Armour worn and the shield in the offhand count for the targets and for a step's gain:
   the armour pass (docs/survival.md) puts the armour on, and the shield goes to the offhand, right after the craft.
8. **A 3 x 3 craft with all its materials but no table carried or near chains the table** (`!craft`, so the job too).
   When no cell round the feet is free or clearable (a one-wide tunnel whose open cell the furnace took), the table
   goes into a dug wall cell: a side cell of natural stone or soil a carried tool harvests, not built, a full top under
   it, nothing falling or liquid over it, no liquid next to it.
9. **`cookFurnace` (on).** `!cook`, and the food hunt when the bot is within 64 of home or has no home, set a furnace
   down when raw food waits and none stands near: one carried, or crafted from 8 cobblestone (the hunt keeps the 16
   the night shell needs; `!cook` uses any).
10. **A paused smelt goes back to its furnace.** A flee or a guard fight closes the window with the input in the
    furnace; the resume opens that furnace first, even with nothing left to put in, waits out what is in it and takes
    the output. The limit counts what was put in, not only what came out.
11. **A timed-out ore takes its vein with it.** A mine goto that times out with no segment skips, for the run, the
    same ores touching the closest one (they are as unreachable as it; measured: 8 of a 10-minute step lost to one
    vein).

## Consequences

- From the stone kit the bot reaches iron tools, a shield, a bucket and the armour the ore allows with one command;
  the numbers on a fresh world are in the doc (10 runs: 3 of the last 7 done, 4 with every hard target, 2 deaths,
  one at the furnace at dusk, one in a shaft in the mine step).
- The furnace stays standing where it was set down (near home it is the home's furnace from then on). Without a home
  a furnace is set down wherever the job smelts, and a later job with a home does not find it.
- The bot stands by the furnace for the whole smelt; a hostile near during it is the guard's (the smelt is a user
  process at priority 40 and resumes).
- Mining iron is the existing `!mine` (ADR 0005 and docs/mining.md: buried ore is found by the scan, branch mining
  when none is found); nothing digs down in a new way. The table's wall cell (decision 8) is one block dug sideways
  at the feet's height, only when no other cell fits, never under the bot; it ships on with `!craft` (a command).
- Not covered: smelting while doing something else, blast furnaces and smokers made by the bot, charcoal, a second
  furnace for speed, diamonds (the job would plan them: `pickaxeFor('diamond_ore')` is now the iron pickaxe, untested).

## Measured

A fresh default world from one seed at normal difficulty (BDS 1.26.60.6), a new copy each run; an empty bot and the
owner's two commands, `!get kit` then `!get kit iron`; no home set, so the furnace stood where the bot smelted. The
rules: [../dev/early-game.md](../dev/early-game.md) "The iron age".

`!get kit` (the stone kit): 10 of 10 done, 123 to 189 s, 7 to 9 steps.

`!get kit iron`, from the stone kit, 10 runs (runs 1 to 3 before the fixes below; runs 4 to 10 with all but the last
two):

| Run | End | Time | Steps | Worn | Deaths |
|---|---|---|---|---|---|
| 1 | stopped: `!craft shield 1 got nothing` (the shield in the offhand not counted; fixed) | 580 s | 8 | none | 0 |
| 2 | stopped: `!craft iron_pickaxe 1 got nothing` (no table cell in the tunnel; the mine step lost 8 minutes to one vein; both fixed) | 774 s | 9 | none | 0 |
| 3 | stopped: `!smelt raw_iron 33 got nothing` (a flee at the furnace; fixed) | 450 s | 5 | none | 0 |
| 4 | done, everything, 7 raw food cooked | 838 s | 16 | all four, the shield | 0 |
| 5 | every iron item made and worn; stopped: `!food 6 got nothing` with none carried (the soft food rule, after this run) | 857 s | 14 | all four, the shield | 0 |
| 6 | done, everything | 1046 s | 18 | all four, the shield | 0 |
| 7 | done; `short: iron_helmet (!mine iron_ore 33 got 30)` (the stone pickaxe wore out); `food 5 of 6` | 712 s | 15 | three, the shield | 0 |
| 8 | stopped: `!mine coal_ore 2 got nothing` (both pickaxes worn out; the coal rule, after this run) | 249 s | 7 | none | 0 |
| 9 | stopped: `!smelt raw_iron 33 got nothing (smelt: interrupted)`: died at the furnace at dusk, 3 minutes into the smelt (two skeleton arrows, a witch's poison, a creeper; the flee ran, poisoned at 1 health) | 579 s | 5 | none | 1 |
| 10 | stopped: `!mine iron_ore 33 got nothing`: died in the mine step by day at 15 of 33, pillaring up a one-wide shaft with a zombie hitting from its top (20 to 0 in 6 s, no flee) | 206 s | 1 | none | 1 |

Of runs 4 to 10, 3 ended done (4, 6, 7) and 4 made every hard target (with run 5); runs 5 and 8 stopped where the last
two rules now go on (unit-tested, not rerun on the fresh world). Deaths: 2 in 10 runs, both in the iron kit's own
steps, the bot in one place (at the furnace, in a shaft).

Each step, over runs 4 to 10 where it ran:

| Step | Runs | Time | Result |
|---|---|---|---|
| `!mine iron_ore 33` | 7 | 207 to 411 s | 33 of 33 in 5; 30 (the pickaxe wore out) in 1; a death at 15 in 1 |
| `!craft furnace 1` (the table chained) | 6 | 2.8 to 3.4 s | crafted; a second furnace in run 8 (6.4 s) after the bot had walked off from the first, no home set |
| `!mine stone 3` to `7` (the kit keeps 16 cobblestone) | 2 | 21 to 22 s | done |
| `!furnace` | 6 | 1.3 s | placed next to the bot |
| `!mine coal_ore 4` or `5` | 6 | 17 to 50 s | done in 5; 3 of 5 in 1 (the pickaxes wore out) |
| `!smelt raw_iron 33` | 3 | 331.5 to 331.7 s | 33 ingots, 5 coal; 28 in 281.6 s (run 7); a death 186 s in (run 9) |
| `!craft iron_pickaxe`, `iron_sword`, `shield`, `bucket`, the armour | 4 | 2.8 to 6.9 s each | crafted; the armour worn and the shield moved to the offhand right after |
| `!cook` (after `!mine coal_ore 1` in 2 runs) | 3 | 13 to 73 s | 1 to 7 items cooked |
| `!food` | 4 | 6 to 110 s | 0 to 15 items (the kit's food was eaten during the mine and the smelt) |

What the time goes to: the mine step (3.5 to 7 minutes for 33 ore, found by the scan and tunnelled to) and the smelt
(5.5 minutes for 33, standing at the furnace); a craft is 3 to 7 s, the furnace 1.3 s to set down. The world starts at
sunrise and the stone kit and the mine step take about 10 minutes, so the smelt fell at dusk or by night in every run:
in run 3 a creeper and a skeleton took the bot to 6 health at the furnace, in run 9 it died there.

## Measured: the faults found on the way

- `!craft furnace` with no table: `craft: made no furnace (no_table)` with every material carried; the chain now
  crafts the table first.
- The smelt burned the logs the crafts needed: the fuel rule counted the planks a log would make, the furnace burned the
  log and the next craft's `!gather 1` found no tree. Now only what is carried counts, and the planner crafts the
  planks before the smelt.
- No cell for the table in a tunnel: after the furnace took the one open cell of a one-wide tunnel, `craft: no free
  cell next to the bot for a crafting table`, then `get kit iron: stopped after 774 s, 9 steps: !craft iron_pickaxe 1
  got nothing`. With the wall cell rule, in e2e (a one-wide stone tunnel, the furnace in its open cell) `!craft
  iron_pickaxe` dug a side cell and crafted in 5.6 to 6.3 s.
- A whole vein lost to timeouts: the next 3 ores of a timed-out ore's vein timed out the same way, 8 of the step's 10
  minutes, and the step ended with 13 of 33. In runs 4 to 10 no goto timed out that way, so the vein rule did not fire;
  the after is the unit test and the mine e2e passing as before.
- A flee during the smelt lost it: a creeper and a skeleton took the bot from 20 to 6 by the furnace; the flee closed
  the furnace 78 s into the smelt of 33, all of them in the furnace and none taken out; the smelt resumed with nothing
  carried and ended `smelted nothing`, the job `stopped after 450 s, 5 steps: !smelt raw_iron 33 got nothing`. The
  smelt now goes back to its furnace.
- Coal with no pickaxe: `get kit iron: stopped after 249 s, 7 steps: !mine coal_ore 2 got nothing (mine coal_ore:
  stopped at 0/2, no tool in the inventory harvests coal_ore)`. Coal is now the fuel only while a carried pickaxe
  harvests it (unit-tested; not seen again on the fresh world).
- The shield in the offhand: `get kit iron: stopped after 580 s, 8 steps: !craft shield 1 got nothing`. With worn items
  counted, the same case in e2e ends done (272 to 274 s, the boots worn, the shield in the offhand).
- The food with none carried: `get kit iron: stopped after 857 s, 14 steps: !food 6 got nothing (food: 0/6 items,
  nothing left to hunt within 48 blocks)` with every iron item made and worn; the food is now soft in the iron kit.

## Open points

- All the armour: the iron kit wears what the ore allows (24 ingots for the four pieces after the 9 the tools, the
  shield and the bucket take); a short mine step leaves the chestplate, leggings and helmet off. More iron needs a
  second mine trip, which the job does not make; leather is slow (a tunic is 8, a day's hunt gave 0 or 1).
- The smelt stands 5.5 minutes in the open when no home or shelter is set and `smeltShell` is off (decision 0100).
- Not proven: gold, copper, sand and the blast furnace (unit tests only); a furnace someone else uses during the smelt;
  a home whose furnace spot cannot be reached; the iron kit on other seeds and biomes (decision 0103 ran five); diamonds
  (the planner would plan them: `pickaxeFor('diamond_ore')` is the iron pickaxe). Anything on the Realm.

## Addendum (2026-12-14): the blast furnace and the smoker that stand at home (Track SB1)

A blast furnace smelts raw metal and ore, a smoker cooks food, in 100 ticks an item against a furnace's 200, for the
same experience an item and the same items a fuel. The cooker never opened a blast furnace (it was no cooker to it),
took the nearest food cooker (the furnace before a smoker a block farther), and a smelt went to the furnace it found.

1. **The fastest cooker that takes the input first** (`cookerOrder`): a blast furnace before a furnace for ores and
   raw metal, a smoker before a furnace for food, then the nearest; the furnace a smelt set down or found goes before
   the cookers no faster than it. A run starts with the input the fastest cooker near takes; once that cooker has done
   all it takes, the rest goes on to the next that takes it (raw iron in the blast furnace, then the sand in the
   furnace). One cooker at a time: the cooker never splits a run over several cookers at once, and this track does not
   add it.
2. **A cooker holding another's input** is passed over for the next that takes the run's input (before: the run ended
   `furnace_busy`).
3. **Not made.** The bot does not craft or place a blast furnace or smoker: withdrawing the materials from the chests
   at home, crafting at a table and placing next to the home's furnace in a cell nobody built on, with its own trigger,
   is more than a small step. Charcoal is not made either: when the coal runs out the cooker burns logs and planks at
   once (`planFuel`); charcoal first costs 10 s a log in a furnace (a blast furnace takes no logs) and a second batch
   of a different input before the one asked for. It saves logs, not time.

Measured on BDS 1.26.65.1 (bds-home, e2e smelt-fast, a blast furnace and a smoker either side of the home furnace,
the furnace the nearest): `!smelt` of 32 raw iron 321.7 s in the furnace before, 162.5 s in the blast furnace after
(4 coal both); `!cook` of 16 beef 161.5 s in the furnace before, 81.4 s in the smoker after (2 coal both). The blast
furnace's input is `blast_furnace_ingredient`, its fuel and output the furnace's. Unit sb1.test.ts (10 of 13 fail on
the base source; the other 3 guard what stays: a limit across two cookers, no fast cooker, no food in a blast furnace).

## Addendum (2026-12-14): never the owner's machine, never the owner's things (Track SB2)

On a Realm (RC24) the bot's first smelt after SB1 went to the owner's automatic smelter: a blast furnace with hoppers
under it took the 16 raw iron's ingots away while the run waited 81 s for an output that never came, and the owner's
lava bucket in its fuel slot was burned to an empty bucket.

1. **No cooker that is part of a machine** (`cookerMachine`, skills/food/finder.ts): a furnace, smoker or blast furnace
   with a hopper over or under it, a hopper beside it pointing into it, a hopper minecart within 2 blocks or redstone
   (dust, a repeater, a comparator, a lever, a redstone block) on one of its faces is never found as a cooker: not by
   `!smelt`, `!cook`, the mend chore or the offers' rates (`fastCookers`). The rule covers plain furnaces too: the cooker
   used plain furnaces and smokers before SB1, and a hopper under a furnace drains it all the same. A hopper beside it
   pointing elsewhere (a chest's) is no machine of the cooker.
2. **Only what the bot put there.** A cooker holding an input, fuel or output the bot did not put there is closed again
   and the next one tried; with none left the run ends `furnace_busy` (`the furnaces there hold things that are not
   mine`). What the bot put in is remembered per cooker until it closes that cooker empty; the furnace of an interrupted
   run is its own. Before, the cooker took any output it found and lit its batch on any fuel there.
3. **The input that leaves by itself** (what a hopper or cart out of sight does): the batch's items in the cooker, with
   what was taken, stay as many while it smelts; fewer, and the rest comes back, the run says `the input left the blast
   furnace at x y z: something pulls from it (1 raw_iron gone)` and leaves that cooker alone until a restart. What is
   still carried goes on to the next cooker that takes it.

Measured on BDS (bds-home, e2e smelt-machine: the home furnace and a blast furnace 3 blocks off, `!smelt` of 8 raw iron
with 1 coal; the SB1 source ran the same file with SB2_BEFORE=1): a hopper under the blast furnace (and one over it),
before `smelted nothing in the blast_furnace` in 41 s, the 8 ingots in the hopper, the mend's fast cookers `ores: true`;
after the plain furnace, `smelted 8 iron_ingot in the furnace` in 81 s, the hopper empty, the blast furnace untouched,
fast cookers `ores: false`. The owner's lava bucket in a blast furnace's fuel slot, before the bot smelted on it (41 s,
its own coal unburned) and left an empty bucket; after the plain furnace in 81 s, the lava bucket still in the fuel
slot. SB1's smelt-fast on the SB2 source, a plain blast furnace and smoker: 32 raw iron in the blast furnace 161.9 s,
16 beef in the smoker 81.4 s, still half a furnace's. Unit sb2.test.ts (the cooker cases fail on the SB1 source but
the bot's own interrupted run, a guard).

## Addendum (2026-12-18): a smelt split across the bot's own cookers (Track SM2)

The owner's `!smelt` runs took a median of 160 s and a p90 of 583 s; 5 of 9 were stopped by the owner. The cause was
one furnace at 10 s an item. The home's blast furnaces are the owner's hopper smelter and stay off-limits (the
addendum above), so the speed comes from cookers the bot sets down itself.

1. **More than 8 items are split** across up to `smeltCookers` (4) cookers, one per 8 items (64 raw iron: 4 of 16). 8
   or fewer go into the one furnace where the cooker looks, as before.
2. **Only cookers the bot set down.** Its remembered standing ones near home (not part of a machine) and new ones; a
   furnace, smoker or blast furnace someone else set down is never one of a split's.
3. **The fastest kind it can make**: blast furnaces for raw metal and ore, smokers for food, when the carried materials
   make all of them (a blast furnace: 5 iron ingots, 3 smooth stone and a furnace; a smoker: 4 logs and a furnace);
   else furnaces (8 cobblestone each, the night shell's 16 kept). Only with a pickaxe carried to pick them up.
4. **Where**: round one stand within 10 blocks of home, never beside the feet, no container, cooker or machine part of
   the owner's within 2 blocks, no built block beside or over the cell, outside a build's box.
5. **Fuel shares**: each cooker its share's fuel; the most cookers whose shares the fuel covers (even shares, then in
   whole coals, then fewer cookers).
6. **Picked up at the end** (the fuel left in a cooker taken back first), unless `smelterKeep` keeps them standing as
   the bot's smelter; one still holding something stays.

`!smelt` also takes raw food (`!smelt beef 32`: smokers). A split waits in no smelt shell.

Measured on BDS (e2e `smelt-parallel`, from the command to the end line): `!smelt iron 64` 642 s in one furnace, 184 s
in 4 crafted furnaces, 110 s in 4 crafted blast furnaces; `!smelt beef 32` 73 s in 4 smokers against `!cook`'s 322 s;
8 items 82 s in one furnace as before. Details in docs/build.md "A split smelt (Track SM2)".

## Addendum (2026-12-18): the split never closes a way, takes the home's materials, and says why not (Track RF37)

Realm check 36 found the split smelt's spot in a 1-wide tunnel 81 blocks' walk from home with a furnace at each end
(the bot shut in), a `!smelt raw_iron 64` with the 16 cobblestone the bot normally carries smelted in one furnace for
615 s with no reason given and that furnace left standing beside the ender chest, the home chore's unload storing a
smelt's input as it started, and an end line naming a furnace that had dropped out.

1. **The spot is the nearest by walk from home**, and a cooker is kept only when, with it set down, the stand still
   walks home and to within reach of every other cooker of the run and no cell a walk near the stand passes is taken.
   The rings by distance of item 4 above are gone.
2. **At home the materials the carried ones lack come from the home chests** (loose stacks; never a machine's chest, a
   shulker box or a kind a running build keeps).
3. **One furnace says why** in the start line (`(one furnace: too little cobblestone for 4 furnaces (...))`), and a
   furnace the bot sets down for a one-furnace smelt is placed by the same rules and picked up after it.
4. **A running smelt's items are its own**: the unload never stores them, also mid-deposit.
5. **The end line counts the cookers that smelted**; one out of the run is said apart.
