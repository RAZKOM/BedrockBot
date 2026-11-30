# 0077: Taking off from inside a cave: first out, then to the goal, as one proven plan (flight v2, Track F9a)

Date: 2026-11-09. Status: accepted. Builds on [0054](0054-glide-down-and-ledge-takeoff.md) (the jump takeoff simulated before it is
chosen), [0064](0064-route-landings-and-takeoffs.md) (the route takeoff), [0069](0069-cave-flight.md) (no powered flight underground
without `flyCave`), [0074](0074-cave-entry.md) (the way in). Details and numbers: [../flight.md](../flight.md) "Cave exit (Track F9a)".

## Context

The owner (2026-11-09): "What are we doing wrong that the bot can't fly from start to finish? I can do it in the realm." They take
off inside their cave, fly out of its mouth and climb away. The bot, from the same spot, hit the roof once or twice on every trip out
(the Realm's `!test goto home from cave_start 3`: 3 of 3 arrived, 136 s a run, 20 to 30 s of each lost to it).

What the log, the cave's fixture and the owner's recorded exits show:

- The route takeoff's "exit under open sky" is a cell with 16 of air over it. The hall of a cave has that too. The plan to it was
  sound (21 ticks, one rocket); nothing was known about what followed it. The climb turned to the goal's heading at the exit, 6 over
  the exit cell, and its straight glide met the hall's wall 14 ticks on: "nothing clears the solid ahead in the climb ... (roof)". The
  flight came down 11 to 18 blocks lower than it had started. Offline on the fixture the same takeoff ends the same way, line for line.
- The jump and the vertical takeoff simulate their whole climb before they are chosen. The route takeoff did not.
- The owner's exits (seven recorded takes): one rocket once the glide is on, out along the passage, and no turn at the exit: the
  heading curves to the goal's over the next 35 blocks while the climb steepens; 70 blocks out after 3.0 to 3.7 s.
- Every route takeoff asked for its own plan a second time on its first tick ("the corridor ahead is blocked", on a plan 300 ms old).
- Seven rockets "fired nothing" in the same log, none of them the first rocket of a takeoff: all in the climb or the cruise.

## Decisions

1. **A takeoff from under a roof is two phases: first out, then to the goal.** The owner: "the human nature part is first getting
   out of the cave then flying home, not just flying home from within the cave. It doesn't have to pathfind its way home from
   underground, it has to pathfind its way out from underground and then it can head home." Phase 1 ends when the body has open
   sky over it (the sky check's 3 x 3, free up to the cruise height); until then the goal's bearing steers nothing: not the exit
   chosen, not the plan, not the climb's heading. Phase 2 is the flight as it always was. (A trip from underground to underground
   that should stay underground is the corridor's, and is not touched.)
2. **A route takeoff is offered only with a proof of the whole of it** (`glide.ts routeTakeoff`, wired in `commands-fly.ts
   routeTakeoffFor`): the takeoff simulated from standing with the flight's own options and the flight's own view of the world (the
   live model, the cache where it has nothing), the tracker flying the plan out to the exit and the brain's climb after it, for 300
   ticks past the plan. It clears when the tracker came out through the exit, nothing was hit, the body stayed dry and is still
   flying, at the nominal burn (15 ticks) and at 9, 21, 12 and 18. A plan without that is refused with what its climb met, and the
   takeoff chain goes on as it does after any refusal (a takeoff site, the walk out). Of the proven plans the one that is out under
   open sky soonest wins; the time to the goal only breaks a tie.
3. **After the exit the climb keeps the exit's line until the sky is open, then turns to the goal as the path ahead clears**
   (`brain.ts climbYaw`, for a proven route takeoff): under open sky the heading turns `CURVE_STEP` (4 degrees) a tick towards the
   target when the glide of the next 20 ticks on the new heading meets no solid, else it stays. This is the owner's recorded line.
   A fixed heading held until a sky check passes and then released to the goal was built first and measured worse: at a burn of 11
   ticks the body left the mouth 40 degrees off the held heading and the release's intermediate headings met the shore's hill.
4. **The exits tried lie apart** (`exitsToTry`, 8 blocks) and an exit beside one whose climb was refused is not tried: three cells
   of one hall were three plans to the same end.
5. **Where no exit's climb clears, the ways out under the roof** (`route/takeoff.ts waysOut`; `flyCave` and the new `flyCaveExit`
   on): a flood that stays under the roof (a cell under the real sky, no solid up to the cruise height, is a way out and is not
   flooded past), through cells with a block of room each side, with the flood's way to each; the plan goes through a waypoint every
   24 cells of that way, the exit, and a point in the open 12 blocks out along the heading with the longest run of open sky,
   searched in pieces of one goal. It is proven as in 2 and flown by the same tracker. Should the tracker lose its plan under the
   roof, the body lands; it never goes on as a climb nobody planned.
6. **`flyCaveExit` ships off.** The way out is powered flight under a roof that has only flown offline (the fixture, the unit
   worlds). On the replica its proof passed at the nominal burn and refused it at a burn of 9, so it never flew on a server. It is
   to be turned on after a `!test goto` series on real terrain.
7. **The plain tracker flies the way out, not the cave style's rules.** Measured on the owner's cave at burns 9 to 21: with the cave
   rules (the bail-out a block off the reference) 2 of 7 came out and 5 bailed out in a passage 14 wide; plain, all 7 came out
   with no hit. `PLAN_CLEAR_MIN` (no rocket on a plan that grazes) holds in both.
8. **The second plan at a route takeoff's start is explained and left in** (`route/tracker.ts` is unchanged): the burn hazard's
   index is -1 when there is none and the body matches index -1 while it still stands on the plan's start, so `-1 >= -1` asks for
   every plan from the worker again; and a plan from standing beside a wall, which keeps less than the margin on its first edges
   by construction, is checked against the full margin. The second search returns the same plan. Correcting the comparison, for
   every driver and then only for the route takeoff, was built and taken out: with either in the tracker fly-course's rings did
   not complete a run in six whole-course runs, and with the file as it was the course was 8 of 8 twice. The cause was not found.
9. **No rocket before the server confirms the glide** (`controller.ts`, `ROCKET_GLIDE_WAIT`), in every takeoff of the flight
   controller, as the route driver and the corridor's driver already did. After 6 predicted gliding ticks without the flag the rocket
   goes as before (a flag that late would cost the takeoff its glide).
10. **A rocket entity is matched where the rocket was used** (`rocket.ts`), not only where the body is when its packet is read: the
    server spawns it at its own body and the local body is a round trip of ticks farther on. One that comes after its use was written
    off is logged ("that rocket did fire"). This is a hypothesis for the Realm's mid-flight "fired nothing" lines, built so the
    Realm's log can confirm or refute it; it cannot be reproduced on a local server.

## Consequences

- From inside the owner's cave the hall's exits are refused before anything flies, in one log line, and the bot walks out and takes
  off outside, as after any refusal. The Realm's roof flight, its landing 11 to 18 blocks lower and the walk out of that hollow
  (44 to 73 s a run) are gone; what the trip then costs is the walk from the start to open sky.
- With `flyCaveExit` on the takeoff goes out through the mouth in one flight where its proof passes (offline on the fixture: out
  after 54 to 76 ticks on 3 to 4 rockets, 70 blocks out after 3.0 to 4.0 s, no hit at any burn from 9 to 21, on three different
  plans). The owner does it on one rocket in the same time.
- A route takeoff costs its proof: up to 5 simulations a candidate (about 0.1 s each), the ways out a flood and a search of up to
  2 s. The whole decision is bounded by `TAKEOFF_BUDGET_MS` (6 s) of starting new work; on the fixture it took 4.1 s on the
  development PC and 4.3 s on the Mac.
- The proof flies the nominal burn and four others, not every burn, and the simulated server has no latency. A takeoff can still
  fail live where its proof passed; it then ends as before (`roof`, or a landing under the roof) and the trip walks on.
- A route takeoff that used to fly and bump into something on the way up is now refused (a head bump under the takeoff's own roof
  excepted). The room, the stack and the holes of Track F3 still take off (fly-route-land).
- Learned paths (the owner's recordings) are not used by the planner. What it would need: `TakeoffRouteOptions` taking a preferred
  way (its cells in place of the flood's, so `wayGoals` cuts the waypoints from the recorded line) and a heading profile for the
  climb in place of `climbYaw`'s turn; the proof stays as it is.

## Measured

How it works: [../dev/flight-caves.md](../dev/flight-caves.md) "Cave exit".

**First.** The Realm found 31 exits under open sky from cave_start, all in the cave's hall (the exit it took had exactly 16 of
air and rock over that). The plan to it was 21 ticks, one rocket; the body came out 6 over the exit cell and the climb turned to
the goal's heading into the hall's wall ("the goal's heading, 1.27 a tick, the straight glide hits in 14 ticks"); the flight
came down 11 to 18 blocks lower than it began, the walk out from there took 24 to 60 s, and the next route takeoff (an exit one
cell away under the same roof) did the same in one run of three. Offline
(`node scripts/cave-exit-probe.ts --unproven --cruise 133`) the same takeoff is the same line for line: the plan of 21 ticks and 153 nodes, out at tick 23, the straight glide hits in
11 ticks, `roof` at burns of 9, 15 and 21 ticks. The replica does not show it: there the route takeoff found no plan and the bot
walked out (the fixture has an opening to the sky 35 flood cells from cave_start that the Realm's flood never found; its first
three exits were three cells of that opening, each a search that ran out its budget): 5 of 5 arrived in 72 to 75 s, one flight
a run, no `roof`. The Realm's log has seven rockets that fired nothing in the three runs, at ticks 32, 39, 76, 83, 135, 52 and
130 of their flights, all at 1.5 a tick and more, none the first rocket of a takeoff; on the replica (no latency) none.

**The owner's recorded exits** (seven takes of `!learn`, read offline): the rocket 0.3 to 0.5 s after the jump, out along the
passage climbing 12 to 19 degrees, no turn at the exit: the heading curves to the goal's over about 35 blocks beyond the mouth
while the climb steepens to 38 degrees; 70 blocks out after 3.0 to 3.7 s and 24 to 45 over the start, on one rocket. Swept
through the fixture's world with the gliding box, every take's exit is clear (the only contacts are two takes' landings on the
hilltop at the end).

**The ways out**: the flood of the owner's cave is 8 790 cells in 19 ms on the PC (flooding on through the open sky took
400 000). With the cave style's rules 2 of 7 came out and 5 bailed out a block off the reference in a passage 14 wide; plain,
all 7 came out through the mouth with no hit.

**Offline, the owner's cave** (`scripts/cave-exit-probe.ts --cruise 133`, the PC):

| | the takeoff as it was (`--unproven`) | `flyCaveExit` off | the way out |
|---|---|---|---|
| what is flown | the hall's exit, the climb turned there | nothing: the hall's exit is refused ("roof: down at ..."), the bot walks out | 5 goals, 57 ticks planned, 4 rockets planned |
| burns 9 to 21 (13) | `roof` at every burn tried (9, 15, 21) | | 13 of 13 out and flying 400 ticks on, no hit |
| the way out | 23 ticks, 1 rocket | | 54 to 76 ticks, 3 to 4 rockets |
| 70 blocks from the start | never | | after 3.0 to 4.0 s, 21 to 27 over the start |

The way out's plan at other margins and risk weights (0.2 / 0.5 and 0.25 / 2): 13 of 13 each. Without the open point the plans
at 0.15 / 0.5, 0.25 / 0.5, 0.25 / 2 and 0.3 / 2 gave 13, 8, 12 and 10 of 13: the losses were `roof` ends just outside the mouth.
The owner's takes: the same time, lower, on a third of the rockets. The decision's time, the planner in the thread: 4.1 s on the
PC and 4.3 s on the deploy host, of which 1.6 s are two searches that run out their 800 ms on the fixture's opening the Realm
does not have, 0.2 s the way's search and the rest the six simulations with the tracker's searches inside them.

**On the server** (bds-fly2, the replica, `FLY_CAVE_ONLY=tripOut FLY_CAVE_STYLE=1`, 5 runs each):

| | before | `flyCaveExit` off (the default) | `FLY_CAVE_EXIT=1` |
|---|---|---|---|
| arrived | 5 of 5 | 5 of 5 | 5 of 5 |
| seconds to the goal | 71.9 to 74.9 (median 72.6) | 71.6 to 73.0 (median 72.3) | 73.3 to 76.5 (median 74.5) |
| flights a run | 1 (a vertical takeoff after a walk of 32 blocks to open sky) | 1 (the same) | 1 (the same) |
| flights ended `roof` | 0 | 0 | 0 |
| damage | 0 | 0 | 0 |
| rockets a run | 6 to 8 | 6 to 8 | 6 to 8 |
| rockets that fired nothing | 0 | 0 | 0 |
| the route takeoff at cave_start | no plan to three cells of one opening (2.4 s), refused | no plan to two cells of that opening, the hall's exit planned and refused by its proof ("roof: down at ..."), 1.7 s | the same, then the way out: 56 ticks, 4 rockets, 5 927 nodes, 80 ms; its proof clear at the nominal burn, one hit at a burn of 9 ticks: refused; 3.9 s |

The replica never had the Realm's `roof` ends, so its trip is the same before and after: the walk out and a vertical takeoff.
What it shows is the decision: the hall's exit is planned and refused before anything flies, in one line; and the way out is
refused there by its proof (the worker's plan on the replica is one tick shorter than the offline one and the simulation at a
burn of 9 ticks touched something once). The first series refused the way out as "enters terrain not loaded" because the
simulation saw only the live model.

The regressions (bds-fly3 for fly-route-land and fly-route, bds-fly2 for the rest; nothing else on the machine):

| suite | result |
|---|---|
| fly-route-land (the room's route takeoff, the stack's ledge, the holes' vertical) | 7 of 7 green |
| fly-route | 3 of 3 green |
| fly-course, FLY_AREA 71520,69472 | 8 of 8, twice (the base commit the same day: 8 of 8 and 7 of 8, the slalom) |
| fly-cave trip C (`FLY_CAVE_STYLE=1`, one run, three times over the day) | arrived each time: 81.8, 98.0 and 94.1 s; damage 0, 0 and 3.8 |
| fly-land | 4 of 5: `!fly stop in the air` waits 60 s for a "landed (stopped)" reply that a trip superseded by `!fly stop` no longer says; the flight itself landed `stopped` 15.6 s after its start. The base commit fails the same case the same way |

**The second plan at the start**: with either correction of the comparison in the tracker no rings run of fly-course (bds-fly2,
FLY_AREA 71520,69472, two runs a course, a course passes when one of them completes) completed in six whole-course runs (0 of
12), the last four alone on the machine (the rings flown alone, three and four runs a batch, did complete one run of each
batch); with the tracker file unchanged and the rest of this decision in place the course was 8 of 8 four times.

**Expected on the Realm** (`!test goto home from cave_start 3`): 136 s a run before; the roof flight, its landing and the walk
out of the hollow were 44 to 73 s between the first takeoff and the one that flew home; a walk from cave_start to open sky and a
takeoff there is about 40 steps: 95 to 110 s expected; with `flyCaveExit` on, 75 to 85 s where the way out is proven.

## Open points

- The way out has never flown on a server: offline it is proven and flies at every burn; on the replica its proof passed at the
  nominal burn and refused it at 9 ticks, so the bot walked out. `flyCaveExit` shipped off for that reason (it now asks for a
  drawn line: [../dev/flight-lines.md](../dev/flight-lines.md)).
- The proof is as good as its simulation: five burns, every rocket of a simulation the same, no latency, the model's world.
- Three to four rockets where the owner uses one: the way's waypoints follow the flood's way along the floor, down to the
  passage's low point and up again; the owner flies one rising line. Boxes as high as the air over the cell did not change the
  plan (the same 48 ticks and 4 rockets, the search 650 ms against 200).
- The recorded paths are not used (taken up by the learned exits: [../dev/flight-cave-learning.md](../dev/flight-cave-learning.md)).
- The mid-flight rockets that "fire nothing" are a hypothesis until the Realm's log shows the new lines.
- The fixture is not the Realm: the fixture has an opening to the sky near cave_start that the Realm's flood did not find; the
  replica, built from it, behaves like the fixture.
- The decision takes seconds (4 s on the fixture): two of them are searches that run out their budget on cells of one opening.
- Underground to underground (cave_start to cave_end without going out) is the corridor's, and its windows are flown by the
  corridor's own driver, which shares none of this decision's changes.
- The second plan at the start is explained, not removed; the cause of the rings' failures with either correction is not
  understood.
