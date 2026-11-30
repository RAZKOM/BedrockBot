# 0032: Movement variety: swimming, ladders and vines, parkour gaps, edge sneaking

Date: 2026-10-30. Status: accepted (Phase 7, wave 9 Track AJ, PLAN.md task 7.7; follows
[0009](0009-navigation-v2.md) and [0022](0022-stairs-and-partial-blocks.md)). Server: BDS 1.26.60.6
(`bds-move`, and a strict private copy for the physics). Details and numbers:
[../pathfinding.md](../pathfinding.md) "Movement variety".

## Context

The planner treated every liquid as a wall, every ladder as a 1-high obstacle and every gap as a
drop, so a river, a mineshaft ladder or a ravine ended a walk with `unreachable`. The movement model
had no climbing, no sneak edge rule, and a water model that was only good enough for a body that fell
in (swimming out with jump held cost 2 to 3 corrections). On a server-authoritative server a move the
model gets wrong is a correction, so every new move needed the server's own rule first.

## Decisions

1. **Measure the rules on a strict server.** A private copy of bds-move (`bds-movex`, udp 19147,
   `server-authoritative-movement-strict=true`, `player-position-acceptance-threshold=0.001`) answers
   every wrong tick with the server's position; scripted inputs were replayed until the corrections
   carried 0 error. bds-move itself stays on its normal settings (other tracks run their nav suites
   on it).
2. **Water physics only while the box shrunk by 0.4 reaches into a water cell** (whole cells); above
   that air physics. The climb-out lift needs the moved box free of liquid as well as of collisions.
3. **Climbing**: fall clamp 0.2 before the move, sneak holds, the jump key sets vy 0.2 before the move
   (also replacing a faster rise), a wall hit sets vy 0.2 after gravity; no horizontal clamp.
   Ladder, vine, twisting, weeping and cave vines climb; scaffolding does not (obstacle in the grid).
4. **Sneak edge avoidance** as vanilla's back-off in 0.05 steps with a 0.025 inset; the sneak speed
   factor lasts one tick past the key's release.
5. **The horizontal contact tolerance grows with the coordinates** (2^-21 x the larger of |x| and |z|,
   no push-back beyond 1e-4): float32 positions far from the origin snapped past a face and the next
   tick walked into the block.
6. **Swim only on the surface of still water**: swim nodes are surface cells of source water with two
   free cells above and no flowing water / lava beside them. No underwater travel (air is not
   modelled), no flow push (not modelled), no sprint-swimming.
7. **Climb nodes** for ladder / vine columns with entries from the foot, the side and the top, and an
   exit onto a floor beside the column up to 1 higher; a ladder's thin box no longer blocks its cell.
8. **Parkour** over 1-block gaps (walking) and 2-block gaps (a 2-block sprinted run-up behind the
   takeoff, which the follower backs up onto when it arrives without speed), landing at the same
   height or 1 lower, only over water or at most a 3-block drop, never over lava or a hazard; enabled
   because each landed 20 of 20.
9. **Edge sneaking** in the follower: sneak while the body centre is within 0.3 of an edge with a drop
   of more than 3 blocks (or lava) beyond; no sprint for 10 ticks after.
10. **Costs are measured**: swim 8.6 ticks per block, climb 5 per block up and down, parkour g x walk
    + 12 (14 one lower) + a 10-tick risk preference; entering water costs 10 extra (dry paths first).

## Consequences

- A 6-wide river, a 10-block ladder in a 1 x 1 shaft (up and down), a vine wall and 60 parkour
  crossings ran with 0 corrections and no damage; the existing nav suites stay green.
- `state.inWater` now means "moves with water physics" (the shrunk box), not contact; a body knocked
  into water re-plans from its swim node instead of retreating first.
- The planner skips the new checks until its grid has classified water / climbers / ladders, so the
  1000-path benchmark keeps its budget.
- Edge sneaking slows a walk along a deep edge (145 vs 87 ticks on the test bridge) and showed no
  measurable gain there; it is kept as a safety net.
- Not covered: scaffolding, underwater routes, flowing water, diagonal or rising parkour, jumping
  off a ladder, twisting / weeping / cave vine courses in e2e.

## Measured

bds-move (BDS 1.26.60.6, 2026-10-30; `nav-swim`, `nav-ladder`, `nav-parkour`):

| What | Result |
|---|---|
| 6-wide, 3-deep river (walls at both ends) | crossed in 105 ticks (37 in the water), 0 corrections, health 20 throughout (server attribute updates every tick, truth:pos at the end) |
| 18-block swimming lane | 8.55 ticks per block on the surface (steady part; 143 ticks in the water for 18 blocks); `swim` = 8.6 |
| 1-deep ditch (wading) | 65 ticks, 0 corrections |
| 10-block ladder in a 1 x 1 shaft, up and out onto the block behind | 96 ticks, 5.00 ticks per block, 0 corrections |
| the same ladder down from the top edge and out of the shaft | 112 ticks, 5.00 ticks per block, 0 corrections (holding the column 0.1 off the ladder: 0.15 touched the opposite wall of the shaft and climbed, 2 to 3 corrections) |
| 10-high vine wall, up onto the top | 96 ticks, 5.00 ticks per block, 0 corrections |
| 1-block gap over a 4-deep pit with water at the bottom, 20 crossings | 20 of 20 landed, 0 falls, 0 corrections; goto 72 ticks for 13.5 blocks |
| 2-block gap (sprinted run-up), 20 crossings | 20 of 20, 0 falls, 0 corrections; 108 ticks (the body arrives walking and backs up 2 blocks for the run-up) |
| 2-block gap landing 1 lower, 20 crossings | 20 of 20, 0 falls, 0 corrections; 108 ticks |
| 1-wide, 20-long bridge with a right-angle turn 7 above the ground, starting 0.22 from an edge, 5 walks each | edge sneaking off: 5 of 5, 0 falls, 0 corrections, 87 ticks; on: 5 of 5, 0 falls, 0 corrections, 72 sneak ticks per walk, 145 ticks |

Both parkour moves landed 20 of 20 and stay enabled. Edge sneaking changed nothing measurable on the bridge (the
follower already holds the lane: 0 falls and 0 corrections either way) and costs time; it stays on as the safety net.
It cost 1 correction per walk until the model learned that BDS keeps the sneak speed for one tick after the release.
In the first nav-swim runs the contact tolerance cost 1 correction of 0.77 per exit from the river (fixed by
`contactEpsilon`).
