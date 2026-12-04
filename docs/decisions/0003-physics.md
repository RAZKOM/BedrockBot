# 0003: Physics engine for player movement

Date: 2026-10-28. Status: accepted (PLAN.md task 3.2). Server: BDS 1.26.51.1 (`bds-phys`, flat
world, truth pack). Client: bedrock-protocol 3.60.1 through the bot's `Connection` and `InputLoop`.

## Question

PLAN.md section 2 change 3: should the bot depend on LiteLDev/bedboo's Bedrock physics (LGPL-3.0,
`packages/mineflayer-bedrock/lib/physics/*.js`, a prismarine-physics fork), port parts of it, or
keep its own engine? Done-when: the chosen engine shows 0 corrections on flat ground and at most 2
on a 1-block staircase.

## Method

- **Own engine**: `bot/src/skills/input/physics.ts`: ground acceleration 0.098 x move
  vector, ground inertia 0.546, gravity 0.08 with drag 0.98, air inertia 0.91 and acceleration 0.02,
  jump 0.42 with a 10-tick cooldown, sprint x1.3 (air 0.026, jump boost 0.2), AABB 0.6 x 1.8,
  auto-step 0.5625, float32, full cubes only.
- **bedboo**: commit `116859f05a4578d73646e113f15b8653697971f6` (2026-10-20), fetched as a tarball by
  `tools/physics-spike/fetch.mjs` into the git-ignored `.work/` (no git, no install, no scripts).
  `engine.js`, `input.js`, `aabb.js`, `attribute.js`, `math.js`, `index.js` and
  `lib/bedrock/constants.js` were read before loading: pure math, requiring only `vec3`.
  **Loading it standalone worked** (well under the one-hour budget): `bedboo-engine.ts` `require`s
  `physics/index.js` from `.work` and shims a 2-block registry (`blocksByName`, `blocksArray` with
  friction) and `world.getBlock(pos)` returning `{ type, shapes }` from the bot's `BlockQuery`.
- Both engines run inside the **same** `InputLoop` (same flags, ticks, eye offset, rewind/replay,
  teleport handling); only `loop.engine` is swapped, so the numbers compare the physics alone.
- Courses (`tools/physics-spike/courses.ts`), built with `truth:fill` of stone, the bot's world =
  flat ground + the same boxes:
  1. `flat-100`: walk 100 blocks +z, coast 20 ticks.
  2. `stairs-10`: 10 steps of 1 block (3 wide) plus a top platform, forward + jump held.
  3. `drop-3`: walk off a 3-high platform, walk on 4 blocks.
  4. extras to find differences: `sprint-jump-diag` (sprint + jump 80 ticks at yaw -37),
     `stairs-diag` (11-wide staircase at yaw -10 while sprint-jumping), `sneak-edge` (sneak 80
     ticks towards a 3-high edge).
- Each course x engine twice. Live metric: corrections from the start of the run until 10 ticks
  after it, and the final local position vs `truth:pos`. A second live pass on a strict server
  (`server-authoritative-movement-strict=true`, `player-position-acceptance-threshold=0.001`), where
  BDS sends its own state about every 6 ticks, measures the model error directly. Offline: both
  engines on the same scripted inputs, per-tick position divergence.

## Results

### Live, default server settings (threshold 0.5, not strict); `results/live.json`

| Course | Ticks | Own: corrections (run 1, 2) | bedboo: corrections | End vs truth (both) |
|---|---|---|---|---|
| flat-100 | 485 | 0, 0 | 0, 0 | 0.00000 |
| stairs-10 | 144 | 0, 0 | 0, 0 | 0.00000 |
| drop-3 | 67 | 0, 0 | 0, 0 | 0.00000 |
| sprint-jump-diag | 100 | 0, 0 | 0, 0 | 0.00000 |
| stairs-diag | 144 | 0, 0 | 0, 0 | 0.00000 |
| sneak-edge | 100 | 0, 0 (fell off: truth also at y -60) | 0, 0 (stopped at the edge) | 0.00000 |

### Live, strict server (threshold 0.001); `results/live-strict.json`

Corrections arrive every ~6 ticks regardless; what matters is how far our prediction was from the
server state they carry.

| Course | Corrections | With error > 0.001: own | bedboo | Max error: own | bedboo |
|---|---|---|---|---|---|
| flat-100 | 82 to 83 | 0 | 0 | 0 | 0 |
| stairs-10 | 22 | 0 | 0 | 0 | 0 |
| drop-3 | 13 | 0 | 0 | 0 | 0 |
| sprint-jump-diag | 18 | 0 | 0 | 0 | 0 |
| stairs-diag | 23 to 24 | 1 | 1 | 0.0043 | 0.0043 |
| sneak-edge | 18 to 19 | 6 to 7 | 0 | 1.19 | 0 |

`stairs-diag`: one airborne tick next to a step face, server x 0.0043 behind us, identical in both
engines (a rule neither has; harmless at the default threshold). `sneak-edge`: the own engine has
no sneak edge avoidance; the server keeps the player on the platform.

### Offline (`results/offline.json`)

Trajectories are bit-identical (divergence 0) on flat-100, stairs-10, drop-3, sprint-jump-diag and
stairs-diag; sneak-edge diverges from tick 44 (max 3.78 blocks).

### Input loop e2e (`bot/test/e2e/skills-input.test.ts`, default settings)

| Scenario | Corrections | Local vs truth |
|---|---|---|
| (a) idle 60 ticks | 0 | 0.00000, truth unchanged |
| spike C: walk 6 ticks | 0 | 0.00000 |
| (b) walk 100 ticks + coast 20 | 0 | 0.00000 (22.4 blocks) |
| (c) yaw 90, walk 50 + coast 20 | 0 | 0.00000 |
| (d) +3 z position jump, no flags | exactly 1 (local z 3.500 vs server 0.500, error 3.0000), state snapped back | 0.00000 |
| (e) jump in place (key held 3 ticks) | 0 | 0.00000, truth onGround after 20 ticks, apex 1.2522 |

Every teleport (`truth:tp`) while an input was in flight also produced one correction with error 0
at the target; the tests count from after the teleport.

### Observations

- BDS's default acceptance is lenient: walking off an edge while sneaking (which the vanilla client
  never does) was accepted without a correction and the server took our position. "0 corrections at
  default settings" is necessary, not sufficient; use the strict probe for model work.
- On a first run on a fresh (normal difficulty) world something hit or pushed the bot several times
  (mob type not identified): server-side knockback appears as corrections of about 1 block with an
  upward delta of 0.2255. Tests and courses now run peaceful at noon and those vanished. The
  real bot must handle knockback (`set_entity_motion`) before it meets mobs.

## Decision

**Keep the own engine and port specific bedboo rules into it (constants and formulas, with
attribution), one rule at a time, each with a course and a strict-mode check. Do not depend on
bedboo.** Use bedboo as a reference oracle in `tools/physics-spike` (offline divergence + strict
live probe) when adding rules.

Why:

- The own engine already matches the server exactly (strict-mode error 0) on everything Phase 3
  needs on solid terrain: flat walking, turning, sprinting, sprint-jumping, steps, staircases (also
  diagonal), drops. On those courses it is bit-identical to bedboo. The done-when (0 on flat, at most
  2 on the staircase) holds for both engines.
- A dependency is impractical: bedboo is not on npm; `mineflayer-bedrock` is a package inside a pnpm
  monorepo with `workspace:*` dependencies (`@bedboo/bedrock-data`), 14 pnpm patches applied by the
  workspace config, and it pulls mineflayer 4.39 and the whole prismarine stack. A git-URL dependency
  would not resolve the workspace packages or apply the patches, for 6 files of math. The engine's
  API is mineflayer-shaped (mineflayer yaw radians, `PlayerState`, `Vec3`, prismarine-block ids and
  shapes), so the bot would need the adapter anyway.
- bedboo's value is its measured special cases (block shapes and friction, liquids, sneak edges,
  climbables, cobweb, soul sand, honey, slime, effects, flight, elytra) and its recorded traces.
  Those can be ported as constants and formulas with attribution (LGPL-3.0 allows that; no bedboo
  code goes into `bot/`), in the order the bot needs them.

## Next three rules for the own engine

1. **Block collision shapes and per-block friction.** Extend `BlockQuery` to boxes per block (from
   Track B's `BlockInfo.boxes`): slabs, stairs, `dirt_path` and farmland (15/16 high), fences and
   walls (1.5 high), snow layers, carpets. Friction from the block at floor(pos - 0.5), else the
   colliding block under the box nearest its centre, else 0.6, never air's value (bedboo-measured);
   ice 0.98, blue ice 0.989, slime 0.8. Forests and villages are full of these; without them every
   path or slab edge is a correction.
2. **Liquids.** Water: gravity 0.005, drag 0.8, acceleration 0.02, flow push 0.014 per tick, jump
   key +0.04 vertical, 0.3 impulse when pushing against a wall that can be climbed out of; lava 0.02
   / 0.5. The planner will avoid water but the bot must survive ending up in it.
3. **Sneak edge avoidance.** While sneaking on the ground and not moving up: shrink the box by 0.025
   on x/z, probe 1.01 x step height below, cut the motion in 0.05 steps per axis while unsupported,
   and clip the velocity itself; sneaking box 1.49 high. Measured here: 1.19 blocks of error without
   it. Needed for safe descents and for building or tree-topping from a log.

After those: climbables (ladder, vines: fall at most 0.2, jump climbs 0.2), knockback
(`set_entity_motion` with tick, re-simulating the in-flight inputs), the movement-speed attribute
and effects from `update_attributes` / `mob_effect`, then soul sand, honey, slime and cobweb.

## Addendum: effects (2026-12-01)

The model fell with plain gravity whatever the bot had on. A fall from 60 blocks under Slow Falling was corrected 26
times on its way down (and every 6 ticks on a Realm), Levitation 5 to 8 times, a walk under Speed or Slowness 3 to 10, a
jump under Jump Boost once, a glide under Slow Falling 76 times; the clutch predicted a landing from a plain fall and
counted no fall at all while Slow Falling was on, so one that ended in the air hurt with no water placed.

**Decision: the bot's own effects are part of every input's command, applied as the server applies them, measured on
BDS rather than taken from Java.** `mob_effect` for the bot's runtime id goes into an `EffectTracker` (skills/input/
effects.ts) by input tick: the packet's tick is the input it follows, so an effect with tick t and a duration d moves
inputs t + 1 through t + d (the remove comes with tick t + d; 40 of 40 and 60 of 60 ticks seen), tick 0 means the next
input. `MoveCommand.effects` carries the movement effects of each input, the history keeps them, and a packet that
arrives late re-simulates the inputs it covers; a respawn clears them. The rules (docs/movement.md "Effects"), each
fitted to the server's own per-tick trace (truth:glidelog) on BDS 1.26.60.6 (bds-hard, test/e2e/fall-effects.test.ts):

- Slow Falling: after the move, only while the body goes down (vy < 0 strictly), gravity 0.01 in place of 0.08, the
  same 0.98 drag (terminal -0.49); at rest, on the tick that leaves an edge (first move -0.0784), at a jump's top and on
  a teleport the plain gravity. The glide's gravity is 0.01 the same way.
- Levitation: vy = (vy + (0.05 x (amplifier + 1) - vy) x 0.2) x 0.98, from the ground too; terminal 0.045372 (I) and
  0.13611 (III).
- Jump Boost: a jump of 0.42 + 0.1 x (amplifier + 1) (0.52, 0.62).
- Speed and Slowness: the walking speed x (1 + 0.2 (a + 1)) x (1 - 0.15 (a + 1)), never below 0, as the movement
  attribute showed (0.14 Speed II, 0.07 Slowness II, 0.182 Speed II sprinting), from the effect's tick on.
- Fall damage: each tick that ends with Slow Falling's gravity starts the counted fall again from its own drop (60
  blocks under it: counted 0.47, no damage; 20 blocks with the effect for the fall's first 27 / 24 / 23 ticks: 12 / 13 /
  13 HP, the rule gives 12 / 13 / 13; without the restart it would be 16 and 17). Levitation III rising about 5 blocks
  took 2 HP on the way back, counted from the top.

Measured (corrections that moved the body, error over 0.001, per case; before: 3 runs; after: 2 runs, the second on the
final tree): plain fall 0 / 0, Slow Falling from 60 26 / 0 (no damage either way), Slow Falling given 15 ticks into a
fall 8 / 0, one that ends in the air 4 to 5 / 0, a jump under it 0 / 0, a walk off a 20-high edge under it 11 / 0,
Levitation I 8 / 0, Levitation III 5 / 0, Jump Boost II 1 / 0, Jump Boost I 1 / 0, Speed II walking 4 / 0, sprinting
10 / 0, Slowness II 3 / 0, a glide 0 / 0, a glide under Slow Falling 76 / 0. Every airborne position of the server's
trace while the bot recorded its own was within 0.00003 of a predicted one (0.00016 in the plain glide).

Still missing: liquids, ladders and vines with an effect, Speed's air acceleration and the movement attribute from
anything but these effects were not measured and keep the plain rules; the flight's planning (glide simulations,
burns, routes) and the planner's fall policy still assume plain gravity (the bot never takes Slow Falling itself; the
live glide is right, its plan is not); the effects a reconnect finds already on are not known until the server sends
them again.

## Addendum: a face the body only touches (2026-12-04)

Far from the origin a body stopped by a face stands with its feet rounded past it: at x 9 570 the float32 step is
1/1024, and a stop at a pillar's face at x 9572 put the feet at 9572.2998046875, 0.0002 closer than 0.3. The model built
the box in doubles, so its box was 0.0002 into the pillar's column, more than the 1e-4 tolerance across a move: a water
drop beside the pillar was predicted to land on the column's cell tops, the server let the body fall past (2
corrections, `replayed 0`, the drop ended early, 2.4 HP lost). The same box cut a pillar jump at 0.2 (the cell over the
head in the column beside it) and stopped a walk along a wall at each of its joints. In the bot's logs of the Realm, 76
of 23 794 corrections had this shape (x the same on both sides, against a face): 38 falls stopped on a column's top, 35
rises cut short, 3 others; in one map-art session of about 5 hours, 29 of 103 corrections.

Measured on BDS 1.26.60.6 (bds-hard, test/e2e/move-face.test.ts): a body set by `truth:tp` with exact numbers, its box 0
to 0.01 into a block across, near the origin (x about 60) and at x about 9 600; each case's server end position and the
corrections it cost:

- The server's box across is float32: the feet -/+ 0.3f rounded to float32. At x 9561.2998046875 beside a face at 9561
  (0.000195 into it in doubles, 0 in float32) the body falls past the column and walks along it; near the origin a box
  7.6e-7 into a lone block's side in doubles (0 in float32) walks past the block.
- A move is stopped at the face of a block its float32 box overlaps across by any amount measured: 7.6e-6, 5.0e-5,
  9.9e-5 and more near the origin, one float32 step (1/1024) and more at x 9 600.
- A box that starts inside a block (5e-6 to 0.005 into it) is moved out to the face before it falls or walks on; at
  0.01 near the origin it was moved 0.46 and 0.34.
- The sneak stop on a 1 x 1 top (four ways and a diagonal): the box keeps 0.03599 over the top near the origin (0.03083
  diagonally), 0.03633 and 0.03590 at x 9 600 (0.02852 and 0.03090 diagonally); the model's stops were the same.

**Decision: the player's box has float32 edges across, as the server's.** `playerBox` (skills/input/physics.ts) returns
x and z edges f32(feet -/+ 0.3f); the height edges stay as they were. The model's own stop at a face rounds its feet as
the server's do, and its float32 box then touches the face exactly, at any distance from the origin, so it falls past,
jumps beside and walks along the face. The tolerance across a move stays 1e-4 (a scaled one let the body slip past a
block the server stops it at), the move axis keeps its scaled one. Every rule that reads the box reads the same one:
the collisions and the step-up, the sneak edge (its stops are the same bit for bit, near the origin, at x 6 200, 9 573,
9 600 and -24 600), resting, the liquid contact and the climb out of water.

Measured, corrections before -> after on the same cases (one run each): a fall beside a face it only touches at x 9 600
2 -> 0, a fall pressed against the face 4 -> 0, walks along a wall at x 9 600 20 -> 4 (each of the four that started
inside the wall 4 -> 1: the move out, then no stop at the joints; the one that only touched 4 -> 0), a walk past a lone
block it only touches at x 9 600 1 -> 0, the far corners 0 -> 0 (stopped at the face both times), the sneak stops 0 ->
0; every other case the same (falls 40 -> 40 and walls 7 -> 7, every one in a case that started inside a block). In all
74 -> 51 corrections (the near corners aside, below). Unit cases (bot/test/unit/skills/physics.test.ts, the Realm's
pillar and the server's sneak ends): falls from 79, 79.5 and 75.25 beside the pillar reach the ground, a fall pressed
against it stops at the face and reaches the ground, a jump beside it rises its full 1.2522, a walk along a wall goes
on, the corner 1 to 4 float32 steps in is stopped and the one only touching walks past; 6 of the 7 fail on the box in
doubles (the sneak case holds on both).

Still missing: a box that starts inside a block is not moved out (only a teleport made one in these tests; 1 correction
a case); near the origin a box that overlaps a block's side by less than 1e-4 is let past by the model and stopped by
the server (3 corrections each at 7.6e-6, 5.0e-5 and 9.9e-5; only a teleport made one in these tests); the box's height
edges are not rounded (not measured); the rises cut short in the logs are shown by the unit case only; no Realm run.
