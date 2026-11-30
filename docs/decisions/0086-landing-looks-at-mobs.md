# 0086: A landing looks at hostile mobs, and the elytra flee is a flight (Track M3)

Date: 2026-11-14. Status: accepted; `flyLandMobs` default off, `fleeFly` default off (as before) until both have run
on the Realm. Builds on [0047](0047-flight-landing-v3.md) (the landing search), [0057](0057-flight-manoeuvres.md)
(the brake / elevator landing), [0076](0076-land-by-time.md) (a landing priced in seconds, the alternatives),
[0084](0084-landing-over-what-stands-round-it.md) and [0085](0085-way-down-to-the-landing.md) (the landing flown in
over what stands round it), and [0079](0079-never-die-to-mobs.md) (the reflex, the floors, the elytra flee as
`!fly home`). Details and numbers: [../flight.md](../flight.md) "The landing looks at hostile mobs (Track M3)" and
[../pve.md](../pve.md) "Track M3: the elytra flee as a flight mode". The flee's decisions (9 to 14) are here and not
an addendum to 0079 because they are decisions about the flight: what 0079 said the flee needed from the flight code
(its decisions 22 and 27).

## Context

The owner's goal: the bot never dies to creepers, zombies, skeletons, phantoms and their like, and a trip is flown
from start to finish. The mob guard (0079) covers the ground. Under a flight it is paused, and the flight knew
nothing about entities: the landing search chooses a cell by its walk, the brain flies the brake and the elevator
onto it.

On the Realm (2026-11-14, about 70 night trips) that cost three landings. A flight braked 85 ticks over a cell with
a creeper on it and was blown up 4 ticks after the guard had the body back (7.4 through netherite). Two of 15
landings by the elevator were hit 2 and 4 blocks over the floor (a zombie, a phantom), pushed 0.8 to 1.0 off the
centre, and flew a go-around of 14 to 16 s. Everything else that day was 2.4 a trip at the most, on the walks.

Reproduced on a mob test server with the setting off (no armour, 10 flights a case, the landing a yard the elevator
comes down into): a creeper on the cell or 3 beside it: 19 of 20 flights touched down inside its
blast range, 9 were blown up and 5 died; a zombie on the cell: 8 of 10 hit in the elevator, 13 go-arounds, 28.8 s to
the touchdown against 11.8 with no mob.

What the flight can know: the world's entity tracker and the mob tracker run under a flight as on the ground. The
server sends the entities of the chunks it simulates: hostiles at a landing were first known 61.7 to 79.3 blocks
out. A creeper's lit fuse and a mob's target are known as on the ground.

The elytra flee (`fleeFly`) was `!fly home` typed for the owner after the flight on foot had failed. Tracks M1 and
M2 measured why it did not hold: it needed a home, it landed itself when the health was low (which is when it is
asked), the takeoff waited for a whole trip's planning, and the guard got no answer.

## Decisions

1. **The landing reads the hostiles from the trackers the bot already has** (`landmobs.ts landMobsNear`): hostile
   types only (never a player, a neutral or passive mob, an item), their feet, a creeper's fuse, the target. No new
   packet handling, nothing kept between looks but a creeper's last place.
2. **The search refuses a cell within 12 blocks of a creeper and prices the rest** (`cellPrice`, `LandingDeps.mobs`).
   12 is the blast range (7: beyond it a fuse goes out and an explosion does nothing) and the 5 blocks a creeper
   walks during the shortest elevator. A creeper within the 16 it follows costs 10 s (about the go-around it would
   cause), running out at 24; a melee mob on the cell 6 s, running out at 10 (the fight it starts); a shooter within
   8 4 s, running out at 16; the sum at most 20 s. A price in seconds because the search already ranks in seconds
   (0076): a cell without mobs a few blocks on wins when the walk it adds is shorter than the trouble. Priced cells
   are looked at later by as many seconds, so the probes go to the cells beyond a creeper's sight first. The goal's
   own cell gives way to the cells round it when it is refused or costs 5 s or more.
3. **The chosen cell is asked again every 10 ticks of the flight** (`tasks/process/fly.ts watchLanding`), and searched
   again when a creeper is within 12 of it, or (twice a flight at the most) when hostiles on it cost 5 s or more. A
   flight is planned before the mobs at its landing are known, and they move: the late look is the one that counts.
4. **In the approach and the elevator the brain keeps the touchdown out of a creeper's blast range**
   (`brain.ts mobLook`, `touchdownThreat`): a creeper within 7 of where the feet come down, now or by the touchdown at
   the pace it has closed over the last ticks, moves the landing to ground clear of every creeper known (an
   alternative of the search 20 from them, else the nearest safe ground 20, else 12 from them, within 40 blocks) and
   the body goes round to it on a rocket, twice a flight at the most. Within 1.5 of the floor it lands: a rocket from
   there is flown into the ground, and the guard has the creeper from the touchdown. A forced landing has no
   go-around: its ground is chosen 12 from every creeper and moved while the glide still reaches clear ground.
5. **Only a creeper moves a landing in the last seconds.** Other hostiles follow the body wherever it comes down and
   are the guard's on the ground; a go-around for each would cost more than they do.
6. **The reflex strikes under a flight while the body comes down onto its landing** (`controller.ts touchingDown`:
   within 8 over the landing and no faster than 0.35 a tick, and through the 10 ticks the flight holds the body
   after the touchdown), from 5.5 (eye to box; the server takes a hit to 6.2) and with the blade in the hand when one
   is in the hotbar. The server takes a strike in that state. Not in a flare's run in: a strike knocks the mob along
   the line from the body, which for a body flying in is its own path.
7. **With nothing hostile known near the landing nothing changes**: the search is not given the hook, the brain's
   look returns before it keeps anything, no strike is sent. Guarded by tests that fly the same trips with the look
   absent and with an empty list.
8. **One setting, `flyLandMobs`, default off**, until it has flown on the Realm (a go-around over a landing is new
   behaviour near terrain).
9. **The elytra flee is a flight mode with an entry point that answers** (`commands-fly.ts flee`, `fleeReady`,
   `cancelFlee`; `PveController.fleeFlight`): whether a takeoff was made, whether the body stands again, where, with
   what near it. A flee that made no takeoff answers at once and the other floors go on.
10. **The takeoff is a player's: jump, wings, a rocket**, along the first heading within 90 degrees of the way away
    from the hostiles whose simulated climb is clear, else straight up the open column, else any clear heading; from
    the ground and from rest (a body in a walk's jump or a knockback is waited for, a second at the most). It needs
    3 loose rockets and 8 blocks of open column over the body. Under a roof there is no flee.
11. **It flies to safe ground, not only home**: home when that lies 48 to 400 blocks away, on no hostile's side of the
    body (each more than 60 degrees off its bearing) and with nothing hostile known within 24 of it, else 96 blocks
    away from the hostiles. The ground is found from the air by the landing search
    with the look of decisions 2 to 6, whatever `flyLandMobs` says. So the takeoff waits for no search.
12. **It never lands for low health, places no block, and holds the body from the ask to the end of the flight** (a
    process over the flight on foot and under the flight in the air). A walk home that waits its turn is dropped
    when the flee is asked.
13. **With `fleeFly` on and a takeoff possible the flee comes before the flight on foot when there is no blade in the
    hotbar**, and against an archer or a witch in sight from 14 health down; with a blade from 6 health down, and as
    before once running has failed or the health is critical. Where it cannot go, the floors as they were.
14. **`fleeFly` stays off by default** until it has run on the Realm.
15. **On the Realm** (2026-11-15, deployed). `flyLandMobs` on, 12 night trips to goals under a mountain: all arrived,
    no death, every landing on its cell's centre; the brain moved one landing for a creeper that was closing on the
    touchdown (8 blocks on, one rocket, 19.6 s) and no creeper went off at a landing; damage 7.8 in all, a phantom's
    swing in the elevator and skeletons' arrows. The setting stays on there. `fleeFly` on with the live kit, 10
    `!test mobs` runs (skeletons, a witch, zombies, a pillager): no death, damage 1.6 at the most, the flee never
    asked, as decision 13 says for a kit with a blade. A flee has not flown on the Realm: the setting is off there
    again until a run without a blade can be arranged. Seen in the trips and not this record's: a flight started by
    the walk's re-check to a landing 1 block from the body (2 of 12 trips, 15 to 22 s and 2 rockets each).
16. **The flee flown on the Realm** (2026-11-15, `!test mobs ... bare`, the sword out of the hotbar, the armour on).
    Three flees were asked (one by the shooter rule at 13.8 health, two with `fleeHealth` raised to 19 to make any hit
    a trigger), with 14 to 21 hostiles known within 32 blocks: none refused, the takeoff begun 59 ms, 60 ms and 1.2 s
    after the ask, 96 blocks flown in 8 to 10 s on one rocket each, each landed by the brake and the elevator, no
    death. `fleeFly` is on on the Realm since; it stays off by default. Not shown there: a flee that saved the bot (the
    armour kept every run far from death).

## Rejected

- **Holding a few blocks up until a creeper has left.** A glide cannot hover: the elevator sinks 0.149 a tick at the
  least. What holds height is a go-around, which is what decision 4 flies, to another landing.
- **Coming down beside a creeper and striking first.** A fist does not keep a creeper off (2 strikes from 3.9, lit,
  4.1 damage), a body within 3 blocks lights the fuse, and in the elevator the body cannot run from it.
- **A go-around back onto the same cell.** The creeper that was there follows the body within 16 blocks; the landing
  is moved outside that.
- **Handing the body back at the touchdown tick instead of 10 ticks later.** The 10 ticks are there because the
  server may still lift the body (a touchdown it did not see); the reflex needs no hand-back to strike.
- **A strike at every hostile in reach during the whole flight.** At speed it hits nothing and knocks mobs into the
  body's path; decision 6 keeps it to the seconds in which the body is nearly still.
- **The flee as `!fly home` with fixes.** It would still need a home, plan a whole trip before moving, and say
  nothing to the guard.
- **Taking off with fewer than 3 rockets, or gliding off a ledge without any.** Not tried; a flee that runs out of
  rockets over mobs is worse than the flight on foot.

## Consequences

- **Landings** (a mob test server, no armour, the brake and the elevator into a yard, 10 flights a case and side;
  the tables in [../flight.md](../flight.md)): a creeper on the cell or 3 beside it: 19 of 20 touchdowns inside its
  blast range, 9 flights blown up and 5 deaths without the look; with it 0 of 20 inside 24 blocks, no damage, 0.4 to
  0.7 s more (the landing moved 20 to 24 blocks by the trip's look, no go-around). A creeper that appears 4 blocks
  from the landing in the approach: 10 of 10 blown up without; with the look the brain went round to a moved landing
  every time, 0 of 10 inside the blast range, no damage, 19 s and a rocket or two more. A zombie on the cell: 8 of
  10 hit in the elevator and 13 go-arounds without (28.8 s to the touchdown); with the look none hit, no go-around,
  11.4 s. A skeleton 10 off and a phantom overhead: not changed. No mob: the same flights.
- **Offline** (the brain on the physics engine with scripted hostiles, 10 seeds a row, open ground and a yard): the
  same picture; without a mob every tick is the same.
- **The elytra flee** (the gauntlet's cells where a bare-handed bot died, an elytra and rockets in every kit, the
  flee off and on alternating): bare-handed 51 deaths in 90 runs without and 1 with (two zombies, an armed one, in a
  run where the flee was not asked); the live kit 0 in 10 either way. 88 flees asked (87 bare-handed, 1 in the live
  kit), none refused, none ended in a landing among mobs.
- **The cost**: the look reads the tracked entities once a tick of the approach: 64 microseconds with 200 entities
  on the test host under the live bot's CPU policy. A search with hostiles near probes cells where it used to take
  the goal at once (about 160 ms on the test server).
- **Nothing else changed**: the landing flight suites pass as on main with the setting off and on (the one known red
  with `flyWayDown` on); the mob suites pass.
- **Not covered**: a landing that is no cell (the end of a learned or drawn entry, a hop, a route landing flown by the
  route tracker) has no look in its last seconds; shooters move no landing; a flee needs open sky and 3 rockets, and
  under a roof the floors are what they were; neither setting has run on the Realm.
- **Open**: a glide off a ledge as a flee without rockets; the brain's look for the other landing kinds; the flee's
  takeoff from water (it refuses).

## Measured: landings

How it works: [../dev/flight-landing.md](../dev/flight-landing.md) "Hostile mobs at the landing".

**The Realm first** (about 70 night trips, the private logs of the sweep and of the way-down series, decision 0085).
A flight braked 85 ticks over a landing cell with a creeper standing on it
(`landing brake (85 ticks braked / station-kept)`, `0.00 from the centre`); 50 ms after the `landed` line the guard
picked the creeper and the reflex
struck it at 0.6; the explosion came 4 ticks later (7.4 through netherite, a crater). The fuse had lit while the body
was still sinking, about 1.3 s before the hand-back; the flight holds the body 10 ticks after the touchdown, so the
guard came back with 4 ticks of the fuse left. Two of 15 landings by the elevator were hit 2 and 4 blocks over the
floor by a zombie and a phantom, pushed 0.8 to 1.0 off the centre (`brake wall, cost 202`) and sent round again (14 to
16 s). In the first trials on the test server (the reflex's ground reach of 3.9, the rocket in the hand) a zombie under
the elevator was struck once, 6 ticks before its swing, and hit all the same (3 damage, and the go-around).

**Offline** (`fly-land-mobs.test.ts`, `M3_BENCH=1`; the brain on the physics engine, 10 seeds a row, the test host). A
flight of 150 blocks from 70 up to a cell on flat ground (`open`: the flare) and to a yard between roofs (`yard`: the
brake over them and the elevator), with scripted hostiles that follow the server's measured rules (`fly-mobs-sim.ts`)
and the trip's own late look. The body has no armour and stands where it landed for 3 s after the touchdown; nothing
but the reflex defends it, so the damage is the landing's.

| ground | case | look | n | touchdowns inside a creeper's blast range | flights hurt | damage a flight | explosions | seconds to the touchdown | landings moved (the late look / the brain's round) | from the first cell at the end | strikes in the air |
|---|---|---|---|---|---|---|---|---|---|---|---|
| open | creeper on the cell | off | 10 | 10 | 10 | 8.6 | 10 | 8.5 | 0 / 0 | 0.6 | 0 |
| open | creeper on the cell | on | 10 | 0 | 0 | 0 | 0 | 8.8 | 10 / 0 | 24.1 | 0 |
| open | creeper 3 beside it | off | 10 | 10 | 10 | 3.9 | 10 | 8.5 | 0 / 0 | 0.6 | 0 |
| open | creeper 3 beside it | on | 10 | 0 | 0 | 0 | 0 | 8.5 | 10 / 0 | 21.2 | 0 |
| open | zombie on the cell | off | 10 | 0 | 10 | 3 | 0 | 8.5 | 0 / 0 | 0.6 | 0 |
| open | zombie on the cell | on | 10 | 0 | 0 | 0 | 0 | 7.8 | 10 / 0 | 9.7 | 0 |
| open | zombie on the cell, a blade | off | 10 | 0 | 10 | 3 | 0 | 8.5 | 0 / 0 | 0.6 | 0 |
| open | zombie on the cell, a blade | on | 10 | 0 | 0 | 0 | 0 | 7.8 | 10 / 0 | 9.7 | 0 |
| open | skeleton 10 off | off | 10 | 0 | 10 | 4 | 0 | 8.5 | 0 / 0 | 0.6 | 0 |
| open | skeleton 10 off | on | 10 | 0 | 10 | 4 | 0 | 8.5 | 0 / 0 | 0.6 | 0 |
| open | phantom overhead | off | 10 | 0 | 3 | 0.6 | 0 | 8.5 | 0 / 0 | 0.6 | 0 |
| open | phantom overhead | on | 10 | 0 | 3 | 0.6 | 0 | 8.5 | 0 / 0 | 0.6 | 0 |
| open | no mob | off | 10 | 0 | 0 | 0 | 0 | 8.5 | 0 / 0 | 0.6 | 0 |
| open | no mob | on | 10 | 0 | 0 | 0 | 0 | 8.5 | 0 / 0 | 0.6 | 0 |
| yard | creeper on the cell | off | 10 | 10 | 10 | 22.7 | 10 | 25.2 | 0 / 0 | 0 | 0 |
| yard | creeper on the cell | on | 10 | 0 | 0 | 0 | 0 | 27.9 | 10 / 0 | 23.8 | 0 |
| yard | creeper 3 beside it | off | 10 | 10 | 10 | 23.3 | 10 | 25.2 | 0 / 0 | 0 | 0 |
| yard | creeper 3 beside it | on | 10 | 0 | 0 | 0 | 0 | 25.3 | 10 / 0 | 21 | 0 |
| yard | zombie on the cell | off | 10 | 0 | 10 | 6 | 0 | 25.2 | 0 / 0 | 0 | 0 |
| yard | zombie on the cell | on | 10 | 0 | 0 | 0 | 0 | 24.8 | 10 / 0 | 10 | 17 |
| yard | zombie on the cell, a blade | off | 10 | 0 | 10 | 6 | 0 | 25.2 | 0 / 0 | 0 | 0 |
| yard | zombie on the cell, a blade | on | 10 | 0 | 0 | 0 | 0 | 24.8 | 10 / 0 | 10 | 17 |
| yard | skeleton 10 off | off | 10 | 0 | 10 | 4 | 0 | 25.2 | 0 / 0 | 0 | 0 |
| yard | skeleton 10 off | on | 10 | 0 | 10 | 4 | 0 | 25.2 | 0 / 0 | 0 | 0 |
| yard | phantom overhead | off | 10 | 0 | 10 | 2 | 0 | 25.2 | 0 / 0 | 0 | 0 |
| yard | phantom overhead | on | 10 | 0 | 10 | 2 | 0 | 25.2 | 0 / 0 | 0 | 0 |
| yard | no mob | off | 10 | 0 | 0 | 0 | 0 | 25.2 | 0 / 0 | 0 | 0 |
| yard | no mob | on | 10 | 0 | 0 | 0 | 0 | 25.2 | 0 / 0 | 0 | 0 |

Without a mob the flights are the same tick for tick. A skeleton 10 blocks off and a phantom overhead move no landing
and their damage is unchanged: a skeleton's cell price is under what the walk back to the goal costs, and the goal is
where the walk ends anyway. Offline a zombie on the cell hit 10 flare landings of 10 with strikes in the air and 7 of 10
without.

**On the server** (`test/e2e/gaunt-landmobs.test.ts`, bds-gaunt, BDS 1.26.60.6). `!fly <x y z>` over 120 blocks of flat
ground to a cell with 8 pillars 5 high on a ring 6 blocks out (so that the landing is the brake and the elevator), at
night; the bot with no armour, a netherite sword, guard on (radius 16), the reflex as it ships. The case's mobs are
summoned at the cell while the bot is 120 blocks away (a ticking area keeps the place alive; the mobs wander a little
before the flight arrives). One case more, for the brain's own look: a creeper summoned 4 blocks from the landing once
the flight is in its approach 14 blocks out, too late for the search and for the trip's look. 10 flights a case and
side, the sides alternating. `damage at the landing`: the server's hurt log up to 2 s after the flight ended; `after`:
the next 15 s (the walk back to the goal, with the guard).

| case | look | n | touchdowns inside a creeper's blast range (nearest creeper at the touchdown) | flights hurt at the landing | damage at the landing: mean (largest) | deaths | damage in the 15 s after | seconds to the touchdown: mean (range) | from the cell at the touchdown: mean (largest) | reflex strikes under the flight (landed) | go-arounds / rounds for a creeper |
|---|---|---|---|---|---|---|---|---|---|---|---|
| a creeper on the cell | off | 10 | 10 (1.1 to 5.9) | 4 | 6.5 (24.8) | 2 | 0 | 11.9 (11.3 to 12.6) | 0 (0) | 5 (0) | 0 / 0 |
| a creeper on the cell | on | 10 | 0 (24 to 31.6) | 0 | 0 (0) | 0 | 0 | 12.6 (11.7 to 14.5) | 22.9 (24) | 0 (0) | 0 / 0 |
| a creeper 3 beside it | off | 10 | 9 (0.9 to 9.4) | 5 | 9.6 (25.4) | 3 | 0 | 12 (11.4 to 12.5) | 0 (0) | 3 (0) | 0 / 0 |
| a creeper 3 beside it | on | 10 | 0 (24 to 31.4) | 0 | 0 (0) | 0 | 0 | 12.4 (11.6 to 13.8) | 20.6 (21) | 0 (0) | 0 / 0 |
| a creeper that appears 4 from the landing in the approach | off | 10 | 10 (1.1 to 2) | 10 | 17.4 (24.3) | 2 | 0 | 11.8 (11.2 to 12.2) | 0 (0) | 7 (0) | 0 / 0 |
| a creeper that appears 4 from the landing in the approach | on | 10 | 0 (16.2 to 22.9) | 0 | 0 (0) | 0 | 0 | 30.9 (24.6 to 35.3) | 16.7 (22.8) | 0 (0) | 9 / 11 |
| a zombie on the cell | off | 10 | 0 | 8 | 4.2 (9) | 0 | 0 | 28.8 (11.3 to 70.5) | 2.8 (28.1) | 2 (0) | 13 / 0 |
| a zombie on the cell | on | 10 | 0 | 0 | 0 (0) | 0 | 0 | 11.4 (7.7 to 12.1) | 6.7 (10) | 22 (8) | 0 / 0 |
| a skeleton 10 off | off | 10 | 0 | 6 | 3.4 (13) | 0 | 1 | 11.9 (11 to 12.5) | 0 (0) | 1 (0) | 2 / 0 |
| a skeleton 10 off | on | 10 | 0 | 4 | 1.8 (7) | 0 | 0 | 11.9 (11.1 to 12.4) | 0 (0) | 6 (2) | 0 / 0 |
| a phantom 12 over it | off | 10 | 0 | 2 | 1.2 (6) | 0 | 0 | 13.5 (10.9 to 29.3) | 0 (0) | 1 (0) | 1 / 0 |
| a phantom 12 over it | on | 10 | 0 | 0 | 0 (0) | 0 | 0 | 12 (11 to 12.4) | 0 (0) | 3 (3) | 0 / 0 |
| no mob | off | 10 | 0 | 0 | 0 (0) | 0 | 0 | 11.8 (11.1 to 12.3) | 0 (0) | 0 (0) | 0 / 0 |
| no mob | on | 10 | 0 | 0 | 0 (0) | 0 | 0 | 12.1 (11.6 to 12.4) | 0 (0) | 0 (0) | 0 / 0 |

- **A creeper on the cell or 3 beside it, the look off**: 19 of 20 flights touched down inside its blast range (the
  creeper 0.9 to 5.9 from the feet; it had wandered 9.4 off once), 9 were blown up (mean damage over all 20 flights 8,
  up to 25.4) and 5 died.
- **The look on**: the creeper was first known 62 to 79 blocks out, in the cruise; the cell was refused at the trip's
  next look (`fly: the landing cell ... has a creeper 0 off (60 blocks out, cruise): looking again`), the search
  answered in about 160 ms with a cell 20 to 24 blocks from the first (`320 cells refused for a creeper`), and the
  flight was retargeted before the descent began: no go-around, 0.4 to 0.7 s more. No flight of 20 touched down within
  24 of the creeper and none was hurt; the walk back met the creeper on the ground, where the guard and the reflex have
  the body: no damage in the 15 s after.
- **A creeper that appears in the approach, the look off**: 10 of 10 in its blast range (1.1 to 2 off), all 10 blown
  up (17.4 a flight, 2 deaths). **The look on**: the brain's own look moved the landing every time (`landing look: a
  creeper 4.0 from the touchdown, the body 12.0 over the floor: the landing moved to ... (16 blocks on, clear of every
  creeper known), going round to it (round 1)`): 11 rounds in 10 flights, and 9 ordinary go-arounds on the way to the
  moved landing (it lay beside the pillars: the first approach to it met them). 0 of 10 inside the blast range (16 to
  23 off at the touchdown), no damage, 31 s to the touchdown against 12: about 19 s and a rocket or two.
- **A zombie on the cell, the look off**: 8 of 10 flights hit in the elevator (4.2 a flight, up to 9), 13 go-arounds
  in 10 flights, 28.8 s to the touchdown on average and 70.5 at the worst (one flight gave the landing up and came
  down 28 blocks off). **The look on**: the cell was searched again once the zombie was known (`hostiles that cost 6 s
  (1 melee)`) and the landing moved 10 blocks beside it (where the zombie had wandered off the cell by then, the cell
  was kept): no flight hit, none went round, 11.4 s. The reflex struck 22 times under those flights and the server
  showed a hurt for 8 (a strike inside the mob's hurt time shows none; 13 of 31 in the whole series).
- **A skeleton 10 off**: 6 and 4 flights of 10 shot (3.4 and 1.8 a flight): the look does not change it, and is not
  meant to. **A phantom overhead**: 2 flights of 10 hit with the look off (one sent round), none with it on (3 strikes
  under the flight, 3 landed); 10 flights are too few to call that a difference.
- **No mob**: 11.8 and 12.1 s to the touchdown, every flight on the cell's centre. The side with the look on is the
  second flight of each pair; offline the two are the same tick for tick.

Seconds added per landing (the look on against off, means of 10): a creeper on the cell +0.7 s; a creeper 3 beside it
+0.4 s; a creeper that appears 4 from the landing in the approach +19.2 s; a zombie on the cell -17.4 s; a skeleton 10
off -0.0 s; a phantom 12 over it -1.5 s; no mob +0.3 s.

**The cost** (the test host under the live bot's CPU policy, `M3_TIMING=1`): every tick of the approach 64.3
microseconds with 200 entities tracked and 202.2 with 800, against a tick of 50 ms; a cell's price 3.78 microseconds;
a search with hostiles 157 to 165 ms on the test server where the same search without them answers `the goal itself`
at once.

**Tick for tick.** With the setting off nothing reads the hostiles. With it on and nothing hostile near,
`fly-land-mobs.test.ts` flies the same trips (open ground and the yard) with the look absent, with an empty list and
with a zombie, a skeleton and a phantom at the landing, and compares the ticks, the rockets, the end, the body's place,
every note and every counter. On the test servers, which have no mobs, the flight suites were flown with the setting on
as well (`FLY_LAND_MOBS=1`).

**The gates** (the final tree, by exit code):

| suite | result |
|---|---|
| `pnpm lint` (the PC) | exit 0 |
| the unit suite, `pnpm -r test`, on the test host (`node scripts/mac-run.mjs --name m3 -- pnpm -r test`) | three runs: exit 0 each (2956 passed, 2 skipped; 157 s each) |
| fly-route-land (bds-fly3) | exit 0 (7 of 7) |
| fly-open (bds-fly2) | exit 0 (3 of 3) |
| fly-overhang (bds-fly2) | exit 0 (5 of 5) |
| fly-descent (bds-fly2) | exit 0 (2 of 2) |
| fly-flank, `FLY_WAY_DOWN=1` (bds-fly3) | exit 0 (2 of 2) |
| fly-overhang, `FLY_WAY_DOWN=1` (bds-fly2) | exit 0 (5 of 5) |
| fly-descent, `FLY_WAY_DOWN=1` (bds-fly2) | exit 1 (1 of 2); failed: `10 landings with 20-high walls 10 blocks out on three sides: no circle around the platform` (red on main with the setting on: decision 0085) |
| fly-route-land, `FLY_WAY_DOWN=1` (bds-fly3) | exit 0 (7 of 7) |
| fly-open, `FLY_WAY_DOWN=1` (bds-fly2) | exit 0 (3 of 3) |
| fly-flank, fly-open, fly-overhang, fly-route-land with `FLY_WAY_DOWN=1 FLY_LAND_MOBS=1` | fly-flank exit 0 (2 of 2), fly-open exit 0 (3 of 3), fly-overhang exit 0 (5 of 5); fly-route-land exit 1 (6 of 7: the flare of one flight out came down 4.7 from its cell's centre), run again exit 0 (7 of 7) |
| pve-m1, pve-creeper, pve-combat, nav-hostile-fall (bds-pve) | exit 0 each (4 of 4, 4 of 4, 12 of 12, 4 of 4) |
| gaunt-landmobs (bds-gaunt; it asserts that no flight with the look on touches down inside a creeper's blast range) | exit 0 (140 flights) |

Not in the table: fly-route-land with `FLY_WAY_DOWN=1` failed 4 of 7 on a first try while five e2e suites ran on the
PC at once (its flights out were still in the air when the test read them); alone on its server it passes.

**On the Realm** (`flyLandMobs` on there with `flyWayDown` and `flyLandOver`, the live kit, a night with zombies,
skeletons, creepers and phantoms about): 12 trips of 500 to 575 blocks to six goals under a mountain, each landing at a
cave's mouth by the brake and the elevator. All 12 arrived, no death; the 14 landings of those trips stood 0.00 to 0.02
from their cell's centre.

- **The search** saw the hostiles it was given (`hostiles known round it: 2 creepers (nearest 62), 2 melee, 2
  shooting`) and priced cells (`hostiles 1.7 s (a creeper 23 off)`); no cell had to be refused.
- **The brain's look** moved one landing: a creeper 10.5 from the touchdown and closing 0.07 a tick (3.3 by the time
  the feet would have been down), the body 14.3 over the floor. The landing went 8 blocks on, clear of every creeper
  known; the body went round on one rocket and stood on the new centre 19.6 s later. No creeper went off at a landing
  and none did damage.
- **The reflex** struck at the touchdown tick (a phantom 1.8 off, 50 ms after the landing).
- **Damage**: 7.8 over the 12 trips, none of it a creeper's or a melee mob's at a landing: a phantom's swing 15 over the
  floor (1.8; the brake lost its plan and the flight went round) and skeletons' arrows (5.4 once, 0.3 three times).
- **Seconds**: the trips with nothing in their way took what they took the day before with the setting off (82 s
  against 83, 106 against 109, 109 against 117, 111 against 126 to four of the goals); the round for the creeper made
  one trip 101 s.
- Not this decision's (2 of 12 trips): the body landed, walked off, was back beside its landing cell within 8 s, and the
  walk's re-check (`out from under the roof`) started a flight to a landing 1 block away; it had no plan from there,
  went round on 2 rockets and landed on the same cell 15 to 22 s later; one was shot during that takeoff (the 5.4
  above). Given to the takeoff rules (docs/dev/flight.md "A landing where the body stands is not flown").

## Open points: landings

- **The brain's own round costs a go-around or two** (19 s on the server): the creeper follows the body, and the moved
  landing may need a second approach. The search and the trip's look take every creeper known in time, without a
  rocket.
- **A landing that is no cell**: the end of a learned or drawn entry under a roof, a hop's touchdown and a route landing
  flown by the route tracker are not looked at by the brain; an entry's touchdown has no look at all.
- **A zombie that comes to the moved landing as well** is struck from 5.5 with what is in the hand. With a blade two
  falling strikes kill it before it can reach up; a fist's strike from above neither kills it nor pushes it aside, and
  it hits once. Reasoned from the server's rules, not measured (the series had the blade and no zombie reached the
  moved landing in time).
- **Shooters** move no landing and are not struck from the air.
- **A creeper nobody has seen** inside the last 1.5 blocks of the elevator is the guard's, after the 10 ticks of the
  settle; the reflex's strike in those ticks does not stop a fuse.
- **The reach of 5.5 under a flight** has not been tried against a spider or a baby zombie.
- **Open ground on the server**: the server series is the yard (the elevator). The flare onto open ground has the
  offline rows and a first server series of 11 flights that was stopped (a creeper on the cell: the look on landed 22
  to 24 from the cell each time; the look off came down 0.2 to 0.4 from the cell with the creeper 3 to 14 off).
- **The Realm**: 12 trips, one round for a creeper; a creeper standing on the chosen cell did not occur there.
  `flyLandMobs` is off by default and on on the Realm.

## Measured: the elytra flee

How it works: [../dev/pve.md](../dev/pve.md) "The elytra flee". bds-pve and bds-gaunt, BDS 1.26.60.6;
`test/e2e/gaunt-mobs.test.ts` with `MOBS_ELYTRA=1 MOBS_AB=fleeFly`: the gauntlet's cells where a bare-handed bot died before,
each kit carrying an elytra and 64 rockets, `fleeFly` off and on alternating, 60 s a run, the home on the spot; 10 runs a side
for the five cells that killed most, 5 a side for the rest and for the live kit.

| kit | cell | `fleeFly` | n | deaths | damage a run | lowest health (median) | runs the flee was asked in | its flights: landed / ended otherwise / refused | from the spot at the end (median, flee runs) |
|---|---|---|---|---|---|---|---|---|---|
| bare | act-landed | off | 5 | 1 | 19 | 7 | 0 | 0 / 0 / 0 | - |
| bare | act-landed | on | 5 | 0 | 10 | 13 | 5 | 5 / 0 / 0 | 105.1 |
| bare | enderman-1 | off | 5 | 1 | 12.6 | 13 | 0 | 0 / 0 / 0 | - |
| bare | enderman-1 | on | 5 | 0 | 8.4 | 13 | 1 | 0 / 0 / 0 | 101.5 |
| bare | mixed-4 | off | 5 | 1 | 18 | 5 | 0 | 0 / 0 / 0 | - |
| bare | mixed-4 | on | 5 | 0 | 11.4 | 11 | 5 | 5 / 0 / 0 | 91.8 |
| bare | mixed-8 | off | 10 | 0 | 12.8 | 12 | 0 | 0 / 0 / 0 | - |
| bare | mixed-8 | on | 10 | 0 | 12.8 | 12 | 9 | 9 / 0 / 0 | 109.4 |
| bare | pillager-1 | off | 10 | 10 | 25.3 | 0 | 0 | 0 / 0 / 0 | - |
| bare | pillager-1 | on | 10 | 0 | 19.6 | 7 | 10 | 19 / 0 / 0 | 210 |
| bare | seal-5 | off | 5 | 4 | 25.8 | 0 | 0 | 0 / 0 / 0 | - |
| bare | seal-5 | on | 5 | 0 | 18.2 | 9 | 5 | 6 / 0 / 0 | 108.2 |
| bare | skeleton-2 | off | 10 | 9 | 26.2 | 0 | 0 | 0 / 0 / 0 | - |
| bare | skeleton-2 | on | 10 | 0 | 9 | 12 | 10 | 10 / 0 / 0 | 78.5 |
| bare | skeleton-4 | off | 10 | 9 | 27.5 | 0 | 0 | 0 / 0 / 0 | - |
| bare | skeleton-4 | on | 10 | 0 | 9.1 | 12 | 10 | 10 / 0 / 0 | 92.9 |
| bare | stray-1 | off | 5 | 1 | 18.6 | 6 | 0 | 0 / 0 / 0 | - |
| bare | stray-1 | on | 5 | 0 | 8 | 12 | 5 | 4 / 0 / 0 | 77.5 |
| bare | witch-1 | off | 10 | 10 | 25.9 | 0 | 0 | 0 / 0 / 0 | - |
| bare | witch-1 | on | 10 | 0 | 29 | 1 | 10 | 10 / 0 / 0 | 71.9 |
| bare | witch-2 | off | 5 | 5 | 27.8 | 0 | 0 | 0 / 0 / 0 | - |
| bare | witch-2 | on | 5 | 0 | 28.8 | 1 | 5 | 6 / 0 / 0 | 71.4 |
| bare | zombie-1 | off | 5 | 0 | 6.2 | 17 | 0 | 0 / 0 / 0 | - |
| bare | zombie-1 | on | 5 | 0 | 3.6 | 17 | 0 | 0 / 0 / 0 | - |
| bare | zombie-2 | off | 5 | 0 | 13.2 | 12 | 0 | 0 / 0 / 0 | - |
| bare | zombie-2 | on | 5 | 1 | 15 | 7 | 1 | 1 / 0 / 0 | 97.6 |
| live | mixed-8 | off | 5 | 0 | 21.8 | 1.1 | 0 | 0 / 0 / 0 | - |
| live | mixed-8 | on | 5 | 0 | 27.5 | 1.3 | 1 | 1 / 0 / 0 | 98 |
| live | seal-5 | off | 5 | 0 | 13.4 | 12 | 0 | 0 / 0 / 0 | - |
| live | seal-5 | on | 5 | 0 | 12.6 | 11.1 | 0 | 0 / 0 / 0 | - |
| **bare, all** | | off | 90 | **51** | | | | | |
| **bare, all** | | on | 90 | **1** | | | | | |
| **live, all** | | off | 10 | **0** | | | | | |
| **live, all** | | on | 10 | **0** | | | | | |

- **Bare-handed, the flee off: 51 deaths in 90 runs; on: 1 in 90.** The cells that killed are the ones a fist does not
  answer: a witch (10 of 10, and 5 of 5 with two), a pillager (10 of 10), two and four skeletons (9 of 10 each), four
  skeletons and a witch (4 of 5). With the flee on, none of those 50 runs died.
- **The flees**: 87 asked in the 90 bare runs with the flee on; 85 had landed when their run ended, 2 were still in the air,
  none was refused and none ended otherwise. The first tick of the flight about half a second after the ask, 96 blocks away
  after 6 to 8 s on 1 rocket.
- **A pillager follows**: 19 flees in 10 runs. The first series of this cell flew the second flee home, 68 to 116 blocks
  back the way the pillager had come, and one run of 10 died there with the pillager 23 blocks from the landing; with home
  only when no hostile stands on the way: 0 deaths in 10, the body 210 blocks from the spot at the end.
- **A witch's poison lands anyway**: the damage with the flee on is as high as without (29 against 26 to 28) and the health
  goes to 1.
- **The one death with the flee on** (`zombie-2`, 1 run of 5; 0 of 5 with it off): two zombies, 27 damage in 5 hits (an
  armed one), the flight on foot and no flee asked in that run. Why the flee was not asked was not found (the run had no
  trace); the other four runs of the cell asked for the flee once.
- **The other cells**: `mixed-8` and `zombie-1` no death either way; `mixed-4`, `enderman-1`, `stray-1` and `act-landed` 1
  of 5 each with the flee off, 0 of 5 with it on.
- **The live kit** (the netherite set, a sword, a shield): 0 deaths in 10 either way; the flee was asked once in 10 runs
  (`mixed-8`, the witch's poison) and landed.

The first form, the flee as `!fly home` (`test/e2e/gaunt-fleefly.test.ts`, bare with an elytra and rockets, home 200 out):
before the hand-over of decision 0079 decision 22, 4 of 4 deaths in a pen with 2 or 4 zombies (`!fly home` was accepted,
`vertical takeoff clear`, but the flee and guard took the body back the next tick). With the hand-over: in a pen with 4
zombies 2 of 3 took off 0.7 s after the ask (health 7 to 4), then the flight landed itself (`health low`) 3 to 7 s later 18
to 31 blocks away; 1 died with the fly floor never reached. In the open the flee outran 4 zombies on foot in 2 of 3 runs;
the third flew 200 blocks and stood 0.6 from home.

## Measured: the elytra flee on the Realm

`fleeFly` on, the live kit (netherite, a sword, a shield), flat open ground at night, `!test mobs`: four skeletons three
times, a witch three times, four zombies twice, a pillager twice. No death in the 10 runs, damage 0 to 1.6 a run, every set
cleared (3 to 33 s), and the flee was not asked once (the bot's log has no `floor: elytra flee (...)` line and no flee
process started; the records' `floors none` came from the counter bug of decision 0079 decision 29 and prove nothing). The
creeper and mixed sets, the same day and kit with `fleeFly` off (`force`, mobGriefing on): a creeper three times, four
creepers three times, the mixed four twice, the mixed eight twice. No death; no damage but in the mixed eight (6.1 and 6.8,
most of it a witch's poison); 15 creepers killed and none went off.

The flee flown there (`fleeFly` on, `bare`: the sword out of the hotbar; the netherite armour on, and the fight took the
pickaxe from the hotbar, so not bare hands). Four skeletons (3 runs) and a witch (3 runs) never came to a flee trigger: 0.6
to 1.3 damage a run, the witch dead in 3 s. The mixed eight, 5 runs: 6.5 to 10.2 damage a run, the lowest health 13.3 to
17.4, no death, and one flee, asked when a witch stood 5.9 off at 13.8 health (the rule for a shooter in sight below 14 with
no blade). Four more runs of the mixed eight with `fleeHealth` raised to 19 gave two more:

| asked for | the takeoff began | flew | landed |
| --- | --- | --- | --- |
| a witch 5.9 off, health 13.8 (2 creepers, 5 melee, 8 shooting, 1 flying known within 32) | 59 ms after the ask | 96 blocks in 9 s, 1 rocket | no hostile known near |
| a creeper 3.5 off, health 18.9 (6 creepers, 10 melee, 4 shooting, 1 flying) | 60 ms | 96 blocks in 10 s, 1 rocket | no hostile known near |
| a zombie 2.7 off, health 18.9 (6 creepers, 8 melee, 5 shooting, 2 flying) | 1.2 s | 96 blocks in 8 s, 1 rocket | a wild hostile 12 off |

Seen in the same runs: with a full inventory the stowed sword could not go back to its slot (a mob's drop had taken it) and
stayed in the main inventory, and for the next hour no fight could pull it back either (the hotbar puller needed a free
slot); both fixed by the exchange (decision 0079 decisions 30 and 31). The same evening, after them: a bare series of three
runs ended `netherite_sword back in slot 8 (exchanged with spider_eye, now in slot 34)`, and the next fight was fought with
the sword.

## Open points: the elytra flee

- No flee under a roof or in a cave (the column must be open 8 up); bare-handed against archers and a witch with
  `mobDodge` off, and a bot at low health with a melee mob as fast as it is, stay lost there.
- Fewer than 3 rockets: no flee. A glide down from a ledge 12 or more up (`glideDown`, about 10 blocks out for every block
  of height) is not wired into the flee: it would need a ledge search under attack.
- Not shown on the Realm: a flee that mattered (the armour kept every run far from death); the `zombie-2` death with no
  flee asked is not explained.
