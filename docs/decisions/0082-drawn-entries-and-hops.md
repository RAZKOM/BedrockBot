# 0082: Longer drawn lines, a drawn way in, and flights under one roof (flight v2, Track F9e)

Date: 2026-11-11. Status: accepted. Builds on [0081](0081-drawn-lines.md) (a line drawn from the flood as the way out),
[0080](0080-learned-entries.md) (the way in along a recording: the line with its lead-in, the flier, the proof from
every state the hand-over allows), [0078](0078-learned-exits.md) (the follower and its proof), [0077](0077-cave-exit.md)
(out first, then to the goal), [0069](0069-cave-flight.md) (no flight underground without `flyCave`). Details and
numbers: [../flight.md](../flight.md) "Drawn lines, the way in and under one roof (Track F9e)".

## Context

After 0081 the bot flew out of a cave along a line nobody recorded from five of the nineteen roofed places of the
owner's cave it can stand at; into a cave only along a recording; and between two places under one roof not at all.
The owner's words for the three: "fly through caves and land underground", "fly from cave_start to cave_end, taking
the shortcut if able, else 100% through the waypoints", and "if it's pathfinding from underground to another spot
underground, I should try to find it without having to get out first".

The lines 0081 could not fly were traced first, at a burn of 9 ticks. Each was lost at the same kind of place: where the
line fell away in front of a body that had a rocket's speed. One line dived 31 to 39 degrees from its start and the body
left it upwards, faster every tick. The others went up over a sill and down its far side: the line hugged the floor up
one side (28 degrees) and down the other (46), the short burn ended on the top, and a glide at 1.65 a tick turned its
path down by two degrees a tick where the line turned by thirty in six blocks. Nothing but gravity bends a glide
downwards, and how far that bends its path depends on its speed. The follower had one speed rule (a rocket under a
block a tick) and the drawing one slope from the first height to the last, pressed into the passage point by point.

## Decisions

1. **The heights are the taut line through the passage** (`draw.ts taut`). Each cell of the flood's way has a band of
   heights a body fits at; the line through the bands from the takeoff's height to the end's is straight wherever the
   bands allow and bends only where it touches one. Over a sill that is one slope up to it and one down from it, not the
   floor's own shape. Where nothing is in the way it is 0081's one slope.
2. **A top is rounded wide** (`DRAW_ROUND_OVER` 40 blocks where the air allows, other corners 8 as before): the bend a
   glide can follow downwards is set by gravity.
3. **A speed for every point** (`lineSpeeds`, `Guide.speeds`). A line that falls steeper than 12 degrees is flown at
   about a block a tick (a faster body flies flatter than the line whatever it looks at); a top no faster than the root
   of 0.045 times its radius; a tight corner by its radius; before a slow place the speed comes down 0.07 a block. The
   follower takes speed off a body with no rocket burning by a tick of looking straight back (level; down, when the body
   rises steeper than the line ahead of it), never two ticks running. Under a burn nothing is taken off.
4. **The next rocket is held where it would hurt**: before a slow place it waits until the body is slower than nine
   tenths of the least speed the line has for the next 12 blocks; over a line that falls there is none (the glide gains
   its speed by itself); and the look of the tick a rocket goes on is chosen again for the burn.
5. **The proof stays what it was**: the nominal burn, every burn from 9 to 21, two mixes, a first rocket that fires
   nothing. Flights with a burn of its own for every rocket are flown by the probes (719 of 720 out with no hit over the
   seventeen long exits of the fixture) and are not part of the proof: six more simulations a line would not find a
   failure of one flight in seven hundred, and cost a second. Losing a line under a roof brakes and lands, as before.
6. **The climb out of a pit ends over its rim** (`brain.ts climbUp`): besides the path ahead being clear for the burn as
   the brain is told it, a line from the body rising 0.3 a block along the held heading must be free for 20 blocks. The
   brain does not know when a burn ends; a path that cleared the rim on four more ticks of burn met it on a short one.
7. **The lines are drawn at once and rolled and proven one after another** (`drawWays`, `rollDraft`): the first that
   clears is flown, the widest berth first. The flood's cells and the follower's looks are remembered in numbers and
   bytes, not in text keys: the decision at the far end of the owner's cave went from 8.5 s to 3.4 s on the same host.
8. **A drawn way in is a drawn way out, reversed** (`drawin.ts`, setting `flyCaveEntry`, default off; it needs `flyCave`
   and `flyRoute`). The flood runs from a standable cell by the goal to the sky; the line is drawn as a way out's, carried
   on 50 blocks into the open along the freest heading rising 20 degrees, and reversed. It must come down all the way: a
   line that climbs more than 1.5 blocks under its roof is refused, because a glide climbs only on speed it has and no
   rocket is fired near a touchdown under a roof. Its speeds are the line's own (decision 3), a block a tick and a fifth
   in the open and three quarters on the touchdown. From there on it is a recorded entry: `entryLine` cuts the window
   and draws the lead-in, `proveEntry` flies its 39 states, `EntryFlier` flies it. The order at a covered goal: a
   recording that matches (`flyLearnedEntry`), then the drawn line, then as before.
9. **A hop is one line, flown by two fliers** (`hop.ts`, setting `flyCaveHop`, default off; it needs `flyCave` and
   `flyRoute`). The flood by cost is aimed at a standable cell by the goal and stays in the cave (a hole in the roof over
   the way is passed, the open air beyond it is not). The line is the taut line between the two heights; it may climb,
   and climbs on its burns. The follower flies it from standing; 14 blocks before the touchdown the entry's flier takes
   the body on the same line, committed. The proof is the whole flight from standing to standing at the proof's burns,
   each ending within 2 of the goal with no hit over 0.15 a tick of speed. With a first rocket that fires nothing the
   flight may come down short of the goal instead, with no hit: that is said and the hop is flown (the body stands by
   its start again). It is drawn and proven on the live model with the world cache behind it, and asked by its line,
   not by the straight distance: before the `flyMin` test, for a goal more than 48 blocks off.
10. **A hop's last rocket has its place.** A rocket burns 9 to 21 ticks, 15 to 35 blocks of flight, and nobody knows
    which: none is fired later than 44 blocks before the touchdown (it could still burn where the brake begins), and a
    body 56 to 44 blocks before it with none burning fires one (what flies the rest is that burn's speed). So a line
    shorter than 48 blocks is not flown: it is walked, as before.
11. **One line the whole way, not hops from waypoint to waypoint.** Measured on the owner's cave: the legs between its
    waypoints are 13 to 49 blocks of line: 16 of the 22 are under the 48 a hop needs, four start in water, one under 2 of
    air, and one is flown; lines over four waypoints are proven from 11 of 19 starts; and the line from the first waypoint to the last, 548 blocks, is proven
    as one. Where the goal is under a roof and the start is too, the hop is tried before anything else; where none is
    proven the trip does what it did, and a watched walk asks again as it gets on.
12. **Two settings, not one.** A way in ends a flight that began in the open; a hop is powered flight that never leaves
    the roof. They are switched on after their own series.

## Consequences

- A drawn way out is proven from 18 of the 19 roofed places of the fixture (5 before); the one left has two of air over
  its start, where no jump takes a glide.
- A flight to a covered goal with no recording ends standing by it where its opening lies over it; where the opening
  lies under the goal the entry is refused in a line and the flight lands by the mouth, as before.
- A trip between two places under one roof is one flight where a line of 48 blocks or more is proven. The shortcut of
  the owner's cave is not: its last piece is a slot one to three cells wide.
- With `flyCaveEntry` and `flyCaveHop` off nothing of 8 to 12 runs. Decisions 1 to 7 change every drawn way out
  (`flyCaveExit`); a recorded line is followed as before (it has no speeds).
- The proof's burns are one length for all the rockets of a flight, and two mixes. A line of five to eleven rockets is
  flown with as many lengths. The probes' flights say that holds; the proof does not.
- On the replica the drawn way in is refused (its shell's wall stands beside the lead-in) and no way is found past the
  water between cave_3 and cave_8 (the server's water lies where the fixture has air): what flew there is the drawn way
  out and the hops on either side of that water. The long line and the way in are offline results on the fixture.

## Addendum: what the Realm showed (round 2, 2026-11-11)

Round 1 flew on the Realm. The drawn way in flew 3 of 3. The way out of the deep cave and the hop from the cave's first
waypoint were not found, and five hop flights lost their line and cost health. Details and numbers:
[../flight.md](../flight.md) "What the Realm showed (Track F9e, round 2)".

What was found. The lost flights were not flown into cells the cache had wrong: the body met a corner the proof knew,
because it was not where the model had it. Every burn this project had measured (9 to 21 ticks) was of the rocket the
script API gives the test kit, which has no flight duration; a crafted rocket burns ten ticks longer (21 to 30 measured
on BDS, n 55). The model's burn ended at 22 ticks and the server's body flew on. With crafted rockets and the old model
the replica shows the Realm's failure in 5 runs of 5; with the kit's burn 8 flights of 10 arrive. The deep cave's way out
was not found because the flood stopped at 128 blocks; the hop's flood ran out of cells across the forest floor round
the cave's mouth, which the fixture's box had cut away. And the probes had not run as the bot runs.

13. **The burn is the burn of the rockets at hand** (`skills/fly/burn.ts`). The item's flight duration is read; the
    model's boost runs to the rocket's removal, at most that rocket's longest burn; a line carries its burn
    (`Guide.burn`), and its follower, its roll and its proof fly that range (19 to 31 for a crafted rocket). The plain
    rocket's numbers are what they were. The flight in the open and the route tracker's plans still think in 9 to 21.
14. **A line is drawn, proven and flown only through cells of the live model.** An unknown cell is a solid for the
    proof's body and for the follower. The way is looked for on what was ever seen (the live model, the cache behind
    it); where it leaves the live model the flight is a piece of it: a hop to a floor under the way, 12 cells short of
    the first cell the live model does not have, proven like any hop; the trip asks again where it stands. This and
    not a confirmation running ahead of the body: a piece ends in a touchdown that was proven and needs no new way of
    flying; a set-down where a confirmation failed has no floor over water.
15. **The decisions are one module for the bot and the probes** (`learn/under.ts`), and the probe's world is the bot's
    two layers (`scripts/cave-under-probe.ts`): the fixture as the cache, the chunks within nine of the body as the
    live model. A number from a probe that runs otherwise is not an acceptance number.
16. **For the search to a cell a roof is a thick one** (8 solid cells over the cell): a tree's canopy is no cave.
17. **The way out is looked for 448 blocks far**, on the live grid; where the live model holds none, the cache's way is
    flown in pieces. A decision under a roof waits up to 3 s for the live model round a body that has just arrived.

Consequences. As the bot, on the wide fixture, with crafted rockets: a way out from 18 of the 19 roofed places (the deep
ones in one or two pieces); cave_start to cave_end in 3 pieces and back in 4 (22 to 26 s of flight, 4 to 5 s of
deciding), where round 1 had one line of 548 blocks on the whole fixture; a crafted rocket's least hop is 65 blocks, so
13 of the 62 pairs fly (21). Cold, nothing is flown. Not solved: two of ten crafted flights of one hop left their line
in the first burn's climb on the replica (braked, no hit); the rest of the flight stack with crafted rockets.

## Addendum 2: the hop asked from a walk (Track F22, 2026-11-20)

The hop flew on the Realm between the cave's two end waypoints: one way 6 of 6 in 29 to 31 s, the other 6 of 6 in 31
to 112 s and once 225 s with 16 damage. Details and numbers: [../flight.md](../flight.md) "The hop asked from a walk
(Track F22)".

What was found. (a) A hop's line is proven from where the body stood when the decision began, the decision takes
seconds, and nothing held the body meanwhile: a chore's walk, a fight and a walk begun after a piece of the way each
moved it 3 to 21 blocks, and the answer was thrown away. A walk's own re-check asked for the whole decision from the
walking body, whose answer is stale after six ticks by construction. (b) The walk that was to ask again followed the
process that had the body when it was asked for (the guard) and never asked: 631 blocks on foot. (c) Two of about
twenty hops lost their line and came down on a roof short of the touchdown. Offline on the fresh fixture the cause is
neither the start's place (360 of 360 flights from up to a block beside it) nor the burns (60 of 60) nor the cave's
cells (the decision is the Realm's line for line): it is the burn's end seen late. The loop boosts its body until the
rocket's removal, a round trip after the server's burn ended; for those ticks the looks are chosen for a body that
follows its look and flown by one that does not. Seen 6 ticks late the line is lost where the Realm lost it, with the
Realm's numbers; seen 3 late (a local server) none of 140 flights is lost. The Realm's log has a rocket entity 6
ticks after its use. (d) On the replica two of the first nine hops flown from the held body killed the bot at the
touchdown: the line falls a block a tick down to it, the server counts a glide's fall from the last tick that began
with a sink under 0.5, and the floor came before such a tick.

18. **A flight under a roof is decided standing.** The trip takes the body first with a process of its own rank that
    stands (`tasks/process/stand.ts`), waits for it to rest, and asks from there (`learn/standing.ts`). Flee, the guard
    and the night shelter still take the body: an answer for a place it has left is asked for once more, standing, and
    a second stale answer is given up with a line that says the trip walks. Why a hold and not a wider tolerance: the
    tolerance is the proof's own.
19. **A walking body asks whether a hop may be there** (`scoutHop`: the way and one line, nothing simulated), the walk
    stops where it may (a safe spot with a jump's head room) and the hop is decided once, standing. Why not the proof
    kept by cell or a walk back to the proven cell: the second question came 3 to 13 blocks on, and a walk back costs
    what the decision cost.
20. **A watched walk follows its own process** (the newest user process the walk added).
21. **How late a connection's rockets are seen is measured, and the proof flies it** (`rocket.ts RocketLag`: the usual
    add lag of the last 40 rockets and one; `glide.ts routeHop`, `late`: from 4 ticks on, 8 seeded flights with a burn
    of its own for every rocket and every end seen that late). A line lost in one of them is refused before the
    takeoff with the burns in its line. Why seeded flights and not a burn made to end where the line turns: the second
    was tried and found no more lines than chance, at the same cost.
22. **A hop that lost its line is asked again at once** from where the body came down, when the flight cost no health
    and got 16 blocks from its start, twice a trip at most.
23. **A hop's last blocks are flown with the sink under 0.42 a tick, and the proof counts the fall the server counts**
    (`learn/entry.ts ENTRY_SINK_MAX`; `SimResult.fall`). A flight that lands with more than the free 3 blocks counted
    is a refusal.

Nothing is flown that was not flown before: the old proofs still have to clear a line, the margins are the same, the
new flights of the proof only refuse, and rule 23 only slows a descent. No new setting.

Consequences. Offline on the fixture of 2026-11-20, the hop asked from 43 and 34 places along the way: the answers given
to a walking body were for a place it had left in 38 of 38 and 33 of 33 (3 to 19 blocks); held, in none, and a hop is
one decision where it was two. With rockets seen as on a local server the same hops are flown (38 and 33, where 35 and
32 were). With every rocket seen 2 to 6 ticks late one hop in 34 ended on a roof before; after, none, and 26 of 43 and
9 of 34 places have no hop and are walked. On the replica, with an older walk having the body when the trip is asked
for (10 runs a direction): before, 19 of 20 answers not flown and every trip walked (25 to 29 s); after, the body held
in 20 of 20, every trip flown (17 to 19 s, 98 to 99 % of the way), no line lost, no damage. Before rule 23, 2 of 9 hops
from one of the two places killed the bot at the touchdown; with it 20 of 20 touch down at a sink of 0.13 to 0.17 a
tick. Behind a relay that holds every datagram 75 ms (a round trip of 3 ticks) the rockets' entities come 4 to 5 ticks
after their uses, the lag is taken as 6, and every hop after the first trip is refused and walked with no damage;
with the proof's late flights off 10 of 16 flights lost their line there, two of them with 3 and 11.5 damage.

Not solved: a rocket seen late now and then on a link whose usual lag is a local server's (the Realm's log has one in
about 85) is not foreseen by any proof: such a hop still loses its line, and what changed is what it costs (a question
where the body came down, not a walk).

Not built: rockets timed so that no burn ends at a top (a schedule drawn with the line, for every drawn line, and
every table of Track F9e again); the loop taking back as many boosted ticks as the lag it measures (it changes every
flight with a rocket and needs a server a round trip away to be measured on: `scripts/udp-lag.ts` is that server).

## Measured

How it works now: [../dev/flight-lines.md](../dev/flight-lines.md). The fixture is the private export of the owner's
cave (it does not go to the test host); the replica is that cave built on bds-fly2 (BDS 1.26.60.6, the PC). Plain
rockets (9 to 21 ticks) unless said.

**The lines that were lost** (the fixture, `scripts/cave-drawn-probe.ts --trace 9`, the PC; on the base the same five
waypoints as decision 0081's table had a proven exit). Each flown at a burn of 9 with every tick printed:

| from | the line | where and why it is lost |
|---|---|---|
| cave_10 | 173 blocks; it falls 31 to 39 degrees from 8 blocks on | at the nominal burn too. The takeoff's rocket ends 14 blocks along it with the body at 1.67 a tick, flying 21 degrees down where the line goes 30 down. Nothing takes speed off: 1.95 a tick 47 blocks along, 2.5 over the line, and where the passage levels out no look within six ticks clears the solid ahead: braked, lost |
| cave_15 | 300 blocks; 110 blocks along it goes over a sill | the line hugs the floor: 28 degrees up one side, 25 to 46 down the other within 20 blocks. The fourth rocket is asked for at the sill's foot (the body under a block a tick), its 9 ticks end on the top at 1.65 a tick, and the body's path turns down 2 degrees a tick where the line turns 50 in ten blocks: 5.7 over the line 30 blocks on, one contact, lost |
| cave_end | 437 blocks; the same sill 260 blocks along it | the same: its seventh rocket there, the burn's end on the top, 5.7 off the line 298 blocks along it, lost |

**The way out from every waypoint** (`scripts/cave-drawn-probe.ts --from all --radius 400 --budget 60000 --fuzz 40`, the
recordings withheld, the PC). The 19 roofed waypoints a body can stand at (cave_2 is under open sky; cave_4 to cave_7
have no place to stand). "Burns": the proven line flown at each of the 13 burns from 9 to 21, out with no hit. "A burn of
its own": 40 more flights, every rocket of each burning its own 9 to 21 ticks (seeded), which the proof does not fly.

| waypoint | before (the base, this fixture) | now | the line to open sky | burns | open sky over the body | rockets | a burn of its own for every rocket |
|---|---|---|---|---|---|---|---|
| cave_1 | proven | proven | 23 blocks | 13 of 13 | 1.0 to 1.1 s | 1 | 40 of 40 |
| cave_3 | proven | proven | 13 | 13 of 13 | 0.7 s | 1 | 40 of 40 |
| cave_start | proven | proven | 60 | 13 of 13 | 2.4 to 2.5 s | 1 to 2 | 40 of 40 |
| cave_shortcut | proven | proven: into the pit and straight up | 31 | 13 of 13 | 1.1 to 1.3 s | 1 | 40 of 40 |
| cave_8 | proven | proven | 99 | 13 of 13 | 3.6 to 4.2 s | 2 | 40 of 40 |
| cave_9 | no: 2 of air over the start | no: the same (a jump takes no glide under 3) | | | | | |
| cave_10 | no: lost at the nominal burn | proven | 147 | 13 of 13 | 5.7 to 6.1 s | 2 to 3 | 40 of 40 |
| cave_11 | no line a glide can fly | proven | 173 | 13 of 13 | 6.9 to 7.4 s | 2 to 3 | 40 of 40 |
| cave_12 | no line a glide can fly | proven | 207 | 13 of 13 | 8.4 to 8.9 s | 2 to 3 | 40 of 40 |
| cave_13 | no line a glide can fly | proven | 232 | 13 of 13 | 8.8 to 9.6 s | 3 to 4 | 40 of 40 |
| cave_14 | no line a glide can fly | proven | 252 | 13 of 13 | 9.8 to 10.4 s | 3 to 4 | 40 of 40 |
| cave_15 | no: lost at a burn of 9 | proven | 273 | 13 of 13 | 10.6 to 11.5 s | 3 to 4 | 40 of 40 |
| cave_16 | no line a glide can fly | proven | 285 | 13 of 13 | 11.2 to 12.1 s | 4 | 40 of 40 |
| cave_17 | no: lost at a burn of 9 | proven | 317 | 13 of 13 | 11.9 to 12.8 s | 4 to 6 | 40 of 40 |
| cave_18 | no line a glide can fly | proven | 343 | 13 of 13 | 12.4 to 14.1 s | 5 to 6 | 40 of 40 |
| cave_19 | no: lost at a burn of 9 | proven | 367 | 13 of 13 | 13.7 to 15.0 s | 5 to 6 | 40 of 40 |
| cave_20 | no: lost at a burn of 9 | proven | 389 | 13 of 13 | 14.8 to 15.3 s | 5 to 7 | 40 of 40 |
| cave_21 | no: lost at a burn of 12 | proven | 403 | 13 of 13 | 15.2 to 16.0 s | 5 to 7 | 39 of 40: at burns of 17, 18, 11 the third burn ends before a bend that climbs, the body 2.4 under the line there, no look clears the wall: braked, one contact at 0.4 a tick, down under the roof |
| cave_end | no: lost at a burn of 9 | proven | 413 | 13 of 13 | 15.3 to 16.8 s | 5 to 7 | 40 of 40 |

18 of the 19 have a proven drawn exit (5 before); 719 of the 720 flights with a burn of its own for every rocket are out
with no hit. The waypoint `start` (beside cave_start) is proven as well. The body is at most 0.9 to 4.7 off its line.
The climb out of the pit before its rim rule: 5 of 40 flights from cave_end and 3 of 40 from cave_shortcut (a burn of
its own for every rocket) ended under the pit's rim; after, 60 of 60 from each.

**The decision's time** (the PC; the flood, the lines, the roll and the proof of the first line that rolls; three runs
each with nothing else running):

| from | the flood and the lines | in all | before |
|---|---|---|---|
| cave_start | 0.07 to 0.08 s (8 855 cells, 12 lines) | 0.64 to 0.65 s | 1.6 to 2.2 s (0.7 s the flood, the lines and their rolls) |
| cave_end | 0.22 s (34 794 cells, 6 lines) | 3.3 to 3.7 s | 2.7 s to its refusal after 2 simulations; a whole proof of that line would have taken 6.4 s (2.3 s the flood, the lines and their rolls) |

`scripts/drawn-bench.ts` flies the same code on a synthetic cave (six halls joined by a winding tunnel) on both hosts: a
way out of 599 blocks: the flood and six lines 0.33 to 0.52 s on the PC and 0.29 to 0.32 s on the test host, the proof's
18 simulations 5.6 to 7.5 s and 5.5 to 5.6 s; a hop of 473 blocks: 0.38 to 0.44 s and 0.32 s, its proof 2.8 to 3.8 s
and 2.3 s (three runs each; the PC with the replica's server running beside it). So the test host is as fast as the PC
or a fifth faster: cave_end's decision there takes about 3 to 3.7 s (an estimate), and the long hop's about 3.6 s (an
estimate). The decision at the far end of the cave went from 8.5 s to 3.4 s on the same host with the cells kept in
numbers and bytes.

**A drawn way in** (`scripts/cave-learned-entry-probe.ts --drawn --to <goal> --mode arrive --overs 89,94,99,104,109
--sides -25,0,25 --speeds 1.4,1.6`, the recordings withheld, the PC): the 30 arrivals of decision 0081 (the body in the
cruise, retargeted to the entry 320 blocks from its aim).

| goal | the decision | the line | standing within 2 of the goal | no go-around, no window missed | hits | from the retarget to standing | under the roof |
|---|---|---|---|---|---|---|---|
| cave_start | 1.3 s: a flood of 8 855 cells, 9 lines drawn, the second proven (45 simulated: the first stood 3 under the touchdown from its own state) | 52 blocks in the open, 60 under the roof coming down 15 | 30 of 30 (0.3 to 1.0 from it) | 30 of 30, none by way of a circle | 0 | 16.2 to 18.8 s (median 17.2) | 64 to 69 ticks |
| cave_start along the recording (decision 0081's table, flown again) | | | 30 of 30 | 30 of 30 | 0 | 14.6 to 18.7 s (median 15.5) | |
| cave_1 | 0.6 s: 8 836 cells, 5 lines, the first proven (39 simulated) | 52 in the open, 22 under the roof coming down 13 | 30 of 30 (0.1 to 1.2) | 30 of 30, none by way of a circle | 0 | 14.1 to 18.6 s (median 15.4) | 28 to 39 ticks |
| cave_3 | 0.6 s: 3 252 cells, 1 line, proven (42 simulated) | 52 in the open, 12 under the roof coming down 2 | 30 of 30 (0.0 to 0.9) | 30 of 30, every one by the circle beside the lead-in (35 to 45 over its start) | 0 | 17.0 to 23.9 s (median 22.4) | 26 to 28 ticks |

The drawn entry to cave_start takes 1.7 s more than the recorded one at the median and 0.1 s more at the most: the
recording dives at the mouth 25 to 42 degrees, the drawn line comes down 20 and 14 at a block a tick. Refused
(`--drawn --to <goal> --mode none --radius 400`): at every waypoint of the deep cave (cave_8, cave_10, cave_12, cave_15,
cave_18, cave_21, cave_end, cave_shortcut asked) the flood's one way to the sky is the bottom of the pit, and the line
has 2 to 11 blocks under open sky before its roof, or none on any heading, where the hand-over needs 44, in 0.2 to 0.3 s
with nothing simulated.

**What the cave allows a hop** (`scripts/cave-hop-probe.ts`): the legs between the owner's waypoints are 13 to 49 blocks
of line; 16 of the 22 are under 48 blocks, four more start in water and one under 2 of air: of the 22 only cave_start to
cave_1 is flown. Lines over several waypoints: two apart 9 of 21, four apart 11 of 19 (the rest are too short, start in
water or under 2 of air, or end in water). The line from cave_start to cave_end is proven as one: 548 blocks through the
passage the waypoints mark (it flies over the water of cave_4 to cave_7), never under open sky for more than a hole in
the roof.

**cave_start to cave_end** (`scripts/cave-hop-probe.ts --from cave_start --to cave_end --each --fuzz 60`, the recordings
withheld, the PC):

| | |
|---|---|
| the line | one line of 548 blocks through the passage the waypoints mark (465 cells of the flood), 51 from its lowest point to its highest; never out of the cave |
| the decision | 4.2 s: 0.9 s the flood (76 832 cells looked at) and 6 lines, 3.3 s the proof's 18 simulations of the first |
| the proof | standing within 0.9 of the goal at every burn, both mixes and with a first rocket that fires nothing |
| flown at the 13 burns from 9 to 21 | 13 of 13 standing by cave_end (0.1 to 0.9 from it), 0 hits of any kind, 19.1 to 21.1 s on 8 to 11 rockets, at most 3.6 off the line; the flier takes the body 362 to 397 ticks after the jump |
| flown share | all of it: the body leaves the ground on cave_start and stands again on cave_end |
| a burn of its own for every rocket | 60 of 60 standing within 2 of the goal with no hit |
| the way back, cave_end to cave_start | proven (the second line; the first met a block at a burn of 9): 545 blocks, 13 of 13, 20.4 to 22.3 s on 7 to 10 rockets, 40 of 40 with a burn of its own for every rocket |

**Every pair of the route** (`--pairs cave --skip 1,2,4`: each waypoint to the next, to the next but one, and to the one
four on; 62 pairs; a proven line flown at the 13 burns):

| pairs | proven | flown at 13 burns | why not |
|---|---|---|---|
| each waypoint to the next (22) | 1: cave_start to cave_1 (49 blocks) | 13 of 13 standing, 0 hits | 16 too short to fly (13 to 43 blocks of line, under 48); 4 start in water (cave_4 to cave_7: no place to stand); 1 starts under 2 of air (cave_9) |
| to the next but one (21) | 9: cave_start to cave_2 (78 blocks), cave_1 to cave_3, cave_10 to cave_12, cave_11 to cave_13, cave_12 to cave_14, cave_15 to cave_17, cave_16 to cave_18, cave_17 to cave_19, cave_18 to cave_20 (48 to 64) | 13 of 13 each, 0 hits, 2.4 to 7.9 s on 1 to 2 rockets | 4 too short (27 to 47); 4 start in water; 1 under 2 of air; cave_2 to cave_4 and cave_3 to cave_5 end in the water there; cave_8 to cave_10 (49 blocks up 26) hits a block in the flier's part, 31 blocks from its start |
| to the one four on (19) | 11: cave_start to cave_4 (131 blocks), cave_8 to cave_12 (109, up 26), cave_10 to cave_14, cave_11 to cave_15, cave_12 to cave_16, cave_13 to cave_17, cave_14 to cave_18, cave_15 to cave_19, cave_16 to cave_20, cave_17 to cave_21, cave_18 to cave_end (72 to 111) | 13 of 13 each, 0 hits, 3.3 to 5.7 s on 1 to 3 rockets | 4 start in water; 1 under 2 of air; cave_1 to cave_5 ends in water; cave_2 to cave_6 and cave_3 to cave_7 have no cell to stand in by the goal |
| longer | cave_start to cave_8 (234 blocks, 12.3 to 14.4 s), cave_3 to cave_8 (145), cave_8 to cave_end (323, 11.8 to 12.7 s), cave_shortcut to cave_end (397) | 13 of 13 each, 0 hits | |

A hop's decision takes 0.3 to 0.5 s for a line of 50 to 60 blocks and 0.6 to 0.9 s for 100 (the PC). Two of the lines
(cave_8 to cave_12, cave_8 to cave_end) come down short of the goal with no hit when their first rocket fires nothing
(the takeoff climbs 45 degrees there): flown all the same.

**On the replica** (bds-fly2, the PC; the box built from the fixture with
`FLY_CAVE_REUSE=surroundings FLY_CAVE_PART_CHARS=1500`, then `FLY_CAVE_REUSE=1 FLY_CAVE_STYLE=1`):

| | runs | arrived | seconds | what flew | damage |
|---|---|---|---|---|---|
| tripOut, `FLY_CAVE_EXIT=1`, no recordings: the drawn line | 3 and 3 (the final code) | 6 of 6 | 59.6, 64.4, 66.6 and 61.8, 59.6, 58.6 | one flight a run from cave_start: the route takeoff along the drawn line, left after 50 to 51 ticks on 2 rockets, at most 2.32 off it, no `roof` end. The decision 1.2 s (3.6 to 3.7 s with decision 0081's line): 0.1 s the flood (8 569 cells) and 12 lines, the rest one roll and the proof's 18 simulations | 0 |
| tripOut, `FLY_CAVE_EXIT=1` and `FLY_CAVE_LEARNED` | 3 | 3 | 60.5, 66.3, 61.9 | the recorded line, chosen first; nothing is drawn | 0 |
| tripOut, both off | 2 | 2 | 114.5, 116.3 | a walk of 12 blocks, a vertical takeoff | 0 |
| trip C, `FLY_CAVE_DRAWN_ENTRY=1`, no recordings | 3 | 2 | 90.7, 91.9; one not in 600 s | the drawn entry refused every run: `but the ground beside its lead-in keeps the cruise 93 over the line's start (a cliff beside it; over 60 there is no way down onto it): refused`. The replica's shell has a wall at the box's edge, and the only heading out of the mouth with 50 blocks of free air runs within 6 blocks of it; the fixture's own ground there is a hillside (30 of 30 offline). The flight lands by the mouth: the same trip with no entry at all (`FLY_CAVE_PLAIN=1`, 4 runs) takes 72.8, 71.7, 87.1 and 74.7 s. The run that did not arrive landed on another cell (23 from the goal, 31 over it) and its walk did not end in the 600 s the test allows | 2.2, 0 and 1 (the windows after the landing) |
| the same before the cliff test (the line proven, the cruise 100 over it) | 2 | 2 | 138.4, 145.7 | the window missed twice (`never on the lead-in`), a go-around, then the landing as without it | 0 and 6.8 |
| trip C, `FLY_CAVE_LEARNED FLY_CAVE_ENTRY=1 FLY_CAVE_DRAWN_ENTRY=1` | 6 | 6, standing 0.8 to 1.1 from the goal | 43.6 to 47.0 (median 45.9) | the recorded entry, chosen first: no go-around, 54 to 62 ticks from the last open sky (decision 0081: 45.1 to 46.8 s) | 0 |
| the round trip, no recordings (`FLY_CAVE_DRAWN_ENTRY=1 FLY_CAVE_EXIT=1`) | 3 | in 3, out 3 | in 75.1, 85.1, 83.7; out 63.6, 63.0, 63.2 | in: the entry refused as above, the landing by the mouth and the rest; out: along the drawn line | 0 |
| the round trip, `FLY_CAVE_LEARNED FLY_CAVE_ENTRY=1` (no `FLY_CAVE_EXIT`) | 3 | in 3, out 3 | in 45.4, 45.5, 45.6; out 55.7, 112.6, 115.3 | in: the recorded entry. Out: once along the recorded line; twice the three takes tried were refused from where the trip in left the body (`the way out ended off the line`; 1.1, 2.4 and 0.3 from where they left the ground) and it walked out | 0 |
| the round trip, `FLY_CAVE_LEARNED FLY_CAVE_ENTRY=1 FLY_CAVE_EXIT=1` (the gate's) | 3 | in 3, out 3 | in 45.3, 45.8, 46.4; out 60.1, 59.8, 115.4 | in: the recorded entry, no go-around, 52 to 59 ticks from the last open sky. Out: twice along the recorded line; once nothing was proven from where the body stood, three recorded takes and three drawn lines (`down before the exit (landed_off)`, `the way out ended off the line`), and it walked 155 blocks to a takeoff site | 0 |
| under one roof, cave_8 to cave_end, `flyCaveHop` on (`FLY_CAVE_ONLY=under FLY_CAVE_UNDER=cave_8,cave_end`) | 5 | 5, standing 0.1 to 0.6 from the goal | 15.9 to 17.0 | one flight a run, all of the way: a hop of 323 blocks of line, the flier's place after 214 to 231 ticks on 6 rockets. The decision 2.2 to 2.4 s | 0 |
| the same, `FLY_CAVE_HOP=0` | 2 | 2 | 98.4, 28.1 | the walk: it dug its way in the first run and walked through what it had dug in the second | 0 |
| under one roof, cave_start to cave_3, `flyCaveHop` on | 5 | 5, standing 0.1 to 0.6 from the goal | 6.8 to 7.6 | a hop of 92 blocks of line, the flier's place after 55 to 68 ticks on 1 to 2 rockets. The decision 0.7 to 0.9 s | 0 |
| the same, `FLY_CAVE_HOP=0` | 2 | 2 | 48.5, 48.4 | the walk (213 ticks of it in water) | 0 |
| under one roof, cave_start to cave_end, `flyCaveHop` on | 2 (150 s and 600 s allowed) | 0 | | no hop on the replica: `no way under the roof to the cell 0 0 0 from the goal's (41 776 cells looked at) -> no hop` in 0.6 s, then the walk, which was 43 and 23 blocks from the goal when the runs ended. The flood stops between cave_3 and cave_8: the server's water lies there where the fixture has air over its water cells. In the replica's own model offline (`scripts/cave-hop-probe.ts --replica`) the line is proven as on the fixture, 548 blocks | 3 and 3 |

So on a server: the drawn way out (6 of 6); hops of 92 and 323 blocks, 10 of 10: the first 7 times quicker than its
walk, the second 6 times quicker than a walk that digs its way and 1.7 times quicker than the walk through what was dug;
the recordings still chosen first.

**Where the walk after an entry ends.** After the entry's landing the trip walks to the goal's cell, and that walk ends
0 to 0.3 from the cell's centre. Where it ended 0.3 from it (the first take's lift-off 1.1 from the body) every way out
was refused from there, the recorded takes and, with `flyCaveExit`, the three drawn lines as well; the trip then walks
155 blocks to a takeoff site and takes 113 to 116 s where the line takes 56 to 64. Counted over the round trips with the
recordings on this replica: 4 of 10 on this decision's code (2 of 3 and 1 of 4 with no `flyCaveExit`, 1 of 3 with it),
1 of 7 on the base's code (the same refusal, 116.4 s); decision 0081's replica had none in 6. Offline in the replica's
model (`scripts/cave-exit-probe.ts --replica --paths <dir> --at <dx,dz>`, with and without `--takes`), from the cell's
centre and from three places 0.9 to 1.3 beside it, both codes give the same output at all four: older than this
decision, and the two rates are not told apart by 17 runs.

**Gates.** With `flyCaveEntry` and `flyCaveHop` off, the base's and this code's flights are the same tick for tick in six
offline comparisons (the route landings: the stacked platforms to the hand-over at 169 pairs of burns, 25 whole flights,
9 of the room 300 out, 3 of the hole; the learned exit from cave_start with its proof and 13 burns; the learned entry's
cases). Each gate alone (bds-fly3 for fly-route-land and fly-route, bds-fly2 for the rest): fly-route-land 6 runs in a
row exit 0 (7 of 7 each, 463 to 497 s a run); fly-route exit 0 (3 of 3); fly-walk 4 of 4; fly-land exit 1, 4 of 5
(`!fly stop in the air (a ground target 300 blocks out)` timed out waiting for its reply; the base's code the same right
after); fly-course (its own `FLY_AREA`) exit 0, 1, 1, 1 in 4 runs, 7 of 8 in the three, `rings` each time (the base's code 0, 1, 0 the same way; the
rings are flown by the test's own driver, `route/live.ts`, which nothing here changes); fly-cave trip C with
`FLY_CAVE_ENTRY=1` 6 of 6, the round trip exit 0 three times (in 10 of 10, out 10 of 10 arrived, 6 along the recorded line
and 4 on foot), tripOut along the drawn line 6 of 6; `pnpm lint` exit 0; the unit suite on the test host
(`node scripts/mac-run.mjs --name f9e -- pnpm -r test`) exit 0 (2 531 passed, 1 skipped, 95.5 s), then exit 1, 0, 0 (the
one failure, the walk's timing:
`nav-worker.test.ts > planner worker: a real worker thread > the navigator walks the interim answer, splices in the final one, and plannerThreads 0 plans in-thread`),
then three more exit 0.

**On the Realm, the first deployment** (the live kit): the drawn way in flew 3 of 3 (48 to 50 s, no damage) and
cave_start's drawn way out still flew; the drawn way out of the deep cave found no way (`1 of 3 in 204 s`), the hop from
cave_start found none (the trip flew out and over the top, 4.3 and 6.8 damage right after the exit in two of three runs:
the climb's curve to a near goal under a burn the proof never flew), and five hop flights from cave_end's side lost their
line under the roof and cost 2.8 to 5.7 health each (6.7 and 8 damage in the series).

## Open points

- **The proof's burns are one length for all the rockets of a flight, and two mixes.** A line of five to eleven rockets
  flies with as many lengths. The probes fly that (719 of 720 over the 18 exits, 60 of 60 and 40 of 40 on the long hop
  and its way back); the proof does not, and six more simulations a line would not find one flight in seven hundred.
- **A bend with no rocket burning.** The speeds know a top and a tight corner; a wide bend that climbs, come to under a
  line's height at a burn's speed, is where the one failure was. A hop whose last 44 blocks hold a right-angle bend in a
  passage 9 wide is refused (the unit test's first geometry).
- **A hop has a least length** (48 blocks, 65 with crafted rockets) because nothing shortens a burn. Legs under that are
  walked; a rocket that could be cut short (the slot switch of the catalogue, unmeasured) would fly them.
- **The start under 2 of air** (cave_9): no line. A walk of a few cells to a place with 3 of air is not looked for.
- **The shortcut.** Not taken: its last piece is a slot one to three cells wide, and a touchdown by the pit's bottom ends
  in its water.
- **A way in is refused where the cruise cannot come down to it** (`DRAW_IN_AIM_OVER`). The replica has such a cliff;
  other headings out of that mouth run along the hillside within 3 blocks of the window and their proofs' states start on
  it: no line on the replica.
- **The way in's heading is the ground's choice, not the flight's.**
- **The hop is asked by `!goto`** and again by a watched walk; `!fly <waypoint>` and the corridor trips do not ask it.
- **With `flyCaveHop` on any two places under one roof more than 48 blocks apart may be flown between.** Every such walk
  first asks, and a watched walk asks again every `flyRecheckBlocks`: a flood of up to 150 000 cells in one piece (0.1 to
  1.3 s) each time.
- **A way out from where the walk after an entry ended** is refused when that is 0.3 from the cell's centre. A step to
  the cell's centre, or to where a take left the ground, before the proof is not built.
- **The decision's times are the PC's**; the test host's are an estimate from a synthetic cave. A hop's flood and lines
  are not sliced: the body stands while they run (0.9 s for the long line).
- **Duplication left.** The probes' world set-up is in `cave-probe-world.ts` for the new probe; the three older probes
  keep their own copies. The new unit tests have their own rig.

## Measured: crafted rockets and pieces

**The cell 116 blocks along** (the first lost hop on the Realm). The two exports of the world cache (before and after the
series) differ in 399 of 9.8 million cells, none near any place a flight was lost. The flood of the way out from cave_end
counted 12 650 cells on the Realm, which on the fixture is every cell within the flood's own 128 blocks: the live model
reached nine chunks or more (the bot asks for ten), and the corner lies well inside that; the proof flew the line past it
with its berth. At every loss the server's correction just before moved the model's body 1.1 to 1.3 blocks; six ticks
later the two were 3.8 to 7.8 blocks apart, the server's body stopped. In the flights that arrived the same pairs of
corrections are there (up to 6.1 blocks), and twice the server's body stood still in mid air with no wall near and no
damage, 22 ticks after a rocket (the follower asked for its next rocket for `the body at 0.24 a tick` and
`at 0.10 a tick`).

| | burn (ticks) | where from |
|---|---|---|
| the script API's rocket (no flight duration) | 9 to 21 | decision 0056, BDS, n 175 |
| a crafted rocket (paper and one gunpowder, flight duration 1) | 21 to 30 measured, mean 25.6 (n 55); taken as 19 to 31 | BDS (bds-fly2), `FLY_ENV=burn FLY_ROCKETS=crafted` |
| the owner's own recorded takeoffs out of the cave | a rocket's speed (1.55 to 1.7 a tick) held for 22 to 33 ticks in 7 of 7 | the recordings' positions |
| the bot on the Realm | cave_start's way out on 1 rocket in 5 of 5 flights, where the replica's plain rockets need 2 | the Realm's logs |

The hop cave_8 to cave_end (323 blocks) on the replica with crafted rockets, 5 runs a side:

| | flown whole, standing by the goal | lost the line | damage | seconds |
|---|---|---|---|---|
| plain rockets (the table above) | 5 of 5 (0.1 to 0.6 from it) | 0 | 0 | 15.9 to 17.0 |
| crafted rockets, the bot taking them for plain ones (`FLY_CAVE_PLAIN_BURN=1`) | 0 of 5: two ended 5.7 and 6.0 from the goal, three lost the line (`no look clears the solid ahead 163 blocks along the line (braked to 0.17 a tick)`, `ended (lost)`), two of those not there in 120 s | 3 | 4.2, 3, 2 in three runs | 11.5 to 33.7 |
| crafted rockets, the kit's burn, two series | 8 of 10 (0.1 to 0.8 from it), 4 rockets where the plain ones take 6 | 2: off the line 46 and 54 blocks along it in the first burn's climb, braked, down with no hit; the trip went on (a second hop; the walk) | 0 in the flights; 1.3 on one walk through water | 16.4 to 17.7; the two others 51.6 and 57.9 |

Every run of the middle row has `rocket 2 asked for 37 blocks along it, 28 ticks off the ground (the body at 0.24 a tick
...)`: the Realm's own line.

**As the bot, on two layers** (`scripts/cave-under-probe.ts`, the wide fixture as the cache, the live model 9 chunks,
crafted rockets 19 to 31, the PC, warm unless said):

- The block the live layer alone has (`--hop cave_end,cave_start --block n`: a 3 x 3 x 3 lump set in the live layer on
  the cache's way, n cells along it): at 20 (inside the first burn), 116 (the Realm's place), 200 (a bend, beyond the
  first decision's live model) and 440 (before the last flier's place): the trip arrives every time, in 4 pieces, every
  flight at 13 burns standing within 2 of its cell, 0 hits over 0.15 a tick.
- The hop's flood from cave_start: its cap (150 001 cells) on the Realm with no way found, the wide fixture the same
  (150 004); with the thick roof 50 529 cells and 0.35 to 0.6 s.

| | pieces | blocks flown | flight | deciding in all | every flight at 13 burns |
|---|---|---|---|---|---|
| cave_start to cave_end | 3 (91, 131 and 337 blocks of line) | 559 | 22.9 to 24.4 s | 4.2 s (0.9, 1.0, 2.3) | standing within 2 of its cell, 0 hard hits |
| cave_end to cave_start | 4 (137, 213, 126, 91) | 567 | 22.2 to 26.0 s | 4.7 s (1.1, 1.7, 1.0, 0.8) | the same |
| either, cold (nothing live) | 0 | | | 0.3 s | the way is found on the cache (466 and 464 cells) and nothing is flown |

One line of 548 blocks is flown only where the whole way lies in the live model, which the nine chunks round cave_start
do not hold. Every pair of the route (`--pairs cave --skip 1,2,4`, one decision each; a crafted rocket's least line is 65
blocks): each waypoint to the next 0 of 22 (17 too short: 13 to 49 blocks; 4 with no place to stand at the start; 1
under 2 of air); to the next but one 2 of 21 (cave_start to cave_2, 78 blocks; cave_2 to cave_4, 67; 14 too short: 27 to
64); to the one four on 11 of 19 (72 to 131 blocks, 3.4 to 7.7 s; 1 not proven, 2 with no cell to stand in by the goal).
13 of 62, where the plain rockets had 21.

The way out (`--exit all`, the 19 roofed waypoints a body can stand at; the Realm's flood had stopped at `DRAW_RADIUS`
with every cell of the live model looked at):

| waypoint | how | open sky after (flight) | deciding in all |
|---|---|---|---|
| cave_1, cave_3, cave_start, cave_shortcut | the drawn way out | 0.8 to 2.5 s | 0.3 to 0.7 s |
| cave_8, cave_10 | the drawn way out | 3.4 to 6.0 s | 1.2 to 1.5 s |
| cave_11 to cave_16 | one piece, then the drawn way out | 7.2 to 12.0 s | 1.9 to 2.8 s |
| cave_17 to cave_20 | the drawn way out | 11.3 to 15.3 s | 2.7 to 4.1 s |
| cave_21, cave_end | two pieces, then the drawn way out | 15.8 to 18.6 s | 3.8 s |
| cave_9 | none: 2 of air over the start | | |

18 of 19 out, every flight of every piece at 13 burns clean. No single decision took over 2.3 s; the longest sum is 4.1
s. Cold (cave_start, cave_end, cave_10): no way out is flown with nothing live (0.04 to 0.14 s).

**On the replica** (bds-fly2; `FLY_ROCKETS=crafted`: the kit's rockets crafted by the bot; `FLY_CAVE_PLAIN_BURN=1`: taken
for plain ones; `FLY_CAVE_OUT_FROM=<waypoint>`: the trip out begins there):

| | runs | arrived | seconds | what flew | damage |
|---|---|---|---|---|---|
| crafted rockets, cave_8 to cave_end, `flyCaveHop` on (two series) | 10 | 10 | 16.4 to 17.7 (8 runs); 51.6, 57.9 | 8 flown whole on 4 rockets, standing 0.1 to 0.8 from the goal, the decision 2.1 to 3.1 s; 2 left the line in the first burn, came down with no hit and went on | 0; 1.3 on one walk |
| crafted, cave_start to cave_3 | 3 | 3 | 7.6, 9.9, 7.6 | one flight of 92 blocks on 1 rocket (2 with plain ones), standing 0.3, 3.3 and 0.5 from the goal (the second stood in the water beside it) | 0 |
| crafted, tripOut, `FLY_CAVE_EXIT=1`, no recordings | 3 | 3 | 63.4, 65.9, 66.4 | the drawn way out from cave_start, 5 rockets a trip | 0 |
| crafted, tripOut from cave_end and from cave_10 | 2 and 2 | 0 and 1 (107.7 s) | 420 s allowed | the replica's box holds no way out from either (`0 drawn ways out ...; no way under the roof to the open sky (..., within 448)`; `no way under the roof to the open sky in the world cache either`): the server's water closes the pit's bottom. The trips walked; twice the flight after a vertical takeoff came down on the box's rim after 90 ticks and the walk fell down the replica's cliff (the box stands 230 blocks over its flat world) | a death in 2 of the 4 runs (falls on the walk), 3.4 in a third |
| plain rockets, cave_8 to cave_end, `flyCaveHop` on | 3 | 3 | 16.2, 16.6, 17.0 | one flight on 6 rockets, standing 0.0 to 0.9 from the goal | 0 |
| plain, tripOut, `FLY_CAVE_EXIT=1`, no recordings | 3 | 3 | 64.3, 65.2, 65.4 | the drawn way out (before: 58.6 to 66.6) | 0 |
| plain, trip C, `FLY_CAVE_LEARNED FLY_CAVE_ENTRY=1` | 3 | 3 | 45.1, 45.2, 45.6 | the recorded entry, no go-around (before: 43.6 to 47.0) | 0 |
| plain, the round trip, `FLY_CAVE_LEARNED FLY_CAVE_ENTRY=1 FLY_CAVE_EXIT=1` | 3 | in 3, out 3 | in 45.0, 45.6, 46.7; out 59.9, 60.5, 63.1 | in: the recorded entry; out: twice the recorded line, once the drawn one; none on foot | 0 |

Not on a server: the pieces (the replica's water cuts the long ways) and the wait for the live model.

**Gates.** Against the code before (the same flights on both with the plain rocket, the outputs compared with the
milliseconds taken out): the route landings, the learned exit and entry, the drawn exit from cave_start, the drawn exits
from cave_end and cave_10 at radius 400, and the drawn entry's 30 arrivals: the same output in all seven. The two hops:
the same line and flights; the flood looked at 65 389 cells before, 50 503 now (the thick roof). Each gate alone (plain
rockets): fly-route-land (bds-fly3) 6 runs exit 0 (7 of 7 each, 450 to 506 s a run); fly-route exit 0 (3 of 3); fly-walk
4 of 4; fly-cave trip C, the round trip and tripOut exit 0 each; `pnpm lint` exit 0; the unit suite on the test host
exit 0 three times in a row (2 539 passed, 1 skipped, 83 to 85 s), and three more.

**On the Realm** (the live kit; every decision's line says `rockets that burn 19 to 31 (flight duration 1) ticks`):

| series | result |
|---|---|
| `!test goto home from cave_end 3` (no recordings) | 3 of 3, 79, 79 and 76 s, damage 0 (before: 1 of 3 in 204 s). Runs 2 and 3: the live model held the whole way, the drawn way out flown as one line of 413 blocks to open sky (299 and 314 ticks, 5 rockets, at most 2.09 and 2.66 off it), up out of the pit and home. Run 1: 8 chunks still missing after the wait, a piece of 78 blocks proven, and not flown (a chore's walk moved the body 6 blocks on and 4 up during the 4.5 s decision; `DRAWN_START_OFF` since); the walk found a takeoff site |
| `!test goto home from cave_start 3`, `flyLearned off`, a teleport before each | 3 of 3 along the drawn line, 62, 60 and 61 s (55 and 57 s before): out after 47 to 55 ticks on 1 to 2 rockets, at most 2.39 off it. The wait for the live model took 3.2 s in two runs (45 and 46 of 121 chunks missing, 8 still missing at its end) |
| `!test goto cave_end from cave_start 3`, `flyCaveHop on` | 3 of 3 under the roof, 53, 30 and 32 s, damage 0 (before: no hop, out and over the top, 4.3 and 6.8 damage). Two flights a trip: a piece of 298 blocks (the live model ended 267 cells along the way of 466), 2 s of standing, the rest as one hop of 250. In the 53 s run the elytra reached its wear limit after the first piece (219 blocks) and the rest was walked |
| `!test goto cave_start from cave_end 3`, `flyCaveHop on` | 3 of 3 under the roof, 31, 34 and 33 s, damage 0 (before: five lost lines, 6.7 and 8 damage). Once the whole way as one hop of 545 blocks (391 ticks, 6 rockets, at most 1.71 off it); twice a piece of 117 blocks and a hop of 434 |
| all the hops and pieces of the two series | 10 flights, every one standing 0.06 to 0.94 from its cell, at most 3.75 off its line, no line lost, no damage |
| `!test cavestart` from home, the recordings on (5 runs) | 5 of 5 along the recorded entry with no go-around, 44 to 53 s, damage 0 |
| `!test cavestart 3` from home, `flyLearnedEntry off`, `flyCaveEntry on` | 3 of 3 along the drawn entry, 48, 51 and 51 s, damage 0, standing 0.9 to 1.0 from the goal |
| `!test goto home from cave_start`, the recordings on (5 runs, two with `flyCaveEntry on`) | 4 of 5 (58 to 63 s) along the recorded line; in one the flight landed and the walk home was refused by the walking rules with a hostile near. With `flyCaveEntry on` the home's room gives `no drawn entry: the landing as without it` |

The live model on the Realm reaches farther than nine chunks at times (the whole 545 blocks from cave_end once) and less
at others (a piece of 117 from the same place): the pieces make both arrive. `flyCaveEntry` and `flyCaveHop` are on there
since.

## Open points: crafted rockets and pieces

- The burn's range for a crafted rocket is 21 to 30 measured on BDS (n 55) and taken as 19 to 31; flight durations 2 and
  3 are taken as ten ticks more a step and were not measured.
- In the open the longer burn is modelled only with `flyKitBurn` (decision 0083). On the Realm the climb from home towards
  cave_start topped at 151 to 196 for the same trip, and the flights that topped over 190 took 51 to 53 s against 44 to
  48.
- Two of ten crafted flights of the 323-block hop left their line in the first burn's climb on the replica (46 and 54
  blocks along it, 4.6 and 5.6 off it), where the proof's thirteen burns keep within 2. Braked and down with no hit. The
  simulation's follower knows a burn's end two ticks late, the real one three ticks and the round trip late (the rocket
  lag rules of the addendum 2).
- With `flyKitBurn` off the climb, the cruise and the route tracker's plans (`route/types.ts BURN`) think in 9 to 21: a
  route landing or a searched route takeoff with crafted rockets is planned and proven on burns ten ticks short. The gates
  fly the plain rocket (`FLY_ROCKETS=crafted` flies a player's).
- The live model's reach is modelled as the chunks within nine of the body. The Realm's number is nine or more.
- A piece ends on a floor: over the flooded stretch of this cave a piece has none for 200 cells of the way; with the live
  model under nine chunks wide the trip would stop before it and walk.
- The trip after no hop still flies out and over to a near goal under a roof (its proof now flies the real burn). Not
  built: hold the exit's line until the body is over the terrain, or no flight at all for a goal under a roof that near
  when no hop is proven.
- The inventory model has a crafted item without its NBT until the server sends the slot again: the bot would take
  rockets it crafted itself for plain ones until then.
- A way out from where the walk after an entry ended is as it was.

## Measured: the hop asked from a walk

On the Realm between the cave's two end waypoints, 108 blocks apart in a straight line and 545 blocks of passage (a
`!goto` each way, by day, 6 runs a direction, one more by night), before these rules:

| direction | arrived | seconds | flown |
|---|---|---|---|
| cave_start to cave_end | 6 of 6 | 29, 30, 30, 31, 31, 31 | 100 % in every run |
| cave_end to cave_start | 6 of 6 | 112, 46, 52, 31, 36, 33 | 37 to 100 % |
| the same by night | 1 of 1 | 225, with 16 damage from a witch met on the walk | 29 % |

Three answers came for a place the body had left (3.4, 7.7 and 20.7 blocks behind it): a chore's walk, the guard's fight
with a witch, and a walk another process began after a piece had landed. The decisions took 1.2 to 4.2 s there (0.3 to
0.9 s of them the flood), once 12.4 s. Two of about twenty hop flights lost their line (`flight: ended (roof)`): one of
545 blocks after 200 ticks, 286 blocks along and 5.47 off its line; one of 117 blocks after 41 ticks, 48 blocks along.
After the answer thrown away in the fight, the trip walked 631 blocks with no further question (167 s of the 225). The
Realm's walks: 71 blocks in 417 ticks, 46 in 264, 49 in 246 (0.18 blocks a tick).

**Stale answers offline** (`scripts/cave-hop-walk-probe.ts --hop <a>,<b> --walk 60`, the fixture of the date as the
cache, the live model the chunks within 9 of the body, crafted rockets; the places are the floors under the way, evenly
along it; the bot's host takes about three times as long as this PC):

| direction | places | answers given to the walking body | of them for a place the body had left | by how far |
|---|---|---|---|---|
| cave_end to cave_start | 43 | 38 | 38 | 3 to 19 blocks |
| cave_start to cave_end | 34 | 33 | 33 | 3 to 13 blocks |

Held and asked once: 0 of 38 and 0 of 34.

**The lost line** (`cave-hop-walk-probe.ts --hop cave_end,cave_start --live 40`): the decision offline is the Realm's
line for line (50 493 cells looked at; hop 1 of 553 blocks `ended roof ... after 119 ticks: refused`; hop 2 of 545 blocks
proven, 410 ticks at the nominal burn on 6 rockets); the nominal flight asks for its rockets at 80, 160 and 229 blocks
after 58, 113 and 159 ticks (the Realm's 75, 156 and 230 after 56, 110 and 159). The proven line flown with a burn of its
own for every rocket and its end seen 2 ticks late: 60 of 60 from where it was proven; 718 of 720 from 0.3, 0.6 and 1.0
blocks beside that, four sides each (one touched a block at its touchdown, one came down 4 blocks before it). With every
end seen L ticks late (60 flights a cell; the longer lines end `roof`, the piece of 91 blocks `landed_off`):

| line | L 3 | L 4 | L 5 | L 6 | L 7 |
|---|---|---|---|---|---|
| cave_end, the whole way (545 blocks) | 60 of 60 | 60 | 60 | 52 | 45 |
| cave_start, the whole way (548) | 60 of 60 | 60 | 55 | 49 | 42 |
| cave_end, the first piece (137) | 60 of 60 | 60 | 53 | 45 | 39 |
| cave_start, the first piece (91) | 60 of 60 | 59 | 48 | 42 | 43 |
| not standing by the touchdown, of 240 | 0 | 1 | 24 | 52 | 71 |

Seen 6 ticks late, offline: `route takeoff: the drawn line hop 2 lost after 197 ticks (no look clears the solid ahead 284
blocks along the line (braked to 0.21 a tick); 286 of 545 blocks along it, at most 5.21 off it, steered 31 ticks, 8 ticks
with no clear look)`; on the Realm: `lost after 200 ticks (no look clears the solid ahead 282 blocks along the line
(braked to 0.17 a tick); 286 of 545 blocks along it, at most 5.47 off it, steered 26 ticks, 9 ticks with no clear
look)`. The Realm's log has `the rocket used at tick 80 fired nothing (no rocket entity in 5 ticks)`, then `a rocket
entity 6 ticks after the use at tick 80 that was written off ...: that rocket did fire`. On a local server an entity
comes 1 tick after its use, 2 at times (the replica, 80 rockets: 1 tick 50 times, 2 ticks 30 times; from the use to the
removal 22 to 33 ticks). Of the four lines the 8 late flights refuse the two pieces from 5 ticks on, the line from
cave_end from 6 and the one from cave_start at 7 (at 6 it loses 11 flights of 60 and the eight happen to stand).

**The touchdown that counted a fall.** With the body held, two of the first nine hops from cave_end to cave_8 on the
replica killed the bot at the touchdown (`died (death 1, cause death.fell.accident.generic)`, `health 20 -> 0 (fall)`,
standing 1.3 from the goal and a block under it, `touchdown vy -0.555`). The hop's line falls 26 blocks to its touchdown
at a block a tick; the floor came three ticks after the brake began; 22 and 23 damage counted. In the seven that lived
the sink at the touchdown was 0.27 to 0.45 and the count 1. Of 43 simulated flights of that line (13 burns, 30 with a
burn of its own for every rocket) 8 landed with 20 to 25 damage, standing within 2 of the goal. With the sink rule the
same 43: 0 hurt, standing 0.0 to 0.5 from the goal on its own floor (0.5 to 1.7 beside it before, 35 of the 43 a block
under it).

**Both directions offline** (`cave-hop-walk-probe.ts --walk 60`: the hop asked from 43 and 34 floors under the way, the
flooded stretch has none; the live model 9 chunks, crafted rockets, every flight with a burn of its own for every rocket
and its end seen late as the column says). Before: asked from the walking body, the walk stopped where the body is by the
answer (0.18 blocks a tick for the decision's own time), asked again from there. After: the walk asks whether a hop may
be there, stops, the hop is decided once, standing, its proof with the lag the bot would have measured.

| a burn's end seen | direction | | decisions | no hop proven | hops flown | standing by the touchdown | ended on a roof | hurt by a counted fall |
|---|---|---|---|---|---|---|---|---|
| 2 to 3 ticks late (a local server; the proof takes 3) | cave_end to cave_start | before | 81 | 8 of 43 places | 35 | 35 | 0 | 0 |
| | | after | 38 | 5 | 38 | 38 | 0 | 0 |
| | cave_start to cave_end | before | 67 | 2 of 34 | 32 | 32 | 0 | 0 |
| | | after | 34 | 1 | 33 | 33 | 0 | 0 |
| 2 to 3, and 6 for one rocket in 20 (the proof takes 3) | cave_end to cave_start | before | 81 | 7 | 36 | 36 | 0 | 0 |
| | | after | 38 | 5 | 38 | 38 | 0 | 0 |
| | cave_start to cave_end | before | 67 | 2 | 32 | 32 | 0 | 0 |
| | | after | 34 | 1 | 33 | 32 | 1, 98 blocks short | 0 |
| 2 to 6 for every rocket (the proof takes 6) | cave_end to cave_start | before | 81 | 7 | 36 | 35 | 1, 50 blocks short | 0 |
| | | after | 38 | 26 | 17 | 17 | 0 | 0 |
| | cave_start to cave_end | before | 67 | 2 | 32 | 31 | 1, 95 blocks short | 0 |
| | | after | 34 | 9 | 25 | 25 | 0 | 0 |

A decision took 0.8 to 5.4 s on this PC with the six runs side by side (a median of 1.8 to 2.3 s); with the late flights
up to 8.5 s, a median of 2.6 to 3.4 s. The flights take 69 to 341 ticks before and 72 to 338 after (medians 130 to 138
and 123 to 152). No flight of these two directions lands with a fall counted. The earlier tables of this decision on the
fresh fixture (`scripts/cave-under-probe.ts`, `--before-f22` for the first): cave_end to cave_start in 4 pieces and
cave_start to cave_end in 3, every flight at 13 burns standing by its cell, both times (22.2 to 26.0 s of flight before,
22.5 to 26.6 after); every pair of the route 13 of 62 flown both times (2 of 114 lines of the output differ: one flight
1.1 s longer); the way out from 18 of the 19 roofed waypoints both times (the pieces of 8 of them 0.1 to 0.9 s longer:
the sink held on their last blocks).

**On the replica** (bds-fly2, `FLY_CAVE_ONLY=hopwalk FLY_ROCKETS=crafted`, peaceful, by day, 10 runs a direction). The
box rebuilt from the fresh fixture cut to the replica's box (`scripts/cave-crop.ts`; 2 993 of its 9.8 million cells differ
from the earlier fixture; `FLY_CAVE_REUSE=surroundings`, 35 s); the wide box is not built (the truth pack's ticking areas
for it did not load: `the ticking area ... did not load in 600 ticks`). The pair flown is cave_end and cave_8, a hop of
316 to 325 blocks of line over the same top and down the same fall. Each run: an older `!goto` walking the body towards
the next waypoint, and a second later the trip's own `!goto`.

| | direction | arrived | seconds | flown | answers not flown (the body had left their place) | flights ended on a roof | deaths |
|---|---|---|---|---|---|---|---|
| before (`FLY_HOP_BEFORE=1`) | cave_end to cave_8 | 10 of 10 | 25.2 to 26.1 | 0 % | 10 | 0 flights | 0 |
| | cave_8 to cave_end | 10 of 10 | 27.5 to 28.9 | 0 % | 9, and one decision from a body in mid stride that proved nothing | 0 flights | 0 |
| after | cave_end to cave_8 | 10 of 10 | 17.5 to 19.1 | 98 to 99 % | 0 | 0 of 10 | 0 |
| | cave_8 to cave_end | 10 of 10 | 16.9 to 18.4 | 99 % | 0 | 0 of 10 | 0 |

Before, the body was 5.2 to 8.3 blocks from its proof when the answer came (decisions of 2.2 to 3.9 s): the walk between
the two is 100 to 109 blocks through what earlier runs dug, where the line is 316, so the walk costs 8 s more than the
hop (on the Realm the same passage is 545 blocks on foot). After: `process: stand started (was goto)` in 20 of 20, one
decision of 2.5 to 4.4 s, one flight on 4 rockets, standing 0.1 to 0.7 from the goal at a sink of 0.13 to 0.17 a tick, at
most 1.4 to 3.6 off its line. Before the sink rule the hop from cave_end to cave_8 flown 9 times from the held body: 7
arrived (17.5 to 18.7 s, touchdowns at a sink of 0.27 to 0.45 a tick, standing 0.9 to 1.5 from the goal and a block under
it) and 2 died at the touchdown (`death.fell.accident.generic`, a sink of 0.53 and 0.56).

**A link a round trip away** (`scripts/udp-lag.ts --ms 75`: every datagram held 75 ms each way, a round trip of 3 ticks;
the bot's `FLY_BDS_PORT` is the relay's):

| | direction | runs | arrived | what flew | lines lost | damage | seconds |
|---|---|---|---|---|---|---|---|
| these rules | cave_end to cave_8 | 10 | 10 | the first trip, before any rocket was measured: flown whole (19.0 s; its 4 entities came 5, 5, 4 and 4 ticks after their uses, so `a burn's end is taken as seen 6 ticks late`); the 9 after it: every line refused (`with it seen 6 ticks late, as this connection's rockets are, and burns of 29, 27, 29, 22 ticks: ended roof 11.3 from the goal and 10.0 over it`), walked | 0 | 0 | 26.6 to 28.8 walked |
| | cave_8 to cave_end | 9 | 9 | refused, walked | 0 | 0 | 28.1 to 34.8 |
| the late flights off (`FLY_HOP_LATE=0`) | cave_end to cave_8 | 8 | 8 | 6 flown whole (18.3 to 19.0 s); 1 lost its line half way (157 of 316 blocks along, `no look clears the solid ahead`; its two rockets went 32 and 36 ticks after their uses), walked 24 blocks and flew the rest; 1 lost it at the takeoff: three rockets in a row written off as fired nothing (their entities came after the 5 ticks the hand waits) while the server burned them | 2 of 8 | 3 and 11.5 | 39.2 and 20.8 for those two |
| | cave_8 to cave_end | 8 | 8 | 8 of 8 lost at the takeoff after 8 ticks with no rocket fired (the server's glide is confirmed a round trip late, and no rocket goes before it), down where they stood, walked | 8 of 8 | 0 | 32.6 to 33.7 |

On such a link the rocket entities come 4 to 5 ticks after their uses (n 34), a burn is seen to last 26 to 37 ticks from
its use, and 10 of 16 flights of the unguarded hop lost their line. Behind the relay the model's body was a median of
0.55 blocks from the server's at the corrections in the air (n 49), against 0.04 on the local server (n 82); 0.2 to 0.8
blocks after each burn, 0.02 to 0.05 on the local server. The Realm's own lines are a local server's
(`the server's glide confirmed at tick 4`, the first rocket at tick 6, on both), so its usual lag is taken to be 3 and its late rockets the odd
one.

**Gates** (by exit code, the e2e on the PC's servers one suite at a time): `pnpm lint` exit 0; the unit suite on the PC
exit 0 in its first run (3 847 passed, 4 skipped), exit 1 in four runs later beside other suites, on timing cases only
(astar's wall-clock cases; a coarse, a nav-offpath and a nav-sim case once each; those four files alone exit 0, 57 of 57);
the unit suite on the test host exit 0 three times (3 848 passed, 3 skipped); `fly-hop-walk.test.ts` with the private
fixture (`F22_CAVE_DIR`) exit 0 (20 of 20; without it 19 and one skipped); the replica case (`FLY_CAVE_ONLY=hopwalk`,
`FLY_ROCKETS=crafted`) three runs of three trips a direction exit 0 each (18 of 18 arrived in 16.6 to 18.3 s, the body held
before every decision, no answer thrown away, no flight ended on a roof, no damage); fly-cave exit 0 (8 of 8; three cases
behind their own switches skipped); fly-route-land 7 of 7; fly-walk 2 of 2; fly-land 5 of 5; fly-wear 9 of 9 (1 skipped);
fly-open exit 1 once, then exit 0 three times (3 of 3 each): the red run's first flight of 650 blocks over flat ground
came down in its flare 4.2 blocks from its landing's centre (`ended (landed_off)`, no damage, no go-around) where the case
asks for 3; an open flight flies nothing of these rules (a flare 4.7 off is on record from decision 0086's gates,
fly-route-land 6 of 7, the next run 7 of 7; 6 of 7 flights within 3 blocks in the red run, 27 of 27 in the three green).

## Open points: the hop asked from a walk

- **How late the Realm's rockets are seen is not known.** One entity 6 ticks after its use is in its log; the rule takes
  the lag nine rockets in ten keep within. At 3 (a local server) nothing changes for the proofs; from 5 on most hops of
  this cave are refused and walked. The `flight: rocket lag` line says it: K is 2 on a local server.
- **A burn's end seen late is flown no better than before**: the proof refuses the lines it loses and the trip asks again
  after one it lost. Rockets timed so that no burn ends at a top, and the loop taking back as many boosted ticks as the
  lag it measures, are not built.
- **The proof's late flights are eight.** A line that loses one flight in five passes them one time in six (the line from
  cave_start at 6 ticks does).
- **A walk is stopped for a hop that may then be refused** (5 of 43 and 1 of 34 places offline; on a link with a lag of
  6, 26 and 9): at most every 20 s (`RECHECK_SEARCH_MS`) and not within 16 blocks of that place for 5 minutes. On a link
  where the lag refuses most lines that is a walk with a stop every 20 s; nothing remembers that the refusal was the
  link's and not the place's.
- **At a round trip of 3 ticks more than the late end fails** (the relay): the takeoff's rocket waits for the server's
  glide, confirmed a round trip late, and the body is down again before it (8 of 8 from one of the two places); the
  rocket hand writes a rocket off when its entity has not come in 5 ticks, where the entities come after 4 to 5 (three
  written off in a row at one takeoff while the server burned them: 11.5 damage). Neither is changed: the proof refuses
  the hops there.
- **The first decision right after a teleport** proved nothing in 3 of 6 runs on the Realm (`still in the entry after 320
  ticks` for three lines of 116 blocks, the live model ending 116 cells along the way). Offline the same piece is proven
  from 25 of 25 places in the start's cell with the live model a disc of chunks: what the live model held 1.3 s after the
  teleport is not that disc, and was not looked into.
- **A lost line with a contact** (the brake met a block: 1 of the offline flights) is walked on from.
- **The replica flies cave_end and cave_8, not the Realm's pair** (its water), and its walk between them is a third of the
  hop's line: its seconds understate what the hop saves.
- **Only a flight under a roof is decided standing.** A takeoff in the open is also proven from where the body stood when
  the decision began; nothing was seen to walk it away there.
- **The walk beside windows** (`wayWalk`) follows the process that has the body when its walk is asked for: not changed.
- **The sink rule is a hop's.** A way in along a recording or a drawn line is flown as it was.
- **The wide box is not built on a server**: the replica holds the fresh cave only inside the old box.
