# Learned cave exits and entries: how it works

How the bot uses a flight somebody recorded with `!learn` as a guide out of a cave (a takeoff under a roof) and into one
(a flight that ends standing beside a goal under a roof): how a recording becomes a line, how a line is matched to where
the bot is, the follower that flies it, the proofs that gate it, the hand-over from the cruise and the touchdown. The
player's side is in [../flight.md](../flight.md); the other developer files are listed in [flight.md](flight.md). Cave
flight, the searched way out and the corridor's way in are in [flight-caves.md](flight-caves.md); lines drawn through a
cave with no recording, which reuse this code, are in [flight-lines.md](flight-lines.md). Decisions:
[0078](../decisions/0078-learned-exits.md) (the way out), [0080](../decisions/0080-learned-entries.md) (the way in), on
[0077](../decisions/0077-cave-exit.md) (out first, then to the goal), [0064](../decisions/0064-route-landings-and-takeoffs.md)
(the route takeoff and landing), [0076](../decisions/0076-land-by-time.md), [0074](../decisions/0074-cave-entry.md) and
[0069](../decisions/0069-cave-flight.md) (no powered flight underground without `flyCave`).

```
the way out: the route takeoff (commands-fly.ts routeTakeoffFor, route/takeoff.ts planTakeoffRoute), flyCave and flyLearned on
 the recordings in <config dir>/paths (learn/store.ts)  ->  their flights (learn/guide.ts guidesOf: a stretch off the ground,
   12 blocks or more, cut at every gap; a line of points a block apart, the rockets fired on it)
 matched by geometry, never by name (learn/match.ts matchExits):
   it left the ground within 4 blocks of the body (3 in height), under a roof, and comes out under open sky
   the nearest takeoff first, a line that itself grazes a block after those that do not; at most 3 tried
 each: the PROOF (glide.ts routeTakeoff), the whole takeoff simulated at every burn from 9 to 21 ticks, at two mixes of
   them and with a first rocket that fires nothing, each burn's end seen two ticks late:
   the follower along the line (learn/follow.ts), out under open sky, then the climb of decision 0077
   proven: taken, nothing else is tried     refused: one line, the next take
 none matches, or none proven: the exits and the ways out of decision 0077, as without a recording
 the flight (brain.ts guideTakeoff): the follower flies the line; out once the body is past the line's first open sky and
   has open sky over it; then the climb keeps its heading and turns to the goal as the path ahead clears (climbYaw)

the way in: a flight to a goal (tasks/process/fly.ts watchEntry), flyCave and flyLearnedEntry on, once it is in the air:
 the recordings  ->  the flights that stood again within 4 blocks of the goal, under a roof, after open sky
   (learn/match.ts matchEntries: by where they stand, never by name)
 each as a LINE (learn/entry.ts entryLine):
   the hand-over WINDOW: 24 blocks of its open air, ending 20 before its last open sky, flown at 0.9 a tick or more
   a LEAD-IN before it: the window's heading and slope drawn straight backwards, up to 40 blocks, through free air only
   the touchdown: the goal's own cell, or where the take does not fly to that the nearest standable cell within 2 blocks
   of it that it does; the line ends where it comes nearest the touchdown
 each PROVEN (proveEntry): 39 flights from the hand-over to standing, the recording's own state and every extreme of what
   the hand-over allows (3 beside the line, 5 over, 2 under, 0.5 to 1.25 of its speed, 25 degrees off its heading; early,
   in the middle, late); no hit, no water, the line never lost, standing within 2 blocks, coming down under 0.45 a tick
   on the live model, the world cache where the live model has nothing yet; every cell asked is remembered
 of those that clear, the one with the most room: the flight is RETARGETED to it (the landing it had is the fallback)
 the cruise (brain.ts cruise): to the lead-in as to a route landing's corridor; a dive along the line for the height left;
   a helix beside the lead-in's start when it comes in too high
 the HAND-OVER: on the lead-in to the flier (entryJoin: near the line, heading along it; open air)
   in the window the flier COMMITS: the body inside the proof's box (entryCatch) and the proof confirmed on the live world
   (every remembered cell the same: entryWorldSame)          not committed by the window's end: MISSED -> a go-around,
                                                             twice at most, then the fallback (climbing away first)
 the flier (EntryFlier): the follower along the line, no rocket, never faster than the recording (a tick of looking back),
   the touchdown: the brake as late as it still stops over the goal's cell, the creep onto it, the sink; standing
   the line lost under the roof: brake, the nearest ground (`roof`), as a learned exit
 no recording that ends there, the setting off, every proof refused: nothing of this runs
```

## Settings and switches

- `flyLearned` (default off): with `flyCave on`, a takeoff under a roof flies out along a recorded path that left the
  ground where the bot stands, when its proof clears. It is its own switch, not `flyCaveExit` (the searched or drawn way
  out): the two are tried apart.
- `flyLearnedEntry` (default off): with `flyCave on` and the route planner on (`flyRoute auto`), a flight to a goal under a
  roof ends along a recorded path that came in from open sky and stood again by the goal, when its proof clears. Not
  `flyLearned`: the exit and the entry are tried apart. A learned entry is asked for before a drawn one (`flyCaveEntry`,
  [flight-lines.md](flight-lines.md)).
- With `flyLearnedEntry` on, `!fly` to a goal with a recorded way in takes the plain flight, which carries the entry, and
  never the corridor trip: the corridor is only its fallback's. The start says `fly: <goal> has a recorded way in: the
  plain flight, its end along the learned entry when that proves clear`.
- Not asked for an entry: a flight taken over in the air (`!goto` while flying), and a flight that starts within 60 blocks
  of the line (the proof would come too late: `fly: the learned entry for <goal> comes too late for this flight`).
- Both ship off: powered flight under a roof that has flown on the replica and the fixture, not on a real server with
  latency (decisions 0078 and 0080, "Open points").

## Recordings as lines

The recordings are the files `!learn` writes to `<config dir>/paths` (`BEDROCKBOT_PATHS_DIR` overrides it). The flight
reads them through `learn/store.ts PathStore`, which checks every sample and reads a file again only when it changed;
`chat/commands-learn.ts loadPaths` (the `!learn list` commands) is a second loader of the same folder. A recording is
trusted for its line and nothing else: its name is carried for the log and decides nothing.

**A recording's flights** (`guide.ts guidesOf`). Samples no speed explains are dropped (over 80 blocks a second from the
sample before, where the samples round it agree). Every run of samples off the ground of 12 blocks or more is a flight,
cut where the recorder lost sight (a gap of a second, the recorder's `GAP_MS` 1000) so that nothing is drawn through what
was not seen. A flight starts at the last sample on the ground when that lies within 2 blocks (`grounded`: a takeoff; the
sample may be seconds old, since a player standing still sends nothing, so its time is taken as a tick before the
jump's) and ends at the first sample on the ground after it (`landed`). The line is resampled a block apart along the
samples, each point with the tick it was passed and each rocket with its tick and place. Every flight is kept, whether
it left the ground or stood again: the exit matcher wants the first kind, the entry matcher the second.

**The heights are feet heights, in the air too.** A recording's `y` is the position the server sends less the standing
eye height, 1.62. A gliding body's eye is 1.2 lower than a standing one's: were the position the eye's, every touchdown
out of a glide would show a step of 1.2 up. Recorded touchdowns show none (the last samples in the air run down to the
first on the ground at the glide's own sink), so a line's points are where the feet were.

## Matching a recording

### A way out from where the bot stands

`match.ts matchExits`: a grounded flight whose first point lies within `MATCH_NEAR` 4 blocks of the body horizontally and
`MATCH_UP` 3 in height, that does not begin under open sky, and that has `OPEN_POINTS` 4 points in a row with nothing over
them up to the cruise height (the route grid's rule: an unknown cell is a roof). The line is kept `OUT_AFTER` 16 blocks
past the first of those. Several takes of one line are several candidates.

The order: the nearest takeoff first; `planTakeoffRoute` then puts a take whose own line passes within `FOLLOW_MARGIN`
of a block (`follow.ts lineRoom`: the gliding box on the line's points from 3 blocks along it to its open sky) after
those that keep it. At most `LEARNED_TRIES` 3 takes are tried and the first that proves clear is flown; a fourth to sixth
is never tried (each refused take costs up to 15 simulations, about 0.1 s each on the live model). On the test cave the
nearest take (0.2 from the start) passes a block beside its start at 0.27 and the next (0.8) keeps 0.88: the next is
tried first, and its simulated flight has 1.4 blocks to the nearest solid under the roof where the nearest's has 0.7.

A learned way is tried before the exits and the ways out of decision 0077: it needs no search, and it is the way somebody
showed. Refused, the takeoff goes on exactly as it would without a recording.

### A way in to a goal under a roof

`match.ts matchEntries`: a flight that stood again within 4 blocks of the goal (3 in height), under a roof, after open
sky; the matcher keeps `IN_BEFORE` 24 blocks of the line in the open before its last open sky. The flight then goes
through `entryLine` ("The entry line" below). `matchEntries` is the only step of the entry that needs a recorded flight:
everything from `entryLine` on takes a `Guide`.

## Following a line

`follow.ts GuideFollower` flies a line's place, not its timetable. Each tick:

- the nearest point of the line ahead of the last place (never behind it);
- an aim on the line as far ahead as the body flies in `FOLLOW_HORIZON` 6 ticks (`FOLLOW_AIM_MIN` 4 to `FOLLOW_AIM_MAX`
  12 blocks);
- 54 looks round the aim (yaw 0, 6, 14, 28 and 45 degrees either way; pitch 0, 8 and 18 either way and 30 down), each
  flown 6 ticks on the glide formula with the swept box kept `FOLLOW_MARGIN` 0.3 clear, on the burn the body reports and
  on the burn ending as early (9 ticks) and as late (21) as it can;
- the look with the least distance to the line over those ticks and no solid met is flown. A body standing beside a block
  keeps half the berth it has, as the search's first edges do.

No search and no memory of a plan: a correction from the server or a burn of another length changes nothing in what it
does next. Before the glide it jumps and looks along the line.

### Rockets on the line

- The first rocket is asked for when the body has been off the ground as long as the recording was when it fired (the
  brain adds its own rule: not before the glide's third tick, and the controller's wait for the server's flag).
- A later recorded rocket at its place on the line, unless one burns there.
- One more whenever the body is under `FOLLOW_SPEED` 1.0 a tick with more than `FOLLOW_SPEED_END` 6 blocks of line ahead
  (a burn of 9 ticks where the recording had a longer one).

### When the line is lost

The line is lost: `FOLLOW_LOST` 5 blocks off it for `FOLLOW_LOST_TICKS` 5 ticks; with no glide `FOLLOW_NO_GLIDE` 30 ticks
after the jump; with no block of progress along it in `FOLLOW_STUCK` 30 ticks; and when the best look still ends in a
solid within the horizon `FOLLOW_CRASH_TICKS` 2 ticks running (`FollowOutput.crash`). That last test is on the bare box,
not the berth: a look that passes within 0.3 of a block is a graze and is flown (a recorded line may do so beside its
start); one that meets it is a crash. Then no rocket goes and the body brakes first, the look turned round at
`FOLLOW_BRAKE_PITCH` -20 until it is under `FOLLOW_BRAKE_DONE` 0.25 a tick. A wall put across the passage after the proof
is stopped 2 blocks short of on the one rocket (the unit test's); as first built the follower held the body against it
on four. A body that loses the line under the roof lands (`roof`); it never goes on as a climb nobody proved.

### A first rocket that fires nothing

A burn that ends within `FOLLOW_DUD_TICKS` 8 ticks (one under the shortest burn) was none: the body's place on the line is
looked for again from the line's start (the only time it looks behind), and the rocket is asked for again on that tick
whatever the speed. Without that, a follower whose rocket fired nothing flies its next rocket from a place it is not at
(the one failed learned exit seen on a real server flew its second rocket 6.5 off the line). The proof flies the case
("The proof of a learned exit").

## Flying out along a learned line

### Why a follower and not the route search

The searched way out of decision 0077 fails in a passage somebody flies on one rocket, for three reasons measured on a
test cave (numbers in decision 0078):

- **Its waypoints are not a line anybody flies.** They are cut every 24 cells from the flood's way, and a flood of unit
  steps knows no slope: they lie at the floor, then jump up a 50 degree step inside the passage, each a box of 3 x 3 x 3.
  A recorded line climbs 12 to 19 degrees all the way.
- **The search buys time with rockets.** Every goal is its own search that returns the first plan to reach it, and the
  heuristic counts the way left at the boosted speed with a weight of 2: a rocket's 20 ticks of cost are earned back in
  about 24 ticks of flight, and a rocket may be fired again from the ninth tick of a burn. The plan zigzags and burns
  most of its ticks.
- **A short burn in a turn needs new plans the worker answers late.** A rocket that ends early as the body leaves a steep
  climb with a turn to make leaves it off its reference; the tracker asks for a new plan several times in a dozen ticks,
  and the bot's planner is a worker whose search of 250 to 600 ms answers 5 to 12 ticks late. A probe that searches in
  its own thread answers within the tick and shows none of it (`--async --snapshot` gives the bot's timing).

The recorded line as waypoints for the search (a 3 x 3 x 3 box every 12 blocks) is no cure: half the takes get no plan
and the rest still zigzag between the boxes. The follower on the line itself asks nothing of a planner, so what the proof
simulates is what flies.

### The takeoff and the hand-over to the climb

`brain.ts guideTakeoff`: the follower flies in the route tracker's place and the rest is the route takeoff's (the glide
asked from the first tick in the air, the rocket's rules, the counters). Out: past the line's first open point with the
sky check's 3 x 3 free over the body up to the cruise height, or at the line's end. The climb is decision 0077's: the
heading kept, then turned 4 degrees a tick towards the goal while the path ahead is clear (`climbYaw`). The recording's
own curve past the mouth is not flown: it leads where the recorder went. A goal on the other side is turned to from the
exit's line as the path clears, which the proof flies; the proof may refuse a goal the recorder never flew towards. A lost
line lands (`roof`, `routeTakeoffEnd` `'off the line'`), as a way out that loses its plan does.

### The proof of a learned exit

`glide.ts routeTakeoff`: the same simulation as for every route takeoff, the whole takeoff from standing (the follower
out, the climb after it), and for a learned line more of it, because each costs a twentieth of a second without a search
(about 0.1 s on the live model):

- every burn from 9 to 21 (`LEARNED_PROOF_BURNS`: the five of every route takeoff, 15, 9, 21, 12 and 18, first, then the
  eight between them). The five are not the range: a take can clear the five and meet a solid at a burn of 14, and a line
  drawn from the flood cleared the five and met a wall at 11;
- the burns mixed (`LEARNED_PROOF_MIXES`; `simulateFlight`'s `burn` may be a function of the rocket's number): a first
  rocket of 21 ticks with 9 for every later one, the flight with the least energy (after a long burn the follower fires no
  second rocket under the roof, and the climb's own are short), and 9 with 21 after it;
- every burn's end seen two ticks late (`endLag`, `GLIDE.boostEndLag`). The input loop boosts until the rocket's
  remove_entity, which comes two inputs after the burn has ended, so the brain asks for its next rocket that much later
  than a simulation that knows the end at once: a climb on rockets back to back has a gap after each;
- a first rocket that fires nothing (`simulateFlight`'s `dud`): the rocket is spent and gives no boost; for
  `DUD_SEEN_TICKS` 5 ticks (the rocket hand's `ROCKET_ADD_WITHIN`) the brain is shown the body the input loop would have
  predicted (the same inputs with the boost) and a burn, then the real body behind it. Flown with the next rocket at 15,
  9 and 21 ticks (`LEARNED_PROOF_DUDS`): 18 simulations a take where the other cases make 15.

A take that clears all but the dud (`routeTakeoff`'s `dud` verdict, `TakeoffProof.dud`) is kept in hand and flown only
when none of the takes tried survives one. Nothing learned is offered without the proof (a caller that asks for no proof
gets no learned way). The cells a proof asks are remembered while it runs (millions of questions for one proof, of a world
that does not change meanwhile). A hit's place is kept in its line (`SimResult.firstHit`). The other route takeoffs'
proofs are untouched: five burns, no lag.

A refusal says where: `hits a solid 1 time (the first at tick T in the climb, U over the start and D blocks from it)`,
`ends in water (at tick T in the ...)`.

The proof is a simulation and "clear" has no margin: a simulated climb that passes a solid by half a block is clear as one
that passes it by 30 is. Neither a berth for the climb nor the jump takeoff's own rule (a climb that had to steer is no
first choice) is built (decision 0078, "Open points").

### The order of the takes

1. The takes in the matcher's order (nearest takeoff first, a line that grazes a block by itself after the others), at
   most three.
2. Each proven at every burn, the two mixes and the dud case; the first that proves clear is flown.
3. A take that failed only the dud: flown when no other take tried survives one.
4. None: the exits and the ways out of decision 0077, then the walk out, as without a recording.

### Log lines of a learned exit

The decision:

```
fly: route takeoff: 6 learned ways out from here (15 recorded flights, 6 leaving the ground within 4), N exits under open
sky; the learned way out along <name> (it left the ground 0.8 from here, 69 blocks to open sky in 52 ticks, 1 rocket, its
line 0.88 from the nearest block): clear at burns of 15, 9, 21, 12, 18, 10, 11, 13, 14, 16, 17, 19, 20 ticks and of 21
then 9, 9 then 21 (through the exit at tick 60, open sky at tick 60, ...) -> out along the learned line <name> to <cell>,
then the climb curving to heading H (15 simulated, T ms)
```

It comes after the vertical takeoff's refusal (`fly: vertical takeoff: the column over the start is open only 6 up`), with
no takeoff-site search and no `walking out towards home` after it. Then, one message a line (the numbers are the test
cave's; the rocket's tick is 8 to 11 off the ground):

```
fly: to home (N blocks): cruise y ..., a route takeoff along the learned line <name> out to <cell> (52 ticks, 1 rockets recorded), then the proven climb curving to heading H
learned line: rocket 1 asked for 1 blocks along it, 11 ticks off the ground (where the recording fired one)
the first rocket at tick 9 or a few later, G gliding ticks in: the server's glide confirmed at tick C
learned line: rocket 2 asked for 54 to 70 blocks along it (the body at 0.8 a tick with line ahead)
route takeoff: out along the learned line <name> after 60 ticks, 2 rockets (open sky over the body, 68 of 80 blocks along it, at most 0.67 off it, steered 3 ticks); the climb keeps this line until the sky is open, then turns to heading H as the path ahead clears
open sky over the body ... 0 ticks after the exit
the climb's heading reached the target's
```

The second rocket's line is missing when the first burn is one of the longest. A clean way out has no `flight: ended
(roof)` and no `nothing clears the solid ahead in the climb`, and is one flight.

A refusal ends a take's part with `...: hits a solid 1 time (the first at tick T in the climb, U over the start and D
blocks from it) at a burn of N ticks: refused`, then the next take, or the hall's exit and the walk out. A lost line
(the flight left what its proof flew: a correction, a rocket that fired nothing):

```
route takeoff: the learned line <name> lost after N ticks (...): no climb without the line here, landing
```

and the flight ends `roof`; the trip walks on from where it came down. A wrong learned exit shows as a refusal or a
`roof` end, never as a crash nobody proved.

## Flying in along a learned line

### The entry line: window, lead-in, touchdown

`entryLine`: a match's recording from its window on, with the lead-in before it.

- **The window.** Looked for backwards from `ENTRY_WINDOW_END` 20 blocks before the last open sky, while the recording
  flew `ENTRY_WINDOW_SPEED` 0.9 a tick or more, `ENTRY_WINDOW` 24 blocks at most; a window under 4 blocks: no line. A body
  is taken onto the line there or not at all.
- **The lead-in.** The direction of the window's first `ENTRY_LEAD_FIT` 8 blocks and their slope (kept between
  `ENTRY_LEAD_SLOPE` 6 and 20 degrees down), drawn backwards a block at a time for up to `ENTRY_LEAD_IN` 40 blocks while
  the gliding box at the point is `ENTRY_LEAD_ROOM` 1 block clear of every solid (28 and 40 blocks on the two takes of the
  test cave). Its points carry the window's own speed. The recorder's own takeoff (a jump and a slow start, 30 to 40
  blocks) is not flown.
- **No rocket** is on the line.
- **The touchdown.** The goal's own cell, or the cell `chooseTouchdown` picks (below). The line ends where it comes
  nearest the touchdown on its last `ENTRY_KEEP_LAST` 14 blocks: a recording's last blocks are its recorder's landing (a
  ledge beside the goal, a rise and a drop), not a line, and are not followed.

### Choosing the touchdown cell

`learn/entry.ts entryTouchdowns`, `chooseTouchdown`. The goal's own cell first; the candidates after it are the standable
cells within `ENTRY_TOUCH_REACH` 2 blocks beside the goal and `ENTRY_TOUCH_LEVELS` 1 level over or under its floor (a
solid under the feet, the feet and the head in air; an unknown or a liquid cell is none), in the order of their distance
from the goal, the goal's own level before the level under it before the level over it. For each in turn the take's line
is cut where it comes nearest that cell; the recording's own three states are flown first (three simulations refuse a
cell), then the whole proof of 39. The first cell that clears is the take's. A take whose own states fly to none of
`ENTRY_TOUCH_SCREENS` 6 cells in a row is given up; a take gets `ENTRY_TOUCH_PROOFS` 3 whole proofs at the most. The
proof decides, nothing else: no cell is preferred for what it is, and the order is by distance, not by a cell's room.

Every flight of a proof must also stand within `ENTRY_GOAL` 2 blocks of the goal, whichever cell the touchdown is
(`stands 2.4 from the goal` refuses a cell as a hit does); the walk after the flight covers the rest. The box is not made smaller to
make a take pass: a smaller box is a smaller hand-over.

### The follower's entry mode

`FollowOptions.entry` (`FollowEntry`):

- no jump and no wait for a glide (a body that stands has landed; one in the air without a glide has lost the line);
- no rocket asked for;
- the aim never beyond the line's end, and at least `FOLLOW_JOIN_AIM` 2.5 times the body's distance from the line ahead,
  so a body that joins from above comes onto the line at a slant and keeps its speed (aimed 4 to 12 blocks ahead it came
  down on the line at 70 degrees);
- the line lost only `ENTRY_JOIN_LOST` 28 blocks off it while the body is before the window's end (5 from there on, as on
  the way out);
- the checked glide of each look ended where the touchdown's brake has begun (within `ENTRY_KEEP_NEAR` 0.75 +
  `ENTRY_KEEP_REACH` 3.6 a block a tick of speed of the touchdown): a line that ends on the ground otherwise always
  "ends in a solid";
- the governor: over `FOLLOW_TAP_OVER` 1.1 times the recorded speed at its place, one tick of looking straight back along
  the velocity (`FOLLOW_TAP_PITCH` -30; the brake's look, a fifth of the speed, the direction kept), never two ticks in a
  row, so the line is still steered along. A follower tracks the place, and a recording's pull-up before its touchdown is
  a matter of speed.

A look that ends in a solid before the line's last 14 blocks is what it was on the way out: two ticks, the brake, `lost`.

### The touchdown

`EntryFlier`, on the line's last 14 blocks, every tick: the station keeping's own law (`brake.ts keepLook` with
`holdPitch`) rolled out on the glide formula until the body is under 0.35 a tick. The touchdown begins when that roll-out
stops within 0.75 of the goal's cell or past it, or when begun a tick later it would meet a solid that it does not meet
begun now, or when the follower's own look ends in a solid. Then the look back while the body is fast (the height held:
what the body came with, between `ENTRY_KEEP_OVER` 0.75 and `ENTRY_KEEP_TOP` 3 over the floor), the creep onto the cell,
the sink at 0.15 a tick. A body that has come down under the cell's floor beside it (too slow for a step) sinks where it
is.

### The proof of an entry

`proveEntry`, `entryCases`. One flight is `flyEntry`: the flier on `stepBody` from a state, committed, until the body
stands, loses the line or `ENTRY_MAX_TICKS` 400 ticks have gone.

- **The 39 states** (`ENTRY_BOX`: side 3, over 5, under 2, slow 0.5, fast 1.25, heading 25, speedMin 0.8, speedMax 2.0).
  At the window's middle, start and end: the recording's own state; 3 right and left; 5 over; 2 under; slow (0.5 of the
  recording's speed); fast (1.25); the heading 25 degrees right and left; and four corners (over, fast and to a side with
  the heading turned in; under, slow and to a side with the heading turned out). The speeds stay within 0.8 to 2.0 a
  tick. A state inside the ground (the box reaches into a hillside) is left out; the recording's own three are not.
- **The order:** the recording's own three states, then the twelve corners that stack the extremes, then the single
  extremes, so a cell that does not hold fails after about 15 simulations where it took up to 37.
- **Clear** means every flight met no solid and no water, never lost the line, stood within `ENTRY_TOUCH` 2 blocks of
  the touchdown and `ENTRY_GOAL` 2 of the goal, and came down slower than `ENTRY_TOUCH_VY` 0.45 a tick.
- **A touch is not a hit.** A collision in the air that takes more than `ENTRY_BUMP` 0.15 a tick off the body's speed is a
  hit; a slower one is a touch and is counted apart (a goal's cell with a wall beside it is brushed by the creep at 0.25 a
  tick in some flights). Flying into a wall costs health from a loss of 0.3 a tick; half of that is the proof's line.
- **`room`** is the least distance any of the flights kept from a solid before its touchdown; **`roofTicks`** the longest
  from the line's last open sky to standing. Of the takes that clear, the one with the most room is flown.
- **Time.** The simulations run in slices of `ENTRY_SLICE` 12 ticks with the event loop in between, in the air. No new
  take is begun after `ENTRY_BUDGET_MS` 10 s (`commands-fly.ts`); one begun before that is finished.

### The proof's world and its live confirmation

`entryWorld`, `entryWorldSame`, `commands-fly.ts entryClass`. Every cell is one of four: air, a solid (an unknown cell is
one), water, what is never entered (`ENTRY_AIR`, `ENTRY_SOLID`, `ENTRY_WATER`, `ENTRY_LAVA`, `ENTRY_UNKNOWN`). These are the
world cache's own classes (`world/cache/classes.ts cellClassOf`), and a live block is classed the same way, so the live
block and the cache's stand-in for it are the same cell:

- `solid`: a cell with any collision box in the bot's shape tables, a carpet a sixteenth high and a slab as much as a cube
  (so are a bed, a chest, a lantern, a flower pot, a candle);
- `air`: a cell with none (a torch, a sign, a button, a lever, plants, a pressure plate, a rail; also a ladder and a snow
  layer, which the game does give a box);
- `avoid`: the dangerous ones.

To tell a carpet from a cube the cache would have to keep a cell's height or its box. The proof does not guess: a `solid`
cell is a full block, and nothing in the entry depends on a block coming out of a cave.

The decision is made in the air, after the takeoff: the goal's chunks are not loaded when the flight starts far away. A
proof made while the goal is still far reads the live model and the cache where the live model has nothing; the answer to
every cell it asked is kept (about 11 000 cells for one cave). While the flight comes in, the live model is asked the same
cells every 5 ticks: `unknown` while any is not loaded, `changed` at the first that differs, `same` when all agree. Only
`same` lets the flier commit: the same answers are the same flights.

### The hand-over in two steps

`brain.ts cruise`, `entry`; `entryJoin`, `entryCatch`. A target with an entry (`LandingTarget.entry`) is a point in the air
(the window's end; its `top` is the height the cruise should have `ENTRY_AIM_OUT` 44 blocks before it, no lower than the
flight's clearance over the ground under the lead-in) with a bearing: the cruise's corridor machinery (decisions 0064 and
0065) brings the body in along the line. The flight is retargeted to the entry (`tasks/process/fly.ts watchEntry`) while
it is still 60 blocks from the line; the landing it had is the fallback.

1. **The join, in the open** (`entryJoin`, `ENTRY_JOIN`). Every cruise tick the body is held against the lead-in: within 8
   beside it, heading within 45 degrees of it, at 0.45 a tick or more, not under it by more than 3, and over it by at most
   4 blocks and 0.35 for each block of line left to the window's end. Then the flier has it.
2. **The commit, in the window** (`entryCatch`). From the window's start the flier tests every tick: the body inside the
   proof's box and the proof confirmed on the live world (`entryWorldSame`). From then on the line under the roof is the
   proven one. At the window's end uncommitted: `missed`, with why.

Nothing dives at the mouth from where it happens to be. The approach before the commit is not proven: it is guarded by the
commit's test, the path-ahead check of every cruise pitch and the go-around.

### The way down to the lead-in and the helix

The level glide and the steeper glide of a route landing's hand-over as they are; beyond them a dive along the line at the
slope still needed and 6 degrees more, 40 at most (`routeSink`), instead of S-turns, because the flier takes a fast body
and slows it. A body that reaches the lead-in's start (within `ENTRY_HELIX_NEAR` 44 blocks of it) higher than the join
allows flies the helix (`entryHelix`): a circle of `ENTRY_HELIX_RADIUS` 14 blocks beside the start, on the side whose
ground is lower, that touches the line at the start heading along it. The cruise's own test takes the body at the first
pass that is low enough. The helix and the dive are flown only for a target that carries an entry.

A glide cannot fly level: in a circle this tight it sinks 0.19 of a block for every block flown at pitch 0 and 0.36 at
pitch 30 (`ENTRY_HELIX_SINK` flat and steep, measured in the circle at about 1 block a tick), so a lap costs 20 to 36
blocks of height and nothing less. A helix that dives to a height and then "levels" ends its last lap wherever the arrival
height puts it, so the descent is steered to the pass:

- **The plan.** The body is to cross the start `ENTRY_HELIX_UNTIL` 8 over it. When the helix begins, the laps are counted
  once: the fewest with which the steepest descent (`ENTRY_HELIX_SINK.hi` 0.33 a block; `lo` 0.22) still comes to the
  start no higher than the hand-over takes there. A body still more than `ENTRY_HELIX_FAR` 6 blocks outside the circle
  flies to it along its tangent, and that straight piece counts.
- **The pitch**, every tick: the height still over the pass divided by the blocks still to fly to it (the rest of this lap
  and the whole laps left), turned into the pitch that sinks so much (between pitch 0 and pitch 30 in proportion, 35 at
  most; level over 1.5 a tick, 20 down under the stall speed).
- **A pass** is the body coming by the start along the line's heading; it ends `ENTRY_HELIX_PAST` 8 blocks beyond the
  start, and each one takes a lap off the count. The last pass is flown along the line itself, not the circle, and ends
  later the higher the body is: the hand-over's test finds the body's place on the line in three dimensions, so a body
  high over a line that comes down is "on" it only some blocks farther on (`ENTRY_HELIX_SLOPE` 0.4 for each block of
  height).
- **The last pass with no hand-over** (the body still too high: a descent that began level takes a second to sink at
  all): one more lap when the height still pays for one, else a miss at once. A lap costs 20; the flier takes 22 over the
  start; between the two there is a band a few blocks wide from which neither works, and that is a go-around.
- **A go-around for a learned entry** climbs to a lap's worth over the pass height (`ENTRY_HELIX_AGAIN` 34 over it) and
  turns back in only with that height, so the body comes back with a lap to spend. The brain's own go-around height (the
  hand-over's and 6) brings the body back into the band, and the second pass is missed like the first.
- **No circle** on a side where a column under it is unknown, where the ground under the last lap (the ring 12 to 18
  blocks from the centre, the flattest glide's height over each column) is within `ENTRY_HELIX_CLEAR` 3 of the body, or
  from where the flattest glide would reach the start more than `ENTRY_HELIX_LOW` 4 under the pass height. A circle that
  sinks 6 under its plan, or is flown for `ENTRY_HELIX_TICKS` 500 ticks, is a miss: the go-around climbs out along the
  line on a rocket. It never goes on as a low glide.

With the laps on a plan the body comes onto the line 8.6 to 8.7 over it whenever it had a lap to spend.

### Misses, refusals, a lost line and the fallback

- **A miss** (`entryMissed`): the brain's go-around, out along the line and back onto the lead-in. The proof not confirmed
  by the window's end is a miss.
- **The fallback** (`entryFallback`), after `ENTRY_TRIES` 2 misses or with no rocket: the landing the flight had before
  the entry (`watchLanding` takes it back), after a climb of `ENTRY_ESCAPE_UP` 24 blocks away from the line when the body
  is beside it. The rocket goes on the first of four looks whose boosted path is clear (turning back along the line, or
  straight on, at 30 and 45 degrees up). None clear (low at the window's end, the hill behind and the roof ahead): the
  flight lands at once (`roof`) on the nearest ground at least `ENTRY_ESCAPE_BEFORE` 4 blocks before the line's last open
  sky, instead of gliding on towards the roof. Without that cap the emergency landing takes safe ground up to 60 blocks
  ahead, which in a straight passage is the hall's floor, flown to on nobody's proof.
- **The live world different** from the proof: the fallback at once.
- **A refusal** (no take clears): the landing as without a recording; the proofs ran in the air.
- **A line lost after the commit**: the brake and the nearest ground (`roof`), as a learned exit. The corridor or the walk
  goes on from where it stands.

### A body that slides off after standing

A body that stood on a single block beside the goal can slide off it a second later and be in the air again. The brain
would take it for a body far from its landing (an entry's target is the window's end, some 90 blocks away) and end the
flight `lost`, and a trip does not walk after `lost`. Now a body in the air again after an entry stood comes down where it
is (`brain.ts bounce`, within `ENTRY_SLIP_WITHIN` 6 blocks), the flight ends as a landing, and the walk for what is left
follows an entry that stood whatever the flight was called (`entryStood`).

### When the cave changes between flights

The proof is made at the start of the flight on the live model and, where that has nothing, the world cache. If the bot
has seen the change, the proof sees it: the goal's cell is refused and another cell is tried, or the entry is refused and
the flight is the one without a recording. If the bot has not seen it (a block set while it was away), the proof passes
on the old cells, and the live confirmation finds the changed cell before the commit: the entry is given up for the
fallback (`the proof does not stand on the live world (the cell ... is not what the proof flew)`), and the next flight
proves on the cache as it now is. There is no second proof in the air: at that point the body is about 5 s from the
window and a proof takes 4 s and more. The bot's own blocks count: a pillar the navigator left beside a goal is part of
the cave the next proof flies.

Offline, a recording is only ever proven in a cave at least as new as itself: `learn/fresh.ts fixtureFreshness` compares a
fixture's export time with the newest recording, and the probe and the cave e2e print `WARNING: STALE FIXTURE ...` when a
recording is newer than the fixture.

### Log lines of a learned entry

The decision, a few seconds after the takeoff (the numbers are the test cave's):

```
fly: learned entry: 5 recorded ways in to <goal> (15 recorded flights, 5 standing again within 4 of it); <take> (it stood
again 0.4 from the goal): to the goal's cell: stands 5.7 from the touchdown and 4.0 under it from mid on the line (the
recording's own state) ...; its own state does not fly to N more cells beside the goal either: refused; ...; <take> (it
stood again 2.2 from the goal): to the goal's cell: hits a solid 1 time (the first at tick 70, 134 blocks along the line,
x y z from the goal) from <case>; to the cell dx dy dz from it (1.0 beside): clear from 39 entry states (up to 3 beside
the line, 5 over and 2 under it, 0.5 to 1.25 of its speed, 25 degrees off its heading, early and late): standing at most
1.2 from the touchdown and 1.2 from the goal, 145 ticks at most from the last open sky, never nearer than 0.39 to a block
-> in along <take> (the most room: 0.39): onto its line N blocks from the goal and M over it at about 1.7 a tick, 45
blocks of open air to its roof, 70 under it to the touchdown on the cell dx dy dz from the goal's (1.0 beside it; every
flight of the proof stood within 1.2 of the goal) (S simulated, T ms; K cells from the world cache: to be confirmed on the
live world before the line is committed to)
```

`x y z` and `dx dy dz` are blocks east, up and south of the goal's feet. Before it, at the start, the trip says `fly:
<goal> has a recorded way in: ...` in place of the corridor's `corridor:` lines; the walk to a takeoff site and the
takeoff are as without an entry (`fly: landing for <goal>: the goal's ground is not loaded yet`, `flight: to ... (hold)`).
Other ends of the decision, one message a line:

```
... -> no learned entry: the landing as without a recording (S simulated, T ms)
fly: learned entry: no recorded way in to <goal> (..., none of them under a roof after open sky)
fly: the learned entry for <goal> comes too late for this flight (...)
```

In the flight, in order (the confirmation's line every 5 s until the goal's cells are loaded, some 150 blocks from the
goal; the helix's lines only when the body comes in high):

```
flight: retargeted to <a point in the air> (half 2)
fly: the learned entry's proof for <goal> waits for the live world: N of M cells not loaded yet
flight: learned entry: the proof of <take> stands on the live world (M cells the same)
flight: learned entry: N over the lead-in of <take> where the flier takes at most 22: down in a circle of 14 beside its start, 1 lap and the rest of one ...
learned entry: the start of <name> passed N over it with no hand-over (...): one more lap of the circle
learned entry: onto the line of <name> N blocks before its hand-over window (the lead-in) ...
flight: learned entry: onto the line of <take> N blocks before its hand-over window (the lead-in), M before its roof (S beside the line, U over it, V a tick, the heading H degrees off its own)
flight: learned entry: on the line <take> N blocks before its roof (S beside it, U over it, V a tick where the recording had R, the heading H degrees off its own): inside what the proof flew, the follower has it to the touchdown
flight: learned entry: the touchdown begins (...)
flight: learned entry: standing 0.8 to 1.2 from the goal (1.0 over it) along <take>: N ticks after the commit, M from the line's last open sky (K of them the touchdown), at most D off the line, slowed J ticks
flight: landed at <goal>, ...; ... learned entry <take> (landed, 1 joined, 0 missed, N ticks from the commit)
```

then a walk of a block or two (`walked to <goal>`) and, under `!test`, `test cavestart N/3: arrived in T s; damage 0, ...
0 bail-outs`: one flight a run, no `corridor:` line, no `route: ... bailing out`.

When it goes wrong:

```
flight: go-around 1: the learned entry <take> missed (<why>: N beside the line, N over it, too slow, the proof is not confirmed on the live world yet, past the hand-over window ..., the circle beside its lead-in cannot come to the start high enough ...) at ...; out along its line and onto the lead-in again
flight: learned entry: <take> given up (...; 2 windows missed): the landing as without a recording
flight: retargeted to ... (the learned entry given up)
fly: the learned entry for <goal> was given up: the landing as without it (looking for one)
flight: learned entry: <take> given up (the proof does not stand on the live world (the cell x y z is not what the proof flew))
learned entry: no way up and out from where it was given up (a rocket's path meets a block on each of 4 looks): landing on the nearest ground, within N blocks
flight: learned entry: the line <take> lost N of M blocks along it (...): no glide without the line under a roof, landing
flight: ended (roof) at ...
learned entry: in the air again after standing (it slid off what it stood on): down on the ground within 6 blocks
```

A miss is followed by a climb and the helix's lines, then the hand-over again (10 to 20 s more); a give-up by the landing
and the corridor as without an entry (20 to 40 s more); a lost line by the corridor or the walk from where the body
stands.

## What a drawn line needs to be flown as an entry

Everything from `entryLine` on takes a `Guide` and asks nothing else of a recording: points a block apart, the tick each
was passed, `landed`, and the blocks along it to its last open sky. A line drawn from the flood (the goal's hall flooded
back to open sky, as `route/takeoff.ts waysOut` floods out) needs ([flight-lines.md](flight-lines.md) has how it is
drawn):

- **A shape a glide can fly.** The flood's way is cells with no slope and no radius (3 to 6 blocks beside a recorded line,
  1 to 5 over or under it, a 50 degree step inside the passage). The entry needs a descent all the way (a glide cannot
  climb unless its speed pays for it: recorded takes that climb 4 blocks at the end are refused), turns no tighter than
  the glide turns at that speed (90 degrees in 12 to 20 ticks, a radius of 6 to 15 blocks), a berth of a block where the
  passage has it, and a recorded take's profile at the end: in over the goal's floor by 1 to 3 blocks, heading at the
  goal's cell.
- **A speed for every point.** The governor, the window and the proof's speeds read the recording's ticks (`guideSpeed`).
  A drawn line has none: the glide formula rolled along it gives them (the speed a glide holds on that slope), and that
  roll-out is also the test of the first point.
- **Open air before the roof.** A window of 24 blocks that ends 20 before the roof and free air behind it for the lead-in
  (`entryLine` draws the lead-in itself) and for the helix beside its start. A mouth in a cliff face with no run-up has no
  window: no entry.
- **A touchdown cell.** Standable, the line coming in over its floor, no wall within the brake's reach behind it on the
  line's heading (3.6 blocks a block a tick of speed), or the proof refuses.
- **Its own box.** `ENTRY_BOX` is what two takes of one cave hold. A drawn line through a tighter passage may clear a
  smaller box only: the proof can be run on a shrinking box and the hand-over given the box that cleared (`EntryFlier`
  and `proveEntry` take the box already).
- **The proof, unchanged.** It is what makes a drawn line as safe as a recorded one, and it is the same code. The exit
  likewise: a crude drawn line (the flood's way pulled straight with a block of berth, the corners rounded) flew 12 of 13
  burns clean on 1 to 2 rockets, 70 blocks out after 2.9 to 3.0 s, with one hit at a burn of 11; with the dud case 18
  simulations.

## Files

| File | What |
|---|---|
| `bot/src/skills/fly/learn/guide.ts` | a recording as its flights: `guidesOf`, `Guide` (points a block apart, their recorded ticks, the rockets, `grounded`, `landed`), `guideNearest`, `guidePoint`, `guideLength`, `guideHead`, `guideTail` |
| `bot/src/skills/fly/learn/match.ts` | `matchExits` (a way out from where the body stands), `matchEntries` (a way in to a goal under a roof), `MATCH_NEAR`, `MATCH_UP`, `OPEN_POINTS`, `OUT_AFTER`, `IN_BEFORE` |
| `bot/src/skills/fly/learn/store.ts` | `PathStore` (the folder's recordings, a file read again only when it changed), `parsePath` |
| `bot/src/skills/fly/learn/follow.ts` | `GuideFollower`: the body's place on the line, the aim, the look chosen by its glide over the horizon, the rockets; the `FOLLOW_*` numbers; `lineRoom`; `FollowOptions.entry` (`FollowEntry`: no jump, no rocket, the checked glide ended where the touchdown's brake begins, the governor `FOLLOW_TAP_*`, `FOLLOW_JOIN_AIM`, the wider lost distance while joining); `FollowOutput.crash`; a rocket that fired nothing: `FOLLOW_DUD_TICKS`, the place found again, the rocket asked for again; `FOLLOW_SWITCH` (the probe's) |
| `bot/src/skills/fly/learn/entry.ts` | the entry: `entryLine` (window, lead-in, touchdown), `entryTouchdowns` / `chooseTouchdown`, `EntryFlier` (the follower, the commit, the touchdown), `entryJoin` / `entryCatch` (the two steps of the hand-over), `flyEntry` / `entrySteps` / `proveEntry` / `entryCases` (the proof), `entryWorld` / `entryWorldSame` (the proof's cells, and the proof against the live world), `entryAim` (where the cruise aims), `guideSpeed` (a line's recorded speed at a place), `EntryHandoff`, the `ENTRY_*` numbers of the line and the proof |
| `bot/src/skills/fly/learn/fresh.ts` | `fixtureFreshness`: a fixture's export time against the recordings' (the stale-fixture warning of the probe and the cave e2e) |
| `bot/src/skills/fly/route/takeoff.ts` | `TakeoffRouteOptions.learned`, `learnedRoute`, `LEARNED_TRIES`, `TakeoffRoute.guide`, `TakeoffProof.dud`; the learned ways tried before the exits, a take that fails only the dud kept for last |
| `bot/src/skills/fly/glide.ts` | `routeTakeoffOptions` carries the guide; `routeTakeoff` proves a learned line at `LEARNED_PROOF_BURNS`, `LEARNED_PROOF_MIXES` and `LEARNED_PROOF_DUDS`, each burn's end seen late, the cells it asks remembered, a hit's place in its line, the `dud` verdict; `simulateFlight`: `burn` by the rocket's number, `endLag`, `dud`, `DUD_SEEN_TICKS`, `SimResult.firstHit` |
| `bot/src/skills/fly/brain.ts` | `guideTakeoff` (the follower in the tracker's place, the hand-over under open sky, a lost line lands); `BrainOptions.routeTakeoff.guide`; `routeTakeoffEnd` `'off the line'`; the phase `entry`: the hand-over to the flier in the cruise, `entryHelix`, the dive in `routeSink`, the escape, `entry`, `entryMissed`, `entryFallback`, `entryStood`, `confirmEntry`, `bounce`; `descend` with the entry's pitch; `FlightStats.entry`; `BrainOptions.entryTries` / `entrySneak`; `ENTRY_TRIES` and the `ENTRY_HELIX_*`, `ENTRY_ESCAPE_*` numbers of the approach |
| `bot/src/skills/fly/controller.ts` | `confirmEntry` passed on, `FlightReport.entry`, the line for an entry given up |
| `bot/src/skills/fly/plan.ts` | `LandingTarget.entry` (a type) |
| `bot/src/tasks/process/fly.ts` | `FlyDeps.entry`, `EntryOffer`, `watchEntry` (the decision in the air, the retarget, the confirmation), `watchLanding` taking the fallback back; the flight's start line names the learned line |
| `bot/src/chat/commands-fly.ts` | `routeTakeoffFor` reads the paths, matches them and writes the exit decision's line; `entryFor` / `learnedEntryFor` (the match, the lines, the proofs, the entry decision's line), `entryClass` (cells in the world cache's classes), `entryOn`, `ENTRY_BUDGET_MS`; `!fly` to a goal with a recorded way in flies the plain way; the walk for the last step after an entry |
| `bot/src/chat/commands-learn.ts`, `bot/src/skills/fly/learn/recorder.ts` | `!learn` and the recorder that writes the files |
| `bot/src/config/settings.ts`, `bot/src/chat/help.ts` | `flyLearned`, `flyLearnedEntry` (both default off) |

## Tests and tools

| File | What |
|---|---|
| `bot/test/unit/skills/fly-learned-exit.test.ts` | the guard tests of the way out: synthetic recordings through synthetic caves; the decision's lines with and without a recording; a wall across the passage after the proof; a take that fails only the dud kept for last; the follower's dud recovery (shown by these tests only) |
| `bot/test/unit/skills/fly-learned-entry.test.ts` | the guard tests of the way in: synthetic recordings into a synthetic cave; the give-up low at the window's end (one test) |
| `bot/test/e2e/fly-cave.test.ts` | `tripOut` with `FLY_CAVE_LEARNED=<folder>` (the recordings moved with the replica: x and z by a multiple of 16, the heights kept, into a temporary folder the bot reads as its paths folder, `flyLearned` on); trip C with `FLY_CAVE_LEARNED=<folder> FLY_CAVE_ENTRY=1` (`flyLearnedEntry` on); `FLY_CAVE_ONLY=round` (in along a learned entry, then `!goto` home out along a learned exit); `FLY_CAVE_PLAIN=1` (the plain flight with the setting off); `FLY_CAVE_STYLE=1`, `FLY_CAVE_REUSE=1`; prints the stale-fixture warning |
| `bot/scripts/cave-exit-probe.ts` | the way out offline: `--paths`, `--takes`, `--learned follow\|waypoints`, `--async`, `--snapshot`, `--at`, `--trace`, `--replica` (the replica's model: the shell, the terraces, the flat world), `--end-lag`, burns as `a/b` (a first rocket of a ticks, b for the later ones), `--dud` (every flight's first rocket fires nothing), `--old-dud` (the follower without its dud recovery), `--cruise`; the simulations get the terrain columns (`--no-terrain`: without) |
| `bot/scripts/cave-learned-entry-probe.ts` | the way in offline: `--paths`, `--mode lines` (the takes), `catch` (sweeps and the proof by take, `--cases`), `trace` (one entry tick by tick), `approach` (the whole flight from standing in the open: `--starts`, `--burns`, `--cruise-over`, `--replica`); `CAVE_FIXTURE_DIR=<export>` picks the fixture |

The unit test of the way out runs on the test host as `node scripts/mac-run.mjs -- pnpm --filter bot exec vitest run
--project unit test/unit/skills/fly-learned-exit.test.ts --silent=false`.

The replica's box is built again by itself with `FLY_CAVE_REUSE=surroundings` (the surroundings as they stand, every cell
of the box set again: 30 s). A whole build over a replica that stands does not work: its fills are sent from stops on the
flat ground, which a standing replica has under its terraces, so the bot is put inside stone and the fills' chunks never
load; the build says so at the first such stop. A whole rebuild needs a world without a replica.
`FLY_CAVE_PART_CHARS=1500` cuts the build's command parts shorter than the default 1800 characters, at which one part
failed (`spawn EPERM` on the PC, five attempts of five); at 1500 all 359 parts went.
