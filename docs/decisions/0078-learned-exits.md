# 0078: A recorded flight as the way out of a cave (flight v2, Track F9b; learned paths as guides, part 1)

Date: 2026-11-10. Status: accepted. Builds on [0077](0077-cave-exit.md) (a takeoff from under a roof is first out, then to the
goal, as one proven plan), [0064](0064-route-landings-and-takeoffs.md) (the route takeoff), [0069](0069-cave-flight.md) (no powered
flight underground without `flyCave`). Details and numbers: [../flight.md](../flight.md) "Learned exits (Track F9b)".

## Context

After 0077 the takeoff from inside the owner's cave is refused by its proof, correctly, and the bot walks 102 blocks to open sky
(35 s) before it flies; the Realm's `!test goto home from cave_start 3` takes 90.6 s a run. The owner flies the same stretch in 3 to
4 s on one rocket, and recorded seven takes of it with `!learn`. Their words: "It doesn't have to follow me to a tee but it should
be able to recognize the flight path (like through the cave entrance)", and "it has to pathfind its way out from underground and
then it can head home."

The searched way out of 0077 (`flyCaveExit`) is found there every time and refused every time: "clear at the nominal burn; hits a
solid 1 time at a burn of 9 ticks". What was measured on the cave's fixture before anything was built:

- **Its waypoints are not a line anybody would fly.** They are cut every 24 cells from the flood's way, and a flood of unit steps
  has no idea of a slope: the first two lie at the floor, 3 to 6 blocks beside the owner's line and 1 to 4 under it; the third is 5
  over the owner's line and 11 over the second, 9 blocks farther on (a climb of 50 degrees inside the passage); the fourth is level
  with the third again. Each is a box of 3 x 3 x 3.
- **Four rockets, because the search buys time with them.** Each goal is its own search (pieces of one goal), the first plan that
  reaches the goal is taken, and the heuristic counts the way left at the boosted speed with a weight of 2: a rocket's 20 ticks of
  cost are earned back in about 24 ticks of flight, one waypoint's spacing, and a rocket may be fired again from the ninth tick of
  a burn. The plan burns 47 of its 57 ticks, flies 80 blocks to get 67 from the start, and turns six times by 29 to 87 degrees,
  left and right in turn.
- **The burn of 9 ends a rocket in the turn after the steep climb.** The third rocket is fired as the body comes out of the climb
  at 46 degrees with a turn of 45 to make; when it ends 6 ticks early the tracker asks for a new plan seven times in twelve ticks,
  the body is 1.7 to 2.0 off the reference, and it meets the passage's wall 4 ticks past the third goal, 17 over the start where
  the owner is 10 to 13 over it.
- **The proof flew a kinder planner than the bot has.** The fixture's probe searched in its own thread, where an answer comes
  within the tick that asks; the bot's planner is a worker whose answer comes later. With the answer a tick late (`--async`) the
  same way out is the Realm's line for line: refused at a burn of 9, and flown anyway it is out after 56 to 164 ticks on 3 to 9
  rockets with 6 to 25 plans a takeoff. In the bot a search of 250 to 600 ms answers 5 to 12 ticks late, and a simulation that
  waits for every answer shows none of that.

## Decisions

1. **A recorded flight is matched by where it left the ground, never by its name** (`learn/match.ts matchExits`): a flight of a
   recording (a stretch off the ground of 12 blocks or more, cut at every gap in what the recorder saw) that began on the ground
   within 4 blocks of the body (3 in height), began under a roof, and comes out under open sky (four points of its line in a row
   with nothing over them up to the cruise height). Several takes of one line are several candidates: the nearest takeoff first, but a take whose own line passes within the follower's berth of a block (the owner's nearest does, at a quarter of a block beside its start) after those that keep it.
2. **The line is flown by a follower, not by the route search** (`learn/follow.ts`). Both were built and measured on the owner's
   seven takes. As waypoints for the search (a box every 12 blocks of the line): three of six takes had no plan in 2 s; the three
   plans needed 3 to 4 rockets and zigzagged between the boxes as the flood's did; flown with the planner answering a tick late
   37 of 39 burns came out clean, on 2 to 9 rockets, 70 blocks out after 3.0 to 8.3 s. The follower: six of six takes proven, 78 of
   78 burns out with no hit, 1 to 2 rockets, 70 blocks out after 3.2 to 3.5 s, a quarter of a second for a proof at five burns. It asks nothing of
   a planner, so what the proof simulates is what flies.
3. **The follower flies the line's place, not its timetable.** Every tick: the body's place on the line, an aim on the line as far
   ahead as the body flies in six ticks, and of 54 looks round that aim the one whose glide of the next six ticks stays nearest
   the line and clear of every solid by 0.3, for the burn as the body reports it and for the burn ending as early and as late as
   a rocket's can. No search, no memory of a plan: a correction from the server or a burn of another length changes nothing in
   what it does next.
4. **The rockets go where the recording's went, and one more when the body is slow.** The first one as long after the jump as the
   recording fired it (8 to 11 ticks in the owner's takes: after the glide is on, which is what 0077's wait for the server's flag
   is for); a later one at its place on the line; another whenever the body is under 1.0 a tick with line ahead and none burning
   (a burn of 9 ticks where the recording had a longer one).
5. **The proof stays the gate, and for a learned line it flies more than the five burns** (`glide.ts routeTakeoff`): the whole
   takeoff from standing, the follower out and the climb after it, at burns of 15, 9, 21, 12 and 18 as for every route takeoff;
   then at the eight between them (`LEARNED_PROOF_BURNS`: the five are not the whole range: on the replica the take nearest
   cave_start cleared the five and met a solid at a burn of 14, and with the five-burn proof one run of five came down for
   it; a line drawn from the flood cleared the five and met a wall at 11); then with the burns mixed, which no single
   burn flies (`LEARNED_PROOF_MIXES`: a first rocket of 21 ticks with 9 for every later one, the flight with the least energy,
   and 9 with 21 after it); and in every one of them the brain sees a burn's end two ticks late, as the input loop does
   (`simulateFlight`'s `endLag`, `GLIDE.boostEndLag`), so the climb's rockets have the gaps between them that they have on a
   server. A simulation without a search costs a twentieth of a second, so the fifteen cost less than five did with one.
   Nothing learned is offered without the proof (a caller that asks for no proof gets no learned way). The first take that
   proves clear is taken, of at most three. The other route takeoffs' proofs are as Track F9a left them.
6. **Out is open sky over the body, and then the climb is 0077's.** Past the line's first point under open sky the takeoff is over
   as soon as the body has open sky over it (or at the line's end); the climb keeps the heading the body has and turns to the goal
   as the path ahead clears. The recording's own curve after the mouth is not flown: it leads where the recorder was going, and
   the bot is going somewhere else.
7. **A body that loses the line under the roof lands; it never goes on as a climb nobody proved**, as 0077's ways out. The line
   is lost 5 blocks off it for 5 ticks, with no glide 30 ticks after the jump, with no block of progress along it in 30 ticks,
   and when every look ends in a solid within the horizon two ticks running (the bare box, not the berth: a graze is flown,
   a crash is not). In that last case no rocket goes and the body brakes first (the look turned round until it is under 0.25 a
   tick): a wall put across the passage after the proof is stopped 2 blocks short of, where the follower as first built
   held the body against it on four rockets.
8. **A learned way is tried before the exits and the ways out.** It needs no search (the hall's exits cost the fixture 1.6 s of
   searches that run out their budget), and it is the way somebody showed. Refused, the takeoff goes on exactly as it would
   without a recording.
9. **A new setting, `flyLearned`, default off, needing `flyCave`.** Not `flyCaveExit`: that switch turns on the searched ways out,
   which cost the Realm 2.4 s a takeoff and are refused there every time, and the two must be tried apart. It is powered flight
   under a roof that has flown on the replica and never on the Realm: it is turned on after a `!test goto` series there.
10. **The searched way out is left as it is.** No small change mends it: the owner's own line as its waypoints (the best any
    waypoints can be) still gave no plan for half the takes and 3 to 4 rockets for the rest. What would is the follower on a line
    drawn from the flood. A first, crude one (the flood's way pulled straight wherever a line with a block of berth is clear,
    its corners rounded; twenty minutes of work, not in the repository) was proven at the five burns and flew 12 of 13 burns
    clean on 1 to 2 rockets, 70 blocks out after 2.9 to 3.0 s, with one hit at a burn of 11. That is a track of its own.
11. **The loader and the matcher know entries too.** A recording is read into its flights (`learn/guide.ts guidesOf`: every flight,
    whether it left the ground or stood again), and `matchEntries` finds the flights that came from under open sky and stood
    again under a roof near a goal. Nothing flies them yet.
12. **The recordings never leave the config directory.** The bot reads `<config dir>/paths` (`learn/store.ts PathStore`, a file
    read again only when it changed). The offline probe is given a folder by argument and prints positions relative to the
    start only; the replica's test is given one by environment variable and moves the recordings with the replica into a
    temporary folder. The unit tests fly synthetic recordings through synthetic caves.

## Consequences

- With `flyCave` and `flyLearned` on, a takeoff where somebody recorded a way out flies it from where the bot stands: offline on
  the owner's cave out after 55 to 62 ticks on 1 to 2 rockets at every burn from 9 to 21 and at four mixes of them, each of six
  takes, 70 blocks from the start after 3.2 to 3.5 s (the owner: 3.0 to 3.7 s). On the replica every run of the final series
  left the ground at cave_start and was home in 59.9 to 65.4 s (72 to 73 with the walk out); the Realm's walk out is three
  times the replica's.
- Without a recording that matches, with the setting off, or where the proof refuses: nothing changes (the unit tests compare the
  decision's lines).
- The decision costs fifteen simulations for a take that clears and no search: 0.8 s on the development PC for the owner's cave
  offline, 0.5 to 0.6 s on the test host for the unit test's cave, 1.3 to 1.8 s on the replica's bot (its cells are the live
  model's). Each take refused before it costs up to fifteen more.
- A recording is trusted for its line and for nothing else: a world that changed since (a wall across the passage) is refused by
  the proof in one line, and a wall that comes after the proof is stopped short of; a pillar on the line is flown round and
  proven so.
- The proof has the limits 0077 named (a simulation, no network latency, the model's world), less two: no planner answers late
  in it or in the flight, and it flies every burn. It has no margin: a climb that clears a solid by half a block is "clear",
  which the replica's shell showed (one flight of 31 did not get over it, on a take the five-burn proof had passed). A berth
  for the climb, or refusing a climb that had to steer, is the owner's to decide: either refuses every take on the replica
  and none on the cave's fixture.
- The line is the recorder's and so are its limits: a recording made out of the recorder's view has gaps and is cut at the first;
  one whose takeoff was more than 4 blocks from where the bot stands is not used (a walk to its start is a later track's).

## Measured

How it works: [../dev/flight-cave-learning.md](../dev/flight-cave-learning.md) "Flying out along a learned line". The test
cave is the owner's (seven recorded takes of its way out with `!learn`; six leave the ground within 4 blocks of the cave's
start waypoint, the seventh 7 away). The fixture is that cave exported from the world cache; the replica is the fixture
built on bds-fly2.

**The searched way out of 0077, on the fixture** (`scripts/cave-exit-probe.ts`, the PC):

- The waypoints against the owner's seven lines: the first two at the floor, 3 to 6 blocks beside the line and 1 to 4
  under it; the third 11 over the second only 9 blocks farther on (50 degrees inside the passage) and 5 over the line;
  the fourth level with the third. The owner climbs 12 to 19 degrees all the way.
- The plan fires at ticks 3, 24, 36 and 46, burns 47 of its 57 ticks, flies 80 blocks to get 67 from the start and turns
  six times by 29 to 87 degrees, left and right in turn.
- The burn of 9: the third rocket is fired as the body leaves the steep climb with a turn of 45 degrees to make; ending 6
  ticks early it leaves the body 1.7 to 2.0 off its reference, the tracker asks for a new plan seven times in twelve
  ticks, and the body meets the passage's wall 4 ticks past the third goal, 17 over the start where the owner is 10 to 13
  over it.
- Not the cause: the takeoff from standing (the plan's first edge is the jump and a rocket at tick 3 along the bearing of
  the first waypoint, which is what the owner does); the margin: at 0.2, 0.25 and 0.3 with risk weights of 0.5, 2 and 2
  the plans have 4 to 5 rockets and, with the planner a tick late, 12, 12 and 11 of 13 burns come out clean, after up to
  165 ticks under the roof. The plan's last ticks turn by 87 degrees, but the hit comes two goals before it.
- With every answer a tick late (`--async --snapshot`) the fixture gives the Realm's line for line: the same plan (57
  ticks, 4 rockets, 6 076 nodes), "clear at the nominal burn; hits a solid 1 time at a burn of 9 ticks: refused". Flown
  anyway at the 13 burns: 11 clean, on 3 to 6 rockets, 70 blocks out after 3.0 to 5.2 s; at a burn of 11 it ran out its
  200 ticks under the roof on 10 rockets in two runs of three and came out after 164 ticks on 9 in the third (the searches
  end on wall-clock budgets, so runs differ).

**The recorded line as waypoints, or followed** (the owner's takes; the follower as first measured, single burns, every
burn's end known at once):

| | the line as waypoints for the search (a 3 x 3 x 3 box every 12 blocks) | the line followed (`learn/follow.ts`) |
|---|---|---|
| takes with a takeoff | 3 of 6 (the other three: no plan in 2 s) | 6 of 6 |
| what is planned | 56 to 71 ticks, 3 to 4 rockets, turns of 45 and 90 degrees between the boxes | nothing: the line itself |
| burns 9 to 21 flown with no hit, the planner in the thread | 37 of 39 | 78 of 78 |
| the same with the planner answering a tick late | 37 of 39 | 78 of 78 (it asks no planner) |
| rockets to the way's end | 2 to 5 in the thread, 2 to 9 a tick late | 1 to 2 |
| 70 blocks from the start | 3.0 to 4.1 s in the thread, 3.0 to 8.3 s a tick late | 3.2 to 3.5 s |
| the decision | the search up to its 2 s; 0.2 to 1.7 s to a plan and one simulation | 0.25 s a take at five burns, no search |

**Offline, the owner's cave** (`scripts/cave-exit-probe.ts --cruise 133 --paths <folder>`, the PC; the simulations with
the terrain columns, so the first two columns are 0077's measured again):

| | 0077's way out, the planner in the thread | the same, the planner answering a tick late (as the bot's does) | the learned line, each of the six takes |
|---|---|---|---|
| the proof | clear at the five burns | "clear at the nominal burn; hits a solid 1 time at a burn of 9 ticks: refused" (the Realm's and the replica's line) | clear at the thirteen burns and the two mixes |
| burns 9 to 21 flown (13) | 13 of 13 out, no hit | 11 of 13 out with no hit (a hit at 9; at 11 never out: 201 ticks and 10 rockets under the roof, then down) | 13 of 13 out with no hit, and four mixes (21 then 9, 9 then 21, 18 then 9, 20 then 12): 102 of 102 for the six takes, every burn's end seen two ticks late |
| under the roof | 54 to 73 ticks, 3 to 4 rockets | 56 to 99 ticks and 3 to 6 rockets where it came out | 55 to 62 ticks, 1 to 2 rockets (one where the first burn is a long one) |
| 70 blocks from the start | 3.0 to 3.9 s, 21 to 27 over the start, on 3 to 5 rockets | 3.0 to 5.2 s where it came out, on 3 to 6 rockets | 3.2 to 3.5 s, 28 to 38 over the start, on 2 to 3 rockets (the way out's, and the climb's first towards the cruise height) |
| the body off the line | | | at most 0.7 and 1.1 (the two takes begun within a block of the start, at its height), 1.5 to 1.8 (the four begun 2 blocks off and 2 up: the join) |
| the nearest solid | | | under the roof 0.7 blocks from the gliding box for the nearest take, 1.4 for the second (the recorded lines pass 0.3 to 0.9 from a block within their first 7 blocks, beside the start, and keep 1.2 to 3.5 of room from 16 blocks on, but for one take that passes the mouth's rim at 0.8); after the hand-over 3.1 to 3.7, at the mouth's rim, and nothing nearer for the 352 ticks simulated; the climb steers for nothing |
| the decision | 4.8 s | 4.2 s to the refusal | 0.8 s for a take that clears (15 simulations, no search) |

From the four corners of the start's cell (0.4 each way from its centre) the same: proven, 52 of 52 single burns out
with no hit. The owner: 70 blocks out after 3.0 to 3.7 s, 24 to 45 over the start, on one rocket; they level off at 43
to 70 over the start where the bot climbs on to its cruise height. The decision's time elsewhere: 0.5 to 0.6 s for the
unit test's cave on the test host and on the PC (15 simulations); 1.3 to 1.8 s on the replica's bot, whose cells are the
live model's (15 simulations, the take tried first proven; 1.5 to 2.1 s and 17 simulations when the nearest take was
tried first and refused at its second). The owner's recordings were not taken to the test host, so the fixture's number
is the PC's.

**On the server** (bds-fly2, the replica, `FLY_CAVE_ONLY=tripOut FLY_CAVE_STYLE=1 FLY_CAVE_REUSE=1`):

| | 0077 (its own runs) | `flyLearned` off (the default) | `FLY_CAVE_LEARNED` (the final code) |
|---|---|---|---|
| arrived | 5 of 5 | 5 of 5 | 6 of 6 |
| seconds to the goal | 71.6 to 73.0 (median 72.3) | 70.6 to 72.3 (median 71.5) | 59.9 to 65.4 (median 63.4) |
| flights a run | 1 (a vertical takeoff) | 1 (a vertical takeoff) | 1 (the route takeoff along the learned line) |
| the walk before the takeoff | 32 blocks to open sky | the walk to open sky; the takeoff 11 blocks from the start as the crow flies | 0: every run leaves the ground at the start |
| flights ended `roof` | 0 | 0 | 0 |
| damage | 0 | 0 | 0 |
| rockets a run | 6 to 8 | 6 to 8 | 6 to 7 |
| rockets that fired nothing | 0 | 0 | 0 |
| the route takeoff at the start | the hall's exit planned and refused by its proof, 1.7 s | the same: two cells of the opening with no plan, the hall's exit refused by its proof, 1.8 s | 6 learned ways out; the take 0.8 from the start tried first (its line has the follower's berth, the nearest take's has not) and proven at the thirteen burns and the two mixes, the simulated climb steering 29 ticks for the shell; 15 simulated, 1.3 to 1.8 s |
| under the roof | | | the first rocket at tick 9, 6 gliding ticks in (the glide confirmed at tick 4 or 5); out after 58 to 59 ticks on 1 to 2 rockets (the second 54 to 69 blocks along the line, the body at 0.78 to 0.85 a tick; none in one run of the six), at most 0.98 off the line, no steering |

The series as the proof grew:

| the proof | runs | arrived | what flew |
|---|---|---|---|
| five burns (as every route takeoff's) | 5 | 4 | the take nearest the start, proven. Four runs home in 60.8 to 63.8 s. In the fifth the first burn was a long one (no second rocket under the roof); the climb then met the replica's shell 6 under its top, 176 blocks from the start; the flight ended there and the trip fell from that height: 71 of damage, no arrival |
| every burn from 9 to 21 | 8 | 8 | that take refused ("clear at the nominal burn; hits a solid 1 time at a burn of 14 ticks"), the next one proven and flown: 59.4 to 67.1 s, 0 damage |
| every burn, the two mixes, the burn's end seen late | 6 | 6 | the same: 59.5 to 64.3 s, 0 damage |
| the same; the follower gives the line up for a crash ahead; the proof's cells remembered | 6 | 6 | the same take, the nearest refused at its second simulation ("ends in water at a burn of 9 ticks"): 60.9 to 64.7 s, 0 damage; 17 simulations in 1.5 to 2.1 s |
| the same; the takes whose own line has the follower's berth tried first (the final code) | 6 | 6 | the take 0.8 from the start, tried first and proven, none refused: 59.9 to 65.4 s, 0 damage; 15 simulations in 1.3 to 1.8 s |

**Where the replica is not the Realm.** Under the roof it is the Realm's cave as far as anything shows: the replica is the
fixture's box cell for cell (the fixture has no chunk it does not know), and 0077's way-out search returns the same plan
on the Realm and on the fixture node for node (6 076 nodes). The opening to the sky that the fixture and the replica have
and the Realm's flood did not find is 15 over the start and about 10 blocks from it on the side away from the line; no
take passes it. Beyond the mouth the replica's box stands inside a stone shell one block thick, from the flat world up to
the box's top, far over the hill, and the flight home crosses it 172 to 190 blocks from the start; the Realm has no
shell, so the cruise height on the replica is the shell's and not the hill's. Simulated with the terrain floor (the
probe, `--replica` against the fixture): on the replica's model the climb steers 21 to 42 ticks for the shell and passes
its top with 0.4 to 1.1 blocks to spare at every burn; on the fixture the climb steers for nothing and is never nearer
than 3.1 blocks to a solid after the hand-over. That half block is what the first series' fifth run lost. The replica's
bot refuses the take nearest the start with one proof or another (a solid at a burn of 14; with the burn's end seen late,
water at a burn of 9) where the probe on the replica's model proves all six: the bot's model is the live one (the
terrain's columns known live, from the cache or not at all, and a cell it has not been sent is a wall to the follower),
the probe's is the fixture whole.

**The regressions** (bds-fly3 for fly-route-land and fly-route, bds-fly2 for the rest; `flyLearned` off):

| suite | result |
|---|---|
| fly-route-land (the room's route takeoff, the stack's ledge, the holes' vertical) | 7 of 7 green, twice |
| fly-route | 3 of 3 green, twice |
| fly-course, FLY_AREA 71520,69472 | 8 of 8 with nothing else running; 7 of 8 in a run beside the probe and unit jobs (the rings course completed neither of its two runs, 1 and 2 of 5 rings); not run a third time |
| fly-cave trip C (`FLY_CAVE_STYLE=1`, 5 runs) | 5 of 5 arrived, damage 0: 88.8 to 93.2 s in four, 143.6 s in one (5 walks and 33 ticks in the cave's water on its way in, a case decision 0076's runs have too); 0077's three runs took 81.8 to 98.0 s. The trip takes off from the home pad: none of this code runs in it with the setting off |
| fly-cave tripOut, the setting off | the middle column of the server table: as before |

`route/tracker.ts` and `route/search.ts` are untouched.

**On the Realm before this** (`!test goto home from cave_start 3`): 90.6 s a run: 0.5 s of deciding, 35 s of walk to open
sky (102 blocks), a flight of 710 to 770 ticks from there (36 to 38 s), 14 s of walk at home.

## Open points

- **It has not flown on the Realm.** Offline on the fixture and on the replica it flies; the Realm has latency, a server's
  own rocket timing and the real cave. `flyLearned` ships off for that reason. Expected there with the learned way: no
  walk out, the decision 1 to 2 s, the flight starting 46 blocks farther from home: 55 to 60 s a run, one flight (an
  estimate). All takes refused: the 90 s run plus the proofs' time.
- **The proof is a simulation, and "clear" has no margin.** Fifteen flights (every burn, two mixes, the burn's end seen
  late), no network latency, the model's world. On the replica every proven take's climb passes the shell's top by half
  a block, and 30 of the 31 flights of the five series got over it (the one that did not flew a take the five-burn proof
  had passed and every later proof refused); on the fixture nothing is nearer than 3.1 blocks after the hand-over. A berth
  for the climb in the proof (say, nothing within 2 blocks from 20 ticks after the exit) or the jump takeoff's rule (a
  climb that had to steer is no first choice) would refuse every take on the replica and none on the fixture; neither is
  built, because the replica would then show nothing. A rocket that fires nothing in the climb is not simulated.
- **The line must begin where the bot stands.** A takeoff 5 or more blocks from every recording's start does not use one;
  walking to a recorded start, or joining a line part of the way along it, is not built. A recording made from a block
  two over the floor is flown from the floor beside it (the join costs up to 1.8 off the line and is proven).
- **Out is where the sky is open, and the recording's curve after that is not used.** On the test cave the line points
  near the goal's heading there by chance; a goal on the other side may be refused.
- **By 70 blocks out the bot has fired 2 to 3 rockets where the owner fires one.** One or two get it out (two when the
  first burn is a short one: the body is then under 1.0 a tick before the mouth); the next is the climb's first towards
  the cruise height, which lies over where the owner levels off. The cruise height is the flight's business, not the
  takeoff's.
- **Three takes are tried and the first that proves clear is flown**, in the matcher's order, not the take with the most
  room in its simulation; a fourth to sixth take is never tried.
- **The searched way out (`flyCaveExit`) is as 0077 left it**; the follower on a line drawn from the flood is the way to
  mend it (decision 10).
- **The proof of the route tracker's takeoffs waits for every plan.** A simulation cannot know how late the worker
  answers; the room, the hole and the stack plan once and fly, so they are not touched by it; a way out that re-plans is.
- **The panel's poll payload is 8 bytes under its bar** (20 092 of 20 100) with the `flyLearned` row: the next setting
  moves it.
- **Two loaders.** `chat/commands-learn.ts loadPaths` (the `!learn list` commands) and `learn/store.ts PathStore` (the
  flight) both read the folder; the store checks every sample and remembers what it read.
