# 0111: The way home from the mine, and the morning after a night (Track E9)

Date: 2026-11-20. Status: accepted. One navigator rule with no switch of its own (a walk whose body is shut in
digs out: it removes a refusal and follows the owner's `digWay`). One setting (`jobMorning`, default off). No fight rule
is new or changed; no survival rule is loosened. Details and numbers: [../early-game.md](../early-game.md) "The way
home and the morning after", [../pathfinding.md](../pathfinding.md) "Shut in".

## Context

Track E7 (ADR 0104) made a `!get` job wait out the night. Its runs on three fresh worlds left three things:

- **The walk home from the mine was refused at once.** `furnace: the walk home failed (unreachable)` ended the iron
  kit in 2 runs, and the night rule's walk to its shelter failed 3 of 3 from the same place in one run.
- **The first minutes of the day were unprotected.** 2 of 6 bots died there after `dawn: going on`.
- **No iron kit finished** within a run.

## Decision

1. **A walk whose body is shut in digs out (`digOutShutIn`, `skills/nav/navigator.ts`; `DIG_OUT_MAX_BLOCKS`,
   `skills/nav/digway.ts`).**
   - *The cause.* The miner's walks dig and place: one digs straight down a one-wide shaft to an ore under its feet
     and pillars back up, another drops 2 and 3 blocks down its own cut. The walks that follow are other callers'
     (the night rule, the furnace step) and plan as every goto does: no place moves, a dig way of 12 natural blocks.
     7 refusals from the runs, asked again offline on each run's own world: the plain search ended after 1 to 29
     nodes (in three of them the start had no move at all), the dig way's after 400 to 2 700; both exhaustive, none
     touching unloaded world. The way out existed in every one: a stair of 13 to 61 dug blocks.
   - *The rule.* When a goto's last level ends in an exhaustive `none` that touched no unloaded world, hit no limit
     and is not Track W2's "trapped in water", the dig way plans once more with 128 blocks for that goto. Natural
     terrain only, no slow block, the break rules (never in the base, never beside a liquid or under a gravity
     block), no place moves, no fall that hurts before the last level: the dig way's own rules. With `digWay` off, or
     for a goto that digs anyway, nothing changes.
   - *Why there.* The pocket is the miner's doing, but the walks refused are anyone's: the night rule, the furnace,
     the bed, a death's walk back, an owner's `!home go`. A rule in the miner (wait for `returnUp`) would cover the
     job's next step only, and not a step ended at dusk. The navigator already knows when a search was exhaustive.
   - *Why digging, not a pillar.* In a shaft open to the sky a pillar is shorter (7 blocks against 15 dug), and the
     miner pillars. But a goto places no blocks unless the owner's `allowPlace` says so, the pillar eats the blocks
     the night shell needs, and digging gives blocks. So the budget of the rule the owner already allowed is what
     grows.
   - *Why 128.* A stair takes about 2 blocks a level; 128 covers 64 levels, the ore levels to the surface. The
     deepest refusal measured needed 61 from 34 under the surface.
   - *The timeout.* A goto's timeout is a budget of ticks without getting a block nearer the goal; a stair gains a
     block every two or three digs. The first walk home that dug out on a fresh world ended `timeout` after 36
     blocks of its stair (the caller's budget: 1 500 ticks for 75 blocks). Once a goto is shut in, a dug block
     counts as progress.
2. **A refused walk says why (`walkFailWords`, `skills/nav/reach.ts`).** The furnace step, the bed step and the night
   rule ask the navigator's "why" searches (`explain`) and put the cause in their line: a rule by name, `budget` for
   a search that ran out (a limit, not a closed world), `world` when nothing gets there.
3. **The morning after (`jobMorning`, default off; `chat/kit-morning.ts`, `NightSafety.hold`).**
   - *Measured first.* The night rule's dawn is 23000, and nothing burns then: six undead summoned on an open plain
     took their first fire damage between 23446 and 23640; four were gone by 39 of the day, one walked into a cave,
     one never caught fire. Just before dawn the bots had 2 to 18 hostiles within 32 blocks of the shelter and 0 to 7
     within 16 (18 mornings on three worlds). A job that went on at once walked through them or into the next crowd: one found 7 zombies and 3
     skeletons at full health at its mine 30 s after dawn and died there.
   - *The rule.* A job that waited out a night goes on once the sun is up (23460), the undead it burns are gone (600
     ticks later: 60 of the day) and no live hostile is within 16 blocks; or 3000 ticks after the night rule's dawn
     (2000 of the day), with what was still near said in the line. The bound also runs on the wall clock (a server
     whose clock stands still). Until then the night rule keeps the bot in its shelter: the dawn (a night shell's
     opening, the walk home) waits and the night process keeps the body, so nothing else walks it off.
   - *Why a wait and nothing more.* The brief of the track: no new fight rules. The choices were to go at once with
     the fight rules as they are (what was measured: deaths in the first minutes), to wait for a tick, or to wait
     for a clear way. The tick alone leaves what does not burn standing at the shell's door (a creeper, a witch, a
     husk, a zombie under a tree); a clear way alone would go at 23000 when nothing happens to be within 16, as two
     of the bots that died did. So both, with a bound: a mob that is still near after 150 s is not leaving by itself.
   - *What the existing rules do with a witch,* since she is no night mob: with guard on and a blade she is the
     first target within 12; with guard off, as a job runs, only the reflex within reach, the potion side step and
     the flight under 8 health answer her. A job's step yields to a flight or a guard fight and takes the body back
     after; no step looks before it walks. The rule holds for a witch within 16 up to its bound; past it she is the
     fight rules' again.
   - *A night shell's own dawn wait* (shut while a hostile is within 16, 90 s at most) is not added to the rule's:
     a dawn held 90 s or longer has waited for it, and the shell opens at once (`HELD_DAWN_MS`).
   - *Why off.* It was measured with the night shell on, and the night shell is off by default: without a shell
     the rule holds the bot in an open shelter while a hostile is within 16, which no run here looked at.
4. **What ended the kits, where it was the job's (`chat/commands-kit.ts`).** A craft step that made nothing for
   `no_table`, `open_failed` or `request_failed` is tried again, twice a job at most, at home when the place is the
   fault. A mine step that stopped `health low` is waited out (health 14, 180 s at most, twice a job) and caps
   nothing. The step limit is 40 (was 24) and a step the job cut at dusk does not count. These remove ends of a
   job that left the bot alive with its work undone; none digs, places or fights.

## Consequences

- **The walk home.** On a fresh plains world the furnace step's walk home by day got there 0 of 3 times before
  (`furnace: the walk home failed (unreachable)`) and 3 of 3 after; the night rule's walk at dusk from where the mine
  step ended was refused 5 of 5 times before and 0 of 5 after (inside the shelter 36 to 61 s after dusk). In a desert
  no walk started shut in (1 of 1 and 2 of 2 home). A walk that is shut in costs pickaxe uses and
  about a second a block; a caller's timeout sized for a walk no longer ends it in the middle of the stair (a dug
  block is progress). A pit inside the base, one walled with built blocks, or one deeper than 128 blocks of stair
  stays `unreachable`, and says which.
- **The morning.** Fresh worlds, n6 a side, the night shell on: deaths from dawn to 2400 of the day 1 of 6 without
  the rule (2 of 6 in Track E7's runs) and 0 of 6 with it; 0 in 12 mornings with it in all. The job went on in
  every one. The rule does not change what the walk back out meets: the lowest health in the two minutes after the
  job went on was 0, 20, 20, 20, 10, 20 without and 20, 20, 1, 15, 7.2, 20 with it. It costs 54 to 90 s where the
  morning clears and 150 s where it does not, which on plains and in a desert was every morning (a zombie at the
  shell, a creeper, a witch, husks).
- **The iron kit.** 0 of 6 jobs ended `done` on the trees as they were; 2 of 6 had every iron piece on, in the third
  game day. With the job's rules as they are, one more run a world: 2 of 3 `done` (plains and a river bank, 33 to
  34 minutes, two nights, no death), the desert has no iron within the rules.
- **Still open, worst first:** what does not burn at the shelter's door when the wait's bound runs out; no iron in
  a desert with home at the spawn (the base covers the ore, the branch mine is refused under sand); the walk back
  out through what stands in shade; the cooker's timeout (once in 4); the night shell's open side at a river bank (closed by Track E10's supports, ADR 0112, which these runs
  came before);
  the crafter making no room for its table; a pit inside the base.
- **Not proven:** `jobMorning` without the night shell; the craft tried again at home on a fresh world, and the
  wait for health anywhere but unit tests; pits deeper than 34 under the surface live; anything on the Realm.

## Measured: the walk home from the mine

The rules: [../dev/early-game.md](../dev/early-game.md) "The way home and the morning after".

**Where it was refused.** Seven refusals from decision 0104's runs, each asked again offline: the run's own world cache
with every dig and placement the log has after the refusal undone, so the planner is given the blocks it had then.

| World, walk | The body | The plain search | The dig way's 12 blocks | The way out |
|---|---|---|---|---|
| plains, the night rule's walk at dusk (two runs) | in a one-wide shaft the mine step dug straight down from the surface, 11 deep, 5 and 6 back up on its own cobblestone pillar | `none`, 1 node: no move from the start | `none`, 495 and 499 nodes | a stair of 15 and 18 dug blocks |
| a desert, the furnace step's walk home in the morning | at the end of a cut whose last legs were drops of 2 and 3 | `none`, 24 nodes (the run's log: `start:none/22n/24e`) | `none`, 2 629 | 24 |
| the same run, the night rule's walk 22 s later | on the way up, 7 higher | `none`, 29 | found with 12 (the run's log: `none` after 1 926) | 13 |
| plains, the furnace step by day (the clock at 4000) | in a pocket 29 under home's level | `none`, 13 | `none`, 1 643 | 20 |
| plains, the furnace step (an earlier run) | at the foot of a shaft 34 under home's level | `none`, 16 | `none`, 2 658 | 48 |
| plains, the night rule's walk (an earlier run) | at the foot of a shaft 36 under home's level | `none`, 17 | `none`, 1 638 | 61 |

**On the worlds where it failed.** A fresh copy of the world for every run, the stone kit given, home and shelter at the
spawn, `!get kit iron`. "By day": the clock held at noon, the run watched until the furnace step ended (the furnace
stands by home, so that step is the walk home from wherever the mine step ended). "At dusk": the clock put to dusk at
the moment the mine step has its ore, so the night rule's walk to the shelter starts from the same kind of place; the
run watched until the night rule is inside its shelter, or 300 s.

| The walk | Tree | n | Got there | What was said and done |
|---|---|---|---|---|
| by day, plains: the furnace step's walk home, from 17 to 28 under home's level, about 115 blocks off | before | 3 | 0 of 3 | `furnace: the walk home failed (unreachable)` 0.8 to 0.9 s into the step, the job's end |
| | after | 3 | 3 of 3 | `furnace placed at ... by home`, the step 40 to 48 s; shut in in 2 of them (19 and 20 blocks dug; the walk 42 and 47 s over 108 and 123 blocks), the dig way's 12 blocks enough in the third |
| by day, a desert | before | 2 | 1 of 1 that got to the step | the other bot stood in a one-cell pool inside the base from 16 s into its run (Open points: a pit inside the base) |
| | after | 2 | 2 of 2 | the step 50 s each; neither walk started shut in |
| at dusk, plains: the night rule's walk to the shelter, from 28 to 32 under home's level, about 45 blocks off | before | 5 | refused 5 of 5 | `night: shelter unreachable (unreachable), attempt 1/3` 0.3 s after dusk; inside the shelter within 300 s: 1 of 5 (105 s after dusk). The bots came up by the miner's own walk back (`returnUp`, 45 s) where nothing took the body from it, and walked home in the dark after |
| | after | 5 | refused 0 of 5 | `night: inside the shelter` 36, 61, 48, 48 and 48 s after dusk; shut in in 3 (20 to 23 blocks dug), the dig way's 12 blocks enough in 2 |

No bot died in these 20 runs. A walk that starts in a mine is not always shut in: where the mine step ends differs from
run to run on one world, and in 3 of the 8 walks after, the pocket was small enough for the dig way's 12 blocks. Dusk
left to fall where it falls (the clock at 10000 as in decision 0104) did not show the refusal on the tree before: 5 of 5
times the bot stood on the surface at 12000 and was inside its shelter 13 to 27 s later (in decision 0104's four plains
runs it stood in the shaft in 3). Nor did four runs with the clock put to dusk at the walk's first pillar block: that
pillar was a step near the surface, and both trees walked home.

e2e (`early-home.test.ts`, the flat test server; before once on the tree before, after 3 of 3). `shaft`: before
`furnace: the walk home failed (unreachable)` after 0.6 s, nothing dug; after `furnace placed at ... by home` in 20.4 to
20.5 s, 18 blocks dug, `goto: shut in (no path (exhaustive search, 513 nodes expanded)): ...`. `night`: before `night:
shelter unreachable (unreachable), attempt 1/3` after 0.4 s; after `night: inside the shelter after 20.5 to 20.7 s`, 18
blocks dug. `craft` (the job's craft with no cell for its table): before `get furnace: stopped after 1 s, 1 step: !craft
furnace 1 got nothing (craft: made no furnace (no_table); ...)`; after `get furnace: done in 25 s, 4 steps; crafted
again at home after no room for a table; ...`, 18 blocks dug on the walk home.

## Measured: the morning after

**What stands round the shelter at dawn.** The truth pack's own list of every mob within 48 of the bot, asked every 5 s
from 600 ticks before dawn to 2400 of the day, in the runs below (the bot walled in at its shelter, or out already):

| World | Mornings | Hostiles within 16 just before dawn | Within 32 | Within 32 when the job went on |
|---|---|---|---|---|
| plains | 6 | 0 to 2 | 8 to 15 (zombies, creepers, skeletons, spiders, a witch in 3) | 2 to 16 |
| a desert | 4 | 2 to 7 | 17 to 18 (zombies, husks, creepers, spiders, zombie villagers, a parched or a bogged, a witch in 2) | 17 to 21 |
| a river bank | 8 | 0 to 1 | 2 to 7 (creepers, drowned, zombies, skeletons, spiders) | 3 to 6 |

Before the rule, one run stood 25 s at its mine with two skeletons 8 and 10 blocks off while its walk planned, took 5
arrows and died on the flight; one of decision 0104's runs left its shell at the end of the 90 s with a witch 4 blocks
off and was dead 52 s later; one waited 242 s for a zombie at the shell's corner (the rule's 150 and the shell's 90,
before a held dawn opened the shell at once).

**The arms, n6 a side** (the three worlds, a fresh copy a run, decision 0104's protocol; counted as there: deaths in the
3400 ticks from the night rule's dawn to 2400 of the day, the lowest health in them, the job going on). "Before" is
`jobDusk`, `nightShell` and `shellBlocks` on, `jobMorning` off, on this decision's tree; decision 0104's own six runs of
that arm, on the tree before, are the second "before" row. "After" adds `jobMorning`.

| Arm | Deaths, dawn to 2400 of the day | Lowest health then | The job went on | Seconds after dawn | Deaths in the 120 s after it went on | Lowest health in them |
|---|---|---|---|---|---|---|
| before, decision 0104's runs | 2 of 6 (a witch's potion at 145 s, an arrow at 94 s) | 0, 20, 20, 17, 20, 0 | 6 of 6 | 93, 84, 75, 92, 2, 16 | 2 of 6 | 0, 20, 20, 17, 20, 0 |
| before, this tree | 1 of 6 (an arrow at 77 s) | 0, 20, 20, 20, 11, 20 | 6 of 6 | 2, 3, 64, 2, 93, 92 | 1 of 6 | 0, 20, 20, 20, 10, 20 |
| after (`jobMorning`) | 0 of 6 | 20, 20, 16, 20, 7.2, 20 | 6 of 6 | 242, 90, 152, 153, 56, 152 | 0 of 6 | 20, 20, 1, 15, 7.2, 20 |

The "after" runs are the six iron kits below, their first morning; the first of them ran before a held dawn opened the
shell at once (its 242 s are the rule's 150 and the shell's 90). Six more mornings with the rule (the kits' second
mornings, and both mornings of two later runs): 0 deaths, the job went on in 6 of 6 after 54 to 171 s, lowest health
15 to 20. In all: 0 deaths in 12 mornings with the rule, 3 in 12 without.

Nothing hurt a bot while it waited, in any of the 12 mornings. One death in six against none is not a difference n6 can
carry by itself; with decision 0104's six it is 3 of 12 against 0 of 12. The rule does not change the walk back out: the
lowest health in the two minutes after the job went on is no better with it, and the ring 16 to 32 blocks off is as
full as before dawn. The cost: 54 to 90 s where the morning cleared (5 of 6 mornings at the river bank) and the whole
150 s where it did not (6 of 6 mornings on plains and in the desert: a zombie 2 blocks from the shell, a skeleton, a
creeper, a witch, husks).

e2e (`early-home.test.ts`, the flat test server, 3 of 3). `morning`: a creeper in a stone box 10 blocks from the
shelter, the night shell shut, the clock put to 1500 and held: `get iron_chestplate: morning: waiting (a creeper 10
blocks off)`, `dawn: staying in the shelter for the morning (a creeper 10 blocks off)`, the shell's 9 cells standing 6
s later; the creeper taken away: `dawn: going on after 10 s (paused at !mine iron_ore 8)` (10 to 11 s) 2.3 to 3.1 s
later, the shell opened. `morning off` (`jobMorning` off, no shell): `dawn: going on (paused at !mine iron_ore 8)` 1.1
to 1.2 s after the clock went to 1500, the creeper alive 10 blocks off.

## Measured: the iron kit to its end

Decision 0104's dusk protocol, watched to the job's end line instead of the first morning (50 minutes at most): a fresh
copy of the world a run, the stone kit given, the clock set so that dusk falls in the first mine step, home and shelter
at the spawn, `jobDusk`, `nightShell`, `shellBlocks` and `jobMorning` on, `!get kit iron`. Six runs, two a world, in
the order they ran. Each ran on the tree as it was then: what ended a run was fixed before the next ones where the fault
was the job's (the last column).

| World | The job's end line | Game day, nights | Deaths, lowest health | Iron | What ended it | Then |
|---|---|---|---|---|---|---|
| plains | `stopped after 1033 s, 3 steps` | 2, 1 | 0, 20 | 33 of 33 ore mined, none smelted | `!craft furnace 1 got nothing (craft: made no furnace (open_failed) ...)`: the table, set down under the floor of the mine's last cut, did not open | the job crafts again, at home |
| a river bank | `stopped after 2006 s, 23 steps` | 3, 2 | 0, 15 | all 8 pieces made, the armour on | the last step: `!cook got nothing (cook: timeout in the furnace ...)`, 30 s after the furnace opened with 2 beef | decision 0117 |
| a desert | `stopped after 834 s, 3 steps` | 2, 1 | 0, 1 | none | a witch stood 2 blocks from the shell all morning; at the wait's bound the shell opened, the reflex killed her (3 strikes) and her poison left 1 health: `!mine iron_ore 9 got nothing (mine iron_ore: stopped at 0/9, health low)` | the job waits for the health |
| plains | `stopped after 950 s, 3 steps` | 2, 1 | 0, 15 | 33 of 33 ore mined, none smelted | `!craft furnace 1 got nothing (craft: made no furnace (no_table) ...)`: `craft: no free cell next to the bot for a crafting table`, in the same cut | the job crafts again, at home |
| a river bank | `stopped after 2265 s, 26 steps: 24 steps and not done` | 3, 2 | 0, 7.2 | all 8 pieces made, the armour on, 11 cooked food | the step limit, with the bed's wool being hunted | the limit is 40; a step cut at dusk does not count |
| a desert | `stopped after 915 s, 3 steps` | 2, 1 | 0, 17 | 2 ore | no iron within the rules: `!mine iron_ore 7 got nothing (mine iron_ore: 0/7, no seen iron_ore left (29 skipped as unsafe))` | not fixed (the miner) |

0 of 6 ended `done`. 2 of 6 (the river bank, both times) had every iron piece made and the armour on, in game day 3
after two nights; the other four ended in game day 2 before the first ingot. No bot died in any of them (decision 0104's
six runs of this protocol, watched to the first morning: 2 deaths, both in that morning). The refused request was seen
once since (`crafted again after a refused request`, and the kit went on). On the final tree's first run the furnace
step's walk home dug out of the mine (`goto: shut in ...`) and ended `furnace: the walk home failed (timeout)` after 36
blocks of its stair; the job went on (the step had gained the dug blocks) and the next `!furnace` walked the rest.

With the job's rules as they are now, one more run a world (the desert's is the sixth of the table):

| World | The job's end line | Game day, nights | Deaths, lowest health |
|---|---|---|---|
| plains | `get kit iron: done in 2050 s, 17 steps; paused for 2 nights; replaced the stone_pickaxe (worn); ...; food 5 of 6: !food 1 got nothing (... nothing left to hunt within 48 blocks ...)` | 3, 2 | 0, 16 |
| a river bank | `get kit iron: done in 1950 s, 15 steps; paused for 2 nights; ...; food 4 of 6: !food 2 got nothing (...)` | 3, 2 | 0, 15 |
| a desert | `stopped after 915 s, 3 steps: !mine iron_ore 7 got nothing (...)` | 2, 1 | 0, 17 |

2 of 3 end `done`, with every iron piece made and the armour on, in the third game day (33 to 34 minutes), n1 a world.
Neither met the craft's walk home or the wait for health: on plains the crafter found room in the cut this time, and no
morning took the health under 8. Those two rules rest on the unit tests and, for the craft, on the e2e case above. The
plains run is the one whose walk home dug out of the mine and timed out once.

## Addendum: a bounded walk is never shut in (2026-12-03)

5. **Point 1 asks an unbounded search only.** A search with a cost bound (`maxCost`: a near walk's `maxWay` of decision
   0127 and decision 0072 point 74, a short walk's step of point 71) is exhaustive within its bound only: on the Realm an
   `!enchant` towards a table walled in 6 blocks off, the body on open grass, ended its 35-block near walk with an
   exhaustive `none` after 2 170 nodes, and the rule logged `goto: shut in (...)` and planned a dig-out of 128 blocks
   that found nothing either. `digOutShutIn` now leaves a bounded search alone: the near walk ends with its own words
   (`no way of 35 blocks or less gets there: clear a way to it, or bring me closer`). A body really shut in digs out on
   its next unbounded goto (the night rule's walk, `!home go`); a near walk from inside a pocket is refused meanwhile.
   Unit test: `nav-shut-in.test.ts`, a closed room beside open grass.

## Open points

From the iron kits, worst first:

- What does not burn at the shelter's door. In the desert the morning never cleared: husks, a parched, creepers, a
  spider and once a witch 2 blocks from the shell stood within 16 through the whole wait (2 of 2 runs). On plains every
  morning ran to the bound too (4 of 4): a zombie 2 blocks from the shell that was still alive at 2000 (twice; why it
  was not burned down was not looked at), a skeleton 13 blocks off, a creeper 2 blocks off. The morning rule holds to
  its bound (150 s) and the job then goes on beside them: the witch cost 19 health (the reflex killed her, no death).
  No rule clears the door: guard is off while a job runs, and this decision adds no fight rule. `morningWay` (decision
  0117, off) keeps the walk out 16 blocks from them where a way does; it clears nothing, and a mob at the door itself is
  still passed.
- No iron in a desert within the rules. With home at the spawn the base (`protectRadius` 48) covers the ore the bot can
  see (101 iron ores known, all but one skipped for lying inside it), and the branch mine's staircase is refused under
  sand (`branch: step to ... blocked: gravity_above`, `branch: blocked (cannot get back to the staircase ...)`), so the
  mine step ends `no seen iron_ore left (... skipped as unsafe)` and the job with it (1 of 2 desert kits; the other
  ended first).
- The walk back out after the wait. The mine step walks 50 to 135 blocks to where it was; what stands in shade, in water
  or in a cave mouth on the way did not burn. One river run took 16 damage (a skeleton, a zombie, a creeper) and fled
  twice in its first two minutes (lowest 7.2); a plains run was shot once. No death in these mornings, but nothing looks
  at the way before the step walks (decision 0117: `morningWay`).
- The crafter in the mine's last cut: the job walks home and crafts there now; a craft typed by hand in such a place
  still ends `no_table`.
- A pit inside the base. A one-cell pool 9 blocks from home, inside the protected base, held one desert bot from 16 s
  into its run (`trapped in water: no swim exit and no step to dig (... sand: inside the protected base ...)`): the
  base may not be dug, and no other way out of water is tried.
- Smaller: the miner's own walk back up (`returnUp`) is taken from under it by the job's next step and resumes later as
  a stale walk towards the mine's mouth; a crafting table is left standing in the mine when the job's last craft there
  is followed by the walk home (`a crafting table left at ...`).
- Not proven: three worlds, one seed a kind. The walk out of a pit with a wooden or an iron pickaxe, from deeper than 34
  under the surface, where the stair meets water, lava, gravel or sand, in the Nether, or in a pit whose way out is more
  than 128 blocks; the same refusal on decision 0103's mountain world (not run). `jobMorning` without the night shell
  (the default: not run), with a bed or home alone as the place for the night, and in rain (nothing burns then: the rule
  would run to its bound every morning). The two arms of the morning at n6, on the same three spawns. The craft tried
  again at home on a fresh world (the e2e case and unit tests: the later runs found room in the cut), the wait for
  health on any server (unit tests only), a refused craft request tried again (seen once on a fresh world). Whether the
  kit ends `done` on a fresh world: n1 a world with the job's rules as they are. Anything on the Realm.
