# 0103: The early chain on other ground (Track E5)

Date: 2026-11-18. Status: accepted. Every change is on. None loosens a survival rule: one keeps the bot from digging
the base, one stops it counting coal it may not dig, and three fix replies that stopped a job for nothing. There is
no new setting. Details and numbers are in [../early-game.md](../early-game.md) "Other ground".

## Context

Tracks E1 to E4 measured the early chain on one forest world: `!get kit`, `!get kit iron`, `!get bed` and the night
after. Track E5 ran the same chain on five fresh worlds of other kinds: plains, desert, snowy taiga, mountains and a
river bank. Each run had a fresh world. Five faults stopped the chain before the world did:

- **The iron kit dug the base.** The owner sets home where the stone kit ended, and `!get kit iron` starts with
  `!mine iron_ore 33`.
  - With no iron known, the miner branch mines. The staircase started at the bot's feet, inside `protectRadius` (48)
    of home.
  - The branch host passed no break rules (`{}`), so the staircase dug the base's ground. Every ore it exposed inside
    the base was then refused by the miner (`protected_area`).
  - On fresh plains and desert worlds: 0 of 33 iron in the step's 10 minutes, with 306 and 313 ores refused and the
    walk re-planning round after round.
  - The job then ran into dusk at the open shelter and the bot died to arrows (plains: during the step; desert: in
    the night after).
  - The staircase's hole by the shelter also left cells of the night shell with no floor.
- **Spruce logs carried, planks not found.** On a snowy taiga the stone kit gathered 6 spruce logs, then asked for
  logs again: `get kit: stopped after 161 s, 2 steps: !gather 4 got nothing (gather done: 6/4 logs)`. The iron kit
  and the bed did the same.
  - The craft chain tries six kinds for a tag cell (`#planks`), in this order: the carried kinds (no planks yet), the
    default (oak), then the server's kinds in the server's order.
  - The server knows twelve kinds of planks, and spruce was not among the first six. The chain found no planks it
    could make and named oak logs as missing.
- **Coal inside the base was planned as fuel.** The fuel rule (ADR 0099) picks coal when a coal ore is known within
  24 and a carried pickaxe harvests it.
  - With home set and the bot by the furnace, the coal it saw was inside the base, so the miner refused all of it.
  - On the mountain world, `!get iron_ingot 9` with 9 raw iron and 2 logs went like this:
    - The job mined 1 coal past the base.
    - The smelt of 9 timed out at 8.
    - The job mined 9 more iron ore and a second coal, and smelted again: 7 steps in 366 to 368 s.
  - On the first mountain run, the coal step of the iron kit refused 816 ores and stopped at health 0.7 in a cave.
- **The job's own table was refused in a pit.** The stone kit's mine step ends at the bottom of the pit it dug, and
  the job's table stands in a notch of it.
  - The crafter looks for a table within 4.5 that it can see. "See" means a clear line from the eye to the face it
    would click.
  - The table the crafter had just set down there failed that line. `!craft stone_pickaxe 1 got nothing (no_table)`
    stopped the kit at 98 s on the mountain.
  - In the e2e pit, a second table was set down and also refused.
- **`!gather N` was read as "N more".** With no chest, the gather ends once N logs are carried. The job asked for
  the logs it was short, though.
  - With 2 logs carried and 2 more needed, `!gather 2` ended at once: `!get chest 2: stopped after 1 s ... !gather 2
    got nothing (gather done: 2/2 logs)`.
  - The same happened in the iron kit's table step on the mountain (`gather done: 2/1 logs`).

## Decision

1. **Branch mining starts outside the base (`skills/mine/branch.ts` `leaveBase`, `baseExits`).**
   - The branch host now passes the navigator's own break rules (the base round home included) and the protected
     area.
   - A run that would start within `protectRadius` of home first walks out of the base. It uses the normal nav, with
     a 2-minute limit.
   - The target is a standable surface cell at `protectRadius` + 3 from home. The bot tries the line from home
     through itself first, then 45 degrees either way: three tries at most.
   - The staircase starts there and points away from home.
   - If no cell is reached, the run is skipped and says so: `branch mining iron_ore: inside the base (protectRadius
     48 round home) and no way out of it found`. If a pre-emption (a flee) cuts the walk, the step is retried.
   - Nothing changes outside the base, nor with no home set.
2. **A tag cell tries the kinds a recipe makes from what is carried (`skills/craft/chain.ts` `tagCandidates`).**
   After the carried kinds and before the default, the chain tries each kind whose recipe takes an item carried
   (spruce planks with spruce logs carried), most of that item first. If nothing carried makes one, the order is as
   before.
3. **The miner says why a candidate went (`skills/mine/miner.ts` `goneWhy`).**
   - The composite walk's rescan log names the reason a target dropped out. Examples: the prune's own skip reason
     such as `protected_area`, `air there now`, `not among the 64 nearest`, unreachable, blacklisted, unloaded.
   - It is a log line only. It is how the base refusals above were found.
4. **The fuel rule counts coal outside the base only (`chat/commands-kit.ts` `coalNearOutsideBase`).**
   - A coal ore inside the navigator's protected area does not count as coal near. The test uses the same sphere the
     break rule refuses.
   - The rule then falls through to planks from the logs carried, then logs.
   - With no home set, it is as before.
5. **The job's own table is used where it stands (`skills/craft/crafter.ts` `ownTableInReach`).**
   - If no table within reach can be seen, the crafter uses a table it set down itself (`ownTables`) within
     `TABLE_REACH`, and logs `craft: our table at x y z has no clear line to its face: used as it stands`.
   - The server opened that table when it was clicked right after it was placed, so the line test only refused a
     table already known to work.
   - A table someone else set down still needs the line.
6. **The job asks `!gather` for the total (`skills/items/obtain.ts` `gatherCommand`).**
   - The obtain job's gather command is the logs carried (any wood the gather counts) plus the logs needed, for both
     the log step and the fuel rule's log step.
   - The step list shows that total: `gather 4` with 2 carried gets 2.
   - `!gather` itself is unchanged.

Decisions 4 and 6 are in their own functions in files Track E6 changes too.

## Consequences

- The iron kit's mine step mines outside the base. The walk out costs a few seconds to a minute.
- If the base's edge is water or a cliff on all three tried lines, branch mining is skipped (and said in chat). Before
  this change, the base was dug instead.
- The base's ground is no longer dug by a branch run, so the night shell at a shelter by home stands on the ground
  that was there.
- Kinds other than spruce benefit the same way: any wood the server lists late, and any tag with more than six
  members.
- A smelt by home burns planks where coal sits inside the base. That takes more fuel items (a plank smelts 1.5 items,
  a coal 8), but the base is never mined for coal.
- A table the bot set down behind a corner is clicked without a line. If the server refuses the click, the crafter's
  usual `open_failed` follows.
- Not changed: the protected area itself, the miner's refusals, the obtain job's steps, `!gather` and `!craft` typed
  by an owner.

## Measured

Five kinds of fresh world besides the first forest: plains, a desert (sand to the horizon, the nearest tree 50 blocks
off), a snowy spruce taiga (snow layers, powder snow), mountains (spawn on a slope at 64 to 147 high) and a river bank
(water on three sides). Each run: a freshly generated world, difficulty normal, an empty bot, the owner's commands in
order (`!get kit`, `!home set` and `!shelter set` where the kit ended, `!get kit iron`, `!get bed`), then two nights
alone (the clock run to 12000 and the bot left until 500 of the next day): the first with `nightShell` off, the second
with it on. Two runs a world. The rules: [../dev/early-game.md](../dev/early-game.md) "Other ground".

The fixes went in while the runs went on: plains 1 and desert 1 had none of them; snowy 1 had F1; river 1 and mountain 1
F1 and F2; plains 2, desert 2, snowy 2 and mountain 2 F1 to F3; river 2 all five. Each step's end, deaths with the step,
and the nights:

| World, run | `!get kit` | `!get kit iron` | `!get bed` | night, shell off | night, shell on |
|---|---|---|---|---|---|
| plains 1 | done 161 s | died (arrow) at dusk, 492 s, in the mine step: 0 of 33, the staircase in the base | stopped 538 s: no sheep within 32 after 2 herd walks | 2 deaths (arrows) | 1 death; 2 cells open over the staircase hole |
| plains 2 | done 141 s | died (arrow) by day, 290 s, mining in a cave 124 from home (a zombie, a skeleton, a creeper) | died (arrow) at dusk hunting sheep | 0 | 0; no blocks (lost at the deaths) |
| desert 1 | done 167 s | no end in 30 minutes: two mine steps of 10 minutes, 0 of 33 and 0 of 9 (313 ores refused in the base), then fleeing | stopped 778 s: no sheep within 32 | 1 death (arrow) | 0; 4 cells open over the staircase hole |
| desert 2 | done 144 s | died to a creeper by day, 175 s, in the mine step (struck at it in reach, from 18 health) | died of a fall at 2 health fleeing a skeleton, by day | 2 deaths (a witch, an arrow) | 1 death (arrow); no blocks |
| snowy 1 | stopped 161 s: `!gather 4 got nothing (gather done: 6/4 logs)` (spruce) | the same, at once | the same, at once | 3 deaths (zombies; no weapon) | 2 deaths (arrows); no blocks |
| snowy 2 | died (arrow) by day at the food step, 402 s | the gather step's 10 minutes: paused by flee after flee (skeletons under the spruce) | the same | 0 | 1 death (arrow); the roof cell open (8 blocks placed, none left) |
| mountain 1 | done 232 s | 33 iron in 153 s, the furnace by home, then `!mine coal_ore 4` stopped at health 0.7 (skeletons and creepers in a cave by day); all the coal near was in the base (816 refused) | done 601 s (the kit's hunt had brought the wool) | slept in the bed (night skipped) | walled in, 0 |
| mountain 2 | stopped 96 s: `!craft stone_pickaxe 1 got nothing (no_table)` | the pickaxe crafted, 15 of 33 until it wore out, then `!gather 1 got nothing (gather done: 2/1 logs)` | stopped: no sheep within 32 | 0 (underground at the mine: the shelter unreachable) | 0 (the same) |
| river 1 | done 205 s | 33 iron, the furnace by home, 5 coal; died (arrow) at the furnace 287 s into the smelt of 33, at nightfall | died (arrow) at night | 0 (lowest 0.1) | 2 deaths (arrows); no blocks |
| river 2 | done 215 s | the coal step stopped at health 5 by day | died (arrow) at dusk hunting sheep | 0 | 0; no blocks |

In all: the stone kit done in 7 of 10 (141 to 232 s); the iron kit done in none (4 ended by a death, 2 by low health in
the coal step, 2 by a time limit, 2 by the faults fixed below); a bed in 1 of 10 (no sheep within 32 in 3, a death in
4). Of 25 deaths, 10 came in the steps (4 by day: mining in caves twice, the food step under spruce, a fall while
fleeing; 6 at dusk or night, all arrows) and 15 in the nights alone, 8 with the shell off, 7 with it on. The shell
closed fully in 1 night of 10: no blocks left in 5 (every block is lost at a death), cells over a hole in 2 (the
staircase that dug the base), the roof short of blocks in 1, the bot away from the shelter in 1.

## Measured: the fixes, before and after

Each measured on the world that showed it, a fresh copy per run, before on the code before this decision:

| Fault | Case | Before | After |
|---|---|---|---|
| The staircase dug the base and the ore it opened was refused (F1) | plains, the stone kit given, home where a kit run ended, noon held, `!mine iron_ore 33` | 3 of 3: 0 of 33 at 660 s (no end), 69 blocks dug in the base, 306 ores refused | 3 of 3: 33 of 33 in 309 to 325 s, 0 dug in the base (walked out 51 from home first) |
| the same | plains, home at the spawn | 3 of 3 dug 48 blocks of the base; 33 of 33 in 385 and 422 s, 29 of 33 in 496 s (the pickaxe wore out) | 3 of 3: 33 of 33 in 218 to 259 s, 0 dug in the base |
| Spruce logs carried, no planks found (F2) | snowy, `!get kit` from nothing | 3 of 3 stopped in 133 to 191 s: `!gather 4 got nothing (gather done: 5/4, 9/4, 6/4 logs)` | 3 of 3 done in 316 to 517 s (spruce planks) |
| Coal in the base planned as fuel (F3) | mountains, the stone kit, 9 raw iron and 2 oak logs given, home where a kit run ended, `!get iron_ingot 9` | 3 of 3 done in 366 to 368 s, 7 steps: coal refused in the base, 1 coal found past it, the smelt timed out at 8, 9 more ore mined and 16 ingots made | 3 of 3 done in 95 to 96 s, 4 steps: 8 planks from the logs burned |
| The job's own table refused behind a block (F4) | mountains, `!get kit` from nothing | 1 of 3 stopped at 98 s `!craft stone_pickaxe 1 got nothing (no_table)` (and the chain's mountain 2) | 0 of 6 no_table: 4 done in 179 to 250 s, 2 stopped on food (no animal within 48); the own table used with no line in 1 (`craft: our table at ... has no clear line to its face: used as it stands`) |
| `!gather N` taken as more (F5) | mountains, 2 oak logs and a table carried, `!get chest 2` | 3 of 3 stopped at 1 s: `!gather 2 got nothing (gather done: 2/2 logs)` | 3 of 3 done in 27 to 30 s (`gather 4`, `craft chest 2`) |

e2e (`early-base.test.ts`, a flat test server, before once on the code before, after 3 of 3): the staircase with home
where the bot stands (`protectRadius 8`) dug 18 of 18 blocks in the base, after 0 of 18 and the walk-out line; 6
spruce logs and `!get wooden_pickaxe` `stopped after 1 s: !gather 3 got nothing (gather done: 6/3 logs)`, after done in
3 s with spruce planks; coal ore inside the base and `!get iron_ingot 3` `!mine coal_ore 1 got nothing`, after done in
37 to 38 s on planks; 2 logs carried and `!get chest 2` stopped at 1 s, after done in 27 s; the kit in a one-wide pit
two deep set 2 tables and stopped `!craft stone_axe 1 got nothing (no_table)`, after done in 9 to 10 s with 1 table.

## Open points

From the five worlds, worst first (the arrows by dusk and night, the shell after a death, no sheep near and the flees
in a step went to decisions 0104 and 0112; the night alone on a slope to 0111):

- Hostiles in caves by day: the iron kit's mine step and coal step walk into dark caves; 2 deaths and 2 stops at low
  health came from zombies, skeletons and creepers there in daylight. Desert 2's reflex struck a creeper in reach (from
  18 health) and the blast killed the bot. Decision 0104 measured the creeper case in a tunnel replica (pve.md "A
  creeper in reach"): the strikes kill it (27 of 28, no death), a back-off rule was better in no cell and ships off; the
  fresh world's death was not reproduced.
- The night alone on a slope or underground: the shelter set where the kit ended was unreachable from the mine
  (mountain 2: `shelter unreachable`, three tries, the night spent in the tunnel); a fall while fleeing on the desert's
  dunes killed one bot at 2 health. Decision 0111 found the refusal's cause on plains and in a desert (the body shut in
  where the mine step's own walk left it) and the walk digs out now; the mountain's run was not repeated.
- Seen once: the fuel rule counting coal and logs together burned only the coal, the smelt timed out at 8 of 9 and the
  job mined 9 more ore (fixed for the base case by F3; the mix itself by decision 0112: one kind that covers the batch,
  and the slot fuelled again when it runs dry); a crafting table left standing after `!get bed` on the mountain.
- Not proven: the five worlds at n2 each, one seed a kind (each run a fresh copy of it); the chain's later runs had the
  fixes as they went in, so the per-world table mixes code states. The base walk-out where the base's edge is water,
  lava or a cliff (it tries the line away from home and 45 degrees either way, then gives up and says so; the e2e and
  the plains cases only); the own-table rule with a table someone else set down (it is not used); spruce only among the
  other woods on a real world (other kinds by the recipe rule, unit-tested); a jungle, a swamp, badlands, a cherry
  grove; a home set somewhere other than where the kit ended. Anything on the Realm.
