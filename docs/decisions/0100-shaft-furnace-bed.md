# 0100: A mob in the shaft, the furnace wait, a bed (Track E3)

Date: 2026-11-18. Status: accepted. The blade strike (`PveRules.bladeStrike`) is on; `!bed`, `!get bed` and the iron
kit's bed step are on (commands); the food hunt leaving the sheep a bed needs is on; the smelt shell (`smeltShell`)
is off. Details and numbers: [../early-game.md](../early-game.md) "A mob at the top of a shaft", "The furnace wait",
"A bed"; [../pve.md](../pve.md) "The blade strike".

## Context

Track E2 (ADR 0099) measured `!get kit iron` on a fresh world and left three deaths and gaps:

- A death by day in the mine step: the walk pillared up a one-wide shaft it had dug, a zombie came down it, the bot
  went from 20 to 0 in 6 s. The reflex (ADR 0079) struck it 14 times, but with the cobblestone the pillar held (0.9 a
  strike against a zombie's 20); guard was off and the flight found no way out of the shaft.
- A death at the furnace at dusk 186 s into a 33-item smelt (arrows, a witch's poison, a creeper): the bot waits by
  the furnace with the window open (ADR 0099 decision 3), in the open, and with no home or shelter the night rule has
  nowhere to take it.
- No bed: every death of Tracks E1 and E2 was at night, the night process sleeps in a bed it finds near the shelter
  or home but nothing set one down, and the food hunt took the sheep before `!kill sheep 3` looked.

## Decision

1. **The reflex strikes with the blade (`bladeStrike`, on).** A reflex strike made while the hand holds a block, a
   digging tool while no dig runs, or nothing, is made with the best sword or axe in the hotbar: the slot is swapped
   for that strike and back, all before the job's next action. Never during a dig, while eating, with a blade held,
   with an item that works by holding it, or in guard's or a flight's own fight (they choose their weapon). The other
   choices for the shaft, a stop of the climb or a block over the head, change what the walk does on every pillar;
   the strike only changes what a strike already made hits with. Measured on a replica shaft, 5 runs a side, and on
   the gauntlet's live-kit rows, 15 a side (no change there: the live kit holds a sword).
2. **The furnace wait: the night rule leaves, the smelt shell is the option (`smeltShell`, off).** With a home or a
   shelter set, the night rule already takes the bot there at dusk; the furnace smelts on and the smelt resumes at
   its furnace after (ADR 0099 decision 5). That is the "load and leave" way; its one fault, found measuring it, is
   fixed: at dawn the night process let go while its night shell was still shut (the dawn wait, the dig), and the
   resumed smelt planned from inside the shell and ended `unreachable`; the night process now keeps control while
   its shell is shut (bounded by the shell's own dawn wait). With neither
   set there is nowhere to leave to: with `smeltShell` on, a smelt that will not end before dusk (200 ticks an item
   plus 400 against the ticks left) or one started by night, with no shelter or home within 16 of the furnace, waits
   in Track M1's shell on a cell next to the furnace (the furnace is one of its walls, so the window still opens; the
   cell over the furnace gets a brace on its diagonal first, since a click on the furnace's top opens it),
   and digs one side it placed open at the end: by day at once, by night at dawn, with a hostile within 16 then up
   to the night shell's dawn wait. It ships off because it builds and digs (the rule for anything that can strand
   the bot).
3. **A bed (`!bed`, `!get bed`, the iron kit's bed step).** `!bed` sets the bed carried down where the night rule
   will find it: by home when one is set (the bot walks within 3 of it), else by the shelter, else where it stands,
   with the `bed` waypoint set there (an owner's own waypoint is kept). The spot is a pair of cells beside the
   centre with a full top under both, free or holding a cover that is dug first. By day the bot clicks it once: the
   click is refused (not night) and the server moves the spawn point anyway. `!get bed` is an obtain job: the wool
   from sheep (`!kill sheep 3`; with none within 32 it walks to the nearest remembered flock, twice at most), the
   craft, then `!bed`. The iron kit gets the bed as its last, soft step, planned only once the other targets are met
   or dropped (`ObtainTarget.last`; planned with the rest, its logs and sheep came first and the e2e kit took 575 s
   against 274).
4. **The food hunt leaves the bed's sheep.** With no bed known (where the night rule looks) or carried, the hunt
   leaves 3 wild sheep less the wool carried of one colour (`sheepForBed`), on top of `foodLeave`.
5. **The job never dyes.** A recipe with a dye in it (a `_dye`, bone meal, ink, cocoa, lapis, a dye tag) is left out
   of the obtain job's plans (`noDyeRecipe`): on the server's full recipe set each wool colour and each bed re-dyes
   from the others, and the chain planner tried them all for every plan, 15 to 53 s with the event loop blocked
   (nothing in the unit fixtures has those recipes). `!craft` keeps every recipe.
6. **Shears are not used.** A sheep sheared gives 1 to 3 wool and lives; the kill gives 1 and is food. The job kills;
   shears are for a later track (they need 2 iron the kit would rather spend on armour).

## Consequences

- Measured (docs/early-game.md): the shaft replica with obsidian walls 0 of 5 at the top with the rule off, 5 of 5
  with it, no damage; the gauntlet's live-kit rows unchanged (15 a side); the smelt by night with mobs, 5 runs a way:
  in the open 2 deaths, walled in 0 and no damage, leaving for a walled-in shelter 0 and no damage (after the dawn fix); the bed on a fresh world 4 of 4 made (83 to 146 s before the dye rule, 54 s after it), 7
  nights slept and skipped, 0 deaths, against 2 deaths in 3 nights without one.
- The reflex now changes the hotbar slot for a strike. A job that reads the held item between its own actions sees
  its item back (the swap and the restore are queued in the same tick). Guard's own fight is unchanged.
- The smelt shell leaves 8 of its 10 blocks next to the furnace (one side dug open); nothing takes them down.
- A bed set down stays. The spawn point moves to it at once (by day), so a death after `!bed` respawns there.
- The herd walk is a goto inside the obtain job (two at most, a minute or two); a flock the bot has not seen is not
  found, and the job stops as before (`!kill sheep 3 got nothing`).
- Not covered: the shaft's other two ways (stop climbing, block the top); a shell that also covers a second furnace;
  wool from shears; a bed carried on trips (`!trip`); a bed near the furnace when home is far.

## Measured

The rules: [../dev/early-game.md](../dev/early-game.md) "A mob at the top of a shaft", "The furnace wait", "A bed".

**The shaft.** On the replica (a one-wide shaft 10 high, a zombie 6 over the bot's feet once they are 2 up, the stone
kit, guard off), 5 runs a side, 0 deaths either way:

| Walls | Rule | Reached the top | Damage a run | Strikes |
|---|---|---|---|---|
| stone (the walk can dig round) | off | 5 of 5, 16.6 to 17.0 s | 0, 6, 3, 0, 0 | 9 to 11 |
| stone | on | 5 of 5, 16.7 to 18.1 s | 0 | 3 to 4 |
| obsidian (only up) | off | 0 of 5 in 60 s | 9, 3, 0, 0, 0 | 21 to 40 |
| obsidian | on | 5 of 5, 7.2 to 8.3 s | 0 | 3 to 4 |

The flat case does not kill the bot with the rule off (on the fresh world the hits kept the body in the air and the
walk stood still); the gauntlet's live-kit rows (a sword held) are unchanged, 15 runs a side (docs/pve.md).

**The furnace wait** (`test/e2e/early-smelt.test.ts`, the flat test world at normal difficulty, the daylight cycle on):
a furnace next to the bot, 8 raw iron, 1 coal, 32 cobblestone, a stone sword, bread; `!smelt` at 21000 (100 s before
dawn), two zombies and a skeleton summoned 9 to 11 blocks off 3 s later. For the leave way the shelter and home are 10
blocks from the furnace with the night shell on, `!smelt` at 11500 (the furnace loaded by day), the clock moved to 21000
once the bot is walled in at the shelter, then the same mobs. 5 runs each:

| Way | Deaths | Damage a run | Lowest health | Ingots | Seconds |
|---|---|---|---|---|---|
| none (the bot waits by the furnace in the open) | 2 | 35, 23, 29, 24, 27 (arrows) | 0, 2, 1, 4, 0 | 5, 8, 8, 8, 1 | 38 to 107 (the runs that died ended there) |
| the smelt shell (`smeltShell` on) | 0 | 0 | 20 | 8 each | 120 to 163 (out at dawn, 3 runs waited for a mob to go) |
| leave (the night rule to the shelter, the night shell on there; after the dawn fix) | 0 | 0 | 20 | 8 each (taken at the furnace after dawn) | 153 to 189 (2 runs waited 30 and 36 s at dawn for a mob to go) |

In the open the flight started at least twice in every run and all the damage was the skeleton's arrows; walled in,
nothing reached the bot. The dawn fix: the night process let go of the bot while the night shell was still shut, the
smelt planned its walk from inside the shell (`cook: furnace ... unreachable`), and the job ended with the ingots in
the furnace; `NightSafety.wantsControl` keeps control while the shell is shut.

**The bed.** A fresh world (seed 7, the stone kit first, `!home set` where the kit ended, then `!get bed`, then two
nights, the clock set to 12000 each, the bot alone):

| Run | `!get bed` | Steps | Night 1 | Night 2 | Deaths |
|---|---|---|---|---|---|
| before the herd walk | stopped: `!kill sheep 3 got nothing (... no more within 32 blocks)` | 1 | awake 601 s, lowest 9 | awake 607 s, lowest 3, died (an arrow) | 1 |
| 1 | done in 146 s | 8 (two herd walks) | asleep after 48 s (woken twice by a skeleton, a flee between), skipped at 104 s, lowest 5 | asleep after 30 s, skipped at 34 s, lowest 13 | 0 |
| 2 | done in 108 s | 6 (one herd walk) | asleep after 28 s, skipped at 36 s, lowest 20 | asleep after 28 s, skipped at 34 s, lowest 20 | 0 |
| 3 | done in 83 s | 4 | asleep after 28 s, skipped at 38 s, lowest 20 | asleep after 28 s, skipped at 36 s, lowest 20 | 0 |
| 4 (after the dye rule; one night) | done in 54 s | 8 (two herd walks) | asleep after 28 s, skipped at 34 s, lowest 20 | - | 0 |

A night without a bed, the same world (the first row and one more run with no bed): 3 nights, 2 deaths (arrows), lowest
health 3 to 9; with the bed, 7 nights, 0 deaths, every night skipped, asleep as soon as the bed took a sleeper (28 s
after 12000) unless a mob was near. The food hunt of the stone kit took no sheep in these runs; the wool was short
because none stood within 32.

The dye rule (`noDyeRecipe`): in runs 1 to 3 the job stood still 17 to 20 s before each step while the wool was
missing, and in the iron kit's e2e 15 to 53 s before each of its last three steps (the kit 347 s against 271 without
the bed), the chain planner trying every re-dye recipe with the event loop blocked. After it `!get bed` took 54 s with
two herd walks, and the iron kit's e2e 284 s (the bed's own steps 11 s), with no gap between steps.

## Open points

- The bed: shears; a flock the bot has never seen (decision 0112 added a search walk); a bed taken along on a trip.
- The shaft: the reflex strikes with the blade now; the walk still climbs on with a mob over it, and a bot with no blade
  in the hotbar strikes with what it holds.
- The furnace wait: the smelt stands 5.5 minutes in the open when no home or shelter is set and `smeltShell` is off.
- Not proven: the smelt shell on real terrain (slopes, a furnace against a wall, water), against a creeper, or with a
  smelt longer than the case's 8; the leave way on the fresh world (the flat case only); the bed on other seeds and
  biomes, a bed spot on a slope, colours other than white; the herd walk to a flock out of view; the blade strike with
  an axe as the blade, and in a real shaft on the fresh world (the replica only). Anything on the Realm.

## Measured: the blade strike and the live kit

The rule: [../dev/pve.md](../dev/pve.md) "The blade strike". In the shaft replica with obsidian walls and the rule off the
21 to 40 strikes took 0.9 to 1.4 each (the cobblestone in the hand). The live kit (a sword held) is not changed by it: the
gauntlet's `live` rows with `MOBS_AB_RULE=bladeStrike`, 15 runs a side, bds-dig and bds-reg (BDS 1.26.60.6), from rest:

| cell | rule | deaths | damage a run | lowest health (median) | reflex strikes a run |
|---|---|---|---|---|---|
| mixed-8 | off | 0 | 4.5 | 18.4 | 18.2 |
| mixed-8 | on | 0 | 5.7 | 18.4 | 18.1 |
| witch-1 | off | 0 | 0.0 | 20 | 3.3 |
| witch-1 | on | 0 | 0.0 | 20 | 3.0 |
| witch-2 | off | 0 | 1.9 | 19.0 | 6.1 |
| witch-2 | on | 0 | 1.9 | 19.0 | 6.1 |

`mixed-8`'s gap is one run (28.6 on, the highest off 12.7); the medians are 1.6 off and 1.9 on.
