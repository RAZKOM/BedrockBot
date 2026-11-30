# 0080: A recorded flight as the way into a cave (flight v2, Track F9c; learned paths as guides, part 2)

Date: 2026-11-10. Status: accepted. Builds on [0078](0078-learned-exits.md) (a recording as a line, the follower, the
matcher), [0076](0076-land-by-time.md) (the landing is chosen by time), [0074](0074-cave-entry.md) (the corridor's way in
from a landing outside), [0069](0069-cave-flight.md) (no flight underground without `flyCave`). Details and numbers:
[../flight.md](../flight.md) "Learned entries (Track F9c)".

## Context

After 0078 the bot leaves the owner's cave along a recorded line (59 s a run on the Realm, 90.6 s before). The way in is
as it was: the flight lands on a cell beside the cave's mouth, the corridor proves windows underground for about 14 s, one
window flies and bails out, and the rest is walked: 81.8 s a run, 25.6 s of it after the landing. The owner flies the same
stretch without landing at all: seven recorded takes that come down from a hill, pass the mouth at 1.3 to 1.8 blocks a
tick, glide 65 to 76 blocks under the roof with no rocket and stand beside the goal after 4.3 to 5.3 s. Their words: "fly
through caves and land underground", and of the recordings, "It doesn't have to follow me to a tee but it should be able
to recognize the flight path (like through the cave entrance)."

0078's matcher already finds five of those takes at the goal (`matchEntries`). What flying one needs that the way out did
not, measured on the cave's fixture before anything was built:

- **The follower catches a wide set of states, once it is given three things.** Started on a recorded line in the open and
  left alone, 0078's follower flew it to the roof and under it, and then arrived at the line's end half again as fast as
  the recording (1.6 to 1.8 a tick where the owner had 1.0 to 1.1: a follower tracks the place, and the owner's pull-up
  before the touchdown is a matter of speed), met the wall behind the goal, or, slower, sank into the dip the slower
  takes cross before the goal and stood 3 to 4 blocks under it. With a speed governor, a touchdown and the goal's own cell
  as the touchdown (below), two of the five takes are flown to standing from 3 blocks beside the line, 5 over and 2
  under it, at 0.8 to 2.0 a tick, 25 degrees off its heading, anywhere in 24 blocks of open air; one of them from up to 8
  beside it, 8 over it and 60 degrees off.
- **The other three takes are not flyable by this body, and the proof says so.** They cross a dip 4 blocks under the goal
  and stall-climb out of it onto the goal's floor at 0.2 a tick. The follower keeps the recording's speed there and has
  no stall climb: it stands in the dip, 2 to 6 blocks from the goal.
- **A recording's last blocks are its recorder's landing, not a line.** One take rises onto a ledge 5 over the goal,
  stalls against it and drops; two stand on a ledge 2 over the floor, 2.1 and 2.2 from the goal. All five pass within 2
  blocks of the goal's own cell.
- **The line lies along the ground it comes down.** The owner takes off from a hilltop and glides down its flank: the
  recorded line's open part is 1 to 4 blocks over the ground on one side, and its first 30 to 40 blocks are a jump and a
  slow start, not a glide. A cruise crosses that hilltop with its terrain clearance, 10 to 15 over the line.

## Decisions

1. **An entry is matched by where it stood again, never by its name** (`learn/match.ts matchEntries`, 0078's): a flight
   that stood again within 4 blocks of the goal (3 in height) under a roof and came from under open sky. Several takes
   are several candidates.
2. **The line has a hand-over window and a lead-in** (`learn/entry.ts entryLine`). The window is 24 blocks of the line's
   open air that end 20 before its last open sky and that the recording itself flew at 0.9 a tick or more: a body is taken
   onto the line there or not at all. Before it the recording is replaced by a lead-in: the window's first 8 blocks drawn
   backwards as a straight descent (6 to 20 degrees), up to 40 blocks, as far as the air is free. The recorder's own
   takeoff is not flown.
3. **The touchdown is the goal's own cell**, and the line ends where it comes nearest that cell on its last 14 blocks.
   What a recording does after that point is not followed.
4. **The flier is 0078's follower with an entry mode, then the brake landing's station keeping** (`learn/follow.ts`,
   `learn/entry.ts EntryFlier`). No jump and no rocket. A speed governor: a body faster than 1.1 times the recording at
   its place looks straight back along its velocity for one tick (the brake's look: a fifth of the speed, the direction
   kept), never two ticks running, so the line is still steered along. The follower's aim lies at least 2.5 times the
   body's distance from the line ahead, so a body that joins from above comes onto the line at a slant and keeps its
   speed. On the line's last blocks the touchdown begins as late as its brake still stops the body over the goal's cell
   (the station keeping's own law rolled out on the glide formula each tick), or a tick before that brake would meet a
   solid; then `keepLook` (brake.ts): the look back while fast, the creep onto the cell, the sink at 0.15 a tick.
5. **The proof is the gate, it ends standing, and it flies the hand-over's whole box** (`proveEntry`). 39 flights on the
   body's physics from the hand-over to standing: the recording's own state at the window's middle, start and end, and at
   each of those every single extreme (3 beside the line either way, 5 over, 2 under, 0.5 and 1.25 of the recording's
   speed within 0.8 to 2.0 a tick, the heading 25 degrees off either way) and the four corners that stack them. Every
   one must meet no solid and no water, never lose the line, stand within 2 blocks of the touchdown and come down slower
   than 0.45 a tick. A take whose own three states do not fly is refused for three simulations. Of the takes that clear
   (three whole proofs at most, 8 s at most), the one whose flights kept the most room from a block is flown.
6. **A contact that costs less than 0.15 a tick of speed is a touch, not a hit.** The goal's cell has a wall beside it;
   the station keeping's creep at 0.25 a tick brushes it in some flights. Flying into a wall costs health from a loss
   of 0.3 a tick; half of that is the proof's line, and touches are counted apart.
7. **The hand-over is in two steps, and only the second is under the proof.** The brain gives the body to the flier on
   the lead-in, in the open (`entryJoin`: within 8 beside the line, heading within 45 degrees of it, and over it by 4
   blocks plus 0.35 for every block of line left to the window's end). In the window the flier commits when the body is
   inside the proof's box (`entryCatch`) and the proof stands; from then on the line under the roof is the proven one. A
   body that leaves the window uncommitted has missed: a go-around out along the line and back onto the lead-in, at most
   twice, then the fallback. Nothing dives at the mouth from where it happens to be.
8. **The cruise comes to the lead-in as it comes to a route landing's corridor** (0064's and 0065's machinery: the
   corridor's entry, the line in, the sink to the hand-over's height), with three additions for an entry: the height it
   aims for is no lower than its terrain clearance over the ground under the lead-in; the height still to lose on the way
   in goes in a dive along the line (up to 40 degrees) instead of S-turns, because the flier takes a fast body and slows
   it; and a body that reaches the lead-in more than the join allows over it comes down a helix of 14 blocks beside the
   lead-in's start that touches the line there, every lap a pass along the line, the first one low enough the hand-over.
   The helix's sink is steered so that the body crosses the start 8 blocks over it (the laps counted once when it
   begins, the pitch each tick from the height left and the blocks left): a glide cannot fly level, a lap costs 20
   blocks at the least, and a helix that dived to a height and then "levelled" ended its last lap wherever the arrival
   height put it (one replica run in nine: under the line and onto the hill beside it). The last pass is flown along
   the line; passed with no hand-over, one more lap when the height pays for one, else a miss at once. A go-around for
   an entry climbs a lap's worth over the pass height before it turns back in: the band between what the flier takes
   (22 over the start) and what a lap costs (20) is where passes are missed, and a go-around that comes back into it
   misses again.
9. **The decision is made in the air, and a proof on the world cache is confirmed on the live world.** The goal's chunks
   are not loaded when the flight starts far away. Matching and proving run after the takeoff (they yield to the
   input loop every 12 simulated ticks), on the live model with the world cache where the live model has nothing; every
   cell the proof asked is remembered. The flight is retargeted to the entry while it is still 60 blocks from the line.
   Before the flier may commit, the live model must answer every one of those cells as the proof was answered
   (`entryWorldSame`, the cells in the world cache's own four classes so that a live block and its stand-in are the same
   cell): the same answers are the same flights. One cell different: the entry is given up.
10. **Losing the line, a refusal and a miss all end as flights do today.** A line lost after the commit lands on the
    nearest ground (`roof`), as a learned exit does. An entry refused, missed twice or not confirmed falls back to the
    landing the flight had before it; given up beside the line, the body first climbs away (a rocket on the first look
    whose boosted path is clear: turning back along the line, or straight on and up; 24 up), and where no look is
    clear (low between the hill behind and the roof ahead) it lands at once on the nearest ground before the line's
    roof instead of gliding on towards it.
11. **One setting, `flyLearnedEntry`, default off, needs `flyCave` and the route planner on.** Not `flyLearned`: that one
    is on for the exit and the two are tried apart. With it on, `!fly` to a goal with a recorded way in takes the plain
    flight (which carries the entry) rather than a corridor trip.
12. **The learned exit's proof flies a first rocket that fires nothing** (`glide.ts simulateFlight dud`,
    `LEARNED_PROOF_DUDS`): the body unboosted, the brain shown for 5 ticks the body the input loop predicted, then the
    real one behind it. The follower notices a burn shorter than any rocket's, finds its place on the line again from the
    line's start (it never looked behind before: the Realm's one failed exit flew its second rocket 6.5 off the line
    from a place it was not at) and asks for the rocket again on that tick. A take that clears everything but the dud is
    kept in hand and flown only when no other take tried survives one.

## Consequences

- The way in is one flight: no landing outside, no window proofs, no walk. From the line's last open sky to standing in
  3.0 to 4.2 s offline and 3.0 to 3.5 s on the replica (the owner: 4.3 to 5.3 s), 6.9 s from the slowest corner of the
  proof's box.
- Two of the owner's five matched takes are flyable. A cave whose only recordings stall-climb onto their touchdown has no
  learned entry until the flier learns that climb.
- The approach in the open is not proven, only the entry from the commit on. It is guarded by the commit's test, the
  path-ahead check of every cruise pitch, and the go-around.
- The helix and the dive are new ways for the cruise to lose height; they are flown only for a target that carries an
  entry.
- `flight.md` has what a drawn line (no recording) would need from this code.

## Addendum (round 2, 2026-11-10): the cave is not the cave of the recording

On the Realm the entry was refused in all three runs of its first series, and rightly: the fixture round 1 measured on
was exported three days before the takes were recorded, and by the day of the series a cell at feet level beside the
goal, on the side the line comes in from, was no longer air. Both flyable takes creep along the floor into that cell
on their last two blocks. Details and numbers: [../flight.md](../flight.md) "The cave changes (Track F9c, round 2)".

13. **The touchdown is chosen, not given** (amends decision 3). The goal's own cell first; where the take does not fly to
    it, the standable cells within 2 blocks beside the goal and one level over or under its floor, nearest first, the
    goal's own level before the others at the same distance. Each cell: the recording's own three states, then the whole
    proof; the first that clears is the take's. The proof decides, nothing else: no cell is preferred for what it is.
14. **Standing within 2 blocks of the goal is part of the proof**, for every one of its flights, whichever cell the
    touchdown is. The walk covers the rest.
15. **The box is not made smaller to make a take pass.** What is proven is what may commit, and a smaller box would be a
    smaller hand-over; it is built when a cave needs it, with the hand-over's own states as its measure. Today's cave
    does not: both takes clear the whole box to another cell.
16. **No block is assumed away.** A cell the cache calls solid is a full block to the proof, whatever it may be (the
    cache's class cannot tell a carpet from a cube), and nothing in the entry depends on a block coming out of a cave.
17. **A refusal says where** (the first hit's offsets from the goal), and the decision's line names every cell tried.
18. **A fixture is checked against the recordings before anything is read from it** (`learn/fresh.ts`): the probe and the
    cave e2e say when a recording is newer than the fixture. A recording is only ever proven in a cave at least as new
    as itself; on the bot that is the live world and its cache, offline it has to be said.

Consequences: the decision costs 8 to 9 s in the air on the owner's cave (3 s before), since a take may be proven to up
to three cells; the bot may stand a block or two beside the goal, a level over or under it, and walk the rest; a cave that
changes again is met by the same choice, and by a refusal when no cell within 2 blocks holds.

## Measured

How it works: [../dev/flight-cave-learning.md](../dev/flight-cave-learning.md) "Flying in along a learned line". The
test cave is the owner's; the fixture is it exported from the world cache (round 1: exported three days before the takes
were recorded); the replica is the fixture built on bds-fly2. Runs on the PC unless named.

**The takes** (`scripts/cave-learned-entry-probe.ts`). Seven recordings of the way in; five stand again within 4 blocks of
the goal under its roof after open sky (of the other two one ends in the air where the recorder lost sight, one stands 6
blocks off). Each is 114 to 153 blocks from its takeoff on a hilltop to its touchdown, 65 to 76 of them under the roof in
72 to 87 ticks (86 to 105 ticks after the 24 kept in the open), with no rocket on them. Three were flown with a rocket at
the takeoff and pass the open part at 1.4 to 1.9 a tick; two glide off the hill and reach 1.0 to 1.4; 1.3 to 1.8 a tick
at the last open sky, 0.7 to 1.1 ten blocks before the touchdown and 0.2 at it. All five turn about 70 degrees and dive
30 to 45 degrees through the mouth. Two come in over the goal's floor and stand on a ledge 2 over it, 2.1 and 2.2 from the
goal; three cross a dip 4 blocks under the goal 10 blocks before it and climb out of it at 13 to 28 degrees while the
speed falls from 1.2 to 0.2 a tick: the climb is their brake. Touchdowns 0.4 to 2.2 blocks from the goal. The line's
open part runs 1 to 4 blocks over the hill's flank; its first 30 to 40 blocks are the jump and a slow start.

**0078's follower, started on the line in the open**, flies the line through the mouth and under the roof. What it did
not do:

| | what happened | what was built for it |
|---|---|---|
| the speed | at the line's end 1.6 to 1.8 a tick where the recording had 1.0 to 1.1. It met the wall behind the goal at 1.25 a tick | the governor |
| the line's end | "every look ends in a solid": a line that ends on the ground always does. Lost 11 to 14 blocks before the touchdown | the checked glide ends where the touchdown's brake has begun; the touchdown |
| the recorded touchdown | one take rises onto a ledge 5 over the goal and drops off it, two stand on a ledge 2 up | the touchdown is the goal's own cell |
| the dip | the three takes that cross it stall-climb out at 0.2 a tick; the follower stands in it, 2 to 6 from the goal | nothing: their proof refuses them |
| a body far over the line | it aimed at the line 4 to 12 blocks ahead and came down on it at 70 degrees, at 0.9 a tick | the aim at least 2.5 times the body's distance from the line ahead |

**What the flier catches** (`--mode catch`, one axis at a time from the window's middle, start and end). The take with the
most room: up to 8 blocks to one side and 4 to the other (the hill), 5 under the line and 8 over it (16 at the window's
start), at 0.7 to 2.1 a tick whatever the recording had, the heading up to 60 degrees off. The other take that clears is
narrower. `ENTRY_BOX` is what both hold with the extremes stacked.

**The cell beside the mouth.** The landing search's simulated approaches to it end `wall` (the approach's glide meets a
solid before the touchdown; 200 is that verdict's base cost: "no approach (wall 200)"): the cell lies in the hill's flank
under the slope the approaches come down. The entry does not land at the mouth.

**By take** (`scripts/cave-learned-entry-probe.ts --paths <folder>`, `--mode catch --cases`: the 39 entry states, each flown from the hand-over to standing; round 1's fixture):

| take | recorded speed in its window | the proof | standing from the goal's cell | from the last open sky to standing | the least room | the proof's time |
|---|---|---|---|---|---|---|
| A (it stood 2.2 from the goal, on a ledge 2 up) | 1.65 to 1.68 a tick | clear from 39 of 39 | 0.2 to 0.7 | 65 to 69 ticks on the line (3.3 to 3.5 s), 138 at most (6.9 s) | 0.39 | 1.9 s |
| B (2.1 from the goal, the same ledge) | 1.41 to 1.69 | clear from 39 of 39 | 0.0 to 0.8 | 75 to 77 ticks on the line (3.8 to 3.9 s), 133 at most (6.7 s) | 0.13 | 2.1 s |
| C (0.4 from the goal) | 1.07 to 1.32 | refused at its own state: stands 5.7 from the goal and 4 under it (the dip) | | | | 0.05 s |
| D (0.7) | 1.64 to 1.67 | refused at its own state: 4.3 from the goal, 3 under it | | | | 0.04 s |
| E (1.8) | 1.06 to 1.31 | refused at its own state: 5.8 from the goal, 4 under it | | | | 0.05 s |

Take A is the one flown (the most room). No flight of the 78 met a solid or water or lost the line; every one came down
at 0.14 a tick or slower and stood 57 to 138 ticks (2.9 to 6.9 s) after the line's last open sky, the longest from the
states under the line and slow in the window's middle and at its end; 19 of them touched the wall beside the goal's cell
once in the touchdown's creep. The bot stands 2.1 to 2.2 from where the recordings stood: on the goal's cell, they on the
ledge beside it.

**The whole flight** (`--mode approach`: standing in the open, the takeoff, the cruise, the hand-over, the entry; seven
places 62 to 250 blocks from the goal on every side the fixture has ground on; round 1's fixture):

| | take A (the one flown) | take B |
|---|---|---|
| the cruise at its own height (49 to 130 over the goal), rockets of 9, 12, 15, 18 and 21 ticks | 35 of 35 standing on the goal's cell; 28 on the first pass, 7 after one go-around (three of the places, each at one or two of the burns); 12.3 to 31.6 s from standing in the open | at 15 ticks only: 7 of 7 (0.0 from the cell's centre), 2 of them after one go-around; 11.5 to 35.3 s |
| the cruise 62, 70, 84 and 137 over the goal, rockets of 15 ticks | 28 of 28; 26 on the first pass, 2 after one go-around (one place, at 62 and 70) | |
| standing from the goal's centre | 0.1 to 0.9 | 0.0 |
| from the commit to standing | 84 to 107 ticks | 101 to 117 |
| from the line's last open sky to standing | 55 to 71 ticks (2.8 to 3.6 s) | 69 to 79 ticks (3.5 to 4.0 s) |
| off the line while joining | up to 22 blocks (taken from above) | up to 22 |
| contacts between the hand-over and standing | 8 of the 63 flights: one touch each in the touchdown's creep (0.25 to 0.26 a tick, 2.7 to 2.8 from the goal: the wall beside its cell) | 2 of the 7: a touch in the creep (0.12 to 0.13 a tick) |
| given up | none | none |
| the replica's world, from its home pad (the cruise 137 over the goal), rockets of 9 to 21 ticks | 13 of 13 standing on the goal's cell, 41.4 to 42.4 s, the helix from 102 to 115 over the lead-in's start, 3 laps, the hand-over 8.6 to 8.7 over the line in every one | refused there (its lead-in runs into the replica's shell) |

One of the 7 places is a hillside: its takeoff brushes the slope at its 8th tick in every flight, with either take (the
takeoff's contact). Six more places 85 to 238 blocks out, take A, rockets of 15 ticks: 6 of 6 standing on the goal's cell
on the first pass, 11.9 to 22.6 s (a seventh has a roof over its takeoff and never flew; an eighth has no ground in the
fixture). The go-arounds are the band between what the flier takes and what a lap costs: a takeoff's climb that ends
beside the lead-in's start 20 to 24 over it, or a first descent begun level that came out a few blocks high. Each cost
take A 5 to 10 s and ended standing on the goal (take B from a cruise 137 over the goal: 7 of 7, 2 after a go-around of
about 20 s). With the brain's own go-around height (the hand-over's and 6) the body came back 26 to 27 over the start, in
the same band, and one flight of 14 missed twice and gave the entry up. The proof from the commit on: 54 of take A's 63
flights committed on the first pass, the other 9 after one go-around; 5 of take B's 7.

**The give-up low at the window's end**, measured on an earlier state of the code (take B from one place handed over 3
blocks before the window, 7 beside the line and 7 over it, not in the box by the window's end, given up after its second
miss). First version, a climb back along the line: no rocket's path was clear, none was fired, and the path-ahead check
flew the body on towards the mouth for 30 ticks (it scraped the mouth's lip on its way out). With the escape: the landing
at once on the nearest ground at least 4 blocks before the line's last open sky, within 13 blocks, standing beside the
mouth 55 from the goal after 19.8 s with no contact. With the code as shipped that flight is handed over after a
go-around and stands on the goal.

**The helix as first built** (a dive at pitch 30 to 12 over the start, then "level" at pitch 5): on the replica the
hand-over at 6 to 11 over the line in 8 runs of 9; in the ninth a pass just too high for the hand-over, one more lap, 20
blocks lower, under the line, and a glide that stood on the hill (0.7 damage, the run finished by the corridor in 160 s).
With the laps on a plan: onto the line 8.6 to 8.7 over it, on the replica's model from 102 to 115 over the start at 13
burn lengths and in every replica run.

**The learned exit with a first rocket that fires nothing** (`scripts/cave-exit-probe.ts --paths <folder> --takes --dud`:
each of the six takes out of the cave's start, the next rocket burning 9, 12, 15, 18 and 21 ticks; `--old-dud`: the
follower as 0078 left it):

| take (nearest the body first) | out under open sky, with the dud recovery | the follower as it was | rockets under the roof | 70 blocks out after |
|---|---|---|---|---|
| 1 (it grazes a block beside its start) | 0 of 5: lost on the ground after 19 ticks, off the line | 0 of 5, the same | | |
| 2 to 6 (each) | 5 of 5 | 5 of 5 | 2 to 3 | 3.5 to 3.8 s |

The five that come out are under open sky 61 to 68 ticks after the takeoff. The bot's own choice there: take 2 proven, now
with the dud (18 simulations, about 1.0 s), and flown; take 1 not reached. The Realm's one failed exit (a recorded take
from a body 1.2 blocks off its start) comes out in the simulation with either follower, 3 of 3: the fixture does not
reproduce it.

**On the server, home to the cave's start** (bds-fly2, the replica, trip C: `!fly` from the home pad,
`FLY_CAVE_ONLY=tripC FLY_CAVE_STYLE=1 FLY_CAVE_REUSE=1`, with `FLY_CAVE_LEARNED=<folder> FLY_CAVE_ENTRY=1`; every run
arrived, 0 in water):

| | runs | landings outside the cave | bail-outs | go-arounds | from the last open sky to standing | seconds to the goal | damage |
|---|---|---|---|---|---|---|---|
| before, the Realm's way (`FLY_CAVE_PLAIN=1`: the plain flight to the goal's landing, the rest from there) | 5 | 5 of 5: 9 to 13 blocks from the goal and 15 to 26 over it, then a walk of 28 to 32 blocks | 0 | 0 | 13.2 to 20.9 s (the landing to the goal) | 61.2 to 71.9, median 61.5 | 0 |
| before, the corridor trip | 3 | 3 of 3: 20 to 60 blocks from the goal, 27 to 37 over it, then 1 to 3 walks | 0 (no window flown) | 0 | 40 s and more | 93.6, 95.0, 139.1 | 0 |
| `flyLearnedEntry` on, the helix as first built | 9 | 1 of 9 | 1 | 0 | 59 to 70 ticks in the 8 | 43.8 to 45.3 in the 8; the ninth 160.3 | 0 in the 8; 0.7 in the ninth |
| the helix steered to its pass, two earlier states (the laps counted again every tick) | 16 | 0 | 0 | 0 | 59 to 65 ticks | 43.7 to 51.4, median 44.3 | 0 |
| as shipped | 8 | 0 | 0 | 0 | 61 to 65 ticks (3.1 to 3.3 s) | 43.3 to 44.4, median 44.0 | 0 |

In the 24 runs of the last two rows: one flight a run, standing 0.2 to 0.5 from the goal's centre, 90 to 96 ticks from
the commit to standing, the hand-over 8.6 to 8.7 over the line every time after 3 laps of the helix (begun 102 to 117
over the lead-in's start), the proof's 11 200 cells confirmed on the live world in every run, the decision in 2.5 to 3.7
s (46 simulations: three takes refused at their own state, one whose lead-in the shell blocks, one whole proof). The 51.4
s run flew the same entry (96 ticks from its commit); its flight took 986 ticks where the others took 835 to 865, all of
it before the hand-over: probably a fourth lap. With the count fixed when the helix begins, the 8 runs as shipped took
828 to 848 ticks, 8 to 11 rockets and 4 to 8 corrections each.

**The round trip** (`FLY_CAVE_ONLY=round`: in along the learned entry, then `!goto` home from where the entry left the
body, out along 0078's learned exit with `flyLearned` on):

| | rounds | in: standing at the start | in: seconds | out: arrived at home | out: seconds | where the flight out left the ground | roof ends, rockets that fired nothing | damage |
|---|---|---|---|---|---|---|---|---|
| as shipped | 3 | 3 of 3 (0.2 to 0.4 from the goal, one flight, no go-around, 91 to 95 ticks from the commit) | 43.6, 43.9, 44.0 | 3 of 3 | 62.3, 64.2, 58.8 | where the entry stood, 0 blocks walked | 0, 0 | 0 |
| an earlier state (the helix's laps counted every tick) | 4 | 4 of 4 | 51.0, 44.4, 44.7, 44.3 | 4 of 4 | 61.7, 59.6, 62.0, 61.8 | the same | 0, 0 | 0 |

Each way out is one flight along a learned line (5 to 7 rockets), begun from the cell the entry's touchdown left the body
on: the exit's matcher takes the body there as it takes one that walked to the start.

**Where the replica is not the Realm.** The shell's edge lies 10 to 14 blocks beside the hand-over window and its top far
over the hill: the flight from home crosses it some 60 blocks before the window and arrives 100 to 117 over the
lead-in's start, so every replica run flies the helix (3 laps, about 10 s); on the Realm the cruise is expected to come
down its glide line onto the lead-in with no helix, and the replica's 44 s is not the Realm's time. Take B's lead-in runs
into the shell: on the replica it is refused before its proof (`the recorded line itself is within 0.3 of a block in its
hand-over window`), so only take A is offered there. The replica's bot starts on the home pad: no walk to a takeoff site
(16 to 18 s of the Realm's run). A local server: no latency, a correction every few hundred ticks (4 to 9 a flight). The
fallback's own way did not happen on the replica; a miss with a go-around has not happened on a server at all.

**The regressions** (the PC, bds-fly3 and bds-fly2, by exit code; `flyLearnedEntry` off):

| gate | result |
|---|---|
| `fly-route-land` | not clean: 5 of 7 runs. As shipped: exit 1, exit 1, then exit 0 three times; two earlier states: exit 0 each; the commit before, run the same hour: exit 0 twice. The two failures are one case each, 6 of 7 passing: a flare where the brake was planned that stood on the rim of the 1 x 1 hole, 2 over its floor (0 damage); and a route landing between the stacked platforms handed to the tracker 26 over the cell where it has 10 (a climb that topped out 9 over the cruise height on a 150-block flight), 24 re-plans, 2.5 damage against a wall. Neither flight carries an entry or goes around |
| `fly-route` | 3 of 3 (and twice on earlier states) |
| `fly-walk` | 2 of 2 (and once on an earlier state) |
| `fly-land` | exit 1, 4 of 5 (as shipped and on an earlier state): the 8 landings on their platforms (0.02 to 0.79 off, 0 damage, one go-around at the wall in one run); its `!fly stop in the air` case times out after 60 s, as on the commit before |
| `fly-cave` trip out with `FLY_CAVE_LEARNED` (the learned exit, with the dud in its proof) | two series of 5: every run left the ground at the start along the learned line and was out under open sky after 59 ticks on 2 rockets, none fired nothing. 9 of 10 arrived home in 59.9 to 69.0 s (0078: 59.9 to 65.4), 0 damage. The tenth: out as the others, then its climb met the replica's shell 115 blocks on and the flight ended standing on it, 6 under its top; the walk home went down its side in drops of 10 and 12 blocks and died of them (0078's failure on the replica: 1 in its 31; with the round trips 1 in 17 here) |
| `fly-cave` trip C, the setting off (`FLY_CAVE_PLAIN=1`) | 3 of 3 arrived in 62.3, 62.5 and 61.7 s, each by the landing 13 blocks from the goal and the walk, 0 damage; no line of the entry in any log |
| `fly-course`, `FLY_AREA=71520,69472`, on bds-fly2 (bds-fly3's truth pack has no `course` command) | not clean: exit 1 in 4 runs of 4, 7 of 8 each time (the rings three times, the slalom once). The commit before: exit 1 once (the slalom), exit 0 once. The rings alone, six legs each (`FLY_COURSE_ONLY=rings FLY_COURSE_RUNS=6`): exit 0 with this code, exit 1 from the commit before (none of its six legs through all five rings). The route driver the gate flies (`route/live.ts`, `tracker.ts`, `search.ts`, `grid.ts`, `rocket.ts`) is untouched |
| `pnpm lint` (the PC) | exit 0 |
| `pnpm -r test` (the Mac) | exit 0: 213 test files and 2431 tests in `bot` (1 skipped), 21 of them `fly-learned-entry.test.ts` |

**On the Realm before this** (`!test cavestart 3 from home`): 81.8 s a run: 16 to 18 s of walk to the takeoff site, a
flight of 33 to 34 s that ends on the hill, 25.6 s from there (about 14 s of window proofs, one window that bails out, a
walk). The owner's takes stand beside the goal 4.3 to 5.3 s after the mouth. Its log: the two corridor lines
(`plan 1 to cave_start: none ...`, `gave up ...`), then `fly: landing for cave_start: the goal's ground is not loaded yet`.
Round 1's estimate with the entry was 48 to 56 s a run, 60 to 70 s with a first pass missed; round 2's is in the open
points.

## Measured: the changed cave

**The Realm, round 1** (`!test cavestart 3 from home`, `flyCave on`, `flyLearnedEntry on`): 3 of 3 arrived in 82.8 s a
run with one bail-out each, as without the setting (81.8 s). The entry was refused in every run, three takes in the dip
and both flyable takes with `hits a solid 1 time ...`; the fallback flew; nothing was hurt. On a fixture exported from the
Realm bot's world cache that morning (`CAVE_FIXTURE_DIR=<today's export>`) the probe gives the Realm's line word for word:
the same five verdicts, the same ticks and blocks along the line. Between the two exports the bot's own cobblestone from
a pillar climb came to stand one cell off the goal's corner, and a cell at feet level directly beside the goal, on the
side the line comes in from, was no longer air (the owner stood in it at whole height in two takes).

**What is in the way** (the 39 states of each take to the goal's own cell, today's cave):

| take | clear of 39 | the cases that fail | where |
|---|---|---|---|
| A | 36 | mid under; mid over, fast, left; early right | the body creeps along the floor towards the goal, meets the cell beside it at feet level and stands 1.8 short of the goal |
| B | 38 | late under, slow, left | the same cell, the same place |
| C, D, E | 0 | all | the dip, 3 to 4 under the goal, as on the old fixture |

The pillar shows only as touches in some flights. The flights that still pass end on top of the new cell, one block up,
or come to the goal over it.

**Offline, the whole flight** (`--mode approach`, the 13 places and the cruise heights of round 1, rockets of 9 to 21
ticks; the touchdown the bot chooses):

| fixture | take and its touchdown | flights | standing by the goal | from the goal | first pass, after one go-around | commit to standing | last open sky to standing | contacts on the way in |
|---|---|---|---|---|---|---|---|---|
| today's | A, a cell one block beside the goal and a level under its floor | 69 | 69 | 0.8 to 1.2, on the goal's level or a block over it | 60, 9 | 80 to 103 ticks | 52 to 66 ticks (2.6 to 3.3 s) | none |
| today's | B, the same cell (7 places, rockets of 15 ticks) | 7 | 7 | 0.7 to 1.2 | 5, 2 | 92 to 110 | 60 to 77 | none |
| round 1's | A, the goal's own cell | 69 | 69 | 0.1 to 0.9 | 60, 9 | 84 to 107 | 55 to 71 | 8 touches in the creep |
| round 1's | B, the goal's own cell | 7 | 7 | 0.0 | 5, 2 | 101 to 117 | 69 to 79 | 2 touches |

The proofs behind them, all with the full box (39 states): on today's fixture take A is refused at the goal's cell and at
the next cell (a hit each) and clears to the third: every flight within 1.2 of the touchdown and of the goal, 145 ticks
at most from the last open sky (7.3 s), never nearer than 0.39 to a block; 67 simulations, 3.5 s. Take B likewise: 0.6
and 1.2, 128 ticks, 0.13; 99 simulations, 5.0 s. Takes C, D and E are refused at their own state at every cell (6
simulations each). The whole decision: about 9 s on the PC (about 170 simulated; 4 to 5 s for the two whole proofs in
round 1). On round 1's fixture both takes clear to the goal's own cell, with round 1's numbers.

**On the server** (bds-fly2, the replica's box built again from today's export):

| | runs | standing by the goal, no landing outside | bail-outs | from the goal | seconds to the goal | from the last open sky to standing | damage |
|---|---|---|---|---|---|---|---|
| the setting off (`FLY_CAVE_PLAIN=1`) | 3 | 0 of 3: each lands 51 blocks from the goal and 26 over it | 1 to 3 a run | | 68.2 to 71.3 | | 0 |
| the entry on, before the slip was handled | 12 | 12 of 12 | 0 | 0.8 to 1.1 | 43.9 to 45.8 | 54 to 62 ticks | 0 |
| the entry on, as shipped | 6 | 6 of 6 | 0 | 0.8 to 1.1 | 43.9 to 46.4 | 55 to 60 ticks in five, 84 in one (4.2 s) | 0 |
| the round trip, as shipped | 3 | in: 3 of 3 (0.8 to 1.7 from the goal), 44.0 to 46.1 s; out along the learned exit: 3 of 3, 60.4 to 61.8 s | 0 | | | 52 to 57 ticks | 0 |
| the trip out with `FLY_CAVE_LEARNED` (the learned exit in today's cave) | 5 | 5 of 5 arrived in 61.6 to 65.1 s, each off the ground at the start, out under open sky after 59 ticks | | | | | 0 |

Every entry run: one flight, the decision `-> in along <take A> (the most room: 0.38) ... to the touchdown on the cell dx
dy dz from the goal's (1.0 beside it; every flight of the proof stood within 1.2 of the goal)` after 5.1 to 6.0 s, then
`walked to cave_start`: the trip ends within 0.3 of the goal. The body stood on top of the cell beside the goal, a block
over the floor, in most runs. The slip (the body slid off that single block a second after standing): in one round trip
of an earlier state the flight ended `lost` and the run timed out a block from the goal; as shipped it happened three
times in 9 runs and all three ended at the goal.

**The regressions** (each alone, nothing else of this work running):

| gate | exit code | |
|---|---|---|
| `fly-route` | 0 | 3 of 3 |
| `fly-walk` | 0 | 2 of 2 |
| `fly-land` | 1 | 4 of 5: only `!fly stop in the air`, red on main |
| `fly-route-land`, first run | 1 | 6 of 7: the route landing between the stacked platforms took 11.3 damage against a wall (686 ticks, one go-around); no entry, the setting off |
| `fly-route-land`, second run | 0 | 7 of 7 |
| `fly-course` pinned, first run | 1 | 7 of 8: the rings (neither of its two legs through all five) |
| `fly-course` pinned, second run | 0 | 8 of 8 |
| `pnpm lint` (the PC) | 0 | |
| `pnpm -r test` (the Mac) | 0 | 2438 tests in `bot` (1 skipped), 28 of them `fly-learned-entry.test.ts` |

`fly-route-land` between the commit before and this code, three runs each, alternating: 0, 0, 0 against 0, 1, 0.

## Open points

- **It has not flown on the Realm.** Offline on the fixture and on the replica (built from the fixture, a local server
  with no latency) it flies; the first Realm series was refused (the changed cave). `flyLearnedEntry` ships off for that
  reason. Expected there: the flight at the lead-in after about 21 s and standing 5 to 6 s later, no helix (the cruise
  comes down its glide line about 10 over the lead-in's start where the flier takes 22; a helix would add 3 to 10 s), 50
  to 58 s a run against 82 with the walk of a block or two (an estimate from the replica's 44 to 45 s). If the live
  confirmation is late, the first pass is a miss and the second, after a climb and a lap, gives 60 to 70 s.
- **The approach in the open is not proven.** The proof begins at the commit; before it the body is guarded by the
  commit's test, the path-ahead check and the go-around.
- **A body that reaches the lead-in's start a few blocks too high costs a go-around** (5 to 10 s; offline 9 flights of
  63, from three of seven places near the line). A smaller circle for that one lap (10 blocks across the turn: a lap of
  60 blocks costs 13) would close the band; it is not built, and whether the body turns that tightly is not measured. A
  trip that comes from far away along its glide line is not expected in the band; one that begins near the line can be.
- **The give-up low at the window's end** was flown offline in one flight of an earlier state of the code and has one unit
  test; no fixture flight reaches it with the code as shipped, and it has not happened on a server.
- **The go-around itself has not flown on a server** for an entry: no replica run has missed.
- **`fly-route-land` failed twice in seven runs** with this code (two different landings, neither with an entry, within a
  quarter of an hour of each other) and in none of two from the commit before. The code read line by line says a flight
  without an entry is flown as before; the runs are too few to say the same.
- **`fly-course` was 7 of 8 in each of four runs** with this code and 7 of 8, then 8 of 8, from the commit before. Its bar
  is one clean leg in two for each passage station; a rings leg came through all five rings 3 times in 10 from the commit
  before and at least 2 in 14 with this code (a passing run prints no table), so the gate fails every second run or so by
  itself. A gate that tells nothing either way is worth its own work.
- **One of 17 flights out along the learned exit ended on the replica's shell** after it was out, and the walk from there
  died of two falls (0078's 1 in 31, on the replica only). A flight that ends on a height it did not choose and is then
  walked off it is worth its own look.
- **Three of the owner's five takes are refused.** They stall-climb 4 blocks out of a dip onto the goal's floor; the flier
  has no such climb. A cave with only such recordings has no learned entry.
- **The bot stands on the goal's cell, not where the recording stood** (2.1 and 2.2 from the recorded touchdown for the two
  takes that fly).
- **One box for every line** (`ENTRY_BOX`), measured on two takes of one cave. The take with the most room would hold a
  wider one (8 over, 60 degrees).
- **A touch is not a hit.** One in 19 of the 78 flights of the two proofs had a touch (the creep against the wall beside the
  goal's cell). The server's own threshold for damage from a wall was not measured for this.
- **The proof takes 2 s a take on the PC's fixture** (39 flights), 4 to 5 s for the five takes (three refused in a flight
  each, two proven); 2.5 to 3.7 s on the replica's bot. The Realm's host was not measured: the recordings were not taken
  there.
- **A proof on the cache needs every cell it asked live before the window.** On the replica the last of 11 200 cells came
  about when the body reached the lead-in's start, some 150 blocks from the goal: the confirmation's line stood before the
  helix's first line in 2 of the 24 runs and between it and the hand-over in the other 22. A flight with no helix has 2 to
  3 s from the lead-in's start to the commit, and whether the cells are there by then was not measured; a late server
  shows as a first pass missed (`the proof is not confirmed on the live world yet`) and a go-around. A cell that never
  loads is a miss, twice, then the fallback: 20 to 40 s lost.
- **The helix needs the ground known under it** on one side of the lead-in's start and 3 blocks of room under its last lap.
  Its 100 to 117 blocks on the replica took about 10 s. Its sink numbers (`ENTRY_HELIX_SINK`) were measured in the
  simulator's circle and held on the replica (the hand-over 8.6 to 8.7 over the line in every run); a server whose glide
  differs would show as a hand-over height that wanders, and under 4 below the plan as a miss.
- **The go-around after a miss is the brain's own**, out along the line and back; not tuned for a line that runs along a
  hillside.
- **A flight taken over in the air** (`!goto` while flying) is not asked for an entry; nor is a flight that starts within
  60 blocks of the line.
- **With the setting on, `!fly` to a goal with a recorded way in never takes the corridor trip**: the corridor is only its
  fallback's.
- **The dud rocket on the fixture.** Five of the six takes out of the start survive a first rocket that fires nothing at
  every burn of the next; the sixth (it grazes a block beside its start) is lost on the ground with either follower and
  is kept for last by its proof as well as by its line's room. The follower's finding its place again is verified in the
  unit tests only.
- **Files outside the feature's own**: `plan.ts` (a field of `LandingTarget`), `controller.ts` (`confirmEntry`, the
  report's `entry`, one log line), `brain.ts`'s `descend` (the entry's pitch), `health/panel/budgets.ts` and `panel.md`.
- **Duplication left.** The probe's world set-up is `cave-exit-probe.ts`'s again; the two learned test files each have
  their rig and their `record`.
- **The panel's bars moved** for the `flyLearnedEntry` row: the poll payload 20 100 to 20 200 (20 151 with the row), the
  full state 38 500 to 39 000 (38 525), the page's budget `PANEL_BUDGETS.html` 128 000 to 130 000 (128 663 in the worst
  case).

## Open points: the changed cave

- **The cell beside the goal is not known.** The proof takes it for a full block; if it is lower, the bodies that stand
  "on top of it" stand lower than the proof says, by less than a block.
- **Standing on a single block beside the goal** is where most replica runs ended, and three slid off it. A touchdown that
  weighs a cell's room (how many standable cells round it) would choose the floor first; the order is by distance.
- **The decision is 8 to 9 s on the owner's cave.** A proof kept from one flight and checked against its cells at the next
  (the confirmation's own test) would make the later flights of a series instant; it is not built.
- **The bot's own blocks.** The navigator leaves its pillar where it climbed. What the flight would ask: to take a pillar
  down again where that is cheap, or keep a list of the blocks it set to take them out later, and not to pillar within a
  few blocks of a waypoint that has recorded flights. Nothing in the entry depends on that.
- **`fly-route-land` and `fly-course` fail about one run in three or four by themselves**, on this code and on the commit
  before it; they say little about a change until that is mended.
