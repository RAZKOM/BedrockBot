# 0117: A gather after a stopped pause, the cooker's timeout, the walk out in the morning (Track E11)

Date: 2026-11-20. Status: accepted. One new setting, `morningWay`, off by default. The gather fix and the cooker fix
are fault fixes; the job's cook retry (`OBTAIN_COOK_RETRIES`) tries a step once more and changes no body rule. Details
and numbers: [../early-game.md](../early-game.md) "Early-game leftovers, round two (Track E11)" and
[../food.md](../food.md) "The batch's time".

## Context

Tracks E9 and E10 left three faults from their runs:

- **A gather that never starts.** After Track E10's flight case the next `!get oak_log 2` showed `gather 0/2 logs
  (find, 0 trees)` for 90 s and logged nothing after its start (3 of 3 on the tree before E10, 3 of 5 after).
- **The cooker's timeout.** On a river bank's iron kit the last step, `!cook` with 2 beef, ended `cook: timeout in
  the furnace` 30 s after the furnace opened, so the job ended `stopped` with the whole kit made.
- **The morning.** With `jobMorning` on, what does not burn or stands in shade is still within 16 to 32 blocks when
  the wait's bound (2000 of the day) runs out, and the job's first walk goes straight through it to the mine.

## Decision

1. **A new gather run never inherits a pause (`tasks/gatherWood.ts`).** The afk task keeps one `GatherWoodTask` for
   every `!gather`. The flee process pauses a gather (`halt('pause')`); a gather stopped while paused (the job's
   flight rule, `!get stop`, `!gather stop`) left `paused` set, and the next run waited in its loop for a resume
   that never came. `start()` and `stop()` now clear the pause. The cause is in the log line itself (`processes
   gather 0/2 logs (find, 0 trees); ... said get: nothing to stop | stopped (was fleeing)`).
2. **The batch's time (`skills/food/cook.ts`).** When the batch's deadline (count x 200 + 200 ticks) passes with input
   left, the cooker no longer returns at once: it reads the fuel slot and the furnace's light, takes the output and
   the input back, and says `no_fuel` when the fuel ran out (nothing in the slot, the furnace unlit) and `timeout`
   only when the furnace is still lit or holds fuel. Before, a fuel shortage whose last item ran into the deadline
   (the server's cook a poll or two behind the bot's clock) said `timeout` and left the cooked item in the furnace.
   The river run's own cause was Track E9's tree: it put in the 1 plank (1.5 items) as the best-ranked kind with
   6 logs carried, had no second fuelling, and checked the deadline before the fuel. Track E10's fuel plan already
   fixes that inventory; this rule closes the race that remains.
3. **The job tries a cook or smelt step once more (`OBTAIN_COOK_RETRIES` 1, `chat/commands-kit.ts`)** when the step
   gained nothing and its reply says `timeout in the furnace` (or another furnace) or `request failed`, as
   `OBTAIN_CRAFT_RETRIES` does for a craft: a furnace timeout or a refused request clears; a `no fuel` does not, and
   is not retried. The end line says it (`cooked again after a furnace timeout`).
4. **The walk out in the morning (`morningWay`, off; `chat/kit-morning.ts` `morningWayRadius`).** When a job that
   waited out a night goes on, for `MORNING_WAY_MS` (120 s) the navigator's mob avoidance (`avoidMobRadius`, 4)
   is widened to `MORNING_WAY_RADIUS` (16) through the survival kit's overrides, and put back after.
   - Chosen over a longer wait for creepers only (Track E9's held mornings were held by zombies in shade, husks,
     skeletons and witches as much as creepers, and a wait does not move them) and over a line alone (it changes
     nothing the bot does).
   - The zones stay passable: a goal inside one is still reached; the planner only prefers a way that keeps 16
     from the hostiles it knows when it plans. No fight rule, no flee rule and no navigator code changes.
   - It applies after every night the job waited out, not only when something is near at the shelter: the first
     fresh-world morning measured was ended by two skeletons about 90 blocks out at the mine, in no census taken at
     the shelter.
   - Off by default: it was measured with the night shell and `jobMorning` on, as Track E9's rule was.

## Consequences

- A gather stopped while the flight held it is followed by a gather that runs.
- A cook or smelt step that ran out of fuel says `no fuel` with what it cooked, the furnace emptied; a job's cook or
  smelt step that timed out is tried once more.
- With `morningWay` on, the walk out of the shelter can be longer (the e2e: 7.0 s against 5.4 s for 26 blocks), and
  a goal inside a zone is reached through it. In the e2e the bot passed a zombie on its line at 15.0 to 15.2 blocks
  (4.8 with the setting off, 3 of 3 each).
- On fresh worlds (n6 a side) the walk kept a wider berth (the nearest hostile on it: median 3.1 blocks before, 5.6
  after) but the deaths did not change: 2 of 6 in each arm, all at the mine on the river world, where the step's goal
  is. So it stays off; the next lever is the mine itself (what stands at the goal), not the way there.
- Not proven: anything on the Realm; `morningWay` without the night shell; a mob above or below the walk by more
  than 3 blocks (the avoidance's height window); mobs the bot has not been sent yet when the walk plans.

## Measured

Each fault reproduced first; the reproductions are e2e cases in `early-round2.test.ts` and unit tests. The rules:
[../dev/early-game.md](../dev/early-game.md) "The walk out, a paused gather and the cook retried".

**A gather after a stopped pause.** Decision 0112's debug line showed it: `processes gather 0/2 logs (find, 0 trees);
... said get: nothing to stop | stopped (was fleeing)`. e2e `gather`: four trees, a shelter set, `!gather 12` until the
first log, the clock to dusk so the night rule holds the body, `!gather stop`, then by day `!get oak_log 4`. Before, 3
of 3: `not ended in 90 s: processes gather 0/4 logs (find, 0 trees)`, one gather line after its start (`gather: target 4
logs, chest none, search radius 48`), 0 logs. After, 3 of 3: `gather done: 5/4 logs` in 18.8 to 20.0 s. Unit test
(`gather.test.ts`): a run stopped while paused, then a new run: `stalled` before, `done` after.

**The cooker's timeout.** Reproduced on the flat test server with the river run's inventory and a bread eaten as the
walk ends (`mix`): on a copy of that run's tree 3 of 3 `cook: timeout in the furnace` after 34.4 to 34.7 s with a cooked
beef left in the furnace; on this tree 3 of 3 `cooked 2 cooked_beef ... (21 s, fuel 2 oak_log)`, the bread eaten as the
furnace opened. `short` (2 beef on 1 plank, a furnace beside the bot): before, 3 of 4 `cook: no fuel ... (cooked 1
cooked_beef first)` after 32.1 to 32.3 s and 1 of 4 `cook: timeout in the furnace` after 31.9 s with 1 beef and 1
cooked beef left in the furnace; after, 3 of 3 `no fuel (cooked 1 cooked_beef first)` in 32.2 to 32.3 s, the cooked and
the raw beef carried, the furnace empty.

**The walk back out, e2e** (`way`: a job paused for the night at its shelter, a zombie held still 15 blocks off on the
straight line to the job's ores 30 blocks off, `jobMorning` off so the job goes on at once; the bot's nearest horizontal
distance to the zombie until it is 26 blocks along). Off, 3 of 3: 4.8 blocks (the default radius of 4 and its margin),
past it in 5.3 to 5.4 s. On, 3 of 3 (and 3 of 3 more in the suite's gate runs): 15.0 to 15.2 blocks (it never came
nearer than it started), past it in 6.9 to 7.0 s. No damage and no flight in any.

**The walk back out, fresh worlds** (decision 0111's protocol: a fresh copy of the world a run, the stone kit given,
home and shelter at the spawn, `jobDusk`, `nightShell`, `jobMorning` and, late, `shellBlocks` on, `!get kit iron`; the
night shortened the same way in both arms, the clock put to 18000 once the bot was inside its shelter; counted from the
job's `dawn: going on` for 120 s). n6 a side, two runs a world, the arms run in turn. "The walk" is from going on to the
first block the mine step digs; "nearest" is the nearest hostile in the truth pack's own census, taken every 5 s.

| Arm | Deaths in the 120 s | Hurt | Damage | Lowest health | The walk (s) | Nearest hostile on the walk | Within 8 in the 120 s |
|---|---|---|---|---|---|---|---|
| before (`morningWay` off, the tree before) | 2 of 6 (river bank: an arrow at the mine 109 s after going on; a witch's potion at the mine at 59 s) | 3 of 6 | 18, 28, 0, 7, 0, 0 | 0, 0, 20, 14, 20, 20 | 50, 120, 21, 21, 65, 120 | 2.1, 1.2, 5.1, 1.7, 4.0, 5.7 | 36 of 116 censuses |
| after (`morningWay` on) | 2 of 6 (river bank: a creeper's blast at the mine at 72 s, struck by the reflex in reach; a fall in a flight at the mine at 109 s, 11 of its damage from two skeletons at the shelter's door) | 3 of 6 | blast, 19, 0, 0, 0, 10 | 0, 0, 20, 20, 20, 14 | 48, 105, 20, 24, 93, 110 | 3.7, 4.6, 15.1, 8.9, 6.6, 4.5 | 26 of 136 |

The walk keeps farther from what is near: the nearest hostile on it 1.2 to 5.7 blocks before (median 3.1), 3.7 to 15.1
after (median 5.6), and a census with a hostile within 8 in 31 % of the 120 s before against 19 % after. The deaths are
not changed by it: all four were on the river world, at the mine 82 to 110 blocks from the shelter, 59 to 109 s after
the job went on, in both arms; that is where the step's goal is, and the rule does not move a goal. n6 cannot tell 2 of
6 from 2 of 6 apart in either direction, and the walk out on the plains takes 20 to 24 s, so the rule has little to
work on there. What follows the bot is not stopped by a plan (the zombies that came at the river walk with the rule on
were struck by the reflex as before), and a mob at the door (two skeletons at 2 and 7 blocks) is met before any walk.

## Open points

- The walk back out: a mob more than 3 blocks above or below the way, one the server has not sent yet when the walk
  plans, an archer that walks up to the bot; the mine itself, where the step's goal is (decision 0119).
- Not proven: the cook and smelt retry on a fresh world (unit tests only: no run met a furnace timeout); the race in a
  smelt step (the cooker's rule is shared, the case is a cook); `morningWay` without the night shell, with a bed or home
  alone, in rain; the fresh-world mornings at n6 a side on three spawns, one seed a kind, with the night shortened (the
  clock to 18000 once inside the shelter); a mob above or below the walk, an archer on a ridge.
