# 0119: The mine's dangers: a lone archer and a witch fought for the work, a creeper under the feet (Track E12)

Date: 2026-11-21. Status: accepted. Two new settings, `workGuard` and `creeperRise`, both off by default (`workGuard` on by default since the addendum below). No fight,
flee or reflex rule changes while they are off. Details and numbers: [../early-game.md](../early-game.md) "The mine's
dangers (Track E12)" and [../pve.md](../pve.md) "A job at work and the shooters" and "A creeper under the feet".

## Context

Track E11's fresh-world bots died after the night at their mine, not on the way there: an arrow while mining, a
witch's potion while mining, a creeper's blast while the bot dug its own pillar down onto it (a zombie at its foot
too), and a fall in a flight after two skeletons at the shelter's door had shot the job as it went on. Each was built
as a scene on the flat test server (`test/e2e/early-mine.test.ts`: the early kit, a stone sword and no armour, guard
off as it ships, difficulty normal) and measured with the rules as they were, n5 or more a scene:

- **The bot knew.** In every scene the mobs were in the bot's entity list from the first tick after they were
  summoned, 6 to 17 blocks off. Nothing was missed; the rules chose not to act.
- **A witch at 8.** 26 to 29 damage a minute, the lowest health 1 in 5 of 5, no fight. With guard off the flee leaves
  a witch the bot "fights first" (`firstTarget`: a blade, her range, the health, a line on her) alone, a rule written
  for guard on, and with guard off nobody fights her: she was neither fought nor run from.
- **Archers at 10 to 12.** One skeleton: 24 to 29 damage a minute, the lowest 4 to 6; two: 20 to 30, the lowest 3
  to 5. The reflex strikes only what comes in reach and the flee starts below 8, so the work went on under fire
  until the flee, then came back to the ore and was shot again (2 to 11 flights a minute).
- **The door at dawn.** Two skeletons at 2 and 7 blocks from the night shell (`jobMorning` on): the reflex struck the
  near one in reach, and the job went on with the other still shooting: 0 to 23 damage in its first 45 s, the lowest
  4 to 20.
- **The pillar.** A creeper cannot climb; it waits at the pillar's foot and lights as the body comes down to about 3
  blocks over it. The reflex strikes it as it comes in reach: most runs took 1.6 or less, 2 of 21 took 17 and 18.6.

## Decision

1. **`workGuard` (off): guard's own fight takes the shooters at the work (`PveController.workThreat`).** With guard off,
   a job at work (a user process other than `kill`, `goto`, `come`, `follow`; not under `!pause`; a blade in the
   hotbar), guard's process (priority 60, its approach and the reflex as they are) fights:
   - a witch the bot fights first by `firstTarget` (within 10 of height), before anything else;
   - else, at 14 health or more (`WORK_ARCHER_HEALTH`), the nearest archer (skeleton, stray, bogged, pillager)
     within 16 and 6 of height with a line on the bot that aims at it or hit it in the last 10 s, **only while it is
     the only archer within that range**, seen or not, aiming or not (`WORK_ARCHERS_MAX` 1); a fight for the work on
     an archer ends when a second comes within the range.

   A fight for the work does not walk home after it; mobs guard ignores stay ignored. Not chosen: a second combat
   loop, or changing `canDuel` or the flee's triggers (below `fleeHealth` the flight on foot comes as before).
   - Why a lone archer, measured on the way: with every aiming archer fought, two skeletons gave the damage and the
     lowest health of no fight (30, 29, 25, 25, 19 against 30, 26, 20, 26, 25; the lowest 3 to 8 against 3 to 5) and
     nothing mined: the first died in 5 of 5, and its 7 to 10 s of approach and fight cost about 8 health while the
     second shot. Counting only the archers that aimed and were in sight changed little, and one run of 5 died (a
     second fight begun at 12 health against a skeleton 16 off ended at 3 in the flee); counting those in sight still
     let a fight begin in 3 of 5, because a second archer comes into range after the first. Hence every archer in
     range counts, the health bar, and the end of the fight when a second comes.
2. **`creeperRise` (off): up 2 when a creeper's fuse burns under the feet (`tasks/creeper-rise.ts`).** A process at the
   flee's priority (added after it, so a tie is its): while a live creeper at least 2 blocks below the feet and within
   3 level has its fuse lit, with 2 throwaway blocks and the two cells over the head free, the body goes 2 blocks up
   by the navigator's own pillar move (place only, no digging) and stands until that creeper is gone or 3 s pass;
   then the job plans again. Not for a creeper on the bot's level (going up next to it stays in its blast: that is
   the flee's back-off, `creeperReach`).

## Consequences

- With `workGuard` on, in the scenes (n5 a side): a witch 0 to 5 damage a minute against 26 to 29, the lowest 17 to
  20 against 1; one archer 0 to 4 against 24 to 29, the lowest 16 to 20 against 4 to 6; the door 0 to 5 against 0 to
  23, the lowest 15 to 20 against 4 to 20; two archers 24 to 29 against 20 to 30, the lowest 3 to 4 against 3 to 5
  (the rule does not act). No death in any arm of the final rule.
- With `creeperRise` on (15 runs against 21): the blast comes 4 to 5 under the feet and the worst runs are gone (the
  highest 9.9 against 18.6, the lowest health 12.1 against 5.4), but its push throws the body off a one-wide top in 14
  of 15, so a run costs about 6 (mean 6.0 against 4.0; median 6.0 against 1.6). It ships off: it trades a rare
  near-fatal blast for a sure small one.
- Fresh worlds (river, plains, desert, n6 a side, Track E11's protocol with `morningWay` off): 0 deaths in either
  arm (Track E11: 2 of 6 in each, at the mine on the river world); hurt 4 of 6 off and 2 of 6 on; damage 17 and 15
  in all; the nearest hostile on the walk out a median 3.3 and 4.6. With both on, one fight for the work in 6
  mornings (a skeleton at 1.8, killed) and no rise; three earlier mornings with a looser archer count had 4 fights and
  2 rises, no death.
- Both ship off. `workGuard` is not worse in any scene and better in three, and the fresh worlds show nothing worse,
  but it changes how the bot fights and walks up to 16 blocks to an archer over ground the scenes do not have; on real
  ground it fought once in 6 mornings, too few to call it not worse there. It is the first candidate to turn on after
  a series on rough ground or the Realm. `creeperRise` costs more on average than it saves.
- No pve rule counts the parched (the desert's archer) as an archer: it is in `ARCHER_TYPES` (skills/combat/hostiles.ts)
  but not in pve's `DUEL_ARCHERS`, which the duel, the flee's shooter scan and `workGuard` use (one desert morning
  took 7 from one). Not changed here: it touches every archer rule.
- Not proven: anything on the Realm; armour (every scene was bare); more than one witch, or a witch with archers; a
  fight for the work over rough ground (one on the fresh worlds); the rise on a ledge wider than one block, where the
  push may leave the body standing; two creepers under the feet; a death in any scene (none of them killed the bot,
  so their measure is the damage and the lowest health).

## Addendum: `workGuard` on by default

`workGuard` is on by default. It acts only while guard is off, and then uses guard's own fight, the one a bot with
guard on already runs over real ground, held to a narrower case than guard (a witch firstTarget accepts, or a lone
archer that aims at the bot or hit it in the last 10 s, in sight, within 16, at 14 health or more; a second archer
stops it). It was not worse in any scene, better in three (the witch, one archer, the door at dawn), and on the fresh
worlds hurt 2 of 6 mornings against 4 of 6 with no death either way. A bot with guard on is unchanged. `creeperRise`
stays off: it cost more than it saved.

## Measured: the shooters at the work

The rules: [../dev/pve.md](../dev/pve.md) "Shooters at the work". Built scenes (`test/e2e/early-mine.test.ts`; the flat
world, the early kit: stone sword, pickaxe and axe, no armour, guard off, `!mine iron_ore 24` in an open patch, difficulty
normal, n5 a side; a run ends when the bot died, every mob of the scene is dead, or after 60 s; the door: 45 s after the job
went on):

| scene | rule | deaths | damage a run | lowest health | flights | what happened |
|---|---|---|---|---|---|---|
| a witch 8 off | off | 0 | 29, 29, 29, 26, 28 | 1 in all 5 | 1 a run | no fight; she threw while the mine went on |
| a witch 8 off | on | 0 | 0, 0, 0, 2, 5 | 20, 20, 20, 20, 17 | 0 | one fight a run: she died to 5 strikes, 4.0 to 5.4 s after she came |
| one skeleton 12 off | off | 0 | 25, 24, 29, 26, 25 | 5, 4, 4, 4, 6 | 2 to 11 | no fight; the mine and the flee in turn |
| one skeleton 12 off | on | 0 | 4, 4, 4, 0, 4 | 16, 16, 16, 20, 16 | 0 | one fight a run: it died to 4 strikes, 4.9 to 6.1 s after it came |
| two skeletons 10 and 12 off | off | 0 | 30, 26, 20, 26, 25 | 3, 5, 4, 5, 5 | 5 to 11 | no fight; the mine ended `low_health` with 6 to 19 of 24 mined |
| two skeletons 10 and 12 off | on | 0 | 29, 26, 28, 24, 28 | 3, 4, 4, 4, 3 | 7 to 10 | no fight (two archers within 16) |
| two skeletons at the night shell, 2 and 7 off, at dawn | off | 0 | 0, 16, 23, 18, 19 | 20, 7, 4, 8, 4 | 0 to 3 | the reflex struck the near one; the job went on under the other's arrows |
| two skeletons at the night shell, 2 and 7 off, at dawn | on | 0 | 5, 0, 3, 0, 3 | 15, 20, 17, 20, 17 | 0 | one fight a run, at 3.4 to 15.8 blocks, when the bot counted one archer within 16 (the other killed by the reflex in 2 runs before the job went on) |

The ways measured on the way to the lone-archer rule: with every aiming archer fought, two skeletons gave 30, 29, 25, 25
and 19 damage (the lowest 3 to 8, nothing mined in 5 of 5; the first died in 5 of 5); counting only the archers that aimed
and were in sight: 24 to 28, the lowest 0 to 5, and one death (the second fight began at 12 health against a skeleton 16
off and ended at 3 in the flee); counting those in sight, aiming or not, with the health bar: a fight began in 3 of 5 (27,
28, 28, 17, 12; the lowest 4 to 9).

## Measured: a creeper under the feet

The rule: [../dev/pve.md](../dev/pve.md) "A creeper under the feet". The scene `early-mine.test.ts` `pillar`: a one-wide
cobblestone pillar 8 high, 4 iron ore beside its foot, `!mine iron_ore 4`, a creeper at the foot, a zombie too in 18 of
the 21 runs off and in all 15 on:

| rule | runs | deaths | damage a run | over 14 | lowest health |
|---|---|---|---|---|---|
| off | 21 | 0 | median 1.6, mean 4.0, the highest 18.6 and 17.1 | 2 | 5.4 |
| on | 15 | 0 | median 6.0, mean 6.0, the highest 9.9 | 0 | 12.1 |

Off: 12 runs of 21 took 1.6 or less (it died to the strikes, or blew 5 or more off), 7 took 3 to 5.9, and 2 took 17.1 and
18.6. On: the blast 4 to 5 under the feet, 1.6 to 3.6 in 13 of 15 runs (7.9 once, none once); the push threw the body off
the one-wide top in 14 of 15 (a fall that costs 2 to 4).

## Measured: the scenes as they were, and the fresh worlds

The early game's side of these numbers ([../dev/early-game.md](../dev/early-game.md) "The mine's dangers"). The scenes
(`early-mine.test.ts`, the flat test server, the early kit: stone sword, pickaxe and axe, 16 cobblestone, bread; no
armour, guard off as it ships, difficulty normal while a run lasts, the undead given fire resistance so the sun does not
take them; a run ends when the bot died, every mob of the scene is dead, or after 60 s, the door 45 s after the job went
on), with the rules as they were, n5 or more a scene:

| scene | runs | deaths | damage a run | lowest health |
|---|---|---|---|---|
| `pillar`: a one-wide pillar 8 high, ore at its foot, a creeper (and a zombie) waiting there | 21 | 0 | median 1.6; 17.1 and 18.6 in 2 | 5.4 |
| `archers`: two skeletons 10 and 12 off, `!mine iron_ore 24` in the open | 5 | 0 | 20 to 30 | 3 to 5 |
| `archer`: one skeleton 12 off, the same mine | 5 | 0 | 24 to 29 | 4 to 6 |
| `witch`: a witch 8 off, the same mine | 5 | 0 | 26 to 29 | 1 in all 5 |
| `door`: a job paused in its night shell, two skeletons 2 and 7 off at dawn (`jobMorning` on) | 5 | 0 | 0 to 23 | 4 to 20 |

None of the scenes killed the bot (it died on fresh worlds with rough ground, falls in a flight and more mobs); their
measure is the damage and the lowest health. With `creeperRise` on every run rose, 1 to 7 times (a fuse that went out
lit again when the body came back down after 3 s); 29 of 30 rises went up 2 blocks (about 26 ticks), one timed out and
stood.

**Fresh worlds.** Decision 0117's protocol (a fresh copy of the world a run, the stone kit given, home and shelter at the
spawn, `jobDusk`, `nightShell`, `jobMorning` and, late, `shellBlocks` on, `morningWay` off, `!get kit iron`, the night
shortened the same way in both arms; counted from the job's `dawn: going on` for 120 s), on the river, plains and desert
worlds, two runs a world a side, the arms in turn; "on" is both settings on. Listed river, plains, desert, river, plains,
desert.

| Arm | Deaths | Hurt | Damage | Lowest health | The walk (s) | Nearest hostile on the walk | Within 8 in the 120 s | Work fights, rises |
|---|---|---|---|---|---|---|---|---|
| off | 0 of 6 | 4 of 6 | 0, 4 (a skeleton), 0, 3 (a zombie), 3 (a zombie), 7 (a parched) | 20, 16, 20, 17, 17, 13 | 55, 22, 120, 52, 24, 76 | 1.9, 2.8, 5.9, 3.7, 4.8, 1.0 (median 3.3) | 44 of 124 censuses (35 %) | - |
| on | 0 of 6 | 2 of 6 | 0, 3 (a zombie), 0, 12 (a skeleton 3, zombie villagers 9), 0, 0 | 20, 17, 20, 11, 20, 20 | 50, 21, 58, 58, 22, 72 | 8.3, 4.9, 5.1, 1.8, 0.7, 4.3 (median 4.6) | 31 of 144 (22 %) | 1 fight (a skeleton 1.8 off, killed in 2 strikes), 0 rises |
| on, an earlier archer rule (n3: every archer that aimed and was in sight counted) | 0 of 3 | 1 of 3 | 14 (skeletons), 0, 0 | 10, 20, 20 | 116, 23, 28 | 3.4, 1.7, 4.2 | 30 of 71 | 4 fights, 2 rises (one up, one timed out standing; no creeper damage either time) |

Against decision 0117's arms (the same protocol, n6 each: 2 deaths of 6 in each, all on the river world at the mine): no
death in these 15 mornings, in either arm. The difference is in the mornings, not in these rules: the off arm runs
decision 0117's rules with `morningWay` off. The rules were met rarely on real ground: with the final rule one fight in
6 mornings, no rise; the mornings' damage came from melee mobs (zombies, zombie villagers) as much as from archers, and
from a parched in the desert.

## Open points

- Left: three archers or more, archers with melee mobs; a creeper beside the body on its own level (`creeperReach`); a
  blast's push off a one-wide top after the rise; armour, which no scene wore; the flee's runs from archers end at 16,
  inside their range (the next arrow starts the next run: 16 to 23 runs in 2 minutes with two skeletons and no other
  rule). Two archers and the parched: decision 0120.
- Not proven: a death in any scene; armour, a better blade, more than one witch, a witch with archers; a fight for the
  work over rough ground (one fight in 6 fresh-world mornings with the final rule); the rise on a ledge wider than one
  block and with two creepers; anything on the Realm.
