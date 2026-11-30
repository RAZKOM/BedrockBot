# 0091: Windows beside the walk (Track F17)

Date: 2026-11-15 (addenda: Track F18 and Track F19, 2026-11-16). Status: accepted; behind the setting `flyCaveWindows`, default
off (decision 9). Builds on
[0067](0067-long-range-flight.md) (the corridor executor), [0069](0069-cave-flight.md) (the cave style's windows under
a roof), [0082](0082-drawn-entries-and-hops.md) (the hop and the walk's re-check) and
[0088](0088-a-walk-keeps-to-its-way.md) (the walk after a landing keeps the landing probe's way). It is a new record,
not an addendum to 0067 or 0069: the corridor executor and its windows do not change, and the windows here are laid
along a walk's own way, not along a coarse corridor. Details and numbers: [../flight.md](../flight.md) "Windows beside
the walk (Track F17)".

## Context

The owner's goal: a trip flies where it can and walks the rest, and is never slower for the flying.

On the Realm, `!goto` trips from the open to goals deep in a cave under a mountain fly to the cave's mouth, land and
walk the rest: 76 to 166 blocks of path on five goals, 31 to 62 s of walk (offline, closed loop). Found:

- **Nothing after the landing asks for a window.** The corridor executor's windows under a roof serve `!fly` alone. The
  walk's re-check (Track BL, F9e) asks only for a hop, only while the goal is more than 48 blocks off in a straight line
  and only on a walk that starts more than 72 off: three of the five landings were 38 to 66 blocks from their goals
  and were never watched; on the other two, the hop is whole only 82 and 107 blocks in, where the goal is 24 to 43
  off and it is no longer asked.
- **The passage.** 4 or 5 nodes under open sky, 24 to 33 nodes 2 or 3 high over the feet (no takeoff: every proof
  `every primitive from every reached state hits`), then a passage 5 or more high and wide.
- **The tall passage's windows do not fly.** Proven at the live budget (2 s), the windows there came within 0.20 to
  0.28 of the walls; the corridor's proof rule (0.15) takes them; flown (three goals, n 10 a kit), 47 of 50 bailed out
  and the worst run took 5.0 of damage. The runs were 0 to 20 % faster for all that (a bail-out ends farther along),
  which is no reason to fly them.
- **The bore's windows bail out on clean ground** (the corridor e2e's trip offline, 8 burns: the first window landed
  on 2). A plan is robust to the burn's two ends only; the tracker re-times its reference to the burn it reads, and for
  a burn between the ends that reference runs into the floor or the roof. The body, clear of it, is then off it by
  more than `bailError` and bails out; a re-plan asked from ahead starts inside the solid and finds no edge at all.
  A fast window into a bend bails out on its forecast (the controller steers towards a reference in the wall).
- **A way that winds back.** The corridor window takes the via point nearest the body by the plane as the first ahead
  (`firstAhead`). On a way that comes back past its start a wall away, a window from the way in took its first goal in
  the way back, across 8 blocks of stone, and every proof of it hit.
- **The walk keeps to no middle.** On the test server the landing probe's way through a 3 x 3 bore ran along its side
  row: the body standing in its cell is 0.2 from the wall, inside the margin of 0.3, and every proof from it came back
  `every primitive from every reached state hits` at its 13th node.
- **A burn left at the landing.** Offline on the made-up hook cave (the e2e's), plain rockets: 6 of 10 windows bailed
  out and 3 hit the wall (1.1 to 2.9): their plans entered the landing stage with a rocket still burning (1.52 to 1.56
  blocks a tick). Every corridor window that landed had its burn out there.
- **A window round a bend.** On the test server a proven window round the hook cave's bend ended on the floor at its
  corner, 3 of its 7 goals in; offline the bore's bend window bails out before and after the tracker's rule.

## Decisions

1. **The walk handed a way looks for windows beside it** (`chat/commands-fly.ts wayWalk`, `fly/cave/waywin.ts`), with
   `flyCaveWindows` on, `flyCave on` and the route planner on. Only a walk handed a whole way (decision 0088's) does;
   a walk with none, or the setting off, is what it was.
2. **The window is laid from the way.** The scout takes the first node at least `WAY_LEAD_S` 2.5 s of walk ahead of
   the body and `WAY_RETRY_BLOCKS` 6 past the last start tried, pulls the way from it tight into via points, and lays
   the cave style's corridor window over them (at most 96 blocks), landing on a standable node of the way.
   - No start with less than `WAY_HEAD_MIN` 3 of head room over the feet, and the stretch ends before such a node.
   - The stretch ends before its way winds back past its start (`wayWindsBack`: the via before the first that lies
     no farther from the start by the plane than the first via).
   - The stretch ends before its way turns more than `WAY_TURN_MAX` 60 degrees off its first heading (`wayTurns`): a
     window lands before a bend and the next one starts beyond it.
   - The takeoff, the via points and the stretch's end are in the middle of the passage by their nodes (`wayMiddle`:
     of the node's cell and its 8 neighbours that are dry floor with `WAY_HEAD_MIN` of head room, the one whose nearest
     wall at the body's height is farthest); the walk steps across to the takeoff cell when it stops.
   - The margin is the passage's (`boreMargin` of the least head room and the least width across the way, measured
     across it).
3. **A window is flown only on a proof that keeps its margin and lands unpowered** (`wayProven`): complete, robust to
   the burn, at least the window's margin from every solid all the way (not the corridor's 0.15), and its landing stage
   begins with every burn out (`wayLandsUnpowered`). Why: the tall passage's and the hook cave's numbers above; on the
   corridor world the proofs that landed kept 0.30 to 0.34 of a 0.3 margin and had their burn out at the landing.
4. **A window is flown only when it pays** (`wayGate`). The walk is priced as the landing search prices it (the probe's
   ticks at `PATH_PACE`; the closed-loop walk is 1.18 to 1.25 times that, so the gate leans to walking). The window
   costs the plan's ticks, `WAY_OVER_S` 2 s, a proof again from where the body stopped when it stopped more than 0.3
   off the start, and with `flyLandMobs` the landing's hostiles (`cellPrice`). It must save at least `WAY_SAVE_MIN_S`
   4 s and `WAY_SAVE_SHARE` 35 % of the walk's price, with `WAY_ROCKET_RESERVE` 2 rockets left after the plan's.
   Why the margins: a bail-out loses at most its own flight, and the share keeps the expected saving over zero for
   bail-outs up to about 3 in 10.
5. **The proof runs while the body walks**, in the route worker, at the cave style's budget (`WAY_PROVE_MS` 2 s, 80 000
   nodes), on the burn of the rockets at hand. At most `WAY_PROOFS_MAX` 24 proofs and `WAY_BAILS_MAX` 2 bail-outs a
   walk. A budget of 5 s took no more windows offline (the lead grows with it, and the starts it passes by are the
   windows that paid).
6. **The takeoff.** On the start node (within `WAY_ARM_NEAR` 0.8 by the plane, Track BL's safe stop) the walk is
   stopped, the body stands still and steps across to the takeoff cell. No window with a hostile within
   `WAY_MOB_REACH` 8 of the body, or with `flyLandMobs` a creeper within 12 of the landing. The window is flown as a corridor window (`flyWayWindow`: `UnderFlyProcess`, the
   proven plan to its first tracker, the health watched as on a corridor trip); a body moved more than `WAY_PLAN_OFF`
   0.5 off the proof's start by the takeoff plans from where it stands. Then the walk goes on along the same way from
   the node the body stands on (0088's rejoin). Under the health of 12 no window is armed again; a death, a `!stop`
   or a pre-emption ends the walk as before.
7. **The tracker's rule for these windows** (`TrackerRules.refClear`):
   - a reference within `PLAN_CLEAR_MIN` (0.05) of a solid does not count towards the `off the plan` bail-out;
   - a re-plan asked from ahead whose reference there lies so is asked from the body's own forecast there (the plan's
     controls flown from the body's state, each step clear), and as before when that forecast meets a solid too.
   The cave style itself does not take it (decision 8).
8. **`!fly`'s corridor is unchanged.** Over the generator's twelve caves the rule landed as many windows (44 of 249
   with, 43 of 242 without) and one wide cave took more damage with it in two runs of two, so it stays the windows'
   beside the walk alone. The bend's forecast bail-out is not changed.
9. **Behind a setting, default off** (`flyCaveWindows`): it changes what the bot does on the Realm, and it takes off
   under a roof. With it off the walk after a landing is tick for tick what it was (the one entry, `plain()`'s
   `wayWalk` call, is behind it; guard test).

## Consequences

- Offline (`way-window-bench.ts`, n 10 a case, each run's flights on their own burns, a start's proof made once a
  case; before = the walk alone; the test host under the live bot's CPU policy):
  - the corridor world: crafted rockets 51.3 s before, 36.9 s p50 after (30.1 to 40.4), 6 of 11 windows on their
    landing; plain rockets 36.6 s (28.2 to 36.7), 10 of 12; no damage;
  - the hook cave (the e2e's), its centre line: crafted 44.1 s before, 32.2 s after (23.4 to 35.2), 12 of 14; plain
    21.8 s (21.1 to 28.1), 18 of 20; its inner side rows (as the server's probe walked it): crafted 42.9 s before,
    32.7 s after, 5 of 6; plain 30.4 s, 8 of 10; no damage;
  - the owner's cave, five goals, either kit (the PC): no window is taken (decision 3), the walk is the walk; by the
    corridor's proof rule 50 windows were taken there, 47 bailed out and the worst run took 5.0 of damage.
- On the test server (`fly-cave-way.test.ts`, the hook cave, `!goto` from the open): 3 runs a side a kit, every
  trip arrived unhurt: plain rockets 45.8 s p50 with the setting off, 39.5 s on; crafted 45.8 and 39.6; every `on` trip
  flew one window of 64 blocks on its landing; plain again on the final tree, 3 a side: 47.8 and 40.1, 3 of 3 on their
  landing. Five more plain trips: 2 windows of 5 ended on the floor short of their landing (no damage, the trips still
  faster than the walk).
- The bore (`bore-bench.ts`, 8 burns, `!fly`'s executor with the rule as a variant): the first window landed on 7
  against 2 and 3 (two runs).
- A proof costs the route worker up to its 2 s while the body walks (4 to 10 a walk on the made-up caves); nothing is
  added before a takeoff from the open.
- Not done:
  - the owner's tall passage is still walked: its windows need a plan robust to the burns between (midBurns, too slow
    at the live budget with crafted rockets) and a controller that does not steer towards a reference in a wall;
  - a bend of more than 60 degrees is walked (the corridor world's plain kit loses about 10 s of 51 by it);
  - a straight window can still end on the floor short of its landing when a rocket burns past the plan (the proof is
    robust to the burn's two ends only); it does not hurt and the walk goes on;
  - the hop is not asked within 48 blocks of the goal (two of the owner's goals have a whole hop there);
  - hostiles on the way not run on a server with mobs (the rules are unit tests).
- **On the Realm** (2026-11-16, `flyCaveWindows` on, five goals deep in a cave from the open, 2 trips each, crafted
  rockets): 10 of 10 arrived, no death, damage 0.9 at the most, no window flown, as offline; the trips took what the walk
  took before (74 to 112 s). The 30 proofs refused there: 12 for a clearance of 0.20 under the margin of 0.30 (109 to
  562 ms each), 12 partial with the node budget run out (1.2 to 1.4 s), 4 with a rocket still burning where the landing
  begins, 2 with no route at all. A goal's second trip proved the same windows again with the same expansions. The
  setting stays on there; it stays off by default.

## Addendum (Track F18, 2026-11-16): the owner's tall passage

On the Realm with the setting on (five cave goals twice each from home, crafted rockets) every trip arrived, no
window flew, and 30 proofs were refused: 12 `clearance 0.20, under the window's margin 0.30`, 12 partial at the nodes
budget, 4 `a rocket still burns where its landing begins`, 2 `no route`. Track F18 asked what holds those windows.
Details and numbers: [../flight.md](../flight.md) "The owner's tall passage (Track F18)".

- The 0.20 is the standing takeoff's: a standing start's first edge is swept on the bare box (the body stands where it
  stands), and a body in its cell is 0.2 from a wall beside it and 0.28 from a corner. After the takeoff the same
  proofs keep 0.41 to 0.65.
- Every complete proof there also enters its landing's stage with its one rocket still burning (windows of 25 to 38
  blocks, the rocket fired in the takeoff, a crafted burn of 19 to 31 ticks or a plain one of 9 to 21), so decision 3's
  landing rule refuses them all.
- Flown at every crafted burn regardless (5 windows, 13 burns each), 3 of 65 landed and 3 hit a wall (up to 6.6).

10. **The reason names what refuses a window, the takeoff apart** (`wayProven`). The landing's rule is judged before
    the margin. The clearance after the takeoff (`RoutePlan.flightClearance`, the search's edges after a standing
    start's first, joined over pieces) is named where it differs. Which proofs fly is unchanged (guard test over every
    combination). A refusal said only one of two reasons, and the one said was the takeoff's, so the cave looked like
    a margin problem when it is a burn problem.
11. **The margin stays the whole plan's, takeoff included.** Judging the margin after the takeoff was measured:
    - the owner's cave unchanged (the landing's rule);
    - the corridor world unchanged;
    - the hook cave's centre line faster (crafted 31.1 to 26.6 s p50, with 6 of 18 windows bailed out);
    - its side rows slower with crafted rockets (30.5 to 32.6 s), no damage.

    The result was mixed for the kit the Realm flies, so it is not taken.
12. **No plan robust to every burn is asked for.** What was tried:
    - midBurns: no proof completes at the 2 s budget, 1 of 9 at 30 s, and that one landed at the nominal burn only; on
      the test host at the live budgets the hook cave lost every window;
    - plans from each burn's end: 3 or 4 of 13 ends have one, even at 5 s;
    - every burn open loop: it refuses the made-up caves' windows too, where the tracker lands 10 to 19 a case.

    The tall passage's windows are about as long as one crafted burn. What would fly them is a window that does not
    start under a full burn (open point), not a margin.
13. **The bench flies a copy of each proof.** The tracker re-times the plan it flies in place. The bench shared a
    start's proof between a case's runs, so each later run flew an earlier run's re-timed reference. Live, a proof is
    flown once (the chain's first tracker). A future proof cache must hand out copies.
14. **`flyBranch` sweeps a takeoff's jump tick without its floor**, as the search does (bench use only).

No setting is added; `flyCaveWindows` and its default are unchanged.

Consequences:

- Offline, the owner's cave (n 10 a kit, either kit), before and after the same: 30.8 to 62.4 s, no window, no damage.
- F17's made-up caves on this bench and main's (n 10 a kit) are within a window a case. The crafted hook cave flies
  fewer windows on the fixed bench (12 against 15) with fewer bail-outs (3 against 7).
- The 2 to 3 high passage: no window is possible under `WAY_HEAD_MIN`, so it stays 3. The way's stretches with 3 of
  head room outside the tall passage save at most 0.8 to 6.5 s, and those worth more than the 4 s gate have lines of 13
  to 23 blocks, under `UNDER_FLY_MIN` 24.
- Regressions on the final tree passed:
  - the e2e `fly-cave-way`, `fly-corridor`, `fly-cave-refill` and `fly-cave`;
  - the unit suite on the test host, three runs of three.
- Not done:
  - a window that lands in the tall passage;
  - a glide window under 24 blocks;
  - the tracker's end check at the nominal burn (2 of 5 land with it, 4 of 5 without, on one window; no change on the
    made-up caves);
  - a server replica of the owner's cave with windows (the live rule is unchanged but for its words; the Realm series
    is the live evidence).

## Addendum (Track F19, 2026-11-16): windows that do not start under a full burn

Track F18 named four ways a window in the owner's tall passage might land: a glide with no rocket, a rocket fired
later, a tracker that trusts the plan at the end of the burn, and a proof cache. Track F19 measured each on the fixture
at every burn, closed loop, and on F17's made-up caves. Details and numbers: [../flight.md](../flight.md) "Windows that
do not start under a full burn (Track F19)".

- One crafted rocket from a standing takeoff carries the body 30 to 50 blocks before its burn ends (plain: 13 to 33),
  and 6.4 more to a stop. The passage's windows are 25 to 44 blocks.
- A glide: 108 windows, none complete (no height to trade from a standing start on the level; the one drop is 1 wide).
- A rocket fired later (the search's edges refused once the landing's stage begins under a burn or fires in it): no
  crafted proof completes on the fixture (12 of 22 do without the rule, all burning into the landing); one plain one,
  flown at every burn, landed once and hit once (7.6). On the made-up caves the walk is the same run for run.
- The plan trusted through the end-of-burn check and the burn's re-plans (a scratch switch): crafted, 13 of 36 landed
  at the plan's own burns against 11, 0 of 120 between them against 2, 7 wall hits against 6; plain alike. From the
  burn's end an unpowered plan exists for 1 to 4 of 13 burns.
- A cache: live, each proof is flown once; nothing to copy.

15. **No window in the tall passage, and nothing new in the walk.** None of the four lands reliably, so `wayWalk` is
    unchanged and `flyCaveWindows` keeps its default. The bar for taking one was F17's gate with every burn of the
    crafted range landed or bailed out unhurt; nothing came near it.
16. **The landing searched unpowered is a bench switch** (`RouteRequest.landUnpowered`, default off; with
    `ChainOptions.rockets` for a glide window and `WayWindowOptions.minBlocks` / `passMin`). Nothing in the bot sets
    them (guard test). They are what `scripts/way-burn-probe.ts` and `way-window-bench.ts --late` measure with.
17. **The end-of-burn check stays as it is.** Trusting the plan through it gained 2 of 36 landings at the plan's burns
    (crafted) and lost 2 landings and gained a wall hit between them; the switch is not kept, since it turns a safety
    check off.
18. **No proof cache.** The bench's start cache replays a proof that stalled at its ms budget for every seed (one run
    of the crafted hook cave read 31.0 s p50 against 23.5 on two reruns): such a case is run twice.

Consequences:

- Offline on the fixture and on the made-up caves (the PC, n 10 a case, both kits): main and this tree the same run
  for run.
- What would fly the passage: about 50 blocks of straight line before the landing's stage (the passage gives at most
  44 of window), or a plan that holds every burn between the ends at the live budget (Track F18: none at 2 s, 1 of 9
  at 30 s).

## Measured

How it works: [../dev/flight-routes.md](../dev/flight-routes.md) "Windows beside the walk". On a recorded Realm cave
(five goals) the landings were 38 to 78 blocks from their goals in a straight line: three were never watched by the
walk's re-check; three goals have no hop anywhere.

### Each kind of stretch, measured

- The corridor world's 3 x 3 bore with `flyCaveWindows`: 11 and 12 windows in 10 trips, 6 (crafted rockets) and 10
  (plain) on their landing; the hook cave 14 and 20, 12 and 18; none hurt. Its bend of 90 degrees was flown in 13 of 19
  windows when the bend rule allowed it.
- `!fly`'s corridor windows in the same bore: the first window bails out short on 5 or 6 of 8 burns, the window into
  the bend on 8 of 8.
- The recorded cave's tall passage: the proofs said 0.20 to 0.28 of the walls (the takeoff's; 0.41 to 0.65 after it,
  and a rocket still burns at every landing); taken by the corridor's rule they bail out (47 of 50, damage up to 5.0).

### The bore (`bore-bench.ts`, 8 burns, the executor from 3 blocks inside the mouth)

The first window landed on 2 and 3 of 8 burns without `refClear` (two runs), 7 of 8 with it; 7 and 8 of 8 trips
arrived; no damage either way. The bend window bails out as before. Over the generator's twelve caves
(`cave-gen-bench.ts --style on,refclear`, 96 trips a side, `!fly`'s corridor windows) the rule landed as many windows
(43 and 44 of 242 and 249) and one wide cave took more damage with it in two runs of two (means 0.39 and 0.10 without,
1.29 and 2.79 with, n 8).

### Offline (`scripts/way-window-bench.ts`, n 10 a case)

On the test host under the live bot's CPU policy (`mac-run.mjs --as-live`, one bench worker):

| case | before (s) | after p50 (min to max) | windows (on their landing) | damage |
|---|---|---|---|---|
| the corridor world, crafted rockets (19 to 31) | 51.3 | 36.9 (30.1 to 40.4) | 11 (6) | 0 |
| the corridor world, plain rockets (9 to 21) | 51.3 | 36.6 (28.2 to 36.7) | 12 (10) | 0 |
| the hook cave's centre line, crafted | 44.1 | 32.2 (23.4 to 35.2) | 14 (12) | 0 |
| the hook cave's centre line, plain | 44.1 | 21.8 (21.1 to 28.1) | 20 (18) | 0 |
| the hook cave's side rows, crafted | 42.9 | 32.7 (31.8 to 42.9) | 6 (5) | 0 |
| the hook cave's side rows, plain | 42.9 | 30.4 (30.1 to 36.8) | 10 (8) | 0 |

On the PC (two bench workers) the same within a second but the hook's centre line with crafted rockets (27.6 against
32.2: on the test host the proofs run out of their 2 s more often). The recorded cave (the PC, five goals, either kit,
10 runs each): 30.8 to 62.4 s before, the same after, no window taken. Taken by the corridor's proof rule (0.15,
`--clear corridor`): 50 windows on three goals, 5 on their landing, 47 bailed out, damage up to 5.0 (crafted rockets),
the runs 0 to 20 % faster for all that. Without `refClear` the windows beside the walk fly the same now that they land
before a bend (the corridor world: 6 and 10 on their landing either way).

How the rules came to be (the PC, n 10 a kit):

- `wayLandsUnpowered`: on the hook cave before it, plain rockets, 6 of 10 windows bailed out, 3 into the wall (1.1 to
  2.9 of damage; the test host: 2.4 and 2.9), every one with a burn left at its landing stage; with it, none hurt.
- `wayTurns` (the trip's p50 at 60 / 120 / 180 degrees): the hook's side rows, crafted 32.7 / 42.9 / 42.9, plain 30.4
  / 42.9 / 33.1; the corridor world, crafted 36.6 / 36.2 / 36.2, plain 36.6 / 26.1 / 26.1.
- `wayMiddle`: on the hook's side rows before it, every proof from a side-row cell came back `every primitive from
  every reached state hits` (no window); with the takeoff alone in the middle the crafted kit's proofs came back not
  robust; with the via points and the end too, as the table.
- The proof's budget: 5 s against 2 s took no more windows (the side rows: plain 8 of 10 on their landing either way,
  crafted 1 window against 5).

### On the server (`test/e2e/fly-cave-way.test.ts`, `bds-fly`, BDS 1.26.60.6)

Every trip flies over the mesa, lands at the mouth 0.01 to 0.02 from its cell and walks the probe's way (153 nodes, 152
blocks).

| rockets | side | arrived (in the chamber) | seconds p50 (min to max) | windows (on their landing) | damage |
|---|---|---|---|---|---|
| plain | off | 3 of 3 | 45.8 (45.1 to 49.0) | 0 | 0 |
| plain | on | 3 of 3 | 39.5 (39.4 to 41.7) | 3 (3) | 0 |
| crafted (`FLY_ROCKETS=crafted`) | off | 3 of 3 | 45.8 (45.3 to 46.3) | 0 | 0 |
| crafted | on | 3 of 3 | 39.6 (39.4 to 40.0) | 3 (3) | 0 |

On every `on` trip 6 or 7 windows were proven; the one taken starts 23 blocks along the way in the 3 x 3 bore and lands
64 blocks on, before its far bend (`the walk 15.6 s, the window 4.8 s (2.8 s of flight, 2.0 s more): saves 10.9 s`),
flown in 53 to 58 ticks on 1 rocket. The others came back partial at the 2 s budget, not robust, or with a burn left at
their landing, and were walked. Plain rockets again on the final tree, beside another e2e on the PC: off 47.8 (45.6 to
47.9), on 40.1 (39.5 to 41.9), 3 of 3 windows on their landing, no damage. Five more `on` trips with plain rockets
before the last tidying: 3 windows on their landing, 2 ended on the floor 1 or 2 goals in (a rocket burning past the
plan, `the body's forecast on its best control collides 5 ticks ahead at 1.49 a tick: bailing out`), no damage, the
trips 41.5 to 43.1 s. Before `wayMiddle` every proof from the probe's way (the bore's side row) hit at its 13th node and
no window was taken (45.4 s); with the middle and windows still running round the far bend, the proofs of the long
windows ran out of their 2 s 3 to 5 goals in (46.4 and 47.9 s), and the one taken once ran round the bend and ended on
the floor at its corner.

### The cost

On the test host under the live bot's CPU policy (10 walks a case): the corridor world 4.4 to 4.9 proofs a walk, p50
129 to 209 ms, at most 2.08 s; the hook cave 4 to 9.5 a walk, p50 72 ms (plain rockets) to 2.0 s (crafted: most run out
of their budget), at most 2.13 s; on the PC the recorded cave 3 to 4 a walk on four goals (none on the fifth), p50 149
ms to 2.0 s. Over the generator's twelve caves the worst tick of a trip was 5.4 to 9.4 ms with `refClear` and 5.5 to
24.8 ms without (96 trips a side; the 24.8 one tick of one cave).

## Open points

- The recorded cave is walked: its tall passage's windows are proven within the margin of its walls at the takeoff and
  land under a burn ("Measured: a passage one burn long").
- A fast window into a bend bails out on its forecast; the windows beside the walk land before a bend of more than 60
  degrees and walk it (the corridor world's plain kit loses about 10 s by it).
- On the hook cave a straight window ended on the floor 1 or 2 goals in on 2 of 11 takeoffs with plain rockets (0 of 3
  crafted) (a rocket burning past the plan, the forecast colliding: the brake, then the sink); none hurt, and those
  trips were still faster than the walk. The proof is robust to the burn's two ends only.
- In a 3 x 3 bore an 80-block window's proof often runs out of its 2 s 3 to 5 goals in with crafted rockets; a longer
  budget did not help.
- On the Realm, cave goals from the open with the setting on: the `fly: the window from` lines say what was proven and
  why it was walked, `fly: window N of the walk` what was flown and how it ended (the series is in "Consequences").
- Hostiles on the way were not run on a server with mobs: the rules are unit tests.
- The hop is not asked within 48 blocks of the goal: two of the recorded goals have a whole hop there that is not flown
  (a hop of 201 to 248 blocks of line for 32 to 73 cells of walk).

## Measured: a passage one burn long

How it works: [../dev/flight-routes.md](../dev/flight-routes.md) "Windows in a passage one burn long". The fixture is
the recorded cave (the PC; the searches are the Realm's: the same starts and the same nodes expanded to the node, e.g.
515 in 109 ms there and here).

- Proofs: every proof that completes (25 to 38 blocks, either kit) burns into its landing; the rest run out of their
  budget 0 to 2 goals in (4 200 to 9 300 expanded at 2 s on the PC; on the Realm the nodes budget, 5 000 to 7 800
  expanded in 1.2 to 1.4 s). The Realm's `clearance 0.20, under the window's margin 0.30` was 12 of its 30 refusals.
- Flown anyway: every complete, robust proof on three of the goals (5 windows), flown on the physics engine by the
  windows' trackers (`cave/bench.ts flyWindow`, `refClear` on) at each burn of the crafted kit's 19 to 31 (65 flights,
  `probe-burns`): 3 on their landing (burns 24 and 25), 62 bailed out, 3 with a wall hit (6.6 of damage at a burn of 20
  on two windows, 1.1 at 30).
- The end-of-burn check: at 25, 2 of 5 land with it; with that check and the controller's end checks switched off (a
  scratch switch), 4 of 5, and 5 of 65 in all with 4 wall hits (11.4). On the made-up caves the same switch changed
  nothing (the corridor world crafted 36.8 s p50 with the checks, 37.0 without; the hook cave 31.1 and 31.0).
- midBurns: on the recorded passage at the live 2 s no proof completes; at 30 s, 1 of 9 did, and flown at each burn it
  landed at 25 alone. On the test host under the live bot's CPU policy (crafted rockets, n 10): the hook cave 13
  proofs a walk, 100 of 130 at the 2 s budget, no window (44.1 s, the walk; without midBurns 31.1 s, 12 windows); the
  corridor world 4.9 a walk, 10 windows against 12, 37.0 against 36.9 s.
- A tube of plans from the burn's end (the plan's controls flown at each burn to 2 ticks past its end, then a plan with
  no rocket on to the landing): 3 of the 13 burns have one at 200 ms, 4 of 13 at 5 s and 400 000 nodes.
- Every burn open loop (`burnsHold`, `--clear burns`): refuses every window on the recorded cave, and every window on
  the made-up caves too at a margin of 0, 0.15 or the window's 0.30, where the tracker lands 10 to 19 a case.
- The margin judged after the takeoff (`--clear takeoff`, the PC, n 10 a kit): the recorded cave and the corridor world
  unchanged; the hook cave's centre line faster (crafted p50 31.1 to 26.6 s, 18 windows against 12, 6 of them bailed
  out; plain 21.6 to 20.6, 19 of 20 on their landing), its side rows slower with crafted rockets (30.5 to 32.6 s, 5 of
  10 on their landing against 8, 6 bailed out; plain 30.5 to 29.2), no damage anywhere.
- The bench on a copy of each proof (the PC, n 10, the live rule; the bench before, then after): the corridor world
  crafted 36.8 and 36.8 s p50, plain 36.6 and 36.5; the hook cave's centre line crafted 29.9 and 31.1 (15 windows, 7
  bailed out; 12, 3), plain 21.6 and 21.6; its side rows crafted 34.5 and 30.5 (7 windows, 6 bailed out; 10, 3), plain
  30.5 and 30.5; no damage.
- On the Realm one window was laid in the dropping stretch (28 blocks, two goals) and both its proofs came back `no
  route: ... every primitive from every reached state hits` in 6 to 18 ms.

Offline, the recorded cave (`scripts/way-window-bench.ts`, the PC, n 10 a kit):

| goal | before | after | proofs a walk, p50 ms (crafted / plain) | windows |
|---|---|---|---|---|
| cave_8 | 57.5 s | 57.5 s | 3, 191 / 417 | 0 |
| cave_9 | 62.4 s | 62.4 s | 4, 235 / 740 | 0 |
| cave_16 | 42.5 s | 42.5 s | 3, 1 699 / 1 813 | 0 |
| cave_17 | 30.8 s | 30.8 s | 0 | 0 |
| cave_19 | 50.1 s | 50.1 s | 4, 2 017 / 2 012 | 0 |

Either kit, every run: no window, no damage, no rocket. Every complete proof's reason is the landing's (`clearance 0.20
at the takeoff, 0.41 to 0.65 after it, but a rocket still burns where its landing begins`; from one start `clearance
0.42 at the takeoff, 0.52 to 0.61 after it`), the rest partial at the budget.

The cost at the live budgets: on the test host under the live bot's CPU policy (one bench worker, crafted rockets, n
10 a case) the hook cave 6.1 proofs a walk, p50 2.0 s, 36 of 61 at the 2 s budget; the corridor world 4.1 a walk, p50
2.0 s, 29 of 41 at the budget; with midBurns 13.0 and 4.9 a walk, 100 of 130 and 39 of 49 at the budget. The live bot
on the recorded cave (the Realm series): complete proofs 109 to 578 ms (229 to 2 683 expanded), partial ones 1.2 to 1.4
s (5 000 to 7 800 expanded), `no route` 6 to 18 ms; 3 or 4 proofs a walk. A proof cache would spare up to 1.4 s a proof
of the worker's time. The words of the refusals are the only live change, so no server replica was built.

Regressions on the final tree (the PC's test servers, BDS 1.26.60.6), passed: `fly-cave-way` on `bds-fly` (1 test);
`fly-corridor` on `bds-fly3` (5); `fly-cave-refill` on `bds-fly` (4); `fly-cave` on `bds-fly2` (8, 2 skipped without the
recordings; the standing replica, `FLY_CAVE_REUSE=surroundings`). The unit suite passed three runs of three on the test
host (3 125 each).

## Open points: a passage one burn long

- The tall passage is walked. A window there needs a plan that holds every burn of a crafted rocket fired at the
  takeoff, and the windows are as long as the burn: the next lever is the energy, not the margin.
- A glide down the dropping stretch before the tall passage (27 blocks of way, 13 down, its line 20 blocks, up to 6.1 s)
  and the last 31 blocks of one goal's way (up to 6.5 s): both under `UNDER_FLY_MIN`; a window beside the walk could
  take a shorter minimum of its own when it fires no rocket. Not built.
- The tracker's end check at the nominal burn costs a landing in two at 25 on the recorded cave and nothing on the
  made-up caves; a check that trusts a plan proven at that end is untried (tried in "Measured: windows that do not
  start under a full burn": not kept).
- The hop near the goal was not looked at again (on two goals a hop of 201 to 248 blocks of line for 32 to 73 cells of
  walk).
- The Realm: the `fly: the window from` lines now carry the landing's reason and the clearance after the takeoff.

## Measured: windows that do not start under a full burn

How it works: [../dev/flight-routes.md](../dev/flight-routes.md) "Windows that do not start under a full burn". The
probe (`scripts/way-burn-probe.ts`) on the PC; 13 flights a window (every burn of the kit's range).

- A glide window (no rocket; windows of 12 blocks and up from every second node): 108 windows, 0 complete. 57 refuse at
  once with `the goal is above what the rockets in the hand can buy`, 51 end in `no route: ... every primitive from
  every reached state hits` in 3 to 20 ms. The one stretch that drops (20 blocks of line, 14 down, on three of the
  ways) is 1 wide (its margin 0.12): no glide there even at a margin of 0; the proof with rockets there has no route
  either at its margin, and at a margin of 0 one completes 0.03 from the wall.
- A rocket fired later (`RouteRequest.landUnpowered`; windows of 24 blocks and up from every third node: 22 windows on
  four ways, the fifth lays none):

  | kit | the live proofs: complete, proven | with the rule: complete, proven | the rule's complete ones flown at every burn |
  |---|---|---|---|
  | crafted | 12, 0 (each burns into its landing) | 0, 0 | none to fly |
  | plain | 12, 0 (each burns into its landing) | 1, 0 (not robust) | 13 flights: 1 landed, 1 hit (7.6) |

  The rest run out of the 2 s budget 0 goals in; at 10 s, 0 of 2 goals (30 720 expanded). On the made-up caves the rule
  proves a few more windows (crafted: the hook cave's centre line 5 to 8 of 26, its side rows 5 to 7 of 25, the
  corridor world 27 to 28 of 41; plain 9 to 9, 9 to 10, 29 to 29; flown at every burn none hit, against one of 0.5
  without), but the walk with the scout is the same run for run with it and without (`way-window-bench.ts --late`, n 10
  a case, both kits, the three walks): the windows the scout lays there are 52 to 70 blocks, and their proofs land
  unpowered already.
- The plan trusted at the end of the burn (a scratch switch), the fixture's 12 complete live windows a kit at every
  burn:

  | kit | at the burns the plan was proven at (its ends and nominal) | at the burns between |
  |---|---|---|
  | crafted, as the bot flies | 11 of 36 landed, none hit | 2 of 120 landed, 6 hit (4.8 at the most) |
  | crafted, the plan trusted | 13 of 36 landed, none hit | 0 of 120 landed, 7 hit (6.0) |
  | plain, as the bot flies | 10 of 36 landed, none hit | 9 of 120 landed, 14 hit (7.8) |
  | plain, the plan trusted | 15 of 36 landed, none hit | 10 of 120 landed, 17 hit (7.5) |

  From the plan's state 2 ticks after each crafted burn's end, an unpowered plan to the window's landing or to any
  standable node of the way within 30 nodes ahead (300 ms each) exists for 4 of the 13 burns on one window and 1 of 13
  on another (3 or 4 of 13 at 5 s, "Measured: a passage one burn long").
- The bench's start cache: on one run of the bench the crafted hook cave's proof from one start stalled (64 expanded in
  2 033 ms, where the same search finishes in well under a second) and the cache replayed that partial in 9 of 10 seeds:
  p50 31.0 s against 23.5 s on two reruns.

Offline, before and after (`scripts/way-window-bench.ts`, the PC, n 10 a case):

| walk | kit | before | after |
|---|---|---|---|
| the recorded cave, five goals | either | 30.8 to 62.4 s, no window, no damage | the same, run for run |
| the corridor world | crafted / plain | 36.6 / 36.5 s p50 | 36.6 / 36.5 |
| the hook cave's centre line | crafted / plain | 23.5 / 21.6 (one run 31.0, above) | 23.5 / 21.6 |
| its side rows | crafted / plain | 30.5 / 30.4 | 30.5 / 30.4 |

No damage in any case. With the switches off, the search, the trackers and the scout fly as before, run for run.

The cost at the live budgets (the test host under the live bot's CPU policy, `mac-run.mjs --as-live`, one bench worker,
n 10 a case):

| walk | kit | proofs a walk | p50 | at the 2 s budget | the walk, p50 |
|---|---|---|---|---|---|
| the hook cave's centre line | crafted / plain | 6.1 / 4.0 | 2.0 s / 44 ms | 36 of 61 / 9 of 40 | 31.0 / 21.7 s |
| its side rows | crafted / plain | 7.0 / 7.0 | 2.0 s / 43 ms | 40 of 70 / 20 of 70 | 30.5 / 30.4 s |
| the corridor world | crafted / plain | 4.0 / 4.4 | 2.0 s / 0.5 s | 27 of 40 / 9 of 44 | 36.6 / 36.5 s |

The same as before the switches (the hook cave 6.1 proofs a walk and 36 of 61 at the budget, the corridor world 4.1 and
29 of 41). On the test host the crafted hook cave reads 31.0 s on both runs (31.1 before): the proof from the start
that stalled once on the PC does not finish inside 2 s on that CPU.

Regressions on the final tree (the PC's test servers, BDS 1.26.60.6), passed: `fly-cave-way` on `bds-fly` (1 test; its
refusals read `clearance 0.42 at the takeoff, 0.43 after it, but a rocket still burns where its landing begins`);
`fly-corridor` on `bds-fly3` (5); `fly-cave-refill` on `bds-fly` (4); `fly-cave` on `bds-fly2` (8, 2 skipped without the
recordings; `FLY_CAVE_REUSE=surroundings`). The unit suite passed on the PC and three runs of three on the test host
(3 154 each).

## Open points: windows that do not start under a full burn

- The tall passage is walked, and with these rockets that is right. A window there must either fly about 50 blocks of
  straight line before its landing (the passage gives at most 44 of window), or land under the burn, braking on the
  rocket, with a plan that holds every burn between the ends (none at the 2 s budget, 1 of 9 at 30 s). A search an
  order of magnitude faster at that, or a passage of 57 blocks or more, is what would fly it.
- The hop within 48 of the goal and windows on other caves with longer straight stretches are where a window beside the
  walk can save time; neither was looked at.
- The bench's start cache replays a stalled proof for every seed; a bench that proved a budget-bound start again each
  seed would not.
