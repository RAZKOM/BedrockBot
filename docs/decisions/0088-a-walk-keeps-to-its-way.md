# 0088: A walk keeps to its way (Track W2 way)

Date: 2026-11-15. Status: accepted; no setting (see decision 9). Builds on [0066](0066-coarse-layer.md) (the coarse
layer and its corridor), [0072](0072-reachability.md) (the walk's reach and its probes) and the landing search that
prices a landing by the probe of its walk (docs/dev/flight-landing.md "The walk priced by its path"). It is
a new record, not an addendum to 0066 or 0072: neither the corridor nor the reach rules change. The navigator gains a
way that it keeps across re-plans, and the flight hands it one. Details and numbers:
[../pathfinding.md](../pathfinding.md) "A walk keeps to its way (Track W2 way, decision 0088)", and
[../flight.md](../flight.md) "The walk after a landing takes the probe's way".

## Context

The owner's goal: a trip flies where it can, and walks the rest by the way a player would take, once, without turning
back.

On the Realm (2026-11-14 and 15), trips to five goals deep in a cave under a mountain landed at the cave's mouth. The
landing search had probed the walk from the landing cell to the goal, 76 to 166 blocks of path, and the trip walked the
rest. That walk went wrong in three ways:

- The end lines said 141 to 214 blocks for probed paths of 112 to 167.
- Twice in 12 trips it turned back to its landing cell, after 98 and 169 ticks.
- Once it wandered: 298 blocks in 7 plans, two fights, three `dive` move timeouts, and 355 s where three repeats of
  the trip took 101 to 154 s.

The live log had only each goto's end line.

Reproduced offline with the reach bench's closed loop over a world-cache extract of the cave (`walk-way-bench.ts`, the
live walking settings and the worker's budgets):

- **Farther: another unit.** The end line's `blocks` is every tick's 3D motion. The probe's is the polyline of its node
  centres. Offline, the walk's own path was 0.93 to 0.99 of the probe's in the probe's unit. Its motion was 1.26 to
  1.37 of it, which is what the Realm's end lines show (1.25 to 1.28).
- **The turn back and the wander: hostiles round the way.** Their costs pushed the walk's first full search past its
  budget, and it ended partial 14 nodes out. The plan-ahead from that end took its best partial end 160 nodes down a
  side passage. The next plan came back. With two zombies on the probed way: 2.3 times the probe's blocks, and 36 turns
  back in 12 of 20 runs on two goals. The probe has no hostile costs, so it had found the whole way.
- **The dive.** A body on a pool's dry rim over a `dive` node sneaked: the follower's sink rule for a body above the
  node. A sneaking body does not step off an edge.
- **A drop beside lava.** The follower creeps off it (about 60 ticks), longer than the move's timeout (34). The retreat
  after the timeout turned the body back onto the step it had left.

## Decisions

1. **A goto can be handed a way** (`GotoOptions.way`). When the body stands on one of its nodes, the way is walked from
   there with no search. On a node means within `WAY_ON_H` 1 by the plane and `WAY_ON_V` 0.6 by height. Not a level
   off: a resumed walk beside its way, 1 block over a node left by a drop of 3, fell 4 and was hurt.
2. **Off the way, the body rejoins it or plans afresh.**
   - Off the way by up to `REJOIN_MAX` 8 blocks, a small in-thread search rejoins it: any node from the nearest plus
     the distance, rounded up, to `WAY_AHEAD` 48 past the last node passed. Its budget is `REJOIN_NODES` 6000 nodes and
     `REJOIN_MS` 120 ms.
   - Farther off, or with a node of the way no longer standable, the goto plans afresh as before.
   - Any re-plan other than the start, a correction or off_path drops the way.
3. **A fresh plan replaces a kept way only when it is clearly shorter.** The goto's ordinary search runs beside a handed
   way at the start. Its plan is taken only when it is shorter in blocks of path than the way's rest by `KEEP_MARGIN`
   0.2 of it and by at least `KEEP_MIN_BLOCKS` 8 blocks, with no more actions than the way. It is spliced in where the
   two meet; if they do not meet, the goto re-plans from where the body is.
   - Why 20 %: the walk's own plans and the probe's differ by 3 to 8 % on the same ground, and the walk's own differ
     with their budget. 20 % is over twice that.
   - Why 8 blocks: on a short way, 20 % is within what the moves' own costs decide.
4. **A walk taken up again goes on along its way.** An interrupted goto that was walking a kept way remembers the rest
   of it for `RESUME_KEEP_MS` 180000 ms. `GotoProcess` asks the goto again with `resume` after a pre-emption, and the
   goto takes that way as a handed one, for the same goal only.
5. **The goto's own way is kept only where the body stands on it.** A goto's own plan that reaches the goal is a kept
   way. After a correction or off_path it is walked on only when the body stands on one of its nodes, from `WAY_BACK` 4
   behind the last node passed to `WAY_AHEAD` 48 ahead. Off it, the goto plans afresh, as before. A rejoin there makes a
   kink that pure pursuit cuts across, which gave a second off_path in the open (the nav-offpath shove case).
6. **No corridor at the start while a handed way is walked.** The coarse layer's corridor is asked only once the way is
   dropped.
7. **One INFO line a plan** for a walk to a place: the reason, the kind (`interim`, `final`, `ahead`, `rejoin`,
   `beside the way`, `the way`), the status, nodes, the blocks of its path in the probe's unit, expanded, ms, and where
   it ends. Each decision of decisions 1 to 5 also has a line of its own.
8. **The follower's two fixes.**
   - The move timeout counts the creep off a drop beside lava (`DROP_CREEP_TICKS` 30 added to the move's estimate).
   - On dry ground over a dive node the sink rule is skipped, so the body walks off the rim and sinks once wet.
9. **No setting.** A goto with no way handed walks as before:
   - offline, tick for tick on the five goals;
   - the nav unit suites and the nav e2e unchanged.

   A handed way is walked only when the body stands on it or within 8 blocks, and it is dropped when it breaks.

## Consequences

- With the probe's way handed, offline, 10 runs a goal: the walk is 1.007 to 1.018 of the probe's blocks, with no turns
  back, with or without hostiles on the way. A walk interrupted and resumed beside its way: 0.991 to 1.031 (the PC and the test host alike), no turn
  back, no damage.
- The probe's way can be a little slower than the walk's own plan, up to 5.3 s on one goal of the five. The probe takes
  no long falls, and its way was not clearly longer, so it is kept.
- The probe plans with no hostile costs. The body walks its way past a hostile that its own plan would have gone round,
  and the guard deals with one that comes close.
- The search beside the way costs what the goto's own first search cost before, and it runs while the body walks. A
  rejoin is a search of some tens of nodes.
- On the Realm (2026-11-15, deployed): 10 night trips to the five goals, nine walks handed the probe's way, all
  arrived, no turn back and no wander; eight walks interrupted by the guard went on along their way (one rejoin of
  8 nodes from 3.9 blocks off).
- Not done:
  - a way from anything but the landing probe (a learned path, a corridor's) is not handed;
  - a hostile does not make a kept way give way.

## Measured

Rules: docs/dev/pathfinding.md "A walk keeps to its way".

The Realm walks that started it (2026-11-14 and 15): 17 walks from a flight's landing at a cave's mouth to five goals
deep in a cave under a mountain; the landing probe had found the whole walk (76 to 166 blocks of path). The end lines
said 141 to 214 blocks for probed paths of 112 to 167; twice the walk turned back to its landing; once it wandered for
355 s where three repeats took 101 to 154 s. Offline with one zombie on the probed way at 0.3 and one at 0.6 of it,
walking towards the body: on cave_8, 342 blocks of path for a probed 149, in every run; on cave_19, 314 for 134 in 2 runs of 10
(the search's budget decides); 36 turns back in 12 of those 20 runs.

The closed loop over the cave's extract (this PC, 2026-11-15, 10 runs per goal and case, every run arrived, no damage;
blocks of path walked against the probe's, in the probe's unit, p50 / max):

| case | cave_17 | cave_16 | cave_19 | cave_8 | cave_9 | turns back |
|---|---|---|---|---|---|---|
| before, nothing in the way | 0.966 | 0.986 | 0.985 | 0.933 | 0.983 | 0 |
| before, two zombies on the way | 1.099 | 1.064 | 1.015 / 2.352 | 2.292 | 1.019 | 36 in 12 runs |
| after, the probe's way handed | 1.018 | 1.013 | 1.010 | 1.007 | 1.009 | 0 |
| after, two zombies on the way | 1.018 | 1.013 | 1.010 | 1.007 | 1.009 | 0 |
| after, no way handed (a plain `!goto`) | 0.966 | 0.986 | 0.985 | 0.933 | 0.983 | 0 |
| before, the walk interrupted and resumed | 0.979 | 0.985 | 0.985 | (not interrupted) | 0.984 | 0 |
| after, the walk interrupted and resumed | 1.031 | 1.012 | 1.010 | (not interrupted) | 0.991 | 0 |

The interrupted walk: a zombie 5 blocks beside the probed way at 0.3 of it. Once the body is within 8 blocks of it, the
goto is cancelled. The body walks to the zombie, stands 40 ticks, the zombie is gone, and the goto is asked again with
`resume`. On cave_8 no standable cell lies 5 off the way there, so that walk was not interrupted. After the resume, the
walk rejoined its way in 4 to 6 nodes (a search of 6 to 34 nodes, 0.6 to 7.5 ms on this PC). No damage. Before
`WAY_ON_V` was 0.6, the resumed walk took 1 HP in every run.

- Seconds, before against after, nothing in the way: cave_17 30.3 against 31.0; cave_16 40.8 against 41.3; cave_19
  48.1 against 51.5; cave_8 52.6 against 57.9; cave_9 57.6 against 62.3. The probe's way is a little slower: it takes
  no long falls (on cave_8 a stair of drops beside lava, against the walk's own fall).
- With the zombies, before against after: cave_8 106 s against 57.9 s; cave_19 53.4 s (95.4 in the 2 runs that went
  down the side passage) against 51.0 s.
- Plans a walk, after: 2 or 3 (the way, the search beside it, and on cave_9 a plan-ahead from the way's partial end).
  Before: 2 to 4, and 4 to 6 with the zombies.
- A plain `!goto` (no way handed) walks tick for tick as before.

On a server (`test/e2e/nav-way.test.ts`, the cave's extract rebuilt round the five walks, a box of 171 x 198 x 162,
this PC, 2026-11-15, 10 runs a goal and side, every run arrived, no damage, no turn back):

| side | cave_17 | cave_16 | cave_19 | cave_8 | cave_9 |
|---|---|---|---|---|---|
| before: blocks against the probe's / s | 0.966 / 28.3 | 0.986 / 40.6 | 0.988 / 47.0 | 0.941 / 51.3 | 0.991 / 56.7 |
| after: blocks against the probe's / s | 1.018 / 32.1 | 1.013 / 42.3 | 1.010 / 48.3 | 1.007 / 54.9 | 1.008 / 58.6 |

The probes found the same paths as offline (to 0.1 blocks), so the rebuilt cave is the extract's. The same walks
interrupted on the server (`NAV_WAY_GUARD=1`, 10 runs a goal and side; bds-cache is peaceful, so the guard's fight is
stood in for: at 0.3 of the way the goto is cancelled, the body walks to a cell 5 off the way, stands 40 ticks, and the
goto is asked again with `resume`; on cave_8 no such cell): every run arrived, no damage, no turn back; before 0.986 to
1.031 of the probe, after 1.008 to 1.074; every resumed walk took its way up again (it stood on the way, or rejoined it
a few nodes on); after took 0 to 3.9 s longer than before (a fresh plan from the side cell is a little shorter than
going back onto the way, but not by 20 %, so the way is kept).

On the test host under the live bot's CPU policy (`--as-live`, `--speed 1`, 2026-11-15, the same cases, 10 runs each):
after 1.007 to 1.031 of the probe's blocks, interrupted or not, with no turn back and no damage; before, with the
zombies, the walk went down the side passage on cave_19 in every run (2.39 of the probe, 30 turns back in 10 runs), on
cave_8 0.98; the search beside the way took 0.46 to 2.0 s in the worker while the body walked (the walk's own first
search before: 0.5 to 2.0 s); a rejoin 2 to 33 ms in-thread; 7 of 262 probes ran out of their budget in a job's first,
cold run (then no way is handed, and the walk plans as before).

The reach bench at the live settings (`--config live --place off --speed 1`, worlds 1 to 10 of every class, the test
host, 2026-11-15), main against this change, pair by pair: 1262 pairs each, 1260 with the same outcome and the same
damage; ticks over the 1221 pairs both arrived at +0.54 %; caves:1:0 arrived with 1 HP of damage against 0 on main
(main does the same on this PC in 2 of 3 reruns); lava:7:10 arrived where main died (main arrives on this PC in 2 of 2
reruns): both the wall-clock budgets' run-to-run spread, not this change. False unreachable 2 against 3, deaths 0
against 1. One bench worker ran out of its 6 GB heap in both runs (main's worker reaches 6.1 GB on long:1 on this PC
too: the bench's, not this change's); no pair was lost to it.

On the Realm (2026-11-15, deployed; 10 night trips to the five goals, the guard fighting on the way): nine walks were
handed the probe's way (76 to 166 blocks; the tenth landing had no probe of its own cell and planned as before). All
arrived; none turned back to its landing and none wandered. Eight of the ten walks were interrupted by the guard at
least once: each went on along its way from the node the body stood on (`walking the handed way from node k`,
`walking the resumed way`), and once, 3.9 blocks off it, a rejoin of 8 nodes (3 ms) took the body back. The end lines'
blocks, which count the body's motion, read 1.29 to 1.42 of the probe's (1.26 to 1.37 is the unit alone; the rest is
the fights). The trips took what they took before or less (76 to 120 s to four of the goals; 117 and 148 s to the
fifth, the longer one with a landing moved for a creeper and a second flight to another mouth).
