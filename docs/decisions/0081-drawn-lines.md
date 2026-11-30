# 0081: A line drawn from the flood as the way out of a cave (flight v2, Track F9d)

Date: 2026-11-10. Status: accepted. Builds on [0078](0078-learned-exits.md) (a recording as a line, the follower, its
proof), [0080](0080-learned-entries.md) (the way in along a recording), [0077](0077-cave-exit.md) (the takeoff proven as
one plan; out first, then to the goal), [0069](0069-cave-flight.md) (no flight underground without `flyCave`). Details
and numbers: [../flight.md](../flight.md) "Drawn lines (Track F9d)".

## Context

After 0078 and 0080 the bot flies in and out of the owner's cave along lines the owner recorded. The owner asked what
that amounts to: "Does this mean that if we get it working, it can fly in and out of caves? or is this just that it can
follow a learned path and adapt it?" It was the second. Without a recording the takeoff under a roof had only the
searched way out of 0077 (`flyCaveExit`): waypoints cut from a flood of unit steps, a search in pieces, the route
tracker. Its own proof refuses it in the owner's cave every time, for reasons 0078 measured (a 50 degree climb in the
passage, six turns, four rockets, a tracker that answers a tick late), and 0078's scratch experiment said what would
mend it: the same follower on a line drawn from the flood flew 12 of 13 burns clean.

The owner's rule for a takeoff under a roof stands: "the human nature part is first getting out of the cave then flying
home ... Like even if the way out of the cave is straight up as soon as it has open sky above it, it can then just glide
home."

Two faults of other parts were on this track's list as well, both found by the same method (the flight flown offline at
every burn, tick for tick): the route landing that was handed over too high, and the learned entry's missed first pass.

## Decisions

1. **The way out is a line, not waypoints.** `learn/draw.ts` draws what a recording would have given: points a block
   apart from the body's feet to 16 blocks past the roof. It is a `Guide` like a recorded one (`drawn` set, for the
   log's words), proven by the same proof (every burn from 9 to 21, two mixes, a first rocket that fires nothing: 18
   simulations) and flown by the same `GuideFollower`. Nothing about a drawn line is trusted more or less than a
   recorded one: the proof is the gate for both.
2. **The flood is a search by cost.** From the body's cell through the air under the roof to the cells under the real
   sky, 26 neighbours, a step beside a solid dearer than one in the middle of a passage. The flood of unit steps ran
   along the floor and knew no slope; this one finds the way a body has room in.
3. **One slope from the takeoff to the exit.** The flood's cells say where the passage runs, not how high to fly in it.
   Each point is put on the straight slope from the takeoff's height to the exit's and kept inside its own passage,
   then the way is pulled straight with a berth and its corners rounded. The owner's seven recorded exits climb 12 to
   19 degrees all the way; the line drawn at the same place climbs 13 to 15.
4. **Two kinds of height, and the roll and the proof choose.** Heights that keep a berth from what juts out beside the
   line fly the deep cave's narrow places; heights between the floor and the roof alone fly the takeoff from under a
   lip, where every height with a whole berth lies under the lip and the body that has just jumped is over it. Both
   are drawn for each berth (0.9, 0.6, the follower's own), each is rolled (the follower on the physics at the nominal
   burn), and the lines whose roll gets out are proven in the order of their time to open sky, three at most.
5. **A drawn line carries one rocket, the takeoff's.** Every later one is the follower's own rule (slower than a block
   a tick with line ahead). A rocket "where the roll fired one" would be fired at a place whatever the burn before it
   had been; the rule fires where the body is slow, at whatever burn the flight happens to get.
6. **Straight up out of a pit.** A way out may end at the bottom of a pit or a shaft. The line then goes on up the open
   column, and the climb after a proven route takeoff looks straight up on rockets back to back while every heading has
   a wall at the climb's pitch and the sky over the body is open. It begins only where all eight headings are walled
   (a cliff across one heading is turned away from as before) and, once begun, goes on until the held heading is clear.
7. **The order at a takeoff under a roof: a recording, then a drawn line, then as before.** Behind `flyCaveExit`
   (default off, needs `flyCave`), which asked for the searched way out before. The searched way out is no longer asked
   for by the bot; `route/takeoff.ts` keeps it (`far`, `waysOut`) for the probe's comparison. No new setting: the
   switch means what it meant (fly out of a cave nobody recorded), with a way that proves.
8. **A route landing near its cell is handed over at its line whatever the burns.** Offline the gate's flight is the
   same tick for tick on the commit before 0080 and after it; what differs from run to run is how long the first two
   rockets burn, and with that the hand-over's height went from 10 to 27 over the cell. Within 204 blocks of such a
   landing a burning rocket now climbs only as far as its coast will carry to the hand-over's line, the coast is counted
   as it is on a level look (a third more than `climbMomentum`), and a body on or over the line bleeds its speed by a
   tick of looking back and not by a pull-up. The search is untouched.
9. **A cell under a rim is the brake's alone.** The flare's simulated settle "lands" in a 1 x 1 hole with a tenth of a
   block to spare and can cost less than the brake's plan for a tick after a correction of the server; flown, it stands
   on the rim. `plan.ts` already said of `rim` that only the brake comes down inside it; the choice now does.
10. **The way down onto a lead-in is flown by the fall, not by the look.** A glide's fall a tick depends on its look
    alone, so the slope a body flies is that fall over its speed: looking down makes a fast body faster, not steeper.
    The cruise onto a learned entry's lead-in begins its descent as soon as it is lined up, flies the pitch whose fall
    is the slope needed at the speed it has, and takes speed off by a tick of looking back where that is not enough. A
    circle of no whole lap is no longer flown by a body that comes in along the line. Where the lead-in is steeper
    away than the steepest slope this flies, it is not flown at all: the lap beside the lead-in's start follows
    whatever is done, and a body slowed down first only came to it later.
11. **The hand-over is a height and a speed together, and both are measured, not quoted** (round 2). The cap of
    decision 8 alone was sent back: it handed a cell under a roof over 10.6 over the cell at 1.03 a tick, and the
    landing took 8 rockets where the code before took none. The band the tracker lands from had been quoted from the
    earlier tracks ("5 to 13 over at 0.65 to 1.3 a tick"). Measured state by state (one search each, then the tracker
    on the physics to standing) it is 8 to 10 over the cell at 0.7 to 1.2 a tick for every cell tried, and beside
    that a high hand-over needs a slow one (a slow body sinks more a block) and a low one a fast one. So the cruise
    aims at the planner's own entry height, comes down straight along the corridor's line (no S-turns inside the
    range: they hand the body over beside the line), and in the last 12 blocks flies a body that is still high at the
    speed whose glide sinks what is left. `ROUTE_HAND_BAND` names the band; a guard test searches from its corners.
12. **The tracker checks a landing plan's corridor in the search's own grid.** The search treats the landing cell's
    floor as no obstacle near the cell (`sweepGridFor`); the open-air tracker's check swept the whole grid, so every
    landing plan was "blocked" two ticks before its end by its own touchdown and was searched again from the middle
    of its last manoeuvre, five to eight times a landing. Where such a search found nothing the tracker fired a
    rocket and flew round the cell: that, not the hand-over, was what was left of the gate's failures (4 of 126
    landings of the stacked platforms' slot from hand-overs inside the band). The check now uses the grid the plan
    was searched in, for a route landing only; the margin, the other drivers' check and the search are as they were.
    Weighed against it: a higher price for flying near a solid in the landing's searches (2 or 5 for 0.5) left 3 of
    144 where there were 7, and changes which plans every landing chooses; not taken.

## Consequences

- With `flyCaveExit` on, a takeoff under any roof with a flood to the sky may fly: a room, a base under a roof, a cave.
  It flies only what its proof cleared, and a lost line lands, as a recorded one does.
- The decision costs the drawing (a flood, the lines, their rolls) before any proof: about a second by the cave's mouth
  and two to four in the deep cave on the test host. The takeoff's budget (6 s) bounds the proofs, not the drawing.
- Lines of 150 blocks and more through the deep cave roll at the nominal burn and are refused by the proof at a burn of
  9: the generality ends where the follower's does. Underground to underground is the next track and needs the same
  line with a touchdown at its end.
- The way in without a recording is designed, not built ("Drawn lines", the last part).
- A route landing now lands on one or two searches where it had six to eight: its end no longer depends on the wall
  clock a loaded host leaves the planner. The band is measured straight in on the bearing; a hand-over from beside the
  line (a flight that comes to its corridor late) is outside what was measured.

## Measured

How it works now: [../dev/flight-lines.md](../dev/flight-lines.md). The fixture is the private export of the owner's
cave; the replica is that cave built on bds-fly2 (BDS 1.26.60.6, the PC); the test host runs the unit suite.

**The route landing's hand-over, the cause.** The gate fly-route-land failed 5 runs of 22 with decision 0080's code and
1 of 17 from the commit before it. `scripts/route-land-probe.ts` flies the gate's stacked platforms (a route landing under
a roof 2 above, 150 blocks out) on the physics with the first rocket burning 9 to 21 ticks and the later ones 9 to 21,
from five starts and first looks, and hashes every tick's position:

| | flights | the two commits |
|---|---|---|
| to the hand-over (no search) | 845 (169 pairs of burns, 5 starts) | the same output byte for byte |
| whole flights, the planner on a node budget (6 000, no wall clock) | 64 (8 x 8 burns) | the same output byte for byte; 17 not clean on both, each handed over 13 or more over the cell |

The hand-over was 10 to 27 over the cell (441 of the 845 over 13). The first fix (the height capped alone) handed the
unit suite's cell under a roof 3 above, 300 blocks out, over 10.6 over the cell at 1.03 a tick, and it took 8 rockets
and 277 ticks of partial plans to land, where the code before took 71 ticks (handed over 12.1 over at 0.79 a tick, from
the side). With the whole grid swept, 4 of 126 landings of the slot and 14 of 338 whole flights (7 of them not clean)
fired a rocket round the platform from hand-overs inside the band; with the search's grid 0 and 0, one re-plan a
landing.

**The route landing's hand-over, offline** (`scripts/route-land-probe.ts`; whole flights with the planner on the
tracker's own node budget, 40 000, and no wall clock; "floundering" is a rocket fired while landing or more than 100
ticks with the tracker):

| | the code before | after |
|---|---|---|
| the stack 150 out, the hand-over, 845 flights (169 pairs of burns, 5 starts) | 10.1 to 26.8 over the cell (median 13.8) at 0.68 to 1.14 a tick | 7.8 to 10.1 over at 0.71 to 1.05; 830 inside 8 to 10, 13 at 7.8 to 8.0 over and 1.0 a tick, 2 at 10.1 over and 0.8 |
| the stack 150 out, whole flights | 169: 25 not clean, 92 floundering | 845: 0 not clean, 0 floundering, 54 to 69 ticks with the tracker |
| the stack 300 out, 169 | handed over 10.0 to 13.9 over at 0.77 to 1.43; 3 not clean, 10 floundering | 8.2 to 9.6 over at 0.79 to 1.05; 0 and 0, at most 68 ticks |
| the room under a roof 300 out | handed over 10.3 to 13.9 over at 0.77 to 1.37 (169); of 25 whole flights (5 x 5 burns) 3 not clean and 24 floundering, 344 ticks with the tracker and 11.4 rockets a flight | 169: 8.2 to 9.5 over at 0.83 to 0.99; 0 and 0, at most 78 ticks, 1.6 rockets a flight |
| the pocket in a cliff face 300 out | handed over 10.1 to 15.2 over at 0.77 to 1.41 (169); of 25 whole flights 1 not clean and 5 floundering | 169: 8.2 to 9.5 over at 0.81 to 1.05; 0 and 0, at most 67 ticks |

The unit suite's whole trips (`fly-route-landing.test.ts`, 300 blocks, the nominal burn, seeds 5 and 11 fly the same):

| trip | | ticks | rockets | ticks with the tracker | re-plans | handed over | lands |
|---|---|---|---|---|---|---|---|
| the stacked platforms, 2 high | before | 359 | 3 | 68 | 7 | 11.5 over at 1.02 a tick | 0.58 off |
| | the first fix | 313 | 3 | 73 | 6 | 10.5 over at 0.89 | 1.34 off (the far row of the platform's nine cells, 0.4 from its edge: any of the nine is the goal) |
| | now | 298 | 3 | 66 | 0 | 9.3 over at 0.90 | 0.48 off |
| the stacked platforms, 3 high (the brake's corridor, no tracker) | before and now | 495 and 509 | 4 | 0 | 0 | | 0.01 off |
| a cell under a roof 3 above | before | 374 | 2 | 71 | 7 | 12.1 over at 0.79, 12 blocks beside the line | 0.72 off |
| | the first fix | 517 to 537 | 9 to 10 | 277 to 297 | 30 to 37 | 10.6 over at 1.03 | a hit in 4 runs of 6 on the test host |
| | now | 300 | 2 | 64 | 1 | 9.1 over at 0.84 | 0.38 off |
| the route takeoff out of the 3-high stack, landing in the open | before and now | 284 | 1 | 8 (the takeoff) | | | on the cell |

The 1 x 1 hole's `landed_off` (0.37 from the centre, two blocks over the floor, the same numbers on both commits): an
undisturbed flight never does it offline (the brake lands every one of 305); with the body moved a third to two-thirds
of a block once in the approach, 68 of 280 flights end so, at the gate's own numbers (0.42 off after 265 ticks,
"landing flare"); with a cell under a rim the brake's, 0 of the same 280.

**The entry's first pass.** On the Realm 7 of 8 learned entries missed their first pass: the body came to the lead-in's
start 27 over it where the flier takes 22, flew a circle of "0 laps and the rest of one", passed the start 20 to 21 over
it at 1.56 a tick, went around, flew a lap and was handed over: about 8 s. The flight is retargeted some 270 blocks
before the lead-in, 59 over it; the cruise flew level until 130 blocks before it, 46 over it, and its dive (20 to 26
degrees there) sank 0.14 a block. The ground on that bearing lies 16 blocks higher than the lead-in's start some 60 blocks
before it: the terrain floor holds the body 29 over the start there, and the cruise's aim is 13 over the start.
`scripts/cave-learned-entry-probe.ts --mode arrive` (the body in the cruise, retargeted 320 blocks from the entry's aim
on the bearing it comes from) misses the same way on the code before.

| offline, the fixture, 30 arrivals (89 to 109 over the goal at the retarget, 25 beside the bearing either way, 1.4 and 1.6 a tick) | before | after |
|---|---|---|
| on the first pass (no go-around, no window missed) | 20 | 30 |
| from the retarget to standing | 14.9 to 26.9 s (median 20.6) | 14.6 to 18.7 s (median 15.5) |
| the circle beside the lead-in's start | every flight its last piece; 10 a whole lap after the go-around | 20 its last piece (from beside the line), none a lap |
| flights that fired a rocket | 15 (10 of them two) | 4 (one each: the terrain floor) |

From standing in the open on seven sides of the cave at three burns (`--mode approach`, 21 flights): 20 on the first
pass, one after a go-around (which the code before has as well; before, 16 of the 21). On the fixture the touchdown's
order chooses the same cell as before (it is a floor's).

**The drawn line, offline from cave_start** (`scripts/cave-drawn-probe.ts --from cave_start --cruise 133 --each`, the
recordings withheld, the PC):

| | the searched way out (decision 0077, as the bot's planner answers) | the recorded line (decision 0078) | the drawn line |
|---|---|---|---|
| the proof | refused: clear at the nominal burn, a hit at 9 | clear: 13 burns, 2 mixes, the dud | clear: the same 18 simulations |
| burns 9 to 21 flown out with no hit | 11 of 13 | 13 of 13 | 13 of 13 |
| under the roof | 56 to 99 ticks, 3 to 6 rockets | 55 to 62 ticks, 1 to 2 rockets | 48 to 50 ticks, 1 to 2 rockets |
| open sky over the body | | | after 2.4 to 2.5 s |
| the line | 6 turns, a climb of 50 degrees in the passage | the owner's: 12 to 19 degrees | 77 blocks, 61 to open sky, 13 to 15 degrees; at most 1.39 off it |
| the decision | 4.2 s to the refusal | 0.8 s | 1.8 to 2.0 s: 0.8 to 0.9 s the flood, 5 lines and their rolls, the rest the proof |

**From every underground waypoint** (`--from all --radius 400 --budget 60000`; 13 burns flown where a line is proven):

| waypoints | a proven drawn exit | open sky over the body | why not |
|---|---|---|---|
| cave_1 | yes, 13 of 13 | 1.0 to 1.1 s | |
| cave_3 | yes, 13 of 13 | 0.7 s | |
| cave_start | yes, 13 of 13 | 2.4 to 2.5 s | |
| cave_shortcut | yes, 13 of 13: into the pit and straight up | 1.1 to 1.3 s (the pit's bottom) | |
| cave_8 | yes, 13 of 13: 122 blocks of line, 2 rockets | 3.5 to 3.6 s | |
| cave_2 | | | under open sky: no roof to get out from |
| cave_4, cave_5, cave_6, cave_7 | | | no place to stand at the waypoint (no floor under its cell, or no two cells of air) |
| cave_9 | no | | the start: 2 of air over it (a jump takes no glide under 3) |
| cave_10 | no | | a line of 148 blocks rolls; the proof loses it at the nominal burn |
| cave_11 to cave_14, cave_16, cave_18 | no | | no line a glide can fly: the roll meets a block or finds no look clear, 40 to 161 blocks along (204 to 385 drawn) |
| cave_15, cave_17, cave_19, cave_20, cave_21, cave_end | no | | a line of 274 to 419 blocks rolls (174 to 295 ticks, 4 to 6 rockets) and is clear at the nominal burn; lost at a burn of 9 (cave_21: 12) |

Every waypoint has a flood to the sky (the deep cave's is one opening, 34 800 cells). The drawing and the rolls take 0.4
to 1.3 s by the mouth and 1.9 to 3.0 s in the deep cave; the proofs 0.5 to 5.4 s.

**What a drawn way in would meet** (by the flood's exit against each waypoint's height): cave_start (15 over it, 61
blocks), cave_1 (13 over, 23 blocks) and cave_3 (2 over, 13 blocks) have their opening above them; every waypoint of the
deep cave lies 11 to 41 over the bottom of its only opening, and cave_shortcut 4 over it: a way in there ends in a climb,
which three of the owner's own takes were refused for.

**On the replica** (bds-fly2; the box built from the fixture with
`FLY_CAVE_REUSE=surroundings FLY_CAVE_PART_CHARS=1500`, then `FLY_CAVE_REUSE=1 FLY_CAVE_STYLE=1`;
`FLY_CAVE_REPORT=<file>` writes the table):

| | runs | arrived | seconds to the goal | what flew | `roof` ends | damage |
|---|---|---|---|---|---|---|
| tripOut, `FLY_CAVE_EXIT=1`, no recordings: the drawn line | 6 | 6 | 62.7 to 73.5 (median 66.0) | off the ground at cave_start every run, one flight: the route takeoff along the drawn line, left after 50 to 52 ticks on 1 to 2 rockets, at most 1.29 off it. The decision 3.6 to 3.7 s: 2.0 to 2.1 s the flood (8 580 cells), 5 lines and their rolls on the bot's live model, the rest the proof's 18 simulations | 0 | 0 |
| tripOut, `FLY_CAVE_EXIT=1` and `FLY_CAVE_LEARNED` | 4 | 4 | 62.4 to 64.7 (median 63.6) | the recorded line (the take 0.8 from cave_start); nothing is drawn | 0 | 0 |
| tripOut, both off | 3 | 3 | 97.8 to 102.2 | a walk to open sky (the takeoff 55 blocks from cave_start), a vertical takeoff | 0 | 0 |
| trip C, `FLY_CAVE_LEARNED FLY_CAVE_ENTRY=1`, the first way down | 6 | 6, standing 0.8 to 1.2 from the goal | 47.3 to 48.7 | no go-around, no bail-out; the circle from 104 over the lead-in (the replica's shell), the hand-over 8.6 to 8.7 over the line; 53 to 60 ticks from the last open sky | | 0 |
| the round trip (`FLY_CAVE_ONLY=round`), the first way down | 3 | in 3 of 3, out 3 of 3 | in 47.4 to 48.9, out 60.2 to 63.2 | in along the learned entry, out along the recorded line | 0 | 0 |
| trip C, the final code (no way down over `ENTRY_SINK_SLOPE`) | 6 | 6, standing 0.9 to 1.1 from the goal | 45.1 to 46.8 (median 45.7) | no go-around, no bail-out; the circle from 105 to 117 over the lead-in, three laps and the rest of one; the hand-over 8.7 over the line; 54 to 59 ticks from the last open sky; flights of 848 to 884 ticks (880 to 922 with the first way down) | | 0 |
| the round trip, the final code | 3 | in 3 of 3, out 3 of 3 | in 46.0 to 47.3, out 61.5 to 63.8 | in along the learned entry, out along the recorded line | 0 | 0 |
| tripOut, `FLY_CAVE_EXIT=1`, no recordings, the final code | 3 | 3 | 64.2, 67.5, 67.6 | the drawn line: left after 51 to 52 ticks on 2 rockets, at most 1.29 off it; the decision 3.6 to 3.7 s | 0 | 0 |

The drawn line's trips take 2.4 s more than the recorded line's at the median (2.1 s of it the decision), five of the
six within 3.4 s of it; the sixth (73.5 s) climbed higher over the replica's shell on its way home (a flight of 1 344
ticks where the others have 1 129 to 1 214). With the first way down trip C was 2 to 3 s slower than decision 0080's
43.9 to 46.4 s on the same replica (the shell brings the flight in over 100 over the lead-in, more than the way down can
lose, and it slowed the body to 0.9 a tick before a circle it has to fly anyway). With no way down while the slope needed
is steeper than the way down flies, the nine entries of the final code take 45.1 to 47.3 s, median 46.0, none with a
go-around: five inside 0080's range and four over its top by 0.1 to 0.9 s. The four slow ones were retargeted far
enough out that the slope was still under the limit: they came down early onto the terrain floor the shell sets, rode it
and began the circle lower (105 to 108 over the lead-in, 865 to 884 ticks) but later than the ones that flew level to it
(111 to 117 over, 848 to 856 ticks).

**Gates** (each alone, by its exit code; bds-fly3 for fly-route-land and fly-route, bds-fly2 for the rest): fly-route-land
6 runs in a row green; fly-route green; fly-walk 4 of 4; fly-cave trip C with `FLY_CAVE_ENTRY=1`, the round trip and
tripOut along the drawn line green; `pnpm lint` exit 0; the unit suite on the test host
(`node scripts/mac-run.mjs --name f9d -- pnpm -r test`) exit 0 (2 503 passed, 1 skipped, 83 s) and five times more in a row. With the first fix of the
hand-over: fly-route-land 6 of 6 after one red run at `pocket #1` (`landed_off` at the cliff's foot after a go-around,
by the flare; offline the pocket, the 3-high stack and the room are flown tick for tick as before, 25 flights each; not
among the 39 runs of the three comparisons); fly-walk 2 of 4 (the house, `landed_off` 11 to 12 from the centre after two
"alternative landing instead of a go-around" retargets, arrived by the walk, damage 0; the commit before fails the same
case the same way in 1 of 4 runs: a top 41 over the ground, the circle from 25 above); fly-land 4 of 5
(`!fly stop in the air`, red before); fly-course (its own `FLY_AREA`) 8 of 8, then 7 of 8 (the rings: 3 of 5 rings in both legs); the unit suite exit 0
once, then 4 failures in 6 runs at the whole trip to the cell under a roof (a hit, after 8 rockets round the room): the
reason for the band.

**On the Realm** (the live kit):

- `!test goto home from cave_start 3` with `flyLearned off` and `flyCaveExit on`: 3 of 3 arrived, 57.2 s a run (58, 57,
  56), damage 0, no bail-out, one flight a run, no `roof` end. 5 drawn ways out, a flood of 8 823 to 8 865 cells, drawn
  and rolled in 635 to 651 ms, the whole decision 1.7 s on the Realm's host (18 simulated). Out along the drawn line after
  48 to 51 ticks, on 1 rocket twice (at most 1.3 off the line) and on 2 once (that flight at most 3.78 off it, in its
  last blocks). The recorded line gave 57.6 s a run there.
- `!test cavestart` from home with `flyLearnedEntry on`, two series: 8 of 8 arrived with no window missed and no
  go-around, damage 0: five runs at 47.9 s a run (47, 54, 44, 51, 44), then three at 43.7 s (45, 44, 43); before, 51.7 s a
  run with a go-around in 7 of 8. The 54 s run began with a takeoff that came down again 15 ticks after it left its
  site, and then flew another take, whose start it passed too high: one more lap of the circle, no go-around. Four of the
  eight stood on the single block beside the goal; none slid off it.
- With `flyCaveExit` on, a takeoff inside a closed room (the home: a flood of 260 cells, none to the open sky) finds no
  drawn way in 5 to 13 ms and walks to its takeoff site.

## Open points

- **The deep cave.** Five of the 19 waypoints a body can stand at under a roof had a proven exit with this decision's
  line; lines of 150 blocks and more rolled at the nominal burn and were refused at a burn of 9 (decision 0082 made 18).
- **The drawing's time.** A flood of 34 800 cells, its lines and rolls took 1.9 to 3.0 s on the PC before any proof (0.8
  s at cave_start): the body stands meanwhile. The takeoff's budget bounds the proofs, not the drawing.
- **With `flyCaveExit` on, any takeoff under a roof with a flood to the sky may be drawn**: a room, a base. It flies
  only what its proof cleared.
- **The climb straight up** begins where eight headings are walled at the climb's pitch within 20 ticks; a pit wider
  than that reach is climbed as any hillside is.
- **The band is measured straight in.** Three cells, the body on the bearing heading in, sinking as a level glide does.
  A flight that reaches its corridor late and is handed over beside the line or across it is outside what was measured,
  and so is a cell with a rim (the holes and the shaft are the brake's).
- **The S-turns are flown only beyond 204 blocks**, for a body 38 blocks and more over the hand-over's height;
  `routeSink`'s S-turn half has no flight in the tables above.
- **A hand-over 10.5 and more over the cell at 1.0 a tick and more** still finds no whole plan into the room (the search,
  not the tracker's check). The cruise does not hand over there (0 of 1 352 offline); a flight disturbed late could.
- **The first pass from the side.** A body that comes to the window from the side still flies the circle's last piece
  under its old law; one flight of 21 offline goes around there.
- **The way down before a circle it cannot avoid.** Entries are about a second slower than decision 0080's at the median
  on the replica (45.1 to 47.3 s over nine against 43.9 to 46.4), in the flights retargeted far out. The test should ask
  the terrain floor, not the body: no way down where the floor's highest column ahead, less what the flier takes over the
  line (22), is steeper away from the lead-in than `ENTRY_SINK_SLOPE`. On the fixture that keeps the way down (the ground
  there is 29 over the lead-in's start 60 blocks before it: 0.12 a block); under the replica's shell it would not begin.
  Not built: it needs the floor's column from `terrainNeed`, the 30 arrivals flown again and every gate.
- **fly-walk's house and fly-route-land's pocket** fail by chance on the commit before too (the house 1 run in 4; the
  pocket once in 7 runs and in none of the 39 before): both are landings this decision does not fly differently, and
  both are a flare that comes down beside its cell.
- **Where an entry stands.** The Realm's entries stand on a single block beside the goal. Not changed.
- **The roll and the brain's takeoff are two loops** over the same follower (`rollLine`, `guideTakeoff`).
- **Duplication left.** `cave-drawn-probe.ts` has `cave-exit-probe.ts`'s world set-up a third time; the drawn and the
  learned unit tests each have their rig.
