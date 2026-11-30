# 0104: A job at dusk, the shell's blocks, a creeper in reach, the end line (Track E7)

Date: 2026-11-19. Status: accepted. One setting is on (`jobDusk`: a `!get` job waits out the night where the night
rule already takes the bot, or where the job itself can shelter, and works on where there is nowhere). One is off
(`shellBlocks`: it digs the ground). One code switch is off (`creeperReach`: measured, better in no cell). The end
line's change has no switch. No survival rule is loosened. Details and numbers: [../early-game.md](../early-game.md)
"Dusk, the shell's blocks, the end line" and [../pve.md](../pve.md) "A creeper in reach".

## Context

Track E5 ran the early chain on five fresh worlds (ADR 0103). The iron kit finished in none of 10 runs, and 19 of 25
deaths were arrows:

- **A job does not stop at dusk.** 6 deaths came in a step that ran into the evening. With a shelter set the night
  rule takes the bot there and holds it, with the step paused under it; the step's 10 minutes run on, and the job
  ends in the night (`stopped`) or with the bot (`stopped by a death`). With no shelter set the job works through the
  night on the surface.
- **The night shell had no blocks.** The shell (ADR 0098) needs 10 throwaway blocks. In 5 of 10 nights there were
  none: a death drops them all, and nothing gets them back.
- **A creeper in reach.** One death by day in a mine step: the reflex struck a creeper next to the bot and the blast
  killed it from 18 health.
- **An end line was lost.** A job's `stopped` line came in the same second as its last step's reply with the chat
  rate limit full: the owner saw neither.

## Decision

1. **A job's step ends at the night rule's dusk (`jobDusk`, on; `chat/commands-kit.ts`, `chat/kit-night.ts`).**
   - While a step that walks or waits runs (a mine, a gather, a hunt, the food step, a smelt, a cook, a walk to a
     herd), the job looks at the clock with its other checks. At the night rule's own dusk (12000) it ends the step.
     Crafts, the furnace and the bed are short and run on; the pause then comes before the next step.
   - The job keeps its targets, steps, notes and caps. A step ended this way caps nothing and is no dead end.
   - It says where the night is spent and waits until the night is over and the night process has let go (asleep, the
     shell's dawn wait): `get kit iron: paused for the night at step 6 (mine iron_ore 33: 15 of 33), at the shelter
     10 64 3; resuming at dawn`.
   - At dawn it takes the output of a smelt the dusk ended (the furnace smelted on; Track E4's collect), says `get kit
     iron: dawn: going on (paused at !mine iron_ore 33)`, and plans again from what is carried. The end line carries
     `paused for N nights`.
   - A job started by night runs on and pauses at the next dusk. A death or the owner ends the wait as they end a
     step.
2. **Where the night is spent (`shelterPlan`).** In this order:
   - a bed where the night rule sleeps (`autoSleep`);
   - the shelter; home when no shelter is set (the night rule's shelter is set to home for the night and put back at
     dawn). The night shell walls in there when `nightShell` is on, as it does for an idle bot;
   - with neither: the nearest enclosed spot the bot can walk to (`enclosedSpot`: a floor, a roof that is no tree
     within 6, at most 2 of the 8 cells round the body open; found by a flood over standable cells from the feet, so
     a pocket behind rock is never chosen), else where it stands when the night shell will wall in there (`nightShell`
     on, its blocks carried, the open sky over it);
   - else nowhere: the job works on tonight, as it did before, and says so at its end (`worked through a night
     (nowhere to shelter)`). Standing still in the open or in a cave is no safer than working.
   - When the night rule gives the walk up (3 tries), the plan is made once more from where the bot stands; with
     nowhere there either, the pause ends and the job goes on.
   - The step the job ends cancels the walk the night rule had just begun. That try does not count
     (`NightSafety.retryNow`): measured, it cost `shelter unreachable (interrupted), attempt 1/3` and 60 s in the open.
3. **A shell over a hole opens by a step up (`shellStepOut`, `tasks/night-shell.ts`).** The night shell opens a
   side at dawn only where both of its cells are its own. A body in a hole has a wall that was there at the feet on
   every side, so only one head cell was dug and the body stood under its own roof: inside the base (never dug) it
   could not leave, and a job that had waited there stopped at dawn. When no side opens at the feet, the shell now
   digs the head cell of a side, its roof and its block over that side's head cell (its own blocks only) and the body
   steps up.
4. **The shell's blocks (`shellBlocks`, off; `skills/survival/shell-blocks.ts`, `tasks/shell-refill.ts`).**
   - The reserve is the shell's own count on open ground: 10 (9 cells and the roof's support), of the kinds the shell
     places.
   - Short of it, the bot digs the shortfall near itself: dirt kinds by hand, stone kinds with a pickaxe the worn-tool
     rule allows. A cell qualifies when its top is open, it is not under or next to the feet, no liquid touches it, it
     is no built block and it lies outside the base (the navigator's protected area round home).
   - Inside the base nothing is dug: the bot walks out by branch mining's ways out (ADR 0103) and digs there.
   - A job digs before dusk (from 1200 ticks before it, once a day, ending its step), first after a death it goes on
     from, and before its end line (`dug the night shell's blocks`, or `the night shell N blocks short`).
   - The blocks chore (`blockschore`, the chores' priority) digs by day when nothing else runs and no hostile is
     within 16: after a respawn (before the walk home), and the morning after a death in the night. A refill that
     ends short waits 5 minutes.
   - Nothing is dug within 4 of the night rule's shelter (the shell needs its floor: a hole dug beside the shelter
     left 2 of its cells open), and the floor of a hole is never dug (holes stay one deep).
   - It is off because it digs holes in the ground on its own.
5. **A creeper in reach (`PveRules.creeperReach`, off).** The reflex's strikes stay as they are, and the back-off that
   was built ships off: ADR 0079 decisions 70 and 71.
6. **The end line is kept (`Chat.sayKept`).** A job's end line that finds the rate limit full, or the bot not
   spawned, is kept (4 lines at most, 2 minutes each) and sent as soon as a slot frees, in order. Every other reply
   is dropped as before.

## Consequences

- Measured on three fresh worlds, two runs a side, dusk in the job's first mine step (early-game.md): deaths at dusk
  and in the night during the job 2 of 6 before (arrows at the open shelter) and 0 of 6 with `jobDusk`, `nightShell`
  and `shellBlocks` on; lowest health of that night 0, 4, 9, 0, 20, 3 against 20, 20, 16, 20, 20, 10; the job went on
  at dawn in 6 of 6. The shell closed fully in 2 of 6 nights before and 7 of 12 after. 2 of the 6 after-runs lost the
  bot in the first minutes of the next day, on the way back to the mine (an arrow, a witch); none before.
- What still keeps a shell open is terrain, not blocks: a side with nothing to place against (a river bank, 6 of 6
  nights there) and the cell over the job's own crafting table.
- With a shelter, a home or a bed, a `!get` job that reaches dusk goes on the next morning instead of ending in the
  night. The body does at night what the night rule already did with it; with home only (no shelter) the bot now
  walks home at dusk during a job.
- `jobDusk` alone does not keep arrows off a bot at an open shelter. That takes the night shell (`nightShell`, off)
  and its blocks (`shellBlocks`, off): measured together in early-game.md.
- A job that runs over several days carries its state across the nights; `!get status` says `paused for the night`.
- With `shellBlocks` on the bot leaves one-deep holes outside the base, 10 a refill at most.
- Not changed: the night rule, the night shell's rules, the reflex, the flight on foot, `!gather` / `!mine` typed by
  an owner (they are paused under the night rule as before).

## Measured: a creeper in reach

The rule and the replica: [../dev/pve.md](../dev/pve.md) "A creeper in reach" (`test/e2e/early-creeper.test.ts`, the
flat world, a stone block 21 x 5 x 4 with a tunnel one wide and two high, 16 iron ore in its wall, the early kit, no
armour, guard off, difficulty normal). The code as it was (rule off), 5 runs a cell:

| cell | deaths | damage a run | blasts | creepers killed | strikes | the fuse: times lit, longest (ticks) |
|---|---|---|---|---|---|---|
| the creeper walks in from 8 | 0 | 2.8, 0, 0, 0, 0 | 1 | 4 of 5 | 5 (3 in the run with the blast) | 2 to 3; 19, 21, 22, 28, 31 |
| the creeper appears 2 off | 0 | 0 in all | 0 | 5 of 5 | 5 | 3; 21 to 24 |
| a wooden pickaxe, no sword (`!mine stone 16`, the bot stays in the tunnel) | 0 | 0 in all | 0 | 5 of 5 | 7 | never lit |

With 13 earlier runs of the first two cells (no fuse count): 28 runs, no death, one blast (2.8 damage, the creeper knocked
back to about 5 blocks when it went off), 27 creepers killed in 4.6 to 6.8 s.

The same cells with `creeperReach` on, 5 runs each:

| cell | deaths | damage a run | blasts | creepers killed | flights a run | the fuse's longest (ticks) | the run |
|---|---|---|---|---|---|---|---|
| walks in from 8 | 0 | 15.4, 0, 0, 0, 0 | 1 | 4 of 5 | 1 | 14, 21, 23, 25, 31 | 5.7 to 11.7 s |
| appears 2 off | 0 | 0 in all | 0 | 2 of 5 | 1 | 22 to 28 | 3 of 5 ran the case's 45 s with the creeper alive (all 16 ore mined) |
| wooden pickaxe, no sword | 0 | 0 in all | 0 | 5 of 5 (struck as it followed) | 2 | never lit | 19.2 to 20.7 s against 5.7 to 6.2 |

Better in no cell; its one blast hit at 15.4 (health 20 to 4.6) against 2.8 without it.

## Measured: dusk and the shell's blocks on fresh worlds

Three of decision 0103's worlds (plains, the desert, the river bank), a fresh copy for every run, difficulty normal, the
bot alone, n2 a world a side. A run: the stone kit given at the spawn (a table, a stone sword, pickaxe and axe, 16
cobblestone, 6 bread, 16 logs), the clock set to 10000, `!home set` and `!shelter set` where the bot stands (open
ground), `!get kit iron`. Dusk comes about 100 s into the job, in its first mine step (branch mining, 51 blocks from
home). The run watches the job, or the bot alone once the job has ended, through the night to 2000 of the next day
(800 s), then stops the job and sets the clock to dusk again for a second night alone with `nightShell` on. "Before" is
the code before this decision with its defaults (`nightShell` off in the first night). "After" has `jobDusk` and
`nightShell` on from the start and `shellBlocks` on once home is set. The rules:
[../dev/early-game.md](../dev/early-game.md) "Dusk, the shell's blocks, the end line".

| World, run | Night 1, in the job | Lowest health in night 1 | The morning after | Night 2, alone, the shell |
|---|---|---|---|---|
| plains, before 1 | the step waits at the shelter under the night rule (inside 151 s after dusk: 2 tries at the walk failed first); **died (arrow)** at 21098, `stopped by a death (arrow) after 543 s` | 0 | - | walled in (10), 0 deaths |
| plains, before 2 | waits at the shelter (inside 88 s after dusk: a try failed first) | 4 | the step goes on; running at the end | 1 cell open: the cell over the job's crafting table by the shelter; 0 deaths |
| desert, before 1 | waits at the shelter (32 s) | 9 | goes on; `stopped after 777 s: !furnace got nothing (the walk home failed (unreachable))` | walled in (10), 0 deaths, lowest 11 |
| desert, before 2 | waits at the shelter (32 s); **died (arrow)** at 21990, `stopped by a death` | 0 | - | `0 throwaway blocks for 10 open cells; standing in the open`; 1 death (a mob), lowest 4 |
| river, before 1 | waits at the shelter (43 s) | 20 | goes on; `stopped after 748 s: !craft furnace 1 got nothing (request_failed status 49)` | 2 cells open (one side); 0 deaths, lowest 12 |
| river, before 2 | waits at the shelter (43 s) | 3 | goes on; running at the end | 2 cells open; 0 deaths, lowest 16 |
| plains, after 1 | `paused ... at step 1 (mine iron_ore 33: 4 of 33)`; inside 13 s, walled in (10) | 20 | `dawn: going on` 92 s after dawn (the shell's wait for the hostiles near); `stopped after 750 s: !mine iron_ore 5 got nothing (health low)`; died to a witch's potion at 1799 | 2 cells open for lack of blocks (the death came 17 s before the clock was set to dusk; the chore dug 10 the next morning, outside the base); 0 deaths, lowest 17 |
| plains, after 2 | paused (4 of 33); the shelter out of reach from the mine's staircase (3 tries, 2 minutes), then `walled in where it stands` in the staircase (1 block) | 20 | going on 84 s after dawn; running at the end | walled in (10), 0 deaths |
| desert, after 1 | paused (0 of 33); inside 34 s, walled in (10) | 16 | going on 75 s after dawn; running at the end | walled in (the 2 of the opened side), 0 deaths |
| desert, after 2 | paused; inside 32 s, walled in (10) | 20 | going on 92 s after dawn; running at the end | walled in (2), 0 deaths, lowest 16 |
| river, after 1 | paused; inside 42 s, 2 cells open | 20 | going on 2 s after dawn; running at the end | 2 cells open; 0 deaths, lowest 17 |
| river, after 2 | paused; inside 42 s, 2 cells open | 10 | going on 16 s after dawn; **died (arrow)** by day at 806, 80 blocks out on the way to the mine: `stopped by a death` | the chore walked out of the base for its blocks (9 to 12); 2 cells open; 1 death (arrow), lowest 2 |

- Deaths at dusk and in the night during the job: 2 of 6 before (arrows, at the open shelter), 0 of 6 after. The
  lowest health of the night: 0, 4, 9, 0, 20, 3 before; 20, 20, 16, 20, 20, 10 after.
- The job after the night: before, 2 of 6 ended by the death; the other 4 went on in the morning because their mine
  step's 10 minutes had run out under the night rule and the iron kit takes that as a short step. After, 6 of 6 said
  where they spent the night and went on at dawn. No iron kit finished in either arm within the run (the mine is 51
  blocks out and the run ends 150 s into the second day).
- By day after the night 2 of 6 after-runs lost the bot (an arrow at 806, a witch at 1799), none before: the walk back
  out to the mine in the first minutes of the day meets what the night left (decision 0111).
- The shell closed fully in 2 of 6 nights before (night 2) and in 7 of 12 after (4 of 6 in the job's night, 3 of 6 in
  night 2). What kept it open: one side with nothing to place against at the river bank (6 nights of 6 there, both
  arms); the cell over the job's own crafting table (1, before: the click on a table opens it); no blocks after a death
  (1 before: none for the whole night; 1 after: 2 short until the morning's refill). In both no-block nights the death
  came by day or in the night before; with `shellBlocks` the chore refilled outside the base both times.
- A shelter the walk does not reach from the mine (plains, after 2: `shelter unreachable` 3 times from the staircase)
  is where the fallback acted: walled in where it stood, 20 health all night.
- A first plains after-run is not in the table: `shellBlocks` was on from the spawn, the chore dug 2 cells before the
  kit arrived, and `!home set` came with the bot standing in one of them. The shell over that hole closed with 5 blocks
  both nights (0 deaths), but at dawn it opened one head cell and the bot stood under its own roof, inside the base,
  with no step out: the job stopped 2 s after dawn. That is the fault `shellStepOut` fixes; the run was made again with
  the setting on after `!home set` (plains, after 1).
- Before the retry rule: `night: shelter unreachable (interrupted), attempt 1/3; staying put, retry in 60 s`, the bot in
  the open for that minute.

## Measured: dusk and the shell's blocks in e2e

`early-dusk.test.ts` and `early-blocks.test.ts` on the flat, peaceful test server with the truth pack; the clock is
frozen there, so a case sets it to dusk once the step runs. Three runs of each suite on the final code, every case
passing in each; the numbers are the three runs' ranges.

| Case | With the rule | Without |
|---|---|---|
| `pause`: a shelter 6 blocks off, `nightShell` on, 8 iron ore, `!get iron_chestplate`, dusk after the first ore | `paused for the night at step 1 (mine iron_ore 8: 1 of 8), at the shelter x y z; resuming at dawn` 4.7 s after the command; walled in at the shelter 9.1 to 11.7 s after it (the 8 cells and the roof); nothing dispatched in the night; `dawn: going on (paused at !mine iron_ore 8)` 2.2 to 3.1 s after the clock went to dawn; `done in 123 to 125 s, 6 steps; paused for 1 night`: `mine iron_ore 8, mine iron_ore 7, craft furnace 1, furnace, smelt raw_iron 8, craft iron_chestplate 1`; the shelter as the owner set it | `jobDusk` off (`off`): 20 s into the night the bot stands at the shelter with the mine step waiting under the night rule; no line |
| `smelt`: a furnace and 8 raw iron carried, dusk once the iron is in the furnace | `paused for the night at step 2 (smelt raw_iron 8: 8 of 8 in the furnace), at the shelter x y z`; `dawn: going on (paused at !smelt raw_iron 8); smelted 8 iron_ingot in the furnace at x y z (0 s)`; `done in 124 s, 3 steps; paused for 1 night` | - |
| `here`: no shelter, no home, `nightShell` on | `paused ..., walled in where it stands (x y z)`, 9 of 9 cells; the night rule's shelter is that cell for the night and unset again at dawn; done in 115 to 117 s | `nowhere` (`nightShell` off): no pause; `done in 105 to 106 s, 5 steps; worked through a night (nowhere to shelter)` |
| `pit`: no job; the shelter in a one-deep hole inside the base, `nightShell` on | `night shell: walled in, 6 block(s) placed` (the head ring, the roof and its support); at dawn `opened (3 of 3 cell(s) dug)`: a side's head cell, the roof and the support; home 5.3 to 5.4 s after the clock went to dawn; 4 of 4 walls of the hole standing | on a fresh world before the rule: one head cell opened, no step out (above) |
| `chore`: nothing carried, by day, `shellBlocks` on | 10 blocks carried 29.0 to 30.1 s after the setting went on (`blocks chore: 0 -> 10 shell blocks, 10 dug`); no cell dug within 1 of the feet | - |
| `base`: home where the bot stands, `protectRadius` 16 | `blocks: inside the base (16 round home): walking out to x z before digging`; 10 blocks in 32.1 to 35.7 s; 0 cells dug within 11 of home; the bot ends 16.2 to 17.0 from home | - |
| `job`: 3 cobblestone and 2 sticks, the clock 50 s before dusk, `!get stone_pickaxe` | the blocks dug first (the `blocks` step), then the craft; `done in 37 to 38 s, 1 step; dug the night shell's blocks`; 10 carried at the end | - |
| `death`: `nightShell` on, 16 cobblestone, killed by day, the drops removed, then dusk | 10 blocks carried 29.6 to 30.1 s after the respawn (the chore), `night shell: walled in, 10 block(s) placed` that night, 9 of 9 cells | `shellBlocks` off: 0 blocks, `night shell: 0 throwaway blocks for 10 open cells; standing in the open`, 0 of 9 cells |

## Open points: dusk, the night shell and its blocks

- Arrows by dusk and night: 19 of 25 deaths on decision 0103's five worlds were arrows, 6 of them in a step that ran
  past dusk (the smelt of 33, the bed's sheep hunt, a mine step) and the rest in the nights alone. The job now waits out
  the night (`jobDusk`); a bot at an open shelter is shot unless the night shell is on (`nightShell`, off) and closes.
  The open sides and the cell over the table: decision 0112. The first minutes of the day: decision 0111 (`jobMorning`)
  and 0117 (`morningWay`).
- The night shell after a death: a death drops every block, so in 5 of 10 nights with the shell on there was nothing to
  build it with. With `shellBlocks` on (off by default) 10 blocks are dug outside the base by day. Left: a death in the
  night itself leaves the rest of that night without blocks (nothing is dug in the base or by night); decision 0112 kept
  it so, and the answer with the rules that exist is the bed.
- Seen once: a job's end line dropped by the chat rate limit (the food step's reply and the job's `stopped` line in the
  same second, so the owner saw neither); the end line is now kept.
- Not proven: three worlds at n2 a side, one seed a kind, the kit given and the clock set so that dusk falls in the
  first mine step: a smelt, a hunt or a gather at dusk on a fresh world (the smelt by e2e only), a job over more than
  one night, a bed (the plan's first choice: unit tests only), home with no shelter set, the enclosed spot on a real
  world (unit tests only; the one fallback seen walled in where the bot stood), `jobDusk` with `nightShell` off on a
  fresh world (by construction the body does what the night rule did with it before); `shellBlocks` where the ground
  near is sand or gravel (not dug: no kind the shell places), under trees, on a slope, and the refill before dusk inside
  a job on a fresh world (the bot carried its blocks in every run); the kept end line beyond the unit tests; anything on
  the Realm.
