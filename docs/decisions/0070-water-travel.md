# 0070: Water travel (planning under water, within the air)

Date: 2026-11-06. Status: accepted (Track W1; builds on [0032](0032-movement-variety.md) (the swim moves on the
surface, the measured water physics) and [0066](0066-coarse-layer.md) (the coarse layer's walk prices); the real
cave it was checked against is Track F5a's private fixture, [0068](0068-real-cave-benchmark.md)). Guide:
[../pathfinding.md](../pathfinding.md) "Water (Track W1)".

## Context

On the Realm (2026-11-06) the owner led the bot through a cave with water by `!follow`. It struggled to climb
up water, did not seem to know it was in water, and often sank to the bottom while following. The log showed why:
a body in water had no start node (`start node none`, over and over), so follow and come stalled while it sank;
its head was under water for 764 ticks before the SurfaceProcess swam it up at air 99; and the planner never
planned under the surface (Track AJ left that out: no air model). Water columns, waterfalls, flooded passages and
pool floors were all unreachable, and the coarse layer priced water at 3 x a walk with the same openings as dry
ground.

## Decisions

1. **One module says what water means** (`nav/water.ts`): in water (the physics test, or water at or just under
   the feet: a bobbing body leaves the physics test for a tick), head under water (the eye under its cell's water
   surface), the air (the server's `air` when wired, else a local clock), which water a body moves through (any
   water without a box or hazard, flowing and falling water included; no bubble column), and the air budgets. The
   navigator's start node, its idle keys, the planner's dive nodes and the follower read it; the SurfaceProcess,
   the fall code and the flight code keep their own liquid tests (other owners, listed in the module).
2. **Dive nodes under the surface, with measured moves** (`NavGrid.dive`, `astar.ts` `expandDive`, `moves.dive`,
   on by default): down (sneak, 6 ticks), up (jump, 8), across (10.5), in from a floor at the feet level, out onto
   a floor beside at the feet level or 1 higher. Costs come from the bds-fly probe (BDS 1.26.60): 0.135 a tick up
   in still water, 0.098 across, about 0.2 down with sneak. The sneak key's -0.04 a tick in water joins the
   physics model (it was missing: 2 corrections of 0.81 per sneak).
3. **An air budget per stretch under water.** Planned ticks with the head under water since the last breath stay
   within (300 - 110) / 1.5 from a breathing start, (air - 20) / 1.5 (at least 60) from a start under water. 110
   stays above the SurfaceProcess threshold (100), so the escape never cuts a planned dive; the 1.5 margin covers
   the follower being slower than the costs. A partial path never ends under water. Alternatives rejected: no
   budget (the planner would route through a 20-block sump), or a fixed depth limit (a 1 x 1 column 8 high is fine,
   a 12-block flat sump is not: the time under water is what drowns).
4. **No 1-block lip.** The Track AJ bank exit allowed a bank 1 above the water cell; a bank 2 above the top water
   cell (a pool with a 1-block rim) was considered and measured: forward + jump against it only bobs the body
   (feet from 0.98 under to 1.55 over the top cell's floor for 300 ticks, the model agrees with 0 corrections).
   It is not planned. Getting out over a lip needs a dig or a placed step (not done).
5. **A body in water never idles.** While a plan or a corridor is awaited the navigator holds the body's depth
   (jump while sinking); the follow controller holds the jump key in water whenever the navigator is idle
   (treading water at the surface), keeps `close` 1 block wider and for 10 ticks after the body bobs out of the
   physics test, and counts a reached plan as settled within the stop distance + 1. Measured on bds-fly behind a
   second client moved across a pool: before, the bot sat on the pool floor (air 255 to 175 in 4 s); after, it
   stayed at the surface 3.0 behind the target, air 300.
6. **`near` goals in and under water.** A `near` goal around a point in water is reached at a surface node
   within its radius (a swimming player); around a point under the surface (its cell and the one above water: a
   pool-floor waypoint, a player diving) at a dive node too, when the stretch there plus the way straight up to air
   fits the budget without its 60-tick minimum (never under a roof).
7. **Coarse prices for water** (`coarse/costs.ts`): `SWIM_TICKS` 10 a block (was 3 x 4 = 12; the fine planner
   swims at 8.6 on the surface and 10.5 under water), `SWIM_CLEARANCE` 2 x 1 for openings into, out of or between
   water volumes without a floor. The layer's types are unchanged.
8. **A water course in the truth pack** (`truth:water`, `packs/truth/src/water-layout.ts`, shared with the unit
   tests): pool2, pool6 (with a floor start), a 1 x 1 column 8 high, a waterfall to a shelf, a lip with a step,
   a 3-long sump. Built so the server's flow cannot change them (a water face towards air beside other water
   flows out at once: measured), with the waterfall's flow listed cell by cell (`setblock flowing_water` falls
   2 wide: measured). The e2e compares the bot's world with the layout.

## Consequences

- **bds-fly e2e, every station done, health 20, air never under 236**: pool2 and pool6 120 ticks, column 101,
  waterfall 136 (1 correction of 0.20: the waterfall lifts faster than the model), lip 100 (out at the step),
  tunnel 118, pool6 from its floor 101, from the bank to a point on its floor 88; follow through a pool on the far
  bank after 13.1 s. The model's closed loops match within a few ticks.
- **The owner's cave offline** (F5a's fixture and walk harness, route A, 22 legs): 15 walked before, 19 after;
  every leg that starts or ends in the cave's water now walks. The 3 left fail dry (a step the cache reads as 2
  high, a 21-high climb, a 14-block drop).
- **Not modelled, so not planned or only approximately**: the flow push (swimming against a current on the
  surface, the waterfall's extra lift), sprint-swimming and the swim pose (1-high gaps), bubble columns.
- **Open**: a way out over a 1-block lip (dig or place a step: done by digging, W2 below); an explicit `plan(goal, from)` with `from` in
  water finds no start node (`locateNode` without the body's state); the coarse layer cannot tell surface from
  submerged water, so a corridor may lead into a sump the fine planner refuses for air.

## W2: digging out

Date: 2026-11-06. Status: accepted (Track W2). Guide: [../pathfinding.md](../pathfinding.md) "Digging out of
water (Track W2)". Module: `nav/digout.ts`.

**Context.** W1 left a pool whose only rim is a lip (a bank 2 above the top water cell), or a taller bank, with no
way out: a swimming body does not climb it on BDS. The owner's decision: break out, not place.

**Decisions.**

1. **The step is a planner move, in the same search** (`PathOptions.digOut`, on for every goto when the dig action
   is wired: `Navigator.digOut`, default true). From a surface swim node: the lip beside it and the head room over it
   are broken, the body climbs out onto the block at the water's level (the W1 `swimOut`). Priced as the server
   breaks from the water (`WATER_DIG_FACTOR` 5: measured, the off-ground modifier) + the dig penalty per block +
   `DIG_OUT_PENALTY` 200, so a swim exit wins unless it is far longer (about 40 blocks of swimming for a grass lip by
   hand). Rejected: a fallback goto with `allowBreak` after a failed plan (it would dig anywhere on the route, and
   could not weigh a far swim exit against a near dig); digging only when `allowBreak` is on (off by default: the
   bot would stay in the pool).
2. **A taller bank is cut as a staircase, and nothing else is dug.** The step's node (and a node a plain `swimOut`
   reaches) starts a stair: from its nodes only, jumps with breaks (`ascend`) are planned without `allowBreak`, up
   to `DIG_OUT_MAX_STEPS` 8. The stair's step count rides on the path (`PathNode.cut`) so a re-plan on the stair goes
   on up it.
3. **The break rules hold, plus a tool limit.** Every cell passes `breakBlocker` (protected and built blocks,
   containers, beds, the protected area, a liquid beside it, a gravity block above it, the blacklist); a cell the
   best tool takes longer than `DIG_OUT_MAX_TICKS` 200 to break from the water is refused ("no tool": stone by hand
   is 750; dirt, grass and sand by hand 75 to 90 are allowed; stone with a wooden pickaxe 115).
4. **From the surface only, with the air kept.** The step is planned from a surface node (the eye out of the water;
   from under water the server breaks 5 x slower again and the air runs). The navigator treads water while it
   digs, starts no dig while the head is under (waits 40 ticks, then gives the step up) and plans again after every
   break (water that flowed into the cut, a changed rim).
5. **The Digger is told the conditions.** `NavActions.dig(p, { conditions })`: a dig from water passes the
   off-ground (and in-water) modifiers so the Digger's expected ticks match the server (without them its timeout,
   1.5 x the dry ticks, ends a dig the server is still running: grass 27 against 90).
6. **Trapped is reported.** A search from water that finds no way carries the refused steps by reason
   (`PathResult.digOut`); the goto's reason says it: `trapped in water: no swim exit and no step to dig (stone: no
   tool breaks it in time x 20; ...)`.

**Consequences.**

- bds-fly e2e: a grass lip by hand out in 147 ticks (1 block), a stone lip with a wooden pickaxe 168 (1), a 3-high
  bank by hand 318 (6 blocks, the stair); a stone lip by hand and a stone-brick rim with an iron pickaxe refused at
  once with the reason; air never under 300, health 20, 0 corrections, no water in any cut.
- The probe matched the break-time table x 5 exactly for a body treading water (grass 90, stone 113 / 38 with a
  wooden / iron pickaxe) and the in-water modifier with the head under (dirt 75).
- **Not done**: a dig from under water (every candidate cell is next to water, which the rules refuse); a step at
  the water's own level; a 2-high sand or gravel bank (the gravity rule); placing a step; a setting for `digOut`
  (a navigator field only).

## W3: the dig way

Date: 2026-11-07. Status: accepted (Track W3). Guide: [../pathfinding.md](../pathfinding.md) "When the plain walk
finds no way (Track W3)". Module: `nav/digway.ts`.

**Context.** The owner's requirement: when the bot does not fly a route through the waypoints they set, it must
walk it, every leg, and unhurt. Their cave rebuilt on bds-fly (Track F5a's replica, the fly-cave e2e `walkA`, 22
legs) walked 21 of 22 on main: one leg had no way at all (a 3-high step where the world cache reads a stair or slab
as a full cube), one cost 8 HP (a planned 12-block drop beside an 8-block dug way), and every walk leg of a corridor
trip whose waypoint stands on a water floor (route A's legs 3 to 6 in Track F5b's flyA) was refused at once as "not standable": the corridor
executor walks to the waypoint's cell, a `block` goal, and a water cell had no standing node.

**Decisions.**

1. **A `block` goal in water is reached in the water** (a surface swim node or a dive node in that cell, the W1
   air rule for a goal under the surface). The waypoint is where the player stood; it is no longer refused.
2. **A goto plans in levels, each only after the one before found no way** (an exhaustive `none`, a main search
   that went nowhere, a worker's final `none`): 0 the plain walk with no fall that hurts (the long-fall policy's
   budget held at 0); 1 the dig way; 2 the falls that hurt as decision 0057 allows them. A level change is no
   failure; the retry skip keys on the level; a corridor waypoint's failure goes to the corridor first. Rejected:
   pricing a hurt higher in one search (a fall stays cheaper than a long dug detour at any sane price: the 12-block
   drop at 400 a HP cost as much as the 8-block dug way, measured offline); refusing every fall that hurts (decision
   0057's long falls are the only way down some drops, and the owner's `!set longFalls` stays meaningful).
3. **The dig way digs natural terrain only, within a budget** (`isNaturalTerrain`; at most `DIG_WAY_MAX_BLOCKS` 12 a
   goto; `DIG_WAY_PENALTY` 100 a block on top of its break time and the dig penalty, so fewer blocks win; a block the
   best tool takes longer than `DIG_WAY_MAX_TICKS` 200 to break refused: stone by hand allowed, obsidian never).
   Every dug cell also passes the break rules (the base around home, liquids beside it, gravity blocks, containers).
   Rejected: `allowBreak` for the whole goto (it would dig through builds and wherever a dug block is shorter);
   placing (the owner's decision in W2: break out, not place).
4. **A setting, default on** (`digWay`, walking group; `Navigator.digWay`, off in the library so the unit tests
   and other callers keep the plain planner unless they ask). The owner asked for walks that always get there; the
   dig way is the last thing tried, digs at most 12 natural blocks, and never takes a fall that hurts where a
   harmless or dug way exists.

**Consequences.**

- The owner's cave on bds-fly (fly-cave e2e `walkA`, three full runs, the replica rebuilt before each, the
  flight kit's inventory: no pickaxe): 22 of 22 legs arrived in every run, 0 damage in every run (main: 21 of 22, 8
  HP), about 375 s a run. `cave_8 -> cave_9` digs 3 stone blocks by hand at level 1 (37 s; main: unreachable);
  `cave_14 -> cave_15` digs 8 (about 109 s; main: the 12-block drop, 8 HP); every other leg is planned at level 0
  as before, the water legs unchanged (the same ticks in water within 10). Route B walked (`walkB`, two runs): all
  3 legs, `cave_shortcut -> cave_end` with one block dug (main: no way), `cave_5 -> cave_shortcut` the long way
  round (604 blocks, 166 s; the shortcut itself is flight only).

- bds-fly e2e (`nav-water`, the W3 stations, by hand): a 2-high stone step (1 block dug), a 3-high dirt step (the
  stair, 3), a 6-high stone plateau dug down (6 blocks, no fall damage), a goal cell in a 1-deep water floor (done
  there); with the dig way off the 2-high step is unreachable and nothing is broken.
- A goto over open ground whose only way is dug waits for the level-0 search to run to its budget first (about 20 s
  on the flat test world).
- **Not done**: a goto that already has `allowBreak` gets no budget (it digs as before); placing a step; route B's
  shortcut (flight only, Track F6).

## Measured

Water travel on bds-fly (BDS 1.26.60, 2026-11-06). Rules: docs/dev/pathfinding.md "Water". The probe (a raw client in
a 6-deep pool, the model stepped beside the server):

| What | Server | Model |
|---|---|---|
| idle in deep water | -0.025 a tick down | the same, 0 corrections |
| sneak from a slow sink | v.y -0.158 after 8 ticks, 3.7 blocks in 30 ticks | -0.158 after 8 ticks (2 corrections of 0.81 before the sneak rule, 0 after) |
| jump from the floor | 0.135 a tick up in still water | the same, 0 corrections |
| jump in the waterfall | about 0.17 a tick up | 0.135 (1 correction of 0.2 per climb: not modelled) |
| forward under water | 0.098 a tick steady, 0.089 from rest | the same, 0 corrections |
| forward + sneak under water | 2.5 blocks in 40 ticks | 2 corrections of 0.56 (the follower never sneaks with forward) |
| a current (flowing water at the feet) | drifts the body 0.03 a tick | not modelled (2 corrections of 0.69) |
| forward + jump against a bank 2 over the top water cell, 300 ticks | the feet bob from 0.98 under to 1.55 over the top cell's floor; never out | the same, 0 corrections |
| air under water (no Respiration) | down 1 a tick (300 to 13 in about 290 ticks), refilled within seconds at the surface | `AirClock` |

The e2e (`test/e2e/nav-water.test.ts`, `truth:water` stations, the server's air wired; final run):

| Station | Done | Ticks | Plan (swim, dive, swimOut) | In water | Air low | Health | Corrections |
|---|---|---|---|---|---|---|---|
| pool2 (2 deep, across) | yes | 120 | 9, 0, 1 | 60 | 300 | 20 | 0 |
| pool6 (6 deep, across) | yes | 120 | 9, 0, 1 | 60 | 300 | 20 | 0 |
| column (in under water, 8 up) | yes | 101 | 3, 9, 1 | 75 | 236 | 20 | 0 |
| waterfall (up to the shelf) | yes | 136 | 2, 12, 1 | 84 | 246 | 20 | 1 (0.20, the waterfall's lift) |
| lip (out at the step) | yes | 100 | 3, 0, 1 | 35 | 300 | 20 | 0 |
| tunnel (the 3-long sump) | yes | 118 | 2, 5, 1 | 59 | 252 | 20 | 0 |
| pool6 from its floor (6 under) | yes | 101 | 5, 4, 1 | 67 | 250 | 20 | 0 |
| pool6 from the bank to a point on its floor (`near` r 1.5) | yes, 1.0 from the point | 88 | 8, 4, 0 | 64 | 277 | 20 | 0 |
| follow a player through pool2 (truth:tp moves it across) | yes, on the far bank after 13.1 s | 261 | 9 plans | 158 | 300 | 20 | |

Follow: mid-pool the bot was 3.0 from the swimming target with its feet at the surface (lowest over 4 s 0.7 under the
top water cell's floor), air 300 throughout; the same in the three final runs. Before the treading rule the bot sat on
the pool's floor there (air 255 to 175 over 4 s, low 145); before the settled slack it stopped 4.4 from the target.

The model's closed loops over the same layouts (`nav-water.test.ts`): pool2 122 ticks, pool6 122, column 102 (air low
264), waterfall 132 (246), tunnel 118 (255), pool6 from its floor 101 (186 from 200), lip 98, pool6 from the bank to
its floor 88 (292); 0 stuck.

The cave offline (a private world-cache fixture of the cave, the walk navigator in a closed loop over it, route A's 22
legs as the flight's harness walks them, `near` r 1.5 at each leg's feet cell): 15 of 22 legs walked before, 19 of 22
after. Legs 3, 5, 6 and 7 start or end in the cave's water (a floor under 1 to 7 water cells, a 30-block flooded
passage); before, each failed at once (`no standable node`, `start node none`); now each swims or dives (129 to 254 of
its ticks in water). The 3 legs left fail dry: a start the cache reads as a 2-high step, a 21-high climb through a
narrow shaft (search limit) and a 14-block drop (the long-fall policy is not wired in the harness).

## Measured: digging out

bds-fly (BDS 1.26.60, 2026-11-06). Rules: docs/dev/pathfinding.md "Digging out of water". The probe (the body treading
water at the surface beside the lip pit's rim, onGround false for every tick, the eye above the water):

| Block, tool | On the ground (the table) | From the water (server) | Table x the off-ground modifier |
|---|---|---|---|
| grass by hand | 18 | 90 | 90 |
| stone, wooden pickaxe | 23 | 113 | 113 (speed / 5: ceil(112.5)) |
| stone, iron pickaxe | 8 | 38 | 38 |
| dirt by hand, on the pool floor with the head under water | 15 | 75 | 75 (the in-water modifier, on the ground) |

The e2e (`nav-water.test.ts`, the dig-out pools of `truth:water`, final run):

| Station | Done | Ticks | Blocks broken | In water | Air low | Health | Why |
|---|---|---|---|---|---|---|---|
| `lipDirt` (grass lip, by hand) | yes | 147 | 1 | 104 | 300 | 20 | |
| `lipStone` (stone lip, by hand) | no, trapped at once | 1 | 0 | | 300 | 20 | stone: no tool breaks it in time x 20 |
| `lipStone` (wooden pickaxe) | yes | 168 | 1 | 125 | 300 | 20 | |
| `bank3` (a 3-high bank, by hand) | yes | 318 | 6 (the stair) | 163 | 300 | 20 | |
| `lipBuilt` (stone-brick rim, iron pickaxe) | no, trapped at once | 1 | 0 | | 300 | 20 | stone_bricks: protected or built x 20 |

0 corrections, 0 stuck, no stray water after any run (the bot's world against the layout); two runs within 2 ticks of
each other. The water-travel runs in the same suite as before (pool2 and pool6 122, column 101, waterfall 136, lip 102,
tunnel 118, pool6 from its floor 101, the follow on the far bank after 13.0 s).

## Measured: the dig way

The e2e (`nav-water.test.ts`, the dig-way stations of `truth:water` on bds-fly, BDS 1.26.60, 2026-11-07; by hand, the
planner worker as the session has it). Rules: docs/dev/pathfinding.md "When the plain walk finds no way".

| Station | Done | Ticks | Blocks broken | Fall damage | Note |
|---|---|---|---|---|---|
| `step2`, the dig way off | no, unreachable | 443 | 0 | 0 | the level-0 search ran to the edge of the loaded world (115 365 nodes) |
| `step2` | yes | 635 | 1 | 0 | about 20 s of it the level-0 search over the open flat world |
| `step3` | yes | 544 | 3 (the stair) | 0 | |
| `drop6` | yes | 1021 | 6 (stone by hand, 7.5 s each) | 0 | the 6-block fall (3 HP) never taken |
| `wetGoal` | yes | 45 | 0 | 0 | done in the water cell, 25 ticks in water |

0 corrections, 0 stuck, health 20 throughout; the water-travel and digging-out stations in the same suite as before
(pool2 120, column 101, waterfall 136, lip 100, tunnel 118, lipDirt 145, lipStone with a wooden pickaxe 175, bank3 315,
the trapped pools refused at once with their reasons).

## Addendum (2026-12-07, Track F23): a fall that saves a walk round

**Context.** On the Realm four gotos at one site walked about 80 blocks round a 5-block drop (2 HP unarmoured) at 19.8
health, `longFalls` on, `fallMargin` 8. The guess was the hostile rule (no fall that hurts with a hostile within 16,
decision 0072 point 29). The log said otherwise: each goto's first plan was found at level 0 (point 2 above), and a
fall that hurts is planned only at level 2, after the plain walk and the dig way found nothing. The fall was never
asked; nothing said why.

**Decision.**

1. **A setting, default off (2 since Track F24, the addendum below): `detourFallHp`** (HP, 0 to 6). Level 0 (and 1) may take a fall that costs up to it
   (`FallPolicy.walkHp`, `nav/digway.ts harmlessFalls`), within the policy's budget, within `hostileFallHp` while a
   hostile is near, none while the policy is closed; never a clutch; priced as every long fall (`FALL_HP_COST` 40 ticks
   a HP, `DIG_WAY_HP_COST` 400 on the dig way), so it is taken only when it saves that much walk. Off, the levels are
   as before. It makes the bot take damage on purpose, so it ships off until a Realm run (2 is the value to try).
2. **A walk round says why once** (`fall/explain.ts fallDetourLine`, `Navigator.noteFallDetour`): a goto's first full
   plan that goes down more than 3 with no drop deeper than 3, at least twice the straight distance and 16 blocks
   longer, logs `goto: a way of N blocks to a goal S away and D down, with no fall that hurts: <why>` (a hostile, the
   health or burning as the policy blocks, `longFalls` off, the levels with `detourFallHp 0`, or no fall within its HP).
3. **The 16-block hostile radius stays.** No evidence that it closed a fall that mattered: the Realm's gotos never
   asked for one, and with `hostileFallHp` 2 (live since 2026-11-13) a 2 HP fall is allowed with a hostile near
   anyway. Its reasons (decision 0072 point 29) are unchanged.

**Evidence.** Unit: `test/unit/skills/fall-detour-f23.test.ts` (a ledge 5 high with a stair 30 blocks off: level 0
walks over 60 blocks round while the full policy drops; `detourFallHp` 2 drops at level 0, 1 walks round; the cap and
blocks; the line's words; in a closed loop the goto logs the line once at 0 and at 2 drops in under a third of the
ticks). e2e on a flat test server (`test/e2e/nav-hostile-fall.test.ts`, a plank tower 5 high, the goal on the floor 13
off, a bridge and a stair as the way round, no armour; 3 runs a case): `round`, a zombie shut in glass 12 blocks out,
walked 46 blocks round in 12.1 s, 0 damage, the line once (`... with no fall that hurts: a hostile 12 blocks away`);
`free`, no hostile, the same walk and time, the line naming `detourFallHp 0`; `detour` (`detourFallHp` 2) dropped in
4.0 s, 2 HP, no line.

## Addendum (2026-12-09, Track F24): `detourFallHp` 2 by default

The Realm run point 1 waited for (check round 5, full netherite, day, `autoFly` off): a tower 5 high whose only
harmless way down was 49 blocks round. At 0 the goto walked round in 10.9 to 11.6 s (3 runs). At 2 it took the
5-block drop in 1.6 to 1.7 s, 0.4 HP each; with a husk shut in glass 13 blocks out (`hostileFallHp` 2) the same, 1.7 s.
9 of 9 falls, no water landing, no death, health never under 18.7. A rebuilt site with a 21-block way round: 2.6 to 3.6
s at 2 against 5.5 to 6.5 s at 0. **`detourFallHp` is 2 by default** (`config/settings.ts`,
`fall/clutch.ts DEFAULT_FALL_SETTINGS`). `fallMargin` and `hostileFallHp` are unchanged: the fall must still leave
`fallMargin`, and with a hostile within 16 it stays within `hostileFallHp`. Not run on the Realm: unarmoured, at low
health, with night mobs walking up (the policy's budget and the hostile cap bound those).
