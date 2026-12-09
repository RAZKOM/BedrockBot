# Drawn lines and learned paths: how it works

How the bot flies under a roof along a line nobody recorded: the way out of a cave drawn from the world, the way in
drawn the same way and reversed, and the hop between two places under one roof; how such a flight is decided (standing,
on the live model, with the burn of the rockets at hand and the lag of the connection's rockets), and how the owner
records a path with `!learn`. Two fixes found with the same offline tool live here too: the route landing's hand-over
and the way down onto a learned entry's lead-in. The user guide is [../flight.md](../flight.md); the hub of the
developer files is [flight.md](flight.md); cave flight and the cave benchmark are in [flight-caves.md](flight-caves.md);
the recorded ways out and in (the follower, the entry's flier, their proofs) are in
[flight-cave-learning.md](flight-cave-learning.md). Decisions: [0081](../decisions/0081-drawn-lines.md) (the drawn way
out, the hand-over, the lead-in), [0082](../decisions/0082-drawn-entries-and-hops.md) (longer lines, the way in, the hop,
crafted rockets, pieces, the decision standing, rocket lag); they build on [0077](../decisions/0077-cave-exit.md),
[0078](../decisions/0078-learned-exits.md), [0080](../decisions/0080-learned-entries.md) and
[0069](../decisions/0069-cave-flight.md). The open-air flight on the kit's burn is
[0083](../decisions/0083-open-air-kit-burn.md).

## Where drawn lines are tried

Every line below is a `Guide` like a recorded one (`drawn` set, for the log's words), proven by the same kind of proof
and flown by the same `GuideFollower`. Nothing about a drawn line is trusted more or less than a recorded one: the proof
is the gate for both. A recorded line carries no speeds and no hop and is followed as it always was.

```
a trip under a roof (commands-fly.ts autoFly), flyCave on:
 before any decision   the body is HELD and at rest (tasks/process/stand.ts, learn/standing.ts)
 0 a goal under a roof as well: a HOP (flyCaveHop; learn/hop.ts, learn/under.ts pickHop)
     the flood     by cost, aimed at a standable cell by the goal; a hole in the roof over the way is passed, the
                   open air beyond it is not; a roof is 8 solid cells or more
     the line      the taut line between the two heights, pulled and rounded; it ends on the touchdown
     the flight    the follower from standing (its rockets by speed, a last one set back from the touchdown), then the
                   entry's flier from 14 blocks before the touchdown: the brake, the sink (under 0.42 a tick)
     the PROOF     the whole flight from standing to standing (glide.ts routeHop): the kit's burns, two mixes, a first
                   rocket that fires nothing, and from 4 ticks of lag on 8 flights with every burn's end seen late
     only through cells of the live model; where the way leaves it, a PIECE to a floor under the way, then ask again
 1 a recording that left the ground here (flyLearned)                                   decision 0078
 2 a DRAWN line out (flyCaveExit; learn/draw.ts, route/takeoff.ts)
     the flood     by cost, under the roof, to the cells under the real sky (26 neighbours, a step beside a solid dearer)
     the heights   the taut line through the passage's bands; a top rounded 40 wide
     the speeds    for every point (lineSpeeds): a falling line a block a tick, a top by its radius, less before it
     the roll      the follower along it on the physics from standing, at the nominal burn
     the PROOF     every burn of the kit's range, two mixes, a first rocket that fires nothing; three lines at most
   the flight (brain.ts guideTakeoff): the follower; out with open sky over the body; then the climb of decision 0077,
     and in a pit straight up until a line over the rim clears (climbUp)
   no way in the live model: the cache's way flown in pieces (pickExitPiece)
 3 the exits under open sky (decision 0077); the searched ways out are no longer asked for

a flight to a goal under a roof (commands-fly.ts entryFor), flyCave on:
 1 a recording that stood again by the goal (flyLearnedEntry)                           decision 0080
 2 a DRAWN line in (flyCaveEntry; learn/drawin.ts)
     the flood     from a standable cell by the goal out to the cells under the real sky
     the line      a way out's, 50 blocks on into the open along the freest heading rising 20 degrees, REVERSED; it comes
                   down all the way (a climb of more than 1.5 blocks under its roof: refused)
     the speeds    the line's own, 1.2 a tick in the open, 0.75 on the touchdown; its times are those added up
     then as a recorded one: the window and the lead-in (entryLine), the proof's 39 states (proveEntry), the flier
 3 as before: the landing by the mouth, the walk
```

The settings: `flyCave` (`on` for any of it), `flyRoute` not `off` (the route planner's grid), `flyCaveExit` (the drawn
way out and its pieces), `flyCaveEntry` (the drawn way in), `flyCaveHop` (the hop), each default off. `flyCaveExit`
means what it meant before lines were drawn (fly out of a cave nobody recorded); it no longer asks for the searched way
out, which `route/takeoff.ts` keeps (`far`, `waysOut`) for the probes' comparison. The way in and the hop are two
switches because a way in ends a flight that began in the open, and a hop is powered flight that never leaves the
roof. A flight with `flyCaveEntry` on to a goal under a roof with no recording says `fly: <goal> lies under a roof and
no recording leads into it: the plain flight, its end along a drawn entry when one proves clear`.

## Files

| File | What |
|---|---|
| `bot/src/skills/fly/learn/draw.ts` | the drawn line: `floodOut`, `floodOutSteps` (the flood in slices of `DRAW_FLOOD_SLICE` 1500 cells), `floodTo` (the aimed flood to a cell, `DRAW_SKY_NEAR`, `DRAW_ROOF_THICK`), `middle`, `rise`, `taut` (the heights), `pull`, `round` (`DRAW_ROUND_OVER`), `resample`, `drawLine` (its tail by options: a way in's), `rollLine`, `drawExits`, `drawWays` and `rollDraft` (drawn at once, rolled one by one), `lineSpeeds` and the `DRAW_CAP_*` numbers, `rememberedGrid`, `DrawnLine`, the other `DRAW_*` numbers |
| `bot/src/skills/fly/learn/drawin.ts` | the drawn way in: `drawEntry`, `drawEntries`, `chooseDrawnEntry`, `ticksOf`, the `DRAW_IN_*` numbers |
| `bot/src/skills/fly/learn/hop.ts` | the hop: `drawHop`, `drawHops`, `hopLast` (the last rocket's place by the burn), the `HOP_*` numbers |
| `bot/src/skills/fly/learn/under.ts` | the decisions of a flight under a roof, for the bot and the probes alike: `pickHop`, `pickExitPiece`, `scoutHop` (may a hop be flown from about here: nothing proven), `standNear`, `UnderOptions.late`, `UNDER_STOP`, `EXIT_RADIUS`, `UNDER_PROOFS`, `UNDER_BUDGET_MS` |
| `bot/src/skills/fly/learn/standing.ts` | `decideStanding`: the hold, the rest, the decision, the answer checked against the body's place, once more, the line when it is given up |
| `bot/src/tasks/process/stand.ts` | `StandProcess` (`stand`): the body held while a flight under a roof is decided; `addedSince` (the process a call added) |
| `bot/src/skills/fly/learn/follow.ts` | a drawn line's speeds: the tick that takes speed off (`FOLLOW_CAP_*`), the rocket held before a slow place and over a falling line (`FOLLOW_FALL*`), the look chosen again for the tick a rocket goes on; a hop's last rocket (`FOLLOW_HOP_*`); one tick's cells in a cube of bytes; the notes say `drawn line` for a drawn one |
| `bot/src/skills/fly/learn/guide.ts` | `Guide.drawn`, `Guide.speeds`, `Guide.hop`, `Guide.burn`; `guideSaid` and `entrySaid` (the log's name for a line: learned or drawn) |
| `bot/src/skills/fly/learn/entry.ts` | `entryTouchdowns` (at one distance a floor's cell before a single block's top, `ENTRY_TOUCH_FLOOR`); `ENTRY_SINK_MAX` (a hop's last blocks with the sink under the server's count); `ENTRY_SWITCH` |
| `bot/src/skills/fly/burn.ts` | the burn of the rockets at hand: `burnRange(flight)`, `burnOfHotbar` |
| `bot/src/skills/fly/rocket.ts` | the model's boost to the rocket's removal; `RocketLag` (how late this connection's rockets are seen), `RocketHand.adds` and `lasted` (a flight's own numbers) |
| `bot/src/skills/fly/glide.ts` | `routeTakeoff` (a line's proof), `routeHop` (the hop's proof, `late`, its verdict on a counted fall), `routeTakeoffOptions` (passes the hop), `simulateFlight`'s `endLate` and `SimResult.fall`, `SimResult.hard` and `HARD_HIT`, the `HOP_LATE_*` numbers, `PROOF_SWITCH` |
| `bot/src/skills/fly/brain.ts` | `guideTakeoff` (the takeoff along a line, timed by the line's own ticks; a hop's hand-over to the entry's flier); `climbUp` (straight up out of a pit, `PIT_OUT_*`); `entrySink` and `sinkTap` (the way down onto a lead-in), `ENTRY_SINK*`, `ENTRY_HELIX_ALONG`; the route landing's hand-over: `capPitch`, `capCoast`, `ROUTE_CAP_*`, `handIn`, `ROUTE_HAND_UP`, `ROUTE_HAND_BAND`, `ROUTE_HAND_*`; `landingChoice` (a cell under a rim is the brake's); the entry's lines say `drawn entry` for a drawn one |
| `bot/src/skills/fly/route/takeoff.ts` | `TakeoffRouteOptions.drawn`, `drawnRoute`, `DRAWN_TRIES`, `TakeoffRoute.drawn`, `TakeoffRoute.hop`; the drawn lines rolled and proven one after another, after the recordings and before the exits |
| `bot/src/skills/fly/route/tracker.ts` | `firstBlocked`: a route landing's corridor is checked in the search's own grid (`sweepGridFor`) |
| `bot/src/skills/fly/controller.ts` | `FlightController.lag`; the `flight: rocket lag: ...` line of every flight that used a rocket; a drawn entry's stats carry the word |
| `bot/src/world/index.ts` | the item's flight duration from the NBT's `Fireworks.Flight` (`ItemStack.flight`) |
| `bot/src/chat/commands-fly.ts` | `routeTakeoffFor` (the takeoff under a roof: recordings, drawn lines, exits), `hopFor` (before any takeoff, in `autoFly`), `exitPieceFor`, `drawnEntryFor` (after the recordings, in `entryFor`), `kitBurn`, `liveRound`, `standing`, `autoFly` (the gates, then `autoFlyFrom` from where the body stands), the `hop_ask` answer of a walk's re-check, `watchWalk` (its own process, the stop's head room), `runAuto` (pieces, `DRAWN_START_OFF`, the lost hop asked again), `HOP_WALK` (the switches of the e2e's before and after), the decisions' lines |
| `bot/src/tasks/process/fly.ts` | `flyCave`, `flyCaveExit`; the wait's line of a drawn entry says `drawn entry` |
| `bot/src/config/settings.ts`, `bot/src/chat/help.ts` | `flyCaveExit`, `flyCaveEntry`, `flyCaveHop` |
| `bot/src/skills/fly/corridor/cave-under.ts` | the private fixture as the bot's two layers, for the probe and the fixture's test |
| `bot/src/skills/fly/learn/recorder.ts`, `bot/src/chat/commands-learn.ts` | `!learn`: `PathRecorder`, `summarizePath`, `pathLine`, `validPathName`; the command and the paths' folder |

The probes (each on the private fixture of the owner's cave unless said):

| Script | What |
|---|---|
| `bot/scripts/cave-drawn-probe.ts` | the drawn exits from one waypoint or all of them; `--trace <burns>` (every tick of a line at a burn), `--fuzz n` (a burn of its own for every rocket) |
| `bot/scripts/cave-hop-probe.ts`, `cave-probe-world.ts` | the hops: one pair, every pair of a route, a chain; `--replica` (the replica's own model); the probes' world in one place |
| `bot/scripts/cave-under-probe.ts` | the flights under a roof as the bot runs (below); `--before-f22`: a hop proven and flown as before the decision standing |
| `bot/scripts/cave-hop-walk-probe.ts` | the hop as a trip meets it: one line flown many times with a burn of its own for every rocket and its end seen late (`--fuzz`, `--late`, `--slow`, `--off`); the hop asked from places along the way, before and after (`--walk`) |
| `bot/scripts/cave-learned-entry-probe.ts` | `--drawn`: the way in drawn from the world, through the same modes; `--mode arrive`: the end of a long flight retargeted to its entry in the cruise |
| `bot/scripts/cave-exit-probe.ts` | the learned exits; `--replica --paths <dir> --at <dx,dz>` from a place beside a cell |
| `bot/scripts/route-land-probe.ts` | the gate's route landings offline at every pair of burns, a hash of every tick; `--dist 300` and the cells `room` and `cliff` for the unit suite's whole trips; each hand-over's height and speed, and how many lie in the band |
| `bot/scripts/drawn-bench.ts` | what a decision costs on a host, on a synthetic cave (six halls joined by a winding tunnel) |
| `bot/scripts/cave-crop.ts` | a fixture cut down to the box of another (the replica's) |
| `bot/scripts/udp-lag.ts` | a UDP relay that holds every datagram: a local test server seen as one a round trip away (`--ms 75`: a round trip of 3 ticks) |

## The flood under a roof

- **The way out's flood** (`floodOut`) is a search by cost from the body's cell through the air under the roof to the
  cells under the real sky: 26 neighbours, a step beside a solid dearer than one in the middle of a passage. The flood
  of unit steps that the searched way out used ran along the floor and knew no slope; this one finds the way a body has
  room in. The flood's cells are keyed by a number and a step's cost is looked at once a cell.
- **How far.** The flood of a drawn way out reaches `DRAW_RADIUS` (128 blocks); the way out under `flyCaveExit` is
  looked for as far as `EXIT_RADIUS` (448) through up to 150 000 cells, on the live grid, so its reach is the live
  model's. The deep cave's way out on the fixture is 413 blocks of line, beyond 128.
- **The aimed flood** (`draw.ts floodTo`, a hop's and a way in's) is the way out's by cost, aimed at a standable cell by the
  goal (the cost so far and the straight distance still to go). A cell under the sky is passed where a roofed cell of
  air lies within `DRAW_SKY_NEAR` (8) of it on one of eight headings (a pit, the stretch before a mouth) and is no way on
  farther out: without that the search flooded the open air (341 000 cells for one pair) and with it it stays the
  cave's size. The last three cells before the goal need no room round them, as the first.
- **A roof is a thick one** (`DRAW_ROOF_THICK`: 8 solid cells or more over the cell). With "any solid over the cell" every
  cell under a tree was under a roof, and the search to a cell ran across the forest floor round a cave's mouth until
  its cap (150 001 cells; the wide fixture 150 004). A thick roof finds cave_start to cave_end in 50 529 cells and 0.35 to
  0.6 s. The cap stays 150 000 cells (`HOP_FLOOD_MAX`; 3.3 s on the PC when it is reached); the flood reaches
  `HOP_RADIUS` 320 blocks from the start. An aim weight (`aim`) is there for the probe and changes little (142 000 cells
  at 3): not used.
- **In slices.** A way in is drawn while the bot flies and the input loop wants its turn: its flood yields every 1 500
  cells (`floodOutSteps`); drawing one line (10 to 30 ms) does not. A hop's flood and lines are not sliced: the body
  stands while they run (0.9 s for the long line of the fixture).

## Drawing the line

A line is points a block apart from the body's feet to 16 blocks past the roof (a way out), or to the touchdown (a hop),
or reversed from the touchdown (a way in). The steps:

1. **The way** through the flood's cells (`middle`).
2. **The heights** (`taut`, below).
3. **Pulled straight with a berth** (`pull`), **the corners rounded** (`round`: a corner whose slope falls 5 degrees or
   more, `DRAW_OVER_TURN`, gets a radius of `DRAW_ROUND_OVER` 40 where the air allows, the others `DRAW_ROUND` 8): the
   bend a glide can follow downwards is set by gravity.
4. **The tail**: a way out goes on 16 blocks past the roof, rising, or straight up the open column of a pit; a way in's
   tail is 50 blocks into the open (below); a hop has none and ends on its touchdown.
5. **Resampled** a block apart (`resample`), with **speeds** for every point (`lineSpeeds`, below).

### The heights

Each cell of the way has a band of heights a body fits at, and the line through the bands from the takeoff's height to
the end's is the taut one: straight wherever the bands allow, bent only where it touches a floor or a roof. Over a sill
that is one slope up to it and one down from it (10 degrees up and then down, where the floor's own shape was 28 up and
46 down). Where nothing is in the way it is one slope (cave_start's line is 77 blocks either way).

Why one slope and not the flood's own heights: the flood's cheapest cells run a block or two over the floor and follow
every step of it. The first line drawn that way (through the cells' middles, pulled straight) dipped a block under the
takeoff's height within three blocks and met the block beside the takeoff in its roll. A flight out climbs: the owner's
seven recorded exits rise 12 to 19 degrees all the way; the line on one slope from the takeoff's height to the exit's
climbs 13 to 15 and rolls. Before the taut line each point was put on that slope and pressed into its own passage
(`rise`): where the exit lies under the passage's sill that is the floor's shape, which is what lost the long lines.

**Two kinds of height, and the roll and the proof choose.** Heights that keep the berth from what juts out beside the
line fly the deep cave's narrow places (where the column was free and something jutted out beside it); heights between
the floor and the roof alone fly the takeoff from under a lip, where every height with a whole berth lies under the lip
and a body that has just jumped is over it. Both are drawn for each berth (0.9, 0.6, the follower's own).

### Speeds along the line

Why: on a line that falls away in front of a body with a rocket's speed, nothing but gravity bends a glide downwards
(0.03 to 0.05 a tick a tick), so the curve a body can follow over a top grows with the square of its speed; and a
glide's fall a tick depends on its look alone, so a fast body over a falling line flies flatter than the line whatever
it looks at, and leaves it upwards. Every line lost at a short burn before speeds (decision 0082, "Measured") was lost
that way: a dive the body left upwards at 1.95 a tick, or the burn's end on the top of a sill at 1.65 a tick, the path
turning down 2 degrees a tick where the line turned 50 in ten blocks.

`lineSpeeds` (`DRAW_CAP_*`):

- 1.7 a tick at the most (`DRAW_CAP_MAX`: a burn's own speed and a little; a dive is flown no faster than a burn);
- 1.05 on a line that falls steeper than 12 degrees (`DRAW_CAP_DIVE`, `DRAW_CAP_DIVE_SLOPE`);
- over a top the root of 0.045 times its radius (`DRAW_CAP_OVER`); round a corner a fifth of its radius
  (`DRAW_CAP_TURN`);
- never under 0.8 (`DRAW_CAP_MIN`); before a slow place 0.07 less a block (`DRAW_CAP_SLOW`).

A way in's speeds are 1.2 a tick at the most (`DRAW_IN_OPEN`) and 0.75 on the touchdown (`DRAW_IN_END`), the last 10
blocks (`DRAW_IN_SLOW`) coming down to it; a hop's come down to 0.75 a tick (`HOP_END`) over the last 12 blocks
(`HOP_SLOW`).

## Following a drawn line

The follower (`follow.ts`) flies a drawn line as a recorded one, with these rules for a line that carries speeds:

- **Speed off, without a burn.** A body with no rocket burning that is faster than its point allows (by a tenth and
  0.05) looks straight back for a tick, level (`FOLLOW_CAP_PITCH`): a fifth of its speed goes and its fall stays, so a
  body over a falling line comes down onto it. A body that rises steeper than the line does 4 blocks ahead of it
  (`FOLLOW_CAP_RISE_AHEAD`) looks back and 75 degrees down (`FOLLOW_CAP_DOWN`; the level look takes nothing off a
  rise). Never two ticks running. Nothing under a burn: the velocity follows the look there, and under a burn a look
  straight back takes all of the speed, not a fifth (the stops in mid air of a model whose burn ended before the
  server's, "The burn of the rockets at hand").
- **The next rocket.** It waits until the body is slower than nine tenths (`FOLLOW_CAP_FIRE`) of the least speed the line
  has within 12 blocks (`FOLLOW_CAP_AHEAD`); over a line that falls 1.4 blocks in the next 8 (`FOLLOW_FALL`,
  `FOLLOW_FALL_AHEAD`) there is none unless the body is under 0.55 a tick (`FOLLOW_FALL_SPEED`): the glide gains its
  speed by itself. Otherwise the rule is the follower's own (slower than a block a tick with line ahead).
- **The look of the tick a rocket goes on** is chosen again with the burn: a look steep enough to bring a glide down
  onto a falling line is a dive into the floor under a rocket (one contact on a sill before this rule).
- **One rocket is the line's own**: the takeoff's. A rocket "where the roll fired one" would be fired at a place
  whatever the burn before it had been; the rule fires where the body is slow, at whatever burn the flight gets.
- **One tick's cells** are remembered in a cube of bytes: two fifths of a proof's time was a map's lookups.
- **Losing the line** under a roof brakes and lands, as on a recorded one (`route takeoff: the drawn line ... lost after
  N ticks (...): no climb without the line here, landing`, the flight ends `roof`).

## The drawn way out

### The roll and the proof

- **The roll** (`rollLine`): the follower along the line on the physics from standing, at the nominal burn. Its ticks
  are the line's (the guide takeoff's time is the line's own ticks); a line it loses, or that meets a wall, is no line.
  The roll and the brain's takeoff are two loops over the same follower (`rollLine`, `guideTakeoff`): the roll is a
  first test, the proof flies the brain's.
- **The proof** is a recorded line's (`glide.ts routeTakeoff`): the nominal burn, every burn of the range, two mixes,
  the three after a first rocket that fires nothing: 18 simulations (19 for a hop). For the plain rocket the range is 9
  to 21 and the order 15, 9, 21, 12, 18, 10, 11, 13, 14, 16, 17, 19, 20, then 21 then 9, 9 then 21, and a first rocket
  that fires nothing (the next at 15, 9, 21). A crafted rocket flies its own range ("The burn of the rockets at hand").
- **The order.** The lines are drawn at once and rolled and proven one after another (`drawWays`, `rollDraft`), the
  widest berth first; the first that clears is flown, three at most (`DRAWN_TRIES` 3).
- **The budget** (`TAKEOFF_BUDGET_MS`, 6 s): no roll and no proof is begun after it; one that runs is finished (a proof
  is 18 simulations; the fixture's deepest line's take 3 s). The next line is then said as `not tried (N ms gone)`, the
  exits are not tried either, there is no route takeoff, and the trip walks out. The budget bounds the proofs, not the
  drawing: the body stands while the flood runs.
- **Where a line may start.** A drawn line is not flown by a body more than a block from where it was proven
  (`DRAWN_START_OFF` 1, `commands-fly.ts runAuto`): a chore's walk once moved the body 6 blocks on and 4 up during a
  4.5 s decision, the takeoff found no glide in 31 ticks and the line was given up with no rocket fired. The walk,
  watched, asks again. Since the decision is made standing ("A flight under a roof is decided standing") this guard is
  the second one.
- **With `flyCaveExit` on, any takeoff under a roof with a flood to the sky may be drawn**: a room, a base under a roof,
  a cave. It flies only what its proof cleared. A takeoff inside a closed room (a flood of 260 cells, none to the open
  sky) finds no drawn way in 5 to 13 ms and walks to its takeoff site as before.

### The climb out of a pit

A way out may end at the bottom of a pit or a shaft; the deep cave's only opening on the fixture is one. The line then
goes on up the open column, and the climb after a proven route takeoff (`brain.ts climbUp`) looks straight up on rockets
back to back while every heading has a wall at the climb's pitch and the sky over the body is open. It begins only where
all eight headings are walled at the climb's pitch within 20 ticks (a cliff across one heading is turned away from as
before; a pit wider than that reach is climbed as any hillside is). It ends where the path ahead is clear for the burn
as the brain is told it **and** a line from the body along the held heading, rising 0.3 a block (`PIT_OUT_RISE`), is
free for 20 blocks (`PIT_OUT_RUN`): the brain does not know when a burn ends, and a path that cleared the rim on four
more ticks of burn met it on a short one (5 of 40 flights from cave_end and 3 of 40 from cave_shortcut before the rule;
60 of 60 from each after).

### Pieces of the way out

Where the live model holds no way out, the way on the cache is flown in pieces (`pickExitPiece`, in `autoFly` when the
takeoff is refused under a roof, with `flyCaveExit`): hops to floors under the way, as in "The live model and the cache:
pieces". A decision that runs longer than the 6 s budget begins no further proof and the trip walks.

## A drawn way in

`entryLine`, `proveEntry` and `EntryFlier` take any `Guide`, so a drawn way in (`drawin.ts`, `flyCaveEntry`) needs only
the line:

- **The flood** runs from a standable cell by the goal (the goal's own when a body can stand in it, else the first of
  `entryTouchdowns`) to the cells under the real sky: the same flood as a way out's, in slices.
- **The line** is drawn outwards as a way out's (the taut heights from a block over the touchdown to the opening, pulled,
  rounded) and carried on 50 blocks into the open: of the headings that are free that far (a block's berth, open sky
  over every point) the one whose line lies highest over the ground under it and under the lead-in to come, straight on
  from the roof winning a tie. It rises 20 degrees away from the roof: at 14 degrees the cruise came to the lead-in's
  start 28 to 39 over it where the flier takes 26 (the ground under a lead-in sets how low the cruise may be), flew a lap
  beside it or missed the window twice (cave_1: 13 of 30 arrivals); at 20 the line's start lies 10 higher and no flight
  of the 60 to cave_start and cave_1 flew a circle at all. Then the points are reversed.
- **It comes down all the way.** What the line climbs from its roof's edge to the touchdown is added up: more than 1.5
  blocks (`DRAW_IN_CLIMB`; the last blocks' pull-up is less) and it is no way in (`the way in climbs`). A glide climbs
  only on speed it has, and no rocket is fired near a touchdown under a roof. So a goal whose opening lies under it is
  refused.
- **The speeds** are the line's own (above); the line's times are those speeds added up (`ticksOf`): the flier's
  governor reads its speed for a place off them, as off a recording.
- **Then it is a recorded entry**: the window is 24 blocks of the line's open part ending 20 before its roof
  (`ENTRY_WINDOW`, `ENTRY_WINDOW_END`), the lead-in 40 blocks before that (`ENTRY_LEAD_IN`), the touchdown one of
  `entryTouchdowns`, the proof `chooseTouchdown`'s (its own three states, then all 39), the flier `EntryFlier`. The line
  is drawn on one memory of the world and proven on another: the cells a proof made on the world cache are confirmed
  on the live world before the line is committed to, and they are the proof's own, not the flood's nine thousand.
- **The hand-over needs 44 blocks of the line under open sky** before its roof: a pit's bottom with 2 to 11 blocks under
  open sky is refused, with nothing simulated:
  `no drawn way in (... only 9 blocks of the line under open sky before its roof (the hand-over needs 44))`. A way in there is a way down a pit and then up a passage.
- **A cliff beside the lead-in** refuses it (`DRAW_IN_AIM_OVER` 60): the ground within 6 blocks of the lead-in sets the
  cruise's height (`entryAim`), and a cliff beside it leaves the body 60 and more over the line's start with no room
  for a circle (`but the ground beside its lead-in keeps the cruise N over the line's start (a cliff beside it; over 60
  there is no way down onto it): refused`).
- **The order at a covered goal** (`entryFor`): a recording that matches and proves clear (`flyLearnedEntry`), then the
  drawn line (`flyCaveEntry`), then as before. At most 3 drawn lines get a whole proof (`DRAW_IN_TRIES`), and none is
  begun 10 s after the decision began (`ENTRY_BUDGET_MS`, as for the recordings).
- **The heading is the ground's choice, not the flight's.** A flight that comes from the other side flies round to the
  lead-in as it does for a recorded one.

## The hop between two places under one roof

### What the cave allows

A rocket burns 9 to 21 ticks (plain) or 19 to 31 (crafted): 15 to 35 or 32 to 52 blocks of flight that nothing
shortens. So a line under the hop's least length is not flown at all: 48 blocks with plain rockets (`HOP_MIN`), 65 with
crafted ones. The legs between the fixture's waypoints are 13 to 49 blocks of line, so **hops from waypoint to waypoint
are not the shape**: the shape is **one line as far as it is proven**, tried from where the body stands to the goal
itself. Where it is not proven the trip walks, and the walk asks again as it gets on ("A walk's re-check").

**The shortcut is never taken.** cave_shortcut lies beside the bottom of the pit and cave_end close by and a little over
it; the air between them is a slot one to three cells wide that rises steeply. A line needs the gliding box's width and
a berth each side: the flood (three cells wide, two high) does not pass it, and with the room rule lifted near the goal
the line through it is no line a body keeps its berth on. From cave_shortcut the only proven way to cave_end is the long
one (397 blocks, round by cave_8 to cave_21). cave_start to cave_shortcut (162 blocks: out of the upper cave's mouth,
under the open sky for a stretch, down the pit) is refused: every flight of its proof ends in the water at the pit's
bottom beside the touchdown. A flight down the pit from above (a way in that ends in a climb) is neither a way in nor a
hop.

### The line

`drawHop`: the taut line from a block over the start to a block over the touchdown, pulled and rounded as a way out's,
then the touchdown itself. It may climb; it climbs on its burns.

### The last rocket

Under a burn nothing takes speed off, and a burn that ended where the touchdown's brake begins would push the body back
the way it looks. So no rocket is fired later than `HOP_LAST_TO` (44) blocks before the touchdown (the longest burn's 35
blocks of flight and the brake's room, `HOP_BRAKE_ROOM` 9), and a body 56 to 44 blocks before it (`HOP_LAST_FROM`) with
none burning and under 1.45 a tick (`FOLLOW_HOP_SPEED`) fires one: what flies the rest is that burn's speed, whatever its
length (after the shortest the body glides 41 blocks, after the longest 21). For a crafted rocket the place is 73 to 61
blocks before the touchdown (`hop.ts hopLast`: its longest burn is 52 blocks of flight). A line under 48 blocks (65) has no
place for it: walked. A hop whose last 44 blocks hold a right-angle bend in a passage 9 wide is refused: the body flies
them on the last burn's speed alone.

### Two fliers on one line

The follower flies from standing (the jump, the takeoff's rocket, the rockets by speed) to 14 blocks before the
touchdown (`HOP_HAND`, the entry's `ENTRY_KEEP_LAST`); there the entry's flier (`brain.ts guideTakeoff`, `entry`) takes
the body on the same line, committed at once (what was proven is this very flight: there is no window and no box to be
in), and flies the last blocks as an entry's: the governor, the brake over the touchdown, the sink. A rocket still
burning at that place burns on and nothing is taken off under it. Open sky over the body is no end of a hop, and there
is no climb after it. Losing the line brakes and lands, as on a way out.

### The hop's proof

`glide.ts routeHop`: the whole flight from standing to standing at the nominal burn, every burn of the range, the two
mixes and a first rocket that fires nothing, each burn's end seen two ticks late (19 simulations). Each must stand within
2 of the goal (beside it, and over or under it), dry, with no contact that took more than 0.15 a tick off the body's
speed (`HARD_HIT`; flying into a wall costs health from 0.3), and with no fall counted over the free 3 blocks ("A hop's
touchdown"). A first rocket that fires nothing may bring the body down short of the goal instead, with no hit and dry:
that is said in the decision's line and the hop is flown all the same (the body stands by its start again and the trip
asks again; the other lines begin on the same blocks, and proving them was three more seconds of standing). From 4
ticks of rocket lag on, 8 more flights with every burn's end seen late ("Rocket lag").

The proof's burns are one length for all the rockets of a flight, and two mixes; a line of five to eleven rockets flies
with as many lengths. The probes fly that (decision 0082, "Measured"); the proof does not, and six more simulations a
line would not find one flight in seven hundred.

### Where a hop is asked

`commands-fly.ts hopFor`, in `autoFly` before any takeoff and before the `flyMin` test: `flyCave on`, `flyCaveHop`, the
start and the goal both under a roof, the goal more than 48 blocks off (`HOP_ASK_MIN`; a hop is measured by its line,
not by the straight distance: the two ends of a long line lie nearer each other than `flyMin`). It is drawn and proven
on the live model with the world cache behind it ("The live model and the cache: pieces"). At most 3 lines are proven
and none is begun 6 s after the decision began (`learn/under.ts UNDER_PROOFS`, `UNDER_BUDGET_MS`; once `HOP_TRIES`
and `HOP_BUDGET_MS` in `commands-fly.ts`). `!goto` (the automatic flight, `autoFly on`) asks it, and so does a watched walk as it gets on;
`!fly <waypoint>` and the corridor trips do not. With `flyCaveHop` on any two places under one roof more than 48 blocks
apart may be flown between (a base, a hall), only what the proof cleared; every such walk first asks for a hop.

The chat line of a hop: `flying N blocks under the roof to <goal> along a drawn line (walking would be ~S s, or ~M min from a minute on)`; of a
piece: `flying N blocks under the roof towards <goal>, a piece of the way along a drawn line (...)`.

## The burn of the rockets at hand

The rocket the script API gives the test kit has no flight duration and burns 9 to 21 ticks (decision 0056, n 175). A
rocket a player crafts (paper and one gunpowder) has flight duration 1 and burns ten ticks longer: 21 to 30 measured on
BDS, mean 25.6 (n 55), taken as 19 to 31. The owner's recorded takeoffs held a rocket's speed (1.55 to 1.7 a tick) for 22
to 33 ticks in 7 of 7, and the bot on the Realm left cave_start's way on 1 rocket where the replica's plain rockets need 2.

What went wrong with the plain model: the input loop boosts until the rocket's removal, but at most
`GLIDE.boostMaxTicks` (22). With a crafted rocket the model's burn ended at 22 ticks and the server's body flew on its
rocket for up to ten more. Under a burn the velocity follows the look; without one a glide turns slowly: in a passage
that bends the two bodies part by a block every few ticks, and the follower steers the one that is not there. The speed
tap was flown while the server's rocket still burned: the body stopped in mid air. The body met a corner the proof knew
(not a cell the cache had wrong).

The rules (`skills/fly/burn.ts`):

- **The item's flight duration is read** (`world/index.ts`: the NBT's `Fireworks.Flight`, `ItemStack.flight`).
  `burnRange(flight)`: 9 to 21 and ten more a step (durations 2 and 3 are taken so, not measured); `burnOfHotbar`: from
  the shortest burn of any rocket in the hotbar to the longest.
- **The model's burn** (`rocket.ts`): the loop's boost runs until the rocket's removal, at most the longest burn of the
  rocket used and a tick (32 for a crafted one), not 22.
- **A line carries its burn** (`Guide.burn`): the recorded, the drawn and the hop lines of a takeoff are made with the
  kit's burn (`commands-fly.ts kitBurn`, `route/takeoff.ts`), and the follower's looks (the burn ending as early and as
  late as it can), the roll (the nominal burn) and the proofs (`routeTakeoff`, `routeHop`: the nominal burn, every burn
  of the range, the two mixes, the three after a dud: 18 or 19 simulations) all fly that range. For the plain rocket the
  numbers and the order are what they were. A crafted rocket's order begins 25, 19, 31, 22, 28.
- **A hop's last rocket** for a crafted rocket: above.
- The decision's line says it: `rockets that burn 19 to 31 (flight duration 1) ticks`. A line without those words means
  the hotbar's rockets carry no flight duration.

Not changed here: the flight in the open (the climb, the cruise, the landings) and the route tracker's plans
(`route/types.ts BURN`) think in 9 to 21 unless `flyKitBurn` is on (decision 0083). In the open a longer burn is height
and speed to spare; a planned route landing or takeoff through a narrow place with crafted rockets and `flyKitBurn` off
is flown on a model ten ticks short. The inventory model has a crafted item without its NBT until the server sends the
slot again (the craft's own answer carries none): the bot would take rockets it crafted itself for plain ones until
then. Rockets out of boxes carry their NBT.

## The live model and the cache: pieces

The bot's world has two layers: the live model (the chunks the server has sent, round the body) and the world cache
behind it (everything ever seen). **A line is drawn, proven and flown only through cells of the live model**; an unknown
cell is a solid for the proof's body and for the follower alike (`liveSim`). The cache says where the way goes on.

- **The way is looked for once**, on what was ever seen (the live model, the cache behind it). Where it lies in the live
  model it is flown whole; where it leaves the live model the flight is a **piece** of it: a hop to a floor under the
  way, `UNDER_STOP` (12) cells short of the first cell the live model does not have, proven from standing to standing
  like any hop. The body stands, the chunks ahead are sent, and the trip asks again at once from where it stands
  (`runAuto`, at most `PIECES_MAX` 12 pieces a trip): hops, standing in between, by need.
- **A piece's touchdown** (`standNear`): a floor (three of the four cells beside it standable), dry (no water within 2,
  `UNDER_DRY`), up to 10 under the way's cell (`UNDER_DOWN`) and 2 beside it (`UNDER_BESIDE`), free air between.
- **A body that has just arrived** (a teleport, a respawn, a reconnect) has no chunks: a decision under a roof first
  waits for the live model `LIVE_WAIT_CHUNKS` (5) chunks each way round the body, at most `LIVE_WAIT_MS` (3 000 ms)
  (`commands-fly.ts liveRound`), and says so:
  `fly: the live model round the body was not loaded (N of 121 chunks missing): waited N ms for it (0 still missing)`
  (`(N still missing)` after 3 000 ms means the server sent the chunks slower than that). With nothing live nothing is
  flown: `the live model ends 0 cells along a way of 466`.
- **A block only the live model has** (placed since the cache saw the place) is in the way's own search when it is
  inside the live model, and is seen by the next decision when it is beyond it. A lump across a whole passage is no
  way; beside it the line goes round, through no cell of it.
- **The proof's world for a hop is the live model alone** (the cache's solids are not filled in where the live model has
  nothing).

Why pieces and not a confirmation running ahead of the body with a set-down where it fails: a piece needs no new way of
flying and no stopping distance (it ends in a touchdown that was proven, by the flier that lands every hop); a set-down
"where the line was last confirmed" has no floor under it for the 200 cells of the fixture's way that run over water;
and nothing has to be confirmed in the air, because nothing was proven on the cache. What it costs is the standing: 0.9
to 2.3 s of deciding a piece. A piece ends on a floor: over the flooded stretch of the fixture's cave a piece has none
for 200 cells of the way, and with the live model under nine chunks wide the trip would stop before it and walk.

**One module for the bot and the probes** (`learn/under.ts`: `pickHop`, `pickExitPiece`): `commands-fly.ts` and
`scripts/cave-under-probe.ts` call the same code, and the probe's world is the bot's two layers: the fixture is the world
CACHE (a chunk it never saw and everything beside its box unknown), the LIVE model is the chunks within `--live` chunks
of the body (9: what the Realm's flood sizes bound; a body that has just arrived had 3), and `--cold` has nothing live at
the first decision. The fixture is the wide one (the old box grown 160 blocks each way: the box's edge is no longer the
cave's). A trip is flown to its end: a decision, the proven line at every burn of the kit, the body stood where the
nominal flight stood, the live model moved there, the next decision. A number from a probe that runs otherwise is not
an acceptance number.

## A flight under a roof is decided standing

A hop's line may begin at most 1 block from the body (`DRAWN_START_OFF`). A walk moves 0.18 blocks a tick in the
fixture's cave, so an answer for a walking body is stale after 6 ticks, and a decision with a proof takes 20 ticks or
more. The rules (`learn/standing.ts decideStanding`, `commands-fly.ts standing`):

- **Held and at rest.** Before the decision the trip takes the body with a process of its own rank that does nothing but
  stand (`tasks/process/stand.ts`, `process: stand started (was <what had the body>)`): a chore's walk and an older
  command are paused, the body comes to rest (on the ground, not moving; 20 ticks at most once it is held), and the
  decision is asked from where it stands then. That covers every decision of a trip under a roof that is not a walk's
  own re-check: the first one of a `!goto`, the one after a piece of the way has landed, the one where a walk was
  stopped, a hop, a piece, a drawn way out. The stand ends with the decision, and the flight or the walk that follows
  is added in the same turn of the event loop, so nothing has the body in between. Left alone it is dropped after 45 s.
- **Survival is not held off.** Flee, the guard and the night shelter rank over a command and take the body from the
  stand as they take it from a walk. Then the answer is for a place the body has left: it is not flown, the trip waits
  for the body (up to 200 ticks) and asks once more, standing: `fly: the flight to <goal>: the body is N blocks from
  where the answer was proven (guard had the body while the decision ran): not flown from here; asked once more,
  standing`.
- **No answer is thrown away twice in a row without a line**: `... the body is N blocks from where the answer was proven
  (...), the second time in a row: not asked a third time; the trip walks, and the walk asks again as it gets on`. The
  same when the body is never given back: `fly: the flight to ... is not decided: guard has the body after 200 ticks;
  the trip walks, ...`.
- **The cheap questions come before the stand**: a trip nearer than a flight is worth, or with no elytra or no rocket at
  hand, is not stood for. A trip the bot makes by itself (the home return) stands as that trip runs: automatic and low,
  so that it takes the body from no command and no chore, and drops no pending home return.
- The old guard stays behind the stand: `fly: the body is N blocks from where the drawn line hop N was proven (it was
  walked on while the decision ran): not flown; the walk to ... asks again`.

What was not chosen: steering the walk back to the cell the first answer was proven from (the walk forward and the walk
back both cost what the decision cost, and a body in mid stride is no place to stand again on); a proof kept by cell
(the second question comes 3 to 13 blocks on, not one). A looser tolerance was not considered: the 1 block is the
proof's. Only a flight under a roof is decided standing: a takeoff in the open is proven from where the body stood when
the decision began, and nothing was seen to walk it away there.

### A walk's re-check

A walk that may still fly is watched (`watchWalk`): every `flyRecheckBlocks` (24) blocks of it the trip is asked again.

- **A walking body asks whether a hop may be there, not for its proof** (`learn/under.ts scoutHop`, the `hop_ask`
  answer): the flood on what was ever seen and one line drawn along it (the whole way where it lies in the live model,
  else to the first floor a piece could end on), nothing simulated. Its no's: no way, too short a line, 2 of air over
  the start, no live model. Where a hop may be there the walk is stopped at a safe spot with a jump's 3 cells of air
  over it (`HOP_STOP_HEADROOM`: a stop under 2 had its hop refused at once), says `fly: the walk to <goal> stopped at
  <cell> for a flight (...)`, and the hop is decided once, standing (`fly: no hop from where the walk stopped; walking
  on` when it is refused). One decision a hop where there were two, and none of them walked away from.
- **A walk is stopped for a hop that may then be refused**: the walk stood for one decision and goes on; it asks at most
  every 20 s (`RECHECK_SEARCH_MS`) and not within 16 blocks of a refused place for 5 minutes. Nothing remembers that a
  refusal was the link's and not the place's.
- **A watched walk follows its own process**: the newest user process the walk added (`addedSince`), not whatever has
  the body when the walk is asked for (a fight's guard once had it, and the re-check never ran for 631 blocks). The walk
  beside windows (`wayWalk`) still follows the process that has the body when its walk is asked for.

## Rocket lag: a burn's end seen late

A rocket's life is the server's own. The loop boosts its own body until the rocket's removal reaches it, which is a
round trip after the server's body flew its first input without the boost (2 inputs on a local server, 3 at times:
decision 0056). For those ticks the follower's looks are chosen for a boosted body, and under a burn the velocity follows
the look; the server's body has no boost any more and turns slowly. Where the line turns in those ticks the body leaves
it. `simulateFlight`'s `endLate` flies that: the brain is shown the loop's body (the same inputs, with the boost) for the
late ticks, then the real one again. Seen 6 ticks late, the long line of the fixture is lost at its top (it climbs at 10
degrees and then falls at 31 into the pit, its speed there 0.8 a tick) with the Realm's own words and numbers; a body
that comes there with a rocket burning follows the look down over the edge, one whose rocket ended six ticks ago keeps
its climb, is 5 blocks over a line that falls away, and has no clear look down from the rim. Pieces lose theirs towards
the end instead: the last rocket's burn ends where the line comes down to its touchdown.

The rules:

- **How late a connection's rockets are seen is measured** (`rocket.ts RocketLag`). The removal's lag cannot be (nobody
  knows when the burn ended on the server); the entity's `add_entity` after a use can, and the removal travels the same
  way and is known an input later (the entity 1 input after the use, the removal 2 after the first unboosted input). So
  a burn's end is taken as seen **the usual add lag and one** late: the lag nine of the last 40 rockets in ten kept
  within (`LAG_KEEP` 40, `LAG_SHARE` 0.9: one slow packet does not set it), at least 2, at most 8 (`LAG_MAX`). Every
  flight that used a rocket says it: `flight: rocket lag: the 4 entities came 1, 2, 2, 2 ticks after their uses and went
  32, 26, 25, 26 ticks after; of the last 4 rockets nine in ten within 2, the longest 2: a burn's end is taken as seen 3
  ticks late`. A rocket entity comes 1 tick after its use on a local server, 2 at times.
- **The proof flies the late end** (`glide.ts routeHop`, `late`; `learn/under.ts UnderOptions.late`): after its 18 or 19
  flights, `HOP_LATE_SIMS` (8) more, each rocket of each with a burn of its own from the kit's range (a seeded
  generator, `HOP_LATE_SEED`: the same flights for the same line every time) and every end seen that late. From 4 ticks
  on (`HOP_LATE_FREE` 3: at 3, a local server's lag, none of 240 flights was lost; the 8 flights cost two fifths of a
  proof's time). A line lost in one of them is **refused before the takeoff, with a line that says why**: `hop 2 (545
  blocks of line, ...): clear at every burn and mix with a burn's end seen 2 ticks late; with it seen 6 ticks late, as
  this connection's rockets are, and burns of 26, 22, 30, 28 ticks: hits a solid 1 time (the first contact at tick 221
  in the land, 30 over the start and 74 blocks from it): refused`. The next line is tried, or the trip walks. Eight
  flights find a line that loses one flight in five with a chance of five in six. Why seeded flights and not a burn made
  to end where the line turns: the second was tried and found no more lines than chance, at the same cost.
- **A hop that lost its line all the same is asked again at once** (`commands-fly.ts runAuto`, `HOP_LOST_AGAIN` 2,
  `HOP_LOST_FAR` 16). The flight ended `roof`: braked, down under the roof, the body standing. Where it cost no health
  and got 16 blocks or more from its start (a line lost at its start is lost there again) the trip asks again from where
  the body stands, as after a piece: `fly: the hop to <goal> lost its line N blocks from its start and came down with no
  damage: asked again from where the body stands (1 of 2 a trip)`. A lost line with a contact (the brake met a block)
  is walked on from: the rule asks again only where the flight cost no health.

Nothing here changes where the bot may fly: the proofs that cleared a line before still have to clear it, with the same
margins, and the late flights only refuse.

Not built: (a) rockets timed so that no burn can end at a top: the follower fires by speed (slower than 1.0 a tick with
line ahead), and a crafted rocket's burn covers 32 to 52 blocks nobody knows in advance; to keep its end off a top the
last rocket before it would have to be fired in a place set back from the top, as a hop's last rocket is from its
touchdown, and the one before that from that: a schedule drawn with the line, for every drawn line the bot flies. (b)
The loop taking back as many boosted ticks as the lag it measures (`endBoost` takes back 2): right by the reckoning
above, and it changes the model of every flight with a rocket in the open as well; `scripts/udp-lag.ts` gives the
server a round trip away to measure it on. At a round trip of 3 ticks more than the late end fails: the takeoff's
rocket waits for the server's glide, confirmed a round trip late, and the body is down again before it; and the rocket
hand writes a rocket off when its entity has not come in 5 ticks, where the entities come after 4 to 5. Neither is
changed: the proof refuses the hops there.

## A hop's touchdown and the fall the server counts

The server counts a glide's fall from the last tick that began with a sink under 0.5 a tick
(`physics.ts glideFallStep`, decision 0056: 15 of 15 touchdowns exact). A hop line that falls to its touchdown at a block a tick
sinks over 0.5 all the way; where the floor comes before the brake has made a tick begin slower (the body beside the
touchdown and coming down onto a floor a block under it), the whole fall is counted: 22 and 23 damage, two deaths in
nine flights on the replica.

- **A hop's last blocks are flown with the sink under the count** (`learn/entry.ts ENTRY_SINK_MAX` 0.42): on the flier's
  part of a hop (its last 14 blocks) a body that sinks faster than 0.42 a tick looks no farther down than level
  (`ENTRY_SINK_PITCH` 0). Level, the sink falls back under 0.5 within three ticks, and a glide that holds it there lands
  free from any height. The body comes over its touchdown a little higher and sinks onto it at the elevator's 0.15 a
  tick.
- **The proof counts the fall** (`glide.ts simulateFlight`, `SimResult.fall`; `routeHop`'s verdict, `PROOF_SWITCH`): a
  flight that lands with a fall of more than the free 3 blocks counted is a refusal with its own line, `comes down with
  a fall of 36 blocks counted (its sink was over 0.5 a tick all the way down to the touchdown: 34 damage) at a burn of
  21 ticks: refused`. It is there for the line the sink rule does not save.

Only a hop's flier is changed (`Guide.hop`, `ENTRY_SWITCH`): a way in along a recording or a drawn line is flown as it
was (their touchdowns were measured at a sink of 0.11 to 0.16 a tick on the Realm).

## The route landing's hand-over

A route landing (a cell under a roof 2 or 3 above: a slot, a room, a pocket in a cliff face) is flown by the cruise to a
hand-over and landed from there by the route tracker. Where the hand-over lands depended on how long the first two
rockets happened to burn: 10 to 27 over the cell. A first burn of 17 ticks or more needs one rocket and is handed over 10
over. A first burn of 9 to 12 needs a second climb rocket, and the cruise held the climb's pitch for the whole of it
("the whole burn goes into height"). A first burn of 13 to 16 ended 6 short, and the cruise fired top-ups the climb did
not need: its `projected` height counts the rise still to come as the rise squared over 0.08, and on a level look a body
coasts a third farther (0.6 a tick: 6.2 blocks, not 4.5). Each top-up was flown at its pitch for its whole burn, and the
pull-up that bled the speed before the hand-over (1.55 to 1.05 a tick) is 8 blocks more. On a 150-block flight there is
nothing to glide that off with: a level glide sinks a tenth of a block a block, the S-turns a quarter; S-turns begun 11
blocks before the hand-over handed the body over 6 blocks beside the corridor's line, 35 degrees off it.

**The band** (`ROUTE_HAND_BAND`: 8 to 10 over the cell at 0.7 to 1.2 a tick). Measured state by state (one search
straight in on the bearing a block inside the hand-over, then the tracker on the physics to standing; 8 heights, 9
speeds, 2 distances; the stack's 2-high slot, a room under a roof, a pocket in a cliff face), not quoted from the older
line "5 to 13 over the cell at 0.65 to 1.3 a tick":

| handed over | a whole plan at once, and a landing with no rocket |
|---|---|
| 8 to 10 over the cell at 0.7 to 1.2 a tick | every state, all three cells (270 of 270 landings) |
| 10.5 over | the room only at 0.9 a tick and under; the stack at any speed, the pocket to 1.05 |
| 11 over | the room only at 0.7 |
| 7 over | from 0.8 to 1.1 a tick |
| 6 over | a whole plan from 1.0 a tick (the search alone; not landed) |

A slow body sinks more a block (a level glide falls 0.15 a tick whatever its speed: 0.19 a block at 0.8, 0.14 at 1.05),
so a high hand-over wants a slow one. Capping the height alone (bleeding every body to 1.05 a tick) handed a cell under a
roof over 10.6 over at 1.03 a tick and took 8 rockets to land.

**The rules** (`brain.ts`, a route landing within `ROUTE_CAP_RANGE` 204 blocks of its cell, lined up; one line of
`route/tracker.ts`; the search is untouched):

- a burning rocket climbs no higher than the hand-over's line (the hand-over's height and a tenth of a block for every
  block still to fly, taken 25 blocks on, `ROUTE_CAP_AHEAD`) and a block (`ROUTE_CAP_OVER`): its pitch is the climb
  whose coast, were the burn to end this tick, is the height still missing (`capPitch`), so the top does not depend on
  the burn's length;
- the rise still to come is counted as it is (`capCoast`, `ROUTE_CAP_COAST`: the rise squared over 0.05 and 0.017 a block
  a tick of rise);
- no top-up within 30 blocks of the hand-over (`ROUTE_CAP_LATE`) while the level glide still arrives 6 over the cell
  (`ROUTE_CAP_LOW`);
- on the line or over it the speed goes by a tick of looking straight back, not by a pull-up; a rise still left over the
  line goes on a look 20 down (`ROUTE_CAP_DOWN`);
- the height aimed at is the planner's own entry's (9 over the cell 40 out, on the level glide's line back to the
  hand-over: `ROUTE_HAND_UP`, 9.6 over at 44 out);
- a surplus the steeper glide does not sink is flown down straight along the corridor's line by the entry's way down,
  to where the last 12 blocks begin (`ROUTE_CAP_LEVEL`), that stretch's own sink over the hand-over's height
  (`ROUTE_HAND_DROP`). No S-turns inside the range: they left the body 9 to 14 blocks beside the line at the hand-over.
  Beyond 204 blocks the S-turns begin only for a body 38 blocks and more over the hand-over's height; `routeSink`'s
  S-turn half is kept for that;
- in those last 12 blocks a body that would still arrive over the height flies at the speed whose glide sinks what is
  left (`handIn`: a tick of looking back when it is a tenth faster; the speed wanted is never under 0.72 a tick,
  `ROUTE_HAND_SLOW`, and the slowest of 1 352 hand-overs was 0.71), so what comes in high is handed over slow, and lower
  than it would have been;
- the tracker's check of the plan's corridor sweeps in the search's own grid, in which the landing cell's floor is no
  obstacle near the cell (`firstBlocked`, `sweepGridFor`). Sweeping the whole grid made every landing plan "blocked" two
  ticks before its end by its own touchdown, searched again from the middle of its last manoeuvre five to eight times a
  landing; where one of those searches found nothing (the stack's slot: plans that pass its lip with 0.13 to 0.17 of
  clearance) the tracker fired a rocket and flew round the platform. The check is changed for a route landing alone; a
  course's or a cave's tracker checks as before (the cave's already swept in the search's grid). The other lever
  weighed, a higher price for flying near a solid in the landing's searches (`riskCost` 2 or 5 for 0.5), left 3 of 144
  landings of the stack floundering where there were 7 and changes which plan every landing chooses: not taken.

What the log says of a route landing within the range: `route landing: handing over to the route tracker 43 to 44 out, 8 to 10 over the cell at 0.7 to 1.05 a tick`
(never `a rocket burning`; before the rules the same line read 10 to 27 over), then one
`route: start: plan 55 to 80 ticks, 0 rockets ...` and at most one or two more plans (`the plan ran out`); no
`route: the plan's corridor is blocked at tick N of N+2` two ticks before a plan's end; no rocket of the landing's;
standing 55 to 80 ticks after the hand-over. A hand-over outside those numbers, or `partial plan (the nodes budget ran out ...)`
right after it, means the flight came to its corridor late (handed over beside the line) or the planner's host is
slower than the test host.

**A cell under a rim is the brake's alone** (`landingChoice`). `plan.ts` says of `LandingTarget.rim` that only the brake
comes down inside it. After a correction of the server moved the body a third to two-thirds of a block in the approach,
the brake's plan missed for a tick and the flare's simulated settle "landed" in a 1 x 1 hole with a tenth of a block to
spare each side and cost less; flown, it came down a third of a block off and stood on the rim (`landed_off`, 0.37 from
the centre, two blocks over the floor; 68 of 280 such flights offline, 0 with the rule).

## The way down onto a learned entry's lead-in

A flight to a learned entry is retargeted to its entry some 270 blocks before the lead-in, about 59 over it. Three
things made the body come to the lead-in's start too high (27 over it where the flier takes 22) and miss its first pass:

- the cruise flew level until 130 blocks before the lead-in: a level glide at 1.5 a tick sinks a tenth of a block a block;
- its dive (the slope still needed and 6 degrees) sank the fast body 0.14 a block: a glide's fall a tick depends on its
  look alone (0.149 at pitch 0, 0.227 at 20, 0.339 at 30) whatever its speed, so the slope flown is that fall over the
  speed, and looking down makes a fast body faster, not steeper;
- the circle of no whole lap is a straight piece flown at the circle's law, which is level over 1.5 a tick.

The ground matters too: the flight's terrain floor holds the body over a rise before the lead-in, and the cruise's aim
is its clearance over the ground under the lead-in.

**The way down** (`brain.ts entrySink`). It begins as soon as the body is lined up on the lead-in and higher than a level
glide brings down. Each tick the pitch is the one whose fall is the slope still needed at the body's speed (`ENTRY_SINK`,
the fall a tick by pitch, at most pitch 30); where that is not enough, or the body is over 1.6 a tick
(`ENTRY_SINK_FAST`), the look goes straight back for a tick (`sinkTap`; level: 1.5 a tick becomes 1.19 and the fall
stays), never two ticks running and not under 0.9 (`ENTRY_SINK_SLOW`). It keeps 3 blocks over the terrain floor
(`ENTRY_SINK_FLOOR`) and rides it (a body under the floor fires a rocket, which took it over the lead-in again and into a
lap). Slopes to 0.38 a block (`ENTRY_SINK_SLOPE`); where the lead-in is steeper away than that it is not flown at all:
the lap beside the lead-in's start follows whatever is done, and a body slowed to 0.9 a tick first came to that lap 2 to
3 s later. A body that comes in along the lead-in (before its start, within the hand-over's reach beside it, heading
within 25 degrees of it, `ENTRY_HELIX_ALONG`) flies no circle of no whole lap; one that comes to the window from the
side is brought round by the circle's last piece as before (one flight of 21 offline goes around there).

The missed first pass read in the log: `learned entry: 27 over the lead-in ...: down in a circle of 14 beside its start, 0 laps and the rest of one`
and `go-around 1: the learned entry ... missed`. With the way down the next entry line is
`learned entry: onto the line of <name> N blocks before its hand-over window (the lead-in) ...` (about 2 to 5 beside the
line, 12 to 16 over it, 0.9 to 1.1 a tick), then the commit, the touchdown, `standing 0.8 to 1.2 from the goal`, and the
landed line with `0 go-arounds` and no `descent helix`; a circle's last piece (`helix r14 ... from N over it`) with no
go-around after it is the body coming to the window from beside the line.

The test asks the body's slope; what decides is the terrain floor's. Where the flight comes in far higher than the way
down can lose (over 100 over the lead-in under the replica's shell) the circle is flown anyway and the way down only
slows it. The better test (not built): no way down where the floor's highest column ahead, less what the flier takes
over the line (22), is steeper away from the lead-in than `ENTRY_SINK_SLOPE`; it needs the floor's column from
`terrainNeed`.

**The touchdown's order** (`entry.ts entryTouchdowns`). At one distance from the goal a cell of a floor (two or more of
the four cells beside it standable at its level, `ENTRY_TOUCH_FLOOR`) comes before a single block's top or a hole's
bottom, then the levels as before. Where the body stands in the end is the flier's touchdown, not the list's: entries
on the Realm stand on a single block beside the goal, where the touchdown's cell is a floor's already and the body comes
down on what is under it at the brake's end.

## Learned paths

`!learn <name> [player]` records a flight a player flies while the bot watches (`skills/fly/learn/recorder.ts`,
`chat/commands-learn.ts`). The recorded ways out and in that use these paths are in
[flight-cave-learning.md](flight-cave-learning.md).

- **What is recorded.** What the server sends the bot about that player: the position and look (`move_player`, about 20
  a second), on-ground, and the rocket entities that appear within 4 blocks of them (`add_entity`, `ROCKET_NEAR`). A
  sample's `y` is the eye position less 1.62 (the standing eye height); a gliding body sits lower, so heights in the air
  are approximate.
- **The player.** The one named; else the sender when a player sent it; else, from the panel, the one player in view.
  The bot sees a player only in the chunks around it: a stretch flown out of view is recorded as a gap (no update for
  `GAP_MS` 1 s) and shown in the summary line. A player not in view at the start is refused (`/tp <bot> <you>` brings
  the bot near).
- **When it ends.** By itself `SETTLE_MS` (8 s) after the player, having flown at least `FLOWN_MS` (2 s: off the ground
  faster than 6 blocks a second, `GLIDE_SPEED`), stands still on the ground (`landed`); at `!learn stop` (`stop`); after
  `MAX_MS` (10 minutes, `limit`). Under 2 samples is nothing recorded.
- **Where the paths live**: `<config dir>/paths/<name>.json` (the folder of the settings file; `BEDROCKBOT_PATHS_DIR`
  overrides; `version` 1, `name`, `player`, `recorded`, `samples`, `rockets`, `gaps`, `ended`). They hold the owner's
  coordinates, so they never go into the repository. A name is letters, digits, `_` and `-`, up to 32; a new recording
  under a saved name replaces it.
- **What a path is for**: a demonstration of a line that works, not a script to replay to the block. The flight
  planner uses a path near its own route as a guide (a line to steer along, the entry of a cave, where a rocket was
  fired); the proof, the follower and the tracker still decide every tick.
- The summary (`pathLine`): `cave_in: 14.2 s, 212 blocks (180 straight), flown 11.3 s, 2 rockets, top speed 31 b/s, y
  48..131, 1 gap (2.1 s out of my view)`.

## Log lines

What a flight under a roof writes, and what each says (the chat line of a hop is under "Where a hop is asked"):

- `fly: route takeoff: rockets that burn 19 to 31 (flight duration 1) ticks; N drawn ways out (a flood of N cells under
  the roof, N to the open sky, drawn in T ms), N exits under open sky; the drawn way out drawn 1 (to <cell>, about N
  cells of the flood, N blocks to open sky, rolled in N ticks on N rockets, drawn with a berth of 0.6, its roll 0.54 from
  the nearest block): clear at burns of ... -> out along the drawn line drawn 1 to <cell>, then the climb curving to
  heading H (18 simulated, T ms)`: the decision of a drawn way out. A line that does not roll is not named.
- `fly: to home (N blocks): cruise y ..., a route takeoff along the drawn line drawn 1 out to <cell> (N ticks, N rockets
  rolled), then the proven climb curving to heading H`: the trip's plan.
- `drawn line: rocket 1 asked for 1 blocks along it, 8 ticks off the ground (the takeoff's)`, then `drawn line: rocket N
  asked for ... (the body at 0.9 to 1.0 a tick with line ahead)`: the follower's rockets.
- `route takeoff: out along the drawn line drawn 1 after N ticks, N rockets (open sky over the body, N of N blocks along
  it, at most N off it, ...)`, `open sky over the body`, `the climb's heading reached the target's`: out.
- `route takeoff: open sky straight over the body and a solid ahead on heading H at the climb's pitch (a pit): straight
  up until the path ahead clears`, then `route takeoff: up out of the pit: N blocks straight up in N ticks, the path
  ahead on heading H is clear from here`: the climb out of a pit.
- `the drawn way out drawn 1 (...): hits a solid ... at a burn of N ticks: refused`, then `-> no route takeoff` and the
  walk out: the live cave is not what the line was drawn on; `no way under the roof to the open sky` or
  `no drawn way out (...)`: the flood or the roll found nothing; `the drawn way out ...: not tried (N ms gone)`: the budget ran out.
- `route takeoff: the drawn line drawn 1 lost after N ticks (...): no climb without the line here, landing` and a flight
  ended `roof`: the flight left what its proof flew; the trip walks on, and takes off again where a line is proven.
- `fly: way out: N cells looked at in T ms; hop 1 (...) -> a piece of it: N blocks of line to a cell N of N cells along
  it (the way out: the live model ends N cells along its N); the trip asks again from there`: a piece of the way out;
  `fly: way out: ... no way under the roof to the open sky in the world cache either`: none.
- `fly: drawn entry: no recorded way in to <goal>: a flood of N cells under the roof from the goal, N to the open sky, N
  lines drawn; drawn in 1 (...): ...: refused; drawn in 2 (...): to the goal's cell: clear from 37 entry states (...)
  -> in along the drawn line drawn in 2: onto its line N blocks from the goal and N over it at about 1.0 a tick, N
  blocks of open air to its roof, N under it to the touchdown on the goal's cell (N simulated, T ms; N cells from the
  world cache: to be confirmed on the live world before the line is committed to)`: the decision of a drawn way in;
  then `flight: drawn entry: the proof of drawn in 2 stands on the live world (N cells the same)`, `flight: drawn entry:
  onto the line of drawn in 2 N blocks before its hand-over window (the lead-in), ...`, `flight: drawn entry: on the line
  drawn in 2 N blocks before its roof (...): inside what the proof flew, the follower has it to the touchdown`, `flight:
  drawn entry: the touchdown begins (...)`, `flight: drawn entry: standing N from the goal along drawn in 2: ...`.
- `-> no drawn entry: the landing as without it`: every line's proof was refused (a block by the goal, `the way in
  climbs`, the cliff beside the lead-in); the flight lands by the mouth. `go-around 1: the drawn entry drawn in 2 missed
  (...)`: the cruise did not come down onto the lead-in; once is the price of a lap, twice gives the entry up.
- `fly: hop: to <goal> under the roof (rockets that burn 19 to 31 (flight duration 1) ticks): N cells looked at in T ms;
  hop 1 (N blocks of line, N cells of the flood to the cell 0 0 0 from the goal's, a berth of 0.9, N from its lowest to
  its highest): standing within N of the goal at burns of 25, 19, 31, 22, 28, ... -> along the drawn line hop 1 to the
  touchdown 0 0 0 from the goal's cell (19 simulated, T s)` or `-> a piece: ...; the trip asks again from there`: the
  decision of a hop; `-> no hop` with its reason (`no way under the roof`, `too short to fly`, a refusal at a burn).
- `fly: to <goal> (N blocks): ..., a hop along the drawn line hop 1 under the roof to a touchdown at <cell> (about N
  ticks; no climb, no cruise)`; in the flight `hop: N of N blocks along the drawn line hop 1 after N ticks, N rockets (at
  most N off it, slowed N ticks, ...): the touchdown's flier has it from here`; `drawn entry: standing N from the goal
  along hop 1: ...`; `flight: landed ... touchdown vy -0.1x`.
- `process: stand started (was <what had the body>)`, the decision's line, then `process: fly started`: the hold. No
  `goto` line of another walk between a stand and its decision's line; no `goto {...}: ok after` of hundreds of blocks
  to the goal with no `fly:` line while it ran (a walk that did not ask); no `no hop from where the walk stopped` right
  after `only 2 of air over the start` (a stop without the jump's head room).
- `comes down with a fall of N blocks counted ...: refused`: a hop line the sink rule does not save.
- `flight: rocket lag: ...`: the lag of the flight's rockets; `a burn's end is taken as seen 4 ticks late` or more
  means late flights are added to every hop's proof.
- `still in the entry after 320 ticks: refused`: a hop whose entry part never ends in the proof (all three lines of the
  first decision after a teleport once, then `fly: way out: ... a piece of it`).

## Tests

- `bot/test/unit/skills/fly-drawn-exit.test.ts` (synthetic caves): a straight passage; a passage with a bend; a shaft
  straight up through a mesa (the line under it and up, the climb straight up out of it); a hall with two exits (both
  drawn; the first line refused, the other exit's is flown); a sealed cave, a crack one cell wide and a start under two
  of air (no line: the takeoff's other lines as without the option); a wall set across a line after it was drawn (the
  proof refuses it; flown all the same, the follower stops short and lands under the roof).
- `fly-route-cap.test.ts`: the planner has a whole plan from the corners and the middle of the band onto the stack's
  slot and into the room; the stack's hand-over inside what the tracker lands from at eleven pairs of burns; the room
  300 out at five (in the band, no rocket while landing, at most 100 ticks with the tracker); the stack's whole flight at
  the four pairs that ended in rockets round the platform (no plan "blocked" by its own touchdown, no rocket); the hole
  under a correction. Its whole flights run the planner on a node budget with no wall clock: the same flight on any
  host. `fly-route-landing.test.ts`: the whole trips of 300 blocks.
- `fly-learned-entry.test.ts`: the first pass from 16 to 36 over the lead-in; the touchdown's order.
- `bot/test/unit/skills/fly-drawn-ways.test.ts` (synthetic caves): the taut line (straight where free, bent at a sill and under a low roof,
  inside its bands); the speeds (a level line the most, a falling line a block a tick, a top the least and less already
  before it). A tunnel 200 blocks long with three bends, the first over a top (a ramp up 24 at 45 degrees, a sill, as
  steep down the far side, a bend north, a bend west): without the speeds the follower loses it at a burn of 9, with
  them it is flown out at 9, 12, 15, 18 and 21; the lines drawn at once and rolled one by one. A drawn entry into a hall
  through a mouth above it (drawn from the touchdown outwards, in the open at least the hand-over's length, no rocket,
  proven, flown to standing from the window's start, middle and end); refused where the hall's only opening lies under
  it (`climbs`) and where it is sealed. The flood to a cell (aimed, and no wandering of the open air for a hall that is
  not joined); a hop between two halls joined by a straight passage (the last rocket's place and the flier's, the
  proof's 19 simulations, flown at 9, 15 and 21 to standing by the goal with no hit), by one with a bend, and by one
  that climbs 14; a way too short to fly; a block set across the line after it was drawn (the proof refuses the hop;
  flown all the same, the follower stops short and comes down with no hard hit); a chain of three hops, each drawn and
  proven from where the last one stood. The settings' defaults.
- `fly-under.test.ts` (a synthetic tunnel): the burn by flight duration, the hotbar's range, the proof's burns (the
  plain rocket's as they were), the last rocket's place for a crafted rocket. A hop decided on two layers: the whole way
  in the live model (one hop, proven at 25, 19, 31 ...); the live model ending on the way (a piece: standing short of
  its end, every point of its line in the live model, flown at 19 and 31 to standing with no hit; then the rest as one
  hop once the chunks are there); no live model (nothing flown, the line says where it ends); a block only the live
  model has (across the passage: no way; beside it: the line goes round, through no cell of it); where the live model
  ends and the floor under the way. The flood to a cell with a canopy 200 by 200 beside the cave's mouth: found in
  under 30 000 cells.
- `bot/test/unit/skills/fly-hop-walk.test.ts`: a body that a walker moves 0.2 a tick while nothing holds it: a decision of 60 ticks asked the
  old way comes 12 blocks behind the body; held, it is asked from where the body came to rest and the answer is fresh;
  a fight in the middle makes one answer stale and the second is flown; a fight again and again ends after two
  questions with the line; a body never given back, a stand that was stopped, a decision with no answer, an answer with
  no proven start. The stand on the real process manager: it pauses a chore and an older command and gives the body
  back, the guard takes it and returns it, it is dropped after its longest time, an automatic trip's stand ranks low and
  drops no pending home return; the walk's own process with a fight on when the walk is asked for. What a walking body
  asks: a hop may be there (the whole way; a piece), and why not (no way, too short a line, 2 of air over the start, no
  live model). The rocket lag: none measured, a local server's numbers, one slow packet in forty, a far server, the cap;
  the rocket hand measuring an entity's lag, a written-off rocket's, and a burn's ticks from use to removal. A passage
  with a top: the same burns flown with the end seen 2 and 14 ticks late stand in two places; the proof flies nothing
  more up to 3 ticks, 8 flights more at 4, and refuses the line at 14 with the burns in its words. A chute (a fall of 35
  blocks at a block a tick, the goal 4 blocks from its foot): flown as before the sink rule, one of the proof's own burns
  lands by the touchdown with 36 blocks of fall counted and the old proof clears the line; the proof that counts the
  fall refuses it with its line; with the sink rule all 13 burns land free and by the touchdown. On the private fixture
  (`F22_CAVE_DIR=<the fixture> pnpm vitest run --project unit test/unit/skills/fly-hop-walk.test.ts`): from cave_end
  with the whole way live, 30 seeded flights with the end seen 2 ticks late all stand; seen 6 late two or more end
  `roof` between 45 and 70 % of the line; the proof clears the line at 4 and refuses it at 6. Without the fixture one
  case is skipped.
- `fly-learn.test.ts`: the recorder and `!learn`.
- `bot/test/e2e/fly-cave.test.ts` (the replica, bds-fly2): `FLY_CAVE_EXIT=1` (tripOut along a drawn line),
  `FLY_CAVE_DRAWN_ENTRY=1` (trip C and the round trip along a drawn way in), `FLY_CAVE_ONLY=under` (cave_start to
  cave_end by `!goto`; `FLY_CAVE_UNDER=<a>,<b>` another pair; `FLY_CAVE_HOP=0` for the setting off),
  `FLY_CAVE_ONLY=hopwalk` (the trip asked for while an older walk has the body, each way; `FLY_HOP_BEFORE=1` as before
  the decision standing; `FLY_HOP_LATE=0` the proof's late flights off), `FLY_ROCKETS=crafted` (the kit's rockets crafted
  by the bot, as a player's are), `FLY_CAVE_PLAIN_BURN=1` (crafted rockets taken for plain ones), `FLY_CAVE_OUT_FROM=<waypoint>`
  (the trip out begins there), `FLY_CAVE_REPORT=<file>` (writes the table, which a passing run does not print),
  `FLY_BDS_PORT` (the relay's port). The replica's box is built from a fixture with
  `FLY_CAVE_REUSE=surroundings FLY_CAVE_PART_CHARS=1500`, then `FLY_CAVE_REUSE=1 FLY_CAVE_STYLE=1`; `FLY_ENV=burn` measures the rockets' burn.
- The gates a change here runs: fly-route-land and fly-route (bds-fly3), fly-walk, fly-land, fly-course, fly-cave,
  fly-wear, fly-open (bds-fly2), lint, the unit suite.
