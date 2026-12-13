# 0018: Survival policy: flee v2, trip readiness, sleeping

Date: 2026-10-29 (wave 7, Track W). Status: accepted.

## Context

The Realm bot died 6 times on 2026-10-29 (2 arrows, 2 creeper explosions, 1 melee, 1 unknown). The
log showed health stuck at 5.5 for hours (no eating; fixed by the survival kit, decision 0014), a
guard fight locked on an unreachable phantom while a creeper walked up, a fight holding cooked beef
(the sword was in the main inventory), the flight running home *through* the mobs, and phantoms every
night because the bot never sleeps. The rule the owner set: survival of the bot outranks finishing any
command. `!come` may fight or flee on the way, but it must arrive alive.

Targeting, the creeper rules inside a fight and weapon choice are Track V's (skills/combat); this
record covers what the processes decide around fights: when to run, where to, when a trip may start,
and the night.

## Decision

1. **Flee v2** (tasks/pve.ts `FleeProcess`, priority 100). Triggers: health below `fleeHealth` with a
   hostile within 16, or a creeper within 6 with health below 10 (whatever `fleeHealth` says). First
   the navigator's `runAway` goal away from every threat within 24 (to 12, planned as 16 so the leg does
   not stop with the threat on its heels); then the shelter, else home, only when no threat is between
   (each threat's bearing more than 60 degrees off the home bearing, or it is farther than home);
   otherwise running on (`runAway` to nearest + 6, up to 40), checked every 2 s and re-planned when the
   nearest threat gained on the bot (every new goto stops the body a moment; a chasing zombie is almost
   as fast as a sprinting bot). When there is no farther place (an enclosed area) it goes home anyway:
   the planner's mob avoidance (decision 0014) takes the way around. When the planner cannot start (knocked into
   the air) it sprints straight away by hand for 15 ticks; after 4 such tries with a threat within 4 it gives
   up the flight so guard defends in place. While fleeing and 8 clear of every hostile
   it eats below health 10; the kit's automatic eating is held for the flight. **Hysteresis**: after a
   flight the bot keeps away from melee hostiles (one within 12 starts a flight again, not a fight)
   until the health is back to `fleeHealth` + 6, for up to a minute; archers do not count (running from
   a skeleton in a line only gives it targets).
   **Duel instead**: one melee mob alone with health for 3 more of its hits (the last hit taken, else 3) is fought,
   not run from: a zombie chases as fast as a sprinting bot, so running from one only trades hits for
   distance; flights are for crowds, archers at low health and creepers.
2. **Trip readiness** (tasks/process/readiness.ts). A user process that will walk more than 16 blocks
   (come, the start of follow, a goto through `pve.walk`, kill with the nearest target beyond 16)
   first puts on the best armour and eats to a full food bar when food or health is below 14 (status
   `preparing: eating`, reply `... (eating first)`). At night (the sleep window) without a chestplate,
   worn or in the inventory, `!come`, `!follow` and `!kill` are refused with a reply unless the command
   ends with `now`; `now` also makes the night process yield. Walks (`!goto`, `!home go`, `!top`) are
   never refused: going home at night is the safe move.
3. **Far players** (tasks/process/locator.ts). BDS sends players as entities only within about 75
   blocks; the locator bar (`player_location`, `locator_bar`) gives every other player's position.
   `!come` walks to the locator position, then to the tracked player.
4. **Sleeping** (skills/survival/sleep.ts, tasks/process/night.ts). The night process prefers a bed
   (within 8 of the shelter or home, or at the `bed` waypoint) to standing in the shelter: in the sleep
   window it walks next to the bed, clicks it and stays asleep until the server wakes the bot (morning,
   or the whole server asleep: night skipped). Refused because of monsters: it defends in place and
   tries again every 20 s. `!sleep` asks for it once tonight even with auto-sleep off; `!sleep on|off`
   switches auto-sleep. While asleep the reported position is held at the server's sleeping position.

## Consequences

- Fewer deaths in crowds: in the gauntlet e2e (6 zombies, 2 skeletons along an 80-block `!come` at
  midnight, normal difficulty, iron armour) the bot arrives alive; the cost is time (flights of 20 to
  40 blocks while recovering) and arrivals of 1 to 3 minutes instead of 20 s.
- A guard bot with 8 to 14 health runs from a zombie instead of fighting it. That is deliberate (the
  deaths came from fighting on at low health); `fleeHealth` still sets the trigger.
- Sleeping resets the phantom insomnia counter (phantoms spawn only for players who have not slept for
  3 in-game nights), so a bot that sleeps every night meets no phantoms; with the owner asleep too the
  night is skipped (BDS `playerssleepingpercentage` 100 by default: every player in the overworld).
  An awake owner keeps the bot in bed until the morning; the owner can wake it with any urgent
  command (`!come now`).
- Clicking a bed sets the respawn point to it, even when sleeping is refused; the `spawn` waypoint
  follows it.
- The input loop does not model the sleeping pose; the sleep controller holds the reported position
  through `InputLoop.setTickExtras` (one provider at a time: nothing digs in bed). A proper sleeping
  state in the movement model is left to the movement track.
- The combat weaknesses seen in the gauntlet (a fight locked on one zombie while another hits the bot
  for 10 s) belong to Track V; flee v2 and the hysteresis keep the bot alive meanwhile.

## Measured: sleeping

gaunt-sleep e2e on bds-gaunt, every run. Home = shelter, bed 4 blocks east, time set to 18000 with the daylight cycle
on, a zombie boxed in glass 5 blocks from the bed:

| What | Result |
|---|---|
| refused (monsters) | 1.7 to 1.8 s after the time change, the bot waiting 0.4 blocks from the bed head (`waiting to sleep (monsters near)`) |
| zombie removed | asleep 22.3 to 22.4 s after the time change (the 20 s retry; truth `isSleeping`, at the head, feet -59.294 on a -60 floor) |
| the night skipped (the bot alone) | the bot up 5 s later at time of day 2 to 8, next to the bed; 2 corrections in all (into and out of the bed); the night process ended |
| `!sleep off`, then night | still awake after 3 s |
| `!sleep` | `going to bed` -> `sleeping (bed ...)` after 1.9 s -> `good morning (slept 5 s)` after 6.9 s |

Before the pose was held at the server's position the server corrected the body once every 16 ticks while asleep (37
corrections in 30 s); after, 0 while asleep, 1 on entering and 1 on leaving the bed.

## Measured: the survival policy

On bds-gaunt (BDS 1.26.60.6, normal difficulty; the tests in [../dev/pve.md](../dev/pve.md) "The survival policy on
bds-gaunt"):

| What | Result |
|---|---|
| Gauntlet: `!come` 80 blocks, 6 zombies + 2 skeletons summoned along the route, iron armour + sword, 8 bread, guard 16, midnight (final rules, two gate passes of 5 runs) | 10/10 alive at the end of every run, 0 deaths; 9 arrived after 85 to 155 s (mean 117 s), 1 never started the last stretch because the test harness could not get BDS to report the player (the harness now reconnects the player then); 3 to 8 fights (all kills), 4 to 11 flights per run; damage taken 23 to 41 (zombies 9 to 22, skeletons 1 to 32); lowest health 6.0 to 8.1, health at arrival 11 to 18 |
| The same, earlier rule sets | no hysteresis: died in 1 of 1 (fleeing at 7.9, fighting again at 8.1); hysteresis from every hostile within 16: 29 flights, stuck (running from archers); without the duel rule: 2 of 4 stuck for 240 s with a zombie on the heels of 60 s flights; duel rule without the losing / ignored checks: 3 deaths in 3 runs (a zombie the guard ignored hit the bot 10 times; an armed zombie, 5.2 per hit through iron, killed it during the first plan of a flight) |
| Flee ring (home behind a slowed zombie, health 7, no food), 2 rings per run | distance to the zombie 4.0 -> 9.1 to 9.8 after 2 s, to home 12.0 -> 18.9 to 19.5 (away first); home after 13.9 to 15.0 s around the ring; 0 damage |
| Trip readiness: food 6, `!come` from 30 blocks | reply `coming to ... (eating first)`, status `preparing: eating`; 3 bites (bread), food 6 -> 20 after 5.3 to 5.4 s, 0.00 blocks moved while preparing; next to the player after 11.2 s |
| Night without a chestplate | `!come` refused (`come: it is night and I have no chestplate; add "now" to go anyway (!come now)`), 0 blocks moved; `!come now` arrived after 5.3 to 5.5 s |
| Entity range of a second player | tracked at 70 blocks, not at 80 (chunk radius 10 and 16 alike); the locator bar reported it at 120 and 300. After teleports BDS sometimes sends no locator update at all (in 2 of 4 gauntlet passes it stopped after the first run; a fresh join is reported again) |

The same gauntlet with the path-reachable targets of [0036](0036-guard-path-reachable-targets.md): 5 of 5 arrived alive,
mean 80.5 s against 117 s here (0036 "Measured").

## Addendum (2026-12-13): a flight's goal near and on land (Track RF16)

On a Realm a flee from archers with home thousands of blocks off ran its `home` leg toward it, and an `away` leg ended
in a lake while land was open round it.

1. **Home and the shelter are a flight's goal only within 200 blocks** (`FLEE_DEST_MAX`, level distance). Farther, a
   flight runs its `far` legs and ends 2 s out of danger, as with no home: a walk of thousands of blocks under fire
   is no refuge, and the 60 s bound cut it off in the open.
2. **The `away` and `far` legs end on land**: the navigator's `runAway` goal takes no cell with water or lava in the
   feet (`dry`). When none is found (`unreachable`: an island, a flooded cave) the rest of that flight's legs may end in
   water, as before.

Measured on bds-gaunt, `mobDodge` on, bare, the dodge's slope and water cells, 2 runs a cell, home 3 000 blocks off:
before, one run ran its `home` leg (336 blocks in 60 s) and the next never ended within the test's bound (the bot left
the gauntlet); after, 0 `home` legs in 4 runs, the flights out of danger ended after 3.2 to 3.5 s (16 to 18 blocks), 0
deaths, 0 ticks in water. The cells' archers stay in reach, so each run still ends its last flight at the 60 s bound.
Unit: rf16.test.ts (fails on the base source). Details in [../dev/pve.md](../dev/pve.md) "The flee".
